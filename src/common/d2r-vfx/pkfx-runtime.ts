/**
 * Pure Deterministic PopcornFX v2.9.5.1 SoA Simulation Runtime
 * (`src/common/d2r-vfx/pkfx-runtime.ts`).
 *
 * Manages Structure-of-Arrays (SoA) per-layer particle pools with aliased
 * `Float32Array`/`Int32Array` buffers (preserving SIMD-mask booleans `-1`/`0`
 * and float/mask bit-casts), multi-stage event/payload propagation, ribbon
 * chain ID linking, global particle/instance/light budgets, and snapshot
 * extraction for the WebGL2 renderer.
 *
 * Strictly decoupled from `d2r-ui`, DOM, WebGL, and Node globals.
 */

import type {
  PkfxEffectDef,
  PkfxLayerDecl,
  PkfxLightOutput,
  PkfxRendererDecl,
  PkfxRenderParticle,
  PkfxTransform,
  PkfxViewFrame,
} from './pkfx-types.ts'
import {
  PkfxVm,
  type PkfxIncomingPayload,
  type PkfxPayloadElement,
  type PkfxSoaFieldView,
  type PkfxSpawnPacket,
  type PkfxVmExecContext,
} from './pkfx-vm.ts'

export const IDENTITY_TRANSFORM: PkfxTransform = Object.freeze({
  px: 0,
  py: 0,
  pz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  sx: 1,
  sy: 1,
  sz: 1,
})

/** Default D2 isometric camera basis in D2R Y-up feet (matches `vfx-camera.ts`). */
export const DEFAULT_VIEW_FRAME: PkfxViewFrame = Object.freeze({
  posX: 122.47448,
  posY: 100,
  posZ: 122.47448,
  fwdX: -0.6123724,
  fwdY: -0.5,
  fwdZ: -0.6123724,
  sideX: 0.7071068,
  sideY: 0,
  sideZ: -0.7071068,
  upX: -0.3535534,
  upY: 0.8660254,
  upZ: -0.3535534,
})

export interface PkfxWorldBudgets {
  readonly maxParticles: number
  readonly maxInstances: number
  readonly maxLights: number
}

export const PKFX_BUDGET_1X: PkfxWorldBudgets = Object.freeze({
  maxParticles: 2048,
  maxInstances: 256,
  maxLights: 8,
})

// A single level-20+ Fire Wall is ~56 live `firewall`/`firesmall`/`firemedium` missiles with 3-4 bound
// effects each, so 256 instances truncated the wall mid-way (visible gap); 768 covers two overlapping walls.
export const PKFX_BUDGET_2X: PkfxWorldBudgets = Object.freeze({
  maxParticles: 8192,
  maxInstances: 768,
  maxLights: 16,
})

const INITIAL_POOL_CAP = 16
const MAX_STEP_DT = 0.1
const MAX_SUBSTEP_DT = 1 / 24
const MAX_SPAWN_DEPTH = 10
const INSTANT_INV_LIFE = 1e20
const TELEPORT_DIST_SQ = 20 * 20 // 10 sub-tiles = 20 D2R feet
const MAX_STOPPED_GRACE_SEC = 8.0
const MAX_POOLED_INSTANCES_PER_EFFECT = 64
const MAX_POOLED_LAYER_CAP = 4096
const MAX_CACHED_PARTICLES_PER_INSTANCE = 256
const HIGH_LOAD_PARTICLE_THRESHOLD = 1024
const HIGH_LOAD_CURL_OCTAVES = 3
const EXTREME_LOAD_PARTICLE_THRESHOLD = 3072
const EXTREME_LOAD_CURL_OCTAVES = 1
const STAGGER_OVERLAY_INSTANCE_THRESHOLD = 48
const STAGGER_4WAY_OVERLAY_INSTANCE_THRESHOLD = 128
const CULL_OVERLAY_INSTANCE_THRESHOLD = 96
const STAGGER_DECORATIVE_MISSILE_THRESHOLD = 192
const STAGGER_4WAY_DECORATIVE_MISSILE_THRESHOLD = 320
const EXTREME_STAGGER_PARTICLE_THRESHOLD = 4096
const MAX_DEFERRED_DT = 0.16
const PKFX_PX_PER_FOOT_Y = 8 * Math.SQRT2 * Math.sqrt(3) * 0.5
const ZERO_BUF_4 = new ArrayBuffer(16)
const ZERO_F32_4 = new Float32Array(ZERO_BUF_4)
const ZERO_I32_4 = new Int32Array(ZERO_BUF_4)

/** Optional camera-centered world-pixel bounds for skipping off-screen overlay steps and particle extraction. */
export interface PkfxCullBounds {
  readonly camX: number
  readonly camY: number
  readonly halfW: number
  readonly halfH: number
}

interface PooledPayloadElem {
  lanes: number
  isInt: boolean
  flags: number
  s0: number
  s1: number
  s2: number
  s3: number
  e0: number
  e1: number
  e2: number
  e3: number
  hasDeriv: boolean | undefined
  sd0: number | undefined
  sd1: number | undefined
  sd2: number | undefined
  ed0: number | undefined
  ed1: number | undefined
  ed2: number | undefined
  derivDt: number | undefined
}

interface PendingSpawn {
  layerIdx: number
  count: number
  baseSeq: number
  emitterUid: number
  parentLifeRatio: number
  parentIsInstant: boolean
  tStart: number
  tStep: number
  payloadNames: string[]
  payloadElems: PooledPayloadElem[]
  payloadCount: number
}

interface SubstepStart {
  inst: PkfxEffectInstance
  prev: PkfxTransform
  target: PkfxTransform
}

interface MutableIncomingPayload {
  emittedCount: number
  spawnCount: number
  lifeRatio: number
  readonly valuesByName: Map<string, [number, number, number, number]>
}

interface ResolvedLightFields {
  readonly posF: number
  readonly enF: number
  readonly colF: number
  readonly powF: number
  readonly rngF: number
  readonly steepness: number
}

interface ResolvedRendererFields {
  readonly posF: number
  readonly sizeF: number
  readonly enF: number
  readonly axisF: number
  readonly axis2F: number
  readonly rotF: number
  readonly rawRibId: number
  readonly rawRibPrev: number
  readonly orientF: number
  readonly colF: number
  readonly expF: number
  readonly physF: number
  readonly fadeF: number
  readonly baseCF: number
  readonly blendCF: number
  readonly baseUvF: number
  readonly blendUvF: number
  readonly bmUvF: number
  readonly amUvF: number
  readonly bdIntF: number
  readonly bdUvF: number
  readonly mdIntF: number
  readonly mdUvF: number
  readonly aCurF: number
  readonly disUvF: number
  readonly gCurF: number
  readonly fCurF: number
  readonly dispDF: number
  readonly dispUvF: number
  readonly atlasF: number
  readonly cTexUF: number
  readonly decalSzF: number
  readonly decalWF: number
  readonly alphaThreshF: number
}

type MutablePkfxRenderParticle = {
  -readonly [K in keyof PkfxRenderParticle]: PkfxRenderParticle[K]
}

type MutablePkfxLightOutput = {
  -readonly [K in keyof PkfxLightOutput]: PkfxLightOutput[K]
}

const EMPTY_INDICES: readonly number[] = Object.freeze([])
const LIGHT_FIELDS_CACHE = new WeakMap<PkfxRendererDecl, ResolvedLightFields>()
const RENDERER_FIELDS_CACHE = new WeakMap<PkfxRendererDecl, ResolvedRendererFields>()
const EFFECT_RIBBON_LAYERS_CACHE = new WeakMap<PkfxEffectDef, readonly number[]>()
const EFFECT_LIGHT_LAYERS_CACHE = new WeakMap<PkfxEffectDef, readonly number[]>()

/**
 * Return layer indices that actually declare a ribbon renderer (`r.type === 1`).
 * Ignores baked `layer.isRibbon` metadata, which flags rendererless `EventMultiplier` emitter layers.
 */
function getEffectRibbonLayers(effect: PkfxEffectDef): readonly number[] {
  const cached = EFFECT_RIBBON_LAYERS_CACHE.get(effect)
  if (cached !== undefined) return cached
  let indices: number[] | null = null
  for (let i = 0; i < effect.layers.length; i += 1) {
    const renderers = effect.layers[i]!.renderers
    for (let ri = 0; ri < renderers.length; ri += 1) {
      if (renderers[ri]!.type === 1) {
        if (indices === null) indices = []
        indices.push(i)
        break
      }
    }
  }
  const result: readonly number[] = indices !== null ? indices : EMPTY_INDICES
  EFFECT_RIBBON_LAYERS_CACHE.set(effect, result)
  return result
}

function getEffectLightLayers(effect: PkfxEffectDef): readonly number[] {
  const cached = EFFECT_LIGHT_LAYERS_CACHE.get(effect)
  if (cached !== undefined) return cached
  let indices: number[] | null = null
  for (let i = 0; i < effect.layers.length; i += 1) {
    const layer = effect.layers[i]!
    if (!layer.isVisible) continue
    for (let ri = 0; ri < layer.renderers.length; ri += 1) {
      const r = layer.renderers[ri]!
      if (r.type === 5 && r.material === 'Diablo_Light' && r.props.enableRendering) {
        if (indices === null) indices = []
        indices.push(i)
        break
      }
    }
  }
  const result: readonly number[] = indices !== null ? indices : EMPTY_INDICES
  EFFECT_LIGHT_LAYERS_CACHE.set(effect, result)
  return result
}

function getResolvedLightFields(r: PkfxRendererDecl): ResolvedLightFields {
  let cached = LIGHT_FIELDS_CACHE.get(r)
  if (cached !== undefined) return cached
  const nf = r.namedField
  cached = {
    posF: r.semanticField[0] ?? -1,
    enF: r.semanticField[2] ?? -1,
    colF: nf.get('Light.Color') ?? -1,
    powF: nf.get('Light.Power') ?? -1,
    rngF: nf.get('LightAttenuation.Range') ?? -1,
    steepness: r.props.attenuationSteepness,
  }
  LIGHT_FIELDS_CACHE.set(r, cached)
  return cached
}

function getResolvedRendererFields(r: PkfxRendererDecl): ResolvedRendererFields {
  let cached = RENDERER_FIELDS_CACHE.get(r)
  if (cached !== undefined) return cached
  const sf = r.semanticField
  const nf = r.namedField
  cached = {
    posF: sf[0] ?? -1,
    sizeF: sf[1] ?? -1,
    enF: sf[2] ?? -1,
    axisF: r.type === 1 ? (sf[8] ?? -1) : (sf[4] ?? -1),
    axis2F: sf[5] ?? -1,
    rotF: sf[6] ?? -1,
    rawRibId: sf[9] ?? -1,
    rawRibPrev: sf[10] ?? -1,
    orientF: sf[14] ?? -1,
    colF:
      nf.get('Color.Color') ??
      nf.get('Diffuse.Color') ??
      nf.get('Liquid.CenterColor') ??
      nf.get('Liquid.EdgeColor') ??
      -1,
    expF: nf.get('Exposure.ExposureMultiplier') ?? -1,
    physF: nf.get('Exposure.PhysicalIntensity') ?? -1,
    fadeF: nf.get('MonsterFade.Fade') ?? -1,
    baseCF: nf.get('Blend.BaseContribution') ?? -1,
    blendCF: nf.get('Blend.BlendContribution') ?? -1,
    baseUvF:
      nf.get('Blend.BaseUVScaleAndOffset') ??
      nf.get('Diffuse.UVScaleAndOffset') ??
      nf.get('Liquid.LiquidBaseUVScaleAndOffset') ??
      -1,
    blendUvF:
      nf.get('Blend.BlendUVScaleAndOffset') ??
      nf.get('LiquidColorMap.ColorMapUVScaleAndOffset') ??
      -1,
    bmUvF: nf.get('BlendMask.BlendMaskUVScaleAndOffset') ?? -1,
    amUvF: nf.get('AlphaMask.AlphaMaskUVScaleAndOffset') ?? -1,
    bdIntF: nf.get('UVDistortion.BlendDistortIntensity') ?? -1,
    bdUvF: nf.get('UVDistortion.BlendDistortUVScaleAndOffset') ?? -1,
    mdIntF: nf.get('UVDistortion.MaskDistortIntensity') ?? -1,
    mdUvF: nf.get('UVDistortion.MaskDistortUVScaleAndOffset') ?? -1,
    aCurF: nf.get('AlphaRemap.AlphaCursor') ?? -1,
    disUvF: nf.get('AlphaRemap.DissolveUVScaleAndOffset') ?? -1,
    gCurF: nf.get('GradientRemap.GradientCursor') ?? -1,
    fCurF: nf.get('Fresnel.FresnelCursor') ?? -1,
    dispDF: nf.get('VertexDisplacement.DisplacementDistance') ?? -1,
    dispUvF: nf.get('VertexDisplacement.DisplacementUVScaleAndOffset') ?? -1,
    atlasF: nf.get('Atlas.TextureID') ?? -1,
    cTexUF: nf.get('CustomTextureU.TextureU') ?? -1,
    decalSzF: nf.get('Decal.DecalSize') ?? nf.get('Decal.Size') ?? -1,
    decalWF: nf.get('Decal.DecalWeight') ?? nf.get('Decal.Weight') ?? -1,
    alphaThreshF: nf.get('Liquid.AlphaThreshold') ?? -1,
  }
  RENDERER_FIELDS_CACHE.set(r, cached)
  return cached
}

