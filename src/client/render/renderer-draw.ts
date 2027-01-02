/**
 * Frame lifecycle, quad batch submission, ring-VBO flushing, and external pass helpers
 * for {@link SpriteRenderer}.
 */
import type { AtlasFrame } from './atlas.ts'
import { PALETTE_ROW_STRIDE } from './colormap-rows.ts'
import type {
  AtlasHandle,
  Camera,
  DrawBlendMode,
  DrawOptions,
  ExternalPassOptions,
  PagedAtlasFrame,
  SpriteRendererContext,
} from './renderer-context.ts'
import {
  BYTES_PER_QUAD,
  FLOATS_PER_VERTEX,
  INDICES_PER_QUAD,
  RendererError,
  UNIT_BLEND_ADDITIVE,
  UNIT_LIGHT_PRELIT,
  UNIT_SOLID_WHITE,
  VERTICES_PER_QUAD,
  applyGlBlendFunc,
  applyGpuBlendGroup,
  buildQuadIndices,
  getGpuBlendGroup,
  isAdditiveBlendMode,
} from './renderer-shaders.ts'

/** Shared empty draw options to avoid per-call `{}` allocations when omitted. */
const EMPTY_DRAW_OPTIONS: DrawOptions = Object.freeze({})
/** Shared default clear color `[0, 0, 0]`. */
const DEFAULT_CLEAR_COLOR: readonly [number, number, number] = Object.freeze([0, 0, 0])

function framePage(frame: AtlasFrame): AtlasHandle | undefined {
  return (frame as PagedAtlasFrame).atlas
}

function resolvePageSlow(ctx: SpriteRendererContext, rawPage: unknown): AtlasHandle {
  if (
    rawPage !== null &&
    typeof rawPage === 'object' &&
    'texture' in rawPage &&
    typeof (rawPage as AtlasHandle).width === 'number'
  ) {
    return rawPage as AtlasHandle
  }
  return ctx.defaultAtlas
}

function advanceBatchGen(ctx: SpriteRendererContext): void {
  const next = (ctx.batchGen + 1) >>> 0
  if (next === 0) {
    ctx.batchUnitGen.fill(0)
    for (const backing of ctx.backingStates) backing.batchGen = 0
    ctx.batchGen = 1
  } else {
    ctx.batchGen = next
  }
}

/**
 * Run a caller-owned WebGL pass (own program, framebuffer and state) in the middle of a frame.
 *
 * Pending quads are flushed first, so anything the pass renders into a texture is safe to sample
 * from quads queued afterwards. The framebuffer binding, viewport, scissor/depth/cull toggles and
 * the blend function of the sprite batch are restored when the pass returns.
 */
export function runExternalPass(
  ctx: SpriteRendererContext,
  pass: (gl: WebGL2RenderingContext) => number | void,
  options?: ExternalPassOptions,
): void {
  if (ctx.disposed) return
  ctx.flush()
  const gl = ctx.gl
  const preservesFramebuffer = options?.preservesFramebuffer === true
  const prevFramebuffer = ctx.currentFramebuffer
  const vpX = ctx.currentViewport[0]!
  const vpY = ctx.currentViewport[1]!
  const vpW = ctx.currentViewport[2]!
  const vpH = ctx.currentViewport[3]!
  const prevScissor = ctx.scissorEnabled
  if (prevScissor) {
    gl.disable(gl.SCISSOR_TEST)
    ctx.scissorEnabled = false
  }
  let touchedTexUnitMask: number | undefined
  try {
    const result = pass(gl)
    if (typeof result === 'number') touchedTexUnitMask = result
  } finally {
    gl.bindVertexArray(null)
    if (!preservesFramebuffer) {
      if (typeof gl.bindFramebuffer === 'function') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevFramebuffer)
      }
      gl.viewport(vpX, vpY, vpW, vpH)
    }
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    if (typeof gl.depthMask === 'function') gl.depthMask(true)
    if (typeof gl.colorMask === 'function') gl.colorMask(true, true, true, true)
    if (prevScissor) gl.enable(gl.SCISSOR_TEST)
    else gl.disable(gl.SCISSOR_TEST)
    ctx.scissorEnabled = prevScissor
    ctx.currentFramebuffer = prevFramebuffer
    gl.enable(gl.BLEND)
    applyGpuBlendGroup(gl, getGpuBlendGroup(ctx.currentBlendMode))
    gl.activeTexture(gl.TEXTURE0)
    ctx.invalidateGlBindings(touchedTexUnitMask)
    ctx.activeTextureUnit = 0
  }
}

/**
 * Start a frame: clear, and record the camera.
 *
 * @param camera - camera to render with, or world X coordinate.
 * @param clearOrY - background colour as `[r, g, b]` in 0..1, or world Y coordinate.
 */
