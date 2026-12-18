/**
 * Admin Management System v1 HTTP route dispatcher (`realm-server/admin/admin-routes.ts`,
 * SPEC.md §§7.2–7.3).
 *
 * Endpoints:
 * - UI: `GET /`, `GET /admin` -> `302 /admin/`; `GET /admin/`, `GET /admin/index.html` -> standalone UI
 * - Rooms: `GET /admin/api/rooms`, `GET /admin/api/rooms/:gameId`
 * - Players: `GET /admin/api/players`, `POST /admin/api/players/:charName/kick`
 * - Saves: `GET /admin/api/saves`, `GET /admin/api/saves/:charName`,
 *   `GET /admin/api/saves/:charName/export`, `POST /admin/api/saves/:charName/import` (32 KiB cap),
 *   `GET /admin/api/saves/:charName/backups`, `POST /admin/api/saves/:charName/rollback`
 * - Broadcasts: `POST /admin/api/broadcast` (`global` | `room` | `channel`, real-DLL `S2C 0x26`)
 * - Accounts: `GET /admin/api/accounts?q=&limit=&offset=`, `GET /admin/api/accounts/:username`,
 *   `POST /admin/api/accounts/:username/ban`, `POST /admin/api/accounts/:username/unban`,
 *   `POST /admin/api/accounts/:username/reset-password`
 * - Server Status & Audit: `GET /admin/api/status`, `GET /admin/api/audit?limit=100`
 *
 * Security & integrity guarantees:
 * - Mandatory CSP, Referrer-Policy, X-Content-Type-Options, Cache-Control on EVERY response;
 *   never emits wildcard CORS headers.
 * - Constant-time SHA-256 + `crypto.timingSafeEqual` Bearer authentication on `/admin/api/**`;
 *   never accepts `?token=` query parameters; per-IP failed-auth brute-force rate limit (`429`).
 * - Save import/rollback ALWAYS validates `.d2s` checksum + structure BEFORE kicking any player
 *   and uses TOCTOU-free `admin_maintenance` / `kickAndAcquireAdminHold` locking (`409 CHAR_ONLINE`
 *   when locked and `kickFirst !== true`).
 * - Every mutating request flushes its sanitized JSONL audit entry to disk BEFORE responding.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  getDefault113cItemDataTables,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  type D2sDecodedCharacterSave,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  RealmDomainError,
  RoomControlError,
  canonicalRealmKey,
  validateRealmD2sBytes,
  type CharacterLockInfo,
  type RealmAccountInfo,
  type RoomControlCommand,
  type RoomControlValue,
} from '../../src/server-host/index.ts'
import type {
  AdminOnlinePlayerView,
  AdminRoomDetail,
  AdminRoomPlayerView,
  AdminRoomSummary,
} from '../game-manager.ts'
import { parseIncomingUrl } from '../http-routes.ts'
import { normalizeIpAddress } from '../rate-limit.ts'
import type { RealmServerHandle } from '../server.ts'
import type { TickLatencyHistogramSnapshot } from '../worker-protocol.ts'
import {
  DEFAULT_AUDIT_READ_LIMIT,
  MAX_AUDIT_READ_LIMIT,
  sanitizeAuditText,
  type AdminAuditLog,
} from './audit-log.ts'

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
  readonly tokenSha256: Buffer
  readonly actorHeaderName: string
  readonly maxJsonBodyBytes: number
  readonly maxSaveImportBytes: number
  readonly maxFailedAuthPerMinute: number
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
const ENCODED_CTRL_CHAR_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i
const ENCODED_BACKSLASH_RE = /%5c/i
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]{1,15}$/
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

export function hashAdminTokenSha256(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

function verifyBearerTokenConstantTime(req: IncomingMessage, expectedSha256: Buffer): boolean {
  const header = req.headers.authorization
  if (typeof header !== 'string') return false
  const match = /^Bearer (\S+)$/i.exec(header.trim())
  if (match === null) return false
  const supplied = match[1]!
  const actualSha256 = hashAdminTokenSha256(supplied)
  if (actualSha256.byteLength !== expectedSha256.byteLength) return false
  return timingSafeEqual(actualSha256, expectedSha256)
}

function hasForbiddenQueryToken(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_QUERY_TOKEN_KEYS.has(key.trim().toLowerCase())) {
      return true
    }
  }
  return false
}

function extractActor(req: IncomingMessage, actorHeaderName: string): string {
  const raw = req.headers[actorHeaderName]
  const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw[0] ?? '') : ''
  const cleaned = text.replace(/[^A-Za-z0-9._@-]/g, '').slice(0, 64)
  return cleaned.length > 0 ? cleaned : 'admin'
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
    ...(lock.expiresAt !== undefined ? { expiresAt: lock.expiresAt } : {}),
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
    return {
      status: err.httpStatus,
      code: err.code,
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
  const authLimiter = new FailedAuthRateLimiter(deps.maxFailedAuthPerMinute)
  const { realm, auditLog } = deps

  async function flushAuditAndSendJson(
    req: IncomingMessage,
    res: ServerResponse,
    audit: {
      readonly required: boolean
      readonly actor: string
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

  async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Emit mandatory security headers unconditionally on every response.
    applySecurityHeaders(res)

    const method = (req.method ?? 'GET').toUpperCase()
    const rawUrl = req.url ?? '/'
    const isMutating = MUTATING_METHODS.has(method)
    const actor = extractActor(req, deps.actorHeaderName)

    if (hasUnsafeRawRequestPath(rawUrl)) {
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
        res.setHeader('Content-Length', '0')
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

    if (!pathname.startsWith('/admin/api/')) {
      sendJson(req, res, 404, { ok: false, code: 'NOT_FOUND', message: 'Endpoint not found' })
      return
    }

    // ── Mandatory constant-time Bearer token auth on every /admin/api/** endpoint ──
    const clientIp = normalizeIpAddress(req.socket.remoteAddress)
    const nowMs = Date.now()
    const blockState = authLimiter.checkBlocked(clientIp, nowMs)
    if (blockState.blocked) {
      sendJson(
        req,
        res,
        429,
        {
          ok: false,
          code: 'RATE_LIMITED',
          message: 'Too many failed authentication attempts',
        },
        { 'Retry-After': String(blockState.retryAfterSec) },
        isMutating,
      )
      return
    }

    // Explicitly reject any query-string token parameter (case-insensitive) on /admin/api/**.
    const hasQueryToken = hasForbiddenQueryToken(url)
    const authed = !hasQueryToken && verifyBearerTokenConstantTime(req, deps.tokenSha256)
    if (!authed) {
      authLimiter.recordFailure(clientIp, nowMs)
      realm.logger.warn('admin', 'Rejected unauthorized admin API request', {
        method,
        path: pathname,
        ip: clientIp,
        hadQueryToken: hasQueryToken,
      })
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
    authLimiter.clear(clientIp)

    const auditParams: Record<string, unknown> = {}
    let auditSummary = `${method} ${pathname}`

    try {
      // ── Rooms ────────────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/rooms') {
        await realm.scheduler.refreshWorkerStats(1_000).catch(() => [])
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
            const controlId = sanitizeAuditText(body.controlId.trim(), 64)
            if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'enabled must be a boolean')
            }
            let parsedValue: RoomControlValue | undefined
            if (body.value !== undefined) {
              if (
                typeof body.value === 'boolean' ||
                (typeof body.value === 'number' && Number.isFinite(body.value)) ||
                typeof body.value === 'string'
              ) {
                parsedValue = body.value
              } else {
                throw new AdminHttpError(
                  400,
                  'BAD_REQUEST',
                  'value must be a boolean, finite number, or string',
                )
              }
            }
            let parsedOpts: Readonly<Record<string, unknown>> | undefined
            if (body.opts !== undefined) {
              if (!isPlainObject(body.opts)) {
                throw new AdminHttpError(400, 'BAD_REQUEST', 'opts must be a JSON object')
              }
              parsedOpts = body.opts
            }
            let parsedTarget: string | undefined
            if (body.target !== undefined) {
              if (typeof body.target !== 'string' || body.target.trim().length > 32) {
                throw new AdminHttpError(400, 'BAD_REQUEST', 'target must be a string (<= 32 chars)')
              }
              parsedTarget = sanitizeAuditText(body.target.trim(), 32)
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
            if (body.enableSandbox !== undefined && typeof body.enableSandbox !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'enableSandbox must be a boolean')
            }
            if (body.confirmed !== undefined && typeof body.confirmed !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'confirmed must be a boolean')
            }

            auditParams.controlId = controlId
            if (body.enabled !== undefined) auditParams.enabled = body.enabled
            if (parsedValue !== undefined) auditParams.value = parsedValue
            if (parsedTarget !== undefined) auditParams.target = parsedTarget
            if (body.durationSec !== undefined) auditParams.durationSec = body.durationSec
            if (body.enableSandbox === true) auditParams.enableSandbox = true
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
              ...(body.enableSandbox !== undefined ? { enableSandbox: body.enableSandbox } : {}),
              ...(body.confirmed !== undefined ? { confirmed: body.confirmed } : {}),
            }
            auditSummary = `Executed room #${gameId} control "${controlId}"`
          } else if (subAction === 'cancel') {
            if (typeof body.controlId !== 'string' || body.controlId.trim().length === 0) {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'controlId string is required')
            }
            const controlId = sanitizeAuditText(body.controlId.trim(), 64)
            if (body.autoBroadcast !== undefined && typeof body.autoBroadcast !== 'boolean') {
              throw new AdminHttpError(400, 'BAD_REQUEST', 'autoBroadcast must be a boolean')
            }
            auditParams.controlId = controlId
            command = {
              action: 'cancel',
              controlId,
              ...(body.autoBroadcast !== undefined ? { autoBroadcast: body.autoBroadcast } : {}),
            }
            auditSummary = `Cancelled room #${gameId} control "${controlId}"`
          } else if (subAction === 'reset') {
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
            }
            auditSummary = `Reset all modifiers for room #${gameId}`
          } else {
            throw new AdminHttpError(404, 'NOT_FOUND', 'Admin API endpoint not found')
          }

          const result = await realm.executeRoomControl(gameId, command)
          if (result.metrics !== undefined) {
            auditParams.metrics = result.metrics
          }
          await flushAuditAndSendJson(
            req,
            res,
            {
              required: true,
              actor,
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
        const allStats = await realm.scheduler
          .refreshWorkerStats(1_000)
          .catch(() => realm.scheduler.getWorkerStats())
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

      // ── Server Status & Audit ────────────────────────────────────────────
      if (method === 'GET' && pathname === '/admin/api/status') {
        const snap = await realm.refreshStatus()
        const httpConns = Math.max(
          0,
          snap.connections.total - snap.connections.chatWs - snap.connections.gameWs,
        )
        sendJson(req, res, 200, {
          ok: true,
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