function createEmptyRenderParticle(renderer: PkfxRendererDecl): MutablePkfxRenderParticle {
  return {
    renderer,
    x: 0, y: 0, z: 0,
    size: 1, scaleX: 1, scaleY: 1, scaleZ: 1,
    rotation: 0,
    axisX: 0, axisY: 1, axisZ: 0,
    axis2X: 0, axis2Y: 0, axis2Z: 1,
    qx: 0, qy: 0, qz: 0, qw: 1,
    r: 1, g: 1, b: 1, a: 1,
    exposure: 1, physicalIntensity: 1, fade: 1,
    baseContrib: 1, blendContrib: 1,
    baseUv0: 1, baseUv1: 1, baseUv2: 0, baseUv3: 0,
    blendUv0: 1, blendUv1: 1, blendUv2: 0, blendUv3: 0,
    blendMaskUv0: 1, blendMaskUv1: 1, blendMaskUv2: 0, blendMaskUv3: 0,
    alphaMaskUv0: 1, alphaMaskUv1: 1, alphaMaskUv2: 0, alphaMaskUv3: 0,
    blendDistortIntensity: 0,
    blendDistortUv0: 1, blendDistortUv1: 1, blendDistortUv2: 0, blendDistortUv3: 0,
    maskDistortIntensity: 0,
    maskDistortUv0: 1, maskDistortUv1: 1, maskDistortUv2: 0, maskDistortUv3: 0,
    alphaCursorX: 0, alphaCursorY: 0,
    dissolveUv0: 1, dissolveUv1: 1, dissolveUv2: 0, dissolveUv3: 0,
    gradCursorX: 0, gradCursorY: 0,
    fresnelCursor: 0,
    dispDist: 0,
    dispUv0: 1, dispUv1: 1, dispUv2: 0, dispUv3: 0,
    atlasTexId: 0, customTexU: 0,
    ribbonEmitterId: 0, ribbonSeq: 0, ribbonPrevSeq: -1,
    decalSizeX: 1, decalSizeY: 1, decalSizeZ: 1, decalWeight: 1,
    alphaThreshold: 0,
    instanceUid: 0,
    ownerKind: 'missile',
    ownerPreDraw: false,
    ownerGroundLayer: false,
    ownerIsAura: false,
    ownerX: 0, ownerY: 0, ownerZ: 0,
  }
}

function resetRenderParticleDefaults(dst: MutablePkfxRenderParticle, renderer: PkfxRendererDecl): void {
  dst.renderer = renderer
  dst.rotation = 0
  dst.axisX = 0; dst.axisY = 1; dst.axisZ = 0
  dst.axis2X = 0; dst.axis2Y = 0; dst.axis2Z = 1
  dst.qx = 0; dst.qy = 0; dst.qz = 0; dst.qw = 1
  dst.exposure = 1; dst.physicalIntensity = 1
  dst.baseContrib = 1; dst.blendContrib = 1
  dst.baseUv0 = 1; dst.baseUv1 = 1; dst.baseUv2 = 0; dst.baseUv3 = 0
  dst.blendUv0 = 1; dst.blendUv1 = 1; dst.blendUv2 = 0; dst.blendUv3 = 0
  dst.blendMaskUv0 = 1; dst.blendMaskUv1 = 1; dst.blendMaskUv2 = 0; dst.blendMaskUv3 = 0
  dst.alphaMaskUv0 = 1; dst.alphaMaskUv1 = 1; dst.alphaMaskUv2 = 0; dst.alphaMaskUv3 = 0
  dst.blendDistortIntensity = 0
  dst.blendDistortUv0 = 1; dst.blendDistortUv1 = 1; dst.blendDistortUv2 = 0; dst.blendDistortUv3 = 0
  dst.maskDistortIntensity = 0
  dst.maskDistortUv0 = 1; dst.maskDistortUv1 = 1; dst.maskDistortUv2 = 0; dst.maskDistortUv3 = 0
  dst.alphaCursorX = 0; dst.alphaCursorY = 0
  dst.dissolveUv0 = 1; dst.dissolveUv1 = 1; dst.dissolveUv2 = 0; dst.dissolveUv3 = 0
  dst.gradCursorX = 0; dst.gradCursorY = 0
  dst.fresnelCursor = 0
  dst.dispDist = 0
  dst.dispUv0 = 1; dst.dispUv1 = 1; dst.dispUv2 = 0; dst.dispUv3 = 0
  dst.atlasTexId = 0; dst.customTexU = 0
  dst.ribbonEmitterId = 0; dst.ribbonSeq = 0; dst.ribbonPrevSeq = -1
  dst.decalSizeX = 1; dst.decalSizeY = 1; dst.decalSizeZ = 1; dst.decalWeight = 1
  dst.alphaThreshold = 0
}

function lerpTransform(a: PkfxTransform, b: PkfxTransform, t: number): PkfxTransform {
  const mt = 1 - t
  let qx = b.qx
  let qy = b.qy
  let qz = b.qz
  let qw = b.qw
  if (a.qx * qx + a.qy * qy + a.qz * qz + a.qw * qw < 0) {
    qx = -qx
    qy = -qy
    qz = -qz
    qw = -qw
  }
  const rx = a.qx * mt + qx * t
  const ry = a.qy * mt + qy * t
  const rz = a.qz * mt + qz * t
  const rw = a.qw * mt + qw * t
  const qLen = Math.hypot(rx, ry, rz, rw)
  const invQ = qLen > 1e-6 ? 1 / qLen : 1
  return {
    px: a.px * mt + b.px * t,
    py: a.py * mt + b.py * t,
    pz: a.pz * mt + b.pz * t,
    qx: qLen > 1e-6 ? rx * invQ : 0,
    qy: qLen > 1e-6 ? ry * invQ : 0,
    qz: qLen > 1e-6 ? rz * invQ : 0,
    qw: qLen > 1e-6 ? rw * invQ : 1,
    sx: a.sx * mt + b.sx * t,
    sy: a.sy * mt + b.sy * t,
    sz: a.sz * mt + b.sz * t,
  }
}

function hashSeed(seed: number, salt: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca77)) | 0
  h ^= h >>> 15
  h = Math.imul(h, 0xc2b2ae3d) | 0
  h ^= h >>> 16
  return h === 0 ? 0x6d2b79f5 : h
}

function evalPayloadElementInto(
  name: string,
  elem: PkfxPayloadElement,
  u: number,
  emittedCount: number,
  out: [number, number, number, number],
): void {
  // Flag 0x0300 (768) marks PopcornFX auto-incrementing EmittedCount (baseSeq + k).
  if ((elem.flags & 0xff00) === 0x0300 || (name === 'EmittedCount' && elem.s0 === 0 && elem.e0 === 0)) {
    out[0] = emittedCount; out[1] = 0; out[2] = 0; out[3] = 0
    return
  }
  if (elem.isInt) {
    out[0] = u >= 0.5 ? elem.e0 : elem.s0; out[1] = 0; out[2] = 0; out[3] = 0
    return
  }
  // Flag 0x0200 (512/514) marks orientation quaternion shortest-arc nlerp.
  if ((elem.flags & 0xff00) === 0x0200 && elem.lanes === 4) {
    const dot = elem.s0 * elem.e0 + elem.s1 * elem.e1 + elem.s2 * elem.e2 + elem.s3 * elem.e3
    const sign = dot < 0 ? -1 : 1
    const qx = elem.s0 + (elem.e0 * sign - elem.s0) * u
    const qy = elem.s1 + (elem.e1 * sign - elem.s1) * u
    const qz = elem.s2 + (elem.e2 * sign - elem.s2) * u
    const qw = elem.s3 + (elem.e3 * sign - elem.s3) * u
    const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
    out[0] = qx * inv; out[1] = qy * inv; out[2] = qz * inv; out[3] = qw * inv
    return
  }
  if (elem.hasDeriv === true && elem.lanes === 3) {
    const dt = elem.derivDt ?? 0
    const sd0 = elem.sd0 ?? 0
    const sd1 = elem.sd1 ?? 0
    const sd2 = elem.sd2 ?? 0
    const ed0 = elem.ed0 ?? 0
    const ed1 = elem.ed1 ?? 0
    const ed2 = elem.ed2 ?? 0
    const lx = elem.s0 + (elem.e0 - elem.s0) * u
    const ly = elem.s1 + (elem.e1 - elem.s1) * u
    const lz = elem.s2 + (elem.e2 - elem.s2) * u
    if (
      dt > 1e-6 &&
      (sd0 !== 0 || sd1 !== 0 || sd2 !== 0 || ed0 !== 0 || ed1 !== 0 || ed2 !== 0)
    ) {
      const u2 = u * u
      const u3 = u2 * u
      const h00 = 2 * u3 - 3 * u2 + 1
      const h10 = u3 - 2 * u2 + u
      const h01 = -2 * u3 + 3 * u2
      const h11 = u3 - u2
      const hx = h00 * elem.s0 + h10 * (sd0 * dt) + h01 * elem.e0 + h11 * (ed0 * dt)
      const hy = h00 * elem.s1 + h10 * (sd1 * dt) + h01 * elem.e1 + h11 * (ed1 * dt)
      const hz = h00 * elem.s2 + h10 * (sd2 * dt) + h01 * elem.e2 + h11 * (ed2 * dt)
      out[0] = Number.isFinite(hx) ? hx : lx
      out[1] = Number.isFinite(hy) ? hy : ly
      out[2] = Number.isFinite(hz) ? hz : lz
      out[3] = 0
      return
    }
    out[0] = lx; out[1] = ly; out[2] = lz; out[3] = 0
    return
  }
  out[0] = elem.s0 + (elem.e0 - elem.s0) * u
  out[1] = elem.lanes > 1 ? elem.s1 + (elem.e1 - elem.s1) * u : 0
  out[2] = elem.lanes > 2 ? elem.s2 + (elem.e2 - elem.s2) * u : 0
  out[3] = elem.lanes > 3 ? elem.s3 + (elem.e3 - elem.s3) * u : 0
}

interface MutableSoaField {
  readonly isConst: boolean
  readonly lanes: number
  f32: Float32Array
  i32: Int32Array
}

/**
 * Per-layer Structure-of-Arrays (SoA) particle storage.
 * Every non-const field is backed by a single `ArrayBuffer` aliased as
 * `Float32Array` and `Int32Array` for bit-exact mask/float sharing.
 */
export class PkfxLayerPool {
  readonly layer: PkfxLayerDecl
  readonly fields: readonly MutableSoaField[]
  readonly fieldViews: PkfxSoaFieldView[]
  particleUids: Int32Array
  rngStates: Int32Array
  capacity: number
  count = 0

  constructor(layer: PkfxLayerDecl, initialCap = INITIAL_POOL_CAP) {
    this.layer = layer
    this.capacity = Math.max(4, initialCap)
    const fields: MutableSoaField[] = []
    const views: PkfxSoaFieldView[] = []
    for (let i = 0; i < layer.fields.length; i += 1) {
      const f = layer.fields[i]!
      if (f.isConst) {
        const mf: MutableSoaField = {
          isConst: true,
          lanes: f.lanes,
          f32: f.constF32 ?? ZERO_F32_4,
          i32: f.constI32 ?? ZERO_I32_4,
        }
        fields.push(mf)
        views.push(mf)
      } else {
        const buf = new ArrayBuffer(this.capacity * f.lanes * 4)
        const mf: MutableSoaField = {
          isConst: false,
          lanes: f.lanes,
          f32: new Float32Array(buf),
          i32: new Int32Array(buf),
        }
        fields.push(mf)
        views.push(mf)
      }
    }
    this.fields = fields
    this.fieldViews = views
    this.particleUids = new Int32Array(this.capacity)
    this.rngStates = new Int32Array(this.capacity)
  }

  private grow(minCap: number): void {
    let next = this.capacity * 2
    while (next < minCap) next *= 2
    for (let i = 0; i < this.fields.length; i += 1) {
      const mf = this.fields[i]!
      if (mf.isConst) continue
      const buf = new ArrayBuffer(next * mf.lanes * 4)
      const nf = new Float32Array(buf)
      const ni = new Int32Array(buf)
      ni.set(mf.i32.subarray(0, this.count * mf.lanes))
      mf.f32 = nf
      mf.i32 = ni
    }
    const nUids = new Int32Array(next)
    nUids.set(this.particleUids.subarray(0, this.count))
    this.particleUids = nUids
    const nRng = new Int32Array(next)
    nRng.set(this.rngStates.subarray(0, this.count))
    this.rngStates = nRng
    this.capacity = next
  }

  allocate(uid: number, rngSeed: number, effectUid: number): number {
    if (this.count >= this.capacity) {
      this.grow(this.count + 1)
    }
    const idx = this.count
    this.count += 1
    this.particleUids[idx] = uid
    this.rngStates[idx] = rngSeed === 0 ? 0x6d2b79f5 : rngSeed
    for (let i = 0; i < this.fields.length; i += 1) {
      const mf = this.fields[i]!
      if (mf.isConst) continue
      const base = idx * mf.lanes
      for (let k = 0; k < mf.lanes; k += 1) {
        mf.i32[base + k] = 0
      }
    }
    if (this.layer.effectIdField >= 0) {
      const ef = this.fields[this.layer.effectIdField]!
      if (!ef.isConst) {
        ef.i32[idx * ef.lanes] = effectUid
      }
    }
    return idx
  }

