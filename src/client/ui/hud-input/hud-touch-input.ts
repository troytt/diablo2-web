/**
 * Mobile compact HUD click routing, skill wheel picker actions, and tap-to-inspect context actions.
 */

import { itemToBeltPotion } from '../belt.ts'
import { SkillHotkeysHud, isAuraSkill } from '../hotkeys.ts'
import type { HudCommandSink, HudContext } from '../hud-context.ts'
import { serverItemIdOf } from '../hud-helpers.ts'
import { forwardGridClick } from './hud-grid-clicks.ts'
import { buildCompactHudLayoutOptions } from './hud-input-shared.ts'
import {
  fromLeftDockLocal,
  fromRightDockLocal,
  toLeftDockLocal,
  toRightDockLocal,
} from '../hud-viewport-layout.ts'
import {
  EQUIP_SLOTS_KEYS,
  EQUIP_SLOTS_LAYOUT,
  INV_GRID_ORIGIN,
  canPlayerUseUiItem,
  isUiItemUnidentified,
  type UiInventoryItem,
} from '../inventory.ts'
import { CUBE_GRID_ORIGIN, VENDOR_GRID_ORIGIN, getStashGridOrigin113c } from '../panels/panel-layout-constants.ts'
import {
  hitTestCompactD2rHud,
  triggerMobileHaptic,
  type CompactHudHitResult,
  type TouchContextActionKind,
  type TouchSelectedPanelItem,
} from '../touch-controls.ts'

export function applyWheelSkillPickerSelection(
  hud: HudContext,
  hotkeyIndex: number,
  side: 'left' | 'right',
  skillId: number,
  itemId?: number,
): void {
  const fKey = SkillHotkeysHud.keyFromSlotIndex(hotkeyIndex) ?? `F${hotkeyIndex + 1}`
  hud.hotkeys.bindHotkey(fKey, side, skillId, itemId)
  if (hotkeyIndex >= 8) {
    hud.hotkeys.bindHotkey(`F${hotkeyIndex + 1}`, side, skillId, itemId)
  }
  hud.commandSink?.assignSkillHotkey?.(hotkeyIndex, side, skillId, itemId)
  hud.hotkeys.onAssignHotkey?.(hotkeyIndex, side, skillId, itemId)
  if (side === 'left') {
    hud.hotkeys.leftSkillId = skillId
    hud.commandSink?.selectSkill?.('left', skillId, itemId)
    hud.hotkeys.onSelectSkill?.('left', skillId, itemId)
  } else {
    hud.hotkeys.rightSkillId = skillId
    hud.commandSink?.selectSkill?.('right', skillId, itemId)
    hud.hotkeys.onSelectSkill?.('right', skillId, itemId)
  }
  hud.touchControls.closeWheelSkillPicker()
  hud.syncPublishedState()
}

export function clearWheelSkillPickerSlot(
  hud: HudContext,
  hotkeyIndex: number,
  side: 'left' | 'right',
): void {
  const fKey = SkillHotkeysHud.keyFromSlotIndex(hotkeyIndex) ?? `F${hotkeyIndex + 1}`
  hud.hotkeys.bindings.delete(fKey)
  hud.hotkeys.bindings.delete(`F${hotkeyIndex + 1}`)
  if (hud.touchControls.wheelSlots[hotkeyIndex]) {
    delete (hud.touchControls.wheelSlots as ( unknown | undefined )[])[hotkeyIndex]
  }
  hud.commandSink?.assignSkillHotkey?.(hotkeyIndex, side, 0xffff, 0xffffffff)
  hud.touchControls.closeWheelSkillPicker()
  hud.syncPublishedState()
}

