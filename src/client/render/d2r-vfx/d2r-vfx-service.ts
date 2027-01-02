/**
 * Runtime D2R HD Skill & Spell VFX Service (`src/client/render/d2r-vfx/d2r-vfx-service.ts`).
 *
 * Strictly decoupled from `d2r-ui` (zero cross-imports).
 * - Zero `fetch()` calls and zero GPU allocations while `config.enabled === false`.
 * - Owns its own independent catalog root (`public/d2r-vfx/catalog.json`), config,
 *   subscription bus, ref-counted `D2rVfxRenderer`, and `disposeRenderer()` lifecycle.
 * - Shares only the neutral `BoundedFetchQueue` (`../d2r-fetch-queue.ts`).
 */

import type { PkfxEffectDef } from '../../../common/d2r-vfx/pkfx-types.ts'
import {
  D2R_VFX_DEFAULT_BASE_URL,
  DEFAULT_D2R_VFX_CONFIG,
  isD2rVfxBindingActive,
  normalizeD2rVfxKey,
  validateD2rVfxCatalogManifest,
  validateD2rVfxPackManifest,
  type D2rVfxCatalogEntry,
  type D2rVfxCatalogLoadStatus,
  type D2rVfxCatalogManifest,
  type D2rVfxMeshMeta,
  type D2rVfxPackManifest,
  type D2rVfxRuntimeConfig,
  type D2rVfxTextureMeta,
} from '../../../common/d2r-vfx/vfx-manifest.ts'
import { BoundedFetchQueue, CancelledLoadError, type FetchPriority } from '../d2r-fetch-queue.ts'
import type { SpriteRenderer } from '../renderer.ts'
import type { D2rVfxRenderer } from './d2r-vfx-renderer.ts'

type D2rVfxRuntimeModule = typeof import('./d2r-vfx-runtime.ts')

let cachedD2rVfxRuntime: D2rVfxRuntimeModule | null = null
let cachedD2rVfxRuntimePromise: Promise<D2rVfxRuntimeModule> | null = null

const D2R_VFX_OWNER_ID = 'd2r-vfx-service'
const DEFAULT_MAX_CONCURRENT_FETCHES = 4
const MAX_PACK_RETRY_ATTEMPTS = 3
const PACK_RETRY_BASE_MS = 5000
const MAX_CATALOG_ENTRY_CACHE_PER_KIND = 4096
const PLAYER_CLASS_PACKS = new Set(['ama', 'ass', 'bar', 'dru', 'nec', 'pal', 'sor'])

interface FailedRetryRecord {
  attempts: number
  retryAfterMs: number
}

function ownProp<T>(obj: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (obj === undefined) return undefined
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined
}

function normalizePlayerClassPack(raw: string): string | null {
  const norm = normalizeD2rVfxKey(raw)
  if (PLAYER_CLASS_PACKS.has(norm)) return norm
  const prefix = norm.slice(0, 3)
  return PLAYER_CLASS_PACKS.has(prefix) ? prefix : null
}

export interface D2rVfxServiceOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly maxConcurrentFetches?: number | undefined
}

function resolveDefaultBaseUrl(): string {
  const rawBase = (import.meta as { readonly env?: { readonly BASE_URL?: string } }).env?.BASE_URL
  if (typeof rawBase !== 'string') return D2R_VFX_DEFAULT_BASE_URL
  const trimmed = rawBase.trim().replace(/\/+$/, '')
  if (trimmed.length === 0) return D2R_VFX_DEFAULT_BASE_URL
  return `${trimmed}${D2R_VFX_DEFAULT_BASE_URL}`
}

function normalizeBaseUrl(configured: string | undefined): string {
  if (typeof configured === 'string') {
    const trimmed = configured.trim().replace(/\/+$/, '')
    if (trimmed.length > 0) return trimmed
  }
  return resolveDefaultBaseUrl()
}