  swapRemove(idx: number): void {
    const last = this.count - 1
    if (idx < 0 || idx > last) return
    if (idx !== last) {
      this.particleUids[idx] = this.particleUids[last]!
      this.rngStates[idx] = this.rngStates[last]!
      for (let i = 0; i < this.fields.length; i += 1) {
        const mf = this.fields[i]!
        if (mf.isConst) continue
        const lanes = mf.lanes
        const d = idx * lanes
        const s = last * lanes
        for (let k = 0; k < lanes; k += 1) {
          mf.i32[d + k] = mf.i32[s + k]!
        }
      }
    }
    this.count = last
  }

  readF32(fieldIdx: number, pIdx: number, lane: number, fallback: number): number {
    if (fieldIdx < 0 || fieldIdx >= this.fields.length) return fallback
    const mf = this.fields[fieldIdx]!
    if (lane >= mf.lanes) return fallback
    return mf.isConst ? mf.f32[lane]! : mf.f32[pIdx * mf.lanes + lane]!
  }

  readI32(fieldIdx: number, pIdx: number, lane: number, fallback: number): number {
    if (fieldIdx < 0 || fieldIdx >= this.fields.length) return fallback
    const mf = this.fields[fieldIdx]!
    if (lane >= mf.lanes) return fallback
    return mf.isConst ? mf.i32[lane]! : mf.i32[pIdx * mf.lanes + lane]!
  }

  getInvLife(pIdx: number): number {
    const fi = this.layer.invLifeField
    if (fi < 0) return 0
    const mf = this.fields[fi]!
    return mf.isConst ? mf.f32[0]! : mf.f32[pIdx * mf.lanes]!
  }

  getLifeRatio(pIdx: number): number {
    const fi = this.layer.lifeRatioField
    if (fi < 0) return 0
    const mf = this.fields[fi]!
    return mf.isConst ? mf.f32[0]! : mf.f32[pIdx * mf.lanes]!
  }

  advanceLifeRatio(pIdx: number, dt: number): number {
    const inv = this.getInvLife(pIdx)
    const fi = this.layer.lifeRatioField
    if (fi < 0 || inv <= 0 || !Number.isFinite(inv)) {
      return this.getLifeRatio(pIdx)
    }
    const mf = this.fields[fi]!
    if (mf.isConst) return mf.f32[0]!
    const off = pIdx * mf.lanes
    const next = mf.f32[off]! + dt * inv
    mf.f32[off] = next
    return next
  }

  clear(): void {
    this.count = 0
  }
}

export class PkfxEffectInstance {
  key: string
  readonly effect: PkfxEffectDef
  effectUid: number
  hardKillOnDestroy: boolean
  seed: number
  readonly pools: readonly PkfxLayerPool[]
  readonly attrF32: Float32Array
  readonly attrI32: Int32Array

  age = 0
  stoppedAge = 0
  running = true
  started = false
  teleporting = false
  prevTransform: PkfxTransform
  curTransform: PkfxTransform
  velX = 0
  velY = 0
  velZ = 0
  lastTouchedTick = 0
  /** Scene entity presentation metadata supplied by D2rVfxBridge for layering & selective lights. */
  ownerEntityKey = ''
  ownerKind: 'missile' | 'overlay' | 'monster' | 'player' = 'missile'
  ownerPreDraw = false
  ownerGroundLayer = false
  ownerIsAura = false
  ownerIsLocalPlayer = false
  /** True for non-colliding decorative missiles (`CollideType === 0`) and non-local one-shot overlays. */
  ownerIsDecorative = false
  /** Accumulated `dt` while skipped on alternate frames under high instance load. */
  deferredDt = 0
  /** Per-effect round-robin slot so staggered overlay stepping balances evenly across frames. */
  staggerSlot = 0
  /** Cached layer indices with an actual `type === 1` ribbon renderer. */
  readonly ribbonLayerIndices: readonly number[]
  /** Cached visible layer indices with an enabled `Diablo_Light` renderer. */
  readonly lightLayerIndices: readonly number[]
  /** True when any layer in `effect` declares an actual `type === 1` ribbon renderer. */
  readonly hasRibbonLayer: boolean
  /** True when any visible layer in `effect` declares an enabled `Diablo_Light` renderer. */
  readonly hasLightLayer: boolean
  /** Total live particle count across all layers (visual and non-visual emitters). */
  liveParticleCount = 0
  /** True while this instance is currently live in a `PkfxWorld` (false once removed/pooled). */
  activeInWorld = true
  /** Per-instance cached particle snapshot reused across unstepped/deferred frames. */
  readonly cachedParticles: MutablePkfxRenderParticle[] = []
  cachedParticleCount = 0
  cacheValid = false
  private cachePx = 0
  private cachePy = 0
  private cachePz = 0
  private cacheQx = 0
  private cacheQy = 0
  private cacheQz = 0
  private cacheQw = 1
  private cacheSx = 1
  private cacheSy = 1
  private cacheSz = 1
  private cacheOwnerFlags = -1
  private cacheOwnerKind: 'missile' | 'overlay' | 'monster' | 'player' = 'missile'
  private cacheHadCull = false
  private cacheCullMinX = 0
  private cacheCullMaxX = 0
  private cacheCullMinY = 0
  private cacheCullMaxY = 0
  /** When true, only `Diablo_Light` renderers emit (e.g. 2D sprite Paladin Holy Shield keeps animated `hsh`). */
  lightsOnly = false

  constructor(
    key: string,
    effect: PkfxEffectDef,
    effectUid: number,
    transform: PkfxTransform,
    hardKillOnDestroy: boolean,
    seed: number,
  ) {
    this.key = key
    this.effect = effect
    this.effectUid = effectUid
    this.hardKillOnDestroy = hardKillOnDestroy
    this.seed = seed | 0
    this.prevTransform = transform
    this.curTransform = transform
    this.ribbonLayerIndices = getEffectRibbonLayers(effect)
    this.lightLayerIndices = getEffectLightLayers(effect)
    this.hasRibbonLayer = this.ribbonLayerIndices.length > 0
    this.hasLightLayer = this.lightLayerIndices.length > 0

    const pools: PkfxLayerPool[] = []
    for (let i = 0; i < effect.layers.length; i += 1) {
      pools.push(new PkfxLayerPool(effect.layers[i]!))
    }
    this.pools = pools

    const attrCount = effect.attributes.length
    const buf = new ArrayBuffer(Math.max(1, attrCount) * 16)
    this.attrF32 = new Float32Array(buf)
    this.attrI32 = new Int32Array(buf)
    this.resetAttributes()
  }

  private resetAttributes(): void {
    const attrs = this.effect.attributes
    for (let i = 0; i < attrs.length; i += 1) {
      const a = attrs[i]!
      const base = i * 4
      if (a.isFloat) {
        this.attrF32[base] = a.defaultF32[0]
        this.attrF32[base + 1] = a.defaultF32[1]
        this.attrF32[base + 2] = a.defaultF32[2]
        this.attrF32[base + 3] = a.defaultF32[3]
      } else {
        this.attrI32[base] = a.type === 1 ? (a.defaultI32[0] !== 0 ? -1 : 0) : a.defaultI32[0]
        this.attrI32[base + 1] = a.defaultI32[1]
        this.attrI32[base + 2] = a.defaultI32[2]
        this.attrI32[base + 3] = a.defaultI32[3]
      }
    }
  }

  /** Reinitialize a pooled instance in place, retaining allocated `PkfxLayerPool` TypedArrays. */
  reset(
    key: string,
    effectUid: number,
    transform: PkfxTransform,
    hardKillOnDestroy: boolean,
    seed: number,
  ): void {
    this.key = key
    this.effectUid = effectUid
    this.hardKillOnDestroy = hardKillOnDestroy
    this.seed = seed | 0
    this.age = 0
    this.stoppedAge = 0
    this.running = true
    this.started = false
    this.teleporting = false
    this.prevTransform = transform
    this.curTransform = transform
    this.velX = 0
    this.velY = 0
    this.velZ = 0
    this.lastTouchedTick = 0
    this.ownerEntityKey = ''
    this.ownerKind = 'missile'
    this.ownerPreDraw = false
    this.ownerGroundLayer = false
    this.ownerIsAura = false
    this.ownerIsLocalPlayer = false
    this.ownerIsDecorative = false
    this.deferredDt = 0
    this.lightsOnly = false
    this.liveParticleCount = 0
    this.activeInWorld = true
    this.cacheValid = false
    this.cachedParticleCount = 0
    if (this.cachedParticles.length > MAX_CACHED_PARTICLES_PER_INSTANCE) {
      this.cachedParticles.length = MAX_CACHED_PARTICLES_PER_INSTANCE
    }
    for (let i = 0; i < this.pools.length; i += 1) {
      this.pools[i]!.clear()
    }
    this.resetAttributes()
  }

  hasActiveRibbonParticles(): boolean {
    const idxs = this.ribbonLayerIndices
    for (let i = 0; i < idxs.length; i += 1) {
      if (this.pools[idxs[i]!]!.count > 0) return true
    }
    return false
  }

  matchesCacheState(cullBounds: PkfxCullBounds | undefined): boolean {
    const ct = this.curTransform
    if (
      ct.px !== this.cachePx || ct.py !== this.cachePy || ct.pz !== this.cachePz ||
      ct.qx !== this.cacheQx || ct.qy !== this.cacheQy || ct.qz !== this.cacheQz || ct.qw !== this.cacheQw ||
      ct.sx !== this.cacheSx || ct.sy !== this.cacheSy || ct.sz !== this.cacheSz
    ) {
      return false
    }
    const ownerFlags =
      (this.ownerPreDraw ? 1 : 0) |
      (this.ownerGroundLayer ? 2 : 0) |
      (this.ownerIsAura ? 4 : 0)
    if (ownerFlags !== this.cacheOwnerFlags || this.ownerKind !== this.cacheOwnerKind) {
      return false
    }
    if (this.cacheHadCull) {
      if (cullBounds === undefined) return false
      if (
        cullBounds.camX - cullBounds.halfW < this.cacheCullMinX ||
        cullBounds.camX + cullBounds.halfW > this.cacheCullMaxX ||
        cullBounds.camY - cullBounds.halfH < this.cacheCullMinY ||
        cullBounds.camY + cullBounds.halfH > this.cacheCullMaxY
      ) {
        return false
      }
    }
    return true
  }

  storeCacheState(cullBounds: PkfxCullBounds | undefined, hadCull: boolean): void {
    const ct = this.curTransform
    this.cachePx = ct.px
    this.cachePy = ct.py
    this.cachePz = ct.pz
    this.cacheQx = ct.qx
    this.cacheQy = ct.qy
    this.cacheQz = ct.qz
    this.cacheQw = ct.qw
    this.cacheSx = ct.sx
    this.cacheSy = ct.sy
    this.cacheSz = ct.sz
    this.cacheOwnerFlags =
      (this.ownerPreDraw ? 1 : 0) |
      (this.ownerGroundLayer ? 2 : 0) |
      (this.ownerIsAura ? 4 : 0)
    this.cacheOwnerKind = this.ownerKind
    this.cacheHadCull = hadCull && cullBounds !== undefined
    if (this.cacheHadCull && cullBounds !== undefined) {
      this.cacheCullMinX = cullBounds.camX - cullBounds.halfW
      this.cacheCullMaxX = cullBounds.camX + cullBounds.halfW
      this.cacheCullMinY = cullBounds.camY - cullBounds.halfH
      this.cacheCullMaxY = cullBounds.camY + cullBounds.halfH
    }
    this.cacheValid = true
  }

  setAttrFloat(name: string, v0: number, v1 = 0, v2 = 0, v3 = 0): void {
    const idx = this.effect.attribIndexByName.get(name)
    if (idx === undefined) return
    this.setAttrFloatByIndex(idx, v0, v1, v2, v3)
  }

  setAttrFloatByIndex(idx: number, v0: number, v1 = 0, v2 = 0, v3 = 0): void {
    const a = this.effect.attributes[idx]!
    const base = idx * 4
    if (a.isFloat) {
      this.attrF32[base] = Number.isFinite(v0) ? v0 : 0
      this.attrF32[base + 1] = Number.isFinite(v1) ? v1 : 0
      this.attrF32[base + 2] = Number.isFinite(v2) ? v2 : 0
      this.attrF32[base + 3] = Number.isFinite(v3) ? v3 : 0
    } else {
      this.setAttrIntByIndex(idx, v0 | 0, v1 | 0, v2 | 0, v3 | 0)
    }
  }

  setAttrInt(name: string, v0: number, v1 = 0, v2 = 0, v3 = 0): void {
    const idx = this.effect.attribIndexByName.get(name)
    if (idx === undefined) return
    this.setAttrIntByIndex(idx, v0, v1, v2, v3)
  }

  setAttrIntByIndex(idx: number, v0: number, v1 = 0, v2 = 0, v3 = 0): void {
    const a = this.effect.attributes[idx]!
    const base = idx * 4
    if (a.type === 1) {
      this.attrI32[base] = v0 !== 0 ? -1 : 0
      this.attrI32[base + 1] = 0
      this.attrI32[base + 2] = 0
      this.attrI32[base + 3] = 0
    } else if (a.isFloat) {
      this.attrF32[base] = v0
      this.attrF32[base + 1] = v1
      this.attrF32[base + 2] = v2
      this.attrF32[base + 3] = v3
    } else {
      this.attrI32[base] = v0 | 0
      this.attrI32[base + 1] = v1 | 0
      this.attrI32[base + 2] = v2 | 0
      this.attrI32[base + 3] = v3 | 0
    }
  }

  getTotalParticles(): number {
    return this.liveParticleCount
  }
}

