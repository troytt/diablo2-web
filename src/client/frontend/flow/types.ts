/** Shared types and scalar constants for the Diablo II v1.13c front-end flow state machine. */

import type { AvatarComponentName, ParsedMcpAvatarStatstring } from '../statstring-avatar.ts'

export type BnetFlowStage =
  | 'main_menu'
  | 'bnet_connecting'
  | 'bnet_login'
  | 'bnet_terms_of_use'
  | 'bnet_create_account'
  | 'bnet_please_read'
  | 'char_create'
  | 'char_select'
  | 'bnet_lobby'
  | 'door_loading'
  | 'in_game'
  | 'end_game'
  | 'disconnect_error'

/**
 * D2Client.dll victory screen `0x6faf3a70`, shown after the game loop ends with the "game completed" flag
 * (S2C `0x61 07`, Baal's portal). Lines come from `computeGameCompletion113c`.
 */
interface EndGameScreenState {
  /** Character name, Font42 gold at y_bottom 187 (`0x6faf2c70`). */
  readonly nameLine: string
  /** `GetCharacterTitle(...) + name`, Font42 gold at y_bottom 277 classic / 357 expansion (`0x6faf2e47`). */
  readonly titleLine: string
  /** Expansion (`true`, default when omitted) vs Classic (`false`, 640x480 `endgame.dc6` + string 5099). */
  readonly expansion?: boolean | undefined
  /** OK button pressed (`0x6fbcc410`, set by mouse-down inside the button, `0x6faf2f40`). */
  pressed: boolean
}

/** `D2Client.dll 0x6FAF358B`: disconnect-error countdown `[0x6FBCC3D0] = 0x258` (600 rendered frames). */
export const DISCONNECT_ERROR_FRAMES_113C = 600

/**
 * `D2Client.dll 0x6FAF3420` (`DrawDisconnectError`) / `0x6FAF3A40` modal loop state:
 * full-screen black overlay showing the localized `.tbl` message from `0x6FBA4790[errorCode]`
 * for `600` frames before returning to the lobby (or login if BNCS/MCP is also gone).
 */
export interface DisconnectErrorScreenState {
  readonly errorCode: number
  readonly stringId: number
  readonly message: string
  remainingFrames: number
  readonly returnTarget: 'lobby' | 'login' | 'char_select'
}

/** Campfire class IDs in left-to-right screen order (`D2Launch.dll` @ `0x6fa68df8`). */
export type CampfireClassId = 'am' | 'as' | 'ne' | 'ba' | 'pa' | 'so' | 'dz'

/** In-game entity token (`as` maps to `ai` for Assassin). */
export type HeroToken = 'am' | 'ai' | 'ne' | 'ba' | 'pa' | 'so' | 'dz'

export type CampfireAnimPhase = 'nu1' | 'nu2' | 'fw' | 'nu3' | 'bw'

export type GameDifficulty = 'normal' | 'nightmare' | 'hell'

/** Fixed 25fps front-end tick budget (40ms per tick, `D2Win.dll` @ `0x6f8f8980`). */
export const FRONTEND_TICK_MS = 40

/** Maximum catch-up ticks allowed in a single frame step to prevent spiral-of-death bursts. */
export const FRONTEND_MAX_CATCHUP_TICKS = 5

/** Maximum frame delta (in milliseconds) accumulated in a single frame step (`5 * 40ms = 200ms`). */
export const FRONTEND_MAX_FRAME_DELTA_MS = FRONTEND_TICK_MS * FRONTEND_MAX_CATCHUP_TICKS

/**
 * Frame-0 DC6 cel bounds (`w, h, anchorX, anchorY`) used by `D2Win.dll` `0x6f8f07c0`
 * (`ANIMIMAGE_ShouldMouseInputBeHandled`) for per-phase hit-testing.
 */
export interface CampfireFrame0Bounds {
  readonly w: number
  readonly h: number
  readonly anchorX: number
  readonly anchorY: number
}

export interface CampfireClassSlotState {
  readonly id: CampfireClassId
  readonly heroToken: HeroToken
  readonly classTblId: 4007 | 4008 | 4009 | 4010 | 4011 | 4012 | 4013
  readonly nameEn: string
  /** Screen anchor X (`D2Launch.dll` @ `0x6fa68df8`). */
  readonly anchorX: number
  /** Screen anchor Y (bottom edge, `D2Launch.dll` @ `0x6fa68df8`). */
  readonly anchorY: number
  /** Per-phase frame-0 cel bounds (`D2Win.dll` @ `0x6f8f07c0`). */
  frame0Bounds: Record<CampfireAnimPhase, CampfireFrame0Bounds>
  /** Interactive bounding box in 800x600 space for the current phase (`left, top, width, height`). */
  hitBox: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  phase: CampfireAnimPhase
  frameIndex: number
  /** Ticks elapsed in the current animation frame (`0 .. rate - 1`). */
  phaseTicks: number
  frameCount: Record<CampfireAnimPhase, number>
  /** Per-phase tick multiplier (`durMs = rate * 40ms`, `D2Launch.dll` @ `0x6fa60c08`). */
  frameRate: Record<CampfireAnimPhase, number>
}

