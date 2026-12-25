/**
 * Localhost-only hardened HTTP listener for the closed-realm Admin Management System
 * (`realm-server/admin/admin-server.ts`, SPEC.md §7.2 & Issue #2209).
 *
 * Security invariants:
 * - Binds strictly to loopback (`127.0.0.1`, `::1`, `localhost`) by default; refuses any
 *   non-loopback host (including `0.0.0.0`, `::`, LAN IPs) unless `allowNonLocalhostAdmin === true`.
 * - Fail-closed authentication: refuses to start unless a valid legacy Bearer `token` or at
 *   least one enabled multi-admin account (`accounts` / `accountsFile`) is configured.
 * - Single-resolution & zero-TOCTOU boot: resolved `AdminServerConfig` instances returned by
 *   `resolveAdminServerConfig` are tracked in a module-private `WeakSet` so `startAdminServer`
 *   reuses them directly without double-resolving or re-reading `accountsFile`.
 * - Serves `admin-ui.html` from `realm-server/admin/` (never repo root HTML).
 * - Clean idempotent `close()` clearing the authenticator cache, terminating live keep-alive
 *   sockets, and flushing the JSONL audit log.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { readFileSync } from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { join, resolve } from 'node:path'
import type { RealmServerHandle } from '../server.ts'
import { SqliteRealmStorage } from '../storage/sqlite-storage.ts'
import { createAdminRequestHandler } from './admin-routes.ts'
import { AdminAuditLog } from './audit-log.ts'
import {
  AdminAuthenticator,
  hashAdminTokenSha256,
  loadAdminAccountsFileSync,
  validateAdminAccounts,
  type AdminAccountConfigInput,
  type ResolvedAdminAccount,
} from './auth.ts'

export const DEFAULT_ADMIN_HOST = '127.0.0.1'
export const DEFAULT_ADMIN_PORT = 9090
export const DEFAULT_ADMIN_ACTOR_HEADER = 'x-admin-actor'
export const DEFAULT_ADMIN_MAX_JSON_BODY_BYTES = 64 * 1024
export const DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES = 32 * 1024
export const DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE = 30
export const DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_PRINCIPAL_PER_MINUTE = 30

const LOOPBACK_ADMIN_HOSTS = new Set<string>(['127.0.0.1', '::1', 'localhost'])
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_RE = /[\x00-\x1f\x7f]/
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/
const RESOLVED_ADMIN_CONFIGS = new WeakSet<object>()

export interface AdminServerConfigInput {
  /** Only consulted when embedded in `RealmServerConfig`; calling `startAdminServer` directly always starts. */
  readonly enabled?: boolean | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  /** Explicit opt-in required to bind the admin listener to any non-loopback address. Default `false`. */
  readonly allowNonLocalhostAdmin?: boolean | undefined
  /** Legacy single Bearer token. Optional when `accounts` or `accountsFile` is supplied. */
  readonly token?: string | undefined
  /** Inline multi-admin accounts with hashed secrets (mutually exclusive with `accountsFile`). */
  readonly accounts?: readonly AdminAccountConfigInput[] | undefined
  /** Path to hardened external JSON file (`{ "version": 1, "accounts": [...] }`). */
  readonly accountsFile?: string | undefined
  /** @deprecated Ignored for audit actor binding; retained for backward config compatibility. */
  readonly actorHeader?: string | undefined
  /** Override path for append-only JSONL audit log. Default `<dataDir>/audit/admin-audit.ndjson`. */
  readonly auditLogPath?: string | undefined
  readonly maxJsonBodyBytes?: number | undefined
  /** Hard byte cap enforced on both JSON+base64 and raw binary `.d2s` imports. Default `32 KiB`. */
  readonly maxSaveImportBytes?: number | undefined
  /** Per-IP failed-auth brute-force cap per 60s window (`0` disables). Default `30`. */
  readonly maxFailedAuthPerMinute?: number | undefined
  /** Per-principal failed-auth brute-force cap per 60s window (`0` disables). Default equals `maxFailedAuthPerMinute`. */
  readonly maxFailedAuthPerPrincipalPerMinute?: number | undefined
}

