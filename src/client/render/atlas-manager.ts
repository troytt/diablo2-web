/**
 * Atlas page upload, in-place update, deletion, and 48x48 lightmap texture helpers
 * for {@link SpriteRenderer}.
 */
import type { SpriteAtlas } from './atlas.ts'
import type {
  AddAtlasOptions,
  AddIndexedAtlasOptions,
  AtlasHandle,
  BackingTextureState,
  LightingConfig,
  SharedAtlasSlot,
  SpriteRendererContext,
} from './renderer-context.ts'
import { RendererError, initTextureParams } from './renderer-shaders.ts'
import {
  R8_SHARED_MAX_HEIGHT,
  R8_SHARED_MAX_WIDTH,
  RGBA_SHARED_MAX_HEIGHT,
  RGBA_SHARED_MAX_WIDTH,
  TILE_QUAD_SLOT_SIZE,
  allocateShelfRect,
  allocateTileQuadrant,
  canUseSharedAtlasPool,
  createBackingState,
  releaseSharedAtlasSlot,
} from './shelf-atlas-pool.ts'

interface MutableAtlasHandle {
  texture: WebGLTexture
  offsetX: number
  offsetY: number
  invPageW: number
  invPageH: number
  backing: BackingTextureState
  poolSlot: SharedAtlasSlot | undefined
  allocId: number
  linearFiltered: boolean
}

function makeAtlasHandle(
  ctx: SpriteRendererContext,
  texture: WebGLTexture,
  width: number,
  height: number,
  indexed: boolean,
  offsetX: number,
  offsetY: number,
  pageWidth: number,
  pageHeight: number,
  backing: BackingTextureState,
  poolSlot: SharedAtlasSlot | undefined,
  linearFiltered: boolean,
): AtlasHandle {
  ctx.nextAtlasAllocId += 1
  return {
    texture,
    width,
    height,
    indexed,
    offsetX,
    offsetY,
    invPageW: 1 / pageWidth,
    invPageH: 1 / pageHeight,
    backing,
    poolSlot,
    allocId: ctx.nextAtlasAllocId,
    linearFiltered,
  }
}

function destroyBackingTexture(
  ctx: SpriteRendererContext,
  texture: WebGLTexture,
  backing: BackingTextureState | undefined,
): void {
  ctx.clearBoundTexture(texture)
  const contextLost = typeof ctx.gl.isContextLost === 'function' ? ctx.gl.isContextLost() : false
  if (!contextLost) {
    ctx.gl.deleteTexture(texture)
  }
  ctx.allocatedTextures.delete(texture)
  if (backing !== undefined) {
    ctx.backingStates.delete(backing)
  }
}

/**
 * Upload an atlas, replacing the current one.
 *
 * @param atlas - the packed atlas.
 * @returns the handle other pages can be drawn with.
 */
export function setAtlas(ctx: SpriteRendererContext, atlas: SpriteAtlas): AtlasHandle {
  if (ctx.disposed) throw new RendererError('SpriteRenderer has already been disposed')
  const gl = ctx.gl
  // Uploading past the limit is a silent INVALID_VALUE in GL; say what
  // actually went wrong instead.
  const limit = ctx.maxTextureSize
  if (limit > 0 && (atlas.width > limit || atlas.height > limit)) {
    throw new RendererError(
      `atlas ${String(atlas.width)}x${String(atlas.height)} exceeds the ${String(limit)}px texture limit`,
    )
  }
  ctx.flush()
  const pixels = new Uint8Array(atlas.pixels.buffer, atlas.pixels.byteOffset, atlas.pixels.byteLength)

  if (ctx.atlasStorageAllocated) {
    if (ctx.atlasWidth === atlas.width && ctx.atlasHeight === atlas.height) {
      ctx.bindTextureOnCurrentUnit(ctx.atlasTexture)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, 0, atlas.width, atlas.height,
        gl.RGBA, gl.UNSIGNED_BYTE, pixels,
      )
      return ctx.defaultAtlas
    }
    // Reallocate if dimensions changed because immutable texture storage cannot be resized.
    destroyBackingTexture(ctx, ctx.atlasTexture, ctx.defaultAtlas.backing)
    const newTexture = gl.createTexture()
    if (newTexture === null) throw new RendererError('texture allocation failed')
    ctx.atlasTexture = newTexture
    ctx.allocatedTextures.add(newTexture)
    initTextureParams(gl, newTexture)
    ctx.boundTextures[ctx.activeTextureUnit] = newTexture
  }

  ctx.bindTextureOnCurrentUnit(ctx.atlasTexture)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  if (typeof gl.texStorage2D === 'function') {
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, atlas.width, atlas.height)
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, atlas.width, atlas.height,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels,
    )
  } else {
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, atlas.width, atlas.height, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels,
    )
  }
  const backing =
    ctx.defaultAtlas.texture === ctx.atlasTexture && ctx.defaultAtlas.backing !== undefined && ctx.backingStates.has(ctx.defaultAtlas.backing)
      ? ctx.defaultAtlas.backing
      : createBackingState(ctx)
  ctx.atlasStorageAllocated = true
  ctx.atlasWidth = Math.max(atlas.width, 1)
  ctx.atlasHeight = Math.max(atlas.height, 1)
  ctx.defaultAtlas = makeAtlasHandle(
    ctx,
    ctx.atlasTexture,
    ctx.atlasWidth,
    ctx.atlasHeight,
    false,
    0,
    0,
    ctx.atlasWidth,
    ctx.atlasHeight,
    backing,
    undefined,
    ctx.linearFilteredTextures.has(ctx.atlasTexture),
  )
  return ctx.defaultAtlas
}

