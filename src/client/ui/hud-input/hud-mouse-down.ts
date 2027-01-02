/**
 * HUD mouse press routing across modals, portraits, control bar, and left/right dock panels.
 */

import { isAutoBeltablePotion } from '../belt.ts'
import type { HudCommandSink, HudContext } from '../hud-context.ts'
import { serverItemIdOf } from '../hud-helpers.ts'
import {
  canFeedOrEquipCursorItemOnMerc113c,
  computeSelectedItemActionBar,
  hudMouseDownShiftMap,
  resolveTouchHudContext,
} from './hud-input-shared.ts'
import {
  executeTouchContextAction,
  handleCompactD2rHudClick,
  handleTouchTapToInspect,
} from './hud-touch-input.ts'
import { toControlBarLocal, toLeftDockLocal, toRightDockLocal } from '../hud-viewport-layout.ts'
import {
  INV_GRID_ORIGIN,
  WEAPON_SWAP_TABS_BOUNDS,
  canPlayerUseUiItem,
  isUsableRightClickItem,
  type UiInventoryItem,
} from '../inventory.ts'
import { isUseItemPanel } from '../panels/panel-layout-constants.ts'
import { MOUSE_JOYSTICK_POINTER_ID, hitTestTouchActionBar, triggerMobileHaptic } from '../touch-controls.ts'
import { hirelingPassesItemClassRestriction113c } from '../../../common/items/hireling-equip-preview-113c.ts'
import { getEffectiveItemReqClass } from '../../../common/items/item-bridge.ts'