export function beginFrame(
  ctx: SpriteRendererContext,
  camera: Camera | number,
  clearOrY: readonly [number, number, number] | number = DEFAULT_CLEAR_COLOR,
  clearFallback: readonly [number, number, number] = DEFAULT_CLEAR_COLOR,
): void {
  if (ctx.disposed) throw new RendererError('SpriteRenderer has already been disposed')
  const gl = ctx.gl
  ctx.setBlendMode('normal')
  if (typeof camera === 'number') {
    ctx.camera = {
      x: camera,
      y: typeof clearOrY === 'number' ? clearOrY : 0,
      zoom: 1,
    }
  } else {
    ctx.camera = camera
  }
  const clear: readonly [number, number, number] = typeof clearOrY === 'number' ? clearFallback : clearOrY
  ctx.quadCount = 0
  if (ctx.batchTextureCount > 0) {
    for (let u = 0; u < ctx.batchTextureCount; u += 1) ctx.batchTextures[u] = null
    ctx.batchTextureCount = 0
    advanceBatchGen(ctx)
  }
  ctx.frameDrawCalls = 0
  ctx.frameQuads = 0
  ctx.lightingEnabled = false
  ctx.unitLightActive = false
  if (ctx.currentBlendMode !== 'normal') {
    ctx.currentBlendMode = 'normal'
    applyGlBlendFunc(gl, gl.ONE ?? 1, gl.ONE_MINUS_SRC_ALPHA, gl.ONE ?? 1, gl.ONE_MINUS_SRC_ALPHA)
  }
  const outWidth = gl.drawingBufferWidth ?? ctx.canvas.width ?? 800
  const outHeight = gl.drawingBufferHeight ?? ctx.canvas.height ?? 600
  let runFboPass = false
  let sceneW = outWidth
  let sceneH = outHeight
  if (ctx.isPostProcessActive()) {
    ctx.resolveSceneViewport()
    sceneW = ctx.resolvedSceneViewportW
    sceneH = ctx.resolvedSceneViewportH
    const cfg = ctx.postProcessPass !== null ? ctx.postProcessPass.getConfig() : ctx.postProcessConfig
    const canBypass =
      sceneW === outWidth &&
      sceneH === outHeight &&
      !cfg.sharpen &&
      cfg.lut === 0 &&
      !ctx.sceneNeedsStencil
    runFboPass = !canBypass
  }
  if (runFboPass) {
    const pass = ctx.ensurePostProcessPass()
    const stateDirty = pass.beginScenePass(sceneW, sceneH, clear)
    ctx.currentFramebuffer = pass.getFramebuffer()
    ctx.currentViewport[0] = 0
    ctx.currentViewport[1] = 0
    ctx.currentViewport[2] = Math.max(1, Math.floor(sceneW))
    ctx.currentViewport[3] = Math.max(1, Math.floor(sceneH))
    if (stateDirty) ctx.invalidateGlBindings()
  } else {
    if (ctx.postProcessPass !== null && ctx.postProcessPass.isSceneFboBound) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    }
    ctx.currentFramebuffer = null
    ctx.currentViewport[0] = 0
    ctx.currentViewport[1] = 0
    ctx.currentViewport[2] = outWidth
    ctx.currentViewport[3] = outHeight
    gl.viewport(0, 0, outWidth, outHeight)
    gl.clearColor(clear[0], clear[1], clear[2], 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }
}

/** Finish a frame by flushing all pending quads and resolving any active D2GL post-processing pass. */
export function endFrame(ctx: SpriteRendererContext): void {
  ctx.flush()
  if (ctx.disposed) return
  if (ctx.postProcessPass !== null && ctx.postProcessPass.isSceneFboBound) {
    const gl = ctx.gl
    const pass = ctx.postProcessPass
    const outWidth = gl.drawingBufferWidth ?? ctx.canvas.width ?? 800
    const outHeight = gl.drawingBufferHeight ?? ctx.canvas.height ?? 600
    const { usedLut } = pass.endScenePass(outWidth, outHeight)
    ctx.currentFramebuffer = null
    ctx.currentViewport[0] = 0
    ctx.currentViewport[1] = 0
    ctx.currentViewport[2] = Math.max(1, outWidth)
    ctx.currentViewport[3] = Math.max(1, outHeight)
    ctx.boundProgram = pass.getProgram()
    ctx.boundVao = null
    ctx.activeTextureUnit = usedLut ? 1 : 0
    ctx.boundTextures[0] = pass.getSceneTexture()
    if (usedLut) {
      ctx.boundTextures[1] = pass.getLutTexture()
    }
    ctx.spriteTouchedTexMask = (ctx.spriteTouchedTexMask | (1 | (usedLut ? 2 : 0))) >>> 0
  }
}

/**
 * Monomorphic fast path for axis-aligned, unflipped sprites passed as flat scalars
 * (avoids `DrawOptions` object polymorphism, `columnTints`/elevation branches, and
 * 23-argument default-parameter `emitQuad` calls in hot tile/minimap/missile loops).
 */
