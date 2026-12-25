/**
 * Admin Management System HTTP route dispatcher (`realm-server/admin/admin-routes.ts`,
 * SPEC.md §§7.2–7.3 & Issue #2209).
 *
 * Endpoints:
 * - UI: `GET /`, `GET /admin` -> `302 /admin/`; `GET/HEAD /favicon.ico` -> `204`; `GET /admin/`, `GET /admin/index.html` -> standalone UI
 * - Identity: `GET /admin/api/me` (authenticated principal id, role, effective permissions)
 * - Rooms: `GET /admin/api/rooms`, `GET /admin/api/rooms/:gameId`, `POST /admin/api/rooms/:gameId/close`,
 *   `GET /admin/api/rooms/:gameId/controls`, `POST /admin/api/rooms/:gameId/controls/{sandbox,execute,cancel,reset}`
 * - Players: `GET /admin/api/players`, `POST /admin/api/players/:charName/kick`
 * - Saves: `GET /admin/api/saves`, `GET /admin/api/saves/:charName`,
 *   `GET /admin/api/saves/:charName/export`, `POST /admin/api/saves/:charName/import` (32 KiB cap),
 *   `GET /admin/api/saves/:charName/backups`, `POST /admin/api/saves/:charName/rollback`
 * - Broadcasts: `POST /admin/api/broadcast` (`global` | `room` | `channel`, real-DLL `S2C 0x26`)
 * - World Events: `GET /admin/api/world-events`, `POST /admin/api/world-events/soj`,
 *   `POST /admin/api/world-events/trigger-dclone` (SoJ counter & DClone walk)
 * - Lobby MOTD: `GET /admin/api/motd`, `PUT /admin/api/motd`
 * - Drain Mode: `POST /admin/api/drain`
 * - Accounts: `GET /admin/api/accounts?q=&limit=&offset=`, `GET /admin/api/accounts/:username`,
 *   `POST /admin/api/accounts/:username/ban`, `POST /admin/api/accounts/:username/unban`,
 *   `POST /admin/api/accounts/:username/reset-password`
 * - Server Status & Audit: `GET /admin/api/status`, `GET /admin/api/audit?limit=100`
 * - Prometheus Metrics: `GET /admin/metrics`, `HEAD /admin/metrics` (text exposition v0.0.4)
 *
 * Security & integrity guarantees:
 * - Mandatory CSP, Referrer-Policy, X-Content-Type-Options, Cache-Control on EVERY response;
 *   never emits wildcard CORS headers.
 * - Multi-admin hashed credential + backward-compatible legacy Bearer authentication on
 *   `/admin/api/**` and `/admin/metrics`; never accepts `?token=` query parameters; dual
 *   per-IP + per-principal failed-auth rate limiters (`429`) and bounded `scrypt` queue.
 * - Centralized fail-closed RBAC gate (`resolveAdminRoutePolicy`) BEFORE reading request
 *   bodies, plus secondary `rooms:control_sandbox` enforcement on room controls.
 * - Unforgeable audit `actor` bound strictly to authenticated `principal.id` (never trusts
 *   client `X-Admin-Actor`). Every mutating request AND every `403` denial flushes its
 *   sanitized JSONL audit entry to disk BEFORE responding.
 * - Save import/rollback ALWAYS validates `.d2s` checksum + structure BEFORE kicking any player
 *   and uses TOCTOU-free `admin_maintenance` / `kickAndAcquireAdminHold` locking (`409 CHAR_ONLINE`
 *   when locked and `kickFirst !== true`).
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  getDefault113cItemDataTables,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  type D2sDecodedCharacterSave,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  DEFAULT_MAX_MOTD_LENGTH,
  MAX_MOTD_LINES,
  MAX_MOTD_LINE_LEN,
  RealmDomainError,
  RoomControlError,
  canonicalRealmKey,
  validateRealmD2sBytes,
  type CharacterLockInfo,
  type RealmAccountInfo,
  type RoomControlCommand,
  type RoomControlValue,
} from '../../src/server-host/index.ts'
import type { RealmWorldEventBucketKey } from '../config.ts'
import type {
  AdminOnlinePlayerView,
  AdminRoomDetail,
  AdminRoomPlayerView,
  AdminRoomSummary,
} from '../game-manager.ts'
import { mergeTickHistograms } from '../game-worker.ts'
import { parseIncomingUrl } from '../http-routes.ts'
import { normalizeIpAddress } from '../rate-limit.ts'
import type { RealmServerHandle, RealmServerStatusSnapshot } from '../server.ts'
import type { TickLatencyHistogramSnapshot, WorkerStatsSnapshot } from '../worker-protocol.ts'
import {
  MAX_ADMIN_SOJ_DELTA,
  MAX_WORLD_EVENT_NEXT_THRESHOLD,
  MAX_WORLD_EVENT_SOJ_COUNT,
  isValidBucketForScope,
} from '../world-events.ts'
import {
  DEFAULT_AUDIT_READ_LIMIT,
  MAX_AUDIT_READ_LIMIT,
  sanitizeAuditText,
  type AdminAuditLog,
} from './audit-log.ts'
import {
  AdminAuthBusyError,
  AdminAuthenticator,
  extractCandidatePrincipalKey,
  hashAdminTokenSha256,
  type AuthenticatedAdminPrincipal,
} from './auth.ts'
import { PROMETHEUS_CONTENT_TYPE, formatPrometheusMetrics } from './prometheus-metrics.ts'
import {
  getRequiredRoomControlCancelPermission,
  getRequiredRoomControlExecutePermission,
  getRequiredRoomControlResetPermission,
  hasAdminPermission,
  resolveAdminRoutePolicy,
  type AdminPermission,
} from './rbac.ts'

export { hashAdminTokenSha256 }

export const ADMIN_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
}

export interface AdminRouterDeps {
  readonly realm: RealmServerHandle
  readonly auditLog: AdminAuditLog
  readonly uiHtml: Buffer
  /** Preferred multi-admin + RBAC authenticator (built from resolved `AdminServerConfig`). */
  readonly authenticator?: AdminAuthenticator | undefined
  /** Legacy single-token SHA-256 digest (supported for backward-compatible direct callers when `authenticator` is omitted). */
  readonly tokenSha256?: Buffer | undefined
  /** @deprecated Ignored for audit actor binding; retained for backward-compatible caller signatures. */
  readonly actorHeaderName?: string | undefined
  readonly maxJsonBodyBytes: number
  readonly maxSaveImportBytes: number
  readonly maxFailedAuthPerMinute: number
  readonly maxFailedAuthPerPrincipalPerMinute?: number | undefined
  readonly tables?: ItemDataTables | undefined
}

const MUTATING_METHODS = new Set<string>(['POST', 'PUT', 'PATCH', 'DELETE'])
const FORBIDDEN_QUERY_TOKEN_KEYS = new Set<string>([
  'token',
  'admintoken',
  'admin_token',
  'sessiontoken',
  'session_token',
  'access_token',
  'auth',
  'authorization',
  'bearer',
])
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_RE = /[\x00-\x1f\x7f]/
// Allows \t (0x09), \n (0x0a), \r (0x0d); rejects all other C0, DEL, and C1 control characters.
// eslint-disable-next-line no-control-regex
const MOTD_DISALLOWED_CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_GLOBAL_RE = /[\x00-\x1f\x7f]+/g
const MAX_ROOM_CONTROL_VALUE_LEN = 64
const MAX_ROOM_CONTROL_OPT_TEXT_LEN = 200
const MAX_ROOM_CONTROL_OPT_KEYS = 32
const ENCODED_CTRL_CHAR_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i
const ENCODED_BACKSLASH_RE = /%5c/i
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]{1,15}$/
const CLUSTER_NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
const POSITIVE_INT_RE = /^[1-9]\d*$/
const NON_NEGATIVE_INT_HEADER_RE = /^\d+$/
const CANONICAL_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const FAILED_AUTH_WINDOW_MS = 60_000
const MAX_TRACKED_AUTH_IPS = 10_000
const NOOP_STREAM_ERROR = (): void => {}

class AdminHttpError extends Error {
  readonly status: number
  readonly code: string
  readonly closeConnection: boolean

  constructor(status: number, code: string, message: string, closeConnection = false) {
    super(message)
    this.status = status
    this.code = code
    this.closeConnection = closeConnection
  }
}

interface FailedAuthWindow {
  timestamps: number[]
}

class FailedAuthRateLimiter {
  private readonly maxPerMinute: number
  private readonly byIp = new Map<string, FailedAuthWindow>()

  constructor(maxPerMinute: number) {
    this.maxPerMinute = maxPerMinute
  }

  checkBlocked(ip: string, nowMs: number): { readonly blocked: boolean; readonly retryAfterSec: number } {
    if (this.maxPerMinute <= 0) return { blocked: false, retryAfterSec: 0 }
    const entry = this.byIp.get(ip)
    if (entry === undefined) return { blocked: false, retryAfterSec: 0 }
    const cutoff = nowMs - FAILED_AUTH_WINDOW_MS
    while (entry.timestamps.length > 0 && entry.timestamps[0]! <= cutoff) {
      entry.timestamps.shift()
    }
    if (entry.timestamps.length === 0) {
      this.byIp.delete(ip)
      return { blocked: false, retryAfterSec: 0 }
    }
    if (entry.timestamps.length >= this.maxPerMinute) {
      const oldest = entry.timestamps[0]!
      const retryAfterSec = Math.max(1, Math.ceil((oldest + FAILED_AUTH_WINDOW_MS - nowMs) / 1000))
      return { blocked: true, retryAfterSec }
    }
    return { blocked: false, retryAfterSec: 0 }
  }

  recordFailure(ip: string, nowMs: number): void {
    if (this.maxPerMinute <= 0) return
    if (!this.byIp.has(ip) && this.byIp.size >= MAX_TRACKED_AUTH_IPS) {
      const cutoff = nowMs - FAILED_AUTH_WINDOW_MS
      for (const [k, v] of this.byIp.entries()) {
        if (v.timestamps.length === 0 || v.timestamps[v.timestamps.length - 1]! <= cutoff) {
          this.byIp.delete(k)
        }
      }
      if (this.byIp.size >= MAX_TRACKED_AUTH_IPS) {
        const first = this.byIp.keys().next()
        if (!first.done) this.byIp.delete(first.value)
      }
    }
    let entry = this.byIp.get(ip)
    if (entry === undefined) {
      entry = { timestamps: [] }
    } else {
      // Refresh Map insertion order for true LRU eviction under cap pressure.
      this.byIp.delete(ip)
    }
    this.byIp.set(ip, entry)
    const cutoff = nowMs - FAILED_AUTH_WINDOW_MS
    while (entry.timestamps.length > 0 && entry.timestamps[0]! <= cutoff) {
      entry.timestamps.shift()
    }
    entry.timestamps.push(nowMs)
  }

  clear(ip: string): void {
    this.byIp.delete(ip)
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractBearerCredential(req: IncomingMessage): string | null {
  // Fail closed if duplicate Authorization headers are present on the wire (Node's
  // `req.headers.authorization` silently retains only the first occurrence).
  if (Array.isArray(req.rawHeaders)) {
    let authHeaderCount = 0
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === 'authorization') {
        authHeaderCount++
        if (authHeaderCount > 1) return null
      }
    }
  }
  const header = req.headers.authorization
  if (typeof header !== 'string') return null
  const match = /^Bearer (\S+)$/i.exec(header.trim())
  return match !== null ? match[1]! : null
}

function hasForbiddenQueryToken(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_QUERY_TOKEN_KEYS.has(key.trim().toLowerCase())) {
      return true
    }
  }
  return false
}

function hasUnsafeRawRequestPath(rawUrl: string): boolean {
  const qIdx = rawUrl.indexOf('?')
  const hIdx = rawUrl.indexOf('#')
  const end =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : rawUrl.length
  const rawPath = rawUrl.slice(0, end)
  if (!rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.includes('//')) return true
  if (rawPath.includes('\\') || ENCODED_BACKSLASH_RE.test(rawPath)) return true
  if (CTRL_CHAR_RE.test(rawPath) || ENCODED_CTRL_CHAR_RE.test(rawPath)) return true
  const segments = rawPath.split('/')
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!
    if (seg === '.' || seg === '..') return true
    const lower = seg.toLowerCase()
    if (lower === '%2e' || lower === '%2e%2e' || lower === '.%2e' || lower === '%2e.') return true
  }
  return false
}

function decodePathParam(raw: string, label: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    throw new AdminHttpError(400, 'BAD_REQUEST', `Malformed URL encoding in ${label}`)
  }
  if (
    decoded.length === 0 ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    CTRL_CHAR_RE.test(decoded)
  ) {
    throw new AdminHttpError(400, 'BAD_REQUEST', `Invalid ${label}`)
  }
  return decoded
}

