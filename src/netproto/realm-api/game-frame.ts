/**
 * `/ws/game` 28-byte little-endian binary outer envelope wrapping raw unmodified 1.13c D2GS bytes,
 * plus `RealmGameWsStream` (`ByteStream` adapter consumed directly by `D2gsSession` & `D2gsAdapter`).
 *
 * Wire layout (SPEC §4.1 C):
 *   0x00  1B   magic = 0xD2
 *   0x01  1B   version = 0x01
 *   0x02  1B   frameType: 0x01 HELLO | 0x02 DATA | 0x03 ACK | 0x04 CLOSE
 *   0x03  1B   flags (reserved = 0; bit 0x01 reserved for future resume)
 *   0x04  4B   seq (u32 LE, monotonic per direction starting at 1; 0 for control)
 *   0x08  4B   ackSeq (u32 LE, last received peer seq)
 *   0x0C  16B  sessionId (16 raw UUID bytes)
 *   0x1C  NB   payload (N <= 65536)
 *
 * Pure ES2022: zero `node:*` imports, zero `src/common/` imports, zero ambient DOM globals.
 */

import { defaultClock, type Clock } from '../core/clock.ts'
import { TypedEmitter } from '../core/emitter.ts'
import { ClosedError, ProtocolError, TimeoutError } from '../core/errors.ts'
import { decodeText, encodeText } from '../core/text-codec.ts'
import type { ByteStream, CloseReason } from '../transport/byte-stream.ts'
import {
  RealmApiError,
  type RealmGameHelloC2s,
  type RealmGameHelloS2c,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from './types.ts'

export const REALM_GAME_FRAME_MAGIC = 0xd2
export const REALM_GAME_FRAME_VERSION = 0x01
export const REALM_GAME_FRAME_HEADER_SIZE = 28
export const REALM_GAME_FRAME_SESSION_ID_SIZE = 16
export const REALM_GAME_FRAME_MAX_PAYLOAD = 65_536
export const REALM_GAME_FRAME_FLAG_RESUME = 0x01
export const REALM_GAME_PROTOCOL_VERSION_113C = 0x0d
export const REALM_GAME_STREAM_MAX_PENDING_BYTES = 1_048_576

export const RealmGameFrameType = {
  HELLO: 0x01,
  DATA: 0x02,
  ACK: 0x03,
  CLOSE: 0x04,
  CONTROL: 0x05,
} as const

/** Out-of-band server-to-client room control signal carried in `RealmGameFrameType.CONTROL` (`0x05`). */
export interface RealmGameControlPayload {
  readonly paused?: boolean | undefined
  readonly sandbox?: boolean | undefined
}

export type RealmGameFrameTypeCode =
  (typeof RealmGameFrameType)[keyof typeof RealmGameFrameType]

export interface RealmGameFrame {
  readonly frameType: RealmGameFrameTypeCode
  readonly flags: number
  readonly seq: number
  readonly ackSeq: number
  /** 16 raw UUID bytes. */
  readonly sessionId: Uint8Array
  /** Raw payload bytes (for DATA, exact unmodified 1.13c D2GS bytes). */
  readonly payload: Uint8Array
}

export interface EncodeRealmGameFrameInput {
  readonly frameType: RealmGameFrameTypeCode
  readonly flags?: number | undefined
  readonly seq?: number | undefined
  readonly ackSeq?: number | undefined
  readonly sessionId: Uint8Array
  readonly payload?: Uint8Array | undefined
}

const UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const WS_CLOSE_NORMAL = 1000
const WS_CLOSE_APP_PROTOCOL_ERROR = 4002
const WS_READY_STATE_OPEN = 1
const WS_READY_STATE_CLOSED = 3
const MAX_UUID_ERROR_PREVIEW = 48

function isValidFrameType(value: unknown): value is RealmGameFrameTypeCode {
  return (
    value === RealmGameFrameType.HELLO ||
    value === RealmGameFrameType.DATA ||
    value === RealmGameFrameType.ACK ||
    value === RealmGameFrameType.CLOSE ||
    value === RealmGameFrameType.CONTROL
  )
}

function isValidWireCloseCode(code: number | undefined): code is number {
  if (typeof code !== 'number' || !Number.isInteger(code)) return false
  return code === WS_CLOSE_NORMAL || (code >= 3000 && code <= 4999)
}

/**
 * Advance a monotonic per-direction DATA sequence number (`1..0xFFFFFFFF`, wrapping `0xFFFFFFFF -> 1`
 * since `0` is reserved for control frames).
 */
export function nextRealmGameSeq(current: number): number {
  const cur = current >>> 0
  return cur === 0xffff_ffff ? 1 : (cur + 1) >>> 0
}

/**
 * Verify strictly increasing DATA sequence numbers (rejecting `0`, duplicates, and backwards steps,
 * while permitting clean u32 wrap-around `0xFFFFFFFF -> 1`).
 */
export function isMonotonicRealmGameSeq(lastSeq: number, incomingSeq: number): boolean {
  const next = incomingSeq >>> 0
  if (next === 0) return false
  const prev = lastSeq >>> 0
  if (prev === 0) return true
  const diff = (next - prev) >>> 0
  return diff >= 1 && diff <= 0x7fff_ffff
}

function truncateUtf8Bytes(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (bytes.byteLength <= maxBytes) return bytes
  let end = maxBytes
  // Step back over any UTF-8 continuation bytes (10xxxxxx)
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) {
    end--
  }
  return new Uint8Array(bytes.subarray(0, end))
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  return null
}

