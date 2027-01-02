/**
 * Pure 1:1 `D2Game.dll` v1.13c Blood Moor wilderness monster population,
 * region density (`REGPOP`), outfit variation (`MONREG`), object/shrine seeding,
 * unit seed stepping, and Fallen/Fetish party spawn routines for `[K1]`.
 *
 * Every `@va`-annotated export is a direct instruction-faithful translation of
 * its corresponding `D2Game.dll` v1.13c machine-code routine operating on
 * `Memory113c` (`SparseMemory113c`).
 */

import {
  COLLISION_CheckMaskWithPattern1_113c,
  COLLISION_CheckMaskWithSizeXY113c,
  COLLISION_CheckSubtileMask113c,
  COLLISION_FindFreePosition113c,
  COLLISION_SetMaskWithPattern113c,
  COLLISION_SetMaskWithSizeXY113c,
} from '../common/collision.ts'
import { UNITS_SetObjectShrineTxt113c } from '../common/composit.ts'
import { DRLG_GetActNoFromLevelId113c } from '../common/drlg/drlg.ts'
import { SEED_GenerateLoopSeed113c } from '../common/drlg/drlg-grid.ts'
import { UNITS_GetMonStats2ComponentChoice113c } from '../common/drlg/out-jung.ts'
import { D2CMP_10051_GetTileFlags113c } from '../common/drlg/room-tile.ts'
import {
  DUNGEON_FindFreeSpawnPositionInLevel113c,
  DUNGEON_FindLevelSpawnRoom113c,
  DUNGEON_CountNonPresetRoomsInLevel113c,
  DUNGEON_GetAdjacentRoomsListFromRoom113c,
  DUNGEON_GetFloorTilesFromRoom113c,
  DUNGEON_GetLevelIdFromRoom113c,
  DUNGEON_GetLevelIdIfNotHidden113c,
  DUNGEON_GetLogicalRoomField30_113c,
  DUNGEON_GetRoomCoordListFromSubtile113c,
  DUNGEON_GetRoomCoordListIndexAtSubtile113c,
  DUNGEON_GetRoomCoordinates113c,
  DUNGEON_IncreaseRoomPlayerCount113c,
} from '../common/dungeon.ts'
import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import {
  D2COMMON_SGPT_DATATABLES_VA_113C,
  D2CommonAssertError,
} from '../common/inline-helpers.ts'
import { mulDiv113c } from '../common/int-math.ts'
import { INVENTORY_AllocInventory113c, INVENTORY_FreeInventory113c } from '../common/inventory.ts'
import {
  ITEMMODS_ApplyPropertyById113c,
  ITEMS_AllocItemData113c,
  ITEMS_GetBaseCode113c,
  ITEMS_GetBodyLocation113c,
  ITEMS_GetItemSeed113c,
  ITEMS_GetOwnerGuid113c,
  ITEMS_InitItemSeed113c,
  ITEMS_SetBodyLocation113c,
  ITEMS_SetOrClearCommandFlags113c,
  ITEMS_SetOwnerGuid113c,
} from '../common/items.ts'
import {
  DATATBLS_GetItemsTxtRecordMemPort113c,
  INVENTORY_GetItemFromBodyLocMemPort113c,
  STATLIST_GetStatListFromUnitAndStateMemPort113c,
} from '../common/k0-d2common-memports.ts'
import { MONSTERS_GetHirelingTypeId113c } from '../common/missile.ts'
import {
  PATH_AllocDynamicPath113c,
  PATH_GetPosX113c,
  PATH_GetPosY113c,
  PATH_GetTargetTypeAndId113c,
  PATH_GetTargetUnit113c,
  PATH_MarkUnitDeadCollision113c,
  PATH_RefreshUnitCollisionPattern113c,
  PATH_RemoveUnitCollisionFootprint113c,
  PATH_SetCollisionMask113c,
  PATH_SetTargetUnit113c,
  PATH_SetUnitCollisionPattern113c,
  PATH_SetVelocity113c,
} from '../common/path.ts'
import { OBJECTS_OperateGoldChestOrPile_6FC4F580_113c } from './k2-w4b1-113c.ts'
import { SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c } from './k2-w5b9-113c.ts'
import { UNITS_InitStaticPathCoords113c } from '../common/quest-record.ts'
import {
  SKILLS_AllocSkillList113c,
  SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c,
  SKILLS_RefreshPassiveAuraSkills113c,
  SKILLS_SetSkillLevelOnUnit113c,
  SKILLS_SetSkillSlotIndex113c,
} from '../common/skills.ts'
import {
  DATATBLS_CalculateMonsterStatsByLevel113c,
  DUNGEON_GetRoomTileSubtypesPtr113c,
  MONSTERS_ApplyClassicConversionStats113c,
  STATES_CheckState113c,
  STATES_ClearGfxStateFlag113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_AllocList113c,
  STATLIST_CheckUnitStatListFlag100113c,
  STATLIST_ClearMonsterSkillIconStatList113c,
  STATLIST_CreateEx113c,
  STATLIST_FreeModStats113c,
  STATLIST_GetStatValue113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
} from '../common/statlist.ts'
import {
  ANIMSEQ_GetUnitSeqRecordPtr113c,
  DATATBLS_GetObjectsTxtRecord113c,
  UNITROOM_AddUnitToRoom113c,
  UNITROOM_RefreshUnit113c,
  UNITROOM_SortUnitListByY113c,
  UNITS_AllocStaticPath113c,
  UNITS_ClearGfxStateFlags113c,
  UNITS_GetAnimDataRecord113c,
  UNITS_GetRoom113c,
  UNITS_InitSkillAnimSequence113c,
  UNITS_SetCollisionMaskAtCoords113c,
  UNITS_SetPathRoomRefreshFlag113c,
  UNITS_SetRoom113c,
  UNITS_SetUnitAnimMode113c,
  UNITS_UpdateAnimFrame113c,
  UNIT_Alloc113c,
} from '../common/unit.ts'
import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { SEED_InitLowSeed113c, SEED_InitSeed113c, seedRoll, type D2SeedStrc } from '../prng.ts'
import {
  DATATBLS_GetLevelMonsterLevel113c,
  DATATBLS_GetMonLvlTxtRecord113c,
  DATATBLS_GetObjGroupTxtRecord113c,
  DATATBLS_GetObjGroupTxtRecordCount113c,
  DATATBLS_UnusedStub10182_113c,
  MONSTERS_IsDead113c,
} from '../tables/datatbls-113c.ts'
import { DUNGEON_GameTileToSubtileCoords113c } from '../tables/field-tbls-113c.ts'
import { hydrateD2CommonItemStaticTables113c } from '../tables/item-datatbls-113c.ts'
import { hydratePhase2dStaticTablesAndBss113c } from '../tables/phase2d-datatbls-113c.ts'
import { DATATBLS_GetLevelsTxtRecord113c } from '../tables/lvl-tbls-113c.ts'
import { DATATBLS_GetMonsterChainInfo113c } from '../tables/monster-tbls-113c.ts'
import {
  AIGENERAL_InitBossGroup113c,
  AIGENERAL_LinkMinionToLeader113c,
  AI_LookupDispatchTableRow113c,
  D2GAME_MONSTER_AI_TABLE_VA_113C,
  D2GAME_SPECIAL_AI_TABLE_VA_113C,
  MONSTER_InitModeChangeStrc113c,
  SUNITDMG_FreeAttackerCombatList113c,
} from './ai-fallen-113c.ts'
import { QUESTS_CountLivingUnitsInRoomCallback113c } from './a1c-post150-f150-f276-113c.ts'
import {
  AIGENERAL_FlushAllAiCommands113c,
  UNIT_FreeEventNotifyList113c,
} from './boot-init-gap-a-113c.ts'
import {
  D2GAME_ARENA_ClearPlayerArenaFlags113c,
  D2GAME_ARENA_FindPlayerSlotByUnit113c,
  D2GAME_INVENTORY_DestroyUnitInventoryItems113c,
  D2GAME_SUNIT_IterateAllLivingPlayers113c,
} from './boot-init-gap-b-113c.ts'
import { MONSTER_StartMode113c } from './combat-a1c-113c.ts'
import { SUNIT_GetNewUnitId113c, SUNIT_GetServerUnit113c, SUNIT_InsertServerUnit113c } from './game-strc.ts'
import { AIINIT_SpawnerResetFrameTimers113c } from './k2-combat-core-w1-113c.ts'
import {
  AI_InitBaalMinionSpawnState113c,
  AI_InitMonsterClearAiParam3_113c,
  AI_InitMonsterResetAiStateNeg1_113c,
  AI_InitMonsterSkillDelayFrame113c,
  AI_InitShadowMasterSkillSlot113c,
} from './k2-items-tc-w1-113c.ts'
import { QUESTS_AttachQuestToUnit_6FC53F80_113c } from './k2-laneJ-0x6fc4-w1-113c.ts'
import { ITEMS_InitItemUnit_6FC30160_113c } from './k2-real-itemdrop-113c.ts'
import { MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c } from './k2-w2b1-113c.ts'
import { QUESTS_AttachUnitToQuest_6FC55890_113c } from './k2-w3b3-113c.ts'
import {
  MONAI_ClearAiControlParam0_6FCC3980_113c,
  MONAI_InitAiControlAip3AndRandomParity_6FCC3C30_113c,
  MONAI_InitAiControlDefaultParams_6FCC3990_113c,
  MONAI_InitAiControlFrameAndMinusOne_6FCC39B0_113c,
  MONAI_NoOpRet4_6FCC3880_113c,
  MONAI_NoOpRet4_6FCC3920_113c,
  MONAI_NoOpRet4_6FCC3930_113c,
  MONAI_RecordPathTargetInteractByUnitType_6FCC5AC0_113c,
} from './k2-w2b5-113c.ts'
import {
  AI_InitBaalThroneTentaclePositionDelta_6FC359B0_113c,
  ITEMS_CreateGoldPileInRoomAtCoords_6FC320E0_113c,
} from './k2-w3b1-113c.ts'
import {
  AI_InitSummonSkillLevelAndBasicAttack_6FCC4260_113c,
  AI_SyncSummonSkillLevelFromOwner_6FCC4450_113c,
} from './k2-w4b6-113c.ts'
import { MONAI_InitShadowMasterClassSkills_6FCC4320_113c } from './k2-w6b2-113c.ts'
import { NET_BroadcastSystemChatMessage_6FCEBE70_113c } from './k2-w6b3-113c.ts'
import { MONSTER_SpawnAndEquipMonEquipRecordItem_6FCCFCE0_113c } from './k2-w8b2-113c.ts'
import { PETS_RecalcAndClampAllPlayerPetCountsFromSkills_6FCB6FA0_113c } from './k2-w9b1-113c.ts'
import { SKILLS_EquipSummonedPetItems_6FD0E6F0_113c } from './k2-w9b2-113c.ts'
import { MONSTER_SpawnUniqueBossWithChampionMinionPack_6FC679B0_113c } from './k2-w12b1-113c.ts'
import { OBJECTS_InitObjectUnit113c } from './objects-populate-113c.ts'
import { SUNIT_IsDeadOrDying113c, UNITS_ChangeAnimMode113c } from './monster-events.ts'
import {
  EVENT_FreeNode113c,
  EVENT_GetNextEventFrame113c,
  EVENT_RemoveUnitEvents113c,
  EVENT_SetEventFull113c,
} from './timer-wheel.ts'
import {
  applyRoomControlMonsterSpawnAuraHook113c,
  applyRoomControlMonsterSpawnHpHook113c,
  getRoomControlKernelState113c,
  isRoomControlHostileEnemyMonster113c,
  pruneDeadMonsterTrackingEntries113c,
} from './room-controls-hooks-113c.ts'
import { hitD2GameVa113c } from '../va-trace-113c.ts'

/** `D2Game.dll` IAT slot `0x6FD1829C` -> `&D2Common!sgptDataTables`. */
export const D2GAME_IAT_SGPT_DATATABLES_VA_113C = 0x6fd1829c

/** `D2Game.dll` IAT slot `0x6FD18BE0` -> `Fog!gdwBitMasks`. */
export const D2GAME_IAT_GDW_BITMASKS_VA_113C = 0x6fd18be0

/** `D2Game.dll` IAT slot `0x6FD18BAC` -> `Fog!gdwInvBitMasks`. */
export const D2GAME_IAT_GDW_INV_BITMASKS_VA_113C = 0x6fd18bac

/** `D2Common.dll` IAT slot `0x6FDD9078` -> `Fog!gdwInvBitMasks`. */
const D2COMMON_IAT_GDW_INV_BITMASKS_VA_113C = 0x6fdd9078

/** `D2Game.dll` `.rdata` `0x6FD1B5F0`: `int32[9]` player-count HP bonus % table. */
export const D2GAME_PLAYER_HP_BONUS_TABLE_VA_113C = 0x6fd1b5f0

/** `D2Game.dll` `.rdata` `0x6FD1B614`: `int32[9]` player-count EXP bonus % table. */
export const D2GAME_PLAYER_EXP_BONUS_TABLE_VA_113C = 0x6fd1b614

/** `D2Game.dll` `.rdata` `0x6FD1C278`: `4` `(dx, dy)` floor neighbor offsets. */
export const D2GAME_FLOOR_CROSS_OFFSETS_VA_113C = 0x6fd1c278

/** `D2Game.dll` `.rdata` `0x6FD1C298`: `12` `(dx, dy)` fetish party ring offsets. */
export const D2GAME_FETISH_RING_OFFSETS_VA_113C = 0x6fd1c298

/** `D2Game.dll` `.data` `0x6FD2294C`: chest/gargoyle spawn descriptor pointer table. */
export const D2GAME_CHEST_GARGOYLE_PTRS_VA_113C = 0x6fd2294c

/** `D2Game.dll` `.data` `0x6FD31C50`: fallback loop-seed counter for `SUNIT_InitUnitSeed`. */
export const D2GAME_GLOBAL_SEED_COUNTER_VA_113C = 0x6fd31c50

/** Dedicated scratch region for `gdwBitMasks[0..31]` when hydrating standalone memory. */
const D2GAME_GDW_BITMASKS_DATA_VA_113C = 0x6fd41000

/** Dedicated scratch region for `gdwInvBitMasks[0..31]` (`~(1 << i)`) when hydrating standalone memory. */
export const D2GAME_GDW_INV_BITMASKS_DATA_VA_113C = 0x6fd41080

/** Reentrant stack frame pointer for `D2Common` out-parameter temporaries. */
let regpopStackPtr = 0x7ff00000

const PLAYER_BONUS_TABLE_9_113C = [0, 0, 50, 100, 150, 200, 250, 300, 350] as const
const FLOOR_CROSS_OFFSETS_113C = [0, -3, 3, 0, 0, 3, -3, 0] as const
const FETISH_RING_OFFSETS_113C = [
  -1, -4, 1, 4, 1, -3, -1, 3, 0, 2, 0, -2, -3, -1, 3, 1, 2, -1, -2, 1, 1, 0, -1, 0,
] as const

/**
 * Packed `0x28`-byte `D2MonsterSpawnStrc` passed on stack to `MONSTER_Create`.
 */
export interface MonsterCreateSpawnArgs113c {
  readonly pArgs: number
  readonly pGame: number
  readonly pRoom: number
  readonly pCoordNode: number
  readonly nClassId: number
  readonly nMode: number
  readonly pLeader: number
  readonly x: number
  readonly y: number
  readonly nMaxRadius: number
  readonly wFlags: number
}

/**
 * Optional hooks for external `D2Game.dll` / `D2Common.dll` callees outside this slice.
 */
export interface RegpopSpawnHooks113c {
  onMonsterCreate?: (m: Memory113c, args: MonsterCreateSpawnArgs113c) => number
  onAllocUnitData?: (
    m: Memory113c,
    nUnitType: number,
    nClassId: number,
    x: number,
    y: number,
    pGame: number,
    pRoom: number,
    wFlags1: number,
    wFlags2: number,
    dwUnused: number,
  ) => number
  onLinkMinionToLeader?: (m: Memory113c, pLeader: number, pMinion: number, pGame: number) => void
  onInitBossGroup?: (
    m: Memory113c,
    pUnit: number,
    nLeaderType: number,
    pGame: number,
    nLeaderId: number,
    bIsGroupMember: number,
    bIsBoss: number,
  ) => void
  onSpawnRandomObjectInRoom?: (
    m: Memory113c,
    nSizeX: number,
    nSizeY: number,
    nObjectId: number,
    pGame: number,
    nSubType: number,
    pRoom: number,
  ) => number
  onSpawnChestOrGargoylePack?: (
    m: Memory113c,
    pRoom: number,
    pDesc: number,
    nClassId: number,
    pGame: number,
  ) => number
  onSpawnChampionOrUniquePack?: (
    m: Memory113c,
    nRarityType: number,
    pRoom: number,
    pGame: number,
    nClassId: number,
    pCoordNode?: number,
  ) => number
  getLevelRoomCountInAct?: (m: Memory113c, pAct: number, nLevelId: number) => number
  getActPresetTileCoords?: (
    m: Memory113c,
    pAct: number,
    nOriginLevelId: number,
    nObjectType: number,
    pOutX: number,
    pOutY: number,
  ) => void
}

const SPECIAL_AI_TABLE_D2GAME_113C: readonly number[] = [
  0x00000000, 0x00000000, 0x00000000, 0x00000000,
  0x00000000, 0x00000000, 0x6fcbcb00, 0x00000000,
  0x00000001, 0x00000000, 0x6fcbcc00, 0x00000000,
  0x00000001, 0x6fc359b0, 0x6fc373d0, 0x00000000,
  0x00000000, 0x00000000, 0x6fc3dd40, 0x6fc36060,
  0x00000000, 0x00000000, 0x6fc39740, 0x00000000,
  0x00000000, 0x00000000, 0x6fc39640, 0x00000000,
  0x00000000, 0x00000000, 0x6fc3e900, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc8270, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc5c80, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc5b30, 0x00000000,
  0x00000001, 0x6fcc5ac0, 0x6fcc6fc0, 0x00000000,
  0x00000000, 0x00000000, 0x6fcc7f60, 0x00000000,
  0x00000001, 0x00000000, 0x6fc36e30, 0x00000000,
  0x00000001, 0x00000000, 0x6fc381a0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc38360, 0x00000000,
  0x00000001, 0x6fc355c0, 0x6fc366d0, 0x00000000,
  0x00000002, 0x00000000, 0x6fcc5b30, 0x00000000,
]

const MONSTER_AI_TABLE_D2GAME_113C: readonly number[] = [
  0x00000000, 0x00000000, 0x6fcbc990, 0x00000000, 0x00000000, 0x00000000, 0x6fcbcb00, 0x00000000,
  0x00000001, 0x00000000, 0x6fca3ac0, 0x00000000, 0x00000001, 0x00000000, 0x6fca38b0, 0x00000000,
  0x00000001, 0x00000000, 0x6fca74a0, 0x00000000, 0x00000001, 0x00000000, 0x6fca3550, 0x00000000,
  0x00000001, 0x00000000, 0x6fca3130, 0x00000000, 0x00000001, 0x00000000, 0x6fca3ce0, 0x00000000,
  0x00000001, 0x00000000, 0x6fca4a90, 0x00000000, 0x00000001, 0x00000000, 0x6fc9d7c0, 0x00000000,
  0x00000001, 0x00000000, 0x6fca2ec0, 0x00000000, 0x00000001, 0x00000000, 0x6fca2990, 0x00000000,
  0x00000001, 0x00000000, 0x6fca2570, 0x00000000, 0x00000001, 0x00000000, 0x6fca90a0, 0x00000000,
  0x00000001, 0x00000000, 0x6fca26b0, 0x00000000, 0x00000004, 0x00000000, 0x6fca7010, 0x6fc9d670,
  0x00000001, 0x00000000, 0x6fca8d80, 0x00000000, 0x00000001, 0x00000000, 0x6fca8810, 0x00000000,
  0x00000001, 0x00000000, 0x6fca4800, 0x00000000, 0x00000001, 0x00000000, 0x6fca2430, 0x00000000,
  0x00000001, 0x00000000, 0x6fca20d0, 0x00000000, 0x00000001, 0x00000000, 0x6fca1f50, 0x00000000,
  0x00000001, 0x00000000, 0x6fca8380, 0x00000000, 0x00000001, 0x00000000, 0x6fca9c30, 0x00000000,
  0x00000001, 0x00000000, 0x6fca1c80, 0x00000000, 0x00000001, 0x00000000, 0x6fca0f20, 0x00000000,
  0x00000001, 0x00000000, 0x6fca0b00, 0x00000000, 0x00000001, 0x00000000, 0x6fca08a0, 0x00000000,
  0x00000001, 0x00000000, 0x6fca6900, 0x00000000, 0x00000001, 0x00000000, 0x6fca0450, 0x6fc9d550,
  0x00000001, 0x00000000, 0x6fca00c0, 0x00000000, 0x00000000, 0x00000000, 0x6fc3bf60, 0x00000000,
  0x00000000, 0x00000000, 0x6fc3db40, 0x00000000, 0x00000001, 0x00000000, 0x6fc9d400, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9fe60, 0x00000000, 0x00000001, 0x00000000, 0x6fca64a0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9fb30, 0x00000000, 0x00000001, 0x00000000, 0x6fca6280, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9f9a0, 0x00000000, 0x00000001, 0x00000000, 0x6fc9f760, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9d310, 0x00000000, 0x00000000, 0x00000000, 0x6fc3bc60, 0x00000000,
  0x00000000, 0x00000000, 0x6fcc58d0, 0x00000000, 0x00000001, 0x6fc9b4f0, 0x6fc9d170, 0x00000000,
  0x00000001, 0x00000000, 0x6fca9430, 0x00000000, 0x00000001, 0x6fc9b4f0, 0x6fc9cfd0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9f5a0, 0x00000000, 0x00000001, 0x00000000, 0x6fc9f370, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9ed90, 0x00000000, 0x00000001, 0x00000000, 0x6fca7e60, 0x00000000,
  0x00000001, 0x00000000, 0x6fca5b60, 0x00000000, 0x00000001, 0x00000000, 0x6fcc9610, 0x6fcc59b0,
  0x00000005, 0x00000000, 0x6fca9870, 0x6fc9ce40, 0x00000001, 0x00000000, 0x6fca5780, 0x00000000,
  0x00000000, 0x00000000, 0x6fc39880, 0x00000000, 0x00000001, 0x00000000, 0x6fc9ea10, 0x00000000,
  0x00000002, 0x00000000, 0x6fc9cb10, 0x00000000, 0x00000002, 0x00000000, 0x6fca5500, 0x00000000,
  0x00000000, 0x00000000, 0x6fcc80c0, 0x00000000, 0x00000001, 0x6fc35520, 0x6fc39e70, 0x00000000,
  0x00000000, 0x00000000, 0x6fc39740, 0x00000000, 0x00000000, 0x00000000, 0x6fc3dd40, 0x6fc36060,
  0x00000001, 0x00000000, 0x6fcc8350, 0x00000000, 0x00000001, 0x00000000, 0x6fc9c910, 0x00000000,
  0x00000001, 0x00000000, 0x6fca51e0, 0x00000000, 0x00000001, 0x00000000, 0x6fca7bb0, 0x6fc9c8c0,
  0x00000000, 0x00000000, 0x6fca7a60, 0x00000000, 0x00000000, 0x00000000, 0x6fc3e900, 0x00000000,
  0x00000001, 0x00000000, 0x6fca43f0, 0x00000000, 0x00000001, 0x00000000, 0x6fc9e4d0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9e070, 0x00000000, 0x00000001, 0x00000000, 0x6fca3fe0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9df00, 0x00000000, 0x00000001, 0x00000000, 0x6fc9db70, 0x00000000,
  0x00000001, 0x00000000, 0x6fca4db0, 0x00000000, 0x00000001, 0x00000000, 0x6fc9d910, 0x00000000,
  0x00000001, 0x00000000, 0x6fca77b0, 0x00000000, 0x00000002, 0x00000000, 0x6fc9c580, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9c460, 0x00000000, 0x00000001, 0x00000000, 0x6fc9c340, 0x00000000,
  0x00000002, 0x00000000, 0x6fc9c1d0, 0x00000000, 0x00000000, 0x00000000, 0x6fc3b950, 0x00000000,
  0x00000001, 0x00000000, 0x6fc3bca0, 0x00000000, 0x00000000, 0x00000000, 0x6fc364a0, 0x00000000,
  0x00000000, 0x6fc356c0, 0x6fc36410, 0x00000000, 0x00000001, 0x00000000, 0x6fc39080, 0x00000000,
  0x00000002, 0x00000000, 0x6fcc57e0, 0x00000000, 0x00000001, 0x00000000, 0x6fc9bf50, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc4b90, 0x00000000, 0x00000001, 0x00000000, 0x6fc38ce0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc372b0, 0x00000000, 0x00000001, 0x00000000, 0x6fcc6e60, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9c060, 0x00000000, 0x00000001, 0x00000000, 0x6fc36270, 0x00000000,
  0x00000001, 0x00000000, 0x6fc3c1e0, 0x00000000, 0x00000001, 0x00000000, 0x6fc3b780, 0x00000000,
  0x00000001, 0x00000000, 0x6fc3b2f0, 0x00000000, 0x00000001, 0x00000000, 0x6fc360b0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc376b0, 0x00000000, 0x00000001, 0x00000000, 0x6fcc5580, 0x00000000,
  0x00000000, 0x00000000, 0x6fcc5d40, 0x00000000, 0x00000000, 0x6fcc39b0, 0x6fcc7dc0, 0x00000000,
  0x00000000, 0x6fcc3990, 0x6fcc6b70, 0x00000000, 0x00000000, 0x00000000, 0x6fcc5350, 0x00000000,
  0x00000000, 0x6fcc39b0, 0x6fcc7c20, 0x00000000, 0x00000002, 0x6fcc4450, 0x6fccc410, 0x00000000,
  0x00000002, 0x6fcc4320, 0x6fccb580, 0x00000000, 0x00000002, 0x6fcc3c30, 0x6fcca1d0, 0x00000000,
  0x00000000, 0x00000000, 0x6fccc8e0, 0x00000000, 0x00000000, 0x00000000, 0x6fcca4d0, 0x00000000,
  0x00000002, 0x6fcc3980, 0x6fccb360, 0x00000000, 0x00000002, 0x6fcc3980, 0x6fccb070, 0x00000000,
  0x00000000, 0x00000000, 0x6fcc9e80, 0x00000000, 0x00000001, 0x00000000, 0x6fc389e0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc38a90, 0x00000000, 0x00000001, 0x00000000, 0x6fc38730, 0x00000000,
  0x00000001, 0x00000000, 0x6fc38480, 0x00000000, 0x00000001, 0x00000000, 0x6fc38360, 0x00000000,
  0x00000001, 0x00000000, 0x6fc3af80, 0x00000000, 0x00000001, 0x00000000, 0x6fc3a9f0, 0x00000000,
  0x00000001, 0x00000000, 0x6fc37cb0, 0x00000000, 0x00000001, 0x6fc9b4f0, 0x6fc37bc0, 0x00000000,
  0x00000001, 0x6fc35530, 0x6fc3a550, 0x00000000, 0x00000001, 0x00000000, 0x6fc36190, 0x00000000,
  0x00000001, 0x00000000, 0x6fc379a0, 0x00000000, 0x00000001, 0x00000000, 0x6fc377e0, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc4fd0, 0x00000000, 0x00000002, 0x6fcc3930, 0x6fcc66e0, 0x00000000,
  0x00000002, 0x6fcc3920, 0x6fcc7580, 0x6fc36060, 0x00000001, 0x6fc35540, 0x6fc35e00, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc6530, 0x00000000, 0x00000002, 0x00000000, 0x6fcc7a10, 0x00000000,
  0x00000000, 0x00000000, 0x6fcc4f40, 0x00000000, 0x00000002, 0x00000000, 0x6fcc7530, 0x00000000,
  0x00000002, 0x6fcc3880, 0x6fcc8430, 0x00000000, 0x00000000, 0x00000000, 0x6fcd8610, 0x6fcd78a0,
  0x00000001, 0x00000000, 0x6fcc9d40, 0x00000000, 0x00000001, 0x00000000, 0x6fcc7290, 0x00000000,
  0x00000001, 0x00000000, 0x6fcc7410, 0x00000000, 0x00000001, 0x00000000, 0x6fcc4d10, 0x00000000,
  0x00000000, 0x00000000, 0x6fcd8460, 0x6fcd78a0, 0x00000001, 0x00000000, 0x6fcc5d70, 0x00000000,
  0x00000001, 0x00000000, 0x6fca8a70, 0x00000000, 0x00000002, 0x6fcc4260, 0x6fccb580, 0x00000000,
  0x00000001, 0x00000000, 0x6fc9e640, 0x00000000, 0x00000001, 0x00000000, 0x6fcd6c80, 0x6fcd78a0,
  0x00000001, 0x00000000, 0x6fc9b4e0, 0x00000000, 0x00000001, 0x00000000, 0x6fcc39d0, 0x6fcc59b0,
]

export const D2GAME_SKILL_SRVSTART_TABLE_VA_113C = 0x6fd27338
export const D2GAME_SKILL_SRVDO_TABLE_VA_113C = 0x6fd274a8
export const D2GAME_MISSILE_SRVDO_TABLE_VA_113C = 0x6fd2d970
export const D2GAME_MISSILE_SRVDO_COUNT_VA_113C = 0x6fd2da44
export const D2GAME_MISSILE_SRVHIT_TABLE_VA_113C = 0x6fd2da48
export const D2GAME_MISSILE_SRVHIT_COUNT_VA_113C = 0x6fd2db64
export const D2GAME_MISSILE_SRVDMG_TABLE_VA_113C = 0x6fd2db68
export const D2GAME_MISSILE_SRVDMG_COUNT_VA_113C = 0x6fd2dbe4

const SKILL_SRVSTART_TABLE_D2GAME_113C: readonly number[] = [
  0, 0x6fcc1630, 0x6fcc0e80, 0x6fcbfef0, 0x6fc6c840, 0x6fc6c1c0, 0x6fc6c720, 0x6fc6cc50,
  0x6fc6c870, 0x6fc6c600, 0x6fc6c3a0, 0x6fc64550, 0x6fc62360, 0x6fc62230, 0x6fc62ad0, 0x6fc6ef20,
  0x6fc6f7d0, 0x6fc6eee0, 0x6fc6dfd0, 0x6fc6ee40, 0x6fc6edd0, 0x6fc6ed60, 0x6fcb2060, 0x6fcb2030,
  0x6fcb2df0, 0x6fcb1b40, 0x6fcb5bc0, 0x6fcb2940, 0x6fcb20c0, 0x6fcb8e90, 0, 0x6fcb9620,
  0x6fc473c0, 0x6fc47270, 0x6fc47240, 0x6fcb8ba0, 0x6fcb8390, 0x6fc6c4f0, 0x6fc48290, 0x6fc489a0,
  0x6fc47f30, 0x6fc48600, 0x6fcd41b0, 0x6fcd31b0, 0x6fcd4760, 0x6fcd3120, 0x6fcd3930, 0x6fcd6380,
  0x6fcd3890, 0x6fcd5fb0, 0x6fcd3eb0, 0x6fcd2fa0, 0x6fcd2f80, 0x6fcd2ed0, 0x6fcd36a0, 0x6fcd35a0,
  0x6fc64d70, 0x6fc64c20, 0x6fc64ed0, 0x6fc2bee0, 0x6fc2c760, 0x6fc2c1b0, 0x6fc2bf90, 0x6fc2d170,
  0x6fcd3570, 0x6fcc1600, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0,
]

