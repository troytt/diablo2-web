/**
 * Shared item container, flag-sync, and equipment recalculation helpers for world event handlers.
 */

import type { CharClassId, ItemData, UnitType } from '../../../netproto/index.ts'
import {
  computeItemRequirements113c,
  getItemBaseEquipMeta113c,
  getItemTypeEquipMeta113c,
  type EquipCandidateItem113c,
} from '../../../common/items/equip-req-113c.ts'
import { isItemInactive113c, itemTypeIsA } from '../../../common/items/item-types.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { ClientInventoryManager } from '../inventory.ts'
import { CLASS_ID_TO_CODE } from '../hud-skill-bonuses.ts'
import type { ClientUnit } from '../client-unit.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { resolveOwnMercId113c, syncMonsterNpcMotionState113c } from './shared-monster-helpers.ts'

export const ITEM_FLAG_BROKEN = 0x00000100

/** `pItemData+0x18` flag cleared alongside `ITEM_FLAG_TARGETING` by S2C 0x3E when stat 0x46 > 0 (`0x6fb35a7b`). */

export const ITEM_FLAG_NOEQUIP = 0x00004000

export function findWorldItemById(
  containers: ClientInventoryManager,
  itemId: number,
  world?: ClientWorldInternal,
): ItemData | undefined {
  const direct =
    containers.allById.get(itemId) ??
    containers.inventory.get(itemId) ??
    containers.equipment.get(itemId) ??
    containers.belt.get(itemId) ??
    containers.cube.get(itemId) ??
    containers.stash.get(itemId) ??
    (containers.cursor?.id === itemId ? containers.cursor : undefined) ??
    (Map.prototype.get.call(containers.merc, itemId) as ItemData | undefined) ??
    containers.ground.get(itemId) ??
    containers.shop.get(itemId) ??
    containers.tradeSelf.get(itemId) ??
    containers.tradePartner.get(itemId)
  if (direct) return direct
  for (const playerSlots of containers.remoteEquipmentByPlayerId.values()) {
    for (const eq of playerSlots.values()) {
      if (eq.id === itemId) return eq
    }
  }
  if (containers.remoteEquipmentByMercId) {
    for (const mercSlots of containers.remoteEquipmentByMercId.values()) {
      for (const eq of mercSlots.values()) {
        if (eq.id === itemId) return eq
      }
    }
  }
  for (const children of containers.sockets.values()) {
    const found = children.find((c) => c.id === itemId)
    if (found) return found
  }
  return world?.getUnit('item', itemId)?.itemData
}

/**
 * `D2Client.dll 0x6fb31aa0`: inspects unit for temporary state/StatList `0x36` (54, uninterruptable,
 * `D2Common.#10871`); when present, clears and frees it (`#10945`/`#11111`/`#11108`), mirrors to `_self`
 * for the local player, and calls `D2Common.#10819` (`0x6fd83110`: refreshes anim/velocity for unit
 * types `0..3`, skipping `item` = 4 and `tile` = 5).
 */
export function clearUnitTempState0x36_0x6FB31AA0(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  const hadState36 =
    unit.states.has(0x36) ||
    unit.stats.getStateStats(0x36) !== undefined ||
    (isSelf && (world._self.states.has(0x36) || world._self.stats.getStateStats(0x36) !== undefined))
  if (!hadState36) return false
  unit.states.remove(0x36)
  unit.stats.removeStateStats(0x36)
  if (isSelf) {
    world._self.states.delete(0x36)
    world._self.stats.removeStateStats(0x36)
  }
  // D2Common.#10819 (0x6fd83120..0x6fd83132): skips dwType >= 5 (tile) and dwType == 4 (item).
  if (unit.unitType === 'player') {
    const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
    if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
      world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    }
    unit.animRefreshSeq++
  } else if (unit.unitType === 'monster') {
    syncMonsterNpcMotionState113c(world, unit)
    unit.animRefreshSeq++
  } else if (unit.unitType === 'object' || unit.unitType === 'missile') {
    unit.animRefreshSeq++
  }
  return true
}

/** `D2Client.dll 0x6fb31aa0`: clears temporary state/statlist `0x36` on an item unit (ground or container) if present. */

export function clearItemTempState0x36(world: ClientWorldInternal, itemId: number): void {
  const unit = world.getUnit('item', itemId)
  if (unit) {
    clearUnitTempState0x36_0x6FB31AA0(world, unit)
  }
  const containerItem = world._containers.allById.get(itemId) as
    | (ItemData & { tempState36?: boolean; states?: Set<number> })
    | undefined
  if (containerItem) {
    if (containerItem.tempState36) {
      containerItem.tempState36 = false
    }
    if (containerItem.states instanceof Set) {
      containerItem.states.delete(0x36)
    }
  }
}

/** `D2Common.#10977` (`0x6fd73900`): sets or clears `flag` on `pItemData+0x18` (`rawFlags` / numeric `flags`). */

export function setItemFlagBit0x6FD73900(item: ItemData, flag: number, enabled: boolean): boolean {
  const baseRaw =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  const nextRaw = (enabled ? baseRaw | flag : baseRaw & ~flag) >>> 0
  ;(item as MutableItemData).rawFlags = nextRaw
  if (typeof item.flags === 'number') {
    ;(item as MutableItemData).flags = (enabled ? item.flags | flag : item.flags & ~flag) >>> 0
  }
  return nextRaw !== baseRaw
}

export interface ItemOwnerScope {
  readonly unitType: UnitType
  readonly id: number
}