export function drawSpriteFast(
  ctx: SpriteRendererContext,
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
  if (ctx.disposed) return
  if (blendMode !== ctx.currentBlendMode) {
    ctx.setBlendMode(blendMode)
  }
  const resolvedPage =
    typeof page === 'object' && page !== null && page.backing !== undefined
      ? page
      : resolvePageSlow(ctx, page)
  if (
    resolvedPage.indexed !== true &&
    (resolvedPage.linearFiltered === true || (ctx.anyLinearFiltered && resolvedPage.linearFiltered === undefined))
  ) {
    ctx.applyAtlasFilter(resolvedPage, undefined)
  }
  const backing = resolvedPage.backing
  const unit =
    backing !== undefined && backing.batchGen === ctx.batchGen
      ? backing.batchUnit
      : unitFor(ctx, resolvedPage)
  const ox = resolvedPage.offsetX ?? 0
  const oy = resolvedPage.offsetY ?? 0
  const invW = resolvedPage.invPageW ?? (1 / resolvedPage.width)
  const invH = resolvedPage.invPageH ?? (1 / resolvedPage.height)
  const u0 = (fx + ox) * invW
  const v0 = (fy + oy) * invH
  const u1 = (fx + fw + ox) * invW
  const v1 = (fy + fh + oy) * invH

  let quadAlpha = a
  let additiveFlag = 0
  if (blendMode !== 'normal') {
    let defaultAlpha = 1.0
    if (blendMode === 'trans25') defaultAlpha = 0.25
    else if (blendMode === 'trans50') defaultAlpha = 0.50
    else if (blendMode === 'trans75') defaultAlpha = 0.75
    else if (blendMode === 'transhighlight') defaultAlpha = 0.50
    if (a >= 1.0) quadAlpha = defaultAlpha
    if (blendMode === 'additive' || blendMode === 'highlight' || blendMode === 'transhighlight') {
      additiveFlag = UNIT_BLEND_ADDITIVE
    }
  }
  let rr = r
  let gg = g
  let bb = b
  let unitWord = unit + additiveFlag
  if (
    ctx.unitLightActive &&
    ctx.lightingEnabled &&
    additiveFlag === 0 &&
    (blendMode === 'normal' || getGpuBlendGroup(blendMode) === 0)
  ) {
    rr *= ctx.unitLightR
    gg *= ctx.unitLightG
    bb *= ctx.unitLightB
    unitWord += UNIT_LIGHT_PRELIT
  }
  const pal = resolvedPage.indexed === true ? paletteRow : -1
  const x1 = x + drawW
  const y1 = y + drawH
  const needed = (ctx.quadCount + 1) * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  if (needed > ctx.vertices.length) growBuffers(ctx, needed)
  const v = ctx.vertices
  const at = ctx.quadCount * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  v[at] = x; v[at + 1] = y; v[at + 2] = u0; v[at + 3] = v0
  v[at + 4] = rr; v[at + 5] = gg; v[at + 6] = bb; v[at + 7] = quadAlpha; v[at + 8] = unitWord; v[at + 9] = pal
  v[at + 10] = x1; v[at + 11] = y; v[at + 12] = u1; v[at + 13] = v0
  v[at + 14] = rr; v[at + 15] = gg; v[at + 16] = bb; v[at + 17] = quadAlpha; v[at + 18] = unitWord; v[at + 19] = pal
  v[at + 20] = x; v[at + 21] = y1; v[at + 22] = u0; v[at + 23] = v1
  v[at + 24] = rr; v[at + 25] = gg; v[at + 26] = bb; v[at + 27] = quadAlpha; v[at + 28] = unitWord; v[at + 29] = pal
  v[at + 30] = x1; v[at + 31] = y1; v[at + 32] = u1; v[at + 33] = v1
  v[at + 34] = rr; v[at + 35] = gg; v[at + 36] = bb; v[at + 37] = quadAlpha; v[at + 38] = unitWord; v[at + 39] = pal
  ctx.quadCount += 1
  ctx.frameQuads += 1
}

/**
 * Queue one atlas sprite.
 *
 * @param frame - the atlas placement to draw.
 * @param x - world-space left edge.
 * @param y - world-space top edge.
 * @param options - tint, flipping, and hardware palette row.
 */
