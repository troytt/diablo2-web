import { normalizeSafeAreaInsets, type SafeAreaInsets } from '../ui/hud-viewport-layout.ts'

export const MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY = 'd2web.mobileToolbarPillPos.v1'
export const MOBILE_TOOLBAR_PILL_DRAG_THRESHOLD_PX = 8
export const MOBILE_TOOLBAR_PILL_MARGIN_PX = 4
export const MOBILE_TOOLBAR_PILL_FALLBACK_WIDTH = 84
export const MOBILE_TOOLBAR_PILL_FALLBACK_HEIGHT = 28
export const MOBILE_TOOLBAR_PILL_CLICK_SUPPRESS_MS = 400

export interface MobileToolbarPillNormalizedPos {
  readonly rx: number
  readonly ry: number
}

export interface MobileToolbarPillPixelPos {
  readonly left: number
  readonly top: number
}

export interface MobileToolbarPillBounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export interface MobileToolbarPillStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface MobileToolbarPillEventLike {
  readonly pointerId?: number | undefined
  readonly pointerType?: string | undefined
  readonly button?: number | undefined
  readonly clientX?: number | undefined
  readonly clientY?: number | undefined
  preventDefault?: (() => void) | undefined
  stopPropagation?: (() => void) | undefined
}

export interface MobileToolbarPillRectLike {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface MobileToolbarPillElementLike {
  readonly style: {
    left: string
    top: string
    right: string
    bottom: string
  }
  getBoundingClientRect(): MobileToolbarPillRectLike
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  addEventListener(type: string, listener: (ev: MobileToolbarPillEventLike) => void, options?: unknown): void
  removeEventListener(type: string, listener: (ev: MobileToolbarPillEventLike) => void): void
  setPointerCapture?: ((pointerId: number) => void) | undefined
  releasePointerCapture?: ((pointerId: number) => void) | undefined
}

export interface MobileToolbarPillBodyLike {
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
}

export interface MobileToolbarPillWindowLike {
  readonly innerWidth: number
  readonly innerHeight: number
  readonly localStorage?: MobileToolbarPillStorageLike | undefined
  getComputedStyle?: ((el: Element) => { getPropertyValue(prop: string): string }) | undefined
  addEventListener(type: string, listener: (ev: MobileToolbarPillEventLike) => void, options?: unknown): void
  removeEventListener(type: string, listener: (ev: MobileToolbarPillEventLike) => void): void
}

export interface MobileToolbarPillDocumentLike {
  readonly documentElement?: Element | null | undefined
}

export interface MobileToolbarPillControllerOptions {
  readonly pillEl: MobileToolbarPillElementLike
  readonly bodyEl: MobileToolbarPillBodyLike
  readonly win: MobileToolbarPillWindowLike
  readonly doc?: MobileToolbarPillDocumentLike | null | undefined
  readonly storage?: MobileToolbarPillStorageLike | null | undefined
  readonly dragThresholdPx?: number | undefined
  readonly marginPx?: number | undefined
  readonly now?: (() => number) | undefined
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo
  return v < lo ? lo : v > hi ? hi : v
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000
}

export function parseMobileToolbarPillPos(raw: string | null): MobileToolbarPillNormalizedPos | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<MobileToolbarPillNormalizedPos> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.rx !== 'number' || !Number.isFinite(parsed.rx)) return null
    if (typeof parsed.ry !== 'number' || !Number.isFinite(parsed.ry)) return null
    return {
      rx: round4(clamp(parsed.rx, 0, 1)),
      ry: round4(clamp(parsed.ry, 0, 1)),
    }
  } catch {
    return null
  }
}

export function serializeMobileToolbarPillPos(pos: MobileToolbarPillNormalizedPos): string {
  return JSON.stringify({
    rx: round4(clamp(pos.rx, 0, 1)),
    ry: round4(clamp(pos.ry, 0, 1)),
  })
}

export function computeMobileToolbarPillBounds(
  viewportWidth: number,
  viewportHeight: number,
  pillWidth: number,
  pillHeight: number,
  safeInsets?: Partial<SafeAreaInsets> | null | undefined,
  marginPx: number = MOBILE_TOOLBAR_PILL_MARGIN_PX,
): MobileToolbarPillBounds {
  const insets = normalizeSafeAreaInsets(safeInsets)
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 800
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 600
  const pw = Number.isFinite(pillWidth) && pillWidth > 0 ? pillWidth : MOBILE_TOOLBAR_PILL_FALLBACK_WIDTH
  const ph = Number.isFinite(pillHeight) && pillHeight > 0 ? pillHeight : MOBILE_TOOLBAR_PILL_FALLBACK_HEIGHT
  const margin = Number.isFinite(marginPx) && marginPx >= 0 ? marginPx : MOBILE_TOOLBAR_PILL_MARGIN_PX

  const minX = insets.left + margin
  const minY = insets.top + margin
  const maxX = Math.max(minX, vw - insets.right - pw - margin)
  const maxY = Math.max(minY, vh - insets.bottom - ph - margin)
  return { minX, minY, maxX, maxY }
}

