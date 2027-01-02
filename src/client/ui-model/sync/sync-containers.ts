/**
 * Revision-gated synchronization of equipment, inventory, stash, cube, belt, cursor, and trade containers.
 */

import type { ItemData } from '../../../netproto/index.ts'
import { BELT_COLS, BELT_ROWS, itemToBeltPotion } from '../../../common/items/belt-model.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { EquipSlotId, GridPlacement, UiInventoryItem } from '../../ui/inventory.ts'
import { BODY_LOC_TO_EQUIP_SLOT } from '../../world/hud-skill-bonuses.ts'
import type { HudModelContext } from '../hud-model-context.ts'
import type { ContainerSyncSnapshot, HudWorldSelf } from './sync-shared.ts'

export function evaluateAndSyncPrimaryContainers(
  model: HudModelContext,
  hud: HudManager,
  self: HudWorldSelf,
): ContainerSyncSnapshot {
  // 3. Containers (equipment, inventory, stash, cube, belt, cursor, merc equipment, trade items):
  // #940: Only rebuild container arrays/maps when container revision, in-place item digest,
  // player level, weapon swap set, artisan slot state, or store state actually changed.
  const containersRev =
    (model.world.containers as { hudRevision?: number; revision?: number }).hudRevision ??
    (model.world.containers as { revision?: number }).revision ??
    -1
  // Skip the 11-container FNV-1a digest when ClientItemContainers.hudRevision is unchanged.
  const canTrustContainersRev =
    model.lastSyncedHudRef === hud &&
    containersRev >= 0 &&
    containersRev === model.lastSyncedContainersRev
  const containersDigest = canTrustContainersRev
    ? model.lastSyncedContainersDigest
    : model.computeHudContainersDigest()
  const isArtisanPanelOpen =
    hud.leftPanel === 'imbue' ||
    hud.leftPanel === 'add_sockets' ||
    hud.leftPanel === 'personalize' ||
    hud.leftPanel === 'orifice' ||
    hud.worldPanels.activePanel === 'imbue' ||
    hud.worldPanels.activePanel === 'add_sockets' ||
    hud.worldPanels.activePanel === 'personalize' ||
    hud.worldPanels.activePanel === 'orifice'
  const activeSlotItem = hud.worldPanels.questRewardItem as UiInventoryItem | null
  const questRewardId = activeSlotItem ? activeSlotItem.id : null
  const npcInteractionForContainers = model.world.npcInteraction
  const npcWinForContainers = (
    npcInteractionForContainers.window !== 'none'
      ? npcInteractionForContainers.window
      : (npcInteractionForContainers.activeWindow ?? 'none')
  ) as string
  const storeOpen =
    npcInteractionForContainers.npcId !== null &&
    (npcWinForContainers === 'trade' || npcWinForContainers === 'gamble')
  const containersDirty =
    model.lastSyncedHudRef !== hud ||
    containersRev < 0 ||
    containersRev !== model.lastSyncedContainersRev ||
    containersDigest !== model.lastSyncedContainersDigest ||
    self.level !== model.lastSyncedPlayerLevel ||
    self.weaponSet !== model.lastSyncedWeaponSet ||
    isArtisanPanelOpen !== model.lastSyncedArtisanOpen ||
    questRewardId !== model.lastSyncedQuestRewardId ||
    storeOpen !== model.lastSyncedStoreOpen ||
    hud.inventory.gridItems !== model.lastSyncedGridItemsRef ||
    hud.worldPanels.stashItems !== model.lastSyncedStashItemsRef ||
    hud.worldPanels.cubeItems !== model.lastSyncedCubeItemsRef ||
    hud.inventory.cursorItem !== model.lastSyncedCursorItemRef ||
    model.cachedMercEquipped === null ||
    model.cachedMercEquipment === null

  if (containersDirty) {
    hud.inventory.weaponSwapSet = self.weaponSet === 1 ? 1 : 0
    for (const key of Object.keys(hud.inventory.equipped) as EquipSlotId[]) {
      delete hud.inventory.equipped[key]
    }
    hud.inventory.swapWeapons.weapon1 = null
    hud.inventory.swapWeapons.weapon2 = null
    for (const item of model.world.containers.equipment.values()) {
      const bodyLoc = item.bodyLoc || item.equippedSlot
      if (bodyLoc === 11) {
        hud.inventory.swapWeapons.weapon1 = model.toUiItem(item)
        continue
      }
      if (bodyLoc === 12) {
        hud.inventory.swapWeapons.weapon2 = model.toUiItem(item)
        continue
      }
      const slot = BODY_LOC_TO_EQUIP_SLOT[bodyLoc]
      if (slot) {
        hud.inventory.equipped[slot] = model.toUiItem(item)
      }
    }

    const placements: GridPlacement[] = [...model.world.containers.inventory.values()].map((item: ItemData) => ({
      item: model.toUiItem(item),
      col: item.gridX ?? item.x ?? 0,
      row: item.gridY ?? item.y ?? 0,
    }))
    hud.inventory.gridItems = placements
    model.lastSyncedGridItemsRef = placements
    model.lastSyncedVendorKey = null
  }
  return {
    containersDirty,
    containersRev,
    containersDigest,
    isArtisanPanelOpen,
    activeSlotItem,
    questRewardId,
    storeOpen,
  }
}

