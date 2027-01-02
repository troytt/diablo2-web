import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_RENDERER_PROPS, parsePvfxPack } from '../../../../src/common/d2r-vfx/pkfx-loader.ts'
import {
  DEFAULT_VIEW_FRAME,
  IDENTITY_TRANSFORM,
  PKFX_BUDGET_1X,
  PkfxWorld,
} from '../../../../src/common/d2r-vfx/pkfx-runtime.ts'
import type {
  PkfxEffectDef,
  PkfxLightOutput,
  PkfxRendererDecl,
  PkfxRenderParticle,
} from '../../../../src/common/d2r-vfx/pkfx-types.ts'
import type { D2rVfxCatalogEntry, D2rVfxRuntimeConfig } from '../../../../src/common/d2r-vfx/vfx-manifest.ts'
import {
  D2rVfxBridge,
  type D2rVfxBridgeEntity,
} from '../../../../src/client/render/d2r-vfx/d2r-vfx-bridge.ts'
import {
  buildRendererFlags,
  D2rVfxRenderer,
} from '../../../../src/client/render/d2r-vfx/d2r-vfx-renderer.ts'
import { D2rVfxService } from '../../../../src/client/render/d2r-vfx/d2r-vfx-service.ts'
import { VfxBloomPass } from '../../../../src/client/render/d2r-vfx/vfx-bloom.ts'
import {
  CAM_FWD_X,
  CAM_FWD_Y,
  CAM_FWD_Z,
  computePkfxViewFrame,
  quatRot,
  worldPxToPkfx,
} from '../../../../src/client/render/d2r-vfx/vfx-camera.ts'
import {
  VFX_FLAG_SOFT_PARTICLES,
  VfxShaderCache,
} from '../../../../src/client/render/d2r-vfx/vfx-shaders.ts'
import type { SpriteRenderer } from '../../../../src/client/render/renderer.ts'
import {
  clearWorldRendererTransientState,
  renderSceneSourceFrame,
  type SceneSourceRenderContext,
} from '../../../../src/client/scene/world-renderer.ts'
import {
  buildSceneDrawables,
  computeMissileDir64,
  type RenderableUnitInput,
  type SceneMissileDrawable,
  type SceneUnitDrawable,
} from '../../../../src/client/view/unit-drawables.ts'

function createAuditMockGl(opts: { failFloatFbo?: boolean } = {}) {
  const calls: { op: string; args: unknown[] }[] = []
  const uniforms = new Map<string, unknown>()
  const shaderSources: string[] = []
  const texPixels = new Map<object, Uint8Array>()
  const boundUnitTex = new Map<number, object | null>()
  let activeUnit = 0
  let boundFbo: object | null = null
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
    FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
    FRAMEBUFFER_BINDING: 0x8ca6,
    VIEWPORT: 0x0ba2,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
    STENCIL_TEST: 0x0b90,
    STENCIL_BUFFER_BIT: 0x0400,
    ALWAYS: 0x0207,
    EQUAL: 0x0202,
    KEEP: 0x1e00,
    REPLACE: 0x1e01,
    LEQUAL: 0x0203,
    CULL_FACE: 0x0b44,
    BACK: 0x0405,
    CCW: 0x0901,
    CW: 0x0900,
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
    getParameter: (p: number) => (p === 0x0ba2 ? vp : p === 0x8ca6 ? boundFbo : null),
    createProgram: () => ({}),
    deleteProgram: () => {},
    createShader: () => ({}),
    deleteShader: () => {},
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
      if (loc?.name) uniforms.set(loc.name, v)
    },
    uniform1f: (loc: { name?: string } | null, v: number) => {
      if (loc?.name) uniforms.set(loc.name, v)
    },
    uniform2f: (loc: { name?: string } | null, a: number, b: number) => {
      if (loc?.name) uniforms.set(loc.name, [a, b])
    },
    uniform3f: (loc: { name?: string } | null, a: number, b: number, c: number) => {
      if (loc?.name) uniforms.set(loc.name, [a, b, c])
    },
    uniform4f: (loc: { name?: string } | null, a: number, b: number, c: number, d: number) => {
      if (loc?.name) uniforms.set(loc.name, [a, b, c, d])
    },
    uniform4i: () => {},
    uniformMatrix4fv: () => {},
    createBuffer: () => ({}),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    createVertexArray: () => ({}),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttrib4f: () => {},
    createTexture: () => ({}),
    deleteTexture: () => {},
    activeTexture: (unit: number) => { activeUnit = unit - 0x84c0 },
    bindTexture: (_t: number, o: object | null) => { boundUnitTex.set(activeUnit, o) },
    texParameteri: () => {},
    texImage2D: (_t: number, _l: number, _ifmt: number, _w: number, _h: number, _b: number, _f: number, _ty: number, data: Uint8Array | null) => {
      const cur = boundUnitTex.get(activeUnit)
      if (cur && data instanceof Uint8Array) texPixels.set(cur, new Uint8Array(data))
    },
    pixelStorei: () => {},
    generateMipmap: () => {},
    createFramebuffer: () => ({}),
    deleteFramebuffer: () => {},
    bindFramebuffer: (_t: number, fbo: object | null) => {
      boundFbo = fbo
      calls.push({ op: 'bindFramebuffer', args: [fbo] })
    },
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => (opts.failFloatFbo ? 0x8cd6 : 0x8cd5),
    viewport: () => {},
    clearColor: () => {},
    clearDepth: (d: number) => { calls.push({ op: 'clearDepth', args: [d] }) },
    clearStencil: (s: number) => { calls.push({ op: 'clearStencil', args: [s] }) },
    clear: (mask: number) => { calls.push({ op: 'clear', args: [mask] }) },
    enable: (cap: number) => { calls.push({ op: 'enable', args: [cap] }) },
    disable: (cap: number) => { calls.push({ op: 'disable', args: [cap] }) },
    cullFace: () => {},
    frontFace: (mode: number) => { calls.push({ op: 'frontFace', args: [mode] }) },
    depthMask: (flag: boolean) => { calls.push({ op: 'depthMask', args: [flag] }) },
    depthFunc: (fn: number) => { calls.push({ op: 'depthFunc', args: [fn] }) },
    colorMask: (r: boolean, g: boolean, b: boolean, a: boolean) => {
      calls.push({ op: 'colorMask', args: [r, g, b, a] })
    },
    stencilMask: (mask: number) => { calls.push({ op: 'stencilMask', args: [mask] }) },
    stencilFunc: (fn: number, ref: number, mask: number) => {
      calls.push({ op: 'stencilFunc', args: [fn, ref, mask] })
    },
    stencilOp: (fail: number, zfail: number, zpass: number) => {
      calls.push({ op: 'stencilOp', args: [fail, zfail, zpass] })
    },
    blendFunc: () => {},
    drawArrays: () => { calls.push({ op: 'drawArrays', args: [boundFbo] }) },
    drawElements: () => { calls.push({ op: 'drawElements', args: [boundFbo] }) },
  } as unknown as WebGL2RenderingContext

  return { gl, calls, uniforms, shaderSources, texPixels, boundUnitTex }
}

