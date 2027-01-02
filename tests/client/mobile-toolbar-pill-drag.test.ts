import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clampMobileToolbarPillPosition,
  computeMobileToolbarPillBounds,
  fromNormalizedMobileToolbarPillPos,
  MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY,
  MobileToolbarPillController,
  parseMobileToolbarPillPos,
  toNormalizedMobileToolbarPillPos,
  type MobileToolbarPillBodyLike,
  type MobileToolbarPillElementLike,
  type MobileToolbarPillEventLike,
  type MobileToolbarPillStorageLike,
  type MobileToolbarPillWindowLike,
} from '../../src/client/toolbar/mobile-toolbar-pill.ts'

class MemoryStorage implements MobileToolbarPillStorageLike {
  readonly data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
}

class FakeEventTarget {
  private readonly listeners = new Map<string, Array<(ev: MobileToolbarPillEventLike) => void>>()

  addEventListener(type: string, listener: (ev: MobileToolbarPillEventLike) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: (ev: MobileToolbarPillEventLike) => void): void {
    const list = this.listeners.get(type)
    if (!list) return
    const idx = list.indexOf(listener)
    if (idx >= 0) list.splice(idx, 1)
  }

  dispatch(type: string, ev: MobileToolbarPillEventLike = {}): void {
    const list = this.listeners.get(type)
    if (!list) return
    for (const fn of [...list]) {
      fn(ev)
    }
  }
}

class FakePillElement extends FakeEventTarget implements MobileToolbarPillElementLike {
  readonly style = { left: '', top: '', right: '', bottom: '' }
  readonly attrs = new Map<string, string>()
  width: number
  height: number
  defaultLeft: number
  defaultTop: number
  capturedPointerIds: number[] = []
  releasedPointerIds: number[] = []

  constructor(defaultLeft = 88, defaultTop = 6, width = 84, height = 28) {
    super()
    this.defaultLeft = defaultLeft
    this.defaultTop = defaultTop
    this.width = width
    this.height = height
  }

  getBoundingClientRect() {
    const parsedLeft = this.style.left ? parseFloat(this.style.left) : NaN
    const parsedTop = this.style.top ? parseFloat(this.style.top) : NaN
    return {
      left: Number.isFinite(parsedLeft) ? parsedLeft : this.defaultLeft,
      top: Number.isFinite(parsedTop) ? parsedTop : this.defaultTop,
      width: this.width,
      height: this.height,
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointerIds.push(pointerId)
  }

  releasePointerCapture(pointerId: number): void {
    this.releasedPointerIds.push(pointerId)
  }
}

class FakeBody implements MobileToolbarPillBodyLike {
  readonly attrs = new Map<string, string>()
  constructor(initialToolbarState: 'collapsed' | 'expanded' = 'collapsed') {
    this.attrs.set('data-d2-mobile-toolbar', initialToolbarState)
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }
}

class FakeWindow extends FakeEventTarget implements MobileToolbarPillWindowLike {
  innerWidth: number
  innerHeight: number
  readonly safeVars: Record<string, string>

  constructor(width = 844, height = 390, safeVars: Record<string, string> = {}) {
    super()
    this.innerWidth = width
    this.innerHeight = height
    this.safeVars = safeVars
  }

