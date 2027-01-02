/**
 * D2GS S->C Item Packet Decoders (0x9C World Item & 0x9D Owned Item, plus 0x3F/0x42/0x47/0x48/0x7C/0x7D).
 * Verified against D2Client.dll 0x6fb5e080 (0x9C), 0x6fb5e870 (0x9D), and D2Common.11145 (0x6fd7c470).
 */

import { ByteReader } from '../../core/byte-reader.ts'
import { wireUnitTypeId, type ItemDataTables } from '../../domain/ids.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { decodeD2gsItemPacket } from '../items/item-bitstream.ts'
import { resolveItemContainer } from '../items/item-types.ts'
import { requirePacketLength, unitLookupMiss } from './packet-length.ts'

/** 0x9C ItemActionWorld & 0x9D ItemActionOwned */
export function decode0x9C0x9DItemAction(pkt: Uint8Array, tables: ItemDataTables): ServerEvent {
  const item = decodeD2gsItemPacket(pkt, tables)
  const container = resolveItemContainer(item.opcode, item.action, item.ownerType, item.location, item.storePage)
  const at =
    item.location === 3 || item.location === 5
      ? { x: item.x, y: item.y }
      : undefined
  return {
    type: 'ItemEvent',
    action: item.action,
    item,
    itemId: item.itemId,
    container,
    at,
  }
}

/**
 * 0x3F AssignCursorItem (8B, D2Client.dll 0x6fb5f910 -> 0x6fb36a40):
 * `[0x3F, u8 icon, u32LE itemId, u16LE skillId]`.
 */
export function decode0x3FAssignCursorItem(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x3F AssignCursorItem', 8)
  const r = new ByteReader(pkt)
  r.u8() // 0x3F
  const icon = r.u8()
  const itemId = r.u32LE()
  const skillId = r.u16LE()
  return {
    type: 'CursorItemAssign',
    icon,
    itemId,
    skillId,
  }
}

/** 0x42 ClearCursor (6B, D2Client.dll 0x6fb5db70 -> 0x6fb32f50). */
export function decode0x42ClearCursor(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x42 ClearCursor', 6)
  const r = new ByteReader(pkt)
  r.u8() // 0x42
  // D2Client 0x6fb32f50 looks the unit up with the raw type byte (no mask); outside 0..5 it fails (#1656).
  const unitType = wireUnitTypeId(r.u8())
  if (unitType === undefined) return unitLookupMiss(pkt)
  const id = r.u32LE()
  return {
    type: 'CursorClear',
    unitType,
    id,
  }
}

function decodeRefreshUnitItems(pkt: Uint8Array, opcode: 0x47 | 0x48, label: string): ServerEvent {
  requirePacketLength(pkt, label, 11)
  const r = new ByteReader(pkt)
  r.u8() // opcode
  // D2Client 0x6fb5e2c9 (0x47) / 0x6fb5e279 (0x48): reads u8@1 as raw unitType and u32LE@3 as host unitId;
  // bytes @2 (D2Game 0x6fcaae7f arg on 0x48) and @7..10 are unread by D2Client, preserved for lossless roundtrip.
  const rawUnitType = r.u8()
  const subParam = r.u8()
  const unitId = r.u32LE()
  const value = r.u32LE()
  const unitType = wireUnitTypeId(rawUnitType)
  const param = rawUnitType | (subParam << 8)
  return {
    type: 'ItemRelate',
    opcode,
    unitType,
    rawUnitType,
    subParam,
    unitId,
    param,
    itemId: unitId,
    value,
  }
}

/**
 * 0x47 RefreshUnitItems1 (11B, D2Client.dll 0x6fb5e2b0; D2Game.dll 0x6fcaaec0).
 * Looks up host unit `(u8@1, u32LE@3)` via `0x6fb54e20` and runs equipped-item recalc `0x6fb32fe0` (#1006).
 */
export function decode0x47RefreshUnitItems1(pkt: Uint8Array): ServerEvent {
  return decodeRefreshUnitItems(pkt, 0x47, '0x47 RefreshUnitItems1')
}

/**
 * 0x48 RefreshUnitItems2 (11B, D2Client.dll 0x6fb5e260; D2Game.dll 0x6fcaae60).
 * Identical client semantics to `0x47`: looks up `(u8@1, u32LE@3)` and runs `0x6fb32fe0` (#1006).
 */
export function decode0x48RefreshUnitItems2(pkt: Uint8Array): ServerEvent {
  return decodeRefreshUnitItems(pkt, 0x48, '0x48 RefreshUnitItems2')
}

/** Backward-compatible export alias for `decode0x47RefreshUnitItems1`. */
export const decode0x47Relator1 = decode0x47RefreshUnitItems1
/** Backward-compatible export alias for `decode0x48RefreshUnitItems2`. */
export const decode0x48Relator2 = decode0x48RefreshUnitItems2

/**
 * 0x7C UseSpecialItem (6B, D2Client.dll 0x6fb5d2a0 -> 0x6fb31aa0):
 * Wire layout `[0x7C, u8 unitType (0..5), u32LE unitId]`.
 * Looks up any existing client unit `(unitType, id)` via `0x6fb54e20`, removes state `0x36`
 * (`D2Common.#10871/#10945/#11111/#11108`), and refreshes anim/velocity (`#10819`, skipping types >= 4).
 */
export function decode0x7CUseSpecialItem(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x7C UseSpecialItem', 6)
  const r = new ByteReader(pkt)
  r.u8() // 0x7C
  // D2Client 0x6fb5d2b9..0x6fb5d2cc looks the unit up with the raw type byte (no mask); outside 0..5 it fails (#1656).
  const unitType = wireUnitTypeId(r.u8())
  if (unitType === undefined) return unitLookupMiss(pkt)
  const id = r.u32LE()
  return {
    type: 'UseSpecialItem',
    unitType,
    id,
  }
}

/**
 * 0x7D SetItemState (18B, D2Client.dll 0x6fb5e1f0 -> 0x6fb34df0; D2Game.dll 0x6fc3efc0).
 * Wire layout `[0x7D, u8 ownerType, u32LE ownerId, u32LE itemId, u32LE flag, u32LE enabled]`.
 * Client handles `flag = 0x100` (IFLAG_BROKEN = enabled) and `flag = 0x200` (clear IFLAG_BROKEN).
 */
export function decode0x7DSetItemState(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x7D SetItemState', 18)
  const r = new ByteReader(pkt)
  r.u8() // 0x7D
  const ownerType = r.u8()
  const ownerId = r.u32LE()
  const itemId = r.u32LE()
  const flag = r.u32LE()
  const enabled = r.u32LE()
  return {
    type: 'ItemFlagUpdate',
    ownerType,
    ownerId,
    itemId,
    flag,
    enabled,
  }
}
