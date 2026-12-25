/**
 * Regression tests for localized loading-door (`loadingDoorLocal` / `loading-door-local-strip.png`)
 * preloading in `FrontendRenderer.load()`, `HudManager.load()`, `resolveLoadingDoorSourceRect113c()`,
 * and `D2rUiAssetsService.resolveFrontendImage()`.
 *
 * Root cause: localized MPQ packs emit `animStrips.loadingDoorLocal` (`loading-door-local-strip.png`)
 * in `/ui/frontend/manifest.json`, while `FrontendRenderer.load()` previously only loaded
 * `STATIC_UI_IMAGES` (`loading-door-strip.png`), causing `renderDoorLoading()` to throw on non-English
 * locales before `OnlineSession.enterGame()` could run.
 */

import { describe, expect, it, vi, afterEach } from 'vitest'
import { createInitialFlowState } from '../../src/client/frontend/flow-state.ts'
import {
  FrontendRenderer,
  type FrontendManifest,
  type PackedAnimFrame,
  type PackedAnimStripMeta,
} from '../../src/client/frontend/frontend-renderer.ts'
import { setLang, getLang } from '../../src/client/i18n/lang.ts'
import { SharedAssetPool } from '../../src/client/multibox/shared-asset-pool.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { resolveLoadingDoorSourceRect113c } from '../../src/client/ui/hud-world-overlays.ts'
import { registerD2rHdSheet } from '../../src/client/ui/d2r-hd-sheet.ts'
import { D2rUiAssetsService } from '../../src/client/ui/d2r-ui-service.ts'

function makeDoorStrip(file: string): PackedAnimStripMeta {
  const frames: PackedAnimFrame[] = []
  for (let i = 0; i < 10; i++) {
    const col = i % 9
    const row = Math.floor(i / 9)
    frames.push({
      x: col * 257,
      y: row * 257,
      w: 256,
      h: 256,
      anchorX: 0,
      anchorY: 0,
    })
  }
  return {
    file,
    width: 2313,
    height: 513,
    frameCount: 10,
    rate: 3,
    frames,
  }
}

function makeDummyStrip(file: string): PackedAnimStripMeta {
  return {
    file,
    width: 64,
    height: 64,
    frameCount: 1,
    rate: 1,
    frames: [{ x: 0, y: 0, w: 64, h: 64, anchorX: 0, anchorY: 0 }],
  }
}

function makeMinimalManifest(includeLocalDoor: boolean): FrontendManifest {
  const campfireClass = (id: string): Record<string, PackedAnimStripMeta> => ({
    nu1: makeDummyStrip(`campfire/${id}-nu1.png`),
    nu2: makeDummyStrip(`campfire/${id}-nu2.png`),
    fw: makeDummyStrip(`campfire/${id}-fw.png`),
    nu3: makeDummyStrip(`campfire/${id}-nu3.png`),
    bw: makeDummyStrip(`campfire/${id}-bw.png`),
    ...(id === 'ba' || id === 'pa' ? { fw_ov: makeDummyStrip(`campfire/${id}-fw-ov.png`) } : {}),
    ...(id === 'ne' || id === 'so'
      ? {
          nu3_ov: makeDummyStrip(`campfire/${id}-nu3-ov.png`),
          fw_ov: makeDummyStrip(`campfire/${id}-fw-ov.png`),
          bw_ov: makeDummyStrip(`campfire/${id}-bw-ov.png`),
        }
      : {}),
  })
  const animStrips: Record<string, PackedAnimStripMeta> = {
    logoMainBlack: makeDummyStrip('logo-main-black.png'),
    logoMainFire: makeDummyStrip('logo-main-fire.png'),
    logoBnetBlack: makeDummyStrip('logo-bnet-black.png'),
    logoBnetFire: makeDummyStrip('logo-bnet-fire.png'),
    campfireFlame: makeDummyStrip('campfire/fire-strip.png'),
    loadingDoor: makeDoorStrip('loading-door-strip.png'),
    ...(includeLocalDoor ? { loadingDoorLocal: makeDoorStrip('loading-door-local-strip.png') } : {}),
  }
  return {
    version: '1.13c',
    decodedDc6Count: includeLocalDoor ? 99 : 98,
    animStrips,
    campfireClasses: {
      am: campfireClass('am'),
      as: campfireClass('as'),
      ne: campfireClass('ne'),
      ba: campfireClass('ba'),
      pa: campfireClass('pa'),
      so: campfireClass('so'),
      dz: campfireClass('dz'),
    },
    charAvatars: {
      am: makeDummyStrip('avatars/am.png'),
      ai: makeDummyStrip('avatars/ai.png'),
      ne: makeDummyStrip('avatars/ne.png'),
      ba: makeDummyStrip('avatars/ba.png'),
      pa: makeDummyStrip('avatars/pa.png'),
      so: makeDummyStrip('avatars/so.png'),
      dz: makeDummyStrip('avatars/dz.png'),
    },
    fontColors: [0],
    strings: {} as FrontendManifest['strings'],
  }
}

