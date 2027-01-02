/**
 * Shared types and internal host context for {@link D2rVfxRenderer}.
 * Pure type-only leaf module with zero runtime imports.
 */
import type { D2rVfxMeshMeta, D2rVfxTextureMeta } from '../../../common/d2r-vfx/vfx-manifest.ts'
import type { PkfxEffectDef, PkfxRendererDecl, PkfxRenderParticle } from '../../../common/d2r-vfx/pkfx-types.ts'
import type { FetchPriority } from '../d2r-fetch-queue.ts'
import type { SpriteRenderer } from '../renderer.ts'
import type { D2rVfxBridgeEntity } from './d2r-vfx-bridge.ts'
import type { ParticleProgram, VfxShaderCache } from './vfx-shaders.ts'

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
  readonly ownerEntityKey?: string | undefined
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
  instVao: WebGLVertexArrayObject | null
  instVaoBaseOffset: number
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

export interface WebglBaseInstanceExt {
  drawArraysInstancedBaseInstanceWEBGL(
    mode: number,
    first: number,
    count: number,
    instanceCount: number,
    baseInstance: number,
  ): void
  drawElementsInstancedBaseVertexBaseInstanceWEBGL(
    mode: number,
    count: number,
    type: number,
    offset: number,
    instanceCount: number,
    baseVertex: number,
    baseInstance: number,
  ): void
}

export interface PendingTexUpload {
  readonly texKey: string
  readonly entry: GpuTexEntry
  readonly source: ImageBitmap | HTMLImageElement
  readonly shouldClose: boolean
  priority: 'high' | 'low'
}

export type StagedCmdKind = 0 | 1 | 2 | 3

export interface StagedDrawCmd {
  kind: StagedCmdKind
  stagingStart: number
  stagingCount: number
  logicalCount: number
  flags: number
  materialKey: number
  suppressSoft: boolean
  renderer: PkfxRendererDecl | undefined
  firstParticle: PkfxRenderParticle | undefined
  mesh: D2rVfxGpuMesh | undefined
}

export interface RibbonPackResult {
  verts: number
  chains: number
}

export interface D2rVfxAssetProvider {
  getEffectDef(pack: string, effectId: string): PkfxEffectDef | null
  findTextureMeta(texKey: string): { readonly url: string; readonly meta: D2rVfxTextureMeta } | null
  findMeshMeta(meshKey: string): { readonly url: string; readonly meta: D2rVfxMeshMeta } | null
  fetchBytes(url: string, priority?: FetchPriority): Promise<Uint8Array>
  promoteFetch?(url: string): void
  recordAssetFailure(key: string, err: unknown): void
}

export interface GpuTexEntry {
  readonly tex: WebGLTexture
  readonly isGradient: boolean
  clamp: boolean
  ready: boolean
  lastUsedFrame: number
}

export interface DrawItem {
  kind: 'particle' | 'ribbon'
  kindOrder: number
  blendBucket: number
  flags: number
  materialKey: number
  cellDepth: number
  sortY: number
  isGround: boolean
  stencilPortal: boolean
  particle: PkfxRenderParticle | undefined
  renderer: PkfxRendererDecl | undefined
  ribbonVerts: PkfxRenderParticle[] | undefined
  ribbonStart: number
  ribbonEnd: number
}

export interface FailedMeshRecord {
  attempts: number
  retryAfterMs: number
}

/**
 * Internal host interface satisfied directly by `D2rVfxRenderer` (`this`)
 * so extracted GL-state, asset-cache, and batch-draw helpers allocate zero wrappers.
 */
export interface D2rVfxRendererContext {
  readonly renderer: SpriteRenderer
  provider: D2rVfxAssetProvider | null
  shaders: VfxShaderCache | null
  quadVao: WebGLVertexArrayObject | null
  quadVbo: WebGLBuffer | null
  instQuadVao: WebGLVertexArrayObject | null
  instVbo: WebGLBuffer | null
  instVaoBaseOffset: number
  instVboCapItems: number
  instVboItemOffset: number
  instData: Float32Array
  meshInstVbo: WebGLBuffer | null
  meshInstVboCapItems: number
  meshInstVboItemOffset: number
  meshInstData: Float32Array
  canInstance: boolean
  canInstanceMesh: boolean
  baseInstanceExt: WebglBaseInstanceExt | null
  ribbonVao: WebGLVertexArrayObject | null
  ribbonVbo: WebGLBuffer | null
  ribbonCapVerts: number
  ribbonVboCapVerts: number
  ribbonVboVertOffset: number
  ribbonData: Float32Array
  readonly ribbonPackOut: RibbonPackResult
  readonly textures: Map<string, GpuTexEntry>
  readonly pendingTexUploads: PendingTexUpload[]
  pendingTexUploadHead: number
  texUploadsThisFrame: number
  readonly inflightTex: Set<string>
  readonly fetchingTex: Set<string>
  readonly meshes: Map<string, D2rVfxGpuMesh>
  readonly inflightMeshes: Set<string>
  readonly fetchingMeshes: Set<string>
  readonly failedMeshes: Map<string, FailedMeshRecord>
  whiteTex: WebGLTexture | null
  blackTex: WebGLTexture | null
  transparentTex: WebGLTexture | null
  flatDistortTex: WebGLTexture | null
  fresnelFallbackTex: WebGLTexture | null
  gpuInitialized: boolean
  disposed: boolean
  frameCounter: number
  readonly stencilMasksByInstance: Map<number, PkfxRenderParticle[]>
  readonly maskMeshesScratch: D2rVfxGpuMesh[]
  readonly viewProj: Float32Array
  viewProjGen: number
  lastVpCamX: number
  lastVpCamY: number
  lastVpW: number
  lastVpH: number
  lastVpScale: number
  readonly progVpGen: WeakMap<ParticleProgram, number>
  readonly progMaterialKey: WeakMap<ParticleProgram, number>
  passGen: number
  passTouchedTexMask: number
  texUnitBase: number
  glProgram: WebGLProgram | null
  glVao: WebGLVertexArrayObject | null
  glArrayBuffer: WebGLBuffer | null
  glBlendKey: number
  glCullEnabled: number
  glFrontFace: number
  glActiveUnit: number
  readonly glBoundTextures: (WebGLTexture | null)[]
  readonly glBoundTexGen: Int32Array
  readonly modelMat: Float32Array
  readonly axisR: Float32Array
  readonly axisU: Float32Array
  deleteMesh(mesh: D2rVfxGpuMesh): void
}
