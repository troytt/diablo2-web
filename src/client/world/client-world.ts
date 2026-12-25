/**
 * Headless ClientWorld Authoritative Server Mirror (`src/client/world/client-world.ts`, Feature F9).
 *
 * Consumes protocol-neutral `ServerEvent`s and maintains a zero-DOM, deterministic
 * mirror of the server world state (act, mapSeed, difficulty, areaId, self player,
 * units, item containers, revealed rooms, waypoints, quests, party, trade, chat).
 */

import { NEHLITHAK_CONTROL_MISSILE, NIHLATHAK_MONSTER_CLASS, NIHLITHAK1_MISSILE } from './boss-death-cltdo-113c.ts'
import { isWorldstoneShakeLevel, WORLDSTONE_SHAKE_MISSILE } from './quest-fx-worldstone-113c.ts'
import { getMissileSizeFootprintOffsets113c } from '../../common/skills/missile-size-footprint-113c.ts'
import { computeDiminishingReturns } from '../../common/data/calc-ast.ts'
import {
  MONSTATS_HCIDX_COUNT,
  unitTypeFromId,
  type ClientCommand,
  type ItemData,
  type ItemStat,
  type RunewordTableRecord113c,
  type ServerEvent,
  type UnitRef,
  type UnitType,
  type UnitTypeName,
} from '../../netproto/index.ts'
import { extractBncsReplyTarget113c } from '../../common/chat/chat-113c.ts'
import { type CharsiImbueOptions } from '../../common/items/item-bridge.ts'
import { isItemInactive113c } from '../../common/items/item-types.ts'
import { computeSetBonusStats, resolveSetItemIdByCodeOrName } from '../ui-model/set-bonuses.ts'
import { shouldFreezeMonsterSequenceAtEnd113c } from '../../common/units/monai-113c.ts'
import {
  isInMeleeRange113c,
  isMeleeSkill113c,
  resolveEquippedWeaponRangeAdder,
} from '../../common/skills/weapon-combat-meta.ts'
import {
  CHAR_ANIM_CLIPS_113C,
  computeActionFrameTicks,
  computeAnimFrameIndex,
  computeDiminishingRate113c,
  computeEffectiveFcr,
  computeEffectiveFhr,
  computeEffectiveIas,
  computeOneShotDurationMs,
  computeOneShotTicks,
  computeSequenceDurationMs,
  computeSequenceTicks,
  computeStepSpeed256,
  getCharAnimClip113c,
  MORPH_ANIM_CLIPS_113C,
  resolveArmorSpeed113c,
  resolveCharacterAnimSpeedParams,
  resolveCharacterStatTotal,
  resolveEquippedWeaponClass,
  STATE_HOLYSHIELD,
  resolveEquippedWeaponWsm,
  resolveWeaponWsm,
  STAT_FASTERATTACKRATE,
  STAT_FASTERBLOCKRATE,
  STAT_FASTERCASTRATE,
  STAT_FASTERHITRECOVERY,
  STAT_FASTERMOVEVELOCITY,
  STAT_LIGHTCOLOR,
  STAT_LIGHTRADIUS,
  STAT_SKILL_IAS,
  STAT_VELOCITYPERCENT,
  type CharacterAnimSpeedParams,
} from '../../common/units/char-anim-speed.ts'
import { getMonsterSizeXByHcIdx } from '../../common/units/monster-mapping.ts'
import { MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import { isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import { decodeDt1TileFootstepMaterial0x6FAD1E80 } from '../audio/footstep-113c.ts'
import {
  COLLIDE_NO_PATH,
  COLLIDE_PET,
  COLLISION_ResetMaskWithPattern,
  COLLISION_SetMaskWithPattern,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_KNOCKBACK,
  MONMODE_RUN,
  PATH_AllocDynamicPath,
  PATH_SetPrecisionX,
  PATH_SetPrecisionY,
  PATH_UpdateClientCoords,
  UNIT_PLAYER,
  getMonsterModeBaseAnimSpeed256,
  getMonsterModeBaseFrameCount113c,
  type PathUnit,
} from '../../common/path/index.ts'
import { NpcMotion, type NpcMotionUnit } from '../motion/npc-motion.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { getLevelLighting } from '../../common/world/levels-meta.ts'
import { CANONICAL_113C_OBJECTS, getNpcPlaceholderHcIdx } from '../../common/world/objects-meta.ts'
import { OBJECTS_TXT_113C, getObjectsTxtRecord113c } from '../../common/world/objects-txt-113c.ts'
import {
  ClientUnit,
  makeUnitKey,
  type ClientUnitOverlay,
  type QueuedUnitPacket113c,
} from './client-unit.ts'
import { resolveMonsterPaletteIndex113c } from '../../common/units/monster-colormap-113c.ts'
import { resolveEffectiveUnitGfx113c } from '../../common/units/unit-transform-mode-113c.ts'
import { resolveStateLightColor113c } from '../view/unit-drawables.ts'
import { ClientInventoryManager, type ClientItemContainers } from './inventory.ts'
import { MutableSelfPlayerState, type SelfPlayerState } from './self.ts'
import {
  QuestLogState,
  type Quest50SideEffects,
  type Quest5DSideEffects,
} from './quest-log-state.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import {
  SEED_InitLowSeed,
  SEED_InitSeed,
  SEED_RollRandomNumber,
  type D2SeedStrc,
} from '../../common/rng/d2-rng.ts'
import { LIGHT_SEED_HI, type D2Seed } from '../../common/drlg/light-grid.ts'
import { type HoradricStaffSpawn } from './quest-fx-horadric-113c.ts'
import { getTblLang } from '../i18n/lang.ts'
import { type WorldSoundRequest } from '../audio/d2gs-play-sound-113c.ts'

import {
  ACT_UNLOAD_TIMEOUT_MS_113C,
  DEAD_MERC_NAME_ID_NONE,
  UnitMap,
  getMonsterOneShotDefaultFrames,
  getPortalLevelBit113c,
  isMonsterOneShotMode,
  sortRosterMap0x6FB4DA70,
  type ChatLogEntry,
  type ClientWorldInternal,
  type MercHireEntry,
  type MercenaryState,
  type NpcInteractionState,
  type NpcTransactionRecord,
  type ObjectSpeechDialogState,
  type PartyMemberState,
  type PortalState,
  type RosterPetState,
  type SaveChunkReassemblyState,
  type ScreenShakeState,
  type SpawnMissileOptions,
  type StandaloneObjectBannerState,
  type TradeSessionState,
  type WorldEnvironmentState,
} from './world-skill-state-tables.ts'
import {
  clearScreenShakeImpl,
  spawnCairnSkyBoltImpl,
  spawnCairnStonesControllerImpl,
  spawnCompellingOrbMistImpl,
  spawnDenOfEvilLightsInRoomImpl,
  spawnDiabloAppearsControllerImpl,
  spawnHoradricStaffAtOrificeImpl,
  spawnHellforgeShowAtForgeImpl,
  spawnTaintedSunShowAtAltarImpl,
  spawnAnyaRescueShowAtAnyaImpl,
  spawnHoradricStaffChildImpl,
  dispatchMonUniqueEvent113c,
  startScreenShakeImpl,
  triggerMonsterDeathFxImpl,
  triggerMonsterGetHitFxImpl,
  updateScreenShakeImpl,
} from './world-quest-fx.ts'
import {
  applySkillCastToUnitImpl,
  attachServerOverlayImpl,
  attachUnitOverlayImpl,
  emitMissileImpactSoundImpl,
  emitMissileSpawnSoundImpl,
  emitMonsterModeSoundImpl,
  emitSkillCastSoundImpl,
  emitSkillKeyframeSoundImpl,
  emitUnitDeathSoundImpl,
  findHostileMeleeTargetMonster113c,
  isCrossbowEquippedImpl,
  pushSoundRequestImpl,
  removePaladinAuraStatesAndOverlaysImpl,
  resolveCastActionFrameDelayMsImpl,
  resolveRangedAttackMissileKey113c,
  resolveSkillTargetUnit113c,
  resolveThrowMissileKeyForCasterImpl,
  spawnMissileByKeyImpl,
  spawnMartialArtsReleaseTierImpl,
  spawnMissilesForSkillImpl,
  spawnMonsterModeMissileImpl,
  syncSelfRightHandAuraStateImpl,
  tickSpiderLayTrail0x6FB078F0,
} from './world-skill-missiles.ts'
import { runItemCltEffect113c, runSkillDoTargetTail113c } from './skill-prg-dispatch-113c.ts'
import { getSkillClientRow113c } from '../../common/skills/skill-client-113c.ts'
import {
  addLocalSystemMessageImpl,
  expireChatAndOverheadImpl,
  isPlayerIgnoredImpl,
  isPlayerSquelchedImpl,
  setPlayerIgnoredImpl,
  setPlayerSquelchedImpl,
} from './world-chat-social.ts'
import {
  expireCastStatesImpl,
  isFriendlyOrNonHostileMonsterImpl,
  stepDiscreteSimulationTickImpl,
  stepMissileUnitImpl,
  syncPlayerTownModesImpl,
  tickWorldImpl,
  triggerMissileImpactImpl,
} from './world-missile-stepper.ts'
import {
  applyUnitModeImmediateImpl,
  applyWorldEventImpl,
  executeCharsiImbueImpl,
  noteOutgoingCommandImpl,
  recalcUnitEquipment0x6FB32FE0,
} from './world-event-applier.ts'
import { clearClientMonsterDeadModeOverlays113c } from './monster-overlays-113c.ts'

export * from './world-skill-state-tables.ts'
export { findHostileMeleeTargetMonster113c, resolveRangedAttackMissileKey113c }
export type { WorldSoundRequest }

export {
  CHAR_ANIM_CLIPS_113C,
  computeActionFrameTicks,
  computeAnimFrameIndex,
  computeDiminishingRate113c,
  computeEffectiveFcr,
  computeEffectiveFhr,
  computeEffectiveIas,
  computeOneShotDurationMs,
  computeOneShotTicks,
  computeSequenceDurationMs,
  computeSequenceTicks,
  computeStepSpeed256,
  getCharAnimClip113c,
  MORPH_ANIM_CLIPS_113C,
  resolveArmorSpeed113c,
  resolveCharacterAnimSpeedParams,
  resolveCharacterStatTotal,
  resolveEquippedWeaponClass,
  resolveEquippedWeaponWsm,
  resolveWeaponWsm,
  STAT_FASTERATTACKRATE,
  STAT_FASTERBLOCKRATE,
  STAT_FASTERCASTRATE,
  STAT_FASTERHITRECOVERY,
  STAT_LIGHTRADIUS,
  STAT_SKILL_IAS,
  type CharacterAnimSpeedParams,
}

/**
 * `D2Client.dll 0x6FAF5C50` (`IsNonMenuNpc`): exact 13 NPC monster classIds that have no stone
 * menu and auto-cancel (`C2S 0x30`) on `S2C 0x28` when no menu 0/1 speech is queued.
 */
export const NON_MENU_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([
  146, // 0x92 Deckard Cain (Tristram)
  251, // 0xFB Tyrael (Act 2)
  266, // 0x10A Navi
  331, // 0x14B
  377, // 0x179
  378, // 0x17A
  406, // 0x196 Izual Ghost
  408, // 0x198 Hadriel
  521, // 0x209 Act 5 Barbarian Combatant
  527, // 0x20F Frozen Anya
  537, // 0x219 Ancient Statue 1
  538, // 0x21A Ancient Statue 2
  539, // 0x21B Ancient Statue 3
])

/** `D2Client.dll 0x6FAFBA53..0x6FAFBA71`: NPCs that must NOT turn toward the player on S2C 0x28 hit. */
export const NO_TURN_ON_INTERACT_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([527, 537, 538, 539])

/** `D2Client.dll 0x6FAFB553..0x6FAFB592`: the 5 Deckard Cain classIds across Acts 1..5. */
export const CAIN_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([244, 245, 246, 265, 520])

export class ClientWorld {
  act = 0
  mapSeed = 0
  objectSeed = 0
  difficulty: 0 | 1 | 2 = 0
  hardcore = false
  /** Client-install expansion capability (`Fog.#10227`, checked alongside `expansion` by `S2C 0x97` @ `0x6fb5bf74`). */
  clientExpansion = true
  /** Game-flags expansion mode (`D2Client.dll [0x6fbc9854]`, written by `S2C 0x01 GameFlags` @ `0x6fb5faa0`). */
  expansion = true
  /**
   * D2Client game type (`[0x6FBCC394]`): `0` = Single Player, `1` = Open/SP-local,
   * `3` = Closed Battle.net (`6`/`8` = TCP/IP / Open host). `undefined` before an adapter attaches.
   */
  gameType: number | undefined = undefined
  ladder = false
  /** Raw 32-bit `S2C 0x01 GameFlags` arena flags (`D2Client.dll [0x6fb9264c]`, bit `0x800` = hardcore). */
  arenaFlags = 0
  /** Active viewport size in pixels (`D2Client.dll [0x6FBA9E14]/[0x6FBA9E18]`), used by `CltDo[2]` (`0x6FB63060`) off-screen decal culling. */
  viewportWidth = 800
  viewportHeight = 600
  private _areaId = 0
  loading = true
  selfId = 0

  get localPlayerId(): number {
    return this.selfId
  }

  get areaId(): number {
    return this._areaId
  }

  set areaId(value: number) {
    if (this._areaId !== 0 && value !== 0 && this._areaId !== value) {
      this._waypointOpen = false
      this._waypointUnitId = null
      if (
        !(isWorldstoneShakeLevel(this._areaId) && isWorldstoneShakeLevel(value)) &&
        (this._screenShake.active || this._screenShakeSoundActive)
      ) {
        this.clearScreenShake()
      }
    }
    this._areaId = value
  }
  frameCount = 0
  lastRttMs: number | null = null
  /** When true, `tick()` skips stepping turn transitions on `selfId` (e.g. driven by `OnlineSession` predictor). */
  skipSelfTurnStep = false
  /** When true, `tick()` skips stepping remote unit positions (driven authoritatively by `OnlineSession.interpolator`). */
  skipRemoteUnitStep = false
  /**
   * When true, unit-queued S2C packets (`0x0C..0x10`, `0x4C..0x4D`, `0x67..0x6D` -> `UnitMode`, `UnitMove`,
   * `SkillCast`) are appended to `unit.queuedPackets` (`unit+0xD8`, `D2Client.dll 0x6FB5CE20 -> 0x6FB5C630`)
   * and drained in FIFO order at the end of the unit's 25 Hz tick (`0x6FADB1E0 -> 0x6FB5BC20`, #1708).
   */
  deferUnitPackets113c = false
  _drainingQueuedUnitPacket = false

  private readonly _self = new MutableSelfPlayerState()
  private _isSelfDead = false
  private readonly _units = new UnitMap()
  private readonly _monsters = new Map<number, ClientUnit>()
  private readonly _containers = new ClientInventoryManager()
  private readonly _revealedRooms = new Set<string>()
  private readonly _revealedRoomSeeds = new Map<
    string,
    {
      readonly areaId: number
      readonly tileX: number
      readonly tileY: number
      subX: number
      subY: number
      subW: number
      subH: number
      readonly seed: D2SeedStrc
      seededFromDrlg: boolean
    }
  >()
  private readonly _waypoints = new Set<number>()
  /** Unit id of the waypoint object whose menu was last opened (`0x63 WaypointMenu`); `null` when none. */
  private _waypointUnitId: number | null = null
  private _waypointMenuSeq = 0
  private _waypointOpen = false
  private _quests = new Uint16Array(48)
  private _hasQuestInfo = false
  private _gameQuestLog = new Uint16Array(48)
  private _questItemState = new Uint16Array(7)
  private _questHistory = new Uint8Array(41)
  private _gameQuestAvailability = new Uint8Array(37)
  private _hasGameQuestAvailability = false
  private _questStatus: {
    readonly questId: number
    readonly alertFlags: number
    readonly filterStatus: number
    readonly extra: number
  } | null = null
  private _specialQuestEvent = 0
  private readonly _canGoToAct = new Set<number>()
  private _gameQuests = new Uint16Array(48)
  private readonly _questLog = new QuestLogState()
  private _hasPlayerQuests = false
  private readonly _party = new Map<number, PartyMemberState>()
  /** Detached roster list (`D2Client.dll [0x6fbcbc18]`): holds corpse-first players before `S2C 0x5B` recycles them. */
  private readonly _detachedParty = new Map<number, PartyMemberState>()
  /** Directed player relation table (`roster+0x34`, `D2Client.dll 0x6fb5d7b0 -> 0x6faffe20/0x6faffd10`): `srcId -> (dstId -> u16 flags)`. */
  private readonly _playerRelations = new Map<number, Map<number, number>>()
  private readonly _corpses = new Map<number, number>()
  /** Controlled client unit pointer (`D2Client.dll [0x6fbcbbfc]`, set by `S2C 0x0B` at `0x6fb5d734`). */
  private _controlledUnit: { readonly unitType: UnitTypeName; readonly id: number } | null = null
  /** Low byte of controlled unit classId (`D2Client.dll [0x6fbc991c]`, set by `S2C 0x0B` at `0x6fb5d720`). */
  private _controlledUnitClassId = 0
  /** Monotonic stamp incremented on roster sort/refresh (`D2Client.dll 0x6fb4da70`, triggered by `0x5B`/`0x5C`/`0x75`/`0x7F`). */
  private _rosterSortSeq = 0
  /** Monotonic stamp incremented on pet hostility visual refresh (`0x6fad1cc0` via `0x75`, `0x6fad1bf0` via `0x8C`). */
  private _petHostilityRefreshSeq = 0
  /** True once `0x03 LoadAct` has loaded a client act (`[0x6fbcc3b8] != NULL`). */
  private _hasLoadedAct = false
  /** Monotonic stamp incremented when `S2C 0x01 GameFlags` invokes `InitUI` (`D2Client.dll 0x6fb5fa90 -> 0x6fb73540`). */
  private _gameFlagsInitUiSeq = 0
  /** Count of received `S2C 0x02 GameLogonSuccess` packets (`D2Client.dll [0x6fbcc4e0]`/`[0x6fbcc4e8]`). */
  private _gameLogonSuccessCount = 0
  /** D2GS connection flag (`D2Client.dll [0x6fbcc39c]`), set to `true` by `S2C 0xAF CompressionInfo` (`0x6fb5d46a`). */
  private _serverConnected = false
  /** Last `S2C 0xAF` compression mode byte (`pkt[1]`), or `null` before `0xAF`. */
  private _compressionMode: number | null = null
  /** Act-unloading flag (`D2Client.dll [0x6fbcc3a8]`), set by `S2C 0x05 UnloadDone`, cleared by `S2C 0x04 LoadDone`. */
  private _unloading = false
  /** World-clock timestamp recorded by `S2C 0x05 UnloadDone` (`D2Client.dll [0x6fbc9884]`), compared against `0x2BF20` ms. */
  private _unloadStartedAtMs: number | null = null
  /** Monotonic stamp incremented on `S2C 0x04 LoadDone` (`D2Client.dll 0x6fb5dfe0 -> 0x6fb1d1c0`). */
  private _loadDoneSeq = 0
  /** Raw `S2C 0xB4` disconnect/reject reason code (`u32@1`), or `null` if none recorded. */
  private _lastLogoutReason: number | null = null
  /** Mapped `D2Client.dll [0x6fbc9938]` internal error code from `S2C 0xB4` (`0x6fb5cbf0`), or `null`. */
  private _lastLogoutErrorCode: number | null = null
  /** Last environment state initialized via `D2Common.#10358` (`S2C 0x53` or `S2C 0x5A` event `0x12` eclipse `(5,0,true)`). */
  private _environmentState: WorldEnvironmentState | null = null
  private _environmentOverrideSeq = 0
  /** `S2C 0xB3 SaveChunk` reassembly state (`D2Client.dll 0x6fb5cd70`: `[0x6fbcbbcc]` / `[0x6fbcbbd0]`). */
  private _saveChunkBuf: Uint8Array | null = null
  private _saveChunkOffset = 0
  private _saveChunkTotalSize = 0
  private _lastCompletedSave: Uint8Array | null = null
  private _lastCompletedSaveValidD2s = false
  private _completedSaveSeq = 0
  private readonly _trade: TradeSessionState = {
    active: false,
    lastAction: 0,
    tradeState: 0,
    panelOpen: false,
    lastCloseResult: null,
    pendingModal: null,
    partnerGold: 0,
    selfGold: 0,
    selfAccepted: false,
    partnerAccepted: false,
    acceptDisabled: false,
  }
  /** Active `gpNpcMessageList` (`D2Client.dll [0x6fbc3b10]`, freed & nulled by `S2C 0x27` when `unitType` not in `{1, 2}`). */
  private _npcMessageList: readonly { readonly menu: number; readonly stringId: number }[] | null = null
  /** Last `S2C 0x27` `unitType===2 && slot[0].menu===3` standalone banner (`D2Client.dll [0x6fbc3a60]`). */
  private _standaloneObjectBanner: StandaloneObjectBannerState | null = null
  private _standaloneObjectBannerSeq = 0
  /** Last `S2C 0x27` `unitType===2 && slot[0].menu!==3` object speech scroll (`D2Client.dll [0x6fbc3ac6]/[0x6fbc3af4]`). */
  private _objectSpeechDialog: ObjectSpeechDialogState | null = null
  private _objectSpeechDialogSeq = 0
  /** Target monster ID whose `wantsInteract` was cleared by `S2C 0x28` (`0x6faf6770`) right before `NpcInit`. */
  private _pre0x28WantsInteractUnitId: number | null = null
  /** Item-accept UI state (`D2Client.dll [0x6fbbb214]`: `0` closed, `1` open, `2` wait widget destroyed by `0x58` action 4). */
  private _itemAcceptState = 0
  /** Item-accept UI target unit ID (`D2Client.dll [0x6fbbb21c]`, set by `0x58` action 0). */
  private _itemAcceptTargetUnitId = 0
  /**
   * Inventory screen mode (`D2Client.dll [0x6fbcbc34]`):
   * `0x00` none, `0x06` shop, `0x07` gamble, `0x0A` trade wait/request (`0x6fb41070(0)`),
   * `0x0B` active trade (`0x6fb41070(1)`), `0x0C` stash, `0x0D` stash gold, `0x0E` cube, `0x13` item-accept/orifice.
   * `S2C 0x77 0x11` (`0x6fb48320`) closes stash only when this equals `0x0C` or `0x0D`.
   */
  private _inventoryMode = 0
  /** Ephemeral busy signal fed by L2 before applying `S2C 0x77 0x01` (chat/esc/gold dialog/HUD cursor open). */
  private _tradeIncomingBlocked = false
  /** Ephemeral open UI context fed by L2 before applying `S2C 0x77 0x00/0x01` (`0x6fb09f59..c1` / `0x6fb0a181..e1`). */
  private _pendingTradeOpenUiIds: readonly number[] | null = null
  private _pendingTradeUiConflictPolicy: ((openUiId: number) => number) | null = null
  private _pendingTradeSpeechOpen = false
  private _pendingTradeUiEffects: {
    readonly uiCloseIds: readonly number[]
    readonly uiCancelNpc: boolean
  } | null = null
  /** Queued `C2S 0x4F ClickButton` protocol replies emitted by `S2C 0x77` (`0x01` reject, `0x02`/err cancel, `0x06` gold sync). */
  private readonly _pendingTradeReplies: Array<{
    readonly buttonId: number
    readonly amount: number
    readonly preserveTradeState7?: boolean | undefined
  }> = []
  /** Ephemeral open UI context fed by L2 before applying `S2C 0x5D` (`0x6face42e..0x6face483`). */
  private _pendingQuestOpenUiIds: readonly number[] | null = null
  private _pendingQuestUiConflictPolicy: ((openUiId: number) => number) | null = null
  private _pendingQuest50Effects: Quest50SideEffects | null = null
  private _pendingQuest5DEffects: Quest5DSideEffects | null = null
  private _merc: MercenaryState | null = null
  private readonly _mercHireList: MercHireEntry[] = []
  /** Sparse runtime `Runes.txt` records installed via S2C `0xA6` (`D2Client 0x6fb5bf20 -> D2Common.#10005 0x6fdc0ff0`). */
  private readonly _dynamicRunewordRecords = new Map<number, RunewordTableRecord113c>()
  /** Logical runtime `Runes.txt` table count (`gnRunes` `[0x6fdefbd4]`, expands to `maxIndex + 1`). */
  private _dynamicRunewordCount = 0
  private readonly _queuedUnitPacketDrainListeners = new Set<
    (unit: ClientUnit, ev: QueuedUnitPacket113c) => void
  >()
  private readonly _pendingMercStats = new Map<number, Map<number, number>>()
  /**
   * 1.13c `D2Client.dll` dead-hireling record, written only by S2C 0x9B (`0x6fafa350`):
   * `word [0x6fba23e8]` = name id (`0xFFFF` = none) and `dword [0x6fbcc334]` = revive cost.
   * Merc life/mode packets never touch it; the server clears it with `0x9B(0xFFFF, 0)` after a
   * resurrect/hire (`D2Game.dll` `0x6fc6906a` / `0x6fce0faa`).
   */
  private _deadMercNameId = DEAD_MERC_NAME_ID_NONE
  private _deadMercReviveCost = 0
  private readonly _pets = new Map<number, RosterPetState>()
  private readonly _chatLog: ChatLogEntry[] = []
  private readonly _activeChatStream: ChatLogEntry[] = []
  private _nextChatEntryId = 1
  private _lastWhisperTarget: string | null = null
  private _lastOutgoingWhisperTarget: string | null = null
  /**
   * `/nopickup` flag (D2Client.dll `0x6FBCC2F0`, toggled by the chat command at `0x6fb20abc`): while set,
   * hover selection `0x6fb01e80` skips ground items (`unit type 4`, `0x6fb01ed6` / `0x6fb02011`).
   */
  noPickup = false
  private _lang: 'CHI' | 'ENG' | null = null
  private readonly _squelchedPlayerIds = new Set<number>()
  private readonly _ignoredPlayerIds = new Set<number>()
  private readonly _squelchedPlayerNames = new Set<string>()
  private readonly _ignoredPlayerNames = new Set<string>()
  private readonly _portals = new Map<number, PortalState>()
  private _npcInteraction: NpcInteractionState = {
    npcId: null,
    window: 'none',
    activeWindow: 'none',
    stashOpen: false,
    cubeOpen: false,
  }
  private _awaitingArtisanConfirmNpcId: number | null = null
  private _pendingQuestObjectInteract: {
    readonly objectId: number
    readonly classId: number
    readonly mode: number
    readonly sentAtMs: number
  } | null = null
  private _lastQuestQolHint: { readonly text: string; readonly atMs: number } | null = null
  private readonly _npcTalkFlagsByAct = new Map<number, Uint16Array>()
  /** Act-independent NPC classIds (`0..MONSTATS_HCIDX_COUNT-1`) marked played by S2C 0x91 (D2Client.dll 0x6faf5dd0) or local greeting. */
  private readonly _npcIntroPlayedIds = new Set<number>()
  /** Pending server-initiated cancelable-panel close from S2C 0x62 unitType 2/4/6 (D2Client.dll 0x6faf941a -> 0x6fb6e350). */
  private _pendingCloseCancelablePanels = false
  private _closeCancelablePanelsSeq = 0
  /** Monotonic stamp incremented when equipped-item refresh runs (D2Client.dll 0x6fb32fe0). */
  private _equipmentRecalcSeq = 0
  /** Monotonic stamp incremented on remote-player `0x6fb32fe0` refresh (S2C 0x20 stats 0/2). */
  private _remoteEquipmentRecalcSeq = 0
  /** Monotonic stamp incremented when local player level-up item/skill refresh runs (`D2Client.dll 0x6fb5c970`). */
  private _levelItemSkillRefreshSeq = 0
  /** Waiting-for-skill-update flag (`D2Client.dll [0x6fbcbfb8]`, cleared to 0 by S2C 0x21 at `0x6fb5c955`). */
  private _waitingForSkillUpdate = false
  /**
   * Persistent cursor targeting state (`D2Client.dll 0x6fb36a40`):
   * `[0x6fbcb834]` (itemId), `[0x6fbcb858]` (icon), `[0x6fbcb854]` (mode: 5 idle / 6 target), `[0x6fbcb864]` (state: 1 idle / 6 target).
   */
  private _cursorTargetState: {
    readonly itemId: number
    readonly icon: number
    readonly skillId: number
    readonly mode: 5 | 6
    readonly state: 1 | 6
  } = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
  /** Warp-fade end timestamp in ms (`[0x6fbcc554] = GetTickCount() + 0x1f4`, `D2Client.dll 0x6fb57f1f -> 0x6fac0ea0`). */
  private _warpFadeUntilMs = 0
  /** Most recent local-player position check via `D2Client.dll 0x6fada1b0` (triggers C2S 0x5F at L2 when drifted). */
  private _lastSelfDriftCheck: {
    readonly serverX: number
    readonly serverY: number
    readonly clientX: number
    readonly clientY: number
    readonly targetX: number
    readonly targetY: number
    readonly threshold: number
    readonly flag: 0 | 1 | 2
    readonly drifted: boolean
  } | null = null
  private readonly _npcInfoByUnitId = new Map<
    number,
    {
      readonly npcInfoRaw?: Uint8Array | undefined
      readonly messages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
      readonly allMessages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
    }
  >()
  private readonly _pendingWantsInteractUnitIds = new Set<number>()
  private _lastNpcTransaction: NpcTransactionRecord | null = null
  /**
   * Pending NPC shop sell removal state (`D2Client.dll [0x6fbc978e]` awaitingRemoval, `[0x6fbc9781]` result,
   * `[0x6fbc9786]` itemId), armed by `S2C 0x2A` (`0x6fafb688`) and completed by `S2C 0x42` (`0x6fb32fb6 -> 0x6faf7ab0`).
   */
  private _npcShopPendingTx: {
    readonly awaitingRemoval: boolean
    readonly result: number
    readonly itemId: number
  } = { awaitingRemoval: false, result: 0, itemId: 0 }
  /** Shop cooldown deadline in ms (`D2Client.dll [0x6fbc974f]`, written by `0x6faf7ab0`). */
  private _npcShopCooldownUntilMs = 0
  /** Timestamp of last normal outgoing NPC shop request (`D2Client.dll [0x6fbd2309]`, written at `0x6faf7039`). */
  private _npcShopLastSendMs = 0
  /** Timestamp of last aborted/desynced NPC shop transaction (`D2Client.dll [0x6fbd2301]`, `0x6faf71cc`/`0x6faf8558`). */
  private _npcShopLastAbortMs = 0
  /** Aborted/desynced NPC shop transaction counter (`D2Client.dll [0x6fbd2305]`, `0x6faf71d2`/`0x6faf855e`, clamped to 10 in `0x6faf7ad8`). */
  private _npcShopAbortCount = 0
  /** Monotonic count of `D2Client.dll 0x6faf7ab0` NPC shop timer/cooldown refreshes. */
  private _npcShopRefreshSeq = 0
  /** True during offline capture replay after observing C2S `0x38` trade/gamble without mutating `npcInteraction.npcId`. */
  private _s2cReplayShopOpen = false

  /** Marks whether an offline capture stream observed C2S `0x38` (trade/gamble shop open, `[0x6fbc9721]`). */
  setReplayShopOpen(open: boolean): void {
    this._s2cReplayShopOpen = open
  }

  getNpcMessages(npcId: number): readonly { readonly menu: number; readonly stringId: number }[] | undefined {
    return this._npcInfoByUnitId.get(npcId)?.messages ?? (this._npcInteraction.npcId === npcId ? this._npcInteraction.messages : undefined)
  }

  /**
   * One-shot read of `NpcInteractionState.hadWantsInteract`: true when the NPC the client just
   * `NpcInit`'d carried the S2C 0x8A overhead `!` flag. Reading clears it so the auto-greeting
   * fires exactly once per interaction.
   */
  consumeNpcInitWantsInteract(): boolean {
    if (this._npcInteraction.hadWantsInteract !== true) return false
    this._npcInteraction = { ...this._npcInteraction, hadWantsInteract: undefined }
    return true
  }
  private _npcTransactionSeq = 0
  private readonly _pendingGambleIdentifyItemIds: number[] = []
  /** Outstanding gamble `0x32 NpcBuy` requests awaiting their purchased item (#1006). */
  private _pendingGambleBuyCount = 0
  private _pendingCursorItemAssign: {
    readonly cancelled: boolean
    readonly icon: number
    readonly itemId: number
    readonly skillId: number
    readonly autoOpenInventory: boolean
    readonly itemFound: boolean
  } | null = null
  private _clockMs: number | null = null
  private _clockExplicit = false
  private readonly _changeListeners = new Set<(ev: ServerEvent) => void>()
  private readonly _pendingBeltPickupItemIds = new Set<number>()

  consumePendingGambleIdentifyItems(): number[] {
    if (this._pendingGambleIdentifyItemIds.length === 0) return []
    return this._pendingGambleIdentifyItemIds.splice(0, this._pendingGambleIdentifyItemIds.length)
  }

  /** Consumes the most recent S2C 0x3F AssignCursorItem UI notification (`D2Client.dll 0x6fb36a40`). */
  consumePendingCursorItemAssign(): {
    readonly cancelled: boolean
    readonly icon: number
    readonly itemId: number
    readonly skillId: number
    readonly autoOpenInventory: boolean
    readonly itemFound: boolean
  } | null {
    const cur = this._pendingCursorItemAssign
    this._pendingCursorItemAssign = null
    return cur
  }

  /** Persistent S2C 0x3F cursor targeting state (`[0x6fbcb834/54/58/64]`). */
  get cursorTargetState(): {
    readonly itemId: number
    readonly icon: number
    readonly skillId: number
    readonly mode: 5 | 6
    readonly state: 1 | 6
  } {
    return this._cursorTargetState
  }

  /** Waiting-for-skill-update flag (`D2Client.dll [0x6fbcbfb8]`, cleared by S2C 0x21 on valid unit). */
  get waitingForSkillUpdate(): boolean {
    return this._waitingForSkillUpdate
  }
  set waitingForSkillUpdate(value: boolean) {
    this._waitingForSkillUpdate = value
  }

  private readonly _soundRequests: WorldSoundRequest[] = []
  /**
   * Missiles whose travel sound was started (`missile-spawn`) and not yet stopped (`missile-destroy`).
   * `drainWorldSoundRequests` stops the ones whose unit is gone, whatever path removed it (#991).
   */
  private readonly _soundMissileIds = new Set<number>()
  /**
   * Objects whose mode-bound loop sound was started (`unit-loop-start`) and not yet stopped (`unit-loop-stop`).
   * `drainWorldSoundRequests` / `reset` stop the ones whose unit left the world (0x0A, RoomHide, LoadAct, #998).
   */
  private readonly _soundLoopObjectIds = new Set<number>()
  private readonly _deadSoundUnitIds = new Set<number>()
  private _speechPendingCount = 0

  get speechPendingCount(): number {
    return this._speechPendingCount
  }

  pushSoundRequest(req: WorldSoundRequest): void {
    pushSoundRequestImpl.call(this as unknown as ClientWorldInternal, req)
  }

  queueWorldSoundRequest(req: Record<string, unknown>): void {
    this.pushSoundRequest(req as unknown as WorldSoundRequest)
  }

  emitSkillCastSound(opts: {
    readonly skillId?: number | undefined
    readonly charclass?: string | number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly unitId?: number | undefined
    readonly local?: boolean | undefined
    readonly unitType?: UnitType | undefined
    readonly itemOrigin?: boolean | undefined
  }): void {
    emitSkillCastSoundImpl.call(this as unknown as ClientWorldInternal, opts)
  }

  emitSkillKeyframeSound(opts: {
    readonly skillId?: number | undefined
    readonly flag?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly unitId?: number | undefined
    readonly local?: boolean | undefined
    readonly weaponSoundId?: number | undefined
    readonly unitType?: UnitType | undefined
  }): void {
    emitSkillKeyframeSoundImpl.call(this as unknown as ClientWorldInternal, opts)
  }

  emitMissileSpawnSound(opts: {
    readonly missileId?: number | string | undefined
    readonly entityId?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
  }): void {
    emitMissileSpawnSoundImpl.call(this as unknown as ClientWorldInternal, opts)
  }

  emitMissileImpactSound(opts: {
    readonly missileId?: number | string | undefined
    readonly entityId?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly prog?: boolean | undefined
  }): void {
    emitMissileImpactSoundImpl.call(this as unknown as ClientWorldInternal, opts)
  }

  emitUnitDeathSound(opts: {
    readonly unitType?: number | string | undefined
    readonly unitId?: number | undefined
    readonly classId?: number | undefined
    readonly soundId?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
  }): void {
    emitUnitDeathSoundImpl.call(this as unknown as ClientWorldInternal, opts)
  }

  private readonly _monsterNextNeutralSoundTick = new Map<number, number>()
  private _lastGlobalNeutralSoundTick = -200

  emitMonsterModeSound(unit: ClientUnit, rawMode: number, skillId?: number): void {
    emitMonsterModeSoundImpl.call(this as unknown as ClientWorldInternal, unit, rawMode, skillId)
  }

  /** 1.13c D2Client `0x6FB6F935` ("PopupHireling" user preference): suppresses merc hire tip when true. */
  popupHirelingDisabled = false
  /** `D2Client.dll 0x6FBD23F3` (`bSpeaking`): suppresses `S2C 0x5D` selected-quest override (`0x6FACE523`) while quest speech replays. */
  get questLogSpeaking113c(): boolean {
    return this._questLog.speaking
  }

  set questLogSpeaking113c(value: boolean) {
    this._questLog.speaking = Boolean(value)
  }

  /** MonStats ids queued by S2C 0xA4 / 0x5D (D2Client.dll 0x6fb5d760 / 0x6face42f -> 0x6fb1a0c0) for asset preloading. */
  readonly _monsterPreloadRequests: number[] = []

  /** Queue a MonStats classId for background art preloading (`D2Client.dll 0x6FB1A0C0`, drained by `main.ts`). */
  requestMonsterPreload(classId: number): void {
    const cls = Math.trunc(classId)
    if (!Number.isFinite(cls) || cls < 0) return
    if (!this._monsterPreloadRequests.includes(cls)) {
      this._monsterPreloadRequests.push(cls)
    }
  }

  /**
   * Transient skill message rewrite from 1.13c D2Client `0x6FAC9030` (`sCheckSkillMessage`):
   * when `AttackNoMana=1` falls back to Attack (0), clears `itemGuid` (`0xFFFFFFFF`, native skill)
   * on the outgoing skill command prediction.
   */
  _pendingSkillFallback0x6FAC9030: { readonly hand: 'left' | 'right'; readonly skillId: number; readonly itemGuid: number } | null = null

  setPendingSkillFallback0x6FAC9030(hand: 'left' | 'right', skillId: number, itemGuid: number): void {
    this._pendingSkillFallback0x6FAC9030 = { hand, skillId, itemGuid }
  }

  /** Returns and clears the MonStats ids the server asked the client to preload (S2C 0xA4). */
  drainMonsterPreloadRequests(): number[] {
    return this._monsterPreloadRequests.splice(0)
  }

  drainWorldSoundRequests(): WorldSoundRequest[] {
    // Stop the travel sound of every missile that left the world through a path without its own
    // missile-destroy (collision, server removal, area cleanup...); a looping travel sound would never end (#991).
    for (const entityId of this._soundMissileIds) {
      if (!this._units.has(makeUnitKey('missile', entityId))) {
        this._soundMissileIds.delete(entityId)
        this._soundRequests.push({ kind: 'missile-destroy', entityId })
      }
    }
    // 0x6fb56d61 -> 0x6fad3120 -> 0x6fb38c20: stop the mode-bound loop sound of every object that left the world (#998).
    for (const objectId of this._soundLoopObjectIds) {
      if (!this._units.has(makeUnitKey('object', objectId))) {
        this._soundLoopObjectIds.delete(objectId)
        this._soundRequests.push({
          kind: 'unit-loop-stop',
          unit: { unitType: 'object', id: objectId },
        })
      }
    }
    if (this._soundRequests.length === 0) return []
    return this._soundRequests.splice(0, this._soundRequests.length)
  }

  private _nextMissileId = 0x70000000
  private _nextOverlayId = 1
  private _questFxSeed: D2Seed = { lo: 1, hi: LIGHT_SEED_HI }
  /** 0x6fbcc2ec: special quest event 19 armed the worldstone shake. */
  private _worldstoneShakeArmed = false
  /** 0x6fbd3478: the worldstone shake of the current level visit was created. */
  private _worldstoneShakeSpawned = false
  /** `D2Client.dll 0x6FACBE90`: previous local player area / town flag `[0x6FBCB7FC]`, LOS draw flag `[0x6FBCBF74]` (`#10685`), and NPC welcome-back monster classIds (`0x6FAFA3D0`). */
  private _lastRoomChangeAreaId = 0
  private _wasPlayerInTown = false
  private _roomLosDrawFlag = false
  /** `D2Client.dll 0x6FBA37BA` (`+0x12`): set to 1 solely by `S2C 0x91` (`0x6FAF5E10`), cleared on reset (`0x6FAF6A53`) or consume (`0x6FAFA80E`). */
  readonly _npcWelcomeBackFlags = new Set<number>()
  /** Tracks NPC classIds whose S2C 0x91 welcome-back greeting has already been consumed this game so fallback client intro speech does not replay over it. */
  readonly _npcWelcomeBackConsumedIds = new Set<number>()
  /** `D2Client.dll 0x6FBA37BD` (`+0x15`): starts 1 in static table, cleared to 0 on first greeting (`0x6FAFA822`/`0x6FAFAAC2`); tracks consumed classIds. */
  readonly _npcGreetingConsumedIds = new Set<number>()
  /** `D2Client.dll 0x6FAF83B0` (`[0x6FBC975F]` / `[0x6FBC974B]`): active NPC transaction wait dialog & 60s (`0xEA60`) hard timeout. */
  _npcTxnWaitActive = false
  _npcTxnHardTimeoutMs = 0
  /** `D2Client.dll 0x6FAF8457..0x6FAF84C3` (`[0x6FBC97B4]`/`[0x6FBC97B8]`/`[0x6FBC97BC]`): Nihlathak (`0x202`) idle voice `0x11D0` timer. */
  _nihlathakIdlePlayed = false
  _nihlathakIdleArmed = false
  _nihlathakIdleDeadlineMs = 0
  /** `D2Client.dll 0x6FBCC4C4`: last global combat/flee sound tick (`0x6FAD2C10` 4-tick cooldown). */
  _lastCombatSoundTick = -100
  /** `D2Client.dll 0x6FADB1EC..0x6FADB299`: pending C2S `0x4B` RequestEntityUpdate queue driven by `dwFlags & 0x800000` + `dwFlagsEx & 0x20`. */
  readonly _pendingEntityUpdateRequests: Array<{ readonly unitType: number; readonly id: number }> = []
  private _screenShake: ScreenShakeState = {
    active: false,
    startMs: 0,
    rampUpMs: 0,
    sustainMs: 0,
    rampDownMs: 0,
    amplitude: 0,
    offsetX: 0,
    offsetY: 0,
  }
  _screenShakeSoundActive = false
  _screenShakeSoundVol = 0
  _screenShakeSoundUnitId = 0
  private _lastLocalCastSkillId = -1
  private _lastLocalCastAtMs = -1000
  private _simTimeMs = 0
  private _timeMs = 0
  private _tickAccumulatorMs = 0
  private _skillDelayUntilMs = 0
  private _skillDelayDurationMs = 0
  private _notedCommands = new WeakSet<object>()
  private readonly _blockedSubTiles = new Set<string>()
  private readonly _missileBlockedSubTiles = new Set<string>()
  private readonly _unblockedSubTiles = new Set<string>()
  /** Dynamic per-subtile collision bitmasks stamped by skills/states (e.g. Nest `#167` bit `0x100`, `0x6FB22290`). */
  private readonly _dynamicSubTileCollisionBits = new Map<string, number>()
  /** Object-unit footprints currently stamped into `_blockedSubTiles` (unit key -> stamped sub-tile keys). */
  private readonly _objectCollisionFootprints = new Map<string, readonly string[]>()
  /** Object-unit footprints with `BlockMissile=1` / `BlocksVis=1` stamped into `_missileBlockedSubTiles`. */
  private readonly _objectMissileCollisionFootprints = new Map<string, readonly string[]>()
  /** Open door / bridge footprints that clear static `COLLIDE_DOOR` bits (`UNITS_FreeCollisionPath` `0x6FD818C0`). */
  private readonly _objectUnblockedFootprints = new Map<string, readonly string[]>()
  private _collisionChecker: ((subX: number, subY: number) => boolean) | null = null
  /**
   * D2Common #10754(#10331(unit), UNIT_OBJECT, classId) stand-in: the first object of `classId` in the room containing
   * sub-tile (`subX`, `subY`) or one of its near rooms (the session owns the room layout).
   */
  private _nearRoomObjectFinder: ((subX: number, subY: number, classId: number) => ClientUnit | null) | null = null
  private _missileCollisionChecker:
    | ((subX: number, subY: number, collideType: number) => boolean)
    | null = null
  private _collisionMaskChecker:
    | ((subX: number, subY: number, maskBits: number) => boolean)
    | null = null
  private _collisionWordReader:
    | ((subX: number, subY: number) => number | undefined)
    | null = null
  private _collisionContextGetter: (() => unknown) | null = null
  private _collisionContextKey: unknown = null
  private _collisionRevision = 0
  private _revealedAreaIdsCache: number[] | null = null
  private _pendingMeleeAttack: {
    readonly skillId: number
    readonly hand: 'left' | 'right'
    readonly target: UnitRef
    readonly startedAtMs: number
  } | null = null
  private readonly _playerPathUnits = new Map<number, PathUnit>()
  readonly npcMotion: NpcMotion

  constructor() {
    this.npcMotion = new NpcMotion({
      resolveTargetUnit: (unitType, unitId) => this.resolvePathUnitForNpcMotion(unitType, unitId),
      // SyntheticRoomStore uses this callback exclusively to bake base terrain bit 0x0001 (COLLIDE_BLOCK_PLAYER);
      // restrict dynamic bit checks to 0x0001 so monster/player pattern reservations (0x0100/0x0080, already written
      // directly into room.grid by COLLISION_SetMaskWithPattern) are never promoted into solid 0x0001 walls.
      isSubTileBlocked: (subX, subY) => this.isSubTileBlocked(subX, subY, 0x0001),
      getCollisionRevision: () => this.collisionRevision,
      getAnimMetrics: (classId, mode, unitId) => {
        let unit = unitId !== undefined ? this._monsters.get(unitId) : undefined
        if (!unit || unit.classId !== classId) {
          unit = undefined
          for (const m of this._monsters.values()) {
            if (m.classId === classId) {
              unit = m
              break
            }
          }
        }
        const frameCount =
          unit?.totalFrames && unit.totalFrames > 0
            ? unit.totalFrames
            : getMonsterModeBaseFrameCount113c(
                classId,
                mode,
                unit?.castState?.skillId ?? unit?.lastSkillId,
              )
        // Engine base speed for this monster's CURRENT mode (pAnimData->dwAnimSpeed) —
        // NOT a flat 256 and NOT the previous mode's scaled `unit.animStepSpeed256` (#852).
        const animSpeed =
          unit?.animSpeed && unit.animSpeed > 0
            ? Math.round((unit.animSpeed / 16) * 256)
            : getMonsterModeBaseAnimSpeed256(classId, mode)
        return { frameCount, animSpeed }
      },
      onUnitUpdated: (npcUnit, prevMode, animRestarted) =>
        this.syncClientUnitFromNpcMotion(npcUnit, prevMode, animRestarted),
      getLocalPlayerPos: () =>
        this._self.x !== 0 || this._self.y !== 0 ? { x: this._self.x, y: this._self.y } : null,
      onMonUniqueEvent: (npcUnit, evIdx) => {
        const u = this._monsters.get(npcUnit.dwUnitId)
        if (u) {
          dispatchMonUniqueEvent113c(this as unknown as ClientWorldInternal, u, evIdx)
        }
      },
      onMonsterAttachOverlay: (npcUnit, overlayId) => {
        const u = this._monsters.get(npcUnit.dwUnitId)
        if (u) {
          this.attachServerOverlay(u, overlayId)
        }
      },
      onEvilHutDeathObject: (npcUnit) => {
        const u = this._monsters.get(npcUnit.dwUnitId)
        if (!u) return
        const clientObjId = 940000 + ((this._nextOverlayId++ & 0x7fff))
        this.apply({
          type: 'UnitAssign',
          unit: {
            unitType: 'object',
            id: clientObjId,
            classId: 478,
            x: u.x,
            y: u.y,
            mode: 2,
            flags: 0x200000,
          },
        })
      },
      onCatapultMode4End: (npcUnit) => {
        const u = this._monsters.get(npcUnit.dwUnitId)
        if (u) {
          u.targetUnit = undefined
        }
      },
      onSplEndDeathSplit: (npcUnit) => {
        // D2Client.dll 0x6FAFE3CF -> 0x6FAFD610: MonStats.bin SplEndDeath === 1 -> wMinion1
        // (fetishshaman1..5 278..282 -> fetish1..5 141..145; fetishshaman6..8 662..664 -> fetish6..8 656..658).
        const u = this._monsters.get(npcUnit.dwUnitId)
        if (!u) return
        const SPL_END_DEATH_MINION1_113C: Readonly<Record<number, number>> = {
          278: 141,
          279: 142,
          280: 143,
          281: 144,
          282: 145,
          662: 656,
          663: 657,
          664: 658,
        }
        const splitTarget = SPL_END_DEATH_MINION1_113C[u.classId]
        if (splitTarget !== undefined) {
          this.npcMotion.changeMonsterClass0x6FAFD610(u.id, splitTarget)
          u.classId = splitTarget
          const monRow = MONSTATS_113C_ROWS[splitTarget]
          if (monRow) {
            const diffIdx = Math.max(0, Math.min(2, this.difficulty | 0)) as 0 | 1 | 2
            u.stats.set(36, monRow.resDm[diffIdx] ?? 0, 0)
            u.stats.set(37, monRow.resMa[diffIdx] ?? 0, 0)
            u.stats.set(39, monRow.resFi[diffIdx] ?? 0, 0)
            u.stats.set(41, monRow.resLi[diffIdx] ?? 0, 0)
            u.stats.set(43, monRow.resCo[diffIdx] ?? 0, 0)
            u.stats.set(45, monRow.resPo[diffIdx] ?? 0, 0)
          }
          this.initMonsterPaletteIndex(u)
        }
      },
      onSpiderLayStep: (npcUnit) => {
        // D2Client.dll 0x6FADA700 -> 0x6FB078F0: STATE_SPIDERLAY (22) spawns client spider web trail on new sub-tile.
        const u = this._monsters.get(npcUnit.dwUnitId)
        if (!u || u.dead) return
        u.x = npcUnit.preciseX
        u.y = npcUnit.preciseY
        u.setDirection(npcUnit.direction)
        ;(u as unknown as { _spiderLayNpcTick?: number })._spiderLayNpcTick = this.frameCount
        tickSpiderLayTrail0x6FB078F0(
          this as unknown as ClientWorldInternal,
          u,
          true,
          npcUnit.subtileX,
          npcUnit.subtileY,
        )
      },
    })
  }

  /**
   * Monotonically increasing revision counter for map/sub-tile collision state.
   */
  get collisionRevision(): number {
    if (this._collisionContextGetter !== null) {
      const nextKey = this._collisionContextGetter()
      if (nextKey !== this._collisionContextKey) {
        this._collisionContextKey = nextKey
        this._collisionRevision++
      }
    }
    return this._collisionRevision
  }

  /**
   * Explicitly marks the static/synthetic collision state as dirty so `NpcRoomStore` refreshes on next check.
   */
  bumpCollisionRevision(): void {
    this._collisionRevision++
  }

  resolvePathUnitForNpcMotion(unitType: number, unitId: number): PathUnit | null {
    if (unitType === 1) {
      return this.npcMotion.getUnit(unitId) ?? null
    }
    if (unitType === 0) {
      // D2Client.dll 0x6FADA070 / 0x6FB56040: look up in server unit table 0x6fbba608;
      // return null immediately if absent (never synthesize a missing player from _self.x/y).
      const playerUnit = this.getUnit('player', unitId)
      if (!playerUnit) {
        return null
      }
      const px = playerUnit.x
      const py = playerUnit.y
      let pathUnit = this._playerPathUnits.get(unitId)
      if (!pathUnit || !pathUnit.pDynamicPath) {
        const created: PathUnit = {
          dwUnitType: UNIT_PLAYER,
          dwClassId: playerUnit.classId,
          dwUnitId: unitId,
          dwAnimMode: playerUnit.mode,
          dwFlags: playerUnit.dead ? 0x10000 : 0,
          dwFlagEx: 0,
          pDynamicPath: null,
          pStaticPath: null,
          objectTxt: null,
        }
        const path = PATH_AllocDynamicPath(null, Math.floor(px), Math.floor(py), created, false)
        created.pDynamicPath = path
        this._playerPathUnits.set(unitId, created)
        pathUnit = created
      }
      pathUnit.dwAnimMode = playerUnit.mode
      pathUnit.dwFlags = playerUnit.dead ? 0x10000 : 0
      if (pathUnit.pDynamicPath) {
        const room = this.npcMotion.findOrCreateRoomAt(Math.floor(px), Math.floor(py), null)
        pathUnit.pDynamicPath.pRoom = room
        PATH_SetPrecisionX(pathUnit.pDynamicPath, Math.round(px * 65536) + 0x8000)
        PATH_SetPrecisionY(pathUnit.pDynamicPath, Math.round(py * 65536) + 0x8000)
        PATH_UpdateClientCoords(pathUnit.pDynamicPath)
      }
      return pathUnit
    }
    // D2Client.dll 0x6FADA070 / 0x6FB56040: resolve server object (2), item (4), and tile (5) units!
    if (unitType === 2 || unitType === 4 || unitType === 5) {
      const targetUnit = this.getUnit(unitType, unitId)
      if (!targetUnit) return null
      const tx = Math.floor(targetUnit.x)
      const ty = Math.floor(targetUnit.y)
      const room = this.npcMotion.findOrCreateRoomAt(tx, ty, null)
      let objTxt: PathUnit['objectTxt'] = null
      if (unitType === 2) {
        const meta = CANONICAL_113C_OBJECTS[targetUnit.classId]
        const rec =
          Number.isInteger(targetUnit.classId) &&
          targetUnit.classId >= 0 &&
          targetUnit.classId < OBJECTS_TXT_113C.length
            ? getObjectsTxtRecord113c(targetUnit.classId)
            : undefined
        const mask = meta?.hasCollisionMask ?? 0
        objTxt = {
          sizeX: meta?.sizeX ?? 0,
          sizeY: meta?.sizeY ?? 0,
          isDoor: (rec?.isDoor ?? 0) !== 0 || Boolean(meta?.isDoor),
          orientation: 0,
          blocksVis: false,
          blockMissile: false,
          subClass: targetUnit.classId === 59 || targetUnit.classId === 60 ? 4 : 0,
          hasCollision: [0, 1, 2, 3, 4, 5, 6, 7].map((m) => ((mask >>> m) & 1) !== 0),
        }
      }
      return {
        dwUnitType: unitType as PathUnit['dwUnitType'],
        dwClassId: targetUnit.classId,
        dwUnitId: unitId,
        dwAnimMode: targetUnit.mode,
        dwFlags: targetUnit.flags,
        dwFlagEx: targetUnit.flagsEx,
        pDynamicPath: null,
        pStaticPath: {
          room,
          x: tx,
          y: ty,
        },
        objectTxt: objTxt,
      }
    }
    return null
  }

  private syncClientUnitFromNpcMotion(
    npcUnit: NpcMotionUnit,
    prevNpcMode?: number,
    animRestarted?: boolean,
  ): void {
    const unit = this.getUnit('monster', npcUnit.dwUnitId)
    if (!unit) return
    const wasDead = unit.dead
    const prevClientMode = unit.mode
    unit.x = npcUnit.preciseX
    unit.y = npcUnit.preciseY
    unit.hitClass = npcUnit.hitClass
    if (npcUnit.monsterData17Updated) {
      unit.monsterData17 = npcUnit.monsterData17
    }
    if (unit.monsterSkills && npcUnit.monsterSkills !== unit.monsterSkills) {
      npcUnit.monsterSkills = unit.monsterSkills
    }
    unit.lastServerX = npcUnit.lastServerX
    unit.lastServerY = npcUnit.lastServerY
    if (npcUnit.pDynamicPath) {
      unit.footprintCollisionMask = npcUnit.pDynamicPath.nFootprintCollisionMask
      unit.collisionMask = npcUnit.pDynamicPath.nMoveTestCollisionMask
    }
    const npcDead =
      (npcUnit.dwFlags & 0x10000) !== 0 ||
      npcUnit.dwAnimMode === MONMODE_DEATH ||
      npcUnit.dwAnimMode === MONMODE_DEAD
    if (npcDead) {
      unit.mode = npcUnit.dwAnimMode
      unit.dead = true
    } else if (!wasDead) {
      unit.mode = npcUnit.dwAnimMode
    }
    if (unit.mode !== 14) {
      unit.activeSeqMode = undefined
    }
    if (!wasDead && unit.dead) {
      unit.diedAtMs = this._timeMs
    }
    if (!unit.dead && npcUnit.lifeByte > 0) {
      unit.lifePct = npcUnit.lifeByte
    }
    unit.moving = npcUnit.moving
    unit.moveMode =
      npcUnit.dwAnimMode === MONMODE_RUN
        ? 'run'
        : npcUnit.dwAnimMode === MONMODE_KNOCKBACK
          ? 'knockback'
          : npcUnit.moving
            ? 'walk'
            : 'stop'
    unit.syncTurnState(npcUnit.direction, npcUnit.targetDirection, npcUnit.turnStepDir)
    unit.animStepSpeed256 = npcUnit.wAnimSpeed
    const modeChanged =
      (prevNpcMode !== undefined && prevNpcMode !== npcUnit.dwAnimMode) ||
      prevClientMode !== npcUnit.dwAnimMode
    if (modeChanged || animRestarted) {
      const now = this._clockMs !== null ? this._clockMs : this._timeMs
      unit.modeStartedAtMs = now
      if (isMonsterOneShotMode(npcUnit.dwAnimMode) || npcUnit.dwAnimMode === 14) {
        unit.animStartedAtMs = now
      } else {
        unit.animStartedAtMs = undefined
        if (
          npcUnit.dwAnimMode === 0 ||
          npcUnit.dwAnimMode === 2 ||
          npcUnit.dwAnimMode === 12 ||
          npcUnit.dwAnimMode === 15 ||
          (npcUnit.dwAnimMode === 1 && modeChanged)
        ) {
          this.clearUnitCastState(unit)
        }
      }
      if (npcUnit.dwAnimMode === MONMODE_DEAD) {
        clearClientMonsterDeadModeOverlays113c(unit)
      }
    }
    if (npcUnit.pDynamicPath && npcUnit.moving) {
      unit.targetX = npcUnit.pDynamicPath.tTargetCoord.X
      unit.targetY = npcUnit.pDynamicPath.tTargetCoord.Y
    } else if (!npcUnit.moving) {
      unit.targetX = unit.x
      unit.targetY = unit.y
    }
    if ((npcUnit.dwFlags & 0x01) !== 0) {
      npcUnit.dwFlags = (npcUnit.dwFlags & ~0x01) >>> 0
      this.emitMonsterModeSound(unit, npcUnit.dwAnimMode)
    }
  }

  /**
   * Returns `true` when `skillId` has a casting delay (`delay > 0` in 1.13c `Skills.txt`)
   * and the player currently has state 121 (`skilldelay`) active.
   */
  isSkillOnCooldown(skillId: number, nowMs?: number): boolean {
    const delayFrames = SKILLS_BY_ID[skillId]?.delay ?? 0
    if (delayFrames <= 0) return false
    const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
    const hasDelayState = this._self.states.has(121) || Boolean(selfUnit?.states.has(121))
    if (!hasDelayState) return false
    if (this._skillDelayUntilMs > 0) {
      const effNow =
        nowMs !== undefined && Number.isFinite(nowMs)
          ? nowMs
          : this._clockMs
      if (effNow !== null && effNow >= this._skillDelayUntilMs) {
        return false
      }
    }
    return true
  }

  getSkillCooldownRemainingMs(skillId: number, nowMs?: number): number {
    if (!this.isSkillOnCooldown(skillId, nowMs)) return 0
    const effNow =
      nowMs !== undefined && Number.isFinite(nowMs)
        ? nowMs
        : (this._clockMs ?? 0)
    if (this._skillDelayUntilMs > effNow) {
      return this._skillDelayUntilMs - effNow
    }
    return this._skillDelayDurationMs || (SKILLS_BY_ID[skillId]?.delay ?? 0) * 40
  }

  get pendingMeleeAttack(): {
    readonly skillId: number
    readonly hand: 'left' | 'right'
    readonly target: UnitRef
    readonly startedAtMs: number
  } | null {
    return this._pendingMeleeAttack
  }

  hasPendingMeleeAttack(): boolean {
    return this._pendingMeleeAttack !== null
  }

  cancelPendingMeleeAttack(): void {
    this._pendingMeleeAttack = null
  }

  isSelfMeleeSkill(skillId: number): boolean {
    if (
      skillId === 107 ||
      skillId === 132 ||
      skillId === 143 ||
      skillId === 151 ||
      skillId === 275
    ) {
      return false
    }
    return isMeleeSkill113c(skillId, this._containers.equipmentBySlot)
  }

  getSelfWeaponRangeAdder(): number {
    return resolveEquippedWeaponRangeAdder(this._containers.equipmentBySlot)
  }

  getUnitSizeX(unit: ClientUnit): number {
    if (unit.unitType === 'player') return 2
    if (unit.unitType === 'monster') return getMonsterSizeXByHcIdx(unit.classId)
    if (unit.unitType === 'object') return CANONICAL_113C_OBJECTS[unit.classId]?.sizeX ?? 2
    return 2
  }

  isTargetInSelfMeleeRange(
    targetUnit: ClientUnit,
    selfXOverride?: number,
    selfYOverride?: number,
  ): boolean {
    const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
    const sx =
      selfXOverride ??
      (selfUnit && (selfUnit.x !== 0 || selfUnit.y !== 0) ? selfUnit.x : this._self.x)
    const sy =
      selfYOverride ??
      (selfUnit && (selfUnit.x !== 0 || selfUnit.y !== 0) ? selfUnit.y : this._self.y)
    const rangeAdder = this.getSelfWeaponRangeAdder()
    const targetSizeX = this.getUnitSizeX(targetUnit)
    const isTargetMoving =
      targetUnit.mode === 2 ||
      targetUnit.mode === 15 ||
      targetUnit.moveMode === 'walk' ||
      targetUnit.moveMode === 'run'
    const collisionFn =
      this._collisionChecker !== null || this._blockedSubTiles.size > 0
        ? (x: number, y: number) => this.isSubTileBlocked(x, y)
        : null
    return isInMeleeRange113c(
      sx,
      sy,
      2,
      targetUnit.x,
      targetUnit.y,
      targetSizeX,
      rangeAdder,
      isTargetMoving,
      collisionFn,
      targetUnit.unitType === 'monster' ? targetUnit.classId : undefined,
    )
  }

  /**
   * Checks whether a pending walk-to-melee-range chase has reached `UNITS_IsInMeleeRange`
   * (`D2Common_10399`), and if so transitions the local player into the attack animation (`sub_6FC7F780`).
   * Returns `true` when the melee swing is triggered on this check.
   */
  checkPendingMeleeAttack(
    nowMs?: number,
    selfXOverride?: number,
    selfYOverride?: number,
  ): boolean {
    const pending = this._pendingMeleeAttack
    if (!pending) return false
    const targetUnit = this.getUnit(pending.target.unitType, pending.target.id)
    if (
      !targetUnit ||
      targetUnit.dead ||
      (targetUnit.unitType === 'monster' &&
        (targetUnit.mode === 0 || targetUnit.mode === 12 || targetUnit.lifePct <= 0))
    ) {
      this._pendingMeleeAttack = null
      return false
    }
    if (!this.isTargetInSelfMeleeRange(targetUnit, selfXOverride, selfYOverride)) {
      return false
    }
    this._pendingMeleeAttack = null
    const now = this.resolveEventNowMs(nowMs)
    if (this.selfId !== 0) {
      const selfUnit = this.ensureUnit('player', this.selfId)
      if (selfXOverride !== undefined && selfYOverride !== undefined) {
        selfUnit.x = selfXOverride
        selfUnit.y = selfYOverride
      }
      selfUnit.targetX = undefined
      selfUnit.targetY = undefined
      selfUnit.targetUnit = pending.target
      this._lastLocalCastSkillId = pending.skillId
      this._lastLocalCastAtMs = now
      this.applySkillCastToUnit(
        selfUnit,
        pending.skillId,
        targetUnit.x,
        targetUnit.y,
        1,
        true,
        nowMs,
      )
    } else {
      this._lastLocalCastSkillId = pending.skillId
      this._lastLocalCastAtMs = now
    }
    return true
  }

  get npcInteraction(): NpcInteractionState {
    return this._npcInteraction
  }

  get awaitingArtisanConfirmNpcId(): number | null {
    return this._awaitingArtisanConfirmNpcId
  }

  /** Clear an active `UNIT_OBJECT` (`unitType === 2`) `S2C 0x27` quest speech interaction once dismissed. */
  clearObjectNpcInteraction(unitId?: number): void {
    if (
      this._npcInteraction.unitType === 2 &&
      (unitId === undefined || this._npcInteraction.npcId === unitId)
    ) {
      this._npcInteraction = {
        ...this._npcInteraction,
        npcId: null,
        infoNpcId: null,
        unitType: undefined,
        messages: undefined,
        allMessages: undefined,
      }
    }
    if (unitId !== undefined) {
      this._npcInfoByUnitId.delete(unitId)
    }
  }

  get npcTalkFlagsByAct(): ReadonlyMap<number, Uint16Array> {
    return this._npcTalkFlagsByAct
  }

  /**
   * `D2Client.dll 0x6FAF5DD0` (`[0x6FBA37A8 + i*0x16 + 0x12]`): returns whether S2C `0x91` flagged
   * a pending one-shot welcome-back return greeting (mode 2) for this NPC classId (distinct from intro-played).
   */
  hasNpcWelcomeBack(npcClassId: number): boolean {
    const cleanIdx = Math.floor(npcClassId)
    if (!Number.isFinite(cleanIdx) || cleanIdx < 0 || cleanIdx >= MONSTATS_HCIDX_COUNT) {
      return false
    }
    return this._npcWelcomeBackFlags.has(cleanIdx)
  }

  /**
   * Returns whether NPC `hcIdx` has its intro-played flag set (independent of S2C 0x91 welcome-back).
   */
  hasNpcIntroPlayed(_act: number, npcIndexOrHcIdx: number): boolean {
    const cleanIdx = Math.floor(npcIndexOrHcIdx)
    if (!Number.isFinite(cleanIdx) || cleanIdx < 0 || cleanIdx >= MONSTATS_HCIDX_COUNT) {
      return false
    }
    return this._npcIntroPlayedIds.has(cleanIdx)
  }

  markNpcIntroPlayed(_act: number, npcIndexOrHcIdx: number): void {
    const cleanIdx = Math.floor(npcIndexOrHcIdx)
    if (!Number.isFinite(cleanIdx) || cleanIdx < 0 || cleanIdx >= MONSTATS_HCIDX_COUNT) {
      return
    }
    this._npcIntroPlayedIds.add(cleanIdx)
  }

  /** Monotonic counter of S2C 0x62 (unitType 2/4/6) cancelable-panel close requests (D2Client.dll 0x6fb6e350). */
  get closeCancelablePanelsSeq(): number {
    return this._closeCancelablePanelsSeq
  }

  /** One-shot consumer read by HUD sync to close all cancelable UI panels silently after server S2C 0x62. */
  consumePendingCloseCancelablePanels(): boolean {
    if (!this._pendingCloseCancelablePanels) return false
    this._pendingCloseCancelablePanels = false
    return true
  }

  /**
   * Clears all world-tracked cancelable interaction/UI panel states and queues a HUD close pass.
   * Mirrors `D2Client.dll 0x6faf941a -> 0x6fb6e350(1, 0)` (table `0x6fb809d8`).
   */
  closeCancelablePanels(): void {
    const cur = this._npcInteraction
    if (cur.npcId !== null) this.npcMotion.setNpcInteractionLock(cur.npcId, false)
    this._containers.clearShop()
    this._containers.clearTrade()
    this._npcInteraction = {
      ...cur,
      npcId: null,
      infoNpcId: null,
      unitType: undefined,
      window: 'none',
      activeWindow: 'none',
      stashOpen: false,
      cubeOpen: false,
      npcInfoRaw: undefined,
      npcTalkRaw: undefined,
      messages: undefined,
      allMessages: undefined,
      hadWantsInteract: undefined,
    }
    this._awaitingArtisanConfirmNpcId = null
    this._pendingQuestObjectInteract = null
    this._waypointOpen = false
    this._waypointUnitId = null
    this._trade.active = false
    this._trade.panelOpen = false
    this._trade.tradeState = 0
    this._trade.pendingModal = null
    this._trade.selfAccepted = false
    this._trade.partnerAccepted = false
    this._trade.acceptDisabled = false
    this._trade.partnerGold = 0
    this._trade.selfGold = 0
    this._trade.cancelPending = false
    this._trade.cancelStartedAtMs = undefined
    this._itemAcceptState = 0
    this._inventoryMode = 0
    this._pendingCloseCancelablePanels = true
    this._closeCancelablePanelsSeq++
  }

  /** Monotonic counter of local equipped-item recalculations (`D2Client.dll 0x6fb32fe0`). */
  get equipmentRecalcSeq(): number {
    return this._equipmentRecalcSeq
  }

  /** Monotonic counter of remote-player equipped-item recalculations (`D2Client.dll 0x6fb5eb4e -> 0x6fb32fe0`). */
  get remoteEquipmentRecalcSeq(): number {
    return this._remoteEquipmentRecalcSeq
  }

  /** Monotonic counter of local level-up item/skill refreshes (`D2Client.dll 0x6fb5eb6c -> 0x6fb5c970`). */
  get levelItemSkillRefreshSeq(): number {
    return this._levelItemSkillRefreshSeq
  }

  /** Directed player relation table (`roster+0x34`, `S2C 0x8C`, `D2Client.dll 0x6fb5d7b0`). */
  get playerRelations(): ReadonlyMap<number, ReadonlyMap<number, number>> {
    return this._playerRelations
  }

  /** Returns the directed 16-bit relation bitmask `srcId -> dstId` (`0x01`=loot, `0x04`=squelch, `0x08`=hostile; `0x6faffd90`). */
  getPlayerRelationFlags(srcId: number, dstId: number): number {
    if (srcId === dstId || srcId === 0xffffffff) return 0
    const canonicalSrc = this._party.has(srcId) ? srcId : this._corpses.get(srcId)
    if (canonicalSrc === undefined) return 0
    return this._playerRelations.get(canonicalSrc)?.get(dstId) ?? 0
  }

  /**
   * `D2Client.dll 0x6FB4DCC0`: flips `mask` in the local player's directed relation towards `dstId`
   * (`0x6FAFFE20` creates the entry, `0x6FAFFDD0` stores the inverse of the current test) before the
   * C2S `0x5D` goes out. Returns the new state of the bit.
   */
  toggleSelfRelationFlag113c(dstId: number, mask: number): boolean {
    const src = this.selfId
    if (src !== 0 && dstId === src) return false
    let row = this._playerRelations.get(src)
    if (row === undefined) {
      row = new Map<number, number>()
      this._playerRelations.set(src, row)
    }
    const cur = row.get(dstId) ?? 0
    const next = (cur & mask) !== 0 ? cur & ~mask : cur | mask
    row.set(dstId, next)
    const dstMember = this._party.get(dstId)
    if (dstMember !== undefined) {
      if ((mask & 0x01) !== 0) dstMember.lootPermit = (next & 0x01) !== 0
      if ((mask & 0x02) !== 0) dstMember.muted = (next & 0x02) !== 0
      if ((mask & 0x04) !== 0) dstMember.squelched = (next & 0x04) !== 0
      if ((mask & 0x08) !== 0) dstMember.hostile = (next & 0x08) !== 0
    }
    return (next & mask) !== 0
  }

  /**
   * `D2Client.dll 0x6FB4E120`: remove the local player's roster entry from its party directly
   * (`partyId = 0xFFFF`, `partyState = 1`, resort) with NO outbound packet. Tail-called from
   * `0x6FB4E520` (`0x6FB4E5C7`) when declaring hostile against a same-party teammate.
   */
  leaveLocalPartyOnHostile113c(): void {
    if (this.selfId === 0) return
    const selfRoster = this._party.get(this.selfId)
    if (!selfRoster) return
    selfRoster.partyId = 0xffff
    selfRoster.partyState = 1
    this.sortRoster0x6FB4DA70()
  }

  /**
   * `D2Client.dll 0x6FB4D630`: look up roster entry by player unitId OR linked corpse GUID (`roster+0x38`).
   * Rejects only `0xFFFFFFFF` (`0` is a valid unitId).
   */
  findRosterEntry(unitId: number): PartyMemberState | undefined {
    const id = unitId >>> 0
    if (id === 0xffffffff) return undefined
    const direct = this._party.get(id)
    if (direct) return direct
    const ownerId = this._corpses.get(id)
    return ownerId !== undefined ? this._party.get(ownerId) : undefined
  }

  /**
   * `D2Client.dll 0x6FB4D850` (`Roster_GetPlayerDisplayName`): resolves `roster+0x66` (`displayName`,
   * i.e. `"%s {%s}"` when clan tag is non-empty, else `charName`) via `0x6FB4D630` (including corpse GUIDs),
   * falling back to `D2Common.#10920` (`playerUnit.name`) when absent from the roster.
   */
  getPlayerDisplayName(unitId: number): string | undefined {
    const entry = this.findRosterEntry(unitId)
    if (entry) {
      return entry.displayName ?? entry.charName
    }
    const unit = this.getUnit('player', unitId >>> 0)
    if (unit?.name && unit.name.length > 0) {
      return unit.name
    }
    return undefined
  }

  /**
   * `D2Client.dll 0x6FB4DA70` (`Roster_SortList`): rebuilds `this._party` Map order
   * (self first, local party first, other parties by ascending `u16` `partyId`, `0xFFFF` last;
   * within each bucket signed `killCount` desc when `(arenaFlags & 0x02) !== 0`, else bytewise `charName` asc)
   * and increments `_rosterSortSeq`.
   */
  sortRoster0x6FB4DA70(): void {
    const hasSelf = this.selfId !== 0 || this._controlledUnit !== null
    const effectiveSelfId = hasSelf ? this.selfId >>> 0 : 0xffffffff
    const localPartyId = hasSelf ? ((this.findRosterEntry(effectiveSelfId)?.partyId ?? 0xffff) & 0xffff) : 0xffff
    sortRosterMap0x6FB4DA70(this._party, effectiveSelfId, localPartyId, this.arenaFlags)
    this._rosterSortSeq++
  }

  /** Tests whether any bit in `mask` is set in directed relation `srcId -> dstId` (`D2Client.dll 0x6faffd90`). */
  testPlayerRelationBit(srcId: number, dstId: number, mask: number): boolean {
    return (this.getPlayerRelationFlags(srcId, dstId) & mask) !== 0
  }

  /** Currently controlled unit set by `S2C 0x0B GameHandshake` (`D2Client.dll [0x6fbcbbfc]`). */
  get controlledUnit(): { readonly unitType: UnitTypeName; readonly id: number } | null {
    return this._controlledUnit
  }

  /** Low byte of controlled unit's `classId` (`D2Client.dll [0x6fbc991c]`, written by `S2C 0x0B`). */
  get controlledUnitClassId(): number {
    return this._controlledUnitClassId
  }

  /** Monotonic stamp bumped on `0x6fb4da70` roster sort (`S2C 0x75`). */
  get rosterSortSeq(): number {
    return this._rosterSortSeq
  }

  /** Monotonic stamp bumped on `0x6fad1cc0` (`0x75`, petType 4) / `0x6fad1bf0` (`0x8C`, skeletons 363/364) refresh. */
  get petHostilityRefreshSeq(): number {
    return this._petHostilityRefreshSeq
  }

  /** Most recent client act environment parameters (`D2Common.#10358`, incl. `0x5A` event `0x12` eclipse `(5,0,true)`). */
  get environmentState(): WorldEnvironmentState | null {
    return this._environmentState
  }

  /** Monotonic counter of `D2Common.#10358` environment updates on this world. */
  get environmentOverrideSeq(): number {
    return this._environmentOverrideSeq
  }

  /** Last fully reassembled `S2C 0xB3` save payload (copied out before freeing the active chunk buffer). */
  get lastCompletedSave(): Uint8Array | null {
    return this._lastCompletedSave
  }

  /** Current `S2C 0xB3 SaveChunk` reassembly status (`D2Client.dll 0x6fb5cd70`). */
  get saveChunkState(): SaveChunkReassemblyState {
    return {
      inProgress: this._saveChunkBuf !== null,
      offset: this._saveChunkOffset,
      totalSize: this._saveChunkTotalSize,
      completedSeq: this._completedSaveSeq,
      lastCompletedSize: this._lastCompletedSave?.byteLength ?? 0,
      lastCompletedValidD2s: this._lastCompletedSaveValidD2s,
    }
  }

  /** Active `gpNpcMessageList` (`D2Client.dll [0x6fbc3b10]`); `null` when freed by `S2C 0x27` with `unitType` outside `{1, 2}`. */
  get npcMessageList(): readonly { readonly menu: number; readonly stringId: number }[] | null {
    return this._npcMessageList
  }

  /** Latest `S2C 0x27` `unitType===2 && slot[0].menu===3` standalone banner (`D2Client.dll 0x6fb2c8f0`, `[0x6fbc3a60]`). */
  get standaloneObjectBanner(): StandaloneObjectBannerState | null {
    return this._standaloneObjectBanner
  }

  /** Latest `S2C 0x27` `unitType===2 && slot[0].menu!==3` object speech scroll (`D2Client.dll 0x6fb2d200`, `[0x6fbc3ac6]/[0x6fbc3af4]`). */
  get objectSpeechDialog(): ObjectSpeechDialogState | null {
    return this._objectSpeechDialog
  }

  /** Item-accept UI state (`D2Client.dll [0x6fbbb214]`: `0` closed, `1` open, `2` wait widget cleared by `S2C 0x58` action 4). */
  get itemAcceptState(): number {
    return this._itemAcceptState
  }

  /**
   * Item-accept window opened (`D2Client.dll 0x6FB4FF70`): state 1 (`0x6FB4FF7E`) and inventory mode
   * `0x13` (`0x6FB4FFED`).
   */
  noteItemAcceptWindowOpened(): void {
    this._itemAcceptState = 1
    this._inventoryMode = 0x13
  }

  /**
   * Local item-accept window close (`D2Client.dll 0x6FB4F9E0`, e.g. player death at `0x6FB4FB1F`):
   * resets `[0x6FBBB214] = 0`, clears pending artisan confirm wait, and restores inventory mode if `0x13`.
   */
  noteItemAcceptWindowClosed(): void {
    this._itemAcceptState = 0
    this._awaitingArtisanConfirmNpcId = null
    if (this._inventoryMode === 0x13) {
      this._inventoryMode = 0
    }
    const curW = this._npcInteraction.window
    const curAw = this._npcInteraction.activeWindow ?? curW
    if (
      curW === 'orifice' ||
      curW === 'imbue' ||
      curW === 'add_sockets' ||
      curW === 'personalize' ||
      curAw === 'orifice' ||
      curAw === 'imbue' ||
      curAw === 'add_sockets' ||
      curAw === 'personalize'
    ) {
      this._npcInteraction = {
        ...this._npcInteraction,
        window: 'none',
        activeWindow: 'none',
      }
    }
  }

  /** Item-accept target unit ID (`D2Client.dll [0x6fbbb21c]`, set by `S2C 0x58` action 0). */
  get itemAcceptTargetUnitId(): number {
    return this._itemAcceptTargetUnitId
  }

  /** Inventory mode (`D2Client.dll [0x6fbcbc34]`: `0x0C`/`0x0D` stash, `0x0E` cube, `0x0A` trade, `0x13` item-accept). */
  get inventoryMode(): number {
    return this._inventoryMode
  }

  /** Set inventory mode (`[0x6fbcbc34]`, e.g. `0x0D` while stash gold transfer dialog is open). */
  setInventoryMode(mode: number): void {
    this._inventoryMode = mode & 0xff
  }

  /** Restore trade state machine value (`[0x6fbcc2cc]`, e.g. keeping state `7` after `0x6fb09650` cancel send). */
  setTradeState(state: number): void {
    this._trade.tradeState = state
  }

  /** Set whether incoming `S2C 0x77 0x01` trade request must auto-reject (`C2S 0x4F subcmd=2`) due to chat/menu/dialog/cursor. */
  setTradeIncomingBlocked(blocked: boolean): void {
    this._tradeIncomingBlocked = blocked
  }

  /** Provide currently open 1.13c UI IDs & NPC speech flag (`[0x6fbc3a68]`) for `S2C 0x77 0x00/0x01` UI `0x17` conflict walk. */
  setPendingTradeOpenUiIds(
    openUiIds: readonly number[] | null,
    policy?: ((openUiId: number) => number) | null,
    speechOpen = false,
  ): void {
    this._pendingTradeOpenUiIds = openUiIds
    this._pendingTradeUiConflictPolicy = policy ?? null
    this._pendingTradeSpeechOpen = speechOpen
  }

  /** Consume UI close/NPC-cancel side effects collected by `S2C 0x77 0x00/0x01` UI `0x17` conflict walk. */
  consumePendingTradeUiEffects(): {
    readonly uiCloseIds: readonly number[]
    readonly uiCancelNpc: boolean
  } | null {
    const fx = this._pendingTradeUiEffects
    this._pendingTradeUiEffects = null
    return fx
  }

  /** Drain queued `C2S 0x4F ClickButton` replies emitted by `S2C 0x77` (`0x01`/`0x02`/`0x06`/error-cancel). */
  drainPendingTradeReplies(): Array<{
    readonly buttonId: number
    readonly amount: number
    readonly preserveTradeState7?: boolean | undefined
  }> {
    if (this._pendingTradeReplies.length === 0) return []
    return this._pendingTradeReplies.splice(0, this._pendingTradeReplies.length)
  }

  /** Provide currently open 1.13c UI IDs for the `S2C 0x5D` `alertState===0` conflict walk (`0x6face42e`). */
  setPendingQuestOpenUiIds(
    openUiIds: readonly number[] | null,
    policy?: ((openUiId: number) => number) | null,
  ): void {
    this._pendingQuestOpenUiIds = openUiIds
    this._pendingQuestUiConflictPolicy = policy ?? null
  }

  /** Consume side effects from the latest `S2C 0x50` event (`openMercIconUi`, `sendLeaveGame0x69`). */
  consumePendingQuest50Effects(): Quest50SideEffects | null {
    const fx = this._pendingQuest50Effects
    this._pendingQuest50Effects = null
    return fx
  }

  /** Consume side effects from the latest `S2C 0x5D` event (`triggerEclipse`, `uiCloseIds`, `uiCancelNpc`, etc.). */
  consumePendingQuest5DEffects(): Quest5DSideEffects | null {
    const fx = this._pendingQuest5DEffects
    this._pendingQuest5DEffects = null
    return fx
  }

  /** Local-player warp-fade end time in ms (`[0x6fbcc554]`, `D2Client.dll 0x6fac0ea0`: `now + 500`). */
  get warpFadeUntilMs(): number {
    return this._warpFadeUntilMs
  }

  /** Last local-player position check executed via `D2Client.dll 0x6fada1b0`. */
  get lastSelfDriftCheck(): {
    readonly serverX: number
    readonly serverY: number
    readonly clientX: number
    readonly clientY: number
    readonly targetX: number
    readonly targetY: number
    readonly threshold: number
    readonly flag: 0 | 1 | 2
    readonly drifted: boolean
  } | null {
    return this._lastSelfDriftCheck
  }

  /** Internal cache refresh called by `recalcUnitEquipment0x6FB32FE0` (avoids recursion). */
  refreshSelfEquipmentCaches(): void {
    this.invalidatePlayerLightCache()
    this.syncPlayerSetBonusStates(this.selfId)
    this.refreshSelfLocomotionAnimSpeed()
    this._equipmentRecalcSeq++
  }

  /**
   * Re-evaluates local-player equipped items (`D2Client.dll 0x6fb32fe0` with `0x6fb31b90`/`0x6fb32410`
   * vital & skill save/restore + 100-iteration `ITEM_FLAG_NOEQUIP` fixed-point pass).
   */
  recalcSelfEquipment(): void {
    const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
    if (selfUnit) {
      recalcUnitEquipment0x6FB32FE0(this as unknown as ClientWorldInternal, selfUnit)
      return
    }
    this.refreshSelfEquipmentCaches()
  }

  /** Last S2C 0x2A NPCTransaction; display-only (gold/items come from stat and item packets). */
  get lastNpcTransaction(): NpcTransactionRecord | null {
    return this._lastNpcTransaction
  }

  /** Pending NPC shop sell removal tracker (`D2Client.dll [0x6fbc978e]/[0x6fbc9781]/[0x6fbc9786]`). */
  get npcShopPendingTx(): { readonly awaitingRemoval: boolean; readonly result: number; readonly itemId: number } {
    return this._npcShopPendingTx
  }

  /** NPC shop refresh cooldown deadline in ms (`D2Client.dll [0x6fbc974f]`, `0x6faf7ab0`). */
  get npcShopCooldownUntilMs(): number {
    return this._npcShopCooldownUntilMs
  }

  /** Timestamp of last normal outgoing NPC shop request (`D2Client.dll [0x6fbd2309]`, `0x6faf7039`). */
  get npcShopLastSendMs(): number {
    return this._npcShopLastSendMs
  }

  /** Aborted/desynced NPC shop transaction counter (`D2Client.dll [0x6fbd2305]`, `0x6faf71d2`/`0x6faf855e`). */
  get npcShopAbortCount(): number {
    return this._npcShopAbortCount
  }

  /**
   * Records an aborted or desynced NPC shop transaction (`D2Client.dll 0x6faf71b6..0x6faf71d6` missing item,
   * or `0x6faf8542..0x6faf8562` unexpected cursor item), stamping `[0x6fbd2301]` and incrementing `[0x6fbd2305]`.
   */
  noteNpcShopTxAbort(nowMs?: number): void {
    this._npcShopLastAbortMs = this.resolveEventNowMs(nowMs)
    this._npcShopAbortCount++
  }

  /** Monotonic count of `D2Client.dll 0x6faf7ab0` shop cooldown refreshes triggered on sold-item removal. */
  get npcShopRefreshSeq(): number {
    return this._npcShopRefreshSeq
  }

  private nowNpcTxnClockMs(nowMs?: number): number {
    if (nowMs !== undefined && Number.isFinite(nowMs)) return nowMs
    return typeof performance !== 'undefined' ? performance.now() : Date.now()
  }

  /** `D2Client.dll 0x6FAF6B49..0x6FAF6B65`: arm NPC transaction wait dialog `[0x6FBC975F]` with 60s (`0xEA60`) hard timeout and zero stale retry cooldown `[0x6FBC974F]`. */
  armNpcTransactionWait113c(nowMs?: number, hardTimeoutMs = 0xea60): void {
    const tNow = this.nowNpcTxnClockMs(nowMs)
    this._npcShopCooldownUntilMs = 0
    this._npcTxnWaitActive = true
    this._npcTxnHardTimeoutMs = tNow + hardTimeoutMs
  }

  /** `D2Client.dll 0x6FAFB420`/`0x6FAFB5D0`/`0x6FAF7B20`: clear active NPC transaction wait dialog. */
  clearNpcTransactionWait113c(): void {
    this._npcTxnWaitActive = false
    this._npcTxnHardTimeoutMs = 0
  }

  /**
   * `D2Client.dll 0x6FAF84C4..0x6FAF850D`: per-frame NPC transaction wait timeout check.
   * - If retry cooldown `[0x6FBC974F]` elapsed while waiting (`0x6FAF84D8`), unlocks shop (`0x6FAF7920`) and returns `'retry_unlock'`.
   * - If hard timeout `[0x6FBC974B]` (60s = `0xEA60`) elapsed (`0x6FAF84EA`), clears wait and returns `'leave_game'` (`0x6FAC4660`).
   */
  pollNpcTransactionTimeout113c(nowMs?: number): 'none' | 'retry_unlock' | 'leave_game' {
    if (!this._npcTxnWaitActive) return 'none'
    const tNow = this.nowNpcTxnClockMs(nowMs)
    if (this._npcShopCooldownUntilMs > 0 && tNow > this._npcShopCooldownUntilMs) {
      this._npcShopCooldownUntilMs = 0
      this._npcTxnWaitActive = false
      this._npcTxnHardTimeoutMs = 0
      this._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
      this._npcShopRefreshSeq++
      return 'retry_unlock'
    }
    if (this._npcTxnHardTimeoutMs !== 0 && tNow > this._npcTxnHardTimeoutMs) {
      this._npcTxnWaitActive = false
      this._npcTxnHardTimeoutMs = 0
      this._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
      return 'leave_game'
    }
    return 'none'
  }

  /** Reset Nihlathak (`0x202`) idle hurry-up timer (`0x6FAF8457..0x6FAF84C3`). */
  resetNihlathakIdleTimer113c(): void {
    this._nihlathakIdlePlayed = false
    this._nihlathakIdleArmed = false
    this._nihlathakIdleDeadlineMs = 0
  }

  /**
   * `D2Client.dll 0x6FAF8457..0x6FAF84C3`: while interacting with Nihlathak (`classId === 0x202` = 514),
   * arms a one-shot `(120 + rand(30)) * 1000` ms timer and returns sound `0x11D0` (4560 `nihlathak_hurryup`) once.
   */
  pollNihlathakIdleSound113c(nowMs: number, activeNpcClassId: number | null, rand30?: number): number | null {
    if (activeNpcClassId !== 0x202) {
      return null
    }
    if (this._nihlathakIdlePlayed) {
      return null
    }
    if (!this._nihlathakIdleArmed) {
      const jitter =
        rand30 !== undefined
          ? Math.max(0, Math.min(29, Math.floor(rand30)))
          : Math.floor((((this.mapSeed ^ nowMs) >>> 0) % 30))
      this._nihlathakIdleArmed = true
      this._nihlathakIdleDeadlineMs = nowMs + (0x78 + jitter) * 0x3e8
      return null
    }
    if (nowMs >= this._nihlathakIdleDeadlineMs) {
      this._nihlathakIdlePlayed = true
      return 0x11d0
    }
    return null
  }

  get isDead(): boolean {
    return this._isSelfDead || this._self.isDead
  }

  get isSelfDead(): boolean {
    return this._isSelfDead || this._self.isDead
  }

  get mercHireList(): readonly MercHireEntry[] {
    return this._mercHireList
  }

  /** Sparse dynamic `Runes.txt` records populated by S2C `0xA6` (`subType === 0`). */
  get dynamicRunewordRecords(): ReadonlyMap<number, RunewordTableRecord113c> {
    return this._dynamicRunewordRecords
  }

  /** Logical dynamic `Runes.txt` table size (`gnRunes` = `maxIndex + 1`, `D2Common.#10005`). */
  get dynamicRunewordCount(): number {
    return this._dynamicRunewordCount
  }

  /** Returns the `0x120`-byte parsed record written by S2C `0xA6` at `index`, or `undefined`. */
  getDynamicRunewordRecord(index: number): RunewordTableRecord113c | undefined {
    return this._dynamicRunewordRecords.get(index)
  }

  private resolveEventNowMs(nowMs?: number): number {
    if (nowMs !== undefined && Number.isFinite(nowMs)) {
      this._clockMs = nowMs
      this._clockExplicit = true
      this._timeMs = nowMs
      return nowMs
    }
    if (this._clockExplicit && this._clockMs !== null) {
      return this._clockMs
    }
    const autoNow = typeof performance !== 'undefined' ? performance.now() : Date.now()
    this._clockMs = autoNow
    return autoNow
  }

  private readonly _setBonusStatesByPlayerId = new Map<number, Set<number>>()

  /**
   * Computes active set-bonus stats (`computeSetBonusStats`, `src/client/ui-model/set-bonuses.ts`)
   * for a player (`unitId`) from their active equipped items (bodyLocs 1..10).
   */
  resolvePlayerSetBonusStats(unitId = this.selfId): readonly ItemStat[] {
    const isSelf = unitId === this.selfId || this.selfId === 0
    const rawEquip = this.resolvePlayerActiveEquipment(unitId, isSelf)
    if (!rawEquip) return []
    const normalized: ItemData[] = []
    for (const item of rawEquip) {
      if (!item) continue
      const setItemId =
        item.setItemId ??
        (item.quality === 5 ? resolveSetItemIdByCodeOrName(item) : undefined)
      const bodyLoc =
        item.bodyLoc ||
        item.equippedSlot ||
        (item as { equipSlot?: number }).equipSlot ||
        0
      normalized.push({
        ...item,
        bodyLoc,
        ...(setItemId !== undefined ? { setItemId } : {}),
        setBonusStats: item.setBonusStats ?? [],
      })
    }
    try {
      return computeSetBonusStats(normalized)
    } catch {
      return []
    }
  }

  /**
   * Recomputes and synchronizes set-granted unit states (`STAT_STATE = 98`, `Properties.txt` `state`
   * func 24: `fullsetgeneric` 175 for Amazon/Sorceress/Paladin/Barbarian/Druid, `monsterset` 176
   * for Necromancer Trang-Oul's Avatar) on the player's `ClientUnit` and `_self.states`.
   */
  syncPlayerSetBonusStates(unitId = this.selfId): void {
    const isSelf = unitId === this.selfId || this.selfId === 0
    const effectiveUnitId = isSelf ? (this.selfId !== 0 ? this.selfId : 1) : unitId
    const mapKey = isSelf ? 0 : effectiveUnitId
    const unit = this.getUnit('player', effectiveUnitId)
    const setStats = this.resolvePlayerSetBonusStats(effectiveUnitId)
    const nextStates = new Set<number>()
    for (const s of setStats) {
      if (s.statId === 98 && s.value > 0 && s.param !== undefined && s.param > 0) {
        nextStates.add(s.param)
      }
    }
    const prevStates = this._setBonusStatesByPlayerId.get(mapKey)
    if (prevStates) {
      for (const oldState of prevStates) {
        if (!nextStates.has(oldState)) {
          unit?.states.remove(oldState)
          if (isSelf) {
            this._self.states.delete(oldState)
          }
        }
      }
    }
    for (const newState of nextStates) {
      unit?.states.add(newState)
      if (isSelf) {
        this._self.states.add(newState)
      }
    }
    if (nextStates.size > 0) {
      this._setBonusStatesByPlayerId.set(mapKey, nextStates)
    } else {
      this._setBonusStatesByPlayerId.delete(mapKey)
    }
  }

  /**
   * Returns whether the player is rendered with 1.13c Fade ethereal translucency:
   * active when Assassin `STATE_FADE` (159) is set OR `STAT_FADE` (`ItemStatCost.txt` ID 181,
   * e.g. Natalya's Odium `FCode7 = fade`) > 0 across unit stats, equipment, or full-set bonus stats.
   */
  isPlayerFaded(unitId = this.selfId): boolean {
    const unit = unitId !== 0 ? this.getUnit('player', unitId) : undefined
    const isSelf = unitId === this.selfId || this.selfId === 0
    if (Boolean(unit?.states.has(159)) || (isSelf && this._self.states.has(159))) {
      return true
    }
    const fadeStat = resolveCharacterStatTotal(181, {
      unitStats: unit?.stats,
      selfStats: isSelf ? this._self.stats : undefined,
      equipment: this.resolvePlayerActiveEquipment(unitId, isSelf),
      sockets: this._containers.sockets,
      setBonusStats: this.resolvePlayerSetBonusStats(unitId),
    })
    return fadeStat > 0
  }

  /**
   * Resolves 1.13c character animation speed parameters (`frames`, `baseSpeed`, `effRate`,
   * `stepSpeed256`, `durationMs`) for `modeOrClipKey` from the unit's stats and equipped items.
   */
  resolvePlayerAnimSpeed(
    modeOrClipKey: number | string,
    unitId = this.selfId,
    skillId?: number,
    excludingShrineSkill = false,
  ): CharacterAnimSpeedParams {
    const unit = unitId !== 0 ? this.getUnit('player', unitId) : undefined
    const isSelf = unitId === this.selfId || this.selfId === 0
    const classId =
      unit && unit.classId >= 0 && unit.classId <= 6 ? unit.classId : (this._self.charClass ?? 1)
    const eff = resolveEffectiveUnitGfx113c({
      unitType: 'player',
      classId,
      hasState: (st) => Boolean(unit?.states.has(st)) || (isSelf && this._self.states.has(st)),
    })
    const morphMonsterClassId = eff.transformed && eff.unitType === 'monster' ? eff.classId : undefined
    const hasShrineSkill =
      !excludingShrineSkill &&
      (Boolean(unit?.states.has(134)) || (isSelf && this._self.states.has(134)))
    const shrineSkillBonus = hasShrineSkill ? 2 : 0
    let skillVelocityPercent = 0
    if (isSelf) {
      const entry148 = this._self.skillEntries.get(148)
      const base148 = entry148
        ? Math.max(0, Number(entry148.baseLevel ?? entry148.level ?? 0))
        : Math.max(0, Number(this._self.skills.get(148) ?? 0))
      const eff148 =
        base148 > 0
          ? Math.max(
              base148 + Math.max(0, Number(entry148?.bonus ?? 0)),
              Number(this._self.skills.get(148) ?? base148),
            ) + shrineSkillBonus
          : 0
      if (eff148 > 0) {
        // Increased Speed #148 passivecalc1 = dm12 (7, 50) → D2Common 0x6FD9DC30 (issue #1678).
        skillVelocityPercent += computeDiminishingReturns(7, 50, eff148)
      }
    } else if (unit) {
      const remoteBase148 = Math.max(0, Number(unit.skills.get(148) ?? 0))
      if (remoteBase148 > 0) {
        skillVelocityPercent += computeDiminishingReturns(7, 50, remoteBase148 + shrineSkillBonus)
      }
    }
    return resolveCharacterAnimSpeedParams(classId, modeOrClipKey, {
      unitStats: unit?.stats,
      selfStats: isSelf ? this._self.stats : undefined,
      equipment: this.resolvePlayerActiveEquipment(unitId, isSelf),
      sockets: isSelf ? this._containers.sockets : undefined,
      setBonusStats: this.resolvePlayerSetBonusStats(unitId),
      stat67VelocityPercent: unit?.velocityPercent ?? undefined,
      skillVelocityPercent,
      morphMonsterClassId,
      skillId,
      // State 101 holyshield: block rate base 100 instead of 50 (0x6FD83231..0x6FD83251).
      holyShield:
        Boolean(unit?.states.has(STATE_HOLYSHIELD)) ||
        (isSelf && this._self.states.has(STATE_HOLYSHIELD)),
    })
  }

  /**
   * `D2Common.#10418` (`0x6FDA2AE0` `UpdateAllPassiveSkills`, invoked by `StateSetFunc[9]` `0x6FB21FC0`
   * and `StateRemFunc[6]` `0x6FB21FB0` for state `134` `shrine_skill`): refreshes runtime passive-skill
   * animation velocity and locomotion cadence on `unit`.
   */
  updateAllPassiveSkills0x6FDA2AE0(
    unit: ClientUnit,
    isSelf: boolean,
    excludingShrineSkill = false,
  ): void {
    if (unit.unitType !== 'player') return
    const speedInfo = this.resolvePlayerAnimSpeed(unit.mode, unit.id, undefined, excludingShrineSkill)
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
    if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
      this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    }
  }

  private _selfLocomotionAnimSpeed256: number | undefined

  /**
   * Per-tick refresh of the self locomotion animation step speed (WL 2 / RN 3 / TW 6):
   * `resolvePlayerAnimSpeed` reads the live stat list and equipment, so FRW boot swaps,
   * Vigor-style aura toggles and slow states retune the walk/run cadence without waiting
   * for a mode change (issue #869 Diff 3). No-op outside locomotion modes; writes only
   * when the resolved step speed actually changes.
   */
  private refreshSelfLocomotionAnimSpeed(): void {
    const selfUnitId = this.selfId !== 0 ? this.selfId : 1
    const unit = this._units.get(makeUnitKey('player', selfUnitId))
    if (!unit || unit.unitType !== 'player' || unit.dead || unit.castState) {
      return
    }
    if (unit.mode !== 2 && unit.mode !== 3 && unit.mode !== 6) {
      if (this._selfLocomotionAnimSpeed256 !== undefined) {
        this._selfLocomotionAnimSpeed256 = undefined
      }
      return
    }
    const speedInfo = this.resolvePlayerAnimSpeed(unit.mode, unit.id)
    if (speedInfo.stepSpeed256 !== this._selfLocomotionAnimSpeed256) {
      this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
      unit.animStepSpeed256 = speedInfo.stepSpeed256
      unit.animEffRate = speedInfo.effRate
    }
  }

  /**
   * Per-tick velocity modifiers for the local `LocalMovementPredictor` (#1336): the same
   * item FRW / `velocitypercent` / armor penalty / slow inputs the server uses, so client
   * prediction and `GameInstance` advance identically.
   */
  getSelfMoveVelocityModifiers(): {
    readonly fasterRunWalkPercent: number
    readonly skillVelocityPercent: number
    readonly armorSpeedPenaltyPercent: number
    readonly slowPercent: number
    readonly staminaExhausted: boolean
  } {
    const selfUnitId = this.selfId !== 0 ? this.selfId : 1
    const unit = this._units.get(makeUnitKey('player', selfUnitId))
    const stats = unit?.stats
    let armorSpeedPenaltyPercent = 0
    for (const item of this.resolvePlayerActiveEquipment(selfUnitId, true) ?? []) {
      if (!isItemInactive113c(item) && !item.inSocket) {
        armorSpeedPenaltyPercent += resolveArmorSpeed113c(item.code)
      }
    }
    const baseStat67 = stats?.getBase(STAT_VELOCITYPERCENT) ?? 0
    const totalStat67 = stats?.get(STAT_VELOCITYPERCENT) ?? 0
    const stat67Delta =
      unit?.velocityPercent !== undefined
        ? unit.velocityPercent
        : baseStat67 === 100
          ? totalStat67 - 100
          : totalStat67
    const slowRaw = stats?.get(150) ?? 0
    return {
      fasterRunWalkPercent: stats?.get(STAT_FASTERMOVEVELOCITY) ?? 0,
      skillVelocityPercent: Math.max(0, Math.trunc(stat67Delta)),
      armorSpeedPenaltyPercent,
      slowPercent: Math.max(0, -Math.trunc(slowRaw)) + Math.max(0, -Math.trunc(stat67Delta)),
      staminaExhausted: this._self.stamina <= 0,
    }
  }

  private resolvePlayerActiveEquipment(unitId: number, isSelf: boolean): Iterable<ItemData> | undefined {
    const owner = unitId !== 0 ? this.getUnit('player', unitId) : undefined
    const deactivated = owner?.deactivatedItemIds
    const isActiveItem = (item: ItemData): boolean => {
      if (isItemInactive113c(item)) return false
      if (deactivated && deactivated.has(item.id)) return false
      return true
    }
    if (isSelf) {
      return Array.from(this._containers.equipment.values()).filter(item => {
        const slot = item.bodyLoc ?? item.equippedSlot ?? (item as { equipSlot?: number }).equipSlot ?? 0
        return slot !== 11 && slot !== 12 && isActiveItem(item)
      })
    }
    if (unitId === 0) return undefined
    const remote = this._containers.remoteEquipmentByPlayerId.get(unitId)
    if (!remote) return undefined
    const items: ItemData[] = []
    for (const [slot, item] of remote.entries()) {
      if (slot !== 11 && slot !== 12 && isActiveItem(item)) {
        items.push(item)
      }
    }
    return items
  }

  /**
   * Cached player light (radius bonus + colour) resolution across unit stats,
   * self stats, equipped items, socketed items, and set bonuses (local and
   * remote players, issues #879/#938). The scene state asks for these on EVERY
   * rendered frame (self via the state provider, each remote player via
   * `buildRenderableUnits`), yet the values only change on stat/equip updates —
   * recomputing them walked the whole equipment twice per frame per player (a
   * top idle-CPU hotspot). Cache with a cheap mutation signature (container
   * sizes plus the `StatList.revision` stamps of the unit and self stat lists, so
   * an in-place stat write such as STAT_LIGHTRADIUS / STAT_LIGHTCOLOR takes effect
   * immediately) plus a 200ms TTL fallback for in-place item changes.
   */
  private readonly _playerLightCache = new Map<number, { atMs: number; sig: string; radius: number; color: number }>()

  invalidatePlayerLightCache(): void {
    this._playerLightCache.clear()
  }

  private playerLightCacheSignature(unitId: number, isSelf: boolean): string {
    const unit = unitId !== 0 ? this.getUnit('player', unitId) : undefined
    const unitRev = unit ? unit.stats.revision : -1
    if (isSelf) {
      const stateLight = resolveStateLightColor113c(
        (stateId) => Boolean(unit?.states.has(stateId)) || this._self.states.has(stateId),
      )
      return `s${this._containers.equipment.size},${this._containers.sockets.size},${this._self.stats.revision},${unitRev},${stateLight ?? -1}`
    }
    const remote = this._containers.remoteEquipmentByPlayerId.get(unitId)
    return `r${remote ? remote.size : 0},${unitRev}`
  }

  private resolvePlayerLightCached(unitId: number): { radius: number; color: number } {
    const now = Date.now()
    const sig = this.playerLightCacheSignature(unitId, unitId === this.selfId || this.selfId === 0)
    const hit = this._playerLightCache.get(unitId)
    if (hit && hit.sig === sig && now - hit.atMs < 200) {
      return { radius: hit.radius, color: hit.color }
    }
    const radius = this.computePlayerLightRadiusBonus(unitId)
    const color = this.computePlayerLightColor(unitId)
    this._playerLightCache.set(unitId, { atMs: now, sig, radius, color })
    return { radius, color }
  }

  private computePlayerLightRadiusBonus(unitId: number): number {
    const unit = unitId !== 0 ? this.getUnit('player', unitId) : undefined
    const isSelf = unitId === this.selfId || this.selfId === 0
    return resolveCharacterStatTotal(STAT_LIGHTRADIUS, {
      unitStats: unit?.stats,
      selfStats: isSelf ? this._self.stats : undefined,
      equipment: this.resolvePlayerActiveEquipment(unitId, isSelf),
      sockets: this._containers.sockets,
      setBonusStats: this.resolvePlayerSetBonusStats(unitId),
    })
  }

  private computePlayerLightColor(unitId: number): number {
    const unit = unitId !== 0 ? this.getUnit('player', unitId) : undefined
    const isSelf = unitId === this.selfId || this.selfId === 0
    if (isSelf) {
      const stateLightColor = resolveStateLightColor113c(
        (stateId) => Boolean(unit?.states.has(stateId)) || this._self.states.has(stateId),
      )
      if (stateLightColor !== undefined) {
        return stateLightColor
      }
    }
    return resolveCharacterStatTotal(STAT_LIGHTCOLOR, {
      unitStats: unit?.stats,
      selfStats: isSelf ? this._self.stats : undefined,
      equipment: this.resolvePlayerActiveEquipment(unitId, isSelf),
      sockets: this._containers.sockets,
      setBonusStats: this.resolvePlayerSetBonusStats(unitId),
    })
  }

  /**
   * Resolves the player's 1.13c light radius bonus (`STAT_LIGHTRADIUS = 89` from `ItemStatCost.txt`)
   * across unit stats, self stats, equipped items, and socketed items (local and remote players, issue #879).
   */
  resolvePlayerLightRadiusBonus(unitId = this.selfId): number {
    return this.resolvePlayerLightCached(unitId).radius
  }

  /**
   * Resolves the player's 1.13c light colour (`STAT_LIGHTCOLOR = 90`, 0xRRGGBB; 0 = white) from the same sources as
   * {@link resolvePlayerLightRadiusBonus}. The stat callback 0x6fac89a0 passes it to SetColor (issue #830, #879).
   */
  resolvePlayerLightColor(unitId = this.selfId): number {
    return this.resolvePlayerLightCached(unitId).color
  }

  clearUnitCastState(unit: ClientUnit): void {
    const prevCastMode = unit.castState?.mode
    const prevCastSkillId = unit.castState?.skillId
    const prevCastStartedAtMs = unit.castState?.startedAtMs
    const freezeMonsterSequence =
      unit.unitType === 'monster' &&
      unit.mode === 14 &&
      shouldFreezeMonsterSequenceAtEnd113c(unit.classId, prevCastSkillId ?? unit.lastSkillId)
    unit.castState = undefined
    unit.altitude = 0
    unit.modeUntilMs = undefined
    unit.modeDurationMs = undefined
    unit.modeElapsedMs = undefined
    if (!freezeMonsterSequence) {
      unit.activeSeqMode = undefined
      unit.animStepSpeed256 = undefined
    } else if (unit.animStartedAtMs === undefined && prevCastStartedAtMs !== undefined) {
      unit.animStartedAtMs = prevCastStartedAtMs
    }
    unit.animEffRate = undefined
    if (
      prevCastSkillId === 107 ||
      prevCastSkillId === 132 ||
      prevCastSkillId === 143 ||
      prevCastSkillId === 151
    ) {
      unit.states.remove(18)
      if (prevCastSkillId === 151) {
        unit.states.remove(174)
        const isSelfUnit = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
        this.pushSoundRequest({
          kind: 'unit-sound-stop',
          soundId: 2531,
          skillId: 151,
          unitId: unit.id,
          unit: {
            unitType: unit.unitType,
            id: unit.id,
            x: unit.x,
            y: unit.y,
            ...(isSelfUnit ? { isLocalPlayer: true } : {}),
          },
          x: unit.x,
          y: unit.y,
          local: isSelfUnit,
        })
      }
      if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
        this._self.states.delete(18)
        if (prevCastSkillId === 151) {
          this._self.states.delete(174)
        }
      }
    }
    if (
      !unit.dead &&
      !freezeMonsterSequence &&
      (unit.mode === prevCastMode ||
        (unit.unitType === 'player' &&
          (unit.mode === 4 || (unit.mode >= 7 && unit.mode <= 16) || unit.mode === 18)) ||
        (unit.unitType === 'monster' &&
          (isMonsterOneShotMode(unit.mode) || unit.mode === 14)))
    ) {
      unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
    }
    if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
      this._self.castState = undefined
      this._self.mode = unit.mode
    }
  }

  /**
   * Registers the D2Common #10754 stand-in (room of a sub-tile plus its near rooms) the Compelling Orb death show
   * (0x6fb030d0) uses to find the Durance stairs. `null` unregisters it; the show then fails fast.
   */
  setNearRoomObjectFinder(finder: ((subX: number, subY: number, classId: number) => ClientUnit | null) | null): void {
    this._nearRoomObjectFinder = finder
  }

  private _tileMaterialGetter: ((subX: number, subY: number) => number) | null = null
  private _isSpeechPlayingGetter: (() => boolean) | null = null

  /**
   * Registers the DT1 floor-tile `materialFlags` getter (`D2Client.dll 0x6FAD26A0`) so footstep
   * audio resolves snow (`0x400`) / wood (`0x80`) / etc. from the active `LevelView`.
   */
  setTileMaterialGetter(getter: ((subX: number, subY: number) => number) | null): void {
    this._tileMaterialGetter = getter
  }

  /**
   * Queries the decoded DT1 footstep material (`1..6`, or `undefined` to fall back to `SoundEnviron.material1`)
   * at world sub-tile `(subX, subY)` (`D2Client.dll 0x6FAD26A0` -> `0x6FAD1E80`).
   */
  queryTileFootstepMaterial(subX: number, subY: number): number | undefined {
    const getter = this._tileMaterialGetter
    if (!getter) return undefined
    const flags = getter(Math.trunc(subX), Math.trunc(subY))
    if (flags > 0) {
      const mat = decodeDt1TileFootstepMaterial0x6FAD1E80(flags)
      if (mat > 0) return mat
    }
    return undefined
  }

  /**
   * Registers the active-speech query (`D2Client.dll 0x6FB37BD0`) used by `0x6FAD371F` to suppress
   * GH/KB hit vocals while speech is playing.
   */
  setIsSpeechPlayingGetter(getter: (() => boolean) | null): void {
    this._isSpeechPlayingGetter = getter
  }

  isSpeechPlaying(): boolean {
    return this._isSpeechPlayingGetter ? Boolean(this._isSpeechPlayingGetter()) : false
  }

  /**
   * Registers an optional world sub-tile collision callback (`true` = blocked wall/obstacle).
   */
  setCollisionChecker(
    checker: ((subX: number, subY: number) => boolean) | null,
    contextGetter?: (() => unknown) | null,
  ): void {
    this._collisionChecker = checker
    this._collisionContextGetter = contextGetter ?? null
    this._collisionContextKey = contextGetter ? contextGetter() : null
    this._collisionRevision++
  }

  /**
   * Registers an optional world sub-tile missile collision callback (`true` = missile blocked).
   * In 1.13c (`D2Client.dll` `0x6FB81340` / `D2Game.dll` `0x6FD2A5B0`), flying missiles
   * (`CollideType` 1, 3, 6) check `COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR` (`0x0804`),
   * floor-hugging missiles (`CollideType` 8) check `0x0805`, and `CollideType` 0 checks `0`.
   */
  setMissileCollisionChecker(
    checker: ((subX: number, subY: number, collideType: number) => boolean) | null,
  ): void {
    this._missileCollisionChecker = checker
    this._collisionRevision++
  }

  /**
   * Registers a raw 1.13c collision bitmask callback (`D2Common.#10839` LOS `0x0002` `COLLIDE_VISIBLE`, etc.).
   */
  setCollisionMaskChecker(
    checker: ((subX: number, subY: number, maskBits: number) => boolean) | null,
  ): void {
    this._collisionMaskChecker = checker
    this._collisionRevision++
  }

  /**
   * Registers a raw 16-bit collision-word reader (`D2Common.COLLISION_CheckCollisionMask` `0x6FD9B510`),
   * returning `COLLIDE_MASK_INVALID` (`0x0027`) for out-of-bounds/void cells or `undefined` when no
   * level collision grid is installed.
   */
  setCollisionWordReader(
    reader: ((subX: number, subY: number) => number | undefined) | null,
  ): void {
    this._collisionWordReader = reader
    this._collisionRevision++
  }

  /**
   * Marks or unmarks an individual sub-tile `(subX, subY)` as blocked for walk and missile collision.
   */
  setSubTileBlocked(subX: number, subY: number, blocked = true): void {
    const key = `${Math.floor(subX)},${Math.floor(subY)}`
    const prevSize = this._blockedSubTiles.size
    if (blocked) {
      this._blockedSubTiles.add(key)
      this._missileBlockedSubTiles.add(key)
    } else {
      this._blockedSubTiles.delete(key)
      this._missileBlockedSubTiles.delete(key)
    }
    if (this._blockedSubTiles.size !== prevSize) {
      this._collisionRevision++
    }
  }

  /** Stamps collision bitmask `mask` at sub-tile `(subX, subY)` (`D2Common.#10588` pattern 1). */
  setSubTileCollisionBits(subX: number, subY: number, mask: number): void {
    const bits = mask & 0xffff
    if (bits === 0) return
    const key = `${Math.floor(subX)},${Math.floor(subY)}`
    const prev = this._dynamicSubTileCollisionBits.get(key) ?? 0
    const next = (prev | bits) & 0xffff
    if (next !== prev) {
      this._dynamicSubTileCollisionBits.set(key, next)
      this._collisionRevision++
    }
  }

  /** Clears collision bitmask `mask` at sub-tile `(subX, subY)` (`D2Common.#11073` pattern 1, e.g. `0x6FB22290`). */
  clearSubTileCollisionBits(subX: number, subY: number, mask: number): void {
    const bits = mask & 0xffff
    if (bits === 0) return
    const key = `${Math.floor(subX)},${Math.floor(subY)}`
    const prev = this._dynamicSubTileCollisionBits.get(key) ?? 0
    if (prev === 0) return
    const next = (prev & ~bits) & 0xffff
    if (next === 0) {
      this._dynamicSubTileCollisionBits.delete(key)
    } else {
      this._dynamicSubTileCollisionBits.set(key, next)
    }
    if (next !== prev) {
      this._collisionRevision++
    }
  }

  /** Reads dynamic collision bitmask stamped at sub-tile `(subX, subY)`. */
  getSubTileCollisionBits(subX: number, subY: number): number {
    return this._dynamicSubTileCollisionBits.get(`${Math.floor(subX)},${Math.floor(subY)}`) ?? 0
  }

  /**
   * Stamps a collision bitmask using `D2Common.#10565` (`COLLISION_SetMaskWithPattern`, `0x6FD9BE90`)
   * on the containing `PathRoom` and mirrors the same footprint into `_dynamicSubTileCollisionBits`.
   * When revealed rooms are active and `(fromX, fromY)` is supplied, checks `0x6FAB1400` and returns `false` on `NULL`.
   */
  setSubTileCollisionPattern113c(
    subX: number,
    subY: number,
    pattern: number,
    mask: number,
    fromX?: number,
    fromY?: number,
  ): boolean {
    return this.applySubTileCollisionPattern113c(subX, subY, pattern, mask, true, fromX, fromY)
  }

  /**
   * Clears a collision bitmask using `D2Common.#11073` (`COLLISION_ResetMaskWithPattern`, `0x6FD9BCF0`)
   * on the containing `PathRoom` and mirrors the same footprint into `_dynamicSubTileCollisionBits`.
   * When revealed rooms are active and `(fromX, fromY)` is supplied, checks `0x6FAB1400` and returns `false` on `NULL`.
   */
  clearSubTileCollisionPattern113c(
    subX: number,
    subY: number,
    pattern: number,
    mask: number,
    fromX?: number,
    fromY?: number,
  ): boolean {
    return this.applySubTileCollisionPattern113c(subX, subY, pattern, mask, false, fromX, fromY)
  }

  private applySubTileCollisionPattern113c(
    subX: number,
    subY: number,
    pattern: number,
    mask: number,
    set: boolean,
    fromX?: number,
    fromY?: number,
  ): boolean {
    const ix = Math.floor(subX)
    const iy = Math.floor(subY)
    if (this._revealedRooms.size > 0 && fromX !== undefined && fromY !== undefined) {
      const rooms = this.resolveNearRoom0x6FAB1400(fromX, fromY, ix, iy)
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return false
    }
    const bits = mask & 0xffff
    if (bits !== 0 && pattern >= 1 && pattern <= 5) {
      const write = (cx: number, cy: number, m: number): void => {
        if (set) {
          this.setSubTileCollisionBits(cx, cy, m)
        } else {
          this.clearSubTileCollisionBits(cx, cy, m)
        }
      }
      const writePlus = (m: number): void => {
        write(ix, iy, m)
        write(ix - 1, iy, m)
        write(ix + 1, iy, m)
        write(ix, iy - 1, m)
        write(ix, iy + 1, m)
      }
      const writeBox = (m: number): void => {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            write(ix + dx, iy + dy, m)
          }
        }
      }
      switch (pattern) {
        case 1:
          writePlus(bits)
          write(ix, iy, COLLIDE_NO_PATH)
          break
        case 2:
          writeBox(bits)
          writePlus(COLLIDE_NO_PATH)
          break
        case 3:
          writePlus(bits)
          write(ix, iy, COLLIDE_PET)
          break
        case 4:
          writeBox(bits)
          writePlus(COLLIDE_PET)
          break
        case 5:
          writePlus(bits)
          break
      }
    }
    const room = this.npcMotion.findOrCreateRoomAt(ix, iy, null)
    if (room) {
      if (set) {
        COLLISION_SetMaskWithPattern(room, ix, iy, pattern, bits)
      } else {
        COLLISION_ResetMaskWithPattern(room, ix, iy, pattern, bits)
      }
    }
    return true
  }

  /**
   * Reads the effective 16-bit 1.13c collision word at `(subX, subY)` across near-room bounds,
   * dynamic collision overrides, stamped object/door footprints, the level collision grid
   * (`_collisionWordReader` or `_collisionChecker` fallback), and `NpcMotion` rooms.
   */
  getSubTileCollisionWord113c(
    subX: number,
    subY: number,
    fromX?: number,
    fromY?: number,
  ): number {
    const ix = Math.floor(subX)
    const iy = Math.floor(subY)
    if (this._revealedRooms.size > 0 && fromX !== undefined && fromY !== undefined) {
      const rooms = this.resolveNearRoom0x6FAB1400(fromX, fromY, ix, iy)
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return 0x0027
    }
    const key = `${ix},${iy}`
    let bits = this._dynamicSubTileCollisionBits.get(key) ?? 0
    if (this._blockedSubTiles.size > 0 && this._blockedSubTiles.has(key)) {
      bits |= 0x0c01
    }
    if (this._missileBlockedSubTiles.size > 0 && this._missileBlockedSubTiles.has(key)) {
      bits |= 0x0004
    }
    if (this._unblockedSubTiles.size === 0 || !this._unblockedSubTiles.has(key)) {
      if (this._collisionWordReader !== null) {
        const word = this._collisionWordReader(ix, iy)
        if (word !== undefined) {
          bits |= word & 0xffff
        }
      } else if (this._collisionChecker !== null && this._collisionChecker(ix, iy)) {
        // Walk-only fallback checker without raw 16-bit words: contribute WALL | OBJECT (0x0401)
        // so 0x0401 / 0x0C01 / 0x1C09 / 0x3C01 all block while flying 0x0804 rays are not over-blocked.
        bits |= 0x0401
      }
    }
    const room = this.npcMotion.findOrCreateRoomAt(ix, iy, null)
    if (room?.grid) {
      bits |= room.grid.get(ix, iy) & 0xffff
    }
    return bits & 0xffff
  }

  /**
   * Tests whether sub-tile `(subX, subY)` carries any collision bit in `mask` across dynamic overrides,
   * the `NpcMotion` `PathRoom` grid, explicit blocked cells, `_collisionWordReader`, and `_collisionChecker`
   * fallback (when `mask & 0x0101`).
   */
  isSubTileBlockedByMask113c(
    subX: number,
    subY: number,
    mask: number,
    fromX?: number,
    fromY?: number,
  ): boolean {
    if (mask === 0) return false
    const ix = Math.floor(subX)
    const iy = Math.floor(subY)
    if (this._revealedRooms.size > 0 && fromX !== undefined && fromY !== undefined) {
      const rooms = this.resolveNearRoom0x6FAB1400(fromX, fromY, ix, iy)
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return true
    }
    const key = `${ix},${iy}`
    const dynBits = this._dynamicSubTileCollisionBits.get(key) ?? 0
    if ((dynBits & mask) !== 0) return true
    if (this._blockedSubTiles.size > 0 && this._blockedSubTiles.has(key)) return true
    if (this._unblockedSubTiles.size === 0 || !this._unblockedSubTiles.has(key)) {
      if (this._collisionWordReader !== null) {
        const word = this._collisionWordReader(ix, iy)
        if (word !== undefined && (word & mask) !== 0) return true
      } else if (this._collisionChecker && (mask & 0x0101) !== 0 && this._collisionChecker(ix, iy)) {
        return true
      }
    }
    const room = this.npcMotion.findOrCreateRoomAt(ix, iy, null)
    if (room && ((room.grid?.get(ix, iy) ?? 0) & mask) !== 0) return true
    return false
  }

  hasExplicitBlockedSubTiles(): boolean {
    return this._blockedSubTiles.size > 0 || this._dynamicSubTileCollisionBits.size > 0
  }

  /**
   * 1.13c object & door collision footprint (`D2Common.UNITS_GetCollisionMask` `0x6FD7FF30` +
   * `UNITS_BlockCollisionPath` `0x6FD81850` / `UNITS_FreeCollisionPath` `0x6FD818C0`).
   * - `HasCollision[mode] === 1` stamps `COLLIDE_OBJECT (0x0400)` or `COLLIDE_DOOR (0x0800)`
   *   (`_blockedSubTiles` for walk).
   * - Town portals (`subClass & 0x04`) return `0x8000` (`COLLIDE_CORPSE`), which never blocks
   *   walking (`0x1c09`) or missiles (`0x0804`/`0x0805`).
   * - Objects with `BlockMissile === 1` or doors with `BlocksVis === 1` (`0x0806` / `0x0804` / `0x0404`)
   *   also stamp `_missileBlockedSubTiles`.
   * - Open doors (`isDoor === true && HasCollision[mode] === 0`) and open MephistoBridge/HellGate
   *   (`classId === 341 || 342` in `mode === 2`) record `_unblockedSubTiles` to clear static
   *   `COLLIDE_DOOR` bits (`UNITS_FreeCollisionPath` `0x6FD818C0`).
   */
  private updateObjectCollisionFootprint(unit: ClientUnit, forceClearDoorCollision = false): void {
    if (unit.unitType !== 'object') return
    const unitKey = unit.key
    this.clearObjectCollisionFootprint(unitKey)
    if (unit.hidden || unit.dead) return
    if (unit.x === 0 && unit.y === 0) return
    const meta = unit.objectMeta ?? CANONICAL_113C_OBJECTS[unit.classId]
    // 1.13c `UNITS_GetCollisionMask` (0x6fd7ff30): `subClass & OBJSUBCLASS_TOWNPORTAL (0x04)` -> `0x8000`
    if (((meta?.subClass ?? 0) & 0x04) !== 0) return

    if ((unit.classId === 341 || unit.classId === 342) && unit.mode === 2) {
      const halfX = Math.max(3, Math.ceil((meta?.sizeX ?? 11) / 2) + 1)
      const halfY = Math.max(2, Math.ceil((meta?.sizeY ?? 5) / 2) + 1)
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      const unblocked: string[] = []
      for (let sy = cy - halfY; sy <= cy + halfY; sy++) {
        for (let sx = cx - halfX; sx <= cx + halfX; sx++) {
          const k = `${sx},${sy}`
          this._unblockedSubTiles.add(k)
          unblocked.push(k)
        }
      }
      this._objectUnblockedFootprints.set(unitKey, unblocked)
      this._collisionRevision++
      return
    }

    const sizeX = meta?.sizeX ?? 0
    const sizeY = meta?.sizeY ?? 0
    if (sizeX <= 0 || sizeY <= 0) return
    // 1.13c `Objects.txt` `HasCollision0..7`: collision is per anim-mode.
    const hcMask = meta?.hasCollisionMask ?? 0
    const modeBit = unit.mode >= 0 && unit.mode <= 7 ? unit.mode : 0
    const hasCollision =
      forceClearDoorCollision && meta?.isDoor === true
        ? false
        : ((hcMask >>> modeBit) & 1) !== 0
    const left = Math.floor(unit.x) - (sizeX >>> 1)
    const bottom = Math.floor(unit.y) - (sizeY >>> 1)
    if (!hasCollision) {
      if (meta?.isDoor === true) {
        const unblocked: string[] = []
        for (let sy = bottom; sy < bottom + sizeY; sy++) {
          for (let sx = left; sx < left + sizeX; sx++) {
            const k = `${sx},${sy}`
            this._unblockedSubTiles.add(k)
            unblocked.push(k)
          }
        }
        this._objectUnblockedFootprints.set(unitKey, unblocked)
        this._collisionRevision++
      }
      return
    }
    const stamped: string[] = []
    const blockMissile =
      meta?.blockMissile === true || (meta?.isDoor === true && meta?.blocksVis === true)
    for (let sy = bottom; sy < bottom + sizeY; sy++) {
      for (let sx = left; sx < left + sizeX; sx++) {
        const k = `${sx},${sy}`
        this._blockedSubTiles.add(k)
        if (blockMissile) {
          this._missileBlockedSubTiles.add(k)
        }
        stamped.push(k)
      }
    }
    this._objectCollisionFootprints.set(unitKey, stamped)
    if (blockMissile) {
      this._objectMissileCollisionFootprints.set(unitKey, stamped)
    }
    this._collisionRevision++
  }

  /** Clears an object unit's stamped collision footprint (unit removal / world reset). */
  private clearObjectCollisionFootprint(unitKey: string): void {
    const prev = this._objectCollisionFootprints.get(unitKey)
    if (prev !== undefined) {
      for (const k of prev) {
        this._blockedSubTiles.delete(k)
      }
      this._objectCollisionFootprints.delete(unitKey)
      this._collisionRevision++
    }
    const prevMissile = this._objectMissileCollisionFootprints.get(unitKey)
    if (prevMissile !== undefined) {
      for (const k of prevMissile) {
        this._missileBlockedSubTiles.delete(k)
      }
      this._objectMissileCollisionFootprints.delete(unitKey)
    }
    const prevUnblocked = this._objectUnblockedFootprints.get(unitKey)
    if (prevUnblocked !== undefined) {
      for (const k of prevUnblocked) {
        this._unblockedSubTiles.delete(k)
      }
      this._objectUnblockedFootprints.delete(unitKey)
      this._collisionRevision++
    }
  }

  /**
   * Returns `true` when sub-tile `(subX, subY)` is blocked by a map wall/obstacle/closed door for walking.
   */
  isSubTileBlocked(subX: number, subY: number, dynamicMask = 0x0101): boolean {
    const ix = Math.floor(subX)
    const iy = Math.floor(subY)
    const key = `${ix},${iy}`
    if (this._blockedSubTiles.size > 0 && this._blockedSubTiles.has(key)) return true
    if (this._dynamicSubTileCollisionBits.size > 0 && dynamicMask !== 0) {
      const dynBits = this._dynamicSubTileCollisionBits.get(key) ?? 0
      if ((dynBits & dynamicMask) !== 0) return true
    }
    if (this._unblockedSubTiles.size > 0 && this._unblockedSubTiles.has(key)) return false
    if (this._collisionChecker) {
      return Boolean(this._collisionChecker(ix, iy))
    }
    return false
  }

  /**
   * Returns `true` when sub-tile `(subX, subY)` blocks a missile with the given 1.13c `CollideType`.
   * - `CollideType === 0`: never blocked by terrain/walls (`false`).
   * - `CollideType === 4`: strict `COLLIDE_MISSILE_BARRIER` (`0x0004` only, excluding `COLLIDE_DOOR` `0x0800`
   *   and walkability fallback; used by `D2Client.dll 0x6FB63A90` Anya vent & `0x6FB68DF0` Cairn Stones).
   * - `CollideType === 8`: floor-hugging missiles blocked by `COLLIDE_WALL | COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR` (`0x0805`).
   * - `CollideType === 1, 3, 6` (default `3`): flying missiles blocked by `COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR` (`0x0804`).
   * - `missileSize` (`1..3`, `D2Common.#10229` `0x6FD80F80` -> `0x6FD9CE00` `COLLISION_CheckMaskWithSize`):
   *   tests 1 cell (`Size <= 1`), 5-cell `+` cross (`Size === 2`), or 9-cell `3x3` box (`Size >= 3`).
   */
  isSubTileMissileBlocked(subX: number, subY: number, collideType = 3, missileSize = 1): boolean {
    if (collideType === 0) return false
    const baseX = Math.floor(subX)
    const baseY = Math.floor(subY)
    const offsets = getMissileSizeFootprintOffsets113c(missileSize)
    for (const [dx, dy] of offsets) {
      const ix = baseX + dx
      const iy = baseY + dy
      const key = `${ix},${iy}`
      if (this._missileBlockedSubTiles.size > 0 && this._missileBlockedSubTiles.has(key)) {
        return true
      }
      if (this._unblockedSubTiles.size > 0 && this._unblockedSubTiles.has(key)) {
        continue
      }
      if (this._missileCollisionChecker) {
        if (this._missileCollisionChecker(ix, iy, collideType)) return true
        continue
      }
      if (collideType !== 4 && this._collisionChecker) {
        if (this._collisionChecker(ix, iy)) return true
      }
    }
    return false
  }

  /**
   * Tests whether sub-tile `(subX, subY)` has any collision bit in `maskBits` set
   * (e.g. `0x0002` = `COLLIDE_VISIBLE` for `D2Client 0x6FB384A5 -> D2Common.#10839` sound LOS occlusion).
   */
  isSubTileCollisionMaskBlocked(subX: number, subY: number, maskBits: number): boolean {
    if (maskBits === 0) return false
    const ix = Math.floor(subX)
    const iy = Math.floor(subY)
    const key = `${ix},${iy}`
    if (this._unblockedSubTiles.size > 0 && this._unblockedSubTiles.has(key)) {
      return false
    }
    if (this._collisionMaskChecker) {
      return this._collisionMaskChecker(ix, iy, maskBits)
    }
    if (this._blockedSubTiles.size > 0 && this._blockedSubTiles.has(key)) {
      return true
    }
    if (this._collisionChecker) {
      return this._collisionChecker(ix, iy)
    }
    return false
  }

  /**
   * `D2Common.#10482` (`0x6FD9C9D0`, `COLLISION_CheckMask`): tests whether sub-tile `(subX, subY)` carries
   * any bit in `maskBits` across dynamic collision overrides, missile/walk blocked sets, and the registered
   * raw collision mask checker (e.g. `0x05 = COLLIDE_WALL | COLLIDE_MISSILE_BARRIER` in `0x6FB03550`).
   * Unlike `isSubTileBlocked`, this rejects missile-only `0x04` tiles without over-blocking on unrelated bits
   * (such as `0x0008` or `0x0800`) when a raw mask checker is installed.
   */
  checkCollisionMask0x6FD9C9D0(subX: number, subY: number, maskBits: number): boolean {
    if (maskBits === 0) return false
    const ix = Math.floor(subX)
    const iy = Math.floor(subY)
    const key = `${ix},${iy}`
    if (this._dynamicSubTileCollisionBits.size > 0) {
      const dynBits = this._dynamicSubTileCollisionBits.get(key) ?? 0
      if ((dynBits & maskBits) !== 0) return true
    }
    if ((maskBits & 0x04) !== 0 && this._missileBlockedSubTiles.size > 0 && this._missileBlockedSubTiles.has(key)) {
      return true
    }
    if ((maskBits & 0x01) !== 0 && this._blockedSubTiles.size > 0 && this._blockedSubTiles.has(key)) {
      return true
    }
    if (this._unblockedSubTiles.size > 0 && this._unblockedSubTiles.has(key)) {
      return false
    }
    if (this._collisionMaskChecker !== null) {
      return this._collisionMaskChecker(ix, iy, maskBits)
    }
    if ((maskBits & 0x01) !== 0 && this._collisionChecker !== null && this._collisionChecker(ix, iy)) {
      return true
    }
    if ((maskBits & 0x04) !== 0 && this._missileCollisionChecker !== null && this._missileCollisionChecker(ix, iy, 4)) {
      return true
    }
    return false
  }

  attachUnitOverlay(
    unit: ClientUnit,
    overlayToken: string,
    loop = false,
    opts?: {
      readonly startFrameJitter?: number | undefined
      readonly animRateJitter?: number | undefined
    },
  ): ClientUnitOverlay {
    return attachUnitOverlayImpl.call(this as unknown as ClientWorldInternal, unit, overlayToken, loop, opts)
  }

  attachServerOverlay(
    unit: ClientUnit,
    overlayIndex: number,
    opts?: {
      readonly startFrameJitter?: number | undefined
      readonly animRateJitter?: number | undefined
    },
  ): ClientUnitOverlay | undefined {
    return attachServerOverlayImpl.call(this as unknown as ClientWorldInternal, unit, overlayIndex, opts)
  }

  spawnMissileByKey(
    missileKey: string,
    startX: number,
    startY: number,
    targetX: number,
    targetY: number,
    opts?: SpawnMissileOptions,
  ): ClientUnit {
    const missile = spawnMissileByKeyImpl.call(
      this as unknown as ClientWorldInternal,
      missileKey,
      startX,
      startY,
      targetX,
      targetY,
      opts,
    )
    if (missile.aborted === true) {
      return missile
    }
    if (opts?.isMultishotCopy !== true && opts?.ownerType === 'monster' && opts.ownerId !== undefined) {
      const ownerMon = this._monsters.get(opts.ownerId)
      if (ownerMon) {
        // D2Client.dll 0x6FAD12F0 evIdx = 4 (e.g. umod 29 multishot fan 0x6FAD0180).
        dispatchMonUniqueEvent113c(this as unknown as ClientWorldInternal, ownerMon, 4, missile)
      }
    }
    return missile
  }

  /** One martial-arts release tier (`SkillCltDoFunc` slot of Skills.txt `cltprgfunc[tier - 1]`). */
  spawnMartialArtsReleaseTier(
    unit: ClientUnit,
    skillId: number,
    tier: number,
    targetX: number,
    targetY: number,
    target?: ClientUnit | null,
    skillLevel = 1,
  ): boolean {
    return spawnMartialArtsReleaseTierImpl.call(
      this as unknown as ClientWorldInternal,
      unit,
      skillId,
      tier,
      targetX,
      targetY,
      target,
      skillLevel,
    )
  }

  triggerMonsterGetHitFx(unit: ClientUnit): void {
    triggerMonsterGetHitFxImpl.call(this as unknown as ClientWorldInternal, unit)
  }

  triggerMonsterDeathFx(unit: ClientUnit): void {
    triggerMonsterDeathFxImpl.call(this as unknown as ClientWorldInternal, unit)
  }

  /** Current 1.13c D2Client screen shake state (`0x6fb3afd0`). */
  get screenShake(): Readonly<ScreenShakeState> {
    return this._screenShake
  }

  /** Override the 1.13c quest FX client RNG seed (`gpPlayer->pSeed` stand-in). */
  setQuestFxSeed(lo: number, hi = LIGHT_SEED_HI): void {
    this._questFxSeed = { lo: lo >>> 0, hi: hi >>> 0 }
  }

  startScreenShake(sustainMs: number, amplitude: number, rampUpMs = 0, rampDownMs = 0): void {
    startScreenShakeImpl.call(this as unknown as ClientWorldInternal, sustainMs, amplitude, rampUpMs, rampDownMs)
  }

  clearScreenShake(): void {
    clearScreenShakeImpl.call(this as unknown as ClientWorldInternal)
  }

  private updateScreenShake(): void {
    updateScreenShakeImpl.call(this as unknown as ClientWorldInternal)
  }

  spawnDenOfEvilLightsInRoom(
    roomSubX: number,
    roomSubY: number,
    roomSubW: number,
    roomSubH: number,
  ): ClientUnit[] {
    return spawnDenOfEvilLightsInRoomImpl.call(
      this as unknown as ClientWorldInternal,
      roomSubX,
      roomSubY,
      roomSubW,
      roomSubH,
    )
  }

  /**
   * `D2Client.dll` `0x6FACE070`: consumes `questLog.baalThroneMonsterPending` (set by `S2C 0x50` type 36),
   * spawns `2..4` client-only (`flags |= 0x200000`) `UNIT_MONSTER` units of `classId = 0x95` (`149`, chicken)
   * at `(x + (i & 1), y + (i & 1))`, and records `baalThroneLastMonsterGuid` / `baalThroneMonsterSpawned`.
   */
  spawnPendingBaalThroneClientMonsters113c(
    x: number = this._self.x,
    y: number = this._self.y,
  ): readonly ClientUnit[] {
    // D2Client.dll 0x6FAD5D30..0x6FAD5D43: only spawn if [0x6FBD339F]!=0 AND 0x6FACD6E0 returns 0.
    if (!this._questLog.baalThroneMonsterPending || this.hasLiveBaalThroneClientMonster113c()) {
      return []
    }
    const plan = this._questLog.consumeBaalThroneMonsterSpawn113c(this._questFxSeed, x, y)
    if (!plan) return []
    const spawned: ClientUnit[] = []
    let lastAllocatedUnitId = this._questLog.baalThroneLastMonsterWorldUnitId
    for (const s of plan.spawns) {
      // Allocate in disjoint high client-only namespace (`0x7f110000+`), never overwriting live server monsters (`0x6FB577BC`).
      let unitId = s.worldUnitId
      while (this._units.has(makeUnitKey('monster', unitId))) {
        unitId = (unitId + 1) >>> 0
      }
      const unit = new ClientUnit({
        unitType: 'monster',
        id: unitId,
        classId: plan.classId,
        x: s.x,
        y: s.y,
        mode: 1,
        flags: 0x200000,
      })
      this._units.set(unit.key, unit)
      lastAllocatedUnitId = unitId
      spawned.push(unit)
    }
    this._questLog.baalThroneLastMonsterWorldUnitId = lastAllocatedUnitId
    return spawned
  }

  /**
   * `D2Client.dll` `0x6FACD6E0`: returns true if `baalThroneMonsterSpawned` is set and the last
   * spawned client-only class `0x95` monster (`flags & 0x200000`) is present in the world.
   */
  hasLiveBaalThroneClientMonster113c(): boolean {
    if (!this._questLog.baalThroneMonsterSpawned) return false
    const targetId =
      this._questLog.baalThroneLastMonsterWorldUnitId || this._questLog.baalThroneLastMonsterGuid
    const u = this.getUnit('monster', targetId)
    return u !== undefined && u.unitType === 'monster' && (u.flags & 0x200000) !== 0 && u.classId === 0x95
  }

  spawnCairnStonesController(stoneX: number, stoneY: number): ClientUnit {
    return spawnCairnStonesControllerImpl.call(this as unknown as ClientWorldInternal, stoneX, stoneY)
  }

  spawnDiabloAppearsController(x: number, y: number): ClientUnit {
    return spawnDiabloAppearsControllerImpl.call(this as unknown as ClientWorldInternal, x, y)
  }

  spawnCompellingOrbMist(orb: ClientUnit): ClientUnit {
    return spawnCompellingOrbMistImpl.call(this as unknown as ClientWorldInternal, orb)
  }

  spawnHellforgeShowAtForge(forge: ClientUnit): ClientUnit {
    return spawnHellforgeShowAtForgeImpl.call(this as unknown as ClientWorldInternal, forge)
  }

  spawnTaintedSunShowAtAltar(altar: ClientUnit): ClientUnit {
    return spawnTaintedSunShowAtAltarImpl.call(this as unknown as ClientWorldInternal, altar)
  }

  spawnAnyaRescueShowAtAnya(anya: ClientUnit): ClientUnit {
    return spawnAnyaRescueShowAtAnyaImpl.call(this as unknown as ClientWorldInternal, anya)
  }

  /**
   * 0x6fb02af0 (special quest event 17) once Nihlathak is found: 0x6fb5ff10 creates 0x25e `nehlithakcontrol` and then
   * 0x25b `nihlithak1` at his cell from the local player, and his unit+0xc8 gets 0x40000 (not drawn).
   */
  startNihlathakShowAt(mon: ClientUnit): void {
    if (mon.unitType !== 'monster' || mon.classId !== NIHLATHAK_MONSTER_CLASS) {
      throw new Error(`startNihlathakShowAt: unit ${mon.key} is not MonStats 526 nihlathakboss`)
    }
    const x = Math.floor(mon.x)
    const y = Math.floor(mon.y)
    const owner = { ownerType: 'player' as const, ownerId: this.selfId || 1 }
    const ctl = this.spawnMissileByKey('nehlithakcontrol', x, y, x, y, { classId: NEHLITHAK_CONTROL_MISSILE, ...owner })
    ctl.vx = 0
    ctl.vy = 0
    const body = this.spawnMissileByKey('nihlithak1', x, y, x, y, { classId: NIHLITHAK1_MISSILE, ...owner })
    body.vx = 0
    body.vy = 0
    mon.clientNoDraw = true
  }

  /** Special quest event 19 (0x6fb02410). */
  armWorldstoneShake(): void {
    this._worldstoneShakeArmed = true
  }

  get portalLevelFlags(): number {
    return this._self.portalFlags
  }

  get roomLosDrawFlag(): boolean {
    return this._roomLosDrawFlag
  }

  drainEntityUpdateRequests(): Array<{ readonly unitType: number; readonly id: number }> {
    return this._pendingEntityUpdateRequests.splice(0)
  }

  /**
   * `D2Client.dll 0x6FACBE90` (`PlayerOnRoomChanged`):
   * - ORs exact 16-level `D2Common.#10805` portal bit into `this._self.portalFlags` (`pPlayerData+0x2C`).
   * - Detects `wasTown && !nowTown` (`[0x6FBCB7FC]` 1 -> 0) and runs `0x6FAFA3D0` cleanup
   *   (closes active NPC interaction, clears NPC motion lock, marks town NPC welcome-back classIds).
   * - Caches per-room LOS-draw flag (`D2Common.#10685`, `[0x6FBCBF74]`).
   */
  onPlayerRoomChanged0x6FACBE90(levelId: number, roomLosDraw?: boolean): void {
    if (!Number.isInteger(levelId) || levelId <= 0) return
    if (levelId === this._lastRoomChangeAreaId) return
    const prevWasTown = this._wasPlayerInTown
    const nowIsTown = isTownLevel(levelId)
    this._lastRoomChangeAreaId = levelId
    this._wasPlayerInTown = nowIsTown
    // D2Client.dll 0x6FACBE90 -> D2Common.#10805 -> #10187: OR exact 16-level portal bit into pPlayerData+0x2C.
    const pBit = getPortalLevelBit113c(levelId)
    if (pBit !== 0) {
      this._self.portalFlags = (this._self.portalFlags | pBit) >>> 0
    }
    // D2Common.#10685 (0x6FD8BDA0): indoor/maze rooms (dwPresetType==1) or LOSDraw-flagged preset rooms -> true; outdoor -> false.
    this._roomLosDrawFlag = roomLosDraw !== undefined ? roomLosDraw : (getLevelLighting(levelId)?.isInside === true)
    // 0x6FACBEDB..0x6FACBEFD -> 0x6FAFA3D0: town -> non-town transition clears lingering NPC interact & sets welcome-back classIds.
    if (prevWasTown && !nowIsTown) {
      if (this._npcInteraction.npcId !== null) {
        const activeNpcId = this._npcInteraction.npcId
        this.npcMotion.setNpcInteractionLock(activeNpcId, false)
        this._s2cReplayShopOpen = false
        this._containers.clearShop()
        this._npcInteraction = {
          ...this._npcInteraction,
          npcId: null,
          infoNpcId: null,
          unitType: undefined,
          window: 'none',
          activeWindow: 'none',
          npcInfoRaw: undefined,
          npcTalkRaw: undefined,
          messages: undefined,
          allMessages: undefined,
          hadWantsInteract: undefined,
        }
      }
      // D2Client.dll 0x6FACBE90 does NOT write 0x6FBA37BA (+0x12, `_npcWelcomeBackFlags`);
      // byte +0x12 is populated solely by S2C 0x91 (0x6FAF5E10).
    }
  }

  /**
   * 0x6fb032c0 for the local player's current level: levels 131 / 132 create the worldstone shake once per visit when
   * armed; any other level re-allows it.
   */
  updateWorldstoneShakeTrigger(levelId: number): ClientUnit | undefined {
    if (!isWorldstoneShakeLevel(levelId)) {
      if (this._worldstoneShakeSpawned) {
        this._worldstoneShakeSpawned = false
        for (const [k, u] of this._units.entries()) {
          if (u.unitType === 'missile' && u.classId === WORLDSTONE_SHAKE_MISSILE) {
            this._units.delete(k)
          }
        }
        this.clearScreenShake()
      }
      return undefined
    }
    if (this._worldstoneShakeSpawned || !this._worldstoneShakeArmed || this.selfId === 0) return undefined
    const self = this.getUnit('player', this.selfId)
    if (!self) return undefined
    this._worldstoneShakeSpawned = true
    const x = Math.floor(self.x)
    const y = Math.floor(self.y)
    const m = this.spawnMissileByKey('worldstone shake', x, y, x, y, {
      classId: WORLDSTONE_SHAKE_MISSILE,
      ownerType: 'player',
      ownerId: this.selfId,
    })
    m.vx = 0
    m.vy = 0
    m.cltCountdown = 0
    return m
  }

  spawnHoradricStaffAtOrifice(orifice: ClientUnit): ClientUnit {
    return spawnHoradricStaffAtOrificeImpl.call(this as unknown as ClientWorldInternal, orifice)
  }

  private spawnHoradricStaffChild(spawn: HoradricStaffSpawn, staff: ClientUnit): ClientUnit {
    return spawnHoradricStaffChildImpl.call(this as unknown as ClientWorldInternal, spawn, staff)
  }

  private spawnCairnSkyBolt(x: number, y: number, parent: ClientUnit): ClientUnit {
    return spawnCairnSkyBoltImpl.call(this as unknown as ClientWorldInternal, x, y, parent)
  }

  private isCrossbowEquipped(caster: ClientUnit): boolean {
    return isCrossbowEquippedImpl.call(this as unknown as ClientWorldInternal, caster)
  }

  private resolveThrowMissileKeyForCaster(
    caster: ClientUnit,
    skillId: number,
    checkSkill = false,
    seqFrame = 0,
  ): string | null {
    return resolveThrowMissileKeyForCasterImpl.call(
      this as unknown as ClientWorldInternal,
      caster,
      skillId,
      checkSkill,
      seqFrame,
    )
  }

  private resolveCastActionFrameDelayMs(
    unit: ClientUnit,
    mode: number,
    skillId: number,
    _seqNum: number,
    stepSpeed256: number,
    durationMs: number,
  ): number {
    return resolveCastActionFrameDelayMsImpl.call(
      this as unknown as ClientWorldInternal,
      unit,
      mode,
      skillId,
      _seqNum,
      stepSpeed256,
      durationMs,
    )
  }

  spawnMonsterModeMissile(
    unit: ClientUnit,
    mode?: number,
    targetX?: number,
    targetY?: number,
  ): ClientUnit | undefined {
    return spawnMonsterModeMissileImpl.call(
      this as unknown as ClientWorldInternal,
      unit,
      mode,
      targetX,
      targetY,
    )
  }

  private spawnMissilesForSkill(
    caster: ClientUnit,
    skillId: number,
    targetX: number,
    targetY: number,
    skillLevel = 1,
    isSecondHand = false,
    triggerParam?: number,
    emitDoSoundBeforeTail = false,
  ): boolean {
    // 1.13c client Do 0x6FB52C90: `param` (`[esp+0x34]`) from item casts or S2C 0x99/0x9A selects:
    // - 0x6FB52D02..0x6FB52DB8: when `cltmissile > 0` and `param != 0` and target coords are non-zero,
    //   spawns at `(targetX, targetY)` heading outward to `(2*targetX - caster.x, 2*targetY - caster.y)`.
    // - 0x6FB52DD8..0x6FB52DF4: when `param != 0` and `ItemCltEffect > 1`, runs `SkillCltDoFunc[ItemCltEffect]`
    //   instead of `cltdofunc`. When `0x99`/`0x9A` supplies an explicit wire `triggerParam` (including `0`),
    //   never consult `caster.castState?.itemOrigin` (which belongs to an unrelated ongoing cast).
    const row = getSkillClientRow113c(skillId)
    const hasExplicitNonZeroParam = triggerParam !== undefined && triggerParam !== 0
    const isItemEffectParam =
      triggerParam !== undefined
        ? triggerParam !== 0
        : (caster.castState as { itemOrigin?: boolean } | undefined)?.itemOrigin === true
    const itemCltEffect = isItemEffectParam ? (row?.itemCltEffect ?? 0) : 0
    let doOk = true
    if (hasExplicitNonZeroParam && row && row.cltMissile !== '' && row.cltDoFunc === 0 && targetX !== 0 && targetY !== 0) {
      const dx = targetX - caster.x
      const dy = targetY - caster.y
      const isSkillLob = skillId === 251 || skillId === 283 || skillId === 286
      this.spawnMissileByKey(row.cltMissile, targetX, targetY, targetX + dx, targetY + dy, {
        ownerType: caster.unitType,
        ownerId: caster.id,
        sourceSkillId: skillId,
        skillLevel,
        ...(isSkillLob ? { lob: true, lobClampRange: true, lobHeight: 0x1e } : {}),
      })
    } else if (itemCltEffect > 1) {
      doOk = runItemCltEffect113c(
        this as unknown as ClientWorldInternal,
        caster,
        skillId,
        itemCltEffect,
        skillLevel,
        () =>
          spawnMissilesForSkillImpl.call(
            this as unknown as ClientWorldInternal,
            caster,
            skillId,
            targetX,
            targetY,
            skillLevel,
            isSecondHand,
          ),
        targetX,
        targetY,
      )
    } else {
      doOk =
        spawnMissilesForSkillImpl.call(
          this as unknown as ClientWorldInternal,
          caster,
          skillId,
          targetX,
          targetY,
          skillLevel,
          isSecondHand,
        ) !== false
    }
    if (caster.castState?.skillId === skillId) {
      // 0x6FB52E34: free cast light once Skills ClientDo runs on the action frame.
      caster.castState.castLightFreed = true
    }
    if (doOk && !isSecondHand) {
      const isSelfCaster =
        caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)
      // 1.13c client Do tail (0x6FB52E5F -> 0x6FB52E7A -> 0x6FB52EA4):
      // `dosound` (+0x100) MUST fire BEFORE `tgtsound` / `tgtoverlay` (`runSkillDoTargetTail113c`),
      // strictly gated on `doOk !== false`.
      if (emitDoSoundBeforeTail && row && row.doSound > 0) {
        this.pushSoundRequest({
          soundId: row.doSound,
          skillId,
          unitId: caster.id,
          unit: {
            unitType: caster.unitType,
            id: caster.id,
            x: caster.x,
            y: caster.y,
            ...(isSelfCaster ? { isLocalPlayer: true } : {}),
          },
          x: caster.x,
          y: caster.y,
          local: isSelfCaster,
        })
      }
      // 1.13c client Do tail (0x6FB52E7A / 0x6FB52EA4): runs ONLY when SkillCltDoFunc returned non-zero.
      runSkillDoTargetTail113c(
        this as unknown as ClientWorldInternal,
        skillId,
        this.resolveSkillDoTargetUnit(caster, skillId, targetX, targetY),
      )
      // 1.13c D2Client.dll 0x6FB52EF1..0x6FB52F3D: update local player skill-delay timestamp ONLY when
      // gpPlayer == pUnit (`isSelf`), at Do time, clamped to <= 0x0C (12) frames (and only when seqFrame == 0 for SQ mode 18).
      const seqOk =
        caster.mode !== 18 || ((caster.castState?.dwFrame ?? 0) >> 8) === 0
      const rawDelayFrames = SKILLS_BY_ID[skillId]?.delay ?? 0
      if (isSelfCaster && seqOk && rawDelayFrames > 0) {
        const clampedFrames = Math.min(12, rawDelayFrames)
        const delayMs = clampedFrames * 40
        const now = this.resolveEventNowMs()
        this._skillDelayUntilMs = now + delayMs
        this._skillDelayDurationMs = delayMs
        caster.states.add(121)
        this._self.states.add(121)
      }
    }
    return doOk
  }

  /**
   * The caster's current target unit (`D2Client.dll 0x6FB55F70` -> `0x6FADA0B0` + `D2Common.#10392`):
   * validates `(unitType, id)` strictly in the unit table, clears stale `caster.targetUnit` on miss,
   * and returns `undefined` when absent/removed (never falling back across unit types or to proximity bystanders).
   */
  private resolveSkillDoTargetUnit(
    caster: ClientUnit,
    _skillId: number,
    _targetX: number,
    _targetY: number,
  ): ClientUnit | undefined {
    const ref = caster.targetUnit
    if (ref === undefined) return undefined
    const explicit = this.getUnit(ref.unitType as UnitType, ref.id)
    if (!explicit) {
      caster.targetUnit = undefined
      return undefined
    }
    if (explicit === caster || explicit.unitType === 'missile') return undefined
    return explicit
  }

  private applySkillCastToUnit(
    unit: ClientUnit,
    skillId: number,
    targetX: number,
    targetY: number,
    skillLevel = 1,
    spawnVisuals = true,
    nowMs?: number,
    itemOrigin = false,
  ): void {
    applySkillCastToUnitImpl.call(
      this as unknown as ClientWorldInternal,
      unit,
      skillId,
      targetX,
      targetY,
      skillLevel,
      spawnVisuals,
      nowMs,
      itemOrigin,
    )
  }

  /**
   * Whether the local player's selected skill for `isRight` comes from an item (`nSkillOrigin != -1` in
   * `SKILLS_ClientStart` 0x6FB51CF0; server casts S2C 0x4C / 0x4D always pass -1, 0x6FB5F21E).
   */
  private isSelectedSkillFromItem(isRight: boolean): boolean {
    const id = isRight ? this._self.rightSkillItemId : this._self.leftSkillItemId
    return id !== undefined && id !== 0xffffffff
  }

  private removePaladinAuraStatesAndOverlays(unit?: ClientUnit, isSelf = false): void {
    removePaladinAuraStatesAndOverlaysImpl.call(this as unknown as ClientWorldInternal, unit, isSelf)
  }

  private syncSelfRightHandAuraState(skillId: number): void {
    syncSelfRightHandAuraStateImpl.call(this as unknown as ClientWorldInternal, skillId)
  }

  noteOutgoingCommand(
    cmd: ClientCommand,
    nowMs?: number,
    selfXOverride?: number,
    selfYOverride?: number,
  ): void {
    noteOutgoingCommandImpl.call(
      this as unknown as ClientWorldInternal,
      cmd,
      nowMs,
      selfXOverride,
      selfYOverride,
    )
  }

  onChange(cb: (ev: ServerEvent) => void): () => void {
    this._changeListeners.add(cb)
    return () => {
      this._changeListeners.delete(cb)
    }
  }

  /**
   * Registers a callback fired immediately after each deferred packet drains from a unit's
   * `unit.queuedPackets` (`unit+0xd8`) FIFO queue during the 25 Hz tick (`0x6fadb290 -> 0x6fb5bc20`).
   */
  onQueuedUnitPacketDrained(cb: (unit: ClientUnit, ev: QueuedUnitPacket113c) => void): () => void {
    this._queuedUnitPacketDrainListeners.add(cb)
    return () => {
      this._queuedUnitPacketDrainListeners.delete(cb)
    }
  }

  get self(): SelfPlayerState {
    return this._self
  }

  readonly skillHotkeys = new Map<number, { hand: 'left' | 'right'; skill: number; itemId?: number }>()

  /**
   * Direct server skill hotkey write for S2C 0x7B (`D2Client.dll 0x6fb5c6d0`):
   * writes `[slot]` straight into the 16-slot hotkey table (`0x6fbc9d30/dd0/e20`, bounds `0..15` per
   * `D2Client.dll 0x6faedba0..0x6faedcac` and `D2Game.dll 0x6fc6be83`) WITHOUT cross-slot
   * deduplication so multi-slot bindings from a character save survive join sync.
   * Interactive UI rebinding (`0x6faed280`) continues to use `assignSkillHotkey()`.
   */
  applyServerSkillHotkey0x6FB5C6D0(
    slot: number,
    hand: 'left' | 'right',
    skill: number,
    itemId?: number,
  ): void {
    if (!Number.isInteger(slot) || slot < 0 || slot >= 16) return
    if (skill === 0xffff || skill === 0x7fff || skill < 0) {
      this.skillHotkeys.delete(slot)
      return
    }
    this.skillHotkeys.set(slot, itemId !== undefined ? { hand, skill, itemId } : { hand, skill })
  }

  assignSkillHotkey(slot: number, hand: 'left' | 'right', skill: number, itemId?: number): void {
    if (!Number.isInteger(slot) || slot < 0 || slot >= 16) return
    if (skill === 0xffff || skill === 0x7fff || skill < 0) {
      this.skillHotkeys.delete(slot)
      return
    }
    const normItemId = itemId ?? 0xffffffff
    // 1.13c D2Client.dll 0x6faed280..0x6faed2e5: deduplicate any other slot (0..15)
    // previously bound to the same (hand, skill, itemId) tuple.
    for (const [existingSlot, existing] of Array.from(this.skillHotkeys.entries())) {
      if (existingSlot === slot) continue
      const existingItemId = existing.itemId ?? 0xffffffff
      if (existing.hand === hand && existing.skill === skill && existingItemId === normItemId) {
        this.skillHotkeys.delete(existingSlot)
      }
    }
    this.skillHotkeys.set(slot, itemId !== undefined ? { hand, skill, itemId } : { hand, skill })
  }

  get player(): SelfPlayerState {
    return this._self
  }

  get monsters(): Map<number, ClientUnit> {
    return this._monsters
  }

  get merc(): MercenaryState | null {
    return this._merc
  }

  /** Dead-hireling name id from S2C 0x9B (`DEAD_MERC_NAME_ID_NONE` when the player has no dead hireling). */
  get deadMercNameId(): number {
    return this._deadMercNameId
  }

  /** Dead-hireling revive cost from S2C 0x9B (`0` when the player has no dead hireling). */
  get deadMercReviveCost(): number {
    return this._deadMercNameId === DEAD_MERC_NAME_ID_NONE ? 0 : this._deadMercReviveCost
  }

  /**
   * Whether the town hireling NPC menu offers Resurrect: `D2Client.dll` `0x6fafa603..0x6fafa6a2` enables it
   * for Kashya / Greiz / Asheara / Tyrael / Qual-Kehk iff `word [0x6fba23e8] != 0xFFFF`.
   */
  get hasDeadMercenary(): boolean {
    return this._deadMercNameId !== DEAD_MERC_NAME_ID_NONE
  }

  get pets(): ReadonlyMap<number, RosterPetState> {
    return this._pets
  }

  get units(): UnitMap {
    return this._units
  }

  get entities(): UnitMap {
    return this._units
  }

  get containers(): ClientItemContainers {
    return this._containers
  }

  get revealedRooms(): ReadonlySet<string> {
    return this._revealedRooms
  }

  /**
   * Distinct area ids of the rooms currently revealed by the server (`0x07` minus `0x08`), in
   * first-seen order. Used to resolve which level contains the player's server position (#539).
   */
  getRevealedAreaIds(): number[] {
    if (this._revealedAreaIdsCache === null) {
      const out: number[] = []
      for (const key of this._revealedRooms) {
        const areaId = Number(key.slice(0, key.indexOf(':')))
        if (areaId > 0 && !out.includes(areaId)) out.push(areaId)
      }
      this._revealedAreaIdsCache = out
    }
    return this._revealedAreaIdsCache
  }

  /**
   * Resolves the `areaId` of the revealed room (`0x07`) containing world sub-tile `(subX, subY)`.
   * Uses the exact DRLG room rectangle (`subX, subY, subW, subH`) when registered via
   * `setRevealedRoomSeed` (since `LvlMaze.txt` / `LvlPrest.txt` rooms can be 8×8, 12×12, 16×16,
   * 24×24, etc. floor-tiles), falling back to an 8×8 floor-tile (`40×40` sub-tile) box otherwise.
   */
  resolveAreaFromRevealedRooms(subX: number, subY: number): number {
    if (this._revealedRooms.size === 0 || (subX === 0 && subY === 0)) return 0
    const tx = Math.floor(subX / 5)
    const ty = Math.floor(subY / 5)
    for (const key of this._revealedRooms) {
      const seeded = this._revealedRoomSeeds.get(key)
      if (seeded && seeded.areaId > 0) {
        if (
          subX >= seeded.subX &&
          subX < seeded.subX + seeded.subW &&
          subY >= seeded.subY &&
          subY < seeded.subY + seeded.subH
        ) {
          return seeded.areaId
        }
        continue
      }
      const firstColon = key.indexOf(':')
      const secondColon = key.indexOf(':', firstColon + 1)
      if (firstColon <= 0 || secondColon <= firstColon) continue
      const areaId = Number(key.slice(0, firstColon))
      const rx = Number(key.slice(firstColon + 1, secondColon))
      const ry = Number(key.slice(secondColon + 1))
      if (areaId > 0 && tx >= rx && tx < rx + 8 && ty >= ry && ty < ry + 8) {
        return areaId
      }
    }
    return 0
  }

  /** Sub-tile rectangle and level of the revealed room (`0x07`) containing `(subX, subY)`. */
  private findRevealedRoomRect(
    subX: number,
    subY: number,
  ): { areaId: number; subX: number; subY: number; subW: number; subH: number } | undefined {
    if (this._revealedRooms.size === 0 || (subX === 0 && subY === 0)) return undefined
    for (const rect of this.revealedRoomRects()) {
      if (subX >= rect.subX && subX < rect.subX + rect.subW && subY >= rect.subY && subY < rect.subY + rect.subH) {
        return rect
      }
    }
    return undefined
  }

  /** Returns all revealed room sub-tile rectangles (`S2C 0x07`) for `D2Common.#10334` path computation. */
  getRevealedRoomRects(): readonly {
    readonly areaId: number
    readonly subX: number
    readonly subY: number
    readonly subW: number
    readonly subH: number
  }[] {
    return Array.from(this.revealedRoomRects())
  }

  private *revealedRoomRects(): Generator<{ areaId: number; subX: number; subY: number; subW: number; subH: number }> {
    for (const key of this._revealedRooms) {
      const seeded = this._revealedRoomSeeds.get(key)
      if (seeded && seeded.areaId > 0) {
        yield { areaId: seeded.areaId, subX: seeded.subX, subY: seeded.subY, subW: seeded.subW, subH: seeded.subH }
        continue
      }
      const firstColon = key.indexOf(':')
      const secondColon = key.indexOf(':', firstColon + 1)
      if (firstColon <= 0 || secondColon <= firstColon) continue
      const areaId = Number(key.slice(0, firstColon))
      const rx = Number(key.slice(firstColon + 1, secondColon))
      const ry = Number(key.slice(secondColon + 1))
      if (areaId > 0) yield { areaId, subX: rx * 5, subY: ry * 5, subW: 40, subH: 40 }
    }
  }

  /**
   * `D2Client.dll 0x6FAB1400(pRoom, x, y)` for the room of a unit standing at `(fromX, fromY)`:
   * that room itself when it contains `(x, y)` (0x6FAB1411..0x6FAB142F), else the first of its near rooms
   * (`D2Common.#10383`: the rooms bordering it) containing the point (0x6FAB1445..0x6FAB1488), else `NULL`.
   * Returns `{ fromArea, targetArea }` as level ids with `0` standing for a `NULL` room.
   */
  resolveNearRoom0x6FAB1400(
    fromX: number,
    fromY: number,
    x: number,
    y: number,
  ): { readonly fromArea: number; readonly targetArea: number } {
    const from = this.findRevealedRoomRect(Math.floor(fromX), Math.floor(fromY))
    if (!from) return { fromArea: 0, targetArea: 0 }
    const px = Math.trunc(x)
    const py = Math.trunc(y)
    const contains = (r: { subX: number; subY: number; subW: number; subH: number }): boolean =>
      px >= r.subX && px < r.subX + r.subW && py >= r.subY && py < r.subY + r.subH
    if (contains(from)) return { fromArea: from.areaId, targetArea: from.areaId }
    for (const r of this.revealedRoomRects()) {
      const borders =
        r.subX <= from.subX + from.subW &&
        from.subX <= r.subX + r.subW &&
        r.subY <= from.subY + from.subH &&
        from.subY <= r.subY + r.subH
      if (borders && contains(r)) return { fromArea: from.areaId, targetArea: r.areaId }
    }
    return { fromArea: from.areaId, targetArea: 0 }
  }

  /**
   * Resolves the revealed room key (`"${areaId}:${tileX}:${tileY}"`) containing `(subX, subY)`,
   * or `''` if no revealed room covers that coordinate. Used by `CommandMapper` (`0x6FB01F13`)
   * to detect room transitions for the 500ms warp-tile hover debounce.
   */
  resolveRoomKeyAt(subX: number, subY: number): string {
    if (this._revealedRooms.size === 0 || (subX === 0 && subY === 0)) return ''
    const tx = Math.floor(subX / 5)
    const ty = Math.floor(subY / 5)
    for (const key of this._revealedRooms) {
      const seeded = this._revealedRoomSeeds.get(key)
      if (seeded && seeded.areaId > 0) {
        if (
          subX >= seeded.subX &&
          subX < seeded.subX + seeded.subW &&
          subY >= seeded.subY &&
          subY < seeded.subY + seeded.subH
        ) {
          return key
        }
        continue
      }
      const firstColon = key.indexOf(':')
      const secondColon = key.indexOf(':', firstColon + 1)
      if (firstColon <= 0 || secondColon <= firstColon) continue
      const areaId = Number(key.slice(0, firstColon))
      const rx = Number(key.slice(firstColon + 1, secondColon))
      const ry = Number(key.slice(secondColon + 1))
      if (areaId > 0 && tx >= rx && tx < rx + 8 && ty >= ry && ty < ry + 8) {
        return key
      }
    }
    return ''
  }

  /**
   * 1.13c `DUNGEON_AllocRoom1` (`0x6fd8c720`) / `DRLGROOM_AllocRoom1` (`0x6fd7e27c`):
   * registers the active client room's `pRoom1->pSeed` (`[+0x6c, +0x70]`, initialized via
   * `SEED_InitLowSeed(&pRoom1->pSeed, roomInitSeed)`) so units spawned inside the room derive
   * their `unit->pSeed` from `pRoom1->pSeed` (`0x6fb57400` / `0x6fb57630` / `0x6fb57780`).
   */
  setRevealedRoomSeed(
    areaId: number,
    tileX: number,
    tileY: number,
    roomInitSeed: number,
    subX = tileX * 5,
    subY = tileY * 5,
    subW = 40,
    subH = 40,
    seededFromDrlg = true,
  ): void {
    const key = `${areaId}:${tileX}:${tileY}`
    const existing = this._revealedRoomSeeds.get(key)
    if (existing && (existing.seededFromDrlg || !seededFromDrlg)) {
      return
    }
    const seed: D2SeedStrc = { lo: 1, hi: 666 }
    SEED_InitLowSeed(seed, roomInitSeed)
    this._revealedRoomSeeds.set(key, {
      areaId,
      tileX,
      tileY,
      subX,
      subY,
      subW,
      subH,
      seed,
      seededFromDrlg,
    })
    if (
      areaId > 0 &&
      areaId !== this.areaId &&
      (this._self.x !== 0 || this._self.y !== 0) &&
      this._self.x >= subX &&
      this._self.x < subX + subW &&
      this._self.y >= subY &&
      this._self.y < subY + subH
    ) {
      this.areaId = areaId
      this.syncPlayerTownModes()
    }
  }

  /**
   * 1.13c client unit creation seed chain:
   * - `UNITS_AllocUnit` (`0x6fd85e10`) sets `SEED_InitSeed(&unit->pSeed)` (`{ lo: 1, hi: 666 }`).
   * - `S2C 0x51` (`0x6fb57400` @ `0x6fb57475..0x6fb574bd`), `S2C 0x59` (`0x6fb57630` @ `0x6fb576ac..0x6fb576fc`),
   *   and `S2C 0xAC` (`0x6fb57780` @ `0x6fb57816..0x6fb5785d`) look up `pRoom1 = DUNGEON_GetRoomAtPosition(gpAct, x, y)`
   *   and, if found, roll `nextLo = SEED_RollRandomNumber(&pRoom1->pSeed)` and call
   *   `SEED_InitLowSeed(&unit->pSeed, nextLo)`.
   */
  private seedUnitFromActiveRoom(unit: ClientUnit, existed: boolean): void {
    // 0x6FB57360 replaces existing server units (object/tile/player/non-merc monster) with a fresh instance
    // (existed = false), while own-merc reuse keeps the existing unit and skips re-seeding.
    if (existed && unit.unitType !== 'object' && unit.unitType !== 'tile') {
      return
    }
    SEED_InitSeed(unit.seed)
    unit.initSeed = 1
    if (unit.x !== 0 || unit.y !== 0) {
      for (const room of this._revealedRoomSeeds.values()) {
        if (
          unit.x >= room.subX &&
          unit.x < room.subX + room.subW &&
          unit.y >= room.subY &&
          unit.y < room.subY + room.subH
        ) {
          const nextLo = SEED_RollRandomNumber(room.seed) >>> 0
          unit.initSeed = nextLo
          SEED_InitLowSeed(unit.seed, nextLo)
          break
        }
      }
    }
    if (unit.unitType === 'monster') this.initMonsterPaletteIndex(unit)
  }

  /**
   * `D2Client.dll 0x6FAD1B10` (`RosterPets_IsPetHostileToLocal`):
   * Resolves `unitId` in `this._pets` (`g_pPetList`, `0x6FBCC4D4`) to `ownerId` (`0xFFFFFFFF` if absent).
   * Returns `true` (hostile) when `ownerId === 0xFFFFFFFF`; otherwise returns directed
   * `owner -> local` hostility bit `0x08` (`0x6FAFFD90(ownerId, localId, 0x08)`).
   */
  isPetHostileToLocal0x6FAD1B10(unitId: number): boolean {
    const pet = this._pets.get(unitId >>> 0)
    const ownerId = pet !== undefined ? (pet.ownerId >>> 0) : 0xffffffff
    if (ownerId === 0xffffffff || ownerId === 0) {
      return true
    }
    const localId = this.selfId >>> 0
    if (localId !== 0 && ownerId === localId) {
      return false
    }
    return (this.getPlayerRelationFlags(ownerId, localId) & 0x08) !== 0
  }

  /**
   * 0x6fb57a5a..0x6fb57b5b (still inside the monster create 0x6fb57780, after the room seed): the unit's palette
   * index (gfx+0x38) and base palette (gfx+0x34). Queries directed hostility via `0x6fad1b10 -> 0x6faffd90` bit 0x08.
   */
  initMonsterPaletteIndex(unit: ClientUnit): void {
    const isHostileOwner = this.isPetHostileToLocal0x6FAD1B10(unit.id)
    const idx = resolveMonsterPaletteIndex113c({
      classId: unit.classId,
      flags: unit.flags ?? 0,
      nameSeed: unit.nameSeed,
      superUniqueId: unit.superUniqueId,
      difficulty: this.difficulty,
      seed: unit.seed,
      hasFriendlyOwner: !isHostileOwner,
    })
    unit.basePaletteIndex = idx
    unit.paletteIndex = idx
  }

  private isSelfUnit(u: ClientUnit): boolean {
    return u.unitType === 'player' && (u.id === this.selfId || (this.selfId === 0 && u.id === 1))
  }

  /**
   * D2Client.dll 0x6FB5CA4C..0x6FB5CA9B (S2C 0x0A) & 0x6FB5E687..0x6FB5E6BC (S2C 0xAC):
   * walks `g_pRosterPetList` (`0x6FBCC4D4`) for `dwPetType == 7 && dwOwnerId == selfId` and compares
   * `dwUnitId` WITHOUT checking `isDead` / `UNITFLAG_DEAD` (only S2C 0x7A action=0 removes the entry).
   */
  isOwnRosterMercUnitId(unitId: number): boolean {
    if (unitId === 0 || this.selfId === 0) return false
    const pet = this._pets.get(unitId)
    return pet !== undefined && pet.petType === 7 && pet.ownerId === this.selfId
  }

  /**
   * Checks whether a monster unit ID belongs to the local player's living mercenary.
   */
  private isOwnMercUnitId(unitId: number): boolean {
    if (unitId === 0) return false
    if (this._merc && !this._merc.isDead && this._merc.mercId === unitId) {
      return true
    }
    const pet = this._pets.get(unitId)
    if (
      pet &&
      pet.petType === 7 &&
      !pet.isDead &&
      (pet.ownerId === this.selfId || (this.selfId === 0 && pet.ownerId === 1))
    ) {
      return true
    }
    return false
  }

  private isOwnMercUnit(u: ClientUnit): boolean {
    return u.unitType === 'monster' && !u.dead && this.isOwnMercUnitId(u.id)
  }

  private isOwnPetUnitId(unitId: number): boolean {
    if (unitId === 0) return false
    const pet = this._pets.get(unitId)
    if (
      pet &&
      !pet.isDead &&
      (pet.ownerId === this.selfId || (this.selfId === 0 && pet.ownerId === 1))
    ) {
      return true
    }
    return false
  }

  /**
   * Resolves a known monster `classId` (`hcIdx`) from the local mercenary / roster pet table
   * (`0x81 AssignMerc` / `g_pRosterPetList`) when a monster unit is created or referenced by ID
   * before `0xAC AssignNPC` arrives.
   */
  private resolveKnownMonsterClassId(id: number): number {
    if (id === 0) return 0
    if (this._merc && this._merc.mercId === id && this._merc.classId > 0) {
      return this._merc.classId
    }
    const pet = this._pets.get(id)
    if (pet && pet.classId > 0) {
      return pet.classId
    }
    return 0
  }

  private removeNonSelfUnit(u: ClientUnit): void {
    if (this.isSelfUnit(u)) return
    const removedMonsterClassId = u.unitType === 'monster' ? u.classId : undefined
    if (u.unitType === 'item') {
      this._containers.removeGroundItemById(u.id)
    } else if (u.unitType === 'player') {
      this._containers.removePlayerEquipment(u.id)
      this._playerPathUnits.delete(u.id)
      this._setBonusStatesByPlayerId.delete(u.id)
    } else if (u.unitType === 'monster') {
      if (u.id !== 0 && this._npcInteraction.unitType !== 2 && this._npcInteraction.npcId === u.id) {
        this.npcMotion.setNpcInteractionLock(u.id, false)
        this._containers.clearShop()
        this._pendingWantsInteractUnitIds.delete(u.id)
        this._npcInteraction = {
          ...this._npcInteraction,
          npcId: null,
          infoNpcId: null,
          unitType: undefined,
          window: 'none',
          activeWindow: 'none',
          npcInfoRaw: undefined,
          npcTalkRaw: undefined,
          messages: undefined,
          allMessages: undefined,
          hadWantsInteract: undefined,
        }
      }
      if (this._merc && this._merc.mercId === u.id) {
        for (const st of u.stats.entries()) {
          this._merc.stats.set(st.statId, st.value)
          if (st.statId === 13) {
            this._merc.exp = st.value
          }
        }
      } else if (this._pendingMercStats.has(u.id)) {
        const pendingMap = this._pendingMercStats.get(u.id)!
        for (const st of u.stats.entries()) {
          pendingMap.set(st.statId, st.value)
        }
      }
      this._monsters.delete(u.id)
      this.npcMotion.removeMonster(u.id)
      if (u.id >= 900000) {
        this._pets.delete(u.id)
      }
    } else if (u.unitType === 'object') {
      this.clearObjectCollisionFootprint(u.key)
      this.clearObjectNpcInteraction(u.id)
      if (u.classId === 267 && this._npcInteraction.stashOpen) {
        this._npcInteraction = { ...this._npcInteraction, stashOpen: false }
      }
    }
    u.queuedPackets.length = 0
    this._units.delete(u.key)
    this._portals.delete(u.id)
    if (removedMonsterClassId !== undefined && isTownNpcHcIdx(removedMonsterClassId)) {
      this.reconcileNpcPlaceholderObjects(removedMonsterClassId)
    }
  }

  /**
   * Prunes non-self world units, revealed rooms, ground items, and blocked sub-tiles
   * when transitioning from an active area (`this.areaId !== 0`) via `LoadAct` (`0x03`).
   */
  pruneNonSelfUnitsOnAreaTransition(): void {
    this._revealedRooms.clear()
    this._revealedRoomSeeds.clear()
    this._revealedAreaIdsCache = null
    this._portals.clear()
    this._blockedSubTiles.clear()
    this._missileBlockedSubTiles.clear()
    this._unblockedSubTiles.clear()
    this._dynamicSubTileCollisionBits.clear()
    this._objectCollisionFootprints.clear()
    this._objectMissileCollisionFootprints.clear()
    this._objectUnblockedFootprints.clear()
    this._collisionRevision++
    this._containers.clearGround()
    for (const u of Array.from(this._units.values())) {
      if (!this.isSelfUnit(u)) {
        this.removeNonSelfUnit(u)
      }
    }
    this._monsters.clear()
    this.npcMotion.clear()
  }

  /**
   * Prunes non-self units (especially dead corpses, monsters, objects, missiles, warps, and ground items)
   * whose sub-tile `(x, y)` lies inside the DRLG room `[tileX * 5, tileX * 5 + subW) × [tileY * 5, tileY * 5 + subH)`
   * (8×8, 12×12, 16×16, etc. floor-tiles) hidden by `RoomHide` (`0x08`) and is no longer
   * covered by any still-revealed room.
   */
  private pruneUnitsInHiddenRoom(
    tileX: number,
    tileY: number,
    subW = 40,
    subH = 40,
  ): void {
    const minSubX = tileX * 5
    const minSubY = tileY * 5
    const maxSubX = minSubX + Math.max(40, subW)
    const maxSubY = minSubY + Math.max(40, subH)
    for (const u of Array.from(this._units.values())) {
      if (this.isSelfUnit(u) || this.isOwnMercUnit(u)) continue
      if (u.x === 0 && u.y === 0) continue
      if (u.x >= minSubX && u.x < maxSubX && u.y >= minSubY && u.y < maxSubY) {
        if (this.resolveAreaFromRevealedRooms(u.x, u.y) === 0) {
          this.removeNonSelfUnit(u)
        }
      }
    }
    for (const item of Array.from(this._containers.ground.values())) {
      if (item.x === 0 && item.y === 0) continue
      if (item.x >= minSubX && item.x < maxSubX && item.y >= minSubY && item.y < maxSubY) {
        if (this.resolveAreaFromRevealedRooms(item.x, item.y) === 0) {
          this._containers.removeGroundItemById(item.id)
          this._units.delete(makeUnitKey('item', item.id))
        }
      }
    }
  }

  /**
   * Prunes stale corpses, far-away transient missiles, ground items, and far-away non-self units
   * left behind in unrevealed rooms when walking/teleporting across area boundaries.
   * Units and items in still-revealed rooms (`unitRoomArea > 0`) within `maxDistanceSubTiles`
   * are preserved across area borders for seamless multi-level rendering.
   */
  pruneStaleUnitsOutsideArea(selfX: number, selfY: number, maxDistanceSubTiles = 180): number {
    let pruned = 0
    for (const u of Array.from(this._units.values())) {
      if (this.isSelfUnit(u) || this.isOwnMercUnit(u)) continue
      const dist = Math.hypot(u.x - selfX, u.y - selfY)
      // Dead monsters only: a player body (dead UNIT_PLAYER, Issue #922) lives on the server until picked up, and the
      // server does not re-send it (0x59 / 0x0D / 0x74) while its room stays active for this client.
      const isDeadMonster =
        u.unitType === 'monster' && (u.dead || u.mode === 0 || u.mode === 12 || u.lifePct <= 0)
      const unitRoomArea =
        this._revealedRooms.size > 0 ? this.resolveAreaFromRevealedRooms(u.x, u.y) : 0
      const unrevealedFar =
        this._revealedRooms.size > 0 &&
        unitRoomArea === 0 &&
        dist > 60 &&
        u.unitType !== 'tile'
      if (
        u.unitType === 'missile' ||
        dist > maxDistanceSubTiles ||
        unrevealedFar ||
        (isDeadMonster && dist > 80)
      ) {
        this.removeNonSelfUnit(u)
        pruned += 1
      }
    }
    for (const item of Array.from(this._containers.ground.values())) {
      const dist = Math.hypot(item.x - selfX, item.y - selfY)
      const itemRoomArea =
        this._revealedRooms.size > 0 ? this.resolveAreaFromRevealedRooms(item.x, item.y) : 0
      const unrevealedFar =
        this._revealedRooms.size > 0 && itemRoomArea === 0 && dist > 60
      if (dist > maxDistanceSubTiles || unrevealedFar) {
        this._containers.removeGroundItemById(item.id)
        this._units.delete(makeUnitKey('item', item.id))
        pruned += 1
      }
    }
    return pruned
  }

  get waypoints(): ReadonlySet<number> {
    return this._waypoints
  }

  /** Waypoint object unit id from the last `0x63 WaypointMenu`, required by `0x49 WaypointGo`. */
  get waypointUnitId(): number | null {
    return this._waypointUnitId
  }

  get lastWaypointUnitId(): number | null {
    return this._waypointUnitId
  }

  get waypointMenuSeq(): number {
    return this._waypointMenuSeq
  }

  get waypointOpen(): boolean {
    return this._waypointOpen
  }

  clearWaypointInteraction(): void {
    this._waypointOpen = false
    this._waypointUnitId = null
  }

  get quests(): Uint16Array {
    return this._quests
  }

  get hasQuestInfo(): boolean {
    return this._hasQuestInfo
  }

  get gameQuestLog(): Uint16Array {
    return this._gameQuestLog
  }

  get questItemState(): Uint16Array {
    return this._questItemState
  }

  get questHistory(): Uint8Array {
    return this._questHistory
  }

  get gameQuestAvailability(): Uint8Array {
    return this._gameQuestAvailability
  }

  get hasGameQuestAvailability(): boolean {
    return this._hasGameQuestAvailability
  }

  canGoToAct(act: number): boolean {
    return this._canGoToAct.has(act) || this._canGoToAct.has(act + 1)
  }

  get canGoToActFlags(): ReadonlySet<number> {
    return this._canGoToAct
  }

  get questStatus(): {
    readonly questId: number
    readonly alertFlags: number
    readonly filterStatus: number
    readonly extra: number
  } | null {
    return this._questStatus
  }

  get specialQuestEvent(): number {
    return this._specialQuestEvent
  }

  get gameQuests(): Uint16Array {
    return this._gameQuests
  }

  get questLog(): QuestLogState {
    return this._questLog
  }

  get questStatusBytes(): Uint8Array {
    return this._questLog.statusBytes
  }

  get denMonstersRemaining(): number {
    return this._questLog.den
  }

  get questBarbsRemaining(): number {
    return this._questLog.barbs
  }

  get questTombOffset(): number {
    return this._questLog.tombOffset
  }

  get party(): ReadonlyMap<number, PartyMemberState> {
    return this._party
  }

  get detachedParty(): ReadonlyMap<number, PartyMemberState> {
    return this._detachedParty
  }

  get corpses(): ReadonlyMap<number, number> {
    return this._corpses
  }

  /** Test any bitmask against the raw 32-bit `S2C 0x01` arena flags (`D2Client.dll [0x6fb9264c]`). */
  isArenaFlagSet(mask: number): boolean {
    return ((this.arenaFlags & mask) >>> 0) !== 0
  }

  get gameFlagsInitUiSeq(): number {
    return this._gameFlagsInitUiSeq
  }

  get gameLogonSuccessCount(): number {
    return this._gameLogonSuccessCount
  }

  get serverConnected(): boolean {
    return this._serverConnected
  }

  get compressionMode(): number | null {
    return this._compressionMode
  }

  get unloading(): boolean {
    return this._unloading
  }

  get unloadStartedAtMs(): number | null {
    return this._unloadStartedAtMs
  }

  /**
   * True when an act unload initiated by `S2C 0x05 UnloadDone` has been pending strictly longer than
   * `ACT_UNLOAD_TIMEOUT_MS_113C` (`0x2BF20` = 180,000 ms, `D2Client.dll 0x6faf361d..0x6faf3633`: `cmp eax, 0x2bf20; jbe`).
   */
  isActUnloadTimedOut(nowMs?: number): boolean {
    if (
      !this._unloading ||
      this._unloadStartedAtMs === null ||
      !Number.isFinite(this._unloadStartedAtMs)
    ) {
      return false
    }
    const tNow = (this as unknown as ClientWorldInternal).resolveEventNowMs(nowMs)
    return tNow - this._unloadStartedAtMs > ACT_UNLOAD_TIMEOUT_MS_113C
  }

  get loadDoneSeq(): number {
    return this._loadDoneSeq
  }

  get lastLogoutReason(): number | null {
    return this._lastLogoutReason
  }

  get lastLogoutErrorCode(): number | null {
    return this._lastLogoutErrorCode
  }

  /** Local player portal discovery bitmask (`pPlayerData+0x2C`, `S2C 0x5F` / `D2Common.#10073` & `#10187`). */
  get portalFlags(): number {
    return this._self.portalFlags
  }

  /** Whether `levelId`'s `D2Common.#10805` portal bit is set in `pPlayerData+0x2C`. */
  hasPortalFlagForLevel(levelId: number): boolean {
    const bit = getPortalLevelBit113c(levelId)
    return bit !== 0 && (this._self.portalFlags & bit) !== 0
  }

  get trade(): Readonly<TradeSessionState> {
    return this._trade
  }

  /**
   * `D2Client.dll 0x6FB09830..0x6FB09899`: polls the 30-second (`0x7530` ms) timeout while
   * `gTradeState ([0x6FBCC2CC]) === 7` awaits server `S2C 0x77 0x0C` ack.
   * When expired, clears trade state/items/gold (`0x6FB09740(0)`) and returns `true` so the caller
   * emits `C2S 0x69 LeaveGame` (`0x6FAC4660`).
   */
  pollTradeCancelTimeout113c(nowMs: number = Date.now()): boolean {
    if (this._trade.tradeState !== 7) return false
    const startedAt = this._trade.cancelStartedAtMs
    if (startedAt === undefined) return false
    if (nowMs - startedAt <= 0x7530) return false
    this._trade.tradeState = 0
    this._trade.pendingModal = null
    this._trade.active = false
    this._trade.panelOpen = false
    this._trade.acceptDisabled = false
    this._trade.selfAccepted = false
    this._trade.partnerAccepted = false
    this._trade.partnerGold = 0
    this._trade.selfGold = 0
    this._trade.cancelPending = false
    this._trade.cancelStartedAtMs = undefined
    this._trade.lastCloseResult = 0
    if (this._inventoryMode === 0x0a || this._inventoryMode === 0x0b) {
      this._inventoryMode = 0
    }
    this._containers.clearTrade()
    return true
  }

  get chatLog(): readonly ChatLogEntry[] {
    return this._chatLog
  }

  get messageLog(): readonly ChatLogEntry[] {
    return this._chatLog
  }

  get messageLogEntries(): readonly ChatLogEntry[] {
    return this._chatLog
  }

  get activeChatStream(): readonly ChatLogEntry[] {
    return this._activeChatStream
  }

  get activeChatOverlayEntries(): readonly ChatLogEntry[] {
    return this._activeChatStream
  }

  get lang(): 'CHI' | 'ENG' {
    return this._lang ?? getTblLang()
  }

  set lang(value: 'CHI' | 'ENG') {
    this._lang = value
  }

  get lastWhisperTarget(): string | null {
    return this._lastWhisperTarget ?? this._lastOutgoingWhisperTarget
  }

  set lastWhisperTarget(target: string | null) {
    const normalized = target ? extractBncsReplyTarget113c(target) : ''
    this._lastWhisperTarget = normalized || null
    if (!normalized) {
      this._lastOutgoingWhisperTarget = null
    }
  }

  get lastIncomingWhisperTarget(): string | null {
    return this._lastWhisperTarget
  }

  get lastOutgoingWhisperTarget(): string | null {
    return this._lastOutgoingWhisperTarget
  }

  recordIncomingWhisperTarget(target: string | null | undefined): void {
    const normalized = target ? extractBncsReplyTarget113c(target) : ''
    if (normalized) {
      this._lastWhisperTarget = normalized
    }
  }

  recordOutgoingWhisperTarget(target: string | null | undefined): void {
    const normalized = target ? extractBncsReplyTarget113c(target) : ''
    if (normalized) {
      this._lastOutgoingWhisperTarget = normalized
    }
  }

  expireChatAndOverhead(nowMs?: number): void {
    expireChatAndOverheadImpl.call(this as unknown as ClientWorldInternal, nowMs)
  }

  getActiveChatOverlayEntries(nowMs?: number): readonly ChatLogEntry[] {
    this.expireChatAndOverhead(nowMs)
    return this._activeChatStream
  }

  clearActiveChatOverlay(): void {
    this._activeChatStream.length = 0
  }

  clearActiveScreenMessages(): void {
    this.clearActiveChatOverlay()
  }

  clearMessageLog(): void {
    this._chatLog.length = 0
    this._activeChatStream.length = 0
  }

  addLocalSystemMessage(text: string, color = 4, nowMs?: number, silent = false): ChatLogEntry {
    return addLocalSystemMessageImpl.call(this as unknown as ClientWorldInternal, text, color, nowMs, silent)
  }

  addSystemChatMessage(text: string, color = 4, nowMs?: number): ChatLogEntry {
    return this.addLocalSystemMessage(text, color, nowMs)
  }

  emitQuestQolHint(text: string, nowMs?: number): boolean {
    if (!text) return false
    const tNow = (this as unknown as ClientWorldInternal).resolveEventNowMs(nowMs)
    const prev = this._lastQuestQolHint
    if (prev && prev.text === text && tNow >= prev.atMs && tNow - prev.atMs < 3000) {
      return false
    }
    this._lastQuestQolHint = { text, atMs: tNow }
    // Client-only QoL hint overlay (not a v1.13c 0x6FB2D950 chat message): suppress cursor_switch sound 6.
    this.addLocalSystemMessage(text, 1, tNow, true)
    return true
  }

  setPlayerSquelched(unitId: number, squelched: boolean): void {
    setPlayerSquelchedImpl.call(this as unknown as ClientWorldInternal, unitId, squelched)
  }

  togglePlayerSquelched(unitId: number): boolean {
    const next = !this.isPlayerSquelched(unitId, this._party.get(unitId)?.charName)
    this.setPlayerSquelched(unitId, next)
    return next
  }

  setPlayerIgnored(unitId: number, ignored: boolean): void {
    setPlayerIgnoredImpl.call(this as unknown as ClientWorldInternal, unitId, ignored)
  }

  togglePlayerIgnored(unitId: number): boolean {
    const next = !this.isPlayerIgnored(unitId, this._party.get(unitId)?.charName)
    this.setPlayerIgnored(unitId, next)
    return next
  }

  isPlayerSquelched(unitIdOrName?: number | string, charName?: string): boolean {
    return isPlayerSquelchedImpl.call(this as unknown as ClientWorldInternal, unitIdOrName, charName)
  }

  isPlayerIgnored(unitIdOrName?: number | string, charName?: string): boolean {
    return isPlayerIgnoredImpl.call(this as unknown as ClientWorldInternal, unitIdOrName, charName)
  }

  get portals(): ReadonlyMap<number, PortalState> {
    return this._portals
  }

  stepUnitTurns(dtMs = 40): void {
    if (!Number.isFinite(dtMs)) {
      throw new RangeError(`dtMs must be a finite number, got ${String(dtMs)}`)
    }
    for (const unit of this._units.values()) {
      if (unit.dead) continue
      unit.advanceTurn(dtMs)
    }
  }

  private triggerMissileImpact(
    missile: ClientUnit,
    hitX: number,
    hitY: number,
    isWallHit: boolean,
    hitUnit?: ClientUnit,
  ): boolean {
    return triggerMissileImpactImpl.call(
      this as unknown as ClientWorldInternal,
      missile,
      hitX,
      hitY,
      isWallHit,
      hitUnit,
    )
  }

  private isFriendlyOrNonHostileMonster(m: ClientUnit, ignoreDead = false): boolean {
    return isFriendlyOrNonHostileMonsterImpl.call(this as unknown as ClientWorldInternal, m, ignoreDead)
  }

  private syncPlayerTownModes(): void {
    syncPlayerTownModesImpl.call(this as unknown as ClientWorldInternal)
  }

  private stepMissileUnit(unit: ClientUnit): void {
    stepMissileUnitImpl.call(this as unknown as ClientWorldInternal, unit)
  }

  expireCastStates(nowMs?: number, dtMs = 0): void {
    expireCastStatesImpl.call(this as unknown as ClientWorldInternal, nowMs, dtMs)
  }

  tick(dtMs = 40, nowMs?: number): void {
    tickWorldImpl.call(this as unknown as ClientWorldInternal, dtMs, nowMs)
  }

  tickWorld(dtMs = 40, nowMs?: number): void {
    tickWorldImpl.call(this as unknown as ClientWorldInternal, dtMs, nowMs)
  }

  private stepDiscreteSimulationTick(_tickDtMs = 40, nowMs?: number): void {
    stepDiscreteSimulationTickImpl.call(this as unknown as ClientWorldInternal, _tickDtMs, nowMs)
  }

  listUnits(): ClientUnit[] {
    return Array.from(this._units.values())
  }

  getUnit(unitType: UnitType, id: number): ClientUnit | undefined {
    return this._units.get(makeUnitKey(unitType, id))
  }

  getUnitsByType(unitType: UnitType): ClientUnit[] {
    const typeName = unitTypeFromId(unitType)
    const out: ClientUnit[] = []
    for (const u of this._units.values()) {
      if (u.unitType === typeName) {
        out.push(u)
      }
    }
    return out
  }

  /**
   * Returns true if there is an active (non-dead, non-corpse) dynamic monster/NPC with the given hcIdx.
   */
  hasActiveMonsterNpc(hcIdx: number): boolean {
    for (const m of this._monsters.values()) {
      if (m.classId === hcIdx && !m.dead && m.mode !== 12) {
        return true
      }
    }
    return false
  }

  /**
   * Reconciles visibility of static object placeholders (e.g. Objects.txt ID 121/122 for Jerhyn)
   * corresponding to the given dynamic NPC hcIdx (#900).
   */
  reconcileNpcPlaceholderObjects(hcIdx: number): void {
    const hasNpc = this.hasActiveMonsterNpc(hcIdx)
    for (const u of this._units.values()) {
      if (u.unitType === 'object') {
        const placeholderHcIdx = getNpcPlaceholderHcIdx(u.classId)
        if (placeholderHcIdx === hcIdx) {
          if (u.hidden !== hasNpc) {
            u.hidden = hasNpc
            this.updateObjectCollisionFootprint(u)
          }
        }
      }
    }
  }

  private reconcileOwnMercOwnerAndPosition(selfX: number, selfY: number): void {
    if (this.selfId !== 0) {
      if (this._merc && this._merc.ownerId === 0) {
        this._merc.ownerId = this.selfId
      }
      for (const pet of this._pets.values()) {
        if (pet.ownerId === 0) {
          ;(pet as { ownerId: number }).ownerId = this.selfId
        }
      }
    }
    if (selfX === 0 && selfY === 0) return
    const mercId = this._merc?.mercId || this._self.mercId || 0
    if (mercId <= 0 || this._merc?.isDead) return
    const mercUnit = this._units.get(makeUnitKey('monster', mercId))
    if (!mercUnit || mercUnit.dead || mercUnit.mode === 0 || mercUnit.mode === 12) return
    if (
      (mercUnit.x === 0 && mercUnit.y === 0) ||
      Math.hypot(mercUnit.x - selfX, mercUnit.y - selfY) > 60
    ) {
      mercUnit.x = selfX
      mercUnit.y = selfY
      mercUnit.targetX = selfX
      mercUnit.targetY = selfY
      this._monsters.set(mercUnit.id, mercUnit)
      if (!this.npcMotion.getUnit(mercUnit.id)) {
        if (mercUnit.classId > 0) {
          this.npcMotion.spawnMonster({
            unitId: mercUnit.id,
            classId: mercUnit.classId,
            x: selfX,
            y: selfY,
            mode: mercUnit.mode,
            direction: mercUnit.direction,
            lifePct: mercUnit.lifePct,
            isDead: false,
            ...(mercUnit.velocityPercent !== undefined ? { stat67: mercUnit.velocityPercent } : {}),
          })
        }
      } else {
        this.npcMotion.reassignMonster(mercUnit.id, selfX, selfY)
      }
    }
  }

  private ensureUnit(unitType: UnitType, id: number): ClientUnit {
    const key = makeUnitKey(unitType, id)
    let unit = this._units.get(key)
    const typeName = unitTypeFromId(unitType)
    const knownMonsterClassId = typeName === 'monster' ? this.resolveKnownMonsterClassId(id) : 0
    if (!unit) {
      const isOwnMercOrPet =
        typeName === 'monster' && (this.isOwnMercUnitId(id) || this.isOwnPetUnitId(id))
      const initX = isOwnMercOrPet && (this._self.x !== 0 || this._self.y !== 0) ? this._self.x : 0
      const initY = isOwnMercOrPet && (this._self.x !== 0 || this._self.y !== 0) ? this._self.y : 0
      unit = new ClientUnit({
        unitType: typeName,
        id,
        classId: knownMonsterClassId,
        x: initX,
        y: initY,
        ...(typeName === 'player' ? { mode: isTownLevel(this.areaId) ? 5 : 1 } : {}),
      })
      if (typeName === 'monster') {
        const pet = this._pets.get(id)
        if (pet) {
          unit.ownerType = 'player'
          unit.ownerId = pet.ownerId || this.selfId
        }
        const pendingMercStats = this._pendingMercStats.get(id)
        if (pendingMercStats) {
          for (const [statId, val] of pendingMercStats) {
            unit.stats.set(statId, val)
          }
        }
        if (this._merc && this._merc.mercId === id) {
          for (const [statId, val] of this._merc.stats) {
            unit.stats.set(statId, val)
          }
          if (this._merc.exp !== undefined && !unit.stats.has(13)) {
            unit.stats.set(13, this._merc.exp)
          }
        }
      }
      this._units.set(key, unit)
      if (typeName === 'monster' && isOwnMercOrPet && knownMonsterClassId > 0) {
        this._monsters.set(id, unit)
        if (!this.npcMotion.getUnit(id) && (initX !== 0 || initY !== 0)) {
          this.npcMotion.spawnMonster({
            unitId: id,
            classId: knownMonsterClassId,
            x: initX,
            y: initY,
            mode: unit.mode,
            direction: unit.direction,
            lifePct: unit.lifePct,
            isDead: unit.dead,
          })
        }
      }
    } else if (typeName === 'monster') {
      if (unit.classId === 0 && knownMonsterClassId > 0) {
        unit.classId = knownMonsterClassId
      }
      if (this._merc && this._merc.mercId === id) {
        for (const [statId, val] of this._merc.stats) {
          if (!unit.stats.has(statId)) {
            unit.stats.set(statId, val)
          }
        }
      }
    }
    return unit
  }

  /**
   * Resolves a world unit for generic unit-targeted events (`UnitMode`, `StateSet`, `StateEnd`, etc.).
   * - Container-owned items (`!this._containers.ground.has(id)`) reside exclusively in `this._containers`
   *   and must never be instantiated as phantom world units at `(0, 0)` in `this._units`.
   * - Unknown monsters (`!this._units.has('monster:' + id)`) must NEVER be fabricated with `classId = 0`
   *   (`skeleton1`) per 1.13c `D2Client.dll` (`D2CLIENT_FindServerSideUnit` `0x6FB54E20` -> `NULL` drops
   *   non-spawn monster S2C packets), except when the monster ID belongs to the local player's active
   *   mercenary or summoned pet whose `hcIdx > 0` was already registered via `0x81` / `0x7A`.
   */
  private ensureWorldOrGroundUnit(unitType: UnitType, id: number): ClientUnit | undefined {
    const typeName = unitTypeFromId(unitType)
    if (typeName === 'item' && !this._containers.ground.has(id)) {
      return this.getUnit(unitType, id)
    }
    if (typeName === 'monster') {
      const existing = this.getUnit(unitType, id)
      if (existing) return existing
      if (
        (this.isOwnMercUnitId(id) || this.isOwnPetUnitId(id)) &&
        this.resolveKnownMonsterClassId(id) > 0
      ) {
        return this.ensureUnit(unitType, id)
      }
      return undefined
    }
    return this.ensureUnit(unitType, id)
  }

  applyEvent(ev: ServerEvent | Record<string, any>, nowMs?: number): void {
    this.apply(ev as ServerEvent, nowMs)
  }

  applyServerEvent(ev: ServerEvent | Record<string, any>, nowMs?: number): void {
    this.apply(ev as ServerEvent, nowMs)
  }

  apply(rawEv: ServerEvent | Record<string, any>, nowMs?: number): void {
    applyWorldEventImpl.call(this as unknown as ClientWorldInternal, rawEv, nowMs)
  }

  private applyUnitModeImmediate(
    unit: ClientUnit,
    ev: Extract<ServerEvent, { readonly type: 'UnitMode' }>,
    nowMs?: number,
  ): void {
    applyUnitModeImmediateImpl.call(this as unknown as ClientWorldInternal, unit, ev, nowMs)
  }

  /**
   * Enqueues a unit-scoped S2C packet (`0x0C..0x10`, `0x4C..0x4D`, `0x67..0x6D`) onto `unit.queuedPackets`
   * (`unit+0xD8`) per `D2Client.dll 0x6FB5CE20 -> 0x6FB5BC60 / 0x6FB5BC40 -> 0x6FB59600 -> 0x6FB5C630` (#1708).
   * If the target unit does not exist in `g_pClientUnitTable`, the packet is dropped and `false` is returned.
   */
  enqueueUnitPacket113c(unitType: UnitType, unitId: number, ev: QueuedUnitPacket113c): boolean {
    const unit = this.getUnit(unitType, unitId)
    if (!unit) return false
    unit.queuedPackets.push(ev)
    return true
  }

  reset(): void {
    this.act = 0
    this.mapSeed = 0
    this.objectSeed = 0
    this.difficulty = 0
    this.hardcore = false
    this.clientExpansion = true
    this.expansion = true
    this.gameType = undefined
    this.ladder = false
    this.arenaFlags = 0
    this.areaId = 0
    this.loading = true
    this.selfId = 0
    this.frameCount = 0
    this.lastRttMs = null
    this._isSelfDead = false
    this._drainingQueuedUnitPacket = false
    this._self.reset()
    this._merc = null
    this._deadMercNameId = DEAD_MERC_NAME_ID_NONE
    this._deadMercReviveCost = 0
    this._mercHireList.length = 0
    this._dynamicRunewordRecords.clear()
    this._dynamicRunewordCount = 0
    this._pendingMercStats.clear()
    this._pets.clear()
    this._units.clear()
    this._monsters.clear()
    this._playerPathUnits.clear()
    this._setBonusStatesByPlayerId.clear()
    this.npcMotion.clear()
    this._containers.clear()
    this._revealedRooms.clear()
    this._revealedRoomSeeds.clear()
    this._revealedAreaIdsCache = null
    this._waypoints.clear()
    this._waypointUnitId = null
    this._waypointMenuSeq = 0
    this._waypointOpen = false
    this._quests = new Uint16Array(48)
    this._hasQuestInfo = false
    this._gameQuestLog = new Uint16Array(48)
    this._questItemState = new Uint16Array(7)
    this._questHistory = new Uint8Array(41)
    this._gameQuestAvailability = new Uint8Array(37)
    this._hasGameQuestAvailability = false
    this._questStatus = null
    this._specialQuestEvent = 0
    this._gameQuests = new Uint16Array(48)
    this._questLog.reset()
    this._monsterPreloadRequests.length = 0
    this._hasPlayerQuests = false
    this._party.clear()
    this._detachedParty.clear()
    this._playerRelations.clear()
    this._corpses.clear()
    this._controlledUnit = null
    this._controlledUnitClassId = 0
    this._rosterSortSeq = 0
    this._petHostilityRefreshSeq = 0
    this._hasLoadedAct = false
    // Keep `_gameFlagsInitUiSeq` monotonic across `ClientWorld.reset()` so Game 2's S2C 0x01
    // always advances past `HudModel.lastConsumedGameFlagsInitUiSeq` and runs `HudManager.resetForInitUi()`.
    this._gameLogonSuccessCount = 0
    this._serverConnected = false
    this._compressionMode = null
    this._unloading = false
    this._unloadStartedAtMs = null
    this._loadDoneSeq = 0
    this._lastLogoutReason = null
    this._lastLogoutErrorCode = null
    this._environmentState = null
    this._environmentOverrideSeq = 0
    this._saveChunkBuf = null
    this._saveChunkOffset = 0
    this._saveChunkTotalSize = 0
    this._lastCompletedSave = null
    this._lastCompletedSaveValidD2s = false
    this._completedSaveSeq = 0
    this._trade.active = false
    this._trade.lastAction = 0
    this._trade.tradeState = 0
    this._trade.panelOpen = false
    this._trade.lastCloseResult = null
    this._trade.pendingModal = null
    this._trade.partnerId = undefined
    this._trade.partnerName = undefined
    this._trade.partnerGold = 0
    this._trade.selfGold = 0
    this._trade.selfAccepted = false
    this._trade.partnerAccepted = false
    this._trade.acceptDisabled = false
    this._trade.cancelPending = false
    this._trade.cancelStartedAtMs = undefined
    this._npcMessageList = null
    this._standaloneObjectBanner = null
    this._standaloneObjectBannerSeq = 0
    this._objectSpeechDialog = null
    this._objectSpeechDialogSeq = 0
    this._pre0x28WantsInteractUnitId = null
    this._itemAcceptState = 0
    this._itemAcceptTargetUnitId = 0
    this._inventoryMode = 0
    this._tradeIncomingBlocked = false
    this._pendingTradeOpenUiIds = null
    this._pendingTradeUiConflictPolicy = null
    this._pendingTradeSpeechOpen = false
    this._pendingTradeUiEffects = null
    this._pendingTradeReplies.length = 0
    this._pendingQuestOpenUiIds = null
    this._pendingQuestUiConflictPolicy = null
    this._pendingQuest50Effects = null
    this._pendingQuest5DEffects = null
    this._npcInteraction = { npcId: null, window: 'none', activeWindow: 'none', stashOpen: false, cubeOpen: false }
    this._awaitingArtisanConfirmNpcId = null
    this._pendingQuestObjectInteract = null
    this._pendingMeleeAttack = null
    this._lastQuestQolHint = null
    // D2Client.dll 0x6faf6a30: reset NPC welcome-back / intro-played flags and per-game room/sound/request state.
    this._npcTalkFlagsByAct.clear()
    this._npcIntroPlayedIds.clear()
    this._lastRoomChangeAreaId = 0
    this._wasPlayerInTown = false
    this._roomLosDrawFlag = false
    this._npcWelcomeBackFlags.clear()
    this._npcWelcomeBackConsumedIds.clear()
    this._npcGreetingConsumedIds.clear()
    this._pendingEntityUpdateRequests.length = 0
    this._pendingSkillFallback0x6FAC9030 = null
    this._lastCombatSoundTick = -100
    this._pendingCloseCancelablePanels = false
    this._closeCancelablePanelsSeq = 0
    this._equipmentRecalcSeq = 0
    this._remoteEquipmentRecalcSeq = 0
    this._levelItemSkillRefreshSeq = 0
    this._waitingForSkillUpdate = false
    this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
    this._pendingCursorItemAssign = null
    this._warpFadeUntilMs = 0
    this._lastSelfDriftCheck = null
    this._npcInfoByUnitId.clear()
    this._pendingWantsInteractUnitIds.clear()
    this._lastNpcTransaction = null
    this._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
    this._npcShopCooldownUntilMs = 0
    this._npcShopLastSendMs = 0
    this._npcShopLastAbortMs = 0
    this._npcShopAbortCount = 0
    this._npcShopRefreshSeq = 0
    this._npcTxnWaitActive = false
    this._npcTxnHardTimeoutMs = 0
    this._nihlathakIdlePlayed = false
    this._nihlathakIdleArmed = false
    this._nihlathakIdleDeadlineMs = 0
    this._s2cReplayShopOpen = false
    this._chatLog.length = 0
    this._activeChatStream.length = 0
    ;(this as { _lastChatNotifyFrame?: number })._lastChatNotifyFrame = -1
    this._nextChatEntryId = 1
    this._lastWhisperTarget = null
    this._lastOutgoingWhisperTarget = null
    this._squelchedPlayerIds.clear()
    this._ignoredPlayerIds.clear()
    this._squelchedPlayerNames.clear()
    this._ignoredPlayerNames.clear()
    this._portals.clear()
    this._nextMissileId = 0x70000000
    this._nextOverlayId = 1
    this._lastLocalCastSkillId = -1
    this._lastLocalCastAtMs = -1000
    this._simTimeMs = 0
    this._timeMs = 0
    this._tickAccumulatorMs = 0
    this._notedCommands = new WeakSet<object>()
    this._blockedSubTiles.clear()
    this._missileBlockedSubTiles.clear()
    this._unblockedSubTiles.clear()
    this._dynamicSubTileCollisionBits.clear()
    this._objectCollisionFootprints.clear()
    this._objectMissileCollisionFootprints.clear()
    this._objectUnblockedFootprints.clear()
    this._collisionRevision++
    this._pendingBeltPickupItemIds.clear()
    this._pendingGambleIdentifyItemIds.length = 0
    this._pendingGambleBuyCount = 0
    this._worldstoneShakeArmed = false
    this._worldstoneShakeSpawned = false
    const wasShakeSoundActive = this._screenShakeSoundActive
    const shakeUnitId = this._screenShakeSoundUnitId || this.selfId || 1
    this._screenShakeSoundActive = false
    this._screenShakeSoundVol = 0
    this._screenShakeSoundUnitId = 0
    this._soundRequests.length = 0
    if (wasShakeSoundActive) {
      this._soundRequests.push({
        kind: 'unit-sound-stop',
        soundId: 0x1c4,
        unitId: shakeUnitId,
        unit: { unitType: 'player', id: shakeUnitId, isLocalPlayer: true },
        local: true,
      })
    }
    // Missile ids restart at 0x70000000: stop every running travel sound now so a reused id cannot keep it (#991).
    for (const entityId of this._soundMissileIds) {
      this._soundRequests.push({ kind: 'missile-destroy', entityId })
    }
    this._soundMissileIds.clear()
    for (const objectId of this._soundLoopObjectIds) {
      this._soundRequests.push({
        kind: 'unit-loop-stop',
        unit: { unitType: 'object', id: objectId },
      })
    }
    this._soundLoopObjectIds.clear()
    this._deadSoundUnitIds.clear()
    this._speechPendingCount = 0
    this._clockMs = null
    this._clockExplicit = false
    this._questFxSeed = { lo: 1, hi: LIGHT_SEED_HI }
    this._screenShake = {
      active: false,
      startMs: 0,
      rampUpMs: 0,
      sustainMs: 0,
      rampDownMs: 0,
      amplitude: 0,
      offsetX: 0,
      offsetY: 0,
    }
  }

  executeCharsiImbue(
    itemId?: number,
    _npcId?: number,
    options?: CharsiImbueOptions,
  ): ItemData | null {
    return executeCharsiImbueImpl.call(this as unknown as ClientWorldInternal, itemId, _npcId, options)
  }

  clear(): void {
    this.reset()
  }
}