export class PkfxWorld {
  private budgets: PkfxWorldBudgets
  private readonly instances = new Map<string, PkfxEffectInstance>()
  private readonly stoppedInstances = new Set<PkfxEffectInstance>()
  private readonly instancePool = new WeakMap<PkfxEffectDef, PkfxEffectInstance[]>()
  private _pooledInstanceReuses = 0
  private readonly vm = new PkfxVm()
  private readonly emittedScratch: PkfxSpawnPacket[] = []
  private readonly spawnPoolA: PendingSpawn[] = []
  private readonly spawnPoolB: PendingSpawn[] = []
  private spawnCountA = 0
  private readonly substepStartsScratch: SubstepStart[] = []
  private readonly toRemoveScratch: string[] = []
  private readonly incomingPayloadScratch: MutableIncomingPayload = {
    emittedCount: 0,
    spawnCount: 0,
    lifeRatio: 0,
    valuesByName: new Map<string, [number, number, number, number]>(),
  }
  private readonly incomingTuplePool: [number, number, number, number][] = []
  private readonly lightPool: MutablePkfxLightOutput[] = []
  private readonly effectStaggerCursor = new WeakMap<PkfxEffectDef, number>()
  private readonly boundAllocUid = (): number => this.allocUid()
  private execCtx: PkfxVmExecContext | null = null
  private nextUid = 1
  private stepFrame = 0
  private totalVisualParticles = 0
  private totalAllParticles = 0
  private _cachedCollectHits = 0
  private collectParticlesCulledFlag = false

  constructor(budgets: PkfxWorldBudgets = PKFX_BUDGET_2X) {
    this.budgets = budgets
  }

  get pooledInstanceReuses(): number {
    return this._pooledInstanceReuses
  }

  get cachedCollectHits(): number {
    return this._cachedCollectHits
  }

  setBudgets(budgets: PkfxWorldBudgets): void {
    this.budgets = budgets
  }

  get instanceCount(): number {
    return this.instances.size
  }

  get particleCount(): number {
    return this.totalVisualParticles
  }

  get allParticleCount(): number {
    return this.totalAllParticles
  }

  getInstance(key: string): PkfxEffectInstance | undefined {
    return this.instances.get(key)
  }

  hasInstance(key: string): boolean {
    return this.instances.has(key)
  }

  /** Fast O(1) check for whether `spawnEffect` can accept a new instance (free slot or evictable stopped instance). */
  canSpawn(): boolean {
    return this.instances.size < this.budgets.maxInstances || this.stoppedInstances.size > 0
  }

  keys(): IterableIterator<string> {
    return this.instances.keys()
  }

  spawnEffect(
    key: string,
    effect: PkfxEffectDef,
    transform: PkfxTransform,
    hardKillOnDestroy: boolean,
    seed: number,
  ): PkfxEffectInstance | null {
    const existing = this.instances.get(key)
    if (existing !== undefined) {
      existing.curTransform = transform
      return existing
    }
    if (this.instances.size >= this.budgets.maxInstances) {
      // Evict oldest stopped instance in O(1); otherwise drop spawn gracefully.
      let evicted = false
      for (const victim of this.stoppedInstances) {
        this.stoppedInstances.delete(victim)
        if (!victim.running && victim.activeInWorld) {
          this.removeInstance(victim.key, victim)
          evicted = true
          break
        }
      }
      if (!evicted) return null
    }
    const uid = this.allocUid()
    const bucket = this.instancePool.get(effect)
    const recycled = bucket !== undefined && bucket.length > 0 ? bucket.pop() : undefined
    let inst: PkfxEffectInstance
    if (recycled !== undefined) {
      recycled.reset(key, uid, transform, hardKillOnDestroy, seed)
      inst = recycled
      this._pooledInstanceReuses += 1
    } else {
      inst = new PkfxEffectInstance(key, effect, uid, transform, hardKillOnDestroy, seed)
    }
    const prevSlot = this.effectStaggerCursor.get(effect) ?? 0
    this.effectStaggerCursor.set(effect, (prevSlot + 1) | 0)
    inst.staggerSlot = prevSlot
    this.instances.set(key, inst)
    return inst
  }

  updateEffectTransform(key: string, transform: PkfxTransform): PkfxEffectInstance | undefined {
    const inst = this.instances.get(key)
    if (inst === undefined) return undefined
    inst.curTransform = transform
    return inst
  }

  stopEffect(key: string): void {
    const inst = this.instances.get(key)
    if (inst === undefined) return
    if (inst.hardKillOnDestroy) {
      this.removeInstance(key, inst)
    } else if (inst.running) {
      inst.running = false
      this.stoppedInstances.add(inst)
    }
  }

  /** Gracefully stop an instance even when `hardKillOnDestroy === true` (e.g. multi-aura 2s cycling). */
  softStopEffect(key: string): void {
    const inst = this.instances.get(key)
    if (inst === undefined) return
    if (inst.running) {
      inst.running = false
      this.stoppedInstances.add(inst)
    }
  }

  /** Revive a soft-stopped live instance cleanly without resetting from t=0 or leaving it in the eviction queue. */
  reviveEffect(inst: PkfxEffectInstance): void {
    if (!inst.running) {
      inst.running = true
      inst.stoppedAge = 0
      this.stoppedInstances.delete(inst)
    }
  }

  killEffect(key: string): void {
    const inst = this.instances.get(key)
    if (inst !== undefined) {
      this.removeInstance(key, inst)
    }
  }

  clear(): void {
    for (const inst of this.instances.values()) {
      inst.activeInWorld = false
      inst.liveParticleCount = 0
      inst.cacheValid = false
      inst.cachedParticleCount = 0
    }
    this.instances.clear()
    this.stoppedInstances.clear()
    this.stepFrame = 0
    this.totalVisualParticles = 0
    this.totalAllParticles = 0
  }

  private shouldDeferInstance(
    inst: PkfxEffectInstance,
    instanceCount: number,
    cullBounds: PkfxCullBounds | undefined,
  ): 0 | 1 | 2 {
    if (
      !inst.started ||
      inst.liveParticleCount === 0 ||
      inst.ownerIsLocalPlayer
    ) {
      return 0
    }
    if (inst.hasActiveRibbonParticles()) {
      // Preserve full-rate stepping for ribbons under normal/heavy combat; only stagger 2-way
      // during extreme barrages (>4096 live visual particles) with exact accumulated `deferredDt`
      // so `drainSpawns` continues interpolating sub-frame trail links between `prevTransform` and `curTransform`.
      if (this.totalVisualParticles <= EXTREME_STAGGER_PARTICLE_THRESHOLD) return 0
      return ((inst.staggerSlot + this.stepFrame) & 1) !== 0 ? 1 : 0
    }
    const isOverlayOrAura = inst.ownerKind === 'overlay' || inst.ownerIsAura
    const isDecorativeMissile = !isOverlayOrAura && inst.ownerKind === 'missile' && inst.ownerIsDecorative
    if (isOverlayOrAura) {
      if (instanceCount <= STAGGER_OVERLAY_INSTANCE_THRESHOLD) return 0
      if (instanceCount > CULL_OVERLAY_INSTANCE_THRESHOLD && cullBounds !== undefined) {
        const ct = inst.curTransform
        const wx = (ct.px - ct.pz) * 8
        const wy = (ct.px + ct.pz) * 4 - ct.py * PKFX_PX_PER_FOOT_Y
        if (Math.abs(wx - cullBounds.camX) > cullBounds.halfW || Math.abs(wy - cullBounds.camY) > cullBounds.halfH) {
          return 2
        }
      }
      const mask = instanceCount > STAGGER_4WAY_OVERLAY_INSTANCE_THRESHOLD ? 3 : 1
      return ((inst.staggerSlot + this.stepFrame) & mask) !== 0 ? 1 : 0
    }
    if (isDecorativeMissile) {
      if (instanceCount <= STAGGER_DECORATIVE_MISSILE_THRESHOLD) return 0
      if (cullBounds !== undefined) {
        const ct = inst.curTransform
        const wx = (ct.px - ct.pz) * 8
        const wy = (ct.px + ct.pz) * 4 - ct.py * PKFX_PX_PER_FOOT_Y
        if (Math.abs(wx - cullBounds.camX) > cullBounds.halfW || Math.abs(wy - cullBounds.camY) > cullBounds.halfH) {
          return 2
        }
      }
      const mask = instanceCount > STAGGER_4WAY_DECORATIVE_MISSILE_THRESHOLD ? 3 : 1
      return ((inst.staggerSlot + this.stepFrame) & mask) !== 0 ? 1 : 0
    }
    if (this.totalVisualParticles > EXTREME_STAGGER_PARTICLE_THRESHOLD) {
      return ((inst.staggerSlot + this.stepFrame) & 1) !== 0 ? 1 : 0
    }
    return 0
  }

  step(rawDt: number, view: PkfxViewFrame = DEFAULT_VIEW_FRAME, cullBounds?: PkfxCullBounds): void {
    this.stepFrame = (this.stepFrame + 1) | 0
    const clamped = Number.isFinite(rawDt) ? Math.min(MAX_STEP_DT, Math.max(0, rawDt)) : 0
    // Cap to a single substep when particle load is high to avoid 3-4x VM pile-up below 24 FPS.
    if (this.totalVisualParticles <= HIGH_LOAD_PARTICLE_THRESHOLD && clamped > MAX_SUBSTEP_DT + 1e-5) {
      const substeps = Math.max(2, Math.ceil(clamped / MAX_SUBSTEP_DT))
      const subDt = clamped / substeps
      // Interpolate each non-teleporting instance's curTransform across substeps so
      // distance-driven trail ribbons receive smooth motion on every substep instead
      // of jumping on substep 0 and stalling on substep 1..N-1.
      const starts = this.substepStartsScratch
      const instCount = this.instances.size
      let startCount = 0
      for (const inst of this.instances.values()) {
        if (!inst.started || this.shouldDeferInstance(inst, instCount, cullBounds) !== 0) continue
        const p = inst.prevTransform
        const c = inst.curTransform
        const dx = c.px - p.px
        const dy = c.py - p.py
        const dz = c.pz - p.pz
        const distSq = dx * dx + dy * dy + dz * dz
        if (distSq > 1e-8 && distSq <= TELEPORT_DIST_SQ) {
          let entry = starts[startCount]
          if (entry === undefined) {
            entry = { inst, prev: p, target: c }
            starts.push(entry)
          } else {
            entry.inst = inst
            entry.prev = p
            entry.target = c
          }
          startCount += 1
        }
      }
      for (let s = 0; s < substeps; s += 1) {
        const frac = (s + 1) / substeps
        for (let i = 0; i < startCount; i += 1) {
          const item = starts[i]!
          item.inst.curTransform = s === substeps - 1 ? item.target : lerpTransform(item.prev, item.target, frac)
        }
        this.stepSub(subDt, view, cullBounds)
      }
    } else {
      this.stepSub(clamped, view, cullBounds)
    }
  }

  /**
   * Kick an unstarted instance at its spawn origin before updating `curTransform` to its
   * current mid-flight position. Preserves true `distance(curPos, spawnOrigin)` for radial
   * bursts (e.g. `electric_nova_missile`) when simulation ticks run ahead of the first draw.
   */
  primeInstanceAtOrigin(
    inst: PkfxEffectInstance,
    targetTransform: PkfxTransform,
    view: PkfxViewFrame = DEFAULT_VIEW_FRAME,
  ): void {
    if (!inst.started) {
      this.stepSingleInstance(inst, 1 / 60, view)
    }
    inst.prevTransform = targetTransform
    inst.curTransform = targetTransform
  }

  private allocUid(): number {
    const u = this.nextUid
    this.nextUid = (u + 1) | 0
    if (this.nextUid <= 0) this.nextUid = 1
    return u
  }

  private removeInstance(key: string, inst: PkfxEffectInstance): void {
    let poolable = true
    for (let i = 0; i < inst.pools.length; i += 1) {
      const p = inst.pools[i]!
      if (p.count > 0) {
        this.totalAllParticles -= p.count
        if (p.layer.renderers.length > 0) {
          this.totalVisualParticles -= p.count
        }
        p.clear()
      }
      if (p.capacity > MAX_POOLED_LAYER_CAP) {
        poolable = false
      }
    }
    inst.liveParticleCount = 0
    inst.activeInWorld = false
    inst.cacheValid = false
    inst.cachedParticleCount = 0
    if (inst.cachedParticles.length > MAX_CACHED_PARTICLES_PER_INSTANCE) {
      inst.cachedParticles.length = MAX_CACHED_PARTICLES_PER_INSTANCE
    }
    this.instances.delete(key)
    this.stoppedInstances.delete(inst)
    if (poolable) {
      let bucket = this.instancePool.get(inst.effect)
      if (bucket === undefined) {
        bucket = []
        this.instancePool.set(inst.effect, bucket)
      }
      if (bucket.length < MAX_POOLED_INSTANCES_PER_EFFECT) {
        bucket.push(inst)
      }
    }
  }

  private allocPendingSpawn(pool: PendingSpawn[], index: number): PendingSpawn {
    let req = pool[index]
    if (req === undefined) {
      req = {
        layerIdx: 0,
        count: 0,
        baseSeq: 0,
        emitterUid: 0,
        parentLifeRatio: 0,
        parentIsInstant: false,
        tStart: 1,
        tStep: 0,
        payloadNames: [],
        payloadElems: [],
        payloadCount: 0,
      }
      pool.push(req)
    }
    return req
  }

