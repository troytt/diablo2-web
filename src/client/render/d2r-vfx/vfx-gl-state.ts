/**
 * Constants, renderer-flag helpers, canonical material-key interning, VAO/buffer
 * initialization, and shadowed WebGL2 pass state for {@link D2rVfxRenderer}.
 */
import type { PkfxRendererDecl, PkfxRenderParticle } from '../../../common/d2r-vfx/pkfx-types.ts'
import {
  CAM_FWD_X,
  CAM_FWD_Y,
  CAM_FWD_Z,
  PKFX_PX_PER_FOOT_Y,
  buildPkfxViewProjMatrix,
} from './vfx-camera.ts'
import type {
  D2rVfxGpuMesh,
  D2rVfxRendererContext,
  DrawItem,
  StagedCmdKind,
  WebglBaseInstanceExt,
} from './vfx-renderer-context.ts'
import {
  VFX_FLAG_ALPHA_MASK,
  VFX_FLAG_ALPHA_MASK_INV,
  VFX_FLAG_ALPHA_ONLY,
  VFX_FLAG_ALPHA_REMAP,
  VFX_FLAG_ALPHA_REMAP_DISSOLVE,
  VFX_FLAG_ATLAS,
  VFX_FLAG_ATLAS_ALPHA_ONLY,
  VFX_FLAG_ATLAS_BLEND,
  VFX_FLAG_BASE_INV,
  VFX_FLAG_BLEND,
  VFX_FLAG_BLEND_MASK,
  VFX_FLAG_BLEND_MASK_INV,
  VFX_FLAG_FLIP_U,
  VFX_FLAG_FLIP_V,
  VFX_FLAG_FRESNEL,
  VFX_FLAG_FRESNEL_ALPHA,
  VFX_FLAG_FRESNEL_COLOR,
  VFX_FLAG_FRESNEL_TWOSIDED,
  VFX_FLAG_GRADIENT_REMAP,
  VFX_FLAG_HAS_EMISSIVE,
  VFX_FLAG_HAS_VERTEX_COLOR,
  VFX_FLAG_LIQUID,
  VFX_FLAG_MULTIPLICATIVE,
  VFX_FLAG_OPAQUE,
  VFX_FLAG_OUTPUT_HDR,
  VFX_FLAG_PREMUL_RGB_MASKED,
  VFX_FLAG_ROTATE_TEX,
  VFX_FLAG_SOFT_PARTICLES,
  VFX_FLAG_UBER,
  VFX_FLAG_UV_DISTORT,
  VFX_FLAG_VERTEX_DISP,
  VfxShaderCache,
  type ParticleProgram,
} from './vfx-shaders.ts'

export const MAX_GPU_TEXTURES = 320
export const MAX_GPU_MESHES = 128
export const GPU_LRU_IDLE_FRAMES = 300
export const GPU_LRU_LONG_IDLE_FRAMES = 1800
export const MAX_MESH_RETRY_ATTEMPTS = 3
export const MESH_RETRY_BASE_MS = 5000

const INV_PI = 0.318309886
/** Physical EV100 scale (`cb10[0].x`): normalizes median `PhysicalIntensity=3500` to `~1.11` linear HDR. */
const PHYSICAL_EV_SCALE = 0.001
export const RIBBON_FLOATS_PER_VERT = 20 // pos(3) + uv(2) + color(4) + exposure(1) + cursors(4) + distort(2) + blendUvSO(4)
export const INITIAL_RIBBON_VERTS = 256
export const RIBBON_VBO_RING_VERTS = 4096
// 13 vec4 instance attributes (loc 1..13): center+exp, right+atlas, up+baseContrib, color,
// cursors, distort+blendContrib+alphaThreshold, baseUvSO, blendUvSO, blendMaskUvSO,
// alphaMaskUvSO, blendDistortUvSO, maskDistortUvSO, dissolveUvSO.
export const INST_FLOATS_PER_ITEM = 52
export const INST_STRIDE_BYTES = INST_FLOATS_PER_ITEM * 4
export const INITIAL_INST_ITEMS = 512
export const INST_VBO_RING_ITEMS = 4096
// 12 vec4 instance attributes (loc 4..15): pos+exp, quat, scale+dispDist, color, cursors,
// distort+baseContrib+blendContrib, baseUvSO, blendUvSO, blendMaskUvSO, alphaMaskUvSO,
// blendDistortUvSO, maskDistortUvSO.
export const MESH_INST_FLOATS_PER_ITEM = 48
export const MESH_INST_STRIDE_BYTES = MESH_INST_FLOATS_PER_ITEM * 4
export const INITIAL_MESH_INST_ITEMS = 128
export const MESH_INST_VBO_RING_ITEMS = 2048
export const MESH_EXTRA_UNIFORM_FLAGS =
  VFX_FLAG_LIQUID |
  VFX_FLAG_FRESNEL |
  VFX_FLAG_ALPHA_REMAP_DISSOLVE |
  VFX_FLAG_VERTEX_DISP |
  VFX_FLAG_ATLAS
export const MAX_TEX_UNITS = 11
const ALL_VFX_TEX_MASK = (1 << MAX_TEX_UNITS) - 1
export const WHITE_TEX_KEY = '__white__'
export const BLACK_TEX_KEY = '__black__'
export const FLAT_DISTORT_KEY = '__flat_distort__'
const FRESNEL_FALLBACK_KEY = '__fresnel_fb__'

export const STAGED_CMD_BILLBOARD: StagedCmdKind = 0
export const STAGED_CMD_MESH: StagedCmdKind = 1
export const STAGED_CMD_RIBBON: StagedCmdKind = 2
export const STAGED_CMD_SINGLE: StagedCmdKind = 3

interface RendererMatKeyCache {
  f0: number
  k0: number
  f1: number
  k1: number
  extra: Map<number, number> | null
}

const RENDERER_MAT_KEY_CACHE = new WeakMap<PkfxRendererDecl, RendererMatKeyCache>()
const MATERIAL_KEY_INTERN = new Map<string, number>()
let nextMaterialKeyId = 1

function normTexKey(key: string | null, fallback: string): string {
  return key === null || key.length === 0 ? fallback : key
}

/**
 * Canonical interned integer key identifying shared GPU material state for `(r, flags)`.
 * Cached per `PkfxRendererDecl` + `flags` so the hot path performs zero string allocations.
 */
