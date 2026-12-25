import type {
  ItemActionId,
  ItemBaseStatEntry,
  ItemContainer,
  ItemData,
  ItemDataTables,
  ItemQuality,
  ItemStat,
  ItemStatCostField,
  UnitType,
} from '../../domain/ids.ts'

export type {
  ItemActionId,
  ItemBaseStatEntry,
  ItemContainer,
  ItemData,
  ItemDataTables,
  ItemQuality,
  ItemStat,
  ItemStatCostField,
}

export const ITEM_FLAG_EQUIPPED = 0x00000001
/** `pItemData+0x18` bit 2 (`ITEMFLAG_TARGETING`): set/cleared by S2C 0x3F (`D2Client.dll 0x6fb36d21`/`0x6fb36fb2`) and cleared by S2C 0x3E qty>0 (`0x6fb35a5b`). */
export const ITEM_FLAG_TARGETING = 0x00000004
export const ITEM_FLAG_INSOCKET = 0x00000008
export const ITEM_FLAG_IDENTIFIED = 0x00000010
export const ITEM_FLAG_DELETED = 0x00000020
export const ITEM_FLAG_SWITCHIN = 0x00000040
export const ITEM_FLAG_SWITCHOUT = 0x00000080
export const ITEM_FLAG_BROKEN = 0x00000100
export const ITEM_FLAG_SOCKETED = 0x00000800
export const ITEM_FLAG_NEWITEM = 0x00002000
export const ITEM_FLAG_ISEAR = 0x00010000
export const ITEM_FLAG_STARTERITEM = 0x00020000
export const ITEM_FLAG_COMPACT = 0x00200000
export const ITEM_FLAG_ETHEREAL = 0x00400000
export const ITEM_FLAG_PERSONALIZED = 0x01000000
export const ITEM_FLAG_SIMPLE_EXTENDED = 0x02000000
export const ITEM_FLAG_RUNEWORD = 0x04000000

/**
 * Exact valid `S2C 0x9C` item actions (`D2Client.dll 0x6fb5e080`, index table `0x6fb5e1c0`,
 * jump table `0x6fb5e18c`). All other actions in `0x00..0x17` hit fatal assert `0xF6D` (`0x6fb5e0b7`).
 */
export const D2GS_0X9C_VALID_ACTIONS: ReadonlySet<number> = new Set([
  0x00, 0x01, 0x02, 0x03, 0x04, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x12,
])

/**
 * Exact valid `S2C 0x9D` owned item actions (`D2Client.dll 0x6fb5e870`, index table `0x6fb5e9a0`,
 * jump table `0x6fb5e970`). All other actions in `0x00..0x17` hit fatal assert `0xFB7` (`0x6fb5e8a8`).
 */
export const D2GS_0X9D_VALID_ACTIONS: ReadonlySet<number> = new Set([
  0x05, 0x06, 0x07, 0x08, 0x09, 0x11, 0x13, 0x14, 0x15, 0x16, 0x17,
])

/** Returns whether `action` is dispatched (non-assert) by v1.13c `D2Client.dll` for `opcode`. */
export function isValidItemActionForOpcode(opcode: 0x9c | 0x9d, action: number): boolean {
  return opcode === 0x9c ? D2GS_0X9C_VALID_ACTIONS.has(action) : D2GS_0X9D_VALID_ACTIONS.has(action)
}

/**
 * Resolves the logical `ItemContainer` from D2GS `0x9C` / `0x9D` header fields (`action`, `ownerType`)
 * and bitstream fields (`location`, `storePage`).
 */
export function resolveItemContainer(
  opcode: 0x9c | 0x9d,
  action: number,
  ownerType: UnitType | undefined,
  location: number,
  storePage: number,
): ItemContainer {
  // Socket action (0x9D action 0x13 -> D2Client.dll 0x6fb33880) or location 6.
  // Note: 0x9C action 0x0A (0x6fb32320) is an in-place item reload, NOT socketing.
  if (action === 0x13 || (action !== 0x0a && location === 6)) {
    return 'socket'
  }
  // 0x9D action 0x11 AutoUnequip (D2Client.dll 0x6fb35710): unequips from body slot into inventory
  // page 0 (bitstream storePage 1) via D2Common.#11107/#10405/#10058 — never belt.
  if (action === 0x11) {
    return 'inventory'
  }
  // Cursor actions (0x01 GroundToCursor, 0x12 ToCursor on login/rejoin per D2Game.dll 0x6fc3efa0,
  // 0x16 D2Client.dll 0x6fb33790) or location 4 (IMODE_ONCURSOR, including 0x02 from INVMODE_PutInCursor
  // on Charsi Imbue 0x6fce0310 and 0x09 SwapBodyItem IFLAG_SWITCHOUT 0x6fb34300)
  if (
    action === 0x01 ||
    action === 0x12 ||
    action === 0x16 ||
    (location === 4 && action !== 0x03 && action !== 0x04)
  ) {
    return 'cursor'
  }
  // Ground actions (0x00 AddToGround, 0x02 DropToGround, 0x03 OnGround) or location 3/5
  if (action === 0x00 || action === 0x02 || action === 0x03 || location === 3 || location === 5) {
    return 'ground'
  }
  // Shop actions (0x0B AddToShop, 0x0C RemoveFromShop)
  if (action === 0x0b || action === 0x0c) {
    return 'shop'
  }
  // Belt actions (0x0E AddToBelt, 0x0F RemoveFromBelt, 0x10 SwapInBelt) or location 2
  if (action === 0x0e || action === 0x0f || action === 0x10 || location === 2) {
    return 'belt'
  }
  // Equipped on Merc (0x9D with ownerType === 1 Monster/Merc)
  if (opcode === 0x9d && (ownerType === 1 || ownerType === 'monster')) {
    return 'merc'
  }
  // Equipped on Player (0x06..0x09, 0x14 AutoEquip/ToBody 0x6fb354e0, 0x17 WeaponSwitch 0x6fb369b0, or location 1)
  if (
    action === 0x06 ||
    action === 0x07 ||
    action === 0x08 ||
    action === 0x09 ||
    action === 0x14 ||
    action === 0x17 ||
    location === 1
  ) {
    return 'equipment'
  }
  // Stored in container (location === 0):
  // Raw 3-bit storePage in bitstream (`bInvPage + 1`, D2Common.dll 0x6fd7c158 / 0x6fd7a6d0):
  // 1 = Inventory (bInvPage 0), 2 = Partner Trade Offer (bInvPage 1), 3 = Self Trade Offer (bInvPage 2),
  // 4 = Cube (bInvPage 3), 5 = Stash (bInvPage 4)
  switch (storePage) {
    case 1:
    case 0:
      return 'inventory'
    case 2:
    case 3:
      return 'trade'
    case 4:
      return 'cube'
    case 5:
      return 'stash'
    default:
      return 'inventory'
  }
}
