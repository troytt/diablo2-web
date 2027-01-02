/**
 * Shared leaf types and host contracts for `OnlineSession` and its companion modules
 * (`src/client/session/session-context.ts`).
 *
 * Strict leaf contract: type-only imports only; never imports `online-session.ts` or any
 * `session-*.ts` companion module so the `session/` import graph stays acyclic.
 * Strict import boundary: imports only from `src/netproto/index.ts` (never `bncs/mcp/d2gs/crypto`).
 */

import type {
  CharSummary,
  ClientCommand,
  D2CapRecord,
  D2OnlineConfig,
  D2OnlineFlow,
  D2OnlineSessionKind,
  D2OnlineSessionLostCause,
  D2OnlineState,
  D2gsS2cFramer,
  EndpointResolver,
  GameListEntry,
  GameServerAdapter,
  InMemoryPacketTap,
  ItemDataTables,
  PacketConn,
  PacketDirection,
  RealmFetchFn,
  RealmOnlineFlowConfig,
  RealmSummary,
  RealmWebSocketCtor,
  ServerEvent,
  UnitType,
} from '../../netproto/index.ts'
import type { BncsChatEventFormatInput } from '../../common/chat/chat-113c.ts'
import type { ItemData } from '../../common/items/item-bridge.ts'
import type {
  LocalMovementPredictor,
  ServerPositionSource,
} from '../../common/path/movement-predictor.ts'
import type { D2Rng } from '../../common/rng/d2-rng.ts'
import type { resolveCharacterAppearance } from '../../common/units/char-appearance.ts'
import type { Environment } from '../../common/world/environment.ts'
import type { AudioRuntime113c } from '../audio/audio-runtime-113c.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import type { CameraLike, CommandMapper } from '../input/command-mapper.ts'
import type { LogicClock } from '../loop/logic-clock.ts'
import type { LevelView } from '../map/level-view.ts'
import type { MapService } from '../map/map-service.ts'
import type { RemoteEntityInterpolator } from '../motion/interpolate.ts'
import type { OnlineTransportMode } from '../settings/client-settings.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { HudModel } from '../ui-model/hud-model.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import type { ClientWorldSceneSource, SceneAmbientState } from '../view/scene-source.ts'
import type { RenderableUnitInput } from '../view/unit-drawables.ts'
import type { WeatherController } from '../weather/weather-controller.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import type { ChatLogEntry, ClientWorld } from '../world/client-world.ts'
import type { EnvEffectController } from '../world/env-effect.ts'
import type { QuestFxLight } from '../world/quest-fx-light.ts'
import type { ActiveCharLeaseStorage } from './active-char-lock.ts'
import type { C2sIdenticalPacketDedupe113c } from './c2s-identical-dedupe-113c.ts'
import type { GameCompletion113c } from './game-completion-113c.ts'
import type { OutboundRateLimiter } from './rate-limiter.ts'

export type OnlineSessionPhase =
  | 'idle'
  | 'connecting'
  | 'lobby'
  | 'entering-game'
  | 'ingame'
  | 'replay'
  | 'disconnected'
  | 'error'

export type OnlineSessionLostCause = D2OnlineSessionLostCause | 'local'

export type SessionCommandInput = ClientCommand | Readonly<Record<string, unknown>>

export interface ReplayedD2CapFrame {
  readonly seq: number
  readonly timestampMs: number
  readonly conn: PacketConn
  readonly dir: PacketDirection
  readonly opcode: number
  readonly raw: Uint8Array
  readonly record: D2CapRecord
}

export interface SelfAppearanceCacheEntry {
  revision: number
  weaponSet: 0 | 1
  helm: ItemData | undefined
  armor: ItemData | undefined
  weapon1: ItemData | undefined
  weapon2: ItemData | undefined
  hasHolyShield: boolean
  appearance: ReturnType<typeof resolveCharacterAppearance>
  key: string
  meshPaperdoll?: string | undefined
}

