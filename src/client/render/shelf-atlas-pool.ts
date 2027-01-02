/**
 * Runtime shared backing-page allocators (best-height-fit shelf packing for R8 and RGBA8
 * `GL_NEAREST` atlases, plus a 2×2 quadrant pool for `2048×<=2048` R8 tile pages) to keep
 * active texture-unit usage within 16-slot WebGL2/Metal budgets.
 */
import type {
  AtlasPoolSet,
  BackingTextureState,
  SharedAtlasSlot,
  ShelfAtlasPage,
  ShelfAtlasRow,
  SpriteRendererContext,
  TileQuadrantPage,
} from './renderer-context.ts'
import { RendererError, initTextureParams } from './renderer-shaders.ts'

export const R8_SHARED_PAGE_SIZE = 4096
export const R8_SHARED_MAX_WIDTH = 4096
export const R8_SHARED_MAX_HEIGHT = 2048

export const RGBA_SHARED_PAGE_SIZE = 2048
export const RGBA_SHARED_MAX_WIDTH = 1024
export const RGBA_SHARED_MAX_HEIGHT = 1024

export const TILE_QUAD_PAGE_SIZE = 4096
export const TILE_QUAD_SLOT_SIZE = 2048

const QUADRANT_OFFSETS: readonly (readonly [number, number])[] = Object.freeze([
  Object.freeze([0, 0] as const),
  Object.freeze([TILE_QUAD_SLOT_SIZE, 0] as const),
  Object.freeze([0, TILE_QUAD_SLOT_SIZE] as const),
  Object.freeze([TILE_QUAD_SLOT_SIZE, TILE_QUAD_SLOT_SIZE] as const),
])

export interface AllocatedSharedRect {
  readonly texture: WebGLTexture
  readonly backing: BackingTextureState
  readonly slot: SharedAtlasSlot
  readonly offsetX: number
  readonly offsetY: number
  readonly pageSize: number
}

/** Create an empty set of shared backing atlas pools. */
export function createAtlasPoolSet(): AtlasPoolSet {
  return { r8Pages: [], rgbaPages: [], tilePages: [] }
}

/** Drop all pool page references (caller handles `gl.deleteTexture` or context reset). */
export function clearAtlasPoolSet(pools: AtlasPoolSet): void {
  pools.r8Pages.length = 0
  pools.rgbaPages.length = 0
  pools.tilePages.length = 0
}

/** Whether the active GL context supports runtime packing into shared backing pages. */
export function canUseSharedAtlasPool(ctx: SpriteRendererContext): boolean {
  return ctx.maxTextureSize >= 4096 && typeof ctx.gl.texSubImage2D === 'function'
}

/** Create a standalone backing texture stamp with `refCount = 1`. */
export function createBackingState(ctx: SpriteRendererContext): BackingTextureState {
  const backing: BackingTextureState = { batchGen: 0, batchUnit: 0, refCount: 1 }
  ctx.backingStates.add(backing)
  return backing
}

function allocateBackingTexture(
  ctx: SpriteRendererContext,
  size: number,
  indexed: boolean,
): { readonly texture: WebGLTexture; readonly backing: BackingTextureState } {
  const gl = ctx.gl
  const texture = gl.createTexture()
  if (texture === null) {
    throw new RendererError(indexed ? 'indexed texture allocation failed' : 'texture allocation failed')
  }
  const backing = createBackingState(ctx)
  ctx.allocatedTextures.add(texture)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  initTextureParams(gl, texture)
  ctx.boundTextures[ctx.activeTextureUnit] = texture
  if (typeof gl.texStorage2D === 'function') {
    gl.texStorage2D(gl.TEXTURE_2D, 1, indexed ? gl.R8 : gl.RGBA8, size, size)
  } else {
    const internalFormat = indexed ? gl.R8 : (gl.RGBA8 ?? gl.RGBA)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      internalFormat,
      size,
      size,
      0,
      indexed ? gl.RED : gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    )
  }
  return { texture, backing }
}

