/**
 * Pure type-only leaf contracts for `ClientInventoryManager` and its sub-modules.
 */

import type { ItemData, ItemContainer } from '../../../netproto/index.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { ArmSlotMap } from './container-maps.ts'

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

/** Pre-computed ownership and flag predicates for one `applyItemEvent` call. */
export interface ItemEventContext {
  readonly isPlayerOwnerType: boolean
  readonly isRemotePlayerOwner: boolean
  readonly isUnassignedSelfPlayerOwner: boolean
  readonly isRemoteOrUnassignedPlayer: boolean
  readonly isLocalPlayerOwner: boolean
  readonly isMercOwnerType: boolean
  readonly isItemOwnerType: boolean
  readonly effectiveSelfMercId: number
  readonly isRemoteMercOwner: boolean
  readonly isLocalMercOwner: boolean
  readonly isOtherNonPlayerOwner: boolean
  readonly numericFlags: number
  readonly isDeleted: boolean
}

/**
 * Typed internal view of `ClientInventoryManager` passed directly as `this`
 * (zero wrapper allocation) into item-event sub-modules.
 */
export interface InventoryManagerContext {
  revision: number
  hudRevision: number
  readonly inventory: Map<number, ItemData>
  readonly equipment: Map<number, ItemData>
  readonly equipmentBySlot: ArmSlotMap
  readonly remoteEquipmentByPlayerId: Map<number, Map<number, ItemData>>
  readonly remoteEquipmentByItemId: Map<number, { playerId: number; slot: number }>
  readonly remoteEquipmentByMercId: Map<number, Map<number, ItemData>>
  readonly remoteEquipmentByMercItemId: Map<number, { mercId: number; slot: number }>
  readonly remoteMercSockets: Map<number, ItemData[]>
  readonly remotePlayerSockets: Map<number, ItemData[]>
  readonly remoteMercShadowedIds: Set<number>
  readonly remotePlayerShadowedIds: Set<number>
  _selfMercId: number
  readonly beltQuickSlotFlags: Uint8Array
  readonly belt: Map<number, ItemData>
  readonly beltBySlot: Map<number, ItemData>
  readonly stash: Map<number, ItemData>
  readonly cube: Map<number, ItemData>
  cursor: ItemData | null
  readonly tradeSelf: Map<number, ItemData>
  readonly tradePartner: Map<number, ItemData>
  readonly mercBySlot: Map<number, ItemData>
  readonly merc: Map<number, ItemData>
  readonly shop: Map<number, ItemData>
  readonly ground: Map<number, ItemData>
  readonly sockets: Map<number, ItemData[]>
  activeWeaponSlot4: number
  activeWeaponSlot5: number
  readonly allById: Map<number, ItemData>
  deleteSocketChildren(parentId: number): number[]
  isHeldByOtherRemotePlayer(itemId: number, excludePlayerId: number | undefined): boolean
  hasMercItemId(itemId: number): boolean
  isDirectlyInPlayerNonMercContainer(itemId: number): boolean
  isHeldInPlayerNonMercContainer(itemId: number): boolean
  isHeldInLocalPlayerContainer(itemId: number): boolean
  isHeldInNonGroundContainer(itemId: number): boolean
  isHeldOutsideLocalEquipAndCursor(itemId: number): boolean
  deleteIfUnheld(itemId: number): void
  removeLocalEquipmentItem(itemId: number, reqSlot?: number): ItemData | undefined
  releaseRemotePlayerItemIndex(itemId: number, ownerId: number | undefined, deleteSocketKids: boolean): void
  releaseRemoteMercItemIndex(itemId: number, mercId: number | undefined, deleteSocketKids: boolean): void
  removeRemotePlayerItem(itemId: number, ownerId?: number, reqSlot?: number, deleteSocketKids?: boolean): ItemData | undefined
  removeRemoteMercItem(itemId: number, ownerId?: number, reqSlot?: number, deleteSocketKids?: boolean): ItemData | undefined
  removeLocalMercItem(itemId: number, reqSlot?: number, deleteSocketKids?: boolean): ItemData | undefined
  removeBeltItem(itemId: number): ItemData | undefined
  removeContainerGridOrCursorItem(itemId: number): ItemData | undefined
  removeShopItemById(itemId: number): ItemData | undefined
  syncEmbeddedSocketChildren(host: ItemData): void
  removeItemById(itemId: number): ItemData | undefined
}
