import type { WorldPanelsContext } from '../../world-panels-context.ts'
import {
  classifyHandSlotItem,
  computeCursorItemGridPlacement,
  getInventoryLayout,
  type UiInventoryItem,
} from '../../inventory.ts'
import {
  WAYPOINT_CLOSE_BTN_BOUNDS_113C,
  isInsideWaypointRowHit113c,
  getStashGridOrigin113c,
  getStashGoldBtnHit113c,
  CUBE_GRID_ORIGIN,
  VENDOR_GRID_ORIGIN,
  isUseItemPanel,
  USE_ITEM_LAYOUT,
  hitTestUseItemButton,
  hitTestUseItemSlot,
} from '../panel-layout-constants.ts'
import { getActWaypoints, getWaypointRowOffsetY } from '../quest-waypoint-data.ts'
import { isInsideRelRect } from './left-dock-shared.ts'

export function handleMouseMoveImpl(this: WorldPanelsContext, logicalX: number, logicalY: number): void {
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
    const headItem = (m.headItem ?? eq?.helm ?? eq?.head ?? null) as UiInventoryItem | null
    const bodyItem = (m.bodyItem ?? eq?.armor ?? eq?.torso ?? null) as UiInventoryItem | null
    const weaponItem = (m.weaponItem ?? eq?.weapon1 ?? eq?.rightHand ?? null) as UiInventoryItem | null
    const shieldItem = (m.shieldItem ?? eq?.weapon2 ?? eq?.leftHand ?? null) as UiInventoryItem | null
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
      const hit = items.find((it) => {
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