const SKILL_SRVDO_TABLE_D2GAME_113C: readonly number[] = [
  0, 0x6fcc2c40, 0x6fcc3220, 0x6fcc2b40, 0x6fcc2ea0, 0x6fcc2a40, 0x6fc6c2a0, 0x6fc6cb00,
  0x6fc6d420, 0x6fc49600, 0x6fc6d270, 0x6fc6d040, 0x6fc6dcd0, 0x6fc6dac0, 0x6fc6ce10, 0x6fc6d8c0,
  0x6fc6d710, 0x6fc63b60, 0x6fc628f0, 0x6fc64390, 0x6fc630d0, 0x6fc631c0, 0x6fc63aa0, 0x6fc62730,
  0x6fc637d0, 0x6fc62570, 0x6fc63720, 0x6fc63450, 0x6fc62d90, 0x6fc63fa0, 0x6fc705d0, 0x6fc718b0,
  0x6fc6f920, 0x6fcb2770, 0x6fcb5690, 0x6fcb61a0, 0x6fcb5040, 0x6fcb4f50, 0x6fcb3340, 0x6fcb4970,
  0x6fcb2230, 0x6fcb3bc0, 0x6fcb5fe0, 0x6fcb4dc0, 0x6fcb6310, 0x6fcb6280, 0x6fcb3270, 0x6fcb4b10,
  0x6fcb5560, 0x6fcb5980, 0x6fcb3110, 0x6fcb57f0, 0x6fcb3680, 0x6fcb2cf0, 0x6fcb35f0, 0x6fc6f4d0,
  0x6fc71750, 0x6fc71540, 0x6fc71340, 0x6fc71c60, 0x6fc70fe0, 0x6fc71a90, 0x6fc71e70, 0x6fc70190,
  0x6fcb9290, 0x6fcba8d0, 0x6fcbaf50, 0x6fcb9d20, 0x6fc49720, 0x6fc47600, 0x6fc47b90, 0x6fc49000,
  0x6fc476d0, 0x6fcb94c0, 0x6fc47e30, 0x6fc47c90, 0x6fc48be0, 0x6fc494a0, 0x6fc493b0, 0x6fcb9830,
  0x6fcb93a0, 0x6fcbabc0, 0x6fcba400, 0x6fcd4660, 0x6fcd65e0, 0x6fcd58a0, 0x6fcd3060, 0x6fcd42d0,
  0x6fcd56c0, 0x6fcd60c0, 0x6fcd2fc0, 0x6fcd5e50, 0x6fcd5600, 0x6fcd5450, 0x6fcd2e90, 0x6fcd6a60,
  0x6fcd3770, 0x6fcd5bd0, 0x6fcd46b0, 0x6fcd52a0, 0x6fcd3d60, 0x6fcd5110, 0x6fcd4ff0, 0x6fcd3f10,
  0x6fcd4410, 0x6fcd4de0, 0x6fcd4d30, 0x6fcd3b20, 0x6fcd5d40, 0x6fcd6790, 0x6fcd49f0, 0x6fcd39f0,
  0x6fcd5950, 0x6fccdfa0, 0x6fc668a0, 0x6fc66720, 0x6fc66210, 0x6fc656b0, 0x6fc65600, 0x6fc66560,
  0x6fc66000, 0x6fc66a20, 0x6fc65000, 0x6fc652c0, 0x6fc65ce0, 0x6fc2d680, 0x6fc2de70, 0x6fc2cf00,
  0x6fc2c310, 0x6fc2dbd0, 0x6fc2d7b0, 0x6fc2d9c0, 0x6fc2d530, 0x6fc2c5d0, 0x6fc2c900, 0x6fc2cdc0,
  0x6fc2c400, 0x6fc2dd50, 0x6fc2d370, 0x6fc2d290, 0x6fc2cb30, 0x6fc2ca20, 0x6fcb34a0, 0x6fcb4e60,
  0x6fc63d40, 0x6fc65af0, 0x6fc65850, 0x6fc2c170, 0x6fcd4c20, 0x6fcd4b10, 0x6fcb9000, 0x6fc63610,
  0x6fcd6840, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0,
]

const MISSILE_SRVDO_TABLE_D2GAME_113C: readonly number[] = [
  0, 0x6fc5f540, 0x6fc61b80, 0x6fc61ae0, 0, 0x6fc61980, 0x6fc61850, 0x6fc61710,
  0x6fc61670, 0x6fc61520, 0x6fc613d0, 0x6fc61240, 0x6fc61110, 0x6fc60eb0, 0x6fc60e10, 0x6fc60ca0,
  0x6fc60bd0, 0x6fc60b20, 0x6fc608d0, 0x6fc5f6d0, 0x6fc60860, 0x6fc61eb0, 0x6fc606d0, 0x6fc605e0,
  0x6fc605e0, 0x6fc604d0, 0x6fc60420, 0x6fc60280, 0x6fc60070, 0x6fc5fed0, 0x6fc5fb40, 0x6fc5f9f0,
  0x6fc61de0, 0x6fc5fd30, 0x6fc61c30, 0x6fc5f890, 0x6fc5f670, 0x6fc5f550, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0,
]

const MISSILE_SRVHIT_TABLE_D2GAME_113C: readonly number[] = [
  0, 0x6fc5b990, 0x6fc5e330, 0x6fc5bb60, 0x6fc5f220, 0x6fc5c700, 0x6fc5bd10, 0x6fc59fd0,
  0x6fc59f70, 0x6fc5e0b0, 0x6fc5b140, 0x6fc5f120, 0x6fc5d020, 0x6fc5b3e0, 0x6fc5def0, 0x6fc5cdd0,
  0x6fc5ec10, 0x6fc5eae0, 0x6fc5ea60, 0x6fc5e8a0, 0x6fc5dd60, 0x6fc5abd0, 0x6fc5db30, 0x6fc59da0,
  0x6fc5b7c0, 0x6fc5da60, 0x6fc5c990, 0x6fc58ec0, 0x6fc5e740, 0x6fc5c850, 0, 0x6fc5a920,
  0x6fc5be70, 0x6fc58ea0, 0, 0x6fc5e670, 0x6fc5ab30, 0x6fc58e90, 0x6fc5c5b0, 0x6fc5bc00,
  0x6fc5c490, 0, 0, 0x6fc59e30, 0x6fc5b5f0, 0x6fc5c3b0, 0, 0x6fc5d8c0,
  0x6fc5c260, 0, 0x6fc591a0, 0x6fc5c160, 0x6fc5c030, 0x6fc5f7d0, 0x6fc5bc80, 0x6fc596e0,
  0x6fc5b210, 0x6fc5bbb0, 0x6fc5bed0, 0x6fc5d800, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0,
]

const MISSILE_SRVDMG_TABLE_D2GAME_113C: readonly number[] = [
  0, 0x6fc59ce0, 0x6fc59080, 0x6fc59670, 0x6fc58e70, 0x6fc5a790, 0x6fc59c80, 0x6fc59600,
  0x6fc58ff0, 0x6fc59560, 0x6fc59040, 0x6fc59bd0, 0x6fc5a850, 0x6fc5aaa0, 0x6fc59a40, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0,
]

/**
 * Hydrates all 5 authentic `D2Game.dll` `.data` skill & missile function-pointer dispatch tables
 * (`0x6FD27338`, `0x6FD274A8`, `0x6FD2D970` + count `0x6FD2DA44 = 53`, `0x6FD2DA48` + count
 * `0x6FD2DB64 = 71`, `0x6FD2DB68` + count `0x6FD2DBE4 = 31`) with ZERO `.bss` or seed resets.
 */
export function hydrateD2GameSkillDispatchTables113c(m: Memory113c): void {
  for (let i = 0; i < SKILL_SRVSTART_TABLE_D2GAME_113C.length; i++) {
    m.setU32((D2GAME_SKILL_SRVSTART_TABLE_VA_113C + i * 4) >>> 0, SKILL_SRVSTART_TABLE_D2GAME_113C[i]! >>> 0)
  }
  for (let i = 0; i < SKILL_SRVDO_TABLE_D2GAME_113C.length; i++) {
    m.setU32((D2GAME_SKILL_SRVDO_TABLE_VA_113C + i * 4) >>> 0, SKILL_SRVDO_TABLE_D2GAME_113C[i]! >>> 0)
  }
  for (let i = 0; i < MISSILE_SRVDO_TABLE_D2GAME_113C.length; i++) {
    m.setU32((D2GAME_MISSILE_SRVDO_TABLE_VA_113C + i * 4) >>> 0, MISSILE_SRVDO_TABLE_D2GAME_113C[i]! >>> 0)
  }
  m.setU32(D2GAME_MISSILE_SRVDO_COUNT_VA_113C, MISSILE_SRVDO_TABLE_D2GAME_113C.length >>> 0)
  for (let i = 0; i < MISSILE_SRVHIT_TABLE_D2GAME_113C.length; i++) {
    m.setU32((D2GAME_MISSILE_SRVHIT_TABLE_VA_113C + i * 4) >>> 0, MISSILE_SRVHIT_TABLE_D2GAME_113C[i]! >>> 0)
  }
  m.setU32(D2GAME_MISSILE_SRVHIT_COUNT_VA_113C, MISSILE_SRVHIT_TABLE_D2GAME_113C.length >>> 0)
  for (let i = 0; i < MISSILE_SRVDMG_TABLE_D2GAME_113C.length; i++) {
    m.setU32((D2GAME_MISSILE_SRVDMG_TABLE_VA_113C + i * 4) >>> 0, MISSILE_SRVDMG_TABLE_D2GAME_113C[i]! >>> 0)
  }
  m.setU32(D2GAME_MISSILE_SRVDMG_COUNT_VA_113C, MISSILE_SRVDMG_TABLE_D2GAME_113C.length >>> 0)
}

/**
 * Hydrates `D2Game.dll` `.data` AI dispatch tables (`SPECIAL_AI_TABLE_D2GAME_113C` at `0x6FD2E668`,
 * 72 dwords, file offset `0x10E668`; `MONSTER_AI_TABLE_D2GAME_113C` at `0x6FD2E788`, 592 dwords,
 * file offset `0x10E788`) with ZERO `.bss` or seed resets.
 */
export function hydrateD2GameAiDispatchTables113c(m: Memory113c): void {
  for (let i = 0; i < SPECIAL_AI_TABLE_D2GAME_113C.length; i++) {
    m.setU32(
      (D2GAME_SPECIAL_AI_TABLE_VA_113C + i * 4) >>> 0,
      SPECIAL_AI_TABLE_D2GAME_113C[i]! >>> 0,
    )
  }
  for (let i = 0; i < MONSTER_AI_TABLE_D2GAME_113C.length; i++) {
    m.setU32(
      (D2GAME_MONSTER_AI_TABLE_VA_113C + i * 4) >>> 0,
      MONSTER_AI_TABLE_D2GAME_113C[i]! >>> 0,
    )
  }
  // Bind D2Game IAT `Fog!gdwBitMasks` (`0x6FD18BE0`) if unloaded so `AI_TryOpenNearbyClosedDoor113c`
  // reads the 32-dword bitmask table cleanly without touching any `.bss` globals or seeds.
  if (!hasLoadedU32_113c(m, D2GAME_IAT_GDW_BITMASKS_VA_113C) || m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) === 0) {
    let pBitMasks = hasLoadedU32_113c(m, 0x6fdd90b0) ? (m.u32(0x6fdd90b0) >>> 0) : 0
    if (pBitMasks === 0) {
      for (let i = 0; i < 32; i++) {
        m.setU32((D2GAME_GDW_BITMASKS_DATA_VA_113C + i * 4) >>> 0, (1 << i) >>> 0)
      }
      pBitMasks = D2GAME_GDW_BITMASKS_DATA_VA_113C
    }
    m.setU32(D2GAME_IAT_GDW_BITMASKS_VA_113C, pBitMasks)
  }
}

function hasValidInvBitMasksTable113c(m: Memory113c, iatVa: number): boolean {
  if (!hasLoadedU32_113c(m, iatVa)) return false
  const p = m.u32(iatVa) >>> 0
  if (p === 0 || !hasLoadedU32_113c(m, p) || !hasLoadedU32_113c(m, (p + 31 * 4) >>> 0)) {
    return false
  }
  return (m.u32(p) >>> 0) === 0xfffffffe && (m.u32((p + 31 * 4) >>> 0) >>> 0) === 0x7fffffff
}

/**
 * Hydrates `D2Game.dll` `.rdata`/`.data`/`.bss` item, drop, quest-item, cube, and save static
 * tables into `m` using zero-boundary-safe guards (`writes=0, allocs=0` over real 1.13c snapshots):
 * - `0x6FD1D058..0x6FD1D077` (32 B, `RareAffixCountTable` `[3,4,4,5,5,5,6,6]`)
 * - `0x6FD22CC0..0x6FD22CDF` (32 B, `QuestItemCompleteTable`)
 * - `0x6FD31F94..0x6FD31F97` (4 B `.bss`, `gdwGoldClassId`)
 * - `0x6FD39FA0..0x6FD39FA7` (8 B `.bss`, `gdwGoldId` + init flag)
 * - `0x6FD31F84..0x6FD31F87` (4 B `.bss`, `gdwSaveUnchangedCount`)
 * - `0x6FD1A5E8..0x6FD1A5F7` (16 B, `CubeQuestValidateCbTable`)
 * - `0x6FD1B39C..0x6FD1B3A3` (8 B, `"Cracked\0"`)
 * - `0x6FD31F74..0x6FD31F83` (16 B `.bss`, cube `'box '` + gamble `'amu '`/`'rin '` caches)
 */
export function hydrateD2GameItemStaticTables113c(m: Memory113c): void {
  // 1. `0x6FD1D058..0x6FD1D077` (32 B, `RareAffixCountTable` `[3,4,4,5,5,5,6,6]`)
  if (
    !hasLoadedU32_113c(m, 0x6fd1d058) ||
    m.u32(0x6fd1d058) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1d074) ||
    m.u32(0x6fd1d074) === 0
  ) {
    const rareAffixCounts: readonly number[] = [3, 4, 4, 5, 5, 5, 6, 6]
    for (let i = 0; i < rareAffixCounts.length; i++) {
      m.setU32((0x6fd1d058 + i * 4) >>> 0, rareAffixCounts[i]! >>> 0)
    }
  }

  // 2. `0x6FD22CC0..0x6FD22CDF` (32 B, `QuestItemCompleteTable`)
  if (
    !hasLoadedU32_113c(m, 0x6fd22cc0) ||
    m.u32(0x6fd22cc0) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd22cdc) ||
    m.u32(0x6fd22cdc) === 0
  ) {
    const questItemComplete: readonly number[] = [3, 4, 0x12, 0x11, 0x13, 0x12, 0x1b, 0x19]
    for (let i = 0; i < questItemComplete.length; i++) {
      m.setU32((0x6fd22cc0 + i * 4) >>> 0, questItemComplete[i]! >>> 0)
    }
  }

  // 3. `0x6FD31F94..0x6FD31F97` (4 B `.bss`, `gdwGoldClassId`; NEVER check `=== 0`!)
  if (!hasLoadedU32_113c(m, 0x6fd31f94)) {
    m.setU32(0x6fd31f94, 0)
  }

  // 4. `0x6FD39FA0..0x6FD39FA7` (8 B `.bss`, `gdwGoldId` + init flag; NEVER check `=== 0`!)
  if (!hasLoadedU32_113c(m, 0x6fd39fa0)) {
    m.setU32(0x6fd39fa0, 0)
  }
  if (!hasLoadedU32_113c(m, 0x6fd39fa4)) {
    m.setU32(0x6fd39fa4, 0)
  }

  // 5. `0x6FD31F84..0x6FD31F87` (4 B `.bss`, `gdwSaveUnchangedCount`; NEVER check `=== 0`!)
  if (!hasLoadedU32_113c(m, 0x6fd31f84)) {
    m.setU32(0x6fd31f84, 0)
  }

  // 6. `0x6FD1A5E8..0x6FD1A5F7` (16 B, `CubeQuestValidateCbTable`; zero start `0x6FD1A5E8 = 0`)
  if (
    !hasLoadedU32_113c(m, 0x6fd1a5e8) ||
    !hasLoadedU32_113c(m, 0x6fd1a5ec) ||
    m.u32(0x6fd1a5ec) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1a5f4) ||
    m.u32(0x6fd1a5f4) === 0
  ) {
    const cubeQuestValidate: readonly number[] = [0, 0x6fc92210, 0x6fc90180, 0x6fc90170]
    for (let i = 0; i < cubeQuestValidate.length; i++) {
      m.setU32((0x6fd1a5e8 + i * 4) >>> 0, cubeQuestValidate[i]! >>> 0)
    }
  }

  // 7. `0x6FD1B39C..0x6FD1B3A3` (8 B, `"Cracked\0"`)
  if (
    !hasLoadedU32_113c(m, 0x6fd1b39c) ||
    m.u32(0x6fd1b39c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1b3a0) ||
    m.u32(0x6fd1b3a0) === 0
  ) {
    m.setU32(0x6fd1b39c, 0x63617243)
    m.setU32(0x6fd1b3a0, 0x0064656b)
  }

  // 8. `0x6FD31F74..0x6FD31F83` (16 B `.bss`, cube `'box '` + gamble `'amu '`/`'rin '` caches)
  for (let va = 0x6fd31f74; va < 0x6fd31f84; va = (va + 4) >>> 0) {
    if (!hasLoadedU32_113c(m, va)) {
      m.setU32(va, 0)
    }
  }
}

/**
 * Hydrates `D2Game.dll` IAT slots and `.rdata`/`.data` tables into `m` for standalone
 * tests and kernel boot.
 */
export function initD2GameGlobalsInMem113c(m: Memory113c, pDataTables: number): void {
  let alreadyBoundSameTables = false
  if ((pDataTables >>> 0) !== 0) {
    try {
      alreadyBoundSameTables = (m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0) === (pDataTables >>> 0)
    } catch {
      alreadyBoundSameTables = false
    }
  }
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables >>> 0)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, D2COMMON_SGPT_DATATABLES_VA_113C)
  for (let i = 0; i < 32; i++) {
    m.setU32((D2GAME_GDW_BITMASKS_DATA_VA_113C + i * 4) >>> 0, (1 << i) >>> 0)
  }
  m.setU32(D2GAME_IAT_GDW_BITMASKS_VA_113C, D2GAME_GDW_BITMASKS_DATA_VA_113C)
  m.setU32(0x6fdd90b0, D2GAME_GDW_BITMASKS_DATA_VA_113C)
  // Bind `Fog!gdwInvBitMasks` (`~(1 << i)`) to both D2Common (`0x6FDD9078`) and D2Game (`0x6FD18BAC`)
  // IAT slots without clobbering an already-valid `~(1 << i)` table (e.g., `bootFromSnapshot113c`).
  const needD2CommonInvMasks = !hasValidInvBitMasksTable113c(m, D2COMMON_IAT_GDW_INV_BITMASKS_VA_113C)
  const needD2GameInvMasks = !hasValidInvBitMasksTable113c(m, D2GAME_IAT_GDW_INV_BITMASKS_VA_113C)
  if (needD2CommonInvMasks || needD2GameInvMasks) {
    for (let i = 0; i < 32; i++) {
      m.setU32((D2GAME_GDW_INV_BITMASKS_DATA_VA_113C + i * 4) >>> 0, (~(1 << i)) >>> 0)
    }
    if (needD2CommonInvMasks) {
      m.setU32(D2COMMON_IAT_GDW_INV_BITMASKS_VA_113C, D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
    }
    if (needD2GameInvMasks) {
      m.setU32(D2GAME_IAT_GDW_INV_BITMASKS_VA_113C, D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
    }
  }
  // Hydrate D2Common static item/grid tables (incl. 24-byte `0x6FDED378` Grid0Info & `0x6FDED390` Grid1Info)
  // and D2Game static item/drop/quest-item/cube/save `.rdata`/`.data`/`.bss` tables.
  hydrateD2CommonItemStaticTables113c(m)
  hydrateD2GameItemStaticTables113c(m)
  hydratePhase2dStaticTablesAndBss113c(m)
  // Hydrate D2Game item-event callback table (0x6FD277A8, 50 dwords, indices 1..31 from D2Game.dll)
  if (
    !hasLoadedU32_113c(m, 0x6fd277a8) ||
    !hasLoadedU32_113c(m, 0x6fd277ac) ||
    m.u32(0x6fd277ac) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27824) ||
    m.u32(0x6fd27824) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2786c)
  ) {
    m.fill(0x6fd277a8, 50 * 4, 0)
    const itemEventEntries: readonly [number, number][] = [
      [1, 0x6fc634e0], [2, 0x6fc62c70], [3, 0x6fc62b40], [4, 0x6fc6f090],
      [5, 0x6fc6e760], [6, 0x6fccd910], [7, 0x6fccce60], [8, 0x6fccf2e0],
      [9, 0x6fcce0e0], [10, 0x6fccd860], [11, 0x6fccd7b0], [12, 0x6fccd6c0],
      [13, 0x6fcccda0], [14, 0x6fccd580], [15, 0x6fccd410], [16, 0x6fcccc30],
      [17, 0x6fcccba0], [18, 0x6fccca70], [19, 0x6fccd2a0], [20, 0x6fccddc0],
      [21, 0x6fccdce0], [22, 0x6fc6dfe0], [23, 0x6fc6e5f0], [24, 0x6fc61fb0],
      [25, 0x6fc64600], [26, 0x6fc6e500], [27, 0x6fc6ef70], [28, 0x6fcccb10],
      [29, 0x6fccc910], [30, 0x6fccdbf0], [31, 0x6fccf210],
    ]
    for (let i = 0; i < itemEventEntries.length; i++) {
      const [idx, va] = itemEventEntries[i]!
      m.setU32((0x6fd277a8 + idx * 4) >>> 0, va >>> 0)
    }
  }
  // Hydrate D2Game Find Potion row ceiling (0x6FD2E49C = 15) and monster aura table (0x6FD2E4A0, 8x5 dwords)
  if (
    !hasLoadedU32_113c(m, 0x6fd2e49c) ||
    m.u32(0x6fd2e49c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e4a0) ||
    !hasLoadedU32_113c(m, 0x6fd2e4ac) ||
    m.u32(0x6fd2e4ac) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e53c) ||
    m.u32(0x6fd2e53c) === 0
  ) {
    m.setU32(0x6fd2e49c, 15)
    const monAuraTable: readonly number[] = [
      0, 0, 1, 6, 98,
      0, 0, 1, 6, 102,
      0, 0, 1, 5, 108,
      0, 0, 1, 7, 114,
      0, 0, 1, 8, 123,
      0, 0, 1, 8, 122,
      20, 0, 1, 8, 118,
      999, 0, 0, 1, 103,
    ]
    for (let i = 0; i < monAuraTable.length; i++) {
      m.setU32((0x6fd2e4a0 + i * 4) >>> 0, monAuraTable[i]! >>> 0)
    }
  }
  // Hydrate full D2Game MonUMod init table (0x6FD2E550, 44 dwords from D2Game.dll incl. [43] sentinel)
  if (
    !hasLoadedU32_113c(m, 0x6fd2e550) ||
    !hasLoadedU32_113c(m, 0x6fd2e554) ||
    m.u32(0x6fd2e554) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e558) ||
    m.u32(0x6fd2e558) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e5fc) ||
    m.u32(0x6fd2e5fc) === 0
  ) {
    m.fill(0x6fd2e550, 44 * 4, 0)
    const monUModEntries: readonly [number, number][] = [
      [1, 0x6fc43020], [2, 0x6fc42fa0], [4, 0x6fc41e80], [5, 0x6fc42bc0],
      [6, 0x6fc42880], [8, 0x6fc41be0], [9, 0x6fc42740], [16, 0x6fc42da0],
      [17, 0x6fc42600], [18, 0x6fc42490], [23, 0x6fc42320], [25, 0x6fc421d0],
      [26, 0x6fc441b0], [27, 0x6fc41be0], [28, 0x6fc41be0], [30, 0x6fc44cd0],
      [36, 0x6fc43850], [37, 0x6fc43810], [38, 0x6fc437c0], [39, 0x6fc42d00],
      [41, 0x6fc469f0], [43, 0xdeaddead],
    ]
    for (let i = 0; i < monUModEntries.length; i++) {
      const [idx, va] = monUModEntries[i]!
      m.setU32((0x6fd2e550 + idx * 4) >>> 0, va >>> 0)
    }
  }
  // Hydrate D2Game .rdata Spectral Hit elemental triples (`0x6FD1CE00..0x6FD1CE3C`, 60B = 5x3 int32s).
  if (
    !hasLoadedU32_113c(m, 0x6fd1ce00) ||
    m.u32(0x6fd1ce00) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1ce38) ||
    m.u32(0x6fd1ce38) === 0
  ) {
    const spectralHitTable: readonly number[] = [
      48, 49, 0xffffffff,
      50, 51, 0xffffffff,
      52, 53, 0xffffffff,
      54, 55, 56,
      57, 58, 59,
    ]
    for (let i = 0; i < spectralHitTable.length; i++) {
      m.setU32((0x6fd1ce00 + i * 4) >>> 0, spectralHitTable[i]! >>> 0)
    }
  }
  // Hydrate D2Game .rdata base boss/minion MonUMod IDs (`0x6FD1CE7C..0x6FD1CE8C`, 16B = [1, 2, 3, 4]).
  if (
    !hasLoadedU32_113c(m, 0x6fd1ce7c) ||
    m.u32(0x6fd1ce7c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1ce88) ||
    m.u32(0x6fd1ce88) === 0
  ) {
    const baseUModIds: readonly number[] = [1, 2, 3, 4]
    for (let i = 0; i < baseUModIds.length; i++) {
      m.setU32((0x6fd1ce7c + i * 4) >>> 0, baseUModIds[i]! >>> 0)
    }
  }
  // Hydrate D2Game .rdata monster event handler table (`0x6FD1BC14..0x6FD1BC50`, 60B = 15 dwords; [2]=0x6FCBD3B0).
  if (
    !hasLoadedU32_113c(m, 0x6fd1bc14) ||
    m.u32(0x6fd1bc14) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bc1c) ||
    m.u32(0x6fd1bc1c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bc44) ||
    m.u32(0x6fd1bc44) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bc4c)
  ) {
    const monEventHandlers: readonly number[] = [
      0x6fc952e0, 0x6fc952a0, 0x6fcbd3b0, 0x6fc96740, 0,
      0x6fcbe8e0, 0x6fc96570, 0x6fc469b0, 0x6fcc1e80, 0x6fcc37d0,
      0x6fc94e40, 0, 0x6fc94870, 0, 0,
    ]
    for (let i = 0; i < monEventHandlers.length; i++) {
      m.setU32((0x6fd1bc14 + i * 4) >>> 0, monEventHandlers[i]! >>> 0)
    }
  }
  // Hydrate D2Game .rdata Shadow Master AI init slot pairs (`0x6FD1CEE8..0x6FD1CEF8`, 16B = [2, 0, 4, 0]).
  if (
    !hasLoadedU32_113c(m, 0x6fd1cee8) ||
    m.u32(0x6fd1cee8) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1cef0) ||
    m.u32(0x6fd1cef0) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1cef4)
  ) {
    const shadowMasterInitSlots: readonly number[] = [2, 0, 4, 0]
    for (let i = 0; i < shadowMasterInitSlots.length; i++) {
      m.setU32((0x6fd1cee8 + i * 4) >>> 0, shadowMasterInitSlots[i]! >>> 0)
    }
  }
  // Hydrate D2Game .rdata Catapult AI skill table (`0x6FD1B69C..0x6FD1B6B0`, 20B = [0x11F..0x131]).
  if (
    !hasLoadedU32_113c(m, 0x6fd1b69c) ||
    m.u32(0x6fd1b69c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1b6ac) ||
    m.u32(0x6fd1b6ac) === 0
  ) {
    const catapultSkills: readonly number[] = [0x11f, 0x120, 0x12f, 0x130, 0x131]
    for (let i = 0; i < catapultSkills.length; i++) {
      m.setU32((0x6fd1b69c + i * 4) >>> 0, catapultSkills[i]! >>> 0)
    }
  }
  // Hydrate D2Game .rdata Cardinal Beam Turret AI direction LUTs (`0x6FD1BB08..0x6FD1BB50`, 72B = 18 dwords).
  if (
    !hasLoadedU32_113c(m, 0x6fd1bb08) ||
    m.u32(0x6fd1bb08) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bb20) ||
    m.u32(0x6fd1bb20) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bb48) ||
    m.u32(0x6fd1bb48) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bb4c)
  ) {
    const beamTurretDirs: readonly number[] = [
      0x1100311f, 0x00000000, 0x00000000, 0x00000000,
      0x01010100, 0x01010101, 0x01010101, 0x01010101,
      0x02020201, 0x02020202, 0x02020202, 0x02020202,
      0x03030302, 0x03030303, 0x03030303, 0x03030303,
      0x00000003, 0x00000000,
    ]
    for (let i = 0; i < beamTurretDirs.length; i++) {
      m.setU32((0x6fd1bb08 + i * 4) >>> 0, beamTurretDirs[i]! >>> 0)
    }
  }
  // Hydrate D2Game .rdata diagonal-5 monster AI offset pairs (`0x6FD1D038..0x6FD1D058`, 32B = 4x2 int32s).
  if (
    !hasLoadedU32_113c(m, 0x6fd1d038) ||
    m.u32(0x6fd1d038) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1d054) ||
    m.u32(0x6fd1d054) === 0
  ) {
    const diag5Offsets: readonly number[] = [
      0xfffffffb, 0xfffffffb, 5, 0xfffffffb, 5, 5, 0xfffffffb, 5,
    ]
    for (let i = 0; i < diag5Offsets.length; i++) {
      m.setU32((0x6fd1d038 + i * 4) >>> 0, diag5Offsets[i]! >>> 0)
    }
  }
  // Hydrate D2Game .data preset monster AI flag masks (`0x6FD2E600..0x6FD2E608`, 8B = [1, 2]).
  if (
    !hasLoadedU32_113c(m, 0x6fd2e600) ||
    m.u32(0x6fd2e600) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e604) ||
    m.u32(0x6fd2e604) === 0
  ) {
    m.setU32(0x6fd2e600, 1)
    m.setU32(0x6fd2e604, 2)
  }
  // Hydrate D2Game .data object spawner & preset object dispatch tables (`0x6FD2E190..0x6FD2E348`,
  // 110 dwords = 440B verified byte-for-byte against D2Game.dll v1.13c: room spawners `0x6FD2E190`,
  // max act flag `0x6FD2E1B8=2`, preset object spawner VAs `0x6FD2E1BC..0x6FD2E1DC` + count
  // `0x6FD2E1E0=9`, theme/crate tables `0x6FD2E1E4..0x6FD2E22C`, chest-cluster offsets + count
  // `0x6FD2E230..0x6FD2E2F8=4`, sub-spawners `0x6FD2E2FC..0x6FD2E330`, edge object table + count
  // `0x6FD2E334..0x6FD2E344=2`). Guard zero start `0x6FD2E190` strictly with `hasLoadedU32_113c`.
  if (
    !hasLoadedU32_113c(m, 0x6fd2e190) ||
    !hasLoadedU32_113c(m, 0x6fd2e194) ||
    m.u32(0x6fd2e194) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e1e0) ||
    m.u32(0x6fd2e1e0) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e2f8) ||
    m.u32(0x6fd2e2f8) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e344) ||
    m.u32(0x6fd2e344) === 0
  ) {
    const objectSpawnerData: readonly number[] = [
      0x00000000, 0x6fc51000, 0x6fc527d0, 0x6fc52ce0, 0x6fc50800, 0x6fc50150, 0x6fc53260, 0x6fc52df0,
      0x6fc52a10, 0x6fc52bc0, 0x00000002, 0x6fc525c0, 0x6fc525c0, 0x6fc525c0, 0x6fc525c0, 0x6fc525c0,
      0x6fc525c0, 0x6fc531b0, 0x6fc522b0, 0x6fc52110, 0x00000009, 0x0000004f, 0x00000035, 0x00000001,
      0x00000003, 0x0000001c, 0x00000004, 0x00000009, 0x00000034, 0x0000005e, 0x0000005f, 0x00000059,
      0x0000011c, 0x000000d0, 0x000000d1, 0x00000003, 0x00000002, 0x00000005, 0x00000002, 0x00000002,
      0xfffffffc, 0x00000000, 0x00000000, 0x00000000, 0x00000004, 0x00000000, 0x00000008, 0x00000000,
      0x00000000, 0x00000004, 0x00000000, 0xfffffffc, 0x00000006, 0xfffffff8, 0x00000000, 0xfffffffc,
      0x00000000, 0x00000000, 0x00000000, 0x00000004, 0x00000000, 0x00000008, 0x00000000, 0x00000005,
      0x00000000, 0xfffffff8, 0x00000000, 0xfffffffc, 0x00000000, 0x00000000, 0x00000000, 0x00000004,
      0x00000000, 0x00000008, 0x00000005, 0xfffffff9, 0xfffffffb, 0xfffffffb, 0xfffffffd, 0xfffffffd,
      0xffffffff, 0x00000000, 0x00000000, 0x00000003, 0xffffffff, 0x00000005, 0xfffffffd, 0x00000007,
      0xfffffffb, 0x00000007, 0x00000004, 0x00000000, 0x00000000, 0x00000001, 0x6fc4e5c0, 0x00000001,
      0x6fc4fec0, 0x00000000, 0x00000000, 0x00000001, 0x6fc4f4b0, 0x00000001, 0x6fc527b0, 0x00000001,
      0x6fc52790, 0x00000068, 0x00000069, 0x0000006a, 0x0000006b, 0x00000002,
    ]
    for (let i = 0; i < objectSpawnerData.length; i++) {
      m.setU32((0x6fd2e190 + i * 4) >>> 0, objectSpawnerData[i]! >>> 0)
    }
  }
  // Hydrate D2Game .data chest-cluster descriptor block (`0x6FD2E608..0x6FD2E628`, 8 dwords = 32B
  // populated by D2Game.dll CRT `_initterm` static initializer `0x6FD17920` via `__xc_a` slot
  // `0x6FD1F014` at `DllMain`, read by `OBJECTS_SpawnChestClusterInRoom_6FC52DF0_113c`).
  // Guard tail `0x6FD2E624` strictly with `hasLoadedU32_113c` (not `=== 0`, because pre-`DllMain`
  // `d2game-datatbls-113c.img.gz` holds zero there and must remain zero-write).
  if (
    !hasLoadedU32_113c(m, 0x6fd2e608) ||
    (m.u32(0x6fd2e608) >>> 0) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2e624)
  ) {
    const chestClusterDesc: readonly number[] = [
      0x6fd2e230, 6, 0x6fd2e264, 5, 0x6fd2e290, 5, 0x6fd2e2bc, 7,
    ]
    for (let i = 0; i < chestClusterDesc.length; i++) {
      m.setU32((0x6fd2e608 + i * 4) >>> 0, chestClusterDesc[i]! >>> 0)
    }
  }
  // Hydrate D2Game .data Fallen Shaman preset pack table (`0x6FD2F3C0..0x6FD2F3FC`, 60B = 15 dwords).
  if (
    !hasLoadedU32_113c(m, 0x6fd2f3c0) ||
    m.u32(0x6fd2f3c0) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2f3f8) ||
    m.u32(0x6fd2f3f8) === 0
  ) {
    const fallenShamanPack: readonly number[] = [
      4, 0, 1,
      1, 1, 1,
      1, 0xffffffff, 3,
      0xffffffff, 0xffffffff, 3,
      0xffffffff, 1, 3,
    ]
    for (let i = 0; i < fallenShamanPack.length; i++) {
      m.setU32((0x6fd2f3c0 + i * 4) >>> 0, fallenShamanPack[i]! >>> 0)
    }
  }
  // Hydrate D2Game .data MonUMod callback matrix (`0x6FD2F448..0x6FD2F850`, 43x6 dwords = 1,032B).
  if (
    !hasLoadedU32_113c(m, 0x6fd2f448) ||
    !hasLoadedU32_113c(m, 0x6fd2f4fc) ||
    m.u32(0x6fd2f4fc) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2f6d0) ||
    m.u32(0x6fd2f6d0) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2f840) ||
    m.u32(0x6fd2f840) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2f84c)
  ) {
    m.fill(0x6fd2f448, 43 * 24, 0)
    const monUModMatrixEntries: readonly [number, number][] = [
      [45, 0x6fc44250], [55, 0x6fc41bb0], [56, 0x6fc466b0], [61, 0x6fc41a90],
      [62, 0x6fc46230], [84, 0x6fc418a0], [91, 0x6fc43bf0], [103, 0x6fc41ad0],
      [104, 0x6fc46320], [106, 0x6fc468c0], [109, 0x6fc41a90], [110, 0x6fc462d0],
      [114, 0x6fc41b30], [119, 0x6fc43670], [121, 0x6fc41b00], [122, 0x6fc460d0],
      [128, 0x6fc43440], [133, 0x6fc45e60], [138, 0x6fc45cc0], [147, 0x6fc44440],
      [162, 0x6fc42b60], [167, 0x6fc43650], [179, 0x6fc45ad0], [187, 0x6fc41a90],
      [188, 0x6fc465e0], [193, 0x6fc41a90], [194, 0x6fc44300], [199, 0x6fc43390],
      [200, 0x6fc457d0], [205, 0x6fc43570], [206, 0x6fc43e20], [211, 0x6fc41a70],
      [241, 0x6fc42b10], [248, 0x6fc43320], [253, 0x6fc41a90], [254, 0x6fc46520],
    ]
    for (let i = 0; i < monUModMatrixEntries.length; i++) {
      const [idx, va] = monUModMatrixEntries[i]!
      m.setU32((0x6fd2f448 + idx * 4) >>> 0, va >>> 0)
    }
  }
  // Hydrate D2Game .data single-player save enable flag (`0x6FD2D8BC = 1`, verified vs D2Game.dll),
  // read by `PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c` during player death save.
  if (!hasLoadedU32_113c(m, 0x6fd2d8bc) || (m.u32(0x6fd2d8bc) >>> 0) === 0) {
    m.setU32(0x6fd2d8bc, 1)
  }
  // Hydrate D2Game IAT `IsBadCodePtr` (`0x6FD18D14 = 0`, matching `k4-quest-replay-113c.ts:1351`),
  // read by `SKILLS_ForEachUnitInSearchRadius_6FCBEEB0_113c` (Baal `cid=543`, Redemption, etc.).
  if (!hasLoadedU32_113c(m, 0x6fd18d14)) {
    m.setU32(0x6fd18d14, 0)
  }
  // Hydrate D2Game .data Andariel quest drop gem FourCC tables (`0x6FD2A4D8` 28B chipped,
  // `0x6FD2A4F4` 28B standard), read by `ACT1Q6_OnAndarielKilled_6FC87E00_113c`.
  if (
    !hasLoadedU32_113c(m, 0x6fd2a4d8) ||
    m.u32(0x6fd2a4d8) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2a4f0) ||
    m.u32(0x6fd2a4f0) === 0
  ) {
    const andarielChippedGems: readonly number[] = [
      0x20766367, 0x20726367, 0x20626367, 0x20796367, 0x20676367, 0x20776367, 0x20636b73,
    ]
    for (let i = 0; i < andarielChippedGems.length; i++) {
      m.setU32((0x6fd2a4d8 + i * 4) >>> 0, andarielChippedGems[i]! >>> 0)
    }
  }
  if (
    !hasLoadedU32_113c(m, 0x6fd2a4f4) ||
    m.u32(0x6fd2a4f4) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2a50c) ||
    m.u32(0x6fd2a50c) === 0
  ) {
    const andarielStandardGems: readonly number[] = [
      0x20767367, 0x20727367, 0x20627367, 0x20797367, 0x20677367, 0x20777367, 0x20756b73,
    ]
    for (let i = 0; i < andarielStandardGems.length; i++) {
      m.setU32((0x6fd2a4f4 + i * 4) >>> 0, andarielStandardGems[i]! >>> 0)
    }
  }
  const itemClearFlags = [0x20, 0x02, 0x08, 0x80, 0x40, 0x01, 0x200, 0x40000]
  m.setU32(0x6fd2f0c8, itemClearFlags.length)
  for (let i = 0; i < itemClearFlags.length; i++) {
    m.setU32((0x6fd2f0cc + i * 4) >>> 0, itemClearFlags[i]! >>> 0)
  }
  const itemClearCmdFlags = [
    0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x100, 0x40000, 0x400, 0x800,
    0x1000, 0x2000, 0x200, 0x4000, 0x8000, 0x10000, 0x20000, 0x80000, 0x100000, 0x200000,
  ]
  m.setU32(0x6fd2f0ec, itemClearCmdFlags.length)
  for (let i = 0; i < itemClearCmdFlags.length; i++) {
    m.setU32((0x6fd2f0f0 + i * 4) >>> 0, itemClearCmdFlags[i]! >>> 0)
  }
  for (let i = 0; i < 9; i++) {
    const bonus = PLAYER_BONUS_TABLE_9_113C[i]! >>> 0
    m.setU32((D2GAME_PLAYER_HP_BONUS_TABLE_VA_113C + i * 4) >>> 0, bonus)
    m.setU32((D2GAME_PLAYER_EXP_BONUS_TABLE_VA_113C + i * 4) >>> 0, bonus)
  }
  for (let i = 0; i < FLOOR_CROSS_OFFSETS_113C.length; i++) {
    m.setU32(
      (D2GAME_FLOOR_CROSS_OFFSETS_VA_113C + i * 4) >>> 0,
      FLOOR_CROSS_OFFSETS_113C[i]! >>> 0,
    )
  }
  for (let i = 0; i < FETISH_RING_OFFSETS_113C.length; i++) {
    m.setU32(
      (D2GAME_FETISH_RING_OFFSETS_VA_113C + i * 4) >>> 0,
      FETISH_RING_OFFSETS_113C[i]! >>> 0,
    )
  }
  hydrateD2GameAiDispatchTables113c(m)
  hydrateD2GameSkillDispatchTables113c(m)
  m.setU32(D2GAME_CHEST_GARGOYLE_PTRS_VA_113C, 0x6fd22910)
  const initBssDword = (addr: number): void => {
    if (alreadyBoundSameTables) {
      try {
        void m.u32(addr)
        return
      } catch {
        // unloaded in SparseMemory113c -> initialize to 0
      }
    }
    m.setU32(addr, 0)
  }
  initBssDword(D2GAME_GLOBAL_SEED_COUNTER_VA_113C)
  initBssDword(0x6fd31f90)
  initBssDword(0x6fd31c3c)
  initBssDword(0x6fd31c20)
  initBssDword(0x6fd31c1c)
  initBssDword(0x6fd286a0)
  initBssDword(0x6fd18d10)
  const hirelingBonus9 = [0, 0, 8, 16, 24, 32, 40, 48, 56]
  for (let i = 0; i < hirelingBonus9.length; i++) {
    m.setU32((0x6fd1bbf0 + i * 4) >>> 0, hirelingBonus9[i]! >>> 0)
  }
  const strStartedQuest = 'Started quest\0'
  for (let i = 0; i < strStartedQuest.length; i++) {
    m.setU8((0x6fd1bf08 + i) >>> 0, strStartedQuest.charCodeAt(i) & 0xff)
  }
  const strChangingState = 'changing state to %d\n\0'
  for (let i = 0; i < strChangingState.length; i++) {
    m.setU8((0x6fd1cc2c + i) >>> 0, strChangingState.charCodeAt(i) & 0xff)
  }
  const q1Map = [0xffffffff, 0, 1, 2, 3, 4]
  for (let i = 0; i < q1Map.length; i++) {
    m.setU32((0x6fd28a30 + i * 4) >>> 0, q1Map[i]! >>> 0)
  }
  const q2Map = [0xffffffff, 0, 1, 2, 3, 4, 154, 146]
  for (let i = 0; i < q2Map.length; i++) {
    m.setU32((0x6fd28ee0 + i * 4) >>> 0, q2Map[i]! >>> 0)
  }
  const q5Map = [0xffffffff, 0, 1, 2, 3, 4]
  for (let i = 0; i < q5Map.length; i++) {
    m.setU32((0x6fd29390 + i * 4) >>> 0, q5Map[i]! >>> 0)
  }
  const q3Map = [0xffffffff, 0xffffffff, 0, 1, 2, 3]
  for (let i = 0; i < q3Map.length; i++) {
    m.setU32((0x6fd2a00c + i * 4) >>> 0, q3Map[i]! >>> 0)
  }
}