function getDefaultWebSocketCtor(): RealmWebSocketCtor {
  const g = globalThis as unknown as { WebSocket?: RealmWebSocketCtor }
  if (typeof g.WebSocket !== 'function') {
    throw new Error('Global WebSocket constructor is not available in this environment')
  }
  return g.WebSocket
}

// ─── UUID <-> 16-Byte Converters ─────────────────────────────────────────────

export function uuidStringToBytes(uuid: string): Uint8Array {
  if (typeof uuid !== 'string' || !UUID_REGEX.test(uuid)) {
    const preview =
      typeof uuid === 'string'
        ? uuid.length > MAX_UUID_ERROR_PREVIEW
          ? `${uuid.slice(0, MAX_UUID_ERROR_PREVIEW)}...`
          : uuid
        : typeof uuid
    throw new ProtocolError(`Invalid UUID gameSessionId: "${preview}"`, { proto: 'd2gs' })
  }
  const hex = uuid.replace(/-/g, '')
  const out = new Uint8Array(REALM_GAME_FRAME_SESSION_ID_SIZE)
  for (let i = 0; i < REALM_GAME_FRAME_SESSION_ID_SIZE; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function uuidBytesToString(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== REALM_GAME_FRAME_SESSION_ID_SIZE) {
    throw new ProtocolError(
      `UUID bytes must be exactly ${REALM_GAME_FRAME_SESSION_ID_SIZE} bytes (got ${bytes instanceof Uint8Array ? bytes.byteLength : typeof bytes})`,
      { proto: 'd2gs' },
    )
  }
  const parts: string[] = []
  for (let i = 0; i < REALM_GAME_FRAME_SESSION_ID_SIZE; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) {
      parts.push('-')
    }
    parts.push(bytes[i]!.toString(16).padStart(2, '0'))
  }
  return parts.join('')
}

export function realmSessionIdsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (
    a.byteLength !== REALM_GAME_FRAME_SESSION_ID_SIZE ||
    b.byteLength !== REALM_GAME_FRAME_SESSION_ID_SIZE
  ) {
    return false
  }
  let diff = 0
  for (let i = 0; i < REALM_GAME_FRAME_SESSION_ID_SIZE; i++) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

// ─── Frame Encode / Decode ───────────────────────────────────────────────────

