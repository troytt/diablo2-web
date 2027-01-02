/**
 * PopcornFX v2.9.5.1 `CPU/CPU_VM` Bytecode Interpreter (`src/common/d2r-vfx/pkfx-vm.ts`).
 *
 * Implements all 20 top-level opcodes (`0x69..0x75`, `0x77..0x7D`), all 33 subops,
 * the bit-exact 24-bit `0x6E` swizzle, aliased `Float32Array`/`Int32Array` register
 * banks (`0x00`/`0x80` const pool, `0x20` u, `0x40` e, `0x60` v) for exact float/mask
 * bit-casting, SIMD-mask booleans (`-1` = true, `0` = false), and all 88 VM intrinsics.
 *
 * Pure deterministic module (zero DOM/WebGL/Node imports, zero `Math.random()`).
 */

import {
  PkfxStreamKind,
  type PkfxCompiledBlob,
  type PkfxCurveSampler,
  type PkfxEffectDef,
  type PkfxEventStreamSampler,
  type PkfxLayerDecl,
  type PkfxShapeSampler,
  type PkfxTransform,
  type PkfxTurbulenceSampler,
  type PkfxViewFrame,
} from './pkfx-types.ts'
import { getDecodedPkfxBlob } from './pkfx-vm-decode.ts'

// ============================================================================
// Intrinsic Dispatch IDs (zero string comparison in hot loop)
// ============================================================================

export const enum PkfxIntr {
  Unknown = 0,
  VvAllocateDecal,
  VvAllocateLight,
  VvCreateAnimModel,
  VvDestroyAnimModel,
  VvGetVfxAttenuation,
  VvHasTeleported,
  VvKillDecalImmediate,
  VvKillLightImmediate,
  VvUpdateDecal,
  VvUpdateLight,
  VvUpdateTeleportLight,
  BuildPayloadF1,
  BuildPayloadF2,
  BuildPayloadF3,
  BuildPayloadF4,
  BuildPayloadI1,
  BuildPayloadO,
  BuildPayloadD,
  DxformdtL2W,
  DxformdtW2L,
  EffectAge,
  EffectAxisForward,
  EffectAxisSide,
  EffectAxisUp,
  EffectIsRenderingEnabled,
  EffectIsRunning,
  EffectIsTeleporting,
  EffectOrientation,
  EffectPosition,
  EffectVelocity,
  ExtractPayloadF1,
  ExtractPayloadF2,
  ExtractPayloadF3,
  ExtractPayloadF4,
  ExtractPayloadI1,
  ExtractPayloadO,
  FastNoiseF1,
  Generate,
  Hsv2Rgb,
  NoiseF1,
  NoiseF3,
  OrientationMult,
  OrientationAxisSide,
  OrientationAxisUp,
  EventAppendPayload,
  EventInitPayload,
  EventKick,
  RadiansRotate,
  RandF1,
  RandF2,
  RandF3,
  RandF4,
  Rgb2Hsv,
  RotateByOrient,
  Curve1Derive,
  Curve1DeriveNoCtx,
  Curve1Sample,
  Curve2Sample,
  Curve3Sample,
  Curve4Sample,
  EventStreamDuration,
  EventStreamGenerate,
  ShapeSamplePos,
  ShapeSamplePCoords,
  ShapeProjectPCoords,
  ShapeSamplePosPCoords,
  ShapeSampleNormalPCoords,
  VectorFieldSample3,
  VectorFieldSample4,
  SceneIntersect,
  SceneOrientF,
  SceneOrientFU,
  SceneOrientU,
  SelfKill,
  SimLodQuery,
  Trigger,
  ViewAxisForward,
  ViewAxisSide,
  ViewAxisUp,
  ViewDirection,
  ViewPosition,
  Vrand,
  VrandRange,
  XformL2WD,
  XformL2WF,
  XformW2LF,
  XformW2WD,
  XformW2WF,
}

const INTRINSIC_NAME_MAP: ReadonlyMap<string, number> = new Map<string, number>([
  ['_pksi_vvAllocateDecal_SI_bool_pCtxS', PkfxIntr.VvAllocateDecal],
  ['_pksi_vvAllocateLight_SI_pCtxS', PkfxIntr.VvAllocateLight],
  ['_pksi_vvCreateAnimatedModelInstance_SI_pCtxI', PkfxIntr.VvCreateAnimModel],
  ['_pksi_vvDestroyAnimatedModelInstance_SI_int4_bool_pCtxI', PkfxIntr.VvDestroyAnimModel],
  ['_pksi_vvGetVfxAttenuation_SI_float3', PkfxIntr.VvGetVfxAttenuation],
  ['_pksi_vvHasTeleported_SI', PkfxIntr.VvHasTeleported],
  ['_pksi_vvKillDecalImmediate_SI_int2_pCtxS', PkfxIntr.VvKillDecalImmediate],
  ['_pksi_vvKillLightImmediate_SI_int2_pCtxS', PkfxIntr.VvKillLightImmediate],
  ['_pksi_vvUpdateDecal_SI_int2_bool_pCtxS', PkfxIntr.VvUpdateDecal],
  ['_pksi_vvUpdateLight_SI_int2_bool_pCtxS', PkfxIntr.VvUpdateLight],
  ['_pksi_vvUpdateTeleportLight_SI_int2_bool_bool_float3_pCtxS', PkfxIntr.VvUpdateTeleportLight],
  ['buildPayloadElement_int3_float_float_int_pCtxS', PkfxIntr.BuildPayloadF1],
  ['buildPayloadElement_int3_float2_float2_int_pCtxS', PkfxIntr.BuildPayloadF2],
  ['buildPayloadElement_int3_float3_float3_int_pCtxS', PkfxIntr.BuildPayloadF3],
  ['buildPayloadElement_int3_float4_float4_int_pCtxS', PkfxIntr.BuildPayloadF4],
  ['buildPayloadElement_int3_int_int_int_pCtxS', PkfxIntr.BuildPayloadI1],
  ['buildPayloadElement_int3_orientation_orientation_int_pCtxS', PkfxIntr.BuildPayloadO],
  ['buildPayloadElementD_int3_float3_float3_float3_float3_int_pCtxS', PkfxIntr.BuildPayloadD],
  ['dxformdt_l2w_f_masked_float3_int_pCtxS', PkfxIntr.DxformdtL2W],
  ['dxformdt_w2l_f_masked_float3_int_pCtxS', PkfxIntr.DxformdtW2L],
  ['effect.age_pCtxI', PkfxIntr.EffectAge],
  ['effect.axisForward_pCtxI', PkfxIntr.EffectAxisForward],
  ['effect.axisSide_pCtxI', PkfxIntr.EffectAxisSide],
  ['effect.axisUp_pCtxI', PkfxIntr.EffectAxisUp],
  ['effect.isRenderingEnabled_pCtxI', PkfxIntr.EffectIsRenderingEnabled],
  ['effect.isRunning_pCtxI', PkfxIntr.EffectIsRunning],
  ['effect.isTeleporting_pCtxI', PkfxIntr.EffectIsTeleporting],
  ['effect.orientation_pCtxI', PkfxIntr.EffectOrientation],
  ['effect.position_pCtxI', PkfxIntr.EffectPosition],
  ['effect.velocity_pCtxI', PkfxIntr.EffectVelocity],
  ['extractPayloadElementF1_int_pCtxS', PkfxIntr.ExtractPayloadF1],
  ['extractPayloadElementF2_int_pCtxS', PkfxIntr.ExtractPayloadF2],
  ['extractPayloadElementF3_int_pCtxS', PkfxIntr.ExtractPayloadF3],
  ['extractPayloadElementF4_int_pCtxS', PkfxIntr.ExtractPayloadF4],
  ['extractPayloadElementI1_int_pCtxS', PkfxIntr.ExtractPayloadI1],
  ['extractPayloadElementO_int_pCtxS', PkfxIntr.ExtractPayloadO],
  ['fast.noise_float', PkfxIntr.FastNoiseF1],
  ['generate_int2_float_float_float_float_pCtxS', PkfxIntr.Generate],
  ['hsv2rgb_float4', PkfxIntr.Hsv2Rgb],
  ['noise_float', PkfxIntr.NoiseF1],
  ['noise_float3', PkfxIntr.NoiseF3],
  ['orientation_axisSide_orientation', PkfxIntr.OrientationAxisSide],
  ['orientation_axisUp_orientation', PkfxIntr.OrientationAxisUp],
  ['orientation_mult_orientation_orientation', PkfxIntr.OrientationMult],
  ['particleEvent:appendPayload_int_int_int_pCtxS', PkfxIntr.EventAppendPayload],
  ['particleEvent:initPayload_int_int3_pCtxS', PkfxIntr.EventInitPayload],
  ['particleEvent:kick_int_RandCtx_pCtxS', PkfxIntr.EventKick],
  ['radians.rotate_float3_float3_float', PkfxIntr.RadiansRotate],
  ['rand_float_float_RandCtx', PkfxIntr.RandF1],
  ['rand_float2_float2_RandCtx', PkfxIntr.RandF2],
  ['rand_float3_float3_RandCtx', PkfxIntr.RandF3],
  ['rand_float4_float4_RandCtx', PkfxIntr.RandF4],
  ['rgb2hsv_float4', PkfxIntr.Rgb2Hsv],
  ['rotate_float3_orientation', PkfxIntr.RotateByOrient],
  ['samplerCurve1:derive_float', PkfxIntr.Curve1DeriveNoCtx],
  ['samplerCurve1:derive_float_pCtxI', PkfxIntr.Curve1Derive],
  ['samplerCurve1:sample_float', PkfxIntr.Curve1Sample],
  ['samplerCurve2:sample_float', PkfxIntr.Curve2Sample],
  ['samplerCurve3:sample_float', PkfxIntr.Curve3Sample],
  ['samplerCurve4:sample_float', PkfxIntr.Curve4Sample],
  ['samplerEventStream:duration_pCtxI', PkfxIntr.EventStreamDuration],
  ['samplerEventStream:generate_int2_float_float_float_float_pCtxS', PkfxIntr.EventStreamGenerate],
  ['samplerShape:projectPCoords_float3', PkfxIntr.ShapeProjectPCoords],
  ['samplerShape:sampleNormal_int3', PkfxIntr.ShapeSampleNormalPCoords],
  ['samplerShape:samplePCoords_RandCtx', PkfxIntr.ShapeSamplePCoords],
  ['samplerShape:samplePosition_RandCtx', PkfxIntr.ShapeSamplePos],
  ['samplerShape:samplePosition_int3', PkfxIntr.ShapeSamplePosPCoords],
  ['samplerVectorField:sample_float3_SceneCtx', PkfxIntr.VectorFieldSample3],
  ['samplerVectorField:sample_float3_float_SceneCtx', PkfxIntr.VectorFieldSample4],
  ['scene.intersect_float3_float3_float_bool_int_SceneCtx', PkfxIntr.SceneIntersect],
  ['scene.orientation_f_norm_float3', PkfxIntr.SceneOrientF],
  ['scene.orientation_fu_norm_float3_float3', PkfxIntr.SceneOrientFU],
  ['scene.orientation_u_norm_float3', PkfxIntr.SceneOrientU],
  ['self.kill_bool_pCtxS', PkfxIntr.SelfKill],
  ['sim.lodQueryPoint_float3_pCtxS', PkfxIntr.SimLodQuery],
  ['trigger_bool_float_pCtxS', PkfxIntr.Trigger],
  ['view.axisForward_int_SceneCtx', PkfxIntr.ViewAxisForward],
  ['view.axisSide_int_SceneCtx', PkfxIntr.ViewAxisSide],
  ['view.axisUp_int_SceneCtx', PkfxIntr.ViewAxisUp],
  ['view.direction_int_SceneCtx', PkfxIntr.ViewDirection],
  ['view.position_int_SceneCtx', PkfxIntr.ViewPosition],
  ['vrand_RandCtx', PkfxIntr.Vrand],
  ['vrand_float_float_RandCtx', PkfxIntr.VrandRange],
  ['xform_l2w_d_masked_float3_int_pCtxS', PkfxIntr.XformL2WD],
  ['xform_l2w_f_masked_float3_int_pCtxS', PkfxIntr.XformL2WF],
  ['xform_w2l_f_masked_float3_int_pCtxS', PkfxIntr.XformW2LF],
  ['xform_w2w_d_masked_float3_int_pCtxS', PkfxIntr.XformW2WD],
  ['xform_w2w_f_masked_float3_int_pCtxS', PkfxIntr.XformW2WF],
])

export function resolvePkfxIntrinsicId(name: string): number {
  return INTRINSIC_NAME_MAP.get(name) ?? PkfxIntr.Unknown
}

// ============================================================================
// Payload & Spawn Queue Structures (per-particle execution scratch)
// ============================================================================

export interface PkfxPayloadElement {
  readonly lanes: number
  readonly isInt: boolean
  readonly flags: number
  readonly s0: number
  readonly s1: number
  readonly s2: number
  readonly s3: number
  readonly e0: number
  readonly e1: number
  readonly e2: number
  readonly e3: number
  readonly hasDeriv?: boolean | undefined
  readonly sd0?: number | undefined
  readonly sd1?: number | undefined
  readonly sd2?: number | undefined
  readonly ed0?: number | undefined
  readonly ed1?: number | undefined
  readonly ed2?: number | undefined
  readonly derivDt?: number | undefined
}

export interface PkfxSpawnPacket {
  readonly outEventIdx: number
  readonly count: number
  readonly baseSeq: number
  readonly emitterUid: number
  readonly parentLifeRatio: number
  /** Exact sub-frame emission fraction of item 0 within `[0, 1]` and per-item step. */
  readonly tStart?: number | undefined
  readonly tStep?: number | undefined
  readonly elementsByName: ReadonlyMap<string, PkfxPayloadElement>
}

export interface PkfxIncomingPayload {
  readonly emittedCount: number
  readonly spawnCount: number
  readonly lifeRatio: number
  readonly valuesByName: ReadonlyMap<string, readonly [number, number, number, number]>
}

export interface PkfxSoaFieldView {
  readonly f32: Float32Array
  readonly i32: Int32Array
  readonly lanes: number
}

export interface PkfxVmExecContext {
  effect: PkfxEffectDef
  layer: PkfxLayerDecl
  fieldViews: readonly PkfxSoaFieldView[]
  particleIndex: number
  particleUid: number
  effectUid: number
  attrF32: Float32Array // effect.attributes.length * 4
  attrI32: Int32Array
  dt: number
  sceneDt: number
  age: number
  running: boolean
  teleporting: boolean
  prevTransform: PkfxTransform
  curTransform: PkfxTransform
  /** Interpolation ratio along [prevTransform, curTransform] during spawn (0..1). */
  spawnT: number
  velX: number
  velY: number
  velZ: number
  view: PkfxViewFrame
  rngState: number
  incomingPayload: PkfxIncomingPayload | null
  killed: boolean
  nextAllocUid: () => number
  emittedPackets: PkfxSpawnPacket[]
  /** Optional deterministic cap on Bridson curl-noise octaves (default 8). */
  maxCurlOctaves?: number | undefined
}

// ============================================================================
// Deterministic Math, PRNG, Noise, Curves, Quaternions, Color
// ============================================================================

const SCRATCH_BUF = new ArrayBuffer(16)
const SCRATCH_F32 = new Float32Array(SCRATCH_BUF)
const SCRATCH_I32 = new Int32Array(SCRATCH_BUF)

function f32ToI32(v: number): number {
  SCRATCH_F32[0] = v
  return SCRATCH_I32[0]!
}

function i32ToF32(v: number): number {
  SCRATCH_I32[0] = v
  return SCRATCH_F32[0]!
}

export function nextRandU32(ctx: PkfxVmExecContext): number {
  let x = ctx.rngState | 0
  if (x === 0) x = 0x6d2b79f5
  x ^= x << 13
  x ^= x >>> 17
  x ^= x << 5
  ctx.rngState = x | 0
  return x >>> 0
}

function nextRand01(ctx: PkfxVmExecContext): number {
  return nextRandU32(ctx) / 4294967296
}

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1274126177)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0
  h ^= h >>> 16
  return (h >>> 0) / 4294967296 * 2 - 1
}

function hash1(ix: number): number {
  let h = Math.imul(ix ^ 0x27d4eb2d, 0x165667b1) | 0
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d) | 0
  h ^= h >>> 12
  return (h >>> 0) / 4294967296 * 2 - 1
}

function valueNoise1(x: number): number {
  const ix = Math.floor(x)
  const fx = x - ix
  const u = fx * fx * (3 - 2 * fx)
  const a = hash1(ix)
  const b = hash1(ix + 1)
  return a + (b - a) * u
}

function valueNoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = x - ix
  const fy = y - iy
  const fz = z - iz
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const uz = fz * fz * (3 - 2 * fz)

  const n000 = hash3(ix, iy, iz, seed)
  const n100 = hash3(ix + 1, iy, iz, seed)
  const n010 = hash3(ix, iy + 1, iz, seed)
  const n110 = hash3(ix + 1, iy + 1, iz, seed)
  const n001 = hash3(ix, iy, iz + 1, seed)
  const n101 = hash3(ix + 1, iy, iz + 1, seed)
  const n011 = hash3(ix, iy + 1, iz + 1, seed)
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed)

  const x00 = n000 + (n100 - n000) * ux
  const x10 = n010 + (n110 - n010) * ux
  const x01 = n001 + (n101 - n001) * ux
  const x11 = n011 + (n111 - n011) * ux
  const y0 = x00 + (x10 - x00) * uy
  const y1 = x01 + (x11 - x01) * uy
  return y0 + (y1 - y0) * uz
}

const PERLIN_GRAD3_FLAT = new Int8Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0,
  1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
  0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1,
  1, 1, 0, -1, 1, 0, 0, -1, 1, 0, -1, -1,
])
// Exact Euclidean length of every PERLIN_GRAD3_FLAT corner gradient `[±1, ±1, 0]` -> normalizes gradients to unit length.
const PERLIN_GRAD_LEN = Math.SQRT2
const CURL_G0 = new Float32Array(3)
const CURL_G1 = new Float32Array(3)
const CURL_G2 = new Float32Array(3)

function perlinCornerGradOff(baseHash: number, seedHash: number): number {
  let h = (baseHash + seedHash) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0
  h ^= h >>> 16
  return (h & 15) * 3
}

/** Exact C2 quintic 3D Perlin gradient noise derivative `(dN/dx, dN/dy, dN/dz)` from shared octave lattice terms. */
function perlin3GradPrecomp(
  h000: number, h100: number, h010: number, h110: number,
  h001: number, h101: number, h011: number, h111: number,
  seed: number,
  fx: number, fy: number, fz: number,
  fx1: number, fy1: number, fz1: number,
  ux: number, uy: number, uz: number,
  dux: number, duy: number, duz: number,
  out: Float32Array,
): void {
  const g = PERLIN_GRAD3_FLAT
  const sh = Math.imul(seed, 1274126177)
  const i000 = perlinCornerGradOff(h000, sh)
  const i100 = perlinCornerGradOff(h100, sh)
  const i010 = perlinCornerGradOff(h010, sh)
  const i110 = perlinCornerGradOff(h110, sh)
  const i001 = perlinCornerGradOff(h001, sh)
  const i101 = perlinCornerGradOff(h101, sh)
  const i011 = perlinCornerGradOff(h011, sh)
  const i111 = perlinCornerGradOff(h111, sh)

  const g000x = g[i000]!; const g000y = g[i000 + 1]!; const g000z = g[i000 + 2]!
  const g100x = g[i100]!; const g100y = g[i100 + 1]!; const g100z = g[i100 + 2]!
  const g010x = g[i010]!; const g010y = g[i010 + 1]!; const g010z = g[i010 + 2]!
  const g110x = g[i110]!; const g110y = g[i110 + 1]!; const g110z = g[i110 + 2]!
  const g001x = g[i001]!; const g001y = g[i001 + 1]!; const g001z = g[i001 + 2]!
  const g101x = g[i101]!; const g101y = g[i101 + 1]!; const g101z = g[i101 + 2]!
  const g011x = g[i011]!; const g011y = g[i011 + 1]!; const g011z = g[i011 + 2]!
  const g111x = g[i111]!; const g111y = g[i111 + 1]!; const g111z = g[i111 + 2]!

  const v000 = g000x * fx + g000y * fy + g000z * fz
  const v100 = g100x * fx1 + g100y * fy + g100z * fz
  const v010 = g010x * fx + g010y * fy1 + g010z * fz
  const v110 = g110x * fx1 + g110y * fy1 + g110z * fz
  const v001 = g001x * fx + g001y * fy + g001z * fz1
  const v101 = g101x * fx1 + g101y * fy + g101z * fz1
  const v011 = g011x * fx + g011y * fy1 + g011z * fz1
  const v111 = g111x * fx1 + g111y * fy1 + g111z * fz1

  const k1 = v100 - v000
  const k2 = v010 - v000
  const k3 = v001 - v000
  const k4 = v000 - v100 - v010 + v110
  const k5 = v000 - v010 - v001 + v011
  const k6 = v000 - v100 - v001 + v101
  const k7 = -v000 + v100 + v010 - v110 + v001 - v101 - v011 + v111

  const gx00 = g000x + (g100x - g000x) * ux
  const gx10 = g010x + (g110x - g010x) * ux
  const gx01 = g001x + (g101x - g001x) * ux
  const gx11 = g011x + (g111x - g011x) * ux
  const gx0 = gx00 + (gx10 - gx00) * uy
  const lgx = gx0 + (gx01 + (gx11 - gx01) * uy - gx0) * uz

  const gy00 = g000y + (g100y - g000y) * ux
  const gy10 = g010y + (g110y - g010y) * ux
  const gy01 = g001y + (g101y - g001y) * ux
  const gy11 = g011y + (g111y - g011y) * ux
  const gy0 = gy00 + (gy10 - gy00) * uy
  const lgy = gy0 + (gy01 + (gy11 - gy01) * uy - gy0) * uz

  const gz00 = g000z + (g100z - g000z) * ux
  const gz10 = g010z + (g110z - g010z) * ux
  const gz01 = g001z + (g101z - g001z) * ux
  const gz11 = g011z + (g111z - g011z) * ux
  const gz0 = gz00 + (gz10 - gz00) * uy
  const lgz = gz0 + (gz01 + (gz11 - gz01) * uy - gz0) * uz

  out[0] = lgx + (k1 + k4 * uy + k6 * uz + k7 * uy * uz) * dux
  out[1] = lgy + (k2 + k5 * uz + k4 * ux + k7 * uz * ux) * duy
  out[2] = lgz + (k3 + k6 * ux + k5 * uy + k7 * ux * uy) * duz
}

/**
 * Divergence-free multi-octave Bridson curl noise with exact unit-RMS octave normalization.
 * Each octave's potential is scaled by `amp / freq` so its analytic curl has amplitude `amp`
 * (preventing high-frequency octaves from inflating into white-noise wireframe spikes).
 */
function evalBridsonCurl3(
  x: number,
  y: number,
  z: number,
  octaves: number,
  roughness: number,
  seed: number,
  ampScale: number,
  out: Float32Array,
  oOff: number,
): void {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    !Number.isFinite(ampScale) ||
    ampScale === 0
  ) {
    out[oOff] = 0
    out[oOff + 1] = 0
    out[oOff + 2] = 0
    return
  }
  const nOct = Math.max(1, Math.min(8, Number.isFinite(octaves) ? octaves | 0 : 1))
  const rgh = Number.isFinite(roughness) ? Math.max(0.05, Math.min(1, roughness)) : 0.5
  const sd = Number.isFinite(seed) ? seed | 0 : 0
  let cx = 0
  let cy = 0
  let cz = 0
  let amp = 1
  let freq = 1
  let sumAmpSq = 0
  for (let o = 0; o < nOct; o += 1) {
    const ox = x * freq
    const oy = y * freq
    const oz = z * freq
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) break
    const ix = Math.floor(ox)
    const iy = Math.floor(oy)
    const iz = Math.floor(oz)
    const fx = ox - ix
    const fy = oy - iy
    const fz = oz - iz
    const fx1 = fx - 1
    const fy1 = fy - 1
    const fz1 = fz - 1
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
    const dux = 30 * fx * fx * fx1 * fx1
    const duy = 30 * fy * fy * fy1 * fy1
    const duz = 30 * fz * fz * fz1 * fz1
    const ix0 = Math.imul(ix, 374761393)
    const ix1 = Math.imul(ix + 1, 374761393)
    const iy0 = Math.imul(iy, 668265263)
    const iy1 = Math.imul(iy + 1, 668265263)
    const iz0 = Math.imul(iz, 2147483647)
    const iz1 = Math.imul(iz + 1, 2147483647)
    const h000 = (ix0 + iy0 + iz0) | 0
    const h100 = (ix1 + iy0 + iz0) | 0
    const h010 = (ix0 + iy1 + iz0) | 0
    const h110 = (ix1 + iy1 + iz0) | 0
    const h001 = (ix0 + iy0 + iz1) | 0
    const h101 = (ix1 + iy0 + iz1) | 0
    const h011 = (ix0 + iy1 + iz1) | 0
    const h111 = (ix1 + iy1 + iz1) | 0
    const oSeed = sd + o * 97
    perlin3GradPrecomp(h000, h100, h010, h110, h001, h101, h011, h111, oSeed, fx, fy, fz, fx1, fy1, fz1, ux, uy, uz, dux, duy, duz, CURL_G0)
    perlin3GradPrecomp(h000, h100, h010, h110, h001, h101, h011, h111, oSeed + 100, fx, fy, fz, fx1, fy1, fz1, ux, uy, uz, dux, duy, duz, CURL_G1)
    perlin3GradPrecomp(h000, h100, h010, h110, h001, h101, h011, h111, oSeed + 200, fx, fy, fz, fx1, fy1, fz1, ux, uy, uz, dux, duy, duz, CURL_G2)
    cx += (CURL_G2[1]! - CURL_G1[2]!) * amp
    cy += (CURL_G0[2]! - CURL_G2[0]!) * amp
    cz += (CURL_G1[0]! - CURL_G0[1]!) * amp
    sumAmpSq += amp * amp
    amp *= rgh
    freq *= 2.0
  }
  const scale = sumAmpSq > 0 ? ampScale / (PERLIN_GRAD_LEN * Math.sqrt(sumAmpSq)) : 0
  const rx = cx * scale
  const ry = cy * scale
  const rz = cz * scale
  out[oOff] = Number.isFinite(rx) ? rx : 0
  out[oOff + 1] = Number.isFinite(ry) ? ry : 0
  out[oOff + 2] = Number.isFinite(rz) ? rz : 0
}

function sampleCurve(
  curve: PkfxCurveSampler,
  rawT: number,
  out: Float32Array,
  outOff: number,
  derivative: boolean,
): void {
  const n = curve.count
  const dim = curve.dim
  if (dim === 1) {
    if (n <= 0) {
      out[outOff] = 0
      return
    }
    const vals = curve.values
    if (n === 1) {
      out[outOff] = derivative ? 0 : (vals[0] ?? 0)
      return
    }
    const times = curve.times
    const t0 = times[0]!
    const tEnd = times[n - 1]!
    let t = Number.isFinite(rawT) ? rawT : t0
    if (curve.wrap === 2 && tEnd > t0) {
      const span = tEnd - t0
      t = t0 + ((((t - t0) % span) + span) % span)
    } else if (t <= t0) {
      out[outOff] = derivative ? 0 : (vals[0] ?? 0)
      return
    } else if (t >= tEnd) {
      out[outOff] = derivative ? 0 : (vals[n - 1] ?? 0)
      return
    }
    let seg = 0
    while (seg < n - 2 && t > times[seg + 1]!) {
      seg += 1
    }
    const ta = times[seg]!
    const dt = times[seg + 1]! - ta
    const u = dt > 1e-12 ? (t - ta) / dt : 0
    const p0 = vals[seg]!
    const p1 = vals[seg + 1]!
    const tang = curve.tangents
    if (curve.interp === 1 || tang === null || tang.length < (seg + 2) * 2) {
      out[outOff] = derivative ? (p1 - p0) * (dt > 1e-12 ? 1 / dt : 0) : p0 + (p1 - p0) * u
      return
    }
    const u2 = u * u
    const m0 = tang[seg * 2 + 1]! * dt
    const m1 = tang[(seg + 1) * 2]! * dt
    if (derivative) {
      const invDt = dt > 1e-12 ? 1 / dt : 0
      out[outOff] = ((6 * u2 - 6 * u) * p0 + (3 * u2 - 4 * u + 1) * m0 + (-6 * u2 + 6 * u) * p1 + (3 * u2 - 2 * u) * m1) * invDt
    } else {
      const u3 = u2 * u
      out[outOff] = (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1
    }
    return
  }
  if (n <= 0) {
    for (let d = 0; d < dim; d += 1) out[outOff + d] = 0
    return
  }
  if (n === 1) {
    for (let d = 0; d < dim; d += 1) out[outOff + d] = derivative ? 0 : (curve.values[d] ?? 0)
    return
  }
  const times = curve.times
  const t0 = times[0]!
  const tEnd = times[n - 1]!
  let t = Number.isFinite(rawT) ? rawT : t0
  if (curve.wrap === 2 && tEnd > t0) {
    const span = tEnd - t0
    t = t0 + ((((t - t0) % span) + span) % span)
  } else {
    if (t <= t0) {
      for (let d = 0; d < dim; d += 1) out[outOff + d] = derivative ? 0 : (curve.values[d] ?? 0)
      return
    }
    if (t >= tEnd) {
      const base = (n - 1) * dim
      for (let d = 0; d < dim; d += 1) out[outOff + d] = derivative ? 0 : (curve.values[base + d] ?? 0)
      return
    }
  }

  let seg = 0
  while (seg < n - 2 && t > times[seg + 1]!) {
    seg += 1
  }
  const ta = times[seg]!
  const tb = times[seg + 1]!
  const dt = tb - ta
  const u = dt > 1e-12 ? (t - ta) / dt : 0
  const vals = curve.values
  const tang = curve.tangents
  const baseA = seg * dim
  const baseB = (seg + 1) * dim

  if (curve.interp === 1 || tang === null || tang.length < (seg + 2) * dim * 2) {
    const invDt = dt > 1e-12 ? 1 / dt : 0
    for (let d = 0; d < dim; d += 1) {
      const p0 = vals[baseA + d]!
      const p1 = vals[baseB + d]!
      out[outOff + d] = derivative ? (p1 - p0) * invDt : p0 + (p1 - p0) * u
    }
    return
  }

  // Cubic Hermite: tangents stored as [in_0..in_dim-1, out_0..out_dim-1] per key
  const u2 = u * u
  const u3 = u2 * u
  if (derivative) {
    const invDt = dt > 1e-12 ? 1 / dt : 0
    const dh00 = 6 * u2 - 6 * u
    const dh10 = 3 * u2 - 4 * u + 1
    const dh01 = -6 * u2 + 6 * u
    const dh11 = 3 * u2 - 2 * u
    for (let d = 0; d < dim; d += 1) {
      const p0 = vals[baseA + d]!
      const p1 = vals[baseB + d]!
      const m0 = tang[seg * dim * 2 + dim + d]! * dt
      const m1 = tang[(seg + 1) * dim * 2 + d]! * dt
      out[outOff + d] = (dh00 * p0 + dh10 * m0 + dh01 * p1 + dh11 * m1) * invDt
    }
  } else {
    const h00 = 2 * u3 - 3 * u2 + 1
    const h10 = u3 - 2 * u2 + u
    const h01 = -2 * u3 + 3 * u2
    const h11 = u3 - u2
    for (let d = 0; d < dim; d += 1) {
      const p0 = vals[baseA + d]!
      const p1 = vals[baseB + d]!
      const m0 = tang[seg * dim * 2 + dim + d]! * dt
      const m1 = tang[(seg + 1) * dim * 2 + d]! * dt
      out[outOff + d] = h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1
    }
  }
}

function quatRotateVec(
  qx: number, qy: number, qz: number, qw: number,
  vx: number, vy: number, vz: number,
  out: Float32Array, o: number,
): void {
  const tx = 2 * (qy * vz - qz * vy)
  const ty = 2 * (qz * vx - qx * vz)
  const tz = 2 * (qx * vy - qy * vx)
  out[o] = vx + qw * tx + (qy * tz - qz * ty)
  out[o + 1] = vy + qw * ty + (qz * tx - qx * tz)
  out[o + 2] = vz + qw * tz + (qx * ty - qy * tx)
}

function quatMult(
  ax: number, ay: number, az: number, aw: number,
  bx: number, by: number, bz: number, bw: number,
  out: Float32Array, o: number,
): void {
  out[o] = aw * bx + ax * bw + ay * bz - az * by
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz
}

function basisToQuat(
  xx: number, xy: number, xz: number,
  yx: number, yy: number, yz: number,
  zx: number, zy: number, zz: number,
  out: Float32Array, o: number,
): void {
  const trace = xx + yy + zz
  let qx: number
  let qy: number
  let qz: number
  let qw: number
  // Columns are basis vectors X=(xx,xy,xz), Y=(yx,yy,yz), Z=(zx,zy,zz):
  // m[row][col] => m21=yz, m12=zy, m02=zx, m20=xz, m10=xy, m01=yx.
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1)
    qw = 0.25 / s
    qx = (yz - zy) * s
    qy = (zx - xz) * s
    qz = (xy - yx) * s
  } else if (xx > yy && xx > zz) {
    const s = 2 * Math.sqrt(1 + xx - yy - zz)
    qw = (yz - zy) / s
    qx = 0.25 * s
    qy = (yx + xy) / s
    qz = (zx + xz) / s
  } else if (yy > zz) {
    const s = 2 * Math.sqrt(1 + yy - xx - zz)
    qw = (zx - xz) / s
    qx = (yx + xy) / s
    qy = 0.25 * s
    qz = (zy + yz) / s
  } else {
    const s = 2 * Math.sqrt(1 + zz - xx - yy)
    qw = (xy - yx) / s
    qx = (zx + xz) / s
    qy = (zy + yz) / s
    qz = 0.25 * s
  }
  const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
  out[o] = qx * inv
  out[o + 1] = qy * inv
  out[o + 2] = qz * inv
  out[o + 3] = qw * inv
}

