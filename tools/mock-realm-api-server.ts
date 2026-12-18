#!/usr/bin/env npx tsx
/**
 * Standalone Mock Realm API Server (Phase 3 verification harness).
 *
 * Self-contained Node HTTP + RFC 6455 WebSocket server using ONLY Node built-ins (no `ws` npm dep),
 * serving:
 * - `/api/v1/*` JSON endpoints (SPEC §4.1 A) with configurable CORS allowlist
 * - `/ws/chat` JSON WebSocket with strict first-frame `{ type: 'auth', token }` auth (5s timeout)
 * - `/ws/game` 28-byte binary framing (`HELLO` + `DATA`) bridging unmodified 1.13c D2GS bytes
 *   directly into `D2gsKernelBridge113c` (`[0xAF, 0x01] -> 0x68 -> 0x01/0x00/0x02 -> 0x6B -> town`)
 *
 * Usage:
 *   npx tsx tools/mock-realm-api-server.ts --port=8787 --host=127.0.0.1
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  REALM_GAME_FRAME_MAX_PAYLOAD,
  REALM_GAME_PROTOCOL_VERSION_113C,
  RealmGameFrameType,
  TypedEmitter,
  decodeRealmGameFrame,
  encodeRealmGameFrame,
  encodeRealmGameHelloS2c,
  isMonotonicRealmGameSeq,
  nextRealmGameSeq,
  realmSessionIdsEqual,
  serializeRealmCharacterSummary,
  uuidStringToBytes,
  type ByteStream,
  type CharClassId,
  type CharSummary,
  type ChatEvent,
  type CloseReason,
  type GameInfoDetail,
  type GameListEntry,
  type LocalDrlgBundleData,
  type RealmAccountInfo,
  type RealmChatC2sMessage,
  type RealmChatS2cMessage,
  type RealmGameHelloC2s,
  type RealmInfo,
  type RealmLadderEntry,
  type RealmLadderMode,
} from '../src/netproto/index.ts'
import {
  D2GS_KERNEL_FRAME_MS_113C,
  D2gsKernelBridge113c,
} from '../src/server-host/index.ts'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_HTTP_BODY_BYTES = 64 * 1024
const MAX_WS_FRAME_BYTES = 256 * 1024
const DEFAULT_CHAT_AUTH_TIMEOUT_MS = 5_000
const DEFAULT_GAME_HELLO_TIMEOUT_MS = 5_000
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_TICKET_TTL_MS = 60_000
const DEFAULT_CORS_ORIGINS: readonly string[] = [
  'http://localhost:8080',
  'http://127.0.0.1:8080',
]

function isValidRfc6455CloseCode(code: number): boolean {
  if (!Number.isInteger(code) || code < 1000 || code >= 5000) return false
  if (code === 1004 || code === 1005 || code === 1006 || code === 1015) return false
  if (code >= 1016 && code <= 2999) return false
  return true
}

function truncateUtf8Buffer(text: string, maxBytes: number): Buffer {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return buf
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end--
  }
  return buf.subarray(0, end)
}

function formatHostForUrlBase(host: string): string {
  const trimmed = host.trim()
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`
  }
  return trimmed
}

function parseRequestUrl(req: IncomingMessage, host: string): URL | null {
  try {
    return new URL(req.url ?? '/', `http://${formatHostForUrlBase(host)}`)
  } catch {
    return null
  }
}

function safeDecodePathParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

// ─── Minimal RFC 6455 WebSocket Connection (Node built-ins only) ─────────────

class MinimalWsConn {
  private readonly socket: Duplex
  private readonly initialHead: Buffer
  private rxBuf: Buffer = Buffer.alloc(0)
  private fragOpcode: number | null = null
  private fragChunks: Buffer[] = []
  private fragBytes = 0
  private started = false
  private closed = false

  onText: ((text: string) => void) | null = null
  onBinary: ((bytes: Uint8Array) => void) | null = null
  onClose: ((code: number, reason: string) => void) | null = null

  constructor(socket: Duplex, initialHead: Buffer) {
    this.socket = socket
    this.initialHead = initialHead.length > 0 ? Buffer.from(initialHead) : Buffer.alloc(0)
    // Pause until start() is invoked after route handlers register callbacks.
    socket.pause()
  }

  start(): void {
    if (this.started || this.closed) return
    this.started = true
    this.socket.on('data', (chunk: Buffer) => {
      if (this.closed) return
      this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk])
      this.drainFrames()
    })
    this.socket.on('close', () => {
      this.markClosed(1006, '')
    })
    this.socket.on('error', () => {
      this.markClosed(1006, 'socket error')
    })
    if (this.initialHead.length > 0) {
      this.rxBuf = this.initialHead
      this.drainFrames()
    }
    if (!this.closed && !this.socket.destroyed) {
      this.socket.resume()
    }
  }

  get isClosed(): boolean {
    return this.closed
  }

  sendText(text: string): void {
    this.sendRawFrame(0x01, Buffer.from(text, 'utf8'))
  }

  sendBinary(bytes: Uint8Array): void {
    this.sendRawFrame(0x02, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    const wireCode = isValidRfc6455CloseCode(code) ? code : 1000
    const reasonBuf = truncateUtf8Buffer(reason, 123)
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
    payload.writeUInt16BE(wireCode & 0xffff, 0)
    reasonBuf.copy(payload, 2)
    try {
      this.sendRawFrame(0x08, payload)
    } catch {
      // ignore write failure on closing socket
    }
    this.markClosed(wireCode, reasonBuf.toString('utf8'))
    try {
      this.socket.end()
    } catch {
      // ignore
    }
  }

  destroy(): void {
    this.markClosed(1001, 'destroyed')
    if (!this.socket.destroyed) {
      this.socket.destroy()
    }
  }

  private sendRawFrame(opcode: number, payload: Buffer): void {
    if (this.closed || this.socket.destroyed) return
    const len = payload.length
    let header: Buffer
    if (len < 126) {
      header = Buffer.allocUnsafe(2)
      header[0] = 0x80 | (opcode & 0x0f)
      header[1] = len
    } else if (len < 65_536) {
      header = Buffer.allocUnsafe(4)
      header[0] = 0x80 | (opcode & 0x0f)
      header[1] = 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.allocUnsafe(10)
      header[0] = 0x80 | (opcode & 0x0f)
      header[1] = 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    this.socket.write(Buffer.concat([header, payload]))
  }

  private drainFrames(): void {
    while (!this.closed && this.rxBuf.length >= 2) {
      const b0 = this.rxBuf[0]!
      const b1 = this.rxBuf[1]!
      if ((b0 & 0x70) !== 0) {
        this.close(1002, 'Non-zero RSV bits are not negotiated')
        return
      }
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const isControl = (opcode & 0x08) !== 0
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (isControl && (!fin || payloadLen > 125)) {
        this.close(1002, 'Control frames must be unfragmented and <= 125 bytes')
        return
      }

      if (payloadLen === 126) {
        if (this.rxBuf.length < offset + 2) return
        payloadLen = this.rxBuf.readUInt16BE(offset)
        offset += 2
      } else if (payloadLen === 127) {
        if (this.rxBuf.length < offset + 8) return
        const bigLen = this.rxBuf.readBigUInt64BE(offset)
        if (bigLen > BigInt(MAX_WS_FRAME_BYTES)) {
          this.close(1009, 'Message too big')
          return
        }
        payloadLen = Number(bigLen)
        offset += 8
      }

      if (payloadLen > MAX_WS_FRAME_BYTES) {
        this.close(1009, 'Message too big')
        return
      }
      if (!masked) {
        this.close(1002, 'Client frames must be masked')
        return
      }
      const totalLen = offset + 4 + payloadLen
      if (this.rxBuf.length < totalLen) return

      const mask0 = this.rxBuf[offset]!
      const mask1 = this.rxBuf[offset + 1]!
      const mask2 = this.rxBuf[offset + 2]!
      const mask3 = this.rxBuf[offset + 3]!
      offset += 4

      const payload = Buffer.allocUnsafe(payloadLen)
      const mask = [mask0, mask1, mask2, mask3] as const
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = this.rxBuf[offset + i]! ^ mask[i & 3]!
      }
      this.rxBuf = totalLen === this.rxBuf.length ? Buffer.alloc(0) : this.rxBuf.subarray(totalLen)

      if (opcode === 0x08) {
        if (payload.length === 1) {
          this.close(1002, 'Invalid 1-byte close payload')
          return
        }
        if (payload.length >= 2) {
          const closeCode = payload.readUInt16BE(0)
          if (!isValidRfc6455CloseCode(closeCode)) {
            this.close(1002, 'Invalid close status code')
            return
          }
          const closeReason = payload.length > 2 ? payload.subarray(2).toString('utf8') : ''
          this.close(closeCode, closeReason)
          return
        }
        this.close(1000, '')
        return
      }
      if (opcode === 0x09) {
        this.sendRawFrame(0x0a, payload)
        continue
      }
      if (opcode === 0x0a) {
        continue
      }

      if (opcode === 0x01 || opcode === 0x02) {
        if (this.fragOpcode !== null) {
          this.close(1002, 'Unexpected new message before continuation finished')
          return
        }
        if (fin) {
          this.dispatchMessage(opcode, payload)
        } else {
          this.fragOpcode = opcode
          this.fragChunks = [payload]
          this.fragBytes = payload.length
        }
        continue
      }

      if (opcode === 0x00) {
        if (this.fragOpcode === null) {
          this.close(1002, 'Unexpected continuation frame')
          return
        }
        this.fragBytes += payload.length
        if (this.fragBytes > MAX_WS_FRAME_BYTES) {
          this.close(1009, 'Fragmented message too big')
          return
        }
        this.fragChunks.push(payload)
        if (fin) {
          const fullOpcode = this.fragOpcode
          const fullPayload = Buffer.concat(this.fragChunks)
          this.fragOpcode = null
          this.fragChunks = []
          this.fragBytes = 0
          this.dispatchMessage(fullOpcode, fullPayload)
        }
        continue
      }

      this.close(1002, `Unsupported opcode ${opcode}`)
      return
    }
  }

  private dispatchMessage(opcode: number, payload: Buffer): void {
    try {
      if (opcode === 0x01) {
        this.onText?.(payload.toString('utf8'))
      } else if (opcode === 0x02) {
        this.onBinary?.(new Uint8Array(payload))
      }
    } catch {
      this.close(1011, 'Internal server error')
    }
  }

  private markClosed(code: number, reason: string): void {
    if (this.closed) return
    this.closed = true
    this.rxBuf = Buffer.alloc(0)
    this.fragChunks = []
    this.fragBytes = 0
    const cb = this.onClose
    this.onText = null
    this.onBinary = null
    this.onClose = null
    cb?.(code, reason)
  }
}

function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): MinimalWsConn | null {
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase()
  const key = req.headers['sec-websocket-key']
  const version = String(req.headers['sec-websocket-version'] ?? '').trim()
  if (version !== '13') {
    socket.write(
      'HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\nConnection: close\r\n\r\n',
    )
    socket.destroy()
    return null
  }
  if (upgrade !== 'websocket' || typeof key !== 'string' || key.length === 0) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return null
  }
  const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'),
  )
  return new MinimalWsConn(socket, head)
}

// ─── Server-Side ByteStream Wrapper for `/ws/game` ───────────────────────────

class MockServerGameByteStream implements ByteStream {
  readonly label: string
  private readonly ws: MinimalWsConn
  private readonly sessionId: Uint8Array
  private readonly dataEmitter = new TypedEmitter<Uint8Array>()
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private txSeq = 0
  private lastRxSeq = 0
  private closed = false

  constructor(ws: MinimalWsConn, sessionId: Uint8Array, label: string) {
    this.ws = ws
    this.sessionId = new Uint8Array(sessionId)
    this.label = label
  }

  pushClientFrame(raw: Uint8Array): void {
    if (this.closed) return
    let frame
    try {
      frame = decodeRealmGameFrame(raw)
    } catch {
      this.close({ kind: 'error', error: new Error('Malformed realm game frame') })
      return
    }
    if (!realmSessionIdsEqual(frame.sessionId, this.sessionId)) {
      this.close({ kind: 'error', error: new Error('sessionId mismatch') })
      return
    }
    if (frame.frameType === RealmGameFrameType.DATA) {
      if (!isMonotonicRealmGameSeq(this.lastRxSeq, frame.seq)) {
        this.close({ kind: 'error', error: new Error('Non-monotonic client DATA seq') })
        return
      }
      this.lastRxSeq = frame.seq
      this.dataEmitter.emit(frame.payload)
    } else if (frame.frameType === RealmGameFrameType.ACK) {
      // Reserved for future reconnect ack
    } else if (frame.frameType === RealmGameFrameType.CLOSE) {
      this.close({ kind: 'remote', code: 1000 })
    } else if (frame.frameType === RealmGameFrameType.HELLO) {
      this.close({ kind: 'error', error: new Error('Unexpected duplicate HELLO frame') })
    }
  }

  notifySocketClosed(code: number, reason: string): void {
    if (this.closed) return
    this.closed = true
    this.closeEmitter.emit({ kind: 'remote', code, ...(reason ? { reason } : {}) })
    this.dataEmitter.clear()
    this.closeEmitter.clear()
  }

  write(bytes: Uint8Array): void {
    if (this.closed || this.ws.isClosed) return
    for (let off = 0; off < bytes.byteLength; off += REALM_GAME_FRAME_MAX_PAYLOAD) {
      const slice = bytes.subarray(
        off,
        Math.min(bytes.byteLength, off + REALM_GAME_FRAME_MAX_PAYLOAD),
      )
      this.txSeq = nextRealmGameSeq(this.txSeq)
      const frame = encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        flags: 0,
        seq: this.txSeq,
        ackSeq: this.lastRxSeq,
        sessionId: this.sessionId,
        payload: slice,
      })
      this.ws.sendBinary(frame)
    }
  }

  close(codeOrReason?: number | string | CloseReason): void {
    if (this.closed) return
    this.closed = true
    const reason: CloseReason =
      typeof codeOrReason === 'object' && codeOrReason !== null
        ? codeOrReason
        : typeof codeOrReason === 'number'
          ? { kind: 'local', code: codeOrReason }
          : typeof codeOrReason === 'string'
            ? { kind: 'local', reason: codeOrReason }
            : { kind: 'local' }
    const wireCode = reason.kind === 'error' ? 4002 : 1000
    if (!this.ws.isClosed) {
      try {
        this.ws.sendBinary(
          encodeRealmGameFrame({
            frameType: RealmGameFrameType.CLOSE,
            flags: 0,
            seq: 0,
            ackSeq: this.lastRxSeq,
            sessionId: this.sessionId,
          }),
        )
      } catch {
        // ignore
      }
      this.ws.close(wireCode)
    }
    this.closeEmitter.emit(reason)
    this.dataEmitter.clear()
    this.closeEmitter.clear()
  }

  onData(cb: (chunk: Uint8Array) => void): () => void {
    return this.dataEmitter.on(cb)
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    return this.closeEmitter.on(cb)
  }
}

// ─── Domain State & Public Options ───────────────────────────────────────────

export interface MockRealmSeedAccount {
  readonly username: string
  readonly password: string
  readonly characters?:
    | readonly {
        readonly name: string
        readonly classId: CharClassId
        readonly level?: number | undefined
        readonly experience?: number | undefined
        readonly expansion?: boolean | undefined
        readonly hardcore?: boolean | undefined
        readonly ladder?: boolean | undefined
      }[]
    | undefined
}

export interface StartMockRealmApiServerOptions {
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly corsAllowedOrigins?: readonly string[] | undefined
  readonly realmTitle?: string | undefined
  readonly realmDescription?: string | undefined
  readonly chatAuthTimeoutMs?: number | undefined
  readonly gameHelloTimeoutMs?: number | undefined
  readonly loadDrlgBundle?: boolean | undefined
  readonly drlgBundleData?: LocalDrlgBundleData | undefined
  readonly seedAccounts?: readonly MockRealmSeedAccount[] | undefined
}

export interface MockRealmApiServerHandle {
  readonly server: Server
  readonly host: string
  readonly port: number
  readonly baseUrl: string
  readonly wsChatUrl: string
  readonly wsGameUrl: string
  readonly activeSessionCount: () => number
  close(): Promise<void>
}

interface StoredAccount {
  readonly id: string
  readonly username: string
  readonly password: string
  readonly createdAt: number
}

interface StoredSession {
  readonly token: string
  readonly username: string
  readonly expiresAt: number
  selectedChar: string | null
}

interface StoredCharacter {
  readonly owner: string
  summary: CharSummary
  experience: number
}

interface StoredGame {
  readonly gameId: number
  readonly name: string
  readonly password: string
  readonly description: string
  readonly difficulty: 0 | 1 | 2
  readonly maxPlayers: number
  readonly levelDiff: number
  readonly creatorLevel: number
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly createdAt: number
  readonly players: Map<
    string,
    { readonly name: string; readonly charClass: CharClassId; readonly level: number }
  >
  bridge: D2gsKernelBridge113c | null
  tickTimer: ReturnType<typeof setInterval> | null
}

interface StoredJoinTicket {
  readonly gameSessionId: string
  readonly gameId: number
  readonly gameName: string
  readonly gameToken: number
  readonly sessionToken: string
  readonly charName: string
  readonly charClass: CharClassId
  readonly expiresAt: number
}

interface ChatClient {
  readonly ws: MinimalWsConn
  readonly token: string
  readonly username: string
  channel: string
}

const ACCOUNT_NAME_RE = /^[A-Za-z0-9_.\-]{2,15}$/
/** 1.13c character name check (`D2Game.dll:0x6FC4A110`): 1..15 ASCII letters, at most one `'`, `-`, or `_` not first/last. */
const CHAR_NAME_RE = /^(?=.{1,15}$)[A-Za-z]+(?:['_-][A-Za-z]+)?$/

function computeGameListStatusFlags(game: StoredGame): number {
  let flags = 0x0000_0004
  if (game.hardcore) flags |= 0x0000_0800
  flags |= (game.difficulty & 0x03) << 12
  if (game.expansion) flags |= 0x0010_0000
  if (game.ladder) flags |= 0x0020_0000
  return flags >>> 0
}

function buildDefaultCharSummary(input: {
  readonly name: string
  readonly classId: CharClassId
  readonly level?: number | undefined
  readonly expansion?: boolean | undefined
  readonly hardcore?: boolean | undefined
  readonly ladder?: boolean | undefined
}): CharSummary {
  const equipmentGraphics = new Uint8Array([0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01])
  const rawStatString = new Uint8Array(33)
  rawStatString[0] = 0x84
  rawStatString[1] = 0x80
  rawStatString[13] = (input.classId + 1) & 0xff
  rawStatString[25] = Math.max(1, Math.min(99, input.level ?? 1))
  let flags = 0x01
  if (input.hardcore) flags |= 0x04
  if (input.expansion !== false) flags |= 0x20
  if (input.ladder) flags |= 0x40
  rawStatString[26] = flags
  return {
    name: input.name,
    charClass: input.classId,
    level: Math.max(1, Math.min(99, input.level ?? 1)),
    hardcore: Boolean(input.hardcore),
    dead: false,
    expansion: input.expansion !== false,
    ladder: Boolean(input.ladder),
    act: 1,
    difficulty: 0,
    progression: 0,
    expiresAt: Math.floor((Date.now() + 90 * 24 * 60 * 60 * 1000) / 1000),
    equipmentGraphics,
    rawStatString,
  }
}

function tryLoadDefaultDrlgBundle(): LocalDrlgBundleData | undefined {
  const here = dirname(fileURLToPath(import.meta.url))
  const tilesDir = resolve(here, '..', 'public', 'act-packs', 'tiles')
  const manifestPath = resolve(tilesDir, 'drlg-bundle.json')
  const binPath = resolve(tilesDir, 'drlg-bundle.bin')
  if (!existsSync(manifestPath) || !existsSync(binPath)) return undefined
  const manifestJson = readFileSync(manifestPath, 'utf8')
  const binBuf = readFileSync(binPath)
  return {
    manifestJson,
    binData: new Uint8Array(binBuf),
  }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      rejectBody(err)
    }

    const succeed = (val: Record<string, unknown>): void => {
      if (settled) return
      settled = true
      resolveBody(val)
    }

    const contentLengthHeader = req.headers['content-length']
    if (typeof contentLengthHeader === 'string') {
      const declared = Number(contentLengthHeader)
      if (Number.isFinite(declared) && declared > MAX_HTTP_BODY_BYTES) {
        req.pause()
        fail(new Error('PAYLOAD_TOO_LARGE'))
        return
      }
    }

    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_HTTP_BODY_BYTES) {
        req.pause()
        fail(new Error('PAYLOAD_TOO_LARGE'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      if (chunks.length === 0) {
        succeed({})
        return
      }
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        succeed({})
        return
      }
      try {
        const parsed: unknown = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          fail(new Error('INVALID_JSON'))
          return
        }
        succeed(parsed as Record<string, unknown>)
      } catch {
        fail(new Error('INVALID_JSON'))
      }
    })
    req.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))))
  })
}

