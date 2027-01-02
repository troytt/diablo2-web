import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AtlasHandle, SpriteRenderer } from '../../src/client/render/renderer.ts'
import { renderSceneSourceFrame } from '../../src/client/scene/frame-passes.ts'
import {
  collectGroundItemBeams,
  renderSceneGroundItemBeams,
  type SceneGroundItemBeam,
} from '../../src/client/scene/ground-item-beam-pass.ts'
import { registerD2rHdSheet } from '../../src/client/ui/d2r-hd-sheet.ts'
import { getGlobalD2rUiAssetsService } from '../../src/client/ui/d2r-ui-service.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import {
  drawCachedCharPanel,
  drawCachedInventoryPanel,
} from '../../src/client/ui/hud-overlays/hud-panel-cache.ts'
import { hudRepaintUnchanged } from '../../src/client/ui/hud-world-overlays.ts'
import type { SceneUnitDrawable } from '../../src/client/view/unit-drawables.ts'
import type { UiInventoryItem } from '../../src/common/items/inventory-model.ts'

interface StubCanvas2D {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D & {
    readonly calls: {
      drawImage: unknown[][]
      setTransform: number[][]
      clearRect: number[][]
      scale: number[][]
    }
  }
  readonly pixelBuffer: Uint8ClampedArray
}

function createStubCanvas(width = 800, height = 600, imageDataSeed?: Uint8ClampedArray): StubCanvas2D {
  const calls = {
    drawImage: [] as unknown[][],
    setTransform: [] as number[][],
    clearRect: [] as number[][],
    scale: [] as number[][],
  }
  const pixelBuffer = imageDataSeed ?? new Uint8ClampedArray(320 * 256 * 4)
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    calls,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn((sx: number, sy: number) => {
      calls.scale.push([sx, sy])
    }),
    setTransform: vi.fn((a: number, b: number, c: number, d: number, e: number, f: number) => {
      calls.setTransform.push([a, b, c, d, e, f])
    }),
    resetTransform: vi.fn(),
    clearRect: vi.fn((x: number, y: number, w: number, h: number) => {
      calls.clearRect.push([x, y, w, h])
    }),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    drawImage: vi.fn((...args: unknown[]) => {
      calls.drawImage.push(args)
    }),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4)
      data.set(pixelBuffer.subarray(0, data.length))
      return { width: w, height: h, data }
    }),
    setLineDash: vi.fn(),
  } as unknown as StubCanvas2D['ctx']

  const canvas = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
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
  } as unknown as HTMLCanvasElement
  return { canvas, ctx, pixelBuffer }
}

let hasSavedDocument = false
let savedDocument: unknown

function installStubDocument(seed?: Uint8ClampedArray): { readonly created: StubCanvas2D[] } {
  const created: StubCanvas2D[] = []
  const g = globalThis as { document?: unknown }
  if (!hasSavedDocument) {
    hasSavedDocument = true
    savedDocument = g.document
  }
  g.document = {
    getElementById: vi.fn(() => null),
    createElement: vi.fn((tag: string) => {
      if (tag !== 'canvas') return null
      const stub = createStubCanvas(0, 0, seed)
      created.push(stub)
      return stub.canvas
    }),
  }
  return { created }
}

function makeItemDrawable(overrides: Partial<SceneUnitDrawable> & { unitId: number }): SceneUnitDrawable {
  return {
    drawableKind: 'unit',
    unitKind: 'item',
    classId: 100,
    mode: 3,
    subX: 0,
    subY: 0,
    worldX: 0,
    worldY: 0,
    sortY: 0,
    direction: 0,
    frame: 0,
    frameCount: 1,
    atlas: null,
    isLocalPlayer: false,
    isHovered: false,
    isCorpse: false,
    ...overrides,
  } as SceneUnitDrawable
}

function makeUiItem(overrides: Partial<UiInventoryItem> & { id: string }): UiInventoryItem {
  return {
    code: 'rin',
    invFile: 'invrin',
    name: 'Ring',
    nameZh: '戒指',
    baseNameZh: '戒指',
    quality: 'rare',
    invWidth: 1,
    invHeight: 1,
    allowedSlots: ['ring1', 'ring2'],
    stats: [],
    ...overrides,
  }
}

