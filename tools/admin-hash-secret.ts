/**
 * Standalone CLI tool to hash multi-admin credentials into `AdminAccountConfigInput` JSON
 * entries ready for `admin.accountsFile` (`admins.json`, Issue #2209).
 *
 * Security invariants:
 * - Accepts secrets ONLY via `--stdin` or the `REALM_ADMIN_SECRET_INPUT` environment variable;
 *   explicitly rejects `--secret` / `--password` / `--token` CLI flags so credentials never
 *   leak into process listings (`ps`).
 * - Never echoes the raw secret in stdout or stderr.
 * - Explicit `isEntrypoint` guard ensures importing `runAdminHashSecretCli` in tests never
 *   auto-executes CLI main or reads `process.stdin`.
 *
 * Usage:
 *   printf '%s' "$SECRET" | npx tsx tools/admin-hash-secret.ts --id=alice --role=moderator --stdin
 *   REALM_ADMIN_SECRET_INPUT="$SECRET" npx tsx tools/admin-hash-secret.ts --id=prom --role=viewer --scheme=sha256-salted-v1 --deny=overview:read,audit:read
 */

import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ADMIN_ID_RE,
  MAX_ADMIN_DISPLAY_NAME_LENGTH,
  RESERVED_ADMIN_IDS,
  hashAdminSecret,
  validateAdminAccounts,
  type AdminAccountConfigInput,
  type AdminSecretScheme,
} from '../realm-server/admin/auth.ts'
import {
  ADMIN_ROLES,
  isAdminPermission,
  isAdminRole,
  type AdminPermission,
  type AdminRole,
} from '../realm-server/admin/rbac.ts'

export const ADMIN_SECRET_ENV_VAR = 'REALM_ADMIN_SECRET_INPUT'
const MAX_STDIN_BYTES = 4096
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_RE = /[\x00-\x1f\x7f]/

const FORBIDDEN_SECRET_FLAGS: ReadonlySet<string> = new Set<string>([
  'secret',
  'password',
  'passwd',
  'pass',
  'token',
])

const VALUE_FLAGS: ReadonlySet<string> = new Set<string>([
  'id',
  'role',
  'scheme',
  'display-name',
  'allow',
  'deny',
])

const USAGE_TEXT = [
  'Usage:',
  '  printf "%s" "$SECRET" | npx tsx tools/admin-hash-secret.ts --id=<id> --role=<role> --stdin [options]',
  '  REALM_ADMIN_SECRET_INPUT="$SECRET" npx tsx tools/admin-hash-secret.ts --id=<id> --role=<role> [options]',
  '',
  'Required options:',
  '  --id=<id>                 Admin principal ID ([A-Za-z0-9._@-]{1,64}, non-reserved)',
  `  --role=<role>             One of: ${ADMIN_ROLES.join(', ')}`,
  '',
  'Secret input (required; raw --secret CLI flags are forbidden):',
  '  --stdin                   Read secret from stdin (strips only trailing CR/LF)',
  `  ${ADMIN_SECRET_ENV_VAR}   Read secret from environment variable when --stdin is omitted`,
  '',
  'Optional flags:',
  '  --scheme=<scheme>         scrypt-v1 | scrypt (default) | sha256-salted-v1 | sha256',
  '  --display-name=<name>     Optional display label (<= 64 chars)',
  '  --allow=<p1,p2,...>       Comma-separated AdminPermission allow overrides',
  '  --deny=<p1,p2,...>        Comma-separated AdminPermission deny overrides (deny wins)',
  '  --disabled                Mark account enabled: false',
  '  --help, -h                Show this help message',
  '',
].join('\n')

export interface ParsedAdminHashSecretCliArgs {
  readonly help: boolean
  readonly id?: string | undefined
  readonly role?: AdminRole | undefined
  readonly scheme: AdminSecretScheme
  readonly displayName?: string | undefined
  readonly allowPermissions?: readonly AdminPermission[] | undefined
  readonly denyPermissions?: readonly AdminPermission[] | undefined
  readonly disabled: boolean
  readonly useStdin: boolean
}

export interface RunAdminHashSecretCliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly account?: AdminAccountConfigInput | undefined
}