function orientFromForwardUp(
  fx: number, fy: number, fz: number,
  ux: number, uy: number, uz: number,
  out: Float32Array, o: number,
): void {
  const fl = Math.hypot(fx, fy, fz)
  if (fl < 1e-8) {
    out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 1
    return
  }
  const zx = fx / fl; const zy = fy / fl; const zz = fz / fl
  let rx = uy * zz - uz * zy
  let ry = uz * zx - ux * zz
  let rz = ux * zy - uy * zx
  let rl = Math.hypot(rx, ry, rz)
  if (rl < 1e-6) {
    const ax = Math.abs(zy) < 0.9 ? 0 : 1
    const ay = Math.abs(zy) < 0.9 ? 1 : 0
    rx = ay * zz
    ry = -ax * zz
    rz = ax * zy - ay * zx
    rl = Math.max(1e-8, Math.hypot(rx, ry, rz))
  }
  rx /= rl; ry /= rl; rz /= rl
  const yx = zy * rz - zz * ry
  const yy = zz * rx - zx * rz
  const yz = zx * ry - zy * rx
  basisToQuat(rx, ry, rz, yx, yy, yz, zx, zy, zz, out, o)
}

function rgb2hsv(r: number, g: number, b: number, a: number, out: Float32Array, o: number): void {
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const d = mx - mn
  let h = 0
  if (d > 1e-8) {
    if (mx === r) h = ((g - b) / d) % 6
    else if (mx === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h /= 6
    if (h < 0) h += 1
  }
  const s = mx > 1e-8 ? d / mx : 0
  out[o] = h
  out[o + 1] = s
  out[o + 2] = mx
  out[o + 3] = a
}

function hsv2rgb(h: number, s: number, v: number, a: number, out: Float32Array, o: number): void {
  const hw = ((h % 1) + 1) % 1
  const i = Math.floor(hw * 6)
  const f = hw * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  let r: number; let g: number; let b: number
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break
    case 1: r = q; g = v; b = p; break
    case 2: r = p; g = v; b = t; break
    case 3: r = p; g = q; b = v; break
    case 4: r = t; g = p; b = v; break
    default: r = v; g = p; b = q; break
  }
  out[o] = r
  out[o + 1] = g
  out[o + 2] = b
  out[o + 3] = a
}

function interpTransform(
  a: PkfxTransform,
  b: PkfxTransform,
  t: number,
  out: Float32Array,
): void {
  if (t >= 1 || a === b) {
    out[0] = b.px
    out[1] = b.py
    out[2] = b.pz
    out[3] = b.qx
    out[4] = b.qy
    out[5] = b.qz
    out[6] = b.qw
    out[7] = b.sx
    out[8] = b.sy
    out[9] = b.sz
    return
  }
  const u = Math.max(0, t)
  out[0] = a.px + (b.px - a.px) * u
  out[1] = a.py + (b.py - a.py) * u
  out[2] = a.pz + (b.pz - a.pz) * u
  // Nlerp quaternion (shortest arc)
  const dot = a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw
  const sign = dot < 0 ? -1 : 1
  let qx = a.qx + (b.qx * sign - a.qx) * u
  let qy = a.qy + (b.qy * sign - a.qy) * u
  let qz = a.qz + (b.qz * sign - a.qz) * u
  let qw = a.qw + (b.qw * sign - a.qw) * u
  const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
  out[3] = qx * inv
  out[4] = qy * inv
  out[5] = qz * inv
  out[6] = qw * inv
  out[7] = a.sx + (b.sx - a.sx) * u
  out[8] = a.sy + (b.sy - a.sy) * u
  out[9] = a.sz + (b.sz - a.sz) * u
}

const SHAPE_Q16 = 65535
const TWO_PI = Math.PI * 2

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0
  return v >= 1 ? 1 : v
}

function getShapeKind(sh: PkfxShapeSampler): 0 | 1 | 3 {
  if (sh.dimensions !== null || sh.shapeType === 1) return 1
  if (sh.shapeType === 3 || sh.height > 0) return 3
  return 0
}

function shapeEulerToQuat(
  rot: readonly [number, number, number] | null,
  out: Float32Array,
  o: number,
): boolean {
  if (rot === null) {
    out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 1
    return false
  }
  const r0 = finiteOr(rot[0], 0)
  const r1 = finiteOr(rot[1], 0)
  const r2 = finiteOr(rot[2], 0)
  if (r0 === 0 && r1 === 0 && r2 === 0) {
    out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 1
    return false
  }
  const maxAbs = Math.max(Math.abs(r0), Math.abs(r1), Math.abs(r2))
  const toRad = maxAbs > TWO_PI + 1e-3 ? Math.PI / 180 : 1
  const hx = r0 * toRad * 0.5
  const hy = r1 * toRad * 0.5
  const hz = r2 * toRad * 0.5
  const cx = Math.cos(hx); const sx = Math.sin(hx)
  const cy = Math.cos(hy); const sy = Math.sin(hy)
  const cz = Math.cos(hz); const sz = Math.sin(hz)
  // Intrinsic XYZ / extrinsic ZYX: q = qz * qy * qx
  const qx = sx * cy * cz - cx * sy * sz
  const qy = cx * sy * cz + sx * cy * sz
  const qz = cx * cy * sz - sx * sy * cz
  const qw = cx * cy * cz + sx * sy * sz
  const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
  out[o] = qx * inv
  out[o + 1] = qy * inv
  out[o + 2] = qz * inv
  out[o + 3] = qw * inv
  return true
}

function shapeLocalToWorldPoint(
  sh: PkfxShapeSampler,
  lx: number,
  ly: number,
  lz: number,
  out: Float32Array,
  o: number,
  scratch: Float32Array,
): void {
  const sc = sh.scale
  const sx = sc !== null ? finiteOr(sc[0], 1) : 1
  const sy = sc !== null ? finiteOr(sc[1], 1) : 1
  const sz = sc !== null ? finiteOr(sc[2], 1) : 1
  let px = finiteOr(lx, 0) * sx
  let py = finiteOr(ly, 0) * sy
  let pz = finiteOr(lz, 0) * sz
  if (shapeEulerToQuat(sh.rotation, scratch, 0)) {
    quatRotateVec(scratch[0]!, scratch[1]!, scratch[2]!, scratch[3]!, px, py, pz, scratch, 4)
    px = scratch[4]!
    py = scratch[5]!
    pz = scratch[6]!
  }
  const pos = sh.position
  if (pos !== null) {
    px += finiteOr(pos[0], 0)
    py += finiteOr(pos[1], 0)
    pz += finiteOr(pos[2], 0)
  }
  out[o] = finiteOr(px, 0)
  out[o + 1] = finiteOr(py, 0)
  out[o + 2] = finiteOr(pz, 0)
}

function shapeWorldToLocalPoint(
  sh: PkfxShapeSampler,
  wx: number,
  wy: number,
  wz: number,
  out: Float32Array,
  o: number,
  scratch: Float32Array,
): void {
  let px = finiteOr(wx, 0)
  let py = finiteOr(wy, 0)
  let pz = finiteOr(wz, 0)
  const pos = sh.position
  if (pos !== null) {
    px -= finiteOr(pos[0], 0)
    py -= finiteOr(pos[1], 0)
    pz -= finiteOr(pos[2], 0)
  }
  if (shapeEulerToQuat(sh.rotation, scratch, 0)) {
    quatRotateVec(-scratch[0]!, -scratch[1]!, -scratch[2]!, scratch[3]!, px, py, pz, scratch, 4)
    px = scratch[4]!
    py = scratch[5]!
    pz = scratch[6]!
  }
  const sc = sh.scale
  const sx = sc !== null ? finiteOr(sc[0], 1) : 1
  const sy = sc !== null ? finiteOr(sc[1], 1) : 1
  const sz = sc !== null ? finiteOr(sc[2], 1) : 1
  out[o] = Math.abs(sx) > 1e-6 ? px / sx : 0
  out[o + 1] = Math.abs(sy) > 1e-6 ? py / sy : 0
  out[o + 2] = Math.abs(sz) > 1e-6 ? pz / sz : 0
}

function shapeLocalToWorldNormal(
  sh: PkfxShapeSampler,
  nx: number,
  ny: number,
  nz: number,
  out: Float32Array,
  o: number,
  scratch: Float32Array,
): void {
  const sc = sh.scale
  const sx = sc !== null ? finiteOr(sc[0], 1) : 1
  const sy = sc !== null ? finiteOr(sc[1], 1) : 1
  const sz = sc !== null ? finiteOr(sc[2], 1) : 1
  let wx = Math.abs(sx) > 1e-6 ? finiteOr(nx, 0) / sx : finiteOr(nx, 0)
  let wy = Math.abs(sy) > 1e-6 ? finiteOr(ny, 0) / sy : finiteOr(ny, 0)
  let wz = Math.abs(sz) > 1e-6 ? finiteOr(nz, 0) / sz : finiteOr(nz, 0)
  if (shapeEulerToQuat(sh.rotation, scratch, 0)) {
    quatRotateVec(scratch[0]!, scratch[1]!, scratch[2]!, scratch[3]!, wx, wy, wz, scratch, 4)
    wx = scratch[4]!
    wy = scratch[5]!
    wz = scratch[6]!
  }
  const len = Math.hypot(wx, wy, wz)
  if (!Number.isFinite(len) || len < 1e-8) {
    out[o] = 0; out[o + 1] = 1; out[o + 2] = 0
  } else {
    out[o] = wx / len
    out[o + 1] = wy / len
    out[o + 2] = wz / len
  }
}

function shapeBoxHalfExtents(sh: PkfxShapeSampler): readonly [number, number, number] {
  const d = sh.dimensions
  if (d !== null) {
    return [
      Math.max(0, finiteOr(d[0], 0)) * 0.5,
      Math.max(0, finiteOr(d[1], 0)) * 0.5,
      Math.max(0, finiteOr(d[2], 0)) * 0.5,
    ]
  }
  const r = Math.max(0, finiteOr(sh.radius, 1))
  return [r, r, r]
}

function sampleShapePCoordsRand(
  sh: PkfxShapeSampler,
  ctx: PkfxVmExecContext,
  outI: Int32Array,
  o: number,
): void {
  const kind = getShapeKind(sh)
  if (kind === 1) {
    const [hx, hy, hz] = shapeBoxHalfExtents(sh)
    const ax = hy * hz
    const ay = hx * hz
    const az = hx * hy
    const total = ax + ay + az
    let face: number
    if (total > 1e-12) {
      const pick = nextRand01(ctx) * total
      const side = nextRand01(ctx) < 0.5 ? 0 : 1
      if (pick < ax) face = side
      else if (pick < ax + ay) face = 2 + side
      else face = 4 + side
    } else {
      face = Math.min(5, Math.floor(nextRand01(ctx) * 6))
    }
    outI[o] = Math.round(clamp01(nextRand01(ctx)) * SHAPE_Q16)
    outI[o + 1] = Math.round(clamp01(nextRand01(ctx)) * SHAPE_Q16)
    outI[o + 2] = face
    return
  }
  if (kind === 3) {
    const rad = Math.max(0, finiteOr(sh.radius, 1))
    const inner = Math.max(0, Math.min(rad, finiteOr(sh.innerRadius, 0)))
    const h = Math.max(0, finiteOr(sh.height, 0))
    const u = nextRand01(ctx)
    if (h <= 1e-6) {
      const v = Math.sqrt(nextRand01(ctx))
      outI[o] = Math.round(clamp01(u) * SHAPE_Q16)
      outI[o + 1] = Math.round(clamp01(v) * SHAPE_Q16)
      outI[o + 2] = 1
      return
    }
    const latArea = TWO_PI * rad * h
    const capArea = Math.PI * Math.max(0, rad * rad - inner * inner)
    const tot = latArea + 2 * capArea
    let face = 0
    if (tot > 1e-12) {
      const p = nextRand01(ctx) * tot
      if (p < latArea) face = 0
      else if (p < latArea + capArea) face = 1
      else face = 2
    }
    const v = face === 0 ? nextRand01(ctx) : Math.sqrt(nextRand01(ctx))
    outI[o] = Math.round(clamp01(u) * SHAPE_Q16)
    outI[o + 1] = Math.round(clamp01(v) * SHAPE_Q16)
    outI[o + 2] = face
    return
  }
  // Sphere
  const u = nextRand01(ctx)
  const v = nextRand01(ctx)
  const rad = Math.max(0, finiteOr(sh.radius, 1))
  const inner = Math.max(0, Math.min(rad, finiteOr(sh.innerRadius, 0)))
  const w = inner > 0 && inner < rad ? Math.sqrt(nextRand01(ctx)) : 1
  outI[o] = Math.round(clamp01(u) * SHAPE_Q16)
  outI[o + 1] = Math.round(clamp01(v) * SHAPE_Q16)
  outI[o + 2] = Math.round(clamp01(w) * SHAPE_Q16)
}

function projectShapePCoords(
  sh: PkfxShapeSampler,
  wx: number,
  wy: number,
  wz: number,
  outI: Int32Array,
  o: number,
  scratch: Float32Array,
): void {
  shapeWorldToLocalPoint(sh, wx, wy, wz, scratch, 8, scratch)
  const lx = scratch[8]!
  const ly = scratch[9]!
  const lz = scratch[10]!
  const kind = getShapeKind(sh)

  if (kind === 1) {
    const [hx, hy, hz] = shapeBoxHalfExtents(sh)
    const cx = Math.max(-hx, Math.min(hx, lx))
    const cy = Math.max(-hy, Math.min(hy, ly))
    const cz = Math.max(-hz, Math.min(hz, lz))
    const ox = Math.abs(lx) - hx
    const oy = Math.abs(ly) - hy
    const oz = Math.abs(lz) - hz
    let face = 0
    if (ox > 0 || oy > 0 || oz > 0) {
      if (ox >= oy && ox >= oz) face = lx >= 0 ? 0 : 1
      else if (oy >= oz) face = ly >= 0 ? 2 : 3
      else face = lz >= 0 ? 4 : 5
    } else {
      const d0 = hx - lx
      const d1 = hx + lx
      const d2 = hy - ly
      const d3 = hy + ly
      const d4 = hz - lz
      const d5 = hz + lz
      let best = d0
      face = 0
      if (d1 < best) { best = d1; face = 1 }
      if (d2 < best) { best = d2; face = 2 }
      if (d3 < best) { best = d3; face = 3 }
      if (d4 < best) { best = d4; face = 4 }
      if (d5 < best) { face = 5 }
    }
    let u = 0.5
    let v = 0.5
    if (face === 0 || face === 1) {
      u = hy > 1e-8 ? (cy / hy + 1) * 0.5 : 0.5
      v = hz > 1e-8 ? (cz / hz + 1) * 0.5 : 0.5
    } else if (face === 2 || face === 3) {
      u = hx > 1e-8 ? (cx / hx + 1) * 0.5 : 0.5
      v = hz > 1e-8 ? (cz / hz + 1) * 0.5 : 0.5
    } else {
      u = hx > 1e-8 ? (cx / hx + 1) * 0.5 : 0.5
      v = hy > 1e-8 ? (cy / hy + 1) * 0.5 : 0.5
    }
    outI[o] = Math.round(clamp01(u) * SHAPE_Q16)
    outI[o + 1] = Math.round(clamp01(v) * SHAPE_Q16)
    outI[o + 2] = face
    return
  }

  if (kind === 3) {
    const rad = Math.max(0, finiteOr(sh.radius, 1))
    const inner = Math.max(0, Math.min(rad, finiteOr(sh.innerRadius, 0)))
    const halfH = Math.max(0, finiteOr(sh.height, 0)) * 0.5
    const r = Math.hypot(lx, lz)
    let phi = r > 1e-8 ? Math.atan2(lz, lx) : 0
    if (phi < 0) phi += TWO_PI
    const u = clamp01(phi / TWO_PI)
    if (halfH <= 1e-6) {
      const rc = Math.max(inner, Math.min(rad, r))
      const v = rad > inner + 1e-8 ? clamp01((rc - inner) / (rad - inner)) : 1
      outI[o] = Math.round(u * SHAPE_Q16)
      outI[o + 1] = Math.round(v * SHAPE_Q16)
      outI[o + 2] = 1
      return
    }
    const clampedY = Math.max(-halfH, Math.min(halfH, ly))
    const clampedR = Math.max(inner, Math.min(rad, r))
    const dLat = (r - rad) * (r - rad) + (ly - clampedY) * (ly - clampedY)
    const dTop = (r - clampedR) * (r - clampedR) + (ly - halfH) * (ly - halfH)
    const dBot = (r - clampedR) * (r - clampedR) + (ly + halfH) * (ly + halfH)
    let face = 0
    let best = dLat
    if (dTop < best) { best = dTop; face = 1 }
    if (dBot < best) { face = 2 }
    const v =
      face === 0
        ? clamp01((clampedY + halfH) / (2 * halfH))
        : rad > inner + 1e-8
          ? clamp01((clampedR - inner) / (rad - inner))
          : 1
    outI[o] = Math.round(u * SHAPE_Q16)
    outI[o + 1] = Math.round(v * SHAPE_Q16)
    outI[o + 2] = face
    return
  }

  // Sphere
  const len = Math.hypot(lx, ly, lz)
  const nx = len > 1e-8 ? lx / len : 0
  const ny = len > 1e-8 ? ly / len : 1
  const nz = len > 1e-8 ? lz / len : 0
  let phi = Math.atan2(nz, nx)
  if (phi < 0) phi += TWO_PI
  const u = clamp01(phi / TWO_PI)
  const v = clamp01((ny + 1) * 0.5)
  outI[o] = Math.round(u * SHAPE_Q16)
  outI[o + 1] = Math.round(v * SHAPE_Q16)
  outI[o + 2] = SHAPE_Q16
}

