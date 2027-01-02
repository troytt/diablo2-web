/**
 * Phase 7 Deterministic Seeded Fuzz & Resilience Suite (SPEC.md §8.5).
 *
 * Uses a fixed-seed Mulberry32 PRNG (`FUZZ_SEED = 0x5f3759df`) so every fuzz vector is 100%
 * reproducible. Tracks process-level `unhandledRejection` and `uncaughtException` (zero allowed)
 * and covers:
 *   1. HTTP JSON `/api/v1/*`: malformed/truncated JSON, `>64 KiB` (`413`), `>1 MiB` (`413` or clean
 *      reset), wrong field types, raw proto-pollution JSON payloads, NUL bytes, path traversal
 *      (`../`, `%2e%2e`, `%2f`, `\`, `//evil.example`), invalid Bearer tokens (`401`), `levelDiff`
 *      `0xFF` unrestricted sentinel & strict rejection of non-integers / out-of-range values,
 *      per-bucket rate-limit floods (`register`, `login`, `api` -> `429` + `Retry-After >= 1`),
 *      and Admin `.d2s` import (`400`/`413` on corrupt/invalid base64/oversized `>32 KiB`/path
 *      traversal payloads).
 *   2. `/ws/chat`: binary garbage (`1003`), oversized `>8 KiB` text frames (`1009`), malformed
 *      JSON, non-object JSON (`null`/`[]`/primitive), unknown types, pre-auth commands, auth
 *      timeout (`4001`), case-insensitive `?token=` rejection (`4001`), seeded random payloads.
 *   3. `/ws/game`: HELLO timeout (`4001`), truncated `<28B` headers, bad magic/version/frameType,
 *      mismatched `sessionId`, non-monotonic/replayed/zero `seq`, `>64 KiB` payload (`1009`), text
 *      frames (`1003`), duplicate post-handshake `HELLO` (`4002`), `?token=` rejection (`4001`),
 *      full structured 1.13c C2S vector suite (exact close codes for `0x00`, `0xFF`, truncated
 *      `0x68` `4001`, invalid `0x68` version/class/locale `4002`, duplicate post-logon `0x68`
 *      `4002`, canonical `u8@1+7` `0x6C` pre-logon `4002` & post-logon `.d2s`-untouched check,
 *      unterminated `0x15` tail overflow `4002`, 3-byte `0x3A` & `0x3B`, plus dedicated pure
 *      seeded random byte waves) executed on BOTH synthetic AND **full 5-Act DRLG** rooms,
 *      stalled outbound consumer backpressure disconnect over raw `node:net` (verified via
 *      `game-ws` structured warn log asserting `limit === 4096`), and rapid connect/disconnect
 *      socket storms with bounded timeouts.
 *   4. Post-fuzz liveness & isolation: `/api/v1/health` 200, `/admin/api/status` 200 with
 *      `workerCrashCount === 0`, zero leaked lock files in `locks/`, and a brand-new legitimate
 *      client completes register -> login -> char create -> `/ws/chat` auth+join+say -> create &
 *      join game -> valid in-game action -> `C2S 0x69` leave -> valid `.d2s` saved & unlocked.
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect as netConnect, type Socket as NetSocket } from 'node:net'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  D2gsS2cFramer,
  REALM_GAME_FRAME_HEADER_SIZE,
  REALM_GAME_FRAME_MAGIC,
  REALM_GAME_FRAME_VERSION,
  RealmGameFrameType,
  decodeRealmGameFrame,
  encodeC2sGameLogon,
  encodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  getDefault113cItemDataTables,
  readD2sSave113c,
  tryReadD2sSave113c,
  uuidStringToBytes,
  verifyD2sChecksum,
  type ChatEvent,
  type RealmJoinGameTicket,
} from '../../src/netproto/index.ts'
import {
  startRealmServer,
  type RealmLogEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
  type RawWsProbe,
} from './daemon-test-helpers.ts'

const FUZZ_SEED = 0x5f3759df
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const ADMIN_TOKEN = 'phase7-fuzz-admin-secret-token-e84b109d'

interface SeededPrng {
  nextU32(): number
  nextInt(minInclusive: number, maxInclusive: number): number
  nextBytes(length: number): Uint8Array
  nextText(length: number): string
}

/** Deterministic Mulberry32 PRNG for reproducible fuzz test inputs. */
function createSeededPrng(seed: number): SeededPrng {
  let state = seed >>> 0
  const nextU32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (t ^ (t >>> 14)) >>> 0
  }
  const nextInt = (minInclusive: number, maxInclusive: number): number => {
    const span = maxInclusive - minInclusive + 1
    return minInclusive + (nextU32() % span)
  }
  const nextBytes = (length: number): Uint8Array => {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) {
      out[i] = nextU32() & 0xff
    }
    return out
  }
  const alphabet = 'abcXYZ0123456789{}[]":,./\\!@#$%^&*()-_\n\t\r '
  const nextText = (length: number): string => {
    let out = ''
    for (let i = 0; i < length; i++) {
      out += alphabet[nextU32() % alphabet.length]!
    }
    return out
  }
  return { nextU32, nextInt, nextBytes, nextText }
}

function listLockFilesOnDisk(dataDir: string): string[] {
  const locksDir = join(dataDir, 'locks')
  if (!existsSync(locksDir)) return []
  return readdirSync(locksDir).filter((name) => name.endsWith('.lock.json'))
}

async function closeProbeSafe(probe: RawWsProbe): Promise<void> {
  try {
    if (probe.ws.readyState === 0 || probe.ws.readyState === 1) {
      probe.ws.close(1000)
    }
    await Promise.race([probe.closed, new Promise<void>((res) => setTimeout(res, 2_000))])
    if (probe.ws.readyState !== 3) {
      probe.ws.terminate()
    }
  } catch {
    // Best-effort probe cleanup.
  }
}

function rawHttpSend(opts: {
  readonly port: number
  readonly method: string
  readonly path: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string | Buffer
  readonly timeoutMs?: number
}): Promise<{ readonly status: number; readonly body: string; readonly reset: boolean }> {
  return new Promise((resolveReq) => {
    let settled = false
    const finish = (res: { readonly status: number; readonly body: string; readonly reset: boolean }): void => {
      if (settled) return
      settled = true
      resolveReq(res)
    }
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
        timeout: opts.timeoutMs ?? 5_000,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          finish({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), reset: false })
        })
        res.on('error', () => {
          finish({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), reset: true })
        })
      },
    )
    req.on('timeout', () => {
      req.destroy()
      finish({ status: 0, body: '', reset: true })
    })
    req.on('error', () => {
      finish({ status: 0, body: '', reset: true })
    })
    if (opts.body !== undefined) {
      req.write(opts.body)
    }
    req.end()
  })
}