export interface SessionReplayHost {
  readonly replayS2cFramer: D2gsS2cFramer
  replayQueue: D2CapRecord[]
  replayCursor: number
  replaySeq: number
  disconnectReasonValue: string | null
  readonly audioRuntime: AudioRuntime113c
  readonly packetTap: InMemoryPacketTap
  readonly itemTables: ItemDataTables
  readonly world?: Pick<ClientWorld, 'noteOutgoingCommand'> | undefined
  setPhase(next: OnlineSessionPhase): void
  handleServerEvent(rawEv: ServerEvent): void
  stepD2CapReplay(): ReplayedD2CapFrame | null
  extractEventsFromReplayRecord(
    conn: ReplayedD2CapFrame['conn'],
    dir: ReplayedD2CapFrame['dir'],
    rawBytes: Uint8Array,
    record: ReplayedD2CapFrame['record'],
  ): readonly ServerEvent[]
}

export interface SessionLevelNavigationHost {
  readonly world: ClientWorld
  readonly hudManager: HudManager
  readonly hudModel: HudModel
  readonly mapService: MapService | null
  readonly automapView: AutomapView
  readonly minimap?: Minimap | null | undefined
  readonly predictor: LocalMovementPredictor
  readonly interpolator: RemoteEntityInterpolator
  readonly audioRuntime: AudioRuntime113c
  readonly commandMapper?: { readonly assists?: { cancelPending?(): void } } | undefined
  readonly pingMs: number
  readonly tickCounter?: number | undefined
  levelView?: LevelView | null | undefined
  phaseValue: OnlineSessionPhase
  environmentValue: Environment
  readonly questFx: QuestFxLight
  readonly knownAreaIds: Set<number>
  viewRetentionPrimaryAreaId: number
  viewRetentionStableSinceMs: number
  viewRetentionSignature: string | null
  cachedCollisionViewAreaId: number
  cachedCollisionViewSubX: number
  cachedCollisionViewSubY: number
  cachedCollisionRevealedAreas: readonly number[] | null
  cachedCollisionView: LevelView | null
  prefetchedGateForAreaId: number
  lastSyncedAreaId: number
  forwardCommandToAdapter(cmd: ClientCommand, nowMs?: number): void
  isLocalPlayerInTown(): boolean | null
  resolveCollisionLevelView(): LevelView | null | undefined
  isSubTileBlockedInView(activeView: LevelView, subX: number, subY: number): boolean
  isSubTileMissileBlockedInView(
    activeView: LevelView,
    subX: number,
    subY: number,
    collideType?: number,
  ): boolean
  isSubTileCollisionMaskBlockedInView?(
    activeView: LevelView,
    subX: number,
    subY: number,
    maskBits: number,
  ): boolean
  getCandidateAreaIds(): number[]
  applyViewRetention(primaryView: LevelView, neighbours: readonly LevelView[]): void
  pruneMissingInterpolatorEntities(): void
  prefetchGateNeighbourLevels(view: LevelView): void
  resolveUnitRoomLevelId(ref: { readonly unitType: UnitType; readonly id: number }): number | null
  findObjectNearLocalPlayer(classId: number): ClientUnit | null
  findObjectNearSubTile(px: number, py: number, classId: number): ClientUnit | null
}