export interface HeroAvatarAnimState {
  readonly heroToken: HeroToken
  frameCount: number
  /** 8.8 fixed-point COF animation speed (`D2Win.dll` @ `0x6f8ec48b`). */
  animRate: number
  /** 8.8 fixed-point accumulator (`acc += animRate` once per 40ms tick, `D2Win.dll` @ `0x6f8ee836`). */
  acc: number
  /** Current frame index (`acc >> 8`, wraps when `frame >= framesPerDir - 1`). */
  frameIndex: number
}

export interface RosterCharacter {
  readonly id: string
  readonly name: string
  readonly classId: CampfireClassId
  readonly heroToken: HeroToken
  readonly className: string
  readonly level: number
  isExpansion: boolean
  readonly isHardcore: boolean
  readonly isLadder: boolean
  /** 5-bit character progression (`0..15`) from MCP 33-byte `(statString[27] >>> 1) & 0x1f` (`Fog.#10085` / `D2Launch.dll` 0x6fa4c887). */
  progression?: number | undefined
  /** Optional explicit highest unlocked difficulty override. */
  maxDifficulty?: GameDifficulty | undefined
  /** Unix timestamp (seconds) when character expires from MCP `0x19` (`MCP_CHARLIST2`), or `0`/`undefined`. */
  expiresAt?: number | undefined
  expiresAtSec?: number | undefined
  /** Remaining days until expiration (`floor((expiresAt - nowSec) / 86400)`), or `undefined`. */
  expirationDays?: number | undefined
  /** Raw 33-byte MCP `0x19` (`MCP_CHARLIST2`) statstring bytes. */
  statstring?: Uint8Array | undefined
  /** 9-byte equipment graphics array from `CharSummary`. */
  equipmentGraphics?: Uint8Array | undefined
  /** Parsed 11-component tokens (`HD, TR, LG, RA, LA, RH, LH, SH, S1..S3`) from MCP statstring (`0x6fa4a440`). */
  components?: Readonly<Record<AvatarComponentName, string>> | undefined
  /** Parsed 11-component `Colors.txt` dye palette indices (`1..21`, or `0xff` = un-dyed) from MCP statstring. */
  componentColors?: Readonly<Record<AvatarComponentName, number>> | undefined
  /** Derived weapon class token (`hth`, `1hs`, `1ht`, `2hs`, `2ht`, `bow`, `xbw`, `stf`, `1js`, `1jt`, `1ss`, `1st`) for `TN` composite avatar. */
  weaponClass?: string | undefined
  /** Parsed 11-component + 11-color `TN` composite avatar descriptor (`0x6fa4a440`). */
  avatarDesc?: ParsedMcpAvatarStatstring | undefined
  readonly createdAt: number
}

export interface LobbyChatEntry {
  readonly text: string
  readonly color?: number | undefined
  readonly kind?: 'system' | 'chat' | 'whisper' | 'emote' | 'gem' | undefined
  readonly tblId?: number | undefined
}

export type ActiveInputField =
  | 'accountName'
  | 'accountPassword'
  | 'accountVerifyPassword'
  | 'bnet_account'
  | 'bnet_password'
  | 'bnet_verify_password'
  | 'charName'
  | 'gameName'
  | 'gamePassword'
  | 'gameDescription'
  | 'maxPlayers'
  | 'charDifference'
  | 'chatInput'
  | null

export interface PopupModalState {
  readonly title?: string | undefined
  readonly message: string
  readonly body: string
  readonly returnScreen: BnetFlowStage
  readonly tblId?: number | undefined
  readonly strId?: number | undefined
}

type FrontendConfirmKind = 'delete_character' | 'convert_expansion' | 'hardcore_create'

export type FrontendConfirmFocus = 'cancel' | 'confirm'

export interface FrontendConfirmDialogState {
  readonly kind: FrontendConfirmKind
  readonly targetName: string
  readonly isHardcore?: boolean | undefined
  focusedButton: FrontendConfirmFocus
}

interface LobbyGameEntry {
  readonly name: string
  readonly description: string
  readonly players: number
  readonly maxPlayers: number
  readonly difficulty: GameDifficulty
}

/**
 * `MCP_GAMEINFO (0x06)` game details (`D2MCPClient.dll` `0x6fa26280` & `D2Multi.dll` `0x6f9e3280`).
 */