export function getMaterialKey(r: PkfxRendererDecl, flags: number): number {
  let cache = RENDERER_MAT_KEY_CACHE.get(r)
  if (cache !== undefined) {
    if (cache.f0 === flags) return cache.k0
    if (cache.f1 === flags) return cache.k1
    const hit = cache.extra?.get(flags)
    if (hit !== undefined) return hit
  }
  const pr = r.props
  const uber = (flags & VFX_FLAG_UBER) !== 0
  const tt = resolveEffectiveTransparentType(r)
  const mul = pr.multiplicative ? 1 : 0
  const cull =
    r.type === 2 &&
    (tt === 4 || pr.backfaceCulling || (pr.alphaOnly && pr.alphaMaskTex === WHITE_TEX_KEY))
      ? 1
      : 0
  const op0 = (flags & VFX_FLAG_BLEND) !== 0 ? pr.blendOp : 0
  const op1 = (flags & VFX_FLAG_BLEND_MASK) !== 0 ? pr.blendMaskOp : 0
  const op2 = (flags & VFX_FLAG_ALPHA_MASK) !== 0 ? pr.alphaMaskOp : 0
  const op3 = (flags & VFX_FLAG_FRESNEL) !== 0 ? pr.fresnelBlendOp : 0

  let t0 = ''
  let t1 = ''
  let t2 = ''
  let t3 = ''
  let t4 = ''
  let t5 = ''
  let t6 = ''
  let t7 = ''
  let t8 = ''
  let t9 = ''
  let t10 = ''
  let clampBits = 0
  if (uber) {
    t0 = normTexKey(pr.baseTex, WHITE_TEX_KEY)
    if (pr.baseClamp) clampBits |= 1 << 0
    if ((flags & VFX_FLAG_BLEND) !== 0) {
      t1 = normTexKey(pr.blendTex, WHITE_TEX_KEY)
      if (pr.blendClamp) clampBits |= 1 << 1
    }
    if ((flags & VFX_FLAG_BLEND_MASK) !== 0) {
      t2 = normTexKey(pr.blendMaskTex, WHITE_TEX_KEY)
      if (pr.blendMaskClamp) clampBits |= 1 << 2
    }
    if ((flags & VFX_FLAG_ALPHA_MASK) !== 0) {
      t3 = normTexKey(pr.alphaMaskTex, WHITE_TEX_KEY)
      if (pr.alphaMaskClamp) clampBits |= 1 << 3
    }
    if ((flags & VFX_FLAG_UV_DISTORT) !== 0) {
      t4 = normTexKey(pr.blendDistortTex, FLAT_DISTORT_KEY)
      t5 = normTexKey(pr.maskDistortTex, FLAT_DISTORT_KEY)
    }
    if ((flags & VFX_FLAG_ALPHA_REMAP) !== 0) {
      t6 = normTexKey(pr.alphaRemapTex, WHITE_TEX_KEY)
      if (pr.alphaRemapClamp) clampBits |= 1 << 6
    }
    if ((flags & VFX_FLAG_GRADIENT_REMAP) !== 0) {
      t7 = normTexKey(pr.gradientRemapTex, WHITE_TEX_KEY)
      clampBits |= 1 << 7
    }
    if ((flags & VFX_FLAG_FRESNEL) !== 0) {
      t8 = pr.fresnelTex !== null ? normTexKey(pr.fresnelTex, WHITE_TEX_KEY) : FRESNEL_FALLBACK_KEY
      clampBits |= 1 << 8
    }
    if ((flags & VFX_FLAG_VERTEX_DISP) !== 0) {
      t9 = normTexKey(pr.dispTex, FLAT_DISTORT_KEY)
      if (pr.dispClamp) clampBits |= 1 << 9
    }
  } else {
    t0 = normTexKey(pr.diffuseTex, WHITE_TEX_KEY)
    if (r.material === 'Diablo_Decal') clampBits |= 1 << 0
    if ((flags & VFX_FLAG_FRESNEL) !== 0) {
      t8 = pr.fresnelTex !== null ? normTexKey(pr.fresnelTex, WHITE_TEX_KEY) : FRESNEL_FALLBACK_KEY
      clampBits |= 1 << 8
    }
    if ((flags & VFX_FLAG_HAS_EMISSIVE) !== 0) {
      t10 = normTexKey(pr.emissiveTex, BLACK_TEX_KEY)
      clampBits |= 1 << 10
    }
  }
  const meshKey = r.type === 2 ? (pr.meshKey ?? '') : ''
  const atlas = (flags & VFX_FLAG_ATLAS) !== 0 ? `${pr.atlasSubDiv[0]}x${pr.atlasSubDiv[1]}` : ''
  const soft = (flags & VFX_FLAG_SOFT_PARTICLES) !== 0 ? pr.softnessDistance : 0
  const opaqueTh = (flags & VFX_FLAG_OPAQUE) !== 0 ? pr.opaqueMaskThreshold : 0
  const sig = `${r.type}|${meshKey}|${flags}|${tt}|${mul}|${cull}|${op0},${op1},${op2},${op3}|${t0}|${t1}|${t2}|${t3}|${t4}|${t5}|${t6}|${t7}|${t8}|${t9}|${t10}|${clampBits}|${atlas}|${soft}|${opaqueTh}`
  let id = MATERIAL_KEY_INTERN.get(sig)
  if (id === undefined) {
    id = nextMaterialKeyId
    nextMaterialKeyId += 1
    MATERIAL_KEY_INTERN.set(sig, id)
  }
  if (cache === undefined) {
    cache = { f0: flags, k0: id, f1: -1, k1: 0, extra: null }
    RENDERER_MAT_KEY_CACHE.set(r, cache)
  } else if (cache.f1 === -1) {
    cache.f1 = flags
    cache.k1 = id
  } else {
    if (cache.extra === null) cache.extra = new Map()
    cache.extra.set(flags, id)
  }
  return id
}

/** Ordering bucket: `0` = opaque (`tt=4`), `1` = alpha/premul/multiplicative, `2` = additive (`tt=0,1`). */
export function getBlendBucket(r: PkfxRendererDecl): number {
  if (r.props.multiplicative) return 1
  const tt = resolveEffectiveTransparentType(r)
  if (tt === 4) return 0
  if (tt === 0 || tt === 1) return 2
  return 1
}

