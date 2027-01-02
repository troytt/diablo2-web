import type { WorldPanelsContext } from '../../world-panels-context.ts'
import {
  canSocketUiItem,
  computeCursorItemGridPlacement,
  isScrollForTome,
  isUiItemUnidentified,
  isUsableRightClickItem,
  type InventoryPanel,
  type UiInventoryItem,
} from '../../inventory.ts'
import { hitTestQuestActTab113c } from '../../../world/quest-log-state.ts'
import {
  type LeftDockPanelKind,
  WAYPOINT_TAB_SWITCH_SOUND_ID_113C,
  WAYPOINT_BUTTON_CLICK_SOUND_ID_113C,
  WAYPOINT_CLOSE_BTN_BOUNDS_113C,
  hitTestWaypointActTab113c,
  isInsideWaypointRowHit113c,
  hitTestQuestSlot113c,
  getStashGridOrigin113c,
  getStashGoldBtnHit113c,
  STASH_DEPOSIT_ALL_BTN,
  CUBE_GRID_ORIGIN,
  VENDOR_GRID_ORIGIN,
  VENDOR_BUTTON_TABLE_X,
  VENDOR_BUTTON_HIT_Y_MIN,
  VENDOR_BUTTON_HIT_Y_MAX,
  VENDOR_BUTTON_HIT_W,
  resolveVendorButtonLayout,
  VENDOR_TABS,
} from '../panel-layout-constants.ts'
import { getActQuests, getActWaypoints, getWaypointRowOffsetY } from '../quest-waypoint-data.ts'
import { VENDOR_BUTTON_PRESS_SOUND_ID, isInsideRelRect } from './left-dock-shared.ts'