function itemMatchesOwnerScope(item: ItemData, scope: ItemOwnerScope): boolean {
  if (item.ownerId === undefined || item.ownerId === 0) return false
  if ((item.ownerId >>> 0) !== (scope.id >>> 0)) return false
  if (scope.unitType === 'player') {
    return item.ownerType === undefined || item.ownerType === 0 || item.ownerType === 'player'
  }
  if (scope.unitType === 'monster') {
    return item.ownerType === 1 || item.ownerType === 'monster'
  }
  return item.ownerType === scope.unitType
}

/** Finds an item exclusively within the specified owner unit's container(s) so colliding IDs stay isolated. */

export function findWorldItemInOwnerContainer(
  world: ClientWorldInternal,
  itemId: number,
  owner: ClientUnit,
): ItemData | undefined {
  const c = world._containers
  if (owner.unitType === 'player') {
    const isSelf = world.selfId !== 0 && owner.id === world.selfId
    if (!isSelf) {
      const remoteSlots = c.remoteEquipmentByPlayerId.get(owner.id)
      if (remoteSlots) {
        for (const eq of remoteSlots.values()) {
          if (eq.id === itemId) return eq
        }
      }
      return undefined
    }
    const localDirect =
      c.equipment.get(itemId) ??
      c.inventory.get(itemId) ??
      c.belt.get(itemId) ??
      c.stash.get(itemId) ??
      c.cube.get(itemId) ??
      c.tradeSelf.get(itemId) ??
      (c.cursor?.id === itemId ? c.cursor : undefined)
    if (localDirect) return localDirect
    for (const children of c.sockets.values()) {
      for (const child of children) {
        if (child.id === itemId) return child
      }
    }
    return undefined
  }
  if (owner.unitType === 'monster') {
    const ownMercId = resolveOwnMercId113c(world)
    if (ownMercId !== 0 && owner.id === ownMercId) {
      const directMerc = Map.prototype.get.call(c.merc, itemId) as ItemData | undefined
      if (directMerc && directMerc.id === itemId) return directMerc
      for (const eq of c.mercBySlot.values()) {
        if (eq.id === itemId) return eq
      }
    }
    const remoteMercSlots = c.remoteEquipmentByMercId?.get(owner.id)
    if (remoteMercSlots) {
      for (const eq of remoteMercSlots.values()) {
        if (eq.id === itemId) return eq
      }
    }
    return undefined
  }
  return undefined
}

/**
 * Collects the primary item and any distinct mirror copies across containers and the item unit table.
 * When `ownerScope` is supplied (e.g. `0x7D SetItemState` / `0x6FB32FE0`), restricts updates strictly
 * to that owner's containers so colliding remote item IDs can never mutate local player equipment flags.
 */
function addItemCopyFromMap(targets: Set<ItemData>, map: ReadonlyMap<number, ItemData> | undefined, id: number): void {
  if (!map) return
  const direct = Map.prototype.get.call(map, id) as ItemData | undefined
  if (direct && direct.id === id) targets.add(direct)
}

function addItemCopyFromSlotMap(targets: Set<ItemData>, map: ReadonlyMap<number, ItemData> | undefined, id: number): void {
  if (!map) return
  for (const entry of Map.prototype.values.call(map) as Iterable<ItemData>) {
    if (entry && entry.id === id) targets.add(entry)
  }
}

export function collectItemCopiesEverywhere(
  world: ClientWorldInternal,
  item: ItemData,
  ownerScope?: ItemOwnerScope,
): Set<ItemData> {
  const id = item.id
  const targets = new Set<ItemData>([item])
  const c = world._containers
  const unitCopy = world.getUnit('item', id)?.itemData
  if (ownerScope) {
    const isSelf = ownerScope.unitType === 'player' && world.selfId !== 0 && ownerScope.id === world.selfId
    const ownMercId = resolveOwnMercId113c(world)
    const isOwnMerc = ownerScope.unitType === 'monster' && ownMercId !== 0 && ownerScope.id === ownMercId
    if (isSelf) {
      addItemCopyFromMap(targets, c.equipment, id)
      addItemCopyFromSlotMap(targets, c.equipmentBySlot, id)
      addItemCopyFromMap(targets, c.inventory, id)
      addItemCopyFromMap(targets, c.stash, id)
      addItemCopyFromMap(targets, c.cube, id)
      addItemCopyFromMap(targets, c.belt, id)
      addItemCopyFromSlotMap(targets, c.beltBySlot, id)
      addItemCopyFromMap(targets, c.tradeSelf, id)
      if (c.cursor && c.cursor.id === id) targets.add(c.cursor)
      for (const children of c.sockets.values()) {
        for (const child of children) {
          if (child.id === id) targets.add(child)
        }
      }
      addItemCopyFromMap(targets, c.allById, id)
      if (unitCopy && (!unitCopy.ownerId || itemMatchesOwnerScope(unitCopy, ownerScope))) {
        targets.add(unitCopy)
      }
      return targets
    }
    if (ownerScope.unitType === 'player') {
      addItemCopyFromSlotMap(targets, c.remoteEquipmentByPlayerId.get(ownerScope.id), id)
      const allCopy = c.allById.get(id)
      if (allCopy && !c.isHeldInLocalPlayerContainer(id) && itemMatchesOwnerScope(allCopy, ownerScope)) {
        targets.add(allCopy)
      }
      if (unitCopy && itemMatchesOwnerScope(unitCopy, ownerScope)) {
        targets.add(unitCopy)
      }
      return targets
    }
    if (isOwnMerc) {
      addItemCopyFromMap(targets, c.merc, id)
      addItemCopyFromSlotMap(targets, c.mercBySlot, id)
      if (!c.isHeldInPlayerNonMercContainer(id)) {
        addItemCopyFromMap(targets, c.allById, id)
      }
      if (unitCopy && itemMatchesOwnerScope(unitCopy, ownerScope)) {
        targets.add(unitCopy)
      }
      return targets
    }
    if (ownerScope.unitType === 'monster') {
      addItemCopyFromSlotMap(targets, c.remoteEquipmentByMercId?.get(ownerScope.id), id)
      const allCopy = c.allById.get(id)
      if (allCopy && !c.isHeldInLocalPlayerContainer(id) && itemMatchesOwnerScope(allCopy, ownerScope)) {
        targets.add(allCopy)
      }
      if (unitCopy && itemMatchesOwnerScope(unitCopy, ownerScope)) {
        targets.add(unitCopy)
      }
      return targets
    }
  }
  addItemCopyFromMap(targets, c.allById, id)
  addItemCopyFromMap(targets, c.equipment, id)
  addItemCopyFromSlotMap(targets, c.equipmentBySlot, id)
  addItemCopyFromMap(targets, c.merc, id)
  addItemCopyFromSlotMap(targets, c.mercBySlot, id)
  addItemCopyFromMap(targets, c.inventory, id)
  addItemCopyFromMap(targets, c.stash, id)
  addItemCopyFromMap(targets, c.cube, id)
  addItemCopyFromMap(targets, c.belt, id)
  addItemCopyFromSlotMap(targets, c.beltBySlot, id)
  addItemCopyFromMap(targets, c.ground, id)
  addItemCopyFromMap(targets, c.tradeSelf, id)
  addItemCopyFromMap(targets, c.tradePartner, id)
  addItemCopyFromMap(targets, c.shop, id)
  if (c.cursor && c.cursor.id === id) targets.add(c.cursor)
  for (const children of c.sockets.values()) {
    for (const child of children) {
      if (child.id === id) targets.add(child)
    }
  }
  for (const playerSlots of c.remoteEquipmentByPlayerId.values()) {
    for (const eq of playerSlots.values()) {
      if (eq.id === id) targets.add(eq)
    }
  }
  if (c.remoteEquipmentByMercId) {
    for (const mercSlots of c.remoteEquipmentByMercId.values()) {
      for (const eq of mercSlots.values()) {
        if (eq.id === id) targets.add(eq)
      }
    }
  }
  if (unitCopy) targets.add(unitCopy)
  return targets
}

