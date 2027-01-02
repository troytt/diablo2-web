/**
 * Little-endian byte stream reader with fail-fast ProtocolError on out-of-bounds reads.
 */

import { ProtocolError, type ProtocolConnectionKind } from './errors.ts'
import {
  defaultTextCodec,
  resolveTextCodec,
  type SupportedTextEncoding,
  type TextCodec,
} from './text-codec.ts'

export class ByteReader {
  private readonly buf: Uint8Array
  private pos: number
  private readonly conn: ProtocolConnectionKind
  private readonly packetId: number | null

  constructor(
    buf: Uint8Array,
    offset = 0,
    conn: ProtocolConnectionKind = 'unknown',
    packetId: number | null = null,
  ) {
    this.buf = buf
    this.pos = offset
    this.conn = conn
    this.packetId = packetId
  }

  get offset(): number {
    return this.pos
  }

  get length(): number {
    return this.buf.length
  }

  get remaining(): number {
    return this.buf.length - this.pos
  }

  private ensure(needed: number, field = 'bytes', includeLen = false): void {
    if (needed < 0 || this.pos + needed > this.buf.length) {
      const label = includeLen ? `${field}(${needed})` : field
      throw new ProtocolError(
        this.conn,
        this.packetId,
        this.pos,
        `Truncated read of ${label}: needed ${needed}B at offset ${this.pos}, only ${this.remaining}B remaining (total ${this.buf.length}B)`,
        this.buf,
      )
    }
  }

  peekU8(lookahead = 0): number {
    this.ensure(lookahead + 1, 'peekU8')
    return this.buf[this.pos + lookahead]!
  }

  u8(): number {
    this.ensure(1, 'u8')
    const v = this.buf[this.pos]!
    this.pos += 1
    return v
  }

  i8(): number {
    this.ensure(1, 'i8')
    const v = (this.buf[this.pos]! << 24) >> 24
    this.pos += 1
    return v
  }

  u16(): number {
    this.ensure(2, 'u16')
    const p = this.pos
    const v = this.buf[p]! | (this.buf[p + 1]! << 8)
    this.pos = p + 2
    return v
  }

  u16LE(): number {
    return this.u16()
  }

  u16BE(): number {
    this.ensure(2, 'u16BE')
    const p = this.pos
    const v = (this.buf[p]! << 8) | this.buf[p + 1]!
    this.pos = p + 2
    return v
  }

  i16(): number {
    this.ensure(2, 'i16')
    const p = this.pos
    const v = ((this.buf[p]! | (this.buf[p + 1]! << 8)) << 16) >> 16
    this.pos = p + 2
    return v
  }

  i16LE(): number {
    return this.i16()
  }

  u32(): number {
    this.ensure(4, 'u32')
    const p = this.pos
    const b = this.buf
    const v = (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0
    this.pos = p + 4
    return v
  }

  u32LE(): number {
    return this.u32()
  }

  i32(): number {
    this.ensure(4, 'i32')
    const p = this.pos
    const b = this.buf
    const v = (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) | 0
    this.pos = p + 4
    return v
  }

  i32LE(): number {
    return this.i32()
  }

  u64BigInt(): bigint {
    this.ensure(8, 'u64')
    const p = this.pos
    const b = this.buf
    const lo = BigInt((b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0)
    const hi = BigInt((b[p + 4]! | (b[p + 5]! << 8) | (b[p + 6]! << 16) | (b[p + 7]! << 24)) >>> 0)
    this.pos = p + 8
    return (hi << 32n) | lo
  }

  bytes(len: number): Uint8Array {
    this.ensure(len, 'bytes', true)
    const out = this.buf.slice(this.pos, this.pos + len)
    this.pos += len
    return out
  }

  rest(): Uint8Array {
    return this.bytes(this.remaining)
  }

  skip(len: number): void {
    this.ensure(len, 'skip', true)
    this.pos += len
  }

  cstring(codecOrEncoding: TextCodec | SupportedTextEncoding = defaultTextCodec): string {
    const codec = resolveTextCodec(codecOrEncoding)
    const start = this.pos
    while (this.pos < this.buf.length && this.buf[this.pos] !== 0) {
      this.pos += 1
    }
    if (this.pos >= this.buf.length) {
      throw new ProtocolError(
        this.conn,
        this.packetId,
        start,
        `Unterminated cstring starting at offset ${start} (length ${this.buf.length})`,
        this.buf,
      )
    }
    const slice = this.buf.subarray(start, this.pos)
    this.pos += 1
    return codec.decode(slice)
  }

  cString(codecOrEncoding: TextCodec | SupportedTextEncoding = defaultTextCodec): string {
    return this.cstring(codecOrEncoding)
  }

  /**
   * Reads a whole NUL-terminated string (the cursor moves past its NUL) but keeps at most `bufSize - 1` bytes,
   * like Storm #501 SStrCopy(dest, src, bufSize) (`lea ebp,[dest+max-1]`) copying it into a `bufSize` buffer.
   */
  cStringBounded(bufSize: number, codecOrEncoding: TextCodec | SupportedTextEncoding = defaultTextCodec): string {
    const codec = resolveTextCodec(codecOrEncoding)
    const start = this.pos
    this.cstring(codec)
    const len = this.pos - 1 - start
    return codec.decode(this.buf.subarray(start, start + Math.min(len, bufSize - 1)))
  }

  fixedString(
    len: number,
    codecOrEncoding: TextCodec | SupportedTextEncoding = defaultTextCodec,
  ): string {
    const codec = resolveTextCodec(codecOrEncoding)
    this.ensure(len, 'fixedString', true)
    const raw = this.buf.subarray(this.pos, this.pos + len)
    this.pos += len
    let end = 0
    while (end < raw.length && raw[end] !== 0) {
      end += 1
    }
    return codec.decode(raw.subarray(0, end))
  }

  fixedCString(
    len: number,
    codecOrEncoding: TextCodec | SupportedTextEncoding = defaultTextCodec,
  ): string {
    return this.fixedString(len, codecOrEncoding)
  }
}
