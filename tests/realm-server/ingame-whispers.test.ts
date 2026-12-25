/**
 * Comprehensive End-to-End Integration & Real OS `node:worker_threads` Cross-Worker Tests
 * for Issue #2207 (In-Game `/w` Cross-Room & Lobby Bidirectional Whisper Routing).
 *
 * Covers every requirement in SPEC_2207.md (Rev 2):
 * 1. In-Game -> Cross-Room & Same-Room Whispers (`S2C 0x26`):
 *    - Slash commands (`/w`, `/m`, `/msg`, `/whisper`, case-insensitive, spaced `/ w`,
 *      TAB/newline/Unicode whitespace, ANSI/0xFF prefix stripping)
 *    - Structured `C2S 0x15` (`chatType=0x02` / `whisperTo` by `charName` & `*account`,
 *      structured-wire precedence so `s1='/w Evil hi'` delivers literally to `s2`)
 *    - Authentic `S2C 0x26` wire fields (`0x02` incoming, `0x06` echo, `unitType=0x02`, `color=0x02`)
 *    - Strict non-leakage on room observers across valid, malformed, TAB, crafted negative-`b`,
 *      overlong, offline, DND, squelched, and rate-limited whispers
 *    - Normal public room chat (`0x01`) and non-whisper slash text (`/world`, `/run`) still broadcast
 * 2. Bidirectional Lobby <-> In-Game Whispers, Zero-Duplicate Invariant & `/r` / `/reply`:
 *    - In-Game -> Lobby (`/ws/chat` `eventId=0x04 kind='whisper'`)
 *    - Lobby (`{ type: 'whisper' }`, `command`, `say`) -> In-Game (in-game-only & dual-connected
 *      with ZERO duplicate `/ws/chat` whisper!)
 *    - `/r` and `/reply` bidirectional continuity (Lobby <-> In-Game, unset `/r` error,
 *      multi-character-per-account `/r` room isolation, cross-account collision isolation)
 *    - Mid-flight disconnect / worker-crash fallback (lobby delivery vs offline error, never false echo)
 * 3. Offline, Overlong (>31) Targets, Self-Whisper, `/dnd`, `/away`, Bidirectional Squelch &
 *    Ephemeral Persistence:
 *    - Offline & >31-char target non-truncation rejection (`S2C 0x26 chatType=0x04 color=0x01`)
 *    - Bidirectional persistent `SocialService` `/squelch` with zero-oracle (even with `/dnd`+`/away`
 *      and even after target disconnects `/ws/chat` while in-game!), no `/r` mutation, `/unsquelch` recovery
 *    - `/dnd` & `/away` survive `/ws/chat` disconnect while in-game, agree with `/whois`, and
 *      purge cleanly once truly offline (no stale resurrection on reconnect)
 * 4. Security, Sanitization, Concatenated C2S Frames (`> 16` Cap), CJK UTF-8 Bounds &
 *    Unified `chatWhisper` Rate Limiting:
 *    - Control chars (`\x00..\x1F`, `\x7F`), ANSI, `0xFF`, `> 255` ASCII split-before-truncate,
 *      multi-byte CJK UTF-8 bounded `S2C 0x26` (`<= 255` UTF-8 bytes, zero torn codepoints / `U+FFFD`)
 *    - Malformed truncated `C2S 0x15` with negative trailing `b` (`b=-3` & `b=-1`)
 *    - Single `/ws/game` frame carrying 24 concatenated `/w` packets (worker `MAX_WHISPERS_PER_C2S_BATCH=16`)
 *    - Unified per-account + per-IP `chatWhisper` rate limiter shared across `/ws/chat` and `/ws/game`
 *      including malformed `/w` (`usageError`) — zero worker bypass, independent from `/stats`
 * 5. Real OS `node:worker_threads` Cross-Worker Test (`ingame-whispers-worker-driver.ts`).
 */

import { resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsS2cPacket,
  decodeRealmGameFrame,
  encodeC2sChat,
  encodeRealmGameFrame,
  getDefault113cItemDataTables,
  nextRealmGameSeq,
  type CharClassId,
  type ChatEvent,
  type GameServerAdapter,
  type RealmChatC2sMessage,
  type RealmChatS2cMessage,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import {
  DEFAULT_REALM_LIMITS,
  resolveRealmServerConfig,
  startRealmServer,
  type RealmServerConfigInput,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  spawnWithGroupTimeout,
  waitUntil,
  type RawWsProbe,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const WORKER_RESULT_PREFIX = 'INGAME_WHISPERS_WORKER_RESULT:'
const TABLES = getDefault113cItemDataTables()

interface SniffedS2c26 {
  readonly raw: Uint8Array
  readonly chatType: number
  readonly locale: number
  readonly unitType: number
  readonly unitId: number
  readonly color: number
  readonly subType: number
  readonly from: string
  readonly text: string
  readonly rawNameBytes: Uint8Array
  readonly rawMsgBytes: Uint8Array
}

interface SniffedClient {
  readonly flow: RealmOnlineFlow
  adapter: GameServerAdapter | null
  readonly events26: SniffedS2c26[]
  readonly lobbyEvents: ChatEvent[]
  sendRawC2sBytes(payload: Uint8Array): void
  waitFor26(
    predicate: (ev: SniffedS2c26) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<SniffedS2c26>
  waitForLobby(
    predicate: (ev: ChatEvent) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<ChatEvent>
}

interface RawAuthedChatClient {
  readonly probe: RawWsProbe
  readonly messages: RealmChatS2cMessage[]
  readonly chatEvents: ChatEvent[]
  drain(): void
  send(msg: RealmChatC2sMessage): void
  waitForChatEvent(
    predicate: (ev: ChatEvent) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<ChatEvent>
  close(): Promise<void>
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength).slice()
  }
  return new Uint8Array(data.slice(0))
}

function findZeroByte(bytes: Uint8Array, start: number): number {
  for (let i = start; i < bytes.byteLength; i++) {
    if (bytes[i] === 0) return i
  }
  return -1
}

function parseRawS2c26(raw: Uint8Array): SniffedS2c26 | null {
  if (raw[0] !== 0x26 || raw.byteLength < 12) return null
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const nameEnd = findZeroByte(raw, 10)
  const msgEnd = nameEnd >= 10 ? findZeroByte(raw, nameEnd + 1) : -1
  const rawNameBytes = nameEnd >= 10 ? raw.subarray(10, nameEnd).slice() : new Uint8Array(0)
  const rawMsgBytes =
    nameEnd >= 10 && msgEnd >= nameEnd + 1
      ? raw.subarray(nameEnd + 1, msgEnd).slice()
      : new Uint8Array(0)
  const decoded = decodeD2gsS2cPacket(raw, {
    tables: TABLES,
    encoding: 'gbk',
    rttMs: 0,
  })
  if (decoded.type !== 'Chat') return null
  return {
    raw: raw.slice(),
    chatType: raw[1]!,
    locale: raw[2]!,
    unitType: raw[3]!,
    unitId: dv.getUint32(4, true),
    color: raw[8]!,
    subType: raw[9]!,
    from: decoded.from ?? '',
    text: decoded.text,
    rawNameBytes,
    rawMsgBytes,
  }
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.byteLength
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  return out
}

function encodeRawUtf8C2s0x15(text: string, whisperTo = '', chatType = 0x01): Uint8Array {
  const s1 = Buffer.from(text, 'utf8')
  const s2 = Buffer.from(whisperTo, 'utf8')
  const out = new Uint8Array(3 + s1.byteLength + 1 + s2.byteLength + 1 + 1)
  out[0] = 0x15
  out[1] = chatType & 0xff
  out[2] = 0x00
  out.set(s1, 3)
  out[3 + s1.byteLength] = 0x00
  out.set(s2, 4 + s1.byteLength)
  out[4 + s1.byteLength + s2.byteLength] = 0x00
  out[out.byteLength - 1] = 0x00
  return out
}

/**
 * Crafts a `C2S 0x15` with negative trailing length adjustment `b = -3` (`0xfd`) followed by a
 * valid 13-byte `C2S 0x6d` ping payload so `D2gsC2sFramer` emits a truncated `0x15` packet
 * missing `s2` (and `< 6` bytes when `s1` is empty) while keeping the stream synchronized.
 */
function craftNegativeBTruncated0x15(s1Ascii: string): Uint8Array {
  const s1 = Buffer.from(s1Ascii, 'ascii')
  // Layout: [0x15, 0x01, 0x00, ...s1, 0x00, 0x6d, 0x00, 0xfd, 0x00 x 10]
  // bPos = 3 + s1.len + 1 + 2 = 6 + s1.len; size = bPos + 1 - 3 = 4 + s1.len (= [0x15..s1\0])
  // Remaining 13 bytes start at 0x6d -> valid C2S 0x6d ping packet.
  const out = new Uint8Array(3 + s1.byteLength + 1 + 13)
  out[0] = 0x15
  out[1] = 0x01
  out[2] = 0x00
  out.set(s1, 3)
  const s1End = 3 + s1.byteLength
  out[s1End] = 0x00
  out[s1End + 1] = 0x6d
  out[s1End + 2] = 0x00
  out[s1End + 3] = 0xfd
  return out
}

/**
 * Crafts a `C2S 0x15` with `b = -1` (`0xff`) so `D2gsC2sFramer` emits a packet whose
 * `s2End + 1 >= pkt.byteLength` (missing trailing `b` byte) while leaving the single `0xff`
 * waiting cleanly in the framer buffer below the tail cap.
 */
function craftNegativeBMinusOne0x15(s1Ascii: string): Uint8Array {
  const s1 = Buffer.from(s1Ascii, 'ascii')
  const out = new Uint8Array(3 + s1.byteLength + 1 + 1 + 1)
  out[0] = 0x15
  out[1] = 0x01
  out[2] = 0x00
  out.set(s1, 3)
  out[3 + s1.byteLength] = 0x00
  out[4 + s1.byteLength] = 0x00
  out[5 + s1.byteLength] = 0xff
  return out
}

function createSniffedClient(baseUrl: string): SniffedClient {
  const events26: SniffedS2c26[] = []
  const lobbyEvents: ChatEvent[] = []
  let activeGameWs: WebSocket | null = null
  let lastSessionId: Uint8Array | null = null
  let lastTxSeq = 0
  let lastAckSeq = 0
  let seqOffset = 0

  const WebSocketCtor: RealmWebSocketCtor = class SniffGameWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly isGameWs: boolean
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.isGameWs = url.endsWith('/ws/game')
      this.framer = this.isGameWs ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      if (this.isGameWs) {
        activeGameWs = this.ws
        lastSessionId = null
        lastTxSeq = 0
        lastAckSeq = 0
        seqOffset = 0
      }
      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const pkt of this.framer.push(frame.payload)) {
                  const parsed = parseRawS2c26(pkt.bytes)
                  if (parsed !== null) {
                    events26.push(parsed)
                  }
                }
              }
            } catch {
              // Ignore non-DATA frames.
            }
          }
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          this.onmessage?.({ data: copy.buffer })
        } else {
          this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
        }
      })
      this.ws.on('error', (err: Error) => this.onerror?.(err))
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        if (this.isGameWs && activeGameWs === this.ws) {
          activeGameWs = null
        }
        this.onclose?.({ code, reason: reasonBuf.toString('utf8') })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }

    get bufferedAmount(): number {
      return this.ws.bufferedAmount
    }

    send(data: string | Uint8Array | ArrayBuffer | ArrayBufferView): void {
      if (this.isGameWs && typeof data !== 'string') {
        const bytes =
          data instanceof Uint8Array
            ? data
            : data instanceof ArrayBuffer
              ? new Uint8Array(data)
              : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        if (bytes.byteLength >= 28 && bytes[0] === 0xd2) {
          const frameType = bytes[2]!
          const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          if (frameType === RealmGameFrameType.DATA) {
            lastSessionId = bytes.subarray(12, 28).slice()
            const origSeq = dv.getUint32(4, true)
            let adjSeq = origSeq
            for (let i = 0; i < seqOffset; i++) {
              adjSeq = nextRealmGameSeq(adjSeq)
            }
            lastTxSeq = adjSeq
            lastAckSeq = dv.getUint32(8, true)
            if (seqOffset > 0) {
              const patched = bytes.slice()
              new DataView(patched.buffer, patched.byteOffset, patched.byteLength).setUint32(
                4,
                adjSeq,
                true,
              )
              this.ws.send(patched)
              return
            }
          } else if (frameType === RealmGameFrameType.ACK) {
            lastAckSeq = dv.getUint32(8, true)
          }
        }
      }
      this.ws.send(data)
    }

    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        if (code !== undefined) this.ws.close(code, reason)
        else this.ws.close()
      }
    }
  }

  const flow = createRealmOnlineFlow({
    baseUrl,
    itemTables: TABLES,
    WebSocketCtor,
    requestTimeoutMs: 15_000,
    wsConnectTimeoutMs: 15_000,
    gameHandshakeTimeoutMs: 15_000,
  })
  flow.onChatEvent((ev) => {
    lobbyEvents.push(ev)
  })

  return {
    flow,
    adapter: null,
    events26,
    lobbyEvents,
    sendRawC2sBytes(payload: Uint8Array): void {
      if (activeGameWs === null || lastSessionId === null) {
        throw new Error('Cannot sendRawC2sBytes before active /ws/game DATA handshake')
      }
      seqOffset++
      lastTxSeq = nextRealmGameSeq(lastTxSeq)
      const frame = encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        flags: 0,
        seq: lastTxSeq,
        ackSeq: lastAckSeq,
        sessionId: lastSessionId,
        payload,
      })
      activeGameWs.send(frame)
    },
    async waitFor26(
      predicate: (ev: SniffedS2c26) => boolean,
      afterIndex = 0,
      label = 'S2C 0x26 packet',
    ): Promise<SniffedS2c26> {
      let matched: SniffedS2c26 | undefined
      await waitUntil(
        () => {
          for (let i = afterIndex; i < events26.length; i++) {
            const ev = events26[i]!
            if (predicate(ev)) {
              matched = ev
              return true
            }
          }
          return false
        },
        6_000,
        15,
        label,
      )
      return matched!
    },
    async waitForLobby(
      predicate: (ev: ChatEvent) => boolean,
      afterIndex = 0,
      label = '/ws/chat event',
    ): Promise<ChatEvent> {
      let matched: ChatEvent | undefined
      await waitUntil(
        () => {
          for (let i = afterIndex; i < lobbyEvents.length; i++) {
            const ev = lobbyEvents[i]!
            if (predicate(ev)) {
              matched = ev
              return true
            }
          }
          return false
        },
        6_000,
        15,
        label,
      )
      return matched!
    },
  }
}

