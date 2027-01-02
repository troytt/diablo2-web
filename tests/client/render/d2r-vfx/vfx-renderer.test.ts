import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_RENDERER_PROPS, parsePvfxPack } from '../../../../src/common/d2r-vfx/pkfx-loader.ts'
import { PKFX_BUDGET_1X, PkfxWorld } from '../../../../src/common/d2r-vfx/pkfx-runtime.ts'
import type { D2rVfxCatalogEntry, D2rVfxRuntimeConfig } from '../../../../src/common/d2r-vfx/vfx-manifest.ts'
import {
  PKFX_PVFX_MAGIC,
  PKFX_PVFX_VERSION,
  type PkfxEffectDef,
  type PkfxRendererDecl,
  type PkfxRenderParticle,
} from '../../../../src/common/d2r-vfx/pkfx-types.ts'
import { BoundedFetchQueue, CancelledLoadError } from '../../../../src/client/render/d2r-fetch-queue.ts'
import {
  D2rVfxBridge,
  MAX_DETACHED_TIMELINE_SEC,
  type D2rVfxBridgeEntity,
} from '../../../../src/client/render/d2r-vfx/d2r-vfx-bridge.ts'
import {
  buildRendererFlags,
  computeBillboardAxes,
  D2rVfxRenderer,
  GPU_LRU_IDLE_FRAMES,
  isUberLikeMaterial,
  MAX_GPU_MESHES,
  MAX_GPU_TEXTURES,
  resolveEffectiveTransparentType,
} from '../../../../src/client/render/d2r-vfx/d2r-vfx-renderer.ts'
import { D2rVfxService } from '../../../../src/client/render/d2r-vfx/d2r-vfx-service.ts'
import {
  VFX_FLAG_BASE_INV,
  VFX_FLAG_BLEND,
  VFX_FLAG_FRESNEL,
  VFX_FLAG_FRESNEL_ALPHA,
  VFX_FLAG_FRESNEL_COLOR,
  VFX_FLAG_LIQUID,
  VFX_FLAG_UBER,
  VfxShaderCache,
} from '../../../../src/client/render/d2r-vfx/vfx-shaders.ts'
import {
  buildPkfxViewProjMatrix,
  CAM_FWD_X,
  CAM_FWD_Y,
  CAM_FWD_Z,
  CAM_SIDE_X,
  CAM_SIDE_Y,
  CAM_SIDE_Z,
  CAM_UP_X,
  CAM_UP_Y,
  CAM_UP_Z,
  d2DirectionToQuat,
  pkfxToWorldPx,
  worldPxToPkfx,
} from '../../../../src/client/render/d2r-vfx/vfx-camera.ts'
import { parseVfxGlb } from '../../../../src/client/render/d2r-vfx/vfx-glb.ts'
import type { SpriteRenderer } from '../../../../src/client/render/renderer.ts'

function createTrackingMockGl(): {
  gl: WebGL2RenderingContext
  live: () => { programs: number; shaders: number; buffers: number; vaos: number; textures: number; fbos: number }
  uniforms: Map<string, number | number[]>
  boundUnitTex: Map<number, object | null>
  shaderSources: string[]
  ribbonStripDraws: () => number
  resetRibbonStripDraws: () => void
} {
  const programs = new Set<object>()
  const shaders = new Set<object>()
  const buffers = new Set<object>()
  const vaos = new Set<object>()
  const textures = new Set<object>()
  const fbos = new Set<object>()
  const uniforms = new Map<string, number | number[]>()
  const boundUnitTex = new Map<number, object | null>()
  const shaderSources: string[] = []
  let ribbonStripCount = 0
  let activeUnit = 0
  const vp = new Int32Array([0, 0, 800, 600])

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    HALF_FLOAT: 0x140b,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    RGBA16F: 0x881a,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    CLAMP_TO_EDGE: 0x812f,
    REPEAT: 0x2901,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    FRAMEBUFFER_BINDING: 0x8ca6,
    VIEWPORT: 0x0ba2,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    BACK: 0x0405,
    CCW: 0x0901,
    ONE: 1,
    ZERO: 0,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    SRC_COLOR: 0x0300,
    TRIANGLES: 4,
    TRIANGLE_STRIP: 5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    getExtension: () => ({}),
    getParameter: (p: number) => (p === 0x0ba2 ? vp : null),
    createProgram: () => { const o = {}; programs.add(o); return o },
    deleteProgram: (o: object | null) => { if (o) programs.delete(o) },
    createShader: () => { const o = {}; shaders.add(o); return o },
    deleteShader: (o: object | null) => { if (o) shaders.delete(o) },
    shaderSource: (_s: unknown, src: string) => { shaderSources.push(src) },
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => {},
    getUniformLocation: (_p: unknown, name: string) => ({ name }),
    uniform1i: (loc: { name?: string } | null, v: number) => {
      if (loc && typeof loc.name === 'string') uniforms.set(loc.name, v)
    },
    uniform1f: (loc: { name?: string } | null, v: number) => {
      if (loc && typeof loc.name === 'string') uniforms.set(loc.name, v)
    },
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: (loc: { name?: string } | null, a: number, b: number, c: number, d: number) => {
      if (loc && typeof loc.name === 'string') uniforms.set(loc.name, [a, b, c, d])
    },
    uniform4i: () => {},
    uniformMatrix4fv: () => {},
    createBuffer: () => { const o = {}; buffers.add(o); return o },
    deleteBuffer: (o: object | null) => { if (o) buffers.delete(o) },
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    createVertexArray: () => { const o = {}; vaos.add(o); return o },
    deleteVertexArray: (o: object | null) => { if (o) vaos.delete(o) },
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttrib4f: () => {},
    createTexture: () => { const o = {}; textures.add(o); return o },
    deleteTexture: (o: object | null) => { if (o) textures.delete(o) },
    activeTexture: (unit: number) => { activeUnit = unit - 0x84c0 },
    bindTexture: (_target: number, o: object | null) => { boundUnitTex.set(activeUnit, o) },
    texParameteri: () => {},
    texImage2D: () => {},
    pixelStorei: () => {},
    generateMipmap: () => {},
    createFramebuffer: () => { const o = {}; fbos.add(o); return o },
    deleteFramebuffer: (o: object | null) => { if (o) fbos.delete(o) },
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    enable: () => {},
    disable: () => {},
    cullFace: () => {},
    frontFace: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    drawArrays: (mode: number, _first: number, count: number) => {
      // Billboard quads draw 4 verts; ribbon strips draw >= 4 verts (count === 2 * ribbonVerts)
      if (mode === 5 && count >= 4) ribbonStripCount += 1
    },
    drawElements: () => {},
  } as unknown as WebGL2RenderingContext

  return {
    gl,
    live: () => ({
      programs: programs.size,
      shaders: shaders.size,
      buffers: buffers.size,
      vaos: vaos.size,
      textures: textures.size,
      fbos: fbos.size,
    }),
    uniforms,
    boundUnitTex,
    shaderSources,
    ribbonStripDraws: () => ribbonStripCount,
    resetRibbonStripDraws: () => { ribbonStripCount = 0 },
  }
}

