import { describe, expect, it, vi } from 'vitest'
import { d2Rand, LightGrid, LightList, type D2Seed } from '../../../src/common/drlg/light-grid.ts'
import { applyLightingInputs, getLightingPassState, type LightingInputs } from '../../../src/client/scene/lighting-presets.ts'
import { OPAQUE_WALL_SAMPLE, WallFadeTracker113c } from '../../../src/client/scene/wall-fade-113c.ts'
import { ensureCanvas2DContext } from '../../../src/client/ui/hud-world-overlays.ts'
import { crispHudDpr, shouldRenderHudFrame } from '../../../src/client/ui/hud-viewport-layout.ts'
import { VIEWPORT_800x600 } from '../../../src/client/view/viewport-profile.ts'
import { SpriteOutlines } from '../../../src/client/guide/sprite-outline.ts'
import type { AtlasHandle, SpriteRenderer } from '../../../src/client/render/renderer.ts'
import { WeatherController } from '../../../src/client/weather/weather-controller.ts'
import { WeatherScenePass, type WeatherDrawTarget } from '../../../src/client/weather/weather-render-pass.ts'
import { D2Rng } from '../../../src/common/rng/d2-rng.ts'
import { PeriodOfDay } from '../../../src/common/world/environment.ts'
import { loadWeatherManifest } from '../weather-golden-scenes.ts'

function d2RandBigIntRef(seed: D2Seed, n: number): number {
  if (n <= 0) return 0
  const next = BigInt(seed.lo >>> 0) * 0x6ac690c5n + BigInt(seed.hi >>> 0)
  seed.lo = Number(next & 0xffffffffn)
  seed.hi = Number((next >> 32n) & 0xffffffffn)
  return (n & (n - 1)) === 0 ? seed.lo & (n - 1) : seed.lo % n
}

describe('LightList O(1) doubly-linked free()', () => {
  it('unlinks head, middle, tail, single-element, and ignores double-free', () => {
    const list = new LightList()
    const a = list.create({ unitType: 3, unitId: 1 }, 1, 5, 255, 255, 255, 255, 0, 0)!
    const b = list.create({ unitType: 3, unitId: 2 }, 1, 5, 255, 255, 255, 255, 0, 0)!
    const c = list.create({ unitType: 3, unitId: 3 }, 1, 5, 255, 255, 255, 255, 0, 0)!
    // Order newest first: c -> b -> a
    expect([...list]).toEqual([c, b, a])

    // Free middle
    list.free(b)
    expect(b.linked).toBe(false)
    expect(list.size).toBe(2)
    expect([...list]).toEqual([c, a])
    expect(c.prev).toBeNull()
    expect(a.prev).toBe(c)

    // Double free is a no-op
    list.free(b)
    expect(list.size).toBe(2)

    // Free tail
    list.free(a)
    expect(list.size).toBe(1)
    expect([...list]).toEqual([c])
    expect(c.next).toBeNull()

    // Free last (single-element head)
    list.free(c)
    expect(list.size).toBe(0)
    expect(list.head).toBeNull()
  })

  it('unlinks head cleanly when multiple elements remain and rejects foreign records', () => {
    const listA = new LightList()
    const listB = new LightList()
    const first = listA.create(null, 1, 4, 255, 255, 255, 255, 8, 8)!
    const second = listA.create(null, 1, 4, 255, 255, 255, 255, 8, 8)!
    const foreign = listB.create(null, 1, 4, 255, 255, 255, 255, 8, 8)!

    expect(() => listA.free(foreign)).toThrow('light record is not in this list')
    expect(listA.size).toBe(2)
    expect(foreign.linked).toBe(true)

    listA.free(second)
    expect(listA.head).toBe(first)
    expect(first.prev).toBeNull()
    expect(listA.size).toBe(1)
  })
})