function evalShapeFromPCoords(
  sh: PkfxShapeSampler,
  pc0: number,
  pc1: number,
  pc2: number,
  wantNormal: boolean,
  out: Float32Array,
  o: number,
  scratch: Float32Array,
): void {
  const u = clamp01((pc0 | 0) / SHAPE_Q16)
  const v = clamp01((pc1 | 0) / SHAPE_Q16)
  const kind = getShapeKind(sh)
  let lx = 0; let ly = 0; let lz = 0
  let nx = 0; let ny = 1; let nz = 0

  if (kind === 1) {
    const [hx, hy, hz] = shapeBoxHalfExtents(sh)
    const su = u * 2 - 1
    const sv = v * 2 - 1
    const face = ((pc2 | 0) % 6 + 6) % 6
    if (face === 0) { lx = hx; ly = su * hy; lz = sv * hz; nx = 1; ny = 0; nz = 0 }
    else if (face === 1) { lx = -hx; ly = su * hy; lz = sv * hz; nx = -1; ny = 0; nz = 0 }
    else if (face === 2) { lx = su * hx; ly = hy; lz = sv * hz; nx = 0; ny = 1; nz = 0 }
    else if (face === 3) { lx = su * hx; ly = -hy; lz = sv * hz; nx = 0; ny = -1; nz = 0 }
    else if (face === 4) { lx = su * hx; ly = sv * hy; lz = hz; nx = 0; ny = 0; nz = 1 }
    else { lx = su * hx; ly = sv * hy; lz = -hz; nx = 0; ny = 0; nz = -1 }
  } else if (kind === 3) {
    const rad = Math.max(0, finiteOr(sh.radius, 1))
    const inner = Math.max(0, Math.min(rad, finiteOr(sh.innerRadius, 0)))
    const h = Math.max(0, finiteOr(sh.height, 0))
    const phi = u * TWO_PI
    const c = Math.cos(phi)
    const s = Math.sin(phi)
    const face = ((pc2 | 0) % 3 + 3) % 3
    if (face === 0 && h > 1e-6) {
      lx = c * rad
      ly = (v - 0.5) * h
      lz = s * rad
      nx = c; ny = 0; nz = s
    } else if (face === 2 && h > 1e-6) {
      const r = inner + (rad - inner) * v
      lx = c * r
      ly = -0.5 * h
      lz = s * r
      nx = 0; ny = -1; nz = 0
    } else {
      const r = inner + (rad - inner) * v
      lx = c * r
      ly = 0.5 * h
      lz = s * r
      nx = 0; ny = 1; nz = 0
    }
  } else {
    const rad = Math.max(0, finiteOr(sh.radius, 1))
    const inner = Math.max(0, Math.min(rad, finiteOr(sh.innerRadius, 0)))
    const phi = u * TWO_PI
    const cosT = v * 2 - 1
    const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT))
    nx = sinT * Math.cos(phi)
    ny = cosT
    nz = sinT * Math.sin(phi)
    const rawW = pc2 | 0
    const w = rawW <= 0 && inner === 0 ? 1 : clamp01(rawW / SHAPE_Q16)
    const r = inner + (rad - inner) * w
    lx = nx * r
    ly = ny * r
    lz = nz * r
  }

  if (wantNormal) {
    shapeLocalToWorldNormal(sh, nx, ny, nz, out, o, scratch)
  } else {
    shapeLocalToWorldPoint(sh, lx, ly, lz, out, o, scratch)
  }
}

// ============================================================================
// Reusable VM Scratch State (zero per-particle heap allocation)
// ============================================================================

const ONE_F32_BITS = 0x3f800000
const MAX_SPAWN_PER_STEP = 64

interface TempBatch {
  count: number
  baseSeq: number
  emitterUid: number
  tStart: number
  tStep: number
}

interface TempPacket {
  outEventIdx: number
  batchIdx: number
  slotIndices: number[]
  elemIndices: number[]
  slotCount: number
}

interface MutablePayloadElement {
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

interface MutableSpawnPacket {
  outEventIdx: number
  count: number
  baseSeq: number
  emitterUid: number
  parentLifeRatio: number
  tStart: number | undefined
  tStep: number | undefined
  elementsByName: Map<string, PkfxPayloadElement>
}

export class PkfxVm {
  private regU_F32 = new Float32Array(32 * 4)
  private regU_I32 = new Int32Array(this.regU_F32.buffer)
  private regE_F32 = new Float32Array(64 * 4)
  private regE_I32 = new Int32Array(this.regE_F32.buffer)
  private regV_F32 = new Float32Array(256 * 4)
  private regV_I32 = new Int32Array(this.regV_F32.buffer)
  private readonly banksF: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    this.regU_F32,
    this.regU_F32,
    this.regE_F32,
    this.regV_F32,
  ]
  private readonly banksI: [Int32Array, Int32Array, Int32Array, Int32Array] = [
    this.regU_I32,
    this.regU_I32,
    this.regE_I32,
    this.regV_I32,
  ]

  private readonly tmpF = new Float32Array(16)
  private readonly tmpI = new Int32Array(16)
  private readonly argF: Float32Array[] = []
  private readonly argI: Int32Array[] = []
  private readonly argOff = new Int32Array(16)
  private readonly batchPool: TempBatch[] = []
  private batchCount = 0
  private readonly packetPool: TempPacket[] = []
  private packetCount = 0
  private readonly elemPool: MutablePayloadElement[] = []
  private elemCount = 0
  private readonly emittedPool: MutableSpawnPacket[] = []
  private emittedCount = 0

  private allocBatch(
    count: number,
    baseSeq: number,
    emitterUid: number,
    tStart: number,
    tStep: number,
  ): number {
    const idx = this.batchCount
    this.batchCount = idx + 1
    let b = this.batchPool[idx]
    if (b === undefined) {
      b = { count, baseSeq, emitterUid, tStart, tStep }
      this.batchPool.push(b)
    } else {
      b.count = count
      b.baseSeq = baseSeq
      b.emitterUid = emitterUid
      b.tStart = tStart
      b.tStep = tStep
    }
    return idx
  }

  private allocPacket(outEventIdx: number, batchIdx: number): number {
    const idx = this.packetCount
    this.packetCount = idx + 1
    let p = this.packetPool[idx]
    if (p === undefined) {
      p = { outEventIdx, batchIdx, slotIndices: [], elemIndices: [], slotCount: 0 }
      this.packetPool.push(p)
    } else {
      p.outEventIdx = outEventIdx
      p.batchIdx = batchIdx
      p.slotCount = 0
    }
    return idx
  }

  private allocEmittedPacket(): MutableSpawnPacket {
    const idx = this.emittedCount
    this.emittedCount = idx + 1
    let p = this.emittedPool[idx]
    if (p === undefined) {
      p = {
        outEventIdx: 0,
        count: 0,
        baseSeq: 0,
        emitterUid: 0,
        parentLifeRatio: 0,
        tStart: 1,
        tStep: 0,
        elementsByName: new Map<string, PkfxPayloadElement>(),
      }
      this.emittedPool.push(p)
    } else {
      p.elementsByName.clear()
    }
    return p
  }

  private ensureRegs(u: number, e: number, v: number): void {
    if ((u + 1) * 4 > this.regU_F32.length) {
      this.regU_F32 = new Float32Array((u + 8) * 4)
      this.regU_I32 = new Int32Array(this.regU_F32.buffer)
      this.banksF[1] = this.regU_F32
      this.banksI[1] = this.regU_I32
    }
    if ((e + 1) * 4 > this.regE_F32.length) {
      this.regE_F32 = new Float32Array((e + 8) * 4)
      this.regE_I32 = new Int32Array(this.regE_F32.buffer)
      this.banksF[2] = this.regE_F32
      this.banksI[2] = this.regE_I32
    }
    if ((v + 1) * 4 > this.regV_F32.length) {
      this.regV_F32 = new Float32Array((v + 16) * 4)
      this.regV_I32 = new Int32Array(this.regV_F32.buffer)
      this.banksF[3] = this.regV_F32
      this.banksI[3] = this.regV_I32
    }
  }

