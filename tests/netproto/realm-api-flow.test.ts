/**
 * Comprehensive unit tests for `src/netproto/realm-api/*` and `tools/mock-realm-api-server.ts`
 * (SPEC §4: 28-byte binary `/ws/game` framing, `RealmGameWsStream`, `createRealmOnlineFlow`,
 * `/ws/chat` first-frame auth, base64 hydration, ladder, error mapping, single-fire session loss).
 */

import { createConnection } from 'node:net'
import { describe, expect, it } from 'vitest'
import { FakeClock } from '../../src/netproto/core/clock.ts'
import {
  BncsCreateAccountError,
  BncsCreateAccountStatus,
  ClosedError,
  ProtocolError,
  REALM_GAME_FRAME_FLAG_RESUME,
  REALM_GAME_FRAME_HEADER_SIZE,
  REALM_GAME_FRAME_MAGIC,
  REALM_GAME_FRAME_MAX_PAYLOAD,
  REALM_GAME_FRAME_VERSION,
  REALM_GAME_PROTOCOL_VERSION_113C,
  RealmApiError,
  RealmGameFrameType,
  RealmGameWsStream,
  connectRealmGameWsStream,
  createRealmOnlineFlow,
  decodeRealmBase64,
  decodeRealmGameControlPayload,
  decodeRealmGameFrame,
  encodeD2gsCompressedPackets,
  encodeRealmBase64,
  encodeRealmGameAckC2s,
  encodeRealmGameControlS2c,
  encodeRealmGameFrame,
  encodeRealmGameHelloS2c,
  encodeRealmGameResumeHelloC2s,
  encodeRealmPathSegment,
  hydrateRealmCharacterSummary,
  isMonotonicRealmGameSeq,
  nextRealmGameSeq,
  normalizeExplicitRealmApiBaseUrl,
  realmHttpBaseToWsUrl,
  realmSessionIdsEqual,
  resolveRealmApiBaseUrl,
  serializeRealmCharacterSummary,
  uuidBytesToString,
  uuidStringToBytes,
  validateRealmWsPath,
  xsha1Words,
  type CharSummary,
  type ChatEvent,
  type CloseReason,
  type D2OnlineSessionLost,
  type RealmChangePasswordRequest,
  type RealmChangePasswordResponse,
  type RealmCharacterSummaryJson,
  type RealmFetchFn,
  type RealmFetchRequestInit,
  type RealmFetchResponseLike,
  type RealmGameHelloS2c,
  type RealmGameResumeEvent,
  type RealmSessionResumeConfig,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import { startMockRealmApiServer } from '../../tools/mock-realm-api-server.ts'

// ─── Minimal Hermetic Fake WebSocket ─────────────────────────────────────────

class FakeRealmWebSocket implements RealmWebSocketLike {
  binaryType = 'blob'
  readyState = 0
  bufferedAmount = 0
  readonly url: string
  readonly sent: (string | Uint8Array)[] = []
  closeCalls: { readonly code?: number | undefined; readonly reason?: string | undefined }[] = []
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { readonly data: unknown }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
  private readonly onSendHook: ((ws: FakeRealmWebSocket, data: string | Uint8Array) => void) | undefined

  constructor(url: string, onSendHook?: (ws: FakeRealmWebSocket, data: string | Uint8Array) => void) {
    this.url = url
    this.onSendHook = onSendHook
  }

  send(data: string | Uint8Array): void {
    const copy = data instanceof Uint8Array ? data.slice() : data
    this.sent.push(copy)
    this.onSendHook?.(this, copy)
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3
    this.closeCalls.push({ code, reason })
  }

  serverOpen(): void {
    this.readyState = 1
    this.onopen?.({})
  }

  serverSend(data: string | Uint8Array | ArrayBuffer): void {
    this.onmessage?.({ data })
  }

  serverError(): void {
    this.onerror?.({})
  }

  serverClose(code = 1006, reason = ''): void {
    this.readyState = 3
    this.onclose?.({ code, reason })
  }
}

function makeJsonResponse(status: number, body: object): RealmFetchResponseLike {
  const text = JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => body,
  }
}

function buildS2c0x01GameFlags(diff = 0, expansion = true, ladder = false): Uint8Array {
  return new Uint8Array([0x01, diff, 0, 0, 0, 0, expansion ? 1 : 0, ladder ? 1 : 0])
}

function buildS2c0x03LoadAct(act = 0, mapSeed = 0x1234_5678, areaId = 1, objSeed = 0x9abc_def0): Uint8Array {
  const buf = new Uint8Array(12)
  const v = new DataView(buf.buffer)
  buf[0] = 0x03
  buf[1] = act
  v.setUint32(2, mapSeed, true)
  v.setUint16(6, areaId, true)
  v.setUint32(8, objSeed, true)
  return buf
}

// ─── 1. Binary Envelope & Helpers ────────────────────────────────────────────

describe('realm-api binary framing & helpers', () => {
  const SAMPLE_UUID = '550e8400-e29b-41d4-a716-446655440000'
  const OTHER_UUID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'

  it('roundtrips canonical UUID string <-> 16 raw bytes', () => {
    const bytes = uuidStringToBytes(SAMPLE_UUID.toUpperCase())
    expect(bytes.byteLength).toBe(16)
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x55, 0x0e, 0x84, 0x00])
    expect(uuidBytesToString(bytes)).toBe(SAMPLE_UUID)
    expect(realmSessionIdsEqual(bytes, uuidStringToBytes(SAMPLE_UUID))).toBe(true)
    expect(realmSessionIdsEqual(bytes, uuidStringToBytes(OTHER_UUID))).toBe(false)
    expect(() => uuidStringToBytes('not-a-uuid')).toThrow(ProtocolError)
    expect(() => uuidStringToBytes('550e8400e29b41d4a716446655440000')).toThrow(ProtocolError)
    expect(() => uuidBytesToString(new Uint8Array(15))).toThrow(ProtocolError)
  })

  it('encodes & decodes exact 28-byte LE outer envelope for all frame types', () => {
    const sid = uuidStringToBytes(SAMPLE_UUID)
    const payload = new Uint8Array([0xaf, 0x01])
    const raw = encodeRealmGameFrame({
      frameType: RealmGameFrameType.DATA,
      flags: 0x00,
      seq: 0x0102_0304,
      ackSeq: 0x0506_0708,
      sessionId: sid,
      payload,
    })
    expect(raw.byteLength).toBe(REALM_GAME_FRAME_HEADER_SIZE + 2)
    expect(raw[0x00]).toBe(REALM_GAME_FRAME_MAGIC)
    expect(raw[0x01]).toBe(REALM_GAME_FRAME_VERSION)
    expect(raw[0x02]).toBe(RealmGameFrameType.DATA)
    expect(raw[0x03]).toBe(0x00)
    // LE u32 seq & ackSeq
    expect(Array.from(raw.slice(0x04, 0x08))).toEqual([0x04, 0x03, 0x02, 0x01])
    expect(Array.from(raw.slice(0x08, 0x0c))).toEqual([0x08, 0x07, 0x06, 0x05])
    expect(Array.from(raw.slice(0x0c, 0x1c))).toEqual(Array.from(sid))
    expect(Array.from(raw.slice(0x1c))).toEqual([0xaf, 0x01])

    const decoded = decodeRealmGameFrame(raw)
    expect(decoded.frameType).toBe(RealmGameFrameType.DATA)
    expect(decoded.flags).toBe(0)
    expect(decoded.seq).toBe(0x0102_0304)
    expect(decoded.ackSeq).toBe(0x0506_0708)
    expect(uuidBytesToString(decoded.sessionId)).toBe(SAMPLE_UUID)
    expect(Array.from(decoded.payload)).toEqual([0xaf, 0x01])

    // Max boundary payload (65536 bytes) succeeds
    const maxPayload = new Uint8Array(REALM_GAME_FRAME_MAX_PAYLOAD)
    maxPayload[0] = 0x11
    maxPayload[maxPayload.byteLength - 1] = 0x99
    const maxDecoded = decodeRealmGameFrame(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        ackSeq: 0,
        sessionId: sid,
        payload: maxPayload,
      }),
    )
    expect(maxDecoded.payload.byteLength).toBe(REALM_GAME_FRAME_MAX_PAYLOAD)
    expect(maxDecoded.payload[0]).toBe(0x11)
    expect(maxDecoded.payload[maxDecoded.payload.byteLength - 1]).toBe(0x99)

    // Control frames HELLO, ACK, CLOSE, CONTROL
    for (const ft of [
      RealmGameFrameType.HELLO,
      RealmGameFrameType.ACK,
      RealmGameFrameType.CLOSE,
      RealmGameFrameType.CONTROL,
    ]) {
      const f = decodeRealmGameFrame(encodeRealmGameFrame({ frameType: ft, sessionId: sid }))
      expect(f.frameType).toBe(ft)
      expect(f.seq).toBe(0)
      expect(f.payload.byteLength).toBe(0)
    }

    // CONTROL (0x05) payload round-trip for pause/sandbox client freeze sync
    const ctrlFrame = decodeRealmGameFrame(
      encodeRealmGameControlS2c(sid, { paused: true, sandbox: false }),
    )
    expect(ctrlFrame.frameType).toBe(RealmGameFrameType.CONTROL)
    expect(decodeRealmGameControlPayload(ctrlFrame.payload)).toEqual({
      paused: true,
      sandbox: false,
    })
    expect(decodeRealmGameControlPayload(new Uint8Array())).toBeNull()
  })

  it('rejects malformed, truncated, oversized, bad magic/version/frameType frames', () => {
    const sid = uuidStringToBytes(SAMPLE_UUID)
    const valid = encodeRealmGameFrame({
      frameType: RealmGameFrameType.DATA,
      seq: 1,
      ackSeq: 0,
      sessionId: sid,
      payload: new Uint8Array([0x6b]),
    })

    // Truncated (0..27 bytes)
    for (const len of [0, 1, 12, 27]) {
      expect(() => decodeRealmGameFrame(valid.slice(0, len))).toThrow(ProtocolError)
    }

    // Bad magic
    const badMagic = valid.slice()
    badMagic[0] = 0xd3
    expect(() => decodeRealmGameFrame(badMagic)).toThrow(ProtocolError)

    // Bad version
    const badVer = valid.slice()
    badVer[1] = 0x02
    expect(() => decodeRealmGameFrame(badVer)).toThrow(ProtocolError)

    // Unknown frameType
    for (const badType of [0x00, 0x06, 0xff]) {
      const buf = valid.slice()
      buf[2] = badType
      expect(() => decodeRealmGameFrame(buf)).toThrow(ProtocolError)
    }

    // Oversized (> 65536 payload) on encode and decode
    const tooBigPayload = new Uint8Array(REALM_GAME_FRAME_MAX_PAYLOAD + 1)
    expect(() =>
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        sessionId: sid,
        payload: tooBigPayload,
      }),
    ).toThrow(ProtocolError)

    const tooBigWire = new Uint8Array(REALM_GAME_FRAME_HEADER_SIZE + REALM_GAME_FRAME_MAX_PAYLOAD + 1)
    tooBigWire.set(valid.subarray(0, REALM_GAME_FRAME_HEADER_SIZE), 0)
    expect(() => decodeRealmGameFrame(tooBigWire)).toThrow(ProtocolError)

    // Bad sessionId length on encode
    expect(() =>
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        sessionId: new Uint8Array(8),
      }),
    ).toThrow(ProtocolError)
  })

  it('roundtrips base64, CharSummary hydration, URL helpers, and exports xsha1Words', () => {
    const raw = new Uint8Array([0, 1, 2, 127, 128, 254, 255])
    expect(Array.from(decodeRealmBase64(encodeRealmBase64(raw)))).toEqual(Array.from(raw))
    expect(decodeRealmBase64('').byteLength).toBe(0)
    expect(() => decodeRealmBase64('a')).toThrow(RangeError)

    const summary: CharSummary = {
      name: 'FrostNova',
      charClass: 1,
      level: 42,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: false,
      act: 3,
      difficulty: 1,
      progression: 5,
      expiresAt: 1_900_000_000,
      equipmentGraphics: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      rawStatString: new Uint8Array([0x84, 0x80, 0xaa, 0xbb]),
    }
    const json = serializeRealmCharacterSummary(summary)
    expect(typeof json.equipmentGraphics).toBe('string')
    const hydrated = hydrateRealmCharacterSummary(json)
    expect(hydrated.name).toBe('FrostNova')
    expect(hydrated.charClass).toBe(1)
    expect(hydrated.level).toBe(42)
    expect(hydrated.difficulty).toBe(1)
    expect(hydrated.progression).toBe(5)
    expect(Array.from(hydrated.equipmentGraphics)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(Array.from(hydrated.rawStatString)).toEqual([0x84, 0x80, 0xaa, 0xbb])

    expect(resolveRealmApiBaseUrl('www.laiseek.xyz')).toBe('https://www.laiseek.xyz')
    expect(resolveRealmApiBaseUrl('localhost:8787', 'http:')).toBe('http://localhost:8787')
    expect(resolveRealmApiBaseUrl('127.0.0.1:8787', 'http:')).toBe('http://127.0.0.1:8787')
    expect(resolveRealmApiBaseUrl('localhost:8787', 'https:')).toBe('https://localhost:8787')
    expect(resolveRealmApiBaseUrl('http://localhost:8787/?x=1#y')).toBe('http://localhost:8787')
    // I1: empty host, credentials, and non-http(s)/ws(s) schemes fall back cleanly
    expect(resolveRealmApiBaseUrl('http://')).toBe('https://www.laiseek.xyz')
    expect(resolveRealmApiBaseUrl('https://user:pass@evil.test')).toBe('https://www.laiseek.xyz')
    expect(resolveRealmApiBaseUrl('javascript:alert(1)')).toBe('https://www.laiseek.xyz')
    expect(resolveRealmApiBaseUrl('ftp://files.example')).toBe('https://www.laiseek.xyz')
    expect(normalizeExplicitRealmApiBaseUrl('http://127.0.0.1:8787/?a=1')).toBe(
      'http://127.0.0.1:8787',
    )
    expect(normalizeExplicitRealmApiBaseUrl('https://u:p@host')).toBeNull()
    expect(normalizeExplicitRealmApiBaseUrl('http://')).toBeNull()
    expect(normalizeExplicitRealmApiBaseUrl('ws://127.0.0.1:8787')).toBeNull()

    // I2: path segment encoding & wsPath validation & query stripping
    expect(() => encodeRealmPathSegment('')).toThrow(RealmApiError)
    expect(() => encodeRealmPathSegment('.')).toThrow(RealmApiError)
    expect(() => encodeRealmPathSegment('..')).toThrow(RealmApiError)
    expect(() => encodeRealmPathSegment('bad\x00name')).toThrow(RealmApiError)
    expect(encodeRealmPathSegment('a/b?c#d')).toBe('a%2Fb%3Fc%23d')
    expect(validateRealmWsPath('/ws/game')).toBe('/ws/game')
    expect(() => validateRealmWsPath('//evil.test/ws')).toThrow(ProtocolError)
    expect(() => validateRealmWsPath('/ws/../admin')).toThrow(ProtocolError)
    expect(() => validateRealmWsPath('/ws/game?token=leak')).toThrow(ProtocolError)
    expect(() => validateRealmWsPath('https://evil.test/ws')).toThrow(ProtocolError)
    expect(realmHttpBaseToWsUrl('https://realm.example.com/?foo=bar#baz', '/ws/chat')).toBe(
      'wss://realm.example.com/ws/chat',
    )
    expect(realmHttpBaseToWsUrl('http://127.0.0.1:8787', '/ws/game')).toBe(
      'ws://127.0.0.1:8787/ws/game',
    )

    // M5: corrupt base64 wrapped in RealmApiError('PROTOCOL_ERROR')
    expect(() =>
      hydrateRealmCharacterSummary({ ...json, equipmentGraphics: '!!!bad!!!' }),
    ).toThrow(RealmApiError)

    // M1: u32 seq wrap 0xFFFFFFFF -> 1
    expect(nextRealmGameSeq(0xffff_ffff)).toBe(1)
    expect(isMonotonicRealmGameSeq(0xffff_ffff, 1)).toBe(true)
    expect(isMonotonicRealmGameSeq(0xffff_ffff, 0)).toBe(false)
    expect(isMonotonicRealmGameSeq(2, 1)).toBe(false)

    const words = xsha1Words(new Uint8Array([0x70, 0x61, 0x73, 0x73]))
    expect(words).toBeInstanceOf(Uint32Array)
    expect(words.length).toBe(5)
  })
})

