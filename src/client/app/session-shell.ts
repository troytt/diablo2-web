/**
 * Client shell setup helpers: URL override parsing, viewport fitting, Toolbar wiring,
 * and HudManager + MapService + OnlineSession instantiation.
 */

import { getLocalLobbyProvider } from '../../netproto/index.ts'
import type { BnetFlowState } from '../frontend/flow-state.ts'
import type { PathGuide } from '../guide/path-guide.ts'
import { setLang, type GameLang } from '../i18n/lang.ts'
import { MapService, type SharedDrlgBundleProvider } from '../map/map-service.ts'
import { SharedAssetPool } from '../multibox/shared-asset-pool.ts'
import type { ModMenu } from '../plugin-host/mod-menu.ts'
import { OnlineSession } from '../session/online-session.ts'
import {
  parseSafeRealmUrlQueryParam,
  type ViewportResolution,
} from '../settings/client-settings.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { MobileToolbarPillController } from '../toolbar/mobile-toolbar-pill.ts'
import { Toolbar } from '../toolbar/toolbar.ts'
import { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import { detectMobileTouchEnvironment } from '../ui/touch-controls.ts'
import { applyViewportProfileToDom, type ViewportProfile } from '../view/viewport-profile.ts'
import type {
  InGameChatInputHandle,
  PlayAppState,
  SinglePlayerController,
} from './app-types.ts'

export interface UrlTransportOverrides {
  readonly explicitUrlTransport?: 'realm-api' | 'legacy-bncs' | undefined
  readonly explicitRealmApiBaseUrl?: string | undefined
}

export function applyUrlSettingsOverrides(settingsStore: SettingsStore): UrlTransportOverrides {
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
  return { explicitUrlTransport, explicitRealmApiBaseUrl }
}

export function syncBodyHudLayoutAttr(mode: string | undefined): void {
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

export interface CreateViewportFitterDeps {
  readonly state: PlayAppState
  readonly settingsStore: SettingsStore
  readonly stageWrapperEl: HTMLElement | null
  readonly stageEl: HTMLElement
  readonly viewCanvas: HTMLCanvasElement
  readonly hudCanvas: HTMLCanvasElement
  readonly getToolbar: () => Toolbar | null
  readonly getMobileToolbarPill: () => MobileToolbarPillController | null
  readonly getSession: () => OnlineSession | null
}

export function createStageViewportFitter(
  deps: CreateViewportFitterDeps,
): (profileOrId?: ViewportProfile | ViewportResolution) => ViewportProfile {
  const { state, settingsStore, stageWrapperEl, stageEl, viewCanvas, hudCanvas } = deps
  const syncStageViewportFit = (
    profileOrId?: ViewportProfile | ViewportResolution,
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
    state.cachedViewCanvasW = viewCanvas.clientWidth
    state.cachedViewCanvasH = viewCanvas.clientHeight
    deps.getToolbar()?.setMobileEnvironment(isMobileEnv)
    deps.getMobileToolbarPill()?.syncViewport()
    deps.getSession()?.hudManager.touchControls.syncFromEnvironment(window)
    deps.getSession()?.hudManager.resize(profile.width, profile.height)
    deps.getSession()?.camera.resize(profile)
    return profile
  }
  return syncStageViewportFit
}

export interface CreateAppToolbarDeps {
  readonly state: PlayAppState
  readonly settingsStore: SettingsStore
  readonly toolbarContainer: HTMLElement | null
  readonly syncStageViewportFit: (
    profileOrId?: ViewportProfile | ViewportResolution,
  ) => ViewportProfile
  readonly getSession: () => OnlineSession | null
  readonly getPluginMenu: () => ModMenu | null
  readonly getRefreshDisplay: () => (() => void) | null
  readonly getSinglePlayer: () => SinglePlayerController | null
  readonly getFlowState: () => BnetFlowState | null
}

export function createAppToolbar(deps: CreateAppToolbarDeps): Toolbar {
  const { state, settingsStore, toolbarContainer, syncStageViewportFit } = deps
  const toolbar = new Toolbar({
    store: settingsStore,
    container: toolbarContainer,
    callbacks: {
      onLangChange: (lang: GameLang) => {
        setLang(lang)
        deps.getSession()?.hudManager.setLang(lang)
      },
      onViewportChange: (profile: ViewportProfile) => {
        syncStageViewportFit(profile)
      },
      onHudLayoutModeChange: (mode) => {
        syncBodyHudLayoutAttr(mode)
        const session = deps.getSession()
        if (session) {
          session.hudManager.touchControls.applyHudLayoutMode(mode, window)
          session.hudManager.syncPublishedState()
        }
      },
      onAutomapRevealChange: (mode) => {
        deps.getSession()?.automapView.setMode(mode)
      },
      onServerHostReconnect: (newHost) => {
        void deps.getSession()?.disconnect(`Reconnecting to ${newHost}`)
      },
      onPluginsToggle: () => {
        deps.getPluginMenu()?.toggle()
      },
      onRefreshDisplay: () => {
        deps.getRefreshDisplay()?.()
      },
      onModalOpen: () => {
        deps.getSinglePlayer()?.closeModals()
        deps.getPluginMenu()?.close()
      },
      getBugReportContext: () => ({
        inGameView: state.inGameView,
        flowStage: deps.getFlowState()?.stage ?? "splash",
        sessionPhase: deps.getSession()?.phase ?? 'disconnected',
        accountName: deps.getFlowState()?.accountName || '',
        selectedChar: deps.getSession()?.selectedChar ?? null,
        areaId: deps.getSession()?.world.areaId ?? 0,
        pingMs: deps.getSession()?.pingMs ?? null,
      }),
    },
  })
  return toolbar
}

export interface CreateHudAndSessionDeps {
  readonly state: PlayAppState
  readonly settingsStore: SettingsStore
  readonly hudCanvas: HTMLCanvasElement
  readonly cursorLayerCanvas: HTMLCanvasElement | null
  readonly minimap: Minimap
  readonly onGammaContrastChange: (gamma: number, contrast: number) => void
  readonly toolbar: Toolbar
  readonly chatInput: InGameChatInputHandle
  readonly explicitUrlTransport?: 'realm-api' | 'legacy-bncs' | undefined
  readonly explicitRealmApiBaseUrl?: string | undefined
  readonly getPathGuide: () => PathGuide | null
  readonly getSession: () => OnlineSession | null
  readonly getSinglePlayer: () => SinglePlayerController | null
  readonly onSessionCreated: (session: OnlineSession) => void
}

export function createHudAndSession(deps: CreateHudAndSessionDeps): {
  readonly hudManager: HudManager
  readonly mapService: MapService
  readonly session: OnlineSession
  readonly startMapBundleLoad: () => void
} {
  const {
    state,
    settingsStore,
    hudCanvas,
    cursorLayerCanvas,
    minimap,
    onGammaContrastChange,
    toolbar,
    chatInput,
    explicitUrlTransport,
    explicitRealmApiBaseUrl,
  } = deps
  const initialSettings = settingsStore.get()
  const hudManager = new HudManager(hudCanvas, {
    onRenderAutomapOverlay: (ctx, font, logicalWidth, logicalHeight, reservedTopCss) => {
      const drawAutomapText = () => {
        const fp = minimap.drawHudOverlay(ctx, font, logicalWidth, logicalHeight, reservedTopCss)
        if (!reservedTopCss) return fp
        return fp ? { ...fp, bottom: Math.max(fp.bottom, reservedTopCss) } : { bottom: reservedTopCss }
      }
      const pg = deps.getPathGuide(); return pg && state.inGameView ? pg.draw(ctx, font, performance.now(), drawAutomapText, logicalWidth) : drawAutomapText()
    },
    onToggleAutomap: () => {
      deps.getSession()?.hudModel.toggleAutomap()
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
        if (!chatInput.element.hidden) {
          chatInput.element.value = ''
          chatInput.element.hidden = true
          chatInput.element.blur()
        }
        void deps.getSession()?.leaveGame()
      }
    },
  },
  cursorLayerCanvas)

  // Map service with deferred DRLG bundle fetch so the 28.8 MB bundle does not compete
  // with Stage 1 main-menu PNGs on HTTP/1.1 sockets before `ready = true`.
  const sharedPool = SharedAssetPool.getGlobal()
  let mapBundleReleased = false
  let releaseMapBundle: (() => void) | null = null
  const mapBundleGate = new Promise<void>((resolve) => {
    releaseMapBundle = resolve
  })
  const startMapBundleLoad = (): void => {
    if (mapBundleReleased) return
    mapBundleReleased = true
    if (releaseMapBundle !== null) {
      const release = releaseMapBundle
      releaseMapBundle = null
      release()
    }
  }
  const deferredPool: SharedDrlgBundleProvider = {
    getCachedDrlgBundle: (baseUrl) => sharedPool.getCachedDrlgBundle(baseUrl),
    getOrLoadDrlgBundle: async (baseUrl) => {
      if (!mapBundleReleased) {
        await mapBundleGate
      }
      return await sharedPool.getOrLoadDrlgBundle(baseUrl)
    },
  }
  const mapService = MapService.fromPackedUrlsLazy('/act-packs/tiles', deferredPool)

  // 25fps idle throttle for the HUD 2D repaint (cursor moves still redraw at
  // full rate); tests construct HudManager directly and keep per-call renders.
  hudManager.enableIdleThrottle = true
  hudManager.touchControls.applyHudLayoutMode(initialSettings.hudLayoutMode ?? 'auto', window)
  hudManager.onToggleChatInput = chatInput.toggle
  hudManager.onCloseChatInput = () => {
    if (!chatInput.element.hidden) {
      chatInput.element.value = ''
      chatInput.element.hidden = true
      chatInput.element.blur()
    }
    hudManager.chatInputOpen = false
    hudManager.chatInputText = ''
  }
  hudManager.onDismissHirelingPopup = () => {
    const s = deps.getSession()
    if (s) {
      s.world.popupHirelingDisabled = true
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
    onToggleChatInput: chatInput.toggle,
    onEscapeMenu: () => {
      session.hudModel.togglePanel('escapeMenu')
    },
    onSaveCharacterD2s: (charName, bytes) => {
      if (!charName || !deps.getSession()?.isSinglePlayerSession()) return
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.importCharacterD2s !== 'function') return
      void lobby
        .importCharacterD2s(bytes)
        .then(() => deps.getSinglePlayer()?.persistSinglePlayerSavesToStorage())
        .catch(() => {
          // Ignore transient S2C 0xB3 import failures; intentional leaveGame still persists SP roster.
        })
    },
  })
  deps.onSessionCreated(session)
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
        onGammaContrastChange(updated.gamma ?? 155, updated.contrast ?? 100)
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
  return { hudManager, mapService, session, startMapBundleLoad }
}
