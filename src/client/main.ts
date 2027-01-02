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


import { isCanonicalTblLangHydrated } from '../common/data/canonical-tbl-strings.ts'
import { LightGrid } from '../common/drlg/light-grid.ts'
import {
  getLocalLobbyProvider,
  getLocalServerFactory,
  registerLocalLobbyProvider,
  registerLocalServerFactory,
  type SinglePlayerBackendMode,
} from '../netproto/index.ts'
import type {
  GameLoopController,
  PlayAppAssetPreloader,
  PlayAppController,
  PlayAppGpuResources,
  PlayAppState,
  PluginWiring,
  SinglePlayerController,
  StartPlayAppOptions,
} from './app/app-types.ts'
import { createAssetPreloader } from './app/asset-preloader.ts'
import { ensureBakedUiManifestLoaded } from './app/baked-ui-meta-loader.ts'
import { isSfxPackIndex113cHydrated } from '../common/audio/sfx-pack-index-113c.ts'
import { isSounds113cHydrated } from '../common/audio/sounds-113c.ts'
import {
  ensureAudioExternalDataLoaded,
  ensureCanonicalTblLoaded,
} from './app/external-data-loaders.ts'
import { createFrontendBridge, createInGameChatInput } from './app/frontend-bridge.ts'
import { createGameLoop } from './app/game-loop.ts'
import { createPluginWiring } from './app/plugin-wiring.ts'
import {
  applyUrlSettingsOverrides,
  createAppToolbar,
  createHudAndSession,
  createStageViewportFitter,
  syncBodyHudLayoutAttr,
} from './app/session-shell.ts'
import { createSinglePlayerController } from './app/single-player-controller.ts'
import { bindStageInput } from './app/stage-input-bindings.ts'
import { loadSiteConfig, type SiteConfig } from './config/site-config.ts'
import {
  createInitialFlowState,
  setBnetConnectStage,
  type BnetFlowState,
} from './frontend/flow-state.ts'
import { spriteOutlines } from './guide/sprite-outline.ts'
import { setLang } from './i18n/lang.ts'
import { installBrowserGestureGuard } from './input/browser-gesture-guard.ts'
import { MotionSmoothing } from './loop/motion-smoothing.ts'
import { SceneMotionSmoother } from './loop/scene-motion-smoothing.ts'
import {
  createStageContainer,
  MultiInstanceManager,
  type StageContainerRefs,
} from './multibox/index.ts'
import type { ModMenu } from './plugin-host/mod-menu.ts'
import { getGlobalD2rVfxService } from './render/d2r-vfx/d2r-vfx-service.ts'
import { FpsCounter113c } from './render/fps-counter-113c.ts'
import { SpriteRenderer } from './render/renderer.ts'
import { BackdropScenePass } from './scene/backdrop-pass.ts'
import { EntityArtCache } from './scene/entity-art-loader.ts'
import { clearWorldRendererTransientState, TileAtlasGpuCache } from './scene/world-renderer.ts'
import type { OnlineSession } from './session/online-session.ts'
import { PlayLog } from './session/play-log.ts'
import { resolveEffectiveGraphics } from './settings/graphics-quality.ts'
import { getGlobalSettingsStore } from './settings/settings-store.ts'
import { registerAssetCache } from './sw/register.ts'
import './theme/index.css'
import {
  attachMobileToolbarPill,
  type MobileToolbarPillController,
} from './toolbar/mobile-toolbar-pill.ts'
import type { Toolbar } from './toolbar/toolbar.ts'
import { BootProgressTracker, type BootProgressSnapshot } from './ui/boot-progress.ts'
import { getGlobalD2rUiAssetsService } from './ui/d2r-ui-service.ts'
import type { HudManager } from './ui/hud-manager.ts'
import { decorateLoadingScreen } from './ui/loading-screen.ts'
import { Minimap } from './ui/minimap.ts'
import { startPageTitle } from './ui/page-title.ts'
import {
  WeatherScenePass,
  weatherPanelFromSidePanels,
  weatherWorldDrawnFromSidePanels,
} from './weather/weather-render-pass.ts'

