/**
 * #940 R3 — dedicated cursor layer regression tests.
 *
 * Ground truth: with a `cursorCanvas`, `render()` repaints the cursor layer every
 * call (ahead of both idle gates) while the HUD canvas itself is skipped when the
 * repaint signature is unchanged — cursor animation no longer forces HUD repaints.
 * Leaving the in-game view must clear and hide the layer (no stale cursor over the
 * front-end); a HudManager constructed WITHOUT the layer keeps the legacy inline
 * cursor draw and `setCursorLayerActive` must stay a no-op there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { hudRepaintUnchanged } from '../../src/client/ui/hud-world-overlays.ts'
import { getGlobalD2rUiAssetsService } from '../../src/client/ui/d2r-ui-service.ts'
import { BAKED_UI_MANIFEST } from '../../src/common/items/baked-ui-meta.ts'
import type { UiInventoryItem } from '../../src/common/items/inventory-model.ts'

function createMockCanvas(width = 800, height = 600) {
  const ctx: any = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    imageSmoothingEnabled: false,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    createImageData: vi.fn((w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    setTransform: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
  }
  const canvas: any = {
    width,
    height,
    style: {},
    getContext: vi.fn(() => ctx),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  }
  return { canvas, ctx }
}

describe('#940 R3 dedicated cursor layer', () => {
  it('skips unchanged cursor frames, repaints on mouse move, and hides when deactivated', () => {
    const hud = createMockCanvas()
    const layer = createMockCanvas()
    const m = new HudManager(hud.canvas, undefined, layer.canvas)
    m.enableIdleThrottle = true

    // First call: full HUD paint + first layer paint (sizes the layer canvas).
    m.render(1000)
    expect(hud.ctx.clearRect).toHaveBeenCalled()

    // 5ms later, nothing changed: neither the HUD canvas nor the cursor layer
    // may rasterize (both layers hit their own skip signature).
    hud.ctx.clearRect.mockClear()
    layer.ctx.clearRect.mockClear()
    m.render(1005)
    expect(hud.ctx.clearRect).not.toHaveBeenCalled()
    expect(layer.ctx.clearRect).not.toHaveBeenCalled()

    // A mouse move must repaint the cursor layer even while the HUD itself is
    // still within the idle window (the HUD signature also contains the mouse,
    // so both repaint here — the point is the layer never lags behind).
    m.handleMouseMove(320, 240)
    m.render(1010)
    expect(layer.ctx.clearRect).toHaveBeenCalled()

    // 250ms safety net: a due full repaint must clear the HUD canvas again.
    hud.ctx.clearRect.mockClear()
    m.render(1400)
    expect(hud.ctx.clearRect).toHaveBeenCalled()

    // Leaving the in-game view clears and hides the layer.
    m.setCursorLayerActive(false)
    expect(layer.canvas.style.display).toBe('none')
    expect(layer.ctx.clearRect).toHaveBeenCalled()
  })

  it('without a cursor layer the cursor keeps the legacy inline path (setCursorLayerActive is a no-op)', () => {
    const hud = createMockCanvas()
    const m = new HudManager(hud.canvas)
    m.render(1000)
    expect(hud.ctx.clearRect).toHaveBeenCalled()
    expect(() => m.setCursorLayerActive(false)).not.toThrow()
    expect(hud.canvas.style.display).toBeUndefined()
  })

  describe('D2R HD icon revision invalidation', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    function makeHeldCap(): UiInventoryItem {
      return {
        id: 'held-cap-1',
        code: 'cap',
        invFile: 'invcap',
        name: 'Cap',
        nameZh: '帽',
        baseNameZh: '帽',
        quality: 'normal',
        invWidth: 2,
        invHeight: 2,
        allowedSlots: ['helm'],
        stats: [],
      }
    }

    it('repaints renderCursorLayer immediately for a stationary held item when getIconRevision() bumps', () => {
      const svc = getGlobalD2rUiAssetsService()
      const prevConfig = svc.getConfig()
      let rev = svc.getIconRevision()
      vi.spyOn(svc, 'getIconRevision').mockImplementation(() => rev)

      const hud = createMockCanvas()
      const layer = createMockCanvas()
      const m = new HudManager(hud.canvas, undefined, layer.canvas)
      m.enableIdleThrottle = true
      m.inventory.cursorItem = makeHeldCap()
      m.handleMouseMove(300, 250)

      try {
        // Initial paint
        m.render(1000)
        expect(layer.ctx.clearRect).toHaveBeenCalled()

        // Stationary mouse + unchanged revision -> cursor layer skipped
        layer.ctx.clearRect.mockClear()
        hud.ctx.clearRect.mockClear()
        m.render(1005)
        expect(layer.ctx.clearRect).not.toHaveBeenCalled()
        expect(hud.ctx.clearRect).not.toHaveBeenCalled()

        // Async HD icon page load or toggle bumps iconRevision without moving mouse
        rev += 1
        m.render(1010)
        expect(layer.ctx.clearRect).toHaveBeenCalledTimes(1)
        expect(hud.ctx.clearRect).toHaveBeenCalledTimes(1)
      } finally {
        svc.setConfig(prevConfig)
      }
    })

    it('hudRepaintUnchanged returns false immediately when d2rIconRevision increments', () => {
      const svc = getGlobalD2rUiAssetsService()
      let rev = svc.getIconRevision()
      vi.spyOn(svc, 'getIconRevision').mockImplementation(() => rev)

      const hud = createMockCanvas()
      const layer = createMockCanvas()
      const m = new HudManager(hud.canvas, undefined, layer.canvas)
      m.rightPanel = 'inv'
      m.inventory.visible = true
      ;(m as unknown as { lastFullHudRepaintMs: number }).lastFullHudRepaintMs = 1000

      // Seed signature
      expect(hudRepaintUnchanged(m, 1010)).toBe(false)
      expect(hudRepaintUnchanged(m, 1020)).toBe(true)

      // Revision increment invalidates immediately (< 250ms safety window)
      rev += 1
      expect(hudRepaintUnchanged(m, 1030)).toBe(false)
      expect(hudRepaintUnchanged(m, 1040)).toBe(true)
    })

    it('renderCursor passes held cursorItem so HD icon renders on cursor layer at vanilla logical dimensions', () => {
      const svc = getGlobalD2rUiAssetsService()
      const hdCapSource = { tag: 'hd-cap-cursor' } as unknown as HTMLImageElement
      vi.spyOn(svc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(svc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invcap') {
          return { source: hdCapSource, sx: 0, sy: 0, sw: 224, sh: 224 }
        }
        return null
      })

      const hud = createMockCanvas()
      const layer = createMockCanvas()
      const m = new HudManager(hud.canvas, undefined, layer.canvas)
      const cap = makeHeldCap()
      const rect = BAKED_UI_MANIFEST.itemRects.invcap!
      const internal = m as unknown as { images: Map<string, HTMLImageElement> }
      internal.images.set('itemsAtlas', { tag: 'vanilla-items-atlas' } as unknown as HTMLImageElement)
      m.inventory.cursorItem = cap
      m.handleMouseMove(300, 250)

      m.render(1000)

      expect(resolveSpy).toHaveBeenCalledWith('invcap', null)
      const hdDraw = layer.ctx.drawImage.mock.calls.find((c: unknown[]) => c[0] === hdCapSource)
      expect(hdDraw).toBeDefined()
      expect(hdDraw).toEqual([
        hdCapSource,
        0,
        0,
        224,
        224,
        Math.round(300 - rect.w / 2),
        Math.round(250 - rect.h / 2),
        rect.w,
        rect.h,
      ])
      expect(layer.ctx.imageSmoothingEnabled).toBe(false)
    })
  })
})
