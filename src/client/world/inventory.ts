/**
 * Client Item Containers (`src/client/world/inventory.ts`).
 *
 * Tracks items across all 1.13c containers (`inventory`, `equipment`, `belt`,
 * `stash`, `cube`, `cursor`, `tradeSelf`, `tradePartner`, `merc`, `shop`, `ground`,
 * and `sockets`) driven by `ServerEvent` (`ItemEvent` / `UnitRemove`).
 */

import type { ItemContainer, ItemData } from '../../netproto/index.ts'
export type { ItemContainer, ItemData } from '../../netproto/index.ts'
import { resolveOnlineItemReqLevel } from '../../common/items/item-bridge.ts'
import { resolveWeaponBase113c } from '../../common/units/char-anim-speed.ts'
import {
  deriveWeaponGuidInBodyLocOrder113c,
  updateWeaponGuidOnInsert0x6FD70620,
  updateWeaponGuidOnRemoval0x6FD6FC70,
  type ArmInventory113c,
} from '../../common/items/active-weapon-113c.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'

const CHARM_ITEM_CODES_113C = new Set(['cm1', 'cm2', 'cm3'])

/**
 * D2Common.#10332 (`0x6FD72470`, lookup table at `0x6FDEF028`, count 8 at `0x6FDEF020`),
 * called by `D2Client.dll 0x6FB31B70` to populate `[0x6FBCBF58]` / `[0x6FBCBF5C]` (active weapon slot 4/5).
 */
const WEAPON_CLASS_ENUM_10332: Readonly<Record<string, number>> = Object.freeze({
  bow: 1,
  '1hs': 2,
  '1ht': 3,
  stf: 4,
  '2hs': 5,
  '2ht': 6,
  xbw: 7,
  ht1: 12,
})

/** Resolves the 1.13c `D2Common.#10332` weapon-class enum stored in `[0x6FBCBF58]`/`[0x6FBCBF5C]`, or `0`. */
export function resolveWeaponClassEnum10332(code: string | undefined | null): number {
  const wclass = (resolveWeaponBase113c(code)?.wclass ?? '').trim().toLowerCase()
  return WEAPON_CLASS_ENUM_10332[wclass] ?? 0
}

/** Optional live-world context passed into `applyItemEvent` for strict 1.13c ownership & shop isolation. */
export interface ApplyItemEventOptions {
  /**
   * Local player's active hireling unit ID (`0` when the local player has no mercenary).
   * Any `ownerType === 1` item with a non-zero `ownerId !== selfMercId` is isolated in
   * `remoteEquipmentByMercId` and never touches local `merc`, `mercBySlot`, `cursor`, or `allById`.
   */
  readonly selfMercId?: number | undefined
  /**
   * Whether the local NPC vendor/gamble shop window is open (`D2Client.dll [0x6FBC9721] != 0`).
   * When `false`, S2C `0x9C` actions `0x0B` (AddToShop) and `0x0C` (RemoveFromShop) return cleanly.
   */
  readonly shopOpen?: boolean | undefined
}

const ITEM_FLAG_NOEQUIP_113C = 0x4000

function clearNoEquipFlag113c(item: ItemData): Partial<ItemData> {
  const out: { rawFlags?: number; flags?: ItemData['flags'] } = {}
  if (typeof item.rawFlags === 'number' && (item.rawFlags & ITEM_FLAG_NOEQUIP_113C) !== 0) {
    out.rawFlags = (item.rawFlags & ~ITEM_FLAG_NOEQUIP_113C) >>> 0
  }
  if (typeof item.flags === 'number' && (item.flags & ITEM_FLAG_NOEQUIP_113C) !== 0) {
    out.flags = (item.flags & ~ITEM_FLAG_NOEQUIP_113C) >>> 0
  }
  return out
}

function getBodySlot(item: ItemData): number {
  return item.bodyLoc || item.equippedSlot || (item as { equipSlot?: number }).equipSlot || 0
}

/**
 * D2Client.dll 0x6FB361A0 jump table 0x6FB36518 for bodyLoc 4..12:
 *   4 -> 5, 5 -> 4, 6..10 -> early return (0), 11 -> 5, 12 -> 4.
 */
function getOppositeHandSlot(slot: number): number {
  return slot === 4 || slot === 11 ? 5 : slot === 5 || slot === 12 ? 4 : 0
}

function isValidIndirectSwapSlot(slot: number): boolean {
  return slot === 4 || slot === 5 || slot === 11 || slot === 12
}

function getSwapCounterpartSlot(slot: number): number {
  return slot === 4 ? 11 : slot === 11 ? 4 : slot === 5 ? 12 : slot === 12 ? 5 : 0
}

export interface ClientItemContainers {
  readonly inventory: ReadonlyMap<number, ItemData>
  readonly equipment: ReadonlyMap<number, ItemData>
  readonly equipmentBySlot: ReadonlyMap<number, ItemData>
  readonly remoteEquipmentByPlayerId: ReadonlyMap<number, ReadonlyMap<number, ItemData>>
  readonly remoteEquipmentByMercId?: ReadonlyMap<number, ReadonlyMap<number, ItemData>>
  readonly belt: ReadonlyMap<number, ItemData>
  readonly beltBySlot: ReadonlyMap<number, ItemData>
  readonly stash: ReadonlyMap<number, ItemData>
  readonly cube: ReadonlyMap<number, ItemData>
  readonly cursor: ItemData | null
  readonly tradeSelf: ReadonlyMap<number, ItemData>
  readonly tradePartner: ReadonlyMap<number, ItemData>
  readonly tradeGrid: readonly ItemData[]
  readonly partnerTradeGrid: readonly ItemData[]
  readonly merc: ReadonlyMap<number, ItemData>
  readonly mercBySlot: ReadonlyMap<number, ItemData>
  readonly shop: ReadonlyMap<number, ItemData>
  readonly ground: ReadonlyMap<number, ItemData>
  readonly sockets: ReadonlyMap<number, readonly ItemData[]>
  readonly allById: ReadonlyMap<number, ItemData>
  /** Tracked active weapon slot 4/5 word (`D2Client.dll [0x6fbcbf58]` / `[0x6fbcbf5c]`, zeroed by S2C 0x9D action 0x11). */
  readonly activeWeaponSlot4?: number
  readonly activeWeaponSlot5?: number
  /** `D2Client.dll [x + 0x6FBCC484]` (`0x6FB33C9A`): 4-byte belt quick-slot refresh flags set on `0x9C 0x0E` for `x < 4`. */
  readonly beltQuickSlotFlags?: Uint8Array
  /**
   * Bumped by every mutating entry point (applyItemEvent / remove* / clear*).
   * #941: consumers cache derived views (e.g. self equipment appearance) keyed on
   * this revision instead of re-deriving them every rendered frame.
   */
  readonly revision?: number
  /**
   * Bumped whenever any local player / HUD item container (`inventory`, `equipment`,
   * `belt`, `stash`, `cube`, `cursor`, `tradeSelf`, `tradePartner`, `merc`, `shop`,
   * `sockets`) mutates (#940 HUD container dirty-tracking & toUiItem fast cache).
   */
  readonly hudRevision?: number
  clearCursor(): ItemData | null
  clearEquipment?(): number[]
  clearAllPlayerInventory?(): number[]
  clearActiveInventoryCharms?(playerLevel?: number, charClassCode?: CharacterClassCode | null): number[]
  clearGround(): void
  clearMerc(): number[]
  setSelfMercId?(mercId: number): void
  removeMercEquipment?(mercId: number): number[]
  applyItemEvent(
    action: number | string,
    item: ItemData,
    container: ItemContainer,
    selfId?: number,
    options?: ApplyItemEventOptions,
  ): void
  removeItemById(itemId: number): ItemData | undefined
  removeGroundItemById(itemId: number): ItemData | undefined
  removeShopItemById?(itemId: number): ItemData | undefined
}

class RevisionTrackedMap<K, V> extends Map<K, V> {
  private readonly onMutate: (() => void) | undefined

  constructor(onMutate?: () => void) {
    super()
    this.onMutate = onMutate
  }

  override set(key: K, value: V): this {
    super.set(key, value)
    this.onMutate?.()
    return this
  }

  override delete(key: K): boolean {
    const deleted = super.delete(key)
    if (deleted) {
      this.onMutate?.()
    }
    return deleted
  }

  override clear(): void {
    const hadEntries = this.size > 0
    super.clear()
    if (hadEntries) {
      this.onMutate?.()
    }
  }
}

/**
 * Body-location -> item map of one inventory that also maintains the v1.13c inventory weapon GUID
 * (`D2InventoryStrc +0x1C`): every arm (body location 4 / 5) insert runs `D2Common 0x6FD70620` and every arm
 * removal runs `D2Common 0x6FD6FC70`, exactly as the binary does when S2C item packets move arm items.
 * `D2Common #10641` (`0x6FD81B90`) needs that GUID to tell a dual wielder's composit weapon from the other one.
 */
export class ArmSlotMap extends RevisionTrackedMap<number, ItemData> {
  private guid = -1

  /** `pInventory+0x1C`; `-1` when no arm weapon owns it. */
  get weaponGuid(): number {
    return this.guid
  }

  override set(key: number, value: ItemData): this {
    if (key !== 4 && key !== 5) return super.set(key, value)
    const prev = super.get(key)
    const replaced = prev !== undefined && prev.id !== value.id
    if (prev !== undefined && replaced) {
      this.guid = updateWeaponGuidOnRemoval0x6FD6FC70(this.guid, prev, key, super.get(key === 4 ? 5 : 4))
    }
    super.set(key, value)
    if (prev === undefined || replaced) {
      this.guid = updateWeaponGuidOnInsert0x6FD70620(
        { rightArm: super.get(4), leftArm: super.get(5), weaponGuid: this.guid },
        value,
        key,
      )
    }
    return this
  }

  override delete(key: number): boolean {
    const prev = key === 4 || key === 5 ? super.get(key) : undefined
    const deleted = super.delete(key)
    if (deleted && prev !== undefined) {
      this.guid = updateWeaponGuidOnRemoval0x6FD6FC70(this.guid, prev, key, super.get(key === 4 ? 5 : 4))
    }
    return deleted
  }

  override clear(): void {
    super.clear()
    this.guid = -1
  }
}

/** Arm items + weapon GUID of a body-location map (`ArmSlotMap` history, else body-location insert order). */
export function readArmInventory113c(
  slots: ReadonlyMap<number, ItemData> | undefined,
): ArmInventory113c<ItemData> {
  const rightArm = slots?.get(4)
  const leftArm = slots?.get(5)
  const weaponGuid =
    slots instanceof ArmSlotMap ? slots.weaponGuid : deriveWeaponGuidInBodyLocOrder113c(rightArm, leftArm)
  return { rightArm, leftArm, weaponGuid }
}

class MercContainerMap extends RevisionTrackedMap<number, ItemData> {
  private readonly bySlot: Map<number, ItemData>

  constructor(bySlot: Map<number, ItemData>, onMutate?: () => void) {
    super(onMutate)
    this.bySlot = bySlot
  }

  override get(key: number): ItemData | undefined {
    return super.get(key) ?? this.bySlot.get(key)
  }

  override has(key: number): boolean {
    return super.has(key) || this.bySlot.has(key)
  }
}

export class ClientInventoryManager implements ClientItemContainers {
  /** See ClientItemContainers.revision (#941 derived-view caching). */
  revision = 0
  /** See ClientItemContainers.hudRevision (#940 HUD container dirty-tracking). */
  hudRevision = 0
  private readonly bumpHudRevision = (): void => {
    this.revision++
    this.hudRevision++
  }
  readonly inventory = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly equipment = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly equipmentBySlot = new ArmSlotMap(this.bumpHudRevision)
  readonly remoteEquipmentByPlayerId = new Map<number, Map<number, ItemData>>()
  private readonly remoteEquipmentByItemId = new Map<number, { playerId: number; slot: number }>()
  /** Equipment of non-local hirelings/monsters keyed by `mercId -> (bodyLoc -> ItemData)`, isolated from local `merc` & `allById`. */
  readonly remoteEquipmentByMercId = new Map<number, Map<number, ItemData>>()
  private readonly remoteEquipmentByMercItemId = new Map<number, { mercId: number; slot: number }>()
  /** Socketed children of isolated remote-mercenary equipment keyed by parent `itemId`. */
  readonly remoteMercSockets = new Map<number, ItemData[]>()
  /** Socketed children of remote-player equipment that collided with a local parent/child ID. */
  private readonly remotePlayerSockets = new Map<number, ItemData[]>()
  /** Item IDs most recently equipped on a remote merc while also held locally (routes subsequent `0x9D 0x13` to `remoteMercSockets`). */
  private readonly remoteMercShadowedIds = new Set<number>()
  /** Item IDs most recently equipped on a remote player while also held locally (routes subsequent `0x9D 0x13` to `remotePlayerSockets`). */
  private readonly remotePlayerShadowedIds = new Set<number>()
  private _selfMercId = 0
  /** `D2Client.dll [x + 0x6FBCC484]` (`0x6FB33C9A`): 4-byte belt quick-slot refresh flags set on `0x9C 0x0E` for `x < 4`. */
  readonly beltQuickSlotFlags = new Uint8Array(4)

  get selfMercId(): number {
    return this._selfMercId
  }