export function handleHudMouseDown(
  hud: HudContext,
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
  if (hud.isDead || Boolean(hud.worldPanels.isDead)) {
    e.preventDefault?.()
    e.stopPropagation?.()
    hud.triggerResurrect()
    return
  }
  if (hud.goldDialog) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) hud.handleGoldDialogClick(pt.x, pt.y)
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
            if (typeof hud.worldPanels.onHireMercClick === 'function') {
              hud.worldPanels.onHireMercClick(npcId, mercId)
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
    typeof hud.worldPanels.handlePendingTradeModalClick === 'function'
  ) {
    e.preventDefault()
    e.stopPropagation()
    if (e.button === 0) {
      const modalHandled = hud.worldPanels.handlePendingTradeModalClick(
        pt.x,
        pt.y,
        (buttonId: number, complement = 0) => {
          if (typeof hud.worldPanels.onTradeButtonClick === 'function') {
            hud.worldPanels.onTradeButtonClick(buttonId, complement)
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
  const callbacks = hud.callbacks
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

  const requireSink = (action: string): HudCommandSink => hud.requireSink(action)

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
            hud.onMercSpeech?.(check.speechId)
          }
          return
        }
      }
      const dispatchMercItem =
        hud.onMercEquipSlotClick ??
        hud.worldPanels.onMercEquipSlotClick ??
        hud.worldPanels.onMercItem ??
        ((slot: number) => hud.commandSink?.mercItem?.(slot))
      dispatchMercItem(0)
      hud.syncPublishedState()
    }
    return
  }

  hud.syncResolutionMode()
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
          hud.playCantCarrySound?.()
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
          hud.playCantCarrySound?.()
          return
        }
      }
      if (hud.commandSink) {
        const sink = hud.commandSink
        const slotIndex = beltHit.row * 4 + beltHit.col
        const cursor = hud.inventory.cursorItem
        if (cursor) {
          const cursorId = serverItemIdOf(cursor)
          hud.playItemDropUiSound(cursor)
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
          if (typeof hud.worldPanels.onHireMercClick === 'function') {
            hud.worldPanels.onHireMercClick(npcId, mercId)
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
      if (typeof hud.worldPanels.handleActiveLeftPanelClick === 'function') {
        const handled = hud.worldPanels.handleActiveLeftPanelClick(
          dockKind,
          clickX,
          clickY,
          e.button === 2,
          e.shiftKey,
          {
            onClose: () => {
              if (isUseItemPanel(dockKind) && Boolean(hud.worldPanels.itemAcceptWaiting)) {
                return
              }
              hud.leftPanel = 'none'
              hud.worldPanels.activePanel = 'none'
              hud.leaveLeftPanel(dockKind)
            },
            onMercItem: (slot: number) => {
              if (typeof hud.worldPanels.onMercEquipSlotClick === 'function') {
                hud.worldPanels.onMercEquipSlotClick(slot)
              } else {
                hud.commandSink?.mercItem?.(slot)
              }
            },
            onHireMerc: (npcId: number, mercId: number) => {
              if (typeof hud.worldPanels.onHireMercClick === 'function') {
                hud.worldPanels.onHireMercClick(npcId, mercId)
              } else {
                hud.commandSink?.hireMerc?.(npcId, mercId)
              }
              hud.leftPanel = 'none'
              hud.worldPanels.activePanel = 'none'
            },
            onPartyAction: (action: number, targetPlayerId: number) => {
              if (typeof hud.worldPanels.onPartyActionClick === 'function') {
                hud.worldPanels.onPartyActionClick(action, targetPlayerId)
              } else if (typeof hud.onPartyActionClick === 'function') {
                hud.onPartyActionClick(action, targetPlayerId)
              } else {
                hud.commandSink?.partyAction?.(action, targetPlayerId)
              }
            },
            onSetHostile: (targetPlayerId: number, hostile: boolean, button?: number) => {
              if (typeof hud.worldPanels.onHostileToggleClick === 'function') {
                hud.worldPanels.onHostileToggleClick(targetPlayerId, hostile, button)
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
              if (typeof hud.worldPanels.onTradeButtonClick === 'function') {
                hud.worldPanels.onTradeButtonClick(buttonId, complement)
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
              hitItem: UiInventoryItem | null = null,
              isRightClick = false,
            ) => {
              if (typeof hud.worldPanels.onTradeGridClick === 'function') {
                hud.worldPanels.onTradeGridClick(col, row, hitItem, isRightClick)
              } else {
                hud.forwardGridClick(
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
              if (typeof hud.worldPanels.onConfirmQuestRewardClick === 'function') {
                hud.worldPanels.onConfirmQuestRewardClick(itemId, npcId)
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
      hud.worldPanels.handleLeftDockClick(dockKind, dockClickX, dockClickY, {
        viewportWidth: hud.viewportProfile.width,
        viewportHeight: hud.viewportProfile.height,
        viewportAnchorX: pt.x,
        viewportAnchorY: pt.y,
        onClose: () => {
          hud.leftPanel = 'none'
          hud.worldPanels.activePanel = 'none'
          hud.leaveLeftPanel(dockKind)
        },
        onPartyAction: (action: number, targetPlayerId: number) => {
          if (typeof hud.worldPanels.onPartyActionClick === 'function') {
            hud.worldPanels.onPartyActionClick(action, targetPlayerId)
          } else if (typeof hud.onPartyActionClick === 'function') {
            hud.onPartyActionClick(action, targetPlayerId)
          } else {
            hud.commandSink?.partyAction?.(action, targetPlayerId)
          }
        },
        onSetHostile: (targetPlayerId: number, hostile: boolean, button?: number) => {
          if (typeof hud.worldPanels.onHostileToggleClick === 'function') {
            hud.worldPanels.onHostileToggleClick(targetPlayerId, hostile, button)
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
                hud.forwardGridClick(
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
            hud.playCantCarrySound?.()
          }
          hud.syncPublishedState()
          return
        }
      }

      if (
        hud.leftPanel === 'vendor' &&
        !hud.inventory.isIdentifyMode() &&
        hud.pendingIdentifyScrollId === null &&
        hud.handleVendorInventoryClick(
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
        hud.forwardInventoryPanelClick(rightPt.x, rightPt.y, e.button === 2, Boolean(e.shiftKey))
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
            hud.playItemUseUiSound(item)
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
        if (isUseItemPanel(hud.leftPanel) && Boolean(hud.worldPanels.itemAcceptWaiting)) {
          hud.inventory.visible = true
          hud.rightPanel = 'inv'
        } else {
          hud.rightPanel = 'none'
          if (isUseItemPanel(hud.leftPanel)) {
            const prevLeft = hud.leftPanel
            hud.leftPanel = 'none'
            hud.worldPanels.activePanel = 'none'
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
          (skillId, count) => hud.handleSkillAllocated(skillId, count),
          Boolean(e.shiftKey),
        )
        if (!hud.skillTree.visible) hud.rightPanel = 'none'
        hud.syncPublishedState()
      }
      return
    }
  }
}
