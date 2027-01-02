/**
 * Online Session Coordinator (`src/client/session/online-session.ts`, Milestone M5 — F16, F18, F20).
 *
 * Orchestrates the end-to-end client runtime across:
 * - `D2OnlineFlow` + `createWsBridgeResolver` (BNCS -> MCP -> D2GS in-game lifecycle)
 * - `ClientWorld` authoritative state mirror
 * - `MapService` + `AutomapView` (`off` | `level` | `act` reveal modes)
 * - `LocalMovementPredictor` (25Hz step + rubber-band / hard-snap server reconciliation)
 * - `RemoteEntityInterpolator` (remote monster/NPC/player smooth motion)
 * - `ClientWorldSceneSource` (feeding `WorldRenderer` across `800×600` and `1024×768`)
 * - `HudManager` + `HudModel` + `CommandMapper` + `OutboundRateLimiter`
 * - `SettingsStore` and deterministic `.d2cap` capture replay
 * - Graceful disconnect / error recovery without uncaught promise rejections or page crashes.
 *
 * Strict import boundary: imports only from `src/netproto/index.ts` (never `bncs/mcp/d2gs/crypto`).
 */

import {
  D2gsS2cFramer, InMemoryPacketTap, createD2OnlineFlow, createRealmOnlineFlow,
  createWsBridgeResolver, normalizeExplicitRealmApiBaseUrl, type CharCreateSpec, type CharSummary,
  type ClientCommand, type D2CapRecord, type D2OnlineConfig, type D2OnlineFlow,
  type EndpointResolver, type GameCreateSpec, type GameInfoDetail, type GameListEntry,
  type GameServerAdapter, type ItemData, type ItemDataTables, type RealmFetchFn,
  type RealmOnlineFlowConfig, type RealmSummary, type RealmWebSocketCtor, type ServerEvent,
  type UnitType,
} from '../../netproto/index.ts'
import type { BncsChatEventFormatInput } from '../../common/chat/chat-113c.ts'
import { LocalMovementPredictor, type ServerPositionSource } from '../../common/path/movement-predictor.ts'
import { D2Rng } from '../../common/rng/d2-rng.ts'
import { Environment } from '../../common/world/environment.ts'
import type { AudioRuntime113c } from '../audio/audio-runtime-113c.ts'
import { AutomapView } from '../automap/automap-view.ts'
import { ViewportCamera, type CameraLike, type CommandMapper } from '../input/command-mapper.ts'
import { LogicClock } from '../loop/logic-clock.ts'
import type { LevelView } from '../map/level-view.ts'
import type { MapService } from '../map/map-service.ts'
import { RemoteEntityInterpolator } from '../motion/interpolate.ts'
import type { OnlineTransportMode } from '../settings/client-settings.ts'
import { getGlobalSettingsStore, type SettingsStore } from '../settings/settings-store.ts'
import { HUD_DIRTY_FULL, type HudModel } from '../ui-model/hud-model.ts'
import { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import { ClientWorldSceneSource, type SceneAmbientState } from '../view/scene-source.ts'
import type { RenderableUnitInput } from '../view/unit-drawables.ts'
import { getViewportProfile } from '../view/viewport-profile.ts'
import { WeatherController } from '../weather/weather-controller.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import { ClientWorld, type ChatLogEntry } from '../world/client-world.ts'
import { EnvEffectController } from '../world/env-effect.ts'
import { getCanonicalItemDataTables } from '../world/item-tables-provider.ts'
import { QuestFxLight } from '../world/quest-fx-light.ts'
import {
  DuplicateCharacterLoginError, createMemoryLeaseStorage, formatBnetLoginError,
  formatCharacterActionError, formatCharacterCreateError, formatLobbyGameEnterError,
  formatLoginScreenErrorForDisplay, formatMcpCreateGameStatusError, formatMcpJoinGameStatusError,
  getDefaultBrowserLeaseStorage, isRawTechnicalErrorString, parseMcpGameErrorStatus,
  type ActiveCharLeaseStorage,
} from './active-char-lock.ts'
import { C2sIdenticalPacketDedupe113c } from './c2s-identical-dedupe-113c.ts'
import type { GameCompletion113c } from './game-completion-113c.ts'
import { OutboundRateLimiter } from './rate-limiter.ts'
import {
  completeSessionGame, handleSessionBncsChatEvent, onSessionClassicEndgameTriggered,
  onSessionCompletedSaveD2s, prepareClassicEndgameCompletionOnLeave, refreshSessionDisplayAndResync,
  seedClassicEndgameFlagsFromSelectedChar, sendSessionBncsChatCommand, sendSessionLobbyChat,
} from './session-commands.ts'
import {
  attachSessionGameServer, enterLobbyChat, enterSessionGame, establishSession, getSessionGameInfo,
  listSessionGames, parseWsBridgeUrl, resolveSessionOnlineTransport, resolveSessionRealmApiUrl,
  resolveSessionWsBridgeBaseUrl, runSessionLobbyOp, selectSessionCharacter,
} from './session-connect.ts'
import type {
  AttachGameServerOptions, GameDisconnectErrorEvent, LocalGameCharacterContext,
  OnlineSessionLobbySnapshot, OnlineSessionLoginParams, OnlineSessionLostCause,
  OnlineSessionLostEvent, OnlineSessionLostSource, OnlineSessionOptions, OnlineSessionPhase,
  SessionCommandInput, SessionContext, SessionLostErrorLike,
} from './session-context.ts'
import {
  decodeCapturedGameS2cPacket, extractSessionEventsFromReplayRecord, loadSessionD2CapReplay,
  replayAllSessionD2Cap, stepSessionD2CapReplay, type ReplayedD2CapFrame,
} from './session-d2cap-replay.ts'
import {
  DISCONNECT_ERROR_FALLBACK_CODE_113C, DISCONNECT_ERROR_FRAMES_113C,
  DISCONNECT_ERROR_INTERRUPTED_CODE_113C, SessionLostError, acquireOrRefreshActiveCharLease,
  clearActiveGameWorldState, closeFlowQuietly, destroySession, detachGameServerListeners,
  formatSessionLostReason, handleGameDisconnectError, handleSessionLost, handleUnexpectedDisconnect,
  isOnlineSessionSnapshot, leaveSessionGame, releaseActiveCharLease, resetSessionForGameInit,
  restoreWhisperTargetsToWorld, sessionLostFor, sessionLostTblKey, setSessionPhase,
} from './session-disconnect.ts'
import {
  dispatchSessionCommand, drainWorldSoundRequests, forwardSessionCommandToAdapter,
  handleServerEvent, navigateSessionChatInputHistory, resolveReassignWeatherArg,
  resolveTargetUnitWorldPos, submitSessionChatInput, syncAudioSkillPacks, unitKnownByRawType,
} from './session-event-processor.ts'
import {
  applyViewRetention, enforceActiveInteractionRange113c, findObjectNearLocalPlayer,
  findObjectNearSubTile, findStoneAlphaNearLocalPlayer, getCandidateAreaIds, isLocalPlayerInTown,
  isSubTileBlockedInView, isSubTileCollisionMaskBlockedInView, isSubTileInTown,
  isSubTileMissileBlockedInView, prefetchGateNeighbourLevels, pruneMissingInterpolatorEntities,
  resolveCollisionLevelView, resolveNeighbourLevelViews, resolveSceneAmbient,
  resolveUnitRoomLevelId, runStateSetFunctions, spawnAnyaRescueShowIfAnyaNear,
  spawnDiabloAppearsIfInChaosSanctuary, spawnHellforgeShowIfForgeNear,
  spawnHoradricStaffIfOrificeNear, spawnTaintedSunShowIfAltarNear, startNihlathakShowIfNear,
  syncActiveAreaFromPlayerPosition, verifyLocalPlayerPosition,
} from './session-level-navigation.ts'
import {
  buildRenderableUnits, buildSceneSnapshot, tickSessionFrame, type SelfAppearanceCacheEntry,
} from './session-render-builder.ts'
import {
  createAndWireSessionHudModel, createSessionAudioRuntime, createSessionCommandMapper,
  subscribeSessionSettings, wireSessionAudioAndCollisions, wireSessionHudInitialState,
  wireSessionWorldCallbacks,
} from './session-wiring.ts'

export * from './session-d2cap-replay.ts'
export * from './session-level-navigation.ts'
export * from './session-event-processor.ts'
export * from './session-render-builder.ts'
export type {
  AttachGameServerOptions, GameDisconnectErrorEvent, LocalGameCharacterContext,
  OnlineSessionLobbySnapshot, OnlineSessionLoginParams, OnlineSessionLostCause,
  OnlineSessionLostEvent, OnlineSessionLostSource, OnlineSessionOptions, OnlineSessionPhase,
  SessionCommandInput, SessionContext,
}
export {
  DISCONNECT_ERROR_FALLBACK_CODE_113C, DISCONNECT_ERROR_FRAMES_113C,
  DISCONNECT_ERROR_INTERRUPTED_CODE_113C, DuplicateCharacterLoginError, SessionLostError,
  createMemoryLeaseStorage, formatBnetLoginError, formatCharacterActionError,
  formatCharacterCreateError, formatLobbyGameEnterError, formatLoginScreenErrorForDisplay,
  formatMcpCreateGameStatusError, formatMcpJoinGameStatusError, formatSessionLostReason,
  isOnlineSessionSnapshot, isRawTechnicalErrorString, parseMcpGameErrorStatus, sessionLostTblKey,
  type ActiveCharLeaseStorage,
}

export class OnlineSession implements SessionContext {
  readonly world: ClientWorld
  readonly hudManager: HudManager
  readonly camera: CameraLike
  readonly mapService: MapService | null
  readonly automapView: AutomapView
  readonly predictor: LocalMovementPredictor
  readonly interpolator: RemoteEntityInterpolator
  readonly rateLimiter: OutboundRateLimiter
  readonly settingsStore: SettingsStore
  readonly packetTap: InMemoryPacketTap
  readonly hudModel: HudModel
  readonly commandMapper: CommandMapper
  readonly sceneSource: ClientWorldSceneSource
  /**
   * Act environment clock of the client act. 1.13c allocates a fresh one with every client act
   * (S2C 0x03 → ENVIRONMENT_Alloc 0x6fd87ba0) and syncs it with S2C 0x53.
   */
  get environment(): Environment {
    return this.environmentValue
  }
  /** Den / Act 4 / global-fade light state (D2Client 1.13c quest special ambient lights, #826). */
  get questFxLight(): QuestFxLight {
    return this.questFx
  }
  /**
   * 1.13c D2Client game-loop tick schedule (D2Client 0x6FAF4C6F..0x6FAF4D79). The frame loop
   * asks it which 40 ms ticks are owed; 0x03 and a local-player 0x15 raise its no-catch-up window.
   */
  readonly logicClock = new LogicClock(performance.now())
  /** 1.13c client weather (rain / snow / splashes / bubbles); drawn by `WeatherScenePass`. */
  readonly weather: WeatherController
  /** 1.13c client sound runtime (`SOUND_Tick` / `AudioRuntime113c`). */
  readonly audioRuntime: AudioRuntime113c
  readonly minimap: Minimap | null
  levelView?: LevelView | null | undefined

  /** @internal */ resolver: EndpointResolver
  /** @internal */ readonly hasCustomResolver: boolean
  /** @internal */ readonly hasCustomFlowFactory: boolean
  /** @internal */ readonly customWsBridgeBaseUrl: string | undefined
  /** @internal */ readonly explicitOnlineTransport: OnlineTransportMode | undefined
  /** @internal */ readonly customRealmApiBaseUrl: string | undefined
  /** @internal */ readonly realmFetchFn: RealmFetchFn | undefined
  /** @internal */ readonly realmWebSocketCtor: RealmWebSocketCtor | undefined
  /** @internal */ resolverWsBase: string
  /** @internal */ readonly flowFactory: (config: D2OnlineConfig) => D2OnlineFlow
  /** @internal */ readonly realmFlowFactory: (config: RealmOnlineFlowConfig) => D2OnlineFlow
  /** @internal */ readonly itemTables: ItemDataTables
  /** @internal */ readonly defaultHost: string
  /** @internal */ readonly defaultBncsPort: number
  /** @internal */ readonly replayS2cFramer = new D2gsS2cFramer(false)
  /** @internal */ replayQueue: D2CapRecord[] = []
  /** @internal */ replayCursor = 0
  /** @internal */ replaySeq = 0

  /** @internal */ environmentValue = Environment.alloc()
  /**
   * Whether a client act exists (`[0x6fbcc3b8]` non-null): set by a successful S2C 0x03 LoadAct,
   * cleared when a game is entered. The 25 Hz environment update needs it (#10135 asserts on a
   * null act).
   * @internal
   */
  clientActLoaded = false
  /** @internal */ pendingPreAssignHandshake: Extract<ServerEvent, { type: 'UnitAssign' }> | null = null
  /** EnvEffect objects; one per session like 1.13c's process-wide refresh cache `[0x6fbd3420]`. @internal */
  readonly envEffects = new EnvEffectController()
  /**
   * Game frame of the last object light easing, the `[0x6fbcbef8]` of 0x6fb3b1ac: the world draw builds the light grid
   * (LightUpdate 0x6fb59b50 per light) only when `world.frameCount` (`[0x6fbc97f8]`) moved past it.
   * @internal
   */
  lastObjectLightBuildFrame = 0
  /**
   * #941: resolved self equipment appearance cache. Valid while the four slot item identities,
   * weapon set, and container revision are unchanged.
   * @internal
   */
  selfAppearanceCache: SelfAppearanceCacheEntry | null = null
  /**
   * Quest special ambient lights (`CLIENT_GetAmbientLight` steps 1–3): per session like the
   * process-wide D2Client globals they port; `enterGame` runs their game-init reset.
   * @internal
   */
  readonly questFx = new QuestFxLight()

  /** @internal */ flow: D2OnlineFlow | null = null
  /** @internal */ gameAdapter: GameServerAdapter | null = null
  /** @internal */ unsubGameEvent: (() => void) | null = null
  /** @internal */ unsubGameBatch: (() => void) | null = null
  /** @internal */ adapterBatchDepth = 0
  /** @internal */ unsubGameClose: (() => void) | null = null
  /** @internal */ unsubGameControl: (() => void) | null = null
  /** @internal */ pendingAreaSync = false
  /** @internal */ worldPausedValue = false
  /** @internal */ worldPauseStartMs: number | null = null
  /** @internal */ worldPausedAccumMs = 0
  /** @internal */ lastWorldRenderNowMs: number | null = null
  /** @internal */ unsubFlowState: (() => void) | null = null
  /** @internal */ unsubFlowLost: (() => void) | null = null
  /** @internal */ unsubFlowGameDisconnected: (() => void) | null = null
  /** @internal */ unsubFlowChat: (() => void) | null = null
  /** @internal */ unsubSettings: (() => void) | null = null
  /** The loss that ended the current session lifecycle (reset by `login` / `attachGameServer`). */
  /** @internal */ sessionLostValue: SessionLostErrorLike | null = null
  /** The flow that was active when `sessionLostValue` was handled. */
  /** @internal */ lostFlow: D2OnlineFlow | null = null
  /** @internal */ pendingFlowClose: Promise<void> = Promise.resolve()

  /** @internal */ phaseValue: OnlineSessionPhase = 'idle'
  /** @internal */ usernameValue = ''
  /** @internal */ loginHostValue: string | null = null
  /** @internal */ realmsValue: readonly RealmSummary[] = []
  /** @internal */ selectedRealmValue: RealmSummary | null = null
  /** @internal */ charactersValue: readonly CharSummary[] = []
  /** @internal */ selectedCharValue: string | null = null
  /** @internal */ mcpLoggedInChar: string | null = null
  /** @internal */ pendingGameCompletionValue: GameCompletion113c | null = null
  /** Single Player `.d2s` progression writer for the active local game (`null` online / idle). */
  /** @internal */ localProgressionWriter: ((name: string, progression: number) => void) | null = null
  /** @internal */ localCharacterContext: AttachGameServerOptions['localCharacter'] | null = null
  /** The adapter `leaveGame` is closing on purpose; its `onClose` is not a lost session. */
  /** @internal */ leavingAdapter: GameServerAdapter | null = null
  /** @internal */ gamesValue: readonly GameListEntry[] = []
  /** @internal */ activeGameNameValue: string | null = null
  /** @internal */ disconnectReasonValue: string | null = null
  /** @internal */ activeDisconnectErrorValue: GameDisconnectErrorEvent | null = null
  /** @internal */ pingMsValue = 0
  /** @internal */ tickCounter = 0
  /** @internal */ readonly knownAreaIds = new Set<number>()
  /** #954 view-retention state: stable-primary dwell + last applied keep-set signature. @internal */
  viewRetentionPrimaryAreaId = -1
  /** @internal */ viewRetentionStableSinceMs = 0
  /** @internal */ viewRetentionSignature: string | null = null

  /** @internal */ readonly outboundCommandsLog: ClientCommand[] = []
  /** @internal */ readonly outboundBncsChatLog: string[] = []
  /** Session-scoped reply targets persisted across `world.reset()` (lobby <-> game transitions). */
  /** @internal */ lastIncomingWhisperTargetValue: string | null = null
  /** @internal */ lastOutgoingWhisperTargetValue: string | null = null
  /** 1.13c D2Client 0x6fac43e0 SendPacket identical-packet dedupe (50/200 ms, one shared slot). @internal */
  readonly c2sDedupe = new C2sIdenticalPacketDedupe113c()
  /** @internal */ readonly stateListeners = new Set<(snapshot: OnlineSessionLobbySnapshot) => void>()
  /** @internal */ readonly eventListeners = new Set<(ev: ServerEvent) => void>()
  /** @internal */ readonly chatListeners = new Set<(entry: ChatLogEntry) => void>()
  /** @internal */ readonly disconnectListeners = new Set<(reason: string) => void>()
  /** @internal */ readonly sessionLostListeners = new Set<(ev: OnlineSessionLostEvent) => void>()
  /** @internal */ readonly gameDisconnectErrorListeners = new Set<(ev: GameDisconnectErrorEvent) => void>()
  /** @internal */ readonly leaseStorage: ActiveCharLeaseStorage | null
  /** @internal */ readonly onSaveCharacterD2sSink:
    | ((charName: string, bytes: Uint8Array, flagsWord: number) => void | Promise<void>)
    | null
  /** @internal */ readonly tabId: string
  /** @internal */ activeLeaseHost: string | null = null
  /** @internal */ activeLeaseChar: string | null = null
  /** @internal */ activeLeaseGame: string | null = null
  /** @internal */ leaseHeartbeatTimer: ReturnType<typeof setInterval> | null = null
  /** @internal */ unsubPageUnload: (() => void) | null = null
  /** @internal */ unsubQueuedUnitPacketDrain: (() => void) | null = null

  constructor(options: OnlineSessionOptions = {}) {
    this.settingsStore = options.settingsStore ?? getGlobalSettingsStore()
    const currentSettings = this.settingsStore.get()
    const initialViewport = getViewportProfile(currentSettings.viewport)

    this.world = options.world ?? new ClientWorld()
    wireSessionWorldCallbacks(this)
    this.camera = options.camera ?? new ViewportCamera(initialViewport)
    this.hudManager = options.hudManager ?? new HudManager()
    this.minimap = options.minimap ?? null
    wireSessionHudInitialState(this, currentSettings, initialViewport)

    this.mapService = options.mapService ?? null
    this.automapView =
      options.automapView ??
      new AutomapView({
        mapService: this.mapService,
        initialMode: currentSettings.automapReveal,
        initialRadar: {
          automapShowMonsters: currentSettings.automapShowMonsters,
          automapShowShrines: currentSettings.automapShowShrines,
          automapShowWaypoints: currentSettings.automapShowWaypoints,
        },
      })
    this.automapView.setRadarConfig({
      automapShowMonsters: currentSettings.automapShowMonsters,
      automapShowShrines: currentSettings.automapShowShrines,
      automapShowWaypoints: currentSettings.automapShowWaypoints,
    })

    this.predictor = options.predictor ?? new LocalMovementPredictor()
    this.interpolator = options.interpolator ?? new RemoteEntityInterpolator()
    const weatherRng = options.weatherRng ?? new D2Rng((Math.random() * 0x1_0000_0000) >>> 0, 0x5eed)
    this.weather = new WeatherController({
      rng: weatherRng,
      thunder: () => this.audioRuntime.triggerThunder(weatherRng),
    })
    // NOT 1.13c: the weather-override plugin's setting ('off' = vanilla weather).
    this.weather.setOverride(currentSettings.weatherOverride)

    this.audioRuntime = options.audioRuntime ?? createSessionAudioRuntime(this)
    wireSessionAudioAndCollisions(this)
    this.rateLimiter = options.rateLimiter ?? new OutboundRateLimiter()
    this.itemTables = options.itemTables ?? getCanonicalItemDataTables()
    this.packetTap = new InMemoryPacketTap(4000)

    this.hudModel = createAndWireSessionHudModel(this)
    this.commandMapper = createSessionCommandMapper(this, options)
    this.sceneSource = new ClientWorldSceneSource(() => buildSceneSnapshot(this), initialViewport)

    this.defaultHost = options.defaultHost ?? currentSettings.serverHost
    this.defaultBncsPort = options.defaultBncsPort ?? 6112
    this.hasCustomResolver = options.resolver !== undefined
    this.hasCustomFlowFactory = options.flowFactory !== undefined
    this.customWsBridgeBaseUrl = options.wsBridgeBaseUrl
    this.explicitOnlineTransport = options.onlineTransport
    if (options.realmApiBaseUrl !== undefined) {
      const normalized = normalizeExplicitRealmApiBaseUrl(options.realmApiBaseUrl)
      if (normalized === null) {
        throw new Error('OnlineSession: invalid realmApiBaseUrl (expected http:// or https:// without credentials)')
      }
      this.customRealmApiBaseUrl = normalized
    } else {
      this.customRealmApiBaseUrl = undefined
    }
    this.realmFetchFn = options.realmFetchFn
    this.realmWebSocketCtor = options.realmWebSocketCtor
    const wsBase = options.wsBridgeBaseUrl ?? this.resolveWsBridgeBaseUrl(currentSettings.serverHost)
    this.resolverWsBase = wsBase
    this.resolver = options.resolver ?? createWsBridgeResolver(parseWsBridgeUrl(wsBase))
    this.flowFactory = options.flowFactory ?? createD2OnlineFlow
    this.realmFlowFactory = options.realmFlowFactory ?? createRealmOnlineFlow
    this.leaseStorage =
      options.leaseStorage !== undefined ? options.leaseStorage : getDefaultBrowserLeaseStorage()
    this.onSaveCharacterD2sSink = options.onSaveCharacterD2s ?? null
    this.tabId =
      options.tabId ?? `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onUnload = () => {
        this.releaseActiveCharLease()
      }
      window.addEventListener('pagehide', onUnload)
      window.addEventListener('beforeunload', onUnload)
      this.unsubPageUnload = () => {
        window.removeEventListener('pagehide', onUnload)
        window.removeEventListener('beforeunload', onUnload)
      }
    }

    this.unsubSettings = subscribeSessionSettings(this)
  }

  /**
   * True while the hosting RealmServer room is paused (`ctrl_pause` -> `/ws/game` `CONTROL` frame).
   * Freezes world animations (campfire flames, weather, water, entity idle frames) while keeping
   * chat, UI panels, and network ping/leave fully responsive.
   */
  get worldPaused(): boolean {
    return this.worldPausedValue
  }

  /**
   * Explicitly update the client's world pause freeze state (driven automatically by
   * `GameServerAdapter.onControl`, and also callable in tests/harnesses).
   */
  setWorldPaused(paused: boolean): void {
    const next = Boolean(paused)
    if (this.worldPausedValue === next) return
    this.worldPausedValue = next
    if (next) {
      if (this.lastWorldRenderNowMs !== null) {
        this.worldPauseStartMs = this.lastWorldRenderNowMs
      }
      this.predictor.stop()
      this.commandMapper.resetModifiers()
    }
    this.hudModel.syncFromWorld()
  }

  /**
   * Monotonic world render clock in ms that freezes cleanly while `worldPaused === true` and
   * resumes seamlessly from the exact paused millisecond with zero animation phase jump.
   */
  getWorldRenderTimeMs(nowMs: number = performance.now()): number {
    this.lastWorldRenderNowMs = nowMs
    if (this.worldPausedValue) {
      if (this.worldPauseStartMs === null) {
        this.worldPauseStartMs = nowMs
      }
      return this.worldPauseStartMs - this.worldPausedAccumMs
    }
    if (this.worldPauseStartMs !== null) {
      this.worldPausedAccumMs += Math.max(0, nowMs - this.worldPauseStartMs)
      this.worldPauseStartMs = null
    }
    return nowMs - this.worldPausedAccumMs
  }

  // ─── State & Listeners ───────────────────────────────────────

  get phase(): OnlineSessionPhase {
    return this.phaseValue
  }

  get loginHost(): string | null {
    return this.loginHostValue
  }

  get selectedChar(): string | null {
    return this.selectedCharValue
  }

  get disconnectReason(): string | null {
    return this.disconnectReasonValue
  }

  get pingMs(): number {
    return this.gameAdapter ? this.gameAdapter.stats.rttMs || this.pingMsValue : this.pingMsValue
  }

  getSentCommands(): readonly ClientCommand[] {
    return this.outboundCommandsLog
  }

  getSentBncsChatCommands(): readonly string[] {
    return this.outboundBncsChatLog
  }

  isSinglePlayerSession(): boolean {
    return this.localCharacterContext !== null && this.flow === null && this.gameAdapter !== null
  }

  getSnapshot(): OnlineSessionLobbySnapshot {
    return {
      phase: this.phaseValue,
      flowState: this.flow?.state ?? 'idle',
      username: this.usernameValue,
      selectedRealm: this.selectedRealmValue,
      realms: this.realmsValue,
      characters: this.charactersValue,
      selectedChar: this.selectedCharValue,
      games: this.gamesValue,
      activeGameName: this.activeGameNameValue,
      disconnectReason: this.disconnectReasonValue,
      pingMs: this.pingMs,
      isSinglePlayer:
        this.localCharacterContext !== null && this.flow === null && this.gameAdapter !== null,
    }
  }

  /**
   * Single-Player-only authoritative ground item spawn. Refuses unconditionally in any online
   * Battle.net/D2GS session or outside a live Single Player game.
   */
  spawnSinglePlayerGroundItem(item: Partial<ItemData> & { readonly code: string }): ItemData {
    const snap = this.getSnapshot()
    if (snap.phase !== 'ingame' || !snap.isSinglePlayer || !this.gameAdapter?.spawnGroundItem) {
      throw new Error(
        'spawnSinglePlayerGroundItem is only available during an active Single Player game',
      )
    }
    return this.gameAdapter.spawnGroundItem(item)
  }

  /**
   * Async Single-Player-only authoritative ground item spawn. Resolves with the actual spawned
   * `ItemData` from a worker-backed adapter (or delegates synchronously for in-thread adapters).
   */
  async spawnSinglePlayerGroundItemAsync(
    item: Partial<ItemData> & { readonly code: string },
  ): Promise<ItemData> {
    const snap = this.getSnapshot()
    if (
      snap.phase !== 'ingame' ||
      !snap.isSinglePlayer ||
      (!this.gameAdapter?.spawnGroundItemAsync && !this.gameAdapter?.spawnGroundItem)
    ) {
      throw new Error(
        'spawnSinglePlayerGroundItem is only available during an active Single Player game',
      )
    }
    if (this.gameAdapter.spawnGroundItemAsync) {
      return await this.gameAdapter.spawnGroundItemAsync(item)
    }
    return this.gameAdapter.spawnGroundItem!(item)
  }

  /**
   * Single-Player-only live `.d2s` export. Serializes the active local player's authoritative
   * in-game state without leaving the game. Refuses unconditionally in any online Battle.net/D2GS
   * session or outside an active Single Player game.
   */
  exportSinglePlayerD2s(): Uint8Array {
    const snap = this.getSnapshot()
    if (snap.phase !== 'ingame' || !snap.isSinglePlayer || !this.gameAdapter?.exportD2s) {
      throw new Error('exportSinglePlayerD2s is only available during an active Single Player game')
    }
    return new Uint8Array(this.gameAdapter.exportD2s())
  }

  /**
   * Async Single-Player-only live `.d2s` export. Awaits an exact frame-synchronous snapshot from a
   * worker-backed adapter when available, avoiding stale cached periodic autosaves.
   */
  async exportSinglePlayerD2sAsync(): Promise<Uint8Array> {
    const snap = this.getSnapshot()
    if (
      snap.phase !== 'ingame' ||
      !snap.isSinglePlayer ||
      (!this.gameAdapter?.exportD2sAsync && !this.gameAdapter?.exportD2s)
    ) {
      throw new Error('exportSinglePlayerD2s is only available during an active Single Player game')
    }
    if (this.gameAdapter.exportD2sAsync) {
      return new Uint8Array(await this.gameAdapter.exportD2sAsync())
    }
    return new Uint8Array(this.gameAdapter.exportD2s!())
  }

  onStateChange(cb: (snapshot: OnlineSessionLobbySnapshot) => void): () => void {
    this.stateListeners.add(cb)
    return () => {
      this.stateListeners.delete(cb)
    }
  }

  onServerEvent(cb: (ev: ServerEvent) => void): () => void {
    this.eventListeners.add(cb)
    return () => {
      this.eventListeners.delete(cb)
    }
  }

  onChatMessage(cb: (entry: ChatLogEntry) => void): () => void {
    this.chatListeners.add(cb)
    return () => {
      this.chatListeners.delete(cb)
    }
  }

  onDisconnect(cb: (reason: string) => void): () => void {
    this.disconnectListeners.add(cb)
    return () => {
      this.disconnectListeners.delete(cb)
    }
  }

  /**
   * Fires once per session lifecycle when the Battle.net session ends: a BNCS/MCP/D2GS connection
   * closed or errored, a request timed out, a command was issued without its connection, or the
   * client ended the session itself (`disconnect`). All connections are already disposed when this
   * fires; the UI returns to the login screen with `ev.reason`.
   */
  onSessionLost(cb: (ev: OnlineSessionLostEvent) => void): () => void {
    this.sessionLostListeners.add(cb)
    return () => {
      this.sessionLostListeners.delete(cb)
    }
  }

  /** The loss that ended the current session lifecycle, or `null`. */
  get sessionLost(): OnlineSessionLostEvent | null {
    return this.sessionLostValue?.event ?? null
  }

  /**
   * Fires when D2GS drops in-game while BNCS/MCP remain alive (`D2Client.dll 0x6FAF3550`),
   * prompting the frontend to display the 600-frame black-screen disconnect message before lobby return.
   */
  onGameDisconnectError(cb: (ev: GameDisconnectErrorEvent) => void): () => void {
    this.gameDisconnectErrorListeners.add(cb)
    return () => {
      this.gameDisconnectErrorListeners.delete(cb)
    }
  }

  /** Active post-game disconnect error (`[0x6FBCC3D0] != 0`), or `null`. */
  get disconnectError(): GameDisconnectErrorEvent | null {
    return this.activeDisconnectErrorValue
  }

  /** Clears the active disconnect error once the 600-frame overlay completes (`0x6FAF3A54`). */
  clearDisconnectError(): void {
    this.activeDisconnectErrorValue = null
    if (this.phaseValue === 'lobby' || this.phaseValue === 'idle') {
      this.disconnectReasonValue = null
    }
  }

  // ─── Online Flow Lifecycle (BNCS -> MCP -> D2GS) ─────────────

  /**
   * Connect to BNCS, authenticate account, and select Realm (MCP) to list characters.
   */
  async login(params: OnlineSessionLoginParams): Promise<{
    readonly realms: readonly RealmSummary[]
    readonly characters: readonly CharSummary[]
  }> {
    return await this.establishSession(params, false)
  }

  /**
   * Create a new Battle.net account on BNCS, log in, and enter the realm character screen.
   */
  async createAccountAndLogin(params: OnlineSessionLoginParams): Promise<{
    readonly realms: readonly RealmSummary[]
    readonly characters: readonly CharSummary[]
  }> {
    return await this.establishSession(params, true)
  }

  /**
   * Connect to BNCS, optionally create a new account (`createNewAccount: true`), authenticate, and enter the realm character screen.
   */
  async connectAndAuthenticate(
    params: OnlineSessionLoginParams & { readonly createNewAccount?: boolean | undefined },
  ): Promise<{
    readonly realms: readonly RealmSummary[]
    readonly characters: readonly CharSummary[]
  }> {
    return await this.establishSession(params, Boolean(params.createNewAccount))
  }

  async refreshCharacters(): Promise<readonly CharSummary[]> {
    return await this.lobbyOp('refreshCharacters', 'mcp', async (flow) => {
      this.mcpLoggedInChar = null
      const chars = await flow.listCharacters()
      this.charactersValue = chars
      this.emitState()
      return chars
    })
  }

  async createCharacter(spec: CharCreateSpec): Promise<readonly CharSummary[]> {
    this.mcpLoggedInChar = null
    await this.lobbyOp('createCharacter', 'mcp', (flow) => flow.createCharacter(spec))
    this.selectedCharValue = spec.name
    return await this.refreshCharacters()
  }

  async deleteCharacter(name: string): Promise<readonly CharSummary[]> {
    this.mcpLoggedInChar = null
    await this.lobbyOp('deleteCharacter', 'mcp', (flow) => flow.deleteCharacter(name))
    if (this.selectedCharValue === name) {
      this.selectedCharValue = null
    }
    return await this.refreshCharacters()
  }

  async convertCharacterToExpansion(name: string): Promise<readonly CharSummary[]> {
    this.mcpLoggedInChar = null
    await this.lobbyOp('convertCharacterToExpansion', 'mcp', (flow) => flow.upgradeCharacter(name))
    return await this.refreshCharacters()
  }

  private async establishSession(
    params: OnlineSessionLoginParams,
    createAccount: boolean,
  ): Promise<{ readonly realms: readonly RealmSummary[]; readonly characters: readonly CharSummary[] }> {
    return await establishSession(this, params, createAccount)
  }

  /** @internal */ restoreWhisperTargetsToWorld(): void { restoreWhisperTargetsToWorld(this) }
  /** @internal */ async enterLobbyChat(flow: D2OnlineFlow): Promise<void> { await enterLobbyChat(this, flow) }

  async selectCharacter(name: string): Promise<void> {
    await selectSessionCharacter(this, name)
  }

  leaveLobbyChat(): void {
    const flow = this.flow
    if (flow && typeof flow.leaveChat === 'function') {
      void flow.leaveChat().catch(() => {})
    }
  }

  async sendLobbyChat(text: string): Promise<void> {
    await sendSessionLobbyChat(this, text)
  }

  sendBncsChatCommand(command: string): boolean {
    return sendSessionBncsChatCommand(this, command)
  }

  handleBncsChatEvent(ev: BncsChatEventFormatInput, nowMs = performance.now()): ChatLogEntry | null {
    return handleSessionBncsChatEvent(this, ev, nowMs)
  }

  async listGames(
    filter = '',
    options?: {
      readonly flags?: number | undefined
      readonly onGame?: ((game: GameListEntry, games: readonly GameListEntry[]) => void) | undefined
    },
  ): Promise<readonly GameListEntry[]> {
    return await listSessionGames(this, filter, options)
  }

  async getGameInfo(name: string): Promise<GameInfoDetail> {
    return await getSessionGameInfo(this, name)
  }

  async enterGame(
    request:
      | { readonly mode: 'create'; readonly spec: GameCreateSpec }
      | { readonly mode: 'join'; readonly name: string; readonly password?: string | undefined },
  ): Promise<GameServerAdapter> {
    return await enterSessionGame(this, request)
  }

  attachGameServer(adapter: GameServerAdapter, options?: AttachGameServerOptions): void {
    attachSessionGameServer(this, adapter, options)
  }

  /** @internal */ resetForGameInit(): void { resetSessionForGameInit(this) }

  takeGameCompletion(): GameCompletion113c | null {
    const completion = this.pendingGameCompletionValue
    this.pendingGameCompletionValue = null
    return completion
  }

  /** @internal */ completeGame(): void { completeSessionGame(this) }
  /** @internal */ seedClassicEndgameFlagsFromSelectedChar(): void { seedClassicEndgameFlagsFromSelectedChar(this) }
  onClassicEndgameTriggered(): void { onSessionClassicEndgameTriggered(this) }
  onCompletedSaveD2s(bytes: Uint8Array, flagsWord: number): void { onSessionCompletedSaveD2s(this, bytes, flagsWord) }
  /** @internal */ prepareClassicEndgameCompletionOnLeave(): (() => void) | undefined { return prepareClassicEndgameCompletionOnLeave(this) }

  async leaveGame(afterGameClosed?: () => void): Promise<void> {
    await leaveSessionGame(this, afterGameClosed)
  }

  /** @internal */ clearActiveGameWorldState(): void { clearActiveGameWorldState(this) }

  async disconnect(reason = 'Disconnected by user'): Promise<void> {
    this.handleSessionLost({ session: 'client', cause: 'local', technical: reason, reason })
    await this.pendingFlowClose
  }

  /** @internal */ async lobbyOp<T>(
    op: string,
    required: 'bncs' | 'mcp',
    fn: (flow: D2OnlineFlow) => Promise<T>,
  ): Promise<T> {
    return await runSessionLobbyOp(this, op, required, fn)
  }

  /** @internal */ sessionLostFor(flow: D2OnlineFlow): SessionLostErrorLike | null { return sessionLostFor(this, flow) }

  /** @internal */ handleSessionLost(input: {
    readonly session: OnlineSessionLostSource
    readonly cause: OnlineSessionLostCause
    readonly technical: string
    readonly reason?: string | undefined
  }): SessionLostErrorLike {
    return handleSessionLost(this, input)
  }

  // ─── Local Player Server Position & Level Navigation (D2Client 1.13c) ───

  /** @internal */ cachedCollisionViewAreaId = -1
  /** @internal */ cachedCollisionViewSubX = Number.NaN
  /** @internal */ cachedCollisionViewSubY = Number.NaN
  /** @internal */ cachedCollisionRevealedAreas: readonly number[] | null = null
  /** @internal */ cachedCollisionView: LevelView | null = null
  /** @internal */ prefetchedGateForAreaId = -1
  /** @internal */ lastSyncedAreaId = 0

  /** @internal */ verifyLocalPlayerPosition(x: number, y: number, source: ServerPositionSource): void { verifyLocalPlayerPosition(this, x, y, source) }
  /** @internal */ isSubTileBlockedInView(activeView: LevelView, subX: number, subY: number): boolean { return isSubTileBlockedInView(activeView, subX, subY) }
  /** @internal */ isSubTileMissileBlockedInView(activeView: LevelView, subX: number, subY: number, collideType = 3): boolean { return isSubTileMissileBlockedInView(activeView, subX, subY, collideType) }
  /** @internal */ isSubTileCollisionMaskBlockedInView(activeView: LevelView, subX: number, subY: number, maskBits: number): boolean { return isSubTileCollisionMaskBlockedInView(activeView, subX, subY, maskBits) }
  /** @internal */ prefetchGateNeighbourLevels(view: LevelView): void { prefetchGateNeighbourLevels(this, view) }
  /** @internal */ resolveNeighbourLevelViews(primaryView: LevelView | null | undefined): readonly LevelView[] { return resolveNeighbourLevelViews(this, primaryView) }
  /** @internal */ applyViewRetention(primaryView: LevelView, neighbours: readonly LevelView[]): void { applyViewRetention(this, primaryView, neighbours) }
  /** @internal */ resolveCollisionLevelView(): LevelView | null | undefined { return resolveCollisionLevelView(this) }
  /** @internal */ getCandidateAreaIds(): number[] { return getCandidateAreaIds(this) }
  /** @internal */ pruneMissingInterpolatorEntities(): void { pruneMissingInterpolatorEntities(this) }
  /** @internal */ resolveReassignWeatherArg(ev: Extract<ServerEvent, { type: 'UnitReassign' }>): 0 | 1 | null { return resolveReassignWeatherArg(this, ev) }
  /** @internal */ unitKnownByRawType(rawUnitType: number, id: number): boolean { return unitKnownByRawType(this, rawUnitType, id) }
  /** @internal */ syncActiveAreaFromPlayerPosition(options?: { readonly emitHudSync?: boolean }): LevelView | null { return syncActiveAreaFromPlayerPosition(this, options) }
  /** @internal */ resolveSceneAmbient(levelView: LevelView, playerSubX: number, playerSubY: number): SceneAmbientState { return resolveSceneAmbient(this, levelView, playerSubX, playerSubY) }
  /** @internal */ runStateSetFunctions(ev: Extract<ServerEvent, { type: 'StateSet' }>): void { runStateSetFunctions(this, ev) }
  /** @internal */ resolveUnitRoomLevelId(ref: { readonly unitType: UnitType; readonly id: number }): number | null { return resolveUnitRoomLevelId(this, ref) }
  /** @internal */ findStoneAlphaNearLocalPlayer(): { readonly x: number; readonly y: number } | null { return findStoneAlphaNearLocalPlayer(this) }
  /** @internal */ startNihlathakShowIfNear(): void { startNihlathakShowIfNear(this) }
  /** @internal */ findObjectNearLocalPlayer(classId: number): ClientUnit | null { return findObjectNearLocalPlayer(this, classId) }
  /** @internal */ findObjectNearSubTile(px: number, py: number, classId: number): ClientUnit | null { return findObjectNearSubTile(this, px, py, classId) }
  /** @internal */ spawnHoradricStaffIfOrificeNear(): void { spawnHoradricStaffIfOrificeNear(this) }
  /** @internal */ spawnHellforgeShowIfForgeNear(): void { spawnHellforgeShowIfForgeNear(this) }
  /** @internal */ spawnTaintedSunShowIfAltarNear(): void { spawnTaintedSunShowIfAltarNear(this) }
  /** @internal */ spawnAnyaRescueShowIfAnyaNear(): void { spawnAnyaRescueShowIfAnyaNear(this) }
  /** @internal */ spawnDiabloAppearsIfInChaosSanctuary(): void { spawnDiabloAppearsIfInChaosSanctuary(this) }
  /** @internal */ isLocalPlayerInTown(): boolean | null { return isLocalPlayerInTown(this) }
  /** @internal */ isSubTileInTown(subX: number, subY: number): boolean { return isSubTileInTown(this, subX, subY) }

  // ─── Outbound ClientCommand Dispatch ─────────────────────────

  /**
   * Dispatch a `ClientCommand` through `OutboundRateLimiter` (used by `HudModel` and direct API callers).
   */
  dispatchCommand(cmd: SessionCommandInput, nowMs = performance.now()): boolean {
    return dispatchSessionCommand(this, cmd, nowMs)
  }

  /**
   * Alias for `dispatchCommand` used by input/HUD callers.
   */
  sendCommand(cmd: SessionCommandInput, nowMs = performance.now()): boolean {
    return this.dispatchCommand(cmd, nowMs)
  }

  /** Recent in-game chat input lines for `ArrowUp` / `ArrowDown` recall (max 32). */
  readonly chatInputHistory: string[] = []
  chatInputHistoryIndex = 0
  /** @internal */ lastResyncNetworkAtMs = -Infinity

  refreshDisplayAndResync(nowMs: number = performance.now()): { readonly sentNetworkResync: boolean } {
    return refreshSessionDisplayAndResync(this, nowMs)
  }

  /**
   * In-memory `/players N` (`1..8`) setting persisted across local games within the current session
   * (`null` when the player has not set `/players N` in this session; resets to default on page reload).
   * Preserved dormant across flow-backed / non-local sessions (`D2Client.dll 0x6FB20A4B..0x6FB20AA7`,
   * `D2Game.dll 0x6FD31C1C`) and never read, written, or sent when `gameType` is outside `{0, 1, 6, 8}`.
   */
  persistedPlayersCount: number | null = null
  appliedPersistedPlayersForGame = false

  /**
   * Navigate the in-game chat input history (`ArrowUp` / `ArrowDown`).
   */
  navigateChatInputHistory(direction: 'up' | 'down'): string {
    return navigateSessionChatInputHistory(this, direction)
  }

  /**
   * Parse and execute an in-game chat input line (`Enter` key bar).
   */
  submitChatInput(rawInput: string, nowMs = performance.now()): boolean {
    return submitSessionChatInput(this, rawInput, nowMs)
  }

  /**
   * Casts the active left or right skill at world sub-tile `(x, y)`.
   */
  useSkillAt(x: number, y: number, hand: 'left' | 'right' = 'right'): boolean {
    const cmd: ClientCommand = { type: 'SkillAt', hand, at: { x: Math.round(x), y: Math.round(y) }, hold: false }
    this.world.noteOutgoingCommand(cmd)
    return this.dispatchCommand(cmd)
  }

  /**
   * Casts the active left or right skill on target unit `(unitKind, unitId)`.
   */
  useSkillOn(unitKind: UnitType, unitId: number, hand: 'left' | 'right' = 'right', shift = false): boolean {
    const cmd: ClientCommand = { type: 'SkillOn', hand, target: { unitType: unitKind, id: unitId }, shift, hold: false }
    const px = this.predictor.x
    const py = this.predictor.y
    const selfX = px !== 0 || py !== 0 ? px : undefined
    const selfY = px !== 0 || py !== 0 ? py : undefined
    this.world.noteOutgoingCommand(cmd, undefined, selfX, selfY)
    return this.dispatchCommand(cmd)
  }

  /**
   * Attacks target unit `(unitKind, unitId)` using the active left-hand skill.
   */
  attackUnit(unitKind: UnitType, unitId: number, shift = false): boolean {
    return this.useSkillOn(unitKind, unitId, 'left', shift)
  }

  /** @internal */ forwardCommandToAdapter(cmd: ClientCommand, nowMs?: number): void {
    if (cmd.type === 'LeaveGame') {
      // D2Client 0x6faf2850: C2S 0x69 LeaveGame is the client's own exit. Route it through `leaveGame`
      // (which sends 0x69 via `leaveToLobby` online / saves and closes the local game) so the adapter
      // closing afterwards is the intentional leave, never an unexpected D2GS loss.
      void this.leaveGame()
      return
    }
    forwardSessionCommandToAdapter(this, cmd, nowMs)
  }

  // ─── Authoritative ServerEvent Ingestion ─────────────────────

  /**
   * Decode a raw D2GS S2C packet byte buffer and ingest the resulting `ServerEvent`.
   */
  handleS2cPacket(rawBytes: Uint8Array): ServerEvent {
    const ev = decodeCapturedGameS2cPacket(rawBytes, this.itemTables)
    this.handleServerEvent(ev)
    return ev
  }

  /** Begin coalescing per-packet HUD syncs until the matching `endHudSyncBatch()` call. */
  beginHudSyncBatch(): void {
    this.hudModel.beginSyncBatch()
  }

  /** End a HUD sync batch and flush accumulated area + HUD changes once at the outermost boundary. */
  endHudSyncBatch(): void {
    if (this.pendingAreaSync && this.hudModel.batchDepth === 1) {
      const prevArea = this.lastSyncedAreaId > 0 ? this.lastSyncedAreaId : this.world.areaId
      this.pendingAreaSync = false
      this.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
      if (this.world.areaId !== prevArea) {
        this.hudModel.markDirty(HUD_DIRTY_FULL)
      }
    }
    this.hudModel.endSyncBatch()
  }

  /** Immediately flush any pending deferred area and HUD sync. */
  flushPendingHudSync(): void {
    if (this.pendingAreaSync) {
      const prevArea = this.lastSyncedAreaId > 0 ? this.lastSyncedAreaId : this.world.areaId
      this.pendingAreaSync = false
      this.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
      if (this.world.areaId !== prevArea) {
        this.hudModel.markDirty(HUD_DIRTY_FULL)
      }
    }
    this.hudModel.flushPendingHudSync()
  }

  /**
   * Process an authoritative `ServerEvent` across `ClientWorld`, `MapService`, `AutomapView`,
   * `LocalMovementPredictor`, `RemoteEntityInterpolator`, and `HudModel`.
   */
  handleServerEvent(rawEv: ServerEvent): void {
    handleServerEvent(this, rawEv)
  }

  /** @internal */ syncAudioSkillPacks(): void { syncAudioSkillPacks(this) }
  /** @internal */ drainWorldSoundRequests(): void { drainWorldSoundRequests(this) }

  // ─── Frame Tick & Render State ───────────────────────────────

  /** @internal */ resolveTargetUnitWorldPos(unitType: UnitType, unitId: number): { readonly x: number; readonly y: number } | null {
    return resolveTargetUnitWorldPos(this, unitType, unitId)
  }

  /**
   * Alias for `tick(dtMs, nowMs)` for frame-step callers.
   */
  stepFrame(dtMs = 40, nowMs = performance.now()): void {
    this.tick(dtMs, nowMs)
  }

  /**
   * Step the session by `dtMs` milliseconds.
   *
   * An in-process game server (Single Player `LocalLoopbackAdapter`) is stepped first, from this one
   * 25 Hz `LogicClock` tick line: the adapter accumulates `dtMs` into whole 40 ms server frames and runs
   * only its pause frame while the local game is paused (`GameInstance.isPaused`). Remote adapters
   * (D2GS) have no `tick`.
   */
  tick(dtMs = 40, nowMs = performance.now()): void {
    const adapter = this.gameAdapter
    if (adapter && adapter.state !== 'closed' && typeof adapter.tick === 'function') {
      this.beginHudSyncBatch()
      try {
        adapter.tick(dtMs)
      } finally {
        this.endHudSyncBatch()
      }
    }
    tickSessionFrame(this, dtMs, nowMs)
    this.flushPendingHudSync()
    const entityUpdateReqs = this.world.drainEntityUpdateRequests()
    if (
      entityUpdateReqs.length > 0 &&
      this.phaseValue === 'ingame' &&
      this.gameAdapter !== null
    ) {
      for (const req of entityUpdateReqs) {
        this.dispatchCommand(
          { type: 'RequestEntityUpdate', unitType: req.unitType, unitId: req.id },
          nowMs,
        )
      }
    }
  }

  /** @internal */ enforceActiveInteractionRange113c(): void { enforceActiveInteractionRange113c(this) }

  /**
   * Build `RenderableUnitInput[]` from `ClientWorld` + `LocalMovementPredictor` + `RemoteEntityInterpolator`.
   */
  buildRenderableUnits(nowMs?: number): RenderableUnitInput[] {
    return buildRenderableUnits(this, nowMs)
  }

  // ─── Deterministic `.d2cap` Capture Replay (F20) ─────────────

  /**
   * Load a `.d2cap` JSONL capture into the session replay queue and transition to `'replay'` phase.
   */
  loadD2CapReplay(jsonlText: string): number {
    return loadSessionD2CapReplay(this, jsonlText)
  }

  /**
   * Step 1 packet from the loaded `.d2cap` capture, decoding `game` `s2c` packets into `ServerEvent`s.
   */
  stepD2CapReplay(): ReplayedD2CapFrame | null {
    return stepSessionD2CapReplay(this)
  }

  /**
   * Replay all remaining records in the loaded `.d2cap` capture synchronously.
   */
  replayAllD2Cap(): number {
    return replayAllSessionD2Cap(this)
  }

  /** @internal */ extractEventsFromReplayRecord(
    conn: ReplayedD2CapFrame['conn'],
    dir: ReplayedD2CapFrame['dir'],
    rawBytes: Uint8Array,
    record: ReplayedD2CapFrame['record'],
  ): readonly ServerEvent[] {
    return extractSessionEventsFromReplayRecord(this, conn, dir, rawBytes, record)
  }

  resolveOnlineTransport(
    params?: Pick<OnlineSessionLoginParams, 'onlineTransport' | 'realmApiBaseUrl' | 'wsBridgeBaseUrl'>,
  ): OnlineTransportMode {
    return resolveSessionOnlineTransport(this, params)
  }

  resolveRealmApiUrl(serverHost?: string): string {
    return resolveSessionRealmApiUrl(this, serverHost)
  }

  resolveWsBridgeBaseUrl(serverHost?: string): string {
    return resolveSessionWsBridgeBaseUrl(serverHost)
  }

  /** @internal */ handleGameDisconnectError(input: {
    readonly errorCode: number
    readonly cause: OnlineSessionLostCause
    readonly technical: string
  }): GameDisconnectErrorEvent | null {
    return handleGameDisconnectError(this, input)
  }

  /** @internal */ handleUnexpectedDisconnect(
    reason: string,
    cause: Extract<OnlineSessionLostCause, 'error' | 'closed'> = 'error',
    useTbl = false,
    errorCode?: number,
  ): void {
    handleUnexpectedDisconnect(this, reason, cause, useTbl, errorCode)
  }

  /** @internal */ detachGameServerListeners(): void { detachGameServerListeners(this) }
  /** @internal */ async closeFlowQuietly(): Promise<void> { await closeFlowQuietly(this) }
  /** @internal */ acquireOrRefreshActiveCharLease(gameName: string): void { acquireOrRefreshActiveCharLease(this, gameName) }
  /** @internal */ releaseActiveCharLease(): void { releaseActiveCharLease(this) }
  /** @internal */ setPhase(next: OnlineSessionPhase): void { setSessionPhase(this, next) }

  /** @internal */ emitState(): void {
    const snap = this.getSnapshot()
    for (const listener of this.stateListeners) {
      listener(snap)
    }
  }

  destroy(): void {
    destroySession(this)
  }
}