export interface SessionEventProcessorHost {
  readonly world: ClientWorld
  readonly hudManager: HudManager
  readonly hudModel: HudModel
  readonly camera: CameraLike
  readonly mapService: MapService | null
  readonly automapView: AutomapView
  readonly minimap?: Minimap | null | undefined
  readonly predictor: LocalMovementPredictor
  readonly interpolator: RemoteEntityInterpolator
  readonly rateLimiter: OutboundRateLimiter
  readonly commandMapper: CommandMapper
  readonly logicClock: LogicClock
  readonly weather: WeatherController
  readonly worldPaused?: boolean | undefined
  readonly audioRuntime: AudioRuntime113c
  levelView?: LevelView | null | undefined
  phaseValue: OnlineSessionPhase
  environmentValue: Environment
  clientActLoaded: boolean
  pendingAreaSync?: boolean | undefined
  /**
   * Pending pre-assign `S2C 0x0B` received while `world.loading === true` before the matching `0x59`
   * (bridges local `D2gsKernelBridge113c` emitting `0x0B` ahead of `0x59` while keeping `ClientWorld.apply(0x0B)`
   * strictly loyal to `D2Client.dll 0x6fb5d6e0`).
   */
  pendingPreAssignHandshake?: Extract<ServerEvent, { type: 'UnitAssign' }> | null | undefined
  readonly envEffects: EnvEffectController
  readonly questFx: QuestFxLight
  readonly knownAreaIds: Set<number>
  prefetchedGateForAreaId: number
  lastSyncedAreaId: number
  pingMsValue: number
  readonly flow?: D2OnlineFlow | null | undefined
  gameAdapter: GameServerAdapter | null
  readonly outboundCommandsLog: ClientCommand[]
  readonly c2sDedupe: C2sIdenticalPacketDedupe113c
  readonly chatInputHistory: string[]
  chatInputHistoryIndex: number
  persistedPlayersCount: number | null
  appliedPersistedPlayersForGame: boolean
  readonly eventListeners: Set<(ev: ServerEvent) => void>
  readonly chatListeners: Set<(entry: ChatLogEntry) => void>
  setPhase(next: OnlineSessionPhase): void
  dispatchCommand(cmd: SessionCommandInput, nowMs?: number): boolean
  sendCommand(cmd: SessionCommandInput, nowMs?: number): boolean
  sendBncsChatCommand(command: string): boolean
  forwardCommandToAdapter(cmd: ClientCommand, nowMs?: number): void
  completeGame(): void
  leaveGame?(afterGameClosed?: () => void): Promise<void> | void
  handleUnexpectedDisconnect(
    reason: string,
    cause?: Extract<OnlineSessionLostCause, 'error' | 'closed'>,
    useTbl?: boolean,
    errorCode?: number,
  ): void
  verifyLocalPlayerPosition(x: number, y: number, source: ServerPositionSource): void
  prefetchGateNeighbourLevels(view: LevelView): void
  pruneMissingInterpolatorEntities(): void
  resolveReassignWeatherArg(ev: Extract<ServerEvent, { type: 'UnitReassign' }>): 0 | 1 | null
  unitKnownByRawType(rawUnitType: number, id: number): boolean
  syncActiveAreaFromPlayerPosition(options?: { readonly emitHudSync?: boolean }): LevelView | null
  runStateSetFunctions(ev: Extract<ServerEvent, { type: 'StateSet' }>): void
  findStoneAlphaNearLocalPlayer(): { readonly x: number; readonly y: number } | null
  spawnHoradricStaffIfOrificeNear(): void
  spawnHellforgeShowIfForgeNear(): void
  spawnTaintedSunShowIfAltarNear(): void
  spawnAnyaRescueShowIfAnyaNear(): void
  startNihlathakShowIfNear(): void
  spawnDiabloAppearsIfInChaosSanctuary(): void
  isSubTileInTown(subX: number, subY: number): boolean
  isSinglePlayerSession?(): boolean
  onClassicEndgameTriggered?(): void
  /** `D2Client.dll 0x6FB5C530` (`SaveCharacterD2S`): invoked when a valid `.d2s` finishes reassembling via S2C `0xB3`. */
  onCompletedSaveD2s?(bytes: Uint8Array, flagsWord: number): void
  syncAudioSkillPacks(): void
  drainWorldSoundRequests(): void
  resolveTargetUnitWorldPos(
    unitType: UnitType,
    unitId: number,
  ): { readonly x: number; readonly y: number } | null
}

export interface SessionRenderBuilderHost {
  readonly world: ClientWorld
  readonly hudManager: HudManager
  readonly hudModel: HudModel
  readonly camera: CameraLike
  readonly mapService: MapService | null
  readonly automapView: AutomapView
  readonly predictor: LocalMovementPredictor
  readonly interpolator: RemoteEntityInterpolator
  readonly commandMapper: CommandMapper
  readonly weather: WeatherController
  readonly audioRuntime: AudioRuntime113c
  readonly worldPaused?: boolean | undefined
  levelView?: LevelView | null | undefined
  readonly cachedCollisionView?: LevelView | null | undefined
  readonly cachedCollisionViewAreaId?: number | undefined
  readonly cachedCollisionViewSubX?: number | undefined
  readonly cachedCollisionViewSubY?: number | undefined
  environmentValue: Environment
  clientActLoaded: boolean
  readonly envEffects: EnvEffectController
  readonly questFx: QuestFxLight
  lastObjectLightBuildFrame: number
  selfAppearanceCache: SelfAppearanceCacheEntry | null
  tickCounter: number
  syncActiveAreaFromPlayerPosition(options?: { readonly emitHudSync?: boolean }): LevelView | null
  resolveNeighbourLevelViews(primaryView: LevelView | null | undefined): readonly LevelView[]
  resolveSceneAmbient(
    levelView: LevelView,
    playerSubX: number,
    playerSubY: number,
  ): SceneAmbientState
  buildRenderableUnits(nowMs?: number): RenderableUnitInput[]
  getCandidateAreaIds(): number[]
  isSubTileInTown(subX: number, subY: number): boolean
  drainWorldSoundRequests(): void
  resolveTargetUnitWorldPos(
    unitType: UnitType,
    unitId: number,
  ): { readonly x: number; readonly y: number } | null
  enforceActiveInteractionRange113c(): void
}