function normalizeSchemeArg(raw: string): AdminSecretScheme {
  const lowered = raw.trim().toLowerCase()
  if (lowered === 'scrypt' || lowered === 'scrypt-v1') return 'scrypt-v1'
  if (lowered === 'sha256' || lowered === 'sha256-salted-v1') return 'sha256-salted-v1'
  throw new RangeError(
    `Invalid --scheme "${raw}" (expected "scrypt-v1", "scrypt", "sha256-salted-v1", or "sha256")`,
  )
}

function appendPermissionList(raw: string, flagName: string, target: AdminPermission[]): void {
  const parts = raw.split(',')
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i]!.trim()
    if (item.length === 0) {
      throw new RangeError(`Empty permission entry in --${flagName}`)
    }
    if (!isAdminPermission(item)) {
      throw new RangeError(`Unknown permission "${item}" in --${flagName}`)
    }
    if (!target.includes(item)) {
      target.push(item)
    }
  }
}

/** Parses and validates CLI flags for `admin-hash-secret.ts` fail-closed. */
export function parseAdminHashSecretCliArgs(
  argv: readonly string[],
): ParsedAdminHashSecretCliArgs {
  let help = false
  let id: string | undefined
  let role: AdminRole | undefined
  let scheme: AdminSecretScheme = 'scrypt-v1'
  let displayName: string | undefined
  let disabled = false
  let useStdin = false
  const allowList: AdminPermission[] = []
  const denyList: AdminPermission[] = []

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--help' || token === '-h') {
      help = true
      continue
    }
    if (token === '--stdin') {
      useStdin = true
      continue
    }
    if (token === '--disabled') {
      disabled = true
      continue
    }
    if (!token.startsWith('--') || token === '--') {
      throw new RangeError(`Unexpected positional argument "${token}"`)
    }

    const eqIdx = token.indexOf('=')
    const rawName = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2)
    const flagName = rawName.toLowerCase()

    if (FORBIDDEN_SECRET_FLAGS.has(flagName)) {
      throw new RangeError(
        `Passing secrets via --${flagName} CLI flag is forbidden (leaks in process argv); use --stdin or ${ADMIN_SECRET_ENV_VAR}`,
      )
    }

    if (!VALUE_FLAGS.has(flagName)) {
      throw new RangeError(`Unknown CLI flag "--${rawName}"`)
    }

    let value: string
    if (eqIdx >= 0) {
      value = token.slice(eqIdx + 1)
    } else {
      if (i + 1 >= argv.length) {
        throw new RangeError(`Missing value for "--${flagName}"`)
      }
      value = argv[i + 1]!
      i++
    }

    if (flagName === 'id') {
      const trimmedId = value.trim()
      if (!ADMIN_ID_RE.test(trimmedId)) {
        throw new RangeError(`Invalid --id "${trimmedId}" (expected ${ADMIN_ID_RE.source})`)
      }
      if (RESERVED_ADMIN_IDS.has(trimmedId.toLowerCase())) {
        throw new RangeError(`Admin ID "${trimmedId}" is reserved`)
      }
      id = trimmedId
    } else if (flagName === 'role') {
      const trimmedRole = value.trim()
      if (!isAdminRole(trimmedRole)) {
        throw new RangeError(
          `Invalid --role "${trimmedRole}" (expected one of: ${ADMIN_ROLES.join(', ')})`,
        )
      }
      role = trimmedRole
    } else if (flagName === 'scheme') {
      scheme = normalizeSchemeArg(value)
    } else if (flagName === 'display-name') {
      if (CTRL_CHAR_RE.test(value)) {
        throw new RangeError('--display-name must not contain control characters')
      }
      const trimmedName = value.trim()
      if (trimmedName.length === 0 || trimmedName.length > MAX_ADMIN_DISPLAY_NAME_LENGTH) {
        throw new RangeError(
          `--display-name must be 1..${MAX_ADMIN_DISPLAY_NAME_LENGTH} characters`,
        )
      }
      displayName = trimmedName
    } else if (flagName === 'allow') {
      appendPermissionList(value, 'allow', allowList)
    } else if (flagName === 'deny') {
      appendPermissionList(value, 'deny', denyList)
    }
  }

  return {
    help,
    scheme,
    disabled,
    useStdin,
    ...(id !== undefined ? { id } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(allowList.length > 0 ? { allowPermissions: allowList } : {}),
    ...(denyList.length > 0 ? { denyPermissions: denyList } : {}),
  }
}