  /**
   * Updates the local player's active mercenary unit ID (`0x81 AssignMerc` / `0x7A AddPet(7)`).
   * If `0x9D 0x06`/`0x13` equipment packets arrived before ownership was announced
   * (`D2Client.dll 0x6FB36540` attaches directly onto `FindUnit(1, ownerId)->pInventory`
   * regardless of arrival order), promotes them cleanly into local `merc`/`mercBySlot`/`sockets`.
   */
  setSelfMercId(mercId: number): void {
    const nextId = Number.isInteger(mercId) && mercId > 0 ? mercId : 0
    this._selfMercId = nextId
    if (nextId <= 0) {
      return
    }
    const pending = this.remoteEquipmentByMercId.get(nextId)
    if (!pending) {
      return
    }
    this.remoteEquipmentByMercId.delete(nextId)
    this.revision++
    this.hudRevision++
    for (const [slot, eq] of pending.entries()) {
      const pendingKids = this.remoteMercSockets.get(eq.id)
      this.releaseRemoteMercItemIndex(eq.id, nextId, true)
      if (this.isHeldInPlayerNonMercContainer(eq.id)) {
        continue
      }
      if (slot > 0) {
        const occupied = this.mercBySlot.get(slot)
        if (occupied && occupied.id !== eq.id) {
          continue
        }
        this.mercBySlot.set(slot, eq)
      }
      this.merc.set(eq.id, eq)
      if (
        !this.ground.has(eq.id) &&
        !this.tradePartner.has(eq.id) &&
        !this.shop.has(eq.id)
      ) {
        this.allById.set(eq.id, eq)
      }
      if (pendingKids && pendingKids.length > 0 && !this.sockets.has(eq.id)) {
        const normalizedKids = pendingKids.map((child) => {
          const storedChild: ItemData = {
            ...child,
            ownerType: 4,
            ownerId: eq.id,
            location: 6,
            container: 'socket',
            inSocket: true,
          }
          if (
            !this.isHeldInPlayerNonMercContainer(storedChild.id) &&
            !this.ground.has(storedChild.id) &&
            !this.tradePartner.has(storedChild.id) &&
            !this.shop.has(storedChild.id)
          ) {
            this.allById.set(storedChild.id, storedChild)
          }
          return storedChild
        })
        this.sockets.set(eq.id, normalizedKids)
      } else {
        this.syncEmbeddedSocketChildren(eq)
      }
    }
  }
  readonly belt = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly beltBySlot = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly stash = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly cube = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  private _cursor: ItemData | null = null
  get cursor(): ItemData | null {
    return this._cursor
  }
  set cursor(val: ItemData | null) {
    if (this._cursor !== val) {
      this._cursor = val
      this.revision++
      this.hudRevision++
    }
  }
  readonly tradeSelf = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly tradePartner = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly mercBySlot = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly merc = new MercContainerMap(this.mercBySlot, this.bumpHudRevision)
  readonly shop = new RevisionTrackedMap<number, ItemData>(this.bumpHudRevision)
  readonly ground = new Map<number, ItemData>()
  readonly sockets = new RevisionTrackedMap<number, ItemData[]>(this.bumpHudRevision)
  /** Active weapon slot 4/5 indicator (`D2Client.dll [0x6fbcbf58]` / `[0x6fbcbf5c]`, zeroed on 0x9D action 0x11 `0x6fb358e2`/`0x6fb358f2`). */
  activeWeaponSlot4 = 0
  activeWeaponSlot5 = 0
  readonly allById = new Map<number, ItemData>()

  get tradeGrid(): readonly ItemData[] {
    return [...this.tradeSelf.values()]
  }

  get partnerTradeGrid(): readonly ItemData[] {
    return [...this.tradePartner.values()]
  }

  /**
   * Clears the cursor item and removes it from `allById` / `sockets`
   * (D2Client.dll 0x6fb5db70 -> 0x6fb32f50: INVENTORY_GetCursorItem,
   * INVENTORY_SetCursorItem(pInventory, NULL), D2CLIENT_FreeUnit(pCursorItem)).
   */
  clearCursor(): ItemData | null {
    const prev = this.cursor
    if (!prev) {
      return null
    }
    this.removeItemById(prev.id)
    this.deleteSocketChildren(prev.id)
    this.cursor = null
    return prev
  }

  private deleteSocketChildren(parentId: number): number[] {
    const socketChildren = this.sockets.get(parentId)
    if (!socketChildren) {
      return []
    }
    this.sockets.delete(parentId)
    const deleted: number[] = []
    for (const child of socketChildren) {
      if (!this.refreshOrDeleteAllById(child.id, false)) {
        deleted.push(child.id)
      }
    }
    return deleted
  }

  private isHeldByOtherRemotePlayer(itemId: number, excludePlayerId: number | undefined): boolean {
    for (const [otherPid, slots] of this.remoteEquipmentByPlayerId.entries()) {
      if (otherPid === excludePlayerId) continue
      for (const eq of slots.values()) {
        if (eq.id === itemId) return true
      }
    }
    return false
  }

  private hasMercItemId(itemId: number): boolean {
    return Map.prototype.has.call(this.merc, itemId)
  }

  private isDirectlyInPlayerNonMercContainer(itemId: number): boolean {
    return (
      this.cursor?.id === itemId ||
      this.inventory.has(itemId) ||
      this.equipment.has(itemId) ||
      this.belt.has(itemId) ||
      this.stash.has(itemId) ||
      this.cube.has(itemId) ||
      this.tradeSelf.has(itemId)
    )
  }

  private isSocketChildOfLocal(itemId: number, includeMerc: boolean): boolean {
    for (const [parentId, children] of this.sockets.entries()) {
      if (
        !this.isDirectlyInPlayerNonMercContainer(parentId) &&
        !(includeMerc && this.hasMercItemId(parentId))
      ) {
        continue
      }
      for (const child of children) {
        if (child.id === itemId) {
          return true
        }
      }
    }
    return false
  }

  isHeldInPlayerNonMercContainer(itemId: number): boolean {
    return this.isDirectlyInPlayerNonMercContainer(itemId) || this.isSocketChildOfLocal(itemId, false)
  }

  isHeldInLocalPlayerContainer(itemId: number): boolean {
    return (
      this.isDirectlyInPlayerNonMercContainer(itemId) ||
      this.hasMercItemId(itemId) ||
      this.isSocketChildOfLocal(itemId, true)
    )
  }

  private isHeldInNonGroundContainer(itemId: number): boolean {
    return (
      this.isHeldInLocalPlayerContainer(itemId) ||
      this.tradePartner.has(itemId) ||
      this.shop.has(itemId)
    )
  }

  private isHeldOutsideLocalEquipAndCursor(itemId: number): boolean {
    return (
      this.inventory.has(itemId) ||
      this.stash.has(itemId) ||
      this.cube.has(itemId) ||
      this.belt.has(itemId) ||
      this.tradeSelf.has(itemId) ||
      this.tradePartner.has(itemId) ||
      this.shop.has(itemId) ||
      this.hasMercItemId(itemId) ||
      this.ground.has(itemId) ||
      this.isSocketChildOfLocal(itemId, true)
    )
  }

  private findSurvivingItemById(itemId: number): ItemData | undefined {
    if (this.cursor?.id === itemId) return this.cursor
    const direct =
      this.equipment.get(itemId) ??
      this.inventory.get(itemId) ??
      this.belt.get(itemId) ??
      this.stash.get(itemId) ??
      this.cube.get(itemId) ??
      this.tradeSelf.get(itemId) ??
      (Map.prototype.get.call(this.merc, itemId) as ItemData | undefined) ??
      this.ground.get(itemId) ??
      this.tradePartner.get(itemId) ??
      this.shop.get(itemId)
    if (direct) return direct
    for (const [parentId, children] of this.sockets.entries()) {
      if (!this.isDirectlyInPlayerNonMercContainer(parentId) && !this.hasMercItemId(parentId)) {
        continue
      }
      for (const child of children) {
        if (child.id === itemId) return child
      }
    }
    const remoteLoc = this.remoteEquipmentByItemId.get(itemId)
    if (remoteLoc) {
      return this.remoteEquipmentByPlayerId.get(remoteLoc.playerId)?.get(remoteLoc.slot)
    }
    return undefined
  }

  private refreshOrDeleteAllById(itemId: number, deleteSocketKids = true): boolean {
    const surviving = this.findSurvivingItemById(itemId)
    if (surviving) {
      this.allById.set(itemId, surviving)
      return true
    }
    this.allById.delete(itemId)
    if (deleteSocketKids) {
      this.deleteSocketChildren(itemId)
    }
    return false
  }

  private deleteIfUnheld(itemId: number): void {
    this.refreshOrDeleteAllById(itemId, true)
  }

  private removeLocalEquipmentItem(itemId: number, reqSlot = 0): ItemData | undefined {
    let prev = this.equipment.get(itemId)
    this.equipment.delete(itemId)
    if (prev) {
      const s = getBodySlot(prev)
      if (s > 0 && this.equipmentBySlot.get(s)?.id === itemId) {
        this.equipmentBySlot.delete(s)
      }
    }
    if (reqSlot > 0 && this.equipmentBySlot.get(reqSlot)?.id === itemId) {
      prev ??= this.equipmentBySlot.get(reqSlot)
      this.equipmentBySlot.delete(reqSlot)
    }
    for (const [s, eq] of this.equipmentBySlot.entries()) {
      if (eq.id === itemId) {
        prev ??= eq
        this.equipmentBySlot.delete(s)
      }
    }
    return prev
  }

  private releaseRemotePlayerItemIndex(itemId: number, ownerId: number | undefined, deleteSocketKids: boolean): void {
    const cur = this.remoteEquipmentByItemId.get(itemId)
    if (cur && (ownerId === undefined || cur.playerId === ownerId)) {
      this.remoteEquipmentByItemId.delete(itemId)
      for (const [pid, slots] of this.remoteEquipmentByPlayerId.entries()) {
        let found = false
        for (const [s, eq] of slots.entries()) {
          if (eq.id === itemId) {
            this.remoteEquipmentByItemId.set(itemId, { playerId: pid, slot: s })
            found = true
            break
          }
        }
        if (found) break
      }
    }
    if (!this.remoteEquipmentByItemId.has(itemId)) {
      this.remotePlayerShadowedIds.delete(itemId)
      if (deleteSocketKids) {
        this.remotePlayerSockets.delete(itemId)
      }
    }
  }

  private releaseRemoteMercItemIndex(itemId: number, mercId: number | undefined, deleteSocketKids: boolean): void {
    const cur = this.remoteEquipmentByMercItemId.get(itemId)
    if (cur && (mercId === undefined || cur.mercId === mercId)) {
      this.remoteEquipmentByMercItemId.delete(itemId)
      for (const [mid, slots] of this.remoteEquipmentByMercId.entries()) {
        let found = false
        for (const [s, eq] of slots.entries()) {
          if (eq.id === itemId) {
            this.remoteEquipmentByMercItemId.set(itemId, { mercId: mid, slot: s })
            found = true
            break
          }
        }
        if (found) break
      }
    }
    if (!this.remoteEquipmentByMercItemId.has(itemId)) {
      this.remoteMercShadowedIds.delete(itemId)
      if (deleteSocketKids) {
        this.remoteMercSockets.delete(itemId)
      }
    }
  }

  private removeRemotePlayerItem(itemId: number, ownerId?: number, reqSlot = 0, deleteSocketKids = true): ItemData | undefined {
    let prev: ItemData | undefined
    const remoteLoc = this.remoteEquipmentByItemId.get(itemId)
    if (remoteLoc && (!ownerId || remoteLoc.playerId === ownerId)) {
      const playerSlots = this.remoteEquipmentByPlayerId.get(remoteLoc.playerId)
      if (playerSlots && playerSlots.get(remoteLoc.slot)?.id === itemId) {
        prev = playerSlots.get(remoteLoc.slot)
        playerSlots.delete(remoteLoc.slot)
        if (playerSlots.size === 0) {
          this.remoteEquipmentByPlayerId.delete(remoteLoc.playerId)
        }
      }
    }
    if (ownerId) {
      const playerSlots = this.remoteEquipmentByPlayerId.get(ownerId)
      if (playerSlots) {
        if (reqSlot > 0 && playerSlots.get(reqSlot)?.id === itemId) {
          prev ??= playerSlots.get(reqSlot)
          playerSlots.delete(reqSlot)
        }
        for (const [s, eq] of playerSlots.entries()) {
          if (eq.id === itemId) {
            prev ??= eq
            playerSlots.delete(s)
          }
        }
        if (playerSlots.size === 0) {
          this.remoteEquipmentByPlayerId.delete(ownerId)
        }
      }
    }
    this.releaseRemotePlayerItemIndex(itemId, ownerId, deleteSocketKids)
    const existingAll = this.allById.get(itemId)
    if (!this.refreshOrDeleteAllById(itemId, deleteSocketKids)) {
      prev ??= existingAll
    }
    return prev
  }

  private removeRemoteMercItem(itemId: number, ownerId?: number, reqSlot = 0, deleteSocketKids = true): ItemData | undefined {
    let prev: ItemData | undefined
    const remoteLoc = this.remoteEquipmentByMercItemId.get(itemId)
    if (remoteLoc && (!ownerId || remoteLoc.mercId === ownerId)) {
      const mercSlots = this.remoteEquipmentByMercId.get(remoteLoc.mercId)
      if (mercSlots && mercSlots.get(remoteLoc.slot)?.id === itemId) {
        prev = mercSlots.get(remoteLoc.slot)
        mercSlots.delete(remoteLoc.slot)
        if (mercSlots.size === 0) {
          this.remoteEquipmentByMercId.delete(remoteLoc.mercId)
        }
      }
    }
    if (ownerId) {
      const mercSlots = this.remoteEquipmentByMercId.get(ownerId)
      if (mercSlots) {
        if (reqSlot > 0 && mercSlots.get(reqSlot)?.id === itemId) {
          prev ??= mercSlots.get(reqSlot)
          mercSlots.delete(reqSlot)
        }
        for (const [s, eq] of mercSlots.entries()) {
          if (eq.id === itemId) {
            prev ??= eq
            mercSlots.delete(s)
          }
        }
        if (mercSlots.size === 0) {
          this.remoteEquipmentByMercId.delete(ownerId)
        }
      }
    }
    this.releaseRemoteMercItemIndex(itemId, ownerId, deleteSocketKids)
    return prev
  }

  private removeLocalMercItem(itemId: number, reqSlot = 0, deleteSocketKids = true): ItemData | undefined {
    let prev: ItemData | undefined = Map.prototype.get.call(this.merc, itemId) as ItemData | undefined
    if (reqSlot > 0 && this.mercBySlot.get(reqSlot)?.id === itemId) {
      prev ??= this.mercBySlot.get(reqSlot)
      this.mercBySlot.delete(reqSlot)
    }
    for (const [s, m] of this.mercBySlot.entries()) {
      if (m.id === itemId) {
        prev ??= m
        this.mercBySlot.delete(s)
      }
    }
    this.merc.delete(itemId)
    this.refreshOrDeleteAllById(itemId, deleteSocketKids)
    return prev
  }

  private removeBeltItem(itemId: number): ItemData | undefined {
    let prev = this.belt.get(itemId)
    this.belt.delete(itemId)
    if (prev) {
      const bSlot = prev.gridX ?? prev.x ?? 0
      if (this.beltBySlot.get(bSlot)?.id === itemId) {
        this.beltBySlot.delete(bSlot)
      }
    }
    for (const [slot, b] of this.beltBySlot.entries()) {
      if (b.id === itemId) {
        prev ??= b
        this.beltBySlot.delete(slot)
      }
    }
    return prev
  }

  private removeContainerGridOrCursorItem(itemId: number): ItemData | undefined {
    const prev =
      this.inventory.get(itemId) ??
      this.stash.get(itemId) ??
      this.cube.get(itemId) ??
      this.tradeSelf.get(itemId) ??
      this.tradePartner.get(itemId) ??
      (this.cursor?.id === itemId ? this.cursor : undefined)
    this.inventory.delete(itemId)
    this.stash.delete(itemId)
    this.cube.delete(itemId)
    this.tradeSelf.delete(itemId)
    this.tradePartner.delete(itemId)
    if (this.cursor?.id === itemId) {
      this.cursor = null
    }
    return prev
  }