describe('d2Rand 16-bit split Math.imul parity', () => {
  it('matches BigInt reference bit-for-bit across edge cases and 10,000 sequential steps', () => {
    const edges: Array<[number, number, number]> = [
      [0, 0, 16],
      [0xffffffff, 0xffffffff, 16],
      [0xffffffff, 0, 7],
      [0, 0xffffffff, 13],
      [0x80000000, 0x7fffffff, 100],
      [0xffff0000, 0x0000ffff, 256],
      [0x0000ffff, 0xffff0000, 3],
      [0xdeadbeef, 0xcafebabe, 0],
      [0x12345678, 0x9abcdef0, 1],
    ]
    for (const [lo, hi, n] of edges) {
      const s1: D2Seed = { lo, hi }
      const s2: D2Seed = { lo, hi }
      expect(d2Rand(s1, n)).toBe(d2RandBigIntRef(s2, n))
      expect(s1).toEqual(s2)
    }

    const sFast: D2Seed = { lo: 0x13579bdf, hi: 0x2468ace0 }
    const sRef: D2Seed = { lo: 0x13579bdf, hi: 0x2468ace0 }
    const moduli = [2, 3, 4, 5, 7, 8, 13, 16, 31, 64, 100, 255, 256, 1000]
    for (let i = 0; i < 10_000; i += 1) {
      const n = moduli[i % moduli.length]!
      expect(d2Rand(sFast, n)).toBe(d2RandBigIntRef(sRef, n))
      if (sFast.lo !== sRef.lo || sFast.hi !== sRef.hi) {
        throw new Error(`Mismatch at step ${i}: fast=${JSON.stringify(sFast)} ref=${JSON.stringify(sRef)}`)
      }
    }
  })
})

describe('Lighting obstacle cache & missile light cap', () => {
  function makeInputs(tick: number, missileCount: number, flicker = 0): LightingInputs {
    const masks = new Uint16Array(64 * 64)
    masks[10 * 64 + 10] = 0x22
    return {
      preset: 'auto',
      levelId: 1,
      tick,
      playerUnitId: 1,
      playerSubTile: { x: 20, y: 20 },
      ambient: {
        playerRoom: { intensity: 40, red: 255, green: 255, blue: 255, source: 'levels' },
        nearRooms: [],
      },
      collisionGrid: {
        originX: 0,
        originY: 0,
        cellsX: 13,
        cellsY: 13,
        blocked: new Uint8Array(64 * 64),
        gridWidth: 64,
        collisionMasks: masks,
      },
      lightEmitters: Array.from({ length: missileCount }, (_, i) => ({
        unitType: 3,
        unitId: 1000 + i,
        slot: 'missile',
        lightType: 1 as const,
        x8: (20 + i) * 8,
        y8: 20 * 8,
        radius: 6,
        red: 255,
        green: 180,
        blue: 80,
        flicker,
        fadeOnRemove: false,
      })),
    }
  }

  it('reuses cached blocked grid on steady origin across rebuilds', () => {
    const grid = new LightGrid()
    const renderer = { setLighting: vi.fn() }
    const base = makeInputs(1, 1, 2)
    const buildSpy = vi.spyOn(grid, 'buildObstaclesFromMasks')
    const restoreSpy = vi.spyOn(grid, 'restoreBlockedFrom')

    applyLightingInputs(base, { lightGrid: grid, renderer, lightQuality: 2, nowMs: 100 })
    expect(buildSpy).toHaveBeenCalledTimes(1)
    expect(restoreSpy).toHaveBeenCalledTimes(0)

    applyLightingInputs({ ...base, tick: 2 }, { lightGrid: grid, renderer, lightQuality: 2, nowMs: 140 })
    expect(buildSpy).toHaveBeenCalledTimes(1)
    expect(restoreSpy).toHaveBeenCalledTimes(1)
    expect(grid.flagAt(10, 10)).toBe(1)
  })

  it('caps active missile lights per quality preset and keeps the nearest ones', () => {
    for (const [quality, cap] of [
      [2, 96],
      [1, 32],
      [0, 16],
    ] as const) {
      const grid = new LightGrid()
      const renderer = { setLighting: vi.fn() }
      applyLightingInputs(makeInputs(1, 150, 0), { lightGrid: grid, renderer, lightQuality: quality, nowMs: 100 })
      const st = getLightingPassState(grid)
      const missileIds = [...st.lights].filter((l) => l.unitType === 3).map((l) => l.unitId)
      expect(missileIds.length).toBe(cap)
      expect(Math.max(...missileIds)).toBe(1000 + cap - 1)
    }
  })
})

