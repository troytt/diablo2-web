/**
 * Comprehensive unit, integration, security, concurrency, and real OS `worker_threads` tests
 * for Issue #2200 `/ws/game` Session Resume (`SPEC_2200.md` §7).
 *
 * Covers:
 * - `S2cRetransmitBuffer` unit invariants (enqueue/ACK/replay, stale/out-of-order/future/zero ACK,
 *   u32 wraparound `0xFFFF_FFFE -> 0xFFFF_FFFF -> 1 -> 2` + `peerAckSeq=0` spoofing guard,
 *   frame-count & byte-budget caps, oversized frame eviction, zero caps, compaction)
 * - Config & CLI precedence (`file < env < CLI`) for resume limits without clobbering sibling limits
 * - Normal abnormal-drop (`1006`) resume (raw `/ws/game` + `createRealmOnlineFlow`) with gap-free
 *   S2C replay, rotated single-use `resumeToken`, 2nd consecutive resume, & `.d2s` persistence
 * - Query-string `?resumeToken=` / `?resume_token=` rejection + zero log leaks
 * - Forged/wrong identity/wrong token/bad flags anti-DoS isolation vs authenticated future-seq reject
 * - Live out-of-order / stale / zero / future `0x03 ACK` handling & valid reclamation
 * - `RESUME_BUFFER_OVERFLOW` (`4009`) frame-cap & byte-cap teardown + immediate lobby rejoin
 * - Grace expiry timeout (`4008 RESUME_EXPIRED`): normal room `.d2s` save vs sandbox room isolation
 * - `sessionResumeGraceMs: 0` disabled mode
 * - Non-grace bypasses (`1000`, `CLOSE 0x04`, `1008` backpressure, `1009` oversized frame,
 *   admin `kickPlayer` & `kickAndAcquireAdminHold`, worker crash, bounded C6 server shutdown)
 * - `CONTROL (0x05)` pause / unpause / sandbox state reconciliation across grace
 * - Live half-open TCP takeover (`4000`) & concurrent multi-socket dual-resume race
 * - Real OS `node:worker_threads` driver (`session-resume-worker-driver.ts`).
 */

import { createHash, randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { connect as netConnect, type Socket as NetSocket } from 'node:net'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  REALM_GAME_FRAME_FLAG_RESUME,
  REALM_GAME_FRAME_HEADER_SIZE,
  REALM_GAME_PROTOCOL_VERSION_113C,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsS2cPacket,
  decodeRealmGameControlPayload,
  decodeRealmGameFrame,
  encodeC2sAddStatPoint,
  encodeC2sEnterGame,
  encodeC2sGameLogon,
  encodeC2sLeaveGame,
  encodeRealmGameAckC2s,
  encodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  encodeRealmGameResumeHelloC2s,
  getDefault113cItemDataTables,
  isMonotonicRealmGameSeq,
  nextRealmGameSeq,
  readD2sSave113c,
  uuidStringToBytes,
  verifyD2sChecksum,
  type D2OnlineSessionLost,
  type RealmGameControlPayload,
  type RealmGameHelloS2c,
  type RealmGameResumeEvent,
  type RealmJoinGameTicket,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import type { CharacterStore, RealmStorage } from '../../src/server-host/index.ts'
import {
  DEFAULT_REALM_LIMITS,
  S2cRetransmitBuffer,
  loadRealmServerConfigFromCli,
  resolveRealmServerConfig,
  startRealmServer,
  type RealmLogEntry,
  type RealmServerConfigInput,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  seedCharacterAttributes,
  spawnWithGroupTimeout,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const TABLES = getDefault113cItemDataTables()
const ADMIN_TOKEN = 'session-resume-admin-token-2200'
const WORKER_RESULT_PREFIX = 'SESSION_RESUME_WORKER_RESULT:'

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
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

function makeSyntheticFrame(seq: number, byteLength = 40): Uint8Array {
  const out = new Uint8Array(byteLength)
  out[0] = 0xd2
  out[1] = 0x01
  out[2] = RealmGameFrameType.DATA
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  dv.setUint32(4, seq >>> 0, true)
  for (let i = 8; i < byteLength; i++) {
    out[i] = (seq + i) & 0xff
  }
  return out
}

function encodeMaskedWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength
  let headerLen = 2
  if (len >= 126 && len <= 0xffff) headerLen = 4
  else if (len > 0xffff) headerLen = 10
  const buf = Buffer.allocUnsafe(headerLen + 4 + len)
  buf[0] = 0x80 | (opcode & 0x0f)
  let off = 2
  if (len < 126) {
    buf[1] = 0x80 | len
  } else if (len <= 0xffff) {
    buf[1] = 0x80 | 126
    buf.writeUInt16BE(len, 2)
    off = 4
  } else {
    buf[1] = 0x80 | 127
    buf.writeBigUInt64BE(BigInt(len), 2)
    off = 10
  }
  const mask = randomBytes(4)
  mask.copy(buf, off)
  off += 4
  for (let i = 0; i < len; i++) {
    buf[off + i] = payload[i]! ^ mask[i & 3]!
  }
  return buf
}

async function openRawStallNetWs(port: number, path: string): Promise<{
  readonly socket: NetSocket
  readonly closed: Promise<void>
  readonly frames: Uint8Array[]
  sendBinary(payload: Uint8Array): void
  waitForFrame(index: number, timeoutMs?: number): Promise<Uint8Array>
  stallReading(): void
}> {
  const key = randomBytes(16).toString('base64')
  const expectedAccept = createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64')

  const socket = netConnect({ host: '127.0.0.1', port })
  const closed = new Promise<void>((res) => {
    socket.once('close', () => res())
  })
  socket.on('error', () => {})

  const frames: Uint8Array[] = []
  const waiters: Array<() => void> = []
  let rxBuf = Buffer.alloc(0)
  const wakeAll = (): void => {
    const pending = waiters.splice(0, waiters.length)
    for (const w of pending) w()
  }
  const consumeFrames = (chunk: Buffer): void => {
    if (chunk.byteLength > 0) rxBuf = Buffer.concat([rxBuf, chunk])
    while (rxBuf.byteLength >= 2) {
      const lenByte = rxBuf[1]! & 0x7f
      let payloadLen = lenByte
      let hdrLen = 2
      if (lenByte === 126) {
        if (rxBuf.byteLength < 4) break
        payloadLen = rxBuf.readUInt16BE(2)
        hdrLen = 4
      } else if (lenByte === 127) {
        if (rxBuf.byteLength < 10) break
        payloadLen = Number(rxBuf.readBigUInt64BE(2))
        hdrLen = 10
      }
      if (rxBuf.byteLength < hdrLen + payloadLen) break
      frames.push(new Uint8Array(rxBuf.subarray(hdrLen, hdrLen + payloadLen)))
      rxBuf = rxBuf.subarray(hdrLen + payloadLen)
      wakeAll()
    }
  }
  socket.once('close', wakeAll)

  await new Promise<void>((resolveUpgrade, rejectUpgrade) => {
    let headerBuf = Buffer.alloc(0)
    const onErr = (err: Error): void => rejectUpgrade(err)
    const onData = (chunk: Buffer): void => {
      headerBuf = Buffer.concat([headerBuf, chunk])
      const sep = headerBuf.indexOf('\r\n\r\n')
      if (sep === -1) return
      socket.removeListener('data', onData)
      socket.removeListener('error', onErr)
      const headText = headerBuf.subarray(0, sep).toString('latin1')
      if (!headText.includes('101 ') || !headText.includes(expectedAccept)) {
        rejectUpgrade(new Error(`Unexpected WS upgrade response: ${headText}`))
        return
      }
      const trailing = headerBuf.subarray(sep + 4)
      socket.on('data', consumeFrames)
      if (trailing.byteLength > 0) consumeFrames(trailing)
      resolveUpgrade()
    }
    socket.once('error', onErr)
    socket.on('data', onData)
    socket.once('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Upgrade: websocket\r\n` +
          `Connection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\n` +
          `Sec-WebSocket-Version: 13\r\n\r\n`,
      )
    })
  })

  return {
    socket,
    closed,
    frames,
    sendBinary(payload: Uint8Array): void {
      if (!socket.destroyed && socket.writable) {
        socket.write(encodeMaskedWsFrame(0x02, payload))
      }
    },
    async waitForFrame(index: number, timeoutMs = 5_000): Promise<Uint8Array> {
      const deadline = Date.now() + timeoutMs
      while (frames.length <= index) {
        if (socket.destroyed) {
          throw new Error(`Socket closed before frame #${index} arrived`)
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for frame #${index} (got ${frames.length})`)
        }
        await new Promise<void>((res) => {
          const timer = setTimeout(res, Math.min(remaining, 80))
          waiters.push(() => {
            clearTimeout(timer)
            res()
          })
        })
      }
      return frames[index]!
    },
    stallReading(): void {
      socket.removeListener('data', consumeFrames)
      socket.pause()
    },
  }
}