export function drawSprite(ctx: SpriteRendererContext, frame: AtlasFrame, x: number, y: number, options?: DrawOptions): void {
  if (ctx.disposed) return
  const opts = options ?? EMPTY_DRAW_OPTIONS
  const blendMode = opts.blendMode ?? 'normal'
  if (blendMode !== ctx.currentBlendMode) {
    ctx.setBlendMode(blendMode)
  }
  const rawPage = framePage(frame) ?? opts.atlas ?? ctx.defaultAtlas
  const page =
    typeof rawPage === 'object' && rawPage !== null && rawPage.backing !== undefined
      ? rawPage
      : resolvePageSlow(ctx, rawPage)
  ctx.applyAtlasFilter(page, opts.floorFilter)
  const backing = page.backing
  const unit =
    backing !== undefined && backing.batchGen === ctx.batchGen
      ? backing.batchUnit
      : unitFor(ctx, page)
  const ox = page.offsetX ?? 0
  const oy = page.offsetY ?? 0
  const invW = page.invPageW ?? (1 / page.width)
  const invH = page.invPageH ?? (1 / page.height)
  const u0 = (frame.x + ox) * invW
  const v0 = (frame.y + oy) * invH
  const u1 = (frame.x + frame.width + ox) * invW
  const v1 = (frame.y + frame.height + oy) * invH
  const tint = opts.tint
  let defaultAlpha = 1.0
  if (blendMode === 'trans25') defaultAlpha = 0.25
  else if (blendMode === 'trans50') defaultAlpha = 0.50
  else if (blendMode === 'trans75') defaultAlpha = 0.75
  else if (blendMode === 'transhighlight') defaultAlpha = 0.50
  const quadAlpha = tint === undefined || tint[3] >= 1.0 ? defaultAlpha : tint[3]

  const flipped = opts.flipX === true
  const paletteRow = page.indexed === true ? (opts.paletteRow ?? 0) : -1
  const drawW = opts.width ?? frame.width
  const drawH = opts.height ?? frame.height
  const baseR = tint === undefined ? 1 : tint[0]
  const baseG = tint === undefined ? 1 : tint[1]
  const baseB = tint === undefined ? 1 : tint[2]

  const isAdditive = isAdditiveBlendMode(blendMode)
  const additiveFlag = isAdditive ? UNIT_BLEND_ADDITIVE : 0

  if (opts.columnTints !== undefined) {
    const cols = opts.columnTints
    if (cols.length !== 6) {
      throw new RendererError(`columnTints must have 6 entries (0x6fb8ed18 / 0x6fb8eef8), got ${String(cols.length)}`)
    }
    if (ctx.lightingEnabled && !isAdditive && getGpuBlendGroup(blendMode) === 0) {
      const prelitUnit = unit + UNIT_LIGHT_PRELIT
      const firstCol = cols[0]!
      const r0 = firstCol[0]
      const g0 = firstCol[1]
      const b0 = firstCol[2]
      let uniformCols = true
      for (let col = 1; col < 6; col += 1) {
        const c = cols[col]!
        if (c[0] !== r0 || c[1] !== g0 || c[2] !== b0) {
          uniformCols = false
          break
        }
      }
      if (uniformCols) {
        emitQuad(ctx, 
          x, y,
          x + drawW, y,
          x, y + drawH,
          x + drawW, y + drawH,
          flipped ? u1 : u0, v0,
          flipped ? u0 : u1, v1,
          baseR * r0,
          baseG * g0,
          baseB * b0,
          quadAlpha,
          prelitUnit,
          paletteRow,
          paletteRow,
        )
        return
      }
      const uLeft = flipped ? u1 : u0
      const uSpan = (flipped ? u0 : u1) - uLeft
      for (let col = 0; col < 5; col += 1) {
        const px0 = col * 32
        if (px0 >= drawW) break
        const px1 = Math.min((col + 1) * 32, drawW)
        const t0 = px0 / drawW
        const t1 = px1 / drawW
        const cx0 = x + px0
        const cx1 = x + px1
        const cu0 = uLeft + uSpan * t0
        const cu1 = uLeft + uSpan * t1
        const c0 = cols[col]!
        const c1 = cols[col + 1]!
        emitQuad(ctx, 
          cx0, y,
          cx1, y,
          cx0, y + drawH,
          cx1, y + drawH,
          cu0, v0,
          cu1, v1,
          baseR * c0[0],
          baseG * c0[1],
          baseB * c0[2],
          quadAlpha,
          prelitUnit,
          paletteRow,
          paletteRow,
          baseR * c1[0],
          baseG * c1[1],
          baseB * c1[2],
        )
      }
      return
    }
  }

  const roofLift = opts.roofHeight !== undefined && opts.roofHeight > 0 ? Math.round(opts.roofHeight) : 0
  const elevationY = opts.elevationY !== undefined && opts.elevationY > 0 ? Math.round(opts.elevationY) : 0
  const bottomPalette = roofLift > 0 ? paletteRow + roofLift * PALETTE_ROW_STRIDE : paletteRow
  const topPalette = roofLift > 0 ? bottomPalette : (elevationY > 0 ? paletteRow + elevationY * PALETTE_ROW_STRIDE : paletteRow)
  const lit = ctx.unitLightActive && ctx.unitLightApplies(blendMode)
  const rr = lit ? baseR * ctx.unitLightR : baseR
  const gg = lit ? baseG * ctx.unitLightG : baseG
  const bb = lit ? baseB * ctx.unitLightB : baseB
  const unitWord = unit + (lit ? UNIT_LIGHT_PRELIT : 0) + additiveFlag
  const su0 = flipped ? u1 : u0
  const su1 = flipped ? u0 : u1
  const x1 = x + drawW
  const y1 = y + drawH
  const needed = (ctx.quadCount + 1) * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  if (needed > ctx.vertices.length) growBuffers(ctx, needed)
  const v = ctx.vertices
  const at = ctx.quadCount * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  v[at] = x; v[at + 1] = y; v[at + 2] = su0; v[at + 3] = v0
  v[at + 4] = rr; v[at + 5] = gg; v[at + 6] = bb; v[at + 7] = quadAlpha; v[at + 8] = unitWord; v[at + 9] = topPalette
  v[at + 10] = x1; v[at + 11] = y; v[at + 12] = su1; v[at + 13] = v0
  v[at + 14] = rr; v[at + 15] = gg; v[at + 16] = bb; v[at + 17] = quadAlpha; v[at + 18] = unitWord; v[at + 19] = topPalette
  v[at + 20] = x; v[at + 21] = y1; v[at + 22] = su0; v[at + 23] = v1
  v[at + 24] = rr; v[at + 25] = gg; v[at + 26] = bb; v[at + 27] = quadAlpha; v[at + 28] = unitWord; v[at + 29] = bottomPalette
  v[at + 30] = x1; v[at + 31] = y1; v[at + 32] = su1; v[at + 33] = v1
  v[at + 34] = rr; v[at + 35] = gg; v[at + 36] = bb; v[at + 37] = quadAlpha; v[at + 38] = unitWord; v[at + 39] = bottomPalette
  ctx.quadCount += 1
  ctx.frameQuads += 1
}

/**
 * Queue one arbitrarily projected atlas quad with four explicit corners.
 *
 * Corner order matches index winding:
 * - (x0, y0): Top-Left
 * - (x1, y1): Top-Right
 * - (x2, y2): Bottom-Left
 * - (x3, y3): Bottom-Right
 *
 * Allows authentic isometric perspective ground projection, sheared decals,
 * and affine sprite tilting.
 */
