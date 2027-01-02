/**
 * Strictly typed leaf context and shared state interfaces for `ClientWorld` companion modules
 * (`src/client/world/world-context.ts`).
 *
 * Pure-type leaf module: never import `client-world.ts`, `world-event-applier.ts`,
 * `world-skill-missiles.ts`, `world-missile-stepper.ts`, `world-skill-state-tables.ts`,
 * or `derived-stats.ts` from here.
 */

import type { ItemData, ItemStat, Pt, RunewordTableRecord113c, ServerEvent, UnitRef, UnitType, UnitTypeName } from '../../netproto/index.ts'
import type { CharacterAnimSpeedParams } from '../../common/units/char-anim-speed.ts'
import type { PathUnit } from '../../common/path/index.ts'
import type { D2SeedStrc } from '../../common/rng/d2-rng.ts'
import type { D2Seed } from '../../common/drlg/light-grid.ts'
import type { NpcMotion, NpcMotionUnit } from '../motion/npc-motion.ts'
import type { WorldSoundRequest } from '../audio/d2gs-play-sound-113c.ts'
import type { ClientUnit, ClientUnitOverlay, QueuedUnitPacket113c } from './client-unit.ts'
import type { ClientInventoryManager, ClientItemContainers } from './inventory.ts'
import type { MutableSelfPlayerState, SelfPlayerState } from './self.ts'
import type { QuestLogState, Quest50SideEffects, Quest5DSideEffects } from './quest-log-state.ts'
import type { HoradricStaffSpawn } from './quest-fx-horadric-113c.ts'

export interface PartyMemberState {
  readonly unitId: number
  charName?: string | undefined
  charClass?: number | undefined
  charLevel?: number | undefined
  partyId?: number | undefined
  relation?: number | undefined
  lifePct?: number | undefined
  /** S2C 0x65 signed kill count (roster+0x18, D2Client.dll 0x6fb5d890). */
  killCount?: number | undefined
  /** S2C 0x5B roster display name (`"%s {%s}"` with the first trailing string, D2Client.dll 0x6fb4d37c). */
  displayName?: string | undefined
  nameSuffix?: string | undefined
  /** Second trailing NUL-terminated string from S2C 0x5B (`roster+0x4A`, `D2Client.dll 0x6fb5d90f -> 0x6fb4d36b`). */
  nameSuffix2?: string | undefined
  rosterWord44?: number | undefined
  areaId?: number | undefined
  levelId?: number | undefined
  at?: Pt | undefined
  x?: number | undefined
  y?: number | undefined
  /** 0 = unpartied, 1 = in-party, 2 = invited-by-me, 3 = invited-me */
  partyState?: number | undefined
  hostile?: boolean | undefined
  lootPermit?: boolean | undefined
  /** 1.13c Party Screen Mute / Hear-You (relation bit `0x02`, wire button `2`, `D2Client.dll 0x6FB4DF30`). */
  muted?: boolean | undefined
  /** 1.13c Party Screen Squelch: drops 0x26 normal chat (0x01), overhead speech (0x05), and whispers (0x02). */
  squelched?: boolean | undefined
  /** 1.13c Party Screen Ignore Whispers: drops 0x26 incoming whispers (0x02). */
  ignored?: boolean | undefined
  /** Local portal object GUID (`roster+0x3C`, `S2C 0x82`, `D2Client.dll 0x6fb5d20f`). */
  portalLocalId?: number | undefined
  /** Remote portal object GUID (`roster+0x40`, `S2C 0x82`, `D2Client.dll 0x6fb5d212`). */
  portalRemoteId?: number | undefined
  /** Linked player corpse GUIDs (`roster+0x38`, dedup+prepend on `S2C 0x8E` assign `0x6fb4d760`, unlink on unassign `0x6fb4d700`). */
  corpseIds?: number[] | undefined
}

export interface TradeSessionState {
  active: boolean
  lastAction: number
  /** `D2Client.dll [0x6fbcc2cc]` trade state machine (`0` idle, `1` wait, `2` request, `3` open, `4` selfAccept, `5` partnerAccept, `6` bothAccept, `7` cancelling). */
  tradeState?: number | undefined
  /** `D2Client.dll [0x6fbaaddc]` (`UI 0x17` trade UI flag; open during wait/request modals and active trade). */
  panelOpen?: boolean | undefined
  /** Last `0x6fb09740(bCompleted)` close arg (`0` cancelled/declined via `0x02`/`0x0C`, `1` completed via `0x0D`). */
  lastCloseResult?: 0 | 1 | null | undefined
  pendingModal?: 'wait' | 'request' | null | undefined
  partnerId?: number | undefined
  partnerName?: string | undefined
  /** `D2Client.dll [0x6FBC77F8]`: cancel-pending flag while `tradeState === 7` awaits S2C `0x77 0x0C`. */
  cancelPending?: boolean | undefined
  /** `D2Client.dll [0x6FBC77F4]`: monotonic `GetTickCount()` timestamp when `tradeState === 7` started (`0x7530` = 30s timeout in `0x6FB09830`). */
  cancelStartedAtMs?: number | undefined
  partnerGold: number
  selfGold: number
  selfAccepted: boolean
  partnerAccepted: boolean
  acceptDisabled: boolean
}