function makeMockRenderer(atlasHandle: AtlasHandle | null = { texture: {} as WebGLTexture, width: 320, height: 256 }) {
  const drawCalls: Array<{
    readonly frame: { x: number; y: number; width: number; height: number }
    readonly x: number
    readonly y: number
    readonly blendMode: unknown
    readonly floorFilter: unknown
    readonly tint: number[] | undefined
    readonly width: number | undefined
    readonly height: number | undefined
  }> = []
  const solidCalls: Array<{
    readonly x: number
    readonly y: number
    readonly w: number
    readonly h: number
    readonly color: number[]
    readonly blendMode: unknown
  }> = []
  const addAtlas = vi.fn(() => (atlasHandle ?? undefined) as unknown as AtlasHandle)
  const renderer = {
    isDisposed: false,
    pixelScale: 1,
    begin: vi.fn(),
    end: vi.fn(),
    flush: vi.fn(),
    setLighting: vi.fn(),
    setUnitLight: vi.fn(),
    setSceneNeedsStencil: vi.fn(),
    addAtlas,
    draw: vi.fn((frame: { x: number; y: number; width: number; height: number }, x: number, y: number, opts?: { blendMode?: unknown; floorFilter?: unknown; tint?: readonly number[]; width?: number; height?: number }) => {
      drawCalls.push({
        frame: { ...frame },
        x,
        y,
        blendMode: opts?.blendMode,
        floorFilter: opts?.floorFilter,
        tint: opts?.tint ? [...opts.tint] : undefined,
        width: opts?.width,
        height: opts?.height,
      })
    }),
    drawSolid: vi.fn((x: number, y: number, w: number, h: number, color: readonly number[], opts?: { blendMode?: unknown }) => {
      solidCalls.push({ x, y, w, h, color: [...color], blendMode: opts?.blendMode })
    }),
  } as unknown as SpriteRenderer
  return { renderer, addAtlas, drawCalls, solidCalls }
}

afterEach(() => {
  if (hasSavedDocument) {
    const g = globalThis as { document?: unknown }
    if (savedDocument === undefined) {
      delete g.document
    } else {
      g.document = savedDocument
    }
    hasSavedDocument = false
    savedDocument = undefined
  }
  vi.restoreAllMocks()
})