export function clampMobileToolbarPillPosition(
  left: number,
  top: number,
  bounds: MobileToolbarPillBounds,
): MobileToolbarPillPixelPos {
  return {
    left: Math.round(clamp(left, bounds.minX, bounds.maxX)),
    top: Math.round(clamp(top, bounds.minY, bounds.maxY)),
  }
}

export function toNormalizedMobileToolbarPillPos(
  left: number,
  top: number,
  bounds: MobileToolbarPillBounds,
): MobileToolbarPillNormalizedPos {
  const spanX = bounds.maxX - bounds.minX
  const spanY = bounds.maxY - bounds.minY
  const rx = spanX > 0 ? clamp((left - bounds.minX) / spanX, 0, 1) : 0
  const ry = spanY > 0 ? clamp((top - bounds.minY) / spanY, 0, 1) : 0
  return { rx: round4(rx), ry: round4(ry) }
}

export function fromNormalizedMobileToolbarPillPos(
  pos: MobileToolbarPillNormalizedPos,
  bounds: MobileToolbarPillBounds,
): MobileToolbarPillPixelPos {
  const rx = clamp(pos.rx, 0, 1)
  const ry = clamp(pos.ry, 0, 1)
  return {
    left: Math.round(bounds.minX + rx * (bounds.maxX - bounds.minX)),
    top: Math.round(bounds.minY + ry * (bounds.maxY - bounds.minY)),
  }
}

export function readSafeAreaInsetsCss(
  win: MobileToolbarPillWindowLike,
  doc?: MobileToolbarPillDocumentLike | null | undefined,
): SafeAreaInsets {
  if (!doc?.documentElement || typeof win.getComputedStyle !== 'function') {
    return { top: 0, right: 0, bottom: 0, left: 0 }
  }
  try {
    const style = win.getComputedStyle(doc.documentElement)
    if (!style || typeof style.getPropertyValue !== 'function') {
      return { top: 0, right: 0, bottom: 0, left: 0 }
    }
    const parsePx = (prop: string): number => {
      const n = parseFloat(style.getPropertyValue(prop) || '0')
      return Number.isFinite(n) && n > 0 ? n : 0
    }
    return normalizeSafeAreaInsets({
      top: parsePx('--safe-top'),
      right: parsePx('--safe-right'),
      bottom: parsePx('--safe-bottom'),
      left: parsePx('--safe-left'),
    })
  } catch {
    return { top: 0, right: 0, bottom: 0, left: 0 }
  }
}

/**
 * Makes the mobile collapsible toolbar pill (`#d2-mobile-toolbar-pill`) draggable across
 * the viewport while keeping quick taps responsive to expand/collapse the top toolbar.
 *
 * - Distinguishes drags (`>= 8px` movement) from taps so dragging never toggles the toolbar.
 * - Clamps coordinates inside viewport safe-area bounds during drag and on resize/rotation.
 * - Persists normalized `[0..1]` position to `localStorage` so the user's preferred spot
 *   survives reloads and orientation changes.
 */
export class MobileToolbarPillController {
  private readonly pillEl: MobileToolbarPillElementLike
  private readonly bodyEl: MobileToolbarPillBodyLike
  private readonly win: MobileToolbarPillWindowLike
  private readonly doc: MobileToolbarPillDocumentLike | null
  private readonly storage: MobileToolbarPillStorageLike | null
  private readonly dragThresholdPx: number
  private readonly marginPx: number
  private readonly now: () => number

  private activePointerId: number | null = null
  private startClientX = 0
  private startClientY = 0
  private originLeft = 0
  private originTop = 0
  private activePillWidth = MOBILE_TOOLBAR_PILL_FALLBACK_WIDTH
  private activePillHeight = MOBILE_TOOLBAR_PILL_FALLBACK_HEIGHT
  private hasDragged = false
  private currentPixelPos: MobileToolbarPillPixelPos | null = null
  private savedNormalizedPos: MobileToolbarPillNormalizedPos | null = null
  private suppressClickUntilMs = 0
  private disposed = false