export class D2rVfxService {
  private readonly fetchQueue: BoundedFetchQueue
  private config: D2rVfxRuntimeConfig = DEFAULT_D2R_VFX_CONFIG
  private readonly listeners = new Set<() => void>()
  private loadGeneration = 0

  private catalogState: 'idle' | 'loading' | 'ready' | 'error' = 'idle'
  private catalogError: string | undefined
  private catalog: D2rVfxCatalogManifest | null = null
  private catalogPromise: Promise<void> | null = null

  private readonly packs = new Map<string, D2rVfxPackManifest>()
  private readonly packEffects = new Map<string, ReadonlyMap<string, PkfxEffectDef>>()
  private readonly textureMetaIndex = new Map<string, D2rVfxTextureMeta>()
  private readonly meshMetaIndex = new Map<string, D2rVfxMeshMeta>()
  private readonly inflightPacks = new Map<string, Promise<void>>()
  private readonly failedPacks = new Map<string, FailedRetryRecord>()
  private readonly activePlayerPacks = new Set<string>()
  private readonly loggedFailureKeys = new Set<string>()
  private readonly missileEntryCache = new Map<string, D2rVfxCatalogEntry | null>()
  private readonly overlayEntryCache = new Map<string, D2rVfxCatalogEntry | null>()
  private readonly monsterEntryCache = new Map<string, D2rVfxCatalogEntry | null>()
  private readonly playerStateEntryCache = new Map<string, D2rVfxCatalogEntry | null>()
  private activeVisualNoSkillCache = new WeakMap<D2rVfxCatalogEntry, boolean>()
  private activeVisualBySkillCache = new WeakMap<D2rVfxCatalogEntry, Map<string, boolean>>()
  private failedAssetsCount = 0

  private readonly renderers = new WeakMap<SpriteRenderer, D2rVfxRenderer>()
  private readonly liveRenderers = new Set<SpriteRenderer>()
  private readonly pendingRenderers = new Set<SpriteRenderer>()
  private runtimeHookedPromise: Promise<D2rVfxRuntimeModule> | null = null

  constructor(options: D2rVfxServiceOptions = {}) {
    const fetchImpl: typeof fetch | undefined =
      options.fetchImpl ??
      (typeof fetch === 'function' ? (input, init) => fetch(input, init) : undefined)
    this.fetchQueue = new BoundedFetchQueue(
      options.maxConcurrentFetches ?? DEFAULT_MAX_CONCURRENT_FETCHES,
      fetchImpl,
    )
  }

  getConfig(): D2rVfxRuntimeConfig {
    return this.config
  }

  setConfig(patch: Partial<D2rVfxRuntimeConfig>): void {
    const prev = this.config
    const nextAssetBaseUrl = 'assetBaseUrl' in patch ? patch.assetBaseUrl : prev.assetBaseUrl
    const next: D2rVfxRuntimeConfig = {
      enabled: patch.enabled ?? prev.enabled,
      qualityPreset: patch.qualityPreset ?? prev.qualityPreset,
      bloomEnabled: patch.bloomEnabled ?? prev.bloomEnabled,
      lightsEnabled: patch.lightsEnabled ?? prev.lightsEnabled,
      ...(nextAssetBaseUrl !== undefined ? { assetBaseUrl: nextAssetBaseUrl } : {}),
    }

    const unchanged =
      prev.enabled === next.enabled &&
      prev.qualityPreset === next.qualityPreset &&
      prev.bloomEnabled === next.bloomEnabled &&
      prev.lightsEnabled === next.lightsEnabled &&
      prev.assetBaseUrl === next.assetBaseUrl
    if (unchanged) return

    const baseUrlChanged = normalizeBaseUrl(prev.assetBaseUrl) !== normalizeBaseUrl(next.assetBaseUrl)
    this.config = next

    if (baseUrlChanged) {
      this.loadGeneration += 1
      this.runtimeHookedPromise = null
      this.fetchQueue.cancelPending()
      this.releaseAllRenderers()
      this.clearCpuCaches()
    } else if (prev.enabled && !next.enabled) {
      this.loadGeneration += 1
      this.runtimeHookedPromise = null
      this.fetchQueue.cancelPending()
      this.resetInflightLoaders()
      this.releaseAllRenderers()
    }

    if (next.enabled && cachedD2rVfxRuntime === null) {
      void this.ensureRuntimeLoaded().catch((err: unknown) => {
        this.recordFailure('d2r-vfx-runtime', err)
      })
    }

    this.notifyListeners()
  }

