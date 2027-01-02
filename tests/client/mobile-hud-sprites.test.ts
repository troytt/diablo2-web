import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  drawMobileNineSlice,
  drawMobileOrb,
  drawMobileSprite,
  drawMobileSpriteFit,
  isMobileHudAtlasReady,
  MOBILE_HUD_ATLAS_FRAMES,
  MOBILE_HUD_ATLAS_URL,
  MOBILE_HUD_NINE_SLICES,
  type MobileHudNineSliceKey,
  type MobileHudSpriteKey,
} from '../../src/client/ui/mobile-hud-sprites.ts'
import { D2FontRenderer } from '../../src/client/ui/font.ts'
import {
  computeCompactD2rHudMetrics,
  hitTestCompactD2rHud,
  TouchControlsHud,
} from '../../src/client/ui/touch-controls.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { renderHudFrame } from '../../src/client/ui/hud-world-overlays.ts'
import { buildCompactHudLayoutOptions } from '../../src/client/ui/hud-input-router.ts'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { getViewportProfile } from '../../src/client/view/viewport-profile.ts'
import { VALID_VIEWPORT_RESOLUTIONS } from '../../src/client/settings/client-settings.ts'

const MOBILE_HUD_ASSET_DIR = resolve(
  import.meta.dirname,
  '../../public/ui-pd2/mobile-hud',
)

function readPngInfo(buf: Buffer): { width: number; height: number; chunkTypes: string[] } {
  const sig = buf.subarray(0, 8)
  expect(sig.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
  const chunkTypes: string[] = []
  let offset = 8
  let width = 0
  let height = 0
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    chunkTypes.push(type)
    if (type === 'IHDR') {
      width = buf.readUInt32BE(offset + 8)
      height = buf.readUInt32BE(offset + 12)
    }
    offset += 12 + len
    if (type === 'IEND') break
  }
  return { width, height, chunkTypes }
}

interface MockDrawImageCall {
  readonly img: unknown
  readonly sx: number
  readonly sy: number
  readonly sw: number
  readonly sh: number
  readonly dx: number
  readonly dy: number
  readonly dw: number
  readonly dh: number
}

function createRecordingCanvasCtx() {
  const drawCalls: MockDrawImageCall[] = []
  const textCalls: Array<{ text: string; x: number; y: number }> = []
  const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: unknown }> = []

  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRectCalls.push({ x, y, w, h, fillStyle: ctx.fillStyle })
    }),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
    measureText: (text: string) => ({ width: text.length * 8 }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      textCalls.push({ text, x, y })
    }),
    strokeText: vi.fn(),
    drawImage: vi.fn((...args: unknown[]) => {
      if (args.length === 9) {
        drawCalls.push({
          img: args[0],
          sx: args[1] as number,
          sy: args[2] as number,
          sw: args[3] as number,
          sh: args[4] as number,
          dx: args[5] as number,
          dy: args[6] as number,
          dw: args[7] as number,
          dh: args[8] as number,
        })
      }
    }),
  }

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    raw: ctx,
    drawCalls,
    textCalls,
    fillRectCalls,
  }
}

function makeMockAtlasImage(): HTMLImageElement {
  return {
    complete: true,
    naturalWidth: 1536,
    naturalHeight: 1168,
    width: 1536,
    height: 1168,
    src: MOBILE_HUD_ATLAS_URL,
  } as unknown as HTMLImageElement
}