export interface AdminServerConfig {
  readonly enabled: boolean
  readonly host: string
  readonly port: number
  readonly allowNonLocalhostAdmin: boolean
  /** Present only when legacy single-token mode or hybrid migration mode is active. */
  readonly token?: string | undefined
  /** Resolved multi-admin accounts loaded from inline `accounts` or `accountsFile`. Never co-exists with raw `accounts`. */
  readonly resolvedAccounts: readonly ResolvedAdminAccount[]
  /** Canonical resolved path when loaded from `accountsFile` (metadata only; never re-read on boot). */
  readonly accountsFile?: string | undefined
  /** `true` when `accountsFile` had `(mode & 0o027) !== 0` (world-accessible or group-writable). */
  readonly insecureAccountsFilePermissions: boolean
  /** @deprecated Ignored for audit actor binding; preserved for config compatibility. */
  readonly actorHeader: string
  readonly auditLogPath: string
  readonly maxJsonBodyBytes: number
  readonly maxSaveImportBytes: number
  readonly maxFailedAuthPerMinute: number
  readonly maxFailedAuthPerPrincipalPerMinute: number
}

export interface AdminServerHandle {
  readonly config: AdminServerConfig
  readonly host: string
  readonly port: number
  readonly url: string
  readonly uiUrl: string
  readonly auditLog: AdminAuditLog
  close(): Promise<void>
}

let cachedUiHtml: Buffer | null = null

function loadAdminUiHtml(): Buffer {
  if (cachedUiHtml === null) {
    const html = readFileSync(new URL('./admin-ui.html', import.meta.url), 'utf8')
    cachedUiHtml = Buffer.from(html, 'utf8')
  }
  return cachedUiHtml
}

function assertIntRange(value: number, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(
      `Invalid admin config.${label}: expected integer in [${min}, ${max}], got ${String(value)}`,
    )
  }
  return value
}

/** Returns `true` strictly for canonical loopback bind hosts (`127.0.0.1`, `::1`, `localhost`). */
export function isLoopbackAdminHost(host: string): boolean {
  const trimmed = host.trim().toLowerCase()
  const unwrapped =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  return LOOPBACK_ADMIN_HOSTS.has(unwrapped)
}