  getComputedStyle() {
    return {
      getPropertyValue: (prop: string) => this.safeVars[prop] ?? '0px',
    }
  }
}

describe('Draggable Mobile Toolbar Pill (#d2-mobile-toolbar-pill)', () => {
  it('computes safe-area clamped bounds and round-trips normalized [0..1] positions', () => {
    const bounds = computeMobileToolbarPillBounds(844, 390, 84, 28, {
      left: 44,
      right: 44,
      top: 0,
      bottom: 21,
    })
    expect(bounds).toEqual({
      minX: 48,
      minY: 4,
      maxX: 844 - 44 - 84 - 4,
      maxY: 390 - 21 - 28 - 4,
    })

    // Out-of-range coordinates clamp strictly inside safe bounds
    expect(clampMobileToolbarPillPosition(-50, -20, bounds)).toEqual({ left: 48, top: 4 })
    expect(clampMobileToolbarPillPosition(1200, 900, bounds)).toEqual({
      left: bounds.maxX,
      top: bounds.maxY,
    })

    // Normalized conversion round-trips accurately
    const norm = toNormalizedMobileToolbarPillPos(500, 210, bounds)
    expect(norm.rx).toBeGreaterThan(0)
    expect(norm.rx).toBeLessThan(1)
    expect(fromNormalizedMobileToolbarPillPos(norm, bounds)).toEqual({ left: 500, top: 210 })

    // Corrupt storage values are rejected safely
    expect(parseMobileToolbarPillPos(null)).toBeNull()
    expect(parseMobileToolbarPillPos('not-json')).toBeNull()
    expect(parseMobileToolbarPillPos(JSON.stringify({ rx: 'bad', ry: 0.5 }))).toBeNull()
    expect(parseMobileToolbarPillPos(JSON.stringify({ rx: 2.5, ry: -0.2 }))).toEqual({
      rx: 1,
      ry: 0,
    })
  })

  it('toggles toolbar on tap (movement < threshold) without mutating saved position', () => {
    const pillEl = new FakePillElement(88, 6, 84, 28)
    const bodyEl = new FakeBody('collapsed')
    const win = new FakeWindow(844, 390)
    const storage = new MemoryStorage()
    let nowMs = 1000
    const ctrl = new MobileToolbarPillController({
      pillEl,
      bodyEl,
      win,
      storage,
      now: () => nowMs,
    })

    expect(pillEl.getAttribute('data-d2-pill-managed')).toBe('true')

    // Small 3px touch jitter is treated as a tap, NOT a drag
    pillEl.dispatch('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: 110, clientY: 18 })
    win.dispatch('pointermove', { pointerId: 7, pointerType: 'touch', clientX: 113, clientY: 19 })
    expect(ctrl.isDragging()).toBe(false)
    expect(pillEl.getAttribute('data-d2-pill-dragging')).toBeNull()

    win.dispatch('pointerup', { pointerId: 7, pointerType: 'touch', clientX: 113, clientY: 19 })
    pillEl.dispatch('click', {})

    expect(bodyEl.getAttribute('data-d2-mobile-toolbar')).toBe('expanded')
    expect(storage.getItem(MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY)).toBeNull()

    // Second tap collapses it again
    pillEl.dispatch('click', {})
    expect(bodyEl.getAttribute('data-d2-mobile-toolbar')).toBe('collapsed')

    ctrl.dispose()
    expect(pillEl.getAttribute('data-d2-pill-managed')).toBeNull()
  })

  it('drags pill smoothly within viewport bounds, suppresses trailing click, persists across reload, and reclamps on resize', () => {
    const pillEl = new FakePillElement(88, 6, 84, 28)
    const bodyEl = new FakeBody('collapsed')
    const win = new FakeWindow(844, 390, { '--safe-left': '20px', '--safe-right': '20px' })
    const doc = { documentElement: {} as Element }
    const storage = new MemoryStorage()
    let nowMs = 5000
    const ctrl = new MobileToolbarPillController({
      pillEl,
      bodyEl,
      win,
      doc,
      storage,
      now: () => nowMs,
    })

    // Drag from (110, 18) by (+520, +240)
    let pointerDownStopped = false
    pillEl.dispatch('pointerdown', {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 110,
      clientY: 18,
      stopPropagation: () => {
        pointerDownStopped = true
      },
    })
    expect(pointerDownStopped).toBe(true)
    expect(pillEl.capturedPointerIds).toEqual([3])

    let movePrevented = false
    win.dispatch('pointermove', {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 630,
      clientY: 258,
      preventDefault: () => {
        movePrevented = true
      },
    })
    expect(movePrevented).toBe(true)
    expect(ctrl.isDragging()).toBe(true)
    expect(pillEl.getAttribute('data-d2-pill-dragging')).toBe('true')
    expect(pillEl.style.left).toBe('608px')
    expect(pillEl.style.top).toBe('246px')

    // Drag far beyond bottom-right edge -> strictly clamped inside safe area
    win.dispatch('pointermove', {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 2000,
      clientY: 1000,
    })
    const expectedMaxLeft = 844 - 20 - 84 - 4
    const expectedMaxTop = 390 - 28 - 4
    expect(pillEl.style.left).toBe(`${expectedMaxLeft}px`)
    expect(pillEl.style.top).toBe(`${expectedMaxTop}px`)

    // End drag -> persists normalized position and clears dragging state
    win.dispatch('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 2000, clientY: 1000 })
    expect(ctrl.isDragging()).toBe(false)
    expect(pillEl.getAttribute('data-d2-pill-dragging')).toBeNull()
    expect(pillEl.releasedPointerIds).toEqual([3])

    // Trailing browser click immediately after drag must NOT toggle the toolbar
    let clickPrevented = false
    pillEl.dispatch('click', {
      preventDefault: () => {
        clickPrevented = true
      },
    })
    expect(clickPrevented).toBe(true)
    expect(bodyEl.getAttribute('data-d2-mobile-toolbar')).toBe('collapsed')

    // Rapid genuine tap right after a touch drag (when browser emits no trailing click)
    // must NOT be swallowed because the new pointerdown clears click suppression
    pillEl.dispatch('pointerdown', { pointerId: 4, pointerType: 'touch', clientX: 700, clientY: 340 })
    win.dispatch('pointermove', { pointerId: 4, pointerType: 'touch', clientX: 640, clientY: 300 })
    win.dispatch('pointerup', { pointerId: 4, pointerType: 'touch', clientX: 640, clientY: 300 })
    // No trailing click dispatched; 50ms later user immediately taps
    nowMs += 50
    pillEl.dispatch('pointerdown', { pointerId: 5, pointerType: 'touch', clientX: 640, clientY: 300 })
    win.dispatch('pointerup', { pointerId: 5, pointerType: 'touch', clientX: 640, clientY: 300 })
    pillEl.dispatch('click', {})
    expect(bodyEl.getAttribute('data-d2-mobile-toolbar')).toBe('expanded')
    // Collapse again and re-drag back to bottom-right to test persistence & resize clamping
    pillEl.dispatch('click', {})
    expect(bodyEl.getAttribute('data-d2-mobile-toolbar')).toBe('collapsed')
    pillEl.dispatch('pointerdown', { pointerId: 6, pointerType: 'touch', clientX: 640, clientY: 300 })
    win.dispatch('pointermove', { pointerId: 6, pointerType: 'touch', clientX: 2000, clientY: 1000 })
    win.dispatch('pointerup', { pointerId: 6, pointerType: 'touch', clientX: 2000, clientY: 1000 })

    // Persisted position is stored in localStorage
    const savedRaw = storage.getItem(MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY)
    expect(parseMobileToolbarPillPos(savedRaw)).toEqual({ rx: 1, ry: 1 })

    // Resizing / rotating viewport reclamps smoothly inside new dimensions
    win.innerWidth = 667
    win.innerHeight = 375
    win.dispatch('resize', {})
    expect(pillEl.style.left).toBe(`${667 - 20 - 84 - 4}px`)
    expect(pillEl.style.top).toBe(`${375 - 28 - 4}px`)

    ctrl.dispose()

    // New page reload restores the persisted position automatically
    const pillEl2 = new FakePillElement(88, 6, 84, 28)
    const ctrl2 = new MobileToolbarPillController({
      pillEl: pillEl2,
      bodyEl,
      win,
      doc,
      storage,
      now: () => nowMs + 1000,
    })
    expect(pillEl2.style.left).toBe(`${667 - 20 - 84 - 4}px`)
    expect(pillEl2.style.top).toBe(`${375 - 28 - 4}px`)

    // Subsequent normal tap works cleanly after reload
    pillEl2.dispatch('click', {})
    expect(bodyEl.getAttribute('data-d2-mobile-toolbar')).toBe('expanded')

    ctrl2.dispose()
  })

  it('configures play.html with touch-action: none, dragging CSS state, and managed click guard', () => {
    const playHtml = readFileSync(resolve(process.cwd(), 'play.html'), 'utf8')
    expect(playHtml).toContain('touch-action: none;')
    expect(playHtml).toContain('#d2-mobile-toolbar-pill[data-d2-pill-dragging="true"]')
    expect(playHtml).toContain("data-d2-pill-managed")
    expect(playHtml).toContain(MOBILE_TOOLBAR_PILL_POS_STORAGE_KEY)
  })
})
