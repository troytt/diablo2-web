import { BAKED_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'
import type { D2FontRenderer } from '../font.ts'
import {
  EQUIP_SLOTS_ENTRIES,
  EQUIP_SLOTS_LAYOUT,
  INV_CLOSE_BTN_BOUNDS,
  INV_GOLD_BTN_BOUNDS,
  INV_GRID_ORIGIN,
  INV_PANEL_ORIGIN,
  WEAPON_SWAP_TABS_BOUNDS,
  drawPanelGoldBox113c,
  hasAnyOwnKey,
} from './inventory-layout.ts'
import type { InventoryPanelDrawAssets, InventoryPanelDrawContext } from './inventory-types.ts'
import type { UiInventoryItem } from '../../../common/items/inventory-model.ts'
import {
  drawCursorFootprintPreview113c,
  drawGridItemBackdropCells113c,
  resolveGridItemTintIndex113c,
  resolvePaperdollSlotBackgroundFill,
} from './item-stacks-and-rules.ts'
import { drawItemSocketOverlay } from './socket-overlay.ts'
import { drawResolvedItemIcon } from '../item-icon-renderer.ts'
import { reportMissingArt } from '../../config/missing-art.ts'
import { requireTbl } from '../../i18n/lang.ts'
import { resolveItemSpriteRect } from '../../../common/items/item-sprite-resolver.ts'

export function drawInventoryPanel(
  panel: InventoryPanelDrawContext,
  ctx: CanvasRenderingContext2D,
  assets: InventoryPanelDrawAssets,
  font: D2FontRenderer,
): void {
  if (!panel.visible) return

  // 1. Draw 800x600 Right Gothic Stone Border (`800BorderFrame.dc6` frames 5..9) at (400, 0)
  if (assets.borderRightImg) {
    ctx.drawImage(assets.borderRightImg, 400, 0)
  }

  // 2. Draw 320x441 Inventory Panel (`invchar6.dc6` frames 4..7) at (400, 60)
  if (assets.invSheetImg) {
    ctx.drawImage(assets.invSheetImg, INV_PANEL_ORIGIN.x, INV_PANEL_ORIGIN.y)
  } else {
    reportMissingArt('ui-panel', 'invchar6-inv', 'Missing inventory panel background invchar6.dc6')
  }

  // 3. Draw Weapon Swap Set II (`invchar6Tab.dc6` frame 0 = left slot overlay, frame 1 = right slot overlay)
  // Per 1.13c D2Client.dll 0x6fb49c25 (`cmp %ebp, g_bWeaponSet; je skip`):
  // - Set I (`weaponSwapSet === 0`) is baked directly into `invchar6.dc6` (`invSheetImg`); no tab overlay is drawn.
  // - Set II (`weaponSwapSet === 1`) draws frame 0 (`invTab0Img`, 67x141) at `(rArm.left - 5, 83) = (415, 83)`
  //   and frame 1 (`invTab1Img`, 135x141) at `(lArm.left - 5, 83) = (646, 83)`.
  if (panel.weaponSwapSet === 1) {
    if (assets.invTab0Img) {
      ctx.drawImage(assets.invTab0Img, WEAPON_SWAP_TABS_BOUNDS.left.x, WEAPON_SWAP_TABS_BOUNDS.left.y)
    }
    if (assets.invTab1Img) {
      ctx.drawImage(assets.invTab1Img, EQUIP_SLOTS_LAYOUT.weapon2.x - 5, WEAPON_SWAP_TABS_BOUNDS.right.y)
    }
  }

  // 4. Draw Equipped Items in Paperdoll Slots (no background fill for usable items; red only when unusable, green when hovered with cursor item)
  const effectiveRects = hasAnyOwnKey(assets.itemRects) ? assets.itemRects : BAKED_UI_MANIFEST.itemRects
  for (const [slotId, rect] of EQUIP_SLOTS_ENTRIES) {
    const eq = panel.equipped[slotId]
    if (!eq) {
      const ghost2H = panel.getOppositeHandTwoHandedWeapon(slotId)
      if (ghost2H) {
        // D2Client.dll 0x6FB3B2F0 / 0x6FB47BE0: hide empty weapon silhouette and draw 2H weapon in opposite hand with DRAWMODE_TRANS50 (0.38 alpha)
        ctx.fillStyle = '#080808'
        ctx.fillRect(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2)
        const prevAlpha = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1
        ctx.save?.()
        ctx.globalAlpha = 0.38
        try {
          drawItemSprite(ctx, ghost2H, rect.x, rect.y, rect.w, rect.h, assets, false, effectiveRects)
        } finally {
          ctx.globalAlpha = prevAlpha
          ctx.restore?.()
        }
      }
      continue
    }
    const isHovered = panel.hoveredItem?.item === eq
    const slotFill = resolvePaperdollSlotBackgroundFill(eq, panel.playerContext, {
      isHovered,
      hasCursorItem: panel.cursorItem !== null,
    })
    if (slotFill) {
      ctx.fillStyle = slotFill
      ctx.fillRect(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2)
    }
    drawItemSprite(ctx, eq, rect.x, rect.y, rect.w, rect.h, assets, isHovered, effectiveRects)
  }

  // 5. Draw 10x4 Bag Grid Items (D2Client.dll 0x6fb459f7..0x6fb45b58, 0x6fb3c600 cell filler)
  for (const placed of panel.gridItems) {
    const gx = INV_GRID_ORIGIN.x + placed.col * INV_GRID_ORIGIN.cellPx
    const gy = INV_GRID_ORIGIN.y + placed.row * INV_GRID_ORIGIN.cellPx
    const gw = placed.item.invWidth * INV_GRID_ORIGIN.cellPx
    const gh = placed.item.invHeight * INV_GRID_ORIGIN.cellPx
    const isHovered = panel.hoveredItem?.item === placed.item

    const tintIdx = resolveGridItemTintIndex113c(placed.item, panel.playerContext, {
      isHovered,
      hasCursorItem: panel.cursorItem !== null,
      uninterruptableState: panel.uninterruptableState,
      questFlags: panel.questFlags,
    })
    drawGridItemBackdropCells113c(
      ctx,
      INV_GRID_ORIGIN,
      placed.col,
      placed.row,
      placed.item.invWidth,
      placed.item.invHeight,
      tintIdx,
    )
    drawItemSprite(ctx, placed.item, gx, gy, gw, gh, assets, isHovered, effectiveRects)
  }
  // D2Client.dll 0x6fb45b9f..0x6fb45c26: held-item placement preview, after the item pass.
  drawCursorFootprintPreview113c(
    ctx,
    panel.lastMouse,
    INV_GRID_ORIGIN,
    panel.cursorItem,
    panel.gridItems,
    panel.lastValidFootprintPlacement,
    {
      container: 'inv',
      onValidPlacement: (p) => { panel.lastValidFootprintPlacement = p },
    },
  )

  // 6. Gold Coin Button & Gold Amount Readout (`D2Client.dll 0x6FB3CFB0(1)`: Font16 left-aligned at ox+108, oy+408; pressed frame 1 & y+1)
  drawPanelGoldBox113c(ctx, font, 1, {
    ox: INV_PANEL_ORIGIN.x,
    oy: INV_PANEL_ORIGIN.y,
    gold: panel.gold,
    goldCoinBtnImg: assets.goldCoinBtnImg,
    pressed: panel.pressedGoldButton,
    lang: panel.lang,
  })

  // 7. Close Button (`buysellbtn.dc6` frame 10 raised / 11 pressed while held down)
  if (assets.buySellBtnImg) {
    ctx.drawImage(
      assets.buySellBtnImg,
      panel.closeButton.frame() * 32,
      0,
      32,
      32,
      INV_CLOSE_BTN_BOUNDS.x,
      INV_CLOSE_BTN_BOUNDS.y,
      32,
      32,
    )
  }

  // 8. Button Hover Tooltips (`D2Client.dll 0x6FB48350`: Gold button `strDropGoldHowMuch` / `strBankGoldDeposit`, Close button `strClose`)
  if (panel.hoveredButton !== null) {
    const isGold = panel.hoveredButton === 'gold'
    const hoverText = requireTbl(
      isGold ? (panel.stashOpen ? 'strBankGoldDeposit' : 'strDropGoldHowMuch') : 'strClose',
      panel.lang,
    )
    const boxW = Math.max(36, font.measureText(hoverText, 'font16') + 16)
    const boxH = 22
    const centerX = isGold
      ? INV_GOLD_BTN_BOUNDS.x + Math.round(INV_GOLD_BTN_BOUNDS.w / 2)
      : INV_CLOSE_BTN_BOUNDS.x + Math.round(INV_CLOSE_BTN_BOUNDS.w / 2)
    const anchorY = isGold ? INV_GOLD_BTN_BOUNDS.y - 4 : INV_CLOSE_BTN_BOUNDS.y - 4
    const boxX = Math.round(centerX - boxW / 2)
    const boxY = anchorY - boxH
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)'
    ctx.fillRect(boxX, boxY, boxW, boxH)
    font.drawText(ctx, hoverText, centerX, boxY + 16, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
}

function drawItemSprite(
  ctx: CanvasRenderingContext2D,
  item: UiInventoryItem,
  x: number,
  y: number,
  w: number,
  h: number,
  assets: {
      itemsAtlasImg: HTMLImageElement | null
      gemSocketImg?: HTMLImageElement | null
      itemRects: Record<string, { x: number; y: number; w: number; h: number }>
    },
  isHovered = false,
  resolvedRects?: Record<string, { x: number; y: number; w: number; h: number }>,
): void {
  const effectiveRects =
    resolvedRects ?? (hasAnyOwnKey(assets.itemRects) ? assets.itemRects : BAKED_UI_MANIFEST.itemRects)
  const sr = resolveItemSpriteRect(item, effectiveRects)
  if (!sr) {
    throw new Error(
      `[inventory] Missing sprite rect for item code="${item.code ?? ''}" invFile="${item.invFile ?? ''}"`,
    )
  }
  const dx = x + Math.floor((w - sr.w) / 2)
  const dy = y + Math.floor((h - sr.h) / 2)
  drawResolvedItemIcon(ctx, item, dx, dy, sr.w, sr.h, assets.itemsAtlasImg, sr)
  if (isHovered) {
    drawItemSocketOverlay(ctx, item, x, y, w, h, assets, { isHovered: true })
  }
}
