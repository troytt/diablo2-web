import {
  appearanceKey,
  SORCERESS_PLAYER_MODES,
  SorceressLayerCompositor,
  type CharLayerAssetLoader,
  type PlayerClassToken,
  type SorceressAppearanceSpec,
} from '../../common/units/char-appearance.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import type { AtlasHandle, PagedAtlasFrame, SpriteRenderer } from '../render/renderer.ts'
import type { LoadedCharacter } from './entity-art-loader.ts'

type CharacterClipMeta = NonNullable<LoadedCharacter['clips']>[string]

/** Town idle/walk modes decoded immediately so first town entry renders without waiting on combat or wilderness clips. */
export const PAPERDOLL_PRIORITY_MODES = ['tn', 'tw'] as const

const PRIORITY_MODE_SET: ReadonlySet<string> = new Set(PAPERDOLL_PRIORITY_MODES)
const ALL_PLAYER_MODE_SET: ReadonlySet<string> = new Set<string>(SORCERESS_PLAYER_MODES)

const PREFERRED_COMBAT_ORDER = [
  'nu',
  'wl',
  'rn',
  'a1',
  'sc',
  'gh',
  'a2',
  's1',
  's2',
  's3',
  's4',
  'bl',
  'kk',
  'th',
  'dt',
  'dd',
] as const

const DEFERRED_COMBAT_MODES: readonly string[] = [
  ...PREFERRED_COMBAT_ORDER.filter((m) => ALL_PLAYER_MODE_SET.has(m) && !PRIORITY_MODE_SET.has(m)),
  ...SORCERESS_PLAYER_MODES.filter(
    (m) => !PRIORITY_MODE_SET.has(m) && !(PREFERRED_COMBAT_ORDER as readonly string[]).includes(m),
  ),
]

const DEFERRED_MODE_BATCH_SIZE = 1

interface IdleCallbackGlobalLike {
  readonly requestIdleCallback?: (cb: () => void, options?: { readonly timeout: number }) => number
}

function scheduleIdleSlice(fn: () => void): void {
  const ric = (globalThis as unknown as IdleCallbackGlobalLike).requestIdleCallback
  if (typeof ric === 'function') {
    ric(fn, { timeout: 500 })
    return
  }
  setTimeout(fn, 16)
}

function toPagedGroups(
  rawGroups: readonly (readonly (readonly [number, number, number, number, number?, number?])[])[],
  atlas: AtlasHandle,
): PagedAtlasFrame[][] {
  return rawGroups.map((group) =>
    group.map(([x, y, width, height, anchorX, anchorY]) => ({
      x,
      y,
      width,
      height,
      atlas,
      ...(anchorX !== undefined ? { anchorX } : {}),
      ...(anchorY !== undefined ? { anchorY } : {}),
    })),
  )
}

interface PaperdollAppearanceEntry {
  readonly key: string
  readonly classToken: PlayerClassToken
  readonly spec: SorceressAppearanceSpec
  readonly compositor: SorceressLayerCompositor
  readonly groups: PagedAtlasFrame[][]
  readonly clips: Record<string, CharacterClipMeta>
  readonly loadedModes: Set<string>
  readonly inFlightModes: Set<string>
  readonly pendingModes: string[]
  loaded: LoadedCharacter
  scheduled: boolean
  activeBatchCount: number
  allModesPromise: Promise<LoadedCharacter> | null
  allModesResolve: ((art: LoadedCharacter) => void) | null
}

export class PlayerPaperdollGpuCache {
  private readonly renderer: SpriteRenderer
  private readonly packBaseOrLoader: string | CharLayerAssetLoader
  private readonly sharedCompositorResolver: ((token: PlayerClassToken) => SorceressLayerCompositor) | undefined
  private readonly compositorsByClass = new Map<string, SorceressLayerCompositor>()
  private readonly loadedByKey = new Map<string, LoadedCharacter>()
  private readonly entriesByKey = new Map<string, PaperdollAppearanceEntry>()
  private readonly inflightByKey = new Map<string, Promise<LoadedCharacter | null>>()
  private readonly failedKeys = new Set<string>()
  private readonly lastActiveByUnitId = new Map<number, LoadedCharacter>()
  private readonly lastKeyByUnitId = new Map<number, string>()

