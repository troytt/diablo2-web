/**
 * Diablo II v1.13c HUD Input Router (`src/client/ui/hud-input-router.ts`).
 *
 * Extracted from `hud-manager.ts`:
 * - HUD mouse hit interception (`isPointInterceptedByHud`)
 * - Keyboard shortcuts & modal key routing (`handleHudKeyDown`)
 * - Window / Canvas DOM event binding & teardown (`bindHudWindowEvents`, `disposeHudWindowEvents`)
 * - HUD mouse move, press, and release routing (`handleHudMouseMove`, `handleHudMouseDown`, `handleHudMouseUp`)
 * - Vendor, inventory, paperdoll, and container grid click forwarding
 *   (`handleVendorInventoryClick`, `forwardInventoryPanelClick`, `forwardGridClick`)
 * - Skill allocation & 1.13c item/class UI sound helpers
 */

import { isPassiveSkill, isAuraSkill, isLeftUsableSkill, SkillHotkeysHud } from './hotkeys.ts'
import { isAutoBeltablePotion, itemToBeltPotion } from './belt.ts'
import {
  getStashGridOrigin113c,
  CUBE_GRID_ORIGIN,
  VENDOR_GRID_ORIGIN,
  isUseItemPanel,
} from './panels/panel-layout-constants.ts'
import { decideUiOpen113c, UI_113C } from './ui-policy-113c.ts'
import { SAY_MESSAGE_PHRASE_113C, type ControlActionId } from '../settings/key-bindings.ts'
import type { MiniPanelAction } from './control-bar.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { calculateManaCost } from '../../common/skills/skill-calc-engine.ts'
import { getSkillName } from '../../common/skills/skills-meta.ts'
import { getEmbeddedDropTables } from '../../common/items/embedded-drop-tables.ts'
import { itemTypeIsA } from '../../common/items/item-types.ts'
import {
  checkItemCanEquipToHireling113c,
  hirelingPassesItemClassRestriction113c,
} from '../../common/items/hireling-equip-preview-113c.ts'
import { getEffectiveItemReqClass } from '../../common/items/item-bridge.ts'
import {
  type EquipSlotId,
  type UiInventoryItem,
  computeCursorItemGridPlacement,
  INV_GRID_ORIGIN,
  EQUIP_SLOTS_LAYOUT,
  EQUIP_SLOTS_ENTRIES,
  EQUIP_SLOTS_KEYS,
  WEAPON_SWAP_TABS_BOUNDS,
  isUsableRightClickItem,
  isSocketableUiItem,
  isScrollForTome,
  isUiItemUnidentified,
  canPlayerUseUiItem,
  isTwoHandedForClass,
  areHandSlotItemsCompatible,
  isItemAllowedInSlot,
} from './inventory.ts'
import type { BaseStatKey } from './character-sheet.ts'
import { SkillTreePanel } from './skill-tree-panel.ts'
import { isModalDomOverlayOpen } from './dom-overlay.ts'
import { isExtendedViewport } from '../view/viewport-profile.ts'
import { getSoundIdByName113c } from '../../common/audio/sounds-113c.ts'
import {
  resolveItemDropSoundId113c,
  resolveItemUseSoundId113c,
  type ItemDropSoundSource113c,
} from '../audio/item-drop-sound-113c.ts'
import {
  toControlBarLocal,
  toLeftDockLocal,
  fromLeftDockLocal,
  toRightDockLocal,
  fromRightDockLocal,
} from './hud-viewport-layout.ts'
import {
  handleEscapeSubmenuKeyDown,
  handleEscapeSubmenuMouseMove,
  handleEscapeSubmenuMouseUp,
  hitTestEscapeMenu,
} from './world-panels.ts'
import { matchesKeyBinding } from '../settings/client-settings.ts'
import {
  buildTouchContextActions,
  computeTouchActionBarLayout,
  hitTestCompactD2rHud,
  hitTestTouchActionBar,
  MOUSE_JOYSTICK_POINTER_ID,
  readSafeAreaInsetsLogical,
  resolveEquippedComparisonCounterpart,
  triggerMobileHaptic,
  type CompactHudHitResult,
  type CompactHudLayoutOptions,
  type TouchActionBarLayout,
  type TouchContextActionKind,
  type TouchHudContext,
  type TouchSelectedPanelItem,
} from './touch-controls.ts'
import { serverItemIdOf, type HudCommandSink, type HudManager } from './hud-manager.ts'

/** 1.13c class cantuseyet sound IDs (D2Client.dll 0x6fb46110 -> 0x6fad3200 code 20). */
export const CLASS_CODE_TO_CANTUSE_SOUND_ID: Readonly<Record<string, number>> = Object.freeze({
  ama: 2936,
  sor: 3248,
  nec: 3092,
  pal: 3170,
  bar: 3014,
  dru: 3404,
  ass: 3326,
})

/** 1.13c class cantcarry_1 sound IDs (D2Client.dll 0x6fb47141 -> 0x6fad3200 code 19). */
export const CLASS_CODE_TO_CANTCARRY_SOUND_ID: Readonly<Record<string, number>> = Object.freeze({
  ama: 2934,
  sor: 3246,
  nec: 3090,
  pal: 3168,
  bar: 3012,
  dru: 3402,
  ass: 3324,
})

export function playHudCantUseSound(hud: HudManager): void {
  const classCode = hud.inventory.playerContext.classCode ?? hud.currentClass ?? 'sor'
  const soundId = CLASS_CODE_TO_CANTUSE_SOUND_ID[classCode] ?? 3248
  hud.onPlayUiSound?.(soundId)
}

export function playHudCantCarrySound(hud: HudManager): void {
  const classCode = hud.inventory.playerContext.classCode ?? hud.currentClass ?? 'sor'
  const soundId = CLASS_CODE_TO_CANTCARRY_SOUND_ID[classCode] ?? 3246
  hud.onPlayUiSound?.(soundId)
}

/** D2Client.dll 0x6fb31e40: play item dropsound when placing/equipping an item in a container/slot. */
export function playHudItemDropUiSound(hud: HudManager, item: UiInventoryItem | null | undefined): void {
  if (!item || !hud.onPlayUiSound) return
  const id = resolveItemDropSoundId113c(item as unknown as ItemDropSoundSource113c)
  if (id > 0) hud.onPlayUiSound(id)
}

/** D2Client.dll 0x6fb31d70: play item usesound when using an item (potion drink / scroll / tome). */
export function playHudItemUseUiSound(
  hud: HudManager,
  itemOrCode: UiInventoryItem | string | null | undefined,
): void {
  if (!itemOrCode || !hud.onPlayUiSound) return
  const id = resolveItemUseSoundId113c(itemOrCode as unknown as ItemDropSoundSource113c | string)
  if (id > 0) hud.onPlayUiSound(id)
}