interface DrawRecord {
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

function makeFakeCanvas(draws: DrawRecord[]) {
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: '#000000',
    clearRect: () => {},
    save: () => {},
    restore: () => {},
    fillRect: () => {},
    drawImage: (
      img: unknown,
      sx: number,
      sy: number,
      sw = 0,
      sh = 0,
      dx = sx,
      dy = sy,
      dw = sw,
      dh = sh,
    ) => {
      draws.push({ img, sx, sy, sw, sh, dx, dy, dw, dh })
    },
  }
  const canvas = {
    width: 800,
    height: 600,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement
  return { canvas, ctx: ctx as unknown as CanvasRenderingContext2D }
}

const origLang = getLang()

afterEach(() => {
  setLang(origLang)
  vi.restoreAllMocks()
  SharedAssetPool.resetGlobalForTesting()
})

describe('Localized loadingDoorLocal preload and rendering', () => {
  it('preloads manifest animStrips.loadingDoorLocal in FrontendRenderer.load() and renders door_loading in zh/en without throwing', async () => {
    const manifest = makeMinimalManifest(true)
    const loadedUrls: string[] = []
    const pool = SharedAssetPool.getGlobal()
    vi.spyOn(pool, 'fetchJson').mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) return manifest as never
      if (url.endsWith('/fonts/metrics.json')) return {} as never
      throw new Error(`Unexpected fetchJson: ${url}`)
    })
    vi.spyOn(pool, 'loadImage').mockImplementation(async (url: string) => {
      loadedUrls.push(url)
      return {
        src: url,
        naturalWidth: 2313,
        naturalHeight: 513,
        width: 2313,
        height: 513,
      } as unknown as HTMLImageElement
    })

    const draws: DrawRecord[] = []
    const { canvas } = makeFakeCanvas(draws)
    const state = createInitialFlowState()
    const renderer = new FrontendRenderer(canvas, state)

    await renderer.load('/ui/frontend')

    // Preloaded loading-door-local-strip.png once and did not duplicate STATIC_UI_IMAGES
    const localDoorFetches = loadedUrls.filter((u) => u === '/ui/frontend/loading-door-local-strip.png')
    const globalDoorFetches = loadedUrls.filter((u) => u === '/ui/frontend/loading-door-strip.png')
    expect(localDoorFetches).toHaveLength(1)
    expect(globalDoorFetches).toHaveLength(1)
    expect(renderer.images.has('loading-door-local-strip.png')).toBe(true)

    // Chinese locale draws loadingDoorLocal (including frame 9 on row 1 at (0, 257))
    setLang('zh')
    state.stage = 'door_loading'
    state.doorFrame = 9
    draws.length = 0
    expect(() => renderer.render(100)).not.toThrow()
    const zhDoorDraws = draws.filter((d) =>
      String((d.img as { src?: string })?.src ?? '').includes('loading-door'),
    )
    expect(zhDoorDraws).toHaveLength(1)
    expect((zhDoorDraws[0]!.img as { src: string }).src).toBe('/ui/frontend/loading-door-local-strip.png')
    expect(zhDoorDraws[0]).toMatchObject({ sx: 0, sy: 257, sw: 256, sh: 256, dx: 272, dy: 172, dw: 256, dh: 256 })

    // English locale draws global loadingDoor
    setLang('en')
    state.doorFrame = 3
    state.globalTick += 1
    draws.length = 0
    expect(() => renderer.render(400)).not.toThrow()
    const enDoorDraws = draws.filter((d) =>
      String((d.img as { src?: string })?.src ?? '').includes('loading-door'),
    )
    expect(enDoorDraws).toHaveLength(1)
    expect((enDoorDraws[0]!.img as { src: string }).src).toBe('/ui/frontend/loading-door-strip.png')
    expect(enDoorDraws[0]).toMatchObject({ sx: 3 * 257, sy: 0, sw: 256, sh: 256, dx: 272, dy: 172, dw: 256, dh: 256 })
  })

  it('does not fetch loading-door-local-strip.png when absent from manifest and falls back to loadingDoor in zh', async () => {
    const manifest = makeMinimalManifest(false)
    const loadedUrls: string[] = []
    const pool = SharedAssetPool.getGlobal()
    vi.spyOn(pool, 'fetchJson').mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) return manifest as never
      if (url.endsWith('/fonts/metrics.json')) return {} as never
      throw new Error(`Unexpected fetchJson: ${url}`)
    })
    vi.spyOn(pool, 'loadImage').mockImplementation(async (url: string) => {
      loadedUrls.push(url)
      return {
        src: url,
        naturalWidth: 2313,
        naturalHeight: 513,
        width: 2313,
        height: 513,
      } as unknown as HTMLImageElement
    })

    const draws: DrawRecord[] = []
    const { canvas } = makeFakeCanvas(draws)
    const state = createInitialFlowState()
    const renderer = new FrontendRenderer(canvas, state)

    await renderer.load('/ui/frontend')

    expect(loadedUrls).not.toContain('/ui/frontend/loading-door-local-strip.png')
    expect(renderer.images.has('loading-door-local-strip.png')).toBe(false)

    setLang('zh')
    state.stage = 'door_loading'
    state.doorFrame = 4
    draws.length = 0
    expect(() => renderer.render(100)).not.toThrow()
    const fallbackDoorDraws = draws.filter((d) =>
      String((d.img as { src?: string })?.src ?? '').includes('loading-door'),
    )
    expect(fallbackDoorDraws).toHaveLength(1)
    expect((fallbackDoorDraws[0]!.img as { src: string }).src).toBe('/ui/frontend/loading-door-strip.png')
    expect(fallbackDoorDraws[0]).toMatchObject({ sx: 4 * 257, sy: 0, sw: 256, sh: 256 })
  })

  it('resolves exact 2-row 2313x513 grid rects and single-row HD rects in resolveLoadingDoorSourceRect113c()', () => {
    const strip = makeDoorStrip('loading-door-local-strip.png')

    // Manifest-backed 2-row 2313x513 grid
    expect(resolveLoadingDoorSourceRect113c(0, 2313, 513, strip.frames, false)).toEqual({
      sx: 0,
      sy: 0,
      sw: 256,
      sh: 256,
    })
    expect(resolveLoadingDoorSourceRect113c(8, 2313, 513, strip.frames, false)).toEqual({
      sx: 8 * 257,
      sy: 0,
      sw: 256,
      sh: 256,
    })
    expect(resolveLoadingDoorSourceRect113c(9, 2313, 513, strip.frames, false)).toEqual({
      sx: 0,
      sy: 257,
      sw: 256,
      sh: 256,
    })

    // Unmanifested 2-row 2313x513 grid fallback
    expect(resolveLoadingDoorSourceRect113c(9, 2313, 513, undefined, false)).toEqual({
      sx: 0,
      sy: 257,
      sw: 256,
      sh: 256,
    })

    // D2R HD single-row 2560x256 sheet
    expect(resolveLoadingDoorSourceRect113c(9, 2560, 256, strip.frames, true)).toEqual({
      sx: 9 * 256,
      sy: 0,
      sw: 256,
      sh: 256,
    })
  })

  it('preloads loadingDoorLocal and frame rects in HudManager.load() and renders frame 9 at (0, 257)', async () => {
    const feManifest = makeMinimalManifest(true)
    const loadedUrls: string[] = []
    const pool = SharedAssetPool.getGlobal()
    vi.spyOn(pool, 'fetchJson').mockImplementation(async (url: string) => {
      if (url.endsWith('/frontend/manifest.json')) {
        return feManifest as never
      }
      throw new Error(`Unexpected fetchJson: ${url}`)
    })
    vi.spyOn(pool, 'loadImage').mockImplementation(async (url: string) => {
      loadedUrls.push(url)
      return {
        src: url,
        naturalWidth: 2313,
        naturalHeight: 513,
        width: 2313,
        height: 513,
      } as unknown as HTMLImageElement
    })

    const hud = new HudManager()
    hud.enableIdleThrottle = false
    hud.lang = 'CHI'
    vi.spyOn((hud as any).font, 'load').mockResolvedValue(undefined)
    vi.spyOn((hud as any).hotkeys, 'preloadSkillIcons').mockImplementation(() => {})
    vi.spyOn((hud as any).skillTree, 'preloadAssets').mockImplementation(() => {})
    vi.spyOn(hud as any, 'bindEvents').mockImplementation(() => {})

    await hud.load('/ui')

    expect(loadedUrls).toContain('/ui/frontend/loading-door-local-strip.png')
    expect((hud as any).images.has('loadingDoorLocal')).toBe(true)

    const draws: DrawRecord[] = []
    const { canvas, ctx } = makeFakeCanvas(draws)
    ;(hud as any).hudCanvas = canvas
    hud.ctx = ctx

    hud.beginActLoadingScreen113c(2)
    hud.advanceActLoadingProgress113c(1) // frame 9
    hud.render(1000)

    expect(draws).toHaveLength(1)
    expect((draws[0]!.img as { src: string }).src).toBe('/ui/frontend/loading-door-local-strip.png')
    expect(draws[0]).toMatchObject({ sx: 0, sy: 257, sw: 256, sh: 256 })

    // Verify D2R HD registered single-row sheet still slices at frameIdx * 256
    const hdImg = { naturalWidth: 5120, naturalHeight: 512, width: 5120, height: 512 } as unknown as HTMLImageElement
    registerD2rHdSheet(hdImg, { scaleX: 2, scaleY: 2, logicalW: 2560, logicalH: 256, physW: 5120, physH: 512 })
    ;(hud as any).images.set('loadingDoorLocal', hdImg)
    draws.length = 0
    hud.render(2000)
    expect(draws).toHaveLength(1)
    expect(draws[0]).toMatchObject({ sx: 9 * 256, sy: 0, sw: 256, sh: 256 })
  })

  it('maps loading-door-local-strip.png to loading-door-strip.png in D2rUiAssetsService.resolveFrontendImage()', () => {
    const svc = new D2rUiAssetsService()
    const fakeHdDoor = { width: 4626, height: 1026 } as unknown as HTMLImageElement
    ;(svc as any).config = { ...(svc as any).config, enabled: true, frontendEnabled: true }
    ;(svc as any).catalogState = 'ready'
    ;(svc as any).catalog = { frontendManifest: 'frontend/manifest.json' }
    ;(svc as any).frontendManifestState = 'ready'
    ;(svc as any).frontendManifest = {
      images: {
        'loading-door-strip.png': {
          file: 'frontend/loading-door-strip.webp',
          logicalW: 2313,
          logicalH: 513,
          physW: 4626,
          physH: 1026,
          scale: 2,
        },
      },
    }
    ;(svc as any).loadedFrontend.set('loading-door-strip.png', { source: fakeHdDoor })

    expect(svc.resolveFrontendImage('loading-door-local-strip.png')).toBe(fakeHdDoor)
  })
})
