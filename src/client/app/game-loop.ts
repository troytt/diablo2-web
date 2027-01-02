/**
 * Main client tick & render loop (`runOwedLogicTicks`, `renderFrame`, rAF driver,
 * `ResizeObserver` canvas size cache, and hidden-tab visibility timer).
 */

import type { LightGrid } from '../../common/drlg/light-grid.ts'
import { stepFlowFrame, type BnetFlowState } from '../frontend/flow-state.ts'
import { getSharedClassLayerCompositor } from '../frontend/avatar-compositor.ts'
import type { FrontendRenderer } from '../frontend/frontend-renderer.ts'
import { spriteOutlines } from '../guide/sprite-outline.ts'
import {
  D2_LOGIC_TICK_MS,
  MAX_FRAME_CATCH_UP_BUDGET_MS,
  MAX_FRAME_CATCH_UP_TICKS,
  runOwedTicks,
} from '../loop/logic-clock.ts'
import type { SceneMotionSmoother } from '../loop/scene-motion-smoothing.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import { getGlobalD2rVfxService } from '../render/d2r-vfx/d2r-vfx-service.ts'
import type { FpsCounter113c } from '../render/fps-counter-113c.ts'
import type { SpriteRenderer } from '../render/renderer.ts'
import type { BackdropScenePass } from '../scene/backdrop-pass.ts'
import { renderSceneSourceFrame } from '../scene/world-renderer.ts'
import type { OnlineSession } from '../session/online-session.ts'
import { resolveEffectiveGraphics, type EffectiveGraphics } from '../settings/graphics-quality.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { Minimap } from '../ui/minimap.ts'
import { clampMobileDevicePixelRatio } from '../ui/touch-controls.ts'
import { syncCrispBackingStore } from '../view/crisp-scale.ts'
import { getViewportProfile } from '../view/viewport-profile.ts'
import type { WeatherScenePass } from '../weather/weather-render-pass.ts'
import type {
  FrontendBridge,
  GameLoopController,
  PlayAppAssetPreloader,
  PlayAppGpuResources,
  PlayAppState,
  TrackListenerFn,
} from './app-types.ts'

export interface CreateGameLoopDeps {
  readonly state: PlayAppState
  readonly viewCanvas: HTMLCanvasElement
  readonly settingsStore: SettingsStore
  readonly session: OnlineSession
  readonly flowState: BnetFlowState
  readonly frontendRenderer: FrontendRenderer
  readonly ensureGpu: () => PlayAppGpuResources
  readonly lightGrid: LightGrid
  readonly minimap: Minimap
  readonly motionSmoother: SceneMotionSmoother
  readonly fpsCounter: FpsCounter113c
  readonly weatherPass: WeatherScenePass
  readonly backdropPass: BackdropScenePass
  readonly assetPreloader: PlayAppAssetPreloader
  readonly frontendBridge: FrontendBridge
  readonly reconcileModalOverlays: () => void
  readonly trackListener: TrackListenerFn
  readonly bootDisposers: (() => void)[]
}

