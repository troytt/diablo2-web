/**
 * WebGL2 sprite renderer: one indexed quad batcher with per-quad tint that can
 * sample several atlas pages inside a single draw call.
 *
 * Diablo-style rendering is a flood of axis-aligned quads — floors, walls,
 * units, items — drawn in painter's order. So the renderer accumulates
 * world-space quads (position, source rectangle, tint) and submits them in as
 * few calls as it can. Depth ordering is the caller's job (draw order), not the
 * GPU's, which is how the original games did it and what keeps the batcher
 * trivial.
 *
 * Three properties keep the batch big and the CPU cost low:
 *
 * - **Multi-texture batching.** A Diablo level needs more tiles than one 2048²
 *   page holds, and painter's order interleaves those pages constantly: sorting
 *   by texture is not allowed, because that is exactly the order that makes the
 *   scene correct. Binding one texture per batch therefore used to split the
 *   frame into hundreds of draw calls (measured: up to 3077 on
 *   `act4/107-act-4-lava-1`). Instead every page in flight gets its own texture
 *   unit, the unit index rides along as a vertex attribute, and the fragment
 *   shader picks the sampler — so painter's order survives *and* the whole frame
 *   is usually one `drawElements`. Only when a batch needs more distinct pages
 *   than the hardware has units does it flush and start over.
 * - **Indexed geometry.** Four vertices per quad instead of six, with a static
 *   element buffer, so a third less vertex data crosses the bus per frame.
 * - **Zero-allocation vertex writes.** {@link SpriteRenderer.quad} writes the
 *   vertex floats straight out, unrolled. The earlier version built four
 *   throwaway arrays per quad, which at ~2800 quads a frame meant ~11k
 *   short-lived objects per frame handed to the GC.
 *
 * Tint is a vertex attribute rather than a uniform, so coloured geometry
 * (a floor rectangle, a wall) batches together with sprites instead of forcing
 * a flush per colour.
 */
import type { AtlasFrame, SpriteAtlas } from './atlas.ts'
import type { Pl2Transform } from '../../common/formats/pl2.ts'
import { PD2_D2GL_CONFIG, type D2GlGraphicsConfig } from '../../common/ui/pd2-d2gl.ts'
import type { UiDataMode } from '../../common/ui/pd2-sgd2freeres.ts'
import { D2GlPostProcessPass, supportsWebGl2PostProcessFbo } from './d2gl-postfx.ts'
import { onExtraColormapsChanged } from './colormap-rows.ts'
import {
  CONTRAST_DEFAULT_113C,
  GAMMA_DEFAULT_113C,
  normalizeContrast113c,
  normalizeGamma113c,
} from '../../common/gfx/gamma-contrast-113c.ts'
import {
  addAtlas as addAtlasImpl,
  addIndexedAtlas as addIndexedAtlasImpl,
  deleteAtlas as deleteAtlasImpl,
  getLightmapTexture as getLightmapTextureImpl,
  promoteSharedAtlasToDedicatedLinear,
  setAtlas as setAtlasImpl,
  setLighting as setLightingImpl,
  updateAtlas as updateAtlasImpl,
} from './atlas-manager.ts'
import { reuploadPaletteForColormaps, uploadPaletteInternal } from './palette-uploader.ts'
import type {
  AddAtlasOptions,
  AddIndexedAtlasOptions,
  AtlasHandle,
  BackingTextureState,
  Camera,
  DrawBlendMode,
  DrawOptions,
  ExternalPassOptions,
  LightingConfig,
  PaletteTransformInput,
  RendererOptions,
  SpriteRendererContext,
} from './renderer-context.ts'
import {
  beginFrame,
  drawSolidQuad as drawSolidQuadImpl,
  drawSolidRect,
  drawSprite,
  drawSpriteFast as drawSpriteFastImpl,
  drawSpriteQuad,
  endFrame,
  flushBatch,
  runExternalPass as runExternalPassImpl,
} from './renderer-draw.ts'
import {
  BYTES_PER_QUAD,
  FLOATS_PER_VERTEX,
  INITIAL_CAPACITY,
  INITIAL_PALETTE_ROWS,
  MAX_BATCH_TEXTURES,
  PALETTE_ROWS,
  RING_CAPACITY_QUADS,
  RendererError,
  VERTICES_PER_QUAD,
  applyGlBlendFunc,
  applyGpuBlendGroup,
  buildQuadIndices,
  createProgram,
  fragmentShaderSource,
  getGpuBlendGroup,
  initTextureParams,
  isAdditiveBlendMode,
  requireUniform,
  vertexShaderSource,
} from './renderer-shaders.ts'
import { clearAtlasPoolSet, createAtlasPoolSet } from './shelf-atlas-pool.ts'

export type {
  AddAtlasOptions,
  AddIndexedAtlasOptions,
  AtlasHandle,
  Camera,
  DrawBlendMode,
  DrawOptions,
  ExternalPassOptions,
  LightingConfig,
  PagedAtlasFrame,
  PaletteTransformInput,
  RendererOptions,
} from './renderer-context.ts'
export {
  FLOATS_PER_VERTEX,
  PALETTE_ROWS,
  RendererError,
  UNIT_BLEND_ADDITIVE,
  UNIT_LIGHT_PRELIT,
  UNIT_SOLID_WHITE,
  fragmentShaderSource,
  vertexShaderSource,
} from './renderer-shaders.ts'

/**
 * A quad batcher bound to one canvas.
 */
