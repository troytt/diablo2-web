/**
 * Shared types and internal host context for {@link SpriteRenderer}.
 * Pure type-only leaf module with zero runtime imports.
 */
import type { AtlasFrame } from './atlas.ts'
import type { Pl2, Pl2Transform } from '../../common/formats/pl2.ts'
import type { D2GlGraphicsConfig } from '../../common/ui/pd2-d2gl.ts'
import type { UiDataMode } from '../../common/ui/pd2-sgd2freeres.ts'
import type { D2GlPostProcessPass } from './d2gl-postfx.ts'

/** Camera state for one frame. */
export interface Camera {
  /** World-space centre of the view. */
  readonly x: number
  /** World-space centre of the view. */
  readonly y: number
  /** Pixels per world unit. */
  readonly zoom: number
}

/** Options for {@link SpriteRenderer.addAtlas} and {@link SpriteRenderer.createAtlas}. */
export interface AddAtlasOptions {
  /** Allocate a standalone `WebGLTexture` (never pack into a shared RGBA8 page). */
  readonly dedicated?: boolean | undefined
  /** Desired sampling filter; `'linear'` forces a dedicated texture to avoid mixing with `GL_NEAREST` shared pages. */
  readonly filter?: 'nearest' | 'linear' | undefined
  /** When true, forces a dedicated texture so alpha premultiplication state never mixes with shared pages. */
  readonly premultiplyAlpha?: boolean | undefined
}

/** Options for {@link SpriteRenderer.addIndexedAtlas}. */
export interface AddIndexedAtlasOptions {
  /** Allocate a standalone `WebGLTexture` (never pack into a shared R8 page). */
  readonly dedicated?: boolean | undefined
  /** Pack into the dedicated 2×2 quadrant `4096×4096` R8 tile pool (`<= 2048×2048`). */
  readonly tileQuadrant?: boolean | undefined
}

/** @internal Per-backing-texture batch assignment stamp for O(1) `unitFor` lookup and refcounting. */
export interface BackingTextureState {
  batchGen: number
  batchUnit: number
  refCount: number
}

/** @internal Free horizontal span inside a shared shelf row. */
export interface ShelfAtlasSpan {
  x: number
  w: number
}

/** @internal One horizontal shelf row inside a shared backing atlas page. */
export interface ShelfAtlasRow {
  readonly y: number
  readonly height: number
  usedX: number
  readonly freeSpans: ShelfAtlasSpan[]
  liveCount: number
}

/** @internal One shared shelf-packed backing page (`4096²` R8 or `2048²` RGBA8). */
export interface ShelfAtlasPage {
  readonly texture: WebGLTexture
  readonly size: number
  readonly indexed: boolean
  readonly backing: BackingTextureState
  readonly rows: ShelfAtlasRow[]
  usedY: number
}

/** @internal One `4096×4096` R8 backing page subdivided into four `2048×2048` tile quadrants. */
export interface TileQuadrantPage {
  readonly texture: WebGLTexture
  readonly backing: BackingTextureState
  occupiedMask: number
}

/** @internal Allocation record owned by a sub-rect {@link AtlasHandle}. */
export type SharedAtlasSlot =
  | {
      readonly kind: 'shelf'
      readonly page: ShelfAtlasPage
      readonly row: ShelfAtlasRow
      readonly x: number
      readonly w: number
      freed: boolean
    }
  | {
      readonly kind: 'quadrant'
      readonly page: TileQuadrantPage
      readonly quadrant: number
      freed: boolean
    }

/** @internal Per-renderer shared backing page pools for runtime atlas packing. */
export interface AtlasPoolSet {
  readonly r8Pages: ShelfAtlasPage[]
  readonly rgbaPages: ShelfAtlasPage[]
  readonly tilePages: TileQuadrantPage[]
}

/**
 * One uploaded atlas texture (or a sub-rectangle packed into a shared backing page).
 *
 * Diablo II maps need more tiles than a single 2048² page holds, so the renderer
 * keeps several textures. Each quad records which page it samples; the batcher
 * assigns backing textures to texture units so a page switch no longer splits
 * the batch (see {@link SpriteRenderer.draw}).
 */