/** Compare per-particle Uber uniforms that remain uniform-driven on non-instanced ribbons. */
export function areBatchUniformsEqual(a: PkfxRenderParticle, b: PkfxRenderParticle, flags: number): boolean {
  if ((flags & VFX_FLAG_UBER) === 0) return true
  if (a.baseContrib !== b.baseContrib) return false
  if ((flags & VFX_FLAG_LIQUID) !== 0 && a.alphaThreshold !== b.alphaThreshold) return false
  if ((flags & VFX_FLAG_BLEND) !== 0) {
    if (a.blendContrib !== b.blendContrib) {
      return false
    }
  }
  if ((flags & VFX_FLAG_BLEND_MASK) !== 0) {
    if (
      a.blendMaskUv0 !== b.blendMaskUv0 ||
      a.blendMaskUv1 !== b.blendMaskUv1 ||
      a.blendMaskUv2 !== b.blendMaskUv2 ||
      a.blendMaskUv3 !== b.blendMaskUv3
    ) {
      return false
    }
  }
  if ((flags & VFX_FLAG_ALPHA_MASK) !== 0) {
    if (
      a.alphaMaskUv0 !== b.alphaMaskUv0 ||
      a.alphaMaskUv1 !== b.alphaMaskUv1 ||
      a.alphaMaskUv2 !== b.alphaMaskUv2 ||
      a.alphaMaskUv3 !== b.alphaMaskUv3
    ) {
      return false
    }
  }
  if ((flags & VFX_FLAG_UV_DISTORT) !== 0) {
    if (
      a.blendDistortUv0 !== b.blendDistortUv0 ||
      a.blendDistortUv1 !== b.blendDistortUv1 ||
      a.blendDistortUv2 !== b.blendDistortUv2 ||
      a.blendDistortUv3 !== b.blendDistortUv3 ||
      a.maskDistortUv0 !== b.maskDistortUv0 ||
      a.maskDistortUv1 !== b.maskDistortUv1 ||
      a.maskDistortUv2 !== b.maskDistortUv2 ||
      a.maskDistortUv3 !== b.maskDistortUv3
    ) {
      return false
    }
  }
  if ((flags & VFX_FLAG_ALPHA_REMAP_DISSOLVE) !== 0) {
    if (
      a.dissolveUv0 !== b.dissolveUv0 ||
      a.dissolveUv1 !== b.dissolveUv1 ||
      a.dissolveUv2 !== b.dissolveUv2 ||
      a.dissolveUv3 !== b.dissolveUv3
    ) {
      return false
    }
  }
  return true
}

/** Whether `MESH_INSTANCED_VS` carries per-instance `dispUvSO` in the unused `a_instAlphaMaskUvSO` slot (`loc 13`). */
export function meshInstPacksDispUvInAlphaMaskSlot(flags: number): boolean {
  return (flags & VFX_FLAG_VERTEX_DISP) !== 0 && (flags & VFX_FLAG_ALPHA_MASK) === 0
}

/** Compare the 5 optional per-particle fields carried as uniforms on `MESH_INSTANCED_VS`. */
export function areMeshExtraUniformsEqual(a: PkfxRenderParticle, b: PkfxRenderParticle, flags: number): boolean {
  if ((flags & VFX_FLAG_LIQUID) !== 0 && a.alphaThreshold !== b.alphaThreshold) return false
  if ((flags & VFX_FLAG_FRESNEL) !== 0 && a.fresnelCursor !== b.fresnelCursor) return false
  if ((flags & VFX_FLAG_ATLAS) !== 0 && a.atlasTexId !== b.atlasTexId) return false
  if ((flags & VFX_FLAG_ALPHA_REMAP_DISSOLVE) !== 0) {
    if (
      a.dissolveUv0 !== b.dissolveUv0 ||
      a.dissolveUv1 !== b.dissolveUv1 ||
      a.dissolveUv2 !== b.dissolveUv2 ||
      a.dissolveUv3 !== b.dissolveUv3
    ) {
      return false
    }
  }
  if ((flags & VFX_FLAG_VERTEX_DISP) !== 0 && (flags & VFX_FLAG_ALPHA_MASK) !== 0) {
    if (
      a.dispUv0 !== b.dispUv0 ||
      a.dispUv1 !== b.dispUv1 ||
      a.dispUv2 !== b.dispUv2 ||
      a.dispUv3 !== b.dispUv3
    ) {
      return false
    }
  }
  return true
}

/**
 * Unskinned multi-pose Granny2 burrow-animation libraries (`ModelInstanceTracking.AnimatedModelInstanceIds`).
 * Without skeletal bone-scale animation they dump 300+ mound/tunnel poses simultaneously across a 19x34 ft
 * footprint while the effect already emits proper ground decals, dirt clods, and dust puffs.
 */
export const UNSKINNED_MULTI_POSE_MESH_KEYS = new Set<string>([
  'vine_beast_26f676',
  'deathmaulertrail_e81daf',
])

export function isStencilPortalInteriorMesh(
  p: PkfxRenderParticle,
  meshes: ReadonlyMap<string, D2rVfxGpuMesh>,
): boolean {
  const r = p.renderer
  if (
    r.type !== 2 ||
    r.inStencilEffect !== true ||
    (r.material !== 'Diablo_Standard_Mesh' && r.material !== 'Diablo_Default_Mesh')
  ) {
    return false
  }
  const meshKey = r.props.meshKey
  if (!meshKey) return false
  const mesh = meshes.get(meshKey)
  if (mesh !== undefined && !mesh.disposed) {
    return mesh.maxY <= 0.15 && mesh.minY < -1.0
  }
  return meshKey === 'fx_mesh_expansion_eruption_crack_fc7560'
}

export function isUberLikeMaterial(material: string): boolean {
  return (
    material.startsWith('Diablo_Uber') ||
    material === 'Diablo_Smoke' ||
    material.startsWith('Diablo_Liquid')
  )
}

export function resolveEffectiveTransparentType(r: PkfxRendererDecl): number {
  if (r.material === 'Diablo_Decal') return 3
  if (r.material === 'Diablo_Standard_Mesh' && r.props.opaque) {
    if (
      r.props.transparentType === 0 ||
      (r.props.transparentType !== 4 &&
        !r.namedField.has('Color.Color') &&
        !r.namedField.has('Diffuse.Color') &&
        !r.namedField.has('MonsterFade.Fade'))
    ) {
      return 4
    }
  }
  return r.props.transparentType
}