export function handleHudMouseMove(hud: HudManager, logicalX: number, logicalY: number): void {
  ;(hud as any).syncResolutionMode()
  hud.mouseX = logicalX
  hud.mouseY = logicalY
  hud.cursor.handleMouseMove(logicalX, logicalY)
  // Only the desktop mouse-emulated joystick follows the mouse; touch fingers are routed per-id by CommandMapper (#1966).
  if (
    hud.touchControls.enabled &&
    hud.touchControls.joystick.active &&
    hud.touchControls.joystick.pointerId === MOUSE_JOYSTICK_POINTER_ID
  ) {
    hud.touchControls.handlePointerMove(MOUSE_JOYSTICK_POINTER_ID, logicalX, logicalY)
    hud.syncPublishedState()
  }
  if (hud.worldPanels.escapeMenuOpen) {
    if (hud.worldPanels.escapeMenuScreen !== 'main') {
      const prevSel = hud.worldPanels.optionsSubmenuSelectedIndex
      const changed = handleEscapeSubmenuMouseMove(
        hud.worldPanels,
        logicalX,
        logicalY,
        hud.viewportProfile.width,
        hud.viewportProfile.height,
      )
      if (changed || hud.worldPanels.optionsSubmenuSelectedIndex !== prevSel) {
        hud.syncPublishedState()
      }
      return
    }
    // 1.13c D2Client.dll gmenu.cpp 0x6fb1528a..0x6fb152d4 -> 0x6fb14080:
    // Moving the cursor over an Escape menu row updates g_nEscMenuSelectedRow (0x6fbcc058)
    // so the flanking spinning pentagrams (CURSOR\Pentspin.dc6) track the hovered row.
    const hoveredRow = hitTestEscapeMenu(
      logicalX,
      logicalY,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
    if (hoveredRow !== null && hud.worldPanels.escapeMenuSelectedIndex !== hoveredRow) {
      hud.worldPanels.escapeMenuSelectedIndex = hoveredRow
      hud.syncPublishedState()
    }
    return
  }
  const docking = hud.getDockingLayout()
  const barPt = toControlBarLocal(logicalX, logicalY, docking)
  hud.globes.handleMouseMove(barPt.x, barPt.y)
  hud.belt.handleMouseMove(barPt.x, barPt.y)
  hud.hotkeys.handleMouseMove(barPt.x, barPt.y)
  hud.syncControlBarPanels()
  hud.controlBar.handleMouseMove(barPt.x, barPt.y, {
    unspentStatPoints: hud.charSheet.attrs.statPoints,
    unspentSkillPoints: hud.skillTree.unspentSkillPoints,
  })
  if (hud.worldPanels.npcMenu) {
    hud.worldPanels.handleNpcMenuMove(
      logicalX,
      logicalY,
      hud.font,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
  }
  const rightPt = toRightDockLocal(logicalX, logicalY, docking)
  hud.inventory.handleMouseMove(rightPt.x, rightPt.y)
  if (hud.inventory.hoveredItem) {
    const tipPt = fromRightDockLocal(
      hud.inventory.hoveredItem.x,
      hud.inventory.hoveredItem.y,
      docking,
    )
    hud.inventory.hoveredItem.x = tipPt.x
    hud.inventory.hoveredItem.y = tipPt.y
  }
  hud.skillTree.handleMouseMove(rightPt.x, rightPt.y)
  if (hud.leftPanel === 'char') {
    const leftPt = toLeftDockLocal(logicalX, logicalY, docking)
    hud.charSheet.handleMouseMove(leftPt.x, leftPt.y)
  } else {
    hud.charSheet.hoveredStat = null
    hud.charSheet.hoveredDamageHand = null
  }
  if (hud.worldPanels.npcTransactionErrorModal) {
    hud.worldPanels.handleNpcTransactionErrorMove(
      logicalX,
      logicalY,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
  }
  if (hud.worldPanels.npcConfirmDialog) {
    hud.worldPanels.handleNpcConfirmMove(
      logicalX,
      logicalY,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
  }
  if (hud.leftPanel === 'hire') {
    hud.worldPanels.handleHireMercMove(
      logicalX,
      logicalY,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
  } else if (hud.leftPanel === 'msg' || isUseItemPanel(hud.leftPanel)) {
    hud.worldPanels.handleMouseMove(logicalX, logicalY)
    if (isUseItemPanel(hud.leftPanel) && hud.worldPanels.hoveredQuestRewardItem) {
      // D2Client.dll 0x6FB4F460: UseItem coordinates are already absolute screen coordinates.
      hud.inventory.hoveredItem = { ...hud.worldPanels.hoveredQuestRewardItem }
    }
  } else if (hud.leftPanel !== 'none' && hud.leftPanel !== 'char') {
    const leftPt = toLeftDockLocal(logicalX, logicalY, docking)
    hud.worldPanels.handleMouseMove(leftPt.x, leftPt.y)
    if (hud.leftPanel === 'stash' && hud.worldPanels.hoveredStashItem) {
      const tipPt = fromLeftDockLocal(
        hud.worldPanels.hoveredStashItem.x,
        hud.worldPanels.hoveredStashItem.y,
        docking,
      )
      hud.inventory.hoveredItem = {
        ...hud.worldPanels.hoveredStashItem,
        x: tipPt.x,
        y: tipPt.y,
      }
    } else if (hud.leftPanel === 'cube' && hud.worldPanels.hoveredCubeItem) {
      const tipPt = fromLeftDockLocal(
        hud.worldPanels.hoveredCubeItem.x,
        hud.worldPanels.hoveredCubeItem.y,
        docking,
      )
      hud.inventory.hoveredItem = {
        ...hud.worldPanels.hoveredCubeItem,
        x: tipPt.x,
        y: tipPt.y,
      }
    } else if (hud.leftPanel === 'vendor' && hud.worldPanels.hoveredVendorItem) {
      const tipPt = fromLeftDockLocal(
        hud.worldPanels.hoveredVendorItem.x,
        hud.worldPanels.hoveredVendorItem.y,
        docking,
      )
      hud.inventory.hoveredItem = {
        item: hud.worldPanels.hoveredVendorItem.item,
        x: tipPt.x,
        y: tipPt.y,
      }
    } else if (hud.leftPanel === 'merc' && hud.worldPanels.hoveredMercItem) {
      const tipPt = fromLeftDockLocal(
        hud.worldPanels.hoveredMercItem.x,
        hud.worldPanels.hoveredMercItem.y,
        docking,
      )
      hud.inventory.hoveredItem = {
        ...hud.worldPanels.hoveredMercItem,
        x: tipPt.x,
        y: tipPt.y,
      }
    } else if (hud.leftPanel === 'trade' && hud.worldPanels.hoveredTradeItem) {
      const tipPt = fromLeftDockLocal(
        hud.worldPanels.hoveredTradeItem.x,
        hud.worldPanels.hoveredTradeItem.y,
        docking,
      )
      hud.inventory.hoveredItem = {
        ...hud.worldPanels.hoveredTradeItem,
        x: tipPt.x,
        y: tipPt.y,
      }
    }
  }
}

/**
 * Resolve which touch HUD context is active (#1968): a full-screen `menu` (Esc menu / death),
 * a modal `dialog` (gold dialog, NPC menu/speech, hire, waypoint), a docked `panel`
 * (any left/right dock panel), or the free-roaming `world`.
 */
export function resolveTouchHudContext(hud: HudManager): TouchHudContext {
  if (hud.worldPanels.escapeMenuOpen || hud.isDead || Boolean((hud.worldPanels as any).isDead)) {
    return 'menu'
  }
  if (
    hud.goldDialog !== null ||
    hud.worldPanels.npcMenu !== null ||
    hud.worldPanels.npcSpeech !== null ||
    hud.leftPanel === 'hire' ||
    hud.leftPanel === 'waypoint'
  ) {
    return 'dialog'
  }
  if (hud.leftPanel !== 'none' || hud.rightPanel !== 'none') {
    return 'panel'
  }
  return 'world'
}

/** Layout options shared by compact HUD draw and hit-test so both always agree (#1968). */
export function buildCompactHudLayoutOptions(hud: HudManager): CompactHudLayoutOptions {
  const docking = hud.getDockingLayout()
  const safeInsets = readSafeAreaInsetsLogical(hud.viewportProfile.width, hud.viewportProfile.height)
  return {
    context: resolveTouchHudContext(hud),
    panelOffsetY: docking.panelOffsetY ?? hud.viewportProfile.panelOffsetY,
    leftPanel: hud.leftPanel,
    rightPanel: hud.rightPanel,
    utilityMenuExpanded: hud.touchControls.utilityMenuExpanded,
    beltMaxRows: hud.belt.maxRows,
    marginRightPx: safeInsets.right,
    wheelPickerSlotIndex: hud.touchControls.wheelPickerSlotIndex,
    availableSkills: hud.hotkeys.availableSkills,
    weaponEquipState: hud.hotkeys.weaponEquipState,
  }
}

export function applyWheelSkillPickerSelection(
  hud: HudManager,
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
  hud: HudManager,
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

/** Action bar layout for the currently tap-selected panel item (`null` when nothing is selected). */
export function computeSelectedItemActionBar(hud: HudManager): TouchActionBarLayout | null {
  const selected = hud.touchControls.selectedPanelItem
  if (!hud.touchControls.enabled || !selected) return null
  const actions = buildTouchContextActions(selected, {
    leftPanel: hud.leftPanel,
    rightPanel: hud.rightPanel,
    vendorMode: hud.worldPanels.vendorMode,
  })
  const counterpart = resolveEquippedComparisonCounterpart(selected.item, hud.inventory.equipped)
  return computeTouchActionBarLayout(
    selected,
    actions,
    counterpart,
    hud.viewportProfile.width,
    hud.viewportProfile.height,
  )
}

/**
 * Whether a logical `(x, y)` point hits an active HUD panel or control bar,
 * so scene clicks/walks underneath are suppressed.
 */
export function isPointInterceptedByHud(hud: HudManager, logicalX: number, logicalY: number): boolean {
  const pendingTradeModal = hud.trade?.pendingModal ?? hud.worldPanels.trade?.pendingModal
  if (
    hud.actLoadingOverlay113c?.active ||
    hud.isDead ||
    Boolean((hud.worldPanels as any).isDead) ||
    hud.goldDialog ||
    hud.worldPanels.escapeMenuOpen ||
    hud.worldPanels.npcTransactionErrorModal ||
    hud.worldPanels.npcConfirmDialog ||
    hud.worldPanels.replaceMercConfirmOpen ||
    pendingTradeModal === 'wait' ||
    pendingTradeModal === 'request'
  ) {
    return true
  }
  hud.touchControls.syncFromEnvironment()
  const is640: boolean = (hud as any).syncResolutionMode()
  const profile = hud.viewportProfile
  if (hud.touchControls.enabled && hud.touchControls.selectedPanelItem !== null) {
    const bar = computeSelectedItemActionBar(hud)
    if (
      bar &&
      logicalX >= bar.barX &&
      logicalX <= bar.barX + bar.barWidth &&
      logicalY >= bar.barY &&
      logicalY <= bar.barY + bar.barHeight
    ) {
      return true
    }
  }
  const touchContext = resolveTouchHudContext(hud)
  if (
    hud.touchControls.enabled &&
    touchContext === 'world' &&
    (hud.touchControls.joystick.active ||
      hud.touchControls.hitTestLockButton(
        logicalX,
        logicalY,
        profile.width,
        profile.height,
        hud.leftPanel !== 'none',
        hud.belt.isExpanded,
      ) ||
      hud.touchControls.isInLeftJoystickZone(
        logicalX,
        logicalY,
        profile.width,
        profile.height,
        hud.leftPanel !== 'none',
        hud.belt.isExpanded,
      ))
  ) {
    return true
  }
  if (
    hud.touchControls.compactHudActive &&
    hitTestCompactD2rHud(
      logicalX,
      logicalY,
      profile.width,
      profile.height,
      hud.belt.isExpanded,
      hud.touchControls.activeSkillBank,
      buildCompactHudLayoutOptions(hud),
    ) !== null
  ) {
    return true
  }
  const docking = hud.getDockingLayout()
  const { marginW } = docking
  const tradeState = (hud as any).trade ?? (hud.worldPanels as any).trade
  const pendingModal = tradeState?.pendingModal
  const hasPendingTradeModal = pendingModal === 'wait' || pendingModal === 'request'
  const isPendingTradeOnly =
    hud.leftPanel === 'trade' && !tradeState?.active && hasPendingTradeModal
  if (hasPendingTradeModal && typeof hud.worldPanels?.getPendingTradeModalLayout === 'function') {
    const sw = is640 ? 640 : profile.width
    const sh = is640 ? 480 : profile.height
    const modalLayout = hud.worldPanels.getPendingTradeModalLayout(sw, sh)
    if (
      logicalX >= modalLayout.x &&
      logicalX <= modalLayout.x + modalLayout.w &&
      logicalY >= modalLayout.y &&
      logicalY <= modalLayout.y + modalLayout.h
    ) {
      return true
    }
  }

  if (isExtendedViewport(profile)) {
    if (logicalX < -marginW || logicalX > profile.width + marginW || logicalY < 0 || logicalY > profile.height) {
      return false
    }
    if (hud.worldPanels.isPointInNpcMenu(logicalX, logicalY, hud.font, profile.width, profile.height)) return true
    if (hud.worldPanels.isPointInHireMercDialog(logicalX, logicalY, profile.width, profile.height)) return true
    if (
      hud.leftPanel === 'msg' &&
      logicalX >= 5 &&
      logicalX <= profile.width - 15 &&
      logicalY >= 30 &&
      logicalY <= profile.height - 100
    ) {
      return true
    }
    if (hud.hitTestQuestAlert(logicalX, logicalY)) return true
    if (hud.isPointInMercPortrait(logicalX, logicalY)) return true
    if (hud.isPointInHirelingTutorialPopup113c?.(logicalX, logicalY)) return true
    if (!hud.touchControls.compactHudActive) {
      hud.syncControlBarPanels()
      const barX = logicalX - profile.barOffsetX
      const barY = logicalY - profile.barOffsetY
      if (barY >= 540 && barY <= 600 && barX >= 0 && barX <= 800) return true
      if (barX >= 0 && barX <= 117 && barY >= 496 && barY <= 600) return true
      if (barX >= 683 && barX <= 800 && barY >= 496 && barY <= 600) return true
      const mpBounds = hud.controlBar.currentMiniPanelBounds
      if (
        hud.controlBar.isMiniPanelVisible &&
        barX >= mpBounds.x &&
        barX <= mpBounds.x + mpBounds.width &&
        barY >= mpBounds.y &&
        barY <= 600
      ) {
        return true
      }
      if (hud.belt.isExpanded && barX >= 420 && barX <= 550 && barY >= 460 && barY <= 600) return true
    }
    if (hud.hotkeys.openPopup !== null) return true
    const panelY = logicalY - profile.panelOffsetY
    if (
      isUseItemPanel(hud.leftPanel) &&
      logicalX >= 0 &&
      logicalX <= 400 &&
      logicalY >= 0 &&
      logicalY <= 553
    ) {
      return true
    }
    if (
      hud.leftPanel === 'recipescroll' &&
      logicalX >= 0 &&
      logicalX <= Math.floor(profile.width / 2) &&
      logicalY >= 0 &&
      logicalY <= profile.height - 49
    ) {
      return true
    }
    if (
      hud.leftPanel !== 'none' &&
      hud.leftPanel !== 'hire' &&
      hud.leftPanel !== 'msg' &&
      hud.leftPanel !== 'recipescroll' &&
      !isUseItemPanel(hud.leftPanel) &&
      !isPendingTradeOnly &&
      logicalX >= 0 &&
      logicalX <= 400 &&
      panelY >= 0 &&
      panelY <= 553
    ) {
      return true
    }
    const rightDockX = profile.width - 400
    if (hud.rightPanel !== 'none' && logicalX >= rightDockX && logicalX <= profile.width && panelY >= 0 && panelY <= 553) {
      return true
    }
    return false
  }

  if (is640) {
    if (logicalX < 0 || logicalX > 640 || logicalY < 0 || logicalY > 480) return false
    if (hud.worldPanels.isPointInNpcMenu(logicalX, logicalY, hud.font, 640, 480)) return true
    if (hud.worldPanels.isPointInHireMercDialog(logicalX, logicalY, 640, 480)) return true
    if (hud.leftPanel === 'msg' && logicalX >= 5 && logicalX <= 625 && logicalY >= 30 && logicalY <= 380) return true
    if (hud.hitTestQuestAlert(logicalX, logicalY)) return true
    if (hud.isPointInMercPortrait(logicalX, logicalY)) return true
    if (hud.isPointInHirelingTutorialPopup113c?.(logicalX, logicalY)) return true
    if (logicalY >= 432 && logicalY <= 480 && logicalX >= 0 && logicalX <= 640) return true
    if (logicalX >= 0 && logicalX <= 117 && logicalY >= 376 && logicalY <= 480) return true
    if (logicalX >= 523 && logicalX <= 640 && logicalY >= 376 && logicalY <= 480) return true
    hud.syncControlBarPanels()
    const mpBounds = hud.controlBar.currentMiniPanelBounds
    if (
      hud.controlBar.isMiniPanelVisible &&
      logicalX >= mpBounds.x &&
      logicalX <= mpBounds.x + mpBounds.width &&
      logicalY >= mpBounds.y &&
      logicalY <= 480
    ) {
      return true
    }
    if (hud.belt.isExpanded && logicalX >= 340 && logicalX <= 470 && logicalY >= 340 && logicalY <= 480) return true
    if (hud.hotkeys.openPopup !== null) return true
    if (
      hud.leftPanel !== 'none' &&
      hud.leftPanel !== 'msg' &&
      !isPendingTradeOnly &&
      logicalX >= 0 &&
      logicalX <= 320 &&
      logicalY >= 0 &&
      logicalY <= 432
    ) {
      return true
    }
    if (hud.rightPanel !== 'none' && logicalX >= 320 && logicalX <= 640 && logicalY >= 0 && logicalY <= 432) return true
    return false
  }

  if (logicalX < 0 || logicalX > 800 || logicalY < 0 || logicalY > 600) return false
  if (hud.worldPanels.isPointInNpcMenu(logicalX, logicalY, hud.font, profile.width, profile.height)) return true
  if (hud.worldPanels.isPointInHireMercDialog(logicalX, logicalY, profile.width, profile.height)) return true
  if (
    hud.leftPanel === 'msg' &&
    logicalX >= 5 &&
    logicalX <= profile.width - 15 &&
    logicalY >= 30 &&
    logicalY <= profile.height - 100
  ) {
    return true
  }
  if (hud.hitTestQuestAlert(logicalX, logicalY)) return true
  if (hud.isPointInMercPortrait(logicalX, logicalY)) return true
  if (hud.isPointInHirelingTutorialPopup113c?.(logicalX, logicalY)) return true
  if (!hud.touchControls.compactHudActive) {
    hud.syncControlBarPanels()
    if (logicalY >= 540 && logicalX >= 0 && logicalX <= 800) return true
    if (logicalX >= 0 && logicalX <= 117 && logicalY >= 496) return true
    if (logicalX >= 683 && logicalX <= 800 && logicalY >= 496) return true
    const mpBounds = hud.controlBar.currentMiniPanelBounds
    if (
      hud.controlBar.isMiniPanelVisible &&
      logicalX >= mpBounds.x &&
      logicalX <= mpBounds.x + mpBounds.width &&
      logicalY >= mpBounds.y
    ) {
      return true
    }
    if (hud.belt.isExpanded && logicalX >= 420 && logicalX <= 550 && logicalY >= 460) return true
  }
  if (hud.hotkeys.openPopup !== null) return true
  if (
    hud.leftPanel !== 'none' &&
    hud.leftPanel !== 'hire' &&
    hud.leftPanel !== 'msg' &&
    !isPendingTradeOnly &&
    logicalX >= 0 &&
    logicalX <= 400 &&
    logicalY >= 0 &&
    logicalY <= 553
  ) {
    return true
  }
  if (hud.rightPanel !== 'none' && logicalX >= 400 && logicalX <= 800 && logicalY >= 0 && logicalY <= 553) return true
  return false
}

export function handleCompactD2rHudClick(
  hud: HudManager,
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
          hud.toggleLeftPanel('msg' as any)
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
          ;(hud as any).callbacks?.onToggleAutomap?.()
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
      ;(hud as any).callbacks?.onRunWalkToggle?.(hud.isRunning)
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
          ;(hud as any).onTouchSkillCast?.(slot)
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
        ;(hud as any).onTouchSkillCast?.(slot)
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

function findFreeInventoryCell(hud: HudManager, item: UiInventoryItem): { col: number; row: number } | null {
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
  hud: HudManager,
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
        ;(hud as any).playCantUseSound?.()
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
      ;(hud as any).playItemDropUiSound?.(item)
      return true
    }
    case 'unequip': {
      const slot = selected.equipSlot
      if (!slot || !hud.inventory.equipped[slot]) return false
      const cell = findFreeInventoryCell(hud, item)
      if (!cell) {
        ;(hud as any).playCantCarrySound?.()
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
        ;(hud as any).playCantCarrySound?.()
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
  hud: HudManager,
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

/** Skill tree node (`skillId`) under a right-dock-local point, or `null`. */
export function hitTestSkillTreeNode(hud: HudManager, x: number, y: number): number | null {
  if (!hud.skillTree.visible || x < 400) return null
  for (const node of hud.skillTree.getSkillTree()) {
    if (node.tab !== hud.skillTree.activeTab) continue
    const r = SkillTreePanel.nodeScreenPos(node)
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return node.skillId
  }
  return null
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
export function resolveTouchPanelItemAt(
  hud: HudManager,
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
  hud: HudManager,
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

export function drinkHudBeltSlot(hud: HudManager, col: number, shiftToMerc = false): boolean {
  // D2Client.dll 0x6FAEC8E0..0x6FAEC9DD & 0x6FAD9990:
  // reject while dead (`mode == 0x11`), holding a cursor item (`D2Common.#11017` @ 0x6FAD99A8),
  // or while Escape GameMenu (`UI[9]` @ 0x6FAD99B5) is open; clear `shift` in Classic (`0x6FAD9997`).
  if (hud.isDead || hud.inventory.cursorItem !== null || hud.escapeMenuOpen) {
    return false
  }
  const effectiveShift = hud.worldPanels.gameExpansion === false ? false : Boolean(shiftToMerc)
  const slotCol = col >= 0 && col < 16 ? col % 4 : col
  const slotRow = col >= 0 && col < 16 ? Math.floor(col / 4) : 0
  // D2Client.dll 0x6FAD99E8 (`D2Common.#10455`): fetch ONLY exact slot (row 0 for hotkeys 1..4),
  // never scanning upper rows 1..3 when row 0 is empty.
  const potion = hud.belt.getSlot(slotCol, slotRow)
  const code = (potion?.code ?? '').trim().toLowerCase()
  const isMercConsumable = code.length > 0 && /^(hp[1-5]|hpo|hpf|rvs|rvl)$/.test(code)
  const mercClassId = (hud.merc as any)?.classId ?? (hud.merc as any)?.hcIdx ?? 0
  // Server authority: request `0x26 BeltUse`; healing and belt contents come back from the server.
  if (hud.commandSink) {
    if (effectiveShift && potion && !isMercConsumable && (hud.commandSink as any).world === undefined) {
      const cantUseSoundId = mercClassId === 271 ? 4612 : 4616
      hud.onPlayUiSound?.(cantUseSoundId)
      return false
    }
    const ok = hud.commandSink.onUseBeltSlot
      ? hud.commandSink.onUseBeltSlot(col, effectiveShift) !== false
      : hud.commandSink.useBeltSlot(col, effectiveShift)
    if (ok && potion) {
      ;(hud as any).playItemUseUiSound(potion.code ?? 'hp1')
    }
    return ok
  }
  if (!potion) return false
  if (effectiveShift) {
    if (!isMercConsumable) {
      const cantUseSoundId = mercClassId === 271 ? 4612 : 4616
      hud.onPlayUiSound?.(cantUseSoundId)
      return false
    }
    if (!hud.merc || hud.merc.isDead) {
      return false
    }
    hud.belt.useSlot(slotCol, slotRow)
    ;(hud as any).playItemUseUiSound(potion.code ?? 'hp1')
    const thanksSoundId = mercClassId === 271 ? 4615 : 4625
    hud.onPlayUiSound?.(thanksSoundId)
    hud.syncPublishedState()
    return true
  }
  hud.belt.useSlot(slotCol, slotRow)
  ;(hud as any).playItemUseUiSound(potion.code ?? 'hp1')
  hud.syncPublishedState()
  return true
}

export type MercPortraitCursorCheck113c =
  | { readonly allowed: true; readonly action: 'potion'; readonly speechId: 0x54 }
  | { readonly allowed: true; readonly action: 'equip' }
  | { readonly allowed: false; readonly reason: 'unidentified_or_broken'; readonly speechId: 0x56 }
  | { readonly allowed: false; readonly reason: 'cannot_equip'; readonly speechId: 0x55 }
  | { readonly allowed: false; readonly reason: 'unmet_requirements'; readonly speechId?: undefined }

/**
 * `D2Client.dll 0x6FB0BCD0..0x6FB0BF15`: validates left-clicking a mercenary portrait with a
 * cursor item before sending `C2S 0x61 MercItem(0)`:
 * 1. `D2Common.#10202`: must be identified (`0x10`) and not broken (`0x100`), else speech `0x56`.
 * 2. `D2Common.#10744`: potion types `0x4C` (`hpot`, incl. `rpot`), `0x50` (`apot`), `0x51` (`wpot`)
 *    feed the mercenary (speech `0x54`).
 * 3. Otherwise `tors`/`helm` or per-hireling weapon/shield + requirements (`0x6FB0BDA7..0x6FB0BED4`),
 *    else speech `0x55`.
 */
export function canFeedOrEquipCursorItemOnMerc113c(
  cursorItem: UiInventoryItem,
  mercClassId: number,
  options?: {
    readonly expansion?: boolean | undefined
    readonly meetsRequirements?: boolean | undefined
  },
): MercPortraitCursorCheck113c {
  const itemRec = cursorItem as { rawFlags?: unknown; flags?: unknown }
  const rawFlags =
    typeof itemRec.rawFlags === 'number'
      ? itemRec.rawFlags
      : typeof itemRec.flags === 'number'
        ? itemRec.flags
        : typeof cursorItem.rawItem?.rawFlags === 'number'
          ? cursorItem.rawItem.rawFlags
          : 0
  const decodedFlags = cursorItem.rawItem?.flags as { broken?: boolean } | undefined
  const isBroken = (rawFlags & 0x100) !== 0 || decodedFlags?.broken === true
  if (isUiItemUnidentified(cursorItem) || isBroken) {
    return { allowed: false, reason: 'unidentified_or_broken', speechId: 0x56 }
  }
  const typeCodes: string[] = []
  const rawType = (cursorItem.rawItem as { itemType?: string } | undefined)?.itemType
  if (rawType) typeCodes.push(rawType)
  const itemType = (cursorItem as { type?: string }).type
  if (itemType && !typeCodes.includes(itemType)) typeCodes.push(itemType)
  let twoHanded = Boolean((cursorItem as { twoHanded?: boolean }).twoHanded)
  const code = cursorItem.code?.trim().toLowerCase()
  if (code) {
    const tables = getEmbeddedDropTables()
    const base = (tables.weapons.get(code) ?? tables.armor.get(code) ?? tables.misc.get(code)) as
      | { readonly type?: string; readonly type2?: string; readonly twoHanded?: boolean }
      | undefined
    if (base?.type && !typeCodes.includes(base.type)) typeCodes.push(base.type)
    if (base?.type2 && !typeCodes.includes(base.type2)) typeCodes.push(base.type2)
    if (base?.twoHanded) twoHanded = true
  }
  const isFeedPotion = typeCodes.some(
    (t) => itemTypeIsA(t, 'hpot') || itemTypeIsA(t, 'apot') || itemTypeIsA(t, 'wpot'),
  )
  if (isFeedPotion) {
    return { allowed: true, action: 'potion', speechId: 0x54 }
  }
  const typeOk = checkItemCanEquipToHireling113c({
    expansion: options?.expansion !== false,
    identified: true,
    broken: false,
    typeCodes,
    twoHanded,
    mercClassId,
    meetsRequirements: true,
  })
  if (!typeOk) {
    return { allowed: false, reason: 'cannot_equip', speechId: 0x55 }
  }
  // D2Client.dll 0x6FB0BE7B..0x6FB0BE84: unmet requirements (D2Common.#10244) returns 0 without
  // playing speech 0x55 (`0x6FAD3F20`).
  if (options?.meetsRequirements === false) {
    return { allowed: false, reason: 'unmet_requirements' }
  }
  return { allowed: true, action: 'equip' }
}

export function triggerHudResurrect(hud: HudManager): void {
  const sink = hud.commandSink
  if (sink?.onResurrect) {
    sink.onResurrect()
  } else if (sink?.resurrect) {
    sink.resurrect()
  } else {
    ;(hud.worldPanels as any).onResurrect?.()
  }
}

export function handleHudKeyDown(
  hud: HudManager,
  rawEvent: KeyboardEvent | { key: string; preventDefault?: () => void; target?: any } | string,
): void {
  const e: KeyboardEvent =
    typeof rawEvent === 'string'
      ? ({ key: rawEvent } as KeyboardEvent)
      : (rawEvent as KeyboardEvent)
  if (
    (e as { _d2HandledByCommandMapper?: boolean; _d2KeyHandled?: boolean })?._d2HandledByCommandMapper ||
    (e as { _d2HandledByCommandMapper?: boolean; _d2KeyHandled?: boolean })?._d2KeyHandled
  ) {
    return
  }
  if (isModalDomOverlayOpen()) {
    return
  }
  if (
    typeof HTMLInputElement !== 'undefined' &&
    (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
  ) {
    return
  }
  // D2Client.dll 0x6FAE8C12: exempt Alt+F4
  if ((e.key === 'F4' || e.code === 'F4') && e.altKey) {
    return
  }
  if ((hud.isDead || Boolean((hud.worldPanels as any).isDead)) && e.key === 'Escape') {
    // D2Client.dll 0x6FB71AEB..0x6FB71B66: 100 ms reopen guard runs before the dead-resurrect check,
    // which fires ONLY when player mode is strictly 0x11 (17, PLRMODE_DEAD — NOT 0 PLRMODE_DEATH or
    // undefined). Any other mode falls through to the regular UI path (`0x6FB71B11: jne 0x6fb71b6b`).
    if (hud.selfMode === 17) {
      if (hud.isChatOrMenuOpenBlocked113c?.()) {
        e.preventDefault?.()
        ;(e as any)._d2KeyHandled = true
        return
      }
      e.preventDefault?.()
      ;(e as any)._d2KeyHandled = true
      ;(hud as any).triggerResurrect()
      if (hud.isHardcore) {
        hud.onEscapeMenuAction?.('saveAndExit')
      }
      return
    }
  }
  if (hud.goldDialog) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    if (e.key === 'Enter') hud.confirmGoldDialog()
    else if (e.key === 'Escape') hud.cancelGoldDialog()
    else hud.typeGoldDialogKey(e.key)
    hud.syncPublishedState()
    return
  }
  if (
    hud.worldPanels.npcMenu?.talking ||
    (!hud.worldPanels.npcMenu && hud.worldPanels.npcSpeech !== null)
  ) {
    if (
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown' ||
      e.key === 'Escape' ||
      e.key === ' ' ||
      e.key === 'Space' ||
      e.key === 'Spacebar' ||
      e.key === 'Enter'
    ) {
      if (hud.worldPanels.handleNpcSpeechKeyDown(e.key)) {
        e.preventDefault?.()
        ;(e as any)._d2KeyHandled = true
        hud.syncPublishedState()
        return
      }
    }
  }
  if (hud.worldPanels.escapeMenuOpen) {
    ;(e as any)._d2KeyHandled = true
    if (hud.worldPanels.escapeMenuScreen !== 'main') {
      handleEscapeSubmenuKeyDown(hud.worldPanels, e)
      hud.onPlayUiSound?.(2)
      hud.syncPublishedState()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault?.()
      hud.toggleEscapeMenu()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault?.()
      hud.moveEscapeMenuSelection(-1)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault?.()
      hud.moveEscapeMenuSelection(1)
    } else if (e.key === 'Enter') {
      e.preventDefault?.()
      hud.activateEscapeMenuIndex()
    }
    return
  }
  // D2Client.dll 0x6FAE8BB5: ignore auto-repeated WM_KEYDOWN outside Escape menu without
  // unconditionally calling preventDefault() on unbound browser keys/shortcuts.
  if (e.repeat) {
    return
  }
  const key = e.key.toUpperCase()
  const callbacks = (hud as any).callbacks
  const kb = hud.getActiveKeyBindings()

  // D2Client.dll 0x6FAE8C28: modal input mode (shop/stash/cube/npcMenu/npcSpeech) only permits allowModal=1 commands
  const inModal113c =
    hud.leftPanel === 'vendor' ||
    hud.leftPanel === 'stash' ||
    hud.leftPanel === 'cube' ||
    Boolean(hud.worldPanels.npcMenu || hud.worldPanels.npcSpeech)
  const isSayPhrase = (Object.keys(SAY_MESSAGE_PHRASE_113C) as ControlActionId[]).some((actionId) =>
    matchesKeyBinding(kb, actionId, e),
  )
  const allowedInModal113c =
    !inModal113c ||
    e.key === 'Escape' ||
    e.key === 'Control' ||
    e.key === 'PrintScreen' ||
    e.code === 'PrintScreen' ||
    matchesKeyBinding(kb, 'say', e) ||
    isSayPhrase ||
    matchesKeyBinding(kb, 'showBelt', e) ||
    matchesKeyBinding(kb, 'swapWeapons', e) ||
    matchesKeyBinding(kb, 'toggleMiniMap', e) ||
    matchesKeyBinding(kb, 'clearMessages', e)
  if (!allowedInModal113c) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    return
  }

  if (matchesKeyBinding(kb, 'inventoryScreen', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleRightPanel('inv')
  } else if (matchesKeyBinding(kb, 'characterScreen', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleLeftPanel('char')
  } else if (matchesKeyBinding(kb, 'hirelingScreen', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    // D2Client.dll 0x6FAEAEE0: requires bExpansion ([0x6FBC9854] != 0) and an alive petType-7 merc.
    if (hud.worldPanels.gameExpansion !== false && hud.merc && !hud.merc.isDead) {
      hud.toggleLeftPanel('merc')
    }
  } else if (matchesKeyBinding(kb, 'partyScreen', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleLeftPanel('party')
  } else if (matchesKeyBinding(kb, 'messageLog', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleLeftPanel('msg')
  } else if (matchesKeyBinding(kb, 'skillTree', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleRightPanel('skill')
  } else if (matchesKeyBinding(kb, 'skillSpeedBar', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleSkillSpeedBar113c()
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'questLog', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleLeftPanel('quest')
  } else if (matchesKeyBinding(kb, 'showPortraits', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.togglePartyPortraits()
  } else if (matchesKeyBinding(kb, 'helpScreen', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleHelpOverlay()
  } else if (matchesKeyBinding(kb, 'clearMessages', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.chatOverlayMessages = []
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'toggleMiniMap', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    if (typeof (hud as any).onToggleAutomapMode === 'function') {
      ;(hud as any).onToggleAutomapMode()
    } else if (callbacks.onToggleAutomapMode) {
      callbacks.onToggleAutomapMode()
    } else if (!hud.commandSink) {
      hud.toggleLeftPanel('waypoint')
    }
  } else if (matchesKeyBinding(kb, 'centerAutomap', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    ;(hud as any).onAutomapCenter?.() ??
      (hud as any).onResetAutomapPan?.() ??
      callbacks.onResetAutomapPan?.()
  } else if (matchesKeyBinding(kb, 'fadeAutomap', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    ;(hud as any).onCycleAutomapFade?.() ?? callbacks.onCycleAutomapFade?.()
  } else if (matchesKeyBinding(kb, 'partyOnAutomap', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    ;(hud as any).onToggleAutomapParty?.() ?? callbacks.onToggleAutomapParty?.()
  } else if (matchesKeyBinding(kb, 'namesOnAutomap', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    ;(hud as any).onToggleAutomapNames?.() ?? callbacks.onToggleAutomapNames?.()
  } else if (
    e.key === 'ArrowUp' ||
    e.key === 'ArrowDown' ||
    e.key === 'ArrowLeft' ||
    e.key === 'ArrowRight'
  ) {
    const dx = e.key === 'ArrowLeft' ? -8 : e.key === 'ArrowRight' ? 8 : 0
    const dy = e.key === 'ArrowUp' ? -8 : e.key === 'ArrowDown' ? 8 : 0
    if (callbacks.onPanAutomap?.(dx, dy)) {
      e.preventDefault?.()
      ;(e as any)._d2KeyHandled = true
    }
  } else if (matchesKeyBinding(kb, 'swapWeapons', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    // D2Client.dll 0x6FAEA9C0: block swapWeapons when vendor/trade/stash is open or Classic
    if (hud.leftPanel === 'vendor' || hud.leftPanel === 'trade' || hud.leftPanel === 'stash') {
      return
    }
    // 0x6FB40F6A..0x6FB40F71: nothing happens unless the game expansion flag [0x6FBC9854] is set.
    if (!hud.worldPanels.gameExpansion) {
      return
    }
    if (hud.commandSink) {
      hud.commandSink.swapWeapons()
    } else if (hud.onWeaponSwitch) {
      hud.onWeaponSwitch()
    } else {
      hud.inventory.toggleWeaponSwap()
    }
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'toggleRunWalk', e)) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.isRunning = !hud.isRunning
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'showBelt', e) || e.key === '`' || e.key === '~') {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    hud.toggleBeltPopup113c()
    hud.syncPublishedState()
  } else if (
    matchesKeyBinding(kb, 'useBeltSlot1', e) ||
    matchesKeyBinding(kb, 'useBeltSlot2', e) ||
    matchesKeyBinding(kb, 'useBeltSlot3', e) ||
    matchesKeyBinding(kb, 'useBeltSlot4', e) ||
    e.key === '!' ||
    e.key === '@' ||
    e.key === '#' ||
    e.key === '$'
  ) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    const slotIndex =
      matchesKeyBinding(kb, 'useBeltSlot1', e) || e.key === '!'
        ? 0
        : matchesKeyBinding(kb, 'useBeltSlot2', e) || e.key === '@'
          ? 1
          : matchesKeyBinding(kb, 'useBeltSlot3', e) || e.key === '#'
            ? 2
            : 3
    const isShiftedKey =
      Boolean(e.shiftKey) || e.key === '!' || e.key === '@' || e.key === '#' || e.key === '$'
    hud.drinkBeltSlot(slotIndex, isShiftedKey)
  } else if (
    matchesKeyBinding(kb, 'selectSkill1', e) ||
    matchesKeyBinding(kb, 'selectSkill2', e) ||
    matchesKeyBinding(kb, 'selectSkill3', e) ||
    matchesKeyBinding(kb, 'selectSkill4', e) ||
    matchesKeyBinding(kb, 'selectSkill5', e) ||
    matchesKeyBinding(kb, 'selectSkill6', e) ||
    matchesKeyBinding(kb, 'selectSkill7', e) ||
    matchesKeyBinding(kb, 'selectSkill8', e) ||
    matchesKeyBinding(kb, 'selectSkill9', e) ||
    matchesKeyBinding(kb, 'selectSkill10', e) ||
    matchesKeyBinding(kb, 'selectSkill11', e) ||
    matchesKeyBinding(kb, 'selectSkill12', e) ||
    matchesKeyBinding(kb, 'selectSkill13', e) ||
    matchesKeyBinding(kb, 'selectSkill14', e) ||
    matchesKeyBinding(kb, 'selectSkill15', e) ||
    matchesKeyBinding(kb, 'selectSkill16', e) ||
    /^(?:F[1-8]|SKILL(?:9|1[0-6]))$/.test(key)
  ) {
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    const skillActions = [
      ['selectSkill1', 'F1'],
      ['selectSkill2', 'F2'],
      ['selectSkill3', 'F3'],
      ['selectSkill4', 'F4'],
      ['selectSkill5', 'F5'],
      ['selectSkill6', 'F6'],
      ['selectSkill7', 'F7'],
      ['selectSkill8', 'F8'],
      ['selectSkill9', 'SKILL9'],
      ['selectSkill10', 'SKILL10'],
      ['selectSkill11', 'SKILL11'],
      ['selectSkill12', 'SKILL12'],
      ['selectSkill13', 'SKILL13'],
      ['selectSkill14', 'SKILL14'],
      ['selectSkill15', 'SKILL15'],
      ['selectSkill16', 'SKILL16'],
    ] as const
    const matchedAction = skillActions.find(([act]) => matchesKeyBinding(kb, act, e))
    const fnKey = matchedAction ? matchedAction[1] : key
    if (!hud.isDead) {
      hud.hotkeys.gameExpansion = hud.worldPanels.gameExpansion !== false
      hud.hotkeys.triggerFunctionKey(fnKey)
    }
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'selectPreviousSkill', e) || matchesKeyBinding(kb, 'selectNextSkill', e)) {
    const step: -1 | 1 = matchesKeyBinding(kb, 'selectPreviousSkill', e) ? -1 : 1
    e.preventDefault?.()
    ;(e as any)._d2KeyHandled = true
    if (hud.commandSink?.cycleBoundSkills) {
      hud.commandSink.cycleBoundSkills(step)
    } else {
      hud.hotkeys.cycleBoundSkills(step)
    }
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'showItems', e)) {
    // D2Client.dll 0x6FAEB230..0x6FAEB2B0: gate ShowItems on configured binding (no hardcoded Alt),
    // alive player, inactive speech [0x6FBC3A68], and UI policy column 0x0D.
    if (
      !hud.isDead &&
      !hud.worldPanels.npcSpeech &&
      decideUiOpen113c(hud.getOpenUiIds113c(), UI_113C.showItems, hud.getUiOpenContext113c()).allowed
    ) {
      e.preventDefault?.()
      ;(e as any)._d2KeyHandled = true
      hud.showGroundLabels = true
      hud.syncPublishedState()
    }
  } else if (e.key === 'Escape' || matchesKeyBinding(kb, 'clearScreen', e)) {
    // D2Client.dll 0x6FB4FD70..0x6FB4FD82: swallow Escape/ClearScreen while item-accept is in state 3.
    if ((hud.worldPanels as any).itemAcceptWaiting) {
      e.preventDefault?.()
      ;(e as any)._d2KeyHandled = true
      return
    }
    const isClearScreen = matchesKeyBinding(kb, 'clearScreen', e)
    // D2Client.dll 0x6FAF3870 (`ClearScreen`) / 0x6FAEC899 (`Escape`):
    // Phase 1: CloseCancelableUI(bCloseAutomap=0, bSetUiArg=1).
    const closed = hud.closeAllPanels({ closeAutomap: false })
    if (isClearScreen) {
      // Phase 1 early return (`0x6faf3886..0x6faf3888: test eax, eax; jne ret`):
      // if any panel closed, return immediately WITHOUT touching automap pan or visibility.
      if (!closed) {
        // Phase 2 (`0x6faf388e..0x6faf390b`): re-center automap ONLY when AutoMapCenter (`0x6fba16b4`) != 0,
        // then call CloseCancelableUI(bCloseAutomap=1, bSetUiArg=0) to close Automap (`UI 0x0A`).
        if (typeof callbacks?.onClearScreenAutomapCenter === 'function') {
          callbacks.onClearScreenAutomapCenter()
        } else if (typeof (hud as any).onClearScreenAutomapCenter === 'function') {
          ;(hud as any).onClearScreenAutomapCenter()
        } else {
          const autoCenterEnabled =
            hud.worldPanels.getEscapeMenuSettings?.().automapCenter ??
            hud.worldPanels.escapeMenuFallbackSettings.automapCenter ??
            true
          if (autoCenterEnabled) {
            if (typeof (hud as any).onAutomapCenter === 'function') {
              ;(hud as any).onAutomapCenter()
            } else if (typeof (callbacks as any)?.onAutomapCenter === 'function') {
              ;(callbacks as any).onAutomapCenter()
            } else if (typeof (hud as any).onResetAutomapPan === 'function') {
              ;(hud as any).onResetAutomapPan()
            } else {
              callbacks?.onResetAutomapPan?.()
            }
          }
        }
        hud.closeAllPanels({ closeAutomap: true, setUiArg: false })
      }
      e.preventDefault?.()
      ;(e as any)._d2KeyHandled = true
    } else if (closed) {
      e.preventDefault?.()
      ;(e as any)._d2KeyHandled = true
    }
  }
}

export function bindHudWindowEvents(hud: HudManager): void {
  const internal = hud as unknown as {
    eventsBound: boolean
    boundWindowEvents: [
      Window | HTMLCanvasElement,
      string,
      EventListener,
      (boolean | AddEventListenerOptions | undefined)?,
    ][]
    hudCanvas: HTMLCanvasElement
    invalidateCanvasRectCache: () => void
  }
  if (internal.eventsBound || typeof window === 'undefined') return
  internal.eventsBound = true

  // #954: every handler is registered through `boundWindowEvents` so
  // `dispose()` can remove them all.
  const on = (
    target: Window | HTMLCanvasElement,
    type: string,
    fn: (e: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void => {
    target.addEventListener(type, fn as EventListener, options)
    internal.boundWindowEvents.push([target, type, fn as EventListener, options])
  }

  on(window, 'resize', () => {
    internal.invalidateCanvasRectCache()
    hud.touchControls.syncFromEnvironment()
  })

  on(
    window,
    'scroll',
    () => {
      internal.invalidateCanvasRectCache()
    },
    { passive: true },
  )

  on(window, 'keydown', (e) => {
    if (!hud.isInputFocused()) return
    hud.handleKeyDown(e as KeyboardEvent)
  })

  on(window, 'keyup', (e) => {
    if (!hud.isInputFocused()) return
    if (isModalDomOverlayOpen()) return
    const ke = e as KeyboardEvent
    if (matchesKeyBinding(hud.getActiveKeyBindings(), 'showItems', ke)) {
      if (hud.showGroundLabels) {
        e.preventDefault()
        hud.showGroundLabels = false
        hud.syncPublishedState()
      }
    }
  })

  on(window, 'blur', () => {
    hud.cursor?.handleMouseUp?.()
    hud.handleHudMouseUp(-1, -1, 0)
    hud.worldPanels.releaseMomentaryVendorButton()
    if (hud.showGroundLabels) {
      hud.showGroundLabels = false
      hud.syncPublishedState()
    }
  })

  on(window, 'mousemove', (e) => {
    if (!hud.isInputFocused()) return
    const pt = hud.clientToLogical((e as MouseEvent).clientX, (e as MouseEvent).clientY)
    hud.handleMouseMove(pt.x, pt.y)

    const intercept =
      hud.isPointInterceptedByHud(hud.mouseX, hud.mouseY) ||
      hud.inventory.cursorItem !== null ||
      hud.worldPanels.vendorTradeState !== 'idle' ||
      hud.inventory.isIdentifyMode() ||
      hud.pendingIdentifyScrollId !== null
    internal.hudCanvas.style.pointerEvents = intercept ? 'auto' : 'none'
  })

  on(window, 'mousedown', (e) => {
    if (!hud.isInputFocused()) return
    hud.cursor.handleMouseDown()
    if (e.defaultPrevented) return
    if ((e as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper) return
    if (
      e.target !== internal.hudCanvas &&
      typeof HTMLCanvasElement !== 'undefined' &&
      e.target instanceof HTMLCanvasElement
    ) {
      hud.handleHudMouseDown(e as MouseEvent)
    }
  })

  on(window, 'mouseup', (e) => {
    if (!hud.isInputFocused()) return
    hud.cursor.handleMouseUp()
    const pt = hud.clientToLogical((e as MouseEvent).clientX, (e as MouseEvent).clientY)
    // `handleHudMouseUp` first: a latched panel close `X` must fire on this release
    // before `releaseMomentaryVendorButton` pops the vendor/cube pressed cells.
    hud.handleHudMouseUp(pt.x, pt.y, (e as MouseEvent).button, Boolean((e as MouseEvent).shiftKey))
    hud.worldPanels.releaseMomentaryVendorButton()
  })

  on(
    window,
    'wheel',
    (e) => {
      if (!hud.isInputFocused()) return
      if ((e as { _d2WheelHandled?: boolean })._d2WheelHandled) return
      const we = e as WheelEvent
      if (hud.leftPanel === 'msg') {
        const pt = hud.clientToLogical(we.clientX, we.clientY)
        if (
          pt.x >= 5 &&
          pt.x <= hud.viewportProfile.width - 15 &&
          pt.y >= 30 &&
          pt.y <= hud.viewportProfile.height - 100
        ) {
          hud.worldPanels.scrollMessageLog(we.deltaY < 0 ? 2 : -2)
          ;(e as { _d2WheelHandled?: boolean })._d2WheelHandled = true
          we.preventDefault()
          return
        }
      }
      if (hud.handleWheel(we.deltaY)) {
        ;(e as { _d2WheelHandled?: boolean })._d2WheelHandled = true
        we.preventDefault()
      }
    },
    { passive: false },
  )

  on(internal.hudCanvas, 'contextmenu', (e) => {
    e.preventDefault()
  })

  on(internal.hudCanvas, 'mousedown', (e) => {
    if (!hud.isInputFocused()) return
    hud.handleHudMouseDown(e as MouseEvent)
  })
}

export function disposeHudWindowEvents(hud: HudManager): void {
  const internal = hud as unknown as {
    eventsBound: boolean
    boundWindowEvents: [
      Window | HTMLCanvasElement,
      string,
      EventListener,
      (boolean | AddEventListenerOptions | undefined)?,
    ][]
  }
  for (const [target, type, fn, options] of internal.boundWindowEvents) {
    target.removeEventListener(type, fn, options)
  }
  internal.boundWindowEvents.length = 0
  internal.eventsBound = false
  hud.setCursorLayerActive(false)
}

const hudMouseDownShiftMap = new WeakMap<HudManager, boolean>()

export function handleHudMouseUp(
  hud: HudManager,
  logicalX: number,
  logicalY: number,
  button = 0,
  shiftKey?: boolean,
): void {
  const mousedownShift = hudMouseDownShiftMap.get(hud) ?? false
  hudMouseDownShiftMap.delete(hud)
  const effectiveShiftKey = shiftKey ?? mousedownShift
  if (
    button === 0 &&
    hud.touchControls.enabled &&
    hud.touchControls.joystick.active &&
    hud.touchControls.joystick.pointerId === MOUSE_JOYSTICK_POINTER_ID
  ) {
    hud.touchControls.handlePointerUp(MOUSE_JOYSTICK_POINTER_ID)
    hud.syncPublishedState()
  }
  if (button === 0 && hud.questAlert) {
    const inside = hud.hitTestQuestAlert(logicalX, logicalY)
    if (hud.questAlert.releaseAlert(inside)) {
      hud.openLeftPanel('quest')
    }
  }
  if (button !== 0) return

  if (hud.worldPanels.escapeMenuOpen && hud.worldPanels.escapeMenuScreen !== 'main') {
    const subUp = handleEscapeSubmenuMouseUp(
      hud.worldPanels,
      logicalX,
      logicalY,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
    if (subUp) {
      hud.onPlayUiSound?.(4)
      hud.syncPublishedState()
      return
    }
  }

  // 1.13c bar buttons fire on mouse-up inside the pressed element; dragging off the
  // button and releasing cancels (ControlBarHud / CharacterSheetPanel latch on mousedown).
  ;(hud as any).syncResolutionMode()
  hud.syncControlBarPanels()
  const docking = hud.getDockingLayout()
  const barPt = toControlBarLocal(logicalX, logicalY, docking)
  if (hud.controlBar.handleMouseUp(barPt.x, barPt.y, (hud as any).controlBarReleaseCallbacks())) {
    hud.onPlayUiSound?.(4)
    hud.syncPublishedState()
  }
  // World-panel close `X` buttons (quest / cube / vendor slot / stash / waypoint /
  // merc / trade-family panels): the press latched the depressed cell in
  // `WorldPanels`, the close fires only when the release lands back on it.
  const closeLeftPt = toLeftDockLocal(logicalX, logicalY, docking)
  const wasUseItemClose = isUseItemPanel(hud.leftPanel)
  const wasWaypointClose = hud.leftPanel === 'waypoint'
  if (hud.worldPanels.releaseCloseButton(closeLeftPt.x, closeLeftPt.y, logicalX, logicalY)) {
    // D2Client.dll 0x6FB4FDD8: UseItem cancel plays UI sound 1 once (no extra sound 4).
    // D2Client.dll 0x6FB5A5C3: Waypoint close already played UI sound 4 on mouse-down.
    if (!wasUseItemClose && !wasWaypointClose) {
      hud.onPlayUiSound?.(4)
    }
    if (hud.leftPanel !== 'none' && hud.worldPanels.activePanel === 'none') {
      hud.leftPanel = 'none'
    }
    hud.syncPublishedState()
  }
  // Waypoint rows share the same 1.13c semantics: the press latched the depressed
  // icon; the teleport fires only when the release lands back on the same row.
  if (hud.worldPanels.releaseWaypointButton(closeLeftPt.x, closeLeftPt.y)) {
    if (hud.leftPanel !== 'none' && hud.worldPanels.activePanel === 'none') {
      hud.leftPanel = 'none'
    }
    hud.syncPublishedState()
  }
  if (hud.leftPanel === 'char') {
    const leftPt = toLeftDockLocal(logicalX, logicalY, docking)
    if (
      hud.charSheet.handleMouseUp(
        leftPt.x,
        leftPt.y,
        (key: BaseStatKey, count = 1) => {
          if (count > 1) {
            hud.commandSink?.allocateStat(key, count)
          } else {
            hud.commandSink?.allocateStat(key)
          }
        },
        effectiveShiftKey,
      )
    ) {
      hud.onPlayUiSound?.(4)
      if (!hud.charSheet.visible) hud.leftPanel = 'none'
      hud.syncPublishedState()
    }
  }
  // Right-dock panel close `X` buttons (inventory / skill tree): the press latched
  // the depressed `buysellbtn.dc6` cell, the panel closes only when the release
  // lands back on the same button.
  if (hud.rightPanel === 'inv' || hud.rightPanel === 'skill') {
    const rightPt = toRightDockLocal(logicalX, logicalY, docking)
    const fired =
      hud.rightPanel === 'inv'
        ? hud.inventory.handleMouseUp(rightPt.x, rightPt.y)
        : hud.skillTree.handleMouseUp(rightPt.x, rightPt.y)
    if (fired) {
      const isUseItemLocked =
        hud.rightPanel === 'inv' &&
        isUseItemPanel(hud.leftPanel) &&
        Boolean((hud.worldPanels as any).itemAcceptWaiting)
      if (isUseItemLocked) {
        // D2Client.dll 0x6FB4FD70..0x6FB4FD82: state 3 (waiting for server S2C 0x58) refuses
        // closing composite UI 0x0E (both UseItem and its paired Inventory half).
        hud.inventory.visible = true
        hud.rightPanel = 'inv'
        hud.syncPublishedState()
      } else {
        const closingUseItemViaInv =
          !hud.inventory.visible && hud.rightPanel === 'inv' && isUseItemPanel(hud.leftPanel)
        if (!closingUseItemViaInv) {
          hud.onPlayUiSound?.(4)
        }
        if (hud.tradeHallMode) {
          hud.inventory.visible = true
          hud.rightPanel = 'inv'
        } else {
          if (!hud.inventory.visible && hud.rightPanel === 'inv') {
            hud.rightPanel = 'none'
            if (isUseItemPanel(hud.leftPanel)) {
              const prevLeft = hud.leftPanel
              hud.leftPanel = 'none'
              ;(hud.worldPanels as any).activePanel = 'none'
              hud.leaveLeftPanel(prevLeft)
            }
          }
          if (!hud.skillTree.visible && hud.rightPanel === 'skill') hud.rightPanel = 'none'
        }
        hud.syncPublishedState()
      }
    }
  }
}

export function createControlBarReleaseCallbacks(hud: HudManager): {
  onToggleRun: () => void
  onMiniPanelAction: (action: MiniPanelAction) => void
} {
  const callbacks = (hud as any).callbacks
  return {
    onToggleRun: () => {
      hud.isRunning = !hud.isRunning
    },
    onMiniPanelAction: (action: MiniPanelAction) => {
      if (action === 'char') hud.toggleLeftPanel('char')
      else if (action === 'inv') hud.toggleRightPanel('inv')
      else if (action === 'skill') hud.toggleRightPanel('skill')
      else if (action === 'party') hud.toggleLeftPanel('party')
      else if (action === 'automap') callbacks.onToggleAutomap()
      else if (action === 'msg') callbacks.onToggleMessageLog?.() ?? hud.toggleLeftPanel('msg' as any)
      else if (action === 'quest') hud.toggleLeftPanel('quest')
      else if (action === 'menu') {
        if (hud.toggleEscapeMenu()) {
          // D2Client.dll 0x6FB1622B: `jmp 0x6FB6E2E0` re-arms the 100 ms guard after opening via menu button
          hud.armUiReopenGuard113c()
        }
      }
    },
  }
}

export function handleHudMouseDown(
  hud: HudManager,
  eOrX: MouseEvent | number,
  logicalY?: number,
  _viewportW?: number,
  _viewportH?: number,
): void {
  if (typeof eOrX === 'number') {
    hud.handleClick(eOrX, logicalY ?? 0, 0)
    return
  }
  const e = eOrX as MouseEvent & { _logicalX?: number; _logicalY?: number }
  if (e.defaultPrevented) return
  if (e.button !== 0 && e.button !== 2) return
  if (e.button === 0) {
    hudMouseDownShiftMap.set(hud, Boolean(e.shiftKey))
  }
  const pt =
    typeof e._logicalX === 'number' && typeof e._logicalY === 'number'
      ? { x: e._logicalX, y: e._logicalY }
      : hud.clientToLogical(e.clientX, e.clientY)
  if (hud.actLoadingOverlay113c?.active) {
    e.preventDefault?.()
    e.stopPropagation?.()
    return
  }
  if (hud.isDead || Boolean((hud.worldPanels as any).isDead)) {
    e.preventDefault?.()
    e.stopPropagation?.()
    ;(hud as any).triggerResurrect()
    return
  }
  if (hud.goldDialog) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) (hud as any).handleGoldDialogClick(pt.x, pt.y)
    return
  }
  if (hud.worldPanels.escapeMenuOpen) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) hud.handleEscapeMenuClick(pt.x, pt.y)
    return
  }
  // D2Client.dll 0x6FAFB420/0x6FAFB5D0: red S2C 0x2A transaction error modal intercepts all clicks
  // BEFORE npcMenu dismiss or !isPointInterceptedByHud early exit.
  if (hud.worldPanels.npcTransactionErrorModal) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) {
      hud.worldPanels.handleNpcTransactionErrorClick(pt.x, pt.y)
      hud.syncPublishedState()
    }
    return
  }
  // D2Client.dll 0x6FAF7500: cursor-anchored transaction confirmation modal (types 1..5) intercepts
  // all clicks (Yes/No/outside-click dismiss via 0x6FAF754C -> 0x6FAF61D0) BEFORE npcMenu/dock guards.
  if (hud.worldPanels.npcConfirmDialog) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) {
      hud.worldPanels.handleNpcConfirmClick(
        pt.x,
        pt.y,
        hud.viewportProfile.width,
        hud.viewportProfile.height,
      )
      hud.syncPublishedState()
    }
    return
  }
  // D2Client.dll 0x6FAF7500 type 5 (`replaceMercConfirmOpen`): Yes/No/outside-click dismiss via 0x6FAF61D0.
  if (hud.worldPanels.replaceMercConfirmOpen) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) {
      hud.worldPanels.handleHireMercClick(
        pt.x,
        pt.y,
        {
          onClose: () => {
            hud.leftPanel = 'none'
            hud.worldPanels.activePanel = 'none'
            hud.leaveLeftPanel('hire')
          },
          onHireMerc: (npcId: number, mercId: number) => {
            if (typeof (hud.worldPanels as any).onHireMercClick === 'function') {
              ;(hud.worldPanels as any).onHireMercClick(npcId, mercId)
            } else {
              hud.commandSink?.hireMerc?.(npcId, mercId)
            }
            hud.leftPanel = 'none'
            hud.worldPanels.activePanel = 'none'
          },
        },
        hud.viewportProfile.width,
        hud.viewportProfile.height,
      )
      if (hud.worldPanels.activePanel !== 'hire') {
        hud.leftPanel = 'none'
      }
      hud.syncPublishedState()
    }
    return
  }
  // D2Client.dll 0x6FB099E0/0x6FB09AC0: pending trade invitation/waiting stone modal (OK/Cancel/outside-click cancel).
  const activePendingTradeModal = hud.trade?.pendingModal ?? hud.worldPanels.trade?.pendingModal
  if (
    (activePendingTradeModal === 'wait' || activePendingTradeModal === 'request') &&
    typeof (hud.worldPanels as any).handlePendingTradeModalClick === 'function'
  ) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) {
      const modalHandled = (hud.worldPanels as any).handlePendingTradeModalClick(
        pt.x,
        pt.y,
        (buttonId: number, complement = 0) => {
          if (typeof (hud.worldPanels as any).onTradeButtonClick === 'function') {
            ;(hud.worldPanels as any).onTradeButtonClick(buttonId, complement)
          } else if (typeof hud.onTradeButtonClick === 'function') {
            hud.onTradeButtonClick(buttonId, complement)
          } else {
            hud.commandSink?.clickButton?.(buttonId, complement)
          }
        },
        hud.viewportProfile.width,
        hud.viewportProfile.height,
      )
      if (modalHandled) {
        hud.syncPublishedState()
      }
    }
    return
  }
  if (e.button === 0 && hud.isPointInHirelingTutorialPopup113c?.(pt.x, pt.y)) {
    // D2Client.dll 0x6FB0CAB0..0x6FB0CAE7: clicking the first-time hireling tutorial banner
    // clears `[0x6FBCC29C]`, persists `PopupHireling = 1`, and opens Mercenary Inventory when available.
    e.preventDefault()
    e.stopPropagation()
    hud.dismissHirelingTutorialPopup113c()
    if (hud.worldPanels.gameExpansion !== false && hud.merc && !hud.merc.isDead) {
      hud.toggleLeftPanel('merc')
    }
    hud.syncPublishedState()
    return
  }
  if (hud.questAlert) {
    if (e.button === 0 && hud.hitTestQuestAlert(pt.x, pt.y)) {
      e.preventDefault()
      e.stopPropagation()
      hud.questAlert.pressAlert(true)
      hud.onPlayUiSound?.(4)
      hud.syncPublishedState()
      return
    }
    hud.questAlert.pressAlert(false)
  }
  if (
    (hud.worldPanels.npcMenu || hud.worldPanels.npcSpeech !== null) &&
    !hud.worldPanels.isPointInNpcMenu(
      pt.x,
      pt.y,
      hud.font,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    ) &&
    !hud.worldPanels.isPointInHireMercDialog(
      pt.x,
      pt.y,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
  ) {
    if (hud.worldPanels.npcMenu?.talking || hud.worldPanels.npcSpeech !== null) {
      e.preventDefault()
      e.stopPropagation()
      hud.worldPanels.closeNpcSpeech()
      hud.syncPublishedState()
      return
    }
    hud.dismissNpcMenu()
  }
  const callbacks = (hud as any).callbacks
  if (!hud.isPointInterceptedByHud(pt.x, pt.y)) {
    if (hud.inventory.isIdentifyMode() || hud.pendingIdentifyScrollId !== null) {
      e.preventDefault()
      e.stopPropagation()
      hud.pendingIdentifyScrollId = null
      hud.clearCursorTargetState()
      hud.inventory.cancelIdentifyMode()
      hud.syncPublishedState()
      return
    }
    if (hud.worldPanels.vendorTradeState !== 'idle') {
      e.preventDefault()
      e.stopPropagation()
      hud.worldPanels.vendorTradeState = 'idle'
      hud.syncPublishedState()
      return
    }
    // If holding cursorItem and clicking outside panels onto the ground, drop it
    if (hud.inventory.cursorItem !== null) {
      e.preventDefault()
      e.stopPropagation()
      if (
        hud.tradeHallMode ||
        hud.leftPanel === 'orifice' ||
        hud.leftPanel === 'imbue' ||
        hud.leftPanel === 'add_sockets' ||
        hud.leftPanel === 'personalize'
      ) {
        // Trade Hall & 1.13c useitem.cpp (0x6fb50320) safety guard: never drop a held cursor item
        // onto the ground when clicking outside the 1-slot useitem / inventory panels (e.g. widescreen gap).
        if (hud.tradeHallMode) hud.onPlayUiSound?.(3)
        hud.syncPublishedState()
        return
      }
      const dropped = hud.inventory.cursorItem
      if (hud.commandSink) {
        hud.commandSink.dropItem(serverItemIdOf(dropped))
      } else {
        hud.inventory.cursorItem = null
        callbacks.onDropItemToGround?.(dropped, pt)
      }
      hud.syncPublishedState()
    }
    return
  }

  e.preventDefault()
  e.stopPropagation()

  const requireSink = (action: string): HudCommandSink => (hud as any).requireSink(action)

  // Town NPC Stone Menu / Standalone Speech click
  if (hud.worldPanels.npcMenu || hud.worldPanels.npcSpeech !== null) {
    const npcId = hud.worldPanels.npcMenu?.npcId ?? null
    hud.worldPanels.handleNpcMenuClick(
      pt.x,
      pt.y,
      {
        onOpenVendor: (_desc, mode) => {
          const sink = requireSink('npcMenu')
          if (npcId === null) throw new Error('HudManager: NPC menu has no server NPC id')
          if (mode === 'trade') sink.openNpcTrade(npcId)
          else sink.openNpcGamble(npcId)
        },
        onIdentifyAll: (_desc) => {
          const sink = requireSink('npcMenu')
          if (npcId === null) throw new Error('HudManager: NPC menu has no server NPC id')
          sink.identifyAllAtNpc(npcId)
        },
        onCancel: () => {
          if (npcId !== null) requireSink('npcMenu').closeNpc(npcId)
        },
      },
      hud.font,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
    hud.syncPublishedState()
    return
  }

  // 1.13c Hireables.cpp (0x6fb0b880 / 0x6fb0bcd0):
  // - right-click on top-left Mercenary portrait opens Mercenary screen
  // - left-click with a cursor item equips/gives the item to the Mercenary via C2S 0x61 MercItem(0)
  if (hud.isPointInMercPortrait(pt.x, pt.y)) {
    if (e.button === 2) {
      hud.toggleLeftPanel('merc')
      hud.syncPublishedState()
    } else if (e.button === 0 && hud.inventory.cursorItem && !hud.merc?.isDead) {
      const mercObj = hud.merc as { classId?: number; level?: number; str?: number; strength?: number; dex?: number; dexterity?: number } | undefined
      const mercClassId = mercObj?.classId
      if (typeof mercClassId === 'number' && mercClassId > 0) {
        const hasMercStats =
          typeof mercObj?.level === 'number' &&
          (typeof mercObj?.str === 'number' || typeof mercObj?.strength === 'number') &&
          (typeof mercObj?.dex === 'number' || typeof mercObj?.dexterity === 'number')
        const meetsRequirements = hasMercStats
          ? canPlayerUseUiItem(
              hud.inventory.cursorItem,
              {
                level: mercObj.level!,
                str: mercObj.str ?? mercObj.strength ?? 0,
                dex: mercObj.dex ?? mercObj.dexterity ?? 0,
                classCode: undefined,
              },
              'trade',
            ) && hirelingPassesItemClassRestriction113c(getEffectiveItemReqClass(hud.inventory.cursorItem), mercClassId)
          : hirelingPassesItemClassRestriction113c(getEffectiveItemReqClass(hud.inventory.cursorItem), mercClassId)
        const check = canFeedOrEquipCursorItemOnMerc113c(hud.inventory.cursorItem, mercClassId, {
          expansion: (hud.worldPanels as { gameExpansion?: boolean }).gameExpansion !== false,
          meetsRequirements,
        })
        if (!check.allowed) {
          if (check.speechId !== undefined) {
            ;(hud as { onMercSpeech?: (id: number) => void }).onMercSpeech?.(check.speechId)
          }
          return
        }
      }
      const dispatchMercItem =
        (hud as any).onMercEquipSlotClick ??
        (hud.worldPanels as any).onMercEquipSlotClick ??
        (hud.worldPanels as any).onMercItem ??
        ((slot: number) => hud.commandSink?.mercItem?.(slot))
      dispatchMercItem(0)
      hud.syncPublishedState()
    }
    return
  }

  ;(hud as any).syncResolutionMode()
  // #1969: tap-selected item context action bar takes priority over everything underneath it.
  if (e.button === 0 && hud.touchControls.enabled && hud.touchControls.selectedPanelItem !== null) {
    const bar = computeSelectedItemActionBar(hud)
    const act = hitTestTouchActionBar(pt.x, pt.y, bar)
    if (act !== null) {
      triggerMobileHaptic('tap', hud.touchControls.hapticsEnabled)
      executeTouchContextAction(hud, act)
      return
    }
  }
  if (hud.touchControls.compactHudActive) {
    const compactHit = handleCompactD2rHudClick(hud, pt.x, pt.y)
    if (compactHit !== null) {
      return
    }
  }
  if (
    e.button === 0 &&
    hud.touchControls.enabled &&
    !hud.touchControls.joystick.active &&
    resolveTouchHudContext(hud) === 'world' &&
    hud.touchControls.hitTestLockButton(
      pt.x,
      pt.y,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
      hud.leftPanel !== 'none',
      hud.belt.isExpanded,
    )
  ) {
    hud.touchControls.toggleJoystickLock(
      hud.viewportProfile.width,
      hud.viewportProfile.height,
      performance.now(),
    )
    triggerMobileHaptic('tap', hud.touchControls.hapticsEnabled)
    hud.syncPublishedState()
    return
  }
  if (
    e.button === 0 &&
    hud.touchControls.enabled &&
    !hud.touchControls.joystick.active &&
    resolveTouchHudContext(hud) === 'world' &&
    hud.touchControls.handlePointerDown(
      MOUSE_JOYSTICK_POINTER_ID,
      pt.x,
      pt.y,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
      false,
      hud.belt.isExpanded,
    )
  ) {
    hud.syncPublishedState()
    return
  }
  const docking = hud.getDockingLayout()
  const barPt = toControlBarLocal(pt.x, pt.y, docking)

  if (!hud.tradeHallMode) {
    hud.syncControlBarPanels()
    hud.controlBar.handleMouseDown(barPt.x, barPt.y, {
      unspentStatPoints: hud.charSheet.attrs.statPoints,
      unspentSkillPoints: hud.skillTree.unspentSkillPoints,
    })

    // Belt slot click: right-click drinks potion; Shift+Left-Click returns to inventory; left-click places/swaps/removes belt item
    const beltHit = hud.belt.slotAtPoint(barPt.x, barPt.y)
    if (beltHit) {
      if (e.button === 2) {
        hud.drinkBeltSlot(beltHit.row * 4 + beltHit.col, Boolean(e.shiftKey))
        return
      }
      const beltPotion = hud.belt.getSlot(beltHit.col, beltHit.row)
      const rawBeltId =
        (beltPotion as { itemId?: number } | null)?.itemId ??
        (beltPotion ? Number(beltPotion.id) : NaN)
      const beltItemId = Number.isInteger(rawBeltId) && rawBeltId >= 0 ? beltItemIdFromRaw(rawBeltId) : undefined
      function beltItemIdFromRaw(id: number): number {
        return id
      }
      // D2Client.dll 0x6fb4b5f0: Shift + Left-Click on a belt slot moves the potion back into the inventory grid
      if (e.shiftKey && !hud.inventory.cursorItem && beltPotion) {
        if (hud.commandSink && beltItemId !== undefined) {
          const sink = hud.commandSink
          for (let irow = 0; irow < INV_GRID_ORIGIN.rows; irow++) {
            for (let icol = 0; icol < INV_GRID_ORIGIN.cols; icol++) {
              if (hud.inventory.getGridOverlaps(icol, irow, 1, 1).length === 0) {
                if (sink.onRemoveBeltItem) sink.onRemoveBeltItem(beltItemId)
                else sink.removeBeltItem?.(beltItemId)
                sink.placeCursorItem(beltItemId, icol, irow, 0)
                hud.syncPublishedState()
                return
              }
            }
          }
          ;(hud as any).playCantCarrySound?.()
          return
        }
        if (!hud.commandSink) {
          for (let irow = 0; irow < INV_GRID_ORIGIN.rows; irow++) {
            for (let icol = 0; icol < INV_GRID_ORIGIN.cols; icol++) {
              if (hud.inventory.getGridOverlaps(icol, irow, 1, 1).length === 0) {
                const removed = hud.belt.getSlot(beltHit.col, beltHit.row)
                hud.belt.setSlot(beltHit.col, beltHit.row, null)
                if (removed) {
                  hud.inventory.gridItems.push({
                    item: {
                      id: removed.id,
                      code: removed.code ?? 'hp1',
                      name: removed.name,
                      nameZh: removed.nameZh,
                      baseNameZh: removed.nameZh,
                      invFile: removed.invFile,
                      quality: 'normal',
                      identified: true,
                      invWidth: 1,
                      invHeight: 1,
                      allowedSlots: [],
                      stats: [],
                    },
                    col: icol,
                    row: irow,
                  })
                  hud.onPlayUiSound?.(235)
                  hud.syncPublishedState()
                }
                return
              }
            }
          }
          ;(hud as any).playCantCarrySound?.()
          return
        }
      }
      if (hud.commandSink) {
        const sink = hud.commandSink
        const slotIndex = beltHit.row * 4 + beltHit.col
        const cursor = hud.inventory.cursorItem
        if (cursor) {
          const cursorId = serverItemIdOf(cursor)
          ;(hud as any).playItemDropUiSound(cursor)
          if (beltPotion && beltItemId !== undefined) {
            if (sink.onSwapBeltItem) sink.onSwapBeltItem(cursorId, beltItemId)
            else sink.swapBeltItem?.(cursorId, beltItemId)
          } else {
            if (sink.onPutBeltItem) sink.onPutBeltItem(cursorId, slotIndex)
            else sink.putBeltItem?.(cursorId, slotIndex)
          }
          hud.syncPublishedState()
          return
        }
        if (beltPotion && beltItemId !== undefined && (sink.onRemoveBeltItem || sink.removeBeltItem)) {
          // item_pickup (235) is played once when the server moves the item to the cursor
          // (D2Client.dll 0x6fb328d9, ClientWorld ItemAction cursor branch) — never optimistically here (#991).
          if (sink.onRemoveBeltItem) sink.onRemoveBeltItem(beltItemId)
          else sink.removeBeltItem?.(beltItemId)
          hud.syncPublishedState()
          return
        }
      }
      return
    }

    if (hud.hotkeys.handleClick(barPt.x, barPt.y)) {
      hud.syncPublishedState()
      return
    }

    if (e.button === 0 && !hud.inventory.cursorItem && hud.globes.handleClick(barPt.x, barPt.y)) {
      hud.syncPublishedState()
      return
    }

    // Bar buttons only latch the pressed cell here; the action itself fires on
    // mouse-up inside the same button (see handleHudMouseUp).
    if (hud.controlBar.isInteractiveHit(barPt.x, barPt.y)) {
      hud.syncPublishedState()
      return
    }
  }

  // Centered Mercenary Hire Dialog (490x350) spans across x = 400; route in viewport space before leftPt.x <= 400
  if (
    (hud.leftPanel === 'hire' || hud.worldPanels.activePanel === 'hire') &&
    hud.worldPanels.isPointInHireMercDialog(
      pt.x,
      pt.y,
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
  ) {
    hud.worldPanels.handleHireMercClick(
      pt.x,
      pt.y,
      {
        onClose: () => {
          hud.leftPanel = 'none'
          hud.worldPanels.activePanel = 'none'
          hud.leaveLeftPanel('hire')
        },
        onHireMerc: (npcId: number, mercId: number) => {
          if (typeof (hud.worldPanels as any).onHireMercClick === 'function') {
            ;(hud.worldPanels as any).onHireMercClick(npcId, mercId)
          } else {
            hud.commandSink?.hireMerc?.(npcId, mercId)
          }
          hud.leftPanel = 'none'
          hud.worldPanels.activePanel = 'none'
        },
      },
      hud.viewportProfile.width,
      hud.viewportProfile.height,
    )
    if (hud.worldPanels.activePanel !== 'hire') {
      hud.leftPanel = 'none'
    }
    hud.syncPublishedState()
    return
  }

  // #1969: touch tap-to-inspect (1st tap selects + shows stats/actions, 2nd tap on the same item picks it up).
  if (handleTouchTapToInspect(hud, e, pt.x, pt.y)) {
    hud.syncPublishedState()
    return
  }

  // Left-Half Dock Click (or full-viewport `msg` / `hire` dialog, or absolute-screen UseItem panel)
  const leftPt = toLeftDockLocal(pt.x, pt.y, docking)
  if (
    hud.leftPanel === 'hire' ||
    hud.leftPanel === 'msg' ||
    (hud.leftPanel === 'recipescroll' &&
      pt.x >= 0 &&
      pt.x <= Math.floor(hud.viewportProfile.width / 2) &&
      pt.y >= 0 &&
      pt.y <= hud.viewportProfile.height - 49) ||
    (isUseItemPanel(hud.leftPanel) && pt.x >= 0 && pt.x <= 400 && pt.y >= 0 && pt.y <= 553) ||
    (leftPt.x >= 0 && leftPt.x <= 400 && leftPt.y >= 0 && leftPt.y <= 553)
  ) {
    if (hud.leftPanel === 'char') {
      if (e.button === 0) {
        hud.charSheet.handleMouseDown(leftPt.x, leftPt.y)
        if (!hud.charSheet.visible) hud.leftPanel = 'none'
        hud.syncPublishedState()
      }
      return
    } else if (hud.leftPanel !== 'none') {
      const dockKind = hud.leftPanel
      const isAbsoluteLeft =
        dockKind === 'hire' || dockKind === 'msg' || dockKind === 'recipescroll' || isUseItemPanel(dockKind)
      const clickX = isAbsoluteLeft ? pt.x : leftPt.x
      const clickY = isAbsoluteLeft ? pt.y : leftPt.y
      if (hud.partyMembers.length > 0 && hud.worldPanels.partyMembers.length === 0) {
        hud.worldPanels.partyMembers = hud.partyMembers
      }
      if (typeof (hud.worldPanels as any).handleActiveLeftPanelClick === 'function') {
        const handled = (hud.worldPanels as any).handleActiveLeftPanelClick(
          dockKind,
          clickX,
          clickY,
          e.button === 2,
          e.shiftKey,
          {
            onClose: () => {
              if (isUseItemPanel(dockKind) && Boolean((hud.worldPanels as any).itemAcceptWaiting)) {
                return
              }
              hud.leftPanel = 'none'
              ;(hud.worldPanels as any).activePanel = 'none'
              hud.leaveLeftPanel(dockKind)
            },
            onMercItem: (slot: number) => {
              if (typeof (hud.worldPanels as any).onMercEquipSlotClick === 'function') {
                ;(hud.worldPanels as any).onMercEquipSlotClick(slot)
              } else {
                hud.commandSink?.mercItem?.(slot)
              }
            },
            onHireMerc: (npcId: number, mercId: number) => {
              if (typeof (hud.worldPanels as any).onHireMercClick === 'function') {
                ;(hud.worldPanels as any).onHireMercClick(npcId, mercId)
              } else {
                hud.commandSink?.hireMerc?.(npcId, mercId)
              }
              hud.leftPanel = 'none'
              hud.worldPanels.activePanel = 'none'
            },
            onPartyAction: (action: number, targetPlayerId: number) => {
              if (typeof (hud.worldPanels as any).onPartyActionClick === 'function') {
                ;(hud.worldPanels as any).onPartyActionClick(action, targetPlayerId)
              } else if (typeof hud.onPartyActionClick === 'function') {
                hud.onPartyActionClick(action, targetPlayerId)
              } else {
                hud.commandSink?.partyAction?.(action, targetPlayerId)
              }
            },
            onSetHostile: (targetPlayerId: number, hostile: boolean, button?: number) => {
              if (typeof (hud.worldPanels as any).onHostileToggleClick === 'function') {
                ;(hud.worldPanels as any).onHostileToggleClick(targetPlayerId, hostile, button)
              } else if (typeof hud.onHostileToggleClick === 'function') {
                hud.onHostileToggleClick(targetPlayerId, hostile, button)
              } else {
                hud.commandSink?.setHostile?.(targetPlayerId, hostile, button)
              }
            },
            onSquelchToggle: (targetPlayerId: number, squelched: boolean) => {
              if (typeof hud.worldPanels.onSquelchToggle === 'function') {
                hud.worldPanels.onSquelchToggle(targetPlayerId, squelched)
              } else {
                hud.onSquelchToggle?.(targetPlayerId, squelched)
              }
            },
            onIgnoreToggle: (targetPlayerId: number, ignored: boolean) => {
              if (typeof hud.worldPanels.onIgnoreToggle === 'function') {
                hud.worldPanels.onIgnoreToggle(targetPlayerId, ignored)
              } else {
                hud.onIgnoreToggle?.(targetPlayerId, ignored)
              }
            },
            onClearMessages: () => {
              hud.chatOverlayMessages = []
              hud.messageLogEntries = []
              hud.worldPanels.messageLogEntries = []
              if (typeof hud.worldPanels.onClearMessages === 'function') {
                hud.worldPanels.onClearMessages()
              } else {
                hud.onClearMessages?.()
              }
            },
            onClickButton: (buttonId: number, complement = 0) => {
              if (typeof (hud.worldPanels as any).onTradeButtonClick === 'function') {
                ;(hud.worldPanels as any).onTradeButtonClick(buttonId, complement)
              } else if (typeof hud.onTradeButtonClick === 'function') {
                hud.onTradeButtonClick(buttonId, complement)
              } else {
                hud.commandSink?.clickButton?.(buttonId, complement)
              }
            },
            onOpenTradeGoldDialog: () => hud.openGoldDialog(2),
            onTradeGridClick: (
              col: number,
              row: number,
              hitItem: UiInventoryItem | null,
              isRightClick: boolean,
            ) => {
              if (typeof (hud.worldPanels as any).onTradeGridClick === 'function') {
                ;(hud.worldPanels as any).onTradeGridClick(col, row, hitItem, isRightClick)
              } else {
                ;(hud as any).forwardGridClick(
                  2,
                  col,
                  row,
                  hitItem ?? null,
                  isRightClick,
                  Boolean(e.shiftKey),
                )
              }
            },
            onConfirmQuestReward: (itemId: number, npcId = 0) => {
              if (typeof (hud.worldPanels as any).onConfirmQuestRewardClick === 'function') {
                ;(hud.worldPanels as any).onConfirmQuestRewardClick(itemId, npcId)
              } else if (typeof hud.onConfirmQuestRewardClick === 'function') {
                hud.onConfirmQuestRewardClick(itemId, npcId)
              } else if (hud.commandSink?.confirmQuestReward) {
                ;(
                  hud.commandSink.confirmQuestReward as
                    | ((itemId: number, npcId?: number) => void)
                    | undefined
                )?.(itemId, npcId)
              }
              // D2Client.dll 0x6FB4F830 does nothing else here: no local item change and no close.
              // The window waits in state 3 for S2C 0x58 (action 4 / 5 / 6 / 7).
            },
            onIneligibleItem: () => hud.onPlayUiSound?.(3),
            inventory: hud.inventory,
          },
          hud.viewportProfile.width,
          hud.viewportProfile.height,
        )
        if (handled) {
          hud.syncPublishedState()
          return
        }
      }
      const dockClickX = dockKind === 'recipescroll' ? pt.x : leftPt.x
      const dockClickY = dockKind === 'recipescroll' ? pt.y : leftPt.y
      hud.worldPanels.handleLeftDockClick(dockKind as any, dockClickX, dockClickY, {
        viewportWidth: hud.viewportProfile.width,
        viewportHeight: hud.viewportProfile.height,
        viewportAnchorX: pt.x,
        viewportAnchorY: pt.y,
        onClose: () => {
          hud.leftPanel = 'none'
          ;(hud.worldPanels as any).activePanel = 'none'
          hud.leaveLeftPanel(dockKind)
        },
        onPartyAction: (action: number, targetPlayerId: number) => {
          if (typeof (hud.worldPanels as any).onPartyActionClick === 'function') {
            ;(hud.worldPanels as any).onPartyActionClick(action, targetPlayerId)
          } else if (typeof hud.onPartyActionClick === 'function') {
            hud.onPartyActionClick(action, targetPlayerId)
          } else {
            hud.commandSink?.partyAction?.(action, targetPlayerId)
          }
        },
        onSetHostile: (targetPlayerId: number, hostile: boolean, button?: number) => {
          if (typeof (hud.worldPanels as any).onHostileToggleClick === 'function') {
            ;(hud.worldPanels as any).onHostileToggleClick(targetPlayerId, hostile, button)
          } else if (typeof hud.onHostileToggleClick === 'function') {
            hud.onHostileToggleClick(targetPlayerId, hostile, button)
          } else {
            hud.commandSink?.setHostile?.(targetPlayerId, hostile, button)
          }
        },
        onStashGoldButton: () => hud.openGoldDialog(4),
        onStashDepositAll: () => void hud.commandSink?.depositAllToStash?.(),
        onVendorBuy: (item, shiftFill) => requireSink('vendorBuy').vendorBuy(serverItemIdOf(item), shiftFill),
        onVendorSell: (item) => requireSink('vendorSell').vendorSell(serverItemIdOf(item)),
        onVendorRepairAll: () => requireSink('vendorRepairAll').vendorRepairAll(),
        onPlayUiSound: (soundId: number) => hud.onPlayUiSound?.(soundId),
        onWaypointTeleport: (act, slug, levelId) => {
          if (hud.commandSink) {
            hud.commandSink.teleportToLevel(levelId)
          } else {
            callbacks.onWaypointTeleport(act, slug, levelId)
          }
        },
        ...(hud.commandSink
          ? {
              onTransmute: () => {
                hud.onPlayUiSound?.(4)
                hud.commandSink?.transmuteCube()
              },
              onContainerGridClick: (
                container: 'stash' | 'cube',
                col: number,
                row: number,
                hitItem: UiInventoryItem | null,
                isRightClick: boolean,
              ) =>
                (hud as any).forwardGridClick(
                  container === 'stash' ? 4 : 3,
                  col,
                  row,
                  hitItem,
                  isRightClick,
                  Boolean(e.shiftKey),
                ),
              onQuickTransferToInventory: (
                item: UiInventoryItem,
                targetCol: number,
                targetRow: number,
              ) => {
                const itemId = serverItemIdOf(item)
                hud.commandSink?.pickupItemToCursor(itemId)
                hud.commandSink?.placeCursorItem(itemId, targetCol, targetRow, 0)
              },
            }
          : {}),
        onOpenCube: () => hud.toggleLeftPanel('cube'),
        onCastTownPortal: (source, item) => callbacks.onCastTownPortal?.(source, item),
        inventory: hud.inventory,
        isShiftClick: e.shiftKey,
        isRightClick: e.button === 2,
      })
      hud.syncPublishedState()
      return
    }
  }

  // Right-Half Dock Click
  const rightPt = toRightDockLocal(pt.x, pt.y, docking)
  if (rightPt.x >= 400 && rightPt.x <= 800 && rightPt.y >= 0 && rightPt.y <= 553) {
    if (hud.rightPanel === 'inv') {
      if (
        !hud.inventory.isIdentifyMode() &&
        hud.pendingIdentifyScrollId === null &&
        !hud.inventory.cursorItem
      ) {
        const inInvGrid =
          rightPt.x >= INV_GRID_ORIGIN.x &&
          rightPt.x < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
          rightPt.y >= INV_GRID_ORIGIN.y &&
          rightPt.y < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
        const col = inInvGrid ? Math.floor((rightPt.x - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx) : -1
        const row = inInvGrid ? Math.floor((rightPt.y - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx) : -1
        const hit = inInvGrid
          ? hud.inventory.gridItems.find(
              (p) => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
            )
          : undefined

        // Stash quick transfer (Shift+Left-Click or Right-Click on non-usable items)
        if (hud.leftPanel === 'stash' && ((e.shiftKey && e.button === 0) || e.button === 2)) {
          if (inInvGrid && hit && (e.shiftKey || !isUsableRightClickItem(hit.item.code))) {
            const transferred = hud.worldPanels.quickTransferToStash(hit.item, hud.inventory)
            if (transferred && hud.commandSink) {
              const placed = hud.worldPanels.stashItems[hud.worldPanels.stashItems.length - 1]
              const itemId = serverItemIdOf(hit.item)
              hud.commandSink.pickupItemToCursor(itemId)
              if (placed) {
                hud.commandSink.placeCursorItem(itemId, placed.col, placed.row, 4)
              }
            }
            hud.syncPublishedState()
            return
          }
        }

        // Horadric Cube quick transfer (Shift+Left-Click or Right-Click on non-usable items)
        if (hud.leftPanel === 'cube' && ((e.shiftKey && e.button === 0) || e.button === 2)) {
          if (inInvGrid && hit && (e.shiftKey || !isUsableRightClickItem(hit.item.code))) {
            const transferred = hud.worldPanels.quickTransferToCube(hit.item, hud.inventory)
            if (transferred && hud.commandSink) {
              const placed = hud.worldPanels.cubeItems[hud.worldPanels.cubeItems.length - 1]
              const itemId = serverItemIdOf(hit.item)
              hud.commandSink.pickupItemToCursor(itemId)
              if (placed) {
                hud.commandSink.placeCursorItem(itemId, placed.col, placed.row, 3)
              }
            }
            hud.syncPublishedState()
            return
          }
        }

        // Belt quick transfer (`D2Client.dll 0x6FB47189` / `0x6fb49fb0`: Shift+Left-Click on beltable potion when Stash/Cube closed)
        if (
          e.shiftKey &&
          e.button === 0 &&
          hud.leftPanel !== 'stash' &&
          hud.leftPanel !== 'cube' &&
          inInvGrid &&
          hit &&
          isAutoBeltablePotion(hit.item)
        ) {
          const beltSlot = hud.belt.autoPlacePotionSlot(hit.item)
          if (beltSlot) {
            const hitIdx = hud.inventory.gridItems.indexOf(hit)
            if (hitIdx !== -1) {
              hud.inventory.gridItems.splice(hitIdx, 1)
            }
            hud.onPlayUiSound?.(235)
            if (hud.commandSink) {
              const itemId = serverItemIdOf(hit.item)
              if (hud.commandSink.onAutoBeltItem) {
                hud.commandSink.onAutoBeltItem(itemId)
              } else if (hud.commandSink.autoBeltItem) {
                hud.commandSink.autoBeltItem(itemId)
              } else {
                hud.commandSink.pickupItemToCursor(itemId)
                hud.commandSink.putBeltItem?.(itemId, beltSlot.row * 4 + beltSlot.col)
              }
            }
          } else {
            ;(hud as any).playCantCarrySound?.()
          }
          hud.syncPublishedState()
          return
        }
      }

      if (
        hud.leftPanel === 'vendor' &&
        !hud.inventory.isIdentifyMode() &&
        hud.pendingIdentifyScrollId === null &&
        (hud as any).handleVendorInventoryClick(
          rightPt.x,
          rightPt.y,
          e.button === 2,
          Boolean(e.ctrlKey),
          pt.x,
          pt.y,
        )
      ) {
        hud.syncPublishedState()
        return
      }

      // D2Client.dll 0x6fb50375: while an item is placed in the useitem slot (state == 2),
      // WM_LBUTTONDOWN does not forward clicks to INVENTORY_HandleClick (0x6fb4be70).
      if (
        (hud.leftPanel === 'imbue' ||
          hud.leftPanel === 'add_sockets' ||
          hud.leftPanel === 'personalize' ||
          hud.leftPanel === 'orifice') &&
        hud.worldPanels.questRewardItem !== null
      ) {
        hud.syncPublishedState()
        return
      }

      if (!hud.commandSink && hud.onWeaponSwitch) {
        const swapTabs = [WEAPON_SWAP_TABS_BOUNDS.left, WEAPON_SWAP_TABS_BOUNDS.right]
        for (const tab of swapTabs) {
          if (rightPt.x >= tab.x && rightPt.x <= tab.x + tab.w && rightPt.y >= tab.y && rightPt.y <= tab.y + tab.h) {
            const targetSet: 0 | 1 = rightPt.x < tab.x + tab.w / 2 ? 0 : 1
            if (targetSet !== hud.inventory.weaponSwapSet) {
              hud.onWeaponSwitch()
            }
            hud.syncPublishedState()
            return
          }
        }
      }

      if (
        hud.commandSink &&
        (hud as any).forwardInventoryPanelClick(rightPt.x, rightPt.y, e.button === 2, Boolean(e.shiftKey))
      ) {
        hud.syncPublishedState()
        return
      }

      hud.syncPlayerContext()
      hud.inventory.handleClick(
        rightPt.x,
        rightPt.y,
        {
          onOpenCube: () => hud.toggleLeftPanel('cube'),
          onCastTownPortal: (source, item) => callbacks.onCastTownPortal?.(source, item),
          onGoldButton: () =>
            hud.openGoldDialog(hud.leftPanel === 'stash' ? 3 : hud.leftPanel === 'trade' ? 2 : 0),
          onUseItem: (item) => {
            ;(hud as any).playItemUseUiSound(item)
            const c = (item.code ?? '').trim().toLowerCase()
            if (c === 'bks' || c === 'bkd') {
              const stoneOrder =
                c === 'bkd'
                  ? ((
                      hud.commandSink as {
                        world?: { questLog?: { cairnStoneOrder?: readonly number[] | null } }
                      } | null
                    )?.world?.questLog?.cairnStoneOrder ?? hud.worldPanels.cairnStoneOrder)
                  : undefined
              hud.worldPanels.openBarkscroll(c === 'bkd', stoneOrder)
              hud.setLeftPanel('barkscroll')
            } else if (c === 'tr1') {
              hud.openRecipeScroll113c()
            }
            return true
          },
        },
        e.button === 2 ? 2 : 0,
        {
          stashItems: hud.worldPanels.stashItems,
          cubeItems: hud.worldPanels.cubeItems,
        },
      )
      if (hud.tradeHallMode) {
        hud.inventory.visible = true
        hud.rightPanel = 'inv'
      } else if (!hud.inventory.visible) {
        if (isUseItemPanel(hud.leftPanel) && Boolean((hud.worldPanels as any).itemAcceptWaiting)) {
          hud.inventory.visible = true
          hud.rightPanel = 'inv'
        } else {
          hud.rightPanel = 'none'
          if (isUseItemPanel(hud.leftPanel)) {
            const prevLeft = hud.leftPanel
            hud.leftPanel = 'none'
            ;(hud.worldPanels as any).activePanel = 'none'
            hud.leaveLeftPanel(prevLeft)
          }
        }
      }
      hud.syncPublishedState()
      return
    } else if (hud.rightPanel === 'skill') {
      if (e.button === 0) {
        hud.skillTree.handleClick(
          rightPt.x,
          rightPt.y,
          (skillId, count) => (hud as any).handleSkillAllocated(skillId, count),
          Boolean(e.shiftKey),
        )
        if (!hud.skillTree.visible) hud.rightPanel = 'none'
        hud.syncPublishedState()
      }
      return
    }
  }
}

/**
 * Inventory click while a store is open and the sell / repair cursor is armed (D2Client 0x6fb472d0):
 * right-click disarms; sell sends `0x33` for the bag item; repair sends `0x35` for the bag or equipped item.
 * Returns `false` in the idle / buy state so the click picks up / places items as usual.
 */
export function handleVendorInventoryClick(
  hud: HudManager,
  x: number,
  y: number,
  isRightClick: boolean,
  isCtrlClick = false,
  viewportX: number = hud.mouseX,
  viewportY: number = hud.mouseY,
): boolean {
  const requireSink = (action: string): HudCommandSink => (hud as any).requireSink(action)
  const state = hud.worldPanels.vendorTradeState
  if (state !== 'sell' && state !== 'repair') {
    if (state === 'idle' && (isCtrlClick || isRightClick) && !hud.inventory.cursorItem) {
      if (
        x >= INV_GRID_ORIGIN.x &&
        x < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
        y >= INV_GRID_ORIGIN.y &&
        y < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
      ) {
        const col = Math.floor((x - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx)
        const row = Math.floor((y - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx)
        const target =
          hud.inventory.gridItems.find(
            (p) => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
          )?.item ?? null
        if (target && (isCtrlClick || !isUsableRightClickItem(target.code))) {
          const sink = requireSink('vendorSell')
          sink.vendorSell(serverItemIdOf(target))
          return true
        }
      }
    }
    return false
  }
  if (isRightClick) {
    hud.worldPanels.vendorTradeState = 'idle'
    return true
  }
  let target: UiInventoryItem | null = null
  if (
    x >= INV_GRID_ORIGIN.x &&
    x < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
    y >= INV_GRID_ORIGIN.y &&
    y < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
  ) {
    const col = Math.floor((x - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx)
    const row = Math.floor((y - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx)
    target =
      hud.inventory.gridItems.find(
        (p) => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )?.item ?? null
  } else if (state === 'repair') {
    for (const [slot, rect] of EQUIP_SLOTS_ENTRIES) {
      if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
        target = hud.inventory.equipped[slot] ?? null
        break
      }
    }
  }
  if (!target) return true
  const sink = requireSink(state === 'sell' ? 'vendorSell' : 'vendorRepairItem')
  const itemId = serverItemIdOf(target)
  const itemName = (hud.lang === 'CHI' ? target.nameZh : target.name) ?? target.name ?? target.code
  // D2Client.dll 0x6FAF7D60 -> 0x6FAF8041 -> 0x6FAF805D -> 0x6FAF7500:
  // explicit Sell (`state === 'sell'`, type 2) and Repair (`state === 'repair'`, type 3)
  // cursor-mode clicks open the cursor-anchored transaction confirmation modal.
  // For Repair (`0x6FAF5B40`), skip undamaged / non-repairable items (`repairCost` absent or <= 0).
  const rawSellCost =
    (target as { sellCost?: number; sellPrice?: number; price?: number }).sellCost ??
    (target as { sellPrice?: number; price?: number }).sellPrice ??
    (target as { price?: number }).price ??
    0
  const rawRepairCost =
    (target as { repairCost?: number; repairPrice?: number }).repairCost ??
    (target as { repairPrice?: number }).repairPrice
  if (state === 'repair' && (rawRepairCost === undefined || !Number.isFinite(rawRepairCost) || rawRepairCost <= 0)) {
    return true
  }
  const cost = state === 'sell' ? Number(rawSellCost) : Number(rawRepairCost)
  hud.worldPanels.openNpcConfirmDialog({
    type: state === 'sell' ? 2 : 3,
    itemName,
    cost,
    anchorX: viewportX,
    anchorY: viewportY,
    onConfirm: () => {
      if (state === 'sell') sink.vendorSell(itemId)
      else sink.vendorRepairItem(itemId)
    },
  })
  return true
}

/**
 * Forward an inventory-panel click (grid / paperdoll) to the server sink. Returns `false` when the point is not
 * on an item area so the panel's own chrome (close / gold buttons / swap tabs) still handles it.
 */
export function forwardInventoryPanelClick(
  hud: HudManager,
  x: number,
  y: number,
  isRightClick: boolean,
  isShiftClick = false,
): boolean {
  const sink = hud.commandSink
  if (!sink) return false
  const swapTabs = [WEAPON_SWAP_TABS_BOUNDS.left, WEAPON_SWAP_TABS_BOUNDS.right]
  for (const tab of swapTabs) {
    if (x >= tab.x && x <= tab.x + tab.w && y >= tab.y && y <= tab.y + tab.h) {
      const targetSet: 0 | 1 = x < tab.x + tab.w / 2 ? 0 : 1
      if (targetSet !== hud.inventory.weaponSwapSet) {
        if (typeof sink.swapWeapons === 'function') {
          sink.swapWeapons()
        } else {
          hud.onWeaponSwitch?.()
        }
      }
      return true
    }
  }
  const g = INV_GRID_ORIGIN
  if (x >= g.x && x < g.x + g.cols * g.cellPx && y >= g.y && y < g.y + g.rows * g.cellPx) {
    const cursor = hud.inventory.cursorItem
    if (cursor && !isRightClick && hud.pendingIdentifyScrollId === null) {
      const placement = computeCursorItemGridPlacement(
        x,
        y,
        g,
        cursor,
        hud.inventory.gridItems,
      )
      const isBoxItem = (it: UiInventoryItem | null | undefined) =>
        (it?.code ?? '').trim().toLowerCase() === 'box'
      const boxTarget =
        placement.overlaps.length === 1 && isBoxItem(placement.overlaps[0]!.item)
          ? placement.overlaps[0]!.item
          : (!placement.inBounds || placement.overlaps.length > 1) &&
              placement.directHit &&
              isBoxItem(placement.directHit.item)
            ? placement.directHit.item
            : null
      if (boxTarget) {
        ;(hud as any).forwardGridClick(0, placement.rawCol, placement.rawRow, boxTarget, false)
        return true
      }
      if (
        placement.directHit &&
        (isScrollForTome(cursor.code, placement.directHit.item.code) ||
          (isSocketableUiItem(cursor) &&
            (placement.directHit.item.sockets ?? 0) >
              (placement.directHit.item.socketedItems?.length ?? 0)))
      ) {
        ;(hud as any).forwardGridClick(
          0,
          placement.rawCol,
          placement.rawRow,
          placement.directHit.item,
          false,
        )
        return true
      }
      if (!placement.inBounds || placement.overlaps.length > 1) {
        return true
      }
      ;(hud as any).forwardGridClick(
        0,
        placement.col,
        placement.row,
        placement.overlaps[0]?.item ?? null,
        false,
      )
      return true
    }
    const col = Math.floor((x - g.x) / g.cellPx)
    const row = Math.floor((y - g.y) / g.cellPx)
    const hit = hud.inventory.gridItems.find(
      (p) => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
    )
    ;(hud as any).forwardGridClick(0, col, row, hit?.item ?? null, isRightClick, isShiftClick)
    return true
  }
  for (const slot of EQUIP_SLOTS_KEYS) {
    const r = EQUIP_SLOTS_LAYOUT[slot]
    if (x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h) continue
    const equipped = hud.inventory.equipped[slot]
    if (hud.pendingIdentifyScrollId !== null) {
      const scrollId = hud.pendingIdentifyScrollId
      hud.pendingIdentifyScrollId = null
      hud.clearCursorTargetState()
      hud.inventory.cancelIdentifyMode()
      if (!isRightClick && equipped && isUiItemUnidentified(equipped)) {
        const targetId = serverItemIdOf(equipped)
        if (sink.onIdentifyItem) sink.onIdentifyItem(targetId, scrollId)
        else sink.identifyItem?.(targetId, scrollId)
      }
      return true
    }
    if (isRightClick) {
      return true
    }
    const cursor = hud.inventory.cursorItem
    if (cursor) {
      const classCode = hud.inventory.playerContext.classCode ?? hud.currentClass ?? null
      const isUnid = isUiItemUnidentified(cursor)
      const canUse = canPlayerUseUiItem(cursor, hud.inventory.playerContext)
      if (isUnid || !canUse || !isItemAllowedInSlot(cursor, slot)) {
        ;(hud as any).playCantUseSound()
        return true
      }

      ;(hud as any).playItemDropUiSound(cursor)
      const cursorId = serverItemIdOf(cursor)
      if (slot === 'weapon1' || slot === 'weapon2') {
        const otherSlot: EquipSlotId = slot === 'weapon1' ? 'weapon2' : 'weapon1'
        const otherEquipped = hud.inventory.equipped[otherSlot]

        if (equipped) {
          if (otherEquipped && !areHandSlotItemsCompatible(cursor, otherEquipped, classCode)) {
            if (sink.onSwap2HandedDual) sink.onSwap2HandedDual(cursorId, slot)
            else if (sink.swap2HandedDual) sink.swap2HandedDual(cursorId, slot)
            else if (sink.onSwapEquipItem) sink.onSwapEquipItem(cursorId, slot)
            else if (sink.swapEquipItem) sink.swapEquipItem(cursorId, slot)
            else sink.equipItem(cursorId, slot)
          } else {
            if (sink.onSwapEquipItem) sink.onSwapEquipItem(cursorId, slot)
            else if (sink.swapEquipItem) sink.swapEquipItem(cursorId, slot)
            else sink.equipItem(cursorId, slot)
          }
        } else {
          if (otherEquipped && !areHandSlotItemsCompatible(cursor, otherEquipped, classCode)) {
            if (sink.onSwap2HandedItem) sink.onSwap2HandedItem(cursorId, slot)
            else if (sink.swap2HandedItem) sink.swap2HandedItem(cursorId, slot)
            else sink.equipItem(cursorId, slot)
          } else {
            sink.equipItem(cursorId, slot)
          }
        }
      } else {
        if (equipped) {
          if (sink.onSwapEquipItem) sink.onSwapEquipItem(cursorId, slot)
          else if (sink.swapEquipItem) sink.swapEquipItem(cursorId, slot)
          else sink.equipItem(cursorId, slot)
        } else {
          sink.equipItem(cursorId, slot)
        }
      }
    } else if (equipped) {
      // item_pickup (235) comes from the S2C cursor event (D2Client.dll 0x6fb328d9), not here (#991).
      sink.unequipItem(slot)
    } else if (slot === 'weapon1' || slot === 'weapon2') {
      const classCode = hud.inventory.playerContext.classCode ?? hud.currentClass ?? null
      const otherSlot: EquipSlotId = slot === 'weapon1' ? 'weapon2' : 'weapon1'
      const otherEquipped = hud.inventory.equipped[otherSlot]
      if (otherEquipped && isTwoHandedForClass(otherEquipped, classCode)) {
        sink.unequipItem(otherSlot)
      }
    }
    return true
  }
  return false
}

/** Forward a container grid click: place/swap/socket/tome/cube-indirect the cursor item, identify, use (right-click) or pick up the hit item. */
export function forwardGridClick(
  hud: HudManager,
  buffer: number,
  col: number,
  row: number,
  hitItem: UiInventoryItem | null,
  isRightClick: boolean,
  isShiftClick = false,
): void {
  const sink = hud.commandSink
  if (!sink) return

  if (hud.pendingIdentifyScrollId !== null) {
    const scrollId = hud.pendingIdentifyScrollId
    hud.pendingIdentifyScrollId = null
    hud.clearCursorTargetState()
    hud.inventory.cancelIdentifyMode()
    if (!isRightClick && hitItem && isUiItemUnidentified(hitItem)) {
      const targetId = serverItemIdOf(hitItem)
      if (sink.onIdentifyItem) sink.onIdentifyItem(targetId, scrollId)
      else sink.identifyItem?.(targetId, scrollId)
    }
    return
  }

  const cursor = hud.inventory.cursorItem
  if (cursor) {
    if (isRightClick) return
    const cursorId = serverItemIdOf(cursor)
    if (hitItem) {
      const targetId = serverItemIdOf(hitItem)
      const hitCode = (hitItem.code ?? '').trim().toLowerCase()
      const cursorCode = (cursor.code ?? '').trim().toLowerCase()
      // D2Client.dll 0x6fb470b3..0x6fb47154: dropping held item onto Horadric Cube (`box`) in Inventory/Stash
      if (buffer !== 3 && hitCode === 'box') {
        if (cursorCode === 'box' || cursorCode === 'cube' || !hud.worldPanels.canFitInCube(cursor)) {
          ;(hud as any).playCantCarrySound()
          return
        }
        ;(hud as any).playItemDropUiSound(cursor)
        if (sink.onItemToCube) sink.onItemToCube(cursorId, targetId)
        else sink.itemToCube?.(cursorId, targetId)
        return
      }
      if (isScrollForTome(cursor.code, hitItem.code)) {
        ;(hud as any).playItemDropUiSound(cursor)
        if (sink.onScrollToBook) sink.onScrollToBook(cursorId, targetId)
        else sink.scrollToBook?.(cursorId, targetId)
        return
      }
      if (isSocketableUiItem(cursor) && (hitItem.sockets ?? 0) > (hitItem.socketedItems?.length ?? 0)) {
        ;(hud as any).playItemDropUiSound(cursor)
        if (sink.onSocketItem) sink.onSocketItem(cursorId, targetId)
        else sink.socketItem?.(cursorId, targetId)
        return
      }
      ;(hud as any).playItemDropUiSound(cursor)
      if (sink.onSwapContainerItem) {
        sink.onSwapContainerItem(cursorId, targetId, col, row, buffer)
      } else if (sink.swapContainerItem) {
        sink.swapContainerItem(cursorId, targetId, col, row, buffer)
      } else {
        sink.placeCursorItem(cursorId, col, row, buffer)
      }
      return
    }
    ;(hud as any).playItemDropUiSound(cursor)
    sink.placeCursorItem(cursorId, col, row, buffer)
  } else if (hitItem && isShiftClick && !isRightClick) {
    const itemId = serverItemIdOf(hitItem)
    const w = Math.max(1, hitItem.invWidth ?? 1)
    const h = Math.max(1, hitItem.invHeight ?? 1)
    if (buffer === 0) {
      // Shift + Left-Click in inventory:
      // 1) If Stash is open (`0x6fb49fb0`), quick-transfer to first available Stash slot (buffer 4).
      if (hud.leftPanel === 'stash') {
        const stashOrigin = getStashGridOrigin113c(hud.worldPanels.gameExpansion)
        for (let srow = 0; srow <= stashOrigin.rows - h; srow++) {
          for (let scol = 0; scol <= stashOrigin.cols - w; scol++) {
            if (hud.worldPanels.canPlaceInStash(scol, srow, w, h)) {
              sink.pickupItemToCursor(itemId)
              sink.placeCursorItem(itemId, scol, srow, 4)
              return
            }
          }
        }
        ;(hud as any).playCantCarrySound?.()
        return
      }
      // 2) If Horadric Cube is open, quick-transfer to first available Cube slot (buffer 3).
      if (hud.leftPanel === 'cube') {
        const hitCode = (hitItem.code ?? '').trim().toLowerCase()
        if (hitCode === 'box' || hitCode === 'cube') {
          ;(hud as any).playCantCarrySound?.()
          return
        }
        for (let crow = 0; crow <= CUBE_GRID_ORIGIN.rows - h; crow++) {
          for (let ccol = 0; ccol <= CUBE_GRID_ORIGIN.cols - w; ccol++) {
            if (hud.worldPanels.canPlaceInCube(ccol, crow, w, h)) {
              sink.pickupItemToCursor(itemId)
              sink.placeCursorItem(itemId, ccol, crow, 3)
              return
            }
          }
        }
        ;(hud as any).playCantCarrySound?.()
        return
      }
      // 2b) If Trade panel is open, quick-transfer to first available Self Trade Grid slot (buffer 2).
      if (hud.leftPanel === 'trade' && Boolean(hud.trade?.active)) {
        const selfItems = (hud.worldPanels.trade?.selfItems ?? hud.worldPanels.trade?.myItems ?? []) as any[]
        const canPlaceTrade = (tcol: number, trow: number): boolean => {
          if (tcol < 0 || trow < 0 || tcol + w > 10 || trow + h > 4) return false
          return !selfItems.some((it) => {
            const gx = Number(it.gridX ?? it.col ?? 0)
            const gy = Number(it.gridY ?? it.row ?? 0)
            const gw = Math.max(1, Number(it.invWidth ?? it.w ?? 1))
            const gh = Math.max(1, Number(it.invHeight ?? it.h ?? 1))
            return tcol < gx + gw && tcol + w > gx && trow < gy + gh && trow + h > gy
          })
        }
        for (let trow = 0; trow <= 4 - h; trow++) {
          for (let tcol = 0; tcol <= 10 - w; tcol++) {
            if (canPlaceTrade(tcol, trow)) {
              sink.pickupItemToCursor(itemId)
              sink.placeCursorItem(itemId, tcol, trow, 2)
              return
            }
          }
        }
        ;(hud as any).playCantCarrySound?.()
        return
      }
      // 3) Otherwise, if item is a beltable potion, send C2S 0x63 ItemToBelt (`0x6fb49fb0` -> `0x6fb47240`).
      if (isAutoBeltablePotion(hitItem)) {
        if (hud.belt.canAutoPlacePotion(hitItem)) {
          if (sink.onAutoBeltItem) sink.onAutoBeltItem(itemId)
          else if (sink.autoBeltItem) sink.autoBeltItem(itemId)
          else sink.pickupItemToCursor(itemId)
        } else {
          ;(hud as any).playCantCarrySound?.()
        }
        return
      }
      sink.pickupItemToCursor(itemId)
      return
    }
    if (buffer === 4 || buffer === 3 || buffer === 2) {
      // Shift + Left-Click in Stash (4), Cube (3), or Self Trade (2): quick-transfer to first available Inventory slot (buffer 0).
      for (let irow = 0; irow <= INV_GRID_ORIGIN.rows - h; irow++) {
        for (let icol = 0; icol <= INV_GRID_ORIGIN.cols - w; icol++) {
          if (hud.inventory.getGridOverlaps(icol, irow, w, h).length === 0) {
            sink.pickupItemToCursor(itemId)
            sink.placeCursorItem(itemId, icol, irow, 0)
            return
          }
        }
      }
      ;(hud as any).playCantCarrySound?.()
      return
    }
    sink.pickupItemToCursor(itemId)
  } else if (hitItem && isRightClick) {
    const hitCode = (hitItem.code ?? '').trim().toLowerCase()
    if (buffer === 0 && (hitCode === 'isc' || hitCode === 'ibk')) {
      if (hud.inventory.startIdentifyMode(hitItem, 'inventory')) {
        ;(hud as any).playItemUseUiSound(hitItem)
        const itemId = serverItemIdOf(hitItem)
        hud.pendingIdentifyScrollId = itemId
        if (sink.onUseInventoryItem) sink.onUseInventoryItem(itemId)
        else sink.useItem(itemId)
      }
      return
    }
    if (isUsableRightClickItem(hitItem.code)) {
      ;(hud as any).playItemUseUiSound(hitItem)
      const itemId = serverItemIdOf(hitItem)
      if (sink.onUseInventoryItem) sink.onUseInventoryItem(itemId)
      else sink.useItem(itemId)
      if (hitCode === 'box') {
        if (hud.commandSink) {
          if (hud.goldDialog && hud.goldDialog.mode !== 0) hud.goldDialog = null
          hud.showCubePanel()
        } else {
          hud.setLeftPanel('cube')
        }
      } else if (hitCode === 'bks' || hitCode === 'bkd') {
        const stoneOrder =
          hitCode === 'bkd'
            ? ((
                hud.commandSink as {
                  world?: { questLog?: { cairnStoneOrder?: readonly number[] | null } }
                } | null
              )?.world?.questLog?.cairnStoneOrder ?? hud.worldPanels.cairnStoneOrder)
            : undefined
        hud.worldPanels.openBarkscroll(hitCode === 'bkd', stoneOrder)
        hud.setLeftPanel('barkscroll')
      } else if (hitCode === 'tr1') {
        hud.openRecipeScroll113c()
      }
      return
    }
    // Right-click on non-usable item: quick-transfer or quick-sell depending on open left panel (#1323)
    const itemId = serverItemIdOf(hitItem)
    const w = Math.max(1, hitItem.invWidth ?? 1)
    const h = Math.max(1, hitItem.invHeight ?? 1)
    if (buffer === 0) {
      if (hud.leftPanel === 'vendor' && hud.worldPanels.vendorTradeState === 'idle') {
        sink.vendorSell(itemId)
        return
      }
      if (hud.leftPanel === 'stash') {
        const stashOrigin = getStashGridOrigin113c(hud.worldPanels.gameExpansion)
        for (let srow = 0; srow <= stashOrigin.rows - h; srow++) {
          for (let scol = 0; scol <= stashOrigin.cols - w; scol++) {
            if (hud.worldPanels.canPlaceInStash(scol, srow, w, h)) {
              sink.pickupItemToCursor(itemId)
              sink.placeCursorItem(itemId, scol, srow, 4)
              return
            }
          }
        }
        ;(hud as any).playCantCarrySound?.()
        return
      }
      if (hud.leftPanel === 'cube') {
        for (let crow = 0; crow <= CUBE_GRID_ORIGIN.rows - h; crow++) {
          for (let ccol = 0; ccol <= CUBE_GRID_ORIGIN.cols - w; ccol++) {
            if (hud.worldPanels.canPlaceInCube(ccol, crow, w, h)) {
              sink.pickupItemToCursor(itemId)
              sink.placeCursorItem(itemId, ccol, crow, 3)
              return
            }
          }
        }
        ;(hud as any).playCantCarrySound?.()
        return
      }
      if (hud.leftPanel === 'trade' && Boolean(hud.trade?.active)) {
        const selfItems = (hud.worldPanels.trade?.selfItems ?? hud.worldPanels.trade?.myItems ?? []) as any[]
        const canPlaceTrade = (tcol: number, trow: number): boolean => {
          if (tcol < 0 || trow < 0 || tcol + w > 10 || trow + h > 4) return false
          return !selfItems.some((it) => {
            const gx = Number(it.gridX ?? it.col ?? 0)
            const gy = Number(it.gridY ?? it.row ?? 0)
            const gw = Math.max(1, Number(it.invWidth ?? it.w ?? 1))
            const gh = Math.max(1, Number(it.invHeight ?? it.h ?? 1))
            return tcol < gx + gw && tcol + w > gx && trow < gy + gh && trow + h > gy
          })
        }
        for (let trow = 0; trow <= 4 - h; trow++) {
          for (let tcol = 0; tcol <= 10 - w; tcol++) {
            if (canPlaceTrade(tcol, trow)) {
              sink.pickupItemToCursor(itemId)
              sink.placeCursorItem(itemId, tcol, trow, 2)
              return
            }
          }
        }
        ;(hud as any).playCantCarrySound?.()
        return
      }
      return
    }
    if (buffer === 4 || buffer === 3 || buffer === 2) {
      for (let irow = 0; irow <= INV_GRID_ORIGIN.rows - h; irow++) {
        for (let icol = 0; icol <= INV_GRID_ORIGIN.cols - w; icol++) {
          if (hud.inventory.getGridOverlaps(icol, irow, w, h).length === 0) {
            sink.pickupItemToCursor(itemId)
            sink.placeCursorItem(itemId, icol, irow, 0)
            return
          }
        }
      }
      ;(hud as any).playCantCarrySound?.()
      return
    }
  } else if (hitItem) {
    // item_pickup (235) comes from the S2C cursor event (D2Client.dll 0x6fb328d9), not here (#991).
    sink.pickupItemToCursor(serverItemIdOf(hitItem))
  }
}

export function handleSkillAllocated(hud: HudManager, skillId: number, count = 1): void {
  // Server authority: request `AddSkillPoint`; the tree and quickbar update from the server skill list.
  if (hud.commandSink) {
    if (count > 1) {
      hud.commandSink.allocateSkill(skillId, count)
    } else {
      hud.commandSink.allocateSkill(skillId)
    }
    return
  }
  if (isPassiveSkill(skillId)) return
  const catalogEntry = SKILLS_BY_ID[skillId]
  if (!catalogEntry) return

  const currentHard = hud.skillTree.hardPoints.get(skillId) ?? 1
  const mana = calculateManaCost(catalogEntry, currentHard)
  const leftUsable = isLeftUsableSkill(skillId)

  hud.hotkeys.addOrUpdateSkill({
    skillId,
    name: getSkillName(skillId, 'ENG'),
    nameZh: getSkillName(skillId, 'CHI'),
    level: currentHard,
    manaCost: mana,
    leftUsable,
    rightUsable: true,
    isAura: isAuraSkill(skillId),
  })
}