describe('P3: hudRepaintUnchanged external loot beam gating & ghost-beam fix', () => {
  it('returns true while beams are rendered externally, respects 250ms safety repaint, and invalidates on inline<->external toggle', () => {
    const hudCanvas = createStubCanvas()
    const cursorCanvas = createStubCanvas()
    const hud = new HudManager(hudCanvas.canvas, undefined, cursorCanvas.canvas)
    hud.enableIdleThrottle = true
    hud.setGroundItemEnhancements({ showUniqueSetBeams: true, alwaysShowUniqueSetLabels: false })
    hud.groundItemBeams = [{ id: 1, quality: 'unique', screenX: 400, screenY: 300, isHovered: false }]
    hud.groundItemBeamsRenderedExternally = true

    const internal = hud as unknown as { lastFullHudRepaintMs: number; lastIdleRepaintSignature: string | null }
    expect(hudRepaintUnchanged(hud, 1000)).toBe(false)
    internal.lastFullHudRepaintMs = 1000
    expect(hudRepaintUnchanged(hud, 1040)).toBe(true)
    expect(hudRepaintUnchanged(hud, 1249)).toBe(true)
    expect(hudRepaintUnchanged(hud, 1250)).toBe(false)

    internal.lastFullHudRepaintMs = 1250
    expect(hudRepaintUnchanged(hud, 1290)).toBe(true)

    // Toggle external -> inline: must repaint and clear cached signature.
    hud.groundItemBeamsRenderedExternally = false
    expect(hudRepaintUnchanged(hud, 1300)).toBe(false)
    expect(internal.lastIdleRepaintSignature).toBeNull()

    // Toggle inline -> external: must repaint once to clear inline beams, then skip.
    hud.groundItemBeamsRenderedExternally = true
    expect(hudRepaintUnchanged(hud, 1310)).toBe(false)
    internal.lastFullHudRepaintMs = 1310
    expect(hudRepaintUnchanged(hud, 1350)).toBe(true)

    // Toggle external -> inline even when 0 beams are present invalidates via signature bit.
    hud.groundItemBeams = []
    hud.groundItemBeamsRenderedExternally = false
    expect(hudRepaintUnchanged(hud, 1360)).toBe(false)
    internal.lastFullHudRepaintMs = 1360
    expect(hudRepaintUnchanged(hud, 1370)).toBe(true)
  })

  it('resets lastIdleRepaintSignature during inline beams so removing the last beam cannot leave a stale ghost beam', () => {
    const hudCanvas = createStubCanvas()
    const cursorCanvas = createStubCanvas()
    const hud = new HudManager(hudCanvas.canvas, undefined, cursorCanvas.canvas)
    hud.setGroundItemEnhancements({ showUniqueSetBeams: true, alwaysShowUniqueSetLabels: false })
    hud.groundItemBeamsRenderedExternally = false
    const internal = hud as unknown as { lastFullHudRepaintMs: number; lastIdleRepaintSignature: string | null }

    // Frame 1: no beams -> signature cached.
    expect(hudRepaintUnchanged(hud, 1000)).toBe(false)
    internal.lastFullHudRepaintMs = 1000
    expect(hudRepaintUnchanged(hud, 1020)).toBe(true)

    // Frame 2: inline beam appears -> must clear cached signature.
    hud.groundItemBeams = [{ id: 7, quality: 'set', screenX: 300, screenY: 250, isHovered: false }]
    expect(hudRepaintUnchanged(hud, 1040)).toBe(false)
    expect(internal.lastIdleRepaintSignature).toBeNull()
    internal.lastFullHudRepaintMs = 1040

    // Frame 3: beam picked up -> signature matches Frame 1, but cached signature was cleared so repaint runs.
    hud.groundItemBeams = []
    expect(hudRepaintUnchanged(hud, 1060)).toBe(false)
    internal.lastFullHudRepaintMs = 1060
    expect(hudRepaintUnchanged(hud, 1080)).toBe(true)
  })

  it('skips inline renderGroundItemBeams during HudManager.render when groundItemBeamsRenderedExternally is true', () => {
    const hudCanvas = createStubCanvas()
    const hud = new HudManager(hudCanvas.canvas)
    hud.setGroundItemEnhancements({ showUniqueSetBeams: true, alwaysShowUniqueSetLabels: false })
    hud.groundItemBeams = [{ id: 9, quality: 'unique', screenX: 400, screenY: 300, isHovered: false }]
    hud.groundItemBeamsRenderedExternally = true
    const beamSpy = vi.spyOn(hud, 'renderGroundItemBeams')

    hud.render(1000)
    expect(beamSpy).not.toHaveBeenCalled()

    hud.groundItemBeamsRenderedExternally = false
    hud.render(1050)
    expect(beamSpy).toHaveBeenCalledTimes(1)
  })
})

