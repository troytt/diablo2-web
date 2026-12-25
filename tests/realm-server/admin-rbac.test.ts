/**
 * Comprehensive Multi-Admin Authentication & Fine-Grained RBAC test suite
 * (`tests/realm-server/admin-rbac.test.ts`, Issue #2209 / SPEC_2209.md Rev 2).
 *
 * Covers:
 * - Credential hashing (`scrypt-v1` & `sha256-salted-v1`), fail-closed account validation,
 *   `accountsFile` symlink/FIFO/size/mode hardening (I1), CLI/env precedence, log redaction (C2),
 *   and `tools/admin-hash-secret.ts`.
 * - Full 32-route RBAC authorization matrix across `viewer`, `moderator`, `superadmin`,
 *   `metrics:read`-only (`prom-bot`), custom `allowPermissions`/`denyPermissions` (`deny` wins),
 *   and disabled accounts, plus durable fsynced `403` auditing (including `GET`/`HEAD`).
 * - Secondary `rooms:control_sandbox` enforcement on `/controls/{sandbox,execute,cancel,reset}`
 *   and `ctrl_reset_all` (C3, I5).
 * - Unforgeable audit `actor` & `motd.updatedBy` binding (ignoring `X-Admin-Actor`),
 *   raw-segment `400` preservation & trailing-slash `404` rejection (I2).
 * - Full `startRealmServer({ admin: { accountsFile } })` boot (C1), dual per-IP/per-principal
 *   rate limiting + bounded `scrypt` concurrency queue (C4), empty-secret & Hybrid Mode
 *   colon-token handling (C5), ephemeral HMAC cache, and zero secret leakage in logs/audit.
 */

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {
  Agent as HttpAgent,
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingHttpHeaders,
} from 'node:http'
import { createConnection, type AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type RealmOnlineFlow,
} from '../../src/netproto/index.ts'
import { ROOM_CONTROL_CATALOG } from '../../src/server-host/index.ts'
import {
  ADMIN_PERMISSIONS,
  ADMIN_ROLE_PERMISSIONS,
  ADMIN_SECURITY_HEADERS,
  AdminAuditLog,
  AdminAuthBusyError,
  AdminAuthenticator,
  DEFAULT_ADMIN_SCRYPT_PARAMS,
  LEGACY_ADMIN_PRINCIPAL_ID,
  MAX_ADMIN_ACCOUNTS,
  MAX_ADMIN_ACCOUNTS_FILE_BYTES,
  MAX_ADMIN_CREDENTIAL_LENGTH,
  createAdminRequestHandler,
  doesRoomControlRequireSandbox,
  extractCandidatePrincipalKey,
  getRequiredRoomControlCancelPermission,
  getRequiredRoomControlExecutePermission,
  getRequiredRoomControlResetPermission,
  hashAdminSecretSaltedSha256,
  hashAdminSecretScrypt,
  hashAdminTokenSha256,
  loadAdminAccountsFileSync,
  loadRealmServerConfigFromCli,
  redactLogFields,
  resolveAdminRoutePolicy,
  resolveAdminServerConfig,
  resolveEffectivePermissions,
  startAdminServer,
  startRealmServer,
  validateAdminAccounts,
  verifyAdminSecret,
  type AdminAccountConfigInput,
  type AdminAuditEntry,
  type AdminPermission,
  type AdminRole,
  type AdminServerConfigInput,
  type AdminServerHandle,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { runAdminHashSecretCli } from '../../tools/admin-hash-secret.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')

interface RawHttpResult {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: string
}

function rawHttpRequest(opts: {
  readonly port: number
  readonly method: string
  readonly path: string
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: string | undefined
  readonly agent?: HttpAgent | undefined
}): Promise<RawHttpResult> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        ...(opts.headers !== undefined ? { headers: { ...opts.headers } } : {}),
        ...(opts.agent !== undefined ? { agent: opts.agent } : {}),
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', rejectReq)
    if (opts.body !== undefined) {
      req.write(opts.body)
    }
    req.end()
  })
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  return readFileSync(auditPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as AdminAuditEntry)
}

function assertSecurityHeaders(res: Response): void {
  expect(res.headers.get('content-security-policy')).toBe(
    ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
  )
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.get('x-frame-options')).toBe('DENY')
  expect(res.headers.get('access-control-allow-origin')).toBeNull()
}

function makePatchedD2s(baseBytes: Uint8Array, gold: number): Uint8Array {
  const tables = getDefault113cItemDataTables()
  const decoded = readD2sSave113c(baseBytes, tables)
  return writeD2sSave113c(
    {
      ...decoded,
      attributes: {
        ...decoded.attributes,
        gold,
      },
    },
    tables,
  )
}

