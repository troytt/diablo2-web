/**
 * Pure 1.13c Client-to-Server (C2S) packet encoders for the deterministic headless bot (`#2055`).
 *
 * Every wire layout and byte length is verified directly against `D2Net.dll:0x6FBFABD8`
 * (`D2NET_C2S_PACKET_SIZES_6FBFABD8_113C`) and the ported 1.13c handlers in
 * `src/server/game/c2s-packet-113c.ts` and `src/server/game/k2-w*.ts`.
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

/** Canonical 1.13c `C2S 0x4F` trade/stash/cube button IDs (`D2Game:0x6FCF1470` / `0x6FC94200`). */
export const C2S_TRADE_BUTTON_CANCEL_TRADE = 0x02 as const
export const C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE = 0x03 as const
export const C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER = 0x04 as const
export const C2S_TRADE_BUTTON_UNACCEPT_TRADE_OFFER = 0x07 as const
export const C2S_TRADE_BUTTON_OFFER_GOLD = 0x08 as const
export const C2S_TRADE_BUTTON_CLOSE_STASH = 0x12 as const
export const C2S_TRADE_BUTTON_WITHDRAW_GOLD = 0x13 as const
export const C2S_TRADE_BUTTON_DEPOSIT_GOLD = 0x14 as const
export const C2S_TRADE_BUTTON_CLOSE_CUBE = 0x17 as const
export const C2S_TRADE_BUTTON_TRANSMUTE_CUBE = 0x18 as const

/** Canonical 1.13c `C2S 0x5D` relationship button IDs (`D2Game:0x6FD1A3B0`). */
export const C2S_RELATION_BUTTON_LOOT = 1 as const
export const C2S_RELATION_BUTTON_MUTE = 2 as const
export const C2S_RELATION_BUTTON_SQUELCH = 3 as const
export const C2S_RELATION_BUTTON_HOSTILE = 4 as const

/** Canonical 1.13c `C2S 0x5E` party action codes (`D2Game:0x6FD1A3B0`). */
export const C2S_PARTY_ACTION_INVITE = 0x06 as const
export const C2S_PARTY_ACTION_CANCEL_INVITE = 0x07 as const
export const C2S_PARTY_ACTION_ACCEPT_INVITE = 0x08 as const
export const C2S_PARTY_ACTION_LEAVE = 0x09 as const

/** Canonical 1.13c `C2S 0x38` NPC menu option codes (`D2Game:0x6FCE00C0`). */
export const C2S_NPC_MENU_TRADE = 1 as const
export const C2S_NPC_MENU_GAMBLE = 2 as const
export const C2S_NPC_MENU_HIRE = 3 as const

/** Canonical 1.13c `C2S 0x32` buy flags (`D2Game:0x6FCEF220`). */
export const C2S_NPC_BUY_FLAG_GAMBLE = 0x00000002 as const
export const C2S_NPC_BUY_FLAG_SHIFT_FILL = 0x80000000 as const

/** Canonical 1.13c `C2S 0x35` repair-all flag (`D2Game:0x6FCDDE60`). */
export const C2S_NPC_REPAIR_ALL_FLAG = 0x80000000 as const

/** Canonical 1.13c `C2S 0x61` mercenary body location slots (`D2Game:0x6FCF0BC0`). */
export const C2S_MERC_BODY_LOC_AUTO = 0 as const
export const C2S_MERC_BODY_LOC_HEAD = 1 as const
export const C2S_MERC_BODY_LOC_TORSO = 3 as const
export const C2S_MERC_BODY_LOC_WEAPON = 4 as const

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

/** `C2S 0x09` (`RepeatLeftSkillOnUnit`, 9B): `[0x09, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEEB70`). */
export function encodeRepeatLeftSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x09, unitType, unitId)
}

/** `C2S 0x0A` (`RepeatShiftLeftSkillOnUnit`, 9B): `[0x0A, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEEB10`). */
export function encodeRepeatShiftLeftSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x0a, unitType, unitId)
}