export function syncStashAndCubeContainers(
  model: HudModelContext,
  hud: HudManager,
  containersDirty: boolean,
): void {
  if (containersDirty) {
    const nextStashItems: GridPlacement[] = [...model.world.containers.stash.values()].map((item: ItemData) => ({
      item: model.toUiItem(item),
      col: item.gridX ?? item.x ?? 0,
      row: item.gridY ?? item.y ?? 0,
    }))
    hud.worldPanels.stashItems = nextStashItems
    model.lastSyncedStashItemsRef = nextStashItems

    const nextCubeItems: GridPlacement[] = [...model.world.containers.cube.values()].map((item: ItemData) => ({
      item: model.toUiItem(item),
      col: item.gridX ?? item.x ?? 0,
      row: item.gridY ?? item.y ?? 0,
    }))
    hud.worldPanels.cubeItems = nextCubeItems
    model.lastSyncedCubeItemsRef = nextCubeItems
  }
}

export function syncBeltAndCursorContainers(
  model: HudModelContext,
  hud: HudManager,
  containers: ContainerSyncSnapshot,
): void {
  const { containersDirty, isArtisanPanelOpen, activeSlotItem } = containers
  if (containersDirty) {
    for (let r = 0; r < BELT_ROWS; r++) {
      for (let c = 0; c < BELT_COLS; c++) {
        hud.belt.grid[r]![c] = null
      }
    }
    for (const item of model.world.containers.belt.values()) {
      const slotIndex = item.gridX ?? item.x ?? 0
      if (slotIndex < 0 || slotIndex >= BELT_ROWS * BELT_COLS) continue
      const row = Math.floor(slotIndex / BELT_COLS)
      const col = slotIndex % BELT_COLS
      const pot = itemToBeltPotion({ id: String(item.id), code: item.code }) ?? {
        id: String(item.id),
        code: item.code,
        name: item.code.toUpperCase(),
        nameZh: item.code.toUpperCase(),
        kind: 'hp' as const,
        healHp: 0,
        healMana: 0,
        invFile: 'invpotr',
      }
      hud.belt.grid[row]![col] = pot
    }
    if (Array.isArray(model._pendingBeltUseByCol)) {
      const nowMs = typeof model.now === 'function' ? model.now() : performance.now()
      for (let c = 0; c < BELT_COLS; c++) {
        const entry = model._pendingBeltUseByCol[c]
        if (entry !== null && entry !== undefined) {
          const pendingId = typeof entry === 'number' ? entry : entry.itemId
          const expired = typeof entry === 'object' && nowMs >= entry.expiresAtMs
          const curBottom = model.world.containers.beltBySlot?.get(c)
          if (expired || !curBottom || curBottom.id !== pendingId) {
            model._pendingBeltUseByCol[c] = null
          }
        }
      }
    }

    const cursorItem = model.world.containers.cursor
    if (
      isArtisanPanelOpen &&
      cursorItem &&
      activeSlotItem &&
      String(activeSlotItem.id) === String(cursorItem.id)
    ) {
      hud.worldPanels.questRewardItem = model.toUiItem(cursorItem)
      hud.inventory.cursorItem = null
    } else {
      hud.inventory.cursorItem = cursorItem ? model.toUiItem(cursorItem) : null
    }
    model.lastSyncedCursorItemRef = hud.inventory.cursorItem
  }
}

export function syncTradeContainersAndCommit(
  model: HudModelContext,
  hud: HudManager,
  self: HudWorldSelf,
  containers: ContainerSyncSnapshot,
): void {
  const {
    containersDirty,
    containersRev,
    containersDigest,
    isArtisanPanelOpen,
    questRewardId,
    storeOpen,
  } = containers
  if (containersDirty) {
    model.cachedSelfTradeItems =
      model.world.containers.tradeSelf.size > 0
        ? model.world.containers.tradeGrid.map((item: ItemData) => model.toUiItem(item))
        : []
    model.cachedPartnerTradeItems =
      model.world.containers.tradePartner.size > 0
        ? model.world.containers.partnerTradeGrid.map((item: ItemData) => model.toUiItem(item))
        : []
    model.lastSyncedHudRef = hud
    model.lastSyncedContainersRev = containersRev
    model.lastSyncedContainersDigest = containersDigest
    model.lastSyncedPlayerLevel = self.level
    model.lastSyncedWeaponSet = self.weaponSet
    model.lastSyncedArtisanOpen = isArtisanPanelOpen
    model.lastSyncedQuestRewardId = questRewardId
    model.lastSyncedStoreOpen = storeOpen
  }
}