function tryCreateFifo(fifoPath: string): boolean {
  if (process.platform === 'win32') return false
  try {
    execFileSync('mkfifo', [fifoPath], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. Hashing, Schema Validation, accountsFile Hardening (I1), CLI & Redaction (C2)
// ═════════════════════════════════════════════════════════════════════════════

describe('Issue #2209: Admin Auth Hashing, Validation, accountsFile Hardening & Hash CLI', () => {
  const tempDirs: string[] = []

  function mkDir(prefix: string): string {
    const dir = makeTempRealmDir(prefix)
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  it('hashes and verifies scrypt-v1 (default & 64B) and sha256-salted-v1 secrets with unique salts and rejects weak/malformed inputs', async () => {
    const secretWithColons = 'My!Secret:With:Colons#2209'

    const hDefault = await hashAdminSecretScrypt(secretWithColons)
    expect(hDefault.scheme).toBe('scrypt-v1')
    expect(hDefault.params).toEqual(DEFAULT_ADMIN_SCRYPT_PARAMS)
    expect(await verifyAdminSecret(secretWithColons, hDefault)).toBe(true)
    expect(await verifyAdminSecret('My!Secret:With:Colons#2208', hDefault)).toBe(false)
    expect(await verifyAdminSecret('', hDefault)).toBe(false)
    expect(await verifyAdminSecret(secretWithColons.slice(0, -1), hDefault)).toBe(false)

    const hFastA = await hashAdminSecretScrypt(secretWithColons, {
      params: FAST_SCRYPT_PARAMS,
      keyLength: 64,
    })
    const hFastB = await hashAdminSecretScrypt(secretWithColons, {
      params: FAST_SCRYPT_PARAMS,
      keyLength: 64,
    })
    expect(hFastA.saltHex).not.toBe(hFastB.saltHex)
    expect(hFastA.hashHex).not.toBe(hFastB.hashHex)
    expect(hFastA.hashHex.length).toBe(128)
    expect(await verifyAdminSecret(secretWithColons, hFastA)).toBe(true)

    const s1 = hashAdminSecretSaltedSha256(secretWithColons)
    const s2 = hashAdminSecretSaltedSha256(secretWithColons)
    expect(s1.scheme).toBe('sha256-salted-v1')
    expect(s1.saltHex).not.toBe(s2.saltHex)
    expect(s1.hashHex.length).toBe(64)
    expect(await verifyAdminSecret(secretWithColons, s1)).toBe(true)
    expect(await verifyAdminSecret('wrong-secret-value-1234', s1)).toBe(false)
    expect(await verifyAdminSecret('', s1)).toBe(false)

    // Reject weak / whitespace / control-char / oversized secrets.
    await expect(hashAdminSecretScrypt('short11char')).rejects.toThrow(RangeError)
    await expect(hashAdminSecretScrypt('a'.repeat(257))).rejects.toThrow(RangeError)
    await expect(hashAdminSecretScrypt('secret with space12')).rejects.toThrow(RangeError)
    await expect(hashAdminSecretScrypt('secret\nnewline123')).rejects.toThrow(RangeError)
    expect(() => hashAdminSecretSaltedSha256('short')).toThrow(RangeError)
    expect(() => hashAdminSecretSaltedSha256('has\ttab123456')).toThrow(RangeError)

    // Reject weak salt lengths & invalid scrypt params (non-power-of-2, DoS ceilings).
    await expect(
      hashAdminSecretScrypt(secretWithColons, { params: FAST_SCRYPT_PARAMS, saltLength: 8 }),
    ).rejects.toThrow(RangeError)
    expect(() => hashAdminSecretSaltedSha256(secretWithColons, { saltLength: 15 })).toThrow(
      RangeError,
    )
    await expect(
      hashAdminSecretScrypt(secretWithColons, { params: { N: 3000, r: 8, p: 1 } }),
    ).rejects.toThrow(RangeError)
    await expect(
      hashAdminSecretScrypt(secretWithColons, { params: { N: 512, r: 8, p: 1 } }),
    ).rejects.toThrow(RangeError)
    await expect(
      hashAdminSecretScrypt(secretWithColons, { params: { N: 1_048_576, r: 8, p: 1 } }),
    ).rejects.toThrow(RangeError)
    await expect(
      hashAdminSecretScrypt(secretWithColons, { params: { N: 65536, r: 8, p: 4 } }),
    ).rejects.toThrow(RangeError)
  })

  it('validates accounts fail-closed (plaintext keys, reserved/duplicate IDs, roles, perms, deny-wins) and resolves role defaults', () => {
    const validHash = hashAdminSecretSaltedSha256('ValidAdminSecret#01')

    // Role default sizes: viewer=9, moderator=15, superadmin=20.
    expect(ADMIN_ROLE_PERMISSIONS.viewer).toHaveLength(9)
    expect(ADMIN_ROLE_PERMISSIONS.moderator).toHaveLength(15)
    expect(ADMIN_ROLE_PERMISSIONS.superadmin).toHaveLength(ADMIN_PERMISSIONS.length)

    // Deny ALWAYS wins over allow and role defaults.
    const eff = resolveEffectivePermissions(
      'viewer',
      ['broadcast:send', 'players:ban'],
      ['players:ban', 'overview:read'],
    )
    expect(eff.permissions.has('broadcast:send')).toBe(true)
    expect(eff.permissions.has('players:ban')).toBe(false)
    expect(eff.permissions.has('overview:read')).toBe(false)
    expect(() => resolveEffectivePermissions('viewer', ['nope:perm'])).toThrow(RangeError)
    expect(() => resolveEffectivePermissions('viewer', undefined, ['bad:perm'])).toThrow(RangeError)

    // Reject plaintext credential keys fail-closed.
    for (const badKey of ['token', 'secret', 'password', 'passwd', 'pass', 'bearer', 'Token']) {
      const entry: Record<string, unknown> = {
        id: 'alice',
        role: 'viewer',
        secretHash: validHash,
      }
      entry[badKey] = 'plaintext-leak'
      expect(() => validateAdminAccounts([entry])).toThrow(/secretHash/i)
    }

    // Reject reserved IDs (case-insensitive).
    for (const reserved of ['system', 'SYSTEM', 'unauthenticated', 'legacy-admin', 'Legacy-Admin']) {
      expect(() =>
        validateAdminAccounts([{ id: reserved, role: 'viewer', secretHash: validHash }]),
      ).toThrow(/reserved/i)
    }

    // Reject duplicate canonical IDs (case-insensitive) & invalid IDs.
    expect(() =>
      validateAdminAccounts([
        { id: 'Alice', role: 'viewer', secretHash: validHash },
        { id: 'alice', role: 'moderator', secretHash: validHash },
      ]),
    ).toThrow(/Duplicate/i)
    for (const badId of ['', 'has:colon', 'has space', 'bad/slash', 'a'.repeat(65)]) {
      expect(() =>
        validateAdminAccounts([{ id: badId, role: 'viewer', secretHash: validHash }]),
      ).toThrow(RangeError)
    }

    // Reject invalid role, non-boolean enabled, bad displayName, and > MAX_ADMIN_ACCOUNTS.
    expect(() =>
      validateAdminAccounts([{ id: 'bob', role: 'owner', secretHash: validHash }]),
    ).toThrow(RangeError)
    expect(() =>
      validateAdminAccounts([
        { id: 'bob', role: 'viewer', secretHash: validHash, enabled: 'yes' },
      ]),
    ).toThrow(TypeError)
    expect(() =>
      validateAdminAccounts([
        { id: 'bob', role: 'viewer', secretHash: validHash, displayName: 'bad\nname' },
      ]),
    ).toThrow(RangeError)

    const tooMany = Array.from({ length: MAX_ADMIN_ACCOUNTS + 1 }, (_, i) => ({
      id: `ops-${i}`,
      role: 'viewer' as const,
      secretHash: validHash,
    }))
    expect(() => validateAdminAccounts(tooMany)).toThrow(RangeError)

    // Candidate principal key extraction helper.
    expect(extractCandidatePrincipalKey('Alice:my:secret')).toBe('alice')
    expect(extractCandidatePrincipalKey('no-colon-legacy-token')).toBeNull()
    expect(extractCandidatePrincipalKey(':empty-id')).toBeNull()
    expect(extractCandidatePrincipalKey('bad/id:secret')).toBeNull()
  })

  it('hardens loadAdminAccountsFileSync (I1: symlink file/dir, FIFO, >256KiB, schema, permissions) & CLI/env precedence', () => {
    const dir = mkDir('d2admin-acctfile-')
    const validHash = hashAdminSecretSaltedSha256('AccountsFileSecret!01')
    const validPayload = JSON.stringify({
      version: 1,
      accounts: [{ id: 'ops-viewer', role: 'viewer', secretHash: validHash }],
    })

    // Valid file with 0600 and 0640 -> insecurePermissions === false.
    const file600 = join(dir, 'admins-600.json')
    writeFileSync(file600, validPayload, { mode: 0o600 })
    chmodSync(file600, 0o600)
    const loaded600 = loadAdminAccountsFileSync(file600)
    expect(loaded600.accounts).toHaveLength(1)
    expect(loaded600.insecurePermissions).toBe(false)

    const file640 = join(dir, 'admins-640.json')
    writeFileSync(file640, validPayload, { mode: 0o640 })
    chmodSync(file640, 0o640)
    expect(loadAdminAccountsFileSync(file640).insecurePermissions).toBe(false)

    // Permissive modes 0660 (group-writable) and 0666 (world-accessible) -> insecurePermissions === true.
    const file660 = join(dir, 'admins-660.json')
    writeFileSync(file660, validPayload)
    chmodSync(file660, 0o660)
    expect(loadAdminAccountsFileSync(file660).insecurePermissions).toBe(true)

    const file666 = join(dir, 'admins-666.json')
    writeFileSync(file666, validPayload)
    chmodSync(file666, 0o666)
    expect(loadAdminAccountsFileSync(file666).insecurePermissions).toBe(true)

    // Symlink target file -> rejected (ELOOP -> RangeError).
    const symFile = join(dir, 'sym-admins.json')
    symlinkSync(file600, symFile)
    expect(() => loadAdminAccountsFileSync(symFile)).toThrow(/symlink/i)

    // Symlink parent directory -> rejected.
    const realSub = join(dir, 'real-sub')
    mkdirSync(realSub)
    const insideSub = join(realSub, 'admins.json')
    writeFileSync(insideSub, validPayload, { mode: 0o600 })
    const symDir = join(dir, 'sym-sub')
    symlinkSync(realSub, symDir)
    expect(() => loadAdminAccountsFileSync(join(symDir, 'admins.json'))).toThrow(/symlink/i)

    // Non-regular file: directory & POSIX FIFO (non-blocking O_NONBLOCK must not hang!).
    const dirTarget = join(dir, 'dir-as-file.json')
    mkdirSync(dirTarget)
    expect(() => loadAdminAccountsFileSync(dirTarget)).toThrow(/regular file/i)

    const fifoPath = join(dir, 'admins.fifo')
    if (tryCreateFifo(fifoPath)) {
      expect(() => loadAdminAccountsFileSync(fifoPath)).toThrow(/regular file/i)
    }

    // Oversized (> 256 KiB) file rejected.
    const hugePath = join(dir, 'huge.json')
    writeFileSync(hugePath, ' '.repeat(MAX_ADMIN_ACCOUNTS_FILE_BYTES + 16), 'utf8')
    expect(() => loadAdminAccountsFileSync(hugePath)).toThrow(/maximum size/i)

    // Malformed JSON, non-object JSON, unsupported version, missing accounts array.
    const badJson = join(dir, 'bad.json')
    writeFileSync(badJson, '{invalid', 'utf8')
    expect(() => loadAdminAccountsFileSync(badJson)).toThrow(/malformed/i)

    const arrJson = join(dir, 'arr.json')
    writeFileSync(arrJson, '[]', 'utf8')
    expect(() => loadAdminAccountsFileSync(arrJson)).toThrow(/JSON object/i)

    const v2Json = join(dir, 'v2.json')
    writeFileSync(v2Json, JSON.stringify({ version: 2, accounts: [] }), 'utf8')
    expect(() => loadAdminAccountsFileSync(v2Json)).toThrow(/version/i)

    // Mutual exclusion (`accounts` + `accountsFile`) & empty/all-disabled accounts without legacy token.
    expect(() =>
      resolveAdminServerConfig(
        {
          accountsFile: file600,
          accounts: [{ id: 'inline', role: 'viewer', secretHash: validHash }],
        },
        dir,
      ),
    ).toThrow(/simultaneously/i)

    expect(() => resolveAdminServerConfig({ accounts: [] }, dir)).toThrow(/token/i)
    expect(() =>
      resolveAdminServerConfig(
        {
          accounts: [{ id: 'disabled-only', role: 'superadmin', secretHash: validHash, enabled: false }],
        },
        dir,
      ),
    ).toThrow(/token/i)

    // CLI/env precedence: file < env < CLI for accountsFile, overriding inline file accounts cleanly.
    const fileA = join(dir, 'file-a.json')
    const fileB = join(dir, 'file-b.json')
    writeFileSync(fileA, validPayload, { mode: 0o600 })
    writeFileSync(fileB, validPayload, { mode: 0o600 })
    const cfgPath = join(dir, 'realm.json')
    writeFileSync(
      cfgPath,
      JSON.stringify({
        tls: false,
        dataDir: dir,
        admin: {
          enabled: true,
          accounts: [{ id: 'from-inline', role: 'viewer', secretHash: validHash }],
        },
      }),
      'utf8',
    )

    const envOverInline = loadRealmServerConfigFromCli([`--config=${cfgPath}`], {
      REALM_ADMIN_ACCOUNTS_FILE: fileA,
    })
    const envAdminInput = envOverInline.admin as AdminServerConfigInput | undefined
    expect(envAdminInput?.accountsFile).toBe(fileA)
    expect(envAdminInput?.accounts).toBeUndefined()
    const resolvedEnv = resolveAdminServerConfig(envAdminInput!, dir)
    expect(resolvedEnv.resolvedAccounts.map((a) => a.id)).toEqual(['ops-viewer'])

    const cliOverEnv = loadRealmServerConfigFromCli(
      [`--config=${cfgPath}`, `--admin-accounts-file=${fileB}`],
      { REALM_ADMIN_ACCOUNTS_FILE: fileA },
    )
    expect(cliOverEnv.admin?.accountsFile).toBe(fileB)

    // Pure multi-admin (no REALM_ADMIN_TOKEN) succeeds; empty REALM_ADMIN_TOKEN="" fails closed.
    const pureMulti = loadRealmServerConfigFromCli(['--dev-no-tls', `--admin-accounts-file=${fileA}`], {})
    expect(pureMulti.admin?.token).toBeUndefined()
    expect(resolveAdminServerConfig(pureMulti.admin!, dir).resolvedAccounts).toHaveLength(1)

    const emptyEnvTok = loadRealmServerConfigFromCli(['--dev-no-tls'], {
      REALM_ADMIN_TOKEN: '',
    })
    expect(() => resolveAdminServerConfig(emptyEnvTok.admin!, dir)).toThrow(/token/i)
  })

  it('exercises tools/admin-hash-secret.ts (scrypt-v1, sha256-salted-v1, rejects --secret) and logger Bearer colon redaction (C2)', async () => {
    const rawSecret = 'CliHash:Secret!2209'

    // scrypt-v1 via --stdin (trims trailing CR/LF only)
    const scryptRes = await runAdminHashSecretCli(
      ['--id=alice-cli', '--role=moderator', '--display-name=Alice Mod', '--stdin'],
      {},
      `${rawSecret}\r\n`,
    )
    expect(scryptRes.exitCode).toBe(0)
    expect(scryptRes.stderr).toBe('')
    expect(scryptRes.stdout).not.toContain(rawSecret)
    expect(scryptRes.account).toBeDefined()
    expect(scryptRes.account!.secretHash.scheme).toBe('scrypt-v1')
    expect(await verifyAdminSecret(rawSecret, scryptRes.account!.secretHash)).toBe(true)

    // sha256-salted-v1 via env var + allow/deny/disabled
    const shaRes = await runAdminHashSecretCli(
      [
        '--id=prom-cli',
        '--role=viewer',
        '--scheme=sha256-salted-v1',
        '--deny=overview:read,audit:read',
        '--allow=broadcast:send',
        '--disabled',
      ],
      { REALM_ADMIN_SECRET_INPUT: rawSecret },
    )
    expect(shaRes.exitCode).toBe(0)
    expect(shaRes.stdout).not.toContain(rawSecret)
    expect(shaRes.account).toMatchObject({
      id: 'prom-cli',
      role: 'viewer',
      enabled: false,
      allowPermissions: ['broadcast:send'],
      denyPermissions: ['overview:read', 'audit:read'],
    })
    expect(shaRes.account!.secretHash.scheme).toBe('sha256-salted-v1')
    expect(await verifyAdminSecret(rawSecret, shaRes.account!.secretHash)).toBe(true)

    // Reject --secret / --password / --token CLI flags & weak secrets.
    for (const badFlag of [
      '--secret=ShouldNotWork123',
      '--password=ShouldNotWork123',
      '--token=ShouldNotWork123',
    ]) {
      const rej = await runAdminHashSecretCli(['--id=bob', '--role=viewer', badFlag], {})
      expect(rej.exitCode).toBe(1)
      expect(rej.stderr).toMatch(/forbidden/i)
    }
    const weakRes = await runAdminHashSecretCli(
      ['--id=bob', '--role=viewer', '--stdin'],
      {},
      'too-short\n',
    )
    expect(weakRes.exitCode).toBe(1)

    const helpRes = await runAdminHashSecretCli(['--help'], {})
    expect(helpRes.exitCode).toBe(0)
    expect(helpRes.stdout).toContain('--stdin')

    // C2: realm-server/logger.ts completely redacts multi-admin Bearer headers including colons!
    const redacted = redactLogFields({
      header: 'Authorization: Bearer alice:My!Secret:123 extra-text',
      nested: {
        msg: 'Failed Bearer root-ops:p@ss:word:99!',
        saltHex: 'deadbeef01234567',
        hashHex: 'cafebabe89abcdef',
      },
    })
    const serialized = JSON.stringify(redacted)
    expect(serialized).toContain('Bearer [REDACTED]')
    expect(serialized).not.toContain('alice:My!Secret:123')
    expect(serialized).not.toContain('My!Secret')
    expect(serialized).not.toContain('root-ops:p@ss:word:99!')
    expect(serialized).not.toContain('deadbeef01234567')
    expect(serialized).not.toContain('cafebabe89abcdef')
  })
})

// ═════════════════════════════════════════════════════════════════════════════
// 2. Full 32-Route RBAC Matrix, Secondary Sandbox Gate (C3/I5), Unforgeable Actor & I2
// ═════════════════════════════════════════════════════════════════════════════

describe('Issue #2209: Full 32-Route RBAC Matrix, Secondary Sandbox Gate & Unforgeable Audit', () => {
  const VIEWER_CRED = 'alice-view:Viewer!Secret:01'
  const MOD_CRED = 'bob-mod:Mod!Secret:02:colon'
  const SUPER_CRED = 'root-ops:Super!Secret:03'
  const PROM_CRED = 'prom-bot:Prom!Secret:04'
  const EVENT_MOD_CRED = 'event-mod:EventMod!Secret:05'
  const DISABLED_CRED = 'disabled-ops:Disabled!Secret:06'

  const ALL_SECRETS = [
    'Viewer!Secret:01',
    'Mod!Secret:02:colon',
    'Super!Secret:03',
    'Prom!Secret:04',
    'EventMod!Secret:05',
    'Disabled!Secret:06',
  ] as const

  let dataDir = ''
  let server!: RealmServerHandle
  let admin!: AdminServerHandle
  const openFlows: RealmOnlineFlow[] = []
  const capturedLogs: string[] = []

  let targetGameId = 0
  let backupVersionId = ''
  let validReplacementD2sBase64 = ''
  const targetAccount = 'rbacacct'
  const targetChar = 'RbacHero'
  const banTargetAccount = 'rbacban'
  const kickAccount = 'rbackick'
  const kickChar = 'RbacKickee'

  function fetchAs(
    cred: string,
    path: string,
    init?: RequestInit & { readonly spoofActor?: string | undefined },
  ): Promise<Response> {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${cred}`)
    if (init?.spoofActor !== undefined) {
      headers.set('X-Admin-Actor', init.spoofActor)
    }
    return fetch(`${admin.url}${path}`, {
      ...init,
      headers,
    })
  }

  async function expectForbiddenAndAudited(
    res: Response,
    expected: {
      readonly actor: string
      readonly role: AdminRole
      readonly requiredPermission: AdminPermission
      readonly method: string
      readonly path: string
      readonly controlId?: string | undefined
    },
  ): Promise<void> {
    expect(res.status, `${expected.actor} ${expected.method} ${expected.path}`).toBe(403)
    expect(res.headers.get('www-authenticate')).toBeNull()
    assertSecurityHeaders(res)

    if (expected.method !== 'HEAD') {
      const body = (await res.json()) as Record<string, unknown>
      expect(body).toMatchObject({
        ok: false,
        code: 'INSUFFICIENT_PERMISSION',
        requiredPermission: expected.requiredPermission,
        role: expected.role,
        error: {
          code: 'INSUFFICIENT_PERMISSION',
          requiredPermission: expected.requiredPermission,
          role: expected.role,
        },
      })
    }

    const entries = readDiskAuditEntries(admin.auditLog.filePath)
    const last = entries[entries.length - 1]
    expect(last).toBeDefined()
    expect(last).toMatchObject({
      actor: expected.actor,
      role: expected.role,
      requiredPermission: expected.requiredPermission,
      method: expected.method,
      path: expected.path,
      ok: false,
      statusCode: 403,
    })
    expect(last!.params).toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
      requiredPermission: expected.requiredPermission,
      role: expected.role,
      ...(expected.controlId !== undefined ? { controlId: expected.controlId } : {}),
    })
  }

  beforeAll(async () => {
    dataDir = makeTempRealmDir('d2realm-rbac-matrix-')
    const accounts: AdminAccountConfigInput[] = [
      {
        id: 'alice-view',
        role: 'viewer',
        displayName: 'Alice Viewer',
        secretHash: await hashAdminSecretScrypt('Viewer!Secret:01', { params: FAST_SCRYPT_PARAMS }),
      },
      {
        id: 'bob-mod',
        role: 'moderator',
        displayName: 'Bob Moderator',
        secretHash: await hashAdminSecretScrypt('Mod!Secret:02:colon', {
          params: FAST_SCRYPT_PARAMS,
        }),
      },
      {
        id: 'root-ops',
        role: 'superadmin',
        displayName: 'Root Ops',
        secretHash: hashAdminSecretSaltedSha256('Super!Secret:03'),
      },
      {
        id: 'prom-bot',
        role: 'viewer',
        displayName: 'Prometheus Bot',
        secretHash: hashAdminSecretSaltedSha256('Prom!Secret:04'),
        denyPermissions: [
          'overview:read',
          'audit:read',
          'rooms:read',
          'players:read',
          'accounts:read',
          'saves:read',
          'motd:read',
          'world_events:read',
        ],
      },
      {
        id: 'event-mod',
        role: 'moderator',
        secretHash: hashAdminSecretSaltedSha256('EventMod!Secret:05'),
        allowPermissions: ['world_events:write', 'players:ban'],
        denyPermissions: ['players:ban'],
      },
      {
        id: 'disabled-ops',
        role: 'superadmin',
        enabled: false,
        secretHash: hashAdminSecretSaltedSha256('Disabled!Secret:06'),
      },
    ]

    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      enableBattleNetEvents: true,
      worldEvents: { scope: 'global', sojThresholdMin: 50, sojThresholdMax: 100 },
      logLevel: 'info',
      logSink: (_entry, line) => {
        capturedLogs.push(line)
      },
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        accounts,
        maxFailedAuthPerMinute: 1_000,
        maxFailedAuthPerPrincipalPerMinute: 1_000,
      },
    })
    admin = server.admin!

    // Seed accounts, character, backup snapshot, and 1 active full-DRLG room with an online player.
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)
    await flow.createAccount(targetAccount, 'PlayerPass123!')
    await flow.login(targetAccount, 'PlayerPass123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: targetChar, classId: 1, expansion: true, ladder: true })
    await seedCharacterAttributes(server, targetChar, { gold: 500, statpts: 5 })

    // Create a second backup snapshot via saveD2s so rollback has a valid versionId.
    const savedBefore = (await server.storage.characters.get(targetChar))!
    const patched = makePatchedD2s(savedBefore.d2sBytes, 777)
    validReplacementD2sBase64 = Buffer.from(patched).toString('base64')
    await server.storage.characters.saveD2s(
      targetChar,
      patched,
      savedBefore.meta.summary,
      'test_seed_backup',
      Date.now(),
    )
    const backups = await server.storage.characters.listBackups(targetChar)
    expect(backups.length).toBeGreaterThanOrEqual(1)
    backupVersionId = backups[0]!.versionId

    // Create secondary accounts for ban/unban/reset-password and kick tests.
    const banFlow = createTestRealmFlow(server.url)
    openFlows.push(banFlow)
    await banFlow.createAccount(banTargetAccount, 'BanPass123!')
    await banFlow.close()
    openFlows.pop()

    const kickFlow = createTestRealmFlow(server.url)
    openFlows.push(kickFlow)
    await kickFlow.createAccount(kickAccount, 'KickPass123!')
    await kickFlow.login(kickAccount, 'KickPass123!')
    await kickFlow.enterRealm()
    await kickFlow.createCharacter({ name: kickChar, classId: 3, expansion: true })
    await kickFlow.selectCharacter(kickChar)
    await kickFlow.createGame({ name: 'RbacMatrixRoom', difficulty: 0, maxPlayers: 8 })
    await kickFlow.joinGame('RbacMatrixRoom')
    await waitUntil(
      () => server.listRooms().some((r) => r.name === 'RbacMatrixRoom' && r.playerCount === 1),
      8_000,
      25,
      'RbacMatrixRoom player attached',
    )
    targetGameId = server.listRooms().find((r) => r.name === 'RbacMatrixRoom')!.gameId
  }, 45_000)

  afterAll(async () => {
    while (openFlows.length > 0) {
      await openFlows.pop()!.close().catch(() => {})
    }
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(dataDir)
  }, 25_000)

  it('enforces the complete 32-route RBAC matrix across viewer, moderator, superadmin, prom-bot, custom overrides, and disabled accounts', async () => {
    // 1. Disabled account MUST return exact 401 identical to unknown account.
    const disabledRes = await fetchAs(DISABLED_CRED, '/admin/api/me')
    const unknownRes = await fetchAs('nonexistent-id:Any!Secret:99', '/admin/api/me')
    expect(disabledRes.status).toBe(401)
    expect(unknownRes.status).toBe(401)
    expect(disabledRes.headers.get('www-authenticate')).toBe('Bearer')
    expect(await disabledRes.json()).toEqual(await unknownRes.json())

    // 2. GET /admin/api/me returns exact identity & permission set for every enabled principal.
    const meExpectations: ReadonlyArray<{
      readonly cred: string
      readonly id: string
      readonly role: AdminRole
      readonly permCount: number
      readonly displayName?: string | undefined
    }> = [
      { cred: VIEWER_CRED, id: 'alice-view', role: 'viewer', permCount: 9, displayName: 'Alice Viewer' },
      { cred: MOD_CRED, id: 'bob-mod', role: 'moderator', permCount: 15, displayName: 'Bob Moderator' },
      { cred: SUPER_CRED, id: 'root-ops', role: 'superadmin', permCount: 20, displayName: 'Root Ops' },
      { cred: PROM_CRED, id: 'prom-bot', role: 'viewer', permCount: 1, displayName: 'Prometheus Bot' },
      { cred: EVENT_MOD_CRED, id: 'event-mod', role: 'moderator', permCount: 15 },
    ]
    for (const exp of meExpectations) {
      const res = await fetchAs(exp.cred, '/admin/api/me')
      expect(res.status).toBe(200)
      assertSecurityHeaders(res)
      const json = (await res.json()) as {
        readonly ok: true
        readonly id: string
        readonly role: AdminRole
        readonly permissions: readonly AdminPermission[]
        readonly legacySingleToken: boolean
        readonly displayName?: string
      }
      expect(json.ok).toBe(true)
      expect(json.id).toBe(exp.id)
      expect(json.role).toBe(exp.role)
      expect(json.legacySingleToken).toBe(false)
      expect(json.permissions).toHaveLength(exp.permCount)
      if (exp.displayName !== undefined) {
        expect(json.displayName).toBe(exp.displayName)
      }
    }

    // 3. Complete table covering EVERY authenticated route/method in SPEC_2209.md §2.4!
    interface RouteCase {
      readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT'
      readonly path: () => string
      readonly requiredPermission: AdminPermission
      readonly body?: () => Record<string, unknown>
      readonly expectedAllowedStatus?: number | undefined
      /** Skip executing destructive allowed actions during matrix pass (tested individually below). */
      readonly deferAllowedExecution?: boolean | undefined
    }

    const matrixRoutes: readonly RouteCase[] = [
      { method: 'GET', path: () => '/admin/metrics', requiredPermission: 'metrics:read' },
      { method: 'HEAD', path: () => '/admin/metrics', requiredPermission: 'metrics:read' },
      {
        method: 'POST',
        path: () => '/admin/metrics',
        requiredPermission: 'metrics:read',
        expectedAllowedStatus: 405,
      },
      { method: 'GET', path: () => '/admin/api/status', requiredPermission: 'overview:read' },
      { method: 'GET', path: () => '/admin/api/audit', requiredPermission: 'audit:read' },
      {
        method: 'POST',
        path: () => '/admin/api/drain',
        requiredPermission: 'server:drain',
        body: () => ({ enabled: false }),
      },
      {
        method: 'POST',
        path: () => '/admin/api/broadcast',
        requiredPermission: 'broadcast:send',
        body: () => ({ scope: 'global', message: 'RBAC broadcast check' }),
      },
      { method: 'GET', path: () => '/admin/api/motd', requiredPermission: 'motd:read' },
      {
        method: 'PUT',
        path: () => '/admin/api/motd',
        requiredPermission: 'motd:write',
        body: () => ({ text: 'RBAC MOTD Check' }),
      },
      { method: 'GET', path: () => '/admin/api/world-events', requiredPermission: 'world_events:read' },
      {
        method: 'POST',
        path: () => '/admin/api/world-events/soj',
        requiredPermission: 'world_events:write',
        body: () => ({ bucket: 'global', delta: 1, triggerIfReached: false, broadcast: false }),
      },
      {
        method: 'POST',
        path: () => '/admin/api/world-events/trigger-dclone',
        requiredPermission: 'world_events:write',
        body: () => ({ bucket: 'global', force: false }),
      },
      { method: 'GET', path: () => '/admin/api/rooms', requiredPermission: 'rooms:read' },
      { method: 'GET', path: () => `/admin/api/rooms/${targetGameId}`, requiredPermission: 'rooms:read' },
      {
        method: 'POST',
        path: () => `/admin/api/rooms/${targetGameId}/close`,
        requiredPermission: 'rooms:close',
        body: () => ({ reason: 'matrix check' }),
        deferAllowedExecution: true,
      },
      {
        method: 'GET',
        path: () => `/admin/api/rooms/${targetGameId}/controls`,
        requiredPermission: 'rooms:read',
      },
      {
        method: 'POST',
        path: () => `/admin/api/rooms/${targetGameId}/controls/sandbox`,
        requiredPermission: 'rooms:control_sandbox',
        body: () => ({ enabled: true }),
        deferAllowedExecution: true,
      },
      {
        method: 'POST',
        path: () => `/admin/api/rooms/${targetGameId}/controls/execute`,
        requiredPermission: 'rooms:control',
        body: () => ({ controlId: 'ctrl_pause', enabled: false }),
      },
      {
        method: 'POST',
        path: () => `/admin/api/rooms/${targetGameId}/controls/cancel`,
        requiredPermission: 'rooms:control',
        body: () => ({ controlId: 'ctrl_pause' }),
      },
      {
        method: 'POST',
        path: () => `/admin/api/rooms/${targetGameId}/controls/reset`,
        requiredPermission: 'rooms:control',
        body: () => ({ confirmed: true }),
      },
      { method: 'GET', path: () => '/admin/api/players', requiredPermission: 'players:read' },
      {
        method: 'POST',
        path: () => `/admin/api/players/${kickChar}/kick`,
        requiredPermission: 'players:kick',
        body: () => ({ reason: 'matrix kick check' }),
        deferAllowedExecution: true,
      },
      { method: 'GET', path: () => '/admin/api/saves', requiredPermission: 'saves:read' },
      { method: 'GET', path: () => `/admin/api/saves/${targetChar}`, requiredPermission: 'saves:read' },
      {
        method: 'GET',
        path: () => `/admin/api/saves/${targetChar}/export`,
        requiredPermission: 'saves:read',
      },
      {
        method: 'GET',
        path: () => `/admin/api/saves/${targetChar}/backups`,
        requiredPermission: 'saves:read',
      },
      {
        method: 'POST',
        path: () => `/admin/api/saves/${targetChar}/import`,
        requiredPermission: 'saves:write',
        body: () => ({ d2sBase64: validReplacementD2sBase64, reason: 'rbac import test' }),
      },
      {
        method: 'POST',
        path: () => `/admin/api/saves/${targetChar}/rollback`,
        requiredPermission: 'saves:write',
        body: () => ({ versionId: backupVersionId, reason: 'rbac rollback test' }),
      },
      { method: 'GET', path: () => '/admin/api/accounts', requiredPermission: 'accounts:read' },
      {
        method: 'GET',
        path: () => `/admin/api/accounts/${banTargetAccount}`,
        requiredPermission: 'accounts:read',
      },
      {
        method: 'POST',
        path: () => `/admin/api/accounts/${banTargetAccount}/ban`,
        requiredPermission: 'players:ban',
        body: () => ({ reason: 'rbac ban test' }),
      },
      {
        method: 'POST',
        path: () => `/admin/api/accounts/${banTargetAccount}/unban`,
        requiredPermission: 'players:ban',
        body: () => ({}),
      },
      {
        method: 'POST',
        path: () => `/admin/api/accounts/${banTargetAccount}/reset-password`,
        requiredPermission: 'players:password_reset',
        body: () => ({ newPassword: 'ResetRbacPass456!' }),
      },
    ]

    // Verify resolveAdminRoutePolicy declaratively matches every single matrix entry & rejects trailing slashes!
    expect(resolveAdminRoutePolicy('GET', '/admin/api/me')).toEqual({ kind: 'authenticated_self' })
    for (const rc of matrixRoutes) {
      const p = rc.path()
      const policy = resolveAdminRoutePolicy(rc.method, p)
      if (rc.method === 'POST' && p === '/admin/metrics') {
        expect(policy).toEqual({
          kind: 'method_not_allowed',
          allow: 'GET, HEAD',
          permission: 'metrics:read',
        })
      } else {
        expect(policy, `policy for ${rc.method} ${p}`).toEqual({
          kind: 'require',
          permission: rc.requiredPermission,
        })
      }
      // Trailing slash must fail closed as not_found!
      expect(resolveAdminRoutePolicy(rc.method, `${p}/`)).toEqual({ kind: 'not_found' })
    }

    const principals: ReadonlyArray<{
      readonly cred: string
      readonly id: string
      readonly role: AdminRole
      readonly perms: ReadonlySet<AdminPermission>
    }> = [
      {
        cred: VIEWER_CRED,
        id: 'alice-view',
        role: 'viewer',
        perms: resolveEffectivePermissions('viewer').permissions,
      },
      {
        cred: MOD_CRED,
        id: 'bob-mod',
        role: 'moderator',
        perms: resolveEffectivePermissions('moderator').permissions,
      },
      {
        cred: SUPER_CRED,
        id: 'root-ops',
        role: 'superadmin',
        perms: resolveEffectivePermissions('superadmin').permissions,
      },
      {
        cred: PROM_CRED,
        id: 'prom-bot',
        role: 'viewer',
        perms: new Set<AdminPermission>(['metrics:read']),
      },
      {
        cred: EVENT_MOD_CRED,
        id: 'event-mod',
        role: 'moderator',
        perms: resolveEffectivePermissions(
          'moderator',
          ['world_events:write', 'players:ban'],
          ['players:ban'],
        ).permissions,
      },
    ]

    for (const rc of matrixRoutes) {
      const p = rc.path()
      for (const principal of principals) {
        const allowed = principal.perms.has(rc.requiredPermission)
        if (allowed && rc.deferAllowedExecution) continue

        const payload = rc.body !== undefined ? JSON.stringify(rc.body()) : undefined
        const res = await fetchAs(principal.cred, p, {
          method: rc.method,
          ...(payload !== undefined
            ? { headers: { 'Content-Type': 'application/json' }, body: payload }
            : {}),
        })

        if (!allowed) {
          await expectForbiddenAndAudited(res, {
            actor: principal.id,
            role: principal.role,
            requiredPermission: rc.requiredPermission,
            method: rc.method,
            path: p,
          })
        } else {
          const wantStatus = rc.expectedAllowedStatus ?? 200
          expect(
            res.status,
            `allowed ${principal.id} ${rc.method} ${p}`,
          ).toBe(wantStatus)
          assertSecurityHeaders(res)
          if (wantStatus === 405) {
            expect(res.headers.get('allow')).toBe('GET, HEAD')
          }
        }
      }
    }

    // Verify a principal lacking `metrics:read` gets 403 (not 405) on POST /admin/metrics!
    const noMetricsAdmin = await startAdminServer(server, {
      host: '127.0.0.1',
      port: 0,
      accounts: [
        {
          id: 'no-metrics',
          role: 'viewer',
          denyPermissions: ['metrics:read'],
          secretHash: hashAdminSecretSaltedSha256('NoMetricsSecret!07'),
        },
      ],
    })
    try {
      const postMetricsDenied = await fetch(`${noMetricsAdmin.url}/admin/metrics`, {
        method: 'POST',
        headers: { Authorization: 'Bearer no-metrics:NoMetricsSecret!07' },
      })
      expect(postMetricsDenied.status).toBe(403)
      expect(await postMetricsDenied.json()).toMatchObject({
        ok: false,
        code: 'INSUFFICIENT_PERMISSION',
        requiredPermission: 'metrics:read',
      })
      const headMetricsDenied = await fetch(`${noMetricsAdmin.url}/admin/metrics`, {
        method: 'HEAD',
        headers: { Authorization: 'Bearer no-metrics:NoMetricsSecret!07' },
      })
      expect(headMetricsDenied.status).toBe(403)
      const noMetricsAudits = readDiskAuditEntries(noMetricsAdmin.auditLog.filePath)
      expect(
        noMetricsAudits.some(
          (e) =>
            e.actor === 'no-metrics' &&
            e.method === 'HEAD' &&
            e.path === '/admin/metrics' &&
            e.statusCode === 403 &&
            e.requiredPermission === 'metrics:read',
        ),
      ).toBe(true)
    } finally {
      await noMetricsAdmin.close()
    }

    // Keep-alive socket hygiene: after a 403 on an unread POST body, subsequent requests on a
    // keep-alive HTTP agent MUST still succeed cleanly (Connection: close properly handled).
    const agent = new HttpAgent({ keepAlive: true, maxSockets: 1 })
    try {
      const deniedPost = await rawHttpRequest({
        port: admin.port,
        method: 'POST',
        path: '/admin/api/drain',
        headers: {
          Authorization: `Bearer ${VIEWER_CRED}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ enabled: true, reason: 'unread-body-check'.repeat(5) }),
        agent,
      })
      expect(deniedPost.status).toBe(403)
      expect(deniedPost.headers.connection).toBe('close')

      const followUp = await rawHttpRequest({
        port: admin.port,
        method: 'GET',
        path: '/admin/api/status',
        headers: { Authorization: `Bearer ${VIEWER_CRED}` },
        agent,
      })
      expect(followUp.status).toBe(200)
    } finally {
      agent.destroy()
    }
  }, 40_000)

  it('enforces secondary rooms:control_sandbox gate (C3 & I5) across execute, cancel, reset, ctrl_reset_all, and full catalog', async () => {
    // 1. Verify catalog parity for all 55 controls in ROOM_CONTROL_CATALOG (41 sandbox controls).
    const sandboxCatalogCount = ROOM_CONTROL_CATALOG.filter((s) => s.requiresSandbox).length
    expect(sandboxCatalogCount).toBe(41)
    for (const spec of ROOM_CONTROL_CATALOG) {
      expect(doesRoomControlRequireSandbox(spec.id)).toBe(spec.requiresSandbox)
      const expectedPerm: AdminPermission = spec.requiresSandbox
        ? 'rooms:control_sandbox'
        : 'rooms:control'
      expect(getRequiredRoomControlExecutePermission(spec.id, false)).toBe(expectedPerm)
      expect(getRequiredRoomControlExecutePermission(spec.id, true)).toBe('rooms:control_sandbox')
      expect(getRequiredRoomControlCancelPermission(spec.id)).toBe(expectedPerm)
    }
    expect(getRequiredRoomControlResetPermission({ sandbox: false, active: {} })).toBe('rooms:control')
    expect(getRequiredRoomControlResetPermission({ sandbox: true, active: {} })).toBe(
      'rooms:control_sandbox',
    )

    // 2. Moderator CAN execute & cancel non-sandbox live controls (`ctrl_pause`, `ctrl_announce`),
    // and CAN reset a clean room.
    const modPauseOn = await fetchAs(MOD_CRED, `/admin/api/rooms/${targetGameId}/controls/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true }),
    })
    expect(modPauseOn.status).toBe(200)

    const modPauseCancel = await fetchAs(
      MOD_CRED,
      `/admin/api/rooms/${targetGameId}/controls/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'ctrl_pause' }),
      },
    )
    expect(modPauseCancel.status).toBe(200)

    const modAnnounce = await fetchAs(
      MOD_CRED,
      `/admin/api/rooms/${targetGameId}/controls/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'ctrl_announce', opts: { text: 'Moderator room notice' } }),
      },
    )
    expect(modAnnounce.status).toBe(200)

    const modResetClean = await fetchAs(
      MOD_CRED,
      `/admin/api/rooms/${targetGameId}/controls/reset`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      },
    )
    expect(modResetClean.status).toBe(200)

    const modResetAllClean = await fetchAs(
      MOD_CRED,
      `/admin/api/rooms/${targetGameId}/controls/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'ctrl_reset_all', confirmed: true }),
      },
    )
    expect(modResetAllClean.status).toBe(200)

    // 3. Moderator is DENIED 403 rooms:control_sandbox on sandbox controls, enableSandbox:true,
    // padded controlId with invalid params (403 BEFORE 400 — I5!), and sandbox /controls/cancel.
    const modSandboxExecuteCases: ReadonlyArray<{
      readonly body: Record<string, unknown>
      readonly expectedControlId: string
    }> = [
      { body: { controlId: 'fun_gold_rain', enabled: true }, expectedControlId: 'fun_gold_rain' },
      { body: { controlId: 'fun_all_cows', enabled: true }, expectedControlId: 'fun_all_cows' },
      { body: { controlId: 'ctrl_kill_all', confirmed: true }, expectedControlId: 'ctrl_kill_all' },
      { body: { controlId: 'boost_drop_rate', value: '5x' }, expectedControlId: 'boost_drop_rate' },
      {
        body: { controlId: 'boost_players_n', value: 8 },
        expectedControlId: 'boost_players_n',
      },
      {
        body: { controlId: 'ctrl_pause', enabled: true, enableSandbox: true },
        expectedControlId: 'ctrl_pause',
      },
      {
        // I5: padded controlId + invalid extra params MUST yield 403 BEFORE 400!
        body: { controlId: '  fun_gold_rain  ', value: { nested: 'bad' }, enableSandbox: 'nope' },
        expectedControlId: 'fun_gold_rain',
      },
    ]

    for (const tc of modSandboxExecuteCases) {
      const res = await fetchAs(MOD_CRED, `/admin/api/rooms/${targetGameId}/controls/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tc.body),
      })
      await expectForbiddenAndAudited(res, {
        actor: 'bob-mod',
        role: 'moderator',
        requiredPermission: 'rooms:control_sandbox',
        method: 'POST',
        path: `/admin/api/rooms/${targetGameId}/controls/execute`,
        controlId: tc.expectedControlId,
      })
    }

    for (const sandboxCancelId of ['fun_gold_rain', 'boost_drop_rate', '  fun_all_cows  ']) {
      const res = await fetchAs(MOD_CRED, `/admin/api/rooms/${targetGameId}/controls/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: sandboxCancelId, autoBroadcast: 'bad-type' }),
      })
      await expectForbiddenAndAudited(res, {
        actor: 'bob-mod',
        role: 'moderator',
        requiredPermission: 'rooms:control_sandbox',
        method: 'POST',
        path: `/admin/api/rooms/${targetGameId}/controls/cancel`,
        controlId: sandboxCancelId.trim(),
      })
    }

    // 4. Superadmin enables sandbox and activates `fun_gold_rain`.
    const superSandbox = await fetchAs(
      SUPER_CRED,
      `/admin/api/rooms/${targetGameId}/controls/sandbox`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      },
    )
    expect(superSandbox.status).toBe(200)

    const superGoldRain = await fetchAs(
      SUPER_CRED,
      `/admin/api/rooms/${targetGameId}/controls/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: true }),
      },
    )
    expect(superGoldRain.status).toBe(200)

    // 5. C3: Once room is sandboxed / has active sandbox modifiers, moderator is DENIED 403 on
    // BOTH `POST /controls/reset` AND `POST /controls/execute { controlId: 'ctrl_reset_all' }`!
    const modResetSandboxed = await fetchAs(
      MOD_CRED,
      `/admin/api/rooms/${targetGameId}/controls/reset`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      },
    )
    await expectForbiddenAndAudited(modResetSandboxed, {
      actor: 'bob-mod',
      role: 'moderator',
      requiredPermission: 'rooms:control_sandbox',
      method: 'POST',
      path: `/admin/api/rooms/${targetGameId}/controls/reset`,
      controlId: 'ctrl_reset_all',
    })

    const modResetAllSandboxed = await fetchAs(
      MOD_CRED,
      `/admin/api/rooms/${targetGameId}/controls/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'ctrl_reset_all', confirmed: true }),
      },
    )
    await expectForbiddenAndAudited(modResetAllSandboxed, {
      actor: 'bob-mod',
      role: 'moderator',
      requiredPermission: 'rooms:control_sandbox',
      method: 'POST',
      path: `/admin/api/rooms/${targetGameId}/controls/execute`,
      controlId: 'ctrl_reset_all',
    })

    // Superadmin succeeds on cancelling `fun_gold_rain` and resetting the sandboxed room!
    const superCancelGold = await fetchAs(
      SUPER_CRED,
      `/admin/api/rooms/${targetGameId}/controls/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'fun_gold_rain' }),
      },
    )
    expect(superCancelGold.status).toBe(200)

    const superResetSandboxed = await fetchAs(
      SUPER_CRED,
      `/admin/api/rooms/${targetGameId}/controls/reset`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      },
    )
    expect(superResetSandboxed.status).toBe(200)
  })

  it('binds audit actor & motd.updatedBy unforgeably, preserves raw-segment 400 (I2), rejects trailing slashes, and leaks zero secrets', async () => {
    // 1. Moderator spoofing X-Admin-Actor: root-ops / system -> ALWAYS recorded as 'bob-mod'!
    const motdRes = await fetchAs(MOD_CRED, '/admin/api/motd', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      spoofActor: 'root-ops',
      body: JSON.stringify({ text: 'Unforgeable MOTD' }),
    })
    expect(motdRes.status).toBe(200)
    const motdBody = (await motdRes.json()) as { readonly motd: { readonly updatedBy?: string } }
    expect(motdBody.motd.updatedBy).toBe('bob-mod')

    const bcRes = await fetchAs(MOD_CRED, '/admin/api/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      spoofActor: 'system',
      body: JSON.stringify({ scope: 'global', message: 'Unforgeable audit actor' }),
    })
    expect(bcRes.status).toBe(200)

    const diskEntries = readDiskAuditEntries(admin.auditLog.filePath)
    const lastTwo = diskEntries.slice(-2)
    expect(lastTwo[0]).toMatchObject({
      actor: 'bob-mod',
      role: 'moderator',
      method: 'PUT',
      path: '/admin/api/motd',
      ok: true,
    })
    expect(lastTwo[1]).toMatchObject({
      actor: 'bob-mod',
      role: 'moderator',
      method: 'POST',
      path: '/admin/api/broadcast',
      ok: true,
    })

    // 2. I2: Raw-segment 400 preserved for authorized callers; unauthorized callers still get 403!
    expect((await fetchAs(SUPER_CRED, '/admin/api/rooms/abc')).status).toBe(400)
    const promBadRoom = await fetchAs(PROM_CRED, '/admin/api/rooms/abc')
    expect(promBadRoom.status).toBe(403)
    expect(await promBadRoom.json()).toMatchObject({
      ok: false,
      code: 'INSUFFICIENT_PERMISSION',
      requiredPermission: 'rooms:read',
    })

    const rawTraversal = await rawHttpRequest({
      port: admin.port,
      method: 'GET',
      path: '/admin/api/saves/..%2ffoo',
      headers: { Authorization: `Bearer ${SUPER_CRED}` },
    })
    expect(rawTraversal.status).toBe(400)

    // Trailing slashes on API paths -> 404 NOT_FOUND.
    for (const trailingPath of [
      '/admin/api/status/',
      '/admin/api/drain/',
      `/admin/api/rooms/${targetGameId}/close/`,
    ]) {
      const r = await fetchAs(SUPER_CRED, trailingPath, {
        method: trailingPath.includes('status') ? 'GET' : 'POST',
      })
      expect(r.status, trailingPath).toBe(404)
    }

    // 3. Deferred allowed actions: moderator can kick player AND close room!
    const kickRes = await fetchAs(MOD_CRED, `/admin/api/players/${kickChar}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      spoofActor: 'fake-actor',
      body: JSON.stringify({ reason: 'Mod kick check' }),
    })
    expect(kickRes.status).toBe(200)
    const afterKick = readDiskAuditEntries(admin.auditLog.filePath)
    expect(afterKick[afterKick.length - 1]).toMatchObject({
      actor: 'bob-mod',
      role: 'moderator',
      method: 'POST',
      path: `/admin/api/players/${kickChar}/kick`,
      ok: true,
    })

    const closeRes = await fetchAs(MOD_CRED, `/admin/api/rooms/${targetGameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      spoofActor: 'legacy-admin',
      body: JSON.stringify({ reason: 'Mod close check' }),
    })
    expect(closeRes.status).toBe(200)
    const afterClose = readDiskAuditEntries(admin.auditLog.filePath)
    expect(afterClose[afterClose.length - 1]).toMatchObject({
      actor: 'bob-mod',
      role: 'moderator',
      method: 'POST',
      path: `/admin/api/rooms/${targetGameId}/close`,
      ok: true,
    })

    // 4. Zero secrets / saltHex / hashHex leaked in structured logs or disk audit log!
    const combinedLogs = capturedLogs.join('\n')
    const rawAuditText = readFileSync(admin.auditLog.filePath, 'utf8')
    for (const secret of ALL_SECRETS) {
      expect(combinedLogs).not.toContain(secret)
      expect(rawAuditText).not.toContain(secret)
    }
    expect(combinedLogs).not.toContain('saltHex')
    expect(combinedLogs).not.toContain('hashHex')
  })
})

// ═════════════════════════════════════════════════════════════════════════════
// 3. Auth Security Hardening: C1 Boot, C4 Dual Limiter & Scrypt Queue, C5 Hybrid/Empty, Cache
// ═════════════════════════════════════════════════════════════════════════════

describe('Issue #2209: Auth Security Hardening (C1, C4, C5, Hybrid Mode & Ephemeral Cache)', () => {
  const dirs: string[] = []
  const servers: RealmServerHandle[] = []
  const admins: AdminServerHandle[] = []

  afterEach(async () => {
    while (admins.length > 0) {
      await admins.pop()!.close().catch(() => {})
    }
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  }, 20_000)

  it('boots startRealmServer directly with admin.accountsFile (C1), logs 0660 warning, and verifies Hybrid Mode + colon legacy token (C5)', async () => {
    const dir = makeTempRealmDir('d2realm-rbac-c1-')
    dirs.push(dir)
    const accountsFile = join(dir, 'admins.json')
    const scryptSecret = 'ScryptFileSecret!99'
    const legacyColonToken = 'legacy-prefix:colon-secret-2209'
    const accountHash = await hashAdminSecretScrypt(scryptSecret, { params: FAST_SCRYPT_PARAMS })
    writeFileSync(
      accountsFile,
      JSON.stringify({
        version: 1,
        accounts: [
          {
            id: 'alice-file',
            role: 'viewer',
            displayName: 'File Viewer',
            secretHash: accountHash,
          },
        ],
      }),
      'utf8',
    )
    // Group-writable 0660 triggers permissive warning without crashing boot.
    chmodSync(accountsFile, 0o660)

    const logs: string[] = []
    const srv = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'info',
      logSink: (_e, line) => logs.push(line),
      scryptParams: FAST_SCRYPT_PARAMS,
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        accountsFile,
        token: legacyColonToken,
        maxFailedAuthPerMinute: 20,
        maxFailedAuthPerPrincipalPerMinute: 3,
      },
    })
    servers.push(srv)
    const adm = srv.admin!

    // Permissive-file warning emitted; zero secrets or hashes in startup logs!
    const joinedLogs = logs.join('\n')
    expect(joinedLogs).toMatch(/permissive permissions/i)
    expect(joinedLogs).not.toContain(scryptSecret)
    expect(joinedLogs).not.toContain(legacyColonToken)
    expect(joinedLogs).not.toContain(accountHash.saltHex)
    expect(joinedLogs).not.toContain(accountHash.hashHex)

    // Multi-admin scrypt account works (and populates ephemeral HMAC cache).
    const meMulti1 = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: `Bearer alice-file:${scryptSecret}` },
    })
    expect(meMulti1.status).toBe(200)
    expect(await meMulti1.json()).toMatchObject({
      ok: true,
      id: 'alice-file',
      role: 'viewer',
      legacySingleToken: false,
      displayName: 'File Viewer',
    })

    // Cached repeat succeeds, while wrong secret for SAME cached principal still fails 401!
    const meMulti2 = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: `Bearer alice-file:${scryptSecret}` },
    })
    expect(meMulti2.status).toBe(200)
    const wrongSamePrincipal = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: `Bearer alice-file:WrongSecret!9999` },
    })
    expect(wrongSamePrincipal.status).toBe(401)

    // C5: Empty-secret `Bearer <id>:` and >512-byte credential rejected uniformly with 401!
    const emptyExisting = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: 'Bearer alice-file:' },
    })
    const emptyUnknown = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: 'Bearer unknown-id:' },
    })
    const oversizedCred = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: `Bearer alice-file:${'x'.repeat(MAX_ADMIN_CREDENTIAL_LENGTH)}` },
    })
    expect(emptyExisting.status).toBe(401)
    expect(emptyUnknown.status).toBe(401)
    expect(oversizedCred.status).toBe(401)
    expect(await emptyExisting.json()).toEqual(await emptyUnknown.json())

    // C5: Hybrid Mode legacy token containing `:` authenticates as `legacy-admin`, ignores
    // X-Admin-Actor, AND clears `principalAuthLimiter` for `legacy-prefix`!
    // First record 2 failed guesses against `legacy-prefix:...` (cap = 3).
    expect(
      (
        await fetch(`${adm.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer legacy-prefix:bad-guess-1' },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${adm.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer legacy-prefix:bad-guess-2' },
        })
      ).status,
    ).toBe(401)

    // Now authenticate with the valid colon-containing legacy token -> MUST succeed & reset limiter!
    const meLegacy = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: `Bearer ${legacyColonToken}` },
    })
    expect(meLegacy.status).toBe(200)
    expect(await meLegacy.json()).toMatchObject({
      ok: true,
      id: LEGACY_ADMIN_PRINCIPAL_ID,
      role: 'superadmin',
      legacySingleToken: true,
    })

    // Because `principalAuthLimiter` was cleared for `legacy-prefix`, 2 more bad guesses still return 401 (not immediate 429)!
    expect(
      (
        await fetch(`${adm.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer legacy-prefix:bad-guess-3' },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${adm.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer legacy-prefix:bad-guess-4' },
        })
      ).status,
    ).toBe(401)

    // Legacy token ignores X-Admin-Actor for BOTH motd.updatedBy and audit actor!
    const legacyMotd = await fetch(`${adm.url}/admin/api/motd`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${legacyColonToken}`,
        'Content-Type': 'application/json',
        'X-Admin-Actor': 'alice-file',
      },
      body: JSON.stringify({ text: 'Hybrid Legacy MOTD' }),
    })
    expect(legacyMotd.status).toBe(200)
    const legacyMotdBody = (await legacyMotd.json()) as {
      readonly motd: { readonly updatedBy?: string }
    }
    expect(legacyMotdBody.motd.updatedBy).toBe(LEGACY_ADMIN_PRINCIPAL_ID)
    const audits = readDiskAuditEntries(adm.auditLog.filePath)
    expect(audits[audits.length - 1]).toMatchObject({
      actor: LEGACY_ADMIN_PRINCIPAL_ID,
      role: 'superadmin',
      method: 'PUT',
      path: '/admin/api/motd',
      ok: true,
    })
  })

  it('enforces dual per-IP & per-principal rate limits (viewer cannot reset IP limiter!) and bounded scrypt concurrency queue (C4)', async () => {
    const dir = makeTempRealmDir('d2realm-rbac-c4-')
    dirs.push(dir)
    const srv = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
    })
    servers.push(srv)

    const viewerHash = hashAdminSecretSaltedSha256('ViewerRate!Secret1')
    const superHash = hashAdminSecretSaltedSha256('SuperRate!Secret2')

    // 1. Per-IP limiter NOT reset by valid viewer login!
    const ipLimitAdmin = await startAdminServer(srv, {
      host: '127.0.0.1',
      port: 0,
      accounts: [
        { id: 'view-rl', role: 'viewer', secretHash: viewerHash },
        { id: 'super-rl', role: 'superadmin', secretHash: superHash },
      ],
      maxFailedAuthPerMinute: 3,
      maxFailedAuthPerPrincipalPerMinute: 10,
    })
    admins.push(ipLimitAdmin)

    // 2 bad guesses against super-rl -> 401, 401
    expect(
      (
        await fetch(`${ipLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:wrong1' },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${ipLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:wrong2' },
        })
      ).status,
    ).toBe(401)

    // Valid viewer login succeeds (200), MUST NOT reset per-IP failure counter!
    expect(
      (
        await fetch(`${ipLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer view-rl:ViewerRate!Secret1' },
        })
      ).status,
    ).toBe(200)

    // 3rd bad guess hits IP cap (3), so next request is 429 RATE_LIMITED!
    expect(
      (
        await fetch(`${ipLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:wrong3' },
        })
      ).status,
    ).toBe(401)
    const ipBlocked = await fetch(`${ipLimitAdmin.url}/admin/api/me`, {
      headers: { Authorization: 'Bearer view-rl:ViewerRate!Secret1' },
    })
    expect(ipBlocked.status).toBe(429)
    expect(Number(ipBlocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await ipBlocked.json()).toMatchObject({ ok: false, code: 'RATE_LIMITED' })

    // 2. Per-principal limiter clears on valid auth and isolates principals when IP cap is higher!
    const principalLimitAdmin = await startAdminServer(srv, {
      host: '127.0.0.1',
      port: 0,
      accounts: [
        { id: 'view-rl', role: 'viewer', secretHash: viewerHash },
        { id: 'super-rl', role: 'superadmin', secretHash: superHash },
      ],
      maxFailedAuthPerMinute: 50,
      maxFailedAuthPerPrincipalPerMinute: 2,
    })
    admins.push(principalLimitAdmin)

    // 1 failure on super-rl, then 1 valid auth on super-rl -> clears super-rl counter!
    expect(
      (
        await fetch(`${principalLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:wrong-a' },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${principalLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:SuperRate!Secret2' },
        })
      ).status,
    ).toBe(200)

    // Now 2 consecutive failures lock out ONLY super-rl (429), while view-rl still succeeds (200)!
    expect(
      (
        await fetch(`${principalLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:wrong-b' },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${principalLimitAdmin.url}/admin/api/me`, {
          headers: { Authorization: 'Bearer super-rl:wrong-c' },
        })
      ).status,
    ).toBe(401)
    const principalBlocked = await fetch(`${principalLimitAdmin.url}/admin/api/me`, {
      headers: { Authorization: 'Bearer super-rl:SuperRate!Secret2' },
    })
    expect(principalBlocked.status).toBe(429)
    expect(Number(principalBlocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)

    const unaffectedViewer = await fetch(`${principalLimitAdmin.url}/admin/api/me`, {
      headers: { Authorization: 'Bearer view-rl:ViewerRate!Secret1' },
    })
    expect(unaffectedViewer.status).toBe(200)

    // 3. Bounded scrypt concurrency queue (AdminAuthBusyError + beforeScrypt + HTTP 429).
    const slowScryptHash = await hashAdminSecretScrypt('QueueScrypt!Secret3', {
      params: DEFAULT_ADMIN_SCRYPT_PARAMS,
    })
    const resolvedSlow = validateAdminAccounts([
      { id: 'queue-user', role: 'viewer', secretHash: slowScryptHash },
    ])

    const tightAuth = new AdminAuthenticator({
      accounts: resolvedSlow,
      cacheTtlMs: 0,
      maxConcurrentScrypt: 1,
      maxQueuedScrypt: 1,
    })

    // Fire 5 concurrent uncached scrypt verifications -> at least 3 overflow with AdminAuthBusyError!
    const burstSettled = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        tightAuth.authenticate(`queue-user:WrongBurstSecret!${i}`),
      ),
    )
    const busyRejections = burstSettled.filter(
      (r): r is PromiseRejectedResult =>
        r.status === 'rejected' && r.reason instanceof AdminAuthBusyError,
    )
    expect(busyRejections.length).toBeGreaterThanOrEqual(3)
    expect((busyRejections[0]!.reason as AdminAuthBusyError).code).toBe('RATE_LIMITED')

    // Dequeue-time `beforeScrypt` hook aborts with AdminAuthBusyError(retryAfterSec).
    await expect(
      tightAuth.authenticate('queue-user:QueueScrypt!Secret3', {
        beforeScrypt: () => ({ blocked: true, retryAfterSec: 17 }),
      }),
    ).rejects.toMatchObject({
      name: 'AdminAuthBusyError',
      code: 'RATE_LIMITED',
      retryAfterSec: 17,
    })

    // End-to-end HTTP 429 RATE_LIMITED mapping when scrypt queue overflows!
    const httpQueueAuth = new AdminAuthenticator({
      accounts: resolvedSlow,
      cacheTtlMs: 0,
      maxConcurrentScrypt: 1,
      maxQueuedScrypt: 0,
    })
    const handler = createAdminRequestHandler({
      realm: srv,
      auditLog: new AdminAuditLog(join(dir, 'audit', 'queue-audit.ndjson')),
      uiHtml: Buffer.from('<!doctype html><html></html>', 'utf8'),
      authenticator: httpQueueAuth,
      maxJsonBodyBytes: 64 * 1024,
      maxSaveImportBytes: 32 * 1024,
      maxFailedAuthPerMinute: 1_000,
      maxFailedAuthPerPrincipalPerMinute: 1_000,
    })
    const queueServer = createHttpServer((req, res) => {
      void handler(req, res)
    })
    await new Promise<void>((res) => queueServer.listen(0, '127.0.0.1', () => res()))
    const queuePort = (queueServer.address() as AddressInfo).port
    try {
      const httpBurst = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          fetch(`http://127.0.0.1:${queuePort}/admin/api/me`, {
            headers: { Authorization: `Bearer queue-user:WrongHttpBurst!${i}` },
          }),
        ),
      )
      const statuses = httpBurst.map((r) => r.status)
      expect(statuses).toContain(429)
      const first429 = httpBurst.find((r) => r.status === 429)!
      expect(Number(first429.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
      expect(await first429.json()).toMatchObject({ ok: false, code: 'RATE_LIMITED' })
    } finally {
      await new Promise<void>((res) => queueServer.close(() => res()))
    }

    // Direct createAdminRequestHandler fail-closed when both authenticator and tokenSha256 omitted.
    expect(() =>
      createAdminRequestHandler({
        realm: srv,
        auditLog: new AdminAuditLog(join(dir, 'audit', 'empty.ndjson')),
        uiHtml: Buffer.from('<!doctype html><html></html>', 'utf8'),
        maxJsonBodyBytes: 64 * 1024,
        maxSaveImportBytes: 32 * 1024,
        maxFailedAuthPerMinute: 30,
      }),
    ).toThrow(RangeError)

    // Legacy single-token tokenSha256 fallback works seamlessly on createAdminRequestHandler.
    const legacyTok = 'compat-direct-handler-token-2209'
    const legacyHandler = createAdminRequestHandler({
      realm: srv,
      auditLog: new AdminAuditLog(join(dir, 'audit', 'compat.ndjson')),
      uiHtml: Buffer.from('<!doctype html><html></html>', 'utf8'),
      tokenSha256: hashAdminTokenSha256(legacyTok),
      maxJsonBodyBytes: 64 * 1024,
      maxSaveImportBytes: 32 * 1024,
      maxFailedAuthPerMinute: 30,
    })
    const compatServer = createHttpServer((req, res) => {
      void legacyHandler(req, res)
    })
    await new Promise<void>((res) => compatServer.listen(0, '127.0.0.1', () => res()))
    const compatPort = (compatServer.address() as AddressInfo).port
    try {
      const meRes = await fetch(`http://127.0.0.1:${compatPort}/admin/api/me`, {
        headers: { Authorization: `Bearer ${legacyTok}` },
      })
      expect(meRes.status).toBe(200)
      expect(await meRes.json()).toMatchObject({
        ok: true,
        id: LEGACY_ADMIN_PRINCIPAL_ID,
        role: 'superadmin',
        legacySingleToken: true,
      })
    } finally {
      await new Promise<void>((res) => compatServer.close(() => res()))
    }
  }, 30_000)
})