describe('vfx-camera & d2r-vfx-bridge & D2rVfxRenderer', () => {
  it('round-trips world pixels <-> D2R Y-up feet and keeps 1 sub-tile = 2.0 ft', () => {
    const [px, py, pz] = worldPxToPkfx(320, 144, 0)
    const back = pkfxToWorldPx(px, py, pz)
    expect(back.worldX).toBeCloseTo(320, 4)
    expect(back.worldY).toBeCloseTo(144, 4)
    expect(back.groundY).toBeCloseTo(144, 4)

    // +1 sub-tile in X shifts worldX by +16, worldY by +8 -> pkfxX shifts by +2.0, pkfxZ by 0.0
    const a = worldPxToPkfx(100, 50, 0)
    const b = worldPxToPkfx(116, 58, 0)
    expect(b[0] - a[0]).toBeCloseTo(2.0, 5)
    expect(b[2] - a[2]).toBeCloseTo(0.0, 5)

    // Ortho projection matrix maps camera center to NDC (0, 0)
    const m = new Float32Array(16)
    buildPkfxViewProjMatrix(320, 144, 800, 600, 1, m)
    const ndcX = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!
    const ndcY = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!
    expect(ndcX).toBeCloseTo(0, 5)
    expect(ndcY).toBeCloseTo(0, 5)

    // Velocity quaternion is unit length
    const q = d2DirectionToQuat(0, 1, 0)
    expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 6)

    // Camera basis (CAM_SIDE, CAM_UP, -CAM_FWD) is exact right-handed orthonormal with proj(CAM_FWD).xy == (0, 0)
    expect(Math.hypot(CAM_SIDE_X, CAM_SIDE_Y, CAM_SIDE_Z)).toBeCloseTo(1, 6)
    expect(Math.hypot(CAM_UP_X, CAM_UP_Y, CAM_UP_Z)).toBeCloseTo(1, 6)
    expect(Math.hypot(CAM_FWD_X, CAM_FWD_Y, CAM_FWD_Z)).toBeCloseTo(1, 6)
    expect(CAM_SIDE_X * CAM_UP_X + CAM_SIDE_Y * CAM_UP_Y + CAM_SIDE_Z * CAM_UP_Z).toBeCloseTo(0, 6)
    expect(CAM_SIDE_X * CAM_FWD_X + CAM_SIDE_Y * CAM_FWD_Y + CAM_SIDE_Z * CAM_FWD_Z).toBeCloseTo(0, 6)
    expect(CAM_UP_X * CAM_FWD_X + CAM_UP_Y * CAM_FWD_Y + CAM_UP_Z * CAM_FWD_Z).toBeCloseTo(0, 6)
    expect(CAM_SIDE_Y * CAM_UP_Z - CAM_SIDE_Z * CAM_UP_Y).toBeCloseTo(-CAM_FWD_X, 6)
    expect(CAM_SIDE_Z * CAM_UP_X - CAM_SIDE_X * CAM_UP_Z).toBeCloseTo(-CAM_FWD_Y, 6)
    expect(CAM_SIDE_X * CAM_UP_Y - CAM_SIDE_Y * CAM_UP_X).toBeCloseTo(-CAM_FWD_Z, 6)
    const fwdDx = m[0]! * CAM_FWD_X + m[4]! * CAM_FWD_Y + m[8]! * CAM_FWD_Z
    const fwdDy = m[1]! * CAM_FWD_X + m[5]! * CAM_FWD_Y + m[9]! * CAM_FWD_Z
    expect(fwdDx).toBeCloseTo(0, 6)
    expect(fwdDy).toBeCloseTo(0, 6)
  })

  it('assigns sequential MissileIndex to simultaneous frostnova burst missiles', () => {
    const world = new PkfxWorld()
    const bridge = new D2rVfxBridge()
    const dummyDef = {
      id: 'fn',
      attributes: [
        { name: 'MissileIndex', type: 25, defaultF32: [0, 0, 0, 0] as const, defaultI32: [0, 0, 0, 0] as const, isFloat: false },
        { name: 'MissileFrames', type: 31, defaultF32: [0, 0, 0, 0] as const, defaultI32: [0, 0, 0, 0] as const, isFloat: true },
      ],
      attribIndexByName: new Map([['MissileIndex', 0], ['MissileFrames', 1]]),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    }
    const entry: D2rVfxCatalogEntry = {
      pack: 'sor',
      entities: [{ effectId: 'fn', hardKillOnDestroy: true, transform: { position: [0, 1, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    const entities = [0, 1, 2, 3].map((i) => ({
      entityKey: `m:${String(100 + i)}`,
      kind: 'missile' as const,
      key: 'frostnova',
      unitId: 100 + i,
      subX: 50 + (i % 2) * 0.5,
      subY: 50,
      worldX: 0,
      worldY: 800,
      altitude: 0,
      direction: i * 8,
      vx: 1,
      vy: 0,
      frame: 0,
      totalFrames: 0, // bridge must guard against 0 -> 25
      entry,
    }))
    bridge.syncEntities(world, entities, 1000, () => dummyDef)
    const indices = [0, 1, 2, 3].map((i) => world.getInstance(`m:${String(100 + i)}#0:fn`)!.attrI32[0])
    expect(indices).toEqual([0, 1, 2, 3])
    expect(world.getInstance('m:100#0:fn')!.attrF32[4]).toBe(25)

    // Removing missiles hard-kills them
    bridge.syncEntities(world, [], 1050, () => dummyDef)
    expect(world.instanceCount).toBe(0)
  })

  it('releases every WebGL program, shader, buffer, VAO, texture, and FBO on dispose()', () => {
    const { gl, live } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const pvfxPath = resolve(process.cwd(), 'public/d2r-vfx/packs/sor.pvfx')
    const effects = existsSync(pvfxPath) ? parsePvfxPack(new Uint8Array(readFileSync(pvfxPath))) : new Map()
    const fbDef = [...effects.values()].find((e) => e.id.startsWith('vfx_fireball_trail'))
    const vfx = new D2rVfxRenderer(spriteRenderer)
    vfx.attachAssetProvider({
      getEffectDef: () => fbDef ?? null,
      findTextureMeta: () => null,
      findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0),
      recordAssetFailure: () => {},
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: true, lightsEnabled: true }
    if (fbDef) {
      const entry: D2rVfxCatalogEntry = {
        pack: 'sor',
        entities: [{ effectId: fbDef.id, hardKillOnDestroy: false, transform: { position: [0, 4, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
      }
      for (let f = 0; f < 5; f += 1) {
        vfx.beginFrame()
        vfx.stepAndCollectLights(
          [{
            entityKey: 'm:1', kind: 'missile', key: 'fireball', unitId: 1,
            subX: 10 + f * 0.2, subY: 10, worldX: f * 3, worldY: 160 + f * 1.5,
            altitude: 0, direction: 0, vx: 1, vy: 0, frame: f, totalFrames: 25, entry,
          }],
          1000 + f * 16,
          cfg,
        )
        vfx.drawGroundPass(0, 160, 1000 + f * 16, '2x')
        vfx.drawAirPass(0, 160, 1000 + f * 16, '2x')
        vfx.compositeBloom('2x', true)
      }
    }
    vfx.dispose()
    expect(live()).toEqual({ programs: 0, shaders: 0, buffers: 0, vaos: 0, textures: 0, fbos: 0 })
  })

  it('parses baked VFX GLB mesh preserving COLOR_0 and raw D2R feet scale', () => {
    const meshDir = resolve(process.cwd(), 'public/d2r-vfx/meshes')
    const sample = resolve(meshDir, 'fx_mesh_polar_disk_subdiv_vertalpharim_f51e42.glb')
    if (!existsSync(sample)) return
    const parsed = parseVfxGlb(new Uint8Array(readFileSync(sample)))
    expect(parsed.vertexCount).toBeGreaterThan(10)
    expect(parsed.indexCount).toBeGreaterThan(10)
    expect(parsed.colors).not.toBeNull()
  })

  it('preserves |Axis2| aspect ratio for bm=5 PlaneAlignedQuad and |Axis| streak length for bm=2/4', () => {
    const outR = new Float32Array(3)
    const outU = new Float32Array(3)
    const makeP = (bm: number, size: number, ax: [number, number, number], ax2: [number, number, number]): PkfxRenderParticle =>
      ({
        renderer: { props: { billboardingMode: bm, enableSize2D: false } },
        size,
        scaleX: size,
        scaleY: size,
        axisX: ax[0],
        axisY: ax[1],
        axisZ: ax[2],
        axis2X: ax2[0],
        axis2Y: ax2[1],
        axis2Z: ax2[2],
        rotation: 0,
      }) as unknown as PkfxRenderParticle

    // PlaneAlignedQuad (bm=5): |Axis2| = 3.5 scales quad height by 3.5x while width stays 1.2
    computeBillboardAxes(makeP(5, 1.2, [0, 1, 0], [0, 0, 3.5]), outR, outU)
    expect(Math.hypot(outR[0]!, outR[1]!, outR[2]!)).toBeCloseTo(1.2, 5)
    expect(Math.hypot(outU[0]!, outU[1]!, outU[2]!)).toBeCloseTo(1.2 * 3.5, 5)

    // AxisAligned (bm=2): |Axis| = 14 sets streak half-extent to 7.0
    computeBillboardAxes(makeP(2, 0.05, [0, 14, 0], [0, 0, 1]), outR, outU)
    expect(Math.hypot(outR[0]!, outR[1]!, outR[2]!)).toBeCloseTo(0.05, 5)
    expect(Math.hypot(outU[0]!, outU[1]!, outU[2]!)).toBeCloseTo(7.0, 5)

    // AxisAlignedCapsule (bm=4): |Axis| = 2.0 + size 0.25 => half-extent 1.25
    computeBillboardAxes(makeP(4, 0.25, [0, 2, 0], [0, 0, 1]), outR, outU)
    expect(Math.hypot(outU[0]!, outU[1]!, outU[2]!)).toBeCloseTo(1.25, 5)

    // ViewposAlignedQuad (bm=1): applies rotation (90° swaps right -> up, up -> -right)
    const pRot1: PkfxRenderParticle = {
      ...makeP(1, 2.0, [0, 1, 0], [0, 0, 1]),
      rotation: Math.PI * 0.5,
    } as PkfxRenderParticle
    computeBillboardAxes(pRot1, outR, outU)
    expect(outR[0]).toBeCloseTo(CAM_UP_X * 2.0, 5)
    expect(outR[1]).toBeCloseTo(CAM_UP_Y * 2.0, 5)
    expect(outR[2]).toBeCloseTo(CAM_UP_Z * 2.0, 5)
    expect(outU[0]).toBeCloseTo(-CAM_SIDE_X * 2.0, 5)
    expect(outU[1]).toBeCloseTo(-CAM_SIDE_Y * 2.0, 5)
    expect(outU[2]).toBeCloseTo(-CAM_SIDE_Z * 2.0, 5)
  })

  it('classifies Diablo_Smoke & Diablo_Liquid* via isUberLikeMaterial, sets liquid flags, and uploads u_liquidThreshold', () => {
    expect(isUberLikeMaterial('Diablo_Uber')).toBe(true)
    expect(isUberLikeMaterial('Diablo_Uber_Ribbon')).toBe(true)
    expect(isUberLikeMaterial('Diablo_Uber_Mesh')).toBe(true)
    expect(isUberLikeMaterial('Diablo_Smoke')).toBe(true)
    expect(isUberLikeMaterial('Diablo_Liquid')).toBe(true)
    expect(isUberLikeMaterial('Diablo_Liquid_Ribbon')).toBe(true)
    expect(isUberLikeMaterial('Diablo_Liquid_Mesh')).toBe(true)
    expect(isUberLikeMaterial('Default_Billboard')).toBe(false)
    expect(isUberLikeMaterial('Default_Ribbon')).toBe(false)
    expect(isUberLikeMaterial('Diablo_Standard_Mesh')).toBe(false)
    expect(isUberLikeMaterial('Diablo_Decal')).toBe(false)

    const makeRen = (
      material: string,
      propOverrides: Partial<typeof DEFAULT_RENDERER_PROPS> = {},
      namedFields?: readonly (readonly [string, number])[],
    ): PkfxRendererDecl => ({
      type: 0,
      material,
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(namedFields ?? []),
      props: { ...DEFAULT_RENDERER_PROPS, ...propOverrides },
    })

    const smokeFlags = buildRendererFlags(makeRen('Diablo_Smoke', { baseTex: 'tex_smoke' }), false, false)
    expect((smokeFlags & VFX_FLAG_UBER) !== 0).toBe(true)
    expect((smokeFlags & VFX_FLAG_LIQUID) !== 0).toBe(false)

    const liqFlags = buildRendererFlags(
      makeRen('Diablo_Liquid_Ribbon', {
        baseTex: 'tex_liq',
        baseInvert: true,
        blendTex: 'tex_col',
        hasBlend: true,
      }),
      false,
      false,
    )
    expect((liqFlags & VFX_FLAG_UBER) !== 0).toBe(true)
    expect((liqFlags & VFX_FLAG_LIQUID) !== 0).toBe(true)
    expect((liqFlags & VFX_FLAG_BASE_INV) !== 0).toBe(true)
    expect((liqFlags & VFX_FLAG_BLEND) !== 0).toBe(true)

    // Verify draw path binds liquid baseTex (requests fetch for 'tex_liq' instead of falling back to whiteTex) and uploads u_liquidThreshold
    const { gl, uniforms } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const requestedUrls: string[] = []
    const vfx = new D2rVfxRenderer(spriteRenderer)
    const liqRen = makeRen(
      'Diablo_Liquid',
      {
        baseTex: 'tex_liq',
        baseInvert: true,
        transparentType: 3,
      },
      [['Liquid.AlphaThreshold', 1]],
    )
    liqRen.semanticField[0] = 0
    const liqDef: PkfxEffectDef = {
      id: 'liq_eff',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [
        {
          index: 0,
          name: 'L0',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array([0, 0, 0, 0]), constF32: new Float32Array([0, 2, 0, 0]) },
            { id: 8, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array([0, 0, 0, 0]), constF32: new Float32Array([0.65, 0, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [liqRen],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    }

    vfx.attachAssetProvider({
      getEffectDef: () => liqDef,
      findTextureMeta: (k) =>
        k === 'tex_liq'
          ? { url: `/d2r-vfx/textures/${k}.webp`, meta: { file: `textures/${k}.webp`, width: 64, height: 64, colorSpace: 'linear' } }
          : null,
      findMeshMeta: () => null,
      fetchBytes: async (url) => {
        requestedUrls.push(url)
        return new Promise<Uint8Array>(() => {})
      },
      recordAssetFailure: () => {},
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const entry: D2rVfxCatalogEntry = {
      pack: 'common',
      entities: [{ effectId: 'liq_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    vfx.beginFrame()
    vfx.stepAndCollectLights(
      [{
        entityKey: 'm:liq', kind: 'missile', key: 'blood', unitId: 1,
        subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
        vx: 0, vy: 0, frame: 0, totalFrames: 25, entry,
      }],
      1000,
      cfg,
    )
    vfx.drawAirPass(0, 0, 1000, '2x')
    expect(requestedUrls).toContain('/d2r-vfx/textures/tex_liq.webp')
    expect(uniforms.get('u_liquidThreshold')).toBeCloseTo(0.65, 5)
    expect(((uniforms.get('u_flags') as number) & (VFX_FLAG_UBER | VFX_FLAG_LIQUID | VFX_FLAG_BASE_INV))).toBe(
      VFX_FLAG_UBER | VFX_FLAG_LIQUID | VFX_FLAG_BASE_INV,
    )
    vfx.dispose()
  })

  it('dequeues high-priority fetches ahead of low-priority prewarm and promotes duplicate URLs', async () => {
    const started: string[] = []
    const resolvers = new Map<string, () => void>()
    const mockFetch: typeof fetch = (input) => {
      const url = String(input)
      started.push(url)
      return new Promise<Response>((resolve) => {
        resolvers.set(url, () => resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 })))
      })
    }

    const q = new BoundedFetchQueue(1, mockFetch)
    const pFirst = q.fetchBytes('/first', 'high')
    const pLow1 = q.fetchBytes('/low-1', 'low')
    const pLow2 = q.fetchBytes('/low-2', 'low')
    const pHigh = q.fetchBytes('/high-1', 'high')
    // Promote /low-2 from low queue to high queue (should NOT create a duplicate fetch)
    const pLow2Promoted = q.fetchBytes('/low-2', 'high')
    expect(pLow2Promoted).toBe(pLow2)

    expect(started).toEqual(['/first'])
    resolvers.get('/first')!()
    await pFirst
    expect(started).toEqual(['/first', '/high-1'])
    resolvers.get('/high-1')!()
    await pHigh
    expect(started).toEqual(['/first', '/high-1', '/low-2'])
    resolvers.get('/low-2')!()
    await pLow2
    expect(started).toEqual(['/first', '/high-1', '/low-2', '/low-1'])
    resolvers.get('/low-1')!()
    await pLow1
  })

  it('evicts least-recently-used GPU textures and meshes idle for >= 300 frames once over budget', async () => {
    const { gl, live } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    // Minimal valid GLB containing 1 triangle (3 verts, 3 uint16 indices)
    const makeMinimalGlb = (): Uint8Array => {
      const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
      const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
      const uv = new Float32Array([0, 0, 1, 0, 0, 1])
      const idx = new Uint16Array([0, 1, 2, 0]) // padded to 8B
      const binLen = pos.byteLength + nrm.byteLength + uv.byteLength + idx.byteLength
      const bin = new Uint8Array(binLen)
      let off = 0
      bin.set(new Uint8Array(pos.buffer), off); off += pos.byteLength
      bin.set(new Uint8Array(nrm.buffer), off); off += nrm.byteLength
      bin.set(new Uint8Array(uv.buffer), off); off += uv.byteLength
      bin.set(new Uint8Array(idx.buffer), off)
      const jsonObj = {
        asset: { version: '2.0' },
        buffers: [{ byteLength: binLen }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
          { buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength, byteLength: uv.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength + uv.byteLength, byteLength: 6 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
          { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
      }
      const jBytesRaw = new TextEncoder().encode(JSON.stringify(jsonObj))
      const jPad = (4 - (jBytesRaw.byteLength & 3)) & 3
      const jLen = jBytesRaw.byteLength + jPad
      const total = 12 + 8 + jLen + 8 + binLen
      const out = new Uint8Array(total)
      const dv = new DataView(out.buffer)
      dv.setUint32(0, 0x46546c67, true)
      dv.setUint32(4, 2, true)
      dv.setUint32(8, total, true)
      dv.setUint32(12, jLen, true)
      dv.setUint32(16, 0x4e4f534a, true)
      out.set(jBytesRaw, 20)
      for (let i = 0; i < jPad; i += 1) out[20 + jBytesRaw.byteLength + i] = 0x20
      const bChunkOff = 20 + jLen
      dv.setUint32(bChunkOff, binLen, true)
      dv.setUint32(bChunkOff + 4, 0x004e4942, true)
      out.set(bin, bChunkOff + 8)
      return out
    }
    const glbBytes = makeMinimalGlb()

    const vfx = new D2rVfxRenderer(spriteRenderer)
    vfx.attachAssetProvider({
      getEffectDef: () => null,
      findTextureMeta: (k) => ({
        url: `/d2r-vfx/textures/${k}.webp`,
        meta: { file: `textures/${k}.webp`, width: 16, height: 16, colorSpace: 'linear' },
      }),
      findMeshMeta: (k) => ({
        url: `/d2r-vfx/meshes/${k}.glb`,
        meta: { file: `meshes/${k}.glb`, vertexCount: 3, indexCount: 3 },
      }),
      fetchBytes: async (url) => (url.endsWith('.glb') ? glbBytes : Promise.reject(new Error('skip decode'))),
      recordAssetFailure: () => {},
    })

    // Seed MAX_GPU_TEXTURES + 10 textures and MAX_GPU_MESHES + 5 meshes at frame 1
    vfx.beginFrame()
    const texKeys: string[] = []
    for (let i = 0; i < MAX_GPU_TEXTURES + 10; i += 1) texKeys.push(`t_${String(i)}`)
    const meshKeys: string[] = []
    for (let i = 0; i < MAX_GPU_MESHES + 5; i += 1) meshKeys.push(`m_${String(i)}`)
    vfx.prewarmAssets(texKeys, meshKeys)
    // Flush async microtasks so inflight sets drain and meshes upload
    await new Promise((r) => setTimeout(r, 15))
    expect(vfx.gpuTextureCount).toBe(MAX_GPU_TEXTURES + 10)
    expect(vfx.gpuMeshCount).toBe(MAX_GPU_MESHES + 5)

    // Before 300 idle frames, nothing is evicted
    for (let f = 0; f < GPU_LRU_IDLE_FRAMES - 10; f += 1) vfx.beginFrame()
    expect(vfx.gpuTextureCount).toBe(MAX_GPU_TEXTURES + 10)
    expect(vfx.gpuMeshCount).toBe(MAX_GPU_MESHES + 5)

    // Touch t_0 and m_0 so they stay hot; advance past 300 frames -> stale overflow evicted down to exact caps
    vfx.prewarmAssets(['t_0'], ['m_0'])
    for (let f = 0; f < 20; f += 1) vfx.beginFrame()
    expect(vfx.gpuTextureCount).toBe(MAX_GPU_TEXTURES)
    expect(vfx.gpuMeshCount).toBe(MAX_GPU_MESHES)

    vfx.dispose()
    expect(live()).toEqual({ programs: 0, shaders: 0, buffers: 0, vaos: 0, textures: 0, fbos: 0 })
  })

  it('filters unitPart bindings, runs detached DT/delaySec timelines across vanish, and cleans up within bounded TTL', () => {
    expect(PKFX_BUDGET_1X.maxInstances).toBe(256)
    const world = new PkfxWorld(PKFX_BUDGET_1X)
    const bridge = new D2rVfxBridge()
    const makeDef = (id: string): PkfxEffectDef => ({
      id,
      attributes: [
        { name: 'MissileIndex', type: 25, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false },
        { name: 'MissileRange', type: 31, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: true },
        { name: 'MissileRadius', type: 31, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: true },
        { name: 'AnimationRate', type: 31, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: true },
        { name: 'ColorVariantIndex', type: 25, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false },
        { name: 'Teleported', type: 1, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false },
        { name: 'TeleportPosition', type: 33, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: true },
        { name: 'HasOverlay', type: 1, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false },
      ],
      attribIndexByName: new Map([
        ['MissileIndex', 0],
        ['MissileRange', 1],
        ['MissileRadius', 2],
        ['AnimationRate', 3],
        ['ColorVariantIndex', 4],
        ['Teleported', 5],
        ['TeleportPosition', 6],
        ['HasOverlay', 7],
      ]),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    })
    const defs = new Map<string, PkfxEffectDef>([
      ['mage_fir', makeDef('mage_fir')],
      ['mage_cld', makeDef('mage_cld')],
      ['diablo_stage0', makeDef('diablo_stage0')],
      ['diablo_stage1', makeDef('diablo_stage1')],
      ['diablo_horn', makeDef('diablo_horn')],
      ['pnova', makeDef('pnova')],
    ])
    const resolveDef = (_pack: string, id: string) => defs.get(id) ?? null
    const idT = { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const }

    // 1. unitPart filtering on necromage (special4='fir' spawns ONLY mage_fir)
    const mageEntry: D2rVfxCatalogEntry = {
      pack: 'nec',
      entities: [
        { effectId: 'mage_fir', hardKillOnDestroy: true, transform: idT, unitPart: { part: 'special4', variant: 'fir' } },
        { effectId: 'mage_cld', hardKillOnDestroy: true, transform: idT, unitPart: { part: 'special4', variant: 'cld' } },
      ],
    }
    const mageEnt: D2rVfxBridgeEntity = {
      entityKey: 'u:77:364',
      kind: 'monster',
      key: '364',
      unitId: 77,
      subX: 10,
      subY: 10,
      worldX: 0,
      worldY: 160,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      activeParts: { special4: 'fir' },
      entry: mageEntry,
    }
    bridge.syncEntities(world, [mageEnt], 1000, resolveDef)
    expect(world.hasInstance('u:77:364#0:mage_fir')).toBe(true)
    expect(world.hasInstance('u:77:364#1:mage_cld')).toBe(false)

    // 2. Expanded BURST_MISSILE_KEYS ('poisonnova') + extended attributes
    const pnovaEntry: D2rVfxCatalogEntry = {
      pack: 'nec',
      entities: [{ effectId: 'pnova', hardKillOnDestroy: true, transform: idT }],
    }
    const burstEnts: D2rVfxBridgeEntity[] = [0, 1, 2].map((i) => ({
      entityKey: `m:${String(500 + i)}`,
      kind: 'missile',
      key: 'poisonnova',
      unitId: 500 + i,
      subX: 20,
      subY: 20,
      worldX: 0,
      worldY: 320,
      altitude: 0,
      direction: i * 10,
      vx: 1,
      vy: 0,
      frame: 1,
      totalFrames: 20,
      missileRangeFt: 24,
      missileRadiusFt: 6,
      animationRate: 1.5,
      colorVariantIndex: 2,
      teleported: true,
      teleportTargetWorldX: 64,
      teleportTargetWorldY: 320,
      hasOverlay: true,
      entry: pnovaEntry,
    }))
    bridge.syncEntities(world, burstEnts, 1000, resolveDef)
    expect([0, 1, 2].map((i) => world.getInstance(`m:${String(500 + i)}#0:pnova`)!.attrI32[0])).toEqual([0, 1, 2])
    const inst0 = world.getInstance('m:500#0:pnova')!
    expect(inst0.attrF32[1 * 4]).toBe(24) // MissileRange
    expect(inst0.attrF32[2 * 4]).toBe(6) // MissileRadius
    expect(inst0.attrF32[3 * 4]).toBe(1.5) // AnimationRate
    expect(inst0.attrI32[4 * 4]).toBe(2) // ColorVariantIndex
    expect(inst0.attrI32[5 * 4]).toBe(-1) // Teleported (bool SIMD mask)
    expect(inst0.attrI32[7 * 4]).toBe(-1) // HasOverlay

    // 3. Detached fire-and-forget DT staged boss death (Diablo 0s + 2.833s + 5.100s) surviving DT -> DD / vanish
    const diabloDtEntry: D2rVfxCatalogEntry = {
      pack: 'act4',
      entities: [
        { effectId: 'diablo_stage0', hardKillOnDestroy: false, transform: idT, delaySec: 0, durationSec: 1.5 },
        { effectId: 'diablo_stage1', hardKillOnDestroy: false, transform: idT, delaySec: 2.833, durationSec: 2.0 },
        { effectId: 'diablo_horn', hardKillOnDestroy: true, transform: idT, delaySec: 5.1 },
      ],
    }
    const diabloDt: D2rVfxBridgeEntity = {
      entityKey: 'tl:m:243:DT:1',
      kind: 'monster',
      key: '243',
      unitId: 900,
      subX: 40,
      subY: 40,
      worldX: 160,
      worldY: 640,
      altitude: 0,
      direction: 8,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      detachedOnVanish: true,
      entry: diabloDtEntry,
    }
    // t = 0.0s: stage0 spawns immediately; stage1 & horn remain pending
    bridge.syncEntities(world, [diabloDt], 2000, resolveDef)
    expect(world.hasInstance('tl:m:243:DT:1#0:diablo_stage0')).toBe(true)
    expect(world.hasInstance('tl:m:243:DT:1#1:diablo_stage1')).toBe(false)
    expect(world.hasInstance('tl:m:243:DT:1#2:diablo_horn')).toBe(false)
    expect(bridge.activeDetachedSequenceCount).toBe(1)

    // t = 0.5s: Diablo transitions DT -> DD (entity vanishes from list!), sequence MUST stay alive at frozen position
    bridge.syncEntities(world, [], 2500, resolveDef)
    expect(world.getInstance('tl:m:243:DT:1#0:diablo_stage0')!.running).toBe(true)
    expect(bridge.activeDetachedSequenceCount).toBe(1)

    // t = 1.6s: stage0 durationSec (1.5s) elapsed -> stopped gracefully; stage1 still pending
    bridge.syncEntities(world, [], 3600, resolveDef)
    expect(world.getInstance('tl:m:243:DT:1#0:diablo_stage0')!.running).toBe(false)
    expect(world.hasInstance('tl:m:243:DT:1#1:diablo_stage1')).toBe(false)

    // t = 2.9s: stage1 (delaySec=2.833) spawns at frozen Diablo position even after vanish!
    bridge.syncEntities(world, [], 4900, resolveDef)
    const st1 = world.getInstance('tl:m:243:DT:1#1:diablo_stage1')
    expect(st1).toBeDefined()
    expect(st1!.running).toBe(true)
    const [expX, , expZ] = worldPxToPkfx(160, 640, 0)
    expect(st1!.curTransform.px).toBeCloseTo(expX, 4)
    expect(st1!.curTransform.pz).toBeCloseTo(expZ, 4)

    // t = 5.2s: stage1 stopped (2.9 + 2.0 = 4.9s), horn (delaySec=5.1s) spawns!
    bridge.syncEntities(world, [], 7200, resolveDef)
    expect(world.getInstance('tl:m:243:DT:1#1:diablo_stage1')!.running).toBe(false)
    expect(world.hasInstance('tl:m:243:DT:1#2:diablo_horn')).toBe(true)

    // t = MAX_DETACHED_TIMELINE_SEC + 0.1s: horn (no durationSec, hardKillOnDestroy=true) is forcibly cleaned up -> 0 leaked sequences!
    bridge.syncEntities(world, [], 2000 + (MAX_DETACHED_TIMELINE_SEC + 0.1) * 1000, resolveDef)
    expect(world.hasInstance('tl:m:243:DT:1#2:diablo_horn')).toBe(false)
    expect(bridge.activeDetachedSequenceCount).toBe(0)
  })

  it('resolves playerStates/timelines and preloads session packs without flooding Act monster texture prewarm', async () => {
    const emptyPvfx = (): Uint8Array => {
      const jb = new TextEncoder().encode(JSON.stringify({ schema: 1, group: 'g', effects: [] }))
      const pad = (4 - ((16 + jb.byteLength) & 3)) & 3
      const out = new Uint8Array(16 + jb.byteLength + pad)
      const dv = new DataView(out.buffer)
      dv.setUint32(0, PKFX_PVFX_MAGIC, true)
      dv.setUint16(4, PKFX_PVFX_VERSION, true)
      dv.setUint32(8, jb.byteLength, true)
      dv.setUint32(12, 0, true)
      out.set(jb, 16)
      return out
    }
    const pvfxBuf = emptyPvfx()
    const idT = { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] }
    const catalogJson = {
      schema: 2,
      version: '2.0.0',
      generatedAt: '2026-01-01T00:00:00Z',
      packs: { common: 'packs/common.json', pal: 'packs/pal.json', act1: 'packs/act1.json', act4: 'packs/act4.json' },
      missiles: {},
      overlays: {},
      playerStates: {
        '101': { pack: 'pal', entities: [{ effectId: 'fx_holyshield', hardKillOnDestroy: false, transform: idT }] },
      },
      playerTimelines: {
        pal: {
          S2: { pack: 'pal', entities: [{ effectId: 'vfx_paladin_charge', hardKillOnDestroy: false, transform: idT }] },
        },
      },
      monsterTimelines: {
        '156': {
          DT: { pack: 'act1', entities: [{ effectId: 'andariel_death', hardKillOnDestroy: false, transform: idT, delaySec: 1.0 }] },
        },
      },
    }
    const makePackJson = (group: string) => ({
      schema: 2,
      group,
      pvfxFile: `packs/${group}.pvfx`,
      effectIds: [],
      textures: { [`tex_${group}`]: { file: `textures/tex_${group}.webp`, width: 32, height: 32, colorSpace: 'linear' } },
      meshes: {},
    })

    const fetchedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      fetchedUrls.push(url)
      if (url.endsWith('/catalog.json')) return new Response(JSON.stringify(catalogJson), { status: 200 })
      if (url.endsWith('/packs/common.json')) return new Response(JSON.stringify(makePackJson('common')), { status: 200 })
      if (url.endsWith('/packs/pal.json')) return new Response(JSON.stringify(makePackJson('pal')), { status: 200 })
      if (url.endsWith('/packs/act1.json')) return new Response(JSON.stringify(makePackJson('act1')), { status: 200 })
      if (url.endsWith('.pvfx')) return new Response(new Uint8Array(pvfxBuf), { status: 200 })
      return new Response(new Uint8Array(0), { status: 200 })
    }

    const svc = new D2rVfxService({ fetchImpl: mockFetch })
    // Disabled -> zero fetches
    await svc.preloadForSession(1, ['pal'])
    expect(fetchedUrls).toEqual([])

    svc.setConfig({ enabled: true })
    const { gl } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer
    svc.getVfxRenderer(spriteRenderer)

    await svc.preloadForSession(1, ['pal'])
    expect(fetchedUrls).toContain('/d2r-vfx/packs/common.pvfx')
    expect(fetchedUrls).toContain('/d2r-vfx/packs/pal.pvfx')
    expect(fetchedUrls).toContain('/d2r-vfx/packs/act1.pvfx')
    expect(fetchedUrls).not.toContain('/d2r-vfx/packs/act4.pvfx')
    // Active player pack texture prewarms at low priority; act1 & common textures MUST NOT flood prewarm!
    expect(fetchedUrls).toContain('/d2r-vfx/textures/tex_pal.webp')
    expect(fetchedUrls).not.toContain('/d2r-vfx/textures/tex_act1.webp')
    expect(fetchedUrls).not.toContain('/d2r-vfx/textures/tex_common.webp')

    expect(svc.resolveCatalogEntry('playerState', '101')?.entities[0]?.effectId).toBe('fx_holyshield')
    expect(svc.resolveTimelineEntry('player', 'pal', 's2')?.entities[0]?.effectId).toBe('vfx_paladin_charge')
    expect(svc.resolveTimelineEntry('monster', '156', 'DT')?.entities[0]?.delaySec).toBe(1.0)

    svc.resetToVanilla()
  })

  it('keeps Diablo_Standard_Mesh untinted when diffuseTex is present and applies neutral dark fallback only when diffuseTex is null', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
    const uv = new Float32Array([0, 0, 1, 0, 0, 1])
    const idx = new Uint16Array([0, 1, 2, 0])
    const binLen = pos.byteLength + nrm.byteLength + uv.byteLength + idx.byteLength
    const bin = new Uint8Array(binLen)
    let off = 0
    bin.set(new Uint8Array(pos.buffer), off); off += pos.byteLength
    bin.set(new Uint8Array(nrm.buffer), off); off += nrm.byteLength
    bin.set(new Uint8Array(uv.buffer), off); off += uv.byteLength
    bin.set(new Uint8Array(idx.buffer), off)
    const jsonObj = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: binLen }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
        { buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength },
        { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength, byteLength: uv.byteLength },
        { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength + uv.byteLength, byteLength: 6 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
        { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
    }
    const jRaw = new TextEncoder().encode(JSON.stringify(jsonObj))
    const jPad = (4 - (jRaw.byteLength & 3)) & 3
    const jLen = jRaw.byteLength + jPad
    const total = 12 + 8 + jLen + 8 + binLen
    const glb = new Uint8Array(total)
    const dv = new DataView(glb.buffer)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, total, true)
    dv.setUint32(12, jLen, true)
    dv.setUint32(16, 0x4e4f534a, true)
    glb.set(jRaw, 20)
    for (let i = 0; i < jPad; i += 1) glb[20 + jRaw.byteLength + i] = 0x20
    dv.setUint32(20 + jLen, binLen, true)
    dv.setUint32(20 + jLen + 4, 0x004e4942, true)
    glb.set(bin, 28 + jLen)

    const runCase = async (diffuseTex: string | null): Promise<number[]> => {
      const { gl, uniforms } = createTrackingMockGl()
      const spriteRenderer = {
        gl,
        isDisposed: false,
        getSceneViewportSize: () => ({ width: 800, height: 600 }),
        getSceneTexelScale: () => 1,
        runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
      } as unknown as SpriteRenderer
      const ren: PkfxRendererDecl = {
        type: 2,
        material: 'Diablo_Standard_Mesh',
        inputs: [],
        semanticField: new Int16Array(32).fill(-1),
        namedField: new Map(),
        props: { ...DEFAULT_RENDERER_PROPS, meshKey: 'hammer_mesh', diffuseTex, transparentType: 4 },
      }
      ren.semanticField[0] = 0
      const def: PkfxEffectDef = {
        id: 'std_mesh',
        attributes: [],
        attribIndexByName: new Map(),
        entrySlots: [{ name: '', eventSlotIdx: 0 }],
        eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
        startEventSlots: [0],
        layers: [
          {
            index: 0,
            name: 'L0',
            inEvents: [0],
            outEvents: [],
            stageMask: 0,
            isRibbon: false,
            isVisible: true,
            fields: [
              { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array([0, 0, 0, 0]), constF32: new Float32Array([0, 2, 0, 0]) },
            ],
            attribs: [],
            inEvent: null,
            outEventDefs: [],
            outEventToSlot: new Int16Array(0),
            samplers: [],
            renderers: [ren],
            spawn: null,
            evolve: null,
            lifeRatioField: -1,
            invLifeField: -1,
            flagsField: -1,
            effectIdField: -1,
            ribbonIdField: -1,
            ribbonPrevIdField: -1,
            onDeathEventIdx: -1,
          },
        ],
      }
      const vfx = new D2rVfxRenderer(spriteRenderer)
      vfx.attachAssetProvider({
        getEffectDef: () => def,
        findTextureMeta: () => null,
        findMeshMeta: () => ({ url: '/d2r-vfx/meshes/hammer_mesh.glb', meta: { file: 'meshes/hammer_mesh.glb', vertexCount: 3, indexCount: 3 } }),
        fetchBytes: async () => glb,
        recordAssetFailure: () => {},
      })
      const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
      const entry: D2rVfxCatalogEntry = {
        pack: 'pal',
        entities: [{ effectId: 'std_mesh', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
      }
      const ent = {
        entityKey: 'm:h', kind: 'missile' as const, key: 'blessedhammer', unitId: 1,
        subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
        vx: 0, vy: 0, frame: 0, totalFrames: 25, entry,
      }
      // Frame 1 kicks async mesh load; flush microtask; Frame 2 draws mesh
      vfx.beginFrame()
      vfx.stepAndCollectLights([ent], 1000, cfg)
      vfx.drawAirPass(0, 0, 1000, '2x')
      await new Promise((r) => setTimeout(r, 10))
      vfx.beginFrame()
      vfx.stepAndCollectLights([ent], 1016, cfg)
      vfx.drawAirPass(0, 0, 1016, '2x')
      const color = (uniforms.get('u_color') as number[] | undefined) ?? []
      vfx.dispose()
      return color
    }

    const texturedColor = await runCase('hammer_alb')
    expect(texturedColor).toEqual([1, 1, 1, 1])

    const untexturedColor = await runCase(null)
    expect(untexturedColor).toEqual([0.25, 0.25, 0.25, 1])
  })

  it('renders Diablo_Decal with straight alpha blend (u_transparentType=3) and Decal.DecalSize/DecalWeight', () => {
    const { gl, uniforms } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const decalRen: PkfxRendererDecl = {
      type: 5,
      material: 'Diablo_Decal',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map([
        ['Decal.DecalSize', 1],
        ['Decal.DecalWeight', 2],
      ]),
      props: { ...DEFAULT_RENDERER_PROPS, diffuseTex: 'blood_pool' },
    }
    decalRen.semanticField[0] = 0
    const decalDef: PkfxEffectDef = {
      id: 'decal_eff',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [
        {
          index: 0,
          name: 'DecalL0',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 0, 0, 0]) },
            { id: 8, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([12, 6, 10, 0]) },
            { id: 9, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0.75, 0, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [decalRen],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    }

    const vfx = new D2rVfxRenderer(spriteRenderer)
    vfx.attachAssetProvider({
      getEffectDef: () => decalDef,
      findTextureMeta: () => null,
      findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0),
      recordAssetFailure: () => {},
    })
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: true, lightsEnabled: false }
    const entry: D2rVfxCatalogEntry = {
      pack: 'common',
      entities: [{ effectId: 'decal_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    vfx.beginFrame()
    vfx.stepAndCollectLights(
      [{
        entityKey: 'tl:p:1:DT:1', kind: 'player', key: 'sor', unitId: 1,
        subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
        vx: 0, vy: 0, frame: 0, totalFrames: 25, entry,
      }],
      1000,
      cfg,
    )
    vfx.drawGroundPass(0, 0, 1000, '2x')
    expect(uniforms.get('u_transparentType')).toBe(3)
    expect(uniforms.get('u_color')).toEqual([1, 1, 1, 0.75])
    vfx.dispose()
  })

  it('skips Diablo_Stencil_Mesh and subterranean stencil-pit meshes while drawing sibling fire and above-ground meshes', async () => {
    const makeGlbWithY = (minY: number, maxY: number): Uint8Array => {
      const pos = new Float32Array([0, minY, 0, 1, minY, 0, 0, maxY, 0])
      const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
      const uv = new Float32Array([0, 0, 1, 0, 0, 1])
      const idx = new Uint16Array([0, 1, 2, 0])
      const binLen = pos.byteLength + nrm.byteLength + uv.byteLength + idx.byteLength
      const bin = new Uint8Array(binLen)
      let off = 0
      bin.set(new Uint8Array(pos.buffer), off); off += pos.byteLength
      bin.set(new Uint8Array(nrm.buffer), off); off += nrm.byteLength
      bin.set(new Uint8Array(uv.buffer), off); off += uv.byteLength
      bin.set(new Uint8Array(idx.buffer), off)
      const jsonObj = {
        asset: { version: '2.0' },
        buffers: [{ byteLength: binLen }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
          { buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength, byteLength: uv.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength + uv.byteLength, byteLength: 6 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
          { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
      }
      const jRaw = new TextEncoder().encode(JSON.stringify(jsonObj))
      const jPad = (4 - (jRaw.byteLength & 3)) & 3
      const jLen = jRaw.byteLength + jPad
      const total = 12 + 8 + jLen + 8 + binLen
      const out = new Uint8Array(total)
      const dv = new DataView(out.buffer)
      dv.setUint32(0, 0x46546c67, true)
      dv.setUint32(4, 2, true)
      dv.setUint32(8, total, true)
      dv.setUint32(12, jLen, true)
      dv.setUint32(16, 0x4e4f534a, true)
      out.set(jRaw, 20)
      for (let i = 0; i < jPad; i += 1) out[20 + jRaw.byteLength + i] = 0x20
      dv.setUint32(20 + jLen, binLen, true)
      dv.setUint32(20 + jLen + 4, 0x004e4942, true)
      out.set(bin, 28 + jLen)
      return out
    }

    const pitGlb = makeGlbWithY(-9.0, 0.0)
    const aboveGlb = makeGlbWithY(0.0, 2.5)
    const { gl } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const makeMeshRen = (material: string, meshKey: string, inStencilEffect: boolean): PkfxRendererDecl => {
      const r: PkfxRendererDecl = {
        type: 2,
        material,
        inputs: [],
        semanticField: new Int16Array(32).fill(-1),
        namedField: new Map(),
        props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true, meshKey, opaque: true, transparentType: 4 },
        inStencilEffect,
      }
      r.semanticField[0] = 0
      return r
    }

    const def: PkfxEffectDef = {
      id: 'fissure_test',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      hasStencilMesh: true,
      layers: [
        {
          index: 0,
          name: 'Mixed',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 0, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [
            // Even with enableRendering=true, Diablo_Stencil_Mesh must never emit/draw
            makeMeshRen('Diablo_Stencil_Mesh', 'above_mesh', true),
            // Subterranean pit interior (-9..0 ft) inside stencil effect must be skipped
            makeMeshRen('Diablo_Standard_Mesh', 'pit_mesh', true),
            // Sibling above-ground rock (0..2.5 ft) and fire cylinder MUST still draw!
            makeMeshRen('Diablo_Standard_Mesh', 'above_mesh', true),
            makeMeshRen('Diablo_Uber_Mesh', 'above_mesh', true),
          ],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    }

    const vfx = new D2rVfxRenderer(spriteRenderer)
    vfx.attachAssetProvider({
      getEffectDef: () => def,
      findTextureMeta: () => null,
      findMeshMeta: (k) => ({
        url: `/d2r-vfx/meshes/${k}.glb`,
        meta: { file: `meshes/${k}.glb`, vertexCount: 3, indexCount: 3 },
      }),
      fetchBytes: async (url) => (url.includes('pit_mesh') ? pitGlb : aboveGlb),
      recordAssetFailure: () => {},
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const entry: D2rVfxCatalogEntry = {
      pack: 'dru',
      entities: [{ effectId: 'fissure_test', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    const ent = {
      entityKey: 'm:fis', kind: 'missile' as const, key: 'fissure', unitId: 1,
      subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
      vx: 0, vy: 0, frame: 0, totalFrames: 25, entry,
    }
    // Frame 1 kicks async mesh loads; Frame 2 draws ONLY the 2 valid sibling meshes (above rock + fire cylinder)
    vfx.beginFrame()
    vfx.stepAndCollectLights([ent], 1000, cfg)
    vfx.drawAirPass(0, 0, 1000, '2x')
    await new Promise((r) => setTimeout(r, 15))
    vfx.beginFrame()
    vfx.stepAndCollectLights([ent], 1016, cfg)
    vfx.drawAirPass(0, 0, 1016, '2x')
    expect(vfx.lastFrameStats.airDraws).toBe(2)
    vfx.dispose()
  })

  it('promotes opaque Diablo_Standard_Mesh without color/fade inputs, enables Fresnel on Diablo_Default_Mesh without baked fresnelTex, and applies Fresnel before GradientRemap with 30-degree soft-particle depth in PARTICLE_FS', () => {
    const makeMeshRen = (
      material: string,
      propOverrides: Partial<typeof DEFAULT_RENDERER_PROPS>,
      namedFields?: readonly (readonly [string, number])[],
    ): PkfxRendererDecl => ({
      type: 2,
      material,
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(namedFields ?? []),
      props: { ...DEFAULT_RENDERER_PROPS, ...propOverrides },
    })

    // 1. Opaque Diablo_Standard_Mesh without Color/Diffuse/MonsterFade inputs promotes tt=2 -> 4 (opaque lit)
    const hammerCore = makeMeshRen('Diablo_Standard_Mesh', { opaque: true, transparentType: 2, diffuseTex: 'hammer_alb' })
    expect(resolveEffectiveTransparentType(hammerCore)).toBe(4)

    // With Color.Color or MonsterFade.Fade bound, keep premultiplied transparentType=2
    const tintedStd = makeMeshRen('Diablo_Standard_Mesh', { opaque: true, transparentType: 2 }, [['Color.Color', 1]])
    expect(resolveEffectiveTransparentType(tintedStd)).toBe(2)
    const fadingStd = makeMeshRen('Diablo_Standard_Mesh', { opaque: true, transparentType: 2 }, [['MonsterFade.Fade', 1]])
    expect(resolveEffectiveTransparentType(fadingStd)).toBe(2)

    // 2. Diablo_Default_Mesh with hasFresnel=true enables VFX_FLAG_FRESNEL even when fresnelTex is null (uses procedural fallback LUT)
    const hammerGlow = makeMeshRen('Diablo_Default_Mesh', {
      hasFresnel: true,
      fresnelTex: null,
      fresnelApplyColor: true,
      fresnelApplyAlpha: true,
      transparentType: 0,
    })
    const glowFlags = buildRendererFlags(hammerGlow, false, false)
    expect((glowFlags & VFX_FLAG_FRESNEL) !== 0).toBe(true)
    expect((glowFlags & VFX_FLAG_FRESNEL_COLOR) !== 0).toBe(true)
    expect((glowFlags & VFX_FLAG_FRESNEL_ALPHA) !== 0).toBe(true)

    // 3. Verify compiled PARTICLE_FS shader ordering & 30-degree view-ray soft particle depth
    const { gl, shaderSources } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer
    const vfx = new D2rVfxRenderer(spriteRenderer)
    const dummyRen: PkfxRendererDecl = {
      ...makeMeshRen('Diablo_Uber', { baseTex: null, transparentType: 0 }),
      type: 0,
    }
    dummyRen.semanticField[0] = 0
    const dummyDef: PkfxEffectDef = {
      id: 'shader_check',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [
        {
          index: 0,
          name: 'L0',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 2, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [dummyRen],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    }
    vfx.attachAssetProvider({
      getEffectDef: () => dummyDef,
      findTextureMeta: () => null,
      findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0),
      recordAssetFailure: () => {},
    })
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const entry: D2rVfxCatalogEntry = {
      pack: 'common',
      entities: [{ effectId: 'shader_check', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    vfx.beginFrame()
    vfx.stepAndCollectLights(
      [{
        entityKey: 'm:sc', kind: 'missile', key: 'sc', unitId: 1,
        subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
        vx: 0, vy: 0, frame: 0, totalFrames: 25, entry,
      }],
      1000,
      cfg,
    )
    vfx.drawAirPass(0, 0, 1000, '2x')

    const particleFs = shaderSources.find((src) => src.includes('u_gradientRemapTex') && src.includes('u_fresnelTex'))
    expect(particleFs, 'PARTICLE_FS shader source must be compiled').toBeDefined()
    const uberStart = particleFs!.indexOf('vec4 colStage = vec4(baseVal')
    expect(uberStart).toBeGreaterThan(-1)
    const uberFresnelIdx = particleFs!.indexOf('u_fresnelTex', uberStart)
    const uberGradIdx = particleFs!.indexOf('u_gradientRemapTex', uberStart)
    expect(uberFresnelIdx).toBeGreaterThan(uberStart)
    expect(uberGradIdx).toBeGreaterThan(uberFresnelIdx)
    // Non-Uber branch must also sample u_fresnelTex before the Uber else branch
    const nonUberFresnelIdx = particleFs!.indexOf('u_fresnelTex')
    expect(nonUberFresnelIdx).toBeGreaterThan(-1)
    expect(nonUberFresnelIdx).toBeLessThan(uberStart)
    // Ground-plane soft particles use 30-degree view-ray depth = v_worldPos.y * 2.0 with authored softDist (no forced >=2.5 floor or s*s crush)
    expect(particleFs!).toContain('float viewDepth = v_worldPos.y * 2.0;')
    expect(particleFs!).toContain('float softDist = 1.0 / max(u_softnessInv, 1e-4);')
    expect(particleFs!).toContain('float t = clamp((viewDepth + softDist) / (2.0 * softDist), 0.0, 1.0);')
    expect(particleFs!).not.toContain('float fadeSpan = max(softDist, 2.5);')
    // PARTICLE_FS guards zero normals (preventing NaN propagation on zero-Y-scaled aura meshes) and never calls unguarded normalize(v_normal)
    expect(particleFs!).toContain('vec3 nWorld = dot(v_normal, v_normal) > 1e-10 ? normalize(v_normal) : vec3(0.0, 1.0, 0.0);')
    expect(particleFs!).not.toContain('vec3 n = normalize(v_normal);')

    // Verify MESH_VS also guards zero normals for both a_normal and mat3(u_model) * ln
    const meshShaderCache = new VfxShaderCache(gl)
    meshShaderCache.getMesh()
    const meshVs = shaderSources.find((src) => src.includes('uniform mat4 u_model;') && src.includes('a_normal'))
    expect(meshVs, 'MESH_VS shader source must be compiled').toBeDefined()
    expect(meshVs!).toContain('vec3 ln = dot(a_normal, a_normal) > 1e-10 ? normalize(a_normal) : vec3(0.0, 1.0, 0.0);')
    expect(meshVs!).toContain('v_normal = dot(wn, wn) > 1e-10 ? normalize(wn) : vec3(0.0, 1.0, 0.0);')
    meshShaderCache.dispose()
    vfx.dispose()
  })

  it('does not trigger duplicate HTTP fetches during async createImageBitmap texture decode and supports side-effect-free queue promotion', async () => {
    const fetchCounts = new Map<string, number>()
    const resolvers = new Map<string, () => void>()
    const mockFetch: typeof fetch = (input) => {
      const url = String(input)
      fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1)
      return new Promise<Response>((resolve) => {
        resolvers.set(url, () => resolve(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })))
      })
    }

    // 1. BoundedFetchQueue.promote() moves queued low-priority URL to high queue and is a no-op for unknown URLs
    const q = new BoundedFetchQueue(1, mockFetch)
    const pBlock = q.fetchBytes('/block', 'high')
    const pLow1 = q.fetchBytes('/tex-low-1', 'low')
    const pLow2 = q.fetchBytes('/tex-low-2', 'low')
    q.promote('/tex-low-2')
    q.promote('/never-queued') // MUST NOT launch a fetch
    expect(fetchCounts.get('/never-queued') ?? 0).toBe(0)
    resolvers.get('/block')!()
    await pBlock
    // /tex-low-2 must have started ahead of /tex-low-1
    expect(fetchCounts.get('/tex-low-2')).toBe(1)
    expect(fetchCounts.get('/tex-low-1') ?? 0).toBe(0)
    resolvers.get('/tex-low-2')!()
    await pLow2
    resolvers.get('/tex-low-1')!()
    await pLow1

    // 2. Rendering a prewarmed texture at 'high' priority while createImageBitmap is decoding MUST NOT start a second fetch
    const decodeCounts = { fetches: 0 }
    const decodeQueue = new BoundedFetchQueue(4, async (input) => {
      if (String(input).includes('slow_decode_tex')) decodeCounts.fetches += 1
      return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 })
    })
    let releaseBitmap: (() => void) | null = null
    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = () =>
      new Promise<{ close: () => void }>((resolve) => {
        releaseBitmap = () => resolve({ close: () => {} })
      })

    const { gl } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer
    const ren: PkfxRendererDecl = {
      type: 0,
      material: 'Diablo_Uber',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, baseTex: 'slow_decode_tex', transparentType: 0 },
    }
    ren.semanticField[0] = 0
    const def: PkfxEffectDef = {
      id: 'decode_eff',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [
        {
          index: 0,
          name: 'L0',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 2, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [ren],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    }

    const vfx = new D2rVfxRenderer(spriteRenderer)
    try {
      vfx.attachAssetProvider({
        getEffectDef: () => def,
        findTextureMeta: (k) =>
          k === 'slow_decode_tex'
            ? { url: `/d2r-vfx/textures/${k}.webp`, meta: { file: `textures/${k}.webp`, width: 32, height: 32, colorSpace: 'linear' } }
            : null,
        findMeshMeta: () => null,
        fetchBytes: (url, prio) => decodeQueue.fetchBytes(url, prio),
        promoteFetch: (url) => decodeQueue.promote(url),
        recordAssetFailure: () => {},
      })

      // Prewarm at low priority; flush fetchBytes so it enters the pending createImageBitmap decode window
      vfx.beginFrame()
      vfx.prewarmAssets(['slow_decode_tex'], [])
      await new Promise((r) => setTimeout(r, 10))
      expect(decodeCounts.fetches).toBe(1)
      expect(releaseBitmap).not.toBeNull()

      // Draw at high priority for 3 consecutive frames while decode is still pending -> MUST remain 1 fetch!
      const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
      const entry: D2rVfxCatalogEntry = {
        pack: 'common',
        entities: [{ effectId: 'decode_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
      }
      for (let f = 0; f < 3; f += 1) {
        vfx.beginFrame()
        vfx.stepAndCollectLights(
          [{
            entityKey: 'm:sd', kind: 'missile', key: 'sd', unitId: 1,
            subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
            vx: 0, vy: 0, frame: f, totalFrames: 25, entry,
          }],
          1000 + f * 16,
          cfg,
        )
        vfx.drawAirPass(0, 0, 1000 + f * 16, '2x')
      }
      expect(decodeCounts.fetches).toBe(1)
      releaseBitmap!()
      await new Promise((r) => setTimeout(r, 10))
      expect(decodeCounts.fetches).toBe(1)
    } finally {
      vfx.dispose()
      if (origCreateImageBitmap === undefined) {
        delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap
      } else {
        ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap
      }
    }
  })

  it('fetches a failing .glb mesh URL at most once across repeated render frames (no 60fps retry storm)', async () => {
    const { gl } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const meshRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Standard_Mesh',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, meshKey: 'missing_mesh', transparentType: 4 },
    }
    meshRen.semanticField[0] = 0
    const def: PkfxEffectDef = {
      id: 'broken_mesh_eff',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [
        {
          index: 0,
          name: 'L0',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 2, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [meshRen],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    }

    let meshFetchCalls = 0
    let failureRecords = 0
    const vfx = new D2rVfxRenderer(spriteRenderer)
    vfx.attachAssetProvider({
      getEffectDef: () => def,
      findTextureMeta: () => null,
      findMeshMeta: (k) =>
        k === 'missing_mesh'
          ? { url: `/d2r-vfx/meshes/${k}.glb`, meta: { file: `meshes/${k}.glb`, vertexCount: 3, indexCount: 3 } }
          : null,
      fetchBytes: async () => {
        meshFetchCalls += 1
        throw new Error('HTTP 404 fetching /d2r-vfx/meshes/missing_mesh.glb')
      },
      recordAssetFailure: () => {
        failureRecords += 1
      },
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const entry: D2rVfxCatalogEntry = {
      pack: 'pal',
      entities: [{ effectId: 'broken_mesh_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    for (let f = 0; f < 5; f += 1) {
      vfx.beginFrame()
      vfx.stepAndCollectLights(
        [{
          entityKey: 'm:bm', kind: 'missile', key: 'bm', unitId: 1,
          subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
          vx: 0, vy: 0, frame: f, totalFrames: 25, entry,
        }],
        1000 + f * 16,
        cfg,
      )
      vfx.drawAirPass(0, 0, 1000 + f * 16, '2x')
      await new Promise((r) => setTimeout(r, 5))
    }

    expect(meshFetchCalls).toBe(1)
    expect(failureRecords).toBe(1)
    vfx.dispose()
  })

  it('evicts cancelled textures and retries both textures and meshes cleanly after transient CancelledLoadError', async () => {
    const { gl, live } = createTrackingMockGl()
    const spriteRenderer = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    // Minimal valid GLB containing 1 triangle (3 verts, 3 uint16 indices)
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
    const uv = new Float32Array([0, 0, 1, 0, 0, 1])
    const idx = new Uint16Array([0, 1, 2, 0])
    const binLen = pos.byteLength + nrm.byteLength + uv.byteLength + idx.byteLength
    const bin = new Uint8Array(binLen)
    let off = 0
    bin.set(new Uint8Array(pos.buffer), off); off += pos.byteLength
    bin.set(new Uint8Array(nrm.buffer), off); off += nrm.byteLength
    bin.set(new Uint8Array(uv.buffer), off); off += uv.byteLength
    bin.set(new Uint8Array(idx.buffer), off)
    const jRaw = new TextEncoder().encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ byteLength: binLen }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
          { buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength, byteLength: uv.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength + uv.byteLength, byteLength: 6 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
          { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
      }),
    )
    const jPad = (4 - (jRaw.byteLength & 3)) & 3
    const jLen = jRaw.byteLength + jPad
    const total = 12 + 8 + jLen + 8 + binLen
    const glbBytes = new Uint8Array(total)
    const dv = new DataView(glbBytes.buffer)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, total, true)
    dv.setUint32(12, jLen, true)
    dv.setUint32(16, 0x4e4f534a, true)
    glbBytes.set(jRaw, 20)
    for (let i = 0; i < jPad; i += 1) glbBytes[20 + jRaw.byteLength + i] = 0x20
    dv.setUint32(20 + jLen, binLen, true)
    dv.setUint32(24 + jLen, 0x004e4942, true)
    glbBytes.set(bin, 28 + jLen)

    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close: () => {} })

    const texRen: PkfxRendererDecl = {
      type: 0,
      material: 'Diablo_Uber',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, baseTex: 'retry_tex', transparentType: 0 },
    }
    texRen.semanticField[0] = 0
    const meshRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Standard_Mesh',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, meshKey: 'retry_mesh', transparentType: 4, opaque: true },
    }
    meshRen.semanticField[0] = 0

    const makeDef = (id: string, ren: PkfxRendererDecl): PkfxEffectDef => ({
      id,
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [
        {
          index: 0,
          name: 'L0',
          inEvents: [0],
          outEvents: [],
          stageMask: 0,
          isRibbon: false,
          isVisible: true,
          fields: [
            { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 2, 0, 0]) },
          ],
          attribs: [],
          inEvent: null,
          outEventDefs: [],
          outEventToSlot: new Int16Array(0),
          samplers: [],
          renderers: [ren],
          spawn: null,
          evolve: null,
          lifeRatioField: -1,
          invLifeField: -1,
          flagsField: -1,
          effectIdField: -1,
          ribbonIdField: -1,
          ribbonPrevIdField: -1,
          onDeathEventIdx: -1,
        },
      ],
    })

    const defs = new Map<string, PkfxEffectDef>([
      ['retry_tex_eff', makeDef('retry_tex_eff', texRen)],
      ['retry_mesh_eff', makeDef('retry_mesh_eff', meshRen)],
    ])

    let texCalls = 0
    let meshCalls = 0
    let failureRecords = 0
    const vfx = new D2rVfxRenderer(spriteRenderer)
    try {
      vfx.attachAssetProvider({
        getEffectDef: (_pack, id) => defs.get(id) ?? null,
        findTextureMeta: (k) =>
          k === 'retry_tex'
            ? { url: `/d2r-vfx/textures/${k}.webp`, meta: { file: `textures/${k}.webp`, width: 16, height: 16, colorSpace: 'linear' } }
            : null,
        findMeshMeta: (k) =>
          k === 'retry_mesh'
            ? { url: `/d2r-vfx/meshes/${k}.glb`, meta: { file: `meshes/${k}.glb`, vertexCount: 3, indexCount: 3 } }
            : null,
        fetchBytes: async (url) => {
          if (url.includes('retry_tex')) {
            texCalls += 1
            if (texCalls === 1) throw new CancelledLoadError()
            return new Uint8Array([82, 73, 70, 70])
          }
          meshCalls += 1
          if (meshCalls === 1) throw new CancelledLoadError()
          return glbBytes
        },
        recordAssetFailure: () => {
          failureRecords += 1
        },
      })

      const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
      const ents = [
        {
          entityKey: 'm:rt', kind: 'missile' as const, key: 'rt', unitId: 1,
          subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0, frame: 0, totalFrames: 25,
          entry: { pack: 'common', entities: [{ effectId: 'retry_tex_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const } }] },
        },
        {
          entityKey: 'm:rm', kind: 'missile' as const, key: 'rm', unitId: 2,
          subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0, frame: 0, totalFrames: 25,
          entry: { pack: 'common', entities: [{ effectId: 'retry_mesh_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const } }] },
        },
      ]

      for (let f = 0; f < 3; f += 1) {
        vfx.beginFrame()
        vfx.stepAndCollectLights(ents, 1000 + f * 16, cfg)
        vfx.drawAirPass(0, 0, 1000 + f * 16, '2x')
        await new Promise((r) => setTimeout(r, 10))
      }

      expect(failureRecords).toBe(0)
      expect(meshCalls).toBe(2)
      expect(vfx.gpuMeshCount).toBe(1)
      expect(texCalls).toBe(2)
      expect(vfx.gpuTextureCount).toBe(1)
      vfx.dispose()
      expect(live()).toEqual({ programs: 0, shaders: 0, buffers: 0, vaos: 0, textures: 0, fbos: 0 })
    } finally {
      vfx.dispose()
      if (origCreateImageBitmap === undefined) {
        delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap
      } else {
        ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap
      }
    }
  })

  it('splits ribbon chains across >25ft teleport jumps instead of drawing a stray screen-spanning streak', () => {
    const druPath = resolve(process.cwd(), 'public/d2r-vfx/packs/dru.pvfx')
    if (!existsSync(druPath)) return
    const druPack = parsePvfxPack(new Uint8Array(readFileSync(druPath)))
    const volcanoDef = druPack.get('vfx_expansion_volcano_rock_dfc7f5')
    expect(volcanoDef).toBeDefined()

    // Strip non-ribbon renderers from a shallow copy so every drawArrays call is strictly a ribbon strip
    const ribbonOnlyDef: PkfxEffectDef = {
      ...volcanoDef!,
      layers: volcanoDef!.layers.map((l) => ({
        ...l,
        renderers: l.renderers.filter((r) => r.type === 1),
      })),
    }

    const runWithJump = (jumpPx: number): { readonly chains: number; readonly draws: number } => {
      const { gl, ribbonStripDraws, resetRibbonStripDraws } = createTrackingMockGl()
      const spriteRenderer = {
        gl,
        isDisposed: false,
        getSceneViewportSize: () => ({ width: 800, height: 600 }),
        getSceneTexelScale: () => 1,
        runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
      } as unknown as SpriteRenderer
      const vfx = new D2rVfxRenderer(spriteRenderer)
      vfx.attachAssetProvider({
        getEffectDef: () => ribbonOnlyDef,
        findTextureMeta: () => null,
        findMeshMeta: () => null,
        fetchBytes: async () => new Uint8Array(0),
        recordAssetFailure: () => {},
      })
      const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
      const entry: D2rVfxCatalogEntry = {
        pack: 'dru',
        entities: [{ effectId: ribbonOnlyDef.id, hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
      }
      // Step 4 frames smoothly at 16ms, then optionally jump >25ft (640 px), then 4 more frames smoothly (total 112ms < ribbon life)
      const xs = [0, 16, 32, 48, 48 + jumpPx, 64 + jumpPx, 80 + jumpPx, 96 + jumpPx]
      for (let f = 0; f < xs.length; f += 1) {
        vfx.beginFrame()
        vfx.stepAndCollectLights(
          [{
            entityKey: 'm:vr', kind: 'missile', key: 'volcanodebris2', unitId: 1,
            subX: xs[f]! / 16, subY: 10, worldX: xs[f]!, worldY: 160,
            altitude: 16, direction: 0, vx: 1, vy: 0, frame: f, totalFrames: 25, entry,
          }],
          1000 + f * 16,
          cfg,
          368,
          160,
        )
        resetRibbonStripDraws()
        vfx.drawAirPass(368, 160, 1000 + f * 16, '2x')
      }
      const chains = vfx.lastFrameStats.airDraws
      const draws = ribbonStripDraws()
      vfx.dispose()
      return { chains, draws }
    }

    const smooth = runWithJump(16)
    const teleport = runWithJump(640)
    expect(smooth.chains).toBe(1)
    expect(smooth.draws).toBe(1)
    expect(teleport.chains).toBe(2)
    // Both split chains share one renderer/material and stitch via degenerate vertices into 1 draw call.
    expect(teleport.draws).toBe(1)
  })
})
