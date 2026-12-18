/**
 * Diablo II v1.13c Belt & Pop-up Belt (`Panel\ctrlpnl_popbelt.dc6`).
 *
 * Implements:
 * - 4 columns × 4 rows (16 slots) potion belt storage
 * - Bottom row (slots 1..4) always visible in the 800x600 control panel at x=423, y=562
 * - Hover or `~` key toggles full pop-up rows (`ctrlpnl_popbelt.dc6`, 125×32 per row) based on equipped belt rows
 * - Pressing `1`–`4` or right-clicking drinks the bottom potion in that column and automatically
 *   gravity-shifts upper rows down (`row 1 -> 0`, `row 2 -> 1`, `row 3 -> 2`)
 */

import type { D2FontRenderer } from './font.ts'
import { drawResolvedItemIcon } from './item-icon-renderer.ts'
import { reportMissingArt } from '../../client/scene/world-renderer.ts'

import {
  BELT_COLS,
  BELT_ROWS,
  BELT_BASE_X,
  BELT_BASE_Y,
  BELT_BASE_X_640,
  BELT_BASE_Y_640,
  BELT_PITCH,
  BELT_PITCH_X,
  BELT_PITCH_Y,
  BELT_CELL_SIZE,
  getBeltSlotBox,
  BELT_CODE_TO_ROWS,
  getBeltRowsForCode,
  BELT_POTION_CATALOG,
  areBeltPotionsCompatible,
  itemToBeltPotion,
  isAutoBeltablePotion,
  BeltModel,
  type BeltPotionKind,
  type BeltPotionCategory,
  type BeltPotion,
} from '../../common/items/belt-model.ts'

export {
  BELT_COLS,
  BELT_ROWS,
  BELT_BASE_X,
  BELT_BASE_Y,
  BELT_BASE_X_640,
  BELT_BASE_Y_640,
  BELT_PITCH,
  BELT_PITCH_X,
  BELT_PITCH_Y,
  BELT_CELL_SIZE,
  getBeltSlotBox,
  BELT_CODE_TO_ROWS,
  getBeltRowsForCode,
  BELT_POTION_CATALOG,
  areBeltPotionsCompatible,
  itemToBeltPotion,
  isAutoBeltablePotion,
  BeltModel,
  type BeltPotionKind,
  type BeltPotionCategory,
  type BeltPotion,
}

export interface BeltDrawOptions {
  /** `D2Client.dll 0x6FAD8E4C..0x6FAD8E54`: `UI_ESCMENU` (0x09) forces popup belt collapsed. */
  readonly escapeMenuOpen?: boolean
  /** `D2Client.dll 0x6FAD8FCC`: `STATE_UNINTERRUPTABLE` (0x36 = 54) tints belt items red (unusable). */
  readonly uninterruptableState?: boolean
  /** `D2Client.dll 0x6FAD77E0`: cursor-held item for belt slot placement preview (green/yellow/red). */
  readonly cursorItem?: { readonly code?: string; readonly type?: string; readonly beltable?: boolean } | null
  /** `D2Client.dll 0x6FAD9110..0x6FAD9188`: configured bottom-row belt hotkey labels (defaults `['1','2','3','4']`). */
  readonly hotkeyLabels?: readonly [string, string, string, string] | readonly string[]
}

/** `D2Client.dll 0x6FAD902C..0x6FAD9083` (`D2Win.#10190`): draw mode 0 (`D2Gdi.dll 0x6F8762F5`, 25% src alpha) tint fills. */
export const BELT_TINT_RED_113C = 'rgba(128, 0, 0, 0.25)'
export const BELT_TINT_GREEN_113C = 'rgba(0, 128, 0, 0.25)'
export const BELT_TINT_YELLOW_113C = 'rgba(128, 128, 0, 0.25)'

export function resolveBeltCursorPreviewTint113c(
  cursorItem: { readonly code?: string; readonly type?: string; readonly beltable?: boolean },
  existing: BeltPotion | null | undefined,
): 'green' | 'yellow' | 'red' {
  const beltable =
    cursorItem.beltable !== undefined
      ? Boolean(cursorItem.beltable)
      : isAutoBeltablePotion(cursorItem)
  if (!beltable) return 'red'
  return existing ? 'yellow' : 'green'
}

