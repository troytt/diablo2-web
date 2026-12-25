import type { WorldPanelsHud } from '../world-panels.ts'
import { D2FontRenderer, type D2ColorCode, type D2FontName } from '../font.ts'
import { canSocketUiItem, classifyHandSlotItem, computeCursorItemGridPlacement, drawCursorFootprintPreview113c, drawGridItemBackdropCells113c, drawItemSocketOverlay, drawPanelGoldBox113c, getInventoryLayout, isScrollForTome, isUiItemUnidentified, isUsableRightClickItem, resolveGridItemTintIndex113c, resolveItemSpriteRect, type InventoryPanel, type UiInventoryItem } from '../inventory.ts'
import { drawResolvedItemIcon } from '../item-icon-renderer.ts'
import { lookupTbl, requireTbl } from '../../i18n/lang.ts'
import { BAKED_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'
import { buildQuestLogPage, trueTombSymbolFrame113c, hitTestQuestActTab113c, QUEST_STATE_BOX_GRAYED_MASK, INVPS_FRAME_W, INVPS_FRAME_H, INVPS_DRAW_REL_X, INVPS_DRAW_REL_BOTTOM_Y } from '../../world/quest-log-state.ts'
import { D2_COLOR_INDEX_TO_NAME, MSG_LOG_MAX_VISIBLE_LINES, resolveChatTblIndex, wrapChatText113c, type WrappedChatLine113c } from '../../../common/chat/chat-113c.ts'
import { drawStoneBoxFrame } from './npc-dialog-menu.ts'
import { type LeftDockPanelKind, type WorldPanelType, BARKSCROLL_RUNE_POS, BARKSCROLL_GLOW_POS, BARKSCROLL_STEP_THRESHOLDS, STONE_BOX_BG_FILL, BUTTON_HOVER_BOX_PAD_X, BUTTON_HOVER_BOX_MIN_W, BUTTON_HOVER_BOX_H, BUTTON_HOVER_TEXT_OFFSET_Y, VENDOR_BUTTON_HOVER_ANCHOR_Y, VENDOR_STATUS_TEXT_POS, ACT_TAB_LAYOUT, CLASSIC_QUEST_TAB_LAYOUT, CLASSIC_WAYPOINT_TAB_LAYOUT, WAYPOINT_TAB_SWITCH_SOUND_ID_113C, WAYPOINT_BUTTON_CLICK_SOUND_ID_113C, WAYPOINT_CLOSE_BTN_BOUNDS_113C, hitTestWaypointActTab113c, isInsideWaypointRowHit113c, QUEST_SOCKET_DC6_FRAME, questIconTopLeft113c, questSocketTopLeft113c, hitTestQuestSlot113c, getStashGridOrigin113c, getStashGoldBtnHit113c, STASH_DEPOSIT_ALL_BTN, CUBE_PANEL_ORIGIN, CUBE_GRID_ORIGIN, CUBE_TRANSMUTE_BTN_BOUNDS, CUBE_CLOSE_BTN_BOUNDS, VENDOR_GRID_ORIGIN, VENDOR_BUTTON_TABLE_X, VENDOR_BUTTON_DRAW_Y, VENDOR_BUTTON_HIT_Y_MIN, VENDOR_BUTTON_HIT_Y_MAX, VENDOR_BUTTON_HIT_W, VENDOR_BUTTON_SPECS, resolveVendorButtonLayout, VENDOR_TABS, type UseItemPanelKind, isUseItemPanel, USE_ITEM_LAYOUT, USE_ITEM_INSTRUCTION_TBL, USE_ITEM_BUTTON_TBL, hitTestUseItemButton, hitTestUseItemSlot, wrapUseItemText } from './panel-layout-constants.ts'
import { questFlagWordIndex, getActQuests, resolveWaypointName, getActWaypoints, WAYPOINT_ROW_OFFSETS_Y, getWaypointRowOffsetY, getWaypointTextOffsetY } from './quest-waypoint-data.ts'

/** D2Client.dll 0x6fb4c32c `mov ebx, 1` -> 0x6fb4c341 PlaySound: store button mousedown sound (Sounds.txt 1 `cursor_pass`). */
export const VENDOR_BUTTON_PRESS_SOUND_ID = 1

const isInsideRelRect = (x: number, y: number, r: { readonly relX0: number; readonly relX1: number; readonly relY0: number; readonly relY1: number }): boolean =>
  x >= r.relX0 && x <= r.relX1 && y >= r.relY0 && y <= r.relY1

function drawStashDepositAllButton(ctx: CanvasRenderingContext2D, font: D2FontRenderer, ox: number, oy: number, label: string): void {
  const { relX0, relX1, relY0, relY1 } = STASH_DEPOSIT_ALL_BTN
  const [x, y, w, h] = [ox + relX0, oy + relY0, relX1 - relX0, relY1 - relY0]
  ctx.fillStyle = STONE_BOX_BG_FILL
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = '#8c7448'
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
  font.drawText(ctx, label, x + w / 2, y + h - 6, { font: 'font16', color: 'gold', align: 'center' })
}

export function handleMouseMoveImpl(this: WorldPanelsHud, logicalX: number, logicalY: number): void {
  this.lastMouse = { x: logicalX, y: logicalY }
  if (this._activePanel === 'hire') {
    this.handleHireMercMove(logicalX, logicalY, this.viewportWidth, this.viewportHeight)
    return
  }
  if (this._activePanel === 'msg') {
    const closeBaselineY = this.viewportHeight - 114
    this.messageLogCloseHovered =
      logicalX >= 20 &&
      logicalX <= this.viewportWidth - 35 &&
      logicalY >= closeBaselineY - 16 &&
      logicalY <= closeBaselineY + 8
    return
  }
  this.hoveredStashItem = null
  this.hoveredCubeItem = null
  this.hoveredVendorItem = null
  this.hoveredMercItem = null
  this.hoveredMercBodyLoc = null
  this.hoveredTradeItem = null
  this.hoveredQuestRewardItem = null
  this.hoveredVendorButtonSlot = this.activeVendorDescriptor
    ? this.hitTestVendorButtonSlot(logicalX, logicalY)
    : null
  this.hoveredCubeButton = this.hitTestCubeButton(logicalX, logicalY)
  if (this.pressedCubeButton !== null && this.hoveredCubeButton !== this.pressedCubeButton) {
    this.pressedCubeButton = null
  }
  this.hoveredWaypointIdx = null
  this.hoveredStashButton = null
  this.hoveredWaypointClose = false
  this.hoveredMercClose = false

  const ox = 80
  const oy = 60
  const stashGoldHit = getStashGoldBtnHit113c(this.gameExpansion)
  if (
    logicalX >= ox + stashGoldHit.relX0 &&
    logicalX <= ox + stashGoldHit.relX1 &&
    logicalY >= oy + stashGoldHit.relY0 &&
    logicalY <= oy + stashGoldHit.relY1
  ) {
    this.hoveredStashButton = 'gold'
  } else if (
    logicalX >= ox + 272 &&
    logicalX <= ox + 304 &&
    logicalY >= oy + 383 &&
    logicalY <= oy + 418
  ) {
    this.hoveredStashButton = 'close'
  }
  if (isInsideRelRect(logicalX - ox, logicalY - oy, WAYPOINT_CLOSE_BTN_BOUNDS_113C)) {
    this.hoveredWaypointClose = true
  }
  if (
    logicalX >= ox + 272 &&
    logicalX <= ox + 304 &&
    logicalY >= oy + 384 &&
    logicalY <= oy + 416
  ) {
    this.hoveredMercClose = true
  }
  if (logicalX >= ox + 230 && logicalX <= ox + 259 && logicalY >= oy + 391 && logicalY <= oy + 423) {
    this.hoveredQuestButton = 'speech'
  } else if (logicalX >= ox + 278 && logicalX <= ox + 313 && logicalY >= oy + 392 && logicalY <= oy + 425) {
    this.hoveredQuestButton = 'close'
  } else {
    this.hoveredQuestButton = null
  }
  if (this.hoveredQuestButton === null && this.pressedQuestButton !== null) {
    // D2Client.dll 0x6FACEDB0 keeps pressedQuestButton latched until mouse-up.
  }
  const wpRelX = logicalX - ox
  const wpRelY = logicalY - oy
  const wps = getActWaypoints(this.selectedActTab)
  for (let i = 0; i < wps.length; i++) {
    if (isInsideWaypointRowHit113c(wpRelX, wpRelY, getWaypointRowOffsetY(i))) {
      this.hoveredWaypointIdx = i
      break
    }
  }

  // D2Client.dll 0x6FB445D0: grid mouse-hover splits cleanly on cursorItem != null vs empty cursor.
  // When holding a cursor item, compute cursor-centered placement footprint and clear hoveredItem pointers.
  const activeCursorItem = this.activePlayerInventory?.cursorItem ?? null

  const stashOrigin = getStashGridOrigin113c(this.gameExpansion)
  if (
    logicalX >= stashOrigin.x &&
    logicalX < stashOrigin.x + stashOrigin.cols * stashOrigin.cellPx &&
    logicalY >= stashOrigin.y &&
    logicalY < stashOrigin.y + stashOrigin.rows * stashOrigin.cellPx
  ) {
    if (activeCursorItem) {
      const placement = computeCursorItemGridPlacement(
        logicalX,
        logicalY,
        stashOrigin,
        activeCursorItem,
        this.stashItems,
      )
      if (placement.inBounds) {
        this.lastValidStashFootprint = placement
      }
      this.hoveredStashItem = null
    } else {
      this.lastValidStashFootprint = null
      const col = Math.floor((logicalX - stashOrigin.x) / stashOrigin.cellPx)
      const row = Math.floor((logicalY - stashOrigin.y) / stashOrigin.cellPx)
      const hit = this.stashItems.find(
        p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )
      if (hit) {
        this.hoveredStashItem = {
          item: hit.item,
          x: stashOrigin.x + (hit.col + hit.item.invWidth / 2) * stashOrigin.cellPx,
          y: stashOrigin.y + hit.row * stashOrigin.cellPx,
        }
      }
    }
  } else {
    this.lastValidStashFootprint = null
  }

  if (
    logicalX >= CUBE_GRID_ORIGIN.x &&
    logicalX < CUBE_GRID_ORIGIN.x + CUBE_GRID_ORIGIN.cols * CUBE_GRID_ORIGIN.cellPx &&
    logicalY >= CUBE_GRID_ORIGIN.y &&
    logicalY < CUBE_GRID_ORIGIN.y + CUBE_GRID_ORIGIN.rows * CUBE_GRID_ORIGIN.cellPx
  ) {
    if (activeCursorItem) {
      const placement = computeCursorItemGridPlacement(
        logicalX,
        logicalY,
        CUBE_GRID_ORIGIN,
        activeCursorItem,
        this.cubeItems,
      )
      if (placement.inBounds) {
        this.lastValidCubeFootprint = placement
      }
      this.hoveredCubeItem = null
    } else {
      this.lastValidCubeFootprint = null
      const col = Math.floor((logicalX - CUBE_GRID_ORIGIN.x) / CUBE_GRID_ORIGIN.cellPx)
      const row = Math.floor((logicalY - CUBE_GRID_ORIGIN.y) / CUBE_GRID_ORIGIN.cellPx)
      const hit = this.cubeItems.find(
        p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )
      if (hit) {
        this.hoveredCubeItem = {
          item: hit.item,
          x: CUBE_GRID_ORIGIN.x + (hit.col + hit.item.invWidth / 2) * CUBE_GRID_ORIGIN.cellPx,
          y: CUBE_GRID_ORIGIN.y + hit.row * CUBE_GRID_ORIGIN.cellPx,
        }
      }
    }
  } else {
    this.lastValidCubeFootprint = null
  }

  if (
    logicalX >= VENDOR_GRID_ORIGIN.x &&
    logicalX < VENDOR_GRID_ORIGIN.x + VENDOR_GRID_ORIGIN.cols * VENDOR_GRID_ORIGIN.cellPx &&
    logicalY >= VENDOR_GRID_ORIGIN.y &&
    logicalY < VENDOR_GRID_ORIGIN.y + VENDOR_GRID_ORIGIN.rows * VENDOR_GRID_ORIGIN.cellPx
  ) {
    if (activeCursorItem) {
      this.hoveredVendorItem = null
    } else {
      const col = Math.floor((logicalX - VENDOR_GRID_ORIGIN.x) / VENDOR_GRID_ORIGIN.cellPx)
      const row = Math.floor((logicalY - VENDOR_GRID_ORIGIN.y) / VENDOR_GRID_ORIGIN.cellPx)
      const placements = this.getActiveVendorPlacements()
      const hit = placements.find(
        p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )
      if (hit) {
        this.hoveredVendorItem = {
          item: hit.item,
          x: VENDOR_GRID_ORIGIN.x + (hit.col + hit.item.invWidth / 2) * VENDOR_GRID_ORIGIN.cellPx,
          y: VENDOR_GRID_ORIGIN.y + hit.row * VENDOR_GRID_ORIGIN.cellPx,
          col: hit.col,
          row: hit.row,
        }
      }
    }
  }

  // Mercenary equipment slots (`merc` left panel, `inventory.txt` `Hireling2`)
  const m = this.merc
  if (m) {
    const hireLayout = getInventoryLayout('Hireling', 1)
    const hOx = ox - hireLayout.invLeft
    const hOy = oy - hireLayout.invTop
    const eq = m.equipped ?? m.equipment
    const headItem = m.headItem ?? eq?.helm ?? eq?.head ?? null
    const bodyItem = m.bodyItem ?? eq?.armor ?? eq?.torso ?? null
    const weaponItem = m.weaponItem ?? eq?.weapon1 ?? eq?.rightHand ?? null
    const shieldItem = m.shieldItem ?? eq?.weapon2 ?? eq?.leftHand ?? null
    const is2HWeapon =
      weaponItem !== null &&
      (Boolean(weaponItem.twoHanded) ||
        classifyHandSlotItem(weaponItem as UiInventoryItem) === 'strict_two_handed_weapon')
    const mercSlots: ReadonlyArray<{ x: number; y: number; w: number; h: number; item: UiInventoryItem | null; bodyLoc: 1 | 3 | 4 | 5 }> = [
      {
        x: hireLayout.slots.head.left + hOx,
        y: hireLayout.slots.head.top + hOy,
        w: hireLayout.slots.head.width,
        h: hireLayout.slots.head.height,
        item: headItem,
        bodyLoc: 1,
      },
      {
        x: hireLayout.slots.torso.left + hOx,
        y: hireLayout.slots.torso.top + hOy,
        w: hireLayout.slots.torso.width,
        h: hireLayout.slots.torso.height,
        item: bodyItem,
        bodyLoc: 3,
      },
      {
        x: hireLayout.slots.rArm.left + hOx,
        y: hireLayout.slots.rArm.top + hOy,
        w: hireLayout.slots.rArm.width,
        h: hireLayout.slots.rArm.height,
        item: weaponItem,
        bodyLoc: 4,
      },
      {
        x: hireLayout.slots.lArm.left + hOx,
        y: hireLayout.slots.lArm.top + hOy,
        w: hireLayout.slots.lArm.width,
        h: hireLayout.slots.lArm.height,
        item: shieldItem ?? (is2HWeapon ? weaponItem : null),
        bodyLoc: 5,
      },
    ]
    // D2Client.dll 0x6FB3E91B..0x6FB3E943: slot hit test is inclusive on all four edges and does not
    // depend on the slot being occupied.
    for (const s of mercSlots) {
      if (logicalX >= s.x && logicalX <= s.x + s.w && logicalY >= s.y && logicalY <= s.y + s.h) {
        this.hoveredMercBodyLoc = s.bodyLoc
        break
      }
    }
    for (const s of mercSlots) {
      if (s.item && logicalX >= s.x && logicalX <= s.x + s.w && logicalY >= s.y && logicalY <= s.y + s.h) {
        this.hoveredMercItem = {
          item: s.item,
          x: s.x + s.w / 2,
          y: s.y,
        }
        break
      }
    }
  }

  // Player-to-player trade grids & buttons (`trade` left panel, D2Client.dll 0x6fb4a410 / 0x6fb49889 / 0x6fb49ca7)
  this.hoveredTradeButton = null
  if (this.trade) {
    if (
      this.trade.partnerAccepted &&
      logicalX >= ox + 275 &&
      logicalX <= ox + 307 &&
      logicalY >= oy + 170 &&
      logicalY <= oy + 202
    ) {
      this.hoveredTradeButton = 'partnerAccept'
    } else if (
      logicalX >= ox + 221 &&
      logicalX <= ox + 255 &&
      logicalY >= oy + 383 &&
      logicalY <= oy + 417
    ) {
      this.hoveredTradeButton = 'selfAccept'
    } else if (
      logicalX >= ox + 273 &&
      logicalX <= ox + 307 &&
      logicalY >= oy + 383 &&
      logicalY <= oy + 417
    ) {
      this.hoveredTradeButton = 'cancel'
    } else if (
      logicalX >= ox + 35 &&
      logicalX <= ox + 301 &&
      logicalY >= oy + 220 &&
      logicalY <= oy + 248
    ) {
      this.hoveredTradeButton = 'gold'
    }

    const checkTradeGrid = (gridX: number, gridY: number, items: readonly any[] | undefined) => {
      if (
        !items ||
        this.hoveredTradeItem ||
        logicalX < gridX ||
        logicalX >= gridX + 290 ||
        logicalY < gridY ||
        logicalY >= gridY + 116
      ) {
        return
      }
      const col = Math.floor((logicalX - gridX) / 29)
      const row = Math.floor((logicalY - gridY) / 29)
      const hit = items.find((it: any) => {
        const gx = Number(it.gridX ?? it.col ?? 0)
        const gy = Number(it.gridY ?? it.row ?? 0)
        const gw = Math.max(1, Number(it.invWidth ?? it.w ?? 1))
        const gh = Math.max(1, Number(it.invHeight ?? it.h ?? 1))
        return col >= gx && col < gx + gw && row >= gy && row < gy + gh
      })
      if (hit) {
        const gx = Number(hit.gridX ?? hit.col ?? 0)
        const gy = Number(hit.gridY ?? hit.row ?? 0)
        const gw = Math.max(1, Number(hit.invWidth ?? hit.w ?? 1))
        this.hoveredTradeItem = {
          item: hit as UiInventoryItem,
          x: gridX + (gx + gw / 2) * 29,
          y: gridY + gy * 29,
        }
      }
    }
    // D2Client.dll 0x6FB445D0: when cursor holds an item, suppress trade grid hover tooltip.
    if (!this.activePlayerInventory?.cursorItem) {
      // Authentic 1.13c trade.dc6 grid origins: partner at (ox + 18, oy + 36), self at (ox + 18, oy + 252),
      // plus fallback for legacy test coordinates (ox + 15, oy + 60) / (ox + 15, oy + 220)
      checkTradeGrid(ox + 18, oy + 36, this.trade.partnerItems)
      checkTradeGrid(ox + 15, oy + 60, this.trade.partnerItems)
      checkTradeGrid(ox + 18, oy + 252, this.trade.selfItems ?? this.trade.myItems)
      checkTradeGrid(ox + 15, oy + 220, this.trade.selfItems ?? this.trade.myItems)
    }
  }

  // useitem.cpp (`imbue` / `add_sockets` / `personalize` / `orifice`): button hover + placed-item tooltip
  if (isUseItemPanel(this._activePanel)) {
    this.hoveredUseItemButton = hitTestUseItemButton(logicalX, logicalY)
    if (this.pressedUseItemButton !== null && this.hoveredUseItemButton !== this.pressedUseItemButton) {
      this.pressedUseItemButton = null
    }
    // D2Client.dll 0x6FB4FB2D: placed item is hidden & non-interactive in state 3 (`itemAcceptWaiting`).
    if (this.questRewardItem && !this.itemAcceptWaiting && hitTestUseItemSlot(logicalX, logicalY)) {
      this.hoveredQuestRewardItem = {
        item: this.questRewardItem,
        x: USE_ITEM_LAYOUT.item.centerX,
        y: USE_ITEM_LAYOUT.slot.top,
      }
    }
  } else {
    this.hoveredUseItemButton = null
    this.pressedUseItemButton = null
  }

  if (this._activePanel === 'party') {
    const pOx = this.viewportWidth <= 640 ? 0 : 80
    const pOy = this.viewportWidth <= 640 ? 0 : 60
    this.hoveredPartyControl = this.hitTestPartyControl(logicalX, logicalY, pOx, pOy)
  } else {
    this.hoveredPartyControl = null
    this.pressedPartyButton = null
  }
}
export function handleLeftDockClickImpl(
  this: WorldPanelsHud,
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
export function drawLeftDockPanelImpl(
  this: WorldPanelsHud,
  ctx: CanvasRenderingContext2D,
  kind: Exclude<LeftDockPanelKind, 'none' | 'char'>,
  assets: {
    borderLeftImg: HTMLImageElement | null
    questBgImg: HTMLImageElement | null
    waypointBgImg: HTMLImageElement | null
    stashBgImg: HTMLImageElement | null
    cubeBgImg: HTMLImageElement | null
    vendorBgImg: HTMLImageElement | null
    vendorTabsImg?: HTMLImageElement | null
    buySellBtnImg: HTMLImageElement | null
    goldCoinBtnImg?: HTMLImageElement | null
    miniConvertImg?: HTMLImageElement | null
    questsAtlasImg?: HTMLImageElement | null
    questSocketsImg?: HTMLImageElement | null
    questLastImg?: HTMLImageElement | null
    scroinBgImg?: HTMLImageElement | null
    scroinRunesImg?: HTMLImageElement | null
    scroinGlowImg?: HTMLImageElement | null
    horadricBgImg?: HTMLImageElement | null
    upgradeBgImg?: HTMLImageElement | null
    invpsImg?: HTMLImageElement | null
    recipeScrollBgImg?: HTMLImageElement | null
    mercBgImg?: HTMLImageElement | null
    invArmorImg?: HTMLImageElement | null
    invHelmGloveImg?: HTMLImageElement | null
    invWeaponsImg?: HTMLImageElement | null
    partyBgImg?: HTMLImageElement | null
    partyButtonsImg?: HTMLImageElement | null
    partyBoxesImg?: HTMLImageElement | null
    partyBarImg?: HTMLImageElement | null
    nowMs?: number
    itemsAtlasImg?: HTMLImageElement | null
    waypointTabsImg?: HTMLImageElement | null
    waypointTabsClassicImg?: HTMLImageElement | null
    waypointIconsImg?: HTMLImageElement | null
    questTabsImg?: HTMLImageElement | null
    questTabsClassicImg?: HTMLImageElement | null
    inventory?: InventoryPanel | null
  },
  font: D2FontRenderer,
): void {
  // useitem.cpp windows draw only their inset + buttons (no border frame, no close button).
  if (isUseItemPanel(kind)) {
    this.renderActiveLeftPanel(ctx, kind, font, {
      horadricBgImg: assets.horadricBgImg,
      upgradeBgImg: assets.upgradeBgImg,
      buySellBtnImg: assets.buySellBtnImg,
      itemsAtlasImg: assets.itemsAtlasImg,
    })
    return
  }

  // 1. Left 800x600 Gothic Stone Border (`800BorderFrame.dc6` frames 0..4)
  if (assets.borderLeftImg) {
    ctx.drawImage(assets.borderLeftImg, 0, 0)
  }

  const ox = 80
  const oy = 60

  const isEn = this.lang === 'ENG'

  if (kind === 'quest') {
    if (assets.questBgImg) ctx.drawImage(assets.questBgImg, ox, oy)
    // D2Client.dll 0x6FACF054..0x6FACF193: Quest Log tabs test quests 7/15/23/(26&&expansion) independently.
    const questTabsImg =
      assets.questTabsImg !== undefined ? assets.questTabsImg : this.getQuestTabsImage()
    const validQuestTabs = this.assertValidUiImage(questTabsImg, 'questTabsImg')
    const classicCandidate =
      !this.gameExpansion
        ? assets.questTabsClassicImg !== undefined
          ? assets.questTabsClassicImg
          : (typeof (this as any).getClassicQuestTabsImage === 'function'
              ? ((this as any).getClassicQuestTabsImage() as HTMLImageElement | null)
              : null)
        : null
    const useClassicSheet = Boolean(
      classicCandidate && classicCandidate.complete !== false && (classicCandidate.naturalWidth ?? 0) > 0,
    )
    const tabSheet = useClassicSheet ? classicCandidate! : validQuestTabs
    const tabFrameW = useClassicSheet ? CLASSIC_QUEST_TAB_LAYOUT.frameWidth : ACT_TAB_LAYOUT.frameWidth
    const tabFrameH = useClassicSheet ? CLASSIC_QUEST_TAB_LAYOUT.height : ACT_TAB_LAYOUT.height
    const maxQuestTabs = this.gameExpansion ? 5 : 4
    const tabOffsets = this.gameExpansion
      ? [0x05, 0x43, 0x81, 0xbf, 0xfd]
      : CLASSIC_QUEST_TAB_LAYOUT.offsets
    if (this.selectedActTab > maxQuestTabs) {
      this.selectedActTab = maxQuestTabs
      this.selectedQuestIdx = -1
    }
    for (let i = 0; i < maxQuestTabs; i++) {
      const act = i + 1
      if (!this.isQuestActTabVisible113c(act)) continue
      const active = this.selectedActTab === act
      const frameIdx = active ? i * 2 : i * 2 + 1
      const sx = frameIdx * tabFrameW
      const tx = ox + (tabOffsets[i] ?? (ACT_TAB_LAYOUT.startXOffset + i * ACT_TAB_LAYOUT.strideX))
      ctx.drawImage(
        tabSheet,
        sx,
        0,
        tabFrameW,
        tabFrameH,
        tx,
        oy + ACT_TAB_LAYOUT.topYOffset,
        tabFrameW,
        tabFrameH,
      )
    }

    const quests = getActQuests(this.selectedActTab)
    if (this.selectedQuestIdx >= quests.length) {
      this.selectedQuestIdx = -1
    }

    const atlas = this.assertValidUiImage(
      assets.questsAtlasImg !== undefined ? assets.questsAtlasImg : this.getQuestsAtlasImage(),
      'questsAtlasImg',
    )
    const questSocketsImg =
      assets.questSocketsImg !== undefined ? assets.questSocketsImg : this.getQuestSocketsImage()
    const questLastImg =
      assets.questLastImg !== undefined ? assets.questLastImg : this.getQuestLastImage()

    for (let i = 0; i < 6; i++) {
      // In Act 4, sockets 3, 4, 5 (indices 3, 4, 5) are unassigned
      if (i >= quests.length) {
        continue
      }
      const q = quests[i]!
      const status = this.getQuestStatus(q)
      const selected = this.selectedQuestIdx === i && status !== 'locked'
      const pressed = this.pressedQuestSlot === i && status !== 'locked'
      let displayState = this.getQuestDisplayState(q)
      let rectKey = q.iconKey
      let mouseDownShift = false
      if (displayState === 0) {
        // D2Client.dll 0x6FACF26E..0x6FACF36C: 25-frame completion animation (>100ms/frame), sound 0x0E on frame 1 (expansion),
        // ack bit 12 + C2S 0x58 once frame >= 25 (0x19).
        let frame = this.questAnimFrames[i]!
        if (frame >= 25) {
          const fidx = questFlagWordIndex(q)
          if (fidx < this.serverQuestFlags.length) {
            this.serverQuestFlags[fidx] = ((this.serverQuestFlags[fidx] ?? 0) | QUEST_STATE_BOX_GRAYED_MASK) & 0xffff
          }
          this.questDisplayStates.set(q.id, 1)
          this.onQuestAnimationAck?.(fidx)
          frame = 24
          displayState = 1
        }
        const animKey = `${q.iconKey}_f${frame}`
        rectKey = animKey in BAKED_UI_MANIFEST.questRects
          ? animKey
          : frame >= 24 && `${q.iconKey}_done` in BAKED_UI_MANIFEST.questRects
            ? `${q.iconKey}_done`
            : q.iconKey
        if (displayState === 0) {
          const now = assets.nowMs ?? (typeof performance !== 'undefined' ? performance.now() : 0)
          const last = this.questAnimLastTickMs[i]!
          if (last === 0) {
            this.questAnimLastTickMs[i] = now
          } else if (now - last > 0x64) {
            this.questAnimLastTickMs[i] = now
            this.questAnimFrames[i] = frame + 1
            if (frame + 1 === 1 && this.gameExpansion) {
              this.onPlayUiSound?.(0x0e)
            }
          }
        }
      } else if (displayState === 1) {
        // D2Client.dll 0x6FACF371..0x6FACF418: completed static; mouse-down uses questdone.dc6 + y-1 shift ([0x6FBAA3FC]=-1).
        if (pressed) {
          const donePressedKey = `${q.iconKey}_done_pressed`
          rectKey = donePressedKey in BAKED_UI_MANIFEST.questRects ? donePressedKey : `${q.iconKey}_done`
          mouseDownShift = true
        } else {
          rectKey = `${q.iconKey}_done`
        }
      } else if (displayState === 3) {
        // D2Client.dll 0x6FACF4AC..0x6FACF4CE: active; frame 0x19 (_pressed) ONLY while mouse-down pressed (`0x6FBD23F5`).
        rectKey =
          pressed && `${q.iconKey}_pressed` in BAKED_UI_MANIFEST.questRects
            ? `${q.iconKey}_pressed`
            : q.iconKey
      } else {
        rectKey =
          `${q.iconKey}_unstarted` in BAKED_UI_MANIFEST.questRects
            ? `${q.iconKey}_unstarted`
            : q.iconKey
      }
      const rect = BAKED_UI_MANIFEST.questRects[rectKey]
      if (!rect) {
        throw new Error(`Missing quest icon sprite rect: ${rectKey}`)
      }
      // D2Client.dll 0x6facf2c1..0x6facf4e0: icon DC6 bottom-left anchored at slot table `0x6fba8100` (drawX, drawY).
      const icon = questIconTopLeft113c(i, mouseDownShift)
      ctx.drawImage(atlas, rect.x, rect.y, rect.w, rect.h, ox + icon.x, oy + icon.y, rect.w, rect.h)

      // D2Client.dll 0x6facf4f3..0x6facf558: questsockets.dc6 overlay drawn after the icon, 1px higher when selected.
      if (questSocketsImg) {
        const socketFrame = selected ? 1 : 0
        const sw = QUEST_SOCKET_DC6_FRAME.width
        const sh = QUEST_SOCKET_DC6_FRAME.height
        const socket = questSocketTopLeft113c(i, selected)
        ctx.drawImage(questSocketsImg, socketFrame * sw, 0, sw, sh, ox + socket.x, oy + socket.y, sw, sh)
      }
    }

    const activeQ = this.selectedQuestIdx >= 0 ? quests[this.selectedQuestIdx] : undefined
    if (activeQ) {
      // D2Client.dll 0x6facf589..0x6facf5e3 (Issue #1008): the A2Q6 True Tomb symbol (invps.dc6) is drawn
      // BEFORE the title / body text (0x6facf65d..0x6facf73a), with drawMode 3 (DRAWMODE_MODULATE).
      if (activeQ.id === 'a2q6' && this.hasServerQuestState) {
        const bitIdx = questFlagWordIndex(activeQ)
        const page = buildQuestLogPage({
          row: bitIdx,
          playerWords: this.serverQuestFlags,
          gameWords: this.serverGameQuestFlags,
          status: this.serverQuestStatusBytes[bitIdx] ?? 0,
          den: this.denMonstersRemaining,
          barbs: this.questBarbsRemaining,
        })
        const tombFrame = trueTombSymbolFrame113c(activeQ.id, page, this.tombOffset)
        if (tombFrame !== null) {
          const invpsImg = this.assertValidUiImage(
            assets.invpsImg !== undefined ? assets.invpsImg : this.getInvpsImage(),
            'invpsImg',
          )
          ctx.save()
          ctx.globalCompositeOperation = 'screen'
          ctx.drawImage(
            invpsImg,
            tombFrame * INVPS_FRAME_W,
            0,
            INVPS_FRAME_W,
            INVPS_FRAME_H,
            ox + INVPS_DRAW_REL_X,
            oy + INVPS_DRAW_REL_BOTTOM_Y - INVPS_FRAME_H,
            INVPS_FRAME_W,
            INVPS_FRAME_H,
          )
          ctx.restore()
        }
      }
      // D2Client.dll 0x6FACF5E8: SetFont(8) = FontFormal11 for both quest title (`0x6FACF65D..0x6FACF6A2`)
      // and description body (`0x6FACF6A7..0x6FACF73A`):
      // - Title skips stringId 0xE8C (`qstsnull`), always renders in color 0 (`white`) centered at `(ox + 0xA0, oy + 0xF8)` (`ox + 160, oy + 248`).
      // - Body is hidden while `bSpeaking` (`this.questSpeaking`, `[0x6FBD23F3] != 0`), wraps at `0x10E` (270px),
      //   and draws from `(ox + 16, oy + 270)` (`[0x6FBAA3F4] = 16`, `[0x6FBAA3EC] = 270`) with `lineH = 20` (`0x14`) and no 6-line cap.
      const qInfo = this.getQuestDisplayText(activeQ)
      if (activeQ.titleKey !== 'qstsnull' && qInfo.title && qInfo.title !== 'qstsnull') {
        font.drawText(ctx, qInfo.title, ox + 160, oy + 248, {
          font: 'fontformal11',
          color: 'white',
          align: 'center',
        })
      }
      if (!this.questSpeaking && qInfo.body) {
        this.drawWrappedText(
          ctx,
          font,
          qInfo.body,
          ox + 16,
          oy + 270,
          270,
          20,
          Number.POSITIVE_INFINITY,
          'fontformal11',
        )
      }
    }

    if (questLastImg) {
      const lastFrame = this.pressedQuestButton === 'speech' ? 1 : 0
      // D2Client.dll 0x6FACF865..0x6FACF885: questlast.dc6 bottom at oy + 422 -> top at oy + 391 (height 31).
      ctx.drawImage(questLastImg, lastFrame * 28, 0, 28, 31, ox + 226, oy + 391, 28, 31)
    }
    if (assets.buySellBtnImg) {
      const closeFrame = this.pressedCloseKind === 'quest' ? 11 : 10
      ctx.drawImage(assets.buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 278, oy + 386, 32, 32)
    }

    // D2Client.dll 0x6FACF7EC (close button hover 0x1030) & 0x6FACF89C (speech button hover 0xE88):
    // SetFont(9) = FontExocet10, centered via D2Win.#10186 at `(ox + 296, oy + 385)` (Close) & `(ox + 241, oy + 385)` (Replay).
    if (this.hoveredQuestButton === 'speech' || this.hoveredQuestButton === 'close') {
      const hoverText =
        this.hoveredQuestButton === 'speech'
          ? this.resolveCanonicalQuestStateText('strplaylast')
          : this.resolveCanonicalQuestStateText('strClose')
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'fontexocet10') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      const centerX = this.hoveredQuestButton === 'speech' ? ox + 241 : ox + 296
      const anchorY = oy + 385
      const boxX = Math.round(centerX - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, centerX, anchorY - 5, {
        font: 'fontexocet10',
        color: 'white',
        align: 'center',
      })
    }
  } else if (kind === 'waypoint') {
    if (assets.waypointBgImg) ctx.drawImage(assets.waypointBgImg, ox, oy)
    this.drawActTabs(
      ctx,
      ox,
      oy,
      font,
      assets.waypointTabsImg !== undefined ? assets.waypointTabsImg : this.getWaypointTabsImage(),
      !this.gameExpansion
        ? assets.waypointTabsClassicImg !== undefined
          ? assets.waypointTabsClassicImg
          : (typeof (this as any).getClassicWaypointTabsImage === 'function'
              ? ((this as any).getClassicWaypointTabsImage() as HTMLImageElement | null)
              : null)
        : null,
    )
    const wps = getActWaypoints(this.selectedActTab)

    for (let i = 0; i < wps.length; i++) {
      const wp = wps[i]!
      const rowY = getWaypointRowOffsetY(i)
      const wy = oy + rowY
      const isHovered = this.hoveredWaypointIdx === i
      const isUnlocked = this.isWaypointUnlocked(wp)
      const isCurrent = isUnlocked && this.isCurrentWaypoint(wp)

      if (isUnlocked) {
        const waypointIconsImg = this.assertValidUiImage(
          assets.waypointIconsImg !== undefined ? assets.waypointIconsImg : this.getWaypointIconsImage(),
          'waypointIconsImg',
        )
        // 1.13c (issue #933): frames 1/4 are the pressed cells — shown only while the
        // row is held down; hovering keeps the raised icon and only brightens the label.
        const isPressed = this.pressedWaypointIdx === i
        const iconFrameIdx = isCurrent ? (isPressed ? 1 : 0) : (isPressed ? 4 : 3)
        const iconSx = iconFrameIdx * 30
        ctx.drawImage(waypointIconsImg, iconSx, 0, 30, 30, ox + 17, wy + 1, 30, 30)
      }

      const wpName = resolveWaypointName(wp.levelId, this.lang)
      font.drawText(ctx, wpName, ox + 80, oy + getWaypointTextOffsetY(i), {
        font: 'fontexocet10',
        color: isUnlocked ? (isHovered ? 'white' : 'gold') : 'gray',
      })
    }
  } else if (kind === 'stash') {
    if (assets.stashBgImg) ctx.drawImage(assets.stashBgImg, ox, oy)
    // D2Client.dll 0x6FB3CFB0(0) (`0x6FB3D137..0x6FB3D2DF`):
    // Draws Panel\goldcoinbtn.dc6 at (ox + 0x4B, oy + 22 LoD / oy + 218 Classic) with pressed frame 1 & y+1,
    // and plain '%d' STAT_GOLDBANK left-aligned in Font16 at (ox + 0xA5, oy + 40 LoD / oy + 236 Classic).
    drawPanelGoldBox113c(ctx, font, 0, {
      ox,
      oy,
      gold: this.stashGold,
      goldCoinBtnImg:
        assets.goldCoinBtnImg !== undefined ? assets.goldCoinBtnImg : this.getGoldCoinBtnImage(),
      pressed: this.pressedStashGoldButton,
      expansion: this.gameExpansion,
      lang: this.lang,
    })

    if (this.stashDepositAllEnabled) drawStashDepositAllButton(ctx, font, ox, oy, this.lang === 'ENG' ? 'Deposit All' : '全部存入')

    // Stash grid cell borders (6x4 Classic / 6x8 LoD per D2Client.dll 0x6FB458FF..0x6FB4590F)
    const stashOrigin = getStashGridOrigin113c(this.gameExpansion)
    for (let r = 0; r < stashOrigin.rows; r++) {
      for (let c = 0; c < stashOrigin.cols; c++) {
        const cx = stashOrigin.x + c * stashOrigin.cellPx
        const cy = stashOrigin.y + r * stashOrigin.cellPx
        ctx.strokeStyle = 'rgba(64, 52, 38, 0.4)'
        ctx.strokeRect(cx + 0.5, cy + 0.5, stashOrigin.cellPx - 1, stashOrigin.cellPx - 1)
      }
    }

    // Draw items stored in stash
    const playerCtx = this.getEffectivePlayerContext()
    const stashCursorItem = (assets.inventory ?? this.activePlayerInventory)?.cursorItem ?? null
    const hasCursorItem = Boolean(stashCursorItem)
    const atlas =
      this.stashItems.length > 0
        ? this.assertValidUiImage(
            assets.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
            'itemsAtlasImg',
          )
        : (assets.itemsAtlasImg ?? null)
    for (const placed of this.stashItems) {
      const gx = stashOrigin.x + placed.col * stashOrigin.cellPx
      const gy = stashOrigin.y + placed.row * stashOrigin.cellPx
      const gw = placed.item.invWidth * stashOrigin.cellPx
      const gh = placed.item.invHeight * stashOrigin.cellPx
      const isHovered = this.hoveredStashItem?.item.id === placed.item.id

      const tintIdx = resolveGridItemTintIndex113c(placed.item, playerCtx, {
        isHovered,
        hasCursorItem,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        stashOrigin,
        placed.col,
        placed.row,
        placed.item.invWidth,
        placed.item.invHeight,
        tintIdx,
      )

      const rect = resolveItemSpriteRect(placed.item, BAKED_UI_MANIFEST.itemRects)
      if (!rect) {
        throw new Error(`Missing item sprite rect for stash item: ${placed.item.code}`)
      }
      const scale = Math.min(gw / rect.w, gh / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = gx + Math.round((gw - dw) / 2)
      const dy = gy + Math.round((gh - dh) / 2)
      drawResolvedItemIcon(ctx, placed.item, dx, dy, dw, dh, atlas, rect)

      drawItemSocketOverlay(ctx, placed.item, gx, gy, gw, gh, {
        itemsAtlasImg: atlas,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        isHovered,
      })
    }
    // D2Client.dll 0x6fb45b9f..0x6fb45c26: held-item placement preview, after the item pass.
    drawCursorFootprintPreview113c(
      ctx,
      this.lastMouse,
      stashOrigin,
      stashCursorItem,
      this.stashItems,
      this.lastValidStashFootprint as never,
      {
        container: 'stash',
        onValidPlacement: (p) => { this.lastValidStashFootprint = p },
      },
    )
  } else if (kind === 'cube') {
    if (assets.cubeBgImg) ctx.drawImage(assets.cubeBgImg, ox, oy)

    // 3x4 Horadric Cube grid cell borders (`Inventory.txt` Transmogrify Box1)
    for (let r = 0; r < CUBE_GRID_ORIGIN.rows; r++) {
      for (let c = 0; c < CUBE_GRID_ORIGIN.cols; c++) {
        const cx = CUBE_GRID_ORIGIN.x + c * CUBE_GRID_ORIGIN.cellPx
        const cy = CUBE_GRID_ORIGIN.y + r * CUBE_GRID_ORIGIN.cellPx
        ctx.strokeStyle = 'rgba(64, 52, 38, 0.4)'
        ctx.strokeRect(cx + 0.5, cy + 0.5, CUBE_GRID_ORIGIN.cellPx - 1, CUBE_GRID_ORIGIN.cellPx - 1)
      }
    }

    // Draw items stored in Horadric Cube
    const playerCtx = this.getEffectivePlayerContext()
    const hasCursorItem = Boolean((assets.inventory ?? this.activePlayerInventory)?.cursorItem)
    const atlas =
      this.cubeItems.length > 0
        ? this.assertValidUiImage(
            assets.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
            'itemsAtlasImg',
          )
        : (assets.itemsAtlasImg ?? null)
    for (const placed of this.cubeItems) {
      const gx = CUBE_GRID_ORIGIN.x + placed.col * CUBE_GRID_ORIGIN.cellPx
      const gy = CUBE_GRID_ORIGIN.y + placed.row * CUBE_GRID_ORIGIN.cellPx
      const gw = placed.item.invWidth * CUBE_GRID_ORIGIN.cellPx
      const gh = placed.item.invHeight * CUBE_GRID_ORIGIN.cellPx
      const isHovered = this.hoveredCubeItem?.item.id === placed.item.id

      const tintIdx = resolveGridItemTintIndex113c(placed.item, playerCtx, {
        isHovered,
        hasCursorItem,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        CUBE_GRID_ORIGIN,
        placed.col,
        placed.row,
        placed.item.invWidth,
        placed.item.invHeight,
        tintIdx,
      )

      const rect = resolveItemSpriteRect(placed.item, BAKED_UI_MANIFEST.itemRects)
      if (!rect) {
        throw new Error(`Missing item sprite rect for cube item: ${placed.item.code}`)
      }
      const scale = Math.min(gw / rect.w, gh / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = gx + Math.round((gw - dw) / 2)
      const dy = gy + Math.round((gh - dh) / 2)
      drawResolvedItemIcon(ctx, placed.item, dx, dy, dw, dh, atlas, rect)

      drawItemSocketOverlay(ctx, placed.item, gx, gy, gw, gh, {
        itemsAtlasImg: atlas,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        isHovered,
      })
    }
    // D2Client.dll 0x6fb45b9f..0x6fb45c26: held-item placement preview, after the item pass.
    const cubeCursorItem = (assets.inventory ?? this.activePlayerInventory)?.cursorItem ?? null
    drawCursorFootprintPreview113c(
      ctx,
      this.lastMouse,
      CUBE_GRID_ORIGIN,
      cubeCursorItem,
      this.cubeItems,
      this.lastValidCubeFootprint as never,
      {
        container: 'cube',
        onValidPlacement: (p) => { this.lastValidCubeFootprint = p },
      },
    )

    // D2Client.dll `0x6fb49615..0x6fb49656`: Cube Close button (`buysellbtn.dc6` frame 10 or 11 at `ox + 275, oy + 383`)
    if (assets.buySellBtnImg) {
      const closeFrame = this.pressedCloseKind === 'cube' ? 11 : 10
      ctx.drawImage(
        assets.buySellBtnImg,
        closeFrame * 32,
        0,
        32,
        32,
        ox + CUBE_CLOSE_BTN_BOUNDS.relX,
        oy + CUBE_CLOSE_BTN_BOUNDS.relY,
        CUBE_CLOSE_BTN_BOUNDS.w,
        CUBE_CLOSE_BTN_BOUNDS.h,
      )
    }

    // D2Client.dll `0x6fb49657..0x6fb49698`: Cube Transmute button (`miniconvert.dc6` frame 0 or 1 at `ox + 144, oy + 260`)
    const miniConvertImg = this.assertValidUiImage(
      assets.miniConvertImg !== undefined ? assets.miniConvertImg : this.getMiniConvertImage(),
      'miniConvertImg',
    )
    const transmuteFrame = this.pressedCubeButton === 'transmute' ? 1 : 0
    ctx.drawImage(
      miniConvertImg,
      transmuteFrame * 32,
      0,
      32,
      32,
      ox + CUBE_TRANSMUTE_BTN_BOUNDS.relX,
      oy + CUBE_TRANSMUTE_BTN_BOUNDS.relY,
      CUBE_TRANSMUTE_BTN_BOUNDS.w,
      CUBE_TRANSMUTE_BTN_BOUNDS.h,
    )

    // D2Client.dll `0x6fb49720..0x6fb497c8`: Centered framed hover tooltip (`改變`/`Transmute`, `關閉`/`Close` in Font16)
    if (this.hoveredCubeButton !== null) {
      const spec =
        this.hoveredCubeButton === 'transmute' ? CUBE_TRANSMUTE_BTN_BOUNDS : CUBE_CLOSE_BTN_BOUNDS
      const hoverText = requireTbl(spec.strIdx === 3341 ? 'strUiMenu2' : 'strClose', this.lang)
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      const centerX = ox + (spec.tooltipCenterX - CUBE_PANEL_ORIGIN.x)
      const anchorY = oy + (spec.tooltipAnchorY - CUBE_PANEL_ORIGIN.y)
      const boxX = Math.round(centerX - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, centerX, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
        font: 'font16',
        color: 'white',
        align: 'center',
      })
    }

    if (this.vendorStatusMsg && performance.now() < this.vendorStatusMsg.untilMs) {
      const statusText = this.vendorStatusMsg.text
      const statusW = Math.min(316, Math.max(80, font.renderedWidth(ctx, statusText, 'font8') + 16))
      const statusH = 20
      const centerX = ox + 160
      const boxX = Math.round(centerX - statusW / 2)
      const boxY = oy + 320
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, statusW, statusH)
      font.drawText(ctx, statusText, centerX, boxY + 14, {
        font: 'font8',
        color: this.vendorStatusMsg.color,
        align: 'center',
      })
    }
  } else if (kind === 'vendor') {
    if (!this.activeVendorDescriptor || this.activeVendorDescriptor.vendorId === null) {
      throw new Error('Cannot draw vendor panel without an active vendor descriptor')
    }
    if (!assets.vendorBgImg || !assets.vendorTabsImg || !assets.buySellBtnImg) {
      throw new Error('Missing required baked UI assets for vendor panel (vendorBgImg, vendorTabsImg, buySellBtnImg)')
    }

    // D2Client.dll 0x6FB49480..0x6FB494BA: expire 500 ms vendor default-tab lock & flush deferred refresh.
    const vendorNowMs =
      assets.nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now())
    this.pollVendorTabLockExpiry(vendorNowMs)

    // 1. D2Client.dll `0x6fb45c8a–0x6fb45d63`: `buysell.dc6` 320x432 stitched background
    ctx.drawImage(assets.vendorBgImg, ox, oy)

    // 2. D2Client.dll `0x6fb458a0..0x6fb45b58`: Items on the active store page (`Inventory.txt` Monster2 grid at `ox+16, oy+63`)
    const placements = this.getActiveVendorPlacements()
    const atlas =
      placements.length > 0
        ? this.assertValidUiImage(
            assets.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
            'itemsAtlasImg',
          )
        : (assets.itemsAtlasImg ?? null)
    const playerCtx = this.getEffectivePlayerContext()
    const hasCursorItem = Boolean((assets.inventory ?? this.activePlayerInventory)?.cursorItem)
    for (const placed of placements) {
      const gx = VENDOR_GRID_ORIGIN.x + placed.col * VENDOR_GRID_ORIGIN.cellPx
      const gy = VENDOR_GRID_ORIGIN.y + placed.row * VENDOR_GRID_ORIGIN.cellPx
      const gw = placed.item.invWidth * VENDOR_GRID_ORIGIN.cellPx
      const gh = placed.item.invHeight * VENDOR_GRID_ORIGIN.cellPx
      const isHovered = this.hoveredVendorItem?.item.id === placed.item.id

      const tintIdx = resolveGridItemTintIndex113c(placed.item, playerCtx, {
        isHovered,
        hasCursorItem,
        vendorMode: this.vendorMode,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        VENDOR_GRID_ORIGIN,
        placed.col,
        placed.row,
        placed.item.invWidth,
        placed.item.invHeight,
        tintIdx,
      )

      const rect = resolveItemSpriteRect(placed.item, BAKED_UI_MANIFEST.itemRects)
      if (!rect) {
        throw new Error(`Missing item sprite rect for vendor item: ${placed.item.code}`)
      }
      const scale = Math.min(gw / rect.w, gh / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = gx + Math.round((gw - dw) / 2)
      const dy = gy + Math.round((gh - dh) / 2)
      drawResolvedItemIcon(ctx, placed.item, dx, dy, dw, dh, atlas, rect)

      drawItemSocketOverlay(ctx, placed.item, gx, gy, gw, gh, {
        itemsAtlasImg: atlas,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        isHovered,
      })
    }

    // 3. D2Client.dll `0x6fb45df1–0x6fb45e51`: button slots (`buysellbtn.dc6` at `ox + tableX - 1`, `oy + 385`)
    const btnLayout = resolveVendorButtonLayout(this.activeVendorDescriptor.hcIdx, this.vendorMode)
    for (let slot = 0; slot < btnLayout.length && slot < 4; slot++) {
      const frameIdx = this.getVendorButtonFrame(slot as 0 | 1 | 2 | 3, btnLayout)
      const drawX = ox + VENDOR_BUTTON_TABLE_X[slot]! - 1
      const drawY = oy + VENDOR_BUTTON_DRAW_Y
      ctx.drawImage(assets.buySellBtnImg, frameIdx * 32, 0, 32, 32, drawX, drawY, 32, 32)
    }

    // 4. D2Client.dll `0x6fb45e5e–0x6fb45f5d`: `buyselltabs.dc6` present tabs + Font16 `.tbl` labels (skipped in gamble mode)
    if (this.vendorMode !== 'gamble') {
      for (const tab of VENDOR_TABS) {
        if (!this.isVendorTabPresent(tab.id)) continue
        const selected = this.activeVendorTab === tab.id
        const frameIdx = selected ? tab.index : tab.index + 4
        ctx.drawImage(assets.vendorTabsImg, frameIdx * 79, 0, 79, 31, ox + tab.xOffset, oy, 79, 31)
        if (this.vendorMode === 'trade') {
          font.drawText(ctx, requireTbl(tab.tblKey, this.lang), ox + tab.centerX, oy + tab.textY, {
            font: 'font16',
            color: selected ? 'gold' : 'white',
            align: 'center',
          })
        }
      }
    }

    // 5. D2Client.dll `0x6fb494c5` -> `0x6fb3cfb0(2)` (`0x6fb3d00e..0x6fb3d0da`, `0x6fb3d25d..0x6fb3d2a0`):
    //    Bottom-left recessed box displays Stash Gold in Font16 (`#0xCF3` `'stash'` left-aligned at `ox + 21`
    //    and plain `%d` `STAT_GOLDBANK` right-aligned at `ox + 198`, baseline `oy + 374`), or temporary status toast.
    if (this.vendorStatusMsg && performance.now() < this.vendorStatusMsg.untilMs) {
      font.drawText(
        ctx,
        this.vendorStatusMsg.text,
        ox + VENDOR_STATUS_TEXT_POS.relX,
        oy + VENDOR_STATUS_TEXT_POS.relY,
        {
          font: 'font8',
          color: this.vendorStatusMsg.color,
          align: 'center',
        },
      )
    } else {
      drawPanelGoldBox113c(ctx, font, 2, {
        ox,
        oy,
        gold: this.stashGold,
        lang: this.lang,
      })
    }

    // 6. D2Client.dll `0x6fb3f260` -> D2Win #10085 (`0x6f8f33a0`): Left-anchored framed button hover text
    if (this.hoveredVendorButtonSlot !== null) {
      const slot = this.hoveredVendorButtonSlot
      const btnKind = btnLayout[slot]
      const spec = btnKind ? VENDOR_BUTTON_SPECS[btnKind] : undefined
      if (btnKind && spec?.enabled) {
        const hoverText =
          btnKind === 'repairAll'
            ? requireTbl('patchstring#95', this.lang).replace('%d', String(this.requireRepairAllCost()))
            : spec.tblKey
              ? requireTbl(spec.tblKey, this.lang)
              : isEn
                ? spec.labelEn
                : spec.labelZh
        // D2Win.dll #10110 (0x6F8F33A0 DrawPopupText): boxW = textW + 8, clamped to viewport
        const boxW = font.measureText(hoverText, 'font16') + 8
        const boxH = isEn ? 16 : 14
        const canvasW = ctx.canvas?.width || 800
        const canvasH = ctx.canvas?.height || 600
        const rawBoxX = ox + VENDOR_BUTTON_TABLE_X[slot]!
        const rawBoxY = oy + VENDOR_BUTTON_HOVER_ANCHOR_Y - boxH
        const boxX = Math.max(0, Math.min(Math.max(0, canvasW - boxW), rawBoxX))
        const boxY = Math.max(0, Math.min(Math.max(0, canvasH - boxH - 5), rawBoxY))
        ctx.fillStyle = STONE_BOX_BG_FILL
        ctx.fillRect(boxX, boxY, boxW, boxH)
        font.drawText(ctx, hoverText, boxX + 4, boxY + Math.round(boxH * 0.75), {
          font: 'font16',
          color: 'white',
          align: 'left',
        })
      }
    }
  } else if (kind === 'barkscroll') {
    // D2Client.dll `0x6fb2c380` (`BARKSCROLL_DrawBackground`) & `0x6fb2cc60` (`BARKSCROLL_Draw`):
    // 1. 4-frame stitched `scroin.dc6` background at `(ox, oy)` (`320x432`).
    const scroinBgImg =
      assets.scroinBgImg !== undefined ? assets.scroinBgImg : this.getScroinBgImage()
    if (scroinBgImg) {
      ctx.drawImage(scroinBgImg, ox, oy)
    }
    // 2. D2Client.dll `0x6fb2cd3a` (`mov eax, [ebp+8]; test eax, eax; je 0x6fb2cec6`, stdcall arg):
    //    When undeciphered (`bks`), neither `scroin2.dc6` nor `scroin3.dc6` is drawn.
    //    When deciphered (`bkd`), advance 20fps (50ms) animation (`0x6fbc3b07`) and reveal
    //    the 5 Cairn Stone rune numbers (`scroin2.dc6` frames 0..4) and starburst glows
    //    (`scroin3.dc6` frames 1..20 with `eDrawMode = 3` screen blend) in `cairnStoneOrder`.
    if (this.barkscrollDeciphered) {
      const now = assets.nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now())
      // D2Client.dll 0x6FB2CC60: start barkscrollAnimFrame at 0 on first draw and advance at 50ms steps.
      if (this.barkscrollLastTickMs === null) {
        this.barkscrollLastTickMs = now
      } else if (now - this.barkscrollLastTickMs >= 50) {
        const steps = Math.min(10, Math.floor((now - this.barkscrollLastTickMs) / 50))
        this.barkscrollLastTickMs += steps * 50
        this.barkscrollAnimFrame += steps
      }
      const scroinRunesImg =
        assets.scroinRunesImg !== undefined ? assets.scroinRunesImg : this.getScroinRunesImage()
      const scroinGlowImg =
        assets.scroinGlowImg !== undefined ? assets.scroinGlowImg : this.getScroinGlowImage()
      const order = this.cairnStoneOrder ?? [0, 1, 2, 3, 4]
      for (let stepIdx = 0; stepIdx < 5; stepIdx++) {
        const threshold = BARKSCROLL_STEP_THRESHOLDS[stepIdx]!
        if (this.barkscrollAnimFrame > threshold) {
          const delta = this.barkscrollAnimFrame - threshold
          // D2Client.dll 0x6FB2CDC7..0x6FB2CDE2: play sound 0x0A6F (2671 shrine_portal) once per rune on delta == 1.
          if ((this.barkscrollSoundPlayedMask & (1 << stepIdx)) === 0) {
            this.barkscrollSoundPlayedMask |= 1 << stepIdx
            this.onPlayUiSound?.(0x0a6f)
          }
          const stoneIdx = Math.max(0, Math.min(4, order[stepIdx] ?? stepIdx))
          if (scroinRunesImg) {
            const runePos = BARKSCROLL_RUNE_POS[stoneIdx]!
            const alpha = delta < 5 ? 0.25 : delta < 10 ? 0.5 : delta < 15 ? 0.75 : 1
            if (alpha < 1) {
              ctx.save()
              ctx.globalAlpha = alpha
              ctx.drawImage(
                scroinRunesImg,
                stepIdx * 40,
                0,
                40,
                25,
                ox + runePos.x,
                oy + runePos.y - 25,
                40,
                25,
              )
              ctx.restore()
            } else {
              ctx.drawImage(
                scroinRunesImg,
                stepIdx * 40,
                0,
                40,
                25,
                ox + runePos.x,
                oy + runePos.y - 25,
                40,
                25,
              )
            }
          }
          if (scroinGlowImg && delta <= 20) {
            const glowPos = BARKSCROLL_GLOW_POS[stoneIdx]!
            ctx.save()
            ctx.globalCompositeOperation = 'screen'
            ctx.drawImage(
              scroinGlowImg,
              (delta - 1) * 120,
              0,
              120,
              160,
              ox + glowPos.x - 150,
              oy + glowPos.y - 88,
              120,
              160,
            )
            ctx.restore()
          }
        }
      }
    }
    // 3. Close button (`buysellbtn.dc6` frame 10 at `ox + 277, oy + 387`, per `0x6fb2c3dc`;
    //    frame 11 depressed while held down, 1.13c mouse driver semantics).
    if (assets.buySellBtnImg) {
      const closeFrame = this.pressedCloseKind === 'barkscroll' ? 11 : 10
      ctx.drawImage(assets.buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 277, oy + 387, 32, 32)
    }
  } else if (kind === 'recipescroll') {
    // D2Client.dll 0x6FB3E770..0x6FB3E8CE (UI_DrawRecipeScroll):
    // Expansion-only ([0x6FBC9854] != 0); draws recipescroll.dc6 (320x432) at (ox, oy) and
    // stored scroll text [0x6FBCCC38] in font 4 (fontformal10) with stored color [0x6FBCBEF4]
    // at (ox + 0x50 = 80, oy + 0x82 = 130). Draws NO close button.
    if (!this.gameExpansion) return
    const recipeScrollBgImg =
      assets.recipeScrollBgImg !== undefined
        ? assets.recipeScrollBgImg
        : this.getRecipeScrollBgImage()
    if (recipeScrollBgImg) {
      ctx.drawImage(recipeScrollBgImg, ox, oy)
    }
    const scrollText = (
      this.recipeScrollText ||
      this.lookupQuestString('a2q2scroll', this.lang) ||
      this.resolveCanonicalQuestStateText('A2Q2EarlyReturnScrollCain', this.lang)
    )
      .replace(/^\d+\r?\n/, '')
      .trim()
    const scrollColor = (D2_COLOR_INDEX_TO_NAME[this.recipeScrollColor ?? 0] ?? 'white') as D2ColorCode
    this.drawWrappedText(ctx, font, scrollText, ox + 80, oy + 130, 192, 16, 10, 'fontformal10', scrollColor)
  } else if (kind === 'merc') {
    this.drawMercenaryPanel(ctx, ox, oy, font, {
      mercBgImg: assets.mercBgImg,
      invArmorImg: assets.invArmorImg,
      invHelmGloveImg: assets.invHelmGloveImg,
      invWeaponsImg: assets.invWeaponsImg,
      buySellBtnImg: assets.buySellBtnImg,
      itemsAtlasImg: assets.itemsAtlasImg,
      inventory: assets.inventory,
    })
  } else if (kind === 'party') {
    this.drawPartyPanel(ctx, ox, oy, font, {
      partyBgImg: assets.partyBgImg,
      partyButtonsImg: assets.partyButtonsImg,
      partyBoxesImg: assets.partyBoxesImg,
      partyBarImg: assets.partyBarImg,
      buySellBtnImg: assets.buySellBtnImg,
    })
  } else if (
    kind === 'hire' ||
    kind === 'trade' ||
    kind === 'msg'
  ) {
    this.renderActiveLeftPanel(ctx, kind, font, {
      buySellBtnImg: assets.buySellBtnImg,
    })
  }

    if (
      kind !== 'vendor' &&
      kind !== 'cube' &&
      kind !== 'quest' &&
      kind !== 'barkscroll' &&
      kind !== 'recipescroll' &&
      kind !== 'merc' &&
      kind !== 'msg' &&
      kind !== 'party' &&
      assets.buySellBtnImg
    ) {
      // Generic close `X` (stash / waypoint): frame 11 depressed while held down.
      const closeFrame = this.pressedCloseKind === kind ? 11 : 10
      ctx.drawImage(assets.buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 272, oy + 388, 32, 32)
    }

    if (kind === 'stash' && this.hoveredStashButton !== null) {
      const isGold = this.hoveredStashButton === 'gold'
      const hoverText = requireTbl(isGold ? 'strBankGoldWithdraw' : 'strClose', this.lang)
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      // D2Client.dll 0x6FB3D1F8 / 0x6FB3D23E: gold button tooltip #0x101C anchored at ox + 0x35 (53), oy + 22 (LoD) / oy + 218 (Classic).
      const anchorY = isGold ? oy + (this.gameExpansion ? 22 : 218) : oy + 384
      const boxX = isGold ? ox + 0x35 : Math.round(ox + 288 - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, isGold ? boxX + padX : ox + 288, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
        font: 'font16',
        color: 'white',
        align: isGold ? 'left' : 'center',
      })
    } else if (kind === 'waypoint' && this.hoveredWaypointClose) {
      const hoverText = requireTbl('strClose', this.lang)
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      const centerX = ox + 288
      const anchorY = oy + 384
      const boxX = Math.round(centerX - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, centerX, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
        font: 'font16',
        color: 'white',
        align: 'center',
      })
    }
}
export function drawActTabsImpl(
  this: WorldPanelsHud,
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  _font: D2FontRenderer,
  tabsImg?: HTMLImageElement | null,
  classicTabsImg?: HTMLImageElement | null,
): void {
  const validTabsImg = this.assertValidUiImage(tabsImg, 'actTabsImg')
  const useClassicSheet = Boolean(
    !this.gameExpansion &&
      classicTabsImg &&
      classicTabsImg.complete !== false &&
      (classicTabsImg.naturalWidth ?? 0) > 0,
  )
  const tabSheet = useClassicSheet ? classicTabsImg! : validTabsImg
  const tabFrameW = useClassicSheet ? CLASSIC_WAYPOINT_TAB_LAYOUT.frameWidth : ACT_TAB_LAYOUT.frameWidth
  const tabFrameH = useClassicSheet ? CLASSIC_WAYPOINT_TAB_LAYOUT.height : ACT_TAB_LAYOUT.height
  const tabOffsets = this.gameExpansion
    ? ACT_TAB_LAYOUT.offsets
    : CLASSIC_WAYPOINT_TAB_LAYOUT.offsets
  // 1.13c (`0x6FB5B0EF..0x6FB5B135`): only acts reached in this difficulty get a tab (max 4 in Classic, 5 in Expansion).
  const maxTabs = this.gameExpansion ? ACT_TAB_LAYOUT.count : CLASSIC_WAYPOINT_TAB_LAYOUT.count
  const visibleCount = Math.min(maxTabs, this.visibleActTabCount())
  if (this.selectedActTab > visibleCount) {
    this.selectedActTab = visibleCount
    this.selectedQuestIdx = -1
  }
  for (let i = 0; i < visibleCount; i++) {
    const act = i + 1
    const active = this.selectedActTab === act
    const frameIdx = active ? i * 2 : i * 2 + 1
    const sx = frameIdx * tabFrameW
    const tx = ox + (tabOffsets[i] ?? (ACT_TAB_LAYOUT.startXOffset + i * ACT_TAB_LAYOUT.strideX))
    ctx.drawImage(
      tabSheet,
      sx,
      0,
      tabFrameW,
      tabFrameH,
      tx,
      oy + ACT_TAB_LAYOUT.topYOffset,
      tabFrameW,
      tabFrameH,
    )
  }
}
export function drawWrappedTextImpl(
  this: WorldPanelsHud,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number,
  maxLines = 10,
  fontName: D2FontName = 'fontformal12',
  color: D2ColorCode = 'white',
): void {
  const paragraphs = text.split(/\r?\n/)
  let curY = y
  let linesDrawn = 0

  for (const p of paragraphs) {
    if (linesDrawn >= maxLines) break
    const rawTokens = p.match(/\s*[\x21-\xff]+|\s*[^\s\x21-\xff]/g) ?? []
    let line = ''
    for (const rawToken of rawTokens) {
      const trimmed = rawToken.trimStart()
      const candidate = line ? `${line}${rawToken.startsWith(' ') ? ' ' : ''}${trimmed}` : trimmed
      if (line && font.measureText(candidate, fontName) > maxW) {
        if (linesDrawn + 1 >= maxLines) {
          const truncated = line.slice(0, Math.max(0, line.length - 2)) + '...'
          font.drawText(ctx, truncated, x, curY, { font: fontName, color })
          return
        }
        font.drawText(ctx, line, x, curY, { font: fontName, color })
        linesDrawn++
        curY += lineH
        line = trimmed
      } else {
        line = candidate
      }
      while (line && font.measureText(line, fontName) > maxW && line.length > 1) {
        let splitIdx = 1
        while (splitIdx < line.length && font.measureText(line.slice(0, splitIdx + 1), fontName) <= maxW) {
          splitIdx++
        }
        if (linesDrawn + 1 >= maxLines) {
          const truncated = line.slice(0, Math.max(1, splitIdx - 2)) + '...'
          font.drawText(ctx, truncated, x, curY, { font: fontName, color })
          return
        }
        font.drawText(ctx, line.slice(0, splitIdx), x, curY, { font: fontName, color })
        linesDrawn++
        curY += lineH
        line = line.slice(splitIdx)
      }
    }
    if (line && linesDrawn < maxLines) {
      font.drawText(ctx, line, x, curY, { font: fontName, color })
      linesDrawn++
      curY += lineH
    }
  }
}
/**
 * D2Client.dll `useitem.cpp` draw (`0x6fb4f460` + item `0x6fb4fb00`), see {@link USE_ITEM_LAYOUT}.
 * Coordinates are absolute (left-dock local) screen coordinates.
 */
export function drawUseItemPanelImpl(
  this: WorldPanelsHud,
  ctx: CanvasRenderingContext2D,
  panel: UseItemPanelKind,
  fontRenderer: D2FontRenderer | null | undefined,
  assets:
    | {
        horadricBgImg?: HTMLImageElement | null | undefined
        upgradeBgImg?: HTMLImageElement | null | undefined
        buySellBtnImg?: HTMLImageElement | null | undefined
        itemsAtlasImg?: HTMLImageElement | null | undefined
      }
    | undefined,
): void {
  if (!fontRenderer) throw new Error(`useitem panel '${panel}' requires a D2FontRenderer (font16)`)
  const L = USE_ITEM_LAYOUT

  // 1. Inset: menu\horadricback (mode 0) or menu\upgrade (mode 1), bottom-left anchored at (105, 270).
  const insetImg = this.assertValidUiImage(
    panel === 'orifice'
      ? assets?.horadricBgImg !== undefined
        ? assets.horadricBgImg
        : this.getHoradricBgImage()
      : assets?.upgradeBgImg !== undefined
        ? assets.upgradeBgImg
        : this.getUpgradeBgImage(),
    panel === 'orifice' ? 'horadricBgImg' : 'upgradeBgImg',
  )
  ctx.drawImage(insetImg, L.inset.x, L.inset.bottomY - L.inset.height, L.inset.width, L.inset.height)

  // 2. buysellbtn buttons (frame 16 checkmark / frame 10 close, +1 while pressed).
  const btnImg = this.assertValidUiImage(
    assets?.buySellBtnImg !== undefined ? assets.buySellBtnImg : this.getBuySellBtnImage(),
    'buySellBtnImg',
  )
  for (let i = 0; i < L.buttons.length; i++) {
    const b = L.buttons[i]!
    const frame = b.frame + (this.pressedUseItemButton === i ? 1 : 0)
    ctx.drawImage(btnImg, frame * 32, 0, 32, 32, b.drawX, b.drawY - 32, 32, 32)
  }

  // 3. Button hover label (D2GFX #10014 TRANS75 black box + font16 white text).
  const hovered = this.hoveredUseItemButton
  if (hovered !== null) {
    const b = L.buttons[hovered]!
    const label = requireTbl(USE_ITEM_BUTTON_TBL[panel][hovered], this.lang)
    const meta = fontRenderer.getFontMeta('font16')
    if (!meta) throw new Error('useitem button label requires font16 metrics (D2Win #10083 nHeight)')
    const w = fontRenderer.measureText(label, 'font16')
    const half = Math.trunc(w / 2)
    const x1 = b.drawX - half + 10
    const y1 = b.drawY - meta.lineHeight - 42
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillRect(x1, y1, w + 12, meta.lineHeight + 6)
    fontRenderer.drawText(ctx, label, b.drawX - half + 16, b.drawY - 38, { font: 'font16', color: 'white' })
  }

  // 4. Mode-1 instruction text (Charsi / Larzuk / Anya), font16 gold, wrapped at 300 px.
  if (panel !== 'orifice') {
    const text = requireTbl(USE_ITEM_INSTRUCTION_TBL[panel], this.lang)
    const lines = wrapUseItemText(fontRenderer, text, L.text.wrapWidth)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const w = fontRenderer.measureText(line, 'font16')
      fontRenderer.drawText(ctx, line, L.text.centerX - Math.trunc(w / 2), L.text.firstBaselineY + i * L.text.lineStep, {
        font: 'font16',
        color: 'gold',
      })
    }
  }

  // 5. Placed item (`D2Client.dll 0x6FB4FB2D..0x6FB4FC18`): drawn ONLY when state === 2 (hidden during state 3
  //    confirmation wait), 1:1 at x = 167 - (w >> 1), y = 106 + (h < 112 ? (114 - h) >> 1 : 0) via DrawItemGfx
  //    with NO socket overlay.
  const item = this.questRewardItem
  if (item && !this.itemAcceptWaiting) {
    const rect = resolveItemSpriteRect(item, BAKED_UI_MANIFEST.itemRects)
    if (!rect) throw new Error(`useitem panel: no baked inventory sprite for item code '${item.code}'`)
    const atlasImg = this.assertValidUiImage(
      assets?.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
      'itemsAtlasImg',
    )
    const dx = L.item.centerX - (rect.w >> 1)
    const dy = L.item.top + (rect.h < L.item.tallThreshold ? (L.item.boxH - rect.h) >> 1 : 0)
    drawResolvedItemIcon(ctx, item, dx, dy, rect.w, rect.h, atlasImg, rect)
  }

  // 6. State 3: wait popup [0x6FBBB224] created by the confirm (D2Client.dll 0x6FB4F853..0x6FB4F8C3)
  //    via 0x6FB53E40(0x96, 0x82, cb=0x6FB4F430, ...) storing [esi+0x24]=150, [esi+0x28]=130, with the
  //    single line TBL 0x0D19 ("Waiting for confirmation of transaction...") and no button.
  if (this.itemAcceptWaiting) {
    const waitText = requireTbl('string#3353', this.lang)
    const measuredW =
      typeof fontRenderer.measureText === 'function' ? fontRenderer.measureText(waitText, 'font16') : waitText.length * 10
    const boxW = Math.min(Math.max(300, Math.ceil(measuredW) + 36), Math.max(300, this.viewportWidth - 16))
    const boxH = 72
    const boxX = Math.max(8, Math.min(Math.max(8, this.viewportWidth - boxW - 8), 150))
    const boxY = Math.max(8, Math.min(Math.max(8, this.viewportHeight - boxH - 8), 130))
    const boxPiecesImg = this.getBoxPiecesImage()
    if (boxPiecesImg) {
      drawStoneBoxFrame(ctx, boxX, boxY, boxW, boxH, boxPiecesImg)
    } else {
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
    }
    fontRenderer.drawText(ctx, waitText, boxX + Math.round(boxW / 2), boxY + Math.round(boxH / 2), {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
}
/**
 * Render left-side panels (`merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`).
 */
export function renderActiveLeftPanelImpl(
  this: WorldPanelsHud,
  ctx: CanvasRenderingContext2D,
  panelOverride?: WorldPanelType,
  fontRenderer?: D2FontRenderer | null,
  assets?: {
    borderLeftImg?: HTMLImageElement | null | undefined
    boxPiecesImg?: HTMLImageElement | null | undefined
    focus16Img?: HTMLImageElement | null | undefined
    textSlidImg?: HTMLImageElement | null | undefined
    horadricBgImg?: HTMLImageElement | null | undefined
    upgradeBgImg?: HTMLImageElement | null | undefined
    buySellBtnImg?: HTMLImageElement | null | undefined
    mercBgImg?: HTMLImageElement | null | undefined
    invArmorImg?: HTMLImageElement | null | undefined
    invHelmGloveImg?: HTMLImageElement | null | undefined
    invWeaponsImg?: HTMLImageElement | null | undefined
    tradeBgImg?: HTMLImageElement | null | undefined
    tradeBtnImg?: HTMLImageElement | null | undefined
    goldCoinBtnImg?: HTMLImageElement | null | undefined
    partyBgImg?: HTMLImageElement | null | undefined
    partyButtonsImg?: HTMLImageElement | null | undefined
    partyBoxesImg?: HTMLImageElement | null | undefined
    partyBarImg?: HTMLImageElement | null | undefined
    itemsAtlasImg?: HTMLImageElement | null | undefined
    inventory?: InventoryPanel | null | undefined
  },
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const panel = panelOverride ?? this._activePanel
  if (panel === 'none') return

  if (panel === 'hire') {
    this.drawHireMercDialog(ctx, fontRenderer, assets, screenWidth, screenHeight)
    return
  }

  if (panel === 'merc') {
    const ox = screenWidth <= 640 ? 0 : 80
    const oy = screenWidth <= 640 ? 0 : 60
    this.drawMercenaryPanel(ctx, ox, oy, fontRenderer, assets)
    return
  }

  if (panel === 'trade') {
    const ox = screenWidth <= 640 ? 0 : 80
    const oy = screenWidth <= 640 ? 0 : 60
    this.drawTradePanel(ctx, ox, oy, fontRenderer, assets, screenWidth, screenHeight)
    return
  }

  if (panel === 'party') {
    const ox = screenWidth <= 640 ? 0 : 80
    const oy = screenWidth <= 640 ? 0 : 60
    this.drawPartyPanel(ctx, ox, oy, fontRenderer, assets)
    return
  }

  if (panel === 'msg') {
    // D2Client.dll 0x6fb2c770 (`MSG_OpenMessageLog`) + 0x6fb53840 (`D2Dialog_Draw`) + 0x6fb17fd0 (`D2TextSlid_Draw`):
    // - Outer D2Dialog stone frame: `x = 5, y = 30, w = screenWidth - 20, h = screenHeight - 130`
    // - Line 0 Title: `.tbl` `0x0FC3` ("Message Log" / "訊息紀錄") centered at `y = 30 + 21 = 51` in `font16` gold (`color = 4`)
    // - Inner D2TextSlid box: `x = 5, y = 65, w = screenWidth - 20, h = screenHeight - 200`
    //   - Text entries wrapped to `boxW - 50` in `font16`, drawn at `x = 5 + 32 = 37`, baseline `y = 65 + 25 + i * 16`
    //   - Scrollbar (`textslid.dc6`): `sliderX = boxX + boxW - 18`, `sliderTopY = boxY + 3` (`68`)
    // - Line 1 Close: `.tbl` `0x1030` ("Close" / "關閉") centered at `y = 51 + (screenHeight - 165) = screenHeight - 114`
    //   in `font16`, `'blue'` (`3`) when hovered else `'white'` (`0`).
    const frameX = 5
    const frameY = 30
    const frameW = Math.max(320, screenWidth - 20)
    const frameH = Math.max(240, screenHeight - 130)
    const boxX = 5
    const boxY = 65
    const boxW = frameW
    const boxH = Math.max(160, screenHeight - 200)
    const isEn = this.lang === 'ENG' || this.language === 'en'

    const boxPiecesImg =
      assets && assets.boxPiecesImg !== undefined ? assets.boxPiecesImg : this.getBoxPiecesImage()
    const textSlidImg =
      assets && assets.textSlidImg !== undefined ? assets.textSlidImg : this.getTextSlidImage()

    if (boxPiecesImg) {
      drawStoneBoxFrame(ctx, frameX, frameY, frameW, frameH, boxPiecesImg, true)
      drawStoneBoxFrame(ctx, boxX, boxY, boxW, boxH, boxPiecesImg, false)
    } else {
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(frameX + 1, frameY, frameW - 2, frameH - 2)
      ctx.strokeStyle = '#6c5838'
      ctx.strokeRect(frameX, frameY, frameW, frameH)
      ctx.strokeRect(boxX, boxY, boxW, boxH)
    }

    const header =
      resolveChatTblIndex(0x0fc3, this.lang) ||
      lookupTbl('strpanel7', this.lang) ||
      (isEn ? 'Message Log' : '訊息紀錄')
    const closeLabel =
      resolveChatTblIndex(0x1030, this.lang) ||
      lookupTbl('strClose', this.lang) ||
      (isEn ? 'Close' : '關閉')
    const font = fontRenderer ?? this.font ?? this.defaultFont

    const drawMsgText = (
      text: string,
      x: number,
      y: number,
      colorCode: D2ColorCode = 'gold',
      align: 'left' | 'center' | 'right' = 'left',
      fontName: D2FontName = this.messageLogDefaultFont,
    ) => {
      if (font && typeof font.drawText === 'function') {
        font.drawText(ctx, text, x, y, {
          font: fontName,
          color: colorCode,
          align,
          lang: isEn ? 'ENG' : 'CHI',
        })
      } else if (typeof ctx.fillText === 'function') {
        ctx.fillText(text, x, y)
      }
    }

    const resolveEntryFont113c = (entryFont: number | D2FontName | undefined): D2FontName => {
      if (entryFont === undefined || entryFont === 0x0e) return this.messageLogDefaultFont
      if (typeof entryFont === 'string') return entryFont
      switch (entryFont) {
        case 0: return 'font8'
        case 1: return 'font16'
        case 2: return 'font30'
        case 3: return 'font42'
        case 6: return 'font6'
        case 8: return 'fontformal12'
        case 9: return 'fontformal10'
        case 10: return 'fontformal11'
        case 11: return 'fontexocet10'
        case 12: return 'fontexocet8'
        case 13: return 'fontingamechat'
        default: return this.messageLogDefaultFont
      }
    }

    // D2Client.dll 0x6FB2C7DF..0x6FB2C82C: Outer D2Dialog Title (0x0FC3) & Close (0x1030) inherit font16 (font 1),
    // while inner D2TextSlid entries default to font 0x0D (`fontingamechat`, `0x6FB2C860`).
    const centerX = frameX + Math.floor(frameW / 2)
    drawMsgText(header, centerX, frameY + 21, 'gold', 'center', 'font16')

    const maxWrapW = Math.max(160, boxW - 50)
    const defaultFontName = this.messageLogDefaultFont
    const allLines: Array<{ readonly line: WrappedChatLine113c; readonly entryIdx: number; readonly fontName: D2FontName }> = []
    const entryCount = Math.min(this.messageLogEntries.length, 0x80)
    for (let entryIdx = 0; entryIdx < entryCount; entryIdx += 1) {
      const entry = this.messageLogEntries[entryIdx]!
      const fontName = resolveEntryFont113c(entry.font)
      const measureFn = (s: string) =>
        font && typeof font.measureText === 'function' ? font.measureText(s, fontName) : s.length * 8
      const wrapped = wrapChatText113c(entry.text, measureFn, maxWrapW, entry.color ?? 0)
      for (const wLine of wrapped) {
        allLines.push({ line: wLine, entryIdx, fontName })
      }
    }

    // D2Client.dll 0x6FB17E59 (`[0x180766] = 14`), `0x6FB17E31` (`[0x18076A] = 2`), `0x6FB18187..0x6FB1819B`:
    // `y = boxY + 25 + lineIdx * 14 + entryIdx * entrySpacing` (equals `i * 16` for single-line entries).
    const lineStep = 14
    const entrySpacing = this.messageLogEntrySpacing
    const maxVisible = Math.max(1, Math.floor((boxH - 32) / Math.max(1, lineStep + entrySpacing)))
    const maxOffset = Math.max(0, allLines.length - maxVisible)
    const clampedOffset = Math.max(0, Math.min(maxOffset, this.messageLogScrollOffset))
    const startIdx = Math.max(0, allLines.length - maxVisible - clampedOffset)
    const visibleSlice = allLines.slice(startIdx, startIdx + maxVisible)

    const textX = boxX + 32
    const firstLineBaselineY = boxY + 25
    let entryTransitions = 0
    let prevEntryIdx = visibleSlice.length > 0 ? visibleSlice[0]!.entryIdx : -1
    for (let i = 0; i < visibleSlice.length; i++) {
      const item = visibleSlice[i]!
      if (i > 0 && item.entryIdx !== prevEntryIdx) {
        entryTransitions += 1
        prevEntryIdx = item.entryIdx
      }
      // D2Client.dll 0x6FB1814C..0x6FB18161: selected entry highlights blue (`color = 3`) when selectable.
      const isSelected = this.messageLogSelectable && this.messageLogSelectedIndex === item.entryIdx
      const colorName: D2ColorCode = isSelected
        ? 'blue'
        : ((D2_COLOR_INDEX_TO_NAME[item.line.color] ?? 'white') as D2ColorCode)
      const baselineY = firstLineBaselineY + i * lineStep + entryTransitions * entrySpacing
      drawMsgText(item.line.text, textX, baselineY, colorName, 'left', item.fontName || defaultFontName)
    }

    // D2Client.dll 0x6FB18047..0x6FB180F8 (`D2TextSlid_Draw` scrollbar using `textslid.dc6`):
    // Up arrow: `9` normal / `11` (`9 + 2`) pressed; Down arrow: `8` normal / `10` (`8 + 2`) pressed.
    const sliderX = boxX + boxW - 18
    const sliderTopY = boxY + 3
    const trackSegments = Math.max(1, Math.floor((boxH - 16) / 12) - 1)
    const downArrowY = sliderTopY + 12 + trackSegments * 12
    const upArrowFrame = this.messageLogPressedArrow === 'up' ? 11 : 9
    const downArrowFrame = this.messageLogPressedArrow === 'down' ? 10 : 8
    if (textSlidImg) {
      const fw = 12
      const fh = 13
      const drawSliderFrame = (frameIdx: number, dx: number, dy: number) => {
        ctx.drawImage(textSlidImg, frameIdx * fw, 0, fw, fh, dx, dy, fw, fh)
      }
      drawSliderFrame(upArrowFrame, sliderX, sliderTopY)
      for (let i = 0; i < trackSegments; i++) {
        drawSliderFrame(13, sliderX, sliderTopY + 12 + i * 12)
      }
      drawSliderFrame(downArrowFrame, sliderX, downArrowY)
      if (allLines.length > maxVisible) {
        const thumbMaxYOffset = Math.max(0, (trackSegments - 3) * 12)
        const thumbRatio = maxOffset > 0 ? startIdx / maxOffset : 1
        const thumbY = sliderTopY + 12 + Math.round(thumbRatio * thumbMaxYOffset)
        drawSliderFrame(16, sliderX - 1, thumbY)
        drawSliderFrame(14, sliderX - 1, thumbY + 12)
        drawSliderFrame(15, sliderX - 1, thumbY + 24)
      }
    }

    // D2Client.dll 0x6FB1832B..0x6FB18423: held-arrow auto-repeat while cursor stays inside arrow rect;
    // increments `[ebx+0x18076e]` and repeats when `counter !== 0 && counter % 10 !== 0`.
    if (this.messageLogPressedArrow !== null && this.lastMouse !== null) {
      const mx = this.lastMouse.x
      const my = this.lastMouse.y
      const inArrowX = mx > sliderX && mx < sliderX + 16
      const inUp = this.messageLogPressedArrow === 'up' && inArrowX && my > sliderTopY && my < sliderTopY + 12
      const inDown = this.messageLogPressedArrow === 'down' && inArrowX && my > downArrowY && my < downArrowY + 12
      if (inUp || inDown) {
        this.messageLogRepeatCounter = (this.messageLogRepeatCounter + 1) >>> 0
        if (this.messageLogRepeatCounter !== 0 && this.messageLogRepeatCounter % 10 !== 0) {
          this.scrollMessageLog(inUp ? 1 : -1)
        }
      }
    }

    // D2Client.dll 0x6fb2c801..0x6fb2c82c & 0x6fb2c8d8: Line 1 "Close" (`0x1030`) in font16 at `y = screenHeight - 114`
    const closeY = frameY + 21 + (screenHeight - 165)
    const closeColor: D2ColorCode = this.messageLogCloseHovered ? 'blue' : 'white'
    drawMsgText(closeLabel, centerX, closeY, closeColor, 'center', 'font16')
    return
  }

  if (isUseItemPanel(panel)) {
    this.drawUseItemPanel(ctx, panel, fontRenderer, assets)
    return
  }
}
