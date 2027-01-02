/**
 * Touch environment detection and Diablo II stone button/panel/socket draw primitives.
 */

interface CachedMediaQueries {
  readonly matchMedia: Window['matchMedia']
  readonly queries: Map<string, MediaQueryList | undefined>
}

const mediaQueryCacheByWindow = new WeakMap<Window, CachedMediaQueries>()

/**
 * Evaluates `win.matchMedia(query)?.matches` using a per-`Window` `WeakMap` cache of
 * `MediaQueryList` instances so repeated checks do not churn `MediaQueryMatcher` objects.
 * Invalidates automatically if `win.matchMedia` is replaced (e.g. mocked in tests).
 */
export function matchCachedMedia(win: Window | undefined, query: string): boolean {
  if (!win || typeof win.matchMedia !== 'function') return false
  let entry = mediaQueryCacheByWindow.get(win)
  if (entry === undefined || entry.matchMedia !== win.matchMedia) {
    entry = { matchMedia: win.matchMedia, queries: new Map() }
    mediaQueryCacheByWindow.set(win, entry)
  }
  let mql: MediaQueryList | undefined
  if (entry.queries.has(query)) {
    mql = entry.queries.get(query)
  } else {
    mql = win.matchMedia(query)
    entry.queries.set(query, mql)
  }
  return mql?.matches === true
}

/**
 * Detect whether the current browser runtime is in mobile / touch mode
 * (including Chrome DevTools Device Toolbar / Mobile Emulation, iOS Safari, Android Chrome,
 * or compact landscape touch viewports). Returns `false` in Node/Vitest or standard desktop browsers.
 */
export function detectMobileTouchEnvironment(
  win: Window | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  if (!win) return false
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
      return true
    }
    const coarsePointer = matchCachedMedia(win, '(pointer: coarse)')
    const hoverNone = matchCachedMedia(win, '(hover: none)')
    if (coarsePointer && hoverNone) {
      return true
    }
    const w = Number(win.innerWidth) || 0
    const h = Number(win.innerHeight) || 0
    const shortSide = w > 0 && h > 0 ? Math.min(w, h) : 0
    if (
      shortSide > 0 &&
      shortSide <= 540 &&
      (coarsePointer || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0))
    ) {
      return true
    }
  } catch {
    // ignore matchMedia / navigator errors in restricted environments
  }
  return false
}

export function isD2ImgReady(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  return Boolean(
    img &&
      (img.complete === undefined || img.complete) &&
      (img.naturalWidth === undefined || img.naturalWidth > 0),
  )
}

/**
 * 3-slice rendering of Diablo II's authentic `MediumButtonBlank.dc6` (`frontend/btn-medium.png`,
 * 256×35: frame 0 = 0..128 raised stone button, frame 1 = 128..256 depressed stone button)
 * or `Panel\levbox.dc6` (`level-socket.png`, 35×36 carved stone socket).
 */
export function drawD2StoneButton(
  ctx: CanvasRenderingContext2D,
  btnMediumImg: HTMLImageElement | undefined,
  levelSocketImg: HTMLImageElement | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  pressedOrActive: boolean,
  borderStroke: string,
  fallbackFill: string,
  lineWidth = 1.3,
): void {
  ctx.fillStyle = fallbackFill
  ctx.fillRect(x, y, w, h)
  if (isD2ImgReady(btnMediumImg)) {
    const srcX = pressedOrActive ? 128 : 0
    const capSrcW = 12
    const capDstW = Math.min(12, Math.floor(w / 3))
    ctx.drawImage(btnMediumImg, srcX, 0, capSrcW, 35, x, y, capDstW, h)
    ctx.drawImage(
      btnMediumImg,
      srcX + capSrcW,
      0,
      128 - capSrcW * 2,
      35,
      x + capDstW,
      y,
      Math.max(1, w - capDstW * 2),
      h,
    )
    ctx.drawImage(btnMediumImg, srcX + 128 - capSrcW, 0, capSrcW, 35, x + w - capDstW, y, capDstW, h)
  } else if (isD2ImgReady(levelSocketImg)) {
    ctx.drawImage(levelSocketImg, 0, 0, 35, 36, x, y, w, h)
  }
  ctx.strokeStyle = borderStroke
  ctx.lineWidth = lineWidth
  ctx.strokeRect(x, y, w, h)
}

/**
 * Authentic Diablo II carved stone panel background (`800CtrlPnl7.dc6` stone slab + `minipanel.dc6` / `boxpieces.dc6`).
 */
export function drawD2StonePanelBox(
  ctx: CanvasRenderingContext2D,
  ctrlPnlImg: HTMLImageElement | undefined,
  miniPanelImg: HTMLImageElement | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  borderStroke: string,
  fallbackFill: string,
  lineWidth = 1.6,
): void {
  ctx.fillStyle = fallbackFill
  ctx.fillRect(x, y, w, h)
  if (isD2ImgReady(ctrlPnlImg)) {
    ctx.save()
    ctx.globalAlpha = 0.28
    ctx.drawImage(ctrlPnlImg, 260, 91, 140, 9, x + 2, y + 2, Math.max(1, w - 4), Math.max(1, h - 4))
    ctx.restore()
  } else if (isD2ImgReady(miniPanelImg)) {
    ctx.save()
    ctx.globalAlpha = 0.28
    ctx.drawImage(miniPanelImg, 2, 2, 18, 20, x + 2, y + 2, Math.max(1, w - 4), Math.max(1, h - 4))
    ctx.restore()
  }
  ctx.strokeStyle = borderStroke
  ctx.lineWidth = lineWidth
  ctx.strokeRect(x, y, w, h)
}

/**
 * Circular Diablo II stone skill socket (`800CtrlPnl7.dc6` left skill socket `x=117, y=52, w=48, h=48`
 * or `gemsocket.dc6` `28×28`) clipped inside a circular wheel slot.
 */
export function drawD2CircularStoneSocket(
  ctx: CanvasRenderingContext2D,
  ctrlPnlImg: HTMLImageElement | undefined,
  gemSocketImg: HTMLImageElement | undefined,
  cx: number,
  cy: number,
  r: number,
  fallbackFill: string,
): void {
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = fallbackFill
  ctx.fill()
  if (isD2ImgReady(ctrlPnlImg) || isD2ImgReady(gemSocketImg)) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, Math.max(2, r - 1), 0, Math.PI * 2)
    if (typeof ctx.clip === 'function') {
      ctx.clip()
    }
    if (isD2ImgReady(ctrlPnlImg)) {
      ctx.drawImage(ctrlPnlImg, 117, 52, 48, 48, cx - r, cy - r, r * 2, r * 2)
    } else if (isD2ImgReady(gemSocketImg)) {
      ctx.drawImage(gemSocketImg, 0, 0, 28, 28, cx - r, cy - r, r * 2, r * 2)
    }
    ctx.restore()
  }
}