/** 1.13c `S2C 0x27` `unitType===2 && slot[0].menu===3` standalone banner (`D2Client.dll 0x6fb2c8f0`, `[0x6fbc3a60]`). */
export interface StandaloneObjectBannerState {
  readonly seq: number
  readonly stringId: number
  readonly text: string
  readonly textEn: string
  readonly textZh: string
}

/** 1.13c `S2C 0x27` `unitType===2 && slot[0].menu!==3` object speech scroll (`D2Client.dll 0x6fb2d200`, `[0x6fbc3ac6]`/`[0x6fbc3af4]`). */
export interface ObjectSpeechDialogState {
  readonly seq: number
  readonly unitId: number
  readonly objectClassId: number
  readonly stringId: number
  readonly menu: number
  readonly text: string
  readonly textEn: string
  readonly textZh: string
}

export interface MercHireEntry {
  readonly nameId: number
  readonly seed: number
}

export interface MercenaryState {
  mercId: number
  ownerId: number
  classId: number
  nameId?: number | undefined
  seed?: number | undefined
  name?: string | undefined
  nameZh?: string | undefined
  exp?: number | undefined
  lifePct: number
  lifePctScale?: 100 | 128 | undefined
  /** Last area ID written by S2C 0x7F (`DWORD [pet+0x10]`, `D2Client.dll 0x6fad1972`). */
  areaId?: number | undefined
  isDead: boolean
  reviveCost: number
  deadNameId?: number | undefined
  reviveNameId?: number | undefined
  readonly stats: Map<number, number>
  readonly hireList: readonly MercHireEntry[]
}

export interface RosterPetState {
  readonly unitId: number
  readonly ownerId: number
  readonly petType: number
  readonly classId: number
  /** Level / area ID (`DWORD [pet+0x10]`, updated by S2C 0x7F `D2Client.dll 0x6fad1972`). */
  areaId?: number | undefined
  lifePct: number
  lifePctScale?: 100 | 128 | undefined
  isDead: boolean
  /** Generic pet args copied by S2C 0x81 (`D2Client.dll 0x6fad1dc2..0x6fad1dd0`: +0x24=seed, +0x28=nameDword, +0x2C=0). */
  arg0?: number | undefined
  arg1?: number | undefined
  arg2?: number | undefined
  /** Resolved hireling metadata when `petType === 7` (populated for both local and remote owners). */
  nameId?: number | undefined
  name?: string | undefined
  nameZh?: string | undefined
}

/** 1.13c client act environment parameters set by `D2Common.#10358` (`S2C 0x53` and `S2C 0x5A` event `0x12`). */
export interface WorldEnvironmentState {
  readonly cycleIndex: number
  readonly ticks: number
  readonly eclipse: boolean
}

/** 1.13c `S2C 0xB3 SaveChunk` reassembly state (`D2Client.dll 0x6fb5cd70`, `[0x6fbcbbcc]` / `[0x6fbcbbd0]`). */
export interface SaveChunkReassemblyState {
  readonly inProgress: boolean
  readonly offset: number
  readonly totalSize: number
  readonly completedSeq: number
  readonly lastCompletedSize: number
  readonly lastCompletedValidD2s: boolean
}

export interface ChatLogEntry {
  readonly id?: number | undefined
  readonly kind: 'say' | 'whisper' | 'overhead' | 'system' | 'event'
  /** Protocol origin: Battle.net BNCS (`SID_CHATEVENT 0x0F` / lobby send) vs in-game D2GS (`0x26` / `0x5A`). */
  readonly source?: 'bncs' | 'd2gs' | undefined
  readonly from?: string | undefined
  readonly unit?: UnitRef | undefined
  readonly text: string
  readonly rawText?: string | undefined
  readonly formattedEn?: string | undefined
  readonly formattedZh?: string | undefined
  readonly color?: number | undefined
  readonly eventType?: number | undefined
  readonly subType?: number | undefined
  readonly arg?: number | undefined
  /** Active Battle.net channel name from `SID_CHATEVENT EID_CHANNEL (0x07)`. */
  readonly channelName?: string | undefined
  readonly createdAtMs?: number | undefined
  readonly expireAtMs?: number | undefined
  elapsedMs?: number | undefined
}

/** 1.13c D2Client UpdateScreenShake (0x6fb3afd0) state. */
export interface ScreenShakeState {
  readonly active: boolean
  readonly startMs: number
  readonly rampUpMs: number
  readonly sustainMs: number
  readonly rampDownMs: number
  readonly amplitude: number
  readonly offsetX: number
  readonly offsetY: number
}

export interface PortalState {
  readonly localId: number
  readonly remoteId?: number | undefined
  readonly ownerName?: string | undefined
  readonly ownerId?: number | undefined
  /** Destination level ID (set by `S2C 0x60 TownPortalState`; `undefined` if only `S2C 0x82` received). */
  readonly areaId?: number | undefined
  /** Accumulated portal flags (`S2C 0x60` bitwise-ORs `0x01 | 0x02`). */
  readonly flags?: number | undefined
}

export type NpcInteractionWindow =
  | 'none'
  | 'trade'
  | 'gamble'
  | 'hire'
  | 'imbue'
  | 'add_sockets'
  | 'personalize'
  | 'orifice'

/**
 * Local NPC/stash interaction state. D2Client tracks this itself: the server never
 * reports "window closed" (no RemoveFromShop after 0x30, no reply to 0x4F 0x12;
 * captures 05 and 08). Stash opening is server-driven (0x77 action 0x10, capture 08).
 */