  private readonly onTouchStart = (ev: MobileToolbarPillEventLike): void => {
    ev.stopPropagation?.()
  }

  private readonly onPointerDown = (ev: MobileToolbarPillEventLike): void => {
    if (this.disposed) return
    if (this.activePointerId !== null) return
    if (ev.pointerType === 'mouse' && typeof ev.button === 'number' && ev.button !== 0) {
      return
    }
    ev.stopPropagation?.()
    this.suppressClickUntilMs = 0
    const rect = this.pillEl.getBoundingClientRect()
    this.activePointerId = typeof ev.pointerId === 'number' ? ev.pointerId : 1
    this.startClientX = typeof ev.clientX === 'number' ? ev.clientX : 0
    this.startClientY = typeof ev.clientY === 'number' ? ev.clientY : 0
    this.originLeft = Number.isFinite(rect.left) ? rect.left : 0
    this.originTop = Number.isFinite(rect.top) ? rect.top : 0
    this.activePillWidth =
      Number.isFinite(rect.width) && rect.width > 0 ? rect.width : MOBILE_TOOLBAR_PILL_FALLBACK_WIDTH
    this.activePillHeight =
      Number.isFinite(rect.height) && rect.height > 0 ? rect.height : MOBILE_TOOLBAR_PILL_FALLBACK_HEIGHT
    this.hasDragged = false
    try {
      this.pillEl.setPointerCapture?.(this.activePointerId)
    } catch {
      // ignore synthetic events without an active browser pointer
    }
  }

  private readonly onPointerMove = (ev: MobileToolbarPillEventLike): void => {
    if (this.disposed || this.activePointerId === null) return
    const pid = typeof ev.pointerId === 'number' ? ev.pointerId : 1
    if (pid !== this.activePointerId) return

    const cx = typeof ev.clientX === 'number' ? ev.clientX : this.startClientX
    const cy = typeof ev.clientY === 'number' ? ev.clientY : this.startClientY
    const dx = cx - this.startClientX
    const dy = cy - this.startClientY

    if (!this.hasDragged) {
      if (Math.hypot(dx, dy) < this.dragThresholdPx) return
      this.hasDragged = true
      this.pillEl.setAttribute('data-d2-pill-dragging', 'true')
    }

    ev.preventDefault?.()
    const bounds = this.computeBounds(this.activePillWidth, this.activePillHeight)
    const clamped = clampMobileToolbarPillPosition(this.originLeft + dx, this.originTop + dy, bounds)
    this.applyPixelPosition(clamped)
  }

  private readonly onPointerEnd = (ev: MobileToolbarPillEventLike): void => {
    if (this.disposed || this.activePointerId === null) return
    const pid = typeof ev.pointerId === 'number' ? ev.pointerId : 1
    if (pid !== this.activePointerId) return

    try {
      this.pillEl.releasePointerCapture?.(pid)
    } catch {
      // ignore release failure if capture was never active
    }
    const wasDragged = this.hasDragged
    this.activePointerId = null
    this.hasDragged = false
    this.pillEl.removeAttribute('data-d2-pill-dragging')

    if (wasDragged && this.currentPixelPos) {
      const bounds = this.computeBounds(this.activePillWidth, this.activePillHeight)
      const normalized = toNormalizedMobileToolbarPillPos(
        this.currentPixelPos.left,
        this.currentPixelPos.top,
        bounds,
      )
      this.savedNormalizedPos = normalized
      this.persistNormalizedPosition(normalized)
      this.suppressClickUntilMs = this.now() + MOBILE_TOOLBAR_PILL_CLICK_SUPPRESS_MS
    }
  }