export function computeExposure(p: PkfxRenderParticle): number {
  const mult = Number.isFinite(p.exposure) ? Math.max(0, p.exposure) : 1
  if (!p.renderer.props.physicalExposure) {
    return Math.min(mult, 16)
  }
  const phys = Number.isFinite(p.physicalIntensity) ? Math.max(0, p.physicalIntensity) : 1
  return Math.min(mult * phys * INV_PI * PHYSICAL_EV_SCALE, 256)
}

const RENDERER_FLAGS_CACHE = new WeakMap<PkfxRendererDecl, Int32Array>()

export function buildRendererFlags(
  r: PkfxRendererDecl,
  outputHdr: boolean,
  hasVertexColor: boolean,
  suppressSoftParticles = false,
): number {
  const mode = (outputHdr ? 1 : 0) | (hasVertexColor ? 2 : 0) | (suppressSoftParticles ? 4 : 0)
  let cache = RENDERER_FLAGS_CACHE.get(r)
  if (cache !== undefined) {
    const hit = cache[mode]!
    if (hit !== -1) return hit
  }
  const pr = r.props
  const isLiquid = r.material.startsWith('Diablo_Liquid')
  let f = 0
  if (isUberLikeMaterial(r.material)) f |= VFX_FLAG_UBER
  if (isLiquid) f |= VFX_FLAG_LIQUID
  if (pr.baseInvert === true) f |= VFX_FLAG_BASE_INV
  const hasNoOpWhiteBlend =
    !isLiquid &&
    pr.blendTex === WHITE_TEX_KEY &&
    pr.blendOp === 0 &&
    (r.blendContribIsOne === true ||
      (r.blendContribIsOne === undefined && (r.namedField.get('Blend.BlendContribution') ?? -1) < 0))
  if ((pr.hasBlend || isLiquid) && pr.blendTex !== null && !hasNoOpWhiteBlend) f |= VFX_FLAG_BLEND
  if (
    pr.hasBlendMask &&
    pr.blendMaskTex !== null &&
    !(pr.blendMaskTex === WHITE_TEX_KEY && !pr.blendMaskInvert && pr.blendMaskOp === 0)
  ) {
    f |= VFX_FLAG_BLEND_MASK
  }
  if (pr.blendMaskInvert) f |= VFX_FLAG_BLEND_MASK_INV
  if (
    (pr.hasAlphaMask || pr.alphaMaskTex !== null) &&
    !(pr.alphaMaskTex === WHITE_TEX_KEY && !pr.alphaMaskInvert && pr.alphaMaskOp === 0 && !pr.alphaOnly)
  ) {
    f |= VFX_FLAG_ALPHA_MASK
  }
  if (pr.alphaMaskInvert) f |= VFX_FLAG_ALPHA_MASK_INV
  if (pr.alphaOnly) f |= VFX_FLAG_ALPHA_ONLY
  if (pr.hasUvDistortion && (pr.blendDistortTex !== null || pr.maskDistortTex !== null)) f |= VFX_FLAG_UV_DISTORT
  if (pr.hasAlphaRemap && pr.alphaRemapTex !== null) f |= VFX_FLAG_ALPHA_REMAP
  if (pr.alphaRemapDissolve) f |= VFX_FLAG_ALPHA_REMAP_DISSOLVE
  if (pr.hasGradientRemap && pr.gradientRemapTex !== null) f |= VFX_FLAG_GRADIENT_REMAP
  if (pr.hasFresnel && r.type === 2) f |= VFX_FLAG_FRESNEL
  if (pr.fresnelApplyColor) f |= VFX_FLAG_FRESNEL_COLOR
  if (pr.fresnelApplyAlpha) f |= VFX_FLAG_FRESNEL_ALPHA
  if (pr.fresnelDoubleSided) f |= VFX_FLAG_FRESNEL_TWOSIDED
  if (pr.softParticles && !suppressSoftParticles) f |= VFX_FLAG_SOFT_PARTICLES
  if (pr.atlas && (pr.atlasSubDiv[0] > 1 || pr.atlasSubDiv[1] > 1)) f |= VFX_FLAG_ATLAS
  if (pr.atlasBlending === 1) f |= VFX_FLAG_ATLAS_BLEND
  if (pr.atlasAlphaOnly) f |= VFX_FLAG_ATLAS_ALPHA_ONLY
  if (pr.multiplicative) f |= VFX_FLAG_MULTIPLICATIVE
  if (resolveEffectiveTransparentType(r) === 4) f |= VFX_FLAG_OPAQUE
  if (outputHdr) f |= VFX_FLAG_OUTPUT_HDR
  if (hasVertexColor) f |= VFX_FLAG_HAS_VERTEX_COLOR
  if (pr.emissiveTex !== null) f |= VFX_FLAG_HAS_EMISSIVE
  if (pr.hasVertexDisplacement && pr.dispTex !== null && r.type === 2) f |= VFX_FLAG_VERTEX_DISP
  if (pr.flipU) f |= VFX_FLAG_FLIP_U
  if (pr.flipV) f |= VFX_FLAG_FLIP_V
  if (pr.rotateTex || pr.flipUVs) f |= VFX_FLAG_ROTATE_TEX
  if (
    r.type === 1 &&
    isUberLikeMaterial(r.material) &&
    resolveEffectiveTransparentType(r) === 2 &&
    !pr.hasGradientRemap &&
    !pr.alphaOnly &&
    pr.hasBlendMask &&
    pr.blendMaskTex !== null &&
    pr.blendMaskTex !== WHITE_TEX_KEY
  ) {
    f |= VFX_FLAG_PREMUL_RGB_MASKED
  }
  if (cache === undefined) {
    cache = new Int32Array(8).fill(-1)
    RENDERER_FLAGS_CACHE.set(r, cache)
  }
  cache[mode] = f
  return f
}

