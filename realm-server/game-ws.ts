/**
 * `/ws/game` binary-envelope WebSocket handler (`realm-server/game-ws.ts`, SPEC.md §4.1 C, §6.2,
 * & Issue #2200 session resume).
 *
 * Wraps exact unmodified 1.13c D2GS wire bytes inside the 28-byte little-endian outer envelope
 * defined in `src/netproto/realm-api/game-frame.ts`:
 * - `0x01 HELLO` (`flags = 0x00`): initial join handshake -> S2C `{ ok: true, gameId, ... }`
 * - `0x01 HELLO` (`flags = 0x01`): authenticated session resume with single-use `resumeToken`
 *   rotation & gap-free replay from bounded per-session `S2cRetransmitBuffer`
 * - `0x02 DATA`: raw unmodified 1.13c bytes (server sends `[0xAF, 0x01]` immediately as `seq = 1`)
 * - `0x03 ACK`: advances peer S2C ACK watermark and reclaims buffered frames
 * - `0x04 CLOSE`: graceful close reason (bypasses disconnect grace window)
 * - `0x05 CONTROL`: S2C authoritative room `{ paused, sandbox }` state sync
 *
 * Security & backpressure guarantees:
 * - 5s `HELLO` timeout (`4001`), rejects `?token=`/`?resumeToken=` query params (`4001`), rejects
 *   text frames (`1003`).
 * - Enforces `28 + maxGamePayloadBytes` (default 64 KiB payload) via `ws` `maxPayload` + decoder.
 * - Rejects post-handshake `HELLO`, mismatched `sessionId`, and non-monotonic wrapped u32 `seq` (`4002`).
 * - Enforces outbound `ws.bufferedAmount <= maxWsOutboundBufferBytes` (default 1 MiB) backpressure
 *   kill (`1008` + `terminate()`), bypassing grace and triggering immediate disconnect + save.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
  REALM_GAME_FRAME_FLAG_RESUME,
  REALM_GAME_FRAME_HEADER_SIZE,
  REALM_GAME_PROTOCOL_VERSION_113C,
  RealmGameFrameType,
  decodeRealmGameFrame,
  encodeRealmGameControlS2c,
  encodeRealmGameFrame,
  encodeRealmGameHelloS2c,
  isMonotonicRealmGameSeq,
  nextRealmGameSeq,
  realmSessionIdsEqual,
  uuidStringToBytes,
  type RealmGameControlPayload,
  type RealmGameFrame,
  type RealmGameHelloC2s,
  type RealmGameHelloS2c,
  type RealmGameResumeHelloC2s,
} from '../src/netproto/index.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  encodeBytesBase64Url,
} from '../src/server-host/index.ts'
import {
  DEFAULT_MAX_RESUME_BUFFER_BYTES,
  DEFAULT_MAX_RESUME_BUFFER_FRAMES,
  DEFAULT_SESSION_RESUME_GRACE_MS,
} from './config.ts'
import type { AcceptedGameWsHello, GameClientWsSink } from './game-manager.ts'
import type { RealmLogger } from './logger.ts'
import { S2cRetransmitBuffer } from './s2c-retransmit-buffer.ts'

export type { AcceptedGameWsHello, GameClientWsSink } from './game-manager.ts'

/**
 * Backend contract consumed by `GameWsServer` — implemented identically by local `GameManager`
 * (single-node `--role=all`) and stateless remote `GameNodeAgent` (`--role=game-node`).
 */
export interface GameWsBackend {
  readonly isShuttingDown: boolean
  acceptGameWsHello(hello: RealmGameHelloC2s, address: string): Promise<AcceptedGameWsHello>
  attachGameClient(accepted: AcceptedGameWsHello, sink: GameClientWsSink): Promise<void>
  forwardClientC2s(gameId: number, clientId: number, bytes: Uint8Array): void
  handleClientSocketClosed(
    gameId: number,
    clientId: number,
    opts?: { readonly abnormal?: boolean | undefined },
  ): boolean
  authenticateResumeAccount(sessionToken: string): Promise<{ readonly accountName: string }>
  canResumeClient(gameId: number, clientId: number): boolean
  markClientResumed(
    gameId: number,
    clientId: number,
    address?: string,
  ):
    | { readonly ok: true; readonly paused: boolean; readonly sandbox: boolean }
    | { readonly ok: false }
  abortClientGrace(gameId: number, clientId: number, reason: string, closeCode?: number): void
}

export interface GameWsServerOptions {
  /** Backend handling join/resume/attach/C2S forwarding (`GameManager` or `GameNodeAgent`). */
  readonly backend?: GameWsBackend | undefined
  /** Backward-compatible alias for `backend` used by single-node callers. */
  readonly gameManager?: GameWsBackend | undefined
  readonly logger: RealmLogger
  readonly helloTimeoutMs: number
  readonly maxPayloadBytes: number
  readonly maxOutboundBufferBytes: number
  readonly sessionResumeGraceMs?: number | undefined
  readonly maxResumeBufferFrames?: number | undefined
  readonly maxResumeBufferBytes?: number | undefined
}

const MAX_PRE_ATTACH_FRAMES = 16
const MAX_PRE_ATTACH_BYTES = 65_536
const MAX_EXPIRED_SESSION_IDS = 2_048
const MAX_RESUME_TOKEN_LENGTH = 256
const RESUME_TOKEN_BYTES = 24