async function loginToken(
  baseUrl: string,
  username: string,
  password: string,
  opts?: { readonly register?: boolean },
): Promise<string> {
  if (opts?.register === true) {
    const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    expect(reg.status).toBe(201)
  }
  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { readonly sessionToken: string }
  return body.sessionToken
}

async function openAuthedChatProbe(
  wsBaseUrl: string,
  sessionToken: string,
): Promise<RawAuthedChatClient> {
  const probe = await openRawWsProbe(`${wsBaseUrl}/ws/chat`)
  const messages: RealmChatS2cMessage[] = []
  const chatEvents: ChatEvent[] = []
  let cursor = 0

  const drain = (): void => {
    while (cursor < probe.messages.length) {
      const raw = probe.messages[cursor++]!
      if (!raw.isBinary && raw.text !== undefined) {
        const parsed = JSON.parse(raw.text) as RealmChatS2cMessage
        messages.push(parsed)
        if (parsed.type === 'chat_event') {
          chatEvents.push(parsed.event)
        }
      }
    }
  }

  probe.ws.send(JSON.stringify({ type: 'auth', token: sessionToken }))
  await waitUntil(
    () => {
      drain()
      return messages.some((m) => m.type === 'auth_ok')
    },
    5_000,
    15,
    'raw /ws/chat auth_ok',
  )

  return {
    probe,
    messages,
    chatEvents,
    drain,
    send(msg: RealmChatC2sMessage): void {
      probe.ws.send(JSON.stringify(msg))
    },
    async waitForChatEvent(
      predicate: (ev: ChatEvent) => boolean,
      afterIndex = 0,
      label = 'raw /ws/chat event',
    ): Promise<ChatEvent> {
      let matched: ChatEvent | undefined
      await waitUntil(
        () => {
          drain()
          for (let i = afterIndex; i < chatEvents.length; i++) {
            const ev = chatEvents[i]!
            if (predicate(ev)) {
              matched = ev
              return true
            }
          }
          return false
        },
        6_000,
        15,
        label,
      )
      return matched!
    },
    async close(): Promise<void> {
      if (probe.ws.readyState === 1 || probe.ws.readyState === 0) {
        probe.ws.close(1000, 'test done')
      }
      await probe.closed
    },
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((res) => setTimeout(res, ms))
}

async function preparePlayer(
  baseUrl: string,
  activeClients: SniffedClient[],
  spec: {
    readonly account: string
    readonly charName: string
    readonly classId: CharClassId
    readonly skipRegister?: boolean
    readonly skipCreateChar?: boolean
    readonly enterChat?: boolean
  },
): Promise<SniffedClient> {
  const client = createSniffedClient(baseUrl)
  activeClients.push(client)
  if (spec.skipRegister !== true) {
    await client.flow.createAccount(spec.account, 'SecretPass123!')
  }
  await client.flow.login(spec.account, 'SecretPass123!')
  await client.flow.enterRealm()
  if (spec.skipCreateChar !== true) {
    await client.flow.createCharacter({
      name: spec.charName,
      classId: spec.classId,
      expansion: true,
      hardcore: false,
      ladder: false,
    })
  }
  await client.flow.selectCharacter(spec.charName)
  if (spec.enterChat === true) {
    await client.flow.enterChat()
  }
  return client
}

async function enterRoom(
  server: RealmServerHandle,
  client: SniffedClient,
  charName: string,
  roomName: string,
  opts?: { readonly create?: boolean },
): Promise<GameServerAdapter> {
  if (opts?.create === true) {
    await client.flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
  }
  const adapter = await client.flow.joinGame(roomName)
  client.adapter = adapter
  await waitUntil(
    () => server.services.games.findPlayerGame(charName) !== null,
    8_000,
    20,
    `${charName} entered ${roomName}`,
  )
  return adapter
}

// ─── 1–4. Comprehensive Inline Realm-Server E2E Integration Suite ────────────

describe('Issue #2207: In-Game /w Cross-Room & Lobby Bidirectional Whisper Routing (inline E2E)', () => {
  let mainDir = ''
  let server!: RealmServerHandle
  const activeClients: SniffedClient[] = []
  const activeProbes: RawAuthedChatClient[] = []
  const extraServers: RealmServerHandle[] = []
  const extraDirs: string[] = []

  async function bootExtraServer(
    overrides?: Partial<RealmServerConfigInput>,
  ): Promise<RealmServerHandle> {
    const dir = makeTempRealmDir('iw-extra-')
    extraDirs.push(dir)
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
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
          chatStats: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          chatSocial: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          chatWhisper: { maxRequests: 200, windowMs: 60_000, burst: 200 },
        },
      },
      ...overrides,
    })
    extraServers.push(srv)
    return srv
  }

  beforeAll(async () => {
    mainDir = makeTempRealmDir('iw-inline-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
          chatStats: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          chatSocial: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          chatWhisper: { maxRequests: 200, windowMs: 60_000, burst: 200 },
        },
      },
    })
  }, 30_000)

  afterEach(async () => {
    while (activeProbes.length > 0) {
      await activeProbes.pop()!.close().catch(() => {})
    }
    while (activeClients.length > 0) {
      const c = activeClients.pop()!
      await c.flow.leaveToLobby().catch(() => {})
      await c.flow.close().catch(() => {})
    }
    for (const room of server.listRooms()) {
      await server.scheduler.endGame(room.gameId).catch(() => {})
    }
    while (extraServers.length > 0) {
      await extraServers.pop()!.close().catch(() => {})
    }
    while (extraDirs.length > 0) {
      removeTempRealmDir(extraDirs.pop()!)
    }
  }, 25_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(mainDir)
  }, 20_000)

  // ── 1. In-Game Cross-Room & Same-Room Whispers + Strict Non-Leakage ──

  it('routes cross-room and same-room slash & structured C2S 0x15 whispers with exact S2C 0x26 bytes, zero observer leakage, and intact public chat', async () => {
    const pA = await preparePlayer(server.url, activeClients, {
      account: 'igrooma',
      charName: 'AlphaPal',
      classId: 3,
    })
    const pMate = await preparePlayer(server.url, activeClients, {
      account: 'igroommate',
      charName: 'MateNec',
      classId: 2,
    })
    const pObs1 = await preparePlayer(server.url, activeClients, {
      account: 'igobsone',
      charName: 'ObsBarb',
      classId: 4,
    })
    const pB = await preparePlayer(server.url, activeClients, {
      account: 'igroomb',
      charName: 'BetaSorc',
      classId: 1,
    })
    const pObs2 = await preparePlayer(server.url, activeClients, {
      account: 'igobstwo',
      charName: 'ObsDruid',
      classId: 5,
    })

    await enterRoom(server, pA, 'AlphaPal', 'WhisperRmA', { create: true })
    await enterRoom(server, pMate, 'MateNec', 'WhisperRmA')
    await enterRoom(server, pObs1, 'ObsBarb', 'WhisperRmA')
    await enterRoom(server, pB, 'BetaSorc', 'WhisperRmB', { create: true })
    await enterRoom(server, pObs2, 'ObsDruid', 'WhisperRmB')

    const obs1Start = pObs1.events26.length
    const obs2Start = pObs2.events26.length

    // Parameterized cross-room slash aliases + whitespace/ANSI variants
    const slashCases: ReadonlyArray<readonly [string, string]> = [
      ['/w BetaSorc slash-w', 'slash-w'],
      ['/m *igroomb slash-m-acct', 'slash-m-acct'],
      ['/msg BetaSorc slash-msg', 'slash-msg'],
      ['/WhIsPeR *igroomb slash-whisper', 'slash-whisper'],
      ['/   w BetaSorc spaced-slash', 'spaced-slash'],
      ['\x01\x1b[31m/w BetaSorc \xffc1ansi-stripped\x1b[0m', 'ansi-stripped'],
      ['/w\tBetaSorc\ttab-sep secret', 'tab-sep secret'],
      ['/w\nBetaSorc\r\nnewline-sep', 'newline-sep'],
      ['/w\u3000BetaSorc\u3000unicode-space', 'unicode-space'],
    ]

    for (const [wireText, expectedBody] of slashCases) {
      const aMark = pA.events26.length
      const bMark = pB.events26.length
      pA.adapter!.send({ type: 'Chat', text: wireText })
      const recv = await pB.waitFor26(
        (e) => e.chatType === 0x02 && e.text === expectedBody,
        bMark,
        `cross-room receive (${expectedBody})`,
      )
      expect(recv.color).toBe(0x02)
      expect(recv.unitType).toBe(0x02)
      expect(recv.unitId).toBe(0)
      expect(recv.subType).toBe(0)
      expect(recv.from).toBe('AlphaPal')

      const echo = await pA.waitFor26(
        (e) => e.chatType === 0x06 && e.text === expectedBody,
        aMark,
        `cross-room echo (${expectedBody})`,
      )
      expect(echo.color).toBe(0x02)
      expect(echo.unitType).toBe(0x02)
      expect(echo.unitId).toBe(0)
      expect(echo.from).toBe('BetaSorc')
    }

    // Structured C2S 0x15 (whisperTo / chatType=0x02) by charName & *account
    for (const [whisperTo, msgText] of [
      ['BetaSorc', 'structured by char'],
      ['*igroomb', 'structured by account'],
      // Structured-wire precedence: s1='/w ObsBarb leak' MUST deliver literally to BetaSorc!
      ['BetaSorc', '/w ObsBarb literal payload'],
    ] as const) {
      const aMark = pA.events26.length
      const bMark = pB.events26.length
      pA.adapter!.send({ type: 'Chat', text: msgText, whisperTo })
      const recv = await pB.waitFor26(
        (e) => e.chatType === 0x02 && e.text === msgText,
        bMark,
        `structured receive (${msgText})`,
      )
      expect(recv.color).toBe(0x02)
      expect(recv.from).toBe('AlphaPal')
      const echo = await pA.waitFor26(
        (e) => e.chatType === 0x06 && e.text === msgText,
        aMark,
        `structured echo (${msgText})`,
      )
      expect(echo.color).toBe(0x02)
      expect(echo.from).toBe('BetaSorc')
    }

    // Same-room whisper: AlphaPal -> MateNec in Room A (must NOT leak to ObsBarb in Room A)
    const mateMark = pMate.events26.length
    const aSameMark = pA.events26.length
    pA.adapter!.send({ type: 'Chat', text: '/w MateNec same room secret' })
    const mateRecv = await pMate.waitFor26(
      (e) => e.chatType === 0x02 && e.text === 'same room secret',
      mateMark,
      'same-room receive',
    )
    expect(mateRecv.color).toBe(0x02)
    expect(mateRecv.from).toBe('AlphaPal')
    const aSameEcho = await pA.waitFor26(
      (e) => e.chatType === 0x06 && e.text === 'same room secret',
      aSameMark,
      'same-room echo',
    )
    expect(aSameEcho.from).toBe('MateNec')

    // Malformed slash & structured inputs -> sender gets usage error, ZERO room leak!
    const badInputs: ReadonlyArray<{
      readonly text: string
      readonly whisperTo?: string
      readonly wireMode?: 'gbk' | 'utf8'
      readonly expectedErr: string
    }> = [
      { text: '/w', expectedErr: 'Usage: /w <user> <message>' },
      { text: '/w BetaSorc', expectedErr: 'Usage: /w <user> <message>' },
      { text: '/w * secret', expectedErr: 'Usage: /w <user> <message>' },
      { text: '/w BetaSorc \x1b[31m\xff', expectedErr: 'Usage: /w <user> <message>' },
      { text: 'secret', whisperTo: '\x1b[31m\xff', wireMode: 'gbk', expectedErr: 'Usage: /w <user> <message>' },
      { text: 'secret', whisperTo: '\x1b[31m\x01\x07\x7f', wireMode: 'utf8', expectedErr: 'Usage: /w <user> <message>' },
      { text: '/r   ', expectedErr: 'Usage: /r <message>' },
    ]
    for (const bad of badInputs) {
      const aErrMark = pA.events26.length
      if (bad.whisperTo !== undefined) {
        if (bad.wireMode === 'gbk') {
          pA.sendRawC2sBytes(encodeC2sChat(bad.text, bad.whisperTo, 'gbk'))
        } else {
          pA.sendRawC2sBytes(encodeRawUtf8C2s0x15(bad.text, bad.whisperTo, 0x02))
        }
      } else {
        pA.adapter!.send({ type: 'Chat', text: bad.text })
      }
      const errEv = await pA.waitFor26(
        (e) => e.chatType === 0x04 && e.color === 0x01 && e.text === bad.expectedErr,
        aErrMark,
        `usage error (${bad.text})`,
      )
      expect(errEv.from).toBe('')
    }

    // Lone UTF-8 BOM [0xEF, 0xBB, 0xBF] in C2S 0x15 s2 with chatType=0x01 -> intercepted cleanly as usage_error, zero leak!
    const aBomMark = pA.events26.length
    const bomS1 = Buffer.from('bom-s2-secret', 'ascii')
    const bomPkt = new Uint8Array(3 + bomS1.byteLength + 1 + 3 + 1 + 1)
    bomPkt[0] = 0x15
    bomPkt[1] = 0x01
    bomPkt[2] = 0x00
    bomPkt.set(bomS1, 3)
    const bomS1End = 3 + bomS1.byteLength
    bomPkt[bomS1End] = 0x00
    bomPkt[bomS1End + 1] = 0xef
    bomPkt[bomS1End + 2] = 0xbb
    bomPkt[bomS1End + 3] = 0xbf
    bomPkt[bomS1End + 4] = 0x00
    bomPkt[bomS1End + 5] = 0x00
    pA.sendRawC2sBytes(bomPkt)
    const bomErr = await pA.waitFor26(
      (e) => e.chatType === 0x04 && e.color === 0x01 && e.text === 'Usage: /w <user> <message>',
      aBomMark,
      'lone UTF-8 BOM s2 usage error',
    )
    expect(bomErr.from).toBe('')

    // Crafted negative-b truncated C2S 0x15 (b=-3 missing s2 and < 6B) -> dropped silently, client stays healthy!
    pA.sendRawC2sBytes(craftNegativeBTruncated0x15('secret-neg-b-no-s2'))
    pA.sendRawC2sBytes(craftNegativeBTruncated0x15(''))

    // Verify ZERO S2C 0x26 leakage to BOTH Room A observer AND Room B observer across ALL whispers & errors!
    await sleep(150)
    expect(pObs1.events26.slice(obs1Start)).toEqual([])
    expect(pObs2.events26.slice(obs2Start)).toEqual([])

    // Normal public room chat (0x01) and non-whisper slash commands (incl. /players 8) STILL broadcast normally to Room A observer!
    for (const publicMsg of [
      'hello room public',
      '/world still public',
      '/run non-whisper',
      '/players 8',
    ]) {
      const obsMark = pObs1.events26.length
      pA.adapter!.send({ type: 'Chat', text: publicMsg })
      const pubEv = await pObs1.waitFor26(
        (e) => e.chatType === 0x01 && e.text === publicMsg,
        obsMark,
        `public room chat (${publicMsg})`,
      )
      expect(pubEv.from).toBe('AlphaPal')
    }

    // C2S 0x14 overhead chat -> delivered normally in-room as S2C 0x26 chatType=0x05!
    const obsOvhMark = pObs1.events26.length
    const aOvhMark = pA.events26.length
    pA.adapter!.send({ type: 'OverheadChat', text: 'overhead-still-works' })
    const ovhObs = await pObs1.waitFor26(
      (e) => e.chatType === 0x05 && e.text === 'overhead-still-works',
      obsOvhMark,
      'C2S 0x14 overhead chat on Room A observer',
    )
    expect(ovhObs.chatType).toBe(0x05)
    expect(ovhObs.unitType).toBe(0x00)
    const ovhSelf = await pA.waitFor26(
      (e) => e.chatType === 0x05 && e.text === 'overhead-still-works',
      aOvhMark,
      'C2S 0x14 overhead chat on sender',
    )
    expect(ovhSelf.chatType).toBe(0x05)

    // Also verify b=-1 (s2End + 1 >= byteLength) drops silently without leaking to Room A observer
    const obsBeforeMinus1 = pObs1.events26.length
    pA.sendRawC2sBytes(craftNegativeBMinusOne0x15('secret-neg-b-minus1'))
    await sleep(120)
    expect(pObs1.events26.slice(obsBeforeMinus1)).toEqual([])
  }, 25_000)

  // ── 2. Bidirectional Lobby <-> In-Game, Zero-Duplicate, /r & Collision Isolation ──

  it('handles bidirectional Lobby <-> In-Game whispers, zero-duplicate dual-connected delivery, /r continuity, multi-char /r isolation, and cross-account collision isolation', async () => {
    const pGame = await preparePlayer(server.url, activeClients, {
      account: 'bidirgame',
      charName: 'GamePal',
      classId: 3,
    })
    const pLobby = await preparePlayer(server.url, activeClients, {
      account: 'bidirlobby',
      charName: 'LobbySorc',
      classId: 1,
      enterChat: true,
    })
    const pObs = await preparePlayer(server.url, activeClients, {
      account: 'bidirobs',
      charName: 'RoomObs',
      classId: 4,
    })

    await enterRoom(server, pGame, 'GamePal', 'BidirRoom1', { create: true })
    await enterRoom(server, pObs, 'RoomObs', 'BidirRoom1')
    const obsStart = pObs.events26.length

    // 1. Unset /r in-game -> Red S2C 0x26 error, zero room leak
    const unsetMark = pGame.events26.length
    pGame.adapter!.send({ type: 'Chat', text: '/r anyone there?' })
    const noReplyEv = await pGame.waitFor26(
      (e) => e.chatType === 0x04 && e.color === 0x01 && e.text === 'No one has whispered you yet.',
      unsetMark,
      'unset /r error',
    )
    expect(noReplyEv.from).toBe('')

    // 2. In-Game -> Lobby (/ws/chat receives eventId 0x04 whisper; in-game gets 0x06 echo)
    const lobbyMark1 = pLobby.lobbyEvents.length
    const gameMark1 = pGame.events26.length
    pGame.adapter!.send({ type: 'Chat', text: '/w LobbySorc hey from room 1' })
    const lobbyRecv = await pLobby.waitForLobby(
      (e) => e.kind === 'whisper' && e.text === 'hey from room 1',
      lobbyMark1,
      'lobby receive from in-game',
    )
    expect(lobbyRecv.eventId).toBe(0x04)
    expect(lobbyRecv.username).toBe('GamePal')

    const gameEcho1 = await pGame.waitFor26(
      (e) => e.chatType === 0x06 && e.color === 0x02 && e.text === 'hey from room 1',
      gameMark1,
      'in-game echo to lobby',
    )
    expect(gameEcho1.from).toBe('LobbySorc')

    // 3. Lobby /r back -> In-Game-only target (NO /ws/chat open on pGame)
    const gameMark2 = pGame.events26.length
    const lobbyMark2 = pLobby.lobbyEvents.length
    await pLobby.flow.sendChat('/r lobby reply to game')
    const gameRecv1 = await pGame.waitFor26(
      (e) => e.chatType === 0x02 && e.color === 0x02 && e.text === 'lobby reply to game',
      gameMark2,
      'in-game receive lobby /r',
    )
    expect(gameRecv1.from).toBe('LobbySorc')
    const lobbyEcho1 = await pLobby.waitForLobby(
      (e) => e.kind === 'whisperSent' && e.eventId === 0x0a && e.text === 'lobby reply to game',
      lobbyMark2,
      'lobby whisperSent echo',
    )
    expect(lobbyEcho1.username).toBe('GamePal')

    // 4. In-Game /reply back -> Lobby
    const lobbyMark3 = pLobby.lobbyEvents.length
    pGame.adapter!.send({ type: 'Chat', text: '/reply game reply back to lobby' })
    const lobbyRecv2 = await pLobby.waitForLobby(
      (e) => e.kind === 'whisper' && e.text === 'game reply back to lobby',
      lobbyMark3,
      'lobby receive in-game /reply',
    )
    expect(lobbyRecv2.username).toBe('GamePal')

    // 5. Dual-connected ZERO-DUPLICATE invariant:
    //    Open a raw /ws/chat socket for `bidirgame` WHILE `GamePal` is in-game!
    //    Send from Lobby via ALL 3 wire forms: { type: 'whisper' }, { type: 'command', '/w' }, { type: 'say', '/w' }.
    const dualToken = await loginToken(server.url, 'bidirgame', 'SecretPass123!')
    const dualChatProbe = await openAuthedChatProbe(server.wsBaseUrl, dualToken)
    activeProbes.push(dualChatProbe)
    const lobbyToken = await loginToken(server.url, 'bidirlobby', 'SecretPass123!')
    const lobbyRawProbe = await openAuthedChatProbe(server.wsBaseUrl, lobbyToken)
    activeProbes.push(lobbyRawProbe)

    const dualChatWhisperStart = dualChatProbe.chatEvents.length
    const wireLobbyInputs: ReadonlyArray<readonly [RealmChatC2sMessage, string]> = [
      [{ type: 'whisper', to: 'GamePal', text: 'via whisper frame' }, 'via whisper frame'],
      [{ type: 'command', text: '/w *bidirgame via command frame' }, 'via command frame'],
      [{ type: 'say', text: '/w GamePal via say frame' }, 'via say frame'],
    ]
    for (const [frameMsg, expectedText] of wireLobbyInputs) {
      const gm = pGame.events26.length
      const lm = lobbyRawProbe.chatEvents.length
      lobbyRawProbe.send(frameMsg)
      const inGameEv = await pGame.waitFor26(
        (e) => e.chatType === 0x02 && e.color === 0x02 && e.text === expectedText,
        gm,
        `dual-connected in-game receive (${expectedText})`,
      )
      expect(inGameEv.from).toBe('LobbySorc')
      await lobbyRawProbe.waitForChatEvent(
        (e) => e.kind === 'whisperSent' && e.text === expectedText,
        lm,
        `lobby raw echo (${expectedText})`,
      )
    }

    await sleep(120)
    dualChatProbe.drain()
    const dupChatWhispers = dualChatProbe.chatEvents
      .slice(dualChatWhisperStart)
      .filter((e) => e.kind === 'whisper')
    expect(dupChatWhispers).toEqual([])
    await dualChatProbe.close()
    await lobbyRawProbe.close()

    // 6. Multi-character-per-account /r isolation:
    //    Account `multiacct` runs BOTH `MultiOne` (in MultiRm1) and `MultiTwo` (in MultiRm2) simultaneously.
    //    `MultiTwo` whispers `GamePal` -> `GamePal`'s `/r` MUST route ONLY to `MultiTwo` (ZERO packets to `MultiOne`)!
    const pMulti1 = await preparePlayer(server.url, activeClients, {
      account: 'multiacct',
      charName: 'MultiOne',
      classId: 0,
    })
    const pMulti2 = await preparePlayer(server.url, activeClients, {
      account: 'multiacct',
      charName: 'MultiTwo',
      classId: 2,
      skipRegister: true,
    })
    await enterRoom(server, pMulti1, 'MultiOne', 'MultiRm1', { create: true })
    await enterRoom(server, pMulti2, 'MultiTwo', 'MultiRm2', { create: true })

    const m1Mark = pMulti1.events26.length
    const m2Mark = pMulti2.events26.length
    const gMultiMark = pGame.events26.length
    pMulti2.adapter!.send({ type: 'Chat', text: '/w GamePal from second char' })
    const gFromM2 = await pGame.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'MultiTwo' && e.text === 'from second char',
      gMultiMark,
      'GamePal receives whisper from MultiTwo',
    )
    expect(gFromM2.color).toBe(0x02)

    pGame.adapter!.send({ type: 'Chat', text: '/r reply specifically to MultiTwo' })
    const m2Recv = await pMulti2.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'GamePal' && e.text === 'reply specifically to MultiTwo',
      m2Mark,
      'MultiTwo receives /r reply',
    )
    expect(m2Recv.color).toBe(0x02)
    await sleep(120)
    expect(pMulti1.events26.slice(m1Mark)).toEqual([])

    // 7. Cross-account collision isolation:
    //    `collacct` plays in-game char `CollTarget` (clean), while lobby account `CollTarget` has /dnd + squelch!
    const pCollGame = await preparePlayer(server.url, activeClients, {
      account: 'collacct',
      charName: 'CollTarget',
      classId: 5,
    })
    const pCollLobby = await preparePlayer(server.url, activeClients, {
      account: 'CollTarget',
      charName: 'OtherHero',
      classId: 6,
      enterChat: true,
    })
    await pCollLobby.flow.sendChat('/dnd DoNotLeakThisDnd')
    await pCollLobby.waitForLobby((e) => e.kind === 'info' && e.text.includes('DoNotLeakThisDnd'))
    await pCollLobby.flow.sendChat('/squelch *bidirgame')
    await pCollLobby.waitForLobby((e) => e.kind === 'info' && e.text.toLowerCase().includes('squelch'))
    await enterRoom(server, pCollGame, 'CollTarget', 'CollRoom1', { create: true })

    // Unprefixed `CollTarget` -> hits `collacct`'s in-game char `CollTarget`, NOT lobby account `CollTarget`!
    const cgMark = pCollGame.events26.length
    const gCollMark = pGame.events26.length
    pGame.adapter!.send({ type: 'Chat', text: '/w CollTarget hits ingame char' })
    const cgRecv = await pCollGame.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'GamePal' && e.text === 'hits ingame char',
      cgMark,
      'collision unprefixed hits in-game char',
    )
    expect(cgRecv.color).toBe(0x02)
    await pGame.waitFor26(
      (e) => e.chatType === 0x06 && e.from === 'CollTarget' && e.text === 'hits ingame char',
      gCollMark,
      'collision echo',
    )
    expect(
      pGame.events26.slice(gCollMark).some((e) => e.text.includes('DoNotLeakThisDnd')),
    ).toBe(false)

    // Strict `*CollTarget` -> hits lobby account `CollTarget` (which squelched `bidirgame`: silent zero-oracle!)
    const clStart = pCollLobby.lobbyEvents.length
    const gStrictMark = pGame.events26.length
    pGame.adapter!.send({ type: 'Chat', text: '/w *CollTarget hits lobby acct' })
    await pGame.waitFor26(
      (e) => e.chatType === 0x06 && e.text === 'hits lobby acct',
      gStrictMark,
      'strict *CollTarget silent squelch echo',
    )
    await sleep(120)
    expect(
      pCollLobby.lobbyEvents.slice(clStart).filter((e) => e.kind === 'whisper'),
    ).toEqual([])
    expect(
      pGame.events26.slice(gStrictMark).some((e) => e.text.includes('DoNotLeakThisDnd')),
    ).toBe(false)

    // Observer in BidirRoom1 saw ZERO leaked packets throughout!
    expect(pObs.events26.slice(obsStart)).toEqual([])
  }, 30_000)

  it('falls back cleanly on mid-flight room close / worker crash (delivers to lobby if open, or reports offline error — never false echo)', async () => {
    const crashSrv = await bootExtraServer({ allowTestFaultInjection: true })
    const pSender = await preparePlayer(crashSrv.url, activeClients, {
      account: 'fbsender',
      charName: 'FbSender',
      classId: 3,
      enterChat: true,
    })
    const pDualTarget = await preparePlayer(crashSrv.url, activeClients, {
      account: 'fbdual',
      charName: 'FbDual',
      classId: 1,
      enterChat: true,
    })
    const pGameOnlyTarget = await preparePlayer(crashSrv.url, activeClients, {
      account: 'fbonly',
      charName: 'FbOnly',
      classId: 4,
    })

    await enterRoom(crashSrv, pDualTarget, 'FbDual', 'FbRoomDual', { create: true })
    await enterRoom(crashSrv, pGameOnlyTarget, 'FbOnly', 'FbRoomOnly', { create: true })

    // 1. Force-close FbRoomDual while FbDual still has /ws/chat open -> whisper falls back to lobby!
    const dualRoom = crashSrv.listRooms().find((r) => r.name === 'FbRoomDual')!
    await crashSrv.forceCloseRoom(dualRoom.gameId, { reason: 'fallback test' })

    const dualLobbyMark = pDualTarget.lobbyEvents.length
    const senderMark1 = pSender.lobbyEvents.length
    await pSender.flow.sendChat('/w *fbdual after room close')
    const fallbackLobbyEv = await pDualTarget.waitForLobby(
      (e) => e.kind === 'whisper' && e.text === 'after room close',
      dualLobbyMark,
      'lobby fallback whisper after room close',
    )
    expect(fallbackLobbyEv.username).toBe('FbSender')
    await pSender.waitForLobby(
      (e) => e.kind === 'whisperSent' && e.text === 'after room close',
      senderMark1,
      'sender whisperSent after lobby fallback',
    )

    // 2. Crash the worker hosting FbRoomOnly (NO /ws/chat open) -> whisper reports offline error, NEVER false whisperSent!
    const onlyRoom = crashSrv.listRooms().find((r) => r.name === 'FbRoomOnly')!
    await crashSrv.forceCrashWorkerForTest(onlyRoom.workerId, 99)
    await waitUntil(
      () => !crashSrv.listRooms().some((r) => r.gameId === onlyRoom.gameId),
      8_000,
      20,
      'crashed FbRoomOnly removed',
    )

    const senderMark2 = pSender.lobbyEvents.length
    await pSender.flow.sendChat('/w *fbonly after worker crash')
    const offlineEv = await pSender.waitForLobby(
      (e) => e.kind === 'error' && e.text.includes('not logged on'),
      senderMark2,
      'offline error after worker crash',
    )
    expect(offlineEv.text).toBe('That user (*fbonly) is not logged on.')
    expect(
      pSender.lobbyEvents.slice(senderMark2).filter((e) => e.kind === 'whisperSent'),
    ).toEqual([])
  }, 25_000)

  // ── 3. Offline, Overlong Target, Self-Whisper, Squelch, /dnd & /away Persistence ──

  it('enforces offline & >31-char non-truncation errors, self-whisper, bidirectional zero-oracle squelch without /ws/chat, and /dnd + /away ephemeral persistence across /ws/chat disconnect & offline purge', async () => {
    const pSender = await preparePlayer(server.url, activeClients, {
      account: 'stsender',
      charName: 'SenderPal',
      classId: 3,
    })
    const pObs = await preparePlayer(server.url, activeClients, {
      account: 'stobs',
      charName: 'StateObs',
      classId: 4,
    })
    const pTarget = await preparePlayer(server.url, activeClients, {
      account: 'sttarget',
      charName: 'TargetSorc',
      classId: 1,
    })
    const pScout = await preparePlayer(server.url, activeClients, {
      account: 'stscout',
      charName: 'ScoutAma',
      classId: 0,
      enterChat: true,
    })

    await enterRoom(server, pSender, 'SenderPal', 'StateRoom1', { create: true })
    await enterRoom(server, pObs, 'StateObs', 'StateRoom1')
    await enterRoom(server, pTarget, 'TargetSorc', 'StateRoom2', { create: true })
    const obsStart = pObs.events26.length

    // 1. Offline / unknown target -> Red S2C 0x26 error, zero room leak
    const offMark = pSender.events26.length
    pSender.adapter!.send({ type: 'Chat', text: '/w GhostPlayer hello ghost' })
    const offEv = await pSender.waitFor26(
      (e) => e.chatType === 0x04 && e.color === 0x01 && e.text === 'That user (GhostPlayer) is not logged on.',
      offMark,
      'offline target error',
    )
    expect(offEv.from).toBe('')

    // 2. Overlong (> 31 char) target -> bounded 31-char safe prefix in offline error, zero leak, never matches TargetSorc!
    const overlongTarget = `TargetSorc${'X'.repeat(28)}` // 38 chars
    const targetMarkBeforeOver = pTarget.events26.length
    const overMark = pSender.events26.length
    pSender.adapter!.send({ type: 'Chat', text: `/w ${overlongTarget} no prefix match` })
    const overEv = await pSender.waitFor26(
      (e) =>
        e.chatType === 0x04 &&
        e.color === 0x01 &&
        e.text === `That user (${overlongTarget.slice(0, 31)}) is not logged on.`,
      overMark,
      'overlong target offline error',
    )
    expect(overEv.from).toBe('')
    await sleep(80)
    expect(pTarget.events26.slice(targetMarkBeforeOver)).toEqual([])

    // 3. Establish a peer /r target on SenderPal (ScoutAma whispers SenderPal), then self-whisper must NOT clobber /r!
    const sPeerMark = pSender.events26.length
    await pScout.flow.sendChat('/w SenderPal remember me')
    await pSender.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'ScoutAma' && e.text === 'remember me',
      sPeerMark,
      'peer sets /r target',
    )
    const sSelfMark = pSender.events26.length
    pSender.adapter!.send({ type: 'Chat', text: '/w SenderPal note to self' })
    await pSender.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'SenderPal' && e.text === 'note to self',
      sSelfMark,
      'self-whisper receive',
    )
    await pSender.waitFor26(
      (e) => e.chatType === 0x06 && e.from === 'SenderPal' && e.text === 'note to self',
      sSelfMark,
      'self-whisper echo',
    )
    const scoutReplyMark = pScout.lobbyEvents.length
    pSender.adapter!.send({ type: 'Chat', text: '/r still reaches scout' })
    await pScout.waitForLobby(
      (e) => e.kind === 'whisper' && e.username === 'SenderPal' && e.text === 'still reaches scout',
      scoutReplyMark,
      'self-whisper preserved peer /r target',
    )

    // 4. Target opens /ws/chat, sets /dnd BossFight, /away Eating, AND /squelch *stsender,
    //    then DISCONNECTS /ws/chat completely while remaining in-game in StateRoom2!
    const targetTok = await loginToken(server.url, 'sttarget', 'SecretPass123!')
    const targetChat1 = await openAuthedChatProbe(server.wsBaseUrl, targetTok)
    activeProbes.push(targetChat1)

    let tm = targetChat1.chatEvents.length
    targetChat1.send({ type: 'command', text: '/dnd BossFight' })
    await targetChat1.waitForChatEvent((e) => e.kind === 'info' && e.text.includes('BossFight'), tm)

    tm = targetChat1.chatEvents.length
    targetChat1.send({ type: 'command', text: '/away Eating' })
    await targetChat1.waitForChatEvent((e) => e.kind === 'info' && e.text.includes('Eating'), tm)

    tm = targetChat1.chatEvents.length
    targetChat1.send({ type: 'command', text: '/squelch *stsender' })
    await targetChat1.waitForChatEvent(
      (e) => e.kind === 'info' && e.text.toLowerCase().includes('squelch'),
      tm,
    )

    // Disconnect target's /ws/chat while TargetSorc stays in-game!
    await targetChat1.close()
    await waitUntil(() => !server.chatWs.hasAccount('sttarget'), 5_000, 15, 'sttarget /ws/chat closed')

    // 4a. /whois agrees with persisted ephemeral DND & away even after /ws/chat closed!
    const whoisMark1 = pScout.lobbyEvents.length
    await pScout.flow.sendChat('/whois TargetSorc')
    const whoisEv1 = await pScout.waitForLobby(
      (e) => e.kind === 'info' && e.text.includes('TargetSorc (*sttarget)'),
      whoisMark1,
      '/whois after /ws/chat closed while in-game',
    )
    expect(whoisEv1.text).toContain('DND: BossFight')
    expect(whoisEv1.text).toContain('away: Eating')

    // 4b. Zero-oracle squelch while target has NO /ws/chat open (forces async SocialService.isSquelched!):
    //     Even though target ALSO has /dnd BossFight & /away Eating set, squelched sender gets ONLY echo!
    const tBeforeSquelch = pTarget.events26.length
    const sSquelchMark = pSender.events26.length
    pSender.adapter!.send({ type: 'Chat', text: '/w TargetSorc blocked silently' })
    await pSender.waitFor26(
      (e) => e.chatType === 0x06 && e.color === 0x02 && e.from === 'TargetSorc' && e.text === 'blocked silently',
      sSquelchMark,
      'squelched sender receives echo only',
    )
    await sleep(150)
    // Target receives ZERO packets; sender receives ZERO DND/away oracle!
    expect(pTarget.events26.slice(tBeforeSquelch)).toEqual([])
    expect(
      pSender.events26.slice(sSquelchMark).filter((e) => e.chatType === 0x04),
    ).toEqual([])
    // Target's /r was NOT mutated by squelched sender!
    const tReplyMark = pTarget.events26.length
    pTarget.adapter!.send({ type: 'Chat', text: '/r should have no reply target' })
    await pTarget.waitFor26(
      (e) => e.chatType === 0x04 && e.color === 0x01 && e.text === 'No one has whispered you yet.',
      tReplyMark,
      'squelched whisper did not mutate target /r',
    )

    // 4c. Non-squelched lobby sender (ScoutAma) whispers TargetSorc while /ws/chat closed -> sees DND!
    const scoutDndMark = pScout.lobbyEvents.length
    await pScout.flow.sendChat('/w TargetSorc checking dnd')
    const scoutDndEv = await pScout.waitForLobby(
      (e) => e.kind === 'info' && e.text === 'TargetSorc is unavailable (BossFight).',
      scoutDndMark,
      'lobby sender receives persisted DND notice',
    )
    expect(scoutDndEv.eventId).toBe(0x12)
    expect(pTarget.events26.slice(tReplyMark + 1)).toEqual([])

    // 4d. Target reopens /ws/chat while still in-game, unsquelches stsender, and clears /dnd (keeps /away),
    //     then closes /ws/chat again while still in-game!
    const targetChat2 = await openAuthedChatProbe(server.wsBaseUrl, targetTok)
    activeProbes.push(targetChat2)
    tm = targetChat2.chatEvents.length
    targetChat2.send({ type: 'command', text: '/unsquelch *stsender' })
    await targetChat2.waitForChatEvent(
      (e) => e.kind === 'info' && e.text.toLowerCase().includes('unsquelch'),
      tm,
    )
    // Toggle /dnd off (hydrated from ephemeral state upon reconnect!)
    tm = targetChat2.chatEvents.length
    targetChat2.send({ type: 'command', text: '/dnd' })
    await targetChat2.waitForChatEvent(
      (e) => e.kind === 'info' && e.text === 'Do Not Disturb mode cancelled.',
      tm,
      'hydrated /dnd cancelled on toggle',
    )
    await targetChat2.close()
    await waitUntil(() => !server.chatWs.hasAccount('sttarget'), 5_000, 15, 'sttarget /ws/chat closed again')

    // Now in-game sender whispers TargetSorc -> delivered + sender gets BOTH 0x06 echo AND Gold 0x04 away notice!
    const tAfterUnsquelch = pTarget.events26.length
    const sAwayMark = pSender.events26.length
    pSender.adapter!.send({ type: 'Chat', text: '/w TargetSorc post-unsquelch hello' })
    const tRecv = await pTarget.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'SenderPal' && e.text === 'post-unsquelch hello',
      tAfterUnsquelch,
      'target receives whisper after /unsquelch & /dnd off',
    )
    expect(tRecv.color).toBe(0x02)
    await pSender.waitFor26(
      (e) => e.chatType === 0x06 && e.color === 0x02 && e.from === 'TargetSorc' && e.text === 'post-unsquelch hello',
      sAwayMark,
      'sender echo with away',
    )
    const awayNotice = await pSender.waitFor26(
      (e) => e.chatType === 0x04 && e.color === 0x04 && e.text === 'TargetSorc is away (Eating).',
      sAwayMark,
      'sender Gold away notice while target /ws/chat closed',
    )
    expect(awayNotice.from).toBe('')

    // 4e. Also verify In-Game -> Lobby squelch (ScoutAma squelches stsender)
    let sm = pScout.lobbyEvents.length
    await pScout.flow.sendChat('/squelch *stsender')
    await pScout.waitForLobby((e) => e.kind === 'info' && e.text.toLowerCase().includes('squelch'), sm)
    sm = pScout.lobbyEvents.length
    const sToLobbySqMark = pSender.events26.length
    pSender.adapter!.send({ type: 'Chat', text: '/w ScoutAma squelched in lobby' })
    await pSender.waitFor26(
      (e) => e.chatType === 0x06 && e.from === 'ScoutAma' && e.text === 'squelched in lobby',
      sToLobbySqMark,
      'in-game->lobby squelched echo',
    )
    await sleep(120)
    expect(pScout.lobbyEvents.slice(sm).filter((e) => e.kind === 'whisper')).toEqual([])

    // 5. Target leaves game while /ws/chat is closed -> truly offline -> ephemeral /away & /r purged!
    await pTarget.flow.leaveToLobby()
    await waitUntil(
      () => server.services.games.findPlayerGame('TargetSorc') === null,
      8_000,
      20,
      'TargetSorc left game (fully offline)',
    )

    // Reconnect TargetSorc to /ws/chat -> ZERO stale /away or /r resurrected!
    const targetChat3 = await openAuthedChatProbe(server.wsBaseUrl, targetTok)
    activeProbes.push(targetChat3)
    const whoisMark2 = pScout.lobbyEvents.length
    await pScout.flow.sendChat('/whois *sttarget')
    const whoisEv2 = await pScout.waitForLobby(
      (e) => e.kind === 'info' && e.text.includes('sttarget') && e.text.includes('is in channel'),
      whoisMark2,
      '/whois after full offline reconnect',
    )
    expect(whoisEv2.text).toBe('sttarget is in channel Diablo II.')
    expect(whoisEv2.text).not.toContain('Eating')
    expect(whoisEv2.text).not.toContain('BossFight')

    const rAfterOfflineMark = targetChat3.chatEvents.length
    targetChat3.send({ type: 'command', text: '/r should be cleared' })
    const clearedReply = await targetChat3.waitForChatEvent(
      (e) => e.kind === 'error' && e.text === 'No one has whispered you yet.',
      rAfterOfflineMark,
      '/r cleared after true offline',
    )
    expect(clearedReply.kind).toBe('error')

    // Observer in StateRoom1 saw ZERO leaked packets!
    expect(pObs.events26.slice(obsStart)).toEqual([])
  }, 30_000)

  // ── 4. Security, Sanitization, CJK UTF-8 Bounds, >16 Batch Cap & Unified Rate Limiting ──

  it('enforces control-char stripping, >255 split-before-truncate, CJK UTF-8 S2C 0x26 bounds (zero torn bytes / U+FFFD), and worker >16 concatenated batch cap', async () => {
    const pA = await preparePlayer(server.url, activeClients, {
      account: 'secsend',
      charName: 'SecAlpha',
      classId: 3,
    })
    const pObs = await preparePlayer(server.url, activeClients, {
      account: 'secobs',
      charName: 'SecObs',
      classId: 4,
    })
    const pB = await preparePlayer(server.url, activeClients, {
      account: 'secrecv',
      charName: 'SecBeta',
      classId: 1,
    })
    const pLobby = await preparePlayer(server.url, activeClients, {
      account: 'seclob',
      charName: 'SecLobby',
      classId: 0,
      enterChat: true,
    })

    await enterRoom(server, pA, 'SecAlpha', 'SecRoom1', { create: true })
    await enterRoom(server, pObs, 'SecObs', 'SecRoom1')
    await enterRoom(server, pB, 'SecBeta', 'SecRoom2', { create: true })
    const obsStart = pObs.events26.length

    // 1. Control chars (\x01..\x1F, \x7F) stripped; >255 ASCII body split BEFORE truncating -> exact 255 chars!
    const body260 = `${'Z'.repeat(255)}EXTRA`
    const bMark1 = pB.events26.length
    pA.sendRawC2sBytes(
      encodeRawUtf8C2s0x15(`/w\tSecBeta \x01\x07\x7f\x1b[32m${body260}\x1b[0m`),
    )
    const recv255 = await pB.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'SecAlpha',
      bMark1,
      '255-char split-before-truncate body',
    )
    expect(recv255.text).toBe('Z'.repeat(255))
    expect(recv255.text.length).toBe(255)
    // eslint-disable-next-line no-control-regex
    expect(/[\x00-\x1f\x7f]/.test(recv255.text)).toBe(false)

    // 2. Multi-byte CJK UTF-8 bounded S2C 0x26 encoding (100 3-byte CJK chars = 300 UTF-8 bytes):
    //    Lobby -> In-Game: /ws/chat whisperSent preserves 100 chars; S2C 0x26 cleanly truncates to <= 255 UTF-8 bytes (85 CJK chars) with ZERO U+FFFD!
    const cjk100 = '测'.repeat(100)
    const bCjkMark = pB.events26.length
    const lobCjkMark = pLobby.lobbyEvents.length
    await pLobby.flow.sendChat(`/w SecBeta ${cjk100}`)
    const lobEchoCjk = await pLobby.waitForLobby(
      (e) => e.kind === 'whisperSent' && e.username === 'SecBeta',
      lobCjkMark,
      'lobby 100-char CJK whisperSent',
    )
    expect(lobEchoCjk.text).toBe(cjk100)

    const recvCjk = await pB.waitFor26(
      (e) => e.chatType === 0x02 && e.from === 'SecLobby',
      bCjkMark,
      'in-game bounded CJK S2C 0x26',
    )
    expect(recvCjk.rawMsgBytes.byteLength).toBeLessThanOrEqual(255)
    expect(recvCjk.rawMsgBytes.byteLength).toBe(85 * 3)
    expect(recvCjk.text).toBe('测'.repeat(85))
    expect(recvCjk.text.includes('\ufffd')).toBe(false)
    // Verify raw UTF-8 bytes decode strictly in fatal mode (zero torn codepoints!)
    expect(new TextDecoder('utf-8', { fatal: true }).decode(recvCjk.rawMsgBytes)).toBe('测'.repeat(85))

    // 3. In-game CJK whisper (both GBK-encoded C2S 0x15 & raw UTF-8 C2S 0x15) decodes cleanly!
    for (const [label, pkt] of [
      ['gbk', encodeC2sChat('/w SecBeta 你好世界GBK', undefined, 'gbk')],
      ['utf8', encodeRawUtf8C2s0x15('/w SecBeta 你好世界UTF8')],
    ] as const) {
      const bm = pB.events26.length
      pA.sendRawC2sBytes(pkt)
      const ev = await pB.waitFor26(
        (e) => e.chatType === 0x02 && e.text.includes(label.toUpperCase()),
        bm,
        `in-game CJK (${label})`,
      )
      expect(ev.text).toBe(label === 'gbk' ? '你好世界GBK' : '你好世界UTF8')
    }

    // 4. Concatenated single /ws/game DATA frame containing 24 (> 16) C2S 0x15 /w packets:
    //    Worker MUST cap emitted whispers at MAX_WHISPERS_PER_C2S_BATCH = 16 and drop excess 8 silently!
    const bBatchStart = pB.events26.length
    const aBatchStart = pA.events26.length
    const batchPackets: Uint8Array[] = []
    for (let i = 0; i < 24; i++) {
      batchPackets.push(encodeC2sChat(`/w SecBeta batch-msg-${String(i).padStart(2, '0')}`))
    }
    pA.sendRawC2sBytes(concatBytes(batchPackets))

    await pB.waitFor26(
      (e) => e.chatType === 0x02 && e.text === 'batch-msg-15',
      bBatchStart,
      '16th batch whisper delivered',
    )
    await sleep(200)

    const batchReceived = pB.events26
      .slice(bBatchStart)
      .filter((e) => e.chatType === 0x02 && e.text.startsWith('batch-msg-'))
    const batchEchoed = pA.events26
      .slice(aBatchStart)
      .filter((e) => e.chatType === 0x06 && e.text.startsWith('batch-msg-'))
    expect(batchReceived).toHaveLength(16)
    expect(batchEchoed).toHaveLength(16)
    expect(batchReceived.map((e) => e.text)).toEqual(
      Array.from({ length: 16 }, (_, i) => `batch-msg-${String(i).padStart(2, '0')}`),
    )

    // Zero leakage to SecRoom1 observer across all security tests!
    expect(pObs.events26.slice(obsStart)).toEqual([])
  }, 25_000)

  it('enforces unified chatWhisper per-account + per-IP rate limiting across /ws/chat, /ws/game, and malformed usageError packets without affecting /stats', async () => {
    // Verify config default for limits.rateLimit.chatWhisper
    const resolvedDefaults = resolveRealmServerConfig({
      host: '127.0.0.1',
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
    })
    expect(resolvedDefaults.limits.rateLimit.chatWhisper).toEqual({
      maxRequests: 20,
      windowMs: 10_000,
      burst: 10,
    })
    expect(DEFAULT_REALM_LIMITS.rateLimit.chatWhisper).toEqual({
      maxRequests: 20,
      windowMs: 10_000,
      burst: 10,
    })

    // Server 1: burst = 3 shared across /ws/chat & /ws/game (account + IP)
    const rlSrv1 = await bootExtraServer({
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          chatStats: { maxRequests: 50, windowMs: 60_000, burst: 50 },
          chatSocial: { maxRequests: 50, windowMs: 60_000, burst: 50 },
          chatWhisper: { maxRequests: 3, windowMs: 60_000, burst: 3 },
        },
      },
    })

    const pUser1 = await preparePlayer(rlSrv1.url, activeClients, {
      account: 'rluserone',
      charName: 'RlOnePal',
      classId: 3,
      enterChat: true,
    })
    const pObs = await preparePlayer(rlSrv1.url, activeClients, {
      account: 'rlobs',
      charName: 'RlObsBarb',
      classId: 4,
    })
    const pTarget = await preparePlayer(rlSrv1.url, activeClients, {
      account: 'rltarget',
      charName: 'RlTarget',
      classId: 1,
      enterChat: true,
    })
    const pUser2 = await preparePlayer(rlSrv1.url, activeClients, {
      account: 'rlusertwo',
      charName: 'RlTwoAma',
      classId: 0,
      enterChat: true,
    })

    await enterRoom(rlSrv1, pUser1, 'RlOnePal', 'RlRoom1', { create: true })
    await enterRoom(rlSrv1, pObs, 'RlObsBarb', 'RlRoom1')
    const obsStart = pObs.events26.length

    // Token #1 via /ws/chat
    let tm = pTarget.lobbyEvents.length
    await pUser1.flow.sendChat('/w RlTarget rl-1-chat')
    await pTarget.waitForLobby((e) => e.kind === 'whisper' && e.text === 'rl-1-chat', tm)

    // Token #2 & #3 via /ws/game (same shared chatWhisper bucket!)
    for (const body of ['rl-2-game', 'rl-3-game']) {
      tm = pTarget.lobbyEvents.length
      pUser1.adapter!.send({ type: 'Chat', text: `/w RlTarget ${body}` })
      await pTarget.waitForLobby((e) => e.kind === 'whisper' && e.text === body, tm)
    }

    // Attempt #4 via /ws/game -> throttled with Red S2C 0x26!
    const u1GameThrottleMark = pUser1.events26.length
    tm = pTarget.lobbyEvents.length
    pUser1.adapter!.send({ type: 'Chat', text: '/w RlTarget rl-4-blocked' })
    const gameThrottled = await pUser1.waitFor26(
      (e) =>
        e.chatType === 0x04 &&
        e.color === 0x01 &&
        e.text === 'You are sending whispers too quickly; please wait.',
      u1GameThrottleMark,
      '4th whisper throttled in-game',
    )
    expect(gameThrottled.from).toBe('')

    // Attempt #5 via /ws/chat -> ALSO throttled by the SAME unified bucket!
    const u1ChatThrottleMark = pUser1.lobbyEvents.length
    await pUser1.flow.sendChat('/w RlTarget rl-5-blocked')
    const chatThrottled = await pUser1.waitForLobby(
      (e) => e.kind === 'error' && e.text === 'You are sending whispers too quickly; please wait.',
      u1ChatThrottleMark,
      '5th whisper throttled in /ws/chat',
    )
    expect(chatThrottled.kind).toBe('error')

    // Bucket independence: /stats still succeeds while chatWhisper is exhausted!
    const statsMark = pUser1.lobbyEvents.length
    await pUser1.flow.sendChat('/stats')
    const statsEv = await pUser1.waitForLobby(
      (e) => e.kind === 'info' && e.text.includes('Stats for RlOnePal'),
      statsMark,
      '/stats independent from chatWhisper limiter',
    )
    expect(statsEv.kind).toBe('info')

    // Per-IP bucket enforcement: distinct account on same loopback IP is ALSO throttled!
    const u2Mark = pUser2.lobbyEvents.length
    await pUser2.flow.sendChat('/w RlTarget rl-ip-blocked')
    const ipThrottled = await pUser2.waitForLobby(
      (e) => e.kind === 'error' && e.text === 'You are sending whispers too quickly; please wait.',
      u2Mark,
      '2nd account throttled by shared IP whisper bucket',
    )
    expect(ipThrottled.kind).toBe('error')

    // Burst of 20 concatenated /w packets while already throttled -> coalesced notice, zero target delivery, zero observer leak!
    const burstMark = pUser1.events26.length
    const burstPkts = Array.from({ length: 20 }, (_, i) =>
      encodeC2sChat(`/w RlTarget burst-throttled-${i}`),
    )
    pUser1.sendRawC2sBytes(concatBytes(burstPkts))
    await pUser1.waitFor26(
      (e) => e.chatType === 0x04 && e.color === 0x01 && e.text.includes('too quickly'),
      burstMark,
      'coalesced throttle notice on burst',
    )
    await sleep(150)
    const burstNotices = pUser1.events26
      .slice(burstMark)
      .filter((e) => e.chatType === 0x04 && e.text.includes('too quickly'))
    expect(burstNotices.length).toBeLessThanOrEqual(2)
    expect(
      pTarget.lobbyEvents.slice(tm).filter((e) => e.kind === 'whisper'),
    ).toEqual([])
    expect(pObs.events26.slice(obsStart)).toEqual([])

    const sweep = await rlSrv1.runMaintenanceSweep()
    expect(sweep.prunedRateBuckets).toBeGreaterThanOrEqual(0)

    // Server 2: verify malformed /w (usageError) consumes main-thread chatWhisper rate limiter (no worker bypass!)
    const rlSrv2 = await bootExtraServer({
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          chatWhisper: { maxRequests: 2, windowMs: 60_000, burst: 2 },
        },
      },
    })

    const pBad = await preparePlayer(rlSrv2.url, activeClients, {
      account: 'rlbaduser',
      charName: 'BadSyntaxPal',
      classId: 3,
    })
    const pBadObs = await preparePlayer(rlSrv2.url, activeClients, {
      account: 'rlbadobs',
      charName: 'BadSyntaxObs',
      classId: 4,
    })
    await enterRoom(rlSrv2, pBad, 'BadSyntaxPal', 'RlUsageRoom', { create: true })
    await enterRoom(rlSrv2, pBadObs, 'BadSyntaxObs', 'RlUsageRoom')
    const badObsStart = pBadObs.events26.length

    for (let i = 0; i < 2; i++) {
      const m = pBad.events26.length
      pBad.adapter!.send({ type: 'Chat', text: '/w' })
      await pBad.waitFor26(
        (e) => e.chatType === 0x04 && e.color === 0x01 && e.text === 'Usage: /w <user> <message>',
        m,
        `malformed /w #${i + 1} usage error`,
      )
    }

    // 3rd malformed /w MUST be rate-limited on main thread instead of returning Usage error!
    const m3 = pBad.events26.length
    pBad.adapter!.send({ type: 'Chat', text: '/w' })
    const usageThrottled = await pBad.waitFor26(
      (e) =>
        e.chatType === 0x04 &&
        e.color === 0x01 &&
        e.text === 'You are sending whispers too quickly; please wait.',
      m3,
      '3rd malformed /w throttled by main-thread chatWhisper limiter',
    )
    expect(usageThrottled.from).toBe('')
    await sleep(100)
    expect(pBadObs.events26.slice(badObsStart)).toEqual([])
  }, 30_000)

  it('delivers whisper dispatches to recipient and remaining open sender tabs when the originating /ws/chat tab closes mid-await', async () => {
    const pAlice = await preparePlayer(server.url, activeClients, {
      account: 'twotabalice',
      charName: 'TwoTabAlice',
      classId: 1,
    })
    const pBob = await preparePlayer(server.url, activeClients, {
      account: 'twotabbob',
      charName: 'TwoTabBob',
      classId: 3,
    })
    await enterRoom(server, pBob, 'TwoTabBob', 'TwoTabRoom', { create: true })

    const aliceToken = await loginToken(server.url, 'twotabalice', 'SecretPass123!')
    const bobToken = await loginToken(server.url, 'twotabbob', 'SecretPass123!')
    const bobChat = await openAuthedChatProbe(server.wsBaseUrl, bobToken)
    const aliceTab1 = await openAuthedChatProbe(server.wsBaseUrl, aliceToken)
    const aliceTab2 = await openAuthedChatProbe(server.wsBaseUrl, aliceToken)
    activeProbes.push(bobChat, aliceTab1, aliceTab2)

    const origSend = server.gameManager.sendWhisperToAccount.bind(server.gameManager)
    let releaseDeliver!: (ok: boolean) => void
    let enteredDeliver!: () => void
    const deliverEntered = new Promise<void>((res) => {
      enteredDeliver = res
    })
    ;(
      server.gameManager as unknown as {
        sendWhisperToAccount: typeof origSend
      }
    ).sendWhisperToAccount = async () => {
      enteredDeliver()
      return await new Promise<boolean>((res) => {
        releaseDeliver = res
      })
    }

    const bobMark = bobChat.chatEvents.length
    const tab2Mark = aliceTab2.chatEvents.length
    try {
      aliceTab1.send({ type: 'whisper', to: 'TwoTabBob', text: 'two_tab_fallback_msg' })
      await deliverEntered

      // Originating Tab 1 closes while Tab 2 stays open, and in-game delivery fails -> lobby fallback.
      await aliceTab1.close()
      releaseDeliver(false)
    } finally {
      ;(
        server.gameManager as unknown as {
          sendWhisperToAccount: typeof origSend
        }
      ).sendWhisperToAccount = origSend
    }

    // Both Bob's lobby whisper AND Alice's still-open Tab 2 echo must be flushed!
    const bobGot = await bobChat.waitForChatEvent(
      (e) => e.kind === 'whisper' && e.text === 'two_tab_fallback_msg',
      bobMark,
      'recipient receives lobby fallback whisper after sender tab 1 closes',
    )
    expect(bobGot.username).toBe('twotabalice')
    const tab2Echo = await aliceTab2.waitForChatEvent(
      (e) => e.kind === 'whisperSent' && e.text === 'two_tab_fallback_msg',
      tab2Mark,
      'sender tab 2 receives whisperSent echo after tab 1 closes',
    )
    expect(tab2Echo.username).toBe('twotabbob')
    expect(pAlice.events26.length).toBe(0)
  }, 25_000)

  it('intercepts C2S 0x15 /w\\uFEFFTarget without leaking to room observers', async () => {
    const pSender = await preparePlayer(server.url, activeClients, {
      account: 'bomsender',
      charName: 'BomSender',
      classId: 1,
    })
    const pObs = await preparePlayer(server.url, activeClients, {
      account: 'bomobs',
      charName: 'BomObs',
      classId: 4,
    })
    const pTarget = await preparePlayer(server.url, activeClients, {
      account: 'bomtarget',
      charName: 'BomTarget',
      classId: 3,
    })
    await enterRoom(server, pSender, 'BomSender', 'BomRoomA', { create: true })
    await enterRoom(server, pObs, 'BomObs', 'BomRoomA')
    await enterRoom(server, pTarget, 'BomTarget', 'BomRoomB', { create: true })

    const obsMark = pObs.events26.length
    const targetMark = pTarget.events26.length
    pSender.sendRawC2sBytes(encodeRawUtf8C2s0x15('/w\ufeffBomTarget bom_secret_msg', '', 0x01))
    pSender.sendRawC2sBytes(encodeRawUtf8C2s0x15('BOM_PUBLIC_FLUSH', '', 0x01))

    await pObs.waitFor26((e) => e.text === 'BOM_PUBLIC_FLUSH', obsMark, 'BOM_PUBLIC_FLUSH')
    // Non-leakage check first so a leak fails immediately with the leaked payload rather than timing out.
    expect(pObs.events26.slice(obsMark).map((e) => e.text)).toEqual(['BOM_PUBLIC_FLUSH'])
    const delivered = await pTarget.waitFor26(
      (e) => e.chatType === 0x02 && e.text === 'bom_secret_msg',
      targetMark,
      'BomTarget received /w\\uFEFF whisper',
    )
    expect(delivered.from).toBe('BomSender')
  }, 25_000)
})