export function resetPassGlState(ctx: D2rVfxRendererContext): void {
  const spriteMask =
    typeof ctx.renderer.consumeTouchedTexUnitMask === 'function'
      ? ctx.renderer.consumeTouchedTexUnitMask()
      : 0x7fffffff
  const shiftedMask = (spriteMask >>> ctx.texUnitBase) & ALL_VFX_TEX_MASK
  if (ctx.passGen === 0 || shiftedMask === ALL_VFX_TEX_MASK) {
    ctx.passGen += 1
  } else if (shiftedMask !== 0) {
    for (let u = 0; u < MAX_TEX_UNITS; u += 1) {
      if ((shiftedMask & (1 << u)) !== 0) {
        ctx.glBoundTexGen[u] = 0
        ctx.glBoundTextures[u] = null
      }
    }
  }
  ctx.passTouchedTexMask = 0
  ctx.glProgram = null
  ctx.glVao = null
  ctx.glArrayBuffer = null
  ctx.glBlendKey = -1
  ctx.glCullEnabled = -1
  ctx.glFrontFace = -1
  ctx.glActiveUnit = -1
}

export function useProgramCached(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, prog: ParticleProgram): void {
  if (ctx.glProgram !== prog.program) {
    gl.useProgram(prog.program)
    ctx.glProgram = prog.program
  }
  if (ctx.progVpGen.get(prog) !== ctx.viewProjGen) {
    gl.uniformMatrix4fv(prog.uViewProj, false, ctx.viewProj)
    gl.uniform3f(prog.uCamFwd, CAM_FWD_X, CAM_FWD_Y, CAM_FWD_Z)
    ctx.progVpGen.set(prog, ctx.viewProjGen)
  }
}

export function bindVaoCached(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject): void {
  if (ctx.glVao !== vao) {
    gl.bindVertexArray(vao)
    ctx.glVao = vao
  }
}

export function bindArrayBufferCached(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, buf: WebGLBuffer): void {
  if (ctx.glArrayBuffer !== buf) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    ctx.glArrayBuffer = buf
  }
}

export function setCullState(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, enabled: boolean): void {
  const code = enabled ? 1 : 0
  if (ctx.glCullEnabled === code) return
  ctx.glCullEnabled = code
  if (enabled) {
    gl.enable(gl.CULL_FACE)
    gl.cullFace(gl.BACK)
  } else {
    gl.disable(gl.CULL_FACE)
  }
}

export function setFrontFaceState(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, cw: boolean): void {
  const code = cw ? 1 : 0
  if (ctx.glFrontFace === code) return
  ctx.glFrontFace = code
  gl.frontFace(cw ? (gl.CW ?? 0x0900) : gl.CCW)
}

export function bindTextureCached(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, unit: number, tex: WebGLTexture | null): void {
  if (ctx.glBoundTexGen[unit] === ctx.passGen && ctx.glBoundTextures[unit] === tex) {
    return
  }
  const glUnit = ctx.texUnitBase + unit
  if (ctx.glActiveUnit !== glUnit) {
    gl.activeTexture(gl.TEXTURE0 + glUnit)
    ctx.glActiveUnit = glUnit
  }
  gl.bindTexture(gl.TEXTURE_2D, tex)
  ctx.glBoundTextures[unit] = tex
  ctx.glBoundTexGen[unit] = ctx.passGen
  ctx.passTouchedTexMask = (ctx.passTouchedTexMask | ((1 << glUnit) >>> 0)) >>> 0
}

export function ensureViewProj(ctx: D2rVfxRendererContext, camX: number, camY: number): void {
  const vp = ctx.renderer.getSceneViewportSize()
  const texelScale = ctx.renderer.getSceneTexelScale()
  if (
    camX === ctx.lastVpCamX &&
    camY === ctx.lastVpCamY &&
    vp.width === ctx.lastVpW &&
    vp.height === ctx.lastVpH &&
    texelScale === ctx.lastVpScale
  ) {
    return
  }
  buildPkfxViewProjMatrix(camX, camY, vp.width, vp.height, texelScale, ctx.viewProj)
  ctx.lastVpCamX = camX
  ctx.lastVpCamY = camY
  ctx.lastVpW = vp.width
  ctx.lastVpH = vp.height
  ctx.lastVpScale = texelScale
  ctx.viewProjGen += 1
}