function sx8(v: number): number {
  return (v << 24) >> 24
}

function sx16(v: number): number {
  return (v << 16) >> 16
}

function stepSeed64Inline(m: Memory113c, pSeed: number): number {
  const lo = m.u32(pSeed >>> 0) >>> 0
  const hi = m.u32((pSeed + 4) >>> 0) >>> 0
  const prod = BigInt(lo) * 0x6ac690c5n + BigInt(hi)
  const newLo = Number(prod & 0xffffffffn) >>> 0
  const newHi = Number((prod >> 32n) & 0xffffffffn) >>> 0
  m.setU32(pSeed >>> 0, newLo)
  m.setU32((pSeed + 4) >>> 0, newHi)
  return newLo
}

function rollSeedModInline(m: Memory113c, pSeed: number, nMax: number): number {
  const maxSigned = nMax | 0
  if (maxSigned <= 0) return 0
  const newLo = stepSeed64Inline(m, pSeed)
  const maxU = maxSigned >>> 0
  if ((maxU & ((maxU - 1) >>> 0)) === 0) {
    return (newLo & ((maxU - 1) >>> 0)) | 0
  }
  return ((newLo >>> 0) % maxU) | 0
}

function countRoomsInActLevelInline(m: Memory113c, pAct: number, nLevelId: number): number {
  if (pAct === 0) return 0
  const pActMisc = m.u32((pAct + 0x48) >>> 0)
  if (pActMisc === 0) return 0
  let pLevel = m.u32((pActMisc + 0x47c) >>> 0)
  while (pLevel !== 0) {
    if ((m.u32((pLevel + 0x1d0) >>> 0) | 0) === (nLevelId | 0)) {
      return m.u32((pLevel + 0x14) >>> 0) | 0
    }
    pLevel = m.u32((pLevel + 0x1ac) >>> 0)
  }
  return 0
}

function invokeMonsterCreateHook(
  m: Memory113c,
  pArgs: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  if (hooks === undefined || hooks.onMonsterCreate === undefined) {
    return MONSTER_Create113c(m, pArgs, hooks) >>> 0
  }
  return (
    hooks.onMonsterCreate(m, {
      pArgs,
      pGame: m.u32(pArgs) >>> 0,
      pRoom: m.u32((pArgs + 0x04) >>> 0) >>> 0,
      pCoordNode: m.u32((pArgs + 0x08) >>> 0) >>> 0,
      nClassId: m.u32((pArgs + 0x0c) >>> 0) | 0,
      nMode: m.u32((pArgs + 0x10) >>> 0) | 0,
      pLeader: m.u32((pArgs + 0x14) >>> 0) >>> 0,
      x: m.u32((pArgs + 0x18) >>> 0) | 0,
      y: m.u32((pArgs + 0x1c) >>> 0) | 0,
      nMaxRadius: m.u32((pArgs + 0x20) >>> 0) | 0,
      wFlags: m.u16((pArgs + 0x24) >>> 0) & 0xffff,
    }) >>> 0
  )
}

/**
 * Returns the X coordinate of `pUnit` (static path `+0x0C` for types `2, 4, 5`;
 * `PATH_GetPosX` for dynamic path types `0, 1, 3`).
 *
 * @va D2Game:0x6FC21100 (41B)
 */
export function UNIT_GetPosX113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC21100)
  const dwType = m.u32(pUnit >>> 0) | 0
  if (dwType === 2 || (dwType > 3 && dwType <= 5)) {
    const pStaticPath = m.u32((pUnit + 0x2c) >>> 0)
    return m.u32((pStaticPath + 0x0c) >>> 0) | 0
  }
  const pDynamicPath = m.u32((pUnit + 0x2c) >>> 0)
  if (pDynamicPath === 0) return 0
  return PATH_GetPosX113c(m, pDynamicPath) | 0
}

/**
 * Returns the Y coordinate of `pUnit` (static path `+0x10` for types `2, 4, 5`;
 * `PATH_GetPosY` for dynamic path types `0, 1, 3`).
 *
 * @va D2Game:0x6FC21130 (41B)
 */
export function UNIT_GetPosY113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC21130)
  const dwType = m.u32(pUnit >>> 0) | 0
  if (dwType === 2 || (dwType > 3 && dwType <= 5)) {
    const pStaticPath = m.u32((pUnit + 0x2c) >>> 0)
    return m.u32((pStaticPath + 0x10) >>> 0) | 0
  }
  const pDynamicPath = m.u32((pUnit + 0x2c) >>> 0)
  if (pDynamicPath === 0) return 0
  return PATH_GetPosY113c(m, pDynamicPath) | 0
}

/**
 * Fastcall/register `[0..nMax)` PRNG helper (`ecx = pSeed, esi = nMax`).
 *
 * @va D2Game:0x6FC211D0 (69B)
 */
export function SEED_RollLimitedFast113c(m: Memory113c, pSeed: number, nMax: number): number {
  hitD2GameVa113c(0x6FC211D0)
  return rollSeedModInline(m, pSeed, nMax)
}

/**
 * Looks up `D2MonStatsTxt*` (`sgptDataTables->pMonStatsTxt + nClassId * 0x1A8`).
 *
 * @va D2Game:0x6FC21220 (38B)
 */
export function MONSTATS_GetRecordPtr113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC21220)
  const id = nClassId | 0
  if (id < 0) return 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  const nCount = m.u32((pTables + 0xa80) >>> 0) | 0
  if (id >= nCount) return 0
  const pBase = m.u32((pTables + 0xa78) >>> 0)
  return (pBase + Math.imul(id, 0x1a8)) >>> 0
}

/**
 * Returns `pRoom` if `(x, y)` lies inside `pRoom`'s subtile bounds (`+0x4C..+0x58`),
 * else scans `DUNGEON_GetAdjacentRoomsListFromRoom(pRoom)`.
 *
 * @va D2Game:0x6FC21280 (155B)
 */
export function ROOM_FindRoomContainingSubtile113c(
  m: Memory113c,
  pRoom: number,
  x: number,
  y: number,
): number {
  hitD2GameVa113c(0x6FC21280)
  if (pRoom === 0) return 0
  const sx = x | 0
  const sy = y | 0
  const rx = m.u32((pRoom + 0x4c) >>> 0) | 0
  const rw = m.u32((pRoom + 0x54) >>> 0) | 0
  const ry = m.u32((pRoom + 0x50) >>> 0) | 0
  const rh = m.u32((pRoom + 0x58) >>> 0) | 0
  if (sx >= rx && sx < ((rx + rw) | 0) && sy >= ry && sy < ((ry + rh) | 0)) {
    return pRoom >>> 0
  }
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 16) >>> 0
  try {
    const pCount = sp
    const ppRooms = (sp + 4) >>> 0
    m.setU32(pCount, 0)
    m.setU32(ppRooms, 0)
    DUNGEON_GetAdjacentRoomsListFromRoom113c(m, pRoom, ppRooms, pCount)
    const count = m.u32(pCount) >>> 0
    const pList = m.u32(ppRooms) >>> 0
    for (let i = 0; i < count; i++) {
      const pAdj = m.u32((pList + i * 4) >>> 0)
      if (pAdj === 0) continue
      const ax = m.u32((pAdj + 0x4c) >>> 0) | 0
      const aw = m.u32((pAdj + 0x54) >>> 0) | 0
      const ay = m.u32((pAdj + 0x50) >>> 0) | 0
      const ah = m.u32((pAdj + 0x58) >>> 0) | 0
      if (sx >= ax && sx < ((ax + aw) | 0) && sy >= ay && sy < ((ay + ah) | 0)) {
        return pAdj >>> 0
      }
    }
    return 0
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Looks up `D2MonStats2Txt*` from `nClassId` via `MonStatsTxt[nClassId].wMonStatsEx` (`+0x18`).
 *
 * @va D2Game:0x6FC21320 (67B)
 */
export function MONSTATS2_GetRecordPtr113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC21320)
  const id = nClassId | 0
  if (id < 0) return 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (id >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return 0
  const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(id, 0x1a8)) >>> 0
  const statsEx = sx16(m.u16((pMonStats + 0x18) >>> 0))
  if (statsEx < 0 || statsEx >= (m.u32((pTables + 0xa98) >>> 0) | 0)) return 0
  return (m.u32((pTables + 0xa90) >>> 0) + Math.imul(statsEx, 0x134)) >>> 0
}

/**
 * Stores `pCoordNode` into `pUnit->pMonsterData->pRoomCoordNode` (`+0x50`).
 *
 * @va D2Game:0x6FC21390 (26B)
 */
export function MONSTER_SetSpawnRoomCoordNode113c(
  m: Memory113c,
  pUnit: number,
  pCoordNode: number,
): void {
  hitD2GameVa113c(0x6FC21390)
  if (pUnit === 0) return
  if ((m.u32(pUnit) | 0) !== 1) return
  const pMonsterData = m.u32((pUnit + 0x14) >>> 0)
  if (pMonsterData === 0) return
  m.setU32((pMonsterData + 0x50) >>> 0, pCoordNode >>> 0)
}

/**
 * Tests bit `nBit` in `D2MonStats2Txt.dwFlags` (`+0x04`) via `gdwBitMasks`.
 *
 * @va D2Game:0x6FC213B0 (97B)
 */
export function MONSTATS2_CheckFlagBit113c(m: Memory113c, nClassId: number, nBit: number): number {
  hitD2GameVa113c(0x6FC213B0)
  const pMonStats2 = MONSTATS2_GetRecordPtr113c(m, nClassId)
  if (pMonStats2 === 0) return 0
  const bit = nBit | 0
  const byteVal = m.u8((pMonStats2 + 0x04 + (bit >> 3)) >>> 0)
  const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C)
  const mask = m.u32((pMasks + ((bit & 7) << 2)) >>> 0)
  return (mask & byteVal) >>> 0
}

/**
 * Looks up `D2SkillsTxt*` (`sgptDataTables->pSkillsTxt + nSkillId * 0x23C`).
 *
 * @va D2Game:0x6FC21420 (38B)
 */
export function SKILLS_GetRecordPtrFast113c(m: Memory113c, nSkillId: number): number {
  hitD2GameVa113c(0x6FC21420)
  const id = nSkillId | 0
  if (id < 0) return 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (id >= (m.u32((pTables + 0xba0) >>> 0) | 0)) return 0
  return (m.u32((pTables + 0xb98) >>> 0) + Math.imul(id, 0x23c)) >>> 0
}

/**
 * Advances `pSeed` (`esi`) and masks low 32 bits with `(nPow2 - 1)`.
 *
 * @va D2Game:0x6FC21450 (37B)
 */
export function SEED_RollMaskFast113c(m: Memory113c, pSeed: number, nPow2: number): number {
  hitD2GameVa113c(0x6FC21450)
  const newLo = stepSeed64Inline(m, pSeed)
  return (newLo & (((nPow2 | 0) - 1) >>> 0)) >>> 0
}

/**
 * Tests animation mode bit `nModeBit` in `D2MonStats2Txt.dwModeFlags` (`+0xF0`).
 *
 * @va D2Game:0x6FC21560 (100B)
 */
export function MONSTATS2_CheckModeBit113c(
  m: Memory113c,
  nClassId: number,
  nModeBit: number,
): number {
  hitD2GameVa113c(0x6FC21560)
  const pMonStats2 = MONSTATS2_GetRecordPtr113c(m, nClassId)
  if (pMonStats2 === 0) return 0
  const bit = nModeBit | 0
  const byteVal = m.u8((pMonStats2 + 0xf0 + (bit >> 3)) >>> 0)
  const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C)
  const mask = m.u32((pMasks + ((bit & 7) << 2)) >>> 0)
  return (mask & byteVal) >>> 0
}

/**
 * Tests bit `nBit` in `D2MonStatsTxt.dwFlags` (`+0x0C`) via `gdwBitMasks`.
 *
 * @va D2Game:0x6FC215D0 (68B)
 */
export function MONSTATS_CheckFlagBit113c(m: Memory113c, nClassId: number, nBit: number): number {
  hitD2GameVa113c(0x6FC215D0)
  const pMonStats = MONSTATS_GetRecordPtr113c(m, nClassId)
  if (pMonStats === 0) return 0
  const bit = nBit | 0
  const byteVal = m.u8((pMonStats + 0x0c + (bit >> 3)) >>> 0)
  const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C)
  const mask = m.u32((pMasks + ((bit & 7) << 2)) >>> 0)
  return (mask & byteVal) >>> 0
}

/**
 * Rolls half-open `[nMin, nMax)` (`ecx = pSeed, edi = nMin, eax = nMax`).
 * Returns `nMin` without stepping `pSeed` when `nMax <= nMin`.
 *
 * @va D2Game:0x6FC21780 (81B)
 */
export function SEED_RollRangeHalfOpen113c(
  m: Memory113c,
  pSeed: number,
  nMin: number,
  nMax: number,
): number {
  hitD2GameVa113c(0x6FC21780)
  const minS = nMin | 0
  const maxS = nMax | 0
  if (maxS <= minS) return minS
  const span = (maxS - minS) | 0
  return (minS + rollSeedModInline(m, pSeed, span)) | 0
}

/**
 * Returns `nClassId` if `0 <= nClassId < nMonStatsTxtRecordCount`, else `-1`.
 *
 * @va D2Game:0x6FC21850 (24B)
 */
export function MONSTATS_ValidateClassId113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC21850)
  const id = nClassId | 0
  if (id < 0) return -1
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (id >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return -1
  return id
}

/**
 * Returns `MonStatsTxt[nClassId].wBaseId` (`+0x02`, sign-extended), or `nClassId` if out of range.
 *
 * @va D2Game:0x6FC21870 (41B)
 */
export function MONSTATS_GetBaseIdFromClassId113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC21870)
  const id = nClassId | 0
  if (id < 0) return id
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (id >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return id
  const pBase = m.u32((pTables + 0xa78) >>> 0)
  const pRec = (pBase + Math.imul(id, 0x1a8)) >>> 0
  if (pRec === 0) return id
  return sx16(m.u16((pRec + 2) >>> 0))
}

/**
 * Returns `MonStatsTxt[pUnit->dwClassId].wBaseId` for monster units (`dwUnitType == 1`), else `-1`.
 *
 * @va D2Game:0x6FC218A0 (59B)
 */
export function MONSTER_GetBaseIdFromUnit113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC218A0)
  if (pUnit === 0) return -1
  if ((m.u32(pUnit) | 0) !== 1) return -1
  const nClassId = m.u32((pUnit + 4) >>> 0) | 0
  return MONSTATS_GetBaseIdFromClassId113c(m, nClassId)
}

/**
 * Returns squared Euclidean subtile distance `(xA - xB)^2 + (yA - yB)^2` between two units.
 *
 * @va D2Game:0x6FC21900 (225B)
 */
export function UNIT_CalcSqDistSubtiles113c(m: Memory113c, pUnitA: number, pUnitB: number): number {
  hitD2GameVa113c(0x6FC21900)
  const dx = (UNIT_GetPosX113c(m, pUnitA) - UNIT_GetPosX113c(m, pUnitB)) | 0
  const dy = (UNIT_GetPosY113c(m, pUnitA) - UNIT_GetPosY113c(m, pUnitB)) | 0
  return (Math.imul(dx, dx) + Math.imul(dy, dy)) | 0
}

/**
 * Looks up `D2MonPropTxt*` (`sgptDataTables + 0xC30`, stride `0x138`) via `MonStatsTxt.wMonProp` (`+0x1A`).
 *
 * @va D2Game:0x6FC219F0 (78B)
 */
export function MONPROP_GetRecordPtrFromClassId113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC219F0)
  const id = nClassId | 0
  if (id < 0) return 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (id >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return 0
  const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(id, 0x1a8)) >>> 0
  if (pMonStats === 0) return 0
  const wMonProp = sx16(m.u16((pMonStats + 0x1a) >>> 0))
  if (wMonProp < 0 || wMonProp >= (m.u32((pTables + 0xc34) >>> 0) | 0)) return 0
  return (m.u32((pTables + 0xc30) >>> 0) + Math.imul(wMonProp, 0x138)) >>> 0
}

/**
 * Looks up `D2MonSeqTxt*` (`sgptDataTables + 0xBE0`, stride `0x1C`) via `MonStatsTxt.wAiId` (`+0x2A`).
 *
 * @va D2Game:0x6FC21C80 (65B)
 */
export function MONSEQ_GetRecordPtrFromClassId113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC21C80)
  const id = nClassId | 0
  if (id < 0) return 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (pTables === 0) return 0
  if (id >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return 0
  const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(id, 0x1a8)) >>> 0
  if (pMonStats === 0) return 0
  const wSeq = sx16(m.u16((pMonStats + 0x2a) >>> 0))
  if (wSeq < 0) return 0
  const nEquipCount = m.u32((pTables + 0xbe4) >>> 0) | 0
  if (nEquipCount > 0 && wSeq >= nEquipCount) return 0
  const pEquipBase = m.u32((pTables + 0xbe0) >>> 0) >>> 0
  if (pEquipBase === 0) return 0
  return (pEquipBase + Math.imul(wSeq, 0x1c)) >>> 0
}

/**
 * Reads `pUnit->pPlayerData->dwField158` (`+0x158`) for player units (`dwUnitType == 0`).
 *
 * @va D2Game:0x6FC21D90 (26B)
 */
export function PLAYER_GetParam158_113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC21D90)
  if (pUnit === 0) return 0
  if ((m.u32(pUnit) | 0) !== 0) return 0
  const pPlayerData = m.u32((pUnit + 0x14) >>> 0)
  if (pPlayerData === 0) return 0
  return m.u32((pPlayerData + 0x158) >>> 0) | 0
}

/**
 * Reads `pUnit->pPlayerData->dwField15C` (`+0x15C`) for player units (`dwUnitType == 0`).
 *
 * @va D2Game:0x6FC21DB0 (26B)
 */
export function PLAYER_GetParam15C_113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC21DB0)
  if (pUnit === 0) return 0
  if ((m.u32(pUnit) | 0) !== 0) return 0
  const pPlayerData = m.u32((pUnit + 0x14) >>> 0)
  if (pPlayerData === 0) return 0
  return m.u32((pPlayerData + 0x15c) >>> 0) | 0
}

/**
 * Rolls chest trap type (`0` or `[1..8]`) into `pUnit->pObjectData->bChestFlags` (`+0x04`)
 * using `pObjInit->pSeed` (`+0x0C`, pointing to `pGame->tSeed`).
 *
 * @va D2Game:0x6FC4EA40 (141B)
 */
export function OBJECTS_RollChestTrapType113c(m: Memory113c, pObjInit: number): void {
  hitD2GameVa113c(0x6FC4EA40)
  const pRoom = m.u32((pObjInit + 0x08) >>> 0)
  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  const pLevelsTxt = DATATBLS_GetLevelsTxtRecord113c(m, nLevelId)
  const pSeed = m.u32((pObjInit + 0x0c) >>> 0)
  const roll = (stepSeed64Inline(m, pSeed) >>> 0) % 100
  const nMonLvl = sx16(m.u16((pLevelsTxt + 0x10) >>> 0))
  const bias = nMonLvl < 0 ? 7 : 0
  const threshold = ((((nMonLvl + bias) >> 3) + 5) & 0xffff) >>> 0
  let trapType = 0
  if (roll < threshold) {
    trapType = SEED_RollRangeHalfOpen113c(m, pSeed, 1, 9) & 0xff
  }
  const pUnit = m.u32((pObjInit + 0x04) >>> 0)
  const pObjData = m.u32((pUnit + 0x14) >>> 0)
  m.setU8((pObjData + 0x04) >>> 0, trapType)
}

/**
 * Initializes chest trap, lock bit (`0x80`), and chest drop `tSeed` (`3` `pGame->tSeed` rolls when lockable, `2` otherwise).
 *
 * @va D2Game:0x6FC4ECB0 (182B)
 */
export function OBJECTS_InitChestLockAndSeed113c(m: Memory113c, pObjInit: number): void {
  hitD2GameVa113c(0x6FC4ECB0)
  OBJECTS_RollChestTrapType113c(m, pObjInit)
  const pUnit = m.u32((pObjInit + 0x04) >>> 0)
  const pObjData = m.u32((pUnit + 0x14) >>> 0)
  let flags = m.u8((pObjData + 0x04) >>> 0)
  const pRoom = m.u32((pObjInit + 0x08) >>> 0)
  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  const pLevelsTxt = DATATBLS_GetLevelsTxtRecord113c(m, nLevelId)
  const pObjectsTxt = m.u32((pObjInit + 0x10) >>> 0)
  const pSeed = m.u32((pObjInit + 0x0c) >>> 0)
  if (m.u8((pObjectsTxt + 0x171) >>> 0) !== 0) {
    const lockRoll = (stepSeed64Inline(m, pSeed) >>> 0) % 100
    const nMonLvl = sx16(m.u16((pLevelsTxt + 0x10) >>> 0))
    const signBit = nMonLvl < 0 ? -1 : 0
    const lockChance = (((nMonLvl - signBit) >> 1) + 8) | 0
    if ((lockRoll | 0) < lockChance) {
      flags = (flags | 0x80) & 0xff
    } else {
      flags &= 0x7f
    }
  } else {
    flags &= 0x7f
  }
  const chestSeedRoll = (((stepSeed64Inline(m, pSeed) >>> 0) % 0xfffe) + 1) >>> 0
  SEED_InitLowSeed113c(m, (pUnit + 0x20) >>> 0, chestSeedRoll)
  const pUnitAfter = m.u32((pObjInit + 0x04) >>> 0)
  const pObjDataAfter = m.u32((pUnitAfter + 0x14) >>> 0)
  m.setU8((pObjDataAfter + 0x04) >>> 0, flags)
}

/**
 * Picks a shrine ID from `pGame->pObjectControl` (`+0x10F0`) group `1..4` (up to `8` level-requirement retries).
 * Note: `0x6FC4EE0E` calls `D2Common.#10834` (`DATATBLS_GetShrinesTxtRecord`), checking `dwLevelMin` at `+0xB4`?
 * Wait: `0x6FC2B2CA` is `D2Common.#10403` (`DATATBLS_GetObjGroupTxtRecord`) or `#10834`? Verified in step 316:
 * `0x6FC2B2CA` -> `D2Common.dll:#10403` (`DATATBLS_GetObjGroupTxtRecord113c`, whose `+0xB4` in `ShrinesTxt`? Wait:
 * `DATATBLS_GetObjGroupTxtRecord113c` IS `D2Common.#10403` in `datatbls-113c.ts`!).
 *
 * @va D2Game:0x6FC4ED70 (232B)
 */
export function OBJECTS_PickShrineIdFromControlGroup113c(
  m: Memory113c,
  nGroupIdx: number,
  pGame: number,
  nLevelId: number,
): number {
  hitD2GameVa113c(0x6FC4ED70)
  let grp = nGroupIdx & 0xff
  if (grp === 0 || grp > 4) grp = 2
  const pObjCtrl = m.u32((pGame + 0x10f0) >>> 0)
  const count0 = m.u32((pObjCtrl + 8 + grp * 4) >>> 0) | 0
  if (count0 === 0) {
    throw new Error('OBJECTS_PickShrineIdFromControlGroup113c: empty shrine group (line 716)')
  }
  const pCtrlGroups = (pObjCtrl + 8) >>> 0
  let shrineId = 1
  for (let tries = 8; tries > 0; tries--) {
    const count = m.u32((pCtrlGroups + grp * 4) >>> 0) | 0
    const pCtrlSeed = m.u32((pGame + 0x10f0) >>> 0)
    const idx = count > 0 ? rollSeedModInline(m, pCtrlSeed, count) : 0
    const pArr = m.u32((pCtrlGroups + 0x20 + grp * 4) >>> 0)
    shrineId = m.u32((pArr + idx * 4) >>> 0) | 0
    if (shrineId === 0) shrineId = 1
    const pRec = DATATBLS_GetObjGroupTxtRecord113c(m, shrineId)
    if ((nLevelId >>> 0) >= (m.u32((pRec + 0xb4) >>> 0) >>> 0)) {
      break
    }
  }
  return shrineId
}

/**
 * Initializes shrine subtype (`pObjData + 0x04`) and attaches shrine record via `UNITS_SetObjectShrineTxt`.
 *
 * @va D2Game:0x6FC4EF90 (316B)
 */
