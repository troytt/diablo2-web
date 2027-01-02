/**
 * Single-port `/api/v1/*` JSON HTTP route dispatcher (`realm-server/http-routes.ts`,
 * SPEC.md §4.1 A & §6.2).
 *
 * Security & wire-contract guarantees:
 * - Exact envelopes matching `src/netproto/realm-api/types.ts`:
 *   - Success: `{ ok: true, ...payload }`
 *   - Error: `{ ok: false, code, message, retryAfterMs? }`
 * - Strict 64 KiB JSON body cap (`413 PAYLOAD_TOO_LARGE` + `Connection: close` + socket destroy).
 * - Exact-match CORS allowlist (`[]` default); emits `Vary: Origin` unconditionally whenever
 *   the allowlist is non-empty, handles `OPTIONS /api/v1/*` preflight.
 * - Per-IP token-bucket rate limiting (`register`, `login`, `changePassword`, `api`) with `Retry-After` on `429`.
 * - Rejects new game create/join with `503 SERVER_DOWN` during graceful shutdown.
 * - Never returns password hashes, bearer tokens (except newly minted login token), or stack
 *   traces / filesystem paths in HTTP responses.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  tryReadD2sSave113c,
  type CharClassId,
  type RealmApiErrorCode,
  type RealmFriendEntry,
  type RealmInfo,
  type RealmLadderMode,
} from '../src/netproto/index.ts'
import {
  REALM_LADDER_MODES,
  RealmDomainError,
  canonicalRealmKey,
  type AccountService,
  type CharacterService,
  type ChatChannelService,
  type GameDirectoryService,
  type LadderService,
  type MotdService,
  type RealmSessionRecord,
  type RealmStorage,
  type SessionService,
  type SocialService,
} from '../src/server-host/index.ts'
import type { GameManager } from './game-manager.ts'
import type { RealmLogger } from './logger.ts'
import {
  extractClientIp,
  type RateLimitBucketName,
  type TokenBucketRateLimiter,
} from './rate-limit.ts'

export interface HttpRouterDeps {
  readonly realmInfo: RealmInfo
  readonly corsAllowedOrigins: readonly string[]
  readonly trustProxy: boolean
  readonly trustedProxyHops?: number | undefined
  readonly maxHttpBodyBytes: number
  readonly rateLimiter: TokenBucketRateLimiter
  readonly storage: RealmStorage
  readonly accounts: AccountService
  readonly characters: CharacterService
  readonly sessions: SessionService
  readonly games: GameDirectoryService
  readonly ladder: LadderService
  readonly chat?: ChatChannelService | undefined
  readonly social?: SocialService | undefined
  readonly motd?: MotdService | undefined
  readonly gameManager: GameManager
  readonly logger: RealmLogger
  readonly isShuttingDown: () => boolean
  readonly isDraining?: (() => boolean) | undefined
  readonly getDrainReason?: (() => string | null) | undefined
  readonly onSessionLogout: (token: string) => void
  readonly onPasswordChanged?: ((accountName: string, keepToken?: string) => number) | undefined
  readonly onCharacterSelected: (accountName: string, charName: string) => void
  readonly onCharacterDeleted?: ((accountName: string, charName: string) => void) | undefined
}

const VALID_LADDER_MODE_SET = new Set<string>(REALM_LADDER_MODES)
const CLUSTER_REGION_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_RE = /[\x00-\x1f\x7f]/

class BodyReadError extends Error {
  readonly code: RealmApiErrorCode
  readonly status: number
  readonly closeConnection: boolean

  constructor(code: RealmApiErrorCode, message: string, status: number, closeConnection = false) {
    super(message)
    this.code = code
    this.status = status
    this.closeConnection = closeConnection
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatHostHeaderFallback(host: string): string {
  const trimmed = host.trim()
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`
  }
  return trimmed
}

export function parseIncomingUrl(req: IncomingMessage, fallbackHost = 'localhost'): URL | null {
  const rawUrl = req.url ?? '/'
  // Strict origin-form request target validation (I8): reject protocol-relative `//`,
  // backslashes, ASCII control chars, and raw or percent-encoded dot-segments.
  if (
    typeof rawUrl !== 'string' ||
    !rawUrl.startsWith('/') ||
    rawUrl.startsWith('//') ||
    rawUrl.includes('\\') ||
    CTRL_CHAR_RE.test(rawUrl)
  ) {
    return null
  }
  const qIdx = rawUrl.indexOf('?')
  const hIdx = rawUrl.indexOf('#')
  let pathEnd = rawUrl.length
  if (qIdx >= 0 && qIdx < pathEnd) pathEnd = qIdx
  if (hIdx >= 0 && hIdx < pathEnd) pathEnd = hIdx
  const rawPath = rawUrl.slice(0, pathEnd)
  for (const seg of rawPath.split('/')) {
    if (seg === '.' || seg === '..') return null
    if (seg.includes('%')) {
      let decoded: string
      try {
        decoded = decodeURIComponent(seg)
      } catch {
        return null
      }
      if (
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        CTRL_CHAR_RE.test(decoded)
      ) {
        return null
      }
    }
  }
  try {
    const base = new URL(`http://${formatHostHeaderFallback(fallbackHost)}`)
    const parsed = new URL(rawUrl, base)
    if (parsed.origin !== base.origin) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function decodePathParam(raw: string, label: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    throw new RealmDomainError('BAD_REQUEST', `Malformed URL encoding in ${label}`, 400)
  }
  if (
    decoded.length === 0 ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    CTRL_CHAR_RE.test(decoded)
  ) {
    throw new RealmDomainError('BAD_REQUEST', `Invalid ${label}`, 400)
  }
  return decoded
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (typeof header !== 'string') return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  if (!match) return null
  return match[1]!
}

function parseOptionalBoolQuery(raw: string | null, label: string): boolean | undefined {
  if (raw === null || raw === '') return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === 'true' || lower === '1') return true
  if (lower === 'false' || lower === '0') return false
  throw new RealmDomainError('BAD_REQUEST', `Invalid boolean query parameter "${label}"`, 400)
}

function parseOptionalIntQuery(
  raw: string | null,
  label: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === null || raw === '') return undefined
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new RealmDomainError('BAD_REQUEST', `Invalid integer query parameter "${label}"`, 400)
  }
  const value = Number.parseInt(raw.trim(), 10)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RealmDomainError(
      'BAD_REQUEST',
      `Query parameter "${label}" must be an integer in [${min}, ${max}]`,
      400,
    )
  }
  return value
}

function parseLadderMode(raw: string | null | undefined): RealmLadderMode {
  if (raw === null || raw === undefined || raw.trim() === '') return 'sc_exp'
  const lower = raw.trim().toLowerCase()
  if (!VALID_LADDER_MODE_SET.has(lower)) {
    throw new RealmDomainError(
      'BAD_REQUEST',
      'Invalid ladder mode (expected sc_exp, hc_exp, sc_classic, or hc_classic)',
      400,
    )
  }
  return lower as RealmLadderMode
}

function readJsonObjectBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    let settled = false
    let listenersAttached = false
    const chunks: Buffer[] = []
    let totalBytes = 0

    const onData = (chunk: Buffer | string): void => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      totalBytes += buf.byteLength
      if (totalBytes > maxBytes) {
        finishErr(
          new BodyReadError(
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds limit of ${maxBytes} bytes`,
            413,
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
      if (listenersAttached) {
        req.removeListener('data', onData)
        req.removeListener('error', onErr)
        req.removeListener('close', onClose)
      }
      if (totalBytes === 0) {
        resolveBody({})
        return
      }
      const rawText = Buffer.concat(chunks, totalBytes).toString('utf8').trim()
      if (rawText.length === 0) {
        resolveBody({})
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(rawText)
      } catch {
        rejectBody(new BodyReadError('BAD_REQUEST', 'Malformed JSON request body', 400))
        return
      }
      if (!isPlainObject(parsed)) {
        rejectBody(new BodyReadError('BAD_REQUEST', 'JSON request body must be an object', 400))
        return
      }
      resolveBody(parsed)
    }

    const onErr = (): void => {
      finishErr(new BodyReadError('BAD_REQUEST', 'Request stream read error', 400, true))
    }

    const onClose = (): void => {
      if (!settled && !req.complete) {
        finishErr(new BodyReadError('BAD_REQUEST', 'Request aborted before body completed', 400, true))
      }
    }

    function finishErr(err: BodyReadError): void {
      if (settled) return
      settled = true
      if (listenersAttached) {
        req.removeListener('data', onData)
        req.removeListener('end', onEnd)
        req.removeListener('error', onErr)
        req.removeListener('close', onClose)
      }
      if (err.closeConnection) {
        req.pause()
      }
      rejectBody(err)
    }

    const contentLengthHeader = req.headers['content-length']
    if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim().length > 0) {
      const declared = Number(contentLengthHeader)
      if (!Number.isFinite(declared) || declared < 0) {
        finishErr(new BodyReadError('BAD_REQUEST', 'Invalid Content-Length header', 400, true))
        return
      }
      if (declared > maxBytes) {
        finishErr(
          new BodyReadError(
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds limit of ${maxBytes} bytes`,
            413,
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

function applySecurityAndCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  corsSet: ReadonlySet<string>,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  if (corsSet.size > 0) {
    // Emit Vary: Origin unconditionally whenever CORS allowlist is configured.
    res.setHeader('Vary', 'Origin')
    const origin = req.headers.origin
    if (typeof origin === 'string') {
      const normalized = origin.trim().replace(/\/+$/, '')
      if (corsSet.has(normalized)) {
        res.setHeader('Access-Control-Allow-Origin', normalized)
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        res.setHeader('Access-Control-Max-Age', '600')
      }
    }
  }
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
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(payload.byteLength))
  if (extraHeaders !== undefined) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v)
    }
  }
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

function sendError(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  opts?: {
    readonly retryAfterMs?: number | undefined
    readonly extraHeaders?: Readonly<Record<string, string>> | undefined
    readonly closeAfterEnd?: boolean | undefined
  },
): void {
  sendJson(
    req,
    res,
    status,
    {
      ok: false,
      code,
      message,
      ...(opts?.retryAfterMs !== undefined ? { retryAfterMs: opts.retryAfterMs } : {}),
    },
    opts?.extraHeaders,
    opts?.closeAfterEnd === true,
  )
}

function resolveRateBucket(method: string, pathname: string): RateLimitBucketName | null {
  if (method === 'OPTIONS') return null
  if (method === 'GET' && pathname === '/api/v1/health') return null
  if (method === 'POST' && pathname === '/api/v1/auth/register') return 'register'
  if (method === 'POST' && pathname === '/api/v1/auth/login') return 'login'
  if (method === 'POST' && pathname === '/api/v1/auth/change-password') return 'changePassword'
  return 'api'
}

/** Creates the `/api/v1/*` request handler wired directly to the realm domain services. */
export function createRealmHttpRequestHandler(
  deps: HttpRouterDeps,
): (req: IncomingMessage, res: ServerResponse) => void {
  const corsSet = new Set<string>(deps.corsAllowedOrigins)
  let reqSeq = 0

  async function requireAuth(req: IncomingMessage): Promise<{
    readonly token: string
    readonly session: RealmSessionRecord
  }> {
    const token = extractBearerToken(req)
    if (token === null) {
      throw new RealmDomainError('UNAUTHENTICATED', 'Missing or malformed Authorization header', 401)
    }
    const session = await deps.sessions.requireSession(token)
    const acct = await deps.accounts.getAccount(session.accountName)
    if (acct === null) {
      await deps.sessions.revokeSession(token)
      throw new RealmDomainError('UNAUTHENTICATED', 'Account no longer exists', 401)
    }
    if (acct.banned) {
      await deps.sessions.revokeAllForAccount(acct.username)
      const msg = acct.banReason ? `Account is banned: ${acct.banReason}` : 'Account is banned'
      throw new RealmDomainError('ACCOUNT_BANNED', msg, 403)
    }
    return { token, session }
  }

  async function handleLadderQuery(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    pathMode?: string,
  ): Promise<void> {
    const mode = parseLadderMode(pathMode ?? url.searchParams.get('mode'))
    const charClassRaw = parseOptionalIntQuery(url.searchParams.get('charClass'), 'charClass', 0, 6)
    const offset = parseOptionalIntQuery(url.searchParams.get('offset'), 'offset', 0, 1_000_000) ?? 0
    const limit = parseOptionalIntQuery(url.searchParams.get('limit'), 'limit', 1, 200) ?? 50
    const result = await deps.ladder.query({
      mode,
      ...(charClassRaw !== undefined ? { charClass: charClassRaw as CharClassId } : {}),
      offset,
      limit,
    })
    sendJson(req, res, 200, {
      ok: true,
      entries: result.entries,
      total: result.total,
    })
  }

  function buildFriendEntry(item: {
    readonly username: string
    readonly slot: number
    readonly mutual: boolean
  }): RealmFriendEntry {
    if (!item.mutual) {
      return {
        slot: item.slot,
        username: item.username,
        mutual: false,
        status: 'offline',
      }
    }
    const gamePresence = deps.games.findPlayerGame(`*${item.username}`)
    if (gamePresence !== null) {
      if (gamePresence.hasPassword) {
        return {
          slot: item.slot,
          username: item.username,
          mutual: true,
          status: 'in_game',
          charName: gamePresence.charName,
          isPrivateGame: true,
        }
      }
      return {
        slot: item.slot,
        username: item.username,
        mutual: true,
        status: 'in_game',
        charName: gamePresence.charName,
        gameName: gamePresence.gameName,
        isPrivateGame: false,
      }
    }
    const chatInfo = deps.chat?.getUserInfo(item.username) ?? null
    if (chatInfo !== null) {
      return {
        slot: item.slot,
        username: item.username,
        mutual: true,
        status: 'online',
        ...(chatInfo.charName !== undefined ? { charName: chatInfo.charName } : {}),
        channel: chatInfo.channel,
      }
    }
    return {
      slot: item.slot,
      username: item.username,
      mutual: true,
      status: 'offline',
    }
  }

  async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqId = `r${++reqSeq}`
    const method = (req.method ?? 'GET').toUpperCase()
    const url = parseIncomingUrl(req)
    if (url === null) {
      sendError(req, res, 400, 'BAD_REQUEST', 'Malformed request URL', { closeAfterEnd: true })
      return
    }
    const pathname = url.pathname

    applySecurityAndCorsHeaders(req, res, corsSet)

    if (!pathname.startsWith('/api/v1/')) {
      sendError(req, res, 404, 'NOT_FOUND', 'Endpoint not found')
      return
    }

    if (method === 'OPTIONS') {
      res.statusCode = 204
      res.setHeader('Content-Length', '0')
      res.end()
      return
    }

    const bucket = resolveRateBucket(method, pathname)
    if (bucket !== null) {
      const ip = extractClientIp(req, deps.trustProxy, deps.trustedProxyHops ?? 1)
      const rl = deps.rateLimiter.consume(bucket, ip)
      if (!rl.allowed) {
        const retrySec = String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000)))
        deps.logger.warn('http', 'Rate limit exceeded', { reqId, bucket, ip, pathname, retryAfterMs: rl.retryAfterMs })
        sendError(req, res, 429, 'RATE_LIMITED', 'Too many requests, please try again later', {
          retryAfterMs: rl.retryAfterMs,
          extraHeaders: { 'Retry-After': retrySec },
        })
        return
      }
    }

    try {
      // ── Public health ────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/api/v1/health') {
        sendJson(req, res, 200, { ok: true, status: 'ok', version: '1.13c' })
        return
      }

      // ── Auth ─────────────────────────────────────────────────────────────
      if (method === 'POST' && pathname === '/api/v1/auth/register') {
        const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
        if (typeof body.username !== 'string' || typeof body.password !== 'string') {
          throw new RealmDomainError('BAD_REQUEST', 'username and password strings are required', 400)
        }
        const account = await deps.accounts.register({
          username: body.username,
          password: body.password,
        })
        deps.logger.info('http', 'Registered realm account', { reqId, username: account.username })
        // Strictly creates account ONLY — never mints an orphan session token (SPEC.md §4.1 A).
        sendJson(req, res, 201, { ok: true, account })
        return
      }

      if (method === 'POST' && pathname === '/api/v1/auth/login') {
        const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
        if (typeof body.username !== 'string' || typeof body.password !== 'string') {
          throw new RealmDomainError('INVALID_CREDENTIALS', 'Invalid username or password', 401)
        }
        const result = await deps.accounts.login({
          username: body.username,
          password: body.password,
        })
        deps.logger.info('http', 'Account logged in', {
          reqId,
          username: result.account.username,
          upgradedFromLegacyHash: result.upgradedFromLegacyHash,
        })
        sendJson(req, res, 200, {
          ok: true,
          sessionToken: result.sessionToken,
          expiresAt: result.expiresAt,
          account: result.account,
          ...(result.upgradedFromLegacyHash ? { upgradedFromLegacyHash: true } : {}),
        })
        return
      }

      if (method === 'POST' && pathname === '/api/v1/auth/logout') {
        await readJsonObjectBody(req, deps.maxHttpBodyBytes)
        const { token } = await requireAuth(req)
        await deps.accounts.logout(token)
        deps.onSessionLogout(token)
        sendJson(req, res, 200, { ok: true })
        return
      }

      if (method === 'POST' && pathname === '/api/v1/auth/change-password') {
        const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
        const { token, session } = await requireAuth(req)
        const accountRateKey = `acct:${canonicalRealmKey(session.accountName)}`
        const acctRl = deps.rateLimiter.consume('changePassword', accountRateKey)
        if (!acctRl.allowed) {
          const retrySec = String(Math.max(1, Math.ceil(acctRl.retryAfterMs / 1000)))
          deps.logger.warn('http', 'Account rate limit exceeded', {
            reqId,
            bucket: 'changePassword',
            username: session.accountName,
            pathname,
            retryAfterMs: acctRl.retryAfterMs,
          })
          sendError(req, res, 429, 'RATE_LIMITED', 'Too many requests, please try again later', {
            retryAfterMs: acctRl.retryAfterMs,
            extraHeaders: { 'Retry-After': retrySec },
          })
          return
        }
        if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'currentPassword and newPassword strings are required',
            400,
          )
        }
        if (body.keepCurrentSession !== undefined && typeof body.keepCurrentSession !== 'boolean') {
          throw new RealmDomainError('BAD_REQUEST', 'keepCurrentSession must be a boolean', 400)
        }
        const keepCurrentSession = body.keepCurrentSession !== false
        const result = await deps.accounts.changePassword({
          username: session.accountName,
          currentPassword: body.currentPassword,
          newPassword: body.newPassword,
          currentSessionToken: token,
          keepCurrentSession,
        })
        const closedChatSockets =
          deps.onPasswordChanged?.(
            result.account.username,
            result.currentSessionRevoked ? undefined : token,
          ) ?? 0
        if (result.currentSessionRevoked) {
          await deps.gameManager.cancelPendingTicketsForAccount(result.account.username)
        }
        deps.logger.info('http', 'Account password changed', {
          reqId,
          username: result.account.username,
          upgradedFromLegacyHash: result.upgradedFromLegacyHash,
          revokedSessions: result.revokedSessions,
          closedChatSockets,
          currentSessionRevoked: result.currentSessionRevoked,
        })
        sendJson(req, res, 200, {
          ok: true,
          account: result.account,
          revokedSessions: result.revokedSessions,
          closedChatSockets,
          currentSessionRevoked: result.currentSessionRevoked,
          ...(result.upgradedFromLegacyHash ? { upgradedFromLegacyHash: true } : {}),
        })
        return
      }

      if (method === 'GET' && pathname === '/api/v1/auth/me') {
        const { session } = await requireAuth(req)
        const account = await deps.accounts.getAccount(session.accountName)
        if (account === null) {
          throw new RealmDomainError('UNAUTHENTICATED', 'Account not found', 401)
        }
        sendJson(req, res, 200, {
          ok: true,
          account,
          ...(session.selectedCharName !== undefined
            ? { selectedCharName: session.selectedCharName }
            : {}),
        })
        return
      }

      // ── Realms ───────────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/api/v1/realms') {
        await requireAuth(req)
        sendJson(req, res, 200, { ok: true, realms: [deps.realmInfo] })
        return
      }

      // ── Ladder (public or authenticated; supports both `?mode=` and `/:mode`) ──
      if (method === 'GET' && pathname === '/api/v1/ladder') {
        await handleLadderQuery(req, res, url)
        return
      }
      if (method === 'GET' && pathname.startsWith('/api/v1/ladder/')) {
        const rest = pathname.slice('/api/v1/ladder/'.length)
        if (!rest.includes('/')) {
          const modeParam = decodePathParam(rest, 'ladder mode')
          await handleLadderQuery(req, res, url, modeParam)
          return
        }
      }

      // ── Characters ───────────────────────────────────────────────────────
      if (pathname === '/api/v1/characters') {
        if (method === 'GET') {
          const { session } = await requireAuth(req)
          const list = await deps.characters.listCharacters(session.accountName)
          sendJson(req, res, 200, {
            ok: true,
            characters: list.map((item) => item.summaryJson),
          })
          return
        }
        if (method === 'POST') {
          const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
          const { session } = await requireAuth(req)
          if (typeof body.name !== 'string') {
            throw new RealmDomainError('INVALID_CHARACTER_NAME', 'Character name must be a string', 400)
          }
          const classId = body.classId
          if (typeof classId !== 'number' || !Number.isInteger(classId) || classId < 0 || classId > 6) {
            throw new RealmDomainError('INVALID_CHARACTER_CLASS', 'classId must be an integer 0..6', 400)
          }
          if (body.expansion !== undefined && typeof body.expansion !== 'boolean') {
            throw new RealmDomainError('BAD_REQUEST', 'expansion must be a boolean', 400)
          }
          if (body.hardcore !== undefined && typeof body.hardcore !== 'boolean') {
            throw new RealmDomainError('BAD_REQUEST', 'hardcore must be a boolean', 400)
          }
          if (body.ladder !== undefined && typeof body.ladder !== 'boolean') {
            throw new RealmDomainError('BAD_REQUEST', 'ladder must be a boolean', 400)
          }
          const created = await deps.characters.createCharacter(session.accountName, {
            name: body.name,
            classId: classId as CharClassId,
            ...(body.expansion !== undefined ? { expansion: body.expansion } : {}),
            ...(body.hardcore !== undefined ? { hardcore: body.hardcore } : {}),
            ...(body.ladder !== undefined ? { ladder: body.ladder } : {}),
          })
          sendJson(req, res, 201, { ok: true, character: created.summaryJson })
          return
        }
      }

      if (pathname.startsWith('/api/v1/characters/')) {
        const parts = pathname.slice('/api/v1/characters/'.length).split('/')
        if (parts.length === 1) {
          const charName = decodePathParam(parts[0]!, 'character name')
          if (method === 'GET') {
            const { session } = await requireAuth(req)
            const view = await deps.characters.getCharacterSummary(charName)
            if (view === null) {
              throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
            }
            if (canonicalRealmKey(view.meta.accountName) !== canonicalRealmKey(session.accountName)) {
              throw new RealmDomainError('FORBIDDEN', 'Character belongs to another account', 403)
            }
            const lock = await deps.storage.locks.getCharLock(view.meta.charName)
            sendJson(req, res, 200, {
              ok: true,
              character: view.summaryJson,
              locked: lock !== null,
              ...(lock !== null ? { lockState: lock.state } : {}),
            })
            return
          }
          if (method === 'DELETE') {
            const { session } = await requireAuth(req)
            await deps.characters.deleteCharacter(session.accountName, charName)
            await deps.ladder.removeEntry(charName).catch(() => 0)
            deps.onCharacterDeleted?.(session.accountName, charName)
            sendJson(req, res, 200, { ok: true, deleted: true })
            return
          }
        } else if (parts.length === 2 && method === 'POST') {
          const charName = decodePathParam(parts[0]!, 'character name')
          const action = parts[1]!
          if (action === 'select') {
            await readJsonObjectBody(req, deps.maxHttpBodyBytes)
            const { token, session } = await requireAuth(req)
            const existing = await deps.characters.getCharacterSummary(charName)
            if (existing === null) {
              throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
            }
            if (canonicalRealmKey(existing.meta.accountName) !== canonicalRealmKey(session.accountName)) {
              throw new RealmDomainError('FORBIDDEN', 'Character belongs to another account', 403)
            }
            const lock = await deps.storage.locks.getCharLock(existing.meta.charName)
            if (lock !== null) {
              throw new RealmDomainError(
                'CHARACTER_LOCKED',
                `Character "${existing.meta.charName}" is currently locked (${lock.state})`,
                409,
              )
            }
            const selected = await deps.characters.selectCharacter(
              session.accountName,
              existing.meta.charName,
              token,
            )
            deps.onCharacterSelected(session.accountName, selected.meta.charName)
            sendJson(req, res, 200, { ok: true, character: selected.summaryJson })
            return
          }
          if (action === 'upgrade') {
            await readJsonObjectBody(req, deps.maxHttpBodyBytes)
            const { session } = await requireAuth(req)
            const upgraded = await deps.characters.upgradeCharacter(session.accountName, charName)
            // Migrate any Classic ladder entry cleanly to Expansion ladder.
            const classicMode: RealmLadderMode = upgraded.summary.hardcore
              ? 'hc_classic'
              : 'sc_classic'
            await deps.ladder.removeEntry(upgraded.meta.charName, classicMode).catch(() => 0)
            const decoded = tryReadD2sSave113c(upgraded.d2sBytes)
            if (decoded.ok) {
              await deps.ladder
                .updateFromSave(decoded.save, upgraded.meta.playerInfoFileTime)
                .catch(() => null)
            }
            sendJson(req, res, 200, { ok: true, character: upgraded.summaryJson })
            return
          }
        }
      }

      // ── Friends, Squelch & MOTD ──────────────────────────────────────────
      if (pathname === '/api/v1/friends') {
        if (method === 'GET') {
          const { session } = await requireAuth(req)
          if (deps.social === undefined) {
            throw new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503)
          }
          const list = await deps.social.listFriendsWithMutuality(session.accountName)
          sendJson(req, res, 200, {
            ok: true,
            friends: list.map((item) => buildFriendEntry(item)),
            maxFriends: deps.social.maxFriends,
          })
          return
        }
        if (method === 'POST') {
          const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
          const { session } = await requireAuth(req)
          if (deps.social === undefined) {
            throw new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503)
          }
          if (typeof body.username !== 'string') {
            throw new RealmDomainError('BAD_REQUEST', 'username string is required', 400)
          }
          const added = await deps.social.addFriend(session.accountName, body.username)
          const list = await deps.social.listFriendsWithMutuality(session.accountName)
          const friends = list.map((item) => buildFriendEntry(item))
          const friend =
            friends.find(
              (entry) => canonicalRealmKey(entry.username) === canonicalRealmKey(added.added),
            ) ??
            buildFriendEntry({
              username: added.added,
              slot: added.slot,
              mutual: added.mutual,
            })
          sendJson(req, res, 201, {
            ok: true,
            friend,
            friends,
            maxFriends: deps.social.maxFriends,
          })
          return
        }
      }

      if (pathname.startsWith('/api/v1/friends/')) {
        const parts = pathname.slice('/api/v1/friends/'.length).split('/')
        if (parts.length === 1 && method === 'DELETE') {
          const { session } = await requireAuth(req)
          if (deps.social === undefined) {
            throw new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503)
          }
          const username = decodePathParam(parts[0]!, 'username')
          const result = await deps.social.removeFriend(session.accountName, username)
          const list = await deps.social.listFriendsWithMutuality(session.accountName)
          sendJson(req, res, 200, {
            ok: true,
            removed: result.removed,
            friends: list.map((item) => buildFriendEntry(item)),
            maxFriends: deps.social.maxFriends,
          })
          return
        }
      }

      if (pathname === '/api/v1/squelch') {
        if (method === 'GET') {
          const { session } = await requireAuth(req)
          if (deps.social === undefined) {
            throw new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503)
          }
          const squelched = await deps.social.listSquelched(session.accountName)
          sendJson(req, res, 200, {
            ok: true,
            squelched,
            maxSquelched: deps.social.maxSquelched,
          })
          return
        }
        if (method === 'POST') {
          const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
          const { session } = await requireAuth(req)
          if (deps.social === undefined) {
            throw new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503)
          }
          if (typeof body.username !== 'string') {
            throw new RealmDomainError('BAD_REQUEST', 'username string is required', 400)
          }
          const result = await deps.social.squelch(session.accountName, body.username)
          if (result.alreadySquelched) {
            throw new RealmDomainError(
              'SQUELCH_ALREADY_ADDED',
              `${result.squelchedAccount} is already squelched.`,
              409,
            )
          }
          sendJson(req, res, 201, {
            ok: true,
            squelchedAccount: result.squelchedAccount,
            squelched: result.squelched,
            maxSquelched: deps.social.maxSquelched,
          })
          return
        }
      }

      if (pathname.startsWith('/api/v1/squelch/')) {
        const parts = pathname.slice('/api/v1/squelch/'.length).split('/')
        if (parts.length === 1 && method === 'DELETE') {
          const { session } = await requireAuth(req)
          if (deps.social === undefined) {
            throw new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503)
          }
          const username = decodePathParam(parts[0]!, 'username')
          const result = await deps.social.unsquelch(session.accountName, username)
          sendJson(req, res, 200, {
            ok: true,
            removed: result.removed,
            squelched: result.squelched,
            maxSquelched: deps.social.maxSquelched,
          })
          return
        }
      }

      if (method === 'GET' && pathname === '/api/v1/motd') {
        await requireAuth(req)
        const snap = deps.motd?.getMotd() ?? {
          text: '',
          lines: [],
          source: 'default' as const,
          updatedAt: null,
        }
        sendJson(req, res, 200, {
          ok: true,
          motd: snap.text,
          lines: snap.lines,
          updatedAt: snap.updatedAt,
        })
        return
      }

      // ── Games ────────────────────────────────────────────────────────────
      if (pathname === '/api/v1/games') {
        if (method === 'GET') {
          await requireAuth(req)
          const filter = url.searchParams.get('filter') ?? undefined
          const diffRaw = parseOptionalIntQuery(url.searchParams.get('difficulty'), 'difficulty', 0, 2)
          const hardcore = parseOptionalBoolQuery(url.searchParams.get('hardcore'), 'hardcore')
          const expansion = parseOptionalBoolQuery(url.searchParams.get('expansion'), 'expansion')
          const ladder = parseOptionalBoolQuery(url.searchParams.get('ladder'), 'ladder')
          const games = deps.games.listGames({
            ...(filter !== undefined && filter.length > 0 ? { filter } : {}),
            ...(diffRaw !== undefined ? { difficulty: diffRaw as 0 | 1 | 2 } : {}),
            ...(hardcore !== undefined ? { hardcore } : {}),
            ...(expansion !== undefined ? { expansion } : {}),
            ...(ladder !== undefined ? { ladder } : {}),
          })
          sendJson(req, res, 200, { ok: true, games })
          return
        }
        if (method === 'POST') {
          if (deps.isShuttingDown()) {
            sendError(req, res, 503, 'SERVER_DOWN', 'Realm server is shutting down', {
              closeAfterEnd: true,
            })
            return
          }
          const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
          if (deps.isShuttingDown()) {
            sendError(req, res, 503, 'SERVER_DOWN', 'Realm server is shutting down', {
              closeAfterEnd: true,
            })
            return
          }
          const { session } = await requireAuth(req)
          if (deps.isShuttingDown()) {
            sendError(req, res, 503, 'SERVER_DOWN', 'Realm server is shutting down', {
              closeAfterEnd: true,
            })
            return
          }
          if (deps.isDraining?.() === true) {
            const drainReason = deps.getDrainReason?.()
            const msg =
              typeof drainReason === 'string' && drainReason.trim().length > 0
                ? `Realm server is draining: ${drainReason.trim()}`
                : 'Realm server is draining and not accepting new games'
            sendError(req, res, 503, 'SERVER_DRAINING', msg)
            return
          }
          if (typeof body.name !== 'string') {
            throw new RealmDomainError('INVALID_GAME_NAME', 'Game name must be a string', 400)
          }
          const charName =
            typeof body.charName === 'string' && body.charName.trim().length > 0
              ? body.charName.trim()
              : (session.selectedCharName ?? '')
          if (charName.length === 0) {
            throw new RealmDomainError('BAD_REQUEST', 'charName is required to create a game', 400)
          }
          if (body.password !== undefined && typeof body.password !== 'string') {
            throw new RealmDomainError('BAD_REQUEST', 'password must be a string', 400)
          }
          if (body.description !== undefined && typeof body.description !== 'string') {
            throw new RealmDomainError('BAD_REQUEST', 'description must be a string', 400)
          }
          if (
            body.difficulty !== undefined &&
            body.difficulty !== 0 &&
            body.difficulty !== 1 &&
            body.difficulty !== 2
          ) {
            throw new RealmDomainError('BAD_REQUEST', 'difficulty must be 0, 1, or 2', 400)
          }
          if (
            body.maxPlayers !== undefined &&
            (typeof body.maxPlayers !== 'number' || !Number.isInteger(body.maxPlayers))
          ) {
            throw new RealmDomainError('BAD_REQUEST', 'maxPlayers must be an integer', 400)
          }
          if (
            body.levelDiff !== undefined &&
            (typeof body.levelDiff !== 'number' || !Number.isInteger(body.levelDiff))
          ) {
            throw new RealmDomainError('BAD_REQUEST', 'levelDiff must be an integer', 400)
          }
          let preferredRegion: string | undefined
          if (body.region !== undefined) {
            if (typeof body.region !== 'string') {
              throw new RealmDomainError('BAD_REQUEST', 'region must be a string', 400)
            }
            const trimmedRegion = body.region.trim().toLowerCase()
            if (trimmedRegion.length > 0) {
              if (!CLUSTER_REGION_RE.test(trimmedRegion)) {
                throw new RealmDomainError(
                  'BAD_REQUEST',
                  'region must match /^[a-z0-9][a-z0-9_-]{0,31}$/',
                  400,
                )
              }
              preferredRegion = trimmedRegion
            }
          }
          // 1.13c MCP 0x03 CreateGame sends `0xFF` to indicate no level-difference restriction.
          const normalizedLevelDiff =
            body.levelDiff === undefined || body.levelDiff === 0xff ? undefined : body.levelDiff
          const created = await deps.gameManager.createGame({
            accountName: session.accountName,
            charName,
            name: body.name,
            ...(body.password !== undefined ? { password: body.password } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.difficulty !== undefined ? { difficulty: body.difficulty } : {}),
            ...(body.maxPlayers !== undefined ? { maxPlayers: body.maxPlayers } : {}),
            ...(normalizedLevelDiff !== undefined ? { levelDiff: normalizedLevelDiff } : {}),
            ...(preferredRegion !== undefined ? { preferredRegion } : {}),
          })
          sendJson(req, res, 201, {
            ok: true,
            gameId: created.gameId,
            name: created.name,
          })
          return
        }
      }

      if (pathname.startsWith('/api/v1/games/')) {
        const parts = pathname.slice('/api/v1/games/'.length).split('/')
        if (parts.length === 1 && method === 'GET') {
          await requireAuth(req)
          const gameName = decodePathParam(parts[0]!, 'game name')
          const detail = deps.games.getGameInfoDetail(gameName)
          if (detail === null) {
            throw new RealmDomainError('GAME_NOT_FOUND', `Game "${gameName}" does not exist`, 404)
          }
          sendJson(req, res, 200, { ok: true, game: detail })
          return
        }
        if (parts.length === 2 && parts[1] === 'join' && method === 'POST') {
          if (deps.isShuttingDown()) {
            sendError(req, res, 503, 'SERVER_DOWN', 'Realm server is shutting down', {
              closeAfterEnd: true,
            })
            return
          }
          const body = await readJsonObjectBody(req, deps.maxHttpBodyBytes)
          if (deps.isShuttingDown()) {
            sendError(req, res, 503, 'SERVER_DOWN', 'Realm server is shutting down', {
              closeAfterEnd: true,
            })
            return
          }
          const { session } = await requireAuth(req)
          const gameName = decodePathParam(parts[0]!, 'game name')
          const charName =
            typeof body.charName === 'string' && body.charName.trim().length > 0
              ? body.charName.trim()
              : (session.selectedCharName ?? '')
          if (charName.length === 0) {
            throw new RealmDomainError('BAD_REQUEST', 'charName is required to join a game', 400)
          }
          if (body.password !== undefined && typeof body.password !== 'string') {
            throw new RealmDomainError('BAD_REQUEST', 'password must be a string', 400)
          }
          const ticket = await deps.gameManager.issueJoinTicket({
            accountName: session.accountName,
            charName,
            gameName,
            ...(body.password !== undefined ? { password: body.password } : {}),
          })
          sendJson(req, res, 200, {
            ok: true,
            gameId: ticket.gameId,
            gameToken: ticket.gameToken,
            gameSessionId: ticket.gameSessionId,
            wsGamePath: ticket.wsGamePath,
            expiresAt: ticket.expiresAt,
          })
          return
        }
      }

      sendError(req, res, 404, 'NOT_FOUND', 'Endpoint not found')
    } catch (err) {
      if (err instanceof BodyReadError) {
        sendError(req, res, err.status, err.code, err.message, {
          closeAfterEnd: err.closeConnection,
        })
        return
      }
      if (err instanceof RealmDomainError) {
        if (err.code === 'INTERNAL_ERROR' && err.httpStatus !== 503) {
          deps.logger.error('http', 'Internal error in HTTP API handler', {
            reqId,
            method,
            pathname,
            httpStatus: err.httpStatus,
            error: err.message,
          })
          sendError(
            req,
            res,
            err.httpStatus,
            'INTERNAL_ERROR',
            err.httpStatus === 504 ? 'Gateway timeout' : 'Internal server error',
          )
          return
        }
        const overrideCode =
          typeof err.details?.apiCode === 'string' ? err.details.apiCode : undefined
        const code =
          err.httpStatus === 503 && deps.isShuttingDown()
            ? 'SERVER_DOWN'
            : (overrideCode ?? err.code)
        sendError(req, res, err.httpStatus, code, err.message)
        return
      }
      deps.logger.error('http', 'Unhandled error in HTTP API handler', {
        reqId,
        method,
        pathname,
        error: err instanceof Error ? err.message : String(err),
      })
      sendError(req, res, 500, 'INTERNAL_ERROR', 'Internal server error')
    }
  }

  return (req, res) => {
    void dispatch(req, res)
  }
}