  private makeExecContext(
    inst: PkfxEffectInstance,
    pool: PkfxLayerPool,
    dt: number,
    view: PkfxViewFrame,
    spawnT: number,
    incomingPayload: PkfxIncomingPayload | null,
  ): PkfxVmExecContext {
    const maxCurlOctaves =
      this.totalVisualParticles > EXTREME_LOAD_PARTICLE_THRESHOLD
        ? EXTREME_LOAD_CURL_OCTAVES
        : this.totalVisualParticles > HIGH_LOAD_PARTICLE_THRESHOLD
          ? HIGH_LOAD_CURL_OCTAVES
          : 8
    let ctx = this.execCtx
    if (ctx === null) {
      ctx = {
        effect: inst.effect,
        layer: pool.layer,
        fieldViews: pool.fieldViews,
        particleIndex: 0,
        particleUid: 0,
        effectUid: inst.effectUid,
        attrF32: inst.attrF32,
        attrI32: inst.attrI32,
        dt,
        sceneDt: dt,
        age: inst.age,
        running: inst.running,
        teleporting: inst.teleporting,
        prevTransform: inst.prevTransform,
        curTransform: inst.curTransform,
        spawnT,
        velX: inst.velX,
        velY: inst.velY,
        velZ: inst.velZ,
        view,
        rngState: 0,
        incomingPayload,
        killed: false,
        nextAllocUid: this.boundAllocUid,
        emittedPackets: this.emittedScratch,
        maxCurlOctaves,
      }
      this.execCtx = ctx
      return ctx
    }
    ctx.effect = inst.effect
    ctx.layer = pool.layer
    ctx.fieldViews = pool.fieldViews
    ctx.particleIndex = 0
    ctx.particleUid = 0
    ctx.effectUid = inst.effectUid
    ctx.attrF32 = inst.attrF32
    ctx.attrI32 = inst.attrI32
    ctx.dt = dt
    ctx.sceneDt = dt
    ctx.age = inst.age
    ctx.running = inst.running
    ctx.teleporting = inst.teleporting
    ctx.prevTransform = inst.prevTransform
    ctx.curTransform = inst.curTransform
    ctx.spawnT = spawnT
    ctx.velX = inst.velX
    ctx.velY = inst.velY
    ctx.velZ = inst.velZ
    ctx.view = view
    ctx.rngState = 0
    ctx.incomingPayload = incomingPayload
    ctx.killed = false
    ctx.maxCurlOctaves = maxCurlOctaves
    return ctx
  }

  private enqueuePackets(
    inst: PkfxEffectInstance,
    emitterLayer: PkfxLayerDecl,
    packets: readonly PkfxSpawnPacket[],
    destPool: PendingSpawn[],
    destCount: number,
    parentIsInstant: boolean,
  ): number {
    let count = destCount
    for (let i = 0; i < packets.length; i += 1) {
      const pkt = packets[i]!
      if (pkt.count <= 0) continue
      const slotIdx = emitterLayer.outEventToSlot[pkt.outEventIdx]
      if (slotIdx === undefined || slotIdx < 0) continue
      const slot = inst.effect.eventSlots[slotIdx]
      if (slot === undefined) continue
      const receivers = slot.receiverLayerIndices
      const tStart = pkt.tStart !== undefined && Number.isFinite(pkt.tStart) ? pkt.tStart : 1
      const tStep = pkt.tStep !== undefined && Number.isFinite(pkt.tStep) ? pkt.tStep : 0
      for (let r = 0; r < receivers.length; r += 1) {
        const recvLayerIdx = receivers[r]!
        if (recvLayerIdx < 0 || recvLayerIdx >= inst.pools.length) continue
        const req = this.allocPendingSpawn(destPool, count)
        count += 1
        req.layerIdx = recvLayerIdx
        req.count = pkt.count
        req.baseSeq = pkt.baseSeq
        req.emitterUid = pkt.emitterUid
        req.parentLifeRatio = pkt.parentLifeRatio
        req.parentIsInstant = parentIsInstant
        req.tStart = tStart
        req.tStep = tStep
        let pc = 0
        if (pkt.elementsByName.size > 0) {
          // Copy element scalars out of the VM's pooled scratch buffers so subsequent VM executions cannot overwrite them.
          for (const [pname, elem] of pkt.elementsByName.entries()) {
            req.payloadNames[pc] = pname
            let dst = req.payloadElems[pc]
            if (dst === undefined) {
              dst = {
                lanes: 0, isInt: false, flags: 0,
                s0: 0, s1: 0, s2: 0, s3: 0,
                e0: 0, e1: 0, e2: 0, e3: 0,
                hasDeriv: undefined, sd0: undefined, sd1: undefined, sd2: undefined,
                ed0: undefined, ed1: undefined, ed2: undefined, derivDt: undefined,
              }
              req.payloadElems.push(dst)
            }
            dst.lanes = elem.lanes
            dst.isInt = elem.isInt
            dst.flags = elem.flags
            dst.s0 = elem.s0
            dst.s1 = elem.s1
            dst.s2 = elem.s2
            dst.s3 = elem.s3
            dst.e0 = elem.e0
            dst.e1 = elem.e1
            dst.e2 = elem.e2
            dst.e3 = elem.e3
            dst.hasDeriv = elem.hasDeriv
            if (elem.hasDeriv === true) {
              dst.sd0 = elem.sd0
              dst.sd1 = elem.sd1
              dst.sd2 = elem.sd2
              dst.ed0 = elem.ed0
              dst.ed1 = elem.ed1
              dst.ed2 = elem.ed2
              dst.derivDt = elem.derivDt
            }
            pc += 1
          }
        }
        req.payloadCount = pc
      }
    }
    return count
  }

  private drainSpawns(inst: PkfxEffectInstance, view: PkfxViewFrame, sceneDt: number): void {
    let cur = this.spawnPoolA
    let next = this.spawnPoolB
    let curCount = this.spawnCountA
    for (let depth = 0; depth < MAX_SPAWN_DEPTH && curCount > 0; depth += 1) {
      let nextCount = 0
      for (let qi = 0; qi < curCount; qi += 1) {
        const req = cur[qi]!
        const pool = inst.pools[req.layerIdx]!
        const layer = pool.layer
        const isVisual = layer.renderers.length > 0
        const spawnBlob = layer.spawn
        const evolveBlob = layer.evolve

        for (let k = 0; k < req.count; k += 1) {
          if (isVisual && this.totalVisualParticles >= this.budgets.maxParticles) {
            break
          }
          if (!isVisual && this.totalAllParticles >= this.budgets.maxParticles + 512) {
            break
          }
          const uid = this.allocUid()
          const rngSeed = hashSeed(inst.seed ^ uid, (req.layerIdx << 16) ^ (req.baseSeq + k))
          const pIdx = pool.allocate(uid, rngSeed, inst.effectUid)
          inst.liveParticleCount += 1
          this.totalAllParticles += 1
          if (isVisual) this.totalVisualParticles += 1

          // Populate ribbon chain links whenever the layer has builtin ribbon fields (4 & 5).
          if (layer.ribbonIdField >= 0) {
            const rf = pool.fields[layer.ribbonIdField]!
            if (!rf.isConst && rf.lanes >= 2) {
              const base = pIdx * rf.lanes
              rf.i32[base] = req.emitterUid
              rf.i32[base + 1] = req.baseSeq + k
            }
          }
          if (layer.ribbonPrevIdField >= 0) {
            const pf = pool.fields[layer.ribbonPrevIdField]!
            if (!pf.isConst && pf.lanes >= 2) {
              const base = pIdx * pf.lanes
              pf.i32[base] = req.emitterUid
              pf.i32[base + 1] = req.baseSeq + k - 1
            }
          }

          // Continuous emitters (distance/time Generate) distribute spawns at exact sub-frame
          // fractions `tStart + k * tStep` within `(0, 1]` and age each particle by `(1 - u) * sceneDt`
          // so trail vertices get monotonic `lifeRatio` / `CustomTextureU` instead of duplicating flat UVs.
          // Instant EventMultiplier bursts (e.g. lightning bolts) span `[0, 1]` spatially at `subAge = 0`.
          const useSubFrameTiming = !req.parentIsInstant && (req.tStep > 0 || req.tStart < 1)
          const u = useSubFrameTiming
            ? Math.max(0, Math.min(1, req.tStart + k * req.tStep))
            : req.count > 1
              ? k / (req.count - 1)
              : 1
          const emittedCount = req.baseSeq + k
          let incoming: PkfxIncomingPayload | null = null
          if (layer.inEvent !== null && (req.payloadCount > 0 || layer.inEvent.payloads.length > 0)) {
            const inc = this.incomingPayloadScratch
            const valuesByName = inc.valuesByName
            valuesByName.clear()
            for (let pi = 0; pi < req.payloadCount; pi += 1) {
              let tuple = this.incomingTuplePool[pi]
              if (tuple === undefined) {
                tuple = [0, 0, 0, 0]
                this.incomingTuplePool.push(tuple)
              }
              const pname = req.payloadNames[pi]!
              evalPayloadElementInto(pname, req.payloadElems[pi]!, u, emittedCount, tuple)
              valuesByName.set(pname, tuple)
            }
            inc.emittedCount = emittedCount
            inc.spawnCount = req.count
            inc.lifeRatio = req.parentLifeRatio
            incoming = inc
          }

          let killed = false
          if (spawnBlob !== null) {
            this.emittedScratch.length = 0
            const ctx = this.makeExecContext(inst, pool, sceneDt, view, u, incoming)
            ctx.particleIndex = pIdx
            ctx.particleUid = uid
            ctx.rngState = pool.rngStates[pIdx]!
            this.vm.execute(spawnBlob, ctx)
            pool.rngStates[pIdx] = ctx.rngState
            if (this.emittedScratch.length > 0) {
              const spInv = pool.getInvLife(pIdx)
              nextCount = this.enqueuePackets(
                inst,
                layer,
                this.emittedScratch,
                next,
                nextCount,
                spInv >= INSTANT_INV_LIFE || !Number.isFinite(spInv),
              )
            }
            if (ctx.killed) killed = true
          }

          const preInvLife = pool.getInvLife(pIdx)
          const isInstantChild = preInvLife >= INSTANT_INV_LIFE || !Number.isFinite(preInvLife)
          if (useSubFrameTiming && !isInstantChild && sceneDt > 0 && u < 0.9999 && preInvLife > 0) {
            pool.advanceLifeRatio(pIdx, (1 - u) * sceneDt)
          }

          // Run initial evolve pass with dt=0 so renderer outputs, instant EventMultipliers,
          // and spawn-killed one-shot router layers (e.g. WeaponState==0) emit on frame 0
          // before being retired below.
          if (evolveBlob !== null) {
            this.emittedScratch.length = 0
            const ctx = this.makeExecContext(inst, pool, 0, view, u, incoming)
            ctx.particleIndex = pIdx
            ctx.particleUid = uid
            ctx.rngState = pool.rngStates[pIdx]!
            this.vm.execute(evolveBlob, ctx)
            pool.rngStates[pIdx] = ctx.rngState
            if (this.emittedScratch.length > 0) {
              const evInv = pool.getInvLife(pIdx)
              nextCount = this.enqueuePackets(
                inst,
                layer,
                this.emittedScratch,
                next,
                nextCount,
                evInv >= INSTANT_INV_LIFE || !Number.isFinite(evInv),
              )
            }
            if (ctx.killed) killed = true
          }

          // Instant bursts (e.g. EventMultiplier with invLife = 1e30) emit once and die immediately.
          const invLife = pool.getInvLife(pIdx)
          const lr = pool.getLifeRatio(pIdx)
          if (killed || lr >= 1.0 || invLife >= INSTANT_INV_LIFE || !Number.isFinite(invLife)) {
            pool.swapRemove(pIdx)
            inst.liveParticleCount -= 1
            this.totalAllParticles -= 1
            if (isVisual) this.totalVisualParticles -= 1
          }
        }
      }
      const swap = cur
      cur = next
      next = swap
      curCount = nextCount
    }
    this.spawnCountA = 0
  }

