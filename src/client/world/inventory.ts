/**
 * Client Item Containers (`src/client/world/inventory.ts`).
 *
 * Tracks items across all 1.13c containers (`inventory`, `equipment`, `belt`,
 * `stash`, `cube`, `cursor`, `tradeSelf`, `tradePartner`, `merc`, `shop`, `ground`,
 * and `sockets`) driven by `ServerEvent` (`ItemEvent` / `UnitRemove`).
 */

import type { ItemContainer, ItemData } from '../../netproto/index.ts'
import { resolveOnlineItemReqLevel } from '../../common/items/item-bridge.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import {
  ArmSlotMap,
  CHARM_ITEM_CODES_113C,
  MercContainerMap,
  RevisionTrackedMap,
  getBodySlot,
  readArmInventory113c,
  resolveWeaponClassEnum10332,
} from './inventory/container-maps.ts'
import type { ApplyItemEventOptions, ClientItemContainers } from './inventory/inventory-types.ts'
import { applyItemEventImpl } from './inventory/item-event-applier.ts'

export type { ItemContainer, ItemData } from '../../netproto/index.ts'
export type { ApplyItemEventOptions, ClientItemContainers }
export { ArmSlotMap, readArmInventory113c, resolveWeaponClassEnum10332 }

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
  /** @internal */ readonly remoteEquipmentByItemId = new Map<number, { playerId: number; slot: number }>()
  /** Equipment of non-local hirelings/monsters keyed by `mercId -> (bodyLoc -> ItemData)`, isolated from local `merc` & `allById`. */
  readonly remoteEquipmentByMercId = new Map<number, Map<number, ItemData>>()
  /** @internal */ readonly remoteEquipmentByMercItemId = new Map<number, { mercId: number; slot: number }>()
  /** Socketed children of isolated remote-mercenary equipment keyed by parent `itemId`. */
  readonly remoteMercSockets = new Map<number, ItemData[]>()
  /** Socketed children of remote-player equipment that collided with a local parent/child ID. */
  /** @internal */ readonly remotePlayerSockets = new Map<number, ItemData[]>()
  /** Item IDs most recently equipped on a remote merc while also held locally (routes subsequent `0x9D 0x13` to `remoteMercSockets`). */
  /** @internal */ readonly remoteMercShadowedIds = new Set<number>()
  /** Item IDs most recently equipped on a remote player while also held locally (routes subsequent `0x9D 0x13` to `remotePlayerSockets`). */
  /** @internal */ readonly remotePlayerShadowedIds = new Set<number>()
  /** @internal */ _selfMercId = 0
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

  /** @internal */ deleteSocketChildren(parentId: number): number[] {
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

  /** @internal */ isHeldByOtherRemotePlayer(itemId: number, excludePlayerId: number | undefined): boolean {
    for (const [otherPid, slots] of this.remoteEquipmentByPlayerId.entries()) {
      if (otherPid === excludePlayerId) continue
      for (const eq of slots.values()) {
        if (eq.id === itemId) return true
      }
    }
    return false
  }

  /** @internal */ hasMercItemId(itemId: number): boolean {
    return Map.prototype.has.call(this.merc, itemId)
  }

  /** @internal */ isDirectlyInPlayerNonMercContainer(itemId: number): boolean {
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

  /** @internal */ isHeldInNonGroundContainer(itemId: number): boolean {
    return (
      this.isHeldInLocalPlayerContainer(itemId) ||
      this.tradePartner.has(itemId) ||
      this.shop.has(itemId)
    )
  }

  /** @internal */ isHeldOutsideLocalEquipAndCursor(itemId: number): boolean {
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

  /** @internal */ deleteIfUnheld(itemId: number): void {
    this.refreshOrDeleteAllById(itemId, true)
  }

  /** @internal */ removeLocalEquipmentItem(itemId: number, reqSlot = 0): ItemData | undefined {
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

  /** @internal */ releaseRemotePlayerItemIndex(itemId: number, ownerId: number | undefined, deleteSocketKids: boolean): void {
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

  /** @internal */ releaseRemoteMercItemIndex(itemId: number, mercId: number | undefined, deleteSocketKids: boolean): void {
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

  /** @internal */ removeRemotePlayerItem(itemId: number, ownerId?: number, reqSlot = 0, deleteSocketKids = true): ItemData | undefined {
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

  /** @internal */ removeRemoteMercItem(itemId: number, ownerId?: number, reqSlot = 0, deleteSocketKids = true): ItemData | undefined {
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

  /** @internal */ removeLocalMercItem(itemId: number, reqSlot = 0, deleteSocketKids = true): ItemData | undefined {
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

  /** @internal */ removeBeltItem(itemId: number): ItemData | undefined {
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

  /** @internal */ removeContainerGridOrCursorItem(itemId: number): ItemData | undefined {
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

  /** @internal */ syncEmbeddedSocketChildren(host: ItemData): void {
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
    applyItemEventImpl(this, action, item, container, selfId, options)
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