  /**
   * Removes an item ONLY if it is currently in the NPC shop (`this.shop`).
   * Matches `D2Client.dll 0x6FB34167` (`D2Common.#10646(pNpcInv, pItem)`): never touches player containers.
   */
  removeShopItemById(itemId: number): ItemData | undefined {
    const existing = this.shop.get(itemId)
    if (!existing) {
      return undefined
    }
    this.revision++
    this.shop.delete(itemId)
    this.deleteIfUnheld(itemId)
    return existing
  }

  /**
   * Removes all tracked equipment for a remote hireling/monster (`UnitRemove` or `S2C 0x92`),
   * without touching local `merc`, `mercBySlot`, or local `allById`.
   */
  removeMercEquipment(mercId: number): number[] {
    const mercSlots = this.remoteEquipmentByMercId.get(mercId)
    if (!mercSlots) return []
    this.revision++
    const entries = [...mercSlots.values()]
    this.remoteEquipmentByMercId.delete(mercId)
    const removed: number[] = []
    for (const eq of entries) {
      const socketChildren = this.remoteMercSockets.get(eq.id)
      this.releaseRemoteMercItemIndex(eq.id, mercId, true)
      if (!this.remoteEquipmentByMercItemId.has(eq.id)) {
        removed.push(eq.id)
        if (socketChildren) {
          for (const child of socketChildren) {
            if (!this.remoteEquipmentByMercItemId.has(child.id)) {
              removed.push(child.id)
            }
          }
        }
      }
    }
    return removed
  }

  private syncEmbeddedSocketChildren(host: ItemData): void {
    const embedded = (host as { socketedItems?: readonly ItemData[] }).socketedItems
    if (!Array.isArray(embedded) || embedded.length === 0) {
      return
    }
    const existing = this.sockets.get(host.id)
    if (existing && existing.length >= embedded.length) {
      return
    }
    const normalized: ItemData[] = embedded.map((child) => {
      const storedChild: ItemData = {
        ...child,
        ownerType: 4,
        ownerId: host.id,
        location: 6,
        container: 'socket',
        inSocket: true,
      }
      const existingById = this.allById.get(storedChild.id)
      const ownedByOtherLocal =
        this.isHeldInLocalPlayerContainer(storedChild.id) &&
        !(existingById?.container === 'socket' && existingById.ownerId === host.id)
      if (
        !ownedByOtherLocal &&
        !this.ground.has(storedChild.id) &&
        !this.tradePartner.has(storedChild.id) &&
        !this.shop.has(storedChild.id)
      ) {
        this.allById.set(storedChild.id, storedChild)
      }
      return storedChild
    })
    this.sockets.set(host.id, normalized)
  }

  /**
   * Removes an item from whichever container currently holds it.
   */
  removeItemById(itemId: number): ItemData | undefined {
    this.revision++
    const existing = this.allById.get(itemId)
    this.allById.delete(itemId)
    this.inventory.delete(itemId)
    if (this.equipment.has(itemId)) {
      const eq = this.equipment.get(itemId)!
      this.equipment.delete(itemId)
      const slot = eq.bodyLoc || eq.equippedSlot || (eq as { equipSlot?: number }).equipSlot || 0
      if (this.equipmentBySlot.get(slot)?.id === itemId) {
        this.equipmentBySlot.delete(slot)
      }
    }
    if (this.remoteEquipmentByItemId.has(itemId)) {
      const remoteLoc = this.remoteEquipmentByItemId.get(itemId)!
      this.remoteEquipmentByItemId.delete(itemId)
      const playerSlots = this.remoteEquipmentByPlayerId.get(remoteLoc.playerId)
      if (playerSlots && playerSlots.get(remoteLoc.slot)?.id === itemId) {
        playerSlots.delete(remoteLoc.slot)
        if (playerSlots.size === 0) {
          this.remoteEquipmentByPlayerId.delete(remoteLoc.playerId)
        }
      }
    }
    for (const [playerId, playerSlots] of this.remoteEquipmentByPlayerId.entries()) {
      for (const [slot, eq] of playerSlots.entries()) {
        if (eq.id === itemId) {
          playerSlots.delete(slot)
        }
      }
      if (playerSlots.size === 0) {
        this.remoteEquipmentByPlayerId.delete(playerId)
      }
    }
    this.remotePlayerSockets.delete(itemId)
    this.remotePlayerShadowedIds.delete(itemId)
    if (this.belt.has(itemId)) {
      const b = this.belt.get(itemId)!
      this.belt.delete(itemId)
      const bSlot = b.gridX ?? b.x ?? 0
      if (this.beltBySlot.get(bSlot)?.id === itemId) {
        this.beltBySlot.delete(bSlot)
      }
    }
    for (const [slot, b] of this.beltBySlot.entries()) {
      if (b.id === itemId) {
        this.beltBySlot.delete(slot)
      }
    }
    this.stash.delete(itemId)
    this.cube.delete(itemId)
    if (this.cursor?.id === itemId) {
      this.cursor = null
    }
    this.tradeSelf.delete(itemId)
    this.tradePartner.delete(itemId)
    if (this.hasMercItemId(itemId)) {
      const m = Map.prototype.get.call(this.merc, itemId) as ItemData | undefined
      this.merc.delete(itemId)
      if (m) {
        const slot = getBodySlot(m)
        if (this.mercBySlot.get(slot)?.id === itemId) {
          this.mercBySlot.delete(slot)
        }
      }
    }
    for (const [slot, m] of this.mercBySlot.entries()) {
      if (m.id === itemId) {
        this.mercBySlot.delete(slot)
      }
    }
    this.shop.delete(itemId)
    this.ground.delete(itemId)
    for (const [parentId, children] of this.sockets.entries()) {
      const idx = children.findIndex(c => c.id === itemId)
      if (idx !== -1) {
        const next = children.filter(c => c.id !== itemId)
        this.hudRevision++
        if (next.length === 0) {
          this.sockets.delete(parentId)
        } else {
          this.sockets.set(parentId, next)
        }
      }
    }
    return existing
  }

  /**
   * Removes an item ONLY if it is currently on the ground (`this.ground`).
   * Matches D2Client.dll 0x6fb5ca40 -> 0x6fb56ef0 -> 0x6fb32550 (`DUNGEON_FindUnitInRoom`):
   * ground unit removal/pruning never removes items residing in player containers (`inventory`,
   * `equipment`, `belt`, `stash`, `cube`, `cursor`, `merc`, `tradeSelf`, `tradePartner`, `shop`).
   */
  removeGroundItemById(itemId: number): ItemData | undefined {
    this.revision++
    const existing = this.ground.get(itemId)
    if (!existing) {
      return undefined
    }
    this.ground.delete(itemId)
    this.deleteIfUnheld(itemId)
    return existing
  }

  /**
   * Removes all tracked equipment for a remote player when that player leaves the area (`UnitRemove`)
   * or dies (`S2C 0x74 PlayerCorpseAssign`, `D2Client.dll 0x6fac9603..0x6fac96cd`).
   * Returns all removed item IDs (including socketed children).
   */
  removePlayerEquipment(playerId: number): number[] {
    this.revision++
    const playerSlots = this.remoteEquipmentByPlayerId.get(playerId)
    if (!playerSlots) return []
    const entries = [...playerSlots.values()]
    this.remoteEquipmentByPlayerId.delete(playerId)
    const removed: number[] = []
    for (const eq of entries) {
      const isolatedKids = this.remotePlayerSockets.get(eq.id)
      this.releaseRemotePlayerItemIndex(eq.id, playerId, true)
      const survivingLoc = this.remoteEquipmentByItemId.get(eq.id)
      if (survivingLoc) {
        if (!this.isHeldInNonGroundContainer(eq.id) && !this.ground.has(eq.id)) {
          const survivingItem = this.remoteEquipmentByPlayerId
            .get(survivingLoc.playerId)
            ?.get(survivingLoc.slot)
          if (survivingItem) {
            this.allById.set(eq.id, survivingItem)
          }
        }
        continue
      }
      if (isolatedKids) {
        for (const child of isolatedKids) {
          if (
            !this.isHeldInNonGroundContainer(child.id) &&
            !this.ground.has(child.id) &&
            !this.remoteEquipmentByItemId.has(child.id)
          ) {
            removed.push(child.id)
          }
        }
      }
      if (!this.isHeldInNonGroundContainer(eq.id) && !this.ground.has(eq.id)) {
        removed.push(eq.id)
        this.allById.delete(eq.id)
        for (const childId of this.deleteSocketChildren(eq.id)) {
          removed.push(childId)
        }
      }
    }
    return removed
  }