/** Synchronizes a `pItemData+0x18` bit flag across the primary item and matching container/unit copies. */

export function syncItemFlagEverywhere(
  world: ClientWorldInternal,
  item: ItemData,
  flag: number,
  enabled: boolean,
  ownerScope?: ItemOwnerScope,
): boolean {
  let changed = false
  for (const t of collectItemCopiesEverywhere(world, item, ownerScope)) {
    if (setItemFlagBit0x6FD73900(t, flag, enabled)) changed = true
  }
  return changed
}

/** Synchronizes `ITEM_FLAG_BROKEN` (0x100) and `broken` boolean across matching container/unit copies. */

export function syncItemBrokenFlagEverywhere(
  world: ClientWorldInternal,
  item: ItemData,
  broken: boolean,
  ownerScope?: ItemOwnerScope,
): void {
  for (const t of collectItemCopiesEverywhere(world, item, ownerScope)) {
    setItemFlagBit0x6FD73900(t, ITEM_FLAG_BROKEN, broken)
    ;(t as MutableItemData).broken = broken
  }
}

/** Removes a freed, unequipped, or re-synced active item ID from detached-StatList tracking sets. */

export function pruneDeactivatedItemId(
  world: ClientWorldInternal,
  itemId: number,
  ownerType?: UnitType | number | undefined,
  ownerId?: number | undefined,
): void {
  const hasExplicitOwner = ownerId !== undefined && ownerId !== 0
  if (hasExplicitOwner) {
    const validType =
      typeof ownerType === 'string' ||
      (typeof ownerType === 'number' && Number.isInteger(ownerType) && ownerType >= 0 && ownerType <= 5)
    if (validType) {
      world.getUnit(ownerType as UnitType, ownerId >>> 0)?.deactivatedItemIds.delete(itemId)
    }
    const isExplicitRemotePlayer =
      (ownerType === 0 || ownerType === 'player') && (world.selfId === 0 || ownerId !== world.selfId)
    const ownMercId = resolveOwnMercId113c(world)
    const isExplicitRemoteMerc =
      (ownerType === 1 || ownerType === 'monster') && (ownMercId === 0 || ownerId !== ownMercId)
    if (isExplicitRemotePlayer || isExplicitRemoteMerc) {
      return
    }
  }
  if (world.selfId !== 0) {
    world.getUnit('player', world.selfId)?.deactivatedItemIds.delete(itemId)
  }
  const ownMercId = resolveOwnMercId113c(world)
  if (ownMercId !== 0) {
    world.getUnit('monster', ownMercId)?.deactivatedItemIds.delete(itemId)
  }
}

export function getEquipSlot113c(item: ItemData): number {
  return item.bodyLoc ?? item.equippedSlot ?? (item as { readonly equipSlot?: number }).equipSlot ?? 0
}

export function isBrokenItem113c(item: ItemData): boolean {
  const raw =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  return item.broken === true || (raw & ITEM_FLAG_BROKEN) !== 0
}

export function hasNoEquipFlag113c(item: ItemData): boolean {
  const raw =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  return (raw & ITEM_FLAG_NOEQUIP) !== 0
}

/**
 * `D2Client.dll 0x6fb31c49..0x6fb31c89` & `0x6fb331f1..0x6fb3322d` (`D2Common.#11144` / `#10744`):
 * quiver items (`bowq`/`xboq` and descendants) require a matching missile weapon (`bow`/`xbow`) in
 * the opposite hand slot (checks slot 4 first; if that is the item itself, checks slot 5).
 */