/**
 * Upload an extra atlas page and return a handle for it.
 *
 * Packed maps ship several pages; the page can load the ones the spawn area
 * needs first and hand them over as they arrive, instead of waiting for one
 * gigantic texture to decode.
 *
 * @param source - decoded pixels or an `ImageBitmap` (PNG straight from cache).
 * @param width - page width in pixels.
 * @param height - page height in pixels.
 * @returns the handle to pass to {@link draw}.
 */
function uploadRgbaSubRect(
  gl: WebGL2RenderingContext,
  source: ImageBitmap | Uint8Array | Uint8ClampedArray | { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number },
  isBitmap: boolean,
  isRawBytes: boolean,
  ox: number,
  oy: number,
  pageWidth: number,
  pageHeight: number,
  sourceWidth: number,
  sourceHeight: number,
): void {
  if (isBitmap) {
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      ox,
      oy,
      Math.min(pageWidth, sourceWidth),
      Math.min(pageHeight, sourceHeight),
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      source as ImageBitmap,
    )
  } else if (isRawBytes) {
    const pixels = source instanceof Uint8Array
      ? source
      : new Uint8Array(
          (source as Uint8ClampedArray).buffer,
          (source as Uint8ClampedArray).byteOffset,
          (source as Uint8ClampedArray).byteLength,
        )
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, ox, oy, pageWidth, pageHeight,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels,
    )
  } else {
    const indexed = source as { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number }
    const pixels = indexed.pixels instanceof Uint8Array
      ? indexed.pixels
      : new Uint8Array(indexed.pixels.buffer, indexed.pixels.byteOffset, indexed.pixels.byteLength)
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, ox, oy, indexed.width, indexed.height,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels,
    )
  }
}