  resetToVanilla(): void {
    this.loadGeneration += 1
    this.runtimeHookedPromise = null
    this.fetchQueue.cancelPending()
    this.config = DEFAULT_D2R_VFX_CONFIG
    this.releaseAllRenderers()
    this.clearCpuCaches()
    this.notifyListeners()
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getCatalogStatus(): D2rVfxCatalogLoadStatus {
    let loadedEffects = 0
    for (const pack of this.packs.values()) {
      loadedEffects += pack.effectIds.length
    }
    return {
      state: this.catalogState,
      ...(this.catalogError !== undefined ? { error: this.catalogError } : {}),
      loadedPacks: this.packs.size,
      availablePacks: this.catalog !== null ? Object.keys(this.catalog.packs).length : 0,
      loadedEffects,
      failedAssets: this.failedAssetsCount,
    }
  }

  isActive(): boolean {
    return this.config.enabled
  }

  async ensureCatalogLoaded(): Promise<void> {
    if (!this.config.enabled) return
    if (this.catalogState === 'ready' || this.catalogState === 'error') return
    if (this.catalogPromise !== null) return this.catalogPromise

    const generation = this.loadGeneration
    const url = `${normalizeBaseUrl(this.config.assetBaseUrl)}/catalog.json`
    this.catalogState = 'loading'
    this.catalogError = undefined
    this.notifyListeners()

    let settled = false
    const p = (async (): Promise<void> => {
      try {
        const raw = await this.fetchQueue.fetchJson(url, 'no-cache')
        const validated = validateD2rVfxCatalogManifest(raw)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.catalog = validated
        this.catalogState = 'ready'
        this.catalogError = undefined
        this.clearLookupCaches()
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        const msg = err instanceof Error ? err.message : String(err)
        this.catalogState = 'error'
        this.catalogError = msg
        this.recordFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) {
          this.catalogPromise = null
        }
      }
    })()

    if (!settled) {
      this.catalogPromise = p
    }
    return p
  }

  async preloadForSession(actId: number, playerClasses: readonly string[]): Promise<void> {
    if (!this.config.enabled) return
    const generation = this.loadGeneration
    const classPacks: string[] = []
    for (let i = 0; i < playerClasses.length; i += 1) {
      const token = normalizePlayerClassPack(playerClasses[i]!)
      if (token !== null && !classPacks.includes(token)) {
        classPacks.push(token)
      }
    }
    this.activePlayerPacks.clear()
    for (let i = 0; i < classPacks.length; i += 1) {
      this.activePlayerPacks.add(classPacks[i]!)
    }

    await this.ensureCatalogLoaded()
    if (generation !== this.loadGeneration || !this.config.enabled || this.catalog === null) {
      return
    }

    const targets: string[] = ['common']
    for (let i = 0; i < classPacks.length; i += 1) {
      const c = classPacks[i]!
      if (!targets.includes(c)) targets.push(c)
    }
    const actNum = Math.trunc(actId)
    if (actNum >= 1 && actNum <= 5) {
      const actPack = `act${String(actNum)}`
      if (!targets.includes(actPack)) targets.push(actPack)
    }

    const loads: Promise<void>[] = []
    for (let i = 0; i < targets.length; i += 1) {
      const group = targets[i]!
      if (this.packs.has(group) || this.isPackRetryBlocked(group)) continue
      const packRel = ownProp(this.catalog.packs, group)
      if (packRel === undefined) continue
      const inflight = this.inflightPacks.get(group)
      if (inflight !== undefined) {
        loads.push(inflight)
      } else {
        loads.push(this.ensurePackLoaded(group, packRel))
      }
    }
    if (loads.length > 0) {
      await Promise.all(loads)
    }
  }