export function handleCompactD2rHudClick(
  hud: HudContext,
  logicalX: number,
  logicalY: number,
): CompactHudHitResult | null {
  const profile = hud.viewportProfile
  const hit = hitTestCompactD2rHud(
    logicalX,
    logicalY,
    profile.width,
    profile.height,
    hud.belt.isExpanded,
    hud.touchControls.activeSkillBank,
    buildCompactHudLayoutOptions(hud),
  )
  if (hit === null) return null
  if (hit.kind !== 'compactBarChrome') {
    triggerMobileHaptic('tap', hud.touchControls.hapticsEnabled)
  }

  switch (hit.kind) {
    case 'utilityBarToggle':
      hud.touchControls.settleUtilityBar(!hud.touchControls.utilityBarCollapsed)
      hud.syncPublishedState()
      return hit
    case 'moreUtilityToggle':
      hud.touchControls.utilityMenuExpanded = !hud.touchControls.utilityMenuExpanded
      hud.syncPublishedState()
      return hit
    case 'extendedUtilityAction':
      switch (hit.action) {
        case 'quest':
          hud.toggleLeftPanel('quest')
          break
        case 'merc':
          if (hud.merc && !hud.merc.isDead) hud.toggleLeftPanel('merc')
          break
        case 'party':
          hud.toggleLeftPanel('party')
          break
        case 'msg':
          hud.toggleLeftPanel('msg')
          break
        case 'chat':
          if (hud.onToggleChatInput) {
            if (hud.chatInputOpen || hud.requestOpenChatInput113c()) {
              hud.onToggleChatInput()
            }
          } else if (hud.chatInputOpen) {
            hud.chatInputOpen = false
          } else if (hud.requestOpenChatInput113c()) {
            hud.chatInputOpen = true
          }
          break
        case 'closePanels':
          hud.closeAllPanels()
          hud.touchControls.clearSelectedPanelItem()
          hud.touchControls.closeWheelSkillPicker()
          break
      }
      hud.touchControls.utilityMenuExpanded = false
      hud.syncPublishedState()
      return hit
    case 'wheelSkillPickerSelect':
      applyWheelSkillPickerSelection(hud, hit.hotkeyIndex, hit.side, hit.skillId, hit.itemId)
      return hit
    case 'wheelSkillPickerClear':
      clearWheelSkillPickerSlot(hud, hit.hotkeyIndex, hit.side)
      return hit
    case 'wheelSkillPickerClose':
      hud.touchControls.closeWheelSkillPicker()
      hud.syncPublishedState()
      return hit
    case 'utilityAction':
      switch (hit.action) {
        case 'char':
          hud.toggleLeftPanel('char')
          break
        case 'inv':
          hud.toggleRightPanel('inv')
          break
        case 'skill':
          hud.toggleRightPanel('skill')
          break
        case 'automap':
          hud.callbacks?.onToggleAutomap?.()
          break
        case 'altLabels':
          hud.showGroundLabels = !hud.showGroundLabels
          break
        case 'menu':
          hud.worldPanels.escapeMenuOpen = !hud.worldPanels.escapeMenuOpen
          break
      }
      hud.syncPublishedState()
      return hit
    case 'l2BankSwitch':
      hud.touchControls.toggleSkillBank()
      hud.syncPublishedState()
      return hit
    case 'popbeltCell':
      hud.drinkBeltSlot(hit.row * 4 + hit.col, false)
      return hit
    case 'beltSlot':
      hud.drinkBeltSlot(hit.col, false)
      return hit
    case 'beltAutoRefill':
      hud.toggleBeltPopup113c()
      hud.syncPublishedState()
      return hit
    case 'runToggle':
      hud.isRunning = !hud.isRunning
      hud.callbacks?.onRunWalkToggle?.(hud.isRunning)
      hud.syncPublishedState()
      return hit
    case 'weaponSwap':
      if (hud.commandSink) {
        hud.commandSink.swapWeapons()
      } else if (hud.onWeaponSwitch) {
        hud.onWeaponSwitch()
      } else {
        hud.inventory.toggleWeaponSwap()
      }
      hud.syncPublishedState()
      return hit
    case 'primarySkill': {
      hud.touchControls.closeWheelSkillPicker()
      const slot = hud.touchControls.resolveWheelSlot(hit.hotkeyIndex, hud.hotkeys, hud.lang)
      if (slot && slot.skillId >= 0) {
        if (slot.hand === 'left') {
          hud.hotkeys.leftSkillId = slot.skillId
          hud.commandSink?.selectSkill?.('left', slot.skillId)
        } else if (slot.skillId >= 0) {
          hud.hotkeys.rightSkillId = slot.skillId
          hud.commandSink?.selectSkill?.('right', slot.skillId)
        }
        if (!isAuraSkill(slot.skillId)) {
          hud.onTouchSkillCast?.(slot)
        }
      }
      hud.syncPublishedState()
      return hit
    }
    case 'wheelSkill': {
      const slot = hud.touchControls.resolveWheelSlot(hit.hotkeyIndex, hud.hotkeys, hud.lang)
      if (!slot || slot.skillId < 0) {
        hud.touchControls.openWheelSkillPicker(hit.hotkeyIndex)
        hud.syncPublishedState()
        return hit
      }
      hud.touchControls.closeWheelSkillPicker()
      if (slot.hand === 'left') {
        hud.hotkeys.leftSkillId = slot.skillId
        hud.commandSink?.selectSkill?.('left', slot.skillId)
      } else {
        hud.hotkeys.rightSkillId = slot.skillId
        hud.commandSink?.selectSkill?.('right', slot.skillId)
      }
      if (!isAuraSkill(slot.skillId)) {
        hud.onTouchSkillCast?.(slot)
      }
      hud.syncPublishedState()
      return hit
    }
    case 'contextLootInteract': {
      // D2R `[A]`: highest-priority loot at the feet first, otherwise the cone-locked NPC / object / warp.
      const nextLoot = hud.touchControls.popNextFootLoot()
      const locked = hud.touchControls.lockedInteractable
      const target = nextLoot
        ? { id: nextLoot.id, kind: 'item' as const }
        : locked
          ? { id: locked.id, kind: locked.kind }
          : null
      if (target !== null) {
        hud.onTouchLootInteract?.(target)
      }
      hud.syncPublishedState()
      return hit
    }
    default:
      hud.syncPublishedState()
      return hit
  }
}