  constructor(
    renderer: SpriteRenderer,
    packBaseOrLoader: string | CharLayerAssetLoader = '',
    sharedCompositorResolver?: (token: PlayerClassToken) => SorceressLayerCompositor,
  ) {
    this.renderer = renderer
    this.packBaseOrLoader = packBaseOrLoader
    this.sharedCompositorResolver = sharedCompositorResolver
  }

  private getCompositor(classToken: PlayerClassToken): SorceressLayerCompositor {
    const token = classToken.toLowerCase() as PlayerClassToken
    let comp = this.compositorsByClass.get(token)
    if (!comp) {
      comp =
        this.packBaseOrLoader === '' && this.sharedCompositorResolver !== undefined
          ? this.sharedCompositorResolver(token)
          : new SorceressLayerCompositor(this.packBaseOrLoader, token)
      this.compositorsByClass.set(token, comp)
    }
    return comp
  }

  getLoadedAppearanceKey(unitId: number): string | undefined {
    return this.lastKeyByUnitId.get(unitId)
  }

  hasLoadedAppearance(key: string): boolean {
    return this.loadedByKey.has(key)
  }

  hasLoadedMode(key: string, mode: string): boolean {
    const entry = this.entriesByKey.get(key)
    return entry !== undefined && entry.loadedModes.has(mode.trim().toLowerCase())
  }

  whenAllModesLoaded(key: string): Promise<LoadedCharacter | null> {
    const entry = this.entriesByKey.get(key)
    if (entry !== undefined) {
      if (entry.pendingModes.length === 0 && entry.activeBatchCount === 0) {
        return Promise.resolve(entry.loaded)
      }
      if (entry.allModesPromise === null) {
        entry.allModesPromise = new Promise<LoadedCharacter>((resolve) => {
          entry.allModesResolve = resolve
        })
      }
      this.scheduleNextBatch(entry)
      return entry.allModesPromise
    }
    const inflight = this.inflightByKey.get(key)
    if (inflight !== undefined) {
      return inflight.then((art) => (art === null ? null : this.whenAllModesLoaded(key)))
    }
    return Promise.resolve(null)
  }

  private maybeResolveAllModes(entry: PaperdollAppearanceEntry): void {
    if (entry.pendingModes.length === 0 && entry.activeBatchCount === 0 && entry.allModesResolve !== null) {
      const resolve = entry.allModesResolve
      entry.allModesResolve = null
      resolve(entry.loaded)
    }
  }

  private async compositeAndMergeModes(
    entry: PaperdollAppearanceEntry,
    modes: readonly string[],
  ): Promise<void> {
    const toLoad = modes.filter((m) => !entry.loadedModes.has(m) && !entry.inFlightModes.has(m))
    if (toLoad.length === 0) {
      this.maybeResolveAllModes(entry)
      return
    }
    for (const m of toLoad) entry.inFlightModes.add(m)
    entry.activeBatchCount += 1
    try {
      const batch = await entry.compositor.composite(entry.spec, toLoad)
      const batchHandle = this.renderer.addIndexedAtlas(batch.r8, batch.width, batch.height)
      const groupOffset = entry.groups.length
      for (const group of toPagedGroups(batch.groups, batchHandle)) {
        entry.groups.push(group)
      }
      for (const [mode, meta] of Object.entries(batch.clips)) {
        entry.clips[mode] = { ...meta, group: meta.group + groupOffset }
        entry.loadedModes.add(mode)
      }
      entry.loaded = {
        ...entry.loaded,
        members: entry.loaded.members + batch.members,
      }
      this.loadedByKey.set(entry.key, entry.loaded)
      for (const [uid, mappedKey] of this.lastKeyByUnitId) {
        if (mappedKey === entry.key) {
          this.lastActiveByUnitId.set(uid, entry.loaded)
        }
      }
    } catch (err) {
      if (entry.classToken === 'so' || typeof this.packBaseOrLoader !== 'string') {
        reportMissingArt(
          'player-paperdoll',
          `${entry.key}:${toLoad.join(',')}`,
          `Failed to composite deferred character (${entry.classToken}) modes [${toLoad.join(',')}]: ${(err as Error).message}`,
        )
      }
    } finally {
      for (const m of toLoad) entry.inFlightModes.delete(m)
      entry.activeBatchCount -= 1
      this.maybeResolveAllModes(entry)
    }
  }