/** `C2S 0x0B` (`Noop1Byte`, 1B): `[0x0B]` (`D2Game:0x6FCEB5B0`). */
export function encodeNoop1Byte(): Uint8Array {
  return new Uint8Array([0x0b])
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

/** `C2S 0x10` (`RepeatRightSkillOnUnit`, 9B): `[0x10, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEEAB0`). */
export function encodeRepeatRightSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x10, unitType, unitId)
}

/** `C2S 0x11` (`RepeatShiftRightSkillOnUnit`, 9B): `[0x11, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEEA50`). */
export function encodeRepeatShiftRightSkillOnUnit(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x11, unitType, unitId)
}

/** `C2S 0x12` (`ClearGfxState0C`, 1B): `[0x12]` (`D2Game:0x6FCEB590`). */
export function encodeClearGfxState0C(): Uint8Array {
  return new Uint8Array([0x12])
}

/**
 * `C2S 0x13` (`InteractWithEntity`, 9B): `[0x13, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCF0910`).
 * Used for town NPCs (`unitType=1`), objects/doors/waypoints/portals (`unitType=2`),
 * and level warps (`unitType=5`, where `unitId` is the real `UNIT_TILE` `D2UnitStrc.dwUnitId`).
 */
export function encodeInteractWithEntity(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x13, unitType, unitId)
}

function encodeAsciiChatBytes(text: string, maxLen: number, label: string): Uint8Array {
  if (text.length > maxLen) {
    throw new RangeError(`${label} length ${String(text.length)} exceeds max ${String(maxLen)}`)
  }
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch <= 0 || ch >= 0x80) {
      throw new RangeError(`${label} must be printable 7-bit ASCII without NUL, got code ${String(ch)}`)
    }
    bytes[i] = ch & 0x7f
  }
  return bytes
}

/**
 * `C2S 0x14` (`OverheadChat`, var `6 + msgLen` B):
 * `[0x14, 0x00, u8 locale, ...msgBytes, 0x00, 0x00, 0x00]` (`D2Net:0x6FBF663A`, `D2Game:0x6FCF00A0`).
 */
export function encodeOverheadChat(message: string, locale = 0): Uint8Array {
  const loc = requireU8(locale, 'locale')
  const msgBytes = encodeAsciiChatBytes(message, 255, 'message')
  const out = new Uint8Array(3 + msgBytes.length + 1 + 1 + 1)
  out[0] = 0x14
  out[1] = 0x00
  out[2] = loc
  out.set(msgBytes, 3)
  return out
}

/**
 * `C2S 0x15` (`ChatMessage`, var `6 + msgLen + targetLen` B):
 * `[0x15, u8 type (1=normal, 2=whisper), u8 locale, ...msgBytes, 0x00, ...targetBytes, 0x00, 0x00]`
 * (`D2Net:0x6FBF663A`, `D2Game:0x6FCEDBB0`).
 */
