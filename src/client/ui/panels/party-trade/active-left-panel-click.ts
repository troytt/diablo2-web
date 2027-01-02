import type { ActiveLeftPanelCallbacks, WorldPanelsContext } from '../../world-panels-context.ts'
import { computeCursorItemGridPlacement, getInventoryLayout, type UiInventoryItem } from '../../inventory.ts'
import {
  isUseItemPanel,
  hitTestUseItemButton,
  hitTestUseItemSlot,
  isEligibleArtisanItem,
} from '../panel-layout-constants.ts'
import {
  resolveItemDropSoundId113c,
  type ItemDropSoundSource113c,
} from '../../../../common/audio/item-drop-sound-113c.ts'

/**
 * Handle mouse click on an active left-side dock panel (`merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`).
 */
export function handleActiveLeftPanelClickImpl(
  this: WorldPanelsContext,
  arg1: string | number,
  arg2: number,
  arg3?: number | ActiveLeftPanelCallbacks,
  isRightClick = false,
  _isShiftClick = false,
  callbacksArg?: ActiveLeftPanelCallbacks,
  _screenWidth?: number,
  _screenHeight?: number,
): boolean {
  const panel = typeof arg1 === 'string' ? (arg1 && arg1 !== 'none' ? arg1 : this._activePanel) : this._activePanel
  const mx = typeof arg1 === 'string' ? arg2 : arg1
  const my = typeof arg1 === 'string' ? (typeof arg3 === 'number' ? arg3 : 0) : arg2
  const callbacks = typeof arg1 === 'string' ? callbacksArg : typeof arg3 === 'object' ? arg3 : callbacksArg

  if (panel === 'hire') {
    return this.handleHireMercClick(mx, my, callbacks, this.viewportWidth, this.viewportHeight)
  }

  if (
    panel !== 'merc' &&
    panel !== 'hire' &&
    panel !== 'party' &&
    panel !== 'msg' &&
    panel !== 'trade' &&
    panel !== 'imbue' &&
    panel !== 'add_sockets' &&
    panel !== 'personalize' &&
    panel !== 'orifice'
  ) {
    return false
  }

  if (panel === 'merc') {
    const is640 = this.viewportWidth <= 640
    const mercLayout = getInventoryLayout('Hireling', is640 ? 0 : 1)
    const mOx = mercLayout.invLeft
    const mOy = mercLayout.invTop
    if (
      mx < mOx ||
      mx > mOx + mercLayout.invWidth ||
      my < mOy ||
      my > mOy + mercLayout.invHeight
    ) {
      return false
    }
    // D2Client.dll 0x6fb3bd90: Close button (`buysellbtn.dc6` frame 10/11 at `ox+272, oy+385`, hit-box `[ox+270..ox+302, oy+384..oy+416]`)
    if (mx >= mOx + 270 && mx <= mOx + 302 && my >= mOy + 384 && my <= mOy + 416) {
      // 1.13c semantics: press latches the depressed cell, the close fires on mouse-up
      // landing back on the button (`releaseCloseButton`).
      return this.latchCloseButton(
        'merc',
        'dock',
        (x, y) => x >= mOx + 270 && x <= mOx + 302 && y >= mOy + 384 && y <= mOy + 416,
        () => {
          this._activePanel = 'none'
          ;(callbacks?.onClose ?? this.onCloseActivePanel ?? this.onCloseNpcPanel)?.()
        },
      )
    }
    // D2Client.dll 0x6fb47be0 / inventory.txt Hireling / Hireling2 equipment slots (head=1, torso=3, rArm=4, lArm=5)
    const slots: ReadonlyArray<{ slot: number; x: number; y: number; w: number; h: number }> = [
      { slot: 1, x: mercLayout.slots.head.left, y: mercLayout.slots.head.top, w: mercLayout.slots.head.width, h: mercLayout.slots.head.height },
      { slot: 3, x: mercLayout.slots.torso.left, y: mercLayout.slots.torso.top, w: mercLayout.slots.torso.width, h: mercLayout.slots.torso.height },
      { slot: 4, x: mercLayout.slots.rArm.left, y: mercLayout.slots.rArm.top, w: mercLayout.slots.rArm.width, h: mercLayout.slots.rArm.height },
      { slot: 5, x: mercLayout.slots.lArm.left, y: mercLayout.slots.lArm.top, w: mercLayout.slots.lArm.width, h: mercLayout.slots.lArm.height },
    ]
    for (const s of slots) {
      if (mx >= s.x && mx <= s.x + s.w && my >= s.y && my <= s.y + s.h) {
        const hasCursorItem = Boolean(
          callbacks?.inventory?.cursorItem ?? this.activePlayerInventory?.cursorItem ?? this.cursorItem,
        )
        const m = this.merc
        const eq = m?.equipped ?? m?.equipment ?? this.mercEquipped
        const hasOffhand = Boolean(m?.shieldItem ?? m?.offhandItem ?? eq?.leftHand ?? eq?.weapon2)
        const hasWeapon = Boolean(m?.weaponItem ?? eq?.rightHand ?? eq?.weapon1)
        const resolvedSlot = !hasCursorItem && s.slot === 5 && !hasOffhand && hasWeapon ? 4 : s.slot
        ;(callbacks?.onMercItem ?? this.onMercEquipSlotClick ?? this.onMercItem)?.(resolvedSlot)
        return true
      }
    }
    return true
  }

  if (isUseItemPanel(panel)) {
    // D2Client.dll 0x6FB8ECB8: BOTH WM_LBUTTONDOWN (0x201) and WM_RBUTTONDOWN (0x204) bind to
    // InputUseItemClick (0x6FB50320), which marks clicks as handled while the window is open.
    // 400 ms click debounce (0x6FB5034C..0x6FB5035F): GetTickCount() - [0x6FBBB228] < 0x190 drops the
    // click (still handled); an accepted click restamps before anything else.
    const clickNowMs = performance.now()
    if (clickNowMs - this.itemAcceptClickStampMs < 0x190) return true
    this.itemAcceptClickStampMs = clickNowMs
    // State 3 (waiting for S2C 0x58): the handler skips the button latch (0x6FB50364..0x6FB5038E only
    // calls 0x6FB4F7B0 in states 1 and 2), the slot routine 0x6FB4F950 acts only in states 1 / 2, the
    // confirm 0x6FB4F830 only in state 2 and the close 0x6FB4FD70 returns at once (0x6FB4FD78).
    if (this.itemAcceptWaiting) return true
    const button = hitTestUseItemButton(mx, my)
    if (button === 1) {
      // Close button (0x6fb4fd70): plays UI sound 1, returns the placed item and closes the window.
      // 1.13c semantics (issue #927): mouse-down latches the depressed cell, the
      // close fires on mouse-up landing back on the button (`releaseCloseButton`).
      this.pressedUseItemButton = 1
      return this.latchCloseButton(
        'useitem-close',
        'viewport',
        (x, y) => hitTestUseItemButton(x, y) === 1,
        () => {
          this.pressedUseItemButton = null
          if (this.itemAcceptWaiting) return
          const closeCb = callbacks?.onClose ?? this.onCloseActivePanel ?? this.onCloseNpcPanel
          // D2Client.dll 0x6FB4FDD8: PlaySound(1, 0, 0, 0, 0) once on UseItem cancel.
          // When a close callback is wired, closeHoradricOrificeImpl / closeActiveNpcPanelImpl emits sound 1.
          if (!closeCb) {
            this.onPlayUiSound?.(1)
          }
          if (this.questRewardItem && callbacks?.inventory) {
            if (!callbacks.inventory.cursorItem) {
              callbacks.inventory.cursorItem = this.questRewardItem
            } else {
              callbacks.inventory.autoPlaceInGrid?.(this.questRewardItem)
            }
            this.questRewardItem = null
          }
          this.hoveredQuestRewardItem = null
          this._activePanel = 'none'
          closeCb?.()
        },
      )
    }
    if (button === 0) {
      // Confirm button (0x6fb4f830): only acts once an eligible item has been placed (state 2).
      // The press only latches the depressed cell (0x6FB4F7B0); the action runs on mouse-up over the
      // button, like the close button. The item and the window stay as they are: the binary goes to
      // state 3 and waits for S2C 0x58.
      this.pressedUseItemButton = 0
      return this.latchCloseButton(
        'useitem-confirm',
        'viewport',
        (x, y) => hitTestUseItemButton(x, y) === 0,
        () => {
          this.pressedUseItemButton = null
          if (this.itemAcceptWaiting) return
          const rewardItem = this.questRewardItem
          if (!rewardItem || !isEligibleArtisanItem(panel, rewardItem)) return
          const qItem = rewardItem as UiInventoryItem & { itemId?: number; serverId?: number }
          const rawId = qItem.serverId ?? qItem.itemId ?? qItem.id
          const itemId =
            typeof rawId === 'number' ? rawId : Number.parseInt(String(rawId ?? '').replace(/\D+/g, ''), 10)
          if (!Number.isFinite(itemId) || itemId <= 0) return
          const npcId = Number(
            this._npcMenu?.npcUnitId ?? this._npcMenu?.npcId ?? this.activeNpcId ?? this.vendorNpcId ?? 0,
          )
          const confirmCb =
            callbacks?.onConfirmQuestReward ?? this.onConfirmQuestRewardClick ?? this.onConfirmQuestReward
          if (confirmCb) {
            confirmCb(itemId, npcId)
          } else {
            this.onNpcEntityAction?.(0, npcId, itemId)
          }
        },
      )
    }
    if (hitTestUseItemSlot(mx, my)) {
      // Item drop/pick rect (0x6fb503ae..0x6fb503d2 -> 0x6fb4f950): cursor item must pass the NPC/orifice check.
      if (callbacks?.inventory?.cursorItem) {
        if (isEligibleArtisanItem(panel, callbacks.inventory.cursorItem)) {
          const placed = callbacks.inventory.cursorItem
          const prev = this.questRewardItem
          this.questRewardItem = placed
          callbacks.inventory.cursorItem = prev ?? null
          // D2Client.dll 0x6FB4F99F..0x6FB4F9A6: play item drop sound via 0x6FB31E40 on place.
          const dropSoundId = resolveItemDropSoundId113c(placed as unknown as ItemDropSoundSource113c)
          if (dropSoundId > 0) this.onPlayUiSound?.(dropSoundId)
        } else {
          // D2Client.dll 0x6fb50451: PlaySound(3, 0, 0, 0, 0) on ineligible item drop
          ;(callbacks?.onIneligibleItem ?? this.onIneligibleArtisanItem)?.()
        }
      } else if (this.questRewardItem && callbacks?.inventory) {
        callbacks.inventory.cursorItem = this.questRewardItem
        this.questRewardItem = null
        // D2Client.dll 0x6FB4F957..0x6FB4F9CF: PlaySound(1, 0, 0, 0, 0) on picking placed item back up.
        this.onPlayUiSound?.(1)
      }
      return true
    }
    return true
  }

  if (
    panel === 'trade' &&
    (this.trade?.pendingModal === 'wait' || this.trade?.pendingModal === 'request')
  ) {
    const modalHandled = this.handlePendingTradeModalClick(
      mx,
      my,
      callbacks?.onClickButton ?? this.onTradeButtonClick ?? this.onClickButton,
    )
    if (modalHandled || !this.trade?.active) {
      return modalHandled
    }
  }

  if (panel === 'msg') {
    // D2Client.dll 0x6fb2c770 (`MSG_OpenMessageLog`) + 0x6fb53560 (`D2Dialog_OnLButtonDown`) + 0x6fb17c10 (`D2TextSlid_OnLButtonDown`):
    // Full-viewport stone dialog at `[5, 30, viewportWidth - 20, viewportHeight - 130]`.
    const frameX = 5
    const frameY = 30
    const frameW = Math.max(320, this.viewportWidth - 20)
    const frameH = Math.max(240, this.viewportHeight - 130)
    if (mx < frameX || mx > frameX + frameW || my < frameY || my > frameY + frameH) {
      return false
    }
    this.lastMouse = { x: mx, y: my }
    const boxX = 5
    const boxY = 65
    const boxW = frameW
    const boxH = Math.max(160, this.viewportHeight - 200)
    const sliderX = boxX + boxW - 18
    const sliderTopY = boxY + 3
    const trackSegments = Math.max(1, Math.floor((boxH - 16) / 12) - 1)
    const downArrowY = sliderTopY + 12 + trackSegments * 12

    // Scrollbar Up / Down / Track click (`0x6fb17a40..0x6fb17aa7`)
    if (mx >= sliderX - 6 && mx <= sliderX + 18 && my >= boxY && my <= boxY + boxH) {
      if (my <= sliderTopY + 14) {
        this.messageLogPressedArrow = 'up'
        this.messageLogRepeatCounter = 0
        this.scrollMessageLog(1)
      } else if (my >= downArrowY - 2) {
        this.messageLogPressedArrow = 'down'
        this.messageLogRepeatCounter = 0
        this.scrollMessageLog(-1)
      } else if (my < boxY + boxH / 2) {
        this.messageLogPressedArrow = null
        this.scrollMessageLog(5)
      } else {
        this.messageLogPressedArrow = null
        this.scrollMessageLog(-5)
      }
      return true
    }

    // Bottom selectable Line 1: "Close" (`0x1030`) at baseline `y = viewportHeight - 114` (`0x6fb2c801..0x6fb2c82c`)
    const closeBaselineY = frameY + 21 + (this.viewportHeight - 165)
    if (
      mx >= frameX + 15 &&
      mx <= frameX + frameW - 15 &&
      my >= closeBaselineY - 18 &&
      my <= frameY + frameH
    ) {
      this._activePanel = 'none'
      this.messageLogCloseHovered = false
      this.messageLogPressedArrow = null
      this.messageLogRepeatCounter = 0
      ;(callbacks?.onClose ?? this.onCloseActivePanel ?? this.onCloseNpcPanel)?.()
      return true
    }

    if (this.messageLogSelectable && my >= boxY + 9 && my < boxY + boxH - 8) {
      const rowStep = 14 + this.messageLogEntrySpacing
      const relRow = Math.floor((my - (boxY + 9)) / Math.max(1, rowStep))
      if (relRow >= 0 && relRow < this.messageLogEntries.length) {
        this.messageLogSelectedIndex = relRow
      }
    }

    return true
  }

  const ox = this.viewportWidth <= 640 ? 0 : 80
  const oy = this.viewportWidth <= 640 ? 0 : 60
  const pw = 320
  const ph = 432
  if (mx < ox || mx > ox + pw || my < oy || my > oy + ph) {
    return false
  }

  if (panel === 'party') {
    return this.handlePartyPanelClick(mx, my, ox, oy, callbacks)
  }

  // Close [X] button in top-right corner of the panel, or bottom-left/bottom-right on non-trade panels
  const isTopRightX = panel !== 'trade' && mx >= ox + pw - 28 && mx <= ox + pw - 8 && my >= oy + 8 && my <= oy + 28
  const isBottomX =
    panel !== 'trade' &&
    my >= oy + 380 &&
    my <= oy + 422 &&
    (mx >= ox + 260 || mx <= ox + 58)
  if (isTopRightX || isBottomX) {
    // 1.13c semantics: press latches the depressed cell, the close fires on mouse-up
    // landing back on the same top-right / bottom X region.
    return this.latchCloseButton(
      'active',
      'dock',
      (x, y) =>
        (x >= ox + pw - 28 && x <= ox + pw - 8 && y >= oy + 8 && y <= oy + 28) ||
        (y >= oy + 380 && y <= oy + 422 && (x >= ox + 260 || x <= ox + 58)),
      () => {
        if (this.questRewardItem && callbacks?.inventory) {
          if (!callbacks.inventory.cursorItem) {
            callbacks.inventory.cursorItem = this.questRewardItem
          } else {
            callbacks.inventory.autoPlaceInGrid?.(this.questRewardItem)
          }
          this.questRewardItem = null
        }
        this._activePanel = 'none'
        ;(callbacks?.onClose ?? this.onCloseActivePanel ?? this.onCloseNpcPanel)?.()
      },
    )
  }
  if (panel === 'trade') {
    const fireTradeBtn = callbacks?.onClickButton ?? this.onTradeButtonClick ?? this.onClickButton

    // 1. Self Gold Coin button + Gold display box (D2Client.dll 0x6fb0a8a0: relX 135..301, relY 220..248)
    if (mx >= ox + 135 && mx <= ox + 301 && my >= oy + 220 && my <= oy + 248) {
      if (callbacks?.onOpenTradeGoldDialog) {
        callbacks.onOpenTradeGoldDialog()
      } else {
        const goldOffer = Number(this.trade?.selfGold ?? this.trade?.myGold ?? 0) || 0
        fireTradeBtn?.(0x08, goldOffer)
      }
      return true
    }

    // 2. Self Accept checkmark button (`buysellbtn.dc6` frame 16/17 at ox + 223, oy + 384, 32x32; hit-box relX 221..255, relY 383..417)
    if (mx >= ox + 221 && mx <= ox + 255 && my >= oy + 383 && my <= oy + 417) {
      if (this.trade?.acceptDisabled) {
        return true
      }
      const accepted = Boolean(this.trade?.selfAccepted ?? this.trade?.myAccepted)
      if (this.trade) {
        this.trade.selfAccepted = !accepted
        this.trade.myAccepted = !accepted
      }
      // D2Client.dll 0x6FB09600: pass offered selfGold as u32 complement (packed into hi16/lo16) on Accept (0x04)
      const selfGold = Number(this.trade?.selfGold ?? this.trade?.myGold ?? 0) >>> 0
      fireTradeBtn?.(accepted ? 0x07 : 0x04, accepted ? 0 : selfGold)
      return true
    }

    // 3. Cancel [X] button (`buysellbtn.dc6` frame 10/11 at ox + 275, oy + 384, 32x32; hit-box relX 273..307, relY 383..417, plus legacy relX 260..312, relY 380..408)
    if (
      (mx >= ox + 273 && mx <= ox + 307 && my >= oy + 383 && my <= oy + 417) ||
      (mx >= ox + 260 && mx <= ox + 312 && my >= oy + 380 && my <= oy + 408) ||
      (mx >= ox + pw - 28 && mx <= ox + pw - 8 && my >= oy + 8 && my <= oy + 28)
    ) {
      fireTradeBtn?.(0x02, 0)
      return true
    }

    // 4. Self 10x4 trade grid (`trade.dc6`: ox + 18, oy + 252, 290x116; plus legacy 100, 315, 290x116)
    const inAuthSelfGrid =
      mx >= ox + 18 && mx < ox + 18 + 290 && my >= oy + 252 && my < oy + 252 + 116
    const inLegacySelfGrid = mx >= 100 && mx < 100 + 290 && my >= 315 && my < 315 + 116
    if (inAuthSelfGrid || inLegacySelfGrid) {
      const gridOriginX = inAuthSelfGrid ? ox + 18 : 100
      const gridOriginY = inAuthSelfGrid ? oy + 252 : 315
      const selfItems = this.trade?.selfItems ?? this.trade?.myItems ?? []
      const cursor = callbacks?.inventory?.cursorItem ?? this.activePlayerInventory?.cursorItem ?? null
      if (cursor && !isRightClick) {
        const placements = selfItems.map((it) => ({
          item: it,
          col: Number(it.gridX ?? it.col ?? 0),
          row: Number(it.gridY ?? it.row ?? 0),
        }))
        const placement = computeCursorItemGridPlacement(
          mx,
          my,
          { x: gridOriginX, y: gridOriginY, cols: 10, rows: 4, cellPx: 29 },
          cursor,
          placements,
        )
        if (!placement.inBounds || placement.overlaps.length > 1) {
          return true
        }
        ;(callbacks?.onTradeGridClick ?? this.onTradeGridClick)?.(
          placement.col,
          placement.row,
          placement.overlaps[0]?.item ?? null,
          false,
        )
        return true
      }
      const col = Math.max(0, Math.min(9, Math.floor((mx - gridOriginX) / 29)))
      const row = Math.max(0, Math.min(3, Math.floor((my - gridOriginY) / 29)))
      const hitItem =
        selfItems.find((it) => {
          const gx = Number(it.gridX ?? it.col ?? 0)
          const gy = Number(it.gridY ?? it.row ?? 0)
          const gw = Math.max(1, Number(it.invWidth ?? it.w ?? 1))
          const gh = Math.max(1, Number(it.invHeight ?? it.h ?? 1))
          return col >= gx && col < gx + gw && row >= gy && row < gy + gh
        }) ?? null
      ;(callbacks?.onTradeGridClick ?? this.onTradeGridClick)?.(col, row, hitItem, isRightClick)
      return true
    }

    return true
  }

  return true
}