// ─── 2. RealmGameWsStream Handshake & Validation ─────────────────────────────

describe('RealmGameWsStream', () => {
  const SID = '123e4567-e89b-12d3-a456-426614174000'
  const WRONG_SID = '123e4567-e89b-12d3-a456-426614174999'

  it('performs binary HELLO handshake, buffers early [0xAF, 0x01], and tracks monotonic seq/ackSeq', async () => {
    const ref: { ws: FakeRealmWebSocket | null } = { ws: null }
    const sidBytes = uuidStringToBytes(SID)

    const Ctor = class extends FakeRealmWebSocket {
      constructor(url: string) {
        super(url, (ws, data) => {
          if (ws.sent.length === 1 && data instanceof Uint8Array) {
            const hello = decodeRealmGameFrame(data)
            expect(hello.frameType).toBe(RealmGameFrameType.HELLO)
            expect(hello.seq).toBe(0)
            expect(realmSessionIdsEqual(hello.sessionId, sidBytes)).toBe(true)
            const body = JSON.parse(new TextDecoder().decode(hello.payload)) as Record<string, unknown>
            expect(body).toEqual({
              sessionToken: 'tok-abc',
              gameSessionId: SID,
              gameId: 7,
              gameToken: 0x0042,
              charName: 'SorcOne',
              version: REALM_GAME_PROTOCOL_VERSION_113C,
            })
            ws.serverSend(encodeRealmGameHelloS2c(sidBytes, { ok: true, gameId: 7 }))
            // Server sends initial [0xAF, 0x01] immediately before caller registers onData
            ws.serverSend(
              encodeRealmGameFrame({
                frameType: RealmGameFrameType.DATA,
                seq: 1,
                ackSeq: 0,
                sessionId: sidBytes,
                payload: new Uint8Array([0xaf, 0x01]),
              }),
            )
          }
        })
        ref.ws = this
        queueMicrotask(() => this.serverOpen())
      }
    } as unknown as RealmWebSocketCtor

    const stream = await connectRealmGameWsStream({
      url: 'ws://127.0.0.1:8787/ws/game',
      sessionToken: 'tok-abc',
      gameSessionId: SID,
      gameId: 7,
      gameToken: 0x0042,
      charName: 'SorcOne',
      WebSocketCtor: Ctor,
    })

    const createdWs = ref.ws!
    expect(stream).toBeInstanceOf(RealmGameWsStream)
    expect(createdWs.binaryType).toBe('arraybuffer')
    expect(stream.lastRxSeq).toBe(1)

    const received: number[][] = []
    stream.onData((chunk) => received.push(Array.from(chunk)))
    expect(received).toEqual([[0xaf, 0x01]])

    // Outgoing write wraps raw 1.13c payload with seq=1, ackSeq=1
    stream.write(new Uint8Array([0x6b]))
    expect(stream.lastTxSeq).toBe(1)
    const tx1 = decodeRealmGameFrame(createdWs.sent[1] as Uint8Array)
    expect(tx1.frameType).toBe(RealmGameFrameType.DATA)
    expect(tx1.seq).toBe(1)
    expect(tx1.ackSeq).toBe(1)
    expect(Array.from(tx1.payload)).toEqual([0x6b])

    // Receive seq=2 + ACK frame
    createdWs.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 2,
        ackSeq: 1,
        sessionId: sidBytes,
        payload: new Uint8Array([0xaa, 0xbb, 0xcc]),
      }).buffer as ArrayBuffer,
    )
    expect(stream.lastRxSeq).toBe(2)
    expect(received[1]).toEqual([0xaa, 0xbb, 0xcc])

    stream.write(new Uint8Array([0x69]))
    const tx2 = decodeRealmGameFrame(createdWs.sent[2] as Uint8Array)
    expect(tx2.seq).toBe(2)
    expect(tx2.ackSeq).toBe(2)

    stream.close()
    const closeFrame = decodeRealmGameFrame(createdWs.sent[3] as Uint8Array)
    expect(closeFrame.frameType).toBe(RealmGameFrameType.CLOSE)
  })

  it('rejects HELLO { ok: false } with RealmApiError', async () => {
    const sidBytes = uuidStringToBytes(SID)
    const Ctor = class extends FakeRealmWebSocket {
      constructor(url: string) {
        super(url, (ws) => {
          if (ws.sent.length === 1) {
            ws.serverSend(
              encodeRealmGameHelloS2c(sidBytes, {
                ok: false,
                code: 'INVALID_GAME_TICKET',
                message: 'Ticket expired',
              }),
            )
          }
        })
        queueMicrotask(() => this.serverOpen())
      }
    } as unknown as RealmWebSocketCtor

    await expect(
      connectRealmGameWsStream({
        url: 'ws://127.0.0.1:8787/ws/game',
        sessionToken: 't',
        gameSessionId: SID,
        gameId: 1,
        gameToken: 1,
        charName: 'Hero',
        WebSocketCtor: Ctor,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof RealmApiError && err.code === 'INVALID_GAME_TICKET',
    )
  })

  it('closes with error on mismatched sessionId or non-monotonic DATA seq', async () => {
    const sidBytes = uuidStringToBytes(SID)
    const wrongSidBytes = uuidStringToBytes(WRONG_SID)

    const openConnected = async (): Promise<{
      stream: RealmGameWsStream
      ws: FakeRealmWebSocket
      closes: CloseReason[]
    }> => {
      const ref: { ws: FakeRealmWebSocket | null } = { ws: null }
      const Ctor = class extends FakeRealmWebSocket {
        constructor(url: string) {
          super(url, (ws) => {
            if (ws.sent.length === 1) {
              ws.serverSend(encodeRealmGameHelloS2c(sidBytes, { ok: true, gameId: 1 }))
            }
          })
          ref.ws = this
          queueMicrotask(() => this.serverOpen())
        }
      } as unknown as RealmWebSocketCtor
      const stream = await RealmGameWsStream.connect({
        url: 'ws://127.0.0.1:8787/ws/game',
        sessionToken: 't',
        gameSessionId: SID,
        gameId: 1,
        gameToken: 1,
        charName: 'Hero',
        WebSocketCtor: Ctor,
      })
      const closes: CloseReason[] = []
      stream.onClose((r) => closes.push(r))
      return { stream, ws: ref.ws!, closes }
    }

    // Mismatched sessionId
    const c1 = await openConnected()
    c1.ws.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        sessionId: wrongSidBytes,
        payload: new Uint8Array([0xaf, 0x01]),
      }),
    )
    expect(c1.closes.length).toBe(1)
    expect(c1.closes[0]!.kind).toBe('error')

    // seq === 0 rejected
    const c2 = await openConnected()
    c2.ws.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 0,
        sessionId: sidBytes,
        payload: new Uint8Array([0xaf, 0x01]),
      }),
    )
    expect(c2.closes[0]!.kind).toBe('error')

    // Duplicate seq (2 -> 2) rejected
    const c3 = await openConnected()
    c3.ws.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 2,
        sessionId: sidBytes,
        payload: new Uint8Array([0xaf, 0x01]),
      }),
    )
    c3.ws.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 2,
        sessionId: sidBytes,
        payload: new Uint8Array([0x02]),
      }),
    )
    expect(c3.closes.length).toBe(1)
    expect(c3.closes[0]!.kind).toBe('error')

    // Regressing seq (3 -> 2) rejected
    const c4 = await openConnected()
    c4.ws.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 3,
        sessionId: sidBytes,
        payload: new Uint8Array([0xaf, 0x01]),
      }),
    )
    c4.ws.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 2,
        sessionId: sidBytes,
        payload: new Uint8Array([0x02]),
      }),
    )
    expect(c4.closes.length).toBe(1)
    expect(c4.closes[0]!.kind).toBe('error')
    expect(c4.ws.closeCalls[0]?.code).toBe(4002)
  })

  it('drains pendingQueue FIFO across re-entrant frames, stops on unsub(), exposes bufferedAmount, and commits txSeq after send', async () => {
    const sidBytes = uuidStringToBytes(SID)
    let shouldThrowSend = false
    const ws = new FakeRealmWebSocket('ws://127.0.0.1:8787/ws/game', () => {
      if (shouldThrowSend) throw new Error('send boom')
    })
    ws.readyState = 1
    ws.bufferedAmount = 128

    const stream = new RealmGameWsStream({
      ws,
      url: ws.url,
      gameId: 1,
      gameSessionId: SID,
      sessionIdBytes: sidBytes,
      maxPendingBytes: 10,
      maxOutboundBufferBytes: 200,
    })
    expect(stream.bufferedAmount).toBe(128)
    expect(ws.binaryType).toBe('arraybuffer')

    // Queue chunks 1 and 2 before listener attaches
    const pushData = (seq: number, bytes: number[]) =>
      ws.serverSend(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq,
          sessionId: sidBytes,
          payload: new Uint8Array(bytes),
        }),
      )
    pushData(1, [1])
    pushData(2, [2])

    // Re-entrant chunk 3 arriving during chunk 1 must stay FIFO (1, 2, 3)
    const fifo: number[] = []
    const unsubA = stream.onData((chunk) => {
      const val = chunk[0]!
      fifo.push(val)
      if (val === 1) {
        pushData(3, [3])
      }
    })
    expect(fifo).toEqual([1, 2, 3])
    unsubA()

    // unsub() during queued drain stops remaining queued deliveries (and stops same-chunk delivery via active flag)
    pushData(4, [4])
    pushData(5, [5])
    pushData(6, [6])
    const primary: number[] = []
    const secondary: number[] = []
    let unsubSecondary: (() => void) | null = null
    const unsubPrimary = stream.onData((chunk) => {
      const val = chunk[0]!
      primary.push(val)
      if (val === 4) {
        // Registered while drainingPending=true -> returns unsubSecondary immediately without nested drain
        unsubSecondary = stream.onData((c) => {
          secondary.push(c[0]!)
          unsubSecondary?.()
        })
      }
    })
    expect(primary).toEqual([4, 5, 6])
    // secondary receives chunk 5, calls unsubSecondary(), and MUST NOT receive queued chunk 6
    expect(secondary).toEqual([5])

    // Unsubscribing a sibling listener during emit suppresses even the current in-flight chunk
    const sibling: number[] = []
    let unsubSibling: (() => void) | null = null
    const unsubKiller = stream.onData(() => {
      unsubSibling?.()
    })
    unsubSibling = stream.onData((c) => sibling.push(c[0]!))
    pushData(7, [7])
    expect(sibling).toEqual([])
    unsubKiller()
    unsubPrimary()

    // Backpressure rejects when bufferedAmount + frame > maxOutboundBufferBytes without advancing txSeq
    expect(() => stream.write(new Uint8Array(60))).toThrow(ProtocolError)
    expect(stream.lastTxSeq).toBe(0)

    // Send throw must NOT commit txSeq and must terminate stream
    ws.bufferedAmount = 0
    shouldThrowSend = true
    expect(() => stream.write(new Uint8Array([0x6b]))).toThrow('send boom')
    expect(stream.lastTxSeq).toBe(0)
    expect(stream.isClosed).toBe(true)

    // Pending queue overflow triggers failProtocol with close code 4002
    const ws2 = new FakeRealmWebSocket('ws://127.0.0.1:8787/ws/game')
    ws2.readyState = 1
    const stream2 = new RealmGameWsStream({
      ws: ws2,
      url: ws2.url,
      gameId: 1,
      gameSessionId: SID,
      sessionIdBytes: sidBytes,
      maxPendingBytes: 4,
    })
    const closes2: CloseReason[] = []
    stream2.onClose((r) => closes2.push(r))
    ws2.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        sessionId: sidBytes,
        payload: new Uint8Array([1, 2, 3, 4, 5]),
      }),
    )
    expect(closes2[0]?.kind).toBe('error')
    expect(ws2.closeCalls[0]?.code).toBe(4002)

    // connectRealmGameWsStream rejects asynchronously on invalid UUID (never throws synchronously)
    const p = connectRealmGameWsStream({
      url: 'ws://127.0.0.1:8787/ws/game',
      sessionToken: 't',
      gameSessionId: 'bad-uuid',
      gameId: 1,
      gameToken: 1,
      charName: 'Hero',
    })
    await expect(p).rejects.toBeInstanceOf(ProtocolError)
  })
})

// ─── 3. Full Hermetic createRealmOnlineFlow Tests ────────────────────────────