  /**
   * Applies an `ItemEvent` from `0x9C` (`WorldItemAction`) or `0x9D` (`OwnedItemAction`),
   * as well as loopback semantic actions (`'remove'`, `'sell'`, etc.).
   */
  applyItemEvent(
    action: number | string,
    item: ItemData,
    container: ItemContainer,
    selfId?: number,
    options?: ApplyItemEventOptions,
  ): void {
    this.revision++
    if (action === 'remove' || action === 'sell') {
      this.removeItemById(item.id)
      this.deleteSocketChildren(item.id)
      return
    }
    const isPlayerOwnerType =
      item.ownerType === undefined || item.ownerType === 0 || item.ownerType === 'player'
    const isRemotePlayerOwner =
      (item.ownerType === 0 || item.ownerType === 'player') &&
      item.ownerId !== undefined &&
      item.ownerId !== 0 &&
      selfId !== undefined &&
      selfId !== 0 &&
      item.ownerId !== selfId
    const isUnassignedSelfPlayerOwner =
      (item.ownerType === 0 || item.ownerType === 'player') &&
      item.ownerId !== undefined &&
      item.ownerId !== 0 &&
      selfId === 0
    // Strictly matches D2Client.dll `cmp owner, gpPlayerUnit` (`0x6FB35FEE`, `0x6FB36311`, `0x6FB3670F`, `0x6FB358C8`):
    // NEVER evaluates true when gpPlayerUnit is unassigned (selfId === 0 with explicit ownerId), for remote
    // players, for mercenaries (`ownerType === 1`), or for other non-player owners.
    const isRemoteOrUnassignedPlayer = isRemotePlayerOwner || isUnassignedSelfPlayerOwner
    const isLocalPlayerOwner = isPlayerOwnerType && !isRemoteOrUnassignedPlayer
    const isMercOwnerType = item.ownerType === 1 || item.ownerType === 'monster'
    const isItemOwnerType = item.ownerType === 4 || item.ownerType === 'item'
    const effectiveSelfMercId =
      options?.selfMercId !== undefined ? options.selfMercId : this._selfMercId
    const isRemoteMercOwner =
      isMercOwnerType &&
      item.ownerId !== undefined &&
      item.ownerId !== 0 &&
      (effectiveSelfMercId === 0 || item.ownerId !== effectiveSelfMercId)
    const isLocalMercOwner = isMercOwnerType && !isRemoteMercOwner
    const isOtherNonPlayerOwner = !isPlayerOwnerType && !isMercOwnerType

    const numericFlags =
      typeof item.rawFlags === 'number'
        ? item.rawFlags
        : typeof item.flags === 'number'
          ? item.flags
          : 0
    const isDeleted =
      (numericFlags & 0x20) !== 0 ||
      Boolean(
        typeof item.flags === 'object' &&
          item.flags !== null &&
          (item.flags as { deleted?: boolean }).deleted,
      )

    // 0x9C actions 0x0B (AddToShop) & 0x0C (RemoveFromShop) — D2Client.dll 0x6FB34080:
    // - 0x6FB3409B: bInvPage == 0xFF (raw storePage === 0) -> early return.
    // - 0x6FB340A6: shop UI closed ([0x6FBC9721] == 0) -> early return.
    // - 0x6FB34145..0x6FB341D3 (0x0C): remove ONLY if item resides in NPC shop inventory (#10646);
    //   NEVER delete from player containers (equipment/inventory/stash/cube/belt/cursor/merc/sockets).
    // - 0x6FB34207..0x6FB342F4 (0x0B): update/insert inside shop ONLY; never steal a live player-owned item.
    // Unconditional on `action === 0x0b || action === 0x0c` so `location === 6` cannot bypass shop gates.
    if (action === 0x0b || action === 0x0c) {
      if (item.storePage === 0) {
        return
      }
      if (options?.shopOpen === false) {
        return
      }
      if (action === 0x0c) {
        this.removeShopItemById(item.id)
        return
      }
      if (
        this.isHeldInLocalPlayerContainer(item.id) ||
        this.ground.has(item.id) ||
        this.tradePartner.has(item.id)
      ) {
        return
      }
      const rawIdentified0b =
        item.identified !== undefined
          ? Boolean(item.identified)
          : ((item.rawFlags ?? 0) & 0x10) !== 0
      const storedShop: ItemData = {
        ...item,
        container: 'shop',
        identified: rawIdentified0b,
        isGambleMystery: !rawIdentified0b,
        ...(rawIdentified0b
          ? {
              flags: typeof item.flags === 'number' ? ((item.flags | 0x10) >>> 0) : (item.flags as any),
              rawFlags: (((item.rawFlags ?? 0) | 0x10) >>> 0),
            }
          : {
              flags: typeof item.flags === 'number' ? ((item.flags & ~0x10) >>> 0) : (item.flags as any),
              rawFlags: (((item.rawFlags ?? 0) & ~0x10) >>> 0),
            }),
      }
      this.shop.set(storedShop.id, storedShop)
      this.allById.set(storedShop.id, storedShop)
      this.syncEmbeddedSocketChildren(storedShop)
      return
    }

    // 0x9C action 0x0A (D2Client.dll 0x6fb5e122 -> 0x6fb32320):
    // In-place item reload (stack/quantity/stat refresh via D2Common.#11145), NOT socketing.
    // On miss (#11145 error), removes item unit (0x6fb56ef0) without inserting into sockets.get(0).
    // On hit, replaces in its existing container and clears cursor (#10466(pInv, 0)) when
    // D2Common.#10197(D2Common.#10838(pItem), 0x8) == 0 (ITEM_FLAG_INSOCKET clear, 0x6fb323c9..0x6fb323dd).
    if (action === 0x0a) {
      if (isOtherNonPlayerOwner) {
        return
      }
      if (isRemoteMercOwner) {
        const mercId = item.ownerId!
        const mercSlots = this.remoteEquipmentByMercId.get(mercId)
        if (mercSlots) {
          for (const [mSlot, existingRemote] of mercSlots.entries()) {
            if (existingRemote.id === item.id) {
              mercSlots.set(mSlot, {
                ...existingRemote,
                ...item,
                container: existingRemote.container,
                ownerType: item.ownerType ?? existingRemote.ownerType,
                ownerId: item.ownerId ?? existingRemote.ownerId,
                bodyLoc: item.bodyLoc || existingRemote.bodyLoc,
                equippedSlot: item.equippedSlot || existingRemote.equippedSlot,
              })
              break
            }
          }
        }
        return
      }
      if (isRemoteOrUnassignedPlayer) {
        const playerId = item.ownerId
        const playerSlots = playerId ? this.remoteEquipmentByPlayerId.get(playerId) : undefined
        if (playerSlots) {
          for (const [pSlot, existingRemote] of playerSlots.entries()) {
            if (existingRemote.id === item.id) {
              const updatedRemote: ItemData = {
                ...existingRemote,
                ...item,
                container: existingRemote.container,
                ownerType: item.ownerType ?? existingRemote.ownerType,
                ownerId: item.ownerId ?? existingRemote.ownerId,
                bodyLoc: item.bodyLoc || existingRemote.bodyLoc,
                equippedSlot: item.equippedSlot || existingRemote.equippedSlot,
              }
              playerSlots.set(pSlot, updatedRemote)
              if (!this.isHeldInNonGroundContainer(item.id) && !this.ground.has(item.id)) {
                this.allById.set(item.id, updatedRemote)
              }
              break
            }
          }
        }
        return
      }
      if (isLocalMercOwner) {
        if (this.hasMercItemId(item.id)) {
          const existingMerc = Map.prototype.get.call(this.merc, item.id) as ItemData | undefined
          if (existingMerc) {
            const updatedMerc: ItemData = {
              ...existingMerc,
              ...item,
              container: 'merc',
              ownerType: item.ownerType ?? existingMerc.ownerType,
              ownerId: item.ownerId ?? existingMerc.ownerId,
              bodyLoc: item.bodyLoc || existingMerc.bodyLoc,
              equippedSlot: item.equippedSlot || existingMerc.equippedSlot,
            }
            this.merc.set(item.id, updatedMerc)
            for (const [mSlot, mItem] of this.mercBySlot.entries()) {
              if (mItem.id === item.id) this.mercBySlot.set(mSlot, updatedMerc)
            }
            if (
              !this.isHeldInPlayerNonMercContainer(item.id) &&
              !this.ground.has(item.id) &&
              !this.tradePartner.has(item.id) &&
              !this.shop.has(item.id)
            ) {
              this.allById.set(item.id, updatedMerc)
            }
            this.revision++
            this.hudRevision++
          }
        }
        return
      }
      if (!isLocalPlayerOwner) {
        return
      }
      const remoteMercLoc = this.remoteEquipmentByMercItemId.get(item.id)
      if (remoteMercLoc && !this.allById.has(item.id) && item.ownerType === undefined) {
        const mercSlots = this.remoteEquipmentByMercId.get(remoteMercLoc.mercId)
        const existingRemote = mercSlots?.get(remoteMercLoc.slot)
        if (existingRemote) {
          mercSlots!.set(remoteMercLoc.slot, {
            ...existingRemote,
            ...item,
            container: existingRemote.container,
            ownerType: item.ownerType ?? existingRemote.ownerType,
            ownerId: item.ownerId ?? existingRemote.ownerId,
            bodyLoc: item.bodyLoc || existingRemote.bodyLoc,
            equippedSlot: item.equippedSlot || existingRemote.equippedSlot,
          })
        }
        return
      }
      const existing = this.allById.get(item.id)
      if (!existing) {
        if (isLocalPlayerOwner) {
          this.removeItemById(item.id)
          this.deleteSocketChildren(item.id)
        }
        return
      }
      const hasExplicitRawFlags = typeof item.rawFlags === 'number'
      const hasExplicitNumFlags = typeof item.flags === 'number'
      const nextIdentified =
        item.identified !== undefined
          ? Boolean(item.identified)
          : hasExplicitRawFlags
            ? ((item.rawFlags! & 0x10) !== 0)
            : Boolean(existing.identified)
      const baseRaw = hasExplicitRawFlags
        ? item.rawFlags!
        : hasExplicitNumFlags
          ? (item.flags as number)
          : (existing.rawFlags ?? 0)
      const nextRawFlags = (nextIdentified ? baseRaw | 0x10 : baseRaw & ~0x10) >>> 0
      const hasInSocketBit =
        hasExplicitRawFlags || hasExplicitNumFlags
          ? (nextRawFlags & 0x08) !== 0
          : (item.inSocket ?? existing.inSocket) === true || (nextRawFlags & 0x08) !== 0
      // D2Client.dll 0x6FB32320 -> D2Common.#11145: reload replaces item data in-place without
      // leaking stale optional affix/stat fields from `existing`; only structural container placement
      // falls back to `existing` when omitted on the incoming payload.
      const reloaded: ItemData = {
        ...item,
        container: existing.container,
        ownerType: item.ownerType ?? existing.ownerType,
        ownerId: item.ownerId ?? existing.ownerId,
        bodyLoc: item.bodyLoc || existing.bodyLoc,
        equippedSlot: item.equippedSlot || existing.equippedSlot,
        gridX: item.gridX ?? existing.gridX,
        gridY: item.gridY ?? existing.gridY,
        storePage: item.storePage ?? existing.storePage,
        worldX: item.worldX ?? existing.worldX,
        worldY: item.worldY ?? existing.worldY,
        x: item.x ?? existing.x,
        y: item.y ?? existing.y,
        identified: nextIdentified,
        inSocket: hasInSocketBit,
        rawFlags: nextRawFlags,
        ...(hasExplicitNumFlags
          ? { flags: (nextIdentified ? (item.flags as number) | 0x10 : (item.flags as number) & ~0x10) >>> 0 }
          : typeof existing.flags === 'number'
            ? { flags: nextRawFlags }
            : {}),
      }
      const id = reloaded.id
      if (this.inventory.has(id)) this.inventory.set(id, reloaded)
      if (this.stash.has(id)) this.stash.set(id, reloaded)
      if (this.cube.has(id)) this.cube.set(id, reloaded)
      if (this.belt.has(id)) {
        this.belt.set(id, reloaded)
        for (const [bSlot, bItem] of this.beltBySlot.entries()) {
          if (bItem.id === id) this.beltBySlot.set(bSlot, reloaded)
        }
      }
      if (this.equipment.has(id)) {
        this.equipment.set(id, reloaded)
        for (const [eSlot, eItem] of this.equipmentBySlot.entries()) {
          if (eItem.id === id) this.equipmentBySlot.set(eSlot, reloaded)
        }
      }
      if (this.hasMercItemId(id)) {
        this.merc.set(id, reloaded)
        for (const [mSlot, mItem] of this.mercBySlot.entries()) {
          if (mItem.id === id) this.mercBySlot.set(mSlot, reloaded)
        }
      }
      if (this.shop.has(id)) this.shop.set(id, reloaded)
      if (this.tradeSelf.has(id)) this.tradeSelf.set(id, reloaded)
      if (this.tradePartner.has(id)) this.tradePartner.set(id, reloaded)
      if (this.ground.has(id)) this.ground.set(id, reloaded)
      const remoteLoc = this.remoteEquipmentByItemId.get(id)
      if (remoteLoc && !this.isHeldInNonGroundContainer(id) && !this.ground.has(id)) {
        this.remoteEquipmentByPlayerId.get(remoteLoc.playerId)?.set(remoteLoc.slot, reloaded)
      }
      for (const [parentId, children] of this.sockets.entries()) {
        const idx = children.findIndex((c) => c.id === id)
        if (idx >= 0) {
          const nextChildren = [...children]
          nextChildren[idx] = reloaded
          this.sockets.set(parentId, nextChildren)
        }
      }
      if (this.cursor?.id === id) this.cursor = reloaded
      this.allById.set(id, reloaded)
      if (reloaded.container !== 'socket') {
        this.syncEmbeddedSocketChildren(reloaded)
      }
      if (!hasInSocketBit && isLocalPlayerOwner && this.cursor !== null) {
        // D2Client.dll 0x6FB323C9..0x6FB323DD: INVENTORY_SetCursorItem(pInv, NULL) (#10466)
        // detaches cursor WITHOUT calling FreeClientUnit on the held cursor item or its socket children.
        this.cursor = null
      }
      this.revision++
      this.hudRevision++
      return
    }

    // 0x9D action 0x11 AutoUnequip (D2Client.dll 0x6fb5e923 -> 0x6fb35710):
    // Unequips from body slot; for non-local owners (remote player / local or remote merc) returns after unequip
    // (0x6fb358c8: cmp edi, gpPlayer; jne ret). For the local player: clears activeWeaponSlot4/5
    // ([0x6fbcbf58]/[0x6fbcbf5c]) on bodyLoc 4/5, places item into inventory page 0 (storePage 1)
    // via D2Common.#11107/#10405/#10058 (NEVER belt), and clears cursor via #10466(pInv, 0).
    if (action === 0x11) {
      const reqSlot = getBodySlot(item)
      if (isRemotePlayerOwner || isUnassignedSelfPlayerOwner) {
        this.removeRemotePlayerItem(item.id, item.ownerId, reqSlot)
        return
      }
      if (isRemoteMercOwner) {
        this.removeRemoteMercItem(item.id, item.ownerId, reqSlot)
        return
      }
      if (isLocalMercOwner) {
        this.removeLocalMercItem(item.id, reqSlot)
        return
      }
      if (!isLocalPlayerOwner) {
        // D2Client.dll 0x6fb35879/0x6fb358c8 (`cmp edi, gpPlayer; jne ret`): non-{player,merc} owners
        // can never match gpPlayer, so never mutate local inventory, weapon slots, or cursor.
        return
      }
      const prevEq = this.equipment.get(item.id) ?? (reqSlot > 0 ? this.equipmentBySlot.get(reqSlot) : undefined)
      // D2Client.dll 0x6FB3577C (`#10412` NULL -> return): never fabricate an inventory item on an empty bodyLoc slot.
      if (!prevEq) {
        return
      }
      const unequipSlot = reqSlot || getBodySlot(prevEq)
      if (unequipSlot === 4) {
        this.activeWeaponSlot4 = 0
      } else if (unequipSlot === 5) {
        this.activeWeaponSlot5 = 0
      }
      this.removeItemById(item.id)
      this.remoteMercShadowedIds.delete(item.id)
      this.remotePlayerShadowedIds.delete(item.id)
      if (unequipSlot > 0 && this.equipmentBySlot.get(unequipSlot)?.id === item.id) {
        this.equipmentBySlot.delete(unequipSlot)
      }
      const isIdentified =
        item.identified !== undefined ? Boolean(item.identified) : (numericFlags & 0x10) !== 0
      const cleanedRaw = ((numericFlags & ~0x01) | (isIdentified ? 0x10 : 0)) >>> 0
      const nextRawFlags = (isIdentified ? cleanedRaw : cleanedRaw & ~0x10) >>> 0
      const storedInv: ItemData = {
        ...item,
        container: 'inventory',
        location: 0,
        storePage: 1,
        bodyLoc: 0,
        equippedSlot: 0,
        equipped: false,
        gridX: item.gridX ?? item.x,
        gridY: item.gridY ?? item.y,
        identified: isIdentified,
        rawFlags: nextRawFlags,
        ...(typeof item.flags === 'number'
          ? {
              flags: (isIdentified
                ? (item.flags & ~0x01) | 0x10
                : item.flags & ~0x11) >>> 0,
            }
          : {}),
      }
      this.inventory.set(storedInv.id, storedInv)
      this.allById.set(storedInv.id, storedInv)
      this.syncEmbeddedSocketChildren(storedInv)
      if (this.cursor !== null) {
        // D2Client.dll 0x6FB3593B: INVENTORY_SetCursorItem(pInv, 0) (#10466) detaches cursor WITHOUT
        // calling FreeClientUnit on an unrelated held cursor item or its socket children.
        this.cursor = null
      }
      return
    }

    // 0x05 RemoveFromContainer (D2Client.dll 0x6fb344f0):
    // Container-scoped removal (inventory/stash/cube/tradeSelf/tradePartner/cursor); never removes items
    // exclusively in equipment/merc/shop/ground, and never allows remote players/mercs to delete local
    // items or hijack the local player's cursor.
    if (action === 0x05) {
      if (isRemoteMercOwner || isOtherNonPlayerOwner) {
        return
      }
      if (container === 'tradePartner' || (this.tradePartner.has(item.id) && !this.isHeldInLocalPlayerContainer(item.id))) {
        if (isDeleted && this.tradePartner.delete(item.id)) {
          this.deleteIfUnheld(item.id)
        }
        return
      }
      if (isLocalMercOwner) {
        this.removeLocalMercItem(item.id)
        return
      }
      if (!isLocalPlayerOwner) {
        return
      }
      if (isDeleted) {
        const removed = this.removeContainerGridOrCursorItem(item.id)
        if (removed !== undefined) {
          this.deleteIfUnheld(item.id)
        }
        return
      }
      // Pickup from container grid to local player cursor (IFLAG_DELETED clear, D2Client.dll 0x6FB34582 #10646):
      // Strictly requires item membership in owner's container; never deletes ground/shop or fabricates cursor item.
      const removedFromGrid = this.removeContainerGridOrCursorItem(item.id)
      if (removedFromGrid === undefined) {
        return
      }
      this.remoteMercShadowedIds.delete(item.id)
      this.remotePlayerShadowedIds.delete(item.id)
      const cursorItem05: ItemData = {
        ...item,
        container: 'cursor',
      }
      this.cursor = cursorItem05
      this.allById.set(item.id, cursorItem05)
      this.syncEmbeddedSocketChildren(cursorItem05)
      return
    }

    // 0x9C action 0x0D HandleItemSwapInContainer (D2Client.dll 0x6FB35AA0 -> 0x6FB33D00 / 0x6FB33EC0):
    // Looks up existing item in the client item hash table (0x6FBBAE08, returning if absent) and
    // dispatches strictly on existing `pItem->dwAnimMode` ([eax+0x10]), NOT `pInv->pCursorItem`:
    // - in container grid (mode 0) -> 0x6FB33D00: remove from container, recreate if flags&0x01, move to cursor.
    // - on cursor (mode 4) -> 0x6FB33EC0: reject storePage === 0 (0xFF), place into container WITHOUT clearing cursor.
    // In D2Game.dll 0x6FCF7300 (C2S 0x1F), `#10050` appends `pTargetItem` (0x6FCF753B) before `pCursorItem`
    // (0x6FCF7624), and `D2Common.#10466` (0x6FD71790) overwrites `[pInv+0x20]` without freeing the displaced
    // cursor item or clearing its `dwAnimMode == 4`, so `existing0d.container === 'cursor'` must be accepted
    // even after `this.cursor` has already shifted to the swapped-out container item.
    if (action === 0x0d) {
      if (!isLocalPlayerOwner) {
        return
      }
      const existing0d = this.allById.get(item.id)
      if (!existing0d) {
        return
      }
      const existingInContainer =
        this.inventory.has(item.id) ||
        this.stash.has(item.id) ||
        this.cube.has(item.id) ||
        this.tradeSelf.has(item.id) ||
        this.tradePartner.has(item.id)
      if (existingInContainer) {
        this.removeContainerGridOrCursorItem(item.id)
        if ((numericFlags & 0x01) !== 0) {
          this.deleteSocketChildren(item.id)
        }
        this.remoteMercShadowedIds.delete(item.id)
        this.remotePlayerShadowedIds.delete(item.id)
        const cursor0d: ItemData = {
          ...item,
          container: 'cursor',
          location: 4,
          bodyLoc: 0,
          equippedSlot: 0,
        }
        this.cursor = cursor0d
        this.allById.set(item.id, cursor0d)
        this.syncEmbeddedSocketChildren(cursor0d)
        return
      }
      if (this.cursor?.id === item.id || existing0d.container === 'cursor') {
        if (item.invPage === 0xff) {
          return
        }
        const targetPage =
          item.storePage === 2
            ? 'tradePartner'
            : item.storePage === 3
              ? 'tradeSelf'
              : item.storePage === 4
                ? 'cube'
                : item.storePage === 5
                  ? 'stash'
                  : container === 'stash' || container === 'cube' || container === 'tradeSelf' || container === 'tradePartner'
                    ? container
                    : 'inventory'
        const stored0d: ItemData = {
          ...item,
          container: targetPage,
          location: 0,
        }
        if (targetPage === 'inventory') this.inventory.set(stored0d.id, stored0d)
        else if (targetPage === 'stash') this.stash.set(stored0d.id, stored0d)
        else if (targetPage === 'cube') this.cube.set(stored0d.id, stored0d)
        else if (targetPage === 'tradeSelf') this.tradeSelf.set(stored0d.id, stored0d)
        else if (targetPage === 'tradePartner') this.tradePartner.set(stored0d.id, stored0d)
        this.allById.set(stored0d.id, stored0d)
        this.syncEmbeddedSocketChildren(stored0d)
        return
      }
      return
    }

    // 0x9C action 0x10 HandleItemSwapInBelt (D2Client.dll 0x6FB32E10 -> 0x6FB32A00 / 0x6FB32B20):
    // Looks up existing item in the client item hash table (0x6FBBAE08, returning if absent) and
    // dispatches strictly on existing `pItem->dwAnimMode` ([eax+0x10]), NOT `pInv->pCursorItem`:
    // - in belt (mode 2) -> 0x6FB32A00: remove from belt, move to cursor.
    // - on cursor (mode 4) -> 0x6FB32B20: place into belt slot WITHOUT clearing cursor or deleting occupant.
    // In D2Game.dll 0x6FCF5A00 (C2S 0x25), `#10050` appends `pBeltItem` (0x6FCF5B53) before `pCursorItem`
    // (0x6FCF5BE0), so `existing10.container === 'cursor'` must be accepted after `this.cursor` shifts.
    if (action === 0x10) {
      if (!isLocalPlayerOwner) {
        return
      }
      const existing10 = this.allById.get(item.id)
      if (!existing10) {
        return
      }
      if (this.belt.has(item.id)) {
        this.removeBeltItem(item.id)
        this.remoteMercShadowedIds.delete(item.id)
        this.remotePlayerShadowedIds.delete(item.id)
        const cursor10: ItemData = {
          ...item,
          container: 'cursor',
          location: 4,
          bodyLoc: 0,
          equippedSlot: 0,
        }
        this.cursor = cursor10
        this.allById.set(item.id, cursor10)
        this.syncEmbeddedSocketChildren(cursor10)
        return
      }
      if (this.cursor?.id === item.id || existing10.container === 'cursor') {
        const bSlot = item.gridX ?? item.x ?? 0
        const stored10: ItemData = {
          ...item,
          container: 'belt',
          location: 2,
        }
        this.belt.set(stored10.id, stored10)
        this.beltBySlot.set(bSlot, stored10)
        this.allById.set(stored10.id, stored10)
        this.syncEmbeddedSocketChildren(stored10)
        return
      }
      return
    }

    // 0x9D action 0x15 HandleItemUpdateStats (D2Client.dll 0x6FB34F00):
    // Player-only (0x6FB34F73: owner->type != 0 returns). Dispatches by bitstream location:
    // 0 (container, self only, storePage!=0), 1 (equipped, self/remote, slot must be occupied),
    // 2 (belt, self only), 4 (cursor, self only); locations 3/5/6 are no-ops.
    if (action === 0x15) {
      if (!isPlayerOwnerType) {
        return
      }
      const loc = item.location
      if (loc === 3 || loc === 5 || loc === 6) {
        return
      }
      if (loc === 1) {
        const slot = getBodySlot(item)
        if (slot <= 0) return
        if (isRemoteOrUnassignedPlayer) {
          const pid = item.ownerId
          const playerSlots = pid ? this.remoteEquipmentByPlayerId.get(pid) : undefined
          const prevInSlot = playerSlots?.get(slot)
          if (!prevInSlot) return
          const prevId = prevInSlot.id
          if (prevId !== item.id) {
            playerSlots!.delete(slot)
            this.releaseRemotePlayerItemIndex(prevId, pid, true)
            this.deleteIfUnheld(prevId)
          } else if (!this.isHeldByOtherRemotePlayer(item.id, pid)) {
            this.remotePlayerSockets.delete(item.id)
            if (
              !this.isHeldInNonGroundContainer(item.id) &&
              !this.ground.has(item.id) &&
              !this.remotePlayerShadowedIds.has(item.id)
            ) {
              this.deleteSocketChildren(item.id)
            }
          }
          const stored15Remote: ItemData = { ...item, container: 'equipment', location: 1 }
          playerSlots!.set(slot, stored15Remote)
          this.remoteEquipmentByItemId.set(stored15Remote.id, { playerId: pid!, slot })
          if (this.isHeldInLocalPlayerContainer(stored15Remote.id)) {
            this.remotePlayerShadowedIds.add(stored15Remote.id)
          } else {
            this.remotePlayerShadowedIds.delete(stored15Remote.id)
          }
          if (!this.isHeldInNonGroundContainer(stored15Remote.id) && !this.ground.has(stored15Remote.id)) {
            this.allById.set(stored15Remote.id, stored15Remote)
          }
          return
        }
        const prevInSlot = this.equipmentBySlot.get(slot)
        if (!prevInSlot) return
        const prevId = prevInSlot.id
        if (prevId !== item.id) {
          this.equipment.delete(prevId)
          this.equipmentBySlot.delete(slot)
          this.deleteSocketChildren(prevId)
          this.deleteIfUnheld(prevId)
        } else {
          this.deleteSocketChildren(item.id)
        }
        const stored15Eq: ItemData = { ...item, container: 'equipment', location: 1 }
        this.equipment.set(stored15Eq.id, stored15Eq)
        this.equipmentBySlot.set(slot, stored15Eq)
        this.allById.set(stored15Eq.id, stored15Eq)
        this.syncEmbeddedSocketChildren(stored15Eq)
        if (slot === 4) this.activeWeaponSlot4 = resolveWeaponClassEnum10332(stored15Eq.code)
        else if (slot === 5) this.activeWeaponSlot5 = resolveWeaponClassEnum10332(stored15Eq.code)
        if ((numericFlags & 0x08) === 0 && this.cursor !== null) {
          this.cursor = null
        }
        return
      }
      if (!isLocalPlayerOwner) {
        return
      }
      if (loc === 0) {
        if (item.invPage === 0xff) return
        this.removeItemById(item.id)
        this.deleteSocketChildren(item.id)
        const targetCont =
          item.storePage === 2
            ? 'tradePartner'
            : item.storePage === 3
              ? 'tradeSelf'
              : item.storePage === 4
                ? 'cube'
                : item.storePage === 5
                  ? 'stash'
                  : container === 'stash' || container === 'cube' || container === 'tradeSelf' || container === 'tradePartner'
                    ? container
                    : 'inventory'
        const stored15Cont: ItemData = { ...item, container: targetCont, location: 0 }
        if (targetCont === 'inventory') this.inventory.set(stored15Cont.id, stored15Cont)
        else if (targetCont === 'stash') this.stash.set(stored15Cont.id, stored15Cont)
        else if (targetCont === 'cube') this.cube.set(stored15Cont.id, stored15Cont)
        else if (targetCont === 'tradeSelf') this.tradeSelf.set(stored15Cont.id, stored15Cont)
        else if (targetCont === 'tradePartner') this.tradePartner.set(stored15Cont.id, stored15Cont)
        this.allById.set(stored15Cont.id, stored15Cont)
        this.syncEmbeddedSocketChildren(stored15Cont)
        if (targetCont !== 'tradePartner' && this.cursor !== null) {
          this.cursor = null
        }
        return
      }
      if (loc === 2) {
        const bSlot = item.gridX ?? item.x ?? 0
        this.removeItemById(item.id)
        this.deleteSocketChildren(item.id)
        const stored15Belt: ItemData = { ...item, container: 'belt', location: 2 }
        this.belt.set(stored15Belt.id, stored15Belt)
        this.beltBySlot.set(bSlot, stored15Belt)
        this.allById.set(stored15Belt.id, stored15Belt)
        this.syncEmbeddedSocketChildren(stored15Belt)
        return
      }
      if (loc === 4) {
        this.removeItemById(item.id)
        this.deleteSocketChildren(item.id)
        const stored15Cur: ItemData = { ...item, container: 'cursor', location: 4 }
        this.cursor = stored15Cur
        this.allById.set(stored15Cur.id, stored15Cur)
        this.syncEmbeddedSocketChildren(stored15Cur)
        return
      }
      return
    }

    // 0x9D action 0x16 HandleItemCopyToCursor (D2Client.dll 0x6FB33790):
    // Frees existing item + socket children, forces STAT_QUANTITY (0x46 = 70) = 1 (0x6FB3381F..26),
    // never checks IFLAG_DELETED (0x20), and places on local player cursor only.
    if (action === 0x16) {
      if (!isLocalPlayerOwner) {
        return
      }
      const reqSlot16 = getBodySlot(item)
      const prevEq16 = this.equipment.get(item.id)
      const unequipSlot16 = reqSlot16 || (prevEq16 ? getBodySlot(prevEq16) : 0)
      if (unequipSlot16 === 4) {
        this.activeWeaponSlot4 = 0
      } else if (unequipSlot16 === 5) {
        this.activeWeaponSlot5 = 0
      }
      this.removeItemById(item.id)
      this.deleteSocketChildren(item.id)
      this.remoteMercShadowedIds.delete(item.id)
      this.remotePlayerShadowedIds.delete(item.id)
      const baseStats16 = Array.isArray(item.stats) ? item.stats : []
      const hasQtyStat = baseStats16.some((s) => s.statId === 70)
      const clampedStats16 = hasQtyStat
        ? baseStats16.map((s) => (s.statId === 70 ? { ...s, value: 1 } : s))
        : [...baseStats16, { statId: 70, param: 0, value: 1 }]
      const cursorItem16: ItemData = {
        ...item,
        quantity: 1,
        stats: clampedStats16,
        container: 'cursor',
        location: 4,
        bodyLoc: 0,
        equippedSlot: 0,
      }
      this.cursor = cursorItem16
      this.allById.set(item.id, cursorItem16)
      this.syncEmbeddedSocketChildren(cursorItem16)
      return
    }

    // 0x9D action 0x09 HandleItemSwapBodyItem (D2Client.dll 0x6FB369E0):
    // Dispatches STRICTLY on IFLAG_SWITCHIN (0x40 -> 0x6FB35CF0) vs IFLAG_SWITCHOUT (0x80 -> 0x6FB34300);
    // when NEITHER flag is set, complete no-op (0x6FB36A2A). Non-player/non-local-merc owners are ignored;
    // local merc switchout removes only from merc slots without touching local cursor.
    if (action === 0x09) {
      const isSwitchIn = (numericFlags & 0x40) !== 0
      const isSwitchOut = !isSwitchIn && (numericFlags & 0x80) !== 0
      if (!isSwitchIn && !isSwitchOut) {
        return
      }
      const reqSlot09 = getBodySlot(item)
      if (isLocalMercOwner) {
        if (isSwitchOut) {
          this.removeLocalMercItem(item.id, reqSlot09)
          return
        }
        if (reqSlot09 > 0) {
          if (this.isHeldInPlayerNonMercContainer(item.id)) {
            return
          }
          const prevInSlot = this.mercBySlot.get(reqSlot09)
          if (prevInSlot && prevInSlot.id !== item.id) {
            this.merc.delete(prevInSlot.id)
            this.mercBySlot.delete(reqSlot09)
            this.deleteIfUnheld(prevInSlot.id)
          }
          for (const [oldSlot, oldEq] of [...this.mercBySlot.entries()]) {
            if (oldSlot !== reqSlot09 && oldEq.id === item.id) {
              this.mercBySlot.delete(oldSlot)
            }
          }
          const stored09Merc: ItemData = {
            ...item,
            container: 'merc',
            location: 1,
            bodyLoc: reqSlot09,
            equippedSlot: reqSlot09,
          }
          this.merc.set(stored09Merc.id, stored09Merc)
          this.mercBySlot.set(reqSlot09, stored09Merc)
          if (
            !this.isHeldInPlayerNonMercContainer(stored09Merc.id) &&
            !this.ground.has(stored09Merc.id) &&
            !this.tradePartner.has(stored09Merc.id) &&
            !this.shop.has(stored09Merc.id)
          ) {
            this.allById.set(stored09Merc.id, stored09Merc)
          }
        }
        return
      }
      if (!isPlayerOwnerType) {
        return
      }
      if (isSwitchOut) {
        if (isRemoteOrUnassignedPlayer) {
          const pid = item.ownerId
          const playerSlots = pid ? this.remoteEquipmentByPlayerId.get(pid) : undefined
          const targetEq = reqSlot09 > 0 ? playerSlots?.get(reqSlot09) : undefined
          const targetId = targetEq ? targetEq.id : item.id
          this.removeRemotePlayerItem(targetId, pid, reqSlot09)
          return
        }
        // Preserve equipment-scoping invariant: never steal or drop an item held in stash/inventory/etc.
        if (this.isHeldOutsideLocalEquipAndCursor(item.id) && !this.equipment.has(item.id)) {
          return
        }
        // D2Client.dll 0x6FB3436B: look up equipped item by bodyLoc (#11139) first.
        const slotItem = reqSlot09 > 0 ? this.equipmentBySlot.get(reqSlot09) : this.equipment.get(item.id)
        const targetId = slotItem ? slotItem.id : item.id
        const removedEq = this.removeLocalEquipmentItem(targetId, reqSlot09)
        const isHeldElsewhere = this.isHeldOutsideLocalEquipAndCursor(targetId)
        const unequipSlot = (removedEq ? getBodySlot(removedEq) : 0) || reqSlot09
        if (removedEq !== undefined || (reqSlot09 > 0 && !isHeldElsewhere)) {
          if (unequipSlot === 4) {
            this.activeWeaponSlot4 = 0
          } else if (unequipSlot === 5) {
            this.activeWeaponSlot5 = 0
          }
        }
        if (removedEq === undefined && isHeldElsewhere) {
          return
        }
        if ((numericFlags & 0x01) !== 0) {
          this.deleteSocketChildren(targetId)
        }
        this.remoteMercShadowedIds.delete(targetId)
        this.remotePlayerShadowedIds.delete(targetId)
        const cursorItem09: ItemData = {
          ...(removedEq ?? item),
          ...item,
          id: targetId,
          container: 'cursor',
          location: 4,
          bodyLoc: 0,
          equippedSlot: 0,
        }
        this.cursor = cursorItem09
        this.allById.set(targetId, cursorItem09)
        this.syncEmbeddedSocketChildren(cursorItem09)
        return
      }
      // isSwitchIn (0x40 -> 0x6FB35CF0): equip into bodyLoc WITHOUT clearing cursor or moving occupant to cursor.
      if (reqSlot09 <= 0) {
        return
      }
      if (isRemoteOrUnassignedPlayer) {
        const pid = item.ownerId
        if (!pid) return
        let playerSlots = this.remoteEquipmentByPlayerId.get(pid)
        if (!playerSlots) {
          playerSlots = new ArmSlotMap()
          this.remoteEquipmentByPlayerId.set(pid, playerSlots)
        }
        const prevInSlot = playerSlots.get(reqSlot09)
        if (prevInSlot && prevInSlot.id !== item.id) {
          playerSlots.delete(reqSlot09)
          this.releaseRemotePlayerItemIndex(prevInSlot.id, pid, true)
          this.deleteIfUnheld(prevInSlot.id)
        }
        for (const [oldSlot, oldEq] of [...playerSlots.entries()]) {
          if (oldSlot !== reqSlot09 && oldEq.id === item.id) {
            playerSlots.delete(oldSlot)
          }
        }
        const stored09Remote: ItemData = { ...item, container: 'equipment', location: 1 }
        playerSlots.set(reqSlot09, stored09Remote)
        this.remoteEquipmentByItemId.set(stored09Remote.id, { playerId: pid, slot: reqSlot09 })
        if (this.isHeldInLocalPlayerContainer(stored09Remote.id)) {
          this.remotePlayerShadowedIds.add(stored09Remote.id)
        } else {
          this.remotePlayerShadowedIds.delete(stored09Remote.id)
        }
        if (!this.isHeldInNonGroundContainer(stored09Remote.id) && !this.ground.has(stored09Remote.id)) {
          this.allById.set(stored09Remote.id, stored09Remote)
        }
        return
      }
      const prevCur09 = this.cursor
      if (prevCur09?.id !== item.id) {
        this.removeLocalEquipmentItem(item.id, reqSlot09)
      }
      const prevInSlot09 = this.equipmentBySlot.get(reqSlot09)
      if (prevInSlot09 && prevInSlot09.id !== item.id) {
        this.equipment.delete(prevInSlot09.id)
        this.equipmentBySlot.delete(reqSlot09)
        this.deleteIfUnheld(prevInSlot09.id)
      }
      const stored09: ItemData = {
        ...item,
        container: 'equipment',
        location: 1,
        bodyLoc: reqSlot09,
        equippedSlot: reqSlot09,
      }
      this.equipment.set(stored09.id, stored09)
      this.equipmentBySlot.set(reqSlot09, stored09)
      this.allById.set(stored09.id, stored09)
      this.syncEmbeddedSocketChildren(stored09)
      if (reqSlot09 === 4) this.activeWeaponSlot4 = resolveWeaponClassEnum10332(stored09.code)
      else if (reqSlot09 === 5) this.activeWeaponSlot5 = resolveWeaponClassEnum10332(stored09.code)
      return
    }

    // 0x08 Unequip (D2Client.dll 0x6fb35ed0):
    // At 0x6fb35fee, D2Client strictly checks `cmp owner, gpPlayerUnit`.
    // For ANY non-local owner (remote players, remote mercs, AND local mercs), removes/frees ONLY from
    // that owner's equipment and NEVER touches the local player's cursor!
    // Only for gpPlayerUnit does it clear activeWeaponSlot4/5 (0x6fb3601c..0x6fb3602a), delete on
    // IFLAG_DELETED (0x20), else move to cursor and clear ITEMFLAG_NOEQUIP (0x4000, 0x6fb360ea..0x6fb36105).
    if (action === 0x08) {
      const reqSlot = getBodySlot(item)
      if (isRemoteOrUnassignedPlayer) {
        this.removeRemotePlayerItem(item.id, item.ownerId, reqSlot)
        return
      }
      if (isRemoteMercOwner) {
        this.removeRemoteMercItem(item.id, item.ownerId, reqSlot)
        return
      }
      if (isLocalMercOwner) {
        this.removeLocalMercItem(item.id, reqSlot)
        return
      }
      if (!isLocalPlayerOwner) {
        return
      }
      const removedEq = this.removeLocalEquipmentItem(item.id, reqSlot)
      const isHeldElsewhere = this.isHeldOutsideLocalEquipAndCursor(item.id)
      const unequipSlot = (removedEq ? getBodySlot(removedEq) : 0) || reqSlot
      if (removedEq !== undefined || (reqSlot > 0 && !isHeldElsewhere)) {
        if (unequipSlot === 4) {
          this.activeWeaponSlot4 = 0
        } else if (unequipSlot === 5) {
          this.activeWeaponSlot5 = 0
        }
      }
      if (isDeleted) {
        if (removedEq !== undefined) {
          this.deleteIfUnheld(item.id)
        }
        return
      }
      if (removedEq === undefined && isHeldElsewhere) {
        return
      }
      this.remoteMercShadowedIds.delete(item.id)
      this.remotePlayerShadowedIds.delete(item.id)
      const cursorItem: ItemData = {
        ...item,
        ...clearNoEquipFlag113c(item),
        container: 'cursor',
        location: 4,
        bodyLoc: 0,
        equippedSlot: 0,
      }
      this.cursor = cursorItem
      this.allById.set(item.id, cursorItem)
      this.syncEmbeddedSocketChildren(cursorItem)
      return
    }

    // 0x0F RemoveFromBelt (D2Client.dll 0x6fb32c60):
    // Strictly targets gpPlayer's belt inventory (0x6fb32c81 / 0x6fb32d07 #10646); branches
    // strictly on IFLAG_DELETED (0x20 at 0x6FB32D8B): if set, frees unit; if clear, moves to cursor.
    if (action === 0x0f) {
      if (!isLocalPlayerOwner) {
        return
      }
      const removedBelt = this.removeBeltItem(item.id)
      if (removedBelt === undefined) {
        return
      }
      if (isDeleted) {
        this.deleteIfUnheld(item.id)
        return
      }
      this.remoteMercShadowedIds.delete(item.id)
      this.remotePlayerShadowedIds.delete(item.id)
      const cursorBeltItem: ItemData = {
        ...item,
        container: 'cursor',
        location: 4,
      }
      this.cursor = cursorBeltItem
      this.allById.set(item.id, cursorBeltItem)
      this.syncEmbeddedSocketChildren(cursorBeltItem)
      return
    }

    // Remaining cursor-placement actions (0x01 GroundToCursor, 0x12 ToCursor):
    // STRICTLY gated on `isLocalPlayerOwner` so non-local players and mercenaries can never hijack local cursor.
    // Note: 0x00 AddToGround (0x6FB34BB0), 0x02 DroppedToGround (0x6FB34990), and 0x04 PutInContainer (0x6FB34750)
    // NEVER call SetCursorItem even if malformed wire location === 4.
    // 0x6FB34B17 (`0x01` PickedFromGround): strictly verifies bitstream mode == 4 when provided.
    if (action === 0x01 && item.location !== undefined && item.location !== 4) {
      return
    }
    if (action === 0x01 || action === 0x12) {
      if (!isLocalPlayerOwner) {
        return
      }
      this.removeItemById(item.id)
      // D2Client.dll 0x6FB33A48 (0x12 ToCursor -> 0x6FB56EF0 -> 0x6FB32550): recursively free old socket children.
      if (action === 0x12) {
        this.deleteSocketChildren(item.id)
      }
      this.remoteMercShadowedIds.delete(item.id)
      this.remotePlayerShadowedIds.delete(item.id)
      const cursorItem: ItemData = {
        ...item,
        container: 'cursor',
      }
      this.cursor = cursorItem
      this.allById.set(item.id, cursorItem)
      this.syncEmbeddedSocketChildren(cursorItem)
      return
    }

    // 0x9D action 0x17 HandleItemWeaponSwitch (D2Client.dll 0x6FB369B0 -> 0x6FB35B30):
    // - 0x6FB35B5E (`cmpl $0x0, (%edi)`): strictly player (`ownerType === 0`) ONLY — never mercenaries (`ownerType === 1`).
    // - 0x6FB35B9B (`ITEMS_CheckItemFlag(item, 0x01)`): requires `ITEM_FLAG_EQUIPPED (0x01)`.
    if (action === 0x17) {
      if (!isPlayerOwnerType || (numericFlags & 0x01) === 0) {
        return
      }
    }
    // 0x9D action 0x14 HandleItemMoveToBodyLoc (D2Client.dll 0x6FB354E0):
    // For gpPlayer (0x6FB3555C..0x6FB35599), requires existing item in local player's container (#10646);
    // returns early if absent.
    if (action === 0x14 && isLocalPlayerOwner) {
      const existsInLocalInv =
        this.inventory.has(item.id) ||
        this.cursor?.id === item.id ||
        this.stash.has(item.id) ||
        this.cube.has(item.id) ||
        this.tradeSelf.has(item.id) ||
        this.belt.has(item.id) ||
        this.equipment.has(item.id)
      if (!existsInLocalInv) {
        return
      }
    }

    const isBodyEquipAction =
      action === 0x06 ||
      action === 0x07 ||
      action === 0x08 ||
      action === 0x09 ||
      action === 0x14 ||
      action === 0x17
    let effectiveContainer = container
    if (isMercOwnerType && (effectiveContainer === 'equipment' || isBodyEquipAction)) {
      effectiveContainer = 'merc'
    } else if (isRemoteOrUnassignedPlayer && isBodyEquipAction) {
      // Force remote-player body-equip actions into isolated `equipment` regardless of malformed
      // wire `location` (e.g. `loc=3` ground or `loc=6` socket) so they never touch local containers.
      effectiveContainer = 'equipment'
    } else if (effectiveContainer === 'trade') {
      // Per D2Common.dll 0x6fd7c158 and D2Game.dll 0x6fc91b00:
      // - storePage === 2 (bInvPage = 1) is the partner's trade offer grid (sent via S2C 0x9C action=0x04 with no ownerId header).
      // - storePage === 3 (bInvPage = 2) is the local player's self trade offer grid.
      // Also support explicit remote ownerId on S2C 0x9D packets.
      if (
        (item.ownerId !== undefined && selfId !== undefined && item.ownerId !== selfId) ||
        (item.storePage === 2 && (item.ownerId === undefined || item.ownerId === 0 || item.ownerId === selfId))
      ) {
        effectiveContainer = 'tradePartner'
      } else {
        effectiveContainer = 'tradeSelf'
      }
    }

    // 0x9C action 0x04 HandleItemPutInContainer (D2Client.dll 0x6FB34750):
    // Rejects bInvPage == 0xFF (wire location === 0 && storePage === 0, or malformed location === 4 && storePage === 0)
    // at 0x6FB348F8 before mutating any container or allById.
    if (
      action === 0x04 &&
      ((item.location === 0 && item.invPage === 0xff) ||
        (item.location === 4 && (item.storePage === 0 || item.invPage === 0xff)))
    ) {
      return
    }
    // 0x9D action 0x07 HandleItemIndirectSwapBodyItem (D2Client.dll 0x6FB361A0, jump table 0x6FB36518):
    // Early-returns when bodyLoc is outside {4, 5, 11, 12} (entries 2..6 for 6..10 jump to 0x6FB364F1).
    if (action === 0x07 && effectiveContainer !== 'socket') {
      const slot07 = getBodySlot(item)
      if (!isValidIndirectSwapSlot(slot07)) {
        return
      }
    }

    // Remote mercenary / non-local monster isolation (D2Client.dll 0x6FB36540 -> 0x6FB54E20):
    // Handle ALL containers (including malformed `loc=3` ground and `loc=6` socket on `0x9D`) here so
    // a remote merc NEVER touches local `merc`, `mercBySlot`, `cursor`, `equipment`, `ground`, `allById`, or `sockets`.
    if (isRemoteMercOwner) {
      if (effectiveContainer === 'merc' || effectiveContainer === 'equipment') {
        const mercId = item.ownerId!
        const prevRemote = this.removeRemoteMercItem(item.id, mercId, 0, false)
        const rawIdRemote =
          item.identified !== undefined
            ? Boolean(item.identified)
            : ((item.rawFlags ?? 0) & 0x10) !== 0
        const storedRemote: ItemData = {
          ...item,
          container: 'merc',
          identified: rawIdRemote,
          ...(rawIdRemote
            ? {
                flags: typeof item.flags === 'number' ? ((item.flags | 0x10) >>> 0) : (item.flags as any),
                rawFlags: (((item.rawFlags ?? 0) | 0x10) >>> 0),
              }
            : {
                flags: typeof item.flags === 'number' ? ((item.flags & ~0x10) >>> 0) : (item.flags as any),
                rawFlags: (((item.rawFlags ?? 0) & ~0x10) >>> 0),
              }),
        }
        const slot = getBodySlot(storedRemote) || (prevRemote ? getBodySlot(prevRemote) : 0)
        if (slot > 0) {
          let mercSlots = this.remoteEquipmentByMercId.get(mercId)
          if (!mercSlots) {
            mercSlots = new Map<number, ItemData>()
            this.remoteEquipmentByMercId.set(mercId, mercSlots)
          }
          if (action === 0x07) {
            const oppositeSlot = getOppositeHandSlot(slot)
            if (oppositeSlot > 0) {
              const oppItem = mercSlots.get(oppositeSlot)
              if (oppItem && oppItem.id !== storedRemote.id) {
                mercSlots.delete(oppositeSlot)
                this.releaseRemoteMercItemIndex(oppItem.id, mercId, true)
              }
            }
          }
          const prevInSlot = mercSlots.get(slot)
          if (prevInSlot && prevInSlot.id !== storedRemote.id) {
            mercSlots.delete(slot)
            this.releaseRemoteMercItemIndex(prevInSlot.id, mercId, true)
          }
          mercSlots.set(slot, storedRemote)
          this.remoteEquipmentByMercItemId.set(storedRemote.id, { mercId, slot })
          if (this.isHeldInLocalPlayerContainer(storedRemote.id)) {
            this.remoteMercShadowedIds.add(storedRemote.id)
          } else {
            this.remoteMercShadowedIds.delete(storedRemote.id)
          }
          const embedded = (storedRemote as { socketedItems?: readonly ItemData[] }).socketedItems
          if (Array.isArray(embedded) && embedded.length > 0) {
            this.remoteMercSockets.set(
              storedRemote.id,
              embedded.map((c) => ({ ...c, ownerType: 4, ownerId: storedRemote.id, location: 6, container: 'socket', inSocket: true })),
            )
          }
        } else {
          this.releaseRemoteMercItemIndex(storedRemote.id, mercId, true)
        }
      }
      return
    }

    // Remote / unassigned player with malformed `loc=3` ground or `loc=6` socket on owned packet:
    // never delete/overwrite local player containers or `sockets` (real socket children carry `ownerType === 4`).
    if (isRemoteOrUnassignedPlayer) {
      if (effectiveContainer === 'socket') {
        return
      }
      if (effectiveContainer === 'ground' && (item.opcode === 0x9d || this.isHeldInLocalPlayerContainer(item.id))) {
        return
      }
    }

    // Non-{player,merc} owners:
    // - Only `ownerType === 4` (item) may carry `socket` children (`0x9D 0x13`).
    // - Objects, missiles, tiles, or invalid owner types cannot mutate local private containers, `sockets`,
    //   or collide-delete local items via `ground`.
    if (isOtherNonPlayerOwner) {
      if (effectiveContainer === 'socket') {
        if (!isItemOwnerType) {
          return
        }
      } else if (effectiveContainer === 'ground') {
        if (item.opcode === 0x9d || this.isHeldInLocalPlayerContainer(item.id)) {
          return
        }
      } else if (effectiveContainer !== 'tradePartner') {
        return
      }
    }

    // Local mercenary: only `merc` equipment (and non-colliding non-0x9D `ground`) permitted;
    // never populate player private containers and never alias/steal a live player non-merc item ID.
    if (isLocalMercOwner) {
      if (effectiveContainer === 'merc') {
        if (this.isHeldInPlayerNonMercContainer(item.id)) {
          return
        }
      } else if (
        effectiveContainer !== 'ground' ||
        item.opcode === 0x9d ||
        this.isHeldInPlayerNonMercContainer(item.id)
      ) {
        return
      }
    }

    // Socket child placement (`0x9D 0x13`, `location === 6`):
    // Keep remote-merc children strictly in `remoteMercSockets` (including when parent ID shadows a local item),
    // keep remote-player colliding parents/children in `remotePlayerSockets` (never calling `removeItemById` on
    // a live local player item), and refuse to steal a live local item into a non-local/unknown parent.
    if (effectiveContainer === 'socket') {
      const parentId = item.ownerId ?? 0
      const isRemoteMercParent = this.remoteEquipmentByMercItemId.has(parentId)
      const isRemotePlayerParent = this.remoteEquipmentByItemId.has(parentId)
      const isLocalParent =
        this.isDirectlyInPlayerNonMercContainer(parentId) || this.hasMercItemId(parentId)
      const storedChild: ItemData = { ...item, container: 'socket', location: 6, inSocket: true }
      if (isRemoteMercParent && (!isLocalParent || this.remoteMercShadowedIds.has(parentId))) {
        const prev = this.remoteMercSockets.get(parentId) ?? []
        this.remoteMercSockets.set(parentId, [...prev.filter((x) => x.id !== storedChild.id), storedChild])
        return
      }
      if (isRemotePlayerParent && (!isLocalParent || this.remotePlayerShadowedIds.has(parentId))) {
        if (
          isLocalParent ||
          this.isHeldInNonGroundContainer(storedChild.id) ||
          this.ground.has(storedChild.id)
        ) {
          const prev = this.remotePlayerSockets.get(parentId) ?? []
          this.remotePlayerSockets.set(parentId, [...prev.filter((x) => x.id !== storedChild.id), storedChild])
        } else {
          const prev = this.sockets.get(parentId) ?? []
          this.sockets.set(parentId, [...prev.filter((x) => x.id !== storedChild.id), storedChild])
          this.allById.set(storedChild.id, storedChild)
          this.hudRevision++
        }
        return
      }
      if (
        !isLocalParent &&
        (this.isHeldInNonGroundContainer(storedChild.id) ||
          this.ground.has(storedChild.id) ||
          this.remoteEquipmentByItemId.has(storedChild.id))
      ) {
        return
      }
      // D2Client.dll 0x6FB338B5 (0x9D action 0x13 AddToSocket): require host item exists (never insert under key 0).
      if (action === 0x13 && (parentId <= 0 || (!isLocalParent && !this.allById.has(parentId)))) {
        return
      }
    }

    // Protect live local player / ground / shop / tradePartner items from colliding tradePartner / shop IDs.
    if (
      effectiveContainer === 'tradePartner' &&
      (this.isHeldInLocalPlayerContainer(item.id) ||
        this.ground.has(item.id) ||
        this.shop.has(item.id))
    ) {
      return
    }
    if (
      effectiveContainer === 'shop' &&
      (this.isHeldInLocalPlayerContainer(item.id) ||
        this.ground.has(item.id) ||
        this.tradePartner.has(item.id))
    ) {
      return
    }
    if (effectiveContainer === 'shop' && (item.storePage === 0 || options?.shopOpen === false)) {
      return
    }

    const isRemotePlayerPrivate =
      isRemoteOrUnassignedPlayer &&
      effectiveContainer !== 'tradePartner' &&
      effectiveContainer !== 'socket' &&
      effectiveContainer !== 'ground' &&
      effectiveContainer !== 'shop'

    let prevItem: ItemData | undefined
    if (isRemotePlayerPrivate) {
      prevItem = this.removeRemotePlayerItem(item.id, item.ownerId, 0, false)
    } else if (isLocalMercOwner && effectiveContainer === 'merc') {
      // Remove only from local merc slots (preserving socket children of same item and never stealing player gear).
      prevItem = this.removeLocalMercItem(item.id, 0, false)
    } else if (effectiveContainer === 'shop') {
      prevItem = this.shop.get(item.id)
      this.shop.delete(item.id)
    } else if (effectiveContainer === 'tradePartner') {
      prevItem = this.tradePartner.get(item.id)
      this.tradePartner.delete(item.id)
    } else {
      // Remove previous placement of this item ID before placing into target container
      prevItem = this.removeItemById(item.id)
      if (
        (action === 0x04 && (numericFlags & 0x01) !== 0) ||
        (action === 0x02 && (numericFlags & 0x01) !== 0) ||
        action === 0x03
      ) {
        this.deleteSocketChildren(item.id)
      }
    }

    const rawIdentified =
      item.identified !== undefined
        ? Boolean(item.identified)
        : typeof item.rawFlags === 'number'
          ? (item.rawFlags & 0x10) !== 0
          : typeof item.flags === 'number'
            ? (item.flags & 0x10) !== 0
            : effectiveContainer === 'equipment' || effectiveContainer === 'merc'
    // D2Client.dll 0x6FB333F0 / 0x6FB335C0 / 0x6FB34750: NEVER forge IFLAG_IDENTIFIED (0x10) locally
    // for items leaving a shop or gamble mystery; identification arrives from the server after C2S 0x37.
    const isIdentified = rawIdentified
    const stored: ItemData = {
      ...item,
      container: effectiveContainer,
      identified: isIdentified,
      ...(effectiveContainer === 'shop' && !isIdentified
        ? { isGambleMystery: true }
        : { isGambleMystery: false }),
      ...(isIdentified
        ? {
            flags: typeof item.flags === 'number' ? ((item.flags | 0x10) >>> 0) : (item.flags as any),
            rawFlags: (((item.rawFlags ?? 0) | 0x10) >>> 0),
          }
        : {
            flags: typeof item.flags === 'number' ? ((item.flags & ~0x10) >>> 0) : (item.flags as any),
            rawFlags: (((item.rawFlags ?? 0) & ~0x10) >>> 0),
          }),
    }
    if (isRemotePlayerPrivate) {
      if (effectiveContainer === 'equipment') {
        const slot = getBodySlot(stored)
        if (slot > 0 && stored.ownerId) {
          let playerSlots = this.remoteEquipmentByPlayerId.get(stored.ownerId)
          if (!playerSlots) {
            playerSlots = new ArmSlotMap()
            this.remoteEquipmentByPlayerId.set(stored.ownerId, playerSlots)
          }
          // 0x07 IndirectlySwapBodyItem (D2Client.dll 0x6fb361a0, jump table 0x6fb36518: 4<->5, 11<->12):
          // Removes the incompatible item in the opposite hand slot before equipping `stored` into `slot`.
          if (action === 0x07) {
            const oppositeSlot = getOppositeHandSlot(slot)
            if (oppositeSlot > 0) {
              const oppItem = playerSlots.get(oppositeSlot)
              if (oppItem && oppItem.id !== stored.id) {
                playerSlots.delete(oppositeSlot)
                this.releaseRemotePlayerItemIndex(oppItem.id, stored.ownerId, true)
                this.deleteIfUnheld(oppItem.id)
              }
            }
          }
          const prevInSlot = playerSlots.get(slot)
          if (prevInSlot && prevInSlot.id !== stored.id) {
            const counterpartSlot = action === 0x17 ? getSwapCounterpartSlot(slot) : 0
            if (counterpartSlot > 0 && !playerSlots.has(counterpartSlot)) {
              const displaced: ItemData = {
                ...prevInSlot,
                bodyLoc: counterpartSlot,
                equippedSlot: counterpartSlot,
              }
              playerSlots.set(counterpartSlot, displaced)
              this.remoteEquipmentByItemId.set(displaced.id, {
                playerId: stored.ownerId,
                slot: counterpartSlot,
              })
              if (!this.isHeldInNonGroundContainer(displaced.id) && !this.ground.has(displaced.id)) {
                this.allById.set(displaced.id, displaced)
              }
            } else {
              playerSlots.delete(slot)
              this.releaseRemotePlayerItemIndex(prevInSlot.id, stored.ownerId, true)
              this.deleteIfUnheld(prevInSlot.id)
            }
          }
          playerSlots.set(slot, stored)
          this.remoteEquipmentByItemId.set(stored.id, { playerId: stored.ownerId, slot })
          if (this.isHeldInLocalPlayerContainer(stored.id)) {
            this.remotePlayerShadowedIds.add(stored.id)
          } else {
            this.remotePlayerShadowedIds.delete(stored.id)
          }
          if (!this.isHeldInNonGroundContainer(stored.id) && !this.ground.has(stored.id)) {
            this.allById.set(stored.id, stored)
          }
        } else {
          this.releaseRemotePlayerItemIndex(stored.id, stored.ownerId, true)
        }
      } else {
        this.releaseRemotePlayerItemIndex(stored.id, stored.ownerId, true)
      }
      return
    }

    if (
      !(
        isLocalMercOwner &&
        (this.isHeldInPlayerNonMercContainer(stored.id) ||
          this.ground.has(stored.id) ||
          this.tradePartner.has(stored.id) ||
          this.shop.has(stored.id))
      )
    ) {
      this.allById.set(stored.id, stored)
    }
    if (
      effectiveContainer === 'inventory' ||
      effectiveContainer === 'stash' ||
      effectiveContainer === 'cube' ||
      effectiveContainer === 'belt' ||
      effectiveContainer === 'equipment' ||
      effectiveContainer === 'cursor' ||
      effectiveContainer === 'tradeSelf' ||
      effectiveContainer === 'merc'
    ) {
      this.remoteMercShadowedIds.delete(stored.id)
      this.remotePlayerShadowedIds.delete(stored.id)
    }

    switch (effectiveContainer) {
      case 'ground':
        this.ground.set(stored.id, stored)
        break
      case 'cursor':
        if (isLocalPlayerOwner) {
          this.cursor = stored
        }
        break
      case 'inventory':
        this.inventory.set(stored.id, stored)
        break
      case 'stash':
        this.stash.set(stored.id, stored)
        break
      case 'cube':
        this.cube.set(stored.id, stored)
        break
      case 'equipment': {
        const slot = getBodySlot(stored)
        if (slot > 0) {
          // 0x07 IndirectlySwapBodyItem (D2Client.dll 0x6fb361a0, jump table 0x6fb36518: 4<->5, 11<->12):
          // For gpPlayerUnit only (0x6fb36311), clears weapon slot 4/5 and moves opposite-hand item to cursor.
          if (action === 0x07) {
            const oppositeSlot = getOppositeHandSlot(slot)
            if (oppositeSlot > 0) {
              const oppItem = this.equipmentBySlot.get(oppositeSlot)
              if (oppItem && oppItem.id !== stored.id) {
                this.equipmentBySlot.delete(oppositeSlot)
                this.equipment.delete(oppItem.id)
                if (oppositeSlot === 4) this.activeWeaponSlot4 = 0
                else if (oppositeSlot === 5) this.activeWeaponSlot5 = 0
                const cursorOppItem: ItemData = {
                  ...oppItem,
                  container: 'cursor',
                  location: 4,
                  bodyLoc: 0,
                  equippedSlot: 0,
                }
                this.cursor = cursorOppItem
                this.allById.set(oppItem.id, cursorOppItem)
              }
            }
          }
          const prevInSlot = this.equipmentBySlot.get(slot)
          if (prevInSlot && prevInSlot.id !== stored.id) {
            const counterpartSlot = action === 0x17 ? getSwapCounterpartSlot(slot) : 0
            if (counterpartSlot > 0 && !this.equipmentBySlot.has(counterpartSlot)) {
              const displaced: ItemData = {
                ...prevInSlot,
                bodyLoc: counterpartSlot,
                equippedSlot: counterpartSlot,
              }
              this.equipmentBySlot.set(counterpartSlot, displaced)
              this.equipment.set(displaced.id, displaced)
              this.allById.set(displaced.id, displaced)
              if (counterpartSlot === 4) {
                this.activeWeaponSlot4 = resolveWeaponClassEnum10332(displaced.code)
              } else if (counterpartSlot === 5) {
                this.activeWeaponSlot5 = resolveWeaponClassEnum10332(displaced.code)
              }
            } else {
              this.equipment.delete(prevInSlot.id)
              this.deleteIfUnheld(prevInSlot.id)
            }
          }
          this.equipmentBySlot.set(slot, stored)
          // D2Client.dll 0x6FB31B70 -> D2Common.#10332 (0x6FD72470): store weapon-class enum for slots 4/5,
          // and zero slot 4/5 when a weapon vacates it (e.g. 0x17 switching into empty slot 11/12, 0x6FB351A7/B4).
          // Note: 0x9D action 0x14 (0x6FB354E0 MoveToBodyLoc) NEVER calls 0x6FB31B70 (`[0x6FBCBF58/5C]`).
          if (action !== 0x14) {
            const prevEqSlot = prevItem?.container === 'equipment' ? getBodySlot(prevItem) : 0
            if (prevEqSlot === 4 && slot !== 4 && !this.equipmentBySlot.has(4)) {
              this.activeWeaponSlot4 = 0
            } else if (prevEqSlot === 5 && slot !== 5 && !this.equipmentBySlot.has(5)) {
              this.activeWeaponSlot5 = 0
            }
            if (slot === 4) {
              this.activeWeaponSlot4 = resolveWeaponClassEnum10332(stored.code)
            } else if (slot === 5) {
              this.activeWeaponSlot5 = resolveWeaponClassEnum10332(stored.code)
            }
          }
        }
        this.equipment.set(stored.id, stored)
        // D2Client.dll 0x6FB36720..0x6FB3673D: for gpPlayer 0x9D action 0x06, detach cursor when !(flags & 0x08).
        if (action === 0x06 && (numericFlags & 0x08) === 0 && this.cursor !== null) {
          const prevCursorId = this.cursor.id
          this.cursor = null
          this.deleteIfUnheld(prevCursorId)
        }
        break
      }
      case 'belt': {
        const bSlot = stored.gridX ?? stored.x ?? 0
        const prevInSlot = this.beltBySlot.get(bSlot)
        if (prevInSlot && prevInSlot.id !== stored.id) {
          this.belt.delete(prevInSlot.id)
          this.deleteIfUnheld(prevInSlot.id)
        }
        this.belt.set(stored.id, stored)
        this.beltBySlot.set(bSlot, stored)
        // D2Client.dll 0x6FB33C33 / 0x6FB33C9A (0x9C action 0x0E PutInBelt):
        // unconditionally detach cursor (#10466(pInv, 0)) and stamp quick-slot byte [x+0x6FBCC484]=1 for x < 4.
        if (action === 0x0e && isLocalPlayerOwner) {
          if (this.cursor !== null) {
            this.cursor = null
          }
          if (bSlot >= 0 && bSlot < 4) {
            this.beltQuickSlotFlags[bSlot] = 1
          }
        }
        break
      }
      case 'merc': {
        // Local player's own mercenary (ownerId === selfMercId or ownerless).
        // D2Client.dll 0x6FB36311 (0x07), 0x6FB34437 (0x09), 0x6FB36540 (0x06): merc is NOT gpPlayerUnit,
        // so displaced merc items NEVER overwrite local `this.cursor` and always clean up socket children.
        const mSlot = getBodySlot(stored)
        if (mSlot > 0) {
          if (action === 0x07) {
            const oppositeSlot = getOppositeHandSlot(mSlot)
            if (oppositeSlot > 0) {
              const oppItem = this.mercBySlot.get(oppositeSlot)
              if (oppItem && oppItem.id !== stored.id) {
                this.mercBySlot.delete(oppositeSlot)
                this.merc.delete(oppItem.id)
                this.deleteIfUnheld(oppItem.id)
              }
            }
          }
          const prevInSlot = this.mercBySlot.get(mSlot)
          if (prevInSlot && prevInSlot.id !== stored.id) {
            this.merc.delete(prevInSlot.id)
            this.deleteIfUnheld(prevInSlot.id)
          }
          this.mercBySlot.set(mSlot, stored)
        }
        this.merc.set(stored.id, stored)
        break
      }
      case 'shop':
        this.shop.set(stored.id, stored)
        break
      case 'tradeSelf':
        this.tradeSelf.set(stored.id, stored)
        break
      case 'tradePartner':
        this.tradePartner.set(stored.id, stored)
        break
      case 'socket': {
        const parentId = stored.ownerId ?? 0
        const prev = this.sockets.get(parentId) ?? []
        const nextKids = [...prev.filter(x => x.id !== stored.id), stored]
        this.sockets.set(parentId, nextKids)
        // D2Client.dll 0x6FB33967..0x6FB339AF (0x9D action 0x13 AddToSocket):
        // update host usedSockets/socketedChildCount and clear local cursor when !(flags & 0x08).
        const hostItem = parentId > 0 ? this.allById.get(parentId) : undefined
        if (hostItem) {
          const nextCount = Math.max(hostItem.usedSockets ?? 0, nextKids.length)
          ;(hostItem as { usedSockets?: number; socketedChildCount?: number }).usedSockets = nextCount
          ;(hostItem as { usedSockets?: number; socketedChildCount?: number }).socketedChildCount = Math.max(
            hostItem.socketedChildCount ?? 0,
            nextKids.length,
          )
        }
        if (
          action === 0x13 &&
          !item.inSocket &&
          (numericFlags & 0x08) === 0 &&
          (this.isDirectlyInPlayerNonMercContainer(parentId) || this.hasMercItemId(parentId)) &&
          this.cursor !== null
        ) {
          this.cursor = null
        }
        this.hudRevision++
        break
      }
      default:
        this.inventory.set(stored.id, stored)
        break
    }
    if (effectiveContainer !== 'socket') {
      this.syncEmbeddedSocketChildren(stored)
    }
    // D2Client.dll 0x6FB32660 (called by 0x6FB34750 0x9C action 0x04):
    // For gpPlayerUnit, when bInvPage != 1 (not partner trade offer), detaches cursor (#10466(pInv, 0))
    // without freeing a different held item; partner trade (storePage === 2) preserves cursor.
    if (
      action === 0x04 &&
      isLocalPlayerOwner &&
      effectiveContainer !== 'tradePartner' &&
      effectiveContainer !== 'socket' &&
      this.cursor !== null
    ) {
      this.cursor = null
    }
  }

