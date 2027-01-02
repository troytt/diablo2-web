/**
 * Client asset preloading, character art staleness eviction, and D2R VFX / 1-hop area warming.
 */

import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import type { BackdropManifestData } from '../../common/pack-contract/backdrop-manifest.ts'
import {
  PLAYER_CLASS_TOKENS,
  resolveCharacterAppearance,
  type EquippedAppearanceInput,
} from '../../common/units/char-appearance.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import {
  allowAllAvatarComposites,
  buildAvatarSpecFromStatstring,
  getSharedClassLayerCompositor,
  releaseUnselectedAvatarComposites,
} from '../frontend/avatar-compositor.ts'
import { CAMPFIRE_CLASS_SPECS, type BnetFlowState } from '../frontend/flow-state.ts'
import { getTblLang } from '../i18n/lang.ts'
import type { SceneMotionSmoother } from '../loop/scene-motion-smoothing.ts'
import type { MapService } from '../map/map-service.ts'
import { getGlobalD2rVfxService } from '../render/d2r-vfx/d2r-vfx-service.ts'
import type { LoadedMonsterArt } from '../render/monster-art.ts'
import type { AtlasHandle } from '../render/renderer.ts'
import { loadBackdropAssets } from '../scene/backdrop-assets.ts'
import {
  DEFAULT_BASES,
  loadCharacterArt,
  type LoadedCharacter,
  type PackedEntityCatalogIndex,
} from '../scene/entity-art-loader.ts'
import { loadItemsAtlas } from '../scene/ground-item-renderer.ts'
import {
  loadMissileArtMap,
  loadOverlayArtMap,
  type LoadedMissileArt,
  type LoadedOverlayArt,
} from '../scene/missile-overlay-renderer.ts'
import {
  clearWorldRendererTransientState,
  getPlayerPaperdollGpuCache,
  resolveD2rPlayerClassToken,
} from '../scene/world-renderer.ts'
import type { OnlineSession } from '../session/online-session.ts'
import { getAssetCacheStatus } from '../sw/register.ts'
import type { Toolbar } from '../toolbar/toolbar.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import { loadWeatherAssetsSafe } from '../weather/weather-assets.ts'
import type { PlayAppAssetPreloader, PlayAppGpuResources, PlayAppState } from './app-types.ts'
import { ensureAllInGameExternalDataLoaded } from './external-data-loaders.ts'

const NEIGHBOR_AREA_PRELOAD_DELAY_MS = 2000
const NEIGHBOR_AREA_TILE_WAIT_RETRY_MS = 500
const NEIGHBOR_AREA_TILE_WAIT_MAX_RETRIES = 20

/**
 * Canonical 1.13c `CharStats.txt` (`item1`/`item1loc`, `item2`/`item2loc`) starter equipment per hero token,
 * used to prewarm the in-game paperdoll WebGL atlas for newly created characters in the lobby before
 * entering Rogue Encampment.
 */
const STARTER_EQUIP_BY_HERO_TOKEN: Readonly<Record<string, EquippedAppearanceInput>> = {
  am: { weapon1: 'jav', weapon2: 'buc' },
  so: { weapon1: 'sst' },
  ne: { weapon1: 'wnd' },
  pa: { weapon1: 'ssd', weapon2: 'buc' },
  ba: { weapon1: 'hax', weapon2: 'buc' },
  dz: { weapon1: 'clb', weapon2: 'buc' },
  ai: { weapon1: 'ktr', weapon2: 'buc' },
}

export interface CreateAssetPreloaderDeps {
  readonly state: PlayAppState
  readonly session: OnlineSession
  readonly mapService: MapService
  readonly getGpu: () => PlayAppGpuResources | null
  readonly ensureGpu: () => PlayAppGpuResources
  readonly waitForGpu: () => Promise<PlayAppGpuResources | null>
  readonly expediteGpu: () => void
  readonly ensureBakedUiManifest: () => Promise<void>
  readonly onExternalDataLoaded?: (() => void) | undefined
  readonly startMapBundleLoad: () => void
  readonly ensureFrontendSecondaryLoaded: () => Promise<void>
  readonly minimap: Minimap
  readonly hudManager: HudManager
  readonly toolbar: Toolbar
  readonly motionSmoother: SceneMotionSmoother
  readonly bootDisposers: (() => void)[]
}