describe('WallFadeTracker113c frozen samples and ramping gate', () => {
  it('returns frozen constant sample when idle and tracks activeRampCount', () => {
    const tracker = new WallFadeTracker113c()
    expect(tracker.hasActiveRamps).toBe(false)
    expect(tracker.sample('1,2,0,0,1', 100)).toBe(OPAQUE_WALL_SAMPLE)
    expect(Object.isFrozen(OPAQUE_WALL_SAMPLE)).toBe(true)

    tracker.update('1,2,0,0,1', true, 100)
    expect(tracker.hasActiveRamps).toBe(true)
    const mid = tracker.sample('1,2,0,0,1', 250)
    expect(mid.faded).toBe(true)
    expect(mid.alpha).toBeLessThan(255)

    const done = tracker.sample('1,2,0,0,1', 1000)
    expect(done.alpha).toBe(128)
    expect(Object.isFrozen(done)).toBe(true)
    expect(tracker.hasActiveRamps).toBe(false)
  })
})

describe('HUD helpers', () => {
  it('ignores mouse movement in shouldRenderHudFrame when ignoreMouse is true', () => {
    const prev = { mouseX: 100, mouseY: 100, drawMs: 1000 }
    expect(shouldRenderHudFrame(prev, 200, 300, 1010, 40, true)).toBe(false)
    expect(shouldRenderHudFrame(prev, 200, 300, 1040, 40, true)).toBe(true)
    expect(shouldRenderHudFrame(prev, 200, 300, 1010, 40, false)).toBe(true)
  })

  it('caps crispHudDpr by maxDpr and memoizes ensureCanvas2DContext', () => {
    expect(crispHudDpr(800, 600, VIEWPORT_800x600, 2)).toBeLessThanOrEqual(2)
    expect(crispHudDpr(800, 600, VIEWPORT_800x600, 1)).toBeLessThanOrEqual(1)
    const raw = {} as CanvasRenderingContext2D
    ensureCanvas2DContext(raw)
    const firstSave = raw.save
    ensureCanvas2DContext(raw)
    expect(raw.save).toBe(firstSave)
  })
})

