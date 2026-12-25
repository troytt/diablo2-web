/**
 * WebGL2 D2R PopcornFX v2 Skill & Spell VFX Renderer
 * (`src/client/render/d2r-vfx/d2r-vfx-renderer.ts`).
 *
 * Strictly decoupled from `d2r-ui` (zero cross-imports).
 * Four-pass world-space architecture:
 *   Pass 0: `stepAndCollectLights()` — reconciles entities, advances `PkfxWorld`, collects `Diablo_Light`s.
 *   Pass 1: `drawGroundPass()`       — `Diablo_Decal` and floor-hugging (`bm=5` low `y`) particles.
 *   Pass 2: `drawAirPass()`          — depth-sorted Billboard / Ribbon / 3D Mesh batches (interleavable via `drawAirPassUpTo`).
 *   Pass 3: `compositeBloom()`       — optional RGBA16F Dual-Kawase HDR Bloom + max-RGB Reinhard composite.
 */

import type {
  D2rVfxMeshMeta,
  D2rVfxQualityPreset,
  D2rVfxRuntimeConfig,
  D2rVfxTextureMeta,
} from '../../../common/d2r-vfx/vfx-manifest.ts'
import type {
  PkfxEffectDef,
  PkfxLightOutput,
  PkfxRendererDecl,
  PkfxRenderParticle,
} from '../../../common/d2r-vfx/pkfx-types.ts'
import {
  PKFX_BUDGET_1X,
  PKFX_BUDGET_2X,
  PkfxWorld,
} from '../../../common/d2r-vfx/pkfx-runtime.ts'
import { CancelledLoadError, type FetchPriority } from '../d2r-fetch-queue.ts'
import type { SpriteRenderer } from '../renderer.ts'
import { D2rVfxBridge, type D2rVfxBridgeEntity } from './d2r-vfx-bridge.ts'
import { VfxBloomPass } from './vfx-bloom.ts'
import {
  CAM_FWD_X,
  CAM_FWD_Y,
  CAM_FWD_Z,
  CAM_SIDE_X,
  CAM_SIDE_Y,
  CAM_SIDE_Z,
  CAM_UP_X,
  CAM_UP_Y,
  CAM_UP_Z,
  buildPkfxViewProjMatrix,
  buildTrsMatrix,
  computePkfxViewFrame,
  pkfxToWorldPx,
} from './vfx-camera.ts'
import { parseVfxGlb } from './vfx-glb.ts'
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
  VFX_FLAG_ROTATE_TEX,
  VFX_FLAG_SOFT_PARTICLES,
  VFX_FLAG_UBER,
  VFX_FLAG_UV_DISTORT,
  VFX_FLAG_VERTEX_DISP,
  VfxShaderCache,
  type ParticleProgram,
} from './vfx-shaders.ts'

export interface D2rVfxDynamicLight {
  readonly subX: number
  readonly subY: number
  readonly worldX: number
  readonly worldY: number
  readonly radiusSubTiles: number
  readonly color: readonly [number, number, number]
  readonly power: number
  readonly linearRgb: readonly [number, number, number]
  readonly rangeFt: number
  readonly heightFt: number
}

export interface D2rVfxSceneEntity extends D2rVfxBridgeEntity {}

export interface D2rVfxFrameStats {
  activeInstances: number
  activeParticles: number
  activeLights: number
  externalPasses: number
  groundDraws: number
  airDraws: number
  bloomActive: boolean
}

export interface D2rVfxGpuMesh {
  readonly vao: WebGLVertexArrayObject
  readonly posBuf: WebGLBuffer
  readonly nrmBuf: WebGLBuffer
  readonly uvBuf: WebGLBuffer
  readonly colorBuf: WebGLBuffer | null
  readonly idxBuf: WebGLBuffer
  readonly indexCount: number
  readonly indexType: number
  readonly hasVertexColor: boolean
  readonly vramBytes: number
  readonly minY: number
  readonly maxY: number
  lastUsedFrame: number
  disposed: boolean
}

export interface D2rVfxAssetProvider {
  getEffectDef(pack: string, effectId: string): PkfxEffectDef | null
  findTextureMeta(texKey: string): { readonly url: string; readonly meta: D2rVfxTextureMeta } | null
  findMeshMeta(meshKey: string): { readonly url: string; readonly meta: D2rVfxMeshMeta } | null
  fetchBytes(url: string, priority?: FetchPriority): Promise<Uint8Array>
  promoteFetch?(url: string): void
  recordAssetFailure(key: string, err: unknown): void
}

interface GpuTexEntry {
  readonly tex: WebGLTexture
  readonly isGradient: boolean
  clamp: boolean
  ready: boolean
  lastUsedFrame: number
}

interface DrawItem {
  readonly kind: 'particle' | 'ribbon'
  readonly sortY: number
  readonly particle?: PkfxRenderParticle
  readonly renderer?: PkfxRendererDecl
  readonly ribbonVerts?: PkfxRenderParticle[]
}

export const MAX_GPU_TEXTURES = 320
export const MAX_GPU_MESHES = 128
export const GPU_LRU_IDLE_FRAMES = 300

const INV_PI = 0.318309886
/** Physical EV100 scale (`cb10[0].x`): normalizes median `PhysicalIntensity=3500` to `~1.11` linear HDR. */
const PHYSICAL_EV_SCALE = 0.001
const RIBBON_FLOATS_PER_VERT = 10 // pos(3) + uv(2) + color(4) + exposure(1)
const INITIAL_RIBBON_VERTS = 256
const MAX_AIR_EXTERNAL_PASSES = 22
const MAX_RIBBON_JUMP_DIST_SQ = 25 * 25 // Break ribbon chains across teleport jumps (>25 ft)
const WHITE_TEX_KEY = '__white__'
const BLACK_TEX_KEY = '__black__'
const FLAT_DISTORT_KEY = '__flat_distort__'

export function isUberLikeMaterial(material: string): boolean {
  return (
    material.startsWith('Diablo_Uber') ||
    material === 'Diablo_Smoke' ||
    material.startsWith('Diablo_Liquid')
  )
}