describe('P3: WebGL2 SpriteRenderer ground-item loot beam pass', () => {
  it('returns false without baking when beams are empty, renderer is missing/disposed, or document is absent', () => {
    const { renderer, addAtlas } = makeMockRenderer()
    const beam: SceneGroundItemBeam = {
      id: 1,
      quality: 'unique',
      worldX: 120,
      worldY: 80,
      screenX: 400,
      screenY: 300,
      isHovered: false,
    }

    // document is undefined in Node.
    expect(renderSceneGroundItemBeams(renderer, [beam], 1000)).toBe(false)
    expect(addAtlas).not.toHaveBeenCalled()

    installStubDocument()
    expect(renderSceneGroundItemBeams(null, [beam], 1000)).toBe(false)
    expect(renderSceneGroundItemBeams(renderer, [], 1000)).toBe(false)
    expect(addAtlas).not.toHaveBeenCalled()

    const disposed = { ...renderer, isDisposed: true } as unknown as SpriteRenderer
    expect(renderSceneGroundItemBeams(disposed, [beam], 1000)).toBe(false)

    const partial = { draw: vi.fn() } as unknown as SpriteRenderer
    expect(renderSceneGroundItemBeams(partial, [beam], 1000)).toBe(false)

    const noHandle = makeMockRenderer(null)
    expect(renderSceneGroundItemBeams(noHandle.renderer, [beam], 1000)).toBe(false)
  })

  it('lazily bakes one premultiplied 320x256 atlas per renderer and emits additive world-space quads', () => {
    const seed = new Uint8ClampedArray(320 * 256 * 4)
    // Pixel 0: semi-transparent -> must premultiply rgb by a / 255.
    seed[0] = 200; seed[1] = 100; seed[2] = 50; seed[3] = 128
    // Pixel 1: fully transparent with stray rgb -> rgb must be zeroed.
    seed[4] = 255; seed[5] = 120; seed[6] = 80; seed[7] = 0
    // Pixel 2: fully opaque -> rgb preserved.
    seed[8] = 255; seed[9] = 184; seed[10] = 64; seed[11] = 255
    const { created } = installStubDocument(seed)
    const { renderer, addAtlas, drawCalls, solidCalls } = makeMockRenderer()

    const beams: SceneGroundItemBeam[] = [
      { id: 1, quality: 'unique', worldX: 100.4, worldY: 200.6, screenX: 400, screenY: 300, isHovered: false },
      { id: 2, quality: 'set', worldX: -50.2, worldY: 140.1, screenX: 250, screenY: 240, isHovered: true },
    ]
    expect(renderSceneGroundItemBeams(renderer, beams, 1000)).toBe(true)
    expect(renderSceneGroundItemBeams(renderer, beams, 1016)).toBe(true)

    // Baked and uploaded exactly once for this renderer.
    expect(created).toHaveLength(1)
    expect(addAtlas).toHaveBeenCalledTimes(1)
    const uploaded = (addAtlas.mock.calls[0] as unknown as [{ pixels: Uint8ClampedArray; width: number; height: number }])[0]
    expect(uploaded.width).toBe(320)
    expect(uploaded.height).toBe(256)
    expect(Array.from(uploaded.pixels.subarray(0, 12))).toEqual([
      Math.round((200 * 128) / 255),
      Math.round((100 * 128) / 255),
      Math.round((50 * 128) / 255),
      128,
      0,
      0,
      0,
      0,
      255,
      184,
      64,
      255,
    ])

    // First frame alone: 2 beams * (1 pillar + 1 ring) = 4 draw calls, 2 * 4 motes = 8 drawSolid calls.
    expect(drawCalls).toHaveLength(8)
    expect(solidCalls).toHaveLength(16)
    // Unique normal at slot x=0 anchored at round(100.4)=100 -> left x = 68.
    expect(drawCalls[0]?.frame).toEqual({ x: 0, y: 0, width: 64, height: 176 })
    expect(drawCalls[0]?.x).toBe(68)
    expect(drawCalls[0]?.blendMode).toBe('additive')
    expect(drawCalls[0]?.floorFilter).toBe(true)
    // Ripple ring at x=256, 2:1 aspect ratio.
    expect(drawCalls[1]?.frame).toEqual({ x: 256, y: 0, width: 64, height: 64 })
    expect(drawCalls[1]?.width).toBeCloseTo((drawCalls[1]?.height ?? 0) * 2, 5)
    // Set hovered at slot x=192 (height 196).
    expect(drawCalls[2]?.frame).toEqual({ x: 192, y: 0, width: 64, height: 196 })
    expect(drawCalls[2]?.x).toBe(-50 - 32)
    // Motes use 2x3 additive solid rects.
    expect(solidCalls[0]?.w).toBe(2)
    expect(solidCalls[0]?.h).toBe(3)
    expect(solidCalls[0]?.blendMode).toBe('additive')
  })

  it('wires frame-passes cleanly: external WebGL2 pass, 0-beam skip, null renderer fallback, and !worldReady reset', () => {
    installStubDocument()
    const hudCanvas = createStubCanvas()
    const hudManager = new HudManager(hudCanvas.canvas)
    hudManager.setGroundItemEnhancements({ showUniqueSetBeams: true, alwaysShowUniqueSetLabels: true })
    const { renderer, addAtlas, drawCalls } = makeMockRenderer()

    const shako = makeItemDrawable({
      unitId: 101,
      code: 'uap',
      name: 'Harlequin Crest',
      itemQuality: 7,
      itemColor: '#c4a060',
      worldX: 40,
      worldY: 20,
      isHovered: true,
    })

    // 0 beams -> does not bake atlas, external flag stays false.
    renderSceneSourceFrame({
      renderer,
      hudManager,
      viewportProfile: hudManager.viewportProfile,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1000,
      unitDrawables: [],
    } as never)
    expect(addAtlas).not.toHaveBeenCalled()
    expect(hudManager.groundItemBeamsRenderedExternally).toBe(false)
    expect(hudManager.groundItemBeams).toEqual([])

    // 1 beam -> rendered externally, inline beam helper skipped, descriptor populated & reference reused on static frame.
    const inlineSpy = vi.spyOn(hudManager, 'renderGroundItemBeams')
    renderSceneSourceFrame({
      renderer,
      hudManager,
      viewportProfile: hudManager.viewportProfile,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1040,
      unitDrawables: [shako],
    } as never)
    expect(addAtlas).toHaveBeenCalledTimes(1)
    expect(drawCalls.length).toBeGreaterThanOrEqual(2)
    expect(hudManager.groundItemBeamsRenderedExternally).toBe(true)
    expect(inlineSpy).not.toHaveBeenCalled()
    const firstBeamsRef = hudManager.groundItemBeams
    expect(firstBeamsRef).toEqual([
      { id: 101, quality: 'unique', screenX: 440, screenY: 320, isHovered: true },
    ])

    renderSceneSourceFrame({
      renderer,
      hudManager,
      viewportProfile: hudManager.viewportProfile,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1080,
      unitDrawables: [shako],
    } as never)
    expect(hudManager.groundItemBeams).toBe(firstBeamsRef)

    // Both side panels open suppresses isHovered on collected beams.
    const scratch: SceneGroundItemBeam[] = []
    const collected = collectGroundItemBeams([shako], 0, 0, 800, 600, true, 101, scratch)
    expect(collected[0]?.isHovered).toBe(false)

    // !worldReady clears beams and resets external flag.
    renderSceneSourceFrame({
      renderer,
      hudManager,
      source: {
        beginFrame: vi.fn(),
        endFrame: vi.fn(),
        getLevelView: () => null,
        buildFrameSnapshot: () => ({
          worldReady: false,
          viewportProfile: hudManager.viewportProfile,
          entities: { unitDrawables: [], missileDrawables: [], overlayDrawables: [], sortedDrawables: [], pointLights: [], lightEmitters: [] },
        }),
      },
      nowMs: 1120,
    } as never)
    expect(hudManager.groundItemBeams).toEqual([])
    expect(hudManager.groundItemBeamsRenderedExternally).toBe(false)

    // Null renderer falls back to inline Canvas2D.
    renderSceneSourceFrame({
      renderer: null,
      hudManager,
      viewportProfile: hudManager.viewportProfile,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1160,
      unitDrawables: [shako],
    } as never)
    expect(hudManager.groundItemBeamsRenderedExternally).toBe(false)
    expect(inlineSpy).toHaveBeenCalledTimes(1)
  })
})