  /**
   * Drops every store unit. The server sends no RemoveFromShop after C2S 0x30
   * (capture 05-d2gs-vendor-open), so the client frees the store locally.
   */
  clearShop(): void {
    this.revision++
    for (const id of [...this.shop.keys()]) {
      this.shop.delete(id)
      this.deleteIfUnheld(id)
    }
    this.shop.clear()
  }

  /**
   * Drops every ground item unit when switching acts or unloading rooms.
   */
  clearGround(): void {
    this.revision++
    for (const id of [...this.ground.keys()]) {
      this.ground.delete(id)
      this.deleteIfUnheld(id)
    }
    this.ground.clear()
  }

  /**
   * Strips and frees ALL local player inventory items (`D2Client.dll 0x6FB34DAA` -> `D2Common.#11162`
   * `0x6FD71710..0x6FD71747`): zeroes cursor (`[pInv+0x20]=0`) and removes every remaining node across
   * equipment (incl. swap slots 11/12), inventory, belt, stash, cube, and cursor (preserving trade state).
   */
  clearAllPlayerInventory(): number[] {
    const idsToDelete = new Set<number>()
    for (const id of this.equipment.keys()) idsToDelete.add(id)
    for (const it of this.equipmentBySlot.values()) idsToDelete.add(it.id)
    for (const id of this.inventory.keys()) idsToDelete.add(id)
    for (const id of this.belt.keys()) idsToDelete.add(id)
    for (const it of this.beltBySlot.values()) idsToDelete.add(it.id)
    for (const id of this.stash.keys()) idsToDelete.add(id)
    for (const id of this.cube.keys()) idsToDelete.add(id)
    if (this.cursor) idsToDelete.add(this.cursor.id)

    this.activeWeaponSlot4 = 0
    this.activeWeaponSlot5 = 0
    if (idsToDelete.size === 0) {
      return []
    }
    this.revision++
    this.hudRevision++
    this.equipment.clear()
    this.equipmentBySlot.clear()
    this.inventory.clear()
    this.belt.clear()
    this.beltBySlot.clear()
    this.stash.clear()
    this.cube.clear()
    this.cursor = null

    const removed: number[] = []
    for (const id of idsToDelete) {
      const surviving = this.findSurvivingItemById(id)
      if (surviving) {
        this.allById.set(id, surviving)
        if (
          this.remotePlayerShadowedIds.has(id) &&
          !this.isHeldInNonGroundContainer(id) &&
          !this.ground.has(id)
        ) {
          this.remotePlayerShadowedIds.delete(id)
          for (const childId of this.deleteSocketChildren(id)) {
            removed.push(childId)
          }
        }
      } else {
        removed.push(id)
        this.allById.delete(id)
        for (const childId of this.deleteSocketChildren(id)) {
          removed.push(childId)
        }
      }
    }
    return removed
  }

