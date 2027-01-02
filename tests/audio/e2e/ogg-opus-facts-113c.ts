/**
 * Pure repository-path, SHA-256, and RFC 3533 / RFC 7845 Ogg Opus container helpers shared by
 * `tests/audio/e2e/webaudio-fake.ts` and `tests/audio/e2e/harness-113c.ts`.
 *
 * Kept separate from `harness-113c.ts` so `webaudio-fake.ts` (and unit tests importing it) do not
 * transitively import `loadProductModule`'s allowlisted dynamic `import()`.
 */

import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Repository (worktree) root: `tests/audio/e2e/` → three levels up. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function fourCc(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Independent Ogg / Opus container reader (RFC 3533 + RFC 7845) — used to MEASURE chunk bitrates
// (PROJECT.md D1: Opus audio-packet bits ÷ duration, per OpusHead channel count) and durations.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const OGG_CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let r = i << 24
    for (let k = 0; k < 8; k += 1) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
    t[i] = r >>> 0
  }
  return t
})()

export function oggCrc(bytes: Uint8Array, start: number, end: number, crcAt: number): number {
  let crc = 0
  for (let i = start; i < end; i += 1) {
    const b = i >= crcAt && i < crcAt + 4 ? 0 : bytes[i]!
    crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ b) & 0xff]!) >>> 0
  }
  return crc >>> 0
}

export interface OggOpusFacts {
  readonly bytes: number
  readonly pages: number
  readonly serials: number
  readonly channels: number
  readonly preSkip: number
  readonly inputSampleRate: number
  readonly audioPackets: number
  /** Sum of Opus audio packet sizes (OpusHead / OpusTags and Ogg framing excluded). */
  readonly audioPacketBytes: number
  /** Size of every Opus audio packet, in stream order. */
  readonly audioPacketSizes: readonly number[]
  /** 48 kHz samples carried by every audio packet (RFC 6716 §3.1 TOC + frame count). */
  readonly audioPacketSamples48k: readonly number[]
  readonly finalGranule: number
  /** (final granule − pre-skip) / 48000. */
  readonly decodedSeconds: number
  readonly eos: boolean
}

/** Frame duration in 1/10 ms for TOC configs 0..31 (RFC 6716 §3.1 Table 2). */
const OPUS_FRAME_TENTHS_MS: readonly number[] = [
  100, 200, 400, 600, 100, 200, 400, 600, 100, 200, 400, 600, // SILK NB / MB / WB
  100, 200, 100, 200, // Hybrid SWB / FB
  25, 50, 100, 200, 25, 50, 100, 200, 25, 50, 100, 200, 25, 50, 100, 200, // CELT NB / WB / SWB / FB
]

/** Samples at 48 kHz carried by ONE Opus packet (RFC 6716 §3.1: TOC config + code 0/1/2/3). Throws on malformed packets. */
export function opusPacketSamples48k(p: Uint8Array, what: string): number {
  if (p.length < 1) throw new Error(`${what}: empty Opus packet`)
  const toc = p[0]!
  const tenths = OPUS_FRAME_TENTHS_MS[toc >> 3]!
  const code = toc & 3
  let frames: number
  if (code === 0) frames = 1
  else if (code === 1 || code === 2) frames = 2
  else {
    if (p.length < 2) throw new Error(`${what}: code-3 Opus packet without a frame-count byte`)
    frames = p[1]! & 0x3f
    if (frames === 0) throw new Error(`${what}: code-3 Opus packet with 0 frames`)
  }
  if (frames * tenths > 1200) throw new Error(`${what}: Opus packet longer than 120 ms`)
  return (frames * tenths * 48) / 10
}

/**
 * Strictly parses ONE complete Ogg Opus logical stream occupying all of `bytes`: every page has
 * the `OggS` capture pattern, version 0, a valid CRC-32 and the same serial; first packet is
 * `OpusHead` (version 1), second `OpusTags`; the last page has the EOS flag. Throws on any violation.
 */