describe('P3: offscreen 400x553 panel cache for char & inv', () => {
  it('bypasses cleanly when document is undefined', () => {
    const target = createStubCanvas()
    const hud = new HudManager(target.canvas)
    hud.leftPanel = 'char'
    hud.rightPanel = 'inv'
    const charSpy = vi.spyOn(hud.charSheet, 'draw')
    const invSpy = vi.spyOn(hud.inventory, 'draw')

    drawCachedCharPanel(
      hud,
      target.ctx,
      { hp: 50, maxHp: 100, mana: 30, maxMana: 60, stamina: 40, maxStamina: 80, leftSkillDmg: '1-2', rightSkillDmg: '1-2' },
      { borderLeftImg: null, charSheetImg: null, buySellBtnImg: null },
      false,
      1,
      false,
      0,
    )
    drawCachedInventoryPanel(
      hud,
      target.ctx,
      { borderRightImg: null, invSheetImg: null, invTab0Img: null, invTab1Img: null, buySellBtnImg: null, itemsAtlasImg: null, itemRects: {} },
      false,
      1,
      false,
      0,
    )
    expect(charSpy).toHaveBeenCalledWith(target.ctx, expect.anything(), expect.anything(), hud.font, true)
    expect(invSpy).toHaveBeenCalledWith(target.ctx, expect.anything(), hud.font)
  })

  it('caches char panel, scales backing store, invalidates on state/asset/revision changes, and bypasses dynamic modes', () => {
    const { created } = installStubDocument()
    const target = createStubCanvas()
    const hud = new HudManager(target.canvas)
    hud.leftPanel = 'char'
    hud.charSheet.attrs.name = 'Hero'
    hud.charSheet.attrs.str = 25
    hud.charSheet.attrs.fireRes = 10
    const charSpy = vi.spyOn(hud.charSheet, 'draw').mockImplementation((pctx, _live, assets) => {
      if (assets.charSheetImg) pctx.drawImage(assets.charSheetImg, 80, 60)
    })

    const live = { hp: 50.2, maxHp: 100, mana: 30, maxMana: 60, stamina: 40, maxStamina: 80, leftSkillDmg: '3-5', rightSkillDmg: '3-5' }
    const imgA = { width: 320, height: 432, naturalWidth: 320, naturalHeight: 432, complete: true } as HTMLImageElement
    const imgB = { width: 640, height: 864, naturalWidth: 640, naturalHeight: 864, complete: true } as HTMLImageElement
    registerD2rHdSheet(imgB, { scaleX: 2, scaleY: 2, logicalW: 320, logicalH: 432, physW: 640, physH: 864 })
    const assets = { borderLeftImg: null, charSheetImg: imgA, buySellBtnImg: null }

    // 1. Initial miss -> paints into 400x553 offscreen canvas and blits.
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1, false, 0)
    expect(charSpy).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(1)
    expect(created[0]!.canvas.width).toBe(400)
    expect(created[0]!.canvas.height).toBe(553)
    expect(target.ctx.calls.drawImage.at(-1)).toEqual([created[0]!.canvas, 0, 0, 400, 553])

    // 2. Identical state + fractional hp within same integer floor + hoveredStat (drawn outside cache) -> cache hit.
    live.hp = 50.9
    hud.charSheet.hoveredStat = 'str'
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1, false, 0)
    expect(charSpy).toHaveBeenCalledTimes(1)
    expect(target.ctx.calls.drawImage).toHaveLength(2)

    // 3. Stat / resist / integer hp / revision / image ref / font.loaded changes invalidate.
    hud.charSheet.attrs.str = 26
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1, false, 0)
    expect(charSpy).toHaveBeenCalledTimes(2)

    live.hp = 51.0
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1, false, 0)
    expect(charSpy).toHaveBeenCalledTimes(3)

    hud.charSheet.attrs.fireRes = 15
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1, false, 0)
    expect(charSpy).toHaveBeenCalledTimes(4)

    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1, false, 1)
    expect(charSpy).toHaveBeenCalledTimes(5)

    // 4. HD sheet swap + useHdUi=true wraps pctx.drawImage and scales source rect 2x.
    assets.charSheetImg = imgB
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1.5, true, 2)
    expect(charSpy).toHaveBeenCalledTimes(6)
    expect(created[0]!.canvas.width).toBe(600)
    expect(created[0]!.canvas.height).toBe(830)
    expect(created[0]!.ctx.calls.setTransform.at(-1)).toEqual([1.5, 0, 0, 1.5, 0, 0])
    expect(created[0]!.ctx.calls.drawImage.at(-1)).toEqual([imgB, 0, 0, 640, 864, 80, 60, 320, 432])
    expect(target.ctx.calls.drawImage.at(-1)).toEqual([created[0]!.canvas, 0, 0, 600 / 1.5, 830 / 1.5])

    // 5. Bypass conditions draw straight onto target.ctx.
    drawCachedCharPanel(hud, target.ctx, live, assets, true, 1.5, true, 2)
    expect(charSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)

    hud.charSheet.advancedStatsOpen = true
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1.5, true, 2)
    expect(charSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)
    hud.charSheet.advancedStatsOpen = false

    hud.charSheet.hoveredElement = 'defense'
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1.5, true, 2)
    expect(charSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)
    hud.charSheet.hoveredElement = null

    hud.charSheet.touchBatchAllocEnabled = true
    hud.charSheet.attrs.statPoints = 5
    drawCachedCharPanel(hud, target.ctx, live, assets, false, 1.5, true, 2)
    expect(charSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)
  })

  it('caches inv panel with x=400 origin, invalidates on item/gold/hover-ref/revision changes, and retries after throw', () => {
    const { created } = installStubDocument()
    const target = createStubCanvas()
    const hud = new HudManager(target.canvas)
    hud.rightPanel = 'inv'
    const ring = makeUiItem({ id: 'r1', identified: false })
    hud.inventory.gridItems = [{ item: ring, col: 2, row: 1 }]
    hud.inventory.gold = 1234
    const invSpy = vi.spyOn(hud.inventory, 'draw').mockImplementation(() => {})
    const assets = {
      borderRightImg: null,
      invSheetImg: null,
      invTab0Img: null,
      invTab1Img: null,
      buySellBtnImg: null,
      itemsAtlasImg: null,
      itemRects: {},
    }

    // 1. Initial miss -> translates pctx by -400 * scale and blits at (400, 0).
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(1)
    expect(created[0]!.canvas.width).toBe(800)
    expect(created[0]!.canvas.height).toBe(1106)
    expect(created[0]!.ctx.calls.setTransform.at(-1)).toEqual([2, 0, 0, 2, -800, 0])
    expect(target.ctx.calls.drawImage.at(-1)).toEqual([created[0]!.canvas, 400, 0, 400, 553])

    // 2. Identical state -> cache hit.
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(1)

    // 3. Hovering ring invalidates once; moving mouse within same ring stays a hit.
    hud.inventory.hoveredItem = { item: ring, x: 480, y: 350 }
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(2)
    hud.inventory.hoveredItem = { item: ring, x: 485, y: 355 }
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(2)

    // 4. In-place identified mutation, gold change, weaponSwapSet, pressedGoldButton, global D2R icon rev invalidate.
    ;(ring as { identified?: boolean }).identified = true
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(3)

    hud.inventory.gold = 1235
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(4)

    hud.inventory.weaponSwapSet = 1
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(5)

    hud.inventory.pressedGoldButton = true
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(6)
    hud.inventory.pressedGoldButton = false

    const svc = getGlobalD2rUiAssetsService()
    let iconRev = svc.getIconRevision()
    vi.spyOn(svc, 'getIconRevision').mockImplementation(() => iconRev)
    iconRev += 1
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    const afterRevCount = invSpy.mock.calls.length
    expect(afterRevCount).toBeGreaterThanOrEqual(7)

    // 5. Bypass when dragging cursorItem, hovering a button tooltip, or item has animated overlay.
    hud.inventory.cursorItem = ring
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)
    hud.inventory.cursorItem = null

    hud.inventory.hoveredButton = 'close'
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)
    hud.inventory.hoveredButton = null

    ;(ring as { overlays?: readonly { token: string }[] }).overlays = [{ token: 'itemgleam' }]
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy.mock.calls.at(-1)?.[0]).toBe(target.ctx)
    delete (ring as { overlays?: readonly { token: string }[] }).overlays

    // 6. Throwing during redraw leaves cache key empty so the next call retries.
    hud.inventory.gold = 9999
    invSpy.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    expect(() => drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)).toThrow('boom')
    const countAfterThrow = invSpy.mock.calls.length
    drawCachedInventoryPanel(hud, target.ctx, assets, false, 2, false, 0)
    expect(invSpy).toHaveBeenCalledTimes(countAfterThrow + 1)
  })
})
