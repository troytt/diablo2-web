import type { ItemSocketDrawPosition } from './inventory-types.ts'
import type { SpriteRect } from '../../../common/items/baked-ui-meta.ts'
import type { UiInventoryItem } from '../../../common/items/inventory-model.ts'
import { drawResolvedItemIcon } from '../item-icon-renderer.ts'
import { isUiItemUnidentified } from './item-stacks-and-rules.ts'
import { resolveItemSpriteRect } from '../../../common/items/item-sprite-resolver.ts'

/**
 * Canonical 28x28 `data\global\ui\PANEL\gemsocket.dc6` frame 0 sprite dimensions.
 */
export const GEMSOCKET_SPRITE_RECT: SpriteRect = { x: 0, y: 0, w: 28, h: 28 }

/**
 * `D2Client.dll` `0x6FB4521B..0x6FB4523F`: `D2GFX_DrawCelContext` is called with
 * `eDrawMode = 0` (`DRAWMODE_TRANS25`, vertex alpha `0x40 / 0x100 = 0.25` in `D2Direct3D.dll`
 * `0x6F886CD7` and `alphaBlend[2]` 25%/75% blend in `D2Gdi.dll` `0x6F8762F5`).
 */
export const GEMSOCKET_ALPHA = 0.25

/**
 * Authoritative 48-entry socket coordinate table from `D2Client.dll` `0x6FB80A98`
 * (`UI_DrawItemSockets` @ `0x6FB45196..0x6FB451B0`), indexed by:
 *   `idx = invHeight + 4 * (invWidth + 2 * totalSockets) - 13`
 * for `totalSockets` in `1..6`, `invWidth` in `1..2`, `invHeight` in `1..4`.
 * Each entry contains up to 6 `[gx, gy]` half-cell coordinate pairs.
 */
export const D2_SOCKET_COORD_TABLE_113C: readonly (readonly (readonly [number, number])[])[] = [
  // totalSockets = 1 (idx 0..7)
  [[1, 1]], // 1x1
  [[1, 2]], // 1x2
  [[1, 3]], // 1x3
  [[1, 4]], // 1x4
  [[2, 1]], // 2x1
  [[2, 2]], // 2x2
  [[2, 3]], // 2x3
  [[2, 4]], // 2x4
  // totalSockets = 2 (idx 8..15)
  [[0, 0], [0, 0]], // 1x1
  [[1, 1], [1, 3]], // 1x2
  [[1, 2], [1, 4]], // 1x3
  [[1, 3], [1, 5]], // 1x4
  [[1, 1], [3, 1]], // 2x1
  [[2, 1], [2, 3]], // 2x2
  [[2, 2], [2, 4]], // 2x3
  [[2, 2], [2, 6]], // 2x4
  // totalSockets = 3 (idx 16..23)
  [[0, 0], [0, 0], [0, 0]], // 1x1
  [[0, 0], [0, 0], [0, 0]], // 1x2
  [[1, 1], [1, 3], [1, 5]], // 1x3
  [[1, 2], [1, 4], [1, 6]], // 1x4
  [[0, 0], [0, 0], [0, 0]], // 2x1
  [[1, 1], [3, 1], [2, 3]], // 2x2 (triangle layout)
  [[2, 1], [2, 3], [2, 5]], // 2x3
  [[2, 2], [2, 4], [2, 6]], // 2x4
  // totalSockets = 4 (idx 24..31)
  [[0, 0], [0, 0], [0, 0], [0, 0]], // 1x1
  [[0, 0], [0, 0], [0, 0], [0, 0]], // 1x2
  [[0, 0], [0, 0], [0, 0], [0, 0]], // 1x3
  [[1, 1], [1, 3], [1, 5], [1, 7]], // 1x4
  [[0, 0], [0, 0], [0, 0], [0, 0]], // 2x1
  [[1, 1], [3, 3], [1, 3], [3, 1]], // 2x2 (diagonal fill order: TL, BR, BL, TR)
  [[1, 2], [3, 4], [1, 4], [3, 2]], // 2x3 (diagonal fill order)
  [[2, 1], [2, 3], [2, 5], [2, 7]], // 2x4 (single centered vertical column)
  // totalSockets = 5 (idx 32..39)
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x1
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x2
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x3
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x4
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 2x1
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 2x2
  [[2, 3], [1, 1], [3, 5], [1, 5], [3, 1]], // 2x3 (quincunx: center first, then 4 corners)
  [[2, 4], [1, 2], [3, 6], [1, 6], [3, 2]], // 2x4 (quincunx: center first, then 4 corners)
  // totalSockets = 6 (idx 40..47)
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x1
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x2
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x3
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 1x4
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 2x1
  [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], // 2x2
  [[1, 1], [1, 3], [1, 5], [3, 1], [3, 3], [3, 5]], // 2x3 (column-major: left col 1..3, right col 4..6)
  [[1, 2], [1, 4], [1, 6], [3, 2], [3, 4], [3, 6]], // 2x4 (column-major: left col 1..3, right col 4..6)
]

/**
 * Computes the exact 1.13c `D2Client.dll` (`0x6FB45140..0x6FB45265` & `0x6FB4530B..0x6FB4537E`)
 * pixel positions for each socket on an item rendered within bounding box `(x, y, w, h)`.
 */