function isQuiverCompatible0x6FB31C30(eq: ItemData, equipped: readonly ItemData[]): boolean {
  if (!eq.code) return true
  const base = getItemBaseEquipMeta113c(eq.code)
  if (!base || !base.type) return true
  const typeMeta = getItemTypeEquipMeta113c(base.type)
  const requiredWeaponType =
    typeMeta?.quiver ||
    (itemTypeIsA(base.type, 'bowq') ? 'bow' : itemTypeIsA(base.type, 'xboq') ? 'xbow' : '')
  if (!requiredWeaponType) return true
  let slot4: ItemData | undefined
  let slot5: ItemData | undefined
  for (let i = 0; i < equipped.length; i++) {
    const it = equipped[i]!
    const slot = getEquipSlot113c(it)
    if (slot === 4 && slot4 === undefined) slot4 = it
    else if (slot === 5 && slot5 === undefined) slot5 = it
  }
  const other = slot4 && slot4.id === eq.id ? slot5 : slot4
  if (!other || !other.code) return false
  const otherBase = getItemBaseEquipMeta113c(other.code)
  if (!otherBase) return false
  return (
    itemTypeIsA(otherBase.type, requiredWeaponType) ||
    (otherBase.type2 !== '' && itemTypeIsA(otherBase.type2, requiredWeaponType))
  )
}

export const CHARM_ITEM_CODES_113C = new Set(['cm1', 'cm2', 'cm3'])

type ItemRequirements113c = ReturnType<typeof computeItemRequirements113c>

interface CachedItemReqEntry {
  readonly playerClass: CharacterClassCode | undefined
  readonly includeWeaponSwap: boolean
  readonly code: string
  readonly bodyLoc: number | undefined
  readonly quality: number | undefined
  readonly level: number | undefined
  readonly ilvl: number | undefined
  readonly identified: boolean | undefined
  readonly ethereal: boolean | undefined
  readonly broken: boolean | undefined
  readonly reqLevel: number | undefined
  readonly statsRef: ItemData['stats']
  readonly statsLen: number
  readonly rwStatsRef: ItemData['runewordStats']
  readonly rwStatsLen: number
  readonly uniqueItemId: number | undefined
  readonly setItemId: number | undefined
  readonly magicPrefixId: number | undefined
  readonly magicSuffixId: number | undefined
  readonly autoAffixId: number | undefined
  readonly rareAffixesRef: ItemData['rareAffixes']
  readonly runeword: boolean | undefined
  readonly childrenRef: readonly ItemData[] | undefined
  readonly childrenLen: number
  readonly result: ItemRequirements113c
}

const itemReqCache = new WeakMap<ItemData, CachedItemReqEntry[]>()

function computeCachedItemRequirements113c(
  item: ItemData,
  sockets: ReadonlyMap<number, readonly ItemData[]>,
  playerClass: CharacterClassCode | undefined,
  includeWeaponSwap: boolean,
): ItemRequirements113c {
  const children = sockets.size > 0 ? sockets.get(item.id) : undefined
  const childrenLen = children ? children.length : 0
  const canCache = childrenLen === 0
  const extra = item as { readonly level?: number | undefined; readonly reqLevel?: number | undefined }
  const bodyLoc = item.bodyLoc ?? item.equippedSlot
  const level = extra.level ?? item.ilvl
  const statsLen = item.stats ? item.stats.length : 0
  const rwStatsLen = item.runewordStats ? item.runewordStats.length : 0
  if (canCache) {
    const entries = itemReqCache.get(item)
    if (entries !== undefined) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]!
        if (
          e.playerClass === playerClass &&
          e.includeWeaponSwap === includeWeaponSwap &&
          e.code === item.code &&
          e.bodyLoc === bodyLoc &&
          e.quality === item.quality &&
          e.level === level &&
          e.ilvl === item.ilvl &&
          e.identified === item.identified &&
          e.ethereal === item.ethereal &&
          e.broken === item.broken &&
          e.reqLevel === extra.reqLevel &&
          e.statsRef === item.stats &&
          e.statsLen === statsLen &&
          e.rwStatsRef === item.runewordStats &&
          e.rwStatsLen === rwStatsLen &&
          e.uniqueItemId === item.uniqueItemId &&
          e.setItemId === item.setItemId &&
          e.magicPrefixId === item.magicPrefixId &&
          e.magicSuffixId === item.magicSuffixId &&
          e.autoAffixId === item.autoAffixId &&
          e.rareAffixesRef === item.rareAffixes &&
          e.runeword === item.runeword &&
          e.childrenRef === children &&
          e.childrenLen === childrenLen
        ) {
          return e.result
        }
      }
    }
  }
  const result = computeItemRequirements113c(
    toEquipCandidate113c(item, sockets),
    includeWeaponSwap ? { playerClass, includeWeaponSwap: true } : { playerClass },
  )
  if (canCache) {
    const entry: CachedItemReqEntry = {
      playerClass,
      includeWeaponSwap,
      code: item.code,
      bodyLoc,
      quality: item.quality,
      level,
      ilvl: item.ilvl,
      identified: item.identified,
      ethereal: item.ethereal,
      broken: item.broken,
      reqLevel: extra.reqLevel,
      statsRef: item.stats,
      statsLen,
      rwStatsRef: item.runewordStats,
      rwStatsLen,
      uniqueItemId: item.uniqueItemId,
      setItemId: item.setItemId,
      magicPrefixId: item.magicPrefixId,
      magicSuffixId: item.magicSuffixId,
      autoAffixId: item.autoAffixId,
      rareAffixesRef: item.rareAffixes,
      runeword: item.runeword,
      childrenRef: children,
      childrenLen,
      result,
    }
    const entries = itemReqCache.get(item)
    if (entries !== undefined) {
      if (entries.length >= 4) entries.length = 0
      entries.push(entry)
    } else {
      itemReqCache.set(item, [entry])
    }
  }
  return result
}