async function registerLoginAndTicket(
  server: RealmServerHandle,
  opts: {
    readonly username: string
    readonly charName: string
    readonly roomName: string
    readonly classId?: number
    readonly createRoom?: boolean
    readonly seedStatPts?: number
  },
): Promise<{
  readonly sessionToken: string
  readonly ticket: RealmJoinGameTicket
  readonly initialStrength: number
  readonly initialStatPts: number
}> {
  const password = 'ResumePassword123!'
  await fetch(`${server.url}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: opts.username, password }),
  })
  const loginRes = await fetch(`${server.url}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: opts.username, password }),
  })
  const login = (await loginRes.json()) as { readonly sessionToken: string }
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${login.sessionToken}`,
  }
  await fetch(`${server.url}/api/v1/characters`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: opts.charName,
      classId: opts.classId ?? 4,
      expansion: true,
      hardcore: false,
      ladder: true,
    }),
  })
  const seeded = await seedCharacterAttributes(server, opts.charName, {
    statpts: opts.seedStatPts ?? 5,
  })
  if (opts.createRoom !== false) {
    const createRes = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: opts.roomName, charName: opts.charName, difficulty: 0 }),
    })
    expect(createRes.status).toBe(201)
  }
  const joinRes = await fetch(`${server.url}/api/v1/games/${encodeURIComponent(opts.roomName)}/join`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ charName: opts.charName }),
  })
  expect(joinRes.status).toBe(200)
  const ticket = (await joinRes.json()) as RealmJoinGameTicket
  return {
    sessionToken: login.sessionToken,
    ticket,
    initialStrength: seeded.initialStrength,
    initialStatPts: seeded.initialStatPts,
  }
}

interface RawResumeAttemptResult {
  readonly ws: WebSocket
  readonly reply: RealmGameHelloS2c | null
  readonly replyFlags: number
  readonly replyAckSeq: number
  readonly closePromise: Promise<{ readonly code: number; readonly reason: string }>
  readonly dataFrames: Array<{ readonly seq: number; readonly ackSeq: number; readonly payload: Uint8Array }>
  readonly controlPayloads: RealmGameControlPayload[]
}

/**
 * Opens a fresh `/ws/game` socket, sends a `flags=0x01` (or custom flags) resume `HELLO`,
 * resolves once the `HELLO S2C` reply (or early close) arrives, and captures any synchronously
 * flushed S2C `DATA` / `CONTROL` frames without dropping a single byte.
 */
async function attemptRawResume(
  wsGameUrl: string,
  params: {
    readonly sessionToken: string
    readonly gameSessionId: string
    readonly gameId: number
    readonly charName: string
    readonly resumeToken: string
    readonly lastAckSeq: number
    readonly version?: number
    readonly headerSessionIdBytes?: Uint8Array
    readonly flagsOverride?: number
  },
  onLiveData?: (seq: number, payload: Uint8Array) => void,
  onLiveControl?: (ctrl: RealmGameControlPayload) => void,
): Promise<RawResumeAttemptResult> {
  const ws = new WebSocket(wsGameUrl)
  ws.on('error', () => {})

  const dataFrames: Array<{ readonly seq: number; readonly ackSeq: number; readonly payload: Uint8Array }> = []
  const controlPayloads: RealmGameControlPayload[] = []
  let reply: RealmGameHelloS2c | null = null
  let replyFlags = 0
  let replyAckSeq = 0

  let resolveHello!: () => void
  const helloReady = new Promise<void>((res) => {
    resolveHello = res
  })
  let helloDone = false
  const markHelloDone = (): void => {
    if (!helloDone) {
      helloDone = true
      resolveHello()
    }
  }

  const closePromise = new Promise<{ readonly code: number; readonly reason: string }>((res) => {
    ws.once('close', (code: number, reasonBuf: Buffer) => {
      markHelloDone()
      res({ code, reason: reasonBuf.toString('utf8') })
    })
  })

  ws.on('message', (raw: RawData, isBinary: boolean) => {
    if (!isBinary) return
    const bytes = rawDataToUint8(raw)
    const frame = decodeRealmGameFrame(bytes)
    if (frame.frameType === RealmGameFrameType.HELLO && reply === null) {
      replyFlags = frame.flags
      replyAckSeq = frame.ackSeq
      const text = Buffer.from(
        frame.payload.buffer,
        frame.payload.byteOffset,
        frame.payload.byteLength,
      ).toString('utf8')
      reply = JSON.parse(text) as RealmGameHelloS2c
      markHelloDone()
      return
    }
    if (frame.frameType === RealmGameFrameType.DATA) {
      dataFrames.push({ seq: frame.seq, ackSeq: frame.ackSeq, payload: frame.payload })
      onLiveData?.(frame.seq, frame.payload)
    } else if (frame.frameType === RealmGameFrameType.CONTROL) {
      const ctrl = decodeRealmGameControlPayload(frame.payload)
      if (ctrl !== null) {
        controlPayloads.push(ctrl)
        onLiveControl?.(ctrl)
      }
    }
  })

  await new Promise<void>((res, rej) => {
    ws.once('open', () => res())
    ws.once('error', (err: Error) => rej(err))
  })

  const sidBytes = params.headerSessionIdBytes ?? uuidStringToBytes(params.gameSessionId)
  const helloBody = {
    sessionToken: params.sessionToken,
    gameSessionId: params.gameSessionId,
    gameId: params.gameId,
    charName: params.charName,
    version: params.version ?? REALM_GAME_PROTOCOL_VERSION_113C,
    resumeToken: params.resumeToken,
    lastAckSeq: params.lastAckSeq,
  }
  const frameBytes =
    params.flagsOverride !== undefined
      ? encodeRealmGameFrame({
          frameType: RealmGameFrameType.HELLO,
          flags: params.flagsOverride,
          seq: 0,
          ackSeq: params.lastAckSeq >>> 0,
          sessionId: sidBytes,
          payload: new TextEncoder().encode(JSON.stringify(helloBody)),
        })
      : encodeRealmGameResumeHelloC2s(sidBytes, helloBody)

  ws.send(frameBytes)
  await helloReady

  return {
    ws,
    reply,
    replyFlags,
    replyAckSeq,
    closePromise,
    dataFrames,
    controlPayloads,
  }
}

interface RawGameClient {
  readonly sessionToken: string
  readonly ticket: RealmJoinGameTicket
  readonly sidBytes: Uint8Array
  readonly charName: string
  readonly initialStrength: number
  readonly initialStatPts: number
  readonly initialHello: RealmGameHelloS2c
  readonly chatTexts: string[]
  readonly controls: RealmGameControlPayload[]
  readonly rxSeqs: number[]
  latestStatPts: number
  resumeToken: string | null
  resumeGraceMs: number | null
  ws: WebSocket
  closePromise: Promise<{ readonly code: number; readonly reason: string }>
  lastRxSeq: number
  txSeq: number
  monotonicOk: boolean
  sendData(raw113c: Uint8Array, ackSeqOverride?: number): void
  sendAck(ackSeq: number): void
  sendCloseFrame(reason?: string): void
  terminate(): void
  closeClean(code?: number, reason?: string): void
  resume(overrides?: Partial<{
    readonly sessionToken: string
    readonly gameSessionId: string
    readonly gameId: number
    readonly charName: string
    readonly resumeToken: string
    readonly lastAckSeq: number
  }>): Promise<RawResumeAttemptResult>
}

async function openRawGameClient(
  server: RealmServerHandle,
  opts: {
    readonly username: string
    readonly charName: string
    readonly roomName: string
    readonly classId?: number
    readonly createRoom?: boolean
    readonly seedStatPts?: number
    readonly waitForIngameLock?: boolean
  },
): Promise<RawGameClient> {
  const { sessionToken, ticket, initialStrength, initialStatPts } = await registerLoginAndTicket(server, opts)
  const sidBytes = uuidStringToBytes(ticket.gameSessionId)
  const framer = new D2gsS2cFramer()
  const chatTexts: string[] = []
  const controls: RealmGameControlPayload[] = []
  const rxSeqs: number[] = []
  let gotAf01 = false
  let gotLogonSuccess = false

  const client: RawGameClient = {
    sessionToken,
    ticket,
    sidBytes,
    charName: opts.charName,
    initialStrength,
    initialStatPts,
    initialHello: { ok: false, code: 'PENDING', message: 'Pending' },
    chatTexts,
    controls,
    rxSeqs,
    latestStatPts: initialStatPts,
    resumeToken: null,
    resumeGraceMs: null,
    ws: null as unknown as WebSocket,
    closePromise: Promise.resolve({ code: 0, reason: '' }),
    lastRxSeq: 0,
    txSeq: 0,
    monotonicOk: true,
    sendData(raw113c: Uint8Array, ackSeqOverride?: number): void {
      const next = nextRealmGameSeq(client.txSeq)
      client.txSeq = next
      client.ws.send(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          flags: 0,
          seq: next,
          ackSeq: ackSeqOverride !== undefined ? ackSeqOverride : client.lastRxSeq,
          sessionId: sidBytes,
          payload: raw113c,
        }),
      )
    },
    sendAck(ackSeq: number): void {
      client.ws.send(encodeRealmGameAckC2s(sidBytes, ackSeq))
    },
    sendCloseFrame(reason = 'client closing'): void {
      client.ws.send(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.CLOSE,
          flags: 0,
          seq: 0,
          ackSeq: client.lastRxSeq,
          sessionId: sidBytes,
          payload: new TextEncoder().encode(reason),
        }),
      )
    },
    terminate(): void {
      client.ws.terminate()
    },
    closeClean(code = 1000, reason = 'normal close'): void {
      if (client.ws.readyState === WebSocket.OPEN || client.ws.readyState === WebSocket.CONNECTING) {
        client.ws.close(code, reason)
      }
    },
    async resume(overrides) {
      const attempt = await attemptRawResume(
        `${server.wsBaseUrl}/ws/game`,
        {
          sessionToken: overrides?.sessionToken ?? sessionToken,
          gameSessionId: overrides?.gameSessionId ?? ticket.gameSessionId,
          gameId: overrides?.gameId ?? ticket.gameId,
          charName: overrides?.charName ?? opts.charName,
          resumeToken: overrides?.resumeToken ?? client.resumeToken ?? '',
          lastAckSeq: overrides?.lastAckSeq ?? client.lastRxSeq,
        },
        (seq, payload) => ingestData(seq, payload),
        (ctrl) => controls.push(ctrl),
      )
      if (attempt.reply !== null && attempt.reply.ok) {
        client.ws = attempt.ws
        client.closePromise = attempt.closePromise
        if (typeof attempt.reply.resumeToken === 'string') {
          client.resumeToken = attempt.reply.resumeToken
        }
        if (typeof attempt.reply.resumeGraceMs === 'number') {
          client.resumeGraceMs = attempt.reply.resumeGraceMs
        }
      }
      return attempt
    },
  }

  const ingestData = (seq: number, payload: Uint8Array): void => {
    if (!isMonotonicRealmGameSeq(client.lastRxSeq, seq)) {
      client.monotonicOk = false
    }
    client.lastRxSeq = seq
    rxSeqs.push(seq)
    if (payload.byteLength === 0) return
    const packets = framer.push(payload)
    for (const pkt of packets) {
      const op = pkt.bytes[0]
      if (op === 0xaf) {
        gotAf01 = true
      } else if (op === 0x02) {
        gotLogonSuccess = true
      } else if (op === 0x26) {
        const ev = decodeD2gsS2cPacket(pkt.bytes, { tables: TABLES, encoding: 'gbk', rttMs: 0 })
        if (ev.type === 'Chat' && typeof ev.text === 'string') {
          chatTexts.push(ev.text)
        }
      } else if (op === 0x1d || op === 0x1e || op === 0x1f) {
        const ev = decodeD2gsS2cPacket(pkt.bytes, { tables: TABLES, encoding: 'gbk', rttMs: 0 })
        if (ev.type === 'StatSet' && ev.stat === 4) {
          client.latestStatPts = ev.value
        }
      }
    }
  }

  const ws = new WebSocket(`${server.wsBaseUrl}/ws/game`)
  ws.on('error', () => {})
  client.ws = ws
  client.closePromise = new Promise<{ readonly code: number; readonly reason: string }>((res) => {
    ws.once('close', (code: number, reasonBuf: Buffer) => {
      res({ code, reason: reasonBuf.toString('utf8') })
    })
  })

  let resolveInitialHello!: (reply: RealmGameHelloS2c) => void
  const initialHelloPromise = new Promise<RealmGameHelloS2c>((res) => {
    resolveInitialHello = res
  })
  let gotInitialHello = false

  ws.on('message', (raw: RawData, isBinary: boolean) => {
    if (!isBinary) return
    const frame = decodeRealmGameFrame(rawDataToUint8(raw))
    if (frame.frameType === RealmGameFrameType.HELLO && !gotInitialHello) {
      gotInitialHello = true
      const text = Buffer.from(
        frame.payload.buffer,
        frame.payload.byteOffset,
        frame.payload.byteLength,
      ).toString('utf8')
      const parsed = JSON.parse(text) as RealmGameHelloS2c
      ;(client as { initialHello: RealmGameHelloS2c }).initialHello = parsed
      if (parsed.ok) {
        client.resumeToken = typeof parsed.resumeToken === 'string' ? parsed.resumeToken : null
        client.resumeGraceMs = typeof parsed.resumeGraceMs === 'number' ? parsed.resumeGraceMs : null
      }
      resolveInitialHello(parsed)
      return
    }
    if (frame.frameType === RealmGameFrameType.DATA) {
      ingestData(frame.seq, frame.payload)
    } else if (frame.frameType === RealmGameFrameType.CONTROL) {
      const ctrl = decodeRealmGameControlPayload(frame.payload)
      if (ctrl !== null) controls.push(ctrl)
    }
  })

  await new Promise<void>((res, rej) => {
    ws.once('open', () => res())
    ws.once('error', (err: Error) => rej(err))
  })

  ws.send(
    encodeRealmGameHelloC2s(sidBytes, {
      sessionToken,
      gameSessionId: ticket.gameSessionId,
      gameId: ticket.gameId,
      gameToken: ticket.gameToken,
      charName: opts.charName,
      version: REALM_GAME_PROTOCOL_VERSION_113C,
    }),
  )

  const helloReply = await initialHelloPromise
  expect(helloReply.ok).toBe(true)

  await waitUntil(() => gotAf01, 5_000, 15, 'S2C [0xAF, 0x01]')
  client.sendData(
    encodeC2sGameLogon({
      gameHash: ticket.gameToken,
      gameToken: ticket.gameId,
      charClass: opts.classId ?? 4,
      charName: opts.charName,
      expansion: true,
    }),
  )
  await waitUntil(() => gotLogonSuccess, 5_000, 15, 'S2C 0x02 GameLogonSuccess')
  client.sendData(encodeC2sEnterGame())
  if (opts.waitForIngameLock !== false) {
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(opts.charName))?.state === 'ingame',
      8_000,
      20,
      `${opts.charName} ingame lock`,
    )
  }
  await waitUntil(
    () => server.listOnlinePlayers().some((p) => p.charName === opts.charName && p.entered),
    5_000,
    20,
    `${opts.charName} entered`,
  )

  return client
}

// ─── 1. Pure Unit Tests: S2cRetransmitBuffer & Config / CLI Precedence ───────

describe('Issue #2200 Unit Tests: S2cRetransmitBuffer & Resume Limits Config', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  it('enqueues, copies defensively, reclaims on valid ACK, replays ascending slices, and clears cleanly', () => {
    const buf = new S2cRetransmitBuffer({ maxFrames: 16, maxBytes: 4_096 })
    expect(buf.size).toBe(0)
    expect(buf.bufferedBytes).toBe(0)
    expect(buf.txSeq).toBe(0)
    expect(buf.peerAckSeq).toBe(0)

    // Empty buffer: getFramesAfter(0) succeeds empty; non-zero is FUTURE_SEQ.
    expect(buf.getFramesAfter(0)).toEqual({ ok: true, logicalAck: 0, frames: [] })
    expect(buf.getFramesAfter(1)).toEqual({ ok: false, reason: 'FUTURE_SEQ' })
    expect(buf.acknowledge(1)).toEqual({ accepted: false, reclaimedFrames: 0, reclaimedBytes: 0 })

    // Push 5 frames; mutate input after push to confirm defensive copy.
    const f1 = makeSyntheticFrame(1, 32)
    buf.push(f1, 1)
    f1.fill(0xee)
    for (let s = 2; s <= 5; s++) {
      buf.push(makeSyntheticFrame(s, 32), s)
    }
    expect(buf.size).toBe(5)
    expect(buf.bufferedBytes).toBe(160)
    expect(buf.txSeq).toBe(5)
    expect(buf.txLogical).toBe(5)

    const all = buf.getFramesAfter(0)
    expect(all.ok).toBe(true)
    if (all.ok) {
      expect(all.frames.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
      expect(all.frames[0]!.frame[0]).toBe(0xd2)
    }

    const tail = buf.getFramesAfter(3)
    expect(tail.ok).toBe(true)
    if (tail.ok) {
      expect(tail.frames.map((e) => e.seq)).toEqual([4, 5])
    }
    expect(buf.getFramesAfter(5)).toEqual({ ok: true, logicalAck: 5, frames: [] })

    // Valid ACK(3) reclaims 1..3 immediately.
    const ackRes = buf.acknowledge(3)
    expect(ackRes).toEqual({ accepted: true, reclaimedFrames: 3, reclaimedBytes: 96 })
    expect(buf.size).toBe(2)
    expect(buf.bufferedBytes).toBe(64)
    expect(buf.peerAckSeq).toBe(3)
    expect(buf.minResumableLogical).toBe(3)

    // Already reclaimed seq (< minResumableLogical) overflows; exact watermark (3) succeeds.
    expect(buf.getFramesAfter(2)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })
    const after3 = buf.getFramesAfter(3)
    expect(after3.ok).toBe(true)
    if (after3.ok) {
      expect(after3.frames.map((e) => e.seq)).toEqual([4, 5])
    }

    buf.clear()
    expect(buf.size).toBe(0)
    expect(buf.bufferedBytes).toBe(0)
    expect(buf.getFramesAfter(3)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })
    expect(buf.getFramesAfter(5)).toEqual({ ok: true, logicalAck: 5, frames: [] })
  })

  it('safely ignores zero, duplicate, stale, out-of-order, and future/spoofed ACKs with zero state mutation', () => {
    const buf = new S2cRetransmitBuffer({ maxFrames: 16, maxBytes: 4_096 })
    for (let s = 1; s <= 5; s++) {
      buf.push(makeSyntheticFrame(s, 36), s)
    }
    // peerAckSeq === 0 spoofing attack: 0xFFFF_FFFF MUST be rejected as future when txLogical = 5!
    expect(buf.acknowledge(0xffff_ffff)).toEqual({ accepted: false, reclaimedFrames: 0, reclaimedBytes: 0 })
    expect(buf.getFramesAfter(0xffff_ffff)).toEqual({ ok: false, reason: 'FUTURE_SEQ' })
    expect(buf.size).toBe(5)

    // Advance watermark to 3.
    expect(buf.acknowledge(3).accepted).toBe(true)
    expect(buf.size).toBe(2)

    const badAcks = [0, 1, 2, 3, 6, 999_999, 0xffff_ffff, -1, 1.5, 0x1_0000_0000]
    for (const bad of badAcks) {
      expect(buf.acknowledge(bad)).toEqual({ accepted: false, reclaimedFrames: 0, reclaimedBytes: 0 })
      expect(buf.peerAckSeq).toBe(3)
      expect(buf.size).toBe(2)
      expect(buf.bufferedBytes).toBe(72)
    }
    expect(buf.getFramesAfter(6)).toEqual({ ok: false, reason: 'FUTURE_SEQ' })
    expect(buf.getFramesAfter(0xffff_ffff)).toEqual({ ok: false, reason: 'FUTURE_SEQ' })
  })

  it('handles u32 wraparound (0xFFFF_FFFE -> 0xFFFF_FFFF -> 1 -> 2, skipping 0) cleanly', () => {
    const buf = new S2cRetransmitBuffer({ maxFrames: 16, maxBytes: 4_096 })
    const seqs = [0xffff_fffe, 0xffff_ffff, 1, 2] as const
    for (const s of seqs) {
      buf.push(makeSyntheticFrame(s, 32), s)
    }
    expect(buf.txSeq).toBe(2)
    expect(buf.txLogical).toBe(4)

    // Unpushed predecessor 0xFFFF_FFFD and future 3 are rejected as FUTURE_SEQ.
    expect(buf.getFramesAfter(0xffff_fffd)).toEqual({ ok: false, reason: 'FUTURE_SEQ' })
    expect(buf.getFramesAfter(3)).toEqual({ ok: false, reason: 'FUTURE_SEQ' })

    const afterFe = buf.getFramesAfter(0xffff_fffe)
    expect(afterFe.ok).toBe(true)
    if (afterFe.ok) {
      expect(afterFe.frames.map((e) => e.seq)).toEqual([0xffff_ffff, 1, 2])
    }

    // ACK across wrap boundary reclaims 0xFFFF_FFFE & 0xFFFF_FFFF and leaves [1, 2].
    const ackFf = buf.acknowledge(0xffff_ffff)
    expect(ackFf).toEqual({ accepted: true, reclaimedFrames: 2, reclaimedBytes: 64 })
    expect(buf.peerAckSeq).toBe(0xffff_ffff)
    expect(buf.size).toBe(2)

    const after1 = buf.getFramesAfter(1)
    expect(after1.ok).toBe(true)
    if (after1.ok) {
      expect(after1.frames.map((e) => e.seq)).toEqual([2])
    }

    expect(buf.acknowledge(1).accepted).toBe(true)
    // Stale pre-wrap ACK 0xFFFF_FFFF and future ACK 3 are ignored.
    expect(buf.acknowledge(0xffff_ffff).accepted).toBe(false)
    expect(buf.acknowledge(3).accepted).toBe(false)
    expect(buf.peerAckSeq).toBe(1)
    expect(buf.size).toBe(1)
  })

  it('enforces maxFrames, maxBytes, single oversized frame eviction, zero caps, and head compaction', () => {
    // 1. Frame-count cap (maxFrames = 3)
    const frameCap = new S2cRetransmitBuffer({ maxFrames: 3, maxBytes: 10_000 })
    for (let s = 1; s <= 5; s++) {
      frameCap.push(makeSyntheticFrame(s, 32), s)
      expect(frameCap.size).toBeLessThanOrEqual(3)
    }
    expect(frameCap.size).toBe(3)
    expect(frameCap.getFramesAfter(0)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })
    expect(frameCap.getFramesAfter(1)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })
    const after2 = frameCap.getFramesAfter(2)
    expect(after2.ok).toBe(true)
    if (after2.ok) {
      expect(after2.frames.map((e) => e.seq)).toEqual([3, 4, 5])
    }

    // 2. Byte-budget cap (maxBytes = 100, each frame 40 bytes -> holds max 2 frames = 80B)
    const byteCap = new S2cRetransmitBuffer({ maxFrames: 16, maxBytes: 100 })
    for (let s = 1; s <= 4; s++) {
      byteCap.push(makeSyntheticFrame(s, 40), s)
      expect(byteCap.bufferedBytes).toBeLessThanOrEqual(100)
    }
    expect(byteCap.size).toBe(2)
    expect(byteCap.bufferedBytes).toBe(80)
    expect(byteCap.getFramesAfter(1)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })
    const byteAfter2 = byteCap.getFramesAfter(2)
    expect(byteAfter2.ok).toBe(true)
    if (byteAfter2.ok) {
      expect(byteAfter2.frames.map((e) => e.seq)).toEqual([3, 4])
    }

    // 3. Single oversized frame (> maxBytes) evicts everything cleanly
    byteCap.push(makeSyntheticFrame(5, 120), 5)
    expect(byteCap.size).toBe(0)
    expect(byteCap.bufferedBytes).toBe(0)
    expect(byteCap.getFramesAfter(4)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })
    expect(byteCap.getFramesAfter(5)).toEqual({ ok: true, logicalAck: 5, frames: [] })

    // 4. Zero-cap buffers retain nothing
    const zeroFrames = new S2cRetransmitBuffer({ maxFrames: 0, maxBytes: 1024 })
    zeroFrames.push(makeSyntheticFrame(1, 32), 1)
    expect(zeroFrames.size).toBe(0)
    expect(zeroFrames.bufferedBytes).toBe(0)
    expect(zeroFrames.getFramesAfter(0)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })

    const zeroBytes = new S2cRetransmitBuffer({ maxFrames: 16, maxBytes: 0 })
    zeroBytes.push(makeSyntheticFrame(1, 32), 1)
    expect(zeroBytes.size).toBe(0)
    expect(zeroBytes.bufferedBytes).toBe(0)
    expect(zeroBytes.getFramesAfter(0)).toEqual({ ok: false, reason: 'BUFFER_OVERFLOW' })

    // 5. >100 pushes & ACKs exercise internal head compaction cleanly
    const compactBuf = new S2cRetransmitBuffer({ maxFrames: 32, maxBytes: 8_192 })
    for (let s = 1; s <= 150; s++) {
      compactBuf.push(makeSyntheticFrame(s, 32), s)
      if (s > 10) {
        expect(compactBuf.acknowledge(s - 10).accepted).toBe(true)
      }
      expect(compactBuf.size).toBeLessThanOrEqual(32)
    }
    expect(compactBuf.size).toBe(10)
    const finalSlice = compactBuf.getFramesAfter(140)
    expect(finalSlice.ok).toBe(true)
    if (finalSlice.ok) {
      expect(finalSlice.frames.map((e) => e.seq)).toEqual([
        141, 142, 143, 144, 145, 146, 147, 148, 149, 150,
      ])
    }
  })

  it('resolves resume limit defaults, validates bounds, enforces file < env < CLI, and preserves sibling limits', () => {
    expect(DEFAULT_REALM_LIMITS.sessionResumeGraceMs).toBe(30_000)
    expect(DEFAULT_REALM_LIMITS.maxResumeBufferFrames).toBe(512)
    expect(DEFAULT_REALM_LIMITS.maxResumeBufferBytes).toBe(512 * 1024)

    const dir = makeTempRealmDir('sr-cfg-')
    tempDirs.push(dir)

    // Bounds validation
    expect(() =>
      resolveRealmServerConfig({
        tls: false,
        dataDir: dir,
        allowSyntheticWorldForTests: true,
        drlgBundleDir: null,
        limits: { sessionResumeGraceMs: -1 },
      }),
    ).toThrow(RangeError)
    expect(() =>
      resolveRealmServerConfig({
        tls: false,
        dataDir: dir,
        allowSyntheticWorldForTests: true,
        drlgBundleDir: null,
        limits: { sessionResumeGraceMs: 300_001 },
      }),
    ).toThrow(RangeError)
    expect(() =>
      resolveRealmServerConfig({
        tls: false,
        dataDir: dir,
        allowSyntheticWorldForTests: true,
        drlgBundleDir: null,
        limits: { maxResumeBufferFrames: 65_537 },
      }),
    ).toThrow(RangeError)
    expect(() =>
      resolveRealmServerConfig({
        tls: false,
        dataDir: dir,
        allowSyntheticWorldForTests: true,
        drlgBundleDir: null,
        limits: { maxResumeBufferBytes: 16 * 1024 * 1024 + 1 },
      }),
    ).toThrow(RangeError)

    // file < env < CLI precedence + sibling limits preservation
    const cfgPath = join(dir, 'realm.json')
    writeFileSync(
      cfgPath,
      JSON.stringify({
        tls: false,
        dataDir: dir,
        limits: {
          maxConnectionsPerIp: 77,
          sessionResumeGraceMs: 12_000,
          maxResumeBufferFrames: 128,
          maxResumeBufferBytes: 65_536,
        },
      }),
    )

    const fromEnv = loadRealmServerConfigFromCli([`--config=${cfgPath}`], {
      REALM_SERVER_SESSION_RESUME_GRACE_MS: '15000',
      REALM_SERVER_MAX_RESUME_BUFFER_FRAMES: '256',
    })
    expect(fromEnv.limits?.maxConnectionsPerIp).toBe(77)
    expect(fromEnv.limits?.sessionResumeGraceMs).toBe(15_000)
    expect(fromEnv.limits?.maxResumeBufferFrames).toBe(256)
    expect(fromEnv.limits?.maxResumeBufferBytes).toBe(65_536)

    const fromCli = loadRealmServerConfigFromCli(
      [
        `--config=${cfgPath}`,
        '--session-resume-grace-ms=0',
        '--max-resume-buffer-bytes=131072',
      ],
      {
        REALM_SERVER_SESSION_RESUME_GRACE_MS: '15000',
        REALM_SERVER_MAX_RESUME_BUFFER_FRAMES: '256',
        REALM_SERVER_MAX_RESUME_BUFFER_BYTES: '99999',
      },
    )
    expect(fromCli.limits?.maxConnectionsPerIp).toBe(77)
    expect(fromCli.limits?.sessionResumeGraceMs).toBe(0)
    expect(fromCli.limits?.maxResumeBufferFrames).toBe(256)
    expect(fromCli.limits?.maxResumeBufferBytes).toBe(131_072)
  })
})

// ─── 2. Live Daemon Integration, Security & Concurrency Tests ────────────────

describe('Issue #2200 Live Daemon Integration, Security & Concurrency', () => {
  const servers: RealmServerHandle[] = []
  const tempDirs: string[] = []
  const cleanupCallbacks: Array<() => void> = []

  afterEach(async () => {
    while (cleanupCallbacks.length > 0) {
      cleanupCallbacks.pop()!()
    }
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  }, 25_000)

  async function bootServer(overrides?: Partial<RealmServerConfigInput>): Promise<{
    readonly server: RealmServerHandle
    readonly dir: string
    readonly logLines: string[]
    readonly logEntries: RealmLogEntry[]
  }> {
    const dir = makeTempRealmDir('sr-daemon-')
    tempDirs.push(dir)
    const logLines: string[] = []
    const logEntries: RealmLogEntry[] = []
    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      tickIntervalMs: 25,
      gameHelloTimeoutMs: 1_000,
      c2sLogonTimeoutMs: 4_000,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'debug',
      logSink: (entry, line) => {
        logEntries.push(entry)
        logLines.push(line)
      },
      limits: {
        sessionResumeGraceMs: 10_000,
        maxResumeBufferFrames: 512,
        maxResumeBufferBytes: 512 * 1024,
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 2_000, windowMs: 60_000, burst: 2_000 },
        },
        ...(overrides?.limits ?? {}),
      },
      ...overrides,
      ...(overrides?.limits !== undefined
        ? {
            limits: {
              sessionResumeGraceMs: 10_000,
              maxResumeBufferFrames: 512,
              maxResumeBufferBytes: 512 * 1024,
              maxConnectionsPerIp: 64,
              rateLimit: {
                register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
                login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
                api: { maxRequests: 2_000, windowMs: 60_000, burst: 2_000 },
              },
              ...overrides.limits,
            },
          }
        : {}),
    })
    servers.push(server)
    return { server, dir, logLines, logEntries }
  }

  it('resumes seamlessly after 1006 drop with gap-free S2C replay, rotates single-use token, rejects old token replay, supports 2nd consecutive resume, and saves .d2s', async () => {
    const { server, logLines } = await bootServer()
    const client = await openRawGameClient(server, {
      username: 'resumemain',
      charName: 'ResumeHero',
      roomName: 'ResumeRoom1',
    })

    const token1 = client.resumeToken
    expect(typeof token1).toBe('string')
    expect(token1!.length).toBeGreaterThanOrEqual(20)
    expect(client.resumeGraceMs).toBe(10_000)

    // Pre-drop stat mutation (+1 Strength).
    client.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(() => client.latestStatPts === client.initialStatPts - 1, 5_000, 20, 'pre-drop stat')

    // Abrupt TCP drop (1006).
    const seqBeforeDrop = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20, 'enter grace')

    const playerDuringGrace = server.listOnlinePlayers().find((p) => p.charName === 'ResumeHero')
    expect(playerDuringGrace?.inGrace).toBe(true)
    expect(typeof playerDuringGrace?.disconnectedAt).toBe('number')
    expect((await server.storage.locks.getCharLock('ResumeHero'))?.state).toBe('ingame')

    // Broadcast 3 S2C 0x26 messages while client is disconnected.
    const missedMsgs = ['MISSED_ALPHA', 'MISSED_BETA', 'MISSED_GAMMA'] as const
    for (const m of missedMsgs) {
      await server.broadcast({ scope: 'room', gameId: client.ticket.gameId, message: m })
    }
    await sleep(80)

    // Resume #1 with token1 + lastAckSeq.
    const res1 = await client.resume({ lastAckSeq: seqBeforeDrop })
    expect(res1.reply).not.toBeNull()
    expect(res1.reply!.ok).toBe(true)
    expect(res1.replyFlags).toBe(REALM_GAME_FRAME_FLAG_RESUME)
    if (res1.reply!.ok) {
      expect(res1.reply!.resumed).toBe(true)
      expect(typeof res1.reply!.resumeToken).toBe('string')
      expect(res1.reply!.resumeToken).not.toBe(token1)
      expect(res1.reply!.serverSeq).toBeGreaterThan(seqBeforeDrop)
      expect(res1.reply!.serverAckSeq).toBe(client.txSeq)
    }

    const token2 = client.resumeToken!
    expect(token2).not.toBe(token1)

    // All 3 missed S2C broadcasts arrive immediately in exact order with monotonic gap-free seqs!
    await waitUntil(
      () => missedMsgs.every((m) => client.chatTexts.includes(m)),
      5_000,
      20,
      'missed broadcasts replayed',
    )
    const idx0 = client.chatTexts.indexOf('MISSED_ALPHA')
    const idx1 = client.chatTexts.indexOf('MISSED_BETA')
    const idx2 = client.chatTexts.indexOf('MISSED_GAMMA')
    expect(idx0).toBeGreaterThanOrEqual(0)
    expect(idx1).toBeGreaterThan(idx0)
    expect(idx2).toBeGreaterThan(idx1)
    expect(client.monotonicOk).toBe(true)
    expect(server.gameManager.graceClientCount).toBe(0)

    // Single-use token replay rejection: replaying old token1 MUST fail 4001 WITHOUT disturbing live socket!
    const staleReplay = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: token1!,
      lastAckSeq: client.lastRxSeq,
    })
    expect(staleReplay.reply).toEqual({
      ok: false,
      code: 'RESUME_INVALID',
      message: expect.any(String),
    })
    expect((await staleReplay.closePromise).code).toBe(4001)

    // Live socket must still be alive & receive new broadcast!
    await server.broadcast({ scope: 'room', gameId: client.ticket.gameId, message: 'STILL_ALIVE_1' })
    await waitUntil(() => client.chatTexts.includes('STILL_ALIVE_1'), 5_000, 20, 'live after stale replay')

    // 2nd consecutive drop + resume using rotated token2!
    const seqBeforeDrop2 = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20, 'enter 2nd grace')
    await server.broadcast({ scope: 'room', gameId: client.ticket.gameId, message: 'MISSED_SECOND_DROP' })
    await sleep(80)

    const res2 = await client.resume({ resumeToken: token2, lastAckSeq: seqBeforeDrop2 })
    expect(res2.reply?.ok).toBe(true)
    expect(client.resumeToken).not.toBe(token2)
    await waitUntil(() => client.chatTexts.includes('MISSED_SECOND_DROP'), 5_000, 20, '2nd drop replay')
    expect(client.monotonicOk).toBe(true)

    // Post-resume C2S action (+1 Strength) + clean leave -> valid .d2s with +2 Strength & lock released.
    client.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(() => client.latestStatPts === client.initialStatPts - 2, 5_000, 20, 'post-resume stat')
    client.sendData(encodeC2sLeaveGame())
    client.closeClean(1000, 'done')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('ResumeHero')) === null,
      8_000,
      25,
      'lock released after clean leave',
    )

    const saved = await server.storage.characters.get('ResumeHero')
    expect(saved).not.toBeNull()
    expect(verifyD2sChecksum(saved!.d2sBytes)).toBe(true)
    const decoded = readD2sSave113c(saved!.d2sBytes, TABLES)
    expect(decoded.attributes.strength).toBe(client.initialStrength + 2)
    expect(decoded.attributes.statpts).toBe(client.initialStatPts - 2)

    // Raw resume tokens MUST NEVER appear in RealmLogger output!
    const allLogs = logLines.join('\n')
    expect(allLogs).not.toContain(token1!)
    expect(allLogs).not.toContain(token2)
    expect(allLogs).not.toContain(client.resumeToken!)
  }, 25_000)

  it('auto-resumes transparently through createRealmOnlineFlow against live daemon without firing onGameDisconnected', async () => {
    const { server } = await bootServer()
    let activeGameWs: WebSocket | null = null
    let gameWsCount = 0
    let reconnectGate: Promise<void> | null = null

    const WebSocketCtor: RealmWebSocketCtor = class FlowGatedWs implements RealmWebSocketLike {
      binaryType = 'arraybuffer'
      onopen: ((ev: unknown) => void) | null = null
      onmessage: ((ev: { readonly data: unknown }) => void) | null = null
      onerror: ((ev: unknown) => void) | null = null
      onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
      private ws: WebSocket | null = null
      private closedBeforeOpen = false

      constructor(url: string, protocols?: string | string[]) {
        const isGame = url.endsWith('/ws/game')
        if (isGame) gameWsCount++
        const gate = isGame && gameWsCount > 1 ? reconnectGate : null
        const connectNow = (): void => {
          if (this.closedBeforeOpen) return
          const sock = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
          this.ws = sock
          if (isGame) activeGameWs = sock
          sock.on('open', () => this.onopen?.({}))
          sock.on('message', (data: RawData, isBinary: boolean) => {
            if (isBinary) {
              const bytes = rawDataToUint8(data)
              const copy = new Uint8Array(bytes.byteLength)
              copy.set(bytes)
              this.onmessage?.({ data: copy.buffer })
            } else {
              this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
            }
          })
          sock.on('error', (err: Error) => this.onerror?.(err))
          sock.on('close', (code: number, reasonBuf: Buffer) => {
            this.onclose?.({ code, reason: reasonBuf.toString('utf8') })
          })
        }
        if (gate !== null) {
          void gate.then(() => connectNow())
        } else {
          connectNow()
        }
      }

      get readyState(): number {
        if (this.closedBeforeOpen) return WebSocket.CLOSED
        return this.ws !== null ? this.ws.readyState : WebSocket.CONNECTING
      }

      get bufferedAmount(): number {
        return this.ws !== null ? this.ws.bufferedAmount : 0
      }

      send(data: string | Uint8Array): void {
        if (this.ws === null) throw new Error('Not connected')
        this.ws.send(data)
      }

      close(code?: number, reason?: string): void {
        this.closedBeforeOpen = true
        if (
          this.ws !== null &&
          (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
        ) {
          if (code !== undefined) this.ws.close(code, reason)
          else this.ws.close()
        }
      }
    }

    const flow = createRealmOnlineFlow({
      baseUrl: server.url,
      WebSocketCtor,
      itemTables: TABLES,
      sessionResume: {
        enabled: true,
        maxAttempts: 3,
        retryDelaysMs: [40, 120, 250],
      },
    })
    const resumeEvents: RealmGameResumeEvent[] = []
    const gameDrops: D2OnlineSessionLost[] = []
    const sessionLosses: D2OnlineSessionLost[] = []
    flow.onGameResume?.((ev) => resumeEvents.push(ev))
    flow.onGameDisconnected?.((ev) => gameDrops.push(ev))
    flow.onSessionLost((ev) => sessionLosses.push(ev))

    try {
      await flow.createAccount('flowres1', 'FlowPass123!')
      await flow.login('flowres1', 'FlowPass123!')
      await flow.enterRealm()
      await flow.createCharacter({ name: 'FlowResHero', classId: 1 })
      await flow.selectCharacter('FlowResHero')
      await flow.createGame({ name: 'FlowResRoom', difficulty: 0 })
      const adapter = await flow.joinGame('FlowResRoom')

      const heard: string[] = []
      adapter.onEvent((ev) => {
        if (ev.type === 'Chat' && typeof ev.text === 'string') heard.push(ev.text)
      })
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('FlowResHero'))?.state === 'ingame',
        8_000,
        20,
      )
      const room = server.listRooms().find((r) => r.name === 'FlowResRoom')!

      let releaseGate!: () => void
      reconnectGate = new Promise<void>((res) => {
        releaseGate = res
      })
      activeGameWs!.terminate()

      await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20, 'flow enter grace')
      await server.broadcast({ scope: 'room', gameId: room.gameId, message: 'FLOW_REPLAY_ONE' })
      await server.broadcast({ scope: 'room', gameId: room.gameId, message: 'FLOW_REPLAY_TWO' })
      await sleep(80)

      releaseGate()
      await waitUntil(
        () => heard.includes('FLOW_REPLAY_ONE') && heard.includes('FLOW_REPLAY_TWO'),
        8_000,
        25,
        'flow replayed broadcasts',
      )
      expect(flow.state).toBe('ingame')
      expect(gameDrops).toEqual([])
      expect(sessionLosses).toEqual([])
      expect(resumeEvents.map((e) => e.kind)).toEqual(['reconnecting', 'resumed'])

      await flow.leaveToLobby()
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('FlowResHero')) === null,
        8_000,
        25,
      )
    } finally {
      await flow.close().catch(() => {})
    }
  }, 25_000)

  it('isolates forged/wrong-identity/wrong-token/bad-flags probes without disturbing grace, rejects ?resumeToken=, and aborts grace on authenticated future lastAckSeq', async () => {
    const { server, logLines } = await bootServer()

    // Query-string ?resumeToken= and ?resume_token= rejected immediately with 4001 & zero log leaks.
    const secretQ1 = 'QUERY_RESUME_SECRET_111'
    const secretQ2 = 'QUERY_RESUME_SECRET_222'
    const q1 = await openRawWsProbe(`${server.wsBaseUrl}/ws/game?resumeToken=${secretQ1}`)
    expect((await q1.closed).code).toBe(4001)
    const q2 = await openRawWsProbe(`${server.wsBaseUrl}/ws/game?resume_token=${secretQ2}`)
    expect((await q2.closed).code).toBe(4001)
    expect(logLines.join('\n')).not.toContain(secretQ1)
    expect(logLines.join('\n')).not.toContain(secretQ2)

    // Register an attacker account with its own valid bearer sessionToken.
    await fetch(`${server.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'attacker1', password: 'AttackPass123!' }),
    })
    const attackerLogin = (await (
      await fetch(`${server.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'attacker1', password: 'AttackPass123!' }),
      })
    ).json()) as { readonly sessionToken: string }

    const client = await openRawGameClient(server, {
      username: 'victim1',
      charName: 'VictimHero',
      roomName: 'AntiDosRoom',
    })
    const realToken = client.resumeToken!
    const seqBeforeDrop = client.lastRxSeq

    // Drop into grace window.
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)

    // 1. Wrong resumeToken (even paired with impossible future lastAckSeq!) -> 4001, grace untouched.
    const badTok = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: 'forged-resume-token-00000000000000000',
      lastAckSeq: 0xffff_ffff,
    })
    expect(badTok.reply?.ok).toBe(false)
    if (badTok.reply && !badTok.reply.ok) expect(badTok.reply.code).toBe('RESUME_INVALID')
    expect((await badTok.closePromise).code).toBe(4001)

    // 2. Wrong account sessionToken -> 4001, grace untouched.
    const wrongAcct = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: attackerLogin.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: realToken,
      lastAckSeq: seqBeforeDrop,
    })
    expect(wrongAcct.reply?.ok).toBe(false)
    if (wrongAcct.reply && !wrongAcct.reply.ok) expect(wrongAcct.reply.code).toBe('RESUME_INVALID')
    expect((await wrongAcct.closePromise).code).toBe(4001)

    // 3. Wrong charName -> 4001, grace untouched.
    const wrongChar = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: 'OtherHero',
      resumeToken: realToken,
      lastAckSeq: seqBeforeDrop,
    })
    expect(wrongChar.reply?.ok).toBe(false)
    if (wrongChar.reply && !wrongChar.reply.ok) expect(wrongChar.reply.code).toBe('RESUME_INVALID')
    expect((await wrongChar.closePromise).code).toBe(4001)

    // 4. Wrong gameId -> 4001, grace untouched.
    const wrongGame = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId + 1,
      charName: client.charName,
      resumeToken: realToken,
      lastAckSeq: seqBeforeDrop,
    })
    expect(wrongGame.reply?.ok).toBe(false)
    if (wrongGame.reply && !wrongGame.reply.ok) expect(wrongGame.reply.code).toBe('RESUME_INVALID')
    expect((await wrongGame.closePromise).code).toBe(4001)

    // 5. Unknown gameSessionId -> 4002 RESUME_INVALID.
    const unknownSid = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: '11111111-2222-4333-8444-555555555555',
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: realToken,
      lastAckSeq: seqBeforeDrop,
    })
    expect(unknownSid.reply?.ok).toBe(false)
    if (unknownSid.reply && !unknownSid.reply.ok) expect(unknownSid.reply.code).toBe('RESUME_INVALID')
    expect((await unknownSid.closePromise).code).toBe(4002)

    // 6. Unknown HELLO flags bit (0x02) -> 4002 PROTOCOL_ERROR.
    const badFlags = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: realToken,
      lastAckSeq: seqBeforeDrop,
      flagsOverride: 0x02,
    })
    expect(badFlags.reply?.ok).toBe(false)
    if (badFlags.reply && !badFlags.reply.ok) expect(badFlags.reply.code).toBe('PROTOCOL_ERROR')
    expect((await badFlags.closePromise).code).toBe(4002)

    // Real player's grace state & token MUST remain 100% intact and succeed!
    expect(server.gameManager.graceClientCount).toBe(1)
    const okRes = await client.resume({ resumeToken: realToken, lastAckSeq: seqBeforeDrop })
    expect(okRes.reply?.ok).toBe(true)
    expect(server.gameManager.graceClientCount).toBe(0)

    // Authenticated owner sending impossible future lastAckSeq -> 4002 RESUME_INVALID + immediate teardown & unlock!
    const rotatedTok = client.resumeToken!
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)
    const futureRes = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: rotatedTok,
      lastAckSeq: 0xffff_ffff,
    })
    expect(futureRes.reply?.ok).toBe(false)
    if (futureRes.reply && !futureRes.reply.ok) expect(futureRes.reply.code).toBe('RESUME_INVALID')
    expect((await futureRes.closePromise).code).toBe(4002)
    await waitUntil(
      async () =>
        server.gameManager.graceClientCount === 0 &&
        (await server.storage.locks.getCharLock('VictimHero')) === null,
      8_000,
      25,
      'lock released after authenticated future seq abort',
    )
  }, 25_000)

  it('safely ignores zero, duplicate, stale, and future 0x03 ACK over live /ws/game and reclaims cleanly on valid ACK', async () => {
    const { server } = await bootServer()
    const client = await openRawGameClient(server, {
      username: 'ackuser1',
      charName: 'AckHero',
      roomName: 'AckRoom1',
    })

    const baseSeq = client.lastRxSeq
    expect(baseSeq).toBeGreaterThanOrEqual(2)

    // Send malformed/out-of-order/zero/future 0x03 ACK frames; socket must stay open & healthy.
    client.sendAck(0)
    client.sendAck(1)
    client.sendAck(1)
    client.sendAck(999_999)
    client.sendAck(0xffff_ffff)
    await sleep(60)
    expect(client.ws.readyState).toBe(WebSocket.OPEN)

    // Emit a broadcast while connected, then drop and resume from baseSeq: buffer must NOT have been wiped by future ACK!
    await server.broadcast({ scope: 'room', gameId: client.ticket.gameId, message: 'PRE_DROP_NOT_WIPED' })
    await waitUntil(() => client.chatTexts.includes('PRE_DROP_NOT_WIPED'), 5_000, 20)
    const seqAfterMsg = client.lastRxSeq
    expect(seqAfterMsg).toBeGreaterThan(baseSeq)

    // Explicitly ACK baseSeq (valid) -> reclaims <= baseSeq while keeping (baseSeq..seqAfterMsg].
    client.sendAck(baseSeq)
    await sleep(50)

    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)

    // Resuming from seqAfterMsg succeeds cleanly (replaying nothing old, keeping connection alive).
    const resOk = await client.resume({ lastAckSeq: seqAfterMsg })
    expect(resOk.reply?.ok).toBe(true)

    // Now ACK seqAfterMsg, drop, and attempt resuming from 1 (< seqAfterMsg) -> reclaimed -> 4009 BUFFER_OVERFLOW!
    client.sendAck(seqAfterMsg)
    await sleep(50)
    const tokForOverflow = client.resumeToken!
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)

    const overflowAttempt = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: tokForOverflow,
      lastAckSeq: 1,
    })
    expect(overflowAttempt.reply?.ok).toBe(false)
    if (overflowAttempt.reply && !overflowAttempt.reply.ok) {
      expect(overflowAttempt.reply.code).toBe('RESUME_BUFFER_OVERFLOW')
    }
    expect((await overflowAttempt.closePromise).code).toBe(4009)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('AckHero')) === null,
      8_000,
      25,
    )
  }, 25_000)

  it('rejects RESUME_BUFFER_OVERFLOW (4009) on frame-cap and byte-cap eviction, tears down grace & lock immediately, and allows immediate lobby rejoin without 409', async () => {
    // Part A: frame-count cap (maxResumeBufferFrames: 4)
    const { server: frameSrv } = await bootServer({
      limits: {
        sessionResumeGraceMs: 15_000,
        maxResumeBufferFrames: 4,
        maxResumeBufferBytes: 512 * 1024,
      },
    })
    const c1 = await openRawGameClient(frameSrv, {
      username: 'ovfuser1',
      charName: 'OvfFrameHero',
      roomName: 'OvfRoom1',
    })
    const seq1 = c1.lastRxSeq
    const tok1 = c1.resumeToken!
    c1.terminate()
    await waitUntil(() => frameSrv.gameManager.graceClientCount === 1, 5_000, 20)

    for (let i = 0; i < 8; i++) {
      await frameSrv.broadcast({
        scope: 'room',
        gameId: c1.ticket.gameId,
        message: `FLOOD_FRAME_${i}`,
      })
    }
    await sleep(100)

    const ovf1 = await attemptRawResume(`${frameSrv.wsBaseUrl}/ws/game`, {
      sessionToken: c1.sessionToken,
      gameSessionId: c1.ticket.gameSessionId,
      gameId: c1.ticket.gameId,
      charName: c1.charName,
      resumeToken: tok1,
      lastAckSeq: seq1,
    })
    expect(ovf1.reply).toEqual({
      ok: false,
      code: 'RESUME_BUFFER_OVERFLOW',
      message: expect.any(String),
    })
    expect((await ovf1.closePromise).code).toBe(4009)

    // Grace & character lock MUST be torn down immediately (NOT waiting 15s grace!) so fresh lobby rejoin succeeds with 200 (never 409 CHARACTER_LOCKED).
    await waitUntil(
      async () =>
        frameSrv.gameManager.graceClientCount === 0 &&
        (await frameSrv.storage.locks.getCharLock('OvfFrameHero')) === null,
      5_000,
      20,
      'lock released immediately after 4009',
    )
    const rejoinRes = await fetch(`${frameSrv.url}/api/v1/games/OvfRoom1/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${c1.sessionToken}`,
      },
      body: JSON.stringify({ charName: 'OvfFrameHero' }),
    })
    expect(rejoinRes.status).toBe(200)

    // Part B: byte-budget cap (maxResumeBufferBytes: 256)
    const { server: byteSrv } = await bootServer({
      limits: {
        sessionResumeGraceMs: 15_000,
        maxResumeBufferFrames: 512,
        maxResumeBufferBytes: 256,
      },
    })
    const c2 = await openRawGameClient(byteSrv, {
      username: 'ovfuser2',
      charName: 'OvfByteHero',
      roomName: 'OvfRoom2',
    })
    const seq2 = c2.lastRxSeq
    const tok2 = c2.resumeToken!
    c2.terminate()
    await waitUntil(() => byteSrv.gameManager.graceClientCount === 1, 5_000, 20)

    for (let i = 0; i < 6; i++) {
      await byteSrv.broadcast({
        scope: 'room',
        gameId: c2.ticket.gameId,
        message: `BYTE_OVERFLOW_${i}_${'X'.repeat(80)}`,
      })
    }
    await sleep(100)

    const ovf2 = await attemptRawResume(`${byteSrv.wsBaseUrl}/ws/game`, {
      sessionToken: c2.sessionToken,
      gameSessionId: c2.ticket.gameSessionId,
      gameId: c2.ticket.gameId,
      charName: c2.charName,
      resumeToken: tok2,
      lastAckSeq: seq2,
    })
    expect(ovf2.reply?.ok).toBe(false)
    if (ovf2.reply && !ovf2.reply.ok) {
      expect(ovf2.reply.code).toBe('RESUME_BUFFER_OVERFLOW')
    }
    expect((await ovf2.closePromise).code).toBe(4009)
    await waitUntil(
      async () => (await byteSrv.storage.locks.getCharLock('OvfByteHero')) === null,
      5_000,
      20,
    )
  }, 25_000)

  it('expires grace timeout: saves dirty .d2s & releases lock & reclaims room in normal mode, skips .d2s save in sandbox mode, and rejects late resume with 4008 RESUME_EXPIRED', async () => {
    const { server } = await bootServer({
      emptyGameCheckIntervalMs: 50,
      emptyGameTimeoutMs: 150,
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
      limits: {
        sessionResumeGraceMs: 250,
      },
    })

    // 1. Normal room grace expiry -> dirty .d2s saved + lock released + room reclaimed + late resume 4008.
    const normalClient = await openRawGameClient(server, {
      username: 'expnorm1',
      charName: 'ExpNormHero',
      roomName: 'ExpNormRoom',
    })
    normalClient.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(
      () => normalClient.latestStatPts === normalClient.initialStatPts - 1,
      5_000,
      20,
    )
    const normalToken = normalClient.resumeToken!
    const normalSeq = normalClient.lastRxSeq
    normalClient.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 15)

    // Wait for grace window (250ms) to expire, save, unlock, and reclaim empty room!
    await waitUntil(
      async () =>
        server.gameManager.graceClientCount === 0 &&
        (await server.storage.locks.getCharLock('ExpNormHero')) === null &&
        server.listRooms().every((r) => r.name !== 'ExpNormRoom'),
      8_000,
      25,
      'normal grace expiry + lock release + empty room reclaim',
    )

    const savedNorm = await server.storage.characters.get('ExpNormHero')
    expect(savedNorm).not.toBeNull()
    expect(verifyD2sChecksum(savedNorm!.d2sBytes)).toBe(true)
    const decodedNorm = readD2sSave113c(savedNorm!.d2sBytes, TABLES)
    expect(decodedNorm.attributes.strength).toBe(normalClient.initialStrength + 1)
    expect(decodedNorm.attributes.statpts).toBe(normalClient.initialStatPts - 1)

    const lateNormal = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: normalClient.sessionToken,
      gameSessionId: normalClient.ticket.gameSessionId,
      gameId: normalClient.ticket.gameId,
      charName: normalClient.charName,
      resumeToken: normalToken,
      lastAckSeq: normalSeq,
    })
    expect(lateNormal.reply).toEqual({
      ok: false,
      code: 'RESUME_EXPIRED',
      message: expect.any(String),
    })
    expect((await lateNormal.closePromise).code).toBe(4008)

    // 2. Sandbox room grace expiry -> .d2s on disk MUST remain 100% bit-for-bit unchanged!
    const sbClient = await openRawGameClient(server, {
      username: 'expsb1',
      charName: 'ExpSbHero',
      roomName: 'ExpSbRoom',
    })
    const preSandboxD2s = (await server.storage.characters.get('ExpSbHero'))!.d2sBytes.slice()

    const sbRes = await server.executeRoomControl(sbClient.ticket.gameId, {
      action: 'execute',
      controlId: 'fun_gold_rain',
      enabled: true,
      durationSec: 60,
      enableSandbox: true,
    })
    expect(sbRes.snapshot.sandbox).toBe(true)

    sbClient.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(() => sbClient.latestStatPts === sbClient.initialStatPts - 1, 5_000, 20)

    const sbToken = sbClient.resumeToken!
    const sbSeq = sbClient.lastRxSeq
    sbClient.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 15)

    await waitUntil(
      async () =>
        server.gameManager.graceClientCount === 0 &&
        (await server.storage.locks.getCharLock('ExpSbHero')) === null,
      8_000,
      25,
      'sandbox grace expiry + lock release',
    )

    const postSandboxD2s = (await server.storage.characters.get('ExpSbHero'))!.d2sBytes
    expect(Buffer.from(postSandboxD2s).equals(Buffer.from(preSandboxD2s))).toBe(true)

    const lateSb = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: sbClient.sessionToken,
      gameSessionId: sbClient.ticket.gameSessionId,
      gameId: sbClient.ticket.gameId,
      charName: sbClient.charName,
      resumeToken: sbToken,
      lastAckSeq: sbSeq,
    })
    expect(lateSb.reply?.ok).toBe(false)
    if (lateSb.reply && !lateSb.reply.ok) expect(lateSb.reply.code).toBe('RESUME_EXPIRED')
    expect((await lateSb.closePromise).code).toBe(4008)
  }, 25_000)

  it('disables resume completely when sessionResumeGraceMs === 0', async () => {
    const { server } = await bootServer({
      limits: { sessionResumeGraceMs: 0 },
    })
    const client = await openRawGameClient(server, {
      username: 'nograce1',
      charName: 'NoGraceHero',
      roomName: 'NoGraceRoom',
    })
    // Initial HELLO S2C MUST omit resumeToken and resumeGraceMs.
    expect(client.initialHello).toEqual({ ok: true, gameId: client.ticket.gameId })
    expect(client.resumeToken).toBeNull()

    // Abrupt 1006 immediately disconnects & unlocks (never enters grace).
    client.terminate()
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('NoGraceHero')) === null,
      6_000,
      20,
      'immediate unlock when sessionResumeGraceMs=0',
    )
    expect(server.gameManager.graceClientCount).toBe(0)

    // Any flags=0x01 resume attempt is rejected immediately with 4008 RESUME_EXPIRED.
    const res = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: 'any-token',
      lastAckSeq: client.lastRxSeq,
    })
    expect(res.reply).toEqual({
      ok: false,
      code: 'RESUME_EXPIRED',
      message: expect.any(String),
    })
    expect((await res.closePromise).code).toBe(4008)
  }, 20_000)

  it('bypasses grace on clean 1000, CLOSE (0x04), 1008 overflow, 1009 oversized frame, admin kick/hold, worker crash, and bounded C6 shutdown', async () => {
    // 1. Clean 1000, CLOSE (0x04), 1009 oversized frame, admin kick, admin hold
    const { server } = await bootServer({
      limits: {
        sessionResumeGraceMs: 15_000,
        maxGamePayloadBytes: 4_096,
      },
    })

    // 1a. Clean RFC 6455 close 1000 -> immediate disconnect & unlock
    const cClean = await openRawGameClient(server, {
      username: 'ngclean1',
      charName: 'NgCleanHero',
      roomName: 'NgCleanRoom',
    })
    const cleanTok = cClean.resumeToken!
    cClean.closeClean(1000, 'clean exit')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('NgCleanHero')) === null,
      6_000,
      20,
    )
    expect(server.gameManager.graceClientCount).toBe(0)
    const lateClean = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: cClean.sessionToken,
      gameSessionId: cClean.ticket.gameSessionId,
      gameId: cClean.ticket.gameId,
      charName: cClean.charName,
      resumeToken: cleanTok,
      lastAckSeq: cClean.lastRxSeq,
    })
    expect((await lateClean.closePromise).code).toBe(4008)

    // 1b. CLOSE (0x04) frame -> immediate disconnect & unlock
    const cCloseFrame = await openRawGameClient(server, {
      username: 'ngframe1',
      charName: 'NgFrameHero',
      roomName: 'NgFrameRoom',
    })
    cCloseFrame.sendCloseFrame('user quit')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('NgFrameHero')) === null,
      6_000,
      20,
    )
    expect(server.gameManager.graceClientCount).toBe(0)

    // 1c. Oversized WS frame (1009 / WS_ERR_UNSUPPORTED_MESSAGE_LENGTH) -> bypasses grace & unlocks immediately!
    const cBig = await openRawGameClient(server, {
      username: 'ngbig1',
      charName: 'NgBigHero',
      roomName: 'NgBigRoom',
    })
    cBig.ws.send(new Uint8Array(REALM_GAME_FRAME_HEADER_SIZE + 4_096 + 512))
    const bigClose = await cBig.closePromise
    expect(bigClose.code).toBe(1009)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('NgBigHero')) === null,
      6_000,
      20,
    )
    expect(server.gameManager.graceClientCount).toBe(0)

    // 1d. Admin kickPlayer during grace -> cancels grace, saves dirty .d2s, unlocks, late resume 4008
    const cKick = await openRawGameClient(server, {
      username: 'ngkick1',
      charName: 'NgKickHero',
      roomName: 'NgKickRoom',
    })
    cKick.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(() => cKick.latestStatPts === cKick.initialStatPts - 1, 5_000, 20)
    const kickTok = cKick.resumeToken!
    cKick.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)
    expect(await server.kickPlayer('NgKickHero', 'admin kick during grace')).toBe(true)
    await waitUntil(
      async () =>
        server.gameManager.graceClientCount === 0 &&
        (await server.storage.locks.getCharLock('NgKickHero')) === null,
      6_000,
      20,
    )
    const kickedSave = readD2sSave113c((await server.storage.characters.get('NgKickHero'))!.d2sBytes, TABLES)
    expect(kickedSave.attributes.strength).toBe(cKick.initialStrength + 1)
    const lateKick = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: cKick.sessionToken,
      gameSessionId: cKick.ticket.gameSessionId,
      gameId: cKick.ticket.gameId,
      charName: cKick.charName,
      resumeToken: kickTok,
      lastAckSeq: cKick.lastRxSeq,
    })
    expect((await lateKick.closePromise).code).toBe(4008)

    // 1e. Admin kickAndAcquireAdminHold during grace -> hands off lock to admin_maintenance
    const cHold = await openRawGameClient(server, {
      username: 'nghold1',
      charName: 'NgHoldHero',
      roomName: 'NgHoldRoom',
    })
    cHold.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)
    const holdRes = await server.kickAndAcquireAdminHold('NgHoldHero', 'hold-tok-2200', 'maintenance')
    expect(holdRes.acquired).toBe(true)
    expect(holdRes.kicked).toBe(true)
    expect(holdRes.lock.state).toBe('admin_maintenance')
    expect(holdRes.lock.lockToken).toBe('hold-tok-2200')
    expect(server.gameManager.graceClientCount).toBe(0)
    await server.storage.locks.releaseCharLock('NgHoldHero', 'hold-tok-2200')

    // 2. Outbound 1008 backpressure overflow bypasses grace & unlocks immediately!
    const { server: bpSrv } = await bootServer({
      limits: {
        sessionResumeGraceMs: 15_000,
        maxWsOutboundBufferBytes: 4_096,
      },
    })
    const bpAuth = await registerLoginAndTicket(bpSrv, {
      username: 'ngbp1',
      charName: 'NgBpHero',
      roomName: 'NgBpRoom',
    })
    const bpSid = uuidStringToBytes(bpAuth.ticket.gameSessionId)
    const rawPeer = await openRawStallNetWs(bpSrv.port, '/ws/game')
    try {
      rawPeer.sendBinary(
        encodeRealmGameHelloC2s(bpSid, {
          sessionToken: bpAuth.sessionToken,
          gameSessionId: bpAuth.ticket.gameSessionId,
          gameId: bpAuth.ticket.gameId,
          gameToken: bpAuth.ticket.gameToken,
          charName: 'NgBpHero',
          version: REALM_GAME_PROTOCOL_VERSION_113C,
        }),
      )
      const bpFramer = new D2gsS2cFramer()
      let bpFrameCursor = 1
      let bpLastSeq = 0
      const waitForBpOpcode = async (targetOpcode: number): Promise<number> => {
        const deadlineMs = Date.now() + 5_000
        while (Date.now() < deadlineMs) {
          const rawFrame = await rawPeer.waitForFrame(bpFrameCursor, Math.max(100, deadlineMs - Date.now()))
          bpFrameCursor++
          const decoded = decodeRealmGameFrame(rawFrame)
          if (decoded.frameType === RealmGameFrameType.DATA) {
            bpLastSeq = decoded.seq
            for (const pkt of bpFramer.push(decoded.payload)) {
              if (pkt.bytes[0] === targetOpcode) {
                return bpLastSeq
              }
            }
          }
        }
        throw new Error(`Timed out waiting for S2C 0x${targetOpcode.toString(16)}`)
      }

      await rawPeer.waitForFrame(0, 5_000)
      const afSeq = await waitForBpOpcode(0xaf)
      rawPeer.sendBinary(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: 1,
          ackSeq: afSeq,
          sessionId: bpSid,
          payload: encodeC2sGameLogon({
            gameHash: bpAuth.ticket.gameToken,
            gameToken: bpAuth.ticket.gameId,
            charClass: 4,
            charName: 'NgBpHero',
          }),
        }),
      )
      const logonSeq = await waitForBpOpcode(0x02)
      rawPeer.sendBinary(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: 2,
          ackSeq: logonSeq,
          sessionId: bpSid,
          payload: encodeC2sEnterGame(),
        }),
      )
      await waitUntil(
        async () => (await bpSrv.storage.locks.getCharLock('NgBpHero'))?.state === 'ingame',
        6_000,
        20,
      )
      rawPeer.stallReading()
      const msgChunk = 'B'.repeat(220)
      const deadline = Date.now() + 8_000
      while (bpSrv.gameWs.connectionCount > 0 && Date.now() < deadline) {
        await Promise.all(
          Array.from({ length: 24 }, (_, k) =>
            bpSrv.broadcast({
              scope: 'room',
              gameId: bpAuth.ticket.gameId,
              message: `${msgChunk}-${k}`,
            }),
          ),
        )
      }
      expect(bpSrv.gameWs.connectionCount).toBe(0)
      expect(bpSrv.gameManager.graceClientCount).toBe(0)
    } finally {
      rawPeer.socket.destroy()
    }
    await waitUntil(
      async () => (await bpSrv.storage.locks.getCharLock('NgBpHero')) === null,
      6_000,
      20,
    )

    // 3. Worker crash during grace cancels grace & releases lock cleanly!
    const { server: crashSrv } = await bootServer({
      allowTestFaultInjection: true,
      limits: { sessionResumeGraceMs: 15_000 },
    })
    const cCrash = await openRawGameClient(crashSrv, {
      username: 'ngcrash1',
      charName: 'NgCrashHero',
      roomName: 'NgCrashRoom',
    })
    const crashRoom = crashSrv.listRooms().find((r) => r.name === 'NgCrashRoom')!
    cCrash.terminate()
    await waitUntil(() => crashSrv.gameManager.graceClientCount === 1, 5_000, 20)
    await crashSrv.forceCrashWorkerForTest(crashRoom.workerId, 42)
    await waitUntil(
      async () =>
        crashSrv.gameManager.graceClientCount === 0 &&
        (await crashSrv.storage.locks.getCharLock('NgCrashHero')) === null &&
        crashSrv.listRooms().length === 0,
      8_000,
      25,
      'worker crash during grace cleanup',
    )

    // 4. Normal server shutdown during grace saves dirty .d2s & releases all locks cleanly!
    const { server: shutSrv } = await bootServer({
      limits: { sessionResumeGraceMs: 30_000 },
    })
    const cShut = await openRawGameClient(shutSrv, {
      username: 'ngshut1',
      charName: 'NgShutHero',
      roomName: 'NgShutRoom',
    })
    cShut.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(() => cShut.latestStatPts === cShut.initialStatPts - 1, 5_000, 20)
    cShut.terminate()
    await waitUntil(() => shutSrv.gameManager.graceClientCount === 1, 5_000, 20)
    await shutSrv.close()
    expect(shutSrv.gameManager.graceClientCount).toBe(0)
    expect(await shutSrv.storage.locks.listLocks()).toEqual([])
    const shutDecoded = readD2sSave113c(
      (await shutSrv.storage.characters.get('NgShutHero'))!.d2sBytes,
      TABLES,
    )
    expect(shutDecoded.attributes.strength).toBe(cShut.initialStrength + 1)

    // 5. Bounded C6 shutdown during grace on wedged save preserves un-drained lock for next boot!
    const wedgeDir = makeTempRealmDir('sr-wedge-')
    tempDirs.push(wedgeDir)
    const baseStore = new FileRealmStorage({ dataDir: wedgeDir })
    await baseStore.init('boot-sr-wedge-1')
    let wedgeSave = false
    let rejectWedge!: (err: Error) => void
    const wedgedPromise = new Promise<never>((_res, rej) => {
      rejectWedge = rej
    })
    wedgedPromise.catch(() => {})
    cleanupCallbacks.push(() => rejectWedge(new Error('teardown')))

    const wrappedChars: CharacterStore = {
      listByAccount: (a) => baseStore.characters.listByAccount(a),
      listAll: () => baseStore.characters.listAll(),
      get: (c) => baseStore.characters.get(c),
      getMeta: (c) => baseStore.characters.getMeta(c),
      create: (m, b, o) => baseStore.characters.create(m, b, o),
      saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
        if (wedgeSave && charName === 'GraceWedge') return await wedgedPromise
        return await baseStore.characters.saveD2s(charName, d2sBytes, summary, reason, updatedAt)
      },
      updateMeta: (m) => baseStore.characters.updateMeta(m),
      touchSelectedAt: (c, a, t) => baseStore.characters.touchSelectedAt(c, a, t),
      delete: (c) => baseStore.characters.delete(c),
      listBackups: (c) => baseStore.characters.listBackups(c),
      readBackup: (c, v) => baseStore.characters.readBackup(c, v),
      restoreBackup: (c, v, t) => baseStore.characters.restoreBackup(c, v, t),
    }
    const wrappedStorage: RealmStorage = {
      accounts: baseStore.accounts,
      characters: wrappedChars,
      locks: baseStore.locks,
      ladder: baseStore.ladder,
      sessions: baseStore.sessions,
      stats: baseStore.stats,
    }
    const { server: wedgeSrv } = await bootServer({
      dataDir: wedgeDir,
      shutdownSaveTimeoutMs: 250,
      saveRetryDelaysMs: [],
      storageOverride: wrappedStorage,
      limits: { sessionResumeGraceMs: 30_000 },
    })
    const cWedge = await openRawGameClient(wedgeSrv, {
      username: 'ngwedge1',
      charName: 'GraceWedge',
      roomName: 'NgWedgeRoom',
    })
    cWedge.terminate()
    await waitUntil(() => wedgeSrv.gameManager.graceClientCount === 1, 5_000, 20)
    wedgeSave = true
    const t0 = Date.now()
    await wedgeSrv.close()
    expect(Date.now() - t0).toBeLessThan(2_500)
    expect(wedgeSrv.gameManager.graceClientCount).toBe(0)
    const preserved = await baseStore.locks.getCharLock('GraceWedge')
    expect(preserved).not.toBeNull()
    expect(preserved!.bootId).toBe(wedgeSrv.bootId)
    rejectWedge(new Error('release'))
    await wedgeSrv.saveCoordinator.flushAll(1_000)
  }, 40_000)

  it('reconciles CONTROL (0x05) pause, unpause, and sandbox state across disconnect grace window', async () => {
    const { server } = await bootServer({
      limits: { sessionResumeGraceMs: 10_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'ctrlres1',
      charName: 'CtrlResHero',
      roomName: 'CtrlResRoom',
    })
    const gameId = client.ticket.gameId

    // Case A: Pause + Sandbox enabled DURING grace -> resumed client receives { paused: true, sandbox: true }!
    client.controls.length = 0
    const seq1 = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)

    await server.executeRoomControl(gameId, { action: 'execute', controlId: 'ctrl_pause', enabled: true })
    await server.executeRoomControl(gameId, {
      action: 'execute',
      controlId: 'fun_gold_rain',
      enabled: true,
      durationSec: 60,
      enableSandbox: true,
    })

    const resA = await client.resume({ lastAckSeq: seq1 })
    expect(resA.reply?.ok).toBe(true)
    await waitUntil(
      () => client.controls.some((c) => c.paused === true && c.sandbox === true),
      5_000,
      20,
      'CONTROL paused=true sandbox=true on resume',
    )

    // Case B: Already paused BEFORE drop, then UNPAUSED during grace -> resumed client MUST receive { paused: false } (never stay frozen)!
    client.controls.length = 0
    const seq2 = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)

    await server.executeRoomControl(gameId, { action: 'execute', controlId: 'ctrl_pause', enabled: false })

    const resB = await client.resume({ lastAckSeq: seq2 })
    expect(resB.reply?.ok).toBe(true)
    await waitUntil(
      () => client.controls.some((c) => c.paused === false),
      5_000,
      20,
      'CONTROL paused=false on resume after unpause during grace',
    )
    const lastCtrl = client.controls[client.controls.length - 1]!
    expect(lastCtrl.paused).toBe(false)
    expect(lastCtrl.sandbox).toBe(true)

    client.closeClean(1000, 'done')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('CtrlResHero')) === null,
      6_000,
      20,
    )
  }, 25_000)

  it('reconciles authoritative CONTROL (0x05) { paused: false, sandbox: false } on live half-open takeover even when unpause was sent to the old socket', async () => {
    const { server } = await bootServer({
      limits: { sessionResumeGraceMs: 10_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'ctrlho1',
      charName: 'CtrlHoHero',
      roomName: 'CtrlHoRoom',
    })
    const gameId = client.ticket.gameId

    // 1. Pause room while original socket is live -> client receives { paused: true }.
    await server.executeRoomControl(gameId, { action: 'execute', controlId: 'ctrl_pause', enabled: true })
    await waitUntil(
      () => client.controls.some((c) => c.paused === true),
      5_000,
      20,
      'initial CONTROL paused=true on old socket',
    )

    // 2. Unpause room while original socket is STILL OPEN (server writes { paused: false } into old socket, controlDirty=false).
    await server.executeRoomControl(gameId, { action: 'execute', controlId: 'ctrl_pause', enabled: false })
    await waitUntil(
      () => client.controls.some((c) => c.paused === false),
      5_000,
      20,
      'unpause CONTROL paused=false on old socket',
    )

    // 3. Perform live half-open takeover resume (displacing old socket with 4000) -> resumed socket MUST still receive authoritative CONTROL { paused: false, sandbox: false }!
    client.controls.length = 0
    const oldClosePromise = client.closePromise
    const takeover = await client.resume({ lastAckSeq: client.lastRxSeq })
    expect(takeover.reply?.ok).toBe(true)
    expect((await oldClosePromise).code).toBe(4000)

    await waitUntil(
      () => client.controls.some((c) => c.paused === false && c.sandbox === false),
      5_000,
      20,
      'authoritative CONTROL { paused: false, sandbox: false } on half-open takeover socket',
    )
    expect(client.controls[client.controls.length - 1]).toEqual({
      paused: false,
      sandbox: false,
    })

    client.closeClean(1000, 'done')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('CtrlHoHero')) === null,
      6_000,
      20,
    )
  }, 25_000)

  it('saves dirty .d2s, clears grace & lock, and returns 4008 RESUME_EXPIRED on standalone scheduler.endGame(gameId) during grace while server stays up', async () => {
    const { server } = await bootServer({
      limits: { sessionResumeGraceMs: 15_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'endg1',
      charName: 'EndGameHero',
      roomName: 'EndGameRoom',
    })
    client.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(
      () => client.latestStatPts === client.initialStatPts - 1,
      5_000,
      20,
      'pre-drop stat mutation',
    )

    const token = client.resumeToken!
    const seqBeforeDrop = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20, 'enter grace')
    expect((await server.storage.locks.getCharLock('EndGameHero'))?.state).toBe('ingame')

    // End the room directly via scheduler.endGame(gameId) while server stays up!
    await server.scheduler.endGame(client.ticket.gameId)

    await waitUntil(
      async () =>
        server.gameManager.graceClientCount === 0 &&
        (await server.storage.locks.getCharLock('EndGameHero')) === null &&
        server.listRooms().every((r) => r.gameId !== client.ticket.gameId),
      8_000,
      25,
      'grace cleaned, lock released, room removed after standalone endGame',
    )

    // Dirty .d2s persisted intact with valid checksum.
    const saved = await server.storage.characters.get('EndGameHero')
    expect(saved).not.toBeNull()
    expect(verifyD2sChecksum(saved!.d2sBytes)).toBe(true)
    const decoded = readD2sSave113c(saved!.d2sBytes, TABLES)
    expect(decoded.attributes.strength).toBe(client.initialStrength + 1)
    expect(decoded.attributes.statpts).toBe(client.initialStatPts - 1)

    // Server remains healthy and late resume attempt returns 4008 RESUME_EXPIRED.
    expect(server.isShuttingDown).toBe(false)
    const healthRes = await fetch(`${server.url}/api/v1/health`)
    expect(healthRes.status).toBe(200)

    const lateAttempt = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: token,
      lastAckSeq: seqBeforeDrop,
    })
    expect(lateAttempt.reply).toEqual({
      ok: false,
      code: 'RESUME_EXPIRED',
      message: expect.any(String),
    })
    expect((await lateAttempt.closePromise).code).toBe(4008)
  }, 25_000)

  it('composes cleanly with #2202 POST /admin/api/rooms/:gameId/close during grace: cancels grace, saves .d2s, rejects late resume 4008, releases lock, and allows immediate new room create/join', async () => {
    const { server } = await bootServer({
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
      limits: { sessionResumeGraceMs: 15_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'fcgrace1',
      charName: 'FcGraceHero',
      roomName: 'FcGraceRoom1',
    })
    client.sendData(encodeC2sAddStatPoint(0, 1))
    await waitUntil(
      () => client.latestStatPts === client.initialStatPts - 1,
      5_000,
      20,
      'pre-drop stat mutation before forceCloseRoom',
    )

    const token = client.resumeToken!
    const seqBeforeDrop = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20, 'enter grace')
    expect((await server.storage.locks.getCharLock('FcGraceHero'))?.state).toBe('ingame')

    // Admin force-closes the room via #2202 HTTP API while the player is actively in the #2200 grace window.
    const closeRes = await fetch(`${server.admin!.url}/admin/api/rooms/${client.ticket.gameId}/close`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Force close during resume grace' }),
    })
    expect(closeRes.status).toBe(200)
    const closeBody = (await closeRes.json()) as {
      readonly ok: boolean
      readonly closed: boolean
      readonly kickedPlayers: number
      readonly savedPlayers: number
      readonly saveFailures: number
    }
    expect(closeBody.ok).toBe(true)
    expect(closeBody.closed).toBe(true)
    expect(closeBody.kickedPlayers).toBe(1)
    expect(closeBody.savedPlayers).toBe(1)
    expect(closeBody.saveFailures).toBe(0)

    // Immediately upon HTTP 200: grace cancelled, room removed, lock released, and dirty .d2s saved!
    expect(server.gameManager.graceClientCount).toBe(0)
    expect(server.listRooms().every((r) => r.gameId !== client.ticket.gameId)).toBe(true)
    expect(await server.storage.locks.getCharLock('FcGraceHero')).toBeNull()

    const saved = await server.storage.characters.get('FcGraceHero')
    expect(saved).not.toBeNull()
    expect(verifyD2sChecksum(saved!.d2sBytes)).toBe(true)
    const decoded = readD2sSave113c(saved!.d2sBytes, TABLES)
    expect(decoded.attributes.strength).toBe(client.initialStrength + 1)
    expect(decoded.attributes.statpts).toBe(client.initialStatPts - 1)

    // Subsequent resume attempt MUST be rejected with 4008 RESUME_EXPIRED.
    const lateResume = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: token,
      lastAckSeq: seqBeforeDrop,
    })
    expect(lateResume.reply).toEqual({
      ok: false,
      code: 'RESUME_EXPIRED',
      message: expect.any(String),
    })
    expect((await lateResume.closePromise).code).toBe(4008)

    // Character can immediately create and join a brand-new room without hanging or 409 CHARACTER_LOCKED!
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${client.sessionToken}`,
    }
    const newCreateRes = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'FcGraceRoom2', charName: 'FcGraceHero', difficulty: 0 }),
    })
    expect(newCreateRes.status).toBe(201)
    const newJoinRes = await fetch(`${server.url}/api/v1/games/FcGraceRoom2/join`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ charName: 'FcGraceHero' }),
    })
    expect(newJoinRes.status).toBe(200)
    const newTicket = (await newJoinRes.json()) as RealmJoinGameTicket
    const newSidBytes = uuidStringToBytes(newTicket.gameSessionId)
    const freshProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    try {
      freshProbe.ws.send(
        encodeRealmGameHelloC2s(newSidBytes, {
          sessionToken: client.sessionToken,
          gameSessionId: newTicket.gameSessionId,
          gameId: newTicket.gameId,
          gameToken: newTicket.gameToken,
          charName: 'FcGraceHero',
          version: REALM_GAME_PROTOCOL_VERSION_113C,
        }),
      )
      const msg0 = await freshProbe.waitForMessage(0, 5_000)
      expect(msg0.isBinary).toBe(true)
      const helloReply = JSON.parse(
        Buffer.from(decodeRealmGameFrame(msg0.bytes!).payload).toString('utf8'),
      ) as RealmGameHelloS2c
      expect(helloReply.ok).toBe(true)
      freshProbe.ws.close(1000, 'rejoin verified')
      await freshProbe.closed
    } finally {
      if (freshProbe.ws.readyState === WebSocket.OPEN) {
        freshProbe.ws.terminate()
      }
    }
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('FcGraceHero')) === null,
      6_000,
      20,
      'rejoined character lock released',
    )
  }, 25_000)

  it('allows entering grace and resuming both before and after a delayed transitionCharLock resolves', async () => {
    const dir = makeTempRealmDir('sr-delay-lock-ok-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-sr-delay-ok')

    let signalTransitionEntered!: () => void
    const transitionEntered = new Promise<void>((res) => {
      signalTransitionEntered = res
    })
    let releaseTransition!: () => void
    const transitionGate = new Promise<void>((res) => {
      releaseTransition = res
    })
    cleanupCallbacks.push(() => {
      releaseTransition()
    })

    const wrappedLocks: RealmStorage['locks'] = {
      getCharLock: (charName) => base.locks.getCharLock(charName),
      acquireCharLock: (charName, input) => base.locks.acquireCharLock(charName, input),
      transitionCharLock: async (charName, expectedToken, nextState) => {
        if (charName === 'DelayOkHero' && nextState.state === 'ingame') {
          const updated = await base.locks.transitionCharLock(charName, expectedToken, nextState)
          signalTransitionEntered()
          await transitionGate
          return updated
        }
        return await base.locks.transitionCharLock(charName, expectedToken, nextState)
      },
      setPendingAdminHold: (charName, pending, adminHoldToken) =>
        base.locks.setPendingAdminHold(charName, pending, adminHoldToken),
      releaseCharLock: (charName, ownerToken) => base.locks.releaseCharLock(charName, ownerToken),
      listLocks: () => base.locks.listLocks(),
      recoverStaleLocks: (bootId) => base.locks.recoverStaleLocks(bootId),
    }
    const wrappedStorage: RealmStorage = {
      accounts: base.accounts,
      characters: base.characters,
      locks: wrappedLocks,
      ladder: base.ladder,
      sessions: base.sessions,
      stats: base.stats,
    }

    const { server } = await bootServer({
      dataDir: dir,
      storageOverride: wrappedStorage,
      limits: { sessionResumeGraceMs: 10_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'delayok1',
      charName: 'DelayOkHero',
      roomName: 'DelayOkRoom',
      waitForIngameLock: false,
    })
    await transitionEntered

    // Phase 1: transitionCharLock is STILL pending (fsyncDir stall window) -> 1006 MUST enter grace & resume cleanly!
    const seq1 = client.lastRxSeq
    client.terminate()
    await waitUntil(
      () => server.gameManager.graceClientCount === 1,
      5_000,
      20,
      'enter grace while transitionCharLock pending',
    )
    await server.broadcast({
      scope: 'room',
      gameId: client.ticket.gameId,
      message: 'MISSED_BEFORE_TRANSITION_RESOLVE',
    })
    await sleep(80)

    const resBefore = await client.resume({ lastAckSeq: seq1 })
    expect(resBefore.reply?.ok).toBe(true)
    if (resBefore.reply?.ok) {
      expect(resBefore.reply.resumed).toBe(true)
    }
    await waitUntil(
      () => client.chatTexts.includes('MISSED_BEFORE_TRANSITION_RESOLVE'),
      5_000,
      20,
      'replay while transitionCharLock still pending',
    )
    expect(server.gameManager.graceClientCount).toBe(0)

    // Phase 2: Resolve transitionCharLock -> drop a 2nd time -> grace & resume MUST still work cleanly!
    releaseTransition()
    await sleep(40)

    const seq2 = client.lastRxSeq
    client.terminate()
    await waitUntil(
      () => server.gameManager.graceClientCount === 1,
      5_000,
      20,
      'enter grace after transitionCharLock resolved',
    )
    await server.broadcast({
      scope: 'room',
      gameId: client.ticket.gameId,
      message: 'MISSED_AFTER_TRANSITION_RESOLVE',
    })
    await sleep(80)

    const resAfter = await client.resume({ lastAckSeq: seq2 })
    expect(resAfter.reply?.ok).toBe(true)
    await waitUntil(
      () => client.chatTexts.includes('MISSED_AFTER_TRANSITION_RESOLVE'),
      5_000,
      20,
      'replay after transitionCharLock resolved',
    )
    expect(client.monotonicOk).toBe(true)

    client.sendData(encodeC2sLeaveGame())
    client.closeClean(1000, 'done')
    await waitUntil(
      async () => (await base.locks.getCharLock('DelayOkHero')) === null,
      6_000,
      20,
      'DelayOkHero lock released',
    )
    expect(await base.locks.listLocks()).toEqual([])
  }, 25_000)

  it('cancels grace, returns 4008 RESUME_EXPIRED, kicks cleanly without deadlock, and releases lock when a delayed transitionCharLock rejects during grace', async () => {
    const dir = makeTempRealmDir('sr-delay-lock-fail-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-sr-delay-fail')

    let signalTransitionEntered!: () => void
    const transitionEntered = new Promise<void>((res) => {
      signalTransitionEntered = res
    })
    let triggerTransitionReject!: () => void
    const transitionGate = new Promise<void>((res) => {
      triggerTransitionReject = res
    })
    cleanupCallbacks.push(() => {
      triggerTransitionReject()
    })

    const wrappedLocks: RealmStorage['locks'] = {
      getCharLock: (charName) => base.locks.getCharLock(charName),
      acquireCharLock: (charName, input) => base.locks.acquireCharLock(charName, input),
      transitionCharLock: async (charName, expectedToken, nextState) => {
        if (charName === 'DelayFailHero' && nextState.state === 'ingame') {
          signalTransitionEntered()
          await transitionGate
          throw new Error('Injected transitionCharLock disk failure')
        }
        return await base.locks.transitionCharLock(charName, expectedToken, nextState)
      },
      setPendingAdminHold: (charName, pending, adminHoldToken) =>
        base.locks.setPendingAdminHold(charName, pending, adminHoldToken),
      releaseCharLock: (charName, ownerToken) => base.locks.releaseCharLock(charName, ownerToken),
      listLocks: () => base.locks.listLocks(),
      recoverStaleLocks: (bootId) => base.locks.recoverStaleLocks(bootId),
    }
    const wrappedStorage: RealmStorage = {
      accounts: base.accounts,
      characters: base.characters,
      locks: wrappedLocks,
      ladder: base.ladder,
      sessions: base.sessions,
      stats: base.stats,
    }

    const { server } = await bootServer({
      dataDir: dir,
      storageOverride: wrappedStorage,
      limits: { sessionResumeGraceMs: 15_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'delayfail1',
      charName: 'DelayFailHero',
      roomName: 'DelayFailRoom',
      waitForIngameLock: false,
    })
    await transitionEntered

    const token = client.resumeToken!
    const seqBeforeDrop = client.lastRxSeq

    // Drop into grace while transitionCharLock is still pending.
    client.terminate()
    await waitUntil(
      () => server.gameManager.graceClientCount === 1,
      5_000,
      20,
      'DelayFailHero entered grace',
    )

    // Reject transitionCharLock during grace -> grace cancelled, kicked cleanly with zero deadlock, lock released!
    triggerTransitionReject()

    await waitUntil(
      async () =>
        server.gameManager.graceClientCount === 0 &&
        (await base.locks.getCharLock('DelayFailHero')) === null &&
        server.listOnlinePlayers().every((p) => p.charName !== 'DelayFailHero'),
      8_000,
      25,
      'grace cancelled, kicked, and lock released after transitionCharLock rejection',
    )
    expect(await base.locks.listLocks()).toEqual([])

    // Late resume MUST receive 4008 RESUME_EXPIRED.
    const lateAttempt = await attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
      sessionToken: client.sessionToken,
      gameSessionId: client.ticket.gameSessionId,
      gameId: client.ticket.gameId,
      charName: client.charName,
      resumeToken: token,
      lastAckSeq: seqBeforeDrop,
    })
    expect(lateAttempt.reply).toEqual({
      ok: false,
      code: 'RESUME_EXPIRED',
      message: expect.any(String),
    })
    expect((await lateAttempt.closePromise).code).toBe(4008)

    // Server remains completely healthy.
    const healthRes = await fetch(`${server.url}/api/v1/health`)
    expect(healthRes.status).toBe(200)
  }, 25_000)

  it('handles live half-open TCP takeover (4000) and concurrent multi-socket dual-resume race with exact single winner', async () => {
    const unhandled: string[] = []
    const onRej = (reason: unknown): void => {
      unhandled.push(reason instanceof Error ? reason.message : String(reason))
    }
    process.on('unhandledRejection', onRej)
    cleanupCallbacks.push(() => {
      process.removeListener('unhandledRejection', onRej)
    })

    const { server } = await bootServer({
      limits: { sessionResumeGraceMs: 10_000 },
    })

    const client = await openRawGameClient(server, {
      username: 'racer1',
      charName: 'RacerHero',
      roomName: 'RaceRoom1',
    })

    // Part A: Live half-open TCP takeover while socket #1 is STILL OPEN -> old socket closes with 4000!
    const oldClosePromise = client.closePromise
    const takeoverRes = await client.resume({ lastAckSeq: client.lastRxSeq })
    expect(takeoverRes.reply?.ok).toBe(true)
    const oldClose = await oldClosePromise
    expect(oldClose.code).toBe(4000)
    expect(server.gameManager.graceClientCount).toBe(0)
    expect((await server.storage.locks.getCharLock('RacerHero'))?.state).toBe('ingame')

    await server.broadcast({ scope: 'room', gameId: client.ticket.gameId, message: 'POST_TAKEOVER_LIVE' })
    await waitUntil(() => client.chatTexts.includes('POST_TAKEOVER_LIVE'), 5_000, 20)

    // Part B: Concurrent 3-way dual-resume race presenting identical valid resumeToken during grace!
    const raceToken = client.resumeToken!
    const raceSeq = client.lastRxSeq
    client.terminate()
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20)

    const raceAttempts = await Promise.all(
      Array.from({ length: 3 }, () =>
        attemptRawResume(`${server.wsBaseUrl}/ws/game`, {
          sessionToken: client.sessionToken,
          gameSessionId: client.ticket.gameSessionId,
          gameId: client.ticket.gameId,
          charName: client.charName,
          resumeToken: raceToken,
          lastAckSeq: raceSeq,
        }),
      ),
    )

    const winners = raceAttempts.filter((a) => a.reply !== null && a.reply.ok)
    const losers = raceAttempts.filter((a) => a.reply !== null && !a.reply.ok)
    expect(winners.length).toBe(1)
    expect(losers.length).toBe(2)

    for (const loser of losers) {
      if (loser.reply && !loser.reply.ok) {
        expect(loser.reply.code).toBe('RESUME_INVALID')
      }
      expect((await loser.closePromise).code).toBe(4001)
    }

    const winner = winners[0]!
    expect(winner.ws.readyState).toBe(WebSocket.OPEN)
    expect(server.gameManager.graceClientCount).toBe(0)
    expect((await server.storage.locks.getCharLock('RacerHero'))?.state).toBe('ingame')

    // Winner continues receiving live room traffic and cleanly closes -> lock released.
    const framesBefore = winner.dataFrames.length
    await server.broadcast({ scope: 'room', gameId: client.ticket.gameId, message: 'RACE_WINNER_LIVE' })
    await waitUntil(() => winner.dataFrames.length > framesBefore, 5_000, 20)

    winner.ws.close(1000, 'race done')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('RacerHero')) === null,
      6_000,
      20,
    )
    expect(unhandled).toEqual([])
  }, 25_000)

  it('verifies end-to-end session resume across genuine OS node:worker_threads with SharedArrayBuffer DRLG', async () => {
    const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
    const driverPath = resolve(
      process.cwd(),
      'tests',
      'realm-server',
      'session-resume-worker-driver.ts',
    )
    const { stdout, stderr } = await spawnWithGroupTimeout(runnerBin, [driverPath], {
      cwd: process.cwd(),
      timeoutMs: 90_000,
      maxBufferBytes: 4 * 1024 * 1024,
      label: 'session-resume-worker-driver',
    })
    const line = stdout.split('\n').find((l) => l.startsWith(WORKER_RESULT_PREFIX))
    if (line === undefined) {
      throw new Error(
        `Missing ${WORKER_RESULT_PREFIX} marker.\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`,
      )
    }
    const res = JSON.parse(line.slice(WORKER_RESULT_PREFIX.length)) as {
      readonly ok: boolean
      readonly threadId: number
      readonly hasFullDrlg: boolean
      readonly inGraceObserved: boolean
      readonly lockDuringGrace: string | null
      readonly gameSocketCount: number
      readonly flowStateBeforeLeave: string
      readonly disconnectedCount: number
      readonly lostCount: number
      readonly resumeEventKinds: readonly string[]
      readonly helloReplyCount: number
      readonly secondHelloResumed: boolean
      readonly tokenRotated: boolean
      readonly missedInExactOrder: boolean
      readonly monotonicGapFree: boolean
      readonly dataSeqCount: number
      readonly checksumValid: boolean
      readonly strengthDelta: number
      readonly statPtsDelta: number
      readonly remainingLockCount: number
      readonly workerCrashCount: number
      readonly storageErrorCount: number
    }

    expect(res.ok).toBe(true)
    expect(res.threadId).toBeGreaterThan(0)
    expect(res.hasFullDrlg).toBe(true)
    expect(res.inGraceObserved).toBe(true)
    expect(res.lockDuringGrace).toBe('ingame')
    expect(res.gameSocketCount).toBe(2)
    expect(res.flowStateBeforeLeave).toBe('ingame')
    expect(res.disconnectedCount).toBe(0)
    expect(res.lostCount).toBe(0)
    expect(res.resumeEventKinds).toEqual(['reconnecting', 'resumed'])
    expect(res.helloReplyCount).toBe(2)
    expect(res.secondHelloResumed).toBe(true)
    expect(res.tokenRotated).toBe(true)
    expect(res.missedInExactOrder).toBe(true)
    expect(res.monotonicGapFree).toBe(true)
    expect(res.dataSeqCount).toBeGreaterThan(3)
    expect(res.checksumValid).toBe(true)
    expect(res.strengthDelta).toBe(2)
    expect(res.statPtsDelta).toBe(2)
    expect(res.remainingLockCount).toBe(0)
    expect(res.workerCrashCount).toBe(0)
    expect(res.storageErrorCount).toBe(0)
  }, 95_000)
})