export function encodeRealmGameFrame(input: EncodeRealmGameFrameInput): Uint8Array {
  if (!isValidFrameType(input.frameType)) {
    throw new ProtocolError(`Invalid realm game frameType: ${String(input.frameType)}`, {
      proto: 'd2gs',
      offset: 0x02,
    })
  }
  const flags = input.flags ?? 0
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xff) {
    throw new ProtocolError(`Invalid realm game frame flags: ${String(flags)}`, {
      proto: 'd2gs',
      offset: 0x03,
    })
  }
  const seq = input.seq ?? 0
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffff_ffff) {
    throw new ProtocolError(`Invalid realm game frame seq: ${String(seq)}`, {
      proto: 'd2gs',
      offset: 0x04,
    })
  }
  const ackSeq = input.ackSeq ?? 0
  if (!Number.isInteger(ackSeq) || ackSeq < 0 || ackSeq > 0xffff_ffff) {
    throw new ProtocolError(`Invalid realm game frame ackSeq: ${String(ackSeq)}`, {
      proto: 'd2gs',
      offset: 0x08,
    })
  }
  if (
    !(input.sessionId instanceof Uint8Array) ||
    input.sessionId.byteLength !== REALM_GAME_FRAME_SESSION_ID_SIZE
  ) {
    throw new ProtocolError(
      `Realm game frame sessionId must be ${REALM_GAME_FRAME_SESSION_ID_SIZE} bytes`,
      { proto: 'd2gs', offset: 0x0c },
    )
  }
  const payload = input.payload ?? new Uint8Array(0)
  if (payload.byteLength > REALM_GAME_FRAME_MAX_PAYLOAD) {
    throw new ProtocolError(
      `Realm game frame payload exceeds max ${REALM_GAME_FRAME_MAX_PAYLOAD} bytes (got ${payload.byteLength})`,
      { proto: 'd2gs', offset: REALM_GAME_FRAME_HEADER_SIZE },
    )
  }

  const out = new Uint8Array(REALM_GAME_FRAME_HEADER_SIZE + payload.byteLength)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  out[0x00] = REALM_GAME_FRAME_MAGIC
  out[0x01] = REALM_GAME_FRAME_VERSION
  out[0x02] = input.frameType
  out[0x03] = flags
  view.setUint32(0x04, seq >>> 0, true)
  view.setUint32(0x08, ackSeq >>> 0, true)
  out.set(input.sessionId, 0x0c)
  if (payload.byteLength > 0) {
    out.set(payload, REALM_GAME_FRAME_HEADER_SIZE)
  }
  return out
}

export function decodeRealmGameFrame(raw: Uint8Array): RealmGameFrame {
  if (!(raw instanceof Uint8Array) || raw.byteLength < REALM_GAME_FRAME_HEADER_SIZE) {
    throw new ProtocolError(
      `Truncated realm game frame: expected at least ${REALM_GAME_FRAME_HEADER_SIZE} bytes, got ${raw instanceof Uint8Array ? raw.byteLength : 0}`,
      { proto: 'd2gs', offset: 0 },
    )
  }
  const payloadLen = raw.byteLength - REALM_GAME_FRAME_HEADER_SIZE
  if (payloadLen > REALM_GAME_FRAME_MAX_PAYLOAD) {
    throw new ProtocolError(
      `Oversized realm game frame payload: ${payloadLen} bytes exceeds max ${REALM_GAME_FRAME_MAX_PAYLOAD}`,
      { proto: 'd2gs', offset: REALM_GAME_FRAME_HEADER_SIZE },
    )
  }
  const magic = raw[0x00]!
  if (magic !== REALM_GAME_FRAME_MAGIC) {
    throw new ProtocolError(
      `Invalid realm game frame magic: expected 0x${REALM_GAME_FRAME_MAGIC.toString(16)}, got 0x${magic.toString(16).padStart(2, '0')}`,
      { proto: 'd2gs', offset: 0x00 },
    )
  }
  const version = raw[0x01]!
  if (version !== REALM_GAME_FRAME_VERSION) {
    throw new ProtocolError(
      `Unsupported realm game frame version: expected ${REALM_GAME_FRAME_VERSION}, got ${version}`,
      { proto: 'd2gs', offset: 0x01 },
    )
  }
  const frameType = raw[0x02]!
  if (!isValidFrameType(frameType)) {
    throw new ProtocolError(
      `Unknown realm game frameType: 0x${frameType.toString(16).padStart(2, '0')}`,
      { proto: 'd2gs', offset: 0x02 },
    )
  }
  const flags = raw[0x03]!
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const seq = view.getUint32(0x04, true)
  const ackSeq = view.getUint32(0x08, true)
  // Always allocate plain standalone Uint8Array copies (never alias pooled/Buffer backing stores).
  const sessionId = new Uint8Array(raw.subarray(0x0c, REALM_GAME_FRAME_HEADER_SIZE))
  const payload = new Uint8Array(raw.subarray(REALM_GAME_FRAME_HEADER_SIZE))
  return { frameType, flags, seq, ackSeq, sessionId, payload }
}

export function encodeRealmGameHelloC2s(
  sessionId: Uint8Array,
  hello: RealmGameHelloC2s,
): Uint8Array {
  return encodeRealmGameFrame({
    frameType: RealmGameFrameType.HELLO,
    flags: 0,
    seq: 0,
    ackSeq: 0,
    sessionId,
    payload: encodeText(JSON.stringify(hello), 'utf-8'),
  })
}

export function encodeRealmGameHelloS2c(
  sessionId: Uint8Array,
  reply: RealmGameHelloS2c,
): Uint8Array {
  return encodeRealmGameFrame({
    frameType: RealmGameFrameType.HELLO,
    flags: 0,
    seq: 0,
    ackSeq: 0,
    sessionId,
    payload: encodeText(JSON.stringify(reply), 'utf-8'),
  })
}