export function oggOpusFacts(bytes: Uint8Array, what: string): OggOpusFacts {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  let pages = 0
  const serials = new Set<number>()
  const packets: number[] = []
  const samples: number[] = []
  let current = 0
  let open = false
  let firstPacket: Uint8Array | null = null
  let secondPacket: Uint8Array | null = null
  let packetBuf: number[] = []
  let finalGranule = 0
  let eos = false
  while (at < bytes.length) {
    if (at + 27 > bytes.length || fourCc(bytes, at) !== 'OggS') throw new Error(`${what}: no OggS page at ${String(at)}`)
    if (bytes[at + 4] !== 0) throw new Error(`${what}: Ogg version ${String(bytes[at + 4])}`)
    if (eos) throw new Error(`${what}: data after the EOS page`)
    const headerType = bytes[at + 5]!
    const granuleLo = dv.getUint32(at + 6, true)
    const granuleHi = dv.getInt32(at + 10, true)
    const serial = dv.getUint32(at + 14, true)
    const nseg = bytes[at + 26]!
    const bodyStart = at + 27 + nseg
    if (bodyStart > bytes.length) throw new Error(`${what}: truncated segment table at ${String(at)}`)
    let bodyLen = 0
    for (let i = 0; i < nseg; i += 1) bodyLen += bytes[at + 27 + i]!
    const end = bodyStart + bodyLen
    if (end > bytes.length) throw new Error(`${what}: truncated page body at ${String(at)}`)
    const crc = dv.getUint32(at + 22, true)
    if (oggCrc(bytes, at, end, at + 22) !== crc) throw new Error(`${what}: bad Ogg CRC on page ${String(pages)}`)
    serials.add(serial)
    if ((headerType & 1) === 0 && open && packetBuf.length > 0) throw new Error(`${what}: missing continuation flag`)
    let off = bodyStart
    for (let i = 0; i < nseg; i += 1) {
      const lace = bytes[at + 27 + i]!
      for (let k = 0; k < lace; k += 1) packetBuf.push(bytes[off + k]!)
      off += lace
      current += lace
      open = true
      if (lace < 255) {
        const p = Uint8Array.from(packetBuf)
        if (firstPacket === null) firstPacket = p
        else if (secondPacket === null) secondPacket = p
        else {
          packets.push(p.length)
          samples.push(opusPacketSamples48k(p, `${what} packet ${String(packets.length)}`))
        }
        packetBuf = []
        current = 0
        open = false
      }
    }
    if (granuleHi !== -1 || granuleLo !== 0xffffffff) finalGranule = granuleHi * 0x1_0000_0000 + granuleLo
    if (headerType & 4) eos = true
    pages += 1
    at = end
  }
  if (serials.size !== 1) throw new Error(`${what}: ${String(serials.size)} logical streams (expected exactly 1)`)
  if (firstPacket === null || firstPacket.length < 19 || String.fromCharCode(...firstPacket.subarray(0, 8)) !== 'OpusHead') throw new Error(`${what}: first packet is not OpusHead`)
  if (firstPacket[8] !== 1) throw new Error(`${what}: OpusHead version ${String(firstPacket[8])}`)
  if (secondPacket === null || String.fromCharCode(...secondPacket.subarray(0, 8)) !== 'OpusTags') throw new Error(`${what}: second packet is not OpusTags`)
  if (!eos) throw new Error(`${what}: last page lacks the EOS flag`)
  if (current !== 0 || open) throw new Error(`${what}: unterminated packet at end of stream`)
  const head = new DataView(firstPacket.buffer, firstPacket.byteOffset, firstPacket.byteLength)
  const preSkip = head.getUint16(10, true)
  return {
    bytes: bytes.length,
    pages,
    serials: serials.size,
    channels: firstPacket[9]!,
    preSkip,
    inputSampleRate: head.getUint32(12, true),
    audioPackets: packets.length,
    audioPacketBytes: packets.reduce((a, b) => a + b, 0),
    audioPacketSizes: packets,
    audioPacketSamples48k: samples,
    finalGranule,
    decodedSeconds: (finalGranule - preSkip) / 48_000,
    eos,
  }
}