export interface AtlasHandle {
  /** The GPU texture. */
  readonly texture: WebGLTexture
  /** Logical sub-rect width in pixels, for UV maths. */
  readonly width: number
  /** Logical sub-rect height in pixels, for UV maths. */
  readonly height: number
  /** Whether this atlas stores 8-bit palette indices (R8 internal format). */
  readonly indexed?: boolean
  /** Horizontal origin in pixels inside the backing `WebGLTexture` (defaults to `0`). */
  readonly offsetX?: number | undefined
  /** Vertical origin in pixels inside the backing `WebGLTexture` (defaults to `0`). */
  readonly offsetY?: number | undefined
  /** Reciprocal of backing `WebGLTexture` width in pixels (`1 / pageWidth`, defaults to `1 / width`). */
  readonly invPageW?: number | undefined
  /** Reciprocal of backing `WebGLTexture` height in pixels (`1 / pageHeight`, defaults to `1 / height`). */
  readonly invPageH?: number | undefined
  /** @internal Backing texture batch-stamp state for O(1) `unitFor` lookup. */
  readonly backing?: BackingTextureState | undefined
  /** @internal Sub-rect slot token when packed into a shared backing page. */
  readonly poolSlot?: SharedAtlasSlot | undefined
  /** @internal Monotonic allocation ID distinguishing reused sub-rects on the same backing texture. */
  readonly allocId?: number | undefined
  /** @internal Cached non-indexed `GL_LINEAR` filter state to avoid per-draw `WeakSet` lookups. */
  linearFiltered?: boolean | undefined
}

/**
 * A frame that lives on a specific page of a multi-page atlas (entity packs
 * taller than one GPU texture, issue #921). When present, `atlas` wins over
 * `DrawOptions.atlas`, so every existing `draw(frame, x, y, { atlas: art.handle })`
 * call site samples the right page without knowing about paging.
 */
export interface PagedAtlasFrame extends AtlasFrame {
  readonly atlas?: AtlasHandle
}

/** Draw options for one sprite quad. */
export interface DrawOptions {
  /** Multiplicative tint, defaulting to opaque white. */
  readonly tint?: readonly [number, number, number, number] | undefined
  /** Mirror horizontally. */
  readonly flipX?: boolean | undefined
  /** Atlas page to sample; defaults to the most recently set atlas. */
  readonly atlas?: AtlasHandle | undefined
  /**
   * Hardware palette row index for indexed (R8) atlases:
   * - 0: Normal Act Palette
   * - 1: Cold / Chilled Blue Tint
   * - 2: Poisoned Green Tint
   * - 3: Unique Gold Boss Tint
   * - 4: Champion / Elite Blue Tint
   */
  readonly paletteRow?: number | undefined
  /** Destination width in pixels (defaults to frame.width). */
  readonly width?: number | undefined
  /** Destination height in pixels (defaults to frame.height). */
  readonly height?: number | undefined
  /** Blend mode for rendering: 'normal' (alpha blend), 'additive'/'highlight', or any D2Gfx DrawMode. */
  readonly blendMode?: DrawBlendMode | undefined
  /**
   * Optional vertical screen height (in scene pixels) of the sprite's top edge above its ground base.
   * Compensates isometric lightmap UV projection for upright geometry (actors, objects)
   * while preserving the 10-float vertex stride invariant.
   */
  readonly elevationY?: number | undefined
  /**
   * Optional vertical roof height shift (in scene pixels, `pTileGfx->wRoofHeight`) applied to all four corners
   * so roof lightmap UVs sample the ground cell beneath the roof (1.13c `0x6fac3a00` -> `D2gfx.#10023`, SPEC #830 §11 Q6).
   */
  readonly roofHeight?: number | undefined
  /**
   * Optional 6-point per-column RGB tint array (each `[r, g, b]` in `0..1`) from the 1.13c wall light tables
   * (`0x6fb4e970` / `0x6fb4ec10` / `0x6fb4ee90`, tables `0x6fb8ed18` & `0x6fb8eef8`). When lighting is enabled
   * on a non-additive wall quad, the 160px tile is split into 5 32-pixel vertical columns (`col = block.posX >> 5`
   * in `0..4`) with left vertices tinted by `columnTints[col]` and right vertices by `columnTints[col + 1]`,
   * matching `D2gfx.#10001` (vtable `+0x9c`) and `D2gfx.#10058` (vtable `+0xa0`) in `D2Direct3D.dll`, `D2Glide.dll`,
   * `D2Gdi.dll`, and `D2DDraw.dll` (SPEC #830 §7.3, §11 Q11).
   */
  readonly columnTints?: readonly (readonly [number, number, number])[] | undefined
  /**
   * `DrawFloors` (`D2Client:0x6FAC41DC..0x6FAC4233`) `bFloorFilter` flag (`Levels.txt FloorFilter != 0 && layer === 1`).
   * Applied on non-indexed RGBA atlases via `GL_LINEAR` vs `GL_NEAREST` (`D2Direct3D:0x6F88903A..0x6F889072`);
   * ignored on palette-indexed R8 atlases to keep nearest-neighbor index lookups intact (`D2DDraw:0x6F8C5FB0`).
   */
  readonly floorFilter?: boolean | undefined
}

