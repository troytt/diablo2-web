/**
 * Service Worker for Diablo II Web Client (`src/client/sw/sw.ts`).
 *
 * Implements:
 * - On-demand `cache-first` caching in Cache Storage (`d2web-assets-v1`) for loaded art/JSON/bin assets
 * - Per-file SHA-256 incremental cache invalidation driven by `asset-manifest.json`
 * - Strict 200-only response filter (never caches 206 Range, 304, 4xx, 5xx, or opaque responses)
 * - Direct pass-through for `.mpq` archives and HTTP `Range` requests (handled by `BrowserOpfsChunkCache`)
 * - Fail-fast manifest validation (never serves stale cached pack assets before a valid manifest is synced)
 */

import {
  diffAssetManifests,
  isCacheableAssetPath,
  normalizeAssetManifestPath,
  validateAssetManifest,
  type AssetManifest,
} from '../../common/pack-contract/index.ts'
import {
  ASSET_CACHE_NAME,
  META_CACHE_NAME,
  StoredManifestUrl,
  type CacheLike,
  type CacheStorageLike,
  type SwCacheStats,
  type SwClearCacheAck,
  type SwClientToWorkerMessage,
  type SwStatsAck,
  type SwSyncManifestAck,
} from './protocol.ts'

const IMMUTABLE_VITE_ASSET_RE = /^assets\/.+-[a-zA-Z0-9_-]{8,}\.(?:m?js|css|json|woff2?|ttf|otf)$/i
const STORED_MANIFEST_VERSION_URL = 'https://d2web.internal/__meta__/asset-manifest-version.txt'

/**
 * D15 Service Worker audio pre-cache policy:
 * Only `sound/packs/sfx-core.bin` is eligible for install/boot pre-caching.
 * Ambient packs, skill packs, monster packs, music `.webm`, and speech `.webm`
 * are cached on demand (`cache-first` upon first HTTP 200 fetch).
 */
export const PRECACHE_AUDIO_URLS_113C: readonly string[] = Object.freeze(['/sound/packs/sfx-core.bin'])
export const SW_PRECACHE_URLS: readonly string[] = PRECACHE_AUDIO_URLS_113C
export const PRECACHE_URLS: readonly string[] = PRECACHE_AUDIO_URLS_113C

export interface AssetCacheControllerOptions {
  readonly caches: CacheStorageLike
  readonly fetchFn: (input: Request | string, init?: RequestInit) => Promise<Response>
  readonly origin: string
  readonly onQuotaError?: ((url: string, err: unknown) => void) | undefined
}

/**
 * Returns true if the asset path is a Vite content-hashed immutable bundle (`assets/*-[hash].js|css|json`).
 */
export function isImmutableHashedAsset(urlOrPath: string): boolean {
  const norm = normalizeAssetManifestPath(urlOrPath)
  return IMMUTABLE_VITE_ASSET_RE.test(norm)
}

/**
 * Returns true if the request must bypass Service Worker Cache Storage interception:
 * - Non-GET requests
 * - Cross-origin requests
 * - Requests carrying a `Range` header (e.g. MPQ range reads)
 * - HTML navigation requests (`mode === 'navigate'`)
 * - `.mpq` files, `asset-manifest.json`, `sw.js`, `/d2net`, `/ws/`
 */
export function shouldBypassCache(request: Request, scopeOrigin: string): boolean {
  if (request.method !== 'GET') return true
  if (request.mode === 'navigate') return true
  if (request.headers.get('range') !== null || request.headers.get('Range') !== null) {
    return true
  }

  let parsed: URL
  try {
    parsed = new URL(request.url, scopeOrigin)
  } catch {
    return true
  }

  if (parsed.origin !== scopeOrigin) {
    return true
  }

  const normPath = normalizeAssetManifestPath(parsed.pathname)
  // Let the browser HTTP cache serve immutable hashed bundles directly without waking SW or waiting on manifest sync.
  if (IMMUTABLE_VITE_ASSET_RE.test(normPath)) {
    return true
  }
  // Avoid Cache Storage stream teeing for the huge ~20 MB DRLG bundle (throttles streaming in Chromium).
  if (normPath === 'drlg-bundle.bin' || normPath.endsWith('/drlg-bundle.bin')) {
    return true
  }

  return !isCacheableAssetPath(parsed.pathname)
}

/**
 * Returns true ONLY for full HTTP 200 OK non-opaque responses.
 * Never caches 206 Partial Content, 304 Not Modified, 4xx/5xx errors, or opaque responses.
 */