export interface NpcInteractionState {
  /** NPC unit id from the last `NpcInit` (0x2F); `null` after `NpcCancel` (0x30). */
  readonly npcId: number | null
  /** NPC unit id from the last `S2C 0x27 NPCInfo` packet. */
  readonly infoNpcId?: number | null | undefined
  /** Unit type from the last `S2C 0x27 NPCInfo` (`1` = NPC/Monster, `2` = Object). */
  readonly unitType?: number | undefined
  /** Store window opened by 0x38 action 1 (`trade`) or 2 (`gamble`) or quest rewards. */
  readonly window: 'none' | 'trade' | 'gamble' | 'imbue' | 'add_sockets' | 'personalize' | 'orifice'
  /** Extended window kind including `hire` and quest reward windows (`imbue`, `add_sockets`, `personalize`, `orifice`). */
  readonly activeWindow?: NpcInteractionWindow | undefined
  /** Set by S2C 0x77 action 0x10, cleared when the client sends 0x4F button 0x12. */
  readonly stashOpen: boolean
  /** Set by S2C 0x77 action 0x15 (UPDATEUI_OPENCUBE, D2Client.dll 0x6fb48070), cleared when the client sends 0x4F button 0x17. */
  readonly cubeOpen?: boolean | undefined
  /** Last raw payload from S2C 0x27 (`NPCInfo`). */
  readonly npcInfoRaw?: Uint8Array | undefined
  /** Last raw payload from S2C 0x91 (`NPCGetShow`). */
  readonly npcTalkRaw?: Uint8Array | undefined
  /** Parsed D2MessageStrc[8] entries from S2C 0x27 where stringId > 0. */
  readonly messages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
  /** All 8 raw parsed D2MessageStrc entries from S2C 0x27. */
  readonly allMessages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
  /**
   * True when the target unit carried the S2C 0x8A `wantsInteract` (overhead `!`) flag at the
   * moment the client sent `NpcInit` (0x2F) — captured before the optimistic local clear.
   * One-shot: consumed by the HUD via `consumeNpcInitWantsInteract()`.
   */
  readonly hadWantsInteract?: boolean | undefined
}

/** One S2C 0x2A NPCTransaction, numbered so the HUD can react to each reply once. */
export interface NpcTransactionRecord {
  readonly seq: number
  readonly result: number
  readonly flag: number
  readonly itemId: number
  readonly gold: number
}