export function drawSpriteQuad(
  ctx: SpriteRendererContext,
  frame: AtlasFrame,
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  options?: DrawOptions,
): void {
  if (ctx.disposed) return
  const opts = options ?? EMPTY_DRAW_OPTIONS
  const blendMode = opts.blendMode ?? 'normal'
  if (blendMode !== ctx.currentBlendMode) {
    ctx.setBlendMode(blendMode)
  }
  const rawPage = framePage(frame) ?? opts.atlas ?? ctx.defaultAtlas
  const page =
    typeof rawPage === 'object' && rawPage !== null && rawPage.backing !== undefined
      ? rawPage
      : resolvePageSlow(ctx, rawPage)
  ctx.applyAtlasFilter(page, opts.floorFilter)
  const backing = page.backing
  const unit =
    backing !== undefined && backing.batchGen === ctx.batchGen
      ? backing.batchUnit
      : unitFor(ctx, page)
  const ox = page.offsetX ?? 0
  const oy = page.offsetY ?? 0
  const invW = page.invPageW ?? (1 / page.width)
  const invH = page.invPageH ?? (1 / page.height)
  const u0 = (frame.x + ox) * invW
  const v0 = (frame.y + oy) * invH
  const u1 = (frame.x + frame.width + ox) * invW
  const v1 = (frame.y + frame.height + oy) * invH
  const tint = opts.tint
  let defaultAlpha = 1.0
  if (blendMode === 'trans25') defaultAlpha = 0.25
  else if (blendMode === 'trans50') defaultAlpha = 0.50
  else if (blendMode === 'trans75') defaultAlpha = 0.75
  else if (blendMode === 'transhighlight') defaultAlpha = 0.50
  const quadAlpha = tint === undefined || tint[3] >= 1.0 ? defaultAlpha : tint[3]

  const flipped = opts.flipX === true
  const paletteRow = page.indexed === true ? (opts.paletteRow ?? 0) : -1
  const elevationY = opts.elevationY !== undefined && opts.elevationY > 0 ? Math.round(opts.elevationY) : 0
  const topPalette = elevationY > 0 ? paletteRow + elevationY * PALETTE_ROW_STRIDE : paletteRow
  const lit = ctx.unitLightActive && ctx.unitLightApplies(blendMode)
  const additiveFlag = isAdditiveBlendMode(blendMode) ? UNIT_BLEND_ADDITIVE : 0
  const rr = (tint === undefined ? 1 : tint[0]) * (lit ? ctx.unitLightR : 1)
  const gg = (tint === undefined ? 1 : tint[1]) * (lit ? ctx.unitLightG : 1)
  const bb = (tint === undefined ? 1 : tint[2]) * (lit ? ctx.unitLightB : 1)
  const unitWord = unit + (lit ? UNIT_LIGHT_PRELIT : 0) + additiveFlag
  const su0 = flipped ? u1 : u0
  const su1 = flipped ? u0 : u1
  const needed = (ctx.quadCount + 1) * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  if (needed > ctx.vertices.length) growBuffers(ctx, needed)
  const v = ctx.vertices
  const at = ctx.quadCount * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  v[at] = x0; v[at + 1] = y0; v[at + 2] = su0; v[at + 3] = v0
  v[at + 4] = rr; v[at + 5] = gg; v[at + 6] = bb; v[at + 7] = quadAlpha; v[at + 8] = unitWord; v[at + 9] = topPalette
  v[at + 10] = x1; v[at + 11] = y1; v[at + 12] = su1; v[at + 13] = v0
  v[at + 14] = rr; v[at + 15] = gg; v[at + 16] = bb; v[at + 17] = quadAlpha; v[at + 18] = unitWord; v[at + 19] = topPalette
  v[at + 20] = x2; v[at + 21] = y2; v[at + 22] = su0; v[at + 23] = v1
  v[at + 24] = rr; v[at + 25] = gg; v[at + 26] = bb; v[at + 27] = quadAlpha; v[at + 28] = unitWord; v[at + 29] = paletteRow
  v[at + 30] = x3; v[at + 31] = y3; v[at + 32] = su1; v[at + 33] = v1
  v[at + 34] = rr; v[at + 35] = gg; v[at + 36] = bb; v[at + 37] = quadAlpha; v[at + 38] = unitWord; v[at + 39] = paletteRow
  ctx.quadCount += 1
  ctx.frameQuads += 1
}

/**
 * Queue one solid-colour rectangle.
 *
 * @param x - world-space left edge.
 * @param y - world-space top edge.
 * @param width - rectangle width.
 * @param height - rectangle height.
 * @param color - `[r, g, b, a]` in 0..1.
 * @param options - optional draw options like blendMode.
 */