describe('createRealmOnlineFlow (hermetic mock fetch + WS)', () => {
  interface RecordedHttpCall {
    readonly method: string
    readonly url: string
    readonly auth?: string | undefined
    readonly body?: Record<string, unknown> | undefined
  }

  function createHermeticBackend() {
    const httpCalls: RecordedHttpCall[] = []
    const wsInstances: FakeRealmWebSocket[] = []
    const gameSessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const gameSidBytes = uuidStringToBytes(gameSessionId)
    const accounts = new Map<string, string>()
    const tokens = new Map<string, string>()
    const chars = new Map<string, RealmCharacterSummaryJson>()
    const games = new Map<string, { gameId: number; name: string; description: string; charName: string }>()
    let logoutCount = 0

    const makeCharJson = (
      name: string,
      charClass: 0 | 1 | 2 | 3 | 4 | 5 | 6,
      expansion: boolean,
      hardcore: boolean,
      ladder: boolean,
    ): RealmCharacterSummaryJson => ({
      name,
      charClass,
      level: 1,
      hardcore,
      dead: false,
      expansion,
      ladder,
      act: 1,
      difficulty: 0,
      progression: 0,
      expiresAt: 1_900_000_000,
      equipmentGraphics: encodeRealmBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])),
      rawStatString: encodeRealmBase64(new Uint8Array([0x84, 0x80, 0x01])),
    })

    const fetchFn: RealmFetchFn = async (url: string, init?: RealmFetchRequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const auth = init?.headers?.Authorization
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
      httpCalls.push({ method, url, auth, body })
      const parsed = new URL(url)
      const path = parsed.pathname

      if (method === 'POST' && path === '/api/v1/auth/register') {
        const username = String(body?.username ?? '')
        const password = String(body?.password ?? '')
        if (username.includes('!')) {
          return makeJsonResponse(400, {
            ok: false,
            code: 'INVALID_ACCOUNT_NAME',
            message: 'Illegal characters',
          })
        }
        if (accounts.has(username.toLowerCase())) {
          return makeJsonResponse(409, {
            ok: false,
            code: 'ACCOUNT_ALREADY_EXISTS',
            message: 'Already exists',
            nameSuggestion: `${username}2`,
          })
        }
        accounts.set(username.toLowerCase(), password)
        return makeJsonResponse(201, { ok: true, account: { id: 'acc-1', username } })
      }

      if (method === 'POST' && path === '/api/v1/auth/login') {
        const username = String(body?.username ?? '')
        const password = String(body?.password ?? '')
        const stored = accounts.get(username.toLowerCase())
        if (!stored) {
          return makeJsonResponse(401, { ok: false, code: 'ACCOUNT_NOT_FOUND', message: 'Not found' })
        }
        if (stored !== password) {
          return makeJsonResponse(401, { ok: false, code: 'INVALID_CREDENTIALS', message: 'Bad pass' })
        }
        const token = 'secret-bearer-token-xyz'
        tokens.set(token, username)
        return makeJsonResponse(200, {
          ok: true,
          sessionToken: token,
          expiresAt: Date.now() + 60_000,
          account: { id: 'acc-1', username },
        })
      }

      if (method === 'GET' && path === '/api/v1/ladder') {
        return makeJsonResponse(200, {
          ok: true,
          total: 1,
          entries: [
            {
              rank: 1,
              name: 'NovaQueen',
              charClass: 1,
              level: 99,
              experience: 3_520_485_254,
              hardcore: false,
              dead: false,
              expansion: true,
            },
          ],
        })
      }

      const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : ''
      if (!tokens.has(bearer)) {
        return makeJsonResponse(401, { ok: false, code: 'UNAUTHENTICATED', message: 'Unauthorized' })
      }

      if (method === 'POST' && path === '/api/v1/auth/logout') {
        logoutCount++
        tokens.delete(bearer)
        return makeJsonResponse(200, { ok: true })
      }
      if (method === 'GET' && path === '/api/v1/realms') {
        return makeJsonResponse(200, {
          ok: true,
          realms: [{ id: 1, title: 'Sanctuary', description: 'Primary 1.13c' }],
        })
      }
      if (method === 'GET' && path === '/api/v1/characters') {
        return makeJsonResponse(200, { ok: true, characters: Array.from(chars.values()) })
      }
      if (method === 'POST' && path === '/api/v1/characters') {
        const ch = makeCharJson(
          String(body?.name),
          Number(body?.classId) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
          body?.expansion !== false,
          Boolean(body?.hardcore),
          Boolean(body?.ladder),
        )
        chars.set(ch.name.toLowerCase(), ch)
        return makeJsonResponse(201, { ok: true, character: ch })
      }
      const charMatch = /^\/api\/v1\/characters\/([^/]+)(?:\/(upgrade|select))?$/.exec(path)
      if (charMatch) {
        const key = decodeURIComponent(charMatch[1]!).toLowerCase()
        const action = charMatch[2]
        const existing = chars.get(key)
        if (!existing) {
          return makeJsonResponse(404, { ok: false, code: 'CHARACTER_NOT_FOUND', message: 'Missing' })
        }
        if (method === 'DELETE' && !action) {
          chars.delete(key)
          return makeJsonResponse(200, { ok: true, deleted: true })
        }
        if (method === 'POST' && action === 'upgrade') {
          const updated: RealmCharacterSummaryJson = { ...existing, expansion: true }
          chars.set(key, updated)
          return makeJsonResponse(200, { ok: true, character: updated })
        }
        if (method === 'POST' && action === 'select') {
          return makeJsonResponse(200, { ok: true, character: existing })
        }
      }
      if (method === 'POST' && path === '/api/v1/games') {
        const name = String(body?.name)
        const rec = {
          gameId: 101,
          name,
          description: String(body?.description ?? ''),
          charName: String(body?.charName ?? ''),
        }
        games.set(name.toLowerCase(), rec)
        return makeJsonResponse(201, { ok: true, gameId: rec.gameId, name: rec.name })
      }
      if (method === 'GET' && path === '/api/v1/games') {
        return makeJsonResponse(200, {
          ok: true,
          games: Array.from(games.values()).map((g) => ({
            index: g.gameId,
            name: g.name,
            description: g.description,
            playerCount: 1,
            status: 0x300004,
          })),
        })
      }
      const gameMatch = /^\/api\/v1\/games\/([^/]+)(?:\/(join))?$/.exec(path)
      if (gameMatch) {
        const g = games.get(decodeURIComponent(gameMatch[1]!).toLowerCase())
        if (!g) return makeJsonResponse(404, { ok: false, code: 'GAME_NOT_FOUND', message: 'No game' })
        if (method === 'GET' && !gameMatch[2]) {
          return makeJsonResponse(200, {
            ok: true,
            game: {
              name: g.name,
              status: 0,
              uptimeSec: 12,
              maxPlayers: 8,
              description: g.description,
              players: [{ name: g.charName, charClass: 1, level: 1 }],
            },
          })
        }
        if (method === 'POST' && gameMatch[2] === 'join') {
          return makeJsonResponse(200, {
            ok: true,
            gameId: g.gameId,
            gameToken: 0x1234_5678,
            gameSessionId,
            wsGamePath: '/ws/game',
            expiresAt: Date.now() + 30_000,
          })
        }
      }

      return makeJsonResponse(404, { ok: false, code: 'NOT_FOUND', message: `${method} ${path}` })
    }

    const WebSocketCtor = class extends FakeRealmWebSocket {
      private serverSeq = 0
      constructor(url: string) {
        super(url, (ws, data) => {
          if (url.endsWith('/ws/chat') && typeof data === 'string') {
            const msg = JSON.parse(data) as Record<string, unknown>
            if (msg.type === 'auth') {
              ws.serverSend(
                JSON.stringify({ type: 'auth_ok', account: 'alice', channel: 'Diablo II' }),
              )
            }
            return
          }
          if (url.endsWith('/ws/game') && data instanceof Uint8Array) {
            const frame = decodeRealmGameFrame(data)
            if (frame.frameType === RealmGameFrameType.HELLO) {
              ws.serverSend(encodeRealmGameHelloS2c(gameSidBytes, { ok: true, gameId: 101 }))
              ws.serverSend(
                encodeRealmGameFrame({
                  frameType: RealmGameFrameType.DATA,
                  seq: ++this.serverSeq,
                  ackSeq: 0,
                  sessionId: gameSidBytes,
                  payload: new Uint8Array([0xaf, 0x01]),
                }),
              )
            } else if (frame.frameType === RealmGameFrameType.DATA) {
              const op = frame.payload[0]
              if (op === 0x68) {
                const blocks = encodeD2gsCompressedPackets([
                  buildS2c0x01GameFlags(0, true, false),
                  new Uint8Array([0x00]),
                  new Uint8Array([0x02]),
                ])
                for (const b of blocks) {
                  ws.serverSend(
                    encodeRealmGameFrame({
                      frameType: RealmGameFrameType.DATA,
                      seq: ++this.serverSeq,
                      ackSeq: frame.seq,
                      sessionId: gameSidBytes,
                      payload: b,
                    }),
                  )
                }
              } else if (op === 0x6b) {
                const blocks = encodeD2gsCompressedPackets([
                  buildS2c0x03LoadAct(0, 0x1122_3344, 1, 0x5566_7788),
                  new Uint8Array([0x04]),
                ])
                for (const b of blocks) {
                  ws.serverSend(
                    encodeRealmGameFrame({
                      frameType: RealmGameFrameType.DATA,
                      seq: ++this.serverSeq,
                      ackSeq: frame.seq,
                      sessionId: gameSidBytes,
                      payload: b,
                    }),
                  )
                }
              } else if (op === 0x69) {
                const blocks = encodeD2gsCompressedPackets([new Uint8Array([0x06])])
                queueMicrotask(() => {
                  for (const b of blocks) {
                    ws.serverSend(
                      encodeRealmGameFrame({
                        frameType: RealmGameFrameType.DATA,
                        seq: ++this.serverSeq,
                        ackSeq: frame.seq,
                        sessionId: gameSidBytes,
                        payload: b,
                      }),
                    )
                  }
                })
              }
            }
          }
        })
        wsInstances.push(this)
        queueMicrotask(() => this.serverOpen())
      }
    } as unknown as RealmWebSocketCtor

    return {
      httpCalls,
      wsInstances,
      tokens,
      getLogoutCount: () => logoutCount,
      fetchFn,
      WebSocketCtor,
    }
  }

  it('runs complete register -> login -> realm -> char CRUD -> chat -> game -> ladder -> logout lifecycle', async () => {
    const backend = createHermeticBackend()
    const flow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test/',
      fetchFn: backend.fetchFn,
      WebSocketCtor: backend.WebSocketCtor,
    })
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))

    // 1. Register creates account ONLY (no orphan token!)
    await flow.createAccount('alice', 'pass123')
    expect(backend.tokens.size).toBe(0)
    expect(flow.account).toBeNull()

    // Duplicate account & invalid account name map to BncsCreateAccountError
    await expect(flow.createAccount('alice', 'pass123')).rejects.toMatchObject({
      name: 'BncsCreateAccountError',
      status: BncsCreateAccountStatus.ALREADY_EXISTS,
      nameSuggestion: 'alice2',
    })
    await expect(flow.createAccount('bad!name', 'pass123')).rejects.toBeInstanceOf(
      BncsCreateAccountError,
    )
    expect(lostEvents.length).toBe(0)

    // 2. Login
    await flow.login('alice', 'pass123')
    expect(flow.state).toBe('authenticated')
    expect(flow.account?.username).toBe('alice')

    // 3. Realms & character CRUD + base64 hydration
    const realms = await flow.listRealms()
    expect(realms).toEqual([{ id: 1, title: 'Sanctuary', description: 'Primary 1.13c' }])

    expect(await flow.enterRealm('Sanctuary')).toEqual([])
    expect(flow.state).toBe('realm_ready')

    await flow.createCharacter({ name: 'ClassicSorc', classId: 1, expansion: false })
    await flow.createCharacter({ name: 'TempBarb', classId: 4, expansion: true })
    await flow.upgradeCharacter('ClassicSorc')
    await flow.deleteCharacter('TempBarb')

    const chars = await flow.listCharacters()
    expect(chars.length).toBe(1)
    expect(chars[0]!.name).toBe('ClassicSorc')
    expect(chars[0]!.expansion).toBe(true)
    expect(chars[0]!.equipmentGraphics).toBeInstanceOf(Uint8Array)
    expect(Array.from(chars[0]!.equipmentGraphics)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])

    // 4. Select character & createGame includes tracked charName and omits 1.13c MCP levelDiff=0xFF sentinel
    await flow.selectCharacter('ClassicSorc')
    await flow.createGame({
      name: 'baal1',
      password: 'pw',
      description: 'runs',
      difficulty: 0,
      levelDiff: 0xff,
    })
    const createCall = backend.httpCalls.find(
      (c) => c.method === 'POST' && c.url.endsWith('/api/v1/games'),
    )
    expect(createCall?.body?.charName).toBe('ClassicSorc')
    expect(createCall?.body?.name).toBe('baal1')
    expect(createCall?.body?.levelDiff).toBeUndefined()
    expect(Object.hasOwn(createCall?.body ?? {}, 'levelDiff')).toBe(false)

    const streamed: string[] = []
    const games = await flow.listGames('baal', { onGame: (g) => streamed.push(g.name) })
    expect(games.length).toBe(1)
    expect(streamed).toEqual(['baal1'])

    // Finite restricted levelDiff (0..99) is forwarded verbatim on POST /api/v1/games.
    await flow.createGame({ name: 'diff10', difficulty: 0, levelDiff: 10 })
    const diffCall = backend.httpCalls.find(
      (c) => c.method === 'POST' && c.url.endsWith('/api/v1/games') && c.body?.name === 'diff10',
    )
    expect(diffCall?.body?.levelDiff).toBe(10)

    const detail = await flow.getGameInfo('baal1')
    expect(detail.name).toBe('baal1')
    expect(detail.players[0]?.name).toBe('ClassicSorc')

    // 5. Chat WebSocket: STRICTLY first-frame auth (NO ?token= in URL!)
    const chatEvents: ChatEvent[] = []
    const chanEvents: ChatEvent[] = []
    flow.onChatEvent((ev) => chatEvents.push(ev))
    flow.onChannelEvent((ev) => chanEvents.push(ev))
    await flow.enterChat()
    const chatWs = backend.wsInstances[0]!
    expect(chatWs.url).toBe('wss://realm.example.test/ws/chat')
    expect(chatWs.url).not.toContain('token')
    expect(JSON.parse(chatWs.sent[0] as string)).toEqual({
      type: 'auth',
      token: 'secret-bearer-token-xyz',
    })

    await flow.joinChannel('Trade')
    await flow.sendChat('hello lobby')
    await flow.sendChannelChat('/w bob hi there')
    expect(JSON.parse(chatWs.sent[1] as string)).toEqual({ type: 'join_channel', channel: 'Trade' })
    expect(JSON.parse(chatWs.sent[2] as string)).toEqual({ type: 'say', text: 'hello lobby' })
    expect(JSON.parse(chatWs.sent[3] as string)).toEqual({
      type: 'command',
      text: '/w bob hi there',
    })

    // 6. Join game over /ws/game binary envelope -> D2gsSession -> D2gsAdapter; /ws/chat stays open!
    const adapter = await flow.joinGame('baal1', 'pw')
    expect(flow.state).toBe('ingame')
    const gameWs = backend.wsInstances[1]!
    expect(gameWs.url).toBe('wss://realm.example.test/ws/game')
    expect(gameWs.url).not.toContain('token')
    expect(chatWs.readyState).toBe(1)

    // Incoming whisper while in-game is delivered & slash command routes via /ws/chat
    const whisper: ChatEvent = {
      eventId: 0x04,
      kind: 'whisper',
      userFlags: 0,
      ping: 10,
      username: 'bob',
      text: 'omw',
    }
    chatWs.serverSend(JSON.stringify({ type: 'chat_event', event: whisper }))
    expect(chatEvents).toEqual([whisper])
    expect(chanEvents).toEqual([whisper])
    await flow.sendChat('/whoami')
    expect(JSON.parse(chatWs.sent[4] as string)).toEqual({ type: 'command', text: '/whoami' })

    // Verify C1: C2S 0x68 puts full u32 gameToken (dwToken) at +1 and u16 gameId (wGameId) at +5
    const sentGameFrames = gameWs.sent.map((b) => decodeRealmGameFrame(b as Uint8Array))
    expect(sentGameFrames[0]!.frameType).toBe(RealmGameFrameType.HELLO)
    expect(sentGameFrames[1]!.frameType).toBe(RealmGameFrameType.DATA)
    const pkt68 = sentGameFrames[1]!.payload
    expect(pkt68[0]).toBe(0x68)
    expect(pkt68.byteLength).toBe(37)
    const dv68 = new DataView(pkt68.buffer, pkt68.byteOffset, pkt68.byteLength)
    expect(dv68.getUint32(1, true)).toBe(0x1234_5678)
    expect(dv68.getUint16(5, true)).toBe(101)
    expect(sentGameFrames.some((f) => f.frameType === RealmGameFrameType.DATA && f.payload[0] === 0x6b)).toBe(true)
    expect(adapter.state).toBeDefined()

    // 7. Leave to lobby keeps /ws/chat open
    await flow.leaveToLobby()
    expect(flow.state).toBe('realm_ready')
    expect(chatWs.readyState).toBe(1)

    // 8. Ladder query
    const ladder = await flow.getLadder({ mode: 'sc_exp', charClass: 1, offset: 10, limit: 25 })
    expect(ladder.total).toBe(1)
    expect(ladder.entries[0]?.name).toBe('NovaQueen')
    const ladderCall = backend.httpCalls.find((c) => c.url.includes('/api/v1/ladder'))
    expect(ladderCall?.url).toBe(
      'https://realm.example.test/api/v1/ladder?mode=sc_exp&charClass=1&offset=10&limit=25',
    )

    // 9. Logout / close sends best-effort logout once and emits ZERO sessionLost
    await flow.close()
    await flow.close()
    expect(flow.state).toBe('closed')
    expect(backend.getLogoutCount()).toBe(1)
    expect(chatWs.readyState).toBe(3)
    expect(lostEvents.length).toBe(0)
  })

  it('emits onSessionLost at most once and closes all remaining sockets on unexpected drop', async () => {
    const backend = createHermeticBackend()
    const flow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn: backend.fetchFn,
      WebSocketCtor: backend.WebSocketCtor,
    })
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))

    await flow.loginOrRegister('bob', 'pw', { register: true })
    await flow.enterRealm()
    await flow.createCharacter({ name: 'BobPala', classId: 3 })
    await flow.selectCharacter('BobPala')
    await flow.enterChat()
    await flow.createGame({ name: 'drop1' })
    await flow.joinGame('drop1')

    const chatWs = backend.wsInstances[0]!
    const gameWs = backend.wsInstances[1]!

    // Unexpected /ws/chat drop while in-game is deferred (does not kill active game)
    chatWs.serverClose(1006, 'chat dropped')
    expect(lostEvents.length).toBe(0)
    expect(flow.state).toBe('ingame')

    // Unexpected /ws/game drop fires onSessionLost exactly once (combining earlier chat loss)
    gameWs.serverClose(1006, 'game dropped')
    gameWs.serverError()
    expect(lostEvents.length).toBe(1)
    expect(lostEvents[0]!.session).toBe('d2gs')
    expect(lostEvents[0]!.message).toContain('earlier:')
    expect(flow.state).toBe('closed')
    expect(flow.sessionLost).toEqual(lostEvents[0])

    // Subsequent call after loss fails without emitting a second onSessionLost
    await expect(flow.listCharacters()).rejects.toThrow()
    expect(lostEvents.length).toBe(1)
  })

  it('aborts in-flight enterChat/enterRealm on close(), delivers deferred pendingLost on leaveToLobby(), drops pre-auth chat, validates paths, and never masks ACCOUNT_BANNED', async () => {
    // 1. ACCOUNT_BANNED & RATE_LIMITED must NOT fall through to register
    let registerCalls = 0
    const bannedFetch: RealmFetchFn = async (url) => {
      const p = new URL(url).pathname
      if (p === '/api/v1/auth/register') {
        registerCalls++
        return makeJsonResponse(201, { ok: true, account: { username: 'banned' } })
      }
      return makeJsonResponse(403, { ok: false, code: 'ACCOUNT_BANNED', message: 'Banned' })
    }
    const bannedFlow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn: bannedFetch,
    })
    await expect(
      bannedFlow.loginOrRegister('banned', 'pw', { register: true }),
    ).rejects.toSatisfy((e: unknown) => e instanceof RealmApiError && e.code === 'ACCOUNT_BANNED')
    expect(registerCalls).toBe(0)

    // 2. close() rejects in-flight enterRealm and enterChat immediately with ClosedError & guards state
    let resolveChars: ((r: RealmFetchResponseLike) => void) | null = null
    let stalledChatWs: FakeRealmWebSocket | null = null
    const stallFetch: RealmFetchFn = async (url) => {
      const p = new URL(url).pathname
      if (p === '/api/v1/auth/login') {
        return makeJsonResponse(200, {
          ok: true,
          sessionToken: 'tok-stall',
          expiresAt: Date.now() + 60_000,
          account: { username: 'u' },
        })
      }
      if (p === '/api/v1/characters') {
        return await new Promise<RealmFetchResponseLike>((resolve) => {
          resolveChars = resolve
        })
      }
      return makeJsonResponse(200, { ok: true })
    }
    const stallWsCtor = class extends FakeRealmWebSocket {
      constructor(url: string) {
        super(url)
        stalledChatWs = this
        queueMicrotask(() => {
          this.serverOpen()
          // Pre-auth chat_event MUST be dropped before auth_ok
          this.serverSend(
            JSON.stringify({
              type: 'chat_event',
              event: { eventId: 5, kind: 'talk', userFlags: 0, ping: 0, username: 'eve', text: 'spoof' },
            }),
          )
        })
      }
    } as unknown as RealmWebSocketCtor

    const stallFlow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test?ignored=1',
      fetchFn: stallFetch,
      WebSocketCtor: stallWsCtor,
    })
    const spoofed: ChatEvent[] = []
    stallFlow.onChatEvent((e) => spoofed.push(e))
    await stallFlow.login('u', 'p')

    // Reject path traversal & validate encoding on :name
    await expect(stallFlow.deleteCharacter('..')).rejects.toBeInstanceOf(RealmApiError)
    await expect(stallFlow.getGameInfo('.')).rejects.toBeInstanceOf(RealmApiError)

    const enterRealmP = stallFlow.enterRealm()
    const enterChatP = stallFlow.enterChat()
    await Promise.resolve()
    await Promise.resolve()
    await stallFlow.close()
    await expect(enterRealmP).rejects.toBeInstanceOf(ClosedError)
    await expect(enterChatP).rejects.toBeInstanceOf(ClosedError)
    // Late HTTP resolve must not revert closed state
    ;(resolveChars as ((r: RealmFetchResponseLike) => void) | null)?.(
      makeJsonResponse(200, { ok: true, characters: [] }),
    )
    await Promise.resolve()
    expect(stallFlow.state).toBe('closed')
    expect(spoofed).toEqual([])
    expect((stalledChatWs as FakeRealmWebSocket | null)?.readyState).toBe(3)

    // 3. Deferred pendingLost on chat drop while in-game: sendChat fails fast, leaveToLobby emits once
    const backend = createHermeticBackend()
    const deferredFlow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn: backend.fetchFn,
      WebSocketCtor: backend.WebSocketCtor,
    })
    const deferredLost: D2OnlineSessionLost[] = []
    deferredFlow.onSessionLost((ev) => deferredLost.push(ev))
    await deferredFlow.loginOrRegister('carol', 'pw', { register: true })
    await deferredFlow.enterRealm()
    await deferredFlow.createCharacter({ name: 'CarolZon', classId: 0 })
    await deferredFlow.selectCharacter('CarolZon')
    await deferredFlow.enterChat()
    await deferredFlow.sendChat('  /whoami')
    const chatWs = backend.wsInstances[0]!
    expect(JSON.parse(chatWs.sent[1] as string)).toEqual({ type: 'command', text: '  /whoami' })
    await deferredFlow.createGame({ name: 'defer1' })
    await deferredFlow.joinGame('defer1')

    chatWs.serverClose(1006, 'chat gone')
    expect(deferredLost.length).toBe(0)
    await expect(deferredFlow.sendChat('after drop')).rejects.toBeInstanceOf(ClosedError)
    await deferredFlow.leaveToLobby()
    expect(deferredLost.length).toBe(1)
    expect(deferredLost[0]!.session).toBe('bncs')
    expect(deferredFlow.state).toBe('closed')

    // 4. Reject invalid wsGamePath from server join ticket
    const badPathFlow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn: async (url, init) => {
        const res = await backend.fetchFn(url, init)
        if (url.endsWith('/join')) {
          return makeJsonResponse(200, {
            ok: true,
            gameId: 101,
            gameToken: 0x1234_5678,
            gameSessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            wsGamePath: '//evil.test/ws',
            expiresAt: Date.now() + 30_000,
          })
        }
        return res
      },
      WebSocketCtor: backend.WebSocketCtor,
    })
    await badPathFlow.login('carol', 'pw')
    await badPathFlow.selectCharacter('CarolZon')
    await expect(badPathFlow.joinGame('defer1')).rejects.toBeInstanceOf(ProtocolError)
    await badPathFlow.close()
  })

  it('changePassword: keepCurrentSession true/default, 401 INVALID_CREDENTIALS non-loss, 401 UNAUTHENTICATED/SESSION_EXPIRED loss, 429 retryAfterMs', async () => {
    const backend = createHermeticBackend()
    let mode:
      | 'ok_keep'
      | 'ok_upgraded'
      | 'wrong_pw'
      | 'unauth'
      | 'expired'
      | 'rate_limited' = 'ok_keep'
    const cpCalls: Array<{
      readonly method: string
      readonly auth?: string | undefined
      readonly body: RealmChangePasswordRequest
    }> = []

    const fetchFn: RealmFetchFn = async (url, init) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/api/v1/auth/change-password') {
        const body = JSON.parse(init?.body ?? '{}') as RealmChangePasswordRequest
        cpCalls.push({
          method: (init?.method ?? 'GET').toUpperCase(),
          auth: init?.headers?.Authorization,
          body,
        })
        if (mode === 'wrong_pw') {
          return makeJsonResponse(401, {
            ok: false,
            code: 'INVALID_CREDENTIALS',
            message: 'Invalid current password',
          })
        }
        if (mode === 'unauth') {
          return makeJsonResponse(401, {
            ok: false,
            code: 'UNAUTHENTICATED',
            message: 'Session has been revoked',
          })
        }
        if (mode === 'expired') {
          return makeJsonResponse(401, {
            ok: false,
            code: 'SESSION_EXPIRED',
            message: 'Session has expired',
          })
        }
        if (mode === 'rate_limited') {
          return makeJsonResponse(429, {
            ok: false,
            code: 'RATE_LIMITED',
            message: 'Too many requests, please try again later',
            retryAfterMs: 12_500,
          })
        }
        return makeJsonResponse(200, {
          ok: true,
          account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
          revokedSessions: 2,
          closedChatSockets: 1,
          currentSessionRevoked: false,
          ...(mode === 'ok_upgraded' ? { upgradedFromLegacyHash: true } : {}),
        })
      }
      return backend.fetchFn(url, init)
    }

    // 0. Unauthenticated call rejects with ProtocolError without hitting HTTP
    const unauthFlow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn,
      WebSocketCtor: backend.WebSocketCtor,
    })
    await expect(unauthFlow.changePassword('old1', 'new1')).rejects.toBeInstanceOf(ProtocolError)
    expect(cpCalls).toHaveLength(0)

    // 1. Authenticated flow with active /ws/chat
    const flow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn,
      WebSocketCtor: backend.WebSocketCtor,
    })
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))

    await flow.loginOrRegister('alice', 'pass123', { register: true })
    await flow.enterRealm()
    await flow.enterChat()
    const chatWs = backend.wsInstances[0]!
    expect(chatWs.readyState).toBe(1)

    // 2. Default (omitted keepCurrentSession) -> 200 OK keeps state, account, token, and /ws/chat
    mode = 'ok_keep'
    const resKeep: RealmChangePasswordResponse = await flow.changePassword('pass123', 'NewPass2')
    expect(cpCalls[0]).toEqual({
      method: 'POST',
      auth: 'Bearer secret-bearer-token-xyz',
      body: { currentPassword: 'pass123', newPassword: 'NewPass2' },
    })
    expect(Object.hasOwn(cpCalls[0]!.body, 'keepCurrentSession')).toBe(false)
    expect(resKeep).toMatchObject({
      account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
      revokedSessions: 2,
      closedChatSockets: 1,
      currentSessionRevoked: false,
    })
    expect(resKeep.upgradedFromLegacyHash).toBeUndefined()
    expect(flow.state).toBe('realm_ready')
    expect(flow.account?.username).toBe('alice')
    expect(flow.sessionLost).toBeNull()
    expect(lostEvents).toHaveLength(0)
    expect(chatWs.readyState).toBe(1)
    // Subsequent authenticated API calls still work with existing bearer token
    await expect(flow.listCharacters()).resolves.toEqual([])

    // 3. Explicit keepCurrentSession: true with legacy upgrade flag
    mode = 'ok_upgraded'
    const resUpgraded = await flow.changePassword('NewPass2', 'NewPass3', {
      keepCurrentSession: true,
    })
    expect(cpCalls[1]!.body).toEqual({
      currentPassword: 'NewPass2',
      newPassword: 'NewPass3',
      keepCurrentSession: true,
    })
    expect(resUpgraded.upgradedFromLegacyHash).toBe(true)
    expect(flow.state).toBe('realm_ready')
    expect(lostEvents).toHaveLength(0)

    // 4. 401 INVALID_CREDENTIALS (wrong currentPassword) MUST NOT trigger session loss or close /ws/chat!
    mode = 'wrong_pw'
    await expect(flow.changePassword('WrongPass', 'NewPass4')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RealmApiError &&
        err.code === 'INVALID_CREDENTIALS' &&
        err.status === 401,
    )
    expect(flow.state).toBe('realm_ready')
    expect(flow.sessionLost).toBeNull()
    expect(lostEvents).toHaveLength(0)
    expect(chatWs.readyState).toBe(1)
    await expect(flow.listCharacters()).resolves.toEqual([])

    // 5. 429 RATE_LIMITED propagates retryAfterMs without tearing down session
    mode = 'rate_limited'
    await expect(flow.changePassword('NewPass3', 'NewPass4')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RealmApiError &&
        err.code === 'RATE_LIMITED' &&
        err.status === 429 &&
        err.retryAfterMs === 12_500,
    )
    expect(flow.state).toBe('realm_ready')
    expect(flow.sessionLost).toBeNull()
    expect(lostEvents).toHaveLength(0)
    expect(chatWs.readyState).toBe(1)

    // 6. 401 UNAUTHENTICATED triggers onSessionLost exactly once and transitions to closed
    mode = 'unauth'
    await expect(flow.changePassword('NewPass3', 'NewPass4')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RealmApiError && err.code === 'UNAUTHENTICATED' && err.status === 401,
    )
    expect(lostEvents).toHaveLength(1)
    expect(flow.sessionLost).toEqual(lostEvents[0])
    expect(flow.state).toBe('closed')
    expect(chatWs.readyState).toBe(3)

    // 7. 401 SESSION_EXPIRED on a fresh flow ALSO triggers onSessionLost
    const expFlow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      fetchFn,
      WebSocketCtor: backend.WebSocketCtor,
    })
    const expLost: D2OnlineSessionLost[] = []
    expFlow.onSessionLost((ev) => expLost.push(ev))
    await expFlow.login('alice', 'pass123')
    await expFlow.enterRealm()
    mode = 'expired'
    await expect(expFlow.changePassword('NewPass3', 'NewPass4')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RealmApiError && err.code === 'SESSION_EXPIRED' && err.status === 401,
    )
    expect(expLost).toHaveLength(1)
    expect(expFlow.state).toBe('closed')
  })

  it('changePassword(keepCurrentSession: false): handles early /ws/chat 4001 close before HTTP 200 OK cleanly with 0 sessionLost & 0 logout calls, and replays genuine chat drops on non-revoking/failed calls', async () => {
    // Part A: keepCurrentSession: false with active /ws/chat receiving serverClose(4001) BEFORE HTTP 200 OK resolves!
    {
      const backend = createHermeticBackend()
      let resolveChangeHttp!: (res: RealmFetchResponseLike) => void
      let notifyHttpEntered!: () => void
      const httpEntered = new Promise<void>((res) => {
        notifyHttpEntered = res
      })

      const fetchFn: RealmFetchFn = async (url, init) => {
        if (new URL(url).pathname === '/api/v1/auth/change-password') {
          notifyHttpEntered()
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveChangeHttp = res
          })
        }
        return backend.fetchFn(url, init)
      }

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        fetchFn,
        WebSocketCtor: backend.WebSocketCtor,
      })
      const lostEvents: D2OnlineSessionLost[] = []
      flow.onSessionLost((ev) => lostEvents.push(ev))

      await flow.loginOrRegister('alice', 'pass123', { register: true })
      await flow.enterRealm()
      await flow.enterChat()
      const chatWs = backend.wsInstances[0]!
      expect(chatWs.readyState).toBe(1)

      const changePromise = flow.changePassword('pass123', 'RevokeAllPw2', {
        keepCurrentSession: false,
      })
      await httpEntered

      // Server pushes /ws/chat error + close(4001) BEFORE HTTP 200 OK arrives!
      chatWs.serverSend(
        JSON.stringify({ type: 'error', code: 'UNAUTHENTICATED', message: 'Password changed' }),
      )
      chatWs.serverClose(4001, 'Password changed')
      chatWs.serverError()
      // Must NOT have fired onSessionLost or aborted the in-flight HTTP request
      expect(lostEvents).toHaveLength(0)

      resolveChangeHttp(
        makeJsonResponse(200, {
          ok: true,
          account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
          revokedSessions: 1,
          closedChatSockets: 1,
          currentSessionRevoked: true,
        }),
      )

      const res = await changePromise
      expect(res.currentSessionRevoked).toBe(true)
      expect(res.revokedSessions).toBe(1)
      expect(res.closedChatSockets).toBe(1)
      expect(flow.state).toBe('closed')
      expect(flow.account).toBeNull()
      expect(flow.sessionLost).toBeNull()
      expect(lostEvents).toHaveLength(0)
      expect(chatWs.readyState).toBe(3)
      // Must NOT issue a redundant /api/v1/auth/logout call after server already revoked all sessions
      expect(backend.getLogoutCount()).toBe(0)
    }

    // Part B: Genuine /ws/chat drop during a FAILED (401 INVALID_CREDENTIALS) or keepCurrentSession: true call
    //         MUST be replayed to onSessionLost once changePassword settles (never swallowed!).
    for (const outcome of ['wrong_pw', 'keep_true'] as const) {
      const backend = createHermeticBackend()
      let resolveChangeHttp!: (res: RealmFetchResponseLike) => void
      let notifyHttpEntered!: () => void
      const httpEntered = new Promise<void>((res) => {
        notifyHttpEntered = res
      })

      const fetchFn: RealmFetchFn = async (url, init) => {
        if (new URL(url).pathname === '/api/v1/auth/change-password') {
          notifyHttpEntered()
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveChangeHttp = res
          })
        }
        return backend.fetchFn(url, init)
      }

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        fetchFn,
        WebSocketCtor: backend.WebSocketCtor,
      })
      const lostEvents: D2OnlineSessionLost[] = []
      flow.onSessionLost((ev) => lostEvents.push(ev))

      await flow.loginOrRegister('alice', 'pass123', { register: true })
      await flow.enterRealm()
      await flow.enterChat()
      const chatWs = backend.wsInstances[0]!

      const cpPromise = flow.changePassword('pass123', 'NewPass5', { keepCurrentSession: true })
      await httpEntered

      // Genuine mid-request chat socket drop
      chatWs.serverClose(1006, 'network reset')
      expect(lostEvents).toHaveLength(0)

      if (outcome === 'wrong_pw') {
        resolveChangeHttp(
          makeJsonResponse(401, {
            ok: false,
            code: 'INVALID_CREDENTIALS',
            message: 'Invalid current password',
          }),
        )
        await expect(cpPromise).rejects.toSatisfy(
          (err: unknown) => err instanceof RealmApiError && err.code === 'INVALID_CREDENTIALS',
        )
      } else {
        resolveChangeHttp(
          makeJsonResponse(200, {
            ok: true,
            account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
            revokedSessions: 0,
            closedChatSockets: 0,
            currentSessionRevoked: false,
          }),
        )
        const okRes = await cpPromise
        expect(okRes.currentSessionRevoked).toBe(false)
      }

      // Deferred genuine drop MUST have been replayed once changePassword settled!
      expect(lostEvents).toHaveLength(1)
      expect(lostEvents[0]!.session).toBe('bncs')
      expect(flow.state).toBe('closed')
      expect(flow.sessionLost).toEqual(lostEvents[0])
    }
  })

  it('changePassword (keepCurrentSession: false): concurrent 401 UNAUTHENTICATED or pre-auth chat rejection before 200 OK must not abort winning call or fire spurious sessionLost', async () => {
    // Case 1: Double-click concurrent flow.changePassword(keepCurrentSession: false) where Call 2's
    //         401 UNAUTHENTICATED arrives BEFORE Call 1's winning 200 OK.
    {
      const backend = createHermeticBackend()
      const cpResolvers: Array<(res: RealmFetchResponseLike) => void> = []
      const fetchFn: RealmFetchFn = async (url, init) => {
        if (new URL(url).pathname === '/api/v1/auth/change-password') {
          return await new Promise<RealmFetchResponseLike>((res) => {
            cpResolvers.push(res)
          })
        }
        return backend.fetchFn(url, init)
      }

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        fetchFn,
        WebSocketCtor: backend.WebSocketCtor,
      })
      const lostEvents: D2OnlineSessionLost[] = []
      flow.onSessionLost((ev) => lostEvents.push(ev))

      await flow.loginOrRegister('alice', 'pass123', { register: true })
      await flow.enterRealm()
      await flow.enterChat()
      const chatWs = backend.wsInstances[0]!

      const p1 = flow.changePassword('pass123', 'RevokeAllA1!', { keepCurrentSession: false })
      const p2 = flow.changePassword('pass123', 'RevokeAllB2!', { keepCurrentSession: false })
      await Promise.resolve()
      await Promise.resolve()
      expect(cpResolvers).toHaveLength(2)

      // Server processes p1 (closes chat 4001), then p2 returns 401 UNAUTHENTICATED BEFORE p1's 200 OK arrives
      chatWs.serverClose(4001, 'Password changed')
      cpResolvers[1]!(
        makeJsonResponse(401, {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Invalid session token',
        }),
      )
      await Promise.resolve()
      await Promise.resolve()
      cpResolvers[0]!(
        makeJsonResponse(200, {
          ok: true,
          account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
          revokedSessions: 1,
          closedChatSockets: 1,
          currentSessionRevoked: true,
        }),
      )

      const [r1, r2] = await Promise.allSettled([p1, p2])
      expect(r1.status).toBe('fulfilled')
      if (r1.status === 'fulfilled') {
        expect(r1.value.currentSessionRevoked).toBe(true)
      }
      expect(r2.status).toBe('rejected')
      expect(flow.state).toBe('closed')
      expect(flow.account).toBeNull()
      expect(flow.sessionLost).toBeNull()
      expect(lostEvents).toHaveLength(0)
    }

    // Case 2: Concurrent lobby request (listGames) returns 401 UNAUTHENTICATED after server revokes
    //         session, arriving BEFORE changePassword(keepCurrentSession: false) receives 200 OK.
    {
      const backend = createHermeticBackend()
      let resolveCp!: (res: RealmFetchResponseLike) => void
      let resolveGames!: (res: RealmFetchResponseLike) => void
      const fetchFn: RealmFetchFn = async (url, init) => {
        const pathname = new URL(url).pathname
        if (pathname === '/api/v1/auth/change-password') {
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveCp = res
          })
        }
        if (pathname === '/api/v1/games') {
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveGames = res
          })
        }
        return backend.fetchFn(url, init)
      }

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        fetchFn,
        WebSocketCtor: backend.WebSocketCtor,
      })
      const lostEvents: D2OnlineSessionLost[] = []
      flow.onSessionLost((ev) => lostEvents.push(ev))

      await flow.loginOrRegister('alice', 'pass123', { register: true })
      await flow.enterRealm()

      const cpPromise = flow.changePassword('pass123', 'RevokeAllC3!', {
        keepCurrentSession: false,
      })
      const gamesPromise = flow.listGames()
      await Promise.resolve()
      await Promise.resolve()

      resolveGames(
        makeJsonResponse(401, {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Session has been revoked',
        }),
      )
      await Promise.resolve()
      await Promise.resolve()
      resolveCp(
        makeJsonResponse(200, {
          ok: true,
          account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
          revokedSessions: 1,
          closedChatSockets: 0,
          currentSessionRevoked: true,
        }),
      )

      const [cpRes, gamesRes] = await Promise.allSettled([cpPromise, gamesPromise])
      expect(cpRes.status).toBe('fulfilled')
      if (cpRes.status === 'fulfilled') {
        expect(cpRes.value.currentSessionRevoked).toBe(true)
      }
      expect(gamesRes.status).toBe('rejected')
      expect(flow.state).toBe('closed')
      expect(flow.sessionLost).toBeNull()
      expect(lostEvents).toHaveLength(0)
    }

    // Case 3: Pre-auth flow.enterChat() receives UNAUTHENTICATED + 4001 close before
    //         changePassword(keepCurrentSession: false) receives 200 OK.
    {
      const backend = createHermeticBackend()
      let resolveCp!: (res: RealmFetchResponseLike) => void
      let preAuthChatWs: FakeRealmWebSocket | null = null
      const fetchFn: RealmFetchFn = async (url, init) => {
        if (new URL(url).pathname === '/api/v1/auth/change-password') {
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveCp = res
          })
        }
        return backend.fetchFn(url, init)
      }
      const PreAuthWsCtor: RealmWebSocketCtor = class extends FakeRealmWebSocket {
        constructor(url: string) {
          super(url)
          preAuthChatWs = this
          queueMicrotask(() => this.serverOpen())
        }
      } as unknown as RealmWebSocketCtor

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        fetchFn,
        WebSocketCtor: PreAuthWsCtor,
      })
      const lostEvents: D2OnlineSessionLost[] = []
      flow.onSessionLost((ev) => lostEvents.push(ev))

      await flow.loginOrRegister('alice', 'pass123', { register: true })
      const chatPromise = flow.enterChat()
      const cpPromise = flow.changePassword('pass123', 'RevokeAllD4!', {
        keepCurrentSession: false,
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(preAuthChatWs).not.toBeNull()

      preAuthChatWs!.serverSend(
        JSON.stringify({
          type: 'error',
          code: 'UNAUTHENTICATED',
          message: 'Invalid or expired session token',
        }),
      )
      preAuthChatWs!.serverClose(4001, 'UNAUTHENTICATED')
      await Promise.resolve()
      await Promise.resolve()
      resolveCp(
        makeJsonResponse(200, {
          ok: true,
          account: { username: 'alice', createdAt: 1000, lastLoginAt: 2000, banned: false },
          revokedSessions: 1,
          closedChatSockets: 0,
          currentSessionRevoked: true,
        }),
      )

      const [cpRes, chatRes] = await Promise.allSettled([cpPromise, chatPromise])
      expect(cpRes.status).toBe('fulfilled')
      expect(chatRes.status).toBe('rejected')
      expect(flow.state).toBe('closed')
      expect(flow.sessionLost).toBeNull()
      expect(lostEvents).toHaveLength(0)
    }

    // Case 4: Genuine concurrent 401 UNAUTHENTICATED during a FAILED or keepCurrentSession: true
    //         changePassword MUST still replay onSessionLost once changePassword settles.
    {
      const backend = createHermeticBackend()
      let resolveCp!: (res: RealmFetchResponseLike) => void
      let resolveGames!: (res: RealmFetchResponseLike) => void
      const fetchFn: RealmFetchFn = async (url, init) => {
        const pathname = new URL(url).pathname
        if (pathname === '/api/v1/auth/change-password') {
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveCp = res
          })
        }
        if (pathname === '/api/v1/games') {
          return await new Promise<RealmFetchResponseLike>((res) => {
            resolveGames = res
          })
        }
        return backend.fetchFn(url, init)
      }

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        fetchFn,
        WebSocketCtor: backend.WebSocketCtor,
      })
      const lostEvents: D2OnlineSessionLost[] = []
      flow.onSessionLost((ev) => lostEvents.push(ev))

      await flow.loginOrRegister('alice', 'pass123', { register: true })
      await flow.enterRealm()

      const cpPromise = flow.changePassword('wrongpw', 'KeepTryE5!', { keepCurrentSession: true })
      const gamesPromise = flow.listGames()
      await Promise.resolve()
      await Promise.resolve()

      resolveGames(
        makeJsonResponse(401, {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Session has been revoked',
        }),
      )
      await Promise.resolve()
      resolveCp(
        makeJsonResponse(401, {
          ok: false,
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid current password',
        }),
      )

      await expect(gamesPromise).rejects.toSatisfy(
        (err: unknown) => err instanceof RealmApiError && err.code === 'UNAUTHENTICATED',
      )
      await expect(cpPromise).rejects.toSatisfy(
        (err: unknown) => err instanceof RealmApiError && err.code === 'INVALID_CREDENTIALS',
      )
      expect(lostEvents).toHaveLength(1)
      expect(flow.state).toBe('closed')
      expect(flow.sessionLost).toEqual(lostEvents[0])
    }
  })
})