export interface SpawnMissileOptions {
  readonly id?: number | undefined
  readonly classId?: number | undefined
  readonly ownerType?: UnitTypeName | undefined
  /** Raw wire `u8` owner type (`S2C 0x73 @0x19`) preserved verbatim even when > 5. */
  readonly rawOwnerType?: number | undefined
  readonly ownerId?: number | undefined
  /** 1.13c `0x73` creation flags (`0x40000021` targeted vs `0x40000001` untargeted). */
  readonly missileCreateFlags?: number | undefined
  readonly sourceSkillId?: number | undefined
  readonly skillLevel?: number | undefined
  readonly pierce?: boolean | undefined
  readonly pierceRemaining?: number | undefined
  readonly loopAnim?: boolean | undefined
  readonly maxTicks?: number | undefined
  readonly altitude?: number | undefined
  readonly verticalDescentPerTick?: number | undefined
  readonly direction?: number | undefined
  readonly initialFrame?: number | undefined
  readonly missileSeed?: D2Seed | undefined
  readonly jitterIndex?: number | undefined
  /** Explicit PATHTYPE_CHARGEDBOLT low-seed (`0x6FB23B60` / `0x6FB60290` `PATH_GetTargetX`). */
  readonly chargedBoltSeed?: number | undefined
  /** Explicit PATHTYPE_CHARGEDBOLT step cap (`0xFF` for `0x6FB60290` vs `0x4D` for `0x6FB23B60`). */
  readonly chargedBoltMaxSteps?: number | undefined
  readonly emitterKind?: 'frozenorb' | 'meteor_controller' | 'blizzard_controller' | undefined
  readonly originX?: number | undefined
  readonly originY?: number | undefined
  readonly expandSubMissiles?: boolean | undefined
  /**
   * Explicit Missiles.txt-unit velocity (missile param flag 4, e.g. CltDoFunc 25 `Vel + VelLev*lvl/8 + cltcalc1`).
   * Replaces `Vel + VelLev*lvl/8` and is not clamped by MaxVel (D2Common 0x6FDCC4C2 has no clamp).
   */
  readonly velocity?: number | undefined
  /**
   * Explicit raw fixed-point velocity before `* 75 / 100` (missile param flag `0x14` = `0x10 | 0x04`,
   * e.g. `0x6FB66BC0` ring16 passes `Param1 << 7` / `Param2 << 7` without extra `<< 8`).
   */
  readonly rawVelocity?: number | undefined
  /** Missile param flag `0x100`: ballistic lob Z trajectory (`0x6FB77C80` + initial `TrajStep` + locked dir `(tx+ty)&0x3f`). */
  readonly lob?: boolean | undefined
  /** Missile param `+0x24`: lob launch height in pixels (defaults to `0x1e` = 30 when `<= 0`, `0x6FB69AFF`). */
  readonly lobHeight?: number | undefined
  /** Optional custom 21.11 fixed-point z gravity (`[traj+0x24]`, defaults to `-0x1000` when `0`/omitted, `0x6FB77CB2..0x6FB77CC5`). */
  readonly lobAz?: number | undefined
  /** Missile param flag `0x400`: override Range/remaining frames from distance `lobFrames(dist, dwVelocity)`. */
  readonly lobClampRange?: boolean | undefined
  /** Missile param flag `0x2000`: roll random 64-way direction via `unit.seed` (`0x6FB63570`). */
  readonly randomDirection?: boolean | undefined
  /** Pin missile path direction (`#10706` + `#10520(path, 0)`). */
  readonly fixedDirection?: boolean | undefined
  /** Target unit (`pParam+0x0C`, e.g. `SKILLS_CltDo18` locked Guided Arrow / Bone Spirit). */
  readonly targetUnit?: UnitRef | undefined
  /**
   * Internal re-entry guard for `D2Client.dll 0x6FAD0180` (`MonUMod 29` multishot):
   * prevents flanking multishot copies from recursively re-dispatching `evIdx = 4`.
   */
  readonly isMultishotCopy?: boolean | undefined
  /** Missile param flag 0x4000: no CreateLight for this missile (0x6FB6365B). */
  readonly noLight?: boolean | undefined
  /**
   * 1.13c D2Client `0x6FB63441` (`dwFlags & 0x08`, `pParam+0x34`): extra SubLoop iterations added to Range
   * (`range += (subStop - subStart) * subLoopCount` when `row.subLoop !== 0`, Issue #1514).
   */
  readonly subLoopCount?: number | undefined
  /**
   * 1.13c D2Client `0x6FB63450..0x6FB6346B` (`nSlowPct` at `[esp+0x24]`): when non-zero and `!== 100`,
   * extends range by `range += Math.trunc((range * 100) / rangePct)` (SlowMissiles range compensation).
   */
  readonly rangePct?: number | undefined
  /**
   * 1.13c D2Client `0x6FB6347D` (`dwFlags & 0x200`, `pParam+0x40`): starting frame offset subtracted from
   * total lifetime (`range -= startFrameOffset`) and applied to initial `unit.frame` (Issue #1514).
   */
  readonly startFrameOffset?: number | undefined
  /**
   * 1.13c D2Client `0x6FB6348D` (`dwFlags & 0x10`, `pParam+0x38`): explicit `Activate` frame override
   * (`cltActivateTicks = range - activate`, Issue #1511).
   */
  readonly activateOverride?: number | undefined
  /** `D2Client.dll 0x6FAF0200` sinuous zigzag path seed (`#280 Royal Strike` tier 2 `royalstrikechainlightning`). */
  readonly sinuousSeed?: number | undefined
  /** When `true`, skips `PATHTYPE_CHARGEDBOLT` random walk (`0x6FB06D00` DiabWall 20% straight-line branch). */
  readonly skipChargedBoltPath?: boolean | undefined
  /** When `true`, applies `D2Common.#10647(0x0E)` + `#10334` (`PATH_ComputePathBlessedHammer` `0x6FDB6920`). */
  readonly blessedHammerPath?: boolean | undefined
  /** Explicit 3D trajectory flag bits (`gfx+0x30` `[+0x00]`). */
  readonly trajectoryFlags?: number | undefined
}

/** Structural interface implemented by `UnitMap` in `world-skill-state-tables.ts`. */
export interface ClientUnitMap extends Map<string, ClientUnit> {
  readonly castingUnits: Set<ClientUnit>
  readonly timedModeUnits: Set<ClientUnit>
  readonly activeCastOrModeUnits: Set<ClientUnit>
  readonly overheadUnits: Set<ClientUnit>
  readonly missileCount: number
  objectUnits(): readonly ClientUnit[]
  lightedObjectUnits(): ReadonlySet<ClientUnit>
  playerUnits(): readonly ClientUnit[]
  playerAndMonsterUnits(): readonly ClientUnit[]
  playersAndUnitsWithId(id: number | undefined): readonly ClientUnit[]
  get(key: string | number): ClientUnit | undefined
  has(key: string | number): boolean
}

/** Structural interface implemented by `ClientWorld`'s revision-tracked revealed-room set. */
export interface TrackedStringSetView extends Set<string> {
  revision: number
}

/** Narrow read-only world view consumed by `computeEffectiveMercenaryStats`. */
export interface MercenaryStatsWorldView {
  readonly merc: MercenaryState | null
  readonly self: SelfPlayerState
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly containers: ClientItemContainers & {
    readonly getSocketChildren?: ((itemId: number) => readonly ItemData[]) | undefined
  }
  getUnit(unitType: UnitType, id: number): ClientUnit | undefined
}

/**
 * Typed internal view of `ClientWorld` passed directly as `this` / `world` (zero wrapper
 * allocation) into companion modules under `src/client/world/`.
 */
