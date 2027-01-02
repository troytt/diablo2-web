/**
 * Blackened-iron and cast-silver mobile compact HUD sprite atlas and 9-slice
 * Canvas 2D rendering helpers.
 *
 * Frame coordinates match `public/ui-pd2/mobile-hud/atlas.png` (1536x1168 RGBA).
 * Every helper guards against unloaded images and headless test contexts so
 * fallback geometry remains intact when the browser asset is absent.
 */

export const MOBILE_HUD_ATLAS_URL = '/ui-pd2/mobile-hud/atlas.png'

export interface MobileHudSpriteFrame {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface MobileHudRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export const MOBILE_HUD_ATLAS_FRAMES = {
  cradle: { x: 4, y: 4, w: 234, h: 234 },
  cradleRight: { x: 246, y: 4, w: 234, h: 234 },
  compass: { x: 488, y: 4, w: 230, h: 230 },
  primary: { x: 726, y: 4, w: 225, h: 225 },
  primaryRim: { x: 959, y: 4, w: 225, h: 225 },
  empty: { x: 1192, y: 4, w: 204, h: 204 },
  life: { x: 4, y: 246, w: 204, h: 204 },
  mana: { x: 216, y: 246, w: 204, h: 204 },
  left: { x: 428, y: 246, w: 128, h: 200 },
  right: { x: 564, y: 246, w: 128, h: 200 },
  merc: { x: 700, y: 246, w: 147, h: 190 },
  skill: { x: 855, y: 246, w: 181, h: 187 },
  skillRim: { x: 1044, y: 246, w: 181, h: 187 },
  walk: { x: 1233, y: 246, w: 170, h: 185 },
  portrait: { x: 4, y: 458, w: 184, h: 184 },
  portraitRim: { x: 196, y: 458, w: 184, h: 184 },
  interact: { x: 388, y: 458, w: 181, h: 181 },
  interactRim: { x: 577, y: 458, w: 181, h: 181 },
  socket: { x: 766, y: 458, w: 181, h: 181 },
  socketRim: { x: 955, y: 458, w: 181, h: 181 },
  grip: { x: 1144, y: 458, w: 179, h: 179 },
  gripRight: { x: 1331, y: 458, w: 179, h: 179 },
  quest: { x: 4, y: 650, w: 184, h: 176 },
  diamond: { x: 196, y: 650, w: 127, h: 175 },
  swap: { x: 331, y: 650, w: 183, h: 171 },
  unlock: { x: 522, y: 650, w: 114, h: 170 },
  knob: { x: 644, y: 650, w: 154, h: 154 },
  msg: { x: 806, y: 650, w: 190, h: 147 },
  party: { x: 1004, y: 650, w: 200, h: 145 },
  refill: { x: 1212, y: 650, w: 119, h: 145 },
  palm: { x: 1339, y: 650, w: 116, h: 144 },
  run: { x: 4, y: 834, w: 136, h: 143 },
  lock: { x: 148, y: 834, w: 108, h: 142 },
  gear: { x: 264, y: 834, w: 140, h: 140 },
  inv: { x: 412, y: 834, w: 141, h: 140 },
  char: { x: 561, y: 834, w: 129, h: 139 },
  skillbook: { x: 698, y: 834, w: 134, h: 136 },
  automap: { x: 840, y: 834, w: 140, h: 131 },
  key: { x: 988, y: 834, w: 202, h: 131 },
  pressed: { x: 1198, y: 834, w: 204, h: 131 },
  panel: { x: 4, y: 985, w: 223, h: 127 },
  chat: { x: 235, y: 985, w: 141, h: 125 },
  stash: { x: 384, y: 985, w: 139, h: 121 },
  plus: { x: 531, y: 985, w: 118, h: 118 },
  altLabels: { x: 657, y: 985, w: 147, h: 117 },
  collapse: { x: 812, y: 985, w: 125, h: 113 },
  expand: { x: 945, y: 985, w: 125, h: 113 },
  belt: { x: 1078, y: 985, w: 148, h: 112 },
  menu: { x: 1234, y: 985, w: 123, h: 106 },
  rivet: { x: 1365, y: 985, w: 96, h: 97 },
  more: { x: 4, y: 1120, w: 134, h: 38 },
} as const satisfies Record<string, MobileHudSpriteFrame>

export type MobileHudSpriteKey = keyof typeof MOBILE_HUD_ATLAS_FRAMES

export const MOBILE_HUD_NINE_SLICES = {
  panel: [44, 28, 44, 28] as const,
  key: [16, 16, 16, 16] as const,
  pressed: [16, 16, 16, 16] as const,
  grip: [27, 27, 15, 27] as const,
  gripRight: [15, 27, 27, 27] as const,
} as const

export type MobileHudNineSliceKey = keyof typeof MOBILE_HUD_NINE_SLICES

/** Returns true when the mobile HUD sprite atlas image is loaded and ready to blit. */
export function isMobileHudAtlasReady(
  img: HTMLImageElement | null | undefined,
): img is HTMLImageElement {
  return Boolean(
    img &&
      (img.complete === undefined || img.complete) &&
      (img.naturalWidth === undefined || img.naturalWidth > 0),
  )
}

function withSmoothHighQuality(
  ctx: CanvasRenderingContext2D,
  alpha: number,
  draw: () => void,
): void {
  const prevSmooth = ctx.imageSmoothingEnabled
  const prevQuality = ctx.imageSmoothingQuality
  const needsAlpha = alpha < 0.999
  if (needsAlpha) {
    ctx.save()
    ctx.globalAlpha *= Math.max(0, alpha)
  }
  ctx.imageSmoothingEnabled = true
  if (prevQuality !== undefined) {
    ctx.imageSmoothingQuality = 'high'
  }
  draw()
  ctx.imageSmoothingEnabled = prevSmooth
  if (prevQuality !== undefined) {
    ctx.imageSmoothingQuality = prevQuality
  }
  if (needsAlpha) {
    ctx.restore()
  }
}

/** Draws a sprite centered at `(cx, cy)` preserving its aspect ratio within `maxW x maxH`. */
export function drawMobileSprite(
  ctx: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  key: MobileHudSpriteKey,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number = maxW,
  alpha = 1,
): void {
  const f = MOBILE_HUD_ATLAS_FRAMES[key]
  const scale = Math.min(maxW / f.w, maxH / f.h)
  const dw = Math.max(1, Math.round(f.w * scale))
  const dh = Math.max(1, Math.round(f.h * scale))
  const dx = Math.round(cx - dw / 2)
  const dy = Math.round(cy - dh / 2)
  withSmoothHighQuality(ctx, alpha, () => {
    ctx.drawImage(atlas, f.x, f.y, f.w, f.h, dx, dy, dw, dh)
  })
}

/** Draws a sprite stretched into an explicit bounding rectangle `(x, y, w, h)`. */
export function drawMobileSpriteFit(
  ctx: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  key: MobileHudSpriteKey,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha = 1,
): void {
  const f = MOBILE_HUD_ATLAS_FRAMES[key]
  withSmoothHighQuality(ctx, alpha, () => {
    ctx.drawImage(atlas, f.x, f.y, f.w, f.h, Math.round(x), Math.round(y), Math.round(w), Math.round(h))
  })
}

/** Draws a 9-sliced forged-iron frame into `rect` with integer slice seams. */
export function drawMobileNineSlice(
  ctx: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  key: MobileHudNineSliceKey,
  rect: MobileHudRect,
  alpha = 1,
  cornerScaleCap = 0.65,
): void {
  const dw = Math.round(rect.width)
  const dh = Math.round(rect.height)
  if (dw <= 0 || dh <= 0) return

  const f = MOBILE_HUD_ATLAS_FRAMES[key]
  const [sl, st, sr, sb] = MOBILE_HUD_NINE_SLICES[key]
  const q = Math.min(dh / f.h, dw / f.w, cornerScaleCap)
  const dl = Math.min(Math.floor(dw / 2), Math.max(1, Math.round(sl * q)))
  const dr = Math.min(dw - dl, Math.max(1, Math.round(sr * q)))
  const dt = Math.min(Math.floor(dh / 2), Math.max(1, Math.round(st * q)))
  const db = Math.min(dh - dt, Math.max(1, Math.round(sb * q)))

  const x0 = Math.round(rect.x)
  const y0 = Math.round(rect.y)

  const sxSegs: readonly (readonly [number, number, number, number])[] = [
    [f.x, sl, x0, dl],
    [f.x + sl, f.w - sl - sr, x0 + dl, dw - dl - dr],
    [f.x + f.w - sr, sr, x0 + dw - dr, dr],
  ]
  const sySegs: readonly (readonly [number, number, number, number])[] = [
    [f.y, st, y0, dt],
    [f.y + st, f.h - st - sb, y0 + dt, dh - dt - db],
    [f.y + f.h - sb, sb, y0 + dh - db, db],
  ]

  withSmoothHighQuality(ctx, alpha, () => {
    for (const [sx, sw, dx, segW] of sxSegs) {
      if (sw <= 0 || segW <= 0) continue
      for (const [sy, sh, dy, segH] of sySegs) {
        if (sh <= 0 || segH <= 0) continue
        ctx.drawImage(atlas, sx, sy, sw, sh, dx, dy, segW, segH)
      }
    }
  })
}

export interface MobileOrbDrawOptions {
  readonly poisoned?: boolean | undefined
  readonly potActive?: boolean | undefined
  readonly potRatio?: number | undefined
}

/**
 * Draws a glass Life or Mana orb with bottom-up liquid fill, optional potion
 * regeneration preview, poison emerald wash, and sculpted iron filigree cradle.
 */
export function drawMobileOrb(
  ctx: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  cx: number,
  cy: number,
  r: number,
  kind: 'life' | 'mana',
  ratio: number,
  options: MobileOrbDrawOptions = {},
): void {
  const clamped = Math.max(0, Math.min(1, ratio))
  const diam = Math.round(r * 2)
  const left = Math.round(cx - r)
  const top = Math.round(cy - r)
  const liquidFrame = MOBILE_HUD_ATLAS_FRAMES[kind]

  drawMobileSpriteFit(ctx, atlas, 'empty', left, top, diam, diam)

  const potRatio = Math.max(0, Math.min(1, options.potRatio ?? 0))
  if (options.potActive && potRatio > clamped) {
    const srcH = Math.max(1, Math.round(liquidFrame.h * potRatio))
    const dstH = Math.max(1, Math.round(diam * potRatio))
    withSmoothHighQuality(ctx, 0.34, () => {
      ctx.drawImage(
        atlas,
        liquidFrame.x,
        liquidFrame.y + liquidFrame.h - srcH,
        liquidFrame.w,
        srcH,
        left,
        top + diam - dstH,
        diam,
        dstH,
      )
    })
  }

  if (clamped > 0.002) {
    const srcH = Math.max(1, Math.round(liquidFrame.h * clamped))
    const dstH = Math.max(1, Math.round(diam * clamped))
    withSmoothHighQuality(ctx, 1, () => {
      ctx.drawImage(
        atlas,
        liquidFrame.x,
        liquidFrame.y + liquidFrame.h - srcH,
        liquidFrame.w,
        srcH,
        left,
        top + diam - dstH,
        diam,
        dstH,
      )
    })

    if (kind === 'life' && options.poisoned) {
      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, Math.max(2, r - 2), 0, Math.PI * 2)
      if (typeof ctx.clip === 'function') {
        ctx.clip()
      }
      ctx.fillStyle = 'rgba(34, 158, 54, 0.68)'
      ctx.fillRect(left, top + diam - dstH, diam, dstH)
      ctx.restore()
    }
  }

  const scale = diam / 201
  const dx = (kind === 'mana' ? 16 : -16) * (diam / 204)
  const dy = 13 * (diam / 204)
  const cradleSize = Math.round(234 * scale)
  drawMobileSprite(
    ctx,
    atlas,
    kind === 'mana' ? 'cradleRight' : 'cradle',
    cx + dx,
    cy + dy,
    cradleSize,
    cradleSize,
  )
}