describe('SpriteOutlines zero-readPixels GPU bake', () => {
  it('never calls gl.readPixels or gl.getParameter when drawing an outline', () => {
    const readPixels = vi.fn(() => {
      throw new Error('readPixels must not be called')
    })
    const getParameter = vi.fn(() => {
      throw new Error('getParameter must not be called')
    })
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
      readPixels,
      getParameter,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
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
    const draw = vi.fn()
    const addAtlas = vi.fn(
      ({ width, height }: { width: number; height: number }): AtlasHandle => ({
        texture: {} as WebGLTexture,
        width,
        height,
      }),
    )
    const renderer = {
      gl,
      draw,
      addAtlas,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const outlines = new SpriteOutlines()
    outlines.mark(new Map([[7, [1, 0.8, 0.2]]]))
    const srcAtlas: AtlasHandle = { texture: {} as WebGLTexture, width: 64, height: 64, indexed: true }
    // Drain the 12 deferred LINK_STATUS poll frames when KHR_parallel_shader_compile is unavailable.
    for (let f = 0; f < 12; f += 1) {
      outlines.draw(renderer, 7, { x: 0, y: 0, width: 16, height: 16 }, srcAtlas, 100, 100, f * 16)
    }
    outlines.draw(renderer, 7, { x: 0, y: 0, width: 16, height: 16 }, srcAtlas, 100, 100, 12 * 16)
    outlines.draw(renderer, 7, { x: 0, y: 0, width: 16, height: 16 }, srcAtlas, 100, 100, 13 * 16)

    expect(readPixels).not.toHaveBeenCalled()
    expect(getParameter).not.toHaveBeenCalled()
    expect(addAtlas).toHaveBeenCalledTimes(1)
    expect((addAtlas.mock.calls[0] as readonly unknown[] | undefined)?.[3]).toEqual({ dedicated: true })
    expect(draw).toHaveBeenCalledTimes(2)

    // Two sub-rects sharing one backing WebGLTexture (and a reallocated slot with distinct allocId)
    // must emit distinct u_frameOrigin coordinates and never collide in the outline cache.
    const uFrameOriginLoc = { name: 'u_frameOrigin' }
    ;(gl.getUniformLocation as ReturnType<typeof vi.fn>).mockImplementation((_p: unknown, name: string) =>
      name === 'u_frameOrigin' ? uFrameOriginLoc : { name },
    )
    const frameOrigins: Array<[number, number]> = []
    ;(gl.uniform2i as ReturnType<typeof vi.fn>).mockImplementation((loc: unknown, x: number, y: number) => {
      if (loc === uFrameOriginLoc) frameOrigins.push([x, y])
    })
    const sharedOutlines = new SpriteOutlines()
    sharedOutlines.mark(new Map([[1, [1, 1, 1]], [2, [1, 1, 1]], [3, [1, 1, 1]]]))
    const sharedTex = {} as WebGLTexture
    const subA: AtlasHandle = { texture: sharedTex, width: 64, height: 64, offsetX: 0, offsetY: 0, allocId: 1, indexed: true }
    const subB: AtlasHandle = { texture: sharedTex, width: 64, height: 64, offsetX: 256, offsetY: 128, allocId: 2, indexed: true }
    const subAReused: AtlasHandle = { texture: sharedTex, width: 64, height: 64, offsetX: 0, offsetY: 0, allocId: 3, indexed: true }
    const f = { x: 4, y: 6, width: 16, height: 16 }
    for (let fIdx = 0; fIdx < 12; fIdx += 1) {
      sharedOutlines.draw(renderer, 1, f, subA, 0, 0, fIdx * 16)
    }
    sharedOutlines.draw(renderer, 1, f, subA, 0, 0, 12 * 16)
    sharedOutlines.draw(renderer, 1, f, subA, 0, 0, 13 * 16) // cache hit for subA
    sharedOutlines.draw(renderer, 2, f, subB, 0, 0, 14 * 16) // distinct offset on same backing texture
    sharedOutlines.draw(renderer, 3, f, subAReused, 0, 0, 15 * 16) // same offset, distinct allocId
    expect(frameOrigins).toEqual([
      [4, 6],
      [260, 134],
      [4, 6],
    ])
  })
})

describe('WeatherScenePass oriented rain streak quads', () => {
  it('draws at most one quad per rain particle when drawSolidQuad is supported', () => {
    const c = new WeatherController({ rng: new D2Rng(7, 0x5eed) })
    c.setAssets(loadWeatherManifest())
    c.onGameInit()
    c.setOverride('rain')
    c.onLoadAct(1)
    const pass = new WeatherScenePass({
      controller: c,
      period: () => PeriodOfDay.Day,
      panel: () => 0,
      worldDrawn: () => true,
      fps: () => 25,
    })
    for (let tick = 1; tick <= 200; tick += 1) {
      pass.beginFrame({ levelId: 1, tick, camX: 1000, camY: 2000, width: 800, height: 600, floorTiles: [] })
    }
    let quads = 0
    let solids = 0
    const target: WeatherDrawTarget = {
      addIndexedAtlas: (_i, width, height) => ({ texture: {} as WebGLTexture, width, height, indexed: true }),
      draw: () => {},
      drawSolid: () => {
        solids += 1
      },
      drawSolidQuad: () => {
        quads += 1
      },
    }
    pass.drawLines(target)
    expect(quads).toBeGreaterThan(0)
    expect(quads + solids).toBeLessThanOrEqual(256)
  })
})