// ─── 4. Standalone Mock Realm API Server Loopback Smoke Test ─────────────────

describe('mock-realm-api-server loopback integration', () => {
  it('serves CORS, /api/v1/*, /ws/chat first-frame auth, and /ws/game binary D2gsKernelBridge113c', async () => {
    const server = await startMockRealmApiServer({
      host: '127.0.0.1',
      port: 0,
      loadDrlgBundle: false,
    })
    try {
      // CORS preflight allowlist
      const preflight = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:8080' },
      })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:8080')
      expect(preflight.headers.get('vary')).toBe('Origin')

      // Disallowed origin gets no ACAO header, but Vary: Origin is still emitted
      const badCors = await fetch(`${server.baseUrl}/api/v1/health`, {
        headers: { Origin: 'https://evil.example' },
      })
      expect(badCors.status).toBe(200)
      expect(badCors.headers.get('access-control-allow-origin')).toBeNull()
      expect(badCors.headers.get('vary')).toBe('Origin')

      // Full flow via createRealmOnlineFlow using Node 24 native fetch + WebSocket
      const flow = createRealmOnlineFlow({ baseUrl: server.baseUrl })
      await flow.createAccount('loopuser', 'looppass')
      expect(server.activeSessionCount()).toBe(0) // no orphan session token

      await flow.login('loopuser', 'looppass')
      expect(server.activeSessionCount()).toBe(1)

      const realms = await flow.listRealms()
      expect(realms[0]?.title).toBe('Sanctuary')
      await flow.enterRealm()
      await flow.createCharacter({ name: 'LoopSorc', classId: 1, expansion: false })
      await flow.upgradeCharacter('LoopSorc')
      const upgraded = (await flow.listCharacters())[0]!
      expect((upgraded.rawStatString[26]! & 0x20) !== 0).toBe(true)
      await expect(flow.upgradeCharacter('LoopSorc')).rejects.toSatisfy(
        (e: unknown) => e instanceof RealmApiError && e.code === 'CHARACTER_ALREADY_EXPANSION',
      )
      await flow.selectCharacter('LoopSorc')

      // Chat WS first-frame auth + /whoami
      const chatReceived: ChatEvent[] = []
      const whoamiPromise = new Promise<ChatEvent>((resolve) => {
        flow.onChatEvent((ev) => {
          chatReceived.push(ev)
          if (ev.kind === 'info' && ev.text.includes('loopuser')) resolve(ev)
        })
      })
      await flow.enterChat()
      await flow.sendChat('/whoami')
      const whoamiEv = await whoamiPromise
      expect(whoamiEv.text).toContain('loopuser')

      // Game WS full binary HELLO + real 1.13c D2gsKernelBridge113c town entry
      await flow.createGame({ name: 'loopgame', difficulty: 0 })
      const adapter = await flow.joinGame('loopgame')
      expect(flow.state).toBe('ingame')
      expect(adapter.state).toBeDefined()

      const ladder = await flow.getLadder({ mode: 'sc_exp' })
      expect(ladder.total).toBe(1)
      expect(ladder.entries[0]?.name).toBe('LoopSorc')

      await flow.leaveToLobby()
      await flow.close()
      expect(server.activeSessionCount()).toBe(0)

      // Unauthenticated /ws/chat first message gets rejected with 4001
      const unauthCode = await new Promise<number>((resolve) => {
        const ws = new WebSocket(`${server.wsChatUrl}?token=ignored`)
        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'say', text: 'sneaky' }))
        })
        ws.addEventListener('close', (ev) => resolve(ev.code))
      })
      expect(unauthCode).toBe(4001)

      // I9: 413 PAYLOAD_TOO_LARGE on oversized HTTP body
      const oversized = await fetch(`${server.baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'big', password: 'x'.repeat(70 * 1024) }),
      })
      expect(oversized.status).toBe(413)
      const oversizedJson = (await oversized.json()) as { ok: boolean; code: string }
      expect(oversizedJson.ok).toBe(false)
      expect(oversizedJson.code).toBe('PAYLOAD_TOO_LARGE')

      // I9: binary HELLO with JSON null returns { ok: false, code: 'BAD_REQUEST' } cleanly
      const nullHelloSid = uuidStringToBytes('11111111-2222-4333-8444-555555555555')
      const nullHelloReply = await new Promise<{ ok: boolean; code: string }>((resolve, reject) => {
        const ws = new WebSocket(server.wsGameUrl)
        ws.binaryType = 'arraybuffer'
        ws.addEventListener('open', () => {
          ws.send(
            encodeRealmGameFrame({
              frameType: RealmGameFrameType.HELLO,
              sessionId: nullHelloSid,
              payload: new TextEncoder().encode('null'),
            }),
          )
        })
        ws.addEventListener('message', (ev) => {
          const f = decodeRealmGameFrame(new Uint8Array(ev.data as ArrayBuffer))
          resolve(JSON.parse(new TextDecoder().decode(f.payload)) as { ok: boolean; code: string })
        })
        ws.addEventListener('error', () => reject(new Error('ws error')))
      })
      expect(nullHelloReply.ok).toBe(false)
      expect(nullHelloReply.code).toBe('BAD_REQUEST')

      // I8: pipelined WS upgrade + masked auth frame + masked ping + non-zero RSV rejection
      const loginRes = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'loopuser', password: 'looppass' }),
      })
      const loginJson = (await loginRes.json()) as { sessionToken: string }
      const buildMaskedFrame = (b0: number, payload: Buffer): Buffer => {
        const mask = Buffer.from([0x12, 0x34, 0x56, 0x78])
        const hdr =
          payload.length < 126
            ? Buffer.from([b0, 0x80 | payload.length])
            : Buffer.from([b0, 0x80 | 126, (payload.length >> 8) & 0xff, payload.length & 0xff])
        const masked = Buffer.alloc(payload.length)
        for (let i = 0; i < payload.length; i++) masked[i] = payload[i]! ^ mask[i & 3]!
        return Buffer.concat([hdr, mask, masked])
      }
      const rawWsResult = await new Promise<{ gotAuthOk: boolean; gotPong: boolean; closeCode: number }>(
        (resolve, reject) => {
          const sock = createConnection({ host: server.host, port: server.port }, () => {
            const reqHead = Buffer.from(
              [
                'GET /ws/chat HTTP/1.1',
                `Host: ${server.host}:${server.port}`,
                'Upgrade: websocket',
                'Connection: Upgrade',
                'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
                'Sec-WebSocket-Version: 13',
                '',
                '',
              ].join('\r\n'),
            )
            // Pipeline auth frame + ping + invalid RSV1 frame in the same write (tests initialHead!)
            const authFrame = buildMaskedFrame(
              0x81,
              Buffer.from(JSON.stringify({ type: 'auth', token: loginJson.sessionToken })),
            )
            const pingFrame = buildMaskedFrame(0x89, Buffer.from('hi'))
            const badRsvFrame = buildMaskedFrame(0xc1, Buffer.from('bad'))
            sock.write(Buffer.concat([reqHead, authFrame, pingFrame, badRsvFrame]))
          })
          const chunks: Buffer[] = []
          sock.on('data', (c: Buffer) => chunks.push(c))
          sock.on('error', reject)
          sock.on('end', () => {
            const all = Buffer.concat(chunks)
            const hdrEnd = all.indexOf('\r\n\r\n')
            let buf = all.subarray(hdrEnd + 4)
            let gotAuthOk = false
            let gotPong = false
            let closeCode = 0
            while (buf.length >= 2) {
              const op = buf[0]! & 0x0f
              let len = buf[1]! & 0x7f
              let off = 2
              if (len === 126) {
                len = buf.readUInt16BE(off)
                off += 2
              }
              const pl = buf.subarray(off, off + len)
              buf = buf.subarray(off + len)
              if (op === 0x01 && pl.toString('utf8').includes('"auth_ok"')) gotAuthOk = true
              if (op === 0x0a && pl.toString('utf8') === 'hi') gotPong = true
              if (op === 0x08 && pl.length >= 2) closeCode = pl.readUInt16BE(0)
            }
            resolve({ gotAuthOk, gotPong, closeCode })
          })
        },
      )
      expect(rawWsResult.gotAuthOk).toBe(true)
      expect(rawWsResult.gotPong).toBe(true)
      expect(rawWsResult.closeCode).toBe(1002)
    } finally {
      await server.close()
    }
  }, 15_000)
})

// ─── 5. Issue #2200: Client Session Resume & 0x03 ACK Watermark ──────────────

describe('Issue #2200: Client Session Resume & 0x03 ACK Watermark', () => {
  const RESUME_SID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
  const RESUME_SID_BYTES = uuidStringToBytes(RESUME_SID)

  function createResumeMockFlowEnv(opts: {
    readonly clock: FakeClock
    readonly initialResumeToken?: string | undefined
    readonly initialResumeGraceMs?: number | undefined
    readonly sessionResume?: RealmSessionResumeConfig | undefined
    readonly onResumeHello?: (
      ws: FakeRealmWebSocket,
      body: Record<string, unknown>,
      attemptIndex: number,
      nextServerSeq: () => number,
    ) => void
    readonly autoOpenReconnect?: boolean | undefined
  }) {
    const gameSockets: FakeRealmWebSocket[] = []
    let serverSeq = 0
    let resumeAttemptCounter = 0

    const nextServerSeq = (): number => {
      serverSeq = nextRealmGameSeq(serverSeq)
      return serverSeq
    }

    const fetchFn: RealmFetchFn = async (url: string, init?: RealmFetchRequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const path = new URL(url).pathname
      if (method === 'POST' && path === '/api/v1/auth/login') {
        return makeJsonResponse(200, {
          ok: true,
          sessionToken: 'resume-bearer-tok',
          expiresAt: opts.clock.now() + 3_600_000,
          account: { id: 'acc-r1', username: 'resumer' },
        })
      }
      if (method === 'POST' && path === '/api/v1/auth/logout') {
        return makeJsonResponse(200, { ok: true })
      }
      if (method === 'GET' && path === '/api/v1/realms') {
        return makeJsonResponse(200, {
          ok: true,
          realms: [{ id: 1, title: 'Sanctuary', description: 'Primary' }],
        })
      }
      if (method === 'GET' && path === '/api/v1/characters') {
        return makeJsonResponse(200, { ok: true, characters: [] })
      }
      if (method === 'POST' && path === '/api/v1/characters') {
        return makeJsonResponse(201, {
          ok: true,
          character: {
            name: 'ResumeSorc',
            charClass: 1,
            level: 1,
            hardcore: false,
            dead: false,
            expansion: true,
            ladder: false,
            act: 1,
            difficulty: 0,
            progression: 0,
            expiresAt: 1_900_000_000,
            equipmentGraphics: encodeRealmBase64(new Uint8Array(9)),
            rawStatString: encodeRealmBase64(new Uint8Array([0x84, 0x80, 0x01])),
          },
        })
      }
      if (method === 'POST' && path.endsWith('/select')) {
        return makeJsonResponse(200, {
          ok: true,
          character: {
            name: 'ResumeSorc',
            charClass: 1,
            level: 1,
            hardcore: false,
            dead: false,
            expansion: true,
            ladder: false,
            act: 1,
            difficulty: 0,
            progression: 0,
            expiresAt: 1_900_000_000,
            equipmentGraphics: encodeRealmBase64(new Uint8Array(9)),
            rawStatString: encodeRealmBase64(new Uint8Array([0x84, 0x80, 0x01])),
          },
        })
      }
      if (method === 'POST' && path === '/api/v1/games') {
        return makeJsonResponse(201, { ok: true, gameId: 101, name: 'resgame' })
      }
      if (method === 'POST' && path.endsWith('/join')) {
        return makeJsonResponse(200, {
          ok: true,
          gameId: 101,
          gameToken: 0x0102_0304,
          gameSessionId: RESUME_SID,
          wsGamePath: '/ws/game',
          expiresAt: opts.clock.now() + 30_000,
        })
      }
      return makeJsonResponse(404, { ok: false, code: 'NOT_FOUND', message: path })
    }

    const WebSocketCtor = class extends FakeRealmWebSocket {
      constructor(url: string) {
        super(url, (ws, data) => {
          if (!url.endsWith('/ws/game') || !(data instanceof Uint8Array)) return
          const frame = decodeRealmGameFrame(data)
          if (frame.frameType === RealmGameFrameType.HELLO) {
            const body = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>
            if ((frame.flags & REALM_GAME_FRAME_FLAG_RESUME) !== 0) {
              resumeAttemptCounter++
              opts.onResumeHello?.(ws, body, resumeAttemptCounter, nextServerSeq)
              return
            }
            const helloReply: RealmGameHelloS2c = {
              ok: true,
              gameId: 101,
              ...(opts.initialResumeToken !== undefined ? { resumeToken: opts.initialResumeToken } : {}),
              ...(opts.initialResumeGraceMs !== undefined
                ? { resumeGraceMs: opts.initialResumeGraceMs }
                : {}),
            }
            ws.serverSend(encodeRealmGameHelloS2c(RESUME_SID_BYTES, helloReply))
            ws.serverSend(
              encodeRealmGameFrame({
                frameType: RealmGameFrameType.DATA,
                seq: nextServerSeq(),
                ackSeq: 0,
                sessionId: RESUME_SID_BYTES,
                payload: new Uint8Array([0xaf, 0x01]),
              }),
            )
            return
          }
          if (frame.frameType === RealmGameFrameType.DATA) {
            const op = frame.payload[0]
            if (op === 0x68) {
              for (const b of encodeD2gsCompressedPackets([
                buildS2c0x01GameFlags(0, true, false),
                new Uint8Array([0x00]),
                new Uint8Array([0x02]),
              ])) {
                ws.serverSend(
                  encodeRealmGameFrame({
                    frameType: RealmGameFrameType.DATA,
                    seq: nextServerSeq(),
                    ackSeq: frame.seq,
                    sessionId: RESUME_SID_BYTES,
                    payload: b,
                  }),
                )
              }
            } else if (op === 0x6b) {
              for (const b of encodeD2gsCompressedPackets([
                buildS2c0x03LoadAct(0, 0x1122_3344, 1, 0x5566_7788),
                new Uint8Array([0x04]),
              ])) {
                ws.serverSend(
                  encodeRealmGameFrame({
                    frameType: RealmGameFrameType.DATA,
                    seq: nextServerSeq(),
                    ackSeq: frame.seq,
                    sessionId: RESUME_SID_BYTES,
                    payload: b,
                  }),
                )
              }
            }
          }
        })
        if (url.endsWith('/ws/game')) {
          gameSockets.push(this)
          const isInitial = gameSockets.length === 1
          if (isInitial || opts.autoOpenReconnect !== false) {
            queueMicrotask(() => {
              if (this.readyState === 0) this.serverOpen()
            })
          }
        }
      }
    } as unknown as RealmWebSocketCtor

    const flow = createRealmOnlineFlow({
      baseUrl: 'https://realm.example.test',
      clock: opts.clock,
      fetchFn,
      WebSocketCtor,
      ...(opts.sessionResume !== undefined ? { sessionResume: opts.sessionResume } : {}),
    })

    return {
      flow,
      gameSockets,
      getServerSeq: () => serverSeq,
      nextServerSeq,
      async enterIngame() {
        await flow.login('resumer', 'pw')
        await flow.enterRealm()
        await flow.createCharacter({ name: 'ResumeSorc', classId: 1 })
        await flow.selectCharacter('ResumeSorc')
        await flow.createGame({ name: 'resgame', difficulty: 0 })
        return await flow.joinGame('resgame')
      },
    }
  }

  it('roundtrips encodeRealmGameResumeHelloC2s, encodeRealmGameAckC2s, and encodeRealmGameHelloS2c options', () => {
    const resumeWire = encodeRealmGameResumeHelloC2s(RESUME_SID_BYTES, {
      sessionToken: 'sess-tok',
      gameSessionId: RESUME_SID,
      gameId: 42,
      charName: 'NovaSorc',
      version: REALM_GAME_PROTOCOL_VERSION_113C,
      resumeToken: 'res-tok-1',
      lastAckSeq: 0x0000_007b,
    })
    const decodedResume = decodeRealmGameFrame(resumeWire)
    expect(decodedResume.frameType).toBe(RealmGameFrameType.HELLO)
    expect(decodedResume.flags).toBe(REALM_GAME_FRAME_FLAG_RESUME)
    expect(decodedResume.seq).toBe(0)
    expect(decodedResume.ackSeq).toBe(0x7b)
    expect(realmSessionIdsEqual(decodedResume.sessionId, RESUME_SID_BYTES)).toBe(true)
    expect(JSON.parse(new TextDecoder().decode(decodedResume.payload))).toEqual({
      sessionToken: 'sess-tok',
      gameSessionId: RESUME_SID,
      gameId: 42,
      charName: 'NovaSorc',
      version: REALM_GAME_PROTOCOL_VERSION_113C,
      resumeToken: 'res-tok-1',
      lastAckSeq: 0x7b,
    })

    const ackWire = encodeRealmGameAckC2s(RESUME_SID_BYTES, 0xffff_fffe)
    const decodedAck = decodeRealmGameFrame(ackWire)
    expect(decodedAck.frameType).toBe(RealmGameFrameType.ACK)
    expect(decodedAck.flags).toBe(0)
    expect(decodedAck.seq).toBe(0)
    expect(decodedAck.ackSeq).toBe(0xffff_fffe)
    expect(decodedAck.payload.byteLength).toBe(0)

    const s2cResumed = decodeRealmGameFrame(
      encodeRealmGameHelloS2c(
        RESUME_SID_BYTES,
        {
          ok: true,
          gameId: 42,
          resumed: true,
          resumeToken: 'res-tok-2',
          resumeGraceMs: 30_000,
          serverSeq: 99,
          serverAckSeq: 17,
        },
        { flags: REALM_GAME_FRAME_FLAG_RESUME, ackSeq: 17 },
      ),
    )
    expect(s2cResumed.frameType).toBe(RealmGameFrameType.HELLO)
    expect(s2cResumed.flags).toBe(REALM_GAME_FRAME_FLAG_RESUME)
    expect(s2cResumed.ackSeq).toBe(17)
    expect(JSON.parse(new TextDecoder().decode(s2cResumed.payload))).toEqual({
      ok: true,
      gameId: 42,
      resumed: true,
      resumeToken: 'res-tok-2',
      resumeGraceMs: 30_000,
      serverSeq: 99,
      serverAckSeq: 17,
    })

    // Backwards-compatible 2-arg call defaults to flags=0, ackSeq=0.
    const s2cPlain = decodeRealmGameFrame(
      encodeRealmGameHelloS2c(RESUME_SID_BYTES, { ok: true, gameId: 42 }),
    )
    expect(s2cPlain.flags).toBe(0)
    expect(s2cPlain.ackSeq).toBe(0)
  })

  it('emits 0x03 ACK automatically on frame-count, byte-budget, and lazy interval thresholds and resets on piggybacked DATA writes', async () => {
    const clock = new FakeClock(10_000)
    let createdWs: FakeRealmWebSocket | null = null

    const Ctor = class extends FakeRealmWebSocket {
      constructor(url: string) {
        super(url, (ws) => {
          if (ws.sent.length === 1) {
            ws.serverSend(
              encodeRealmGameHelloS2c(RESUME_SID_BYTES, {
                ok: true,
                gameId: 7,
                resumeToken: 'tok-ack',
                resumeGraceMs: 10_000,
              }),
            )
          }
        })
        createdWs = this
        queueMicrotask(() => this.serverOpen())
      }
    } as unknown as RealmWebSocketCtor

    const stream = await connectRealmGameWsStream({
      url: 'ws://127.0.0.1:8787/ws/game',
      sessionToken: 't',
      gameSessionId: RESUME_SID,
      gameId: 7,
      gameToken: 1,
      charName: 'AckSorc',
      clock,
      WebSocketCtor: Ctor,
      ackThresholdFrames: 4,
      ackThresholdBytes: 100,
      ackIntervalMs: 500,
    })
    stream.onData(() => {})

    const ws = createdWs!
    const sentAcks = (): number[] =>
      ws.sent
        .map((raw) => decodeRealmGameFrame(raw as Uint8Array))
        .filter((f) => f.frameType === RealmGameFrameType.ACK)
        .map((f) => f.ackSeq)

    const pushS2c = (seq: number, byteLen: number): void => {
      ws.serverSend(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq,
          ackSeq: 0,
          sessionId: RESUME_SID_BYTES,
          payload: new Uint8Array(byteLen),
        }),
      )
    }

    // 1. Frame-count threshold (4 frames): 3 frames -> no ACK; 4th -> ACK(4).
    pushS2c(1, 4)
    pushS2c(2, 4)
    pushS2c(3, 4)
    expect(sentAcks()).toEqual([])
    expect(stream.lastAckedRxSeq).toBe(0)
    pushS2c(4, 4)
    expect(sentAcks()).toEqual([4])
    expect(stream.lastAckedRxSeq).toBe(4)

    // Explicit sendAck() is a no-op when already caught up.
    expect(stream.sendAck()).toBe(false)

    // 2. Byte-budget threshold (100 bytes): single 120B frame -> immediate ACK(5).
    pushS2c(5, 120)
    expect(sentAcks()).toEqual([4, 5])
    expect(stream.lastAckedRxSeq).toBe(5)

    // 3. Lazy interval timer (500ms): 1 small frame -> no ACK at +499ms, emits ACK(6) at +500ms.
    pushS2c(6, 4)
    clock.advance(499)
    expect(sentAcks()).toEqual([4, 5])
    clock.advance(1)
    expect(sentAcks()).toEqual([4, 5, 6])
    expect(stream.lastAckedRxSeq).toBe(6)

    // 4. Piggybacked DATA write resets unacked counters & cancels lazy ACK timer.
    pushS2c(7, 4)
    pushS2c(8, 4)
    stream.write(new Uint8Array([0x6b]))
    expect(stream.lastAckedRxSeq).toBe(8)
    clock.advance(2_000)
    expect(sentAcks()).toEqual([4, 5, 6])

    // 5. Explicit sendAck() flushes pending unacked frame immediately.
    pushS2c(9, 4)
    expect(stream.sendAck()).toBe(true)
    expect(sentAcks()).toEqual([4, 5, 6, 9])

    stream.close()
  })

  it('auto-resumes transparently on 1006 with zero-microtask synchronous replay, FIFO queued C2S flush, and token rotation', async () => {
    const clock = new FakeClock(50_000)
    const resumeTokensSeen: string[] = []
    const lastAckSeqsSeen: number[] = []

    const env = createResumeMockFlowEnv({
      clock,
      initialResumeToken: 'tok-v1',
      initialResumeGraceMs: 10_000,
      sessionResume: {
        enabled: true,
        maxAttempts: 3,
        retryDelaysMs: [200, 500, 1000],
      },
      onResumeHello: (ws, body, attemptIndex, nextServerSeq) => {
        resumeTokensSeen.push(String(body.resumeToken))
        lastAckSeqsSeen.push(Number(body.lastAckSeq))
        const rotated = `tok-v${attemptIndex + 1}`
        // Send HELLO S2C ok + TWO replayed S2C DATA frames SYNCHRONOUSLY (zero microtask gap!).
        const replay1 = encodeD2gsCompressedPackets([new Uint8Array([0x1d, 0x04, 9])])[0]!
        const replay2 = encodeD2gsCompressedPackets([new Uint8Array([0x1d, 0x04, 8])])[0]!
        const seq1 = nextServerSeq()
        const seq2 = nextServerSeq()
        ws.serverSend(
          encodeRealmGameHelloS2c(
            RESUME_SID_BYTES,
            {
              ok: true,
              gameId: 101,
              resumed: true,
              resumeToken: rotated,
              resumeGraceMs: 10_000,
              serverSeq: seq2,
              serverAckSeq: 2,
            },
            { flags: REALM_GAME_FRAME_FLAG_RESUME, ackSeq: 2 },
          ),
        )
        ws.serverSend(
          encodeRealmGameFrame({
            frameType: RealmGameFrameType.DATA,
            seq: seq1,
            ackSeq: 2,
            sessionId: RESUME_SID_BYTES,
            payload: replay1,
          }),
        )
        ws.serverSend(
          encodeRealmGameFrame({
            frameType: RealmGameFrameType.DATA,
            seq: seq2,
            ackSeq: 2,
            sessionId: RESUME_SID_BYTES,
            payload: replay2,
          }),
        )
      },
    })

    const resumeEvents: RealmGameResumeEvent[] = []
    const disconnects: D2OnlineSessionLost[] = []
    const losses: D2OnlineSessionLost[] = []
    env.flow.onGameResume((ev) => resumeEvents.push(ev))
    env.flow.onGameDisconnected?.((ev) => disconnects.push(ev))
    env.flow.onSessionLost((ev) => losses.push(ev))

    const adapter = await env.enterIngame()
    const statValues: number[] = []
    adapter.onEvent((ev) => {
      if (ev.type === 'StatSet' && ev.stat === 4) statValues.push(ev.value)
    })

    // 1. Drop socket #1 abnormally (1006).
    const seqBeforeDrop = env.getServerSeq()
    env.gameSockets[0]!.serverClose(1006, 'network drop')
    expect(env.flow.state).toBe('ingame')
    expect(disconnects).toEqual([])
    expect(losses).toEqual([])
    expect(resumeEvents).toEqual([{ kind: 'reconnecting', attempt: 1, lastAckSeq: seqBeforeDrop }])

    // 2. Queue a C2S command while resuming (must NOT throw ClosedError!).
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })

    // 3. Advance backoff (200ms) -> socket #2 opens and synchronously replays both stat packets!
    clock.advance(200)
    await Promise.resolve()
    await Promise.resolve()

    expect(env.gameSockets.length).toBe(2)
    expect(resumeTokensSeen).toEqual(['tok-v1'])
    expect(lastAckSeqsSeen).toEqual([seqBeforeDrop])
    expect(statValues).toEqual([9, 8])
    expect(env.flow.state).toBe('ingame')
    expect(disconnects).toEqual([])
    expect(resumeEvents).toEqual([
      { kind: 'reconnecting', attempt: 1, lastAckSeq: seqBeforeDrop },
      { kind: 'resumed', attempt: 1, lastAckSeq: seqBeforeDrop },
    ])

    // Verify queued C2S 0x3A AddStatPoint flushed FIFO onto socket #2!
    const ws2DataFrames = env.gameSockets[1]!.sent
      .map((raw) => decodeRealmGameFrame(raw as Uint8Array))
      .filter((f) => f.frameType === RealmGameFrameType.DATA)
    expect(ws2DataFrames.some((f) => f.payload[0] === 0x3a)).toBe(true)

    // 4. Second drop (1001) uses the rotated resumeToken 'tok-v2'!
    const seqBeforeDrop2 = env.getServerSeq()
    env.gameSockets[1]!.serverClose(1001, 'going away')
    clock.advance(200)
    await Promise.resolve()
    await Promise.resolve()
    expect(env.gameSockets.length).toBe(3)
    expect(resumeTokensSeen).toEqual(['tok-v1', 'tok-v2'])
    expect(lastAckSeqsSeen).toEqual([seqBeforeDrop, seqBeforeDrop2])

    await env.flow.close()
  })

  it('aborts mid-resume immediately on leaveToLobby(), close(), and setAutoResumeEnabled(false), and guards D2gsSession 5s ping timer overflow', async () => {
    // Case A: leaveToLobby() mid-resume resolves immediately without waiting 1.5s and spawns zero reconnect sockets.
    const clockA = new FakeClock(1_000)
    const envA = createResumeMockFlowEnv({
      clock: clockA,
      initialResumeToken: 'tok-abort-a',
      initialResumeGraceMs: 10_000,
      sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [200, 500, 1000] },
    })
    await envA.enterIngame()
    envA.gameSockets[0]!.serverClose(1006, 'dropped')
    expect(envA.flow.state).toBe('ingame')
    await envA.flow.leaveToLobby()
    expect(envA.flow.state).toBe('realm_ready')
    clockA.advance(10_000)
    await Promise.resolve()
    expect(envA.gameSockets.length).toBe(1)
    await envA.flow.close()

    // Case B: close() mid-resume resolves immediately and spawns zero reconnect sockets.
    const clockB = new FakeClock(1_000)
    const envB = createResumeMockFlowEnv({
      clock: clockB,
      initialResumeToken: 'tok-abort-b',
      initialResumeGraceMs: 10_000,
      sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [200, 500, 1000] },
    })
    await envB.enterIngame()
    envB.gameSockets[0]!.serverClose(1006, 'dropped')
    await envB.flow.close()
    expect(envB.flow.state).toBe('closed')
    clockB.advance(10_000)
    await Promise.resolve()
    expect(envB.gameSockets.length).toBe(1)

    // Case C: setAutoResumeEnabled(false) directly on RealmGameWsStream aborts in-flight resume immediately.
    const clockC = new FakeClock(1_000)
    const directSockets: FakeRealmWebSocket[] = []
    const DirectCtor = class extends FakeRealmWebSocket {
      constructor(url: string) {
        super(url, (ws) => {
          if (directSockets.length === 1 && ws.sent.length === 1) {
            ws.serverSend(
              encodeRealmGameHelloS2c(RESUME_SID_BYTES, {
                ok: true,
                gameId: 7,
                resumeToken: 'tok-direct',
                resumeGraceMs: 10_000,
              }),
            )
          }
        })
        directSockets.push(this)
        queueMicrotask(() => this.serverOpen())
      }
    } as unknown as RealmWebSocketCtor

    const directStream = await connectRealmGameWsStream({
      url: 'ws://127.0.0.1:8787/ws/game',
      sessionToken: 't',
      gameSessionId: RESUME_SID,
      gameId: 7,
      gameToken: 1,
      charName: 'AbortSorc',
      clock: clockC,
      WebSocketCtor: DirectCtor,
      autoResumeEnabled: true,
      sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [500, 1000] },
    })
    const directCloses: CloseReason[] = []
    directStream.onClose((r) => directCloses.push(r))
    directSockets[0]!.serverClose(1006, 'lost')
    expect(directStream.isResuming).toBe(true)
    expect(directCloses.length).toBe(0)
    directStream.setAutoResumeEnabled(false)
    expect(directStream.isResuming).toBe(false)
    expect(directStream.isClosed).toBe(true)
    expect(directCloses.length).toBe(1)
    clockC.advance(5_000)
    expect(directSockets.length).toBe(1)

    // Case D: D2gsSession 5s ping timer overflowing outbound queue while resuming NEVER throws uncaught exception!
    const clockD = new FakeClock(1_000)
    const envD = createResumeMockFlowEnv({
      clock: clockD,
      initialResumeToken: 'tok-ping',
      initialResumeGraceMs: 600_000,
      sessionResume: { enabled: true, maxAttempts: 1, retryDelaysMs: [500_000] },
    })
    const dropsD: D2OnlineSessionLost[] = []
    envD.flow.onGameDisconnected?.((ev) => dropsD.push(ev))
    await envD.enterIngame()
    envD.gameSockets[0]!.serverClose(1006, 'stalled resume')

    // Advance FakeClock through 70 x 5,000ms D2gsSession pings (> 64 outbound queue limit!).
    expect(() => {
      clockD.advance(70 * 5_000)
    }).not.toThrow()
    expect(dropsD.length).toBe(1)
    expect(envD.flow.state).toBe('realm_ready')
    await envD.flow.close()
  })

  it('handles terminal server rejections (4009/4008/4001), retry/grace exhaustion, and non-retryable closes cleanly', async () => {
    // 1. Terminal server rejections stop retries immediately and surface exact closeCode/closeReason to onGameDisconnected.
    const terminalCases: readonly (readonly [string, number])[] = [
      ['RESUME_BUFFER_OVERFLOW', 4009],
      ['RESUME_EXPIRED', 4008],
      ['RESUME_INVALID', 4001],
    ]
    for (const [errCode, expectedCloseCode] of terminalCases) {
      const clock = new FakeClock(10_000)
      const env = createResumeMockFlowEnv({
        clock,
        initialResumeToken: 'tok-term',
        initialResumeGraceMs: 10_000,
        sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [100, 200, 400] },
        onResumeHello: (ws) => {
          ws.serverSend(
            encodeRealmGameHelloS2c(RESUME_SID_BYTES, {
              ok: false,
              code: errCode,
              message: `Server rejected ${errCode}`,
            }),
          )
        },
      })
      const resumeEvents: RealmGameResumeEvent[] = []
      const drops: D2OnlineSessionLost[] = []
      env.flow.onGameResume((ev) => resumeEvents.push(ev))
      env.flow.onGameDisconnected?.((ev) => drops.push(ev))

      await env.enterIngame()
      env.gameSockets[0]!.serverClose(1006, 'drop')
      clock.advance(100)
      await Promise.resolve()
      await Promise.resolve()

      // Must NOT schedule attempt #2 even after advancing clock far past retryDelaysMs!
      clock.advance(5_000)
      await Promise.resolve()
      expect(env.gameSockets.length).toBe(2)
      expect(env.flow.state).toBe('realm_ready')
      expect(drops.length).toBe(1)
      expect(drops[0]!.closeCode).toBe(expectedCloseCode)
      expect(drops[0]!.closeReason).toContain(errCode)
      expect(resumeEvents[resumeEvents.length - 1]).toMatchObject({
        kind: 'failed',
        attempt: 1,
        code: errCode,
      })
      await env.flow.close()
    }

    // 2. Grace deadline aborts retries early when now + nextDelay >= dropStart + resumeGraceMs.
    const deadlineClock = new FakeClock(20_000)
    const deadlineEnv = createResumeMockFlowEnv({
      clock: deadlineClock,
      initialResumeToken: 'tok-grace-short',
      initialResumeGraceMs: 350,
      sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [200, 500, 1000] },
      autoOpenReconnect: false,
    })
    const deadlineDrops: D2OnlineSessionLost[] = []
    deadlineEnv.flow.onGameDisconnected?.((ev) => deadlineDrops.push(ev))
    await deadlineEnv.enterIngame()
    deadlineEnv.gameSockets[0]!.serverClose(1006, 'transient drop')
    // Attempt 1 fires at +200ms and fails transiently -> next delay 500ms exceeds 350ms grace deadline!
    deadlineClock.advance(200)
    deadlineEnv.gameSockets[1]!.serverError()
    deadlineEnv.gameSockets[1]!.serverClose(1006, 'connect failed')
    expect(deadlineDrops.length).toBe(1)
    expect(deadlineEnv.flow.state).toBe('realm_ready')
    deadlineClock.advance(5_000)
    expect(deadlineEnv.gameSockets.length).toBe(2)
    await deadlineEnv.flow.close()

    // 3. Non-retryable close codes & remote CLOSE (0x04) frame NEVER trigger resume.
    const nonRetryableCodes = [1000, 1003, 1008, 1009, 1011, 4000, 4001, 4002, 4008, 4009] as const
    for (const code of nonRetryableCodes) {
      const clock = new FakeClock(1_000)
      const env = createResumeMockFlowEnv({
        clock,
        initialResumeToken: 'tok-noretry',
        initialResumeGraceMs: 10_000,
        sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [100, 200] },
      })
      const drops: D2OnlineSessionLost[] = []
      env.flow.onGameDisconnected?.((ev) => drops.push(ev))
      await env.enterIngame()
      env.gameSockets[0]!.serverClose(code, `non-retryable-${code}`)
      clock.advance(2_000)
      await Promise.resolve()
      expect(env.gameSockets.length).toBe(1)
      expect(drops.length).toBe(1)
      expect(drops[0]!.closeCode).toBe(code)
      expect(env.flow.state).toBe('realm_ready')
      await env.flow.close()
    }

    // Remote CLOSE (0x04) frame also bypasses auto-resume immediately.
    const closeFrameClock = new FakeClock(1_000)
    const closeFrameEnv = createResumeMockFlowEnv({
      clock: closeFrameClock,
      initialResumeToken: 'tok-close-frame',
      initialResumeGraceMs: 10_000,
      sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [100, 200] },
    })
    const closeFrameDrops: D2OnlineSessionLost[] = []
    closeFrameEnv.flow.onGameDisconnected?.((ev) => closeFrameDrops.push(ev))
    await closeFrameEnv.enterIngame()
    closeFrameEnv.gameSockets[0]!.serverSend(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.CLOSE,
        seq: 0,
        ackSeq: 0,
        sessionId: RESUME_SID_BYTES,
        payload: new TextEncoder().encode('server closed game'),
      }),
    )
    closeFrameClock.advance(2_000)
    expect(closeFrameEnv.gameSockets.length).toBe(1)
    expect(closeFrameDrops.length).toBe(1)
    expect(closeFrameEnv.flow.state).toBe('realm_ready')
    await closeFrameEnv.flow.close()
  })

  it('transitions to realm_ready and emits onGameDisconnected when socket drops immediately on entering ingame before joinGame microtask resumes', async () => {
    const cases: readonly {
      readonly label: string
      readonly initialResumeGraceMs: number
      readonly closeCode: number
      readonly closeReason: string
      readonly expectResumeFailed: boolean
    }[] = [
      {
        label: '1006 drop with grace <= retryDelaysMs[0] (immediate RESUME_EXPIRED)',
        initialResumeGraceMs: 100,
        closeCode: 1006,
        closeReason: 'immediate drop after 0x04',
        expectResumeFailed: true,
      },
      {
        label: 'non-retryable 1011 close right after 0x04 in same tick',
        initialResumeGraceMs: 10_000,
        closeCode: 1011,
        closeReason: 'worker crashed right on enter',
        expectResumeFailed: false,
      },
    ]

    for (const tc of cases) {
      const clock = new FakeClock(10_000)
      let serverSeq = 0
      const nextServerSeq = (): number => {
        serverSeq = nextRealmGameSeq(serverSeq)
        return serverSeq
      }

      const fetchFn: RealmFetchFn = async (url: string, init?: RealmFetchRequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase()
        const path = new URL(url).pathname
        if (method === 'POST' && path === '/api/v1/auth/login') {
          return makeJsonResponse(200, {
            ok: true,
            sessionToken: 'resume-race-tok',
            expiresAt: clock.now() + 3_600_000,
            account: { id: 'acc-race', username: 'racer' },
          })
        }
        if (method === 'POST' && path === '/api/v1/auth/logout') {
          return makeJsonResponse(200, { ok: true })
        }
        if (method === 'GET' && path === '/api/v1/characters') {
          return makeJsonResponse(200, { ok: true, characters: [] })
        }
        if (method === 'POST' && path === '/api/v1/characters') {
          return makeJsonResponse(201, {
            ok: true,
            character: {
              name: 'RaceSorc',
              charClass: 1,
              level: 1,
              hardcore: false,
              dead: false,
              expansion: true,
              ladder: false,
              act: 1,
              difficulty: 0,
              progression: 0,
              expiresAt: 1_900_000_000,
              equipmentGraphics: encodeRealmBase64(new Uint8Array(9)),
              rawStatString: encodeRealmBase64(new Uint8Array([0x84, 0x80, 0x01])),
            },
          })
        }
        if (method === 'POST' && path.endsWith('/select')) {
          return makeJsonResponse(200, { ok: true })
        }
        if (method === 'POST' && path === '/api/v1/games') {
          return makeJsonResponse(201, { ok: true, gameId: 101, name: 'racegame' })
        }
        if (method === 'POST' && path.endsWith('/join')) {
          return makeJsonResponse(200, {
            ok: true,
            gameId: 101,
            gameToken: 0x0102_0304,
            gameSessionId: RESUME_SID,
            wsGamePath: '/ws/game',
            expiresAt: clock.now() + 30_000,
          })
        }
        return makeJsonResponse(404, { ok: false, code: 'NOT_FOUND', message: path })
      }

      const WebSocketCtor = class extends FakeRealmWebSocket {
        constructor(url: string) {
          super(url, (ws, data) => {
            if (!url.endsWith('/ws/game') || !(data instanceof Uint8Array)) return
            const frame = decodeRealmGameFrame(data)
            if (frame.frameType === RealmGameFrameType.HELLO) {
              ws.serverSend(
                encodeRealmGameHelloS2c(RESUME_SID_BYTES, {
                  ok: true,
                  gameId: 101,
                  resumeToken: 'tok-race-1',
                  resumeGraceMs: tc.initialResumeGraceMs,
                }),
              )
              ws.serverSend(
                encodeRealmGameFrame({
                  frameType: RealmGameFrameType.DATA,
                  seq: nextServerSeq(),
                  ackSeq: 0,
                  sessionId: RESUME_SID_BYTES,
                  payload: new Uint8Array([0xaf, 0x01]),
                }),
              )
              return
            }
            if (frame.frameType === RealmGameFrameType.DATA) {
              const op = frame.payload[0]
              if (op === 0x68) {
                for (const b of encodeD2gsCompressedPackets([
                  buildS2c0x01GameFlags(0, true, false),
                  new Uint8Array([0x00]),
                  new Uint8Array([0x02]),
                ])) {
                  ws.serverSend(
                    encodeRealmGameFrame({
                      frameType: RealmGameFrameType.DATA,
                      seq: nextServerSeq(),
                      ackSeq: frame.seq,
                      sessionId: RESUME_SID_BYTES,
                      payload: b,
                    }),
                  )
                }
              } else if (op === 0x6b) {
                // Deliver S2C 0x04 (entering ingame) followed immediately by WS close in the
                // same turn (before joinGame()'s post-await microtask runs watchGameConnection).
                queueMicrotask(() => {
                  for (const b of encodeD2gsCompressedPackets([
                    buildS2c0x03LoadAct(0, 0x1122_3344, 1, 0x5566_7788),
                    new Uint8Array([0x04]),
                  ])) {
                    ws.serverSend(
                      encodeRealmGameFrame({
                        frameType: RealmGameFrameType.DATA,
                        seq: nextServerSeq(),
                        ackSeq: frame.seq,
                        sessionId: RESUME_SID_BYTES,
                        payload: b,
                      }),
                    )
                  }
                  ws.serverClose(tc.closeCode, tc.closeReason)
                })
              }
            }
          })
          queueMicrotask(() => {
            if (this.readyState === 0) this.serverOpen()
          })
        }
      } as unknown as RealmWebSocketCtor

      const flow = createRealmOnlineFlow({
        baseUrl: 'https://realm.example.test',
        clock,
        fetchFn,
        WebSocketCtor,
        sessionResume: { enabled: true, maxAttempts: 3, retryDelaysMs: [200, 500, 1000] },
      })
      const resumeEvents: RealmGameResumeEvent[] = []
      const drops: D2OnlineSessionLost[] = []
      flow.onGameResume((ev) => resumeEvents.push(ev))
      flow.onGameDisconnected?.((ev) => drops.push(ev))

      await flow.login('racer', 'pw')
      await flow.enterRealm()
      await flow.createCharacter({ name: 'RaceSorc', classId: 1 })
      await flow.selectCharacter('RaceSorc')
      await flow.createGame({ name: 'racegame', difficulty: 0 })
      await flow.joinGame('racegame')

      if (tc.expectResumeFailed) {
        expect(resumeEvents, tc.label).toHaveLength(1)
        expect(resumeEvents[0], tc.label).toMatchObject({
          kind: 'failed',
          attempt: 1,
          code: 'RESUME_EXPIRED',
        })
      }
      expect(flow.state, tc.label).toBe('realm_ready')
      expect(drops, tc.label).toHaveLength(1)
      expect(drops[0]!.closeCode, tc.label).toBe(tc.closeCode)

      await flow.close()
    }
  })
})
