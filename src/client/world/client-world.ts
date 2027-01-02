/**
 * Headless ClientWorld Authoritative Server Mirror (`src/client/world/client-world.ts`, Feature F9).
 */

import { type D2Seed, LIGHT_SEED_HI } from '../../common/drlg/light-grid.ts'
import type { CharsiImbueOptions } from '../../common/items/item-bridge.ts'
import type { PathUnit } from '../../common/path/index.ts'
import type { CharacterAnimSpeedParams } from '../../common/units/char-anim-speed.ts'
import type {
  ClientCommand,
  ItemData,
  ItemStat,
  RunewordTableRecord113c,
  ServerEvent,
  UnitRef,
  UnitType,
  UnitTypeName,
} from '../../netproto/index.ts'
import type { WorldSoundRequest } from '../audio/d2gs-play-sound-113c.ts'
import { getTblLang } from '../i18n/lang.ts'
import type { NpcMotion, NpcMotionUnit } from '../motion/npc-motion.ts'
import { type ClientUnit, type ClientUnitOverlay, makeUnitKey, type QueuedUnitPacket113c } from './client-unit.ts'
import {
  createInitialCursorTargetState,
  createInitialNpcInteraction,
  createInitialNpcShopPendingTx,
  createInitialScreenShake,
  createInitialTradeState,
  createTickPhaseBuckets,
  type RevealedRoomRectEntry,
  TrackedStringSet,
} from './host/tracked-string-set.ts'
import type {
  ClientWorldHostContext,
  CursorTargetState,
  LastSelfDriftCheckState,
  NpcInfoCacheEntry,
  NpcShopPendingTxState,
  ObjectCollisionFootprint,
  PendingCursorItemAssignState,
  PendingMeleeAttackState,
  PendingQuestObjectInteractState,
  PendingSkillFallbackState,
  PendingTradeReply,
  PendingTradeUiEffects,
  PlayerFadedCacheEntry,
  PlayerLightCacheEntry,
  QuestStatusState,
  RevealedRoomSeedEntry,
  SelfLocomotionCacheEntry,
  SelfMoveVelCacheEntry,
  SetBonusStatsCacheEntry,
  TickPhaseBuckets,
} from './host/world-host-context.ts'
import { ClientInventoryManager, type ClientItemContainers } from './inventory.ts'
import type { HoradricStaffSpawn } from './quest-fx-horadric-113c.ts'
import { type Quest50SideEffects, type Quest5DSideEffects, QuestLogState } from './quest-log-state.ts'
import { MutableSelfPlayerState, type SelfPlayerState } from './self.ts'
import {
  addLocalSystemMessageImpl,
  expireChatAndOverheadImpl,
  isPlayerIgnoredImpl,
  isPlayerSquelchedImpl,
  setPlayerIgnoredImpl,
  setPlayerSquelchedImpl,
} from './world-chat-social.ts'
import { applyWorldEventImpl, executeCharsiImbueImpl } from './world-event-applier.ts'
import {
  expireCastStatesImpl,
  isFriendlyOrNonHostileMonsterImpl,
  stepDiscreteSimulationTickImpl,
  stepMissileUnitImpl,
  syncPlayerTownModesImpl,
  tickWorldImpl,
} from './world-missile-stepper.ts'
import {
  clearScreenShakeImpl,
  spawnAnyaRescueShowAtAnyaImpl,
  spawnCairnSkyBoltImpl,
  spawnCairnStonesControllerImpl,
  spawnCompellingOrbMistImpl,
  spawnDiabloAppearsControllerImpl,
  spawnHellforgeShowAtForgeImpl,
  spawnHoradricStaffAtOrificeImpl,
  spawnHoradricStaffChildImpl,
  spawnTaintedSunShowAtAltarImpl,
  startScreenShakeImpl,
  triggerMonsterDeathFxImpl,
  triggerMonsterGetHitFxImpl,
  updateScreenShakeImpl,
} from './world-quest-fx.ts'
import {
  attachServerOverlayImpl,
  attachUnitOverlayImpl,
  emitMissileImpactSoundImpl,
  emitMissileSpawnSoundImpl,
  emitMonsterModeSoundImpl,
  emitSkillCastSoundImpl,
  emitSkillKeyframeSoundImpl,
  emitUnitDeathSoundImpl,
  isCrossbowEquippedImpl,
  pushSoundRequestImpl,
  removePaladinAuraStatesAndOverlaysImpl,
  syncSelfRightHandAuraStateImpl,
} from './world-skill-missiles.ts'
import {
  type ChatLogEntry,
  DEAD_MERC_NAME_ID_NONE,
  getPortalLevelBit113c,
  type MercenaryState,
  type MercHireEntry,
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
  UnitMap,
  type WorldEnvironmentState,
} from './world-skill-state-tables.ts'
import * as hostRoster from './host/world-roster-state.ts'
import * as hostNpcTrade from './host/world-npc-trade-state.ts'
import * as hostPlayerStats from './host/world-player-stats-state.ts'
import * as hostCollision from './host/world-collision-host.ts'
import * as hostRooms from './host/world-rooms-host.ts'
import * as hostNpcMotion from './host/world-npc-motion-bridge.ts'
import * as hostLifecycle from './host/world-lifecycle.ts'

export * from './world-skill-state-tables.ts'
export type { ClientWorldContext, MercenaryStatsWorldView } from './world-context.ts'
export { findHostileMeleeTargetMonster113c, resolveRangedAttackMissileKey113c } from './world-skill-missiles.ts'
export type { WorldSoundRequest } from '../audio/d2gs-play-sound-113c.ts'
export { NON_MENU_NPC_CLASS_IDS_113C, NO_TURN_ON_INTERACT_NPC_CLASS_IDS_113C, CAIN_NPC_CLASS_IDS_113C } from './host/tracked-string-set.ts'
export {
  CHAR_ANIM_CLIPS_113C, computeActionFrameTicks, computeAnimFrameIndex, computeDiminishingRate113c,
  computeEffectiveFcr, computeEffectiveFhr, computeEffectiveIas, computeOneShotDurationMs,
  computeOneShotTicks, computeSequenceDurationMs, computeSequenceTicks, computeStepSpeed256,
  getCharAnimClip113c, MORPH_ANIM_CLIPS_113C, resolveArmorSpeed113c, resolveCharacterAnimSpeedParams,
  resolveCharacterStatTotal, resolveEquippedWeaponClass, resolveEquippedWeaponWsm, resolveWeaponWsm,
  STAT_FASTERATTACKRATE, STAT_FASTERBLOCKRATE, STAT_FASTERCASTRATE, STAT_FASTERHITRECOVERY,
  STAT_LIGHTRADIUS, STAT_SKILL_IAS, type CharacterAnimSpeedParams,
} from '../../common/units/char-anim-speed.ts'

const EMPTY_MONSTER_PRELOAD_REQUESTS: readonly number[] = Object.freeze([])