/**
 * Pure testable generator producing a validated `AdminAccountConfigInput` from CLI args,
 * environment variables, and optional stdin text. Throws `RangeError` on invalid inputs.
 */
export async function generateAdminAccountFromCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
  stdinText?: string | undefined,
): Promise<AdminAccountConfigInput> {
  const parsed = parseAdminHashSecretCliArgs(argv)
  if (parsed.id === undefined) {
    throw new RangeError('Missing required --id=<adminId> flag')
  }
  if (parsed.role === undefined) {
    throw new RangeError(`Missing required --role=<${ADMIN_ROLES.join('|')}> flag`)
  }

  let secret: string
  if (parsed.useStdin) {
    if (stdinText === undefined) {
      throw new RangeError('Expected secret on stdin when --stdin is specified')
    }
    secret = stdinText.replace(/[\r\n]+$/, '')
  } else {
    const envSecret = env[ADMIN_SECRET_ENV_VAR]
    if (envSecret === undefined) {
      throw new RangeError(
        `Missing secret input: pass --stdin or set ${ADMIN_SECRET_ENV_VAR} environment variable`,
      )
    }
    secret = envSecret
  }

  const secretHash = await hashAdminSecret(secret, { scheme: parsed.scheme })
  const account: AdminAccountConfigInput = {
    id: parsed.id,
    role: parsed.role,
    secretHash,
    enabled: !parsed.disabled,
    ...(parsed.displayName !== undefined ? { displayName: parsed.displayName } : {}),
    ...(parsed.allowPermissions !== undefined
      ? { allowPermissions: parsed.allowPermissions }
      : {}),
    ...(parsed.denyPermissions !== undefined
      ? { denyPermissions: parsed.denyPermissions }
      : {}),
  }

  // Self-check output against the server's fail-closed account validator.
  validateAdminAccounts([account])
  return account
}

/**
 * Testable CLI runner returning `{ exitCode, stdout, stderr, account? }`.
 * Never writes directly to `process.stdout` / `process.stderr` or calls `process.exit`.
 */
export async function runAdminHashSecretCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
  stdinText?: string | undefined,
): Promise<RunAdminHashSecretCliResult> {
  try {
    const parsed = parseAdminHashSecretCliArgs(argv)
    if (parsed.help) {
      return {
        exitCode: 0,
        stdout: USAGE_TEXT,
        stderr: '',
      }
    }
    const account = await generateAdminAccountFromCliArgs(argv, env, stdinText)
    return {
      exitCode: 0,
      stdout: `${JSON.stringify(account, null, 2)}\n`,
      stderr: '',
      account,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Error: ${message}\n`,
    }
  }
}

async function readBoundedStdin(maxBytes = MAX_STDIN_BYTES): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of process.stdin) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new RangeError(`Secret read from stdin exceeds maximum size of ${maxBytes} bytes`)
    }
    chunks.push(buf)
  }
  return total === 0 ? '' : Buffer.concat(chunks, total).toString('utf8')
}

async function runCliMain(): Promise<void> {
  const argv = process.argv.slice(2)
  let stdinText: string | undefined
  try {
    const parsed = parseAdminHashSecretCliArgs(argv)
    if (!parsed.help && parsed.useStdin) {
      stdinText = await readBoundedStdin(MAX_STDIN_BYTES)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`Error: ${message}\n`)
    process.exitCode = 1
    return
  }
  const result = await runAdminHashSecretCli(argv, process.env, stdinText)
  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout)
  }
  if (result.stderr.length > 0) {
    process.stderr.write(result.stderr)
  }
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode
  }
}

function safeRealpath(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  safeRealpath(process.argv[1]) === safeRealpath(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  void runCliMain().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`Error: ${message}\n`)
    process.exitCode = 1
  })
}