export function ensureGpu(ctx: D2rVfxRendererContext): boolean {
  if (ctx.disposed || ctx.renderer.isDisposed) return false
  if (ctx.gpuInitialized) return true
  const gl = ctx.renderer.gl
  if (!gl || typeof gl.createProgram !== 'function') return false

  const rawMaxUnits =
    typeof gl.getParameter === 'function' && typeof gl.MAX_TEXTURE_IMAGE_UNITS === 'number'
      ? (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number | null)
      : null
  const maxTexUnits =
    typeof rawMaxUnits === 'number' && rawMaxUnits > 0 ? Math.min(32, rawMaxUnits | 0) : 16
  ctx.texUnitBase = maxTexUnits >= 22 ? Math.max(0, maxTexUnits - 2 - MAX_TEX_UNITS) : 0
  ctx.shaders = new VfxShaderCache(gl, ctx.texUnitBase)
  // Lazy-create VfxBloomPass only when an HDR pass actually executes.
  ctx.canInstance =
    typeof gl.drawArraysInstanced === 'function' && typeof gl.vertexAttribDivisor === 'function'
  ctx.canInstanceMesh = ctx.canInstance && typeof gl.drawElementsInstanced === 'function'
  const rawBaseInst =
    ctx.canInstance && typeof gl.getExtension === 'function'
      ? (gl.getExtension('WEBGL_draw_instanced_base_vertex_base_instance') as WebglBaseInstanceExt | null)
      : null
  ctx.baseInstanceExt =
    rawBaseInst !== null &&
    rawBaseInst !== undefined &&
    typeof rawBaseInst.drawArraysInstancedBaseInstanceWEBGL === 'function' &&
    typeof rawBaseInst.drawElementsInstancedBaseVertexBaseInstanceWEBGL === 'function'
      ? rawBaseInst
      : null

  gl.activeTexture(gl.TEXTURE0 + ctx.texUnitBase)
  ctx.whiteTex = createSolidTexture(gl, 255, 255, 255, 255)
  ctx.blackTex = createSolidTexture(gl, 0, 0, 0, 255)
  ctx.transparentTex = createSolidTexture(gl, 0, 0, 0, 0)
  ctx.flatDistortTex = createSolidTexture(gl, 128, 128, 0, 255)
  ctx.fresnelFallbackTex = createFresnelRampTexture(gl)

  // Static unit billboard quad [-1, +1] triangle strip
  ctx.quadVao = gl.createVertexArray()
  ctx.quadVbo = gl.createBuffer()
  if (ctx.quadVao && ctx.quadVbo) {
    gl.bindVertexArray(ctx.quadVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, ctx.quadVbo)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)
    gl.bindVertexArray(null)
  }

  if (ctx.canInstance && ctx.quadVbo) {
    ctx.instQuadVao = gl.createVertexArray()
    ctx.instVbo = gl.createBuffer()
    if (ctx.instQuadVao && ctx.instVbo) {
      gl.bindVertexArray(ctx.instQuadVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, ctx.quadVbo)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)
      gl.vertexAttribDivisor(0, 0)

      gl.bindBuffer(gl.ARRAY_BUFFER, ctx.instVbo)
      ctx.instVboCapItems = INST_VBO_RING_ITEMS
      ctx.instVboItemOffset = 0
      gl.bufferData(gl.ARRAY_BUFFER, ctx.instVboCapItems * INST_STRIDE_BYTES, gl.DYNAMIC_DRAW)
      for (let loc = 1; loc <= 13; loc += 1) {
        gl.enableVertexAttribArray(loc)
        gl.vertexAttribDivisor(loc, 1)
      }
      bindInstancedAttribPointers(gl, 0)
      ctx.instVaoBaseOffset = 0
      gl.bindVertexArray(null)
    }
  }

  if (ctx.canInstanceMesh) {
    ctx.meshInstVbo = gl.createBuffer()
    if (ctx.meshInstVbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, ctx.meshInstVbo)
      ctx.meshInstVboCapItems = MESH_INST_VBO_RING_ITEMS
      ctx.meshInstVboItemOffset = 0
      gl.bufferData(gl.ARRAY_BUFFER, ctx.meshInstVboCapItems * MESH_INST_STRIDE_BYTES, gl.DYNAMIC_DRAW)
    }
  }

  // Dynamic ring-buffered ribbon triangle-strip VAO
  ctx.ribbonVao = gl.createVertexArray()
  ctx.ribbonVbo = gl.createBuffer()
  if (ctx.ribbonVao && ctx.ribbonVbo) {
    const stride = RIBBON_FLOATS_PER_VERT * 4
    gl.bindVertexArray(ctx.ribbonVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, ctx.ribbonVbo)
    ctx.ribbonCapVerts = INITIAL_RIBBON_VERTS
    ctx.ribbonVboCapVerts = RIBBON_VBO_RING_VERTS
    ctx.ribbonVboVertOffset = 0
    gl.bufferData(gl.ARRAY_BUFFER, ctx.ribbonVboCapVerts * stride, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12)
    gl.enableVertexAttribArray(2)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 20)
    gl.enableVertexAttribArray(3)
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 36)
    gl.enableVertexAttribArray(4)
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, stride, 40)
    gl.enableVertexAttribArray(5)
    gl.vertexAttribPointer(5, 2, gl.FLOAT, false, stride, 56)
    gl.enableVertexAttribArray(6)
    gl.vertexAttribPointer(6, 4, gl.FLOAT, false, stride, 64)
    gl.bindVertexArray(null)
  }

  ctx.shaders.prewarmCorePrograms(ctx.canInstance, ctx.canInstanceMesh, true)
  ctx.renderer.invalidateGlBindings?.()
  ctx.gpuInitialized = true
  return true
}

export function bindInstancedAttribPointers(gl: WebGL2RenderingContext, baseByteOffset: number): void {
  for (let loc = 1; loc <= 13; loc += 1) {
    gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, INST_STRIDE_BYTES, baseByteOffset + (loc - 1) * 16)
  }
}

export function bindMeshInstAttribPointers(gl: WebGL2RenderingContext, baseByteOffset: number): void {
  for (let loc = 4; loc <= 15; loc += 1) {
    gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, MESH_INST_STRIDE_BYTES, baseByteOffset + (loc - 4) * 16)
  }
}

function createSolidTexture(
  gl: WebGL2RenderingContext,
  r: number,
  g: number,
  b: number,
  a: number,
): WebGLTexture | null {
  const tex = gl.createTexture()
  if (!tex) return null
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r, g, b, a]))
  gl.bindTexture(gl.TEXTURE_2D, null)
  return tex
}

/** Procedural 1D Fresnel rim LUT (`pow(u, 2.2)`) for Default_Mesh renderers whose Fresnel.Gradient was omitted at bake time. */
function createFresnelRampTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const tex = gl.createTexture()
  if (!tex) return null
  const w = 64
  const buf = new Uint8Array(w * 4)
  for (let x = 0; x < w; x += 1) {
    const u = x / (w - 1)
    const v = Math.max(0, Math.min(255, Math.round(Math.pow(u, 2.2) * 255)))
    const o = x * 4
    buf[o] = v
    buf[o + 1] = v
    buf[o + 2] = v
    buf[o + 3] = v
  }
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, buf)
  gl.bindTexture(gl.TEXTURE_2D, null)
  return tex
}

export function applyBlendState(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, r: PkfxRendererDecl): void {
  const pr = r.props
  if (pr.multiplicative) {
    if (ctx.glBlendKey === 1) return
    if (ctx.glBlendKey === 0 || ctx.glBlendKey === -1) gl.enable(gl.BLEND)
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR)
    ctx.glBlendKey = 1
    return
  }
  const tt = resolveEffectiveTransparentType(r)
  if (tt === 4) {
    if (ctx.glBlendKey === 0) return
    gl.disable(gl.BLEND)
    ctx.glBlendKey = 0
    return
  }
  if (tt === 0 || tt === 1) {
    if (ctx.glBlendKey === 2) return
    if (ctx.glBlendKey === 0 || ctx.glBlendKey === -1) gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    ctx.glBlendKey = 2
  } else if (tt === 2) {
    if (ctx.glBlendKey === 3) return
    if (ctx.glBlendKey === 0 || ctx.glBlendKey === -1) gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    ctx.glBlendKey = 3
  } else {
    if (ctx.glBlendKey === 4) return
    if (ctx.glBlendKey === 0 || ctx.glBlendKey === -1) gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    ctx.glBlendKey = 4
  }
}

/**
 * Upload material-only uniforms, skipped when `prog` already holds `materialKey`
 * (WebGL2 program uniform values persist across `useProgram` and passes).
 */
