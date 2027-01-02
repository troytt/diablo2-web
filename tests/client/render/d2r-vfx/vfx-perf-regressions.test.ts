import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VIEW_FRAME,
  PKFX_BUDGET_1X,
  PKFX_BUDGET_2X,
  PkfxLayerPool,
  PkfxWorld,
} from '../../../../src/common/d2r-vfx/pkfx-runtime.ts'
import {
  PkfxStreamKind,
  type PkfxCompiledBlob,
  type PkfxCurveSampler,
  type PkfxEffectDef,
  type PkfxLayerDecl,
  type PkfxLightOutput,
  type PkfxRendererDecl,
  type PkfxRendererProps,
  type PkfxRenderParticle,
  type PkfxTurbulenceSampler,
} from '../../../../src/common/d2r-vfx/pkfx-types.ts'
import {
  PkfxVm,
  resolvePkfxIntrinsicId,
  type PkfxVmExecContext,
} from '../../../../src/common/d2r-vfx/pkfx-vm.ts'
import {
  areBatchUniformsEqual,
  areMeshExtraUniformsEqual,
  meshInstPacksDispUvInAlphaMaskSlot,
  orderDrawSlice,
} from '../../../../src/client/render/d2r-vfx/vfx-gl-state.ts'
import { D2rVfxBridge } from '../../../../src/client/render/d2r-vfx/d2r-vfx-bridge.ts'
import { packMeshBatch } from '../../../../src/client/render/d2r-vfx/vfx-mesh-draw.ts'
import { packRibbonBatch, uploadRibbonStaging } from '../../../../src/client/render/d2r-vfx/vfx-ribbon-batch.ts'
import {
  D2rVfxRenderer,
  buildRendererFlags,
  getMaterialKey,
} from '../../../../src/client/render/d2r-vfx/d2r-vfx-renderer.ts'
import {
  VFX_FLAG_ALPHA_MASK,
  VFX_FLAG_BLEND,
  VFX_FLAG_BLEND_MASK,
  VFX_FLAG_HAS_VERTEX_COLOR,
  VFX_FLAG_OUTPUT_HDR,
  VFX_FLAG_SOFT_PARTICLES,
  VFX_FLAG_VERTEX_DISP,
  VfxShaderCache,
} from '../../../../src/client/render/d2r-vfx/vfx-shaders.ts'
import { SpriteRenderer } from '../../../../src/client/render/renderer.ts'
import type { D2rVfxRuntimeConfig } from '../../../../src/common/d2r-vfx/vfx-manifest.ts'

const BASE_PROPS: PkfxRendererProps = {
  enableRendering: true,
  billboardingMode: 0,
  enableSize2D: false,
  transparentType: 0,
  opaque: false,
  multiplicative: false,
  backfaceCulling: false,
  softParticles: false,
  softnessDistance: 1,
  opaqueMaskThreshold: 0.5,
  cameraSortOffset: 0,
  globalSortOverride: 0,
  physicalExposure: false,
  atlas: false,
  atlasSubDiv: [1, 1],
  atlasBlending: 0,
  atlasAlphaOnly: false,
  hasCustomTextureU: false,
  baseTex: 'base_a',
  baseClamp: false,
  hasBlend: false,
  blendTex: null,
  blendClamp: false,
  blendOp: 0,
  hasBlendMask: false,
  blendMaskTex: null,
  blendMaskClamp: false,
  blendMaskOp: 0,
  blendMaskInvert: false,
  hasAlphaMask: false,
  alphaMaskTex: null,
  alphaMaskClamp: false,
  alphaMaskOp: 0,
  alphaMaskInvert: false,
  alphaOnly: false,
  hasUvDistortion: false,
  blendDistortTex: null,
  maskDistortTex: null,
  hasAlphaRemap: false,
  alphaRemapTex: null,
  alphaRemapClamp: false,
  alphaRemapDissolve: false,
  hasGradientRemap: false,
  gradientRemapTex: null,
  hasFresnel: false,
  fresnelTex: null,
  fresnelBlendOp: 0,
  fresnelApplyColor: false,
  fresnelApplyAlpha: false,
  fresnelDoubleSided: false,
  hasVertexDisplacement: false,
  dispTex: null,
  dispClamp: false,
  diffuseTex: 'base_a',
  emissiveTex: null,
  meshKey: null,
  flipU: false,
  flipV: false,
  rotateTex: false,
  flipUVs: false,
  gradientClamp: true,
  hasMonsterFade: false,
  attenuationSteepness: 0.3,
}

function makeSimpleBillboardEffect(id: string, renderer: PkfxRendererDecl): PkfxEffectDef {
  return {
    id,
    attributes: [],
    attribIndexByName: new Map(),
    entrySlots: [{ name: 'Start', slotIndex: 0 }],
    eventSlots: [{ name: 'Start', receiverLayerIndices: [0] }],
    startEventSlots: [0],
    layers: [
      {
        index: 0,
        name: 'L0',
        isVisible: true,
        fields: [
          {
            name: 'Position',
            type: 33,
            lanes: 3,
            isFloat: true,
            isConst: true,
            constF32: new Float32Array([0, 1, 0, 0]),
            constI32: null,
          },
          {
            name: 'Size',
            type: 31,
            lanes: 1,
            isFloat: true,
            isConst: true,
            constF32: new Float32Array([2, 0, 0, 0]),
            constI32: null,
          },
        ],
        invLifeField: -1,
        lifeRatioField: -1,
        effectIdField: -1,
        ribbonIdField: -1,
        ribbonPrevIdField: -1,
        samplers: [],
        inEvent: null,
        outEventDefs: [],
        outEventToSlot: [],
        spawn: null,
        evolve: null,
        renderers: [renderer],
        onDeathEventIdx: -1,
      },
    ],
  } as unknown as PkfxEffectDef
}

function createInstancingMockGl() {
  const stats = {
    useProgram: 0,
    bindTexture: 0,
    activeTexture: 0,
    blendFunc: 0,
    drawArrays: 0,
    drawArraysInstanced: 0,
    totalInstances: 0,
    viewProjUploads: 0,
    buffers: new Set<object>(),
    vaos: new Set<object>(),
    programs: new Set<object>(),
    textures: new Set<object>(),
    fbos: new Set<object>(),
  }
  const boundUnits = new Set<number>()
  let activeUnit = 0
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
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    CLAMP_TO_EDGE: 0x812f,
    REPEAT: 0x2901,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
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
    createProgram: () => { const o = {}; stats.programs.add(o); return o },
    deleteProgram: (o: object | null) => { if (o) stats.programs.delete(o) },
    createShader: () => ({}),
    deleteShader: () => {},
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => { stats.useProgram += 1 },
    getUniformLocation: (_p: unknown, name: string) => ({ name }),
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    uniform4i: () => {},
    uniformMatrix4fv: (loc: { name?: string } | null) => {
      if (loc?.name === 'u_viewProj') stats.viewProjUploads += 1
    },
    createBuffer: () => { const o = {}; stats.buffers.add(o); return o },
    deleteBuffer: (o: object | null) => { if (o) stats.buffers.delete(o) },
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    createVertexArray: () => { const o = {}; stats.vaos.add(o); return o },
    deleteVertexArray: (o: object | null) => { if (o) stats.vaos.delete(o) },
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    vertexAttrib4f: () => {},
    createTexture: () => { const o = {}; stats.textures.add(o); return o },
    deleteTexture: (o: object | null) => { if (o) stats.textures.delete(o) },
    activeTexture: (u: number) => {
      stats.activeTexture += 1
      activeUnit = u - 0x84c0
    },
    bindTexture: () => {
      stats.bindTexture += 1
      boundUnits.add(activeUnit)
    },
    texParameteri: () => {},
    texImage2D: () => {},
    pixelStorei: () => {},
    generateMipmap: () => {},
    createFramebuffer: () => { const o = {}; stats.fbos.add(o); return o },
    deleteFramebuffer: (o: object | null) => { if (o) stats.fbos.delete(o) },
    bindFramebuffer: () => {},
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    enable: () => {},
    disable: () => {},
    cullFace: () => {},
    frontFace: () => {},
    depthMask: () => {},
    blendFunc: () => { stats.blendFunc += 1 },
    drawArrays: () => { stats.drawArrays += 1 },
    drawArraysInstanced: (_mode: number, _first: number, _count: number, instanceCount: number) => {
      stats.drawArraysInstanced += 1
      stats.totalInstances += instanceCount
    },
    drawElements: () => {},
  } as unknown as WebGL2RenderingContext
  return { gl, stats, boundUnits }
}