  private scheduleNextBatch(entry: PaperdollAppearanceEntry): void {
    if (entry.scheduled || entry.pendingModes.length === 0) return
    entry.scheduled = true
    scheduleIdleSlice(() => {
      entry.scheduled = false
      const slice = entry.pendingModes.splice(0, DEFERRED_MODE_BATCH_SIZE)
      if (slice.length === 0) {
        this.maybeResolveAllModes(entry)
        return
      }
      void this.compositeAndMergeModes(entry, slice).then(() => {
        if (entry.pendingModes.length > 0) {
          this.scheduleNextBatch(entry)
        }
      })
    })
  }

  private prioritizeMode(entry: PaperdollAppearanceEntry, rawMode: string | undefined): void {
    if (!rawMode) return
    const mode = rawMode.trim().toLowerCase()
    if (!ALL_PLAYER_MODE_SET.has(mode) || entry.loadedModes.has(mode) || entry.inFlightModes.has(mode)) {
      return
    }
    const idx = entry.pendingModes.indexOf(mode)
    if (idx >= 0) {
      entry.pendingModes.splice(idx, 1)
    }
    void this.compositeAndMergeModes(entry, [mode])
  }

  ensureAppearance(
    spec: SorceressAppearanceSpec,
    unitId?: number,
    keyOverride?: string,
    requestedMode?: string,
  ): Promise<LoadedCharacter | null> {
    const key = keyOverride ?? appearanceKey(spec)
    const existing = this.loadedByKey.get(key)
    if (existing !== undefined) {
      if (unitId !== undefined) {
        this.lastActiveByUnitId.set(unitId, existing)
        this.lastKeyByUnitId.set(unitId, key)
      }
      const entry = this.entriesByKey.get(key)
      if (entry !== undefined) {
        this.prioritizeMode(entry, requestedMode)
      }
      return Promise.resolve(existing)
    }
    if (this.failedKeys.has(key)) {
      return Promise.resolve(null)
    }
    const inflight = this.inflightByKey.get(key)
    if (inflight !== undefined) {
      return inflight.then(art => {
        if (art !== null) {
          if (unitId !== undefined) {
            this.lastActiveByUnitId.set(unitId, art)
            this.lastKeyByUnitId.set(unitId, key)
          }
          const entry = this.entriesByKey.get(key)
          if (entry !== undefined) {
            this.prioritizeMode(entry, requestedMode)
          }
        }
        return art
      })
    }
    const classToken = (spec.classToken ?? 'so').toLowerCase() as PlayerClassToken
    const normalizedRequested = requestedMode?.trim().toLowerCase()
    const initialModes: string[] = [...PAPERDOLL_PRIORITY_MODES]
    if (
      normalizedRequested &&
      ALL_PLAYER_MODE_SET.has(normalizedRequested) &&
      !PRIORITY_MODE_SET.has(normalizedRequested)
    ) {
      initialModes.push(normalizedRequested)
    }
    const initialModeSet = new Set(initialModes)
    const deferredModes = DEFERRED_COMBAT_MODES.filter((m) => !initialModeSet.has(m))

    const promise = (async (): Promise<LoadedCharacter | null> => {
      try {
        const compositor = this.getCompositor(classToken)
        const composited = await compositor.composite(spec, initialModes)
        const handle = this.renderer.addIndexedAtlas(
          composited.r8,
          composited.width,
          composited.height,
        )
        const groups = toPagedGroups(composited.groups, handle)
        const clips: Record<string, CharacterClipMeta> = { ...composited.clips }
        const loadedModes = new Set<string>(Object.keys(composited.clips))
        const pendingModes = deferredModes.filter((m) => !loadedModes.has(m))
        const fallbackClip = clips.nu ?? clips.tn ?? clips.wl ?? Object.values(clips)[0]
        if (fallbackClip !== undefined) {
          for (const pending of pendingModes) {
            clips[pending] = fallbackClip
          }
        }
        const loaded: LoadedCharacter = {
          handle,
          groups,
          directions: composited.directions,
          walk: composited.walk,
          stand: composited.stand,
          members: composited.members,
          clips,
        }
        const entry: PaperdollAppearanceEntry = {
          key,
          classToken,
          spec,
          compositor,
          groups,
          clips,
          loadedModes,
          inFlightModes: new Set<string>(),
          pendingModes,
          loaded,
          scheduled: false,
          activeBatchCount: 0,
          allModesPromise: null,
          allModesResolve: null,
        }
        this.entriesByKey.set(key, entry)
        this.loadedByKey.set(key, loaded)
        if (unitId !== undefined) {
          this.lastActiveByUnitId.set(unitId, loaded)
          this.lastKeyByUnitId.set(unitId, key)
        }
        if (pendingModes.length > 0) {
          this.scheduleNextBatch(entry)
        }
        return loaded
      } catch (err) {
        this.failedKeys.add(key)
        if (classToken === 'so' || typeof this.packBaseOrLoader !== 'string') {
          reportMissingArt(
            'player-paperdoll',
            key,
            `Failed to composite character (${classToken}) paperdoll (${key}): ${(err as Error).message}`,
          )
        }
        return null
      } finally {
        this.inflightByKey.delete(key)
      }
    })()
    this.inflightByKey.set(key, promise)
    return promise
  }