export interface OnlineSessionLoginParams {
  readonly host?: string | undefined
  readonly bncsPort?: number | undefined
  readonly wsBridgeBaseUrl?: string | undefined
  readonly onlineTransport?: OnlineTransportMode | undefined
  readonly realmApiBaseUrl?: string | undefined
  readonly username: string
  readonly password: string
  readonly realmIndex?: number | undefined
}

export interface OnlineSessionLobbySnapshot {
  readonly phase: OnlineSessionPhase
  readonly flowState: D2OnlineState
  readonly username: string
  readonly selectedRealm: RealmSummary | null
  readonly realms: readonly RealmSummary[]
  readonly characters: readonly CharSummary[]
  readonly selectedChar: string | null
  readonly games: readonly GameListEntry[]
  readonly activeGameName: string | null
  readonly disconnectReason: string | null
  readonly pingMs: number
  readonly isSinglePlayer?: boolean | undefined
}

export interface OnlineSessionOptions {
  readonly world?: ClientWorld | undefined
  readonly hudManager?: HudManager | undefined
  readonly camera?: CameraLike | undefined
  readonly mapService?: MapService | null | undefined
  readonly automapView?: AutomapView | undefined
  readonly predictor?: LocalMovementPredictor | undefined
  readonly interpolator?: RemoteEntityInterpolator | undefined
  readonly rateLimiter?: OutboundRateLimiter | undefined
  /** Optional Minimap instance for SP `.map`/`.ma0..ma3` persistence (`0x6FB0F3E0`) & post-warp reveal delay (`0x6FB12AF0`). */
  readonly minimap?: Minimap | undefined
  readonly settingsStore?: SettingsStore | undefined
  readonly resolver?: EndpointResolver | undefined
  readonly flowFactory?: ((config: D2OnlineConfig) => D2OnlineFlow) | undefined
  /** Online transport mode: defaults to `'legacy-bncs'`; `resolver`/`wsBridgeBaseUrl` also select legacy-bncs. */
  readonly onlineTransport?: OnlineTransportMode | undefined
  /** Explicit HTTP(S) base URL for `'realm-api'` transport (overrides resolving from `serverHost`). */
  readonly realmApiBaseUrl?: string | undefined
  /** Injectable `fetch` implementation for `'realm-api'` transport (primarily for hermetic tests). */
  readonly realmFetchFn?: RealmFetchFn | undefined
  /** Injectable `WebSocket` constructor for `'realm-api'` transport (primarily for hermetic tests). */
  readonly realmWebSocketCtor?: RealmWebSocketCtor | undefined
  /** Optional override factory for `'realm-api'` flow creation. */
  readonly realmFlowFactory?: ((config: RealmOnlineFlowConfig) => D2OnlineFlow) | undefined
  readonly itemTables?: ItemDataTables | undefined
  readonly defaultHost?: string | undefined
  readonly defaultBncsPort?: number | undefined
  readonly wsBridgeBaseUrl?: string | undefined
  readonly isExternalUiIntercepted?: ((screenX: number, screenY: number) => boolean) | undefined
  readonly onToggleChatInput?: (() => void) | undefined
  readonly onEscapeMenu?: (() => void) | undefined
  /** Weather RNG (tests inject a seed; defaults to a random seed, see `WeatherController`). */
  readonly weatherRng?: D2Rng | undefined
  /** 1.13c client sound runtime (`AudioRuntime113c`). */
  readonly audioRuntime?: AudioRuntime113c | undefined
  /** Optional cross-tab active character lease storage (`window.localStorage` by default in browsers). */
  readonly leaseStorage?: ActiveCharLeaseStorage | null | undefined
  /** Optional tab identifier for cross-tab active character lease coordination. */
  readonly tabId?: string | undefined
  /**
   * Optional persistence sink for completed, header-valid `.d2s` payloads reassembled from S2C `0xB3 SaveChunk`
   * (`D2Client.dll 0x6FB5C530` `SaveCharacterD2S`).
   */
  readonly onSaveCharacterD2s?:
    | ((charName: string, bytes: Uint8Array, flagsWord: number) => void | Promise<void>)
    | undefined
}