export interface LobbyJoinGameInfo {
  readonly name: string
  readonly status: number
  readonly uptimeSec: number
  readonly creatorLevel?: number | undefined
  readonly levelDiff?: number | undefined
  readonly maxPlayers: number
  readonly description?: string | undefined
  readonly players: readonly {
    readonly name: string
    readonly charClass: number
    readonly level: number
  }[]
}

export interface JoinGameDetailLine {
  readonly text: string
  readonly color: 0 | 5
}

/**
 * Canonical `.tbl` string IDs for the 7 BNCS connection stages (`D2Launch.dll` @ `0x6fa6158c`).
 */
export const BNCS_CONNECT_STAGE_TBL_IDS = [5171, 5172, 5173, 5174, 5175, 5176, 5177] as const

export type BnetConnectStageIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6

export interface BnetFlowState {
  stage: BnetFlowStage
  playMode?: 'single' | 'bnet' | undefined
  /** Server/deployment-controlled gate for Single Player mode (default `false` — disabled & unavailable). */
  singlePlayerEnabled?: boolean | undefined
  gateway: string
  /** Ticks elapsed in current stage (25 ticks = 1 second). */
  stageTicks: number
  /** Global animation tick counter (25fps). */
  globalTick: number
  /** Fractional millisecond accumulator for fixed 25fps (40ms/tick) stepping. */
  tickAccumulatorMs: number
  /** Last `requestAnimationFrame` timestamp (ms) observed by `stepFlowFrame`, or `null` initially. */
  lastFrameTimeMs: number | null
  /** Whether live D2OnlineFlow is active (falls back to mock when false). */
  onlineConnected?: boolean | undefined
  /** Current BNCS connection progress stage (`0..6` -> `.tbl` `5171..5177`, `0x6fa6158c`). */
  bnetConnectStage?: BnetConnectStageIndex | undefined

  // Stage 2: Battle.net Login & Create New Account
  accountName: string
  accountPassword: string
  accountVerifyPassword: string
  loginError: string | null
  termsScrollLine: number
  termsScrollOffset: number
  popupModal: PopupModalState | null
  popup: PopupModalState | null

  // Stage 3: Campfire Character Creation
  campfireClasses: Record<CampfireClassId, CampfireClassSlotState>
  hoveredClass: CampfireClassId | null
  selectedClass: CampfireClassId | null
  charName: string
  isExpansion: boolean
  isHardcore: boolean
  isLadder: boolean
  charCreateError: string | null

  // Stage 4: 8-Slot Character Selection & Lobby TN Avatar 8.8 Fixed-Point Accumulators
  roster: RosterCharacter[]
  avatarAnims: Record<HeroToken, HeroAvatarAnimState>
  selectedSlotIndex: number
  /** Character selection scroll offset in roster entries (`D2Launch.dll` `0x6fa65ed4`, steps by 2 per row via `0x6fa4c250`). */
  charSelectScrollOffset?: number | undefined
  deleteConfirmOpen: boolean
  /** Active front-end confirmation dialog (`D2Launch.dll` `0x6fa4a410` delete / `0x6fa4a590` convert / `0x6fa547a0` hardcore). */
  confirmDialog?: FrontendConfirmDialogState | null | undefined

  // Stage 5: Battle.net Lobby & Create/Join Game Room
  lobbySubPanel: 'create' | 'join' | 'channel' | 'ladder'
  gemActivated: boolean
  channelName: string
  chatMessages: string[]
  chatEntries: LobbyChatEntry[]
  /** Scrollback offset in wrapped visual lines from the bottom (`0` = latest messages). */
  lobbyChatScroll?: number | undefined
  chatInput: string
  gameName: string
  gamePassword: string
  gameDescription: string
  maxPlayers: string
  charDifferenceEnabled: boolean
  charDifference: string
  /**
   * Single Player `char_select` option (`#2037`): record the next game from frame `0` for Oracle
   * scenario / `.d2cap` export. Not part of the 1.13c UI; defaults to off.
   */
  recordSinglePlayer?: boolean | undefined
  /**
   * Single Player `char_select` "SELECT DIFFICULTY" dialog (`D2Launch.dll` `0x6fa4a700`), opened by the
   * `OK` handler `0x6fa4dec0` when the selected character has unlocked Nightmare.
   */
  singlePlayerDifficultyDialogOpen?: boolean | undefined
  difficulty: GameDifficulty
  createGameError: string | null
  gameList?: LobbyGameEntry[] | undefined
  realmGames: readonly {
    readonly index: number
    readonly name: string
    readonly description: string
    readonly playerCount: number
    readonly flags: number
  }[]
  selectedGameName: string
  selectedGameInfo: LobbyJoinGameInfo | null
  joinGameListScroll: number
  joinGameDetailsScroll: number
  lastError: string | null
  statusText: string