export function computeItemSocketPositions113c(
  totalSockets: number,
  invWidth: number,
  invHeight: number,
  x: number,
  y: number,
  w: number,
  h: number,
  cellW = 29,
  cellH = 29,
): ItemSocketDrawPosition[] {
  const clampedSockets = Math.min(6, Math.max(0, Math.trunc(totalSockets)))
  if (clampedSockets <= 0) return []
  const clampedW = Math.min(2, Math.max(1, Math.trunc(invWidth || 1)))
  const clampedH = Math.min(4, Math.max(1, Math.trunc(invHeight || 1)))
  const tableIdx = clampedH + 4 * (clampedW + 2 * clampedSockets) - 13
  const coords = D2_SOCKET_COORD_TABLE_113C[tableIdx]
  if (!coords) return []

  // Per 0x6FB4530B..0x6FB45338: when drawn inside a larger equipment/useitem slot,
  // itemX/itemY centers the (invWidth * cellW, invHeight * cellH) item grid box inside (x, y, w, h).
  // For grid cells where w === invWidth * cellW and h === invHeight * cellH, itemX === x and itemY === y.
  const itemX = x + Math.trunc((w - clampedW * cellW) / 2)
  const itemY = y + Math.trunc((h - clampedH * cellH) / 2)

  const out: ItemSocketDrawPosition[] = []
  for (let i = 0; i < clampedSockets; i++) {
    const pair = coords[i]
    if (!pair) break
    const [gx, gy] = pair
    const xLeft = itemX + Math.trunc(((gx - 1) * cellW) / 2)
    const yBottom = itemY + Math.trunc(((gy + 1) * cellH) / 2)
    out.push({
      gx,
      gy,
      xLeft,
      yBottom,
      socketFrameX: xLeft - 1,
      socketFrameY: yBottom - GEMSOCKET_SPRITE_RECT.h,
      childItemX: xLeft,
      childItemY: yBottom - cellH,
    })
  }
  return out
}

/**
 * Draws the authentic Diablo II `gemsocket.dc6` socket frame and any socketed Gem/Rune/Jewel icons
 * overlaid on a hovered socketed item in the Inventory, Equipment slot, Stash, Horadric Cube,
 * Mercenary paperdoll, Trade grid, Vendor store, or Quest UseItem slot (`D2Client.dll` `0x6FB45140`).
 * Never draws procedural circles or colored dots; fails fast if `gemsocket.dc6` or a socketed item sprite is missing.
 */
export function drawItemSocketOverlay(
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
    isHovered?: boolean | undefined
  },
  options?: {
    readonly isHovered?: boolean | undefined
  },
): void {
  const isHovered = options?.isHovered ?? assets.isHovered
  if (isHovered === false) return
  const totalSockets = Math.min(6, Math.max(0, item.sockets ?? 0))
  if (totalSockets <= 0 || isUiItemUnidentified(item)) return

  const socketed = item.socketedItems ?? []
  const socketRect = assets.itemRects['gemsocket']
  if (!assets.gemSocketImg && !socketRect) {
    throw new Error('[inventory] Missing sprite rect for gemsocket.dc6 in itemRects')
  }

  const positions = computeItemSocketPositions113c(
    totalSockets,
    item.invWidth,
    item.invHeight,
    x,
    y,
    w,
    h,
  )

  for (let idx = 0; idx < positions.length; idx++) {
    const pos = positions[idx]!

    // 1. Draw empty socket ring (`data\global\ui\PANEL\gemsocket.dc6`) via `D2GFX_DrawCelContext`
    //    at `(xLeft - 1, yBottom)` with `eDrawMode = 0` (`DRAWMODE_TRANS25` = 0.25 alpha, 0x6FB4521B..0x6FB4523F).
    const prevAlpha = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1
    ctx.save?.()
    ctx.globalAlpha = prevAlpha * GEMSOCKET_ALPHA
    try {
      const vanillaSocketImg = assets.gemSocketImg ? assets.gemSocketImg : assets.itemsAtlasImg
      const vanillaSocketRect = assets.gemSocketImg ? GEMSOCKET_SPRITE_RECT : (socketRect ?? null)
      const socketW = vanillaSocketRect?.w ?? GEMSOCKET_SPRITE_RECT.w
      const socketH = vanillaSocketRect?.h ?? GEMSOCKET_SPRITE_RECT.h
      drawResolvedItemIcon(
        ctx,
        { baseKey: 'gemsocket' },
        pos.socketFrameX,
        pos.socketFrameY,
        socketW,
        socketH,
        vanillaSocketImg,
        vanillaSocketRect,
      )
    } finally {
      ctx.globalAlpha = prevAlpha
      ctx.restore?.()
    }

    // 2. Draw socketed child item (`pSocketedItem`) via `GFX_DrawItem` at `(xLeft, yBottom - 29)` (0x6FB4524C..0x6FB45263).
    const sockItem = socketed[idx]
    if (sockItem) {
      const sr = resolveItemSpriteRect(sockItem, assets.itemRects)
      if (!sr) {
        throw new Error(
          `[inventory] Missing sprite rect for socketed item code="${sockItem.code ?? ''}" invFile="${sockItem.invFile ?? ''}"`,
        )
      }
      ctx.save?.()
      try {
        drawResolvedItemIcon(
          ctx,
          sockItem,
          pos.childItemX,
          pos.childItemY,
          sr.w,
          sr.h,
          assets.itemsAtlasImg,
          sr,
        )
      } finally {
        ctx.restore?.()
      }
    }
  }
}