const FORBIDDEN_QUERY_TOKEN_KEYS = new Set<string>([
  'token',
  'sessiontoken',
  'resumetoken',
  'resume_token',
  'access_token',
  'auth',
  'authorization',
  'bearer',
])

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return ''
  let out = ''
  let usedBytes = 0
  for (const ch of input) {
    const codePoint = ch.codePointAt(0)!
    // Skip pre-existing lone UTF-16 surrogates so UTF-8 encoding never emits U+FFFD.
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue
    const chBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (usedBytes + chBytes > maxBytes) break
    out += ch
    usedBytes += chBytes
  }
  return out
}

function hasForbiddenQueryToken(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_QUERY_TOKEN_KEYS.has(key.trim().toLowerCase())) {
      return true
    }
  }
  return false
}

function isGraceEligibleCloseCode(code: number): boolean {
  return code === 1001 || code === 1005 || code === 1006 || code === 1012 || code === 1013
}

function isWsProtocolError(err: Error): boolean {
  if (err instanceof RangeError) return true
  const code = (err as { readonly code?: unknown }).code
  return typeof code === 'string' && code.startsWith('WS_ERR_')
}

function hashResumeToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

function mintResumeToken(): { readonly token: string; readonly sha256: Buffer } {
  const token = encodeBytesBase64Url(randomBytes(RESUME_TOKEN_BYTES))
  return { token, sha256: hashResumeToken(token) }
}

function verifyResumeToken(presented: string, expectedSha256: Buffer | null): boolean {
  if (expectedSha256 === null) return false
  const actual = hashResumeToken(presented)
  if (actual.byteLength !== expectedSha256.byteLength) return false
  return timingSafeEqual(actual, expectedSha256)
}

interface CloseFrameMeta {
  readonly sessionIdBytes: Uint8Array
  readonly lastRxSeq: number
}

interface GameWsSession {
  readonly gameSessionId: string
  readonly sessionIdBytes: Uint8Array
  readonly gameId: number
  readonly clientId: number
  readonly accountName: string
  readonly charName: string
  readonly wasResumable: boolean
  txSeq: number
  lastRxSeq: number
  readonly retransmitBuffer: S2cRetransmitBuffer
  resumeTokenSha256: Buffer | null
  lastControl: { paused: boolean; sandbox: boolean } | null
  controlDirty: boolean
  conn: GameWsConn | null
  destroyed: boolean
}

interface GameWsConn {
  readonly ws: WebSocket
  readonly ip: string
  authed: boolean
  attached: boolean
  helloInProgress: boolean
  closed: boolean
  serverInitiatedClose: boolean
  receivedAppClose: boolean
  session: GameWsSession | null
  helloTimer: ReturnType<typeof setTimeout> | null
  notifyManagerOnClose: boolean
  pendingInboundData: Uint8Array[]
  pendingInboundBytes: number
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    const out = new Uint8Array(data.byteLength)
    out.set(data)
    return out
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    const out = new Uint8Array(merged.byteLength)
    out.set(merged)
    return out
  }
  return new Uint8Array(data.slice(0))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseHelloPayload(
  payload: Uint8Array,
  headerSessionId: Uint8Array,
):
  | { readonly ok: true; readonly hello: RealmGameHelloC2s }
  | { readonly ok: false; readonly code: string; readonly message: string } {
  let parsed: unknown
  try {
    const text = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString('utf8')
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, code: 'PROTOCOL_ERROR', message: 'Malformed JSON in HELLO payload' }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, code: 'PROTOCOL_ERROR', message: 'HELLO payload must be a JSON object' }
  }
  const sessionToken = parsed.sessionToken
  const gameSessionId = parsed.gameSessionId
  const gameId = parsed.gameId
  const gameToken = parsed.gameToken
  const charName = parsed.charName
  const version = parsed.version

  if (typeof sessionToken !== 'string' || sessionToken.trim().length === 0) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'HELLO missing sessionToken' }
  }
  if (typeof gameSessionId !== 'string' || gameSessionId.trim().length === 0) {
    return { ok: false, code: 'INVALID_GAME_TICKET', message: 'HELLO missing gameSessionId' }
  }
  let parsedUuidBytes: Uint8Array
  try {
    parsedUuidBytes = uuidStringToBytes(gameSessionId)
  } catch {
    return { ok: false, code: 'INVALID_GAME_TICKET', message: 'HELLO gameSessionId is not a valid UUID' }
  }
  if (!realmSessionIdsEqual(parsedUuidBytes, headerSessionId)) {
    return {
      ok: false,
      code: 'PROTOCOL_ERROR',
      message: 'HELLO payload gameSessionId does not match frame header sessionId',
    }
  }
  if (typeof gameId !== 'number' || !Number.isInteger(gameId) || gameId < 1 || gameId > 0xffff) {
    return { ok: false, code: 'INVALID_GAME_TICKET', message: 'HELLO invalid gameId' }
  }
  if (
    typeof gameToken !== 'number' ||
    !Number.isInteger(gameToken) ||
    gameToken < 1 ||
    gameToken > 0xffff_ffff
  ) {
    return { ok: false, code: 'INVALID_GAME_TICKET', message: 'HELLO invalid gameToken' }
  }
  if (typeof charName !== 'string' || charName.trim().length === 0 || charName.length > 15) {
    return { ok: false, code: 'INVALID_CHARACTER_NAME', message: 'HELLO invalid charName' }
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version > 0xffff_ffff) {
    return { ok: false, code: 'GAME_VERSION_MISMATCH', message: 'HELLO invalid version' }
  }
  if (version !== REALM_GAME_PROTOCOL_VERSION_113C) {
    return {
      ok: false,
      code: 'GAME_VERSION_MISMATCH',
      message: `Unsupported client version 0x${version.toString(16)} (expected 0x0d)`,
    }
  }

  return {
    ok: true,
    hello: {
      sessionToken: sessionToken.trim(),
      gameSessionId,
      gameId,
      gameToken: gameToken >>> 0,
      charName,
      version,
    },
  }
}

