import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  D2CMP_10088_GetTiles,
  type D2TileLibraryEntryStrc,
  type D2TileLibraryStrc,
} from '../../src/common/drlg/drlg-d2cmp.ts'
import { setD2SeedTraceSink } from '../../src/common/rng/d2-rng.ts'
import {
  resolveCharacterAppearance,
  SORCERESS_PLAYER_MODES,
  type SorceressLayerCompositor,
} from '../../src/common/units/char-appearance.ts'
import { createInitialFlowState } from '../../src/client/frontend/flow-state.ts'
import {
  FrontendRenderer,
  type FrontendManifest,
  type PackedAnimStripMeta,
} from '../../src/client/frontend/frontend-renderer.ts'
import { SpriteOutlines } from '../../src/client/guide/sprite-outline.ts'
import { SharedAssetPool } from '../../src/client/multibox/shared-asset-pool.ts'
import type { AtlasHandle, PagedAtlasFrame, SpriteRenderer } from '../../src/client/render/renderer.ts'
import {
  PAPERDOLL_PRIORITY_MODES,
  PlayerPaperdollGpuCache,
} from '../../src/client/scene/paperdoll-gpu-cache.ts'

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

function makeFrontendManifest(): FrontendManifest {
  const campfire = (id: string): Record<string, PackedAnimStripMeta> => ({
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
  return {
    version: '1.13c',
    decodedDc6Count: 98,
    animStrips: {
      logoMainBlack: makeDummyStrip('logo-main-black.png'),
      logoMainFire: makeDummyStrip('logo-main-fire.png'),
      logoBnetBlack: makeDummyStrip('logo-bnet-black.png'),
      logoBnetFire: makeDummyStrip('logo-bnet-fire.png'),
      campfireFlame: makeDummyStrip('campfire/fire-strip.png'),
      loadingDoor: makeDummyStrip('loading-door-strip.png'),
    },
    campfireClasses: {
      am: campfire('am'),
      as: campfire('as'),
      ne: campfire('ne'),
      ba: campfire('ba'),
      pa: campfire('pa'),
      so: campfire('so'),
      dz: campfire('dz'),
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

function makeFake2dCanvas(drawn: unknown[]): HTMLCanvasElement {
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: '#000000',
    clearRect: () => {},
    save: () => {},
    restore: () => {},
    fillRect: () => {},
    drawImage: (img: unknown) => {
      drawn.push(img)
    },
  }
  return {
    width: 800,
    height: 600,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement
}

function makeTileEntry(
  nType: number,
  nStyle: number,
  nSequence: number,
  nRarityFrame: number,
  nIndex: number,
): D2TileLibraryEntryStrc {
  return {
    nLightDirection: 0,
    nRoofHeight: 0,
    nFlags: 0,
    nTotalHeight: 0,
    nWidth: 160,
    nHeightToBottom: 80,
    nType,
    nStyle,
    nSequence,
    nRarity_Frame: nRarityFrame,
    nSubtileFlags: new Uint8Array(25),
    szLibrary: 'test.dt1',
    nIndex,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  setD2SeedTraceSink(null)
  SharedAssetPool.resetGlobalForTesting()
})

describe('Cold boot & SP entry performance contracts (C4, S5, S8, S9)', () => {
  it('C4: FrontendRenderer.load({ deferSecondary: true }) loads only Stage 1 assets and guards secondary stages until Stage 2 completes', async () => {
    const manifest = makeFrontendManifest()
    const pool = SharedAssetPool.getGlobal()
    const requestedUrls: string[] = []
    let releaseSecondary: (() => void) | null = null
    const secondaryGate = new Promise<void>((resolve) => {
      releaseSecondary = resolve
    })
    let gateSecondary = false

    vi.spyOn(pool, 'fetchJson').mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) return manifest as never
      if (url.endsWith('/fonts/metrics.json')) return {} as never
      throw new Error(`unexpected json: ${url}`)
    })
    vi.spyOn(pool, 'loadImage').mockImplementation(async (url: string) => {
      requestedUrls.push(url)
      if (gateSecondary) {
        await secondaryGate
      }
      return { src: url, width: 64, height: 64, naturalWidth: 64, naturalHeight: 64 } as unknown as HTMLImageElement
    })

    const drawn: unknown[] = []
    const state = createInitialFlowState()
    const renderer = new FrontendRenderer(makeFake2dCanvas(drawn), state)

    await renderer.load('/ui/frontend', { deferSecondary: true })
    expect(renderer.ready).toBe(true)
    expect(renderer.secondaryReady).toBe(false)
    expect(requestedUrls).toContain('/ui/frontend/bg-main-menu.png')
    expect(requestedUrls).toContain('/ui/frontend/btn-wide.png')
    expect(requestedUrls).toContain('/ui/frontend/btn-3wide.png')
    expect(requestedUrls).toContain('/ui/frontend/btn-short.png')
    expect(requestedUrls).toContain('/ui/frontend/btn-wide02.png')
    expect(requestedUrls).toContain('/ui/cursor.png')
    expect(requestedUrls.some((u) => u.includes('/campfire/'))).toBe(false)
    expect(requestedUrls.some((u) => u.includes('/avatars/'))).toBe(false)
    expect(requestedUrls.some((u) => u.includes('/endgame/'))).toBe(false)
    expect(requestedUrls.some((u) => u.includes('loading-door'))).toBe(false)
    expect(requestedUrls.length).toBeLessThan(25)

    // Switching to a secondary stage while Stage 2 is pending renders safely (no throw) and triggers deduplicated Stage 2.
    gateSecondary = true
    state.stage = 'door_loading'
    drawn.length = 0
    expect(() => renderer.render(100)).not.toThrow()
    // Only the Stage 1 cursor is drawn while Stage 2 is still pending (never a missing door strip).
    expect(drawn.map((img) => (img as { src?: string }).src)).toEqual(['/ui/cursor.png'])

    const p1 = renderer.ensureSecondaryLoaded()
    const p2 = renderer.ensureSecondaryLoaded()
    expect(p1).toBe(p2)
    releaseSecondary!()
    await p1

    expect(renderer.secondaryReady).toBe(true)
    expect(renderer.images.has('loading-door-strip.png')).toBe(true)
    expect(renderer.images.has('campfire/so-nu1.png')).toBe(true)
    // Secondary completion repaints the pending door_loading screen.
    expect(drawn.some((img) => String((img as { src?: string }).src ?? '').includes('loading-door-strip.png'))).toBe(true)
    // No duplicate image URL requests across Stage 1 + Stage 2.
    expect(new Set(requestedUrls).size).toBe(requestedUrls.length)
  })

  it('S5: SpriteOutlines skips getShaderParameter on link success and respects KHR_parallel_shader_compile (guarding empty mock extensions)', () => {
    const COMPLETION_STATUS_KHR = 0x91b1
    let compileDone = false
    const getShaderParameter = vi.fn(() => true)
    const getProgramParameter = vi.fn((_prog: WebGLProgram, pname: number) => {
      if (pname === COMPLETION_STATUS_KHR) return compileDone
      if (pname === 0x8b82) return true
      return false
    })
    const makeRenderer = (ext: unknown) => {
      const draw = vi.fn()
      const gl = {
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        TEXTURE_2D: 0x0de1,
        TEXTURE0: 0x84c0,
        TRIANGLES: 0x0004,
        BLEND: 0x0be2,
        DEPTH_TEST: 0x0b71,
        CULL_FACE: 0x0b44,
        SCISSOR_TEST: 0x0c11,
        STENCIL_TEST: 0x0b90,
        getExtension: vi.fn(() => ext),
        createShader: vi.fn(() => ({})),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter,
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({})),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        deleteProgram: vi.fn(),
        getProgramParameter,
        getUniformLocation: vi.fn(() => ({})),
        createFramebuffer: vi.fn(() => ({})),
        createVertexArray: vi.fn(() => ({})),
        bindFramebuffer: vi.fn(),
        framebufferTexture2D: vi.fn(),
        disable: vi.fn(),
        viewport: vi.fn(),
        useProgram: vi.fn(),
        bindVertexArray: vi.fn(),
        activeTexture: vi.fn(),
        bindTexture: vi.fn(),
        uniform1i: vi.fn(),
        uniform2i: vi.fn(),
        drawArrays: vi.fn(),
      } as unknown as WebGL2RenderingContext
      const renderer = {
        gl,
        draw,
        addAtlas: vi.fn(
          ({ width, height }: { width: number; height: number }): AtlasHandle => ({
            texture: {} as WebGLTexture,
            width,
            height,
          }),
        ),
        runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
      } as unknown as SpriteRenderer
      return { renderer, draw }
    }

    const srcAtlas: AtlasHandle = { texture: {} as WebGLTexture, width: 32, height: 32, indexed: true }
    const outlines = new SpriteOutlines()
    outlines.mark(new Map([[1, [1, 1, 0]]]))

    const { renderer: parallelRenderer, draw: parallelDraw } = makeRenderer({ COMPLETION_STATUS_KHR })
    outlines.prewarm(parallelRenderer)
    expect(getProgramParameter).not.toHaveBeenCalled()
    expect(getShaderParameter).not.toHaveBeenCalled()
    outlines.draw(parallelRenderer, 1, { x: 0, y: 0, width: 8, height: 8 }, srcAtlas, 10, 10, 0)
    expect(parallelDraw).not.toHaveBeenCalled()
    expect(getShaderParameter).not.toHaveBeenCalled()

    compileDone = true
    outlines.draw(parallelRenderer, 1, { x: 0, y: 0, width: 8, height: 8 }, srcAtlas, 10, 10, 16)
    expect(parallelDraw).toHaveBeenCalledTimes(1)
    expect(getShaderParameter).not.toHaveBeenCalled()

    // Mock GL returning `{}` (no KHR_parallel_shader_compile) defers the first LINK_STATUS probe
    // by 12 distinct frames (counting once per frame timestamp) so SP entry does not stall synchronously.
    getProgramParameter.mockClear()
    const { renderer: emptyExtRenderer, draw: emptyExtDraw } = makeRenderer({})
    for (let f = 0; f < 12; f += 1) {
      outlines.draw(emptyExtRenderer, 1, { x: 0, y: 0, width: 8, height: 8 }, srcAtlas, 10, 10, f * 16)
      outlines.draw(emptyExtRenderer, 1, { x: 0, y: 0, width: 8, height: 8 }, srcAtlas, 10, 10, f * 16)
    }
    expect(emptyExtDraw).not.toHaveBeenCalled()
    expect(getProgramParameter).not.toHaveBeenCalled()
    outlines.draw(emptyExtRenderer, 1, { x: 0, y: 0, width: 8, height: 8 }, srcAtlas, 10, 10, 12 * 16)
    expect(emptyExtDraw).toHaveBeenCalledTimes(1)
    expect(getShaderParameter).not.toHaveBeenCalled()
  })

  it('S8: PlayerPaperdollGpuCache composites town modes first, fills fallback clips, attaches PagedAtlasFrame.atlas, and finishes remaining modes', async () => {
    const calls: string[][] = []
    let nextAtlasId = 1
    const mockRenderer = {
      addIndexedAtlas: vi.fn((_r8: Uint8Array, width: number, height: number): AtlasHandle => ({
        texture: { id: nextAtlasId++ } as unknown as WebGLTexture,
        width,
        height,
        indexed: true,
      })),
    } as unknown as SpriteRenderer

    const fakeCompositor = {
      composite: vi.fn(async (spec: unknown, modes: readonly string[]) => {
        calls.push([...modes])
        const groups = modes.map(() => [[0, 0, 16, 16, -8, -16] as const])
        const clips: Record<string, { group: number; directions: number; frames: number; speed: number; loop: boolean; events: never[] }> = {}
        modes.forEach((m, idx) => {
          clips[m] = { group: idx, directions: 1, frames: 1, speed: 256, loop: false, events: [] }
        })
        return {
          key: 'test-so',
          spec,
          r8: new Uint8Array(16 * 16),
          width: 16,
          height: 16,
          directions: 1,
          walk: 0,
          stand: 0,
          members: modes.length,
          clips,
          groups,
        }
      }),
    } as unknown as SorceressLayerCompositor

    const cache = new PlayerPaperdollGpuCache(mockRenderer, '', () => fakeCompositor)
    const spec = resolveCharacterAppearance('so', { weapon1: 'sst' })
    const initial = await cache.ensureAppearance(spec, 1, 'test-so')
    expect(initial).not.toBeNull()
    expect(PAPERDOLL_PRIORITY_MODES).toEqual(['tn', 'tw'])
    expect(calls[0]).toEqual(['tn', 'tw'])
    for (const m of PAPERDOLL_PRIORITY_MODES) {
      expect(cache.hasLoadedMode('test-so', m)).toBe(true)
    }
    // Deferred combat clips have safe fallback placeholders until background slices complete.
    expect(initial!.clips?.a1).toBeDefined()
    expect(cache.hasLoadedMode('test-so', 'a1')).toBe(false)

    // Requesting a combat mode promotes it immediately.
    cache.getCharacterArt(spec, 1, 'test-so', 'sc')
    const completed = await cache.whenAllModesLoaded('test-so')
    expect(completed).not.toBeNull()
    for (const m of SORCERESS_PLAYER_MODES) {
      expect(cache.hasLoadedMode('test-so', m), `expected mode ${m} loaded`).toBe(true)
    }
    const scClip = completed!.clips!.sc!
    const scFrame = completed!.groups[scClip.group]![0] as PagedAtlasFrame
    expect(scFrame.atlas).toBeDefined()
    expect(scFrame.atlas).not.toBe(completed!.handle)
  })

  it('S9: D2CMP_10088_GetTiles indexed lookup preserves order, raritySum trace, out-of-range fields, overflow errors, and invalidates on mutation', () => {
    const tiles: D2TileLibraryEntryStrc[] = [
      makeTileEntry(1, 2, 3, 10, 0),
      makeTileEntry(1, 2, 4, 20, 1),
      makeTileEntry(1, 2, 3, 5, 2),
      makeTileEntry(-1, 300, 1, 7, 3),
    ]
    const libA: D2TileLibraryStrc = { szPath: 'a.dt1', tiles }
    const libB: D2TileLibraryStrc = { szPath: 'b.dt1', tiles: [makeTileEntry(1, 2, 3, 11, 0)] }
    const trace: Array<readonly [number, number, number, number, number]> = []
    setD2SeedTraceSink({
      init: () => {},
      roll: () => {},
      tile: (t, s, seq, n, rarity) => trace.push([t, s, seq, n, rarity]),
    })

    const out: D2TileLibraryEntryStrc[] = []
    expect(D2CMP_10088_GetTiles([libA, libB], 1, 2, 3, out, 8)).toBe(3)
    expect(out.slice(0, 3).map((e) => e.nRarity_Frame)).toEqual([10, 5, 11])
    expect(trace[trace.length - 1]).toEqual([1, 2, 3, 3, 26])

    // Out-of-range / negative coordinates use overflow fallback.
    expect(D2CMP_10088_GetTiles([libA], -1, 300, 1, out, 8)).toBe(1)
    expect(out[0]!.nRarity_Frame).toBe(7)

    // Overflow guard throws identically.
    expect(() => D2CMP_10088_GetTiles([libA, libB], 1, 2, 3, out, 2)).toThrow(/more than 2 matching tiles/)

    // Mutation of tiles array length invalidates cached index.
    tiles.push(makeTileEntry(1, 2, 3, 9, 4))
    expect(D2CMP_10088_GetTiles([libA], 1, 2, 3, out, 8)).toBe(3)
    expect(out.slice(0, 3).map((e) => e.nRarity_Frame)).toEqual([10, 5, 9])
  })

  it('EntityArtCache.waitForInflight skips preload-neighbor tasks by default and waits when includeNeighbors is true', async () => {
    const { EntityArtCache } = await import('../../src/client/scene/entity-art-loader.ts')
    const resolvers = new Map<string, () => void>()
    const fetchFn = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input)
      const match = url.match(/monster-(spec-\d+)\.(json|r8)$/)
      if (!match) return new Response(null, { status: 404 })
      const specKey = match[1]!
      const ext = match[2]!
      await new Promise<void>((resolve) => {
        const prev = resolvers.get(specKey)
        resolvers.set(specKey, () => {
          prev?.()
          resolve()
        })
      })
      if (ext === 'json') {
        return new Response(
          JSON.stringify({
            token: '43',
            width: 4,
            height: 4,
            directions: 1,
            standOffset: 0,
            standFrames: 1,
            groups: [[[0, 0, 4, 4, -2, -4]]],
            clips: { nu: { group: 0, frames: 1, directions: 1, speed: 256 } },
          }),
          { status: 200 },
        )
      }
      return new Response(new Uint8Array(16), { status: 200 })
    }) as typeof fetch

    let nextHandle = 1
    const cache = new EntityArtCache({
      renderer: {
        addIndexedAtlas: () => ({ texture: { id: nextHandle++ } as unknown as WebGLTexture, width: 4, height: 4, indexed: true }),
        deleteAtlas: () => {},
      } as unknown as SpriteRenderer,
      initialCatalog: {
        monsterByClassId: {
          '101': { hcIdx: 101, id: 'cur', token: '43', key: 'spec-101' },
          '201': { hcIdx: 201, id: 'nbr', token: '43', key: 'spec-201' },
        },
      } as never,
      fetchFn,
      maxBackgroundConcurrency: 2,
    })

    cache.preloadEntities({ monsterClassIds: [101], priority: 'current' })
    cache.preloadEntities({ monsterClassIds: [201], priority: 'neighbor' })
    await Promise.resolve()

    // Resolve current only; neighbor stays stuck. Default waitForInflight() must still settle!
    let settled = false
    const waitDefault = cache.waitForInflight().then(() => {
      settled = true
    })
    resolvers.get('spec-101')?.()
    await waitDefault
    expect(settled).toBe(true)
    expect(cache.getQueueStats().activeBackground).toBe(1)

    // With includeNeighbors: true, it waits until spec-201 resolves.
    let allSettled = false
    const waitAll = cache.waitForInflight({ includeNeighbors: true }).then(() => {
      allSettled = true
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(allSettled).toBe(false)
    resolvers.get('spec-201')?.()
    await waitAll
    expect(allSettled).toBe(true)
  })
})