export function OBJECTS_InitShrineType113c(m: Memory113c, pObjInit: number): void {
  hitD2GameVa113c(0x6FC4EF90)
  const pRoom = m.u32((pObjInit + 0x08) >>> 0)
  const pObjectsTxt = m.u32((pObjInit + 0x10) >>> 0)
  const nParm0 = m.u32((pObjectsTxt + 0x178) >>> 0) | 0
  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  let shrineId: number
  if (nParm0 === 0) {
    const lvl = DUNGEON_GetLevelIdFromRoom113c(m, m.u32((pObjInit + 0x08) >>> 0))
    shrineId = 1
    for (let tries = 8; tries > 0; tries--) {
      const nCount = (DATATBLS_GetObjGroupTxtRecordCount113c(m) - 1) | 0
      const pSeed = m.u32((pObjInit + 0x0c) >>> 0)
      const roll = nCount > 0 ? rollSeedModInline(m, pSeed, nCount) : 0
      shrineId = (roll + 1) | 0
      const pRec = DATATBLS_GetObjGroupTxtRecord113c(m, shrineId)
      if ((lvl >>> 0) >= (m.u32((pRec + 0xb4) >>> 0) >>> 0)) {
        break
      }
    }
  } else {
    let grp: number
    if (nParm0 === 1) {
      grp = 2
    } else if (nParm0 === 2) {
      grp = 3
    } else {
      const pSeed = m.u32((pObjInit + 0x0c) >>> 0)
      const mod10 = (stepSeed64Inline(m, pSeed) >>> 0) % 10
      grp = mod10 === 0 ? 1 : 4
    }
    shrineId = OBJECTS_PickShrineIdFromControlGroup113c(
      m,
      grp,
      m.u32(pObjInit),
      nLevelId,
    )
  }
  if (shrineId === 5) shrineId = 3
  else if (shrineId === 4) shrineId = 2
  else if (shrineId === 16) shrineId = 18

  const pUnit = m.u32((pObjInit + 0x04) >>> 0)
  const pObjData = m.u32((pUnit + 0x14) >>> 0)
  m.setU8((pObjData + 0x04) >>> 0, shrineId & 0xff)
  const pShrineRec = DATATBLS_GetObjGroupTxtRecord113c(m, shrineId)
  UNITS_SetObjectShrineTxt113c(m, m.u32((pObjInit + 0x04) >>> 0), pShrineRec)
}

/**
 * Spawns density-scaled random objects in `pRoom` using `pGame->pObjectControl` (`+0x10F0`) seed.
 *
 * @va D2Game:0x6FC52CE0 (268B)
 */
export function OBJECTS_SpawnDensityObjectsInRoom113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  nDensity: number,
  nObjectId: number,
  nProb: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FC52CE0)
  const densByte = nDensity & 0xff
  if (densByte > 0x80) {
    throw new Error('OBJECTS_SpawnDensityObjectsInRoom113c: nDensity > 128 (line 2148)')
  }
  const pObjectsTxt = DATATBLS_GetObjectsTxtRecord113c(m, nObjectId)
  const sizeX = m.u32((pObjectsTxt + 0xd0) >>> 0) | 0
  const sizeY = m.u32((pObjectsTxt + 0xd4) >>> 0) | 0

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 32) >>> 0
  let pRoomW = 0
  let pRoomH = 0
  try {
    DUNGEON_GetRoomCoordinates113c(m, pRoom, sp)
    pRoomW = m.u32((sp + 0x08) >>> 0) | 0
    pRoomH = m.u32((sp + 0x0c) >>> 0) | 0
  } finally {
    regpopStackPtr = sp
  }

  const pObjCtrl = m.u32((pGame + 0x10f0) >>> 0)
  const probRoll = (stepSeed64Inline(m, pObjCtrl) >>> 0) % 100
  if (probRoll > (nProb & 0xffff)) {
    return 0
  }

  const areaScaled = Math.imul(pRoomH, pRoomW) >> 7
  const count = Math.imul(areaScaled, densByte) >> 8
  let lastObj = 0
  for (let i = 0; i < count; i++) {
    lastObj =
      hooks !== undefined && hooks.onSpawnRandomObjectInRoom !== undefined
        ? hooks.onSpawnRandomObjectInRoom(m, sizeX, sizeY, nObjectId, pGame, 0, pRoom) >>> 0
        : 0
    if (lastObj !== 0) {
      const mode = m.u32((lastObj + 0x10) >>> 0) | 0
      const selectable = m.u8((pObjectsTxt + 0xc4 + mode) >>> 0)
      const curFlags = m.u32((lastObj + 0xc4) >>> 0)
      m.setU32(
        (lastObj + 0xc4) >>> 0,
        selectable !== 0 ? (curFlags | 2) >>> 0 : (curFlags & ~2) >>> 0,
      )
    }
  }
  return lastObj >>> 0
}

/**
 * Checks whether subtile `(x, y)` lies within `LevelsTxt.dwMonUMin` (`+0x0C`, squared safe radius, `289` = `17^2` in Blood Moor)
 * of a town-border exit tile or the level's waypoint preset object (`type=11`).
 *
 * @va D2Game:0x6FC66B20 (260B)
 */
export function REGPOP_IsNearTownExitOrWaypoint113c(
  m: Memory113c,
  pRoom: number,
  y: number,
  pGame: number,
  x: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FC66B20)
  if (pRoom === 0) return 0
  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  if (nLevelId === 0) return 0
  const pSubtypes = DUNGEON_GetRoomTileSubtypesPtr113c(m, pRoom)
  if (pSubtypes === 0) return 0
  const pLevelsTxt = DATATBLS_GetLevelsTxtRecord113c(m, nLevelId)
  const sqRadius = m.u32((pLevelsTxt + 0x0c) >>> 0) | 0
  const nBorderPts = m.u32((pSubtypes + 0x48) >>> 0) | 0
  const sx = x | 0
  const sy = y | 0
  for (let i = 0; i < nBorderPts; i++) {
    const bx = m.u32((pSubtypes + i * 4) >>> 0) | 0
    const by = m.u32((pSubtypes + 0x24 + i * 4) >>> 0) | 0
    const dx = (sx - bx) | 0
    const dy = (sy - by) | 0
    if (((Math.imul(dx, dx) + Math.imul(dy, dy)) | 0) < sqRadius) {
      return 1
    }
  }

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 16) >>> 0
  try {
    const pTileX = sp
    const pTileY = (sp + 4) >>> 0
    m.setU32(pTileX, 0)
    m.setU32(pTileY, 0)
    const nAct = DRLG_GetActNoFromLevelId113c(m, nLevelId) & 0xff
    const pAct = m.u32((pGame + 0xbc + nAct * 4) >>> 0)
    if (hooks !== undefined && hooks.getActPresetTileCoords !== undefined) {
      hooks.getActPresetTileCoords(m, pAct, nLevelId, 11, pTileX, pTileY)
    } else if (pAct !== 0 && m.u32((pAct + 0x48) >>> 0) !== 0) {
      DUNGEON_FindLevelSpawnRoom113c(m, pAct, nLevelId, 11, pTileX, pTileY)
    }
    const tx = m.u32(pTileX) | 0
    const ty = m.u32(pTileY) | 0
    if (tx > 0 && ty > 0) {
      DUNGEON_GameTileToSubtileCoords113c(m, pTileX, pTileY)
      const wx = m.u32(pTileX) | 0
      const wy = m.u32(pTileY) | 0
      const dx = (sx - wx) | 0
      const dy = (sy - wy) | 0
      if (((Math.imul(dx, dx) + Math.imul(dy, dy)) | 0) < sqRadius) {
        return 1
      }
    }
    return 0
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Computes the inset `(x + 1, y + 1, w - 1, h - 1)` subtile spawn bounding box for `pCoordNode` (or `pRoom` if `pCoordNode == 0`).
 *
 * @va D2Game:0x6FC66C30 (146B)
 */
export function REGPOP_GetSpawnBoxSubtiles113c(
  m: Memory113c,
  pCoordNode: number,
  pRoom: number,
  pOutX: number,
  pOutY: number,
  pOutW: number,
  pOutH: number,
): void {
  hitD2GameVa113c(0x6FC66C30)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 32) >>> 0
  try {
    if (pCoordNode === 0) {
      DUNGEON_GetRoomCoordinates113c(m, pRoom, sp)
      const x = ((m.u32(sp) | 0) + 1) | 0
      const y = ((m.u32((sp + 4) >>> 0) | 0) + 1) | 0
      const w = ((m.u32((sp + 8) >>> 0) | 0) - 1) | 0
      const h = ((m.u32((sp + 12) >>> 0) | 0) - 1) | 0
      m.setU32(pOutX, x >>> 0)
      m.setU32(pOutY, y >>> 0)
      m.setU32(pOutW, w >>> 0)
      m.setU32(pOutH, h >>> 0)
      return
    }
    m.setU32(sp, m.u32((pCoordNode + 0x10) >>> 0))
    m.setU32((sp + 4) >>> 0, m.u32((pCoordNode + 0x14) >>> 0))
    m.setU32((sp + 8) >>> 0, m.u32((pCoordNode + 0x18) >>> 0))
    m.setU32((sp + 12) >>> 0, m.u32((pCoordNode + 0x1c) >>> 0))
    DUNGEON_GameTileToSubtileCoords113c(m, sp, (sp + 4) >>> 0)
    DUNGEON_GameTileToSubtileCoords113c(m, (sp + 8) >>> 0, (sp + 12) >>> 0)
    const left = ((m.u32(sp) | 0) + 1) | 0
    const top = ((m.u32((sp + 4) >>> 0) | 0) + 1) | 0
    const right = m.u32((sp + 8) >>> 0) | 0
    const bottom = m.u32((sp + 12) >>> 0) | 0
    m.setU32(pOutX, left >>> 0)
    m.setU32(pOutY, top >>> 0)
    m.setU32(pOutW, ((right - left) | 0) >>> 0)
    m.setU32(pOutH, ((bottom - top) | 0) >>> 0)
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Checks whether `pRoom` can be populated with monsters, incrementing `pMonReg->nVisitedRooms` (`+0x04`)
 * and lazily caching `pMonReg->nTotalRooms` (`+0x0C`).
 *
 * @va D2Game:0x6FC66CD0 (112B)
 */
export function REGPOP_CanPopulateRoom113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FC66CD0)
  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  const pMonReg = m.u32((pGame + 0xf0 + nLevelId * 4) >>> 0)
  if (pMonReg === 0) return 0
  m.setU32((pMonReg + 0x04) >>> 0, ((m.u32((pMonReg + 0x04) >>> 0) | 0) + 1) >>> 0)
  const visLevelId = DUNGEON_GetLevelIdIfNotHidden113c(m, pRoom)
  if (visLevelId === 0) return 0
  if ((m.u32((pMonReg + 0x0c) >>> 0) | 0) < 0) {
    const nAct = m.u8(pMonReg)
    const pAct = m.u32((pGame + 0xbc + nAct * 4) >>> 0)
    const nRooms =
      hooks !== undefined && hooks.getLevelRoomCountInAct !== undefined
        ? hooks.getLevelRoomCountInAct(m, pAct, visLevelId) | 0
        : pAct !== 0 && m.u32((pAct + 0x48) >>> 0) !== 0
          ? DUNGEON_CountNonPresetRoomsInLevel113c(m, pAct, visLevelId) | 0
          : countRoomsInActLevelInline(m, pAct, visLevelId)
    m.setU32((pMonReg + 0x0c) >>> 0, nRooms >>> 0)
  }
  if ((m.u32((pMonReg + 0x2b8) >>> 0) | 0) === 0) return 0
  if ((m.u32((pMonReg + 0x0c) >>> 0) | 0) === 0) return 0
  if (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) === 0x6c) {
    if (QUEST_Act4DiabloSealCheck113c(m, pGame) !== 0) return 0
  }
  return 1
}

/**
 * Returns `1` if `MonStatsTxt[nClassId].wBaseId` is `0x13` (`fallen1`) or `0x5B` (`fetisher1`), else `0`.
 *
 * @va D2Game:0x6FC66D40 (76B)
 */
export function REGPOP_UsesPartyBossGroup113c(m: Memory113c, nClassId: number): number {
  hitD2GameVa113c(0x6FC66D40)
  let id = nClassId | 0
  if (id < 0) return 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  const nCount = m.u32((pTables + 0xa80) >>> 0) | 0
  if (id < nCount) {
    const pRec = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(id, 0x1a8)) >>> 0
    if (pRec !== 0) {
      id = sx16(m.u16((pRec + 2) >>> 0))
    }
  }
  if (id < 0) return 0
  const pTables2 = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (id >= (m.u32((pTables2 + 0xa80) >>> 0) | 0)) return 0
  return id === 0x13 || id === 0x5b ? 1 : 0
}

/**
 * Probes up to `20` random `(x, y)` coordinates in `pRoom->tSeed` (`+0x6C`) within `pCoordNode`'s box,
 * checking town/waypoint safe distance and `MONSTER_Create(..., wFlags = 1)`.
 *
 * @va D2Game:0x6FC67450 (528B)
 */
export function REGPOP_FindPackSpawnCoords113c(
  m: Memory113c,
  pRoom: number,
  pGame: number,
  pCoordNode: number,
  nClassId: number,
  pOutX: number,
  pOutY: number,
  bCheckSafeZone: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FC67450)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x60) >>> 0
  try {
    const pBoxX = sp
    const pBoxY = (sp + 4) >>> 0
    const pBoxW = (sp + 8) >>> 0
    const pBoxH = (sp + 12) >>> 0
    const pArgs = (sp + 16) >>> 0
    REGPOP_GetSpawnBoxSubtiles113c(m, pCoordNode, pRoom, pBoxX, pBoxY, pBoxW, pBoxH)
    const hasCoordNode = pCoordNode !== 0 ? 1 : 0
    const expectedIdx = pCoordNode !== 0 ? m.u32((pCoordNode + 0x28) >>> 0) | 0 : 0
    const pRoomSeed = pRoom !== 0 ? (pRoom + 0x6c) >>> 0 : 0

    for (let attempt = 0; attempt < 20; attempt++) {
      const boxW = m.u32(pBoxW) | 0
      const dx = boxW > 0 ? rollSeedModInline(m, pRoomSeed, boxW) : 0
      const candX = ((m.u32(pBoxX) | 0) + dx) | 0

      const boxH = m.u32(pBoxH) | 0
      const dy = boxH > 0 ? rollSeedModInline(m, pRoomSeed, boxH) : 0
      const candY = ((m.u32(pBoxY) | 0) + dy) | 0

      if (bCheckSafeZone !== 0) {
        if (REGPOP_IsNearTownExitOrWaypoint113c(m, pRoom, candY, pGame, candX, hooks) !== 0) {
          continue
        }
      }

      if (hasCoordNode !== 0) {
        const idx = DUNGEON_GetRoomCoordListIndexAtSubtile113c(m, pRoom, candX, candY) | 0
        if (idx !== expectedIdx) continue
      }

      m.fill(pArgs, 0x28, 0)
      m.setU32(pArgs, pGame >>> 0)
      m.setU32((pArgs + 0x04) >>> 0, pRoom >>> 0)
      m.setU32((pArgs + 0x08) >>> 0, hasCoordNode !== 0 ? pCoordNode >>> 0 : 0)
      m.setU32((pArgs + 0x0c) >>> 0, nClassId >>> 0)
      m.setU32((pArgs + 0x10) >>> 0, 1)
      m.setU32((pArgs + 0x14) >>> 0, 0)
      m.setU32((pArgs + 0x18) >>> 0, candX >>> 0)
      m.setU32((pArgs + 0x1c) >>> 0, candY >>> 0)
      m.setU32((pArgs + 0x20) >>> 0, 0xffffffff)
      m.setU16((pArgs + 0x24) >>> 0, 1)

      if (invokeMonsterCreateHook(m, pArgs, hooks) !== 0) {
        m.setU32(pOutX, candX >>> 0)
        m.setU32(pOutY, candY >>> 0)
        return 1
      }
    }
    return 0
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Spawns a normal monster pack `[nMinCount..nMaxCount]` in `pRoom`:
 * finds pack coords (`0x6FC67450`), spawns leader (`0x6FD0F510`), rolls extra count from `leader->tSeed`,
 * and spawns extra pack members (`0x6FD0F570`).
 *
 * @va D2Game:0x6FC67700 (284B)
 */
export function REGPOP_SpawnMonsterPack113c(
  m: Memory113c,
  pRoom: number,
  nClassId: number,
  pGame: number,
  pCoordNode: number,
  nMinCount: number,
  nMaxCount: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FC67700)
  let minB = nMinCount & 0xff
  let maxB = nMaxCount & 0xff
  if (minB === 0 || maxB === 0 || maxB < minB) return 0

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 16) >>> 0
  let spawnX = 0
  let spawnY = 0
  try {
    const pX = sp
    const pY = (sp + 4) >>> 0
    if (
      REGPOP_FindPackSpawnCoords113c(m, pRoom, pGame, pCoordNode, nClassId, pX, pY, 1, hooks) === 0
    ) {
      return 0
    }
    spawnX = m.u32(pX) | 0
    spawnY = m.u32(pY) | 0
  } finally {
    regpopStackPtr = sp
  }

  const pLeader = MONSTER_SpawnPackLeader113c(
    m,
    nClassId,
    pRoom,
    1,
    pGame,
    pCoordNode,
    spawnX,
    spawnY,
    -1,
    0,
    hooks,
  )
  if (pLeader === 0) return 0

  minB = (minB - 1) & 0xff
  maxB = (maxB - 1) & 0xff

  if (
    MONSTATS2_CheckFlagBit113c(m, nClassId, 0x12) !== 0 &&
    MONSTATS_ValidateClassId113c(m, nClassId) === 0x210
  ) {
    const lx = UNIT_GetPosX113c(m, pLeader)
    const ly = UNIT_GetPosY113c(m, pLeader)
    if (hooks !== undefined && hooks.onAllocUnitData !== undefined) {
      hooks.onAllocUnitData(m, 2, 0x232, lx, ly, pGame, pRoom, 1, 0, 0)
    } else {
      SUNIT_AllocUnitData113c(m, 2, 0x232, lx, ly, pGame, pRoom, 1, 0, 0)
    }
  }

  const span = ((maxB - minB) + 1) | 0
  const extraCount = (minB + SEED_RollLimitedFast113c(m, (pLeader + 0x20) >>> 0, span)) | 0
  for (let i = 0; i < extraCount; i++) {
    MONSTER_SpawnPackMember113c(m, nClassId, pLeader, 1, pGame, pCoordNode, 3, 0, hooks)
  }
  return pLeader >>> 0
}

/**
 * Populates a newly activated wilderness/dungeon room (`pRoom`) with monster packs:
 * iterates `D2RoomCoordListStrc` nodes (`(subtileW / 3) * (subtileH / 3)` = `169` cells per `8x8`-tile Blood Moor room),
 * stepping `pGame->dwGameSeed` (`+0xD0`) mod `100000` against `pMonReg->dwMonDen` (`+0x2B8`).
 *
 * @va D2Game:0x6FC67A20 (711B)
 */
export function REGPOP_PopulateRoomMonsters113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  hooks?: RegpopSpawnHooks113c,
): void {
  hitD2GameVa113c(0x6FC67A20)
  const rc = getRoomControlKernelState113c(m, pGame)
  if (rc !== undefined && rc.stopSpawn) return
  if (REGPOP_CanPopulateRoom113c(m, pGame, pRoom, hooks) === 0) return
  let pCoord = DUNGEON_GetLogicalRoomField30_113c(m, pRoom)
  if (pCoord === 0) return

  const nLevelId = DUNGEON_GetLevelIdIfNotHidden113c(m, pRoom)
  const pMonReg = m.u32((pGame + 0xf0 + nLevelId * 4) >>> 0)
  let monDen = m.u32((pMonReg + 0x2b8) >>> 0) | 0
  if (monDen > 10000) monDen = 10000
  m.setU32((pMonReg + 0x2b8) >>> 0, monDen >>> 0)

  const rcCapPacks = rc !== undefined && (rc.densityMult > 1 || rc.allUniqueMon)
  let packsSpawnedInRoom = 0
  let bSpawnedAny = 0
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 32) >>> 0
  try {
    const pRect = sp
    const ppMonStatsTxt = (sp + 16) >>> 0

    while (pCoord !== 0) {
      if (rcCapPacks && packsSpawnedInRoom >= 48) break
      if ((m.u32((pCoord + 0x28) >>> 0) | 0) !== 0 && (m.u32((pCoord + 0x20) >>> 0) | 0) === 0) {
        const left = m.u32((pCoord + 0x10) >>> 0) | 0
        const top = m.u32((pCoord + 0x14) >>> 0) | 0
        const right = m.u32((pCoord + 0x18) >>> 0) | 0
        const bottom = m.u32((pCoord + 0x1c) >>> 0) | 0
        if (left !== 0 || right !== 0) {
          m.setU32(pRect, left >>> 0)
          m.setU32((pRect + 4) >>> 0, top >>> 0)
          m.setU32((pRect + 8) >>> 0, right >>> 0)
          m.setU32((pRect + 12) >>> 0, bottom >>> 0)
          DUNGEON_GameTileToSubtileCoords113c(m, pRect, (pRect + 4) >>> 0)
          DUNGEON_GameTileToSubtileCoords113c(m, (pRect + 8) >>> 0, (pRect + 12) >>> 0)
          const subW = ((m.u32((pRect + 8) >>> 0) | 0) - (m.u32(pRect) | 0)) | 0
          const subH = ((m.u32((pRect + 12) >>> 0) | 0) - (m.u32((pRect + 4) >>> 0) | 0)) | 0
          const cellsY = Math.trunc(subH / 3) | 0
          const cellsX = Math.trunc(subW / 3) | 0
          let nCells = Math.imul(cellsY, cellsX) | 0

          while (nCells > 0) {
            if (rcCapPacks && packsSpawnedInRoom >= 48) break
            const denRoll = (stepSeed64Inline(m, (pGame + 0xd0) >>> 0) >>> 0) % 100000
            const baseDen = m.u32((pMonReg + 0x2b8) >>> 0) | 0
            const effDen =
              rc !== undefined && rc.densityMult !== 1
                ? Math.min(25_000, Math.max(0, Math.round(baseDen * rc.densityMult)))
                : baseDen
            if ((denRoll | 0) <= effDen) {
              m.setU32(ppMonStatsTxt, 0)
              const nClassId = MONSTER_ChooseMonsterClass113c(
                m,
                0,
                pRoom,
                pMonReg,
                pGame,
                ppMonStatsTxt,
                20,
              )
              const pMonStatsTxt = m.u32(ppMonStatsTxt) >>> 0
              if (pMonStatsTxt === 0) return

              let rarity = MONSTER_RollPackRarityType113c(m, pMonReg, pRoom, pGame)
              if (rarity === 1) rarity = 2
              if (rc !== undefined && rc.allUniqueMon) rarity = 0

              // 0x6FC67B9D sub eax, 0; je 0x6FC67C79 (0 -> champion/unique), dec eax; je 0x6FC67C38
              // (1 -> chest/gargoyle; unreachable after the 1 -> 2 remap), else 0x6FC67BAD normal pack.
              let spawned = 0
              if (rarity === 0) {
                const champClassId = MONSTER_ChooseMonsterClass113c(
                  m,
                  1,
                  pRoom,
                  pMonReg,
                  pGame,
                  ppMonStatsTxt,
                  0,
                )
                spawned =
                  hooks !== undefined && hooks.onSpawnChampionOrUniquePack !== undefined
                    ? hooks.onSpawnChampionOrUniquePack(m, rarity, pRoom, pGame, champClassId, pCoord)
                    : MONSTER_SpawnUniqueBossWithChampionMinionPack_6FC679B0_113c(
                        m as SparseMemory113c,
                        pCoord,
                        pRoom,
                        pGame,
                        champClassId,
                      )
              } else if (rarity === 1) {
                const pRoomSeed = pRoom !== 0 ? (pRoom + 0x6c) >>> 0 : 0
                stepSeed64Inline(m, pRoomSeed)
                const pDesc = m.u32(D2GAME_CHEST_GARGOYLE_PTRS_VA_113C)
                spawned =
                  hooks !== undefined && hooks.onSpawnChestOrGargoylePack !== undefined
                    ? hooks.onSpawnChestOrGargoylePack(m, pRoom, pDesc, nClassId, pGame)
                    : 0
              } else {
                let minGrp = 1
                let maxGrp = 1
                if (REGPOP_UsesPartyBossGroup113c(m, nClassId) === 0) {
                  minGrp = m.u8((pMonStatsTxt + 0x2f) >>> 0)
                  maxGrp = m.u8((pMonStatsTxt + 0x30) >>> 0)
                }
                const sparsePct = m.u8((pMonStatsTxt + 0x31) >>> 0)
                let passSparse = true
                if (sparsePct !== 0) {
                  const sRoll = (stepSeed64Inline(m, (pGame + 0xd0) >>> 0) >>> 0) % 100
                  if ((sRoll | 0) > sparsePct) passSparse = false
                }
                if (passSparse) {
                  spawned = REGPOP_SpawnMonsterPack113c(
                    m,
                    pRoom,
                    nClassId,
                    pGame,
                    pCoord,
                    minGrp,
                    maxGrp,
                    hooks,
                  )
                }
              }

              if (spawned !== 0) {
                bSpawnedAny = 1
                if (rcCapPacks) packsSpawnedInRoom = (packsSpawnedInRoom + 1) | 0
              }
            }
            nCells = (nCells - 1) | 0
          }
        }
      }
      pCoord = m.u32((pCoord + 0x2c) >>> 0)
    }

    if (bSpawnedAny !== 0) {
      m.setU32((pMonReg + 0x08) >>> 0, ((m.u32((pMonReg + 0x08) >>> 0) | 0) + 1) >>> 0)
    }
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Reads `pUnit->pMonsterData->dwField34` (`+0x34`) for monster units (`dwUnitType == 1`).
 *
 * @va D2Game:0x6FC68560 (25B)
 */
export function MONSTER_GetBossMinionField34_113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC68560)
  if (pUnit === 0) return 0
  if ((m.u32(pUnit) | 0) !== 1) return 0
  const pMonsterData = m.u32((pUnit + 0x14) >>> 0)
  if (pMonsterData === 0) return 0
  return m.u32((pMonsterData + 0x34) >>> 0) | 0
}

/**
 * Returns the multiplayer monster HP bonus percentage (`0, 0, 50, 100, ...`) for `nPlayers`.
 *
 * @va D2Game:0x6FCCF5D0 (23B)
 */
export function MONSTER_GetPlayerCountHpBonusPct113c(m: Memory113c, nPlayers: number): number {
  hitD2GameVa113c(0x6FCCF5D0)
  const n = nPlayers | 0
  if (n < 9) {
    const tbl = m.u32((D2GAME_PLAYER_HP_BONUS_TABLE_VA_113C + n * 4) >>> 0) | 0
    return tbl !== 0 || n <= 1 ? tbl : (PLAYER_BONUS_TABLE_9_113C[n]! | 0)
  }
  return ((Math.imul(n, 5) + 0x82) << 1) | 0
}

/**
 * Returns the multiplayer monster EXP bonus percentage (`0, 0, 50, 100, ...`) for `nPlayers`.
 *
 * @va D2Game:0x6FCCF5F0 (20B)
 */
export function MONSTER_GetPlayerCountExpBonusPct113c(m: Memory113c, nPlayers: number): number {
  hitD2GameVa113c(0x6FCCF5F0)
  const n = nPlayers | 0
  if (n < 9) {
    const tbl = m.u32((D2GAME_PLAYER_EXP_BONUS_TABLE_VA_113C + n * 4) >>> 0) | 0
    return tbl !== 0 || n <= 1 ? tbl : (PLAYER_BONUS_TABLE_9_113C[n]! | 0)
  }
  return Math.imul((n - 2) | 0, 50) | 0
}

/**
 * Selects or rolls the `16`-byte component outfit array (`pMonsterData->bComponents`, `+0x04..+0x13`)
 * using `pUnit->tSeed` (`+0x20`).
 *
 * @va D2Game:0x6FCCF730 (259B)
 */
export function MONSTER_ChooseOutfit113c(
  m: Memory113c,
  pUnit: number,
  pActOutfit: number,
): void {
  hitD2GameVa113c(0x6FCCF730)
  if (pUnit === 0) return
  if ((m.u32(pUnit) | 0) !== 1) return

  if (pActOutfit !== 0) {
    const nVariants = m.u8((pActOutfit + 0x03) >>> 0)
    if (nVariants > 0) {
      const idx = SEED_RollLimitedFast113c(m, (pUnit + 0x20) >>> 0, nVariants)
      const pSrc = (pActOutfit + 0x04 + (idx << 4)) >>> 0
      if ((m.u32(pUnit) | 0) !== 1) return
      const pMonsterData = m.u32((pUnit + 0x14) >>> 0)
      if (pMonsterData === 0) return
      const pDst = (pMonsterData + 0x04) >>> 0
      if (pDst === 0) return
      m.setU32(pDst, m.u32(pSrc))
      m.setU32((pDst + 4) >>> 0, m.u32((pSrc + 4) >>> 0))
      m.setU32((pDst + 8) >>> 0, m.u32((pSrc + 8) >>> 0))
      m.setU32((pDst + 12) >>> 0, m.u32((pSrc + 12) >>> 0))
      return
    }
  }

  const pMonsterData = m.u32((pUnit + 0x14) >>> 0)
  const pDst = pMonsterData !== 0 ? (pMonsterData + 0x04) >>> 0 : 0
  for (let comp = 0; comp < 16; comp++) {
    const nChoices = UNITS_GetMonStats2ComponentChoice113c(m, pUnit, comp) | 0
    const choice = nChoices > 0 ? rollSeedModInline(m, (pUnit + 0x20) >>> 0, nChoices) : 0
    m.setU8((pDst + comp) >>> 0, choice & 0xff)
  }
}

/**
 * Purges existing `EVENT_AI` (`type == 2`) timer nodes on `pUnit` and schedules an initial
 * `EVENT_AI` at `pGame->dwGameFrame + 2` when `dwAnimMode == 1` (`NU`) or special baseIds `{110, 118, 136, 247}`.
 *
 * @va D2Game:0x6FCCF920 (241B)
 */
export function MONSTER_ScheduleInitialAiEvent113c(
  m: Memory113c,
  pGame: number,
  pUnit: number,
): void {
  hitD2GameVa113c(0x6FCCF920)
  if (pUnit === 0) return

  let pEv = m.u32((pUnit + 0xdc) >>> 0)
  while (pEv !== 0) {
    const pNext = m.u32((pEv + 0x24) >>> 0)
    if (m.u8(pEv) === 2) {
      EVENT_FreeNode113c(m, pGame, pEv)
    }
    pEv = pNext
  }

  const nMode = m.u32((pUnit + 0x10) >>> 0) | 0
  if (nMode === 1) {
    let pEv2 = m.u32((pUnit + 0xdc) >>> 0)
    while (pEv2 !== 0) {
      const pNext = m.u32((pEv2 + 0x24) >>> 0)
      if (m.u8(pEv2) === 2) {
        EVENT_FreeNode113c(m, pGame, pEv2)
      }
      pEv2 = pNext
    }
    const targetFrame = ((m.u32((pGame + 0xa8) >>> 0) | 0) + 2) >>> 0
    EVENT_SetEventFull113c(m, pGame, pUnit, 2, targetFrame, 0, 0, 0)
  } else if (nMode === 0x0c || nMode === 0) {
    return
  }

  let baseId = MONSTER_GetBaseIdFromUnit113c(m, pUnit)
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (baseId < 0 || baseId >= (m.u32((pTables + 0xa80) >>> 0) | 0)) {
    baseId = -1
  }
  if (baseId === 110 || baseId === 118 || baseId === 136 || baseId === 247) {
    let pEv3 = m.u32((pUnit + 0xdc) >>> 0)
    while (pEv3 !== 0) {
      const pNext = m.u32((pEv3 + 0x24) >>> 0)
      if (m.u8(pEv3) === 2) {
        EVENT_FreeNode113c(m, pGame, pEv3)
      }
      pEv3 = pNext
    }
    const targetFrame = ((m.u32((pGame + 0xa8) >>> 0) | 0) + 2) >>> 0
    EVENT_SetEventFull113c(m, pGame, pUnit, 2, targetFrame, 0, 0, 0)
  }
}

/**
 * Checks whether Act 4 Chaos Sanctuary Diablo seals (`questId == 0x17`, `pQuestState + 0x13`) have cleared the sanctuary.
 *
 * @va D2Game:0x6FCD8940 (42B)
 */
export function QUEST_Act4DiabloSealCheck113c(m: Memory113c, pGame: number): number {
  hitD2GameVa113c(0x6FCD8940)
  const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0)
  if (pQuestCtrl === 0) return 0
  let pNode = m.u32(pQuestCtrl)
  while (pNode !== 0) {
    if ((m.u32(pNode) | 0) === 0x17) {
      const pData = m.u32((pNode + 0x18) >>> 0)
      return m.u8((pData + 0x13) >>> 0)
    }
    pNode = m.u32((pNode + 0xf4) >>> 0)
  }
  return 0
}

/**
 * Updates `pMonReg->dwActiveMonCount` (`+0x2CC`) when a monster enters or leaves death/revive mode.
 *
 * @va D2Game:0x6FCEA530 (123B)
 */