export function drawSolidRect(
  ctx: SpriteRendererContext,
  x: number,
  y: number,
  width: number,
  height: number,
  color: readonly [number, number, number, number],
  options?: { readonly blendMode?: DrawBlendMode },
): void {
  if (ctx.disposed) return
  const blendMode = options?.blendMode ?? 'normal'
  if (blendMode !== ctx.currentBlendMode) {
    ctx.setBlendMode(blendMode)
  }
  const lit = ctx.unitLightActive && ctx.unitLightApplies(blendMode)
  const unit =
    UNIT_SOLID_WHITE +
    (lit ? UNIT_LIGHT_PRELIT : 0) +
    (blendMode !== 'normal' && isAdditiveBlendMode(blendMode) ? UNIT_BLEND_ADDITIVE : 0)
  const rr = lit ? color[0] * ctx.unitLightR : color[0]
  const gg = lit ? color[1] * ctx.unitLightG : color[1]
  const bb = lit ? color[2] * ctx.unitLightB : color[2]
  const aa = color[3]
  const x1 = x + width
  const y1 = y + height
  const needed = (ctx.quadCount + 1) * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  if (needed > ctx.vertices.length) growBuffers(ctx, needed)
  const v = ctx.vertices
  const at = ctx.quadCount * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  v[at] = x; v[at + 1] = y; v[at + 2] = 0.5; v[at + 3] = 0.5
  v[at + 4] = rr; v[at + 5] = gg; v[at + 6] = bb; v[at + 7] = aa; v[at + 8] = unit; v[at + 9] = -1
  v[at + 10] = x1; v[at + 11] = y; v[at + 12] = 0.5; v[at + 13] = 0.5
  v[at + 14] = rr; v[at + 15] = gg; v[at + 16] = bb; v[at + 17] = aa; v[at + 18] = unit; v[at + 19] = -1
  v[at + 20] = x; v[at + 21] = y1; v[at + 22] = 0.5; v[at + 23] = 0.5
  v[at + 24] = rr; v[at + 25] = gg; v[at + 26] = bb; v[at + 27] = aa; v[at + 28] = unit; v[at + 29] = -1
  v[at + 30] = x1; v[at + 31] = y1; v[at + 32] = 0.5; v[at + 33] = 0.5
  v[at + 34] = rr; v[at + 35] = gg; v[at + 36] = bb; v[at + 37] = aa; v[at + 38] = unit; v[at + 39] = -1
  ctx.quadCount += 1
  ctx.frameQuads += 1
}

/**
 * Queue one arbitrarily projected solid color quad with four explicit corners.
 */
export function drawSolidQuad(
  ctx: SpriteRendererContext,
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  color: readonly [number, number, number, number],
  options?: { readonly blendMode?: DrawBlendMode },
): void {
  if (ctx.disposed) return
  const blendMode = options?.blendMode ?? 'normal'
  if (blendMode !== ctx.currentBlendMode) {
    ctx.setBlendMode(blendMode)
  }
  const lit = ctx.unitLightActive && ctx.unitLightApplies(blendMode)
  const unit =
    UNIT_SOLID_WHITE +
    (lit ? UNIT_LIGHT_PRELIT : 0) +
    (blendMode !== 'normal' && isAdditiveBlendMode(blendMode) ? UNIT_BLEND_ADDITIVE : 0)
  const rr = lit ? color[0] * ctx.unitLightR : color[0]
  const gg = lit ? color[1] * ctx.unitLightG : color[1]
  const bb = lit ? color[2] * ctx.unitLightB : color[2]
  const aa = color[3]
  const needed = (ctx.quadCount + 1) * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  if (needed > ctx.vertices.length) growBuffers(ctx, needed)
  const v = ctx.vertices
  const at = ctx.quadCount * (VERTICES_PER_QUAD * FLOATS_PER_VERTEX)
  v[at] = x0; v[at + 1] = y0; v[at + 2] = 0.5; v[at + 3] = 0.5
  v[at + 4] = rr; v[at + 5] = gg; v[at + 6] = bb; v[at + 7] = aa; v[at + 8] = unit; v[at + 9] = -1
  v[at + 10] = x1; v[at + 11] = y1; v[at + 12] = 0.5; v[at + 13] = 0.5
  v[at + 14] = rr; v[at + 15] = gg; v[at + 16] = bb; v[at + 17] = aa; v[at + 18] = unit; v[at + 19] = -1
  v[at + 20] = x2; v[at + 21] = y2; v[at + 22] = 0.5; v[at + 23] = 0.5
  v[at + 24] = rr; v[at + 25] = gg; v[at + 26] = bb; v[at + 27] = aa; v[at + 28] = unit; v[at + 29] = -1
  v[at + 30] = x3; v[at + 31] = y3; v[at + 32] = 0.5; v[at + 33] = 0.5
  v[at + 34] = rr; v[at + 35] = gg; v[at + 36] = bb; v[at + 37] = aa; v[at + 38] = unit; v[at + 39] = -1
  ctx.quadCount += 1
  ctx.frameQuads += 1
}

function unitFor(ctx: SpriteRendererContext, page: AtlasHandle): number {
  const gen = ctx.batchGen
  const backing = page.backing
  if (backing !== undefined && backing.batchGen === gen) return backing.batchUnit
  const max = ctx.maxBatchTextures
  const batch = ctx.batchTextures
  const genArr = ctx.batchUnitGen
  const hi = ctx.batchTextureCount
  const tex = page.texture
  for (let u = 0; u < hi; u += 1) {
    if (genArr[u] === gen && batch[u] === tex) {
      if (backing !== undefined) {
        backing.batchGen = gen
        backing.batchUnit = u
      }
      return u
    }
  }
  const bound = ctx.boundTextures
  for (let u = 0; u < max; u += 1) {
    if (genArr[u] !== gen && bound[u] === tex) {
      batch[u] = tex
      genArr[u] = gen
      if (u + 1 > ctx.batchTextureCount) ctx.batchTextureCount = u + 1
      if (backing !== undefined) {
        backing.batchGen = gen
        backing.batchUnit = u
      }
      return u
    }
  }
  const sceneTex = ctx.postProcessPass !== null ? ctx.postProcessPass.getSceneTexture() : null
  const paletteTex = ctx.paletteTexture
  const lightmapTex = ctx.lightmapTexture
  let chosen = -1
  let nullSlot = -1
  let lruSlot = -1
  let lruAge = -1
  for (let u = 0; u < max; u += 1) {
    if (genArr[u] === gen) continue
    const bt = bound[u]
    if (sceneTex !== null && bt === sceneTex) {
      chosen = u
      break
    }
    if (bt === null || bt === paletteTex || (lightmapTex !== null && bt === lightmapTex)) {
      if (nullSlot === -1) nullSlot = u
    } else {
      const g = genArr[u]!
      const age = g === 0 ? 0xffffffff : (gen - g) >>> 0
      if (age > lruAge) {
        lruAge = age
        lruSlot = u
      }
    }
  }
  if (chosen === -1) {
    chosen = nullSlot !== -1 ? nullSlot : lruSlot
  }
  if (chosen === -1) {
    ctx.flush()
    return unitFor(ctx, page)
  }
  batch[chosen] = tex
  genArr[chosen] = gen
  if (chosen + 1 > ctx.batchTextureCount) ctx.batchTextureCount = chosen + 1
  if (backing !== undefined) {
    backing.batchGen = gen
    backing.batchUnit = chosen
  }
  return chosen
}