export function uploadSharedMaterialUniforms(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  prog: ParticleProgram,
  r: PkfxRendererDecl,
  flags: number,
  materialKey: number,
  includeAtlasSubDiv: boolean,
): void {
  if (ctx.progMaterialKey.get(prog) === materialKey) return
  ctx.progMaterialKey.set(prog, materialKey)
  const pr = r.props
  gl.uniform1i(prog.uFlags, flags)
  gl.uniform4i(prog.uOps, pr.blendOp, pr.blendMaskOp, pr.alphaMaskOp, pr.fresnelBlendOp)
  gl.uniform1i(prog.uTransparentType, resolveEffectiveTransparentType(r))
  if ((flags & VFX_FLAG_SOFT_PARTICLES) !== 0) {
    gl.uniform1f(prog.uSoftnessInv, 1 / Math.max(0.05, pr.softnessDistance))
  }
  if ((flags & VFX_FLAG_OPAQUE) !== 0) {
    gl.uniform1f(prog.uOpaqueThreshold, pr.opaqueMaskThreshold)
  }
  if (includeAtlasSubDiv && (flags & VFX_FLAG_ATLAS) !== 0) {
    gl.uniform3f(prog.uAtlas, pr.atlasSubDiv[0], pr.atlasSubDiv[1], 0)
  }
}

/** Upload only the optional uniform-carried fields for an instanced 3D mesh batch when active. */
export function uploadInstancedMeshExtraUniforms(
  gl: WebGL2RenderingContext,
  prog: ParticleProgram,
  p: PkfxRenderParticle,
  r: PkfxRendererDecl,
  flags: number,
): void {
  if ((flags & MESH_EXTRA_UNIFORM_FLAGS) === 0) return
  if ((flags & VFX_FLAG_LIQUID) !== 0) {
    gl.uniform1f(prog.uLiquidThreshold, p.alphaThreshold)
  }
  if ((flags & VFX_FLAG_ALPHA_REMAP_DISSOLVE) !== 0) {
    gl.uniform4f(prog.uDissolveUvSO, p.dissolveUv0, p.dissolveUv1, p.dissolveUv2, p.dissolveUv3)
  }
  if ((flags & VFX_FLAG_FRESNEL) !== 0) {
    gl.uniform1f(prog.uFresnelCursor, p.fresnelCursor)
  }
  if ((flags & VFX_FLAG_VERTEX_DISP) !== 0 && (flags & VFX_FLAG_ALPHA_MASK) !== 0) {
    gl.uniform4f(prog.uDispUvSO, p.dispUv0, p.dispUv1, p.dispUv2, p.dispUv3)
  }
  if ((flags & VFX_FLAG_ATLAS) !== 0) {
    gl.uniform3f(prog.uAtlas, r.props.atlasSubDiv[0], r.props.atlasSubDiv[1], p.atlasTexId)
  }
}

export function uploadMaterialUniforms(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  prog: ParticleProgram,
  p: PkfxRenderParticle,
  flags: number,
  materialKey: number,
  includePerParticle: boolean,
): void {
  const r = p.renderer
  uploadSharedMaterialUniforms(ctx, gl, prog, r, flags, materialKey, false)
  if ((flags & VFX_FLAG_LIQUID) !== 0) {
    gl.uniform1f(prog.uLiquidThreshold, p.alphaThreshold)
  }
  if ((flags & VFX_FLAG_UBER) !== 0) {
    gl.uniform1f(prog.uBaseContrib, p.baseContrib)
    if ((flags & VFX_FLAG_BLEND) !== 0) {
      gl.uniform1f(prog.uBlendContrib, p.blendContrib)
      if (prog.uBlendUvSO !== null) {
        gl.uniform4f(prog.uBlendUvSO, p.blendUv0, p.blendUv1, p.blendUv2, p.blendUv3)
      }
    }
    if ((flags & VFX_FLAG_BLEND_MASK) !== 0) {
      gl.uniform4f(prog.uBlendMaskUvSO, p.blendMaskUv0, p.blendMaskUv1, p.blendMaskUv2, p.blendMaskUv3)
    }
    if ((flags & VFX_FLAG_ALPHA_MASK) !== 0) {
      gl.uniform4f(prog.uAlphaMaskUvSO, p.alphaMaskUv0, p.alphaMaskUv1, p.alphaMaskUv2, p.alphaMaskUv3)
    }
    if ((flags & VFX_FLAG_UV_DISTORT) !== 0) {
      gl.uniform4f(prog.uBlendDistortUvSO, p.blendDistortUv0, p.blendDistortUv1, p.blendDistortUv2, p.blendDistortUv3)
      gl.uniform4f(prog.uMaskDistortUvSO, p.maskDistortUv0, p.maskDistortUv1, p.maskDistortUv2, p.maskDistortUv3)
    }
    if ((flags & VFX_FLAG_ALPHA_REMAP_DISSOLVE) !== 0) {
      gl.uniform4f(prog.uDissolveUvSO, p.dissolveUv0, p.dissolveUv1, p.dissolveUv2, p.dissolveUv3)
    }
  }
  if ((flags & VFX_FLAG_FRESNEL) !== 0) {
    gl.uniform1f(prog.uFresnelCursor, p.fresnelCursor)
  }
  if ((flags & VFX_FLAG_ATLAS) !== 0) {
    gl.uniform3f(prog.uAtlas, r.props.atlasSubDiv[0], r.props.atlasSubDiv[1], p.atlasTexId)
  }
  if (includePerParticle) {
    gl.uniform4f(prog.uBaseUvSO, p.baseUv0, p.baseUv1, p.baseUv2, p.baseUv3)
    gl.uniform2f(prog.uDistortStrength, p.blendDistortIntensity, p.maskDistortIntensity)
    gl.uniform2f(prog.uAlphaCursor, p.alphaCursorX, p.alphaCursorY)
    gl.uniform2f(prog.uGradCursor, p.gradCursorX, p.gradCursorY)
  }
}

export function compareRibbonSeq(a: PkfxRenderParticle, b: PkfxRenderParticle): number {
  return a.ribbonSeq - b.ribbonSeq
}

export function compareGroundItems(a: DrawItem, b: DrawItem): number {
  const dy = a.sortY - b.sortY
  if (Math.abs(dy) > 0.01) return dy
  const db = a.blendBucket - b.blendBucket
  if (db !== 0) return db
  return a.materialKey - b.materialKey
}

export function compareAirItems(a: DrawItem, b: DrawItem): number {
  const dc = a.cellDepth - b.cellDepth
  if (dc !== 0) return dc
  return compareGroundItems(a, b)
}