export function MONREG_UpdateActiveCountOnMode113c(
  m: Memory113c,
  pUnit: number,
  nOldMode: number,
  nNewMode: number,
  ppMonRegTable: number,
): void {
  hitD2GameVa113c(0x6FCEA530)
  if (pUnit === 0) return
  if ((m.u32(pUnit) | 0) !== 1) return
  if (SUNIT_IsDeadOrDying113c(m, pUnit) !== 0) return
  const pMonsterData = m.u32((pUnit + 0x14) >>> 0)
  if (pMonsterData !== 0 && (m.u8((pMonsterData + 0x5c) >>> 0) & 2) !== 0) {
    return
  }
  const nLevelId = pMonsterData !== 0 ? m.u32((pMonsterData + 0x58) >>> 0) | 0 : 0
  if (nLevelId < 0 || nLevelId >= 256) return
  const regSlot = (ppMonRegTable + ((nLevelId | 0) << 2)) >>> 0
  if (!hasLoadedU32_113c(m, regSlot)) return
  const pMonReg = m.u32(regSlot)
  if (pMonReg === 0) return
  if (m.u8((pMonReg + 0x2d8) >>> 0) !== 0) return
  const oldM = nOldMode | 0
  const newM = nNewMode | 0
  if (oldM === newM) return
  if (oldM === 0 && (newM === 1 || newM === 2)) {
    m.setU32((pMonReg + 0x2cc) >>> 0, ((m.u32((pMonReg + 0x2cc) >>> 0) | 0) - 1) >>> 0)
  }
  if (newM === 0 && oldM !== 4) {
    m.setU32((pMonReg + 0x2cc) >>> 0, ((m.u32((pMonReg + 0x2cc) >>> 0) | 0) + 1) >>> 0)
  }
}

/**
 * Marks `pMonsterData + 0x5C |= 2` if `bSkipCount != 0`, else increments `pMonReg->dwActiveMonCount` (`+0x2CC`).
 *
 * @va D2Game:0x6FCEA5B0 (53B)
 */
export function MONREG_IncrementSpawnCount113c(
  m: Memory113c,
  pUnit: number,
  bSkipCount: number,
  ppMonRegTable: number,
  pRoom: number,
): void {
  hitD2GameVa113c(0x6FCEA5B0)
  if (bSkipCount !== 0) {
    if (pUnit === 0) return
    if ((m.u32(pUnit) | 0) !== 1) return
    const pMonsterData = m.u32((pUnit + 0x14) >>> 0)
    if (pMonsterData === 0) return
    m.setU8((pMonsterData + 0x5c) >>> 0, (m.u8((pMonsterData + 0x5c) >>> 0) | 2) & 0xff)
    return
  }
  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  const pMonReg = m.u32((ppMonRegTable + nLevelId * 4) >>> 0)
  m.setU32((pMonReg + 0x2cc) >>> 0, ((m.u32((pMonReg + 0x2cc) >>> 0) | 0) + 1) >>> 0)
}

/**
 * Looks up or creates the `0x34`-byte outfit cache entry in `pMonReg` (`+0x14 + idx * 0x34`, max `13`)
 * for `pUnit->dwClassId`, generating up to `3` distinct outfit variants via `MONREG_GenerateOutfitVariants113c`.
 *
 * @va D2Game:0x6FCEA5F0 (256B)
 */
export function MONREG_GetOrCreateActOutfit113c(
  m: Memory113c,
  ppMonRegTable: number,
  pRoom: number,
  pUnit: number,
): number {
  hitD2GameVa113c(0x6FCEA5F0)
  const rawClassId = pUnit !== 0 ? m.u32((pUnit + 0x04) >>> 0) : 0xffffffff
  const wClass = sx16(rawClassId & 0xffff)
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  const nMonStatsCount = m.u32((pTables + 0xa80) >>> 0) | 0
  const validClass = wClass >= 0 && wClass < nMonStatsCount ? wClass : -1
  if (validClass === 195 || validClass === 196 || validClass === 294 || validClass === 296) {
    return 0
  }

  const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
  const pMonReg = m.u32((ppMonRegTable + nLevelId * 4) >>> 0)
  if (pMonReg === 0) return 0

  const bCount = m.u8((pMonReg + 0x12) >>> 0)
  let pEntry = (pMonReg + 0x14) >>> 0
  let i = 0
  if (bCount > 0) {
    while (i < m.u8((pMonReg + 0x12) >>> 0)) {
      if (sx16(m.u16(pEntry)) === wClass) {
        return pEntry >>> 0
      }
      pEntry = (pEntry + 0x34) >>> 0
      i++
    }
    if (i >= 13) return 0
  }

  if (wClass >= 0 && wClass < nMonStatsCount) {
    const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(wClass, 0x1a8)) >>> 0
    const statsEx = sx16(m.u16((pMonStats + 0x18) >>> 0))
    if (statsEx >= 0 && statsEx < (m.u32((pTables + 0xa98) >>> 0) | 0)) {
      const pMonStats2 = (m.u32((pTables + 0xa90) >>> 0) + Math.imul(statsEx, 0x134)) >>> 0
      if (pMonStats2 !== 0 && m.u8((pMonStats2 + 0xec) >>> 0) > 2) {
        m.setU16(pEntry, rawClassId & 0xffff)
        m.setU8((pMonReg + 0x12) >>> 0, (m.u8((pMonReg + 0x12) >>> 0) + 1) & 0xff)
        MONREG_GenerateOutfitVariants113c(m, (pUnit + 0x20) >>> 0, pEntry, 3)
      }
    }
  }
  return pEntry >>> 0
}

/**
 * Rolls monster pack rarity (`0` = boss quota hit -> champion/unique pack, `1` / `2` = `lo % 100 <= 35` / `> 35`;
 * the caller `0x6FC67A20` remaps `1 -> 2`, i.e. a normal pack)
 * using `pRoom->tSeed` (`+0x6C`) and `pMonReg` boss quotas (`+0x2BC`, `+0x2BD`, `+0x2C8`).
 *
 * @va D2Game:0x6FCFF080 (237B)
 */
export function MONSTER_RollPackRarityType113c(
  m: Memory113c,
  pMonReg: number,
  pRoom: number,
  pGame = 0,
): number {
  hitD2GameVa113c(0x6FCFF080)
  const rc = pGame !== 0 ? getRoomControlKernelState113c(m, pGame) : undefined
  const champMult = rc !== undefined ? rc.champRatioMult : 1
  const rawUMax = m.u8((pMonReg + 0x2bd) >>> 0)
  const rawUMin = m.u8((pMonReg + 0x2bc) >>> 0)
  const uMax = champMult > 1 ? Math.min(255, Math.round(rawUMax * champMult)) : rawUMax
  const uMin = champMult > 1 ? Math.min(255, Math.round(rawUMin * champMult)) : rawUMin
  const spawned = m.u8((pMonReg + 0x2c8) >>> 0)
  const pRoomSeed = pRoom !== 0 ? (pRoom + 0x6c) >>> 0 : 0

  if (spawned < uMin) {
    const totalRooms = m.u32((pMonReg + 0x0c) >>> 0) | 0
    if (totalRooms !== 0) {
      const visited = m.u32((pMonReg + 0x04) >>> 0) | 0
      const roll100 = (stepSeed64Inline(m, pRoomSeed) >>> 0) % 100
      let quotaPct = Math.trunc(Math.imul(visited, 100) / totalRooms) | 0
      if (champMult > 1) {
        quotaPct = Math.min(100, Math.round(quotaPct * champMult)) | 0
      }
      if ((roll100 | 0) < quotaPct) {
        return 0
      }
    }
  }

  if (spawned < uMax) {
    const extraRoll = (stepSeed64Inline(m, pRoomSeed) >>> 0) % 100
    const extraThresh = champMult > 1 ? Math.min(95, Math.round(5 * champMult)) | 0 : 5
    if ((extraRoll | 0) <= extraThresh) {
      return 0
    }
  }

  const typeRoll = (stepSeed64Inline(m, pRoomSeed) >>> 0) % 100
  return (typeRoll | 0) > 35 ? 2 : 1
}

function rollSeedLimitedAtMem113c(m: Memory113c, pSeed: number, nMax: number): number {
  const s: D2SeedStrc = {
    lo: m.u32(pSeed >>> 0) >>> 0,
    hi: m.u32((pSeed + 4) >>> 0) >>> 0,
  }
  const out = seedRoll(s, nMax)
  m.setU32(pSeed >>> 0, s.lo >>> 0)
  m.setU32((pSeed + 4) >>> 0, s.hi >>> 0)
  return out
}

/**
 * Generates up to `nMaxVariants` (`<= 3` total) distinct `16`-byte component outfit records in `pOutfitEntry` (`+0x04`).
 *
 * @va D2Game:0x6FCFF1A0 (764B)
 */
export function MONREG_GenerateOutfitVariants113c(
  m: Memory113c,
  pSeed: number,
  pOutfitEntry: number,
  nMaxVariants: number,
): void {
  hitD2GameVa113c(0x6FCFF1A0)
  if (pSeed === 0) {
    throw new Error('MONREG_GenerateOutfitVariants113c: pSeed == NULL (line 160)')
  }
  if (pOutfitEntry === 0) {
    throw new Error('MONREG_GenerateOutfitVariants113c: pOutfitEntry == NULL (line 161)')
  }
  const wClass = sx16(m.u16(pOutfitEntry))
  const pMonStats2 = MONSTATS2_GetRecordPtr113c(m, wClass)
  if (pMonStats2 === 0) return

  const shiftCount = m.u8((pMonStats2 + 0x25) >>> 0) & 31
  const curCount = m.u8((pOutfitEntry + 0x03) >>> 0)
  const maxCombos = ((1 << shiftCount) - curCount) | 0
  let toGen = nMaxVariants | 0
  if (toGen > maxCombos) toGen = maxCombos
  if (toGen <= 0) return
  if (((toGen + curCount) | 0) > 3) {
    toGen = (3 - curCount) | 0
  }
  if (toGen <= 0) return

  const pCompCounts = (pMonStats2 + 0x15) >>> 0
  let pWrite = (pOutfitEntry + 0x04 + (curCount << 4)) >>> 0

  if (curCount === 0) {
    const pFirst = (pOutfitEntry + 0x04) >>> 0
    for (let c = 0; c < 16; c++) {
      const cnt = m.u8((pCompCounts + c) >>> 0)
      if (cnt <= 1) {
        m.setU8((pFirst + c) >>> 0, 0)
      } else {
        const val = rollSeedLimitedAtMem113c(m, pSeed, cnt) & 0xff
        m.setU8((pFirst + c) >>> 0, val)
      }
    }
    m.setU8((pOutfitEntry + 0x03) >>> 0, (m.u8((pOutfitEntry + 0x03) >>> 0) + 1) & 0xff)
    toGen = (toGen - 1) | 0
    pWrite = (pWrite + 0x10) >>> 0
  }

  if (toGen === 0) return

  const multiComps = new Uint8Array(16)
  let nMulti = 0
  for (let c = 0; c < 16; c++) {
    if (m.u8((pCompCounts + c) >>> 0) > 1) {
      multiComps[nMulti++] = c
    }
  }
  if (nMulti <= 0) return

  let compA: number
  let compB: number
  if (nMulti === 1) {
    compA = multiComps[0]!
    compB = compA
  } else {
    const idxA = rollSeedLimitedAtMem113c(m, pSeed, nMulti)
    compA = multiComps[idxA]!
    multiComps[idxA] = multiComps[nMulti - 1]!
    nMulti--
    const idxB = rollSeedLimitedAtMem113c(m, pSeed, nMulti)
    compB = multiComps[idxB]!
  }

  if (toGen <= 0) return

  const pBaseOutfit = (pOutfitEntry + 0x04) >>> 0
  for (let rem = toGen; rem > 0; rem--) {
    m.setU32(pWrite, m.u32(pBaseOutfit))
    m.setU32((pWrite + 4) >>> 0, m.u32((pBaseOutfit + 4) >>> 0))
    m.setU32((pWrite + 8) >>> 0, m.u32((pBaseOutfit + 8) >>> 0))
    m.setU32((pWrite + 12) >>> 0, m.u32((pBaseOutfit + 12) >>> 0))

    let retries = 3
    while (true) {
      const cntA = m.u8((pCompCounts + compA) >>> 0)
      const valA = cntA > 0 ? rollSeedModInline(m, pSeed, cntA) : 0
      m.setU8((pWrite + compA) >>> 0, valA & 0xff)

      if (compA !== compB) {
        const cntB = m.u8((pCompCounts + compB) >>> 0)
        const valB = cntB > 0 ? rollSeedModInline(m, pSeed, cntB) : 0
        m.setU8((pWrite + compB) >>> 0, valB & 0xff)
      }

      const existing = m.u8((pOutfitEntry + 0x03) >>> 0)
      let isDup = false
      for (let e = 0; e < existing; e++) {
        const pPrev = (pOutfitEntry + 0x04 + e * 16) >>> 0
        if (
          m.u32(pWrite) === m.u32(pPrev) &&
          m.u32((pWrite + 4) >>> 0) === m.u32((pPrev + 4) >>> 0) &&
          m.u32((pWrite + 8) >>> 0) === m.u32((pPrev + 8) >>> 0) &&
          m.u32((pWrite + 12) >>> 0) === m.u32((pPrev + 12) >>> 0)
        ) {
          retries--
          isDup = true
        }
      }
      if (!isDup || retries === 0) break
    }

    m.setU8((pOutfitEntry + 0x03) >>> 0, (m.u8((pOutfitEntry + 0x03) >>> 0) + 1) & 0xff)
    pWrite = (pWrite + 0x10) >>> 0
  }
}

/**
 * Selects a monster `classId` from `pMonReg`'s weighted spawn table (or `LevelsTxt.wUmon` in Normal champion/unique branch)
 * using `pRoom->tSeed` (`+0x6C`), writing the resolved `D2MonStatsTxt*` to `*ppOutMonStatsTxt`.
 *
 * @va D2Game:0x6FCFF4A0 (343B)
 */
export function MONSTER_ChooseMonsterClass113c(
  m: Memory113c,
  bChampionOrUnique: number,
  pRoom: number,
  pMonReg: number,
  pGame: number,
  ppOutMonStatsTxt: number,
  nSuperPct: number,
): number {
  hitD2GameVa113c(0x6FCFF4A0)
  const pRoomSeed = pRoom !== 0 ? (pRoom + 0x6c) >>> 0 : 0

  if (bChampionOrUnique !== 0 && m.u8((pGame + 0x6d) >>> 0) === 0) {
    const nLevelId = m.u32((pMonReg + 0x2c0) >>> 0) | 0
    const pLevelsTxt = DATATBLS_GetLevelsTxtRecord113c(m, nLevelId)
    const nUMon = m.u8((pLevelsTxt + 0x35) >>> 0)
    if (nUMon === 0) {
      m.setU32(ppOutMonStatsTxt, 0)
      return 0
    }
    const idx = SEED_RollLimitedFast113c(m, pRoomSeed, nUMon)
    const classId = sx16(m.u16((pLevelsTxt + 0x9a + idx * 2) >>> 0))
    const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
    if (classId < 0 || classId >= (m.u32((pTables + 0xa80) >>> 0) | 0)) {
      m.setU32(ppOutMonStatsTxt, 0)
      return classId
    }
    const pRec = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(classId, 0x1a8)) >>> 0
    m.setU32(ppOutMonStatsTxt, pRec)
    return classId
  }

  const bMonCount = m.u8((pMonReg + 0x10) >>> 0)
  if (bMonCount === 0) {
    m.setU32(ppOutMonStatsTxt, 0)
    return 0
  }

  const bTotalRarity = m.u8((pMonReg + 0x11) >>> 0)
  let pick = (SEED_RollLimitedFast113c(m, pRoomSeed, bTotalRarity) + 1) | 0
  let pEntry = (pMonReg + 0x14) >>> 0
  for (let i = 0; i < bMonCount; i++) {
    const r = m.u8((pEntry + 2) >>> 0)
    pick = (pick - r) | 0
    if (pick <= 0) break
    pEntry = (pEntry + 0x34) >>> 0
  }

  let chosenId = sx16(m.u16(pEntry))
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  const nMonStatsCount = m.u32((pTables + 0xa80) >>> 0) | 0
  if (chosenId >= 0 && chosenId < nMonStatsCount) {
    const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(chosenId, 0x1a8)) >>> 0
    if (pMonStats !== 0) {
      const wNextInClass = sx16(m.u16((pMonStats + 0x20) >>> 0))
      if (wNextInClass >= 0) {
        const bFlags3 = m.u8((pMonStats + 0x0e) >>> 0)
        const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C)
        if ((bFlags3 & m.u8((pMasks + 0x1c) >>> 0)) !== 0) {
          const superRoll = (stepSeed64Inline(m, pRoomSeed) >>> 0) % 100
          if ((superRoll | 0) > (nSuperPct & 0xff)) {
            chosenId = wNextInClass
          }
        }
      }
    }
  }

  if (chosenId < 0 || chosenId >= nMonStatsCount) {
    m.setU32(ppOutMonStatsTxt, 0)
    return chosenId
  }
  const pFinal = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(chosenId, 0x1a8)) >>> 0
  m.setU32(ppOutMonStatsTxt, pFinal)
  return chosenId
}

/**
 * Initializes animation sequence / `AnimData.d2` frame count (`+0x48 = dwFrames << 8`) on `pUnit`.
 *
 * @va D2Game:0x6FCFFF10 (186B)
 */
export function SUNIT_InitUnitAnimData113c(m: Memory113c, pUnit: number): void {
  hitD2GameVa113c(0x6FCFFF10)
  if (pUnit === 0) {
    throw new Error('SUNIT_InitUnitAnimData113c: pUnit == NULL (line 1378)')
  }
  const dwType = m.u32(pUnit) | 0
  m.setU8((pUnit + 0x4e) >>> 0, 0)
  const dwMode = m.u32((pUnit + 0x10) >>> 0) | 0
  const isPlayerSeq = dwType === 0 && dwMode === 0x12
  const isMonsterSeq = dwType === 1 && dwMode === 0x0e
  if (isMonsterSeq || isPlayerSeq) {
    if (ANIMSEQ_GetUnitSeqRecordPtr113c(m, pUnit) !== 0) {
      UNITS_InitSkillAnimSequence113c(m, pUnit)
      UNITS_SetUnitAnimMode113c(m, pUnit)
      return
    }
  }
  const pPath = m.u32((pUnit + 0x2c) >>> 0)
  m.setU32((pUnit + 0x30) >>> 0, 0)
  m.setU32((pUnit + 0x44) >>> 0, 0)
  if (pPath !== 0) {
    UNITS_SetUnitAnimMode113c(m, pUnit)
  } else {
    UNITS_GetAnimDataRecord113c(
      m,
      pUnit,
      m.u32(pUnit) | 0,
      m.u32((pUnit + 0x04) >>> 0) | 0,
      m.u32((pUnit + 0x10) >>> 0) | 0,
    )
  }
  const pAnimData = m.u32((pUnit + 0x50) >>> 0)
  if (pAnimData !== 0) {
    m.setU32((pUnit + 0x48) >>> 0, (m.u32((pAnimData + 0x08) >>> 0) << 8) >>> 0)
  }
}

/**
 * Initializes `pItem->pItemData` owner GUID and secondary item seed (`+1` `pGameSeed` step after `SUNIT_InitUnitSeed113c`).
 *
 * @va D2Game:0x6FD000C0 (65B)
 */
export function SUNIT_InitExtraItemSeed113c(
  m: Memory113c,
  pGameSeed: number,
  pItem: number,
): void {
  hitD2GameVa113c(0x6FD000C0)
  ITEMS_InitItemSeed113c(m, pItem)
  const guid = stepSeed64Inline(m, pGameSeed)
  ITEMS_SetOwnerGuid113c(m, pItem, guid)
  const ownerGuid = ITEMS_GetOwnerGuid113c(m, pItem)
  const pItemSeed = ITEMS_GetItemSeed113c(m, pItem)
  SEED_InitLowSeed113c(m, pItemSeed, ownerGuid)
}

/**
 * Initializes `pUnit->tSeed` (`+0x20`, `hi = 666`) and `pUnit->dwInitSeed` (`+0x28`):
 * when `pGameSeed != 0`, steps `pGameSeed` once (`0x6AC690C5`) and seeds `pUnit->tSeed` via `SEED_InitLowSeed`;
 * when `pGameSeed == 0`, increments global counter `0x6FD31C50` and calls `SEED_GenerateLoopSeed(2 * counter)`.
 *
 * @va D2Game:0x6FD00110 (120B)
 */
export function SUNIT_InitUnitSeed113c(m: Memory113c, pUnit: number, pGameSeed: number): void {
  hitD2GameVa113c(0x6FD00110)
  if (pUnit === 0) {
    throw new Error('SUNIT_InitUnitSeed113c: pUnit == NULL (line 416)')
  }
  const pUnitSeed = (pUnit + 0x20) >>> 0
  SEED_InitSeed113c(m, pUnitSeed)
  if (pGameSeed !== 0) {
    const initSeed = stepSeed64Inline(m, pGameSeed)
    m.setU32((pUnit + 0x28) >>> 0, initSeed)
    SEED_InitLowSeed113c(m, pUnitSeed, initSeed)
    return
  }
  const cnt = m.u32(D2GAME_GLOBAL_SEED_COUNTER_VA_113C) >>> 0
  m.setU32(D2GAME_GLOBAL_SEED_COUNTER_VA_113C, (cnt + 1) >>> 0)
  const loopSeed = SEED_GenerateLoopSeed113c(m, (cnt << 1) >>> 0)
  m.setU32((pUnit + 0x28) >>> 0, loopSeed >>> 0)
  SEED_InitLowSeed113c(m, pUnitSeed, loopSeed >>> 0)
}

/**
 * Validates that `pUnit->pDynamicPath`'s target unit still exists in `pGame` (and is not a picked-up/equipped item),
 * clearing `PATH_SetTargetUnit(pPath, NULL)` if stale.
 *
 * @va D2Game:0x6FD007A0 (188B)
 */
export function SUNIT_ValidatePathTargetUnit113c(
  m: Memory113c,
  pUnit: number,
  pGame: number,
): void {
  hitD2GameVa113c(0x6FD007A0)
  if (pUnit === 0) {
    throw new Error('SUNIT_ValidatePathTargetUnit113c: pUnit == NULL (line 1793)')
  }
  if (pGame === 0) {
    throw new Error('SUNIT_ValidatePathTargetUnit113c: pGame == NULL (line 1794)')
  }
  const pPath = m.u32((pUnit + 0x2c) >>> 0)
  if (pPath === 0) {
    throw new Error('SUNIT_ValidatePathTargetUnit113c: pDynamicPath == NULL (line 1797)')
  }
  if (PATH_GetTargetUnit113c(m, pPath) === 0) return

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 16) >>> 0
  let targetType = 0
  let targetId = 0
  try {
    PATH_GetTargetTypeAndId113c(m, pPath, (sp + 4) >>> 0, sp)
    targetId = m.u32(sp) | 0
    targetType = m.u32((sp + 4) >>> 0) | 0
  } finally {
    regpopStackPtr = sp
  }

  const pResolved = SUNIT_GetServerUnit113c(m, pGame, targetType, targetId)
  if (pResolved !== PATH_GetTargetUnit113c(m, pPath)) {
    PATH_SetTargetUnit113c(m, pPath, 0)
  }
  if (pResolved !== 0 && (m.u32(pResolved) | 0) === 4) {
    const itemMode = m.u32((pResolved + 0x10) >>> 0) | 0
    if (itemMode === 2 || itemMode === 1) {
      PATH_SetTargetUnit113c(m, pPath, 0)
    }
  }
}

/**
 * Spawns a party minion around `pLeader`'s room & coordinates via `MONSTER_Create`.
 *
 * @va D2Game:0x6FD0DDB0 (210B)
 */
export function MONSTER_SpawnPartyMinionInRing113c(
  m: Memory113c,
  nClassId: number,
  pLeader: number,
  nMode: number,
  pGame: number,
  nMaxRadius: number,
  wFlags: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FD0DDB0)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x30) >>> 0
  try {
    const pRoom = UNITS_GetRoom113c(m, pLeader)
    const lx = UNIT_GetPosX113c(m, pLeader)
    const ly = UNIT_GetPosY113c(m, pLeader)
    m.fill(sp, 0x28, 0)
    m.setU32(sp, pGame >>> 0)
    m.setU32((sp + 0x04) >>> 0, pRoom >>> 0)
    m.setU32((sp + 0x08) >>> 0, 0)
    m.setU32((sp + 0x0c) >>> 0, nClassId >>> 0)
    m.setU32((sp + 0x10) >>> 0, nMode >>> 0)
    m.setU32((sp + 0x14) >>> 0, 0)
    m.setU32((sp + 0x18) >>> 0, lx >>> 0)
    m.setU32((sp + 0x1c) >>> 0, ly >>> 0)
    m.setU32((sp + 0x20) >>> 0, nMaxRadius >>> 0)
    m.setU16((sp + 0x24) >>> 0, wFlags & 0xffff)
    return invokeMonsterCreateHook(m, sp, hooks)
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Scans `DUNGEON_GetFloorTilesFromRoom(pRoom)` starting at a `pRoom->tSeed` random offset for a walkable
 * floor tile (`D2CMP.#10051 & 2`) with zero `0x100` center mask and at least one free `0x1C09` cardinal neighbor (`0x6FD1C278`).
 *
 * @va D2Game:0x6FD0DF60 (316B)
 */
export function MONSTER_FindValidFloorSpawnCoords113c(
  m: Memory113c,
  pRoom: number,
  pOutX: number,
  pOutY: number,
): number {
  hitD2GameVa113c(0x6FD0DF60)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x30) >>> 0
  try {
    const pNumFloors = sp
    const pCoords = (sp + 8) >>> 0
    m.setU32(pNumFloors, 0)
    const pFloorArr = DUNGEON_GetFloorTilesFromRoom113c(m, pRoom, pNumFloors)
    if (pFloorArr === 0) return 0
    const nFloors = m.u32(pNumFloors) | 0
    if (nFloors === 0) return 0

    const pRoomSeed = pRoom !== 0 ? (pRoom + 0x6c) >>> 0 : 0
    let startIdx = SEED_RollLimitedFast113c(m, pRoomSeed, nFloors)
    if (startIdx === 0) startIdx = 1

    DUNGEON_GetRoomCoordinates113c(m, pRoom, pCoords)
    const roomTileX = m.u32((pCoords + 0x10) >>> 0) | 0
    const roomTileY = m.u32((pCoords + 0x14) >>> 0) | 0

    const stopIdx = (startIdx - 1) | 0
    if (startIdx === stopIdx) return 0

    let idx = startIdx
    do {
      const pFloorTile = (pFloorArr + idx * 0x30) >>> 0
      const pTileEntry = m.u32((pFloorTile + 0x18) >>> 0)
      if (pTileEntry !== 0 && (D2CMP_10051_GetTileFlags113c(m, pTileEntry) & 2) !== 0) {
        const relTileX = m.u32((pFloorTile + 0x08) >>> 0) | 0
        const relTileY = m.u32((pFloorTile + 0x0c) >>> 0) | 0
        const subX = (Math.imul((roomTileX + relTileX) | 0, 5) + 3) | 0
        const subY = (Math.imul((roomTileY + relTileY) | 0, 5) + 3) | 0
        if ((COLLISION_CheckSubtileMask113c(m, pRoom, subX, subY, 0x0100) & 0xffff) === 0) {
          for (let k = 0; k < 4; k++) {
            const offX = m.u32((D2GAME_FLOOR_CROSS_OFFSETS_VA_113C + k * 8) >>> 0) | 0
            const offY = m.u32((D2GAME_FLOOR_CROSS_OFFSETS_VA_113C + k * 8 + 4) >>> 0) | 0
            const nx = (subX + offX) | 0
            const ny = (subY + offY) | 0
            if (
              (COLLISION_CheckMaskWithPattern1_113c(m, pRoom, nx, ny, 2, 0x1c09) & 0xffff) === 0
            ) {
              m.setU32(pOutX, subX >>> 0)
              m.setU32(pOutY, subY >>> 0)
              return 1
            }
          }
        }
      }
      idx = (((idx + 1) >>> 0) % (nFloors >>> 0)) | 0
    } while (idx !== stopIdx)
    return 0
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Spawns Fetish/Shaman party minions at rotating ring offsets (`0x6FD1C298`) around `pLeader`
 * and links each minion into `pLeader`'s `D2AiGeneralStrc` minion list.
 *
 * @va D2Game:0x6FD0E0A0 (441B)
 */
export function MONSTER_SpawnFetishPartyMinions113c(
  m: Memory113c,
  nVariantGroup: number,
  pGame: number,
  pLeader: number,
  nClassId: number,
  nMode: number,
  nCount: number,
  wFlags: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FD0E0A0)
  if (pLeader === 0) return 0
  let grp = nVariantGroup | 0
  if (grp < 0 || grp > 2) grp = 0

  const pRoom = UNITS_GetRoom113c(m, pLeader)
  const leaderGuid = m.u32((pLeader + 0x0c) >>> 0)
  const leaderX = UNIT_GetPosX113c(m, pLeader)
  const leaderY = UNIT_GetPosY113c(m, pLeader)
  let ringIdx = ((stepSeed64Inline(m, (pLeader + 0x20) >>> 0) >>> 0) % 6) | 0
  let bAnySpawned = 0

  if ((nCount | 0) <= 0) return 0

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x30) >>> 0
  try {
    const baseRing = grp * 6
    for (let rem = nCount | 0; rem > 0; rem--) {
      const pairIdx = (baseRing + ringIdx) * 8
      const sx = (leaderX + (m.u32((D2GAME_FETISH_RING_OFFSETS_VA_113C + pairIdx) >>> 0) | 0)) | 0
      const sy =
        (leaderY + (m.u32((D2GAME_FETISH_RING_OFFSETS_VA_113C + pairIdx + 4) >>> 0) | 0)) | 0
      ringIdx = Math.trunc(((ringIdx + 5) | 0) % 6) | 0

      m.fill(sp, 0x28, 0)
      m.setU32(sp, pGame >>> 0)
      m.setU32((sp + 0x04) >>> 0, pRoom >>> 0)
      m.setU32((sp + 0x08) >>> 0, 0)
      m.setU32((sp + 0x0c) >>> 0, nClassId >>> 0)
      m.setU32((sp + 0x10) >>> 0, nMode >>> 0)
      m.setU32((sp + 0x14) >>> 0, 0)
      m.setU32((sp + 0x18) >>> 0, sx >>> 0)
      m.setU32((sp + 0x1c) >>> 0, sy >>> 0)
      m.setU32((sp + 0x20) >>> 0, 0xffffffff)
      m.setU16((sp + 0x24) >>> 0, wFlags & 0xffff)

      const pMinion = invokeMonsterCreateHook(m, sp, hooks)
      if (pMinion !== 0) {
        bAnySpawned = 1
        if ((m.u32(pMinion) | 0) === 1) {
          const pMonData = m.u32((pMinion + 0x14) >>> 0)
          const pAiGen = pMonData !== 0 ? m.u32((pMonData + 0x28) >>> 0) : 0
          if (pAiGen !== 0) {
            m.setU32((pAiGen + 0x2c) >>> 0, leaderGuid >>> 0)
            m.setU32((pAiGen + 0x30) >>> 0, 1)
            m.setU32((pAiGen + 0x28) >>> 0, pGame >>> 0)
          }
        }
        if (hooks !== undefined && hooks.onLinkMinionToLeader !== undefined) {
          hooks.onLinkMinionToLeader(m, pLeader, pMinion, pGame)
        } else {
          AIGENERAL_LinkMinionToLeader113c(m, pLeader, pMinion, pGame)
        }
      }
    }
    return bAnySpawned
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Spawns party minions (`MonStatsTxt.wMinion1`/`wMinion2` at `+0x26`/`+0x28`, count `[bPartyMin..bPartyMax]` at `+0x2C`/`+0x2D`)
 * around a newly created party leader (such as `fallen1` or `fallenshaman1` in Blood Moor) and wires `D2AiGeneralStrc` boss-minion links.
 *
 * @va D2Game:0x6FD0E480 (609B)
 */
export function MONSTER_SpawnPartyMinions113c(
  m: Memory113c,
  pSpawnArgs: number,
  pLeader: number,
  hooks?: RegpopSpawnHooks113c,
): void {
  hitD2GameVa113c(0x6FD0E480)
  const nClassId = m.u32((pSpawnArgs + 0x0c) >>> 0) | 0
  if (nClassId < 0) return
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  const nMonStatsCount = m.u32((pTables + 0xa80) >>> 0) | 0
  if (nClassId >= nMonStatsCount) return
  const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(nClassId, 0x1a8)) >>> 0
  if (pMonStats === 0) return

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 16) >>> 0
  try {
    DATATBLS_GetMonsterChainInfo113c(m, nClassId, 0, sp)
  } finally {
    regpopStackPtr = sp
  }

  const wSpawnFlags = m.u16((pSpawnArgs + 0x24) >>> 0)
  const pGame = m.u32(pSpawnArgs) >>> 0
  const wMinion1 = sx16(m.u16((pMonStats + 0x26) >>> 0))
  if (wMinion1 < 0 || wMinion1 >= nMonStatsCount) return

  const baseId = MONSTATS_GetBaseIdFromClassId113c(m, nClassId)
  const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C)
  const bMonFlags0 = m.u8((pMonStats + 0x0c) >>> 0)

  if (baseId >= 0 && baseId < nMonStatsCount && baseId === 0x105) {
    const leaderGuid = pLeader !== 0 ? m.u32((pLeader + 0x0c) >>> 0) : 0xffffffff
    const hasBit5 = (bMonFlags0 & m.u32((pMasks + 0x14) >>> 0)) !== 0
    if (pLeader !== 0 && (m.u32(pLeader) | 0) === 1) {
      const pMonData = m.u32((pLeader + 0x14) >>> 0)
      const pAiGen = pMonData !== 0 ? m.u32((pMonData + 0x28) >>> 0) : 0
      if (pAiGen !== 0) {
        if (hasBit5) m.setU8((pAiGen + 0x08) >>> 0, m.u8((pAiGen + 0x08) >>> 0) | 2)
        m.setU16((pAiGen + 0x08) >>> 0, m.u16((pAiGen + 0x08) >>> 0) | 1)
        m.setU32((pAiGen + 0x2c) >>> 0, leaderGuid >>> 0)
        m.setU32((pAiGen + 0x30) >>> 0, 1)
        m.setU32((pAiGen + 0x28) >>> 0, pGame)
      }
    }
    const partyMax = m.u8((pMonStats + 0x2d) >>> 0)
    const partyMin = m.u8((pMonStats + 0x2c) >>> 0)
    const count =
      partyMin < partyMax
        ? (partyMin +
            SEED_RollLimitedFast113c(m, (pLeader + 0x20) >>> 0, (partyMax - partyMin + 1) | 0)) |
          0
        : partyMin
    const varGroup = (~(wSpawnFlags >>> 2)) & 1
    MONSTER_SpawnFetishPartyMinions113c(
      m,
      varGroup,
      pGame,
      pLeader,
      wMinion1,
      1,
      count,
      0x40,
      hooks,
    )
    return
  }

  const hasSetBoss = (bMonFlags0 & m.u32((pMasks + 0x10) >>> 0)) !== 0
  if (hasSetBoss) {
    const leaderGuid = pLeader !== 0 ? m.u32((pLeader + 0x0c) >>> 0) : 0xffffffff
    const bossKill = bMonFlags0 & m.u32((pMasks + 0x14) >>> 0)
    if (hooks !== undefined && hooks.onInitBossGroup !== undefined) {
      hooks.onInitBossGroup(m, pLeader, 1, pGame, leaderGuid | 0, 1, bossKill)
    } else {
      AIGENERAL_InitBossGroup113c(m, pLeader, 1, pGame, leaderGuid | 0, 1, bossKill)
    }
  }

  const wMinion2 = sx16(m.u16((pMonStats + 0x28) >>> 0))
  const maxMinionSlot = wMinion2 >= 0 && wMinion2 < nMonStatsCount ? 1 : 0
  const partyMax = m.u8((pMonStats + 0x2d) >>> 0)
  const partyMin = m.u8((pMonStats + 0x2c) >>> 0)
  const totalCount =
    partyMin < partyMax
      ? (partyMin +
          SEED_RollLimitedFast113c(m, (pLeader + 0x20) >>> 0, (partyMax - partyMin + 1) | 0)) |
        0
      : partyMin
  if (totalCount <= 0) return

  let slotIdx = 0
  for (let rem = totalCount; rem > 0; rem--) {
    const minionClassId = sx16(m.u16((pMonStats + 0x26 + slotIdx * 2) >>> 0))
    const pMinion = MONSTER_SpawnPartyMinionInRing113c(
      m,
      minionClassId,
      pLeader,
      1,
      pGame,
      4,
      0x40,
      hooks,
    )
    if (pMinion !== 0) {
      const bFlagsNow = m.u8((pMonStats + 0x0c) >>> 0)
      if ((bFlagsNow & m.u8((pMasks + 0x10) >>> 0)) !== 0) {
        const leaderGuid = pLeader !== 0 ? m.u32((pLeader + 0x0c) >>> 0) : 0xffffffff
        if ((m.u32(pMinion) | 0) === 1) {
          const pMonData = m.u32((pMinion + 0x14) >>> 0)
          const pAiGen = pMonData !== 0 ? m.u32((pMonData + 0x28) >>> 0) : 0
          if (pAiGen !== 0) {
            m.setU32((pAiGen + 0x2c) >>> 0, leaderGuid >>> 0)
            m.setU32((pAiGen + 0x30) >>> 0, 1)
            m.setU32((pAiGen + 0x28) >>> 0, pGame)
          }
        }
        if (hooks !== undefined && hooks.onLinkMinionToLeader !== undefined) {
          hooks.onLinkMinionToLeader(m, pLeader, pMinion, pGame)
        } else {
          AIGENERAL_LinkMinionToLeader113c(m, pLeader, pMinion, pGame)
        }
      }
    }
    slotIdx = (slotIdx + 1) | 0
    if (slotIdx > maxMinionSlot) slotIdx = 0
  }
}

