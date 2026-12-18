/**
 * D2GS S->C Waypoint Menu & Portal Packet Decoders (1.13c).
 * Verified against D2Client.dll:
 * - 0x60 TownPortalState (7B, 0x6fb5d2f0)
 * - 0x63 WaypointMenu (21B, 0x6fb5f8b0)
 * - 0x82 PortalOwnership (29B, 0x6fb5d160)
 */

import { ByteReader } from '../../core/byte-reader.ts'
import { ByteWriter } from '../../core/byte-writer.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { requirePacketLength } from './packet-length.ts'

/**
 * Encode S2C 0x63 WaypointMenu (21B), the exact inverse of `decode0x63WaypointMenu`:
 * - [0] u8 = 0x63
 * - [1..4] u32LE = waypoint object unit id
 * - [5..6] u16LE = per-difficulty waypoint struct header (`02 01`, as in the `.d2s` `WS` block)
 * - [7..20] 14 bytes = waypoint bitmask, bit i = waypoint index i (0..38, Acts 1..5)
 */
export function encode0x63WaypointMenu(ev: {
  readonly unitId: number
  readonly open: readonly number[]
  readonly header?: number | undefined
  readonly rawMaskBytes?: Uint8Array | undefined
}): Uint8Array {
  const w = new ByteWriter(21)
  w.u8(0x63)
  w.u32LE(ev.unitId >>> 0)
  w.u16LE((ev.header ?? 0x0102) & 0xffff)
  if (ev.rawMaskBytes && ev.rawMaskBytes.byteLength >= 14) {
    w.bytes(ev.rawMaskBytes.subarray(0, 14))
    return w.toUint8Array()
  }
  const mask = new Uint8Array(14)
  for (const wp of ev.open) {
    if (!Number.isInteger(wp) || wp < 0 || wp > 38) {
      throw new Error(`encode0x63WaypointMenu: invalid waypoint index ${wp} (expected 0..38)`)
    }
    mask[wp >>> 3]! |= 1 << (wp & 7)
  }
  w.bytes(mask)
  return w.toUint8Array()
}

/**
 * 0x63 WaypointMenu (21B, D2Client.dll 0x6fb5f8b0 -> 0x6fb5aa20 -> D2Common.#10979 0x6fdb7d60):
 * - `[1..4]`  u32LE waypoint object unitId
 * - `[5..6]`  u16LE header (`0x0102` keeps 14B mask; `0x0000` / `0x0101` zeroes all 16B; any other value
 *             triggers assert 0x113 in native -> flagged `headerValid: false` and dropped safely in L3)
 * - `[7..20]` 14B waypoint bitmask (bits 0..38); on every valid header `D2Common.#10979` at `0x6fdb7dcb`
 *             unconditionally executes `word[1] |= 0x0001` (Rogue Encampment waypoint 0 always unlocked).
 */
export function decode0x63WaypointMenu(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x63 WaypointMenu', 21)
  const r = new ByteReader(pkt)
  r.u8() // 0x63
  const unitId = r.u32LE()
  const header = r.u16LE()
  const rawMaskBytes = r.bytes(14).slice()
  const isKeep = header === 0x0102
  const isReset = header === 0x0000 || header === 0x0101
  const headerValid = isKeep || isReset
  const open: number[] = []
  if (headerValid) {
    const effectiveMask = isKeep ? rawMaskBytes.slice() : new Uint8Array(14)
    // D2Common.#10979 (0x6fdb7dcb..0x6fdb7dd9, data @ 0x6fde9c58: wordIdx=1, mask=0x0001):
    // always unlock Rogue Encampment (waypoint bit 0).
    effectiveMask[0] = (effectiveMask[0] ?? 0) | 0x01
    for (let i = 0; i < 39; i++) {
      const byteIdx = i >>> 3
      const bitIdx = i & 7
      if (((effectiveMask[byteIdx] ?? 0) & (1 << bitIdx)) !== 0) {
        open.push(i)
      }
    }
  }
  return {
    type: 'WaypointMenu',
    unitId,
    open,
    header,
    headerValid,
    rawMaskBytes,
  }
}

/** 0x60 TownPortalState (7B, D2Client.dll 0x6fb5d2f0 -> 0x6fad47a0) */
export function decode0x60TownPortalState(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x60 TownPortalState', 7)
  const r = new ByteReader(pkt)
  r.u8() // 0x60
  const flags = r.u8()
  const areaId = r.u8()
  const localId = r.u32LE()
  return {
    type: 'Portal',
    source: 0x60,
    portalId: localId,
    areaId,
    localId,
    flags,
  }
}

/**
 * 0x82 PortalOwnership (29B, D2Client.dll 0x6fb5d160):
 * copies `ownerName` (`16B@5`, `Storm.#501(..., 0x10)` max 15 chars + NUL) to `localId` (`u32@21`)
 * and — when `remoteId` (`u32@25`) !== `0xFFFFFFFF` — to `remoteId` and owner roster (`+0x3C/+0x40`).
 * Carries no `areaId` or `flags` on the wire (must not synthesize `areaId: 0`).
 */
export function decode0x82PortalOwnership(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x82 PortalOwnership', 29)
  const r = new ByteReader(pkt)
  r.u8() // 0x82
  const ownerId = r.u32LE()
  const ownerName = r.fixedCString(15)
  r.u8() // 16th byte NUL-terminated by Storm.#501 (SStrCopy(..., 0x10))
  const localId = r.u32LE()
  const remoteId = r.u32LE()
  return {
    type: 'Portal',
    source: 0x82,
    portalId: localId,
    ownerId,
    ownerName,
    localId,
    remoteId,
  }
}