export async function startMockRealmApiServer(
  options: StartMockRealmApiServerOptions = {},
): Promise<MockRealmApiServerHandle> {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 0
  const corsAllowlist = new Set<string>(options.corsAllowedOrigins ?? DEFAULT_CORS_ORIGINS)
  const chatAuthTimeoutMs = options.chatAuthTimeoutMs ?? DEFAULT_CHAT_AUTH_TIMEOUT_MS
  const gameHelloTimeoutMs = options.gameHelloTimeoutMs ?? DEFAULT_GAME_HELLO_TIMEOUT_MS
  const realms: readonly RealmInfo[] = [
    {
      id: 1,
      title: options.realmTitle ?? 'Sanctuary',
      description: options.realmDescription ?? 'Mock 1.13c Realm Server',
    },
  ]
  const drlgBundleData =
    options.drlgBundleData ?? (options.loadDrlgBundle ? tryLoadDefaultDrlgBundle() : undefined)

  const accounts = new Map<string, StoredAccount>()
  const sessions = new Map<string, StoredSession>()
  const characters = new Map<string, StoredCharacter>()
  const games = new Map<string, StoredGame>()
  const joinTickets = new Map<string, StoredJoinTicket>()
  const activeInGameChars = new Set<string>()
  const chatClients = new Set<ChatClient>()
  const openSockets = new Set<MinimalWsConn>()
  let nextGameId = 1

  if (options.seedAccounts) {
    for (const seed of options.seedAccounts) {
      const key = seed.username.toLowerCase()
      accounts.set(key, {
        id: randomUUID(),
        username: seed.username,
        password: seed.password,
        createdAt: Date.now(),
      })
      for (const ch of seed.characters ?? []) {
        characters.set(ch.name.toLowerCase(), {
          owner: key,
          summary: buildDefaultCharSummary(ch),
          experience: ch.experience ?? (ch.level ?? 1) * 1000,
        })
      }
    }
  }

  function applyCors(req: IncomingMessage, res: ServerResponse): void {
    if (corsAllowlist.size > 0) {
      res.setHeader('Vary', 'Origin')
    }
    const origin = req.headers.origin
    if (typeof origin === 'string' && corsAllowlist.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
      res.setHeader('Access-Control-Max-Age', '600')
    }
  }

  function sendJson(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    body: object,
    opts?: { readonly closeConnection?: boolean | undefined },
  ): void {
    if (res.headersSent || res.writableEnded) return
    applyCors(req, res)
    const encoded = Buffer.from(JSON.stringify(body), 'utf8')
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(encoded.length),
    }
    if (opts?.closeConnection) {
      headers.Connection = 'close'
    }
    res.writeHead(status, headers)
    if (opts?.closeConnection) {
      res.end(encoded, () => {
        if (!req.socket.destroyed) req.socket.destroy()
      })
    } else {
      res.end(encoded)
    }
  }

  function sendErr(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    code: string,
    message: string,
    opts?: { readonly closeConnection?: boolean | undefined },
  ): void {
    sendJson(req, res, status, { ok: false, code, message }, opts)
  }

  function requireBearer(req: IncomingMessage, res: ServerResponse): StoredSession | null {
    const auth = req.headers.authorization
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      sendErr(req, res, 401, 'UNAUTHENTICATED', 'Missing bearer token')
      return null
    }
    const token = auth.slice(7).trim()
    const sess = sessions.get(token)
    if (!sess || sess.expiresAt <= Date.now()) {
      sessions.delete(token)
      sendErr(req, res, 401, 'SESSION_EXPIRED', 'Session expired or invalid')
      return null
    }
    return sess
  }

  function revokeSessionResources(token: string): void {
    sessions.delete(token)
    for (const [ticketId, ticket] of joinTickets.entries()) {
      if (ticket.sessionToken === token) {
        joinTickets.delete(ticketId)
      }
    }
    for (const client of [...chatClients]) {
      if (client.token === token) {
        client.ws.close(4001, 'LOGGED_OUT')
      }
    }
  }

  function listAccountCharacters(username: string): StoredCharacter[] {
    const owner = username.toLowerCase()
    const out: StoredCharacter[] = []
    for (const ch of characters.values()) {
      if (ch.owner === owner) out.push(ch)
    }
    return out
  }

  function sendChatJson(ws: MinimalWsConn, msg: RealmChatS2cMessage): void {
    ws.sendText(JSON.stringify(msg))
  }

  function broadcastToChannel(channel: string, event: ChatEvent): void {
    const lower = channel.toLowerCase()
    for (const client of chatClients) {
      if (client.channel.toLowerCase() === lower) {
        sendChatJson(client.ws, { type: 'chat_event', event })
      }
    }
  }

  function stopGameBridgeIfEmpty(game: StoredGame): void {
    if (game.players.size === 0 && game.tickTimer !== null) {
      clearInterval(game.tickTimer)
      game.tickTimer = null
    }
  }

  function ensureGameBridge(game: StoredGame): D2gsKernelBridge113c {
    if (!game.bridge) {
      const seed = ((game.gameId * 0x2654_4357) ^ 0x1357_9bdf) >>> 0 || 1
      game.bridge = new D2gsKernelBridge113c({
        initSeed: seed,
        objectSeed: ((seed ^ 0x9e37_79b9) >>> 0) || 1,
        difficulty: game.difficulty,
        expansion: game.expansion,
        hardcore: game.hardcore,
        ladder: game.ladder,
        act: 0,
        areaId: 1,
        ...(drlgBundleData !== undefined ? { drlgBundleData } : {}),
      })
    }
    if (game.tickTimer === null) {
      const bridge = game.bridge
      const timer = setInterval(() => {
        try {
          bridge.stepFrame()
        } catch {
          // Keep mock server resilient during shutdown.
        }
      }, D2GS_KERNEL_FRAME_MS_113C)
      timer.unref?.()
      game.tickTimer = timer
    }
    return game.bridge
  }

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase()
    const url = parseRequestUrl(req, host)
    if (!url) {
      sendErr(req, res, 400, 'BAD_REQUEST', 'Malformed request URL')
      return
    }
    const path = url.pathname

    if (method === 'OPTIONS' && path.startsWith('/api/v1/')) {
      applyCors(req, res)
      res.writeHead(204)
      res.end()
      return
    }

    if (method === 'GET' && path === '/api/v1/health') {
      sendJson(req, res, 200, { ok: true, status: 'ok', version: '1.13c' })
      return
    }

    if (method === 'POST' && path === '/api/v1/auth/register') {
      const body = await readJsonBody(req)
      const username = typeof body.username === 'string' ? body.username.trim() : ''
      const password = typeof body.password === 'string' ? body.password : ''
      if (username.length < 2) {
        sendErr(req, res, 400, 'ACCOUNT_TOO_SHORT', 'Account name is too short')
        return
      }
      if (!ACCOUNT_NAME_RE.test(username)) {
        sendErr(req, res, 400, 'INVALID_ACCOUNT_NAME', 'Invalid account name')
        return
      }
      if (password.length < 1) {
        sendErr(req, res, 400, 'INVALID_PASSWORD', 'Password is required')
        return
      }
      const key = username.toLowerCase()
      if (accounts.has(key)) {
        sendErr(req, res, 409, 'ACCOUNT_ALREADY_EXISTS', 'That account name already exists')
        return
      }
      const created: StoredAccount = {
        id: randomUUID(),
        username,
        password,
        createdAt: Date.now(),
      }
      accounts.set(key, created)
      const accountInfo: RealmAccountInfo = {
        id: created.id,
        username: created.username,
        createdAt: created.createdAt,
      }
      // Strictly NO sessionToken minted on register (SPEC §4.1 A).
      sendJson(req, res, 201, { ok: true, account: accountInfo })
      return
    }

    if (method === 'POST' && path === '/api/v1/auth/login') {
      const body = await readJsonBody(req)
      const username = typeof body.username === 'string' ? body.username.trim() : ''
      const password = typeof body.password === 'string' ? body.password : ''
      const acc = accounts.get(username.toLowerCase())
      if (!acc) {
        sendErr(req, res, 401, 'ACCOUNT_NOT_FOUND', 'That account does not exist')
        return
      }
      if (acc.password !== password) {
        sendErr(req, res, 401, 'INVALID_CREDENTIALS', 'Invalid username or password')
        return
      }
      const token = randomBytes(32).toString('base64url')
      const expiresAt = Date.now() + DEFAULT_SESSION_TTL_MS
      sessions.set(token, { token, username: acc.username, expiresAt, selectedChar: null })
      const accountInfo: RealmAccountInfo = {
        id: acc.id,
        username: acc.username,
        createdAt: acc.createdAt,
        lastLoginAt: Date.now(),
      }
      sendJson(req, res, 200, { ok: true, sessionToken: token, expiresAt, account: accountInfo })
      return
    }

    if (method === 'POST' && path === '/api/v1/auth/logout') {
      const sess = requireBearer(req, res)
      if (!sess) return
      revokeSessionResources(sess.token)
      sendJson(req, res, 200, { ok: true })
      return
    }

    if (method === 'GET' && path === '/api/v1/realms') {
      const sess = requireBearer(req, res)
      if (!sess) return
      sendJson(req, res, 200, { ok: true, realms })
      return
    }

    if (method === 'GET' && path === '/api/v1/characters') {
      const sess = requireBearer(req, res)
      if (!sess) return
      const list = listAccountCharacters(sess.username).map((c) =>
        serializeRealmCharacterSummary(c.summary),
      )
      sendJson(req, res, 200, { ok: true, characters: list })
      return
    }

    if (method === 'POST' && path === '/api/v1/characters') {
      const sess = requireBearer(req, res)
      if (!sess) return
      const body = await readJsonBody(req)
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!CHAR_NAME_RE.test(name)) {
        sendErr(req, res, 400, 'INVALID_CHARACTER_NAME', 'Invalid character name')
        return
      }
      if (typeof body.classId !== 'number' || !Number.isInteger(body.classId) || body.classId < 0 || body.classId > 6) {
        sendErr(req, res, 400, 'BAD_REQUEST', 'Invalid character classId')
        return
      }
      const key = name.toLowerCase()
      if (characters.has(key)) {
        sendErr(req, res, 409, 'CHARACTER_ALREADY_EXISTS', 'Character name already taken')
        return
      }
      const stored: StoredCharacter = {
        owner: sess.username.toLowerCase(),
        summary: buildDefaultCharSummary({
          name,
          classId: body.classId as CharClassId,
          expansion: typeof body.expansion === 'boolean' ? body.expansion : true,
          hardcore: typeof body.hardcore === 'boolean' ? body.hardcore : false,
          ladder: typeof body.ladder === 'boolean' ? body.ladder : false,
        }),
        experience: 0,
      }
      characters.set(key, stored)
      sendJson(req, res, 201, {
        ok: true,
        character: serializeRealmCharacterSummary(stored.summary),
      })
      return
    }

    const charActionMatch = /^\/api\/v1\/characters\/([^/]+)(?:\/(upgrade|select))?$/.exec(path)
    if (charActionMatch) {
      const sess = requireBearer(req, res)
      if (!sess) return
      const charName = safeDecodePathParam(charActionMatch[1]!)
      if (charName === null) {
        sendErr(req, res, 400, 'BAD_REQUEST', 'Malformed character name encoding')
        return
      }
      const action = charActionMatch[2]
      const key = charName.toLowerCase()
      const stored = characters.get(key)
      if (!stored || stored.owner !== sess.username.toLowerCase()) {
        sendErr(req, res, 404, 'CHARACTER_NOT_FOUND', 'Character not found')
        return
      }
      if (method === 'DELETE' && !action) {
        characters.delete(key)
        if (sess.selectedChar?.toLowerCase() === key) sess.selectedChar = null
        sendJson(req, res, 200, { ok: true, deleted: true })
        return
      }
      if (method === 'POST' && action === 'upgrade') {
        if (stored.summary.expansion) {
          sendErr(req, res, 409, 'CHARACTER_ALREADY_EXPANSION', 'Character is already Expansion')
          return
        }
        const updatedStatString = new Uint8Array(stored.summary.rawStatString)
        if (updatedStatString.byteLength > 26) {
          updatedStatString[26] = (updatedStatString[26]! | 0x20) & 0xff
        }
        stored.summary = { ...stored.summary, expansion: true, rawStatString: updatedStatString }
        sendJson(req, res, 200, {
          ok: true,
          character: serializeRealmCharacterSummary(stored.summary),
        })
        return
      }
      if (method === 'POST' && action === 'select') {
        sess.selectedChar = stored.summary.name
        sendJson(req, res, 200, {
          ok: true,
          character: serializeRealmCharacterSummary(stored.summary),
        })
        return
      }
    }

    if (method === 'GET' && path === '/api/v1/games') {
      const sess = requireBearer(req, res)
      if (!sess) return
      const filter = (url.searchParams.get('filter') ?? '').trim().toLowerCase()
      const diffParam = url.searchParams.get('difficulty')
      const hcParam = url.searchParams.get('hardcore')
      const expParam = url.searchParams.get('expansion')
      const ladderParam = url.searchParams.get('ladder')
      const out: GameListEntry[] = []
      for (const g of games.values()) {
        if (
          filter &&
          !g.name.toLowerCase().includes(filter) &&
          !g.description.toLowerCase().includes(filter)
        ) {
          continue
        }
        if (diffParam !== null && diffParam !== '' && g.difficulty !== Number(diffParam)) continue
        if (hcParam === 'true' && !g.hardcore) continue
        if (hcParam === 'false' && g.hardcore) continue
        if (expParam === 'true' && !g.expansion) continue
        if (expParam === 'false' && g.expansion) continue
        if (ladderParam === 'true' && !g.ladder) continue
        if (ladderParam === 'false' && g.ladder) continue
        out.push({
          index: g.gameId,
          name: g.name,
          description: g.description,
          playerCount: g.players.size,
          status: computeGameListStatusFlags(g),
        })
      }
      sendJson(req, res, 200, { ok: true, games: out })
      return
    }

    if (method === 'POST' && path === '/api/v1/games') {
      const sess = requireBearer(req, res)
      if (!sess) return
      const body = await readJsonBody(req)
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      const charName =
        typeof body.charName === 'string' && body.charName.trim()
          ? body.charName.trim()
          : (sess.selectedChar ?? '')
      if (!name || name.length > 15) {
        sendErr(req, res, 400, 'INVALID_GAME_NAME', 'Invalid game name')
        return
      }
      const key = name.toLowerCase()
      if (games.has(key)) {
        sendErr(req, res, 409, 'GAME_ALREADY_EXISTS', 'A game already exists with that name')
        return
      }
      const storedChar = charName ? characters.get(charName.toLowerCase()) : undefined
      if (!storedChar || storedChar.owner !== sess.username.toLowerCase()) {
        sendErr(req, res, 400, 'CHARACTER_NOT_FOUND', 'Valid charName is required to create a game')
        return
      }
      const rawDiff = typeof body.difficulty === 'number' ? body.difficulty : 0
      const difficulty: 0 | 1 | 2 = rawDiff === 1 || rawDiff === 2 ? rawDiff : 0
      const maxPlayers = Math.max(
        1,
        Math.min(8, typeof body.maxPlayers === 'number' && Number.isFinite(body.maxPlayers) ? Math.floor(body.maxPlayers) : 8),
      )
      const levelDiff = Math.max(
        0,
        Math.min(99, typeof body.levelDiff === 'number' && Number.isFinite(body.levelDiff) ? Math.floor(body.levelDiff) : 0),
      )
      const gameId = nextGameId++
      const game: StoredGame = {
        gameId,
        name,
        password: typeof body.password === 'string' ? body.password : '',
        description: typeof body.description === 'string' ? body.description : '',
        difficulty,
        maxPlayers,
        levelDiff,
        creatorLevel: storedChar.summary.level,
        expansion: storedChar.summary.expansion,
        hardcore: storedChar.summary.hardcore,
        ladder: storedChar.summary.ladder,
        createdAt: Date.now(),
        players: new Map(),
        bridge: null,
        tickTimer: null,
      }
      games.set(key, game)
      sendJson(req, res, 201, { ok: true, gameId, name })
      return
    }

    const gameActionMatch = /^\/api\/v1\/games\/([^/]+)(?:\/(join))?$/.exec(path)
    if (gameActionMatch) {
      const sess = requireBearer(req, res)
      if (!sess) return
      const gameName = safeDecodePathParam(gameActionMatch[1]!)
      if (gameName === null) {
        sendErr(req, res, 400, 'BAD_REQUEST', 'Malformed game name encoding')
        return
      }
      const action = gameActionMatch[2]
      const game = games.get(gameName.toLowerCase())
      if (!game) {
        sendErr(req, res, 404, 'GAME_NOT_FOUND', 'Game does not exist')
        return
      }
      if (method === 'GET' && !action) {
        const detail: GameInfoDetail = {
          name: game.name,
          status: 0,
          uptimeSec: Math.max(0, Math.floor((Date.now() - game.createdAt) / 1000)),
          creatorLevel: game.creatorLevel,
          levelDiff: game.levelDiff,
          maxPlayers: game.maxPlayers,
          description: game.description,
          players: Array.from(game.players.values()),
        }
        sendJson(req, res, 200, { ok: true, game: detail })
        return
      }
      if (method === 'POST' && action === 'join') {
        const body = await readJsonBody(req)
        const password = typeof body.password === 'string' ? body.password : ''
        const charName =
          typeof body.charName === 'string' && body.charName.trim()
            ? body.charName.trim()
            : (sess.selectedChar ?? '')
        if (game.password && game.password !== password) {
          sendErr(req, res, 403, 'GAME_WRONG_PASSWORD', "Game name and password don't match")
          return
        }
        if (game.players.size >= game.maxPlayers) {
          sendErr(req, res, 409, 'GAME_FULL', 'Game is full')
          return
        }
        const storedChar = charName ? characters.get(charName.toLowerCase()) : undefined
        if (!storedChar || storedChar.owner !== sess.username.toLowerCase()) {
          sendErr(req, res, 404, 'CHARACTER_NOT_FOUND', 'Character not found')
          return
        }
        if (activeInGameChars.has(storedChar.summary.name.toLowerCase())) {
          sendErr(req, res, 409, 'CHAR_LOCKED', 'Character is already in a game')
          return
        }
        const gameSessionId = randomUUID()
        // Full non-zero u32 dwToken for C2S 0x68 @ +1 (C1).
        const gameToken = (randomBytes(4).readUInt32LE(0) >>> 0) || 1
        const expiresAt = Date.now() + DEFAULT_TICKET_TTL_MS
        joinTickets.set(gameSessionId, {
          gameSessionId,
          gameId: game.gameId,
          gameName: game.name,
          gameToken,
          sessionToken: sess.token,
          charName: storedChar.summary.name,
          charClass: storedChar.summary.charClass,
          expiresAt,
        })
        sendJson(req, res, 200, {
          ok: true,
          gameId: game.gameId,
          gameToken,
          gameSessionId,
          wsGamePath: '/ws/game',
          expiresAt,
        })
        return
      }
    }

    if (method === 'GET' && path === '/api/v1/ladder') {
      const mode = (url.searchParams.get('mode') ?? 'sc_exp') as RealmLadderMode
      const classParam = url.searchParams.get('charClass')
      const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0)
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 50) || 50))
      const wantHc = mode === 'hc_exp' || mode === 'hc_classic'
      const wantExp = mode === 'sc_exp' || mode === 'hc_exp'
      const matching = Array.from(characters.values())
        .filter((c) => {
          if (c.summary.hardcore !== wantHc || c.summary.expansion !== wantExp) return false
          if (
            classParam !== null &&
            classParam !== '' &&
            c.summary.charClass !== Number(classParam)
          ) {
            return false
          }
          return true
        })
        .sort((a, b) => b.summary.level - a.summary.level || b.experience - a.experience)
      const entries: RealmLadderEntry[] = matching.slice(offset, offset + limit).map((c, idx) => ({
        rank: offset + idx + 1,
        name: c.summary.name,
        charClass: c.summary.charClass,
        level: c.summary.level,
        experience: c.experience,
        hardcore: c.summary.hardcore,
        dead: c.summary.dead,
        expansion: c.summary.expansion,
        ladder: c.summary.ladder,
      }))
      sendJson(req, res, 200, { ok: true, entries, total: matching.length })
      return
    }

    sendErr(req, res, 404, 'NOT_FOUND', `Unknown endpoint: ${method} ${path}`)
  }

  function handleChatUpgrade(ws: MinimalWsConn): void {
    let client: ChatClient | null = null
    const authTimer = setTimeout(() => {
      if (!client) {
        sendChatJson(ws, {
          type: 'error',
          code: 'UNAUTHENTICATED',
          message: 'Authentication timed out',
        })
        ws.close(4001, 'UNAUTHENTICATED')
      }
    }, chatAuthTimeoutMs)
    authTimer.unref?.()

    ws.onBinary = () => {
      ws.close(1003, 'Binary frames are not supported on /ws/chat')
    }

    ws.onText = (text) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        sendChatJson(ws, { type: 'error', code: 'BAD_REQUEST', message: 'Invalid JSON frame' })
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const msg = parsed as Partial<RealmChatC2sMessage> & { readonly type?: unknown }

      if (!client) {
        if (msg.type !== 'auth' || typeof msg.token !== 'string') {
          clearTimeout(authTimer)
          sendChatJson(ws, {
            type: 'error',
            code: 'UNAUTHENTICATED',
            message: 'First message must be { type: "auth", token }',
          })
          ws.close(4001, 'UNAUTHENTICATED')
          return
        }
        const sess = sessions.get(msg.token)
        if (!sess || sess.expiresAt <= Date.now()) {
          clearTimeout(authTimer)
          sendChatJson(ws, {
            type: 'error',
            code: 'UNAUTHENTICATED',
            message: 'Invalid or expired session token',
          })
          ws.close(4001, 'UNAUTHENTICATED')
          return
        }
        clearTimeout(authTimer)
        client = { ws, token: sess.token, username: sess.username, channel: 'Diablo II' }
        chatClients.add(client)
        sendChatJson(ws, { type: 'auth_ok', account: client.username, channel: client.channel })
        sendChatJson(ws, {
          type: 'chat_event',
          event: {
            eventId: 0x07,
            kind: 'channel',
            userFlags: 0,
            ping: 0,
            username: client.username,
            text: client.channel,
          },
        })
        return
      }

      if (msg.type === 'ping') {
        sendChatJson(ws, { type: 'pong', ts: typeof msg.ts === 'number' ? msg.ts : Date.now() })
        return
      }
      if (msg.type === 'join_channel' && typeof msg.channel === 'string' && msg.channel.trim()) {
        client.channel = msg.channel.trim()
        sendChatJson(ws, {
          type: 'chat_event',
          event: {
            eventId: 0x07,
            kind: 'channel',
            userFlags: 0,
            ping: 0,
            username: client.username,
            text: client.channel,
          },
        })
        return
      }
      if (msg.type === 'say' && typeof msg.text === 'string') {
        broadcastToChannel(client.channel, {
          eventId: 0x05,
          kind: 'talk',
          userFlags: 0,
          ping: 0,
          username: client.username,
          text: msg.text,
        })
        return
      }
      if (msg.type === 'whisper' && typeof msg.to === 'string' && typeof msg.text === 'string') {
        const targetLower = msg.to.trim().toLowerCase()
        let delivered = false
        for (const peer of chatClients) {
          if (peer.username.toLowerCase() === targetLower) {
            sendChatJson(peer.ws, {
              type: 'chat_event',
              event: {
                eventId: 0x04,
                kind: 'whisper',
                userFlags: 0,
                ping: 0,
                username: client.username,
                text: msg.text,
              },
            })
            delivered = true
          }
        }
        sendChatJson(ws, {
          type: 'chat_event',
          event: delivered
            ? {
                eventId: 0x0a,
                kind: 'whisperSent',
                userFlags: 0,
                ping: 0,
                username: msg.to.trim(),
                text: msg.text,
              }
            : {
                eventId: 0x13,
                kind: 'error',
                userFlags: 0,
                ping: 0,
                username: '',
                text: 'That user is not logged on.',
              },
        })
        return
      }
      if (msg.type === 'command' && typeof msg.text === 'string') {
        const trimmed = msg.text.trim()
        if (trimmed.toLowerCase() === '/whoami') {
          sendChatJson(ws, {
            type: 'chat_event',
            event: {
              eventId: 0x12,
              kind: 'info',
              userFlags: 0,
              ping: 0,
              username: '',
              text: `You are ${client.username}, in channel ${client.channel}.`,
            },
          })
          return
        }
        const annMatch = /^\/ann\s+(.+)$/i.exec(trimmed)
        if (annMatch?.[1]) {
          const ev: ChatEvent = {
            eventId: 0x06,
            kind: 'broadcast',
            userFlags: 0,
            ping: 0,
            username: client.username,
            text: annMatch[1],
          }
          for (const peer of chatClients) {
            sendChatJson(peer.ws, { type: 'chat_event', event: ev })
          }
          return
        }
        sendChatJson(ws, {
          type: 'chat_event',
          event: {
            eventId: 0x12,
            kind: 'info',
            userFlags: 0,
            ping: 0,
            username: '',
            text: `Command received: ${trimmed}`,
          },
        })
      }
    }

    ws.onClose = () => {
      clearTimeout(authTimer)
      if (client) {
        chatClients.delete(client)
        client = null
      }
      openSockets.delete(ws)
    }

    // Start reading & draining pipelined head bytes strictly after handlers are registered.
    ws.start()
  }

  function handleGameUpgrade(ws: MinimalWsConn): void {
    let stream: MockServerGameByteStream | null = null
    let boundGame: StoredGame | null = null
    let boundCharKey: string | null = null

    const helloTimer = setTimeout(() => {
      if (!stream) {
        ws.close(4001, 'HELLO_TIMEOUT')
      }
    }, gameHelloTimeoutMs)
    helloTimer.unref?.()

    ws.onText = () => {
      clearTimeout(helloTimer)
      ws.close(1003, 'Text frames are not supported on /ws/game')
    }

    ws.onBinary = (raw) => {
      if (stream) {
        stream.pushClientFrame(raw)
        return
      }
      clearTimeout(helloTimer)
      let frame
      try {
        frame = decodeRealmGameFrame(raw)
      } catch {
        ws.close(1002, 'Invalid HELLO frame')
        return
      }
      if (frame.frameType !== RealmGameFrameType.HELLO) {
        ws.close(1002, 'Expected HELLO frame')
        return
      }

      const rejectHello = (code: string, message: string, closeCode = 4003): void => {
        ws.sendBinary(encodeRealmGameHelloS2c(frame.sessionId, { ok: false, code, message }))
        ws.close(closeCode, code)
      }

      let rawHello: unknown
      try {
        rawHello = JSON.parse(Buffer.from(frame.payload).toString('utf8'))
      } catch {
        rejectHello('BAD_REQUEST', 'Malformed HELLO JSON', 1002)
        return
      }
      if (!rawHello || typeof rawHello !== 'object' || Array.isArray(rawHello)) {
        rejectHello('BAD_REQUEST', 'HELLO payload must be a JSON object', 1002)
        return
      }
      const hello = rawHello as Partial<RealmGameHelloC2s>

      if (hello.version !== REALM_GAME_PROTOCOL_VERSION_113C) {
        rejectHello('GAME_VERSION_MISMATCH', 'Only 1.13c (version 0x0D) is supported')
        return
      }
      if (typeof hello.gameSessionId !== 'string') {
        rejectHello('INVALID_GAME_TICKET', 'Missing gameSessionId')
        return
      }
      let expectedSessionBytes: Uint8Array
      try {
        expectedSessionBytes = uuidStringToBytes(hello.gameSessionId)
      } catch {
        rejectHello('INVALID_GAME_TICKET', 'Invalid gameSessionId UUID')
        return
      }
      if (!realmSessionIdsEqual(expectedSessionBytes, frame.sessionId)) {
        rejectHello('INVALID_GAME_TICKET', 'Header sessionId does not match HELLO payload')
        return
      }

      const ticket = joinTickets.get(hello.gameSessionId)
      if (!ticket || ticket.expiresAt <= Date.now()) {
        joinTickets.delete(hello.gameSessionId)
        rejectHello('GAME_TICKET_EXPIRED', 'Join ticket expired or unknown')
        return
      }
      if (
        hello.sessionToken !== ticket.sessionToken ||
        hello.gameId !== ticket.gameId ||
        hello.gameToken !== ticket.gameToken ||
        hello.charName !== ticket.charName
      ) {
        rejectHello('INVALID_GAME_TICKET', 'Join ticket fields mismatch')
        return
      }
      const activeSess = sessions.get(ticket.sessionToken)
      if (!activeSess || activeSess.expiresAt <= Date.now()) {
        joinTickets.delete(hello.gameSessionId)
        rejectHello('UNAUTHENTICATED', 'Session expired or logged out', 4001)
        return
      }
      const game = games.get(ticket.gameName.toLowerCase())
      if (!game) {
        joinTickets.delete(hello.gameSessionId)
        rejectHello('GAME_NOT_FOUND', 'Game no longer exists')
        return
      }
      if (game.players.size >= game.maxPlayers) {
        joinTickets.delete(hello.gameSessionId)
        rejectHello('GAME_FULL', 'Game is full')
        return
      }
      const charKey = ticket.charName.toLowerCase()
      if (activeInGameChars.has(charKey)) {
        joinTickets.delete(hello.gameSessionId)
        rejectHello('CHAR_LOCKED', 'Character is already in a game')
        return
      }
      joinTickets.delete(hello.gameSessionId)

      const storedChar = characters.get(charKey)
      boundGame = game
      boundCharKey = charKey
      activeInGameChars.add(charKey)
      game.players.set(charKey, {
        name: ticket.charName,
        charClass: ticket.charClass,
        level: storedChar?.summary.level ?? 1,
      })

      // 1. Send binary HELLO S2C ack.
      ws.sendBinary(encodeRealmGameHelloS2c(frame.sessionId, { ok: true, gameId: game.gameId }))

      // 2. Attach ByteStream to D2gsKernelBridge113c — immediately sends raw [0xAF, 0x01] in DATA seq=1.
      const bridge = ensureGameBridge(game)
      stream = new MockServerGameByteStream(
        ws,
        frame.sessionId,
        `game:${game.name}:${ticket.charName}`,
      )
      bridge.attachClientStream(stream, {
        wireFormat: 'compressed',
        sendCompressionGreeting: true,
        defaultCharName: ticket.charName,
        defaultCharClass: ticket.charClass,
      })
    }

    ws.onClose = (code, reason) => {
      clearTimeout(helloTimer)
      if (stream) {
        stream.notifySocketClosed(code, reason)
        stream = null
      }
      if (boundCharKey) {
        activeInGameChars.delete(boundCharKey)
        boundGame?.players.delete(boundCharKey)
        if (boundGame) stopGameBridgeIfEmpty(boundGame)
        boundGame = null
        boundCharKey = null
      }
      openSockets.delete(ws)
    }

    // Start reading & draining pipelined head bytes strictly after handlers are registered.
    ws.start()
  }

  const server = createServer((req, res) => {
    void handleHttp(req, res).catch((err: unknown) => {
      if (res.headersSent || res.writableEnded) return
      const msg = err instanceof Error ? err.message : String(err)
      if (msg === 'PAYLOAD_TOO_LARGE') {
        sendErr(req, res, 413, 'PAYLOAD_TOO_LARGE', 'Request body too large', {
          closeConnection: true,
        })
      } else if (msg === 'INVALID_JSON') {
        sendErr(req, res, 400, 'BAD_REQUEST', 'Invalid JSON body')
      } else {
        sendErr(req, res, 500, 'INTERNAL_ERROR', msg)
      }
    })
  })

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {
      if (!socket.destroyed) socket.destroy()
    })
    const url = parseRequestUrl(req, host)
    if (!url) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    if (url.pathname !== '/ws/chat' && url.pathname !== '/ws/game') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const ws = acceptWebSocketUpgrade(req, socket, head)
    if (!ws) return
    openSockets.add(ws)
    if (url.pathname === '/ws/chat') {
      handleChatUpgrade(ws)
    } else {
      handleGameUpgrade(ws)
    }
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, host, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr !== null ? addr.port : port
  const formattedHost = formatHostForUrlBase(host)
  const baseUrl = `http://${formattedHost}:${actualPort}`

  return {
    server,
    host,
    port: actualPort,
    baseUrl,
    wsChatUrl: `ws://${formattedHost}:${actualPort}/ws/chat`,
    wsGameUrl: `ws://${formattedHost}:${actualPort}/ws/game`,
    activeSessionCount: () => sessions.size,
    async close(): Promise<void> {
      for (const ws of [...openSockets]) {
        ws.close(1001, 'Server shutting down')
        ws.destroy()
      }
      openSockets.clear()
      chatClients.clear()
      activeInGameChars.clear()
      for (const g of games.values()) {
        if (g.tickTimer !== null) {
          clearInterval(g.tickTimer)
          g.tickTimer = null
        }
        g.bridge = null
      }
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections?.()
      })
    },
  }
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2)
  let host = '127.0.0.1'
  let port = 8787
  let corsAllowedOrigins: readonly string[] = DEFAULT_CORS_ORIGINS
  let loadDrlgBundle = true

  for (const arg of args) {
    if (arg.startsWith('--host=')) {
      host = arg.slice(7)
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice(7))
    } else if (arg.startsWith('--cors=')) {
      corsAllowedOrigins = arg
        .slice(7)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    } else if (arg === '--no-drlg') {
      loadDrlgBundle = false
    }
  }

  const handle = await startMockRealmApiServer({
    host,
    port,
    corsAllowedOrigins,
    loadDrlgBundle,
  })
  console.log(`[mock-realm-api] listening on ${handle.baseUrl} (ws: /ws/chat, /ws/game)`)

  const shutdown = (): void => {
    void handle.close().then(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

const isMain =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  runCli().catch((err) => {
    console.error('[mock-realm-api] FATAL:', err)
    process.exit(1)
  })
}