  private readonly onClick = (ev: MobileToolbarPillEventLike): void => {
    if (this.disposed) return
    if (this.suppressClickUntilMs > 0) {
      const until = this.suppressClickUntilMs
      this.suppressClickUntilMs = 0
      if (this.now() <= until) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        return
      }
    }
    const cur = this.bodyEl.getAttribute('data-d2-mobile-toolbar')
    this.bodyEl.setAttribute('data-d2-mobile-toolbar', cur === 'collapsed' ? 'expanded' : 'collapsed')
  }

  private readonly onViewportResize = (): void => {
    this.syncViewport()
  }

  constructor(options: MobileToolbarPillControllerOptions) {
    this.pillEl = options.pillEl
    this.bodyEl = options.bodyEl
    this.win = options.win
    this.doc = options.doc ?? null
    this.storage = options.storage !== undefined ? options.storage : (options.win.localStorage ?? null)
    this.dragThresholdPx =
      options.dragThresholdPx !== undefined && options.dragThresholdPx > 0
        ? options.dragThresholdPx
        : MOBILE_TOOLBAR_PILL_DRAG_THRESHOLD_PX
    this.marginPx =
      options.marginPx !== undefined && options.marginPx >= 0
        ? options.marginPx
        : MOBILE_TOOLBAR_PILL_MARGIN_PX
    this.now = options.now ?? (() => Date.now())

    this.pillEl.setAttribute('data-d2-pill-managed', 'true')
    this.loadSavedPosition()

    this.pillEl.addEventListener('touchstart', this.onTouchStart, { passive: true })
    this.pillEl.addEventListener('pointerdown', this.onPointerDown)
    this.pillEl.addEventListener('click', this.onClick)
    this.win.addEventListener('pointermove', this.onPointerMove)
    this.win.addEventListener('pointerup', this.onPointerEnd)
    this.win.addEventListener('pointercancel', this.onPointerEnd)
    this.win.addEventListener('resize', this.onViewportResize)
    this.win.addEventListener('orientationchange', this.onViewportResize)
  }

  getPosition(): MobileToolbarPillPixelPos | null {
    return this.currentPixelPos
  }

  getNormalizedPosition(): MobileToolbarPillNormalizedPos | null {
    return this.savedNormalizedPos
  }

  isDragging(): boolean {
    return this.hasDragged
  }

  syncViewport(): void {
    if (this.disposed || this.savedNormalizedPos === null) return
    const rect = this.pillEl.getBoundingClientRect()
    const bounds = this.computeBounds(rect.width, rect.height)
    const pixel = fromNormalizedMobileToolbarPillPos(this.savedNormalizedPos, bounds)
    this.applyPixelPosition(pixel)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.activePointerId = null
    this.hasDragged = false
    this.pillEl.removeAttribute('data-d2-pill-dragging')
    this.pillEl.removeAttribute('data-d2-pill-managed')
    this.pillEl.removeEventListener('touchstart', this.onTouchStart)
    this.pillEl.removeEventListener('pointerdown', this.onPointerDown)
    this.pillEl.removeEventListener('click', this.onClick)
    this.win.removeEventListener('pointermove', this.onPointerMove)
    this.win.removeEventListener('pointerup', this.onPointerEnd)
    this.win.removeEventListener('pointercancel', this.onPointerEnd)
    this.win.removeEventListener('resize', this.onViewportResize)
    this.win.removeEventListener('orientationchange', this.onViewportResize)
  }

  private computeBounds(pillWidth: number, pillHeight: number): MobileToolbarPillBounds {
    const safeInsets = readSafeAreaInsetsCss(this.win, this.doc)
    return computeMobileToolbarPillBounds(
      this.win.innerWidth,
      this.win.innerHeight,
      pillWidth,
      pillHeight,
      safeInsets,
      this.marginPx,
    )
  }

  private applyPixelPosition(pos: MobileToolbarPillPixelPos): void {
    this.currentPixelPos = pos
    this.pillEl.style.left = `${pos.left}px`
    this.pillEl.style.top = `${pos.top}px`
    this.pillEl.style.right = 'auto'
    this.pillEl.style.bottom = 'auto'
  }

  private loadSavedPosition(): void {
    if (!this.storage) return
    try {
      const raw = this.storage.getItem(MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY)
      const parsed = parseMobileToolbarPillPos(raw)
      if (!parsed) return
      this.savedNormalizedPos = parsed
      this.syncViewport()
    } catch {
      // ignore restricted storage access
    }
  }

  private persistNormalizedPosition(pos: MobileToolbarPillNormalizedPos): void {
    if (!this.storage) return
    try {
      this.storage.setItem(MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY, serializeMobileToolbarPillPos(pos))
    } catch {
      // ignore storage quota / private mode errors
    }
  }
}

export function attachMobileToolbarPill(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  win: Window | undefined = typeof window !== 'undefined' ? window : undefined,
): MobileToolbarPillController | null {
  if (!doc || !win || !doc.body) return null
  const pillEl = doc.getElementById('d2-mobile-toolbar-pill')
  if (!pillEl) return null
  return new MobileToolbarPillController({
    pillEl: pillEl as unknown as MobileToolbarPillElementLike,
    bodyEl: doc.body,
    win: win as unknown as MobileToolbarPillWindowLike,
    doc,
  })
}