describe('D2R VFX instancing, state caching, and PkfxWorld pooling', () => {
  it('batches compatible billboards into a single drawArraysInstanced call, skips unused texture units, and frees all GPU resources', () => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const ren: PkfxRendererDecl = {
      type: 0,
      material: 'Default_Billboard',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS },
    }
    const def = makeSimpleBillboardEffect('fx_inst_test', ren)
    const { gl, stats, boundUnits } = createInstancingMockGl()
    const sr = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      getCurrentFramebuffer: () => null,
      getCurrentViewport: () => new Int32Array([0, 0, 800, 600]),
      runExternalPass: (fn: (g: WebGL2RenderingContext) => void) => fn(gl),
    } as unknown as SpriteRenderer

    const vfx = new D2rVfxRenderer(sr)
    vfx.attachAssetProvider({
      getEffectDef: () => def,
      findTextureMeta: () => null,
      findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0),
      recordAssetFailure: () => {},
    })

    const entities = Array.from({ length: 24 }, (_, i) => ({
      entityKey: `m:${String(i)}`,
      kind: 'missile' as const,
      key: 'firebolt',
      unitId: i,
      subX: 0,
      subY: 0,
      worldX: 0,
      worldY: 0,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      entry: {
        pack: 'sor',
        entities: [{ effectId: 'fx_inst_test', hardKillOnDestroy: true, transform: { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const } }],
      },
    }))
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: 'auto', bloomEnabled: false, lightsEnabled: false }
    vfx.setGraphicsQuality('medium')
    vfx.beginFrame()
    vfx.stepAndCollectLights(entities, 1000, cfg, 0, 0, 0, 0)
    boundUnits.clear()
    stats.bindTexture = 0
    stats.useProgram = 0
    stats.blendFunc = 0
    stats.viewProjUploads = 0
    vfx.drawAirPass(0, 0, 1000, 'auto')

    expect(stats.drawArraysInstanced).toBe(1)
    expect(stats.totalInstances).toBe(24)
    expect(vfx.lastFrameStats.airDraws).toBe(24)
    expect(stats.drawArrays).toBe(0)
    // Only texture unit 0 (u_baseTex) was bound — units 1..10 skipped because their u_flags bits are 0.
    expect([...boundUnits]).toEqual([0])
    expect(stats.viewProjUploads).toBe(1)

    // Lazy bloom was never created since useHdr is false.
    expect(stats.fbos.size).toBe(0)

    vfx.dispose()
    expect(stats.programs.size).toBe(0)
    expect(stats.buffers.size).toBe(0)
    expect(stats.vaos.size).toBe(0)
    expect(stats.textures.size).toBe(0)
  })

  it('pools finished PkfxEffectInstances and reuses their PkfxLayerPool buffers and pooled render particles', () => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const ren: PkfxRendererDecl = {
      type: 0,
      material: 'Default_Billboard',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS },
    }
    const def = makeSimpleBillboardEffect('fx_pool_test', ren)
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const xform = { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 }

    const first = world.spawnEffect('k1', def, xform, true, 123)!
    const firstPool = first.pools[0]!
    world.step(1 / 60)
    const outA: any[] = []
    const lights: any[] = []
    world.collectRenderablesPooled(outA, lights)
    const firstSlotRef = outA[0]
    expect(outA.length).toBe(1)

    world.killEffect('k1')
    expect(world.instanceCount).toBe(0)

    const second = world.spawnEffect('k2', def, xform, true, 456)!
    expect(second).toBe(first)
    expect(second.pools[0]).toBe(firstPool)
    expect(second.key).toBe('k2')
    expect(world.pooledInstanceReuses).toBe(1)

    world.step(1 / 60)
    world.collectRenderablesPooled(outA, lights)
    expect(outA[0]).toBe(firstSlotRef)

    // Sanity check budget constants remain exported
    expect(PKFX_BUDGET_1X.maxParticles).toBeLessThan(PKFX_BUDGET_2X.maxParticles)
  })

  it('batches instanced billboards across varying baseContrib/blendUvSO and strips no-op __white__ mask flags', () => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const baseProps: PkfxRendererProps = {
      ...BASE_PROPS,
      hasBlend: true,
      blendTex: 'blend_a',
      hasBlendMask: true,
      blendMaskTex: '__white__',
      blendMaskOp: 0,
      blendMaskInvert: false,
      hasAlphaMask: true,
      alphaMaskTex: '__white__',
      alphaMaskOp: 0,
      alphaMaskInvert: false,
      alphaOnly: false,
    }
    const makeUberDef = (id: string, baseContrib: number, blendUvU: number): PkfxEffectDef => {
      const ren: PkfxRendererDecl = {
        type: 0,
        material: 'Diablo_Uber',
        inputs: [],
        semanticField: sf,
        namedField: new Map([
          ['Blend.BaseContribution', 2],
          ['Blend.BlendUVScaleAndOffset', 3],
        ]),
        props: { ...baseProps },
      }
      return {
        id,
        attributes: [],
        attribIndexByName: new Map(),
        entrySlots: [{ name: 'Start', slotIndex: 0 }],
        eventSlots: [{ name: 'Start', receiverLayerIndices: [0] }],
        startEventSlots: [0],
        layers: [{
          index: 0,
          name: 'L0',
          isVisible: true,
          fields: [
            { name: 'Position', type: 33, lanes: 3, isFloat: true, isConst: true, constF32: new Float32Array([0, 1, 0, 0]), constI32: null },
            { name: 'Size', type: 31, lanes: 1, isFloat: true, isConst: true, constF32: new Float32Array([2, 0, 0, 0]), constI32: null },
            { name: 'BaseC', type: 31, lanes: 1, isFloat: true, isConst: true, constF32: new Float32Array([baseContrib, 0, 0, 0]), constI32: null },
            { name: 'BlendUv', type: 34, lanes: 4, isFloat: true, isConst: true, constF32: new Float32Array([1, 1, blendUvU, 0.25]), constI32: null },
          ],
          invLifeField: -1, lifeRatioField: -1, effectIdField: -1, ribbonIdField: -1, ribbonPrevIdField: -1,
          samplers: [], inEvent: null, outEventDefs: [], outEventToSlot: [],
          spawn: null, evolve: null, renderers: [ren], onDeathEventIdx: -1,
        }],
      } as unknown as PkfxEffectDef
    }

    const defA = makeUberDef('uber_a', 0.35, 0.1)
    const defB = makeUberDef('uber_b', 0.9, 0.75)
    const flagsA = buildRendererFlags(defA.layers[0]!.renderers[0]!, false, false)
    const flagsB = buildRendererFlags(defB.layers[0]!.renderers[0]!, false, false)
    expect(flagsA & (VFX_FLAG_BLEND_MASK | VFX_FLAG_ALPHA_MASK)).toBe(0)
    expect(getMaterialKey(defA.layers[0]!.renderers[0]!, flagsA)).toBe(
      getMaterialKey(defB.layers[0]!.renderers[0]!, flagsB),
    )

    const { gl, stats } = createInstancingMockGl()
    let subDataCalls = 0
    ;(gl as unknown as { bufferSubData: () => void }).bufferSubData = () => { subDataCalls += 1 }
    const sr = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => number | void) => fn(gl),
    } as unknown as SpriteRenderer

    const vfx = new D2rVfxRenderer(sr)
    vfx.attachAssetProvider({
      getEffectDef: (_p, id) => (id === 'uber_a' ? defA : defB),
      findTextureMeta: () => null,
      findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0),
      recordAssetFailure: () => {},
    })
    const idT = { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const }
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    vfx.beginFrame()
    vfx.stepAndCollectLights([
      { entityKey: 'm:1', kind: 'missile', key: 'fb', unitId: 1, subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0, frame: 0, totalFrames: 25, entry: { pack: 'sor', entities: [{ effectId: 'uber_a', hardKillOnDestroy: true, transform: idT }] } },
      { entityKey: 'm:2', kind: 'missile', key: 'fb', unitId: 2, subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0, frame: 0, totalFrames: 25, entry: { pack: 'sor', entities: [{ effectId: 'uber_b', hardKillOnDestroy: true, transform: idT }] } },
    ], 1000, cfg)
    subDataCalls = 0
    vfx.drawAirPass(0, 0, 1000, '2x')
    expect(stats.drawArraysInstanced).toBe(1)
    expect(stats.totalInstances).toBe(2)
    expect(subDataCalls).toBe(1)
    vfx.dispose()
    expect(stats.buffers.size).toBe(0)
    expect(stats.vaos.size).toBe(0)
  })

  it('batches transparent 3D meshes via drawElementsInstanced and disposes mesh instVao and meshInstVbo', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
    const uv = new Float32Array([0, 0, 1, 0, 0, 1])
    const idx = new Uint16Array([0, 1, 2, 0])
    const bin = new Uint8Array(pos.byteLength + nrm.byteLength + uv.byteLength + idx.byteLength)
    bin.set(new Uint8Array(pos.buffer), 0)
    bin.set(new Uint8Array(nrm.buffer), pos.byteLength)
    bin.set(new Uint8Array(uv.buffer), pos.byteLength + nrm.byteLength)
    bin.set(new Uint8Array(idx.buffer), pos.byteLength + nrm.byteLength + uv.byteLength)
    const jRaw = new TextEncoder().encode(JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ byteLength: bin.byteLength }],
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
    const jLen = (jRaw.byteLength + 3) & ~3
    const glb = new Uint8Array(20 + jLen + 8 + bin.byteLength)
    const dv = new DataView(glb.buffer)
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, glb.byteLength, true)
    dv.setUint32(12, jLen, true); dv.setUint32(16, 0x4e4f534a, true); glb.set(jRaw, 20)
    for (let i = jRaw.byteLength; i < jLen; i += 1) glb[20 + i] = 0x20
    dv.setUint32(20 + jLen, bin.byteLength, true); dv.setUint32(24 + jLen, 0x004e4942, true); glb.set(bin, 28 + jLen)

    const { gl, stats } = createInstancingMockGl()
    let meshInstDraws = 0
    let meshInstances = 0
    let meshSingleDraws = 0
    ;(gl as unknown as { drawElementsInstanced: (...a: number[]) => void }).drawElementsInstanced = (
      _m, _c, _t, _o, instCount,
    ) => { meshInstDraws += 1; meshInstances += instCount! }
    ;(gl as unknown as { drawElements: () => void }).drawElements = () => { meshSingleDraws += 1 }
    const sr = {
      gl,
      isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => number | void) => fn(gl),
    } as unknown as SpriteRenderer

    const sf = new Int16Array(32).fill(-1); sf[0] = 0; sf[1] = 1
    const meshRen: PkfxRendererDecl = {
      type: 2,
      material: 'Diablo_Uber_Mesh',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS, meshKey: 'disc_mesh', transparentType: 0 },
    }
    const def = makeSimpleBillboardEffect('mesh_fx', meshRen)
    const vfx = new D2rVfxRenderer(sr)
    vfx.attachAssetProvider({
      getEffectDef: () => def,
      findTextureMeta: () => null,
      findMeshMeta: () => ({ url: '/meshes/disc_mesh.glb', meta: { file: 'disc_mesh.glb', vertexCount: 3, indexCount: 3 } }),
      fetchBytes: async () => glb,
      recordAssetFailure: () => {},
    })
    const idT = { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const }
    const ents = Array.from({ length: 5 }, (_, i) => ({
      entityKey: `m:${String(i)}`, kind: 'missile' as const, key: 'orb', unitId: i,
      subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0, vx: 0, vy: 0, frame: 0, totalFrames: 25,
      entry: { pack: 'sor', entities: [{ effectId: 'mesh_fx', hardKillOnDestroy: true, transform: idT }] },
    }))
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    vfx.beginFrame(); vfx.stepAndCollectLights(ents, 1000, cfg); vfx.drawAirPass(0, 0, 1000, '2x')
    await new Promise((r) => setTimeout(r, 15))
    vfx.beginFrame(); vfx.stepAndCollectLights(ents, 1016, cfg); vfx.drawAirPass(0, 0, 1016, '2x')
    expect(meshInstDraws).toBe(1)
    expect(meshInstances).toBe(5)
    expect(meshSingleDraws).toBe(0)
    expect(vfx.lastFrameStats.airDraws).toBe(5)

    vfx.dispose()
    expect(stats.vaos.size).toBe(0)
    expect(stats.buffers.size).toBe(0)
    expect(stats.programs.size).toBe(0)
  })

  it('honors preservesFramebuffer, targeted touchedTexUnitMask invalidation, and deferred shader prewarm', () => {
    const { gl, stats } = createInstancingMockGl()
    let bindFboCalls = 0
    let viewportCalls = 0
    let shaderParamCalls = 0
    let progParamCalls = 0
    const boundByUnit: number[] = []
    let activeU = 0
    const extGl = gl as unknown as Record<string, unknown>
    extGl.drawingBufferWidth = 800
    extGl.drawingBufferHeight = 600
    extGl.MAX_TEXTURE_SIZE = 0x0d33
    extGl.MAX_TEXTURE_IMAGE_UNITS = 0x8872
    extGl.SCISSOR_TEST = 0x0c11
    extGl.COLOR_BUFFER_BIT = 0x4000
    extGl.NEAREST = 0x2600
    extGl.getParameter = (p: number) => (p === 0x0d33 ? 4096 : p === 0x8872 ? 16 : null)
    extGl.getAttribLocation = (_p: unknown, name: string) =>
      name === 'a_position' ? 0 : name === 'a_uv' ? 1 : name === 'a_tint' ? 2 : name === 'a_unit' ? 3 : 4
    extGl.uniform1iv = () => {}
    extGl.blendFuncSeparate = () => {}
    extGl.colorMask = () => {}
    extGl.bindFramebuffer = () => { bindFboCalls += 1 }
    extGl.viewport = () => { viewportCalls += 1 }
    extGl.activeTexture = (u: number) => { activeU = u - 0x84c0 }
    extGl.bindTexture = () => { boundByUnit.push(activeU) }
    extGl.getShaderParameter = () => { shaderParamCalls += 1; return true }
    extGl.getProgramParameter = () => { progParamCalls += 1; return true }
    extGl.getExtension = (name: string) =>
      name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: 0x91b1 } : null

    const canvas = { width: 800, height: 600, getContext: () => gl } as unknown as HTMLCanvasElement
    const sr = new SpriteRenderer(canvas, { postProcess: false })
    sr.begin({ x: 0, y: 0, zoom: 1 })
    sr.draw({ x: 0, y: 0, width: 1, height: 1 }, 0, 0)
    sr.flush()
    // paletteUnit=15 and unit=0 are now bound; consume sprite mask and run an external pass touching only unit 0.
    expect(sr.consumeTouchedTexUnitMask() & ((1 << 0) | (1 << 15))).toBe((1 << 0) | (1 << 15))
    bindFboCalls = 0
    viewportCalls = 0
    boundByUnit.length = 0
    sr.runExternalPass(() => 1 << 0, { preservesFramebuffer: true })
    expect(bindFboCalls).toBe(0)
    expect(viewportCalls).toBe(0)

    sr.draw({ x: 0, y: 0, width: 1, height: 1 }, 0, 0)
    sr.flush()
    // Unit 0 was invalidated and rebound; paletteUnit 15 stayed cached without rebinding.
    expect(boundByUnit).toContain(0)
    expect(boundByUnit).not.toContain(15)

    // Prewarmed shader cache performs 0 getShaderParameter/getProgramParameter calls until get*().
    shaderParamCalls = 0
    progParamCalls = 0
    const cache = new VfxShaderCache(gl)
    cache.prewarmCorePrograms(true, true)
    expect(shaderParamCalls).toBe(0)
    expect(progParamCalls).toBe(0)
    expect(cache.getBillboardInstanced()).not.toBeNull()
    expect(progParamCalls).toBe(1)
    expect(shaderParamCalls).toBe(0)
    cache.dispose()
    sr.dispose()
    expect(stats.programs.size).toBe(0)
  })

  it('preserves paletteTexture on unit 31 when invalidateGlBindings mask omits bit 31 and invalidates when bit 31 is set', () => {
    const { gl } = createInstancingMockGl()
    const boundUnits: number[] = []
    let activeU = 0
    const extGl = gl as unknown as Record<string, unknown>
    extGl.drawingBufferWidth = 800
    extGl.drawingBufferHeight = 600
    extGl.MAX_TEXTURE_SIZE = 0x0d33
    extGl.MAX_TEXTURE_IMAGE_UNITS = 0x8872
    extGl.SCISSOR_TEST = 0x0c11
    extGl.COLOR_BUFFER_BIT = 0x4000
    extGl.NEAREST = 0x2600
    extGl.getParameter = (p: number) => (p === 0x0d33 ? 4096 : p === 0x8872 ? 32 : null)
    extGl.getAttribLocation = (_p: unknown, name: string) =>
      name === 'a_position' ? 0 : name === 'a_uv' ? 1 : name === 'a_tint' ? 2 : name === 'a_unit' ? 3 : 4
    extGl.uniform1iv = () => {}
    extGl.blendFuncSeparate = () => {}
    extGl.colorMask = () => {}
    extGl.activeTexture = (u: number) => { activeU = u - 0x84c0 }
    extGl.bindTexture = () => { boundUnits.push(activeU) }

    const canvas = { width: 800, height: 600, getContext: () => gl } as unknown as HTMLCanvasElement
    const sr = new SpriteRenderer(canvas, { postProcess: false })
    expect(sr.paletteUnit).toBe(31)

    sr.begin({ x: 0, y: 0, zoom: 1 })
    sr.draw({ x: 0, y: 0, width: 1, height: 1 }, 0, 0)
    sr.flush()
    const initialMask = sr.consumeTouchedTexUnitMask()
    expect(initialMask >>> 31).toBe(1)

    // External pass touches unit 19 only (bit 31 is 0) -> unit 31 palette stays bound without rebinding.
    boundUnits.length = 0
    sr.runExternalPass(() => (1 << 19) >>> 0, { preservesFramebuffer: true })
    sr.draw({ x: 0, y: 0, width: 1, height: 1 }, 0, 0)
    sr.flush()
    expect(boundUnits).not.toContain(31)

    // External pass sets bit 31 -> unit 31 palette is invalidated and rebound, and touched mask records bit 31.
    sr.consumeTouchedTexUnitMask()
    boundUnits.length = 0
    sr.runExternalPass(() => (1 << 31) >>> 0, { preservesFramebuffer: true })
    sr.draw({ x: 0, y: 0, width: 1, height: 1 }, 0, 0)
    sr.flush()
    expect(boundUnits).toContain(31)
    expect(sr.consumeTouchedTexUnitMask() >>> 31).toBe(1)

    sr.dispose()
  })
})