/**
 * Spawns a pack leader at `(x, y)` in `pRoom` via `MONSTER_Create`.
 *
 * @va D2Game:0x6FD0F510 (86B)
 */
export function MONSTER_SpawnPackLeader113c(
  m: Memory113c,
  nClassId: number,
  pRoom: number,
  nMode: number,
  pGame: number,
  pCoordNode: number,
  x: number,
  y: number,
  nMaxRadius: number,
  wFlags: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FD0F510)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x30) >>> 0
  try {
    m.fill(sp, 0x28, 0)
    m.setU32(sp, pGame >>> 0)
    m.setU32((sp + 0x04) >>> 0, pRoom >>> 0)
    m.setU32((sp + 0x08) >>> 0, pCoordNode >>> 0)
    m.setU32((sp + 0x0c) >>> 0, nClassId >>> 0)
    m.setU32((sp + 0x10) >>> 0, nMode >>> 0)
    m.setU32((sp + 0x14) >>> 0, 0)
    m.setU32((sp + 0x18) >>> 0, x >>> 0)
    m.setU32((sp + 0x1c) >>> 0, y >>> 0)
    m.setU32((sp + 0x20) >>> 0, nMaxRadius >>> 0)
    m.setU16((sp + 0x24) >>> 0, wFlags & 0xffff)
    return invokeMonsterCreateHook(m, sp, hooks)
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Spawns an additional pack member near `pLeader`'s room & coordinates via `MONSTER_Create`.
 *
 * @va D2Game:0x6FD0F570 (210B)
 */
export function MONSTER_SpawnPackMember113c(
  m: Memory113c,
  nClassId: number,
  pLeader: number,
  nMode: number,
  pGame: number,
  pCoordNode: number,
  nMaxRadius: number,
  wFlags: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FD0F570)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x30) >>> 0
  try {
    const pRoom = UNITS_GetRoom113c(m, pLeader)
    const lx = UNIT_GetPosX113c(m, pLeader)
    const ly = UNIT_GetPosY113c(m, pLeader)
    m.fill(sp, 0x28, 0)
    m.setU32(sp, pGame >>> 0)
    m.setU32((sp + 0x04) >>> 0, pRoom >>> 0)
    m.setU32((sp + 0x08) >>> 0, pCoordNode >>> 0)
    m.setU32((sp + 0x0c) >>> 0, nClassId >>> 0)
    m.setU32((sp + 0x10) >>> 0, nMode >>> 0)
    m.setU32((sp + 0x14) >>> 0, 0)
    m.setU32((sp + 0x18) >>> 0, lx >>> 0)
    m.setU32((sp + 0x1c) >>> 0, ly >>> 0)
    m.setU32((sp + 0x20) >>> 0, nMaxRadius >>> 0)
    m.setU16((sp + 0x24) >>> 0, wFlags & 0xffff)
    return invokeMonsterCreateHook(m, sp, hooks)
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Spawns a standalone monster at `(x, y)` in `pRoom` (`pCoordNode = 0`, `pLeader = 0`) via `MONSTER_Create`.
 *
 * @va D2Game:0x6FD0F650 (84B)
 */
export function MONSTER_SpawnAtCoords113c(
  m: Memory113c,
  nClassId: number,
  nMode: number,
  pGame: number,
  pRoom: number,
  x: number,
  y: number,
  nMaxRadius: number,
  wFlags: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FD0F650)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x30) >>> 0
  try {
    m.fill(sp, 0x28, 0)
    m.setU32(sp, pGame >>> 0)
    m.setU32((sp + 0x04) >>> 0, pRoom >>> 0)
    m.setU32((sp + 0x08) >>> 0, 0)
    m.setU32((sp + 0x0c) >>> 0, nClassId >>> 0)
    m.setU32((sp + 0x10) >>> 0, nMode >>> 0)
    m.setU32((sp + 0x14) >>> 0, 0)
    m.setU32((sp + 0x18) >>> 0, x >>> 0)
    m.setU32((sp + 0x1c) >>> 0, y >>> 0)
    m.setU32((sp + 0x20) >>> 0, nMaxRadius >>> 0)
    m.setU16((sp + 0x24) >>> 0, wFlags & 0xffff)
    return invokeMonsterCreateHook(m, sp, hooks)
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Checks special offset collision clearance for multi-tile/turret/tentacle base monster classes
 * (`0xCE`, `0xE4`, `0x12A`, `0x14E`, `0x210`) before spawning at `(x, y)`.
 *
 * @va D2Game:0x6FD13D20 (258B)
 */
export function MONSTER_CheckSpawnTileFree113c(
  m: Memory113c,
  pRoom: number,
  nClassId: number,
  y: number,
  x: number,
  bSkipSpecial298: number,
): number {
  hitD2GameVa113c(0x6FD13D20)
  let baseId = MONSTATS_GetBaseIdFromClassId113c(m, nClassId)
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  if (baseId < 0 || baseId >= (m.u32((pTables + 0xa80) >>> 0) | 0)) {
    baseId = -1
  }

  let checkX = x | 0
  let checkY = y | 0
  let mask = 0x3c01

  if (baseId === 0xe4) {
    checkY = (checkY + 2) | 0
    const pFound = ROOM_FindRoomContainingSubtile113c(m, pRoom, checkX, checkY)
    if (pFound === 0) return 0
    return (COLLISION_CheckMaskWithPattern1_113c(m, pFound, checkX, checkY, 2, mask) & 0xffff) === 0
      ? 1
      : 0
  }
  if (baseId === 0xce) {
    checkY = (checkY + 3) | 0
    const pFound = ROOM_FindRoomContainingSubtile113c(m, pRoom, checkX, checkY)
    if (pFound === 0) return 0
    return (COLLISION_CheckMaskWithPattern1_113c(m, pFound, checkX, checkY, 2, mask) & 0xffff) === 0
      ? 1
      : 0
  }
  if (baseId === 0x12a) {
    if (bSkipSpecial298 !== 0) return 1
    const pFound = ROOM_FindRoomContainingSubtile113c(m, pRoom, checkX, checkY)
    if (pFound === 0) return 0
    return (COLLISION_CheckMaskWithPattern1_113c(m, pFound, checkX, checkY, 2, mask) & 0xffff) === 0
      ? 1
      : 0
  }
  if (baseId === 0x210) {
    checkX = (checkX + 2) | 0
    checkY = (checkY + 4) | 0
    const pFound = ROOM_FindRoomContainingSubtile113c(m, pRoom, checkX, checkY)
    if (pFound === 0) return 0
    return (COLLISION_CheckMaskWithPattern1_113c(m, pFound, checkX, checkY, 2, mask) & 0xffff) === 0
      ? 1
      : 0
  }
  if (baseId === 0x14e) {
    checkX = (checkX - 2) | 0
    checkY = (checkY - 2) | 0
    mask = 0x01c0
    const pFound = ROOM_FindRoomContainingSubtile113c(m, pRoom, checkX, checkY)
    if (pFound === 0) return 0
    return (COLLISION_CheckMaskWithPattern1_113c(m, pFound, checkX, checkY, 2, mask) & 0xffff) === 0
      ? 1
      : 0
  }
  return 1
}


/**
 * Checks whether `pUnit`'s current room has `nNumClients != 0` (`+0x78`).
 *
 * @va D2Game:0x6FCFF9A0 (24B)
 */
export function SUNIT_IsUnitInActiveClientRoom113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FCFF9A0)
  const pRoom = UNITS_GetRoom113c(m, pUnit)
  if (pRoom === 0) return 0
  return m.u32((pRoom + 0x78) >>> 0) !== 0 ? 1 : 0
}

/**
 * Initializes `pUnit`'s velocity (`MonStatsTxt.nVelocity << 8`), animation mode (`UNITS_SetUnitAnimMode`),
 * and initial `MONSTER_StartMode` transition at `(x, y)` (`bInitialPlacement = 1`).
 *
 * @va D2Game:0x6FCCFAB0 (147B)
 */
export function MONSTER_InitPlacedMonsterPathAndMode113c(
  m: Memory113c,
  pUnit: number,
  pGame: number,
  x: number,
  y: number,
): void {
  hitD2GameVa113c(0x6FCCFAB0)
  if (pUnit === 0) return
  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  const pTables = m.u32(m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C))
  let pMonStats = 0
  if (nClassId >= 0 && nClassId < (m.u32((pTables + 0xa80) >>> 0) | 0)) {
    pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(nClassId, 0x1a8)) >>> 0
  }
  if (pMonStats === 0) return

  const pPath = m.u32((pUnit + 0x2c) >>> 0)
  const vel = sx16(m.u16((pMonStats + 0x32) >>> 0)) << 8
  PATH_SetVelocity113c(m, pPath, vel, 0, 0x17f)
  UNITS_SetUnitAnimMode113c(m, pUnit, 0, 0)

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x28) >>> 0
  try {
    const eAnimMode = m.u32((pUnit + 0x10) >>> 0) | 0
    MONSTER_InitModeChangeStrc113c(m, pUnit, sp, eAnimMode)
    // D2Game:0x6FCCFB00/0x6FCCFB0A: write nX at +0x0C and nY at +0x10 (preserving +0x15 bPathType)
    m.setU32((sp + 0x0c) >>> 0, x >>> 0)
    m.setU32((sp + 0x10) >>> 0, y >>> 0)
    MONSTER_StartMode113c(m, pGame, pUnit, eAnimMode, 0, x | 0, y | 0, m.u8((sp + 0x15) >>> 0), 1, false, {
      bDeathFlags: m.u8((sp + 0x14) >>> 0),
      nVelOverride: m.u32((sp + 0x18) >>> 0) | 0,
      bNewDist: m.u8((sp + 0x1c) >>> 0),
    })
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Updates `MONREG` active monster count (`0x6FCEA530`), `pRoom`'s ally/player count
 * (`DUNGEON_IncreaseRoomPlayerCount` / `DUNGEON_DecreaseRoomPlayerCount`), and collision
 * footprint (`PATH_RefreshUnitCollisionPattern`) when monster alignment transitions from
 * `oldAlign` (`edx`, `4` when freshly initialized) to `newAlign` (`eax`).
 *
 * @va D2Game:0x6FD001A0 (99B)
 */
export function MONSTER_UpdateMonsterRoomAllyCount113c(
  m: Memory113c,
  pUnit: number,
  newAlign: number,
  oldAlign = newAlign === 2 ? 0 : 2,
  bRefreshStats = 0,
): void {
  hitD2GameVa113c(0x6FD001A0)
  if (pUnit === 0) return
  if ((m.u32(pUnit) | 0) !== 1) return
  const pGame = m.u32((pUnit + 0x80) >>> 0) >>> 0
  if (pGame === 0) return

  const curAlign = newAlign | 0
  const prevAlign = oldAlign | 0

  if (bRefreshStats !== 0) {
    MONREG_UpdateActiveCountOnMode113c(m, pUnit, prevAlign, curAlign, (pGame + 0xf0) >>> 0)
  }

  if (prevAlign === curAlign) return
  const pRoom = UNITS_GetRoom113c(m, pUnit)
  if (pRoom === 0) return
  if (curAlign === 2) {
    DUNGEON_IncreaseRoomPlayerCount113c(m, pRoom)
  } else if (prevAlign === 2) {
    m.setU32((pRoom + 0x28) >>> 0, ((m.u32((pRoom + 0x28) >>> 0) | 0) - 1) >>> 0)
  }
  if (MONSTERS_IsDead113c(m, pUnit) === 0) {
    PATH_RefreshUnitCollisionPattern113c(m, pUnit)
  }
}

/**
 * Sets `STAT_ALIGNMENT` (`0xAC`) on `pUnit`'s `STATE_ALIGNMENT` (`0x69`) statlist
 * (`0 = evil`, `1 = neutral`, `2 = good`), synchronizes `pStatListEx->dwFlags & 0x0700`,
 * toggles/clears gfx state `0x69`, and updates `MONREG` + room ally count via `0x6FD001A0`.
 *
 * @va D2Game:0x6FD00460 (258B)
 */
export function SUNIT_SetMonsterAlignmentState113c(
  m: Memory113c,
  pUnit: number,
  nAlignment: number,
  bRefreshStats: number,
): void {
  hitD2GameVa113c(0x6FD00460)
  if (pUnit === 0) return
  const align = nAlignment & 0xff
  if (align >= 3) {
    throw new D2CommonAssertError('SUnit.cpp', 0xbb3)
  }

  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  if (
    nClassId !== 0x15f &&
    nClassId !== 0x160 &&
    nClassId !== 0x161 &&
    align === 0 &&
    ((m.u32((pUnit + 0xc4) >>> 0) >>> 31) & 1) !== 0
  ) {
    return
  }

  let oldAlign = 4
  let pStatList = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pUnit, 0x69) >>> 0
  if (pStatList === 0) {
    pStatList =
      STATLIST_AllocList113c(
        m,
        0,
        m.u32(pUnit),
        m.u32((pUnit + 0x0c) >>> 0),
        0,
        0,
      ) >>> 0
    if (pStatList === 0) {
      throw new D2CommonAssertError('SUnit.cpp', 0xbc5)
    }
    const pMemPool = m.u32((pUnit + 0x08) >>> 0) >>> 0
    if (pMemPool !== 0) m.setU32(pStatList, pMemPool)
    STATLIST_SetState113c(m, pStatList, 0x69)
    STATLIST_MergeStatLists113c(m, pUnit, pStatList, 1)
    STATES_ToggleGfxStateFlag113c(m, pUnit, 0x69, 1)
  } else {
    oldAlign = STATLIST_GetStatValue113c(m, pStatList, 0xac, 0) | 0
  }

  STATLIST_SetStat113c(m, pStatList, 0xac, align, 0)
  STATES_ClearGfxStateFlag113c(m, pUnit, 0x69, 1)

  MONSTER_UpdateMonsterRoomAllyCount113c(m, pUnit, align, oldAlign, bRefreshStats)
}

/**
 * Resets per-frame unit update flags, modifier statlists, event notify nodes, gfx state flags,
 * inventory update nodes, skill icon statlists, and type-specific update bits (`0x6FD00860`).
 *
 * @va D2Game:0x6FD00860 (344B)
 */
export function SUNIT_DeactivateUnitStatesAndEvents113c(
  m: Memory113c,
  pUnit: number,
  pGame: number,
): void {
  hitD2GameVa113c(0x6FD00860)
  if (pUnit === 0) {
    throw new Error('SUNIT_DeactivateUnitStatesAndEvents113c: pUnit == NULL (line 0x519)')
  }

  STATLIST_FreeModStats113c(m, pUnit)
  UNIT_FreeEventNotifyList113c(m, pUnit)
  m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) & 0xffffffee) >>> 0)
  UNITS_SetPathRoomRefreshFlag113c(m, pUnit, 0)
  m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) & 0xffff7bff) >>> 0)
  m.setU32((pUnit + 0xc8) >>> 0, (m.u32((pUnit + 0xc8) >>> 0) & 0xffdee7ff) >>> 0)
  UNITS_ClearGfxStateFlags113c(m, pUnit)
  D2GAME_INVENTORY_DestroyUnitInventoryItems113c(m, pUnit, pGame)

  if (STATLIST_CheckUnitStatListFlag100113c(m, pUnit) !== 0) {
    STATLIST_ClearMonsterSkillIconStatList113c(m, pUnit)
  }
  if (STATLIST_CheckUnitStatListFlag100113c(m, pUnit) !== 0) {
    STATLIST_ClearMonsterSkillIconStatList113c(m, pUnit)
  }

  const dwType = m.u32(pUnit) >>> 0
  switch (dwType) {
    case 0: {
      STATLIST_SetUnitStat113c(m, pUnit, 0x1d, -1, 0)
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) & 0xfffffeff) >>> 0)
      D2GAME_ARENA_ClearPlayerArenaFlags113c(m, pUnit)
      break
    }
    case 1: {
      let flags = (m.u32((pUnit + 0xc4) >>> 0) & 0xfffffeff) >>> 0
      const hadBit11 = (flags >>> 11) & 1
      m.setU32((pUnit + 0xc4) >>> 0, flags)
      if (hadBit11 !== 0) {
        flags = (flags & 0xfffff7ff) >>> 0
        m.setU32((pUnit + 0xc4) >>> 0, flags)
        const pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
        if (pMonData !== 0) {
          m.setU8((pMonData + 0x5c) >>> 0, m.u8((pMonData + 0x5c) >>> 0) & 0xfe)
        }
      }
      m.setU32((pUnit + 0xc8) >>> 0, (m.u32((pUnit + 0xc8) >>> 0) & 0xfffeffff) >>> 0)
      break
    }
    case 2: {
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) & 0xfffffeff) >>> 0)
      break
    }
    case 3:
      break
    case 4: {
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) & 0xffffefff) >>> 0)
      ITEMS_SetOrClearCommandFlags113c(m, pUnit, 0x20, 0)
      ITEMS_SetOrClearCommandFlags113c(m, pUnit, 0x2000, 0)
      break
    }
    default:
      break
  }
}

/**
 * Allocates `pUnit`'s path (`PATH_AllocDynamicPath` or `UNITS_AllocStaticPath`), links `pUnit` into `pRoom`
 * and `pGame`'s unit hash (`SUNIT_InsertServerUnit113c`), schedules initial monster AI if `pRoom` is active,
 * and marks `UNITROOM_RefreshUnit`.
 *
 * @va D2Game:0x6FD00F40 (430B)
 */
export function SUNIT_PlaceServerUnitInRoom113c(
  m: Memory113c,
  pRoom: number,
  y: number,
  pUnit: number,
  x: number,
  pGame: number,
  bNoActivate: number,
): void {
  hitD2GameVa113c(0x6FD00F40)
  if (pUnit === 0 || pGame === 0) return
  const dwType = m.u32(pUnit) | 0
  // D2Game:0x6FD00F40 only requires non-NULL pRoom for UNIT_OBJECT (2, 0x6FD01033) and
  // UNIT_TILE (5, 0x6FD0108B); save-loaded corpses (0x6FD0CF30, dwType=0) and mercenaries
  // (0x6FCE1250, dwType=1) intentionally call 0x6FD00F40 with pRoom=0, x=0, y=0.
  if (pRoom === 0 && (dwType === 2 || dwType === 5)) return
  switch (dwType) {
    case 0: {
      PATH_AllocDynamicPath113c(m, m.u32((pGame + 0x1c) >>> 0), pRoom, x, y, pUnit, 0)
      break
    }
    case 1: {
      PATH_AllocDynamicPath113c(m, m.u32((pGame + 0x1c) >>> 0), pRoom, x, y, pUnit, 0)
      MONSTER_InitPlacedMonsterPathAndMode113c(m, pUnit, pGame, x, y)
      if (SUNIT_IsUnitInActiveClientRoom113c(m, pUnit) !== 0) {
        MONSTER_ScheduleInitialAiEvent113c(m, pGame, pUnit)
      } else {
        SUNIT_DeactivateUnitStatesAndEvents113c(m, pUnit, pGame)
      }
      break
    }
    case 2: {
      const pObjectsTxt = DATATBLS_GetObjectsTxtRecord113c(m, m.u32((pUnit + 0x04) >>> 0)) >>> 0
      UNITS_AllocStaticPath113c(m, pUnit)
      UNITS_InitStaticPathCoords113c(m, pUnit, pRoom, x, y)
      const objMode = m.u32((pUnit + 0x10) >>> 0) >>> 0
      if (pObjectsTxt !== 0 && m.u8((pObjectsTxt + objMode + 0x120) >>> 0) !== 0) {
        UNITS_SetCollisionMaskAtCoords113c(m, pUnit, pRoom, x, y)
      }
      UNITROOM_SortUnitListByY113c(m, pUnit, pRoom)
      break
    }
    case 3: {
      PATH_AllocDynamicPath113c(m, m.u32((pGame + 0x1c) >>> 0), pRoom, x, y, pUnit, 0)
      break
    }
    case 4: {
      const itemMode = m.u32((pUnit + 0x10) >>> 0) | 0
      if (itemMode === 3) {
        if (m.u32((pUnit + 0x2c) >>> 0) === 0) {
          UNITS_AllocStaticPath113c(m, pUnit)
        }
        UNITS_InitStaticPathCoords113c(m, pUnit, pRoom, x, y)
        if (pRoom !== 0) {
          UNITS_SetCollisionMaskAtCoords113c(m, pUnit, pRoom, x, y)
          UNITROOM_AddUnitToRoom113c(m, pUnit, pRoom)
        }
      }
      break
    }
    case 5: {
      UNITS_AllocStaticPath113c(m, pUnit)
      UNITS_InitStaticPathCoords113c(m, pUnit, pRoom, x, y)
      UNITS_SetCollisionMaskAtCoords113c(m, pUnit, pRoom, x, y)
      UNITROOM_SortUnitListByY113c(m, pUnit, pRoom)
      break
    }
    default:
      return
  }

  SUNIT_InsertServerUnit113c(m, pGame, pUnit)
  if (UNITS_GetRoom113c(m, pUnit) !== 0) {
    UNITROOM_RefreshUnit113c(m, pUnit)
  }
  if (bNoActivate === 0) {
    UNITS_SetPathRoomRefreshFlag113c(m, pUnit, 1)
  }
}

/**
 * Resolves the effective player count (`D2Game:0x6FC579A0`, 45B): iterates living player units in
 * `pGame + 0x1120` via `0x6FCFFC10`/`0x6FC57810`, takes `max(count, [0x6fd31c1c])` when
 * `1 <= pGame[+0x6a] <= 3`, and falls back to standalone D2TV evaluator `pGame + 0x1d20` staging
 * only when `count === 0`.
 *
 * @va D2Game:0x6FC579A0 (45B)
 */
export function GAME_GetEffectivePlayerCount113c(m: Memory113c, pGame: number): number {
  hitD2GameVa113c(0x6FC579A0)
  if (pGame === 0) return 0
  let count = 0
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 8) >>> 0
  try {
    m.setU32(sp, 0)
    D2GAME_SUNIT_IterateAllLivingPlayers113c(
      m,
      pGame,
      (mem, _g, pUnit, pCnt) => QUESTS_CountLivingUnitsInRoomCallback113c(mem, pUnit, pCnt),
      sp,
    )
    count = m.u32(sp) | 0
  } finally {
    regpopStackPtr = sp
  }
  const gameType = m.u8((pGame + 0x6a) >>> 0)
  if (gameType >= 1 && gameType <= 3) {
    try {
      const maxCount = m.u32(0x6fd31c1c) | 0
      if (maxCount > count) count = maxCount
    } catch {
      // 0x6fd31c1c unmapped in standalone tests without global players override
    }
  }
  if (count === 0) {
    try {
      const stagedPlayers = m.u32((pGame + 0x1d20) >>> 0) | 0
      if (stagedPlayers > 0) count = stagedPlayers
    } catch {
      // pGame + 0x1d20 unmapped in compact synthetic fixtures
    }
  }
  const rc = getRoomControlKernelState113c(m, pGame)
  if (rc !== undefined && rc.simulatedPlayers > count) {
    return rc.simulatedPlayers
  }
  return count
}

/**
 * Resolves `pGame->nDifficulty` (`+0x6D`, clamped `0..2`), effective player count
 * (`GAME_GetEffectivePlayerCount113c`, forced to `1` when `MonStatsTxt[+0x4c] != 0`),
 * `nHpBonusPct`, `nExpBonusPct`, and `DifficultyLevelsTxt[nDiff].dwMonsterSkillBonus` (`+0x10`).
 *
 * @va D2Game:0x6FCCF840 (141B)
 */
export function MONSTER_GetDifficultyAndPlayerBonus113c(
  m: Memory113c,
  pGame: number,
  pOutDiff: number,
  pOutPlayers: number,
  pOutHpBonus: number,
  pOutExpBonus: number,
  pUnit = 0,
  pOutSkillBonus = 0,
): void {
  hitD2GameVa113c(0x6FCCF840)
  if (pOutDiff !== 0) m.setU32(pOutDiff, 0)
  if (pOutPlayers !== 0) m.setU32(pOutPlayers, 0)
  if (pOutHpBonus !== 0) m.setU32(pOutHpBonus, 0)
  if (pOutExpBonus !== 0) m.setU32(pOutExpBonus, 0)
  if (pOutSkillBonus !== 0) m.setU32(pOutSkillBonus, 0)
  if (pGame === 0) return

  let bNoMult = 0
  if (pUnit !== 0) {
    if ((m.u32(pUnit) | 0) !== 1) return
    const pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
    if (pMonData === 0) return
    const pMonStats = m.u32(pMonData) >>> 0
    if (pMonStats === 0) return
    bNoMult = m.u8((pMonStats + 0x4c) >>> 0)
  }

  let nPlayers = 1
  let nHpBonus = 0
  let nExpBonus = 0
  if (bNoMult === 0) {
    nPlayers = GAME_GetEffectivePlayerCount113c(m, pGame)
    if (nPlayers < 1) nPlayers = 1
    nExpBonus = MONSTER_GetPlayerCountExpBonusPct113c(m, nPlayers)
    nHpBonus = MONSTER_GetPlayerCountHpBonusPct113c(m, nPlayers)
  }

  if (m.u8((pGame + 0x6d) >>> 0) >= 3) {
    m.setU8((pGame + 0x6d) >>> 0, 2)
  }
  const nDiff = m.u8((pGame + 0x6d) >>> 0)

  let nSkillBonus = nDiff === 1 ? 3 : nDiff === 2 ? 7 : 0
  const hasDiffLevelsTable =
    hasLoadedU32_113c(m, 0x6fdf0b54) &&
    hasLoadedU32_113c(m, 0x6fdf0b58) &&
    m.u32(0x6fdf0b54) !== 0 &&
    (m.u32(0x6fdf0b58) | 0) > 0
  if (hasDiffLevelsTable) {
    const pDiffRec = DATATBLS_GetMonLvlTxtRecord113c(m, nDiff) >>> 0
    if (pDiffRec !== 0) {
      nSkillBonus = m.u32((pDiffRec + 0x10) >>> 0) | 0
    }
  }

  if (pOutHpBonus !== 0) m.setU32(pOutHpBonus, nHpBonus >>> 0)
  if (pOutExpBonus !== 0) m.setU32(pOutExpBonus, nExpBonus >>> 0)
  if (pOutSkillBonus !== 0) m.setU32(pOutSkillBonus, nSkillBonus >>> 0)
  if (pOutDiff !== 0) m.setU32(pOutDiff, nDiff >>> 0)
  if (pOutPlayers !== 0) m.setU32(pOutPlayers, nPlayers >>> 0)
}

function lookupAiDispatchEntry113c(
  m: Memory113c,
  pUnit: number,
  nSpecAi: number,
): { valid: boolean; pfnInit: number; pfnThink: number; pfnAltThink: number } {
  const pRow = AI_LookupDispatchTableRow113c(m, pUnit, nSpecAi) >>> 0
  if (pRow === 0) {
    return { valid: false, pfnInit: 0, pfnThink: 0, pfnAltThink: 0 }
  }
  let pfnInit = m.u32((pRow + 0x04) >>> 0) >>> 0
  let pfnThink = m.u32((pRow + 0x08) >>> 0) >>> 0
  let pfnAltThink = m.u32((pRow + 0x0c) >>> 0) >>> 0
  if (pfnInit === 0 && pfnThink === 0 && pfnAltThink === 0) {
    if (
      pRow >= D2GAME_SPECIAL_AI_TABLE_VA_113C &&
      pRow < D2GAME_SPECIAL_AI_TABLE_VA_113C + SPECIAL_AI_TABLE_D2GAME_113C.length * 4
    ) {
      const base = ((pRow - D2GAME_SPECIAL_AI_TABLE_VA_113C) >>> 2) & ~3
      pfnInit = SPECIAL_AI_TABLE_D2GAME_113C[base + 1]! >>> 0
      pfnThink = SPECIAL_AI_TABLE_D2GAME_113C[base + 2]! >>> 0
      pfnAltThink = SPECIAL_AI_TABLE_D2GAME_113C[base + 3]! >>> 0
    } else if (
      pRow >= D2GAME_MONSTER_AI_TABLE_VA_113C &&
      pRow < D2GAME_MONSTER_AI_TABLE_VA_113C + MONSTER_AI_TABLE_D2GAME_113C.length * 4
    ) {
      const base = ((pRow - D2GAME_MONSTER_AI_TABLE_VA_113C) >>> 2) & ~3
      pfnInit = MONSTER_AI_TABLE_D2GAME_113C[base + 1]! >>> 0
      pfnThink = MONSTER_AI_TABLE_D2GAME_113C[base + 2]! >>> 0
      pfnAltThink = MONSTER_AI_TABLE_D2GAME_113C[base + 3]! >>> 0
    }
  }
  return { valid: true, pfnInit, pfnThink, pfnAltThink }
}