export class ClientWorld implements ClientWorldHostContext {
  act = 0
  mapSeed = 0
  objectSeed = 0
  difficulty: 0 | 1 | 2 = 0
  hardcore = false
  clientExpansion = true
  expansion = true
  gameType: number | undefined = undefined
  ladder = false
  arenaFlags = 0
  viewportWidth = 800
  viewportHeight = 600
  /** @internal */ _areaId = 0
  loading = true
  selfId = 0
  get localPlayerId(): number { return this.selfId }
  get areaId(): number { return this._areaId }
  set areaId(value: number) { hostRooms.setAreaId(this, value) }
  frameCount = 0
  lastRttMs: number | null = null
  skipSelfTurnStep = false
  skipRemoteUnitStep = false
  deferUnitPackets113c = false
  _drainingQueuedUnitPacket = false
  readonly _self = new MutableSelfPlayerState()
  _isSelfDead = false
  readonly _units = new UnitMap()
  readonly _monsters = new Map<number, ClientUnit>()
  /** @internal */ readonly _tickPhaseBuckets: TickPhaseBuckets = createTickPhaseBuckets()
  readonly _containers = new ClientInventoryManager()
  readonly _revealedRooms = new TrackedStringSet()
  /** @internal */ _revealedRoomsIndexRev = -1
  /** @internal */ _revealedRoomsSeedRev = 0
  /** @internal */ _revealedRoomsIndexedSeedRev = -1
  /** @internal */ _hasRevealedTownRoom = false
  /** @internal */ readonly _revealedRoomSpatialBuckets = new Map<number, RevealedRoomRectEntry[]>()
  /** @internal */ readonly _revealedRoomEntries: RevealedRoomRectEntry[] = []
  /** @internal */ readonly _revealedRoomSeeds = new Map<string, RevealedRoomSeedEntry>()
  readonly _waypoints = new Set<number>()
  _waypointUnitId: number | null = null
  _waypointMenuSeq = 0
  _waypointOpen = false
  _quests = new Uint16Array(48)
  _hasQuestInfo = false
  _gameQuestLog = new Uint16Array(48)
  _questItemState = new Uint16Array(7)
  _questHistory = new Uint8Array(41)
  _gameQuestAvailability = new Uint8Array(37)
  _hasGameQuestAvailability = false
  /** @internal */ _questStatus: QuestStatusState | null = null
  _specialQuestEvent = 0
  /** @internal */ readonly _canGoToAct = new Set<number>()
  _gameQuests = new Uint16Array(48)
  readonly _questLog = new QuestLogState()
  _hasPlayerQuests = false
  readonly _party = new Map<number, PartyMemberState>()
  readonly _detachedParty = new Map<number, PartyMemberState>()
  readonly _playerRelations = new Map<number, Map<number, number>>()
  readonly _corpses = new Map<number, number>()
  _controlledUnit: { readonly unitType: UnitTypeName; readonly id: number } | null = null
  _controlledUnitClassId = 0
  _rosterSortSeq = 0
  _petHostilityRefreshSeq = 0
  _hasLoadedAct = false
  _predictedSelfAuraState: number | null = null
  _gameFlagsInitUiSeq = 0
  _gameLogonSuccessCount = 0
  _serverConnected = false
  _compressionMode: number | null = null
  _unloading = false
  _unloadStartedAtMs: number | null = null
  _loadDoneSeq = 0
  _lastLogoutReason: number | null = null
  _lastLogoutErrorCode: number | null = null
  _environmentState: WorldEnvironmentState | null = null
  _environmentOverrideSeq = 0
  _saveChunkBuf: Uint8Array | null = null
  _saveChunkOffset = 0
  _saveChunkTotalSize = 0
  _lastCompletedSave: Uint8Array | null = null
  _lastCompletedSaveValidD2s = false
  _completedSaveSeq = 0
  /** @internal */ readonly _trade: TradeSessionState = createInitialTradeState()
  _npcMessageList: readonly { readonly menu: number; readonly stringId: number }[] | null = null
  _standaloneObjectBanner: StandaloneObjectBannerState | null = null
  _standaloneObjectBannerSeq = 0
  _objectSpeechDialog: ObjectSpeechDialogState | null = null
  _objectSpeechDialogSeq = 0
  _pre0x28WantsInteractUnitId: number | null = null
  _itemAcceptState = 0
  _itemAcceptTargetUnitId = 0
  _inventoryMode = 0
  _tradeIncomingBlocked = false
  _pendingTradeOpenUiIds: readonly number[] | null = null
  _pendingTradeUiConflictPolicy: ((openUiId: number) => number) | null = null
  _pendingTradeSpeechOpen = false
  /** @internal */ _pendingTradeUiEffects: PendingTradeUiEffects | null = null
  /** @internal */ readonly _pendingTradeReplies: PendingTradeReply[] = []
  _pendingQuestOpenUiIds: readonly number[] | null = null
  _pendingQuestUiConflictPolicy: ((openUiId: number) => number) | null = null
  _pendingQuest50Effects: Quest50SideEffects | null = null
  _pendingQuest5DEffects: Quest5DSideEffects | null = null
  _merc: MercenaryState | null = null
  readonly _mercHireList: MercHireEntry[] = []
  readonly _dynamicRunewordRecords = new Map<number, RunewordTableRecord113c>()
  _dynamicRunewordCount = 0
  /** @internal */ readonly _queuedUnitPacketDrainListeners = new Set<(unit: ClientUnit, ev: QueuedUnitPacket113c) => void>()
  readonly _pendingMercStats = new Map<number, Map<number, number>>()
  _deadMercNameId = DEAD_MERC_NAME_ID_NONE
  _deadMercReviveCost = 0
  readonly _pets = new Map<number, RosterPetState>()
  readonly _chatLog: ChatLogEntry[] = []
  readonly _activeChatStream: ChatLogEntry[] = []
  _nextChatEntryId = 1
  /** @internal */ _lastWhisperTarget: string | null = null
  /** @internal */ _lastOutgoingWhisperTarget: string | null = null
  noPickup = false
  /** @internal */ _lang: 'CHI' | 'ENG' | null = null
  readonly _squelchedPlayerIds = new Set<number>()
  readonly _ignoredPlayerIds = new Set<number>()
  readonly _squelchedPlayerNames = new Set<string>()
  readonly _ignoredPlayerNames = new Set<string>()
  readonly _portals = new Map<number, PortalState>()
  /** @internal */ _npcInteraction: NpcInteractionState = createInitialNpcInteraction()
  _awaitingArtisanConfirmNpcId: number | null = null
  /** @internal */ _pendingQuestObjectInteract: PendingQuestObjectInteractState | null = null
  _lastQuestQolHint: { readonly text: string; readonly atMs: number } | null = null
  readonly _npcTalkFlagsByAct = new Map<number, Uint16Array>()
  /** @internal */ readonly _npcIntroPlayedIds = new Set<number>()
  /** @internal */ _pendingCloseCancelablePanels = false
  /** @internal */ _closeCancelablePanelsSeq = 0
  /** @internal */ _eventRevision = 0
  get eventRevision(): number { return this._eventRevision }
  /** @internal */ _equipmentRecalcSeq = 0
  _remoteEquipmentRecalcSeq = 0
  _levelItemSkillRefreshSeq = 0
  _waitingForSkillUpdate = false
  /** @internal */ _cursorTargetState: CursorTargetState = createInitialCursorTargetState()
  _warpFadeUntilMs = 0
  /** @internal */ _lastSelfDriftCheck: LastSelfDriftCheckState | null = null
  /** @internal */ readonly _npcInfoByUnitId = new Map<number, NpcInfoCacheEntry>()
  readonly _pendingWantsInteractUnitIds = new Set<number>()
  _lastNpcTransaction: NpcTransactionRecord | null = null
  /** @internal */ _npcShopPendingTx: NpcShopPendingTxState = createInitialNpcShopPendingTx()
  _npcShopCooldownUntilMs = 0
  _npcShopLastSendMs = 0
  _npcShopLastAbortMs = 0
  _npcShopAbortCount = 0
  _npcShopRefreshSeq = 0
  _s2cReplayShopOpen = false
  setReplayShopOpen(open: boolean): void { hostNpcTrade.setReplayShopOpen(this, open) }
  getNpcMessages(npcId: number): readonly { readonly menu: number; readonly stringId: number }[] | undefined { return hostNpcTrade.getNpcMessages(this, npcId) }
  consumeNpcInitWantsInteract(): boolean { return hostNpcTrade.consumeNpcInitWantsInteract(this) }
  _npcTransactionSeq = 0
  readonly _pendingGambleIdentifyItemIds: number[] = []
  _pendingGambleBuyCount = 0
  /** @internal */ _pendingCursorItemAssign: PendingCursorItemAssignState | null = null
  _clockMs: number | null = null
  _clockExplicit = false
  readonly _changeListeners = new Set<(ev: ServerEvent) => void>()
  readonly _pendingBeltPickupItemIds = new Set<number>()
  consumePendingGambleIdentifyItems(): number[] { return hostNpcTrade.consumePendingGambleIdentifyItems(this) }
  consumePendingCursorItemAssign(): {
    readonly cancelled: boolean
    readonly icon: number
    readonly itemId: number
    readonly skillId: number
    readonly autoOpenInventory: boolean
    readonly itemFound: boolean
  } | null { return hostNpcTrade.consumePendingCursorItemAssign(this) }
  get cursorTargetState(): {
    readonly itemId: number
    readonly icon: number
    readonly skillId: number
    readonly mode: 5 | 6
    readonly state: 1 | 4 | 6
  } { return this._cursorTargetState }
  get waitingForSkillUpdate(): boolean { return this._waitingForSkillUpdate }
  set waitingForSkillUpdate(value: boolean) { this._waitingForSkillUpdate = value }
  readonly _soundRequests: WorldSoundRequest[] = []
  readonly _soundMissileIds = new Set<number>()
  readonly _soundLoopObjectIds = new Set<number>()
  readonly _deadSoundUnitIds = new Set<number>()
  _speechPendingCount = 0
  get speechPendingCount(): number { return this._speechPendingCount }
  pushSoundRequest(req: WorldSoundRequest): void { pushSoundRequestImpl.call(this, req) }
  queueWorldSoundRequest(req: Record<string, unknown>): void { this.pushSoundRequest(req as unknown as WorldSoundRequest) }
  emitSkillCastSound(opts: {
    readonly skillId?: number | undefined
    readonly charclass?: string | number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly unitId?: number | undefined
    readonly local?: boolean | undefined
    readonly unitType?: UnitType | undefined
    readonly itemOrigin?: boolean | undefined
  }): void { emitSkillCastSoundImpl.call(this, opts) }
  emitSkillKeyframeSound(opts: {
    readonly skillId?: number | undefined
    readonly flag?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly unitId?: number | undefined
    readonly local?: boolean | undefined
    readonly weaponSoundId?: number | undefined
    readonly unitType?: UnitType | undefined
  }): void { emitSkillKeyframeSoundImpl.call(this, opts) }
  emitMissileSpawnSound(opts: {
    readonly missileId?: number | string | undefined
    readonly entityId?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
  }): void { emitMissileSpawnSoundImpl.call(this, opts) }
  emitMissileImpactSound(opts: {
    readonly missileId?: number | string | undefined
    readonly entityId?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly prog?: boolean | undefined
  }): void { emitMissileImpactSoundImpl.call(this, opts) }
  emitUnitDeathSound(opts: {
    readonly unitType?: number | string | undefined
    readonly unitId?: number | undefined
    readonly classId?: number | undefined
    readonly soundId?: number | undefined
    readonly x?: number | undefined
    readonly y?: number | undefined
  }): void { emitUnitDeathSoundImpl.call(this, opts) }
  _lastGlobalNeutralSoundTick = -200
  emitMonsterModeSound(unit: ClientUnit, rawMode: number, skillId?: number): void { emitMonsterModeSoundImpl.call(this, unit, rawMode, skillId) }
  popupHirelingDisabled = false
  get questLogSpeaking113c(): boolean { return this._questLog.speaking }
  set questLogSpeaking113c(value: boolean) { this._questLog.speaking = Boolean(value) }
  readonly _monsterPreloadRequests: number[] = []
  requestMonsterPreload(classId: number): void { hostLifecycle.requestMonsterPreload(this, classId) }
  /** @internal */ _pendingSkillFallback0x6FAC9030: PendingSkillFallbackState | null = null
  setPendingSkillFallback0x6FAC9030(hand: 'left' | 'right', skillId: number, itemGuid: number): void { this._pendingSkillFallback0x6FAC9030 = { hand, skillId, itemGuid } }
  drainMonsterPreloadRequests(): readonly number[] {
    return this._monsterPreloadRequests.length === 0
      ? EMPTY_MONSTER_PRELOAD_REQUESTS
      : this._monsterPreloadRequests.splice(0)
  }
  drainWorldSoundRequests(): WorldSoundRequest[] { return hostLifecycle.drainWorldSoundRequests(this) }
  _nextMissileId = 0x70000000
  _nextOverlayId = 1
  _questFxSeed: D2Seed = { lo: 1, hi: LIGHT_SEED_HI }
  /** @internal */ _worldstoneShakeArmed = false
  /** @internal */ _worldstoneShakeSpawned = false
  /** @internal */ _lastRoomChangeAreaId = 0
  /** @internal */ _wasPlayerInTown = false
  /** @internal */ _roomLosDrawFlag = false
  readonly _npcWelcomeBackFlags = new Set<number>()
  readonly _npcWelcomeBackConsumedIds = new Set<number>()
  readonly _npcGreetingConsumedIds = new Set<number>()
  _npcTxnWaitActive = false
  _npcTxnHardTimeoutMs = 0
  _nihlathakIdlePlayed = false
  _nihlathakIdleArmed = false
  _nihlathakIdleDeadlineMs = 0
  _lastCombatSoundTick = -100
  _clientSkillDelayUnitId?: number | undefined
  _cubeQuestTriggerCount?: number | undefined
  _globalNeutralSoundDelay?: number | undefined
  _last0x2CVoiceCode?: number | undefined
  _last0x2CVoiceTick?: number | undefined
  _lastChatNotifyFrame?: number | undefined
  _lastOptimisticImbuedItem?: ItemData | null | undefined
  _openWoundsNextTick?: number | undefined
  _pendingTowerSpeechSoundId?: number | undefined
  _roomFriendlyMonsterDelta?: number | undefined
  _rosterPartyIds?: ReadonlyMap<number, number> | undefined
  _skillBonusRecalcSeq?: number | undefined
  _towerDeferredSpeechArmed?: boolean | undefined
  _towerDeferredSpeechTick1?: number | undefined
  _towerDeferredSpeechTick2?: number | undefined
  _trapIdsByOwner?: Map<number, number[]> | undefined
  _worldClockMs?: number | undefined
  readonly _pendingEntityUpdateRequests: Array<{ readonly unitType: number; readonly id: number }> = []
  /** @internal */ _screenShake: ScreenShakeState = createInitialScreenShake()
  _screenShakeSoundActive = false
  _screenShakeSoundVol = 0
  _screenShakeSoundUnitId = 0
  _lastLocalCastSkillId = -1
  _lastLocalCastAtMs = -1000
  _simTimeMs = 0
  _timeMs = 0
  _tickAccumulatorMs = 0
  _skillDelayUntilMs = 0
  _skillDelayDurationMs = 0
  _notedCommands = new WeakSet<object>()
  /** @internal */ readonly _overrideSetBits = new Map<number, number>()
  /** @internal */ readonly _overrideClearBits = new Map<number, number>()
  /** @internal */ readonly _explicitBlockedBits = new Map<number, number>()
  /** @internal */ readonly _dynamicSubTileCollisionBits = new Map<number, number>()
  /** @internal */ readonly _objectCollisionFootprints = new Map<string, ObjectCollisionFootprint>()
  _collisionChecker: ((subX: number, subY: number) => boolean) | null = null
  _nearRoomObjectFinder: ((subX: number, subY: number, classId: number) => ClientUnit | null) | null = null
  /** @internal */ _missileCollisionChecker: ((subX: number, subY: number, collideType: number) => boolean) | null = null
  /** @internal */ _collisionMaskChecker: ((subX: number, subY: number, maskBits: number) => boolean) | null = null
  /** @internal */ _collisionWordReader: ((subX: number, subY: number) => number | undefined) | null = null
  /** @internal */ _collisionContextGetter: (() => unknown) | null = null
  /** @internal */ _collisionContextKey: unknown = null
  _collisionRevision = 0
  _revealedAreaIdsCache: number[] | null = null
  /** @internal */ _pendingMeleeAttack: PendingMeleeAttackState | null = null
  readonly _playerPathUnits = new Map<number, PathUnit>()
  /** @internal */ readonly _staticPathUnits = new Map<number, PathUnit>()
  /** @internal */ _smoothingSnapKeysTick = -1
  /** @internal */ readonly _smoothingSnapKeys = new Set<string>()
  readonly npcMotion: NpcMotion
  constructor() { this.npcMotion = hostNpcMotion.createWorldNpcMotion(this) }
  get collisionRevision(): number { return hostCollision.getCollisionRevision(this) }
  bumpCollisionRevision(): void { this._collisionRevision++ }
  recordSmoothingSnap(key: string): void { hostNpcMotion.recordSmoothingSnap(this, key) }
  getSmoothingSnapsForTick(tick: number): ReadonlySet<string> | undefined { return hostNpcMotion.getSmoothingSnapsForTick(this, tick) }
  resolvePathUnitForNpcMotion(unitType: number, unitId: number): PathUnit | null { return hostNpcMotion.resolvePathUnitForNpcMotion(this, unitType, unitId) }
  syncClientUnitFromNpcMotion(npcUnit: NpcMotionUnit, prevNpcMode?: number, animRestarted?: boolean): void { hostNpcMotion.syncClientUnitFromNpcMotion(this, npcUnit, prevNpcMode, animRestarted) }
  isSkillOnCooldown(skillId: number, nowMs?: number): boolean { return hostNpcMotion.isSkillOnCooldown(this, skillId, nowMs) }
  getSkillCooldownRemainingMs(skillId: number, nowMs?: number): number { return hostNpcMotion.getSkillCooldownRemainingMs(this, skillId, nowMs) }
  get pendingMeleeAttack(): {
    readonly skillId: number
    readonly hand: 'left' | 'right'
    readonly target: UnitRef
    readonly startedAtMs: number
  } | null { return this._pendingMeleeAttack }
  hasPendingMeleeAttack(): boolean { return this._pendingMeleeAttack !== null }
  cancelPendingMeleeAttack(): void { this._pendingMeleeAttack = null }
  isSelfMeleeSkill(skillId: number): boolean { return hostNpcMotion.isSelfMeleeSkill(this, skillId) }
  getSelfWeaponRangeAdder(): number { return hostNpcMotion.getSelfWeaponRangeAdder(this) }
  getUnitSizeX(unit: ClientUnit): number { return hostNpcMotion.getUnitSizeX(unit) }
  isTargetInSelfMeleeRange(targetUnit: ClientUnit, selfXOverride?: number, selfYOverride?: number): boolean { return hostNpcMotion.isTargetInSelfMeleeRange(this, targetUnit, selfXOverride, selfYOverride) }
  checkPendingMeleeAttack(nowMs?: number, selfXOverride?: number, selfYOverride?: number): boolean { return hostNpcMotion.checkPendingMeleeAttack(this, nowMs, selfXOverride, selfYOverride) }
  get npcInteraction(): NpcInteractionState { return this._npcInteraction }
  get awaitingArtisanConfirmNpcId(): number | null { return this._awaitingArtisanConfirmNpcId }
  clearObjectNpcInteraction(unitId?: number): void { hostNpcTrade.clearObjectNpcInteraction(this, unitId) }
  get npcTalkFlagsByAct(): ReadonlyMap<number, Uint16Array> { return this._npcTalkFlagsByAct }
  hasNpcWelcomeBack(npcClassId: number): boolean { return hostNpcTrade.hasNpcWelcomeBack(this, npcClassId) }
  hasNpcIntroPlayed(_act: number, npcIndexOrHcIdx: number): boolean { return hostNpcTrade.hasNpcIntroPlayed(this, _act, npcIndexOrHcIdx) }
  markNpcIntroPlayed(_act: number, npcIndexOrHcIdx: number): void { hostNpcTrade.markNpcIntroPlayed(this, _act, npcIndexOrHcIdx) }
  get closeCancelablePanelsSeq(): number { return this._closeCancelablePanelsSeq }
  consumePendingCloseCancelablePanels(): boolean { return hostNpcTrade.consumePendingCloseCancelablePanels(this) }
  closeCancelablePanels(): void { hostNpcTrade.closeCancelablePanels(this) }
  get equipmentRecalcSeq(): number { return this._equipmentRecalcSeq }
  get remoteEquipmentRecalcSeq(): number { return this._remoteEquipmentRecalcSeq }
  get levelItemSkillRefreshSeq(): number { return this._levelItemSkillRefreshSeq }
  get playerRelations(): ReadonlyMap<number, ReadonlyMap<number, number>> { return this._playerRelations }
  getPlayerRelationFlags(srcId: number, dstId: number): number { return hostRoster.getPlayerRelationFlags(this, srcId, dstId) }
  toggleSelfRelationFlag113c(dstId: number, mask: number): boolean { return hostRoster.toggleSelfRelationFlag113c(this, dstId, mask) }
  leaveLocalPartyOnHostile113c(): void { hostRoster.leaveLocalPartyOnHostile113c(this) }
  findRosterEntry(unitId: number): PartyMemberState | undefined { return hostRoster.findRosterEntry(this, unitId) }
  getPlayerDisplayName(unitId: number): string | undefined { return hostRoster.getPlayerDisplayName(this, unitId) }
  sortRoster0x6FB4DA70(): void { hostRoster.sortRoster0x6FB4DA70(this) }
  testPlayerRelationBit(srcId: number, dstId: number, mask: number): boolean { return hostRoster.testPlayerRelationBit(this, srcId, dstId, mask) }
  get controlledUnit(): { readonly unitType: UnitTypeName; readonly id: number } | null { return this._controlledUnit }
  get controlledUnitClassId(): number { return this._controlledUnitClassId }
  get rosterSortSeq(): number { return this._rosterSortSeq }
  get petHostilityRefreshSeq(): number { return this._petHostilityRefreshSeq }
  get environmentState(): WorldEnvironmentState | null { return this._environmentState }
  get environmentOverrideSeq(): number { return this._environmentOverrideSeq }
  get lastCompletedSave(): Uint8Array | null { return this._lastCompletedSave }
  get saveChunkState(): SaveChunkReassemblyState { return hostNpcTrade.getSaveChunkState(this) }
  get npcMessageList(): readonly { readonly menu: number; readonly stringId: number }[] | null { return this._npcMessageList }
  get standaloneObjectBanner(): StandaloneObjectBannerState | null { return this._standaloneObjectBanner }
  get objectSpeechDialog(): ObjectSpeechDialogState | null { return this._objectSpeechDialog }
  get itemAcceptState(): number { return this._itemAcceptState }
  noteItemAcceptWindowOpened(): void { hostNpcTrade.noteItemAcceptWindowOpened(this) }
  noteItemAcceptWindowClosed(): void { hostNpcTrade.noteItemAcceptWindowClosed(this) }
  get itemAcceptTargetUnitId(): number { return this._itemAcceptTargetUnitId }
  get inventoryMode(): number { return this._inventoryMode }
  setInventoryMode(mode: number): void { hostNpcTrade.setInventoryMode(this, mode) }
  setTradeState(state: number): void { hostNpcTrade.setTradeState(this, state) }
  setTradeIncomingBlocked(blocked: boolean): void { hostNpcTrade.setTradeIncomingBlocked(this, blocked) }
  setPendingTradeOpenUiIds(openUiIds: readonly number[] | null, policy?: ((openUiId: number) => number) | null, speechOpen = false): void { hostNpcTrade.setPendingTradeOpenUiIds(this, openUiIds, policy, speechOpen) }
  consumePendingTradeUiEffects(): {
    readonly uiCloseIds: readonly number[]
    readonly uiCancelNpc: boolean
  } | null { return hostNpcTrade.consumePendingTradeUiEffects(this) }
  drainPendingTradeReplies(): Array<{
    readonly buttonId: number
    readonly amount: number
    readonly preserveTradeState7?: boolean | undefined
  }> { return hostNpcTrade.drainPendingTradeReplies(this) }
  setPendingQuestOpenUiIds(openUiIds: readonly number[] | null, policy?: ((openUiId: number) => number) | null): void { hostNpcTrade.setPendingQuestOpenUiIds(this, openUiIds, policy) }
  consumePendingQuest50Effects(): Quest50SideEffects | null { return hostNpcTrade.consumePendingQuest50Effects(this) }
  consumePendingQuest5DEffects(): Quest5DSideEffects | null { return hostNpcTrade.consumePendingQuest5DEffects(this) }
  get warpFadeUntilMs(): number { return this._warpFadeUntilMs }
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
  } | null { return this._lastSelfDriftCheck }
  refreshSelfEquipmentCaches(): void { hostPlayerStats.refreshSelfEquipmentCaches(this) }
  recalcSelfEquipment(): void { hostPlayerStats.recalcSelfEquipment(this) }
  get lastNpcTransaction(): NpcTransactionRecord | null { return this._lastNpcTransaction }
  get npcShopPendingTx(): { readonly awaitingRemoval: boolean; readonly result: number; readonly itemId: number } { return this._npcShopPendingTx }
  get npcShopCooldownUntilMs(): number { return this._npcShopCooldownUntilMs }
  get npcShopLastSendMs(): number { return this._npcShopLastSendMs }
  get npcShopAbortCount(): number { return this._npcShopAbortCount }
  noteNpcShopTxAbort(nowMs?: number): void { hostNpcTrade.noteNpcShopTxAbort(this, nowMs) }
  get npcShopRefreshSeq(): number { return this._npcShopRefreshSeq }
  armNpcTransactionWait113c(nowMs?: number, hardTimeoutMs = 0xea60): void { hostNpcTrade.armNpcTransactionWait113c(this, nowMs, hardTimeoutMs) }
  clearNpcTransactionWait113c(): void { hostNpcTrade.clearNpcTransactionWait113c(this) }
  pollNpcTransactionTimeout113c(nowMs?: number): 'none' | 'retry_unlock' | 'leave_game' { return hostNpcTrade.pollNpcTransactionTimeout113c(this, nowMs) }
  resetNihlathakIdleTimer113c(): void { hostNpcTrade.resetNihlathakIdleTimer113c(this) }
  pollNihlathakIdleSound113c(nowMs: number, activeNpcClassId: number | null, rand30?: number): number | null { return hostNpcTrade.pollNihlathakIdleSound113c(this, nowMs, activeNpcClassId, rand30) }
  get isDead(): boolean { return this._isSelfDead || this._self.isDead }
  get isSelfDead(): boolean { return this._isSelfDead || this._self.isDead }
  get mercHireList(): readonly MercHireEntry[] { return this._mercHireList }
  get dynamicRunewordRecords(): ReadonlyMap<number, RunewordTableRecord113c> { return this._dynamicRunewordRecords }
  get dynamicRunewordCount(): number { return this._dynamicRunewordCount }
  getDynamicRunewordRecord(index: number): RunewordTableRecord113c | undefined { return hostPlayerStats.getDynamicRunewordRecord(this, index) }
  resolveEventNowMs(nowMs?: number): number { return hostPlayerStats.resolveEventNowMs(this, nowMs) }
  readonly _setBonusStatesByPlayerId = new Map<number, Set<number>>()
  /** @internal */ readonly _setBonusStatsCache = new Map<number, SetBonusStatsCacheEntry>()
  /** @internal */ readonly _playerFadedCache = new Map<number, PlayerFadedCacheEntry>()
  /** @internal */ _selfMoveVelCache: SelfMoveVelCacheEntry | null = null
  /** @internal */ _selfLocomotionCache: SelfLocomotionCacheEntry | null = null
  resolvePlayerSetBonusStats(unitId = this.selfId): readonly ItemStat[] { return hostPlayerStats.resolvePlayerSetBonusStats(this, unitId) }
  syncPlayerSetBonusStates(unitId = this.selfId): void { hostPlayerStats.syncPlayerSetBonusStates(this, unitId) }
  isPlayerFaded(unitId = this.selfId): boolean { return hostPlayerStats.isPlayerFaded(this, unitId) }
  resolvePlayerVelocityStat67(unitId = this.selfId, excludingShrineSkill = false): number { return hostPlayerStats.resolvePlayerVelocityStat67(this, unitId, excludingShrineSkill) }
  resolvePlayerAnimSpeed(modeOrClipKey: number | string, unitId = this.selfId, skillId?: number, excludingShrineSkill = false): CharacterAnimSpeedParams { return hostPlayerStats.resolvePlayerAnimSpeed(this, modeOrClipKey, unitId, skillId, excludingShrineSkill) }
  updateAllPassiveSkills0x6FDA2AE0(unit: ClientUnit, isSelf: boolean, excludingShrineSkill = false): void { hostPlayerStats.updateAllPassiveSkills0x6FDA2AE0(this, unit, isSelf, excludingShrineSkill) }
  _selfLocomotionAnimSpeed256: number | undefined
  refreshSelfLocomotionAnimSpeed(): void { hostPlayerStats.refreshSelfLocomotionAnimSpeed(this) }
  getSelfMoveVelocityModifiers(): {
    readonly fasterRunWalkPercent: number
    readonly skillVelocityPercent: number
    readonly armorSpeedPenaltyPercent: number
    readonly slowPercent: number
    readonly staminaExhausted?: boolean | undefined
  } { return hostPlayerStats.getSelfMoveVelocityModifiers(this) }
  resolvePlayerActiveEquipment(unitId: number, isSelf: boolean): Iterable<ItemData> | undefined { return hostPlayerStats.resolvePlayerActiveEquipment(this, unitId, isSelf) }
  /** @internal */ readonly _playerLightCache = new Map<number, PlayerLightCacheEntry>()
  invalidatePlayerLightCache(): void { hostPlayerStats.invalidatePlayerLightCache(this) }
  /** @internal */ computePlayerLightRadiusBonus(unitId: number): number { return hostPlayerStats.computePlayerLightRadiusBonus(this, unitId) }
  /** @internal */ computePlayerLightColor(unitId: number): number { return hostPlayerStats.computePlayerLightColor(this, unitId) }
  resolvePlayerLightRadiusBonus(unitId = this.selfId): number { return hostPlayerStats.resolvePlayerLightRadiusBonus(this, unitId) }
  resolvePlayerLightColor(unitId = this.selfId): number { return hostPlayerStats.resolvePlayerLightColor(this, unitId) }
  clearUnitCastState(unit: ClientUnit): void { hostLifecycle.clearUnitCastState(this, unit) }
  setNearRoomObjectFinder(finder: ((subX: number, subY: number, classId: number) => ClientUnit | null) | null): void { hostCollision.setNearRoomObjectFinder(this, finder) }
  _tileMaterialGetter: ((subX: number, subY: number) => number) | null = null
  /** @internal */ _isSpeechPlayingGetter: (() => boolean) | null = null
  setTileMaterialGetter(getter: ((subX: number, subY: number) => number) | null): void { hostCollision.setTileMaterialGetter(this, getter) }
  queryTileFootstepMaterial(subX: number, subY: number): number | undefined { return hostCollision.queryTileFootstepMaterial(this, subX, subY) }
  setIsSpeechPlayingGetter(getter: (() => boolean) | null): void { hostCollision.setIsSpeechPlayingGetter(this, getter) }
  isSpeechPlaying(): boolean { return this._isSpeechPlayingGetter ? Boolean(this._isSpeechPlayingGetter()) : false }
  setCollisionChecker(checker: ((subX: number, subY: number) => boolean) | null, contextGetter?: (() => unknown) | null): void { hostCollision.setCollisionChecker(this, checker, contextGetter) }
  setMissileCollisionChecker(checker: ((subX: number, subY: number, collideType: number) => boolean) | null): void { hostCollision.setMissileCollisionChecker(this, checker) }
  setCollisionMaskChecker(checker: ((subX: number, subY: number, maskBits: number) => boolean) | null): void { hostCollision.setCollisionMaskChecker(this, checker) }
  setCollisionWordReader(reader: ((subX: number, subY: number) => number | undefined) | null): void { hostCollision.setCollisionWordReader(this, reader) }
  setSubTileBlocked(subX: number, subY: number, blocked = true): void { hostCollision.setSubTileBlocked(this, subX, subY, blocked) }
  setSubTileClearBits113c(subX: number, subY: number, mask: number, enabled = true): void { hostCollision.setSubTileClearBits113c(this, subX, subY, mask, enabled) }
  setSubTileCollisionBits(subX: number, subY: number, mask: number): void { hostCollision.setSubTileCollisionBits(this, subX, subY, mask) }
  clearSubTileCollisionBits(subX: number, subY: number, mask: number): void { hostCollision.clearSubTileCollisionBits(this, subX, subY, mask) }
  getSubTileCollisionBits(subX: number, subY: number): number { return hostCollision.getSubTileCollisionBits(this, subX, subY) }
  setSubTileCollisionPattern113c(subX: number, subY: number, pattern: number, mask: number, fromX?: number, fromY?: number): boolean { return hostCollision.setSubTileCollisionPattern113c(this, subX, subY, pattern, mask, fromX, fromY) }
  clearSubTileCollisionPattern113c(subX: number, subY: number, pattern: number, mask: number, fromX?: number, fromY?: number): boolean { return hostCollision.clearSubTileCollisionPattern113c(this, subX, subY, pattern, mask, fromX, fromY) }
  getSubTileCollisionWord113c(subX: number, subY: number, fromX?: number, fromY?: number): number { return hostCollision.getSubTileCollisionWord113c(this, subX, subY, fromX, fromY) }
  isSubTileBlockedByMask113c(subX: number, subY: number, mask: number, fromX?: number, fromY?: number): boolean { return hostCollision.isSubTileBlockedByMask113c(this, subX, subY, mask, fromX, fromY) }
  hasExplicitBlockedSubTiles(): boolean { return this._overrideSetBits.size > 0 || this._dynamicSubTileCollisionBits.size > 0 }
  hasCollisionData(): boolean { return hostCollision.hasCollisionData(this) }
  isSubTileBlockedForPlayerPattern1(subX: number, subY: number, selfX?: number, selfY?: number, targetUnit?: ClientUnit): boolean { return hostCollision.isSubTileBlockedForPlayerPattern1(this, subX, subY, selfX, selfY, targetUnit) }
  reapplyObjectCollisionFootprintsToExplicitRooms(): void { hostCollision.reapplyObjectCollisionFootprintsToExplicitRooms(this) }
  updateObjectCollisionFootprint(unit: ClientUnit, forceClearDoorCollision = false): void { hostCollision.updateObjectCollisionFootprint(this, unit, forceClearDoorCollision) }
  clearObjectCollisionFootprint(unitKey: string): void { hostCollision.clearObjectCollisionFootprint(this, unitKey) }
  isSubTileBlocked(subX: number, subY: number, dynamicMask = 0x0101): boolean { return hostCollision.isSubTileBlocked(this, subX, subY, dynamicMask) }
  isSubTileMissileBlocked(subX: number, subY: number, collideType = 3, missileSize = 1): boolean { return hostCollision.isSubTileMissileBlocked(this, subX, subY, collideType, missileSize) }
  isSubTileCollisionMaskBlocked(subX: number, subY: number, maskBits: number): boolean { return hostCollision.isSubTileCollisionMaskBlocked(this, subX, subY, maskBits) }
  checkCollisionMask0x6FD9C9D0(subX: number, subY: number, maskBits: number): boolean { return hostCollision.checkCollisionMask0x6FD9C9D0(this, subX, subY, maskBits) }
  attachUnitOverlay(unit: ClientUnit, overlayToken: string, loop = false, opts?: {
      readonly startFrameJitter?: number | undefined
      readonly animRateJitter?: number | undefined
    }): ClientUnitOverlay { return attachUnitOverlayImpl.call(this, unit, overlayToken, loop, opts) }
  attachServerOverlay(unit: ClientUnit, overlayIndex: number, opts?: {
      readonly startFrameJitter?: number | undefined
      readonly animRateJitter?: number | undefined
    }): ClientUnitOverlay | undefined { return attachServerOverlayImpl.call(this, unit, overlayIndex, opts) }
  spawnMissileByKey(missileKey: string, startX: number, startY: number, targetX: number, targetY: number, opts?: SpawnMissileOptions): ClientUnit { return hostLifecycle.spawnMissileByKey(this, missileKey, startX, startY, targetX, targetY, opts) }
  spawnMartialArtsReleaseTier(unit: ClientUnit, skillId: number, tier: number, targetX: number, targetY: number, target?: ClientUnit | null, skillLevel = 1): boolean { return hostLifecycle.spawnMartialArtsReleaseTier(this, unit, skillId, tier, targetX, targetY, target, skillLevel) }
  triggerMonsterGetHitFx(unit: ClientUnit): void { triggerMonsterGetHitFxImpl.call(this, unit) }
  triggerMonsterDeathFx(unit: ClientUnit): void { triggerMonsterDeathFxImpl.call(this, unit) }
  get screenShake(): Readonly<ScreenShakeState> { return this._screenShake }
  setQuestFxSeed(lo: number, hi = LIGHT_SEED_HI): void { this._questFxSeed = { lo: lo >>> 0, hi: hi >>> 0 } }
  startScreenShake(sustainMs: number, amplitude: number, rampUpMs = 0, rampDownMs = 0): void { startScreenShakeImpl.call(this, sustainMs, amplitude, rampUpMs, rampDownMs) }
  clearScreenShake(): void { clearScreenShakeImpl.call(this) }
  updateScreenShake(): void { updateScreenShakeImpl.call(this) }
  spawnDenOfEvilLightsInRoom(roomSubX: number, roomSubY: number, roomSubW: number, roomSubH: number): ClientUnit[] { return hostLifecycle.spawnDenOfEvilLightsInRoom(this, roomSubX, roomSubY, roomSubW, roomSubH) }
  spawnPendingBaalThroneClientMonsters113c(x: number = this._self.x, y: number = this._self.y): readonly ClientUnit[] { return hostLifecycle.spawnPendingBaalThroneClientMonsters113c(this, x, y) }
  hasLiveBaalThroneClientMonster113c(): boolean { return hostLifecycle.hasLiveBaalThroneClientMonster113c(this) }
  spawnCairnStonesController(stoneX: number, stoneY: number): ClientUnit { return spawnCairnStonesControllerImpl.call(this, stoneX, stoneY) }
  spawnDiabloAppearsController(x: number, y: number): ClientUnit { return spawnDiabloAppearsControllerImpl.call(this, x, y) }
  spawnCompellingOrbMist(orb: ClientUnit): ClientUnit { return spawnCompellingOrbMistImpl.call(this, orb) }
  spawnHellforgeShowAtForge(forge: ClientUnit): ClientUnit { return spawnHellforgeShowAtForgeImpl.call(this, forge) }
  spawnTaintedSunShowAtAltar(altar: ClientUnit): ClientUnit { return spawnTaintedSunShowAtAltarImpl.call(this, altar) }
  spawnAnyaRescueShowAtAnya(anya: ClientUnit): ClientUnit { return spawnAnyaRescueShowAtAnyaImpl.call(this, anya) }
  startNihlathakShowAt(mon: ClientUnit): void { hostLifecycle.startNihlathakShowAt(this, mon) }
  armWorldstoneShake(): void { this._worldstoneShakeArmed = true }
  get portalLevelFlags(): number { return this._self.portalFlags }
  get roomLosDrawFlag(): boolean { return this._roomLosDrawFlag }
  drainEntityUpdateRequests(): Array<{ readonly unitType: number; readonly id: number }> { return this._pendingEntityUpdateRequests.splice(0) }
  onPlayerRoomChanged0x6FACBE90(levelId: number, roomLosDraw?: boolean): void { hostRooms.onPlayerRoomChanged0x6FACBE90(this, levelId, roomLosDraw) }
  updateWorldstoneShakeTrigger(levelId: number): ClientUnit | undefined { return hostLifecycle.updateWorldstoneShakeTrigger(this, levelId) }
  spawnHoradricStaffAtOrifice(orifice: ClientUnit): ClientUnit { return spawnHoradricStaffAtOrificeImpl.call(this, orifice) }
  spawnHoradricStaffChild(spawn: HoradricStaffSpawn, staff: ClientUnit): ClientUnit { return spawnHoradricStaffChildImpl.call(this, spawn, staff) }
  spawnCairnSkyBolt(x: number, y: number, parent: ClientUnit): ClientUnit { return spawnCairnSkyBoltImpl.call(this, x, y, parent) }
  isCrossbowEquipped(caster: ClientUnit): boolean { return isCrossbowEquippedImpl.call(this, caster) }
  resolveCastActionFrameDelayMs(unit: ClientUnit, mode: number, skillId: number, _seqNum: number, stepSpeed256: number, durationMs: number): number { return hostLifecycle.resolveCastActionFrameDelayMs(this, unit, mode, skillId, _seqNum, stepSpeed256, durationMs) }
  spawnMonsterModeMissile(unit: ClientUnit, mode?: number, targetX?: number, targetY?: number): ClientUnit | undefined { return hostLifecycle.spawnMonsterModeMissile(this, unit, mode, targetX, targetY) }
  spawnMissilesForSkill(caster: ClientUnit, skillId: number, targetX: number, targetY: number, skillLevel = 1, isSecondHand = false, triggerParam?: number, emitDoSoundBeforeTail = false): boolean { return hostLifecycle.spawnMissilesForSkill(this, caster, skillId, targetX, targetY, skillLevel, isSecondHand, triggerParam, emitDoSoundBeforeTail) }
  applySkillCastToUnit(unit: ClientUnit, skillId: number, targetX: number, targetY: number, skillLevel = 1, spawnVisuals = true, nowMs?: number, itemOrigin = false): void { hostLifecycle.applySkillCastToUnit(this, unit, skillId, targetX, targetY, skillLevel, spawnVisuals, nowMs, itemOrigin) }
  isSelectedSkillFromItem(isRight: boolean): boolean { const id = isRight ? this._self.rightSkillItemId : this._self.leftSkillItemId; return id !== undefined && id !== 0xffffffff }
  removePaladinAuraStatesAndOverlays(unit?: ClientUnit, isSelf = false): void { removePaladinAuraStatesAndOverlaysImpl.call(this, unit, isSelf) }
  syncSelfRightHandAuraState(skillId: number): void { syncSelfRightHandAuraStateImpl.call(this, skillId) }
  noteOutgoingCommand(cmd: ClientCommand, nowMs?: number, selfXOverride?: number, selfYOverride?: number): void { hostLifecycle.noteOutgoingCommand(this, cmd, nowMs, selfXOverride, selfYOverride) }
  onChange(cb: (ev: ServerEvent) => void): () => void { this._changeListeners.add(cb); return () => { this._changeListeners.delete(cb); } }
  onQueuedUnitPacketDrained(cb: (unit: ClientUnit, ev: QueuedUnitPacket113c) => void): () => void { this._queuedUnitPacketDrainListeners.add(cb); return () => { this._queuedUnitPacketDrainListeners.delete(cb); } }
  get self(): SelfPlayerState { return this._self }
  readonly skillHotkeys = new Map<number, { hand: 'left' | 'right'; skill: number; itemId?: number }>()
  applyServerSkillHotkey0x6FB5C6D0(slot: number, hand: 'left' | 'right', skill: number, itemId?: number): void { hostPlayerStats.applyServerSkillHotkey0x6FB5C6D0(this, slot, hand, skill, itemId) }
  assignSkillHotkey(slot: number, hand: 'left' | 'right', skill: number, itemId?: number): void { hostPlayerStats.assignSkillHotkey(this, slot, hand, skill, itemId) }
  get player(): SelfPlayerState { return this._self }
  get monsters(): Map<number, ClientUnit> { return this._monsters }
  get merc(): MercenaryState | null { return this._merc }
  get deadMercNameId(): number { return this._deadMercNameId }
  get deadMercReviveCost(): number { return this._deadMercNameId === DEAD_MERC_NAME_ID_NONE ? 0 : this._deadMercReviveCost }
  get hasDeadMercenary(): boolean { return this._deadMercNameId !== DEAD_MERC_NAME_ID_NONE }
  get pets(): ReadonlyMap<number, RosterPetState> { return this._pets }
  get units(): UnitMap { return this._units }
  get entities(): UnitMap { return this._units }
  get containers(): ClientItemContainers { return this._containers }
  get revealedRooms(): ReadonlySet<string> { return this._revealedRooms }
  get overheadUnits(): ReadonlySet<ClientUnit> { return this._units.overheadUnits }
  get hasRevealedTownRoom(): boolean { return hostRooms.getHasRevealedTownRoom(this) }
  getRevealedAreaIds(): number[] { return hostRooms.getRevealedAreaIds(this) }
  resolveAreaFromRevealedRooms(subX: number, subY: number): number { return hostRooms.resolveAreaFromRevealedRooms(this, subX, subY) }
  getRevealedRoomRects(): readonly {
    readonly areaId: number
    readonly subX: number
    readonly subY: number
    readonly subW: number
    readonly subH: number
  }[] { return hostRooms.getRevealedRoomRects(this) }
  resolveNearRoom0x6FAB1400(fromX: number, fromY: number, x: number, y: number): { readonly fromArea: number; readonly targetArea: number } { return hostRooms.resolveNearRoom0x6FAB1400(this, fromX, fromY, x, y) }
  resolveRoomKeyAt(subX: number, subY: number): string { return hostRooms.resolveRoomKeyAt(this, subX, subY) }
  setRevealedRoomSeed(areaId: number, tileX: number, tileY: number, roomInitSeed: number, subX = tileX * 5, subY = tileY * 5, subW = 40, subH = 40, seededFromDrlg = true): void { hostRooms.setRevealedRoomSeed(this, areaId, tileX, tileY, roomInitSeed, subX, subY, subW, subH, seededFromDrlg) }
  seedUnitFromActiveRoom(unit: ClientUnit, existed: boolean): void { hostRooms.seedUnitFromActiveRoom(this, unit, existed) }
  isPetHostileToLocal0x6FAD1B10(unitId: number): boolean { return hostRoster.isPetHostileToLocal0x6FAD1B10(this, unitId) }
  initMonsterPaletteIndex(unit: ClientUnit): void { hostPlayerStats.initMonsterPaletteIndex(this, unit) }
  isOwnRosterMercUnitId(unitId: number): boolean { return hostRoster.isOwnRosterMercUnitId(this, unitId) }
  isOwnMercUnitId(unitId: number): boolean { return hostRoster.isOwnMercUnitId(this, unitId) }
  isOwnPetUnitId(unitId: number): boolean { return hostRoster.isOwnPetUnitId(this, unitId) }
  resolveKnownMonsterClassId(id: number): number { return hostRoster.resolveKnownMonsterClassId(this, id) }
  pruneNonSelfUnitsOnAreaTransition(): void { hostRoster.pruneNonSelfUnitsOnAreaTransition(this) }
  pruneUnitsInHiddenRoom(tileX: number, tileY: number, subW = 40, subH = 40): void { hostRoster.pruneUnitsInHiddenRoom(this, tileX, tileY, subW, subH) }
  pruneStaleUnitsOutsideArea(selfX: number, selfY: number, maxDistanceSubTiles = 180): number { return hostRoster.pruneStaleUnitsOutsideArea(this, selfX, selfY, maxDistanceSubTiles) }
  get waypoints(): ReadonlySet<number> { return this._waypoints }
  get waypointUnitId(): number | null { return this._waypointUnitId }
  get lastWaypointUnitId(): number | null { return this._waypointUnitId }
  get waypointMenuSeq(): number { return this._waypointMenuSeq }
  get waypointOpen(): boolean { return this._waypointOpen }
  clearWaypointInteraction(): void { this._waypointOpen = false; this._waypointUnitId = null }
  get quests(): Uint16Array { return this._quests }
  get hasQuestInfo(): boolean { return this._hasQuestInfo }
  get gameQuestLog(): Uint16Array { return this._gameQuestLog }
  get questItemState(): Uint16Array { return this._questItemState }
  get questHistory(): Uint8Array { return this._questHistory }
  get gameQuestAvailability(): Uint8Array { return this._gameQuestAvailability }
  get hasGameQuestAvailability(): boolean { return this._hasGameQuestAvailability }
  canGoToAct(act: number): boolean { return this._canGoToAct.has(act) || this._canGoToAct.has(act + 1) }
  get canGoToActFlags(): ReadonlySet<number> { return this._canGoToAct }
  get questStatus(): {
    readonly questId: number
    readonly alertFlags: number
    readonly filterStatus: number
    readonly extra: number
  } | null { return this._questStatus }
  get specialQuestEvent(): number { return this._specialQuestEvent }
  get gameQuests(): Uint16Array { return this._gameQuests }
  get questLog(): QuestLogState { return this._questLog }
  get questStatusBytes(): Uint8Array { return this._questLog.statusBytes }
  get denMonstersRemaining(): number { return this._questLog.den }
  get questBarbsRemaining(): number { return this._questLog.barbs }
  get questTombOffset(): number { return this._questLog.tombOffset }
  get party(): ReadonlyMap<number, PartyMemberState> { return this._party }
  get detachedParty(): ReadonlyMap<number, PartyMemberState> { return this._detachedParty }
  get corpses(): ReadonlyMap<number, number> { return this._corpses }
  isArenaFlagSet(mask: number): boolean { return ((this.arenaFlags & mask) >>> 0) !== 0 }
  get gameFlagsInitUiSeq(): number { return this._gameFlagsInitUiSeq }
  get gameLogonSuccessCount(): number { return this._gameLogonSuccessCount }
  get serverConnected(): boolean { return this._serverConnected }
  get compressionMode(): number | null { return this._compressionMode }
  get unloading(): boolean { return this._unloading }
  get unloadStartedAtMs(): number | null { return this._unloadStartedAtMs }
  isActUnloadTimedOut(nowMs?: number): boolean { return hostNpcTrade.isActUnloadTimedOut(this, nowMs) }
  get loadDoneSeq(): number { return this._loadDoneSeq }
  get lastLogoutReason(): number | null { return this._lastLogoutReason }
  get lastLogoutErrorCode(): number | null { return this._lastLogoutErrorCode }
  get portalFlags(): number { return this._self.portalFlags }
  hasPortalFlagForLevel(levelId: number): boolean { const bit = getPortalLevelBit113c(levelId); return bit !== 0 && (this._self.portalFlags & bit) !== 0 }
  get trade(): Readonly<TradeSessionState> { return this._trade }
  pollTradeCancelTimeout113c(nowMs: number = Date.now()): boolean { return hostNpcTrade.pollTradeCancelTimeout113c(this, nowMs) }
  get chatLog(): readonly ChatLogEntry[] { return this._chatLog }
  get messageLog(): readonly ChatLogEntry[] { return this._chatLog }
  get messageLogEntries(): readonly ChatLogEntry[] { return this._chatLog }
  get activeChatStream(): readonly ChatLogEntry[] { return this._activeChatStream }
  get activeChatOverlayEntries(): readonly ChatLogEntry[] { return this._activeChatStream }
  get lang(): 'CHI' | 'ENG' { return this._lang ?? getTblLang() }
  set lang(value: 'CHI' | 'ENG') { this._lang = value }
  get lastWhisperTarget(): string | null { return this._lastWhisperTarget ?? this._lastOutgoingWhisperTarget }
  set lastWhisperTarget(target: string | null) { hostNpcTrade.setLastWhisperTarget(this, target) }
  get lastIncomingWhisperTarget(): string | null { return this._lastWhisperTarget }
  get lastOutgoingWhisperTarget(): string | null { return this._lastOutgoingWhisperTarget }
  recordIncomingWhisperTarget(target: string | null | undefined): void { hostNpcTrade.recordIncomingWhisperTarget(this, target) }
  recordOutgoingWhisperTarget(target: string | null | undefined): void { hostNpcTrade.recordOutgoingWhisperTarget(this, target) }
  expireChatAndOverhead(nowMs?: number): void { expireChatAndOverheadImpl.call(this, nowMs) }
  getActiveChatOverlayEntries(nowMs?: number): readonly ChatLogEntry[] { this.expireChatAndOverhead(nowMs); return this._activeChatStream }
  clearActiveChatOverlay(): void { this._activeChatStream.length = 0 }
  clearActiveScreenMessages(): void { this.clearActiveChatOverlay() }
  clearMessageLog(): void { this._chatLog.length = 0; this._activeChatStream.length = 0 }
  addLocalSystemMessage(text: string, color = 4, nowMs?: number, silent = false): ChatLogEntry { return addLocalSystemMessageImpl.call(this, text, color, nowMs, silent) }
  addSystemChatMessage(text: string, color = 4, nowMs?: number): ChatLogEntry { return this.addLocalSystemMessage(text, color, nowMs) }
  emitQuestQolHint(text: string, nowMs?: number): boolean { return hostNpcTrade.emitQuestQolHint(this, text, nowMs) }
  setPlayerSquelched(unitId: number, squelched: boolean): void { setPlayerSquelchedImpl.call(this, unitId, squelched) }
  togglePlayerSquelched(unitId: number): boolean { return hostNpcTrade.togglePlayerSquelched(this, unitId) }
  setPlayerIgnored(unitId: number, ignored: boolean): void { setPlayerIgnoredImpl.call(this, unitId, ignored) }
  togglePlayerIgnored(unitId: number): boolean { return hostNpcTrade.togglePlayerIgnored(this, unitId) }
  isPlayerSquelched(unitIdOrName?: number | string, charName?: string): boolean { return isPlayerSquelchedImpl.call(this, unitIdOrName, charName) }
  isPlayerIgnored(unitIdOrName?: number | string, charName?: string): boolean { return isPlayerIgnoredImpl.call(this, unitIdOrName, charName) }
  get portals(): ReadonlyMap<number, PortalState> { return this._portals }
  stepUnitTurns(dtMs = 40): void { hostNpcMotion.stepUnitTurns(this, dtMs) }
  triggerMissileImpact(missile: ClientUnit, hitX: number, hitY: number, isWallHit: boolean, hitUnit?: ClientUnit): boolean { return hostLifecycle.triggerMissileImpact(this, missile, hitX, hitY, isWallHit, hitUnit) }
  isFriendlyOrNonHostileMonster(m: ClientUnit, ignoreDead = false): boolean { return isFriendlyOrNonHostileMonsterImpl.call(this, m, ignoreDead) }
  syncPlayerTownModes(): void { syncPlayerTownModesImpl.call(this) }
  stepMissileUnit(unit: ClientUnit): void { stepMissileUnitImpl.call(this, unit) }
  expireCastStates(nowMs?: number, dtMs = 0): void { expireCastStatesImpl.call(this, nowMs, dtMs) }
  tick(dtMs = 40, nowMs?: number): void { tickWorldImpl.call(this, dtMs, nowMs) }
  tickWorld(dtMs = 40, nowMs?: number): void { tickWorldImpl.call(this, dtMs, nowMs) }
  stepDiscreteSimulationTick(_tickDtMs = 40, nowMs?: number): void { stepDiscreteSimulationTickImpl.call(this, _tickDtMs, nowMs) }
  listUnits(): ClientUnit[] { return Array.from(this._units.values()) }
  getUnit(unitType: UnitType, id: number): ClientUnit | undefined { return this._units.get(makeUnitKey(unitType, id)) }
  getUnitsByType(unitType: UnitType): ClientUnit[] { return hostLifecycle.getUnitsByType(this, unitType) }
  hasActiveMonsterNpc(hcIdx: number): boolean { return hostRoster.hasActiveMonsterNpc(this, hcIdx) }
  reconcileNpcPlaceholderObjects(hcIdx: number): void { hostRoster.reconcileNpcPlaceholderObjects(this, hcIdx) }
  reconcileOwnMercOwnerAndPosition(selfX: number, selfY: number): void { hostRoster.reconcileOwnMercOwnerAndPosition(this, selfX, selfY) }
  ensureUnit(unitType: UnitType, id: number): ClientUnit { return hostLifecycle.ensureUnit(this, unitType, id) }
  ensureWorldOrGroundUnit(unitType: UnitType, id: number): ClientUnit | undefined { return hostLifecycle.ensureWorldOrGroundUnit(this, unitType, id) }
  applyEvent(ev: ServerEvent | Record<string, unknown>, nowMs?: number): void { this.apply(ev as ServerEvent, nowMs) }
  applyServerEvent(ev: ServerEvent | Record<string, unknown>, nowMs?: number): void { this.apply(ev as ServerEvent, nowMs) }
  apply(rawEv: ServerEvent | Record<string, unknown>, nowMs?: number): void { this._eventRevision += 1; applyWorldEventImpl.call(this, rawEv, nowMs) }
  applyUnitModeImmediate(unit: ClientUnit, ev: Extract<ServerEvent, { readonly type: 'UnitMode' }>, nowMs?: number): void { hostLifecycle.applyUnitModeImmediate(this, unit, ev, nowMs) }
  enqueueUnitPacket113c(unitType: UnitType, unitId: number, ev: QueuedUnitPacket113c): boolean { return hostLifecycle.enqueueUnitPacket113c(this, unitType, unitId, ev) }
  reset(): void { hostLifecycle.reset(this) }
  executeCharsiImbue(itemId?: number, _npcId?: number, options?: CharsiImbueOptions): ItemData | null { return executeCharsiImbueImpl.call(this, itemId, _npcId, options) }
  clear(): void { this.reset() }
}
