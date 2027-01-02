/**
 * Runtime D2R HD Static UI & Icons Service (`src/client/ui/d2r-ui-service.ts`).
 *
 * Pure CPU / Canvas2D asset service — zero WebGL2, zero `SpriteRenderer`, zero 3D/VFX coupling.
 * Completely independent from the dynamic D2R VFX service (`d2r-vfx-service.ts`).
 *
 * - Zero `fetch()` calls while `config.enabled === false`.
 * - Serves `/d2r-ui/index.json` (item icons, skill icons, skill tree panels, 2x/4x UI sheets,
 *   cursors, quest & portrait atlases, automap atlases, and pre-game frontend images).
 * - Disabling or calling `resetToVanilla()` cancels pending fetches, releases cached bitmaps/LRU
 *   canvases, and bumps revisions so HUD/frontend immediately revert to vanilla 1.13c.
 */

import type { CharacterClassCode } from '../../common/units/classes.ts'
import {
  D2R_UI_COLOR_CODE_RGB,
  DEFAULT_D2R_UI_CONFIG,
  isValidD2rRelativeFile,
  validateD2rHdItemIconsManifest,
  validateD2rHdSkillPanelsManifest,
  validateD2rUiAtlasesManifest,
  validateD2rUiAutomapManifest,
  validateD2rUiCatalogIndex,
  validateD2rUiCursorsManifest,
  validateD2rUiFrontendManifest,
  validateD2rUiSheetsManifest,
  type D2rHdItemIconEntry,
  type D2rHdItemIconsManifest,
  type D2rHdSkillPanelsLayout,
  type D2rHdSkillPanelsManifest,
  type D2rSkillIconTint,
  type D2rUiAtlasesManifest,
  type D2rUiAutomapManifest,
  type D2rUiCatalogIndex,
  type D2rUiCatalogLoadStatus,
  type D2rUiCursorEntry,
  type D2rUiCursorName,
  type D2rUiCursorsManifest,
  type D2rUiFrontendManifest,
  type D2rUiRuntimeConfig,
  type D2rUiSheetEntry,
  type D2rUiSheetGroup,
  type D2rUiSheetsManifest,
} from '../../common/ui/d2r-ui-assets.ts'
import { BoundedFetchQueue, CancelledLoadError } from '../render/d2r-fetch-queue.ts'
import { registerD2rHdSheet } from './d2r-hd-sheet.ts'

export interface DecodedUiPixelSource {
  readonly pixels: Uint8Array
  readonly width: number
  readonly height: number
}

export interface DecodedUiImage {
  readonly source: CanvasImageSource | DecodedUiPixelSource
  readonly width: number
  readonly height: number
  readonly close?: (() => void) | undefined
}

export interface ResolvedD2rHdIcon {
  readonly source: CanvasImageSource
  readonly sx: number
  readonly sy: number
  readonly sw: number
  readonly sh: number
}

export interface ResolvedD2rSkillPanel {
  readonly classCode: CharacterClassCode
  readonly layout: D2rHdSkillPanelsLayout
  readonly panelBg: CanvasImageSource
  readonly treeBg: CanvasImageSource
  readonly closeBtn: CanvasImageSource
  readonly closeBtnWidth: number
  readonly closeBtnHeight: number
  readonly closeBtnFrames: number
  readonly tabs: readonly [CanvasImageSource, CanvasImageSource, CanvasImageSource]
}

export interface ResolvedD2rCursor {
  readonly source: CanvasImageSource
  readonly entry: D2rUiCursorEntry
}

export interface D2rUiAssetsServiceOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly decodeImage?: ((bytes: Uint8Array, mimeType: string) => Promise<DecodedUiImage>) | undefined
  readonly createCanvas?: ((w: number, h: number) => HTMLCanvasElement | OffscreenCanvas) | undefined
  readonly maxConcurrentFetches?: number | undefined
  readonly maxDyedIconCache?: number | undefined
}

const DEFAULT_MAX_CONCURRENT_FETCHES = 6
const DEFAULT_MAX_DYED_ICON_CACHE = 256
const DEFAULT_ICONS_MANIFEST_REL = 'icons/items-hd.json'

function resolveDefaultUiBaseUrl(): string {
  const rawBase = (import.meta as { readonly env?: { readonly BASE_URL?: string } }).env?.BASE_URL
  if (typeof rawBase !== 'string') return '/d2r-ui'
  const trimmed = rawBase.trim().replace(/\/+$/, '')
  return trimmed.length === 0 ? '/d2r-ui' : `${trimmed}/d2r-ui`
}

function normalizeUiBaseUrl(configured: string | undefined): string {
  if (typeof configured === 'string') {
    const trimmed = configured.trim().replace(/\/+$/, '')
    if (trimmed.length > 0) return trimmed
  }
  return resolveDefaultUiBaseUrl()
}

function inferImageMimeType(path: string): string {
  const lower = path.trim().toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  return 'image/webp'
}

function resolveManifestSiblingUrl(baseUrl: string, manifestRel: string, relFile: string): string {
  const slashIdx = manifestRel.lastIndexOf('/')
  if (slashIdx > 0) {
    return `${baseUrl}/${manifestRel.slice(0, slashIdx)}/${relFile}`
  }
  return `${baseUrl}/${relFile}`
}

function resolveIconPageUrl(baseUrl: string, manifestRel: string, pageFile: string): string {
  if (pageFile.includes('/')) {
    return `${baseUrl}/${pageFile}`
  }
  return resolveManifestSiblingUrl(baseUrl, manifestRel, pageFile)
}

function isPlainPixelSource(src: DecodedUiImage['source']): src is DecodedUiPixelSource {
  return (
    typeof src === 'object' &&
    src !== null &&
    'pixels' in src &&
    (src as { readonly pixels?: unknown }).pixels instanceof Uint8Array
  )
}

async function defaultDecodeUiImage(bytes: Uint8Array, mimeType: string): Promise<DecodedUiImage> {
  if (typeof Blob !== 'function') {
    throw new Error('Blob is not available in this environment')
  }
  const safeCopy = new Uint8Array(bytes.byteLength)
  safeCopy.set(bytes)
  const blob = new Blob([safeCopy], { type: mimeType })

  // Prefer genuine HTMLImageElement in browser contexts so `.complete` and `.naturalWidth` match 1.13c callers.
  if (typeof Image === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob)
    try {
      const img = new Image()
      img.decoding = 'async'
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = () => reject(new Error(`Failed to decode ${mimeType} UI image`))
        img.src = objectUrl
      })
      if (typeof img.decode === 'function') {
        try {
          await img.decode()
        } catch {
          // onload already completed
        }
      }
      return {
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        close: () => {
          img.src = ''
        },
      }
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    })
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    }
  }

  throw new Error('No browser image decoder is available in this environment')
}

function defaultCreateCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height)
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }
  throw new Error('No 2D canvas implementation is available in this environment')
}

/**
 * Luminance-preserving RGBA dye transform for 4x HD item icons.
 */