export type { PlayAppController, StartPlayAppOptions }

let capturedLocalLobbyProvider: ReturnType<typeof getLocalLobbyProvider> | undefined
let capturedLocalServerFactory: ReturnType<typeof getLocalServerFactory> | undefined
let sharedSiteConfigPromise: Promise<SiteConfig> | null = null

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

export async function startPlayApp(options?: StartPlayAppOptions): Promise<PlayAppController> {
  const state: PlayAppState = {
    inGameView: false,
    instanceFocused: true,
    singlePlayerAllowed: false,
    cachedViewCanvasW: 0,
    cachedViewCanvasH: 0,
    viewCanvasObserved: false,
    lastRenderSnapshot: null,
  }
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
  const assertSinglePlayerAllowed = (): void => {
    if (!state.singlePlayerAllowed) {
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
  state.cachedViewCanvasW = viewCanvas.clientWidth
  state.cachedViewCanvasH = viewCanvas.clientHeight

  let singlePlayerRef: SinglePlayerController | null = null
  let flowStateRef: BnetFlowState | null = null
  let assetPreloaderRef: PlayAppAssetPreloader | null = null
  let gameLoopRef: GameLoopController | null = null

  for (const el of [stageEl, bnetShell, bnetCanvas, viewCanvas, hudCanvas]) {
    if (el.style) {
      el.style.cursor = 'none'
    }
  }

  const bootProgress = new BootProgressTracker({ stageEl, expectedTotal: 180 }).install()
  decorateLoadingScreen(bootProgress)

  const settingsStore = getGlobalSettingsStore()
  const { explicitUrlTransport, explicitRealmApiBaseUrl } = applyUrlSettingsOverrides(settingsStore)
  const initialSettings = settingsStore.get()
  setLang(initialSettings.lang)

  let sessionRef: OnlineSession | null = null
  let pluginMenuRef: ModMenu | null = null
  let refreshDisplayFn: (() => void) | null = null
  let gestureReceivedBeforeSession = false

  const unlockAndWarmUiAudio = (): void => {
    if (!state.instanceFocused) return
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

  syncBodyHudLayoutAttr(initialSettings.hudLayoutMode)
  let toolbarRef: Toolbar | null = null
  let mobileToolbarPillRef: MobileToolbarPillController | null = null
  const syncStageViewportFit = createStageViewportFitter({
    state,
    settingsStore,
    stageWrapperEl,
    stageEl,
    viewCanvas,
    hudCanvas,
    getToolbar: () => toolbarRef,
    getMobileToolbarPill: () => mobileToolbarPillRef,
    getSession: () => sessionRef,
  })
  const toolbar = createAppToolbar({
    state,
    settingsStore,
    toolbarContainer,
    syncStageViewportFit,
    getSession: () => sessionRef,
    getPluginMenu: () => pluginMenuRef,
    getRefreshDisplay: () => refreshDisplayFn,
    getSinglePlayer: () => singlePlayerRef,
    getFlowState: () => flowStateRef,
  })
  toolbarRef = toolbar
  if (!isChildSlot) {
    mobileToolbarPillRef = attachMobileToolbarPill()
    if (mobileToolbarPillRef) {
      bootDisposers.push(() => mobileToolbarPillRef?.dispose())
    }
  }

  let appDisposed = false
  let bakedUiManifestPromise: Promise<void> | null = null
  const ensureBakedUiManifest = (): Promise<void> => {
    if (bakedUiManifestPromise === null) {
      bakedUiManifestPromise = ensureBakedUiManifestLoaded().catch((err: unknown) => {
        bakedUiManifestPromise = null
        throw err
      })
      void bakedUiManifestPromise.catch(() => undefined)
    }
    return bakedUiManifestPromise
  }

  const [{ FrontendRenderer }, { FrontendImeSink }] = await Promise.all([
    import('./frontend/frontend-renderer.ts'),
    import('./frontend/frontend-ime-sink.ts'),
  ])

  const minimap = new Minimap()
  minimap.setAutoMapCenter(initialSettings.automapCenter ?? true)
  const lightGrid = new LightGrid()

  // Defer WebGL2 `SpriteRenderer` construction until after `window.__d2Play.ready = true`
  // (the main menu renders on 2D `bnetCanvas` while `viewCanvas` stays hidden).
  let gpuResources: PlayAppGpuResources | null = null
  let pendingGammaContrast: { readonly gamma: number; readonly contrast: number } | null = null
  let deferredGpuRafId: number | null = null
  let deferredGpuTimerId: ReturnType<typeof setTimeout> | null = null
  let deferredGpuPromise: Promise<PlayAppGpuResources | null> | null = null
  let resolveDeferredGpu: ((res: PlayAppGpuResources | null) => void) | null = null
  let rejectDeferredGpu: ((err: unknown) => void) | null = null

  const cancelDeferredGpuTimer = (): void => {
    if (deferredGpuRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(deferredGpuRafId)
      deferredGpuRafId = null
    }
    if (deferredGpuTimerId !== null) {
      clearTimeout(deferredGpuTimerId)
      deferredGpuTimerId = null
    }
  }

  const ensureGpu = (): PlayAppGpuResources => {
    if (gpuResources !== null) return gpuResources
    cancelDeferredGpuTimer()
    const renderer = new SpriteRenderer(viewCanvas)
    renderer.prewarmPostProcess()
    spriteOutlines.prewarm(renderer)
    if (pendingGammaContrast !== null) {
      renderer.setGammaContrast(pendingGammaContrast.gamma, pendingGammaContrast.contrast)
      pendingGammaContrast = null
    }
    const tileGpuCache = new TileAtlasGpuCache(renderer)
    const entityArtCache = new EntityArtCache(renderer, '')
    gpuResources = { renderer, tileGpuCache, entityArtCache }
    if (resolveDeferredGpu !== null) {
      const resolve = resolveDeferredGpu
      resolveDeferredGpu = null
      rejectDeferredGpu = null
      resolve(gpuResources)
    }
    return gpuResources
  }

  const waitForGpu = (): Promise<PlayAppGpuResources | null> => {
    if (gpuResources !== null) return Promise.resolve(gpuResources)
    if (appDisposed) return Promise.resolve(null)
    if (deferredGpuPromise === null) {
      deferredGpuPromise = new Promise<PlayAppGpuResources | null>((resolve, reject) => {
        resolveDeferredGpu = resolve
        rejectDeferredGpu = reject
      })
    }
    return deferredGpuPromise
  }

  const scheduleDeferredGpu = (immediate = false): void => {
    if (gpuResources !== null || appDisposed) return
    void waitForGpu()
    const run = (): void => {
      if (appDisposed || gpuResources !== null) return
      try {
        ensureGpu()
      } catch (err: unknown) {
        if (rejectDeferredGpu !== null) {
          const reject = rejectDeferredGpu
          resolveDeferredGpu = null
          rejectDeferredGpu = null
          reject(err)
        }
      }
    }
    if (immediate) {
      cancelDeferredGpuTimer()
      deferredGpuTimerId = setTimeout(() => {
        deferredGpuTimerId = null
        run()
      }, 0)
      return
    }
    if (deferredGpuRafId !== null || deferredGpuTimerId !== null) return
    if (typeof requestAnimationFrame === 'function') {
      deferredGpuRafId = requestAnimationFrame(() => {
        deferredGpuRafId = null
        if (appDisposed || gpuResources !== null) return
        deferredGpuTimerId = setTimeout(() => {
          deferredGpuTimerId = null
          run()
        }, 300)
      })
    } else {
      deferredGpuTimerId = setTimeout(() => {
        deferredGpuTimerId = null
        run()
      }, 0)
    }
  }

  bootDisposers.push(() => {
    appDisposed = true
    cancelDeferredGpuTimer()
    if (resolveDeferredGpu !== null) {
      const resolve = resolveDeferredGpu
      resolveDeferredGpu = null
      rejectDeferredGpu = null
      resolve(null)
    }
    if (gpuResources !== null) {
      getGlobalD2rVfxService().disposeRenderer(gpuResources.renderer)
      clearWorldRendererTransientState()
    }
  })

  let hudManagerRef!: HudManager
  const chatInput = createInGameChatInput({
    slotId,
    stageEl,
    getHudManager: () => hudManagerRef,
    getSession: () => sessionRef,
  })

  let pluginWiringRef: PluginWiring | null = null
  const { hudManager, mapService, session, startMapBundleLoad } = createHudAndSession({
    state,
    settingsStore,
    hudCanvas,
    cursorLayerCanvas,
    minimap,
    onGammaContrastChange: (gamma, contrast) => {
      if (gpuResources !== null) {
        gpuResources.renderer.setGammaContrast(gamma, contrast)
      } else {
        pendingGammaContrast = { gamma, contrast }
      }
    },
    toolbar,
    chatInput,
    explicitUrlTransport,
    explicitRealmApiBaseUrl,
    getPathGuide: () => pluginWiringRef?.getGuide() ?? null,
    getSession: () => sessionRef,
    getSinglePlayer: () => singlePlayerRef,
    onSessionCreated: (created) => {
      sessionRef = created
    },
  })
  // PD2 d2fps.dll motion smoothing (default on): the scene draws units and the camera between their
  // previous and current 25 Hz tick positions.
  const motionSmoother = new SceneMotionSmoother(new MotionSmoothing(), session.logicClock)
  session.sceneSource.setStateFilter((st) => motionSmoother.apply(st))
  // PD2 D2GL HD cursor (default on): start loading /cursor-pd2/ now; a missing manifest is reported and
  // both cursors fall back to the DC6 art.
  void hudManager.cursor.loadHdCursor()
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
  const backdropPass = new BackdropScenePass(() => assetPreloaderRef?.getBackdropAssets() ?? null)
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
  hudManagerRef = hudManager
  const pluginWiring: PluginWiring = createPluginWiring({
    state,
    isChildSlot,
    plugins: options?.plugins ?? [],
    menuLayout: options?.menuLayout,
    session,
    toolbar,
    settingsStore,
    hudManager,
    minimap,
    getSinglePlayerSaveModal: () => singlePlayerRef?.singlePlayerSaveModal ?? null,
    getSinglePlayerSaveEditorModal: () => singlePlayerRef?.singlePlayerSaveEditorModal ?? null,
    bootDisposers,
  })
  pluginWiringRef = pluginWiring
  pluginMenuRef = pluginWiring.pluginMenu
  const assists = () => session.commandMapper.assists
  if ((import.meta as { readonly env?: { readonly DEV?: boolean } }).env?.DEV === true) {
    let pilotReportFn: typeof import('./guide/pilot-report.ts').pilotReport | null = null
    let pilotReportLoading = false
    const playLog = new PlayLog(
      (body) => void fetch('/api/play-log', { method: 'POST', body, keepalive: true }).catch(() => undefined),
      () => {
        const pilot = pluginWiring.getPilot()
        const guide = pluginWiring.getGuide()
        if (pilot === null || guide === null) return null
        if (pilotReportFn === null) {
          if (!pilotReportLoading) {
            pilotReportLoading = true
            void import('./guide/pilot-report.ts').then(
              (mod) => {
                pilotReportFn = mod.pilotReport
              },
              () => {
                pilotReportLoading = false
              },
            )
          }
          return null
        }
        return pilotReportFn(session.world, hudManager, assists(), pilot, guide)
      },
    )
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

  // Apply the initial viewport profile's dimensions, stretched to fit the browser at its own aspect ratio
  syncStageViewportFit()

  trackListener(window, 'resize', () => {
    syncStageViewportFit()
  })

  if (typeof window.matchMedia === 'function') {
    const syncTouchEnv = (): void => {
      sessionRef?.hudManager.touchControls.syncFromEnvironment(window)
    }
    for (const query of ['(pointer: coarse)', '(hover: none)']) {
      const mql = window.matchMedia(query)
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', syncTouchEnv)
        bootDisposers.push(() => mql.removeEventListener('change', syncTouchEnv))
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(syncTouchEnv)
        bootDisposers.push(() => mql.removeListener(syncTouchEnv))
      }
    }
  }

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
    if (!isSounds113cHydrated() || !isSfxPackIndex113cHydrated()) {
      void ensureAudioExternalDataLoaded().then(
        () => {
          if (appDisposed) return
          session.audioRuntime.playUi(soundId)
          session.audioRuntime.uiTick(1)
        },
        () => undefined,
      )
      return
    }
    session.audioRuntime.playUi(soundId)
    session.audioRuntime.uiTick(1)
  }

  const frontendImeSink = new FrontendImeSink({
    renderer: frontendRenderer,
    container: bnetShell,
    canvas: bnetCanvas,
  })
  bootDisposers.push(() => frontendImeSink.dispose())

  bootDisposers.push(
    getGlobalD2rUiAssetsService().subscribe(() => {
      if (!state.inGameView && frontendRenderer.ready) {
        frontendRenderer.render(performance.now())
      }
    }),
  )
  startPageTitle(() => (state.inGameView ? { areaId: session.world.areaId, level: session.world.self.level } : null))
  flowStateRef = flowState

  const assetPreloader = createAssetPreloader({
    state,
    session,
    mapService,
    getGpu: () => gpuResources,
    ensureGpu,
    waitForGpu,
    expediteGpu: () => scheduleDeferredGpu(true),
    ensureBakedUiManifest,
    onExternalDataLoaded: () => {
      if (appDisposed) return
      const activeLang = settingsStore.get().lang
      session.hudManager.setLang(activeLang)
      if (!state.inGameView && frontendRenderer.ready) {
        frontendRenderer.render(performance.now())
      }
    },
    startMapBundleLoad,
    ensureFrontendSecondaryLoaded: () => frontendRenderer.ensureSecondaryLoaded(),
    minimap,
    hudManager,
    toolbar,
    motionSmoother,
    bootDisposers,
  })
  assetPreloaderRef = assetPreloader

  settingsStore.subscribe((next, prev) => {
    if (next.viewport !== prev.viewport) {
      syncStageViewportFit(next.viewport)
    }
    if (next.lang !== prev.lang) {
      const refreshLocalizedUi = (): void => {
        session.hudManager.setLang(next.lang)
        singlePlayer.refreshModals()
        if (!state.inGameView && frontendRenderer.ready) {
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
      setLang(next.lang)
      refreshLocalizedUi()
      const nextTblLang = next.lang === 'en' ? 'ENG' : 'CHI'
      if (!isCanonicalTblLangHydrated(nextTblLang)) {
        void ensureCanonicalTblLoaded(nextTblLang).then(
          () => {
            if (!appDisposed && settingsStore.get().lang === next.lang) {
              refreshLocalizedUi()
            }
          },
          () => undefined,
        )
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

  let syncVisibilityRef: (() => void) | null = null
  const singlePlayer = createSinglePlayerController({
    state,
    isChildSlot,
    assertSinglePlayerAllowed,
    settingsStore,
    session,
    mapService,
    toolbar,
    hudManager,
    flowState,
    frontendRenderer,
    getInGameAssetsPromise: assetPreloader.getInGameAssetsPromise,
    preloadSelectedCharacterAssets: assetPreloader.preloadSelectedCharacterAssets,
    preloadActiveAreaAssets: assetPreloader.preloadActiveAreaAssets,
    closeRegisteredPluginModals: pluginWiring.closeRegisteredPluginModals,
    closePluginMenu: () => pluginWiring.pluginMenu.close(),
    closeAllModals: pluginWiring.closeAllModals,
    syncVisibility: () => syncVisibilityRef?.(),
  })
  singlePlayerRef = singlePlayer

  const frontendBridge = createFrontendBridge({
    state,
    bnetShell,
    viewCanvas,
    hudCanvas,
    disconnectBanner,
    settingsStore,
    toolbar,
    session,
    flowState,
    frontendRenderer,
    frontendImeSink,
    assetPreloader,
    singlePlayer,
    assertSinglePlayerAllowed,
    closeAllModals: pluginWiring.closeAllModals,
    bootDisposers,
  })
  syncVisibilityRef = frontendBridge.syncVisibility

  const [, siteConfig] = await Promise.all([
    frontendRenderer.load('/ui/frontend', { deferSecondary: true }),
    siteConfigPromise,
  ])
  state.singlePlayerAllowed = siteConfig.singlePlayerEnabled === true
  flowState.singlePlayerEnabled = state.singlePlayerAllowed
  pluginWiring.plugins.refreshAvailability()
  pluginWiring.notifyLocalItemDropSubscribers()
  if (state.singlePlayerAllowed) {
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
    frontendBridge.enableSinglePlayerHandlers()
  } else if (!isChildSlot) {
    registerLocalLobbyProvider(null)
    registerLocalServerFactory(null)
  }
  singlePlayer.syncSinglePlayerSavesToolbarButton()
  bootProgress.setStageFloor(100, '主菜单与大厅界面')
  bootProgress.complete()

  // Issue #1310: Layered browser gesture, side-button (X1/X2), context-menu, wheel zoom,
  // history back-stack sentinel, and active-session beforeunload protection.
  const gestureGuard = installBrowserGestureGuard({
    stageEl,
    stageWrapperEl,
    workspaceEl,
    isSessionActive: () =>
      state.inGameView || (session.phase !== 'disconnected' && session.phase !== 'error'),
  })
  bootDisposers.push(() => gestureGuard.dispose())

  refreshDisplayFn = (): void => {
    const nowMs = performance.now()
    pluginWiring.closeAllModals()
    gestureGuard.exitPointerLock()
    if (!chatInput.element.hidden) {
      chatInput.element.value = ''
      chatInput.element.hidden = true
      chatInput.syncToHud()
      chatInput.element.blur()
    }
    state.instanceFocused = true
    motionSmoother.reset()
    frontendRenderer.cursor.resetIdle(nowMs)
    syncStageViewportFit()
    session.refreshDisplayAndResync(nowMs)
    if (!state.inGameView) {
      frontendRenderer.render(nowMs)
    } else {
      gameLoopRef?.renderFrame(nowMs)
    }
  }

  const pointerModifiersFromEvent = (e: MouseEvent) => ({
    shiftKey: e.shiftKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    ...(typeof e.buttons === 'number' ? { buttons: e.buttons } : {}),
  })

  const releaseStaleMouseButtons = (e?: MouseEvent | PointerEvent): void => {
    if (!session.commandMapper.isPointerDown()) return
    if (e && typeof e.buttons === 'number') {
      if ((e.buttons & 1) === 0) session.commandMapper.handlePointerUp(0)
      if ((e.buttons & 2) === 0) session.commandMapper.handlePointerUp(2)
      return
    }
    session.commandMapper.handlePointerUp(0)
    session.commandMapper.handlePointerUp(2)
  }

  bindStageInput({
    state,
    stageEl,
    viewCanvas,
    chatInputEl: chatInput.element,
    settingsStore,
    session,
    flowState,
    frontendRenderer,
    gestureGuard,
    pointerModifiersFromEvent,
    closeAllModals: pluginWiring.closeAllModals,
    reconcileModalOverlays: pluginWiring.reconcileModalOverlays,
    trackListener,
  })

  trackListener(
    window,
    'pointercancel',
    (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      releaseStaleMouseButtons()
    },
    true,
  )

  trackListener(
    window,
    'dragend',
    () => {
      releaseStaleMouseButtons()
    },
    true,
  )

  trackListener(document, 'pointerlockchange', () => {
    if (document.pointerLockElement !== stageEl) {
      releaseStaleMouseButtons()
    }
  })

  trackListener(document, 'mouseleave', (e: MouseEvent) => {
    releaseStaleMouseButtons(e)
  })

  const gameLoop = createGameLoop({
    state,
    viewCanvas,
    settingsStore,
    session,
    flowState,
    frontendRenderer,
    ensureGpu,
    lightGrid,
    minimap,
    motionSmoother,
    fpsCounter,
    weatherPass,
    backdropPass,
    assetPreloader,
    frontendBridge,
    reconcileModalOverlays: pluginWiring.reconcileModalOverlays,
    trackListener,
    bootDisposers,
  })
  gameLoopRef = gameLoop
  gameLoop.start()

  await pluginWiring.plugins.whenStarted()

  const setInstanceFocused = (focused: boolean): void => {
    const changed = state.instanceFocused !== focused
    state.instanceFocused = focused
    hudManager.setInputFocused(focused)
    if (!focused) {
      if (changed) {
        pluginWiring.closeAllModals()
      }
      if (!chatInput.element.hidden) {
        chatInput.element.value = ''
        chatInput.element.hidden = true
        chatInput.syncToHud()
        chatInput.element.blur()
      }
      frontendImeSink.syncFromActiveInput(null, false)
      if (state.inGameView) {
        session.commandMapper.resetModifiers()
        session.commandMapper.handlePointerUp(0)
        session.commandMapper.handlePointerUp(2)
      }
    } else if (changed) {
      syncStageViewportFit()
      if (!state.inGameView && flowState.activeInput) {
        frontendImeSink.syncFromActiveInput(flowState.activeInput, false)
      }
      gameLoop.renderFrame(performance.now())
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
    plugins: pluginWiring.plugins,
    pluginMenu: pluginWiring.pluginMenu,
    toolbar,
    hudManager: session.hudManager,
    hudModel: session.hudModel,
    commandMapper: session.commandMapper,
    gestureGuard,
    flowState,
    frontendRenderer,
    get renderer(): SpriteRenderer {
      return ensureGpu().renderer
    },
    get tileGpuCache(): TileAtlasGpuCache {
      return ensureGpu().tileGpuCache
    },
    get entityArtCache(): EntityArtCache {
      return ensureGpu().entityArtCache
    },
    lightGrid,
    minimap,
    get assetsReadyPromise(): Promise<void> {
      return assetPreloader.getInGameAssetsPromise()
    },
    getLastRenderSnapshot: () => state.lastRenderSnapshot,
    dispose: (): void => {
      gameLoop.dispose()
      assetPreloader.clearPendingNeighborPreload()
      if (multiboxManager) {
        multiboxManager.dispose()
        multiboxManager = undefined
      }
      session.audioRuntime.dispose()
      hudManager.dispose()
      for (const disposeOne of bootDisposers) disposeOne()
      chatInput.element.remove()
      pluginWiring.closeAllModals()
      singlePlayer.destroy()
      pluginWiring.pluginMenu.destroy()
      toolbar.destroy()
      void pluginWiring.plugins.destroy().catch(() => {
        // Best-effort teardown; plugin disposers already ran individually.
      })
    },
    isInGameView: () => state.inGameView,
    returnToLobby: frontendBridge.returnToLobby,
    sendChat: (message: string): void => {
      session.submitChatInput(message)
    },
    replayD2Cap: (jsonlText: string): number => {
      pluginWiring.closeAllModals()
      state.inGameView = true
      const count = session.loadD2CapReplay(jsonlText)
      session.replayAllD2Cap()
      singlePlayer.syncSinglePlayerSavesToolbarButton()
      frontendBridge.syncVisibility()
      gameLoop.renderFrame(performance.now())
      return count
    },
    simulateDisconnect: async (reason = 'Lost connection to Battle.net / D2GS'): Promise<void> => {
      await session.disconnect(reason)
      frontendBridge.syncVisibility()
      gameLoop.renderFrame(performance.now())
    },
    renderFrame: gameLoop.renderFrame,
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
    isInstanceFocused: () => state.instanceFocused,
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
  if (!appDisposed) {
    assetPreloader.startInGameAssetsPreload()
    scheduleDeferredGpu(false)
    void registerAssetCache()
      .then((initialCacheStatus) => {
        if (!appDisposed) {
          toolbar.setAssetCacheUsageBytes(initialCacheStatus.usageBytes)
        }
      })
      .catch((err: unknown) => {
        console.warn('[d2web-cache] Asset cache initialization failed:', err)
      })
  }
  return controller
}