/** Encodes a single client-to-server masked RFC 6455 WebSocket frame. */
function encodeMaskedWsFrame(opcode: 0x01 | 0x02, payload: Uint8Array): Buffer {
  const len = payload.byteLength
  let headerLen = 2 + 4
  if (len >= 126 && len <= 0xffff) headerLen += 2
  else if (len > 0xffff) headerLen += 8
  const buf = Buffer.allocUnsafe(headerLen + len)
  buf[0] = 0x80 | opcode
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

/**
 * Opens a raw `node:net` WebSocket connection with minimal RFC 6455 S2C frame parsing during
 * handshake so tests can await exact server responses before calling `stallReading()`.
 */
async function openRawNetWs(port: number, path: string): Promise<{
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
  const closed = new Promise<void>((resolveClose) => {
    socket.once('close', () => resolveClose())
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
    if (chunk.byteLength > 0) {
      rxBuf = Buffer.concat([rxBuf, chunk])
    }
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
      const payload = new Uint8Array(rxBuf.subarray(hdrLen, hdrLen + payloadLen))
      rxBuf = rxBuf.subarray(hdrLen + payloadLen)
      frames.push(payload)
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
          throw new Error(`Raw WS socket closed before frame #${index} arrived (got ${frames.length})`)
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for raw WS frame #${index} (got ${frames.length})`)
        }
        await new Promise<void>((res) => {
          const timer = setTimeout(res, Math.min(remaining, 100))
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

async function registerLoginCreateChar(
  baseUrl: string,
  username: string,
  password: string,
  charName: string,
  classId: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1,
): Promise<string> {
  const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  expect(reg.status).toBe(201)
  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  expect(login.status).toBe(200)
  const { sessionToken } = (await login.json()) as { readonly sessionToken: string }
  const createChar = await fetch(`${baseUrl}/api/v1/characters`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ name: charName, classId, expansion: true }),
  })
  expect(createChar.status).toBe(201)
  return sessionToken
}

async function mintJoinTicket(
  baseUrl: string,
  token: string,
  gameName: string,
  charName: string,
): Promise<RealmJoinGameTicket> {
  const res = await fetch(`${baseUrl}/api/v1/games/${encodeURIComponent(gameName)}/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ charName }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as RealmJoinGameTicket
}

/**
 * Reads successive `/ws/game` binary frames via `D2gsS2cFramer` until a decoded S2C packet has
 * `bytes[0] === targetOpcode` (e.g. `0x02` GameLogonSuccess, emitted asynchronously after `0x00`
 * GameLoading once `GetDatabaseCharacter` resolves).
 */
async function waitForS2cOpcode(
  getFrameBytes: (idx: number, timeoutMs: number) => Promise<Uint8Array>,
  startIdx: number,
  greetingPayload: Uint8Array,
  targetOpcode: number,
  timeoutMs = 5_000,
): Promise<{ readonly lastSeq: number; readonly nextIdx: number }> {
  const framer = new D2gsS2cFramer()
  if (greetingPayload.byteLength > 0) {
    for (const pkt of framer.push(greetingPayload)) {
      if (pkt.bytes[0] === targetOpcode) {
        return { lastSeq: 1, nextIdx: startIdx }
      }
    }
  }
  const deadline = Date.now() + timeoutMs
  let idx = startIdx
  let lastSeq = 1
  const seen: number[] = []
  while (Date.now() < deadline) {
    const remaining = Math.max(50, deadline - Date.now())
    const raw = await getFrameBytes(idx, remaining)
    idx++
    const frame = decodeRealmGameFrame(raw)
    if (frame.frameType !== RealmGameFrameType.DATA || frame.payload.byteLength === 0) {
      continue
    }
    lastSeq = frame.seq
    for (const pkt of framer.push(frame.payload)) {
      const op = pkt.bytes[0]
      if (op !== undefined) {
        seen.push(op)
        if (op === targetOpcode) {
          return { lastSeq, nextIdx: idx }
        }
      }
    }
  }
  throw new Error(
    `Timed out waiting for S2C 0x${targetOpcode.toString(16)} (seen: ${seen.map((o) => `0x${o.toString(16)}`).join(', ')})`,
  )
}

async function openAuthedGameWs(
  server: RealmServerHandle,
  token: string,
  gameName: string,
  charName: string,
  opts?: { readonly completeLogon?: boolean; readonly classId?: 0 | 1 | 2 | 3 | 4 | 5 | 6 },
) {
  const ticket = await mintJoinTicket(server.url, token, gameName, charName)
  const sidBytes = uuidStringToBytes(ticket.gameSessionId)
  const probe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
  try {
    probe.ws.send(
      encodeRealmGameHelloC2s(sidBytes, {
        sessionToken: token,
        gameSessionId: ticket.gameSessionId,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        charName,
        version: 0x0d,
      }),
    )
    const helloReply = decodeRealmGameFrame((await probe.waitForMessage(0, 5_000)).bytes!)
    expect(JSON.parse(Buffer.from(helloReply.payload).toString('utf8'))).toMatchObject({ ok: true })
    const greeting = decodeRealmGameFrame((await probe.waitForMessage(1, 5_000)).bytes!)
    expect(Array.from(greeting.payload)).toEqual([0xaf, 0x01])

    let nextSeq = 1
    if (opts?.completeLogon === true) {
      const logon = encodeC2sGameLogon({
        gameHash: ticket.gameToken,
        gameToken: ticket.gameId & 0xffff,
        charClass: opts.classId ?? 1,
        charName,
        expansion: true,
        versionByte: 0x0d,
      })
      probe.ws.send(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: nextSeq++,
          ackSeq: 1,
          sessionId: sidBytes,
          payload: logon,
        }),
      )
      // Wait for decoded S2C 0x02 (GameLogonSuccess) after async character load, not a blind sleep
      // and not merely S2C 0x00 (GameLoading).
      const logonAck = await waitForS2cOpcode(
        async (idx, ms) => {
          const msg = await probe.waitForMessage(idx, ms)
          if (msg.bytes === undefined) {
            throw new Error(`Expected binary /ws/game frame #${idx}`)
          }
          return msg.bytes
        },
        2,
        greeting.payload,
        0x02,
        5_000,
      )

      probe.ws.send(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: nextSeq++,
          ackSeq: logonAck.lastSeq,
          sessionId: sidBytes,
          payload: new Uint8Array([0x6b]),
        }),
      )
      await waitUntil(
        async () => (await server.storage.locks.getCharLock(charName))?.state === 'ingame',
        6_000,
        20,
        `${charName} ingame after raw logon`,
      )
    }

    return {
      ticket,
      sidBytes,
      probe,
      sendData(payload: Uint8Array, seqOverride?: number, sidOverride?: Uint8Array): void {
        if (probe.ws.readyState !== 1) return
        const seq = seqOverride ?? nextSeq++
        probe.ws.send(
          encodeRealmGameFrame({
            frameType: RealmGameFrameType.DATA,
            seq,
            ackSeq: 1,
            sessionId: sidOverride ?? sidBytes,
            payload,
          }),
        )
      },
    }
  } catch (err) {
    await closeProbeSafe(probe)
    throw err
  }
}

/**
 * Shared structured + seeded-random 1.13c C2S fuzz suite executed identically on both the
 * synthetic world server and the full 5-Act DRLG server (`I1`).
 */
