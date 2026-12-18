/**
 * Comprehensive unit tests for `src/netproto/realm-api/*` and `tools/mock-realm-api-server.ts`
 * (SPEC §4: 28-byte binary `/ws/game` framing, `RealmGameWsStream`, `createRealmOnlineFlow`,
 * `/ws/chat` first-frame auth, base64 hydration, ladder, error mapping, single-fire session loss).
 */

import { createConnection } from 'node:net'
import { describe, expect, it } from 'vitest'
import {
  BncsCreateAccountError,
  BncsCreateAccountStatus,
  ClosedError,
  ProtocolError,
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
  encodeRealmGameControlS2c,
  encodeRealmGameFrame,
  encodeRealmGameHelloS2c,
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
  type RealmCharacterSummaryJson,
  type RealmFetchFn,
  type RealmFetchRequestInit,
  type RealmFetchResponseLike,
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