/**
 * Port blend modes. The D2gfx eDrawMode -> mode table lives in `src/common/gfx/draw-mode.ts`
 * (D2Direct3D 0x6F886B90, kb/render/d2gfx-draw-mode-113c.md):
 * - normal: eDrawMode 5/6/7/>=8, opaque (palette index 0 / alpha 0 transparent)
 * - additive: eDrawMode 3, ONE/ONE (S + D)
 * - trans25 / trans50 / trans75: eDrawMode 0 / 1 / 2, SRCALPHA/INVSRCALPHA with alpha 0x40 / 0x80 / 0xC0
 * - burn: eDrawMode 4 (D2MOO DRAWMODE_BURN), D3D ZERO/SRCCOLOR = multiply (S * D); transparent texels are neutral
 * - modulate: multiply via DST_COLOR/ZERO (same result as burn)
 * - highlight: port-only additive alias (S + D)
 * - transhighlight: port-only half-strength additive (D + 0.5*S)
 */
export type DrawBlendMode =
  | 'normal'
  | 'additive'
  | 'trans25'
  | 'trans50'
  | 'trans75'
  | 'modulate'
  | 'burn'
  | 'transhighlight'
  | 'highlight'

/**
 * Optional transform tables or full PL2 file for authentic 1.13c hardware palette rows.
 */
export type PaletteTransformInput =
  | Pl2
  | readonly (Pl2Transform | undefined | null)[]
  | {
      readonly cold?: Pl2Transform | undefined
      readonly poison?: Pl2Transform | undefined
      readonly unique?: Pl2Transform | undefined
      readonly champion?: Pl2Transform | undefined
      readonly hueVariations?: readonly Pl2Transform[] | undefined
    }

/**
 * The 1.13c light grid as the renderer samples it (issue #830): a 48×48 texture of sub-tile CORNER lights
 * (RGB = floor(I·C/255), A = I; `LightGrid.exportTextureBuffer`) whose texel (0, 0) is the corner at sub-tile
 * (originSubX, originSubY). The room ambient light is already in the grid prefill, so there is no ambient term.
 */
export interface LightingConfig {
  /** Sub-tile of texel (0, 0): the grid origin. */
  readonly originSubX: number
  readonly originSubY: number
  /** Scene pixel origin (e.g. grid.originX, grid.originY). */
  readonly sceneOriginX: number
  readonly sceneOriginY: number
  /** 48x48 RGBA8 grid texture (48 * 48 * 4 bytes). If omitted, the existing texture is retained. */
  readonly lightmap?: Uint8Array | null | undefined
}

/** Options for {@link SpriteRenderer.runExternalPass}. */
export interface ExternalPassOptions {
  /** When true, caller guarantees framebuffer and viewport bindings are unchanged, skipping restore calls. */
  readonly preservesFramebuffer?: boolean | undefined
}

/** Configuration options and event callbacks for SpriteRenderer. */
export interface RendererOptions {
  /** Optional callback invoked when the WebGL context is lost. */
  readonly onContextLost?: (event: Event) => void
  /** Optional callback invoked when the WebGL context is restored. */
  readonly onContextRestored?: () => void
  /**
   * Whether to discard transparent pixels in the fragment shader.
   * Defaults to false (DEPTH_TEST is disabled in 2D PMA blending, so alpha 0 leaves destination
   * untouched without incurring TBDR/early-Z discard penalties).
   */
  readonly alphaDiscard?: boolean
  /**
   * Active data/presentation mode (`'pd2'` by default, `'113c'` for vanilla 1.13c presentation).
   * In `'pd2'` mode, when WebGL2 framebuffer post-processing is supported (`createFramebuffer`),
   * the scene renders to an offscreen FBO and resolves through the D2GL post-processing pipeline
   * (`bicubic` / `catmull-rom` / `jinc2-sharper`, `LumaSharpen`, and 3D LUT).
   */
  readonly dataMode?: UiDataMode
  /**
   * Optional D2GL post-processing configuration override (`d2gl.json`), or `false` to disable.
   * Defaults to `PD2_D2GL_CONFIG` in `'pd2'` mode and disabled in `'113c'` mode.
   */
  readonly postProcess?: Partial<D2GlGraphicsConfig> | boolean | null
}