export function encodeChatMessage(message: string, whisperTarget = '', locale = 0): Uint8Array {
  const loc = requireU8(locale, 'locale')
  const msgBytes = encodeAsciiChatBytes(message, 255, 'message')
  const targetBytes = encodeAsciiChatBytes(whisperTarget, 15, 'whisperTarget')
  const out = new Uint8Array(3 + msgBytes.length + 1 + targetBytes.length + 1 + 1)
  out[0] = 0x15
  out[1] = targetBytes.length > 0 ? 0x02 : 0x01
  out[2] = loc
  out.set(msgBytes, 3)
  out.set(targetBytes, 3 + msgBytes.length + 1)
  return out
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

/** `C2S 0x17` (`DropCursorItem`, 5B): `[0x17, u32LE itemGuid]` (`D2Game:0x6FCEF380`). */
export function encodeDropCursorItem(itemGuid: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x17
  writeU32LE(out, 1, uid)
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
 * `C2S 0x1B` (`EquipTwoHandOrDual`, 9B): `[0x1B, u32LE itemGuid, u8 bodyLoc, 0, 0, 0]`
 * (`D2Game:0x6FCEF2F0`, equips cursor item replacing opposing hand/two-hand slot).
 */
export function encodeEquipTwoHandOrDual(itemGuid: number, bodyLoc: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const loc = requireBodyLoc(bodyLoc)
  const out = new Uint8Array(9)
  out[0] = 0x1b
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
 * `C2S 0x1E` (`SwapTwoHandedOrDualWeapon`, 9B): `[0x1E, u32LE itemGuid, u8 bodyLoc, 0, 0, 0]`
 * (`D2Game:0x6FCF1140`, `bodyLoc` must be `4` right arm or `5` left arm).
 */
export function encodeSwapTwoHandedOrDualWeapon(itemGuid: number, bodyLoc: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  if (bodyLoc !== 4 && bodyLoc !== 5) {
    throw new RangeError(`bodyLoc must be 4 or 5 for C2S 0x1E, got ${String(bodyLoc)}`)
  }
  const out = new Uint8Array(9)
  out[0] = 0x1e
  writeU32LE(out, 1, uid)
  out[5] = bodyLoc
  return out
}

/**
 * `C2S 0x1F` (`SwapCursorWithContainerItem`, 17B):
 * `[0x1F, u32LE cursorItemGuid, u32LE storedItemGuid, u32LE gridX, u32LE gridY]`
 * (`D2Game:0x6FCF1010`).
 */
export function encodeSwapCursorWithContainerItem(
  cursorItemGuid: number,
  storedItemGuid: number,
  gridX: number,
  gridY: number,
): Uint8Array {
  const curUid = requireU32(cursorItemGuid, 'cursorItemGuid')
  const stoUid = requireU32(storedItemGuid, 'storedItemGuid')
  const gx = requireU32(gridX, 'gridX')
  const gy = requireU32(gridY, 'gridY')
  const out = new Uint8Array(17)
  out[0] = 0x1f
  writeU32LE(out, 1, curUid)
  writeU32LE(out, 5, stoUid)
  writeU32LE(out, 9, gx)
  writeU32LE(out, 13, gy)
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
 * `C2S 0x21` (`MergeStackableItems`, 9B): `[0x21, u32LE sourceCursorItemGuid, u32LE targetItemGuid]`
 * (`D2Game:0x6FCEE4B0`).
 */
export function encodeMergeStackableItems(sourceItemGuid: number, targetItemGuid: number): Uint8Array {
  const srcUid = requireU32(sourceItemGuid, 'sourceItemGuid')
  const dstUid = requireU32(targetItemGuid, 'targetItemGuid')
  const out = new Uint8Array(9)
  out[0] = 0x21
  writeU32LE(out, 1, srcUid)
  writeU32LE(out, 5, dstUid)
  return out
}

/**
 * `C2S 0x22` (`UnstackItem`, 5B): `[0x22, u32LE itemGuid]`
 * (`D2Game:0x6FCED4F0` — validates item and returns `3` in stock 1.13c).
 */
export function encodeUnstackItem(itemGuid: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x22
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x23` (`PlaceCursorItemIntoBelt`, 9B): `[0x23, u32LE cursorItemGuid, u32LE beltSlot]`
 * (`D2Game:0x6FCEEC70`).
 */
export function encodePlaceCursorItemIntoBelt(cursorItemGuid: number, beltSlot: number): Uint8Array {
  const uid = requireU32(cursorItemGuid, 'cursorItemGuid')
  const slot = requireU32(beltSlot, 'beltSlot')
  const out = new Uint8Array(9)
  out[0] = 0x23
  writeU32LE(out, 1, uid)
  writeU32LE(out, 5, slot)
  return out
}

/**
 * `C2S 0x24` (`RemoveBeltItemToCursor`, 5B): `[0x24, u32LE beltItemGuid]`
 * (`D2Game:0x6FCF0F80`).
 */
export function encodeRemoveBeltItemToCursor(beltItemGuid: number): Uint8Array {
  const uid = requireU32(beltItemGuid, 'beltItemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x24
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x25` (`SwapCursorItemWithBeltItem`, 9B): `[0x25, u32LE cursorItemGuid, u32LE beltItemGuid]`
 * (`D2Game:0x6FCEEDE0`).
 */
export function encodeSwapCursorItemWithBeltItem(
  cursorItemGuid: number,
  beltItemGuid: number,
): Uint8Array {
  const curUid = requireU32(cursorItemGuid, 'cursorItemGuid')
  const beltUid = requireU32(beltItemGuid, 'beltItemGuid')
  const out = new Uint8Array(9)
  out[0] = 0x25
  writeU32LE(out, 1, curUid)
  writeU32LE(out, 5, beltUid)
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
 * `C2S 0x27` (`IdentifyItem`, 9B): `[0x27, u32LE targetItemGuid, u32LE scrollOrTomeGuid]`
 * (`D2Game:0x6FCEF6B0`).
 */
export function encodeIdentifyItem(targetItemGuid: number, scrollOrTomeGuid: number): Uint8Array {
  const tgtUid = requireU32(targetItemGuid, 'targetItemGuid')
  const scrUid = requireU32(scrollOrTomeGuid, 'scrollOrTomeGuid')
  const out = new Uint8Array(9)
  out[0] = 0x27
  writeU32LE(out, 1, tgtUid)
  writeU32LE(out, 5, scrUid)
  return out
}

/**
 * `C2S 0x28` (`SocketItem`, 9B): `[0x28, u32LE fillerCursorItemGuid, u32LE socketedTargetItemGuid]`
 * (`D2Game:0x6FCEEBD0`).
 */
export function encodeSocketItem(
  fillerCursorItemGuid: number,
  socketedTargetItemGuid: number,
): Uint8Array {
  const fillUid = requireU32(fillerCursorItemGuid, 'fillerCursorItemGuid')
  const tgtUid = requireU32(socketedTargetItemGuid, 'socketedTargetItemGuid')
  const out = new Uint8Array(9)
  out[0] = 0x28
  writeU32LE(out, 1, fillUid)
  writeU32LE(out, 5, tgtUid)
  return out
}

/**
 * `C2S 0x29` (`InsertScrollIntoTome`, 9B): `[0x29, u32LE scrollItemGuid, u32LE tomeItemGuid]`
 * (`D2Game:0x6FCEDB30`).
 */
export function encodeInsertScrollIntoTome(scrollItemGuid: number, tomeItemGuid: number): Uint8Array {
  const scrUid = requireU32(scrollItemGuid, 'scrollItemGuid')
  const tomeUid = requireU32(tomeItemGuid, 'tomeItemGuid')
  const out = new Uint8Array(9)
  out[0] = 0x29
  writeU32LE(out, 1, scrUid)
  writeU32LE(out, 5, tomeUid)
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

/**
 * `C2S 0x32` (`NpcBuyItem`, 17B):
 * `[0x32, u32LE npcUnitId, u32LE itemGuid, u32LE field3, u32LE cost]` (`D2Game:0x6FCEF220`).
 * `field3 = (itemMode << 16) | (gamble ? 2 : 0) | (shiftFill ? 0x80000000 : 0)`.
 */
export function encodeNpcBuyItem(
  npcUnitId: number,
  itemGuid: number,
  opts?: {
    readonly itemMode?: number
    readonly gamble?: boolean
    readonly shiftFill?: boolean
    readonly cost?: number
  },
): Uint8Array {
  const npcUid = requireU32(npcUnitId, 'npcUnitId')
  const itemUid = requireU32(itemGuid, 'itemGuid')
  const mode = requireU16(opts?.itemMode ?? 0, 'itemMode')
  const cost = requireU32(opts?.cost ?? 0, 'cost')
  const field3 =
    ((mode << 16) |
      (opts?.gamble === true ? C2S_NPC_BUY_FLAG_GAMBLE : 0) |
      (opts?.shiftFill === true ? C2S_NPC_BUY_FLAG_SHIFT_FILL : 0)) >>>
    0
  const out = new Uint8Array(17)
  out[0] = 0x32
  writeU32LE(out, 1, npcUid)
  writeU32LE(out, 5, itemUid)
  writeU32LE(out, 9, field3)
  writeU32LE(out, 13, cost)
  return out
}

/**
 * `C2S 0x33` (`NpcSellItem`, 17B):
 * `[0x33, u32LE npcUnitId, u32LE itemGuid, u32LE itemMode, u32LE cost]` (`D2Game:0x6FCEF570`).
 */
export function encodeNpcSellItem(
  npcUnitId: number,
  itemGuid: number,
  itemMode = 0,
  cost = 0,
): Uint8Array {
  const npcUid = requireU32(npcUnitId, 'npcUnitId')
  const itemUid = requireU32(itemGuid, 'itemGuid')
  const mode = requireU16(itemMode, 'itemMode')
  const c = requireU32(cost, 'cost')
  const out = new Uint8Array(17)
  out[0] = 0x33
  writeU32LE(out, 1, npcUid)
  writeU32LE(out, 5, itemUid)
  writeU32LE(out, 9, mode)
  writeU32LE(out, 13, c)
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
 * `C2S 0x35` (`NpcRepair` single item, 17B):
 * `[0x35, u32LE npcUnitId, u32LE itemGuid, u32LE itemMode, u32LE durability]` (`D2Game:0x6FCEF0A0`).
 */
export function encodeNpcRepairItem(
  npcUnitId: number,
  itemGuid: number,
  itemMode = 0,
  durability = 0,
): Uint8Array {
  const npcUid = requireU32(npcUnitId, 'npcUnitId')
  const itemUid = requireU32(itemGuid, 'itemGuid')
  const mode = requireU16(itemMode, 'itemMode')
  const dur = requireU32(durability, 'durability')
  if ((dur & C2S_NPC_REPAIR_ALL_FLAG) !== 0) {
    throw new RangeError('durability must not set C2S_NPC_REPAIR_ALL_FLAG')
  }
  const out = new Uint8Array(17)
  out[0] = 0x35
  writeU32LE(out, 1, npcUid)
  writeU32LE(out, 5, itemUid)
  writeU32LE(out, 9, mode)
  writeU32LE(out, 13, dur)
  return out
}

/**
 * `C2S 0x35` (`NpcRepair` repair all, 17B):
 * `[0x35, u32LE npcUnitId, u32LE 0, u32LE 0, u32LE 0x80000000]` (`D2Game:0x6FCEF0A0`).
 */
export function encodeNpcRepairAll(npcUnitId: number): Uint8Array {
  const npcUid = requireU32(npcUnitId, 'npcUnitId')
  const out = new Uint8Array(17)
  out[0] = 0x35
  writeU32LE(out, 1, npcUid)
  writeU32LE(out, 5, 0)
  writeU32LE(out, 9, 0)
  writeU32LE(out, 13, C2S_NPC_REPAIR_ALL_FLAG)
  return out
}

/**
 * `C2S 0x36` (`HireMercenary`, 9B): `[0x36, u32LE npcUnitId, u32LE mercId]` (`D2Game:0x6FCF0060`).
 */
export function encodeHireMercenary(npcUnitId: number, mercId: number): Uint8Array {
  const npcUid = requireU32(npcUnitId, 'npcUnitId')
  const mid = requireU16(mercId, 'mercId')
  const out = new Uint8Array(9)
  out[0] = 0x36
  writeU32LE(out, 1, npcUid)
  writeU32LE(out, 5, mid)
  return out
}

/**
 * `C2S 0x37` (`IdentifyGambledItem`, 5B): `[0x37, u32LE itemGuid]` (`D2Game:0x6FCEEFE0`).
 */
export function encodeIdentifyGambledItem(itemGuid: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x37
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
 * `C2S 0x3D` (`SyncObjectCollisionByGuid`, 5B): `[0x3D, u32LE objectUnitId]`
 * (`D2Game:0x6FCED440`, target object must be within 10 subtiles).
 */
export function encodeSyncObjectCollision(objectUnitId: number): Uint8Array {
  const uid = requireU32(objectUnitId, 'objectUnitId')
  const out = new Uint8Array(5)
  out[0] = 0x3d
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x3E` (`UseQuestScrollItem`, 5B): `[0x3E, u32LE itemGuid]` (`D2Game:0x6FCED8D0`).
 */
export function encodeUseQuestScrollItem(itemGuid: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x3e
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x3F` (`PlayVoicePhrase`, 3B): `[0x3F, u16LE phraseId]`
 * (`D2Game:0x6FCEBD50`, valid voice phrases `0x19..0x20`).
 */
export function encodePlayVoicePhrase(phraseId: number): Uint8Array {
  const pid = requireU16(phraseId, 'phraseId')
  const out = new Uint8Array(3)
  out[0] = 0x3f
  writeU16LE(out, 1, pid)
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
 * `C2S 0x46` (`MercMoveToUnit`, 13B):
 * `[0x46, u32LE mercUnitId, u32LE targetUnitId, u32LE targetUnitType]` (`D2Game:0x6FCED3D0`).
 */
export function encodeMercMoveToUnit(
  mercUnitId: number,
  targetUnitId: number,
  targetUnitType: number,
): Uint8Array {
  const mUid = requireU32(mercUnitId, 'mercUnitId')
  const tUid = requireU32(targetUnitId, 'targetUnitId')
  const tType = requireUnitType(targetUnitType)
  const out = new Uint8Array(13)
  out[0] = 0x46
  writeU32LE(out, 1, mUid)
  writeU32LE(out, 5, tUid)
  writeU32LE(out, 9, tType)
  return out
}

/**
 * `C2S 0x47` (`MercMoveToCoord`, 13B):
 * `[0x47, u32LE mercUnitId, u32LE x, u32LE y]` (`D2Game:0x6FCED360`, reads `u16 x` at `+5` and `u16 y` at `+9`).
 */
export function encodeMercMoveToCoord(mercUnitId: number, x: number, y: number): Uint8Array {
  const mUid = requireU32(mercUnitId, 'mercUnitId')
  const ux = requireU16(x, 'x')
  const uy = requireU16(y, 'y')
  const out = new Uint8Array(13)
  out[0] = 0x47
  writeU32LE(out, 1, mUid)
  writeU32LE(out, 5, ux)
  writeU32LE(out, 9, uy)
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
 * `C2S 0x4B` (`RequestUnitRefresh`, 9B): `[0x4B, u32LE unitType, u32LE unitId]` (`D2Game:0x6FCEC6E0`).
 */
export function encodeRequestUnitRefresh(unitType: number, unitId: number): Uint8Array {
  return encodeUnitPacket9(0x4b, unitType, unitId)
}

/**
 * `C2S 0x4C` (`IdentifyOrUseCursorItem`, 5B): `[0x4C, u32LE itemGuid]`
 * (`D2Game:0x6FCEF400`; `0xFFFFFFFF` clears active cursor identify/use state).
 */
export function encodeIdentifyOrUseCursorItem(itemGuid: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x4c
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x4D` (`ClearNpcIntroFlag`, 3B): `[0x4D, u16LE npcClassId]` (`D2Game:0x6FCEB4A0`).
 */
export function encodeClearNpcIntroFlag(npcClassId: number): Uint8Array {
  const cid = requireU16(npcClassId, 'npcClassId')
  const out = new Uint8Array(3)
  out[0] = 0x4d
  writeU16LE(out, 1, cid)
  return out
}

/**
 * `C2S 0x4F` (`TradeButton`, 7B): `[0x4F, u16LE buttonId, u16LE goldHi, u16LE goldLo]`
 * (`D2Game:0x6FCF1470`). `buttonId`: `0x12 = Close Stash`, `0x13 = Withdraw Gold`,
 * `0x14 = Deposit Gold`, `0x17 = Close Cube`, `0x18 = Cube Transmute`.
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

/**
 * `C2S 0x4F` (`TradeButton` gold amount helper, 7B): splits 32-bit `goldAmount` into
 * `u16LE goldHi` at `+3` and `u16LE goldLo` at `+5` matching `D2Game:0x6FCF1470`.
 */
export function encodeC2sTradeButtonGold(buttonId: number, goldAmount: number): Uint8Array {
  const amount = requireU32(goldAmount, 'goldAmount')
  return encodeC2sTradeButton(buttonId, (amount >>> 16) & 0xffff, amount & 0xffff)
}

/**
 * `C2S 0x50` (`DropPlayerGold`, 9B): `[0x50, u32LE playerUnitId, u32LE amount]` (`D2Game:0x6FCEEF40`).
 */
export function encodeDropPlayerGold(playerUnitId: number, amount: number): Uint8Array {
  const uid = requireU32(playerUnitId, 'playerUnitId')
  const amt = requireU32(amount, 'amount')
  const out = new Uint8Array(9)
  out[0] = 0x50
  writeU32LE(out, 1, uid)
  writeU32LE(out, 5, amt)
  return out
}

/**
 * `C2S 0x51` (`SetSkillHotkey`, 9B):
 * `[0x51, u32LE ((slot << 16) | (hand === 'left' ? 0x8000 : 0) | (skillId & 0x7FFF)), u32LE itemGuid]`
 * (`D2Game:0x6FCEBC70`, `slot` in `0..15`).
 */
export function encodeSetSkillHotkey(
  slot: number,
  hand: SkillHand,
  skillId: number,
  itemGuid: number = C2S_NATIVE_SKILL_ITEM_GUID,
): Uint8Array {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 0x10) {
    throw new RangeError(`slot must be 0..15 for C2S 0x51, got ${String(slot)}`)
  }
  if (!Number.isInteger(skillId) || skillId < 0 || skillId > 0x7fff) {
    throw new RangeError(`skillId must be 0..0x7FFF for C2S 0x51, got ${String(skillId)}`)
  }
  const ig = requireU32(itemGuid, 'itemGuid')
  const packed = (((slot & 0x0f) << 16) | (hand === 'left' ? 0x8000 : 0) | (skillId & 0x7fff)) >>> 0
  const out = new Uint8Array(9)
  out[0] = 0x51
  writeU32LE(out, 1, packed)
  writeU32LE(out, 5, ig)
  return out
}

/** `C2S 0x53` (`TurnOnWalkToRun`, 1B): `[0x53]` (`D2Game:0x6FCEB450`). */
export function encodeTurnOnWalkToRun(): Uint8Array {
  return new Uint8Array([0x53])
}

/** `C2S 0x54` (`TurnOffRunToWalk`, 1B): `[0x54]` (`D2Game:0x6FCEB420`). */
export function encodeTurnOffRunToWalk(): Uint8Array {
  return new Uint8Array([0x54])
}

/**
 * `C2S 0x58` (`MarkQuestIntroSeen`, 3B): `[0x58, u16LE questId]`
 * (`D2Game:0x6FCEB3D0`, `questId` in `0..41`).
 */
export function encodeMarkQuestIntroSeen(questId: number): Uint8Array {
  if (!Number.isInteger(questId) || questId < 0 || questId >= 0x2a) {
    throw new RangeError(`questId must be 0..41 for C2S 0x58, got ${String(questId)}`)
  }
  const out = new Uint8Array(3)
  out[0] = 0x58
  writeU16LE(out, 1, questId)
  return out
}

/**
 * `C2S 0x59` (`MoveTownNpcToCoords`, 17B):
 * `[0x59, u32LE entityType, u32LE entityGuid, u32LE x, u32LE y]` (`D2Game:0x6FCEFF30`).
 */
export function encodeMoveTownNpcToCoords(
  entityType: number,
  entityGuid: number,
  x: number,
  y: number,
): Uint8Array {
  const et = requireUnitType(entityType)
  const eg = requireU32(entityGuid, 'entityGuid')
  const ux = requireU32(x, 'x')
  const uy = requireU32(y, 'y')
  const out = new Uint8Array(17)
  out[0] = 0x59
  writeU32LE(out, 1, et)
  writeU32LE(out, 5, eg)
  writeU32LE(out, 9, ux)
  writeU32LE(out, 13, uy)
  return out
}

/**
 * `C2S 0x5D` (`SetPlayerRelationship`, 7B): `[0x5D, u8 button (1..4), u8 enable (0|1), u32LE targetPlayerId]`
 * (`D2Game:0x6FCEC8E0` -> `0x6FD10A70`).
 */
export function encodePlayerRelationship(
  button: number,
  enable: boolean | number,
  targetPlayerId: number,
): Uint8Array {
  const btn = requireU8(button, 'button')
  const en = typeof enable === 'boolean' ? (enable ? 1 : 0) : requireU8(enable, 'enable')
  const tid = requireU32(targetPlayerId, 'targetPlayerId')
  const out = new Uint8Array(7)
  out[0] = 0x5d
  out[1] = btn
  out[2] = en
  writeU32LE(out, 3, tid)
  return out
}

/**
 * `C2S 0x5E` (`PartyAction`, 6B): `[0x5E, u8 action (0x06..0x09), u32LE targetPlayerId]`
 * (`D2Game:0x6FCEC860` -> `0x6FD10A70`).
 */
export function encodePartyAction(action: number, targetPlayerId: number): Uint8Array {
  const act = requireU8(action, 'action')
  const tid = requireU32(targetPlayerId, 'targetPlayerId')
  const out = new Uint8Array(6)
  out[0] = 0x5e
  out[1] = act
  writeU32LE(out, 2, tid)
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

/**
 * `C2S 0x61` (`MercItemAction`, 3B): `[0x61, u16LE bodyLoc]` (`D2Game:0x6FCF0BC0`).
 * `bodyLoc = 0` auto-equips cursor item onto merc; `1 = head`, `3 = torso`, `4 = weapon` equips/swaps/unequips.
 */
export function encodeMercItemAction(bodyLoc: number = C2S_MERC_BODY_LOC_AUTO): Uint8Array {
  if (!Number.isInteger(bodyLoc) || bodyLoc < 0 || bodyLoc > 10) {
    throw new RangeError(`bodyLoc must be integer 0..10 for C2S 0x61, got ${String(bodyLoc)}`)
  }
  const out = new Uint8Array(3)
  out[0] = 0x61
  writeU16LE(out, 1, bodyLoc)
  return out
}

/** `C2S 0x62` (`MercRevive`, 5B): `[0x62, u32LE npcUnitId]` (`D2Game:0x6FCEFB90`). */
export function encodeMercRevive(npcUnitId: number): Uint8Array {
  const uid = requireU32(npcUnitId, 'npcUnitId')
  const out = new Uint8Array(5)
  out[0] = 0x62
  writeU32LE(out, 1, uid)
  return out
}

/**
 * `C2S 0x63` (`ShiftMoveInventoryItemToBelt`, 5B): `[0x63, u32LE itemGuid]` (`D2Game:0x6FCF0950`).
 */
export function encodeShiftMoveInventoryItemToBelt(itemGuid: number): Uint8Array {
  const uid = requireU32(itemGuid, 'itemGuid')
  const out = new Uint8Array(5)
  out[0] = 0x63
  writeU32LE(out, 1, uid)
  return out
}