function selectedItemBuffer(source: TouchSelectedPanelItem['source']): number {
  return source === 'stash' ? 4 : source === 'cube' ? 3 : 0
}

function findFreeInventoryCell(hud: HudContext, item: UiInventoryItem): { col: number; row: number } | null {
  const w = Math.max(1, item.invWidth ?? 1)
  const h = Math.max(1, item.invHeight ?? 1)
  for (let row = 0; row <= INV_GRID_ORIGIN.rows - h; row++) {
    for (let col = 0; col <= INV_GRID_ORIGIN.cols - w; col++) {
      if (hud.inventory.getGridOverlaps(col, row, w, h).length === 0) return { col, row }
    }
  }
  return null
}

/**
 * Server-authoritative dispatch of a touch context action (#1969): every action becomes the same
 * `HudCommandSink` packet sequence the PC right-click / Shift+click / drag path would send.
 */
function dispatchTouchContextActionToSink(
  hud: HudContext,
  sink: HudCommandSink,
  selected: TouchSelectedPanelItem,
  action: TouchContextActionKind,
): boolean {
  const { item, source } = selected
  const itemId = serverItemIdOf(item)
  const buffer = selectedItemBuffer(source)
  switch (action) {
    case 'equip': {
      const slots = item.allowedSlots ?? []
      const slot = slots.find((sl) => !hud.inventory.equipped[sl]) ?? slots[0]
      if (!slot) return false
      if (!canPlayerUseUiItem(item, hud.inventory.playerContext) || isUiItemUnidentified(item)) {
        hud.playCantUseSound?.()
        return false
      }
      sink.pickupItemToCursor(itemId)
      if (hud.inventory.equipped[slot]) {
        if (sink.onSwapEquipItem) sink.onSwapEquipItem(itemId, slot)
        else if (sink.swapEquipItem) sink.swapEquipItem(itemId, slot)
        else sink.equipItem(itemId, slot)
      } else {
        sink.equipItem(itemId, slot)
      }
      hud.playItemDropUiSound?.(item)
      return true
    }
    case 'unequip': {
      const slot = selected.equipSlot
      if (!slot || !hud.inventory.equipped[slot]) return false
      const cell = findFreeInventoryCell(hud, item)
      if (!cell) {
        hud.playCantCarrySound?.()
        return false
      }
      sink.unequipItem(slot)
      sink.placeCursorItem(itemId, cell.col, cell.row, 0)
      return true
    }
    case 'use':
      forwardGridClick(hud, buffer, selected.col ?? 0, selected.row ?? 0, item, true, false)
      return true
    case 'putBelt':
      if (!hud.belt.canAutoPlacePotion(item)) {
        hud.playCantCarrySound?.()
        return false
      }
      if (sink.onAutoBeltItem) sink.onAutoBeltItem(itemId)
      else if (sink.autoBeltItem) sink.autoBeltItem(itemId)
      else return false
      return true
    case 'toStash':
    case 'toCube':
    case 'toBag':
      // Same quick-transfer packets as PC Shift + Left-Click (`0x19` ItemToCursor + `0x18` ItemPlace).
      forwardGridClick(hud, buffer, selected.col ?? 0, selected.row ?? 0, item, false, true)
      return true
    case 'equipMerc':
      sink.pickupItemToCursor(itemId)
      sink.mercItem?.(0)
      return true
    case 'buy':
      sink.vendorBuy(itemId, false)
      return true
    case 'sell':
      sink.vendorSell(itemId)
      return true
    case 'drop':
      if (source === 'equip' && selected.equipSlot) sink.unequipItem(selected.equipSlot)
      else sink.pickupItemToCursor(itemId)
      sink.dropItem(itemId)
      return true
  }
}