describe('mobile-hud-sprites atlas, Canvas 2D helpers & collapsible utility rail', () => {
  it('ships valid tracked RGBA PNG assets with clean metadata and in-bounds atlas frames', () => {
    const requiredAssets = ['atlas.png', 'key.png', 'key-pressed.png', 'gear.png']
    for (const file of requiredAssets) {
      const pngPath = resolve(MOBILE_HUD_ASSET_DIR, file)
      expect(existsSync(pngPath), `missing ${file}`).toBe(true)

      const info = readPngInfo(readFileSync(pngPath))
      expect(info.width).toBeGreaterThan(0)
      expect(info.height).toBeGreaterThan(0)
      for (const forbiddenChunk of ['tEXt', 'iTXt', 'zTXt', 'eXIf']) {
        expect(info.chunkTypes).not.toContain(forbiddenChunk)
      }
    }

    const atlasInfo = readPngInfo(readFileSync(resolve(MOBILE_HUD_ASSET_DIR, 'atlas.png')))
    for (const [key, frame] of Object.entries(MOBILE_HUD_ATLAS_FRAMES)) {
      expect(frame.x, `${key}.x`).toBeGreaterThanOrEqual(0)
      expect(frame.y, `${key}.y`).toBeGreaterThanOrEqual(0)
      expect(frame.w, `${key}.w`).toBeGreaterThan(0)
      expect(frame.h, `${key}.h`).toBeGreaterThan(0)
      expect(frame.x + frame.w, `${key} right edge`).toBeLessThanOrEqual(atlasInfo.width)
      expect(frame.y + frame.h, `${key} bottom edge`).toBeLessThanOrEqual(atlasInfo.height)
    }

    for (const [key, [sl, st, sr, sb]] of Object.entries(MOBILE_HUD_NINE_SLICES)) {
      const frame = MOBILE_HUD_ATLAS_FRAMES[key as MobileHudNineSliceKey]
      expect(sl + sr, `${key} horizontal slices`).toBeLessThan(frame.w)
      expect(st + sb, `${key} vertical slices`).toBeLessThan(frame.h)
    }
  })

  it('guards unloaded or broken atlas images via isMobileHudAtlasReady', () => {
    expect(isMobileHudAtlasReady(null)).toBe(false)
    expect(isMobileHudAtlasReady(undefined)).toBe(false)
    expect(
      isMobileHudAtlasReady({ complete: false, naturalWidth: 0 } as HTMLImageElement),
    ).toBe(false)
    expect(
      isMobileHudAtlasReady({ complete: true, naturalWidth: 0 } as HTMLImageElement),
    ).toBe(false)
    expect(isMobileHudAtlasReady(makeMockAtlasImage())).toBe(true)
  })

  it('drawMobileSprite, drawMobileSpriteFit & drawMobileNineSlice preserve smoothing and bounds', () => {
    const atlas = makeMockAtlasImage()
    const { ctx, raw, drawCalls } = createRecordingCanvasCtx()

    drawMobileSprite(ctx, atlas, 'more', 100, 50, 28, 28, 0.8)
    expect(raw.imageSmoothingEnabled).toBe(false)
    expect(raw.imageSmoothingQuality).toBe('low')
    expect(drawCalls).toHaveLength(1)

    drawMobileSpriteFit(ctx, atlas, 'panel', 10.4, 20.6, 120.2, 40.8)
    expect(drawCalls).toHaveLength(2)
    expect(drawCalls[1]).toMatchObject({ dx: 10, dy: 21, dw: 120, dh: 41 })

    drawCalls.length = 0
    drawMobileNineSlice(ctx, atlas, 'panel', { x: 20, y: 10, width: 200, height: 50 })
    expect(drawCalls).toHaveLength(9)
    expect(Math.min(...drawCalls.map((c) => c.dx))).toBe(20)
    expect(Math.max(...drawCalls.map((c) => c.dx + c.dw))).toBe(220)
    expect(Math.min(...drawCalls.map((c) => c.dy))).toBe(10)
    expect(Math.max(...drawCalls.map((c) => c.dy + c.dh))).toBe(60)
  })

  it('drawMobileOrb handles empty, regen preview, poisoned life, and mana cradle', () => {
    const atlas = makeMockAtlasImage()
    const emptyRec = createRecordingCanvasCtx()
    drawMobileOrb(emptyRec.ctx, atlas, 60, 60, 40, 'life', 0)
    expect(emptyRec.drawCalls).toHaveLength(2)

    const lifeRec = createRecordingCanvasCtx()
    drawMobileOrb(lifeRec.ctx, atlas, 60, 60, 40, 'life', 0.5, {
      poisoned: true,
      potActive: true,
      potRatio: 0.85,
    })
    expect(lifeRec.drawCalls).toHaveLength(4)
    expect(lifeRec.fillRectCalls.some((r) => String(r.fillStyle).includes('158'))).toBe(true)

    const manaRec = createRecordingCanvasCtx()
    drawMobileOrb(manaRec.ctx, atlas, 200, 60, 40, 'mana', 0.75, { poisoned: true })
    expect(manaRec.drawCalls).toHaveLength(3)
    expect(manaRec.fillRectCalls).toHaveLength(0)
  })

  it('keeps collapsible utility grip in-bounds and releases old rail hit areas when collapsed across resolutions', () => {
    for (const id of VALID_VIEWPORT_RESOLUTIONS) {
      const { width: w, height: h } = getViewportProfile(id)
      for (const marginRightPx of [0, 48]) {
        const openOpts = { marginRightPx, utilityMenuExpanded: true, utilityBarCollapsed: false }
        const openM = computeCompactD2rHudMetrics(w, h, openOpts)
        expect(openM.utilityGrip.x).toBeGreaterThanOrEqual(0)
        expect(openM.utilityGrip.x + openM.utilityGrip.width).toBeLessThanOrEqual(w - marginRightPx)
        expect(
          hitTestCompactD2rHud(
            openM.utilityGrip.x + openM.utilityGrip.width / 2,
            openM.utilityGrip.y + openM.utilityGrip.height / 2,
            w,
            h,
            false,
            0,
            openOpts,
          ),
        ).toEqual({ kind: 'utilityBarToggle' })

        const closedOpts = { marginRightPx, utilityMenuExpanded: false, utilityBarCollapsed: true }
        const closedM = computeCompactD2rHudMetrics(w, h, closedOpts)
        expect(closedM.utilityGrip.x).toBeGreaterThan(openM.utilityGrip.x)
        expect(closedM.utilityGrip.x + closedM.utilityGrip.width).toBeLessThanOrEqual(w - marginRightPx)
        // Old top-bar char button position falls through to world when collapsed
        const charBtn = openM.topUtilityBar.buttons[0]!
        expect(
          hitTestCompactD2rHud(
            charBtn.x + charBtn.width / 2,
            charBtn.y + charBtn.height / 2,
            w,
            h,
            false,
            0,
            closedOpts,
          ),
        ).toBeNull()
      }
    }
  })

  it('supports tap, horizontal swipe, and cancelled touch rejection on utilityGrip via CommandMapper', () => {
    const rec = createRecordingCanvasCtx()
    const canvas = {
      width: 1068,
      height: 600,
      clientWidth: 1068,
      clientHeight: 600,
      style: {},
      getContext: () => rec.ctx,
    } as unknown as HTMLCanvasElement
    const hud = new HudManager(canvas)
    try {
      hud.resize(1068, 600)
      hud.touchControls.enabled = true
      hud.touchControls.hudLayoutMode = 'compact-d2r'
      const world = {
        self: { x: 5000, y: 5000, leftSkill: 0, rightSkill: 0, maxStamina: 0, stamina: 0 },
        areaId: 1,
        listUnits: () => [],
        getUnitsByType: () => [],
        getUnit: () => undefined,
        getRevealedAreaIds: () => [],
        containers: { cursor: null },
        npcInteraction: {},
        pendingMeleeAttack: null,
        cancelPendingMeleeAttack: () => {},
        noteOutgoingCommand: () => {},
      }
      const mapper = new CommandMapper({
        world: world as never,
        hudManager: hud,
        sendCommand: () => {},
      })

      // 1. Tap grip to collapse
      let now = 1000
      const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
      try {
        let m = computeCompactD2rHudMetrics(1068, 600, buildCompactHudLayoutOptions(hud))
        hud.touchControls.utilityMenuExpanded = true
        const gx = m.utilityGrip.x + 22
        const gy = m.utilityGrip.y + 22
        mapper.handleTouchStart(1, gx, gy, now)
        now = 1050
        mapper.handleTouchEnd(1, gx, gy, now)
        expect(hud.touchControls.utilityBarCollapsed).toBe(true)
        expect(hud.touchControls.utilityMenuExpanded).toBe(false)

        // Advance past the 160ms cubic slide settle animation
        now = 1300
        expect(hud.touchControls.utilityMoving).toBe(false)

        // 2. Cancelled swipe does not expand
        m = computeCompactD2rHudMetrics(1068, 600, buildCompactHudLayoutOptions(hud))
        const cgx = m.utilityGrip.x + 22
        const cgy = m.utilityGrip.y + 22
        mapper.handleTouchStart(2, cgx, cgy, now)
        now = 1320
        mapper.handleTouchMove(2, cgx - 40, cgy, now)
        now = 1340
        mapper.handleTouchEnd(2, cgx - 40, cgy, now, true)
        expect(hud.touchControls.utilityBarCollapsed).toBe(true)

        // 3. Swipe left commits expand
        now = 1600
        mapper.handleTouchStart(3, cgx, cgy, now)
        now = 1620
        mapper.handleTouchMove(3, cgx - 40, cgy, now)
        now = 1640
        mapper.handleTouchEnd(3, cgx - 40, cgy, now, false)
        expect(hud.touchControls.utilityBarCollapsed).toBe(false)
      } finally {
        nowSpy.mockRestore()
      }
    } finally {
      hud.dispose()
    }
  })

  it('renders full compact mobile HUD & joystick with loaded atlas and bypasses idle throttle on instant collapse', () => {
    const atlas = makeMockAtlasImage()
    const font = new D2FontRenderer()
    const tc = new TouchControlsHud()
    tc.enabled = true
    tc.hudLayoutMode = 'compact-d2r'

    for (const [w, h] of [
      [640, 480],
      [800, 600],
      [1068, 600],
      [1280, 720],
    ] as const) {
      for (const collapsed of [false, true]) {
        tc.utilityBarCollapsed = collapsed
        tc.utilityMenuExpanded = !collapsed
        const { ctx, raw, drawCalls, textCalls } = createRecordingCanvasCtx()
        const images = new Map<string, HTMLImageElement>([['mobileHudAtlas', atlas]])

        tc.drawCompactD2rHudAndWheel(ctx, font, {
          logicalWidth: w,
          logicalHeight: h,
          hp: 420,
          maxHp: 800,
          mana: 180,
          maxMana: 400,
          stamina: 90,
          maxStamina: 120,
          xpRatio: 0.62,
          isRunning: true,
          beltExpanded: !collapsed,
          showGroundLabels: true,
          unspentStatPoints: 5,
          unspentSkillPoints: 2,
          weaponSwapSet: 0,
          leftPanel: 'none',
          rightPanel: 'none',
          poisoned: true,
          images,
          lang: 'CHI',
          nowMs: 500,
        })

        expect(drawCalls.length).toBeGreaterThan(20)
        expect(raw.imageSmoothingEnabled).toBe(false)
        for (const call of drawCalls) {
          expect(call.sx).toBeGreaterThanOrEqual(0)
          expect(call.sy).toBeGreaterThanOrEqual(0)
          expect(call.sx + call.sw).toBeLessThanOrEqual(1536)
          expect(call.sy + call.sh).toBeLessThanOrEqual(1168)
        }

        const m = computeCompactD2rHudMetrics(w, h, {
          utilityBarCollapsed: collapsed,
          utilityMenuExpanded: tc.utilityMenuExpanded,
        })
        const refillText = textCalls.find((t) => t.text === '补药')
        expect(refillText).toBeDefined()
        expect(refillText!.x).toBeGreaterThanOrEqual(m.refillBtn.x)
        expect(refillText!.x).toBeLessThanOrEqual(m.refillBtn.x + m.refillBtn.width)
      }
    }

    const joyRec = createRecordingCanvasCtx()
    tc.joystickMode = 'fixed'
    tc.lockFeedbackUntilMs = 1500
    tc.drawJoystick(joyRec.ctx, font, 'CHI', 1068, 600, 1000, atlas)
    expect(joyRec.drawCalls.length).toBeGreaterThanOrEqual(4)
    expect(joyRec.raw.imageSmoothingEnabled).toBe(false)
    const usedFrames = new Set<MobileHudSpriteKey>()
    for (const call of joyRec.drawCalls) {
      for (const [k, f] of Object.entries(MOBILE_HUD_ATLAS_FRAMES)) {
        if (call.sx === f.x && call.sy === f.y && call.sw === f.w && call.sh === f.h) {
          usedFrames.add(k as MobileHudSpriteKey)
        }
      }
    }
    expect(usedFrames.has('compass')).toBe(true)
    expect(usedFrames.has('knob')).toBe(true)
    expect(usedFrames.has('lock')).toBe(true)

    // Idle throttle bypass check
    const rec = createRecordingCanvasCtx()
    const canvas = {
      width: 1068,
      height: 600,
      clientWidth: 1068,
      clientHeight: 600,
      style: {},
      getContext: () => rec.ctx,
    } as unknown as HTMLCanvasElement
    const hud = new HudManager(canvas)
    try {
      hud.resize(1068, 600)
      hud.touchControls.enabled = true
      hud.touchControls.hudLayoutMode = 'compact-d2r'
      hud.enableIdleThrottle = true

      renderHudFrame(hud, 1000)
      const c1 = rec.raw.clearRect.mock.calls.length
      expect(c1).toBeGreaterThan(0)

      hud.touchControls.utilityBarCollapsed = true
      renderHudFrame(hud, 1005)
      const c2 = rec.raw.clearRect.mock.calls.length
      expect(c2).toBeGreaterThan(c1)

      hud.touchControls.utilityBarCollapsed = false
      renderHudFrame(hud, 1010)
      expect(rec.raw.clearRect.mock.calls.length).toBeGreaterThan(c2)
    } finally {
      hud.dispose()
    }
  })
})