/**
 * Append one quad's four vertices.
 *
 * Corners:
 * - 0: Top-Left (x0, y0, u0, v0)
 * - 1: Top-Right (x1, y1, u1, v0)
 * - 2: Bottom-Left (x2, y2, u0, v1)
 * - 3: Bottom-Right (x3, y3, u1, v1)
 */
function emitQuad(
  ctx: SpriteRendererContext,
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  u0: number, v0: number, u1: number, v1: number,
  r0: number, g0: number, b0: number, a: number,
  unit: number,
  bottomPalette: number,
  topPalette = bottomPalette,
  r1 = r0, g1 = g0, b1 = b0,
): void {
  const needed = (ctx.quadCount + 1) * VERTICES_PER_QUAD * FLOATS_PER_VERTEX
  if (needed > ctx.vertices.length) growBuffers(ctx, needed)
  const v = ctx.vertices
  let at = ctx.quadCount * VERTICES_PER_QUAD * FLOATS_PER_VERTEX
  // Corner 0: top-left.
  v[at] = x0; v[at + 1] = y0; v[at + 2] = u0; v[at + 3] = v0
  v[at + 4] = r0; v[at + 5] = g0; v[at + 6] = b0; v[at + 7] = a; v[at + 8] = unit; v[at + 9] = topPalette
  at += FLOATS_PER_VERTEX
  // Corner 1: top-right.
  v[at] = x1; v[at + 1] = y1; v[at + 2] = u1; v[at + 3] = v0
  v[at + 4] = r1; v[at + 5] = g1; v[at + 6] = b1; v[at + 7] = a; v[at + 8] = unit; v[at + 9] = topPalette
  at += FLOATS_PER_VERTEX
  // Corner 2: bottom-left.
  v[at] = x2; v[at + 1] = y2; v[at + 2] = u0; v[at + 3] = v1
  v[at + 4] = r0; v[at + 5] = g0; v[at + 6] = b0; v[at + 7] = a; v[at + 8] = unit; v[at + 9] = bottomPalette
  at += FLOATS_PER_VERTEX
  // Corner 3: bottom-right.
  v[at] = x3; v[at + 1] = y3; v[at + 2] = u1; v[at + 3] = v1
  v[at + 4] = r1; v[at + 5] = g1; v[at + 6] = b1; v[at + 7] = a; v[at + 8] = unit; v[at + 9] = bottomPalette
  ctx.quadCount += 1
  ctx.frameQuads += 1
}