// ─── 5. Real OS `node:worker_threads` Cross-Worker Subprocess Test ─────────

describe('Issue #2207: Real OS node:worker_threads Cross-Worker Whisper Routing', () => {
  it('routes cross-worker Room 1 <-> Room 2 and Lobby <-> Worker whispers over genuine OS worker_threads IPC with zero observer leakage', async () => {
    const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
    const driverPath = resolve(
      process.cwd(),
      'tests',
      'realm-server',
      'ingame-whispers-worker-driver.ts',
    )
    const { stdout, stderr } = await spawnWithGroupTimeout(runnerBin, [driverPath], {
      cwd: process.cwd(),
      timeoutMs: 90_000,
      maxBufferBytes: 4 * 1024 * 1024,
      label: 'ingame-whispers-worker-driver',
    })
    const line = stdout.split('\n').find((l) => l.startsWith(WORKER_RESULT_PREFIX))
    if (line === undefined) {
      throw new Error(
        `Missing ${WORKER_RESULT_PREFIX} marker from worker driver.\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`,
      )
    }
    const res = JSON.parse(line.slice(WORKER_RESULT_PREFIX.length)) as {
      readonly ok: boolean
      readonly isSharedArrayBuffer: boolean
      readonly workerIdA: number
      readonly workerIdB: number
      readonly threadIdA: number
      readonly threadIdB: number
      readonly observerLeakedCount: number
      readonly publicChatDelivered: boolean
      readonly crossWorkerSlashOk: boolean
      readonly crossWorkerReplyOk: boolean
      readonly crossWorkerStructuredOk: boolean
      readonly lobbyRoundTripOk: boolean
      readonly workerCrashCount: number
      readonly storageErrorCount: number
    }
    expect(res.ok).toBe(true)
    expect(res.isSharedArrayBuffer).toBe(true)
    expect(res.workerIdA).not.toBe(res.workerIdB)
    expect(res.threadIdA).toBeGreaterThan(0)
    expect(res.threadIdB).toBeGreaterThan(0)
    expect(res.threadIdA).not.toBe(res.threadIdB)
    expect(res.observerLeakedCount).toBe(0)
    expect(res.publicChatDelivered).toBe(true)
    expect(res.crossWorkerSlashOk).toBe(true)
    expect(res.crossWorkerReplyOk).toBe(true)
    expect(res.crossWorkerStructuredOk).toBe(true)
    expect(res.lobbyRoundTripOk).toBe(true)
    expect(res.workerCrashCount).toBe(0)
    expect(res.storageErrorCount).toBe(0)
  }, 100_000)
})
