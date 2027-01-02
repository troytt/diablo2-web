/**
 * Packet capture hook (`PacketTap`) and `.d2cap` JSONL wire capture serializer/parser.
 */

export type PacketConn = 'bnet' | 'realm' | 'game' | 'ts'
export type PacketDirection = 'c2s' | 's2c'

export interface PacketTapEntry {
  readonly t: number
  readonly conn: PacketConn
  readonly dir: PacketDirection
  /** Raw wire or framed packet bytes. */
  readonly raw: Uint8Array
  /** Optional packet opcode. */
  readonly packetId?: number | undefined
  /** Optional symbolic packet name. */
  readonly packetName?: string | undefined
  /** Optional decoded packet object or summary. */
  readonly decoded?: unknown
  /** True if `raw` is a raw stream chunk rather than a split logical packet. */
  readonly isRawStreamChunk?: boolean | undefined
}

export interface PacketTap {
  record(entry: PacketTapEntry): void
}

export interface D2CapHeader {
  readonly format: 'd2cap-v1'
  readonly createdAt: string
  readonly server: string
  readonly account?: string | undefined
  readonly character?: string | undefined
  readonly scenario?: string | undefined
}

export interface D2CapRecord {
  readonly t: number
  readonly conn: PacketConn
  readonly dir: PacketDirection
  readonly hex: string
  readonly packetId?: number | undefined
  readonly packetName?: string | undefined
  readonly stream?: boolean | undefined
}

const HEX_BYTE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0'),
)

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += HEX_BYTE[bytes[i]!]!
  }
  return out
}

const HEX_NIBBLE_LUT = new Int8Array(128).fill(-1)
for (let i = 0; i < 10; i++) HEX_NIBBLE_LUT[48 + i] = i
for (let i = 0; i < 6; i++) {
  HEX_NIBBLE_LUT[65 + i] = 10 + i
  HEX_NIBBLE_LUT[97 + i] = 10 + i
}

/**
 * Decodes `hex` directly into `out`, returning the number of bytes written.
 * Throws if `out.byteLength` is smaller than the decoded byte count or if `hex` is invalid.
 */
export function hexToBytesInto(hex: string, out: Uint8Array): number {
  const len = hex.length
  if ((len & 1) === 0) {
    const half = len >>> 1
    if (out.byteLength < half) {
      throw new RangeError(`hexToBytesInto destination too small: need ${half}, got ${out.byteLength}`)
    }
    let ok = true
    for (let i = 0, j = 0; i < half; i++, j += 2) {
      const c0 = hex.charCodeAt(j)
      const c1 = hex.charCodeAt(j + 1)
      if ((c0 | c1) >= 128) {
        ok = false
        break
      }
      const hi = HEX_NIBBLE_LUT[c0]!
      const lo = HEX_NIBBLE_LUT[c1]!
      if ((hi | lo) < 0) {
        ok = false
        break
      }
      out[i] = (hi << 4) | lo
    }
    if (ok) return half
  }
  const clean = hex.trim().replace(/\s+/g, '')
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid hex string length ${clean.length}`)
  }
  const byteLen = clean.length / 2
  if (out.byteLength < byteLen) {
    throw new RangeError(`hexToBytesInto destination too small: need ${byteLen}, got ${out.byteLength}`)
  }
  for (let i = 0; i < byteLen; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) {
      throw new Error(`Invalid hex byte at offset ${i * 2}`)
    }
    out[i] = byte
  }
  return byteLen
}

export function hexToBytes(hex: string): Uint8Array {
  const len = hex.length
  if ((len & 1) === 0) {
    const half = len >>> 1
    const out = new Uint8Array(half)
    let ok = true
    for (let i = 0, j = 0; i < half; i++, j += 2) {
      const c0 = hex.charCodeAt(j)
      const c1 = hex.charCodeAt(j + 1)
      if ((c0 | c1) >= 128) {
        ok = false
        break
      }
      const hi = HEX_NIBBLE_LUT[c0]!
      const lo = HEX_NIBBLE_LUT[c1]!
      if ((hi | lo) < 0) {
        ok = false
        break
      }
      out[i] = (hi << 4) | lo
    }
    if (ok) return out
  }
  const clean = hex.trim().replace(/\s+/g, '')
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid hex string length ${clean.length}`)
  }
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) {
      throw new Error(`Invalid hex byte at offset ${i * 2}`)
    }
    out[i] = byte
  }
  return out
}