export function createAssetPreloader(deps: CreateAssetPreloaderDeps): PlayAppAssetPreloader {
  const {
    state,
    session,
    mapService,
    getGpu,
    ensureGpu,
    waitForGpu,
    expediteGpu,
    ensureBakedUiManifest,
    onExternalDataLoaded,
    startMapBundleLoad,
    ensureFrontendSecondaryLoaded,
    minimap,
    hudManager,
    toolbar,
    motionSmoother,
    bootDisposers,
  } = deps

  const characterArtByToken = new Map<string, LoadedCharacter>()
  const characterArtInflight = new Map<string, Promise<void>>()
  const failedCharacterArtTokens = new Set<string>()
  const monsterArtMap = new Map<string, LoadedMonsterArt>()
  let missileArtMap = new Map<string, LoadedMissileArt>()
  let overlayArtMap = new Map<string, LoadedOverlayArt>()
  let itemsAtlasHandle: AtlasHandle | undefined
  let backdropAssets: BackdropManifestData | null = null
  let inGameAssetsPromise: Promise<void> | null = null

  /** Own class animation pack is requested exactly once per level entry. */
  let ownHeroArtKicked = false
  /** #954: the played class token — its pack is never staleness-evicted (fallback art insurance). */
  let ownHeroClassToken: string | undefined
  /** Deduplication key for lobby character asset preloading (#1024). */
  let lastPreloadedLobbyHeroSig: string | null = null
  let lastReleasedLobbyAvatarToken: string | null = null
  /** Scalar deduplication tuple for topological 1-hop level-graph asset preloading (#1025). */
  let lastPreloadedAreaSeed = Number.NaN
  let lastPreloadedAreaDiff = -1
  let lastPreloadedAreaId = -1
  let lastPreloadedAreaHasView = false
  let lastPreloadedD2rVfxSig: string | null = null
  let lastPreloadedD2rVfxFrame = -1
  let neighborPreloadTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * On-demand hero animation pack loader (`char-<token>.r8`, one per class).
   * Original 1.13c only loads the played class at level entry; the remaining
   * classes stream in the first time an in-world unit actually needs them
   * (other players joining, Dopplezon/Valkyrie/Shadow disguises).
   * Hard-failed tokens are reported once and never retried (Anti-Silent-Failure).
   */
  const ensureCharacterArt = (token: string): Promise<void> => {
    const heroToken = token.trim().toLowerCase()
    if (!(PLAYER_CLASS_TOKENS as readonly string[]).includes(heroToken)) return Promise.resolve()
    if (characterArtByToken.has(heroToken) || failedCharacterArtTokens.has(heroToken)) {
      return Promise.resolve()
    }
    let inflight = characterArtInflight.get(heroToken)
    if (inflight === undefined) {
      const { renderer } = ensureGpu()
      inflight = loadCharacterArt(DEFAULT_BASES, null, renderer, '', 1, heroToken)
        .then((art) => {
          if (art !== null) {
            characterArtByToken.set(heroToken, art)
            characterArtByToken.set(heroToken.toUpperCase(), art)
          } else {
            failedCharacterArtTokens.add(heroToken)
            reportMissingArt('player', heroToken, `Character art not found for token=${heroToken}`)
          }
        })
        .catch((err: unknown) => {
          failedCharacterArtTokens.add(heroToken)
          reportMissingArt('player', heroToken, String(err))
        })
        .finally(() => {
          characterArtInflight.delete(heroToken)
        })
      characterArtInflight.set(heroToken, inflight)
    }
    return inflight
  }

  // #954 retention: track which class packs an actual draw resolved this
  // frame. Packs no unit has needed for 2 minutes are evicted (both case keys
  // point at the same LoadedCharacter). Present players/summons refresh their
  // token every frame, so this never touches packs that are on screen —
  // an evicted class simply streams back via ensureCharacterArt (the same
  // lazy path vanilla uses when another player joins).
  const CHARACTER_ART_STALE_MS = 120_000
  const CHARACTER_ART_SWEEP_INTERVAL_MS = 30_000
  const characterArtLastUseMs = new Map<string, number>()
  let lastCharacterArtSweepMs = 0
  const noteCharacterArtUse = (token: string): void => {
    characterArtLastUseMs.set(token, performance.now())
  }
  const sweepStaleCharacterArt = (nowMs: number): void => {
    if (nowMs - lastCharacterArtSweepMs < CHARACTER_ART_SWEEP_INTERVAL_MS) return
    lastCharacterArtSweepMs = nowMs
    for (const [token, lastUseMs] of characterArtLastUseMs) {
      if (token === ownHeroClassToken) continue
      if (nowMs - lastUseMs < CHARACTER_ART_STALE_MS) continue
      characterArtLastUseMs.delete(token)
      const art = characterArtByToken.get(token)
      characterArtByToken.delete(token)
      characterArtByToken.delete(token.toUpperCase())
      if (art !== undefined) getGpu()?.renderer.deleteAtlas(art.handle)
    }
  }

  const clearPendingNeighborPreload = (): void => {
    lastPreloadedAreaSeed = Number.NaN
    lastPreloadedAreaDiff = -1
    lastPreloadedAreaId = -1
    lastPreloadedAreaHasView = false
    lastPreloadedD2rVfxSig = null
    lastPreloadedD2rVfxFrame = -1
    if (neighborPreloadTimer !== null) {
      clearTimeout(neighborPreloadTimer)
      neighborPreloadTimer = null
    }
  }

  const preloadD2rVfxForActiveSession = (actIdOverride?: number): void => {
    const vfxSvc = getGlobalD2rVfxService()
    if (!vfxSvc.isActive()) {
      lastPreloadedD2rVfxSig = null
      lastPreloadedD2rVfxFrame = -1
      return
    }
    const worldFrame = session.world.frameCount
    if (actIdOverride === undefined && lastPreloadedD2rVfxSig !== null && worldFrame === lastPreloadedD2rVfxFrame) {
      return
    }
    lastPreloadedD2rVfxFrame = worldFrame
    const activeAreaId =
      session.world.areaId > 0 ? session.world.areaId : (mapService.getActiveAreaId() ?? 0)
    // `LevelView.act` and `session.world.act` are 0-based (`0..4`), whereas
    // `D2rVfxService.preloadForSession` expects 1-based `actId` (`1..5`).
    const loadedAct0 =
      activeAreaId > 0 ? mapService.getLoadedLevelView(activeAreaId)?.act : undefined
    const loadedActId = loadedAct0 !== undefined ? loadedAct0 + 1 : undefined
    const rawAct =
      loadedActId ??
      actIdOverride ??
      (session.world.act >= 0 ? session.world.act + 1 : undefined) ??
      state.lastRenderSnapshot?.actId ??
      1
    const actId = Math.max(1, Math.min(5, Math.trunc(rawAct)))

    const classTokens: string[] = []
    const addClass = (classId: number, token: string): void => {
      const resolved = resolveD2rPlayerClassToken(classId, token)
      if (resolved !== null && !classTokens.includes(resolved)) {
        classTokens.push(resolved)
      }
    }
    if (session.world.selfId > 0) {
      addClass(session.world.self.charClass ?? -1, ownHeroClassToken ?? '')
    } else if (ownHeroClassToken !== undefined) {
      addClass(-1, ownHeroClassToken)
    }
    for (const u of session.world.units.playerUnits()) {
      addClass(u.classId, '')
    }
    classTokens.sort()
    const sig = `${String(actId)}:${classTokens.join(',')}`
    if (sig === lastPreloadedD2rVfxSig) return
    lastPreloadedD2rVfxSig = sig
    void vfxSvc.preloadForSession(actId, classTokens)
  }

  bootDisposers.push(
    getGlobalD2rVfxService().subscribe(() => {
      lastPreloadedD2rVfxFrame = -1
      if (!getGlobalD2rVfxService().isActive()) {
        lastPreloadedD2rVfxSig = null
      } else if (state.inGameView) {
        preloadD2rVfxForActiveSession()
      }
    }),
  )

  const releaseInGameSceneCaches = (): void => {
    clearPendingNeighborPreload()
    state.lastRenderSnapshot = null
    lastPreloadedD2rVfxSig = null
    motionSmoother.reset()
    clearWorldRendererTransientState()
    const gpu = getGpu()
    if (gpu !== null) {
      getGlobalD2rVfxService().disposeRenderer(gpu.renderer)
      gpu.entityArtCache.clear()
      gpu.tileGpuCache.retainPages([])
    }
    mapService.resetSession()
  }

  /**
   * Topological 1-hop level-graph preloader (`#1025`): whenever the active level (`areaId`)
   * changes in-game, immediately pre-warm the current level's R8 tile pages and preset/spawn
   * NPCs, monsters, and objects, and schedule the 1-hop neighbor levels (`Levels.txt` `dwVis`
   * + entrances) tile pages and monster pools on a background timer.
   */
  const preloadActiveAreaAssets = (): void => {
    const activeAreaId =
      session.world.areaId > 0 ? session.world.areaId : (mapService.getActiveAreaId() ?? 0)
    if (activeAreaId <= 0) return
    const activeSeed = mapService.getActiveSeed() ?? 0
    const activeDiff = mapService.getActiveDifficulty()
    const hasLoadedView = mapService.getLoadedLevelView(activeAreaId) !== undefined
    if (
      activeAreaId === lastPreloadedAreaId &&
      activeSeed === lastPreloadedAreaSeed &&
      activeDiff === lastPreloadedAreaDiff &&
      hasLoadedView === lastPreloadedAreaHasView
    ) {
      return
    }
    const plan = mapService.getLevelPreloadPlan(activeAreaId)
    if (!plan) return
    lastPreloadedAreaSeed = activeSeed
    lastPreloadedAreaDiff = activeDiff
    lastPreloadedAreaId = activeAreaId
    lastPreloadedAreaHasView = hasLoadedView
    const { tileGpuCache, entityArtCache } = ensureGpu()

    tileGpuCache.retainPages([...plan.currentTilePages, ...plan.neighborTilePages])
    tileGpuCache.ensureActPalette(plan.actId)
    tileGpuCache.preloadPages(plan.currentTilePages)
    preloadD2rVfxForActiveSession(plan.actId)

    const liveMonsterIds: number[] = []
    const liveObjectIds: number[] = []
    for (const u of session.world.units.values()) {
      if (u.kind === 'monster' && u.classId >= 0) liveMonsterIds.push(u.classId)
      else if (u.kind === 'object' && u.classId >= 0) liveObjectIds.push(u.classId)
    }
    if (liveMonsterIds.length > 0 || liveObjectIds.length > 0) {
      entityArtCache.preloadEntities({
        monsterClassIds: liveMonsterIds,
        objectClassIds: liveObjectIds,
        act: plan.actId,
        priority: 'urgent',
      })
    }
    entityArtCache.preloadEntities({
      monsterClassIds: plan.currentMonsterHcIndices,
      objectClassIds: plan.currentObjectClassIds,
      act: plan.actId,
      priority: 'current',
    })
    if (neighborPreloadTimer !== null) {
      clearTimeout(neighborPreloadTimer)
      neighborPreloadTimer = null
    }
    if (plan.neighborTilePages.length > 0 || plan.neighborMonsterHcIndices.length > 0) {
      const requiresActiveTile = plan.currentTilePages.length > 0
      let retriesRemaining = NEIGHBOR_AREA_TILE_WAIT_MAX_RETRIES
      const runNeighborPreload = (): void => {
        neighborPreloadTimer = null
        if (!state.inGameView) return
        if (requiresActiveTile && tileGpuCache.loadedPageCount === 0 && retriesRemaining > 0) {
          retriesRemaining -= 1
          neighborPreloadTimer = setTimeout(runNeighborPreload, NEIGHBOR_AREA_TILE_WAIT_RETRY_MS)
          return
        }
        tileGpuCache.preloadPages(plan.neighborTilePages)
        entityArtCache.preloadEntities({
          monsterClassIds: plan.neighborMonsterHcIndices,
          act: plan.actId,
          priority: 'neighbor',
        })
      }
      neighborPreloadTimer = setTimeout(runNeighborPreload, NEIGHBOR_AREA_PRELOAD_DELAY_MS)
    }
  }

  /**
   * Smart lobby preloader (`#1024`): as soon as a character is created or selected in the pre-game
   * lobby (`char_select` / `bnet_lobby`), preload:
   * 1. All 30 class skill icons + universal skill icons (`SkillHotkeysHud` & `SkillTreePanel` shared cache)
   * 2. All 3 skill tree tab background images (`bg_<class>_0..2.png`)
   * 3. The played class' base animation pack (`char-<token>.r8`)
   * 4. The full 13-mode in-game paperdoll WebGL2 atlas (`PlayerPaperdollGpuCache.ensureAppearance`)
   *    using the character's MCP statstring appearance (or 1.13c `CharStats.txt` starter equipment for new heroes).
   */
  const preloadSelectedCharacterAssets = (st: BnetFlowState): void => {
    const selectedChar = st.roster[st.selectedSlotIndex]
    const campfireSpec =
      st.selectedClass !== null ? CAMPFIRE_CLASS_SPECS[st.selectedClass] : undefined
    const classKey = selectedChar?.classId ?? st.selectedClass ?? selectedChar?.heroToken
    const heroToken = selectedChar?.heroToken ?? campfireSpec?.heroToken
    if (!classKey && !heroToken) return
    // #1317: keep all 7 roster classes compositable while browsing `char_select`,
    // and evict the 6 unselected classes once after committing into `bnet_lobby`.
    if (st.stage === 'char_select') {
      if (lastReleasedLobbyAvatarToken !== null) {
        lastReleasedLobbyAvatarToken = null
        allowAllAvatarComposites()
      }
    } else if (heroToken && heroToken !== lastReleasedLobbyAvatarToken) {
      lastReleasedLobbyAvatarToken = heroToken
      releaseUnselectedAvatarComposites(heroToken)
    }
    const sig = `${classKey ?? ''}:${heroToken ?? ''}:${selectedChar?.id ?? ''}:${selectedChar?.avatarDesc?.cofSignature ?? ''}`
    if (sig === lastPreloadedLobbyHeroSig) return
    lastPreloadedLobbyHeroSig = sig

    if (classKey) {
      session.hudManager.preloadForCharacterClass(classKey)
    }
    if (heroToken) {
      ownHeroClassToken = heroToken
      ownHeroArtKicked = true
      const paperdollCache = getPlayerPaperdollGpuCache(
        ensureGpu().renderer,
        undefined,
        getSharedClassLayerCompositor,
      )
      const spec = selectedChar?.avatarDesc?.hasEquippedComponents
        ? buildAvatarSpecFromStatstring(heroToken, selectedChar.avatarDesc)
        : resolveCharacterAppearance(heroToken, STARTER_EQUIP_BY_HERO_TOKEN[heroToken] ?? {})
      void paperdollCache.ensureAppearance(spec).then((art) => {
        if (art === null) {
          void ensureCharacterArt(heroToken)
        }
      })
    }
  }

  const startInGameAssetsPreload = (): Promise<void> => {
    if (inGameAssetsPromise !== null) return inGameAssetsPromise
    startMapBundleLoad()
    if (!state.inGameView) {
      session.audioRuntime.playTitleMusic()
    }
    session.audioRuntime.loader.prefetch('sfx-core')
    const bakedUiPromise = ensureBakedUiManifest().then(() => {
      if (BAKED_UI_MANIFEST.portraitRects !== undefined) {
        hudManager.portraitRects = BAKED_UI_MANIFEST.portraitRects
      }
    })
    const externalDataPromise = ensureAllInGameExternalDataLoaded(getTblLang()).then(() => {
      onExternalDataLoaded?.()
    })
    const entityIndexPrefetch: Promise<PackedEntityCatalogIndex | undefined> =
      typeof fetch === 'function'
        ? fetch('/entities/index.json')
            .then(async (resp) => {
              if (!resp.ok) return undefined
              const parsed = (await resp.json()) as PackedEntityCatalogIndex
              return parsed && (parsed.monsterByClassId || parsed.objectByClassId || parsed.entities)
                ? parsed
                : undefined
            })
            .catch(() => undefined)
        : Promise.resolve(undefined)
    const rawAssetsReadyPromise = (async (): Promise<void> => {
      const [gpu] = await Promise.all([waitForGpu(), bakedUiPromise, externalDataPromise])
      if (gpu === null) return
      const { renderer, tileGpuCache, entityArtCache } = gpu
      tileGpuCache.ensureActPalette(1)
      await Promise.all([
        minimap.loadAtlases(renderer).catch((err) => {
          reportMissingArt('automap', 'Automap.dc6', String(err))
        }),
        loadItemsAtlas(renderer)
          .then((h) => {
            itemsAtlasHandle = h
          })
          .catch((err) => {
            reportMissingArt('item', 'items-atlas.png', String(err))
          }),
        entityIndexPrefetch
          .then((prefetched) => entityArtCache.loadIndex(prefetched))
          .then(async () => {
            for (const npcId of [146, 147, 148, 150, 154, 155]) {
              entityArtCache.getMonsterArt(npcId, 1)
            }
            for (const objId of [17, 26, 39, 119, 267]) {
              entityArtCache.getObjectArt(objId, 1)
            }
            await entityArtCache.waitForInflight()
          })
          .catch((err) => {
            reportMissingArt('entity-index', 'index.json', String(err))
          }),
        loadMissileArtMap(renderer, undefined, { lazy: true })
          .then((map) => {
            missileArtMap = map
          })
          .catch((err) => {
            reportMissingArt('missile', 'missiles-manifest.json', String(err))
          }),
        loadOverlayArtMap(renderer, undefined, { lazy: true })
          .then((map) => {
            overlayArtMap = map
          })
          .catch((err) => {
            reportMissingArt('overlay', 'overlays-manifest.json', String(err))
          }),
      ])
    })()

    const mapReadyPromise = mapService.ensureLoaded()
    void Promise.all([mapReadyPromise, externalDataPromise]).then(
      () =>
        ensureFrontendSecondaryLoaded().catch((err: unknown) => {
          console.warn('[frontend] Secondary asset preload failed:', err)
        }),
      () => undefined,
    )

    inGameAssetsPromise = (async (): Promise<void> => {
      const [weatherAssets, loadedBackdrop] = await Promise.all([
        loadWeatherAssetsSafe(),
        loadBackdropAssets(),
        mapReadyPromise,
        externalDataPromise,
        bakedUiPromise.then(() => hudManager.load('/ui')),
        rawAssetsReadyPromise,
      ])
      if (weatherAssets !== null) {
        session.weather.setAssets(weatherAssets)
      }
      backdropAssets = loadedBackdrop
    })()

    void inGameAssetsPromise.then(
      async () => {
        const updatedStatus = await getAssetCacheStatus()
        toolbar.setAssetCacheUsageBytes(updatedStatus.usageBytes)
      },
      () => undefined,
    )
    return inGameAssetsPromise
  }

  const getInGameAssetsPromise = (): Promise<void> => {
    expediteGpu()
    if (inGameAssetsPromise === null) {
      return Promise.resolve()
    }
    return inGameAssetsPromise
  }

  const kickOwnHeroArtIfNeeded = (flowState: BnetFlowState): void => {
    if (ownHeroArtKicked) return
    ownHeroArtKicked = true
    const campfireSpec =
      flowState.selectedClass !== null ? CAMPFIRE_CLASS_SPECS[flowState.selectedClass] : undefined
    const rosterChar = flowState.roster[flowState.selectedSlotIndex]
    const ownHeroToken: string | undefined = campfireSpec?.heroToken ?? rosterChar?.heroToken
    if (ownHeroToken !== undefined) {
      ownHeroClassToken = ownHeroToken
      const paperdollCache = getPlayerPaperdollGpuCache(
        ensureGpu().renderer,
        undefined,
        getSharedClassLayerCompositor,
      )
      const spec = rosterChar?.avatarDesc?.hasEquippedComponents
        ? buildAvatarSpecFromStatstring(ownHeroToken, rosterChar.avatarDesc)
        : resolveCharacterAppearance(ownHeroToken, STARTER_EQUIP_BY_HERO_TOKEN[ownHeroToken] ?? {})
      void paperdollCache.ensureAppearance(spec).then((art) => {
        if (art === null) {
          void ensureCharacterArt(ownHeroToken)
        }
      })
      // #1317: the six unselected char-select classes have no use in-game.
      releaseUnselectedAvatarComposites(ownHeroToken)
    }
  }

  return {
    characterArtByToken,
    monsterArtMap,
    getMissileArtMap: () => missileArtMap,
    getOverlayArtMap: () => overlayArtMap,
    getItemsAtlasHandle: () => itemsAtlasHandle,
    getBackdropAssets: () => backdropAssets,
    ensureCharacterArt,
    noteCharacterArtUse,
    sweepStaleCharacterArt,
    kickOwnHeroArtIfNeeded,
    resetOwnHeroArtKicked: () => {
      ownHeroArtKicked = false
    },
    clearPendingNeighborPreload,
    preloadD2rVfxForActiveSession,
    releaseInGameSceneCaches,
    preloadActiveAreaAssets,
    preloadSelectedCharacterAssets,
    startInGameAssetsPreload,
    getInGameAssetsPromise,
  }
}