export function isCacheableResponse(response: Response): boolean {
  if (!response) return false
  if (response.status !== 200 || !response.ok) return false
  if (response.type === 'opaque' || response.type === 'error' || response.type === 'opaqueredirect') {
    return false
  }
  return true
}

/**
 * Returns true if the error thrown by `Cache.put()` is an actual storage quota error
 * (`QuotaExceededError` / `NS_ERROR_DOM_QUOTA_REACHED`) rather than a transient stream/network abort.
 */
export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = 'name' in err && typeof err.name === 'string' ? err.name : ''
  const message = 'message' in err && typeof err.message === 'string' ? err.message : ''
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(name) ||
    /quota/i.test(message)
  )
}

export class AssetCacheServiceWorkerController {
  private readonly caches: CacheStorageLike
  private readonly fetchFn: (input: Request | string, init?: RequestInit) => Promise<Response>
  private readonly origin: string
  private readonly onQuotaError?: ((url: string, err: unknown) => void) | undefined

  private activeManifest: AssetManifest | null = null
  private activeManifestVersion: string | null = null
  private manifestVersionChecked = false
  private manifestLoadPromise: Promise<AssetManifest | null> | null = null
  private manifestVersionLoadPromise: Promise<string | null> | null = null
  private assetCachePromise: Promise<CacheLike> | null = null
  private metaCachePromise: Promise<CacheLike> | null = null
  private syncInFlight: Promise<SwSyncManifestAck> | null = null
  private readonly inFlightFetches = new Map<string, { readonly promise: Promise<Response>; waiters: number }>()
  private readonly pendingCacheWrites = new Set<Promise<void>>()

  private cacheHits = 0
  private cacheMisses = 0
  private networkPassThroughs = 0
  private quotaErrors = 0

  constructor(options: AssetCacheControllerOptions) {
    this.caches = options.caches
    this.fetchFn = options.fetchFn
    this.origin = options.origin
    this.onQuotaError = options.onQuotaError
  }

  private openAssetCache(): Promise<CacheLike> {
    if (this.assetCachePromise === null) {
      this.assetCachePromise = this.caches.open(ASSET_CACHE_NAME).catch((err: unknown) => {
        this.assetCachePromise = null
        throw err
      })
    }
    return this.assetCachePromise
  }

  private openMetaCache(): Promise<CacheLike> {
    if (this.metaCachePromise === null) {
      this.metaCachePromise = this.caches.open(META_CACHE_NAME).catch((err: unknown) => {
        this.metaCachePromise = null
        throw err
      })
    }
    return this.metaCachePromise
  }

  private async loadStoredManifestVersion(): Promise<string | null> {
    if (this.activeManifestVersion !== null) return this.activeManifestVersion
    if (this.activeManifest !== null) {
      this.activeManifestVersion = this.activeManifest.version
      this.manifestVersionChecked = true
      return this.activeManifestVersion
    }
    if (this.manifestVersionChecked) return null
    if (this.manifestVersionLoadPromise !== null) return this.manifestVersionLoadPromise

    this.manifestVersionLoadPromise = (async () => {
      try {
        const metaCache = await this.openMetaCache()
        const versionRes = await metaCache.match(STORED_MANIFEST_VERSION_URL)
        if (versionRes) {
          const text = (await versionRes.text()).trim()
          if (text.length > 0) {
            this.activeManifestVersion = text
            this.manifestVersionChecked = true
            return text
          }
        }
        // Upgrade/legacy fallback when the full manifest exists without the sidecar version key.
        const full = await this.loadStoredManifest()
        this.manifestVersionChecked = true
        return full?.version ?? null
      } catch {
        return null
      } finally {
        this.manifestVersionLoadPromise = null
      }
    })()

    return this.manifestVersionLoadPromise
  }

  private async loadStoredManifest(): Promise<AssetManifest | null> {
    if (this.activeManifest) return this.activeManifest
    if (this.manifestLoadPromise) return this.manifestLoadPromise

    this.manifestLoadPromise = (async () => {
      try {
        const metaCache = await this.openMetaCache()
        const res = await metaCache.match(StoredManifestUrl)
        if (!res) return null
        const raw: unknown = await res.json()
        const validated = validateAssetManifest(raw)
        this.activeManifest = validated
        this.activeManifestVersion = validated.version
        this.manifestVersionChecked = true
        return validated
      } catch {
        return null
      } finally {
        this.manifestLoadPromise = null
      }
    })()

    return this.manifestLoadPromise
  }