interface CachedInventoryHasCharms {
  rev: number
  invSize: number
  hasCharms: boolean
}

const inventoryHasCharmsCache = new WeakMap<object, CachedInventoryHasCharms>()

function inventoryMayHaveCharms(containers: ClientWorldInternal['_containers']): boolean {
  const inv = containers.inventory
  if (inv.size === 0) return false
  const rev = containers.revision
  if (typeof rev === 'number') {
    const cached = inventoryHasCharmsCache.get(containers)
    if (cached !== undefined && cached.rev === rev && cached.invSize === inv.size) {
      return cached.hasCharms
    }
    let found = false
    for (const invItem of inv.values()) {
      if (invItem.code && CHARM_ITEM_CODES_113C.has(invItem.code.trim().toLowerCase())) {
        found = true
        break
      }
    }
    if (cached !== undefined) {
      cached.rev = rev
      cached.invSize = inv.size
      cached.hasCharms = found
    } else {
      inventoryHasCharmsCache.set(containers, { rev, invSize: inv.size, hasCharms: found })
    }
    return found
  }
  return true
}

function toEquipCandidate113c(
  item: ItemData,
  sockets: ReadonlyMap<number, readonly ItemData[]>,
): EquipCandidateItem113c {
  const children = sockets.get(item.id)
  const extra = item as { readonly level?: number | undefined; readonly reqLevel?: number | undefined }
  return {
    id: item.id,
    code: item.code,
    bodyLoc: item.bodyLoc ?? item.equippedSlot,
    quality: item.quality,
    level: extra.level ?? item.ilvl,
    ilvl: item.ilvl,
    identified: item.identified,
    ethereal: item.ethereal,
    broken: item.broken,
    reqLevel: extra.reqLevel,
    stats: item.stats,
    runewordStats: item.runewordStats,
    ...(children && children.length > 0
      ? { socketedItems: children.map((c) => toEquipCandidate113c(c, sockets)) }
      : {}),
    rawItemData: item,
  }
}

function sumAttrFromStatList(
  list: readonly { readonly statId: number; readonly value: number }[] | undefined,
  statId: 0 | 2,
  perLevelStat: number,
  level: number,
): number {
  if (!list) return 0
  let sum = 0
  for (let i = 0; i < list.length; i++) {
    const s = list[i]!
    if (s.statId === statId) sum += s.value
    else if (s.statId === perLevelStat && level > 0) sum += Math.floor((s.value * level) / 8)
  }
  return sum
}

function sumActiveItemAttrBonus(
  item: ItemData,
  sockets: ReadonlyMap<number, readonly ItemData[]>,
  statId: 0 | 2,
  level: number,
  deactivated: ReadonlySet<number>,
): number {
  if (item.identified === false || isItemInactive113c(item)) return 0
  if (deactivated.size > 0 && deactivated.has(item.id)) return 0
  const perLevelStat = statId === 0 ? 220 : 221
  let sum =
    sumAttrFromStatList(item.stats, statId, perLevelStat, level) +
    sumAttrFromStatList(item.runewordStats, statId, perLevelStat, level)
  if (sockets.size > 0) {
    const children = sockets.get(item.id)
    if (children) {
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!
        if (child.identified === false) continue
        sum += sumAttrFromStatList(child.stats, statId, perLevelStat, level)
      }
    }
  }
  return sum
}

function computeEquippedAttrTotals0x6FB32FE0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  baseStr: number,
  baseDex: number,
  level: number,
  activeCharms: readonly ItemData[],
  equipped: readonly ItemData[],
  sockets: ReadonlyMap<number, readonly ItemData[]>,
  hasSetItem: boolean,
  out: { str: number; dex: number },
): { str: number; dex: number } {
  let str = baseStr
  let dex = baseDex
  const deactivated = unit.deactivatedItemIds
  for (let i = 0; i < activeCharms.length; i++) {
    const ch = activeCharms[i]!
    str += sumActiveItemAttrBonus(ch, sockets, 0, level, deactivated)
    dex += sumActiveItemAttrBonus(ch, sockets, 2, level, deactivated)
  }
  for (let i = 0; i < equipped.length; i++) {
    const eq = equipped[i]!
    str += sumActiveItemAttrBonus(eq, sockets, 0, level, deactivated)
    dex += sumActiveItemAttrBonus(eq, sockets, 2, level, deactivated)
  }
  if (hasSetItem && unit.unitType === 'player') {
    for (const s of world.resolvePlayerSetBonusStats(unit.id)) {
      if (s.statId === 0) str += s.value
      else if (s.statId === 2) dex += s.value
      else if (s.statId === 220 && level > 0) str += Math.floor((s.value * level) / 8)
      else if (s.statId === 221 && level > 0) dex += Math.floor((s.value * level) / 8)
    }
  }
  out.str = str
  out.dex = dex
  return out
}