  // Stage 6: 10-Frame Door Opening Loading Screen
  doorFrame: number
  sceneReady: boolean

  // Victory screen after S2C 0x61 07 (`end_game` stage)
  endGame: EndGameScreenState | null
  // Post-game disconnect error overlay (`0x6faf3420`, `disconnect_error` stage)
  disconnectError: DisconnectErrorScreenState | null

  // Active keyboard focus
  activeInput: ActiveInputField
}

export type AccountValidationResult =
  | { readonly valid: true }
  | {
      readonly valid: false
      readonly tblId: 5216 | 5217 | 5218 | 5219 | 5220
      readonly message: string
    }

export interface IncomingLobbyChatEntryInput {
  readonly kind: string
  readonly source?: 'bncs' | 'd2gs' | undefined
  readonly from?: string | undefined
  readonly text: string
  readonly rawText?: string | undefined
  readonly color?: number | undefined
  readonly channelName?: string | undefined
}

/** Max retained Battle.net lobby chat entries (matches in-game `MESSAGE_LOG_MAX_ENTRIES = 128`). */
export const LOBBY_CHAT_MAX_ENTRIES = 128

/**
 * 1.13c Join Game sub-panel periodic `MCP_GAMELIST (0x05)` auto-refresh interval:
 * `0x3a98` = 15,000 ms (`D2Multi.dll` `0x6f9ddf3b..0x6f9ddf7f`).
 */
export const JOIN_GAME_LIST_REFRESH_INTERVAL_MS = 15_000

export interface FrontendManifestStrings {
  readonly singlePlayer: string
  readonly battleNet: string
  readonly otherMultiplayer: string
  readonly exitDiablo2: string
  readonly credits: string
  readonly cinematics: string
  readonly gatewayPrefix: string
  readonly connectingToFastest?: string
  readonly connectingToFastestServer?: string
  readonly checkingVersions: string
  readonly accessingAccount?: string
  readonly accessingYourAccount?: string
  readonly connected?: string
  readonly sendingLoginInformation?: string
  readonly waitingForReply?: string
  readonly disconnecting?: string
  readonly loginTitle?: string
  readonly loginInstruction?: string
  readonly accountName: string
  readonly password: string
  readonly verifyPassword?: string
  readonly logIn: string
  readonly accountSettings: string
  readonly createNewAccount: string
  readonly createAccountTitle?: string
  readonly createBnetAccountTitle?: string
  readonly createAccountSubtitle?: string
  readonly createAccountInstruction?: string
  readonly writeDownPasswordWarning?: string
  readonly termsOfUseTitle?: string
  readonly agree?: string
  readonly disagree?: string
  readonly dontAgree?: string
  readonly pleaseReadTitle?: string
  readonly pleaseReadLine1?: string
  readonly pleaseReadLine2?: string
  readonly longPasswordWarning?: string
  readonly pleaseReadPara1?: string
  readonly pleaseReadPara2?: string
  readonly pleaseReadPara3?: string
  readonly unableToCreateAccount?: string
  readonly termsOfUseText?: string
  readonly exit: string
  readonly ok: string
  readonly cancel: string
  readonly chooseClassTitle: string
  readonly characterName: string
  readonly expansionCharacter: string
  readonly hardcore: string
  readonly ladderCharacter: string
  readonly selectCharacterTitle: string
  readonly createNewCharacter: string
  readonly convertToExpansion: string
  readonly deleteCharacter: string
  readonly confirmDelete?: string
  readonly expiresToday?: string
  readonly expiresInDays?: string
  readonly characterExpired?: string
  readonly classes: Record<CampfireClassId, { readonly name: string; readonly desc: string }>
  readonly lobby: {
    readonly send: string
    readonly whisper: string
    readonly help: string
    readonly squelch: string
    readonly unsquelch: string
    readonly emote: string
    readonly create: string
    readonly join: string
    readonly ladder: string
    readonly channel: string
    readonly quit: string
    readonly createGameTitle: string
    readonly joinGameTitle?: string
    readonly joinGameBtn?: string
    readonly joinGameListHeader?: string
    readonly gameName: string
    readonly gamePassword: string
    readonly gameDescription: string
    readonly maxPlayers: string
    readonly charDifference: string
    readonly selectDifficulty: string
    readonly normal: string
    readonly nightmare: string
    readonly hell: string
    readonly createGameBtn: string
    readonly gemActivated: string
    readonly gemDeactivated: string
    readonly perfectGemActivated?: string
  }
  readonly [tblId: string]: unknown
}