function isGroundParticle(p: PkfxRenderParticle): boolean {
  if (p.renderer.type === 5 && p.renderer.material === 'Diablo_Decal') return true
  if (p.renderer.type === 0 && p.renderer.props.billboardingMode === 5 && p.y <= 0.35) {
    // Check if plane normal is mostly vertical
    const nLen = Math.hypot(p.axis2X, p.axis2Y, p.axis2Z)
    if (nLen > 1e-4 && Math.abs(p.axis2Y) / nLen > 0.75) return true
  }
  return false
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

function isAdditiveRenderer(r: PkfxRendererDecl): boolean {
  if (r.props.multiplicative) return false
  const tt = resolveEffectiveTransparentType(r)
  // DXBC ps_popcorn_uber_*: Transparency.Type (cb4[0].y) determines mode; Opaque toggle is boilerplate on meshes.
  return tt === 0 || tt === 1
}

function computeExposure(p: PkfxRenderParticle): number {
  const mult = Number.isFinite(p.exposure) ? Math.max(0, p.exposure) : 1
  if (!p.renderer.props.physicalExposure) {
    return Math.min(mult, 16)
  }
  const phys = Number.isFinite(p.physicalIntensity) ? Math.max(0, p.physicalIntensity) : 1
  return Math.min(mult * phys * INV_PI * PHYSICAL_EV_SCALE, 256)
}

export function computeBillboardAxes(
  p: PkfxRenderParticle,
  outR: Float32Array,
  outU: Float32Array,
): void {
  const mode = p.renderer.props.billboardingMode
  const sx = p.renderer.props.enableSize2D ? p.scaleX : p.size
  const sy = p.renderer.props.enableSize2D ? p.scaleY : p.size
  let rx = CAM_SIDE_X; let ry = CAM_SIDE_Y; let rz = CAM_SIDE_Z
  let ux = CAM_UP_X; let uy = CAM_UP_Y; let uz = CAM_UP_Z
  let finalSy = sy

  if (mode === 2 || mode === 3 || mode === 4) {
    // AxisAligned / AxisAlignedSpheroidal / AxisAlignedCapsule: Axis carries the full streak vector.
    const al = Math.hypot(p.axisX, p.axisY, p.axisZ)
    if (al > 1e-5) {
      ux = p.axisX / al; uy = p.axisY / al; uz = p.axisZ / al
      rx = CAM_FWD_Y * uz - CAM_FWD_Z * uy
      ry = CAM_FWD_Z * ux - CAM_FWD_X * uz
      rz = CAM_FWD_X * uy - CAM_FWD_Y * ux
      const rl = Math.hypot(rx, ry, rz)
      if (rl > 1e-5) {
        rx /= rl; ry /= rl; rz /= rl
      } else {
        rx = CAM_SIDE_X; ry = CAM_SIDE_Y; rz = CAM_SIDE_Z
      }
      finalSy = mode === 4 ? al * 0.5 + sy : Math.max(al * 0.5, sy)
    }
  } else if (mode === 5) {
    // PlaneAlignedQuad: axis = unit UP in plane, axis2 = normalize(planeNormal) * (height / width).
    const a1l = Math.hypot(p.axisX, p.axisY, p.axisZ)
    const a2l = Math.hypot(p.axis2X, p.axis2Y, p.axis2Z)
    if (a1l > 1e-5 && a2l > 1e-5) {
      ux = p.axisX / a1l; uy = p.axisY / a1l; uz = p.axisZ / a1l
      const nx = p.axis2X / a2l; const ny = p.axis2Y / a2l; const nz = p.axis2Z / a2l
      rx = ny * uz - nz * uy
      ry = nz * ux - nx * uz
      rz = nx * uy - ny * ux
      const rl = Math.hypot(rx, ry, rz)
      if (rl > 1e-5) {
        rx /= rl; ry /= rl; rz /= rl
      } else {
        // Fallback when axis || axis2 (normal-only horizontal/plane billboard)
        const refX = Math.abs(ny) < 0.9 ? 0 : 1
        const refY = Math.abs(ny) < 0.9 ? 1 : 0
        rx = refY * nz
        ry = -refX * nz
        rz = refX * ny - refY * nx
        const rl2 = Math.max(1e-6, Math.hypot(rx, ry, rz))
        rx /= rl2; ry /= rl2; rz /= rl2
        ux = ny * rz - nz * ry
        uy = nz * rx - nx * rz
        uz = nx * ry - ny * rx
      }
      finalSy = sy * Math.min(12.0, Math.max(0.05, a2l))
    }
  }

  if (Math.abs(p.rotation) > 1e-5 && (mode === 0 || mode === 1 || mode === 5)) {
    const c = Math.cos(p.rotation)
    const s = Math.sin(p.rotation)
    const nrx = rx * c + ux * s
    const nry = ry * c + uy * s
    const nrz = rz * c + uz * s
    ux = ux * c - rx * s
    uy = uy * c - ry * s
    uz = uz * c - rz * s
    rx = nrx; ry = nry; rz = nrz
  }

  outR[0] = rx * sx; outR[1] = ry * sx; outR[2] = rz * sx
  outU[0] = ux * finalSy; outU[1] = uy * finalSy; outU[2] = uz * finalSy
}

export function buildRendererFlags(r: PkfxRendererDecl, outputHdr: boolean, hasVertexColor: boolean): number {
  const pr = r.props
  const isLiquid = r.material.startsWith('Diablo_Liquid')
  let f = 0
  if (isUberLikeMaterial(r.material)) f |= VFX_FLAG_UBER
  if (isLiquid) f |= VFX_FLAG_LIQUID
  if (pr.baseInvert === true) f |= VFX_FLAG_BASE_INV
  if ((pr.hasBlend || isLiquid) && pr.blendTex !== null) f |= VFX_FLAG_BLEND
  if (pr.hasBlendMask && pr.blendMaskTex !== null) f |= VFX_FLAG_BLEND_MASK
  if (pr.blendMaskInvert) f |= VFX_FLAG_BLEND_MASK_INV
  if (pr.hasAlphaMask || pr.alphaMaskTex !== null) f |= VFX_FLAG_ALPHA_MASK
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
  if (pr.softParticles) f |= VFX_FLAG_SOFT_PARTICLES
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
  return f
}

export class D2rVfxRenderer {
  readonly renderer: SpriteRenderer
  private readonly world = new PkfxWorld(PKFX_BUDGET_2X)
  private readonly bridge = new D2rVfxBridge()
  private provider: D2rVfxAssetProvider | null = null
  private shaders: VfxShaderCache | null = null
  private bloom: VfxBloomPass | null = null
  private quadVao: WebGLVertexArrayObject | null = null
  private quadVbo: WebGLBuffer | null = null
  private ribbonVao: WebGLVertexArrayObject | null = null
  private ribbonVbo: WebGLBuffer | null = null
  private ribbonCapVerts = 0
  private ribbonData = new Float32Array(INITIAL_RIBBON_VERTS * RIBBON_FLOATS_PER_VERT)

  private readonly textures = new Map<string, GpuTexEntry>()
  private readonly inflightTex = new Set<string>()
  private readonly fetchingTex = new Set<string>()
  private readonly meshes = new Map<string, D2rVfxGpuMesh>()
  private readonly inflightMeshes = new Set<string>()
  private readonly fetchingMeshes = new Set<string>()
  private readonly failedMeshes = new Set<string>()
  private whiteTex: WebGLTexture | null = null
  private blackTex: WebGLTexture | null = null
  private flatDistortTex: WebGLTexture | null = null
  private fresnelFallbackTex: WebGLTexture | null = null
  private gpuInitialized = false
  private disposed = false
  private frameCounter = 0

  private readonly particlesScratch: PkfxRenderParticle[] = []
  private readonly lightsScratch: PkfxLightOutput[] = []
  private readonly groundItems: DrawItem[] = []
  private readonly airItems: DrawItem[] = []
  private airCursor = 0
  private airPassesUsed = 0
  private lastStepMs = -1
  private lastBloomEnabled = true
  private readonly viewProj = new Float32Array(16)
  private readonly modelMat = new Float32Array(16)
  private readonly axisR = new Float32Array(3)
  private readonly axisU = new Float32Array(3)

  readonly lastFrameStats: D2rVfxFrameStats = {
    activeInstances: 0,
    activeParticles: 0,
    activeLights: 0,
    externalPasses: 0,
    groundDraws: 0,
    airDraws: 0,
    bloomActive: false,
  }

  constructor(renderer: SpriteRenderer) {
    this.renderer = renderer
  }

  attachAssetProvider(provider: D2rVfxAssetProvider): void {
    this.provider = provider
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get gpuTextureCount(): number {
    return this.textures.size
  }

  get gpuMeshCount(): number {
    return this.meshes.size
  }

  private ensureGpu(): boolean {
    if (this.disposed || this.renderer.isDisposed) return false
    if (this.gpuInitialized) return true
    const gl = this.renderer.gl
    if (!gl || typeof gl.createProgram !== 'function') return false

    this.shaders = new VfxShaderCache(gl)
    this.bloom = new VfxBloomPass(gl, this.shaders)

    this.whiteTex = this.createSolidTexture(gl, 255, 255, 255, 255)
    this.blackTex = this.createSolidTexture(gl, 0, 0, 0, 255)
    this.flatDistortTex = this.createSolidTexture(gl, 128, 128, 0, 255)
    this.fresnelFallbackTex = this.createFresnelRampTexture(gl)

    // Static unit billboard quad [-1, +1] triangle strip
    this.quadVao = gl.createVertexArray()
    this.quadVbo = gl.createBuffer()
    if (this.quadVao && this.quadVbo) {
      gl.bindVertexArray(this.quadVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)
      gl.bindVertexArray(null)
    }

    // Dynamic ribbon triangle-strip VAO
    this.ribbonVao = gl.createVertexArray()
    this.ribbonVbo = gl.createBuffer()
    if (this.ribbonVao && this.ribbonVbo) {
      const stride = RIBBON_FLOATS_PER_VERT * 4
      gl.bindVertexArray(this.ribbonVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonVbo)
      this.ribbonCapVerts = INITIAL_RIBBON_VERTS
      gl.bufferData(gl.ARRAY_BUFFER, this.ribbonData.byteLength, gl.DYNAMIC_DRAW)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12)
      gl.enableVertexAttribArray(2)
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 20)
      gl.enableVertexAttribArray(3)
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 36)
      gl.bindVertexArray(null)
    }

    this.gpuInitialized = true
    return true
  }

  private createSolidTexture(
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
  private createFresnelRampTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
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

  /** Non-blocking background preload of a pack's textures and meshes at low priority so live casts preempt prewarm. */
  prewarmAssets(texKeys: readonly string[], meshKeys: readonly string[]): void {
    if (!this.ensureGpu()) return
    for (let i = 0; i < texKeys.length; i += 1) {
      this.resolveTextureEntry(texKeys[i]!, false, 'low')
    }
    for (let i = 0; i < meshKeys.length; i += 1) {
      this.resolveMesh(meshKeys[i]!, 'low')
    }
  }

  private resolveTextureEntry(
    texKey: string,
    initialClamp: boolean,
    priority: FetchPriority = 'high',
  ): GpuTexEntry | null {
    const existing = this.textures.get(texKey)
    if (existing !== undefined) {
      existing.lastUsedFrame = this.frameCounter
      if (!existing.ready && priority === 'high' && this.fetchingTex.has(texKey) && this.provider) {
        const found = this.provider.findTextureMeta(texKey)
        if (found !== null) {
          if (this.provider.promoteFetch) {
            this.provider.promoteFetch(found.url)
          } else {
            void this.provider.fetchBytes(found.url, 'high').catch(() => {})
          }
        }
      }
      return existing
    }
    if (!this.provider || this.inflightTex.has(texKey)) return null
    const found = this.provider.findTextureMeta(texKey)
    if (found === null) return null

    const gl = this.renderer.gl
    const tex = gl.createTexture()
    if (!tex) return null
    const isGradient = found.meta.isGradient === true
    const entry: GpuTexEntry = {
      tex,
      isGradient,
      clamp: initialClamp || isGradient,
      ready: false,
      lastUsedFrame: this.frameCounter,
    }
    this.textures.set(texKey, entry)
    this.inflightTex.add(texKey)
    void this.loadTextureAsync(texKey, found.url, entry, priority)
    return entry
  }

  private bindResolvedTexture(
    gl: WebGL2RenderingContext,
    unit: number,
    texKey: string | null,
    clamp: boolean,
    fallback: 'white' | 'black' | 'flat',
  ): void {
    gl.activeTexture(gl.TEXTURE0 + unit)
    const fb =
      fallback === 'black' ? this.blackTex : fallback === 'flat' ? this.flatDistortTex : this.whiteTex
    if (texKey === null || texKey.length === 0 || texKey === WHITE_TEX_KEY) {
      gl.bindTexture(gl.TEXTURE_2D, fb)
      return
    }
    if (texKey === BLACK_TEX_KEY) {
      gl.bindTexture(gl.TEXTURE_2D, fallback === 'flat' ? this.flatDistortTex : this.blackTex)
      return
    }
    if (texKey === FLAT_DISTORT_KEY) {
      gl.bindTexture(gl.TEXTURE_2D, this.flatDistortTex)
      return
    }
    const pendingFb = fallback === 'flat' ? this.flatDistortTex : this.blackTex
    const entry = this.resolveTextureEntry(texKey, clamp)
    if (entry === null) {
      const found = this.provider?.findTextureMeta(texKey) ?? null
      gl.bindTexture(gl.TEXTURE_2D, found === null ? fb : pendingFb)
      return
    }
    if (!entry.ready) {
      gl.bindTexture(gl.TEXTURE_2D, pendingFb)
      return
    }
    gl.bindTexture(gl.TEXTURE_2D, entry.tex)
    if (!entry.isGradient && entry.clamp !== clamp) {
      const wrap = clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
      entry.clamp = clamp
    }
  }

  private async loadTextureAsync(
    texKey: string,
    url: string,
    entry: GpuTexEntry,
    priority: FetchPriority = 'high',
  ): Promise<void> {
    try {
      if (!this.provider) return
      this.fetchingTex.add(texKey)
      let bytes: Uint8Array
      try {
        bytes = await this.provider.fetchBytes(url, priority)
      } finally {
        this.fetchingTex.delete(texKey)
      }
      if (this.disposed || this.renderer.isDisposed || this.textures.get(texKey) !== entry) return
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const blob = new Blob([copy], { type: 'image/webp' })
      let source: ImageBitmap | HTMLImageElement
      let shouldClose = false
      if (typeof createImageBitmap === 'function') {
        source = await createImageBitmap(blob, { colorSpaceConversion: 'none' })
        shouldClose = true
      } else {
        const objUrl = URL.createObjectURL(blob)
        source = await new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image()
          img.onload = () => {
            URL.revokeObjectURL(objUrl)
            resolve(img)
          }
          img.onerror = (ev) => {
            URL.revokeObjectURL(objUrl)
            reject(ev)
          }
          img.src = objUrl
        })
      }
      if (this.disposed || this.renderer.isDisposed || this.textures.get(texKey) !== entry) {
        if (shouldClose && 'close' in source) source.close()
        return
      }
      const gl = this.renderer.gl
      const wrap = entry.clamp || entry.isGradient ? gl.CLAMP_TO_EDGE : gl.REPEAT
      gl.bindTexture(gl.TEXTURE_2D, entry.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      if (entry.isGradient) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
        gl.generateMipmap(gl.TEXTURE_2D)
      }
      gl.bindTexture(gl.TEXTURE_2D, null)
      if (shouldClose && 'close' in source) source.close()
      entry.ready = true
    } catch (err) {
      if (err instanceof CancelledLoadError) {
        if (this.textures.get(texKey) === entry) {
          this.textures.delete(texKey)
          if (!this.disposed && !this.renderer.isDisposed) {
            this.renderer.gl.deleteTexture(entry.tex)
          }
        }
      } else if (!this.disposed && this.provider) {
        this.provider.recordAssetFailure(url, err)
      }
    } finally {
      this.fetchingTex.delete(texKey)
      this.inflightTex.delete(texKey)
    }
  }

  private resolveMesh(
    meshKey: string | null,
    priority: FetchPriority = 'high',
  ): D2rVfxGpuMesh | null {
    if (meshKey === null || meshKey.length === 0) return null
    const existing = this.meshes.get(meshKey)
    if (existing !== undefined && !existing.disposed) {
      existing.lastUsedFrame = this.frameCounter
      return existing
    }
    if (!this.provider || this.failedMeshes.has(meshKey)) return null
    if (this.inflightMeshes.has(meshKey)) {
      if (priority === 'high' && this.fetchingMeshes.has(meshKey)) {
        const found = this.provider.findMeshMeta(meshKey)
        if (found !== null) {
          if (this.provider.promoteFetch) {
            this.provider.promoteFetch(found.url)
          } else {
            void this.provider.fetchBytes(found.url, 'high').catch(() => {})
          }
        }
      }
      return null
    }
    const found = this.provider.findMeshMeta(meshKey)
    if (found === null) return null
    this.inflightMeshes.add(meshKey)
    void this.loadMeshAsync(meshKey, found.url, priority)
    return null
  }

  private async loadMeshAsync(
    meshKey: string,
    url: string,
    priority: FetchPriority = 'high',
  ): Promise<void> {
    try {
      if (!this.provider) return
      this.fetchingMeshes.add(meshKey)
      let bytes: Uint8Array
      try {
        bytes = await this.provider.fetchBytes(url, priority)
      } finally {
        this.fetchingMeshes.delete(meshKey)
      }
      if (this.disposed || this.renderer.isDisposed) return
      const parsed = parseVfxGlb(bytes)
      const gl = this.renderer.gl
      const vao = gl.createVertexArray()
      const posBuf = gl.createBuffer()
      const nrmBuf = gl.createBuffer()
      const uvBuf = gl.createBuffer()
      const idxBuf = gl.createBuffer()
      if (!vao || !posBuf || !nrmBuf || !uvBuf || !idxBuf) {
        if (vao) gl.deleteVertexArray(vao)
        if (posBuf) gl.deleteBuffer(posBuf)
        if (nrmBuf) gl.deleteBuffer(nrmBuf)
        if (uvBuf) gl.deleteBuffer(uvBuf)
        if (idxBuf) gl.deleteBuffer(idxBuf)
        return
      }
      let colorBuf: WebGLBuffer | null = null
      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
      gl.bufferData(gl.ARRAY_BUFFER, parsed.positions, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)

      gl.bindBuffer(gl.ARRAY_BUFFER, nrmBuf)
      gl.bufferData(gl.ARRAY_BUFFER, parsed.normals, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0)

      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf)
      gl.bufferData(gl.ARRAY_BUFFER, parsed.uvs, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(2)
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0)

      if (parsed.colors !== null) {
        colorBuf = gl.createBuffer()
        if (colorBuf) {
          gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf)
          gl.bufferData(gl.ARRAY_BUFFER, parsed.colors, gl.STATIC_DRAW)
          gl.enableVertexAttribArray(3)
          gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0)
        }
      } else {
        gl.disableVertexAttribArray(3)
        gl.vertexAttrib4f(3, 1, 1, 1, 1)
      }

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, parsed.indices, gl.STATIC_DRAW)
      gl.bindVertexArray(null)

      const vramBytes =
        parsed.positions.byteLength +
        parsed.normals.byteLength +
        parsed.uvs.byteLength +
        (parsed.colors ? parsed.colors.byteLength : 0) +
        parsed.indices.byteLength

      let minY = Number.POSITIVE_INFINITY
      let maxY = Number.NEGATIVE_INFINITY
      for (let vi = 1; vi < parsed.positions.length; vi += 3) {
        const y = parsed.positions[vi]!
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
      if (!Number.isFinite(minY)) minY = 0
      if (!Number.isFinite(maxY)) maxY = 0

      this.meshes.set(meshKey, {
        vao,
        posBuf,
        nrmBuf,
        uvBuf,
        colorBuf,
        idxBuf,
        indexCount: parsed.indexCount,
        indexType: parsed.isUint32Index ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        hasVertexColor: colorBuf !== null,
        vramBytes,
        minY,
        maxY,
        lastUsedFrame: this.frameCounter,
        disposed: false,
      })
    } catch (err) {
      if (!this.disposed && !(err instanceof CancelledLoadError)) {
        this.failedMeshes.add(meshKey)
        if (this.provider) {
          this.provider.recordAssetFailure(url, err)
        }
      }
    } finally {
      this.fetchingMeshes.delete(meshKey)
      this.inflightMeshes.delete(meshKey)
    }
  }

  private evictStaleGpuResources(): void {
    if (this.disposed || this.renderer.isDisposed || !this.gpuInitialized) return
    const gl = this.renderer.gl

    while (this.textures.size > MAX_GPU_TEXTURES) {
      let victimKey: string | null = null
      let victimEntry: GpuTexEntry | null = null
      let oldestFrame = Number.POSITIVE_INFINITY
      for (const [k, entry] of this.textures.entries()) {
        if (this.inflightTex.has(k)) continue
        if (this.frameCounter - entry.lastUsedFrame < GPU_LRU_IDLE_FRAMES) continue
        if (entry.lastUsedFrame < oldestFrame) {
          oldestFrame = entry.lastUsedFrame
          victimKey = k
          victimEntry = entry
        }
      }
      if (victimKey === null || victimEntry === null) break
      gl.deleteTexture(victimEntry.tex)
      this.textures.delete(victimKey)
    }

    while (this.meshes.size > MAX_GPU_MESHES) {
      let victimKey: string | null = null
      let victimMesh: D2rVfxGpuMesh | null = null
      let oldestFrame = Number.POSITIVE_INFINITY
      for (const [k, mesh] of this.meshes.entries()) {
        if (this.inflightMeshes.has(k)) continue
        if (this.frameCounter - mesh.lastUsedFrame < GPU_LRU_IDLE_FRAMES) continue
        if (mesh.lastUsedFrame < oldestFrame) {
          oldestFrame = mesh.lastUsedFrame
          victimKey = k
          victimMesh = mesh
        }
      }
      if (victimKey === null || victimMesh === null) break
      this.deleteMesh(victimMesh)
      this.meshes.delete(victimKey)
    }
  }

  beginFrame(): void {
    this.frameCounter += 1
    this.evictStaleGpuResources()
    this.lastFrameStats.externalPasses = 0
    this.lastFrameStats.groundDraws = 0
    this.lastFrameStats.airDraws = 0
    this.lastFrameStats.bloomActive = false
    this.groundItems.length = 0
    this.airItems.length = 0
    this.airCursor = 0
    this.airPassesUsed = 0
    this.bloom?.beginFrame()
  }

  stepAndCollectLights(
    entities: readonly D2rVfxSceneEntity[],
    nowMs: number,
    config: D2rVfxRuntimeConfig,
    camX = 0,
    camY = 0,
    isoOriginX = 0,
    isoOriginY = 0,
  ): readonly D2rVfxDynamicLight[] {
    if (this.disposed || !config.enabled) {
      this.lastFrameStats.activeInstances = 0
      this.lastFrameStats.activeParticles = 0
      this.lastFrameStats.activeLights = 0
      return []
    }
    this.lastBloomEnabled = config.bloomEnabled && config.qualityPreset !== '1x'
    this.world.setBudgets(config.qualityPreset === '1x' ? PKFX_BUDGET_1X : PKFX_BUDGET_2X)

    const resolveEffect = (pack: string, effectId: string): PkfxEffectDef | null =>
      this.provider ? this.provider.getEffectDef(pack, effectId) : null

    const view = computePkfxViewFrame(camX, camY)
    this.bridge.syncEntities(this.world, entities, nowMs, resolveEffect, view)

    let dt = 1 / 60
    if (this.lastStepMs >= 0 && nowMs >= this.lastStepMs) {
      dt = Math.min(0.1, (nowMs - this.lastStepMs) * 0.001)
    }
    this.lastStepMs = nowMs

    this.world.step(dt, view)
    this.world.collectRenderables(this.particlesScratch, this.lightsScratch)

    // Partition into ground pass and air pass (grouping ribbons by renderer + emitterId)
    this.groundItems.length = 0
    this.airItems.length = 0
    const ribbonGroups = new Map<PkfxRendererDecl, Map<number, PkfxRenderParticle[]>>()

    for (let i = 0; i < this.particlesScratch.length; i += 1) {
      const p = this.particlesScratch[i]!
      if (p.renderer.material === 'Diablo_Stencil_Mesh') continue
      if (p.renderer.type === 1) {
        let byEmitter = ribbonGroups.get(p.renderer)
        if (!byEmitter) {
          byEmitter = new Map<number, PkfxRenderParticle[]>()
          ribbonGroups.set(p.renderer, byEmitter)
        }
        let arr = byEmitter.get(p.ribbonEmitterId)
        if (!arr) {
          arr = []
          byEmitter.set(p.ribbonEmitterId, arr)
        }
        arr.push(p)
        continue
      }
      const proj = pkfxToWorldPx(p.x, p.y, p.z)
      const sortY = proj.groundY + p.renderer.props.cameraSortOffset * 8 + p.renderer.props.globalSortOverride * 100
      const item: DrawItem = { kind: 'particle', sortY, particle: p }
      if (isGroundParticle(p)) {
        this.groundItems.push(item)
      } else {
        this.airItems.push(item)
      }
    }

    for (const [ren, byEmitter] of ribbonGroups.entries()) {
      for (const arr of byEmitter.values()) {
        if (arr.length < 2) continue
        arr.sort((a, b) => a.ribbonSeq - b.ribbonSeq)
        // Split into contiguous chains on seq gaps, broken prev links, or large teleport jumps
        let segStart = 0
        for (let i = 1; i <= arr.length; i += 1) {
          let isBreak = i === arr.length
          if (!isBreak) {
            const cur = arr[i]!
            const prev = arr[i - 1]!
            const seqGap = cur.ribbonSeq - prev.ribbonSeq > 1
            const prevMismatch = cur.ribbonPrevSeq >= 0 && cur.ribbonPrevSeq !== prev.ribbonSeq
            const dx = cur.x - prev.x
            const dy = cur.y - prev.y
            const dz = cur.z - prev.z
            const jumped = dx * dx + dy * dy + dz * dz > MAX_RIBBON_JUMP_DIST_SQ
            isBreak = seqGap || prevMismatch || jumped
          }
          if (isBreak) {
            if (i - segStart >= 2) {
              const seg = arr.slice(segStart, i)
              const mid = seg[seg.length >> 1]!
              const proj = pkfxToWorldPx(mid.x, mid.y, mid.z)
              this.airItems.push({
                kind: 'ribbon',
                sortY: proj.groundY + ren.props.cameraSortOffset * 8,
                renderer: ren,
                ribbonVerts: seg,
              })
            }
            segStart = i
          }
        }
      }
    }

    const compareDrawItems = (a: DrawItem, b: DrawItem): number => {
      const dy = a.sortY - b.sortY
      if (Math.abs(dy) > 0.01) return dy
      const ra = a.kind === 'particle' ? a.particle!.renderer : a.renderer!
      const rb = b.kind === 'particle' ? b.particle!.renderer : b.renderer!
      const oa = resolveEffectiveTransparentType(ra) === 4 ? 0 : 1
      const ob = resolveEffectiveTransparentType(rb) === 4 ? 0 : 1
      return oa - ob
    }
    this.groundItems.sort(compareDrawItems)
    this.airItems.sort(compareDrawItems)
    this.airCursor = 0

    const dynLights = config.lightsEnabled
      ? this.bridge.convertLights(this.lightsScratch, isoOriginX, isoOriginY)
      : []

    this.lastFrameStats.activeInstances = this.world.instanceCount
    this.lastFrameStats.activeParticles = this.particlesScratch.length
    this.lastFrameStats.activeLights = dynLights.length
    return dynLights
  }

  drawGroundPass(
    camX: number,
    camY: number,
    _nowMs: number,
    qualityPreset: D2rVfxQualityPreset,
  ): void {
    if (this.groundItems.length === 0) return
    if (!this.ensureGpu()) return
    const useHdr = this.lastBloomEnabled && qualityPreset !== '1x' && (this.bloom?.isAvailable ?? false)
    this.lastFrameStats.externalPasses += 1
    this.renderer.runExternalPass((gl) => {
      const drawn = this.drawItemsRange(gl, this.groundItems, 0, this.groundItems.length, camX, camY, useHdr)
      this.lastFrameStats.groundDraws += drawn
    })
  }

  /** Draw pending air items whose `sortY <= maxSortY`, capping external passes per frame. */
  drawAirPassUpTo(
    camX: number,
    camY: number,
    maxSortY: number,
    qualityPreset: D2rVfxQualityPreset,
  ): void {
    if (this.airCursor >= this.airItems.length) return
    if (Number.isFinite(maxSortY)) {
      if (this.airPassesUsed >= MAX_AIR_EXTERNAL_PASSES - 1) return
      if (this.airItems[this.airCursor]!.sortY > maxSortY) return
    }
    let end = this.airCursor
    while (end < this.airItems.length && this.airItems[end]!.sortY <= maxSortY) {
      end += 1
    }
    if (end <= this.airCursor) return
    if (!this.ensureGpu()) return
    const start = this.airCursor
    this.airCursor = end
    this.airPassesUsed += 1
    this.lastFrameStats.externalPasses += 1
    const useHdr = this.lastBloomEnabled && qualityPreset !== '1x' && (this.bloom?.isAvailable ?? false)
    this.renderer.runExternalPass((gl) => {
      const drawn = this.drawItemsRange(gl, this.airItems, start, end, camX, camY, useHdr)
      this.lastFrameStats.airDraws += drawn
    })
  }

  drawAirPass(
    camX: number,
    camY: number,
    _nowMs: number,
    qualityPreset: D2rVfxQualityPreset,
  ): void {
    this.drawAirPassUpTo(camX, camY, Infinity, qualityPreset)
  }

  compositeBloom(qualityPreset: D2rVfxQualityPreset, bloomEnabled: boolean): void {
    if (!bloomEnabled || qualityPreset === '1x' || !this.bloom || !this.bloom.hasContent) return
    if (!this.ensureGpu()) return
    this.lastFrameStats.externalPasses += 1
    const bloom = this.bloom
    this.renderer.runExternalPass((gl) => {
      const mainFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
      const vp = gl.getParameter(gl.VIEWPORT) as Int32Array
      const ok = bloom.composite(mainFbo, vp[2] ?? 800, vp[3] ?? 600, 0.58)
      if (ok) {
        this.lastFrameStats.bloomActive = true
      }
    })
  }

  private drawItemsRange(
    gl: WebGL2RenderingContext,
    items: readonly DrawItem[],
    start: number,
    end: number,
    camX: number,
    camY: number,
    useHdr: boolean,
  ): number {
    const vp = this.renderer.getSceneViewportSize()
    const texelScale = this.renderer.getSceneTexelScale()
    const mainFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
    const glVp = gl.getParameter(gl.VIEWPORT) as Int32Array
    const mainW = glVp[2] ?? vp.width
    const mainH = glVp[3] ?? vp.height
    buildPkfxViewProjMatrix(camX, camY, vp.width, vp.height, texelScale, this.viewProj)

    gl.enable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    gl.disable(gl.CULL_FACE)

    let boundHdr = false
    let drawn = 0
    for (let i = start; i < end; i += 1) {
      const item = items[i]!
      const ren = item.kind === 'particle' ? item.particle!.renderer : item.renderer!
      const wantHdr = useHdr && isAdditiveRenderer(ren) && this.bloom !== null
      if (wantHdr && !boundHdr) {
        if (this.bloom!.bindHdrTarget(mainW, mainH)) {
          boundHdr = true
        }
      } else if (!wantHdr && boundHdr) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, mainFbo)
        gl.viewport(glVp[0] ?? 0, glVp[1] ?? 0, mainW, mainH)
        boundHdr = false
      }

      if (item.kind === 'particle') {
        if (this.drawSingleParticle(gl, item.particle!, boundHdr)) drawn += 1
      } else if (item.ribbonVerts && item.renderer) {
        if (this.drawRibbonChain(gl, item.renderer, item.ribbonVerts, boundHdr)) drawn += 1
      }
    }

    if (boundHdr) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, mainFbo)
      gl.viewport(glVp[0] ?? 0, glVp[1] ?? 0, mainW, mainH)
    }
    return drawn
  }

  private applyBlendState(gl: WebGL2RenderingContext, r: PkfxRendererDecl): void {
    const pr = r.props
    if (pr.multiplicative) {
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ZERO, gl.SRC_COLOR)
      return
    }
    const tt = resolveEffectiveTransparentType(r)
    if (tt === 4) {
      gl.disable(gl.BLEND)
      return
    }
    gl.enable(gl.BLEND)
    if (tt === 0 || tt === 1) {
      gl.blendFunc(gl.ONE, gl.ONE)
    } else if (tt === 2) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    } else {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    }
  }

  private bindMaterialTextures(gl: WebGL2RenderingContext, r: PkfxRendererDecl): void {
    const pr = r.props
    const isUber = isUberLikeMaterial(r.material)
    const isLiquid = r.material.startsWith('Diablo_Liquid')
    const bindSolid = (unit: number, tex: WebGLTexture | null): void => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
    }
    if (isUber) {
      this.bindResolvedTexture(gl, 0, pr.baseTex, pr.baseClamp, 'white')
      if ((pr.hasBlend || isLiquid) && pr.blendTex !== null) {
        this.bindResolvedTexture(gl, 1, pr.blendTex, pr.blendClamp, 'white')
      } else {
        bindSolid(1, this.whiteTex)
      }
      if (pr.hasBlendMask) this.bindResolvedTexture(gl, 2, pr.blendMaskTex, pr.blendMaskClamp, 'white')
      else bindSolid(2, this.whiteTex)
      if (pr.hasAlphaMask || pr.alphaMaskTex) this.bindResolvedTexture(gl, 3, pr.alphaMaskTex, pr.alphaMaskClamp, 'white')
      else bindSolid(3, this.whiteTex)
      if (pr.hasUvDistortion) {
        this.bindResolvedTexture(gl, 4, pr.blendDistortTex, false, 'flat')
        this.bindResolvedTexture(gl, 5, pr.maskDistortTex, false, 'flat')
      } else {
        bindSolid(4, this.flatDistortTex)
        bindSolid(5, this.flatDistortTex)
      }
      if (pr.hasAlphaRemap) this.bindResolvedTexture(gl, 6, pr.alphaRemapTex, pr.alphaRemapClamp, 'white')
      else bindSolid(6, this.whiteTex)
      if (pr.hasGradientRemap) this.bindResolvedTexture(gl, 7, pr.gradientRemapTex, true, 'white')
      else bindSolid(7, this.whiteTex)
      if (pr.hasFresnel && r.type === 2) {
        if (pr.fresnelTex !== null) this.bindResolvedTexture(gl, 8, pr.fresnelTex, true, 'white')
        else bindSolid(8, this.fresnelFallbackTex ?? this.whiteTex)
      } else {
        bindSolid(8, this.whiteTex)
      }
      if (pr.hasVertexDisplacement && r.type === 2) this.bindResolvedTexture(gl, 9, pr.dispTex, pr.dispClamp, 'flat')
      else bindSolid(9, this.flatDistortTex)
      bindSolid(10, this.blackTex)
    } else {
      this.bindResolvedTexture(gl, 0, pr.diffuseTex, r.material === 'Diablo_Decal', 'white')
      bindSolid(1, this.whiteTex)
      bindSolid(2, this.whiteTex)
      bindSolid(3, this.whiteTex)
      bindSolid(4, this.flatDistortTex)
      bindSolid(5, this.flatDistortTex)
      bindSolid(6, this.whiteTex)
      bindSolid(7, this.whiteTex)
      if (pr.hasFresnel && r.type === 2) {
        if (pr.fresnelTex !== null) this.bindResolvedTexture(gl, 8, pr.fresnelTex, true, 'white')
        else bindSolid(8, this.fresnelFallbackTex ?? this.whiteTex)
      } else {
        bindSolid(8, this.whiteTex)
      }
      bindSolid(9, this.flatDistortTex)
      if (pr.emissiveTex) this.bindResolvedTexture(gl, 10, pr.emissiveTex, true, 'black')
      else bindSolid(10, this.blackTex)
    }
  }

  private uploadParticleUniforms(
    gl: WebGL2RenderingContext,
    prog: ParticleProgram,
    p: PkfxRenderParticle,
    outputHdr: boolean,
    hasVertexColor: boolean,
  ): void {
    const r = p.renderer
    const pr = r.props
    const flags = buildRendererFlags(r, outputHdr, hasVertexColor)
    gl.uniformMatrix4fv(prog.uViewProj, false, this.viewProj)
    gl.uniform3f(prog.uCamFwd, CAM_FWD_X, CAM_FWD_Y, CAM_FWD_Z)
    gl.uniform1i(prog.uFlags, flags)
    gl.uniform4i(prog.uOps, pr.blendOp, pr.blendMaskOp, pr.alphaMaskOp, pr.fresnelBlendOp)
    gl.uniform1i(prog.uTransparentType, resolveEffectiveTransparentType(r))
    gl.uniform1f(prog.uSoftnessInv, 1 / Math.max(0.05, pr.softnessDistance))
    gl.uniform1f(prog.uOpaqueThreshold, pr.opaqueMaskThreshold)
    gl.uniform1f(prog.uLiquidThreshold, p.alphaThreshold)
    gl.uniform1f(prog.uBaseContrib, p.baseContrib)
    gl.uniform1f(prog.uBlendContrib, p.blendContrib)
    gl.uniform4f(prog.uBaseUvSO, p.baseUv0, p.baseUv1, p.baseUv2, p.baseUv3)
    gl.uniform4f(prog.uBlendUvSO, p.blendUv0, p.blendUv1, p.blendUv2, p.blendUv3)
    gl.uniform4f(prog.uBlendMaskUvSO, p.blendMaskUv0, p.blendMaskUv1, p.blendMaskUv2, p.blendMaskUv3)
    gl.uniform4f(prog.uAlphaMaskUvSO, p.alphaMaskUv0, p.alphaMaskUv1, p.alphaMaskUv2, p.alphaMaskUv3)
    gl.uniform2f(prog.uDistortStrength, p.blendDistortIntensity, p.maskDistortIntensity)
    gl.uniform4f(prog.uBlendDistortUvSO, p.blendDistortUv0, p.blendDistortUv1, p.blendDistortUv2, p.blendDistortUv3)
    gl.uniform4f(prog.uMaskDistortUvSO, p.maskDistortUv0, p.maskDistortUv1, p.maskDistortUv2, p.maskDistortUv3)
    gl.uniform2f(prog.uAlphaCursor, p.alphaCursorX, p.alphaCursorY)
    gl.uniform4f(prog.uDissolveUvSO, p.dissolveUv0, p.dissolveUv1, p.dissolveUv2, p.dissolveUv3)
    gl.uniform2f(prog.uGradCursor, p.gradCursorX, p.gradCursorY)
    gl.uniform1f(prog.uFresnelCursor, p.fresnelCursor)
    gl.uniform3f(prog.uAtlas, pr.atlasSubDiv[0], pr.atlasSubDiv[1], p.atlasTexId)
  }

  private drawSingleParticle(
    gl: WebGL2RenderingContext,
    p: PkfxRenderParticle,
    outputHdr: boolean,
  ): boolean {
    const r = p.renderer
    if (r.material === 'Diablo_Stencil_Mesh') return false
    const alpha = Math.max(0, Math.min(1, p.a * p.fade))
    const exp = computeExposure(p)

    if (r.type === 2) {
      const mesh = this.resolveMesh(r.props.meshKey)
      if (!mesh) return false
      // Subterranean stencil-portal pit interiors (local y <= 0, depth > 2 ft) and
      // below-ground debris/monoliths inside stencil-portal effects rely on 3D terrain
      // depth/stencil cutouts that do not exist over 2D isometric ground; skip them
      // while preserving above-ground fire/rocks.
      if (
        r.inStencilEffect === true &&
        (r.material === 'Diablo_Standard_Mesh' || r.material === 'Diablo_Default_Mesh') &&
        ((mesh.maxY <= 0.05 && mesh.minY < -2.0) ||
          p.y + mesh.maxY * Math.abs(p.scaleY) <= 0.25 ||
          p.y < -0.5)
      ) {
        return false
      }
      const prog = this.shaders?.getMesh()
      if (!prog) return false
      gl.useProgram(prog.program)
      this.applyBlendState(gl, r)
      gl.frontFace(gl.CCW)
      if (
        resolveEffectiveTransparentType(r) === 4 ||
        r.props.backfaceCulling ||
        (r.props.alphaOnly && r.props.alphaMaskTex === WHITE_TEX_KEY)
      ) {
        gl.enable(gl.CULL_FACE)
        gl.cullFace(gl.BACK)
      } else {
        gl.disable(gl.CULL_FACE)
      }
      this.bindMaterialTextures(gl, r)
      this.uploadParticleUniforms(gl, prog, p, outputHdr, mesh.hasVertexColor)
      buildTrsMatrix(p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw, p.scaleX, p.scaleY, p.scaleZ, this.modelMat)
      gl.uniformMatrix4fv(prog.uModel, false, this.modelMat)
      // Keep neutral dark fallback ONLY if a Diablo_Standard_Mesh model genuinely has no embedded diffuseTex.
      const isUntexturedStdMesh = r.material === 'Diablo_Standard_Mesh' && r.props.diffuseTex === null
      gl.uniform4f(
        prog.uColor,
        isUntexturedStdMesh ? p.r * 0.25 : p.r,
        isUntexturedStdMesh ? p.g * 0.25 : p.g,
        isUntexturedStdMesh ? p.b * 0.25 : p.b,
        alpha,
      )
      gl.uniform1f(prog.uExposure, exp)
      gl.uniform1f(prog.uDispDist, p.dispDist)
      gl.uniform4f(prog.uDispUvSO, p.dispUv0, p.dispUv1, p.dispUv2, p.dispUv3)
      gl.bindVertexArray(mesh.vao)
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, mesh.indexType, 0)
      gl.disable(gl.CULL_FACE)
      return true
    }

    // Billboard (type 0) or Decal (type 5 projected as flat XZ ground quad)
    if (!this.quadVao) return false
    const prog = this.shaders?.getBillboard()
    if (!prog) return false
    gl.useProgram(prog.program)
    this.applyBlendState(gl, r)
    gl.disable(gl.CULL_FACE)
    this.bindMaterialTextures(gl, r)
    this.uploadParticleUniforms(gl, prog, p, outputHdr, false)

    if (r.type === 5 && r.material === 'Diablo_Decal') {
      const weight = Number.isFinite(p.decalWeight) ? Math.max(0, Math.min(1, p.decalWeight)) : 1
      gl.uniform3f(prog.uCenter, p.x, 0.05, p.z)
      gl.uniform3f(prog.uRight, p.decalSizeX * 0.5, 0, 0)
      gl.uniform3f(prog.uUp, 0, 0, p.decalSizeZ * 0.5)
      gl.uniform4f(prog.uColor, p.r, p.g, p.b, alpha * weight)
    } else {
      computeBillboardAxes(p, this.axisR, this.axisU)
      gl.uniform3f(prog.uCenter, p.x, p.y, p.z)
      gl.uniform3f(prog.uRight, this.axisR[0]!, this.axisR[1]!, this.axisR[2]!)
      gl.uniform3f(prog.uUp, this.axisU[0]!, this.axisU[1]!, this.axisU[2]!)
      gl.uniform4f(prog.uColor, p.r, p.g, p.b, alpha)
    }
    gl.uniform1f(prog.uExposure, exp)
    gl.bindVertexArray(this.quadVao)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    return true
  }

  private drawRibbonChain(
    gl: WebGL2RenderingContext,
    r: PkfxRendererDecl,
    verts: readonly PkfxRenderParticle[],
    outputHdr: boolean,
  ): boolean {
    if (!this.ribbonVao || !this.ribbonVbo || verts.length < 2) return false
    const prog = this.shaders?.getRibbon()
    if (!prog) return false

    const vertCount = verts.length * 2
    const neededFloats = vertCount * RIBBON_FLOATS_PER_VERT
    if (neededFloats > this.ribbonData.length) {
      let next = this.ribbonCapVerts || INITIAL_RIBBON_VERTS
      while (next < vertCount) next *= 2
      this.ribbonData = new Float32Array(next * RIBBON_FLOATS_PER_VERT)
      this.ribbonCapVerts = next
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonVbo)
      gl.bufferData(gl.ARRAY_BUFFER, this.ribbonData.byteLength, gl.DYNAMIC_DRAW)
    }

    const mode = r.props.billboardingMode
    const hasCustomU = r.props.hasCustomTextureU
    const data = this.ribbonData
    const invN = 1 / Math.max(1, verts.length - 1)

    let lastTx = 1
    let lastTy = 0
    let lastTz = 0
    for (let i = 0; i < verts.length; i += 1) {
      const cur = verts[i]!
      const prev = verts[i > 0 ? i - 1 : i]!
      const next = verts[i + 1 < verts.length ? i + 1 : i]!
      let tx = next.x - prev.x
      let ty = next.y - prev.y
      let tz = next.z - prev.z
      let tl = Math.hypot(tx, ty, tz)
      if (tl <= 1e-5) {
        // Borrow tangent from nearest non-coincident neighbor so coincident vertices never fold
        for (let step = 1; step < verts.length && tl <= 1e-5; step += 1) {
          const a = verts[Math.max(0, i - step)]!
          const b = verts[Math.min(verts.length - 1, i + step)]!
          tx = b.x - a.x
          ty = b.y - a.y
          tz = b.z - a.z
          tl = Math.hypot(tx, ty, tz)
        }
      }
      if (tl > 1e-5) {
        tx /= tl; ty /= tl; tz /= tl
        lastTx = tx; lastTy = ty; lastTz = tz
      } else {
        tx = lastTx; ty = lastTy; tz = lastTz
      }

      let sx: number; let sy: number; let sz: number
      if (mode === 1) {
        // SideAxisAligned
        const al = Math.max(1e-5, Math.hypot(cur.axisX, cur.axisY, cur.axisZ))
        sx = cur.axisX / al; sy = cur.axisY / al; sz = cur.axisZ / al
      } else if (mode === 2) {
        // NormalAxisAligned: side = cross(normal, tangent)
        sx = cur.axisY * tz - cur.axisZ * ty
        sy = cur.axisZ * tx - cur.axisX * tz
        sz = cur.axisX * ty - cur.axisY * tx
        const sl = Math.max(1e-5, Math.hypot(sx, sy, sz))
        sx /= sl; sy /= sl; sz /= sl
      } else {
        // ViewposAligned: side = cross(CAM_FWD, tangent)
        sx = CAM_FWD_Y * tz - CAM_FWD_Z * ty
        sy = CAM_FWD_Z * tx - CAM_FWD_X * tz
        sz = CAM_FWD_X * ty - CAM_FWD_Y * tx
        const sl = Math.hypot(sx, sy, sz)
        if (sl > 1e-5) {
          sx /= sl; sy /= sl; sz /= sl
        } else {
          sx = CAM_SIDE_X; sy = CAM_SIDE_Y; sz = CAM_SIDE_Z
        }
      }

      // Preserve tapered zero-width endcaps (`size <= 0.002`) while preventing sub-pixel
      // ribbon dropout on fine electric arcs (Nova, Thunder Storm, Lightning) at 800x600..1068x600.
      const halfW = cur.size > 0.002 ? Math.max(cur.size, Math.min(cur.size * 2.5, 0.24)) : 0
      const u = hasCustomU ? cur.customTexU : i * invN
      const alpha = Math.max(0, Math.min(1, cur.a * cur.fade))
      const exp = computeExposure(cur)

      const o0 = i * 2 * RIBBON_FLOATS_PER_VERT
      data[o0] = cur.x - sx * halfW
      data[o0 + 1] = cur.y - sy * halfW
      data[o0 + 2] = cur.z - sz * halfW
      data[o0 + 3] = u
      data[o0 + 4] = 0
      data[o0 + 5] = cur.r
      data[o0 + 6] = cur.g
      data[o0 + 7] = cur.b
      data[o0 + 8] = alpha
      data[o0 + 9] = exp

      const o1 = o0 + RIBBON_FLOATS_PER_VERT
      data[o1] = cur.x + sx * halfW
      data[o1 + 1] = cur.y + sy * halfW
      data[o1 + 2] = cur.z + sz * halfW
      data[o1 + 3] = u
      data[o1 + 4] = 1
      data[o1 + 5] = cur.r
      data[o1 + 6] = cur.g
      data[o1 + 7] = cur.b
      data[o1 + 8] = alpha
      data[o1 + 9] = exp
    }

    gl.useProgram(prog.program)
    this.applyBlendState(gl, r)
    gl.disable(gl.CULL_FACE)
    this.bindMaterialTextures(gl, r)
    this.uploadParticleUniforms(gl, prog, verts[0]!, outputHdr, false)
    gl.bindVertexArray(this.ribbonVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonVbo)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, neededFloats))
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertCount)
    return true
  }

  deleteMesh(mesh: D2rVfxGpuMesh): void {
    if (mesh.disposed) return
    mesh.disposed = true
    if (this.renderer.isDisposed) return
    const gl = this.renderer.gl
    gl.deleteVertexArray(mesh.vao)
    gl.deleteBuffer(mesh.posBuf)
    gl.deleteBuffer(mesh.nrmBuf)
    gl.deleteBuffer(mesh.uvBuf)
    if (mesh.colorBuf !== null) {
      gl.deleteBuffer(mesh.colorBuf)
    }
    gl.deleteBuffer(mesh.idxBuf)
  }

  resetSimulation(): void {
    this.world.clear()
    this.bridge.clear()
    this.particlesScratch.length = 0
    this.lightsScratch.length = 0
    this.groundItems.length = 0
    this.airItems.length = 0
    this.airCursor = 0
    this.lastStepMs = -1
    this.lastFrameStats.activeInstances = 0
    this.lastFrameStats.activeParticles = 0
    this.lastFrameStats.activeLights = 0
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.resetSimulation()
    this.inflightTex.clear()
    this.fetchingTex.clear()
    this.inflightMeshes.clear()
    this.fetchingMeshes.clear()
    this.failedMeshes.clear()

    if (!this.renderer.isDisposed && this.renderer.gl) {
      const gl = this.renderer.gl
      for (const mesh of this.meshes.values()) {
        this.deleteMesh(mesh)
      }
      for (const entry of this.textures.values()) {
        gl.deleteTexture(entry.tex)
      }
      if (this.whiteTex) gl.deleteTexture(this.whiteTex)
      if (this.blackTex) gl.deleteTexture(this.blackTex)
      if (this.flatDistortTex) gl.deleteTexture(this.flatDistortTex)
      if (this.fresnelFallbackTex) gl.deleteTexture(this.fresnelFallbackTex)
      if (this.quadVao) gl.deleteVertexArray(this.quadVao)
      if (this.quadVbo) gl.deleteBuffer(this.quadVbo)
      if (this.ribbonVao) gl.deleteVertexArray(this.ribbonVao)
      if (this.ribbonVbo) gl.deleteBuffer(this.ribbonVbo)
      this.bloom?.dispose()
      this.shaders?.dispose()
    }
    this.meshes.clear()
    this.textures.clear()
    this.whiteTex = null
    this.blackTex = null
    this.flatDistortTex = null
    this.fresnelFallbackTex = null
    this.quadVao = null
    this.quadVbo = null
    this.ribbonVao = null
    this.ribbonVbo = null
    this.bloom = null
    this.shaders = null
    this.gpuInitialized = false
  }
}

interface RefCountedVfxRenderer {
  readonly instance: D2rVfxRenderer
  readonly owners: Set<string>
}

const RENDERER_POOL = new WeakMap<SpriteRenderer, RefCountedVfxRenderer>()

export function acquireD2rVfxRenderer(renderer: SpriteRenderer, ownerId: string): D2rVfxRenderer {
  let entry = RENDERER_POOL.get(renderer)
  if (entry === undefined || entry.instance.isDisposed) {
    entry = { instance: new D2rVfxRenderer(renderer), owners: new Set<string>() }
    RENDERER_POOL.set(renderer, entry)
  }
  entry.owners.add(ownerId)
  return entry.instance
}

export function releaseD2rVfxRenderer(renderer: SpriteRenderer, ownerId: string): void {
  const entry = RENDERER_POOL.get(renderer)
  if (entry === undefined) return
  entry.owners.delete(ownerId)
  if (entry.owners.size === 0) {
    entry.instance.dispose()
    RENDERER_POOL.delete(renderer)
  }
}