const MAX_CONTROL_PAYLOAD_BYTES = 512

export function encodeRealmGameControlS2c(
  sessionId: Uint8Array,
  control: RealmGameControlPayload,
): Uint8Array {
  const clean: { paused?: boolean; sandbox?: boolean } = {}
  if (typeof control.paused === 'boolean') clean.paused = control.paused
  if (typeof control.sandbox === 'boolean') clean.sandbox = control.sandbox
  return encodeRealmGameFrame({
    frameType: RealmGameFrameType.CONTROL,
    flags: 0,
    seq: 0,
    ackSeq: 0,
    sessionId,
    payload: encodeText(JSON.stringify(clean), 'utf-8'),
  })
}

export function decodeRealmGameControlPayload(
  payload: Uint8Array,
): RealmGameControlPayload | null {
  if (payload.byteLength === 0 || payload.byteLength > MAX_CONTROL_PAYLOAD_BYTES) return null
  try {
    const parsed = JSON.parse(decodeText(payload, 'utf-8')) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const out: { paused?: boolean; sandbox?: boolean } = {}
    if (typeof parsed.paused === 'boolean') out.paused = parsed.paused
    if (typeof parsed.sandbox === 'boolean') out.sandbox = parsed.sandbox
    if (out.paused === undefined && out.sandbox === undefined) return null
    return out
  } catch {
    return null
  }
}

function decodeCloseReasonPayload(payload: Uint8Array): string | undefined {
  if (payload.byteLength === 0) return undefined
  const text = decodeText(payload, 'utf-8').trim()
  if (!text) return undefined
  try {
    const parsed = JSON.parse(text) as { readonly message?: unknown; readonly reason?: unknown } | null
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.message === 'string' && parsed.message) return parsed.message
      if (typeof parsed.reason === 'string' && parsed.reason) return parsed.reason
    }
  } catch {
    // Plain UTF-8 reason string
  }
  return text
}

// ─── RealmGameWsStream (ByteStream over `/ws/game`) ──────────────────────────

export interface ConnectRealmGameWsStreamOptions {
  readonly url: string
  readonly sessionToken: string
  readonly gameSessionId: string
  readonly gameId: number
  readonly gameToken: number
  readonly charName: string
  readonly version?: number | undefined
  readonly label?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly maxPendingBytes?: number | undefined
  readonly maxOutboundBufferBytes?: number | undefined
  readonly clock?: Clock | undefined
  readonly WebSocketCtor?: RealmWebSocketCtor | undefined
  /** Internal cancellation registration hook so flow teardown aborts in-flight handshakes immediately. */
  readonly onCancelRegister?: ((cancel: (err: Error) => void) => void) | undefined
}

export class RealmGameWsStream implements ByteStream {
  readonly label: string
  readonly url: string
  readonly gameId: number
  readonly gameSessionId: string
  private readonly ws: RealmWebSocketLike
  private readonly sessionIdBytes: Uint8Array
  private readonly maxPendingBytes: number
  private readonly maxOutboundBufferBytes: number | undefined
  private readonly dataEmitter = new TypedEmitter<Uint8Array>()
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private readonly controlEmitter = new TypedEmitter<RealmGameControlPayload>()
  private lastControlValue: RealmGameControlPayload | null = null
  private readonly pendingQueue: Uint8Array[] = []
  private pendingBytes = 0
  private drainingPending = false
  private txSeqValue = 0
  private lastRxSeqValue = 0
  private peerAckSeqValue = 0
  private pendingSocketError: Error | null = null
  private closed = false
  private closeReason: CloseReason | null = null