export function handleLeftDockClickImpl(
  this: WorldPanelsContext,
  kind: Exclude<LeftDockPanelKind, 'none' | 'char'>,
  logicalX: number,
  logicalY: number,
  callbacksOrOx?:
    | {
        onClose?: () => void
        onWaypointTeleport?:
          | ((act: number, slug: string, levelId: number) => void)
          | ((levelId: number) => void)
        onOpenCube?: () => void
        onCastTownPortal?: (source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void
        inventory?: InventoryPanel
        isShiftClick?: boolean
        isRightClick?: boolean
        /**
         * Server-authoritative mode: the cube Transmute button only requests `ClickButton 0x18`; no local recipe run.
         */
        onTransmute?: () => void
        /**
         * Server-authoritative mode: stash / cube grid clicks are forwarded (pick-up / place / use) and never move
         * items locally. The containers are rebuilt from `ClientWorld` when the server answers.
         */
        onContainerGridClick?: (
          container: 'stash' | 'cube',
          col: number,
          row: number,
          hitItem: UiInventoryItem | null,
          isRightClick: boolean,
        ) => void
        /** Server-authoritative quick-transfer from stash/cube to inventory (`C2S 0x19` + `0x18`). */
        onQuickTransferToInventory?: (
          item: UiInventoryItem,
          targetCol: number,
          targetRow: number,
        ) => void
        /** Stash gold coin button: open the withdraw gold dialog. */
        onStashGoldButton?: () => void
        onStashDepositAll?: () => void
        /** Vendor grid click on a store item (buy / gamble). `shiftFill`: Shift held (0x32 shift-fill flag). */
        onVendorBuy?: (item: UiInventoryItem, shiftFill: boolean) => void
        /** Vendor grid click while holding a cursor item: sell it (0x33). */
        onVendorSell?: (item: UiInventoryItem) => void
        /** Repair All button (0x35 with field4 = 0x80000000). */
        onVendorRepairAll?: () => void
        /** 1.13c UI sound (Sounds.txt row index), e.g. the vendor button press sound (D2Client 0x6fb4c339). */
        onPlayUiSound?: (soundId: number) => void
        /** Mercenary Screen equipment slot callback (`C2S 0x61`). */
        onMercItem?: ((slot: number) => void) | undefined
        /** Party Screen action callback (`C2S 0x5E`). */
        onPartyAction?: (action: number, targetPlayerId: number) => void
        /** Party Screen hostile / loot permission callback (`C2S 0x5D`). */
        onSetHostile?: (targetPlayerId: number, hostile: boolean, button?: number) => void
        /** Current viewport dimensions & pointer coordinates for widescreen RecipeScroll / confirm modal anchoring. */
        viewportWidth?: number | undefined
        viewportHeight?: number | undefined
        viewportAnchorX?: number | undefined
        viewportAnchorY?: number | undefined
      }
    | number,
  explicitOy?: number,
): boolean {
  const rawCallbacks =
    typeof callbacksOrOx === 'object' && callbacksOrOx !== null ? callbacksOrOx : {}
  const onClose = rawCallbacks.onClose ?? (() => this.onDefaultClose?.())
  // D2Client.dll 0x6FB47910..0x6FB4799B (UI 0x25 RecipeScroll): no close button exists (0x6FB3E770);
  // any left-click in the left half above the HUD bar (`0 <= x <= screenW/2 && 0 <= y <= screenH - 49`)
  // dismisses it (must execute BEFORE the 400 px dock clamp on widescreen viewports).
  if (kind === 'recipescroll') {
    if (rawCallbacks.isRightClick) return false
    const vpW = rawCallbacks.viewportWidth ?? this.viewportWidth
    const vpH = rawCallbacks.viewportHeight ?? this.viewportHeight
    const leftHalfMaxX = Math.floor(Math.max(800, vpW) / 2)
    const aboveHudMaxY = Math.max(480, vpH) - 49
    if (logicalX >= 0 && logicalX <= leftHalfMaxX && logicalY >= 0 && logicalY <= aboveHudMaxY) {
      onClose()
      return true
    }
    return false
  }
  if (logicalX > 400) return false
  const ox = typeof callbacksOrOx === 'number' ? callbacksOrOx : 80
  const oy = typeof explicitOy === 'number' ? explicitOy : 60
  const callbacks = {
    ...rawCallbacks,
    onClose,
    onWaypointTeleport: (act: number, slug: string, levelId: number) => {
      const fn = rawCallbacks.onWaypointTeleport
      if (fn) {
        if (fn.length === 1) {
          ;(fn as (dest: number) => void)(levelId)
        } else {
          ;(fn as (a: number, s: string, l: number) => void)(act, slug, levelId)
        }
      } else {
        this.onDefaultWaypointTeleport?.(act, slug, levelId)
      }
    },
  }

  if (kind === 'merc' || kind === 'party') {
    return this.handleActiveLeftPanelClick(
      kind,
      logicalX,
      logicalY,
      Boolean(callbacks.isRightClick),
      Boolean(callbacks.isShiftClick),
      {
        onClose: callbacks.onClose,
        onMercItem: callbacks.onMercItem,
        onPartyAction: callbacks.onPartyAction,
        onSetHostile: callbacks.onSetHostile,
        inventory: callbacks.inventory,
      },
    )
  }

  const isCloseBtnX =
    kind === 'quest' || kind === 'waypoint' || kind === 'barkscroll'
      ? logicalX >= ox + 260
      : logicalX >= ox + 260 || logicalX <= ox + 58
  if (
    kind !== 'vendor' &&
    kind !== 'quest' &&
    kind !== 'waypoint' &&
    logicalY >= oy + 380 &&
    logicalY <= oy + 426 &&
    isCloseBtnX
  ) {
    // 1.13c semantics: press latches the depressed X, the close fires on mouse-up
    // landing back on the same bottom-left / bottom-right region.
    const onRightX = logicalX >= ox + 260
    return this.latchCloseButton(
      kind,
      'dock',
      (x, y) =>
        y >= oy + 380 &&
        y <= oy + 426 &&
        (onRightX ? x >= ox + 260 : x <= ox + 58),
      () => {
        this.vendorTradeState = 'idle'
        this.pressedMomentarySlot = null
        this.pressedCubeButton = null
        callbacks.onClose()
      },
    )
  }

  if (kind === 'quest') {
    // D2Client.dll 0x6FACDE51..0x6FACDE5D: bSpeaking ([0x6FBD23F3]) swallows all Quest Log clicks.
    if (this.questSpeaking) return true
    const relX = logicalX - ox
    const relY = logicalY - oy
    // 1. Act Tabs (`0x6FACCA60`: relY 0..27, relX 0..319, stride 64 exp / 80 classic, inclusive upper bound).
    const hitTab = hitTestQuestActTab113c(relX, relY, this.gameExpansion)
    if (hitTab !== -1 && hitTab < 5) {
      const prevAct0 = this.selectedActTab - 1
      if (hitTab === prevAct0) return true
      if (hitTab === 4 && !this.gameExpansion) return true // 0x6FACDE98: reject Act V in Classic
      // 0x6FACDEA1: flush displayState==0 quests on the leaving tab via C2S 0x58.
      this.onFlushQuestAnimations?.(prevAct0)
      // 0x6FACDEA8: clamp target act down to highest unlocked act (`0x6FACCCD0`) and clear anim timers.
      const clampedAct1 = this.clampQuestActTab113c(hitTab + 1)
      this.resetQuestAnimTimers()
      this.selectedActTab = clampedAct1
      this.selectedQuestIdx = this.onQuestActTabSelected ? this.onQuestActTabSelected(clampedAct1 - 1) : -1
      // 0x6FACDEBB -> 0x6FACC830: clear pressed latches.
      this.cancelCloseButton()
      return true
    }
    // 2. Quest Icons (`0x6FACC7A0` -> `0x6FACDEFC..0x6FACDF0E`): latch pressed slot & play sound 4; commit on mouse-up (`0x6FACEE17..0x6FACEE35`).
    const actQuests = getActQuests(this.selectedActTab)
    const slot = hitTestQuestSlot113c(relX, relY, actQuests.length)
    if (slot >= 0) {
      const q = actQuests[slot]!
      if (this.getQuestStatus(q) !== 'locked') {
        this.pressedQuestSlot = slot
        ;(callbacks.onPlayUiSound ?? this.onPlayUiSound)?.(4)
        this.pendingCloseRelease = {
          space: 'dock',
          contains: (x, y) => hitTestQuestSlot113c(x - ox, y - oy, getActQuests(this.selectedActTab).length) === slot,
          fire: () => {
            this.selectedQuestIdx = slot
            this.onQuestSlotSelected?.(this.selectedActTab - 1, slot)
          },
        }
      }
      return true
    }
    // 3. Close button (`0x6FACC770`: relX 0x116..0x139 = 278..313, relY 0x188..0x1A9 = 392..425 inclusive; sound 4).
    if (relX >= 278 && relX <= 313 && relY >= 392 && relY <= 425) {
      ;(callbacks.onPlayUiSound ?? this.onPlayUiSound)?.(4)
      return this.latchCloseButton(
        'quest',
        'dock',
        (x, y) => x >= ox + 278 && x <= ox + 313 && y >= oy + 392 && y <= oy + 425,
        () => {
          this.pressedQuestButton = null
          callbacks.onClose()
        },
      )
    }
    // 4. Replay Speech button (`0x6FACC800`: relX 230..259, relY 391..423 inclusive; latch & fire on mouse-up `0x6FACEE3C..0x6FACEE59`; sound 4).
    if (relX >= 230 && relX <= 259 && relY >= 391 && relY <= 423) {
      this.pressedQuestButton = 'speech'
      ;(callbacks.onPlayUiSound ?? this.onPlayUiSound)?.(4)
      this.pendingCloseRelease = {
        space: 'dock',
        contains: (x, y) => x >= ox + 230 && x <= ox + 259 && y >= oy + 391 && y <= oy + 423,
        fire: () => {
          const qs = getActQuests(this.selectedActTab)
          const selectedQuest = this.selectedQuestIdx >= 0 ? qs[this.selectedQuestIdx] : undefined
          if (selectedQuest && this.getQuestStatus(selectedQuest) !== 'locked') {
            const speechKey = this.getQuestSpeechKey(selectedQuest)
            if (speechKey) {
              this.onReplayQuestSpeech?.(speechKey)
            }
          }
        },
      }
      return true
    }
  }

  // Waypoint panel (`D2Client.dll 0x6FB5A4E0..0x6FB5A60B`, `0x6FB5A290`, `0x6FB5A240`, `0x6FB5A310`):
  if (kind === 'waypoint') {
    const relX = logicalX - ox
    const relY = logicalY - oy
    const playSound = callbacks.onPlayUiSound ?? this.onPlayUiSound

    // 1. Act tabs (`0x6FB5A290`: `0 <= relY <= 30`, `0 <= relX <= 320`, 5x64px Exp / 4x80px Classic).
    // Plays `Sounds.txt` #6 (`cursor_switch`, `0x6FB5A54D`) only when switching to a different tab.
    const hitTab = hitTestWaypointActTab113c(relX, relY, this.gameExpansion)
    if (hitTab !== -1) {
      const visibleCount = this.visibleActTabCount()
      if (hitTab < visibleCount) {
        if (hitTab + 1 !== this.selectedActTab) {
          playSound?.(WAYPOINT_TAB_SWITCH_SOUND_ID_113C)
        }
        this.selectedActTab = hitTab + 1
      }
      return true
    }

    // 2. Close button (`0x6FB5A579..0x6FB5A5A1`: inclusive `[273, 308] x [387, 420]`, sound #4 `0x6FB5A5C3`).
    if (isInsideRelRect(relX, relY, WAYPOINT_CLOSE_BTN_BOUNDS_113C)) {
      playSound?.(WAYPOINT_BUTTON_CLICK_SOUND_ID_113C)
      return this.latchCloseButton(
        'waypoint',
        'dock',
        (x, y) => isInsideRelRect(x - ox, y - oy, WAYPOINT_CLOSE_BTN_BOUNDS_113C),
        () => {
          this.vendorTradeState = 'idle'
          this.pressedMomentarySlot = null
          this.pressedCubeButton = null
          callbacks.onClose()
        },
      )
    }

    // 3. Waypoint rows (`0x6FB5A240`: strict `(17, 297) x (rowY, rowY + 30)`, sound #4 `0x6FB5A5C3` on unlocked non-current row).
    const list = getActWaypoints(this.selectedActTab)
    for (let i = 0; i < list.length; i++) {
      const rowY = getWaypointRowOffsetY(i)
      if (isInsideWaypointRowHit113c(relX, relY, rowY)) {
        const wp = list[i]!
        if (!this.isWaypointUnlocked(wp)) return true
        if (this.isCurrentWaypoint(wp)) return true
        playSound?.(WAYPOINT_BUTTON_CLICK_SOUND_ID_113C)
        this.pressedWaypointIdx = i
        const act = wp.act
        const slug = wp.slug
        const levelId = wp.levelId
        this.pendingWaypointRelease = {
          contains: (x, y) => isInsideWaypointRowHit113c(x - ox, y - oy, getWaypointRowOffsetY(i)),
          fire: () => {
            callbacks.onWaypointTeleport(act, slug, levelId)
            callbacks.onClose()
          },
        }
        return true
      }
    }
  } else if (kind === 'cube') {
    // 1. Transmute button (`D2Client.dll` 0x6fb3b600: `relX ∈ [144, 184], relY ∈ [257, 297]`, drawn at `ox + 144, oy + 260, 32x32`)
    if (this.hitTestCubeButton(logicalX, logicalY) === 'transmute') {
      if (!callbacks.isRightClick) {
        this.pressedCubeButton = 'transmute'
        if (callbacks.onTransmute) {
          callbacks.onTransmute()
        } else {
          this.cubeTransmuteCount += 1
          this.transmuteCube()
        }
      }
      return true
    }

    // 2. Horadric Cube 3x4 Grid (`CUBE_GRID_ORIGIN`)
    if (
      logicalX >= CUBE_GRID_ORIGIN.x &&
      logicalX < CUBE_GRID_ORIGIN.x + CUBE_GRID_ORIGIN.cols * CUBE_GRID_ORIGIN.cellPx &&
      logicalY >= CUBE_GRID_ORIGIN.y &&
      logicalY < CUBE_GRID_ORIGIN.y + CUBE_GRID_ORIGIN.rows * CUBE_GRID_ORIGIN.cellPx
    ) {
      const col = Math.floor((logicalX - CUBE_GRID_ORIGIN.x) / CUBE_GRID_ORIGIN.cellPx)
      const row = Math.floor((logicalY - CUBE_GRID_ORIGIN.y) / CUBE_GRID_ORIGIN.cellPx)
      const hit = this.cubeItems.find(
        p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )
      const inv = callbacks.inventory ?? this.activePlayerInventory ?? undefined
      const heldCursor = inv?.cursorItem ?? null
      const isIdentify = Boolean(inv?.isIdentifyMode())

      if (
        ((callbacks.isShiftClick && !callbacks.isRightClick) ||
          (callbacks.isRightClick && hit && !isUsableRightClickItem(hit.item.code))) &&
        !heldCursor &&
        !isIdentify &&
        inv
      ) {
        if (hit && this.quickTransferFromCube(hit.item, inv)) {
          const placed = inv.gridItems[inv.gridItems.length - 1]
          if (placed && callbacks.onQuickTransferToInventory) {
            callbacks.onQuickTransferToInventory(hit.item, placed.col, placed.row)
          }
        }
        return true
      }

      if (callbacks.onContainerGridClick) {
        if (heldCursor && !callbacks.isRightClick && !isIdentify) {
          const cursorCode = (heldCursor.code ?? '').trim().toLowerCase()
          if (cursorCode === 'box' || cursorCode === 'cube') {
            return true
          }
          const placement = computeCursorItemGridPlacement(
            logicalX,
            logicalY,
            CUBE_GRID_ORIGIN,
            heldCursor,
            this.cubeItems,
          )
          if (
            placement.directHit &&
            (isScrollForTome(heldCursor.code, placement.directHit.item.code) ||
              canSocketUiItem(heldCursor, placement.directHit.item))
          ) {
            callbacks.onContainerGridClick(
              'cube',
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
          callbacks.onContainerGridClick(
            'cube',
            placement.col,
            placement.row,
            placement.overlaps[0]?.item ?? null,
            false,
          )
          return true
        }
        callbacks.onContainerGridClick('cube', col, row, hit?.item ?? null, callbacks.isRightClick === true)
        return true
      }

      if (callbacks.inventory?.isIdentifyMode()) {
        if (callbacks.isRightClick) {
          callbacks.inventory.cancelIdentifyMode()
        } else if (hit && isUiItemUnidentified(hit.item)) {
          callbacks.inventory.applyIdentifyToItem(hit.item, {
            stashItems: this.stashItems,
            cubeItems: this.cubeItems,
          })
        } else {
          callbacks.inventory.cancelIdentifyMode()
        }
        return true
      }

      if (callbacks.isRightClick && callbacks.inventory) {
        if (hit && isUsableRightClickItem(hit.item.code)) {
          callbacks.inventory.usePlacedItemByRightClick(hit, 'cube', this.cubeItems, {
            onOpenCube: () => callbacks.onOpenCube?.(),
            onCastTownPortal: (source, item) => callbacks.onCastTownPortal?.(source, item),
          })
          return true
        }
        if (hit) {
          this.quickTransferFromCube(hit.item, callbacks.inventory)
        }
        return true
      }

      if (callbacks.isShiftClick && callbacks.inventory) {
        if (hit) {
          this.quickTransferFromCube(hit.item, callbacks.inventory)
        }
        return true
      }

      if (callbacks.inventory) {
        let targetCol = col
        let targetRow = row
        if (heldCursor) {
          const placement = computeCursorItemGridPlacement(
            logicalX,
            logicalY,
            CUBE_GRID_ORIGIN,
            heldCursor,
            this.cubeItems,
          )
          if (
            placement.directHit &&
            (isScrollForTome(heldCursor.code, placement.directHit.item.code) ||
              canSocketUiItem(heldCursor, placement.directHit.item))
          ) {
            targetCol = placement.rawCol
            targetRow = placement.rawRow
          } else if (!placement.inBounds || placement.overlaps.length > 1) {
            return true
          } else {
            targetCol = placement.col
            targetRow = placement.row
          }
        }
        const result = this.clickCubeCell(targetCol, targetRow, callbacks.inventory.cursorItem)
        if (result.handled) {
          callbacks.inventory.cursorItem = result.newCursorItem
          return true
        }
      }
      return true
    }
  } else if (kind === 'stash') {
    if (this.stashDepositAllEnabled && isInsideRelRect(logicalX - ox, logicalY - oy, STASH_DEPOSIT_ALL_BTN)) {
      if (!callbacks.isRightClick) callbacks.onStashDepositAll?.()
      return true
    }
    // Stash gold coin button (`D2Client.dll 0x6FB3D1B6..0x6FB3D229`): LoD y=24..42, Classic y=220..238.
    const stashGoldHit = getStashGoldBtnHit113c(this.gameExpansion)
    if (
      logicalX >= ox + stashGoldHit.relX0 &&
      logicalX <= ox + stashGoldHit.relX1 &&
      logicalY >= oy + stashGoldHit.relY0 &&
      logicalY <= oy + stashGoldHit.relY1
    ) {
      if (!callbacks.isRightClick) {
        this.pressedStashGoldButton = true
        if (this.stashGold > 0) {
          callbacks.onStashGoldButton?.()
        }
      }
      return true
    }
    // Stash Grid (6x4 Classic y=203 / 6x8 LoD y=142 per D2Client.dll 0x6FB458FF..0x6FB4590F)
    const stashOrigin = getStashGridOrigin113c(this.gameExpansion)
    if (
      logicalX >= stashOrigin.x &&
      logicalX < stashOrigin.x + stashOrigin.cols * stashOrigin.cellPx &&
      logicalY >= stashOrigin.y &&
      logicalY < stashOrigin.y + stashOrigin.rows * stashOrigin.cellPx
    ) {
      const col = Math.floor((logicalX - stashOrigin.x) / stashOrigin.cellPx)
      const row = Math.floor((logicalY - stashOrigin.y) / stashOrigin.cellPx)
      const hit = this.stashItems.find(
        p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )
      const inv = callbacks.inventory ?? this.activePlayerInventory ?? undefined
      const heldCursor = inv?.cursorItem ?? null
      const isIdentify = Boolean(inv?.isIdentifyMode())

      if (
        ((callbacks.isShiftClick && !callbacks.isRightClick) ||
          (callbacks.isRightClick && hit && !isUsableRightClickItem(hit.item.code))) &&
        !heldCursor &&
        !isIdentify &&
        inv
      ) {
        if (hit && this.quickTransferFromStash(hit.item, inv)) {
          const placed = inv.gridItems[inv.gridItems.length - 1]
          if (placed && callbacks.onQuickTransferToInventory) {
            callbacks.onQuickTransferToInventory(hit.item, placed.col, placed.row)
          }
        }
        return true
      }

      if (callbacks.onContainerGridClick) {
        if (heldCursor && !callbacks.isRightClick && !isIdentify) {
          const placement = computeCursorItemGridPlacement(
            logicalX,
            logicalY,
            stashOrigin,
            heldCursor,
            this.stashItems,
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
            callbacks.onContainerGridClick(
              'stash',
              placement.rawCol,
              placement.rawRow,
              boxTarget,
              false,
            )
            return true
          }
          if (
            placement.directHit &&
            (isScrollForTome(heldCursor.code, placement.directHit.item.code) ||
              canSocketUiItem(heldCursor, placement.directHit.item))
          ) {
            callbacks.onContainerGridClick(
              'stash',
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
          callbacks.onContainerGridClick(
            'stash',
            placement.col,
            placement.row,
            placement.overlaps[0]?.item ?? null,
            false,
          )
          return true
        }
        callbacks.onContainerGridClick('stash', col, row, hit?.item ?? null, callbacks.isRightClick === true)
        return true
      }

      if (callbacks.inventory?.isIdentifyMode()) {
        if (callbacks.isRightClick) {
          callbacks.inventory.cancelIdentifyMode()
        } else if (hit && isUiItemUnidentified(hit.item)) {
          callbacks.inventory.applyIdentifyToItem(hit.item, {
            stashItems: this.stashItems,
            cubeItems: this.cubeItems,
          })
        } else {
          callbacks.inventory.cancelIdentifyMode()
        }
        return true
      }

      if (callbacks.isRightClick && callbacks.inventory) {
        if (hit && isUsableRightClickItem(hit.item.code)) {
          callbacks.inventory.usePlacedItemByRightClick(hit, 'stash', this.stashItems, {
            onOpenCube: () => callbacks.onOpenCube?.(),
            onCastTownPortal: (source, item) => callbacks.onCastTownPortal?.(source, item),
          })
          return true
        }
        if (hit) {
          this.quickTransferFromStash(hit.item, callbacks.inventory)
        }
        return true
      }

      if (callbacks.isShiftClick && callbacks.inventory) {
        if (hit) {
          this.quickTransferFromStash(hit.item, callbacks.inventory)
        }
        return true
      }

      if (callbacks.inventory) {
        let targetCol = col
        let targetRow = row
        if (heldCursor) {
          const placement = computeCursorItemGridPlacement(
            logicalX,
            logicalY,
            stashOrigin,
            heldCursor,
            this.stashItems,
          )
          if (
            placement.directHit &&
            (isScrollForTome(heldCursor.code, placement.directHit.item.code) ||
              canSocketUiItem(heldCursor, placement.directHit.item))
          ) {
            targetCol = placement.rawCol
            targetRow = placement.rawRow
          } else if (!placement.inBounds || placement.overlaps.length > 1) {
            return true
          } else {
            targetCol = placement.col
            targetRow = placement.row
          }
        }
        const result = this.clickStashCell(targetCol, targetRow, callbacks.inventory.cursorItem)
        if (result.handled) {
          callbacks.inventory.cursorItem = result.newCursorItem
          return true
        }
      }
      return true
    }
  } else if (kind === 'vendor') {
    if (!this.activeVendorDescriptor || this.activeVendorDescriptor.vendorId === null) {
      throw new Error('Cannot handle vendor click without an active vendor descriptor')
    }
    if (callbacks.isRightClick && this.vendorTradeState !== 'idle') {
      this.vendorTradeState = 'idle'
      return true
    }
    const relX = logicalX - ox
    const relY = logicalY - oy

    // 1. D2Client.dll `0x6fb4c0e5–0x6fb4c233`: Tab click (`relY ∈ [1, 31]`, 80px bands `<=80, <=160, <=240, <=320`)
    if (this.vendorMode === 'trade' && relY >= 1 && relY <= 31 && relX >= 0 && relX <= 320) {
      const tabIdx = relX <= 80 ? 0 : relX <= 160 ? 1 : relX <= 240 ? 2 : 3
      const chosen = VENDOR_TABS[tabIdx]!
      if (this.isVendorTabPresent(chosen.id) && chosen.id !== this.activeVendorTab) {
        this.vendorDefaultTabLockUntilMs = 0
        this.vendorTabRefreshPending = false
        this.activeVendorTab = chosen.id
        this.hoveredVendorItem = null
      }
      return true
    }

    // 2. D2Client.dll `0x6fb4c27a–0x6fb4c3ee`: Button mousedown hit-test & mutual-exclusion state machine
    const hitSlot = this.hitTestVendorButtonSlot(logicalX, logicalY)
    if (hitSlot !== null) {
      // D2Client.dll 0x6fb4c326..0x6fb4c341: an enabled store button (`[slot + 0x6fbbb238] == 1`) plays
      // PlaySound(ebx = 1 /* cursor_pass */, 0, 0, 0, 0) on mousedown, before the button action (#991).
      callbacks.onPlayUiSound?.(VENDOR_BUTTON_PRESS_SOUND_ID)
      const layout = resolveVendorButtonLayout(this.activeVendorDescriptor.hcIdx, this.vendorMode)
      const btnKind = layout[hitSlot]
      if (!btnKind) return true
      if (btnKind === 'buy' || btnKind === 'sell' || btnKind === 'repair') {
        this.pressedMomentarySlot = null
        this.vendorTradeState = this.vendorTradeState === btnKind ? 'idle' : btnKind
      } else if (btnKind === 'repairAll') {
        this.vendorTradeState = 'idle'
        this.pressedMomentarySlot = hitSlot
        if (!callbacks.onVendorRepairAll) throw new Error('handleLeftDockClick: Repair All needs onVendorRepairAll')
        callbacks.onVendorRepairAll()
      } else if (btnKind === 'close') {
        // 1.13c semantics: press latches the depressed slot cell, the close fires on
        // mouse-up landing back on the same slot (`releaseCloseButton`).
        this.pressedMomentarySlot = hitSlot
        return this.latchCloseButton(
          'vendor',
          'dock',
          (x, y) => this.hitTestVendorButtonSlot(x, y) === hitSlot,
          () => {
            this.vendorTradeState = 'idle'
            this.pressedMomentarySlot = null
            callbacks.onClose()
          },
        )
      }
      return true
    }
    if (relY > VENDOR_BUTTON_HIT_Y_MIN && relY < VENDOR_BUTTON_HIT_Y_MAX && relX > VENDOR_BUTTON_TABLE_X[0] && relX < VENDOR_BUTTON_TABLE_X[3] + VENDOR_BUTTON_HIT_W) {
      // Clicked disabled blank slot (`0x6fb3d300` no-op)
      return true
    }

    // 3. Vendor 10x10 Grid (`VENDOR_GRID_ORIGIN`)
    if (
      logicalX >= VENDOR_GRID_ORIGIN.x &&
      logicalX < VENDOR_GRID_ORIGIN.x + VENDOR_GRID_ORIGIN.cols * VENDOR_GRID_ORIGIN.cellPx &&
      logicalY >= VENDOR_GRID_ORIGIN.y &&
      logicalY < VENDOR_GRID_ORIGIN.y + VENDOR_GRID_ORIGIN.rows * VENDOR_GRID_ORIGIN.cellPx
    ) {
      const col = Math.floor((logicalX - VENDOR_GRID_ORIGIN.x) / VENDOR_GRID_ORIGIN.cellPx)
      const row = Math.floor((logicalY - VENDOR_GRID_ORIGIN.y) / VENDOR_GRID_ORIGIN.cellPx)

      const inv = callbacks.inventory ?? this.activePlayerInventory
      // Holding a cursor item over the store grid sells it (server answers with 0x2A + item/stat packets).
      if (inv?.cursorItem) {
        if (!callbacks.onVendorSell) throw new Error('handleLeftDockClick: vendor sell needs onVendorSell')
        callbacks.onVendorSell(inv.cursorItem)
        return true
      }
      // Buy works in 'idle' or 'buy' state; never buy while the sell / repair cursor is armed.
      if (this.vendorTradeState === 'idle' || this.vendorTradeState === 'buy') {
        const hit = this.getActiveVendorPlacements().find(
          p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
        )
        if (hit) {
          if (!callbacks.onVendorBuy) throw new Error('handleLeftDockClick: vendor buy needs onVendorBuy')
          // D2Client.dll 0x6FAF7D60 -> 0x6FAF805D -> 0x6FAF7500 (type 1 Buy confirm):
          // explicit Buy cursor mode (`vendorTradeState === 'buy'`) without quick Shift/RMB triggers confirmation modal.
          if (this.vendorTradeState === 'buy' && !callbacks.isRightClick && !callbacks.isShiftClick) {
            const onVendorBuy = callbacks.onVendorBuy
            const itemName = (this.lang === 'CHI' ? hit.item.nameZh : hit.item.name) ?? hit.item.name ?? hit.item.code
            const cost = Number(
              (hit.item as { buyCost?: number; buyPrice?: number; price?: number }).buyCost ??
                (hit.item as { buyPrice?: number; price?: number }).buyPrice ??
                (hit.item as { price?: number }).price ??
                0,
            )
            this.openNpcConfirmDialog({
              type: 1,
              itemName,
              cost,
              anchorX: callbacks.viewportAnchorX ?? logicalX,
              anchorY: callbacks.viewportAnchorY ?? logicalY,
              onConfirm: () => onVendorBuy(hit.item, false),
            })
          } else {
            callbacks.onVendorBuy(hit.item, Boolean(callbacks.isShiftClick))
          }
        }
      }
      return true
    }
  }
  return true
}
