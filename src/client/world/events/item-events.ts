/**
 * Cursor, special-item, item-flag, and item-relate event handlers.
 */

import {
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_ETHEREAL,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_INSOCKET,
  ITEM_FLAG_PERSONALIZED,
  ITEM_FLAG_RUNEWORD,
  ITEM_FLAG_SOCKETED,
  ITEM_FLAG_TARGETING,
  unitTypeFromId,
  unitTypeToId,
  type ItemData,
  type UnitTypeId,
} from '../../../netproto/index.ts'
import { makeUnitKey } from '../client-unit.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { ServerEventOf } from './event-types.ts'
import {
  clearItemTempState0x36,
  clearUnitTempState0x36_0x6FB31AA0,
  collectItemCopiesEverywhere,
  findWorldItemById,
  findWorldItemInOwnerContainer,
  ITEM_FLAG_BROKEN,
  maybeCompleteNpcShopSellTx0x6FAF7AB0,
  pruneDeactivatedItemId,
  recalcUnitEquipment0x6FB32FE0,
  setItemFlagBit0x6FD73900,
  syncItemBrokenFlagEverywhere,
  type ItemOwnerScope,
  type MutableItemData,
} from './shared-item-helpers.ts'
import { isHirelingMonsterClassId113c, resolveOwnMercId113c } from './shared-monster-helpers.ts'

/** `pItemData+0x18` bitmask flags not re-exported by `netproto/index.ts` (matching `D2Common.dll 0x6fd7c4c3`). */

const ITEM_FLAG_EQUIPPED = 0x00000001

/** S2C 0x7D flag that clears `ITEM_FLAG_BROKEN` (0x100) (D2Client.dll 0x6fb34ec0). */

const ITEM_FLAG_REPAIRED = 0x00000200

const ITEM_FLAG_NEWITEM = 0x00002000

/** S2C 0x3F icon table that auto-opens the inventory panel (`D2Client.dll 0x6fba9e94 = 2`, `0x6fba9e98 = {0, 2}`). */

const CURSOR_AUTO_OPEN_INV_ICONS_113C = new Set<number>([0, 2])

const ITEM_FLAG_ISEAR = 0x00010000

const ITEM_FLAG_STARTERITEM = 0x00020000

/** Syncs all cached `ItemData` booleans from the single-source-of-truth `pItemData+0x18` bitmask (`D2Client.dll 0x6fb321b0`). */

function syncItemDataBooleansFromRawFlags(item: ItemData, rawFlags: number): void {
  const m = item as MutableItemData
  const compact = (rawFlags & ITEM_FLAG_COMPACT) !== 0
  m.equipped = (rawFlags & ITEM_FLAG_EQUIPPED) !== 0
  m.inSocket = (rawFlags & ITEM_FLAG_INSOCKET) !== 0
  m.identified = (rawFlags & ITEM_FLAG_IDENTIFIED) !== 0
  m.broken = (rawFlags & ITEM_FLAG_BROKEN) !== 0
  m.socketed = (rawFlags & ITEM_FLAG_SOCKETED) !== 0
  m.newItem = (rawFlags & ITEM_FLAG_NEWITEM) !== 0
  m.isEar = (rawFlags & ITEM_FLAG_ISEAR) !== 0
  m.starterItem = (rawFlags & ITEM_FLAG_STARTERITEM) !== 0
  m.compact = compact
  m.simple = compact
  m.ethereal = (rawFlags & ITEM_FLAG_ETHEREAL) !== 0
  m.personalized = (rawFlags & ITEM_FLAG_PERSONALIZED) !== 0
  m.runeword = (rawFlags & ITEM_FLAG_RUNEWORD) !== 0
}

export function handleCursorClear(world: ClientWorldInternal, ev: ServerEventOf<'CursorClear'>, nowMs?: number): void {
  // S2C 0x42 ClearCursor (D2Client.dll 0x6fb5db70 -> 0x6fb32f50):
  // Looks up unit via 0x6fb54e20 and requires unit != NULL && unit === g_pPlayerUnit ([0x6fbcbbfc]);
  // clears cursor item (#10466), resets cursor targeting globals (0x6fac62d0), frees item unit
  // (0x6fb56ef0), and triggers 0x6faf7ab0 when the freed item matches a pending sold-item tracker.
  const isValidType =
    typeof ev.unitType === 'string' ||
    (typeof ev.unitType === 'number' && Number.isInteger(ev.unitType) && ev.unitType >= 0 && ev.unitType <= 5)
  if (!isValidType) return
  const uType = unitTypeFromId(ev.unitType)
  const uId = (Number(ev.id ?? 0) >>> 0)
  if (
    uType === 'player' &&
    world.selfId !== 0 &&
    uId === (world.selfId >>> 0) &&
    world.getUnit('player', world.selfId) !== undefined
  ) {
    const cleared = world._containers.clearCursor()
    if (cleared) {
      world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      world._units.delete(makeUnitKey('item', cleared.id))
      pruneDeactivatedItemId(world, cleared.id, 0, world.selfId)
      maybeCompleteNpcShopSellTx0x6FAF7AB0(world, cleared.id, nowMs)
    }
  }
}