export function formatD2CapHeader(header: D2CapHeader): string {
  return JSON.stringify(header)
}

export function formatD2CapEntry(entry: PacketTapEntry): string {
  const rec: D2CapRecord = {
    t: entry.t,
    conn: entry.conn,
    dir: entry.dir,
    hex: bytesToHex(entry.raw),
    ...(entry.packetId !== undefined ? { packetId: entry.packetId } : {}),
    ...(entry.packetName !== undefined ? { packetName: entry.packetName } : {}),
    ...(entry.isRawStreamChunk ? { stream: true } : {}),
  }
  return JSON.stringify(rec)
}

export interface RecentS2cPacketSummary {
  readonly seq: number
  readonly t: number
  readonly packetId: number
  readonly len: number
  readonly hex: string
}

/**
 * Extracts the most recent `limit` framed `game` S->C packets from a `PacketTapEntry` list
 * for disconnect / stream-desync diagnostics (`opcode` + `hex` truncated to `maxPacketHexBytes`).
 */
export function summarizeRecentGameS2cPackets(
  entries: readonly PacketTapEntry[],
  limit = 64,
  maxPacketHexBytes = 48,
): RecentS2cPacketSummary[] {
  if (limit <= 0 || entries.length === 0) return []
  const picked: Array<{ readonly entry: PacketTapEntry; readonly seq: number }> = []
  let s2cSeq = 0
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    if (e.conn !== 'game' || e.dir !== 's2c' || e.isRawStreamChunk) continue
    s2cSeq++
    picked.push({ entry: e, seq: s2cSeq })
  }
  const slice = picked.slice(-limit)
  return slice.map(({ entry, seq }) => {
    const raw = entry.raw
    const pid = entry.packetId ?? (raw.byteLength > 0 ? raw[0]! : 0)
    const head = raw.byteLength > maxPacketHexBytes ? raw.subarray(0, maxPacketHexBytes) : raw
    const hex = bytesToHex(head) + (raw.byteLength > maxPacketHexBytes ? '…' : '')
    return {
      seq,
      t: entry.t,
      packetId: pid,
      len: raw.byteLength,
      hex,
    }
  })
}

export function formatRecentS2cPacketSummaries(items: readonly RecentS2cPacketSummary[]): string {
  if (items.length === 0) return '(none)'
  return items
    .map(
      (p) =>
        `#${p.seq} 0x${p.packetId.toString(16).padStart(2, '0')}(${p.len}B):${p.hex}`,
    )
    .join(', ')
}

export class InMemoryPacketTap implements PacketTap {
  private readonly ring: Array<PacketTapEntry | undefined> = []
  private readonly maxEntries: number
  private writeIdx = 0
  private count = 0
  private cachedEntries: PacketTapEntry[] | null = null

  constructor(maxEntries = 10_000) {
    this.maxEntries = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : 10_000
  }

  get size(): number {
    return this.count
  }

  get entries(): PacketTapEntry[] {
    if (this.cachedEntries === null) {
      this.cachedEntries = this.toArray()
    }
    return this.cachedEntries
  }

  toArray(): PacketTapEntry[] {
    if (this.count === 0) return []
    const out = new Array<PacketTapEntry>(this.count)
    if (this.count < this.maxEntries || this.writeIdx === 0) {
      for (let i = 0; i < this.count; i++) {
        out[i] = this.ring[i]!
      }
    } else {
      const firstLen = this.maxEntries - this.writeIdx
      for (let i = 0; i < firstLen; i++) {
        out[i] = this.ring[this.writeIdx + i]!
      }
      for (let i = 0; i < this.writeIdx; i++) {
        out[firstLen + i] = this.ring[i]!
      }
    }
    return out
  }