  execute(blob: PkfxCompiledBlob, ctx: PkfxVmExecContext): void {
    this.ensureRegs(blob.regConst, blob.regInst, blob.regSimd)
    this.batchCount = 0
    this.packetCount = 0
    this.elemCount = 0
    this.emittedCount = 0

    const code = getDecodedPkfxBlob(blob).code
    const len = code.length
    const bF = this.banksF
    const bI = this.banksI
    bF[0] = blob.cpF32
    bI[0] = blob.cpI32
    const layer = ctx.layer
    const layerFields = layer.fields
    const fieldViews = ctx.fieldViews
    const pIdx = ctx.particleIndex
    const attrI32 = ctx.attrI32
    const tmpF = this.tmpF
    const tmpI = this.tmpI
    const argF = this.argF
    const argI = this.argI
    const argOff = this.argOff
    let pc = 0

    while (pc < len) {
      const hdr = code[pc]!
      pc += 1
      const op = hdr & 0xff
      switch (op) {
        case 0x7d:
          return
        case 0x69: {
          // LOAD_STREAM
          const dOp = code[pc]!
          const arg = code[pc + 1]!
          pc += 2
          const dOff = dOp >>> 2
          const dBank = dOp & 3
          const dstI = bI[dBank]!
          const kind = (hdr >>> 8) & 0xff
          const lanes = (hdr >>> 16) & 0x0f
          switch (kind) {
            case PkfxStreamKind.Field: {
              const f = layerFields[arg]!
              if (f.constI32 !== null && f.isConst) {
                const ci = f.constI32
                dstI[dOff] = ci[0]!
                if (lanes > 1) {
                  dstI[dOff + 1] = ci[1]!
                  if (lanes > 2) {
                    dstI[dOff + 2] = ci[2]!
                    if (lanes > 3) dstI[dOff + 3] = ci[3]!
                  }
                }
              } else {
                const fv = fieldViews[arg]!
                const fvL = fv.lanes
                const srcI = fv.i32
                const base = pIdx * fvL
                if (lanes <= fvL) {
                  dstI[dOff] = srcI[base]!
                  if (lanes > 1) {
                    dstI[dOff + 1] = srcI[base + 1]!
                    if (lanes > 2) {
                      dstI[dOff + 2] = srcI[base + 2]!
                      if (lanes > 3) dstI[dOff + 3] = srcI[base + 3]!
                    }
                  }
                } else {
                  for (let k = 0; k < fvL; k += 1) dstI[dOff + k] = srcI[base + k]!
                  for (let k = fvL; k < lanes; k += 1) dstI[dOff + k] = 0
                }
              }
              break
            }
            case PkfxStreamKind.Attrib: {
              if ((hdr & (1 << 20)) !== 0) {
                const la = layer.attribs[arg]!
                if (la.isFloat) {
                  const dstF = bF[dBank]!
                  for (let k = 0; k < lanes; k += 1) dstF[dOff + k] = la.defaultF32[k]!
                } else {
                  for (let k = 0; k < lanes; k += 1) dstI[dOff + k] = la.defaultI32[k]!
                }
              } else {
                const base = arg * 4
                dstI[dOff] = attrI32[base]!
                if (lanes > 1) {
                  dstI[dOff + 1] = attrI32[base + 1]!
                  if (lanes > 2) {
                    dstI[dOff + 2] = attrI32[base + 2]!
                    if (lanes > 3) dstI[dOff + 3] = attrI32[base + 3]!
                  }
                }
              }
              break
            }
            case PkfxStreamKind.SceneDt:
              bF[dBank]![dOff] = ctx.sceneDt
              break
            case PkfxStreamKind.EffectDt:
              bF[dBank]![dOff] = ctx.dt
              break
            case PkfxStreamKind.EffectId:
              dstI[dOff] = ctx.effectUid
              break
            case PkfxStreamKind.Sampler:
            case PkfxStreamKind.OutEvent:
            case PkfxStreamKind.ContextI:
            case PkfxStreamKind.ContextS:
            case PkfxStreamKind.RandCtx:
            case PkfxStreamKind.SceneCtx:
              dstI[dOff] = arg
              break
            default:
              dstI[dOff] = 0
              if (lanes > 1) {
                dstI[dOff + 1] = 0
                if (lanes > 2) {
                  dstI[dOff + 2] = 0
                  if (lanes > 3) dstI[dOff + 3] = 0
                }
              }
              break
          }
          break
        }
        case 0x6a: {
          // STORE_STREAM
          const sOp = code[pc]!
          const fIdx = code[pc + 1]!
          pc += 2
          if (!layerFields[fIdx]!.isConst) {
            const fv = fieldViews[fIdx]!
            const srcI = bI[sOp & 3]!
            const sOff = sOp >>> 2
            const dstI = fv.i32
            const fvL = fv.lanes
            const base = pIdx * fvL
            const sLanes = (hdr >>> 16) & 0x0f
            const n = sLanes <= fvL ? sLanes : fvL
            dstI[base] = srcI[sOff]!
            if (n > 1) {
              dstI[base + 1] = srcI[sOff + 1]!
              if (n > 2) {
                dstI[base + 2] = srcI[sOff + 2]!
                if (n > 3) dstI[base + 3] = srcI[sOff + 3]!
              }
            }
          }
          break
        }
        case 0x6b: {
          // ZERO_STREAM
          const fIdx = code[pc]!
          pc += 1
          if (!layerFields[fIdx]!.isConst) {
            const fv = fieldViews[fIdx]!
            const base = pIdx * fv.lanes
            const dstI = fv.i32
            for (let k = 0; k < fv.lanes; k += 1) dstI[base + k] = 0
          }
          break
        }
        case 0x6c: {
          // CAST
          const dOp = code[pc]!
          const sOp = code[pc + 1]!
          pc += 2
          const dOff = dOp >>> 2
          const dBank = dOp & 3
          const sOff = sOp >>> 2
          const sBank = sOp & 3
          const dstF = bF[dBank]!
          const dstI = bI[dBank]!
          const srcF = bF[sBank]!
          const srcI = bI[sBank]!
          const lanes = (hdr >>> 16) & 0x0f
          const flags = hdr >>> 20
          const sFloat = (flags & 1) !== 0
          const sBool = (flags & 2) !== 0
          const dFloat = (flags & 4) !== 0
          const dBool = (flags & 8) !== 0
          const sLanes = (flags >>> 4) & 7
          for (let k = 0; k < lanes; k += 1) {
            const sk = k < sLanes ? k : sLanes - 1
            if (dFloat) {
              if (sFloat) dstF[dOff + k] = srcF[sOff + sk]!
              else if (sBool) dstF[dOff + k] = srcI[sOff + sk]! !== 0 ? 1 : 0
              else dstF[dOff + k] = srcI[sOff + sk]!
            } else if (dBool) {
              if (sFloat) dstI[dOff + k] = srcF[sOff + sk]! !== 0 ? -1 : 0
              else dstI[dOff + k] = srcI[sOff + sk]! !== 0 ? -1 : 0
            } else {
              if (sFloat) dstI[dOff + k] = srcF[sOff + sk]! | 0
              else if (sBool) dstI[dOff + k] = srcI[sOff + sk]! !== 0 ? 1 : 0
              else dstI[dOff + k] = srcI[sOff + sk]!
            }
          }
          break
        }
        case 0x6d: {
          // PACK
          const cnt = hdr >>> 20
          const dOp = code[pc]!
          pc += 1
          const dOff = dOp >>> 2
          const dstI = bI[dOp & 3]!
          let outK = 0
          for (let i = 0; i < cnt; i += 1) {
            const w = code[pc + i]!
            if (outK >= 4) continue
            const sOp = w & 0xfffff
            const sLanes = (w >>> 20) & 7
            const srcI = bI[sOp & 3]!
            const sOff = sOp >>> 2
            for (let k = 0; k < sLanes && outK < 4; k += 1) {
              tmpI[outK] = srcI[sOff + k]!
              outK += 1
            }
          }
          for (let k = 0; k < outK; k += 1) dstI[dOff + k] = tmpI[k]!
          pc += cnt
          break
        }
        case 0x6e: {
          // SWIZZLE
          const dOp = code[pc]!
          const sOp = code[pc + 1]!
          const swiz = code[pc + 2]!
          pc += 3
          const oneMode = (hdr >>> 8) & 0xff
          const oneBits = oneMode === 2 ? ONE_F32_BITS : oneMode === 1 ? -1 : 1
          const lanes = (hdr >>> 16) & 0x0f
          const dstI = bI[dOp & 3]!
          const dOff = dOp >>> 2
          const srcI = bI[sOp & 3]!
          const sOff = sOp >>> 2
          const c0 = swiz & 7
          const v0 = c0 < 4 ? srcI[sOff + c0]! : c0 === 5 ? oneBits : 0
          if (lanes === 1) {
            dstI[dOff] = v0
          } else {
            const c1 = (swiz >>> 3) & 7
            const v1 = c1 < 4 ? srcI[sOff + c1]! : c1 === 5 ? oneBits : 0
            if (lanes === 2) {
              dstI[dOff] = v0
              dstI[dOff + 1] = v1
            } else {
              const c2 = (swiz >>> 6) & 7
              const v2 = c2 < 4 ? srcI[sOff + c2]! : c2 === 5 ? oneBits : 0
              if (lanes === 3) {
                dstI[dOff] = v0
                dstI[dOff + 1] = v1
                dstI[dOff + 2] = v2
              } else {
                const c3 = (swiz >>> 9) & 7
                const v3 = c3 < 4 ? srcI[sOff + c3]! : c3 === 5 ? oneBits : 0
                dstI[dOff] = v0
                dstI[dOff + 1] = v1
                dstI[dOff + 2] = v2
                dstI[dOff + 3] = v3
              }
            }
          }
          break
        }
        case 0x6f: {
          // SPLAT
          const dOp = code[pc]!
          const sOp = code[pc + 1]!
          pc += 2
          const lanes = (hdr >>> 16) & 0x0f
          const val = bI[sOp & 3]![sOp >>> 2]!
          const dstI = bI[dOp & 3]!
          const dOff = dOp >>> 2
          dstI[dOff] = val
          if (lanes > 1) {
            dstI[dOff + 1] = val
            if (lanes > 2) {
              dstI[dOff + 2] = val
              if (lanes > 3) dstI[dOff + 3] = val
            }
          }
          break
        }
        case 0x70: {
          // ALU_CMP
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          pc += 3
          const sub = (hdr >>> 8) & 0xff
          const lanes = (hdr >>> 16) & 0x0f
          const aFloat = (hdr & (1 << 20)) !== 0
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const dF = bF[dOp & 3]!
          const dI = bI[dOp & 3]!
          const aF = bF[aOp & 3]!
          const aI = bI[aOp & 3]!
          const bf = bF[bOp & 3]!
          const bi = bI[bOp & 3]!
          switch (sub) {
            case 0x04: // MOD
              for (let k = 0; k < lanes; k += 1) {
                if (aFloat) {
                  const bv = bf[bOff + k]!
                  dF[dOff + k] = bv !== 0 ? aF[aOff + k]! % bv : 0
                } else {
                  const bv = bi[bOff + k]!
                  dI[dOff + k] = bv !== 0 ? (aI[aOff + k]! % bv) | 0 : 0
                }
              }
              break
            case 0x05: // NEG
              if (aFloat) for (let k = 0; k < lanes; k += 1) dF[dOff + k] = -aF[aOff + k]!
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = -aI[aOff + k]! | 0
              break
            case 0x08: // AND
              for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! & bi[bOff + k]!
              break
            case 0x09: // OR
              for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! | bi[bOff + k]!
              break
            case 0x0b: // NOT
              for (let k = 0; k < lanes; k += 1) dI[dOff + k] = ~aI[aOff + k]!
              break
            case 0x0c: // LT
              if (aFloat) for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aF[aOff + k]! < bf[bOff + k]! ? -1 : 0
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! < bi[bOff + k]! ? -1 : 0
              break
            case 0x0d: // LE
              if (aFloat) for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aF[aOff + k]! <= bf[bOff + k]! ? -1 : 0
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! <= bi[bOff + k]! ? -1 : 0
              break
            case 0x0e: // GT
              if (aFloat) for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aF[aOff + k]! > bf[bOff + k]! ? -1 : 0
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! > bi[bOff + k]! ? -1 : 0
              break
            case 0x0f: // GE
              if (aFloat) for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aF[aOff + k]! >= bf[bOff + k]! ? -1 : 0
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! >= bi[bOff + k]! ? -1 : 0
              break
            case 0x10: // EQ
              if (aFloat) for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aF[aOff + k]! === bf[bOff + k]! ? -1 : 0
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! === bi[bOff + k]! ? -1 : 0
              break
            case 0x11: // NE
              if (aFloat) for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aF[aOff + k]! !== bf[bOff + k]! ? -1 : 0
              else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = aI[aOff + k]! !== bi[bOff + k]! ? -1 : 0
              break
            default:
              break
          }
          break
        }
        case 0x71: {
          // ADD
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          pc += 3
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const lanes = (hdr >>> 16) & 0x0f
          if ((hdr & (1 << 20)) !== 0) {
            const dF = bF[dOp & 3]!
            const aF = bF[aOp & 3]!
            const bf = bF[bOp & 3]!
            dF[dOff] = aF[aOff]! + bf[bOff]!
            if (lanes > 1) {
              dF[dOff + 1] = aF[aOff + 1]! + bf[bOff + 1]!
              if (lanes > 2) {
                dF[dOff + 2] = aF[aOff + 2]! + bf[bOff + 2]!
                if (lanes > 3) dF[dOff + 3] = aF[aOff + 3]! + bf[bOff + 3]!
              }
            }
          } else {
            const dI = bI[dOp & 3]!
            const aI = bI[aOp & 3]!
            const bi = bI[bOp & 3]!
            dI[dOff] = (aI[aOff]! + bi[bOff]!) | 0
            if (lanes > 1) {
              dI[dOff + 1] = (aI[aOff + 1]! + bi[bOff + 1]!) | 0
              if (lanes > 2) {
                dI[dOff + 2] = (aI[aOff + 2]! + bi[bOff + 2]!) | 0
                if (lanes > 3) dI[dOff + 3] = (aI[aOff + 3]! + bi[bOff + 3]!) | 0
              }
            }
          }
          break
        }
        case 0x72: {
          // SUB
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          pc += 3
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const lanes = (hdr >>> 16) & 0x0f
          if ((hdr & (1 << 20)) !== 0) {
            const dF = bF[dOp & 3]!
            const aF = bF[aOp & 3]!
            const bf = bF[bOp & 3]!
            for (let k = 0; k < lanes; k += 1) dF[dOff + k] = aF[aOff + k]! - bf[bOff + k]!
          } else {
            const dI = bI[dOp & 3]!
            const aI = bI[aOp & 3]!
            const bi = bI[bOp & 3]!
            for (let k = 0; k < lanes; k += 1) dI[dOff + k] = (aI[aOff + k]! - bi[bOff + k]!) | 0
          }
          break
        }
        case 0x73: {
          // MUL
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          pc += 3
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const lanes = (hdr >>> 16) & 0x0f
          if ((hdr & (1 << 20)) !== 0) {
            const dF = bF[dOp & 3]!
            const aF = bF[aOp & 3]!
            const bf = bF[bOp & 3]!
            dF[dOff] = aF[aOff]! * bf[bOff]!
            if (lanes > 1) {
              dF[dOff + 1] = aF[aOff + 1]! * bf[bOff + 1]!
              if (lanes > 2) {
                dF[dOff + 2] = aF[aOff + 2]! * bf[bOff + 2]!
                if (lanes > 3) dF[dOff + 3] = aF[aOff + 3]! * bf[bOff + 3]!
              }
            }
          } else {
            const dI = bI[dOp & 3]!
            const aI = bI[aOp & 3]!
            const bi = bI[bOp & 3]!
            dI[dOff] = Math.imul(aI[aOff]!, bi[bOff]!)
            if (lanes > 1) {
              dI[dOff + 1] = Math.imul(aI[aOff + 1]!, bi[bOff + 1]!)
              if (lanes > 2) {
                dI[dOff + 2] = Math.imul(aI[aOff + 2]!, bi[bOff + 2]!)
                if (lanes > 3) dI[dOff + 3] = Math.imul(aI[aOff + 3]!, bi[bOff + 3]!)
              }
            }
          }
          break
        }
        case 0x74: {
          // DIV
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          pc += 3
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const lanes = (hdr >>> 16) & 0x0f
          if ((hdr & (1 << 20)) !== 0) {
            const dF = bF[dOp & 3]!
            const aF = bF[aOp & 3]!
            const bf = bF[bOp & 3]!
            for (let k = 0; k < lanes; k += 1) {
              const bv = bf[bOff + k]!
              dF[dOff + k] = bv !== 0 ? aF[aOff + k]! / bv : 0
            }
          } else {
            const dI = bI[dOp & 3]!
            const aI = bI[aOp & 3]!
            const bi = bI[bOp & 3]!
            for (let k = 0; k < lanes; k += 1) {
              const bv = bi[bOff + k]!
              dI[dOff + k] = bv !== 0 ? (aI[aOff + k]! / bv) | 0 : 0
            }
          }
          break
        }
        case 0x75: {
          // MAD
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          const cOp = code[pc + 3]!
          pc += 4
          const dF = bF[dOp & 3]!
          const aF = bF[aOp & 3]!
          const bf = bF[bOp & 3]!
          const cF = bF[cOp & 3]!
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const cOff = cOp >>> 2
          const lanes = (hdr >>> 16) & 0x0f
          dF[dOff] = aF[aOff]! * bf[bOff]! + cF[cOff]!
          if (lanes > 1) {
            dF[dOff + 1] = aF[aOff + 1]! * bf[bOff + 1]! + cF[cOff + 1]!
            if (lanes > 2) {
              dF[dOff + 2] = aF[aOff + 2]! * bf[bOff + 2]! + cF[cOff + 2]!
              if (lanes > 3) dF[dOff + 3] = aF[aOff + 3]! * bf[bOff + 3]! + cF[cOff + 3]!
            }
          }
          break
        }
        case 0x77: {
          // MATH_UNARY
          const dOp = code[pc]!
          const sOp = code[pc + 1]!
          pc += 2
          const sub = (hdr >>> 8) & 0xff
          const lanes = (hdr >>> 16) & 0x0f
          const dOff = dOp >>> 2
          const sOff = sOp >>> 2
          const dF = bF[dOp & 3]!
          const dI = bI[dOp & 3]!
          const sF = bF[sOp & 3]!
          const sI = bI[sOp & 3]!
          switch (sub) {
            case 0x00:
            case 0x1f:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.sqrt(Math.max(0, sF[sOff + k]!))
              break
            case 0x01:
            case 0x20:
              for (let k = 0; k < lanes; k += 1) {
                const v = sF[sOff + k]!
                dF[dOff + k] = v > 1e-20 ? 1 / Math.sqrt(v) : 0
              }
              break
            case 0x05:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.cos(sF[sOff + k]!)
              break
            case 0x07:
            case 0x26: {
              const x = sF[sOff]!
              dF[dOff] = Math.sin(x)
              dF[dOff + 1] = Math.cos(x)
              break
            }
            case 0x0d:
            case 0x2c:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.exp(Math.max(-80, Math.min(80, sF[sOff + k]!)))
              break
            case 0x0e:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.pow(2, Math.max(-120, Math.min(120, sF[sOff + k]!)))
              break
            case 0x10:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.log2(Math.max(1e-20, sF[sOff + k]!))
              break
            case 0x11:
              for (let k = 0; k < lanes; k += 1) {
                const v = sF[sOff + k]!
                dF[dOff + k] = Math.abs(v) > 1e-20 ? 1 / v : 0
              }
              break
            case 0x12:
              if ((hdr & (1 << 20)) !== 0) {
                for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.abs(sF[sOff + k]!)
              } else {
                for (let k = 0; k < lanes; k += 1) dI[dOff + k] = Math.abs(sI[sOff + k]!) | 0
              }
              break
            case 0x14:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.ceil(sF[sOff + k]!)
              break
            case 0x15:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.floor(sF[sOff + k]!)
              break
            case 0x16:
              for (let k = 0; k < lanes; k += 1) {
                const v = sF[sOff + k]!
                dF[dOff + k] = v - Math.floor(v)
              }
              break
            case 0x17:
              for (let k = 0; k < lanes; k += 1) {
                const t = Math.max(0, Math.min(1, sF[sOff + k]!))
                dF[dOff + k] = t * t * (3 - 2 * t)
              }
              break
            case 0x18:
              for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.max(0, Math.min(1, sF[sOff + k]!))
              break
            case 0x33:
              for (let k = 0; k < lanes; k += 1) dI[dOff + k] = Number.isFinite(sF[sOff + k]!) ? -1 : 0
              break
            default:
              break
          }
          break
        }
        case 0x78: {
          // MATH_BINARY
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          pc += 3
          const sub = (hdr >>> 8) & 0xff
          const lanes = (hdr >>> 16) & 0x0f
          const flags = hdr >>> 20
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const dF = bF[dOp & 3]!
          const dI = bI[dOp & 3]!
          const aF = bF[aOp & 3]!
          const aI = bI[aOp & 3]!
          const bf = bF[bOp & 3]!
          const bi = bI[bOp & 3]!
          if (sub === 0x1b) {
            if ((flags & 1) !== 0) for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.min(aF[aOff + k]!, bf[bOff + k]!)
            else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = Math.min(aI[aOff + k]!, bi[bOff + k]!) | 0
          } else if (sub === 0x1c) {
            if ((flags & 1) !== 0) for (let k = 0; k < lanes; k += 1) dF[dOff + k] = Math.max(aF[aOff + k]!, bf[bOff + k]!)
            else for (let k = 0; k < lanes; k += 1) dI[dOff + k] = Math.max(aI[aOff + k]!, bi[bOff + k]!) | 0
          } else if (sub === 0x1d) {
            const aLanes = (flags >>> 1) & 7
            let sum = 0
            for (let k = 0; k < aLanes; k += 1) sum += aF[aOff + k]! * bf[bOff + k]!
            dF[dOff] = sum
          } else if (sub === 0x1e) {
            const ax = aF[aOff]!; const ay = aF[aOff + 1]!; const az = aF[aOff + 2]!
            const bx = bf[bOff]!; const by = bf[bOff + 1]!; const bz = bf[bOff + 2]!
            dF[dOff] = ay * bz - az * by
            dF[dOff + 1] = az * bx - ax * bz
            dF[dOff + 2] = ax * by - ay * bx
          }
          break
        }
        case 0x79: {
          // MATH_TERNARY (0x00 = LERP, 0x01 = CLAMP)
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          const cOp = code[pc + 3]!
          pc += 4
          const sub = (hdr >>> 8) & 0xff
          const lanes = (hdr >>> 16) & 0x0f
          const flags = hdr >>> 20
          const bScalar = (flags & 1) !== 0
          const cScalar = (flags & 2) !== 0
          const dF = bF[dOp & 3]!
          const aF = bF[aOp & 3]!
          const bf = bF[bOp & 3]!
          const cF = bF[cOp & 3]!
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const cOff = cOp >>> 2
          if (sub === 0x01) {
            for (let k = 0; k < lanes; k += 1) {
              const av = aF[aOff + k]!
              const lo = bScalar ? bf[bOff]! : bf[bOff + k]!
              const hi = cScalar ? cF[cOff]! : cF[cOff + k]!
              dF[dOff + k] = Math.max(lo, Math.min(hi, av))
            }
          } else {
            for (let k = 0; k < lanes; k += 1) {
              const av = aF[aOff + k]!
              const tv = cScalar ? cF[cOff]! : cF[cOff + k]!
              dF[dOff + k] = av + (bf[bOff + k]! - av) * tv
            }
          }
          break
        }
        case 0x7a: {
          // SELECT dst4 a4 b4 cond4 -> cond ? b : a
          const dOp = code[pc]!
          const aOp = code[pc + 1]!
          const bOp = code[pc + 2]!
          const cOp = code[pc + 3]!
          pc += 4
          const lanes = (hdr >>> 16) & 0x0f
          const cScalar = (hdr & (1 << 20)) !== 0
          const dI = bI[dOp & 3]!
          const aI = bI[aOp & 3]!
          const bi = bI[bOp & 3]!
          const cI = bI[cOp & 3]!
          const dOff = dOp >>> 2
          const aOff = aOp >>> 2
          const bOff = bOp >>> 2
          const cOff = cOp >>> 2
          for (let k = 0; k < lanes; k += 1) {
            const cond = cScalar ? cI[cOff]! : cI[cOff + k]!
            dI[dOff + k] = cond !== 0 ? bi[bOff + k]! : aI[aOff + k]!
          }
          break
        }
        case 0x7b: {
          // CALL
          const iid = (hdr >>> 8) & 0xff
          const nargs = hdr >>> 20
          const thisIdx = code[pc]!
          const rOp = code[pc + 1]!
          pc += 2
          if (iid === PkfxIntr.EffectIsRenderingEnabled) {
            if (rOp >= 0) bI[rOp & 3]![rOp >>> 2] = -1
            pc += nargs
            break
          }
          if (iid === PkfxIntr.EffectIsRunning) {
            if (rOp >= 0) bI[rOp & 3]![rOp >>> 2] = ctx.running ? -1 : 0
            pc += nargs
            break
          }
          if (iid === PkfxIntr.EffectAge) {
            if (rOp >= 0) bF[rOp & 3]![rOp >>> 2] = ctx.age
            pc += nargs
            break
          }
          if (iid === PkfxIntr.SelfKill) {
            if (nargs > 0) {
              const a0 = code[pc]!
              if (bI[a0 & 3]![a0 >>> 2] !== 0) ctx.killed = true
            }
            pc += nargs
            break
          }
          const hasRet = rOp >= 0
          const rOff = hasRet ? rOp >>> 2 : 0
          const rBank = hasRet ? rOp & 3 : 0
          const rF = hasRet ? bF[rBank]! : tmpF
          const rI = hasRet ? bI[rBank]! : tmpI
          for (let k = 0; k < nargs; k += 1) {
            const aOp = code[pc + k]!
            const aBank = aOp & 3
            argOff[k] = aOp >>> 2
            argF[k] = bF[aBank]!
            argI[k] = bI[aBank]!
          }
          pc += nargs
          this.execIntrinsic(iid, thisIdx, blob, ctx, hasRet, rF, rI, rOff)
          break
        }
        default:
          throw new Error(`Unknown PopcornFX VM opcode 0x${op.toString(16)}`)
      }
    }
  }