function dispatchMonsterAiInitCallback113c(
  m: Memory113c,
  pfnInit: number,
  pGame: number,
  pUnit: number,
  pAiInitArgs: number,
): void {
  switch (pfnInit >>> 0) {
    case 0x6fc35520:
      AI_InitMonsterClearAiParam3_113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fc35530:
      AI_InitMonsterResetAiStateNeg1_113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fc35540:
      AI_InitBaalMinionSpawnState113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fc355c0:
      AI_InitShadowMasterSkillSlot113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fc356c0:
      AI_InitMonsterSkillDelayFrame113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fc359b0:
      AI_InitBaalThroneTentaclePositionDelta_6FC359B0_113c(m as SparseMemory113c, pUnit, pAiInitArgs)
      break
    case 0x6fc9b4f0:
      AIINIT_SpawnerResetFrameTimers113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fcc3880:
      MONAI_NoOpRet4_6FCC3880_113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fcc3920:
      MONAI_NoOpRet4_6FCC3920_113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fcc3930:
      MONAI_NoOpRet4_6FCC3930_113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fcc3980:
      MONAI_ClearAiControlParam0_6FCC3980_113c(m, pAiInitArgs)
      break
    case 0x6fcc3990:
      MONAI_InitAiControlDefaultParams_6FCC3990_113c(m, pAiInitArgs)
      break
    case 0x6fcc39b0:
      MONAI_InitAiControlFrameAndMinusOne_6FCC39B0_113c(m, pGame, pAiInitArgs)
      break
    case 0x6fcc3c30:
      MONAI_InitAiControlAip3AndRandomParity_6FCC3C30_113c(m, pGame, pUnit, pAiInitArgs)
      break
    case 0x6fcc4260:
      AI_InitSummonSkillLevelAndBasicAttack_6FCC4260_113c(m as SparseMemory113c, pUnit, pAiInitArgs)
      break
    case 0x6fcc4320:
      MONAI_InitShadowMasterClassSkills_6FCC4320_113c(
        m as SparseMemory113c,
        pGame,
        pUnit,
        pAiInitArgs,
      )
      break
    case 0x6fcc4450:
      AI_SyncSummonSkillLevelFromOwner_6FCC4450_113c(m as SparseMemory113c, pUnit, pAiInitArgs)
      break
    case 0x6fcc5ac0:
      MONAI_RecordPathTargetInteractByUnitType_6FCC5AC0_113c(m, pGame, pUnit, pAiInitArgs)
      break
    default:
      break
  }
}

/**
 * Initializes `pUnit->pMonsterData->pAiGeneral` (`+0x28`) AI index (`+0x00`), AI think callback
 * (`+0x04`), alternate think transition (`+0x0C`), command queue flush (`0x6FC41420`), and optional
 * table `pfnInit` (`+0x04`) from `D2GAME_SPECIAL_AI_TABLE_VA_113C` / `D2GAME_MONSTER_AI_TABLE_VA_113C`.
 *
 * @va D2Game:0x6FCBD230 (381B)
 */
export function AI_InitMonsterAiThinkFn113c(
  m: Memory113c,
  pUnit: number,
  pGameArg?: number,
  pAiGenArg?: number,
  nAiIdxArg?: number,
): number {
  hitD2GameVa113c(0x6FCBD230)
  if (pUnit !== 0 && STATES_CheckState113c(m, pUnit, 0x36) !== 0) {
    throw new D2CommonAssertError('0x6fd19ff9', 0x1a6)
  }
  const pGame =
    pGameArg !== undefined ? pGameArg >>> 0 : pUnit !== 0 ? m.u32((pUnit + 0x80) >>> 0) >>> 0 : 0
  if (pGameArg !== undefined && pGame === 0) return 0
  if (pUnit === 0 || (m.u32(pUnit) | 0) !== 1) return 0

  const pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
  const pAiGen =
    pAiGenArg !== undefined ? pAiGenArg >>> 0 : pMonData !== 0 ? m.u32((pMonData + 0x28) >>> 0) >>> 0 : 0
  if (pAiGen === 0) return 0

  let nAiIdx = nAiIdxArg !== undefined ? nAiIdxArg | 0 : m.u32(pAiGen) | 0
  if (nAiIdx >= 0x12) return 0

  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  const pIat = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  const pTables = pIat !== 0 ? m.u32(pIat) >>> 0 : 0
  if (pTables !== 0 && nClassId >= (m.u32((pTables + 0xa80) >>> 0) | 0)) {
    nAiIdx = 1
  }

  const curThink = m.u32((pAiGen + 0x04) >>> 0) >>> 0
  if (curThink !== 0) {
    const curRow = lookupAiDispatchEntry113c(m, pUnit, m.u32(pAiGen) | 0)
    if (curRow.valid && curThink === curRow.pfnThink && curRow.pfnAltThink !== 0) {
      m.setU32(pAiGen, nAiIdx >>> 0)
      m.setU32((pAiGen + 0x04) >>> 0, curRow.pfnAltThink >>> 0)
      return 1
    }
  }

  m.setU32((pAiGen + 0x14) >>> 0, 0)
  m.setU32((pAiGen + 0x18) >>> 0, 0)
  m.setU32((pAiGen + 0x1c) >>> 0, 0)
  AIGENERAL_FlushAllAiCommands113c(m, pGame, pUnit)

  const row = lookupAiDispatchEntry113c(m, pUnit, nAiIdx)
  if (!row.valid) return 0

  if (row.pfnInit !== 0) {
    const pMonStats = MONSTATS_GetRecordPtr113c(m, nClassId) >>> 0
    const pMonStats2 = MONSTATS2_GetRecordPtr113c(m, nClassId) >>> 0
    if (pMonStats === 0 || pMonStats2 === 0) return 0
    const sp = regpopStackPtr
    regpopStackPtr = (sp + 0x28) >>> 0
    try {
      m.fill(sp, 0x24, 0)
      m.setU32(sp, pAiGen)
      m.setU32((sp + 0x1c) >>> 0, pMonStats)
      m.setU32((sp + 0x20) >>> 0, pMonStats2)
      dispatchMonsterAiInitCallback113c(m, row.pfnInit, pGame, pUnit, sp)
    } finally {
      regpopStackPtr = sp
    }
  }

  const pfnThink = row.pfnThink !== 0 ? row.pfnThink >>> 0 : 0x6fcbcb00
  m.setU32(pAiGen, nAiIdx >>> 0)
  m.setU32((pAiGen + 0x04) >>> 0, pfnThink)
  return 1
}

/**
 * Adds a monster/unit skill (`nSkillId`, `nLevel`) to `pUnit` after checking
 * `0 <= nSkillId < sgptDataTables->nSkillsTxtRecordCount`, refreshes passive/aura skills,
 * and recalculates player pet caps (`0x6FCB6FA0`) when `pUnit->dwType == 0`.
 *
 * @va D2Game:0x6FCBF9A0 (84B)
 */
export function MONSTER_AddSkillToUnit113c(
  m: Memory113c,
  nLevel: number,
  nSkillId: number,
  pUnit: number,
  bRefresh = 0,
): void {
  hitD2GameVa113c(0x6FCBF9A0)
  const skillId = nSkillId | 0
  if (skillId < 0) return
  const pIat = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  const pTables = pIat !== 0 ? m.u32(pIat) >>> 0 : 0
  if (pTables !== 0) {
    const nSkillsCount = m.u32((pTables + 0xba0) >>> 0) | 0
    if (nSkillsCount > 0 && skillId >= nSkillsCount) return
  }

  SKILLS_SetSkillLevelOnUnit113c(m, pUnit, skillId, nLevel | 0, bRefresh | 0, 0x6fd1b980, 0x112a)
  SKILLS_RefreshPassiveAuraSkills113c(m, pUnit)
  if (pUnit !== 0 && m.u32(pUnit) === 0) {
    const pGame = m.u32((pUnit + 0x80) >>> 0) >>> 0
    PETS_RecalcAndClampAllPlayerPetCountsFromSkills_6FCB6FA0_113c(
      m as SparseMemory113c,
      pGame,
      pUnit,
    )
  }
}

/**
 * Equips `MonEquip.txt` items onto `pUnit` (`0x6FCB2ED0`): walks matching `wMonster == nClassId`
 * rows (`0x6FC21C80`) down to `wLevel <= nEquipLevel`, rolls among valid body locations (`1..10`)
 * via `pUnit->tSeed`, resolves `'    '` (`0x20202020`) donor items when `pDonorUnit != 0`, and
 * spawns/equips each selected item via `0x6FCCFCE0`.
 *
 * @va D2Game:0x6FCB2ED0 (366B)
 */
export function MONSTER_EquipMonEquipItems113c(
  m: Memory113c,
  pUnit: number,
  pGame: number,
  pDonorUnit = 0,
  nItemLevel?: number,
  bOnInit = 0,
  nRowFilterLevel?: number,
): void {
  hitD2GameVa113c(0x6FCB2ED0)
  if (pUnit === 0) return
  if ((m.u32(pUnit) | 0) !== 1) return

  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  let pEquipRow = MONSEQ_GetRecordPtrFromClassId113c(m, nClassId) >>> 0
  if (pEquipRow === 0) return

  if (bOnInit !== 0 && m.u8((pEquipRow + 0x04) >>> 0) === 0) {
    return
  }

  const pInventory = m.u32((pUnit + 0x60) >>> 0) >>> 0
  if (pInventory === 0) return

  let equipLvl = nItemLevel !== undefined ? (nItemLevel | 0) : 0
  if (nItemLevel === undefined) {
    const pBaseStats = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pUnit, 0) >>> 0
    equipLvl = pBaseStats !== 0 ? STATLIST_GetStatValue113c(m, pBaseStats, 0x0c, 0) | 0 : 1
    if (equipLvl <= 0) equipLvl = 1
  }

  const pIat = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  const pTables = pIat !== 0 ? m.u32(pIat) >>> 0 : 0
  const pEquipBase = pTables !== 0 ? m.u32((pTables + 0xbe0) >>> 0) >>> 0 : 0
  const nEquipCount = pTables !== 0 ? m.u32((pTables + 0xbe4) >>> 0) >>> 0 : 0
  const pEquipEnd =
    pEquipBase !== 0 && nEquipCount > 0
      ? (pEquipBase + Math.imul(nEquipCount, 0x1c)) >>> 0
      : 0xffffffff

  const rowFilterLvl = nRowFilterLevel !== undefined ? (nRowFilterLevel | 0) : equipLvl
  if (sx16(m.u16(pEquipRow)) === nClassId) {
    while (sx16(m.u16((pEquipRow + 0x02) >>> 0)) > rowFilterLvl) {
      const pNext = (pEquipRow + 0x1c) >>> 0
      if (pNext >= pEquipEnd) break
      const nextMon = sx16(m.u16(pNext))
      pEquipRow = pNext
      if (nextMon !== nClassId) break
    }
  }
  if (sx16(m.u16(pEquipRow)) !== nClassId) return

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x10) >>> 0
  try {
    while (true) {
      let validCount = 0
      while (validCount < 3) {
        const loc = sx8(m.u8((pEquipRow + 0x14 + validCount) >>> 0))
        if (loc <= 0 || loc >= 11) break
        validCount++
      }

      if (validCount > 0) {
        const pick = rollSeedModInline(m, (pUnit + 0x20) >>> 0, validCount)
        const bodyLoc = sx8(m.u8((pEquipRow + 0x14 + pick) >>> 0))
        if (INVENTORY_GetItemFromBodyLocMemPort113c(m, pInventory, bodyLoc) === 0) {
          let quality = sx8(m.u8((pEquipRow + 0x17 + pick) >>> 0))
          if (quality < 0 || quality >= 8) {
            quality = 0
          }
          let dwItemCode = m.u32((pEquipRow + 0x08 + pick * 4) >>> 0) >>> 0
          let canSpawn = true
          if (dwItemCode === 0x20202020 && pDonorUnit !== 0) {
            const pDonorInv = m.u32((pDonorUnit + 0x60) >>> 0) >>> 0
            if (pDonorInv === 0) {
              canSpawn = false
            } else {
              const pDonorItem = INVENTORY_GetItemFromBodyLocMemPort113c(m, pDonorInv, bodyLoc) >>> 0
              if (pDonorItem === 0) {
                canSpawn = false
              } else {
                dwItemCode = ITEMS_GetBaseCode113c(m, pDonorItem) >>> 0
              }
            }
          }
          if (canSpawn) {
            m.setU32(sp, dwItemCode)
            m.setU32((sp + 4) >>> 0, 0)
            m.setU8((sp + 4) >>> 0, bodyLoc & 0xff)
            m.setU8((sp + 5) >>> 0, 1)
            MONSTER_SpawnAndEquipMonEquipRecordItem_6FCCFCE0_113c(
              m as SparseMemory113c,
              pUnit,
              sp,
              pGame,
              equipLvl,
              quality,
            )
          }
        }
      }

      const pNext = (pEquipRow + 0x1c) >>> 0
      if (pNext >= pEquipEnd) break
      const nextMon = sx16(m.u16(pNext))
      pEquipRow = pNext
      if (nextMon !== nClassId) break
    }
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Rolls and populates all base stats (`STAT_MAXHP`, `STAT_HITPOINTS`, `STAT_ARMORCLASS`, `STAT_EXP`,
 * resistances, damage/tohit, velocity, regen), outfit (`0x6FCCF730`), inventory, `D2SkillListStrc`,
 * 8 `MonStatsTxt` skills, `MonProp.txt` properties, and `MonEquip.txt` equipment (`0x6FCB2ED0`).
 *
 * @va D2Game:0x6FCCFDB0 (1378B)
 */
export function MONSTER_InitStats113c(
  m: Memory113c,
  pGame: number,
  pUnit: number,
  pRoom: number,
  pActOutfit = 0,
): void {
  hitD2GameVa113c(0x6FCCFDB0)
  if (pUnit === 0) return
  if ((m.u32(pUnit) | 0) !== 1) return
  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  let pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
  let pMonStats = pMonData !== 0 ? m.u32(pMonData) >>> 0 : 0
  if (pMonStats === 0) {
    pMonStats = MONSTATS_GetRecordPtr113c(m, nClassId) >>> 0
    if (pMonStats === 0) return
    if (pMonData === 0) {
      pMonData = m.alloc(0x60) >>> 0
      m.fill(pMonData, 0x60, 0)
      m.setU32((pUnit + 0x14) >>> 0, pMonData)
    }
    m.setU32(pMonData, pMonStats)
  }
  const pMonStats2 = MONSTATS2_GetRecordPtr113c(m, nClassId) >>> 0
  if (pMonStats2 === 0) return

  MONSTER_ChooseOutfit113c(m, pUnit, pActOutfit)

  const pIat = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  const pTables = pIat !== 0 ? m.u32(pIat) >>> 0 : 0
  const validCid =
    pTables !== 0
      ? MONSTATS_ValidateClassId113c(m, nClassId)
      : nClassId >= 0
        ? nClassId
        : -1
  const pUnitSeed = (pUnit + 0x20) >>> 0
  if (validCid === 0x137) {
    const v = rollSeedModInline(m, pUnitSeed, 4) & 0xff
    if ((m.u32(pUnit) | 0) === 1 && pMonData !== 0) {
      m.setU8((pMonData + 0x0e) >>> 0, v)
    }
  } else if (validCid === 0x138) {
    const v = rollSeedModInline(m, pUnitSeed, 4) & 0xff
    if ((m.u32(pUnit) | 0) === 1 && pMonData !== 0) {
      m.setU8((pMonData + 0x0e) >>> 0, v)
      m.setU8((pMonData + 0x0f) >>> 0, v)
    }
  }

  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0xa0) >>> 0
  try {
    const pDiff = sp
    const pPlayers = (sp + 4) >>> 0
    const pHpBonus = (sp + 8) >>> 0
    const pExpBonus = (sp + 12) >>> 0
    const pSkillBonus = (sp + 16) >>> 0
    const pSlotIdx = (sp + 20) >>> 0
    const pCalcBlock = (sp + 24) >>> 0

    MONSTER_GetDifficultyAndPlayerBonus113c(
      m,
      pGame,
      pDiff,
      pPlayers,
      pHpBonus,
      pExpBonus,
      pUnit,
      pSkillBonus,
    )

    let nDiff = m.u8((pGame + 0x6d) >>> 0) | 0
    if (nDiff <= 0) nDiff = 0
    else if (nDiff >= 2) nDiff = 2
    if (MONSTERS_GetHirelingTypeId113c(m, pUnit) !== 0) {
      nDiff = 0
    }

    let nPlayers = m.u32(pPlayers) | 0
    if (nPlayers < 1) nPlayers = 1
    const nHpBonus = m.u32(pHpBonus) | 0
    const nExpBonus = m.u32(pExpBonus) | 0
    const nSkillBonus = m.u32(pSkillBonus) | 0

    const dwExpansion = m.u32((pGame + 0x70) >>> 0)
    const bExpansion =
      m.u8((pGame + 0x6a) >>> 0) !== 0 || m.u32((pGame + 0x74) >>> 0) !== 0 ? 1 : 0

    let mlvl = sx16(m.u16((pMonStats + nDiff * 2 + 0xaa) >>> 0))
    // D2Game:0x6FCCFEE4..0x6FCCFF0B does NOT guard pRoom !== 0; NULL room resolves to
    // levelId 0 -> DATATBLS_GetLevelMonsterLevel(0, nDiff, dwExpansion) -> 1.
    if (dwExpansion !== 0 && nDiff > 0) {
      const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0
      const mask2 = pMasks !== 0 ? m.u32((pMasks + 0x08) >>> 0) : 0x04
      const mask6 = pMasks !== 0 ? m.u32((pMasks + 0x18) >>> 0) : 0x40
      const bFlags0 = m.u8((pMonStats + 0x0c) >>> 0)
      if ((bFlags0 & mask2) === 0 && (bFlags0 & mask6) === 0) {
        const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0
        mlvl = DATATBLS_GetLevelMonsterLevel113c(m, nLevelId, nDiff, dwExpansion) | 0
      }
    }

    const rc = getRoomControlKernelState113c(m, pGame)
    const rcHostile = rc !== undefined ? isRoomControlHostileEnemyMonster113c(m, pUnit) : false
    if (rc !== undefined && rcHostile && (rc.allAreas85 || rc.alvlBonus > 0)) {
      if (rc.allAreas85 && mlvl < 85) mlvl = 85
      if (rc.alvlBonus > 0) mlvl = Math.min(110, (mlvl + rc.alvlBonus) | 0)
      rc.monAlvlBoostedUnitIds.add(m.u32((pUnit + 0x0c) >>> 0) >>> 0)
      pruneDeadMonsterTrackingEntries113c(m, pGame, rc)
    }

    STATLIST_CreateEx113c(m, pUnit, 0, pGame, 0x6fcf9470)
    STATLIST_SetUnitStat113c(m, pUnit, 0x0c, mlvl, 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x64, nPlayers, 0)

    const rcResDelta = rc !== undefined && rcHostile ? (rc.monResDelta | 0) : 0
    const clampRes = (v: number): number => {
      if (rcResDelta === 0) return v
      const adj = (v + rcResDelta) | 0
      return adj < -100 ? -100 : adj > 150 ? 150 : adj
    }
    const baseRes0 = sx16(m.u16((pMonStats + nDiff * 2 + 0x144) >>> 0))
    const baseRes1 = sx16(m.u16((pMonStats + nDiff * 2 + 0x14a) >>> 0))
    const baseRes2 = sx16(m.u16((pMonStats + nDiff * 2 + 0x150) >>> 0))
    const baseRes3 = sx16(m.u16((pMonStats + nDiff * 2 + 0x156) >>> 0))
    const baseRes4 = sx16(m.u16((pMonStats + nDiff * 2 + 0x15c) >>> 0))
    const baseRes5 = sx16(m.u16((pMonStats + nDiff * 2 + 0x162) >>> 0))
    STATLIST_SetUnitStat113c(m, pUnit, 0x24, clampRes(baseRes0), 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x25, clampRes(baseRes1), 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x27, clampRes(baseRes2), 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x29, clampRes(baseRes3), 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x2b, clampRes(baseRes4), 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x2d, clampRes(baseRes5), 0)
    if (rc !== undefined && rcHostile && rcResDelta !== 0) {
      rc.monOrigResByUnitId.set(m.u32((pUnit + 0x0c) >>> 0) >>> 0, [
        baseRes0,
        baseRes1,
        baseRes2,
        baseRes3,
        baseRes4,
        baseRes5,
      ])
      pruneDeadMonsterTrackingEntries113c(m, pGame, rc)
    }
    STATLIST_SetUnitStat113c(m, pUnit, 0x14, m.u8((pMonStats + nDiff + 0xa3) >>> 0), 0)
    if (rc !== undefined && rcHostile && rc.monSpdMult !== 1) {
      const velDelta = Math.round(75 * (rc.monSpdMult - 1)) | 0
      const atkDelta = Math.round(100 * (rc.monSpdMult - 1)) | 0
      const nextAtk = Math.max(25, Math.min(300, (0x64 + atkDelta) | 0))
      const nextVel = Math.max(25, Math.min(225, (0x4b + velDelta) | 0))
      STATLIST_SetUnitStat113c(m, pUnit, 0x44, nextAtk, 0)
      STATLIST_SetUnitStat113c(m, pUnit, 0x43, nextVel, 0)
      rc.monOrigSpdByUnitId.set(m.u32((pUnit + 0x0c) >>> 0) >>> 0, { vel: 0x4b, atk: 0x64 })
      pruneDeadMonsterTrackingEntries113c(m, pGame, rc)
    } else {
      STATLIST_SetUnitStat113c(m, pUnit, 0x44, 0x64, 0)
      STATLIST_SetUnitStat113c(m, pUnit, 0x43, 0x4b, 0)
    }
    STATLIST_SetUnitStat113c(m, pUnit, 0x45, 0x64, 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x160, 0x80, 0)

    m.fill(pCalcBlock, 0x38, 0)
    DATATBLS_CalculateMonsterStatsByLevel113c(
      m,
      nClassId,
      bExpansion,
      nDiff,
      mlvl,
      7,
      pCalcBlock,
    )

    const minHp = m.u32(pCalcBlock) | 0
    const maxHp = m.u32((pCalcBlock + 0x04) >>> 0) | 0
    const rolledBaseHp = (minHp + SEED_RollLimitedFast113c(m, pUnitSeed, (maxHp - minHp + 1) | 0)) | 0
    let scaledHp = (rolledBaseHp + mulDiv113c(nHpBonus, rolledBaseHp, 100)) | 0
    if (scaledHp >= 0x800000) scaledHp = 0x7fffff
    const hp256 = (scaledHp << 8) | 0

    STATLIST_SetUnitStat113c(m, pUnit, 7, hp256, 0)
    STATLIST_SetUnitStat113c(m, pUnit, 6, hp256, 0)
    STATLIST_SetUnitStat113c(m, pUnit, 0x1f, m.u32((pCalcBlock + 0x08) >>> 0) | 0, 0)

    const baseExp = m.u32((pCalcBlock + 0x10) >>> 0) | 0
    const scaledExp = (baseExp + mulDiv113c(nExpBonus, baseExp, 100)) | 0
    STATLIST_SetUnitStat113c(m, pUnit, 0x0d, scaledExp, 0)

    const regenFactor = m.u32((pMonStats + 0x1a0) >>> 0) | 0
    if (regenFactor < 0 || (regenFactor & 0xfffff000) !== 0) {
      throw new Error('MONSTER_InitStats113c: invalid MonStatsTxt regenFactor (line 0xde/0xdf)')
    }
    let hpRegen = 0
    if (regenFactor !== 0) {
      const limit = Math.trunc(0x7fffffff / regenFactor) | 0
      if (hp256 > limit) {
        hpRegen = Math.imul(hp256 >> 12, regenFactor) | 0
      } else {
        hpRegen = (Math.imul(regenFactor, hp256) >> 12) | 0
      }
    }
    STATLIST_SetUnitStat113c(m, pUnit, 0x4a, hpRegen, 0)

    MONSTERS_ApplyClassicConversionStats113c(m, pUnit, dwExpansion, m.u8((pGame + 0x6d) >>> 0))

    if (rc !== undefined && rcHostile && (rc.oneHp || rc.monHpMult !== 1)) {
      applyRoomControlMonsterSpawnHpHook113c(m, pUnit, rc)
    }

    const pModStatList =
      STATLIST_AllocList113c(
        m,
        1,
        1,
        m.u32((pUnit + 0x0c) >>> 0),
        0,
        0,
      ) >>> 0
    if (pModStatList !== 0) {
      STATLIST_MergeStatLists113c(m, pUnit, pModStatList, 1)
    }

    const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0
    const bit0 = pMasks !== 0 ? m.u8(pMasks) : 1
    const bit1 = pMasks !== 0 ? m.u8((pMasks + 0x04) >>> 0) : 2
    const bit3 = pMasks !== 0 ? m.u8((pMasks + 0x0c) >>> 0) : 8

    if ((m.u8((pMonStats + 0x0f) >>> 0) & bit0) !== 0) {
      if ((m.u8((pMonStats + 0x0d) >>> 0) & bit1) !== 0) {
        const checkedCid = MONSTATS_ValidateClassId113c(m, nClassId)
        if (m.u32((pGame + 0x1d24) >>> 0) !== 0) {
          const pSlot = D2GAME_ARENA_FindPlayerSlotByUnit113c(m, pSlotIdx, pGame, checkedCid) >>> 0
          if (pSlot !== 0) {
            m.setU32((pUnit + 0x60) >>> 0, m.u32((pSlot + 0x04) >>> 0) >>> 0)
          }
        }
      } else if (m.u32((pUnit + 0x60) >>> 0) === 0) {
        INVENTORY_AllocInventory113c(m, 0, pUnit)
      }
    }

    // 0x6FCD0188..0x6FCD0195: unconditionally allocates a fresh skill list on pUnit+0xA8
    // (critical on MONSTER_MorphMonsterClassId so morphed monsters do not retain old skills).
    m.setU32((pUnit + 0xa8) >>> 0, SKILLS_AllocSkillList113c(m, m.u32((pGame + 0x1c) >>> 0)) >>> 0)

    for (let i = 0; i < 8; i++) {
      const wSkill = sx16(m.u16((pMonStats + 0x170 + i * 2) >>> 0))
      if (wSkill < 0) continue
      const bBaseLvl = sx8(m.u8((pMonStats + 0x198 + i) >>> 0))
      if (bBaseLvl <= 0) continue
      MONSTER_AddSkillToUnit113c(m, (bBaseLvl + nSkillBonus) | 0, wSkill, pUnit, 0)
      const bSlot = sx8(m.u8((pMonStats + 0x180 + i) >>> 0))
      if (bSlot >= 0) {
        const pSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(m, pUnit, wSkill)
        SKILLS_SetSkillSlotIndex113c(m, pSkill, bSlot)
      }
    }

    DATATBLS_UnusedStub10182_113c(m, pUnit, nSkillBonus)

    if ((m.u8((pMonStats2 + 0x05) >>> 0) & bit1) !== 0) {
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x04) >>> 0)
    }
    if ((m.u8((pMonStats + 0x0e) >>> 0) & bit3) !== 0) {
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x40000000) >>> 0)
    }

    const pMonProp = MONPROP_GetRecordPtrFromClassId113c(m, nClassId) >>> 0
    if (pMonProp !== 0) {
      const diffIdx6 = nDiff * 6
      const propBaseOff = diffIdx6 << 4
      for (let i = 0; i < 6; i++) {
        const pEntry = (pMonProp + propBaseOff + i * 0x10 + 0x04) >>> 0
        const propId = m.u32(pEntry) | 0
        if (propId < 0) break
        const chance = m.u8((pMonProp + diffIdx6 + i + 0x124) >>> 0)
        if (chance === 0 || rollSeedModInline(m, pUnitSeed, 100) < chance) {
          ITEMMODS_ApplyPropertyById113c(m, 0, 0, pUnit, 0, 0, 0, pEntry, 0, 0x40, 0)
        }
      }
    }

    MONSTER_EquipMonEquipItems113c(m, pUnit, pGame, 0, mlvl, 1)

    if (rc !== undefined && rcHostile && rc.monChaosAura !== null) {
      applyRoomControlMonsterSpawnAuraHook113c(m, pGame, pUnit, mlvl, rc)
    }
  } finally {
    regpopStackPtr = sp
  }
}

/**
 * Initializes `pUnit->pMonsterData` (`0x60` bytes at `pUnit + 0x14`), `pAiGeneral` (`0x44` bytes at `+0x28`),
 * `pAiControl` (`0x34` bytes at `+0x2C`), `pMonInteract` (`4` bytes at `+0x30`), `pStatListEx` + outfit +
 * skills + `MonEquip` (`MONSTER_InitStats113c`), and AI think dispatch (`AI_InitMonsterAiThinkFn113c`).
 *
 * @va D2Game:0x6FCD0320 (484B)
 */
export function MONSTER_InitMonsterUnit113c(
  m: Memory113c,
  pUnit: number,
  pRoom: number,
  pGame: number,
  nMode: number,
  dllAbi = false,
): number {
  hitD2GameVa113c(0x6FCD0320)
  if (dllAbi) {
    const unit = pUnit >>> 0
    const game = pGame >>> 0
    const room = pRoom >>> 0
    const dwUnitId = nMode >>> 0
    let pMonData = 0
    if (unit !== 0) {
      m.setU32((unit + 0x0c) >>> 0, dwUnitId)
      m.setU32((unit + 0xc4) >>> 0, (m.u32((unit + 0xc4) >>> 0) | 0x0a) >>> 0)
      if (m.u32((unit + 0xdc) >>> 0) !== 0) {
        EVENT_RemoveUnitEvents113c(m, game, unit)
      }
      m.setU32((unit + 0xdc) >>> 0, 0)
      if (m.u32(unit) === 1) {
        pMonData = m.u32((unit + 0x14) >>> 0) >>> 0
      }
    }

    const pAiGen = m.alloc(0x40) >>> 0
    m.fill(pAiGen, 0x40, 0)
    m.setU32((pAiGen + 0x0c) >>> 0, 0xffffffff)
    m.setU32((pAiGen + 0x10) >>> 0, 1)
    m.setU32((pAiGen + 0x2c) >>> 0, 0xffffffff)
    m.setU32((pAiGen + 0x30) >>> 0, 1)
    m.setU32((pMonData + 0x28) >>> 0, pAiGen)

    const pAiCtrl = m.alloc(0x24) >>> 0
    m.fill(pAiCtrl, 0x24, 0)
    m.setU32((pMonData + 0x2c) >>> 0, pAiCtrl)

    const pMonInteract = m.alloc(4) >>> 0
    m.setU32(pMonInteract, 0)
    m.setU32((pMonData + 0x30) >>> 0, pMonInteract)

    let pMonStats = 0
    if (unit !== 0) {
      const nClassId = m.u32((unit + 0x04) >>> 0) | 0
      if (nClassId >= 0) {
        const sgptPtr = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
        const sgpt = sgptPtr !== 0 ? (m.u32(sgptPtr) >>> 0) : 0
        if (sgpt !== 0 && nClassId < (m.u32((sgpt + 0xa80) >>> 0) | 0)) {
          pMonStats = (m.u32((sgpt + 0xa78) >>> 0) + Math.imul(nClassId, 0x1a8)) >>> 0
        }
      }
    }
    m.setU32(pMonData >>> 0, pMonStats)

    const pOutfit = MONREG_GetOrCreateActOutfit113c(m, (game + 0xf0) >>> 0, room, unit)
    MONSTER_InitStats113c(m, game, unit, room, pOutfit)

    const pAiGenArg =
      unit !== 0 && m.u32(unit) === 1 && pMonData !== 0
        ? (m.u32((pMonData + 0x28) >>> 0) >>> 0)
        : 0
    AI_InitMonsterAiThinkFn113c(m, unit, game, pAiGenArg, 0)

    const nLevelId = DUNGEON_GetLevelIdFromRoom113c(m, room) >>> 0
    let dwAnimMode = 0
    let enterDeadBranch = unit === 0
    if (unit !== 0) {
      if (m.u32(unit) === 1 && pMonData !== 0) {
        m.setU32((pMonData + 0x58) >>> 0, nLevelId)
      }
      dwAnimMode = m.u32((unit + 0x10) >>> 0) >>> 0
      if (dwAnimMode === 0 || dwAnimMode === 0x0c) {
        enterDeadBranch = true
      } else {
        const nQuestLevelId = DUNGEON_GetLevelIdFromRoom113c(m, room) | 0
        if (nQuestLevelId !== 0) {
          const pLvlTxt = DATATBLS_GetLevelsTxtRecord113c(m, nQuestLevelId) >>> 0
          const questByte = pLvlTxt !== 0 ? m.u8((pLvlTxt + 0x30) >>> 0) : 0
          if (questByte !== 0) {
            const attached = QUESTS_AttachUnitToQuest_6FC55890_113c(m, unit, questByte, game) | 0
            if (attached === 0 && m.u32(0x6fd31c20) !== 0) {
              NET_BroadcastSystemChatMessage_6FCEBE70_113c(m as never, 0x6fd1cc5c, game, 4)
            }
          }
        }
      }
    }
    if (enterDeadBranch) {
      SUNITDMG_FreeAttackerCombatList113c(m, unit, game)
      UNITS_ChangeAnimMode113c(m, unit, dwAnimMode | 0)
    }
    SUNIT_InitUnitAnimData113c(m, unit)
    return 1
  }

  if (pUnit === 0) return 0
  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  const pMonStats = MONSTATS_GetRecordPtr113c(m, nClassId)
  if (pMonStats === 0) return 0

  m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x0a) >>> 0)
  m.setU32((pUnit + 0xdc) >>> 0, 0)

  let pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
  if (pMonData === 0) {
    pMonData = m.alloc(0x60) >>> 0
    m.fill(pMonData, 0x60, 0)
    m.setU32((pUnit + 0x14) >>> 0, pMonData)
  }
  m.setU32(pMonData, pMonStats >>> 0)

  const pAiGen = m.alloc(0x40) >>> 0
  m.fill(pAiGen, 0x40, 0)
  m.setU32((pAiGen + 0x0c) >>> 0, 0xffffffff)
  m.setU32((pAiGen + 0x10) >>> 0, 1)
  m.setU32((pAiGen + 0x2c) >>> 0, 0xffffffff)
  m.setU32((pAiGen + 0x30) >>> 0, 1)
  m.setU32((pMonData + 0x28) >>> 0, pAiGen)

  const pAiCtrl = m.alloc(0x24) >>> 0
  m.fill(pAiCtrl, 0x24, 0)
  m.setU32((pMonData + 0x2c) >>> 0, pAiCtrl)

  const pMonInteract = m.alloc(4) >>> 0
  m.setU32(pMonInteract, 0)
  m.setU32((pMonData + 0x30) >>> 0, pMonInteract)

  m.setU32((pUnit + 0x10) >>> 0, nMode >>> 0)
  const pOutfit = MONREG_GetOrCreateActOutfit113c(m, (pGame + 0xf0) >>> 0, pRoom, pUnit)
  MONSTER_InitStats113c(m, pGame, pUnit, pRoom, pOutfit)
  AI_InitMonsterAiThinkFn113c(m, pUnit, pGame, pAiGen, 0)

  if (pRoom !== 0) {
    m.setU32((pMonData + 0x58) >>> 0, DUNGEON_GetLevelIdFromRoom113c(m, pRoom) >>> 0)
  } else {
    m.setU32((pMonData + 0x58) >>> 0, 0)
  }

  SKILLS_RefreshPassiveAuraSkills113c(m, pUnit)
  SUNIT_InitUnitAnimData113c(m, pUnit)
  return 1
}