// ═════════════════════════════════════════════════════════════════════════════
// 4. Gate 2 Adversarial Security Regressions
// ═════════════════════════════════════════════════════════════════════════════

function sendRawTcpHttp(port: number, payload: string): Promise<string> {
  return new Promise((resolveRes, rejectRes) => {
    const sock = createConnection({ host: '127.0.0.1', port })
    const chunks: Buffer[] = []
    sock.setTimeout(3_000, () => {
      sock.destroy(new Error('Raw TCP HTTP probe timed out'))
    })
    sock.on('connect', () => {
      sock.write(payload)
    })
    sock.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    sock.on('end', () => {
      resolveRes(Buffer.concat(chunks).toString('utf8'))
    })
    sock.on('error', (err) => {
      if (chunks.length > 0) {
        resolveRes(Buffer.concat(chunks).toString('utf8'))
      } else {
        rejectRes(err)
      }
    })
  })
}

describe('Issue #2209: Adversarial Security Regressions (Gate 2)', () => {
  const dirs: string[] = []
  const servers: RealmServerHandle[] = []
  const admins: AdminServerHandle[] = []
  const flows: RealmOnlineFlow[] = []

  afterEach(async () => {
    while (flows.length > 0) {
      await flows.pop()!.close().catch(() => {})
    }
    while (admins.length > 0) {
      await admins.pop()!.close().catch(() => {})
    }
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  }, 20_000)

  it('rejects plaintext credential keys at top-level and nested positions in accountsFile and validateAdminAccounts', () => {
    const dir = makeTempRealmDir('d2realm-rbac-pt-')
    dirs.push(dir)
    const validHash = hashAdminSecretSaltedSha256('ValidNestedCheck!01')

    const topLevelKeys = ['token', 'secret', 'password', 'passwd', 'pass', 'bearer'] as const
    for (const key of topLevelKeys) {
      const payload: Record<string, unknown> = {
        version: 1,
        accounts: [{ id: 'alice', role: 'viewer', secretHash: validHash }],
      }
      payload[key] = 'plaintext-top-level-leak'
      const filePath = join(dir, `top-${key}.json`)
      writeFileSync(filePath, JSON.stringify(payload), { mode: 0o600 })
      expect(() => loadAdminAccountsFileSync(filePath), `top-level ${key}`).toThrow(RangeError)
    }

    const nestedInHashAccount: Record<string, unknown> = {
      id: 'alice',
      role: 'viewer',
      secretHash: {
        ...validHash,
        secret: 'plaintext-inside-secretHash',
      },
    }
    const nestedHashFile = join(dir, 'nested-hash-secret.json')
    writeFileSync(
      nestedHashFile,
      JSON.stringify({ version: 1, accounts: [nestedInHashAccount] }),
      { mode: 0o600 },
    )
    expect(() => validateAdminAccounts([nestedInHashAccount])).toThrow(RangeError)
    expect(() => loadAdminAccountsFileSync(nestedHashFile)).toThrow(RangeError)

    const nestedMetaAccount: Record<string, unknown> = {
      id: 'alice',
      role: 'viewer',
      secretHash: validHash,
      meta: { password: 'plaintext-nested-password' },
    }
    const nestedMetaFile = join(dir, 'nested-meta-password.json')
    writeFileSync(
      nestedMetaFile,
      JSON.stringify({ version: 1, accounts: [nestedMetaAccount] }),
      { mode: 0o600 },
    )
    expect(() => validateAdminAccounts([nestedMetaAccount])).toThrow(RangeError)
    expect(() => loadAdminAccountsFileSync(nestedMetaFile)).toThrow(RangeError)
  })

  it('rejects requests carrying duplicate Authorization headers fail-closed with 401', async () => {
    const dir = makeTempRealmDir('d2realm-rbac-dupauth-')
    dirs.push(dir)
    const srv = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
    })
    servers.push(srv)

    const viewerCred = 'alice-view:DupAuthViewer!01'
    const superCred = 'root-ops:DupAuthSuper!02'
    const adm = await startAdminServer(srv, {
      host: '127.0.0.1',
      port: 0,
      accounts: [
        {
          id: 'alice-view',
          role: 'viewer',
          secretHash: hashAdminSecretSaltedSha256('DupAuthViewer!01'),
        },
        {
          id: 'root-ops',
          role: 'superadmin',
          secretHash: hashAdminSecretSaltedSha256('DupAuthSuper!02'),
        },
      ],
      maxFailedAuthPerMinute: 100,
    })
    admins.push(adm)

    const dupPayloads = [
      `GET /admin/api/me HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${superCred}\r\nAuthorization: Bearer evil:wrong\r\nConnection: close\r\n\r\n`,
      `GET /admin/api/me HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${viewerCred}\r\nAuthorization: Bearer ${superCred}\r\nConnection: close\r\n\r\n`,
      `GET /admin/api/me HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer evil:wrong\r\nAuthorization: Bearer ${superCred}\r\nConnection: close\r\n\r\n`,
    ]
    for (const rawReq of dupPayloads) {
      const rawRes = await sendRawTcpHttp(adm.port, rawReq)
      expect(rawRes).toMatch(/^HTTP\/1\.1 401 /m)
      expect(rawRes.toLowerCase()).toContain('www-authenticate: bearer')
      const bodyStr = rawRes.split('\r\n\r\n').slice(1).join('\r\n\r\n')
      expect(JSON.parse(bodyStr)).toEqual({
        ok: false,
        code: 'UNAUTHENTICATED',
        message: 'Unauthorized',
      })
    }

    // Single valid Authorization header still succeeds cleanly.
    const okRes = await fetch(`${adm.url}/admin/api/me`, {
      headers: { Authorization: `Bearer ${superCred}` },
    })
    expect(okRes.status).toBe(200)
  })

  it('prevents TOCTOU RBAC privilege escalation when moderator resets room controls concurrently with superadmin sandbox activation', async () => {
    const dir = makeTempRealmDir('d2realm-rbac-toctou-')
    dirs.push(dir)
    const srv = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 32,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
    })
    servers.push(srv)

    const flow = createTestRealmFlow(srv.url)
    flows.push(flow)
    await flow.createAccount('toctouacct', 'ToctouPass123!')
    await flow.login('toctouacct', 'ToctouPass123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'ToctouHero', classId: 1, expansion: true })
    await flow.selectCharacter('ToctouHero')

    const modCred = 'bob-mod:ToctouMod!Secret01'
    const superCred = 'root-ops:ToctouSuper!Secret02'
    const resolvedAccounts = validateAdminAccounts([
      {
        id: 'bob-mod',
        role: 'moderator',
        secretHash: hashAdminSecretSaltedSha256('ToctouMod!Secret01'),
      },
      {
        id: 'root-ops',
        role: 'superadmin',
        secretHash: hashAdminSecretSaltedSha256('ToctouSuper!Secret02'),
      },
    ])

    // Simulate workerMode='thread' IPC round-trip latency on getRoomControls so the
    // check-then-act interleaving between moderator reset and superadmin sandbox activation
    // is reproduced deterministically without deadlock risk.
    const proxiedRealm: RealmServerHandle = {
      ...srv,
      getRoomControls: async (gameId: number) => {
        const snap = await srv.getRoomControls(gameId)
        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 25))
        return snap
      },
    }

    const auditPath = join(dir, 'audit', 'toctou-audit.ndjson')
    const auditLog = new AdminAuditLog(auditPath)
    const handler = createAdminRequestHandler({
      realm: proxiedRealm,
      auditLog,
      uiHtml: Buffer.from('<!doctype html><html></html>', 'utf8'),
      authenticator: new AdminAuthenticator({ accounts: resolvedAccounts }),
      maxJsonBodyBytes: 64 * 1024,
      maxSaveImportBytes: 32 * 1024,
      maxFailedAuthPerMinute: 1_000,
      maxFailedAuthPerPrincipalPerMinute: 1_000,
    })

    const httpSrv = createHttpServer((req, res) => {
      void handler(req, res)
    })
    await new Promise<void>((resolveListen) => httpSrv.listen(0, '127.0.0.1', () => resolveListen()))
    const port = (httpSrv.address() as AddressInfo).port

    try {
      const variants: ReadonlyArray<{
        readonly roomName: string
        readonly modPathSuffix: string
        readonly modPayload: Record<string, unknown>
      }> = [
        {
          roomName: 'ToctouReset',
          modPathSuffix: 'reset',
          modPayload: { confirmed: true },
        },
        {
          roomName: 'ToctouExecReset',
          modPathSuffix: 'execute',
          modPayload: { controlId: 'ctrl_reset_all', confirmed: true },
        },
      ]

      for (const variant of variants) {
        await flow.createGame({ name: variant.roomName, difficulty: 0, maxPlayers: 8 })
        await flow.joinGame(variant.roomName)
        await waitUntil(
          () => srv.listRooms().some((r) => r.name === variant.roomName && r.playerCount === 1),
          8_000,
          25,
          `${variant.roomName} ready`,
        )
        const gameId = srv.listRooms().find((r) => r.name === variant.roomName)!.gameId

        const modPromise = fetch(
          `http://127.0.0.1:${port}/admin/api/rooms/${gameId}/controls/${variant.modPathSuffix}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${modCred}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(variant.modPayload),
          },
        )
        const superPromise = (async () => {
          await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 5))
          return fetch(`http://127.0.0.1:${port}/admin/api/rooms/${gameId}/controls/execute`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${superCred}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ controlId: 'fun_gold_rain', enableSandbox: true }),
          })
        })()

        const [modRes, superRes] = await Promise.all([modPromise, superPromise])
        expect(superRes.status).toBe(200)

        const afterSnap = await srv.getRoomControls(gameId)
        expect(afterSnap.sandbox).toBe(true)
        // Moderator MUST NEVER revert superadmin's sandboxed fun_gold_rain modifier!
        expect(Object.hasOwn(afterSnap.active, 'fun_gold_rain')).toBe(true)

        const modJson = (await modRes.json()) as {
          readonly ok?: boolean
          readonly code?: string
          readonly requiredPermission?: string
          readonly snapshot?: { readonly sandbox?: boolean }
          readonly metrics?: { readonly revertedIds?: readonly string[] }
        }

        if (modRes.status === 200) {
          // Only valid if reset executed strictly BEFORE sandbox was enabled.
          expect(modJson.snapshot?.sandbox).toBe(false)
          expect(modJson.metrics?.revertedIds ?? []).not.toContain('fun_gold_rain')
        } else {
          expect(modRes.status).toBe(403)
          expect(modJson).toMatchObject({
            ok: false,
            code: 'INSUFFICIENT_PERMISSION',
            requiredPermission: 'rooms:control_sandbox',
          })
          const entries = readDiskAuditEntries(auditPath)
          const denied = entries.find(
            (e) =>
              e.actor === 'bob-mod' &&
              e.statusCode === 403 &&
              e.path === `/admin/api/rooms/${gameId}/controls/${variant.modPathSuffix}` &&
              e.requiredPermission === 'rooms:control_sandbox',
          )
          expect(denied).toBeDefined()
        }

        await srv.forceCloseRoom(gameId, { reason: 'cleanup' })
        await waitUntil(() => srv.listRooms().length === 0, 5_000, 20, `${variant.roomName} closed`)
        await waitUntil(
          async () => (await srv.storage.locks.getCharLock('ToctouHero')) === null,
          5_000,
          20,
          'lock cleared',
        )
      }
    } finally {
      await new Promise<void>((resolveClose) => httpSrv.close(() => resolveClose()))
    }
  }, 30_000)

  it('clears optimistic sandboxGameIds pre-latch when enableSandbox:true executes without activating sandbox', async () => {
    const dir = makeTempRealmDir('d2realm-rbac-latch-')
    dirs.push(dir)
    const modCred = 'bob-mod:LatchMod!Secret01'
    const superCred = 'root-ops:LatchSuper!Secret02'

    const srv = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 32,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        accounts: [
          {
            id: 'bob-mod',
            role: 'moderator',
            secretHash: hashAdminSecretSaltedSha256('LatchMod!Secret01'),
          },
          {
            id: 'root-ops',
            role: 'superadmin',
            secretHash: hashAdminSecretSaltedSha256('LatchSuper!Secret02'),
          },
        ],
        maxFailedAuthPerMinute: 1_000,
      },
    })
    servers.push(srv)
    const adm = srv.admin!

    const flow = createTestRealmFlow(srv.url)
    flows.push(flow)
    await flow.createAccount('latchacct', 'LatchPass123!')
    await flow.login('latchacct', 'LatchPass123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'LatchHero', classId: 1, expansion: true })
    await flow.selectCharacter('LatchHero')

    const nonSandboxCases: ReadonlyArray<{
      readonly roomName: string
      readonly body: Record<string, unknown>
    }> = [
      {
        roomName: 'LatchPause',
        body: { controlId: 'ctrl_pause', enabled: true, enableSandbox: true },
      },
      {
        roomName: 'LatchDisable',
        body: { controlId: 'fun_gold_rain', enabled: false, enableSandbox: true },
      },
    ]

    for (const tc of nonSandboxCases) {
      await flow.createGame({ name: tc.roomName, difficulty: 0, maxPlayers: 8 })
      await flow.joinGame(tc.roomName)
      await waitUntil(
        () => srv.listRooms().some((r) => r.name === tc.roomName && r.playerCount === 1),
        8_000,
        25,
        `${tc.roomName} ready`,
      )
      const gameId = srv.listRooms().find((r) => r.name === tc.roomName)!.gameId

      const superRes = await fetch(`${adm.url}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${superCred}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(tc.body),
      })
      expect(superRes.status).toBe(200)
      const afterSuper = await srv.getRoomControls(gameId)
      expect(afterSuper.sandbox).toBe(false)

      // Room is still genuinely non-sandboxed: moderator reset MUST succeed (200) and NOT false-403!
      const modReset = await fetch(`${adm.url}/admin/api/rooms/${gameId}/controls/reset`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${modCred}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      })
      expect(modReset.status).toBe(200)
      const modResetJson = (await modReset.json()) as {
        readonly snapshot?: { readonly sandbox?: boolean }
      }
      expect(modResetJson.snapshot?.sandbox).toBe(false)

      // Force-closing the non-sandboxed room must keep sandbox=false so player saves remain intact.
      const closed = await srv.forceCloseRoom(gameId, { reason: 'verify-non-sandbox-save' })
      expect(closed.sandbox).toBe(false)
      await waitUntil(() => srv.listRooms().length === 0, 5_000, 20, `${tc.roomName} closed`)
      await waitUntil(
        async () => (await srv.storage.locks.getCharLock('LatchHero')) === null,
        5_000,
        20,
        'lock cleared',
      )
    }

    // Conversely, once sandbox IS genuinely enabled, a subsequent toggle-disable with enableSandbox:true
    // MUST NOT un-latch sandbox — moderator reset must remain forbidden (403).
    await flow.createGame({ name: 'LatchMonotonic', difficulty: 0, maxPlayers: 8 })
    await flow.joinGame('LatchMonotonic')
    await waitUntil(
      () => srv.listRooms().some((r) => r.name === 'LatchMonotonic' && r.playerCount === 1),
      8_000,
      25,
      'LatchMonotonic ready',
    )
    const monoGameId = srv.listRooms().find((r) => r.name === 'LatchMonotonic')!.gameId

    const enableSb = await fetch(`${adm.url}/admin/api/rooms/${monoGameId}/controls/execute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superCred}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: true, enableSandbox: true }),
    })
    expect(enableSb.status).toBe(200)

    const disableSb = await fetch(`${adm.url}/admin/api/rooms/${monoGameId}/controls/execute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superCred}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: false, enableSandbox: true }),
    })
    expect(disableSb.status).toBe(200)

    const modDenied = await fetch(`${adm.url}/admin/api/rooms/${monoGameId}/controls/reset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${modCred}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
    })
    expect(modDenied.status).toBe(403)
    expect(await modDenied.json()).toMatchObject({
      ok: false,
      code: 'INSUFFICIENT_PERMISSION',
      requiredPermission: 'rooms:control_sandbox',
    })
  }, 30_000)
})