function makeSimpleGlb(minY = 0, maxY = 1): Uint8Array {
  const pos = new Float32Array([0, minY, 0, 1, minY, 0, 0, maxY, 0])
  const nrm = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0])
  const uv = new Float32Array([0, 0, 1, 0, 0, 1])
  const idx = new Uint16Array([0, 1, 2, 0])
  const binLen = pos.byteLength + nrm.byteLength + uv.byteLength + idx.byteLength
  const bin = new Uint8Array(binLen)
  let off = 0
  bin.set(new Uint8Array(pos.buffer), off); off += pos.byteLength
  bin.set(new Uint8Array(nrm.buffer), off); off += nrm.byteLength
  bin.set(new Uint8Array(uv.buffer), off); off += uv.byteLength
  bin.set(new Uint8Array(idx.buffer), off)
  const jRaw = new TextEncoder().encode(JSON.stringify({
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
  }))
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
  dv.setUint32(24 + jLen, 0x004e4942, true)
  out.set(bin, 28 + jLen)
  return out
}

function makeConstParticleDef(id: string, ren: PkfxRendererDecl, pos: [number, number, number], extraFields?: {
  scale?: [number, number, number]
  quat?: [number, number, number, number]
  rot?: number
}): PkfxEffectDef {
  const fields: PkfxEffectDef['layers'][number]['fields'][number][] = [
    { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([pos[0], pos[1], pos[2], 0]) },
  ]
  ren.semanticField[0] = 0
  if (extraFields?.scale) {
    ren.semanticField[1] = fields.length
    fields.push({ id: 8, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([extraFields.scale[0], extraFields.scale[1], extraFields.scale[2], 0]) })
  }
  if (extraFields?.quat) {
    ren.semanticField[14] = fields.length
    fields.push({ id: 9, type: 36, lanes: 4, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array(extraFields.quat) })
  }
  if (extraFields?.rot !== undefined) {
    ren.semanticField[6] = fields.length
    fields.push({ id: 10, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([extraFields.rot, 0, 0, 0]) })
  }
  return {
    id,
    attributes: [],
    attribIndexByName: new Map(),
    entrySlots: [{ name: '', eventSlotIdx: 0 }],
    eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
    startEventSlots: [0],
    layers: [{
      index: 0,
      name: 'L0',
      inEvents: [0],
      outEvents: [],
      stageMask: 0,
      isRibbon: false,
      isVisible: true,
      fields,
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
    }],
  }
}