  private stepSingleInstance(inst: PkfxEffectInstance, dt: number, view: PkfxViewFrame): void {
    this.spawnCountA = 0

    if (!inst.started) {
      inst.started = true
      inst.cacheValid = false
      inst.prevTransform = inst.curTransform
      inst.velX = 0
      inst.velY = 0
      inst.velZ = 0
      inst.teleporting = false
      for (let i = 0; i < inst.effect.startEventSlots.length; i += 1) {
        const slotIdx = inst.effect.startEventSlots[i]!
        const slot = inst.effect.eventSlots[slotIdx]
        if (slot === undefined) continue
        for (let r = 0; r < slot.receiverLayerIndices.length; r += 1) {
          const rl = slot.receiverLayerIndices[r]!
          if (rl >= 0 && rl < inst.pools.length) {
            const req = this.allocPendingSpawn(this.spawnPoolA, this.spawnCountA)
            this.spawnCountA += 1
            req.layerIdx = rl
            req.count = 1
            req.baseSeq = 0
            req.emitterUid = inst.effectUid
            req.parentLifeRatio = 0
            req.parentIsInstant = true
            req.tStart = 1
            req.tStep = 0
            req.payloadCount = 0
          }
        }
      }
      this.drainSpawns(inst, view, dt)
      if (!inst.running) {
        inst.stoppedAge += dt
      }
      if (inst.liveParticleCount === 0) {
        inst.cachedParticleCount = 0
      }
    } else if (inst.liveParticleCount === 0) {
      // Once started, delayed/periodic emitters stay alive as particles inside `inst.pools`.
      // Zero live particles across all layers means no layer can evolve or emit further spawns.
      inst.age += dt
      if (!inst.running) {
        inst.stoppedAge += dt
      }
      inst.velX = 0
      inst.velY = 0
      inst.velZ = 0
      inst.teleporting = false
      inst.prevTransform = inst.curTransform
    } else {
      inst.cacheValid = false
      const dx = inst.curTransform.px - inst.prevTransform.px
      const dy = inst.curTransform.py - inst.prevTransform.py
      const dz = inst.curTransform.pz - inst.prevTransform.pz
      inst.teleporting = dx * dx + dy * dy + dz * dz > TELEPORT_DIST_SQ
      if (dt > 1e-6 && !inst.teleporting) {
        const invDt = 1 / dt
        inst.velX = dx * invDt
        inst.velY = dy * invDt
        inst.velZ = dz * invDt
      } else {
        inst.velX = 0
        inst.velY = 0
        inst.velZ = 0
      }
      inst.age += dt
      if (!inst.running) {
        inst.stoppedAge += dt
      }

      // Evolve existing particles across all layers
      for (let li = 0; li < inst.pools.length; li += 1) {
        const pool = inst.pools[li]!
        if (pool.count === 0) continue
        const layer = pool.layer
        const isVisual = layer.renderers.length > 0
        const evolveBlob = layer.evolve
        const ctx = evolveBlob !== null ? this.makeExecContext(inst, pool, dt, view, 1, null) : null
        let i = 0
        while (i < pool.count) {
          const lr = pool.advanceLifeRatio(i, dt)
          let killed = false
          if (ctx !== null && evolveBlob !== null) {
            this.emittedScratch.length = 0
            ctx.particleIndex = i
            ctx.particleUid = pool.particleUids[i]!
            ctx.rngState = pool.rngStates[i]!
            ctx.killed = false
            this.vm.execute(evolveBlob, ctx)
            pool.rngStates[i] = ctx.rngState
            if (this.emittedScratch.length > 0) {
              const pInv = pool.getInvLife(i)
              this.spawnCountA = this.enqueuePackets(
                inst,
                layer,
                this.emittedScratch,
                this.spawnPoolA,
                this.spawnCountA,
                pInv >= INSTANT_INV_LIFE || !Number.isFinite(pInv),
              )
            }
            if (ctx.killed) killed = true
          }
          const postLr = pool.getLifeRatio(i)
          if (killed || lr >= 1.0 || postLr >= 1.0 || !Number.isFinite(postLr)) {
            pool.swapRemove(i)
            inst.liveParticleCount -= 1
            this.totalAllParticles -= 1
            if (isVisual) this.totalVisualParticles -= 1
          } else {
            i += 1
          }
        }
      }

      if (this.spawnCountA > 0) {
        this.drainSpawns(inst, view, dt)
      }
      if (inst.liveParticleCount === 0) {
        inst.cachedParticleCount = 0
      }
      inst.prevTransform = inst.curTransform
    }
  }

  private stepSub(dt: number, view: PkfxViewFrame, cullBounds?: PkfxCullBounds): void {
    const toRemove = this.toRemoveScratch
    toRemove.length = 0
    const instCount = this.instances.size
    for (const [key, inst] of this.instances.entries()) {
      const defer = this.shouldDeferInstance(inst, instCount, cullBounds)
      if (defer === 2) {
        inst.deferredDt = 0
        inst.prevTransform = inst.curTransform
        if (!inst.running) {
          inst.stoppedAge += dt
          if (inst.liveParticleCount === 0 || inst.stoppedAge >= MAX_STOPPED_GRACE_SEC) {
            toRemove.push(key)
          }
        }
        continue
      }
      if (defer === 1) {
        inst.deferredDt = Math.min(MAX_DEFERRED_DT, inst.deferredDt + dt)
        continue
      }
      let effDt = dt
      if (inst.deferredDt > 0) {
        effDt = Math.min(MAX_DEFERRED_DT, dt + inst.deferredDt)
        inst.deferredDt = 0
      }
      this.stepSingleInstance(inst, effDt, view)

      if (!inst.running && (inst.liveParticleCount === 0 || inst.stoppedAge >= MAX_STOPPED_GRACE_SEC)) {
        toRemove.push(key)
      }
    }

    for (let i = 0; i < toRemove.length; i += 1) {
      const k = toRemove[i]!
      const inst = this.instances.get(k)
      if (inst !== undefined) {
        this.removeInstance(k, inst)
      }
    }
    toRemove.length = 0
  }

  collectRenderables(
    outParticles: PkfxRenderParticle[],
    outLights: PkfxLightOutput[],
    focusX?: number,
    focusZ?: number,
  ): void {
    this.collectRenderablesInternal(outParticles, outLights, false, focusX, focusZ)
  }

  /**
   * Zero-allocation render extraction reusing pooled monomorphic `PkfxRenderParticle` slots owned by
   * this world. Callers must consume `outParticles` before the next `collectRenderablesPooled` call.
   */
  collectRenderablesPooled(
    outParticles: PkfxRenderParticle[],
    outLights: PkfxLightOutput[],
    focusX?: number,
    focusZ?: number,
    cullBounds?: PkfxCullBounds,
  ): void {
    this.collectRenderablesInternal(outParticles, outLights, true, focusX, focusZ, cullBounds)
  }

  private collectInstanceLights(
    inst: PkfxEffectInstance,
    outLights: PkfxLightOutput[],
    usePool: boolean,
    lightPoolCursor: number,
  ): number {
    let cursor = lightPoolCursor
    const idxs = inst.lightLayerIndices
    for (let i = 0; i < idxs.length; i += 1) {
      const pool = inst.pools[idxs[i]!]!
      const count = pool.count
      if (count === 0) continue
      const renderers = pool.layer.renderers
      for (let ri = 0; ri < renderers.length; ri += 1) {
        const r = renderers[ri]!
        if (r.type === 5 && r.material === 'Diablo_Light' && r.props.enableRendering) {
          cursor = this.collectLights(inst, pool, r, count, outLights, usePool, cursor)
        }
      }
    }
    return cursor
  }

  private collectRenderablesInternal(
    outParticles: PkfxRenderParticle[],
    outLights: PkfxLightOutput[],
    usePool: boolean,
    focusX?: number,
    focusZ?: number,
    cullBounds?: PkfxCullBounds,
  ): void {
    outParticles.length = 0
    outLights.length = 0
    const maxLights = this.budgets.maxLights
    let lightPoolCursor = 0
    const hasCull = cullBounds !== undefined
    const cullCamX = hasCull ? cullBounds.camX : 0
    const cullCamY = hasCull ? cullBounds.camY : 0
    const cullHalfW = hasCull ? cullBounds.halfW : 0
    const cullHalfH = hasCull ? cullBounds.halfH : 0

    for (const inst of this.instances.values()) {
      if (inst.liveParticleCount === 0) continue
      if (inst.lightsOnly) {
        if (inst.hasLightLayer) {
          lightPoolCursor = this.collectInstanceLights(inst, outLights, usePool, lightPoolCursor)
        }
        continue
      }
      if (usePool && inst.cacheValid && inst.matchesCacheState(cullBounds)) {
        this._cachedCollectHits += 1
        const cached = inst.cachedParticles
        const n = inst.cachedParticleCount
        for (let i = 0; i < n; i += 1) {
          const p = cached[i]!
          if (hasCull && p.renderer.type !== 1 && p.renderer.material !== 'Diablo_Stencil_Mesh') {
            const wx = (p.x - p.z) * 8
            const wy = (p.x + p.z) * 4 - p.y * PKFX_PX_PER_FOOT_Y
            if (Math.abs(wx - cullCamX) > cullHalfW || Math.abs(wy - cullCamY) > cullHalfH) continue
          }
          outParticles.push(p)
        }
        if (inst.hasLightLayer) {
          lightPoolCursor = this.collectInstanceLights(inst, outLights, true, lightPoolCursor)
        }
        continue
      }

      const instCache = usePool ? inst.cachedParticles : null
      let instCursor = 0
      let anyCulled = false
      const hasLight = inst.hasLightLayer

      for (let li = 0; li < inst.pools.length; li += 1) {
        const pool = inst.pools[li]!
        const count = pool.count
        if (count === 0) continue
        const layer = pool.layer
        if (!layer.isVisible || layer.renderers.length === 0) continue

        for (let ri = 0; ri < layer.renderers.length; ri += 1) {
          const r = layer.renderers[ri]!
          // Diablo_Stencil_Mesh aperture layers omit color-pass EnableRendering in baked data
          // (so enableRendering defaults to false) yet still execute and emit stencil portals.
          if (
            (!r.props.enableRendering && r.material !== 'Diablo_Stencil_Mesh') ||
            r.material === 'Diablo_Sound'
          ) {
            continue
          }
          if (r.type === 5 && r.material === 'Diablo_Light') {
            if (hasLight) {
              lightPoolCursor = this.collectLights(inst, pool, r, count, outLights, usePool, lightPoolCursor)
            }
          } else {
            this.collectParticlesCulledFlag = false
            instCursor = this.collectParticles(
              inst, pool, r, count, outParticles, instCache, instCursor, cullBounds,
            )
            if (this.collectParticlesCulledFlag) anyCulled = true
          }
        }
      }

      if (usePool) {
        inst.cachedParticleCount = instCursor
        inst.storeCacheState(cullBounds, anyCulled)
      }
    }

    // Prioritize nearby, high-energy lights when total lights exceed budget instead of arbitrary Map-order truncation.
    if (outLights.length > maxLights) {
      const hasFocus = focusX !== undefined && focusZ !== undefined && Number.isFinite(focusX) && Number.isFinite(focusZ)
      const fx = hasFocus ? focusX : 0
      const fz = hasFocus ? focusZ : 0
      const scoreLight = (l: PkfxLightOutput): number => {
        const energy = Math.max(0, l.power) * Math.max(1, l.range)
        if (!hasFocus) return energy
        const dx = l.x - fx
        const dz = l.z - fz
        return energy / (1 + (dx * dx + dz * dz) * 0.01)
      }
      outLights.sort((a, b) => scoreLight(b) - scoreLight(a))
      outLights.length = maxLights
    }
  }

  private collectLights(
    inst: PkfxEffectInstance,
    pool: PkfxLayerPool,
    r: PkfxRendererDecl,
    count: number,
    out: PkfxLightOutput[],
    usePool: boolean,
    poolCursorStart: number,
  ): number {
    const lf = getResolvedLightFields(r)
    const fields = pool.fields
    const numFields = fields.length
    const enMf = lf.enF >= 0 && lf.enF < numFields ? fields[lf.enF] : undefined
    const enI32 = enMf !== undefined && enMf.lanes > 0 ? enMf.i32 : null
    const enStr = enMf !== undefined && !enMf.isConst ? enMf.lanes : 0
    const posMf = lf.posF >= 0 && lf.posF < numFields ? fields[lf.posF] : undefined
    const posF32 = posMf !== undefined ? posMf.f32 : null
    const posStr = posMf !== undefined && !posMf.isConst ? posMf.lanes : 0
    const posL = posMf !== undefined ? posMf.lanes : 0
    const colMf = lf.colF >= 0 && lf.colF < numFields ? fields[lf.colF] : undefined
    const colF32 = colMf !== undefined ? colMf.f32 : null
    const colStr = colMf !== undefined && !colMf.isConst ? colMf.lanes : 0
    const colL = colMf !== undefined ? colMf.lanes : 0
    const powMf = lf.powF >= 0 && lf.powF < numFields ? fields[lf.powF] : undefined
    const powF32 = powMf !== undefined && powMf.lanes > 0 ? powMf.f32 : null
    const powStr = powMf !== undefined && !powMf.isConst ? powMf.lanes : 0
    const rngMf = lf.rngF >= 0 && lf.rngF < numFields ? fields[lf.rngF] : undefined
    const rngF32 = rngMf !== undefined && rngMf.lanes > 0 ? rngMf.f32 : null
    const rngStr = rngMf !== undefined && !rngMf.isConst ? rngMf.lanes : 0
    const steepness = lf.steepness
    const ownerKey = inst.ownerEntityKey.length > 0 ? inst.ownerEntityKey : undefined
    let cursor = poolCursorStart

    for (let i = 0; i < count; i += 1) {
      if (enI32 !== null && enI32[i * enStr]! === 0) continue
      const power = powF32 !== null ? powF32[i * powStr]! : 0
      const range = rngF32 !== null ? rngF32[i * rngStr]! : 0
      if (!Number.isFinite(power) || power <= 1e-4 || !Number.isFinite(range) || range <= 1e-4) continue
      let x = 0; let y = 0; let z = 0
      if (posF32 !== null) {
        const o = i * posStr
        if (posL > 0) x = posF32[o]!
        if (posL > 1) y = posF32[o + 1]!
        if (posL > 2) z = posF32[o + 2]!
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      let cr = 1; let cg = 1; let cb = 1
      if (colF32 !== null) {
        const o = i * colStr
        if (colL > 0) cr = colF32[o]!
        if (colL > 1) cg = colF32[o + 1]!
        if (colL > 2) cb = colF32[o + 2]!
      }
      if (!Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)) continue
      if (usePool) {
        let dst = this.lightPool[cursor]
        if (dst === undefined) {
          dst = { x, y, z, r: cr, g: cg, b: cb, power, range, steepness, ownerEntityKey: ownerKey }
          this.lightPool.push(dst)
        } else {
          dst.x = x; dst.y = y; dst.z = z
          dst.r = cr; dst.g = cg; dst.b = cb
          dst.power = power; dst.range = range
          dst.steepness = steepness
          dst.ownerEntityKey = ownerKey
        }
        cursor += 1
        out.push(dst)
      } else {
        out.push({
          x,
          y,
          z,
          r: cr,
          g: cg,
          b: cb,
          power,
          range,
          steepness,
          ...(ownerKey !== undefined ? { ownerEntityKey: ownerKey } : {}),
        })
      }
    }
    return cursor
  }