  constructor(params: {
    readonly ws: RealmWebSocketLike
    readonly url: string
    readonly gameId: number
    readonly gameSessionId: string
    readonly sessionIdBytes: Uint8Array
    readonly label?: string | undefined
    readonly maxPendingBytes?: number | undefined
    readonly maxOutboundBufferBytes?: number | undefined
  }) {
    if (params.sessionIdBytes.byteLength !== REALM_GAME_FRAME_SESSION_ID_SIZE) {
      throw new ProtocolError(
        `RealmGameWsStream sessionIdBytes must be ${REALM_GAME_FRAME_SESSION_ID_SIZE} bytes`,
        { proto: 'd2gs' },
      )
    }
    this.ws = params.ws
    this.url = params.url
    this.gameId = params.gameId
    this.gameSessionId = params.gameSessionId
    this.sessionIdBytes = new Uint8Array(params.sessionIdBytes)
    this.label = params.label ?? 'd2gs'
    this.maxPendingBytes = params.maxPendingBytes ?? REALM_GAME_STREAM_MAX_PENDING_BYTES
    this.maxOutboundBufferBytes = params.maxOutboundBufferBytes

    this.ws.binaryType = 'arraybuffer'
    this.ws.onopen = null
    this.ws.onmessage = (ev: { readonly data: unknown }) => {
      this.handleMessage(ev.data)
    }
    this.ws.onerror = () => {
      if (this.closed) return
      const err = new ProtocolError(`WebSocket error on ${this.url}`, { proto: 'd2gs' })
      // Preserve imminent onclose code/reason when socket is still closing; terminate immediately if already closed.
      if (this.ws.readyState >= WS_READY_STATE_CLOSED) {
        this.terminate({ kind: 'error', error: err }, WS_CLOSE_NORMAL, false)
      } else {
        this.pendingSocketError = err
      }
    }
    this.ws.onclose = (ev: { readonly code?: number; readonly reason?: string }) => {
      if (this.pendingSocketError) {
        const details: string[] = []
        if (ev.code !== undefined) details.push(`code=${ev.code}`)
        if (ev.reason) details.push(`reason="${ev.reason}"`)
        const err =
          details.length > 0
            ? new ProtocolError(`${this.pendingSocketError.message} (${details.join(', ')})`, {
                proto: 'd2gs',
              })
            : this.pendingSocketError
        this.pendingSocketError = null
        this.terminate({ kind: 'error', error: err }, WS_CLOSE_NORMAL, false)
        return
      }
      this.terminate(
        {
          kind: 'remote',
          ...(ev.code !== undefined ? { code: ev.code } : {}),
          ...(ev.reason ? { reason: ev.reason } : {}),
        },
        WS_CLOSE_NORMAL,
        false,
      )
    }
  }

  static connect(options: ConnectRealmGameWsStreamOptions): Promise<RealmGameWsStream> {
    return connectRealmGameWsStream(options)
  }

  get bufferedAmount(): number {
    return this.ws.bufferedAmount ?? 0
  }

  get lastRxSeq(): number {
    return this.lastRxSeqValue
  }

  get lastTxSeq(): number {
    return this.txSeqValue
  }

  get peerAckSeq(): number {
    return this.peerAckSeqValue
  }

  get isClosed(): boolean {
    return this.closed
  }

  get lastControl(): RealmGameControlPayload | null {
    return this.lastControlValue
  }

  write(bytes: Uint8Array): void {
    if (this.closed || this.ws.readyState !== WS_READY_STATE_OPEN) {
      throw new ClosedError(this.label, `Realm game stream (${this.url}) is not open`)
    }
    if (bytes.byteLength > REALM_GAME_FRAME_MAX_PAYLOAD) {
      throw new ProtocolError(
        `Outgoing 1.13c payload exceeds max frame size ${REALM_GAME_FRAME_MAX_PAYLOAD} (got ${bytes.byteLength})`,
        { proto: 'd2gs' },
      )
    }
    const frameBytes = REALM_GAME_FRAME_HEADER_SIZE + bytes.byteLength
    if (
      this.maxOutboundBufferBytes !== undefined &&
      this.bufferedAmount + frameBytes > this.maxOutboundBufferBytes
    ) {
      throw new ProtocolError(
        `Outbound WebSocket buffer exceeded limit (${this.bufferedAmount + frameBytes} > ${this.maxOutboundBufferBytes})`,
        { proto: 'd2gs' },
      )
    }
    const candidateSeq = nextRealmGameSeq(this.txSeqValue)
    const frame = encodeRealmGameFrame({
      frameType: RealmGameFrameType.DATA,
      flags: 0,
      seq: candidateSeq,
      ackSeq: this.lastRxSeqValue,
      sessionId: this.sessionIdBytes,
      payload: bytes,
    })
    try {
      this.ws.send(frame)
    } catch (err) {
      const wrapped = err instanceof Error ? err : new ClosedError(this.label, String(err))
      this.terminate({ kind: 'error', error: wrapped }, WS_CLOSE_APP_PROTOCOL_ERROR, false)
      throw wrapped
    }
    // Commit txSeq strictly after ws.send() succeeds.
    this.txSeqValue = candidateSeq
  }