export function addAtlas(
  ctx: SpriteRendererContext,
  source: ImageBitmap | Uint8Array | Uint8ClampedArray | { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number },
  width?: number,
  height?: number,
  options?: AddAtlasOptions,
): AtlasHandle {
  if (ctx.disposed) throw new RendererError('SpriteRenderer has already been disposed')
  const gl = ctx.gl
  const limit = ctx.maxTextureSize
  const isBitmap = typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap
  const isRawBytes = source instanceof Uint8Array || source instanceof Uint8ClampedArray
  const sourceWidth = isBitmap
    ? (source as ImageBitmap).width
    : isRawBytes
      ? (width ?? 1)
      : (source as { width: number }).width
  const sourceHeight = isBitmap
    ? (source as ImageBitmap).height
    : isRawBytes
      ? (height ?? 1)
      : (source as { height: number }).height
  const pageWidth = Math.max(1, width ?? sourceWidth)
  const pageHeight = Math.max(1, height ?? sourceHeight)
  if (limit > 0 && (pageWidth > limit || pageHeight > limit)) {
    throw new RendererError(`atlas ${String(pageWidth)}x${String(pageHeight)} exceeds the ${String(limit)}px texture limit`)
  }
  ctx.flush()
  const wantLinear = options?.filter === 'linear'
  const canPack =
    canUseSharedAtlasPool(ctx) &&
    options?.dedicated !== true &&
    !wantLinear &&
    options?.premultiplyAlpha !== true &&
    pageWidth <= RGBA_SHARED_MAX_WIDTH &&
    pageHeight <= RGBA_SHARED_MAX_HEIGHT &&
    sourceWidth <= pageWidth &&
    sourceHeight <= pageHeight
  if (canPack) {
    const alloc = allocateShelfRect(ctx, false, pageWidth, pageHeight)
    uploadRgbaSubRect(
      gl,
      source,
      isBitmap,
      isRawBytes,
      alloc.offsetX,
      alloc.offsetY,
      pageWidth,
      pageHeight,
      sourceWidth,
      sourceHeight,
    )
    return makeAtlasHandle(
      ctx,
      alloc.texture,
      pageWidth,
      pageHeight,
      false,
      alloc.offsetX,
      alloc.offsetY,
      alloc.pageSize,
      alloc.pageSize,
      alloc.backing,
      alloc.slot,
      false,
    )
  }
  const texture = gl.createTexture()
  if (texture === null) throw new RendererError('texture allocation failed')
  const backing = createBackingState(ctx)
  ctx.allocatedTextures.add(texture)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  initTextureParams(gl, texture)
  if (wantLinear) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    ctx.linearFilteredTextures.add(texture)
    ctx.anyLinearFiltered = true
  }
  ctx.boundTextures[ctx.activeTextureUnit] = texture
  if (typeof gl.texStorage2D === 'function') {
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, pageWidth, pageHeight)
    uploadRgbaSubRect(gl, source, isBitmap, isRawBytes, 0, 0, pageWidth, pageHeight, sourceWidth, sourceHeight)
  } else {
    if (isBitmap) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as ImageBitmap)
    } else if (isRawBytes) {
      const pixels = source instanceof Uint8Array
        ? source
        : new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA, pageWidth, pageHeight, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, pixels,
      )
    } else {
      const indexed = source as { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number }
      const pixels = indexed.pixels instanceof Uint8Array
        ? indexed.pixels
        : new Uint8Array(indexed.pixels.buffer, indexed.pixels.byteOffset, indexed.pixels.byteLength)
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA, indexed.width, indexed.height, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, pixels,
      )
    }
  }
  return makeAtlasHandle(
    ctx,
    texture,
    pageWidth,
    pageHeight,
    false,
    0,
    0,
    pageWidth,
    pageHeight,
    backing,
    undefined,
    wantLinear,
  )
}

/**
 * Re-upload pixel data into an EXISTING atlas handle's texture in place.
 *
 * Unlike {@link addAtlas} this never allocates a new GPU texture, so callers
 * that refresh one cache slot repeatedly (e.g. the automap static-layer
 * cache) keep a constant texture footprint. `source` dimensions must match
 * the handle exactly; allocate a new slot when the cache size changes.
 */
export function updateAtlas(
  ctx: SpriteRendererContext,
  handle: AtlasHandle,
  source: ImageBitmap | { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number },
): void {
  if (ctx.disposed) throw new RendererError('SpriteRenderer has already been disposed')
  const gl = ctx.gl
  const srcW = source instanceof Object && 'width' in source ? source.width : 1
  const srcH = source instanceof Object && 'height' in source ? source.height : 1
  if (srcW !== handle.width || srcH !== handle.height) {
    throw new RendererError(
      `updateAtlas source ${String(srcW)}x${String(srcH)} does not match handle ${String(handle.width)}x${String(handle.height)}`,
    )
  }
  const ox = handle.offsetX ?? 0
  const oy = handle.offsetY ?? 0
  ctx.flush()
  ctx.bindTextureOnCurrentUnit(handle.texture)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, ox, oy, gl.RGBA, gl.UNSIGNED_BYTE, source)
  } else {
    const indexed = source as { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number }
    const pixels = indexed.pixels instanceof Uint8Array
      ? indexed.pixels
      : new Uint8Array(indexed.pixels.buffer, indexed.pixels.byteOffset, indexed.pixels.byteLength)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, ox, oy, indexed.width, indexed.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  }
}

/**
 * Upload a raw 8-bit palette-indexed (`gl.R8`, 1 byte per pixel) atlas texture.
 *
 * Zero image decoding is performed on the CPU, and GPU memory consumption is
 * reduced by 75% compared to RGBA8. Color expansion and status tinting are
 * performed in hardware via `texelFetch(u_palette, ...)`.
 *
 * @param indices - raw 8-bit palette index array (`width * height` bytes, 0 = transparent).
 * @param width - atlas width in pixels.
 * @param height - atlas height in pixels.
 * @returns the indexed atlas handle (`indexed: true`).
 */
