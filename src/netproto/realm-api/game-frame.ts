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
  type RealmGameResumeEvent,
  type RealmGameResumeHelloC2s,
  type RealmSessionResumeConfig,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from './types.ts'

export const REALM_GAME_FRAME_MAGIC = 0xd2
export const REALM_GAME_FRAME_VERSION = 0x01
export const REALM_GAME_FRAME_HEADER_SIZE = 28
export const REALM_GAME_FRAME_SESSION_ID_SIZE = 16
export const REALM_GAME_FRAME_MAX_PAYLOAD = 65_536
export const REALM_GAME_FRAME_FLAG_RESUME = 0x01
export const REALM_GAME_FLAG_RESUME = REALM_GAME_FRAME_FLAG_RESUME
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
const WS_CLOSE_GOING_AWAY = 1001
const WS_CLOSE_APP_UNAUTHENTICATED = 4001
const WS_CLOSE_APP_PROTOCOL_ERROR = 4002
const WS_CLOSE_APP_RESUME_EXPIRED = 4008
const WS_CLOSE_APP_RESUME_BUFFER_OVERFLOW = 4009
const WS_READY_STATE_OPEN = 1
const WS_READY_STATE_CLOSED = 3
const MAX_UUID_ERROR_PREVIEW = 48

const DEFAULT_ACK_THRESHOLD_FRAMES = 16
const DEFAULT_ACK_THRESHOLD_BYTES = 32_768
const DEFAULT_ACK_INTERVAL_MS = 1_000
const DEFAULT_RESUME_MAX_ATTEMPTS = 3
const DEFAULT_RESUME_RETRY_DELAYS_MS: readonly number[] = [200, 500, 1_000]
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000
const MAX_PENDING_OUTBOUND_WHILE_RESUMING_CHUNKS = 64
const MAX_PENDING_OUTBOUND_WHILE_RESUMING_BYTES = 65_536

function isRetryableDropCode(code: number | undefined): boolean {
  return (
    code === undefined ||
    code === 1001 ||
    code === 1005 ||
    code === 1006 ||
    code === 1012 ||
    code === 1013
  )
}

function mapResumeErrorToCloseCode(code: string): number {
  switch (code) {
    case 'RESUME_BUFFER_OVERFLOW':
      return WS_CLOSE_APP_RESUME_BUFFER_OVERFLOW
    case 'RESUME_EXPIRED':
      return WS_CLOSE_APP_RESUME_EXPIRED
    case 'RESUME_INVALID':
    case 'UNAUTHENTICATED':
    case 'SESSION_EXPIRED':
    case 'ACCOUNT_BANNED':
    case 'FORBIDDEN':
      return WS_CLOSE_APP_UNAUTHENTICATED
    case 'PROTOCOL_ERROR':
    case 'BAD_REQUEST':
    case 'GAME_VERSION_MISMATCH':
      return WS_CLOSE_APP_PROTOCOL_ERROR
    case 'SERVER_FULL':
    case 'SERVER_DOWN':
      return WS_CLOSE_GOING_AWAY
    default:
      return WS_CLOSE_APP_UNAUTHENTICATED
  }
}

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