  close(codeOrReason?: number | string | CloseReason): void {
    if (this.closed) return
    const rawCode =
      typeof codeOrReason === 'number'
        ? codeOrReason
        : typeof codeOrReason === 'object' &&
            codeOrReason !== null &&
            'code' in codeOrReason &&
            typeof codeOrReason.code === 'number'
          ? codeOrReason.code
          : undefined
    const reasonText =
      typeof codeOrReason === 'string'
        ? codeOrReason
        : typeof codeOrReason === 'object' &&
            codeOrReason !== null &&
            'reason' in codeOrReason &&
            typeof codeOrReason.reason === 'string'
          ? codeOrReason.reason
          : undefined
    const reason: CloseReason =
      typeof codeOrReason === 'object' && codeOrReason !== null
        ? codeOrReason
        : typeof codeOrReason === 'number'
          ? { kind: 'local', code: codeOrReason }
          : typeof codeOrReason === 'string'
            ? { kind: 'local', reason: codeOrReason }
            : { kind: 'local' }
    const sendCloseFrame = reason.kind === 'local'
    this.terminate(
      reason,
      isValidWireCloseCode(rawCode) ? rawCode : WS_CLOSE_NORMAL,
      sendCloseFrame,
      reasonText,
    )
  }

  onData(cb: (chunk: Uint8Array) => void): () => void {
    if (this.closed) return () => {}
    let active = true
    const wrapped = (chunk: Uint8Array): void => {
      if (!active || this.closed) return
      cb(chunk)
    }
    const rawUnsub = this.dataEmitter.on(wrapped)
    const unsub = (): void => {
      if (!active) return
      active = false
      rawUnsub()
    }
    if (this.pendingQueue.length > 0 && !this.drainingPending && !this.closed) {
      this.drainingPending = true
      try {
        while (this.pendingQueue.length > 0 && !this.closed && this.dataEmitter.size > 0) {
          const chunk = this.pendingQueue.shift()!
          this.pendingBytes -= chunk.byteLength
          this.dataEmitter.emit(chunk)
        }
      } finally {
        this.drainingPending = false
      }
    }
    return unsub
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    if (this.closed) {
      cb(this.closeReason ?? { kind: 'local' })
      return () => {}
    }
    return this.closeEmitter.on(cb)
  }

  onControl(cb: (ev: RealmGameControlPayload) => void): () => void {
    if (this.closed) return () => {}
    return this.controlEmitter.on(cb)
  }

  private handleMessage(data: unknown): void {
    if (this.closed) return
    const raw = toUint8Array(data)
    if (!raw) {
      this.failProtocol(new ProtocolError('Expected binary frame on /ws/game', { proto: 'd2gs' }))
      return
    }
    let frame: RealmGameFrame
    try {
      frame = decodeRealmGameFrame(raw)
    } catch (err) {
      this.failProtocol(
        err instanceof Error ? err : new ProtocolError(String(err), { proto: 'd2gs' }),
      )
      return
    }
    if (!realmSessionIdsEqual(frame.sessionId, this.sessionIdBytes)) {
      this.failProtocol(
        new ProtocolError('Realm game frame sessionId mismatch', { proto: 'd2gs', offset: 0x0c }),
      )
      return
    }
    if (frame.frameType === RealmGameFrameType.DATA) {
      if (!isMonotonicRealmGameSeq(this.lastRxSeqValue, frame.seq)) {
        this.failProtocol(
          new ProtocolError(
            `Non-monotonic realm game DATA seq: received ${frame.seq}, lastRxSeq=${this.lastRxSeqValue}`,
            { proto: 'd2gs', offset: 0x04 },
          ),
        )
        return
      }
      this.lastRxSeqValue = frame.seq
      if (frame.ackSeq !== 0 && isMonotonicRealmGameSeq(this.peerAckSeqValue, frame.ackSeq)) {
        this.peerAckSeqValue = frame.ackSeq
      }
      if (this.dataEmitter.size === 0 || this.drainingPending) {
        if (this.pendingBytes + frame.payload.byteLength > this.maxPendingBytes) {
          this.failProtocol(
            new ProtocolError(
              `Realm game inbound pending queue overflow (> ${this.maxPendingBytes} bytes)`,
              { proto: 'd2gs' },
            ),
          )
          return
        }
        this.pendingQueue.push(frame.payload)
        this.pendingBytes += frame.payload.byteLength
      } else {
        this.dataEmitter.emit(frame.payload)
      }
      return
    }
    if (frame.frameType === RealmGameFrameType.ACK) {
      if (frame.ackSeq !== 0 && isMonotonicRealmGameSeq(this.peerAckSeqValue, frame.ackSeq)) {
        this.peerAckSeqValue = frame.ackSeq
      }
      return
    }
    if (frame.frameType === RealmGameFrameType.CONTROL) {
      const ctrl = decodeRealmGameControlPayload(frame.payload)
      if (ctrl !== null) {
        this.lastControlValue = {
          ...(this.lastControlValue ?? {}),
          ...ctrl,
        }
        this.controlEmitter.emit(this.lastControlValue)
      }
      return
    }
    if (frame.frameType === RealmGameFrameType.CLOSE) {
      const remoteReason = decodeCloseReasonPayload(frame.payload)
      this.terminate(
        {
          kind: 'remote',
          code: WS_CLOSE_NORMAL,
          ...(remoteReason !== undefined ? { reason: remoteReason } : {}),
        },
        WS_CLOSE_NORMAL,
        false,
      )
      return
    }
    this.failProtocol(
      new ProtocolError('Unexpected HELLO frame after /ws/game handshake completed', {
        proto: 'd2gs',
        offset: 0x02,
      }),
    )
  }