export function executeTouchContextAction(
  hud: HudContext,
  action: TouchContextActionKind,
): boolean {
  const selected = hud.touchControls.selectedPanelItem
  if (!selected) return false
  const { item, source } = selected

  if (hud.commandSink) {
    const ok = dispatchTouchContextActionToSink(hud, hud.commandSink, selected, action)
    hud.touchControls.clearSelectedPanelItem()
    hud.syncPublishedState()
    return ok
  }

  // Offline / test fallback (no server sink attached): mutate the local HUD model directly.
  switch (action) {
    case 'equip': {
      const targetSlot = item.allowedSlots?.[0]
      if (!targetSlot) return false
      if (source === 'inv') {
        hud.inventory.gridItems = hud.inventory.gridItems.filter((g) => g.item.id !== item.id)
      }
      const prevEquipped = hud.inventory.equipped[targetSlot]
      hud.inventory.equipped[targetSlot] = item
      if (prevEquipped && selected.col !== undefined && selected.row !== undefined) {
        hud.inventory.gridItems.push({
          item: prevEquipped,
          col: selected.col,
          row: selected.row,
        })
      }
      hud.touchControls.clearSelectedPanelItem()
      hud.syncPublishedState()
      return true
    }
    case 'unequip': {
      const slot = selected.equipSlot
      if (!slot || !hud.inventory.equipped[slot]) return false
      const cell = findFreeInventoryCell(hud, item) ?? { col: selected.col ?? 0, row: selected.row ?? 0 }
      delete hud.inventory.equipped[slot]
      hud.inventory.gridItems.push({ item, col: cell.col, row: cell.row })
      hud.touchControls.clearSelectedPanelItem()
      hud.syncPublishedState()
      return true
    }
    case 'putBelt': {
      const beltPot = itemToBeltPotion(item)
      if (!beltPot) return false
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
          if (!hud.belt.getSlot(col, row)) {
            hud.belt.setSlot(col, row, beltPot)
            if (source === 'inv') {
              hud.inventory.gridItems = hud.inventory.gridItems.filter(
                (g) => g.item.id !== item.id,
              )
            }
            hud.touchControls.clearSelectedPanelItem()
            hud.syncPublishedState()
            return true
          }
        }
      }
      return false
    }
    case 'drop': {
      if (source === 'inv') {
        hud.inventory.gridItems = hud.inventory.gridItems.filter((g) => g.item.id !== item.id)
      }
      hud.touchControls.clearSelectedPanelItem()
      hud.syncPublishedState()
      return true
    }
    default:
      hud.touchControls.clearSelectedPanelItem()
      hud.syncPublishedState()
      return true
  }
}

interface GridLike {
  readonly x: number
  readonly y: number
  readonly cols: number
  readonly rows: number
  readonly cellPx: number
}

function hitGridPlacement(
  grid: GridLike,
  placements: readonly { readonly item: UiInventoryItem; readonly col: number; readonly row: number }[],
  x: number,
  y: number,
): { item: UiInventoryItem; col: number; row: number } | null {
  if (x < grid.x || x >= grid.x + grid.cols * grid.cellPx || y < grid.y || y >= grid.y + grid.rows * grid.cellPx) {
    return null
  }
  const col = Math.floor((x - grid.x) / grid.cellPx)
  const row = Math.floor((y - grid.y) / grid.cellPx)
  const hit = placements.find(
    (p) =>
      col >= p.col &&
      col < p.col + Math.max(1, p.item.invWidth ?? 1) &&
      row >= p.row &&
      row < p.row + Math.max(1, p.item.invHeight ?? 1),
  )
  return hit ? { item: hit.item, col: hit.col, row: hit.row } : null
}

