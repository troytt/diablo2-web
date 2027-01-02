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

import type { D2rVfxQualityPreset, D2rVfxRuntimeConfig } from '../../../common/d2r-vfx/vfx-manifest.ts'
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
  type PkfxCullBounds,
  type PkfxWorldBudgets,
} from '../../../common/d2r-vfx/pkfx-runtime.ts'
import type { SpriteRenderer } from '../renderer.ts'
import { D2rVfxBridge } from './d2r-vfx-bridge.ts'
import {
  clearPendingTexUploads,
  evictStaleGpuResources,
  flushPendingTexUploads,
  resolveMesh,
  resolveTextureEntry,
} from './vfx-asset-cache.ts'
import {
  drawSingleBillboardOrDecal,
  flushBillboardBatch,
  packBillboardBatch,
  uploadBillboardStaging,
} from './vfx-billboard-batch.ts'
import { VfxBloomPass } from './vfx-bloom.ts'
import { PKFX_PX_PER_FOOT_HORIZ, PKFX_PX_PER_FOOT_Y, computePkfxViewFrame } from './vfx-camera.ts'
import {
  INITIAL_INST_ITEMS,
  INITIAL_MESH_INST_ITEMS,
  INITIAL_RIBBON_VERTS,
  INST_FLOATS_PER_ITEM,
  MAX_TEX_UNITS,
  MESH_EXTRA_UNIFORM_FLAGS,
  MESH_INST_FLOATS_PER_ITEM,
  RIBBON_FLOATS_PER_VERT,
  STAGED_CMD_BILLBOARD,
  STAGED_CMD_MESH,
  STAGED_CMD_RIBBON,
  STAGED_CMD_SINGLE,
  UNSKINNED_MULTI_POSE_MESH_KEYS,
  areBatchUniformsEqual,
  areMeshExtraUniformsEqual,
  buildRendererFlags,
  compareAirItems,
  compareGroundItems,
  compareRibbonSeq,
  computeExposure,
  computeSortBias,
  ensureGpu,
  ensureViewProj,
  getBlendBucket,
  getMaterialKey,
  isDecalParticle,
  isFlatGroundParticle,
  isFlatGroundRibbon,
  isStencilPortalInteriorMesh,
  orderDrawSlice,
  resetPassGlState,
  resolveEffectiveTransparentType,
  setCullState,
} from './vfx-gl-state.ts'
import {
  drawSingleMeshParticle,
  flushMeshBatch,
  packMeshBatch,
  shouldSkipSubterraneanMesh,
  uploadMeshStaging,
} from './vfx-mesh-draw.ts'
import type {
  D2rVfxAssetProvider,
  D2rVfxDynamicLight,
  D2rVfxFrameStats,
  D2rVfxGpuMesh,
  D2rVfxRendererContext,
  D2rVfxSceneEntity,
  DrawItem,
  FailedMeshRecord,
  GpuTexEntry,
  PendingTexUpload,
  RibbonPackResult,
  StagedDrawCmd,
  WebglBaseInstanceExt,
} from './vfx-renderer-context.ts'
import { flushRibbonBatch, packRibbonBatch, uploadRibbonStaging } from './vfx-ribbon-batch.ts'
import type { ParticleProgram, VfxShaderCache } from './vfx-shaders.ts'

export type {
  D2rVfxAssetProvider,
  D2rVfxDynamicLight,
  D2rVfxFrameStats,
  D2rVfxGpuMesh,
  D2rVfxSceneEntity,
} from './vfx-renderer-context.ts'
export { computeBillboardAxes } from './vfx-billboard-batch.ts'
export {
  GPU_LRU_IDLE_FRAMES,
  MAX_GPU_MESHES,
  MAX_GPU_TEXTURES,
  buildRendererFlags,
  getMaterialKey,
  isUberLikeMaterial,
  resolveEffectiveTransparentType,
} from './vfx-gl-state.ts'

const VFX_CULL_MIN_MARGIN_PX = 256
const VFX_EARLY_CULL_PAD_PX = 384
const MAX_RIBBON_JUMP_DIST_SQ = 25 * 25 // Break ribbon chains across teleport jumps (>25 ft)
const PRESERVES_FBO_OPTS = Object.freeze({ preservesFramebuffer: true })
const PKFX_BUDGET_LOW: PkfxWorldBudgets = Object.freeze({
  maxParticles: 1024,
  maxInstances: 128,
  maxLights: 4,
})

