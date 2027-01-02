/**
 * HUD mouse release routing and control bar button release callbacks.
 */

import type { BaseStatKey } from '../character-sheet.ts'
import type { MiniPanelAction } from '../control-bar.ts'
import type { HudContext } from '../hud-context.ts'
import { hudMouseDownShiftMap } from './hud-input-shared.ts'
import { toControlBarLocal, toLeftDockLocal, toRightDockLocal } from '../hud-viewport-layout.ts'
import { isUseItemPanel } from '../panels/panel-layout-constants.ts'
import { MOUSE_JOYSTICK_POINTER_ID } from '../touch-controls.ts'
import { handleEscapeSubmenuMouseUp } from '../world-panels.ts'

export function handleHudMouseUp(
  hud: HudContext,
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
  hud.syncResolutionMode()
  hud.syncControlBarPanels()
  const docking = hud.getDockingLayout()
  const barPt = toControlBarLocal(logicalX, logicalY, docking)
  if (hud.controlBar.handleMouseUp(barPt.x, barPt.y, hud.controlBarReleaseCallbacks())) {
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
        Boolean(hud.worldPanels.itemAcceptWaiting)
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
              hud.worldPanels.activePanel = 'none'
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

export function createControlBarReleaseCallbacks(hud: HudContext): {
  onToggleRun: () => void
  onMiniPanelAction: (action: MiniPanelAction) => void
} {
  const callbacks = hud.callbacks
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
      else if (action === 'msg') callbacks.onToggleMessageLog?.() ?? hud.toggleLeftPanel('msg')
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
