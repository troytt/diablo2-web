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
  BncsCreateAccountError, D2gsS2cFramer, InMemoryPacketTap, createD2OnlineFlow,
  createRealmOnlineFlow, createWsBridgeResolver, getLocalLobbyProvider,
  normalizeExplicitRealmApiBaseUrl, resolveD2ClientErrorCode113c, resolveRealmApiBaseUrl,
  type CharCreateSpec, type CharSummary, type ChatEvent, type ClientCommand, type CloseReason, type D2CapRecord,
  type D2OnlineConfig, type D2OnlineFlow, type D2OnlineSessionKind, type D2OnlineSessionLost,
  type D2OnlineSessionLostCause, type D2OnlineState, type EndpointResolver, type GameCreateSpec,
  type GameInfoDetail, type GameListEntry, type GameServerAdapter, type ItemData, type ItemDataTables,
  type RealmFetchFn, type RealmOnlineFlowConfig, type RealmSummary, type RealmWebSocketCtor,
  type ServerEvent, type UnitType,
} from '../../netproto/index.ts'
import {
  CHAT_INPUT_MAX_CHARS,
  extractBncsReplyTarget113c,
  formatBncsChatEvent113c,
  formatInGameBncsChatEvent113c,
  rewriteLobbyChatCommand113c,
  unwrapStormWin1252GbkString,
  type BncsChatEventFormatInput,
} from '../../common/chat/chat-113c.ts'
import { D2Rng } from '../../common/rng/d2-rng.ts'
import { Environment } from '../../common/world/environment.ts'
import { getTblLang, requireTbl } from '../i18n/lang.ts'
import { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import { AutomapView } from '../automap/automap-view.ts'
import { CommandMapper, ViewportCamera, type CameraLike } from '../input/command-mapper.ts'
import { lookupLevelViewFloorMaterialFlags113c, type LevelView } from '../map/level-view.ts'
import type { MapService } from '../map/map-service.ts'
import { RemoteEntityInterpolator } from '../motion/interpolate.ts'
import { LocalMovementPredictor, type ServerPositionSource } from '../motion/predictor.ts'
import { DEFAULT_ONLINE_TRANSPORT, type OnlineTransportMode } from '../settings/client-settings.ts'
import { getGlobalSettingsStore, type SettingsStore } from '../settings/settings-store.ts'
import { HudModel } from '../ui-model/hud-model.ts'
import { vendorPrice113c, vendorRepairAll113c } from '../ui-model/vendor-price.ts'
import { ClientWorldSceneSource, type SceneAmbientState } from '../view/scene-source.ts'
import type { RenderableUnitInput } from '../view/unit-drawables.ts'
import { getViewportProfile } from '../view/viewport-profile.ts'
import { WeatherController } from '../weather/weather-controller.ts'
import { ClientWorld, type ChatLogEntry } from '../world/client-world.ts'
import { EnvEffectController } from '../world/env-effect.ts'
import { getCanonicalItemDataTables } from '../world/item-tables-provider.ts'
import { QuestFxLight } from '../world/quest-fx-light.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import { LogicClock } from '../loop/logic-clock.ts'
import { OutboundRateLimiter } from './rate-limiter.ts'
import { C2sIdenticalPacketDedupe113c } from './c2s-identical-dedupe-113c.ts'
import {
  computeClassicGameCompletion113c,
  computeGameCompletion113c,
  packCharacterFlagsWord113c,
  type GameCompletion113c,
  type GameCompletionCharacter,
} from './game-completion-113c.ts'
import { AudioRuntime113c } from '../audio/audio-runtime-113c.ts'
import {
  ACTIVE_CHAR_LEASE_HEARTBEAT_MS, DuplicateCharacterLoginError, createMemoryLeaseStorage,
  findConflictingCharacterLease, formatBnetLoginError, formatCharacterActionError,
  formatCharacterCreateError, formatLobbyGameEnterError, formatLoginScreenErrorForDisplay,
  formatMcpCreateGameStatusError, formatMcpJoinGameStatusError, getDefaultBrowserLeaseStorage,
  isRawTechnicalErrorString, parseMcpGameErrorStatus, releaseActiveCharacterLease,
  writeActiveCharacterLease, type ActiveCharLeaseStorage,
} from './active-char-lock.ts'
import {
  decodeCapturedGameS2cPacket, extractSessionEventsFromReplayRecord, loadSessionD2CapReplay,
  replayAllSessionD2Cap, stepSessionD2CapReplay, type ReplayedD2CapFrame, type SessionReplayHost,
} from './session-d2cap-replay.ts'
import {
  applyViewRetention, enforceActiveInteractionRange113c, findObjectNearLocalPlayer,
  findObjectNearSubTile, findStoneAlphaNearLocalPlayer, startNihlathakShowIfNear, getCandidateAreaIds, getWorldSubTileCollisionWord, isLocalPlayerInTown,
  isSubTileBlockedInView, isSubTileCollisionMaskBlockedInView, isSubTileInTown, isSubTileMissileBlockedInView,
  isWorldSubTileBlocked, isWorldSubTileCollisionMaskBlocked, isWorldSubTileMissileBlocked, prefetchGateNeighbourLevels, pruneMissingInterpolatorEntities,
  resolveCollisionLevelView, resolveNeighbourLevelViews, resolveSceneAmbient,
  resolveUnitRoomLevelId, runStateSetFunctions, spawnDiabloAppearsIfInChaosSanctuary,
  spawnHoradricStaffIfOrificeNear, spawnHellforgeShowIfForgeNear,
  spawnTaintedSunShowIfAltarNear, spawnAnyaRescueShowIfAnyaNear,
  syncActiveAreaFromPlayerPosition, verifyLocalPlayerPosition,
  type SessionLevelNavigationHost,
} from './session-level-navigation.ts'
import {
  applyPersistedPlayersToCurrentGame, applySkillCastSessionSideEffects, dispatchSessionCommand, drainWorldSoundRequests,
  forwardSessionCommandToAdapter, handleServerEvent, navigateSessionChatInputHistory,
  resolveReassignWeatherArg, resolveTargetUnitWorldPos, submitSessionChatInput,
  syncAudioSkillPacks, unitKnownByRawType,
  type SessionEventProcessorHost,
} from './session-event-processor.ts'
import {
  buildRenderableUnits, buildSceneSnapshot, tickSessionFrame,
  type SelfAppearanceCacheEntry, type SessionRenderBuilderHost,
} from './session-render-builder.ts'

export * from './session-d2cap-replay.ts'
export * from './session-level-navigation.ts'
export * from './session-event-processor.ts'
export * from './session-render-builder.ts'
export {
  DuplicateCharacterLoginError,
  createMemoryLeaseStorage,
  formatBnetLoginError,
  formatCharacterActionError,
  formatCharacterCreateError,
  formatLobbyGameEnterError,
  formatLoginScreenErrorForDisplay,
  formatMcpCreateGameStatusError,
  formatMcpJoinGameStatusError,
  isRawTechnicalErrorString,
  parseMcpGameErrorStatus,
  type ActiveCharLeaseStorage,
}

export type OnlineSessionPhase =
  | 'idle'
  | 'connecting'
  | 'lobby'
  | 'entering-game'
  | 'ingame'
  | 'replay'
  | 'disconnected'
  | 'error'

export function isOnlineSessionSnapshot(snap: OnlineSessionLobbySnapshot): boolean {
  if (snap.isSinglePlayer === true) return false
  if (snap.flowState !== 'idle') return true
  return (
    snap.phase === 'connecting' ||
    snap.phase === 'lobby' ||
    snap.phase === 'entering-game' ||
    snap.phase === 'ingame' ||
    snap.phase === 'replay'
  )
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
export type OnlineSessionLostCause = D2OnlineSessionLostCause | 'local'

/** `D2Client.dll 0x6FAF360A` / `0x6FB5CB3C`: mid-game connection lost error code (`string #5357`). */
export const DISCONNECT_ERROR_INTERRUPTED_CODE_113C = 7
/** `D2Client.dll 0x6FAF3578`: fallback error code when `errorCode < 0` or `>= 29` (`string #5372`). */
export const DISCONNECT_ERROR_FALLBACK_CODE_113C = 9
/** `D2Client.dll 0x6FAF358B`: disconnect-error overlay duration `[0x6FBCC3D0] = 0x258` frames. */
export const DISCONNECT_ERROR_FRAMES_113C = 600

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

/**
 * Thrown by `OnlineSession` operations once the Battle.net session is gone. The loss itself has
 * already been handled centrally (connections disposed, `onSessionLost` notified), so UI callers
 * must not show it as an operation error on the current screen.
 */
export class SessionLostError extends Error {
  override readonly name = 'SessionLostError'
  constructor(readonly event: OnlineSessionLostEvent) {
    super(event.reason)
  }
}

/**
 * 1.13c tbl string for a session loss (ENG: the frontend bitmap fonts are byte glyphs):
 * - `string#5352` "Your connection to Battle.net has been lost."
 * - `string#5357` "Your connection has been interrupted" (realm / game server)
 * - `string#5349` "Timed out waiting for response."
 * - `string#5353` "Battle.net is not responding. Please try connecting again in a few minutes."
 * - `patchstring#1066` "Diablo II was unable to connect to the realm server. ..."
 * - `string#5351` "Lost Connection to battle.net."
 * Returns `null` when no 1.13c string matches; the technical reason is then shown alone.
 */
export function sessionLostTblKey(
  session: OnlineSessionLostSource,
  cause: OnlineSessionLostCause,
): string | null {
  if (session === 'client' || cause === 'local') return null
  switch (cause) {
    case 'timeout':
      return 'string#5349'
    case 'not_connected':
      return 'string#5351'
    case 'connect_failed':
      return session === 'bncs' ? 'string#5353' : session === 'mcp' ? 'patchstring#1066' : null
    case 'closed':
    case 'error':
      return session === 'bncs' ? 'string#5352' : 'string#5357'
  }
}

export function formatSessionLostReason(
  session: OnlineSessionLostSource,
  cause: OnlineSessionLostCause,
  technical: string,
): string {
  const key = sessionLostTblKey(session, cause)
  if (key === null) return technical
  const text = requireTbl(key, 'ENG').replace(/\s+/g, ' ').trim()
  return technical ? `${text} (${technical})` : text
}

const LOBBY_SESSION_LABEL: Readonly<Record<'bncs' | 'mcp', string>> = {
  bncs: 'BNCS',
  mcp: 'MCP realm',
}

export class OnlineSession {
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

  private resolver: EndpointResolver
  private readonly hasCustomResolver: boolean
  private readonly hasCustomFlowFactory: boolean
  private readonly customWsBridgeBaseUrl: string | undefined
  private readonly explicitOnlineTransport: OnlineTransportMode | undefined
  private readonly customRealmApiBaseUrl: string | undefined
  private readonly realmFetchFn: RealmFetchFn | undefined
  private readonly realmWebSocketCtor: RealmWebSocketCtor | undefined
  private resolverWsBase: string
  private readonly flowFactory: (config: D2OnlineConfig) => D2OnlineFlow
  private readonly realmFlowFactory: (config: RealmOnlineFlowConfig) => D2OnlineFlow
  private readonly itemTables: ItemDataTables
  private readonly defaultHost: string
  private readonly defaultBncsPort: number
  private readonly replayS2cFramer = new D2gsS2cFramer(false)
  private replayQueue: D2CapRecord[] = []
  private replayCursor = 0
  private replaySeq = 0

  private environmentValue = Environment.alloc()
  /**
   * Whether a client act exists (`[0x6fbcc3b8]` non-null): set by a successful S2C 0x03 LoadAct,
   * cleared when a game is entered. The 25 Hz environment update needs it (#10135 asserts on a
   * null act).
   */
  private clientActLoaded = false
  private pendingPreAssignHandshake: Extract<ServerEvent, { type: 'UnitAssign' }> | null = null
  /** EnvEffect objects; one per session like 1.13c's process-wide refresh cache `[0x6fbd3420]`. */
  private readonly envEffects = new EnvEffectController()
  /**
   * Game frame of the last object light easing, the `[0x6fbcbef8]` of 0x6fb3b1ac: the world draw builds the light grid
   * (LightUpdate 0x6fb59b50 per light) only when `world.frameCount` (`[0x6fbc97f8]`) moved past it.
   */
  private lastObjectLightBuildFrame = 0
  /**
   * #941: resolved self equipment appearance cache. Valid while the four slot item identities,
   * weapon set, and container revision are unchanged.
   */
  private selfAppearanceCache: SelfAppearanceCacheEntry | null = null
  /**
   * Quest special ambient lights (`CLIENT_GetAmbientLight` steps 1–3): per session like the
   * process-wide D2Client globals they port; `enterGame` runs their game-init reset.
   */
  private readonly questFx = new QuestFxLight()

  private flow: D2OnlineFlow | null = null
  private gameAdapter: GameServerAdapter | null = null
  private unsubGameEvent: (() => void) | null = null
  private unsubGameClose: (() => void) | null = null
  private unsubGameControl: (() => void) | null = null
  private worldPausedValue = false
  private worldPauseStartMs: number | null = null
  private worldPausedAccumMs = 0
  private lastWorldRenderNowMs: number | null = null
  private unsubFlowState: (() => void) | null = null
  private unsubFlowLost: (() => void) | null = null
  private unsubFlowGameDisconnected: (() => void) | null = null
  private unsubFlowChat: (() => void) | null = null
  private unsubSettings: (() => void) | null = null
  /** The loss that ended the current session lifecycle (reset by `login` / `attachGameServer`). */
  private sessionLostValue: SessionLostError | null = null
  /** The flow that was active when `sessionLostValue` was handled. */
  private lostFlow: D2OnlineFlow | null = null
  private pendingFlowClose: Promise<void> = Promise.resolve()

  private phaseValue: OnlineSessionPhase = 'idle'
  private usernameValue = ''
  private loginHostValue: string | null = null
  private realmsValue: readonly RealmSummary[] = []
  private selectedRealmValue: RealmSummary | null = null
  private charactersValue: readonly CharSummary[] = []
  private selectedCharValue: string | null = null
  private mcpLoggedInChar: string | null = null
  private pendingGameCompletionValue: GameCompletion113c | null = null
  /** Single Player `.d2s` progression writer for the active local game (`null` online / idle). */
  private localProgressionWriter: ((name: string, progression: number) => void) | null = null
  private localCharacterContext: AttachGameServerOptions['localCharacter'] | null = null
  /** The adapter `leaveGame` is closing on purpose; its `onClose` is not a lost session. */
  private leavingAdapter: GameServerAdapter | null = null
  private gamesValue: readonly GameListEntry[] = []
  private activeGameNameValue: string | null = null
  private disconnectReasonValue: string | null = null
  private activeDisconnectErrorValue: GameDisconnectErrorEvent | null = null
  private pingMsValue = 0
  private tickCounter = 0
  private readonly knownAreaIds = new Set<number>()
  /** #954 view-retention state: stable-primary dwell + last applied keep-set signature. */
  private viewRetentionPrimaryAreaId = -1
  private viewRetentionStableSinceMs = 0
  private viewRetentionSignature: string | null = null

  private readonly outboundCommandsLog: ClientCommand[] = []
  private readonly outboundBncsChatLog: string[] = []
  /** Session-scoped reply targets persisted across `world.reset()` (lobby <-> game transitions). */
  private lastIncomingWhisperTargetValue: string | null = null
  private lastOutgoingWhisperTargetValue: string | null = null
  /** 1.13c D2Client 0x6fac43e0 SendPacket identical-packet dedupe (50/200 ms, one shared slot). */
  private readonly c2sDedupe = new C2sIdenticalPacketDedupe113c()
  private readonly stateListeners = new Set<(snapshot: OnlineSessionLobbySnapshot) => void>()
  private readonly eventListeners = new Set<(ev: ServerEvent) => void>()
  private readonly chatListeners = new Set<(entry: ChatLogEntry) => void>()
  private readonly disconnectListeners = new Set<(reason: string) => void>()
  private readonly sessionLostListeners = new Set<(ev: OnlineSessionLostEvent) => void>()
  private readonly gameDisconnectErrorListeners = new Set<(ev: GameDisconnectErrorEvent) => void>()
  private readonly leaseStorage: ActiveCharLeaseStorage | null
  private readonly onSaveCharacterD2sSink:
    | ((charName: string, bytes: Uint8Array, flagsWord: number) => void | Promise<void>)
    | null
  private readonly tabId: string
  private activeLeaseHost: string | null = null
  private activeLeaseChar: string | null = null
  private activeLeaseGame: string | null = null
  private leaseHeartbeatTimer: ReturnType<typeof setInterval> | null = null
  private unsubPageUnload: (() => void) | null = null
  private unsubQueuedUnitPacketDrain: (() => void) | null = null

  constructor(options: OnlineSessionOptions = {}) {
    this.settingsStore = options.settingsStore ?? getGlobalSettingsStore()
    const currentSettings = this.settingsStore.get()
    const initialViewport = getViewportProfile(currentSettings.viewport)

    this.world = options.world ?? new ClientWorld()
    this.world.skipSelfTurnStep = true
    this.world.skipRemoteUnitStep = true
    this.world.setTileMaterialGetter((subX, subY) => {
      const roomArea =
        (typeof this.world.resolveAreaFromRevealedRooms === 'function'
          ? this.world.resolveAreaFromRevealedRooms(subX, subY)
          : 0) || this.world.areaId
      let roomView: LevelView | null = null
      if (roomArea > 0 && typeof this.mapService?.peekLevelView === 'function') {
        try {
          roomView = this.mapService.peekLevelView(roomArea, 'all') ?? null
        } catch {
          roomView = null
        }
      }
      if (roomView) {
        const flags = lookupLevelViewFloorMaterialFlags113c(roomView, subX, subY)
        if (flags !== 0) return flags
      }
      const lv = this.levelView ?? this.cachedCollisionView ?? null
      return lv && lv !== roomView ? lookupLevelViewFloorMaterialFlags113c(lv, subX, subY) : 0
    })
    this.world.setIsSpeechPlayingGetter(() => this.audioRuntime?.isSpeechPlaying() ?? false)
    this.unsubQueuedUnitPacketDrain = this.world.onQueuedUnitPacketDrained((_unit, drainedEv) => {
      if (drainedEv.type === 'SkillCast' && drainedEv.triggered !== true) {
        applySkillCastSessionSideEffects(this.asEventHost(), drainedEv)
      }
    })
    this.camera = options.camera ?? new ViewportCamera(initialViewport)
    this.hudManager = options.hudManager ?? new HudManager()
    this.minimap = options.minimap ?? null
    // 1.13c D2Client 0x6FB6F850 (UI_InitOnGameJoin): apply persisted "Always Run" & "PopupHireling" prefs.
    if (typeof currentSettings.alwaysRun === 'boolean') {
      this.hudManager.isRunning = currentSettings.alwaysRun
      this.world.self.runMode = currentSettings.alwaysRun
    }
    if (typeof currentSettings.popupHirelingDisabled === 'boolean') {
      this.world.popupHirelingDisabled = currentSettings.popupHirelingDisabled
    }
    // 1.13c D2Client 0x6FAD7E9C / 0x6FAD7EC4 ("Show HP Text" / "Show MP Text"): restore & persist pins.
    if (typeof currentSettings.showHpText === 'boolean' || typeof currentSettings.showMpText === 'boolean') {
      this.hudManager.globes.restorePersistedTextPins113c({
        ...(typeof currentSettings.showHpText === 'boolean' ? { showHpText: currentSettings.showHpText } : {}),
        ...(typeof currentSettings.showMpText === 'boolean' ? { showMpText: currentSettings.showMpText } : {}),
      })
    }
    this.hudManager.globes.onTextPinChanged = (showHpText, showMpText) => {
      try {
        this.settingsStore.set({ showHpText, showMpText })
      } catch {
        // Ignore storage errors
      }
    }
    // Level entry title quest overrides (D2Client 0x6fb8be88) read `g_QuestAvail` (S2C 0x5E).
    this.hudManager.levelEntryQuestSource = this.questFx
    // 0x6fb6f0d0 reads the player's room level and skips frames without a room (#10331). After an act-changing
    // LoadAct the revealed rooms are pruned, so the interim act-town `areaId` never reaches the title.
    this.hudManager.levelEntryLevelSource = () => {
      const world = this.world
      if (world.areaId <= 0) return null
      return world.resolveAreaFromRevealedRooms(world.self.x, world.self.y) > 0 ? world.areaId : null
    }
    this.hudManager.resize(initialViewport.width, initialViewport.height)
    this.hudManager.setHudEnhancements({
      showBasePlusBonusStats: currentSettings.showBasePlusBonusStats,
      showBasePlusBonusSkills: currentSettings.showBasePlusBonusSkills,
      showStatGainTooltips: currentSettings.showStatGainTooltips,
      showWeaponDamageFormula: currentSettings.showWeaponDamageFormula,
      showAdvancedStatsButton: currentSettings.showAdvancedStatsButton,
      showRuneNumbers: currentSettings.showRuneNumbers,
      showItemStatRanges: currentSettings.showItemStatRanges,
    })
    this.hudManager.setGroundItemEnhancements({
      showUniqueSetBeams: currentSettings.showUniqueSetBeams,
      alwaysShowUniqueSetLabels: currentSettings.alwaysShowUniqueSetLabels,
    })
    if (
      currentSettings.hudLayoutMode === 'classic' ||
      currentSettings.hudLayoutMode === 'compact-d2r'
    ) {
      this.hudManager.touchControls.applyHudLayoutMode(currentSettings.hudLayoutMode)
    } else {
      this.hudManager.touchControls.syncFromEnvironment()
    }
    if (currentSettings.skillWheelBankMode !== undefined) {
      this.hudManager.touchControls.skillWheelBankMode = currentSettings.skillWheelBankMode
    }
    if (currentSettings.mobileAutoPickupGoldAndPotions !== undefined) {
      this.hudManager.touchControls.autoPickupGoldAndPotions =
        currentSettings.mobileAutoPickupGoldAndPotions
    }
    if (currentSettings.mobileHapticsEnabled !== undefined) {
      this.hudManager.touchControls.hapticsEnabled = currentSettings.mobileHapticsEnabled
    }
    const initVp = this.hudManager.viewportProfile
    this.hudManager.touchControls.applyJoystickSettings(
      currentSettings.mobileJoystickMode,
      currentSettings.mobileJoystickAnchorRx,
      currentSettings.mobileJoystickAnchorRy,
      initVp.width,
      initVp.height,
      performance.now(),
      false,
    )
    this.hudManager.touchControls.onJoystickLockChange = (ev) => {
      this.settingsStore.set({
        mobileJoystickMode: ev.mode,
        ...(ev.anchorRx !== undefined && ev.anchorRy !== undefined
          ? { mobileJoystickAnchorRx: ev.anchorRx, mobileJoystickAnchorRy: ev.anchorRy }
          : {}),
      })
    }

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

    const audioRng = new D2Rng((Math.random() * 0x1_0000_0000) >>> 0, 0xa0d10)
    this.audioRuntime =
      options.audioRuntime ??
      new AudioRuntime113c({
        rng: audioRng,
        listenerPos: () => {
          const snap = this.predictor.getSnapshot()
          const x = snap.x !== 0 || snap.y !== 0 ? snap.x : this.world.self.x
          const y = snap.x !== 0 || snap.y !== 0 ? snap.y : this.world.self.y
          return { x, y }
        },
        settings: {
          masterVolume: () => this.settingsStore.get().masterVolume,
          musicVolume: () => this.settingsStore.get().musicVolume ?? 0.5,
          soundMode: () => this.settingsStore.get().soundMode ?? 0,
          positionalBias: () => this.settingsStore.get().positionalBias ?? 50,
          npcSpeech: () => this.settingsStore.get().npcSpeech ?? 'audioAndText',
          optionsMusic: () => this.settingsStore.get().optionsMusic ?? true,
          muted: () => this.settingsStore.get().audioMuted,
        },
        isPlayerDead: () => {
          const selfUnit = this.world.selfId ? this.world.getUnit('player', this.world.selfId) : undefined
          const mode = selfUnit?.mode ?? this.world.self.mode
          return this.world.isSelfDead || mode === 0 || mode === 17
        },
        // D2Client.dll 0x6FB38440 -> D2Common.#10839(gpPlayer, unit, 0x2): full Bresenham LOS check against COLLIDE_VISIBLE (0x0002)
        isLineOfSightBlocked: (unit) => {
          if (unit.isLocalPlayer === true) return false
          const uPos = unit.getPos ? unit.getPos() : unit.x !== undefined && unit.y !== undefined ? { x: unit.x, y: unit.y } : null
          if (uPos === null) return false
          const snap = this.predictor.getSnapshot()
          const rawX0 = snap.x !== 0 || snap.y !== 0 ? snap.x : this.world.self.x
          const rawY0 = snap.x !== 0 || snap.y !== 0 ? snap.y : this.world.self.y
          if (
            !Number.isFinite(rawX0) ||
            !Number.isFinite(rawY0) ||
            !Number.isFinite(uPos.x) ||
            !Number.isFinite(uPos.y)
          ) {
            return false
          }
          const x0 = Math.round(rawX0)
          const y0 = Math.round(rawY0)
          const x1 = Math.round(uPos.x)
          const y1 = Math.round(uPos.y)
          const dx = Math.abs(x1 - x0)
          const dy = Math.abs(y1 - y0)
          const steps = Math.max(dx, dy)
          // Safe upper bound well beyond v1.13c audible range (~50 subtiles) so real dungeon rays (>64 subtiles)
          // are never truncated while unpositioned (0,0) / cross-map coordinates cannot burn 15k lookups.
          const MAX_LOS_STEPS = 512
          if (steps <= 1 || steps > MAX_LOS_STEPS) return false
          for (let s = 1; s < steps; s += 1) {
            const sx = Math.round(x0 + ((x1 - x0) * s) / steps)
            const sy = Math.round(y0 + ((y1 - y0) * s) / steps)
            if (this.world.isSubTileCollisionMaskBlocked(sx, sy, 0x0002)) {
              return true
            }
          }
          return false
        },
      })
    this.audioRuntime.setAreaSpeechContextProvider(() => {
      const selfId = this.world.selfId || 1
      const selfUnit = this.world.getUnit('player', selfId)
      const charClass =
        selfUnit && selfUnit.classId >= 0 && selfUnit.classId <= 6
          ? selfUnit.classId
          : (this.world.self.charClass ?? 0)
      return {
        charClass,
        unitId: selfId,
        x: selfUnit?.x ?? this.world.self.x,
        y: selfUnit?.y ?? this.world.self.y,
        mode: selfUnit?.mode ?? this.world.self.mode,
        playerLastSoundTick: selfUnit?.lastModeSoundTick ?? 0,
        questAvailability: this.world.gameQuestAvailability,
        hasQuestAvailability: this.world.hasGameQuestAvailability,
        playerWords: this.world.quests,
        gameWords: this.world.gameQuests,
        statusBytes: this.world.questStatusBytes,
      }
    })

    this.world.setNearRoomObjectFinder((subX, subY, classId) =>
      this.findObjectNearSubTile(subX, subY, classId),
    )
    this.world.setCollisionChecker(
      (subX, subY) => isWorldSubTileBlocked(this.asNavHost(), subX, subY),
      () => this.resolveCollisionLevelView(),
    )
    this.world.setMissileCollisionChecker((subX, subY, collideType) =>
      isWorldSubTileMissileBlocked(this.asNavHost(), subX, subY, collideType),
    )
    this.world.setCollisionMaskChecker((subX, subY, maskBits) =>
      isWorldSubTileCollisionMaskBlocked(this.asNavHost(), subX, subY, maskBits),
    )
    this.world.setCollisionWordReader((subX, subY) =>
      getWorldSubTileCollisionWord(this.asNavHost(), subX, subY),
    )
    this.interpolator.setCollisionChecker((x, y) => this.world.isSubTileBlocked(x, y))
    this.predictor.setCollisionChecker((x, y) => this.world.isSubTileBlocked(x, y))
    this.rateLimiter = options.rateLimiter ?? new OutboundRateLimiter()

    this.itemTables = options.itemTables ?? getCanonicalItemDataTables()

    this.packetTap = new InMemoryPacketTap(4000)

    this.hudModel = new HudModel({
      world: this.world,
      hudManager: this.hudManager,
      predictor: this.predictor,
      automap: this.automapView,
      ...(this.minimap ? { getAutomapVisible: () => Boolean(this.minimap?.visible) } : {}),
      onCommand: (cmd, nowMs) => {
        this.dispatchCommand(cmd, nowMs)
      },
      vendorPrice: vendorPrice113c,
      vendorRepairAll: vendorRepairAll113c,
      playUiSound: (soundId) => {
        if (this.hudManager.tradeHallMode) return
        this.audioRuntime.playUi(soundId)
      },
    })
    this.hudModel.onBncsChatCommand = (command) => {
      if (this.flow) {
        this.sendBncsChatCommand(command)
      }
    }
    this.hudManager.worldPanels.onCloseNpcSpeech = () => {
      if (this.hudManager.tradeHallMode) return
      this.audioRuntime.onNpcDialogClose()
    }
    this.hudManager.worldPanels.onPlayNpcSpeech = (soundId) => {
      if (this.hudManager.tradeHallMode) return
      this.audioRuntime.playSpeech(soundId, { npcDialog: true })
    }
    this.hudManager.onSoundChaosDebug = () => {
      this.hudManager.soundChaosDebug = this.audioRuntime.toggleSoundChaosDebug()
    }

    if (!this.hudManager.onEscapeMenuAction) {
      this.hudManager.onEscapeMenuAction = (action) => {
        if (action === 'saveAndExit') {
          void this.leaveGame()
        }
      }
    }

    if (!this.hudManager.worldPanels.getEscapeMenuSettings) {
      this.hudManager.configureEscapeMenuSettings({
        getSettings: () => {
          const s = this.settingsStore.get()
          return {
            masterVolume: s.masterVolume,
            musicVolume: s.musicVolume,
            soundMode: s.soundMode,
            positionalBias: s.positionalBias,
            npcSpeech: s.npcSpeech,
            optionsMusic: s.optionsMusic,
            audioMuted: s.audioMuted,
            viewport: s.viewport,
            worldRenderFps: s.worldRenderFps,
            gamma: s.gamma,
            contrast: s.contrast,
            keyBindings: s.keyBindings,
          }
        },
        onUpdateSettings: (patch) => {
          this.settingsStore.set(patch)
        },
      })
    }

    this.commandMapper = new CommandMapper({
      world: this.world,
      camera: this.camera,
      hudManager: this.hudManager,
      hudModel: this.hudModel,
      predictor: this.predictor,
      mapService: this.mapService ?? undefined,
      automapView: this.automapView,
      rateLimiter: this.rateLimiter,
      sendCommand: (cmd, nowMs) => {
        this.forwardCommandToAdapter(cmd, nowMs)
      },
      isExternalUiIntercepted: options.isExternalUiIntercepted,
      onToggleChatInput: options.onToggleChatInput,
      onEscapeMenu: options.onEscapeMenu,
      isWorldPaused: () => this.worldPausedValue,
    })

    this.sceneSource = new ClientWorldSceneSource(
      () => buildSceneSnapshot(this.asRenderHost()),
      initialViewport,
    )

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
    this.resolver = options.resolver ?? createWsBridgeResolver(this.parseWsBridgeUrl(wsBase))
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

    // React to viewport, automap reveal, HUD enhancement, weather override & audio settings in SettingsStore
    this.unsubSettings = this.settingsStore.subscribe((next, prev) => {
      if (next.viewport !== prev.viewport) {
        const vp = getViewportProfile(next.viewport)
        this.camera.resize(vp)
        this.hudManager.resize(vp.width, vp.height)
        this.sceneSource.setViewportProfile(vp)
      }
      if (next.automapReveal !== prev.automapReveal) {
        this.automapView.setMode(next.automapReveal)
      }
      if (
        next.automapShowMonsters !== prev.automapShowMonsters ||
        next.automapShowShrines !== prev.automapShowShrines ||
        next.automapShowWaypoints !== prev.automapShowWaypoints
      ) {
        this.automapView.setRadarConfig({
          automapShowMonsters: next.automapShowMonsters,
          automapShowShrines: next.automapShowShrines,
          automapShowWaypoints: next.automapShowWaypoints,
        })
      }
      if (
        next.showBasePlusBonusStats !== prev.showBasePlusBonusStats ||
        next.showBasePlusBonusSkills !== prev.showBasePlusBonusSkills ||
        next.showStatGainTooltips !== prev.showStatGainTooltips ||
        next.showWeaponDamageFormula !== prev.showWeaponDamageFormula ||
        next.showAdvancedStatsButton !== prev.showAdvancedStatsButton ||
        next.showRuneNumbers !== prev.showRuneNumbers ||
        next.showItemStatRanges !== prev.showItemStatRanges
      ) {
        this.hudManager.setHudEnhancements({
          showBasePlusBonusStats: next.showBasePlusBonusStats,
          showBasePlusBonusSkills: next.showBasePlusBonusSkills,
          showStatGainTooltips: next.showStatGainTooltips,
          showWeaponDamageFormula: next.showWeaponDamageFormula,
          showAdvancedStatsButton: next.showAdvancedStatsButton,
          showRuneNumbers: next.showRuneNumbers,
          showItemStatRanges: next.showItemStatRanges,
        })
      }
      if (
        next.showUniqueSetBeams !== prev.showUniqueSetBeams ||
        next.alwaysShowUniqueSetLabels !== prev.alwaysShowUniqueSetLabels
      ) {
        this.hudManager.setGroundItemEnhancements({
          showUniqueSetBeams: next.showUniqueSetBeams,
          alwaysShowUniqueSetLabels: next.alwaysShowUniqueSetLabels,
        })
      }
      if (next.weatherOverride !== prev.weatherOverride) {
        this.weather.setOverride(next.weatherOverride)
      }
      if (
        next.masterVolume !== prev.masterVolume ||
        next.musicVolume !== prev.musicVolume ||
        next.audioMuted !== prev.audioMuted ||
        next.soundMode !== prev.soundMode ||
        next.positionalBias !== prev.positionalBias ||
        next.npcSpeech !== prev.npcSpeech ||
        next.optionsMusic !== prev.optionsMusic
      ) {
        if (next.soundMode !== prev.soundMode) {
          this.audioRuntime.setSoundMode(next.soundMode ?? 0)
        }
        this.audioRuntime.applySettings()
      }
      if (next.keyBindings !== prev.keyBindings) {
        this.hudManager.syncBeltHotkeyLabels()
      }
      if (
        next.hudLayoutMode !== prev.hudLayoutMode ||
        next.mobileJoystickMode !== prev.mobileJoystickMode ||
        next.mobileJoystickAnchorRx !== prev.mobileJoystickAnchorRx ||
        next.mobileJoystickAnchorRy !== prev.mobileJoystickAnchorRy ||
        next.skillWheelBankMode !== prev.skillWheelBankMode ||
        next.mobileAutoPickupGoldAndPotions !== prev.mobileAutoPickupGoldAndPotions ||
        next.mobileHapticsEnabled !== prev.mobileHapticsEnabled
      ) {
        if (next.hudLayoutMode !== prev.hudLayoutMode) {
          this.hudManager.touchControls.applyHudLayoutMode(next.hudLayoutMode ?? 'auto')
        }
        if (
          next.mobileJoystickMode !== prev.mobileJoystickMode ||
          next.mobileJoystickAnchorRx !== prev.mobileJoystickAnchorRx ||
          next.mobileJoystickAnchorRy !== prev.mobileJoystickAnchorRy
        ) {
          const vp = this.hudManager.viewportProfile
          const resolved = this.hudManager.touchControls.applyJoystickSettings(
            next.mobileJoystickMode,
            next.mobileJoystickAnchorRx,
            next.mobileJoystickAnchorRy,
            vp.width,
            vp.height,
            performance.now(),
            next.mobileJoystickMode !== prev.mobileJoystickMode,
          )
          if (
            resolved.mode === 'fixed' &&
            resolved.anchorRx !== undefined &&
            resolved.anchorRy !== undefined &&
            (resolved.anchorRx !== next.mobileJoystickAnchorRx ||
              resolved.anchorRy !== next.mobileJoystickAnchorRy)
          ) {
            this.settingsStore.set({
              mobileJoystickAnchorRx: resolved.anchorRx,
              mobileJoystickAnchorRy: resolved.anchorRy,
            })
          }
        }
        if (next.skillWheelBankMode !== undefined) {
          this.hudManager.touchControls.skillWheelBankMode = next.skillWheelBankMode
        }
        if (next.mobileAutoPickupGoldAndPotions !== undefined) {
          this.hudManager.touchControls.autoPickupGoldAndPotions =
            next.mobileAutoPickupGoldAndPotions
        }
        if (next.mobileHapticsEnabled !== undefined) {
          this.hudManager.touchControls.hapticsEnabled = next.mobileHapticsEnabled
        }
        this.hudManager.syncPublishedState()
      }
    })
  }

  private asNavHost(): SessionLevelNavigationHost {
    return this as unknown as SessionLevelNavigationHost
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

  private asEventHost(): SessionEventProcessorHost {
    return this as unknown as SessionEventProcessorHost
  }

  private asRenderHost(): SessionRenderBuilderHost {
    return this as unknown as SessionRenderBuilderHost
  }

  private asReplayHost(): SessionReplayHost {
    return this as unknown as SessionReplayHost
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

  private async establishSession(
    params: OnlineSessionLoginParams,
    createAccount: boolean,
  ): Promise<{
    readonly realms: readonly RealmSummary[]
    readonly characters: readonly CharSummary[]
  }> {
    this.releaseActiveCharLease()
    this.detachGameServerListeners()
    this.gameAdapter = null
    this.localProgressionWriter = null
    this.localCharacterContext = null
    await this.closeFlowQuietly()
    this.sessionLostValue = null
    this.lostFlow = null
    this.disconnectReasonValue = null
    this.activeDisconnectErrorValue = null
    this.mcpLoggedInChar = null
    this.lastIncomingWhisperTargetValue = null
    this.lastOutgoingWhisperTargetValue = null
    this.usernameValue = params.username
    this.loginHostValue = (params.host ?? this.defaultHost).trim() || this.defaultHost
    this.setPhase('connecting')

    let flow: D2OnlineFlow
    const transport = this.resolveOnlineTransport(params)
    if (this.hasCustomFlowFactory || transport === 'legacy-bncs') {
      let resolver: EndpointResolver
      if (params.wsBridgeBaseUrl) {
        resolver = createWsBridgeResolver(this.parseWsBridgeUrl(params.wsBridgeBaseUrl))
      } else if (!this.hasCustomResolver && !this.customWsBridgeBaseUrl) {
        const targetWsBase = this.resolveWsBridgeBaseUrl(this.loginHostValue)
        if (targetWsBase !== this.resolverWsBase) {
          this.resolverWsBase = targetWsBase
          this.resolver = createWsBridgeResolver(this.parseWsBridgeUrl(targetWsBase))
        }
        resolver = this.resolver
      } else {
        resolver = this.resolver
      }

      flow = this.flowFactory({
        resolver,
        bnetHost: this.loginHostValue,
        bnetPort: params.bncsPort ?? this.defaultBncsPort,
        itemTables: this.itemTables,
        tap: this.packetTap,
      })
    } else {
      let baseUrl: string
      if (params.realmApiBaseUrl !== undefined) {
        const normalized = normalizeExplicitRealmApiBaseUrl(params.realmApiBaseUrl)
        if (normalized === null) {
          throw new Error('OnlineSession.login: invalid realmApiBaseUrl (expected http:// or https:// without credentials)')
        }
        baseUrl = normalized
      } else {
        baseUrl = this.customRealmApiBaseUrl ?? this.resolveRealmApiUrl(this.loginHostValue)
      }
      flow = this.realmFlowFactory({
        baseUrl,
        itemTables: this.itemTables,
        tap: this.packetTap,
        ...(this.realmFetchFn !== undefined ? { fetchFn: this.realmFetchFn } : {}),
        ...(this.realmWebSocketCtor !== undefined
          ? { WebSocketCtor: this.realmWebSocketCtor }
          : {}),
      })
    }

    this.bindFlowListeners(flow)
    this.flow = flow

    try {
      if (createAccount) {
        await flow.createAccount(params.username, params.password)
      }
      await flow.login(params.username, params.password)
      const realms = await flow.listRealms()
      this.realmsValue = realms
      const chosenRealm = realms[params.realmIndex ?? 0] ?? realms[0] ?? null
      this.selectedRealmValue = chosenRealm

      const characters = await flow.enterRealm(chosenRealm?.title)
      if (this.flow !== flow) {
        throw this.sessionLostFor(flow) ?? new Error('OnlineSession.login: superseded by a newer login')
      }
      this.charactersValue = characters
      if (characters.length > 0 && !this.selectedCharValue) {
        this.selectedCharValue = characters[0]!.name
      }
      this.setPhase('lobby')
      return { realms, characters }
    } catch (err) {
      const lost = this.sessionLostFor(flow)
      if (lost) throw lost
      if (this.flow !== flow) {
        // A newer login replaced this attempt; its state belongs to the newer attempt.
        throw err
      }
      // Rejected login or account creation: the attempt's connections are closed.
      // For BncsCreateAccountError, keep disconnectReasonValue null so the in-canvas
      // PopUpOkCancel2.dc6 modal displays without a redundant DOM disconnect banner.
      this.pendingFlowClose = this.closeFlowQuietly()
      this.disconnectReasonValue =
        err instanceof BncsCreateAccountError ? null : formatBnetLoginError(err)
      this.setPhase('disconnected')
      throw err
    }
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

  private restoreWhisperTargetsToWorld(): void {
    if (this.lastIncomingWhisperTargetValue) {
      this.world.recordIncomingWhisperTarget(this.lastIncomingWhisperTargetValue)
    }
    if (this.lastOutgoingWhisperTargetValue) {
      this.world.recordOutgoingWhisperTarget(this.lastOutgoingWhisperTargetValue)
    }
  }

  private getEffectiveLastWhisperTarget(): string | null {
    return (
      this.world.lastIncomingWhisperTarget ??
      this.lastIncomingWhisperTargetValue ??
      this.world.lastOutgoingWhisperTarget ??
      this.lastOutgoingWhisperTargetValue
    )
  }

  /**
   * Enter Battle.net chat (`SID_ENTERCHAT 0x0A` / `/ws/chat` auth) on arriving in the lobby.
   * Classic BNCS flows (`notifyJoin` present) also send `SID_JOINCHANNEL (0x0C, "Diablo II", 0x05)`
   * per `Bnclient.dll 0x6ff2c62e..0x6ff2c678`; `RealmOnlineFlow` auto-joins its default channel on auth.
   */
  private async enterLobbyChat(flow: D2OnlineFlow): Promise<void> {
    if (typeof flow.enterChat !== 'function') return
    try {
      await flow.enterChat()
      if (
        this.flow === flow &&
        typeof flow.notifyJoin === 'function' &&
        typeof flow.joinChannel === 'function'
      ) {
        await flow.joinChannel('Diablo II', 0x05)
      }
    } catch (err) {
      if (this.sessionLostFor(flow)) {
        throw this.sessionLostFor(flow)!
      }
      // Best-effort: do not block lobby entry if a mock or custom flow omits enterChat.
      void err
    }
  }

  async selectCharacter(name: string): Promise<void> {
    await this.lobbyOp('selectCharacter', 'mcp', async (flow) => {
      await flow.selectCharacter(name)
      await this.enterLobbyChat(flow)
    })
    this.selectedCharValue = name
    this.mcpLoggedInChar = name
    const charMeta = this.charactersValue.find((c) => c.name === name)
    if (charMeta) {
      this.world.self.name = charMeta.name
      this.world.self.charClass = charMeta.charClass
    } else {
      this.world.self.name = name
    }
    this.syncAudioSkillPacks()
    this.hudModel.syncFromWorld()
    this.emitState()
  }

  /**
   * Ensure the selected character has been logged into the MCP realm via `0x07 MCP_CHARLOGON`
   * before sending lobby packets (`0x05 MCP_GAMELIST`, `0x06 MCP_GAMEINFO`, `0x03 MCP_CREATEGAME`,
   * `0x04 MCP_JOINGAME`). On PvPGN `d2cs`, sending lobby packets in `d2cs_conn_state_authed`
   * immediately closes the MCP socket.
   */
  private async ensureMcpCharLoggedIn(flow: D2OnlineFlow): Promise<void> {
    const targetChar = this.selectedCharValue || this.charactersValue[0]?.name || null
    if (!targetChar) return
    if (
      this.mcpLoggedInChar === null ||
      this.mcpLoggedInChar.toLowerCase() !== targetChar.toLowerCase()
    ) {
      await flow.selectCharacter(targetChar)
      this.selectedCharValue = targetChar
      this.mcpLoggedInChar = targetChar
    }
  }

  /**
   * Leave Battle.net lobby chat (`SID_LEAVECHAT 0x10`, `Bnclient.dll 0x6ff2c4a0`) when returning
   * from the lobby to character selection.
   */
  leaveLobbyChat(): void {
    const flow = this.flow
    if (flow && typeof flow.leaveChat === 'function') {
      void flow.leaveChat().catch(() => {})
    }
  }

  async sendLobbyChat(text: string): Promise<void> {
    const rewritten = rewriteLobbyChatCommand113c(
      text,
      this.getEffectiveLastWhisperTarget(),
      this.world.lang,
    )
    if (rewritten.kind === 'noop') return
    if (rewritten.kind === 'local_error') {
      const entry = this.world.addSystemChatMessage(rewritten.text, rewritten.color)
      this.hudModel.syncFromWorld()
      const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
      for (const listener of this.chatListeners) {
        listener(bncsEntry)
      }
      return
    }
    const outgoing = rewritten.text
    if (rewritten.whisperTarget) {
      this.lastOutgoingWhisperTargetValue = rewritten.whisperTarget
      this.world.recordOutgoingWhisperTarget(rewritten.whisperTarget)
    }
    if (outgoing.startsWith('/')) {
      this.outboundBncsChatLog.push(outgoing)
      if (this.outboundBncsChatLog.length > 512) {
        this.outboundBncsChatLog.shift()
      }
    }
    await this.lobbyOp('sendLobbyChat', 'bncs', (flow) => flow.sendChat(outgoing))
    // Slash commands (e.g. /ann, /w, /whoami, /friends) are BNCS server commands (`SID_CHATCOMMAND 0x0E`)
    // whose responses arrive asynchronously via `SID_CHATEVENT (0x0F)`; do not echo them as local room speech.
    if (outgoing.startsWith('/')) return
    const prevLastChatId = this.world.chatLog.at(-1)?.id ?? 0
    this.world.apply({
      type: 'Chat',
      kind: 'say',
      from: this.selectedCharValue || this.usernameValue || 'Player',
      text: outgoing,
    })
    const entry = this.world.chatLog.at(-1)
    if (entry && (entry.id ?? 0) > prevLastChatId) {
      const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
      for (const listener of this.chatListeners) {
        listener(bncsEntry)
      }
    }
  }

  /**
   * Send a Battle.net slash command (`SID_CHATCOMMAND 0x0E`, e.g. `/ann <msg>`, `/whoami`, `/f l`, `/time`)
   * from in-game chat (`D2Client.dll` `0x6fb20c27` -> `D2Multi.dll` `0x6f9db090` -> `Bnclient.dll` `0x6ff2c400`).
   */
  sendBncsChatCommand(command: string): boolean {
    const trimmed = command.trim().slice(0, CHAT_INPUT_MAX_CHARS)
    if (!trimmed) return false
    const whisperMatch = /^\/(?:whisper|msg|w|m)\s+(\S+)\s+[\s\S]+$/i.exec(trimmed)
    if (whisperMatch?.[1]) {
      const target = extractBncsReplyTarget113c(whisperMatch[1])
      if (target) {
        this.lastOutgoingWhisperTargetValue = target
        this.world.recordOutgoingWhisperTarget(target)
      }
    }
    this.outboundBncsChatLog.push(trimmed)
    if (this.outboundBncsChatLog.length > 512) {
      this.outboundBncsChatLog.shift()
    }
    if (this.flow) {
      void this.flow.sendChat(trimmed).catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err)
        const errText =
          this.world.lang === 'CHI'
            ? `戰網命令發送失敗：${reason}`
            : `Battle.net command failed: ${reason}`
        const entry = this.world.addSystemChatMessage(errText, 1)
        this.hudModel.syncFromWorld()
        const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
        for (const listener of this.chatListeners) {
          listener(bncsEntry)
        }
      })
    }
    return true
  }

  /**
   * Ingest an incoming Battle.net `SID_CHATEVENT (0x0F)` packet (e.g. `EID_BROADCAST 0x06` from `/ann`,
   * `EID_INFO 0x12`, `EID_ERROR 0x13`, `EID_WHISPER 0x04`, `EID_WHISPERSENT 0x0A`, `EID_TALK 0x05`,
   * `EID_CHANNEL 0x07`) into `ClientWorld`, `HudModel`, and `onChatMessage` listeners (`D2Client.dll` `0x6fb1fce0`).
   */
  handleBncsChatEvent(ev: BncsChatEventFormatInput, nowMs = performance.now()): ChatLogEntry | null {
    const isIncomingWhisper = ev.kind === 'whisper' || ev.eventId === 0x04
    const isOutgoingWhisper = ev.kind === 'whisperSent' || ev.eventId === 0x0a
    // In a game the event goes through D2Client.dll 0x6FB1FCE0 (jump table 0x6FB1FFD8): one finished
    // line in colour 2 or 3, or nothing. The lobby formatting below belongs to the D2Multi chat box.
    if (this.phaseValue === 'ingame' && ev.eventId !== undefined) {
      // Never allow squelched/ignored senders to display or hijack /r on the in-game system-line path.
      if (
        isIncomingWhisper &&
        ev.username &&
        (this.world.isPlayerSquelched(ev.username) || this.world.isPlayerIgnored(ev.username))
      ) {
        return null
      }
      const line = formatInGameBncsChatEvent113c(
        ev.eventId,
        ev.username ?? '',
        unwrapStormWin1252GbkString(ev.text ?? ''),
        this.world.lang,
      )
      const recordInGameTarget = (): void => {
        const replyTarget = extractBncsReplyTarget113c(ev.username ?? '')
        if (!replyTarget) return
        if (isIncomingWhisper) {
          this.lastIncomingWhisperTargetValue = replyTarget
          this.world.recordIncomingWhisperTarget(replyTarget)
        } else if (isOutgoingWhisper) {
          this.lastOutgoingWhisperTargetValue = replyTarget
          this.world.recordOutgoingWhisperTarget(replyTarget)
        }
      }
      if (!line) {
        recordInGameTarget()
        return null
      }
      const prevLastChatId = this.world.chatLog.at(-1)?.id ?? 0
      this.world.apply({ type: 'Chat', kind: 'system', eventType: 0x04, text: line.text, color: line.color }, nowMs)
      this.hudModel.syncFromWorld()
      const entry = this.world.chatLog.at(-1)
      if (entry && (entry.id ?? 0) > prevLastChatId) {
        recordInGameTarget()
        const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
        for (const listener of this.chatListeners) {
          listener(bncsEntry)
        }
        return bncsEntry
      }
      return null
    }
    const formatted = formatBncsChatEvent113c(ev, this.world.lang)
    if (!formatted) return null
    const prevLastChatId = this.world.chatLog.at(-1)?.id ?? 0
    if (formatted.kind === 'whisper') {
      this.world.apply(
        {
          type: 'Chat',
          kind: 'whisper',
          eventType: formatted.eventType,
          from: formatted.sender,
          text: formatted.rawMessage,
          color: formatted.color,
        },
        nowMs,
      )
    } else if (formatted.kind === 'say') {
      this.world.apply(
        {
          type: 'Chat',
          kind: 'say',
          from: formatted.sender,
          text: formatted.rawMessage,
          color: formatted.color,
        },
        nowMs,
      )
    } else {
      this.world.apply(
        {
          type: 'Chat',
          kind: 'system',
          eventType: formatted.eventType,
          ...(formatted.sender ? { from: formatted.sender } : {}),
          text: formatted.text,
          color: formatted.color,
        },
        nowMs,
      )
    }
    this.hudModel.syncFromWorld()
    const entry = this.world.chatLog.at(-1)
    if (entry && (entry.id ?? 0) > prevLastChatId) {
      // Only update /r reply targets once world.apply accepts the whisper (never for squelched/ignored senders).
      if (isIncomingWhisper) {
        const replyTarget = extractBncsReplyTarget113c(ev.username ?? formatted.sender)
        if (replyTarget) {
          this.lastIncomingWhisperTargetValue = replyTarget
        }
      } else if (isOutgoingWhisper) {
        const replyTarget = extractBncsReplyTarget113c(ev.username ?? formatted.sender)
        if (replyTarget) {
          this.lastOutgoingWhisperTargetValue = replyTarget
        }
      }
      const bncsEntry: ChatLogEntry = {
        ...entry,
        source: 'bncs',
        ...(formatted.channelName ? { channelName: formatted.channelName } : {}),
      }
      for (const listener of this.chatListeners) {
        listener(bncsEntry)
      }
      return bncsEntry
    }
    return null
  }

  async listGames(
    filter = '',
    options?: {
      readonly flags?: number | undefined
      readonly onGame?: ((game: GameListEntry, games: readonly GameListEntry[]) => void) | undefined
    },
  ): Promise<readonly GameListEntry[]> {
    return await this.lobbyOp('listGames', 'mcp', async (flow) => {
      await this.ensureMcpCharLoggedIn(flow)
      const games = await flow.listGames(filter, {
        flags: options?.flags,
        onGame: (game, partialGames) => {
          this.gamesValue = [...partialGames]
          this.emitState()
          options?.onGame?.(game, this.gamesValue)
        },
      })
      this.gamesValue = games
      this.emitState()
      return games
    })
  }

  async getGameInfo(name: string): Promise<GameInfoDetail> {
    return await this.lobbyOp('getGameInfo', 'mcp', async (flow) => {
      await this.ensureMcpCharLoggedIn(flow)
      return await flow.getGameInfo(name)
    })
  }

  /**
   * Create & join or join an existing D2GS game, binding the `GameServerAdapter` to `ClientWorld`.
   */
  async enterGame(
    request:
      | { readonly mode: 'create'; readonly spec: GameCreateSpec }
      | { readonly mode: 'join'; readonly name: string; readonly password?: string | undefined },
  ): Promise<GameServerAdapter> {
    if (
      this.mapService &&
      typeof (this.mapService as { ensureLoaded?: () => Promise<unknown> }).ensureLoaded ===
        'function'
    ) {
      await (this.mapService as { ensureLoaded: () => Promise<unknown> }).ensureLoaded()
    }
    const isLocalStandalone = !this.flow && this.localCharacterContext !== null
    let effectiveSpec: GameCreateSpec | undefined
    if (request.mode === 'create') {
      if (isLocalStandalone) {
        effectiveSpec =
          this.persistedPlayersCount !== null &&
          this.persistedPlayersCount >= 1 &&
          this.persistedPlayersCount <= 8 &&
          request.spec.playersX === undefined
            ? { ...request.spec, playersX: this.persistedPlayersCount }
            : request.spec
      } else if (request.spec.playersX !== undefined) {
        const { playersX: _ignored, ...realmSpec } = request.spec
        effectiveSpec = realmSpec
      } else {
        effectiveSpec = request.spec
      }
    }
    if (isLocalStandalone && effectiveSpec?.playersX !== undefined) {
      getLocalLobbyProvider()?.setPersistedPlayersX?.(effectiveSpec.playersX)
    }
    if (!this.flow && this.localCharacterContext) {
      const localLobby = getLocalLobbyProvider()
      if (localLobby) {
        const charName =
          this.selectedCharValue || this.localCharacterContext.selectedName || this.world.self.name
        const targetGameName = request.mode === 'create' ? effectiveSpec!.name : request.name
        const adapter = await localLobby.enterGame({
          mode: request.mode,
          charName,
          gameName: targetGameName,
          name: targetGameName,
          difficulty: effectiveSpec?.difficulty ?? this.world.difficulty,
          playersX: effectiveSpec?.playersX ?? this.persistedPlayersCount ?? undefined,
          spec: effectiveSpec,
        })
        const refreshedChars = await localLobby.listCharacters()
        const nextLocalCtx: NonNullable<AttachGameServerOptions['localCharacter']> = {
          characters: refreshedChars.length > 0 ? refreshedChars : this.localCharacterContext.characters,
          selectedName: charName,
          writeProgression: this.localCharacterContext.writeProgression,
        }
        this.activeGameNameValue = targetGameName
        this.attachGameServer(adapter, { localCharacter: nextLocalCtx })
        this.emitState()
        return adapter
      }
    }
    return await this.lobbyOp('enterGame', 'mcp', async (flow) => {
      await this.ensureMcpCharLoggedIn(flow)
      const charName = this.selectedCharValue || this.world.self.name
      const host = this.loginHostValue || this.defaultHost
      const targetGameName = request.mode === 'create' ? effectiveSpec!.name : request.name
      if (charName && this.leaseStorage) {
        const conflict = findConflictingCharacterLease(
          this.leaseStorage,
          host,
          charName,
          this.tabId,
        )
        if (conflict) {
          const dupErr = new DuplicateCharacterLoginError(charName, conflict.gameName)
          this.disconnectReasonValue = dupErr.message
          this.setPhase('lobby')
          throw dupErr
        }
      }
      this.acquireOrRefreshActiveCharLease(targetGameName)
      this.setPhase('entering-game')
      this.resetForGameInit()
      try {
        let adapter: GameServerAdapter
        const enteredPassword =
          request.mode === 'create'
            ? (effectiveSpec!.password ?? '').trim()
            : (request.password ?? '').trim()
        if (request.mode === 'create') {
          await flow.createGame(effectiveSpec!)
          adapter = await flow.joinGame(effectiveSpec!.name, effectiveSpec!.password ?? '')
        } else {
          adapter = await flow.joinGame(request.name, request.password ?? '')
        }

        this.activeGameNameValue = targetGameName
        this.acquireOrRefreshActiveCharLease(targetGameName)
        if (typeof flow.leaveChat === 'function') {
          void flow.leaveChat().catch(() => {})
        }
        if (typeof flow.notifyJoin === 'function') {
          void flow.notifyJoin(targetGameName, enteredPassword).catch(() => {})
        }
        this.attachGameServer(adapter)
        return adapter
      } catch (err) {
        this.releaseActiveCharLease()
        if (!this.sessionLostFor(flow)) {
          // Game creation/join refused while BNCS/MCP stay up (1.13c stays in the lobby).
          this.disconnectReasonValue = formatLobbyGameEnterError(err, charName)
          this.setPhase('lobby')
        }
        throw err
      }
    })
  }

  /**
   * Attach a live or mock `GameServerAdapter` directly to this session.
   *
   * Without an online flow (Single Player `LocalLoopbackAdapter`, replay harness, tests) the attach
   * starts a new game lifecycle, so it runs the same 1.13c game-init reset as `enterGame` every time a
   * new adapter is attached — also after `leaveGame` already cleared the previous adapter.
   * `options.localCharacter` binds the Single Player character so `completeGame` works offline.
   */
  attachGameServer(adapter: GameServerAdapter, options?: AttachGameServerOptions): void {
    const reattach = this.gameAdapter === adapter
    this.detachGameServerListeners()
    const local = options?.localCharacter
    if (local) {
      if (this.flow) {
        throw new Error(
          'OnlineSession.attachGameServer: a local character context needs a standalone (offline) session',
        )
      }
      const selected = local.characters.find((c) => c.name === local.selectedName)
      if (!selected) {
        throw new Error(
          `OnlineSession.attachGameServer: local character "${local.selectedName}" is not in the local character list`,
        )
      }
      this.charactersValue = [...local.characters]
      this.selectedCharValue = selected.name
      this.localProgressionWriter = local.writeProgression
      this.localCharacterContext = local
      if (!this.activeGameNameValue) {
        this.activeGameNameValue = `${selected.name}1`
      }
      this.world.self.name = selected.name
      this.world.self.charClass = selected.charClass
    } else if (!this.flow && !reattach) {
      this.localProgressionWriter = null
      this.localCharacterContext = null
    }
    if (!this.flow) {
      // A standalone adapter (single player, replay harness or tests) starts its own session lifecycle.
      if (!reattach) {
        this.resetForGameInit()
      }
      this.sessionLostValue = null
      this.lostFlow = null
    }
    if (!reattach) {
      this.appliedPersistedPlayersForGame = false
      this.c2sDedupe.reset()
      this.seedClassicEndgameFlagsFromSelectedChar()
    }
    this.rateLimiter.reset()
    this.gameAdapter = adapter
    this.world.gameType = this.localCharacterContext !== null && this.flow === null ? 0 : 3
    this.disconnectReasonValue = null
    this.activeDisconnectErrorValue = null
    this.setPhase('ingame')

    this.unsubGameEvent = adapter.onEvent((ev) => {
      this.handleServerEvent(ev)
    })

    if (!reattach) {
      applyPersistedPlayersToCurrentGame(this.asEventHost())
    }

    if (typeof adapter.onClose === 'function') {
      this.unsubGameClose = adapter.onClose((reason: CloseReason) => {
        if (this.gameAdapter !== adapter) return
        // Our own LeaveGame (C2S 0x69 / local save-and-exit) closing the game is not a lost session.
        if (this.leavingAdapter === adapter) return
        if (this.phaseValue === 'ingame' || this.phaseValue === 'entering-game') {
          // D2Client.dll 0x6FAF355A (`SetDisconnectError`): when Classic endgame (`[0x6FBCC388] != 0`)
          // or Expansion completion (`[0x6FBCC3B0] != 0`) is armed, suppress disconnect error alerts
          // and transition cleanly through the post-game victory screen flow (`0x6FAF51E3`).
          if (this.world.questLog.classicEndgameTitleFlag || this.pendingGameCompletionValue !== null) {
            void this.leaveGame()
            return
          }
          const technical =
            reason.kind === 'error'
              ? `D2GS game connection error: ${reason.error.message}`
              : reason.kind === 'remote'
                ? `D2GS game connection closed by server${reason.code !== undefined ? ` (code ${reason.code})` : ''}`
                : 'D2GS game connection closed'
          if (this.flow !== null && this.flow.state !== 'closed') {
            this.handleGameDisconnectError({
              errorCode: DISCONNECT_ERROR_INTERRUPTED_CODE_113C,
              cause: reason.kind === 'error' ? 'error' : 'closed',
              technical,
            })
          } else {
            this.handleSessionLost({
              session: 'd2gs',
              cause: reason.kind === 'error' ? 'error' : 'closed',
              technical,
            })
          }
        }
      })
    } else {
      this.unsubGameClose = null
    }

    if (typeof adapter.onControl === 'function') {
      this.unsubGameControl = adapter.onControl((ctrl) => {
        if (this.gameAdapter !== adapter) return
        if (typeof ctrl.paused === 'boolean') {
          this.setWorldPaused(ctrl.paused)
        }
      })
      if (typeof adapter.lastControl?.paused === 'boolean') {
        this.setWorldPaused(adapter.lastControl.paused)
      }
    } else {
      this.unsubGameControl = null
    }
  }

  /**
   * 1.13c game-init reset shared by every game entry (`enterGame` online, standalone `attachGameServer`
   * for Single Player / replay): clears the client world and every per-game client subsystem while the
   * selected character's name and class survive.
   */
  private resetForGameInit(): void {
    const savedName = this.world.self.name
    const savedClass = this.world.self.charClass
    if (this.world.lastIncomingWhisperTarget) {
      this.lastIncomingWhisperTargetValue = this.world.lastIncomingWhisperTarget
    }
    if (this.world.lastOutgoingWhisperTarget) {
      this.lastOutgoingWhisperTargetValue = this.world.lastOutgoingWhisperTarget
    }
    this.world.reset()
    this.restoreWhisperTargetsToWorld()
    this.worldPausedValue = false
    this.worldPauseStartMs = null
    this.worldPausedAccumMs = 0
    this.lastWorldRenderNowMs = null
    this.lastObjectLightBuildFrame = 0
    this.environmentValue = Environment.alloc()
    this.clientActLoaded = false
    this.pendingPreAssignHandshake = null
    this.activeDisconnectErrorValue = null
    this.weather.onGameInit()
    this.audioRuntime.gameInit()
    this.hudModel.resetTrackedMonsters()
    this.hudManager.disconnecting = false
    this.hudManager.worldPanels.resetNpcGossipRotation()
    this.hudManager.soundChaosDebug = false
    this.hudManager.resetForInitUi()
    this.commandMapper.resetInputState()
    this.commandMapper.assists.resetForNewGame()
    this.questFx.resetForNewGame()
    this.knownAreaIds.clear()
    this.lastSyncedAreaId = 0
    this.appliedPersistedPlayersForGame = false
    this.c2sDedupe.reset()
    this.world.self.name = savedName
    this.world.self.charClass = savedClass
    this.syncAudioSkillPacks()
    this.predictor.setPosition(0, 0)
    this.interpolator.clear()
    this.hudModel.syncFromWorld()
  }

  /**
   * The completion recorded by the last S2C `0x61 07` (Baal's portal), handed to the frontend once.
   * `null` when no game was completed since the last call.
   */
  takeGameCompletion(): GameCompletion113c | null {
    const completion = this.pendingGameCompletionValue
    this.pendingGameCompletionValue = null
    return completion
  }

  /**
   * S2C `0x61 07` after the Bink `D2X_OUT` video: D2Client `0x6fb39e4d` flags the game as completed and
   * `0x6faf2850` sends C2S `0x69` LeaveGame. After the game loop, `0x6faf52b3` rewrites the cached character
   * progression and decides whether the victory screen `0x6faf3a70` runs (`computeGameCompletion113c`).
   */
  private completeGame(): void {
    const name = this.selectedCharValue
    const character = name === null ? undefined : this.charactersValue.find((c) => c.name === name)
    if (!character) {
      this.handleUnexpectedDisconnect(
        `S2C 0x61 7 (game completed): no realm character summary for ${name ?? '(no character selected)'}`,
      )
      return
    }
    if (character.progression === undefined) {
      this.handleUnexpectedDisconnect(
        `S2C 0x61 7 (game completed): realm character summary for ${character.name} has no progression`,
      )
      return
    }
    const completion = computeGameCompletion113c(this.world.difficulty, {
      name: character.name,
      charClass: character.charClass,
      hardcore: character.hardcore,
      expansion: character.expansion,
      progression: character.progression,
    })
    // 0x6faf52fd writes the new progression into the client's cached character info.
    this.charactersValue = this.charactersValue.map((c) =>
      c === character ? { ...c, progression: completion.newProgression } : c,
    )
    this.pendingGameCompletionValue = completion
    // Single Player: the cached char info is the local `.d2s` header, so the rewrite is persisted once the
    // local game has been saved and closed (realm characters are persisted by the realm instead).
    const writeProgression = this.localProgressionWriter
    void this.leaveGame(
      writeProgression
        ? () => writeProgression(character.name, completion.newProgression)
        : undefined,
    )
  }

  /**
   * Leave the active D2GS game and return to lobby (or idle if standalone).
   *
   * This is the intentional exit (save-and-exit, C2S `0x69` LeaveGame, game completion): the adapter
   * closing as a consequence is never reported as a lost session. `afterGameClosed` runs after the game
   * connection is closed (and the local game saved) but before the phase change is published.
   */
  /**
   * Seeds `QuestLogState.classicEndgameTitleBits` (`WORD [pGameInfo + 0x1EB]`) from the currently
   * selected character's flags & progression on game entry so `0x6FAF2BD0` preserves low/upper flags.
   */
  private seedClassicEndgameFlagsFromSelectedChar(): void {
    const name = this.selectedCharValue
    const character = name === null ? undefined : this.charactersValue.find((c) => c.name === name)
    if (!character) return
    const flagsWord = packCharacterFlagsWord113c({
      hardcore: character.hardcore,
      expansion: character.expansion,
      progression: character.progression,
    })
    this.world.questLog.seedClassicEndgameFlags113c(flagsWord)
  }

  /**
   * `D2Client.dll 0x6FAF2BD0` (`TriggerClassicEndgame`): immediately writes updated Classic
   * progression `((classicEndgameTitleBits >> 8) & 0x1f)` (`(difficulty + 1) * 4`) back into the
   * cached character info when S2C `0x5D` (`flags & 2`, quest 23) fires on a Classic character.
   */
  onClassicEndgameTriggered(): void {
    const name = this.selectedCharValue
    const character = name === null ? undefined : this.charactersValue.find((c) => c.name === name)
    if (!character) return
    const newProg = (this.world.questLog.classicEndgameTitleBits >> 8) & 0x1f
    if (newProg > 0 && character.progression !== newProg) {
      this.charactersValue = this.charactersValue.map((c) =>
        c === character ? { ...c, progression: newProg } : c,
      )
    }
  }

  /**
   * `D2Client.dll 0x6FB5C530` (`SaveCharacterD2S`): updates the cached character entry from the
   * extracted `u16` `WORD [pGameInfo + 0x1EB]` flags/progression word (`+0x18` for `version <= 0x5B`,
   * `+0x24` for `version > 0x5B`) and forwards the validated `.d2s` payload to `onSaveCharacterD2s`.
   */
  onCompletedSaveD2s(bytes: Uint8Array, flagsWord: number): void {
    const charName = this.selectedCharValue ?? (this.world.self.name || '')
    if (!charName) return
    const word = flagsWord & 0xffff
    const character = this.charactersValue.find((c) => c.name === charName)
    if (character) {
      const nextHardcore = (word & 0x04) !== 0
      const nextDead = (word & 0x08) !== 0
      const nextExpansion = (word & 0x20) !== 0
      const nextLadder = (word & 0x40) !== 0
      const nextProgression = (word >> 8) & 0x1f
      if (
        character.hardcore !== nextHardcore ||
        character.dead !== nextDead ||
        character.expansion !== nextExpansion ||
        character.ladder !== nextLadder ||
        character.progression !== nextProgression
      ) {
        this.charactersValue = this.charactersValue.map((c) =>
          c === character
            ? {
                ...c,
                hardcore: nextHardcore,
                dead: nextDead,
                expansion: nextExpansion,
                ladder: nextLadder,
                progression: nextProgression,
              }
            : c,
        )
      }
    }
    if (this.onSaveCharacterD2sSink !== null) {
      void this.onSaveCharacterD2sSink(charName, bytes, word)
    }
  }

  /**
   * Builds and records the Classic victory-screen completion (`0x6FAF51E3..0x6FAF5287 -> 0x6FAF3A70`)
   * when exiting a game with `classicEndgameTitleFlag` (`[0x6FBCC388]`) set.
   */
  private prepareClassicEndgameCompletionOnLeave(): (() => void) | undefined {
    if (this.pendingGameCompletionValue !== null || !this.world.questLog.classicEndgameTitleFlag) {
      return undefined
    }
    this.world.questLog.classicEndgameTitleFlag = false
    const diff = this.world.difficulty
    if (!Number.isInteger(diff) || diff < 0 || diff > 2) {
      return undefined
    }
    const name = this.selectedCharValue ?? (this.world.self.name || null)
    const character = name === null ? undefined : this.charactersValue.find((c) => c.name === name)
    const bits = this.world.questLog.classicEndgameTitleBits
    const charSummary = character
      ? {
          name: character.name,
          charClass: character.charClass,
          hardcore: character.hardcore,
          expansion: false,
          progression: character.progression ?? ((bits >> 8) & 0x1f),
        }
      : {
          name: name ?? '',
          charClass: (this.world.self.charClass ?? 0) as GameCompletionCharacter['charClass'],
          hardcore: (bits & 0x04) !== 0,
          expansion: false,
          progression: (bits >> 8) & 0x1f,
        }
    const completion = computeClassicGameCompletion113c(diff, charSummary)
    if (character) {
      this.charactersValue = this.charactersValue.map((c) =>
        c === character ? { ...c, progression: completion.newProgression } : c,
      )
    }
    this.pendingGameCompletionValue = completion
    const writeProgression = this.localProgressionWriter
    return writeProgression && charSummary.name
      ? () => writeProgression(charSummary.name, completion.newProgression)
      : undefined
  }

  async leaveGame(afterGameClosed?: () => void): Promise<void> {
    const classicAfterClosed = this.prepareClassicEndgameCompletionOnLeave()
    const combinedAfterClosed =
      afterGameClosed || classicAfterClosed
        ? () => {
            classicAfterClosed?.()
            afterGameClosed?.()
          }
        : undefined
    const flow = this.flow
    const adapter = this.gameAdapter
    this.leavingAdapter = adapter
    this.releaseActiveCharLease()
    this.detachGameServerListeners()
    this.hudManager.disconnecting = true
    if (this.hudManager.chatInputOpen) {
      this.hudManager.chatInputOpen = false
      this.hudManager.chatInputText = ''
      this.hudManager.onCloseChatInput?.()
    }
    this.hudModel.closeAllPanels()
    this.hudManager.closeAllPanels()
    this.minimap?.closeSinglePlayerMapSession113c()
    // 1.13c D2Client 0x6FB70250 -> 0x6FB7035A (UI_ShutdownOnGameLeave): persist "Always Run" pref across sessions.
    try {
      this.settingsStore.set({ alwaysRun: Boolean(this.hudManager.isRunning) })
    } catch {
      // Ignore storage persistence errors on leave
    }
    try {
      if (flow && flow.state === 'ingame') {
        try {
          await flow.leaveToLobby()
        } catch {
          // Ignore close errors on leave
        }
      } else if (adapter) {
        try {
          if (typeof adapter.leave === 'function') {
            adapter.leave()
          } else if (typeof (adapter as any).disconnect === 'function') {
            ;(adapter as any).disconnect()
          }
        } catch {
          // Ignore close errors on leave
        }
      }
    } finally {
      if (this.leavingAdapter === adapter) this.leavingAdapter = null
    }
    this.gameAdapter = null
    this.activeGameNameValue = null
    this.lastSyncedAreaId = 0
    this.appliedPersistedPlayersForGame = false
    this.c2sDedupe.reset()
    let afterGameClosedError: unknown = null
    try {
      combinedAfterClosed?.()
    } catch (err) {
      afterGameClosedError = err
    }
    if (!flow) this.localProgressionWriter = null
    this.clearActiveGameWorldState()
    // `leaveToLobby` reports a BNCS/MCP loss deferred during the game; that already ended the session.
    if (flow && this.sessionLostFor(flow)) return
    this.setPhase(flow ? 'lobby' : 'idle')
    if (flow && this.flow === flow) {
      void this.enterLobbyChat(flow).catch(() => {})
    }
    if (afterGameClosedError !== null) throw afterGameClosedError
  }

  /**
   * Release all in-game units, ground items, missiles, motion states, collision caches, and HUD
   * world overlays when exiting a game or losing the session, while preserving selected character
   * identity (`name`, `charClass`, `difficulty`) for lobby/victory screens.
   */
  private clearActiveGameWorldState(): void {
    const savedName = this.world.self.name
    const savedClass = this.world.self.charClass
    const savedDifficulty = this.world.difficulty
    if (this.world.lastIncomingWhisperTarget) {
      this.lastIncomingWhisperTargetValue = this.world.lastIncomingWhisperTarget
    }
    if (this.world.lastOutgoingWhisperTarget) {
      this.lastOutgoingWhisperTargetValue = this.world.lastOutgoingWhisperTarget
    }
    this.minimap?.closeSinglePlayerMapSession113c()
    this.world.reset()
    this.restoreWhisperTargetsToWorld()
    this.clientActLoaded = false
    this.pendingPreAssignHandshake = null
    this.world.self.name = savedName
    this.world.self.charClass = savedClass
    this.world.difficulty = savedDifficulty
    // 1.13c D2Client 0x6FB6F850: re-apply persisted user prefs after world.reset() so multi-game reuse stays synced.
    const persistedPrefs = this.settingsStore.get()
    if (typeof persistedPrefs.alwaysRun === 'boolean') {
      this.hudManager.isRunning = persistedPrefs.alwaysRun
      this.world.self.runMode = persistedPrefs.alwaysRun
    }
    if (typeof persistedPrefs.popupHirelingDisabled === 'boolean') {
      this.world.popupHirelingDisabled = persistedPrefs.popupHirelingDisabled
    }
    if (typeof persistedPrefs.showHpText === 'boolean' || typeof persistedPrefs.showMpText === 'boolean') {
      this.hudManager.globes.restorePersistedTextPins113c({
        ...(typeof persistedPrefs.showHpText === 'boolean' ? { showHpText: persistedPrefs.showHpText } : {}),
        ...(typeof persistedPrefs.showMpText === 'boolean' ? { showMpText: persistedPrefs.showMpText } : {}),
      })
    }
    this.predictor.setPosition(0, 0)
    this.interpolator.clear()
    this.knownAreaIds.clear()
    this.cachedCollisionView = null
    this.cachedCollisionViewAreaId = -1
    this.cachedCollisionViewSubX = Number.NaN
    this.cachedCollisionViewSubY = Number.NaN
    this.cachedCollisionRevealedAreas = null
    this.prefetchedGateForAreaId = -1
    this.hudManager.groundItemLabelBoxes = []
    this.hudManager.groundItemBeams = []
    this.hudManager.hoveredNpcLabel = null
    this.hudManager.overheadSpeechBubbles = []
    this.hudManager.targetMonster = null
    this.hudModel.resetTrackedMonsters()
    this.hudManager.worldPanels.resetNpcGossipRotation()
    this.hudManager.soundChaosDebug = false
    this.hudManager.resetVitalSmoothers()
  }

  /**
   * End the session on purpose: close every connection and transition to `'disconnected'` with
   * exactly `reason`. Routed through the same session-loss path so the UI returns to the login screen.
   */
  async disconnect(reason = 'Disconnected by user'): Promise<void> {
    this.handleSessionLost({ session: 'client', cause: 'local', technical: reason, reason })
    await this.pendingFlowClose
  }

  /**
   * Run a pre-game operation that needs a live BNCS/MCP session.
   */
  private async lobbyOp<T>(
    op: string,
    required: 'bncs' | 'mcp',
    fn: (flow: D2OnlineFlow) => Promise<T>,
  ): Promise<T> {
    const flow = this.flow
    if (!flow || this.sessionLostValue) {
      throw this.handleSessionLost({
        session: required,
        cause: 'not_connected',
        technical: `${LOBBY_SESSION_LABEL[required]} session is not connected for ${op}`,
      })
    }
    try {
      return await fn(flow)
    } catch (err) {
      throw this.sessionLostFor(flow) ?? err
    }
  }

  /** The handled loss if it ended `flow`'s lifecycle. */
  private sessionLostFor(flow: D2OnlineFlow): SessionLostError | null {
    return this.sessionLostValue && this.lostFlow === flow ? this.sessionLostValue : null
  }

  /**
   * Single place where a session ends. Idempotent per session lifecycle.
   */
  private handleSessionLost(input: {
    readonly session: OnlineSessionLostSource
    readonly cause: OnlineSessionLostCause
    readonly technical: string
    readonly reason?: string | undefined
  }): SessionLostError {
    // D2Client.dll 0x6FAF355A (`SetDisconnectError`): suppress D2GS disconnect loss when Classic
    // endgame (`[0x6FBCC388] != 0`) or Expansion completion (`[0x6FBCC3B0] != 0`) is armed.
    if (
      input.session === 'd2gs' &&
      (this.world.questLog.classicEndgameTitleFlag || this.pendingGameCompletionValue !== null)
    ) {
      void this.leaveGame()
      return new SessionLostError({
        reason: input.reason ?? input.technical,
        session: input.session,
        cause: input.cause,
        technical: input.technical,
      })
    }
    if (this.sessionLostValue) return this.sessionLostValue
    this.activeDisconnectErrorValue = null
    this.releaseActiveCharLease()
    const event: OnlineSessionLostEvent = {
      reason: input.reason ?? formatSessionLostReason(input.session, input.cause, input.technical),
      session: input.session,
      cause: input.cause,
      technical: input.technical,
    }
    const error = new SessionLostError(event)
    this.sessionLostValue = error
    this.lostFlow = this.flow

    if (input.session === 'd2gs' && input.cause === 'error') {
      this.recordD2gsErrorDisconnect(input.technical)
    }

    this.detachGameServerListeners()
    const adapter = this.gameAdapter
    this.gameAdapter = null
    this.localProgressionWriter = null
    this.localCharacterContext = null
    this.activeGameNameValue = null
    this.lastSyncedAreaId = 0
    if (adapter && !this.flow) {
      // No flow owns this adapter (standalone attach), so release its connection here.
      try {
        adapter.leave()
      } catch {
        // Already closed.
      }
    }
    this.pendingFlowClose = this.closeFlowQuietly()
    this.hudManager.disconnecting = true
    if (this.hudManager.chatInputOpen) {
      this.hudManager.chatInputOpen = false
      this.hudManager.chatInputText = ''
      this.hudManager.onCloseChatInput?.()
    }
    this.hudModel.closeAllPanels()
    this.hudManager.closeAllPanels()
    if (this.minimap) this.minimap.visible = false
    this.minimap?.closeSinglePlayerMapSession113c()
    // 1.13c D2Client 0x6FB70250 -> 0x6FB7035A (UI_ShutdownOnGameLeave): persist "Always Run" pref across sessions.
    try {
      this.settingsStore.set({ alwaysRun: Boolean(this.hudManager.isRunning) })
    } catch {
      // Ignore storage persistence errors on leave
    }
    this.clearActiveGameWorldState()

    this.disconnectReasonValue = event.reason
    this.setPhase('disconnected')
    for (const listener of [...this.sessionLostListeners]) {
      listener(event)
    }
    for (const listener of [...this.disconnectListeners]) {
      listener(event.reason)
    }
    return error
  }

  // ─── Local Player Server Position & Level Navigation (D2Client 1.13c) ───

  private cachedCollisionViewAreaId = -1
  private cachedCollisionViewSubX = Number.NaN
  private cachedCollisionViewSubY = Number.NaN
  private cachedCollisionRevealedAreas: readonly number[] | null = null
  private cachedCollisionView: LevelView | null = null
  private prefetchedGateForAreaId = -1
  private lastSyncedAreaId = 0

  private verifyLocalPlayerPosition(x: number, y: number, source: ServerPositionSource): void { verifyLocalPlayerPosition(this.asNavHost(), x, y, source) }
  private isSubTileBlockedInView(activeView: LevelView, subX: number, subY: number): boolean { return isSubTileBlockedInView(activeView, subX, subY) }
  private isSubTileMissileBlockedInView(activeView: LevelView, subX: number, subY: number, collideType = 3): boolean { return isSubTileMissileBlockedInView(activeView, subX, subY, collideType) }
  private isSubTileCollisionMaskBlockedInView(activeView: LevelView, subX: number, subY: number, maskBits: number): boolean { return isSubTileCollisionMaskBlockedInView(activeView, subX, subY, maskBits) }
  private prefetchGateNeighbourLevels(view: LevelView): void { prefetchGateNeighbourLevels(this.asNavHost(), view) }
  private resolveNeighbourLevelViews(primaryView: LevelView | null | undefined): readonly LevelView[] { return resolveNeighbourLevelViews(this.asNavHost(), primaryView) }
  private applyViewRetention(primaryView: LevelView, neighbours: readonly LevelView[]): void { applyViewRetention(this.asNavHost(), primaryView, neighbours) }
  private resolveCollisionLevelView(): LevelView | null | undefined { return resolveCollisionLevelView(this.asNavHost()) }
  private getCandidateAreaIds(): number[] { return getCandidateAreaIds(this.asNavHost()) }
  private pruneMissingInterpolatorEntities(): void { pruneMissingInterpolatorEntities(this.asNavHost()) }
  private resolveReassignWeatherArg(ev: Extract<ServerEvent, { type: 'UnitReassign' }>): 0 | 1 | null { return resolveReassignWeatherArg(this.asEventHost(), ev) }
  private unitKnownByRawType(rawUnitType: number, id: number): boolean { return unitKnownByRawType(this.asEventHost(), rawUnitType, id) }
  private syncActiveAreaFromPlayerPosition(options?: { readonly emitHudSync?: boolean }): LevelView | null { return syncActiveAreaFromPlayerPosition(this.asNavHost(), options) }
  private resolveSceneAmbient(levelView: LevelView, playerSubX: number, playerSubY: number): SceneAmbientState { return resolveSceneAmbient(this.asNavHost(), levelView, playerSubX, playerSubY) }
  private runStateSetFunctions(ev: Extract<ServerEvent, { type: 'StateSet' }>): void { runStateSetFunctions(this.asNavHost(), ev) }
  private resolveUnitRoomLevelId(ref: { readonly unitType: UnitType; readonly id: number }): number | null { return resolveUnitRoomLevelId(this.asNavHost(), ref) }
  private findStoneAlphaNearLocalPlayer(): { readonly x: number; readonly y: number } | null { return findStoneAlphaNearLocalPlayer(this.asNavHost()) }
  private startNihlathakShowIfNear(): void { startNihlathakShowIfNear(this.asNavHost()) }
  private findObjectNearLocalPlayer(classId: number): ClientUnit | null { return findObjectNearLocalPlayer(this.asNavHost(), classId) }
  private findObjectNearSubTile(px: number, py: number, classId: number): ClientUnit | null { return findObjectNearSubTile(this.asNavHost(), px, py, classId) }
  private spawnHoradricStaffIfOrificeNear(): void { spawnHoradricStaffIfOrificeNear(this.asNavHost()) }
  private spawnHellforgeShowIfForgeNear(): void { spawnHellforgeShowIfForgeNear(this.asNavHost()) }
  private spawnTaintedSunShowIfAltarNear(): void { spawnTaintedSunShowIfAltarNear(this.asNavHost()) }
  private spawnAnyaRescueShowIfAnyaNear(): void { spawnAnyaRescueShowIfAnyaNear(this.asNavHost()) }
  private spawnDiabloAppearsIfInChaosSanctuary(): void { spawnDiabloAppearsIfInChaosSanctuary(this.asNavHost()) }
  private isLocalPlayerInTown(): boolean | null { return isLocalPlayerInTown(this.asNavHost()) }
  private isSubTileInTown(subX: number, subY: number): boolean { return isSubTileInTown(this.asNavHost(), subX, subY) }

  // ─── Outbound ClientCommand Dispatch ─────────────────────────

  /**
   * Dispatch a `ClientCommand` through `OutboundRateLimiter` (used by `HudModel` and direct API callers).
   */
  dispatchCommand(cmd: ClientCommand | Record<string, any>, nowMs = performance.now()): boolean {
    return dispatchSessionCommand(this.asEventHost(), cmd, nowMs)
  }

  /**
   * Alias for `dispatchCommand` used by input/HUD callers.
   */
  sendCommand(cmd: ClientCommand | Record<string, any>, nowMs = performance.now()): boolean {
    return this.dispatchCommand(cmd, nowMs)
  }

  /** Recent in-game chat input lines for `ArrowUp` / `ArrowDown` recall (max 32). */
  readonly chatInputHistory: string[] = []
  chatInputHistoryIndex = 0
  private lastResyncNetworkAtMs = -Infinity

  /**
   * Refresh frontend input/HUD display state, snap local movement predictor & camera to the
   * latest known server position, and (when in-game, throttled to 1000ms) request authoritative
   * server position resync via C2S `0x4B RequestEntityUpdate` (D2Game `Rcv0x4B_RequestEntityUpdate`
   * `0x6FCEC6E0` -> S2C `0x15 ReassignPlayer`).
   */
  refreshDisplayAndResync(nowMs: number = performance.now()): {
    readonly sentNetworkResync: boolean
  } {
    this.commandMapper.resetInputState()
    if (this.world.self.x > 0 && this.world.self.y > 0) {
      this.predictor.setPosition(this.world.self.x, this.world.self.y)
      this.camera.snapTo(this.world.self.x, this.world.self.y)
      this.syncActiveAreaFromPlayerPosition({ emitHudSync: true })
    }
    this.hudModel.syncFromWorld()
    this.hudManager.refreshDisplayState(nowMs)

    let sentNetworkResync = false
    if (
      this.phaseValue === 'ingame' &&
      this.gameAdapter !== null &&
      nowMs - this.lastResyncNetworkAtMs >= 1000
    ) {
      this.lastResyncNetworkAtMs = nowMs
      // 1.13c D2Client.dll 0x6FADB1E0..0x6FADB240 (Issue #1712):
      // C2S 0x4B RequestEntityUpdate is NEVER sent for the local player (`cmp [0x6FBCBBFC], esi ; je` @ 0x6FADB1EC);
      // it is only sent for non-local units (e.g. non-local merc or units with unit+0xC4 bit 0x00800000 & unit+0xC8 bit 0x20).
      const selfUnitId = this.world.self.unitId || this.world.selfId || 0
      const sentKeys = new Set<string>()
      const mercUnitId = this.world.merc?.mercId || this.world.self.mercId || 0
      if (mercUnitId > 0 && !this.world.merc?.isDead) {
        this.dispatchCommand(
          { type: 'RequestEntityUpdate', unitType: 1, unitId: mercUnitId },
          nowMs,
        )
        sentKeys.add(`1:${mercUnitId}`)
        sentNetworkResync = true
      }
      for (const u of this.world.units.values()) {
        if (u.unitType === 'player' && u.id === selfUnitId) {
          continue
        }
        const uAny = u as { flags?: number; flagsEx?: number }
        if (((uAny.flags ?? 0) & 0x00800000) !== 0 && ((uAny.flagsEx ?? 0) & 0x00000020) !== 0) {
          uAny.flags = (uAny.flags! & ~0x00800000) >>> 0
          uAny.flagsEx = (uAny.flagsEx! & ~0x00000020) >>> 0
          const uTypeId =
            u.unitType === 'player'
              ? 0
              : u.unitType === 'monster'
                ? 1
                : u.unitType === 'object'
                  ? 2
                  : u.unitType === 'missile'
                    ? 3
                    : u.unitType === 'item'
                      ? 4
                      : 5
          const key = `${uTypeId}:${u.id}`
          if (!sentKeys.has(key)) {
            this.dispatchCommand(
              { type: 'RequestEntityUpdate', unitType: uTypeId, unitId: u.id },
              nowMs,
            )
            sentKeys.add(key)
            sentNetworkResync = true
          }
        }
      }
    }

    return { sentNetworkResync }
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
    return navigateSessionChatInputHistory(this.asEventHost(), direction)
  }

  /**
   * Parse and execute an in-game chat input line (`Enter` key bar).
   */
  submitChatInput(rawInput: string, nowMs = performance.now()): boolean {
    return submitSessionChatInput(this.asEventHost(), rawInput, nowMs)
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
    const predSnap = this.predictor.getSnapshot()
    const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : undefined
    const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : undefined
    this.world.noteOutgoingCommand(cmd, undefined, selfX, selfY)
    return this.dispatchCommand(cmd)
  }

  /**
   * Attacks target unit `(unitKind, unitId)` using the active left-hand skill.
   */
  attackUnit(unitKind: UnitType, unitId: number, shift = false): boolean {
    return this.useSkillOn(unitKind, unitId, 'left', shift)
  }

  private forwardCommandToAdapter(cmd: ClientCommand, nowMs?: number): void {
    if (cmd.type === 'LeaveGame') {
      // D2Client 0x6faf2850: C2S 0x69 LeaveGame is the client's own exit. Route it through `leaveGame`
      // (which sends 0x69 via `leaveToLobby` online / saves and closes the local game) so the adapter
      // closing afterwards is the intentional leave, never an unexpected D2GS loss.
      void this.leaveGame()
      return
    }
    forwardSessionCommandToAdapter(this.asEventHost(), cmd, nowMs)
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

  /**
   * Process an authoritative `ServerEvent` across `ClientWorld`, `MapService`, `AutomapView`,
   * `LocalMovementPredictor`, `RemoteEntityInterpolator`, and `HudModel`.
   */
  handleServerEvent(rawEv: ServerEvent): void {
    handleServerEvent(this.asEventHost(), rawEv)
  }

  private syncAudioSkillPacks(): void { syncAudioSkillPacks(this as unknown as SessionEventProcessorHost) }
  private drainWorldSoundRequests(): void { drainWorldSoundRequests(this as unknown as SessionEventProcessorHost) }

  // ─── Frame Tick & Render State ───────────────────────────────

  private resolveTargetUnitWorldPos(unitType: UnitType, unitId: number): { readonly x: number; readonly y: number } | null {
    return resolveTargetUnitWorldPos(this as unknown as SessionEventProcessorHost, unitType, unitId)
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
      adapter.tick(dtMs)
    }
    tickSessionFrame(this.asRenderHost(), dtMs, nowMs)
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

  private enforceActiveInteractionRange113c(): void { enforceActiveInteractionRange113c(this.asNavHost()) }

  /**
   * Build `RenderableUnitInput[]` from `ClientWorld` + `LocalMovementPredictor` + `RemoteEntityInterpolator`.
   */
  buildRenderableUnits(nowMs?: number): RenderableUnitInput[] {
    return buildRenderableUnits(this.asRenderHost(), nowMs)
  }

  // ─── Deterministic `.d2cap` Capture Replay (F20) ─────────────

  /**
   * Load a `.d2cap` JSONL capture into the session replay queue and transition to `'replay'` phase.
   */
  loadD2CapReplay(jsonlText: string): number {
    return loadSessionD2CapReplay(this.asReplayHost(), jsonlText)
  }

  /**
   * Step 1 packet from the loaded `.d2cap` capture, decoding `game` `s2c` packets into `ServerEvent`s.
   */
  stepD2CapReplay(): ReplayedD2CapFrame | null {
    return stepSessionD2CapReplay(this.asReplayHost())
  }

  /**
   * Replay all remaining records in the loaded `.d2cap` capture synchronously.
   */
  replayAllD2Cap(): number {
    return replayAllSessionD2Cap(this.asReplayHost())
  }

  private extractEventsFromReplayRecord(
    conn: ReplayedD2CapFrame['conn'],
    dir: ReplayedD2CapFrame['dir'],
    rawBytes: Uint8Array,
    record: ReplayedD2CapFrame['record'],
  ): readonly ServerEvent[] {
    return extractSessionEventsFromReplayRecord(this.asReplayHost(), conn, dir, rawBytes, record)
  }

  // ─── Internal Error & Lifecycle Helpers ──────────────────────

  resolveOnlineTransport(
    params?: Pick<OnlineSessionLoginParams, 'onlineTransport' | 'realmApiBaseUrl' | 'wsBridgeBaseUrl'>,
  ): OnlineTransportMode {
    if (params?.onlineTransport !== undefined) return params.onlineTransport
    if (params?.realmApiBaseUrl !== undefined) return 'realm-api'
    if (params?.wsBridgeBaseUrl !== undefined) return 'legacy-bncs'
    if (this.explicitOnlineTransport !== undefined) return this.explicitOnlineTransport
    if (this.customRealmApiBaseUrl !== undefined) return 'realm-api'
    if (this.hasCustomResolver || this.customWsBridgeBaseUrl !== undefined) return 'legacy-bncs'
    return this.settingsStore.get().onlineTransport ?? DEFAULT_ONLINE_TRANSPORT
  }

  resolveRealmApiUrl(serverHost?: string): string {
    const pageProtocol =
      typeof window !== 'undefined' && window.location ? window.location.protocol : undefined
    return resolveRealmApiBaseUrl(serverHost ?? this.defaultHost, pageProtocol)
  }

  resolveWsBridgeBaseUrl(serverHost?: string): string {
    const rawHost = (serverHost || 'www.laiseek.xyz').trim()
    const explicitSchemeMatch = /^(wss?|https?):\/\//i.exec(rawHost)
    const cleanHost = rawHost
      .replace(/^(wss?|https?):\/\//i, '')
      .replace(/\/.*$/, '')
    const isLocalHost =
      cleanHost === 'localhost' ||
      cleanHost.startsWith('localhost:') ||
      cleanHost === '127.0.0.1' ||
      cleanHost.startsWith('127.0.0.1:') ||
      cleanHost === '[::1]' ||
      cleanHost.startsWith('[::1]:')
    let scheme: 'wss' | 'ws'
    if (explicitSchemeMatch) {
      const proto = explicitSchemeMatch[1]!.toLowerCase()
      scheme = proto === 'wss' || proto === 'https' ? 'wss' : 'ws'
    } else {
      // All remote servers (e.g. d2.laiseek.xyz, www.laiseek.xyz) use wss:// over TLS 443
      // even when the web client itself is served from http://localhost:8080.
      scheme =
        !isLocalHost ||
        (typeof window !== 'undefined' && window.location?.protocol === 'https:')
          ? 'wss'
          : 'ws'
    }
    return `${scheme}://${cleanHost}/d2net`
  }

  private parseWsBridgeUrl(wsBase: string): {
    readonly host: string
    readonly scheme: 'wss' | 'ws'
    readonly basePath: string
  } {
    try {
      const parsed = new URL(wsBase)
      const scheme: 'wss' | 'ws' =
        parsed.protocol === 'wss:' || parsed.protocol === 'https:' ? 'wss' : 'ws'
      const basePath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '/d2net'
      return {
        host: parsed.host || 'www.laiseek.xyz',
        scheme,
        basePath,
      }
    } catch {
      return {
        host: 'www.laiseek.xyz',
        scheme: 'wss',
        basePath: '/d2net',
      }
    }
  }

  private bindFlowListeners(flow: D2OnlineFlow): void {
    this.unsubFlowState?.()
    this.unsubFlowLost?.()
    this.unsubFlowGameDisconnected?.()
    this.unsubFlowChat?.()

    this.unsubFlowState = flow.onState(() => {
      if (this.flow !== flow) return
      this.emitState()
    })

    this.unsubFlowLost = flow.onSessionLost((ev: D2OnlineSessionLost) => {
      if (this.flow !== flow) return
      this.handleSessionLost({ session: ev.session, cause: ev.cause, technical: ev.message })
    })

    if (typeof flow.onGameDisconnected === 'function') {
      this.unsubFlowGameDisconnected = flow.onGameDisconnected((ev: D2OnlineSessionLost) => {
        if (this.flow !== flow) return
        if (this.world.questLog.classicEndgameTitleFlag || this.pendingGameCompletionValue !== null) {
          void this.leaveGame()
          return
        }
        this.handleGameDisconnectError({
          errorCode: DISCONNECT_ERROR_INTERRUPTED_CODE_113C,
          cause: ev.cause,
          technical: ev.message,
        })
      })
    } else {
      this.unsubFlowGameDisconnected = null
    }

    if (typeof flow.onChatEvent === 'function') {
      this.unsubFlowChat = flow.onChatEvent((ev: ChatEvent) => {
        if (this.flow !== flow) return
        this.handleBncsChatEvent(ev)
      })
    } else {
      this.unsubFlowChat = null
    }
  }

  /**
   * Port of `D2Client.dll 0x6FAF3550` (`SetDisconnectError`):
   * guards against an active disconnect error or armed Classic/Expansion endgame, clamps
   * `errorCode` (`< 0` or `>= 29`) to `9`, closes cancelable UI including the automap
   * (`CloseCancelableUI(1, 0)`), exits the game while keeping BNCS/MCP alive, and emits the
   * 600-frame (`0x258`) disconnect overlay event before moving to `lobby`.
   */
  private handleGameDisconnectError(input: {
    readonly errorCode: number
    readonly cause: OnlineSessionLostCause
    readonly technical: string
  }): GameDisconnectErrorEvent | null {
    if (this.sessionLostValue || this.activeDisconnectErrorValue !== null) return null
    if (this.world.questLog.classicEndgameTitleFlag || this.pendingGameCompletionValue !== null) {
      void this.leaveGame()
      return null
    }
    const rawCode =
      Number.isInteger(input.errorCode) && input.errorCode >= 0 && input.errorCode < 29
        ? input.errorCode
        : DISCONNECT_ERROR_FALLBACK_CODE_113C
    const selectedChar =
      this.selectedCharValue !== null
        ? this.charactersValue.find((c) => c.name === this.selectedCharValue)
        : undefined
    const expansion = selectedChar ? selectedChar.expansion : Boolean(this.world.expansion)
    const resolved = resolveD2ClientErrorCode113c(rawCode, { expansion })
    const message = getTblLang() === 'ENG' ? resolved.messageEn : resolved.messageZh

    if (input.cause === 'error') {
      this.recordD2gsErrorDisconnect(input.technical, resolved.errorCode)
    }

    this.releaseActiveCharLease()
    this.detachGameServerListeners()
    const flow = this.flow
    const adapter = this.gameAdapter
    this.gameAdapter = null
    this.activeGameNameValue = null
    this.lastSyncedAreaId = 0
    this.appliedPersistedPlayersForGame = false
    this.c2sDedupe.reset()

    // CloseCancelableUI(1, 0) (`0x6fb6e350`): close chat, all HUD panels, and automap.
    this.hudManager.disconnecting = true
    if (this.hudManager.chatInputOpen) {
      this.hudManager.chatInputOpen = false
      this.hudManager.chatInputText = ''
      this.hudManager.onCloseChatInput?.()
    }
    this.hudModel.closeAllPanels()
    this.hudManager.closeAllPanels()
    if (this.minimap) this.minimap.visible = false
    this.minimap?.closeSinglePlayerMapSession113c()
    try {
      this.settingsStore.set({ alwaysRun: Boolean(this.hudManager.isRunning) })
    } catch {
      // Ignore storage persistence errors on leave
    }
    if (flow && flow.state === 'ingame') {
      this.leavingAdapter = adapter
      void flow
        .leaveToLobby()
        .catch(() => {
          // Ignore close errors while leaving a disconnected game
        })
        .finally(() => {
          if (this.leavingAdapter === adapter) this.leavingAdapter = null
        })
    } else if (adapter && !flow) {
      try {
        adapter.leave()
      } catch {
        // Already closed.
      }
    }
    this.clearActiveGameWorldState()

    const returnToLobby = flow !== null && flow.state !== 'closed'
    const event: GameDisconnectErrorEvent = {
      errorCode: resolved.errorCode,
      stringId: resolved.stringId,
      message,
      remainingFrames: DISCONNECT_ERROR_FRAMES_113C,
      returnToLobby,
    }
    this.activeDisconnectErrorValue = event
    this.disconnectReasonValue = message
    for (const listener of [...this.gameDisconnectErrorListeners]) {
      listener(event)
    }
    this.setPhase(returnToLobby ? 'lobby' : 'idle')
    return event
  }

  private recordD2gsErrorDisconnect(technical: string, errorCode?: number): void {
    const recentS2c = this.packetTap.recentGameS2cPackets(64)
    const recentSummary = this.packetTap.formatRecentGameS2cSummary(64)
    const codeTag = errorCode !== undefined ? ` (code=${errorCode})` : ''
    console.error(
      `[OnlineSession] Unexpected D2GS error disconnect${codeTag}: ${technical}; areaId=${this.world.areaId}, act=${this.world.act}; recentS2C(${recentS2c.length})=[${recentSummary}]`,
    )
    this.commandMapper.assists.journal?.('d2gs-error-disconnect', {
      technical,
      areaId: this.world.areaId,
      act: this.world.act,
      recentS2cCount: recentS2c.length,
      recentS2c: recentS2c.map((p) => ({
        seq: p.seq,
        op: `0x${p.packetId.toString(16).padStart(2, '0')}`,
        len: p.len,
        hex: p.hex,
      })),
    })
  }

  /** The game ended for a client-side reason (bad server data, send failure, GameLogout). */
  private handleUnexpectedDisconnect(
    reason: string,
    cause: Extract<OnlineSessionLostCause, 'error' | 'closed'> = 'error',
    useTbl = false,
    errorCode?: number,
  ): void {
    // D2Client.dll 0x6FAF355A (`SetDisconnectError`): suppress disconnect error alerts when
    // Classic endgame (`[0x6FBCC388]`) or Expansion completion (`[0x6FBCC3B0]`) is active.
    if (this.world.questLog.classicEndgameTitleFlag || this.pendingGameCompletionValue !== null) {
      void this.leaveGame()
      return
    }
    if (this.flow !== null && this.flow.state !== 'closed') {
      this.handleGameDisconnectError({
        errorCode: errorCode ?? DISCONNECT_ERROR_INTERRUPTED_CODE_113C,
        cause,
        technical: reason,
      })
      return
    }
    this.handleSessionLost({
      session: 'd2gs',
      cause,
      technical: reason,
      ...(useTbl ? {} : { reason }),
    })
  }

  private detachGameServerListeners(): void {
    this.unsubGameEvent?.()
    this.unsubGameEvent = null
    this.unsubGameClose?.()
    this.unsubGameClose = null
    this.unsubGameControl?.()
    this.unsubGameControl = null
    this.worldPausedValue = false
    this.worldPauseStartMs = null
    this.worldPausedAccumMs = 0
    this.lastWorldRenderNowMs = null
  }

  /** Detach from and close the current flow (which closes every BNCS/MCP/D2GS connection it owns). */
  private async closeFlowQuietly(): Promise<void> {
    this.unsubFlowState?.()
    this.unsubFlowState = null
    this.unsubFlowLost?.()
    this.unsubFlowLost = null
    this.unsubFlowGameDisconnected?.()
    this.unsubFlowGameDisconnected = null
    this.unsubFlowChat?.()
    this.unsubFlowChat = null
    if (this.flow) {
      const current = this.flow
      this.flow = null
      try {
        await current.close()
      } catch {
        // Ignore close errors
      }
    }
  }

  private acquireOrRefreshActiveCharLease(gameName: string): void {
    const charName = this.selectedCharValue || this.world.self.name
    const host = this.loginHostValue || this.defaultHost
    if (!charName || !this.leaseStorage) return
    this.activeLeaseHost = host
    this.activeLeaseChar = charName
    this.activeLeaseGame = gameName
    writeActiveCharacterLease(this.leaseStorage, {
      tabId: this.tabId,
      host,
      accountName: this.usernameValue,
      charName,
      gameName,
      updatedAt: Date.now(),
    })
    if (this.leaseHeartbeatTimer === null) {
      const timer = setInterval(() => {
        if (
          (this.phaseValue === 'entering-game' || this.phaseValue === 'ingame') &&
          this.activeLeaseHost &&
          this.activeLeaseChar
        ) {
          writeActiveCharacterLease(this.leaseStorage, {
            tabId: this.tabId,
            host: this.activeLeaseHost,
            accountName: this.usernameValue,
            charName: this.activeLeaseChar,
            gameName: this.activeLeaseGame ?? this.activeGameNameValue ?? '',
            updatedAt: Date.now(),
          })
        } else {
          this.releaseActiveCharLease()
        }
      }, ACTIVE_CHAR_LEASE_HEARTBEAT_MS)
      ;(timer as { unref?: () => void }).unref?.()
      this.leaseHeartbeatTimer = timer
    }
  }

  private releaseActiveCharLease(): void {
    if (this.leaseHeartbeatTimer !== null) {
      clearInterval(this.leaseHeartbeatTimer)
      this.leaseHeartbeatTimer = null
    }
    const host = this.activeLeaseHost ?? this.loginHostValue ?? this.defaultHost
    const charName = this.activeLeaseChar ?? this.selectedCharValue ?? this.world.self.name
    this.activeLeaseHost = null
    this.activeLeaseChar = null
    this.activeLeaseGame = null
    if (charName && this.leaseStorage) {
      releaseActiveCharacterLease(this.leaseStorage, host, charName, this.tabId)
    }
  }

  private setPhase(next: OnlineSessionPhase): void {
    const prev = this.phaseValue
    if (
      (prev === 'ingame' || prev === 'entering-game') &&
      next !== 'ingame' &&
      next !== 'entering-game'
    ) {
      this.releaseActiveCharLease()
    }
    if (
      (prev === 'ingame' || prev === 'replay' || prev === 'entering-game') &&
      next !== 'ingame' &&
      next !== 'replay' &&
      next !== 'entering-game'
    ) {
      this.audioRuntime.gameExit()
    }
    this.phaseValue = next
    this.emitState()
  }

  private emitState(): void {
    const snap = this.getSnapshot()
    for (const listener of this.stateListeners) {
      listener(snap)
    }
  }

  destroy(): void {
    this.releaseActiveCharLease()
    this.unsubPageUnload?.()
    this.unsubPageUnload = null
    this.unsubQueuedUnitPacketDrain?.()
    this.unsubQueuedUnitPacketDrain = null
    this.audioRuntime.gameExit()
    this.detachGameServerListeners()
    void this.closeFlowQuietly()
    this.unsubSettings?.()
    this.unsubSettings = null
    this.hudModel.dispose()
  }
}