export class SpriteRenderer implements SpriteRendererContext {
  /** The target canvas. */
  readonly canvas: HTMLCanvasElement
  /** The WebGL2 context, exposed for the few callers that need raw access. */
  readonly gl: WebGL2RenderingContext
  /** Whether the fragment shader discards transparent fragments. */
  readonly alphaDiscard: boolean
  /** @internal */ readonly program: WebGLProgram
  /** @internal */ readonly vao: WebGLVertexArrayObject
  /** @internal */ readonly buffer: WebGLBuffer
  /** @internal */ readonly indexBuffer: WebGLBuffer
  /** @internal */ atlasTexture: WebGLTexture
  /** @internal */ paletteTexture: WebGLTexture
  /** @internal */ lightmapTexture: WebGLTexture | null = null
  /** The 1×1 white page used by `drawSolid`. */
  /** @internal */ readonly whiteAtlas: AtlasHandle
  /** The default page (what `setAtlas` uploads into). */
  /** @internal */ defaultAtlas: AtlasHandle
  /** @internal */ readonly uniformCamera: WebGLUniformLocation
  /** @internal */ readonly uniformViewport: WebGLUniformLocation
  /** @internal */ readonly uniformZoom: WebGLUniformLocation
  /** @internal */ readonly uniformTextures: WebGLUniformLocation
  /** @internal */ readonly uniformPalette: WebGLUniformLocation | null
  /** @internal */ readonly uniformLightmap: WebGLUniformLocation | null
  /** @internal */ readonly uniformSceneOrigin: WebGLUniformLocation | null
  /** @internal */ readonly uniformLightOrigin: WebGLUniformLocation | null
  /** @internal */ readonly uniformLightMode: WebGLUniformLocation | null
  /** @internal */ readonly uniformBlendMode: WebGLUniformLocation | null
  /** @internal */ vertices: Float32Array
  /** @internal */ indices: Uint32Array
  /** @internal */ vboCapacityQuads = RING_CAPACITY_QUADS
  /** @internal */ vboQuadOffset = 0
  /** @internal */ quadCount = 0
  /** @internal */ atlasWidth = 1
  /** @internal */ atlasHeight = 1
  /** @internal */ atlasStorageAllocated = false
  /** @internal */ paletteStorageAllocated = false
  /** @internal */ paletteRowsAllocated = 0
  /** Inputs of the last {@link setPalette}, replayed on context restore or gamma/contrast changes. */
  /** @internal */ lastPaletteRgb: Uint8Array | null = null
  /** @internal */ lastPaletteTransforms: PaletteTransformInput | undefined = undefined
  /** Decoded 768-byte base RGB palette from the last full {@link setPalette} upload. */
  /** @internal */ cachedBaseRgb: Uint8Array | null = null
  /** Cached gamma/contrast LUT ramp from the last full palette upload (`null` when neutral/disabled). */
  /** @internal */ cachedGammaRamp: Uint8Array | null = null
  /** Number of extra colormap rows currently uploaded into `paletteTexture`. */
  /** @internal */ uploadedExtraColormapCount = 0
  /** Reusable single-row RGBA8 staging buffer for incremental colormap row uploads. */
  /** @internal */ readonly paletteRowScratch = new Uint8Array(256 * 4)
  /** Cached `gl.MAX_TEXTURE_SIZE` queried once at construction. */
  /** @internal */ readonly maxTextureSize: number
  /** Shadowed WebGL2 state to eliminate redundant binds and sync `getParameter`/`isEnabled` calls. */
  /** @internal */ currentFramebuffer: WebGLFramebuffer | null = null
  /** @internal */ readonly currentViewport = new Int32Array(4)
  /** @internal */ scissorEnabled = false
  /** @internal */ boundProgram: WebGLProgram | null = null
  /** @internal */ boundVao: WebGLVertexArrayObject | null = null
  /** @internal */ boundArrayBuffer: WebGLBuffer | null = null
  /** @internal */ activeTextureUnit = 0
  /** @internal */ readonly boundTextures: (WebGLTexture | null)[]
  /** Bitmask of texture units (`0..31`) bound by this renderer since the last external-pass drain. */
  /** @internal */ spriteTouchedTexMask = 0xffffffff
  /** Cached scalar viewport dimensions updated by {@link resolveSceneViewport}. */
  /** @internal */ resolvedSceneViewportW = 800
  /** @internal */ resolvedSceneViewportH = 600
  /** When true, keep the offscreen D2GL FBO bound even on 1:1 passthrough frames (stencil apertures). */
  /** @internal */ sceneNeedsStencil = false
  /** @internal */ gamma113c: number | null = null
  /** @internal */ contrast113c: number = CONTRAST_DEFAULT_113C
  /** @internal */ readonly unsubscribeColormaps: () => void
  /** Cached uniform values to eliminate redundant uniform uploads across flushes. */
  /** @internal */ cachedCameraX = Number.NaN
  /** @internal */ cachedCameraY = Number.NaN
  /** @internal */ cachedViewportWidth = Number.NaN
  /** @internal */ cachedViewportHeight = Number.NaN
  /** @internal */ cachedZoom = Number.NaN
  /** @internal */ cachedSceneOriginX = Number.NaN
  /** @internal */ cachedSceneOriginY = Number.NaN
  /** @internal */ cachedOriginSubX = Number.NaN
  /** @internal */ cachedOriginSubY = Number.NaN
  /** @internal */ cachedLightMode = -1
  /** @internal */ cachedBlendMode = -1
  /** Texture units this context offers the batcher for atlases (reserving 1 unit for palette and 1 for lightmap). */
  /** @internal */ readonly maxBatchTextures: number
  /** Dedicated texture unit for the 256-color hardware palette texture. */
  /** @internal */ readonly paletteUnit: number
  /** Dedicated texture unit for the 48x48 dynamic lightmap texture. */
  /** @internal */ readonly lightmapUnit: number
  /** Backing textures bound to sticky texture units (`0..batchTextureCount-1` high-water mark) for the pending batch. */
  /** @internal */ readonly batchTextures: (WebGLTexture | null)[]
  /** Last batch generation that assigned each sticky texture unit (LRU eviction). */
  /** @internal */ readonly batchUnitGen: Uint32Array
  /** Monotonic batch generation counter (`>= 1`). */
  /** @internal */ batchGen = 1
  /** @internal */ batchTextureCount = 0
  /** @internal */ camera: Camera = { x: 0, y: 0, zoom: 1 }