export interface ClientWorldContext extends MercenaryStatsWorldView {
  readonly _activeChatStream: ChatLogEntry[]
  _awaitingArtisanConfirmNpcId: number | null
  readonly _changeListeners: Set<(ev: ServerEvent) => void>
  readonly _chatLog: ChatLogEntry[]
  _clockExplicit: boolean
  _clockMs: number | null
  _collisionChecker: ((subX: number, subY: number) => boolean) | null
  _collisionMaskChecker: ((subX: number, subY: number, maskBits: number) => boolean) | null
  _collisionRevision: number
  _collisionWordReader: ((subX: number, subY: number) => number | undefined) | null
  _completedSaveSeq: number
  _compressionMode: number | null
  readonly _containers: ClientInventoryManager
  _controlledUnit: { readonly unitType: UnitTypeName; readonly id: number; } | null
  _controlledUnitClassId: number
  readonly _corpses: Map<number, number>
  _cursorTargetState: { readonly itemId: number; readonly icon: number; readonly skillId: number; readonly mode: 5 | 6; readonly state: 1 | 4 | 6; }
  _deadMercNameId: number
  _deadMercReviveCost: number
  readonly _deadSoundUnitIds: Set<number>
  readonly _detachedParty: Map<number, PartyMemberState>
  _drainingQueuedUnitPacket: boolean
  _dynamicRunewordCount: number
  readonly _dynamicRunewordRecords: Map<number, RunewordTableRecord113c>
  _environmentOverrideSeq: number
  _environmentState: WorldEnvironmentState | null
  _gameFlagsInitUiSeq: number
  _gameLogonSuccessCount: number
  _gameQuestAvailability: Uint8Array<ArrayBuffer>
  _gameQuestLog: Uint16Array<ArrayBuffer>
  _gameQuests: Uint16Array<ArrayBuffer>
  _hasGameQuestAvailability: boolean
  _hasLoadedAct: boolean
  _hasPlayerQuests: boolean
  _hasQuestInfo: boolean
  readonly _ignoredPlayerIds: Set<number>
  readonly _ignoredPlayerNames: Set<string>
  _inventoryMode: number
  _isSelfDead: boolean
  _itemAcceptState: number
  _itemAcceptTargetUnitId: number
  _lastCombatSoundTick: number
  _lastCompletedSave: Uint8Array<ArrayBufferLike> | null
  _lastCompletedSaveValidD2s: boolean
  _lastGlobalNeutralSoundTick: number
  _lastLocalCastAtMs: number
  _lastLocalCastSkillId: number
  _lastLogoutErrorCode: number | null
  _lastLogoutReason: number | null
  _lastNpcTransaction: NpcTransactionRecord | null
  _lastQuestQolHint: { readonly text: string; readonly atMs: number; } | null
  _lastSelfDriftCheck: { readonly serverX: number; readonly serverY: number; readonly clientX: number; readonly clientY: number; readonly targetX: number; readonly targetY: number; readonly threshold: number; readonly flag: 0 | 1 | 2; readonly drifted: boolean; } | null
  _levelItemSkillRefreshSeq: number
  _loadDoneSeq: number
  _merc: MercenaryState | null
  readonly _mercHireList: MercHireEntry[]
  _missileCollisionChecker: ((subX: number, subY: number, collideType: number) => boolean) | null
  readonly _monsterPreloadRequests: number[]
  readonly _monsters: Map<number, ClientUnit>
  _nearRoomObjectFinder: ((subX: number, subY: number, classId: number) => ClientUnit | null) | null
  _nextChatEntryId: number
  _nextMissileId: number
  _nextOverlayId: number
  _notedCommands: WeakSet<object>
  readonly _npcInfoByUnitId: Map<number, { readonly npcInfoRaw?: Uint8Array | undefined; readonly messages?: readonly { readonly menu: number; readonly stringId: number; }[] | undefined; readonly allMessages?: readonly { readonly menu: number; readonly stringId: number; }[] | undefined; }>
  _npcInteraction: NpcInteractionState
  _npcMessageList: readonly { readonly menu: number; readonly stringId: number; }[] | null
  _npcShopAbortCount: number
  _npcShopCooldownUntilMs: number
  _npcShopLastAbortMs: number
  _npcShopLastSendMs: number
  _npcShopPendingTx: { readonly awaitingRemoval: boolean; readonly result: number; readonly itemId: number; }
  _npcShopRefreshSeq: number
  readonly _npcTalkFlagsByAct: Map<number, Uint16Array<ArrayBufferLike>>
  _npcTransactionSeq: number
  readonly _npcWelcomeBackFlags: Set<number>
  _objectSpeechDialog: ObjectSpeechDialogState | null
  _objectSpeechDialogSeq: number
  readonly _party: Map<number, PartyMemberState>
  readonly _pendingBeltPickupItemIds: Set<number>
  _pendingCursorItemAssign: { readonly cancelled: boolean; readonly icon: number; readonly itemId: number; readonly skillId: number; readonly autoOpenInventory: boolean; readonly itemFound: boolean; } | null
  readonly _pendingEntityUpdateRequests: { readonly unitType: number; readonly id: number; }[]
  _pendingGambleBuyCount: number
  readonly _pendingGambleIdentifyItemIds: number[]
  _pendingMeleeAttack: { readonly skillId: number; readonly hand: "left" | "right"; readonly target: UnitRef; readonly startedAtMs: number; } | null
  readonly _pendingMercStats: Map<number, Map<number, number>>
  _pendingQuest50Effects: Quest50SideEffects | null
  _pendingQuest5DEffects: Quest5DSideEffects | null
  _pendingQuestObjectInteract: { readonly objectId: number; readonly classId: number; readonly mode: number; readonly sentAtMs: number; } | null
  _pendingQuestOpenUiIds: readonly number[] | null
  _pendingQuestUiConflictPolicy: ((openUiId: number) => number) | null
  _pendingSkillFallback0x6FAC9030: { readonly hand: "left" | "right"; readonly skillId: number; readonly itemGuid: number; } | null
  _pendingTradeOpenUiIds: readonly number[] | null
  readonly _pendingTradeReplies: { readonly buttonId: number; readonly amount: number; readonly preserveTradeState7?: boolean | undefined; }[]
  _pendingTradeSpeechOpen: boolean
  _pendingTradeUiConflictPolicy: ((openUiId: number) => number) | null
  _pendingTradeUiEffects: { readonly uiCloseIds: readonly number[]; readonly uiCancelNpc: boolean; } | null
  readonly _pendingWantsInteractUnitIds: Set<number>
  _petHostilityRefreshSeq: number
  readonly _pets: Map<number, RosterPetState>
  readonly _playerPathUnits: Map<number, PathUnit>
  readonly _playerRelations: Map<number, Map<number, number>>
  readonly _portals: Map<number, PortalState>
  _pre0x28WantsInteractUnitId: number | null
  _predictedSelfAuraState: number | null
  _questFxSeed: D2Seed
  _questHistory: Uint8Array<ArrayBuffer>
  _questItemState: Uint16Array<ArrayBuffer>
  readonly _questLog: QuestLogState
  _questStatus: { readonly questId: number; readonly alertFlags: number; readonly filterStatus: number; readonly extra: number; } | null
  _quests: Uint16Array<ArrayBuffer>
  readonly _queuedUnitPacketDrainListeners: Set<(unit: ClientUnit, ev: QueuedUnitPacket113c) => void>
  _remoteEquipmentRecalcSeq: number
  _revealedAreaIdsCache: number[] | null
  readonly _revealedRoomSeeds: Map<string, { readonly areaId: number; readonly tileX: number; readonly tileY: number; subX: number; subY: number; subW: number; subH: number; readonly seed: D2SeedStrc; seededFromDrlg: boolean; }>
  readonly _revealedRooms: TrackedStringSetView
  _rosterSortSeq: number
  _s2cReplayShopOpen: boolean
  _saveChunkBuf: Uint8Array<ArrayBufferLike> | null
  _saveChunkOffset: number
  _saveChunkTotalSize: number
  _screenShake: ScreenShakeState
  _screenShakeSoundActive: boolean
  _screenShakeSoundUnitId: number
  _screenShakeSoundVol: number
  readonly _self: MutableSelfPlayerState
  _selfLocomotionAnimSpeed256: number | undefined
  _serverConnected: boolean
  readonly _setBonusStatesByPlayerId: Map<number, Set<number>>
  _simTimeMs: number
  _skillDelayDurationMs: number
  _skillDelayUntilMs: number
  readonly _soundLoopObjectIds: Set<number>
  readonly _soundMissileIds: Set<number>
  readonly _soundRequests: WorldSoundRequest[]
  _specialQuestEvent: number
  _speechPendingCount: number
  readonly _squelchedPlayerIds: Set<number>
  readonly _squelchedPlayerNames: Set<string>
  _standaloneObjectBanner: StandaloneObjectBannerState | null
  _standaloneObjectBannerSeq: number
  _tickAccumulatorMs: number
  readonly _tickPhaseBuckets: [ClientUnit[], ClientUnit[], ClientUnit[], ClientUnit[], ClientUnit[], ClientUnit[], ClientUnit[], ClientUnit[]]
  _tileMaterialGetter: ((subX: number, subY: number) => number) | null
  _timeMs: number
  readonly _trade: TradeSessionState
  _tradeIncomingBlocked: boolean
  readonly _units: ClientUnitMap
  _unloadStartedAtMs: number | null
  _unloading: boolean
  _waitingForSkillUpdate: boolean
  _warpFadeUntilMs: number
  _waypointMenuSeq: number
  _waypointOpen: boolean
  _waypointUnitId: number | null
  readonly _waypoints: Set<number>
  act: number
  apply(rawEv: ServerEvent | Record<string, unknown>, nowMs?: number): void
  applyServerSkillHotkey0x6FB5C6D0(slot: number, hand: "left" | "right", skill: number, itemId?: number): void
  applySkillCastToUnit(unit: ClientUnit, skillId: number, targetX: number, targetY: number, skillLevel?: number, spawnVisuals?: boolean, nowMs?: number, itemOrigin?: boolean): void
  applyUnitModeImmediate(unit: ClientUnit, ev: Extract<ServerEvent, { readonly type: "UnitMode"; }>, nowMs?: number): void
  areaId: number
  arenaFlags: number
  armNpcTransactionWait113c(nowMs?: number, hardTimeoutMs?: number): void
  armWorldstoneShake(): void
  assignSkillHotkey(slot: number, hand: "left" | "right", skill: number, itemId?: number): void
  attachServerOverlay(unit: ClientUnit, overlayIndex: number, opts?: { readonly startFrameJitter?: number | undefined; readonly animRateJitter?: number | undefined; }): ClientUnitOverlay | undefined
  attachUnitOverlay(unit: ClientUnit, overlayToken: string, loop?: boolean, opts?: { readonly startFrameJitter?: number | undefined; readonly animRateJitter?: number | undefined; }): ClientUnitOverlay
  checkCollisionMask0x6FD9C9D0(subX: number, subY: number, maskBits: number): boolean
  checkPendingMeleeAttack(nowMs?: number, selfXOverride?: number, selfYOverride?: number): boolean
  clearNpcTransactionWait113c(): void
  clearObjectCollisionFootprint(unitKey: string): void
  clearObjectNpcInteraction(unitId?: number): void
  clearScreenShake(): void
  clearSubTileCollisionPattern113c(subX: number, subY: number, pattern: number, mask: number, fromX?: number, fromY?: number): boolean
  clearUnitCastState(unit: ClientUnit): void
  clientExpansion: boolean
  closeCancelablePanels(): void
  readonly containers: ClientItemContainers
  deferUnitPackets113c: boolean
  difficulty: 0 | 1 | 2
  emitMissileImpactSound(opts: { readonly missileId?: number | string | undefined; readonly entityId?: number | undefined; readonly x?: number | undefined; readonly y?: number | undefined; readonly prog?: boolean | undefined; }): void
  emitMissileSpawnSound(opts: { readonly missileId?: number | string | undefined; readonly entityId?: number | undefined; readonly x?: number | undefined; readonly y?: number | undefined; }): void
  emitMonsterModeSound(unit: ClientUnit, rawMode: number, skillId?: number): void
  emitSkillCastSound(opts: { readonly skillId?: number | undefined; readonly charclass?: string | number | undefined; readonly x?: number | undefined; readonly y?: number | undefined; readonly unitId?: number | undefined; readonly local?: boolean | undefined; readonly unitType?: UnitType | undefined; readonly itemOrigin?: boolean | undefined; }): void
  emitSkillKeyframeSound(opts: { readonly skillId?: number | undefined; readonly flag?: number | undefined; readonly x?: number | undefined; readonly y?: number | undefined; readonly unitId?: number | undefined; readonly local?: boolean | undefined; readonly weaponSoundId?: number | undefined; readonly unitType?: UnitType | undefined; }): void
  emitUnitDeathSound(opts: { readonly unitType?: number | string | undefined; readonly unitId?: number | undefined; readonly classId?: number | undefined; readonly soundId?: number | undefined; readonly x?: number | undefined; readonly y?: number | undefined; }): void
  enqueueUnitPacket113c(unitType: UnitType, unitId: number, ev: QueuedUnitPacket113c): boolean
  ensureUnit(unitType: UnitType, id: number): ClientUnit
  ensureWorldOrGroundUnit(unitType: UnitType, id: number): ClientUnit | undefined
  expansion: boolean
  expireCastStates(nowMs?: number, dtMs?: number): void
  frameCount: number
  gameType: number | undefined
  getPlayerDisplayName(unitId: number): string | undefined
  getRevealedAreaIds(): number[]
  getRevealedRoomRects(): readonly { readonly areaId: number; readonly subX: number; readonly subY: number; readonly subW: number; readonly subH: number; }[]
  getSelfWeaponRangeAdder(): number
  getSubTileCollisionWord113c(subX: number, subY: number, fromX?: number, fromY?: number): number
  getUnit(unitType: UnitType, id: number): ClientUnit | undefined
  getUnitSizeX(unit: ClientUnit): number
  getUnitsByType(unitType: UnitType): ClientUnit[]
  hardcore: boolean
  hasActiveMonsterNpc(hcIdx: number): boolean
  hasCollisionData(): boolean
  readonly hasRevealedTownRoom: boolean
  initMonsterPaletteIndex(unit: ClientUnit): void
  invalidatePlayerLightCache(): void
  isCrossbowEquipped(caster: ClientUnit): boolean
  isFriendlyOrNonHostileMonster(m: ClientUnit, ignoreDead?: boolean): boolean
  isOwnMercUnitId(unitId: number): boolean
  isOwnPetUnitId(unitId: number): boolean
  isOwnRosterMercUnitId(unitId: number): boolean
  isPetHostileToLocal0x6FAD1B10(unitId: number): boolean
  isPlayerIgnored(unitIdOrName?: number | string, charName?: string): boolean
  isPlayerSquelched(unitIdOrName?: number | string, charName?: string): boolean
  isSelectedSkillFromItem(isRight: boolean): boolean
  readonly isSelfDead: boolean
  isSelfMeleeSkill(skillId: number): boolean
  isSpeechPlaying(): boolean
  isSubTileBlocked(subX: number, subY: number, dynamicMask?: number): boolean
  isSubTileBlockedByMask113c(subX: number, subY: number, mask: number, fromX?: number, fromY?: number): boolean
  isSubTileMissileBlocked(subX: number, subY: number, collideType?: number, missileSize?: number): boolean
  isTargetInSelfMeleeRange(targetUnit: ClientUnit, selfXOverride?: number, selfYOverride?: number): boolean
  ladder: boolean
  lang: "CHI" | "ENG"
  lastRttMs: number | null
  loading: boolean
  mapSeed: number
  markNpcIntroPlayed(_act: number, npcIndexOrHcIdx: number): void
  readonly merc: MercenaryState | null
  noteNpcShopTxAbort(nowMs?: number): void
  readonly npcMotion: NpcMotion
  objectSeed: number
  onPlayerRoomChanged0x6FACBE90(levelId: number, roomLosDraw?: boolean): void
  popupHirelingDisabled: boolean
  pruneNonSelfUnitsOnAreaTransition(): void
  pruneUnitsInHiddenRoom(tileX: number, tileY: number, subW?: number, subH?: number): void
  pushSoundRequest(req: WorldSoundRequest): void
  queryTileFootstepMaterial(subX: number, subY: number): number | undefined
  questLogSpeaking113c: boolean
  recalcSelfEquipment(): void
  reconcileNpcPlaceholderObjects(hcIdx: number): void
  reconcileOwnMercOwnerAndPosition(selfX: number, selfY: number): void
  recordIncomingWhisperTarget(target: string | null | undefined): void
  recordOutgoingWhisperTarget(target: string | null | undefined): void
  refreshSelfEquipmentCaches(): void
  refreshSelfLocomotionAnimSpeed(): void
  removePaladinAuraStatesAndOverlays(unit?: ClientUnit, isSelf?: boolean): void
  requestMonsterPreload(classId: number): void
  resetNihlathakIdleTimer113c(): void
  resolveAreaFromRevealedRooms(subX: number, subY: number): number
  resolveCastActionFrameDelayMs(unit: ClientUnit, mode: number, skillId: number, _seqNum: number, stepSpeed256: number, durationMs: number): number
  resolveEventNowMs(nowMs?: number): number
  resolveKnownMonsterClassId(id: number): number
  resolveNearRoom0x6FAB1400(fromX: number, fromY: number, x: number, y: number): { readonly fromArea: number; readonly targetArea: number; }
  resolvePathUnitForNpcMotion(unitType: number, unitId: number): PathUnit | null
  resolvePlayerActiveEquipment(unitId: number, isSelf: boolean): Iterable<ItemData> | undefined
  resolvePlayerAnimSpeed(modeOrClipKey: number | string, unitId?: number, skillId?: number, excludingShrineSkill?: boolean): CharacterAnimSpeedParams
  resolvePlayerSetBonusStats(unitId?: number): readonly ItemStat[]
  resolvePlayerVelocityStat67(unitId?: number, excludingShrineSkill?: boolean): number
  seedUnitFromActiveRoom(unit: ClientUnit, existed: boolean): void
  readonly self: SelfPlayerState
  selfId: number
  setRevealedRoomSeed(areaId: number, tileX: number, tileY: number, roomInitSeed: number, subX?: number, subY?: number, subW?: number, subH?: number, seededFromDrlg?: boolean): void
  setSubTileCollisionPattern113c(subX: number, subY: number, pattern: number, mask: number, fromX?: number, fromY?: number): boolean
  readonly skillHotkeys: Map<number, { hand: "left" | "right"; skill: number; itemId?: number; }>
  skipRemoteUnitStep: boolean
  skipSelfTurnStep: boolean
  sortRoster0x6FB4DA70(): void
  spawnCairnSkyBolt(x: number, y: number, parent: ClientUnit): ClientUnit
  spawnCompellingOrbMist(orb: ClientUnit): ClientUnit
  spawnHoradricStaffChild(spawn: HoradricStaffSpawn, staff: ClientUnit): ClientUnit
  spawnMartialArtsReleaseTier(unit: ClientUnit, skillId: number, tier: number, targetX: number, targetY: number, target?: ClientUnit | null, skillLevel?: number): boolean
  spawnMissileByKey(missileKey: string, startX: number, startY: number, targetX: number, targetY: number, opts?: SpawnMissileOptions): ClientUnit
  spawnMissilesForSkill(caster: ClientUnit, skillId: number, targetX: number, targetY: number, skillLevel?: number, isSecondHand?: boolean, triggerParam?: number, emitDoSoundBeforeTail?: boolean): boolean
  spawnMonsterModeMissile(unit: ClientUnit, mode?: number, targetX?: number, targetY?: number): ClientUnit | undefined
  startScreenShake(sustainMs: number, amplitude: number, rampUpMs?: number, rampDownMs?: number): void
  stepDiscreteSimulationTick(_tickDtMs?: number, nowMs?: number): void
  stepMissileUnit(unit: ClientUnit): void
  syncClientUnitFromNpcMotion(npcUnit: NpcMotionUnit, prevNpcMode?: number, animRestarted?: boolean): void
  syncPlayerSetBonusStates(unitId?: number): void
  syncPlayerTownModes(): void
  syncSelfRightHandAuraState(skillId: number): void
  testPlayerRelationBit(srcId: number, dstId: number, mask: number): boolean
  triggerMissileImpact(missile: ClientUnit, hitX: number, hitY: number, isWallHit: boolean, hitUnit?: ClientUnit): boolean
  triggerMonsterDeathFx(unit: ClientUnit): void
  triggerMonsterGetHitFx(unit: ClientUnit): void
  updateAllPassiveSkills0x6FDA2AE0(unit: ClientUnit, isSelf: boolean, excludingShrineSkill?: boolean): void
  updateObjectCollisionFootprint(unit: ClientUnit, forceClearDoorCollision?: boolean): void
  updateScreenShake(): void
  updateWorldstoneShakeTrigger(levelId: number): ClientUnit | undefined
  viewportHeight: number
  viewportWidth: number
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
  isWalkableSubTile?: ((subX: number, subY: number) => boolean) | undefined
}
