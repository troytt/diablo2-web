/**
 * Online Play Entry Point (`src/client/main.ts` for `play.html`, Milestone M5 — F16, F17, F18, F20).
 *
 * Integrates:
 * - Persistent 32px Top Toolbar (`Toolbar` + `SettingsStore`)
 * - Battle.net Pre-Game & Live Lobby (`FrontendRenderer` + `BnetFlowState` + `OnlineSession`)
 * - In-Game Isometric World + Automap + Lighting (`ClientWorldSceneSource`, `AutomapView`)
 * - Authentic D2 HUD Overlay (`HudManager` + `HudModel` + `CommandMapper` for every registered `ViewportProfile`)
 * - Hot-Swappable Plugin Host & Configuration Modal (`PluginHost` + `PluginMenu`)
 * - Graceful disconnect & error recovery banner (`#play-disconnect-banner`)
 * - PD2 presentation runtime (the only default; no PD2/1.13c switch): SGD2FreeRes viewport (settings default
 *   `1068x600`), `d2fps` motion smoothing (`SceneMotionSmoother`), D2GL HD cursor (`CursorController`)
 *
 * Strict import boundary: never imports `src/netproto/{bncs,mcp,d2gs,crypto}/**`.
 */

import {
  appendIncomingLobbyChatMessage,
  applyCreateAccountServerError,
  applyOnlineCharactersToFlowState,
  applyRealmGamesToFlowState,
  CAMPFIRE_CLASS_SPECS,
  createInitialFlowState,
  getCharacterMaxDifficulty,
  getRecentRealmGameNames,
  isDifficultyUnlocked,
  isRealmGameInfoOpen,
  isRealmGameStatusCompatibleWithCharacter,
  JOIN_GAME_LIST_REFRESH_INTERVAL_MS,
  openPopupModal,
  recordRecentRealmGameName,
  removeRecentRealmGameName,
  resetHeroAvatarAnims,
  resetLobbyGameFormState,
  returnToLoginAfterSessionLoss,
  setBnetConnectStage,
  stepFlowFrame,
  type BnetFlowState,
  type LobbyJoinGameInfo,
} from './frontend/flow-state.ts'
import { FrontendImeSink } from './frontend/frontend-ime-sink.ts'
import { sanitizePrintableText113c } from '../common/chat/chat-113c.ts'
import { FrontendRenderer, type FrontendAsyncHandlers } from './frontend/frontend-renderer.ts'
import {
  allowAllAvatarComposites,
  buildAvatarSpecFromStatstring,
  releaseUnselectedAvatarComposites,
} from './frontend/avatar-compositor.ts'
import {
  PLAYER_CLASS_TOKENS,
  resolveCharacterAppearance,
  type EquippedAppearanceInput,
} from '../common/units/char-appearance.ts'
import { CHAT_INPUT_MAX_CHARS, resolveChatTblIndex } from '../common/chat/chat-113c.ts'
import { LightGrid } from '../common/drlg/light-grid.ts'
import type { LoadedMonsterArt } from './render/monster-art.ts'
import { getTblLang, lookupTbl, setLang, type GameLang } from './i18n/lang.ts'
import {
  BncsCreateAccountError,
  getLocalLobbyProvider,
  getLocalServerFactory,
  registerLocalLobbyProvider,
  registerLocalServerFactory,
  type CharClassId,
  type SinglePlayerBackendMode,
} from '../netproto/index.ts'
import { loadSiteConfig, type SiteConfig } from './config/site-config.ts'
import { SpriteRenderer, type AtlasHandle } from './render/renderer.ts'
import { FpsCounter113c } from './render/fps-counter-113c.ts'
import {
  DEFAULT_BASES,
  EntityArtCache,
  loadCharacterArt,
  loadMonsterArtMap,
  type LoadedCharacter,
} from './scene/entity-art-loader.ts'
import { loadItemsAtlas } from './scene/ground-item-renderer.ts'
import {
  loadMissileArtMap,
  loadOverlayArtMap,
  type LoadedMissileArt,
  type LoadedOverlayArt,
} from './scene/missile-overlay-renderer.ts'
import {
  clearWorldRendererTransientState,
  getPlayerPaperdollGpuCache,
  resolveD2rPlayerClassToken,
  TileAtlasGpuCache,
  renderSceneSourceFrame,
  reportMissingArt,
} from './scene/world-renderer.ts'
import {
  closeCharacterSkinManagerModal,
  getGlobalCharacterSkinService,
  openCharacterSkinManagerModal,
} from './render/character-skin-cache.ts'
import { getGlobalD2rUiAssetsService } from './ui/d2r-ui-service.ts'
import { getGlobalD2rVfxService } from './render/d2r-vfx/d2r-vfx-service.ts'
import {
  createSinglePlayerSaveModal,
  type SinglePlayerSaveModalController,
  type SinglePlayerSaveRosterEntry,
} from './ui/single-player-save-modal.ts'
import {
  createSinglePlayerSaveEditorModal,
  type SinglePlayerSaveEditorController,
} from './ui/single-player-save-editor-modal.ts'
import { sanitizeD2sDownloadFilename } from './session/single-player-d2s.ts'
import {
  BootProgressTracker,
  type BootProgressSnapshot,
} from './ui/boot-progress.ts'
import {
  dismissAllModalDomOverlays,
  isModalDomOverlayOpen,
  reconcileModalDomOverlays,
  type ModalOverlayOwner,
} from './ui/dom-overlay.ts'
import { HudManager } from './ui/hud-manager.ts'
import { Minimap } from './ui/minimap.ts'
import { clampMobileDevicePixelRatio, detectMobileTouchEnvironment } from './ui/touch-controls.ts'
import {
  attachMobileToolbarPill,
  type MobileToolbarPillController,
} from './toolbar/mobile-toolbar-pill.ts'
import {
  installBrowserGestureGuard,
  type BrowserGestureGuardHandle,
} from './input/browser-gesture-guard.ts'
import { CommandMapper } from './input/command-mapper.ts'
import { D2_LOGIC_TICK_MS, runOwedTicks } from './loop/logic-clock.ts'
import { MotionSmoothing } from './loop/motion-smoothing.ts'
import { SceneMotionSmoother } from './loop/scene-motion-smoothing.ts'
import { MapService } from './map/map-service.ts'
import { createMapServiceAreaLevelSource } from './map/map-service-area-source.ts'
import {
  isOnlineSessionSnapshot,
  type D2WebPlugin,
  type PluginModalOverlayOwnerHandle,
  type PluginQuickCastPort,
} from './plugin-host/api.ts'
import { PluginHost } from './plugin-host/plugin-host.ts'
import { ModMenu } from './plugin-host/mod-menu.ts'
import type { MenuLayout } from './plugin-host/mod-menu-text.ts'
import './theme/index.css'
import { decorateLoadingScreen } from './ui/loading-screen.ts'
import { startPageTitle } from './ui/page-title.ts'
import type { PathGuide } from './guide/path-guide.ts'
import { createSessionGuide } from './guide/session-guide.ts'
import { Autopilot } from './guide/autopilot.ts'
import { pilotReport } from './guide/pilot-report.ts'
import { PlayLog } from './session/play-log.ts'
import { loadSinglePlayerData } from './session/single-player-data.ts'
import {
  OnlineSession,
  SessionLostError,
  formatBnetLoginError,
  formatCharacterActionError,
  formatCharacterCreateError,
  formatLobbyGameEnterError,
  parseMcpGameErrorStatus,
  type GameDisconnectErrorEvent,
} from './session/online-session.ts'
import type { GameCompletion113c } from './session/game-completion-113c.ts'
import { parseSafeRealmUrlQueryParam } from './settings/client-settings.ts'
import { getGlobalSettingsStore, type SettingsStore } from './settings/settings-store.ts'
import { resolveEffectiveGraphics, type EffectiveGraphics } from './settings/graphics-quality.ts'
import {
  getAssetCacheStatus,
  registerAssetCache,
} from './sw/register.ts'
import { Toolbar } from './toolbar/toolbar.ts'
import { HudModel } from './ui-model/hud-model.ts'
import type { SceneFrameSnapshot } from './view/scene-source.ts'
import { syncCrispBackingStore } from './view/crisp-scale.ts'
import {
  applyViewportProfileToDom,
  getViewportProfile,
  type ViewportProfile,
} from './view/viewport-profile.ts'
import { loadWeatherAssetsSafe } from './weather/weather-assets.ts'
import { loadBackdropAssets } from './scene/backdrop-assets.ts'
import { BackdropScenePass } from './scene/backdrop-pass.ts'
import type { BackdropManifestData } from '../common/pack-contract/backdrop-manifest.ts'
import {
  WeatherScenePass,
  weatherPanelFromSidePanels,
  weatherWorldDrawnFromSidePanels,
} from './weather/weather-render-pass.ts'
import {
  createStageContainer,
  MultiInstanceManager,
  type StageContainerRefs,
} from './multibox/index.ts'

const togglePortFor = <K extends PropertyKey>(target: Record<K, boolean>, key: K) => ({
  isEnabled: () => target[key],
  setEnabled: (enabled: boolean) => void (target[key] = enabled),
})

const PRELOAD_MONSTER_IDS = [
  'fallen1',
  'FallenShaman1',
  'quillrat1',
  'zombie1',
  'skeleton1',
  'bighead1',
  'foulcrow1',
  'corruptrogue1',
  'goatman1',
  'brute1',
] as const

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

const SINGLE_PLAYER_SAVES_STORAGE_KEY = 'd2_sp_saves_v1'
const TOOLBAR_SP_SAVES_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5h8.2L13.5 4.8V13.5H3z"/><path d="M5.2 2.5v3.6h5V2.5"/><path d="M5.2 13.5V9.2h5.6v4.3"/></svg>'

let capturedLocalLobbyProvider: ReturnType<typeof getLocalLobbyProvider> | undefined
let capturedLocalServerFactory: ReturnType<typeof getLocalServerFactory> | undefined
let sharedSiteConfigPromise: Promise<SiteConfig> | null = null

/** `#2037`: a Single Player adapter that was started with play recording enabled. */
interface PlayRecordingExportSource {
  readonly tickCount: number
  readonly playRecorder: {
    exportBundle(options: { readonly frames: number; readonly createdAt?: string | undefined }): {
      readonly name: string
    }
  }
}

function isPlayRecordingExportSource(adapter: unknown): adapter is PlayRecordingExportSource {
  if (typeof adapter !== 'object' || adapter === null) return false
  const a = adapter as { playRecorder?: unknown; tickCount?: unknown }
  return (
    typeof a.tickCount === 'number' &&
    typeof a.playRecorder === 'object' &&
    a.playRecorder !== null &&
    typeof (a.playRecorder as { exportBundle?: unknown }).exportBundle === 'function'
  )
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return window.btoa(binary)
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = window.atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i) & 0xff
  }
  return out
}

export interface PlayAppController {
  readonly slotId?: number | undefined
  readonly stageRefs?: StageContainerRefs | undefined
  readonly multibox?: MultiInstanceManager | undefined
  readonly ready: boolean
  readonly bootProgress: BootProgressSnapshot
  readonly bootProgressTracker: BootProgressTracker
  readonly settings: SettingsStore
  readonly settingsStore: SettingsStore
  readonly session: OnlineSession
  readonly plugins: PluginHost
  readonly pluginMenu: ModMenu
  readonly toolbar: Toolbar
  readonly hudManager: HudManager
  readonly hudModel: HudModel
  readonly commandMapper: CommandMapper
  readonly gestureGuard: BrowserGestureGuardHandle
  readonly flowState: BnetFlowState
  readonly frontendRenderer: FrontendRenderer
  readonly renderer: SpriteRenderer
  readonly tileGpuCache: TileAtlasGpuCache
  readonly entityArtCache: EntityArtCache
  /**
   * #954: tear this controller's DOM listeners and render loop down so a
   * re-boot in the same JS context does not pin the retired session graph.
   */
  dispose(): void
  readonly lightGrid: LightGrid
  readonly minimap: Minimap
  readonly assetsReadyPromise: Promise<void>
  readonly getLastRenderSnapshot: () => SceneFrameSnapshot | null
  readonly isInGameView: () => boolean
  readonly returnToLobby: () => void
  readonly sendChat: (message: string) => void
  readonly replayD2Cap: (jsonlText: string) => number
  readonly simulateDisconnect: (reason?: string) => Promise<void>
  readonly renderFrame: (nowMs?: number) => void
  readonly getSinglePlayerBackend: () => SinglePlayerBackendMode
  readonly setSinglePlayerBackend: (mode: SinglePlayerBackendMode) => void
  setInstanceFocused?(focused: boolean): void
  isInstanceFocused?(): boolean
}

declare global {
  interface Window {
    __d2SkipAutoBoot?: boolean
    __d2BootProgress?: BootProgressSnapshot
    __d2PlayApp?: PlayAppController
    __d2Play?: PlayAppController
    __d2PlayInstances?: Map<number, PlayAppController>
    __d2Multibox?: MultiInstanceManager
  }
}