  /**
   * Synchronizes a newly fetched `AssetManifest`, evicting ONLY cached entries whose
   * content hash changed or that were removed from the manifest.
   */
  private async flushPendingCacheWrites(): Promise<void> {
    while (this.pendingCacheWrites.size > 0) {
      await Promise.allSettled([...this.pendingCacheWrites])
    }
  }

  async syncManifest(rawManifest: unknown): Promise<SwSyncManifestAck> {
    const run = async (): Promise<SwSyncManifestAck> => {
      await this.flushPendingCacheWrites()

      // Fast path on reload: compare the tiny stored version key before reading,
      // validating every file entry, diffing, or re-stringifying the ~1 MB manifest.
      if (rawManifest !== null && typeof rawManifest === 'object' && !Array.isArray(rawManifest)) {
        const candidate = rawManifest as {
          readonly schema?: unknown
          readonly version?: unknown
          readonly totalFiles?: unknown
          readonly files?: unknown
        }
        if (
          candidate.schema === 1 &&
          typeof candidate.version === 'string' &&
          candidate.version.length > 0 &&
          candidate.files !== null &&
          typeof candidate.files === 'object' &&
          !Array.isArray(candidate.files)
        ) {
          const storedVersion = await this.loadStoredManifestVersion()
          if (storedVersion !== null && storedVersion === candidate.version) {
            const unchangedCount =
              typeof candidate.totalFiles === 'number' && Number.isFinite(candidate.totalFiles)
                ? candidate.totalFiles
                : Object.keys(candidate.files as Record<string, unknown>).length
            return {
              type: 'D2_SW_SYNC_MANIFEST_ACK',
              ok: true,
              version: candidate.version,
              evictedCount: 0,
              evictedPaths: [],
              unchangedCount,
            }
          }
        }
      }

      const nextManifest = validateAssetManifest(rawManifest)
      const prevManifest = await this.loadStoredManifest()

      const diff = diffAssetManifests(prevManifest, nextManifest)
      const assetCache = await this.openAssetCache()
      const evictedPaths: string[] = []

      if (prevManifest === null) {
        // First sync or recovered after meta reset: evict any cached pack/art asset
        // that is not present in nextManifest (except immutable hashed JS/CSS bundles).
        const keys = await assetCache.keys()
        for (const req of keys) {
          const normPath = normalizeAssetManifestPath(req.url)
          if (!isImmutableHashedAsset(normPath) && !(normPath in nextManifest.files)) {
            const deleted = await assetCache.delete(req)
            if (deleted) evictedPaths.push(normPath)
          }
        }
      } else if (diff.changedOrRemoved.length > 0) {
        const evictSet = new Set(diff.changedOrRemoved)
        const keys = await assetCache.keys()
        for (const req of keys) {
          const normPath = normalizeAssetManifestPath(req.url)
          if (evictSet.has(normPath)) {
            const deleted = await assetCache.delete(req)
            if (deleted) evictedPaths.push(normPath)
          }
        }
      }

      const metaCache = await this.openMetaCache()
      await Promise.all([
        metaCache.put(
          StoredManifestUrl,
          new Response(JSON.stringify(nextManifest), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
        metaCache.put(
          STORED_MANIFEST_VERSION_URL,
          new Response(nextManifest.version, {
            status: 200,
            headers: { 'Content-Type': 'text/plain' },
          }),
        ),
      ])
      this.activeManifest = nextManifest
      this.activeManifestVersion = nextManifest.version
      this.manifestVersionChecked = true

      return {
        type: 'D2_SW_SYNC_MANIFEST_ACK',
        ok: true,
        version: nextManifest.version,
        evictedCount: evictedPaths.length,
        evictedPaths,
        unchangedCount: diff.unchangedCount,
      }
    }

    const p = (this.syncInFlight ?? Promise.resolve()).then(run, run)
    this.syncInFlight = p
    try {
      return await p
    } finally {
      if (this.syncInFlight === p) {
        this.syncInFlight = null
      }
    }
  }

  /**
   * Clears all cached assets and stored manifest metadata.
   */
  async clearCache(): Promise<SwClearCacheAck> {
    await this.flushPendingCacheWrites()
    const assetCache = await this.openAssetCache()
    const keys = await assetCache.keys()
    const deletedEntries = keys.length
    await this.caches.delete(ASSET_CACHE_NAME)
    await this.caches.delete(META_CACHE_NAME)
    this.assetCachePromise = null
    this.metaCachePromise = null
    this.activeManifest = null
    this.activeManifestVersion = null
    this.manifestVersionChecked = false
    this.inFlightFetches.clear()
    this.cacheHits = 0
    this.cacheMisses = 0
    return {
      type: 'D2_SW_CLEAR_CACHE_ACK',
      ok: true,
      deletedEntries,
    }
  }

  /**
   * Returns current cache hit/miss and entry count statistics.
   */
  async getStats(): Promise<SwCacheStats> {
    const manifestVersion = await this.loadStoredManifestVersion()
    const assetCache = await this.openAssetCache()
    const keys = await assetCache.keys()
    return {
      manifestReady: manifestVersion !== null,
      manifestVersion,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      networkPassThroughs: this.networkPassThroughs,
      quotaErrors: this.quotaErrors,
      cachedAssetCount: keys.length,
    }
  }

  /**
   * Handles a `fetch` request with manifest-gated `cache-first` semantics.
   */
  async handleFetch(
    request: Request,
    waitUntil?: ((promise: Promise<unknown>) => void) | undefined,
  ): Promise<Response> {
    if (shouldBypassCache(request, this.origin)) {
      this.networkPassThroughs += 1
      return await this.fetchFn(request)
    }

    try {
      if (this.syncInFlight) {
        try {
          await this.syncInFlight
        } catch {
          // Sync failure handled below by manifestReady check
        }
      }

      const manifestVersion = await this.loadStoredManifestVersion()

      // Anti-Silent-Failure: if no valid manifest has been synced,
      // do not serve or populate potentially stale pack assets.
      if (manifestVersion === null) {
        this.networkPassThroughs += 1
        return await this.fetchFn(request)
      }

      const assetCache = await this.openAssetCache()
      const cached = await assetCache.match(request)
      if (cached) {
        this.cacheHits += 1
        return cached
      }

      const existingInFlight = this.inFlightFetches.get(request.url)
      if (existingInFlight) {
        this.cacheHits += 1
        existingInFlight.waiters += 1
        try {
          const shared = await existingInFlight.promise
          return existingInFlight.waiters > 1 ? shared.clone() : shared
        } finally {
          existingInFlight.waiters -= 1
        }
      }

      this.cacheMisses += 1
      const fetchAndCachePromise = (async (): Promise<Response> => {
        const response = await this.fetchFn(request)
        if (isCacheableResponse(response)) {
          const copyForCache = response.clone()
          const writePromise = assetCache.put(request, copyForCache).catch(async (err: unknown) => {
            await assetCache.delete(request).catch(() => false)
            this.quotaErrors += 1
            this.onQuotaError?.(request.url, err)
          })
          this.pendingCacheWrites.add(writePromise)
          void writePromise.finally(() => {
            this.pendingCacheWrites.delete(writePromise)
          })
          if (waitUntil !== undefined) {
            waitUntil(writePromise)
          } else {
            await writePromise
          }
        }
        return response
      })()

      const entry = { promise: fetchAndCachePromise, waiters: 1 }
      this.inFlightFetches.set(request.url, entry)
      try {
        const response = await fetchAndCachePromise
        if (this.inFlightFetches.get(request.url) === entry) {
          this.inFlightFetches.delete(request.url)
        }
        return entry.waiters > 1 ? response.clone() : response
      } finally {
        entry.waiters -= 1
        if (this.inFlightFetches.get(request.url) === entry) {
          this.inFlightFetches.delete(request.url)
        }
      }
    } catch (swErr) {
      // SW cache resilience fallback: any internal CacheStorage/manifest/SW failure
      // automatically falls through to direct network fetch instead of failing the request in the page.
      console.warn(`[d2web-sw] Cache handling error for ${request.url}, falling through to network:`, swErr)
      this.networkPassThroughs += 1
      return await this.fetchFn(request)
    }
  }

  /**
   * D15 pre-caches ONLY `/sound/packs/sfx-core.bin` into Cache Storage.
   * All other audio assets (ambient/skill/monster packs, music `.webm`, speech `.webm`)
   * are populated on-demand via `handleFetch()`.
   */
  async precacheCoreAudio(): Promise<void> {
    const assetCache = await this.openAssetCache()
    for (const relUrl of PRECACHE_AUDIO_URLS_113C) {
      const fullUrl = new URL(relUrl, this.origin || 'http://localhost').toString()
      const req = new Request(fullUrl, { method: 'GET' })
      const existing = await assetCache.match(req)
      if (existing) continue
      const res = await this.fetchFn(req)
      if (isCacheableResponse(res)) {
        try {
          await assetCache.put(req, res.clone())
        } catch (err) {
          this.quotaErrors += 1
          this.onQuotaError?.(req.url, err)
        }
      }
    }
  }

  async precache(): Promise<void> {
    await this.precacheCoreAudio()
  }

  /**
   * Handles a client `postMessage` command (`D2_SW_SYNC_MANIFEST`, `D2_SW_CLEAR_CACHE`, `D2_SW_GET_STATS`).
   */
  async handleMessage(
    msg: SwClientToWorkerMessage,
  ): Promise<SwSyncManifestAck | SwClearCacheAck | SwStatsAck> {
    if (!msg || typeof msg !== 'object' || !('type' in msg)) {
      throw new Error('Invalid Service Worker message')
    }
    switch (msg.type) {
      case 'D2_SW_SYNC_MANIFEST':
        return await this.syncManifest(msg.manifest)
      case 'D2_SW_CLEAR_CACHE':
        return await this.clearCache()
      case 'D2_SW_GET_STATS':
        return {
          type: 'D2_SW_STATS_ACK',
          ok: true,
          stats: await this.getStats(),
        }
    }
  }
}

interface SwExtendableEventLike extends Event {
  waitUntil(f: Promise<unknown>): void
}

interface SwFetchEventLike extends SwExtendableEventLike {
  readonly request: Request
  respondWith(r: Promise<Response> | Response): void
}

interface SwMessageEventLike extends SwExtendableEventLike {
  readonly data: unknown
  readonly ports: readonly MessagePort[]
}

interface SwGlobalScopeLike {
  readonly location: { readonly origin: string }
  readonly caches: CacheStorageLike
  readonly clients: { claim(): Promise<void> }
  skipWaiting(): Promise<void>
  addEventListener(type: string, listener: (event: Event) => void): void
}

function bindServiceWorkerGlobal(): void {
  if (typeof self === 'undefined') return
  const scope = self as unknown as Partial<SwGlobalScopeLike>
  if (
    typeof scope.skipWaiting !== 'function' ||
    !scope.clients ||
    typeof scope.clients.claim !== 'function' ||
    !scope.caches
  ) {
    return
  }

  const controller = new AssetCacheServiceWorkerController({
    caches: scope.caches,
    fetchFn: (input, init) => fetch(input, init),
    origin: scope.location?.origin ?? '',
    onQuotaError: (url, err) => {
      if (isQuotaExceededError(err)) {
        console.warn(`[d2web-sw] Cache Storage quota exceeded for ${url}:`, err)
      } else {
        console.warn(`[d2web-sw] Cache.put skipped due to transient network/stream error for ${url}:`, err)
      }
    },
  })

  scope.addEventListener!('install', (ev) => {
    const ext = ev as SwExtendableEventLike
    ext.waitUntil(scope.skipWaiting!())
  })

  scope.addEventListener!('activate', (ev) => {
    const ext = ev as SwExtendableEventLike
    ext.waitUntil(scope.clients!.claim())
  })

  scope.addEventListener!('fetch', (ev) => {
    const fetchEv = ev as SwFetchEventLike
    if (shouldBypassCache(fetchEv.request, scope.location?.origin ?? '')) {
      return
    }
    fetchEv.respondWith(
      controller
        .handleFetch(fetchEv.request, (promise) => {
          fetchEv.waitUntil(promise)
        })
        .catch(async (err: unknown) => {
          console.warn(
            `[d2web-sw] Unhandled handleFetch error for ${fetchEv.request.url}, falling back to network fetch:`,
            err,
          )
          return await fetch(fetchEv.request)
        }),
    )
  })

  scope.addEventListener!('message', (ev) => {
    const msgEv = ev as SwMessageEventLike
    const replyPort = msgEv.ports?.[0]
    const raw = msgEv.data as SwClientToWorkerMessage
    const work = controller
      .handleMessage(raw)
      .then((ack) => {
        replyPort?.postMessage(ack)
      })
      .catch((err: unknown) => {
        replyPort?.postMessage({
          type: 'D2_SW_SYNC_MANIFEST_ACK',
          ok: false,
          version: '',
          evictedCount: 0,
          evictedPaths: [],
          unchangedCount: 0,
          error: err instanceof Error ? err.message : String(err),
        } satisfies SwSyncManifestAck)
      })
    msgEv.waitUntil(work)
  })
}

bindServiceWorkerGlobal()