function parseResumeHelloPayload(
  payload: Uint8Array,
  headerSessionId: Uint8Array,
  headerAckSeq: number,
):
  | { readonly ok: true; readonly hello: RealmGameResumeHelloC2s }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly closeCode: number } {
  let parsed: unknown
  try {
    const text = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString('utf8')
    parsed = JSON.parse(text)
  } catch {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Malformed JSON in resume HELLO payload',
      closeCode: 4002,
    }
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO payload must be a JSON object',
      closeCode: 4002,
    }
  }
  const sessionToken = parsed.sessionToken
  const gameSessionId = parsed.gameSessionId
  const gameId = parsed.gameId
  const charName = parsed.charName
  const version = parsed.version
  const resumeToken = parsed.resumeToken
  const lastAckSeq = parsed.lastAckSeq

  if (typeof sessionToken !== 'string' || sessionToken.trim().length === 0) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Resume HELLO missing sessionToken',
      closeCode: 4001,
    }
  }
  if (typeof gameSessionId !== 'string' || gameSessionId.trim().length === 0) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO missing gameSessionId',
      closeCode: 4002,
    }
  }
  let parsedUuidBytes: Uint8Array
  try {
    parsedUuidBytes = uuidStringToBytes(gameSessionId)
  } catch {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO gameSessionId is not a valid UUID',
      closeCode: 4002,
    }
  }
  if (!realmSessionIdsEqual(parsedUuidBytes, headerSessionId)) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO gameSessionId does not match frame header sessionId',
      closeCode: 4002,
    }
  }
  if (typeof gameId !== 'number' || !Number.isInteger(gameId) || gameId < 1 || gameId > 0xffff) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO invalid gameId',
      closeCode: 4002,
    }
  }
  if (typeof charName !== 'string' || charName.trim().length === 0 || charName.length > 15) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO invalid charName',
      closeCode: 4002,
    }
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version > 0xffff_ffff) {
    return {
      ok: false,
      code: 'GAME_VERSION_MISMATCH',
      message: 'Resume HELLO invalid version',
      closeCode: 4002,
    }
  }
  if (version !== REALM_GAME_PROTOCOL_VERSION_113C) {
    return {
      ok: false,
      code: 'GAME_VERSION_MISMATCH',
      message: `Unsupported client version 0x${version.toString(16)} (expected 0x0d)`,
      closeCode: 4002,
    }
  }
  if (
    typeof resumeToken !== 'string' ||
    resumeToken.trim().length === 0 ||
    resumeToken.length > MAX_RESUME_TOKEN_LENGTH
  ) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO invalid resumeToken',
      closeCode: 4001,
    }
  }
  if (
    typeof lastAckSeq !== 'number' ||
    !Number.isInteger(lastAckSeq) ||
    lastAckSeq < 0 ||
    lastAckSeq > 0xffff_ffff
  ) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO invalid lastAckSeq',
      closeCode: 4002,
    }
  }
  const normalizedLastAckSeq = lastAckSeq >>> 0
  if (headerAckSeq !== 0 && headerAckSeq !== normalizedLastAckSeq) {
    return {
      ok: false,
      code: 'RESUME_INVALID',
      message: 'Resume HELLO frame header ackSeq does not match payload lastAckSeq',
      closeCode: 4002,
    }
  }

  return {
    ok: true,
    hello: {
      sessionToken: sessionToken.trim(),
      gameSessionId,
      gameId,
      charName,
      version,
      resumeToken,
      lastAckSeq: normalizedLastAckSeq,
    },
  }
}

export class GameWsServer {
  private readonly wss: WebSocketServer
  private readonly backend: GameWsBackend
  private readonly logger: RealmLogger
  private readonly helloTimeoutMs: number
  private readonly maxPayloadBytes: number
  private readonly maxOutboundBufferBytes: number
  private readonly sessionResumeGraceMs: number
  private readonly maxResumeBufferFrames: number
  private readonly maxResumeBufferBytes: number
  private readonly allConns = new Set<GameWsConn>()
  private readonly sessionsById = new Map<string, GameWsSession>()
  private readonly expiredSessionIds = new Set<string>()

