/**
 * Unified 4x HD Item Icon Renderer (`src/client/ui/item-icon-renderer.ts`).
 *
 * Routes inventory, equipment, socket, stash, cube, vendor, and quest-slot item icons
 * through the active 4x HD icon service when enabled and loaded, preserving aspect ratio
 * and ethereal translucency, and falling back transparently to the baked 1.13c atlas.
 */

import type { SpriteRect } from '../../common/items/baked-ui-meta.ts'
import type { UiInventoryItem } from '../../common/items/inventory-model.ts'
import { getGlobalD2rUiAssetsService, type D2rUiAssetsService } from './d2r-ui-service.ts'
import { drawImageWithEtherealAlpha, isUiItemEthereal, resolveItemSpriteKey } from './inventory.ts'

export type ItemIconDrawSource =
  | UiInventoryItem
  | {
      readonly baseKey: string
      readonly dyeColor?: string | null | undefined
      readonly ethereal?: boolean | undefined
    }

function isKeyDescriptor(
  source: ItemIconDrawSource,
): source is {
  readonly baseKey: string
  readonly dyeColor?: string | null | undefined
  readonly ethereal?: boolean | undefined
} {
  return 'baseKey' in source && typeof source.baseKey === 'string'
}

export function drawResolvedItemIcon(
  ctx: CanvasRenderingContext2D,
  source: ItemIconDrawSource,
  dx: number,
  dy: number,
  logicalW: number,
  logicalH: number,
  vanillaAtlas: CanvasImageSource | null,
  vanillaRect: SpriteRect | null,
  d2rService?: D2rUiAssetsService | null,
): boolean {
  let baseKey: string | null
  let dyeColor: string | null
  let ethereal: boolean

  if (isKeyDescriptor(source)) {
    const trimmed = source.baseKey.trim()
    baseKey = trimmed.length > 0 ? trimmed : null
    dyeColor =
      typeof source.dyeColor === 'string' && source.dyeColor.trim().length > 0
        ? source.dyeColor.trim().toLowerCase()
        : null
    ethereal = source.ethereal === true
  } else {
    const resolved = resolveItemSpriteKey(source)
    baseKey = resolved?.baseKey ?? null
    dyeColor = resolved?.dyeColor ?? null
    ethereal = isUiItemEthereal(source)
  }

  const svc = d2rService === undefined ? getGlobalD2rUiAssetsService() : d2rService
  if (svc !== null && svc.isItemIconsActive() && baseKey !== null && logicalW > 0 && logicalH > 0) {
    const hd = svc.resolveHdItemIcon(baseKey, dyeColor)
    if (hd !== null && hd.sw > 0 && hd.sh > 0) {
      const scale = Math.min(logicalW / hd.sw, logicalH / hd.sh)
      const drawW = hd.sw * scale
      const drawH = hd.sh * scale
      const drawX = dx + (logicalW - drawW) / 2
      const drawY = dy + (logicalH - drawH) / 2

      const prevSmooth = ctx.imageSmoothingEnabled
      const prevQuality = ctx.imageSmoothingQuality
      try {
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        drawImageWithEtherealAlpha(ctx, ethereal, () => {
          ctx.drawImage(hd.source, hd.sx, hd.sy, hd.sw, hd.sh, drawX, drawY, drawW, drawH)
        })
      } finally {
        ctx.imageSmoothingEnabled = prevSmooth
        if (prevQuality !== undefined) {
          ctx.imageSmoothingQuality = prevQuality
        }
      }
      return true
    }
  }

  if (vanillaAtlas !== null && vanillaRect !== null) {
    drawImageWithEtherealAlpha(ctx, ethereal, () => {
      ctx.drawImage(
        vanillaAtlas,
        vanillaRect.x,
        vanillaRect.y,
        vanillaRect.w,
        vanillaRect.h,
        dx,
        dy,
        logicalW,
        logicalH,
      )
    })
    return true
  }

  return false
}