export function handleUseSpecialItem(world: ClientWorldInternal, ev: ServerEventOf<'UseSpecialItem'>): void {
  // S2C 0x7C UseSpecialItem (D2Client.dll 0x6fb5d2a0 -> 0x6fb31aa0):
  // Looks up existing client unit (any type 0..5) via 0x6fb54e20; if state 0x36 (54, uninterruptable)
  // StatList exists, removes it (dual-writing _self for local player) and calls D2Common.#10819
  // (skipping unit types 4=item and 5=tile).
  const isValidType =
    typeof ev.unitType === 'string' ||
    (typeof ev.unitType === 'number' && Number.isInteger(ev.unitType) && ev.unitType >= 0 && ev.unitType <= 5)
  if (!isValidType) return
  const uId = Number(ev.id ?? 0) >>> 0
  const unit = world.getUnit(ev.unitType, uId)
  if (unit) {
    clearUnitTempState0x36_0x6FB31AA0(world, unit)
  }
}

export function handleCursorItemAssign(world: ClientWorldInternal, ev: ServerEventOf<'CursorItemAssign'>): void {
  // S2C 0x3F AssignCursorItem (D2Client.dll 0x6fb5f910 -> 0x6fb36a40):
  // - skillId === 0xFFFF && icon === 0xFF (0x6fb36ce2): cancel cursor mode, clear ITEM_FLAG_TARGETING
  //   (0x4 via D2Common.#10977) and temporary state 0x36 (0x6fb31aa0), reset [0x6fbcb834/54/58/64].
  // - skillId === 0xFFFF && icon !== 0xFF (0x6fb36d52): auto-open inventory only if icon in {0, 2},
  //   lookup item globally (0x6fbbae08), set ITEM_FLAG_TARGETING (0x4), enter cursor mode 6.
  // - skillId !== 0xFFFF (0x6fb36a56): auto-open inventory only if icon in {0, 2},
  //   lookup item globally, enter cursor mode 6 WITHOUT modifying ITEM_FLAG_TARGETING.
  const icon = (ev.icon ?? 0) & 0xff
  const itemId = (ev.itemId ?? 0) >>> 0
  const skillId = (ev.skillId ?? 0xffff) & 0xffff
  if (skillId === 0xffff && icon === 0xff) {
    const item = findWorldItemById(world._containers, itemId)
    if (item) {
      setItemFlagBit0x6FD73900(item, ITEM_FLAG_TARGETING, false)
      world._containers.revision++
      world._containers.hudRevision++
    }
    clearItemTempState0x36(world, itemId)
    world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
    world._pendingCursorItemAssign = {
      cancelled: true,
      icon: 0,
      itemId,
      skillId,
      autoOpenInventory: false,
      itemFound: item !== undefined,
    }
    return
  }
  const autoOpenInventory = CURSOR_AUTO_OPEN_INV_ICONS_113C.has(icon) && !world.isSelfDead
  const item = findWorldItemById(world._containers, itemId)
  if (item) {
    if (skillId === 0xffff) {
      setItemFlagBit0x6FD73900(item, ITEM_FLAG_TARGETING, true)
      world._containers.revision++
      world._containers.hudRevision++
    }
    world._cursorTargetState = { itemId, icon, skillId, mode: 6, state: 6 }
  }
  if (item || autoOpenInventory) {
    world._pendingCursorItemAssign = {
      cancelled: false,
      icon,
      itemId,
      skillId,
      autoOpenInventory,
      itemFound: item !== undefined,
    }
  }
}