export class BeltHud extends BeltModel {
  draw(
    ctx: CanvasRenderingContext2D,
    assets: {
      popbeltImg: HTMLImageElement | null
      itemsAtlasImg: HTMLImageElement | null
      itemRects: Record<string, { x: number; y: number; w: number; h: number }>
    },
    font: D2FontRenderer,
    options?: BeltDrawOptions,
  ): void {
    // D2Client.dll 0x6FAD8E4C..0x6FAD8E54: collapse popup belt while UI_ESCMENU (0x09) is open.
    const expanded = this.isExpanded && !options?.escapeMenuOpen
    const visibleRows = expanded ? this.maxRows : 1
    const baseX = this.is640 ? BELT_BASE_X_640 : BELT_BASE_X
    const baseY = this.is640 ? BELT_BASE_Y_640 : BELT_BASE_Y

    // Draw expanded rows 1..maxRows-1 background (`ctrlpnl_popbelt.dc6`, D2Client.dll 0x6FAD8EE5: x = W/2 + 21, top = H - 73 - 32 * (row - 1))
    if (visibleRows > 1) {
      for (let row = 1; row < visibleRows; row++) {
        const sy = baseY - 35 - (row - 1) * BELT_PITCH_Y
        if (assets.popbeltImg) {
          ctx.drawImage(assets.popbeltImg, baseX - 2, sy)
        } else {
          reportMissingArt('ui-belt', 'ctrlpnl_popbelt', 'Missing popbelt background art')
        }
      }
    }

    const hotkeyLabels = options?.hotkeyLabels ?? ['1', '2', '3', '4']

    // Draw each cell & potion sprite
    for (let row = 0; row < visibleRows; row++) {
      for (let col = 0; col < BELT_COLS; col++) {
        const box = getBeltSlotBox(col, row, this.is640)
        const sx = box.x
        const sy = box.y
        const pot = this.grid[row]![col]
        const isHovered = this.hoveredSlot?.row === row && this.hoveredSlot?.col === col

        if (pot) {
          const potFlags = (pot as { flags?: number }).flags ?? 0
          const isCursorFlag = (potFlags & 0x04) !== 0
          const isUseableFlag = (pot as { useable?: boolean }).useable !== false
          const hasState2 = Boolean((pot as { unusable?: boolean }).unusable)
          const usable =
            !isCursorFlag &&
            isUseableFlag &&
            !hasState2 &&
            !options?.uninterruptableState

          if (!usable) {
            // D2Client.dll 0x6FAD902C..0x6FAD90B0: 29x29 translucent red (0x80, 0, 0) tint when unusable.
            ctx.fillStyle = BELT_TINT_RED_113C
            ctx.fillRect(sx, sy, BELT_CELL_SIZE, BELT_CELL_SIZE)
          } else if (isHovered && !options?.cursorItem) {
            // D2Client.dll 0x6FAD8FD8..0x6FAD901D: hovered usable slot filled green (0, 0x80, 0).
            ctx.fillStyle = BELT_TINT_GREEN_113C
            ctx.fillRect(sx, sy, BELT_CELL_SIZE, BELT_CELL_SIZE)
          }

          const invFile = pot.invFile ?? ''
          const rect = invFile ? (assets.itemRects?.[invFile] ?? null) : null
          const dw = rect ? rect.w : BELT_CELL_SIZE
          const dh = rect ? rect.h : BELT_CELL_SIZE
          const dx = sx + Math.floor((BELT_CELL_SIZE - dw) / 2)
          const dy = sy + Math.floor((BELT_CELL_SIZE - dh) / 2)
          const drawn = drawResolvedItemIcon(
            ctx,
            { baseKey: invFile },
            dx,
            dy,
            dw,
            dh,
            assets.itemsAtlasImg,
            rect,
          )
          if (!drawn) {
            reportMissingArt('ui-belt', invFile || 'potion', 'Missing potion sprite art')
          }

          // D2Client.dll 0x6FAD90DF..0x6FAD91F3: bottom-row hotkey label ONLY on occupied usable slots,
          // using configured keybinding, truncated to <= 0x1C (28 px) in Font16 (1) gold (4) at (x + 2, yBottom - 2).
          if (row === 0 && isUseableFlag) {
            let label = hotkeyLabels[col] ?? ''
            if (label && typeof font.measureText === 'function') {
              while (label.length > 0 && font.measureText(label, 'font16') > 0x1c) {
                label = label.slice(0, -1)
              }
            }
            if (label) {
              font.drawText(ctx, label, sx + 2, sy + BELT_CELL_SIZE - 2, {
                font: 'font16',
                color: 'gold',
              })
            }
          }
        }
      }
    }

    // D2Client.dll 0x6FAD9229 -> 0x6FAD77E0: cursor-held item placement preview over hovered belt slot.
    if (options?.cursorItem && this.hoveredSlot) {
      const { row, col } = this.hoveredSlot
      if (row >= 0 && row < visibleRows && col >= 0 && col < BELT_COLS) {
        const box = getBeltSlotBox(col, row, this.is640)
        const existing = this.grid[row]![col]
        const preview = resolveBeltCursorPreviewTint113c(options.cursorItem, existing)
        ctx.fillStyle =
          preview === 'green'
            ? BELT_TINT_GREEN_113C
            : preview === 'yellow'
              ? BELT_TINT_YELLOW_113C
              : BELT_TINT_RED_113C
        ctx.fillRect(box.x, box.y, BELT_CELL_SIZE, BELT_CELL_SIZE)
      }
    }
  }
}