/**
 * Single Player character context handed to `attachGameServer` for a local (`LocalLoopbackAdapter`)
 * game. 1.13c keeps the same cached char info (`[0x6fbcb980]`) for open/SP and realm characters, so the
 * in-game lifecycle (S2C `0x61 07` → `completeGame`) needs the selected character in both modes.
 */
export interface LocalGameCharacterContext {
  /** Local character list (`LocalLobbyProvider.listCharacters`). */
  readonly characters: readonly CharSummary[]
  /** Canonical name of the character entering the game; must be one of `characters`. */
  readonly selectedName: string
  /**
   * Persist the progression rewritten by `0x6faf52fd` into the local `.d2s` header (`+0x25`), i.e.
   * `LocalLobbyProvider.writeCharacterProgression`. Called after the local game was saved and closed.
   */
  readonly writeProgression: (name: string, progression: number) => void
}

export interface AttachGameServerOptions {
  readonly localCharacter?: LocalGameCharacterContext | undefined
}

/** Which connection ended the session (`client` = ended on purpose by this client). */
export type OnlineSessionLostSource = D2OnlineSessionKind | 'client'

/**
 * Payload emitted when an in-game D2GS connection drops while BNCS/MCP remain alive
 * (`D2Client.dll 0x6FAF3550` `SetDisconnectError` -> `0x6FAF3420` `DrawDisconnectError`).
 */
export interface GameDisconnectErrorEvent {
  readonly errorCode: number
  readonly stringId: number
  readonly message: string
  readonly remainingFrames: number
  readonly returnToLobby: boolean
}

export interface OnlineSessionLostEvent {
  /** User-facing reason (1.13c tbl text + technical detail), shown on the login screen. */
  readonly reason: string
  readonly session: OnlineSessionLostSource
  readonly cause: OnlineSessionLostCause
  /** Technical description (close code/reason, timed-out request, missing session, ...). */
  readonly technical: string
}

/** Structural contract satisfied by `SessionLostError` so this file stays a pure type-only leaf. */
export interface SessionLostErrorLike extends Error {
  readonly event: OnlineSessionLostEvent
}

/**
 * Full internal context implemented directly by `OnlineSession` so companion modules receive
 * `this` with zero runtime wrapper or cast overhead.
 */