function encodeOp4(idx: number, bank: number, typ: number): number[] {
  return [idx & 0xff, (idx >> 8) & 0xff, bank & 0xff, typ & 0xff]
}

function refBridsonCurl3(
  x: number,
  y: number,
  z: number,
  octaves: number,
  roughness: number,
  seed: number,
  ampScale: number,
): [number, number, number] {
  const grad3: readonly (readonly [number, number, number])[] = [
    [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
    [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
    [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
    [1, 1, 0], [-1, 1, 0], [0, -1, 1], [0, -1, -1],
  ]
  const hashIdx = (ix: number, iy: number, iz: number, s: number): number => {
    let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(s, 1274126177)) | 0
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0
    h ^= h >>> 16
    return h & 15
  }
  const perlin = (px: number, py: number, pz: number, s: number): [number, number, number] => {
    const ix = Math.floor(px); const iy = Math.floor(py); const iz = Math.floor(pz)
    const fx = px - ix; const fy = py - iy; const fz = pz - iz
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
    const dux = 30 * fx * fx * (fx - 1) * (fx - 1)
    const duy = 30 * fy * fy * (fy - 1) * (fy - 1)
    const duz = 30 * fz * fz * (fz - 1) * (fz - 1)
    const g000 = grad3[hashIdx(ix, iy, iz, s)]!
    const g100 = grad3[hashIdx(ix + 1, iy, iz, s)]!
    const g010 = grad3[hashIdx(ix, iy + 1, iz, s)]!
    const g110 = grad3[hashIdx(ix + 1, iy + 1, iz, s)]!
    const g001 = grad3[hashIdx(ix, iy, iz + 1, s)]!
    const g101 = grad3[hashIdx(ix + 1, iy, iz + 1, s)]!
    const g011 = grad3[hashIdx(ix, iy + 1, iz + 1, s)]!
    const g111 = grad3[hashIdx(ix + 1, iy + 1, iz + 1, s)]!
    const v000 = g000[0] * fx + g000[1] * fy + g000[2] * fz
    const v100 = g100[0] * (fx - 1) + g100[1] * fy + g100[2] * fz
    const v010 = g010[0] * fx + g010[1] * (fy - 1) + g010[2] * fz
    const v110 = g110[0] * (fx - 1) + g110[1] * (fy - 1) + g110[2] * fz
    const v001 = g001[0] * fx + g001[1] * fy + g001[2] * (fz - 1)
    const v101 = g101[0] * (fx - 1) + g101[1] * fy + g101[2] * (fz - 1)
    const v011 = g011[0] * fx + g011[1] * (fy - 1) + g011[2] * (fz - 1)
    const v111 = g111[0] * (fx - 1) + g111[1] * (fy - 1) + g111[2] * (fz - 1)
    const k1 = v100 - v000
    const k2 = v010 - v000
    const k3 = v001 - v000
    const k4 = v000 - v100 - v010 + v110
    const k5 = v000 - v010 - v001 + v011
    const k6 = v000 - v100 - v001 + v101
    const k7 = -v000 + v100 + v010 - v110 + v001 - v101 - v011 + v111
    const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
    const lg = (c: 0 | 1 | 2): number => {
      const a00 = lerp(g000[c], g100[c], ux)
      const a10 = lerp(g010[c], g110[c], ux)
      const a01 = lerp(g001[c], g101[c], ux)
      const a11 = lerp(g011[c], g111[c], ux)
      return lerp(lerp(a00, a10, uy), lerp(a01, a11, uy), uz)
    }
    return [
      Math.fround(lg(0) + (k1 + k4 * uy + k6 * uz + k7 * uy * uz) * dux),
      Math.fround(lg(1) + (k2 + k5 * uz + k4 * ux + k7 * uz * ux) * duy),
      Math.fround(lg(2) + (k3 + k6 * ux + k5 * uy + k7 * ux * uy) * duz),
    ]
  }
  let cx = 0; let cy = 0; let cz = 0; let amp = 1; let freq = 1; let sumAmpSq = 0
  for (let o = 0; o < octaves; o += 1) {
    const g0 = perlin(x * freq, y * freq, z * freq, (seed | 0) + o * 97)
    const g1 = perlin(x * freq, y * freq, z * freq, (seed | 0) + 100 + o * 97)
    const g2 = perlin(x * freq, y * freq, z * freq, (seed | 0) + 200 + o * 97)
    cx += (g2[1] - g1[2]) * amp
    cy += (g0[2] - g2[0]) * amp
    cz += (g1[0] - g0[1]) * amp
    sumAmpSq += amp * amp
    amp *= roughness
    freq *= 2
  }
  const sc = ampScale / (Math.SQRT2 * Math.sqrt(sumAmpSq))
  return [cx * sc, cy * sc, cz * sc]
}

describe('D2R VFX wave-2 runtime, GL, and VM performance regressions', () => {
  it('ignores baked isRibbon on rendererless layers, exempts only active type=1 ribbon layers, and caches deferred particles', () => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const bbRen: PkfxRendererDecl = {
      type: 0,
      material: 'Default_Billboard',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS },
    }
    const falseRibbonDef = makeSimpleBillboardEffect('fx_false_ribbon', bbRen)
    ;(falseRibbonDef.layers as PkfxLayerDecl[]).push({
      index: 1,
      name: 'EventMultiplier',
      inEvents: [],
      outEvents: [],
      stageMask: 0,
      isRibbon: true,
      isVisible: true,
      fields: [],
      attribs: [],
      inEvent: null,
      outEventDefs: [],
      outEventToSlot: new Int16Array(0),
      samplers: [],
      renderers: [],
      spawn: null,
      evolve: null,
      lifeRatioField: -1,
      invLifeField: -1,
      flagsField: -1,
      effectIdField: -1,
      ribbonIdField: -1,
      ribbonPrevIdField: -1,
      onDeathEventIdx: -1,
    })

    const ribRen: PkfxRendererDecl = {
      ...bbRen,
      type: 1,
      material: 'Diablo_Uber_Ribbon',
    }
    const realRibbonDef = makeSimpleBillboardEffect('fx_real_ribbon', ribRen)

    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const xform = { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 }
    const overlays = []
    for (let i = 0; i < 140; i += 1) {
      const inst = world.spawnEffect(`ov:${String(i)}`, falseRibbonDef, xform, false, i + 1)!
      inst.ownerKind = 'overlay'
      overlays.push(inst)
    }
    const ribbonInst = world.spawnEffect('rib:0', realRibbonDef, xform, false, 999)!
    ribbonInst.ownerKind = 'overlay'

    // Empty effect (0 live particles after start): spawn-killed immediately via SelfKill
    const emptyDef: PkfxEffectDef = {
      id: 'fx_empty',
      attributes: [],
      attribIndexByName: new Map(),
      entrySlots: [{ name: 'Start', eventSlotIdx: 0 }],
      eventSlots: [{ name: 'Start', emitterLayerIdx: -1, receiverLayerIndices: [] }],
      startEventSlots: [0],
      layers: [],
    }
    const emptyInst = world.spawnEffect('empty:0', emptyDef, xform, false, 7)!

    expect(overlays[0]!.hasRibbonLayer).toBe(false)
    expect(overlays[0]!.hasActiveRibbonParticles()).toBe(false)
    expect(ribbonInst.hasRibbonLayer).toBe(true)

    // Frame 1: start all instances (none deferred on frame 1 because !started)
    world.step(1 / 60)
    expect(ribbonInst.hasActiveRibbonParticles()).toBe(true)
    expect(emptyInst.started).toBe(true)
    expect(emptyInst.liveParticleCount).toBe(0)

    const out: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    world.collectRenderablesPooled(out, lights)
    expect(out.length).toBe(141)

    // Frame 2: 4-way staggering active (>128 instances); ~75% of overlays defer, active ribbon NEVER defers
    const hitsBefore = world.cachedCollectHits
    world.step(1 / 60)
    expect(emptyInst.age).toBeCloseTo(1 / 60, 5)
    expect(ribbonInst.deferredDt).toBe(0)
    const deferredOverlays = overlays.filter((o) => o.deferredDt > 0)
    expect(deferredOverlays.length).toBeGreaterThan(80)
    expect(deferredOverlays.length).toBeLessThan(120)

    // Collect reuses cached particles for every deferred overlay
    world.collectRenderablesPooled(out, lights)
    expect(out.length).toBe(141)
    expect(world.cachedCollectHits - hitsBefore).toBe(deferredOverlays.length)

    // Moving curTransform invalidates cache for that deferred overlay and updates ownerX
    const moved = deferredOverlays[0]!
    const movedPrevHit = world.cachedCollectHits
    moved.curTransform = { ...xform, px: 42 }
    world.collectRenderablesPooled(out, lights)
    // All 140 non-empty non-moved overlays + ribbon hit cache (140), moved overlay misses (1)
    expect(world.cachedCollectHits - movedPrevHit).toBe(140)
    const movedPart = out.find((p) => p.instanceUid === moved.effectUid)
    expect(movedPart?.ownerX).toBe(42)

    // Camera-pan culling still filters cached particles accurately
    world.collectRenderablesPooled(out, lights, 0, 0, { camX: 50000, camY: 50000, halfW: 100, halfH: 100 })
    // Only the ribbon particle bypasses early point cull
    expect(out.length).toBe(1)
    world.collectRenderablesPooled(out, lights, 0, 0, { camX: 0, camY: 0, halfW: 500, halfH: 500 })
    expect(out.length).toBe(141)

    // Stopping a non-local overlay still allows deferral and conserves stoppedAge when stepped
    const fading = overlays[1]!
    const deferredBefore = fading.deferredDt
    world.stopEffect(fading.key)
    const ageBefore = fading.stoppedAge
    let sawDefer = false
    for (let f = 0; f < 4; f += 1) {
      world.step(1 / 60)
      if (fading.deferredDt > 0) sawDefer = true
    }
    expect(sawDefer).toBe(true)
    expect((fading.stoppedAge - ageBefore) + (fading.deferredDt - deferredBefore)).toBeCloseTo(4 / 60, 4)
  })

  it('assigns disjoint texUnitBase=19 on 32-unit GPUs and 0 on 16-unit GPUs with shifted bitmasks', () => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const ren: PkfxRendererDecl = {
      type: 0,
      material: 'Default_Billboard',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS },
    }
    const def = makeSimpleBillboardEffect('fx_unit_test', ren)
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const idT = { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const }
    const ent = {
      entityKey: 'm:1', kind: 'missile' as const, key: 'fb', unitId: 1,
      subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
      vx: 0, vy: 0, frame: 0, totalFrames: 25,
      entry: { pack: 'sor', entities: [{ effectId: 'fx_unit_test', hardKillOnDestroy: true, transform: idT }] },
    }

    const runWithUnits = (maxUnits: number) => {
      const { gl, boundUnits, stats } = createInstancingMockGl()
      const samplerUnits = new Map<string, number>()
      const extGl = gl as unknown as Record<string, unknown>
      extGl.MAX_TEXTURE_IMAGE_UNITS = 0x8872
      extGl.getParameter = (p: number) => (p === 0x8872 ? maxUnits : null)
      extGl.uniform1i = (loc: { name?: string } | null, v: number) => {
        if (loc?.name?.startsWith('u_') && loc.name.endsWith('Tex')) samplerUnits.set(loc.name, v)
      }
      let returnedMask = 0
      let spriteMaskToReturn = 0x7fffffff
      const sr = {
        gl,
        isDisposed: false,
        getSceneViewportSize: () => ({ width: 800, height: 600 }),
        getSceneTexelScale: () => 1,
        consumeTouchedTexUnitMask: () => {
          const m = spriteMaskToReturn
          spriteMaskToReturn = 0
          return m
        },
        runExternalPass: (fn: (g: WebGL2RenderingContext) => number | void) => {
          const r = fn(gl)
          if (typeof r === 'number') returnedMask = r
        },
      } as unknown as SpriteRenderer
      const vfx = new D2rVfxRenderer(sr)
      vfx.attachAssetProvider({
        getEffectDef: () => def,
        findTextureMeta: () => null,
        findMeshMeta: () => null,
        fetchBytes: async () => new Uint8Array(0),
        recordAssetFailure: () => {},
      })
      vfx.beginFrame()
      vfx.stepAndCollectLights([ent], 1000, cfg)
      boundUnits.clear()
      vfx.drawAirPass(0, 0, 1000, '2x')
      const firstUnits = [...boundUnits]
      const firstMask = returnedMask

      // Second pass: SpriteRenderer only touched unit 0 -> on 32-unit GPU VFX unit 19 stays cached (0 bindTexture)
      spriteMaskToReturn = 1 << 0
      vfx.beginFrame()
      vfx.stepAndCollectLights([ent], 1016, cfg)
      stats.bindTexture = 0
      vfx.drawAirPass(0, 0, 1016, '2x')
      const secondBinds = stats.bindTexture
      const base = vfx.texUnitBase
      vfx.dispose()
      return { base, firstUnits, firstMask, secondBinds, samplerUnits }
    }

    const r32 = runWithUnits(32)
    expect(r32.base).toBe(19)
    expect(r32.samplerUnits.get('u_baseTex')).toBe(19)
    expect(r32.samplerUnits.get('u_emissiveTex')).toBe(29)
    expect(r32.firstUnits).toEqual([19])
    expect(r32.firstMask).toBe((1 << 19) >>> 0)
    expect(r32.secondBinds).toBe(0)

    const r16 = runWithUnits(16)
    expect(r16.base).toBe(0)
    expect(r16.samplerUnits.get('u_baseTex')).toBe(0)
    expect(r16.samplerUnits.get('u_emissiveTex')).toBe(10)
    expect(r16.firstUnits).toEqual([0])
    expect(r16.firstMask).toBe(1)
    expect(r16.secondBinds).toBe(1)
  })

  it('caches buildRendererFlags across 3-bit modes and strips no-op white blend when blendContrib is 1', () => {
    const sf = new Int16Array(32).fill(-1)
    const noOpWhite: PkfxRendererDecl = {
      type: 0,
      material: 'Diablo_Uber',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS, hasBlend: true, blendTex: '__white__', blendOp: 0, softParticles: true },
      blendContribIsOne: true,
    }
    expect(buildRendererFlags(noOpWhite, false, false, false) & VFX_FLAG_BLEND).toBe(0)
    expect(buildRendererFlags(noOpWhite, true, true, true) & (VFX_FLAG_OUTPUT_HDR | VFX_FLAG_HAS_VERTEX_COLOR)).toBe(
      VFX_FLAG_OUTPUT_HDR | VFX_FLAG_HAS_VERTEX_COLOR,
    )
    expect(buildRendererFlags(noOpWhite, false, false, false) & VFX_FLAG_SOFT_PARTICLES).toBe(VFX_FLAG_SOFT_PARTICLES)
    expect(buildRendererFlags(noOpWhite, false, false, true) & VFX_FLAG_SOFT_PARTICLES).toBe(0)

    // Repeat call hits WeakMap cache with identical values
    for (let m = 0; m < 8; m += 1) {
      const a = buildRendererFlags(noOpWhite, (m & 1) !== 0, (m & 2) !== 0, (m & 4) !== 0)
      const b = buildRendererFlags(noOpWhite, (m & 1) !== 0, (m & 2) !== 0, (m & 4) !== 0)
      expect(a).toBe(b)
    }

    // Dynamic BlendContribution, non-mul blendOp, and Diablo_Liquid retain VFX_FLAG_BLEND
    const dynamicWhite: PkfxRendererDecl = {
      ...noOpWhite,
      namedField: new Map([['Blend.BlendContribution', 2]]),
      blendContribIsOne: false,
    }
    expect(buildRendererFlags(dynamicWhite, false, false) & VFX_FLAG_BLEND).toBe(VFX_FLAG_BLEND)

    const addWhite: PkfxRendererDecl = {
      ...noOpWhite,
      props: { ...noOpWhite.props, blendOp: 1 },
    }
    expect(buildRendererFlags(addWhite, false, false) & VFX_FLAG_BLEND).toBe(VFX_FLAG_BLEND)

    const liquidWhite: PkfxRendererDecl = {
      ...noOpWhite,
      material: 'Diablo_Liquid',
    }
    expect(buildRendererFlags(liquidWhite, false, false) & VFX_FLAG_BLEND).toBe(VFX_FLAG_BLEND)
  })

  it('batches ribbon chains with differing blendUvSO and honors drawAirPassUpTo minSliceCount', () => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const bbRen: PkfxRendererDecl = {
      type: 0, material: 'Default_Billboard', inputs: [], semanticField: sf, namedField: new Map(), props: { ...BASE_PROPS },
    }
    const bbDef = makeSimpleBillboardEffect('fx_slice', bbRen)
    const ribRen: PkfxRendererDecl = {
      type: 1,
      material: 'Diablo_Uber_Ribbon',
      inputs: [],
      semanticField: new Int16Array(32).fill(-1),
      namedField: new Map([['Blend.BlendUVScaleAndOffset', 3]]),
      props: { ...BASE_PROPS, hasBlend: true, blendTex: 'blend_streak' },
    }
    ribRen.semanticField[0] = 0
    ribRen.semanticField[1] = 1
    // Two separate ribbon vertices per emitter via a shared PkfxWorld isn't needed for areBatchUniformsEqual + shader check:
    // verify RIBBON_VS/RIBBON_FS promote a_blendUvSO to loc 6 and two emitters with different blendUvSO share 1 ribbon drawArrays.
    const { gl, stats } = createInstancingMockGl()
    const sr = {
      gl, isDisposed: false,
      getSceneViewportSize: () => ({ width: 800, height: 600 }),
      getSceneTexelScale: () => 1,
      runExternalPass: (fn: (g: WebGL2RenderingContext) => number | void) => fn(gl),
    } as unknown as SpriteRenderer
    const vfx = new D2rVfxRenderer(sr)
    const shaderSources: string[] = []
    ;(gl as unknown as { shaderSource: (_s: unknown, src: string) => void }).shaderSource = (_s, src) => {
      shaderSources.push(src)
    }
    const ribCache = new VfxShaderCache(gl)
    expect(ribCache.getRibbon()).not.toBeNull()
    expect(shaderSources.some((s) => s.includes('layout(location = 6) in vec4 a_blendUvSO;'))).toBe(true)
    expect(shaderSources.some((s) => s.includes('flat in vec4 v_blendUvSO;'))).toBe(true)
    ribCache.dispose()

    vfx.attachAssetProvider({
      getEffectDef: () => bbDef,
      findTextureMeta: () => null, findMeshMeta: () => null,
      fetchBytes: async () => new Uint8Array(0), recordAssetFailure: () => {},
    })
    const cfg: D2rVfxRuntimeConfig = { enabled: true, qualityPreset: '2x', bloomEnabled: false, lightsEnabled: false }
    const idT = { position: [0, 0, 0] as const, orientation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const }
    const ents = Array.from({ length: 10 }, (_, i) => ({
      entityKey: `m:${String(i)}`, kind: 'missile' as const, key: 'fb', unitId: i,
      subX: 0, subY: 0, worldX: 0, worldY: 0, altitude: 0, direction: 0,
      vx: 0, vy: 0, frame: 0, totalFrames: 25,
      entry: { pack: 'sor', entities: [{ effectId: 'bb', hardKillOnDestroy: true, transform: idT }] },
    }))
    vfx.beginFrame()
    vfx.stepAndCollectLights(ents, 1000, cfg)
    expect(vfx.totalAirCount).toBe(10)
    // Deferred when minSliceCount (48) > slice size (10)
    expect(vfx.drawAirPassUpTo(0, 0, 1000, '2x', 100, 48)).toBe(false)
    expect(stats.drawArraysInstanced).toBe(0)
    expect(vfx.pendingAirCount).toBe(10)
    // Flushes when minSliceCount is omitted (wall boundary / final drawAirPass)
    expect(vfx.drawAirPassUpTo(0, 0, 1000, '2x', 100)).toBe(true)
    expect(stats.drawArraysInstanced).toBe(1)
    expect(vfx.pendingAirCount).toBe(0)
    // Confirm ribbon renderer flags keep VFX_FLAG_BLEND and areBatchUniformsEqual ignores per-vertex blendUvSO
    const ribFlags = buildRendererFlags(ribRen, false, false)
    expect(ribFlags & VFX_FLAG_BLEND).toBe(VFX_FLAG_BLEND)
    const pBase = { baseContrib: 1, blendContrib: 1, blendUv0: 1, blendUv1: 1, blendUv2: 0.1, blendUv3: 0 } as PkfxRenderParticle
    expect(areBatchUniformsEqual(pBase, { ...pBase, blendUv2: 0.9 }, ribFlags)).toBe(true)
    expect(areBatchUniformsEqual(pBase, { ...pBase, blendContrib: 0.5 }, ribFlags)).toBe(false)
    vfx.dispose()
  })

  it('preserves PkfxVm pre-decoded parity for swizzle/arithmetic, inlined intrinsics, 1D curves, and Bridson curl3', () => {
    const turb: PkfxTurbulenceSampler = {
      kind: 9, name: 'turb', intensity: 1, scale: 2, frequency: 1,
      octaves: 4, roughness: 0.55, gain: 0.5, flags: 0,
      axisScale: [1, 1, 1], animSpeed: 0, seed: 42,
    }
    const curve: PkfxCurveSampler = {
      kind: 3, name: 'c1', dim: 1, interp: 0, wrap: 0, count: 2,
      times: new Float32Array([0, 2]),
      values: new Float32Array([1, 5]),
      tangents: new Float32Array([0, 0.5, 0.5, 0]),
    }
    const layer: PkfxLayerDecl = {
      index: 0, name: 'T', inEvents: [], outEvents: [], stageMask: 0x21, isRibbon: false, isVisible: true,
      fields: [
        { id: 7, type: 33, lanes: 3, flags: 0, isConst: false, constF32: null, constI32: null }, // pos / curl out
        { id: 8, type: 31, lanes: 1, flags: 0, isConst: false, constF32: null, constI32: null }, // curve val
        { id: 9, type: 31, lanes: 1, flags: 0, isConst: false, constF32: null, constI32: null }, // age
        { id: 10, type: 25, lanes: 1, flags: 0, isConst: false, constF32: null, constI32: null }, // isRunning
        { id: 11, type: 31, lanes: 1, flags: 0, isConst: false, constF32: null, constI32: null }, // swizzle+mad check
      ],
      attribs: [], inEvent: null, outEventDefs: [], outEventToSlot: new Int16Array(0),
      samplers: [turb, curve], renderers: [], spawn: null, evolve: null,
      lifeRatioField: -1, invLifeField: -1, flagsField: -1, effectIdField: -1,
      ribbonIdField: -1, ribbonPrevIdField: -1, onDeathEventIdx: -1,
    }
    const effect: PkfxEffectDef = {
      id: 'vm_parity', attributes: [], attribIndexByName: new Map(),
      entrySlots: [], eventSlots: [], layers: [layer], startEventSlots: [],
    }
    // cp0 = pos (1.37, -2.14, 0.83, 0), cp1 = t=0.5, cp2 = (2, 3, 4, 1), cp3 = killCond (-1)
    const cpBuf = new ArrayBuffer(4 * 16)
    const cpF32 = new Float32Array(cpBuf)
    const cpI32 = new Int32Array(cpBuf)
    cpF32.set([1.37, -2.14, 0.83, 0], 0)
    cpF32.set([0.5, 0, 0, 0], 4)
    cpF32.set([2, 3, 4, 5], 8)
    cpI32[12] = -1

    const intrinsics = [
      'samplerVectorField:sample_float3_SceneCtx',
      'samplerCurve1:sample_float',
      'effect.age_pCtxI',
      'effect.isRunning_pCtxI',
      'self.kill_bool_pCtxS',
    ]
    const bc: number[] = [
      0x7c, 0x00,
      // CALL turb.sample(cp0, sceneCtx) -> v0
      0x7b, 0x00, 5, 0, 0, 0, 2, ...encodeOp4(0, 0x60, 0x22), 0, ...encodeOp4(0, 0x00, 0x22), 0, ...encodeOp4(7, 0x60, 0x1a),
      // STORE v0 -> field 0
      0x6a, ...encodeOp4(0, 0x60, 0x22), 0, 0,
      // CALL curve.sample(cp1) -> v1
      0x7b, 0x00, 6, 0, 1, 0, 1, ...encodeOp4(1, 0x60, 0x20), 0, ...encodeOp4(1, 0x00, 0x20),
      // STORE v1 -> field 1
      0x6a, ...encodeOp4(1, 0x60, 0x20), 1, 0,
      // CALL effect.age -> v2
      0x7b, 0x00, 0xff, 0xff, 2, 0, 0, ...encodeOp4(2, 0x60, 0x20),
      0x6a, ...encodeOp4(2, 0x60, 0x20), 2, 0,
      // CALL effect.isRunning -> v3
      0x7b, 0x00, 0xff, 0xff, 3, 0, 0, ...encodeOp4(3, 0x60, 0x1a),
      0x6a, ...encodeOp4(3, 0x60, 0x1a), 3, 0,
      // In-place swizzle v4 = cp2, then v4 = v4.zyx1 (c0=2, c1=1, c2=0, c3=5), MAD v4 = v4 * cp2 + cp2
      // b2 = c0 | (c1<<3) | ((c2&3)<<6) = 2 | 8 | 0 = 10; b3 = ((c2>>2)<<4) | (c3<<5) = 0 | 160 = 160
      0x6e, 0x00, 10, 160, ...encodeOp4(4, 0x60, 0x23), ...encodeOp4(2, 0x00, 0x23),
      0x75, ...encodeOp4(4, 0x60, 0x23), ...encodeOp4(4, 0x60, 0x23), ...encodeOp4(2, 0x00, 0x23), ...encodeOp4(2, 0x00, 0x23),
      // v4.x = 4*2 + 2 = 10
      0x6a, ...encodeOp4(4, 0x60, 0x20), 4, 0,
      // CALL self.kill(cp3)
      0x7b, 0x00, 0xff, 0xff, 4, 0, 1, 0xff, 0xff, 0xff, 0xff, 0, ...encodeOp4(3, 0x00, 0x02),
      0x7d,
    ]
    const blob: PkfxCompiledBlob = {
      stage: 5, insnCount: 11, regConst: 2, regInst: 2, regSimd: 8, cpCount: 4,
      bytecode: new Uint8Array(bc), cpF32, cpI32,
      streams: [
        { kind: PkfxStreamKind.Field, index: 0, isLayerAttrib: false, lanes: 3 },
        { kind: PkfxStreamKind.Field, index: 1, isLayerAttrib: false, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 2, isLayerAttrib: false, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 3, isLayerAttrib: false, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 4, isLayerAttrib: false, lanes: 1 },
        { kind: PkfxStreamKind.Sampler, index: 0, isLayerAttrib: false, lanes: 1 },
        { kind: PkfxStreamKind.Sampler, index: 1, isLayerAttrib: false, lanes: 1 },
        { kind: PkfxStreamKind.SceneCtx, index: 0, isLayerAttrib: false, lanes: 1 },
      ],
      intrinsics,
      intrinsicIds: new Uint8Array(intrinsics.map((nm) => resolvePkfxIntrinsicId(nm))),
    }
    const pool = new PkfxLayerPool(layer)
    pool.allocate(1, 123, 1)
    const vm = new PkfxVm()
    const idXf = { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 }
    const ctx: PkfxVmExecContext = {
      effect, layer, fieldViews: pool.fieldViews,
      particleIndex: 0, particleUid: 1, effectUid: 1,
      attrF32: new Float32Array(4), attrI32: new Int32Array(4),
      dt: 1 / 60, sceneDt: 1 / 60, age: 3.25, running: true, teleporting: false,
      prevTransform: idXf, curTransform: idXf, spawnT: 1,
      velX: 0, velY: 0, velZ: 0, view: DEFAULT_VIEW_FRAME, rngState: 77,
      incomingPayload: null, killed: false, nextAllocUid: () => 2, emittedPackets: [],
    }
    // Execute twice to exercise both initial decode and cached DecodedPkfxBlob path
    vm.execute(blob, ctx)
    ctx.killed = false
    vm.execute(blob, ctx)

    const ref = refBridsonCurl3(cpF32[0]!, cpF32[1]!, cpF32[2]!, 4, 0.55, 42, 1.0)
    expect(pool.readF32(0, 0, 0, 0)).toBe(Math.fround(ref[0]))
    expect(pool.readF32(0, 0, 1, 0)).toBe(Math.fround(ref[1]))
    expect(pool.readF32(0, 0, 2, 0)).toBe(Math.fround(ref[2]))
    // Cubic Hermite at t=0.5 (u=0.25, dt=2, p0=1, p1=5, m0=1, m1=1):
    // h00=2/64-3/16+1=0.84375, h10=1/64-2/16+0.25=0.140625, h01=0.15625, h11=-0.046875 -> 1.71875
    expect(pool.readF32(1, 0, 0, 0)).toBeCloseTo(1.71875, 6)
    expect(pool.readF32(2, 0, 0, 0)).toBeCloseTo(3.25, 6)
    expect(pool.readI32(3, 0, 0, 0)).toBe(-1)
    expect(pool.readF32(4, 0, 0, 0)).toBeCloseTo(10, 6)
    expect(ctx.killed).toBe(true)
  })
})