function itemMeetsEquipReq0x6FB32FE0(
  unit: ClientUnit,
  playerClass: CharacterClassCode | undefined,
  hasLevel: boolean,
  hasStr: boolean,
  hasDex: boolean,
  level: number,
  reqById: ReadonlyMap<number, ReturnType<typeof computeItemRequirements113c>>,
  equipped: readonly ItemData[],
  eq: ItemData,
  totals: { readonly str: number; readonly dex: number },
): boolean {
  if (eq.identified === false) return false
  const req = reqById.get(eq.id)
  if (req) {
    if (hasLevel && req.reqLevel > level) return false
    if (hasStr && req.reqStr > totals.str) return false
    if (hasDex && req.reqDex > totals.dex) return false
    if (req.classOnly) {
      if (unit.unitType === 'monster') {
        // 0x6fd7703b..0x6fd77059: Act 5 Barbarian hirelings (0x230=560, 0x231=561) may equip `bar` items.
        if (req.classOnly !== 'bar' || (unit.classId !== 560 && unit.classId !== 561)) return false
      } else if (playerClass && req.classOnly !== playerClass) {
        return false
      }
    }
  }
  return isQuiverCompatible0x6FB31C30(eq, equipped)
}

function isSavedSkillItemOwnerActive(
  world: ClientWorldInternal,
  unit: ClientUnit,
  ownerId: number,
): boolean {
  if (ownerId === 0xffffffff) return true
  // Preserve synthetic/server-assigned item skill handles not tracked in local container map unless deactivated.
  if (!world._containers.allById.has(ownerId)) {
    return !unit.deactivatedItemIds.has(ownerId)
  }
  const eq = world._containers.equipment.get(ownerId)
  if (!eq) return false
  const slot = getEquipSlot113c(eq)
  if (slot < 1 || slot > 10) return false
  return !isItemInactive113c(eq) && !unit.deactivatedItemIds.has(ownerId)
}

/**
 * `D2Client.dll 0x6fb33032..0x6fb332a2`: updates `ITEM_FLAG_NOEQUIP` (`0x4000`) on active inventory
 * charms (self only) and active body slots `1..10` using a 100-iteration (`0x64`) fixed-point pass.
 * Only enforces each requirement axis (`reqStr`/`reqDex`/`reqLevel`) when that stat is initialized on
 * the unit so stat-less snapshots never get stripped spuriously.
 */