  private failProtocol(error: Error): void {
    this.terminate({ kind: 'error', error }, WS_CLOSE_APP_PROTOCOL_ERROR, false)
  }

  private terminate(
    reason: CloseReason,
    wireCode: number,
    sendCloseFrame: boolean,
    closeFrameText?: string,
  ): void {
    if (this.closed) return
    this.closed = true
    this.closeReason = reason
    this.pendingSocketError = null
    this.pendingQueue.length = 0
    this.pendingBytes = 0
    this.ws.onopen = null
    this.ws.onmessage = null
    this.ws.onerror = null
    this.ws.onclose = null
    if (sendCloseFrame && this.ws.readyState === WS_READY_STATE_OPEN) {
      try {
        const closePayload = closeFrameText
          ? truncateUtf8Bytes(encodeText(closeFrameText, 'utf-8'), REALM_GAME_FRAME_MAX_PAYLOAD)
          : new Uint8Array(0)
        this.ws.send(
          encodeRealmGameFrame({
            frameType: RealmGameFrameType.CLOSE,
            flags: 0,
            seq: 0,
            ackSeq: this.lastRxSeqValue,
            sessionId: this.sessionIdBytes,
            payload: closePayload,
          }),
        )
      } catch {
        // Socket may already be closing.
      }
    }
    try {
      this.ws.close(isValidWireCloseCode(wireCode) ? wireCode : WS_CLOSE_NORMAL)
    } catch {
      // Ignore close errors on an already closing socket.
    }
    this.closeEmitter.emit(reason)
    this.dataEmitter.clear()
    this.closeEmitter.clear()
  }
}

