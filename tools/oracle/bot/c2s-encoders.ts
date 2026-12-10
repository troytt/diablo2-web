/**
 * Pure 1.13c Client-to-Server (C2S) packet encoders for the deterministic headless bot (`#2055`).
 *
 * Every wire layout and byte length is verified directly against `D2Net.dll:0x6FBFABD8`
 * (`D2NET_C2S_PACKET_SIZES_6FBFABD8_113C`) and the ported 1.13c handlers in
 * `src/d2kern-113c/game/c2s-packet-113c.ts` and `src/d2kern-113c/game/k2-w*.ts`.
 *
 * Zero side effects, zero RNG, zero wall-clock dependencies, zero kernel memory access.
 */

export type SkillHand = 'left' | 'right'

/** Canonical 1.13c unit type constants (`D2UnitStrc.dwUnitType`). */
export const C2S_UNIT_TYPE_PLAYER = 0 as const
export const C2S_UNIT_TYPE_MONSTER = 1 as const
export const C2S_UNIT_TYPE_OBJECT = 2 as const
export const C2S_UNIT_TYPE_MISSILE = 3 as const
export const C2S_UNIT_TYPE_ITEM = 4 as const
export const C2S_UNIT_TYPE_TILE = 5 as const

/** Sentinel `dwItemGuid` in `C2S 0x3C` for native/non-charged character skills. */
export const C2S_NATIVE_SKILL_ITEM_GUID = 0xffffffff as const

/** Canonical 1.13c inventory storage page IDs (`C2S 0x18` `dwPage`, `D2Game:0x6FCEF0E0`). */
export const C2S_INV_PAGE_INVENTORY = 0 as const
export const C2S_INV_PAGE_TRADE = 2 as const
export const C2S_INV_PAGE_CUBE = 3 as const
export const C2S_INV_PAGE_STASH = 4 as const

/** Canonical 1.13c body location slot for primary right-hand weapon (`C2S 0x1A/0x1C/0x1D`). */
export const C2S_BODY_LOC_RIGHT_ARM = 4 as const

/** Canonical 1.13c `C2S 0x44` Horadric Orifice sub-action codes (`D2Game:0x6FCF0E90`). */
export const C2S_ORIFICE_SUBACTION_CANCEL = 2 as const
export const C2S_ORIFICE_SUBACTION_INSERT = 3 as const

/** Canonical 1.13c `C2S 0x4F` trade/cube button IDs (`D2Game:0x6FCF1470`). */
export const C2S_TRADE_BUTTON_CLOSE_CUBE = 0x17 as const
export const C2S_TRADE_BUTTON_TRANSMUTE_CUBE = 0x18 as const

function requireBodyLoc(bodyLoc: number): number {
  if (!Number.isInteger(bodyLoc) || bodyLoc < 1 || bodyLoc > 10) {
    throw new RangeError(`bodyLoc must be integer 1..10, got ${String(bodyLoc)}`)
  }
  return bodyLoc & 0xff
}

function requireU8(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new RangeError(`${label} must be uint8 (0..255), got ${String(value)}`)
  }
  return value & 0xff
}

function requireU16(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`${label} must be uint16 (0..65535), got ${String(value)}`)
  }
  return value & 0xffff
}

function requireU32(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`${label} must be uint32 (0..4294967295), got ${String(value)}`)
  }
  return value >>> 0
}

function requireUnitType(unitType: number): number {
  if (!Number.isInteger(unitType) || unitType < 0 || unitType > 5) {
    throw new RangeError(`unitType must be integer 0..5, got ${String(unitType)}`)
  }
  return unitType >>> 0
}

function writeU16LE(buf: Uint8Array, off: number, value: number): void {
  buf[off] = value & 0xff
  buf[off + 1] = (value >>> 8) & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, value: number): void {
  buf[off] = value & 0xff
  buf[off + 1] = (value >>> 8) & 0xff
  buf[off + 2] = (value >>> 16) & 0xff
  buf[off + 3] = (value >>> 24) & 0xff
}