export function tintRgbaPixelsLuminancePreserving(
  src: Uint8ClampedArray,
  rgb: readonly [number, number, number],
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length)
  const dr = Math.min(1, Math.max(0, rgb[0]))
  const dg = Math.min(1, Math.max(0, rgb[1]))
  const db = Math.min(1, Math.max(0, rgb[2]))
  for (let i = 0; i + 3 < src.length; i += 4) {
    const a = src[i + 3]!
    if (a === 0) continue
    const r = src[i]! / 255
    const g = src[i + 1]! / 255
    const b = src[i + 2]! / 255
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    let nr: number
    let ng: number
    let nb: number
    if (lum <= 0.5) {
      const scale = lum * 2
      nr = dr * scale
      ng = dg * scale
      nb = db * scale
    } else {
      const t = (lum - 0.5) * 2
      nr = dr + (1 - dr) * t
      ng = dg + (1 - dg) * t
      nb = db + (1 - db) * t
    }
    out[i] = Math.round(nr * 255)
    out[i + 1] = Math.round(ng * 255)
    out[i + 2] = Math.round(nb * 255)
    out[i + 3] = a
  }
  return out
}

const SKILL_ICON_TINT_ANCHORS: Readonly<Record<Exclude<D2rSkillIconTint, 'none'>, readonly [number, number, number]>> =
  {
    red: [1.0, 0.3, 0.3],
    gold: [0.9, 0.78, 0.48],
    shade4: [0.9, 0.78, 0.48],
    shade3: [0.55, 0.65, 1.0],
    dim: [0.45, 0.45, 0.45],
  }

export function tintSkillIconRgbaPixels(
  src: Uint8ClampedArray,
  tint: Exclude<D2rSkillIconTint, 'none'>,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length)
  const [ar, ag, ab] = SKILL_ICON_TINT_ANCHORS[tint]
  const blendOrig = tint === 'shade3' ? 0.3 : 0.0
  const keepTint = 1.0 - blendOrig
  for (let i = 0; i + 3 < src.length; i += 4) {
    const a = src[i + 3]!
    if (a === 0) continue
    const r = src[i]!
    const g = src[i + 1]!
    const b = src[i + 2]!
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    out[i] = Math.min(255, Math.round(r * blendOrig + lum * ar * keepTint))
    out[i + 1] = Math.min(255, Math.round(g * blendOrig + lum * ag * keepTint))
    out[i + 2] = Math.min(255, Math.round(b * blendOrig + lum * ab * keepTint))
    out[i + 3] = a
  }
  return out
}

interface LoadedUiPage {
  readonly source: CanvasImageSource
  readonly pixels: Uint8Array | null
  readonly width: number
  readonly height: number
  readonly close?: (() => void) | undefined
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error'

export class D2rUiAssetsService {
  private readonly fetchQueue: BoundedFetchQueue
  private readonly decodeImage: (bytes: Uint8Array, mimeType: string) => Promise<DecodedUiImage>
  private readonly createCanvas: (w: number, h: number) => HTMLCanvasElement | OffscreenCanvas
  private readonly maxDyedIconCache: number

  private config: D2rUiRuntimeConfig = DEFAULT_D2R_UI_CONFIG
  private loadGeneration = 0
  private iconRevision = 0
  private skillIconRevision = 0
  private skillPanelRevision = 0
  private uiSheetRevision = 0
  private readonly listeners = new Set<() => void>()

  private catalogState: LoadState = 'idle'
  private catalogError: string | undefined
  private catalog: D2rUiCatalogIndex | null = null
  private catalogPromise: Promise<void> | null = null

  private readonly loggedFailureKeys = new Set<string>()
  private failedAssetsCount = 0

  // 4x HD Item Icons
  private iconsManifestState: LoadState = 'idle'
  private iconsManifest: D2rHdItemIconsManifest | null = null
  private iconsManifestRelPath: string = DEFAULT_ICONS_MANIFEST_REL
  private iconsManifestPromise: Promise<void> | null = null
  private readonly loadedIconPages = new Map<number, LoadedUiPage>()
  private readonly inflightIconPages = new Map<number, Promise<void>>()
  private readonly failedIconPages = new Set<number>()
  private readonly dyedIconCache = new Map<string, HTMLCanvasElement | OffscreenCanvas>()

  // HD Skill Icons
  private skillIconsManifestState: LoadState = 'idle'
  private skillIconsManifest: D2rHdItemIconsManifest | null = null
  private skillIconsManifestRelPath: string | null = null
  private skillIconsManifestPromise: Promise<void> | null = null
  private readonly loadedSkillIconPages = new Map<number, LoadedUiPage>()
  private readonly inflightSkillIconPages = new Map<number, Promise<void>>()
  private readonly failedSkillIconPages = new Set<number>()
  private readonly tintedSkillIconCache = new Map<string, HTMLCanvasElement | OffscreenCanvas>()

  // HD Skill Tree Panels
  private skillPanelsManifestState: LoadState = 'idle'
  private skillPanelsManifest: D2rHdSkillPanelsManifest | null = null
  private skillPanelsManifestRelPath: string | null = null
  private skillPanelsManifestPromise: Promise<void> | null = null
  private readonly loadedSkillPanelImages = new Map<string, LoadedUiPage>()
  private readonly inflightSkillPanelImages = new Map<string, Promise<void>>()
  private readonly failedSkillPanelImages = new Set<string>()

  // 2x/4x UI Sheets (HUD, panels, borders, controls, menus, loading door)
  private sheetsManifestState: LoadState = 'idle'
  private sheetsManifest: D2rUiSheetsManifest | null = null
  private sheetsManifestRelPath: string | null = null
  private sheetsManifestPromise: Promise<void> | null = null
  private readonly loadedSheets = new Map<string, LoadedUiPage>()
  private readonly inflightSheets = new Map<string, Promise<void>>()
  private readonly failedSheets = new Set<string>()

  // Cursors
  private cursorsManifestState: LoadState = 'idle'
  private cursorsManifest: D2rUiCursorsManifest | null = null
  private cursorsManifestRelPath: string | null = null
  private cursorsManifestPromise: Promise<void> | null = null
  private readonly loadedCursors = new Map<string, LoadedUiPage>()
  private readonly inflightCursors = new Map<string, Promise<void>>()
  private readonly failedCursors = new Set<string>()

  // Quests & Portraits Atlases
  private atlasesManifestState: LoadState = 'idle'
  private atlasesManifest: D2rUiAtlasesManifest | null = null
  private atlasesManifestRelPath: string | null = null
  private atlasesManifestPromise: Promise<void> | null = null
  private readonly loadedAtlases = new Map<string, LoadedUiPage>()
  private readonly inflightAtlases = new Map<string, Promise<void>>()
  private readonly failedAtlases = new Set<string>()

  // Frontend 6-screen static UI
  private frontendManifestState: LoadState = 'idle'
  private frontendManifest: D2rUiFrontendManifest | null = null
  private frontendManifestRelPath: string | null = null
  private frontendManifestPromise: Promise<void> | null = null
  private readonly loadedFrontend = new Map<string, LoadedUiPage>()
  private readonly inflightFrontend = new Map<string, Promise<void>>()
  private readonly failedFrontend = new Set<string>()

  // Automap atlases
  private automapManifestState: LoadState = 'idle'
  private automapManifest: D2rUiAutomapManifest | null = null
  private automapManifestRelPath: string | null = null
  private automapManifestPromise: Promise<void> | null = null
  private readonly loadedAutomap = new Map<string, LoadedUiPage>()
  private readonly inflightAutomap = new Map<string, Promise<void>>()
  private readonly failedAutomap = new Set<string>()