  record(entry: PacketTapEntry): void {
    if (this.maxEntries <= 0) return
    if (this.ring.length < this.maxEntries) {
      this.ring.push(entry)
      this.count = this.ring.length
      this.writeIdx = this.count === this.maxEntries ? 0 : this.count
    } else {
      this.ring[this.writeIdx] = entry
      const next = this.writeIdx + 1
      this.writeIdx = next === this.maxEntries ? 0 : next
      this.count = this.maxEntries
    }
    this.cachedEntries = null
  }

  clear(): void {
    this.ring.length = 0
    this.writeIdx = 0
    this.count = 0
    this.cachedEntries = null
  }

  recentGameS2cPackets(limit = 64, maxPacketHexBytes = 48): RecentS2cPacketSummary[] {
    return summarizeRecentGameS2cPackets(this.entries, limit, maxPacketHexBytes)
  }

  formatRecentGameS2cSummary(limit = 64, maxPacketHexBytes = 48): string {
    return formatRecentS2cPacketSummaries(this.recentGameS2cPackets(limit, maxPacketHexBytes))
  }

  toD2CapJsonl(header: D2CapHeader): string {
    const lines = [formatD2CapHeader(header)]
    for (const e of this.entries) {
      lines.push(formatD2CapEntry(e))
    }
    return lines.join('\n') + '\n'
  }
}

function normalizePacketConnSlow(rawConn: string): PacketConn {
  const connNorm = rawConn.toLowerCase()
  return connNorm === 'd2gs' || connNorm === 'game'
    ? 'game'
    : connNorm === 'mcp' || connNorm === 'realm'
      ? 'realm'
      : 'bnet'
}

export function parseD2CapJsonl(jsonlText: string): {
  readonly header: D2CapHeader | null
  readonly records: D2CapRecord[]
} {
  let header: D2CapHeader | null = null
  const records: D2CapRecord[] = []
  const textLen = jsonlText.length
  let pos = 0
  let lineIdx = 0

  while (pos < textLen) {
    let nl = jsonlText.indexOf('\n', pos)
    if (nl === -1) nl = textLen
    const end = nl > pos && jsonlText.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    const line = jsonlText.slice(pos, end).trim()
    pos = nl + 1
    if (line.length === 0 || line.charCodeAt(0) === 35) continue
    const parsed = JSON.parse(line) as Record<string, unknown>
    if (lineIdx++ === 0 && parsed.format === 'd2cap-v1') {
      header = parsed as unknown as D2CapHeader
      continue
    }
    const rawConn = typeof parsed.conn === 'string' ? parsed.conn : typeof parsed.channel === 'string' ? parsed.channel : undefined
    const rawDir = typeof parsed.dir === 'string' ? (parsed.dir === 's2c' || parsed.dir === 'c2s' ? parsed.dir : parsed.dir.toLowerCase()) : undefined
    const rawT = typeof parsed.t === 'number' ? parsed.t : typeof parsed.ts === 'number' ? parsed.ts : 0
    if (typeof parsed.hex === 'string' && rawConn !== undefined && (rawDir === 's2c' || rawDir === 'c2s')) {
      const conn: PacketConn =
        rawConn === 'game' || rawConn === 'd2gs'
          ? 'game'
          : rawConn === 'realm' || rawConn === 'mcp'
            ? 'realm'
            : rawConn === 'bnet' || rawConn === 'ts'
              ? 'bnet'
              : normalizePacketConnSlow(rawConn)
      const rec: {
        t: number
        conn: PacketConn
        dir: PacketDirection
        hex: string
        packetId?: number
        packetName?: string
        stream?: boolean
      } = { t: rawT, conn, dir: rawDir, hex: parsed.hex }
      if (typeof parsed.packetId === 'number') rec.packetId = parsed.packetId
      if (typeof parsed.packetName === 'string') rec.packetName = parsed.packetName
      if (typeof parsed.stream === 'boolean') rec.stream = parsed.stream
      records.push(rec)
    }
  }

  return { header, records }
}

export type PacketTapConn = PacketConn
export type PacketTapDir = PacketDirection
export { InMemoryPacketTap as MemoryPacketTap }

