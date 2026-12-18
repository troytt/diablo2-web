/**
 * `/ws/game` binary-envelope WebSocket handler (`realm-server/game-ws.ts`, SPEC.md §4.1 C & §6.2).
 *
 * Wraps exact unmodified 1.13c D2GS wire bytes inside the 28-byte little-endian outer envelope
 * defined in `src/netproto/realm-api/game-frame.ts`:
 * - `0x01 HELLO`: C2S UTF-8 JSON `{ sessionToken, gameSessionId, gameId, gameToken, charName, version: 0x0D }`
 *   -> S2C UTF-8 JSON `{ ok: true, gameId }` (or `{ ok: false, code, message }` + close)
 * - `0x02 DATA`: raw unmodified 1.13c bytes (server sends `[0xAF, 0x01]` immediately as `seq = 1`)
 * - `0x03 ACK`: updates peer ack watermark (reserved for future reconnect)
 * - `0x04 CLOSE`: graceful close reason
 *
 * Security & backpressure guarantees:
 * - 5s `HELLO` timeout (`4001`), rejects `?token=` query string (`4001`), rejects text frames (`1003`).
 * - Enforces `28 + maxGamePayloadBytes` (default 64 KiB payload) via `ws` `maxPayload` + decoder.
 * - Rejects post-handshake `HELLO`, mismatched `sessionId`, and non-monotonic wrapped u32 `seq` (`4002`).
 * - Enforces outbound `ws.bufferedAmount <= maxWsOutboundBufferBytes` (default 1 MiB) backpressure
 *   kill (`1008` + `terminate()`), triggering clean kernel disconnect + save.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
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
} from '../src/netproto/index.ts'
import { RealmDomainError } from '../src/server-host/index.ts'
import type { AcceptedGameWsHello, GameClientWsSink, GameManager } from './game-manager.ts'
import type { RealmLogger } from './logger.ts'

export interface GameWsServerOptions {
  readonly gameManager: GameManager
  readonly logger: RealmLogger
  readonly helloTimeoutMs: number
  readonly maxPayloadBytes: number
  readonly maxOutboundBufferBytes: number
}

const MAX_PRE_ATTACH_FRAMES = 16
const MAX_PRE_ATTACH_BYTES = 65_536

const FORBIDDEN_QUERY_TOKEN_KEYS = new Set<string>([
  'token',
  'sessiontoken',
  'access_token',
  'auth',
  'authorization',
  'bearer',
])

function hasForbiddenQueryToken(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_QUERY_TOKEN_KEYS.has(key.trim().toLowerCase())) {
      return true
    }
  }
  return false
}

interface GameWsConn {
  readonly ws: WebSocket
  readonly ip: string
  authed: boolean
  attached: boolean
  helloInProgress: boolean
  closed: boolean
  gameId: number | null
  clientId: number | null
  sessionIdBytes: Uint8Array | null
  txSeq: number
  lastRxSeq: number
  peerAckSeq: number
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
): { readonly ok: true; readonly hello: RealmGameHelloC2s } | { readonly ok: false; readonly code: string; readonly message: string } {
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

export class GameWsServer {
  private readonly wss: WebSocketServer
  private readonly gameManager: GameManager
  private readonly logger: RealmLogger
  private readonly helloTimeoutMs: number
  private readonly maxPayloadBytes: number
  private readonly maxOutboundBufferBytes: number
  private readonly allConns = new Set<GameWsConn>()

  constructor(options: GameWsServerOptions) {
    this.gameManager = options.gameManager
    this.logger = options.logger
    this.helloTimeoutMs = options.helloTimeoutMs
    this.maxPayloadBytes = options.maxPayloadBytes
    this.maxOutboundBufferBytes = options.maxOutboundBufferBytes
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

  private attachConnection(ws: WebSocket, ip: string): void {
    const conn: GameWsConn = {
      ws,
      ip,
      authed: false,
      attached: false,
      helloInProgress: false,
      closed: false,
      gameId: null,
      clientId: null,
      sessionIdBytes: null,
      txSeq: 0,
      lastRxSeq: 0,
      peerAckSeq: 0,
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

      if (conn.sessionIdBytes === null || !realmSessionIdsEqual(frame.sessionId, conn.sessionIdBytes)) {
        this.closeConn(conn, 4002, 'sessionId mismatch', false, true)
        return
      }

      if (frame.frameType === RealmGameFrameType.DATA) {
        if (!isMonotonicRealmGameSeq(conn.lastRxSeq, frame.seq)) {
          this.closeConn(conn, 4002, 'Non-monotonic DATA seq', false, true)
          return
        }
        conn.lastRxSeq = frame.seq
        if (frame.ackSeq !== 0 && isMonotonicRealmGameSeq(conn.peerAckSeq, frame.ackSeq)) {
          conn.peerAckSeq = frame.ackSeq
        }
        if (conn.gameId !== null && conn.clientId !== null && frame.payload.byteLength > 0) {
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
          this.gameManager.forwardClientC2s(conn.gameId, conn.clientId, frame.payload)
        }
        return
      }

      if (frame.frameType === RealmGameFrameType.ACK) {
        if (frame.ackSeq !== 0 && isMonotonicRealmGameSeq(conn.peerAckSeq, frame.ackSeq)) {
          conn.peerAckSeq = frame.ackSeq
        }
        return
      }

      if (frame.frameType === RealmGameFrameType.CLOSE) {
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

    ws.on('close', () => {
      this.finalizeClosedConn(conn, true)
    })
    ws.on('error', () => {
      this.finalizeClosedConn(conn, true)
    })
  }

  private async completeHello(
    conn: GameWsConn,
    sessionIdBytes: Uint8Array,
    hello: RealmGameHelloC2s,
  ): Promise<void> {
    let accepted: AcceptedGameWsHello | null = null
    try {
      accepted = await this.gameManager.acceptGameWsHello(hello, conn.ip)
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
    conn.authed = true
    conn.attached = false
    conn.helloInProgress = false
    conn.gameId = accepted.gameId
    conn.clientId = accepted.clientId
    conn.sessionIdBytes = new Uint8Array(sessionIdBytes)

    // Strictly emit HELLO S2C BEFORE attaching to worker so `[0xAF, 0x01]` arrives as DATA seq=1!
    const helloSent = this.sendBinaryGuarded(
      conn,
      encodeRealmGameHelloS2c(conn.sessionIdBytes, { ok: true, gameId: accepted.gameId }),
    )
    if (!helloSent || conn.closed) {
      await accepted.cancelBeforeAttach()
      return
    }
    conn.notifyManagerOnClose = true

    const sink: GameClientWsSink = {
      sendS2c: (bytes: Uint8Array) => {
        this.sendS2cPayload(conn, bytes)
      },
      sendControl: (payload: RealmGameControlPayload) => {
        this.sendControlPayload(conn, payload)
      },
      close: (code: number, reason: string, sendCloseFrame = false) => {
        this.closeConn(conn, code, reason, sendCloseFrame, false)
      },
    }

    try {
      await this.gameManager.attachGameClient(accepted, sink)
      if (conn.closed) {
        conn.pendingInboundData.length = 0
        conn.pendingInboundBytes = 0
        return
      }
      conn.attached = true
      if (conn.pendingInboundData.length > 0) {
        const queued = conn.pendingInboundData.splice(0, conn.pendingInboundData.length)
        conn.pendingInboundBytes = 0
        for (const payload of queued) {
          if (conn.closed) break
          this.gameManager.forwardClientC2s(accepted.gameId, accepted.clientId, payload)
        }
      }
    } catch (err) {
      conn.pendingInboundData.length = 0
      conn.pendingInboundBytes = 0
      if (!conn.closed) {
        this.logger.warn('game-ws', 'Failed to attach client to game worker after HELLO', {
          gameId: accepted.gameId,
          clientId: accepted.clientId,
          error: err instanceof Error ? err.message : String(err),
        })
        this.closeConn(conn, 1011, 'Failed to attach to game worker', false, false)
      }
    }
  }

  private sendControlPayload(conn: GameWsConn, payload: RealmGameControlPayload): void {
    if (conn.closed || conn.sessionIdBytes === null) return
    const frame = encodeRealmGameControlS2c(conn.sessionIdBytes, payload)
    this.sendBinaryGuarded(conn, frame)
  }

  private sendS2cPayload(conn: GameWsConn, bytes: Uint8Array): void {
    if (conn.closed || conn.sessionIdBytes === null || bytes.byteLength === 0) return
    const maxChunk = this.maxPayloadBytes
    for (let off = 0; off < bytes.byteLength; off += maxChunk) {
      if (conn.closed) return
      const slice =
        off === 0 && bytes.byteLength <= maxChunk
          ? bytes
          : bytes.subarray(off, Math.min(bytes.byteLength, off + maxChunk))
      const nextSeq = nextRealmGameSeq(conn.txSeq)
      const frame = encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        flags: 0,
        seq: nextSeq,
        ackSeq: conn.lastRxSeq,
        sessionId: conn.sessionIdBytes,
        payload: slice,
      })
      if (!this.sendBinaryGuarded(conn, frame)) {
        return
      }
      conn.txSeq = nextSeq
    }
  }

  private sendBinaryGuarded(conn: GameWsConn, frame: Uint8Array): boolean {
    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) return false
    if (conn.ws.bufferedAmount + frame.byteLength > this.maxOutboundBufferBytes) {
      this.logger.warn('game-ws', 'Terminating stalled /ws/game socket (outbound buffer overflow)', {
        gameId: conn.gameId,
        clientId: conn.clientId,
        bufferedAmount: conn.ws.bufferedAmount,
        limit: this.maxOutboundBufferBytes,
      })
      try {
        conn.ws.close(1008, 'Outbound buffer limit exceeded')
      } catch {
        // ignore
      }
      conn.ws.terminate()
      this.finalizeClosedConn(conn, true)
      return false
    }
    try {
      conn.ws.send(frame)
      return true
    } catch {
      conn.ws.terminate()
      this.finalizeClosedConn(conn, true)
      return false
    }
  }

  private closeConn(
    conn: GameWsConn,
    code: number,
    reason: string,
    sendCloseFrame: boolean,
    notifyManager: boolean,
  ): void {
    if (conn.closed) return
    if (
      sendCloseFrame &&
      conn.authed &&
      conn.sessionIdBytes !== null &&
      conn.ws.readyState === WebSocket.OPEN &&
      conn.ws.bufferedAmount < this.maxOutboundBufferBytes
    ) {
      try {
        const closePayload = reason.length > 0 ? Buffer.from(reason.slice(0, 256), 'utf8') : new Uint8Array(0)
        const closeFrame = encodeRealmGameFrame({
          frameType: RealmGameFrameType.CLOSE,
          flags: 0,
          seq: 0,
          ackSeq: conn.lastRxSeq,
          sessionId: conn.sessionIdBytes,
          payload: new Uint8Array(closePayload),
        })
        conn.ws.send(closeFrame)
      } catch {
        // Ignore send failure on closing socket.
      }
    }
    this.finalizeClosedConn(conn, notifyManager)
    try {
      if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
        conn.ws.close(code, reason.slice(0, 120))
      }
    } catch {
      conn.ws.terminate()
    }
  }

  private finalizeClosedConn(conn: GameWsConn, notifyManager: boolean): void {
    if (conn.closed) return
    conn.closed = true
    conn.pendingInboundData.length = 0
    conn.pendingInboundBytes = 0
    if (conn.helloTimer !== null) {
      clearTimeout(conn.helloTimer)
      conn.helloTimer = null
    }
    this.allConns.delete(conn)
    const shouldNotify = notifyManager && conn.notifyManagerOnClose
    conn.notifyManagerOnClose = false
    if (shouldNotify && conn.gameId !== null && conn.clientId !== null) {
      this.gameManager.handleClientSocketClosed(conn.gameId, conn.clientId)
    }
  }

  get connectionCount(): number {
    return this.allConns.size
  }

  async closeAll(): Promise<void> {
    for (const conn of Array.from(this.allConns)) {
      this.closeConn(conn, 1001, 'Server shutting down', false, false)
    }
    await new Promise<void>((resolveClose) => {
      this.wss.close(() => resolveClose())
    })
  }
}