  resolveCatalogEntry(
    kind: 'missile' | 'overlay' | 'monster' | 'playerState',
    rawKey: string,
  ): D2rVfxCatalogEntry | null {
    if (!this.config.enabled) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalog === null) return null
    const cache =
      kind === 'missile'
        ? this.missileEntryCache
        : kind === 'overlay'
          ? this.overlayEntryCache
          : kind === 'playerState'
            ? this.playerStateEntryCache
            : this.monsterEntryCache
    const cached = cache.get(rawKey)
    if (cached !== undefined) return cached
    const norm = normalizeD2rVfxKey(rawKey)
    if (norm.length === 0) return null
    let entry: D2rVfxCatalogEntry | undefined
    if (kind === 'missile') {
      entry = ownProp(this.catalog.missiles, norm)
    } else if (kind === 'overlay') {
      entry = ownProp(this.catalog.overlays, norm)
    } else if (kind === 'playerState') {
      entry = ownProp(this.catalog.playerStates, norm)
    } else {
      entry = ownProp(this.catalog.monsters, norm)
    }
    if (entry === undefined) {
      if (cache.size >= MAX_CATALOG_ENTRY_CACHE_PER_KIND) cache.clear()
      cache.set(rawKey, null)
      return null
    }
    const resolved = this.resolveOrQueueEntryPack(entry)
    if (resolved !== null) {
      if (cache.size >= MAX_CATALOG_ENTRY_CACHE_PER_KIND) cache.clear()
      cache.set(rawKey, resolved)
    }
    return resolved
  }

  resolveTimelineEntry(
    domain: 'monster' | 'player',
    key: string,
    modeToken: string,
  ): D2rVfxCatalogEntry | null {
    if (!this.config.enabled) return null
    if (this.catalogState === 'idle') {
      void this.ensureCatalogLoaded()
      return null
    }
    if (this.catalog === null) return null
    const normKey = normalizeD2rVfxKey(key)
    const normMode = modeToken.trim().toUpperCase()
    if (normKey.length === 0 || normMode.length === 0) return null
    const table =
      domain === 'monster' ? this.catalog.monsterTimelines : this.catalog.playerTimelines
    const byMode = ownProp(table, normKey)
    const entry = ownProp(byMode, normMode)
    if (entry === undefined) return null
    return this.resolveOrQueueEntryPack(entry)
  }

  private isPackRetryBlocked(group: string): boolean {
    const rec = this.failedPacks.get(group)
    if (rec === undefined) return false
    if (rec.attempts >= MAX_PACK_RETRY_ATTEMPTS) return true
    return Date.now() < rec.retryAfterMs
  }

  private resolveOrQueueEntryPack(entry: D2rVfxCatalogEntry): D2rVfxCatalogEntry | null {
    if (this.catalog === null) return null
    if (this.isPackRetryBlocked(entry.pack)) return null
    if (!this.packs.has(entry.pack)) {
      const packRel = ownProp(this.catalog.packs, entry.pack)
      if (packRel !== undefined && !this.inflightPacks.has(entry.pack)) {
        void this.ensurePackLoaded(entry.pack, packRel)
      }
      return null
    }
    return entry
  }

  /**
   * Returns true if `entry` has at least one loaded active visual/light effect definition
   * (or is an intentional `hideVanillaOnly` companion entry). Prevents empty `.particles`
   * stubs (`layers.length === 0`, e.g. `vfx_dummy_suppress2doverlay`, `fx_ice_break_*`,
   * `vfx_bonearmor_cast`) from suppressing 1.13c sprites into invisibility.
   */
  hasActiveVisualEffect(
    entry: D2rVfxCatalogEntry,
    sourceSkill?: string,
    activeParts?: Readonly<Record<string, string>>,
  ): boolean {
    if (entry.hideVanillaOnly === true) return true
    const runtime = cachedD2rVfxRuntime
    if (runtime === null) return false
    const canMemoize = activeParts === undefined
    if (canMemoize) {
      if (sourceSkill === undefined) {
        const hit = this.activeVisualNoSkillCache.get(entry)
        if (hit !== undefined) return hit
      } else {
        const bySkill = this.activeVisualBySkillCache.get(entry)
        const hit = bySkill?.get(sourceSkill)
        if (hit !== undefined) return hit
      }
    }
    let active = false
    for (let i = 0; i < entry.entities.length; i += 1) {
      const b = entry.entities[i]!
      if (!isD2rVfxBindingActive(entry, b, sourceSkill)) continue
      if (!runtime.isD2rVfxUnitPartActive(b, activeParts)) continue
      const def = this.getEffectDef(entry.pack, b.effectId)
      if (def === null || def.layers.length === 0) continue
      for (let li = 0; li < def.layers.length; li += 1) {
        const layer = def.layers[li]!
        if (!layer.isVisible) continue
        for (let ri = 0; ri < layer.renderers.length; ri += 1) {
          const r = layer.renderers[ri]!
          if (
            r.props.enableRendering &&
            r.material !== 'Diablo_Sound' &&
            r.material !== 'Diablo_Stencil_Mesh'
          ) {
            active = true
            break
          }
        }
        if (active) break
      }
      if (active) break
    }
    if (canMemoize) {
      if (sourceSkill === undefined) {
        this.activeVisualNoSkillCache.set(entry, active)
      } else {
        let bySkill = this.activeVisualBySkillCache.get(entry)
        if (bySkill === undefined) {
          bySkill = new Map<string, boolean>()
          this.activeVisualBySkillCache.set(entry, bySkill)
        }
        bySkill.set(sourceSkill, active)
      }
    }
    return active
  }

  getEffectDef(pack: string, effectId: string): PkfxEffectDef | null {
    const map = this.packEffects.get(pack)
    if (map === undefined) return null
    return map.get(effectId) ?? null
  }

  getPackManifest(pack: string): D2rVfxPackManifest | null {
    return this.packs.get(pack) ?? null
  }

  findTextureMeta(texKey: string): { readonly url: string; readonly meta: D2rVfxTextureMeta } | null {
    const meta = this.textureMetaIndex.get(texKey)
    if (meta === undefined) return null
    return { url: `${normalizeBaseUrl(this.config.assetBaseUrl)}/${meta.file}`, meta }
  }

  findMeshMeta(meshKey: string): { readonly url: string; readonly meta: D2rVfxMeshMeta } | null {
    const meta = this.meshMetaIndex.get(meshKey)
    if (meta === undefined) return null
    return { url: `${normalizeBaseUrl(this.config.assetBaseUrl)}/${meta.file}`, meta }
  }

  fetchBytes(url: string, priority: FetchPriority = 'high'): Promise<Uint8Array> {
    return this.fetchQueue.fetchBytes(url, priority)
  }

  promoteFetch(url: string): void {
    this.fetchQueue.promote(url)
  }

  recordAssetFailure(key: string, err: unknown): void {
    if (err instanceof CancelledLoadError) return
    this.recordFailure(key, err)
  }

  private shouldPrewarmPackTextures(group: string): boolean {
    if (!PLAYER_CLASS_PACKS.has(group)) return false
    return this.activePlayerPacks.size === 0 || this.activePlayerPacks.has(group)
  }

  private ensureRuntimeLoaded(): Promise<D2rVfxRuntimeModule> {
    if (cachedD2rVfxRuntime !== null) {
      this.flushPendingRenderers(cachedD2rVfxRuntime)
      return Promise.resolve(cachedD2rVfxRuntime)
    }
    if (cachedD2rVfxRuntimePromise === null) {
      cachedD2rVfxRuntimePromise = import('./d2r-vfx-runtime.ts')
        .then((mod) => {
          cachedD2rVfxRuntime = mod
          return mod
        })
        .catch((err: unknown) => {
          cachedD2rVfxRuntimePromise = null
          throw err
        })
    }
    if (this.runtimeHookedPromise !== null) {
      return this.runtimeHookedPromise
    }
    const generation = this.loadGeneration
    const hooked = cachedD2rVfxRuntimePromise
      .then((mod) => {
        if (generation === this.loadGeneration && this.config.enabled) {
          const attached = this.flushPendingRenderers(mod)
          if (attached) {
            this.notifyListeners()
          }
        }
        return mod
      })
      .finally(() => {
        if (this.runtimeHookedPromise === hooked) {
          this.runtimeHookedPromise = null
        }
      })
    this.runtimeHookedPromise = hooked
    return hooked
  }

  private acquireAndAttachRenderer(
    renderer: SpriteRenderer,
    runtime: D2rVfxRuntimeModule,
  ): D2rVfxRenderer {
    let inst = this.renderers.get(renderer)
    if (inst === undefined || inst.isDisposed) {
      inst = runtime.acquireD2rVfxRenderer(renderer, D2R_VFX_OWNER_ID)
      inst.attachAssetProvider({
        getEffectDef: (pack, effectId) => this.getEffectDef(pack, effectId),
        findTextureMeta: (texKey) => this.findTextureMeta(texKey),
        findMeshMeta: (meshKey) => this.findMeshMeta(meshKey),
        fetchBytes: (url, priority) => this.fetchBytes(url, priority),
        promoteFetch: (url) => this.promoteFetch(url),
        recordAssetFailure: (key, err) => this.recordAssetFailure(key, err),
      })
      this.renderers.set(renderer, inst)
      this.liveRenderers.add(renderer)
      for (const [group, pack] of this.packs.entries()) {
        if (this.shouldPrewarmPackTextures(group)) {
          inst.prewarmAssets(Object.keys(pack.textures), [])
        }
      }
    }
    return inst
  }

  private flushPendingRenderers(runtime: D2rVfxRuntimeModule): boolean {
    if (this.pendingRenderers.size === 0) return false
    let attached = false
    for (const renderer of [...this.pendingRenderers]) {
      this.pendingRenderers.delete(renderer)
      if (!renderer.isDisposed && this.config.enabled) {
        this.acquireAndAttachRenderer(renderer, runtime)
        attached = true
      }
    }
    return attached
  }

  getVfxRenderer(renderer: SpriteRenderer): D2rVfxRenderer | null {
    if (!this.config.enabled || renderer.isDisposed) return null
    const runtime = cachedD2rVfxRuntime
    if (runtime === null) {
      this.pendingRenderers.add(renderer)
      void this.ensureRuntimeLoaded().catch((err: unknown) => {
        this.recordFailure('d2r-vfx-runtime', err)
      })
      return null
    }
    return this.acquireAndAttachRenderer(renderer, runtime)
  }

  disposeRenderer(renderer: SpriteRenderer): void {
    this.pendingRenderers.delete(renderer)
    const inst = this.renderers.get(renderer)
    if (inst !== undefined) {
      this.renderers.delete(renderer)
      cachedD2rVfxRuntime?.releaseD2rVfxRenderer(renderer, D2R_VFX_OWNER_ID)
    }
    this.liveRenderers.delete(renderer)
  }

  private async ensurePackLoaded(group: string, packRel: string): Promise<void> {
    const generation = this.loadGeneration
    const url = `${normalizeBaseUrl(this.config.assetBaseUrl)}/${packRel}`
    let settled = false
    const p = (async (): Promise<void> => {
      try {
        const [raw, runtime] = await Promise.all([
          this.fetchQueue.fetchJson(url, 'no-cache', 'high'),
          this.ensureRuntimeLoaded(),
        ])
        const validated = validateD2rVfxPackManifest(raw)
        const pvfxUrl = `${normalizeBaseUrl(this.config.assetBaseUrl)}/${validated.pvfxFile}`
        const pvfxBytes = await this.fetchQueue.fetchBytes(pvfxUrl, 'high')
        const effects = runtime.parsePvfxPack(pvfxBytes)
        if (generation !== this.loadGeneration || !this.config.enabled) return
        this.flushPendingRenderers(runtime)
        this.packs.set(group, validated)
        this.packEffects.set(group, effects)
        this.failedPacks.delete(group)
        this.clearLookupCaches()
        for (const [k, meta] of Object.entries(validated.textures)) {
          if (!this.textureMetaIndex.has(k)) this.textureMetaIndex.set(k, meta)
        }
        for (const [k, meta] of Object.entries(validated.meshes)) {
          if (!this.meshMetaIndex.has(k)) this.meshMetaIndex.set(k, meta)
        }
        if (this.shouldPrewarmPackTextures(group)) {
          const texKeys = Object.keys(validated.textures)
          for (const r of this.liveRenderers) {
            const inst = this.renderers.get(r)
            if (inst !== undefined && !inst.isDisposed) {
              inst.prewarmAssets(texKeys, [])
            }
          }
        }
        this.notifyListeners()
      } catch (err) {
        if (err instanceof CancelledLoadError || generation !== this.loadGeneration) return
        const prev = this.failedPacks.get(group)
        const attempts = (prev?.attempts ?? 0) + 1
        const delayMs = PACK_RETRY_BASE_MS * Math.pow(3, attempts - 1)
        this.failedPacks.set(group, { attempts, retryAfterMs: Date.now() + delayMs })
        this.recordFailure(url, err)
        this.notifyListeners()
      } finally {
        settled = true
        if (generation === this.loadGeneration) {
          this.inflightPacks.delete(group)
        }
      }
    })()
    if (!settled) {
      this.inflightPacks.set(group, p)
    }
    return p
  }

  private releaseAllRenderers(): void {
    this.pendingRenderers.clear()
    for (const renderer of [...this.liveRenderers]) {
      this.disposeRenderer(renderer)
    }
    this.liveRenderers.clear()
  }

  private resetInflightLoaders(): void {
    if (this.catalogState === 'loading') {
      this.catalogState = 'idle'
    }
    this.catalogPromise = null
    this.inflightPacks.clear()
  }

  private clearLookupCaches(): void {
    this.missileEntryCache.clear()
    this.overlayEntryCache.clear()
    this.monsterEntryCache.clear()
    this.playerStateEntryCache.clear()
    this.activeVisualNoSkillCache = new WeakMap<D2rVfxCatalogEntry, boolean>()
    this.activeVisualBySkillCache = new WeakMap<D2rVfxCatalogEntry, Map<string, boolean>>()
  }

  private clearCpuCaches(): void {
    this.catalogState = 'idle'
    this.catalogError = undefined
    this.catalog = null
    this.catalogPromise = null
    this.packs.clear()
    this.packEffects.clear()
    this.textureMetaIndex.clear()
    this.meshMetaIndex.clear()
    this.inflightPacks.clear()
    this.failedPacks.clear()
    this.activePlayerPacks.clear()
    this.loggedFailureKeys.clear()
    this.clearLookupCaches()
    this.failedAssetsCount = 0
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

  private recordFailure(key: string, err: unknown): void {
    if (this.loggedFailureKeys.has(key)) return
    this.loggedFailureKeys.add(key)
    this.failedAssetsCount += 1
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[D2rVfxService] Failed to load "${key}": ${msg}`)
  }
}

let globalD2rVfxService: D2rVfxService | null = null

export function getGlobalD2rVfxService(): D2rVfxService {
  if (globalD2rVfxService === null) {
    globalD2rVfxService = new D2rVfxService()
  }
  return globalD2rVfxService
}