export function addIndexedAtlas(
  ctx: SpriteRendererContext,
  indices: Uint8Array,
  width: number,
  height: number,
  options?: AddIndexedAtlasOptions,
): AtlasHandle {
  if (ctx.disposed) throw new RendererError('SpriteRenderer has already been disposed')
  const gl = ctx.gl
  const limit = ctx.maxTextureSize
  const pageWidth = Math.max(1, width)
  const pageHeight = Math.max(1, height)
  if (limit > 0 && (pageWidth > limit || pageHeight > limit)) {
    throw new RendererError(`indexed atlas ${String(pageWidth)}x${String(pageHeight)} exceeds the ${String(limit)}px texture limit`)
  }
  ctx.flush()
  if (canUseSharedAtlasPool(ctx) && options?.dedicated !== true) {
    if (options?.tileQuadrant === true && pageWidth <= TILE_QUAD_SLOT_SIZE && pageHeight <= TILE_QUAD_SLOT_SIZE) {
      const alloc = allocateTileQuadrant(ctx)
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        alloc.offsetX,
        alloc.offsetY,
        pageWidth,
        pageHeight,
        gl.RED,
        gl.UNSIGNED_BYTE,
        indices,
      )
      return makeAtlasHandle(
        ctx,
        alloc.texture,
        pageWidth,
        pageHeight,
        true,
        alloc.offsetX,
        alloc.offsetY,
        alloc.pageSize,
        alloc.pageSize,
        alloc.backing,
        alloc.slot,
        false,
      )
    }
    if (pageWidth <= R8_SHARED_MAX_WIDTH && pageHeight <= R8_SHARED_MAX_HEIGHT) {
      const alloc = allocateShelfRect(ctx, true, pageWidth, pageHeight)
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        alloc.offsetX,
        alloc.offsetY,
        pageWidth,
        pageHeight,
        gl.RED,
        gl.UNSIGNED_BYTE,
        indices,
      )
      return makeAtlasHandle(
        ctx,
        alloc.texture,
        pageWidth,
        pageHeight,
        true,
        alloc.offsetX,
        alloc.offsetY,
        alloc.pageSize,
        alloc.pageSize,
        alloc.backing,
        alloc.slot,
        false,
      )
    }
  }
  const texture = gl.createTexture()
  if (texture === null) throw new RendererError('indexed texture allocation failed')
  const backing = createBackingState(ctx)
  ctx.allocatedTextures.add(texture)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  initTextureParams(gl, texture)
  ctx.boundTextures[ctx.activeTextureUnit] = texture
  if (typeof gl.texStorage2D === 'function') {
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, pageWidth, pageHeight)
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      pageWidth,
      pageHeight,
      gl.RED,
      gl.UNSIGNED_BYTE,
      indices,
    )
  } else {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      pageWidth,
      pageHeight,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      indices,
    )
  }
  return makeAtlasHandle(
    ctx,
    texture,
    pageWidth,
    pageHeight,
    true,
    0,
    0,
    pageWidth,
    pageHeight,
    backing,
    undefined,
    false,
  )
}

/**
 * Promote a shared `GL_NEAREST` RGBA8 sub-rect handle in place to a dedicated `GL_LINEAR` texture
 * when a caller requests `floorFilter: true` (e.g. loot-beam atlas) so neighbor sub-rects stay
 * `GL_NEAREST` and never bleed or force per-draw filter flips.
 */
export function promoteSharedAtlasToDedicatedLinear(ctx: SpriteRendererContext, handle: AtlasHandle): boolean {
  const slot = handle.poolSlot
  const gl = ctx.gl
  if (
    slot === undefined ||
    slot.freed ||
    handle.indexed === true ||
    !ctx.allocatedTextures.has(handle.texture) ||
    typeof gl.createFramebuffer !== 'function' ||
    typeof gl.framebufferTexture2D !== 'function' ||
    typeof gl.copyTexSubImage2D !== 'function' ||
    gl.READ_FRAMEBUFFER === undefined
  ) {
    return false
  }
  ctx.flush()
  const w = handle.width
  const h = handle.height
  const ox = handle.offsetX ?? 0
  const oy = handle.offsetY ?? 0
  const oldTex = handle.texture
  const oldBacking = handle.backing
  const newTex = gl.createTexture()
  if (newTex === null) return false
  const fbo = gl.createFramebuffer()
  if (fbo === null) {
    gl.deleteTexture(newTex)
    return false
  }
  ctx.allocatedTextures.add(newTex)
  ctx.bindTextureOnCurrentUnit(newTex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  if (typeof gl.texStorage2D === 'function') {
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  }
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, oldTex, 0)
  gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ox, oy, w, h)
  gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0)
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, ctx.currentFramebuffer)
  if (typeof gl.deleteFramebuffer === 'function') gl.deleteFramebuffer(fbo)

  if (releaseSharedAtlasSlot(ctx.atlasPools, slot)) {
    destroyBackingTexture(ctx, oldTex, oldBacking)
  }
  const newBacking = createBackingState(ctx)
  ctx.nextAtlasAllocId += 1
  const mutable = handle as unknown as MutableAtlasHandle
  mutable.texture = newTex
  mutable.offsetX = 0
  mutable.offsetY = 0
  mutable.invPageW = 1 / w
  mutable.invPageH = 1 / h
  mutable.backing = newBacking
  mutable.poolSlot = undefined
  mutable.allocId = ctx.nextAtlasAllocId
  mutable.linearFiltered = true
  ctx.linearFilteredTextures.add(newTex)
  ctx.anyLinearFiltered = true
  return true
}

