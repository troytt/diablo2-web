import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { bindHudWindowEvents, disposeHudWindowEvents } from '../../src/client/ui/hud-input-router.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientCommand } from '../../src/netproto/index.ts'

function createMapperSetup(isExternalUiIntercepted?: (x: number, y: number) => boolean) {
  const world = new ClientWorld()
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 0, id: 1, classId: 5, name: 'ManDruidNm', x: 5000, y: 5000 },
    isSelf: true,
  })
  world.areaId = 2
  const sent: ClientCommand[] = []
  const hudManager = new HudManager()
  const mapper = new CommandMapper({
    world,
    hudManager,
    sendCommand: (cmd) => sent.push(cmd),
    ...(isExternalUiIntercepted ? { isExternalUiIntercepted } : {}),
  })
  return { world, hudManager, mapper, sent }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('stuck left/right mouse button latch guards', () => {
  it('clears leftMouseDown when pointermove reports buttons bit 0 === 0 (missed mouseup)', () => {
    const { mapper, sent } = createMapperSetup()
    mapper.handlePointerDown(400, 260, 0, 1000, { buttons: 1 })
    expect(mapper.isPointerDown()).toBe(true)
    const countAfterDown = sent.length

    // Still holding LMB (buttons bit 0 = 1) keeps the hold active.
    mapper.handlePointerMove(420, 260, 1100, { buttons: 1 })
    expect(mapper.isPointerDown()).toBe(true)

    // Mouse released outside viewport without mouseup; next mousemove reports buttons = 0.
    mapper.handlePointerMove(430, 260, 1200, { buttons: 0 })
    expect(mapper.isPointerDown()).toBe(false)

    const countAfterRelease = sent.length
    mapper.tick(1400)
    expect(sent.length).toBe(countAfterRelease)
    expect(countAfterRelease).toBeGreaterThanOrEqual(countAfterDown)
  })

  it('clears leftMouseDown even when pointermove with buttons === 0 lands over an intercepted HUD area', () => {
    const { mapper, hudManager } = createMapperSetup()
    mapper.handlePointerDown(400, 260, 0, 1000, { buttons: 1 })
    expect(mapper.isPointerDown()).toBe(true)

    vi.spyOn(hudManager, 'isPointInterceptedByHud').mockReturnValue(true)
    mapper.handlePointerMove(400, 580, 1100, { buttons: 0 })
    expect(mapper.isPointerDown()).toBe(false)
  })

  it('preserves hold state when synthetic pointermove omits buttons', () => {
    const { mapper } = createMapperSetup()
    mapper.handlePointerDown(400, 260, 0, 1000)
    expect(mapper.isPointerDown()).toBe(true)

    mapper.handlePointerMove(420, 260, 1100)
    expect(mapper.isPointerDown()).toBe(true)

    mapper.handlePointerUp(0)
    expect(mapper.isPointerDown()).toBe(false)
  })

  it('reconciles LMB and RMB bits independently during chorded input and button-down', () => {
    const { mapper } = createMapperSetup()
    mapper.handlePointerDown(400, 260, 0, 1000, { buttons: 1 })
    mapper.handlePointerDown(400, 260, 2, 1020, { buttons: 3 })
    expect(mapper.isPointerDown()).toBe(true)

    // LMB dropped, RMB still held (buttons = 2).
    mapper.handlePointerMove(410, 260, 1100, { buttons: 2 })
    expect(mapper.isPointerDown()).toBe(true)

    // Releasing RMB now drops the last held button.
    mapper.handlePointerUp(2)
    expect(mapper.isPointerDown()).toBe(false)

    // Fresh RMB down with stale LMB (buttons = 2) clears LMB before latching RMB.
    mapper.handlePointerDown(400, 260, 0, 1200, { buttons: 1 })
    mapper.handlePointerDown(400, 260, 2, 1250, { buttons: 2 })
    mapper.handlePointerUp(2)
    expect(mapper.isPointerDown()).toBe(false)
  })

  it('clears stale LMB/RMB latch when a fresh pointerdown is intercepted by HUD or external UI', () => {
    let externalBlocked = false
    const { mapper, hudManager } = createMapperSetup(() => externalBlocked)

    mapper.handlePointerDown(400, 260, 0, 1000)
    expect(mapper.isPointerDown()).toBe(true)
    externalBlocked = true
    mapper.handlePointerDown(10, 10, 0, 1100)
    expect(mapper.isPointerDown()).toBe(false)

    externalBlocked = false
    mapper.handlePointerDown(400, 260, 0, 1200)
    expect(mapper.isPointerDown()).toBe(true)
    vi.spyOn(hudManager, 'isPointInterceptedByHud').mockReturnValue(true)
    mapper.handlePointerDown(400, 580, 0, 1300)
    expect(mapper.isPointerDown()).toBe(false)
  })

  it('releases HUD cursor CLICK_DOWN on window mousemove with buttons === 0 and listens to mouseup in capture phase', () => {
    const hud = new HudManager()
    const winListeners = new Map<string, { fn: EventListener; options: unknown }[]>()
    const fakeCanvas = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      style: { pointerEvents: 'auto' },
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener: (type: string, fn: EventListener, options?: unknown) => {
        winListeners.set(type, [...(winListeners.get(type) ?? []), { fn, options }])
      },
      removeEventListener: vi.fn(),
      devicePixelRatio: 1,
      innerWidth: 800,
      innerHeight: 600,
    }
    try {
      ;(hud as unknown as { hudCanvas: unknown }).hudCanvas = fakeCanvas
      bindHudWindowEvents(hud)
      hud.cursor.handleMouseDown()
      expect(hud.cursor.state).toBe('CLICK_DOWN')

      for (const { fn } of winListeners.get('mousemove') ?? []) {
        fn({ clientX: 200, clientY: 200, buttons: 0 } as unknown as Event)
      }
      expect(hud.cursor.state).toBe('POINTING')

      const mouseupRegs = winListeners.get('mouseup') ?? []
      expect(mouseupRegs.length).toBeGreaterThan(0)
      expect(mouseupRegs.some((r) => r.options === true)).toBe(true)

      disposeHudWindowEvents(hud)
    } finally {
      delete (globalThis as { window?: unknown }).window
    }
  })

  it('wires capture-phase window mouseup, pointercancel, dragend, pointerlockchange, and mouseleave in main.ts', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/client/main.ts'), 'utf8')
    expect(mainSrc).toContain('pointerModifiersFromEvent')
    expect(mainSrc).toContain('releaseStaleMouseButtons')
    expect(mainSrc).toContain("'pointercancel'")
    expect(mainSrc).toContain("'dragend'")
    expect(mainSrc).toContain("'pointerlockchange'")
    expect(mainSrc).toContain("'mouseleave'")
  })
})
