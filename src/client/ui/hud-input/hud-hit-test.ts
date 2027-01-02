/**
 * HUD pointer hover routing and interception hit-testing.
 */

import type { HudContext } from '../hud-context.ts'
import {
  buildCompactHudLayoutOptions,
  computeSelectedItemActionBar,
  resolveTouchHudContext,
} from './hud-input-shared.ts'
import {
  fromLeftDockLocal,
  fromRightDockLocal,
  toControlBarLocal,
  toLeftDockLocal,
  toRightDockLocal,
} from '../hud-viewport-layout.ts'
import { isUseItemPanel } from '../panels/panel-layout-constants.ts'
import { MOUSE_JOYSTICK_POINTER_ID, hitTestCompactD2rHud } from '../touch-controls.ts'
import { handleEscapeSubmenuMouseMove, hitTestEscapeMenu } from '../world-panels.ts'
import { isExtendedViewport } from '../../view/viewport-profile.ts'

export function handleHudMouseMove(hud: HudContext, logicalX: number, logicalY: number): void {
  hud.syncResolutionMode()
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
 * Whether a logical `(x, y)` point hits an active HUD panel or control bar,
 * so scene clicks/walks underneath are suppressed.
 */
export function isPointInterceptedByHud(hud: HudContext, logicalX: number, logicalY: number): boolean {
  const pendingTradeModal = hud.trade?.pendingModal ?? hud.worldPanels.trade?.pendingModal
  if (
    hud.actLoadingOverlay113c?.active ||
    hud.isDead ||
    Boolean(hud.worldPanels.isDead) ||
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
  const is640: boolean = hud.syncResolutionMode()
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
  const tradeState = hud.trade ?? hud.worldPanels.trade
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