function parseGameIdParam(raw: string): number {
  const decoded = decodePathParam(raw, 'gameId')
  if (!POSITIVE_INT_RE.test(decoded)) {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'gameId must be a positive integer')
  }
  const value = Number.parseInt(decoded, 10)
  if (!Number.isSafeInteger(value) || value < 1 || value > 0x7fffffff) {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'gameId is out of valid range')
  }
  return value
}

function parseOptionalIntQuery(
  raw: string | null,
  label: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === null || raw === '') return fallback
  const trimmed = raw.trim()
  if (!/^-?\d+$/.test(trimmed)) {
    throw new AdminHttpError(400, 'BAD_REQUEST', `Invalid integer query parameter "${label}"`)
  }
  const value = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AdminHttpError(
      400,
      'BAD_REQUEST',
      `Query parameter "${label}" must be an integer in [${min}, ${max}]`,
    )
  }
  return value
}

function parseOptionalBoolQuery(raw: string | null, label: string): boolean {
  if (raw === null || raw === '') return false
  const lower = raw.trim().toLowerCase()
  if (lower === 'true' || lower === '1') return true
  if (lower === 'false' || lower === '0') return false
  throw new AdminHttpError(400, 'BAD_REQUEST', `Invalid boolean query parameter "${label}"`)
}

function parseOptionalReason(raw: unknown, label = 'reason'): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new AdminHttpError(400, 'BAD_REQUEST', `${label} must be a string`)
  }
  const cleaned = sanitizeAuditText(raw, 200)
  return cleaned.length > 0 ? cleaned : undefined
}

function formatUntrustedForError(value: unknown): string {
  if (typeof value === 'string') return sanitizeAuditText(value, 64)
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null ||
    value === undefined
  ) {
    return String(value)
  }
  return typeof value
}

function sanitizeRoomControlValue(raw: unknown): RoomControlValue {
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    if (raw.length > MAX_ROOM_CONTROL_VALUE_LEN) {
      throw new AdminHttpError(
        400,
        'BAD_REQUEST',
        `value string must be at most ${MAX_ROOM_CONTROL_VALUE_LEN} characters`,
      )
    }
    return raw.replace(CTRL_CHAR_GLOBAL_RE, '')
  }
  throw new AdminHttpError(
    400,
    'BAD_REQUEST',
    'value must be a boolean, finite number, or string',
  )
}

function sanitizeRoomControlOpts(raw: unknown): Readonly<Record<string, unknown>> {
  if (!isPlainObject(raw)) {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'opts must be a JSON object')
  }
  const entries = Object.entries(raw)
  if (entries.length > MAX_ROOM_CONTROL_OPT_KEYS) {
    throw new AdminHttpError(
      400,
      'BAD_REQUEST',
      `opts must have at most ${MAX_ROOM_CONTROL_OPT_KEYS} entries`,
    )
  }
  const cleaned: Record<string, unknown> = {}
  for (let i = 0; i < entries.length; i++) {
    const [key, val] = entries[i]!
    if (val === undefined) continue
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const safeKey = sanitizeAuditText(key, 32) || 'key'
    if (key === 'text') {
      if (typeof val !== 'string') {
        throw new AdminHttpError(400, 'BAD_REQUEST', 'opts.text must be a string')
      }
      if (val.length > MAX_ROOM_CONTROL_OPT_TEXT_LEN) {
        throw new AdminHttpError(
          400,
          'BAD_REQUEST',
          `opts.text must be at most ${MAX_ROOM_CONTROL_OPT_TEXT_LEN} characters`,
        )
      }
      cleaned.text = val.replace(CTRL_CHAR_GLOBAL_RE, '')
      continue
    }
    if (typeof val === 'string') {
      if (val.length > MAX_ROOM_CONTROL_OPT_TEXT_LEN) {
        throw new AdminHttpError(
          400,
          'BAD_REQUEST',
          `opts.${safeKey} must be at most ${MAX_ROOM_CONTROL_OPT_TEXT_LEN} characters`,
        )
      }
      cleaned[key] = val.replace(CTRL_CHAR_GLOBAL_RE, '')
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        throw new AdminHttpError(400, 'BAD_REQUEST', `opts.${safeKey} must be a finite number`)
      }
      cleaned[key] = val
    } else if (typeof val === 'boolean' || val === null) {
      cleaned[key] = val
    } else {
      throw new AdminHttpError(400, 'BAD_REQUEST', `opts.${safeKey} must be a primitive value`)
    }
  }
  return cleaned
}

function truncateUtf8(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return ''
  let out = ''
  let usedBytes = 0
  for (const ch of input) {
    const codePoint = ch.codePointAt(0)!
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue
    const chBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (usedBytes + chBytes > maxBytes) break
    out += ch
    usedBytes += chBytes
  }
  return out
}

function parseBroadcastOption(
  raw: unknown,
  buildAutoMessage: () => string,
): string | undefined {
  if (raw === undefined || raw === false) return undefined
  if (raw === true) {
    return truncateUtf8(buildAutoMessage(), 255)
  }
  if (typeof raw === 'string') {
    if (raw.trim().length === 0) {
      throw new AdminHttpError(400, 'BAD_REQUEST', 'broadcast message must not be empty')
    }
    if (CTRL_CHAR_RE.test(raw)) {
      throw new AdminHttpError(
        400,
        'BAD_REQUEST',
        'broadcast message must not contain control characters',
      )
    }
    if (Buffer.byteLength(raw, 'utf8') > 255) {
      throw new AdminHttpError(
        400,
        'BAD_REQUEST',
        'broadcast message must be at most 255 UTF-8 bytes',
      )
    }
    return raw
  }
  throw new AdminHttpError(400, 'BAD_REQUEST', 'broadcast must be a boolean or string')
}

function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    let settled = false
    let listenersAttached = false
    const chunks: Buffer[] = []
    let totalBytes = 0

    const detachListeners = (): void => {
      if (!listenersAttached) return
      listenersAttached = false
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('error', onErr)
      req.removeListener('close', onClose)
    }

    const finishErr = (err: AdminHttpError): void => {
      if (settled) return
      settled = true
      detachListeners()
      // Prevent unhandled 'error' events if a TCP RST lands while awaiting audit fsync.
      req.on('error', NOOP_STREAM_ERROR)
      if (err.closeConnection) {
        req.pause()
      }
      rejectBody(err)
    }

    const onData = (chunk: Buffer | string): void => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      totalBytes += buf.byteLength
      if (totalBytes > maxBytes) {
        finishErr(
          new AdminHttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds limit of ${maxBytes} bytes`,
            true,
          ),
        )
        return
      }
      chunks.push(buf)
    }

    const onEnd = (): void => {
      if (settled) return
      settled = true
      detachListeners()
      resolveBody(totalBytes === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, totalBytes))
    }

    const onErr = (): void => {
      finishErr(new AdminHttpError(400, 'BAD_REQUEST', 'Request stream read error', true))
    }

    const onClose = (): void => {
      if (!settled && !req.complete) {
        finishErr(
          new AdminHttpError(
            400,
            'BAD_REQUEST',
            'Request stream closed before body completed',
            true,
          ),
        )
      }
    }

    if (req.destroyed && !req.complete) {
      finishErr(
        new AdminHttpError(400, 'BAD_REQUEST', 'Request stream closed before body completed', true),
      )
      return
    }

    const contentLengthHeader = req.headers['content-length']
    if (Array.isArray(contentLengthHeader)) {
      finishErr(new AdminHttpError(400, 'BAD_REQUEST', 'Duplicate Content-Length header', true))
      return
    }
    if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim().length > 0) {
      const trimmedLen = contentLengthHeader.trim()
      if (!NON_NEGATIVE_INT_HEADER_RE.test(trimmedLen)) {
        finishErr(new AdminHttpError(400, 'BAD_REQUEST', 'Invalid Content-Length header', true))
        return
      }
      const declared = Number(trimmedLen)
      if (!Number.isSafeInteger(declared) || declared < 0) {
        finishErr(new AdminHttpError(400, 'BAD_REQUEST', 'Invalid Content-Length header', true))
        return
      }
      if (declared > maxBytes) {
        finishErr(
          new AdminHttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds limit of ${maxBytes} bytes`,
            true,
          ),
        )
        return
      }
    }

    listenersAttached = true
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onErr)
    req.on('close', onClose)
  })
}

function parseJsonObjectBuffer(buf: Buffer): Record<string, unknown> {
  if (buf.byteLength === 0) return {}
  const text = buf.toString('utf8').trim()
  if (text.length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'Malformed JSON request body')
  }
  if (!isPlainObject(parsed)) {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'JSON request body must be an object')
  }
  return parsed
}

async function readJsonObjectBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const buf = await readRawBody(req, maxBytes)
  return parseJsonObjectBuffer(buf)
}

function applySecurityHeaders(res: ServerResponse): void {
  for (const [key, value] of Object.entries(ADMIN_SECURITY_HEADERS)) {
    res.setHeader(key, value)
  }
}

function finishResponse(
  req: IncomingMessage,
  res: ServerResponse,
  payload: Buffer | undefined,
  closeAfterEnd: boolean,
): void {
  if (closeAfterEnd) {
    res.setHeader('Connection', 'close')
    res.end(payload, () => {
      if (!req.socket.destroyed) {
        req.socket.end()
        const killTimer: ReturnType<typeof setTimeout> = setTimeout(() => {
          if (!req.socket.destroyed) {
            req.socket.destroy()
          }
        }, 100)
        if (typeof killTimer === 'object' && killTimer !== null && 'unref' in killTimer) {
          killTimer.unref()
        }
      }
    })
    return
  }
  res.end(payload)
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Readonly<Record<string, string>>,
  closeAfterEnd = false,
): void {
  if (res.writableEnded || res.destroyed) return
  if (res.headersSent) {
    res.destroy()
    return
  }
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(payload.byteLength))
  if (extraHeaders !== undefined) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v)
    }
  }
  finishResponse(req, res, payload, closeAfterEnd)
}

function sendBinary(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  bytes: Uint8Array,
  contentType: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (res.writableEnded || res.destroyed) return
  const payload = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  res.statusCode = status
  res.setHeader('Content-Type', contentType)
  res.setHeader('Content-Length', String(payload.byteLength))
  if (extraHeaders !== undefined) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v)
    }
  }
  finishResponse(req, res, payload, false)
}

function sanitizePublicAccount(account: RealmAccountInfo): RealmAccountInfo {
  return {
    username: account.username,
    createdAt: account.createdAt,
    banned: account.banned,
    ...(account.lastLoginAt !== undefined ? { lastLoginAt: account.lastLoginAt } : {}),
    ...(account.banReason !== undefined ? { banReason: account.banReason } : {}),
    ...(account.flags !== undefined ? { flags: account.flags } : {}),
    ...(account.role !== undefined ? { role: account.role } : {}),
  }
}

function sanitizeLockInfo(lock: CharacterLockInfo | null): Record<string, unknown> | null {
  if (lock === null) return null
  // Explicitly omit `lockToken` and `adminHoldToken` secrets.
  return {
    charName: lock.charName,
    accountName: lock.accountName,
    state: lock.state,
    owner: lock.owner,
    bootId: lock.bootId,
    acquiredAt: lock.acquiredAt,
    ...(lock.gameId !== undefined ? { gameId: lock.gameId } : {}),
    ...(lock.workerId !== undefined ? { workerId: lock.workerId } : {}),
    ...(lock.nodeId !== undefined ? { nodeId: lock.nodeId } : {}),
    ...(lock.fencingEpoch !== undefined ? { fencingEpoch: lock.fencingEpoch } : {}),
    ...(lock.expiresAt !== undefined ? { expiresAt: lock.expiresAt } : {}),
    ...(lock.leaseExpiresAt !== undefined ? { leaseExpiresAt: lock.leaseExpiresAt } : {}),
    ...(lock.pendingAdminHold === true ? { pendingAdminHold: true } : {}),
  }
}

function formatRoomSummary(room: AdminRoomSummary): Record<string, unknown> {
  return {
    id: room.gameId,
    ...room,
  }
}

function formatRoomPlayer(player: AdminRoomPlayerView): Record<string, unknown> {
  return {
    ...player,
    classId: player.charClass,
  }
}

function formatRoomDetail(room: AdminRoomDetail): Record<string, unknown> {
  return {
    id: room.gameId,
    ...room,
    players: room.players.map((p) => formatRoomPlayer(p)),
  }
}

function formatOnlinePlayer(player: AdminOnlinePlayerView): Record<string, unknown> {
  return {
    ...player,
    classId: player.charClass,
  }
}

function formatHistogram(hist: TickLatencyHistogramSnapshot): Record<string, unknown> {
  const buckets: Array<{ readonly label: string; readonly count: number }> = []
  for (let i = 0; i < hist.labels.length; i++) {
    buckets.push({
      label: hist.labels[i]!,
      count: hist.counts[i] ?? 0,
    })
  }
  return {
    ...hist,
    p50: hist.p50Ms,
    p95: hist.p95Ms,
    p99: hist.p99Ms,
    max: hist.maxMs,
    buckets,
  }
}