/**
 * Allocates a game `D2UnitStrc` (`UNIT_Alloc113c`), assigns its GUID (`SUNIT_GetNewUnitId113c`),
 * seeds `pUnit->tSeed` (`SUNIT_InitUnitSeed113c` from `pRoom->tSeed` or `pGame->tGameSeed`), initializes
 * type-specific unit data (`MONSTER_InitMonsterUnit113c`, `OBJECTS_InitObjectUnit113c`, etc.), places the unit
 * in `pRoom` (`SUNIT_PlaceServerUnitInRoom113c`), and sets its collision footprint.
 *
 * @va D2Game:0x6FD01D90 (754B)
 */
function operateGoldChestOrPileExact_6FC4F580_113c(
  m: Memory113c,
  pGame: number,
  pObject: number,
  savedMode: number,
  pRoom: number,
  pObjControl: number,
  x: number,
  y: number,
): void {
  if (pObject !== 0 && savedMode !== 0) {
    return
  }
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x20) >>> 0
  try {
    m.setU32(sp, pGame >>> 0)
    m.setU32((sp + 0x04) >>> 0, pObject >>> 0)
    m.setU32((sp + 0x08) >>> 0, pRoom >>> 0)
    m.setU32((sp + 0x0c) >>> 0, pObjControl >>> 0)
    m.setU32((sp + 0x10) >>> 0, 0)
    m.setU32((sp + 0x14) >>> 0, x >>> 0)
    m.setU32((sp + 0x18) >>> 0, y >>> 0)
    OBJECTS_OperateGoldChestOrPile_6FC4F580_113c(m, sp)
  } finally {
    regpopStackPtr = sp
  }
}

export function OBJECTS_InitObjectUnitWithGoldPileFix113c(
  m: Memory113c,
  pUnit: number,
  pGame: number,
  dwUnitId: number,
  pRoom: number,
  x: number,
  y: number,
): void {
  if (pUnit === 0) return
  const nClassId = m.u32((pUnit + 0x04) >>> 0) | 0
  const pInitObjData = m.u32((pUnit + 0x14) >>> 0) >>> 0
  const pObjectsTxt =
    m.u32(pUnit) === 2 && pInitObjData !== 0 && m.u32(pInitObjData) !== 0
      ? (m.u32(pInitObjData) >>> 0)
      : (DATATBLS_GetObjectsTxtRecord113c(m, nClassId) >>> 0)
  if (pObjectsTxt !== 0 && m.u8((pObjectsTxt + 0x1b1) >>> 0) === 28) {
    const savedMode = m.u32((pUnit + 0x10) >>> 0) | 0
    const saved13d = m.u8((pObjectsTxt + 0x13d) >>> 0)
    m.setU8((pObjectsTxt + 0x1b1) >>> 0, 0)
    if (savedMode === 0 && saved13d !== 0) {
      m.setU8((pObjectsTxt + 0x13d) >>> 0, 0)
    }
    try {
      OBJECTS_InitObjectUnit113c(m, pUnit, pGame, dwUnitId, pRoom, x, y)
    } finally {
      m.setU8((pObjectsTxt + 0x1b1) >>> 0, 28)
      if (savedMode === 0 && saved13d !== 0) {
        m.setU8((pObjectsTxt + 0x13d) >>> 0, saved13d)
      }
    }
    const pObjControl = m.u32((pGame + 0x10f0) >>> 0) >>> 0
    operateGoldChestOrPileExact_6FC4F580_113c(
      m,
      pGame,
      pUnit,
      savedMode,
      pRoom,
      pObjControl,
      x,
      y,
    )
    return
  }
  OBJECTS_InitObjectUnit113c(m, pUnit, pGame, dwUnitId, pRoom, x, y)
}

export function SUNIT_AllocUnitData113c(
  m: Memory113c,
  nUnitType: number,
  nClassId: number,
  x: number,
  y: number,
  pGame: number,
  pRoom: number,
  wFlags: number,
  nMode: number,
  dwData: number,
): number {
  hitD2GameVa113c(0x6FD01D90)
  if (pGame === 0) return 0
  // D2Game.dll:0x6FD01DAB..0x6FD01DE5: for UNIT_MONSTER, verify MonStats+0x0F bit 1 (`enabled`)
  if (nUnitType === 1) {
    const cid = nClassId | 0
    if (cid < 0) return 0
    const pSgptSlot = hasLoadedU32_113c(m, D2GAME_IAT_SGPT_DATATABLES_VA_113C)
      ? (m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0)
      : D2COMMON_SGPT_DATATABLES_VA_113C
    const pTables = hasLoadedU32_113c(m, pSgptSlot) ? (m.u32(pSgptSlot) >>> 0) : 0
    if (pTables === 0 || cid >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return 0
    const pMonStatsBase = m.u32((pTables + 0xa78) >>> 0) >>> 0
    const pMonStats = (pMonStatsBase + Math.imul(cid, 0x1a8)) >>> 0
    if (pMonStats === 0) return 0
    const pMasks = hasLoadedU32_113c(m, D2GAME_IAT_GDW_BITMASKS_VA_113C)
      ? (m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0)
      : 0
    const enabledMask = pMasks !== 0 ? m.u8((pMasks + 0x04) >>> 0) : 0x02
    if ((m.u8((pMonStats + 0x0f) >>> 0) & enabledMask) === 0) return 0
  }
  if (nUnitType === 2 && nClassId === 0x2d) {
    nClassId = 0x1a
  }
  const pUnit = UNIT_Alloc113c(m, nUnitType)
  if (pUnit === 0) return 0

  if (nUnitType === 1 && m.u32((pUnit + 0x14) >>> 0) === 0) {
    const pMonData = m.alloc(0x60)
    m.fill(pMonData, 0x60, 0)
    m.setU32((pUnit + 0x14) >>> 0, pMonData)
  }

  m.setU32(pUnit >>> 0, nUnitType >>> 0)
  m.setU32((pUnit + 0x04) >>> 0, nClassId >>> 0)
  m.setU32((pUnit + 0x08) >>> 0, m.u32((pGame + 0x1c) >>> 0))
  m.setU32((pUnit + 0x80) >>> 0, pGame >>> 0)
  let dwFlags2 = m.u32((pUnit + 0xc8) >>> 0) >>> 0
  dwFlags2 =
    m.u32((pGame + 0x70) >>> 0) !== 0
      ? (dwFlags2 | 0x2000000) >>> 0
      : (dwFlags2 & 0xfdffffff) >>> 0
  m.setU32((pUnit + 0xc8) >>> 0, dwFlags2)
  m.setU32((pUnit + 0xc8) >>> 0, (dwFlags2 | 0x4000000) >>> 0)
  m.setU32((pUnit + 0x74) >>> 0, 0)

  let dwUnitId = dwData >>> 0
  if (
    !(nUnitType === 1 && (wFlags & 2) !== 0) &&
    ((nUnitType !== 0 && nUnitType !== 3) || dwUnitId === 0)
  ) {
    dwUnitId = SUNIT_GetNewUnitId113c(m, pGame, nUnitType) >>> 0
  }
  m.setU32((pUnit + 0x0c) >>> 0, dwUnitId)

  if (nUnitType !== 0) {
    SUNIT_InitUnitSeed113c(m, pUnit, (pGame + 0xd0) >>> 0)
  }

  m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x10) >>> 0)
  m.setU32((pUnit + 0xd0) >>> 0, 0x0b)

  // 0x6FD01E4E..0x6FD01E68: unconditionally derive actNo from pRoom (0 when pRoom == 0)
  // and bind `pUnit->nAct (+0x18)` + `pUnit->pAct (+0x1C) = pGame->pAct[actNo]`.
  const nLevelId = pRoom !== 0 && m.u32((pRoom + 0x10) >>> 0) !== 0
    ? DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
    : 0
  const nAct = DRLG_GetActNoFromLevelId113c(m, nLevelId) & 0xff
  m.setU8((pUnit + 0x18) >>> 0, nAct)
  m.setU32((pUnit + 0x1c) >>> 0, m.u32((pGame + 0xbc + nAct * 4) >>> 0))

  switch (nUnitType) {
    case 0:
      m.setU32(
        (pUnit + 0xa8) >>> 0,
        SKILLS_AllocSkillList113c(m, m.u32((pGame + 0x1c) >>> 0)) >>> 0,
      )
      // `D2Game:0x6FD01EED..0x6FD01F05`: allocate `pGame + 0x10F8` bucket head for living players (`nMode != 0x11`).
      if ((nMode | 0) !== 0x11) {
        SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c(m, pGame, pUnit, 0)
      }
      break
    case 1:
      m.setU32((pUnit + 0x10) >>> 0, nMode >>> 0)
      if (MONSTER_InitMonsterUnit113c(m, pUnit, pRoom, pGame, dwUnitId, true) === 0) {
        return 0
      }
      break
    case 2: {
      let pObjData = m.u32((pUnit + 0x14) >>> 0) >>> 0
      if (pObjData === 0) {
        pObjData = m.alloc(0x38) >>> 0
        m.fill(pObjData, 0x38, 0)
        m.setU32((pUnit + 0x14) >>> 0, pObjData)
      }
      m.setU32(pObjData, DATATBLS_GetObjectsTxtRecord113c(m, nClassId) >>> 0)
      m.setU32((pUnit + 0x10) >>> 0, nMode >>> 0)
      UNITS_AllocStaticPath113c(m, pUnit)
      OBJECTS_InitObjectUnitWithGoldPileFix113c(m, pUnit, pGame, dwUnitId, pRoom, x, y)
      break
    }
    case 3:
      break
    case 4: {
      ITEMS_AllocItemData113c(m, m.u32((pGame + 0x1c) >>> 0), pUnit)
      SUNIT_InitExtraItemSeed113c(m, (pGame + 0xd0) >>> 0, pUnit)
      m.setU32((pUnit + 0x10) >>> 0, nMode >>> 0)
      UNITS_AllocStaticPath113c(m, pUnit)
      ITEMS_InitItemUnit_6FC30160_113c(m, pGame, pUnit, dwUnitId)
      break
    }
    case 5:
      UNITS_AllocStaticPath113c(m, pUnit)
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 2) >>> 0)
      m.setU32((pUnit + 0x0c) >>> 0, dwUnitId)
      break
    default:
      return 0
  }

  if (nUnitType !== 2) {
    const dwUnitFlags = m.u32((pUnit + 0xc4) >>> 0) | 2
    m.setU32((pUnit + 0xc4) >>> 0, dwUnitFlags >>> 0)
  }

  if ((wFlags & 1) !== 0) {
    SUNIT_PlaceServerUnitInRoom113c(m, pRoom, y, pUnit, x, pGame, 1)
    if (nUnitType === 0) {
      const mode = m.u32((pUnit + 0x10) >>> 0) | 0
      if (mode === 0x11 || mode === 0) {
        PATH_RemoveUnitCollisionFootprint113c(m, pUnit, 1)
        PATH_SetUnitCollisionPattern113c(m, pUnit, 5)
        PATH_SetCollisionMask113c(m, m.u32((pUnit + 0x2c) >>> 0), 0x8000)
      }
    } else if (nUnitType === 1) {
      if (
        SUNIT_IsDeadOrDying113c(m, pUnit) !== 0 &&
        MONSTATS2_CheckFlagBit113c(m, nClassId, 0x13) === 0
      ) {
        PATH_RemoveUnitCollisionFootprint113c(m, pUnit, 1)
        PATH_SetUnitCollisionPattern113c(m, pUnit, 5)
        PATH_SetCollisionMask113c(m, m.u32((pUnit + 0x2c) >>> 0), 0x8000)
      }
    }
  } else if (pRoom !== 0) {
    SUNIT_PlaceServerUnitInRoom113c(m, pRoom, y, pUnit, x, pGame, 0)
  } else if (nUnitType === 4) {
    SUNIT_InsertServerUnit113c(m, pGame, pUnit)
  }

  return pUnit >>> 0
}

/**
 * Assigns innate class-specific `MonUMod` modifiers (`0x6FC432B0`) by `MonStatsTxt.wBaseId`
 * (`+0x02`), such as Scarab Demon (`0x5B -> 0x14`), Bone Fetish (`0x18 -> 0x0D`), Duriel
 * (`0xD3 -> 0x0B + 0x16`), Suicide Minion (`0x1CD -> 0x21`), and Ancients (`0x21C..0x21E -> 0x16`).
 *
 * @va D2Game:0x6FD0E260 (316B)
 */
export function MONSTER_InitSpecialClassEvents113c(
  m: Memory113c,
  pGame: number,
  pUnit: number,
  _pRoom = 0,
  pSpawnArgs = 0,
): void {
  hitD2GameVa113c(0x6FD0E260)
  if (pUnit === 0 && pSpawnArgs === 0) return

  const game =
    pSpawnArgs !== 0 ? m.u32(pSpawnArgs >>> 0) >>> 0 : pGame >>> 0
  const nClassId =
    pSpawnArgs !== 0
      ? m.u32((pSpawnArgs + 0x0c) >>> 0) | 0
      : m.u32((pUnit + 0x04) >>> 0) | 0

  const pIat = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  const pTables = pIat !== 0 ? m.u32(pIat) >>> 0 : 0
  const nMonStatsCount = pTables !== 0 ? m.u32((pTables + 0xa80) >>> 0) | 0 : 0

  let baseId = nClassId
  if (nClassId >= 0 && (pTables === 0 || nClassId < nMonStatsCount)) {
    const pMonStats = MONSTATS_GetRecordPtr113c(m, nClassId) >>> 0
    if (pMonStats !== 0) {
      baseId = sx16(m.u16((pMonStats + 0x02) >>> 0))
    }
  }
  if (baseId < 0 || (nMonStatsCount > 0 && baseId >= nMonStatsCount)) {
    return
  }

  switch (baseId) {
    case 0x18:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x0d, game, 0)
      break
    case 0x5b:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x14, game, 0)
      break
    case 0x60:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x0a, game, 0)
      break
    case 0xd3:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x0b, game, 0)
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, game, 1)
      break
    case 0x146:
    case 0x147:
    case 0x148:
    case 0x149:
    case 0x14a:
    case 0x162:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x0e, game, 0)
      break
    case 0x154:
    case 0x155:
    case 0x156:
    case 0x157:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x0f, game, 0)
      break
    case 0x1b4:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x22, game, 0)
      break
    case 0x1cd:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x21, game, 0)
      break
    case 0x1f5:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x23, game, 0)
      break
    case 0x21c:
    case 0x21d:
    case 0x21e:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, game, 1)
      break
    default:
      break
  }
}

function attachGameQuestById113c(
  m: Memory113c,
  pGame: number,
  nQuestId: number,
  pUnit: number,
): void {
  if (pGame === 0 || pUnit === 0) return
  const pCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
  if (pCtrl === 0) return
  let pQuest = m.u32(pCtrl) >>> 0
  while (pQuest !== 0) {
    if ((m.u32(pQuest) | 0) === (nQuestId | 0)) {
      QUESTS_AttachQuestToUnit_6FC53F80_113c(m, pQuest, pUnit, pGame)
      return
    }
    pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
  }
}

/**
 * Performs post-spawn quest attachments (`0x6FC53F80`), boss/Uber `MonUMod` assignments (`0x6FC432B0`),
 * Blood Raven aura state `0x76`, Summoner/Compelling Orb flags, and summoned pet item equip (`0x6FD0E6F0`).
 *
 * @va D2Game:0x6FD0E7B0 (1464B)
 */
export function MONSTER_PostSpawnQuestAndSpecialInit113c(
  m: Memory113c,
  pSpawnArgs: number,
  pUnit: number,
): void {
  hitD2GameVa113c(0x6FD0E7B0)
  if (pSpawnArgs === 0) return
  const pGame = m.u32(pSpawnArgs >>> 0) >>> 0
  const nClassId = m.u32((pSpawnArgs + 0x0c) >>> 0) | 0

  const pIat = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  const pTables = pIat !== 0 ? m.u32(pIat) >>> 0 : 0
  const nMonStatsCount = pTables !== 0 ? m.u32((pTables + 0xa80) >>> 0) | 0 : 0

  let baseId = nClassId
  if (nClassId >= 0 && (pTables === 0 || nClassId < nMonStatsCount)) {
    const pMonStats = MONSTATS_GetRecordPtr113c(m, nClassId) >>> 0
    if (pMonStats !== 0) {
      baseId = sx16(m.u16((pMonStats + 0x02) >>> 0))
    }
  }
  if (baseId < 0 || (nMonStatsCount > 0 && baseId >= nMonStatsCount)) {
    return
  }

  switch (baseId) {
    case 0x9c: {
      if (nClassId === 0x2c3) {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x17, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x06, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x1d, pGame, 1)
      } else {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
        attachGameQuestById113c(m, pGame, 0x06, pUnit)
      }
      break
    }
    case 0xaf: {
      if (pUnit !== 0) {
        UNIT_GetPosY113c(m, pUnit)
        UNIT_GetPosX113c(m, pUnit)
      }
      break
    }
    case 0xd3: {
      if (nClassId === 0x2c4) {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x06, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x12, pGame, 1)
      } else {
        attachGameQuestById113c(m, pGame, 0x0d, pUnit)
        attachGameQuestById113c(m, pGame, 0x09, pUnit)
      }
      break
    }
    case 0xe5:
      attachGameQuestById113c(m, pGame, 0x08, pUnit)
      break
    case 0xf2: {
      if (nClassId === 0x2c0) {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x1e, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x11, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x08, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x06, pGame, 1)
      } else {
        attachGameQuestById113c(m, pGame, 0x14, pUnit)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      }
      break
    }
    case 0xf3: {
      if (nClassId === 0x2c1) {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x08, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x06, pGame, 1)
      } else {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
        attachGameQuestById113c(m, pGame, 0x17, pUnit)
      }
      break
    }
    case 0xfa: {
      attachGameQuestById113c(m, pGame, 0x0c, pUnit)
      if (pUnit !== 0) {
        m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x800) >>> 0)
        if ((m.u32(pUnit) | 0) === 1) {
          const pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
          if (pMonData !== 0) {
            m.setU8((pMonData + 0x5c) >>> 0, m.u8((pMonData + 0x5c) >>> 0) | 1)
          }
        }
      }
      break
    }
    case 0x100: {
      if (nClassId === 0x2c2) {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x06, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x12, pGame, 1)
      } else {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
        attachGameQuestById113c(m, pGame, 0x16, pUnit)
      }
      break
    }
    case 0x10b: {
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x0c, pGame, 1)
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      attachGameQuestById113c(m, pGame, 0x02, pUnit)
      if (pUnit !== 0) {
        STATES_ToggleGfxStateFlag113c(m, pUnit, 0x76, 1)
      }
      break
    }
    case 0x11c: {
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x17, pGame, 1)
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      break
    }
    case 0x124:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x1f, pGame, 0)
      break
    case 0x154:
    case 0x155:
    case 0x156:
    case 0x157: {
      if (pUnit !== 0) {
        m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x20000) >>> 0)
      }
      break
    }
    case 0x16e: {
      attachGameQuestById113c(m, pGame, 0x13, pUnit)
      if (pUnit !== 0) {
        m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x20000) >>> 0)
      }
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      break
    }
    case 0x192:
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      break
    case 0x197:
      attachGameQuestById113c(m, pGame, 0x11, pUnit)
      break
    case 0x199:
      attachGameQuestById113c(m, pGame, 0x18, pUnit)
      break
    case 0x1b2:
      attachGameQuestById113c(m, pGame, 0x20, pUnit)
      break
    case 0x20e: {
      attachGameQuestById113c(m, pGame, 0x22, pUnit)
      MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      break
    }
    case 0x21c: {
      if (pUnit !== 0) {
        SKILLS_EquipSummonedPetItems_6FD0E6F0_113c(m as SparseMemory113c, pUnit)
      }
      break
    }
    case 0x220: {
      if (nClassId === 0x2c5) {
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x12, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x08, pGame, 1)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x06, pGame, 1)
      } else {
        attachGameQuestById113c(m, pGame, 0x24, pUnit)
        MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pUnit, 0x16, pGame, 1)
      }
      break
    }
    default:
      break
  }
}

/**
 * Optional opt-in per-memory monster spawn class override hook (default unregistered: zero drift).
 * Return `null` to keep `nClassId`, `-1` to suppress spawning, or `>= 0` to rewrite `nClassId`
 * before `MonStats` / `MonStats2` lookup in `MONSTER_Create113c`.
 */
export type MonsterSpawnClassOverride113c = (
  m: Memory113c,
  pGame: number,
  pRoom: number,
  nClassId: number,
  wFlags: number,
) => number | null

const monsterSpawnClassOverrides113c = new WeakMap<Memory113c, MonsterSpawnClassOverride113c>()

export function registerMonsterSpawnClassOverride113c(
  m: Memory113c,
  override: MonsterSpawnClassOverride113c | null,
): void {
  if (override === null) {
    monsterSpawnClassOverrides113c.delete(m)
  } else {
    monsterSpawnClassOverrides113c.set(m, override)
  }
}

/**
 * Core `D2Game.dll` monster factory (`0x6FD0EF10`): searches concentric square perimeters (`r = 0` or `3, 6, ... 3 * nMaxRadius`)
 * seeded from `pRoom->tSeed` (`+0x6C`) for a collision-free subtile, returns `1` immediately when `wFlags & 1` (probe-only),
 * or allocates and initializes the `D2UnitStrc` via `SUNIT_AllocUnitData113c`, increments `MONREG` count, sets alignment,
 * and spawns party minions (`MONSTER_SpawnPartyMinions113c`).
 *
 * @va D2Game:0x6FD0EF10 (1323B)
 */
export function MONSTER_Create113c(
  m: Memory113c,
  pSpawnArgs: number,
  hooks?: RegpopSpawnHooks113c,
): number {
  hitD2GameVa113c(0x6FD0EF10)
  let nClassId = m.u32((pSpawnArgs + 0x0c) >>> 0) | 0
  const spawnOverride = monsterSpawnClassOverrides113c.get(m)
  if (spawnOverride !== undefined) {
    const pGameArg = m.u32(pSpawnArgs >>> 0) >>> 0
    const pRoomArg = m.u32((pSpawnArgs + 0x04) >>> 0) >>> 0
    const wFlagsArg = m.u16((pSpawnArgs + 0x24) >>> 0)
    const replaced = spawnOverride(m, pGameArg, pRoomArg, nClassId, wFlagsArg)
    if (replaced !== null) {
      if (replaced < 0) return 0
      nClassId = replaced | 0
      m.setU32((pSpawnArgs + 0x0c) >>> 0, nClassId >>> 0)
    }
  }
  if (nClassId < 0) return 0
  if (!hasLoadedU32_113c(m, D2GAME_IAT_SGPT_DATATABLES_VA_113C)) return 0
  const ppTables = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  if (ppTables === 0 || !hasLoadedU32_113c(m, ppTables)) return 0
  const pTables = m.u32(ppTables) >>> 0
  if (pTables === 0) return 0
  if (nClassId >= (m.u32((pTables + 0xa80) >>> 0) | 0)) return 0
  const pMonStats = (m.u32((pTables + 0xa78) >>> 0) + Math.imul(nClassId, 0x1a8)) >>> 0
  if (pMonStats === 0) return 0
  const pMonStats2 = MONSTATS2_GetRecordPtr113c(m, nClassId)
  if (pMonStats2 === 0) return 0

  const bCollisionType = m.u8((pMonStats2 + 0x0a) >>> 0)
  let collMask = 0x3c01
  if (bCollisionType === 1) collMask = 0x01c0
  else if (bCollisionType === 2) collMask = 0x3f11
  else if (bCollisionType === 3) collMask = 0

  let pRoom = m.u32((pSpawnArgs + 0x04) >>> 0)
  if (pRoom === 0) return 0
  const pCoordNode = m.u32((pSpawnArgs + 0x08) >>> 0)
  const sp = regpopStackPtr
  regpopStackPtr = (sp + 0x50) >>> 0
  try {
    let minX = 0
    let minY = 0
    let maxX = 0
    let maxY = 0
    let nNodeIdx = 0
    let bHasNode = 0

    if (pCoordNode === 0) {
      DUNGEON_GetRoomCoordinates113c(m, pRoom, sp)
      minX = m.u32(sp) | 0
      minY = m.u32((sp + 0x04) >>> 0) | 0
      maxX = (minX + (m.u32((sp + 0x08) >>> 0) | 0)) | 0
      maxY = (minY + (m.u32((sp + 0x0c) >>> 0) | 0)) | 0
    } else {
      m.setU32(sp, m.u32((pCoordNode + 0x10) >>> 0))
      m.setU32((sp + 0x04) >>> 0, m.u32((pCoordNode + 0x14) >>> 0))
      m.setU32((sp + 0x08) >>> 0, m.u32((pCoordNode + 0x18) >>> 0))
      m.setU32((sp + 0x0c) >>> 0, m.u32((pCoordNode + 0x1c) >>> 0))
      DUNGEON_GameTileToSubtileCoords113c(m, sp, (sp + 0x04) >>> 0)
      DUNGEON_GameTileToSubtileCoords113c(m, (sp + 0x08) >>> 0, (sp + 0x0c) >>> 0)
      minX = m.u32(sp) | 0
      minY = m.u32((sp + 0x04) >>> 0) | 0
      maxX = m.u32((sp + 0x08) >>> 0) | 0
      maxY = m.u32((sp + 0x0c) >>> 0) | 0
      nNodeIdx = m.u32((pCoordNode + 0x28) >>> 0) | 0
      bHasNode = 1
    }

    const nMaxRadius = m.u32((pSpawnArgs + 0x20) >>> 0) | 0
    const rStart = nMaxRadius < 0 ? 0 : 3
    const rMax = nMaxRadius < 0 ? 0 : Math.imul(nMaxRadius, 3) | 0

    let outX = 0
    let outY = 0
    const wFlags = m.u16((pSpawnArgs + 0x24) >>> 0)

    if (
      bCollisionType === 1 &&
      (nClassId < 0x102 || nClassId > 0x107) &&
      nClassId !== 0x99
    ) {
      const pOutX = (sp + 0x20) >>> 0
      const pOutY = (sp + 0x24) >>> 0
      m.setU32(pOutX, 0)
      m.setU32(pOutY, 0)
      if (MONSTER_FindValidFloorSpawnCoords113c(m, pRoom, pOutX, pOutY) !== 0) {
        outX = m.u32(pOutX) | 0
        outY = m.u32(pOutY) | 0
        pRoom = ROOM_FindRoomContainingSubtile113c(m, pRoom, outX, outY)
      }
    } else if (rStart <= rMax) {
      const originX = m.u32((pSpawnArgs + 0x18) >>> 0) | 0
      const originY = m.u32((pSpawnArgs + 0x1c) >>> 0) | 0
      const pRoomSeed = (pRoom + 0x6c) >>> 0
      const sizeX = sx8(m.u8((pMonStats2 + 0x08) >>> 0))

      for (let r = rStart; r <= rMax; r = (r + 3) | 0) {
        let offX = 0
        let offY = 0
        let stepX = 0
        let stepY = 0

        const rollAxis = stepSeed64Inline(m, pRoomSeed)
        if ((rollAxis & 1) !== 0) {
          offX = r
          offY = SEED_RollLimitedFast113c(m, pRoomSeed, r)
          stepX = 0
          stepY = 1
        } else {
          offX = SEED_RollLimitedFast113c(m, pRoomSeed, r)
          offY = r
          stepX = 1
          stepY = 0
        }

        if ((stepSeed64Inline(m, pRoomSeed) & 1) !== 0) {
          offX = -offX | 0
        }
        if ((stepSeed64Inline(m, pRoomSeed) & 1) !== 0) {
          offY = -offY | 0
        }

        let curX = (originX + offX) | 0
        let curY = (originY + offY) | 0
        const leftX = (originX - r) | 0
        const topY = (originY - r) | 0
        const rightX = (leftX + r * 2) | 0
        const botY = (topY + r * 2) | 0
        const nSteps = r === 0 ? 1 : (r * 8) | 0

        for (let step = 0; step < nSteps; step++) {
          if (curX === leftX && curY === topY) {
            stepX = 1
            stepY = 0
          }
          if (curX === rightX) {
            if (curY === topY) {
              stepX = 0
              stepY = 1
            }
            if (curY === botY) {
              stepX = -1
              stepY = 0
            }
          }
          if (curX === leftX) {
            if (curY === botY) {
              stepX = 0
              stepY = -1
            }
            if (curY === topY && curX === rightX && curY === botY) {
              stepX = 0
              stepY = 0
            }
          }

          curY = (curY + stepY) | 0
          curX = (curX + stepX) | 0

          if (curX >= minX && curX < maxX && curY >= minY && curY < maxY) {
            if (
              bHasNode === 0 ||
              (DUNGEON_GetRoomCoordListIndexAtSubtile113c(m, pRoom, curX, curY) | 0) === nNodeIdx
            ) {
              if (MONSTER_CheckSpawnTileFree113c(m, pRoom, nClassId, curY, curX, 1) !== 0) {
                if (
                  (COLLISION_CheckMaskWithPattern1_113c(
                    m,
                    pRoom,
                    curX,
                    curY,
                    sizeX,
                    collMask,
                  ) &
                    0xffff) ===
                    0 ||
                  (wFlags & 0x80) !== 0
                ) {
                  outX = curX
                  outY = curY
                  break
                }
              }
            }
          }
        }
        if (outX !== 0 && outY !== 0) break
      }
    }

    if (outX === 0 || outY === 0 || pRoom === 0) return 0
    if ((wFlags & 1) !== 0) return 1

    const pGame = m.u32(pSpawnArgs) >>> 0
    const allocFlags = (wFlags & 0x20) !== 0 ? 3 : 1
    const nMode = m.u32((pSpawnArgs + 0x10) >>> 0) | 0
    const dwData = m.u32((pSpawnArgs + 0x14) >>> 0)
    const pUnit = SUNIT_AllocUnitData113c(
      m,
      1,
      nClassId,
      outX,
      outY,
      pGame,
      pRoom,
      allocFlags,
      nMode,
      dwData,
    )
    if (pUnit === 0) return 0

    const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C)
    const bSkipCount =
      (wFlags & 0x08) !== 0 ||
      (m.u8((pMonStats + 0x0e) >>> 0) & m.u8((pMasks + 0x08) >>> 0)) !== 0
        ? 1
        : 0
    MONREG_IncrementSpawnCount113c(m, pUnit, bSkipCount, (pGame + 0xf0) >>> 0, pRoom)
    if (pCoordNode !== 0) {
      MONSTER_SetSpawnRoomCoordNode113c(m, pUnit, pCoordNode)
    } else {
      const pList = DUNGEON_GetRoomCoordListFromSubtile113c(m, pRoom, outX, outY)
      MONSTER_SetSpawnRoomCoordNode113c(m, pUnit, pList)
    }

    const bAlign = m.u8((pMonStats + 0x4c) >>> 0)
    if (bAlign === 1) {
      SUNIT_SetMonsterAlignmentState113c(m, pUnit, 2, 1)
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x20000) >>> 0)
    } else if (bAlign === 2) {
      SUNIT_SetMonsterAlignmentState113c(m, pUnit, 1, 1)
    } else {
      SUNIT_SetMonsterAlignmentState113c(m, pUnit, 0, 1)
    }

    if ((wFlags & 2) === 0) {
      MONSTER_InitSpecialClassEvents113c(m, pGame, pUnit, pRoom, pSpawnArgs)
    }
    MONSTER_PostSpawnQuestAndSpecialInit113c(m, pSpawnArgs, pUnit)
    if ((wFlags & 0x40) === 0) {
      MONSTER_SpawnPartyMinions113c(m, pSpawnArgs, pUnit, hooks)
    }

    return pUnit >>> 0
  } finally {
    regpopStackPtr = sp
  }
}

export { sx8 as regpopSx8_113c }