/** Submit every queued quad. */
export function flushBatch(ctx: SpriteRendererContext): void {
  const gl = ctx.gl
  if (ctx.disposed || ctx.quadCount === 0) return
  const floatCount = ctx.quadCount * VERTICES_PER_QUAD * FLOATS_PER_VERTEX
  if (ctx.boundProgram !== ctx.program) {
    gl.useProgram(ctx.program)
    ctx.boundProgram = ctx.program
  }
  if (ctx.boundVao !== ctx.vao) {
    gl.bindVertexArray(ctx.vao)
    ctx.boundVao = ctx.vao
  }
  if (ctx.boundArrayBuffer !== ctx.buffer) {
    gl.bindBuffer(gl.ARRAY_BUFFER, ctx.buffer)
    ctx.boundArrayBuffer = ctx.buffer
  }
  if (ctx.vboQuadOffset + ctx.quadCount > ctx.vboCapacityQuads) {
    gl.bufferData(gl.ARRAY_BUFFER, ctx.vboCapacityQuads * BYTES_PER_QUAD, gl.DYNAMIC_DRAW)
    ctx.vboQuadOffset = 0
  }
  const startQuad = ctx.vboQuadOffset
  gl.bufferSubData(gl.ARRAY_BUFFER, startQuad * BYTES_PER_QUAD, ctx.vertices, 0, floatCount)
  ctx.vboQuadOffset = startQuad + ctx.quadCount
  const camX = ctx.camera.x
  const camY = ctx.camera.y
  if (camX !== ctx.cachedCameraX || camY !== ctx.cachedCameraY) {
    gl.uniform2f(ctx.uniformCamera, camX, camY)
    ctx.cachedCameraX = camX
    ctx.cachedCameraY = camY
  }

  ctx.resolveSceneViewport()
  const vpWidth = ctx.resolvedSceneViewportW
  const vpHeight = ctx.resolvedSceneViewportH
  if (vpWidth !== ctx.cachedViewportWidth || vpHeight !== ctx.cachedViewportHeight) {
    gl.uniform2f(ctx.uniformViewport, vpWidth, vpHeight)
    ctx.cachedViewportWidth = vpWidth
    ctx.cachedViewportHeight = vpHeight
  }

  const zoom = ctx.camera.zoom * ctx.pixelScale
  if (zoom !== ctx.cachedZoom) {
    if (typeof gl.uniform1f === 'function') {
      gl.uniform1f(ctx.uniformZoom, zoom)
    }
    ctx.cachedZoom = zoom
  }

  const lightMode = ctx.lightingEnabled ? 1 : 0
  if (lightMode !== ctx.cachedLightMode && ctx.uniformLightMode !== null) {
    gl.uniform1i(ctx.uniformLightMode, lightMode)
    ctx.cachedLightMode = lightMode
  }

  const group = getGpuBlendGroup(ctx.currentBlendMode)
  const blendMode = group === 1 ? 1 : group === 2 || group === 3 ? 2 : 0
  if (blendMode !== ctx.cachedBlendMode && ctx.uniformBlendMode !== null) {
    gl.uniform1i(ctx.uniformBlendMode, blendMode)
    ctx.cachedBlendMode = blendMode
  }

  if (ctx.lightingEnabled) {
    if (
      (ctx.sceneOriginX !== ctx.cachedSceneOriginX ||
        ctx.sceneOriginY !== ctx.cachedSceneOriginY) &&
      ctx.uniformSceneOrigin !== null
    ) {
      gl.uniform2f(ctx.uniformSceneOrigin, ctx.sceneOriginX, ctx.sceneOriginY)
      ctx.cachedSceneOriginX = ctx.sceneOriginX
      ctx.cachedSceneOriginY = ctx.sceneOriginY
    }

    if (
      (ctx.originSubX !== ctx.cachedOriginSubX ||
        ctx.originSubY !== ctx.cachedOriginSubY) &&
      ctx.uniformLightOrigin !== null
    ) {
      gl.uniform2f(ctx.uniformLightOrigin, ctx.originSubX, ctx.originSubY)
      ctx.cachedOriginSubX = ctx.originSubX
      ctx.cachedOriginSubY = ctx.originSubY
    }
  }

  ctx.bindTextureUnit(ctx.paletteUnit, ctx.paletteTexture)
  if (ctx.lightingEnabled) {
    const lightmap = ctx.getLightmapTexture()
    ctx.bindTextureUnit(ctx.lightmapUnit, lightmap)
  }
  for (let unit = 0; unit < ctx.batchTextureCount; unit += 1) {
    const tex = ctx.batchTextures[unit]
    if (tex !== undefined && tex !== null) {
      ctx.bindTextureUnit(unit, tex)
      ctx.batchTextures[unit] = null
    }
  }
  // WebGL2 feedback-loop guard: ensure the active scene FBO color attachment is not still bound on any batch unit.
  if (ctx.currentFramebuffer !== null && ctx.postProcessPass !== null) {
    const sceneTex = ctx.postProcessPass.getSceneTexture()
    if (sceneTex !== null) {
      const bound = ctx.boundTextures
      for (let unit = 0; unit < ctx.maxBatchTextures; unit += 1) {
        if (bound[unit] === sceneTex) {
          ctx.bindTextureUnit(unit, ctx.whiteAtlas.texture)
        }
      }
    }
  }
  if (typeof gl.drawElements === 'function') {
    gl.drawElements(gl.TRIANGLES, ctx.quadCount * INDICES_PER_QUAD, gl.UNSIGNED_INT, startQuad * INDICES_PER_QUAD * 4)
  } else if (typeof gl.drawArrays === 'function') {
    gl.drawArrays(gl.TRIANGLES, 0, ctx.quadCount * INDICES_PER_QUAD)
  }
  ctx.frameDrawCalls += 1
  ctx.quadCount = 0
  ctx.batchTextureCount = 0
  advanceBatchGen(ctx)
}

/**
 * Grow the vertex and index buffers, preserving queued geometry.
 *
 * @param needed - required float count.
 */
function growBuffers(ctx: SpriteRendererContext, needed: number): void {
  let capacity = ctx.vertices.length
  while (capacity < needed) capacity *= 2
  const grown = new Float32Array(capacity)
  grown.set(ctx.vertices)
  ctx.vertices = grown
  const quads = Math.floor(capacity / (VERTICES_PER_QUAD * FLOATS_PER_VERTEX))
  if (quads <= ctx.vboCapacityQuads) return
  ctx.vboCapacityQuads = Math.max(quads * 2, ctx.vboCapacityQuads * 2)
  ctx.vboQuadOffset = 0
  ctx.indices = buildQuadIndices(ctx.vboCapacityQuads)
  const gl = ctx.gl
  gl.bindVertexArray(ctx.vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, ctx.buffer)
  gl.bufferData(gl.ARRAY_BUFFER, ctx.vboCapacityQuads * BYTES_PER_QUAD, gl.DYNAMIC_DRAW)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ctx.indexBuffer)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ctx.indices, gl.STATIC_DRAW)
  gl.bindVertexArray(null)
  ctx.boundVao = null
  ctx.boundArrayBuffer = ctx.buffer
}