function encodeLocationPacket5(opcode: number, x: number, y: number): Uint8Array {
  const ux = requireU16(x, 'x')
  const uy = requireU16(y, 'y')
  const out = new Uint8Array(5)
  out[0] = opcode & 0xff
  writeU16LE(out, 1, ux)
  writeU16LE(out, 3, uy)
  return out
}

function encodeUnitPacket9(opcode: number, unitType: number, unitId: number): Uint8Array {
  const ut = requireUnitType(unitType)
  const uid = requireU32(unitId, 'unitId')
  const out = new Uint8Array(9)
  out[0] = opcode & 0xff
  writeU32LE(out, 1, ut)
  writeU32LE(out, 5, uid)
  return out
}

/** `C2S 0x01` (`WalkToLocation`, 5B): `[0x01, u16LE x, u16LE y]` (`D2Game:0x6FCEE0D0`). */
export function encodeWalkToLocation(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x01, x, y)
}

/** `C2S 0x02` (`WalkToUnit`, 9B): `[0x02, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEE090`). */
export function encodeWalkToUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x02, unitType, unitId)
}

/** `C2S 0x03` (`RunToLocation`, 5B): `[0x03, u16LE x, u16LE y]` (`D2Game:0x6FCEE040`). */
export function encodeRunToLocation(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x03, x, y)
}

/** `C2S 0x04` (`RunToUnit`, 9B): `[0x04, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEE000`). */
export function encodeRunToUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x04, unitType, unitId)
}

/** `C2S 0x05` (`LeftSkillOnLocation`, 5B): `[0x05, u16LE x, u16LE y]` (`D2Game:0x6FCEE5A0`). */
export function encodeLeftSkillOnLocation(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x05, x, y)
}

/** `C2S 0x06` (`LeftSkillOnUnit`, 9B): `[0x06, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEE9D0`). */
export function encodeLeftSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x06, unitType, unitId)
}

/** `C2S 0x07` (`ShiftLeftSkillOnUnit`, 9B): `[0x07, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEE950`). */
export function encodeShiftLeftSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x07, unitType, unitId)
}

/** `C2S 0x08` (`RepeatLeftSkillOnLocation`, 5B): `[0x08, u16LE x, u16LE y]` (`D2Game:0x6FCEE8F0`). */
export function encodeRepeatLeftSkillOnLocation(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x08, x, y)
}

/** `C2S 0x0C` (`RightSkillOnLocation`, 5B): `[0x0C, u16LE x, u16LE y]` (`D2Game:0x6FCEE520`). */
export function encodeRightSkillOnLocation(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x0c, x, y)
}

/** `C2S 0x0D` (`RightSkillOnUnit`, 9B): `[0x0D, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEE870`). */
export function encodeRightSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x0d, unitType, unitId)
}

/** `C2S 0x0E` (`ShiftRightSkillOnUnit`, 9B): `[0x0E, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEE7F0`). */
export function encodeShiftRightSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x0e, unitType, unitId)
}

/** `C2S 0x0F` (`RepeatRightSkillOnLocation`, 5B): `[0x0F, u16LE x, u16LE y]` (`D2Game:0x6FCEE790`). */
export function encodeRepeatRightSkillOnLocation(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x0f, x, y)
}

/**
 * `C2S 0x13` (`InteractWithEntity`, 9B): `[0x13, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCF0910`).
 * Used for town NPCs (`unitType=1`), objects/doors/waypoints/portals (`unitType=2`),
 * and level warps (`unitType=5`, where `unitId` is the real `UNIT_TILE` `D2UnitStrc.dwUnitId`).
 */
export function encodeInteractWithEntity(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x13, unitType, unitId)
}