export class D2rVfxRenderer implements D2rVfxRendererContext {
  readonly renderer: SpriteRenderer
  private readonly world = new PkfxWorld(PKFX_BUDGET_2X)
  private readonly bridge = new D2rVfxBridge()
  /** @internal */ provider: D2rVfxAssetProvider | null = null
  /** @internal */ shaders: VfxShaderCache | null = null
  private bloom: VfxBloomPass | null = null
  /** @internal */ quadVao: WebGLVertexArrayObject | null = null
  /** @internal */ quadVbo: WebGLBuffer | null = null
  /** @internal */ instQuadVao: WebGLVertexArrayObject | null = null
  /** @internal */ instVbo: WebGLBuffer | null = null
  /** @internal */ instVaoBaseOffset = -1
  /** @internal */ instVboCapItems = 0
  /** @internal */ instVboItemOffset = 0
  /** @internal */ instData = new Float32Array(INITIAL_INST_ITEMS * INST_FLOATS_PER_ITEM)
  /** @internal */ meshInstVbo: WebGLBuffer | null = null
  /** @internal */ meshInstVboCapItems = 0
  /** @internal */ meshInstVboItemOffset = 0
  /** @internal */ meshInstData = new Float32Array(INITIAL_MESH_INST_ITEMS * MESH_INST_FLOATS_PER_ITEM)
  /** @internal */ canInstance = false
  /** @internal */ canInstanceMesh = false
  /** @internal */ baseInstanceExt: WebglBaseInstanceExt | null = null
  /** @internal */ ribbonVao: WebGLVertexArrayObject | null = null
  /** @internal */ ribbonVbo: WebGLBuffer | null = null
  /** @internal */ ribbonCapVerts = 0
  /** @internal */ ribbonVboCapVerts = 0
  /** @internal */ ribbonVboVertOffset = 0
  /** @internal */ ribbonData = new Float32Array(INITIAL_RIBBON_VERTS * RIBBON_FLOATS_PER_VERT)
  /** @internal */ readonly ribbonPackOut: RibbonPackResult = { verts: 0, chains: 0 }

  /** @internal */ readonly textures = new Map<string, GpuTexEntry>()
  /** @internal */ readonly pendingTexUploads: PendingTexUpload[] = []
  /** @internal */ pendingTexUploadHead = 0
  /** @internal */ texUploadsThisFrame = 0
  /** @internal */ readonly inflightTex = new Set<string>()
  /** @internal */ readonly fetchingTex = new Set<string>()
  /** @internal */ readonly meshes = new Map<string, D2rVfxGpuMesh>()
  /** @internal */ readonly inflightMeshes = new Set<string>()
  /** @internal */ readonly fetchingMeshes = new Set<string>()
  /** @internal */ readonly failedMeshes = new Map<string, FailedMeshRecord>()
  /** @internal */ whiteTex: WebGLTexture | null = null
  /** @internal */ blackTex: WebGLTexture | null = null
  /** @internal */ transparentTex: WebGLTexture | null = null
  /** @internal */ flatDistortTex: WebGLTexture | null = null
  /** @internal */ fresnelFallbackTex: WebGLTexture | null = null
  /** @internal */ gpuInitialized = false
  /** @internal */ disposed = false
  /** @internal */ frameCounter = 0

  private readonly particlesScratch: PkfxRenderParticle[] = []
  private readonly lightsScratch: PkfxLightOutput[] = []
  /** @internal */ readonly stencilMasksByInstance = new Map<number, PkfxRenderParticle[]>()
  private readonly stencilMaskArrPool: PkfxRenderParticle[][] = []
  private readonly ribbonGroups = new Map<PkfxRendererDecl, Map<number, PkfxRenderParticle[]>>()
  private readonly ribbonInnerMapPool: Map<number, PkfxRenderParticle[]>[] = []
  private readonly ribbonArrPool: PkfxRenderParticle[][] = []
  private readonly drawItemPool: DrawItem[] = []
  private drawItemCount = 0
  private readonly decalItems: DrawItem[] = []
  private readonly groundItems: DrawItem[] = []
  private readonly airItems: DrawItem[] = []
  private readonly opaqueBucket: DrawItem[] = []
  private readonly alphaBucket: DrawItem[] = []
  private readonly addBucket: DrawItem[] = []
  private readonly orderedScratch: DrawItem[] = []
  private readonly stagedCmds: StagedDrawCmd[] = []
  private stagedCmdCount = 0
  private readonly earlyCullBounds: { camX: number; camY: number; halfW: number; halfH: number } = {
    camX: 0,
    camY: 0,
    halfW: 0,
    halfH: 0,
  }
  /** @internal */ readonly maskMeshesScratch: D2rVfxGpuMesh[] = []
  private decalsDrawnThisFrame = false
  private airCursor = 0
  private lastStepMs = -1
  private graphicsQuality: 'high' | 'medium' | 'low' = 'high'
  private vfxBudgetOverride = Number.POSITIVE_INFINITY
  /** @internal */ readonly viewProj = new Float32Array(16)
  /** @internal */ viewProjGen = 0
  /** @internal */ lastVpCamX = Number.NaN
  /** @internal */ lastVpCamY = Number.NaN
  /** @internal */ lastVpW = -1
  /** @internal */ lastVpH = -1
  /** @internal */ lastVpScale = Number.NaN
  /** @internal */ readonly progVpGen = new WeakMap<ParticleProgram, number>()
  /** @internal */ readonly progMaterialKey = new WeakMap<ParticleProgram, number>()
  /** @internal */ passGen = 0
  /** @internal */ passTouchedTexMask = 0
  /** @internal */ texUnitBase = 0
  /** @internal */ glProgram: WebGLProgram | null = null
  /** @internal */ glVao: WebGLVertexArrayObject | null = null
  /** @internal */ glArrayBuffer: WebGLBuffer | null = null
  /** @internal */ glBlendKey = -1
  /** @internal */ glCullEnabled = -1
  /** @internal */ glFrontFace = -1
  /** @internal */ glActiveUnit = -1
  /** @internal */ readonly glBoundTextures: (WebGLTexture | null)[] = new Array<WebGLTexture | null>(MAX_TEX_UNITS).fill(null)
  /** @internal */ readonly glBoundTexGen = new Int32Array(MAX_TEX_UNITS)
  /** @internal */ readonly modelMat = new Float32Array(16)
  /** @internal */ readonly axisR = new Float32Array(3)
  /** @internal */ readonly axisU = new Float32Array(3)
  private readonly boundResolveEffect = (pack: string, effectId: string): PkfxEffectDef | null =>
    this.provider ? this.provider.getEffectDef(pack, effectId) : null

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