interface RowCandidate {
  page: ShelfAtlasPage
  row: ShelfAtlasRow
  spanIndex: number
  waste: number
}

function findSpanInRow(row: ShelfAtlasRow, w: number, pageSize: number): number {
  const spans = row.freeSpans
  let bestIdx = -2
  let bestW = 0x7fffffff
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!
    if (span.w >= w && span.w < bestW) {
      bestW = span.w
      bestIdx = i
      if (span.w === w) return i
    }
  }
  if (bestIdx >= 0) return bestIdx
  return row.usedX + w <= pageSize ? -1 : -2
}

/** Allocate a `width × height` sub-rect from a shared best-height-fit shelf pool. */
export function allocateShelfRect(
  ctx: SpriteRendererContext,
  indexed: boolean,
  width: number,
  height: number,
): AllocatedSharedRect {
  const pages = indexed ? ctx.atlasPools.r8Pages : ctx.atlasPools.rgbaPages
  const pageSize = indexed ? R8_SHARED_PAGE_SIZE : RGBA_SHARED_PAGE_SIZE

  let bestTight: RowCandidate | null = null
  let bestAny: RowCandidate | null = null
  let newRowPage: ShelfAtlasPage | null = null
  let newRowRem = 0x7fffffff

  for (let p = 0; p < pages.length; p += 1) {
    const page = pages[p]!
    const rows = page.rows
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r]!
      if (row.height < height) continue
      const waste = row.height - height
      if (bestAny !== null && waste >= bestAny.waste) continue
      const spanIndex = findSpanInRow(row, width, pageSize)
      if (spanIndex === -2) continue
      const candidate: RowCandidate = { page, row, spanIndex, waste }
      if (bestAny === null || waste < bestAny.waste) bestAny = candidate
      if ((row.height <= height * 2 || waste <= 64) && (bestTight === null || waste < bestTight.waste)) {
        bestTight = candidate
      }
    }
    const rem = pageSize - page.usedY
    if (rem >= height && rem < newRowRem) {
      newRowRem = rem
      newRowPage = page
    }
  }

  const chosen = bestTight ?? (newRowPage === null ? bestAny : null)
  if (chosen !== null) {
    const { page, row, spanIndex } = chosen
    let x: number
    if (spanIndex >= 0) {
      const span = row.freeSpans[spanIndex]!
      x = span.x
      if (span.w === width) {
        row.freeSpans.splice(spanIndex, 1)
      } else {
        span.x += width
        span.w -= width
      }
    } else {
      x = row.usedX
      row.usedX += width
    }
    row.liveCount += 1
    page.backing.refCount += 1
    ctx.bindTextureOnCurrentUnit(page.texture)
    ctx.gl.pixelStorei(ctx.gl.UNPACK_ALIGNMENT, 1)
    return {
      texture: page.texture,
      backing: page.backing,
      slot: { kind: 'shelf', page, row, x, w: width, freed: false },
      offsetX: x,
      offsetY: row.y,
      pageSize,
    }
  }

  let page = newRowPage
  if (page === null) {
    const created = allocateBackingTexture(ctx, pageSize, indexed)
    page = {
      texture: created.texture,
      size: pageSize,
      indexed,
      backing: created.backing,
      rows: [],
      usedY: 0,
    }
    pages.push(page)
  } else {
    page.backing.refCount += 1
    ctx.bindTextureOnCurrentUnit(page.texture)
    ctx.gl.pixelStorei(ctx.gl.UNPACK_ALIGNMENT, 1)
  }

  const row: ShelfAtlasRow = {
    y: page.usedY,
    height,
    usedX: width,
    freeSpans: [],
    liveCount: 1,
  }
  page.rows.push(row)
  page.usedY += height
  return {
    texture: page.texture,
    backing: page.backing,
    slot: { kind: 'shelf', page, row, x: 0, w: width, freed: false },
    offsetX: 0,
    offsetY: row.y,
    pageSize,
  }
}