  constructor(options: D2rUiAssetsServiceOptions = {}) {
    const fetchImpl: typeof fetch | undefined =
      options.fetchImpl ?? (typeof fetch === 'function' ? (input, init) => fetch(input, init) : undefined)
    this.fetchQueue = new BoundedFetchQueue(options.maxConcurrentFetches ?? DEFAULT_MAX_CONCURRENT_FETCHES, fetchImpl)
    this.decodeImage = options.decodeImage ?? defaultDecodeUiImage
    this.createCanvas = options.createCanvas ?? defaultCreateCanvas
    this.maxDyedIconCache = Math.max(0, Math.trunc(options.maxDyedIconCache ?? DEFAULT_MAX_DYED_ICON_CACHE))
  }

  getConfig(): D2rUiRuntimeConfig {
    return this.config
  }

  setConfig(patch: Partial<D2rUiRuntimeConfig>): void {
    const prev = this.config
    const nextBase = 'assetBaseUrl' in patch ? patch.assetBaseUrl : prev.assetBaseUrl
    const next: D2rUiRuntimeConfig = {
      enabled: patch.enabled ?? prev.enabled,
      itemIconsEnabled: patch.itemIconsEnabled ?? prev.itemIconsEnabled,
      skillIconsEnabled: patch.skillIconsEnabled ?? prev.skillIconsEnabled,
      skillPanelEnabled: patch.skillPanelEnabled ?? prev.skillPanelEnabled,
      hudEnabled: patch.hudEnabled ?? prev.hudEnabled,
      panelsEnabled: patch.panelsEnabled ?? prev.panelsEnabled,
      cursorsEnabled: patch.cursorsEnabled ?? prev.cursorsEnabled,
      portraitsEnabled: patch.portraitsEnabled ?? prev.portraitsEnabled,
      frontendEnabled: patch.frontendEnabled ?? prev.frontendEnabled,
      automapEnabled: patch.automapEnabled ?? prev.automapEnabled,
      ...(nextBase !== undefined ? { assetBaseUrl: nextBase } : {}),
    }

    const baseChanged = normalizeUiBaseUrl(prev.assetBaseUrl) !== normalizeUiBaseUrl(next.assetBaseUrl)
    const unchanged =
      !baseChanged &&
      prev.enabled === next.enabled &&
      prev.itemIconsEnabled === next.itemIconsEnabled &&
      prev.skillIconsEnabled === next.skillIconsEnabled &&
      prev.skillPanelEnabled === next.skillPanelEnabled &&
      prev.hudEnabled === next.hudEnabled &&
      prev.panelsEnabled === next.panelsEnabled &&
      prev.cursorsEnabled === next.cursorsEnabled &&
      prev.portraitsEnabled === next.portraitsEnabled &&
      prev.frontendEnabled === next.frontendEnabled &&
      prev.automapEnabled === next.automapEnabled
    if (unchanged) return

    const enabledChanged = prev.enabled !== next.enabled
    this.config = next

    if (enabledChanged || baseChanged || prev.itemIconsEnabled !== next.itemIconsEnabled) {
      this.iconRevision += 1
    }
    if (enabledChanged || baseChanged || prev.skillIconsEnabled !== next.skillIconsEnabled) {
      this.skillIconRevision += 1
    }
    if (enabledChanged || baseChanged || prev.skillPanelEnabled !== next.skillPanelEnabled) {
      this.skillPanelRevision += 1
    }
    if (
      enabledChanged ||
      baseChanged ||
      prev.hudEnabled !== next.hudEnabled ||
      prev.panelsEnabled !== next.panelsEnabled ||
      prev.cursorsEnabled !== next.cursorsEnabled ||
      prev.portraitsEnabled !== next.portraitsEnabled ||
      prev.frontendEnabled !== next.frontendEnabled ||
      prev.automapEnabled !== next.automapEnabled
    ) {
      this.uiSheetRevision += 1
    }

    if (baseChanged) {
      this.loadGeneration += 1
      this.fetchQueue.cancelPending()
      this.clearCaches()
    } else if (prev.enabled && !next.enabled) {
      this.loadGeneration += 1
      this.fetchQueue.cancelPending()
      this.clearCaches()
    }

    this.notifyListeners()
  }

  resetToVanilla(): void {
    this.loadGeneration += 1
    this.fetchQueue.cancelPending()
    this.config = DEFAULT_D2R_UI_CONFIG
    this.iconRevision += 1
    this.skillIconRevision += 1
    this.skillPanelRevision += 1
    this.uiSheetRevision += 1
    this.clearCaches()
    this.notifyListeners()
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getCatalogStatus(): D2rUiCatalogLoadStatus {
    return {
      state: this.catalogState,
      itemIconCount: this.iconsManifest ? Object.keys(this.iconsManifest.rects).length : 0,
      skillIconCount: this.skillIconsManifest ? Object.keys(this.skillIconsManifest.rects).length : 0,
      loadedSheets: this.loadedSheets.size + this.loadedAtlases.size + this.loadedCursors.size,
      availableSheets:
        (this.sheetsManifest ? Object.keys(this.sheetsManifest.sheets).length : 0) +
        (this.atlasesManifest?.quests ? 1 : 0) +
        (this.atlasesManifest?.portraits ? 1 : 0) +
        (this.cursorsManifest ? Object.keys(this.cursorsManifest.cursors).length : 0),
      failedAssets: this.failedAssetsCount,
      ...(this.catalogError !== undefined ? { error: this.catalogError } : {}),
    }
  }

  isActive(): boolean {
    return this.config.enabled
  }
  isItemIconsActive(): boolean {
    return this.config.enabled && this.config.itemIconsEnabled
  }
  isSkillIconsActive(): boolean {
    return this.config.enabled && this.config.skillIconsEnabled
  }
  isSkillPanelActive(): boolean {
    return this.config.enabled && this.config.skillPanelEnabled
  }
  isHudActive(): boolean {
    return this.config.enabled && this.config.hudEnabled
  }
  isPanelsActive(): boolean {
    return this.config.enabled && this.config.panelsEnabled
  }
  isCursorsActive(): boolean {
    return this.config.enabled && this.config.cursorsEnabled
  }
  isPortraitsActive(): boolean {
    return this.config.enabled && this.config.portraitsEnabled
  }
  isFrontendActive(): boolean {
    return this.config.enabled && this.config.frontendEnabled
  }
  isAutomapActive(): boolean {
    return this.config.enabled && this.config.automapEnabled
  }

  isSheetGroupActive(group: D2rUiSheetGroup): boolean {
    if (!this.config.enabled) return false
    switch (group) {
      case 'hud':
        return this.config.hudEnabled
      case 'panels':
        return this.config.panelsEnabled
      case 'cursors':
        return this.config.cursorsEnabled
      case 'portraits':
        return this.config.portraitsEnabled
      case 'frontend':
        return this.config.frontendEnabled
    }
  }

  getIconRevision(): number {
    return this.iconRevision
  }
  getSkillIconRevision(): number {
    return this.skillIconRevision
  }
  getSkillPanelRevision(): number {
    return this.skillPanelRevision
  }
  getUiRevision(): number {
    return this.getIconRevision() + this.getSkillIconRevision() + this.getSkillPanelRevision() + this.uiSheetRevision
  }

  async ensureCatalogLoaded(): Promise<void> {
    if (!this.config.enabled) return
    if (this.catalogState === 'ready' || this.catalogState === 'error') return
    if (this.catalogPromise !== null) return this.catalogPromise

    const generation = this.loadGeneration
    const url = `${this.getAssetBaseUrl()}/index.json`
    this.catalogState = 'loading'
    this.catalogError = undefined
    this.notifyListeners()

    let settled = false
    const p = (async (): Promise<void> => {
      try {
        const raw = await this.fetchQueue.fetchJson(url, 'no-cache')
        const validated = validateD2rUiCatalogIndex(raw)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.catalog = validated
        this.catalogState = 'ready'
        if (validated.itemIconsManifest) {
          this.iconsManifestRelPath = validated.itemIconsManifest
        }
        this.uiSheetRevision += 1
        this.notifyListeners()
        this.warmActiveManifests()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.catalogState = 'error'
        this.catalogError = err instanceof Error ? err.message : String(err)
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) {
          this.catalogPromise = null
        }
      }
    })()

    if (!settled) this.catalogPromise = p
    return p
  }