  get pendingAirCount(): number {
    return this.airItems.length - this.airCursor
  }

  get totalAirCount(): number {
    return this.airItems.length
  }

  /** Map host `GraphicsQuality` and optional `vfxBudget` into `auto` particle/instance budgets. */
  setGraphicsQuality(quality: 'high' | 'medium' | 'low', vfxBudget = Number.POSITIVE_INFINITY): void {
    this.graphicsQuality = quality
    this.vfxBudgetOverride = vfxBudget
  }

  private resolveBudgets(preset: D2rVfxQualityPreset): PkfxWorldBudgets {
    if (preset === '1x') return PKFX_BUDGET_1X
    if (preset === '2x') return PKFX_BUDGET_2X
    if (this.graphicsQuality === 'low' || this.vfxBudgetOverride <= 24) return PKFX_BUDGET_LOW
    if (this.graphicsQuality === 'medium' || Number.isFinite(this.vfxBudgetOverride)) return PKFX_BUDGET_1X
    return PKFX_BUDGET_2X
  }

  private ensureBloom(): VfxBloomPass | null {
    if (this.bloom === null && this.shaders !== null && !this.disposed && !this.renderer.isDisposed) {
      this.bloom = new VfxBloomPass(this.renderer.gl, this.shaders)
    }
    return this.bloom
  }

  private allocDrawItem(
    kind: 'particle' | 'ribbon',
    cellDepth: number,
    sortY: number,
    isGround: boolean,
    stencilPortal: boolean,
    particle: PkfxRenderParticle | undefined,
    renderer: PkfxRendererDecl | undefined,
    ribbonVerts: PkfxRenderParticle[] | undefined,
    ribbonStart: number,
    ribbonEnd: number,
  ): DrawItem {
    const ren = kind === 'particle' ? particle!.renderer : renderer!
    const kindOrder = kind === 'ribbon' ? 1 : ren.type === 2 ? 2 : 0
    const blendBucket = getBlendBucket(ren)
    let hasVertexColor = false
    if (ren.type === 2 && ren.props.meshKey !== null) {
      const m = this.meshes.get(ren.props.meshKey)
      if (m !== undefined && !m.disposed) hasVertexColor = m.hasVertexColor
    }
    const flags = buildRendererFlags(ren, false, hasVertexColor, isGround || (ren.type === 2 && ren.inStencilEffect === true))
    const materialKey = getMaterialKey(ren, flags)
    const idx = this.drawItemCount
    this.drawItemCount = idx + 1
    let item = this.drawItemPool[idx]
    if (item === undefined) {
      item = {
        kind,
        kindOrder,
        blendBucket,
        flags,
        materialKey,
        cellDepth,
        sortY,
        isGround,
        stencilPortal,
        particle,
        renderer,
        ribbonVerts,
        ribbonStart,
        ribbonEnd,
      }
      this.drawItemPool.push(item)
    } else {
      item.kind = kind
      item.kindOrder = kindOrder
      item.blendBucket = blendBucket
      item.flags = flags
      item.materialKey = materialKey
      item.cellDepth = cellDepth
      item.sortY = sortY
      item.isGround = isGround
      item.stencilPortal = stencilPortal
      item.particle = particle
      item.renderer = renderer
      item.ribbonVerts = ribbonVerts
      item.ribbonStart = ribbonStart
      item.ribbonEnd = ribbonEnd
    }
    return item
  }

  private clearStencilMasks(): void {
    for (const arr of this.stencilMasksByInstance.values()) {
      arr.length = 0
      this.stencilMaskArrPool.push(arr)
    }
    this.stencilMasksByInstance.clear()
  }

  private clearRibbonGroups(): void {
    for (const inner of this.ribbonGroups.values()) {
      for (const arr of inner.values()) {
        arr.length = 0
        this.ribbonArrPool.push(arr)
      }
      inner.clear()
      this.ribbonInnerMapPool.push(inner)
    }
    this.ribbonGroups.clear()
  }

  /** Non-blocking background preload of a pack's textures and meshes at low priority so live casts preempt prewarm. */
  prewarmAssets(texKeys: readonly string[], meshKeys: readonly string[]): void {
    if (!ensureGpu(this)) return
    this.shaders?.prewarmCorePrograms(this.canInstance, this.canInstanceMesh)
    for (let i = 0; i < texKeys.length; i += 1) {
      resolveTextureEntry(this, texKeys[i]!, false, 'low')
    }
    for (let i = 0; i < meshKeys.length; i += 1) {
      resolveMesh(this, meshKeys[i]!, 'low')
    }
  }

