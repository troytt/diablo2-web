/**
 * Shared pure type-only contract for `src/client/main.ts` and `src/client/app/*`.
 *
 * Leaf module: never imports `main.ts`, `app/*.ts`, or `multibox/*` so the
 * `main <-> multibox` type cycle stays broken.
 */

import type { LightGrid } from '../../common/drlg/light-grid.ts'
import type { BackdropManifestData } from '../../common/pack-contract/backdrop-manifest.ts'
import type { SinglePlayerBackendMode } from '../../netproto/index.ts'
import type { SiteConfig } from '../config/site-config.ts'
import type { BnetFlowState } from '../frontend/flow-state.ts'
import type { FrontendRenderer } from '../frontend/frontend-renderer.ts'
import type { Autopilot } from '../guide/autopilot.ts'
import type { PathGuide } from '../guide/path-guide.ts'
import type { BrowserGestureGuardHandle } from '../input/browser-gesture-guard.ts'
import type { CommandMapper } from '../input/command-mapper.ts'
import type { D2WebPlugin } from '../plugin-host/api.ts'
import type { ModMenu } from '../plugin-host/mod-menu.ts'
import type { MenuLayout } from '../plugin-host/mod-menu-text.ts'
import type { PluginHost } from '../plugin-host/plugin-host.ts'
import type { LoadedMonsterArt } from '../render/monster-art.ts'
import type { AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import type { EntityArtCache, LoadedCharacter } from '../scene/entity-art-loader.ts'
import type { LoadedMissileArt, LoadedOverlayArt } from '../scene/missile-overlay-renderer.ts'
import type { TileAtlasGpuCache } from '../scene/world-renderer.ts'
import type { OnlineSession } from '../session/online-session.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { Toolbar } from '../toolbar/toolbar.ts'
import type { HudModel } from '../ui-model/hud-model.ts'
import type { BootProgressSnapshot, BootProgressTracker } from '../ui/boot-progress.ts'
import type { ModalOverlayOwner } from '../ui/dom-overlay.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import type { SinglePlayerSaveEditorController } from '../ui/single-player-save-editor-modal.ts'
import type { SinglePlayerSaveModalController } from '../ui/single-player-save-modal.ts'
import type { SceneFrameSnapshot } from '../view/scene-source.ts'

export interface PlayAppStageRefs {
  readonly slotId: number
  readonly wrapperEl: HTMLElement
  readonly stageWrapperEl: HTMLElement
  readonly stageEl: HTMLElement
  readonly bnetShell: HTMLElement
  readonly bnetCanvas: HTMLCanvasElement
  readonly playCanvas: HTMLCanvasElement
  readonly viewCanvas: HTMLCanvasElement
  readonly hudCanvas: HTMLCanvasElement
  readonly cursorCanvas: HTMLCanvasElement
  readonly cursorLayerCanvas: HTMLCanvasElement | null
  readonly bootOverlay: HTMLElement | null
  readonly disconnectBannerEl: HTMLElement | null
  readonly disconnectBanner: HTMLElement | null
  setVisible(visible: boolean): void
  destroy(): void
}

export interface PlayAppMultiboxHandle {
  getActiveController(): PlayAppController
  getSlotController(slotId: number): PlayAppController | undefined
  dispose(): void
}

export interface StartPlayAppOptions {
  readonly plugins?: readonly D2WebPlugin[] | undefined
  readonly slotId?: number | undefined
  readonly stageRefs?: PlayAppStageRefs | undefined
  readonly isChildSlot?: boolean | undefined
  readonly menuLayout?: MenuLayout | undefined
  readonly siteConfig?: SiteConfig | undefined
}

export interface PlayAppController {
  readonly slotId?: number | undefined
  readonly stageRefs?: PlayAppStageRefs | undefined
  readonly multibox?: PlayAppMultiboxHandle | undefined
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

export type TrackListenerFn = (
  target: Window | Document | HTMLElement,
  type: string,
  fn: (e: never) => void,
  options?: boolean | AddEventListenerOptions,
) => void

export interface PointerModifiers {
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly buttons?: number | undefined
}

export interface PlayAppGpuResources {
  readonly renderer: SpriteRenderer
  readonly tileGpuCache: TileAtlasGpuCache
  readonly entityArtCache: EntityArtCache
}

export interface PlayAppState {
  inGameView: boolean
  instanceFocused: boolean
  singlePlayerAllowed: boolean
  cachedViewCanvasW: number
  cachedViewCanvasH: number
  viewCanvasObserved: boolean
  lastRenderSnapshot: SceneFrameSnapshot | null
}

export interface InGameChatInputHandle {
  readonly element: HTMLInputElement
  readonly syncToHud: () => void
  readonly toggle: () => void
  readonly close: () => void
  readonly remove: () => void
}

export interface PlayAppAssetPreloader {
  readonly characterArtByToken: Map<string, LoadedCharacter>
  readonly monsterArtMap: Map<string, LoadedMonsterArt>
  readonly getMissileArtMap: () => Map<string, LoadedMissileArt>
  readonly getOverlayArtMap: () => Map<string, LoadedOverlayArt>
  readonly getItemsAtlasHandle: () => AtlasHandle | undefined
  readonly getBackdropAssets: () => BackdropManifestData | null
  readonly ensureCharacterArt: (token: string) => Promise<void>
  readonly noteCharacterArtUse: (token: string) => void
  readonly sweepStaleCharacterArt: (nowMs: number) => void
  readonly kickOwnHeroArtIfNeeded: (flowState: BnetFlowState) => void
  readonly resetOwnHeroArtKicked: () => void
  readonly clearPendingNeighborPreload: () => void
  readonly preloadD2rVfxForActiveSession: (actIdOverride?: number) => void
  readonly releaseInGameSceneCaches: () => void
  readonly preloadActiveAreaAssets: () => void
  readonly preloadSelectedCharacterAssets: (st: BnetFlowState) => void
  readonly startInGameAssetsPreload: () => Promise<void>
  readonly getInGameAssetsPromise: () => Promise<void>
}

export interface PluginWiring {
  readonly plugins: PluginHost
  readonly pluginMenu: ModMenu
  readonly getGuide: () => PathGuide | null
  readonly getPilot: () => Autopilot | null
  readonly notifyLocalItemDropSubscribers: () => void
  readonly closeRegisteredPluginModals: () => void
  readonly getModalOverlayOwners: () => readonly ModalOverlayOwner[]
  readonly closeAllModals: () => void
  readonly reconcileModalOverlays: () => void
}

export interface PersistSavesResult {
  readonly ok: boolean
  readonly error?: string | undefined
}

export interface SinglePlayerController {
  readonly singlePlayerSaveModal: SinglePlayerSaveModalController
  readonly singlePlayerSaveEditorModal: SinglePlayerSaveEditorController
  readonly ensureSinglePlayerSavesHydrated: () => Promise<void>
  readonly persistSinglePlayerSavesToStorage: () => Promise<PersistSavesResult>
  readonly syncSinglePlayerSavesToolbarButton: () => void
  readonly removeSinglePlayerSavesToolbarButton: () => void
  readonly removePlayRecordingExportButton: () => void
  readonly startSinglePlayerGame: (st: BnetFlowState, charName: string) => Promise<void>
  readonly handleSinglePlayerEntry: (st: BnetFlowState) => Promise<void>
  readonly handleExportSinglePlayerCharacter: (
    st: BnetFlowState,
    charName: string,
  ) => Promise<void>
  readonly openSaveManager: () => void
  readonly openSaveEditor: (charName: string) => void
  readonly refreshModals: () => void
  readonly closeModals: () => void
  readonly destroy: () => void
}

export interface FrontendBridge {
  readonly syncVisibility: () => void
  readonly returnToLobby: () => void
  readonly enableSinglePlayerHandlers: () => void
  readonly consumePendingBnetConnect: () => void
  readonly maybeRefreshJoinGameList: (nowMs: number) => void
}

export interface GameLoopController {
  readonly runOwedLogicTicks: (nowMs: number) => number
  readonly renderFrame: (nowMs?: number) => void
  readonly start: () => void
  readonly dispose: () => void
}