  private warmActiveManifests(): void {
    const cat = this.catalog
    if (!cat || !this.config.enabled) return
    if (this.config.itemIconsEnabled && cat.itemIconsManifest && this.iconsManifestState === 'idle') {
      void this.ensureIconsManifestLoaded()
    }
    if (this.config.skillIconsEnabled && cat.skillIconsManifest && this.skillIconsManifestState === 'idle') {
      void this.ensureSkillIconsManifestLoaded(cat.skillIconsManifest)
    }
    if (cat.sheetsManifest && this.sheetsManifestState === 'idle') {
      void this.ensureSheetsManifestLoaded(cat.sheetsManifest)
    }
    if (this.config.cursorsEnabled && cat.cursorsManifest && this.cursorsManifestState === 'idle') {
      void this.ensureCursorsManifestLoaded(cat.cursorsManifest)
    }
    if (this.config.portraitsEnabled && cat.atlasesManifest && this.atlasesManifestState === 'idle') {
      void this.ensureAtlasesManifestLoaded(cat.atlasesManifest)
    }
    if (this.config.automapEnabled && cat.automapManifest && this.automapManifestState === 'idle') {
      void this.ensureAutomapManifestLoaded(cat.automapManifest)
    }
  }

  preloadGroup(group: D2rUiSheetGroup): void {
    if (!this.isSheetGroupActive(group) || !this.sheetsManifest) return
    for (const [key, entry] of Object.entries(this.sheetsManifest.sheets)) {
      if (entry.group === group) {
        void this.resolveUiSheet(key)
      }
    }
  }

  // --------------------------------------------------------------------------
  // Resolution APIs
  // --------------------------------------------------------------------------

  resolveUiSheet(key: string): HTMLImageElement | null {
    if (!this.config.enabled || key.length === 0) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.sheetsManifest) return null
    if (this.sheetsManifestState === 'idle') {
      void this.ensureSheetsManifestLoaded(this.catalog.sheetsManifest)
      return null
    }
    if (this.sheetsManifestState !== 'ready' || !this.sheetsManifest) return null

    const entry = this.sheetsManifest.sheets[key]
    if (!entry || !this.isSheetGroupActive(entry.group)) return null
    const loaded = this.loadedSheets.get(key)
    if (loaded) return loaded.source as HTMLImageElement
    if (!this.failedSheets.has(key) && !this.inflightSheets.has(key)) {
      void this.ensureSheetEntryLoaded(
        key,
        entry,
        this.sheetsManifestRelPath ?? 'sheets/manifest.json',
        this.loadedSheets,
        this.inflightSheets,
        this.failedSheets,
      )
    }
    return null
  }

  resolveAtlasImage(kind: 'quests' | 'portraits'): HTMLImageElement | null {
    if (!this.isPortraitsActive()) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.atlasesManifest) return null
    if (this.atlasesManifestState === 'idle') {
      void this.ensureAtlasesManifestLoaded(this.catalog.atlasesManifest)
      return null
    }
    if (this.atlasesManifestState !== 'ready' || !this.atlasesManifest) return null

