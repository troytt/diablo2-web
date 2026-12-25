/**
 * Bounded per-session S2C `DATA` retransmit buffer (`realm-server/s2c-retransmit-buffer.ts`).
 *
 * Maps wire u32 `DATA` sequence numbers (`1..0xFFFF_FFFF`, skipping `0` per `nextRealmGameSeq`)
 * onto monotonic 53-bit integer logical sequence numbers (`1, 2, 3, ...`) so u32 wraparound and
 * `peerAckSeq === 0` spoofing (`0xFFFF_FFFF` when only 5 frames were sent) are handled with zero
 * ambiguity.
 *
 * Strictly erasable TypeScript, zero external dependencies (Boundary Rule 13).
 */

export interface S2cRetransmitBufferOptions {
  readonly maxFrames: number
  readonly maxBytes: number
}

export interface S2cBufferedFrame {
  /** Wire u32 sequence number (`1..0xFFFF_FFFF`). */
  readonly seq: number
  /** Monotonic 53-bit logical sequence number (`>= 1`). */
  readonly logicalSeq: number
  /** Complete encoded 28-byte header + payload `/ws/game` binary frame. */
  readonly frame: Uint8Array
}

export interface S2cRetransmitAckResult {
  readonly accepted: boolean
  readonly reclaimedFrames: number
  readonly reclaimedBytes: number
}

export type S2cRetransmitSliceResult =
  | {
      readonly ok: true
      readonly logicalAck: number
      readonly frames: readonly S2cBufferedFrame[]
    }
  | {
      readonly ok: false
      readonly reason: 'FUTURE_SEQ' | 'BUFFER_OVERFLOW'
    }

const MAX_U32 = 0xffff_ffff
const HALF_U32_WINDOW = 0x7fff_ffff
const COMPACT_HEAD_THRESHOLD = 64

function assertNonNegativeInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`Invalid ${label}: expected non-negative integer, got ${String(value)}`)
  }
  return value
}

export class S2cRetransmitBuffer {
  private readonly maxFrames: number
  private readonly maxBytes: number
  private entries: S2cBufferedFrame[] = []
  private head = 0
  private bufferedBytesValue = 0
  private txLogicalValue = 0
  private txSeqValue = 0
  private peerAckLogicalValue = 0
  private peerAckSeqValue = 0
  private minResumableLogicalValue = 0

  constructor(options: S2cRetransmitBufferOptions) {
    this.maxFrames = assertNonNegativeInt(options.maxFrames, 'maxFrames')
    this.maxBytes = assertNonNegativeInt(options.maxBytes, 'maxBytes')
  }

  get size(): number {
    return this.entries.length - this.head
  }

  get bufferedBytes(): number {
    return this.bufferedBytesValue
  }

  get txSeq(): number {
    return this.txSeqValue
  }

  get txLogical(): number {
    return this.txLogicalValue
  }

  get peerAckSeq(): number {
    return this.peerAckSeqValue
  }

  get peerAckLogical(): number {
    return this.peerAckLogicalValue
  }

  get minResumableLogical(): number {
    return this.minResumableLogicalValue
  }

  /**
   * Resolves a peer-reported wire u32 `seq` (`0..0xFFFF_FFFF`) to its monotonic 53-bit logical
   * sequence number in `[0, txLogical]`, or returns `null` if invalid or in the future.
   */
  resolveLogicalSeq(candidateWireSeq: number): number | null {
    if (
      typeof candidateWireSeq !== 'number' ||
      !Number.isInteger(candidateWireSeq) ||
      candidateWireSeq < 0 ||
      candidateWireSeq > MAX_U32
    ) {
      return null
    }
    const candidate = candidateWireSeq >>> 0
    if (candidate === 0) {
      return 0
    }
    if (this.txLogicalValue === 0) {
      return null
    }
    // Wire DATA seq cycles over 1..0xFFFF_FFFF (period 0xFFFF_FFFF, skipping 0).
    const back =
      candidate <= this.txSeqValue
        ? this.txSeqValue - candidate
        : this.txSeqValue + (MAX_U32 - candidate)
    if (back > HALF_U32_WINDOW || back >= this.txLogicalValue) {
      return null
    }
    return this.txLogicalValue - back
  }