  /**
   * Strips and frees all local player equipped (node-3) items (`equipment` and `equipmentBySlot`)
   * plus their socket children, preserving inventory/belt/stash/cube/cursor/merc containers
   * (`S2C 0x74 PlayerCorpseAssign`, `D2Client.dll 0x6fac9603..0x6fac96cd`).
   */
  clearEquipment(): number[] {
    const idsToDelete = new Set<number>()
    for (const id of this.equipment.keys()) {
      idsToDelete.add(id)
    }
    for (const item of this.equipmentBySlot.values()) {
      idsToDelete.add(item.id)
    }
    this.activeWeaponSlot4 = 0
    this.activeWeaponSlot5 = 0
    if (idsToDelete.size === 0 && this.equipment.size === 0 && this.equipmentBySlot.size === 0) {
      return []
    }
    this.revision++
    this.hudRevision++
    this.equipment.clear()
    this.equipmentBySlot.clear()
    const removed: number[] = []
    for (const id of idsToDelete) {
      const surviving = this.findSurvivingItemById(id)
      if (surviving) {
        this.allById.set(id, surviving)
        if (
          this.remotePlayerShadowedIds.has(id) &&
          !this.isHeldInNonGroundContainer(id) &&
          !this.ground.has(id)
        ) {
          this.remotePlayerShadowedIds.delete(id)
          for (const childId of this.deleteSocketChildren(id)) {
            removed.push(childId)
          }
        }
      } else {
        removed.push(id)
        this.allById.delete(id)
        for (const childId of this.deleteSocketChildren(id)) {
          removed.push(childId)
        }
      }
    }
    return removed
  }