/**
 * `C2S 0x16` (`PickupGroundItem`, 13B): `[0x16, u32LE 4, u32LE itemUnitId, u32LE toCursor]`
 * (`D2Game:0x6FCF08B0`). `toCursor=false` places into inventory/equip (`dwArg=0`),
 * `toCursor=true` picks onto cursor (`dwArg=1`).
 */
export function encodePickupGroundItem(itemUnitId: number, toCursor = false): Uint8Array {
  const uid = requireU32(itemUnitId, 'itemUnitId')
  const out = new Uint8Array(13)
  out[0] = 0x16
  writeU32LE(out, 1, C2S_UNIT_TYPE_ITEM)
  writeU32LE(out, 5, uid)
  writeU32LE(out, 9, toCursor ? 1 : 0)
  return out
}

/**
 * `C2S 0x18` (`PlaceCursorInBuffer`, 17B):
 * `[0x18, u32LE itemGuid, u32LE gridX, u32LE gridY, u32LE invPage]` (`D2Game:0x6FCEF0E0`).
 * `invPage`: `0 = inventory`, `2 = trade`, `3 = cube`, `4 = stash`.
 */
export function encodeC2sPlaceCursorInBuffer(
  itemGuid: number,
  gridX: number,
  gridY: number,
  invPage: number,
): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const gx = requireU32(gridX, 'gridX')
  const gy = requireU32(gridY, 'gridY')
  const page = requireU32(invPage, 'invPage')
  const out = new Uint8Array(17)
  out[0] = 0x18
  writeU32LE(out, 1, uid)
  writeU32LE(out, 5, gx)
  writeU32LE(out, 9, gy)
  writeU32LE(out, 13, page)
  return out
}

/**
 * `C2S 0x19` (`PickupInventoryToCursor`, 5B): `[0x19, u32LE itemUnitId]` (`D2Game:0x6FCF1370`).
 * Required before Charsi Imbue (`C2S 0x38`) to move a normal white item onto the cursor.
 */