  getCharacterArt(
    spec: SorceressAppearanceSpec,
    unitId?: number,
    keyOverride?: string,
    requestedMode?: string,
  ): LoadedCharacter | 'loading' | null {
    const key = keyOverride ?? appearanceKey(spec)
    const cached = this.loadedByKey.get(key)
    if (cached !== undefined) {
      if (unitId !== undefined) {
        this.lastActiveByUnitId.set(unitId, cached)
        this.lastKeyByUnitId.set(unitId, key)
      }
      const entry = this.entriesByKey.get(key)
      if (entry !== undefined) {
        this.prioritizeMode(entry, requestedMode)
      }
      return cached
    }
    if (this.failedKeys.has(key)) {
      return null
    }
    void this.ensureAppearance(spec, unitId, key, requestedMode)
    if (unitId !== undefined) {
      const prev = this.lastActiveByUnitId.get(unitId)
      if (prev !== undefined) {
        return prev
      }
    }
    return 'loading'
  }
}

const paperdollGpuCacheByRenderer = new WeakMap<SpriteRenderer, PlayerPaperdollGpuCache>()

export function getPlayerPaperdollGpuCache(
  renderer: SpriteRenderer,
  packBaseOrLoader?: string | CharLayerAssetLoader,
  sharedCompositorResolver?: (token: PlayerClassToken) => SorceressLayerCompositor,
): PlayerPaperdollGpuCache {
  let cache = paperdollGpuCacheByRenderer.get(renderer)
  if (!cache || packBaseOrLoader !== undefined) {
    cache = new PlayerPaperdollGpuCache(renderer, packBaseOrLoader, sharedCompositorResolver)
    paperdollGpuCacheByRenderer.set(renderer, cache)
  }
  return cache
}