  /**
   * Strips and frees active inventory charms matching `D2Common.#11057` (`0x6fd787d0`),
   * called by `S2C 0x92 RemoveUnitItems` (`D2Client.dll 0x6fb5e230 -> 0x6fb34c60` for `nodePage === 1`):
   * charm item codes (`cm1`/`cm2`/`cm3`, `ItemType === 0x0D`) in inventory page 0,
   * not broken (`(flags & 0x100) === 0`), without flag `0x4000`, identified, and meeting level req.
   * Non-charm inventory items and inactive/unqualified charms remain untouched.
   */
  clearActiveInventoryCharms(playerLevel = 0, charClassCode?: CharacterClassCode | null): number[] {
    const removed: number[] = []
    for (const [id, item] of [...this.inventory.entries()]) {
      const code = (item.code ?? '').trim().toLowerCase()
      if (!CHARM_ITEM_CODES_113C.has(code)) continue
      const rawFlags =
        typeof item.rawFlags === 'number'
          ? item.rawFlags
          : typeof item.flags === 'number'
            ? item.flags
            : 0
      if ((rawFlags & 0x100) !== 0 || item.broken === true) continue
      if ((rawFlags & 0x4000) !== 0) continue
      if (item.identified === false) continue
      const reqLvl = resolveOnlineItemReqLevel(item, undefined, undefined, charClassCode ?? undefined)
      if (reqLvl > 0 && playerLevel < reqLvl) continue
      removed.push(id)
      this.inventory.delete(id)
      this.allById.delete(id)
      const socketChildren = this.sockets.get(id)
      if (socketChildren) {
        for (const child of socketChildren) {
          removed.push(child.id)
          this.allById.delete(child.id)
        }
        this.sockets.delete(id)
      }
    }
    if (removed.length > 0) {
      this.revision++
      this.hudRevision++
    }
    return removed
  }