  /**
   * Records an encoded outbound S2C `DATA` frame while strictly maintaining
   * `size <= maxFrames` and `bufferedBytes <= maxBytes`.
   */
  push(frame: Uint8Array, wireSeq: number): void {
    if (
      typeof wireSeq !== 'number' ||
      !Number.isInteger(wireSeq) ||
      wireSeq < 1 ||
      wireSeq > MAX_U32
    ) {
      throw new RangeError(`Invalid wireSeq: expected integer in [1, 0xFFFF_FFFF], got ${String(wireSeq)}`)
    }
    const ownedFrame = new Uint8Array(frame)
    this.txLogicalValue += 1
    const seq = wireSeq >>> 0
    this.txSeqValue = seq

    if (
      this.maxFrames === 0 ||
      this.maxBytes === 0 ||
      ownedFrame.byteLength > this.maxBytes
    ) {
      this.entries.length = 0
      this.head = 0
      this.bufferedBytesValue = 0
      this.minResumableLogicalValue = this.txLogicalValue
      return
    }

    while (
      this.size >= this.maxFrames ||
      this.bufferedBytesValue + ownedFrame.byteLength > this.maxBytes
    ) {
      const evicted = this.shiftEntry()
      if (evicted === undefined) break
      if (evicted.logicalSeq > this.minResumableLogicalValue) {
        this.minResumableLogicalValue = evicted.logicalSeq
      }
    }

    this.entries.push({
      seq,
      logicalSeq: this.txLogicalValue,
      frame: ownedFrame,
    })
    this.bufferedBytesValue += ownedFrame.byteLength
  }

  /**
   * Advances the peer ACK watermark and reclaims all buffered frames with `logicalSeq <= logicalAck`.
   * Safely ignores `0`, duplicates, stale/out-of-order, and future sequence numbers.
   */
  acknowledge(ackSeq: number): S2cRetransmitAckResult {
    if (ackSeq === 0) {
      return { accepted: false, reclaimedFrames: 0, reclaimedBytes: 0 }
    }
    const logicalAck = this.resolveLogicalSeq(ackSeq)
    if (logicalAck === null || logicalAck <= this.peerAckLogicalValue) {
      return { accepted: false, reclaimedFrames: 0, reclaimedBytes: 0 }
    }

    this.peerAckLogicalValue = logicalAck
    this.peerAckSeqValue = ackSeq >>> 0

    let reclaimedFrames = 0
    let reclaimedBytes = 0
    while (this.head < this.entries.length) {
      const oldest = this.entries[this.head]!
      if (oldest.logicalSeq > logicalAck) break
      this.shiftEntry()
      reclaimedFrames += 1
      reclaimedBytes += oldest.frame.byteLength
    }

    if (logicalAck > this.minResumableLogicalValue) {
      this.minResumableLogicalValue = logicalAck
    }

    return { accepted: true, reclaimedFrames, reclaimedBytes }
  }

  /**
   * Returns every buffered frame strictly after `lastAckSeq` in ascending `logicalSeq` order,
   * or rejects with `FUTURE_SEQ` / `BUFFER_OVERFLOW` if gap-free replay is impossible.
   */
  getFramesAfter(lastAckSeq: number): S2cRetransmitSliceResult {
    const logicalAck = this.resolveLogicalSeq(lastAckSeq)
    if (logicalAck === null) {
      return { ok: false, reason: 'FUTURE_SEQ' }
    }
    if (logicalAck < this.minResumableLogicalValue) {
      return { ok: false, reason: 'BUFFER_OVERFLOW' }
    }

    const frames: S2cBufferedFrame[] = []
    for (let i = this.head; i < this.entries.length; i++) {
      const entry = this.entries[i]!
      if (entry.logicalSeq > logicalAck) {
        frames.push(entry)
      }
    }
    return { ok: true, logicalAck, frames }
  }

  /** Frees all retained frames immediately and compacts internal storage. */
  clear(): void {
    this.entries = []
    this.head = 0
    this.bufferedBytesValue = 0
    if (this.txLogicalValue > this.minResumableLogicalValue) {
      this.minResumableLogicalValue = this.txLogicalValue
    }
  }

  private shiftEntry(): S2cBufferedFrame | undefined {
    if (this.head >= this.entries.length) return undefined
    const entry = this.entries[this.head]!
    this.head += 1
    this.bufferedBytesValue -= entry.frame.byteLength
    if (this.bufferedBytesValue < 0) {
      this.bufferedBytesValue = 0
    }
    if (this.head >= this.entries.length) {
      this.entries.length = 0
      this.head = 0
    } else if (this.head >= COMPACT_HEAD_THRESHOLD && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head)
      this.head = 0
    }
    return entry
  }
}