export function encodePickupInventoryToCursor(itemUnitId: number): Uint8Array {
  const uid = requireU32(itemUnitId, 'itemUnitId')
  const out = new Uint8Array(5)
  out[0] = 0x19
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x1A` (`EquipCursorItem`, 9B): `[0x1A, u32LE itemGuid, u8 bodyLoc, 0, 0, 0]`
 * (`D2Game:0x6FCEEE60`, handler reads `u8 bodyLoc` at `+5`, zero-padded `+6..+8`).
 */
export function encodeC2sEquipCursorItem(itemGuid: number, bodyLoc: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const loc = requireBodyLoc(bodyLoc)
  const out = new Uint8Array(9)
  out[0] = 0x1a
  writeU32LE(out, 1, uid)
  out[5] = loc
  return out
}

/**
 * `C2S 0x1C` (`UnequipBodyLoc`, 3B): `[0x1C, u16LE bodyLoc]` (`D2Game:0x6FCF12E0`).
 */
export function encodeC2sUnequipBodyLoc(bodyLoc: number): Uint8Array {
  const loc = requireBodyLoc(bodyLoc)
  const out = new Uint8Array(3)
  out[0] = 0x1c
  writeU16LE(out, 1, loc)
  return out
}

/**
 * `C2S 0x1D` (`SwapCursorWithBodyItem`, 9B): `[0x1D, u32LE itemGuid, u8 bodyLoc, 0, 0, 0]`
 * (`D2Game:0x6FCF1200`, handler reads `u8 bodyLoc` at `+5`, zero-padded `+6..+8`).
 */
export function encodeC2sSwapCursorWithBodyItem(itemGuid: number, bodyLoc: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const loc = requireBodyLoc(bodyLoc)
  const out = new Uint8Array(9)
  out[0] = 0x1d
  writeU32LE(out, 1, uid)
  out[5] = loc
  return out
}

/**
 * `C2S 0x20` (`UseInventoryItem`, 13B): `[0x20, u32LE itemUnitId, u32LE x, u32LE y]`
 * (`D2Game:0x6FCEF730`). Used for consumables, Scroll of Inifuss (`bks`), TP scrolls/tomes, etc.
 */
export function encodeUseInventoryItem(itemUnitId: number, x: number, y: number): Uint8Array {
  const uid = requireU32(itemUnitId, 'itemUnitId')
  const ux = requireU32(x, 'x')
  const uy = requireU32(y, 'y')
  const out = new Uint8Array(13)
  out[0] = 0x20
  writeU32LE(out, 1, uid)
  writeU32LE(out, 5, ux)
  writeU32LE(out, 9, uy)
  return out
}

/**
 * `C2S 0x26` (`UseBeltItem`, 13B): `[0x26, u32LE itemUnitId, u32LE shiftToMerc, u32LE 0]`
 * (`D2Game:0x6FCEF5B0`).
 */
export function encodeUseBeltItem(itemUnitId: number, shiftToMerc = false): Uint8Array {
  const uid = requireU32(itemUnitId, 'itemUnitId')
  const out = new Uint8Array(13)
  out[0] = 0x26
  writeU32LE(out, 1, uid)
  writeU32LE(out, 5, shiftToMerc ? 1 : 0)
  writeU32LE(out, 9, 0)
  return out
}

/**
 * `C2S 0x2A` (`PlaceCursorInContainer`, 9B):
 * `[0x2A, u32LE cursorItemGuid, u32LE containerItemGuid]` (`D2Game:0x6FCEF270`).
 * Places cursor item directly into Horadric Cube (`box`).
 */
export function encodeC2sPlaceCursorInContainer(
  cursorItemGuid: number,
  containerItemGuid: number,
): Uint8Array {
  const cursorUid = requireU32(cursorItemGuid, 'cursorItemGuid')
  const containerUid = requireU32(containerItemGuid, 'containerItemGuid')
  const out = new Uint8Array(9)
  out[0] = 0x2a
  writeU32LE(out, 1, cursorUid)
  writeU32LE(out, 5, containerUid)
  return out
}

/**
 * `C2S 0x2F` (`NpcInit`, 9B): `[0x2F, u32LE unitType, u32LE npcUnitId]` (`D2Game:0x6FCEE440`).
 * Second step of the 1.13c NPC handshake after `C2S 0x13` establishes `pMonsterData->pInteract`.
 */
export function encodeNpcInit(npcUnitId: number, unitType = C2S_UNIT_TYPE_MONSTER): Uint8Array {
  return encodeUnitPacket9(0x2f, unitType, npcUnitId)
}

/**
 * `C2S 0x30` (`NpcCancel`, 9B): `[0x30, u32LE unitType, u32LE npcUnitId]` (`D2Game:0x6FCED480`).
 * Cleanly terminates NPC interaction and clears `pPlayer->bInteract (+0x6C)`.
 */
export function encodeNpcCancel(npcUnitId: number, unitType = C2S_UNIT_TYPE_MONSTER): Uint8Array {
  return encodeUnitPacket9(0x30, unitType, npcUnitId)
}

/**
 * `C2S 0x31` (`NpcQuestMessage`, 9B): `[0x31, u32LE npcUnitId, u16LE scrollId, u16LE 0]`
 * (`D2Game:0x6FCEC9D0`). Note `npcUnitId` is at byte `+1` and `scrollId` at byte `+5`.
 */
export function encodeNpcQuestMessage(npcUnitId: number, scrollId: number): Uint8Array {
  const uid = requireU32(npcUnitId, 'npcUnitId')
  const sid = requireU16(scrollId, 'scrollId')
  const out = new Uint8Array(9)
  out[0] = 0x31
  writeU32LE(out, 1, uid)
  writeU16LE(out, 5, sid)
  writeU16LE(out, 7, 0)
  return out
}

/** `C2S 0x34` (`CainIdentifyItems`, 5B): `[0x34, u32LE npcUnitId]` (`D2Game:0x6FCEF070`). */
export function encodeCainIdentifyAll(npcUnitId: number): Uint8Array {
  const uid = requireU32(npcUnitId, 'npcUnitId')
  const out = new Uint8Array(5)
  out[0] = 0x34
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x38` (`NpcMenuRequest`, 13B): `[0x38, u32LE menuOption, u32LE npcUnitId, u32LE itemGuid]`
 * (`D2Game:0x6FCEFB30`). Used for Trade (`1`), Gamble (`2`), Hireling (`3`), Charsi Imbue (`0`,
 * with cursor `itemGuid`), and Warriv Act 2 travel (`0`, `itemGuid = 0`).
 */
export function encodeNpcMenuRequest(
  menuOption: number,
  npcUnitId: number,
  itemGuid = 0,
): Uint8Array {
  const opt = requireU32(menuOption, 'menuOption')
  const npcUid = requireU32(npcUnitId, 'npcUnitId')
  const itemUid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(13)
  out[0] = 0x38
  writeU32LE(out, 1, opt)
  writeU32LE(out, 5, npcUid)
  writeU32LE(out, 9, itemUid)
  return out
}

/**
 * `C2S 0x3A` (`AddStatPoint`, 3B): `[0x3A, u8 statId, u8 countMinusOne]` (`D2Game:0x6FCEC960`).
 */
export function encodeAddStatPoint(statId: number, count = 1): Uint8Array {
  const sid = requireU8(statId, 'statId')
  if (sid >= 0x10) {
    throw new RangeError(`statId must be 0..15 for C2S 0x3A, got ${String(statId)}`)
  }
  if (!Number.isInteger(count) || count < 1 || count > 0x64) {
    throw new RangeError(`count must be 1..100 for C2S 0x3A, got ${String(count)}`)
  }
  const out = new Uint8Array(3)
  out[0] = 0x3a
  out[1] = sid
  out[2] = (count - 1) & 0xff
  return out
}

/** `C2S 0x3B` (`SpendSkillPoint`, 3B): `[0x3B, u16LE skillId]` (`D2Game:0x6FCEDA20`). */
export function encodeSpendSkillPoint(skillId: number): Uint8Array {
  const sid = requireU16(skillId, 'skillId')
  const out = new Uint8Array(3)
  out[0] = 0x3b
  writeU16LE(out, 1, sid)
  return out
}

/**
 * `C2S 0x3C` (`SelectSkill`, 9B):
 * `[0x3C, u32LE ((skillId & 0x7FFFFFFF) | (hand === 'left' ? 0x80000000 : 0)), u32LE itemGuid]`
 * (`D2Game:0x6FCEF480`).
 */
export function encodeSelectSkill(
  hand: SkillHand,
  skillId: number,
  itemGuid: number = C2S_NATIVE_SKILL_ITEM_GUID,
): Uint8Array {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId > 0x7fffffff) {
    throw new RangeError(`skillId must be 0..0x7FFFFFFF, got ${String(skillId)}`)
  }
  const ig = requireU32(itemGuid, 'itemGuid')
  const packed = ((skillId & 0x7fffffff) | (hand === 'left' ? 0x80000000 : 0)) >>> 0
  const out = new Uint8Array(9)
  out[0] = 0x3c
  writeU32LE(out, 1, packed)
  writeU32LE(out, 5, ig)
  return out
}