export interface EncodeRealmGameHelloS2cOptions {
  readonly flags?: number | undefined
  readonly ackSeq?: number | undefined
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

export function encodeRealmGameResumeHelloC2s(
  sessionId: Uint8Array,
  hello: RealmGameResumeHelloC2s,
): Uint8Array {
  return encodeRealmGameFrame({
    frameType: RealmGameFrameType.HELLO,
    flags: REALM_GAME_FRAME_FLAG_RESUME,
    seq: 0,
    ackSeq: hello.lastAckSeq >>> 0,
    sessionId,
    payload: encodeText(JSON.stringify(hello), 'utf-8'),
  })
}

export function encodeRealmGameHelloS2c(
  sessionId: Uint8Array,
  reply: RealmGameHelloS2c,
  opts?: EncodeRealmGameHelloS2cOptions,
): Uint8Array {
  return encodeRealmGameFrame({
    frameType: RealmGameFrameType.HELLO,
    flags: opts?.flags ?? 0,
    seq: 0,
    ackSeq: opts?.ackSeq !== undefined ? opts.ackSeq >>> 0 : 0,
    sessionId,
    payload: encodeText(JSON.stringify(reply), 'utf-8'),
  })
}

export function encodeRealmGameAckC2s(sessionId: Uint8Array, ackSeq: number): Uint8Array {
  return encodeRealmGameFrame({
    frameType: RealmGameFrameType.ACK,
    flags: 0,
    seq: 0,
    ackSeq: ackSeq >>> 0,
    sessionId,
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

export interface RealmGameResumeCredentials {
  readonly sessionToken: string
  readonly charName: string
  readonly version: number
  readonly WebSocketCtor: RealmWebSocketCtor
}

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
  readonly sessionResume?: RealmSessionResumeConfig | undefined
  readonly autoResumeEnabled?: boolean | undefined
  readonly ackThresholdFrames?: number | undefined
  readonly ackThresholdBytes?: number | undefined
  readonly ackIntervalMs?: number | undefined
  /** Internal cancellation registration hook so flow teardown aborts in-flight handshakes immediately. */
  readonly onCancelRegister?: ((cancel: (err: Error) => void) => void) | undefined
}

export class RealmGameWsStream implements ByteStream {
  readonly label: string
  readonly url: string
  readonly gameId: number
  readonly gameSessionId: string
  private ws: RealmWebSocketLike
  private readonly sessionIdBytes: Uint8Array
  private readonly clock: Clock
  private readonly maxPendingBytes: number
  private readonly maxOutboundBufferBytes: number | undefined
  private readonly handshakeTimeoutMs: number
  private readonly ackThresholdFrames: number
  private readonly ackThresholdBytes: number
  private readonly ackIntervalMs: number
  private readonly resumeMaxAttempts: number
  private readonly resumeRetryDelaysMs: readonly number[]
  private readonly resumeCredentials: RealmGameResumeCredentials | null
  private readonly dataEmitter = new TypedEmitter<Uint8Array>()
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private readonly controlEmitter = new TypedEmitter<RealmGameControlPayload>()
  private readonly resumeEmitter = new TypedEmitter<RealmGameResumeEvent>()
  private lastControlValue: RealmGameControlPayload | null = null
  private readonly pendingQueue: Uint8Array[] = []
  private pendingBytes = 0
  private drainingPending = false
  private txSeqValue = 0
  private lastRxSeqValue = 0
  private peerAckSeqValue = 0
  private lastAckedRxSeqValue = 0
  private unackedRxCount = 0
  private unackedRxBytes = 0
  private cancelAckTimer: (() => void) | null = null
  private resumeTokenValue: string | null
  private resumeGraceMsValue: number
  private autoResumeEnabledValue: boolean
  private resuming = false
  private resumeGeneration = 0
  private pendingDropReason: CloseReason | null = null
  private cancelResumeBackoffTimer: (() => void) | null = null
  private cancelResumeAttempt: (() => void) | null = null
  private readonly pendingOutboundWhileResuming: Uint8Array[] = []
  private pendingOutboundWhileResumingBytes = 0
  private flushingOutbound = false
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
    readonly clock?: Clock | undefined
    readonly maxPendingBytes?: number | undefined
    readonly maxOutboundBufferBytes?: number | undefined
    readonly resumeToken?: string | null | undefined
    readonly resumeGraceMs?: number | undefined
    readonly resumeCredentials?: RealmGameResumeCredentials | undefined
    readonly sessionResume?: RealmSessionResumeConfig | undefined
    readonly autoResumeEnabled?: boolean | undefined
    readonly handshakeTimeoutMs?: number | undefined
    readonly ackThresholdFrames?: number | undefined
    readonly ackThresholdBytes?: number | undefined
    readonly ackIntervalMs?: number | undefined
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
    this.clock = params.clock ?? defaultClock
    this.maxPendingBytes = params.maxPendingBytes ?? REALM_GAME_STREAM_MAX_PENDING_BYTES
    this.maxOutboundBufferBytes = params.maxOutboundBufferBytes
    this.handshakeTimeoutMs = params.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS

    const resumeCfg = params.sessionResume
    const rawAckFrames = params.ackThresholdFrames ?? resumeCfg?.ackThresholdFrames
    const rawAckBytes = params.ackThresholdBytes ?? resumeCfg?.ackThresholdBytes
    const rawAckInterval = params.ackIntervalMs ?? resumeCfg?.ackIntervalMs
    this.ackThresholdFrames =
      typeof rawAckFrames === 'number' && Number.isFinite(rawAckFrames) && rawAckFrames >= 0
        ? Math.floor(rawAckFrames)
        : DEFAULT_ACK_THRESHOLD_FRAMES
    this.ackThresholdBytes =
      typeof rawAckBytes === 'number' && Number.isFinite(rawAckBytes) && rawAckBytes >= 0
        ? Math.floor(rawAckBytes)
        : DEFAULT_ACK_THRESHOLD_BYTES
    this.ackIntervalMs =
      typeof rawAckInterval === 'number' && Number.isFinite(rawAckInterval) && rawAckInterval >= 0
        ? Math.floor(rawAckInterval)
        : DEFAULT_ACK_INTERVAL_MS

    const rawMaxAttempts = resumeCfg?.maxAttempts
    this.resumeMaxAttempts =
      typeof rawMaxAttempts === 'number' && Number.isFinite(rawMaxAttempts) && rawMaxAttempts >= 0
        ? Math.floor(rawMaxAttempts)
        : DEFAULT_RESUME_MAX_ATTEMPTS
    this.resumeRetryDelaysMs =
      resumeCfg?.retryDelaysMs !== undefined
        ? [...resumeCfg.retryDelaysMs]
        : DEFAULT_RESUME_RETRY_DELAYS_MS

    this.resumeTokenValue =
      typeof params.resumeToken === 'string' && params.resumeToken.length > 0
        ? params.resumeToken
        : null
    this.resumeGraceMsValue =
      typeof params.resumeGraceMs === 'number' &&
      Number.isFinite(params.resumeGraceMs) &&
      params.resumeGraceMs > 0
        ? Math.floor(params.resumeGraceMs)
        : 0
    this.resumeCredentials = params.resumeCredentials ?? null
    this.autoResumeEnabledValue =
      params.autoResumeEnabled !== undefined
        ? params.autoResumeEnabled
        : resumeCfg?.enabled !== false

    this.attachLiveSocketHandlers(this.ws)
  }

  static connect(options: ConnectRealmGameWsStreamOptions): Promise<RealmGameWsStream> {
    return connectRealmGameWsStream(options)
  }

  get bufferedAmount(): number {
    return (this.resuming ? 0 : (this.ws.bufferedAmount ?? 0)) + this.pendingOutboundWhileResumingBytes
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

  get lastAckedRxSeq(): number {
    return this.lastAckedRxSeqValue
  }

  get isClosed(): boolean {
    return this.closed
  }

  get lastControl(): RealmGameControlPayload | null {
    return this.lastControlValue
  }

  get resumeToken(): string | null {
    return this.resumeTokenValue
  }

  get resumeGraceMs(): number {
    return this.resumeGraceMsValue
  }

  get isResuming(): boolean {
    return this.resuming
  }

  setAutoResumeEnabled(enabled: boolean): void {
    this.autoResumeEnabledValue = enabled
    if (!enabled && this.resuming && !this.closed) {
      const dropReason = this.pendingDropReason ?? { kind: 'local', reason: 'Resume cancelled' }
      this.cancelInFlightResume()
      this.resuming = false
      this.pendingDropReason = null
      this.pendingOutboundWhileResuming.length = 0
      this.pendingOutboundWhileResumingBytes = 0
      this.terminate(dropReason, WS_CLOSE_NORMAL, false)
    }
  }

  sendAck(): boolean {
    if (
      this.closed ||
      this.resuming ||
      this.ws.readyState !== WS_READY_STATE_OPEN ||
      this.lastRxSeqValue === 0 ||
      this.lastRxSeqValue === this.lastAckedRxSeqValue
    ) {
      return false
    }
    if (
      this.maxOutboundBufferBytes !== undefined &&
      this.bufferedAmount + REALM_GAME_FRAME_HEADER_SIZE > this.maxOutboundBufferBytes
    ) {
      return false
    }
    const ackSeq = this.lastRxSeqValue
    const frame = encodeRealmGameAckC2s(this.sessionIdBytes, ackSeq)
    const prevLastAcked = this.lastAckedRxSeqValue
    const prevUnackedCount = this.unackedRxCount
    const prevUnackedBytes = this.unackedRxBytes
    this.lastAckedRxSeqValue = ackSeq
    this.unackedRxCount = 0
    this.unackedRxBytes = 0
    this.clearAckTimer()
    try {
      this.ws.send(frame)
    } catch {
      if (!this.closed && this.lastAckedRxSeqValue === ackSeq) {
        this.lastAckedRxSeqValue = prevLastAcked
        this.unackedRxCount = prevUnackedCount
        this.unackedRxBytes = prevUnackedBytes
      }
      return false
    }
    return true
  }

  write(bytes: Uint8Array): void {
    if (this.closed) {
      throw new ClosedError(this.label, `Realm game stream (${this.url}) is not open`)
    }
    if (bytes.byteLength > REALM_GAME_FRAME_MAX_PAYLOAD) {
      throw new ProtocolError(
        `Outgoing 1.13c payload exceeds max frame size ${REALM_GAME_FRAME_MAX_PAYLOAD} (got ${bytes.byteLength})`,
        { proto: 'd2gs' },
      )
    }
    if (this.resuming || this.flushingOutbound || this.pendingOutboundWhileResuming.length > 0) {
      if (
        this.pendingOutboundWhileResuming.length >= MAX_PENDING_OUTBOUND_WHILE_RESUMING_CHUNKS ||
        this.pendingOutboundWhileResumingBytes + bytes.byteLength >
          MAX_PENDING_OUTBOUND_WHILE_RESUMING_BYTES
      ) {
        const err = new ProtocolError(
          `Outbound queue overflow while resuming /ws/game (${this.pendingOutboundWhileResuming.length} chunks, ${this.pendingOutboundWhileResumingBytes + bytes.byteLength} bytes)`,
          { proto: 'd2gs' },
        )
        this.failProtocol(err)
        throw err
      }
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      this.pendingOutboundWhileResuming.push(copy)
      this.pendingOutboundWhileResumingBytes += copy.byteLength
      return
    }
    this.writeToOpenSocket(bytes)
  }

  private writeToOpenSocket(bytes: Uint8Array): void {
    if (this.closed || this.ws.readyState !== WS_READY_STATE_OPEN) {
      throw new ClosedError(this.label, `Realm game stream (${this.url}) is not open`)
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
    const prevTxSeq = this.txSeqValue
    const candidateSeq = nextRealmGameSeq(prevTxSeq)
    const sentAckSeq = this.lastRxSeqValue
    const frame = encodeRealmGameFrame({
      frameType: RealmGameFrameType.DATA,
      flags: 0,
      seq: candidateSeq,
      ackSeq: sentAckSeq,
      sessionId: this.sessionIdBytes,
      payload: bytes,
    })
    // Advance txSeq and piggybacked ACK watermark before ws.send() so synchronous re-entrant
    // sends/receives inside mocks observe accurate watermarks; roll back txSeq if send throws.
    this.txSeqValue = candidateSeq
    if (sentAckSeq !== 0) {
      this.lastAckedRxSeqValue = sentAckSeq
      this.unackedRxCount = 0
      this.unackedRxBytes = 0
      this.clearAckTimer()
    }
    try {
      this.ws.send(frame)
    } catch (err) {
      if (this.txSeqValue === candidateSeq) {
        this.txSeqValue = prevTxSeq
      }
      const wrapped = err instanceof Error ? err : new ClosedError(this.label, String(err))
      this.terminate({ kind: 'error', error: wrapped }, WS_CLOSE_APP_PROTOCOL_ERROR, false)
      throw wrapped
    }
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

  onResume(cb: (ev: RealmGameResumeEvent) => void): () => void {
    if (this.closed) return () => {}
    return this.resumeEmitter.on(cb)
  }

  private attachLiveSocketHandlers(socket: RealmWebSocketLike): void {
    socket.binaryType = 'arraybuffer'
    socket.onopen = null
    socket.onmessage = (ev: { readonly data: unknown }) => {
      if (this.ws !== socket || this.closed || this.resuming) return
      this.handleMessage(ev.data)
    }
    socket.onerror = () => {
      if (this.ws !== socket || this.closed || this.resuming) return
      const err = new ProtocolError(`WebSocket error on ${this.url}`, { proto: 'd2gs' })
      // Preserve imminent onclose code/reason when socket is still closing; handle immediately if already closed.
      if (socket.readyState >= WS_READY_STATE_CLOSED) {
        const reason: CloseReason = { kind: 'error', error: err }
        if (this.canAttemptAutoResume(undefined)) {
          this.startAutoResume(reason)
          return
        }
        this.terminate(reason, WS_CLOSE_NORMAL, false)
      } else {
        this.pendingSocketError = err
      }
    }
    socket.onclose = (ev: { readonly code?: number; readonly reason?: string }) => {
      if (this.ws !== socket || this.closed || this.resuming) return
      let reason: CloseReason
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
        reason = { kind: 'error', error: err }
      } else {
        reason = {
          kind: 'remote',
          ...(ev.code !== undefined ? { code: ev.code } : {}),
          ...(ev.reason ? { reason: ev.reason } : {}),
        }
      }
      if (this.canAttemptAutoResume(ev.code)) {
        this.startAutoResume(reason)
        return
      }
      this.terminate(reason, WS_CLOSE_NORMAL, false)
    }
  }

  private canAttemptAutoResume(closeCode: number | undefined): boolean {
    if (this.closed || this.resuming) return false
    if (!this.autoResumeEnabledValue) return false
    if (this.resumeTokenValue === null) return false
    if (this.resumeCredentials === null) return false
    if (this.resumeMaxAttempts <= 0) return false
    return isRetryableDropCode(closeCode)
  }

  private clearAckTimer(): void {
    if (this.cancelAckTimer !== null) {
      const cancel = this.cancelAckTimer
      this.cancelAckTimer = null
      cancel()
    }
  }

  private cancelInFlightResume(): void {
    this.resumeGeneration++
    if (this.cancelResumeBackoffTimer !== null) {
      const cancel = this.cancelResumeBackoffTimer
      this.cancelResumeBackoffTimer = null
      cancel()
    }
    if (this.cancelResumeAttempt !== null) {
      const cancel = this.cancelResumeAttempt
      this.cancelResumeAttempt = null
      cancel()
    }
  }

  private flushPendingOutboundWhileResuming(): void {
    if (this.flushingOutbound || this.closed || this.resuming) return
    if (this.pendingOutboundWhileResuming.length === 0) return
    this.flushingOutbound = true
    try {
      while (!this.closed && !this.resuming && this.pendingOutboundWhileResuming.length > 0) {
        const payload = this.pendingOutboundWhileResuming.shift()!
        this.pendingOutboundWhileResumingBytes -= payload.byteLength
        try {
          this.writeToOpenSocket(payload)
        } catch (err) {
          if (!this.closed) {
            this.failProtocol(
              err instanceof Error ? err : new ProtocolError(String(err), { proto: 'd2gs' }),
            )
          }
          break
        }
      }
    } finally {
      this.flushingOutbound = false
    }
  }

  private finishResumeFailure(
    attempt: number,
    code: string | undefined,
    message: string,
    closeReason: CloseReason,
    wireCode: number = WS_CLOSE_NORMAL,
  ): void {
    if (this.closed) return
    const lastAckSeq = this.lastRxSeqValue
    this.cancelInFlightResume()
    this.resuming = false
    this.pendingDropReason = null
    this.pendingOutboundWhileResuming.length = 0
    this.pendingOutboundWhileResumingBytes = 0
    this.resumeEmitter.emit({
      kind: 'failed',
      attempt,
      lastAckSeq,
      ...(code !== undefined ? { code } : {}),
      message,
    })
    if (!this.closed) {
      this.terminate(closeReason, wireCode, false)
    }
  }

  private startAutoResume(originalDropReason: CloseReason): void {
    const deadWs = this.ws
    deadWs.onopen = null
    deadWs.onmessage = null
    deadWs.onerror = null
    deadWs.onclose = null

    this.resuming = true
    this.pendingDropReason = originalDropReason
    this.pendingSocketError = null
    this.unackedRxCount = 0
    this.unackedRxBytes = 0
    this.clearAckTimer()

    const gen = ++this.resumeGeneration
    const dropStartMs = this.clock.now()
    const graceDeadlineMs =
      this.resumeGraceMsValue > 0 ? dropStartMs + this.resumeGraceMsValue : Number.POSITIVE_INFINITY

    const scheduleAttempt = (attempt: number): void => {
      if (this.closed || !this.resuming || gen !== this.resumeGeneration) return
      const delays = this.resumeRetryDelaysMs
      const rawDelay = delays.length > 0 ? delays[Math.min(attempt - 1, delays.length - 1)]! : 0
      const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? rawDelay : 0

      if (this.clock.now() + delayMs >= graceDeadlineMs) {
        this.finishResumeFailure(
          attempt,
          'RESUME_EXPIRED',
          'Session resume grace window elapsed before reconnect attempt',
          originalDropReason,
        )
        return
      }

      this.resumeEmitter.emit({
        kind: 'reconnecting',
        attempt,
        lastAckSeq: this.lastRxSeqValue,
      })
      if (this.closed || !this.resuming || gen !== this.resumeGeneration) return

      this.cancelResumeBackoffTimer = this.clock.setTimeout(() => {
        this.cancelResumeBackoffTimer = null
        runAttempt(attempt)
      }, delayMs)
    }

    const runAttempt = (attempt: number): void => {
      if (this.closed || !this.resuming || gen !== this.resumeGeneration) return
      const token = this.resumeTokenValue
      const creds = this.resumeCredentials
      if (!token || !creds) {
        this.finishResumeFailure(
          attempt,
          'RESUME_INVALID',
          'Missing resume credentials or token',
          originalDropReason,
        )
        return
      }

      const remainingGraceMs = graceDeadlineMs - this.clock.now()
      if (remainingGraceMs <= 0) {
        this.finishResumeFailure(
          attempt,
          'RESUME_EXPIRED',
          'Session resume grace window elapsed',
          originalDropReason,
        )
        return
      }
      const attemptTimeoutMs = Math.min(this.handshakeTimeoutMs, remainingGraceMs)

      let nextWs: RealmWebSocketLike
      try {
        nextWs = new creds.WebSocketCtor(this.url)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (attempt < this.resumeMaxAttempts) {
          scheduleAttempt(attempt + 1)
        } else {
          this.finishResumeFailure(attempt, undefined, msg, originalDropReason)
        }
        return
      }

      let settled = false
      let attemptError = false
      let cancelAttemptTimer: (() => void) | null = null

      const detachNextWs = (): void => {
        nextWs.onopen = null
        nextWs.onmessage = null
        nextWs.onerror = null
        nextWs.onclose = null
      }

      const closeNextWsQuietly = (code = WS_CLOSE_NORMAL): void => {
        try {
          nextWs.close(isValidWireCloseCode(code) ? code : WS_CLOSE_NORMAL)
        } catch {
          // ignore
        }
      }

      const clearAttemptResources = (): void => {
        if (cancelAttemptTimer !== null) {
          const cancel = cancelAttemptTimer
          cancelAttemptTimer = null
          cancel()
        }
        if (this.cancelResumeAttempt === cancelCurrentAttempt) {
          this.cancelResumeAttempt = null
        }
      }

      const cancelCurrentAttempt = (): void => {
        if (settled) return
        settled = true
        clearAttemptResources()
        detachNextWs()
        closeNextWsQuietly(WS_CLOSE_NORMAL)
      }

      this.cancelResumeAttempt = cancelCurrentAttempt

      const failAttemptTransient = (reasonMsg: string, closeSocket = true): void => {
        if (settled) return
        settled = true
        clearAttemptResources()
        detachNextWs()
        if (closeSocket) closeNextWsQuietly(WS_CLOSE_NORMAL)
        if (this.closed || !this.resuming || gen !== this.resumeGeneration) return
        if (attempt < this.resumeMaxAttempts) {
          scheduleAttempt(attempt + 1)
        } else {
          this.finishResumeFailure(attempt, undefined, reasonMsg, originalDropReason)
        }
      }

      const failAttemptTerminal = (code: string, message: string, closeWireCode: number): void => {
        if (settled) return
        settled = true
        clearAttemptResources()
        detachNextWs()
        closeNextWsQuietly(closeWireCode)
        if (this.closed || !this.resuming || gen !== this.resumeGeneration) return
        const terminalReason: CloseReason = {
          kind: 'remote',
          code: closeWireCode,
          reason: `${code}: ${message}`,
        }
        this.finishResumeFailure(attempt, code, message, terminalReason, closeWireCode)
      }

      nextWs.binaryType = 'arraybuffer'

      cancelAttemptTimer = this.clock.setTimeout(() => {
        cancelAttemptTimer = null
        failAttemptTransient(
          `Resume HELLO attempt ${attempt} timed out after ${attemptTimeoutMs}ms`,
          true,
        )
      }, attemptTimeoutMs)

      if (settled) return

      nextWs.onmessage = (ev: { readonly data: unknown }) => {
        if (settled || this.closed || !this.resuming || gen !== this.resumeGeneration) return
        const raw = toUint8Array(ev.data)
        if (!raw) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            'Expected binary HELLO reply on /ws/game resume',
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        let frame: RealmGameFrame
        try {
          frame = decodeRealmGameFrame(raw)
        } catch (err) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            err instanceof Error ? err.message : String(err),
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        if (!realmSessionIdsEqual(frame.sessionId, this.sessionIdBytes)) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            'Realm game resume HELLO reply sessionId mismatch',
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        if (frame.frameType === RealmGameFrameType.CLOSE) {
          const msg =
            decodeCloseReasonPayload(frame.payload) ??
            'Server closed /ws/game during resume HELLO'
          failAttemptTerminal('RESUME_EXPIRED', msg, WS_CLOSE_APP_RESUME_EXPIRED)
          return
        }
        if (frame.frameType !== RealmGameFrameType.HELLO) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            `Expected HELLO (0x01) reply on /ws/game resume, got frameType=0x${frame.frameType.toString(16).padStart(2, '0')}`,
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(decodeText(frame.payload, 'utf-8'))
        } catch (err) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            `Malformed JSON in /ws/game resume HELLO reply: ${err instanceof Error ? err.message : String(err)}`,
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            'Invalid /ws/game resume HELLO reply payload',
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        const reply = parsed as Partial<RealmGameHelloS2c> & {
          readonly ok?: unknown
          readonly gameId?: unknown
          readonly resumed?: unknown
          readonly resumeToken?: unknown
          readonly resumeGraceMs?: unknown
          readonly serverAckSeq?: unknown
          readonly code?: unknown
          readonly message?: unknown
        }
        if (reply.ok !== true) {
          const code = typeof reply.code === 'string' && reply.code ? reply.code : 'RESUME_INVALID'
          const message =
            typeof reply.message === 'string' && reply.message
              ? reply.message
              : 'Game server rejected resume HELLO'
          failAttemptTerminal(code, message, mapResumeErrorToCloseCode(code))
          return
        }
        if (
          typeof reply.gameId !== 'number' ||
          !Number.isInteger(reply.gameId) ||
          reply.gameId !== this.gameId
        ) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            `Realm game resume HELLO reply gameId mismatch: expected ${this.gameId}, got ${String(reply.gameId)}`,
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }
        if (reply.resumed !== true) {
          failAttemptTerminal(
            'PROTOCOL_ERROR',
            'Realm game resume HELLO reply missing resumed=true',
            WS_CLOSE_APP_PROTOCOL_ERROR,
          )
          return
        }

        // Synchronous zero-microtask rebind so back-to-back replayed S2C DATA frames
        // arriving in the same TCP read or synchronous mock dispatch are never dropped.
        settled = true
        clearAttemptResources()
        this.resumeTokenValue =
          typeof reply.resumeToken === 'string' && reply.resumeToken.length > 0
            ? reply.resumeToken
            : null
        if (
          typeof reply.resumeGraceMs === 'number' &&
          Number.isFinite(reply.resumeGraceMs) &&
          reply.resumeGraceMs >= 0
        ) {
          this.resumeGraceMsValue = Math.floor(reply.resumeGraceMs)
        }
        if (frame.ackSeq !== 0 && isMonotonicRealmGameSeq(this.peerAckSeqValue, frame.ackSeq)) {
          this.peerAckSeqValue = frame.ackSeq
        } else if (
          typeof reply.serverAckSeq === 'number' &&
          Number.isInteger(reply.serverAckSeq) &&
          reply.serverAckSeq > 0 &&
          isMonotonicRealmGameSeq(this.peerAckSeqValue, reply.serverAckSeq)
        ) {
          this.peerAckSeqValue = reply.serverAckSeq
        }
        const ackedSeqAtResume = this.lastRxSeqValue
        this.lastAckedRxSeqValue = ackedSeqAtResume
        this.unackedRxCount = 0
        this.unackedRxBytes = 0
        this.clearAckTimer()
        this.pendingDropReason = null
        this.pendingSocketError = null
        this.ws = nextWs
        this.resuming = false
        this.attachLiveSocketHandlers(nextWs)

        this.resumeEmitter.emit({
          kind: 'resumed',
          attempt,
          lastAckSeq: ackedSeqAtResume,
        })

        this.flushPendingOutboundWhileResuming()
      }

      nextWs.onerror = () => {
        if (settled) return
        if (nextWs.readyState >= WS_READY_STATE_CLOSED) {
          failAttemptTransient(`WebSocket error during resume attempt ${attempt}`, false)
        } else {
          attemptError = true
        }
      }

      nextWs.onclose = (ev: { readonly code?: number; readonly reason?: string }) => {
        if (settled) return
        const detail = `code=${String(ev.code ?? 'unknown')}${ev.reason ? `, reason="${ev.reason}"` : ''}`
        if (ev.code === WS_CLOSE_APP_RESUME_BUFFER_OVERFLOW) {
          failAttemptTerminal(
            'RESUME_BUFFER_OVERFLOW',
            ev.reason || 'Server closed resume connection with buffer overflow',
            WS_CLOSE_APP_RESUME_BUFFER_OVERFLOW,
          )
          return
        }
        if (ev.code === WS_CLOSE_APP_RESUME_EXPIRED) {
          failAttemptTerminal(
            'RESUME_EXPIRED',
            ev.reason || 'Server closed resume connection with session expired',
            WS_CLOSE_APP_RESUME_EXPIRED,
          )
          return
        }
        if (
          ev.code === WS_CLOSE_APP_UNAUTHENTICATED ||
          ev.code === WS_CLOSE_APP_PROTOCOL_ERROR ||
          ev.code === 1003 ||
          ev.code === 1008 ||
          ev.code === 1009
        ) {
          const code =
            ev.code === WS_CLOSE_APP_UNAUTHENTICATED ? 'RESUME_INVALID' : 'PROTOCOL_ERROR'
          failAttemptTerminal(code, ev.reason || `Server rejected resume (${detail})`, ev.code)
          return
        }
        const prefix = attemptError
          ? `WebSocket error during resume attempt ${attempt}`
          : `WebSocket closed before resume HELLO completed (attempt ${attempt})`
        failAttemptTransient(`${prefix} (${detail})`, false)
      }

      nextWs.onopen = () => {
        if (settled || this.closed || !this.resuming || gen !== this.resumeGeneration) return
        try {
          const resumeHelloFrame = encodeRealmGameResumeHelloC2s(this.sessionIdBytes, {
            sessionToken: creds.sessionToken,
            gameSessionId: this.gameSessionId,
            gameId: this.gameId,
            charName: creds.charName,
            version: creds.version,
            resumeToken: token,
            lastAckSeq: this.lastRxSeqValue,
          })
          nextWs.send(resumeHelloFrame)
        } catch (err) {
          failAttemptTransient(err instanceof Error ? err.message : String(err), true)
        }
      }
    }

    scheduleAttempt(1)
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
      this.unackedRxCount++
      this.unackedRxBytes += frame.payload.byteLength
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
      // After delivery (a synchronous listener write may already have piggybacked this ACK),
      // flush explicit 0x03 ACK on watermark threshold or arm lazy interval timer.
      if (!this.closed && !this.resuming && this.lastRxSeqValue !== this.lastAckedRxSeqValue) {
        if (
          (this.ackThresholdFrames > 0 && this.unackedRxCount >= this.ackThresholdFrames) ||
          (this.ackThresholdBytes > 0 && this.unackedRxBytes >= this.ackThresholdBytes)
        ) {
          this.sendAck()
        } else if (this.ackIntervalMs > 0 && this.cancelAckTimer === null) {
          this.cancelAckTimer = this.clock.setTimeout(() => {
            this.cancelAckTimer = null
            this.sendAck()
          }, this.ackIntervalMs)
        }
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
    const wasResuming = this.resuming
    this.closed = true
    this.resuming = false
    this.closeReason = reason
    this.pendingDropReason = null
    this.pendingSocketError = null
    this.cancelInFlightResume()
    this.clearAckTimer()
    this.unackedRxCount = 0
    this.unackedRxBytes = 0
    this.pendingQueue.length = 0
    this.pendingBytes = 0
    this.pendingOutboundWhileResuming.length = 0
    this.pendingOutboundWhileResumingBytes = 0
    this.ws.onopen = null
    this.ws.onmessage = null
    this.ws.onerror = null
    this.ws.onclose = null
    if (sendCloseFrame && !wasResuming && this.ws.readyState === WS_READY_STATE_OPEN) {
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
    this.controlEmitter.clear()
    this.resumeEmitter.clear()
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
        readonly resumeToken?: unknown
        readonly resumeGraceMs?: unknown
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

      const resumeToken =
        typeof reply.resumeToken === 'string' && reply.resumeToken.length > 0
          ? reply.resumeToken
          : null
      const resumeGraceMs =
        typeof reply.resumeGraceMs === 'number' &&
        Number.isFinite(reply.resumeGraceMs) &&
        reply.resumeGraceMs > 0
          ? Math.floor(reply.resumeGraceMs)
          : 0

      settled = true
      cancelTimer()
      const stream = new RealmGameWsStream({
        ws,
        url: options.url,
        gameId: reply.gameId,
        gameSessionId: options.gameSessionId,
        sessionIdBytes,
        label,
        clock,
        handshakeTimeoutMs: timeoutMs,
        resumeToken,
        resumeGraceMs,
        resumeCredentials: {
          sessionToken: options.sessionToken,
          charName: options.charName,
          version,
          WebSocketCtor: Ctor,
        },
        ...(options.sessionResume !== undefined ? { sessionResume: options.sessionResume } : {}),
        ...(options.autoResumeEnabled !== undefined
          ? { autoResumeEnabled: options.autoResumeEnabled }
          : {}),
        ...(options.ackThresholdFrames !== undefined
          ? { ackThresholdFrames: options.ackThresholdFrames }
          : {}),
        ...(options.ackThresholdBytes !== undefined
          ? { ackThresholdBytes: options.ackThresholdBytes }
          : {}),
        ...(options.ackIntervalMs !== undefined ? { ackIntervalMs: options.ackIntervalMs } : {}),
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