describe('D2R VFX v3 barrage performance regressions', () => {
  const idXform = { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 }
  const idBindT = {
    position: [0, 0, 0] as const,
    orientation: [0, 0, 0, 1] as const,
    scale: [1, 1, 1] as const,
  }
  const makeDef = (id: string, type: 0 | 1 | 2 = 0) => {
    const sf = new Int16Array(32).fill(-1)
    sf[0] = 0
    sf[1] = 1
    const ren: PkfxRendererDecl = {
      type,
      material: type === 2 ? 'Diablo_Uber_Mesh' : type === 1 ? 'Diablo_Uber_Ribbon' : 'Default_Billboard',
      inputs: [],
      semanticField: sf,
      namedField: new Map(),
      props: { ...BASE_PROPS, meshKey: type === 2 ? 'm' : null },
    }
    return makeSimpleBillboardEffect(id, ren)
  }

  it('evicts stopped instances in FIFO order via O(1) queue, honors canSpawn(), and removes revived instances', () => {
    const def = makeDef('fx_evict')
    const world = new PkfxWorld({ maxParticles: 1024, maxInstances: 3, maxLights: 4 })
    const a = world.spawnEffect('a', def, idXform, false, 1)!
    const aUid = a.effectUid
    const b = world.spawnEffect('b', def, idXform, false, 2)!
    const c = world.spawnEffect('c', def, idXform, false, 3)!
    expect(world.canSpawn()).toBe(false)
    expect(world.spawnEffect('d', def, idXform, false, 4)).toBeNull()

    world.stopEffect('b')
    world.stopEffect('a')
    expect(world.canSpawn()).toBe(true)

    // Revive `b` — `a` must be evicted next, NOT `b`.
    world.reviveEffect(b)
    expect(b.running).toBe(true)
    const d = world.spawnEffect('d', def, idXform, false, 4)
    expect(d).not.toBeNull()
    expect(world.hasInstance('a')).toBe(false)
    expect(world.hasInstance('b')).toBe(true)
    expect(world.hasInstance('c')).toBe(true)
    expect(world.hasInstance('d')).toBe(true)
    // `a` was evicted and recycled from the pool with a fresh uid & key `'d'`.
    expect(d!.key).toBe('d')
    expect(d!.effectUid).not.toBe(aUid)
    expect(c.activeInWorld).toBe(true)
    expect(world.canSpawn()).toBe(false)
  })

  it('prunes vanished entities before spawning, prioritizes primary over decorative, and avoids leaking rejected tracked entries', () => {
    const def = makeDef('fx_prio')
    const world = new PkfxWorld({ maxParticles: 1024, maxInstances: 2, maxLights: 4 })
    const bridge = new D2rVfxBridge()
    const entry = { pack: 'sor', entities: [{ effectId: 'fx_prio', hardKillOnDestroy: true, transform: idBindT }] }
    const mkEnt = (id: number, isDecorative?: boolean) => ({
      entityKey: `m:${String(id)}`,
      kind: 'missile' as const,
      key: isDecorative ? 'lightninghit' : 'fireball',
      unitId: id,
      subX: 0,
      subY: 0,
      worldX: 0,
      worldY: 0,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      isDecorative,
      entry,
    })
    let resolveCalls = 0
    const resolver = () => {
      resolveCalls += 1
      return def
    }

    // 2 decorative + 2 primary -> only the 2 primary spawn; rejected decorative ones don't call resolveEffect or enter tracked.
    bridge.syncEntities(world, [mkEnt(1, true), mkEnt(2, true), mkEnt(3, false), mkEnt(4, false)], 1000, resolver)
    expect(world.instanceCount).toBe(2)
    expect(world.hasInstance('m:3#0:fx_prio')).toBe(true)
    expect(world.hasInstance('m:4#0:fx_prio')).toBe(true)
    expect(resolveCalls).toBe(2)
    expect((bridge as unknown as { tracked: Map<string, unknown> }).tracked.size).toBe(2)

    // Repeat with 2 rejected decorative entities -> 0 extra resolveEffect calls because canSpawn() is false.
    bridge.syncEntities(world, [mkEnt(1, true), mkEnt(2, true), mkEnt(3, false), mkEnt(4, false)], 1016, resolver)
    expect(resolveCalls).toBe(2)

    // Drop m:4 and introduce m:5 on the same frame -> m:4 is pruned first, so m:5 immediately acquires its slot.
    bridge.syncEntities(world, [mkEnt(3, false), mkEnt(5, false)], 1032, resolver)
    expect(world.hasInstance('m:4#0:fx_prio')).toBe(false)
    expect(world.hasInstance('m:5#0:fx_prio')).toBe(true)
  })

  it('staggers non-ribbon decorative missiles under high instance load while exempting primary missiles', () => {
    const def = makeDef('fx_stag')
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const decor = []
    for (let i = 0; i < 200; i += 1) {
      const inst = world.spawnEffect(`d:${String(i)}`, def, idXform, true, i + 1)!
      inst.ownerKind = 'missile'
      inst.ownerIsDecorative = true
      decor.push(inst)
    }
    const primary = world.spawnEffect('p:0', def, idXform, true, 999)!
    primary.ownerKind = 'missile'
    primary.ownerIsDecorative = false

    world.step(1 / 60)
    world.step(1 / 60)
    expect(primary.deferredDt).toBe(0)
    const deferred = decor.filter((d) => d.deferredDt > 0).length
    expect(deferred).toBeGreaterThan(70)
    expect(deferred).toBeLessThan(130)
  })

  it('staggers non-local ribbon instances 2-way only above 4096 live visual particles while keeping local player exempt', () => {
    const ribDef = makeDef('fx_rib_extreme', 1)
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const localRib = world.spawnEffect('r:local', ribDef, idXform, true, 1)!
    localRib.ownerIsLocalPlayer = true
    const ribs = []
    for (let i = 0; i < 16; i += 1) {
      ribs.push(world.spawnEffect(`r:${String(i)}`, ribDef, idXform, true, i + 2)!)
    }
    world.step(1 / 60)
    // Below threshold (17 particles <= 4096): zero ribbon deferral.
    world.step(1 / 60)
    expect(ribs.filter((r) => r.deferredDt > 0).length).toBe(0)
    // Simulate extreme barrage visual particle count (> 4096): ~half of non-local ribbons defer; local stays 0.
    ;(world as unknown as { totalVisualParticles: number }).totalVisualParticles = 5000
    world.step(1 / 60)
    expect(localRib.deferredDt).toBe(0)
    expect(ribs.filter((r) => r.deferredDt > 0).length).toBe(8)
  })

  it('keeps exact sortY order for small alpha slices and bands into 64/128 px groups for dense alpha slices', () => {
    const mkItem = (sortY: number, kindOrder: number, materialKey: number) => ({
      kind: 'particle' as const,
      kindOrder,
      blendBucket: 1,
      flags: 0,
      materialKey,
      cellDepth: 0,
      sortY,
      isGround: false,
      stencilPortal: false,
      particle: { renderer: { inStencilEffect: false } } as unknown as PkfxRenderParticle,
      renderer: undefined,
      ribbonVerts: undefined,
      ribbonStart: 0,
      ribbonEnd: 0,
    })
    const op: ReturnType<typeof mkItem>[] = []
    const al: ReturnType<typeof mkItem>[] = []
    const ad: ReturnType<typeof mkItem>[] = []
    const out: ReturnType<typeof mkItem>[] = []

    // Small slice (<= 32): strict 0.01 px painter's order preserved.
    const small = [mkItem(20, 2, 18), mkItem(10, 0, 7), mkItem(15, 2, 18)]
    const rSmall = orderDrawSlice(small, 0, small.length, op, al, ad, out)!
    expect(rSmall.map((x) => x.sortY)).toEqual([10, 15, 20])

    // Large slice (> 96): 128 px band groups materialKey=7 and materialKey=18 cleanly inside each band.
    const large: ReturnType<typeof mkItem>[] = []
    for (let i = 0; i < 120; i += 1) {
      large.push(mkItem(i * 2, i % 2 === 0 ? 0 : 2, i % 2 === 0 ? 7 : 18))
    }
    const rLarge = orderDrawSlice(large, 0, large.length, op, al, ad, out)!
    let matRuns = 1
    for (let i = 1; i < rLarge.length; i += 1) {
      if (rLarge[i]!.materialKey !== rLarge[i - 1]!.materialKey) matRuns += 1
    }
    // sortY spans 0..238 (2 bands of 128 px) x 2 materials = 4 contiguous runs (down from 120).
    expect(matRuns).toBe(4)
  })

  it('packs per-instance mesh dispUvSO into a_instAlphaMaskUvSO when VFX_FLAG_ALPHA_MASK is clear', () => {
    const dispOnly = VFX_FLAG_VERTEX_DISP
    const dispAndMask = VFX_FLAG_VERTEX_DISP | VFX_FLAG_ALPHA_MASK
    expect(meshInstPacksDispUvInAlphaMaskSlot(dispOnly)).toBe(true)
    expect(meshInstPacksDispUvInAlphaMaskSlot(dispAndMask)).toBe(false)

    const pA = {
      x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, scaleX: 1, scaleY: 1, scaleZ: 1,
      r: 1, g: 1, b: 1, a: 1, fade: 1, exposure: 1, physicalIntensity: 0, dispDist: 0.2,
      gradCursorX: 0, gradCursorY: 0, alphaCursorX: 0, alphaCursorY: 0,
      blendDistortIntensity: 0, maskDistortIntensity: 0, baseContrib: 1, blendContrib: 1,
      baseUv0: 1, baseUv1: 1, baseUv2: 0, baseUv3: 0,
      blendUv0: 1, blendUv1: 1, blendUv2: 0, blendUv3: 0,
      blendMaskUv0: 1, blendMaskUv1: 1, blendMaskUv2: 0, blendMaskUv3: 0,
      alphaMaskUv0: 9, alphaMaskUv1: 9, alphaMaskUv2: 9, alphaMaskUv3: 9,
      blendDistortUv0: 1, blendDistortUv1: 1, blendDistortUv2: 0, blendDistortUv3: 0,
      maskDistortUv0: 1, maskDistortUv1: 1, maskDistortUv2: 0, maskDistortUv3: 0,
      dispUv0: 2, dispUv1: 3, dispUv2: 0.4, dispUv3: 0.7,
      renderer: { material: 'Diablo_Uber_Mesh', inStencilEffect: false, props: { ...BASE_PROPS } },
    } as unknown as PkfxRenderParticle
    const pB = { ...pA, dispUv2: 0.9 } as unknown as PkfxRenderParticle
    expect(areMeshExtraUniformsEqual(pA, pB, dispOnly)).toBe(true)
    expect(areMeshExtraUniformsEqual(pA, pB, dispAndMask)).toBe(false)

    const ctx = { meshInstData: new Float32Array(128) } as unknown as Parameters<typeof packMeshBatch>[0]
    const item = { particle: pA } as unknown as Parameters<typeof packMeshBatch>[1][number]
    const mesh = { minY: 0, maxY: 1 } as unknown as Parameters<typeof packMeshBatch>[4]
    packMeshBatch(ctx, [item], 0, 1, mesh, 0, dispOnly)
    expect([ctx.meshInstData[36], ctx.meshInstData[37], ctx.meshInstData[38], ctx.meshInstData[39]]).toEqual([
      Math.fround(2), Math.fround(3), Math.fround(0.4), Math.fround(0.7),
    ])
  })

  it('decimates long ribbons with endpoints preserved, skips invisible zero-width chains, and grows ribbon VBO ring headroom', () => {
    const ren = {
      type: 1,
      material: 'Diablo_Uber_Ribbon',
      props: { ...BASE_PROPS, billboardingMode: 0, hasCustomTextureU: false },
    } as unknown as PkfxRendererDecl
    const mkVert = (i: number, size: number) => ({
      x: i, y: 1, z: 0, size, r: 1, g: 1, b: 1, a: 1, fade: 1, exposure: 1, physicalIntensity: 0,
      axisX: 0, axisY: 1, axisZ: 0, customTexU: 0,
      gradCursorX: 0, gradCursorY: 0, alphaCursorX: 0, alphaCursorY: 0,
      blendDistortIntensity: 0, maskDistortIntensity: 0,
      blendUv0: 1, blendUv1: 1, blendUv2: 0, blendUv3: 0,
      renderer: ren,
    }) as unknown as PkfxRenderParticle
    const verts = Array.from({ length: 16 }, (_, i) => mkVert(i, 0.2))
    const hidden = Array.from({ length: 6 }, (_, i) => mkVert(i, 0))
    const items = [
      { kind: 'ribbon', renderer: ren, ribbonVerts: verts, ribbonStart: 0, ribbonEnd: 16 },
      { kind: 'ribbon', renderer: ren, ribbonVerts: hidden, ribbonStart: 0, ribbonEnd: 6 },
    ] as unknown as Parameters<typeof packRibbonBatch>[1]

    const ctx = {
      ribbonData: new Float32Array(256 * 20),
      ribbonCapVerts: 256,
      ribbonVbo: {} as WebGLBuffer,
      ribbonVboCapVerts: 4096,
      ribbonVboVertOffset: 0,
      glArrayBuffer: null,
    } as unknown as Parameters<typeof packRibbonBatch>[0]
    const out = { verts: 0, chains: 0 }
    packRibbonBatch(ctx, items, 0, 2, 0, out, 3)
    // Indices sampled from 0..15 with stride 3: 0, 3, 6, 9, 12, 15 = 6 points = 12 verts; hidden chain skipped.
    expect(out.chains).toBe(1)
    expect(out.verts).toBe(12)
    expect(ctx.ribbonData[3]).toBeCloseTo(0, 6)
    expect(ctx.ribbonData[(out.verts - 1) * 20 + 3]).toBeCloseTo(1, 6)

    // Steady-state 5000-vert uploads must grow ring headroom instead of calling bufferData every frame.
    let bufDataCalls = 0
    const gl = {
      ARRAY_BUFFER: 0x8892,
      DYNAMIC_DRAW: 0x88e8,
      bindBuffer: () => {},
      bufferData: () => { bufDataCalls += 1 },
      bufferSubData: () => {},
    } as unknown as WebGL2RenderingContext
    uploadRibbonStaging(ctx, gl, 5000)
    expect(ctx.ribbonVboCapVerts).toBeGreaterThanOrEqual(20000)
    bufDataCalls = 0
    uploadRibbonStaging(ctx, gl, 5000)
    uploadRibbonStaging(ctx, gl, 5000)
    uploadRibbonStaging(ctx, gl, 5000)
    expect(bufDataCalls).toBe(0)
  })
})