export function createGameLoop(deps: CreateGameLoopDeps): GameLoopController {
  const {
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
    reconcileModalOverlays,
    trackListener,
    bootDisposers,
  } = deps

  if (typeof ResizeObserver !== 'undefined') {
    const viewCanvasResizeObserver = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      state.cachedViewCanvasW = Math.round(entry.contentRect.width)
      state.cachedViewCanvasH = Math.round(entry.contentRect.height)
      state.viewCanvasObserved = true
    })
    viewCanvasResizeObserver.observe(viewCanvas)
    bootDisposers.push(() => viewCanvasResizeObserver.disconnect())
  }

  // Graphics quality preset: push the D2GL upscaler overrides (PD2 data mode) only when they change.
  let cachedGraphicsSettings: ReturnType<typeof settingsStore.get> | null = null
  let cachedEffectiveGraphics: EffectiveGraphics | null = null
  const getEffectiveGraphics = (): EffectiveGraphics => {
    const s = settingsStore.get()
    if (s !== cachedGraphicsSettings || cachedEffectiveGraphics === null) {
      cachedGraphicsSettings = s
      cachedEffectiveGraphics = resolveEffectiveGraphics(s)
    }
    return cachedEffectiveGraphics
  }
  let appliedPostProcessPreset = ''
  let appliedPostProcessSharpen: boolean | null = null
  const applyPostProcessQuality = (graphics: EffectiveGraphics, renderer: SpriteRenderer): void => {
    const { shaderPreset, sharpen } = graphics.postProcess
    if (shaderPreset === appliedPostProcessPreset && sharpen === appliedPostProcessSharpen) return
    appliedPostProcessPreset = shaderPreset
    appliedPostProcessSharpen = sharpen
    renderer.setPostProcessConfig(graphics.postProcess)
  }

  // D2Client 1.13c tick schedule (`LogicClock`, 0x6FAF4C6F..0x6FAF4D79): owed 40 ms ticks are
  // all run before the frame is drawn, with no frame-time clamp dropping simulated time.
  let logicClockRunning = false
  const runOwedLogicTicks = (nowMs: number): number => {
    if (!logicClockRunning) {
      session.logicClock.reset(nowMs)
      logicClockRunning = true
    }
    let stepped = 0
    runOwedTicks(
      session.logicClock,
      nowMs,
      (dtMs, tickNowMs) => {
        stepped += 1
        session.tick(dtMs, tickNowMs)
      },
      {
        maxTicksPerFrame: MAX_FRAME_CATCH_UP_TICKS,
        maxBudgetMs: MAX_FRAME_CATCH_UP_BUDGET_MS,
        dropExcessDebt: true,
      },
    )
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
      if (state.inGameView) {
        session.commandMapper.handlePointerUp(0)
        session.commandMapper.handlePointerUp(2)
      }
    }
    if (document.hidden) {
      if (hiddenTickTimer === null) {
        hiddenTickTimer = setInterval(() => {
          if (state.inGameView) {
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
    if (!state.inGameView) {
      logicClockRunning = false
      const flowTicks = stepFlowFrame(flowState, nowMs)
      if (flowTicks > 0) {
        session.audioRuntime.uiTick(flowTicks)
      }
      frontendBridge.consumePendingBnetConnect()
      if (flowState.stage === 'char_select' || flowState.stage === 'bnet_lobby') {
        assetPreloader.preloadSelectedCharacterAssets(flowState)
      }
      frontendBridge.maybeRefreshJoinGameList(nowMs)
      if (
        flowState.stage === 'in_game' &&
        (session.phase === 'ingame' || session.phase === 'replay')
      ) {
        state.inGameView = true
        flowState.tickAccumulatorMs = 0
        flowState.lastFrameTimeMs = null
        frontendBridge.syncVisibility()
      } else {
        // Issue #1362: Background instances skip Canvas2D front-end rasterization while
        // keeping flow-state ticks and join-list / login state progression alive.
        if (state.instanceFocused) {
          frontendRenderer.render(nowMs)
        }
        return
      }
    } else {
      flowState.tickAccumulatorMs = 0
      flowState.lastFrameTimeMs = null
    }

    if (state.inGameView) {
      assetPreloader.kickOwnHeroArtIfNeeded(flowState)
    }

    const steppedTicks = runOwedLogicTicks(nowMs)
    if (steppedTicks > 1) {
      fpsCounter.recordSkippedFrames(steppedTicks - 1)
    }

    // Issue #1362: Background instances keep 25Hz logic & network heartbeats alive,
    // and tick audio (for looping ambient/music or unmuted background slots), while
    // skipping all WebGL2 / HUD 2D GPU rasterization (0 GPU draw calls in background).
    if (!state.instanceFocused) {
      session.audioRuntime.soundTick(session.world.frameCount)
      return
    }

    // World render-rate cap (settings `worldRenderFps`: 0 = native/uncapped,
    // 60 = 60 FPS cap, 30 = 30 FPS cap; `low` preset locks 30 FPS). While capped,
    // the 25Hz logic above keeps running untouched; skip all per-frame render prep,
    // preloading, smoothing, and GPU work when this frame is postponed.
    const currentSettings = settingsStore.get()
    const worldRenderFpsCap =
      currentSettings.graphicsQuality === 'low' || currentSettings.worldRenderFps === 30
        ? 30
        : currentSettings.worldRenderFps === 60
          ? 60
          : 0
    if (worldRenderFpsCap > 0) {
      const frameMs = 1000 / worldRenderFpsCap
      if (nextWorldRenderMs !== null && nowMs < nextWorldRenderMs - 2) return
      nextWorldRenderMs =
        nextWorldRenderMs === null || nowMs - nextWorldRenderMs > frameMs
          ? nowMs + frameMs
          : nextWorldRenderMs + frameMs
    } else nextWorldRenderMs = null

    const { renderer, tileGpuCache, entityArtCache } = ensureGpu()
    const worldNowMs = session.getWorldRenderTimeMs(nowMs)
    motionSmoother.beginFrame(worldNowMs)
    assetPreloader.preloadActiveAreaAssets()
    assetPreloader.preloadD2rVfxForActiveSession()
    // S2C 0xA4 MonsterSpecial (D2Client.dll 0x6fb5d760 -> 0x6fb1a0c0): preload the requested monster art.
    for (const classId of session.world.drainMonsterPreloadRequests()) {
      entityArtCache.getMonsterArt(classId)
    }
    assetPreloader.sweepStaleCharacterArt(nowMs)

    // Graphics quality preset: clamps the user's options without rewriting them.
    const graphics = getEffectiveGraphics()
    applyPostProcessQuality(graphics, renderer)
    session.hudManager.maxRenderDpr = Math.min(2, graphics.maxRenderDpr)
    const profile = getViewportProfile(currentSettings.viewport)
    renderer.setSceneViewportSize(profile.width, profile.height)

    const dpr =
      typeof window !== 'undefined' &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
        ? Math.max(
            1,
            Math.min(
              graphics.maxRenderDpr,
              clampMobileDevicePixelRatio(
                window.devicePixelRatio,
                session.hudManager.touchControls.enabled,
              ),
            ),
          )
        : 1
    const rawCssW = state.viewCanvasObserved ? state.cachedViewCanvasW : viewCanvas.clientWidth
    const rawCssH = state.viewCanvasObserved ? state.cachedViewCanvasH : viewCanvas.clientHeight
    const cssW = rawCssW > 0 ? rawCssW : profile.width
    const cssH = rawCssH > 0 ? rawCssH : profile.height
    const useUpscaledBackbuffer =
      renderer.getDataMode() === 'pd2' &&
      renderer.isPostProcessEnabled() &&
      rawCssW > 0 &&
      rawCssH > 0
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

    state.lastRenderSnapshot = renderSceneSourceFrame({
      source: session.sceneSource,
      lightingPreset: currentSettings.lightingPreset,
      lightingTargets: {
        lightGrid,
        renderer,
        lightQuality: graphics.lightQuality,
        nowMs: worldNowMs,
      },
      renderer,
      tileGpuCache,
      sharedCompositorResolver: getSharedClassLayerCompositor,
      spriteOutlines,
      characterSkinService: getGlobalCharacterSkinService(),
      d2rVfxService: getGlobalD2rVfxService(),
      activePlayerUnitId: session.world.selfId || undefined,
      denQuestAvailable: session.world.hasGameQuestAvailability
        ? session.world.gameQuestAvailability[1] !== 0
        : true,
      entityArtCache,
      characterArtByToken: assetPreloader.characterArtByToken,
      ensureCharacterArt: assetPreloader.ensureCharacterArt,
      noteCharacterArtUse: assetPreloader.noteCharacterArtUse,
      monsterArtMap: assetPreloader.monsterArtMap,
      missileArtMap: assetPreloader.getMissileArtMap(),
      overlayArtMap: assetPreloader.getOverlayArtMap(),
      itemsAtlasHandle: assetPreloader.getItemsAtlasHandle(),
      minimap,
      automapView: session.automapView,
      hudManager: session.hudManager,
      weather: weatherPass,
      backdrop: backdropPass,
      vfxBudget: graphics.vfxBudget,
      graphicsQuality: graphics.quality,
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
    if (state.lastRenderSnapshot.worldReady && !session.worldPaused) {
      session.audioRuntime.soundTick(state.lastRenderSnapshot.tick)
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

  return {
    runOwedLogicTicks,
    renderFrame,
    start: (): void => {
      renderFrame(performance.now())
      requestAnimationFrame(loop)
    },
    dispose: (): void => {
      renderLoopDisposed = true
      if (hiddenTickTimer !== null) {
        clearInterval(hiddenTickTimer)
        hiddenTickTimer = null
      }
    },
  }
}