/**
 * `C2S 0x40` (`RequestQuestLog`, 1B): `[0x40]` (`D2Game:0x6FCEBD30`).
 * Emits authoritative `S2C 0x28` + `S2C 0x52` (and conditional `0x50`) with zero state/RNG mutation.
 */
export function encodeRequestQuestLog(): Uint8Array {
  return new Uint8Array([0x40])
}

/** `C2S 0x41` (`ResurrectPlayer`, 1B): `[0x41]` (`D2Game:0x6FCF14B0`). */
export function encodeResurrectPlayer(): Uint8Array {
  return new Uint8Array([0x41])
}

/**
 * `C2S 0x44` (`StaffInOrifice`, 17B):
 * `[0x44, u32LE 2, u32LE orificeUnitId, u32LE staffItemGuid, u16LE subAction, 0, 0]`
 * (`D2Game:0x6FCF0E90`, handler reads `u16LE wSubAction` at `+13..+14`, zero-padded `+15..+16`).
 * `subAction`: `3 = insert Horadric Staff`, `2 = cancel`.
 */
export function encodeC2sStaffInOrifice(
  orificeUnitId: number,
  staffItemGuid: number,
  subAction: number = C2S_ORIFICE_SUBACTION_INSERT,
): Uint8Array {
  const orificeUid = requireU32(orificeUnitId, 'orificeUnitId')
  const staffUid = requireU32(staffItemGuid, 'staffItemGuid')
  const sub = requireU16(subAction, 'subAction')
  const out = new Uint8Array(17)
  out[0] = 0x44
  writeU32LE(out, 1, C2S_UNIT_TYPE_OBJECT)
  writeU32LE(out, 5, orificeUid)
  writeU32LE(out, 9, staffUid)
  writeU16LE(out, 13, sub)
  return out
}