function formatPublicHost(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '::' || host === '[::]') return '[::1]'
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`
  return host
}

/** Validates and resolves `AdminServerConfigInput` with fail-closed credential & loopback enforcement. */
export function resolveAdminServerConfig(
  input: AdminServerConfigInput | AdminServerConfig,
  defaultDataDir: string,
): AdminServerConfig {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('AdminServerConfig must be an object')
  }
  if (RESOLVED_ADMIN_CONFIGS.has(input)) {
    return input as AdminServerConfig
  }
  const rawInput = input as AdminServerConfigInput

  if (rawInput.host !== undefined && typeof rawInput.host !== 'string') {
    throw new TypeError('Invalid admin config.host: must be a string')
  }
  const hostInput = rawInput.host ?? DEFAULT_ADMIN_HOST
  if (CTRL_CHAR_RE.test(hostInput)) {
    throw new RangeError('Invalid admin config.host: must not contain control characters')
  }
  const hostRaw = hostInput.trim()
  if (hostRaw.length === 0) {
    throw new RangeError('Invalid admin config.host: must be non-empty')
  }
  const host =
    hostRaw.startsWith('[') && hostRaw.endsWith(']') ? hostRaw.slice(1, -1).trim() : hostRaw
  if (host.length === 0 || host.includes('[') || host.includes(']')) {
    throw new RangeError(`Invalid admin config.host: "${hostRaw}"`)
  }
  const allowNonLocalhostAdmin = rawInput.allowNonLocalhostAdmin === true
  if (!allowNonLocalhostAdmin && !isLoopbackAdminHost(host)) {
    throw new RangeError(
      `Refusing to bind admin server to non-loopback host "${hostRaw}" without explicit allowNonLocalhostAdmin: true`,
    )
  }

  const port = assertIntRange(rawInput.port ?? DEFAULT_ADMIN_PORT, 'port', 0, 65535)

  if (rawInput.token !== undefined) {
    if (
      typeof rawInput.token !== 'string' ||
      rawInput.token.length === 0 ||
      /\s/.test(rawInput.token) ||
      CTRL_CHAR_RE.test(rawInput.token)
    ) {
      throw new RangeError(
        'Admin server requires a non-empty Bearer token without whitespace or control characters (fail-closed)',
      )
    }
  }

  let resolvedAccounts: readonly ResolvedAdminAccount[] = []
  let resolvedAccountsFile: string | undefined
  let insecureAccountsFilePermissions = false

  if (rawInput.accountsFile !== undefined) {
    if (
      typeof rawInput.accountsFile !== 'string' ||
      rawInput.accountsFile.trim().length === 0 ||
      CTRL_CHAR_RE.test(rawInput.accountsFile)
    ) {
      throw new RangeError(
        'Invalid admin config.accountsFile: must be a non-empty path without control characters',
      )
    }
    if (rawInput.accounts !== undefined) {
      throw new RangeError(
        'Cannot specify both admin.accounts and admin.accountsFile simultaneously',
      )
    }
    resolvedAccountsFile = resolve(rawInput.accountsFile.trim())
    const loaded = loadAdminAccountsFileSync(resolvedAccountsFile)
    resolvedAccounts = validateAdminAccounts(loaded.accounts)
    insecureAccountsFilePermissions = loaded.insecurePermissions
  } else if (rawInput.accounts !== undefined) {
    resolvedAccounts = validateAdminAccounts(rawInput.accounts)
  }

  const enabledAccountCount = resolvedAccounts.filter((a) => a.enabled).length
  if (rawInput.token === undefined && enabledAccountCount === 0) {
    throw new RangeError(
      'Admin server requires a non-empty Bearer token or at least one enabled admin account (fail-closed)',
    )
  }

  if (rawInput.actorHeader !== undefined && typeof rawInput.actorHeader !== 'string') {
    throw new TypeError('Invalid admin config.actorHeader: must be a string')
  }
  const actorHeaderRaw = (rawInput.actorHeader ?? DEFAULT_ADMIN_ACTOR_HEADER).trim().toLowerCase()
  if (!HEADER_NAME_RE.test(actorHeaderRaw)) {
    throw new RangeError(`Invalid admin config.actorHeader: "${actorHeaderRaw}"`)
  }

  const auditLogPath =
    rawInput.auditLogPath !== undefined && rawInput.auditLogPath.trim().length > 0
      ? resolve(rawInput.auditLogPath.trim())
      : resolve(join(defaultDataDir, 'audit', 'admin-audit.ndjson'))

  const maxJsonBodyBytes = assertIntRange(
    rawInput.maxJsonBodyBytes ?? DEFAULT_ADMIN_MAX_JSON_BODY_BYTES,
    'maxJsonBodyBytes',
    256,
    1024 * 1024,
  )
  const maxSaveImportBytes = assertIntRange(
    rawInput.maxSaveImportBytes ?? DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES,
    'maxSaveImportBytes',
    1024,
    256 * 1024,
  )
  const maxFailedAuthPerMinute = assertIntRange(
    rawInput.maxFailedAuthPerMinute ?? DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE,
    'maxFailedAuthPerMinute',
    0,
    10_000,
  )
  const maxFailedAuthPerPrincipalPerMinute = assertIntRange(
    rawInput.maxFailedAuthPerPrincipalPerMinute ?? maxFailedAuthPerMinute,
    'maxFailedAuthPerPrincipalPerMinute',
    0,
    10_000,
  )

  const resolved: AdminServerConfig = Object.freeze({
    enabled: rawInput.enabled !== false,
    host,
    port,
    allowNonLocalhostAdmin,
    ...(rawInput.token !== undefined ? { token: rawInput.token } : {}),
    resolvedAccounts,
    ...(resolvedAccountsFile !== undefined ? { accountsFile: resolvedAccountsFile } : {}),
    insecureAccountsFilePermissions,
    actorHeader: actorHeaderRaw,
    auditLogPath,
    maxJsonBodyBytes,
    maxSaveImportBytes,
    maxFailedAuthPerMinute,
    maxFailedAuthPerPrincipalPerMinute,
  })
  RESOLVED_ADMIN_CONFIGS.add(resolved)
  return resolved
}

/** Starts the isolated localhost Admin HTTP listener wired to an active `RealmServerHandle`. */
export async function startAdminServer(
  realm: RealmServerHandle,
  configInput: AdminServerConfigInput | AdminServerConfig,
): Promise<AdminServerHandle> {
  const config: AdminServerConfig =
    typeof configInput === 'object' &&
    configInput !== null &&
    RESOLVED_ADMIN_CONFIGS.has(configInput)
      ? (configInput as AdminServerConfig)
      : resolveAdminServerConfig(configInput, realm.config.dataDir)

  if (config.insecureAccountsFilePermissions) {
    realm.logger.warn(
      'admin',
      'Admin accounts file has permissive permissions (world-accessible or group-writable); recommend chmod 0600 or 0640',
      { accountsFile: config.accountsFile },
    )
  }

  const uiHtml = loadAdminUiHtml()
  const sqliteMirror = realm.storage instanceof SqliteRealmStorage ? realm.storage : null
  const auditLog = new AdminAuditLog(
    config.auditLogPath,
    sqliteMirror !== null
      ? {
          onAppended: (entry) => {
            try {
              sqliteMirror.appendAuditMirror(entry)
            } catch (err) {
              realm.logger.warn('admin', 'Failed mirroring admin audit entry to SQLite', {
                error: err instanceof Error ? err.message : String(err),
              })
            }
          },
        }
      : undefined,
  )
  const legacyTokenSha256 = config.token !== undefined ? hashAdminTokenSha256(config.token) : null
  const authenticator = new AdminAuthenticator({
    accounts: config.resolvedAccounts,
    legacyTokenSha256,
  })

  const handler = createAdminRequestHandler({
    realm,
    auditLog,
    uiHtml,
    authenticator,
    actorHeaderName: config.actorHeader,
    maxJsonBodyBytes: config.maxJsonBodyBytes,
    maxSaveImportBytes: config.maxSaveImportBytes,
    maxFailedAuthPerMinute: config.maxFailedAuthPerMinute,
    maxFailedAuthPerPrincipalPerMinute: config.maxFailedAuthPerPrincipalPerMinute,
  })

  const httpServer: HttpServer = createServer(handler)
  const activeSockets = new Set<Socket>()
  httpServer.on('connection', (socket: Socket) => {
    activeSockets.add(socket)
    socket.once('close', () => {
      activeSockets.delete(socket)
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    const onErr = (err: Error): void => {
      httpServer.removeListener('listening', onListening)
      rejectListen(err)
    }
    const onListening = (): void => {
      httpServer.removeListener('error', onErr)
      resolveListen()
    }
    httpServer.once('error', onErr)
    httpServer.once('listening', onListening)
    httpServer.listen(config.port, config.host)
  })

  // Keep a persistent post-listen error listener so runtime HTTP server errors never crash the daemon.
  httpServer.on('error', (err: Error) => {
    realm.logger.error('admin', 'Admin HTTP server error', {
      error: err.message,
    })
  })

  const addr = httpServer.address() as AddressInfo
  const boundHost = addr.address
  const boundPort = addr.port
  const url = `http://${formatPublicHost(boundHost)}:${boundPort}`
  const uiUrl = `${url}/admin/`

  realm.logger.info('admin', 'Admin HTTP server listening', {
    url: uiUrl,
    loopbackOnly: !config.allowNonLocalhostAdmin,
    maxSaveImportBytes: config.maxSaveImportBytes,
    adminAccountCount: authenticator.accountCount,
    enabledAdminAccountCount: authenticator.enabledAccountCount,
    legacySingleTokenEnabled: authenticator.legacySingleTokenEnabled,
  })

  let closePromise: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (closePromise !== null) return closePromise
    closePromise = (async () => {
      authenticator.clearCache()
      const closed = new Promise<void>((resolveClose) => {
        httpServer.close(() => resolveClose())
      })
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections()
      }
      for (const sock of Array.from(activeSockets)) {
        if (!sock.destroyed) {
          sock.destroy()
        }
      }
      await closed
      authenticator.clearCache()
      await auditLog.flush()
      realm.logger.info('admin', 'Admin HTTP server stopped cleanly', { url: uiUrl })
    })()
    return closePromise
  }

  return {
    config,
    host: boundHost,
    port: boundPort,
    url,
    uiUrl,
    auditLog,
    close,
  }
}