/**
 * Lazily acquire or allocate the 48x48 RGBA8 dynamic lightmap texture.
 */
export function getLightmapTexture(ctx: SpriteRendererContext): WebGLTexture {
  if (ctx.lightmapTexture !== null) return ctx.lightmapTexture
  const gl = ctx.gl
  const texture = gl.createTexture()
  if (texture === null) throw new RendererError('lightmap texture allocation failed')
  ctx.lightmapTexture = texture
  ctx.allocatedTextures.add(texture)
  initTextureParams(gl, texture)
  ctx.boundTextures[ctx.activeTextureUnit] = texture
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  const emptyLightmap = new Uint8Array(48 * 48 * 4)
  if (typeof gl.texStorage2D === 'function') {
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 48, 48)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 48, 48, gl.RGBA, gl.UNSIGNED_BYTE, emptyLightmap)
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 48, 48, 0, gl.RGBA, gl.UNSIGNED_BYTE, emptyLightmap)
  }
  return texture
}

/**
 * Configure dynamic scene lighting: the 1.13c light grid texture and its origin (issue #830).
 *
 * @param config - lighting configuration, or null to disable lighting.
 */
export function setLighting(ctx: SpriteRendererContext, config: LightingConfig | null): void {
  if (ctx.disposed) return
  if (config === null) {
    if (ctx.lightingEnabled) {
      ctx.flush()
      ctx.lightingEnabled = false
    }
    return
  }
  const lightmap = config.lightmap ?? null
  if (lightmap !== null && lightmap.length !== 48 * 48 * 4) {
    throw new RendererError(`light grid texture must be 48x48 RGBA8 (${String(48 * 48 * 4)} bytes), got ${String(lightmap.length)}`)
  }
  if (
    !ctx.lightingEnabled ||
    lightmap !== null ||
    config.originSubX !== ctx.originSubX ||
    config.originSubY !== ctx.originSubY ||
    config.sceneOriginX !== ctx.sceneOriginX ||
    config.sceneOriginY !== ctx.sceneOriginY
  ) {
    // Queued quads were built for the previous grid state.
    ctx.flush()
  }
  ctx.lightingEnabled = true
  ctx.originSubX = config.originSubX
  ctx.originSubY = config.originSubY
  ctx.sceneOriginX = config.sceneOriginX
  ctx.sceneOriginY = config.sceneOriginY

  if (lightmap !== null) {
    const gl = ctx.gl
    const texture = getLightmapTexture(ctx)
    ctx.bindTextureUnit(ctx.lightmapUnit, texture)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, 48, 48,
      gl.RGBA, gl.UNSIGNED_BYTE, lightmap,
    )
  }
}

/**
 * Release an atlas texture handle and free its GPU memory.
 *
 * @param handle - the atlas handle previously returned by addAtlas or setAtlas.
 * @returns true if the texture was managed by this renderer and deleted, false otherwise.
 */
export function deleteAtlas(ctx: SpriteRendererContext, handle: AtlasHandle | number | null | undefined): boolean {
  if (ctx.disposed || !handle || typeof handle !== 'object' || handle === ctx.whiteAtlas) return false
  const slot = handle.poolSlot
  if (slot !== undefined && slot.freed) return false
  if (!ctx.allocatedTextures.has(handle.texture)) return false

  // Quads already queued may reference this backing texture's unit, so they have to go
  // out before the texture disappears or its freed shelf/quadrant slot is overwritten.
  for (let unit = 0; unit < ctx.batchTextureCount; unit += 1) {
    if (ctx.batchTextures[unit] === handle.texture) {
      ctx.flush()
      break
    }
  }
  if (ctx.defaultAtlas === handle) {
    ctx.defaultAtlas = ctx.whiteAtlas
  }

  if (slot !== undefined) {
    if (releaseSharedAtlasSlot(ctx.atlasPools, slot)) {
      destroyBackingTexture(ctx, handle.texture, handle.backing)
    }
    return true
  }

  destroyBackingTexture(ctx, handle.texture, handle.backing)
  return true
}