describe('D2R VFX audit regression suite (Issues #1–#4)', () => {
  it('draws additive VFX inline into main framebuffer without offscreen HDR redirect and honors >25 interleaved depth buckets', () => {
    const { gl, calls } = createAuditMockGl()
    const sr = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const addRen: PkfxRendererDecl = {
      type: 0,
      material: 'Diablo_Uber',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, transparentType: 0, globalSortOverride: 1000 },
    }
    const defs = new Map<string, PkfxEffectDef>()
    const entities: D2rVfxBridgeEntity[] = []
    for (let i = 0; i < 30; i += 1) {
      const id = `add_${String(i)}`
      const wy = (i - 15) * 30
      const [px, , pz] = worldPxToPkfx(0, wy, 0)
      defs.set(id, makeConstParticleDef(id, { ...addRen, semanticField: new Int16Array(32).fill(-1) }, [px, 2, pz]))
      entities.push({
        entityKey: `m:${String(i)}`,
        kind: 'missile',
        key: 'fireball',
        unitId: i,
        subX: wy / 16,
        subY: wy / 16,
        worldX: 0,
        worldY: wy,
        altitude: 0,
        direction: 0,
        vx: 1,
        vy: 0,
        frame: 0,
        totalFrames: 25,
        entry: {
          pack: 'sor',
          entities: [{ effectId: id, hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
        },
      })
    }

    const vfx = new D2rVfxRenderer(sr)
    vfx.attachAssetProvider({
      getEffectDef: (_p, id) => defs.get(id) ?? null,
      findTextureMeta: () => null,
      findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0),
      recordAssetFailure: () => {},
    })
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: true, lightsEnabled: false }
    vfx.beginFrame()
    vfx.stepAndCollectLights(entities, 1000, cfg, 0, 0, 0, 0)

    // Interleave 30 buckets sequentially: every single bucket must drain (no 22-pass cap!) and bound globalSortOverride=1000 -> +8 px (not +100000!)
    let drawnBeforeEnd = 0
    for (let i = 0; i < 30; i += 1) {
      const before = vfx.lastFrameStats.airDraws
      vfx.drawAirPassUpTo(0, 0, (i - 15) * 30 + 10, '2x')
      if (vfx.lastFrameStats.airDraws > before) drawnBeforeEnd += 1
    }
    expect(drawnBeforeEnd).toBe(30)
    expect(vfx.lastFrameStats.airDraws).toBe(30)
    // Zero offscreen FBO binds during additive draws — all draws target main FBO (null) directly
    expect(calls.filter((c) => c.op === 'bindFramebuffer')).toHaveLength(0)
    expect(calls.filter((c) => c.op === 'drawArrays').every((c) => c.args[0] === null)).toBe(true)
    vfx.dispose()
  })

  it('switches gl.frontFace to CW on negative-scale 3D meshes and enables DEPTH_TEST on opaque tt=4 meshes', async () => {
    const { gl, calls } = createAuditMockGl()
    const sr = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const arrowRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Standard_Mesh',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, meshKey: 'neg_arrow', opaque: true, transparentType: 4, backfaceCulling: true },
    }
    const def = makeConstParticleDef('neg_arrow_eff', arrowRen, [0, 2, 0], { scale: [3, 3, -1.5] })
    const glb = makeSimpleGlb(0, 1)
    const vfx = new D2rVfxRenderer(sr)
    vfx.attachAssetProvider({
      getEffectDef: () => def,
      findTextureMeta: () => null,
      findMeshMeta: () => ({ url: '/d2r-vfx/meshes/neg_arrow.glb', meta: { file: 'meshes/neg_arrow.glb', vertexCount: 3, indexCount: 3 } }),
      fetchBytes: async () => glb,
      recordAssetFailure: () => {},
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const ent: D2rVfxBridgeEntity = {
      entityKey: 'm:arrow', kind: 'missile', key: 'magicarrow', unitId: 1,
      subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 1, vy: 0, frame: 0, totalFrames: 25,
      entry: { pack: 'ama', entities: [{ effectId: 'neg_arrow_eff', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }] },
    }
    vfx.beginFrame()
    vfx.stepAndCollectLights([ent], 1000, cfg)
    vfx.drawAirPass(0, 0, 1000, '2x')
    await new Promise((r) => setTimeout(r, 15))
    calls.length = 0
    vfx.beginFrame()
    vfx.stepAndCollectLights([ent], 1016, cfg)
    vfx.drawAirPass(0, 0, 1016, '2x')

    const drawIdx = calls.findIndex((c) => c.op === 'drawElements')
    expect(drawIdx).toBeGreaterThan(-1)
    const frontFacesBeforeDraw = calls.slice(0, drawIdx).filter((c) => c.op === 'frontFace')
    expect(frontFacesBeforeDraw[frontFacesBeforeDraw.length - 1]?.args[0]).toBe(gl.CW)
    const frontFacesAfterDraw = calls.slice(drawIdx + 1).filter((c) => c.op === 'frontFace')
    expect(frontFacesAfterDraw[0]?.args[0]).toBe(gl.CCW)
    // DEPTH_TEST enabled and depth cleared before opaque mesh draw, then disabled after
    expect(calls.slice(0, drawIdx).some((c) => c.op === 'enable' && c.args[0] === gl.DEPTH_TEST)).toBe(true)
    expect(calls.slice(0, drawIdx).some((c) => c.op === 'clear' && c.args[0] === gl.DEPTH_BUFFER_BIT)).toBe(true)
    expect(calls.slice(drawIdx + 1).some((c) => c.op === 'disable' && c.args[0] === gl.DEPTH_TEST)).toBe(true)
    vfx.dispose()
  })

  it('binds transparent (0,0,0,0) fallback instead of opaque black while textures decode and applies rotated Diablo_Decal', () => {
    const { gl, uniforms, texPixels, boundUnitTex } = createAuditMockGl()
    const sr = {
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
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, diffuseTex: 'pending_decal_tex' },
    }
    const def = makeConstParticleDef('rot_decal', decalRen, [0, 0, 0], { rot: Math.PI * 0.5 })
    const vfx = new D2rVfxRenderer(sr)
    vfx.attachAssetProvider({
      getEffectDef: () => def,
      findTextureMeta: (k) =>
        k === 'pending_decal_tex'
          ? { url: `/d2r-vfx/textures/${k}.webp`, meta: { file: `textures/${k}.webp`, width: 32, height: 32, colorSpace: 'srgb' } }
          : null,
      findMeshMeta: () => null,
      fetchBytes: () => new Promise<Uint8Array>(() => {}),
      recordAssetFailure: () => {},
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const ent: D2rVfxBridgeEntity = {
      entityKey: 'm:dec', kind: 'missile', key: 'dec', unitId: 1,
      subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0, frame: 0, totalFrames: 25,
      entry: { pack: 'common', entities: [{ effectId: 'rot_decal', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }] },
    }
    vfx.beginFrame()
    vfx.stepAndCollectLights([ent], 1000, cfg)
    vfx.drawDecalPass(0, 0, 1000, '2x')

    const boundTex0 = boundUnitTex.get(0)
    expect(boundTex0).toBeTruthy()
    expect(Array.from(texPixels.get(boundTex0!) ?? [])).toEqual([0, 0, 0, 0])

    // 90 deg rotation swaps X -> +Z on decal u_right
    const rightVec = uniforms.get('u_right') as number[]
    expect(rightVec[0]).toBeCloseTo(0, 5)
    expect(rightVec[2]).toBeCloseTo(0.5, 5)
    vfx.dispose()
  })

  it('uses right-handed basis (Forward=-Z, Side=+X, Up=+Y), matches DEFAULT_VIEW_FRAME to CAM_FWD, and computes DxformdtL2W rotation derivative', () => {
    expect(DEFAULT_VIEW_FRAME.fwdX).toBeCloseTo(CAM_FWD_X, 5)
    expect(DEFAULT_VIEW_FRAME.fwdY).toBeCloseTo(CAM_FWD_Y, 5)
    expect(DEFAULT_VIEW_FRAME.fwdZ).toBeCloseTo(CAM_FWD_Z, 5)

    // Verify zero-velocity missile dir64 bypasses static +45deg rotationOverride
    const unit: RenderableUnitInput = { id: 7, kind: 'missile', classId: 62, x: 10, y: 10, direction: 32, vx: 0, vy: 0 }
    expect(computeMissileDir64(unit)).toBe(32)
    const drawables = buildSceneDrawables([unit], { originX: 0, originY: 0, tick: 0 })
    expect(drawables.missileDrawables[0]?.dir64).toBe(32)

    const world = new PkfxWorld()
    const bridge = new D2rVfxBridge()
    const dummyDef: PkfxEffectDef = {
      id: 'dir_test',
      attributes: [{ name: 'ColorVariantIndex', type: 25, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false }],
      attribIndexByName: new Map([['ColorVariantIndex', 0]]),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    }
    const entry: D2rVfxCatalogEntry = {
      pack: 'common',
      rotationOverride: [0, 0.3826834, 0, 0.9238795], // +45 deg Y static override
      entities: [{ effectId: 'dir_test', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    bridge.syncEntities(
      world,
      [{
        entityKey: 'm:7', kind: 'missile', key: 'fireball', unitId: 7,
        subX: 10, subY: 10, worldX: 0, worldY: 160, altitude: 0, direction: 0, dir64: 32, // North (-1, -1)
        vx: 0, vy: 0, frame: 0, totalFrames: 25, entry,
      }],
      1000,
      () => dummyDef,
    )
    const inst = world.getInstance('m:7#0:dir_test')!
    // ColorVariantIndex defaults 0 -> 2 even on missiles!
    expect(inst.attrI32[0]).toBe(2)
    // Local +Z points North (-0.707, 0, -0.707), NOT static +45 deg rotationOverride
    const fwd = quatRot([inst.curTransform.qx, inst.curTransform.qy, inst.curTransform.qz, inst.curTransform.qw], 0, 0, 1)
    expect(fwd[0]).toBeCloseTo(-Math.SQRT1_2, 3)
    expect(fwd[2]).toBeCloseTo(-Math.SQRT1_2, 3)

    // Verify suppressSoftParticles clears VFX_FLAG_SOFT_PARTICLES for ground-pass aura layers
    const softAuraRen: PkfxRendererDecl = {
      type: 0,
      material: 'Diablo_Uber',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, softParticles: true },
    }
    expect((buildRendererFlags(softAuraRen, false, false, false) & VFX_FLAG_SOFT_PARTICLES) !== 0).toBe(true)
    expect((buildRendererFlags(softAuraRen, false, false, true) & VFX_FLAG_SOFT_PARTICLES) !== 0).toBe(false)
  })

  it('soft-stops cycling Paladin auras without hard-kill pop, prioritizes nearby lights, and compiles fixed PARTICLE_FS shaders', () => {
    const world = new PkfxWorld(PKFX_BUDGET_1X)
    const bridge = new D2rVfxBridge()
    const auraDef: PkfxEffectDef = {
      id: 'aura_eff',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    }
    const entry: D2rVfxCatalogEntry = {
      pack: 'pal',
      entities: [{ effectId: 'aura_eff', hardKillOnDestroy: true, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    const auraEnt: D2rVfxBridgeEntity = {
      entityKey: 'o:1:100:auramightback', kind: 'overlay', key: 'auramightback', unitId: 1,
      subX: 10, subY: 10, worldX: 0, worldY: 160, altitude: 0, direction: 0, vx: 0, vy: 0,
      frame: 0, totalFrames: 16, preDraw: true, isAura: true, entry,
    }
    bridge.syncEntities(world, [auraEnt], 1000, () => auraDef)
    expect(world.getInstance('o:1:100:auramightback#0:aura_eff')?.running).toBe(true)

    // Aura cycles out: MUST soft-stop (running=false, still in world) instead of hard-killing!
    bridge.syncEntities(world, [], 3000, () => auraDef)
    const stopped = world.getInstance('o:1:100:auramightback#0:aura_eff')
    expect(stopped).toBeDefined()
    expect(stopped!.running).toBe(false)

    // Aura cycles back: revives existing instance seamlessly
    bridge.syncEntities(world, [auraEnt], 3100, () => auraDef)
    expect(world.getInstance('o:1:100:auramightback#0:aura_eff')?.running).toBe(true)

    // Light prioritization keeps nearby bright lights ahead of distant dim lights when over maxLights=8
    const lightWorld = new PkfxWorld(PKFX_BUDGET_1X)
    const lightRen: PkfxRendererDecl = {
      type: 5,
      material: 'Diablo_Light',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map([['Light.Color', 1], ['Light.Power', 2], ['LightAttenuation.Range', 3]]),
      props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true },
    }
    lightRen.semanticField[0] = 0
    const makeLightDef = (id: string, x: number, power: number): PkfxEffectDef => ({
      id,
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [{
        index: 0, name: 'L0', inEvents: [0], outEvents: [], stageMask: 0, isRibbon: false, isVisible: true,
        fields: [
          { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([x, 2, 0, 0]) },
          { id: 8, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([1, 0.5, 0.2, 0]) },
          { id: 9, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([power, 0, 0, 0]) },
          { id: 10, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([10, 0, 0, 0]) },
        ],
        attribs: [], inEvent: null, outEventDefs: [], outEventToSlot: new Int16Array(0),
        samplers: [], renderers: [lightRen], spawn: null, evolve: null,
        lifeRatioField: -1, invLifeField: -1, flagsField: -1, effectIdField: -1, ribbonIdField: -1, ribbonPrevIdField: -1, onDeathEventIdx: -1,
      }],
    })
    for (let i = 0; i < 10; i += 1) {
      lightWorld.spawnEffect(`far:${String(i)}`, makeLightDef(`far${String(i)}`, 200 + i, 500), IDENTITY_TRANSFORM, false, i + 1)
    }
    lightWorld.spawnEffect('near:hero', makeLightDef('near', 2, 3000), IDENTITY_TRANSFORM, false, 99)
    lightWorld.step(1 / 60)
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    lightWorld.collectRenderables(parts, lights, 0, 0)
    expect(lights).toHaveLength(PKFX_BUDGET_1X.maxLights)
    expect(lights[0]?.x).toBe(2)

    // VfxBloomPass RGBA8 fallback updates isFloat honestly & PARTICLE_FS includes exact fixes
    const { gl, shaderSources } = createAuditMockGl({ failFloatFbo: true })
    const cache = new VfxShaderCache(gl)
    cache.getBillboard()
    cache.getRibbon()
    cache.getMesh()
    const bloom = new VfxBloomPass(gl, cache)
    expect(bloom.isFloat).toBe(true)
    bloom.ensureSize(100, 100)
    expect(bloom.isFloat).toBe(false)
    bloom.dispose()

    const meshVs = shaderSources.find((s) => s.includes('u_dispDist') && s.includes('a_vcolor'))!
    expect(meshVs).toContain('float dispMask = (u_flags &')
    expect(meshVs).toContain('lp += ln * (d * u_dispDist * dispMask);')

    const fs = shaderSources.find((s) => s.includes('u_opaqueThreshold') && s.includes('tonemapAdditiveHdr'))!
    expect(fs).toContain('return cl / (1.0 + m);')
    expect(fs).toContain('bool useOpaqueCut = (u_flags &')
    expect(fs).toContain('float cut = useOpaqueCut ? max(0.000977517, u_opaqueThreshold) : 0.000977517;')
    expect(fs).toContain('o_color = vec4(linearToSrgbBlendDelta(tonemapAdditiveHdr(outRgb), 1.0), 0.0);')
    expect(fs).toContain('o_color = vec4(linearToSrgbBlendDelta(softTonemapAlpha(rgb * premulScale), 1.0 - a), a);')
    expect(fs).toContain('vec3 lavaEmissive = albedo * (lavaGlow * 4.5);')
    cache.dispose()
  })

  it('masks stencil-portal pits via WebGL2 stencil, suppresses unskinned multi-pose burrow meshes, feeds MissileRange in seconds, and keeps 2D Holy Shield lights-only', async () => {
    const { gl, calls } = createAuditMockGl()
    const sr = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const maskRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Stencil_Mesh',
      inStencilEffect: true,
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true, meshKey: 'fx_mesh_expansion_eruption_crack_mask_f9ecd7' },
    }
    const pitRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Standard_Mesh',
      inStencilEffect: true,
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true, opaque: true, transparentType: 4, meshKey: 'fx_mesh_expansion_eruption_crack_fc7560' },
    }
    const vineRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Standard_Mesh',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true, opaque: true, transparentType: 4, meshKey: 'vine_beast_26f676' },
    }

    const crackDef = makeConstParticleDef('fissure_crack', maskRen, [0, 0, 0])
    const pitFields: PkfxEffectDef['layers'][number]['fields'][number][] = [
      { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 0, 0, 0]) },
    ]
    pitRen.semanticField[0] = 0
    const crackWithPit: PkfxEffectDef = {
      ...crackDef,
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0, 1] }],
      layers: [
        crackDef.layers[0]!,
        { ...crackDef.layers[0]!, index: 1, name: 'Pit', fields: pitFields, renderers: [pitRen] },
      ],
    }
    const vineDef = makeConstParticleDef('vine_walk', vineRen, [0, 0, 0])

    const vfx = new D2rVfxRenderer(sr)
    const pitGlb = makeSimpleGlb(-9.0, 0.0)
    const maskGlb = makeSimpleGlb(0.0, 0.0)
    const vineGlb = makeSimpleGlb(-0.4, 1.9)
    vfx.attachAssetProvider({
      getEffectDef: (_pack, id) => (id === 'fissure_crack' ? crackWithPit : id === 'vine_walk' ? vineDef : null),
      findTextureMeta: () => null,
      findMeshMeta: (k) => ({ url: `/meshes/${k}.glb`, meta: { file: `${k}.glb`, vertexCount: 3, indexCount: 3 } }),
      fetchBytes: async (url) => {
        if (url.includes('crack_mask')) return maskGlb
        if (url.includes('eruption_crack')) return pitGlb
        return vineGlb
      },
      recordAssetFailure: () => {},
    })

    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const idT = { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const }
    const ents: D2rVfxBridgeEntity[] = [
      {
        entityKey: 'm:fissure', kind: 'missile', key: 'erruptioncrack1', unitId: 11,
        subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0,
        frame: 0, totalFrames: 25,
        entry: { pack: 'dru', entities: [{ effectId: 'fissure_crack', hardKillOnDestroy: false, transform: idT }] },
      },
      {
        entityKey: 'm:vine', kind: 'missile', key: 'vinebeastwalk1', unitId: 12,
        subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0,
        frame: 0, totalFrames: 25,
        entry: { pack: 'dru', entities: [{ effectId: 'vine_walk', hardKillOnDestroy: false, transform: idT }] },
      },
    ]

    // Frame 1 triggers async mesh fetches for BOTH pit and stencil mask; flush then Frame 2 draws stencil portal pit in ground pass
    vfx.beginFrame()
    vfx.stepAndCollectLights(ents, 1000, cfg, 0, 0, 0, 0)
    vfx.drawGroundPass(0, 0, 1000, '2x')
    await new Promise((r) => setTimeout(r, 15))
    calls.length = 0

    vfx.beginFrame()
    vfx.stepAndCollectLights(ents, 1033, cfg, 0, 0, 0, 0)
    vfx.drawGroundPass(0, 0, 1033, '2x')
    vfx.drawAirPass(0, 0, 1033, '2x')

    // Stencil portal drew in ground pass (mask write with colorMask=false, then EQUAL pit draw) while vine_beast_26f676 was suppressed
    expect(vfx.lastFrameStats.groundDraws).toBe(1)
    expect(vfx.lastFrameStats.airDraws).toBe(0)
    expect(calls.some((c) => c.op === 'enable' && c.args[0] === 0x0b90)).toBe(true)
    expect(calls.some((c) => c.op === 'colorMask' && c.args[0] === false)).toBe(true)
    expect(calls.some((c) => c.op === 'stencilFunc' && c.args[0] === 0x0202 && c.args[1] === 1)).toBe(true)
    vfx.dispose()

    // MissileRange defaults to lifetime in seconds (totalFrames / 25), not feet, and lightsOnly suppresses non-light particles
    const world = new PkfxWorld(PKFX_BUDGET_1X)
    const bridge = new D2rVfxBridge()
    const lightRen: PkfxRendererDecl = {
      type: 5,
      material: 'Diablo_Light',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map([['Light.Color', 1], ['Light.Power', 2], ['LightAttenuation.Range', 3]]),
      props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true },
    }
    lightRen.semanticField[0] = 0
    const meshRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Standard_Mesh',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map(),
      props: { ...DEFAULT_RENDERER_PROPS, enableRendering: true, meshKey: 'holyshield_2f1f22' },
    }
    meshRen.semanticField[0] = 0
    const hsDef: PkfxEffectDef = {
      id: 'hs_and_hurr',
      attributes: [
        { name: 'MissileRange', type: 31, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: true },
      ],
      attribIndexByName: new Map([['MissileRange', 0]]),
      entrySlots: [{ name: '', eventSlotIdx: 0 }],
      eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
      startEventSlots: [0],
      layers: [{
        index: 0, name: 'L0', inEvents: [0], outEvents: [], stageMask: 0, isRibbon: false, isVisible: true,
        fields: [
          { id: 7, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([0, 2, 0, 0]) },
          { id: 8, type: 33, lanes: 3, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([1, 0.9, 0.6, 0]) },
          { id: 9, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([2000, 0, 0, 0]) },
          { id: 10, type: 31, lanes: 1, flags: 4, isConst: true, constI32: new Int32Array(4), constF32: new Float32Array([6, 0, 0, 0]) },
        ],
        attribs: [], inEvent: null, outEventDefs: [], outEventToSlot: new Int16Array(0),
        samplers: [], renderers: [meshRen, lightRen], spawn: null, evolve: null,
        lifeRatioField: -1, invLifeField: -1, flagsField: -1, effectIdField: -1, ribbonIdField: -1, ribbonPrevIdField: -1, onDeathEventIdx: -1,
      }],
    }
    bridge.syncEntities(
      world,
      [
        {
          entityKey: 'm:hurr', kind: 'missile', key: 'hurricaneswoosh', unitId: 21,
          subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 1, vy: 0,
          frame: 0, totalFrames: 22,
          entry: { pack: 'dru', entities: [{ effectId: 'hs_and_hurr', hardKillOnDestroy: false, transform: idT }] },
        },
        {
          entityKey: 'ps:1:101', kind: 'player', key: '101', unitId: 1,
          subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0,
          frame: 0, totalFrames: 25, lightsOnly: true,
          entry: { pack: 'pal', entities: [{ effectId: 'hs_and_hurr', hardKillOnDestroy: true, transform: idT }] },
        },
      ],
      1000,
      () => hsDef,
    )
    expect(world.getInstance('m:hurr#0:hs_and_hurr')!.attrF32[0]).toBeCloseTo(22 / 25, 5)
    world.step(1 / 60)
    const hsParticles: PkfxRenderParticle[] = []
    const hsLights: PkfxLightOutput[] = []
    world.collectRenderables(hsParticles, hsLights)
    // Only m:hurr emitted its 3D mesh; ps:1:101 (lightsOnly) emitted its light but zero duplicate 3D shield meshes
    expect(hsParticles).toHaveLength(1)
    expect(hsLights).toHaveLength(2)
  })

  it('interleaves air VFX before foreground walls and keeps drawGroundPass after shadows/DrawUnder in world-renderer', () => {
    clearWorldRendererTransientState()
    const callOrder: string[] = []
    const renderer = {
      draw: vi.fn((_frame: unknown, _x: number, y: number) => {
        callOrder.push(`sprite:${String(y)}`)
      }),
      begin: vi.fn(),
      flush: vi.fn(),
      end: vi.fn(),
      setLighting: vi.fn(),
      setUnitLight: vi.fn(),
      pixelScale: 1,
      isDisposed: false,
    } as unknown as SpriteRenderer

    const vfxRenderer = {
      beginFrame: vi.fn(),
      stepAndCollectLights: vi.fn(() => []),
      drawDecalPass: vi.fn(() => { callOrder.push('vfx:decal') }),
      drawGroundPass: vi.fn(() => { callOrder.push('vfx:ground') }),
      drawAirPassUpTo: vi.fn((_cx: number, _cy: number, sortY: number, _q: string, cellDepth?: number) => {
        callOrder.push(`vfx:airUpTo(${String(cellDepth)},${String(sortY)})`)
      }),
      drawAirPass: vi.fn(() => { callOrder.push('vfx:airRest') }),
      compositeBloom: vi.fn(),
    } as unknown as D2rVfxRenderer

    const svc = {
      isActive: () => true,
      getConfig: () => ({ enabled: true, qualityPreset: 'auto' as const, bloomEnabled: true, lightsEnabled: false }),
      resolveCatalogEntry: () => null,
      resolveTimelineEntry: () => null,
      hasActiveVisualEffect: () => true,
      getVfxRenderer: () => vfxRenderer,
    } as unknown as D2rVfxService

    const standingUnit: SceneUnitDrawable = {
      drawableKind: 'unit', unitKind: 'player', id: 1, unitId: 1, classId: 3, token: 'PA',
      mode: 1, direction: 0, frame: 0, subX: 5, subY: 5, worldX: 0, worldY: 80, sortY: 80,
      blendMode: 'normal', lifePct: 128, name: undefined, isHovered: false, isCorpse: false, tintColor: null, overlays: [],
    }
    const fallingMeteor: SceneMissileDrawable = {
      drawableKind: 'missile', unitId: 55, missileClassId: 100, missileKey: 'meteor', celFile: 'Meteor',
      direction: 0, dir64: 0, frame: 0, subX: 5, subY: 5, pathSubX: 5, pathSubY: 5,
      worldX: 20, worldY: -120, altitude: 40, sortY: 80, blendMode: 'additive', trans: 1,
      lightRadius: 4, lightColor: [255, 160, 40],
    }
    let capturedMeteor: D2rVfxBridgeEntity | undefined
    const meteorEntry: D2rVfxCatalogEntry = {
      pack: 'sor',
      entities: [{ effectId: 'fx_meteor', hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    ;(vfxRenderer.stepAndCollectLights as ReturnType<typeof vi.fn>).mockImplementation((ents: readonly D2rVfxBridgeEntity[]) => {
      capturedMeteor = ents.find((e) => e.entityKey === 'm:55')
      return []
    })
    ;(svc as unknown as { resolveCatalogEntry: (k: string, key: string) => D2rVfxCatalogEntry | null }).resolveCatalogEntry = (k, key) =>
      k === 'missile' && key === 'meteor' ? meteorEntry : null
    const wallBehind = { cellX: 0, cellY: 1, worldX: 0, worldY: 40, sortY: 40, act: 1, library: 0, tile: 0, type: 1, placement: { page: 0, x: 0, y: 0, width: 16, height: 16 } }
    const wallInFront = { cellX: 2, cellY: 2, worldX: 0, worldY: 160, sortY: 160, act: 1, library: 0, tile: 0, type: 1, placement: { page: 0, x: 0, y: 0, width: 16, height: 16 } }
    const shadowQuad = { cellX: 1, cellY: 1, worldX: 0, worldY: 80, sortY: 80, act: 1, library: 0, tile: 0, placement: { page: 0, x: 0, y: 0, width: 16, height: 16 } }

    renderSceneSourceFrame({
      renderer,
      d2rVfxService: svc,
      tileGpuCache: { ensureActPalette: vi.fn(), getPageHandle: () => ({ texture: {}, width: 64, height: 64 }) },
      nowMs: 1000,
      source: {
        getLevelView: () => ({ isoOriginX: 0, isoOriginY: 0 }),
        buildFrameSnapshot: () => ({
          tick: 0,
          worldReady: true,
          actId: 1,
          levelId: 1,
          viewportProfile: { width: 800, height: 600 },
          playerWorld: { x: 0, y: 80 },
          playerSubTile: { x: 5, y: 5 },
          playerLocalSubTile: { x: 5, y: 5 },
          cameraTopLeft: { x: -400, y: -220 },
          floorQuads: [],
          shadowQuads: [shadowQuad],
          lowerWallQuads: [],
          upperWallQuads: [wallBehind, wallInFront],
          roofQuads: [],
          entities: {
            unitDrawables: [standingUnit],
            missileDrawables: [fallingMeteor],
            overlayDrawables: [],
            sortedDrawables: [standingUnit, fallingMeteor],
            pointLights: [],
            lightEmitters: [],
          },
        }),
      },
    } as unknown as SceneSourceRenderContext)

    // Falling Meteor preserves visual screen Y (worldY - altitude = -120 - 40 = -160) while grounding worldY at landing sortY=80
    expect(capturedMeteor).toBeDefined()
    expect(capturedMeteor!.worldY).toBe(80)
    expect(capturedMeteor!.worldY - capturedMeteor!.altitude).toBe(-160)

    // Exact order: decal -> shadow -> ground -> airUpTo(wallBehind) -> wallBehind -> airUpTo(player) -> airUpTo(wallInFront) -> wallInFront -> airRest
    const decalIdx = callOrder.indexOf('vfx:decal')
    const shadowIdx = callOrder.indexOf('sprite:80')
    const groundIdx = callOrder.indexOf('vfx:ground')
    const wallBehindAirIdx = callOrder.indexOf('vfx:airUpTo(1,40)')
    const wallBehindIdx = callOrder.indexOf('sprite:40')
    const playerAirIdx = callOrder.indexOf('vfx:airUpTo(2,80)')
    const wallFrontAirIdx = callOrder.indexOf('vfx:airUpTo(4,160)')
    const wallFrontIdx = callOrder.indexOf('sprite:160')
    const airRestIdx = callOrder.indexOf('vfx:airRest')

    expect(decalIdx).toBeGreaterThan(-1)
    expect(decalIdx).toBeLessThan(shadowIdx)
    expect(shadowIdx).toBeLessThan(groundIdx)
    expect(groundIdx).toBeLessThan(wallBehindAirIdx)
    expect(wallBehindAirIdx).toBeLessThan(wallBehindIdx)
    expect(wallBehindIdx).toBeLessThan(playerAirIdx)
    expect(playerAirIdx).toBeLessThan(wallFrontAirIdx)
    expect(wallFrontAirIdx).toBeLessThan(wallFrontIdx)
    expect(wallFrontIdx).toBeLessThan(airRestIdx)
  })

  it('prevents empty zero-layer effects from hiding vanilla sprites via D2rVfxService.hasActiveVisualEffect', async () => {
    const emptyDef: PkfxEffectDef = {
      id: 'vfx_dummy_suppress2doverlay_8a0e4f',
      attributes: [], attribIndexByName: new Map(), entrySlots: [], eventSlots: [], layers: [], startEventSlots: [],
    }
    const svc = new D2rVfxService()
    // Directly exercise hasActiveVisualEffect against empty vs hideVanillaOnly entries
    const dummyEntry: D2rVfxCatalogEntry = {
      pack: 'act2',
      entities: [{ effectId: emptyDef.id, hardKillOnDestroy: false, transform: { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } }],
    }
    expect(svc.hasActiveVisualEffect(dummyEntry)).toBe(false)
    expect(svc.hasActiveVisualEffect({ ...dummyEntry, hideVanillaOnly: true })).toBe(true)
  })

  const VFX_ROOT = resolve(process.cwd(), 'public/d2r-vfx')
  const HAS_BAKED =
    existsSync(resolve(VFX_ROOT, 'catalog.json')) &&
    existsSync(resolve(VFX_ROOT, 'packs/pal.pvfx')) &&
    existsSync(resolve(VFX_ROOT, 'packs/sor.pvfx')) &&
    existsSync(resolve(VFX_ROOT, 'packs/ama.pvfx'))

  it.skipIf(!HAS_BAKED)('keeps trails behind heads on baked projectiles (holybolt, lightningfury, poisonnova, frostnova, fireball, magicarrow)', () => {
    const cat = JSON.parse(readFileSync(resolve(VFX_ROOT, 'catalog.json'), 'utf8'))
    const packs = new Map<string, ReturnType<typeof parsePvfxPack>>()
    for (const g of ['pal', 'sor', 'ama', 'nec', 'common']) {
      const m = JSON.parse(readFileSync(resolve(VFX_ROOT, `packs/${g}.json`), 'utf8'))
      packs.set(g, parsePvfxPack(new Uint8Array(readFileSync(resolve(VFX_ROOT, m.pvfxFile)))))
    }
    const resolveDef = (pack: string, id: string) => packs.get(pack)?.get(id) ?? null
    const view = computePkfxViewFrame(0, 0)
    for (const key of ['holybolt', 'lightningfury', 'poisonnova', 'frostnova', 'fireball', 'magicarrow']) {
      const entry = cat.missiles[key] as D2rVfxCatalogEntry
      const w = new PkfxWorld()
      const b = new D2rVfxBridge()
      const ps: PkfxRenderParticle[] = []
      const ls: PkfxLightOutput[] = []
      let sumDx = 0
      let cnt = 0
      for (let f = 0; f < 13; f += 1) {
        const sx = 10 + f * 0.5
        const ent: D2rVfxBridgeEntity = {
          entityKey: 'm:1', kind: 'missile', key, unitId: 1,
          subX: sx, subY: 10, worldX: (sx - 10) * 16, worldY: (sx + 10) * 8,
          altitude: 0, direction: 0, dir64: 56, vx: 0.5, vy: 0, frame: f, totalFrames: 25, entry,
        }
        b.syncEntities(w, [ent], 1000 + f * 33, resolveDef, view)
        w.step(1 / 30, view)
        w.collectRenderables(ps, ls)
        if (f === 12) {
          const [hx] = worldPxToPkfx(ent.worldX, ent.worldY, 0)
          for (const p of ps) {
            sumDx += p.x - hx
            cnt += 1
          }
        }
      }
      expect(cnt, `${key} should emit particles`).toBeGreaterThan(0)
      expect(sumDx / cnt, `${key} centroid must trail behind head`).toBeLessThanOrEqual(0.5)
    }
  })

  it.skipIf(!HAS_BAKED)('rolls moltenboulder forward (+X side axis) and gives hurricaneswoosh visible alpha with seconds-based MissileRange', () => {
    const druMeta = JSON.parse(readFileSync(resolve(VFX_ROOT, 'packs/dru.json'), 'utf8'))
    const druPack = parsePvfxPack(new Uint8Array(readFileSync(resolve(VFX_ROOT, druMeta.pvfxFile))))
    const cat = JSON.parse(readFileSync(resolve(VFX_ROOT, 'catalog.json'), 'utf8'))
    const resolveDef = (_pack: string, id: string) => druPack.get(id) ?? null

    // 1. Molten Boulder moving +Z must roll forward (world-space omega around +X -> top velocity +Z > 0)
    const mbDef = druPack.get('vfx_expansion_molten_boulder_roll_14b0d0')!
    const wMb = new PkfxWorld()
    const instMb = wMb.spawnEffect(
      'mb',
      mbDef,
      { px: 0, py: 1.5, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 },
      false,
      1,
    )!
    let prevQ: readonly [number, number, number, number] | null = null
    let omegaXSum = 0
    let omegaSamples = 0
    for (let s = 1; s <= 12; s += 1) {
      instMb.curTransform = { ...instMb.curTransform, pz: s * 0.6 }
      wMb.step(1 / 30)
      const ps: PkfxRenderParticle[] = []
      const ls: PkfxLightOutput[] = []
      wMb.collectRenderables(ps, ls)
      const rock = ps.find((p) => p.renderer.props.meshKey === 'moltenboulder_07e286')
      if (rock) {
        const curQ: readonly [number, number, number, number] = [rock.qx, rock.qy, rock.qz, rock.qw]
        if (prevQ !== null) {
          const [ax, ay, az, aw] = curQ
          const [bx, by, bz, bw] = [-prevQ[0], -prevQ[1], -prevQ[2], prevQ[3]]
          const dx = aw * bx + ax * bw + ay * bz - az * by
          const dw = aw * bw - ax * bx - ay * by - az * bz
          const sign = dw < 0 ? -1 : 1
          omegaXSum += 2 * dx * sign * 30
          omegaSamples += 1
        }
        prevQ = curQ
      }
    }
    expect(omegaSamples).toBeGreaterThan(0)
    expect(omegaXSum / omegaSamples).toBeGreaterThan(5)

    // 2. Hurricane Swoosh with totalFrames=22 (MissileRange=0.88s) must reach clearly visible ribbon alpha (> 0.2)
    // (vfx_hurricane_swoosh uses EventRandPick across gusts/ribbons/dust, so step 6 orbiting instances like live Hurricane)
    const hurrEntry = cat.missiles.hurricaneswoosh as D2rVfxCatalogEntry
    const wH = new PkfxWorld()
    const bH = new D2rVfxBridge()
    let maxSwooshAlpha = 0
    for (let f = 0; f < 18; f += 1) {
      const ents: D2rVfxBridgeEntity[] = []
      for (let k = 1; k <= 6; k += 1) {
        const ang = f * 0.25 + k
        const sx = Math.cos(ang) * 4
        const sy = Math.sin(ang) * 4
        ents.push({
          entityKey: `m:h${String(k)}`, kind: 'missile', key: 'hurricaneswoosh', unitId: k,
          subX: sx, subY: sy, worldX: (sx - sy) * 16, worldY: (sx + sy) * 8,
          altitude: 0, direction: 0, dir64: 0, vx: -Math.sin(ang), vy: Math.cos(ang),
          frame: f, totalFrames: 22, missileRangeSec: 22 / 25, entry: hurrEntry,
        })
      }
      bH.syncEntities(wH, ents, 1000 + f * 40, resolveDef)
      wH.step(1 / 25)
      const ps: PkfxRenderParticle[] = []
      const ls: PkfxLightOutput[] = []
      wH.collectRenderables(ps, ls)
      for (const p of ps) {
        if (p.renderer.type === 1 && p.a > maxSwooshAlpha) maxSwooshAlpha = p.a
      }
    }
    expect(maxSwooshAlpha).toBeGreaterThan(0.2)
  })
})