  beginFrame(): void {
    this.frameCounter += 1
    this.texUploadsThisFrame = 0
    evictStaleGpuResources(this)
    this.lastFrameStats.externalPasses = 0
    this.lastFrameStats.groundDraws = 0
    this.lastFrameStats.airDraws = 0
    this.lastFrameStats.bloomActive = false
    this.decalItems.length = 0
    this.groundItems.length = 0
    this.airItems.length = 0
    this.drawItemCount = 0
    this.clearStencilMasks()
    this.decalsDrawnThisFrame = false
    this.airCursor = 0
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
    flushPendingTexUploads(this, this.lastFrameStats.activeParticles < 120)
    this.world.setBudgets(this.resolveBudgets(config.qualityPreset))

    const view = computePkfxViewFrame(camX, camY)
    this.bridge.syncEntities(this.world, entities, nowMs, this.boundResolveEffect, view)

    let dt = 1 / 60
    if (this.lastStepMs >= 0 && nowMs >= this.lastStepMs) {
      dt = Math.min(0.1, (nowMs - this.lastStepMs) * 0.001)
    }
    this.lastStepMs = nowMs

    ensureViewProj(this, camX, camY)
    const vpW = this.lastVpW > 0 ? this.lastVpW : 800
    const vpH = this.lastVpH > 0 ? this.lastVpH : 600
    const cullMargin = Math.max(vpW * 0.25, vpH * 0.25, VFX_CULL_MIN_MARGIN_PX)
    const cullHalfW = vpW * 0.5 + cullMargin
    const cullHalfH = vpH * 0.5 + cullMargin
    const bounds = this.earlyCullBounds
    bounds.camX = camX
    bounds.camY = camY
    bounds.halfW = cullHalfW + VFX_EARLY_CULL_PAD_PX
    bounds.halfH = cullHalfH + VFX_EARLY_CULL_PAD_PX

    this.world.step(dt, view, bounds as PkfxCullBounds)
    const camPkfxX = camX * 0.0625 + camY * 0.125
    const camPkfxZ = camY * 0.125 - camX * 0.0625
    this.world.collectRenderablesPooled(
      this.particlesScratch,
      this.lightsScratch,
      camPkfxX,
      camPkfxZ,
      bounds as PkfxCullBounds,
    )

    // Partition into decal pass, ground pass, and depth-interleaved air pass
    this.decalItems.length = 0
    this.groundItems.length = 0
    this.airItems.length = 0
    this.drawItemCount = 0
    this.clearStencilMasks()
    this.clearRibbonGroups()
    const ribbonGroups = this.ribbonGroups
    let lastRibRen: PkfxRendererDecl | undefined
    let lastRibByEmitter: Map<number, PkfxRenderParticle[]> | undefined
    let lastRibEmitterId = 0
    let lastRibArr: PkfxRenderParticle[] | undefined

    for (let i = 0; i < this.particlesScratch.length; i += 1) {
      const p = this.particlesScratch[i]!
      const r = p.renderer
      if (r.material === 'Diablo_Stencil_Mesh') {
        const uid = p.instanceUid ?? 0
        let masks = this.stencilMasksByInstance.get(uid)
        if (!masks) {
          masks = this.stencilMaskArrPool.pop() ?? []
          this.stencilMasksByInstance.set(uid, masks)
        }
        masks.push(p)
        if (this.gpuInitialized && r.props.meshKey) {
          resolveMesh(this, r.props.meshKey)
        }
        continue
      }
      if (
        r.type === 2 &&
        r.props.meshKey !== null &&
        UNSKINNED_MULTI_POSE_MESH_KEYS.has(r.props.meshKey)
      ) {
        continue
      }
      if (r.type === 1) {
        const eid = p.ribbonEmitterId
        if (r === lastRibRen && eid === lastRibEmitterId && lastRibArr !== undefined) {
          lastRibArr.push(p)
          continue
        }
        let byEmitter = r === lastRibRen ? lastRibByEmitter : ribbonGroups.get(r)
        if (!byEmitter) {
          byEmitter = this.ribbonInnerMapPool.pop() ?? new Map<number, PkfxRenderParticle[]>()
          ribbonGroups.set(r, byEmitter)
        }
        let arr = byEmitter.get(eid)
        if (!arr) {
          arr = this.ribbonArrPool.pop() ?? []
          byEmitter.set(eid, arr)
        }
        arr.push(p)
        lastRibRen = r
        lastRibByEmitter = byEmitter
        lastRibEmitterId = eid
        lastRibArr = arr
        continue
      }
      const groundY = (p.x + p.z) * 4
      const worldX = (p.x - p.z) * 8
      const worldY = groundY - p.y * PKFX_PX_PER_FOOT_Y
      const isDecal = isDecalParticle(p)
      const bm = r.type === 0 ? r.props.billboardingMode : 0
      const streakPad =
        bm === 2 || bm === 3 || bm === 4
          ? Math.sqrt(p.axisX * p.axisX + p.axisY * p.axisY + p.axisZ * p.axisZ) * 0.5
          : 0
      const pad = isDecal
        ? Math.max(Math.abs(p.decalSizeX), Math.abs(p.decalSizeZ)) * PKFX_PX_PER_FOOT_HORIZ
        : (Math.abs(p.size) + streakPad) * PKFX_PX_PER_FOOT_HORIZ
      if (Math.abs(worldX - camX) > cullHalfW + pad || Math.abs(worldY - camY) > cullHalfH + pad) {
        continue
      }
      const wx = worldX - isoOriginX
      const wy = groundY - isoOriginY
      const subX = (wx * 0.0625 + wy * 0.125) * 0.5
      const subY = (wy * 0.125 - wx * 0.0625) * 0.5
      const cellDepth = Math.floor(subX / 5) + Math.floor(subY / 5)
      const sortY = groundY + computeSortBias(r)
      if (isDecal) {
        this.decalItems.push(this.allocDrawItem('particle', cellDepth, sortY, true, false, p, undefined, undefined, 0, 0))
      } else if (isStencilPortalInteriorMesh(p, this.meshes)) {
        this.groundItems.push(this.allocDrawItem('particle', cellDepth, sortY, true, true, p, undefined, undefined, 0, 0))
      } else if (isFlatGroundParticle(p, worldY, this.meshes)) {
        this.groundItems.push(this.allocDrawItem('particle', cellDepth, sortY, true, false, p, undefined, undefined, 0, 0))
      } else {
        this.airItems.push(this.allocDrawItem('particle', cellDepth, sortY, false, false, p, undefined, undefined, 0, 0))
      }
    }

    for (const [ren, byEmitter] of ribbonGroups.entries()) {
      const bias = computeSortBias(ren)
      for (const arr of byEmitter.values()) {
        if (arr.length < 2) continue
        let sorted = true
        for (let si = 1; si < arr.length; si += 1) {
          if (arr[si]!.ribbonSeq < arr[si - 1]!.ribbonSeq) {
            sorted = false
            break
          }
        }
        if (!sorted) arr.sort(compareRibbonSeq)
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
              let anyVisible = false
              for (let vi = segStart; vi < i; vi += 1) {
                const vpItem = arr[vi]!
                const gY = (vpItem.x + vpItem.z) * 4
                const wX = (vpItem.x - vpItem.z) * 8
                const wY = gY - vpItem.y * PKFX_PX_PER_FOOT_Y
                if (Math.abs(wX - camX) <= cullHalfW && Math.abs(wY - camY) <= cullHalfH) {
                  anyVisible = true
                  break
                }
              }
              if (anyVisible) {
                const mid = arr[(segStart + i) >> 1]!
                const groundY = (mid.x + mid.z) * 4
                const wx = (mid.x - mid.z) * 8 - isoOriginX
                const wy = groundY - isoOriginY
                const subX = (wx * 0.0625 + wy * 0.125) * 0.5
                const subY = (wy * 0.125 - wx * 0.0625) * 0.5
                const cellDepth = Math.floor(subX / 5) + Math.floor(subY / 5)
                const sortY = groundY + bias
                const isGround = isFlatGroundRibbon(arr, segStart, i)
                const item = this.allocDrawItem('ribbon', cellDepth, sortY, isGround, false, undefined, ren, arr, segStart, i)
                if (isGround) {
                  this.groundItems.push(item)
                } else {
                  this.airItems.push(item)
                }
              }
            }
            segStart = i
          }
        }
      }
    }

    if (this.decalItems.length > 1) this.decalItems.sort(compareGroundItems)
    if (this.groundItems.length > 1) this.groundItems.sort(compareGroundItems)
    if (this.airItems.length > 1) this.airItems.sort(compareAirItems)
    this.airCursor = 0

    const dynLights = config.lightsEnabled
      ? this.bridge.convertLights(this.lightsScratch, isoOriginX, isoOriginY)
      : []

    this.lastFrameStats.activeInstances = this.world.instanceCount
    this.lastFrameStats.activeParticles = this.particlesScratch.length
    this.lastFrameStats.activeLights = dynLights.length
    return dynLights
  }

  /** Draw ground decals (`Diablo_Decal`) after floors and before shadows/corpses. */
  drawDecalPass(
    camX: number,
    camY: number,
    _nowMs: number,
    _qualityPreset: D2rVfxQualityPreset,
  ): void {
    flushPendingTexUploads(this, this.decalItems.length + this.groundItems.length + this.airItems.length < 120)
    this.decalsDrawnThisFrame = true
    if (this.decalItems.length === 0) return
    if (!ensureGpu(this)) return
    this.lastFrameStats.externalPasses += 1
    this.renderer.runExternalPass((gl) => {
      const drawn = this.drawItemsRange(gl, this.decalItems, 0, this.decalItems.length, camX, camY, false)
      this.lastFrameStats.groundDraws += drawn
      return this.passTouchedTexMask
    }, PRESERVES_FBO_OPTS)
  }

  /** Draw floor-hugging VFX & ground auras (after shadows & draw-under, strictly below standing walls & units). */
  drawGroundPass(
    camX: number,
    camY: number,
    _nowMs: number,
    _qualityPreset: D2rVfxQualityPreset,
  ): void {
    flushPendingTexUploads(this, this.decalItems.length + this.groundItems.length + this.airItems.length < 120)
    const drawUndrawnDecals = !this.decalsDrawnThisFrame && this.decalItems.length > 0
    if (!drawUndrawnDecals && this.groundItems.length === 0) return
    if (!ensureGpu(this)) return
    this.lastFrameStats.externalPasses += 1
    this.renderer.runExternalPass((gl) => {
      let touchedMask = 0
      if (drawUndrawnDecals) {
        this.decalsDrawnThisFrame = true
        const drawnD = this.drawItemsRange(gl, this.decalItems, 0, this.decalItems.length, camX, camY, false)
        this.lastFrameStats.groundDraws += drawnD
        touchedMask = (touchedMask | this.passTouchedTexMask) >>> 0
      }
      if (this.groundItems.length > 0) {
        const drawnG = this.drawItemsRange(gl, this.groundItems, 0, this.groundItems.length, camX, camY, false)
        this.lastFrameStats.groundDraws += drawnG
        touchedMask = (touchedMask | this.passTouchedTexMask) >>> 0
      }
      return touchedMask
    }, PRESERVES_FBO_OPTS)
  }

  /**
   * Draw pending air items ordered before `(maxCellDepth, maxSortY)`.
   * When `maxCellDepth` is omitted, compares strictly by `sortY <= maxSortY` for standalone callers.
   * Zero `flush()` or `runExternalPass()` overhead when no pending items qualify.
   */
  drawAirPassUpTo(
    camX: number,
    camY: number,
    maxSortY: number,
    _qualityPreset: D2rVfxQualityPreset,
    maxCellDepth?: number,
    minSliceCount = 0,
  ): boolean {
    const items = this.airItems
    const total = items.length
    const start = this.airCursor
    if (start >= total) return false
    const useCellDepth = maxCellDepth !== undefined && Number.isFinite(maxCellDepth)
    const limitDepth = useCellDepth ? maxCellDepth : 0
    const unlimited = !Number.isFinite(maxSortY) && !useCellDepth
    if (!unlimited) {
      const first = items[start]!
      if (useCellDepth) {
        if (first.cellDepth > limitDepth || (first.cellDepth === limitDepth && first.sortY > maxSortY)) return false
      } else if (first.sortY > maxSortY) {
        return false
      }
    }
    let end = start + 1
    if (unlimited) {
      end = total
    } else if (useCellDepth) {
      while (end < total) {
        const it = items[end]!
        if (it.cellDepth > limitDepth || (it.cellDepth === limitDepth && it.sortY > maxSortY)) break
        end += 1
      }
    } else {
      while (end < total && items[end]!.sortY <= maxSortY) {
        end += 1
      }
    }
    if (minSliceCount > 0 && end - start < minSliceCount) return false
    if (!ensureGpu(this)) return false
    flushPendingTexUploads(this, this.decalItems.length + this.groundItems.length + total < 120)
    this.airCursor = end
    this.lastFrameStats.externalPasses += 1
    this.renderer.runExternalPass((gl) => {
      const drawn = this.drawItemsRange(gl, items, start, end, camX, camY, false)
      this.lastFrameStats.airDraws += drawn
      return this.passTouchedTexMask
    }, PRESERVES_FBO_OPTS)
    return true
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
    if (!ensureGpu(this)) return
    this.lastFrameStats.externalPasses += 1
    const bloom = this.bloom
    this.renderer.runExternalPass((gl) => {
      const mainFbo =
        typeof this.renderer.getCurrentFramebuffer === 'function'
          ? this.renderer.getCurrentFramebuffer()
          : (gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null)
      const vp =
        typeof this.renderer.getCurrentViewport === 'function'
          ? this.renderer.getCurrentViewport()
          : (gl.getParameter(gl.VIEWPORT) as Int32Array)
      const ok = bloom.composite(mainFbo, vp[2] ?? 800, vp[3] ?? 600, 0.58)
      if (ok) {
        this.lastFrameStats.bloomActive = true
      }
    })
  }

  private allocStagedCmd(): StagedDrawCmd {
    const idx = this.stagedCmdCount
    this.stagedCmdCount = idx + 1
    let cmd = this.stagedCmds[idx]
    if (cmd === undefined) {
      cmd = {
        kind: STAGED_CMD_SINGLE,
        stagingStart: 0,
        stagingCount: 0,
        logicalCount: 0,
        flags: 0,
        materialKey: 0,
        suppressSoft: false,
        renderer: undefined,
        firstParticle: undefined,
        mesh: undefined,
      }
      this.stagedCmds.push(cmd)
    }
    return cmd
  }

  private pushSingleCmd(p: PkfxRenderParticle, suppressSoft: boolean): void {
    const cmd = this.allocStagedCmd()
    cmd.kind = STAGED_CMD_SINGLE
    cmd.stagingStart = 0
    cmd.stagingCount = 1
    cmd.logicalCount = 1
    cmd.suppressSoft = suppressSoft
    cmd.firstParticle = p
    cmd.renderer = undefined
    cmd.mesh = undefined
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
    ensureViewProj(this, camX, camY)
    if (useHdr) {
      this.ensureBloom()
    }
    resetPassGlState(this)

    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    setCullState(this, gl, false)

    const reordered = orderDrawSlice(
      items, start, end, this.opaqueBucket, this.alphaBucket, this.addBucket, this.orderedScratch,
    )
    const slice = reordered ?? items
    const sliceStart = reordered !== null ? 0 : start
    const sliceEnd = reordered !== null ? reordered.length : end

    // Phase 1: pack all instanced billboards, instanced 3D meshes, and ribbons into staging buffers.
    let totalRibbonPts = 0
    for (let ri = sliceStart; ri < sliceEnd; ri += 1) {
      const rit = slice[ri]!
      if (rit.kind === 'ribbon') {
        totalRibbonPts += rit.ribbonEnd - rit.ribbonStart
      }
    }
    const ribbonStride = totalRibbonPts > 4800 ? 3 : totalRibbonPts > 2048 ? 2 : 1
    this.stagedCmdCount = 0
    let bbPacked = 0
    let meshPacked = 0
    let ribPacked = 0
    let i = sliceStart
    while (i < sliceEnd) {
      const item = slice[i]!
      const suppressSoft = item.isGround === true
      if (item.kind === 'particle') {
        const p = item.particle!
        const r = p.renderer
        if (this.canInstance && this.instQuadVao && (r.type === 0 || (r.type === 5 && r.material === 'Diablo_Decal'))) {
          const flags = useHdr ? buildRendererFlags(r, true, false, suppressSoft) : item.flags
          const matKey = useHdr ? getMaterialKey(r, flags) : item.materialKey
          let batchEnd = i + 1
          while (batchEnd < sliceEnd) {
            const nxt = slice[batchEnd]!
            if (nxt.kind !== 'particle' || nxt.isGround !== item.isGround) break
            const nKey = useHdr
              ? getMaterialKey(nxt.particle!.renderer, buildRendererFlags(nxt.particle!.renderer, true, false, suppressSoft))
              : nxt.materialKey
            if (nKey !== matKey) break
            batchEnd += 1
          }
          const count = packBillboardBatch(this, slice, i, batchEnd, bbPacked)
          if (count > 0) {
            const cmd = this.allocStagedCmd()
            cmd.kind = STAGED_CMD_BILLBOARD
            cmd.stagingStart = bbPacked
            cmd.stagingCount = count
            cmd.logicalCount = count
            cmd.flags = flags
            cmd.materialKey = matKey
            cmd.suppressSoft = suppressSoft
            cmd.renderer = r
            cmd.firstParticle = p
            cmd.mesh = undefined
            bbPacked += count
          }
          i = batchEnd
          continue
        }
        if (this.canInstanceMesh && this.meshInstVbo && r.type === 2) {
          const isStencilPit = item.stencilPortal || isStencilPortalInteriorMesh(p, this.meshes)
          const effTt = resolveEffectiveTransparentType(r)
          const negScale = p.scaleX * p.scaleY * p.scaleZ < 0
          if (!isStencilPit && effTt !== 4 && !negScale) {
            const mesh = resolveMesh(this, r.props.meshKey)
            if (mesh === null) {
              i += 1
              continue
            }
            if (shouldSkipSubterraneanMesh(p, r, mesh, false)) {
              i += 1
              continue
            }
            const mFlags = useHdr
              ? buildRendererFlags(r, true, mesh.hasVertexColor, suppressSoft || r.inStencilEffect === true)
              : item.flags
            const mKey = useHdr ? getMaterialKey(r, mFlags) : item.materialKey
            const checkExtra = (mFlags & MESH_EXTRA_UNIFORM_FLAGS) !== 0
            let batchEnd = i + 1
            while (batchEnd < sliceEnd) {
              const nxt = slice[batchEnd]!
              if (nxt.kind !== 'particle' || nxt.isGround !== item.isGround || nxt.stencilPortal) break
              const np = nxt.particle!
              const nr = np.renderer
              if (nr.type !== 2 || nr.props.meshKey !== r.props.meshKey) break
              if (np.scaleX * np.scaleY * np.scaleZ < 0 || resolveEffectiveTransparentType(nr) === 4) break
              if (isStencilPortalInteriorMesh(np, this.meshes)) break
              const nKey = useHdr
                ? getMaterialKey(nr, buildRendererFlags(nr, true, mesh.hasVertexColor, suppressSoft || nr.inStencilEffect === true))
                : nxt.materialKey
              if (nKey !== mKey) break
              if (checkExtra && !areMeshExtraUniformsEqual(p, np, mFlags)) break
              batchEnd += 1
            }
            const packed = packMeshBatch(this, slice, i, batchEnd, mesh, meshPacked, mFlags)
            if (packed > 0) {
              const cmd = this.allocStagedCmd()
              cmd.kind = STAGED_CMD_MESH
              cmd.stagingStart = meshPacked
              cmd.stagingCount = packed
              cmd.logicalCount = packed
              cmd.flags = mFlags
              cmd.materialKey = mKey
              cmd.suppressSoft = suppressSoft
              cmd.renderer = r
              cmd.firstParticle = p
              cmd.mesh = mesh
              meshPacked += packed
            }
            i = batchEnd
            continue
          }
        }
        this.pushSingleCmd(p, suppressSoft)
        i += 1
      } else if (item.ribbonVerts && item.renderer) {
        const r = item.renderer
        const firstVert = item.ribbonVerts[item.ribbonStart]!
        const flags = useHdr ? buildRendererFlags(r, true, false, suppressSoft) : item.flags
        const matKey = useHdr ? getMaterialKey(r, flags) : item.materialKey
        let batchEnd = i + 1
        while (batchEnd < sliceEnd) {
          const nxt = slice[batchEnd]!
          if (nxt.kind !== 'ribbon' || nxt.isGround !== item.isGround || !nxt.renderer || !nxt.ribbonVerts) break
          const nKey = useHdr
            ? getMaterialKey(nxt.renderer, buildRendererFlags(nxt.renderer, true, false, suppressSoft))
            : nxt.materialKey
          if (nKey !== matKey) break
          const nf = nxt.ribbonVerts[nxt.ribbonStart]
          if (!nf || !areBatchUniformsEqual(firstVert, nf, flags)) break
          batchEnd += 1
        }
        packRibbonBatch(this, slice, i, batchEnd, ribPacked, this.ribbonPackOut, ribbonStride)
        if (this.ribbonPackOut.chains > 0) {
          const cmd = this.allocStagedCmd()
          cmd.kind = STAGED_CMD_RIBBON
          cmd.stagingStart = ribPacked
          cmd.stagingCount = this.ribbonPackOut.verts
          cmd.logicalCount = this.ribbonPackOut.chains
          cmd.flags = flags
          cmd.materialKey = matKey
          cmd.suppressSoft = suppressSoft
          cmd.renderer = r
          cmd.firstParticle = firstVert
          cmd.mesh = undefined
          ribPacked += this.ribbonPackOut.verts
        }
        i = batchEnd
      } else {
        i += 1
      }
    }

    // Phase 2: at most one `gl.bufferSubData` per ring buffer type per pass.
    const bbRingBase = bbPacked > 0 ? uploadBillboardStaging(this, gl, bbPacked) : 0
    const meshRingBase = meshPacked > 0 ? uploadMeshStaging(this, gl, meshPacked) : 0
    const ribRingBase = ribPacked > 0 ? uploadRibbonStaging(this, gl, ribPacked) : 0

    // Phase 3: issue recorded draw commands in exact staged order.
    let drawn = 0
    for (let ci = 0; ci < this.stagedCmdCount; ci += 1) {
      const cmd = this.stagedCmds[ci]!
      if (cmd.kind === STAGED_CMD_BILLBOARD) {
        drawn += flushBillboardBatch(
          this, gl, bbRingBase + cmd.stagingStart, cmd.stagingCount,
          cmd.renderer!, cmd.flags, cmd.materialKey,
        )
      } else if (cmd.kind === STAGED_CMD_MESH) {
        drawn += flushMeshBatch(
          this, gl, cmd.mesh!, meshRingBase + cmd.stagingStart, cmd.stagingCount,
          cmd.renderer!, cmd.flags, cmd.materialKey, cmd.firstParticle!,
        )
      } else if (cmd.kind === STAGED_CMD_RIBBON) {
        drawn += flushRibbonBatch(
          this, gl, ribRingBase + cmd.stagingStart, cmd.stagingCount,
          cmd.renderer!, cmd.flags, cmd.materialKey, cmd.firstParticle!, cmd.logicalCount,
        )
      } else if (cmd.firstParticle !== undefined) {
        if (this.drawSingleParticle(gl, cmd.firstParticle, useHdr, cmd.suppressSoft)) drawn += 1
      }
      cmd.renderer = undefined
      cmd.firstParticle = undefined
      cmd.mesh = undefined
    }
    this.stagedCmdCount = 0
    if (reordered !== null) this.orderedScratch.length = 0
    return drawn
  }

  private drawSingleParticle(
    gl: WebGL2RenderingContext,
    p: PkfxRenderParticle,
    outputHdr: boolean,
    suppressSoftParticles = false,
  ): boolean {
    const r = p.renderer
    if (r.material === 'Diablo_Stencil_Mesh') return false
    const alpha = Math.max(0, Math.min(1, p.a * p.fade))
    const exp = computeExposure(p)
    if (r.type === 2) {
      return drawSingleMeshParticle(this, gl, p, r, outputHdr, suppressSoftParticles, alpha, exp)
    }
    return drawSingleBillboardOrDecal(this, gl, p, r, outputHdr, suppressSoftParticles, alpha, exp)
  }

  deleteMesh(mesh: D2rVfxGpuMesh): void {
    if (mesh.disposed) return
    mesh.disposed = true
    if (this.renderer.isDisposed) return
    const gl = this.renderer.gl
    gl.deleteVertexArray(mesh.vao)
    if (mesh.instVao !== null) {
      gl.deleteVertexArray(mesh.instVao)
      mesh.instVao = null
    }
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
    this.decalItems.length = 0
    this.groundItems.length = 0
    this.airItems.length = 0
    this.drawItemCount = 0
    this.clearStencilMasks()
    this.clearRibbonGroups()
    this.decalsDrawnThisFrame = false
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
    clearPendingTexUploads(this)
    this.opaqueBucket.length = 0
    this.alphaBucket.length = 0
    this.addBucket.length = 0
    this.orderedScratch.length = 0
    this.stagedCmds.length = 0
    this.stagedCmdCount = 0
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
      if (this.transparentTex) gl.deleteTexture(this.transparentTex)
      if (this.flatDistortTex) gl.deleteTexture(this.flatDistortTex)
      if (this.fresnelFallbackTex) gl.deleteTexture(this.fresnelFallbackTex)
      if (this.quadVao) gl.deleteVertexArray(this.quadVao)
      if (this.quadVbo) gl.deleteBuffer(this.quadVbo)
      if (this.instQuadVao) gl.deleteVertexArray(this.instQuadVao)
      if (this.instVbo) gl.deleteBuffer(this.instVbo)
      if (this.meshInstVbo) gl.deleteBuffer(this.meshInstVbo)
      if (this.ribbonVao) gl.deleteVertexArray(this.ribbonVao)
      if (this.ribbonVbo) gl.deleteBuffer(this.ribbonVbo)
      this.bloom?.dispose()
      this.shaders?.dispose()
    }
    this.meshes.clear()
    this.textures.clear()
    this.whiteTex = null
    this.blackTex = null
    this.transparentTex = null
    this.flatDistortTex = null
    this.fresnelFallbackTex = null
    this.quadVao = null
    this.quadVbo = null
    this.instQuadVao = null
    this.instVbo = null
    this.instVaoBaseOffset = -1
    this.meshInstVbo = null
    this.baseInstanceExt = null
    this.ribbonVao = null
    this.ribbonVbo = null
    this.bloom = null
    this.shaders = null
    this.texUnitBase = 0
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