function syncEquippedItemNoEquipFlags0x6FB32FE0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  isSelf: boolean,
): boolean {
  const hasStr = isSelf ? world._self.stats.has(0) || unit.stats.has(0) : unit.stats.has(0)
  const hasDex = isSelf ? world._self.stats.has(2) || unit.stats.has(2) : unit.stats.has(2)
  const hasLevel = isSelf
    ? world._self.stats.has(12) || unit.stats.has(12) || world._self.level > 0
    : unit.stats.has(12)

  const baseStr = isSelf
    ? (world._self.stats.has(0) ? world._self.stats.get(0) : unit.stats.get(0))
    : unit.stats.get(0)
  const baseDex = isSelf
    ? (world._self.stats.has(2) ? world._self.stats.get(2) : unit.stats.get(2))
    : unit.stats.get(2)
  const level = isSelf
    ? (world._self.stats.has(12)
        ? world._self.stats.get(12)
        : unit.stats.has(12)
          ? unit.stats.get(12)
          : world._self.level)
    : unit.stats.get(12)
  const playerClass: CharacterClassCode | undefined =
    unit.unitType === 'player'
      ? isSelf
        ? world._self.charClass !== null
          ? CLASS_ID_TO_CODE[world._self.charClass as CharClassId]
          : undefined
        : CLASS_ID_TO_CODE[unit.classId as CharClassId]
      : undefined
  const ownMercId = resolveOwnMercId113c(world)
  const isRemoteMercUnit =
    unit.unitType === 'monster' && (ownMercId === 0 || unit.id !== ownMercId)
  const sockets = isRemoteMercUnit
    ? world._containers.remoteMercSockets
    : world._containers.sockets
  const ownerScope: ItemOwnerScope = { unitType: unit.unitType, id: unit.id }
  let changed = false

  // Phase 1 (0x6fb33032..0x6fb330a9): active inventory charms (nodePage 1, D2Common.#11057).
  // #11057 (0x6fd787e7..0x6fd78845) rejects broken (0x100), NOEQUIP (0x4000), unidentified, and
  // failing-requirement charms; 0x6fb33085..0x6fb33094 only clears 0x4000 and re-attaches passing
  // detached charms (never spuriously setting 0x4000 on failing charms or clearing it on unid/broken).
  const activeCharms: ItemData[] = []
  if (isSelf && inventoryMayHaveCharms(world._containers)) {
    for (const invItem of world._containers.inventory.values()) {
      if (!invItem.code || !CHARM_ITEM_CODES_113C.has(invItem.code.trim().toLowerCase())) continue
      if (isBrokenItem113c(invItem) || hasNoEquipFlag113c(invItem) || invItem.identified === false) {
        continue
      }
      const req = computeCachedItemRequirements113c(invItem, sockets, playerClass, false)
      const meets =
        (!hasLevel || req.reqLevel <= level) &&
        (!hasStr || req.reqStr <= baseStr) &&
        (!hasDex || req.reqDex <= baseDex) &&
        (!req.classOnly || !playerClass || req.classOnly === playerClass)
      if (meets) {
        if (unit.deactivatedItemIds.delete(invItem.id)) {
          unit.itemStatSyncSeq++
          changed = true
        }
        activeCharms.push(invItem)
      }
    }
  }

  // Collect equipped items in active body slots 1..10 (skip swap slots 11/12; 0x6fb3315b: cmp esi, 0xb).
  const equipped: ItemData[] = []
  if (isSelf) {
    for (const eq of world._containers.equipment.values()) {
      const slot = getEquipSlot113c(eq)
      if (slot >= 1 && slot <= 10 && eq.code) equipped.push(eq)
    }
  } else if (unit.unitType === 'player') {
    const remote = world._containers.remoteEquipmentByPlayerId.get(unit.id)
    if (remote) {
      for (const [slot, eq] of remote.entries()) {
        if (slot >= 1 && slot <= 10 && eq.code) equipped.push(eq)
      }
    }
  } else if (
    unit.unitType === 'monster' &&
    ((ownMercId !== 0 && ownMercId === unit.id) ||
      (unit.flags & 0x200) !== 0 ||
      ((world.npcMotion.getUnit(unit.id)?.dwFlags ?? 0) & 0x200) !== 0)
  ) {
    const allowOwnerless = !isRemoteMercUnit
    for (const eq of Map.prototype.values.call(world._containers.merc) as Iterable<ItemData>) {
      if (!eq || !eq.code) continue
      const isOwnerless = eq.ownerId === undefined || eq.ownerId === 0
      if (eq.ownerId === unit.id || (allowOwnerless && isOwnerless)) {
        equipped.push(eq)
      }
    }
    if (isRemoteMercUnit) {
      const remoteMercSlots = world._containers.remoteEquipmentByMercId?.get(unit.id)
      if (remoteMercSlots) {
        for (const eq of remoteMercSlots.values()) {
          if (eq && eq.code) equipped.push(eq)
        }
      }
    }
  }
  if (equipped.length === 0) return changed

  let hasSetItem = false
  const reqById = new Map<number, ReturnType<typeof computeItemRequirements113c>>()
  for (let i = 0; i < equipped.length; i++) {
    const eq = equipped[i]!
    if (eq.quality === 5) hasSetItem = true
    reqById.set(
      eq.id,
      computeCachedItemRequirements113c(eq, sockets, playerClass, true),
    )
  }

  const totals = { str: 0, dex: 0 }

  // Phase 2 (0x6fb330c0..0x6fb33162): mark active non-broken items failing requirements with 0x4000
  // and detach their StatList (0x6fb32610 -> D2Common.#11127).
  for (let iter = 0; iter < 100; iter++) {
    let anyMarked = false
    computeEquippedAttrTotals0x6FB32FE0(
      world,
      unit,
      baseStr,
      baseDex,
      level,
      activeCharms,
      equipped,
      sockets,
      hasSetItem,
      totals,
    )
    for (let i = 0; i < equipped.length; i++) {
      const eq = equipped[i]!
      if (isBrokenItem113c(eq)) continue
      if (hasNoEquipFlag113c(eq) && unit.deactivatedItemIds.has(eq.id)) continue
      if (!itemMeetsEquipReq0x6FB32FE0(unit, playerClass, hasLevel, hasStr, hasDex, level, reqById, equipped, eq, totals)) {
        const bitSet = syncItemFlagEverywhere(world, eq, ITEM_FLAG_NOEQUIP, true, ownerScope)
        const newlyDetached = !unit.deactivatedItemIds.has(eq.id)
        if (newlyDetached) unit.deactivatedItemIds.add(eq.id)
        if (bitSet || newlyDetached) {
          changed = true
          anyMarked = true
        }
      }
    }
    if (!anyMarked) break
  }

  // Phase 3 (0x6fb33168..0x6fb332a2, up to 0x64=100 passes): re-enable non-broken items in slots 1..10
  // that have either 0x4000 set OR a detached StatList (D2Common.#11160(item, 0) == 0 at 0x6fb331cd),
  // clearing 0x4000, reloading component (0x6fb19a90), and calling 0x6fb31ff0(1) -> #10600(0, 0).
  let hasDisabledCandidate = false
  for (let i = 0; i < equipped.length; i++) {
    const eq = equipped[i]!
    if (!isBrokenItem113c(eq) && (hasNoEquipFlag113c(eq) || unit.deactivatedItemIds.has(eq.id))) {
      hasDisabledCandidate = true
      break
    }
  }
  if (hasDisabledCandidate) {
    for (let iter = 0; iter < 100; iter++) {
      let anyCleared = false
      if (iter > 0) {
        computeEquippedAttrTotals0x6FB32FE0(
          world,
          unit,
          baseStr,
          baseDex,
          level,
          activeCharms,
          equipped,
          sockets,
          hasSetItem,
          totals,
        )
      }
      for (let i = 0; i < equipped.length; i++) {
        const eq = equipped[i]!
        if (isBrokenItem113c(eq)) continue
        const isNoEquip = hasNoEquipFlag113c(eq)
        const isDetached = unit.deactivatedItemIds.has(eq.id)
        if (!isNoEquip && !isDetached) continue
        if (itemMeetsEquipReq0x6FB32FE0(unit, playerClass, hasLevel, hasStr, hasDex, level, reqById, equipped, eq, totals)) {
          if (isNoEquip) {
            syncItemFlagEverywhere(world, eq, ITEM_FLAG_NOEQUIP, false, ownerScope)
          }
          if (isDetached) {
            unit.deactivatedItemIds.delete(eq.id)
          }
          // D2Client.dll 0x6fb33289..0x6fb3329a: sync item StatList on every Phase 3 re-enable.
          unit.itemStatSyncSeq++
          changed = true
          anyCleared = true
        }
      }
      if (!anyCleared) break
    }
  }

  return changed
}

/**
 * `D2Client.dll 0x6fb32fe0` (`RecalcEquippedItems`): shared by S2C `0x1D..0x20` (stats 0/2/12),
 * `0x47`/`0x48` (`0x6fb5e2b0`/`0x6fb5e260`), `0x53`, `0x74`, `0x7D`, `0x92`, and item equip actions.
 * Runs only on `UNIT_PLAYER` (0) or hireling units (`dwFlags & 0x200` at `0x6fb32ff7..0x6fb33007`).
 * Pass 0 (`0x6FB31B90`) snapshots HP/Mana/Stamina (stats 6/8/10) + `(leftSkill/rightSkill, ownerGUID)`;
 * Pass 5 (`0x6FB32410`) restores vitals and deterministically rebinds exact `(skillId, ownerGUID)`.
 */