export async function startPlayApp(options?: {
  readonly plugins?: readonly D2WebPlugin[]
  readonly slotId?: number
  readonly stageRefs?: StageContainerRefs
  readonly isChildSlot?: boolean
  readonly menuLayout?: MenuLayout
  readonly siteConfig?: SiteConfig
}): Promise<PlayAppController> {
  const slotId = options?.slotId ?? 1
  const isChildSlot = options?.isChildSlot === true

  const existingLocalLobby = getLocalLobbyProvider()
  const existingLocalFactory = getLocalServerFactory()
  if (capturedLocalLobbyProvider === undefined || existingLocalLobby !== null) {
    capturedLocalLobbyProvider = existingLocalLobby
  }
  if (capturedLocalServerFactory === undefined || existingLocalFactory !== null) {
    capturedLocalServerFactory = existingLocalFactory
  }
  if (!isChildSlot) {
    // Fail-closed until deployment site configuration explicitly enables Single Player.
    registerLocalLobbyProvider(null)
    registerLocalServerFactory(null)
  }
  const siteConfigPromise: Promise<SiteConfig> = !isChildSlot
    ? (sharedSiteConfigPromise = options?.siteConfig
        ? Promise.resolve(options.siteConfig)
        : loadSiteConfig())
    : options?.siteConfig
      ? Promise.resolve(options.siteConfig)
      : (sharedSiteConfigPromise ??= loadSiteConfig())
  let singlePlayerAllowed = false
  const assertSinglePlayerAllowed = (): void => {
    if (!singlePlayerAllowed) {
      throw new Error('Single Player mode is disabled')
    }
  }

  // #954 re-boot guard: dev HMR re-execution of the play.html module (and any
  // future in-page re-login flow) can call `startPlayApp` again in the SAME JS
  // context. Retire the previous controller's DOM listeners and rAF loop
  // first — otherwise every re-boot pins one full OnlineSession graph through
  // immortal window/stage listeners (measured 4 retained worlds / 811MB).
  if (!isChildSlot) {
    const previousController = window.__d2Play
    if (previousController && typeof previousController.dispose === 'function') {
      try {
        previousController.dispose()
      } catch {
        // Best-effort teardown; the fresh boot re-registers its own listeners.
      }
    }
  }

  /**
   * #954: DOM subscriptions owned by THIS boot. `controller.dispose()` runs
   * them all so a re-boot cannot accumulate listeners (and their captured
   * session graphs) across restarts.
   */
  const bootDisposers: (() => void)[] = []
  const trackListener = (
    target: Window | Document | HTMLElement,
    type: string,
    fn: (e: never) => void,
    options?: boolean | AddEventListenerOptions,
  ): void => {
    target.addEventListener(type, fn as EventListener, options)
    bootDisposers.push(() => {
      ;(target as Window).removeEventListener(type, fn as EventListener, options)
    })
  }

  window.__d2SkipAutoBoot = true

  const toolbarContainer = isChildSlot
    ? null
    : document.querySelector<HTMLElement>('#d2-toolbar-container')
  const workspaceEl = document.querySelector<HTMLElement>('#play-workspace')
  let stageRefs: StageContainerRefs | null = options?.stageRefs ?? null
  if (!stageRefs) {
    try {
      stageRefs = createStageContainer(slotId, workspaceEl)
    } catch {
      stageRefs = null
    }
  }
  const stageWrapperEl =
    stageRefs?.stageWrapperEl ?? document.querySelector<HTMLElement>('#play-stage-wrapper')
  const stageEl = stageRefs?.stageEl ?? document.querySelector<HTMLElement>('#play-stage')
  const bnetShell = stageRefs?.bnetShell ?? document.querySelector<HTMLElement>('#bnet-shell')
  const bnetCanvas =
    stageRefs?.bnetCanvas ?? document.querySelector<HTMLCanvasElement>('#bnet-canvas')
  const viewCanvas = stageRefs?.viewCanvas ?? document.querySelector<HTMLCanvasElement>('#view')
  const hudCanvas =
    stageRefs?.hudCanvas ?? document.querySelector<HTMLCanvasElement>('#d2-hud-canvas')
  // #940 R3: dedicated cursor layer above the HUD; optional — HudManager falls
  // back to drawing the cursor on the HUD canvas when the host page lacks it.
  const cursorLayerCanvas =
    stageRefs !== null
      ? stageRefs.cursorLayerCanvas
      : document.querySelector<HTMLCanvasElement>('#d2-cursor-canvas')
  const disconnectBanner =
    stageRefs !== null
      ? stageRefs.disconnectBanner
      : document.querySelector<HTMLElement>('#play-disconnect-banner')

  if (!stageEl || !bnetShell || !bnetCanvas || !viewCanvas || !hudCanvas) {
    throw new Error('Missing required DOM elements in play.html')
  }

  let instanceFocused = true

  for (const el of [stageEl, bnetShell, bnetCanvas, viewCanvas, hudCanvas]) {
    if (el.style) {
      el.style.cursor = 'none'
    }
  }

  const bootProgress = new BootProgressTracker({ stageEl, expectedTotal: 180 }).install()
  decorateLoadingScreen(bootProgress)

  const settingsStore = getGlobalSettingsStore()
  let explicitUrlTransport: 'realm-api' | 'legacy-bncs' | undefined
  let explicitRealmApiBaseUrl: string | undefined
  if (typeof window !== 'undefined' && window.location?.search) {
    const urlParams = new URLSearchParams(window.location.search)
    const qLang = urlParams.get('lang')?.trim().toLowerCase()
    const explicitUrlLang: GameLang | null =
      qLang === 'en' || qLang === 'eng' || qLang === 'english'
        ? 'en'
        : qLang === 'zh' || qLang === 'chi' || qLang === 'zh-cn' || qLang === 'cn' || qLang === 'chinese'
          ? 'zh'
          : null
    if (explicitUrlLang !== null && settingsStore.get().lang !== explicitUrlLang) {
      settingsStore.set({ lang: explicitUrlLang })
    }
    const qTransport = urlParams.get('transport')?.trim().toLowerCase()
    if (qTransport === 'realm-api' || qTransport === 'legacy-bncs') {
      explicitUrlTransport = qTransport
    }
    explicitRealmApiBaseUrl = parseSafeRealmUrlQueryParam(
      urlParams.get('realmUrl'),
      window.location,
    )
  }
  const initialSettings = settingsStore.get()
  setLang(initialSettings.lang)

  let sessionRef: OnlineSession | null = null
  let pluginMenuRef: ModMenu | null = null
  let refreshDisplayFn: (() => void) | null = null
  let gestureReceivedBeforeSession = false

  const unlockAndWarmUiAudio = (): void => {
    if (!instanceFocused) return
    gestureReceivedBeforeSession = true
    if (!sessionRef) return
    sessionRef.audioRuntime.unlock()
    const ctx = sessionRef.audioRuntime.getContext()
    if (ctx !== null) {
      void sessionRef.audioRuntime.loader.loadSoundBuffer(4, ctx).catch(() => {
        /* ignore transient decode/load errors */
      })
    }
  }

  for (const evtName of [
    'pointerdown',
    'mousedown',
    'mouseup',
    'click',
    'keydown',
    'touchstart',
  ] as const) {
    trackListener(window, evtName, unlockAndWarmUiAudio, true)
  }
  trackListener(
    window,
    'pointermove',
    () => {
      if (
        typeof navigator !== 'undefined' &&
        (navigator as { userActivation?: { hasBeenActive?: boolean } }).userActivation?.hasBeenActive
      ) {
        unlockAndWarmUiAudio()
      }
    },
    true,
  )

  const syncBodyHudLayoutAttr = (mode: string | undefined): void => {
    const resolved = mode === 'classic' || mode === 'compact-d2r' ? mode : 'auto'
    if (typeof document !== 'undefined' && document.body) {
      document.body.setAttribute('data-d2-hud-layout', resolved)
      if (
        resolved === 'classic' &&
        document.body.getAttribute('data-d2-mobile-toolbar') === 'collapsed'
      ) {
        document.body.removeAttribute('data-d2-mobile-toolbar')
      }
    }
  }
  syncBodyHudLayoutAttr(initialSettings.hudLayoutMode)

  let toolbarRef: Toolbar | null = null
  let mobileToolbarPillRef: MobileToolbarPillController | null = null

  const syncStageViewportFit = (
    profileOrId?: ViewportProfile | typeof initialSettings.viewport,
  ): ViewportProfile => {
    const currentHudLayout = settingsStore.get().hudLayoutMode ?? 'auto'
    const isMobileEnv = detectMobileTouchEnvironment(window)
    let effectiveProfileOrId = profileOrId ?? settingsStore.get().viewport
    if (
      profileOrId === undefined &&
      currentHudLayout !== 'classic' &&
      isMobileEnv &&
      typeof window !== 'undefined' &&
      window.innerWidth > window.innerHeight * 1.38
    ) {
      const currentId =
        typeof effectiveProfileOrId === 'string' ? effectiveProfileOrId : effectiveProfileOrId.id
      if (currentId === '800x600' || currentId === '640x480') {
        effectiveProfileOrId = '1068x600'
        settingsStore.set({ viewport: '1068x600' })
      }
    }
    const profile = applyViewportProfileToDom(effectiveProfileOrId, {
      containerEl: stageWrapperEl ?? stageEl.parentElement,
      stageEl,
      glCanvas: viewCanvas,
      hudCanvas,
    })
    toolbarRef?.setMobileEnvironment(isMobileEnv)
    mobileToolbarPillRef?.syncViewport()
    sessionRef?.hudManager.touchControls.syncFromEnvironment(window)
    sessionRef?.hudManager.resize(profile.width, profile.height)
    sessionRef?.camera.resize(profile)
    return profile
  }

  const toolbar = new Toolbar({
    store: settingsStore,
    container: toolbarContainer,
    callbacks: {
      onLangChange: (lang: GameLang) => {
        setLang(lang)
        sessionRef?.hudManager.setLang(lang)
      },
      onViewportChange: (profile: ViewportProfile) => {
        syncStageViewportFit(profile)
      },
      onHudLayoutModeChange: (mode) => {
        syncBodyHudLayoutAttr(mode)
        if (sessionRef) {
          sessionRef.hudManager.touchControls.applyHudLayoutMode(mode, window)
          sessionRef.hudManager.syncPublishedState()
        }
      },
      onAutomapRevealChange: (mode) => {
        sessionRef?.automapView.setMode(mode)
      },
      onServerHostReconnect: (newHost) => {
        void sessionRef?.disconnect(`Reconnecting to ${newHost}`)
      },
      onPluginsToggle: () => {
        pluginMenuRef?.toggle()
      },
      onRefreshDisplay: () => {
        refreshDisplayFn?.()
      },
      onModalOpen: () => {
        singlePlayerSaveModalRef?.close()
        singlePlayerSaveEditorModalRef?.close()
        pluginMenuRef?.close()
      },
      getBugReportContext: () => ({
        inGameView,
        flowStage: flowState.stage,
        sessionPhase: sessionRef?.phase ?? 'disconnected',
        accountName: flowState.accountName || '',
        selectedChar: sessionRef?.selectedChar ?? null,
        areaId: sessionRef?.world.areaId ?? 0,
        pingMs: sessionRef?.pingMs ?? null,
      }),
    },
  })
  toolbarRef = toolbar
  if (!isChildSlot) {
    mobileToolbarPillRef = attachMobileToolbarPill()
    if (mobileToolbarPillRef) {
      bootDisposers.push(() => mobileToolbarPillRef?.dispose())
    }
  }

  const initialCacheStatus = await registerAssetCache()
  toolbar.setAssetCacheUsageBytes(initialCacheStatus.usageBytes)

  const minimap = new Minimap()
  minimap.setAutoMapCenter(initialSettings.automapCenter ?? true)
  const renderer = new SpriteRenderer(viewCanvas)
  bootDisposers.push(() => {
    getGlobalD2rVfxService().disposeRenderer(renderer)
    clearWorldRendererTransientState()
  })
  // Graphics quality preset: push the D2GL upscaler overrides (PD2 data mode) only when they change.
  let appliedPostProcessKey = ''
  const applyPostProcessQuality = (graphics: EffectiveGraphics): void => {
    const key = `${graphics.postProcess.shaderPreset}|${graphics.postProcess.sharpen ? 1 : 0}`
    if (key === appliedPostProcessKey) return
    appliedPostProcessKey = key
    renderer.setPostProcessConfig(graphics.postProcess)
  }
  const lightGrid = new LightGrid()
  const tileGpuCache = new TileAtlasGpuCache(renderer)
  const entityArtCache = new EntityArtCache(renderer, '')

  const characterArtByToken = new Map<string, LoadedCharacter>()
  const characterArtInflight = new Map<string, Promise<void>>()
  const failedCharacterArtTokens = new Set<string>()
  const monsterArtMap = new Map<string, LoadedMonsterArt>()
  let missileArtMap = new Map<string, LoadedMissileArt>()
  let overlayArtMap = new Map<string, LoadedOverlayArt>()
  let itemsAtlasHandle: AtlasHandle | undefined
  let lastRenderSnapshot: SceneFrameSnapshot | null = null
  let inGameAssetsPromise!: Promise<void>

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
      if (art !== undefined) renderer.deleteAtlas(art.handle)
    }
  }

  // In-game chat input keyboard/IME sink (`D2Client.dll` `0x6fb20140` `CHAT_DrawChatInputBox` + `0x6fb1ef20` `CHAT_DrawCursor`
  // renders the authentic translucent box, wrapped `font16` text, and blinking `_` cursor directly on `hudCanvas`).
  const chatInputEl = document.createElement('input')
  chatInputEl.className = 'd2-ingame-chat-input'
  chatInputEl.id =
    slotId === 1 ? 'd2-ingame-chat-input' : `d2-ingame-chat-input-slot-${String(slotId)}`
  chatInputEl.type = 'text'
  chatInputEl.maxLength = CHAT_INPUT_MAX_CHARS
  chatInputEl.placeholder = ''
  chatInputEl.dataset.d2Synced = '1'
  chatInputEl.hidden = true
  chatInputEl.style.cssText =
    'position:absolute;left:127px;bottom:56px;width:1px;height:1px;opacity:0;pointer-events:none;border:none;padding:0;margin:0;outline:none;z-index:-1;'
  stageEl.appendChild(chatInputEl)

  const syncChatInputToHud = (): void => {
    hudManager.chatInputOpen = !chatInputEl.hidden
    hudManager.chatInputText = chatInputEl.value
    hudManager.syncPublishedState()
  }

  const toggleInGameChatInput = (): void => {
    if (!chatInputEl.hidden) {
      const msg = chatInputEl.value
      chatInputEl.value = ''
      chatInputEl.hidden = true
      syncChatInputToHud()
      chatInputEl.blur()
      if (msg.trim().length > 0 && sessionRef) {
        sessionRef.submitChatInput(msg)
      }
    } else {
      if (!hudManager.requestOpenChatInput113c()) return
      chatInputEl.placeholder = ''
      chatInputEl.hidden = false
      chatInputEl.value = ''
      syncChatInputToHud()
      if (sessionRef) {
        sessionRef.commandMapper.resetModifiers()
        sessionRef.chatInputHistoryIndex = sessionRef.chatInputHistory.length
      }
      chatInputEl.focus()
    }
  }

  chatInputEl.enterKeyHint = 'send'
  chatInputEl.autocomplete = 'off'

  chatInputEl.addEventListener('input', () => {
    const sanitized = sanitizePrintableText113c(chatInputEl.value)
    if (sanitized !== chatInputEl.value) {
      chatInputEl.value = sanitized
    }
    syncChatInputToHud()
  })

  chatInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      toggleInGameChatInput()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      chatInputEl.value = ''
      chatInputEl.hidden = true
      syncChatInputToHud()
      chatInputEl.blur()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (sessionRef) {
        chatInputEl.value = sessionRef.navigateChatInputHistory('up')
        syncChatInputToHud()
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      if (sessionRef) {
        chatInputEl.value = sessionRef.navigateChatInputHistory('down')
        syncChatInputToHud()
      }
    }
  })

  let pathGuide: PathGuide | null = null
  const hudManager = new HudManager(hudCanvas, {
    onRenderAutomapOverlay: (ctx, font, logicalWidth, logicalHeight) => {
      const drawAutomapText = () => minimap.drawHudOverlay(ctx, font, logicalWidth, logicalHeight)
      return pathGuide && inGameView ? pathGuide.draw(ctx, font, performance.now(), drawAutomapText, logicalWidth) : drawAutomapText()
    },
    onToggleAutomap: () => {
      sessionRef?.hudModel.toggleAutomap()
    },
    onToggleAutomapMode: () => {
      minimap.toggleMode()
    },
    onCycleAutomapFade: () => {
      minimap.cycleFade()
    },
    onToggleAutomapParty: () => {
      minimap.toggleParty()
    },
    onToggleAutomapNames: () => {
      minimap.toggleNames()
    },
    onResetAutomapPan: () => {
      minimap.resetPan()
    },
    onClearScreenAutomapCenter: () => {
      const vp = minimap.lastRenderStats.viewport
      minimap.resetAutomapCenter113c(
        false,
        hudManager.viewportProfile.width,
        hudManager.viewportProfile.height,
        vp.x,
        vp.y,
      )
    },
    onCloseAutomap: () => {
      minimap.visible = false
      hudManager.automapOpen = false
    },
    onSetAutomapCenter: (enabled) => {
      minimap.setAutoMapCenter(enabled)
    },
    onPanAutomap: (dx, dy) => minimap.pan(dx, dy),
    onEscapeMenuAction: (action) => {
      if (action === 'saveAndExit') {
        if (!chatInputEl.hidden) {
          chatInputEl.value = ''
          chatInputEl.hidden = true
          chatInputEl.blur()
        }
        void sessionRef?.leaveGame()
      }
    },
  },
  cursorLayerCanvas)

  // Map service with non-blocking background tile bundle fetching
  const mapService = MapService.fromPackedUrlsLazy('/act-packs/tiles')

  // 25fps idle throttle for the HUD 2D repaint (cursor moves still redraw at
  // full rate); tests construct HudManager directly and keep per-call renders.
  hudManager.enableIdleThrottle = true
  hudManager.touchControls.applyHudLayoutMode(initialSettings.hudLayoutMode ?? 'auto', window)
  hudManager.onToggleChatInput = toggleInGameChatInput
  hudManager.onCloseChatInput = () => {
    if (!chatInputEl.hidden) {
      chatInputEl.value = ''
      chatInputEl.hidden = true
      chatInputEl.blur()
    }
    hudManager.chatInputOpen = false
    hudManager.chatInputText = ''
  }
  hudManager.onDismissHirelingPopup = () => {
    if (sessionRef) {
      sessionRef.world.popupHirelingDisabled = true
    }
    settingsStore.update({ popupHirelingDisabled: true })
  }
  hudManager.touchControls.skillWheelBankMode = initialSettings.skillWheelBankMode ?? 'toggle'
  hudManager.touchControls.autoPickupGoldAndPotions = initialSettings.mobileAutoPickupGoldAndPotions ?? false
  hudManager.touchControls.hapticsEnabled = initialSettings.mobileHapticsEnabled ?? true
  hudManager.touchControls.applyJoystickSettings(
    initialSettings.mobileJoystickMode,
    initialSettings.mobileJoystickAnchorRx,
    initialSettings.mobileJoystickAnchorRy,
    hudManager.viewportProfile.width,
    hudManager.viewportProfile.height,
    performance.now(),
    false,
  )

  const session = new OnlineSession({
    settingsStore,
    hudManager,
    mapService,
    minimap,
    defaultHost: initialSettings.serverHost,
    ...(explicitUrlTransport !== undefined ? { onlineTransport: explicitUrlTransport } : {}),
    ...(explicitRealmApiBaseUrl !== undefined ? { realmApiBaseUrl: explicitRealmApiBaseUrl } : {}),
    onToggleChatInput: toggleInGameChatInput,
    onEscapeMenu: () => {
      session.hudModel.togglePanel('escapeMenu')
    },
    onSaveCharacterD2s: (charName, bytes) => {
      if (!charName || !sessionRef?.isSinglePlayerSession()) return
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.importCharacterD2s !== 'function') return
      void lobby
        .importCharacterD2s(bytes)
        .then(() => persistSinglePlayerSavesToStorage())
        .catch(() => {
          // Ignore transient S2C 0xB3 import failures; intentional leaveGame still persists SP roster.
        })
    },
  })
  sessionRef = session
  hudManager.configureEscapeMenuSettings({
    getSettings: () => {
      const s = settingsStore.get()
      return {
        masterVolume: s.masterVolume,
        musicVolume: s.musicVolume ?? 0.5,
        npcSpeech: s.npcSpeech ?? 'audioAndText',
        audioMuted: s.audioMuted,
        viewport: s.viewport,
        worldRenderFps: s.worldRenderFps,
        gamma: s.gamma,
        contrast: s.contrast,
        automapCenter: s.automapCenter ?? true,
        keyBindings: s.keyBindings,
        fullscreenActive: toolbar.isFullscreenActive(),
        fullscreenSupported: toolbar.isFullscreenSupported(),
      }
    },
    onUpdateSettings: (patch) => {
      if (patch.masterVolume !== undefined) {
        toolbar.setMasterVolume(patch.masterVolume)
      }
      if (patch.musicVolume !== undefined) {
        settingsStore.set({ musicVolume: patch.musicVolume })
        session.audioRuntime.applySettings()
      }
      if (patch.npcSpeech !== undefined) {
        settingsStore.set({ npcSpeech: patch.npcSpeech })
        session.audioRuntime.applySettings()
      }
      if (patch.audioMuted !== undefined) {
        toolbar.setAudioMuted(patch.audioMuted)
      }
      if (patch.viewport !== undefined) {
        toolbar.setViewport(patch.viewport)
      }
      if (patch.worldRenderFps !== undefined) {
        toolbar.setWorldRenderFps(patch.worldRenderFps)
      }
      if (patch.gamma !== undefined || patch.contrast !== undefined) {
        settingsStore.set({
          ...(patch.gamma !== undefined ? { gamma: patch.gamma } : {}),
          ...(patch.contrast !== undefined ? { contrast: patch.contrast } : {}),
        })
        const updated = settingsStore.get()
        renderer.setGammaContrast(updated.gamma ?? 155, updated.contrast ?? 100)
      }
      if (patch.automapCenter !== undefined) {
        settingsStore.set({ automapCenter: patch.automapCenter })
        minimap.setAutoMapCenter(patch.automapCenter)
      }
      if (patch.keyBindings !== undefined) {
        settingsStore.set({ keyBindings: patch.keyBindings })
      }
    },
    onToggleFullscreen: () => {
      toolbar.toggleFullscreen()
    },
  })
  // PD2 d2fps.dll motion smoothing (default on): the scene draws units and the camera between their
  // previous and current 25 Hz tick positions.
  const motionSmoother = new SceneMotionSmoother(new MotionSmoothing(), session.logicClock)
  session.sceneSource.setStateFilter((st) => motionSmoother.apply(st))
  // PD2 D2GL HD cursor (default on): start loading /cursor-pd2/ now; a missing manifest is reported and
  // both cursors fall back to the DC6 art.
  void hudManager.cursor.loadHdCursor()
  session.audioRuntime.playTitleMusic()
  session.audioRuntime.loader.prefetch('sfx-core')
  if (
    gestureReceivedBeforeSession ||
    (typeof navigator !== 'undefined' &&
      (navigator as { userActivation?: { hasBeenActive?: boolean } }).userActivation?.hasBeenActive)
  ) {
    unlockAndWarmUiAudio()
  }

  // 1.13c FPS counter 0x6fb0a9a0; its value gates the lightning flash (`cmp 0xa` @0x6fb306c2).
  const fpsCounter = new FpsCounter113c()
  // 1.13c level backdrops (#1537 / #1538): assets arrive with the in-game assets below.
  let backdropAssets: BackdropManifestData | null = null
  const backdropPass = new BackdropScenePass(() => backdropAssets)
  const weatherPass = new WeatherScenePass({
    controller: session.weather,
    period: () => session.environment.period,
    panel: () =>
      weatherPanelFromSidePanels(session.hudManager.leftPanel !== 'none', session.hudManager.rightPanel !== 'none'),
    worldDrawn: () =>
      weatherWorldDrawnFromSidePanels(
        session.hudManager.leftPanel !== 'none',
        session.hudManager.rightPanel !== 'none',
      ),
    fps: () => fpsCounter.fps,
    lowQuality: () => resolveEffectiveGraphics(settingsStore.get()).lightQuality === 0,
  })
  // NOT 1.13c: Quick Cast toggle port (Issue #952, PD2/D2R parity). Flips
  // CommandMapper.quickCastMode so bound skill-hotkey presses cast at the cursor instead
  // of switching the skill selection; the plugin host releases the claim automatically
  // when the quick-cast plugin is disabled, restoring vanilla select-on-press.
  const quickCastPort: PluginQuickCastPort = {
    isEnabled: () => session.commandMapper.quickCastMode,
    setEnabled: (enabled) => {
      session.commandMapper.quickCastMode = enabled
    },
  }
  const guide = createSessionGuide(session, minimap)
  pathGuide = guide
  const assists = () => session.commandMapper.assists
  const pilot = new Autopilot({
    get world() { return session.world },
    get hudModel() { return session.hudModel },
    get assists() { return assists() },
    hudManager,
    guide,
    levelView: () => session.mapService?.getLoadedLevelView(session.world.areaId) ?? null,
  })
  assists().pilot = pilot
  if ((import.meta as { readonly env?: { readonly DEV?: boolean } }).env?.DEV === true) {
    const playLog = new PlayLog((body) => void fetch('/api/play-log', { method: 'POST', body, keepalive: true }).catch(() => undefined), () => pilotReport(session.world, hudManager, assists(), pilot, guide))
    assists().journal = (kind, detail) => playLog.note(kind, detail)
    const seenErrors = new Map<string, number>()
    const noteError = (message: string) => {
      const key = message.slice(0, 160)
      const count = (seenErrors.get(key) ?? 0) + 1
      seenErrors.set(key, count)
      if (count === 1 || count % 100 === 0) playLog.note('error', { message: key, count })
    }
    window.addEventListener('error', (event) => noteError(String(event.message)))
    window.addEventListener('unhandledrejection', (event) => noteError(String(event.reason)))
    const consoleError = console.error.bind(console)
    console.error = (...args: unknown[]) => {
      noteError(args.map(String).join(' '))
      consoleError(...args)
    }
    setInterval(() => playLog.tick(performance.now()), 250)
  }
  const pluginModalOwners = new Set<PluginModalOverlayOwnerHandle>()
  let singlePlayerSaveModalRef: SinglePlayerSaveModalController | null = null
  let singlePlayerSaveEditorModalRef: SinglePlayerSaveEditorController | null = null
  const localItemDropSubscribers = new Set<() => void>()
  const notifyLocalItemDropSubscribers = (): void => {
    for (const fn of [...localItemDropSubscribers]) {
      fn()
    }
  }
  const closeRegisteredPluginModals = (): void => {
    for (const owner of [...pluginModalOwners]) {
      owner.close()
    }
  }
  const plugins = new PluginHost({
    plugins: options?.plugins ?? [],
    session,
    toolbar,
    settingsStore,
    enforceClientDefaults: true,
    isSinglePlayerAvailable: () => singlePlayerAllowed,
    quickCast: quickCastPort,
    dragInteract: togglePortFor(session.commandMapper, 'dragInteractMode'),
    stashDepositAll: togglePortFor(hudManager.worldPanels, 'stashDepositAllEnabled'),
    xpBar: togglePortFor(hudManager, 'showXpBar'),
    autoGoldPickup: togglePortFor(session.commandMapper.assists, 'autoGoldPickup'),
    beltRefill: togglePortFor(session.commandMapper.assists, 'beltRefill'),
    upgradeHints: togglePortFor(hudManager, 'upgradeHints'),
    monsterResists: togglePortFor(hudManager.worldPanels, 'showMonsterResists'),
    lowLifeWarning: togglePortFor(hudManager, 'lowLifeWarning'),
    smartSkills: togglePortFor(session.commandMapper.assists, 'smartSkills'),
    spendPoints: togglePortFor(pilot, 'spendPoints'),
    notify: { show: (toast) => hudManager.toasts.push(toast, performance.now()) },
    itemInfo: { getConfig: () => hudManager.itemInfo, setConfig: (config) => hudManager.setItemInfo(config) },
    pathGuide: {
      getMode: () => (guide.enabled ? guide.mode : null),
      setMode: (mode) => void Object.assign(guide, mode ? { enabled: true, mode } : { enabled: false }),
    },
    autoCombat: { getKey: () => session.commandMapper.assists.autoCombatKey, setKey: (key) => void (session.commandMapper.assists.autoCombatKey = key) },
    townPortal: { getKey: () => session.commandMapper.assists.townPortalKey, setKey: (key) => void (session.commandMapper.assists.townPortalKey = key) },
    autopilot: {
      getKey: () => assists().pilotKey,
      setKey: (key) => {
        assists().pilotKey = key
        if (key === null && pilot.active) pilot.stop('Autopilot off')
      },
    },
    autoLoot: { getRules: () => session.commandMapper.assists.autoLootRules, setRules: (rules) => void (session.commandMapper.assists.autoLootRules = rules) },
    inventoryCare: { getConfig: () => session.commandMapper.assists.inventoryCare.config, setConfig: (config) => void (session.commandMapper.assists.inventoryCare.config = config) },
    autoPotion: {
      getThresholds: () => session.commandMapper.assists.autoPotionThresholds,
      setThresholds: (thresholds) => void (session.commandMapper.assists.autoPotionThresholds = thresholds),
    },
    characterSkins: (() => {
      const skinService = getGlobalCharacterSkinService()
      bootDisposers.push(
        skinService.subscribe(() => {
          if (inGameView) {
            session.hudModel.syncFromWorld()
          }
        }),
      )
      return {
        getConfig: () => skinService.getConfig(),
        setConfig: (patch) => skinService.setConfig(patch),
        resetToVanilla: () => skinService.resetToVanilla(),
        getCatalog: () => skinService.getCatalog(),
        ensureCatalogLoaded: () => skinService.ensureCatalogLoaded(),
        importSkinZip: (zipBytes, opts) => skinService.importSkinZip(zipBytes, opts),
        removeCustomSkin: (skinId) => skinService.removeCustomSkin(skinId),
        subscribe: (fn) => skinService.subscribe(fn),
        openManagerModal: () => {
          pluginMenuRef?.close()
          openCharacterSkinManagerModal(skinService, (msg, isErr) => {
            const lang = settingsStore.get().lang
            hudManager.toasts.push(
              {
                title: lang === 'en' ? msg.en : msg.zh,
                color: isErr ? 'red' : 'gold',
              },
              performance.now(),
            )
          })
        },
      }
    })(),
    localItemDrop: {
      isSinglePlayerInGame: () => {
        const snap = session.getSnapshot()
        return singlePlayerAllowed && snap.phase === 'ingame' && snap.isSinglePlayer === true
      },
      isSinglePlayerMode: () => singlePlayerAllowed && !isOnlineSessionSnapshot(session.getSnapshot()),
      spawnGroundItem: (item) => session.spawnSinglePlayerGroundItem(item),
      getPlayerContext: () => ({
        level: session.world.self.level || 1,
        charClass: session.world.self.charClass || 0,
        areaId: session.world.areaId || 1,
      }),
      subscribe: (fn) => {
        localItemDropSubscribers.add(fn)
        return () => {
          localItemDropSubscribers.delete(fn)
        }
      },
      registerModalOwner: (owner) => {
        pluginModalOwners.add(owner)
        return () => {
          pluginModalOwners.delete(owner)
        }
      },
      closeOtherModals: () => {
        closeCharacterSkinManagerModal()
        singlePlayerSaveModalRef?.close()
        singlePlayerSaveEditorModalRef?.close()
        pluginMenuRef?.close()
        toolbar.closeModals()
      },
    },
  })
  const pluginMenu = new ModMenu({
    host: plugins,
    toolbar,
    container: isChildSlot ? null : undefined,
    layout: options?.menuLayout,
    onOpen: () => {
      singlePlayerSaveModalRef?.close()
      singlePlayerSaveEditorModalRef?.close()
      closeRegisteredPluginModals()
      toolbar.closeModals()
    },
  })
  pluginMenuRef = pluginMenu

  const getModalOverlayOwners = (): readonly ModalOverlayOwner[] => [
    {
      element: pluginMenu.getElement(),
      isOpen: () => pluginMenu.isOpen(),
      close: () => pluginMenu.close(),
    },
    ...(singlePlayerSaveModalRef
      ? [
          {
            element: singlePlayerSaveModalRef.getElement(),
            isOpen: () => singlePlayerSaveModalRef?.isOpen() ?? false,
            close: () => singlePlayerSaveModalRef?.close(),
          },
        ]
      : []),
    ...(singlePlayerSaveEditorModalRef
      ? [
          {
            element: singlePlayerSaveEditorModalRef.getElement(),
            isOpen: () => singlePlayerSaveEditorModalRef?.isOpen() ?? false,
            close: () => singlePlayerSaveEditorModalRef?.close(),
          },
        ]
      : []),
    {
      element: toolbar.getConfigModalOverlayElement(),
      isOpen: () => toolbar.isConfigModalOpen(),
      close: () => toolbar.closeConfigModal(),
    },
    {
      element: toolbar.getBugModalOverlayElement(),
      isOpen: () => toolbar.isBugModalOpen(),
      close: () => toolbar.closeBugModal(),
    },
    ...[...pluginModalOwners].map((owner) => ({
      element: owner.element(),
      isOpen: () => owner.isOpen(),
      close: () => owner.close(),
    })),
  ]

  const closeAllModals = (): void => {
    closeCharacterSkinManagerModal()
    singlePlayerSaveModalRef?.close()
    singlePlayerSaveEditorModalRef?.close()
    closeRegisteredPluginModals()
    pluginMenu.close()
    toolbar.closeModals()
    if (!isChildSlot) {
      dismissAllModalDomOverlays(
        typeof document !== 'undefined' ? document : null,
        getModalOverlayOwners(),
      )
    }
  }

  const reconcileModalOverlays = (): void => {
    if (isChildSlot) return
    reconcileModalDomOverlays({
      doc: typeof document !== 'undefined' ? document : null,
      owners: getModalOverlayOwners(),
    })
  }
  reconcileModalOverlays()

  // Apply the initial viewport profile's dimensions, stretched to fit the browser at its own aspect ratio
  syncStageViewportFit()

  trackListener(window, 'resize', () => {
    syncStageViewportFit()
  })

  if (typeof ResizeObserver !== 'undefined' && stageWrapperEl) {
    const stageResizeObserver = new ResizeObserver(() => {
      syncStageViewportFit()
    })
    stageResizeObserver.observe(stageWrapperEl)
    bootDisposers.push(() => stageResizeObserver.disconnect())
  }

  const flowState = createInitialFlowState()
  try {
    const savedAccount = window.localStorage?.getItem('d2_last_bnet_account')
    if (savedAccount && savedAccount.trim()) {
      flowState.accountName = savedAccount.trim().slice(0, 15)
    }
  } catch {
    // Ignore localStorage access errors in restricted contexts
  }
  const frontendRenderer = new FrontendRenderer(bnetCanvas, flowState)
  void frontendRenderer.cursor.loadHdCursor()
  frontendRenderer.onPlaySound = (soundId: number) => {
    unlockAndWarmUiAudio()
    session.audioRuntime.playUi(soundId)
    session.audioRuntime.uiTick(1)
  }

  const frontendImeSink = new FrontendImeSink({
    renderer: frontendRenderer,
    container: bnetShell,
    canvas: bnetCanvas,
  })
  bootDisposers.push(() => frontendImeSink.dispose())

  let inGameView = false
  bootDisposers.push(
    getGlobalD2rUiAssetsService().subscribe(() => {
      if (!inGameView && frontendRenderer.ready) {
        frontendRenderer.render(performance.now())
      }
    }),
  )
  startPageTitle(() => (inGameView ? { areaId: session.world.areaId, level: session.world.self.level } : null))
  /** Own class' animation pack is requested exactly once per level entry. */
  let ownHeroArtKicked = false
  /** #954: the played class token — its pack is never staleness-evicted (fallback art insurance). */
  let ownHeroClassToken: string | undefined
  /** Deduplication key for lobby character asset preloading (`#1024`). */
  let lastPreloadedLobbyHeroSig: string | null = null
  let lastReleasedLobbyAvatarToken: string | null = null
  /** Deduplication key for topological 1-hop level-graph asset preloading (`#1025`). */
  let lastPreloadedAreaSig: string | null = null
  let lastPreloadedD2rVfxSig: string | null = null
  let neighborPreloadTimer: ReturnType<typeof setTimeout> | null = null
  /** One login attempt at a time: concurrent attempts used to replace each other's live session. */
  let loginInFlight = false

  const clearPendingNeighborPreload = (): void => {
    lastPreloadedAreaSig = null
    lastPreloadedD2rVfxSig = null
    if (neighborPreloadTimer !== null) {
      clearTimeout(neighborPreloadTimer)
      neighborPreloadTimer = null
    }
  }

  const preloadD2rVfxForActiveSession = (actIdOverride?: number): void => {
    const vfxSvc = getGlobalD2rVfxService()
    if (!vfxSvc.isActive()) {
      lastPreloadedD2rVfxSig = null
      return
    }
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
      lastRenderSnapshot?.actId ??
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
    for (const u of session.world.units.values()) {
      if (u.kind === 'player') {
        addClass(u.classId, '')
      }
    }
    classTokens.sort()
    const sig = `${String(actId)}:${classTokens.join(',')}`
    if (sig === lastPreloadedD2rVfxSig) return
    lastPreloadedD2rVfxSig = sig
    void vfxSvc.preloadForSession(actId, classTokens)
  }

  bootDisposers.push(
    getGlobalD2rVfxService().subscribe(() => {
      if (!getGlobalD2rVfxService().isActive()) {
        lastPreloadedD2rVfxSig = null
      } else if (inGameView) {
        preloadD2rVfxForActiveSession()
      }
    }),
  )

  const releaseInGameSceneCaches = (): void => {
    clearPendingNeighborPreload()
    lastRenderSnapshot = null
    lastPreloadedD2rVfxSig = null
    motionSmoother.reset()
    clearWorldRendererTransientState()
    getGlobalD2rVfxService().disposeRenderer(renderer)
    entityArtCache.clear()
    tileGpuCache.retainPages([])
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
    const sig = `${String(activeSeed)}:${String(activeDiff)}:${String(activeAreaId)}:${hasLoadedView ? '1' : '0'}`
    if (sig === lastPreloadedAreaSig) return
    const plan = mapService.getLevelPreloadPlan(activeAreaId)
    if (!plan) return
    lastPreloadedAreaSig = sig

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
      neighborPreloadTimer = setTimeout(() => {
        neighborPreloadTimer = null
        if (!inGameView) return
        tileGpuCache.preloadPages(plan.neighborTilePages)
        entityArtCache.preloadEntities({
          monsterClassIds: plan.neighborMonsterHcIndices,
          act: plan.actId,
          priority: 'neighbor',
        })
      }, 120)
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
      void ensureCharacterArt(heroToken)
      const paperdollCache = getPlayerPaperdollGpuCache(renderer)
      if (selectedChar?.avatarDesc?.hasEquippedComponents) {
        const spec = buildAvatarSpecFromStatstring(heroToken, selectedChar.avatarDesc)
        void paperdollCache.ensureAppearance(spec)
      } else {
        const starterEquip = STARTER_EQUIP_BY_HERO_TOKEN[heroToken] ?? {}
        const starterSpec = resolveCharacterAppearance(heroToken, starterEquip)
        void paperdollCache.ensureAppearance(starterSpec)
      }
    }
  }

  settingsStore.subscribe((next, prev) => {
    if (next.viewport !== prev.viewport) {
      syncStageViewportFit(next.viewport)
    }
    if (next.lang !== prev.lang) {
      setLang(next.lang)
      session.hudManager.setLang(next.lang)
      singlePlayerSaveModalRef?.refresh()
      singlePlayerSaveEditorModalRef?.refresh()
      if (!inGameView && frontendRenderer.ready) {
        if (flowState.stage === 'bnet_connecting') {
          setBnetConnectStage(
            flowState,
            flowState.bnetConnectStage ?? 0,
            frontendRenderer.getLocalizedStrings(),
          )
        }
        frontendRenderer.render(performance.now())
      }
    }
    if (next.automapReveal !== prev.automapReveal) {
      session.automapView.setMode(next.automapReveal)
    }
    if (next.hudLayoutMode !== prev.hudLayoutMode) {
      syncBodyHudLayoutAttr(next.hudLayoutMode)
      session.hudManager.touchControls.applyHudLayoutMode(next.hudLayoutMode ?? 'auto', window)
      session.hudManager.syncPublishedState()
    }
    session.hudManager.touchControls.skillWheelBankMode = next.skillWheelBankMode ?? 'toggle'
    session.hudManager.touchControls.autoPickupGoldAndPotions = next.mobileAutoPickupGoldAndPotions ?? false
    session.hudManager.touchControls.hapticsEnabled = next.mobileHapticsEnabled ?? true
  })

  const syncVisibility = (): void => {
    bnetShell.style.display = inGameView ? 'none' : 'flex'
    if (viewCanvas.style) {
      viewCanvas.style.visibility = inGameView ? 'visible' : 'hidden'
    }
    if (hudCanvas.style) {
      hudCanvas.style.visibility = inGameView ? 'visible' : 'hidden'
    }
    if (inGameView) {
      frontendImeSink.syncFromActiveInput(null, false)
    }
    if (disconnectBanner) {
      const showDomBanner =
        Boolean(session.disconnectReason) &&
        (session.phase === 'disconnected' || session.phase === 'error') &&
        !frontendRenderer.ready &&
        flowState.popupModal === null
      if (showDomBanner && session.disconnectReason) {
        disconnectBanner.textContent = session.disconnectReason
        disconnectBanner.hidden = false
      } else {
        disconnectBanner.hidden = true
      }
    }
  }

  let singlePlayerSavesHydrated = false
  const ensureSinglePlayerSavesHydrated = async (): Promise<void> => {
    if (singlePlayerSavesHydrated) return
    const lobby = getLocalLobbyProvider()
    if (!lobby || typeof lobby.importCharacterD2s !== 'function') return
    singlePlayerSavesHydrated = true
    try {
      const raw = window.localStorage?.getItem(SINGLE_PLAYER_SAVES_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') return
      for (const val of Object.values(parsed)) {
        if (typeof val === 'string' && val.length > 0) {
          try {
            await lobby.importCharacterD2s(base64ToUint8(val))
          } catch {
            // Ignore corrupted save entry
          }
        }
      }
    } catch {
      // Ignore localStorage read errors
    }
  }

  const persistSinglePlayerSavesToStorage = async (): Promise<{
    readonly ok: boolean
    readonly error?: string | undefined
  }> => {
    const lobby = getLocalLobbyProvider()
    if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return { ok: true }
    try {
      const chars = await lobby.listCharacters()
      const out: Record<string, string> = {}
      for (const c of chars) {
        const bytes = await lobby.exportCharacterD2s(c.name)
        if (bytes instanceof Uint8Array && bytes.byteLength > 0) {
          out[c.name] = uint8ToBase64(bytes)
        }
      }
      window.localStorage?.setItem(SINGLE_PLAYER_SAVES_STORAGE_KEY, JSON.stringify(out))
      return { ok: true }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        error:
          settingsStore.get().lang === 'en'
            ? `Browser storage could not persist saves (${detail}); please download .d2s backup`
            : `浏览器本地存储写入失败（${detail}），请及时下载 .d2s 备份`,
      }
    }
  }

  const triggerBrowserFileDownload = (
    bytes: Uint8Array,
    filename: string,
    mimeType = 'application/octet-stream',
  ): void => {
    const blob = new Blob([new Uint8Array(bytes)], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => {
      URL.revokeObjectURL(url)
    }, 1000)
  }

  const isSinglePlayerSaveManagerAvailable = (): boolean => {
    if (!singlePlayerAllowed || isChildSlot) return false
    const snap = session.getSnapshot()
    if (isOnlineSessionSnapshot(snap) || snap.phase === 'replay') return false
    if (snap.isSinglePlayer === true) return true
    return (
      flowState.playMode === 'single' &&
      (flowState.stage === 'char_create' ||
        flowState.stage === 'char_select' ||
        flowState.stage === 'door_loading' ||
        flowState.stage === 'in_game' ||
        flowState.stage === 'end_game')
    )
  }

  const isSinglePlayerSaveEditorAvailable = (): boolean => {
    if (!singlePlayerAllowed || isChildSlot || inGameView) return false
    const snap = session.getSnapshot()
    if (isOnlineSessionSnapshot(snap) || snap.phase === 'replay' || snap.phase === 'ingame') {
      return false
    }
    return (
      flowState.playMode === 'single' &&
      (flowState.stage === 'char_select' || flowState.stage === 'char_create')
    )
  }

  const getActiveSinglePlayerCharName = (): string | null => {
    const snap = session.getSnapshot()
    if (snap.phase !== 'ingame' || !snap.isSinglePlayer) return null
    return (
      snap.selectedChar ||
      flowState.roster[flowState.selectedSlotIndex]?.name ||
      null
    )
  }

  const refreshSinglePlayerFrontendRoster = async (
    preserveSelectedName?: string,
  ): Promise<void> => {
    if (inGameView || flowState.playMode !== 'single') return
    const lobby = getLocalLobbyProvider()
    if (!lobby) return
    const chars = await lobby.listCharacters()
    applyOnlineCharactersToFlowState(flowState, chars, {
      stayOnCharSelect: chars.length > 0,
      ...(preserveSelectedName ? { preserveSelectedName } : {}),
    })
    flowState.onlineConnected = false
    preloadSelectedCharacterAssets(flowState)
    syncSinglePlayerSavesToolbarButton()
    frontendRenderer.render(performance.now())
  }

  let disposeSinglePlayerSavesToolbarButton: (() => void) | null = null
  const removeSinglePlayerSavesToolbarButton = (): void => {
    if (disposeSinglePlayerSavesToolbarButton !== null) {
      disposeSinglePlayerSavesToolbarButton()
      disposeSinglePlayerSavesToolbarButton = null
    }
  }
  const syncSinglePlayerSavesToolbarButton = (): void => {
    if (!isSinglePlayerSaveEditorAvailable()) {
      singlePlayerSaveEditorModalRef?.close()
    }
    if (!isSinglePlayerSaveManagerAvailable()) {
      removeSinglePlayerSavesToolbarButton()
      singlePlayerSaveModalRef?.close()
      return
    }
    if (disposeSinglePlayerSavesToolbarButton !== null) return
    const handle = toolbar.addContribution({
      domId: 'd2-toolbar-sp-saves-btn',
      kind: 'button',
      iconSvg: TOOLBAR_SP_SAVES_ICON_SVG,
      label: { zh: '单机存档', en: 'SP Saves' },
      tooltip: {
        zh: '上传、下载与管理单机 .d2s 角色存档（支持局内实时导出）',
        en: 'Upload, download & manage Single-Player .d2s saves (with live in-game export)',
      },
      onClick: () => {
        singlePlayerSaveModalRef?.open()
      },
    })
    disposeSinglePlayerSavesToolbarButton = () => {
      handle.dispose()
    }
  }

  const listSinglePlayerSaveEntries = async (): Promise<readonly SinglePlayerSaveRosterEntry[]> => {
    if (!singlePlayerAllowed) return []
    await ensureSinglePlayerSavesHydrated()
    const lobby = getLocalLobbyProvider()
    if (!lobby) return []
    const chars = await lobby.listCharacters()
    const activeName = getActiveSinglePlayerCharName()
    const entries: SinglePlayerSaveRosterEntry[] = []
    for (const c of chars) {
      const bytes =
        typeof lobby.exportCharacterD2s === 'function'
          ? await lobby.exportCharacterD2s(c.name)
          : null
      const isActive =
        activeName !== null && activeName.toLowerCase() === c.name.toLowerCase()
      entries.push({
        name: c.name,
        classId: c.charClass,
        level: Math.max(1, Math.min(99, c.level || 1)),
        isExpansion: c.expansion,
        isHardcore: c.hardcore,
        isDead: c.dead,
        progression: c.progression ?? 0,
        activeDifficulty: c.difficulty,
        activeAct: Math.max(0, Math.min(4, c.act)) as 0 | 1 | 2 | 3 | 4,
        byteLength: bytes?.byteLength ?? 0,
        isActiveInGame: isActive,
      })
    }
    return entries
  }

  const singlePlayerSaveModal = createSinglePlayerSaveModal({
    getLang: () => settingsStore.get().lang,
    isAvailable: isSinglePlayerSaveManagerAvailable,
    isInGame: () => {
      const snap = session.getSnapshot()
      return singlePlayerAllowed && snap.phase === 'ingame' && snap.isSinglePlayer === true
    },
    getActiveInGameCharName: getActiveSinglePlayerCharName,
    listSaves: listSinglePlayerSaveEntries,
    importSaveBytes: async (bytes) => {
      if (!isSinglePlayerSaveManagerAvailable()) {
        return { ok: false, error: 'Single Player save import is not available' }
      }
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.importCharacterD2s !== 'function') {
        return { ok: false, error: 'Single Player local lobby provider is not registered' }
      }
      try {
        const res = await lobby.importCharacterD2s(bytes)
        const importedChar = 'character' in res ? res.character : undefined
        const persisted = await persistSinglePlayerSavesToStorage()
        await refreshSinglePlayerFrontendRoster(importedChar?.name)
        return {
          ok: true,
          charName: importedChar?.name,
          ...(persisted.ok ? {} : { storageWarning: persisted.error }),
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
    exportSaveBytes: async (charName) => {
      if (!isSinglePlayerSaveManagerAvailable()) return null
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return null
      return await lobby.exportCharacterD2s(charName)
    },
    exportLiveInGameSaveBytes: async () => {
      if (!isSinglePlayerSaveManagerAvailable()) return null
      const snap = session.getSnapshot()
      if (snap.phase !== 'ingame' || !snap.isSinglePlayer) return null
      const bytes = session.exportSinglePlayerD2s()
      const name = getActiveSinglePlayerCharName() || 'Hero'
      const lobby = getLocalLobbyProvider()
      let storageWarning: string | undefined
      if (lobby && typeof lobby.importCharacterD2s === 'function') {
        try {
          await lobby.importCharacterD2s(bytes)
          const persisted = await persistSinglePlayerSavesToStorage()
          if (!persisted.ok) storageWarning = persisted.error
        } catch {
          // Best-effort sync to localStorage; still return authoritative live bytes
        }
      }
      return { name, bytes, ...(storageWarning ? { storageWarning } : {}) }
    },
    deleteSave: async (charName) => {
      if (!isSinglePlayerSaveManagerAvailable()) {
        return { ok: false, error: 'Single Player save delete is not available' }
      }
      const activeName = getActiveSinglePlayerCharName()
      if (activeName && activeName.toLowerCase() === charName.toLowerCase()) {
        return { ok: false, error: 'Cannot delete the active in-game character' }
      }
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby) {
        return { ok: false, error: 'Single Player local lobby provider is not registered' }
      }
      try {
        await lobby.deleteCharacter(charName)
        const persisted = await persistSinglePlayerSavesToStorage()
        await refreshSinglePlayerFrontendRoster()
        return {
          ok: true,
          ...(persisted.ok ? {} : { storageWarning: persisted.error }),
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    enterCharacter: async (charName) => {
      if (inGameView || !isSinglePlayerSaveManagerAvailable()) return
      const lobby = getLocalLobbyProvider()
      if (!lobby) return
      await lobby.selectCharacter(charName)
      const idx = flowState.roster.findIndex(
        (c) => c.name.toLowerCase() === charName.toLowerCase(),
      )
      if (idx >= 0) flowState.selectedSlotIndex = idx
      preloadSelectedCharacterAssets(flowState)
      await startSinglePlayerGame(flowState, charName)
    },
    editSave: async (charName) => {
      if (!isSinglePlayerSaveEditorAvailable()) return
      await singlePlayerSaveEditorModalRef?.open(charName)
    },
    downloadFile: triggerBrowserFileDownload,
    closeOtherModals: () => {
      closeCharacterSkinManagerModal()
      singlePlayerSaveEditorModalRef?.close()
      closeRegisteredPluginModals()
      pluginMenuRef?.close()
      toolbar.closeModals()
    },
    onNotify: (msg, color) => {
      const lang = settingsStore.get().lang
      hudManager.toasts.push(
        {
          title: lang === 'en' ? msg.en : msg.zh,
          color,
        },
        performance.now(),
      )
    },
  })
  singlePlayerSaveModalRef = singlePlayerSaveModal

  const singlePlayerSaveEditorModal = createSinglePlayerSaveEditorModal({
    getLang: () => settingsStore.get().lang,
    isAvailable: isSinglePlayerSaveEditorAvailable,
    loadSaveBytes: async (charName) => {
      if (!isSinglePlayerSaveEditorAvailable()) return null
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return null
      return await lobby.exportCharacterD2s(charName)
    },
    saveEditedBytes: async (charName, bytes) => {
      if (!isSinglePlayerSaveEditorAvailable()) {
        return { ok: false, error: 'Single Player save editor is only available on Character Select' }
      }
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.importCharacterD2s !== 'function') {
        return { ok: false, error: 'Single Player local lobby provider is not registered' }
      }
      try {
        await lobby.importCharacterD2s(bytes)
        const persisted = await persistSinglePlayerSavesToStorage()
        await refreshSinglePlayerFrontendRoster(charName)
        singlePlayerSaveModalRef?.refresh()
        return {
          ok: true,
          ...(persisted.ok ? {} : { storageWarning: persisted.error }),
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
    downloadFile: triggerBrowserFileDownload,
    closeOtherModals: () => {
      closeCharacterSkinManagerModal()
      singlePlayerSaveModalRef?.close()
      closeRegisteredPluginModals()
      pluginMenuRef?.close()
      toolbar.closeModals()
    },
    onNotify: (msg, color) => {
      const lang = settingsStore.get().lang
      hudManager.toasts.push(
        {
          title: lang === 'en' ? msg.en : msg.zh,
          color,
        },
        performance.now(),
      )
    },
  })
  singlePlayerSaveEditorModalRef = singlePlayerSaveEditorModal

  // `#2037` Single Player play recording: a toolbar export button exists only while a recorded game
  // (started with the `char_select` "record this game" option) is attached.
  let disposePlayRecordingExportButton: (() => void) | null = null
  const removePlayRecordingExportButton = (): void => {
    if (disposePlayRecordingExportButton !== null) {
      disposePlayRecordingExportButton()
      disposePlayRecordingExportButton = null
    }
  }
  const installPlayRecordingExportButton = (source: PlayRecordingExportSource): void => {
    removePlayRecordingExportButton()
    const handle = toolbar.addContribution({
      domId: 'd2-toolbar-play-recording-export-btn',
      kind: 'button',
      label: { zh: '导出录制', en: 'Export Recording' },
      tooltip: {
        zh: '导出本局实玩录制包（初始 .d2s + Oracle 场景 + .d2cap）',
        en: 'Export this game as a play recording bundle (initial .d2s + Oracle scenario + .d2cap)',
      },
      onClick: () => {
        const bundle = source.playRecorder.exportBundle({
          frames: source.tickCount,
          createdAt: new Date().toISOString(),
        })
        const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${bundle.name}.d2play.json`
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
      },
    })
    disposePlayRecordingExportButton = () => {
      handle.dispose()
    }
  }

  const startSinglePlayerGame = async (st: BnetFlowState, charName: string): Promise<void> => {
    assertSinglePlayerAllowed()
    closeAllModals()
    st.stage = 'door_loading'
    st.stageTicks = 0
    st.doorFrame = 0
    st.sceneReady = false
    st.createGameError = null
    st.lastError = null
    st.charCreateError = null
    st.popupModal = null
    st.popup = null
    st.statusText = ''
    frontendRenderer.render(performance.now())
    try {
      const lobby = getLocalLobbyProvider()
      if (!lobby) {
        throw new Error('Single Player local server provider is not registered')
      }
      await Promise.all([inGameAssetsPromise, loadSinglePlayerData()])
      if (session.phase === 'ingame') {
        throw new Error('Single Player game requested while another game is still active')
      }
      const diffNum: 0 | 1 | 2 =
        st.difficulty === 'hell' ? 2 : st.difficulty === 'nightmare' ? 1 : 0
      const adapter = await lobby.enterGame({
        charName,
        difficulty: diffNum,
        areaLevelSource: createMapServiceAreaLevelSource(mapService),
        ...(st.recordSinglePlayer === true ? { recordPlay: true } : {}),
      })
      const writeCharacterProgression = lobby.writeCharacterProgression?.bind(lobby)
      if (!writeCharacterProgression) {
        adapter.leave()
        throw new Error('Single Player local server provider cannot persist character progression')
      }
      const characters = await lobby.listCharacters()
      const selected = characters.find((c) => c.name.toLowerCase() === charName.toLowerCase())
      if (!selected) {
        adapter.leave()
        throw new Error(`Single Player character "${charName}" is not in the local character list`)
      }
      // Same in-game lifecycle as Battle.net: the session owns the game-init reset, the 25 Hz adapter
      // tick (`OnlineSession.tick`), game completion and the intentional leave.
      if (!st.gameName.trim()) {
        st.gameName = `${selected.name}1`
      }
      session.attachGameServer(adapter, {
        localCharacter: {
          characters,
          selectedName: selected.name,
          writeProgression: writeCharacterProgression,
        },
      })
      session.tick(D2_LOGIC_TICK_MS, performance.now())
      if (isPlayRecordingExportSource(adapter)) {
        installPlayRecordingExportButton(adapter)
      }
      await persistSinglePlayerSavesToStorage()
      st.sceneReady = true
      st.stage = 'in_game'
      st.stageTicks = 0
      st.tickAccumulatorMs = 0
      st.lastFrameTimeMs = null
      inGameView = true
      syncSinglePlayerSavesToolbarButton()
      syncVisibility()
    } catch (err) {
      const friendlyMsg = err instanceof Error ? err.message : String(err)
      session.audioRuntime.playOptionsMusic()
      st.stage = 'char_select'
      st.stageTicks = 0
      st.doorFrame = 0
      st.sceneReady = false
      st.tickAccumulatorMs = 0
      st.lastFrameTimeMs = null
      resetHeroAvatarAnims(st)
      st.lastError = friendlyMsg
      openPopupModal(st, friendlyMsg, 'char_select')
      syncVisibility()
      frontendRenderer.render(performance.now())
    }
  }

  const returnToLobby = (): void => {
    closeAllModals()
    removePlayRecordingExportButton()
    // Normally reached after the session already left the game (phase `idle`/`lobby`); a Single Player
    // game still attached must finish `leaveGame()` (which writes the updated `.d2s` save) before
    // `persistSinglePlayerSavesToStorage()` and `lobby.listCharacters()` reload `flowState.roster`.
    const leaveLocalGame = flowState.playMode === 'single' && session.phase === 'ingame'
    const selectedName = flowState.roster[flowState.selectedSlotIndex]?.name
    inGameView = false
    ownHeroArtKicked = false
    releaseInGameSceneCaches()
    flowState.sceneReady = false
    flowState.disconnectError = null
    session.hudManager.setCursorLayerActive(false)
    if (flowState.playMode === 'single') {
      flowState.lastError = null
      flowState.popupModal = null
      const lobby = getLocalLobbyProvider()
      void (async () => {
        if (leaveLocalGame) {
          await session.leaveGame()
        }
        await persistSinglePlayerSavesToStorage()
        if (lobby) {
          const chars = await lobby.listCharacters()
          applyOnlineCharactersToFlowState(flowState, chars, {
            stayOnCharSelect: true,
            preserveSelectedName: selectedName,
          })
          flowState.onlineConnected = false
          frontendRenderer.render(performance.now())
        }
      })()
      flowState.stage = 'char_select'
      flowState.activeInput = null
      toolbar.setConnectionState({ phase: 'disconnected', rttMs: null })
    } else {
      const prevGameName = flowState.gameName.trim()
      if (prevGameName) {
        recordRecentRealmGameName(prevGameName, session.loginHost)
      }
      flowState.stage = 'bnet_lobby'
      flowState.lobbySubPanel = 'create'
      resetLobbyGameFormState(flowState)
      flowState.activeInput = 'gameName'
      toolbar.setConnectionState({ phase: 'mcp', rttMs: session.pingMs })
    }
    flowState.stageTicks = 0
    flowState.doorFrame = 0
    flowState.tickAccumulatorMs = 0
    flowState.lastFrameTimeMs = null
    resetHeroAvatarAnims(flowState)
    syncSinglePlayerSavesToolbarButton()
    session.audioRuntime.playTitleMusic()
    syncVisibility()
    frontendRenderer.render(performance.now())
  }

  /** D2Client victory screen `0x6faf3a70` after S2C `0x61 07`; dismissing it continues to the lobby. */
  const showVictoryScreen = (completion: GameCompletion113c): void => {
    const selectedChar = flowState.roster[flowState.selectedSlotIndex]
    if (selectedChar) {
      const actsPerDiff = selectedChar.isExpansion ? 5 : 4
      const completedProg = Math.max(
        selectedChar.progression ?? 0,
        completion.newProgression,
        (session.world.difficulty + 1) * actsPerDiff,
      )
      selectedChar.progression = completedProg
      selectedChar.maxDifficulty = getCharacterMaxDifficulty({
        isExpansion: selectedChar.isExpansion,
        progression: completedProg,
      })
    }
    inGameView = false
    ownHeroArtKicked = false
    releaseInGameSceneCaches()
    flowState.sceneReady = false
    session.hudManager.setCursorLayerActive(false)
    flowState.stage = 'end_game'
    flowState.disconnectError = null
    flowState.endGame = {
      nameLine: completion.nameLine,
      titleLine: completion.titleLine,
      expansion: completion.expansion,
      pressed: false,
    }
    flowState.stageTicks = 0
    flowState.tickAccumulatorMs = 0
    flowState.lastFrameTimeMs = null
    if (flowState.playMode === 'single') {
      void persistSinglePlayerSavesToStorage()
      toolbar.setConnectionState({ phase: 'disconnected', rttMs: null })
    } else {
      toolbar.setConnectionState({ phase: 'mcp', rttMs: session.pingMs })
    }
    syncVisibility()
    frontendRenderer.render(performance.now())
  }
  frontendRenderer.onEndGameDone = () => {
    returnToLobby()
  }

  /** `D2Client.dll 0x6FAF3420` / `0x6FAF3A40`: 600-frame black-screen disconnect message before lobby. */
  const showDisconnectErrorScreen = (ev: GameDisconnectErrorEvent): void => {
    closeAllModals()
    removePlayRecordingExportButton()
    inGameView = false
    ownHeroArtKicked = false
    releaseInGameSceneCaches()
    flowState.sceneReady = false
    flowState.popupModal = null
    flowState.popup = null
    flowState.activeInput = null
    session.hudManager.setCursorLayerActive(false)
    flowState.stage = 'disconnect_error'
    flowState.disconnectError = {
      errorCode: ev.errorCode,
      stringId: ev.stringId,
      message: ev.message,
      remainingFrames: ev.remainingFrames,
      returnTarget: ev.returnToLobby
        ? flowState.playMode === 'single'
          ? 'char_select'
          : 'lobby'
        : 'login',
    }
    flowState.stageTicks = 0
    flowState.tickAccumulatorMs = 0
    flowState.lastFrameTimeMs = null
    if (ev.returnToLobby && flowState.playMode !== 'single') {
      toolbar.setConnectionState({ phase: 'mcp', rttMs: session.pingMs })
    }
    syncVisibility()
    frontendRenderer.render(performance.now())
  }

  frontendRenderer.onDisconnectErrorDone = (_state, finished) => {
    session.clearDisconnectError()
    if (finished.returnTarget === 'login') {
      returnToLoginAfterSessionLoss(flowState, finished.message)
      syncVisibility()
      frontendRenderer.render(performance.now())
      return
    }
    returnToLobby()
  }

  let bnetConnectPending = false
  let joinListRefreshSeq = 0
  let joinListRefreshInFlight = false
  let lastJoinListRefreshMs: number | null = null
  let typedJoinGameProbeSeq = 0
  let typedJoinGameProbeTimer: ReturnType<typeof setTimeout> | null = null

  const fetchJoinGameDetails = async (st: BnetFlowState, gameName: string): Promise<void> => {
    try {
      const info = await session.getGameInfo(gameName)
      if (isRealmGameInfoOpen(info)) {
        recordRecentRealmGameName(gameName, session.loginHost)
      } else {
        removeRecentRealmGameName(gameName, session.loginHost)
      }
      if (
        (st.selectedGameName === gameName || st.gameName.trim() === gameName) &&
        st.lobbySubPanel === 'join'
      ) {
        st.selectedGameInfo = info
      }
    } catch (err) {
      if (err instanceof SessionLostError) return
    }
    frontendRenderer.render(performance.now())
  }

  const refreshJoinGameList = async (st: BnetFlowState, nowMs = performance.now()): Promise<void> => {
    const seq = ++joinListRefreshSeq
    joinListRefreshInFlight = true
    lastJoinListRefreshMs = nowMs
    let infoFetchedInThisPass: string | null = null
    const selectedChar = st.roster[st.selectedSlotIndex]
    const flags = selectedChar?.isHardcore ? 0x800 : 0
    try {
      const games = await session.listGames('', {
        flags,
        onGame: (_game, partialGames) => {
          if (seq !== joinListRefreshSeq || st.stage !== 'bnet_lobby' || st.lobbySubPanel !== 'join') {
            return
          }
          const res = applyRealmGamesToFlowState(st, partialGames, { finalized: false })
          frontendRenderer.render(performance.now())
          if (
            res.shouldFetchGameInfo &&
            res.selectedGameName &&
            infoFetchedInThisPass !== res.selectedGameName
          ) {
            infoFetchedInThisPass = res.selectedGameName
            void fetchJoinGameDetails(st, res.selectedGameName)
          }
        },
      })
      if (seq !== joinListRefreshSeq || st.stage !== 'bnet_lobby' || st.lobbySubPanel !== 'join') {
        return
      }
      for (const g of games) {
        if (g.name) {
          recordRecentRealmGameName(g.name, session.loginHost)
        }
      }

      // Probe known/recent candidate room names (e.g. rooms created or encountered in this browser
      // that PvPGN d2cs_gamelist_cb omits from MCP_GAMELIST when playerCount === 0 or passworded)
      const listedLower = new Set(games.map((g) => g.name.toLowerCase()))
      const candidateNames: string[] = []
      const addCandidate = (rawName: string) => {
        const trimmed = rawName.trim()
        if (!trimmed) return
        const lower = trimmed.toLowerCase()
        if (listedLower.has(lower)) return
        if (candidateNames.some((c) => c.toLowerCase() === lower)) return
        candidateNames.push(trimmed)
      }
      addCandidate(st.gameName)
      addCandidate(st.selectedGameName)
      for (const recentName of getRecentRealmGameNames(session.loginHost)) {
        if (candidateNames.length >= 4) break
        addCandidate(recentName)
      }
      for (const prev of st.realmGames) {
        if (candidateNames.length >= 4) break
        addCandidate(prev.name)
      }

      if (games.length > 0 && candidateNames.length > 0) {
        applyRealmGamesToFlowState(st, games, { finalized: false })
        frontendRenderer.render(performance.now())
      }

      const probedGames: {
        readonly index: number
        readonly name: string
        readonly description: string
        readonly playerCount: number
        readonly status: number
      }[] = []
      const probedInfoByLower = new Map<string, LobbyJoinGameInfo>()

      if (candidateNames.length > 0) {
        const probedResults = await Promise.all(
          candidateNames.map(async (candidate) => {
            try {
              const info = await session.getGameInfo(candidate)
              return { candidate, info }
            } catch (err) {
              if (err instanceof SessionLostError) throw err
              return { candidate, info: null }
            }
          }),
        )
        if (seq !== joinListRefreshSeq || st.stage !== 'bnet_lobby' || st.lobbySubPanel !== 'join') {
          return
        }
        for (const { candidate, info } of probedResults) {
          if (info && isRealmGameInfoOpen(info)) {
            recordRecentRealmGameName(candidate, session.loginHost)
            if (isRealmGameStatusCompatibleWithCharacter(info.status, selectedChar)) {
              const resolvedName = info.name || candidate
              probedGames.push({
                index: 0,
                name: resolvedName,
                description: info.description ?? '',
                playerCount: info.players.length,
                status: info.status,
              })
              probedInfoByLower.set(resolvedName.toLowerCase(), info)
            }
          } else if (info) {
            removeRecentRealmGameName(candidate, session.loginHost)
          }
        }
      }

      lastJoinListRefreshMs = performance.now()
      const mergedGames = probedGames.length > 0 ? [...games, ...probedGames] : games
      const res = applyRealmGamesToFlowState(st, mergedGames, { finalized: true })
      const preloadedInfo = res.selectedGameName
        ? probedInfoByLower.get(res.selectedGameName.toLowerCase())
        : undefined
      if (preloadedInfo) {
        st.selectedGameInfo = preloadedInfo
        infoFetchedInThisPass = res.selectedGameName
      }
      frontendRenderer.render(performance.now())
      if (
        res.shouldFetchGameInfo &&
        res.selectedGameName &&
        infoFetchedInThisPass !== res.selectedGameName
      ) {
        infoFetchedInThisPass = res.selectedGameName
        await fetchJoinGameDetails(st, res.selectedGameName)
      }
    } catch (err) {
      if (err instanceof SessionLostError) return
    } finally {
      if (seq === joinListRefreshSeq) {
        joinListRefreshInFlight = false
      }
    }
    frontendRenderer.render(performance.now())
  }

  const handleSinglePlayerEntry = async (st: BnetFlowState): Promise<void> => {
    assertSinglePlayerAllowed()
    st.playMode = 'single'
    st.onlineConnected = false
    st.lastError = null
    st.loginError = null
    st.charCreateError = null
    st.statusText = ''
    toolbar.setConnectionState({ phase: 'disconnected', rttMs: null })
    const lobby = getLocalLobbyProvider()
    if (lobby) {
      await ensureSinglePlayerSavesHydrated()
      const chars = await lobby.listCharacters()
      applyOnlineCharactersToFlowState(st, chars)
      st.onlineConnected = false
      preloadSelectedCharacterAssets(st)
    }
    syncSinglePlayerSavesToolbarButton()
    frontendRenderer.render(performance.now())
  }

  const handleExportSinglePlayerCharacter = async (
    st: BnetFlowState,
    charName: string,
  ): Promise<void> => {
    assertSinglePlayerAllowed()
    await ensureSinglePlayerSavesHydrated()
    const lobby = getLocalLobbyProvider()
    if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return
    try {
      const bytes = await lobby.exportCharacterD2s(charName)
      if (!bytes || bytes.byteLength === 0) {
        const msg =
          settingsStore.get().lang === 'en'
            ? `Save file for "${charName}" was not found.`
            : `未找到角色「${charName}」的存档数据。`
        openPopupModal(st, msg, 'char_select')
        frontendRenderer.render(performance.now())
        return
      }
      triggerBrowserFileDownload(bytes, sanitizeD2sDownloadFilename(charName))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      openPopupModal(st, msg, 'char_select')
      frontendRenderer.render(performance.now())
    }
  }

  const baseAsyncHandlers: FrontendAsyncHandlers = {
    onFrontendStageChange: () => {
      syncSinglePlayerSavesToolbarButton()
    },
    onConnect: async (st) => {
      st.playMode = 'bnet'
      syncSinglePlayerSavesToolbarButton()
      bnetConnectPending = true
      setBnetConnectStage(st, 0, frontendRenderer.getLocalizedStrings())
      st.lastError = null
      st.loginError = null
      toolbar.setConnectionState({ phase: 'connecting', rttMs: null })
      frontendRenderer.render(performance.now())
      await Promise.resolve()
      if (st.stage !== 'bnet_connecting') {
        bnetConnectPending = false
        return
      }
      setBnetConnectStage(st, 2, frontendRenderer.getLocalizedStrings())
      frontendRenderer.render(performance.now())
      await Promise.resolve()
      if (st.stage === 'bnet_connecting') {
        bnetConnectPending = false
        setBnetConnectStage(st, 3, frontendRenderer.getLocalizedStrings())
        st.statusText = ''
        st.stage = 'bnet_login'
        st.stageTicks = 0
        st.activeInput = st.accountName.trim().length > 0 ? 'accountPassword' : 'accountName'
        frontendRenderer.render(performance.now())
      }
    },
    onLogin: async (st, createNewAccount) => {
      const username = st.accountName.trim()
      const password = st.accountPassword
      if (!username) {
        return
      }
      if (loginInFlight) return
      loginInFlight = true
      const localizedStrings = frontendRenderer.getLocalizedStrings() as unknown as Record<
        string,
        string | undefined
      >
      st.statusText = localizedStrings['5174'] ?? localizedStrings.accessingAccount ?? ''
      st.loginError = null
      st.lastError = null
      frontendRenderer.render(performance.now())
      const targetHost = settingsStore.get().serverHost || 'www.laiseek.xyz'
      try {
        const res = createNewAccount
          ? await session.createAccountAndLogin({ username, password, host: targetHost })
          : await session.login({ username, password, host: targetHost })
        try {
          window.localStorage?.setItem('d2_last_bnet_account', username)
        } catch {
          // Ignore localStorage write errors
        }
        if (res.realms[0]) {
          st.gateway = res.realms[0].title
        }
        st.statusText = ''
        applyOnlineCharactersToFlowState(st, res.characters, {
          stayOnCharSelect: Boolean(createNewAccount),
        })
        preloadSelectedCharacterAssets(st)
      } catch (err) {
        st.statusText = ''
        if (err instanceof BncsCreateAccountError) {
          applyCreateAccountServerError(
            st,
            err.status,
            frontendRenderer.getLocalizedStrings() as unknown as Record<string, unknown>,
          )
        } else if (!(err instanceof SessionLostError)) {
          // A lost session was already routed to the login screen by `onSessionLost`.
          const friendlyMsg = formatBnetLoginError(err)
          st.loginError = friendlyMsg
          st.lastError = friendlyMsg
          openPopupModal(st, friendlyMsg, 'bnet_login')
        }
      } finally {
        loginInFlight = false
      }
      frontendRenderer.render(performance.now())
    },
    onCreateCharacter: async (st) => {
      const name = st.charName.trim()
      if (!name || name.length < 2 || name.length > 15 || !st.selectedClass) {
        return
      }
      st.statusText = ''
      st.charCreateError = null
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        const classMap: Record<string, CharClassId> = {
          am: 0,
          so: 1,
          ne: 2,
          pa: 3,
          ba: 4,
          dz: 5,
          as: 6,
        }
        const classId = st.selectedClass === null ? undefined : classMap[st.selectedClass]
        if (classId === undefined) throw new Error(`Unknown selected class ${String(st.selectedClass)}`)
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          await lobby.createCharacter({
            name,
            classId,
            hardcore: st.isHardcore,
            expansion: st.isExpansion,
            ladder: false,
          })
          await persistSinglePlayerSavesToStorage()
          const chars = await lobby.listCharacters()
          applyOnlineCharactersToFlowState(st, chars, { stayOnCharSelect: true })
          st.onlineConnected = false
          const createdIdx = st.roster.findIndex((c) => c.name.toLowerCase() === name.toLowerCase())
          if (createdIdx >= 0) {
            st.selectedSlotIndex = createdIdx
          }
          st.charName = ''
          st.selectedClass = null
          preloadSelectedCharacterAssets(st)
          await startSinglePlayerGame(st, name)
          return
        }
        const chars = await session.createCharacter({
          name,
          classId,
          hardcore: st.isHardcore,
          expansion: st.isExpansion,
          ladder: st.isLadder,
        })
        session.audioRuntime.playOptionsMusic()
        applyOnlineCharactersToFlowState(st, chars)
        preloadSelectedCharacterAssets(st)
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterCreateError(err)
        st.charCreateError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_create')
      }
      frontendRenderer.render(performance.now())
    },
    onDeleteCharacter: async (st, charName) => {
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          await lobby.deleteCharacter(charName)
          await persistSinglePlayerSavesToStorage()
          const chars = await lobby.listCharacters()
          applyOnlineCharactersToFlowState(st, chars, { stayOnCharSelect: true })
          st.onlineConnected = false
        } else {
          const chars = await session.deleteCharacter(charName)
          applyOnlineCharactersToFlowState(st, chars)
        }
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterActionError(err, 'delete')
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_select')
      }
      frontendRenderer.render(performance.now())
    },
    onConvertCharacter: async (st, charName) => {
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          const chars =
            typeof lobby.convertCharacterToExpansion === 'function'
              ? await lobby.convertCharacterToExpansion(charName)
              : await lobby.listCharacters()
          await persistSinglePlayerSavesToStorage()
          applyOnlineCharactersToFlowState(st, chars, { stayOnCharSelect: true })
          st.onlineConnected = false
        } else {
          const chars = await session.convertCharacterToExpansion(charName)
          applyOnlineCharactersToFlowState(st, chars)
        }
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterActionError(err, 'upgrade')
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_select')
      }
      frontendRenderer.render(performance.now())
    },
    onSelectCharacter: async (st) => {
      const selected = st.roster[st.selectedSlotIndex]
      if (!selected) return
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          await lobby.selectCharacter(selected.name)
          preloadSelectedCharacterAssets(st)
          await startSinglePlayerGame(st, selected.name)
          return
        }
        await session.selectCharacter(selected.name)
        st.stage = 'bnet_lobby'
        st.stageTicks = 0
        resetHeroAvatarAnims(st)
        st.lobbySubPanel = 'create'
        resetLobbyGameFormState(st)
        st.activeInput = 'gameName'
        preloadSelectedCharacterAssets(st)
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterActionError(err, 'logon')
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_select')
      }
      frontendRenderer.render(performance.now())
    },
    onListGames: async (st) => {
      st.lobbySubPanel = 'join'
      st.activeInput = 'gameName'
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      await refreshJoinGameList(st)
    },
    onSelectJoinGame: async (st, gameName) => {
      st.selectedGameInfo = null
      st.joinGameDetailsScroll = 0
      frontendRenderer.render(performance.now())
      await fetchJoinGameDetails(st, gameName)
    },
    onTypeJoinGameName: (st, gameName) => {
      if (typedJoinGameProbeTimer !== null) {
        clearTimeout(typedJoinGameProbeTimer)
        typedJoinGameProbeTimer = null
      }
      const trimmed = gameName.trim()
      if (!trimmed) return
      const probeSeq = ++typedJoinGameProbeSeq
      typedJoinGameProbeTimer = setTimeout(() => {
        typedJoinGameProbeTimer = null
        if (
          probeSeq !== typedJoinGameProbeSeq ||
          st.stage !== 'bnet_lobby' ||
          st.lobbySubPanel !== 'join' ||
          st.gameName.trim() !== trimmed
        ) {
          return
        }
        void (async () => {
          try {
            const info = await session.getGameInfo(trimmed)
            if (
              probeSeq !== typedJoinGameProbeSeq ||
              st.stage !== 'bnet_lobby' ||
              st.lobbySubPanel !== 'join' ||
              st.gameName.trim() !== trimmed
            ) {
              return
            }
            if (isRealmGameInfoOpen(info)) {
              const resolvedName = info.name || trimmed
              recordRecentRealmGameName(resolvedName, session.loginHost)
              st.selectedGameInfo = info
              const selectedChar = st.roster[st.selectedSlotIndex]
              if (isRealmGameStatusCompatibleWithCharacter(info.status, selectedChar)) {
                const lower = resolvedName.toLowerCase()
                const existingIdx = st.realmGames.findIndex(
                  (g) => g.name.toLowerCase() === lower,
                )
                const entry = {
                  index: existingIdx >= 0 ? st.realmGames[existingIdx]!.index : 0,
                  name: resolvedName,
                  description: info.description ?? '',
                  playerCount: info.players.length,
                  flags: info.status,
                }
                if (existingIdx >= 0) {
                  const next = [...st.realmGames]
                  next[existingIdx] = entry
                  st.realmGames = next
                } else {
                  st.realmGames = [...st.realmGames, entry]
                }
              }
              frontendRenderer.render(performance.now())
            }
          } catch (err) {
            if (err instanceof SessionLostError) return
          }
        })()
      }, 250)
    },
    onCreateGame: async (st) => {
      const gameName = st.gameName.trim()
      if (!gameName) {
        return
      }
      const maxPlayers = Number.parseInt(st.maxPlayers.trim(), 10)
      if (!Number.isFinite(maxPlayers) || maxPlayers < 1 || maxPlayers > 8) {
        return
      }
      let levelDiff = 0xff
      if (st.charDifferenceEnabled) {
        const parsedDiff = Number.parseInt(st.charDifference.trim(), 10)
        if (!Number.isFinite(parsedDiff) || parsedDiff < 1 || parsedDiff > 99) {
          return
        }
        levelDiff = parsedDiff
      }
      const selectedChar = st.roster[st.selectedSlotIndex]
      if (selectedChar && !isDifficultyUnlocked(selectedChar, st.difficulty)) {
        const diffErr = new Error(
          `Difficulty "${st.difficulty}" is not unlocked for character "${selectedChar.name}" (progression=${selectedChar.progression})`,
        )
        const friendlyMsg = formatLobbyGameEnterError(diffErr, selectedChar.name)
        st.createGameError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'bnet_lobby')
        frontendRenderer.render(performance.now())
        return
      }
      const diffNum: 0 | 1 | 2 =
        st.difficulty === 'hell' ? 2 : st.difficulty === 'nightmare' ? 1 : 0
      closeAllModals()
      st.stage = 'door_loading'
      st.stageTicks = 0
      st.doorFrame = 0
      st.sceneReady = false
      st.createGameError = null
      st.lastError = null
      st.popupModal = null
      st.popup = null
      st.statusText = ''
      frontendRenderer.render(performance.now())
      try {
        await inGameAssetsPromise
        await session.enterGame({
          mode: 'create',
          spec: {
            name: gameName,
            password: st.gamePassword,
            description: st.gameDescription,
            difficulty: diffNum,
            maxPlayers,
            levelDiff,
          },
        })
        recordRecentRealmGameName(gameName, session.loginHost)
        st.sceneReady = true
        st.stage = 'in_game'
        st.stageTicks = 0
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        inGameView = true
        syncVisibility()
      } catch (err) {
        if (err instanceof SessionLostError) {
          inGameView = false
          ownHeroArtKicked = false
          session.audioRuntime.playTitleMusic()
          returnToLoginAfterSessionLoss(st, err.event.reason)
          syncVisibility()
          frontendRenderer.render(performance.now())
          return
        }
        const mcpStatus = parseMcpGameErrorStatus(err)
        if (mcpStatus?.kind === 'create' && mcpStatus.status === 0x1f) {
          // 0x1F = A Game Already Exists With That Name: record it so switching to Join Game probes and displays it
          recordRecentRealmGameName(gameName, session.loginHost)
        }
        const friendlyMsg = formatLobbyGameEnterError(
          err,
          selectedChar?.name ?? session.selectedChar,
        )
        session.audioRuntime.playTitleMusic()
        st.stage = 'bnet_lobby'
        st.stageTicks = 0
        st.doorFrame = 0
        st.sceneReady = false
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        resetHeroAvatarAnims(st)
        st.createGameError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'bnet_lobby')
        syncVisibility()
        frontendRenderer.render(performance.now())
      }
    },
    onJoinGame: async (st, gameName, gamePassword) => {
      const selectedChar = st.roster[st.selectedSlotIndex]
      closeAllModals()
      st.stage = 'door_loading'
      st.stageTicks = 0
      st.doorFrame = 0
      st.sceneReady = false
      st.createGameError = null
      st.lastError = null
      st.popupModal = null
      st.popup = null
      st.statusText = ''
      frontendRenderer.render(performance.now())
      try {
        await inGameAssetsPromise
        await session.enterGame({
          mode: 'join',
          name: gameName,
          password: gamePassword,
        })
        recordRecentRealmGameName(gameName, session.loginHost)
        st.sceneReady = true
        st.stage = 'in_game'
        st.stageTicks = 0
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        inGameView = true
        syncVisibility()
      } catch (err) {
        if (err instanceof SessionLostError) {
          inGameView = false
          ownHeroArtKicked = false
          session.audioRuntime.playTitleMusic()
          returnToLoginAfterSessionLoss(st, err.event.reason)
          syncVisibility()
          frontendRenderer.render(performance.now())
          return
        }
        const mcpStatus = parseMcpGameErrorStatus(err)
        if (mcpStatus?.kind === 'join') {
          if (mcpStatus.status === 0x2a) {
            removeRecentRealmGameName(gameName, session.loginHost)
            st.realmGames = st.realmGames.filter(
              (g) => g.name.toLowerCase() !== gameName.toLowerCase(),
            )
            if (st.selectedGameName.toLowerCase() === gameName.toLowerCase()) {
              st.selectedGameName = ''
              st.selectedGameInfo = null
            }
          } else {
            recordRecentRealmGameName(gameName, session.loginHost)
          }
        }
        const friendlyMsg = formatLobbyGameEnterError(
          err,
          selectedChar?.name ?? session.selectedChar,
        )
        session.audioRuntime.playTitleMusic()
        st.stage = 'bnet_lobby'
        st.stageTicks = 0
        st.doorFrame = 0
        st.sceneReady = false
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        resetHeroAvatarAnims(st)
        st.createGameError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'bnet_lobby')
        syncVisibility()
        frontendRenderer.render(performance.now())
      }
    },
    onLeaveLobby: () => {
      session.leaveLobbyChat()
    },
    onSendChat: async (st, text) => {
      try {
        await session.sendLobbyChat(text)
      } catch (err) {
        if (err instanceof SessionLostError) return
        const reason = err instanceof Error ? err.message : String(err)
        appendIncomingLobbyChatMessage(
          st,
          {
            kind: 'system',
            source: 'bncs',
            text: `Chat failed: ${reason}`,
            color: 1,
          },
          { inGameView, sessionPhase: session.phase },
        )
      }
      frontendRenderer.render(performance.now())
    },
  }
  frontendRenderer.setAsyncHandlers(baseAsyncHandlers)

  const [, siteConfig] = await Promise.all([frontendRenderer.load('/ui/frontend'), siteConfigPromise])
  singlePlayerAllowed = siteConfig.singlePlayerEnabled === true
  flowState.singlePlayerEnabled = singlePlayerAllowed
  plugins.refreshAvailability()
  notifyLocalItemDropSubscribers()
  if (singlePlayerAllowed) {
    if (capturedLocalLobbyProvider) {
      registerLocalLobbyProvider(capturedLocalLobbyProvider)
    }
    if (capturedLocalServerFactory) {
      registerLocalServerFactory(capturedLocalServerFactory)
    }
    const configuredBackend = siteConfig.singlePlayerBackend ?? 'd2kern-113c'
    if (configuredBackend !== 'd2kern-113c') {
      throw new Error(
        `Unsupported singlePlayerBackend "${String(configuredBackend)}": legacy server has been retired; only "d2kern-113c" is supported`,
      )
    }
    getLocalLobbyProvider()?.setBackend?.(configuredBackend)
    frontendRenderer.setAsyncHandlers({
      ...baseAsyncHandlers,
      onSinglePlayer: handleSinglePlayerEntry,
      onOpenSinglePlayerSaveManager: () => {
        singlePlayerSaveModal.open()
      },
      onExportSinglePlayerCharacter: handleExportSinglePlayerCharacter,
      onEditSinglePlayerCharacter: (_st, charName) => {
        void singlePlayerSaveEditorModal.open(charName)
      },
    })
  } else if (!isChildSlot) {
    registerLocalLobbyProvider(null)
    registerLocalServerFactory(null)
  }
  syncSinglePlayerSavesToolbarButton()
  session.audioRuntime.playTitleMusic()
  bootProgress.setStageFloor(100, '主菜单与大厅界面')
  await bootProgress.waitForIdle(200)
  bootProgress.complete()

  // Background streaming of heavy in-game assets (map, HUD, weather, atlases)
  tileGpuCache.ensureActPalette(1)
  const dummyPalette = { rgb: new Uint8Array(768), size: 256 as const }
  const rawAssetsReadyPromise = (async (): Promise<void> => {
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
      loadMonsterArtMap(
        DEFAULT_BASES,
        PRELOAD_MONSTER_IDS,
        dummyPalette,
        renderer,
        '',
        1,
      )
        .then((res) => {
          for (const [k, art] of res.map.entries()) {
            monsterArtMap.set(k.toLowerCase(), art)
            monsterArtMap.set(`token:${art.token.toLowerCase()}`, art)
          }
        })
        .catch((err) => {
          reportMissingArt('monster', 'preload-monsters', String(err))
        }),
      entityArtCache
        .loadIndex()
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

  inGameAssetsPromise = (async (): Promise<void> => {
    const [weatherAssets, loadedBackdrop] = await Promise.all([
      loadWeatherAssetsSafe(),
      loadBackdropAssets(),
      mapService.ensureLoaded(),
      hudManager.load('/ui'),
      rawAssetsReadyPromise,
    ])
    if (weatherAssets !== null) {
      session.weather.setAssets(weatherAssets)
    }
    backdropAssets = loadedBackdrop
  })()

  void inGameAssetsPromise.then(async () => {
    const updatedStatus = await getAssetCacheStatus()
    toolbar.setAssetCacheUsageBytes(updatedStatus.usageBytes)
  })

  // Subscribe to OnlineSession state changes & disconnects
  session.onStateChange(async (snap) => {
    if (snap.phase === 'ingame' || snap.phase === 'replay') {
      await inGameAssetsPromise
      if (session.weather.assets === null) {
        // Attempt background recovery once if initial boot fetch encountered a transient network glitch
        void loadWeatherAssetsSafe().then((recovered) => {
          if (recovered !== null && session.weather.assets === null) {
            session.weather.setAssets(recovered)
          }
        })
      }
      if (session.phase !== 'ingame' && session.phase !== 'replay') return
      closeAllModals()
      session.audioRuntime.prefetchBackground()
      inGameView = true
      flowState.sceneReady = true
      flowState.stage = 'in_game'
      flowState.stageTicks = 0
      flowState.tickAccumulatorMs = 0
      flowState.lastFrameTimeMs = null
      toolbar.setConnectionState({ phase: flowState.playMode === 'single' ? 'local' : 'd2gs', rttMs: snap.pingMs })
    } else if (
      snap.phase === 'lobby' ||
      (snap.phase === 'idle' && flowState.playMode === 'single')
    ) {
      if (flowState.stage === 'disconnect_error') {
        return
      }
      if (inGameView || flowState.stage === 'in_game') {
        const completion = session.takeGameCompletion()
        if (completion?.showVictoryScreen) {
          showVictoryScreen(completion)
          return
        }
        returnToLobby()
        return
      }
      if (flowState.playMode !== 'single') {
        toolbar.setConnectionState({ phase: 'mcp', rttMs: snap.pingMs })
      }
    } else if (snap.phase === 'connecting') {
      toolbar.setConnectionState({ phase: 'connecting', rttMs: null })
    } else if (snap.phase === 'disconnected' || snap.phase === 'error') {
      toolbar.setConnectionState({
        phase: snap.disconnectReason ? 'error' : 'disconnected',
        rttMs: null,
        diagnosticKind: snap.disconnectReason ? 'custom' : 'none',
        diagnosticMessage: snap.disconnectReason ?? undefined,
      })
    }
    syncSinglePlayerSavesToolbarButton()
    syncVisibility()
  })

  session.onChatMessage((entry) => {
    if (
      !appendIncomingLobbyChatMessage(flowState, entry, {
        inGameView,
        sessionPhase: session.phase,
      })
    ) {
      return
    }
    frontendRenderer.render(performance.now())
  })

  session.onGameDisconnectError((ev) => {
    if (ev.returnToLobby) {
      showDisconnectErrorScreen(ev)
    }
  })

  session.onSessionLost((ev) => {
    // Single handler for BNCS/MCP/D2GS loss on every screen: the session already disposed all
    // connections; show the login screen with the reason (no automatic reconnect).
    closeAllModals()
    inGameView = false
    ownHeroArtKicked = false
    releaseInGameSceneCaches()
    session.hudManager.setCursorLayerActive(false)
    session.audioRuntime.playTitleMusic()
    returnToLoginAfterSessionLoss(flowState, ev.reason)
    toolbar.setConnectionState({
      phase: 'error',
      rttMs: null,
      diagnosticKind: 'custom',
      diagnosticMessage: ev.reason,
    })
    syncVisibility()
    frontendRenderer.render(performance.now())
  })

  // Issue #1310: Layered browser gesture, side-button (X1/X2), context-menu, wheel zoom,
  // history back-stack sentinel, and active-session beforeunload protection.
  const gestureGuard = installBrowserGestureGuard({
    stageEl,
    stageWrapperEl,
    workspaceEl,
    isSessionActive: () =>
      inGameView || (session.phase !== 'disconnected' && session.phase !== 'error'),
  })
  bootDisposers.push(() => gestureGuard.dispose())

  refreshDisplayFn = (): void => {
    const nowMs = performance.now()
    closeAllModals()
    gestureGuard.exitPointerLock()
    if (!chatInputEl.hidden) {
      chatInputEl.value = ''
      chatInputEl.hidden = true
      syncChatInputToHud()
      chatInputEl.blur()
    }
    instanceFocused = true
    motionSmoother.reset()
    frontendRenderer.cursor.resetIdle(nowMs)
    syncStageViewportFit()
    session.refreshDisplayAndResync(nowMs)
    if (!inGameView) {
      frontendRenderer.render(nowMs)
    } else {
      renderFrame(nowMs)
    }
  }

  // Bind mouse & keyboard input
  const rawToStageCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    const rect = viewCanvas.getBoundingClientRect()
    const profile = getViewportProfile(settingsStore.get().viewport)
    const scaleX = rect.width > 0 ? profile.width / rect.width : 1
    const scaleY = rect.height > 0 ? profile.height / rect.height : 1
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    }
  }

  const toStageCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    const profile = getViewportProfile(settingsStore.get().viewport)
    return gestureGuard.resolveStageCoords(e, rawToStageCoords, profile.width, profile.height)
  }

  const toFrontendCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    return gestureGuard.resolveStageCoords(
      e,
      (ev) => frontendRenderer.eventToCanvasCoords(ev),
      800,
      600,
    )
  }

  trackListener(stageEl, 'mousemove', (e: MouseEvent) => {
    if (!inGameView) {
      const pt = toFrontendCoords(e)
      frontendRenderer.handleMouseMove(pt.x, pt.y, performance.now())
      return
    }
    const pt = toStageCoords(e)
    session.commandMapper.handlePointerMove(pt.x, pt.y, performance.now(), {
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
    })
  })

  // Issue #1310: When holding LMB/RMB in-game and the cursor slips into the 4:3 pillarbox
  // black bars (`#play-stage-wrapper`) or outside `#play-stage`, keep updating the clamped
  // stage pointer coordinates and ensure releasing the button outside `#play-stage` cleanly
  // ends the hold state.
  trackListener(window, 'mousemove', (e: MouseEvent) => {
    if (!instanceFocused) return
    if (!inGameView) return
    if (!session.commandMapper.isPointerDown()) return
    const targetNode = e.target as Node | null
    if (targetNode && typeof stageEl.contains === 'function' && stageEl.contains(targetNode)) {
      return
    }
    const profile = getViewportProfile(settingsStore.get().viewport)
    const raw = rawToStageCoords(e)
    const clampedX = Math.max(0, Math.min(profile.width, raw.x))
    const clampedY = Math.max(0, Math.min(profile.height, raw.y))
    session.commandMapper.handlePointerMove(clampedX, clampedY, performance.now(), {
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
    })
  })

  // The victory screen's handler table (D2Client 0x6fba4828) maps WM_RBUTTONDOWN/UP like the left button.
  const isFrontendClickButton = (button: number): boolean =>
    button === 0 || (button === 2 && flowState.stage === 'end_game')

  trackListener(stageEl, 'mousedown', (e: MouseEvent) => {
    session.audioRuntime.unlock()
    if (!inGameView) {
      ;(e as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper = true
      if (isFrontendClickButton(e.button)) {
        const pt = toFrontendCoords(e)
        frontendRenderer.handleMouseDown(pt.x, pt.y, performance.now())
      }
      return
    }
    if (e.defaultPrevented) return
    ;(e as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper = true
    const pt = toStageCoords(e)
    session.commandMapper.handlePointerDown(pt.x, pt.y, e.button, performance.now(), {
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
    })
    if (session.hudManager.isPointInterceptedByHud(pt.x, pt.y)) {
      e.preventDefault()
    }
  })

  trackListener(stageEl, 'mouseup', (e: MouseEvent) => {
    if (!inGameView) {
      if (isFrontendClickButton(e.button)) {
        const pt = toFrontendCoords(e)
        frontendRenderer.handleMouseUp(pt.x, pt.y, performance.now())
      }
      return
    }
    session.commandMapper.handlePointerUp(e.button)
  })

  trackListener(window, 'mouseup', (e: MouseEvent) => {
    if (!instanceFocused) return
    if (!inGameView) return
    if (!session.commandMapper.isPointerDown()) return
    const targetNode = e.target as Node | null
    if (targetNode && typeof stageEl.contains === 'function' && stageEl.contains(targetNode)) {
      return
    }
    session.commandMapper.handlePointerUp(e.button)
  })

  trackListener(stageEl, 'contextmenu', (e: Event) => {
    e.preventDefault()
  })

  // Direct touch support on `#play-stage` for mobile & Chrome DevTools touch emulation
  const isInteractiveDomFormTarget = (target: EventTarget | null): boolean => {
    if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
      return false
    }
    const tag = target.tagName
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON'
  }

  // #1966: every finger is routed independently by `Touch.identifier` (left-thumb joystick +
  // right-thumb skill wheel / L2 hold at the same time) instead of collapsing `changedTouches[0]`
  // into the single-pointer mouse handlers.
  const isOrientationGuardVisible = (): boolean => {
    const guard = document.getElementById('d2-orientation-guard')
    return Boolean(guard && !guard.hidden && guard.style.display !== 'none' && guard.offsetParent !== null)
  }
  const touchToMouse = (touch: Touch): MouseEvent =>
    ({ clientX: touch.clientX, clientY: touch.clientY, button: 0 }) as unknown as MouseEvent
  let frontendTouchId: number | null = null

  trackListener(
    stageEl,
    'touchstart',
    (e: TouchEvent) => {
      session.audioRuntime.unlock()
      if (isInteractiveDomFormTarget(e.target)) return
      if (isOrientationGuardVisible()) return
      const touches = Array.from(e.changedTouches ?? [])
      if (touches.length === 0) return
      const nowMs = performance.now()
      if (!inGameView) {
        const touch = touches[0]!
        if (frontendTouchId === null) {
          frontendTouchId = touch.identifier
          const pt = toFrontendCoords(touchToMouse(touch))
          frontendRenderer.handleMouseMove(pt.x, pt.y, nowMs)
          frontendRenderer.handleMouseDown(pt.x, pt.y, nowMs)
        }
        e.preventDefault()
        return
      }
      session.hudManager.touchControls.syncFromEnvironment(window)
      for (const touch of touches) {
        const pt = toStageCoords(touchToMouse(touch))
        session.commandMapper.handleTouchStart(touch.identifier, pt.x, pt.y, nowMs)
      }
      e.preventDefault()
    },
    { passive: false },
  )

  trackListener(
    stageEl,
    'touchmove',
    (e: TouchEvent) => {
      const touches = Array.from(e.changedTouches ?? [])
      if (touches.length === 0) return
      const nowMs = performance.now()
      if (!inGameView) {
        const touch = touches.find((t) => t.identifier === frontendTouchId)
        if (touch) {
          const pt = toFrontendCoords(touchToMouse(touch))
          frontendRenderer.handleMouseMove(pt.x, pt.y, nowMs)
        }
        e.preventDefault()
        return
      }
      for (const touch of touches) {
        const pt = toStageCoords(touchToMouse(touch))
        session.commandMapper.handleTouchMove(touch.identifier, pt.x, pt.y, nowMs)
      }
      e.preventDefault()
    },
    { passive: false },
  )

  const handleStageTouchEnd = (e: TouchEvent): void => {
    const touches = Array.from(e.changedTouches ?? [])
    const nowMs = performance.now()
    if (!inGameView) {
      const touch = touches.find((t) => t.identifier === frontendTouchId)
      if (touch) {
        frontendTouchId = null
        const pt = toFrontendCoords(touchToMouse(touch))
        frontendRenderer.handleMouseUp(pt.x, pt.y, nowMs)
      }
      e.preventDefault()
      return
    }
    for (const touch of touches) {
      const pt = toStageCoords(touchToMouse(touch))
      session.commandMapper.handleTouchEnd(touch.identifier, pt.x, pt.y, nowMs)
    }
    e.preventDefault()
  }

  trackListener(stageEl, 'touchend', handleStageTouchEnd, { passive: false })
  trackListener(stageEl, 'touchcancel', handleStageTouchEnd, { passive: false })
  trackListener(window, 'blur', () => {
    session.commandMapper.cancelAllTouches(performance.now())
  })

  trackListener(
    stageEl,
    'wheel',
    (e: WheelEvent) => {
      if (
        !inGameView &&
        (flowState.stage === 'bnet_terms_of_use' ||
          (flowState.stage === 'bnet_lobby' && flowState.lobbySubPanel === 'join'))
      ) {
        e.preventDefault()
        const pt = frontendRenderer.eventToCanvasCoords(e)
        frontendRenderer.handleWheel(e.deltaY, pt.x, pt.y)
        frontendRenderer.render(performance.now())
      } else if (inGameView && session?.hudManager) {
        if ((e as { _d2WheelHandled?: boolean })._d2WheelHandled) {
          return
        }
        if (session.hudManager.handleWheel(e.deltaY)) {
          ;(e as { _d2WheelHandled?: boolean })._d2WheelHandled = true
          e.preventDefault()
        }
      }
    },
    { passive: false },
  )

  // Capture-phase keydown listener so pre-game text inputs and CommandMapper hotkeys
  // do not double-trigger HudManager's bubble-phase listener.
  trackListener(
    window,
    'keydown',
    (e: KeyboardEvent) => {
      if (!instanceFocused) return
      // Allow Alt+1..8 / Alt+` multibox hotkeys to be handled first when multiboxEnabled is true
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        settingsStore.get().multiboxEnabled &&
        (e.code === 'Backquote' || /^Digit[1-8]$/.test(e.code))
      ) {
        return
      }
      session.audioRuntime.unlock()
      if (isModalDomOverlayOpen()) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          closeAllModals()
        }
        return
      }
      const activeEl = document.activeElement
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.tagName === 'TEXTAREA')
      ) {
        return
      }
      if (!inGameView) {
        e.stopImmediatePropagation()
        frontendRenderer.handleKeyDown(e)
        return
      }
      const handled = session.commandMapper.handleKeyDown(e, performance.now())
      if (handled) {
        e.stopImmediatePropagation()
      }
    },
    true,
  )

  trackListener(
    window,
    'keyup',
    (e: KeyboardEvent) => {
      if (!instanceFocused) return
      // Always deliver keyup to CommandMapper even when a DOM modal overlay (settings, help, etc.)
      // is open so held state latches (custom standStill, run, showItems, Shift, Ctrl) never remain
      // stuck down after closing the modal.
      if (inGameView) {
        session.commandMapper.handleKeyUp(e)
      }
    },
    true,
  )

  trackListener(window, 'blur', () => {
    reconcileModalOverlays()
    if (inGameView) {
      session.commandMapper.resetModifiers()
      session.commandMapper.handlePointerUp(0)
      session.commandMapper.handlePointerUp(2)
    }
  })

  trackListener(window, 'focus', () => {
    reconcileModalOverlays()
  })

  trackListener(window, 'pageshow', () => {
    reconcileModalOverlays()
  })

  // D2Client 1.13c tick schedule (`LogicClock`, 0x6FAF4C6F..0x6FAF4D79): owed 40 ms ticks are
  // all run before the frame is drawn, with no frame-time clamp dropping simulated time.
  let logicClockRunning = false
  const runOwedLogicTicks = (nowMs: number): number => {
    if (!logicClockRunning) {
      session.logicClock.reset(nowMs)
      logicClockRunning = true
    }
    let stepped = 0
    runOwedTicks(session.logicClock, nowMs, (dtMs, tickNowMs) => {
      stepped += 1
      session.tick(dtMs, tickNowMs)
    })
    return stepped
  }

  // The original keeps looping while its window is inactive (at most a `Sleep(10)` per pass,
  // `push 0xa ; call [Sleep]` @0x6FAECB94). Hidden tabs get no requestAnimationFrame, so a
  // timer runs the owed ticks until the tab is visible again.
  let hiddenTickTimer: ReturnType<typeof setInterval> | null = null
  let nextWorldRenderMs: number | null = null
  trackListener(document, 'visibilitychange', () => {
    reconcileModalOverlays()
    if (document.hidden) {
      session.commandMapper.resetModifiers()
      session.commandMapper.cancelAllTouches(performance.now())
      if (inGameView) {
        session.commandMapper.handlePointerUp(0)
        session.commandMapper.handlePointerUp(2)
      }
    }
    if (document.hidden) {
      if (hiddenTickTimer === null) {
        hiddenTickTimer = setInterval(() => {
          if (inGameView) {
            runOwedLogicTicks(performance.now())
          } else {
            logicClockRunning = false
            session.audioRuntime.uiTick(1)
          }
        }, D2_LOGIC_TICK_MS)
      }
    } else if (hiddenTickTimer !== null) {
      clearInterval(hiddenTickTimer)
      hiddenTickTimer = null
    }
  })

  const renderFrame = (nowMs = performance.now()): void => {
    if (!inGameView) {
      logicClockRunning = false
      const flowTicks = stepFlowFrame(flowState, nowMs)
      if (flowTicks > 0) {
        session.audioRuntime.uiTick(flowTicks)
      }
      if (bnetConnectPending && flowState.stage === 'bnet_connecting' && flowState.stageTicks >= 1) {
        bnetConnectPending = false
        ;(flowState as { bnetConnectStage?: number }).bnetConnectStage = 3
        flowState.statusText = ''
        flowState.stage = 'bnet_login'
        flowState.stageTicks = 0
        flowState.activeInput =
          flowState.accountName.trim().length > 0 ? 'accountPassword' : 'accountName'
      }
      if (flowState.stage === 'char_select' || flowState.stage === 'bnet_lobby') {
        preloadSelectedCharacterAssets(flowState)
      }
      if (flowState.stage === 'bnet_lobby' && flowState.lobbySubPanel === 'join') {
        if (
          !joinListRefreshInFlight &&
          (lastJoinListRefreshMs === null ||
            nowMs - lastJoinListRefreshMs >= JOIN_GAME_LIST_REFRESH_INTERVAL_MS)
        ) {
          lastJoinListRefreshMs = nowMs
          void refreshJoinGameList(flowState, nowMs)
        }
      } else {
        lastJoinListRefreshMs = null
      }
      if (flowState.stage === 'in_game' && (session.phase === 'ingame' || session.phase === 'replay')) {
        inGameView = true
        flowState.tickAccumulatorMs = 0
        flowState.lastFrameTimeMs = null
        syncVisibility()
      } else {
        // Issue #1362: Background instances skip Canvas2D front-end rasterization while
        // keeping flow-state ticks and join-list / login state progression alive.
        if (instanceFocused) {
          frontendRenderer.render(nowMs)
        }
        return
      }
    } else {
      flowState.tickAccumulatorMs = 0
      flowState.lastFrameTimeMs = null
    }

    // Kick the played class' `char-<token>.r8` exactly once per level entry so
    // the own hero's fallback art is ready when the world becomes visible
    // (units with equipment appearance use the paperdoll compositor instead).
    if (inGameView && !ownHeroArtKicked) {
      ownHeroArtKicked = true
      const campfireSpec = flowState.selectedClass !== null
        ? CAMPFIRE_CLASS_SPECS[flowState.selectedClass]
        : undefined
      const rosterChar = flowState.roster[flowState.selectedSlotIndex]
      const ownHeroToken: string | undefined =
        campfireSpec?.heroToken ?? rosterChar?.heroToken
      if (ownHeroToken !== undefined) {
        ownHeroClassToken = ownHeroToken
        void ensureCharacterArt(ownHeroToken)
        // #1317: the six unselected char-select classes have no use in-game.
        releaseUnselectedAvatarComposites(ownHeroToken)
      }
    }

    const steppedTicks = runOwedLogicTicks(nowMs)
    if (steppedTicks > 1) {
      fpsCounter.recordSkippedFrames(steppedTicks - 1)
    }

    // Issue #1362: Background instances keep 25Hz logic & network heartbeats alive,
    // and tick audio (for looping ambient/music or unmuted background slots), while
    // skipping all WebGL2 / HUD 2D GPU rasterization (0 GPU draw calls in background).
    if (!instanceFocused) {
      session.audioRuntime.soundTick(session.world.frameCount)
      return
    }

    const worldNowMs = session.getWorldRenderTimeMs(nowMs)
    motionSmoother.beginFrame(worldNowMs)
    preloadActiveAreaAssets()
    preloadD2rVfxForActiveSession()
    // S2C 0xA4 MonsterSpecial (D2Client.dll 0x6fb5d760 -> 0x6fb1a0c0): preload the requested monster art.
    for (const classId of session.world.drainMonsterPreloadRequests()) {
      entityArtCache.getMonsterArt(classId)
    }
    sweepStaleCharacterArt(nowMs)

    // World render-rate cap (settings `worldRenderFps`: 60 = uncapped, 30 = ~half
    // the GPU raster). While capped, the 25Hz logic above keeps running untouched;
    // only the world+HUD draw is postponed.
    // Graphics quality preset: clamps the user's options without rewriting them.
    const graphics = resolveEffectiveGraphics(settingsStore.get())
    applyPostProcessQuality(graphics)
    const worldRenderFpsCap = graphics.worldRenderFps === 30 ? 30 : 0
    if (worldRenderFpsCap > 0) {
      const frameMs = 1000 / worldRenderFpsCap
      if (nextWorldRenderMs !== null && nowMs < nextWorldRenderMs - 2) return
      nextWorldRenderMs = nextWorldRenderMs === null || nowMs - nextWorldRenderMs > frameMs ? nowMs + frameMs : nextWorldRenderMs + frameMs
    } else nextWorldRenderMs = null
    const currentSettings = settingsStore.get()
    const profile = getViewportProfile(currentSettings.viewport)
    renderer.setSceneViewportSize(profile.width, profile.height)

    const dpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
        ? Math.max(
            1,
            Math.min(
              graphics.maxRenderDpr,
              clampMobileDevicePixelRatio(window.devicePixelRatio, session.hudManager.touchControls.enabled),
            ),
          )
        : 1
    const cssW = viewCanvas.clientWidth > 0 ? viewCanvas.clientWidth : profile.width
    const cssH = viewCanvas.clientHeight > 0 ? viewCanvas.clientHeight : profile.height
    const useUpscaledBackbuffer =
      renderer.getDataMode() === 'pd2' &&
      renderer.isPostProcessEnabled() &&
      viewCanvas.clientWidth > 0 &&
      viewCanvas.clientHeight > 0
    if (useUpscaledBackbuffer) {
      const targetCanvasW = Math.max(profile.width, Math.round(cssW * dpr))
      const targetCanvasH = Math.max(profile.height, Math.round(cssH * dpr))
      if (viewCanvas.width !== targetCanvasW || viewCanvas.height !== targetCanvasH) {
        viewCanvas.width = targetCanvasW
        viewCanvas.height = targetCanvasH
      }
    }
    renderer.pixelScale = useUpscaledBackbuffer
      ? 1
      : syncCrispBackingStore(viewCanvas, profile.width, profile.height, graphics.maxCrispScale)

    lastRenderSnapshot = renderSceneSourceFrame({
      source: session.sceneSource,
      lightingPreset: currentSettings.lightingPreset,
      lightingTargets: { lightGrid, renderer, lightQuality: graphics.lightQuality, nowMs: worldNowMs },
      renderer,
      tileGpuCache,
      characterSkinService: getGlobalCharacterSkinService(),
      d2rVfxService: getGlobalD2rVfxService(),
      activePlayerUnitId: session.world.selfId || undefined,
      denQuestAvailable: session.world.hasGameQuestAvailability
        ? session.world.gameQuestAvailability[1] !== 0
        : true,
      entityArtCache,
      characterArtByToken,
      ensureCharacterArt,
      noteCharacterArtUse,
      monsterArtMap,
      missileArtMap,
      overlayArtMap,
      itemsAtlasHandle,
      minimap,
      automapView: session.automapView,
      hudManager: session.hudManager,
      weather: weatherPass,
      backdrop: backdropPass,
      vfxBudget: graphics.vfxBudget,
      groundLabelMax: graphics.groundLabelMax,
      nowMs: worldNowMs,
      hudNowMs: nowMs,
    })
    // 1.13c FPS counter 0x6fb0a9a0 (called at 0x6faf4392): after the draw and the UI.
    // The weather driver of this frame read the value of the previous frames.
    fpsCounter.frame(Math.floor(performance.now()))
    session.hudManager.currentFps = fpsCounter.fps
    session.hudManager.skippedFps = fpsCounter.skip
    session.hudManager.videoMode = 'WebGL2'
    session.hudManager.pingMs = session.pingMs
    // 1.13c D2Client.dll 0x6faf4ea0 (`call D2Sound.#10035` SOUND_Tick): runs once per in-game render frame.
    if (lastRenderSnapshot.worldReady && !session.worldPaused) {
      session.audioRuntime.soundTick(lastRenderSnapshot.tick)
    } else {
      session.audioRuntime.uiTick(1)
    }
  }

  // #954: `controller.dispose()` stops this boot's rAF self-scheduling so a
  // re-boot does not keep stepping the retired flowState/session.
  let renderLoopDisposed = false
  const loop = (now: number): void => {
    if (renderLoopDisposed) return
    requestAnimationFrame(loop)
    renderFrame(now)
  }
  renderFrame(performance.now())
  requestAnimationFrame(loop)

  await plugins.whenStarted()

  const setInstanceFocused = (focused: boolean): void => {
    const changed = instanceFocused !== focused
    instanceFocused = focused
    hudManager.setInputFocused(focused)
    if (!focused) {
      if (changed) {
        closeAllModals()
      }
      if (!chatInputEl.hidden) {
        chatInputEl.value = ''
        chatInputEl.hidden = true
        syncChatInputToHud()
        chatInputEl.blur()
      }
      frontendImeSink.syncFromActiveInput(null, false)
      if (inGameView) {
        session.commandMapper.resetModifiers()
        session.commandMapper.handlePointerUp(0)
        session.commandMapper.handlePointerUp(2)
      }
    } else if (changed) {
      syncStageViewportFit()
      if (!inGameView && flowState.activeInput) {
        frontendImeSink.syncFromActiveInput(flowState.activeInput, false)
      }
      renderFrame(performance.now())
    }
  }

  let multiboxManager: MultiInstanceManager | undefined

  const controller: PlayAppController = {
    slotId,
    ...(stageRefs ? { stageRefs } : {}),
    get multibox(): MultiInstanceManager | undefined {
      return multiboxManager
    },
    ready: true,
    bootProgress: bootProgress.getSnapshot(),
    bootProgressTracker: bootProgress,
    settings: settingsStore,
    settingsStore,
    session,
    plugins,
    pluginMenu,
    toolbar,
    hudManager: session.hudManager,
    hudModel: session.hudModel,
    commandMapper: session.commandMapper,
    gestureGuard,
    flowState,
    frontendRenderer,
    renderer,
    tileGpuCache,
    entityArtCache,
    lightGrid,
    minimap,
    assetsReadyPromise: inGameAssetsPromise,
    getLastRenderSnapshot: () => lastRenderSnapshot,
    dispose: (): void => {
      renderLoopDisposed = true
      clearPendingNeighborPreload()
      if (hiddenTickTimer !== null) {
        clearInterval(hiddenTickTimer)
        hiddenTickTimer = null
      }
      if (multiboxManager) {
        multiboxManager.dispose()
        multiboxManager = undefined
      }
      session.audioRuntime.dispose()
      hudManager.dispose()
      for (const disposeOne of bootDisposers) disposeOne()
      chatInputEl.remove()
      closeAllModals()
      removeSinglePlayerSavesToolbarButton()
      singlePlayerSaveModal.destroy()
      pluginMenu.destroy()
      toolbar.destroy()
      void plugins.destroy().catch(() => {
        // Best-effort teardown; plugin disposers already ran individually.
      })
    },
    isInGameView: () => inGameView,
    returnToLobby,
    sendChat: (message: string): void => {
      session.submitChatInput(message)
    },
    replayD2Cap: (jsonlText: string): number => {
      closeAllModals()
      inGameView = true
      const count = session.loadD2CapReplay(jsonlText)
      session.replayAllD2Cap()
      syncSinglePlayerSavesToolbarButton()
      syncVisibility()
      renderFrame(performance.now())
      return count
    },
    simulateDisconnect: async (reason = 'Lost connection to Battle.net / D2GS'): Promise<void> => {
      await session.disconnect(reason)
      syncVisibility()
      renderFrame(performance.now())
    },
    renderFrame,
    getSinglePlayerBackend: (): SinglePlayerBackendMode => {
      const active = getLocalLobbyProvider()?.getBackend?.() ?? 'd2kern-113c'
      if (active !== 'd2kern-113c') {
        throw new Error(
          `Unsupported singlePlayerBackend "${String(active)}": legacy server has been retired; only "d2kern-113c" is supported`,
        )
      }
      return 'd2kern-113c'
    },
    setSinglePlayerBackend: (mode: SinglePlayerBackendMode): void => {
      if (mode !== 'd2kern-113c') {
        throw new Error(
          `Unsupported singlePlayerBackend "${String(mode)}": legacy server has been retired; only "d2kern-113c" is supported`,
        )
      }
      getLocalLobbyProvider()?.setBackend?.(mode)
    },
    setInstanceFocused,
    isInstanceFocused: () => instanceFocused,
  }

  if (!isChildSlot) {
    if (stageRefs) {
      multiboxManager = new MultiInstanceManager({
        initialController: controller,
        initialStageRefs: stageRefs,
        workspaceEl,
        multiboxSlotEl: toolbar.getMultiboxSlotElement(),
        settingsStore,
        createControllerForSlot: (childSlotId, childStageRefs) =>
          startPlayApp({
            ...(options?.plugins ? { plugins: options.plugins } : {}),
            slotId: childSlotId,
            stageRefs: childStageRefs,
            isChildSlot: true,
          }),
      })
      window.__d2Multibox = multiboxManager
    }
    window.__d2PlayApp = controller
    window.__d2Play = controller
  }
  return controller
}
