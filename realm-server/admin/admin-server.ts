/**
 * Localhost-only hardened HTTP listener for the closed-realm Admin Management System v1
 * (`realm-server/admin/admin-server.ts`, SPEC.md §7.2).
 *
 * Security invariants:
 * - Binds strictly to loopback (`127.0.0.1`, `::1`, `localhost`) by default; refuses any
 *   non-loopback host (including `0.0.0.0`, `::`, LAN IPs) unless `allowNonLocalhostAdmin === true`.
 * - Fail-closed authentication: refuses to start if `token` is empty or whitespace-only.
 * - Serves `admin-ui.html` from `realm-server/admin/` (never repo root HTML).
 * - Clean idempotent `close()` terminating live keep-alive sockets and flushing the JSONL audit log.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { readFileSync } from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { join, resolve } from 'node:path'
import type { RealmServerHandle } from '../server.ts'
import { createAdminRequestHandler, hashAdminTokenSha256 } from './admin-routes.ts'
import { AdminAuditLog } from './audit-log.ts'

export const DEFAULT_ADMIN_HOST = '127.0.0.1'
export const DEFAULT_ADMIN_PORT = 9090
export const DEFAULT_ADMIN_ACTOR_HEADER = 'x-admin-actor'
export const DEFAULT_ADMIN_MAX_JSON_BODY_BYTES = 64 * 1024
export const DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES = 32 * 1024
export const DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE = 30

const LOOPBACK_ADMIN_HOSTS = new Set<string>(['127.0.0.1', '::1', 'localhost'])
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_RE = /[\x00-\x1f\x7f]/
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/

export interface AdminServerConfigInput {
  /** Only consulted when embedded in `RealmServerConfig`; calling `startAdminServer` directly always starts. */
  readonly enabled?: boolean | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  /** Explicit opt-in required to bind the admin listener to any non-loopback address. Default `false`. */
  readonly allowNonLocalhostAdmin?: boolean | undefined
  /** Required non-empty Bearer token (fail-closed). */
  readonly token: string
  /** Optional header carrying operator identity (sanitized to `[A-Za-z0-9._@-]{1,64}`). Default `x-admin-actor`. */
  readonly actorHeader?: string | undefined
  /** Override path for append-only JSONL audit log. Default `<dataDir>/audit/admin-audit.ndjson`. */
  readonly auditLogPath?: string | undefined
  readonly maxJsonBodyBytes?: number | undefined
  /** Hard byte cap enforced on both JSON+base64 and raw binary `.d2s` imports. Default `32 KiB`. */
  readonly maxSaveImportBytes?: number | undefined
  /** Per-IP failed-auth brute-force cap per 60s window (`0` disables). Default `30`. */
  readonly maxFailedAuthPerMinute?: number | undefined
}

export interface AdminServerConfig {
  readonly enabled: boolean
  readonly host: string
  readonly port: number
  readonly allowNonLocalhostAdmin: boolean
  readonly token: string
  readonly actorHeader: string
  readonly auditLogPath: string
  readonly maxJsonBodyBytes: number
  readonly maxSaveImportBytes: number
  readonly maxFailedAuthPerMinute: number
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

/** Validates and resolves `AdminServerConfigInput` with fail-closed token & loopback enforcement. */
export function resolveAdminServerConfig(
  input: AdminServerConfigInput,
  defaultDataDir: string,
): AdminServerConfig {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('AdminServerConfig must be an object')
  }
  if (input.host !== undefined && typeof input.host !== 'string') {
    throw new TypeError('Invalid admin config.host: must be a string')
  }
  const hostInput = input.host ?? DEFAULT_ADMIN_HOST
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
  const allowNonLocalhostAdmin = input.allowNonLocalhostAdmin === true
  if (!allowNonLocalhostAdmin && !isLoopbackAdminHost(host)) {
    throw new RangeError(
      `Refusing to bind admin server to non-loopback host "${hostRaw}" without explicit allowNonLocalhostAdmin: true`,
    )
  }

  const port = assertIntRange(input.port ?? DEFAULT_ADMIN_PORT, 'port', 0, 65535)

  if (
    typeof input.token !== 'string' ||
    input.token.length === 0 ||
    /\s/.test(input.token) ||
    CTRL_CHAR_RE.test(input.token)
  ) {
    throw new RangeError(
      'Admin server requires a non-empty Bearer token without whitespace or control characters (fail-closed)',
    )
  }

  const actorHeaderRaw = (input.actorHeader ?? DEFAULT_ADMIN_ACTOR_HEADER).trim().toLowerCase()
  if (!HEADER_NAME_RE.test(actorHeaderRaw)) {
    throw new RangeError(`Invalid admin config.actorHeader: "${actorHeaderRaw}"`)
  }

  const auditLogPath =
    input.auditLogPath !== undefined && input.auditLogPath.trim().length > 0
      ? resolve(input.auditLogPath.trim())
      : resolve(join(defaultDataDir, 'audit', 'admin-audit.ndjson'))

  return {
    enabled: input.enabled !== false,
    host,
    port,
    allowNonLocalhostAdmin,
    token: input.token,
    actorHeader: actorHeaderRaw,
    auditLogPath,
    maxJsonBodyBytes: assertIntRange(
      input.maxJsonBodyBytes ?? DEFAULT_ADMIN_MAX_JSON_BODY_BYTES,
      'maxJsonBodyBytes',
      256,
      1024 * 1024,
    ),
    maxSaveImportBytes: assertIntRange(
      input.maxSaveImportBytes ?? DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES,
      'maxSaveImportBytes',
      1024,
      256 * 1024,
    ),
    maxFailedAuthPerMinute: assertIntRange(
      input.maxFailedAuthPerMinute ?? DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE,
      'maxFailedAuthPerMinute',
      0,
      10_000,
    ),
  }
}

/** Starts the isolated localhost Admin HTTP listener wired to an active `RealmServerHandle`. */
export async function startAdminServer(
  realm: RealmServerHandle,
  configInput: AdminServerConfigInput,
): Promise<AdminServerHandle> {
  const config = resolveAdminServerConfig(configInput, realm.config.dataDir)
  const uiHtml = loadAdminUiHtml()
  const auditLog = new AdminAuditLog(config.auditLogPath)
  const tokenSha256 = hashAdminTokenSha256(config.token)

  const handler = createAdminRequestHandler({
    realm,
    auditLog,
    uiHtml,
    tokenSha256,
    actorHeaderName: config.actorHeader,
    maxJsonBodyBytes: config.maxJsonBodyBytes,
    maxSaveImportBytes: config.maxSaveImportBytes,
    maxFailedAuthPerMinute: config.maxFailedAuthPerMinute,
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
  })

  let closePromise: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (closePromise !== null) return closePromise
    closePromise = (async () => {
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