function formatSafeDownloadFilename(charName: string): string {
  const safe = charName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+|\.+$/g, '')
  return `${safe.length > 0 ? safe : 'character'}.d2s`
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function validateD2sStrict(d2sBytes: Uint8Array, tables: ItemDataTables): D2sDecodedCharacterSave {
  // `validateRealmD2sBytes` enforces bounds (0x2fd..MAX_REALM_D2S_BYTES), magic/version,
  // rotating checksum (`verifyD2sChecksum`), and full `tryReadD2sSave113c` parse.
  return validateRealmD2sBytes(d2sBytes, tables)
}

function assertD2sMatchesTargetName(embeddedName: string, targetCharName: string): void {
  if (
    embeddedName.length < 1 ||
    embeddedName.length > 15 ||
    embeddedName.toLowerCase() !== targetCharName.toLowerCase()
  ) {
    throw new AdminHttpError(
      400,
      'BAD_REQUEST',
      `.d2s embedded character name "${embeddedName}" does not match target "${targetCharName}"`,
    )
  }
}

function decodeCanonicalBase64(raw: string): Uint8Array {
  const compact = raw.replace(/[\r\n\t ]+/g, '')
  if (compact.length === 0 || compact.length % 4 !== 0 || !CANONICAL_BASE64_RE.test(compact)) {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'Malformed or non-canonical base64 in d2sBase64')
  }
  const decodedBuf = Buffer.from(compact, 'base64')
  if (decodedBuf.toString('base64') !== compact) {
    throw new AdminHttpError(400, 'BAD_REQUEST', 'Malformed or non-canonical base64 in d2sBase64')
  }
  return new Uint8Array(decodedBuf.buffer, decodedBuf.byteOffset, decodedBuf.byteLength).slice()
}

function extractDecodedStats(save: D2sDecodedCharacterSave): Record<string, unknown> {
  return {
    name: save.name,
    classId: save.classId,
    level: save.level,
    statusFlags: save.statusFlags,
    hardcore: save.isHardcore,
    dead: save.isDead,
    expansion: save.isExpansion,
    ladder: (save.statusFlags & 0x40) !== 0,
    progression: save.progression,
    experience: save.attributes.experience,
    strength: save.attributes.strength,
    energy: save.attributes.energy,
    dexterity: save.attributes.dexterity,
    vitality: save.attributes.vitality,
    statpts: save.attributes.statpts,
    newskills: save.attributes.newskills,
    gold: save.attributes.gold,
    goldbank: save.attributes.goldbank,
    itemCount: save.items.length,
  }
}