  private execIntrinsic(
    iid: number,
    thisIdx: number,
    blob: PkfxCompiledBlob,
    ctx: PkfxVmExecContext,
    hasRet: boolean,
    rF: Float32Array,
    rI: Int32Array,
    rOff: number,
  ): void {
    const aF = this.argF
    const aI = this.argI
    const ao = this.argOff
    const tmpF = this.tmpF
    const thisBinding = thisIdx !== 0xffff ? blob.streams[thisIdx] : undefined

    switch (iid) {
      case PkfxIntr.EffectAge:
        if (hasRet) rF[rOff] = ctx.age
        return
      case PkfxIntr.EffectIsRunning:
        if (hasRet) rI[rOff] = ctx.running ? -1 : 0
        return
      case PkfxIntr.EffectIsRenderingEnabled:
        if (hasRet) rI[rOff] = -1
        return
      case PkfxIntr.EffectIsTeleporting:
      case PkfxIntr.VvHasTeleported:
        if (hasRet) rI[rOff] = ctx.teleporting ? -1 : 0
        return
      case PkfxIntr.EffectPosition:
        if (hasRet) {
          interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
          rF[rOff] = tmpF[0]!; rF[rOff + 1] = tmpF[1]!; rF[rOff + 2] = tmpF[2]!
        }
        return
      case PkfxIntr.EffectOrientation:
        if (hasRet) {
          interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
          rF[rOff] = tmpF[3]!; rF[rOff + 1] = tmpF[4]!; rF[rOff + 2] = tmpF[5]!; rF[rOff + 3] = tmpF[6]!
        }
        return
      case PkfxIntr.EffectVelocity:
        if (hasRet) {
          rF[rOff] = ctx.velX; rF[rOff + 1] = ctx.velY; rF[rOff + 2] = ctx.velZ
        }
        return
      case PkfxIntr.EffectAxisForward:
        if (hasRet) {
          // Right-handed Y-up OpenGL/Maya frame: Forward=-Z, Up=+Y, Side = Forward x Up = +X
          // (matches OrientationAxisSide = +X and ViewAxisSide = CAM_FWD x CAM_UP).
          interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
          quatRotateVec(tmpF[3]!, tmpF[4]!, tmpF[5]!, tmpF[6]!, 0, 0, -1, rF, rOff)
        }
        return
      case PkfxIntr.EffectAxisSide:
        if (hasRet) {
          interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
          quatRotateVec(tmpF[3]!, tmpF[4]!, tmpF[5]!, tmpF[6]!, 1, 0, 0, rF, rOff)
        }
        return
      case PkfxIntr.EffectAxisUp:
        if (hasRet) {
          interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
          quatRotateVec(tmpF[3]!, tmpF[4]!, tmpF[5]!, tmpF[6]!, 0, 1, 0, rF, rOff)
        }
        return
      case PkfxIntr.ViewPosition:
        if (hasRet) { rF[rOff] = ctx.view.posX; rF[rOff + 1] = ctx.view.posY; rF[rOff + 2] = ctx.view.posZ }
        return
      case PkfxIntr.ViewDirection:
      case PkfxIntr.ViewAxisForward:
        if (hasRet) { rF[rOff] = ctx.view.fwdX; rF[rOff + 1] = ctx.view.fwdY; rF[rOff + 2] = ctx.view.fwdZ }
        return
      case PkfxIntr.ViewAxisSide:
        if (hasRet) { rF[rOff] = ctx.view.sideX; rF[rOff + 1] = ctx.view.sideY; rF[rOff + 2] = ctx.view.sideZ }
        return
      case PkfxIntr.ViewAxisUp:
        if (hasRet) { rF[rOff] = ctx.view.upX; rF[rOff + 1] = ctx.view.upY; rF[rOff + 2] = ctx.view.upZ }
        return
      case PkfxIntr.SimLodQuery:
        if (hasRet) rF[rOff] = 0
        return
      case PkfxIntr.VvGetVfxAttenuation:
        if (hasRet) rF[rOff] = 1
        return
      case PkfxIntr.VvAllocateLight:
      case PkfxIntr.VvAllocateDecal:
        if (hasRet) {
          rI[rOff] = ctx.nextAllocUid()
          rI[rOff + 1] = 1
        }
        return
      case PkfxIntr.VvUpdateLight:
      case PkfxIntr.VvUpdateDecal:
        if (hasRet) rF[rOff] = 1
        return
      case PkfxIntr.VvUpdateTeleportLight:
        if (hasRet) {
          const useTarget = aI[2]![ao[2]!]! !== 0
          if (useTarget) {
            const o3 = ao[3]!
            rF[rOff] = aF[3]![o3]!
            rF[rOff + 1] = aF[3]![o3 + 1]!
            rF[rOff + 2] = aF[3]![o3 + 2]!
          } else {
            rF[rOff] = ctx.curTransform.px
            rF[rOff + 1] = ctx.curTransform.py
            rF[rOff + 2] = ctx.curTransform.pz
          }
        }
        return
      case PkfxIntr.VvKillLightImmediate:
      case PkfxIntr.VvKillDecalImmediate:
        if (hasRet) rI[rOff] = 0
        return
      case PkfxIntr.VvCreateAnimModel:
        if (hasRet) { rI[rOff] = 0; rI[rOff + 1] = 0; rI[rOff + 2] = 0; rI[rOff + 3] = 0 }
        return
      case PkfxIntr.VvDestroyAnimModel:
        return
      case PkfxIntr.SelfKill: {
        if (aI[0]![ao[0]!] !== 0) {
          ctx.killed = true
        }
        return
      }
      case PkfxIntr.RandF1: {
        if (!hasRet) return
        const mn = aF[0]![ao[0]!]!
        const mx = aF[1]![ao[1]!]!
        rF[rOff] = mn + (mx - mn) * nextRand01(ctx)
        return
      }
      case PkfxIntr.RandF2: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        for (let k = 0; k < 2; k += 1) {
          const mn = aF[0]![o0 + k]!
          rF[rOff + k] = mn + (aF[1]![o1 + k]! - mn) * nextRand01(ctx)
        }
        return
      }
      case PkfxIntr.RandF3: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        for (let k = 0; k < 3; k += 1) {
          const mn = aF[0]![o0 + k]!
          rF[rOff + k] = mn + (aF[1]![o1 + k]! - mn) * nextRand01(ctx)
        }
        return
      }
      case PkfxIntr.RandF4: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        for (let k = 0; k < 4; k += 1) {
          const mn = aF[0]![o0 + k]!
          rF[rOff + k] = mn + (aF[1]![o1 + k]! - mn) * nextRand01(ctx)
        }
        return
      }
      case PkfxIntr.Vrand:
      case PkfxIntr.VrandRange: {
        if (!hasRet) return
        const z = nextRand01(ctx) * 2 - 1
        const phi = nextRand01(ctx) * Math.PI * 2
        const rr = Math.sqrt(Math.max(0, 1 - z * z))
        let rad = 1
        if (iid === PkfxIntr.VrandRange) {
          const rMin = aF[0]![ao[0]!]!
          const rMax = aF[1]![ao[1]!]!
          rad = rMin + (rMax - rMin) * nextRand01(ctx)
        }
        rF[rOff] = rr * Math.cos(phi) * rad
        rF[rOff + 1] = z * rad
        rF[rOff + 2] = rr * Math.sin(phi) * rad
        return
      }
      case PkfxIntr.NoiseF1:
      case PkfxIntr.FastNoiseF1:
        if (hasRet) rF[rOff] = valueNoise1(aF[0]![ao[0]!]!)
        return
      case PkfxIntr.NoiseF3: {
        if (!hasRet) return
        const o0 = ao[0]!
        rF[rOff] = valueNoise3(aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, 0)
        return
      }
      case PkfxIntr.Hsv2Rgb: {
        if (!hasRet) return
        const o0 = ao[0]!
        hsv2rgb(aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, aF[0]![o0 + 3]!, rF, rOff)
        return
      }
      case PkfxIntr.Rgb2Hsv: {
        if (!hasRet) return
        const o0 = ao[0]!
        rgb2hsv(aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, aF[0]![o0 + 3]!, rF, rOff)
        return
      }
      case PkfxIntr.OrientationMult: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        quatMult(
          aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, aF[0]![o0 + 3]!,
          aF[1]![o1]!, aF[1]![o1 + 1]!, aF[1]![o1 + 2]!, aF[1]![o1 + 3]!,
          rF, rOff,
        )
        return
      }
      case PkfxIntr.OrientationAxisSide: {
        if (!hasRet) return
        const o0 = ao[0]!
        quatRotateVec(
          aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, aF[0]![o0 + 3]!,
          1, 0, 0,
          rF, rOff,
        )
        return
      }
      case PkfxIntr.OrientationAxisUp: {
        if (!hasRet) return
        const o0 = ao[0]!
        quatRotateVec(
          aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, aF[0]![o0 + 3]!,
          0, 1, 0,
          rF, rOff,
        )
        return
      }
      case PkfxIntr.RotateByOrient: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        quatRotateVec(
          aF[1]![o1]!, aF[1]![o1 + 1]!, aF[1]![o1 + 2]!, aF[1]![o1 + 3]!,
          aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!,
          rF, rOff,
        )
        return
      }
      case PkfxIntr.RadiansRotate: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        const vx = aF[0]![o0]!; const vy = aF[0]![o0 + 1]!; const vz = aF[0]![o0 + 2]!
        let ax = aF[1]![o1]!; let ay = aF[1]![o1 + 1]!; let az = aF[1]![o1 + 2]!
        const al = Math.hypot(ax, ay, az)
        if (al < 1e-8) {
          rF[rOff] = vx; rF[rOff + 1] = vy; rF[rOff + 2] = vz
          return
        }
        ax /= al; ay /= al; az /= al
        const ang = aF[2]![ao[2]!]!
        const c = Math.cos(ang); const s = Math.sin(ang)
        const dot = ax * vx + ay * vy + az * vz
        const cx = ay * vz - az * vy
        const cy = az * vx - ax * vz
        const cz = ax * vy - ay * vx
        rF[rOff] = vx * c + cx * s + ax * dot * (1 - c)
        rF[rOff + 1] = vy * c + cy * s + ay * dot * (1 - c)
        rF[rOff + 2] = vz * c + cz * s + az * dot * (1 - c)
        return
      }
      case PkfxIntr.SceneOrientF: {
        if (!hasRet) return
        const o0 = ao[0]!
        orientFromForwardUp(aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, 0, 1, 0, rF, rOff)
        return
      }
      case PkfxIntr.SceneOrientFU: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        orientFromForwardUp(
          aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!,
          aF[1]![o1]!, aF[1]![o1 + 1]!, aF[1]![o1 + 2]!,
          rF, rOff,
        )
        return
      }
      case PkfxIntr.SceneOrientU: {
        if (!hasRet) return
        const o0 = ao[0]!
        const ux = aF[0]![o0]!; const uy = aF[0]![o0 + 1]!; const uz = aF[0]![o0 + 2]!
        const ul = Math.max(1e-8, Math.hypot(ux, uy, uz))
        const yx = ux / ul; const yy = uy / ul; const yz = uz / ul
        const fx = Math.abs(yz) < 0.9 ? 0 : 1
        const fy = 0
        const fz = Math.abs(yz) < 0.9 ? 1 : 0
        let rx = yy * fz - yz * fy
        let ry = yz * fx - yx * fz
        let rz = yx * fy - yy * fx
        const rl = Math.max(1e-8, Math.hypot(rx, ry, rz))
        rx /= rl; ry /= rl; rz /= rl
        const zx = ry * yz - rz * yy
        const zy = rz * yx - rx * yz
        const zz = rx * yy - ry * yx
        basisToQuat(rx, ry, rz, yx, yy, yz, zx, zy, zz, rF, rOff)
        return
      }
      case PkfxIntr.XformL2WF: {
        if (!hasRet) return
        const o0 = ao[0]!
        const mask = aI[1]![ao[1]!]! | 0
        interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
        if (blob.stage === 0 && ctx.incomingPayload !== null) {
          const pPos = ctx.incomingPayload.valuesByName.get('Position')
          if (pPos !== undefined) {
            tmpF[0] = pPos[0]
            tmpF[1] = pPos[1]
            tmpF[2] = pPos[2]
          }
          const pOri = ctx.incomingPayload.valuesByName.get('Orientation')
          if (pOri !== undefined) {
            const qn = Math.hypot(pOri[0], pOri[1], pOri[2], pOri[3])
            if (qn > 1e-6) {
              tmpF[3] = pOri[0] / qn
              tmpF[4] = pOri[1] / qn
              tmpF[5] = pOri[2] / qn
              tmpF[6] = pOri[3] / qn
            }
          }
          const pScale = ctx.incomingPayload.valuesByName.get('Scale')
          if (pScale !== undefined && (pScale[0] !== 0 || pScale[1] !== 0 || pScale[2] !== 0)) {
            tmpF[7] = pScale[0]
            tmpF[8] = pScale[1] !== 0 ? pScale[1] : pScale[0]
            tmpF[9] = pScale[2] !== 0 ? pScale[2] : pScale[0]
          }
        }
        const doTranslate = mask === 0 || (mask & 1) !== 0
        const doRotate = mask === 0 || (mask & 2) !== 0
        const doScale = mask === 0 || (mask & 4) !== 0
        const lx = doScale ? aF[0]![o0]! * tmpF[7]! : aF[0]![o0]!
        const ly = doScale ? aF[0]![o0 + 1]! * tmpF[8]! : aF[0]![o0 + 1]!
        const lz = doScale ? aF[0]![o0 + 2]! * tmpF[9]! : aF[0]![o0 + 2]!
        if (doRotate) {
          quatRotateVec(tmpF[3]!, tmpF[4]!, tmpF[5]!, tmpF[6]!, lx, ly, lz, tmpF, 10)
        } else {
          tmpF[10] = lx
          tmpF[11] = ly
          tmpF[12] = lz
        }
        rF[rOff] = (doTranslate ? tmpF[0]! : 0) + tmpF[10]!
        rF[rOff + 1] = (doTranslate ? tmpF[1]! : 0) + tmpF[11]!
        rF[rOff + 2] = (doTranslate ? tmpF[2]! : 0) + tmpF[12]!
        return
      }
      case PkfxIntr.XformL2WD: {
        if (!hasRet) return
        const o0 = ao[0]!
        const mask = aI[1]![ao[1]!]! | 0
        interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
        if (blob.stage === 0 && ctx.incomingPayload !== null) {
          const pOri = ctx.incomingPayload.valuesByName.get('Orientation')
          if (pOri !== undefined) {
            const qn = Math.hypot(pOri[0], pOri[1], pOri[2], pOri[3])
            if (qn > 1e-6) {
              tmpF[3] = pOri[0] / qn
              tmpF[4] = pOri[1] / qn
              tmpF[5] = pOri[2] / qn
              tmpF[6] = pOri[3] / qn
            }
          }
        }
        if (mask === 0 || (mask & 2) !== 0) {
          quatRotateVec(tmpF[3]!, tmpF[4]!, tmpF[5]!, tmpF[6]!, aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, rF, rOff)
        } else {
          rF[rOff] = aF[0]![o0]!
          rF[rOff + 1] = aF[0]![o0 + 1]!
          rF[rOff + 2] = aF[0]![o0 + 2]!
        }
        return
      }
      case PkfxIntr.XformW2LF: {
        if (!hasRet) return
        const o0 = ao[0]!
        const mask = aI[1]![ao[1]!]! | 0
        interpTransform(ctx.prevTransform, ctx.curTransform, ctx.spawnT, tmpF)
        const doTranslate = mask === 0 || (mask & 1) !== 0
        const doRotate = mask === 0 || (mask & 2) !== 0
        const doScale = mask === 0 || (mask & 4) !== 0
        const dx = doTranslate ? aF[0]![o0]! - tmpF[0]! : aF[0]![o0]!
        const dy = doTranslate ? aF[0]![o0 + 1]! - tmpF[1]! : aF[0]![o0 + 1]!
        const dz = doTranslate ? aF[0]![o0 + 2]! - tmpF[2]! : aF[0]![o0 + 2]!
        if (doRotate) {
          quatRotateVec(-tmpF[3]!, -tmpF[4]!, -tmpF[5]!, tmpF[6]!, dx, dy, dz, tmpF, 10)
        } else {
          tmpF[10] = dx
          tmpF[11] = dy
          tmpF[12] = dz
        }
        rF[rOff] = doScale && Math.abs(tmpF[7]!) > 1e-6 ? tmpF[10]! / tmpF[7]! : tmpF[10]!
        rF[rOff + 1] = doScale && Math.abs(tmpF[8]!) > 1e-6 ? tmpF[11]! / tmpF[8]! : tmpF[11]!
        rF[rOff + 2] = doScale && Math.abs(tmpF[9]!) > 1e-6 ? tmpF[12]! / tmpF[9]! : tmpF[12]!
        return
      }
      case PkfxIntr.XformW2WD: {
        if (!hasRet) return
        const o0 = ao[0]!
        const vx = finiteOr(aF[0]![o0]!, 0)
        const vy = finiteOr(aF[0]![o0 + 1]!, 0)
        const vz = finiteOr(aF[0]![o0 + 2]!, 0)
        if (blob.stage !== 0 && ctx.dt <= 0) {
          rF[rOff] = vx
          rF[rOff + 1] = vy
          rF[rOff + 2] = vz
          return
        }
        const mask = aI[1]![ao[1]!]! | 0
        if (mask !== 0 && (mask & 2) === 0) {
          rF[rOff] = vx
          rF[rOff + 1] = vy
          rF[rOff + 2] = vz
          return
        }
        const dst = ctx.curTransform
        let sqx: number; let sqy: number; let sqz: number; let sqw: number
        if (blob.stage === 0) {
          interpTransform(ctx.prevTransform, dst, ctx.spawnT, tmpF)
          sqx = tmpF[3]!; sqy = tmpF[4]!; sqz = tmpF[5]!; sqw = tmpF[6]!
        } else {
          const src = ctx.prevTransform
          sqx = src.qx; sqy = src.qy; sqz = src.qz; sqw = src.qw
        }
        if (sqx === dst.qx && sqy === dst.qy && sqz === dst.qz && sqw === dst.qw) {
          rF[rOff] = vx
          rF[rOff + 1] = vy
          rF[rOff + 2] = vz
          return
        }
        quatRotateVec(-sqx, -sqy, -sqz, sqw, vx, vy, vz, tmpF, 10)
        quatRotateVec(dst.qx, dst.qy, dst.qz, dst.qw, tmpF[10]!, tmpF[11]!, tmpF[12]!, rF, rOff)
        return
      }
      case PkfxIntr.XformW2WF: {
        if (!hasRet) return
        const o0 = ao[0]!
        const vx = aF[0]![o0]!
        const vy = aF[0]![o0 + 1]!
        const vz = aF[0]![o0 + 2]!
        // Initial dt=0 evolve right after spawn must not re-apply the frame delta.
        if (blob.stage !== 0 && ctx.dt <= 0) {
          rF[rOff] = vx
          rF[rOff + 1] = vy
          rF[rOff + 2] = vz
          return
        }
        const mask = aI[1]![ao[1]!]! | 0
        const dst = ctx.curTransform
        let spx: number; let spy: number; let spz: number
        let sqx: number; let sqy: number; let sqz: number; let sqw: number
        let ssx: number; let ssy: number; let ssz: number
        if (blob.stage === 0) {
          interpTransform(ctx.prevTransform, dst, ctx.spawnT, tmpF)
          spx = tmpF[0]!; spy = tmpF[1]!; spz = tmpF[2]!
          sqx = tmpF[3]!; sqy = tmpF[4]!; sqz = tmpF[5]!; sqw = tmpF[6]!
          ssx = tmpF[7]!; ssy = tmpF[8]!; ssz = tmpF[9]!
        } else {
          const src = ctx.prevTransform
          spx = src.px; spy = src.py; spz = src.pz
          sqx = src.qx; sqy = src.qy; sqz = src.qz; sqw = src.qw
          ssx = src.sx; ssy = src.sy; ssz = src.sz
        }
        if (
          spx === dst.px && spy === dst.py && spz === dst.pz &&
          sqx === dst.qx && sqy === dst.qy && sqz === dst.qz && sqw === dst.qw &&
          ssx === dst.sx && ssy === dst.sy && ssz === dst.sz
        ) {
          rF[rOff] = vx
          rF[rOff + 1] = vy
          rF[rOff + 2] = vz
          return
        }
        const doTranslate = mask === 0 || (mask & 1) !== 0
        const doRotate = mask === 0 || (mask & 2) !== 0
        const doScale = mask === 0 || (mask & 4) !== 0
        const dx = doTranslate ? vx - spx : vx
        const dy = doTranslate ? vy - spy : vy
        const dz = doTranslate ? vz - spz : vz
        if (doRotate) {
          quatRotateVec(-sqx, -sqy, -sqz, sqw, dx, dy, dz, tmpF, 10)
        } else {
          tmpF[10] = dx
          tmpF[11] = dy
          tmpF[12] = dz
        }
        const lx = doScale && Math.abs(ssx) > 1e-6 ? (tmpF[10]! / ssx) * dst.sx : tmpF[10]!
        const ly = doScale && Math.abs(ssy) > 1e-6 ? (tmpF[11]! / ssy) * dst.sy : tmpF[11]!
        const lz = doScale && Math.abs(ssz) > 1e-6 ? (tmpF[12]! / ssz) * dst.sz : tmpF[12]!
        if (doRotate) {
          quatRotateVec(dst.qx, dst.qy, dst.qz, dst.qw, lx, ly, lz, tmpF, 10)
        } else {
          tmpF[10] = lx
          tmpF[11] = ly
          tmpF[12] = lz
        }
        rF[rOff] = (doTranslate ? dst.px : 0) + tmpF[10]!
        rF[rOff + 1] = (doTranslate ? dst.py : 0) + tmpF[11]!
        rF[rOff + 2] = (doTranslate ? dst.pz : 0) + tmpF[12]!
        return
      }
      case PkfxIntr.DxformdtL2W: {
        if (!hasRet) return
        if (ctx.teleporting) {
          rF[rOff] = 0; rF[rOff + 1] = 0; rF[rOff + 2] = 0
          return
        }
        const o0 = ao[0]!
        const lx = o0 !== undefined && aF[0] ? finiteOr(aF[0]![o0]!, 0) : 0
        const ly = o0 !== undefined && aF[0] ? finiteOr(aF[0]![o0 + 1]!, 0) : 0
        const lz = o0 !== undefined && aF[0] ? finiteOr(aF[0]![o0 + 2]!, 0) : 0
        const mask = aI[1] && ao[1] !== undefined ? (aI[1]![ao[1]!]! | 0) : 0
        const doTranslate = mask === 0 || (mask & 1) !== 0
        const doRotate = mask === 0 || (mask & 2) !== 0
        const doScale = mask === 0 || (mask & 4) !== 0
        const p = ctx.prevTransform
        const c = ctx.curTransform
        if (
          ctx.dt > 1e-6 &&
          (lx !== 0 || ly !== 0 || lz !== 0) &&
          ((doRotate && (p.qx !== c.qx || p.qy !== c.qy || p.qz !== c.qz || p.qw !== c.qw)) ||
            (doScale && (p.sx !== c.sx || p.sy !== c.sy || p.sz !== c.sz)))
        ) {
          const px0 = doScale ? lx * p.sx : lx
          const py0 = doScale ? ly * p.sy : ly
          const pz0 = doScale ? lz * p.sz : lz
          const cx0 = doScale ? lx * c.sx : lx
          const cy0 = doScale ? ly * c.sy : ly
          const cz0 = doScale ? lz * c.sz : lz
          if (doRotate) {
            quatRotateVec(p.qx, p.qy, p.qz, p.qw, px0, py0, pz0, tmpF, 10)
            quatRotateVec(c.qx, c.qy, c.qz, c.qw, cx0, cy0, cz0, tmpF, 13)
          } else {
            tmpF[10] = px0; tmpF[11] = py0; tmpF[12] = pz0
            tmpF[13] = cx0; tmpF[14] = cy0; tmpF[15] = cz0
          }
          const invDt = 1 / ctx.dt
          rF[rOff] = (doTranslate ? ctx.velX : 0) + (tmpF[13]! - tmpF[10]!) * invDt
          rF[rOff + 1] = (doTranslate ? ctx.velY : 0) + (tmpF[14]! - tmpF[11]!) * invDt
          rF[rOff + 2] = (doTranslate ? ctx.velZ : 0) + (tmpF[15]! - tmpF[12]!) * invDt
          return
        }
        rF[rOff] = doTranslate ? ctx.velX : 0
        rF[rOff + 1] = doTranslate ? ctx.velY : 0
        rF[rOff + 2] = doTranslate ? ctx.velZ : 0
        return
      }
      case PkfxIntr.DxformdtW2L: {
        if (!hasRet) return
        const t = ctx.curTransform
        quatRotateVec(-t.qx, -t.qy, -t.qz, t.qw, ctx.velX, ctx.velY, ctx.velZ, rF, rOff)
        return
      }
      case PkfxIntr.SceneIntersect: {
        if (!hasRet) return
        const o0 = ao[0]!; const o1 = ao[1]!
        const ox = aF[0]![o0]!; const oy = aF[0]![o0 + 1]!; const oz = aF[0]![o0 + 2]!
        const dx = aF[1]![o1]!; const dy = aF[1]![o1 + 1]!; const dz = aF[1]![o1 + 2]!
        const maxDist = aF[2]![ao[2]!]!
        // Ground plane intersection y = 0: only positive-distance downward rays hit the floor.
        if (Number.isFinite(maxDist) && maxDist > 1e-6 && dy < -1e-6 && oy >= 0) {
          const t = -oy / dy
          if (t >= 0 && t <= maxDist && (oy > 1e-6 || t > 1e-6)) {
            rF[rOff] = ox + dx * t
            rF[rOff + 1] = 0
            rF[rOff + 2] = oz + dz * t
            rF[rOff + 3] = t
            return
          }
        }
        rF[rOff] = ox; rF[rOff + 1] = oy; rF[rOff + 2] = oz; rF[rOff + 3] = Number.POSITIVE_INFINITY
        return
      }
      case PkfxIntr.Curve1Sample:
      case PkfxIntr.Curve2Sample:
      case PkfxIntr.Curve3Sample:
      case PkfxIntr.Curve4Sample:
      case PkfxIntr.Curve1Derive:
      case PkfxIntr.Curve1DeriveNoCtx: {
        if (!hasRet || !thisBinding || thisBinding.kind !== PkfxStreamKind.Sampler) return
        const s = ctx.layer.samplers[thisBinding.index]
        if (!s || s.kind !== 3) return
        sampleCurve(
          s as PkfxCurveSampler,
          aF[0]![ao[0]!]!,
          rF,
          rOff,
          iid === PkfxIntr.Curve1Derive || iid === PkfxIntr.Curve1DeriveNoCtx,
        )
        return
      }
      case PkfxIntr.EventStreamDuration: {
        if (!hasRet || !thisBinding || thisBinding.kind !== PkfxStreamKind.Sampler) return
        const s = ctx.layer.samplers[thisBinding.index]
        rF[rOff] = s && s.kind === 4 ? (s as PkfxEventStreamSampler).duration : 0
        return
      }
      case PkfxIntr.EventStreamGenerate: {
        if (!hasRet || !thisBinding || thisBinding.kind !== PkfxStreamKind.Sampler) return
        const s = ctx.layer.samplers[thisBinding.index]
        const o0 = ao[0]!
        let cursor = aI[0]![o0]!
        let total = aI[0]![o0 + 1]!
        const prevAge = aF[1]![ao[1]!]!
        const curAge = aF[2]![ao[2]!]!
        let count = 0
        let firstEvT = curAge
        let lastEvT = curAge
        if (s && s.kind === 4) {
          const es = s as PkfxEventStreamSampler
          while (cursor < es.eventTimes.length) {
            const evT = es.eventTimes[cursor]!
            if (evT <= curAge + 1e-6) {
              if (count === 0) firstEvT = evT
              lastEvT = evT
              count += 1
              cursor += 1
            } else {
              break
            }
          }
        }
        const span = curAge - prevAge
        let tStart = 1
        let tStep = 0
        if (count > 0 && Number.isFinite(span) && span > 1e-6) {
          tStart = clamp01((firstEvT - prevAge) / span)
          if (count > 1) {
            tStep = Math.max(0, (clamp01((lastEvT - prevAge) / span) - tStart) / (count - 1))
          }
        }
        const batchIdx =
          count > 0
            ? this.allocBatch(count, total, ctx.particleUid, tStart, tStep)
            : -1
        total += count
        rI[rOff] = cursor
        rI[rOff + 1] = total
        rI[rOff + 2] = batchIdx
        return
      }
      case PkfxIntr.Generate: {
        if (!hasRet) return
        const o0 = ao[0]!
        const prevAcc = i32ToF32(aI[0]![o0]!)
        const prevSeq = aI[0]![o0 + 1]!
        const delta = aF[1]![ao[1]!]!
        const period = aF[2]![ao[2]!]!
        const safeDelta = Number.isFinite(delta) && delta > 0 ? delta : 0
        const step = Number.isFinite(period) && period > 1e-6 ? safeDelta / period : 0
        const safePrev = Number.isFinite(prevAcc) ? prevAcc : 0
        let acc = safePrev + step
        let count = Math.floor(acc)
        if (count > MAX_SPAWN_PER_STEP) count = MAX_SPAWN_PER_STEP
        acc -= Math.floor(acc)
        let tStart = 1
        let tStep = 0
        if (count > 0 && step > 1e-6) {
          tStart = clamp01((1 - safePrev) / step)
          tStep = 1 / step
        }
        const batchIdx =
          count > 0
            ? this.allocBatch(count, prevSeq, ctx.particleUid, tStart, tStep)
            : -1
        rI[rOff] = f32ToI32(acc)
        rI[rOff + 1] = (prevSeq + count) | 0
        rI[rOff + 2] = batchIdx
        return
      }
      case PkfxIntr.Trigger: {
        if (!hasRet) return
        const cond = aI[0]![ao[0]!]! !== 0
        const batchIdx = cond
          ? this.allocBatch(1, 0, ctx.particleUid, 1, 0)
          : -1
        rI[rOff] = 0
        rI[rOff + 1] = cond ? 1 : 0
        rI[rOff + 2] = batchIdx
        return
      }
      case PkfxIntr.EventInitPayload: {
        if (!hasRet) return
        const batchIdx = aI[1]![ao[1]! + 2]!
        if (batchIdx < 0 || !thisBinding || thisBinding.kind !== PkfxStreamKind.OutEvent) {
          rI[rOff] = -1
          return
        }
        rI[rOff] = this.allocPacket(thisBinding.index, batchIdx)
        return
      }
      case PkfxIntr.BuildPayloadF1:
      case PkfxIntr.BuildPayloadF2:
      case PkfxIntr.BuildPayloadF3:
      case PkfxIntr.BuildPayloadF4:
      case PkfxIntr.BuildPayloadI1:
      case PkfxIntr.BuildPayloadO: {
        if (!hasRet) return
        const isInt = iid === PkfxIntr.BuildPayloadI1
        const lanes =
          iid === PkfxIntr.BuildPayloadF1 || isInt ? 1 :
          iid === PkfxIntr.BuildPayloadF2 ? 2 :
          iid === PkfxIntr.BuildPayloadF3 ? 3 : 4
        const o1 = ao[1]!; const o2 = ao[2]!
        const flags = aI[3]![ao[3]!]!
        const sArr = isInt ? aI[1]! : aF[1]!
        const eArr = isInt ? aI[2]! : aF[2]!
        const elemIdx = this.elemCount
        this.elemCount = elemIdx + 1
        let el = this.elemPool[elemIdx]
        if (el === undefined) {
          el = {
            lanes: 0, isInt: false, flags: 0,
            s0: 0, s1: 0, s2: 0, s3: 0,
            e0: 0, e1: 0, e2: 0, e3: 0,
            hasDeriv: undefined, sd0: undefined, sd1: undefined, sd2: undefined,
            ed0: undefined, ed1: undefined, ed2: undefined, derivDt: undefined,
          }
          this.elemPool.push(el)
        }
        el.lanes = lanes
        el.isInt = isInt
        el.flags = flags
        el.s0 = sArr[o1]!
        el.s1 = lanes > 1 ? sArr[o1 + 1]! : 0
        el.s2 = lanes > 2 ? sArr[o1 + 2]! : 0
        el.s3 = lanes > 3 ? sArr[o1 + 3]! : 0
        el.e0 = eArr[o2]!
        el.e1 = lanes > 1 ? eArr[o2 + 1]! : 0
        el.e2 = lanes > 2 ? eArr[o2 + 2]! : 0
        el.e3 = lanes > 3 ? eArr[o2 + 3]! : 0
        el.hasDeriv = undefined
        rI[rOff] = elemIdx
        return
      }
      case PkfxIntr.BuildPayloadD: {
        if (!hasRet) return
        const o1 = ao[1]!; const o2 = ao[2]!; const o3 = ao[3]!; const o4 = ao[4]!
        const flags = aI[5]![ao[5]!]!
        const sArr = aF[1]!
        const eArr = aF[2]!
        const sdArr = aF[3]!
        const edArr = aF[4]!
        const elemIdx = this.elemCount
        this.elemCount = elemIdx + 1
        let el = this.elemPool[elemIdx]
        if (el === undefined) {
          el = {
            lanes: 3, isInt: false, flags: 0,
            s0: 0, s1: 0, s2: 0, s3: 0,
            e0: 0, e1: 0, e2: 0, e3: 0,
            hasDeriv: true, sd0: 0, sd1: 0, sd2: 0,
            ed0: 0, ed1: 0, ed2: 0, derivDt: 0,
          }
          this.elemPool.push(el)
        }
        el.lanes = 3
        el.isInt = false
        el.flags = flags
        el.s0 = finiteOr(sArr[o1]!, 0)
        el.s1 = finiteOr(sArr[o1 + 1]!, 0)
        el.s2 = finiteOr(sArr[o1 + 2]!, 0)
        el.s3 = 0
        el.e0 = finiteOr(eArr[o2]!, 0)
        el.e1 = finiteOr(eArr[o2 + 1]!, 0)
        el.e2 = finiteOr(eArr[o2 + 2]!, 0)
        el.e3 = 0
        el.hasDeriv = true
        el.sd0 = finiteOr(sdArr[o3]!, 0)
        el.sd1 = finiteOr(sdArr[o3 + 1]!, 0)
        el.sd2 = finiteOr(sdArr[o3 + 2]!, 0)
        el.ed0 = finiteOr(edArr[o4]!, 0)
        el.ed1 = finiteOr(edArr[o4 + 1]!, 0)
        el.ed2 = finiteOr(edArr[o4 + 2]!, 0)
        el.derivDt = Math.max(0, Math.min(0.1, finiteOr(ctx.dt, 0)))
        rI[rOff] = elemIdx
        return
      }
      case PkfxIntr.EventAppendPayload: {
        const pktIdx = aI[0]![ao[0]!]!
        const slotIdx = aI[1]![ao[1]!]!
        const elemIdx = aI[2]![ao[2]!]!
        if (pktIdx >= 0 && pktIdx < this.packetCount && elemIdx >= 0 && elemIdx < this.elemCount) {
          const pkt = this.packetPool[pktIdx]!
          let replaced = false
          for (let si = 0; si < pkt.slotCount; si += 1) {
            if (pkt.slotIndices[si] === slotIdx) {
              pkt.elemIndices[si] = elemIdx
              replaced = true
              break
            }
          }
          if (!replaced) {
            const sc = pkt.slotCount
            pkt.slotIndices[sc] = slotIdx
            pkt.elemIndices[sc] = elemIdx
            pkt.slotCount = sc + 1
          }
        }
        if (hasRet) rI[rOff] = pktIdx
        return
      }
      case PkfxIntr.EventKick: {
        const pktIdx = aI[0]![ao[0]!]!
        if (pktIdx < 0 || pktIdx >= this.packetCount) return
        const pkt = this.packetPool[pktIdx]!
        const batch = pkt.batchIdx < this.batchCount ? this.batchPool[pkt.batchIdx] : undefined
        if (!batch || batch.count <= 0) return
        const outDef = ctx.layer.outEventDefs[pkt.outEventIdx]
        const emitted = this.allocEmittedPacket()
        if (outDef) {
          for (let si = 0; si < pkt.slotCount; si += 1) {
            const slotIdx = pkt.slotIndices[si]!
            const elemIdx = pkt.elemIndices[si]!
            const pDecl = outDef.payloads[slotIdx]
            const elem = elemIdx < this.elemCount ? this.elemPool[elemIdx] : undefined
            if (pDecl && elem) {
              emitted.elementsByName.set(pDecl.name, elem)
            }
          }
        }
        let parentLr = 0
        if (ctx.layer.lifeRatioField >= 0) {
          const lf = ctx.layer.fields[ctx.layer.lifeRatioField]!
          if (lf.isConst && lf.constF32 !== null) {
            parentLr = lf.constF32[0]!
          } else {
            const fv = ctx.fieldViews[ctx.layer.lifeRatioField]!
            parentLr = fv.f32[ctx.particleIndex * fv.lanes]!
          }
        }
        emitted.outEventIdx = pkt.outEventIdx
        emitted.count = batch.count
        emitted.baseSeq = batch.baseSeq
        emitted.emitterUid = batch.emitterUid
        emitted.parentLifeRatio = parentLr
        emitted.tStart = batch.tStart
        emitted.tStep = batch.tStep
        ctx.emittedPackets.push(emitted)
        return
      }
      case PkfxIntr.ExtractPayloadF1:
      case PkfxIntr.ExtractPayloadF2:
      case PkfxIntr.ExtractPayloadF3:
      case PkfxIntr.ExtractPayloadF4:
      case PkfxIntr.ExtractPayloadI1:
      case PkfxIntr.ExtractPayloadO: {
        if (!hasRet) return
        const slotIdx = aI[0]![ao[0]!]!
        const isInt = iid === PkfxIntr.ExtractPayloadI1
        const lanes =
          iid === PkfxIntr.ExtractPayloadF1 || isInt ? 1 :
          iid === PkfxIntr.ExtractPayloadF2 ? 2 :
          iid === PkfxIntr.ExtractPayloadF3 ? 3 : 4
        const inEv = ctx.layer.inEvent
        const pDecl = inEv ? inEv.payloads[slotIdx] : undefined
        const pname = pDecl ? pDecl.name : ''
        const inc = ctx.incomingPayload
        if (inc !== null && pname.length > 0) {
          const vals = inc.valuesByName.get(pname)
          if (vals !== undefined) {
            if (isInt) {
              rI[rOff] = vals[0] | 0
            } else {
              for (let k = 0; k < lanes; k += 1) rF[rOff + k] = vals[k]!
            }
            return
          }
          if (pname === 'EmittedCount') {
            if (isInt) rI[rOff] = inc.emittedCount | 0
            else rF[rOff] = inc.emittedCount
            return
          }
          if (pname === 'SpawnCount') {
            rF[rOff] = inc.spawnCount
            return
          }
          if (pname === 'LifeRatio') {
            rF[rOff] = inc.lifeRatio
            return
          }
        }
        if (iid === PkfxIntr.ExtractPayloadO) {
          rF[rOff] = 0; rF[rOff + 1] = 0; rF[rOff + 2] = 0; rF[rOff + 3] = 1
        } else {
          for (let k = 0; k < lanes; k += 1) rI[rOff + k] = 0
        }
        return
      }
      case PkfxIntr.ShapeSamplePos: {
        if (!hasRet) return
        const s = thisBinding && thisBinding.kind === PkfxStreamKind.Sampler
          ? ctx.layer.samplers[thisBinding.index]
          : undefined
        if (!s || s.kind !== 5) {
          rF[rOff] = 0; rF[rOff + 1] = 0; rF[rOff + 2] = 0
          return
        }
        const sh = s as PkfxShapeSampler
        const kind = getShapeKind(sh)
        let lx = 0; let ly = 0; let lz = 0
        if (kind === 1) {
          const [hx, hy, hz] = shapeBoxHalfExtents(sh)
          lx = (nextRand01(ctx) * 2 - 1) * hx
          ly = (nextRand01(ctx) * 2 - 1) * hy
          lz = (nextRand01(ctx) * 2 - 1) * hz
        } else {
          const rad = Math.max(0, finiteOr(sh.radius, 1))
          const inner = Math.max(0, Math.min(rad, finiteOr(sh.innerRadius, 0)))
          const phi = nextRand01(ctx) * TWO_PI
          const r = inner + (rad - inner) * Math.sqrt(nextRand01(ctx))
          if (kind === 3) {
            const h = Math.max(0, finiteOr(sh.height, 0))
            lx = Math.cos(phi) * r
            ly = h > 0 ? (nextRand01(ctx) - 0.5) * h : 0
            lz = Math.sin(phi) * r
          } else {
            const z = nextRand01(ctx) * 2 - 1
            const rr = Math.sqrt(Math.max(0, 1 - z * z)) * r
            lx = rr * Math.cos(phi)
            ly = z * r
            lz = rr * Math.sin(phi)
          }
        }
        shapeLocalToWorldPoint(sh, lx, ly, lz, rF, rOff, tmpF)
        return
      }
      case PkfxIntr.ShapeSamplePCoords: {
        if (!hasRet) return
        const s = thisBinding && thisBinding.kind === PkfxStreamKind.Sampler
          ? ctx.layer.samplers[thisBinding.index]
          : undefined
        if (!s || s.kind !== 5) {
          rI[rOff] = 0; rI[rOff + 1] = 0; rI[rOff + 2] = 0
          return
        }
        sampleShapePCoordsRand(s as PkfxShapeSampler, ctx, rI, rOff)
        return
      }
      case PkfxIntr.ShapeProjectPCoords: {
        if (!hasRet) return
        const s = thisBinding && thisBinding.kind === PkfxStreamKind.Sampler
          ? ctx.layer.samplers[thisBinding.index]
          : undefined
        if (!s || s.kind !== 5) {
          rI[rOff] = 0; rI[rOff + 1] = 0; rI[rOff + 2] = 0
          return
        }
        const o0 = ao[0]!
        projectShapePCoords(s as PkfxShapeSampler, aF[0]![o0]!, aF[0]![o0 + 1]!, aF[0]![o0 + 2]!, rI, rOff, tmpF)
        return
      }
      case PkfxIntr.ShapeSamplePosPCoords:
      case PkfxIntr.ShapeSampleNormalPCoords: {
        if (!hasRet) return
        const s = thisBinding && thisBinding.kind === PkfxStreamKind.Sampler
          ? ctx.layer.samplers[thisBinding.index]
          : undefined
        if (!s || s.kind !== 5) {
          if (iid === PkfxIntr.ShapeSampleNormalPCoords) {
            rF[rOff] = 0; rF[rOff + 1] = 1; rF[rOff + 2] = 0
          } else {
            rF[rOff] = 0; rF[rOff + 1] = 0; rF[rOff + 2] = 0
          }
          return
        }
        const o0 = ao[0]!
        evalShapeFromPCoords(
          s as PkfxShapeSampler,
          aI[0]![o0]!,
          aI[0]![o0 + 1]!,
          aI[0]![o0 + 2]!,
          iid === PkfxIntr.ShapeSampleNormalPCoords,
          rF,
          rOff,
          tmpF,
        )
        return
      }
      case PkfxIntr.VectorFieldSample3:
      case PkfxIntr.VectorFieldSample4: {
        if (!hasRet) return
        const s = thisBinding && thisBinding.kind === PkfxStreamKind.Sampler
          ? ctx.layer.samplers[thisBinding.index]
          : undefined
        if (!s || s.kind !== 9) {
          rF[rOff] = 0; rF[rOff + 1] = 0; rF[rOff + 2] = 0
          return
        }
        const tb = s as PkfxTurbulenceSampler
        const o0 = ao[0]!
        const rawX = aF[0]![o0]!
        const rawY = aF[0]![o0 + 1]!
        const rawZ = aF[0]![o0 + 2]!
        const rawTime = iid === PkfxIntr.VectorFieldSample4 ? aF[1]![ao[1]!]! : 0
        const animSpeed = Number.isFinite(tb.animSpeed) ? tb.animSpeed : 0
        const time = rawTime * animSpeed
        const baseFreq = Number.isFinite(tb.frequency) && tb.frequency > 1e-4 ? tb.frequency : 1
        const wavelength = Number.isFinite(tb.intensity) && tb.intensity > 1e-4 ? tb.intensity : 1
        const spatialFreq = baseFreq / wavelength
        const ax0 = Number.isFinite(tb.axisScale[0]) ? tb.axisScale[0] : 1
        const ax1 = Number.isFinite(tb.axisScale[1]) ? tb.axisScale[1] : 1
        const ax2 = Number.isFinite(tb.axisScale[2]) ? tb.axisScale[2] : 1
        const px = rawX * spatialFreq * ax0 + time
        const py = rawY * spatialFreq * ax1 + time * 0.7
        const pz = rawZ * spatialFreq * ax2 - time * 0.5
        const gain = Number.isFinite(tb.gain) && tb.gain > 1e-4 ? tb.gain : 0.5
        const scaleVal = Number.isFinite(tb.scale) ? tb.scale : 0
        const ampScale = scaleVal * gain
        const maxOct = ctx.maxCurlOctaves !== undefined ? ctx.maxCurlOctaves : 8
        evalBridsonCurl3(px, py, pz, Math.min(tb.octaves, maxOct), tb.roughness, tb.seed, ampScale, rF, rOff)
        return
      }
      default:
        if (hasRet) {
          rI[rOff] = 0; rI[rOff + 1] = 0; rI[rOff + 2] = 0; rI[rOff + 3] = 0
        }
        return
    }
  }
}