/**
 * `C2S 0x48` (`ClearPlayerIntro`, 1B): `[0x48]` (`D2Game:0x6FCEB4E0`).
 * Clears `pPlayerData + 0x4C` (`bBusy`) set after `S2C 0x61` Act transitions, re-enabling
 * item manipulation.
 */
export function encodeC2sClearPlayerIntro(): Uint8Array {
  return new Uint8Array([0x48])
}

/**
 * `C2S 0x49` (`WaypointInteract`, 9B): `[0x49, u32LE waypointUnitId, u16LE destLevelId, u16LE 0]`
 * (`D2Game:0x6FCF0D30`). Enforces a 10,000ms (250-frame) server cooldown against `pPlayerData+0x160`.
 */
export function encodeWaypointInteract(waypointUnitId: number, destLevelId: number): Uint8Array {
  const wpUid = requireU32(waypointUnitId, 'waypointUnitId')
  const dest = requireU16(destLevelId, 'destLevelId')
  const out = new Uint8Array(9)
  out[0] = 0x49
  writeU32LE(out, 1, wpUid)
  writeU16LE(out, 5, dest)
  writeU16LE(out, 7, 0)
  return out
}

/**
 * `C2S 0x4F` (`TradeButton`, 7B): `[0x4F, u16LE buttonId, u16LE goldHi, u16LE goldLo]`
 * (`D2Game:0x6FCF1470`). `buttonId`: `0x18 = Cube Transmute`, `0x17 = Close Cube`.
 */
export function encodeC2sTradeButton(
  buttonId: number,
  goldHi = 0,
  goldLo = 0,
): Uint8Array {
  const btn = requireU16(buttonId, 'buttonId')
  const hi = requireU16(goldHi, 'goldHi')
  const lo = requireU16(goldLo, 'goldLo')
  const out = new Uint8Array(7)
  out[0] = 0x4f
  writeU16LE(out, 1, btn)
  writeU16LE(out, 3, hi)
  writeU16LE(out, 5, lo)
  return out
}

/** `C2S 0x5F` (`UpdatePlayerPos`, 5B): `[0x5F, u16LE x, u16LE y]` (`D2Game:0x6FCF0790`). */
export function encodeUpdatePlayerPos(x: number, y: number): Uint8Array {
  return encodeLocationPacket5(0x5f, x, y)
}

/** `C2S 0x60` (`SwapWeapons`, 1B): `[0x60]` (`D2Game:0x6FCEF510`). */
export function encodeSwapWeapons(): Uint8Array {
  return new Uint8Array([0x60])
}