async function refreshLadderAfterSaveChange(
  realm: RealmServerHandle,
  charName: string,
  decoded: D2sDecodedCharacterSave,
  playerInfoFileTime: { readonly lo: number; readonly hi: number },
): Promise<void> {
  try {
    await realm.services.ladder.removeEntry(charName)
    await realm.services.ladder.updateFromSave(decoded, playerInfoFileTime)
  } catch (err) {
    realm.logger.warn('admin', 'Failed to refresh ladder entry after admin save change', {
      charName,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

async function acquireMaintenanceHold(
  realm: RealmServerHandle,
  charName: string,
  accountName: string,
  kickFirst: boolean,
  reason: string,
): Promise<{ readonly adminHoldToken: string; readonly kicked: boolean }> {
  const adminHoldToken = `admin-${randomBytes(16).toString('base64url')}`
  if (!kickFirst) {
    try {
      await realm.storage.locks.acquireCharLock(charName, {
        accountName,
        state: 'admin_maintenance',
        owner: 'admin_maintenance',
        bootId: realm.bootId,
        lockToken: adminHoldToken,
        acquiredAt: Date.now(),
      })
      return { adminHoldToken, kicked: false }
    } catch (err) {
      if (err instanceof RealmDomainError && err.code === 'CHARACTER_LOCKED') {
        const current = await realm.storage.locks.getCharLock(charName).catch(() => null)
        if (current?.state === 'admin_maintenance' || current?.pendingAdminHold === true) {
          throw new AdminHttpError(
            409,
            'CHAR_LOCKED',
            `Character "${charName}" is already held for admin maintenance`,
          )
        }
        const stateLabel = current !== null ? current.state : 'locked'
        throw new AdminHttpError(
          409,
          'CHAR_ONLINE',
          `Character "${charName}" is currently locked (${stateLabel}); retry with kickFirst: true`,
        )
      }
      throw err
    }
  }

  try {
    const hold = await realm.kickAndAcquireAdminHold(charName, adminHoldToken, reason)
    return { adminHoldToken, kicked: hold.kicked }
  } catch (err) {
    if (err instanceof RealmDomainError && err.code === 'CHARACTER_LOCKED') {
      const current = await realm.storage.locks.getCharLock(charName).catch(() => null)
      const isMaintenance =
        current?.state === 'admin_maintenance' ||
        current?.pendingAdminHold === true ||
        err.message.includes('admin_maintenance') ||
        err.message.includes('pending admin maintenance')
      throw new AdminHttpError(409, isMaintenance ? 'CHAR_LOCKED' : 'CHAR_ONLINE', err.message)
    }
    throw err
  }
}

async function releaseMaintenanceHoldSafe(
  realm: RealmServerHandle,
  charName: string,
  adminHoldToken: string,
): Promise<void> {
  try {
    await realm.storage.locks.releaseCharLock(charName, adminHoldToken)
  } catch (err) {
    realm.logger.error('admin', 'Failed to release admin_maintenance lock', {
      charName,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function mapErrorToHttp(err: unknown): {
  readonly status: number
  readonly code: string
  readonly message: string
  readonly closeConnection: boolean
} {
  if (err instanceof AdminHttpError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      closeConnection: err.closeConnection,
    }
  }
  if (err instanceof RoomControlError) {
    return {
      status: err.httpStatus,
      code: err.code,
      message: err.message,
      closeConnection: false,
    }
  }
  if (err instanceof RealmDomainError) {
    const overrideCode =
      typeof err.details?.apiCode === 'string' ? err.details.apiCode : undefined
    return {
      status: err.httpStatus,
      code: overrideCode ?? err.code,
      message: err.message,
      closeConnection: false,
    }
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'Internal server error',
    closeConnection: false,
  }
}

/** Creates the HTTP request handler serving `/admin/` UI and Bearer-authenticated `/admin/api/**`. */
export function createAdminRequestHandler(
  deps: AdminRouterDeps,
): (req: IncomingMessage, res: ServerResponse) => void {
  const tables = deps.tables ?? getDefault113cItemDataTables()
  let authenticator: AdminAuthenticator
  if (deps.authenticator !== undefined) {
    authenticator = deps.authenticator
  } else if (deps.tokenSha256 !== undefined) {
    authenticator = new AdminAuthenticator({ legacyTokenSha256: deps.tokenSha256 })
  } else {
    throw new RangeError(
      'createAdminRequestHandler requires either authenticator or tokenSha256 (fail-closed)',
    )
  }

  const ipAuthLimiter = new FailedAuthRateLimiter(deps.maxFailedAuthPerMinute)
  const principalAuthLimiter = new FailedAuthRateLimiter(
    deps.maxFailedAuthPerPrincipalPerMinute ?? deps.maxFailedAuthPerMinute,
  )
  const { realm, auditLog } = deps

  async function flushAuditAndSendJson(
    req: IncomingMessage,
    res: ServerResponse,
    audit: {
      readonly required: boolean
      readonly actor: string
      readonly role?: string | undefined
      readonly requiredPermission?: string | undefined
      readonly method: string
      readonly path: string
      readonly params: Record<string, unknown>
      readonly ok: boolean
      readonly statusCode: number
      readonly summary: string
    },
    body: Record<string, unknown>,
    extraHeaders?: Readonly<Record<string, string>>,
    closeAfterEnd = false,
  ): Promise<void> {
    if (audit.required) {
      try {
        await auditLog.append({
          actor: audit.actor,
          ...(audit.role !== undefined ? { role: audit.role } : {}),
          ...(audit.requiredPermission !== undefined
            ? { requiredPermission: audit.requiredPermission }
            : {}),
          method: audit.method,
          path: audit.path,
          params: audit.params,
          ok: audit.ok,
          statusCode: audit.statusCode,
          summary: audit.summary,
        })
      } catch (err) {
        realm.logger.error('admin', 'Failed to flush admin audit log entry', {
          method: audit.method,
          path: audit.path,
          error: err instanceof Error ? err.message : String(err),
        })
        if (audit.ok) {
          sendJson(
            req,
            res,
            500,
            {
              ok: false,
              code: 'AUDIT_LOG_ERROR',
              message: 'Failed to persist admin audit log entry',
            },
            undefined,
            closeAfterEnd,
          )
          return
        }
      }
    }
    sendJson(req, res, audit.statusCode, body, extraHeaders, closeAfterEnd)
  }

  async function sendForbidden(
    req: IncomingMessage,
    res: ServerResponse,
    principal: AuthenticatedAdminPrincipal,
    method: string,
    pathname: string,
    requiredPermission: AdminPermission,
    opts?: {
      readonly controlId?: string | undefined
      readonly bodyConsumed?: boolean | undefined
    },
  ): Promise<void> {
    const isMutating = MUTATING_METHODS.has(method)
    const message = `Forbidden: role "${principal.role}" lacks required permission "${requiredPermission}"`
    const closeAfterEnd = isMutating && opts?.bodyConsumed !== true
    if (closeAfterEnd) {
      // Prevent unread mutating request body / TCP RST from crashing while awaiting audit fsync.
      req.on('error', NOOP_STREAM_ERROR)
      req.pause()
    }
    const params: Record<string, unknown> = {
      code: 'INSUFFICIENT_PERMISSION',
      requiredPermission,
      role: principal.role,
      ...(opts?.controlId !== undefined ? { controlId: opts.controlId } : {}),
    }
    await flushAuditAndSendJson(
      req,
      res,
      {
        required: true,
        actor: principal.id,
        role: principal.role,
        requiredPermission,
        method,
        path: pathname,
        params,
        ok: false,
        statusCode: 403,
        summary: message,
      },
      {
        ok: false,
        code: 'INSUFFICIENT_PERMISSION',
        message,
        requiredPermission,
        role: principal.role,
        error: {
          code: 'INSUFFICIENT_PERMISSION',
          message,
          requiredPermission,
          role: principal.role,
        },
      },
      undefined,
      closeAfterEnd,
    )
  }

  async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Emit mandatory security headers unconditionally on every response.
    applySecurityHeaders(res)

    const method = (req.method ?? 'GET').toUpperCase()
    const rawUrl = req.url ?? '/'
    const isMutating = MUTATING_METHODS.has(method)

    if (hasUnsafeRawRequestPath(rawUrl)) {
      if (isMutating) {
        req.on('error', NOOP_STREAM_ERROR)
        req.pause()
      }
      sendJson(
        req,
        res,
        400,
        { ok: false, code: 'BAD_REQUEST', message: 'Invalid request path' },
        undefined,
        isMutating,
      )
      return
    }

    const url = parseIncomingUrl(req, '127.0.0.1')
    if (url === null || url.origin !== 'http://127.0.0.1') {
      req.on('error', NOOP_STREAM_ERROR)
      req.pause()
      sendJson(
        req,
        res,
        400,
        { ok: false, code: 'BAD_REQUEST', message: 'Malformed request URL' },
        undefined,
        true,
      )
      return
    }
    const pathname = url.pathname

    // ── Standalone Admin UI routes (no auth header required; prompts for Bearer token) ──
    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/' || pathname === '/admin') {
        res.statusCode = 302
        res.setHeader('Location', '/admin/')
        res.setHeader('Content-Length', '0')
        res.end()
        return
      }
      if (pathname === '/favicon.ico') {
        res.statusCode = 204
        res.end()
        return
      }
      if (pathname === '/admin/' || pathname === '/admin/index.html') {
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Content-Length', String(deps.uiHtml.byteLength))
        res.end(method === 'HEAD' ? undefined : deps.uiHtml)
        return
      }
    }

    if (!pathname.startsWith('/admin/api/') && pathname !== '/admin/metrics') {
      if (isMutating) {
        req.on('error', NOOP_STREAM_ERROR)
        req.pause()
      }
      sendJson(
        req,
        res,
        404,
        { ok: false, code: 'NOT_FOUND', message: 'Endpoint not found' },
        undefined,
        isMutating,
      )
      return
    }

    // ── Dual brute-force rate limiters & Bearer authentication on /admin/api/** and /admin/metrics ──
    const clientIp = normalizeIpAddress(req.socket.remoteAddress)
    const nowMs = Date.now()
    const ipBlockState = ipAuthLimiter.checkBlocked(clientIp, nowMs)
    if (ipBlockState.blocked) {
      if (isMutating) {
        req.on('error', NOOP_STREAM_ERROR)
        req.pause()
      }
      sendJson(
        req,
        res,
        429,
        {
          ok: false,
          code: 'RATE_LIMITED',
          message: 'Too many failed authentication attempts',
        },
        { 'Retry-After': String(ipBlockState.retryAfterSec) },
        isMutating,
      )
      return
    }

    const rawToken = extractBearerCredential(req)
    const candidatePrincipalKey =
      rawToken !== null ? extractCandidatePrincipalKey(rawToken) : null
    if (candidatePrincipalKey !== null) {
      const principalBlockState = principalAuthLimiter.checkBlocked(candidatePrincipalKey, nowMs)
      if (principalBlockState.blocked) {
        if (isMutating) {
          req.on('error', NOOP_STREAM_ERROR)
          req.pause()
        }
        sendJson(
          req,
          res,
          429,
          {
            ok: false,
            code: 'RATE_LIMITED',
            message: 'Too many failed authentication attempts',
          },
          { 'Retry-After': String(principalBlockState.retryAfterSec) },
          isMutating,
        )
        return
      }
    }

    // Explicitly reject any query-string token parameter (case-insensitive) on /admin/api/** and /admin/metrics.
    const hasQueryToken = hasForbiddenQueryToken(url)
    let principal: AuthenticatedAdminPrincipal | null = null
    if (!hasQueryToken && rawToken !== null) {
      try {
        principal = await authenticator.authenticate(rawToken, {
          beforeScrypt: () => {
            const checkNow = Date.now()
            const ipState = ipAuthLimiter.checkBlocked(clientIp, checkNow)
            if (ipState.blocked) return ipState
            if (candidatePrincipalKey !== null) {
              const pState = principalAuthLimiter.checkBlocked(candidatePrincipalKey, checkNow)
              if (pState.blocked) return pState
            }
            return { blocked: false, retryAfterSec: 0 }
          },
        })
      } catch (err) {
        if (err instanceof AdminAuthBusyError) {
          if (isMutating) {
            req.on('error', NOOP_STREAM_ERROR)
            req.pause()
          }
          sendJson(
            req,
            res,
            429,
            {
              ok: false,
              code: 'RATE_LIMITED',
              message: 'Too many concurrent authentication attempts',
            },
            { 'Retry-After': String(err.retryAfterSec) },
            isMutating,
          )
          return
        }
        throw err
      }
    }

    if (principal === null) {
      const failNow = Date.now()
      ipAuthLimiter.recordFailure(clientIp, failNow)
      if (candidatePrincipalKey !== null) {
        principalAuthLimiter.recordFailure(candidatePrincipalKey, failNow)
      }
      realm.logger.warn('admin', 'Rejected unauthorized admin API request', {
        method,
        path: pathname,
        ip: clientIp,
        hadQueryToken: hasQueryToken,
      })
      if (isMutating) {
        req.on('error', NOOP_STREAM_ERROR)
        req.pause()
      }
      await flushAuditAndSendJson(
        req,
        res,
        {
          required: isMutating,
          actor: 'unauthenticated',
          method,
          path: pathname,
          params: {},
          ok: false,
          statusCode: 401,
          summary: hasQueryToken
            ? 'Rejected query-string token authentication attempt'
            : 'Unauthorized admin API request',
        },
        { ok: false, code: 'UNAUTHENTICATED', message: 'Unauthorized' },
        { 'WWW-Authenticate': 'Bearer' },
        isMutating,
      )
      return
    }

    // Never clear `ipAuthLimiter` on auth success (prevents low-privilege accounts from resetting
    // the per-IP counter between brute-force guesses). Clear `principalAuthLimiter` strictly for
    // the authenticated identity (including legacy tokens containing `:` in hybrid mode).
    if (!principal.legacySingleToken) {
      principalAuthLimiter.clear(principal.id.toLowerCase())
    } else if (candidatePrincipalKey !== null) {
      principalAuthLimiter.clear(candidatePrincipalKey)
    }

    // Unforgeable authenticated identity bound to audit log `actor` and MOTD `updatedBy`.
    const actor = principal.id
    const role = principal.role

    // ── Centralized fail-closed RBAC gate BEFORE reading request bodies ──
    const policy = resolveAdminRoutePolicy(method, pathname)
    if (policy.kind === 'not_found') {
      if (isMutating) {
        req.on('error', NOOP_STREAM_ERROR)
        req.pause()
      }
      await flushAuditAndSendJson(
        req,
        res,
        {
          required: isMutating,
          actor,
          role,
          method,
          path: pathname,
          params: {},
          ok: false,
          statusCode: 404,
          summary: 'NOT_FOUND: Admin API endpoint not found',
        },
        { ok: false, code: 'NOT_FOUND', message: 'Admin API endpoint not found' },
        undefined,
        isMutating,
      )
      return
    }

    if (policy.kind === 'method_not_allowed') {
      if (!hasAdminPermission(principal, policy.permission)) {
        await sendForbidden(req, res, principal, method, pathname, policy.permission)
        return
      }
      if (isMutating) {
        req.on('error', NOOP_STREAM_ERROR)
        req.pause()
      }
      const allowMsg =
        policy.allow === 'GET, HEAD'
          ? 'Method not allowed; use GET or HEAD'
          : `Method not allowed; use ${policy.allow}`
      await flushAuditAndSendJson(
        req,
        res,
        {
          required: isMutating,
          actor,
          role,
          method,
          path: pathname,
          params: {},
          ok: false,
          statusCode: 405,
          summary: `METHOD_NOT_ALLOWED: ${allowMsg}`,
        },
        {
          ok: false,
          code: 'METHOD_NOT_ALLOWED',
          message: allowMsg,
        },
        { Allow: policy.allow },
        isMutating,
      )
      return
    }

    if (policy.kind === 'require' && !hasAdminPermission(principal, policy.permission)) {
      await sendForbidden(req, res, principal, method, pathname, policy.permission)
      return
    }

    if (policy.kind === 'authenticated_self') {
      sendJson(req, res, 200, {
        ok: true,
        id: principal.id,
        role: principal.role,
        permissions: principal.permissionsList,
        legacySingleToken: principal.legacySingleToken,
        ...(principal.displayName !== undefined ? { displayName: principal.displayName } : {}),
      })
      return
    }

    const auditParams: Record<string, unknown> = {}
    let auditSummary = `${method} ${pathname}`

    try {
      // ── Prometheus Metrics (`GET` / `HEAD` only) ─────────────────────────
      if (pathname === '/admin/metrics') {
        const snap = await realm.refreshStatus().catch(() => realm.getStatus())
        const retiredHist = realm.scheduler.getRetiredTickHistogram()
        const mergedTickHistogram =
          retiredHist.tickCount > 0
            ? mergeTickHistograms([snap.tickHistogram, retiredHist])
            : snap.tickHistogram
        const metricsSnap: RealmServerStatusSnapshot = {
          ...snap,
          tickHistogram: mergedTickHistogram,
          totalOverrunCount: mergedTickHistogram.overrunCount,
        }
        const text = formatPrometheusMetrics(metricsSnap, {
          savesSucceededTotal: realm.saveCoordinator.totalSucceeded,
          saveRetriesTotal: realm.saveCoordinator.totalRetries,
          savePersistentFailuresTotal: realm.saveCoordinator.persistentFailures,
        })
        const payload = Buffer.from(text, 'utf8')
        if (!res.writableEnded && !res.destroyed) {
          res.statusCode = 200
          res.setHeader('Content-Type', PROMETHEUS_CONTENT_TYPE)
          res.setHeader('Content-Length', String(payload.byteLength))
          finishResponse(req, res, method === 'HEAD' ? undefined : payload, false)
        }
        return
      }

      // ── Rooms ────────────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/rooms') {
        if (realm.controlHub !== null) {
          await realm.controlHub.refreshAllNodeStats(1_000).catch(() => [])
        } else {
          await realm.scheduler.refreshWorkerStats(1_000).catch(() => [])
        }
        const rooms = realm.listRooms().map((r) => formatRoomSummary(r))
        sendJson(req, res, 200, { ok: true, rooms })
        return
      }

      if (pathname.startsWith('/admin/api/rooms/')) {
        const rest = pathname.slice('/admin/api/rooms/'.length)
        const parts = rest.split('/')
        if (method === 'GET' && parts.length === 1) {
          const gameId = parseGameIdParam(parts[0]!)
          const detail = await realm.getRoomDetail(gameId)
          if (detail === null) {
            throw new AdminHttpError(404, 'GAME_NOT_FOUND', `Room ${gameId} not found`)
          }
          sendJson(req, res, 200, { ok: true, room: formatRoomDetail(detail) })
          return
        }

        if (parts.length === 2 && parts[1] === 'close' && method === 'POST') {
          const gameId = parseGameIdParam(parts[0]!)
          auditParams.gameId = gameId
          const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)

          const customReason = parseOptionalReason(body.reason)
          const reason = customReason ?? 'Closed by administrator'
          const broadcastMessage = parseBroadcastOption(body.broadcast, () =>
            customReason !== undefined
              ? `Room is closing: ${customReason}`
              : 'Room is being closed by administrator.',
          )

          auditParams.reason = reason
          if (broadcastMessage !== undefined) {
            auditParams.broadcast = sanitizeAuditText(broadcastMessage, 255)
          }

          if (realm.isShuttingDown) {
            throw new AdminHttpError(503, 'SERVER_DOWN', 'Realm server is shutting down')
          }

          const result = await realm.forceCloseRoom(gameId, {
            reason,
            ...(broadcastMessage !== undefined ? { broadcastMessage } : {}),
            saveReason: 'admin_close',
          })

          auditParams.roomName = result.roomName
          auditParams.sandbox = result.sandbox
          auditParams.kickedPlayers = result.kickedPlayers
          auditParams.savedPlayers = result.savedPlayers
          auditParams.saveFailures = result.saveFailures
          auditParams.cancelledPendingJoins = result.cancelledPendingJoins
          auditParams.broadcastSent = result.broadcastSent
          auditParams.broadcastRecipients = result.broadcastRecipients
          auditSummary = `Force-closed room #${result.gameId} ("${result.roomName}", kicked=${result.kickedPlayers}, saved=${result.savedPlayers}, sandbox=${String(result.sandbox)}, reason=${result.reason})`

          await flushAuditAndSendJson(
            req,
            res,
            {
              required: true,
              actor,
              role,
              method,
              path: pathname,
              params: auditParams,
              ok: true,
              statusCode: 200,
              summary: auditSummary,
            },
            {
              ok: true,
              ...result,
            },
          )
          return
        }

        if (parts.length === 2 && parts[1] === 'controls' && method === 'GET') {
          const gameId = parseGameIdParam(parts[0]!)
          const controls = await realm.getRoomControls(gameId)
          sendJson(req, res, 200, { ok: true, gameId, controls })
          return
        }

        if (parts.length === 3 && parts[1] === 'controls' && method === 'POST') {
          const gameId = parseGameIdParam(parts[0]!)
          const subAction = parts[2]!
          auditParams.gameId = gameId
          const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
          const hasSandboxPerm = hasAdminPermission(principal, 'rooms:control_sandbox')
          const requireNonSandbox = !hasSandboxPerm
          let commandControlId: string | undefined

          let command: RoomControlCommand
          if (subAction === 'sandbox') {
            if (typeof body.enabled !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'enabled boolean is required')
            }
            if (body.autoBroadcast !== undefined && typeof body.autoBroadcast !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'autoBroadcast must be a boolean')
            }
            auditParams.enabled = body.enabled
            command = {
              action: 'set_sandbox',
              enabled: body.enabled,
              ...(body.autoBroadcast !== undefined ? { autoBroadcast: body.autoBroadcast } : {}),
            }
            auditSummary = `Set room #${gameId} sandbox=${String(body.enabled)}`
          } else if (subAction === 'execute') {
            if (typeof body.controlId !== 'string' || body.controlId.trim().length === 0) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId string is required')
            }
            if (body.controlId.trim().length > 64) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId must be at most 64 characters')
            }
            const controlId = sanitizeAuditText(body.controlId.trim(), 64)
            if (controlId.length === 0) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId string is required')
            }
            commandControlId = controlId
            // Secondary RBAC gate BEFORE remaining parameter validation or execution (I5, C3).
            const enableSandboxOpt = body.enableSandbox
            if (enableSandboxOpt !== undefined && typeof enableSandboxOpt !== 'boolean') {
              let prePerm = getRequiredRoomControlExecutePermission(controlId, false)
              if (prePerm === 'rooms:control' && controlId === 'ctrl_reset_all' && requireNonSandbox) {
                const controls = await realm.getRoomControls(gameId)
                prePerm = getRequiredRoomControlExecutePermission(controlId, false, controls)
              }
              if (!hasAdminPermission(principal, prePerm)) {
                await sendForbidden(req, res, principal, method, pathname, prePerm, {
                  controlId,
                  bodyConsumed: true,
                })
                return
              }
              throw new AdminHttpError(400, 'BAD_REQUEST', 'enableSandbox must be a boolean')
            }
            let requiredExecPerm = getRequiredRoomControlExecutePermission(
              controlId,
              enableSandboxOpt,
            )
            if (
              requiredExecPerm === 'rooms:control' &&
              controlId === 'ctrl_reset_all' &&
              requireNonSandbox
            ) {
              const controls = await realm.getRoomControls(gameId)
              requiredExecPerm = getRequiredRoomControlExecutePermission(
                controlId,
                enableSandboxOpt,
                controls,
              )
            }
            if (!hasAdminPermission(principal, requiredExecPerm)) {
              await sendForbidden(req, res, principal, method, pathname, requiredExecPerm, {
                controlId,
                bodyConsumed: true,
              })
              return
            }

            if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'enabled must be a boolean')
            }
            let parsedValue: RoomControlValue | undefined
            if (body.value !== undefined) {
              parsedValue = sanitizeRoomControlValue(body.value)
            }
            let parsedOpts: Readonly<Record<string, unknown>> | undefined
            if (body.opts !== undefined) {
              parsedOpts = sanitizeRoomControlOpts(body.opts)
            }
            let parsedTarget: string | undefined
            if (body.target !== undefined) {
              if (typeof body.target !== 'string' || body.target.trim().length > 32) {
                throw new AdminHttpError(400, 'BAD_REQUEST', 'target must be a string (<= 32 chars)')
              }
              parsedTarget = body.target.trim().replace(CTRL_CHAR_GLOBAL_RE, '')
            }
            if (
              body.durationSec !== undefined &&
              (typeof body.durationSec !== 'number' || !Number.isFinite(body.durationSec))
            ) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'durationSec must be a finite number')
            }
            if (body.autoBroadcast !== undefined && typeof body.autoBroadcast !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'autoBroadcast must be a boolean')
            }
            if (body.confirmed !== undefined && typeof body.confirmed !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'confirmed must be a boolean')
            }

            auditParams.controlId = controlId
            if (body.enabled !== undefined) auditParams.enabled = body.enabled
            if (parsedValue !== undefined) auditParams.value = parsedValue
            if (parsedTarget !== undefined) auditParams.target = parsedTarget
            if (body.durationSec !== undefined) auditParams.durationSec = body.durationSec
            if (enableSandboxOpt === true) auditParams.enableSandbox = true
            if (parsedOpts !== undefined) auditParams.opts = parsedOpts

            command = {
              action: 'execute',
              controlId,
              ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
              ...(parsedValue !== undefined ? { value: parsedValue } : {}),
              ...(parsedOpts !== undefined ? { opts: parsedOpts } : {}),
              ...(parsedTarget !== undefined ? { target: parsedTarget } : {}),
              ...(body.durationSec !== undefined ? { durationSec: body.durationSec } : {}),
              ...(body.autoBroadcast !== undefined ? { autoBroadcast: body.autoBroadcast } : {}),
              ...(enableSandboxOpt !== undefined ? { enableSandbox: enableSandboxOpt } : {}),
              ...(body.confirmed !== undefined ? { confirmed: body.confirmed } : {}),
              ...(requireNonSandbox ? { requireNonSandbox: true } : {}),
            }
            auditSummary = `Executed room #${gameId} control "${controlId}"`
          } else if (subAction === 'cancel') {
            if (typeof body.controlId !== 'string' || body.controlId.trim().length === 0) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId string is required')
            }
            if (body.controlId.trim().length > 64) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId must be at most 64 characters')
            }
            const controlId = sanitizeAuditText(body.controlId.trim(), 64)
            if (controlId.length === 0) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId string is required')
            }
            commandControlId = controlId
            // Secondary RBAC gate BEFORE remaining validation or execution (I5).
            const requiredCancelPerm = getRequiredRoomControlCancelPermission(controlId)
            if (!hasAdminPermission(principal, requiredCancelPerm)) {
              await sendForbidden(req, res, principal, method, pathname, requiredCancelPerm, {
                controlId,
                bodyConsumed: true,
              })
              return
            }
            if (body.autoBroadcast !== undefined && typeof body.autoBroadcast !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'autoBroadcast must be a boolean')
            }
            auditParams.controlId = controlId
            command = {
              action: 'cancel',
              controlId,
              ...(body.autoBroadcast !== undefined ? { autoBroadcast: body.autoBroadcast } : {}),
              ...(requireNonSandbox ? { requireNonSandbox: true } : {}),
            }
            auditSummary = `Cancelled room #${gameId} control "${controlId}"`
          } else if (subAction === 'reset') {
            commandControlId = 'ctrl_reset_all'
            // Secondary RBAC gate BEFORE remaining validation or execution (C3, I5).
            if (requireNonSandbox) {
              const controls = await realm.getRoomControls(gameId)
              const requiredResetPerm = getRequiredRoomControlResetPermission(controls)
              if (!hasAdminPermission(principal, requiredResetPerm)) {
                await sendForbidden(req, res, principal, method, pathname, requiredResetPerm, {
                  controlId: 'ctrl_reset_all',
                  bodyConsumed: true,
                })
                return
              }
            }
            if (body.confirmed !== undefined && typeof body.confirmed !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'confirmed must be a boolean')
            }
            if (body.autoBroadcast !== undefined && typeof body.autoBroadcast !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'autoBroadcast must be a boolean')
            }
            auditParams.confirmed = body.confirmed === true
            command = {
              action: 'reset_all',
              confirmed: body.confirmed === true,
              ...(body.autoBroadcast !== undefined ? { autoBroadcast: body.autoBroadcast } : {}),
              ...(requireNonSandbox ? { requireNonSandbox: true } : {}),
            }
            auditSummary = `Reset all modifiers for room #${gameId}`
          } else {
            throw new AdminHttpError(404, 'NOT_FOUND', 'Admin API endpoint not found')
          }

          let result: Awaited<ReturnType<RealmServerHandle['executeRoomControl']>>
          try {
            result = await realm.executeRoomControl(gameId, command)
          } catch (execErr) {
            if (
              execErr instanceof RoomControlError &&
              (execErr.code === 'INSUFFICIENT_PERMISSION' || execErr.httpStatus === 403)
            ) {
              const deniedControlId =
                typeof execErr.details?.controlId === 'string'
                  ? execErr.details.controlId
                  : commandControlId
              await sendForbidden(
                req,
                res,
                principal,
                method,
                pathname,
                'rooms:control_sandbox',
                {
                  ...(deniedControlId !== undefined ? { controlId: deniedControlId } : {}),
                  bodyConsumed: true,
                },
              )
              return
            }
            throw execErr
          }
          if (result.metrics !== undefined) {
            auditParams.metrics = result.metrics
          }
          await flushAuditAndSendJson(
            req,
            res,
            {
              required: true,
              actor,
              role,
              method,
              path: pathname,
              params: auditParams,
              ok: true,
              statusCode: 200,
              summary: auditSummary,
            },
            {
              ...result,
              gameId,
            },
          )
          return
        }
      }

      // ── Players ──────────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/players') {
        let allStats: readonly WorkerStatsSnapshot[]
        if (realm.controlHub !== null) {
          await realm.controlHub.refreshAllNodeStats(1_000).catch(() => [])
          allStats = realm.controlHub.getAggregatedWorkers()
        } else {
          allStats = await realm.scheduler
            .refreshWorkerStats(1_000)
            .catch(() => realm.scheduler.getWorkerStats())
        }
        const liveByGameClient = new Map<
          string,
          { readonly areaId: number; readonly rttMs: number; readonly level: number }
        >()
        for (const w of allStats) {
          for (const g of w.games) {
            for (const p of g.players) {
              liveByGameClient.set(`${g.gameId}:${p.clientId}`, {
                areaId: p.areaId,
                rttMs: p.rttMs,
                level: p.level,
              })
            }
          }
        }
        const players = realm.listOnlinePlayers().map((p) => {
          const live = liveByGameClient.get(`${p.gameId}:${p.clientId}`)
          return formatOnlinePlayer(
            live !== undefined
              ? { ...p, areaId: live.areaId, rttMs: live.rttMs, level: live.level }
              : p,
          )
        })
        sendJson(req, res, 200, { ok: true, players })
        return
      }

      if (method === 'POST' && pathname.startsWith('/admin/api/players/')) {
        const parts = pathname.slice('/admin/api/players/'.length).split('/')
        if (parts.length === 2 && parts[1] === 'kick') {
          const charName = decodePathParam(parts[0]!, 'charName')
          auditParams.charName = charName
          const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
          const reason = parseOptionalReason(body.reason) ?? 'Kicked by administrator'
          auditParams.reason = reason

          const kicked = await realm.kickPlayer(charName, reason)
          if (!kicked) {
            throw new AdminHttpError(
              404,
              'PLAYER_NOT_ONLINE',
              `Player "${charName}" is not currently online`,
            )
          }
          auditSummary = `Kicked player "${charName}" (${reason})`
          await flushAuditAndSendJson(
            req,
            res,
            {
              required: true,
              actor,
              role,
              method,
              path: pathname,
              params: auditParams,
              ok: true,
              statusCode: 200,
              summary: auditSummary,
            },
            { ok: true, charName, kicked: true, reason },
          )
          return
        }
      }

      // ── Saves ────────────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/saves') {
        const query = (url.searchParams.get('q') ?? '').trim().toLowerCase()
        const offset = parseOptionalIntQuery(url.searchParams.get('offset'), 'offset', 0, 1_000_000, 0)
        const limit = parseOptionalIntQuery(url.searchParams.get('limit'), 'limit', 1, 500, 100)
        const [allMetas, allLocks] = await Promise.all([
          realm.storage.characters.listAll(),
          realm.storage.locks.listLocks(),
        ])
        const lockMap = new Map<string, CharacterLockInfo>()
        for (const l of allLocks) {
          lockMap.set(canonicalRealmKey(l.charName), l)
        }
        const filtered =
          query.length === 0
            ? allMetas
            : allMetas.filter(
                (m) =>
                  m.charName.toLowerCase().includes(query) ||
                  m.accountName.toLowerCase().includes(query),
              )
        const page = filtered.slice(offset, offset + limit).map((m) => {
          const lock = lockMap.get(canonicalRealmKey(m.charName)) ?? null
          return {
            charName: m.charName,
            accountName: m.accountName,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
            summary: m.summary,
            locked: lock !== null,
            lock: sanitizeLockInfo(lock),
          }
        })
        sendJson(req, res, 200, { ok: true, saves: page, total: filtered.length, offset, limit })
        return
      }

      if (pathname.startsWith('/admin/api/saves/')) {
        const parts = pathname.slice('/admin/api/saves/'.length).split('/')
        if (parts.length === 1 && method === 'GET') {
          const charName = decodePathParam(parts[0]!, 'charName')
          const meta = await realm.storage.characters.getMeta(charName)
          if (meta === null) {
            throw new AdminHttpError(404, 'CHARACTER_NOT_FOUND', `Character "${charName}" not found`)
          }
          const [record, lock, backups] = await Promise.all([
            realm.storage.characters.get(meta.charName).catch(() => null),
            realm.storage.locks.getCharLock(meta.charName),
            realm.storage.characters.listBackups(meta.charName),
          ])
          const d2sBytes = record?.d2sBytes ?? null
          const validChecksum = d2sBytes !== null && verifyD2sChecksum(d2sBytes)
          const decodedRes =
            d2sBytes !== null && validChecksum ? tryReadD2sSave113c(d2sBytes, tables) : null
          const validStructure = decodedRes !== null && decodedRes.ok
          sendJson(req, res, 200, {
            ok: true,
            character: {
              ...meta.summary,
              charName: meta.charName,
              accountName: meta.accountName,
              createdAt: meta.createdAt,
              updatedAt: meta.updatedAt,
              summary: meta.summary,
            },
            meta,
            locked: lock !== null,
            lock: sanitizeLockInfo(lock),
            sizeBytes: d2sBytes !== null ? d2sBytes.byteLength : 0,
            backupCount: backups.length,
            validChecksum,
            validStructure,
            ...(decodedRes !== null && decodedRes.ok
              ? { decodedStats: extractDecodedStats(decodedRes.save) }
              : {}),
          })
          return
        }

        if (parts.length === 2) {
          const charName = decodePathParam(parts[0]!, 'charName')
          const action = parts[1]!

          if (method === 'GET' && action === 'export') {
            const exported = await realm.services.characters.exportD2s(charName)
            const filename = formatSafeDownloadFilename(exported.meta.charName)
            sendBinary(req, res, 200, exported.d2sBytes, 'application/octet-stream', {
              'Content-Disposition': `attachment; filename="${filename}"`,
            })
            return
          }

          if (method === 'GET' && action === 'backups') {
            const meta = await realm.storage.characters.getMeta(charName)
            if (meta === null) {
              throw new AdminHttpError(404, 'CHARACTER_NOT_FOUND', `Character "${charName}" not found`)
            }
            const backups = await realm.services.characters.listBackups(meta.charName)
            sendJson(req, res, 200, { ok: true, charName: meta.charName, backups })
            return
          }

          if (method === 'POST' && action === 'import') {
            auditParams.charName = charName
            auditParams.maxSaveImportBytes = deps.maxSaveImportBytes
            const contentType = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
            const rawBody = await readRawBody(req, deps.maxSaveImportBytes)

            let d2sBytes: Uint8Array
            let kickFirst = false
            let reason = 'Admin save import'
            if (contentType === 'application/octet-stream') {
              auditParams.format = 'octet-stream'
              d2sBytes = new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength).slice()
              kickFirst = parseOptionalBoolQuery(url.searchParams.get('kickFirst'), 'kickFirst')
              reason = parseOptionalReason(url.searchParams.get('reason')) ?? reason
            } else if (contentType === '' || contentType === 'application/json') {
              auditParams.format = 'json'
              const body = parseJsonObjectBuffer(rawBody)
              if (typeof body.d2sBase64 !== 'string') {
                throw new AdminHttpError(400, 'BAD_REQUEST', 'd2sBase64 string is required')
              }
              if (body.kickFirst !== undefined && typeof body.kickFirst !== 'boolean') {
                throw new AdminHttpError(400, 'BAD_REQUEST', 'kickFirst must be a boolean')
              }
              kickFirst = body.kickFirst === true
              reason = parseOptionalReason(body.reason) ?? reason
              d2sBytes = decodeCanonicalBase64(body.d2sBase64)
            } else {
              throw new AdminHttpError(
                400,
                'BAD_REQUEST',
                'Unsupported Content-Type; expected application/json or application/octet-stream',
              )
            }

            const digest = sha256Hex(d2sBytes)
            auditParams.kickFirst = kickFirst
            auditParams.byteLength = d2sBytes.byteLength
            auditParams.sha256 = digest
            auditParams.reason = reason

            // Validate character existence AND full .d2s integrity BEFORE kicking any player!
            const meta = await realm.storage.characters.getMeta(charName)
            if (meta === null) {
              throw new AdminHttpError(404, 'CHARACTER_NOT_FOUND', `Character "${charName}" not found`)
            }
            const decoded = validateD2sStrict(d2sBytes, tables)
            assertD2sMatchesTargetName(decoded.name, meta.charName)

            // Acquire exclusive admin_maintenance hold (TOCTOU-free if kickFirst === true).
            const hold = await acquireMaintenanceHold(
              realm,
              meta.charName,
              meta.accountName,
              kickFirst,
              reason,
            )
            auditParams.kicked = hold.kicked
            let imported: Awaited<ReturnType<RealmServerHandle['services']['characters']['importD2s']>>
            try {
              imported = await realm.services.characters.importD2s(meta.charName, d2sBytes, {
                adminLockToken: hold.adminHoldToken,
                reason: 'admin_import',
              })
              await refreshLadderAfterSaveChange(
                realm,
                meta.charName,
                decoded,
                imported.meta.playerInfoFileTime,
              )
            } finally {
              await releaseMaintenanceHoldSafe(realm, meta.charName, hold.adminHoldToken)
            }

            auditParams.backupVersionId = imported.backupVersionId
            auditSummary = `Imported .d2s for "${meta.charName}" (${d2sBytes.byteLength} bytes, kicked=${String(hold.kicked)})`
            await flushAuditAndSendJson(
              req,
              res,
              {
                required: true,
                actor,
                role,
                method,
                path: pathname,
                params: auditParams,
                ok: true,
                statusCode: 200,
                summary: auditSummary,
              },
              {
                ok: true,
                charName: meta.charName,
                kicked: hold.kicked,
                sizeBytes: d2sBytes.byteLength,
                sha256: digest,
                backupVersionId: imported.backupVersionId,
                character: imported.summaryJson,
              },
            )
            return
          }

          if (method === 'POST' && action === 'rollback') {
            auditParams.charName = charName
            const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
            const rawVersion =
              typeof body.versionId === 'string'
                ? body.versionId
                : typeof body.backupId === 'string'
                  ? body.backupId
                  : ''
            const versionId = rawVersion.trim()
            if (
              versionId.length === 0 ||
              versionId.includes('/') ||
              versionId.includes('\\') ||
              versionId.includes('..') ||
              CTRL_CHAR_RE.test(versionId)
            ) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'Valid versionId (or backupId) is required')
            }
            if (body.kickFirst !== undefined && typeof body.kickFirst !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'kickFirst must be a boolean')
            }
            const kickFirst = body.kickFirst === true
            const reason = parseOptionalReason(body.reason) ?? 'Admin save rollback'
            auditParams.versionId = versionId
            auditParams.kickFirst = kickFirst
            auditParams.reason = reason

            // Validate character existence, backup presence, and .d2s integrity BEFORE kicking!
            const meta = await realm.storage.characters.getMeta(charName)
            if (meta === null) {
              throw new AdminHttpError(404, 'CHARACTER_NOT_FOUND', `Character "${charName}" not found`)
            }
            const backupBytes = await realm.storage.characters.readBackup(meta.charName, versionId)
            const decoded = validateD2sStrict(backupBytes, tables)
            assertD2sMatchesTargetName(decoded.name, meta.charName)
            const digest = sha256Hex(backupBytes)
            auditParams.byteLength = backupBytes.byteLength
            auditParams.sha256 = digest

            const hold = await acquireMaintenanceHold(
              realm,
              meta.charName,
              meta.accountName,
              kickFirst,
              reason,
            )
            auditParams.kicked = hold.kicked
            let restored: Awaited<ReturnType<RealmServerHandle['services']['characters']['importD2s']>>
            try {
              // Write the pre-read, pre-validated backup bytes directly so a full backup ring
              // pruned by the kicked player's save-on-leave cannot cause 404 post-kick.
              restored = await realm.services.characters.importD2s(meta.charName, backupBytes, {
                adminLockToken: hold.adminHoldToken,
                reason: 'pre_rollback',
              })
              await refreshLadderAfterSaveChange(
                realm,
                meta.charName,
                decoded,
                restored.meta.playerInfoFileTime,
              )
            } finally {
              await releaseMaintenanceHoldSafe(realm, meta.charName, hold.adminHoldToken)
            }

            auditParams.backupVersionId = restored.backupVersionId
            auditSummary = `Rolled back "${meta.charName}" to "${versionId}" (kicked=${String(hold.kicked)})`
            await flushAuditAndSendJson(
              req,
              res,
              {
                required: true,
                actor,
                role,
                method,
                path: pathname,
                params: auditParams,
                ok: true,
                statusCode: 200,
                summary: auditSummary,
              },
              {
                ok: true,
                charName: meta.charName,
                restoredVersionId: versionId,
                backupVersionId: restored.backupVersionId,
                kicked: hold.kicked,
                sizeBytes: backupBytes.byteLength,
                sha256: digest,
                character: restored.summaryJson,
              },
            )
            return
          }
        }
      }

      // ── Broadcasts ───────────────────────────────────────────────────────
      if (method === 'POST' && pathname === '/admin/api/broadcast') {
        const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
        const scope = body.scope
        if (scope !== 'global' && scope !== 'room' && scope !== 'channel') {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            'scope must be one of "global", "room", or "channel"',
          )
        }
        auditParams.scope = scope

        if (typeof body.message !== 'string') {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'message must be a string')
        }
        const message = body.message
        if (message.trim().length === 0) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'message must not be empty')
        }
        if (CTRL_CHAR_RE.test(message)) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'message must not contain control characters')
        }
        if (message.length > 255 || Buffer.byteLength(message, 'utf8') > 255) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'message must be at most 255 UTF-8 bytes')
        }
        auditParams.message = message

        const color = body.color === undefined ? 4 : body.color
        if (typeof color !== 'number' || !Number.isInteger(color) || color < 0 || color > 15) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'color must be an integer in [0, 15]')
        }
        const chatType = body.chatType === undefined ? 4 : body.chatType
        if (
          typeof chatType !== 'number' ||
          !Number.isInteger(chatType) ||
          chatType < 0 ||
          chatType > 255
        ) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'chatType must be an integer in [0, 255]')
        }
        const senderName = body.senderName === undefined ? 'Server' : body.senderName
        if (
          typeof senderName !== 'string' ||
          senderName.trim().length === 0 ||
          !PRINTABLE_ASCII_RE.test(senderName)
        ) {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            'senderName must be 1..15 non-blank printable ASCII characters without control bytes',
          )
        }
        auditParams.color = color
        auditParams.chatType = chatType
        auditParams.senderName = senderName

        let gameId: number | undefined
        let channel: string | undefined
        if (scope === 'room') {
          if (
            typeof body.gameId !== 'number' ||
            !Number.isSafeInteger(body.gameId) ||
            body.gameId < 1 ||
            body.gameId > 0x7fffffff
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'gameId must be a finite positive integer when scope is "room"',
            )
          }
          gameId = body.gameId
          auditParams.gameId = gameId
          if (realm.services.games.getGameById(gameId) === null) {
            throw new AdminHttpError(404, 'GAME_NOT_FOUND', `Room ${gameId} not found`)
          }
        } else if (scope === 'channel') {
          if (body.channel !== undefined) {
            if (
              typeof body.channel !== 'string' ||
              body.channel.trim().length === 0 ||
              body.channel.trim().length > 64 ||
              CTRL_CHAR_RE.test(body.channel)
            ) {
              throw new AdminHttpError(
                400,
                'BAD_REQUEST',
                'channel must be a non-empty string (<= 64 chars) without control characters',
              )
            }
            channel = body.channel.trim()
          } else {
            channel = realm.config.defaultChatChannel
          }
          auditParams.channel = channel
        }

        const result = await realm.broadcast({
          scope,
          ...(gameId !== undefined ? { gameId } : {}),
          ...(channel !== undefined ? { channel } : {}),
          message,
          color,
          chatType,
          senderName,
        })
        auditParams.deliveredInGame = result.inGameRecipients
        auditParams.deliveredChat = result.chatRecipients
        auditSummary = `Broadcast (${scope}) delivered inGame=${result.inGameRecipients}, chat=${result.chatRecipients}`

        await flushAuditAndSendJson(
          req,
          res,
          {
            required: true,
            actor,
            role,
            method,
            path: pathname,
            params: auditParams,
            ok: true,
            statusCode: 200,
            summary: auditSummary,
          },
          {
            ok: true,
            scope: result.scope,
            ...(gameId !== undefined ? { gameId } : {}),
            ...(channel !== undefined ? { channel } : {}),
            deliveredInGame: result.inGameRecipients,
            deliveredChat: result.chatRecipients,
            inGameRecipients: result.inGameRecipients,
            chatRecipients: result.chatRecipients,
            color,
            chatType,
            senderName,
          },
        )
        return
      }

      // ── Accounts ─────────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/accounts') {
        const query = (url.searchParams.get('q') ?? '').trim().toLowerCase()
        const offset = parseOptionalIntQuery(url.searchParams.get('offset'), 'offset', 0, 1_000_000, 0)
        const limit = parseOptionalIntQuery(url.searchParams.get('limit'), 'limit', 1, 500, 50)
        const all = await realm.services.accounts.listAccounts(0, 1_000_000)
        const filtered =
          query.length === 0
            ? all
            : all.filter((a) => a.username.toLowerCase().includes(query))
        const page = filtered.slice(offset, offset + limit).map((a) => sanitizePublicAccount(a))
        sendJson(req, res, 200, {
          ok: true,
          accounts: page,
          total: filtered.length,
          offset,
          limit,
        })
        return
      }

      if (pathname.startsWith('/admin/api/accounts/')) {
        const parts = pathname.slice('/admin/api/accounts/'.length).split('/')
        if (parts.length === 1 && method === 'GET') {
          const username = decodePathParam(parts[0]!, 'username')
          const rawAccount = await realm.services.accounts.getAccount(username)
          if (rawAccount === null) {
            throw new AdminHttpError(404, 'ACCOUNT_NOT_FOUND', `Account "${username}" not found`)
          }
          const account = sanitizePublicAccount(rawAccount)
          const acctKey = canonicalRealmKey(account.username)
          const charViews = await realm.services.characters.listCharacters(account.username)
          const charLocks = await Promise.all(
            charViews.map((v) => realm.storage.locks.getCharLock(v.meta.charName)),
          )
          const characters = charViews.map((v, idx) => {
            const lock = charLocks[idx] ?? null
            return {
              ...v.summaryJson,
              charName: v.meta.charName,
              accountName: v.meta.accountName,
              createdAt: v.meta.createdAt,
              updatedAt: v.meta.updatedAt,
              summary: v.summaryJson,
              locked: lock !== null,
              lock: sanitizeLockInfo(lock),
            }
          })
          const onlineCharacters = realm
            .listOnlinePlayers()
            .filter((p) => canonicalRealmKey(p.accountName) === acctKey)
            .map((p) => formatOnlinePlayer(p))

          const activeSessions = await realm.services.sessions.listSessionsForAccount(
            account.username,
          )
          const pendingJoinTokens = realm.services.sessions
            .listPendingJoinTokens()
            .filter((t) => canonicalRealmKey(t.accountName) === acctKey)
            .map((t) => ({
              gameId: t.gameId,
              gameName: t.gameName,
              charName: t.charName,
              createdAt: t.createdAt,
              expiresAt: t.expiresAt,
            }))
          const chatChannel = realm.services.chat.getUserChannel(account.username)

          sendJson(req, res, 200, {
            ok: true,
            account,
            characters,
            onlineCharacters,
            activeSessions,
            activeSessionCount: activeSessions.length,
            pendingJoinTokens,
            chatConnected: chatChannel !== null,
            ...(chatChannel !== null ? { chatChannel } : {}),
          })
          return
        }

        if (parts.length === 2 && method === 'POST') {
          const username = decodePathParam(parts[0]!, 'username')
          const action = parts[1]!
          auditParams.username = username

          if (action === 'ban') {
            const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
            const reason = parseOptionalReason(body.reason)
            if (reason !== undefined) auditParams.reason = reason
            const result = await realm.banAccountAndDisconnect(username, reason)
            const account = sanitizePublicAccount(result.account)
            auditParams.username = account.username
            auditParams.closedChatSockets = result.closedChatSockets
            auditParams.kickedCharacters = result.kickedCharacters
            auditSummary = `Banned account "${account.username}" (kicked=${result.kickedCharacters}, chatClosed=${result.closedChatSockets})`
            await flushAuditAndSendJson(
              req,
              res,
              {
                required: true,
                actor,
                role,
                method,
                path: pathname,
                params: auditParams,
                ok: true,
                statusCode: 200,
                summary: auditSummary,
              },
              {
                ok: true,
                account,
                closedChatSockets: result.closedChatSockets,
                kickedCharacters: result.kickedCharacters,
              },
            )
            return
          }

          if (action === 'unban') {
            await readJsonObjectBody(req, deps.maxJsonBodyBytes)
            const account = sanitizePublicAccount(await realm.services.accounts.unbanAccount(username))
            auditParams.username = account.username
            auditSummary = `Unbanned account "${account.username}"`
            await flushAuditAndSendJson(
              req,
              res,
              {
                required: true,
                actor,
                role,
                method,
                path: pathname,
                params: auditParams,
                ok: true,
                statusCode: 200,
                summary: auditSummary,
              },
              { ok: true, account },
            )
            return
          }

          if (action === 'reset-password') {
            const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
            // NEVER copy `body.newPassword` into auditParams or error messages!
            if (typeof body.newPassword !== 'string') {
              throw new AdminHttpError(400, 'INVALID_PASSWORD', 'newPassword string is required')
            }
            const account = sanitizePublicAccount(
              await realm.services.accounts.resetPassword(username, body.newPassword),
            )
            const closedChatSockets = realm.chatWs.disconnectAccount(
              account.username,
              'Password reset by administrator',
              4001,
              'UNAUTHENTICATED',
            )
            const cancelledPendingJoins = await realm.gameManager.cancelPendingTicketsForAccount(
              account.username,
            )
            auditParams.username = account.username
            auditParams.closedChatSockets = closedChatSockets
            auditParams.cancelledPendingJoins = cancelledPendingJoins
            auditParams.caseInsensitiveLegacyCleared = true
            auditSummary = `Reset password for account "${account.username}" (chatClosed=${closedChatSockets}, pendingCancelled=${cancelledPendingJoins})`
            await flushAuditAndSendJson(
              req,
              res,
              {
                required: true,
                actor,
                role,
                method,
                path: pathname,
                params: auditParams,
                ok: true,
                statusCode: 200,
                summary: auditSummary,
              },
              { ok: true, account, closedChatSockets, cancelledPendingJoins },
            )
            return
          }
        }
      }

      // ── Battle.net World Events (SoJ Counter & DClone Trigger) ───────────
      if (method === 'GET' && pathname === '/admin/api/world-events') {
        const snap = realm.getWorldEventsStatus()
        sendJson(req, res, 200, {
          ok: true,
          enabled: snap.enabled,
          scope: snap.scope,
          config: snap.config,
          buckets: snap.buckets,
        })
        return
      }

      if (method === 'POST' && pathname === '/admin/api/world-events/soj') {
        const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)

        if (realm.isShuttingDown) {
          throw new AdminHttpError(503, 'SERVER_DOWN', 'Realm server is shutting down')
        }
        if (!realm.config.enableBattleNetEvents) {
          throw new AdminHttpError(
            409,
            'WORLD_EVENTS_DISABLED',
            'Battle.net world events are disabled (enableBattleNetEvents=false)',
          )
        }

        const scope = realm.config.worldEvents.scope
        let bucket: RealmWorldEventBucketKey
        if (body.bucket === undefined) {
          if (scope === 'global') {
            bucket = 'global'
          } else {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `bucket is required when worldEvents.scope is "${scope}"`,
            )
          }
        } else if (isValidBucketForScope(scope, body.bucket)) {
          bucket = body.bucket
        } else {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            `Invalid bucket "${formatUntrustedForError(body.bucket)}" for scope "${scope}"`,
          )
        }
        auditParams.bucket = bucket

        const hasDelta = body.delta !== undefined
        const hasSojCount = body.sojCount !== undefined
        const hasNextThreshold = body.nextThreshold !== undefined
        if (!hasDelta && !hasSojCount && !hasNextThreshold) {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            'At least one of delta, sojCount, or nextThreshold must be provided',
          )
        }
        if (hasDelta && hasSojCount) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'delta and sojCount are mutually exclusive')
        }

        let delta: number | undefined
        if (hasDelta) {
          if (
            typeof body.delta !== 'number' ||
            !Number.isSafeInteger(body.delta) ||
            body.delta < 1 ||
            body.delta > MAX_ADMIN_SOJ_DELTA
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `delta must be an integer in [1, ${MAX_ADMIN_SOJ_DELTA}]`,
            )
          }
          delta = body.delta
          auditParams.delta = delta
        }

        let sojCount: number | undefined
        if (hasSojCount) {
          if (
            typeof body.sojCount !== 'number' ||
            !Number.isSafeInteger(body.sojCount) ||
            body.sojCount < 0 ||
            body.sojCount > MAX_WORLD_EVENT_SOJ_COUNT
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `sojCount must be an integer in [0, ${MAX_WORLD_EVENT_SOJ_COUNT}]`,
            )
          }
          sojCount = body.sojCount
          auditParams.sojCount = sojCount
        }

        let nextThreshold: number | undefined
        if (hasNextThreshold) {
          if (
            typeof body.nextThreshold !== 'number' ||
            !Number.isSafeInteger(body.nextThreshold) ||
            body.nextThreshold < 1 ||
            body.nextThreshold > MAX_WORLD_EVENT_NEXT_THRESHOLD
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `nextThreshold must be an integer in [1, ${MAX_WORLD_EVENT_NEXT_THRESHOLD}]`,
            )
          }
          nextThreshold = body.nextThreshold
          auditParams.nextThreshold = nextThreshold
        }

        if (body.broadcast !== undefined && typeof body.broadcast !== 'boolean') {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'broadcast must be a boolean')
        }
        if (body.triggerIfReached !== undefined && typeof body.triggerIfReached !== 'boolean') {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'triggerIfReached must be a boolean')
        }
        const broadcast = body.broadcast as boolean | undefined
        const triggerIfReached = body.triggerIfReached as boolean | undefined
        const reason = parseOptionalReason(body.reason)
        if (reason !== undefined) {
          auditParams.reason = reason
        }

        const result = await realm.adjustWorldEventSoj({
          bucket,
          ...(delta !== undefined ? { delta } : {}),
          ...(sojCount !== undefined ? { sojCount } : {}),
          ...(nextThreshold !== undefined ? { nextThreshold } : {}),
          ...(broadcast !== undefined ? { broadcast } : {}),
          ...(triggerIfReached !== undefined ? { triggerIfReached } : {}),
          ...(reason !== undefined ? { reason } : {}),
        })

        auditParams.bucket = result.bucket
        auditParams.previousSojCount = result.previousSojCount
        auditParams.sojCount = result.sojCount
        auditParams.nextThreshold = result.nextThreshold
        auditParams.walkCount = result.walkCount
        auditParams.triggeredWalk = result.triggeredWalk
        auditParams.notifiedRooms = result.notifiedRooms
        auditParams.notifiedClients = result.notifiedClients
        auditParams.triggeredRooms = result.triggeredRooms
        auditParams.alreadyWalkedRooms = result.alreadyWalkedRooms
        auditParams.deliveredWalkClients = result.deliveredWalkClients
        auditSummary = `Adjusted world event SoJ bucket "${result.bucket}" (${result.previousSojCount} -> ${result.sojCount}, nextThreshold=${result.nextThreshold}, triggeredWalk=${String(result.triggeredWalk)}, notifiedRooms=${result.notifiedRooms}, triggeredRooms=${result.triggeredRooms}${reason !== undefined ? `, reason=${reason}` : ''})`

        await flushAuditAndSendJson(
          req,
          res,
          {
            required: true,
            actor,
            role,
            method,
            path: pathname,
            params: auditParams,
            ok: true,
            statusCode: 200,
            summary: auditSummary,
          },
          {
            ok: true,
            ...result,
          },
        )
        return
      }

      if (method === 'POST' && pathname === '/admin/api/world-events/trigger-dclone') {
        const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)

        if (realm.isShuttingDown) {
          throw new AdminHttpError(503, 'SERVER_DOWN', 'Realm server is shutting down')
        }
        if (!realm.config.enableBattleNetEvents) {
          throw new AdminHttpError(
            409,
            'WORLD_EVENTS_DISABLED',
            'Battle.net world events are disabled (enableBattleNetEvents=false)',
          )
        }

        const scope = realm.config.worldEvents.scope
        const hasGameId = body.gameId !== undefined
        const hasBucket = body.bucket !== undefined
        if (hasGameId && hasBucket) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'gameId and bucket are mutually exclusive')
        }

        let gameId: number | undefined
        let bucket: RealmWorldEventBucketKey | 'all' | undefined
        if (hasGameId) {
          if (
            typeof body.gameId !== 'number' ||
            !Number.isSafeInteger(body.gameId) ||
            body.gameId < 1 ||
            body.gameId > 0x7fffffff
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'gameId must be a positive integer in [1, 2147483647]',
            )
          }
          gameId = body.gameId
          auditParams.gameId = gameId
        } else if (hasBucket) {
          if (body.bucket === 'all') {
            bucket = 'all'
          } else if (isValidBucketForScope(scope, body.bucket)) {
            bucket = body.bucket
          } else {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `Invalid bucket "${formatUntrustedForError(body.bucket)}" for scope "${scope}"`,
            )
          }
          auditParams.bucket = bucket
        } else if (scope === 'global') {
          bucket = 'global'
          auditParams.bucket = bucket
        } else {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            `Specify either gameId or bucket when worldEvents.scope is "${scope}"`,
          )
        }

        if (body.force !== undefined && typeof body.force !== 'boolean') {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'force must be a boolean')
        }
        if (body.resetThreshold !== undefined && typeof body.resetThreshold !== 'boolean') {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'resetThreshold must be a boolean')
        }
        const force = body.force === true
        const resetThreshold = body.resetThreshold === true
        const reason = parseOptionalReason(body.reason)
        auditParams.force = force
        auditParams.resetThreshold = resetThreshold
        if (reason !== undefined) {
          auditParams.reason = reason
        }

        const result = await realm.triggerWorldEventDclone({
          ...(gameId !== undefined ? { gameId } : {}),
          ...(bucket !== undefined ? { bucket } : {}),
          force,
          resetThreshold,
          ...(reason !== undefined ? { reason } : {}),
        })

        auditParams.target = result.target
        auditParams.triggeredRooms = result.triggeredRooms
        auditParams.alreadyWalkedRooms = result.alreadyWalkedRooms
        auditParams.deliveredWalkClients = result.deliveredWalkClients
        if (result.target === 'room') {
          auditParams.roomName = result.roomName
          auditParams.sandbox = result.sandbox
          auditParams.bucket = result.bucket
          auditParams.armed = result.armed
          auditSummary = `Triggered DClone in room #${result.gameId} ("${result.roomName}", armed=${String(result.armed)}, sandbox=${String(result.sandbox)}, clients=${result.deliveredWalkClients}${reason !== undefined ? `, reason=${reason}` : ''})`
        } else {
          auditParams.buckets = result.buckets
          auditSummary = `Triggered DClone for ${result.target === 'all' ? 'all buckets' : `bucket "${result.buckets[0] ?? ''}"`} (triggeredRooms=${result.triggeredRooms}, alreadyWalked=${result.alreadyWalkedRooms}, clients=${result.deliveredWalkClients}${reason !== undefined ? `, reason=${reason}` : ''})`
        }

        await flushAuditAndSendJson(
          req,
          res,
          {
            required: true,
            actor,
            role,
            method,
            path: pathname,
            params: auditParams,
            ok: true,
            statusCode: 200,
            summary: auditSummary,
          },
          {
            ok: true,
            ...result,
          },
        )
        return
      }

      // ── Lobby MOTD ───────────────────────────────────────────────────────
      if (pathname === '/admin/api/motd') {
        if (method === 'GET') {
          const motd = realm.getMotd()
          sendJson(req, res, 200, { ok: true, motd })
          return
        }
        if (method === 'PUT') {
          const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
          if (realm.isShuttingDown) {
            throw new AdminHttpError(503, 'SERVER_DOWN', 'Realm server is shutting down')
          }
          if (typeof body.text !== 'string') {
            throw new AdminHttpError(400, 'BAD_REQUEST', 'text string is required')
          }
          if (body.text.length > DEFAULT_MAX_MOTD_LENGTH) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `MOTD text must be at most ${DEFAULT_MAX_MOTD_LENGTH} characters`,
            )
          }
          if (MOTD_DISALLOWED_CTRL_RE.test(body.text)) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'MOTD text must not contain control characters',
            )
          }
          const rawLines = body.text.replace(/\r\n?/g, '\n').split('\n')
          if (rawLines.length > MAX_MOTD_LINES) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              `MOTD text must have at most ${MAX_MOTD_LINES} lines`,
            )
          }
          for (let i = 0; i < rawLines.length; i++) {
            if (rawLines[i]!.length > MAX_MOTD_LINE_LEN) {
              throw new AdminHttpError(
                400,
                'BAD_REQUEST',
                `MOTD line ${i + 1} exceeds maximum length of ${MAX_MOTD_LINE_LEN} characters`,
              )
            }
          }
          if (body.broadcast !== undefined && typeof body.broadcast !== 'boolean') {
            throw new AdminHttpError(400, 'BAD_REQUEST', 'broadcast must be a boolean')
          }
          const broadcast = body.broadcast === true
          const result = await realm.setMotd(body.text, {
            updatedBy: actor,
            broadcast,
          })
          auditParams.lineCount = result.motd.lines.length
          auditParams.textLength = result.motd.text.length
          auditParams.cleared = result.motd.text.length === 0
          auditParams.broadcast = broadcast
          auditParams.broadcastSent = result.broadcast.sent
          auditParams.chatRecipients = result.broadcast.chatRecipients
          auditSummary =
            result.motd.text.length === 0
              ? 'Cleared realm MOTD'
              : `Updated realm MOTD (${result.motd.lines.length} line(s), broadcastSent=${String(result.broadcast.sent)}, chatRecipients=${result.broadcast.chatRecipients})`
          await flushAuditAndSendJson(
            req,
            res,
            {
              required: true,
              actor,
              role,
              method,
              path: pathname,
              params: auditParams,
              ok: true,
              statusCode: 200,
              summary: auditSummary,
            },
            {
              ok: true,
              motd: result.motd,
              broadcast: result.broadcast,
            },
          )
          return
        }
      }

      // ── Drain Mode ───────────────────────────────────────────────────────
      if (method === 'POST' && pathname === '/admin/api/drain') {
        const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
        if (typeof body.enabled !== 'boolean') {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'enabled boolean is required')
        }
        const enabled = body.enabled
        auditParams.enabled = enabled

        if (body.timeoutSec !== undefined && body.deadlineMs !== undefined) {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            'Specify at most one of timeoutSec or deadlineMs',
          )
        }
        if (!enabled && (body.timeoutSec !== undefined || body.deadlineMs !== undefined)) {
          throw new AdminHttpError(
            400,
            'BAD_REQUEST',
            'timeoutSec and deadlineMs are only valid when enabled is true',
          )
        }

        const reason = parseOptionalReason(body.reason)
        if (enabled && reason !== undefined) {
          auditParams.reason = reason
        }

        const nowMs = Date.now()
        let timeoutSec: number | undefined
        let deadlineMs: number | undefined
        if (body.timeoutSec !== undefined) {
          if (
            typeof body.timeoutSec !== 'number' ||
            !Number.isFinite(body.timeoutSec) ||
            body.timeoutSec <= 0 ||
            body.timeoutSec > 86_400
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'timeoutSec must be a finite number in (0, 86400]',
            )
          }
          timeoutSec = body.timeoutSec
          auditParams.timeoutSec = timeoutSec
        }
        if (body.deadlineMs !== undefined) {
          if (
            typeof body.deadlineMs !== 'number' ||
            !Number.isSafeInteger(body.deadlineMs) ||
            body.deadlineMs <= nowMs ||
            body.deadlineMs > nowMs + 86_400_000
          ) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'deadlineMs must be a future safe integer epoch ms within 24 hours',
            )
          }
          deadlineMs = body.deadlineMs
          auditParams.deadlineMs = deadlineMs
        }

        if (
          body.broadcast !== undefined &&
          typeof body.broadcast !== 'boolean' &&
          typeof body.broadcast !== 'string'
        ) {
          throw new AdminHttpError(400, 'BAD_REQUEST', 'broadcast must be a boolean or string')
        }
        if (typeof body.broadcast === 'string') {
          if (body.broadcast.trim().length === 0) {
            throw new AdminHttpError(400, 'BAD_REQUEST', 'broadcast message must not be empty')
          }
          if (CTRL_CHAR_RE.test(body.broadcast)) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'broadcast message must not contain control characters',
            )
          }
          if (Buffer.byteLength(body.broadcast, 'utf8') > 255) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'broadcast message must be at most 255 UTF-8 bytes',
            )
          }
          auditParams.broadcast = sanitizeAuditText(body.broadcast, 255)
        }

        if (realm.isShuttingDown) {
          throw new AdminHttpError(503, 'SERVER_DOWN', 'Realm server is shutting down')
        }

        const result = await realm.setDrainMode({
          enabled,
          ...(reason !== undefined ? { reason } : {}),
          ...(timeoutSec !== undefined ? { timeoutSec } : {}),
          ...(deadlineMs !== undefined ? { deadlineMs } : {}),
          ...(body.broadcast !== undefined ? { broadcast: body.broadcast } : {}),
        })

        auditParams.changed = result.changed
        auditParams.reason = result.drain.reason
        auditParams.deadlineMs = result.drain.deadlineMs
        auditParams.activeGames = result.activeGames
        auditParams.onlinePlayers = result.onlinePlayers
        auditParams.broadcastSent = result.broadcast.sent
        auditParams.deliveredInGame = result.broadcast.inGameRecipients
        auditParams.deliveredChat = result.broadcast.chatRecipients
        auditSummary = enabled
          ? `Enabled drain mode (deadlineMs=${String(result.drain.deadlineMs)}, activeGames=${result.activeGames}${result.drain.reason ? `, reason=${result.drain.reason}` : ''})`
          : `Disabled drain mode (${result.changed ? 'cancelled' : 'already disabled'})`

        await flushAuditAndSendJson(
          req,
          res,
          {
            required: true,
            actor,
            role,
            method,
            path: pathname,
            params: auditParams,
            ok: true,
            statusCode: 200,
            summary: auditSummary,
          },
          {
            ok: true,
            ...result,
          },
        )
        return
      }

      // ── Cluster Nodes (SPEC_2212 §5.2) ───────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/nodes') {
        const nodes = realm.listClusterNodes()
        sendJson(req, res, 200, {
          ok: true,
          role: realm.config.role,
          storageBackend: realm.config.storage,
          storage: realm.config.storage,
          nodes,
        })
        return
      }

      if (pathname.startsWith('/admin/api/nodes/')) {
        const parts = pathname.slice('/admin/api/nodes/'.length).split('/')
        if (parts.length === 2 && parts[1] === 'drain' && method === 'POST') {
          const nodeId = decodePathParam(parts[0]!, 'nodeId')
          auditParams.nodeId = nodeId
          if (!CLUSTER_NODE_ID_RE.test(nodeId)) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'Invalid nodeId (must match /^[a-z0-9][a-z0-9_-]{0,31}$/)',
            )
          }
          const body = await readJsonObjectBody(req, deps.maxJsonBodyBytes)
          const hasEnabled = body.enabled !== undefined
          const hasDraining = body.draining !== undefined
          if (hasEnabled && typeof body.enabled !== 'boolean') {
            throw new AdminHttpError(400, 'BAD_REQUEST', 'enabled must be a boolean')
          }
          if (hasDraining && typeof body.draining !== 'boolean') {
            throw new AdminHttpError(400, 'BAD_REQUEST', 'draining must be a boolean')
          }
          if (!hasEnabled && !hasDraining) {
            throw new AdminHttpError(400, 'BAD_REQUEST', 'enabled boolean is required')
          }
          if (hasEnabled && hasDraining && body.enabled !== body.draining) {
            throw new AdminHttpError(
              400,
              'BAD_REQUEST',
              'enabled and draining must match when both are provided',
            )
          }
          const enabled = (hasEnabled ? body.enabled : body.draining) as boolean
          auditParams.enabled = enabled
          const reason = parseOptionalReason(body.reason)
          if (enabled && reason !== undefined) {
            auditParams.reason = reason
          }
          if (realm.isShuttingDown) {
            throw new AdminHttpError(503, 'SERVER_DOWN', 'Realm server is shutting down')
          }
          const node = await realm.setClusterNodeDraining(
            nodeId,
            enabled,
            enabled ? (reason ?? null) : null,
          )
          if (node === null) {
            throw new AdminHttpError(404, 'NOT_FOUND', `Cluster node "${nodeId}" not found`)
          }
          auditParams.region = node.region
          auditParams.state = node.state
          auditParams.draining = node.draining
          auditSummary = enabled
            ? `Enabled drain on cluster node "${node.nodeId}" (region=${node.region}${reason !== undefined ? `, reason=${reason}` : ''})`
            : `Disabled drain on cluster node "${node.nodeId}" (region=${node.region})`
          await flushAuditAndSendJson(
            req,
            res,
            {
              required: true,
              actor,
              role,
              method,
              path: pathname,
              params: auditParams,
              ok: true,
              statusCode: 200,
              summary: auditSummary,
            },
            { ok: true, node },
          )
          return
        }
      }

      // ── Server Status & Audit ────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/status') {
        const snap = await realm.refreshStatus()
        const httpConns = Math.max(
          0,
          snap.connections.total - snap.connections.chatWs - snap.connections.gameWs,
        )
        sendJson(req, res, 200, {
          ok: true,
          draining: snap.draining,
          drain: snap.drain,
          ...(snap.role !== undefined ? { role: snap.role } : {}),
          ...(snap.storageBackend !== undefined ? { storageBackend: snap.storageBackend } : {}),
          ...(snap.nodes !== undefined ? { nodes: snap.nodes } : {}),
          status: {
            ...snap,
            connections: {
              ...snap.connections,
              http: httpConns,
            },
            tickHistogram: formatHistogram(snap.tickHistogram),
            workers: snap.workers.map((w) => ({
              ...w,
              histogram: formatHistogram(w.histogram),
            })),
          },
        })
        return
      }

      if (method === 'GET' && pathname === '/admin/api/audit') {
        const limit = parseOptionalIntQuery(
          url.searchParams.get('limit'),
          'limit',
          1,
          MAX_AUDIT_READ_LIMIT,
          DEFAULT_AUDIT_READ_LIMIT,
        )
        const entries = await auditLog.readRecent(limit)
        sendJson(req, res, 200, { ok: true, entries, count: entries.length, limit })
        return
      }

      throw new AdminHttpError(404, 'NOT_FOUND', 'Admin API endpoint not found')
    } catch (err) {
      const mapped = mapErrorToHttp(err)
      if (mapped.status >= 500) {
        realm.logger.error('admin', 'Unhandled error in admin API handler', {
          method,
          path: pathname,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      await flushAuditAndSendJson(
        req,
        res,
        {
          required: isMutating,
          actor,
          role,
          method,
          path: pathname,
          params: auditParams,
          ok: false,
          statusCode: mapped.status,
          summary: `${mapped.code}: ${mapped.message}`,
        },
        { ok: false, code: mapped.code, message: mapped.message },
        undefined,
        mapped.closeConnection,
      )
    }
  }

  return (req: IncomingMessage, res: ServerResponse): void => {
    void dispatch(req, res).catch((err: unknown) => {
      realm.logger.error('admin', 'Fatal error dispatching admin HTTP request', {
        error: err instanceof Error ? err.message : String(err),
      })
      if (!res.writableEnded && !res.destroyed) {
        if (!res.headersSent) {
          applySecurityHeaders(res)
          sendJson(
            req,
            res,
            500,
            { ok: false, code: 'INTERNAL_ERROR', message: 'Internal server error' },
            undefined,
            true,
          )
        } else {
          res.destroy()
        }
      }
    })
  }
}