const ALPHA_BAND_MED_THRESHOLD = 32
const ALPHA_BAND_HIGH_THRESHOLD = 96
const ALPHA_BAND_MED_INV_PX = 1 / 64
const ALPHA_BAND_HIGH_INV_PX = 1 / 128

function compareAlphaBucket(a: DrawItem, b: DrawItem): number {
  const dy = a.sortY - b.sortY
  if (Math.abs(dy) > 0.01) return dy
  return compareGroupedBucket(a, b)
}

function compareAlphaBucketBand64(a: DrawItem, b: DrawItem): number {
  const db = Math.floor(a.sortY * ALPHA_BAND_MED_INV_PX) - Math.floor(b.sortY * ALPHA_BAND_MED_INV_PX)
  if (db !== 0) return db
  return compareGroupedBucket(a, b)
}

function compareAlphaBucketBand128(a: DrawItem, b: DrawItem): number {
  const db = Math.floor(a.sortY * ALPHA_BAND_HIGH_INV_PX) - Math.floor(b.sortY * ALPHA_BAND_HIGH_INV_PX)
  if (db !== 0) return db
  return compareGroupedBucket(a, b)
}

function compareGroupedBucket(a: DrawItem, b: DrawItem): number {
  const dk = a.kindOrder - b.kindOrder
  if (dk !== 0) return dk
  if (a.isGround !== b.isGround) return a.isGround ? -1 : 1
  return a.materialKey - b.materialKey
}

export function computeSortBias(r: PkfxRendererDecl): number {
  const camBias = Math.max(-4, Math.min(4, r.props.cameraSortOffset)) * 8
  const globalBias = Math.max(-4, Math.min(4, r.props.globalSortOverride)) * 2
  return camBias + globalBias
}

export function isDecalParticle(p: PkfxRenderParticle): boolean {
  return p.renderer.type === 5 && p.renderer.material === 'Diablo_Decal'
}

export function isFlatGroundParticle(
  p: PkfxRenderParticle,
  projWorldY: number,
  meshes: ReadonlyMap<string, D2rVfxGpuMesh>,
): boolean {
  const r = p.renderer
  const isOverlayLike = p.ownerIsAura === true || p.ownerPreDraw === true || p.ownerKind === 'overlay'
  if (r.type === 0 && r.props.billboardingMode === 5) {
    const nLenSq = p.axis2X * p.axis2X + p.axis2Y * p.axis2Y + p.axis2Z * p.axis2Z
    if (nLenSq > 1e-8 && Math.abs(p.axis2Y) > 0.75 * Math.sqrt(nLenSq)) {
      if (p.y <= 0.35 || p.ownerGroundLayer === true) return true
      if (isOverlayLike && p.y <= 2.6) return true
      if (p.y <= 2.6 && p.ownerX !== undefined && p.ownerY !== undefined && p.ownerZ !== undefined && p.ownerY <= 0.35) {
        const ownerWorldY = (p.ownerX + p.ownerZ) * 4 - p.ownerY * PKFX_PX_PER_FOOT_Y
        if (Math.abs(projWorldY - ownerWorldY) <= 10) return true
      }
    }
    return false
  }
  if (r.type === 2) {
    const meshKey = r.props.meshKey
    const mesh = meshKey ? meshes.get(meshKey) : undefined
    if (mesh !== undefined && !mesh.disposed) {
      const spanY = (mesh.maxY - mesh.minY) * Math.abs(p.scaleY)
      const upY = Math.abs(1 - 2 * (p.qx * p.qx + p.qz * p.qz))
      if (spanY <= 0.25 && upY > 0.85) {
        if (p.y <= 0.35 || p.ownerGroundLayer === true) return true
        if (isOverlayLike && p.y <= 2.5) return true
      }
    }
    return false
  }
  return r.type === 0 && r.props.billboardingMode === 0 && p.ownerIsAura === true && p.ownerPreDraw === true && p.y <= 1.6
}

export function isFlatGroundRibbon(seg: readonly PkfxRenderParticle[], start: number, end: number): boolean {
  const first = seg[start]
  if (first === undefined) return false
  if (first.ownerIsAura !== true && first.ownerGroundLayer !== true && first.ownerPreDraw !== true) return false
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (let i = start; i < end; i += 1) {
    const y = seg[i]!.y
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return maxY <= 1.8 && maxY - minY <= 0.8
}

/**
 * Reorder a non-stencil draw slice into opaque -> alpha/premul/mul (sorted by sortY, materialKey)
 * -> additive (grouped by kindOrder, isGround, materialKey) using caller-owned scratch arrays.
 * Returns `null` when stencil items are present or `end - start <= 1` so original order stands.
 */
export function orderDrawSlice(
  items: readonly DrawItem[],
  start: number,
  end: number,
  opaque: DrawItem[],
  alpha: DrawItem[],
  add: DrawItem[],
  out: DrawItem[],
): readonly DrawItem[] | null {
  if (end - start <= 1) return null
  for (let i = start; i < end; i += 1) {
    const it = items[i]!
    if (it.stencilPortal || (it.kind === 'particle' && it.particle!.renderer.inStencilEffect === true)) {
      return null
    }
  }
  opaque.length = 0
  alpha.length = 0
  add.length = 0
  for (let i = start; i < end; i += 1) {
    const it = items[i]!
    if (it.blendBucket === 0) opaque.push(it)
    else if (it.blendBucket === 1) alpha.push(it)
    else add.push(it)
  }
  if (opaque.length > 1) opaque.sort(compareGroupedBucket)
  if (alpha.length > ALPHA_BAND_HIGH_THRESHOLD) {
    alpha.sort(compareAlphaBucketBand128)
  } else if (alpha.length > ALPHA_BAND_MED_THRESHOLD) {
    alpha.sort(compareAlphaBucketBand64)
  } else if (alpha.length > 1) {
    alpha.sort(compareAlphaBucket)
  }
  if (add.length > 1) add.sort(compareGroupedBucket)
  out.length = 0
  for (let i = 0; i < opaque.length; i += 1) out.push(opaque[i]!)
  for (let i = 0; i < alpha.length; i += 1) out.push(alpha[i]!)
  for (let i = 0; i < add.length; i += 1) out.push(add[i]!)
  opaque.length = 0
  alpha.length = 0
  add.length = 0
  return out
}