export function handleItemFlagUpdate(world: ClientWorldInternal, ev: ServerEventOf<'ItemFlagUpdate'>): void {
  // S2C 0x7D SetItemState (D2Client.dll 0x6fb5e1f0 -> 0x6fb34df0):
  //   flag == IFLAG_BROKEN (0x100)   -> ITEMS_SetItemFlag(pItem, 0x100, enabled)
  //   flag == IFLAG_REPAIRED (0x200) -> ITEMS_SetItemFlag(pItem, 0x100, 0)
  //   any other flag                 -> ignored (never IFLAG_IDENTIFIED, #1006)
  if (ev.direct === true) {
    // S2C 0x40 SetItemFlags (D2Client.dll 0x6fb5d340 -> 0x6fb321b0): D2Common.#10977(item, flag, enabled)
    // updates pItemData+0x18 directly; sync every derived ItemData boolean across all copies.
    const dItem = findWorldItemById(world._containers, ev.itemId, world)
    if (!dItem) return
    for (const t of collectItemCopiesEverywhere(world, dItem)) {
      setItemFlagBit0x6FD73900(t, ev.flag, ev.enabled !== 0)
      const nextRaw = typeof t.rawFlags === 'number' ? t.rawFlags : 0
      syncItemDataBooleansFromRawFlags(t, nextRaw)
    }
    world.invalidatePlayerLightCache()
    world.syncPlayerSetBonusStates(world.selfId)
    world._containers.revision++
    world._containers.hudRevision++
    return
  }
  // D2Client.dll 0x6fb34df1..0x6fb34e63: validate owner (u8@1, u32@2) via 0x6fb54e20 and resolve the
  // item strictly within that owner's container first so colliding remote IDs never mutate local gear.
  const ownerType = Number(ev.ownerType)
  if (!Number.isInteger(ownerType) || ownerType < 0 || ownerType > 5) return
  const owner = world.getUnit(ownerType as UnitTypeId, Number(ev.ownerId) >>> 0)
  if (!owner) return
  const ownMercId7d = resolveOwnMercId113c(world)
  const isRemotePlayer7d =
    owner.unitType === 'player' && (world.selfId === 0 || owner.id !== world.selfId)
  const isRemoteMonster7d =
    owner.unitType === 'monster' && (ownMercId7d === 0 || owner.id !== ownMercId7d)
  const isRemoteHireling7d =
    isRemoteMonster7d &&
    ((owner.flags & 0x200) !== 0 ||
      ((world.npcMotion.getUnit(owner.id)?.dwFlags ?? 0) & 0x200) !== 0 ||
      isHirelingMonsterClassId113c(owner.classId) ||
      world._containers.remoteEquipmentByMercId.has(owner.id) ||
      world._pets.get(owner.id)?.petType === 7)
  const ownedItem = findWorldItemInOwnerContainer(world, ev.itemId, owner)
  let item = ownedItem
  let flagOwnerScope: ItemOwnerScope | undefined = ownedItem
    ? { unitType: owner.unitType, id: owner.id }
    : undefined
  if (!item) {
    if (
      (isRemotePlayer7d || isRemoteHireling7d) &&
      world._containers.isHeldInLocalPlayerContainer(ev.itemId)
    ) {
      return
    }
    item = findWorldItemById(world._containers, ev.itemId, world)
    if (!item) return
  }
  const isSelfPlayer7d =
    owner.unitType === 'player' && world.selfId !== 0 && owner.id === world.selfId
  const skipLocalPlayerFlagWrite =
    !ownedItem &&
    !isSelfPlayer7d &&
    world._containers.isHeldInPlayerNonMercContainer(ev.itemId)
  if (ev.flag === ITEM_FLAG_BROKEN) {
    // 0x6fb34e85..0x6fb34eb6: #10977(item, 0x100, enabled), 0x6fb193c0 / 0x6fb32610 / 0x6fb1a220
    // (unload visual component + detach statlist #11127), #10600(owner, item, 1, 1), 0x6fb32fe0(owner).
    if (!skipLocalPlayerFlagWrite) {
      syncItemBrokenFlagEverywhere(world, item, ev.enabled !== 0, flagOwnerScope)
    }
    owner.componentRefreshSeq++
    owner.deactivatedItemIds.add(item.id)
    owner.itemStatSyncSeq++
    recalcUnitEquipment0x6FB32FE0(world, owner)
    world._containers.revision++
    world._containers.hudRevision++
  } else if (ev.flag === ITEM_FLAG_REPAIRED) {
    // 0x6fb34ec0..0x6fb34eef: #10977(item, 0x100, 0), 0x6fb325b0 (reload visual component unless
    // bodyLoc is swap slot 11/12), #10600(owner, item, 0, 0), 0x6fb32fe0(owner).
    if (!skipLocalPlayerFlagWrite) {
      syncItemBrokenFlagEverywhere(world, item, false, flagOwnerScope)
    }
    const bodyLoc =
      item.bodyLoc ?? item.equippedSlot ?? (item as { equipSlot?: number }).equipSlot ?? 0
    if (bodyLoc !== 11 && bodyLoc !== 12) {
      owner.componentRefreshSeq++
    }
    owner.deactivatedItemIds.delete(item.id)
    owner.itemStatSyncSeq++
    recalcUnitEquipment0x6FB32FE0(world, owner)
    world._containers.revision++
    world._containers.hudRevision++
  }
}

export function handleItemRelate(world: ClientWorldInternal, ev: ServerEventOf<'ItemRelate'>): void {
  // S2C 0x47 RefreshUnitItems1 / 0x48 RefreshUnitItems2 (D2Client.dll 0x6fb5e2b0 / 0x6fb5e260):
  // Reads raw unitType (u8@1) and host unitId (u32@3), looks up via 0x6fb54e20 (rejecting >5 or miss),
  // and calls 0x6fb32fe0 (equipped-item reqs / IFLAG_NOEQUIP 0x4000, set bonuses, light, anim speed).
  // Never modifies stats or IFLAG_IDENTIFIED (#1006).
  const rawType =
    ev.rawUnitType !== undefined
      ? Number(ev.rawUnitType)
      : ev.unitType !== undefined
        ? typeof ev.unitType === 'string'
          ? unitTypeToId(ev.unitType)
          : Number(ev.unitType)
        : Number(ev.param ?? 0) & 0xff
  if (!Number.isInteger(rawType) || rawType < 0 || rawType > 5) return
  const hostUnitId = Number(ev.unitId ?? ev.itemId ?? 0) >>> 0
  const hostUnit = world.getUnit(rawType as UnitTypeId, hostUnitId)
  if (!hostUnit) return
  recalcUnitEquipment0x6FB32FE0(world, hostUnit)
}
