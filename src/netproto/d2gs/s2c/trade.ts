/**
 * D2GS S->C Trade & Button Action Packet Decoders (1.13c).
 * Verified against D2Client.dll:
 * - 0x77 ButtonActions (2B, 0x6fb5f930 -> 0x6fb09ed0, jump table 0x6fb0a520 for 0x00..0x15)
 * - 0x78 TradePartnerInfo (21B, 0x6fb5bfd0: caches partner name [max 15B+NUL] & GUID only)
 * - 0x79 GoldInTrade (6B, 0x6fb5bfb0)
 * - 0x92 RemoveUnitItems (6B, 0x6fb5e230 -> 0x6fb34c60)
 */

import { ByteReader } from '../../core/byte-reader.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { requirePacketLength } from './packet-length.ts'

/** 0x77 ButtonActions (2B, D2Client.dll 0x6fb5f930 -> 0x6fb09ed0) */
export function decode0x77ButtonActions(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x77 ButtonActions', 2)
  return {
    type: 'Trade',
    source: 0x77,
    action: pkt[1]!,
  }
}

/**
 * 0x78 TradePartnerInfo (21B, D2Client.dll 0x6fb5bfd0):
 * copies `pkt[1..16]`, forces NUL at byte 15 (`mov BYTE PTR [esp+0x13], 0` at `0x6fb5c026`),
 * stores Unicode partner name at `0x6fbcfed8`, and stores `u32LE @17` partner GUID at `0x6fbc77e4`.
 * Does NOT open the trade window or touch any trade session/accept flags.
 */
export function decode0x78TradePartnerInfo(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x78 TradePartnerInfo', 21)
  const r = new ByteReader(pkt)
  r.u8() // 0x78
  const partnerName = r.fixedCString(15)
  r.u8() // 16th byte unconditionally overwritten with NUL (0x6fb5c026)
  const partnerId = r.u32LE()
  return {
    type: 'Trade',
    source: 0x78,
    action: 0x78,
    partnerId,
    partnerName,
  }
}

/** Backward-compatible alias for {@link decode0x78TradePartnerInfo}. */
export const decode0x78TradeAccepted = decode0x78TradePartnerInfo

/** 0x79 GoldInTrade (6B, D2Client.dll 0x6fb5bfb0) */
export function decode0x79GoldInTrade(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x79 GoldInTrade', 6)
  const r = new ByteReader(pkt)
  r.u8() // 0x79
  const bySelf = r.u8()
  const gold = r.u32LE()
  return {
    type: 'Trade',
    source: 0x79,
    action: 0x7900 | bySelf,
    gold,
  }
}

/**
 * 0x92 RemoveUnitItems (6B, D2Client.dll 0x6fb5e230 -> 0x6fb34c60):
 * looks up unit `(u8 unitType @1, u32 unitId @2)` via `0x6fb54e20` across any unit type `0..5`
 * and walks `pUnit->pInventory` (`[unit+0x60]`), removing all equipped items (`nodePage === 3`) and
 * active inventory charms (`nodePage === 1` with `D2Common.#11057` `0x6fd787d0 !== 0`), then
 * refreshes the unit (`0x6fb32fe0`). Has nothing to do with the trade window.
 */
export function decode0x92RemoveUnitItems(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x92 RemoveUnitItems', 6)
  const r = new ByteReader(pkt)
  r.u8() // 0x92
  const rawUnitType = r.u8()
  const id = r.u32LE()
  return {
    type: 'ProtocolSync',
    opcode: 0x92,
    byteLength: 6,
    unit: { rawUnitType, id },
  }
}

/** Backward-compatible alias for {@link decode0x92RemoveUnitItems}. */
export const decode0x92RemoveObjectTrade = decode0x92RemoveUnitItems