/**
 * Internal host interface satisfied directly by `SpriteRenderer` (`this`)
 * so extracted palette, atlas, and draw helpers operate with zero wrapper allocation.
 */
export interface SpriteRendererContext {
  readonly canvas: HTMLCanvasElement
  readonly gl: WebGL2RenderingContext
  readonly program: WebGLProgram
  readonly vao: WebGLVertexArrayObject
  readonly buffer: WebGLBuffer
  readonly indexBuffer: WebGLBuffer
  atlasTexture: WebGLTexture
  paletteTexture: WebGLTexture
  lightmapTexture: WebGLTexture | null
  readonly whiteAtlas: AtlasHandle
  defaultAtlas: AtlasHandle
  readonly uniformCamera: WebGLUniformLocation
  readonly uniformViewport: WebGLUniformLocation
  readonly uniformZoom: WebGLUniformLocation
  readonly uniformSceneOrigin: WebGLUniformLocation | null
  readonly uniformLightOrigin: WebGLUniformLocation | null
  readonly uniformLightMode: WebGLUniformLocation | null
  readonly uniformBlendMode: WebGLUniformLocation | null
  vertices: Float32Array
  indices: Uint32Array
  vboCapacityQuads: number
  vboQuadOffset: number
  quadCount: number
  atlasWidth: number
  atlasHeight: number
  atlasStorageAllocated: boolean
  paletteStorageAllocated: boolean
  paletteRowsAllocated: number
  lastPaletteRgb: Uint8Array | null
  lastPaletteTransforms: PaletteTransformInput | undefined
  cachedBaseRgb: Uint8Array | null
  cachedGammaRamp: Uint8Array | null
  uploadedExtraColormapCount: number
  readonly paletteRowScratch: Uint8Array
  readonly maxTextureSize: number
  currentFramebuffer: WebGLFramebuffer | null
  readonly currentViewport: Int32Array
  scissorEnabled: boolean
  boundProgram: WebGLProgram | null
  boundVao: WebGLVertexArrayObject | null
  boundArrayBuffer: WebGLBuffer | null
  activeTextureUnit: number
  readonly boundTextures: (WebGLTexture | null)[]
  spriteTouchedTexMask: number
  resolvedSceneViewportW: number
  resolvedSceneViewportH: number
  sceneNeedsStencil: boolean
  gamma113c: number | null
  contrast113c: number
  cachedCameraX: number
  cachedCameraY: number
  cachedViewportWidth: number
  cachedViewportHeight: number
  cachedZoom: number
  cachedSceneOriginX: number
  cachedSceneOriginY: number
  cachedOriginSubX: number
  cachedOriginSubY: number
  cachedLightMode: number
  cachedBlendMode: number
  readonly maxBatchTextures: number
  readonly paletteUnit: number
  readonly lightmapUnit: number
  readonly batchTextures: (WebGLTexture | null)[]
  readonly batchUnitGen: Uint32Array
  batchGen: number
  batchTextureCount: number
  camera: Camera
  lightingEnabled: boolean
  originSubX: number
  originSubY: number
  sceneOriginX: number
  sceneOriginY: number
  unitLightActive: boolean
  unitLightR: number
  unitLightG: number
  unitLightB: number
  frameDrawCalls: number
  frameQuads: number
  currentBlendMode: DrawBlendMode
  postProcessConfig: D2GlGraphicsConfig
  postProcessPass: D2GlPostProcessPass | null
  readonly allocatedTextures: Set<WebGLTexture>
  readonly backingStates: Set<BackingTextureState>
  readonly atlasPools: AtlasPoolSet
  readonly linearFilteredTextures: WeakSet<WebGLTexture>
  anyLinearFiltered: boolean
  nextAtlasAllocId: number
  brightenShift170: Pl2Transform | null
  redOnlyShift: Pl2Transform | null
  disposed: boolean
  pixelScale: number
  invalidateGlBindings(touchedTexUnitMask?: number): void
  consumeTouchedTexUnitMask(): number
  clearBoundTexture(texture: WebGLTexture): void
  bindTextureOnCurrentUnit(texture: WebGLTexture): void
  bindTextureUnit(unit: number, texture: WebGLTexture): void
  resolveSceneViewport(): void
  isPostProcessActive(): boolean
  ensurePostProcessPass(): D2GlPostProcessPass
  setBlendMode(mode: DrawBlendMode): void
  getLightmapTexture(): WebGLTexture
  unitLightApplies(blendMode: DrawBlendMode): boolean
  applyAtlasFilter(page: AtlasHandle, floorFilter: boolean | undefined): void
  flush(): void
}