export function recalcUnitEquipment0x6FB32FE0(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const motionFlags =
    unit.unitType === 'monster' ? (world.npcMotion.getUnit(unit.id)?.dwFlags ?? 0) : 0
  const ownMercIdRecalc = resolveOwnMercId113c(world)
  const isHireling =
    unit.unitType === 'monster' &&
    ((unit.flags & 0x200) !== 0 ||
      (motionFlags & 0x200) !== 0 ||
      (ownMercIdRecalc !== 0 && ownMercIdRecalc === unit.id))
  if (unit.unitType !== 'player' && !isHireling) return false
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  // Pass 0 (D2Client.dll 0x6FB31B90 sSaveSkillSelections): snapshot vitals (stats 6/8/10) and
  // exact (skillId, ownerGUID) handles (defaulting to 0xFFFFFFFF for native skills).
  const savedSelection = isSelf
    ? {
        hasHp: world._self.stats.has(6),
        hp: world._self.stats.getBase(6),
        hasMana: world._self.stats.has(8),
        mana: world._self.stats.getBase(8),
        hasStamina: world._self.stats.has(10),
        stamina: world._self.stats.getBase(10),
        leftSkill: world._self.leftSkill,
        leftOwnerId: world._self.leftSkillItemId ?? 0xffffffff,
        rightSkill: world._self.rightSkill,
        rightOwnerId: world._self.rightSkillItemId ?? 0xffffffff,
      }
    : null
  const flagsChanged = syncEquippedItemNoEquipFlags0x6FB32FE0(world, unit, isSelf)
  if (flagsChanged) {
    unit.componentRefreshSeq++
    world._containers.revision++
    world._containers.hudRevision++
  }
  if (isSelf) {
    // Pass 5 (D2Client.dll 0x6FB32410 sRestoreSkillSelections): restore snapshotted vitals and
    // rebind exact (skillId, ownerGUID) when the owning equipped item remains active.
    if (savedSelection) {
      if (savedSelection.hasHp) world._self.stats.set(6, savedSelection.hp)
      if (savedSelection.hasMana) world._self.stats.set(8, savedSelection.mana)
      if (savedSelection.hasStamina) world._self.stats.set(10, savedSelection.stamina)
      if (savedSelection.leftOwnerId !== 0xffffffff) {
        if (isSavedSkillItemOwnerActive(world, unit, savedSelection.leftOwnerId)) {
          world._self.leftSkill = savedSelection.leftSkill
          world._self.leftSkillItemId = savedSelection.leftOwnerId
        } else if (unit.skills.has(savedSelection.leftSkill) || world._self.skills.has(savedSelection.leftSkill)) {
          world._self.leftSkill = savedSelection.leftSkill
          world._self.leftSkillItemId = undefined
        } else {
          world._self.leftSkill = 0
          world._self.leftSkillItemId = undefined
        }
      }
      if (savedSelection.rightOwnerId !== 0xffffffff) {
        if (isSavedSkillItemOwnerActive(world, unit, savedSelection.rightOwnerId)) {
          world._self.rightSkill = savedSelection.rightSkill
          world._self.rightSkillItemId = savedSelection.rightOwnerId
        } else if (unit.skills.has(savedSelection.rightSkill) || world._self.skills.has(savedSelection.rightSkill)) {
          world._self.rightSkill = savedSelection.rightSkill
          world._self.rightSkillItemId = undefined
        } else {
          world._self.rightSkill = 0
          world._self.rightSkillItemId = undefined
        }
      }
    }
    unit.equipmentRecalcSeq++
    world.refreshSelfEquipmentCaches()
  } else if (unit.unitType === 'player') {
    world.invalidatePlayerLightCache()
    world.syncPlayerSetBonusStates(unit.id)
    if (unit.mode === 2 || unit.mode === 3 || unit.mode === 6) {
      const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
      unit.animStepSpeed256 = speedInfo.stepSpeed256
      unit.animEffRate = speedInfo.effRate
    }
    unit.equipmentRecalcSeq++
    world._remoteEquipmentRecalcSeq++
  } else {
    world.invalidatePlayerLightCache()
    syncMonsterNpcMotionState113c(world, unit)
    unit.equipmentRecalcSeq++
    world._remoteEquipmentRecalcSeq++
  }
  return true
}

export function maybeCompleteNpcShopSellTx0x6FAF7AB0(
  world: ClientWorldInternal,
  removedItemId: number,
  nowMs?: number,
): boolean {
  const pending = world._npcShopPendingTx
  if (!pending.awaitingRemoval || pending.result !== 1 || (removedItemId >>> 0) !== pending.itemId) {
    return false
  }
  const now = world.resolveEventNowMs(nowMs)
  const abortCount = world._npcShopAbortCount
  const lastAbort = world._npcShopLastAbortMs
  const elapsed =
    now >= lastAbort ? now - lastAbort : (Math.trunc(now) - Math.trunc(lastAbort)) >>> 0
  const delayMs =
    abortCount > 0 && elapsed <= 1000 ? (Math.min(abortCount, 10) + 30) * 500 : 100
  world._npcShopCooldownUntilMs = now + delayMs
  world._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
  world.clearNpcTransactionWait113c()
  world._npcShopRefreshSeq++
  return true
}

export type MutableItemData = { -readonly [K in keyof ItemData]: ItemData[K] }