  /**
   * Clears all equipped mercenary items (`merc` and `mercBySlot`) and their
   * associated `allById` and `sockets` entries when replacing a mercenary
   * (`C2S 0x36 MercHire` / `S2C 0x81 AssignMerc`, Issue #994) or on `S2C 0x92 RemoveUnitItems`.
   * Returns all removed item IDs (including socketed children).
   */
  clearMerc(): number[] {
    const idsToDelete = new Set<number>()
    for (const id of this.merc.keys()) {
      idsToDelete.add(id)
    }
    for (const item of this.mercBySlot.values()) {
      idsToDelete.add(item.id)
    }
    if (idsToDelete.size === 0 && this.merc.size === 0 && this.mercBySlot.size === 0) {
      return []
    }
    this.revision++
    this.hudRevision++
    this.merc.clear()
    this.mercBySlot.clear()
    const removed: number[] = []
    for (const id of idsToDelete) {
      const surviving = this.findSurvivingItemById(id)
      if (surviving) {
        this.allById.set(id, surviving)
        if (
          this.remotePlayerShadowedIds.has(id) &&
          !this.isHeldInNonGroundContainer(id) &&
          !this.ground.has(id)
        ) {
          this.remotePlayerShadowedIds.delete(id)
          for (const childId of this.deleteSocketChildren(id)) {
            removed.push(childId)
          }
        }
      } else {
        removed.push(id)
        this.allById.delete(id)
        for (const childId of this.deleteSocketChildren(id)) {
          removed.push(childId)
        }
      }
    }
    return removed
  }

  /**
   * Clears both trade grids (`tradeSelf` and `tradePartner`) on `0x77` cancel/done.
   */
  clearTrade(): void {
    this.revision++
    for (const id of [...this.tradeSelf.keys()]) {
      this.tradeSelf.delete(id)
      this.deleteIfUnheld(id)
    }
    for (const id of [...this.tradePartner.keys()]) {
      this.tradePartner.delete(id)
      this.deleteIfUnheld(id)
    }
    this.tradeSelf.clear()
    this.tradePartner.clear()
  }

  clear(): void {
    this.revision++
    this.inventory.clear()
    this.equipment.clear()
    this.equipmentBySlot.clear()
    this.remoteEquipmentByPlayerId.clear()
    this.remoteEquipmentByItemId.clear()
    this.remoteEquipmentByMercId.clear()
    this.remoteEquipmentByMercItemId.clear()
    this.remoteMercSockets.clear()
    this.remotePlayerSockets.clear()
    this.remoteMercShadowedIds.clear()
    this.remotePlayerShadowedIds.clear()
    this._selfMercId = 0
    this.belt.clear()
    this.beltBySlot.clear()
    this.stash.clear()
    this.cube.clear()
    this.cursor = null
    this.tradeSelf.clear()
    this.tradePartner.clear()
    this.merc.clear()
    this.mercBySlot.clear()
    this.shop.clear()
    this.ground.clear()
    this.sockets.clear()
    this.allById.clear()
    this.activeWeaponSlot4 = 0
    this.activeWeaponSlot5 = 0
    this.beltQuickSlotFlags.fill(0)
  }
}
