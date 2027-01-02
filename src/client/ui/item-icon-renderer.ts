/**
 * Unified 4x HD Item Icon Renderer (`src/client/ui/item-icon-renderer.ts`).
 *
 * Routes inventory, equipment, socket, stash, cube, vendor, and quest-slot item icons
 * through the active 4x HD icon service when enabled and loaded, preserving aspect ratio
 * and ethereal translucency, and falling back transparently to the baked 1.13c atlas.
 */

import type { SpriteRect } from '../../common/items/baked-ui-meta.ts'
import type { UiInventoryItem, UiItemOverlay } from '../../common/items/inventory-model.ts'
import { OVERLAY_METAS } from '../../common/data/overlays-meta.ts'
import { getGlobalD2rUiAssetsService, type D2rUiAssetsService } from './d2r-ui-service.ts'
import { ETHEREAL_ITEM_ALPHA, isUiItemEthereal, resolveItemSpriteKey } from '../../common/items/item-sprite-resolver.ts'

/**
 * Applies `ETHEREAL_ITEM_ALPHA` (`0.5`, `DRAWMODE_TRANS50 = 1`) to `ctx.globalAlpha` during `drawFn`
 * when `isEthereal` is true, and restores `ctx.globalAlpha` immediately afterward so overlays
 * (such as `gemsocket.dc6` and non-ethereal socketed Gems/Runes/Jewels) remain unaffected.
 */
export function drawImageWithEtherealAlpha(
  ctx: CanvasRenderingContext2D,
  isEthereal: boolean,
  drawFn: () => void,
): void {
  if (!isEthereal) {
    drawFn()
    return
  }
  const prevAlpha = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1
  ctx.save?.()
  ctx.globalAlpha = prevAlpha * ETHEREAL_ITEM_ALPHA
  try {
    drawFn()
  } finally {
    ctx.globalAlpha = prevAlpha
    ctx.restore?.()
  }
}

export interface UiItemOverlayDrawArgs {
  readonly ctx: CanvasRenderingContext2D
  readonly token: string
  readonly frameIndex: number
  readonly totalFrames: number
  readonly centerX: number
  readonly centerY: number
  readonly blendMode: 'additive' | 'normal'
}

export type UiItemOverlayRenderer = (args: UiItemOverlayDrawArgs) => void

export interface DrawResolvedItemIconOptions {
  readonly overlayRenderer?: UiItemOverlayRenderer | null | undefined
  readonly nowMs?: number | undefined
}

const uiOverlayImageCache = new Map<string, HTMLImageElement | null>()

function defaultUiItemOverlayRenderer(args: UiItemOverlayDrawArgs): void {
  const key = args.token.toLowerCase()
  const meta = OVERLAY_METAS[key]
  if (!meta || meta.framesPerDirection <= 0 || typeof Image === 'undefined') return
  let img = uiOverlayImageCache.get(key)
  if (img === undefined) {
    const el = new Image()
    el.src = `/overlays/${key}.png`
    uiOverlayImageCache.set(key, el)
    img = el
  }
  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return
  const cellW = Math.max(1, Math.floor(img.naturalWidth / meta.framesPerDirection))
  const cellH = meta.height > 0 ? meta.height : img.naturalHeight
  const sx = (args.frameIndex % meta.framesPerDirection) * cellW
  const dx = args.centerX - (cellW >>> 1)
  const dy = args.centerY - (cellH >>> 1)
  const prevComp = args.ctx.globalCompositeOperation
  args.ctx.save?.()
  try {
    if (args.blendMode === 'additive') {
      try {
        args.ctx.globalCompositeOperation = 'lighter'
      } catch {
        // Minimal 2D mocks may reject globalCompositeOperation assignment.
      }
    }
    args.ctx.drawImage(img, sx, 0, cellW, cellH, dx, dy, cellW, cellH)
  } finally {
    try {
      args.ctx.globalCompositeOperation = prevComp
    } catch {
      // ignore
    }
    args.ctx.restore?.()
  }
}

const globalUiItemOverlayRenderer: UiItemOverlayRenderer = defaultUiItemOverlayRenderer

/**
 * `D2Client.dll 0x6FB1B6B7..0x6FB1B6DF` (`DrawUnitOverlays` `0x6FB1AEE0`):
 * draws active overlays attached to a UI item (e.g. `itemgleam`) centered at
 * `(dx + (w >>> 1), dy + (h >>> 1))` on top of the rendered item icon.
 */
export function drawUiItemOverlays113c(
  ctx: CanvasRenderingContext2D,
  overlays: readonly UiItemOverlay[] | undefined,
  dx: number,
  dy: number,
  logicalW: number,
  logicalH: number,
  renderer: UiItemOverlayRenderer = globalUiItemOverlayRenderer,
  nowMs?: number,
): void {
  if (!overlays || overlays.length === 0) return
  const centerX = dx + (Math.trunc(logicalW) >>> 1)
  const centerY = dy + (Math.trunc(logicalH) >>> 1)
  for (const ov of overlays) {
    const token = ov.token.trim()
    if (token.length === 0) continue
    const meta = OVERLAY_METAS[token.toLowerCase()]
    const totalFrames = Math.max(1, meta?.framesPerDirection ?? 1)
    let frameIndex: number
    if (typeof ov.frameIndex === 'number' && Number.isFinite(ov.frameIndex)) {
      frameIndex = ((Math.trunc(ov.frameIndex) % totalFrames) + totalFrames) % totalFrames
    } else {
      const tMs = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : 0)
      const fps = meta && meta.animRate > 0 ? meta.animRate : 16
      frameIndex = Math.floor((tMs * fps) / 1000) % totalFrames
    }
    const blendMode: 'additive' | 'normal' = meta?.blendMode === 'normal' ? 'normal' : 'additive'
    renderer({ ctx, token, frameIndex, totalFrames, centerX, centerY, blendMode })
  }
}

export type ItemIconDrawSource =
  | UiInventoryItem
  | {
      readonly baseKey: string
      readonly dyeColor?: string | null | undefined
      readonly ethereal?: boolean | undefined
      readonly overlays?: readonly UiItemOverlay[] | undefined
    }

function isKeyDescriptor(
  source: ItemIconDrawSource,
): source is {
  readonly baseKey: string
  readonly dyeColor?: string | null | undefined
  readonly ethereal?: boolean | undefined
  readonly overlays?: readonly UiItemOverlay[] | undefined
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
  options?: DrawResolvedItemIconOptions,
): boolean {
  let baseKey: string | null
  let dyeColor: string | null
  let ethereal: boolean
  const overlays = source.overlays
  const overlayRenderer = options?.overlayRenderer ?? globalUiItemOverlayRenderer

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
      drawUiItemOverlays113c(ctx, overlays, dx, dy, logicalW, logicalH, overlayRenderer, options?.nowMs)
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
    drawUiItemOverlays113c(ctx, overlays, dx, dy, logicalW, logicalH, overlayRenderer, options?.nowMs)
    return true
  }

  return false
}