  /** Lighting parameters. */
  /** @internal */ lightingEnabled = false
  /** @internal */ originSubX = 0
  /** @internal */ originSubY = 0
  /** @internal */ sceneOriginX = 0
  /** @internal */ sceneOriginY = 0
  /** Flat light of the sprites being queued (see {@link setUnitLight}); reset by {@link begin}. */
  /** @internal */ unitLightActive = false
  /** @internal */ unitLightR = 1
  /** @internal */ unitLightG = 1
  /** @internal */ unitLightB = 1

  /** `drawElements` calls issued since the last {@link begin}. */
  /** @internal */ frameDrawCalls = 0
  /** Quads submitted since the last {@link begin}. */
  /** @internal */ frameQuads = 0
  /** Current active blend mode. */
  /** @internal */ currentBlendMode: DrawBlendMode = 'normal'

  /** Active data/presentation mode (`'pd2'` by default, `'113c'` for vanilla 1.13c). */
  private dataMode: UiDataMode
  /** Whether D2GL post-processing is enabled when `dataMode === 'pd2'`. */
  private postProcessEnabled: boolean
  /** Current D2GL post-processing parameters (`d2gl.json`). */
  /** @internal */ postProcessConfig: D2GlGraphicsConfig
  /** Lazily allocated D2GL WebGL2 post-processing pass. */
  /** @internal */ postProcessPass: D2GlPostProcessPass | null = null
  /** Optional logical scene viewport dimensions (e.g. `1068x600`) when output canvas is scaled to HiDPI/CSS size. */
  private sceneViewportWidth = 0
  private sceneViewportHeight = 0

  /** All textures allocated and managed by this renderer. */
  /** @internal */ readonly allocatedTextures = new Set<WebGLTexture>()
  /** Live backing-texture batch-stamp records (cleared on `batchGen` wrap and dispose). */
  /** @internal */ readonly backingStates = new Set<BackingTextureState>()
  /** Shared backing-page pools (`4096²` R8 shelf, `2048²` RGBA8 shelf, `4096²` 2×2 tile quadrants). */
  /** @internal */ readonly atlasPools = createAtlasPoolSet()
  /** Monotonic allocation ID distinguishing reused sub-rect regions on the same backing texture. */
  /** @internal */ nextAtlasAllocId = 0
  /** Non-indexed RGBA textures currently configured with `GL_LINEAR` via `DrawOptions.floorFilter`. */
  /** @internal */ readonly linearFilteredTextures = new WeakSet<WebGLTexture>()
  /** True once any non-indexed RGBA texture has been switched to `GL_LINEAR` (guards alias handles). */
  /** @internal */ anyLinearFiltered = false
  /** Synthesized D2Win 0x6F8EF110 170% brighten shift (`[0x6F932738]`) for the active act palette. */
  /** @internal */ brightenShift170: Pl2Transform | null = null
  /** Synthesized D2Win 0x6F8EF1BA red-only shift (`[0x6F932938]`) for the active act palette. */
  /** @internal */ redOnlyShift: Pl2Transform | null = null
  /** Whether this renderer has been disposed. */
  /** @internal */ disposed = false
  /** Listener references for cleanup. */
  /** @internal */ readonly handleContextLost: (event: Event) => void
  /** @internal */ readonly handleContextRestored: () => void