    const entry = this.atlasesManifest[kind]
    if (!entry) return null
    const loaded = this.loadedAtlases.get(kind)
    if (loaded) return loaded.source as HTMLImageElement
    if (!this.failedAtlases.has(kind) && !this.inflightAtlases.has(kind)) {
      void this.ensureSheetEntryLoaded(
        kind,
        entry,
        this.atlasesManifestRelPath ?? 'atlases/manifest.json',
        this.loadedAtlases,
        this.inflightAtlases,
        this.failedAtlases,
      )
    }
    return null
  }

  resolveCursor(name: D2rUiCursorName): ResolvedD2rCursor | null {
    if (!this.isCursorsActive()) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.cursorsManifest) return null
    if (this.cursorsManifestState === 'idle') {
      void this.ensureCursorsManifestLoaded(this.catalog.cursorsManifest)
      return null
    }
    if (this.cursorsManifestState !== 'ready' || !this.cursorsManifest) return null

    const entry = this.cursorsManifest.cursors[name]
    if (!entry) return null
    const loaded = this.loadedCursors.get(name)
    if (loaded) return { source: loaded.source, entry }
    if (!this.failedCursors.has(name) && !this.inflightCursors.has(name)) {
      const fakeSheet: D2rUiSheetEntry = {
        file: entry.file,
        group: 'cursors',
        logicalW: entry.width,
        logicalH: entry.height,
        physW: entry.width,
        physH: entry.height,
        scaleX: 1,
        scaleY: 1,
      }
      void this.ensureSheetEntryLoaded(
        name,
        fakeSheet,
        this.cursorsManifestRelPath ?? 'cursors/manifest.json',
        this.loadedCursors,
        this.inflightCursors,
        this.failedCursors,
        false,
      )
    }
    return null
  }

  resolveFrontendImage(relPath: string): HTMLImageElement | null {
    if (!this.isFrontendActive() || relPath.length === 0) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.frontendManifest) return null
    if (this.frontendManifestState === 'idle') {
      void this.ensureFrontendManifestLoaded(this.catalog.frontendManifest)
      return null
    }
    if (this.frontendManifestState !== 'ready' || !this.frontendManifest) return null

    const lookupKey =
      this.frontendManifest.images[relPath] !== undefined
        ? relPath
        : relPath === 'loading-door-local-strip.png'
          ? 'loading-door-strip.png'
          : relPath
    const entry = this.frontendManifest.images[lookupKey]
    if (!entry) return null
    const loaded = this.loadedFrontend.get(lookupKey)
    if (loaded) return loaded.source as HTMLImageElement
    if (!this.failedFrontend.has(lookupKey) && !this.inflightFrontend.has(lookupKey)) {
      void this.ensureSheetEntryLoaded(
        lookupKey,
        entry,
        this.frontendManifestRelPath ?? 'frontend/manifest.json',
        this.loadedFrontend,
        this.inflightFrontend,
        this.failedFrontend,
      )
    }
    return null
  }

  resolveAutomapAtlas(sheetName: string): { readonly source: CanvasImageSource; readonly entry: D2rUiSheetEntry } | null {
    if (!this.isAutomapActive() || sheetName.length === 0) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.automapManifest) return null
    if (this.automapManifestState === 'idle') {
      void this.ensureAutomapManifestLoaded(this.catalog.automapManifest)
      return null
    }
    if (this.automapManifestState !== 'ready' || !this.automapManifest) return null

    const entry = this.automapManifest.atlases[sheetName]
    if (!entry) return null
    const loaded = this.loadedAutomap.get(sheetName)
    if (loaded) return { source: loaded.source, entry }
    if (!this.failedAutomap.has(sheetName) && !this.inflightAutomap.has(sheetName)) {
      void this.ensureSheetEntryLoaded(
        sheetName,
        entry,
        this.automapManifestRelPath ?? 'automap/manifest.json',
        this.loadedAutomap,
        this.inflightAutomap,
        this.failedAutomap,
        false,
      )
    }
    return null
  }

  resolveHdSkillIcon(key: string, pressed = false, tint: D2rSkillIconTint = 'none'): ResolvedD2rHdIcon | null {
    if (!this.isSkillIconsActive()) return null
    const cleanKey = key.trim().toLowerCase()
    if (cleanKey.length === 0) return null

    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.skillIconsManifest) return null
    if (this.skillIconsManifestState === 'idle') {
      void this.ensureSkillIconsManifestLoaded(this.catalog.skillIconsManifest)
      return null
    }
    if (this.skillIconsManifestState !== 'ready' || !this.skillIconsManifest) return null

    let lookupKey = cleanKey
    let entry: D2rHdItemIconEntry | undefined
    if (pressed) {
      const pressedKey = cleanKey === 'skill_0_sword' ? 'skill_0_active' : `${cleanKey}_active`
      entry = this.skillIconsManifest.rects[pressedKey]
      if (entry) lookupKey = pressedKey
    }
    if (!entry) {
      entry = this.skillIconsManifest.rects[cleanKey]
      lookupKey = cleanKey
    }
    if (!entry) return null

    const pageSpec = this.skillIconsManifest.pages[entry.page]
    if (!pageSpec) return null
    const loadedPage = this.loadedSkillIconPages.get(entry.page)
    if (!loadedPage) {
      if (!this.failedSkillIconPages.has(entry.page) && !this.inflightSkillIconPages.has(entry.page)) {
        void this.ensureSkillIconPageLoaded(entry.page, pageSpec.file)
      }
      return null
    }

    if (tint === 'none') {
      return { source: loadedPage.source, sx: entry.x, sy: entry.y, sw: entry.w, sh: entry.h }
    }

    const cacheKey = `${lookupKey}::${tint}`
    const cached = this.tintedSkillIconCache.get(cacheKey)
    if (cached !== undefined) {
      this.tintedSkillIconCache.delete(cacheKey)
      this.tintedSkillIconCache.set(cacheKey, cached)
      return { source: cached, sx: 0, sy: 0, sw: entry.w, sh: entry.h }
    }

    const canvas = this.buildTintedSkillIconCanvas(loadedPage, entry, tint)
    if (canvas === null) {
      return { source: loadedPage.source, sx: entry.x, sy: entry.y, sw: entry.w, sh: entry.h }
    }
    this.putLruCanvas(this.tintedSkillIconCache, cacheKey, canvas)
    return { source: canvas, sx: 0, sy: 0, sw: entry.w, sh: entry.h }
  }

  resolveHdSkillPanel(classCode: CharacterClassCode): ResolvedD2rSkillPanel | null {
    if (!this.isSkillPanelActive()) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalogState !== 'ready' || !this.catalog?.skillPanelsManifest) return null
    if (this.skillPanelsManifestState === 'idle') {
      void this.ensureSkillPanelsManifestLoaded(this.catalog.skillPanelsManifest)
      return null
    }
    if (this.skillPanelsManifestState !== 'ready' || !this.skillPanelsManifest) return null

    const clsEntry = this.skillPanelsManifest.classes[classCode]
    if (!clsEntry) return null

    const manifest = this.skillPanelsManifest
    const files: readonly string[] = [
      manifest.shared.panelBg.file,
      manifest.shared.treeBg.file,
      manifest.shared.closeBtn.file,
      clsEntry.tabs[0],
      clsEntry.tabs[1],
      clsEntry.tabs[2],
    ]
    let allReady = true
    for (const rel of files) {
      if (this.failedSkillPanelImages.has(rel)) return null
      if (!this.loadedSkillPanelImages.has(rel)) {
        allReady = false
        if (!this.inflightSkillPanelImages.has(rel)) {
          void this.ensureSkillPanelImageLoaded(rel)
        }
      }
    }
    if (!allReady) return null

    return {
      classCode,
      layout: manifest.layout,
      panelBg: this.loadedSkillPanelImages.get(manifest.shared.panelBg.file)!.source,
      treeBg: this.loadedSkillPanelImages.get(manifest.shared.treeBg.file)!.source,
      closeBtn: this.loadedSkillPanelImages.get(manifest.shared.closeBtn.file)!.source,
      closeBtnWidth: manifest.shared.closeBtn.width,
      closeBtnHeight: manifest.shared.closeBtn.height,
      closeBtnFrames: manifest.shared.closeBtn.frames,
      tabs: [
        this.loadedSkillPanelImages.get(clsEntry.tabs[0])!.source,
        this.loadedSkillPanelImages.get(clsEntry.tabs[1])!.source,
        this.loadedSkillPanelImages.get(clsEntry.tabs[2])!.source,
      ],
    }
  }

  resolveHdItemIcon(baseKey: string, dyeColor: string | null): ResolvedD2rHdIcon | null {
    if (!this.isItemIconsActive()) return null
    const cleanKey = baseKey.trim()
    if (cleanKey.length === 0) return null
    const lowerKey = cleanKey.toLowerCase()
    const cleanDye = typeof dyeColor === 'string' && dyeColor.trim().length > 0 ? dyeColor.trim().toLowerCase() : null

    if (this.catalogState === 'ready' && this.catalog !== null && this.catalog.itemIconsManifest === undefined) {
      return null
    }
    if (this.iconsManifestState === 'idle') {
      void this.ensureIconsManifestLoaded()
      return null
    }
    if (this.iconsManifestState !== 'ready' || !this.iconsManifest) return null

    let matchedKey: string | null = null
    let entry: D2rHdItemIconEntry | undefined
    let usedPrebakedDyeOverride = false

    if (cleanDye !== null) {
      const preKeyLower = `${lowerKey}_${cleanDye}`
      const preKeyExact = `${cleanKey}_${cleanDye}`
      const preEntry = this.iconsManifest.rects[preKeyLower] ?? this.iconsManifest.rects[preKeyExact]
      if (preEntry) {
        matchedKey = preKeyLower
        entry = preEntry
        usedPrebakedDyeOverride = true
      }
    }
    if (!entry) {
      entry = this.iconsManifest.rects[lowerKey] ?? this.iconsManifest.rects[cleanKey]
      if (entry) matchedKey = lowerKey
    }
    if (!entry || matchedKey === null) return null

    const pageSpec = this.iconsManifest.pages[entry.page]
    if (!pageSpec) return null
    const loadedPage = this.loadedIconPages.get(entry.page)
    if (!loadedPage) {
      if (!this.failedIconPages.has(entry.page) && !this.inflightIconPages.has(entry.page)) {
        void this.ensureIconPageLoaded(entry.page, pageSpec.file)
      }
      return null
    }

    const dyeRgb =
      !usedPrebakedDyeOverride && cleanDye !== null && entry.precolored !== true
        ? (D2R_UI_COLOR_CODE_RGB[cleanDye] ?? null)
        : null
    if (dyeRgb === null) {
      return { source: loadedPage.source, sx: entry.x, sy: entry.y, sw: entry.w, sh: entry.h }
    }

    const cacheKey = `${matchedKey}::${cleanDye!}`
    const cachedCanvas = this.dyedIconCache.get(cacheKey)
    if (cachedCanvas !== undefined) {
      this.dyedIconCache.delete(cacheKey)
      this.dyedIconCache.set(cacheKey, cachedCanvas)
      return { source: cachedCanvas, sx: 0, sy: 0, sw: entry.w, sh: entry.h }
    }

    const dyedCanvas = this.buildDyedIconCanvas(loadedPage, entry, dyeRgb)
    if (dyedCanvas === null) {
      return { source: loadedPage.source, sx: entry.x, sy: entry.y, sw: entry.w, sh: entry.h }
    }
    this.putLruCanvas(this.dyedIconCache, cacheKey, dyedCanvas)
    return { source: dyedCanvas, sx: 0, sy: 0, sw: entry.w, sh: entry.h }
  }

  // --------------------------------------------------------------------------
  // Internal Loaders
  // --------------------------------------------------------------------------

  private getAssetBaseUrl(): string {
    return normalizeUiBaseUrl(this.config.assetBaseUrl)
  }

  private putLruCanvas(
    cache: Map<string, HTMLCanvasElement | OffscreenCanvas>,
    key: string,
    canvas: HTMLCanvasElement | OffscreenCanvas,
  ): void {
    if (this.maxDyedIconCache <= 0) return
    while (cache.size >= this.maxDyedIconCache) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
    cache.set(key, canvas)
  }

  private clearCaches(): void {
    this.catalogState = 'idle'
    this.catalogError = undefined
    this.catalog = null
    this.catalogPromise = null

    this.loggedFailureKeys.clear()
    this.failedAssetsCount = 0

    const closeAll = (map: Map<unknown, LoadedUiPage>): void => {
      for (const item of map.values()) item.close?.()
      map.clear()
    }
    closeAll(this.loadedIconPages)
    this.inflightIconPages.clear()
    this.failedIconPages.clear()
    this.dyedIconCache.clear()
    this.iconsManifestState = 'idle'
    this.iconsManifest = null
    this.iconsManifestRelPath = DEFAULT_ICONS_MANIFEST_REL
    this.iconsManifestPromise = null

    closeAll(this.loadedSkillIconPages)
    this.inflightSkillIconPages.clear()
    this.failedSkillIconPages.clear()
    this.tintedSkillIconCache.clear()
    this.skillIconsManifestState = 'idle'
    this.skillIconsManifest = null
    this.skillIconsManifestRelPath = null
    this.skillIconsManifestPromise = null

    closeAll(this.loadedSkillPanelImages)
    this.inflightSkillPanelImages.clear()
    this.failedSkillPanelImages.clear()
    this.skillPanelsManifestState = 'idle'
    this.skillPanelsManifest = null
    this.skillPanelsManifestRelPath = null
    this.skillPanelsManifestPromise = null

    closeAll(this.loadedSheets)
    this.inflightSheets.clear()
    this.failedSheets.clear()
    this.sheetsManifestState = 'idle'
    this.sheetsManifest = null
    this.sheetsManifestRelPath = null
    this.sheetsManifestPromise = null

    closeAll(this.loadedCursors)
    this.inflightCursors.clear()
    this.failedCursors.clear()
    this.cursorsManifestState = 'idle'
    this.cursorsManifest = null
    this.cursorsManifestRelPath = null
    this.cursorsManifestPromise = null

    closeAll(this.loadedAtlases)
    this.inflightAtlases.clear()
    this.failedAtlases.clear()
    this.atlasesManifestState = 'idle'
    this.atlasesManifest = null
    this.atlasesManifestRelPath = null
    this.atlasesManifestPromise = null

    closeAll(this.loadedFrontend)
    this.inflightFrontend.clear()
    this.failedFrontend.clear()
    this.frontendManifestState = 'idle'
    this.frontendManifest = null
    this.frontendManifestRelPath = null
    this.frontendManifestPromise = null

    closeAll(this.loadedAutomap)
    this.inflightAutomap.clear()
    this.failedAutomap.clear()
    this.automapManifestState = 'idle'
    this.automapManifest = null
    this.automapManifestRelPath = null
    this.automapManifestPromise = null
  }

  private notifyListeners(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn()
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private recordAssetFailure(assetKey: string, err: unknown): void {
    if (this.loggedFailureKeys.has(assetKey)) return
    this.loggedFailureKeys.add(assetKey)
    this.failedAssetsCount += 1
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[D2rUiAssetsService] Failed to load "${assetKey}": ${msg}`)
  }

  private toLoadedPage(decoded: DecodedUiImage): LoadedUiPage {
    return isPlainPixelSource(decoded.source)
      ? {
          source: decoded.source as unknown as CanvasImageSource,
          pixels: decoded.source.pixels,
          width: decoded.width,
          height: decoded.height,
          close: decoded.close,
        }
      : {
          source: decoded.source,
          pixels: null,
          width: decoded.width,
          height: decoded.height,
          close: decoded.close,
        }
  }

  private async ensureIconsManifestLoaded(): Promise<void> {
    if (!this.isItemIconsActive()) return
    if (this.iconsManifestState === 'ready' || this.iconsManifestState === 'error') return
    if (this.iconsManifestPromise !== null) return this.iconsManifestPromise

    const generation = this.loadGeneration
    const relPath = this.catalog?.itemIconsManifest ?? this.iconsManifestRelPath
    this.iconsManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.iconsManifestState = 'loading'

    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid itemIconsManifest path "${relPath}"`)
        const raw = await this.fetchQueue.fetchJson(url, 'no-cache')
        const validated = validateD2rHdItemIconsManifest(raw)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.iconsManifest = validated
        this.iconsManifestState = 'ready'
        this.iconRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.iconsManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.iconsManifestPromise = null
      }
    })()

    if (!settled) this.iconsManifestPromise = p
    return p
  }

  private ensureIconPageLoaded(pageIndex: number, pageFile: string): Promise<void> {
    const existing = this.inflightIconPages.get(pageIndex)
    if (existing !== undefined) return existing
    const generation = this.loadGeneration
    const url = resolveIconPageUrl(this.getAssetBaseUrl(), this.iconsManifestRelPath, pageFile)
    let settled = false
    const p = (async (): Promise<void> => {
      let decoded: DecodedUiImage | null = null
      try {
        if (!isValidD2rRelativeFile(pageFile)) throw new Error(`Invalid icon page path "${pageFile}"`)
        const bytes = await this.fetchQueue.fetchBytes(url)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        decoded = await this.decodeImage(bytes, inferImageMimeType(pageFile))
        if (generation !== this.loadGeneration || !this.config.enabled) {
          decoded.close?.()
          return
        }
        this.loadedIconPages.set(pageIndex, this.toLoadedPage(decoded))
        this.iconRevision += 1
        this.notifyListeners()
      } catch (err) {
        decoded?.close?.()
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.failedIconPages.add(pageIndex)
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.inflightIconPages.delete(pageIndex)
      }
    })()
    if (!settled) this.inflightIconPages.set(pageIndex, p)
    return p
  }

  private async ensureSkillIconsManifestLoaded(relPath: string): Promise<void> {
    if (!this.isSkillIconsActive()) return
    if (this.skillIconsManifestState === 'ready' || this.skillIconsManifestState === 'error') return
    if (this.skillIconsManifestPromise !== null) return this.skillIconsManifestPromise
    const generation = this.loadGeneration
    this.skillIconsManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.skillIconsManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid skillIconsManifest path "${relPath}"`)
        const raw = await this.fetchQueue.fetchJson(url, 'no-cache')
        const validated = validateD2rHdItemIconsManifest(raw)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.skillIconsManifest = validated
        this.skillIconsManifestState = 'ready'
        this.skillIconRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.skillIconsManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.skillIconsManifestPromise = null
      }
    })()
    if (!settled) this.skillIconsManifestPromise = p
    return p
  }

  private ensureSkillIconPageLoaded(pageIndex: number, pageFile: string): Promise<void> {
    const existing = this.inflightSkillIconPages.get(pageIndex)
    if (existing !== undefined) return existing
    const generation = this.loadGeneration
    const url = resolveIconPageUrl(this.getAssetBaseUrl(), this.skillIconsManifestRelPath ?? 'skills/skills-hd.json', pageFile)
    let settled = false
    const p = (async (): Promise<void> => {
      let decoded: DecodedUiImage | null = null
      try {
        if (!isValidD2rRelativeFile(pageFile)) throw new Error(`Invalid skill icon page path "${pageFile}"`)
        const bytes = await this.fetchQueue.fetchBytes(url)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        decoded = await this.decodeImage(bytes, inferImageMimeType(pageFile))
        if (generation !== this.loadGeneration || !this.config.enabled) {
          decoded.close?.()
          return
        }
        this.loadedSkillIconPages.set(pageIndex, this.toLoadedPage(decoded))
        this.skillIconRevision += 1
        this.notifyListeners()
      } catch (err) {
        decoded?.close?.()
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.failedSkillIconPages.add(pageIndex)
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.inflightSkillIconPages.delete(pageIndex)
      }
    })()
    if (!settled) this.inflightSkillIconPages.set(pageIndex, p)
    return p
  }

  private async ensureSkillPanelsManifestLoaded(relPath: string): Promise<void> {
    if (!this.isSkillPanelActive()) return
    if (this.skillPanelsManifestState === 'ready' || this.skillPanelsManifestState === 'error') return
    if (this.skillPanelsManifestPromise !== null) return this.skillPanelsManifestPromise
    const generation = this.loadGeneration
    this.skillPanelsManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.skillPanelsManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid skillPanelsManifest path "${relPath}"`)
        const raw = await this.fetchQueue.fetchJson(url, 'no-cache')
        const validated = validateD2rHdSkillPanelsManifest(raw)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.skillPanelsManifest = validated
        this.skillPanelsManifestState = 'ready'
        this.skillPanelRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.skillPanelsManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.skillPanelsManifestPromise = null
      }
    })()
    if (!settled) this.skillPanelsManifestPromise = p
    return p
  }

  private ensureSkillPanelImageLoaded(relFile: string): Promise<void> {
    const existing = this.inflightSkillPanelImages.get(relFile)
    if (existing !== undefined) return existing
    const generation = this.loadGeneration
    const url = resolveManifestSiblingUrl(
      this.getAssetBaseUrl(),
      this.skillPanelsManifestRelPath ?? 'skill-panels/manifest.json',
      relFile,
    )
    let settled = false
    const p = (async (): Promise<void> => {
      let decoded: DecodedUiImage | null = null
      try {
        if (!isValidD2rRelativeFile(relFile)) throw new Error(`Invalid skill panel image path "${relFile}"`)
        const bytes = await this.fetchQueue.fetchBytes(url)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        decoded = await this.decodeImage(bytes, inferImageMimeType(relFile))
        if (generation !== this.loadGeneration || !this.config.enabled) {
          decoded.close?.()
          return
        }
        this.loadedSkillPanelImages.set(relFile, this.toLoadedPage(decoded))
        this.skillPanelRevision += 1
        this.notifyListeners()
      } catch (err) {
        decoded?.close?.()
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.failedSkillPanelImages.add(relFile)
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.inflightSkillPanelImages.delete(relFile)
      }
    })()
    if (!settled) this.inflightSkillPanelImages.set(relFile, p)
    return p
  }

  private async ensureSheetsManifestLoaded(relPath: string): Promise<void> {
    if (!this.config.enabled) return
    if (this.sheetsManifestState === 'ready' || this.sheetsManifestState === 'error') return
    if (this.sheetsManifestPromise !== null) return this.sheetsManifestPromise
    const generation = this.loadGeneration
    this.sheetsManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.sheetsManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid sheetsManifest path "${relPath}"`)
        const validated = validateD2rUiSheetsManifest(await this.fetchQueue.fetchJson(url, 'no-cache'))
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.sheetsManifest = validated
        this.sheetsManifestState = 'ready'
        this.uiSheetRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.sheetsManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.sheetsManifestPromise = null
      }
    })()
    if (!settled) this.sheetsManifestPromise = p
    return p
  }

  private async ensureCursorsManifestLoaded(relPath: string): Promise<void> {
    if (!this.isCursorsActive()) return
    if (this.cursorsManifestState === 'ready' || this.cursorsManifestState === 'error') return
    if (this.cursorsManifestPromise !== null) return this.cursorsManifestPromise
    const generation = this.loadGeneration
    this.cursorsManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.cursorsManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid cursorsManifest path "${relPath}"`)
        const validated = validateD2rUiCursorsManifest(await this.fetchQueue.fetchJson(url, 'no-cache'))
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.cursorsManifest = validated
        this.cursorsManifestState = 'ready'
        this.uiSheetRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.cursorsManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.cursorsManifestPromise = null
      }
    })()
    if (!settled) this.cursorsManifestPromise = p
    return p
  }

  private async ensureAtlasesManifestLoaded(relPath: string): Promise<void> {
    if (!this.isPortraitsActive()) return
    if (this.atlasesManifestState === 'ready' || this.atlasesManifestState === 'error') return
    if (this.atlasesManifestPromise !== null) return this.atlasesManifestPromise
    const generation = this.loadGeneration
    this.atlasesManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.atlasesManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid atlasesManifest path "${relPath}"`)
        const validated = validateD2rUiAtlasesManifest(await this.fetchQueue.fetchJson(url, 'no-cache'))
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.atlasesManifest = validated
        this.atlasesManifestState = 'ready'
        this.uiSheetRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.atlasesManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.atlasesManifestPromise = null
      }
    })()
    if (!settled) this.atlasesManifestPromise = p
    return p
  }

  private async ensureFrontendManifestLoaded(relPath: string): Promise<void> {
    if (!this.isFrontendActive()) return
    if (this.frontendManifestState === 'ready' || this.frontendManifestState === 'error') return
    if (this.frontendManifestPromise !== null) return this.frontendManifestPromise
    const generation = this.loadGeneration
    this.frontendManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.frontendManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid frontendManifest path "${relPath}"`)
        const validated = validateD2rUiFrontendManifest(await this.fetchQueue.fetchJson(url, 'no-cache'))
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.frontendManifest = validated
        this.frontendManifestState = 'ready'
        this.uiSheetRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.frontendManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.frontendManifestPromise = null
      }
    })()
    if (!settled) this.frontendManifestPromise = p
    return p
  }

  private async ensureAutomapManifestLoaded(relPath: string): Promise<void> {
    if (!this.isAutomapActive()) return
    if (this.automapManifestState === 'ready' || this.automapManifestState === 'error') return
    if (this.automapManifestPromise !== null) return this.automapManifestPromise
    const generation = this.loadGeneration
    this.automapManifestRelPath = relPath
    const url = `${this.getAssetBaseUrl()}/${relPath}`
    this.automapManifestState = 'loading'
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        if (!isValidD2rRelativeFile(relPath)) throw new Error(`Invalid automapManifest path "${relPath}"`)
        const validated = validateD2rUiAutomapManifest(await this.fetchQueue.fetchJson(url, 'no-cache'))
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.automapManifest = validated
        this.automapManifestState = 'ready'
        this.uiSheetRevision += 1
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        this.automapManifestState = 'error'
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) this.automapManifestPromise = null
      }
    })()
    if (!settled) this.automapManifestPromise = p
    return p
  }

  private ensureSheetEntryLoaded(
    key: string,
    entry: D2rUiSheetEntry,
    manifestRel: string,
    loadedMap: Map<string, LoadedUiPage>,
    inflightMap: Map<string, Promise<void>>,
    failedSet: Set<string>,
    registerScaleMeta = true,
  ): Promise<void> {
    const existing = inflightMap.get(key)
    if (existing !== undefined) return existing
    const generation = this.loadGeneration
    const url = resolveManifestSiblingUrl(this.getAssetBaseUrl(), manifestRel, entry.file)
    let settled = false
    const p = (async (): Promise<void> => {
      let decoded: DecodedUiImage | null = null
      try {
        if (!isValidD2rRelativeFile(entry.file)) throw new Error(`Invalid UI sheet path "${entry.file}"`)
        const bytes = await this.fetchQueue.fetchBytes(url)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        decoded = await this.decodeImage(bytes, inferImageMimeType(entry.file))
        if (generation !== this.loadGeneration || !this.config.enabled) {
          decoded.close?.()
          return
        }
        const loaded = this.toLoadedPage(decoded)
        if (registerScaleMeta) {
          if (typeof HTMLImageElement === 'function' && loaded.source instanceof HTMLImageElement) {
            loaded.source.width = entry.logicalW
            loaded.source.height = entry.logicalH
          }
          registerD2rHdSheet(loaded.source, {
            scaleX: entry.scaleX,
            scaleY: entry.scaleY,
            logicalW: entry.logicalW,
            logicalH: entry.logicalH,
            physW: entry.physW,
            physH: entry.physH,
          })
        }
        loadedMap.set(key, loaded)
        this.uiSheetRevision += 1
        this.notifyListeners()
      } catch (err) {
        decoded?.close?.()
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        failedSet.add(key)
        this.recordAssetFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) inflightMap.delete(key)
      }
    })()
    if (!settled) inflightMap.set(key, p)
    return p
  }

  private extractSubPixels(page: LoadedUiPage, entry: D2rHdItemIconEntry): Uint8ClampedArray {
    const sub = new Uint8ClampedArray(entry.w * entry.h * 4)
    const pixels = page.pixels!
    for (let row = 0; row < entry.h; row += 1) {
      const py = entry.y + row
      if (py < 0 || py >= page.height) continue
      for (let col = 0; col < entry.w; col += 1) {
        const px = entry.x + col
        if (px < 0 || px >= page.width) continue
        const srcOff = (py * page.width + px) * 4
        const dstOff = (row * entry.w + col) * 4
        sub[dstOff] = pixels[srcOff] ?? 0
        sub[dstOff + 1] = pixels[srcOff + 1] ?? 0
        sub[dstOff + 2] = pixels[srcOff + 2] ?? 0
        sub[dstOff + 3] = pixels[srcOff + 3] ?? 0
      }
    }
    return sub
  }

  private putTintedPixels(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    w: number,
    h: number,
    tinted: Uint8ClampedArray,
  ): void {
    if (typeof ctx.createImageData === 'function') {
      const imgData = ctx.createImageData(w, h)
      imgData.data.set(tinted)
      ctx.putImageData(imgData, 0, 0)
    } else {
      ctx.putImageData({ data: tinted, width: w, height: h } as ImageData, 0, 0)
    }
  }

  private buildDyedIconCanvas(
    page: LoadedUiPage,
    entry: D2rHdItemIconEntry,
    dyeRgb: readonly [number, number, number],
  ): HTMLCanvasElement | OffscreenCanvas | null {
    const canvas = this.createCanvas(entry.w, entry.h)
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (ctx === null) return null
    if (page.pixels !== null) {
      this.putTintedPixels(ctx, entry.w, entry.h, tintRgbaPixelsLuminancePreserving(this.extractSubPixels(page, entry), dyeRgb))
      return canvas
    }
    ctx.clearRect(0, 0, entry.w, entry.h)
    ctx.drawImage(page.source, entry.x, entry.y, entry.w, entry.h, 0, 0, entry.w, entry.h)
    const imgData = ctx.getImageData(0, 0, entry.w, entry.h)
    imgData.data.set(tintRgbaPixelsLuminancePreserving(imgData.data, dyeRgb))
    ctx.putImageData(imgData, 0, 0)
    return canvas
  }

  private buildTintedSkillIconCanvas(
    page: LoadedUiPage,
    entry: D2rHdItemIconEntry,
    tint: Exclude<D2rSkillIconTint, 'none'>,
  ): HTMLCanvasElement | OffscreenCanvas | null {
    try {
      const canvas = this.createCanvas(entry.w, entry.h)
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
      if (ctx === null) return null
      if (page.pixels !== null) {
        this.putTintedPixels(ctx, entry.w, entry.h, tintSkillIconRgbaPixels(this.extractSubPixels(page, entry), tint))
        return canvas
      }
      ctx.clearRect(0, 0, entry.w, entry.h)
      ctx.drawImage(page.source, entry.x, entry.y, entry.w, entry.h, 0, 0, entry.w, entry.h)
      if (typeof ctx.getImageData === 'function' && typeof ctx.putImageData === 'function') {
        const imgData = ctx.getImageData(0, 0, entry.w, entry.h)
        imgData.data.set(tintSkillIconRgbaPixels(imgData.data, tint))
        ctx.putImageData(imgData, 0, 0)
        return canvas
      }
      return null
    } catch {
      return null
    }
  }
}

let globalD2rUiAssetsService: D2rUiAssetsService | null = null

export function getGlobalD2rUiAssetsService(): D2rUiAssetsService {
  if (globalD2rUiAssetsService === null) {
    globalD2rUiAssetsService = new D2rUiAssetsService()
  }
  return globalD2rUiAssetsService
}