  private collectParticles(
    inst: PkfxEffectInstance,
    pool: PkfxLayerPool,
    r: PkfxRendererDecl,
    count: number,
    out: PkfxRenderParticle[],
    instCache: MutablePkfxRenderParticle[] | null,
    poolCursorStart: number,
    cullBounds?: PkfxCullBounds,
  ): number {
    const rf = getResolvedRendererFields(r)
    const pr = r.props
    const fields = pool.fields
    const numFields = fields.length

    const isMesh = r.type === 2
    const isRibbon = r.type === 1
    const isDecal = r.type === 5 && r.material === 'Diablo_Decal'
    const isLiquid = r.material.startsWith('Diablo_Liquid')
    const bm = pr.billboardingMode

    const enMf = rf.enF >= 0 && rf.enF < numFields ? fields[rf.enF] : undefined
    const enI32 = enMf !== undefined && enMf.lanes > 0 ? enMf.i32 : null
    const enStr = enMf !== undefined && !enMf.isConst ? enMf.lanes : 0

    const posMf = rf.posF >= 0 && rf.posF < numFields ? fields[rf.posF] : undefined
    const posF32 = posMf !== undefined ? posMf.f32 : null
    const posStr = posMf !== undefined && !posMf.isConst ? posMf.lanes : 0
    const posL = posMf !== undefined ? posMf.lanes : 0

    const sizeMf = rf.sizeF >= 0 && rf.sizeF < numFields ? fields[rf.sizeF] : undefined
    const sizeF32 = sizeMf !== undefined ? sizeMf.f32 : null
    const sizeStr = sizeMf !== undefined && !sizeMf.isConst ? sizeMf.lanes : 0
    const sizeL = sizeMf !== undefined ? sizeMf.lanes : 0
    const isSize2D = pr.enableSize2D && sizeL >= 2

    const colMf = rf.colF >= 0 && rf.colF < numFields ? fields[rf.colF] : undefined
    const colF32 = colMf !== undefined ? colMf.f32 : null
    const colStr = colMf !== undefined && !colMf.isConst ? colMf.lanes : 0
    const colL = colMf !== undefined ? colMf.lanes : 0

    const fadeMf = rf.fadeF >= 0 && rf.fadeF < numFields ? fields[rf.fadeF] : undefined
    const fadeF32 = fadeMf !== undefined && fadeMf.lanes > 0 ? fadeMf.f32 : null
    const fadeStr = fadeMf !== undefined && !fadeMf.isConst ? fadeMf.lanes : 0

    const expMf = rf.expF >= 0 && rf.expF < numFields ? fields[rf.expF] : undefined
    const expF32 = expMf !== undefined && expMf.lanes > 0 ? expMf.f32 : null
    const expStr = expMf !== undefined && !expMf.isConst ? expMf.lanes : 0

    const physMf = pr.physicalExposure && rf.physF >= 0 && rf.physF < numFields ? fields[rf.physF] : undefined
    const physF32 = physMf !== undefined && physMf.lanes > 0 ? physMf.f32 : null
    const physStr = physMf !== undefined && !physMf.isConst ? physMf.lanes : 0

    const needRot = (r.type === 0 && (bm === 0 || bm === 1 || bm === 5)) || isDecal
    const rotMf = needRot && rf.rotF >= 0 && rf.rotF < numFields ? fields[rf.rotF] : undefined
    const rotF32 = rotMf !== undefined && rotMf.lanes > 0 ? rotMf.f32 : null
    const rotStr = rotMf !== undefined && !rotMf.isConst ? rotMf.lanes : 0

    const needAxis = (r.type === 0 && bm >= 2 && bm <= 5) || (isRibbon && (bm === 1 || bm === 2))
    const axisMf = needAxis && rf.axisF >= 0 && rf.axisF < numFields ? fields[rf.axisF] : undefined
    const axisF32 = axisMf !== undefined ? axisMf.f32 : null
    const axisStr = axisMf !== undefined && !axisMf.isConst ? axisMf.lanes : 0
    const axisL = axisMf !== undefined ? axisMf.lanes : 0

    const axis2Mf = r.type === 0 && bm === 5 && rf.axis2F >= 0 && rf.axis2F < numFields ? fields[rf.axis2F] : undefined
    const axis2F32 = axis2Mf !== undefined ? axis2Mf.f32 : null
    const axis2Str = axis2Mf !== undefined && !axis2Mf.isConst ? axis2Mf.lanes : 0
    const axis2L = axis2Mf !== undefined ? axis2Mf.lanes : 0

    const orientMf = (isMesh || isDecal) && rf.orientF >= 0 && rf.orientF < numFields ? fields[rf.orientF] : undefined
    const orientF32 = orientMf !== undefined ? orientMf.f32 : null
    const orientStr = orientMf !== undefined && !orientMf.isConst ? orientMf.lanes : 0
    const orientL = orientMf !== undefined ? orientMf.lanes : 0

    const baseCMf = rf.baseCF >= 0 && rf.baseCF < numFields ? fields[rf.baseCF] : undefined
    const baseCF32 = baseCMf !== undefined && baseCMf.lanes > 0 ? baseCMf.f32 : null
    const baseCStr = baseCMf !== undefined && !baseCMf.isConst ? baseCMf.lanes : 0

    const useBlend = pr.hasBlend || isLiquid
    const blendCMf = useBlend && rf.blendCF >= 0 && rf.blendCF < numFields ? fields[rf.blendCF] : undefined
    const blendCF32 = blendCMf !== undefined && blendCMf.lanes > 0 ? blendCMf.f32 : null
    const blendCStr = blendCMf !== undefined && !blendCMf.isConst ? blendCMf.lanes : 0

    const baseUvMf = rf.baseUvF >= 0 && rf.baseUvF < numFields ? fields[rf.baseUvF] : undefined
    const baseUvF32 = baseUvMf !== undefined ? baseUvMf.f32 : null
    const baseUvStr = baseUvMf !== undefined && !baseUvMf.isConst ? baseUvMf.lanes : 0
    const baseUvL = baseUvMf !== undefined ? baseUvMf.lanes : 0

    const blendUvMf = useBlend && rf.blendUvF >= 0 && rf.blendUvF < numFields ? fields[rf.blendUvF] : undefined
    const blendUvF32 = blendUvMf !== undefined ? blendUvMf.f32 : null
    const blendUvStr = blendUvMf !== undefined && !blendUvMf.isConst ? blendUvMf.lanes : 0
    const blendUvL = blendUvMf !== undefined ? blendUvMf.lanes : 0

    const bmUvMf = pr.hasBlendMask && rf.bmUvF >= 0 && rf.bmUvF < numFields ? fields[rf.bmUvF] : undefined
    const bmUvF32 = bmUvMf !== undefined ? bmUvMf.f32 : null
    const bmUvStr = bmUvMf !== undefined && !bmUvMf.isConst ? bmUvMf.lanes : 0
    const bmUvL = bmUvMf !== undefined ? bmUvMf.lanes : 0

    const useAlphaMask = pr.hasAlphaMask || pr.alphaMaskTex !== null
    const amUvMf = useAlphaMask && rf.amUvF >= 0 && rf.amUvF < numFields ? fields[rf.amUvF] : undefined
    const amUvF32 = amUvMf !== undefined ? amUvMf.f32 : null
    const amUvStr = amUvMf !== undefined && !amUvMf.isConst ? amUvMf.lanes : 0
    const amUvL = amUvMf !== undefined ? amUvMf.lanes : 0

    const useDistort = pr.hasUvDistortion
    const bdIntMf = useDistort && rf.bdIntF >= 0 && rf.bdIntF < numFields ? fields[rf.bdIntF] : undefined
    const bdIntF32 = bdIntMf !== undefined && bdIntMf.lanes > 0 ? bdIntMf.f32 : null
    const bdIntStr = bdIntMf !== undefined && !bdIntMf.isConst ? bdIntMf.lanes : 0
    const bdUvMf = useDistort && rf.bdUvF >= 0 && rf.bdUvF < numFields ? fields[rf.bdUvF] : undefined
    const bdUvF32 = bdUvMf !== undefined ? bdUvMf.f32 : null
    const bdUvStr = bdUvMf !== undefined && !bdUvMf.isConst ? bdUvMf.lanes : 0
    const bdUvL = bdUvMf !== undefined ? bdUvMf.lanes : 0
    const mdIntMf = useDistort && rf.mdIntF >= 0 && rf.mdIntF < numFields ? fields[rf.mdIntF] : undefined
    const mdIntF32 = mdIntMf !== undefined && mdIntMf.lanes > 0 ? mdIntMf.f32 : null
    const mdIntStr = mdIntMf !== undefined && !mdIntMf.isConst ? mdIntMf.lanes : 0
    const mdUvMf = useDistort && rf.mdUvF >= 0 && rf.mdUvF < numFields ? fields[rf.mdUvF] : undefined
    const mdUvF32 = mdUvMf !== undefined ? mdUvMf.f32 : null
    const mdUvStr = mdUvMf !== undefined && !mdUvMf.isConst ? mdUvMf.lanes : 0
    const mdUvL = mdUvMf !== undefined ? mdUvMf.lanes : 0

    const aCurMf = pr.hasAlphaRemap && rf.aCurF >= 0 && rf.aCurF < numFields ? fields[rf.aCurF] : undefined
    const aCurF32 = aCurMf !== undefined ? aCurMf.f32 : null
    const aCurStr = aCurMf !== undefined && !aCurMf.isConst ? aCurMf.lanes : 0
    const aCurL = aCurMf !== undefined ? aCurMf.lanes : 0

    const disUvMf = pr.hasAlphaRemap && pr.alphaRemapDissolve && rf.disUvF >= 0 && rf.disUvF < numFields ? fields[rf.disUvF] : undefined
    const disUvF32 = disUvMf !== undefined ? disUvMf.f32 : null
    const disUvStr = disUvMf !== undefined && !disUvMf.isConst ? disUvMf.lanes : 0
    const disUvL = disUvMf !== undefined ? disUvMf.lanes : 0

    const gCurMf = pr.hasGradientRemap && rf.gCurF >= 0 && rf.gCurF < numFields ? fields[rf.gCurF] : undefined
    const gCurF32 = gCurMf !== undefined ? gCurMf.f32 : null
    const gCurStr = gCurMf !== undefined && !gCurMf.isConst ? gCurMf.lanes : 0
    const gCurL = gCurMf !== undefined ? gCurMf.lanes : 0

    const fCurMf = isMesh && pr.hasFresnel && rf.fCurF >= 0 && rf.fCurF < numFields ? fields[rf.fCurF] : undefined
    const fCurF32 = fCurMf !== undefined && fCurMf.lanes > 0 ? fCurMf.f32 : null
    const fCurStr = fCurMf !== undefined && !fCurMf.isConst ? fCurMf.lanes : 0

    const useDisp = isMesh && pr.hasVertexDisplacement
    const dispDMf = useDisp && rf.dispDF >= 0 && rf.dispDF < numFields ? fields[rf.dispDF] : undefined
    const dispDF32 = dispDMf !== undefined && dispDMf.lanes > 0 ? dispDMf.f32 : null
    const dispDStr = dispDMf !== undefined && !dispDMf.isConst ? dispDMf.lanes : 0
    const dispUvMf = useDisp && rf.dispUvF >= 0 && rf.dispUvF < numFields ? fields[rf.dispUvF] : undefined
    const dispUvF32 = dispUvMf !== undefined ? dispUvMf.f32 : null
    const dispUvStr = dispUvMf !== undefined && !dispUvMf.isConst ? dispUvMf.lanes : 0
    const dispUvL = dispUvMf !== undefined ? dispUvMf.lanes : 0

    const atlasMf = pr.atlas && rf.atlasF >= 0 && rf.atlasF < numFields ? fields[rf.atlasF] : undefined
    const atlasF32 = atlasMf !== undefined && atlasMf.lanes > 0 ? atlasMf.f32 : null
    const atlasStr = atlasMf !== undefined && !atlasMf.isConst ? atlasMf.lanes : 0

    const cTexUMf = pr.hasCustomTextureU && rf.cTexUF >= 0 && rf.cTexUF < numFields ? fields[rf.cTexUF] : undefined
    const cTexUF32 = cTexUMf !== undefined && cTexUMf.lanes > 0 ? cTexUMf.f32 : null
    const cTexUStr = cTexUMf !== undefined && !cTexUMf.isConst ? cTexUMf.lanes : 0

    const ribIdF = isRibbon ? (rf.rawRibId >= 0 ? rf.rawRibId : pool.layer.ribbonIdField) : -1
    const ribPrevF = isRibbon ? (rf.rawRibPrev >= 0 ? rf.rawRibPrev : pool.layer.ribbonPrevIdField) : -1
    const ribIdMf = ribIdF >= 0 && ribIdF < numFields ? fields[ribIdF] : undefined
    const ribIdI32 = ribIdMf !== undefined ? ribIdMf.i32 : null
    const ribIdStr = ribIdMf !== undefined && !ribIdMf.isConst ? ribIdMf.lanes : 0
    const ribIdL = ribIdMf !== undefined ? ribIdMf.lanes : 0
    const ribPrevMf = ribPrevF >= 0 && ribPrevF < numFields ? fields[ribPrevF] : undefined
    const ribPrevI32 = ribPrevMf !== undefined && ribPrevMf.lanes > 1 ? ribPrevMf.i32 : null
    const ribPrevStr = ribPrevMf !== undefined && !ribPrevMf.isConst ? ribPrevMf.lanes : 0

    const decalSzMf = isDecal && rf.decalSzF >= 0 && rf.decalSzF < numFields ? fields[rf.decalSzF] : undefined
    const decalSzF32 = decalSzMf !== undefined ? decalSzMf.f32 : null
    const decalSzStr = decalSzMf !== undefined && !decalSzMf.isConst ? decalSzMf.lanes : 0
    const decalSzL = decalSzMf !== undefined ? decalSzMf.lanes : 0
    const decalWMf = isDecal && rf.decalWF >= 0 && rf.decalWF < numFields ? fields[rf.decalWF] : undefined
    const decalWF32 = decalWMf !== undefined && decalWMf.lanes > 0 ? decalWMf.f32 : null
    const decalWStr = decalWMf !== undefined && !decalWMf.isConst ? decalWMf.lanes : 0

    const alphaThreshMf = isLiquid && rf.alphaThreshF >= 0 && rf.alphaThreshF < numFields ? fields[rf.alphaThreshF] : undefined
    const alphaThreshF32 = alphaThreshMf !== undefined && alphaThreshMf.lanes > 0 ? alphaThreshMf.f32 : null
    const alphaThreshStr = alphaThreshMf !== undefined && !alphaThreshMf.isConst ? alphaThreshMf.lanes : 0

    const checkSizeZero = !isRibbon && r.type !== 5
    const checkAlphaZero = !isRibbon && pr.transparentType !== 4
    const useEarlyCull = cullBounds !== undefined && !isRibbon && r.material !== 'Diablo_Stencil_Mesh'
    const cullCamX = useEarlyCull ? cullBounds.camX : 0
    const cullCamY = useEarlyCull ? cullBounds.camY : 0
    const cullHalfW = useEarlyCull ? cullBounds.halfW : 0
    const cullHalfH = useEarlyCull ? cullBounds.halfH : 0
    const instUid = inst.effectUid
    const ownerKind = inst.ownerKind
    const ownerPreDraw = inst.ownerPreDraw
    const ownerGroundLayer = inst.ownerGroundLayer
    const ownerIsAura = inst.ownerIsAura
    const ownerX = inst.curTransform.px
    const ownerY = inst.curTransform.py
    const ownerZ = inst.curTransform.pz
    let poolCursor = poolCursorStart

    for (let i = 0; i < count; i += 1) {
      if (enI32 !== null && enI32[i * enStr]! === 0) continue
      let x = 0; let y = 0; let z = 0
      if (posF32 !== null) {
        const o = i * posStr
        if (posL > 0) x = posF32[o]!
        if (posL > 1) y = posF32[o + 1]!
        if (posL > 2) z = posF32[o + 2]!
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      if (useEarlyCull) {
        const wx = (x - z) * 8
        const wy = (x + z) * 4 - y * PKFX_PX_PER_FOOT_Y
        if (Math.abs(wx - cullCamX) > cullHalfW || Math.abs(wy - cullCamY) > cullHalfH) {
          this.collectParticlesCulledFlag = true
          continue
        }
      }

      let size = 1
      let scaleX = 1
      let scaleY = 1
      let scaleZ = 1
      if (sizeF32 !== null && sizeL > 0) {
        const o = i * sizeStr
        if (isMesh) {
          scaleX = sizeF32[o]!
          scaleY = sizeL > 1 ? sizeF32[o + 1]! : scaleX
          scaleZ = sizeL > 2 ? sizeF32[o + 2]! : scaleX
          size = Math.max(Math.abs(scaleX), Math.abs(scaleY), Math.abs(scaleZ))
        } else if (isSize2D) {
          scaleX = sizeF32[o]!
          scaleY = sizeF32[o + 1]!
          size = Math.max(Math.abs(scaleX), Math.abs(scaleY))
        } else {
          size = sizeF32[o]!
          scaleX = size
          scaleY = size
          scaleZ = size
        }
      }
      if (!Number.isFinite(size) || (checkSizeZero && Math.abs(size) <= 1e-5)) continue

      let cr = 1; let cg = 1; let cb = 1; let a = 1
      if (colF32 !== null) {
        const o = i * colStr
        if (colL > 3) a = colF32[o + 3]!
        if (colL > 0) cr = colF32[o]!
        if (colL > 1) cg = colF32[o + 1]!
        if (colL > 2) cb = colF32[o + 2]!
      }
      const fade = fadeF32 !== null ? fadeF32[i * fadeStr]! : 1
      if (!Number.isFinite(a) || !Number.isFinite(fade)) continue
      if (checkAlphaZero && a * fade < 0.0009775) continue
      if (!Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)) continue

      let dst: MutablePkfxRenderParticle
      if (instCache !== null) {
        let existing = instCache[poolCursor]
        if (existing === undefined) {
          existing = createEmptyRenderParticle(r)
          instCache.push(existing)
        } else if (existing.renderer !== r) {
          resetRenderParticleDefaults(existing, r)
        }
        poolCursor += 1
        dst = existing
      } else {
        dst = createEmptyRenderParticle(r)
      }
      dst.x = x; dst.y = y; dst.z = z
      dst.size = size
      dst.scaleX = scaleX; dst.scaleY = scaleY; dst.scaleZ = scaleZ
      dst.r = cr; dst.g = cg; dst.b = cb; dst.a = a
      dst.fade = fade

      if (rotF32 !== null) dst.rotation = rotF32[i * rotStr]!
      if (axisF32 !== null) {
        const o = i * axisStr
        dst.axisX = axisL > 0 ? axisF32[o]! : 0
        dst.axisY = axisL > 1 ? axisF32[o + 1]! : 1
        dst.axisZ = axisL > 2 ? axisF32[o + 2]! : 0
      }
      if (axis2F32 !== null) {
        const o = i * axis2Str
        dst.axis2X = axis2L > 0 ? axis2F32[o]! : 0
        dst.axis2Y = axis2L > 1 ? axis2F32[o + 1]! : 0
        dst.axis2Z = axis2L > 2 ? axis2F32[o + 2]! : 1
      }
      if (orientF32 !== null) {
        const o = i * orientStr
        dst.qx = orientL > 0 ? orientF32[o]! : 0
        dst.qy = orientL > 1 ? orientF32[o + 1]! : 0
        dst.qz = orientL > 2 ? orientF32[o + 2]! : 0
        dst.qw = orientL > 3 ? orientF32[o + 3]! : 1
      }
      if (expF32 !== null) dst.exposure = expF32[i * expStr]!
      if (physF32 !== null) dst.physicalIntensity = physF32[i * physStr]!
      if (baseCF32 !== null) dst.baseContrib = baseCF32[i * baseCStr]!
      if (blendCF32 !== null) dst.blendContrib = blendCF32[i * blendCStr]!
      if (baseUvF32 !== null) {
        const o = i * baseUvStr
        dst.baseUv0 = baseUvL > 0 ? baseUvF32[o]! : 1
        dst.baseUv1 = baseUvL > 1 ? baseUvF32[o + 1]! : 1
        dst.baseUv2 = baseUvL > 2 ? baseUvF32[o + 2]! : 0
        dst.baseUv3 = baseUvL > 3 ? baseUvF32[o + 3]! : 0
      }
      if (blendUvF32 !== null) {
        const o = i * blendUvStr
        dst.blendUv0 = blendUvL > 0 ? blendUvF32[o]! : 1
        dst.blendUv1 = blendUvL > 1 ? blendUvF32[o + 1]! : 1
        dst.blendUv2 = blendUvL > 2 ? blendUvF32[o + 2]! : 0
        dst.blendUv3 = blendUvL > 3 ? blendUvF32[o + 3]! : 0
      }
      if (bmUvF32 !== null) {
        const o = i * bmUvStr
        dst.blendMaskUv0 = bmUvL > 0 ? bmUvF32[o]! : 1
        dst.blendMaskUv1 = bmUvL > 1 ? bmUvF32[o + 1]! : 1
        dst.blendMaskUv2 = bmUvL > 2 ? bmUvF32[o + 2]! : 0
        dst.blendMaskUv3 = bmUvL > 3 ? bmUvF32[o + 3]! : 0
      }
      if (amUvF32 !== null) {
        const o = i * amUvStr
        dst.alphaMaskUv0 = amUvL > 0 ? amUvF32[o]! : 1
        dst.alphaMaskUv1 = amUvL > 1 ? amUvF32[o + 1]! : 1
        dst.alphaMaskUv2 = amUvL > 2 ? amUvF32[o + 2]! : 0
        dst.alphaMaskUv3 = amUvL > 3 ? amUvF32[o + 3]! : 0
      }
      if (bdIntF32 !== null) dst.blendDistortIntensity = bdIntF32[i * bdIntStr]!
      if (bdUvF32 !== null) {
        const o = i * bdUvStr
        dst.blendDistortUv0 = bdUvL > 0 ? bdUvF32[o]! : 1
        dst.blendDistortUv1 = bdUvL > 1 ? bdUvF32[o + 1]! : 1
        dst.blendDistortUv2 = bdUvL > 2 ? bdUvF32[o + 2]! : 0
        dst.blendDistortUv3 = bdUvL > 3 ? bdUvF32[o + 3]! : 0
      }
      if (mdIntF32 !== null) dst.maskDistortIntensity = mdIntF32[i * mdIntStr]!
      if (mdUvF32 !== null) {
        const o = i * mdUvStr
        dst.maskDistortUv0 = mdUvL > 0 ? mdUvF32[o]! : 1
        dst.maskDistortUv1 = mdUvL > 1 ? mdUvF32[o + 1]! : 1
        dst.maskDistortUv2 = mdUvL > 2 ? mdUvF32[o + 2]! : 0
        dst.maskDistortUv3 = mdUvL > 3 ? mdUvF32[o + 3]! : 0
      }
      if (aCurF32 !== null) {
        const o = i * aCurStr
        dst.alphaCursorX = aCurL > 0 ? aCurF32[o]! : 0
        dst.alphaCursorY = aCurL > 1 ? aCurF32[o + 1]! : 0
      }
      if (disUvF32 !== null) {
        const o = i * disUvStr
        dst.dissolveUv0 = disUvL > 0 ? disUvF32[o]! : 1
        dst.dissolveUv1 = disUvL > 1 ? disUvF32[o + 1]! : 1
        dst.dissolveUv2 = disUvL > 2 ? disUvF32[o + 2]! : 0
        dst.dissolveUv3 = disUvL > 3 ? disUvF32[o + 3]! : 0
      }
      if (gCurF32 !== null) {
        const o = i * gCurStr
        dst.gradCursorX = gCurL > 0 ? gCurF32[o]! : 0
        dst.gradCursorY = gCurL > 1 ? gCurF32[o + 1]! : 0
      }
      if (fCurF32 !== null) dst.fresnelCursor = fCurF32[i * fCurStr]!
      if (dispDF32 !== null) dst.dispDist = dispDF32[i * dispDStr]!
      if (dispUvF32 !== null) {
        const o = i * dispUvStr
        dst.dispUv0 = dispUvL > 0 ? dispUvF32[o]! : 1
        dst.dispUv1 = dispUvL > 1 ? dispUvF32[o + 1]! : 1
        dst.dispUv2 = dispUvL > 2 ? dispUvF32[o + 2]! : 0
        dst.dispUv3 = dispUvL > 3 ? dispUvF32[o + 3]! : 0
      }
      if (atlasF32 !== null) dst.atlasTexId = atlasF32[i * atlasStr]!
      if (cTexUF32 !== null) dst.customTexU = cTexUF32[i * cTexUStr]!
      if (ribIdI32 !== null) {
        const o = i * ribIdStr
        dst.ribbonEmitterId = ribIdL > 0 ? ribIdI32[o]! : 0
        dst.ribbonSeq = ribIdL > 1 ? ribIdI32[o + 1]! : 0
      }
      if (ribPrevI32 !== null) dst.ribbonPrevSeq = ribPrevI32[i * ribPrevStr + 1]!
      if (decalSzF32 !== null) {
        const o = i * decalSzStr
        dst.decalSizeX = decalSzL > 0 ? decalSzF32[o]! : 1
        dst.decalSizeY = decalSzL > 1 ? decalSzF32[o + 1]! : 1
        dst.decalSizeZ = decalSzL > 2 ? decalSzF32[o + 2]! : 1
      }
      if (decalWF32 !== null) dst.decalWeight = decalWF32[i * decalWStr]!
      if (alphaThreshF32 !== null) {
        const rawAt = alphaThreshF32[i * alphaThreshStr]!
        dst.alphaThreshold = Number.isFinite(rawAt) ? rawAt : 0
      }
      dst.instanceUid = instUid
      dst.ownerKind = ownerKind
      dst.ownerPreDraw = ownerPreDraw
      dst.ownerGroundLayer = ownerGroundLayer
      dst.ownerIsAura = ownerIsAura
      dst.ownerX = ownerX
      dst.ownerY = ownerY
      dst.ownerZ = ownerZ
      out.push(dst)
    }
    return poolCursor
  }
}
