/**
 * Vendor, inventory, paperdoll, container grid click forwarding, and skill allocation handler.
 */

import { isAutoBeltablePotion } from '../belt.ts'
import { isAuraSkill, isLeftUsableSkill, isPassiveSkill } from '../hotkeys.ts'
import type { HudCommandSink, HudContext } from '../hud-context.ts'
import { serverItemIdOf } from '../hud-helpers.ts'
import {
  EQUIP_SLOTS_ENTRIES,
  EQUIP_SLOTS_KEYS,
  EQUIP_SLOTS_LAYOUT,
  INV_GRID_ORIGIN,
  WEAPON_SWAP_TABS_BOUNDS,
  areHandSlotItemsCompatible,
  canPlayerUseUiItem,
  computeCursorItemGridPlacement,
  isItemAllowedInSlot,
  isScrollForTome,
  isSocketableUiItem,
  isTwoHandedForClass,
  isUiItemUnidentified,
  isUsableRightClickItem,
  type EquipSlotId,
  type UiInventoryItem,
} from '../inventory.ts'
import { CUBE_GRID_ORIGIN, getStashGridOrigin113c } from '../panels/panel-layout-constants.ts'
import type { HudTradeItemView } from '../world-panels-context.ts'
import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import { calculateManaCost } from '../../../common/skills/skill-calc-engine.ts'
import { getSkillName } from '../../../common/skills/skills-meta.ts'

/**
 * Inventory click while a store is open and the sell / repair cursor is armed (D2Client 0x6fb472d0):
 * right-click disarms; sell sends `0x33` for the bag item; repair sends `0x35` for the bag or equipped item.
 * Returns `false` in the idle / buy state so the click picks up / places items as usual.
 */
export function handleVendorInventoryClick(
  hud: HudContext,
  x: number,
  y: number,
  isRightClick: boolean,
  isCtrlClick = false,
  viewportX: number = hud.mouseX,
  viewportY: number = hud.mouseY,
): boolean {
  const requireSink = (action: string): HudCommandSink => hud.requireSink(action)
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
  hud: HudContext,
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
        hud.forwardGridClick(0, placement.rawCol, placement.rawRow, boxTarget, false)
        return true
      }
      if (
        placement.directHit &&
        (isScrollForTome(cursor.code, placement.directHit.item.code) ||
          (isSocketableUiItem(cursor) &&
            (placement.directHit.item.sockets ?? 0) >
              (placement.directHit.item.socketedItems?.length ?? 0)))
      ) {
        hud.forwardGridClick(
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
      hud.forwardGridClick(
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
    hud.forwardGridClick(0, col, row, hit?.item ?? null, isRightClick, isShiftClick)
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
        hud.playCantUseSound()
        return true
      }

      hud.playItemDropUiSound(cursor)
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
  hud: HudContext,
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
          hud.playCantCarrySound()
          return
        }
        hud.playItemDropUiSound(cursor)
        if (sink.onItemToCube) sink.onItemToCube(cursorId, targetId)
        else sink.itemToCube?.(cursorId, targetId)
        return
      }
      if (isScrollForTome(cursor.code, hitItem.code)) {
        hud.playItemDropUiSound(cursor)
        if (sink.onScrollToBook) sink.onScrollToBook(cursorId, targetId)
        else sink.scrollToBook?.(cursorId, targetId)
        return
      }
      if (isSocketableUiItem(cursor) && (hitItem.sockets ?? 0) > (hitItem.socketedItems?.length ?? 0)) {
        hud.playItemDropUiSound(cursor)
        if (sink.onSocketItem) sink.onSocketItem(cursorId, targetId)
        else sink.socketItem?.(cursorId, targetId)
        return
      }
      hud.playItemDropUiSound(cursor)
      if (sink.onSwapContainerItem) {
        sink.onSwapContainerItem(cursorId, targetId, col, row, buffer)
      } else if (sink.swapContainerItem) {
        sink.swapContainerItem(cursorId, targetId, col, row, buffer)
      } else {
        sink.placeCursorItem(cursorId, col, row, buffer)
      }
      return
    }
    hud.playItemDropUiSound(cursor)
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
        hud.playCantCarrySound?.()
        return
      }
      // 2) If Horadric Cube is open, quick-transfer to first available Cube slot (buffer 3).
      if (hud.leftPanel === 'cube') {
        const hitCode = (hitItem.code ?? '').trim().toLowerCase()
        if (hitCode === 'box' || hitCode === 'cube') {
          hud.playCantCarrySound?.()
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
        hud.playCantCarrySound?.()
        return
      }
      // 2b) If Trade panel is open, quick-transfer to first available Self Trade Grid slot (buffer 2).
      if (hud.leftPanel === 'trade' && Boolean(hud.trade?.active)) {
        const selfItems: readonly HudTradeItemView[] = hud.worldPanels.trade?.selfItems ?? hud.worldPanels.trade?.myItems ?? []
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
        hud.playCantCarrySound?.()
        return
      }
      // 3) Otherwise, if item is a beltable potion, send C2S 0x63 ItemToBelt (`0x6fb49fb0` -> `0x6fb47240`).
      if (isAutoBeltablePotion(hitItem)) {
        if (hud.belt.canAutoPlacePotion(hitItem)) {
          if (sink.onAutoBeltItem) sink.onAutoBeltItem(itemId)
          else if (sink.autoBeltItem) sink.autoBeltItem(itemId)
          else sink.pickupItemToCursor(itemId)
        } else {
          hud.playCantCarrySound?.()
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
      hud.playCantCarrySound?.()
      return
    }
    sink.pickupItemToCursor(itemId)
  } else if (hitItem && isRightClick) {
    const hitCode = (hitItem.code ?? '').trim().toLowerCase()
    if (buffer === 0 && (hitCode === 'isc' || hitCode === 'ibk')) {
      if (hud.inventory.startIdentifyMode(hitItem, 'inventory')) {
        hud.playItemUseUiSound(hitItem)
        const itemId = serverItemIdOf(hitItem)
        hud.pendingIdentifyScrollId = itemId
        if (sink.onUseInventoryItem) sink.onUseInventoryItem(itemId)
        else sink.useItem(itemId)
      }
      return
    }
    if (isUsableRightClickItem(hitItem.code)) {
      hud.playItemUseUiSound(hitItem)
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
        hud.playCantCarrySound?.()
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
        hud.playCantCarrySound?.()
        return
      }
      if (hud.leftPanel === 'trade' && Boolean(hud.trade?.active)) {
        const selfItems: readonly HudTradeItemView[] = hud.worldPanels.trade?.selfItems ?? hud.worldPanels.trade?.myItems ?? []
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
        hud.playCantCarrySound?.()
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
      hud.playCantCarrySound?.()
      return
    }
  } else if (hitItem) {
    // item_pickup (235) comes from the S2C cursor event (D2Client.dll 0x6fb328d9), not here (#991).
    sink.pickupItemToCursor(serverItemIdOf(hitItem))
  }
}

export function handleSkillAllocated(hud: HudContext, skillId: number, count = 1): void {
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