/** Resolve the panel item under a logical point for touch inspection (#1969), or `null`. */
function resolveTouchPanelItemAt(
  hud: HudContext,
  logicalX: number,
  logicalY: number,
): TouchSelectedPanelItem | null {
  const docking = hud.getDockingLayout()
  if (hud.rightPanel === 'inv') {
    const rp = toRightDockLocal(logicalX, logicalY, docking)
    const bag = hitGridPlacement(INV_GRID_ORIGIN, hud.inventory.gridItems, rp.x, rp.y)
    if (bag) {
      const anchor = fromRightDockLocal(
        INV_GRID_ORIGIN.x + bag.col * INV_GRID_ORIGIN.cellPx,
        INV_GRID_ORIGIN.y + bag.row * INV_GRID_ORIGIN.cellPx,
        docking,
      )
      return { source: 'inv', item: bag.item, col: bag.col, row: bag.row, anchorX: anchor.x, anchorY: anchor.y }
    }
    for (const slot of EQUIP_SLOTS_KEYS) {
      const r = EQUIP_SLOTS_LAYOUT[slot]
      if (rp.x < r.x || rp.x >= r.x + r.w || rp.y < r.y || rp.y >= r.y + r.h) continue
      const eq = hud.inventory.equipped[slot]
      if (!eq) return null
      const anchor = fromRightDockLocal(r.x, r.y, docking)
      return { source: 'equip', item: eq, equipSlot: slot, anchorX: anchor.x, anchorY: anchor.y }
    }
  }
  const lp = toLeftDockLocal(logicalX, logicalY, docking)
  const leftGrid =
    hud.leftPanel === 'stash'
      ? { source: 'stash' as const, grid: getStashGridOrigin113c(hud.worldPanels.gameExpansion), items: hud.worldPanels.stashItems }
      : hud.leftPanel === 'cube'
        ? { source: 'cube' as const, grid: CUBE_GRID_ORIGIN, items: hud.worldPanels.cubeItems }
        : hud.leftPanel === 'vendor'
          ? {
              source: 'vendor' as const,
              grid: VENDOR_GRID_ORIGIN,
              items: hud.worldPanels.getActiveVendorPlacements(),
            }
          : null
  if (leftGrid) {
    const hit = hitGridPlacement(leftGrid.grid, leftGrid.items, lp.x, lp.y)
    if (hit) {
      const anchor = fromLeftDockLocal(
        leftGrid.grid.x + hit.col * leftGrid.grid.cellPx,
        leftGrid.grid.y + hit.row * leftGrid.grid.cellPx,
        docking,
      )
      return {
        source: leftGrid.source,
        item: hit.item,
        col: hit.col,
        row: hit.row,
        anchorX: anchor.x,
        anchorY: anchor.y,
      }
    }
  }
  return null
}

/**
 * Touch tap-to-inspect (#1969): the 1st tap on an item selects it (full stats + comparison +
 * context action bar) without lifting it; a 2nd tap on the same item clears the selection and
 * falls through to the normal pick-up-to-cursor so manual grid rearranging still works.
 * Returns `true` when the tap was consumed.
 */
export function handleTouchTapToInspect(
  hud: HudContext,
  e: MouseEvent,
  logicalX: number,
  logicalY: number,
): boolean {
  if (
    !hud.touchControls.enabled ||
    e.button !== 0 ||
    e.shiftKey ||
    hud.inventory.cursorItem !== null ||
    hud.inventory.isIdentifyMode() ||
    hud.pendingIdentifyScrollId !== null ||
    hud.worldPanels.vendorTradeState !== 'idle'
  ) {
    return false
  }
  const hit = resolveTouchPanelItemAt(hud, logicalX, logicalY)
  const current = hud.touchControls.selectedPanelItem
  if (!hit) {
    if (current) hud.touchControls.clearSelectedPanelItem()
    return false
  }
  if (current && current.item.id === hit.item.id && current.source === hit.source) {
    hud.touchControls.clearSelectedPanelItem()
    hud.inventory.hoveredItem = null
    return false
  }
  hud.touchControls.selectPanelItem(hit)
  hud.inventory.hoveredItem = null
  triggerMobileHaptic('tap', hud.touchControls.hapticsEnabled)
  return true
}
