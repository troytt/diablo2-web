/**
 * Pure type-only leaf host context extending `ClientWorldContext`.
 */

import type { PathUnit } from '../../../common/path/index.ts'
import type { D2SeedStrc } from '../../../common/rng/d2-rng.ts'
import type { ItemStat, UnitRef } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import type { ChatLogEntry, ClientWorldContext, PartyMemberState } from '../world-context.ts'
import type { RevealedRoomRectEntry } from './tracked-string-set.ts'

export type TickPhaseBuckets = [
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
]

export interface RevealedRoomSeedEntry {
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

export interface QuestStatusState {
  readonly questId: number
  readonly alertFlags: number
  readonly filterStatus: number
  readonly extra: number
}

export interface PendingTradeUiEffects {
  readonly uiCloseIds: readonly number[]
  readonly uiCancelNpc: boolean
}

export interface PendingTradeReply {
  readonly buttonId: number
  readonly amount: number
  readonly preserveTradeState7?: boolean | undefined
}

export interface PendingQuestObjectInteractState {
  readonly objectId: number
  readonly classId: number
  readonly mode: number
  readonly sentAtMs: number
}

export interface CursorTargetState {
  readonly itemId: number
  readonly icon: number
  readonly skillId: number
  readonly mode: 5 | 6
  readonly state: 1 | 4 | 6
}

export interface LastSelfDriftCheckState {
  readonly serverX: number
  readonly serverY: number
  readonly clientX: number
  readonly clientY: number
  readonly targetX: number
  readonly targetY: number
  readonly threshold: number
  readonly flag: 0 | 1 | 2
  readonly drifted: boolean
}

interface NpcMessageEntry {
  readonly menu: number
  readonly stringId: number
}

export interface NpcInfoCacheEntry {
  readonly npcInfoRaw?: Uint8Array | undefined
  readonly messages?: readonly NpcMessageEntry[] | undefined
  readonly allMessages?: readonly NpcMessageEntry[] | undefined
}

export interface NpcShopPendingTxState {
  readonly awaitingRemoval: boolean
  readonly result: number
  readonly itemId: number
}

export interface PendingCursorItemAssignState {
  readonly cancelled: boolean
  readonly icon: number
  readonly itemId: number
  readonly skillId: number
  readonly autoOpenInventory: boolean
  readonly itemFound: boolean
}

export interface ObjectCollisionFootprint {
  readonly keys: readonly number[]
  readonly coords: readonly (readonly [number, number])[]
  readonly setBits: number
  readonly clearBits: number
}

export interface PendingMeleeAttackState {
  readonly skillId: number
  readonly hand: 'left' | 'right'
  readonly target: UnitRef
  readonly startedAtMs: number
}

export interface PendingSkillFallbackState {
  readonly hand: 'left' | 'right'
  readonly skillId: number
  readonly itemGuid: number
}

export interface SetBonusStatsCacheEntry {
  isSelf: boolean
  containersRev: number
  containersHudRev: number
  remoteSeq: number
  weaponSet: 0 | 1
  equipRecalcSeq: number
  itemStatSyncSeq: number
  deactivatedHash: number
  equipHash: number
  stats: readonly ItemStat[]
}

export interface PlayerFadedCacheEntry {
  isSelf: boolean
  unitStatsRev: number
  selfStatsRev: number
  containersRev: number
  containersHudRev: number
  socketsSize: number
  remoteSeq: number
  weaponSet: 0 | 1
  equipHash: number
  setBonusStats: readonly ItemStat[]
  faded: boolean
}

interface SelfMoveVelocityModifiers {
  readonly fasterRunWalkPercent: number
  readonly skillVelocityPercent: number
  readonly armorSpeedPenaltyPercent: number
  readonly slowPercent: number
  readonly staminaExhausted?: boolean | undefined
}

export interface SelfMoveVelCacheEntry {
  selfUnitId: number
  unit: ClientUnit | undefined
  containersRev: number
  containersHudRev: number
  equipSize: number
  invSize: number
  socketsSize: number
  weaponSet: 0 | 1
  level: number
  charClass: number | null
  selfStatsRev: number
  hasStaminaInit: boolean
  staminaExhausted: boolean
  skill148: number | undefined
  skillEntry148: unknown
  skillEntry148Base: unknown
  skillEntry148Bonus: unknown
  unitStatsRev: number
  unitStateRev: number
  unitMode: number | undefined
  unitVelPct: number | undefined
  unitEquipSeq: number
  unitStatSyncSeq: number
  deactivatedHash: number
  selfStatesSig: number
  setBonusStats: readonly ItemStat[]
  result: SelfMoveVelocityModifiers
}

export interface SelfLocomotionCacheEntry {
  unit: ClientUnit
  mode: number
  velPct: number | undefined
  classId: number
  unitStatsRev: number
  unitStateRev: number
  unitEquipSeq: number
  unitStatSyncSeq: number
  deactivatedHash: number
  containersRev: number
  containersHudRev: number
  equipSize: number
  invSize: number
  socketsSize: number
  weaponSet: 0 | 1
  level: number
  charClass: number | null
  selfStatsRev: number
  selfStatesSig: number
  skill148: number | undefined
  skillEntry148: unknown
  skillEntry148Base: unknown
  skillEntry148Bonus: unknown
  setBonusStats: readonly ItemStat[]
}

export interface PlayerLightCacheEntry {
  atMs: number
  sig: string
  radius: number
  color: number
}

/**
 * Pure type-only extension of `ClientWorldContext` exposing `ClientWorld`'s internal host fields
 * and methods (passed directly as `this` with zero wrapper allocation).
 */
export interface ClientWorldHostContext extends ClientWorldContext {
  _areaId: number
  _closeCancelablePanelsSeq: number
  _collisionContextGetter: (() => unknown) | null
  _collisionContextKey: unknown
  _equipmentRecalcSeq: number
  _eventRevision: number
  _hasRevealedTownRoom: boolean
  _isSpeechPlayingGetter: (() => boolean) | null
  _lastOutgoingWhisperTarget: string | null
  _lastRoomChangeAreaId: number
  _lastWhisperTarget: string | null
  _nihlathakIdleArmed: boolean
  _nihlathakIdleDeadlineMs: number
  _nihlathakIdlePlayed: boolean
  _npcTxnHardTimeoutMs: number
  _npcTxnWaitActive: boolean
  _pendingCloseCancelablePanels: boolean
  _revealedRoomsIndexRev: number
  _revealedRoomsIndexedSeedRev: number
  _revealedRoomsSeedRev: number
  _roomLosDrawFlag: boolean
  _selfLocomotionCache: SelfLocomotionCacheEntry | null
  _selfMoveVelCache: SelfMoveVelCacheEntry | null
  _smoothingSnapKeysTick: number
  _wasPlayerInTown: boolean
  _worldstoneShakeArmed: boolean
  _worldstoneShakeSpawned: boolean
  addLocalSystemMessage(text: string, color?: number, nowMs?: number, silent?: boolean): ChatLogEntry
  clearSubTileCollisionBits(subX: number, subY: number, mask: number): void
  computePlayerLightColor(unitId: number): number
  computePlayerLightRadiusBonus(unitId: number): number
  findRosterEntry(unitId: number): PartyMemberState | undefined
  getPlayerRelationFlags(srcId: number, dstId: number): number
  hasLiveBaalThroneClientMonster113c(): boolean
  isSkillOnCooldown(skillId: number, nowMs?: number): boolean
  readonly _dynamicSubTileCollisionBits: Map<number, number>
  readonly _explicitBlockedBits: Map<number, number>
  readonly _npcGreetingConsumedIds: Set<number>
  readonly _npcIntroPlayedIds: Set<number>
  readonly _npcWelcomeBackConsumedIds: Set<number>
  readonly _objectCollisionFootprints: Map<string, ObjectCollisionFootprint>
  readonly _overrideClearBits: Map<number, number>
  readonly _overrideSetBits: Map<number, number>
  readonly _playerFadedCache: Map<number, PlayerFadedCacheEntry>
  readonly _playerLightCache: Map<number, PlayerLightCacheEntry>
  readonly _revealedRoomEntries: RevealedRoomRectEntry[]
  readonly _revealedRoomSpatialBuckets: Map<number, RevealedRoomRectEntry[]>
  readonly _setBonusStatsCache: Map<number, SetBonusStatsCacheEntry>
  readonly _smoothingSnapKeys: Set<string>
  readonly _staticPathUnits: Map<number, PathUnit>
  readonly collisionRevision: number
  readonly remoteEquipmentRecalcSeq: number
  setPlayerIgnored(unitId: number, ignored: boolean): void
  setPlayerSquelched(unitId: number, squelched: boolean): void
  setSubTileCollisionBits(subX: number, subY: number, mask: number): void
}