/** Allocate one `2048×2048` quadrant inside a shared `4096×4096` R8 tile page. */
export function allocateTileQuadrant(ctx: SpriteRendererContext): AllocatedSharedRect {
  const pages = ctx.atlasPools.tilePages
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!
    if (page.occupiedMask === 0b1111) continue
    for (let q = 0; q < 4; q += 1) {
      const bit = 1 << q
      if ((page.occupiedMask & bit) !== 0) continue
      page.occupiedMask |= bit
      page.backing.refCount += 1
      const offset = QUADRANT_OFFSETS[q]!
      ctx.bindTextureOnCurrentUnit(page.texture)
      ctx.gl.pixelStorei(ctx.gl.UNPACK_ALIGNMENT, 1)
      return {
        texture: page.texture,
        backing: page.backing,
        slot: { kind: 'quadrant', page, quadrant: q, freed: false },
        offsetX: offset[0],
        offsetY: offset[1],
        pageSize: TILE_QUAD_PAGE_SIZE,
      }
    }
  }
  const created = allocateBackingTexture(ctx, TILE_QUAD_PAGE_SIZE, true)
  const page: TileQuadrantPage = {
    texture: created.texture,
    backing: created.backing,
    occupiedMask: 1,
  }
  pages.push(page)
  return {
    texture: page.texture,
    backing: page.backing,
    slot: { kind: 'quadrant', page, quadrant: 0, freed: false },
    offsetX: 0,
    offsetY: 0,
    pageSize: TILE_QUAD_PAGE_SIZE,
  }
}

function insertFreeSpan(row: ShelfAtlasRow, x: number, w: number): void {
  const spans = row.freeSpans
  let idx = 0
  while (idx < spans.length && spans[idx]!.x < x) idx += 1
  const prev = idx > 0 ? spans[idx - 1]! : null
  const next = idx < spans.length ? spans[idx]! : null
  const mergePrev = prev !== null && prev.x + prev.w === x
  const mergeNext = next !== null && x + w === next.x
  if (mergePrev && mergeNext) {
    prev.w += w + next.w
    spans.splice(idx, 1)
  } else if (mergePrev) {
    prev.w += w
  } else if (mergeNext) {
    next.x = x
    next.w += w
  } else {
    spans.splice(idx, 0, { x, w })
  }
  while (spans.length > 0) {
    const tail = spans[spans.length - 1]!
    if (tail.x + tail.w !== row.usedX) break
    row.usedX = tail.x
    spans.pop()
  }
}

/**
 * Release a shared backing-page slot and decrement its refcount.
 * Returns `true` when the backing `WebGLTexture` reached refcount `0` and was removed from the pool.
 */
export function releaseSharedAtlasSlot(pools: AtlasPoolSet, slot: SharedAtlasSlot): boolean {
  if (slot.freed) return false
  slot.freed = true
  if (slot.kind === 'quadrant') {
    const page = slot.page
    page.occupiedMask &= ~(1 << slot.quadrant)
    page.backing.refCount = Math.max(0, page.backing.refCount - 1)
    if (page.occupiedMask === 0 || page.backing.refCount === 0) {
      const idx = pools.tilePages.indexOf(page)
      if (idx >= 0) pools.tilePages.splice(idx, 1)
      return true
    }
    return false
  }
  const { page, row, x, w } = slot
  row.liveCount = Math.max(0, row.liveCount - 1)
  page.backing.refCount = Math.max(0, page.backing.refCount - 1)
  if (page.backing.refCount === 0) {
    const list = page.indexed ? pools.r8Pages : pools.rgbaPages
    const idx = list.indexOf(page)
    if (idx >= 0) list.splice(idx, 1)
    return true
  }
  if (row.liveCount === 0) {
    row.usedX = 0
    row.freeSpans.length = 0
    while (page.rows.length > 0 && page.rows[page.rows.length - 1]!.liveCount === 0) {
      const popped = page.rows.pop()!
      page.usedY = popped.y
    }
  } else {
    insertFreeSpan(row, x, w)
  }
  return false
}