  /**
   * @param canvas - the canvas to render into.
   * @param options - optional lifecycle hooks and configuration.
   */
  constructor(canvas: HTMLCanvasElement, options: RendererOptions = {}) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      depth: true,
      stencil: true,
    })
    if (gl === null) throw new RendererError('WebGL2 is not available in this browser')
    this.gl = gl
    this.alphaDiscard = options.alphaDiscard ?? false
    this.dataMode = options.dataMode ?? 'pd2'
    if (options.postProcess === false || options.postProcess === null) {
      this.postProcessEnabled = false
      this.postProcessConfig = { ...PD2_D2GL_CONFIG.graphics }
    } else if (options.postProcess === true || options.postProcess === undefined) {
      this.postProcessEnabled = this.dataMode === 'pd2'
      this.postProcessConfig = { ...PD2_D2GL_CONFIG.graphics }
    } else {
      this.postProcessEnabled = true
      this.postProcessConfig = { ...PD2_D2GL_CONFIG.graphics, ...options.postProcess }
    }

    const reportedMaxTex = typeof gl.getParameter === 'function'
      ? (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number | null)
      : null
    this.maxTextureSize = typeof reportedMaxTex === 'number' && reportedMaxTex > 0 ? reportedMaxTex : 4096

    const reportedUnits = typeof gl.getParameter === 'function'
      ? (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number | null)
      : null
    const availableUnits = typeof reportedUnits === 'number' && reportedUnits > 0 ? reportedUnits : MAX_BATCH_TEXTURES
    const clampedUnits = Math.max(3, Math.min(MAX_BATCH_TEXTURES, availableUnits))
    this.paletteUnit = clampedUnits - 1
    this.lightmapUnit = clampedUnits - 2
    this.maxBatchTextures = clampedUnits - 2
    this.batchTextures = new Array<WebGLTexture | null>(this.maxBatchTextures).fill(null)
    this.batchUnitGen = new Uint32Array(this.maxBatchTextures)
    this.boundTextures = new Array<WebGLTexture | null>(clampedUnits).fill(null)
    this.currentViewport[0] = 0
    this.currentViewport[1] = 0
    this.currentViewport[2] = gl.drawingBufferWidth ?? canvas.width ?? 800
    this.currentViewport[3] = gl.drawingBufferHeight ?? canvas.height ?? 600

    this.program = createProgram(
      gl,
      vertexShaderSource(),
      fragmentShaderSource(this.maxBatchTextures, { alphaDiscard: this.alphaDiscard }),
    )
    const vao = gl.createVertexArray()
    const buffer = gl.createBuffer()
    const indexBuffer = gl.createBuffer()
    const atlasTexture = gl.createTexture()
    const whiteTexture = gl.createTexture()
    const paletteTexture = gl.createTexture()
    if (
      vao === null ||
      buffer === null ||
      indexBuffer === null ||
      atlasTexture === null ||
      whiteTexture === null ||
      paletteTexture === null
    ) {
      throw new RendererError('WebGL2 resource allocation failed')
    }
    this.vao = vao
    this.buffer = buffer
    this.indexBuffer = indexBuffer
    this.atlasTexture = atlasTexture
    this.paletteTexture = paletteTexture
    this.allocatedTextures.add(atlasTexture)
    this.allocatedTextures.add(whiteTexture)
    this.allocatedTextures.add(paletteTexture)
    const atlasBacking: BackingTextureState = { batchGen: 0, batchUnit: 0, refCount: 1 }
    const whiteBacking: BackingTextureState = { batchGen: 0, batchUnit: 0, refCount: 1 }
    this.backingStates.add(atlasBacking)
    this.backingStates.add(whiteBacking)
    this.defaultAtlas = {
      texture: atlasTexture,
      width: 1,
      height: 1,
      indexed: false,
      offsetX: 0,
      offsetY: 0,
      invPageW: 1,
      invPageH: 1,
      backing: atlasBacking,
      poolSlot: undefined,
      allocId: ++this.nextAtlasAllocId,
      linearFiltered: false,
    }
    this.whiteAtlas = {
      texture: whiteTexture,
      width: 1,
      height: 1,
      indexed: false,
      offsetX: 0,
      offsetY: 0,
      invPageW: 1,
      invPageH: 1,
      backing: whiteBacking,
      poolSlot: undefined,
      allocId: ++this.nextAtlasAllocId,
      linearFiltered: false,
    }
    this.vertices = new Float32Array(INITIAL_CAPACITY * VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
    this.indices = buildQuadIndices(this.vboCapacityQuads)

    const attributePosition = typeof gl.getAttribLocation === 'function' ? gl.getAttribLocation(this.program, 'a_position') : 0
    const attributeUv = typeof gl.getAttribLocation === 'function' ? gl.getAttribLocation(this.program, 'a_uv') : 1
    const attributeTint = typeof gl.getAttribLocation === 'function' ? gl.getAttribLocation(this.program, 'a_tint') : 2
    const attributeUnit = typeof gl.getAttribLocation === 'function' ? gl.getAttribLocation(this.program, 'a_unit') : 3
    const attributePalette = typeof gl.getAttribLocation === 'function' ? gl.getAttribLocation(this.program, 'a_palette') : 4
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.vboCapacityQuads * BYTES_PER_QUAD, gl.DYNAMIC_DRAW)
    const stride = FLOATS_PER_VERTEX * 4
    gl.enableVertexAttribArray(attributePosition)
    gl.vertexAttribPointer(attributePosition, 2, gl.FLOAT, false, stride, 0)
    gl.enableVertexAttribArray(attributeUv)
    gl.vertexAttribPointer(attributeUv, 2, gl.FLOAT, false, stride, 8)
    gl.enableVertexAttribArray(attributeTint)
    gl.vertexAttribPointer(attributeTint, 4, gl.FLOAT, false, stride, 16)
    if (attributeUnit >= 0) {
      gl.enableVertexAttribArray(attributeUnit)
      gl.vertexAttribPointer(attributeUnit, 1, gl.FLOAT, false, stride, 32)
    }
    if (attributePalette >= 0) {
      gl.enableVertexAttribArray(attributePalette)
      gl.vertexAttribPointer(attributePalette, 1, gl.FLOAT, false, stride, 36)
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices, gl.STATIC_DRAW)
    gl.bindVertexArray(null)
    this.boundVao = null
    this.boundArrayBuffer = buffer

    this.uniformCamera = requireUniform(gl, this.program, 'u_camera')
    this.uniformViewport = requireUniform(gl, this.program, 'u_viewport')
    this.uniformZoom = requireUniform(gl, this.program, 'u_zoom')
    this.uniformTextures = requireUniform(gl, this.program, 'u_textures[0]')
    this.uniformPalette = gl.getUniformLocation(this.program, 'u_palette')
    this.uniformLightmap = gl.getUniformLocation(this.program, 'u_lightmap')
    this.uniformSceneOrigin = gl.getUniformLocation(this.program, 'u_sceneOrigin')
    this.uniformLightOrigin = gl.getUniformLocation(this.program, 'u_lightOrigin')
    this.uniformLightMode = gl.getUniformLocation(this.program, 'u_lightMode')
    this.uniformBlendMode = gl.getUniformLocation(this.program, 'u_blendMode')

    const samplerUnits = new Int32Array(this.maxBatchTextures)
    for (let unit = 0; unit < this.maxBatchTextures; unit += 1) samplerUnits[unit] = unit
    gl.useProgram(this.program)
    this.boundProgram = this.program
    if (typeof gl.uniform1iv === 'function') {
      gl.uniform1iv(this.uniformTextures, samplerUnits)
    }
    if (this.uniformPalette !== null) {
      gl.uniform1i(this.uniformPalette, this.paletteUnit)
    }
    if (this.uniformLightmap !== null) {
      gl.uniform1i(this.uniformLightmap, this.lightmapUnit)
    }

    for (const texture of [atlasTexture, whiteTexture, paletteTexture]) {
      initTextureParams(gl, texture)
    }
    this.boundTextures[0] = paletteTexture

    this.bindTextureOnCurrentUnit(whiteTexture)
    if (typeof gl.texStorage2D === 'function') {
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))
    }
    // Initialize default 256x5 greyscale palette (storage pre-allocated to 256x1024 RGBA8 when supported)
    const defaultPal = new Uint8Array(256 * 3)
    for (let i = 0; i < 256; i += 1) {
      defaultPal[i * 3] = i
      defaultPal[i * 3 + 1] = i
      defaultPal[i * 3 + 2] = i
    }
    uploadPaletteInternal(this, defaultPal, undefined, INITIAL_PALETTE_ROWS)
    this.unsubscribeColormaps = onExtraColormapsChanged(() => {
      reuploadPaletteForColormaps(this)
      this.markTexUnitTouched(this.activeTextureUnit)
    })
    gl.enable(gl.BLEND)
    applyGlBlendFunc(gl, gl.ONE ?? 1, gl.ONE_MINUS_SRC_ALPHA, gl.ONE ?? 1, gl.ONE_MINUS_SRC_ALPHA)
    if (typeof gl.disable === 'function') {
      gl.disable(gl.DEPTH_TEST)
    }

    this.handleContextLost = (event: Event): void => {
      event.preventDefault()
      console.warn('WebGL2 context lost')
      options.onContextLost?.(event)
    }
    this.handleContextRestored = (): void => {
      this.cachedCameraX = Number.NaN
      this.cachedCameraY = Number.NaN
      this.cachedViewportWidth = Number.NaN
      this.cachedViewportHeight = Number.NaN
      this.cachedZoom = Number.NaN
      this.atlasStorageAllocated = false
      this.paletteStorageAllocated = false
      this.paletteRowsAllocated = 0
      this.uploadedExtraColormapCount = 0
      this.vboQuadOffset = 0
      this.currentFramebuffer = null
      this.scissorEnabled = false
      clearAtlasPoolSet(this.atlasPools)
      this.backingStates.clear()
      this.invalidateGlBindings()
      this.postProcessPass?.resetContextState()
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
      gl.bufferData(gl.ARRAY_BUFFER, this.vboCapacityQuads * BYTES_PER_QUAD, gl.DYNAMIC_DRAW)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices, gl.STATIC_DRAW)
      this.boundArrayBuffer = this.buffer
      console.info('WebGL2 context restored')
      options.onContextRestored?.()
    }
    canvas.addEventListener?.('webglcontextlost', this.handleContextLost)
    canvas.addEventListener?.('webglcontextrestored', this.handleContextRestored)
  }

  /** Active data/presentation mode (`'pd2'` by default, `'113c'` for vanilla 1.13c). */
  getDataMode(): UiDataMode {
    return this.dataMode
  }

  /** Switch data/presentation mode (`'pd2'` enables D2GL post-processing by default; `'113c'` disables it). */
  setDataMode(mode: UiDataMode): void {
    this.dataMode = mode
  }

  /** Whether D2GL post-processing is enabled when `dataMode === 'pd2'`. */
  isPostProcessEnabled(): boolean {
    return this.postProcessEnabled
  }

  /** Enable or disable the D2GL post-processing pass. */
  setPostProcessEnabled(enabled: boolean): void {
    this.postProcessEnabled = enabled
  }

  /** Current D2GL post-processing configuration (`d2gl.json`). */
  getPostProcessConfig(): D2GlGraphicsConfig {
    return this.postProcessPass ? this.postProcessPass.getConfig() : { ...this.postProcessConfig }
  }

  /** Update D2GL post-processing parameters (`shader_preset`, `sharpen`, `lut`, etc.). */
  setPostProcessConfig(config: Partial<D2GlGraphicsConfig>): void {
    this.postProcessConfig = { ...this.postProcessConfig, ...config }
    this.postProcessPass?.setConfig(config)
  }

  /** Keep the offscreen D2GL FBO bound even on 1:1 passthrough frames when stencil apertures are used. */
  setSceneNeedsStencil(needed: boolean): void {
    this.sceneNeedsStencil = needed
  }

  /** Currently bound framebuffer as shadowed by this renderer (zero GL queries). */
  getCurrentFramebuffer(): WebGLFramebuffer | null {
    return this.currentFramebuffer
  }

  /** Currently active viewport `[x, y, width, height]` as shadowed by this renderer (zero GL queries). */
  getCurrentViewport(): Readonly<Int32Array> {
    return this.currentViewport
  }

  /** Update the shadowed `SCISSOR_TEST` state for callers that toggle scissor directly on `gl`. */
  setScissorEnabled(enabled: boolean): void {
    this.scissorEnabled = enabled
  }

  private markTexUnitTouched(unit: number): void {
    if (unit >= 0 && unit < 32) {
      this.spriteTouchedTexMask = (this.spriteTouchedTexMask | ((1 << unit) >>> 0)) >>> 0
    }
  }

  /** @internal */ invalidateGlBindings(touchedTexUnitMask?: number): void {
    this.boundProgram = null
    this.boundVao = null
    this.boundArrayBuffer = null
    if (touchedTexUnitMask === undefined) {
      this.activeTextureUnit = 0
      this.boundTextures.fill(null)
      this.spriteTouchedTexMask = 0xffffffff
      return
    }
    const mask = touchedTexUnitMask >>> 0
    if (mask === 0) return
    this.activeTextureUnit = 0
    const len = Math.min(this.boundTextures.length, 32)
    for (let u = 0; u < len; u += 1) {
      if (((mask >>> u) & 1) !== 0) {
        this.boundTextures[u] = null
      }
    }
    for (let u = 32; u < this.boundTextures.length; u += 1) {
      this.boundTextures[u] = null
    }
  }

  /** Return and reset the unsigned 32-bit bitmask of texture units (`0..31`) bound since the last call. */
  consumeTouchedTexUnitMask(): number {
    const mask = this.spriteTouchedTexMask >>> 0
    this.spriteTouchedTexMask = 0
    return mask
  }

  /** @internal */ clearBoundTexture(texture: WebGLTexture): void {
    for (let i = 0; i < this.boundTextures.length; i += 1) {
      if (this.boundTextures[i] === texture) {
        this.boundTextures[i] = null
      }
    }
  }

  /** @internal */ bindTextureOnCurrentUnit(texture: WebGLTexture): void {
    const unit = this.activeTextureUnit
    if (this.boundTextures[unit] === texture) return
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture)
    this.boundTextures[unit] = texture
    this.markTexUnitTouched(unit)
  }

  /** @internal */ bindTextureUnit(unit: number, texture: WebGLTexture): void {
    if (this.boundTextures[unit] === texture) return
    if (this.activeTextureUnit !== unit) {
      this.gl.activeTexture(this.gl.TEXTURE0 + unit)
      this.activeTextureUnit = unit
    }
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture)
    this.boundTextures[unit] = texture
    this.markTexUnitTouched(unit)
  }

  /** Upload the `1024x448` `lut.png` texture for the D2GL 3D LUT pass (`lut = 1..14`). */
  uploadLutTexture(
    source:
      | ImageBitmap
      | HTMLImageElement
      | HTMLCanvasElement
      | { readonly width: number; readonly height: number; readonly pixels: Uint8Array | Uint8ClampedArray },
  ): void {
    if (this.disposed) throw new RendererError('SpriteRenderer has already been disposed')
    this.ensurePostProcessPass().uploadLutTexture(source)
    this.invalidateGlBindings()
  }

  /** Number of D2GL post-processing fullscreen resolve passes executed so far. */
  get postProcessPassCount(): number {
    return this.postProcessPass?.passCount ?? 0
  }

  pixelScale = 1

  /** Device pixels covered by one scene pixel in the pass currently being drawn. */
  getSceneTexelScale(): number {
    const scale = this.camera.zoom * this.pixelScale
    return Number.isFinite(scale) && scale > 0 ? scale : 1
  }

  /**
   * Run a caller-owned WebGL pass (own program, framebuffer and state) in the middle of a frame.
   */
  runExternalPass(
    pass: (gl: WebGL2RenderingContext) => number | void,
    options?: ExternalPassOptions,
  ): void {
    runExternalPassImpl(this, pass, options)
  }

  /**
   * Configure the logical game viewport dimensions (e.g. `1068x600`) rendered into the offscreen scene FBO
   * before `D2GlPostProcessPass` upscales to the physical output canvas (`gl.drawingBufferWidth x Height`).
   * Pass `(0, 0)` to match the output canvas 1:1.
   */
  setSceneViewportSize(width: number, height: number): void {
    this.sceneViewportWidth = width > 0 ? Math.round(width) : 0
    this.sceneViewportHeight = height > 0 ? Math.round(height) : 0
  }

  /** @internal */ resolveSceneViewport(): void {
    const outW = this.gl.drawingBufferWidth ?? this.canvas.width ?? 800
    const outH = this.gl.drawingBufferHeight ?? this.canvas.height ?? 600
    if (this.sceneViewportWidth > 0 && this.sceneViewportHeight > 0 && this.isPostProcessActive()) {
      this.resolvedSceneViewportW = this.sceneViewportWidth
      this.resolvedSceneViewportH = this.sceneViewportHeight
    } else {
      this.resolvedSceneViewportW = outW
      this.resolvedSceneViewportH = outH
    }
  }

  /** Effective logical scene viewport dimensions (`u_viewport` and scene FBO size). */
  getSceneViewportSize(): { readonly width: number; readonly height: number } {
    this.resolveSceneViewport()
    return { width: this.resolvedSceneViewportW, height: this.resolvedSceneViewportH }
  }

  /** @internal */ isPostProcessActive(): boolean {
    return (
      !this.disposed &&
      this.dataMode === 'pd2' &&
      this.postProcessEnabled &&
      supportsWebGl2PostProcessFbo(this.gl)
    )
  }

  /** Pre-compile the D2GL post-process shader ahead of the first in-game frame. */
  prewarmPostProcess(): void {
    if (this.disposed || !supportsWebGl2PostProcessFbo(this.gl)) return
    if (this.ensurePostProcessPass().getProgram() !== null) return
    this.ensurePostProcessPass().prewarm()
    this.invalidateGlBindings()
  }

  /** @internal */ ensurePostProcessPass(): D2GlPostProcessPass {
    if (this.postProcessPass === null) {
      this.postProcessPass = new D2GlPostProcessPass(this.gl, this.postProcessConfig)
    }
    return this.postProcessPass
  }

  /** Whether this renderer and its GPU resources have been disposed. */
  get isDisposed(): boolean {
    return this.disposed
  }

  /** Number of live WebGL textures currently allocated and managed by this renderer. */
  get liveTextureCount(): number {
    return this.allocatedTextures.size
  }

  /**
   * Draw calls issued since the last {@link begin}.
   *
   * This is the real measured count, not an estimate: the HUD used to report a
   * hardcoded `1` while the frame was actually spending hundreds of calls, which
   * is precisely why the cost stayed invisible.
   */
  get drawCalls(): number {
    return this.frameDrawCalls
  }

  /** Quads submitted since the last {@link begin}. */
  get quadsSubmitted(): number {
    return this.frameQuads
  }

  /** Texture units this batcher can bind at once. */
  get textureUnits(): number {
    return this.maxBatchTextures
  }

  /** Current blending mode. */
  get blendMode(): DrawBlendMode {
    return this.currentBlendMode
  }

  /** Set the blend mode for subsequent quads, flushing only on GPU blend-group transitions. */
  setBlendMode(mode: DrawBlendMode): void {
    if (this.disposed) return
    if (this.currentBlendMode === mode) return
    const prevGroup = getGpuBlendGroup(this.currentBlendMode)
    const nextGroup = getGpuBlendGroup(mode)
    if (prevGroup === nextGroup) {
      this.currentBlendMode = mode
      return
    }
    this.flush()
    this.currentBlendMode = mode
    applyGpuBlendGroup(this.gl, nextGroup)
  }

  /** Upload an atlas, replacing the current one. */
  setAtlas(atlas: SpriteAtlas): AtlasHandle {
    const res = setAtlasImpl(this, atlas)
    this.markTexUnitTouched(this.activeTextureUnit)
    return res
  }

  /** Upload an extra atlas page and return a handle for it. */
  addAtlas(
    source: ImageBitmap | Uint8Array | Uint8ClampedArray | { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number },
    width?: number,
    height?: number,
    options?: AddAtlasOptions,
  ): AtlasHandle {
    const res = addAtlasImpl(this, source, width, height, options)
    this.markTexUnitTouched(this.activeTextureUnit)
    return res
  }

  /** Alias for {@link addAtlas} for creating/uploading an atlas page. */
  createAtlas(
    source: ImageBitmap | Uint8Array | Uint8ClampedArray | { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number },
    width?: number,
    height?: number,
    options?: AddAtlasOptions,
  ): AtlasHandle {
    const res = addAtlasImpl(this, source, width, height, options)
    this.markTexUnitTouched(this.activeTextureUnit)
    return res
  }

  /** Re-upload pixel data into an existing atlas handle's texture in place. */
  updateAtlas(
    handle: AtlasHandle,
    source: ImageBitmap | { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number },
  ): void {
    updateAtlasImpl(this, handle, source)
    this.markTexUnitTouched(this.activeTextureUnit)
  }

  /** Upload a raw 8-bit palette-indexed (`gl.R8`) atlas texture. */
  addIndexedAtlas(indices: Uint8Array, width: number, height: number, options?: AddIndexedAtlasOptions): AtlasHandle {
    const res = addIndexedAtlasImpl(this, indices, width, height, options)
    this.markTexUnitTouched(this.activeTextureUnit)
    return res
  }

  /** Upload the 256-colour Act palette and precompute hardware status/variation tint rows (0..16). */
  setPalette(rgb: Uint8Array, transforms?: PaletteTransformInput): void {
    this.lastPaletteRgb = rgb
    this.lastPaletteTransforms = transforms
    uploadPaletteInternal(this, rgb, transforms, PALETTE_ROWS)
  }

  /**
   * Synthesized per-act 170% brighten palette shift (`D2Win.dll` `0x6F8EF110..0x6F8EF1B4`, `[0x6F932738]`).
   */
  getBrightenShift170(): Pl2Transform | null {
    return this.brightenShift170
  }

  /**
   * Synthesized per-act red-only channel shift (`D2Win.dll` `0x6F8EF1BA..0x6F8EF1D8`, `[0x6F932938]`).
   */
  getRedOnlyShift(): Pl2Transform | null {
    return this.redOnlyShift
  }

  /** Configure the 1.13c Gamma and Contrast ramp; pass `null` for `gamma` to disable remapping. */
  setGammaContrast(gamma: number | null, contrast: number = this.contrast113c): void {
    const nextGamma = gamma === null ? null : normalizeGamma113c(gamma)
    const nextContrast = normalizeContrast113c(contrast)
    if (this.gamma113c === nextGamma && this.contrast113c === nextContrast) return
    this.gamma113c = nextGamma
    this.contrast113c = nextContrast
    if (!this.disposed && this.lastPaletteRgb !== null) {
      uploadPaletteInternal(this, this.lastPaletteRgb, this.lastPaletteTransforms, PALETTE_ROWS)
    }
  }

  /** Current 1.13c Gamma and Contrast settings on this renderer. */
  getGammaContrast(): { readonly gamma: number; readonly contrast: number; readonly active: boolean } {
    return {
      gamma: this.gamma113c ?? GAMMA_DEFAULT_113C,
      contrast: this.contrast113c,
      active: this.gamma113c !== null,
    }
  }

  /** @internal */ getLightmapTexture(): WebGLTexture {
    const wasNull = this.lightmapTexture === null
    const tex = getLightmapTextureImpl(this)
    if (wasNull) this.markTexUnitTouched(this.activeTextureUnit)
    return tex
  }

  /** Configure dynamic scene lighting: the 1.13c light grid texture and its origin. */
  setLighting(config: LightingConfig | null): void {
    setLightingImpl(this, config)
  }

  /**
   * Flat light for the sprites queued next, or `null` to return to per-fragment grid sampling. 1.13c lights each
   * unit with ONE grid value (D2Client 0x6fb4f120 / 0x6fb4f2b0: `GetLightAt` of the unit's cell, packed and passed
   * to the unit blitter), so while lighting is enabled every non-additive `draw` / `drawQuad` multiplies its tint
   * by `rgb` (0..1, i.e. T[I][C] / 255) and skips the lightmap sample. Additive draws stay unlit, as before.
   * Reset by {@link begin}.
   */
  setUnitLight(rgb: readonly [number, number, number] | null): void {
    if (rgb === null) {
      this.unitLightActive = false
      return
    }
    const r = rgb[0]
    const g = rgb[1]
    const b = rgb[2]
    if (!Number.isFinite(r) || r < 0 || r > 1) throw new RendererError(`unit light channel must be 0..1, got ${String(r)}`)
    if (!Number.isFinite(g) || g < 0 || g > 1) throw new RendererError(`unit light channel must be 0..1, got ${String(g)}`)
    if (!Number.isFinite(b) || b < 0 || b > 1) throw new RendererError(`unit light channel must be 0..1, got ${String(b)}`)
    this.unitLightActive = true
    this.unitLightR = r
    this.unitLightG = g
    this.unitLightB = b
  }

  /** @internal */ unitLightApplies(blendMode: DrawBlendMode): boolean {
    return (
      this.unitLightActive &&
      this.lightingEnabled &&
      !isAdditiveBlendMode(blendMode) &&
      getGpuBlendGroup(blendMode) === 0
    )
  }

  /** Release an atlas texture handle and free its GPU memory. */
  deleteAtlas(handle: AtlasHandle | number | null | undefined): boolean {
    return deleteAtlasImpl(this, handle)
  }

  /** The page `setAtlas` uploaded into, for callers that draw with handles. */
  get defaultAtlasHandle(): AtlasHandle {
    return this.defaultAtlas
  }

  /** Start a frame: clear, and record the camera. */
  begin(
    camera: Camera | number,
    clearOrY?: readonly [number, number, number] | number,
    clearFallback?: readonly [number, number, number],
  ): void {
    beginFrame(this, camera, clearOrY, clearFallback)
  }

  /** Finish a frame by flushing all pending quads and resolving any active D2GL post-processing pass. */
  end(): void {
    endFrame(this)
  }

  /** Queue one atlas sprite. */
  draw(frame: AtlasFrame, x: number, y: number, options?: DrawOptions): void {
    drawSprite(this, frame, x, y, options)
  }

  /** Monomorphic fast path for axis-aligned unflipped sprites passed as flat scalars. */
  drawSpriteFast(
    page: AtlasHandle,
    fx: number,
    fy: number,
    fw: number,
    fh: number,
    x: number,
    y: number,
    drawW: number,
    drawH: number,
    r: number,
    g: number,
    b: number,
    a: number,
    blendMode: DrawBlendMode,
    paletteRow: number,
  ): void {
    drawSpriteFastImpl(this, page, fx, fy, fw, fh, x, y, drawW, drawH, r, g, b, a, blendMode, paletteRow)
  }

  /** Queue one arbitrarily projected atlas quad with four explicit corners. */
  drawQuad(
    frame: AtlasFrame,
    x0: number, y0: number,
    x1: number, y1: number,
    x2: number, y2: number,
    x3: number, y3: number,
    options?: DrawOptions,
  ): void {
    drawSpriteQuad(this, frame, x0, y0, x1, y1, x2, y2, x3, y3, options)
  }

  /** Queue one solid-colour rectangle. */
  drawSolid(
    x: number,
    y: number,
    width: number,
    height: number,
    color: readonly [number, number, number, number],
    options?: { readonly blendMode?: DrawBlendMode },
  ): void {
    drawSolidRect(this, x, y, width, height, color, options)
  }

  /** Queue one arbitrarily projected solid color quad with four explicit corners. */
  drawSolidQuad(
    x0: number, y0: number,
    x1: number, y1: number,
    x2: number, y2: number,
    x3: number, y3: number,
    color: readonly [number, number, number, number],
    options?: { readonly blendMode?: DrawBlendMode },
  ): void {
    drawSolidQuadImpl(this, x0, y0, x1, y1, x2, y2, x3, y3, color, options)
  }

  /**
   * Find the texture unit a page is bound to for the pending batch, binding it
   * to a free unit if this is its first quad.
   *
   * @param page - the atlas page the caller wants to sample.
   * @returns the texture unit index to write into the vertices.
   */
  /** @internal */ applyAtlasFilter(page: AtlasHandle, floorFilter: boolean | undefined): void {
    if (page.indexed === true || page.texture === null) return
    const wantLinear = floorFilter === true
    if (
      (wantLinear ? page.linearFiltered === true : !page.linearFiltered) &&
      (!this.anyLinearFiltered || page.linearFiltered !== undefined)
    ) {
      return
    }
    if (wantLinear && page.poolSlot !== undefined) {
      if (!promoteSharedAtlasToDedicatedLinear(this, page)) {
        page.linearFiltered = false
      }
      return
    }
    const currentlyLinear = this.linearFilteredTextures.has(page.texture)
    if (wantLinear === currentlyLinear) {
      page.linearFiltered = currentlyLinear
      return
    }
    this.flush()
    const filterMode = wantLinear ? this.gl.LINEAR : this.gl.NEAREST
    this.bindTextureOnCurrentUnit(page.texture)
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, filterMode)
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, filterMode)
    if (wantLinear) {
      this.linearFilteredTextures.add(page.texture)
      this.anyLinearFiltered = true
    } else {
      this.linearFilteredTextures.delete(page.texture)
    }
    page.linearFiltered = wantLinear
  }

  /** Submit every queued quad. */
  flush(): void {
    flushBatch(this)
  }

  /**
   * Destroy all WebGL2 GPU resources (textures, VAO, VBO, program) and detach event listeners.
   */
  dispose(): void {
    this.unsubscribeColormaps()
    if (this.disposed) return
    this.disposed = true

    this.cachedCameraX = Number.NaN
    this.cachedCameraY = Number.NaN
    this.cachedViewportWidth = Number.NaN
    this.cachedViewportHeight = Number.NaN
    this.cachedZoom = Number.NaN
    this.cachedSceneOriginX = Number.NaN
    this.cachedSceneOriginY = Number.NaN
    this.cachedOriginSubX = Number.NaN
    this.cachedOriginSubY = Number.NaN
    this.cachedLightMode = -1
    this.cachedBlendMode = -1
    this.atlasStorageAllocated = false
    this.paletteStorageAllocated = false
    this.lightmapTexture = null

    this.canvas.removeEventListener?.('webglcontextlost', this.handleContextLost)
    this.canvas.removeEventListener?.('webglcontextrestored', this.handleContextRestored)

    const gl = this.gl
    this.postProcessPass?.dispose()
    this.postProcessPass = null
    const contextLost = typeof gl.isContextLost === 'function' ? gl.isContextLost() : false
    if (!contextLost) {
      for (const texture of this.allocatedTextures) {
        gl.deleteTexture(texture)
      }
      this.allocatedTextures.clear()
      gl.deleteBuffer(this.buffer)
      gl.deleteBuffer(this.indexBuffer)
      gl.deleteVertexArray(this.vao)
      gl.deleteProgram(this.program)
    } else {
      this.allocatedTextures.clear()
    }
    this.quadCount = 0
    clearAtlasPoolSet(this.atlasPools)
    this.backingStates.clear()
    this.batchTextures.fill(null)
    this.batchUnitGen.fill(0)
    this.batchGen = 1
    this.batchTextureCount = 0
  }
}