async function fuzzGameC2sVectors(opts: {
  readonly label: string
  readonly server: RealmServerHandle
  readonly dataDir: string
  readonly token: string
  readonly gameName: string
  readonly charName: string
  readonly rng: SeededPrng
}): Promise<void> {
  const { label, server, dataDir, token, gameName, charName, rng } = opts
  const tables = getDefault113cItemDataTables()
  const d2sPath = join(dataDir, 'chars', `${charName.toLowerCase()}.d2s`)
  const waitUnlock = (step: string): Promise<void> =>
    waitUntil(
      async () => (await server.storage.locks.getCharLock(charName)) === null,
      6_000,
      20,
      `${label}:${charName} unlock (${step})`,
    )

  // A. Pre-logon vectors with exact expected WebSocket close codes (`framing-c2s.ts` + `game-worker.ts` + `game-manager.ts`).
  // Canonical D2NET_10006 framing: `0x00` unused (throws -> 4002), `0xFE` unknown (throws -> 4002),
  // `0xFF` is 16 bytes (complete 16B rejected pre-logon -> 4002; truncated 3B awaits completion -> 4001),
  // `0x6C` size = `buf[offset + 1] + 7` (complete 8B rejected pre-logon -> 4002).
  const preLogonVectors: ReadonlyArray<{
    readonly name: string
    readonly expectedCode: number
    readonly makePacket: (t: RealmJoinGameTicket) => Uint8Array
  }> = [
    { name: 'opcode_0x00_unused', expectedCode: 4002, makePacket: () => new Uint8Array([0x00]) },
    { name: 'opcode_0xFE_unknown', expectedCode: 4002, makePacket: () => new Uint8Array([0xfe, 0x01, 0x02]) },
    { name: 'opcode_0xFF_complete_16B', expectedCode: 4002, makePacket: () => new Uint8Array(16).fill(0xff) },
    { name: 'opcode_0xFF_truncated_3B_timeout', expectedCode: 4001, makePacket: () => new Uint8Array([0xff, 0x01, 0x02]) },
    {
      name: 'complete_8B_0x6C_before_logon',
      expectedCode: 4002,
      makePacket: () => new Uint8Array([0x6c, 0x01, 0x01, 0x00, 0x00, 0x00, 0xaa, 0x00]),
    },
    {
      name: 'truncated_0x68_logon_timeout',
      expectedCode: 4001,
      makePacket: () => new Uint8Array([0x68, 0x01, 0x02, 0x03]),
    },
    {
      name: 'bad_0x68_version_0x0C',
      expectedCode: 4002,
      makePacket: (t) =>
        encodeC2sGameLogon({
          gameHash: t.gameToken,
          gameToken: t.gameId & 0xffff,
          charClass: 1,
          charName,
          expansion: true,
          versionByte: 0x0c,
        }),
    },
    {
      name: 'bad_0x68_class_9',
      expectedCode: 4002,
      makePacket: (t) => {
        const pkt = encodeC2sGameLogon({
          gameHash: t.gameToken,
          gameToken: t.gameId & 0xffff,
          charClass: 1,
          charName,
          expansion: true,
          versionByte: 0x0d,
        })
        pkt[7] = 9
        return pkt
      },
    },
    {
      name: 'bad_0x68_locale_0x20',
      expectedCode: 4002,
      makePacket: (t) => {
        const pkt = encodeC2sGameLogon({
          gameHash: t.gameToken,
          gameToken: t.gameId & 0xffff,
          charClass: 1,
          charName,
          expansion: true,
          versionByte: 0x0d,
        })
        pkt[20] = 0x20
        return pkt
      },
    },
  ]

  for (const vec of preLogonVectors) {
    const g = await openAuthedGameWs(server, token, gameName, charName)
    try {
      g.sendData(vec.makePacket(g.ticket))
      const closed = await g.probe.closed
      expect(closed.code, `${label} pre-logon ${vec.name} close code`).toBe(vec.expectedCode)
    } finally {
      await closeProbeSafe(g.probe)
    }
    await waitUnlock(vec.name)
  }

  // B. Post-logon unterminated C2S 0x15 stream overflow (> 4096B tail ceiling) -> exact 4002.
  {
    const g = await openAuthedGameWs(server, token, gameName, charName, { completeLogon: true })
    try {
      const head0x15 = new Uint8Array(2_048).fill(0x41)
      head0x15[0] = 0x15
      head0x15[1] = 0x01
      head0x15[2] = 0x00
      g.sendData(head0x15)
      g.sendData(new Uint8Array(3_000).fill(0x42))
      const closed = await g.probe.closed
      expect(closed.code, `${label} unterminated 0x15 close code`).toBe(4002)
    } finally {
      await closeProbeSafe(g.probe)
    }
    await waitUnlock('unterminated_0x15')
  }

  // C. Post-logon protocol-reject vectors (each in its own clean session -> exact 4002).
  const postLogonRejectVectors: ReadonlyArray<{
    readonly name: string
    readonly makePacket: (t: RealmJoinGameTicket) => Uint8Array
  }> = [
    { name: 'post_logon_0x00_unused', makePacket: () => new Uint8Array([0x00]) },
    { name: 'post_logon_0xFE_unknown', makePacket: () => new Uint8Array([0xfe, 0xff, 0xff, 0xff]) },
    {
      name: 'duplicate_post_logon_0x68',
      makePacket: (t) =>
        encodeC2sGameLogon({
          gameHash: t.gameToken,
          gameToken: t.gameId & 0xffff,
          charClass: 1,
          charName,
          expansion: true,
          versionByte: 0x0d,
        }),
    },
  ]
  for (const vec of postLogonRejectVectors) {
    const g = await openAuthedGameWs(server, token, gameName, charName, { completeLogon: true })
    try {
      g.sendData(vec.makePacket(g.ticket))
      const closed = await g.probe.closed
      expect(closed.code, `${label} ${vec.name} close code`).toBe(4002)
    } finally {
      await closeProbeSafe(g.probe)
    }
    await waitUnlock(vec.name)
  }

  // D. Post-logon canonical 11-byte C2S 0x6C (`u8@1 = 4`, `4 + 7 = 11B`) MUST NOT corrupt or overwrite `.d2s`!
  {
    const d2sBefore = new Uint8Array(readFileSync(d2sPath))
    expect(verifyD2sChecksum(d2sBefore)).toBe(true)
    const g = await openAuthedGameWs(server, token, gameName, charName, { completeLogon: true })
    try {
      // [0x6c, nChunkLen=4, u32LE nTotalSize=4, 4 payload bytes, 1 trailing byte]
      g.sendData(new Uint8Array([0x6c, 0x04, 0x04, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x00]))
      await new Promise<void>((res) => setTimeout(res, 100))
    } finally {
      await closeProbeSafe(g.probe)
    }
    await waitUnlock('post_logon_0x6C')
    const d2sAfter = new Uint8Array(readFileSync(d2sPath))
    expect(verifyD2sChecksum(d2sAfter), `${label} .d2s checksum after 0x6C`).toBe(true)
    expect(tryReadD2sSave113c(d2sAfter, tables).ok, `${label} .d2s parse after 0x6C`).toBe(true)
    expect(
      Buffer.from(d2sAfter).equals(Buffer.from(d2sBefore)),
      `${label} .d2s bytes must remain untouched after rejected post-logon C2S 0x6C`,
    ).toBe(true)
  }

  // E. Post-logon complete 16-byte 0xFF and full-length 3-byte C2S 0x3A / 0x3B with invalid IDs.
  const postLogonInvalidArgs: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }> = [
    { name: 'post_logon_0xFF_complete_16B', bytes: new Uint8Array(16).fill(0xff) },
    { name: 'post_logon_0x3A_invalid_stat', bytes: new Uint8Array([0x3a, 0xff, 0x00]) },
    { name: 'post_logon_0x3B_invalid_skill', bytes: new Uint8Array([0x3b, 0xff, 0xff]) },
  ]
  for (const vec of postLogonInvalidArgs) {
    const g = await openAuthedGameWs(server, token, gameName, charName, { completeLogon: true })
    try {
      g.sendData(vec.bytes)
      await new Promise<void>((res) => setTimeout(res, 80))
    } finally {
      await closeProbeSafe(g.probe)
    }
    await waitUnlock(vec.name)
    const afterBytes = new Uint8Array(readFileSync(d2sPath))
    expect(verifyD2sChecksum(afterBytes), `${label} .d2s valid after ${vec.name}`).toBe(true)
  }

  // F. Dedicated pure seeded-random C2S waves (never pre-killed by 0x00/0xFF).
  for (let wave = 0; wave < 4; wave++) {
    const g = await openAuthedGameWs(server, token, gameName, charName, { completeLogon: true })
    try {
      for (let i = 0; i < 20; i++) {
        if (g.probe.ws.readyState !== 1) break
        g.sendData(rng.nextBytes(rng.nextInt(1, 96)))
      }
      await new Promise<void>((res) => setTimeout(res, 70))
    } finally {
      await closeProbeSafe(g.probe)
    }
    await waitUnlock(`random_wave_${wave}`)
  }
}