export function connectRealmGameWsStream(
  options: ConnectRealmGameWsStreamOptions,
): Promise<RealmGameWsStream> {
  return new Promise<RealmGameWsStream>((resolve, reject) => {
    let sessionIdBytes: Uint8Array
    let Ctor: RealmWebSocketCtor
    let ws: RealmWebSocketLike
    try {
      sessionIdBytes = uuidStringToBytes(options.gameSessionId)
      Ctor = options.WebSocketCtor ?? getDefaultWebSocketCtor()
      ws = new Ctor(options.url)
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }

    const clock = options.clock ?? defaultClock
    const timeoutMs = options.timeoutMs ?? 10_000
    const label = options.label ?? 'd2gs'
    const version = options.version ?? REALM_GAME_PROTOCOL_VERSION_113C

    let settled = false
    let cancelTimer: () => void = () => {}
    ws.binaryType = 'arraybuffer'

    const abort = (err: Error, closeSocket = true, wireCode = WS_CLOSE_NORMAL): void => {
      if (settled) return
      settled = true
      cancelTimer()
      ws.onopen = null
      ws.onmessage = null
      ws.onerror = null
      ws.onclose = null
      if (closeSocket) {
        try {
          ws.close(isValidWireCloseCode(wireCode) ? wireCode : WS_CLOSE_NORMAL)
        } catch {
          // ignore
        }
      }
      reject(err)
    }

    options.onCancelRegister?.((err: Error) => {
      abort(err, true, WS_CLOSE_NORMAL)
    })

    cancelTimer = clock.setTimeout(() => {
      abort(new TimeoutError(label, timeoutMs, `Realm game WS handshake (${options.url})`))
    }, timeoutMs)

    if (settled) return

    ws.onopen = () => {
      if (settled) return
      try {
        const helloFrame = encodeRealmGameHelloC2s(sessionIdBytes, {
          sessionToken: options.sessionToken,
          gameSessionId: options.gameSessionId,
          gameId: options.gameId,
          gameToken: options.gameToken,
          charName: options.charName,
          version,
        })
        ws.send(helloFrame)
      } catch (err) {
        abort(err instanceof Error ? err : new Error(String(err)))
      }
    }

    ws.onmessage = (ev: { readonly data: unknown }) => {
      if (settled) return
      const raw = toUint8Array(ev.data)
      if (!raw) {
        abort(
          new ProtocolError('Expected binary HELLO reply on /ws/game', { proto: 'd2gs' }),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }
      let frame: RealmGameFrame
      try {
        frame = decodeRealmGameFrame(raw)
      } catch (err) {
        abort(
          err instanceof Error ? err : new ProtocolError(String(err), { proto: 'd2gs' }),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }
      if (!realmSessionIdsEqual(frame.sessionId, sessionIdBytes)) {
        abort(
          new ProtocolError('Realm game HELLO reply sessionId mismatch', {
            proto: 'd2gs',
            offset: 0x0c,
          }),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }
      if (frame.frameType === RealmGameFrameType.CLOSE) {
        const msg = decodeCloseReasonPayload(frame.payload) ?? 'Server closed /ws/game during HELLO'
        abort(new ProtocolError(msg, { proto: 'd2gs', offset: 0x02 }))
        return
      }
      if (frame.frameType !== RealmGameFrameType.HELLO) {
        abort(
          new ProtocolError(
            `Expected HELLO (0x01) reply on /ws/game, got frameType=0x${frame.frameType.toString(16).padStart(2, '0')}`,
            { proto: 'd2gs', offset: 0x02 },
          ),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(decodeText(frame.payload, 'utf-8'))
      } catch (err) {
        abort(
          new ProtocolError(
            `Malformed JSON in /ws/game HELLO reply: ${err instanceof Error ? err.message : String(err)}`,
            { proto: 'd2gs' },
          ),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        abort(
          new ProtocolError('Invalid /ws/game HELLO reply payload', { proto: 'd2gs' }),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }
      const reply = parsed as Partial<RealmGameHelloS2c> & {
        readonly ok?: unknown
        readonly gameId?: unknown
        readonly code?: unknown
        readonly message?: unknown
      }
      if (reply.ok !== true) {
        const code = typeof reply.code === 'string' && reply.code ? reply.code : 'GAME_JOIN_FAILED'
        const message =
          typeof reply.message === 'string' && reply.message
            ? reply.message
            : 'Game server rejected HELLO'
        abort(new RealmApiError(code, message, 403, { endpoint: '/ws/game' }))
        return
      }
      if (
        typeof reply.gameId !== 'number' ||
        !Number.isInteger(reply.gameId) ||
        reply.gameId !== options.gameId
      ) {
        abort(
          new ProtocolError(
            `Realm game HELLO reply gameId mismatch: expected ${options.gameId}, got ${String(reply.gameId)}`,
            { proto: 'd2gs' },
          ),
          true,
          WS_CLOSE_APP_PROTOCOL_ERROR,
        )
        return
      }

      settled = true
      cancelTimer()
      const stream = new RealmGameWsStream({
        ws,
        url: options.url,
        gameId: reply.gameId,
        gameSessionId: options.gameSessionId,
        sessionIdBytes,
        label,
        ...(options.maxPendingBytes !== undefined ? { maxPendingBytes: options.maxPendingBytes } : {}),
        ...(options.maxOutboundBufferBytes !== undefined
          ? { maxOutboundBufferBytes: options.maxOutboundBufferBytes }
          : {}),
      })
      resolve(stream)
    }

    let handshakeError = false
    ws.onerror = () => {
      if (settled) return
      if (ws.readyState >= WS_READY_STATE_CLOSED) {
        abort(new ProtocolError(`WebSocket connection error to ${options.url}`, { proto: 'd2gs' }))
      } else {
        handshakeError = true
      }
    }

    ws.onclose = (ev: { readonly code?: number; readonly reason?: string }) => {
      const prefix = handshakeError ? 'WebSocket connection error' : 'WebSocket closed before HELLO completed'
      abort(
        new ProtocolError(
          `${prefix} (${options.url}, code=${String(ev.code ?? 'unknown')}${ev.reason ? `, reason="${ev.reason}"` : ''})`,
          { proto: 'd2gs' },
        ),
        false,
      )
    }
  })
}
