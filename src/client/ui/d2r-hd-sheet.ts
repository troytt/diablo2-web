/**
 * Scale-aware 2x/4x D2R HD UI sheet registry and Canvas2D `drawImage` bridge
 * (`src/client/ui/d2r-hd-sheet.ts`).
 *
 * Allows existing 1.13c panel and HUD drawers to keep exact logical slot coordinates
 * and hitboxes while rendering Retina-crisp 2x/4x baked D2R WebP sprites.
 *
 * - Zero overhead when `enabled === false` (`drawImage` is never wrapped).
 * - Unregistered 1.13c sprites and bitmap fonts pass straight through with their
 *   original `imageSmoothingEnabled` setting untouched.
 */

export interface D2rHdSheetMeta {
  readonly scaleX: number
  readonly scaleY: number
  readonly logicalW: number
  readonly logicalH: number
  readonly physW: number
  readonly physH: number
}

const HD_SHEET_META = new WeakMap<object, D2rHdSheetMeta>()

export function registerD2rHdSheet(img: CanvasImageSource, meta: D2rHdSheetMeta): void {
  if (img && (typeof img === 'object' || typeof img === 'function')) {
    HD_SHEET_META.set(img as object, meta)
  }
}

export function getD2rHdSheetMeta(img: CanvasImageSource | null | undefined): D2rHdSheetMeta | undefined {
  if (!img || (typeof img !== 'object' && typeof img !== 'function')) return undefined
  return HD_SHEET_META.get(img as object)
}

export function withD2rHdSheetDrawImage<T>(
  ctx: CanvasRenderingContext2D,
  enabled: boolean,
  fn: () => T,
): T {
  if (!enabled || typeof ctx.drawImage !== 'function') return fn()
  const rawPrev = ctx.drawImage as ((...args: unknown[]) => void) & { readonly __d2rHdWrapped?: boolean }
  if (rawPrev.__d2rHdWrapped === true) return fn()

  const orig = rawPrev.bind(ctx)
  const wrapped = Object.assign(
    (...args: unknown[]): void => {
      const img = args[0] as CanvasImageSource | undefined
      const meta = getD2rHdSheetMeta(img)
      if (!meta) {
        orig(...args)
        return
      }
      const prevSmooth = ctx.imageSmoothingEnabled
      const prevQuality = ctx.imageSmoothingQuality
      try {
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        if (args.length === 3) {
          orig(
            img,
            0,
            0,
            meta.physW,
            meta.physH,
            args[1] as number,
            args[2] as number,
            meta.logicalW,
            meta.logicalH,
          )
        } else if (args.length === 5) {
          orig(
            img,
            0,
            0,
            meta.physW,
            meta.physH,
            args[1] as number,
            args[2] as number,
            args[3] as number,
            args[4] as number,
          )
        } else if (args.length === 9) {
          orig(
            img,
            (args[1] as number) * meta.scaleX,
            (args[2] as number) * meta.scaleY,
            (args[3] as number) * meta.scaleX,
            (args[4] as number) * meta.scaleY,
            args[5] as number,
            args[6] as number,
            args[7] as number,
            args[8] as number,
          )
        } else {
          orig(...args)
        }
      } finally {
        ctx.imageSmoothingEnabled = prevSmooth
        if (prevQuality !== undefined) {
          ctx.imageSmoothingQuality = prevQuality
        }
      }
    },
    { __d2rHdWrapped: true as const },
  )

  const hadOwn = Object.prototype.hasOwnProperty.call(ctx, 'drawImage')
  ctx.drawImage = wrapped as unknown as CanvasRenderingContext2D['drawImage']
  try {
    return fn()
  } finally {
    if (hadOwn) {
      ctx.drawImage = rawPrev as unknown as CanvasRenderingContext2D['drawImage']
    } else {
      delete (ctx as unknown as { drawImage?: unknown }).drawImage
    }
  }
}
