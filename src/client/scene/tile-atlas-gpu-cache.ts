import { reportMissingArt } from '../config/missing-art.ts'
import type { AddIndexedAtlasOptions, AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import { setActiveActForStateColorshifts113c } from '../view/unit-drawables.ts'

const TILE_QUADRANT_OPTS: AddIndexedAtlasOptions = Object.freeze({ tileQuadrant: true })

/**
 * Asynchronous GPU cache uploading packed Act 1..5 R8 tile pages and 768-byte ACT palettes
 * to WebGL2 `SpriteRenderer`.
 */
export class TileAtlasGpuCache {
  private readonly renderer: SpriteRenderer
  private readonly pageHandles = new Map<number, AtlasHandle>()
  private readonly inflightPages = new Set<number>()
  private readonly requestedPalettes = new Set<number>()
  private readonly paletteBytesByAct = new Map<number, Uint8Array>()
  private activePaletteAct = 0
  /** Page keys required by the active level plus its connected neighbours. */
  private retainedPageKeys: ReadonlySet<number> | null = null
  private evictTimer: ReturnType<typeof setTimeout> | null = null
  private lastPageKey = -1
  private lastPageHandle: AtlasHandle | undefined = undefined

  constructor(renderer: SpriteRenderer) {
    this.renderer = renderer
  }

  get loadedPageCount(): number {
    return this.pageHandles.size
  }

  ensureActPalette(actId: number): void {
    const normalizedAct = Math.max(1, Math.min(5, Math.floor(actId || 1)))
    setActiveActForStateColorshifts113c(normalizedAct)
    const existing = this.paletteBytesByAct.get(normalizedAct)
    if (existing) {
      if (this.activePaletteAct !== normalizedAct) {
        this.renderer.setPalette(existing)
        this.activePaletteAct = normalizedAct
      }
      return
    }
    if (this.requestedPalettes.has(normalizedAct) || typeof fetch === 'undefined') {
      return
    }
    this.requestedPalettes.add(normalizedAct)
    const urls = [`/act-packs/tiles/act${normalizedAct}/palette.bin`]
    void (async () => {
      for (const url of urls) {
        try {
          const res = await fetch(url)
          if (!res.ok) continue
          const bytes = new Uint8Array(await res.arrayBuffer())
          if (bytes.byteLength >= 768) {
            this.paletteBytesByAct.set(normalizedAct, bytes)
            if (this.activePaletteAct === 0 || this.activePaletteAct === normalizedAct) {
              this.renderer.setPalette(bytes)
              this.activePaletteAct = normalizedAct
            }
            return
          }
        } catch {
          // try fallback url
        }
      }
      reportMissingArt(
        'tile-palette',
        `act${normalizedAct}`,
        `Failed to load act${normalizedAct} palette.bin from ${urls.join(', ')}`,
      )
    })()
  }

  private pageKey(actId: number, pageIndex: number): number {
    const normalizedAct = Math.max(1, Math.min(5, Math.floor(actId || 1)))
    return (normalizedAct << 16) | (pageIndex & 0xffff)
  }

  getPageHandle(actId: number, pageIndex: number): AtlasHandle | undefined {
    const normalizedAct = Math.max(1, Math.min(5, Math.floor(actId || 1)))
    const key = (normalizedAct << 16) | (pageIndex & 0xffff)
    if (key === this.lastPageKey) {
      return this.lastPageHandle
    }
    const cached = this.pageHandles.get(key)
    if (cached !== undefined) {
      this.lastPageKey = key
      this.lastPageHandle = cached
      return cached
    }
    if (this.inflightPages.has(key) || typeof fetch === 'undefined') {
      return undefined
    }
    const highPriority = this.pageHandles.size + this.inflightPages.size < 2
    this.inflightPages.add(key)
    const urls = [`/act-packs/tiles/act${normalizedAct}/tiles-${pageIndex}.r8`]
    const fetchInit: RequestInit | undefined = highPriority ? { priority: 'high' } : undefined
    void (async () => {
      try {
        for (const url of urls) {
          try {
            const res = fetchInit !== undefined ? await fetch(url, fetchInit) : await fetch(url)
            if (!res.ok) continue
            const r8 = new Uint8Array(await res.arrayBuffer())
            if (r8.byteLength === 0) continue
            const width = 2048
            const height = Math.max(1, Math.floor(r8.byteLength / width))
            const useQuadrant = this.renderer.maxTextureSize >= 4096 && width <= 2048 && height <= 2048
            const handle = useQuadrant
              ? this.renderer.addIndexedAtlas(r8, width, height, TILE_QUADRANT_OPTS)
              : this.renderer.addIndexedAtlas(r8, width, height)
            // The area may have changed while this page was streaming. Do not
            // keep a page the latest retain set already dropped.
            if (this.retainedPageKeys !== null && !this.retainedPageKeys.has(key)) {
              this.renderer.deleteAtlas(handle)
              return
            }
            this.pageHandles.set(key, handle)
            return
          } catch {
            // try fallback url
          }
        }
        reportMissingArt(
          'tile-page',
          `act${normalizedAct}:${pageIndex}`,
          `Failed to load act${normalizedAct} tiles-${pageIndex}.r8 from ${urls.join(', ')}`,
        )
      } finally {
        // An evicted page must be streamable again when the player returns.
        this.inflightPages.delete(key)
      }
    })()
    return undefined
  }

  hasPageHandle(actId: number, pageIndex: number): boolean {
    const key = this.pageKey(actId, pageIndex)
    return this.pageHandles.has(key) || this.inflightPages.has(key)
  }

  /**
   * Pre-warm R8 tile atlas pages in the background without changing the active act palette (#1025).
   */
  preloadPages(pages: Iterable<{ readonly act: number; readonly page: number }>): void {
    for (const p of pages) {
      this.getPageHandle(p.act, p.page)
    }
  }

  /**
   * Declare the pages the active level and its connected neighbours need and
   * release every other GPU page after `graceMs` (#1316). The grace period lets
   * transition frames finish drawing the previous level before its textures go.
   */
  retainPages(
    pages: Iterable<{ readonly act: number; readonly page: number }>,
    graceMs = 2_000,
  ): void {
    const keep = new Set<number>()
    for (const p of pages) keep.add(this.pageKey(p.act, p.page))
    this.retainedPageKeys = keep
    if (this.evictTimer !== null) {
      clearTimeout(this.evictTimer)
      this.evictTimer = null
    }
    this.evictTimer = setTimeout(() => {
      this.evictTimer = null
      this.releaseUnretainedPages()
    }, Math.max(0, graceMs))
  }

  private releaseUnretainedPages(): void {
    const keep = this.retainedPageKeys
    if (keep === null) return
    for (const [key, handle] of [...this.pageHandles]) {
      if (keep.has(key)) continue
      this.renderer.deleteAtlas(handle)
      this.pageHandles.delete(key)
      if (this.lastPageKey === key) {
        this.lastPageKey = -1
        this.lastPageHandle = undefined
      }
    }
  }

  /** Release every cached tile atlas page and cancel any pending eviction timer. */
  dispose(): void {
    if (this.evictTimer !== null) {
      clearTimeout(this.evictTimer)
      this.evictTimer = null
    }
    this.lastPageKey = -1
    this.lastPageHandle = undefined
    this.retainedPageKeys = new Set()
    for (const handle of this.pageHandles.values()) {
      this.renderer.deleteAtlas(handle)
    }
    this.pageHandles.clear()
    this.inflightPages.clear()
  }
}