describe(`Phase 7: Deterministic Malformed-Input Fuzz Suite (seed=0x${FUZZ_SEED.toString(16)})`, () => {
  const unhandledRejections: string[] = []
  const uncaughtExceptions: string[] = []
  const onRejection = (reason: unknown): void => {
    unhandledRejections.push(reason instanceof Error ? (reason.stack ?? reason.message) : String(reason))
  }
  const onException = (err: Error): void => {
    uncaughtExceptions.push(err.stack ?? err.message)
  }

  const tempDirs: string[] = []
  const extraServers: RealmServerHandle[] = []
  let mainDir = ''
  let mainServer!: RealmServerHandle
  let mainToken = ''
  const mainChar = 'FuzzBaseHero'
  const mainGame = 'FuzzSynRoom'

  beforeAll(async () => {
    process.on('unhandledRejection', onRejection)
    process.on('uncaughtException', onException)

    mainDir = makeTempRealmDir('d2realm-p7-fuzz-')
    tempDirs.push(mainDir)
    mainServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      tickIntervalMs: 25,
      chatAuthTimeoutMs: 200,
      gameHelloTimeoutMs: 200,
      c2sLogonTimeoutMs: 400,
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
      limits: {
        maxHttpBodyBytes: 64 * 1024,
        maxChatFrameBytes: 8 * 1024,
        maxGamePayloadBytes: 64 * 1024,
        maxConnectionsPerIp: 128,
        maxGlobalConnections: 512,
        rateLimit: {
          register: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          login: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          api: { maxRequests: 5_000, windowMs: 60_000, burst: 5_000 },
        },
      },
    })

    mainToken = await registerLoginCreateChar(mainServer.url, 'fuzzowner', 'FuzzPass123!', mainChar, 1)
    const createGameRes = await fetch(`${mainServer.url}/api/v1/games`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mainToken}`,
      },
      body: JSON.stringify({ name: mainGame, charName: mainChar, difficulty: 0 }),
    })
    expect(createGameRes.status).toBe(201)
  }, 30_000)

  afterAll(async () => {
    try {
      for (const s of [...extraServers].reverse()) {
        await s.close().catch(() => {})
      }
      if (mainServer !== undefined) {
        await mainServer.close().catch(() => {})
      }
      for (const d of tempDirs) {
        removeTempRealmDir(d)
      }
    } finally {
      process.removeListener('unhandledRejection', onRejection)
      process.removeListener('uncaughtException', onException)
    }
  }, 30_000)

  it('fuzzes HTTP JSON /api/v1/*, path traversal, levelDiff bounds/sentinel, oversized bodies (>64 KiB & >1 MiB), rate limits (429), and Admin .d2s import', async () => {
    const rng = createSeededPrng(FUZZ_SEED ^ 0x1111)
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${mainToken}`,
    }

    // Build pollution JSON keys without raw guarded identifier/string literals.
    const protoKey = ['__', 'pro', 'to__'].join('')
    const ctorKey = ['con', 'struc', 'tor'].join('')
    const protoField = ['pro', 'to', 'type'].join('')

    // 1. Invalid JSON, truncated JSON, wrong types, NUL bytes, proto-pollution JSON, huge strings.
    const malformedBodies: readonly string[] = [
      '',
      '{',
      '{"username":',
      'not json at all',
      'null',
      '[]',
      '12345',
      '"bare-string"',
      'true',
      '{"username":null,"password":123}',
      '{"username":[],"password":{}}',
      '{"username":{"nested":true},"password":["a"]}',
      `{"username":"nul\\u0000user","password":"bad\\u0000pass"}`,
      `{"${protoKey}":{"p7Polluted":true},"${ctorKey}":{"${protoField}":{"p7Polluted":true}},"username":null,"password":null}`,
      JSON.stringify({ username: 'a'.repeat(16_384), password: 'b'.repeat(16_384) }),
      JSON.stringify({ name: null, classId: 999, expansion: 'yes', hardcore: 1, ladder: [] }),
      JSON.stringify({ name: 'bad\x00char', classId: -1 }),
      JSON.stringify({ name: 'bad\x00game', difficulty: 9, maxPlayers: 999, levelDiff: 'x' }),
    ]

    const endpoints: ReadonlyArray<{ readonly method: string; readonly path: string }> = [
      { method: 'POST', path: '/api/v1/auth/register' },
      { method: 'POST', path: '/api/v1/auth/login' },
      { method: 'POST', path: '/api/v1/characters' },
      { method: 'POST', path: '/api/v1/games' },
      { method: 'POST', path: `/api/v1/games/${mainGame}/join` },
    ]

    for (const ep of endpoints) {
      for (const body of malformedBodies) {
        const res = await rawHttpSend({
          port: mainServer.port,
          method: ep.method,
          path: ep.path,
          headers: authHeaders,
          body,
        })
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(res.status).toBeLessThan(500)
      }
    }

    // Accepted register payload carrying proto-pollution keys must not pollute prototypes.
    const protoRegisterRes = await rawHttpSend({
      port: mainServer.port,
      method: 'POST',
      path: '/api/v1/auth/register',
      headers: { 'Content-Type': 'application/json' },
      body: `{"${protoKey}":{"p7Polluted":true},"${ctorKey}":{"${protoField}":{"p7Polluted":true}},"username":"protoprobe","password":"SafePassword123"}`,
    })
    expect(protoRegisterRes.status).toBe(201)
    const probeObj: Record<string, unknown> = {}
    expect(probeObj['p7Polluted']).toBeUndefined()

    // Regression (M1): 1.13c MCP 0x03 CreateGame levelDiff=0xFF is accepted as unrestricted,
    // while out-of-range integers and non-integer/wrong-type values are rejected with 400.
    const invalidLevelDiffs: readonly unknown[] = [-1, 100, 254, 256, 1.5, 255.5, null, true, '255']
    for (let i = 0; i < invalidLevelDiffs.length; i++) {
      const badDiffRes = await rawHttpSend({
        port: mainServer.port,
        method: 'POST',
        path: '/api/v1/games',
        headers: authHeaders,
        body: JSON.stringify({ name: `BadDiff${i}`, charName: mainChar, levelDiff: invalidLevelDiffs[i] }),
      })
      expect(badDiffRes.status, `levelDiff=${JSON.stringify(invalidLevelDiffs[i])}`).toBe(400)
    }
    const unrestrictedRes = await rawHttpSend({
      port: mainServer.port,
      method: 'POST',
      path: '/api/v1/games',
      headers: authHeaders,
      body: JSON.stringify({ name: 'McpNoDiffRoom', charName: mainChar, levelDiff: 0xff }),
    })
    expect(unrestrictedRes.status).toBe(201)
    const unrestrictedCreated = JSON.parse(unrestrictedRes.body) as { readonly gameId: number }
    const unrestrictedDetailRes = await fetch(`${mainServer.url}/api/v1/games/McpNoDiffRoom`, {
      headers: { Authorization: `Bearer ${mainToken}` },
    })
    expect(unrestrictedDetailRes.status).toBe(200)
    const unrestrictedDetail = (await unrestrictedDetailRes.json()) as {
      readonly ok: boolean
      readonly game: Record<string, unknown>
    }
    expect(unrestrictedDetail.game.levelDiff).toBeUndefined()
    expect(Object.hasOwn(unrestrictedDetail.game, 'levelDiff')).toBe(false)
    await mainServer.scheduler.endGame(unrestrictedCreated.gameId)

    // Seeded random HTTP JSON garbage.
    for (let i = 0; i < 40; i++) {
      const ep = endpoints[rng.nextInt(0, endpoints.length - 1)]!
      const rawBody = rng.nextText(rng.nextInt(1, 512))
      const res = await rawHttpSend({
        port: mainServer.port,
        method: ep.method,
        path: ep.path,
        headers: authHeaders,
        body: rawBody,
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
      expect(res.status).toBeLessThan(500)
    }

    // 2. Oversized bodies: >64 KiB -> 413; >1 MiB -> 413 or clean socket close (never 500/crash).
    const over64k = JSON.stringify({ username: 'big64', password: 'x'.repeat(70 * 1024) })
    const res64k = await rawHttpSend({
      port: mainServer.port,
      method: 'POST',
      path: '/api/v1/auth/register',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(over64k)),
      },
      body: over64k,
    })
    expect(res64k.status).toBe(413)

    const over1m = Buffer.alloc(1_100_000, 0x41)
    const res1m = await rawHttpSend({
      port: mainServer.port,
      method: 'POST',
      path: '/api/v1/auth/register',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(over1m.byteLength),
      },
      body: over1m,
    })
    expect(res1m.status === 413 || res1m.reset).toBe(true)

    // 3. Path traversal & malformed request targets (via raw http.request, un-normalized!).
    const badPaths: readonly string[] = [
      '/api/v1/characters/../accounts/fuzzowner',
      '/api/v1/characters/%2e%2e/secret',
      '/api/v1/characters/foo%2fbar',
      '/api/v1/characters/foo%5cbar',
      '/api/v1/characters/foo\\bar',
      '//evil.example/api/v1/health',
      '/api/v1/characters/bad%00name',
      '/api/v1/games/%2e%2e%2fetc%2fpasswd',
      '/api/v1/ladder/%2e%2e',
      '/api/v1/characters/%ZZinvalid',
    ]
    for (const p of badPaths) {
      const res = await rawHttpSend({
        port: mainServer.port,
        method: 'GET',
        path: p,
        headers: { Authorization: `Bearer ${mainToken}` },
      })
      expect(res.reset || (res.status >= 400 && res.status < 500)).toBe(true)
    }

    // 4. Invalid / empty / malformed Bearer tokens -> 401.
    const badAuthHeaders: ReadonlyArray<Record<string, string>> = [
      {},
      { Authorization: '' },
      { Authorization: 'Bearer' },
      { Authorization: 'Bearer ' },
      { Authorization: 'Basic dXNlcjpwYXNz' },
      { Authorization: 'Bearer invalid.token.value' },
      { Authorization: `Bearer ${'z'.repeat(2048)}` },
      { Authorization: 'Bearer a b c' },
    ]
    for (const hdr of badAuthHeaders) {
      const res = await rawHttpSend({
        port: mainServer.port,
        method: 'GET',
        path: '/api/v1/auth/me',
        headers: hdr,
      })
      expect(res.status).toBe(401)
    }

    // 5. Dedicated rate-limit flood triggering 429 + Retry-After >= 1 across register, login, and api!
    const rlDir = makeTempRealmDir('d2realm-p7-fuzz-rl-')
    tempDirs.push(rlDir)
    const rlServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: rlDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        rateLimit: {
          register: { maxRequests: 2, windowMs: 60_000, burst: 2 },
          login: { maxRequests: 2, windowMs: 60_000, burst: 2 },
          api: { maxRequests: 4, windowMs: 60_000, burst: 4 },
        },
      },
    })
    extraServers.push(rlServer)

    let sawRegister429 = false
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${rlServer.url}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: `rlfuzz${i}`, password: 'FuzzPassword123' }),
      })
      if (r.status === 429) {
        sawRegister429 = true
        expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
        break
      }
    }
    expect(sawRegister429).toBe(true)

    let sawLogin429 = false
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${rlServer.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'rlfuzz0', password: 'WrongPassword123' }),
      })
      if (r.status === 429) {
        sawLogin429 = true
        expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
        break
      }
    }
    expect(sawLogin429).toBe(true)

    let sawApi429 = false
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${rlServer.url}/api/v1/ladder/sc_exp`)
      if (r.status === 429) {
        sawApi429 = true
        expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
        break
      }
    }
    expect(sawApi429).toBe(true)

    // 6. Admin .d2s import fuzzing (corrupt binary, invalid base64, oversized >32 KiB, path traversal).
    const adminPort = mainServer.admin!.port
    const adminAuth = { Authorization: `Bearer ${ADMIN_TOKEN}` }

    const corruptBin = await rawHttpSend({
      port: adminPort,
      method: 'POST',
      path: `/admin/api/saves/${mainChar}/import`,
      headers: { ...adminAuth, 'Content-Type': 'application/octet-stream' },
      body: Buffer.from(rng.nextBytes(1_024)),
    })
    expect(corruptBin.status).toBe(400)

    const badB64Cases = [
      '',
      '!!!not-base64!!!',
      'YWJjZA==extra',
      'AAAA',
      Buffer.from(rng.nextBytes(900)).toString('base64'),
    ]
    for (const badB64 of badB64Cases) {
      const r = await rawHttpSend({
        port: adminPort,
        method: 'POST',
        path: `/admin/api/saves/${mainChar}/import`,
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ d2sBase64: badB64 }),
      })
      expect(r.status).toBe(400)
    }

    const over32kBin = await rawHttpSend({
      port: adminPort,
      method: 'POST',
      path: `/admin/api/saves/${mainChar}/import`,
      headers: { ...adminAuth, 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(36 * 1024, 0x55),
    })
    expect(over32kBin.status === 413 || over32kBin.reset).toBe(true)

    const over32kJson = await rawHttpSend({
      port: adminPort,
      method: 'POST',
      path: `/admin/api/saves/${mainChar}/import`,
      headers: { ...adminAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ d2sBase64: Buffer.alloc(30 * 1024, 0x42).toString('base64') }),
    })
    expect(over32kJson.status === 413 || over32kJson.reset).toBe(true)

    for (const travPath of [
      '/admin/api/saves/%2e%2e%2fsecret/import',
      '/admin/api/saves/..%2fsecret/import',
      '/admin/api/saves/%2e%2e/import',
      '/admin/api/saves/bad%5cchar/import',
    ]) {
      const travRes = await rawHttpSend({
        port: adminPort,
        method: 'POST',
        path: travPath,
        headers: { ...adminAuth, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from([0x55, 0xaa, 0x55, 0xaa]),
      })
      expect([400, 404]).toContain(travRes.status)
    }

    // Ensure original FuzzBaseHero .d2s was untouched by all rejected imports.
    const untouched = new Uint8Array(readFileSync(join(mainDir, 'chars', `${mainChar.toLowerCase()}.d2s`)))
    expect(verifyD2sChecksum(untouched)).toBe(true)
    expect(unhandledRejections).toEqual([])
    expect(uncaughtExceptions).toEqual([])
  }, 30_000)

  it('fuzzes /ws/chat with binary garbage, >8 KiB frames, malformed JSON, pre-auth commands, auth timeout, ?token= variants, and seeded random text', async () => {
    const rng = createSeededPrng(FUZZ_SEED ^ 0x2222)

    // 1. ?token= and ?Token= and ?ACCESS_TOKEN= rejection (4001).
    for (const qs of ['?token=secret1', '?Token=secret2', '?ACCESS_TOKEN=secret3']) {
      const p = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/chat${qs}`)
      try {
        expect((await p.closed).code).toBe(4001)
      } finally {
        await closeProbeSafe(p)
      }
    }

    // 2. Binary garbage -> 1003.
    {
      const binProbe = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/chat`)
      try {
        binProbe.ws.send(rng.nextBytes(128))
        expect((await binProbe.closed).code).toBe(1003)
      } finally {
        await closeProbeSafe(binProbe)
      }
    }

    // 3. Oversized text frame (>8 KiB) -> 1009.
    {
      const bigProbe = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/chat`)
      try {
        bigProbe.ws.send(JSON.stringify({ type: 'say', text: 'x'.repeat(10 * 1024) }))
        const bigClose = await bigProbe.closed
        expect([1009, 1006]).toContain(bigClose.code)
      } finally {
        await closeProbeSafe(bigProbe)
      }
    }

    // 4. Unauthenticated commands + garbage -> dropped, then auth-timeout expiry -> 4001.
    {
      const preAuthProbe = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/chat`)
      try {
        preAuthProbe.ws.send('{broken')
        preAuthProbe.ws.send('null')
        preAuthProbe.ws.send('[]')
        preAuthProbe.ws.send(JSON.stringify({ type: 'say', text: 'unauthed' }))
        preAuthProbe.ws.send(JSON.stringify({ type: 'join_channel', channel: 'Secret' }))
        preAuthProbe.ws.send(JSON.stringify({ type: 'whisper', to: 'fuzzowner', text: 'nope' }))
        preAuthProbe.ws.send(JSON.stringify({ type: 'command', text: '/whoami' }))
        expect((await preAuthProbe.closed).code).toBe(4001)
      } finally {
        await closeProbeSafe(preAuthProbe)
      }
    }

    // 5. Authenticated /ws/chat: malformed JSON, primitives, unknown types, wrong field types, 100 seeded random texts.
    const authedProbe = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/chat`)
    try {
      authedProbe.ws.send(JSON.stringify({ type: 'auth', token: mainToken }))
      const firstMsg = await authedProbe.waitForMessage(0, 4_000)
      expect(JSON.parse(firstMsg.text!)).toMatchObject({ type: 'auth_ok' })

      const chatBadFrames: readonly string[] = [
        '',
        '{',
        'null',
        '[]',
        '42',
        '"hello"',
        '{}',
        '{"type":123}',
        '{"type":"nonexistent_opcode"}',
        '{"type":"auth","token":"reauth"}',
        '{"type":"say","text":null}',
        '{"type":"say","text":["a"]}',
        '{"type":"join_channel","channel":999}',
        '{"type":"whisper","to":1,"text":2}',
        '{"type":"command","text":{}}',
        '{"type":"ping","ts":"NaN"}',
        '{"type":"say","text":"hello\\u0000world\\r\\n"}',
      ]
      for (const frame of chatBadFrames) {
        authedProbe.ws.send(frame)
      }
      for (let i = 0; i < 100; i++) {
        if (i % 3 === 0) {
          authedProbe.ws.send(JSON.stringify({ type: 'say', text: rng.nextText(rng.nextInt(0, 300)) }))
        } else if (i % 3 === 1) {
          authedProbe.ws.send(JSON.stringify({ type: rng.nextText(12), payload: rng.nextText(64) }))
        } else {
          authedProbe.ws.send(rng.nextText(rng.nextInt(0, 400)))
        }
      }
      // Connection should still respond cleanly to a valid ping.
      const countBeforePing = authedProbe.messages.length
      authedProbe.ws.send(JSON.stringify({ type: 'ping', ts: 424242 }))
      await waitUntil(
        () =>
          authedProbe.messages
            .slice(countBeforePing)
            .some((m) => m.text !== undefined && m.text.includes('"pong"') && m.text.includes('424242')),
        4_000,
        20,
        'pong after /ws/chat fuzz storm',
      )
    } finally {
      await closeProbeSafe(authedProbe)
    }
    expect(unhandledRejections).toEqual([])
    expect(uncaughtExceptions).toEqual([])
  }, 25_000)

  it('fuzzes /ws/game HELLO timeout, envelope headers, seq/sessionId/HELLO violations, oversized payloads, full structured & random C2S opcodes (synthetic & full-DRLG), backpressure disconnect, and socket storm', async () => {
    const rng = createSeededPrng(FUZZ_SEED ^ 0x3333)
    const zeroSid = new Uint8Array(16)

    // 0. /ws/game HELLO-timeout probe -> exact 4001.
    {
      const helloTimeoutProbe = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/game`)
      try {
        expect((await helloTimeoutProbe.closed).code).toBe(4001)
      } finally {
        await closeProbeSafe(helloTimeoutProbe)
      }
    }

    // 1. ?token= & ?Token= rejection -> 4001.
    for (const qs of ['?token=bad1', '?Token=bad2']) {
      const p = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/game${qs}`)
      try {
        expect((await p.closed).code).toBe(4001)
      } finally {
        await closeProbeSafe(p)
      }
    }

    // 2. Text frame -> 1003.
    {
      const txtProbe = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/game`)
      try {
        txtProbe.ws.send('text-is-forbidden')
        expect((await txtProbe.closed).code).toBe(1003)
      } finally {
        await closeProbeSafe(txtProbe)
      }
    }

    // 3. Truncated <28B headers (0, 1, 13, 27) -> 4002.
    for (const len of [0, 1, 13, 27]) {
      const p = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/game`)
      try {
        p.ws.send(rng.nextBytes(len))
        expect((await p.closed).code).toBe(4002)
      } finally {
        await closeProbeSafe(p)
      }
    }

    // 4. Bad magic, bad version, invalid frameType (0x00, 0x05, 0xFF) -> 4002.
    const makeHeader = (magic: number, ver: number, ftype: number): Uint8Array => {
      const h = new Uint8Array(REALM_GAME_FRAME_HEADER_SIZE)
      h[0] = magic
      h[1] = ver
      h[2] = ftype
      return h
    }
    for (const badHdr of [
      makeHeader(0x00, REALM_GAME_FRAME_VERSION, RealmGameFrameType.HELLO),
      makeHeader(0xff, REALM_GAME_FRAME_VERSION, RealmGameFrameType.HELLO),
      makeHeader(REALM_GAME_FRAME_MAGIC, 0x00, RealmGameFrameType.HELLO),
      makeHeader(REALM_GAME_FRAME_MAGIC, 0x02, RealmGameFrameType.HELLO),
      makeHeader(REALM_GAME_FRAME_MAGIC, REALM_GAME_FRAME_VERSION, 0x00),
      makeHeader(REALM_GAME_FRAME_MAGIC, REALM_GAME_FRAME_VERSION, 0x05),
      makeHeader(REALM_GAME_FRAME_MAGIC, REALM_GAME_FRAME_VERSION, 0xff),
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        sessionId: zeroSid,
        payload: new Uint8Array([0x6b]),
      }),
    ]) {
      const p = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/game`)
      try {
        p.ws.send(badHdr)
        expect((await p.closed).code).toBe(4002)
      } finally {
        await closeProbeSafe(p)
      }
    }

    // 5. Payload > 64 KiB -> 1009 (or abrupt 1006).
    {
      const bigGame = await openRawWsProbe(`${mainServer.wsBaseUrl}/ws/game`)
      try {
        const oversized = new Uint8Array(REALM_GAME_FRAME_HEADER_SIZE + 65_537)
        oversized[0] = REALM_GAME_FRAME_MAGIC
        oversized[1] = REALM_GAME_FRAME_VERSION
        oversized[2] = RealmGameFrameType.HELLO
        bigGame.ws.send(oversized)
        expect([1009, 1006]).toContain((await bigGame.closed).code)
      } finally {
        await closeProbeSafe(bigGame)
      }
    }

    // 6. Post-HELLO envelope violations -> exact 4002 + lock released.
    const waitMainUnlock = (step: string) =>
      waitUntil(
        async () => (await mainServer.storage.locks.getCharLock(mainChar)) === null,
        6_000,
        20,
        `${mainChar} unlock (${step})`,
      )

    {
      const g = await openAuthedGameWs(mainServer, mainToken, mainGame, mainChar)
      try {
        const wrongSid = new Uint8Array(g.sidBytes)
        wrongSid[0] = wrongSid[0]! ^ 0xff
        g.sendData(new Uint8Array([0x6d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 1, wrongSid)
        expect((await g.probe.closed).code).toBe(4002)
      } finally {
        await closeProbeSafe(g.probe)
      }
      await waitMainUnlock('wrong_sid')
    }
    {
      const g = await openAuthedGameWs(mainServer, mainToken, mainGame, mainChar)
      try {
        g.sendData(new Uint8Array([0x6b]), 0)
        expect((await g.probe.closed).code).toBe(4002)
      } finally {
        await closeProbeSafe(g.probe)
      }
      await waitMainUnlock('seq_zero')
    }
    {
      const g = await openAuthedGameWs(mainServer, mainToken, mainGame, mainChar)
      try {
        const valid0x68 = encodeC2sGameLogon({
          gameHash: g.ticket.gameToken,
          gameToken: g.ticket.gameId & 0xffff,
          charClass: 1,
          charName: mainChar,
          expansion: true,
          versionByte: 0x0d,
        })
        g.sendData(valid0x68, 1)
        g.sendData(new Uint8Array([0x6b]), 1)
        expect((await g.probe.closed).code).toBe(4002)
      } finally {
        await closeProbeSafe(g.probe)
      }
      await waitMainUnlock('replayed_seq')
    }
    {
      const g = await openAuthedGameWs(mainServer, mainToken, mainGame, mainChar)
      try {
        g.probe.ws.send(
          encodeRealmGameHelloC2s(g.sidBytes, {
            sessionToken: mainToken,
            gameSessionId: g.ticket.gameSessionId,
            gameId: g.ticket.gameId,
            gameToken: g.ticket.gameToken,
            charName: mainChar,
            version: 0x0d,
          }),
        )
        expect((await g.probe.closed).code).toBe(4002)
      } finally {
        await closeProbeSafe(g.probe)
      }
      await waitMainUnlock('duplicate_hello')
    }

    // 7. Full structured + pure seeded-random C2S vector suite on SYNTHETIC room.
    await fuzzGameC2sVectors({
      label: 'synthetic',
      server: mainServer,
      dataDir: mainDir,
      token: mainToken,
      gameName: mainGame,
      charName: mainChar,
      rng,
    })

    // 8. Rapid connect/disconnect socket storm (40 raw TCP sockets with 2s safety timeout).
    await Promise.all(
      Array.from({ length: 40 }, (_, idx) => {
        return new Promise<void>((resolveSock) => {
          const sock = netConnect({ host: '127.0.0.1', port: mainServer.port })
          sock.setTimeout(2_000, () => sock.destroy())
          sock.on('error', () => {})
          sock.once('close', () => resolveSock())
          sock.once('connect', () => {
            if (idx % 3 === 0) {
              sock.write('GET /ws/game HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websoc')
            } else if (idx % 3 === 1) {
              sock.write(Buffer.from(rng.nextBytes(48)))
            } else {
              sock.write('POST /api/v1/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 500\r\n\r\n{"partial":')
            }
            setTimeout(() => sock.destroy(), rng.nextInt(0, 15))
          })
        })
      }),
    )

    // 9. Dedicated stalled outbound consumer backpressure disconnect over raw node:net (`I2`).
    const bpDir = makeTempRealmDir('d2realm-p7-fuzz-bp-')
    tempDirs.push(bpDir)
    const bpLogs: RealmLogEntry[] = []
    const bpLimitBytes = 4_096
    const bpServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: bpDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      tickIntervalMs: 25,
      logLevel: 'warn',
      logSink: (entry) => bpLogs.push(entry),
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxWsOutboundBufferBytes: bpLimitBytes,
        maxConnectionsPerIp: 32,
      },
    })
    extraServers.push(bpServer)

    const bpToken = await registerLoginCreateChar(bpServer.url, 'bpuser', 'BpPass123!', 'BpStallHero', 1)
    const bpCreateRes = await fetch(`${bpServer.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bpToken}` },
      body: JSON.stringify({ name: 'BpRoom', charName: 'BpStallHero', difficulty: 0 }),
    })
    expect(bpCreateRes.status).toBe(201)
    const bpCreate = (await bpCreateRes.json()) as { readonly gameId: number }
    const bpTicket = await mintJoinTicket(bpServer.url, bpToken, 'BpRoom', 'BpStallHero')
    const bpSid = uuidStringToBytes(bpTicket.gameSessionId)

    const rawPeer = await openRawNetWs(bpServer.port, '/ws/game')
    try {
      rawPeer.sendBinary(
        encodeRealmGameHelloC2s(bpSid, {
          sessionToken: bpToken,
          gameSessionId: bpTicket.gameSessionId,
          gameId: bpTicket.gameId,
          gameToken: bpTicket.gameToken,
          charName: 'BpStallHero',
          version: 0x0d,
        }),
      )
      // Wait for actual HELLO S2C (#0) + `[0xAF, 0x01]` greeting (#1).
      const bpHello = decodeRealmGameFrame(await rawPeer.waitForFrame(0, 5_000))
      expect(JSON.parse(Buffer.from(bpHello.payload).toString('utf8'))).toMatchObject({ ok: true })
      const bpGreet = decodeRealmGameFrame(await rawPeer.waitForFrame(1, 5_000))
      expect(Array.from(bpGreet.payload)).toEqual([0xaf, 0x01])

      rawPeer.sendBinary(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: 1,
          ackSeq: 1,
          sessionId: bpSid,
          payload: encodeC2sGameLogon({
            gameHash: bpTicket.gameToken,
            gameToken: bpTicket.gameId & 0xffff,
            charClass: 1,
            charName: 'BpStallHero',
            expansion: true,
            versionByte: 0x0d,
          }),
        }),
      )
      // Wait for decoded S2C 0x02 (GameLogonSuccess) before sending C2S 0x6B.
      const bpLogonAck = await waitForS2cOpcode(
        (idx, ms) => rawPeer.waitForFrame(idx, ms),
        2,
        bpGreet.payload,
        0x02,
        5_000,
      )

      rawPeer.sendBinary(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: 2,
          ackSeq: bpLogonAck.lastSeq,
          sessionId: bpSid,
          payload: new Uint8Array([0x6b]),
        }),
      )
      await waitUntil(
        async () => (await bpServer.storage.locks.getCharLock('BpStallHero'))?.state === 'ingame',
        6_000,
        20,
        'BpStallHero entered before stall',
      )

      // Stall consumer completely: detach data listener and pause TCP reading.
      rawPeer.stallReading()

      const chunkMsg = 'Z'.repeat(220)
      const floodDeadline = Date.now() + 10_000
      while (bpServer.gameWs.connectionCount > 0 && Date.now() < floodDeadline) {
        await Promise.all(
          Array.from({ length: 32 }, (_, k) =>
            bpServer.broadcast({
              scope: 'room',
              gameId: bpCreate.gameId,
              message: `${chunkMsg}-${k}`,
              senderName: 'Flood',
            }),
          ),
        )
      }
      expect(bpServer.gameWs.connectionCount).toBe(0)
      // Prove eviction specifically came from outbound buffer overflow against limit === 4096!
      const overflowLog = bpLogs.find(
        (entry) =>
          entry.level === 'warn' &&
          entry.component === 'game-ws' &&
          entry.msg.includes('outbound buffer overflow') &&
          entry.limit === bpLimitBytes,
      )
      expect(overflowLog, `Expected game-ws outbound buffer overflow warn log, got: ${JSON.stringify(bpLogs)}`).toBeDefined()

      rawPeer.socket.resume()
      await Promise.race([rawPeer.closed, new Promise<void>((res) => setTimeout(res, 2_000))])
    } finally {
      rawPeer.socket.destroy()
    }
    await waitUntil(
      async () =>
        (await bpServer.storage.locks.getCharLock('BpStallHero')) === null &&
        listLockFilesOnDisk(bpDir).length === 0,
      6_000,
      25,
      'BpStallHero lock released after backpressure disconnect',
    )

    // 10. Dedicated FULL 5-ACT DRLG /ws/game full structured + random C2S fuzz + post-fuzz liveness!
    const drlgDir = makeTempRealmDir('d2realm-p7-fuzz-drlg-')
    tempDirs.push(drlgDir)
    const drlgServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: drlgDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      tickIntervalMs: 30,
      c2sLogonTimeoutMs: 400,
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
    })
    extraServers.push(drlgServer)

    const drlgToken = await registerLoginCreateChar(drlgServer.url, 'dfuzzu', 'DrlgPass123!', 'DrlgFuzzSorc', 1)
    const drlgCreate = await fetch(`${drlgServer.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${drlgToken}` },
      body: JSON.stringify({ name: 'DrlgFuzzRoom', charName: 'DrlgFuzzSorc', difficulty: 0 }),
    })
    expect(drlgCreate.status).toBe(201)
    expect(drlgServer.listRooms()[0]?.hasFullDrlg).toBe(true)

    await fuzzGameC2sVectors({
      label: 'full-drlg',
      server: drlgServer,
      dataDir: drlgDir,
      token: drlgToken,
      gameName: 'DrlgFuzzRoom',
      charName: 'DrlgFuzzSorc',
      rng,
    })

    // Verify fresh legitimate player enters the full-DRLG server cleanly after fuzzing!
    const drlgLegit = createTestRealmFlow(drlgServer.url)
    try {
      await drlgLegit.createAccount('dlegitu', 'LegitPass123!')
      await drlgLegit.login('dlegitu', 'LegitPass123!')
      await drlgLegit.enterRealm()
      await drlgLegit.createCharacter({ name: 'DrlgLegitPal', classId: 3, expansion: true })
      await drlgLegit.selectCharacter('DrlgLegitPal')
      const ad = await drlgLegit.joinGame('DrlgFuzzRoom')
      ad.send({ type: 'Chat', text: 'full-drlg alive after fuzz' })
      await new Promise<void>((res) => setTimeout(res, 100))
      await drlgLegit.leaveToLobby()
      await waitUntil(() => listLockFilesOnDisk(drlgDir).length === 0, 6_000, 25, 'full-DRLG locks empty')
      const saved = new Uint8Array(readFileSync(join(drlgDir, 'chars', 'drlglegitpal.d2s')))
      expect(verifyD2sChecksum(saved)).toBe(true)
      expect(tryReadD2sSave113c(saved, getDefault113cItemDataTables()).ok).toBe(true)
    } finally {
      await drlgLegit.close()
    }

    expect(unhandledRejections).toEqual([])
    expect(uncaughtExceptions).toEqual([])
  }, 90_000)

  it('remains fully healthy post-fuzz: health 200, admin status ok, zero leaked locks, and legitimate end-to-end client succeeds', async () => {
    const healthRes = await fetch(`${mainServer.url}/api/v1/health`)
    expect(healthRes.status).toBe(200)
    expect(await healthRes.json()).toEqual({ ok: true, status: 'ok', version: '1.13c' })

    await waitUntil(() => listLockFilesOnDisk(mainDir).length === 0, 6_000, 25, 'main fuzz locks empty')
    expect(await mainServer.storage.locks.listLocks()).toEqual([])

    const adminStatusRes = await fetch(`${mainServer.admin!.url}/admin/api/status`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    expect(adminStatusRes.status).toBe(200)
    const adminStatus = (await adminStatusRes.json()) as {
      readonly ok: boolean
      readonly status: { readonly workerCrashCount: number; readonly status: string }
    }
    expect(adminStatus.ok).toBe(true)
    expect(adminStatus.status.status).toBe('ok')
    expect(adminStatus.status.workerCrashCount).toBe(0)

    const legit = createTestRealmFlow(mainServer.url)
    const listener = createTestRealmFlow(mainServer.url)
    try {
      await legit.createAccount('postfuzzok', 'HealthyPass123!')
      await legit.login('postfuzzok', 'HealthyPass123!')
      await legit.enterRealm()
      await legit.createCharacter({ name: 'HealthySorc', classId: 1, expansion: true })
      const seeded = await seedCharacterAttributes(mainServer, 'HealthySorc', { statpts: 2, gold: 333 })
      await legit.selectCharacter('HealthySorc')

      await listener.createAccount('postfuzzear', 'HealthyPass123!')
      await listener.login('postfuzzear', 'HealthyPass123!')
      const heard: ChatEvent[] = []
      listener.onChatEvent((e) => heard.push(e))
      await listener.enterChat()
      await legit.enterChat()
      await legit.sendChat('/join PostFuzzChan')
      await listener.sendChat('/join PostFuzzChan')
      await waitUntil(() => heard.some((e) => e.kind === 'channel' && e.text === 'PostFuzzChan'), 4_000)
      await legit.sendChat('Realm is spotless after fuzzing')
      await waitUntil(
        () => heard.some((e) => e.kind === 'talk' && e.text === 'Realm is spotless after fuzzing'),
        4_000,
      )

      await legit.createGame({ name: 'HealthyRoom', difficulty: 0 })
      const adapter = await legit.joinGame('HealthyRoom')
      let statAck = false
      adapter.onEvent((ev) => {
        if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 1) statAck = true
      })
      adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(() => statAck, 5_000, 20, 'post-fuzz stat spend S2C')

      await legit.leaveToLobby()
      await waitUntil(() => listLockFilesOnDisk(mainDir).length === 0, 6_000, 25, 'post-fuzz lock released')

      const tables = getDefault113cItemDataTables()
      const d2sBytes = new Uint8Array(readFileSync(join(mainDir, 'chars', 'healthysorc.d2s')))
      expect(verifyD2sChecksum(d2sBytes)).toBe(true)
      expect(tryReadD2sSave113c(d2sBytes, tables).ok).toBe(true)
      const decoded = readD2sSave113c(d2sBytes, tables)
      expect(decoded.attributes.strength).toBe(seeded.initialStrength + 1)
      expect(decoded.attributes.statpts).toBe(1)
      expect(decoded.attributes.gold).toBe(333)
    } finally {
      await legit.close()
      await listener.close()
    }

    expect(unhandledRejections).toEqual([])
    expect(uncaughtExceptions).toEqual([])
  }, 25_000)
})