  constructor(options: GameWsServerOptions) {
    const backend = options.backend ?? options.gameManager
    if (backend === undefined) {
      throw new TypeError('GameWsServer requires options.backend or options.gameManager')
    }
    this.backend = backend
    this.logger = options.logger
    this.helloTimeoutMs = options.helloTimeoutMs
    this.maxPayloadBytes = options.maxPayloadBytes
    this.maxOutboundBufferBytes = options.maxOutboundBufferBytes
    this.sessionResumeGraceMs = options.sessionResumeGraceMs ?? DEFAULT_SESSION_RESUME_GRACE_MS
    this.maxResumeBufferFrames = options.maxResumeBufferFrames ?? DEFAULT_MAX_RESUME_BUFFER_FRAMES
    this.maxResumeBufferBytes = options.maxResumeBufferBytes ?? DEFAULT_MAX_RESUME_BUFFER_BYTES
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: REALM_GAME_FRAME_HEADER_SIZE + options.maxPayloadBytes,
      perMessageDeflate: false,
    })
  }

  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    url: URL,
    clientIp: string,
  ): void {
    const hasQueryToken = hasForbiddenQueryToken(url)

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      // Unconditionally attach an error listener first so mid-handshake resets never crash the daemon (I2).
      ws.on('error', () => {})
      if (hasQueryToken) {
        this.logger.warn('game-ws', 'Rejected /ws/game connection supplying token in query string', {
          ip: clientIp,
        })
        try {
          ws.close(4001, 'Query string token forbidden')
        } catch {
          ws.terminate()
        }
        return
      }
      this.attachConnection(ws, clientIp)
    })
  }

  private recordExpiredSessionId(gameSessionId: string): void {
    if (this.expiredSessionIds.has(gameSessionId)) {
      this.expiredSessionIds.delete(gameSessionId)
    } else if (this.expiredSessionIds.size >= MAX_EXPIRED_SESSION_IDS) {
      const oldest = this.expiredSessionIds.values().next()
      if (!oldest.done) {
        this.expiredSessionIds.delete(oldest.value)
      }
    }
    this.expiredSessionIds.add(gameSessionId)
  }

  private destroySession(session: GameWsSession, recordExpired: boolean): void {
    if (session.destroyed) return
    session.destroyed = true
    if (this.sessionsById.get(session.gameSessionId) === session) {
      this.sessionsById.delete(session.gameSessionId)
    }
    session.retransmitBuffer.clear()
    session.resumeTokenSha256 = null
    session.conn = null
    if (recordExpired && this.sessionResumeGraceMs > 0) {
      this.recordExpiredSessionId(session.gameSessionId)
    }
  }

  private rejectResumeConn(
    conn: GameWsConn,
    sessionIdBytes: Uint8Array,
    code: string,
    message: string,
    closeCode: number,
  ): void {
    this.sendBinaryGuarded(
      conn,
      encodeRealmGameHelloS2c(sessionIdBytes, { ok: false, code, message }),
    )
    this.closeConn(conn, closeCode, code, false, false)
  }

  private attachConnection(ws: WebSocket, ip: string): void {
    const conn: GameWsConn = {
      ws,
      ip,
      authed: false,
      attached: false,
      helloInProgress: false,
      closed: false,
      serverInitiatedClose: false,
      receivedAppClose: false,
      session: null,
      helloTimer: null,
      notifyManagerOnClose: false,
      pendingInboundData: [],
      pendingInboundBytes: 0,
    }
    this.allConns.add(conn)

    conn.helloTimer = setTimeout(() => {
      conn.helloTimer = null
      if (!conn.authed && !conn.closed) {
        this.logger.debug('game-ws', 'Closing /ws/game socket on HELLO timeout', { ip })
        this.closeConn(conn, 4001, 'HELLO timeout', false, true)
      }
    }, this.helloTimeoutMs)

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (conn.closed) return
      if (!isBinary) {
        this.closeConn(conn, 1003, 'Binary frames required on /ws/game', false, true)
        return
      }
      const raw = rawDataToUint8Array(data)
      let frame: RealmGameFrame
      try {
        frame = decodeRealmGameFrame(raw)
      } catch {
        this.closeConn(conn, 4002, 'Malformed realm game frame', false, true)
        return
      }
      if (frame.payload.byteLength > this.maxPayloadBytes) {
        this.closeConn(conn, 1009, 'Frame payload too large', false, true)
        return
      }

      if (!conn.authed) {
        if (conn.helloInProgress || frame.frameType !== RealmGameFrameType.HELLO) {
          this.closeConn(conn, 4002, 'Expected single initial HELLO frame', false, true)
          return
        }
        if ((frame.flags & ~REALM_GAME_FRAME_FLAG_RESUME) !== 0) {
          this.sendBinaryGuarded(
            conn,
            encodeRealmGameHelloS2c(frame.sessionId, {
              ok: false,
              code: 'PROTOCOL_ERROR',
              message: `Unsupported HELLO flags 0x${frame.flags.toString(16)}`,
            }),
          )
          this.closeConn(conn, 4002, 'PROTOCOL_ERROR', false, false)
          return
        }
        if ((frame.flags & REALM_GAME_FRAME_FLAG_RESUME) !== 0) {
          if (this.sessionResumeGraceMs === 0) {
            this.rejectResumeConn(
              conn,
              frame.sessionId,
              'RESUME_EXPIRED',
              'Session resume is disabled on this server',
              4008,
            )
            return
          }
          if (this.backend.isShuttingDown) {
            this.rejectResumeConn(
              conn,
              frame.sessionId,
              'SERVER_FULL',
              'Realm server is shutting down',
              1001,
            )
            return
          }
          const parsedResume = parseResumeHelloPayload(
            frame.payload,
            frame.sessionId,
            frame.ackSeq,
          )
          if (!parsedResume.ok) {
            this.rejectResumeConn(
              conn,
              frame.sessionId,
              parsedResume.code,
              parsedResume.message,
              parsedResume.closeCode,
            )
            return
          }
          conn.helloInProgress = true
          void this.completeResumeHello(conn, frame.sessionId, parsedResume.hello)
          return
        }

        const parsed = parseHelloPayload(frame.payload, frame.sessionId)
        if (!parsed.ok) {
          this.sendBinaryGuarded(
            conn,
            encodeRealmGameHelloS2c(frame.sessionId, {
              ok: false,
              code: parsed.code,
              message: parsed.message,
            }),
          )
          this.closeConn(conn, parsed.code === 'UNAUTHENTICATED' ? 4001 : 4002, parsed.code, false, false)
          return
        }
        conn.helloInProgress = true
        void this.completeHello(conn, frame.sessionId, parsed.hello)
        return
      }

      const session = conn.session
      if (session === null || session.destroyed) {
        this.closeConn(conn, 1000, 'Game session ended', false, false)
        return
      }
      if (!realmSessionIdsEqual(frame.sessionId, session.sessionIdBytes)) {
        this.closeConn(conn, 4002, 'sessionId mismatch', false, true)
        return
      }

      if (frame.frameType === RealmGameFrameType.DATA) {
        if (!isMonotonicRealmGameSeq(session.lastRxSeq, frame.seq)) {
          this.closeConn(conn, 4002, 'Non-monotonic DATA seq', false, true)
          return
        }
        session.lastRxSeq = frame.seq
        if (frame.ackSeq !== 0) {
          session.retransmitBuffer.acknowledge(frame.ackSeq)
        }
        if (frame.payload.byteLength > 0) {
          if (!conn.attached) {
            // Buffer pipelined post-HELLO DATA frames FIFO until worker attach completes (C1).
            if (
              conn.pendingInboundData.length >= MAX_PRE_ATTACH_FRAMES ||
              conn.pendingInboundBytes + frame.payload.byteLength > MAX_PRE_ATTACH_BYTES
            ) {
              this.closeConn(conn, 1008, 'Pre-attach inbound buffer exceeded', false, true)
              return
            }
            conn.pendingInboundData.push(frame.payload)
            conn.pendingInboundBytes += frame.payload.byteLength
            return
          }
          this.backend.forwardClientC2s(session.gameId, session.clientId, frame.payload)
        }
        return
      }

      if (frame.frameType === RealmGameFrameType.ACK) {
        if (frame.ackSeq !== 0) {
          session.retransmitBuffer.acknowledge(frame.ackSeq)
        }
        return
      }

      if (frame.frameType === RealmGameFrameType.CLOSE) {
        conn.receivedAppClose = true
        this.closeConn(conn, 1000, 'Client closed game stream', false, true)
        return
      }

      if (frame.frameType === RealmGameFrameType.CONTROL) {
        this.closeConn(conn, 4002, 'Client may not send CONTROL frames', false, true)
        return
      }

      // Post-handshake HELLO is strictly forbidden.
      this.closeConn(conn, 4002, 'Unexpected HELLO after handshake', false, true)
    })

    ws.on('close', (code: number) => {
      const abnormal =
        !conn.serverInitiatedClose &&
        !conn.receivedAppClose &&
        isGraceEligibleCloseCode(code)
      this.finalizeClosedConn(conn, true, abnormal)
    })
    ws.on('error', (err: Error) => {
      if (isWsProtocolError(err)) {
        conn.serverInitiatedClose = true
        this.finalizeClosedConn(conn, true, false)
        return
      }
      const abnormal = !conn.serverInitiatedClose && !conn.receivedAppClose
      this.finalizeClosedConn(conn, true, abnormal)
    })
  }

  private async completeHello(
    conn: GameWsConn,
    sessionIdBytes: Uint8Array,
    hello: RealmGameHelloC2s,
  ): Promise<void> {
    let accepted: AcceptedGameWsHello | null = null
    try {
      accepted = await this.backend.acceptGameWsHello(hello, conn.ip)
    } catch (err) {
      if (conn.closed) return
      let code = 'GAME_JOIN_FAILED'
      let message = 'Failed to authenticate game session'
      let closeCode = 4002
      if (err instanceof RealmDomainError) {
        code = typeof err.details?.apiCode === 'string' ? err.details.apiCode : err.code
        message = err.message
        closeCode = err.httpStatus === 401 || err.httpStatus === 403 ? 4001 : 4002
      }
      this.sendBinaryGuarded(conn, encodeRealmGameHelloS2c(sessionIdBytes, { ok: false, code, message }))
      this.closeConn(conn, closeCode, code, false, false)
      return
    }

    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) {
      await accepted.cancelBeforeAttach()
      return
    }

    if (conn.helloTimer !== null) {
      clearTimeout(conn.helloTimer)
      conn.helloTimer = null
    }

    const normalizedSid = hello.gameSessionId.toLowerCase()
    const resumeEnabled = this.sessionResumeGraceMs > 0
    const minted = resumeEnabled ? mintResumeToken() : null

    const session: GameWsSession = {
      gameSessionId: normalizedSid,
      sessionIdBytes: new Uint8Array(sessionIdBytes),
      gameId: accepted.gameId,
      clientId: accepted.clientId,
      accountName: accepted.ticket.accountName,
      charName: accepted.ticket.charName,
      wasResumable: resumeEnabled,
      txSeq: 0,
      lastRxSeq: 0,
      retransmitBuffer: new S2cRetransmitBuffer({
        maxFrames: resumeEnabled ? this.maxResumeBufferFrames : 0,
        maxBytes: resumeEnabled ? this.maxResumeBufferBytes : 0,
      }),
      resumeTokenSha256: minted !== null ? minted.sha256 : null,
      lastControl: null,
      controlDirty: false,
      conn,
      destroyed: false,
    }
    this.expiredSessionIds.delete(normalizedSid)
    this.sessionsById.set(normalizedSid, session)

    conn.authed = true
    conn.attached = false
    conn.helloInProgress = false
    conn.session = session

    const helloReply: RealmGameHelloS2c =
      resumeEnabled && minted !== null
        ? {
            ok: true,
            gameId: accepted.gameId,
            resumeToken: minted.token,
            resumeGraceMs: this.sessionResumeGraceMs,
          }
        : {
            ok: true,
            gameId: accepted.gameId,
          }

    // Strictly emit HELLO S2C BEFORE attaching to worker so `[0xAF, 0x01]` arrives as DATA seq=1!
    const helloSent = this.sendBinaryGuarded(
      conn,
      encodeRealmGameHelloS2c(session.sessionIdBytes, helloReply),
    )
    if (!helloSent || conn.closed) {
      this.destroySession(session, false)
      conn.session = null
      await accepted.cancelBeforeAttach()
      return
    }
    conn.notifyManagerOnClose = true

    const sink: GameClientWsSink = {
      sendS2c: (bytes: Uint8Array) => {
        this.sendS2cPayload(session, bytes)
      },
      sendControl: (payload: RealmGameControlPayload) => {
        this.sendControlPayload(session, payload)
      },
      close: (code: number, reason: string, sendCloseFrame = false) => {
        const activeConn = session.conn
        const closeFrameMeta: CloseFrameMeta = {
          sessionIdBytes: session.sessionIdBytes,
          lastRxSeq: session.lastRxSeq,
        }
        this.destroySession(session, session.wasResumable)
        if (activeConn !== null) {
          activeConn.session = null
          this.closeConn(activeConn, code, reason, sendCloseFrame, false, closeFrameMeta)
        }
      },
    }

    try {
      await this.backend.attachGameClient(accepted, sink)
      if (conn.closed) {
        conn.pendingInboundData.length = 0
        conn.pendingInboundBytes = 0
        if (!session.destroyed && session.conn === null) {
          this.destroySession(session, false)
        }
        return
      }
      conn.attached = true
      if (conn.pendingInboundData.length > 0) {
        const queued = conn.pendingInboundData.splice(0, conn.pendingInboundData.length)
        conn.pendingInboundBytes = 0
        for (const payload of queued) {
          if (conn.closed) break
          this.backend.forwardClientC2s(session.gameId, session.clientId, payload)
        }
      }
    } catch (err) {
      conn.pendingInboundData.length = 0
      conn.pendingInboundBytes = 0
      this.destroySession(session, false)
      if (!conn.closed) {
        this.logger.warn('game-ws', 'Failed to attach client to game worker after HELLO', {
          gameId: accepted.gameId,
          clientId: accepted.clientId,
          error: err instanceof Error ? err.message : String(err),
        })
        conn.session = null
        this.closeConn(conn, 1011, 'Failed to attach to game worker', false, false)
      }
    }
  }

  private async completeResumeHello(
    conn: GameWsConn,
    sessionIdBytes: Uint8Array,
    hello: RealmGameResumeHelloC2s,
  ): Promise<void> {
    let authedAccountName: string
    try {
      const authed = await this.backend.authenticateResumeAccount(hello.sessionToken)
      authedAccountName = authed.accountName
    } catch (err) {
      if (conn.closed) return
      let code = 'UNAUTHENTICATED'
      let message = 'Failed to authenticate resume session'
      let closeCode = 4001
      if (err instanceof RealmDomainError) {
        code = typeof err.details?.apiCode === 'string' ? err.details.apiCode : err.code
        message = err.message
        closeCode =
          err.httpStatus === 503
            ? 1001
            : err.httpStatus === 401 || err.httpStatus === 403
              ? 4001
              : 4002
      }
      this.rejectResumeConn(conn, sessionIdBytes, code, message, closeCode)
      return
    }

    // ── SYNCHRONOUS CRITICAL SECTION (ZERO `await`s!) ─────────────────────────
    // Guarantees at-most-one concurrent dual-resume winner via single-threaded event loop
    // atomicity on `resumeTokenSha256` verification + rotation.
    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) {
      return
    }
    if (this.sessionResumeGraceMs === 0) {
      this.rejectResumeConn(
        conn,
        sessionIdBytes,
        'RESUME_EXPIRED',
        'Session resume is disabled on this server',
        4008,
      )
      return
    }
    if (this.backend.isShuttingDown) {
      this.rejectResumeConn(
        conn,
        sessionIdBytes,
        'SERVER_FULL',
        'Realm server is shutting down',
        1001,
      )
      return
    }

    const normalizedSid = hello.gameSessionId.toLowerCase()
    const session = this.sessionsById.get(normalizedSid)
    if (session === undefined || session.destroyed) {
      if (this.expiredSessionIds.has(normalizedSid)) {
        this.rejectResumeConn(
          conn,
          sessionIdBytes,
          'RESUME_EXPIRED',
          'Game session grace window expired or game ended',
          4008,
        )
      } else {
        this.rejectResumeConn(
          conn,
          sessionIdBytes,
          'RESUME_INVALID',
          'Unknown game session',
          4002,
        )
      }
      return
    }

    // Anti-DoS: reject identity/game mismatch WITHOUT mutating `session`.
    if (
      session.gameId !== hello.gameId ||
      canonicalRealmKey(session.accountName) !== canonicalRealmKey(authedAccountName) ||
      canonicalRealmKey(session.charName) !== canonicalRealmKey(hello.charName)
    ) {
      this.rejectResumeConn(
        conn,
        sessionIdBytes,
        'RESUME_INVALID',
        'Resume session identity or game mismatch',
        4001,
      )
      return
    }

    // Anti-DoS: reject unresumable client state WITHOUT mutating `session`.
    if (!this.backend.canResumeClient(session.gameId, session.clientId)) {
      this.rejectResumeConn(
        conn,
        sessionIdBytes,
        'RESUME_EXPIRED',
        'Game session is no longer resumable',
        4008,
      )
      return
    }

    // Anti-DoS: constant-time SHA-256 comparison WITHOUT mutating `session` on mismatch.
    if (!verifyResumeToken(hello.resumeToken, session.resumeTokenSha256)) {
      this.rejectResumeConn(
        conn,
        sessionIdBytes,
        'RESUME_INVALID',
        'Invalid or already-used resume token',
        4001,
      )
      return
    }

    // Authenticated owner verified; verify retransmit slice covers all missed S2C frames.
    const slice = session.retransmitBuffer.getFramesAfter(hello.lastAckSeq)
    if (!slice.ok) {
      session.resumeTokenSha256 = null
      const isOverflow = slice.reason === 'BUFFER_OVERFLOW'
      const code = isOverflow ? 'RESUME_BUFFER_OVERFLOW' : 'RESUME_INVALID'
      const closeCode = isOverflow ? 4009 : 4002
      const message = isOverflow
        ? 'Missed S2C frames were evicted from server retransmit buffer; rejoin from lobby'
        : `Invalid future lastAckSeq ${hello.lastAckSeq} exceeds server seq ${session.txSeq}`
      // Abort grace & tear down session/lock strictly BEFORE sending rejection on `conn`
      // (`conn` is not yet attached to `session.conn`, so it stays open for the rejection reply).
      this.backend.abortClientGrace(session.gameId, session.clientId, code, closeCode)
      this.rejectResumeConn(conn, sessionIdBytes, code, message, closeCode)
      return
    }

    const resumedState = this.backend.markClientResumed(
      session.gameId,
      session.clientId,
      conn.ip,
    )
    if (!resumedState.ok) {
      this.rejectResumeConn(
        conn,
        sessionIdBytes,
        'RESUME_EXPIRED',
        'Game session expired before resume completed',
        4008,
      )
      return
    }

    // Atomically rotate single-use resume token and advance ACK watermark.
    const nextMinted = mintResumeToken()
    session.resumeTokenSha256 = nextMinted.sha256
    session.retransmitBuffer.acknowledge(hello.lastAckSeq)

    // Half-open live takeover: cleanly displace previous socket BEFORE attaching `conn`.
    const prevConn = session.conn
    if (prevConn !== null && prevConn !== conn) {
      prevConn.session = null
      prevConn.serverInitiatedClose = true
      prevConn.notifyManagerOnClose = false
      this.closeConn(prevConn, 4000, 'Session resumed on new connection', false, false)
    }

    if (conn.helloTimer !== null) {
      clearTimeout(conn.helloTimer)
      conn.helloTimer = null
    }
    conn.authed = true
    conn.attached = true
    conn.helloInProgress = false
    conn.notifyManagerOnClose = true
    conn.session = session
    session.conn = conn

    const helloFrame = encodeRealmGameHelloS2c(
      session.sessionIdBytes,
      {
        ok: true,
        gameId: session.gameId,
        resumed: true,
        resumeToken: nextMinted.token,
        resumeGraceMs: this.sessionResumeGraceMs,
        serverSeq: session.txSeq,
        serverAckSeq: session.lastRxSeq,
      },
      {
        flags: REALM_GAME_FRAME_FLAG_RESUME,
        ackSeq: session.lastRxSeq,
      },
    )
    if (!this.sendBinaryGuarded(conn, helloFrame)) {
      return
    }

    // Replay all missed S2C frames in exact ascending seq order without re-buffering or advancing txSeq.
    for (const item of slice.frames) {
      if (!this.sendBinaryGuarded(conn, item.frame)) {
        break
      }
    }

    // Reconcile live authoritative CONTROL (0x05) state whenever pause/sandbox history exists
    // (CONTROL carries seq=0 and is unacked, so toggles sent into a half-open dead socket before
    // RST/takeover 4000 must still be re-emitted on resume; untouched stock rooms emit nothing).
    if (!conn.closed && !session.destroyed && session.conn === conn) {
      const liveControl = {
        paused: resumedState.paused,
        sandbox: resumedState.sandbox,
      }
      const needsControlSync =
        session.controlDirty ||
        session.lastControl !== null ||
        liveControl.paused ||
        liveControl.sandbox
      if (needsControlSync) {
        const ctrlFrame = encodeRealmGameControlS2c(session.sessionIdBytes, liveControl)
        if (this.sendBinaryGuarded(conn, ctrlFrame)) {
          session.lastControl = liveControl
          session.controlDirty = false
        } else {
          session.lastControl = liveControl
          session.controlDirty = true
        }
      }
    }
  }

  private sendControlPayload(session: GameWsSession, payload: RealmGameControlPayload): void {
    if (session.destroyed) return
    const merged = {
      paused: payload.paused ?? session.lastControl?.paused ?? false,
      sandbox: payload.sandbox ?? session.lastControl?.sandbox ?? false,
    }
    session.lastControl = merged
    const activeConn = session.conn
    if (activeConn !== null && !activeConn.closed) {
      const frame = encodeRealmGameControlS2c(session.sessionIdBytes, merged)
      if (this.sendBinaryGuarded(activeConn, frame)) {
        session.controlDirty = false
      } else if (!session.destroyed) {
        session.controlDirty = true
      }
    } else {
      session.controlDirty = true
    }
  }

  private sendS2cPayload(session: GameWsSession, bytes: Uint8Array): void {
    if (session.destroyed || bytes.byteLength === 0) return
    const maxChunk = this.maxPayloadBytes
    for (let off = 0; off < bytes.byteLength; off += maxChunk) {
      if (session.destroyed) return
      const slice =
        off === 0 && bytes.byteLength <= maxChunk
          ? bytes
          : bytes.subarray(off, Math.min(bytes.byteLength, off + maxChunk))
      const nextSeq = nextRealmGameSeq(session.txSeq)
      const frame = encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        flags: 0,
        seq: nextSeq,
        ackSeq: session.lastRxSeq,
        sessionId: session.sessionIdBytes,
        payload: slice,
      })
      session.txSeq = nextSeq
      if (this.sessionResumeGraceMs > 0) {
        session.retransmitBuffer.push(frame, nextSeq)
      }
      const activeConn = session.conn
      if (activeConn !== null && !activeConn.closed) {
        this.sendBinaryGuarded(activeConn, frame)
        // If sendBinaryGuarded entered grace (!session.destroyed && session.conn === null),
        // continue encoding & buffering all trailing chunks in exact contiguous seq order!
        if (session.destroyed) return
      }
    }
  }

  private sendBinaryGuarded(conn: GameWsConn, frame: Uint8Array): boolean {
    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) return false
    if (conn.ws.bufferedAmount + frame.byteLength > this.maxOutboundBufferBytes) {
      this.logger.warn('game-ws', 'Terminating stalled /ws/game socket (outbound buffer overflow)', {
        gameId: conn.session?.gameId ?? null,
        clientId: conn.session?.clientId ?? null,
        bufferedAmount: conn.ws.bufferedAmount,
        limit: this.maxOutboundBufferBytes,
      })
      conn.serverInitiatedClose = true
      try {
        conn.ws.close(1008, 'Outbound buffer limit exceeded')
      } catch {
        // ignore
      }
      conn.ws.terminate()
      this.finalizeClosedConn(conn, true, false)
      return false
    }
    try {
      conn.ws.send(frame)
      return true
    } catch {
      const abnormal = !conn.serverInitiatedClose && !conn.receivedAppClose
      conn.ws.terminate()
      this.finalizeClosedConn(conn, true, abnormal)
      return false
    }
  }

  private closeConn(
    conn: GameWsConn,
    code: number,
    reason: string,
    sendCloseFrame: boolean,
    notifyManager: boolean,
    closeFrameMeta?: CloseFrameMeta,
  ): void {
    if (conn.closed) return
    conn.serverInitiatedClose = true
    const frameMeta: CloseFrameMeta | null =
      closeFrameMeta ??
      (conn.session !== null
        ? { sessionIdBytes: conn.session.sessionIdBytes, lastRxSeq: conn.session.lastRxSeq }
        : null)
    if (
      sendCloseFrame &&
      conn.authed &&
      frameMeta !== null &&
      conn.ws.readyState === WebSocket.OPEN &&
      conn.ws.bufferedAmount < this.maxOutboundBufferBytes
    ) {
      try {
        const closeReasonText = truncateUtf8Bytes(reason, 256)
        const closePayload =
          closeReasonText.length > 0 ? Buffer.from(closeReasonText, 'utf8') : new Uint8Array(0)
        const closeFrame = encodeRealmGameFrame({
          frameType: RealmGameFrameType.CLOSE,
          flags: 0,
          seq: 0,
          ackSeq: frameMeta.lastRxSeq,
          sessionId: frameMeta.sessionIdBytes,
          payload: new Uint8Array(closePayload),
        })
        conn.ws.send(closeFrame)
      } catch {
        // Ignore send failure on closing socket.
      }
    }
    this.finalizeClosedConn(conn, notifyManager, false)
    try {
      if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
        conn.ws.close(code, truncateUtf8Bytes(reason, 123))
      }
    } catch {
      conn.ws.terminate()
    }
  }

  private finalizeClosedConn(conn: GameWsConn, notifyManager: boolean, abnormal: boolean): void {
    if (conn.closed) return
    conn.closed = true
    conn.pendingInboundData.length = 0
    conn.pendingInboundBytes = 0
    if (conn.helloTimer !== null) {
      clearTimeout(conn.helloTimer)
      conn.helloTimer = null
    }
    this.allConns.delete(conn)
    const session = conn.session
    conn.session = null
    if (session !== null && session.conn === conn) {
      session.conn = null
    }
    const shouldNotify = notifyManager && conn.notifyManagerOnClose
    conn.notifyManagerOnClose = false
    if (shouldNotify && session !== null) {
      const enteredGrace = this.backend.handleClientSocketClosed(
        session.gameId,
        session.clientId,
        { abnormal },
      )
      if (!enteredGrace) {
        this.destroySession(session, session.wasResumable)
      }
    }
  }

  get connectionCount(): number {
    return this.allConns.size
  }

  get sessionCount(): number {
    return this.sessionsById.size
  }

  async closeAll(): Promise<void> {
    for (const session of Array.from(this.sessionsById.values())) {
      this.destroySession(session, false)
    }
    this.sessionsById.clear()
    this.expiredSessionIds.clear()
    for (const conn of Array.from(this.allConns)) {
      conn.session = null
      this.closeConn(conn, 1001, 'Server shutting down', false, false)
    }
    await new Promise<void>((resolveClose) => {
      this.wss.close(() => resolveClose())
    })
  }
}