export interface SessionContext
  extends SessionReplayHost,
    SessionLevelNavigationHost,
    SessionEventProcessorHost,
    SessionRenderBuilderHost {
  readonly world: ClientWorld
  readonly commandMapper: CommandMapper
  readonly settingsStore: SettingsStore
  readonly sceneSource: ClientWorldSceneSource
  readonly minimap: Minimap | null
  readonly worldPaused: boolean
  readonly hasCustomResolver: boolean
  readonly hasCustomFlowFactory: boolean
  readonly customWsBridgeBaseUrl: string | undefined
  readonly explicitOnlineTransport: OnlineTransportMode | undefined
  readonly customRealmApiBaseUrl: string | undefined
  readonly realmFetchFn: RealmFetchFn | undefined
  readonly realmWebSocketCtor: RealmWebSocketCtor | undefined
  readonly flowFactory: (config: D2OnlineConfig) => D2OnlineFlow
  readonly realmFlowFactory: (config: RealmOnlineFlowConfig) => D2OnlineFlow
  readonly defaultHost: string
  readonly defaultBncsPort: number
  readonly outboundBncsChatLog: string[]
  readonly stateListeners: Set<(snapshot: OnlineSessionLobbySnapshot) => void>
  readonly disconnectListeners: Set<(reason: string) => void>
  readonly sessionLostListeners: Set<(ev: OnlineSessionLostEvent) => void>
  readonly gameDisconnectErrorListeners: Set<(ev: GameDisconnectErrorEvent) => void>
  readonly leaseStorage: ActiveCharLeaseStorage | null
  readonly onSaveCharacterD2sSink:
    | ((charName: string, bytes: Uint8Array, flagsWord: number) => void | Promise<void>)
    | null
  readonly tabId: string
  resolver: EndpointResolver
  resolverWsBase: string
  flow: D2OnlineFlow | null
  unsubGameEvent: (() => void) | null
  unsubGameBatch: (() => void) | null
  adapterBatchDepth: number
  unsubGameClose: (() => void) | null
  unsubGameControl: (() => void) | null
  pendingAreaSync: boolean
  worldPausedValue: boolean
  worldPauseStartMs: number | null
  worldPausedAccumMs: number
  lastWorldRenderNowMs: number | null
  unsubFlowState: (() => void) | null
  unsubFlowLost: (() => void) | null
  unsubFlowGameDisconnected: (() => void) | null
  unsubFlowChat: (() => void) | null
  unsubSettings: (() => void) | null
  sessionLostValue: SessionLostErrorLike | null
  lostFlow: D2OnlineFlow | null
  pendingFlowClose: Promise<void>
  usernameValue: string
  loginHostValue: string | null
  realmsValue: readonly RealmSummary[]
  selectedRealmValue: RealmSummary | null
  charactersValue: readonly CharSummary[]
  selectedCharValue: string | null
  mcpLoggedInChar: string | null
  pendingGameCompletionValue: GameCompletion113c | null
  localProgressionWriter: ((name: string, progression: number) => void) | null
  localCharacterContext: AttachGameServerOptions['localCharacter'] | null
  leavingAdapter: GameServerAdapter | null
  gamesValue: readonly GameListEntry[]
  activeGameNameValue: string | null
  activeDisconnectErrorValue: GameDisconnectErrorEvent | null
  lastIncomingWhisperTargetValue: string | null
  lastOutgoingWhisperTargetValue: string | null
  activeLeaseHost: string | null
  activeLeaseChar: string | null
  activeLeaseGame: string | null
  leaseHeartbeatTimer: ReturnType<typeof setInterval> | null
  unsubPageUnload: (() => void) | null
  unsubQueuedUnitPacketDrain: (() => void) | null
  lastResyncNetworkAtMs: number
  tickCounter: number
  cachedCollisionViewAreaId: number
  cachedCollisionViewSubX: number
  cachedCollisionViewSubY: number
  cachedCollisionRevealedAreas: readonly number[] | null
  cachedCollisionView: LevelView | null
  getSnapshot(): OnlineSessionLobbySnapshot
  setWorldPaused(paused: boolean): void
  beginHudSyncBatch(): void
  endHudSyncBatch(): void
  flushPendingHudSync(): void
  attachGameServer(adapter: GameServerAdapter, options?: AttachGameServerOptions): void
  leaveGame(afterGameClosed?: () => void): Promise<void>
  resetForGameInit(): void
  clearActiveGameWorldState(): void
  restoreWhisperTargetsToWorld(): void
  enterLobbyChat(flow: D2OnlineFlow): Promise<void>
  handleBncsChatEvent(ev: BncsChatEventFormatInput, nowMs?: number): ChatLogEntry | null
  seedClassicEndgameFlagsFromSelectedChar(): void
  prepareClassicEndgameCompletionOnLeave(): (() => void) | undefined
  lobbyOp<T>(
    op: string,
    required: 'bncs' | 'mcp',
    fn: (flow: D2OnlineFlow) => Promise<T>,
  ): Promise<T>
  sessionLostFor(flow: D2OnlineFlow): SessionLostErrorLike | null
  handleSessionLost(input: {
    readonly session: OnlineSessionLostSource
    readonly cause: OnlineSessionLostCause
    readonly technical: string
    readonly reason?: string | undefined
  }): SessionLostErrorLike
  handleGameDisconnectError(input: {
    readonly errorCode: number
    readonly cause: OnlineSessionLostCause
    readonly technical: string
  }): GameDisconnectErrorEvent | null
  detachGameServerListeners(): void
  closeFlowQuietly(): Promise<void>
  acquireOrRefreshActiveCharLease(gameName: string): void
  releaseActiveCharLease(): void
  emitState(): void
  resolveOnlineTransport(
    params?: Pick<OnlineSessionLoginParams, 'onlineTransport' | 'realmApiBaseUrl' | 'wsBridgeBaseUrl'>,
  ): OnlineTransportMode
  resolveRealmApiUrl(serverHost?: string): string
  resolveWsBridgeBaseUrl(serverHost?: string): string
}
