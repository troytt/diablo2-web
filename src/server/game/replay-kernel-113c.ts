/**
 * Diablo II v1.13c Pure Kernel Vertical Slice:
 * - `D2ActiveRoomStrc` death ring (`D2Common.#10873` `0x6FD8AFD0`)
 * - `D2DynamicPathStrc` (`0x200` bytes) memory-native `D2Common.dll` path ordinals (`../common/path.ts`)
 * - `MONSTER_SavePrevMode` (`0x6FC95260`), `MONSTER_StartMove` (`0x6FC94F90`), `MONSTER_UpdateVelocityAndRate` (`0x6FC94CE0`)
 * - `MONSTER_StartMode` (`0x6FC95E10`), `MONSTER_StepPath` (`0x6FD01930`), `MONSTER_StepWalk` (`0x6FC97010`), `MONSTER_StepRun` (`0x6FC96FE0`)
 * - `MONSTER_EndToAiOrNeutral` (`0x6FC96BF0`), `MONSTER_StartDeath` (`0x6FC96270`), `MONSTER_EndDeath` (`0x6FC96040`)
 * - `AI_RunMonsterAI` (`0x6FCBD3B0` -> `0x6FCBD160` -> `0x6FD13220`), `AiFallen` (`0x6FCA3130`), `AiZombie` (`0x6FCA38B0`)
 * - `AI_ApproachTarget` (`0x6FD12540`), `AI_FleeFrom` (`0x6FD12D80`), `AI_IdleWander` (`0x6FD11B10`), `AI_Stall` (`0x6FD122C0`)
 * - `SUNITDMG_CheckToHit` (`0x6FCFDE90`), `SUNITDMG_RollDamageValues` (`0x6FCFD450`), `SUNITDMG_ExecuteEvents` (`0x6FCFE0C0`),
 *   `SUNITDMG_CalculateExperienceGain` (`0x6FCFC030`), `ITEMS_RollMonsterTreasureClass` (`0x6FC51000`)
 * - `PLAYER_DrainRunStamina` (`0x6FC97BB0`), `PLAYER_Event3_RegenTick` (`0x6FC99B10`: `0x6FC97CB0` / `0x6FC97A50` / `0x6FC97950`),
 *   `PLAYER_Event11_PeriodicTick` (`0x6FC99A60`), and `AnimData.d2` player `0x06` melee timing.
 *
 * Zero legacy server imports: runs purely against `SparseMemory113c` + `D2TimerStrc` (`0x6FCAF070`).
 */
import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { getFrameDotObserver113c } from './frame-observers-113c.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2AiCmdStrc,
  D2AiCmdStrc_SIZE,
  D2AiControlStrc,
  D2AiGeneralStrc,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2DrlgLevelStrc,
  D2DrlgLevelStrc_SIZE,
  D2DynamicPathStrc,
  D2EventStrc,
  D2GameStrc,
  D2GameStrc_SIZE,
  D2MonsterDataStrc,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2StatListExStrc,
  D2StatListExStrc_SIZE,
  D2StatListStrc,
  D2TimerStrc,
  D2UnitStrc,
} from '../mem/layout.generated.ts'
import { seedNext, seedRoll, type D2SeedStrc } from '../prng.ts'
import { ANIMSEQ_GetEventAtFrame113c } from '../common/composit.ts'
import { mulDiv113c } from '../common/int-math.ts'
import {
  SKILLS_AddSkillToUnit113c,
  SKILLS_EvalCalcByOffset113c,
  SKILLS_EvaluateSkillLevel113c,
  SKILLS_GetCharges113c,
  SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c,
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
  SKILLS_GetSkillSlotIndex113c,
  SKILLS_SetCharges113c,
  SKILLS_SetRightSkill113c,
  SKILLS_SetSkillLevelOnUnit113c,
} from '../common/skills.ts'
import {
  DATATBLS_GetItemsTxtRecordMemPort113c,
  DUNGEON_CheckRoomIsTownMemPort113c,
  INVENTORY_GetActiveWeaponMemPort113c,
  INVENTORY_GetItemFromBodyLocMemPort113c,
  INVENTORY_GetWeaponByHandSlotMemPort113c,
  ITEMS_CheckItemTypeIdMemPort113c,
  SKILLS_GetUsedSkillMemPort113c,
  SKILLS_SetUsedSkillMemPort113c,
  STATLIST_AddUnitStatMemPort113c,
  STATLIST_ExpireStateListsOnModeChangeMemPort113c,
  STATLIST_GetStatListFromUnitAndStateMemPort113c,
} from '../common/k0-d2common-memports.ts'
import { UNITS_GetLeftSkill113c } from '../common/quest-record.ts'
import { MONSTERS_GetHirelingTypeId113c } from '../common/missile.ts'
import {
  MISSILE_DefaultSrvHitFlagsK3_113c,
  MISSMODE_SrvDmg07_WarcryShockWaveK3_113c,
  MISSMODE_SrvHit18_ShoutBattleOrdersCommandK3_113c,
  PLAYER_BindLeftSkillAsUsedK3_113c,
  PLAYER_CanStartModeAndSkillK3_113c,
  PLAYER_Event0C_ExpireTimedStatsWithSyncK3_113c,
  PLAYER_TryStartDodgeOrAvoidModeK3_113c,
  PLAYER_ValidatePacket0CLocationCastK3_113c,
  SKILLS_SrvDo068_BasicShoutK3_113c,
} from './k3-p52-handlers-113c.ts'
import {
  applyHireableModeVelocityOverrideK3_113c,
  awardMonsterKillExperienceWithMercK3_113c,
  hydrateMercHireableSnapshotStateK3_113c,
  recordPlayerWalkBreadcrumbK3_113c,
  runHireableAiThinkK3_113c,
  stepMonsterAttackOrSkillActionK3_113c,
} from './k3-merc-hireable-replay-113c.ts'
import { hasLoadedByte113c, hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import {
  D2COMMON_SGPT_DATATABLES_VA_113C,
  D2CommonAssertError,
  DATATBLS_GetMonStatsTxtRecordInline113c,
} from '../common/inline-helpers.ts'
import {
  DATATBLS_CalculateMonsterStatsByLevel113c,
  STATLIST_ExpireStateListsOnModeChange113c,
  STATLIST_FreeModStats113c,
  STATLIST_FreeStatListIfNonExtended113c,
  STATLIST_GetMaxLifeFromUnit113c,
  STATLIST_GetMaxManaFromUnit113c,
  STATLIST_GetMaxStaminaFromUnit113c,
  STATLIST_GetStatListFromUnitAndFlag113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitLifePercent113c,
  STATLIST_GetUnitStat113c,
  STATLIST_RemoveStatListFromUnit113c,
  STATLIST_SetUnitStat113c,
  STATLIST_UnlinkSubList113c,
  STATLIST_UnlinkUnitStatList113c,
  STATES_CheckState113c,
  STATES_ToggleState113c,
  registerStatListFindSubListHook113c,
  registerStatListRemoveProcHook113c,
} from '../common/statlist.ts'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetItemNodePositionOther113c,
  INVENTORY_GetNextItem113c,
  INVENTORY_UnitIsItem113c,
  INVENTORY_UpdateWeaponGuidOnRemoval113c,
  registerInventoryCheckNotBrokenHook113c,
} from '../common/inventory.ts'
import {
  ITEMMODS_ApplyItemProperty113c,
  ITEMS_CanUseCharmInInventory113c,
  ITEMS_GetInvPage113c,
  ITEMS_GetItemFormat113c,
  ITEMS_GetSetItemsTxtRecordFromItem113c,
} from '../common/items.ts'
import {
  DATATBLS_GetObjectsTxtRecord113c,
  UNIT_GetAlignment113c,
  UNIT_ITEM,
  UNIT_MONSTER,
  UNIT_PLAYER,
  UNITROOM_ClearUpdateQueue113c,
  UNITROOM_RefreshUnit113c,
  UNITS_AdvanceAnimFrame113c,
  UNITS_CanUnitMeleeAttackTarget113c,
  UNITS_ClearGfxStateFlags113c,
  UNITS_GetAnimStartFrame113c,
  UNITS_GetDistanceToOtherUnit113c,
  UNITS_GetPathRoomRefreshFlag113c,
  UNITS_GetRoom113c,
  UNITS_GetSeed113c,
  UNITS_HasAnimFinished113c,
  UNITS_HasAnyGfxStateFlag113c,
  UNITS_IsUnitMovingBool113c,
  UNITS_SetSeed113c,
  UNITS_SetSeqFrameFromLowByte113c,
  UNITS_SetUnitAnimMode113c,
  UNITS_UpdateAnimFrame113c,
  registerUnitCanDualWieldHook113c,
} from '../common/unit.ts'
import { UNITS_SetTargetUnitForDynamicUnit113c } from '../common/waypoint.ts'
import {
  PATH_Compute113c,
  PATH_ComputeDirection113c,
  PATH_ForceDirection113c,
  PATH_GetLastPointX113c,
  PATH_GetLastPointY113c,
  PATH_GetMaxDistance113c,
  PATH_GetPosX113c,
  PATH_GetPosY113c,
  PATH_GetType113c,
  PATH_MarkUnitDeadCollision113c,
  setSkipDeadCollisionUnit113c,
  PATH_SetDistance113c,
  PATH_SetNewDistance113c,
  PATH_SetStepDistance113c,
  PATH_SetStepNum113c,
  PATH_SetTargetPos113c,
  PATH_SetTargetUnit113c,
  PATH_SetType113c,
  PATH_SetVelocity113c,
  PATH_Step113c,
} from '../common/path.ts'
import {
  EVENT_AllocChunk113c,
  EVENT_DeleteEventByArg14_113c,
  EVENT_DeleteEventByType113c,
  EVENT_FreeNode113c,
  EVENT_GetNextEventFrame113c,
  EVENT_InitTimerQueue113c,
  EVENT_SetEventFull113c,
  EVENT_UpdateTimers113c,
  registerMonsterCorpseNoDrawKillHook113c,
} from './timer-wheel.ts'
import {
  MON_EVENT_AI_THINK,
  MON_EVENT_MODE_END,
  MON_EVENT_MODE_STEP,
  MON_EVENT_STAT_REGEN,
  MONSTER_ClearModeEvents113c,
  MONSTER_ClearStepEvents113c,
  MONSTER_DispatchEvent113c,
  MONSTER_GetModeEntry113c,
  MONSTER_INLINE_AI_ON_END_TABLE_113C,
  MONSTER_IsContinuousMode113c,
  MONSTER_RegisterContinuousModeEvent113c,
  SUNIT_IsDeadOrDying113c,
  UNITS_ChangeAnimMode113c,
  getBattleNetPrimeEvilAiHook113c,
  registerMonsterAiThinkVaHandler113c,
} from './monster-events.ts'
import {
  bindK2KernelGlobals113c,
  evaluateTcdropVector113c,
} from './k2-d2tv-evaluators-113c.ts'
import {
  AITHINK_CanPlayerSwitchToMode113c,
  D2NET_SendUnitMovePacket0x10BytesToClient113c,
  D2NET_SendUnitPosSync0x15ToClient113c,
  PLAYER_FinishModeAndResetToNeutral113c,
  PLAYER_SetNeutralOrTownNeutralMode113c,
  PLAYER_SetPathTargetCoordsAndWalk113c,
  PLAYER_StartWalkOrRunMode113c,
  PLAYER_StepAnimationModeTick113c,
  QUESTS_StepQuestTimers113c,
  SPLAYER_BroadcastUnitMovementToClient113c,
  SUNIT_UpdateUnitPositionAndRoom113c,
  flushDeferredSliceQuestTimers113c,
  registerUnitEnterClientRoomSyncHook113c,
} from './town-runtime-gap-113c.ts'
import {
  C2S_Packet01_WalkToLocation113c,
  C2S_Packet02_WalkToUnit113c,
  C2S_Packet03_RunToLocation113c,
  C2S_Packet04_RunToUnit113c,
  C2S_Packet05_LeftSkillOnLocation113c,
  C2S_Packet06_LeftSkillOnUnit113c,
  C2S_Packet07_ShiftLeftSkillOnUnit113c,
  C2S_Packet08_RepeatLeftSkillOnLocation113c,
  C2S_Packet09_RepeatLeftSkillOnUnit113c,
  C2S_Packet0A_RepeatShiftLeftSkillOnUnit113c,
  C2S_Packet0B_Noop1Byte113c,
  C2S_Packet3C_SelectSkill113c,
  C2S_Packet5F_UpdatePlayerPos113c,
  PLAYER_StartModeOnUnit113c,
  type C2SPacketCallees113c,
} from './c2s-packet-113c.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_HASH_OFFSET_BY_TYPE_113C,
  SUNIT_InsertServerUnit113c,
} from './game-strc.ts'
import {
  DUNGEON_AllocAct113c,
  DUNGEON_AreAllAdjacentRoomsActive113c,
  DUNGEON_CanFreeActiveRoom113c,
  DUNGEON_CountNonPresetRoomsInLevel113c,
  DUNGEON_FreeActiveRoom113c,
  DUNGEON_FreeRoomPortalList113c,
  DUNGEON_GetLevelIdFromRoom113c,
  DUNGEON_GetRoomCoordinates113c,
  DUNGEON_GetRoomExFromRoom113c,
  DUNGEON_SyncActiveRoomStatusChange113c,
  DUNGEON_UpdateInactiveLevels113c,
  DUNGEON_UpdateRoomIdleCounter113c,
} from '../common/dungeon.ts'
import {
  DRLG_GetActNoFromLevelId113c,
  DRLG_GetLevelDefField94_113c,
} from '../common/drlg/drlg.ts'
import {
  DRLGROOM_EnsureRoomAndGetRoom1_113c,
} from '../common/drlg/drlg-room.ts'
import {
  DATATBLS_GetObjGroupTxtRecord113c,
  DATATBLS_GetObjGroupTxtRecordCount113c,
} from '../tables/datatbls-113c.ts'
import {
  CLIENTS_SetPlayerCurrentRoom113c,
  DUNGEON_IsTownLevelId113c,
  GAME_DeactivateUnusedRoomsTick113c,
  GAME_UpdateActRooms113c,
  ROOM_RefreshUnitsAndLoadSaved113c,
  type ActRoomsCallees113c,
} from './act-rooms-113c.ts'
import {
  ROOM_SpawnMonsterPreset113c,
  type RoomPresetCallees113c,
} from './room-presets-113c.ts'
import {
  OBJECTS_CheckLevelObjectHook113c,
  OBJECTS_InitObjectUnit113c,
  type ObjectSpawnCallees113c,
  type ObjectsPopulateCallees113c,
} from './objects-populate-113c.ts'
import {
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  hydrateD2GameAiDispatchTables113c,
  initD2GameGlobalsInMem113c,
  MONSTATS_GetRecordPtr113c,
  MONSTATS2_CheckFlagBit113c,
  MONSTATS2_GetRecordPtr113c,
  MONSTER_SpawnAtCoords113c,
  PLAYER_GetParam158_113c,
  PLAYER_GetParam15C_113c,
  REGPOP_CanPopulateRoom113c,
  SKILLS_GetRecordPtrFast113c,
  SUNIT_AllocUnitData113c,
  SUNIT_DeactivateUnitStatesAndEvents113c,
  SUNIT_InitUnitAnimData113c,
  SUNIT_IsUnitInActiveClientRoom113c,
  SUNIT_PlaceServerUnitInRoom113c,
  SUNIT_ValidatePathTargetUnit113c,
  UNIT_GetPosX113c,
  UNIT_GetPosY113c,
  type RegpopSpawnHooks113c,
} from './regpop-spawn-113c.ts'
import {
  AI_FallenShaman113c,
  AI_LookupDispatchTableRow113c,
  AI_Skeleton113c,
  AIGENERAL_GetPackLeaderUnit113c,
  AIGENERAL_InitBossGroup113c,
  AIGENERAL_LinkMinionToLeader113c,
  MONSTER_StartAttackOrCast113c,
  SUNITDMG_FreeAttackerCombatList113c,
} from './ai-fallen-113c.ts'
import {
  NPCS_OnPlayerLevelChange113c,
  PARTY_SendPartyPetsToClient113c,
  PLRINTRO_SendAllPlayerPetsToClient113c,
  QUESTS_NotifyLevelChange113c,
} from './a1c-post150-f150-f276-113c.ts'
import {
  ARENA_GetPlayerArenaFlags113c,
  ARENA_ProcessKillScoreUpdate113c,
  C2S_BroadcastPlayerSkillOrAttackAction113c,
  QUESTS_OnMonsterKill113c,
  S2C_SendPacket0D_UnitStop113c,
  S2C_SendPacket0E_UnitCorpseState113c,
  S2C_SendPacket0F_UnitWalkToTarget113c,
  S2C_SendPacket9C_ItemActionWorld113c,
  SKILLS_CheckSkillManaAndCharges113c,
  SKILLS_DoUsedSkillAction113c,
  SKILLS_StartUsedSkill113c,
  SUNIT_AreUnitsHostileOrUnaligned113c,
  SUNIT_DispatchItemEventCallbacks113c,
  UNITROOM_BroadcastGroundItemIfUpdated113c,
  UNITROOM_IsClientInUnitRoom113c,
  UNITROOM_SendDroppedGroundItemToClient113c,
  type SkillsSrvStDispatcherFn113c,
} from './a1c-post150-f786-f1040-113c.ts'
import {
  CLIENTS_GetPlayerUnit113c,
  CLIENTS_UpdatePlayerRoom113c,
  GAME_ClearAllActRoomUpdateLists113c,
  OBJECTS_SpawnDensityWithSecondaryTorch113c,
  SUNIT_FreeUnit113c,
  destroyUnitInventoryNodesIfAny113c,
  flushPendingEndOfFrameFlag1Items113c,
  registerSecondaryTargetSpotObjectHook113c,
} from './replay-final11-113c.ts'
import {
  D2GAME_FP_REMOVE_TIMED_STATE_VA_113C,
  MISSILES_GetTxtRecordFast113c,
  MISSILE_ClearStateGfxRemoveProc113c,
  MISSILE_DestroyDataAndEvents113c,
  MISSILE_DispatchFrameTick113c,
  MONSTER_Event03_RegenAndPoisonTick113c,
  MONSTER_Event12_ExpireTimedStats113c,
  MONSTER_ExpireDeathStateSubLists113c,
  MONSTER_QueuePacket0xAB_LifeNotify113c,
  MONSTER_SendPacket0x0C_LifeSync113c,
  PLAYER_StartCastSkillAtCoords113c,
  SKILLS_AssignHandSkillAndSyncAura113c,
  SKILLS_SrvDo_NovaRing113c,
  STATES_OnTimedStateRemoved113c,
  type K2GapMeleeDotHooks113c,
} from './k2-gap-melee-dot-113c.ts'
import {
  ITEMS_DeactivateEquippedItemStats113c,
  ITEMS_GetScrollOrTomeSkillId113c,
  NET_SendUnitTargetedSkillAction113c,
  SKILLS_Event08_AuraPulseTick113c,
  setItemdefGapMonsterKillHook113c,
} from './k2-gap-itemdef-113c.ts'
import {
  D2GAME_ARENA_ClearPlayerArenaFlags113c,
  D2GAME_INVENTORY_DestroyUnitInventoryItems113c,
  D2GAME_ITEMSTAT_OnStatChangedCallback113c,
  D2GAME_ITEMS_RestoreUnitSkillsFromSnapshot113c,
  D2GAME_ITEMS_SnapshotUnitStatsAndSkills113c,
  D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats113c,
} from './boot-init-gap-b-113c.ts'
import {
  MONSTER_Event7_MonUModEvent2_113c,
  SUNIT_FindItemEventNode113c,
} from './k2-items-tc-w1-113c.ts'
import {
  SKILLS_SpawnBlazeTrailMissileOnStep_6FC639A0_113c,
  SKILLS_SrvDo_DruidChargeUpHit_6FC66000_113c,
} from './k2-w3b4-113c.ts'
import {
  MONSTER_EventHoverMsgTimeout_6FC96570_113c,
  MONSTER_ModeChangeKnockback_6FC95160_113c,
  MONSTER_StartGetHitOrScheduleAi_6FC965E0_113c,
  MONSTER_StartMode8CastA_6FC96A50_113c,
  MONSTER_StartMode8CastB_6FC96B20_113c,
  MONSTER_StepSkillCastAnim_6FC96F20_113c,
  OBJ_OnStaminaShrineStateRemoved_6FC8A900_113c,
} from './k2-w3b7-113c.ts'
import { OBJECTS_TrySpawnTargetSpotObject67_6FC50E50_113c } from './k2-w3b2-113c.ts'
import { registerQuestDefaultSeqFilterHook113c } from './k2-w3b5-113c.ts'
import { QUESTS_DefaultSequenceFilter_6FC7AFB0_113c } from './k2-w8b1-113c.ts'
import {
  AI_ThinkBurrowerSpawner_6FCA77B0_113c,
  AI_ThinkChargerRunOrAttack_6FCA2EC0_113c,
  AI_ThinkDualAttackMelee_6FCA3AC0_113c,
  AI_ThinkMeleeBasic_6FCA1F50_113c,
  AI_ThinkMonsterSpawnerNest_6FCA7A60_113c,
  AI_ThinkPackFollowerMelee_6FCA4800_113c,
  AI_ThinkSimpleMeleeVariantA_6FCA2430_113c,
  AI_ThinkSimpleMeleeVariantB_6FCA2570_113c,
  MONSTER_TickPathStepAndAnim_6FC96A10_113c,
  NET_SendPacketA3_AuraTargetSkill_6FCABA90_113c,
} from './k2-w4b4-113c.ts'
import {
  AI_AttackWestOffsetThenDie_6FCC4B90_113c,
  AI_TickAmbientMode8OrStall30_6FCC58D0_113c,
  AI_TickAncientStatueRevertCheck_6FCC4F40_113c,
  AI_TickEmergeQuadrantAttackAndSubmerge_6FCC5580_113c,
  AI_TickSummonedFollowTeleportSkill292_6FCC5350_113c,
  AI_TickSummonedTimedAttacker_6FCC4D10_113c,
  AI_TickTimedSkillCasterOrExpire_6FCC57E0_113c,
  SKILLS_ApplyMeleeHitAuraStatesAndExecuteEvents_6FCC3220_113c,
  SKILLS_ApplySkillDelayState121OnPlayer_6FCBFF70_113c,
  SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c,
} from './k2-w4b6-113c.ts'
import {
  AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c,
  AI_Thinker_PutridDefiler_6FC38730_113c,
  PLAYER_SendInventoryItemsSyncPackets_6FC57C90_113c,
  SKILLS_SrvSt32_EnsureWeaponOrQuiverOrStartCast_6FC6C840_113c,
} from './k2-w5b1-113c.ts'
import { AI_ScheduleAiThinkTimer_6FD120C0_113c } from './k2-w2b8-113c.ts'
import {
  NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c,
  NET_SendPacket57MonsterUniqueEnchants_6FD13410_113c,
} from './k2-w5b10-113c.ts'
import { COLLISION_CheckMaskWithPattern2_113c } from '../common/collision.ts'
import {
  ensureK3SkillsSrvStRegistered113c,
  MISSILE_BuildK3Hooks113c,
  PLAYER_HandleC2SRightSkillK3_113c,
  PLAYER_IsNonMeleeSequenceSkillK3_113c,
  PLAYER_StartCastSkillOnUnitK3_113c,
  PLAYER_StepSkillKeyframeK3_113c,
  SKILLS_DoUsedSkillActionK3_113c,
} from './k3-p52-sorc-handlers-113c.ts'
import {
  dispatchAttackerMeleeHitItemEventsK3_113c,
  dispatchItemTimerEventK3_113c,
  resolveKillerPlayerForMonsterDeathK3_113c,
  runNecroPetAiK3_113c,
  syncVirtualTickCountK3_113c,
} from './k3-summon-curse-replay-113c.ts'
import {
  bindRoomCollisionGrid113c,
  ensureObjectsTxtTable113c,
  getMonStatsTxtPtrPure113c,
  getMonsterModeBaseAnimSpeed256Pure113c,
  getMonsterModeFlagsPure113c,
  getObjectTxtPtrPure113c,
  calculateKillExperienceGainPure113c,
  computeFrwDiminishingPure113c,
  computeRawPlayerAnimSpeedPure113c,
  ensureD2CommonPathGlobals113c,
  getCharAnimClipPure113c,
  getCharStatsPure113c,
  getItemTypeClosurePure113c,
  getItemsTxtRecordPure113c,
  getMonLvlXpRow113c,
  getMonStatsRowByClassId113c,
  playerAnimStartFramePure113c,
  type CharStatsPure113c,
  type MonStatsRow113c,
  type PureCharAnimClip113c,
  type PureItemTypeClosure113c,
} from './tables-bootstrap-113c.ts'
import {
  ITEMS_ExpireGroundItemsInAct_6FC2FB70_113c,
  ITEMS_InitCreatedItemStats_6FC31070_113c,
  MONSTER_DropDeathItems_6FC95900_113c,
  OBJECTS_FindFreeDropCoordsAndSpawnItem_6FC51000_113c,
  SUNIT_ClearItemPerTickCommandFlags_6FD00986_113c,
  isSgptDataTablesLoaded113c,
} from './k2-real-itemdrop-113c.ts'
import { OBJECTS_SpawnSingleDensityObjectInRoom_6FC52BC0_113c } from './k2-laneJ-0x6fc4-w1-113c.ts'
import {
  AI_SpawnPackMinionOrStartMode_6FC3BCA0_113c,
  AI_StepTurnAndCastSkill4_6FC3C1E0_113c,
  OBJECTS_DispatchPresetObjectSpawner_6FC4E830_113c,
  OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c,
  OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c,
} from './k2-w3b2-113c.ts'
import { MISSILES_SrvDo13_SpawnOppositeSubMissilesAlongStep_6FC5F9F0_113c } from './k2-w3b3-113c.ts'
import {
  ACT5Q1_InitPresetQuestObject21F_6FC7A5C0_113c,
  ACT5Q3_InitPresetQuestObject1CB_6FC79E10_113c,
  ACT5Q3_InitPresetQuestObject1CD_6FC79D30_113c,
  STATES_OnStateRemovedResetMonsterAi_6FC70130_113c,
} from './k2-w3b5-113c.ts'
import {
  AI_ThinkPackIdlePatrol_6FC373D0_113c,
  AI_ThinkPutridDefiler_6FC389E0_113c,
  OBJECTS_SpawnChestClusterInRoom_6FC52DF0_113c,
  OBJECTS_SpawnPresetBrazierOrTorch244_6FC531B0_113c,
  OBJECTS_SpawnShrineFromGroupEntry_6FC527D0_113c,
  OBJECTS_SpawnWellFromGroupEntry_6FC52A10_113c,
} from './k2-w4b1-113c.ts'
import {
  AI_ThinkMercenaryMain_6FC3DD40_113c,
  AI_Think_BurrowingScarabOrFrog_6FCA9C30_113c,
  AI_Think_Raven_6FCCA1D0_113c,
  AI_Think_SandMaggot_6FCA9870_113c,
  AI_Think_ShadowWarriorAndMaster_6FCC9E80_113c,
  C2S_ExecuteEntityInteractionOrRunToTarget_6FCF01D0_113c,
  MONSTER_SpawnUniqueBossWithChampionMinionPack_6FC679B0_113c,
} from './k2-w12b1-113c.ts'
import {
  MONAI_AuraKnightOrZealotThink_6FCA9430_113c,
  MONAI_BaalThroneThink_6FCC8430_113c,
  MONAI_BlunderboreThink_6FCA3CE0_113c,
  MONAI_CorpseSpitterThink_6FCA3FE0_113c,
  MONAI_CorruptRogueArcherThink_6FCA26B0_113c,
  MONAI_FetishShamanOrCasterThink_6FCA8D80_113c,
  MONAI_GloamPackLightningDanceThink_6FCA0F20_113c,
  MONAI_OblivionKnightThink_6FCA7E60_113c,
  MONAI_SandMaggotThink_6FCA1C80_113c,
  MONAI_SiegeRunnerThink_6FCC66E0_113c,
  MONAI_SuccubusThink_6FCA8A70_113c,
  MONAI_TentacleBeastHeadThink_6FCA43F0_113c,
} from './k2-w5b6-113c.ts'
import {
  NET_QueuePacketToClient113c,
  drainFrameS2CPackets113c,
  isFrameS2CTraceActive113c,
} from '../net/packet-sink.ts'
import {
  ACT_FreeAllActRoomPortalLists113c,
  CLIENTS_ForEachInGameClient113c,
  EVENT_ExecuteItemEvents113c,
  EVENT_ExecuteMissileEvents113c,
  EVENT_ExecuteMonsterEvents113c,
  EVENT_ExecuteObjectEvents113c,
  EVENT_ExecutePlayerEvents113c,
  GAME_ExpireItemsAndMinionListsPeriodic113c,
  GAME_StepActEnvironmentCycles113c,
  GAME_StepClientJoinStatesAndTimeouts113c,
  GAME_SyncNewClientWithExistingPlayers113c,
  GAME_UpdateTickRateMetrics113c,
  MONREG_FindOrAllocActRoomNode113c,
  MONSTER_CalcLifePercentage128_113c,
  OBJECT_CheckRespawnOrPortalInRoom113c,
  OBJECT_SetAnimMode2Wrapper113c,
  OBJECT_SyncStateAndEventsToClient113c,
  QUEST_Act1TownPortalUpdateState113c,
  UNIT_FlushEventNotifyQueueToClient113c,
  UNIT_FreeEventNotifyList113c,
  UNIT_SendFullUnitSyncToClient113c,
  UNIT_SendGfxStatesBitstreamToClient113c,
  UNIT_SyncStateAndStatsToClient113c,
  cleanupUnusedTempDeathArena113c,
  prepareArenaForPlayerDeath113c,
  type BootInitGapACallees113c,
} from './boot-init-gap-a-113c.ts'
import {
  D2GAME_ARENA_FindPlayerSlotByUnit113c,
  D2GAME_ARENA_SyncClientKillCountsOnJoin113c,
  D2GAME_MONSTER_ApplyMercStatsOnOwner113c,
  D2GAME_MONSTER_SendMonsterMovementSync113c,
  D2GAME_PACKET_Send0x5BPlayerInGame113c,
  D2GAME_PACKET_Send0x73MissileSync113c,
  D2GAME_PACKET_SendMonsterAssign113c,
  D2GAME_PARTY_GetPartyIdForUnit113c,
  D2GAME_PARTY_SyncAllPlayerRelationsOnJoin113c,
  D2GAME_PLRMODES_BroadcastPlayerJoinNotification113c,
  D2GAME_PLRMODES_DispatchModeSyncToClient113c,
  D2GAME_PLRMODES_SendStatToClientOrParty113c,
  D2GAME_SUMMON_BroadcastPlayerPetsToClient113c,
  D2GAME_SUNIT_GetGameFromUnit113c,
  D2GAME_SUNIT_IterateAllLivingPlayers113c,
  registerArenaGetFlagsHook113c,
  registerSendPacket10BHook113c,
  type BootInitGapBCallees113c,
} from './boot-init-gap-b-113c.ts'
import {
  AIGENERAL_FindAiCommandByType113c,
  AIGENERAL_GetOrAllocAiCommandByType113c,
  AI_RogueTownMem113c,
  AI_SimpleMapAiNpc113c,
  AI_TownNpcMem113c,
} from './town-npc-ai-113c.ts'
import {
  AIGENERAL_AllocAiCommand113c,
  AIGENERAL_CopyAiCommandParams113c,
  AIGENERAL_ExpireMinionListsInAct113c,
  AIGENERAL_PopAiCommand113c,
  AI_ApproachTarget113c,
  AI_DispatchTargetByAiFlag113c,
  AI_FindNearestPlayerOrAlly113c,
  AI_FleeFrom113c,
  AI_IdleWander113c,
  AI_Stall113c,
  AiFallen113c,
  AiZombie113c,
  MONSTER_BroadcastEventSoundToClients113c,
  MONSTER_EndDeath113c,
  MONSTER_EndToAiOrNeutral113c,
  MONSTER_SavePrevMode113c,
  MONSTER_StartDeath113c,
  MONSTER_StartMode113c,
  MONSTER_StartMove113c,
  MONSTER_StepPath113c,
  MONSTER_StepRun113c,
  MONSTER_StepWalk113c,
  PLAYER_ScheduleAttackActionFrameEvents113c,
  PLAYER_StartBlockMode113c,
  PLAYER_StartModeDispatch113c,
  ROOM_RecordMonsterDeath113c,
  S2C_SendPacket23_SetSkill113c,
  S2C_SendPacket51_AssignObject113c,
  S2C_SendPacket65_PlayerKillCount113c,
  S2C_SendPacket8A_NpcWantsInteract113c,
  S2C_SendPacket99_SkillTriggered113c,
  S2C_SendPacketAB_UnitHeal113c,
  SUNITDMG_AllocCombat113c,
  SUNITDMG_ApplyArmorDurabilityAndGetHit113c,
  SUNITDMG_CheckToHit113c,
  SUNITDMG_DistributeExperience113c,
  SUNITDMG_ExecuteDeferredDeathDelayKill113c,
  SUNITDMG_ExecuteEvents113c,
  SUNITDMG_FillDamageValues113c,
  SUNITDMG_FindCombatDamageData113c,
  registerMonsterModeKnockbackHook113c,
  SUNITDMG_RollDodgeAvoidEvadeBlock113c,
  SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c,
  UNITS_GetDistanceToCoordinates113c,
  getDefaultSUnitDmgHooks113c,
  notifyPetOrMercKilledIfPlayerOwned113c,
  registerKernelMonsterAiBridge113c,
  setDefaultSUnitDmgHooks113c,
  type MonsterModeChangeExtra113c,
  type MonsterSliceWorldLike113c,
  type SUnitDmgHooks113c,
} from './k2-real-s2c-combat-113c.ts'
import {
  AITHINK_Fn146_UberMephistoNoop113c,
  MONSTER_Event10_ClearMonsterFields34And38_113c,
  NET_SendUnitMovePacket0F113c,
} from './k2-combat-core-w1-113c.ts'
import {
  AI_InitClearFreezeAndStall_6FC36060_113c,
  AI_ThinkMeleeOrApproach7_6FC372B0_113c,
  AI_ThinkSingleStrikeTurret_6FC360B0_113c,
  AI_ThinkSpecialGuard_6FC39640_113c,
  AI_ThinkStaticTrapAttack_6FC36190_113c,
  AI_ThinkTimedExpireOrStall_6FC36410_113c,
} from './k2-laneI-0x6fc3-w1-113c.ts'
import { AI_Think_TeleportLeashOrApproachOwner_6FCC9D40_113c } from './k2-w11b1-113c.ts'
import {
  D2Game_6FC93570_113c,
  D2Game_6FCCA4D0_113c,
  D2Game_6FCCB070_113c,
  D2Game_6FCCB360_113c,
  D2Game_6FCCB580_113c,
  D2Game_6FCCC410_113c,
  findTargetForPlayerOrPet6FCD1C90W13B1,
} from './k2-w13b1-113c.ts'
import {
  AI_MercOrShadowWarriorThink_6FCCC8E0_113c,
  ITEMS_EvaluateMonsterDropTableEntry_6FC3E900_113c,
} from './k2-w14b1-113c.ts'
import {
  getRoomControlKernelState113c,
  matchesRoomControlTargetPlayer113c,
} from './room-controls-hooks-113c.ts'
import {
  MONMODE_StepPathAndAdvanceToMode11_6FC959B0_113c,
  MONMODE_StepPathOrFinishToDeadMode12_6FC959F0_113c,
  NET_SendPacket10B_UnitByteStat_6FCAB9B0_113c,
  NET_SendPacket98_UnitWordValue_6FCAA6C0_113c,
  NET_SendPacketA5_StateSkill_6FCABA10_113c,
} from './k2-w2b3-113c.ts'
import {
  MONAI_NoOpStub_6FCBC990_113c,
  STATES_ClearGfxStateFlagAndSetUpdate40_6FCB0F10_113c,
  STATES_ClearGfxStateFlagCallback_6FCB0F00_113c,
} from './k2-w2b4-113c.ts'
import { STATES_OnRemoveImpregnatedSpawn_6FC2C000_113c } from './k2-laneH-0x6fc2-w1-113c.ts'
import { SKILLS_StatListExpireClearState_6FC62290_113c } from './k2-laneK-0x6fc5-w1-113c.ts'
import { STATES_ClearGfxStateFlag_6FCEB1A0_113c } from './k2-w2b7-113c.ts'
import { STATES_OnTransformStateRemoved_6FC64A60_113c } from './k2-w5b1-113c.ts'
import {
  SHRINES_OnShrineStateRemoved_6FC8A930_113c,
  STATES_OnBuffStateRemovedRefreshAnim_6FC622B0_113c,
  STATES_OnSkillStateRemovedRefreshAnim_6FC47190_113c,
} from './k2-w10b1-113c.ts'
import {
  MONAI_NoOpRet4_6FCC39D0_113c,
  MONAI_Stall200IfUnitHasRoom_6FCC5D40_113c,
} from './k2-w2b5-113c.ts'
import { AIBAAL_NoopThink_6FCD6C80_113c } from './k2-w2b6-113c.ts'
import {
  AI_ThinkBaalThroneSpawner_6FC35E00_113c,
  AI_ThinkBloodHawk_6FC376B0_113c,
  AI_ThinkBloodLordFrenzy_6FC36270_113c,
  AI_ThinkClawViper_6FC38CE0_113c,
  AI_ThinkDelayedMeleeAttack_6FC38360_113c,
  AI_ThinkDualAttack95Pct_6FC381A0_113c,
  AI_ThinkGiantSpider_6FC377E0_113c,
  AI_ThinkMinionSpawner_6FC37BC0_113c,
  AI_ThinkPainWormSpawner_6FC364A0_113c,
  AI_ThinkPatrolAndAttack_6FC36E30_113c,
  AI_ThinkSandMaggot_6FC38480_113c,
  AI_ThinkThornedHulk_6FC379A0_113c,
} from './k2-w3b1-113c.ts'
import {
  AI_AlternatingMeleeOrApproach_6FC9F9A0_113c,
  AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640_113c,
  AI_BasicMeleeOrStepApproach_6FC9D7C0_113c,
  AI_CardinalBeamTurret_6FC9C910_113c,
  AI_CastSkillAtRandomOffsetAroundSelf_6FC9D400_113c,
  AI_ChargeRunOrTripleSkillMelee_6FC9FB30_113c,
  AI_ComboMeleeAndDualSkill_6FC9F760_113c,
  AI_FoulCrowNestSpawner_6FC9D170_113c,
  AI_InitialStall5ThenMeleeApproach_6FC9E4D0_113c,
  AI_LinkedOwnerTurretCycle_6FC9CB10_113c,
  AI_MeleeOrDualSkillPathType7_6FC9FE60_113c,
  AI_MeleeOrPathType13Approach_6FC9DF00_113c,
  AI_MeleeStrafeOrStepApproach_6FC9F370_113c,
  AI_MosquitoNestSpawner_6FC9CFD0_113c,
  AI_OneShotSkillTrap_6FC9D310_113c,
  AI_PackBroadcastOrMeleeApproach_6FC9D910_113c,
  AI_RegeneratingMultiStateMonster_6FCA0450_113c,
  AI_SelfBuffOrSkillAndStrafe_6FC9DB70_113c,
  AI_StationaryMeleeTrap_6FC9BF50_113c,
  AI_TentacleMeleeAttack_6FC9C580_113c,
  AI_TentacleSkillCastA_6FC9C060_113c,
  AI_TentacleSkillCastB_6FC9C1D0_113c,
  AI_ThreeStageSuicideMinion_6FC9F5A0_113c,
  AI_WallTrapHorizontalY_6FC9C340_113c,
  AI_WallTrapVerticalX_6FC9C460_113c,
  EVENT_HandleFreeHoverMsg_6FC99AA0_113c,
  UNITMSG_QueuePacket9EMercStat_6FC9A3A0_113c,
  UNIT_SendStatB2Packet11ToClient_6FC9A570_113c,
} from './k2-w3b8-113c.ts'
import {
  NET_SendPacket21_UpdateUnitSkill_6FCAD5F0_113c,
  NET_SendPacketMonsterMoveCoord_6FCAD860_113c,
  NET_SendPacketMonsterTargetUnit_6FCAD990_113c,
  SKILLS_RestoreConvertedMonsterAlignmentAndStats_6FCB14F0_113c,
  SKILLS_RestoreMindBlastConvertedMonster_6FCB8950_113c,
  STATES_RemoveFreezeOrShatterStateCallback_6FCB85D0_113c,
} from './k2-w4b5-113c.ts'
import {
  MONAI_ImpregnateChaseThink_6FCC7F60_113c,
  MONAI_MeleeAndRangedSkillThink_6FCC6530_113c,
  MONAI_MeleeSkillOrApproachWithTimerThink_6FCC5D70_113c,
  MONAI_MinionSwitchToBaseAiThink_6FCC5C80_113c,
  MONAI_NestOrMeleeWanderThink_6FCC5B30_113c,
  MONAI_PutridDefilerThink_6FCC7290_113c,
} from './k2-w4b7-113c.ts'
import {
  AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0_113c,
  SKILLS_ConsumeThrowOrQuiverQuantityForPlayer_6FCC1790_113c,
  SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c,
} from './k2-w5b3-113c.ts'
import {
  SKILLS_OnCurseExpireResetAlignmentA_6FC6EB90_113c,
  SKILLS_OnCurseExpireResetAlignmentB_6FC6EBE0_113c,
} from './k2-laneL-0x6fc6-w1-113c.ts'
import {
  STATES_RemoveMorphStateAndClampVitals_6FCB8450_113c,
  SUNIT_SendHoverMsgOrClearPacketToClient_6FC9ACB0_113c,
} from './k2-w5b2-113c.ts'
import {
  SUNITDMG_OnFreezeStateExpiredCallback_6FCFB4C0_113c,
  SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c,
  SUNITDMG_OpenMatchingObjectAtUnitPos_6FCFAB00_113c,
} from './k2-w5b7-113c.ts'
import { SUBPARTY_PrependUnitToBucket8Or9_6FD0FDB0_113c } from './k2-w5b9-113c.ts'
import {
  AI_ThinkCurseCaster_6FC3AF80_113c,
  AI_ThinkSuccubus_6FC3A9F0_113c,
  MISSILE_SrvDo_PeriodicRadialDamageAndStep_6FC60280_113c,
  MISSILE_SrvHit_RadialStatsDamageByAuraRange_6FC5B5F0_113c,
  MISSILE_SrvHit_SpawnSubMissileAndCopyTargetX_6FC5AB30_113c,
  OBJECTS_SpawnPresetFalseTombSymbol_6FC52110_113c,
  SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c,
} from './k2-w6b1-113c.ts'
import {
  MONAI_BarricadeTauntAndAttackThink_6FCC80C0_113c,
  MONAI_DeathSentryTrapThink_6FCC7C20_113c,
  MONAI_PutridDefilerImpregnateThink_6FCA5500_113c,
  MONAI_SkirmishApproachFleeAttackThink_6FCA51E0_113c,
  MONAI_StationaryMeleeWithin25ThinkA_6FCC8270_113c,
  MONAI_StationaryMeleeWithin25ThinkB_6FCC8350_113c,
  MONAI_StationarySentryTrapThink_6FCC7DC0_113c,
  SKILLS_CreateProjectileAtOffsetWithAmmoCheck_6FCC1880_113c,
} from './k2-w6b2-113c.ts'
import {
  AI_ThinkAct2SewerTownNpc_6FC3B950_113c,
  AI_ThinkBladeCreeper_6FCC6B70_113c,
  AI_ThinkBloodLord_6FCA8810_113c,
  AI_ThinkChargeStateIconMelee_6FCA4A90_113c,
  AI_ThinkFetishMelee_6FC9ED90_113c,
  AI_ThinkFetishShaman_6FCA7BB0_113c,
  AI_ThinkGiantMosquito_6FCA6280_113c,
  AI_ThinkHomeLeashedCaster_6FC39E70_113c,
  AI_ThinkImpregnatedMonster_6FC366D0_113c,
  AI_ThinkLowLifeFleeCaster_6FC9E070_113c,
  AI_ThinkMephistoBoss_6FCA5B60_113c,
  AI_ThinkMinionCommandSkirmisher_6FC3B2F0_113c,
  AI_ThinkMultiStrikeComboMelee_6FCA08A0_113c,
  AI_ThinkOblivionKnightCaster_6FCA4DB0_113c,
  AI_ThinkPackLeaderCommand1Melee_6FCA20D0_113c,
  AI_ThinkPackRegroupSkirmisher_6FC3B780_113c,
  AI_ThinkPutridDefiler_6FC3A550_113c,
  AI_ThinkRegenBoostRetreatMelee_6FCA2990_113c,
  AI_ThinkSelfBuffRetreatSkirmisher_6FCA0B00_113c,
  AI_ThinkSlinger_6FCA74A0_113c,
  AI_ThinkSpecialAiState3_6FCBCC00_113c,
  AI_ThinkTerrorCurse_6FCC6FC0_113c,
  AI_ThinkThornHulk_6FCA64A0_113c,
  AI_ThinkThreePhaseMeleeRetreat_6FCA00C0_113c,
  AI_ThinkTownRogueGuard_6FC39740_113c,
  AI_ThinkVampire_6FCA6900_113c,
  AI_ThinkWillowisp_6FCA7010_113c,
  AI_ThinkZakarumHealerOrPriest_6FC39080_113c,
} from './k2-w6b3-113c.ts'
import { AI_ThinkTyraelOrIzualGhost_6FC39880_113c } from './k2-w6b4-113c.ts'
import { SKILLS_SrvDo_ExecuteMultiStrikeMelee_6FCB9D20_113c } from './k2-w6b5-113c.ts'
import {
  AI_Think_CainAndAnyaPrisonPortal_6FC3BF60_113c,
  AI_Think_Overlord_6FC37CB0_113c,
  QUESTS_Act3KurastTemplesSequenceFilter_6FC5BB60_113c,
  SKILLS_EventFunc05_MoltenBoulderOrPerFrameAura_6FC65AF0_113c,
} from './k2-w7b1-113c.ts'
import { AI_Thinker_Izual_6FC9EA10_113c } from './k2-w7b2-113c.ts'
import {
  AIBAAL_CloneThink_6FCD8460_113c,
  AIBAAL_CombatThink_6FCC9610_113c,
  AIBAAL_ThroneRoomThink_6FCD8610_113c,
  MONAI_NihlathakThink_6FCC7580_113c,
  MONAI_RescuedBarbarianSoldierThink_6FCC7A10_113c,
  MONAI_WorldstoneMinionThink_6FCC7410_113c,
} from './k2-w7b3-113c.ts'
import {
  MONAI_DarkWandererThink_6FCC6E60_113c,
  MONAI_SiegeMinionThinkDispatch_6FCC7530_113c,
} from './k2-w8b2-113c.ts'
import {
  AI_GreaterMummyThink_6FCA8380_113c,
  AI_SummonerThink_6FCA5780_113c,
} from './k2-w9b1-113c.ts'

export {
  AIGENERAL_AllocAiCommand113c,
  AIGENERAL_CopyAiCommandParams113c,
  AIGENERAL_ExpireMinionListsInAct113c,
  AIGENERAL_PopAiCommand113c,
  AI_ApproachTarget113c,
  AI_DispatchTargetByAiFlag113c,
  AI_FindNearestPlayerOrAlly113c,
  AI_FleeFrom113c,
  AI_IdleWander113c,
  AI_Stall113c,
  AiFallen113c,
  AiZombie113c,
  MONSTER_BroadcastEventSoundToClients113c,
  MONSTER_EndDeath113c,
  MONSTER_EndToAiOrNeutral113c,
  MONSTER_SavePrevMode113c,
  MONSTER_StartDeath113c,
  MONSTER_StartMode113c,
  MONSTER_StartMove113c,
  MONSTER_StepPath113c,
  MONSTER_StepRun113c,
  MONSTER_StepWalk113c,
  ROOM_RecordMonsterDeath113c,
  UNITS_GetDistanceToCoordinates113c,
}
import { hitD2CommonVa113c, hitD2GameVa113c } from '../va-trace-113c.ts'

const K2_ALL_MONSTER_AI_THINK_HANDLERS_113C: ReadonlyArray<
  readonly [number, (m: Memory113c, pGame: number, pUnit: number, pAiParam: number) => void]
> = [
  [0x6fc35e00, (m, pGame, pUnit, pAiParam) => AI_ThinkBaalThroneSpawner_6FC35E00_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc36060, (m, pGame, pUnit, pAiParam) => AI_InitClearFreezeAndStall_6FC36060_113c(m, pGame, pUnit, pAiParam)],
  [0x6fc360b0, (m, pGame, pUnit, pAiParam) => AI_ThinkSingleStrikeTurret_6FC360B0_113c(m, pGame, pUnit, pAiParam)],
  [0x6fc36190, (m, pGame, pUnit, pAiParam) => AI_ThinkStaticTrapAttack_6FC36190_113c(m, pGame, pUnit, pAiParam)],
  [0x6fc36270, (m, pGame, pUnit, pAiParam) => AI_ThinkBloodLordFrenzy_6FC36270_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc36410, (m, pGame, pUnit, pAiParam) => AI_ThinkTimedExpireOrStall_6FC36410_113c(m, pGame, pUnit, pAiParam)],
  [0x6fc364a0, (m, pGame, pUnit, pAiParam) => AI_ThinkPainWormSpawner_6FC364A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc366d0, (m, pGame, pUnit, pAiParam) => AI_ThinkImpregnatedMonster_6FC366D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc36e30, (m, pGame, pUnit, pAiParam) => AI_ThinkPatrolAndAttack_6FC36E30_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc372b0, (m, pGame, pUnit, pAiParam) => AI_ThinkMeleeOrApproach7_6FC372B0_113c(m, pGame, pUnit, pAiParam)],
  [0x6fc373d0, (m, pGame, pUnit, pAiParam) => AI_ThinkPackIdlePatrol_6FC373D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc376b0, (m, pGame, pUnit, pAiParam) => AI_ThinkBloodHawk_6FC376B0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc377e0, (m, pGame, pUnit, pAiParam) => AI_ThinkGiantSpider_6FC377E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc379a0, (m, pGame, pUnit, pAiParam) => AI_ThinkThornedHulk_6FC379A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc37bc0, (m, pGame, pUnit, pAiParam) => AI_ThinkMinionSpawner_6FC37BC0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc37cb0, (m, pGame, pUnit, pAiParam) => AI_Think_Overlord_6FC37CB0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc381a0, (m, pGame, pUnit, pAiParam) => AI_ThinkDualAttack95Pct_6FC381A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc38360, (m, pGame, pUnit, pAiParam) => AI_ThinkDelayedMeleeAttack_6FC38360_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc38480, (m, pGame, pUnit, pAiParam) => AI_ThinkSandMaggot_6FC38480_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc38730, (m, pGame, pUnit, pAiParam) => AI_Thinker_PutridDefiler_6FC38730_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc389e0, (m, pGame, pUnit, pAiParam) => AI_ThinkPutridDefiler_6FC389E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc38a90, (m, pGame, pUnit, pAiParam) => AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc38ce0, (m, pGame, pUnit, pAiParam) => AI_ThinkClawViper_6FC38CE0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc39080, (m, pGame, pUnit, pAiParam) => AI_ThinkZakarumHealerOrPriest_6FC39080_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc39640, (m, pGame, pUnit, pAiParam) => AI_ThinkSpecialGuard_6FC39640_113c(m, pGame, pUnit, pAiParam)],
  [0x6fc39740, (m, pGame, pUnit, pAiParam) => AI_ThinkTownRogueGuard_6FC39740_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc39880, (m, pGame, pUnit, pAiParam) => AI_ThinkTyraelOrIzualGhost_6FC39880_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc39e70, (m, pGame, pUnit, pAiParam) => AI_ThinkHomeLeashedCaster_6FC39E70_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3a550, (m, pGame, pUnit, pAiParam) => AI_ThinkPutridDefiler_6FC3A550_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3a9f0, (m, pGame, pUnit, pAiParam) => AI_ThinkSuccubus_6FC3A9F0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3af80, (m, pGame, pUnit, pAiParam) => AI_ThinkCurseCaster_6FC3AF80_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3b2f0, (m, pGame, pUnit, pAiParam) => AI_ThinkMinionCommandSkirmisher_6FC3B2F0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3b780, (m, pGame, pUnit, pAiParam) => AI_ThinkPackRegroupSkirmisher_6FC3B780_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3b950, (m, pGame, pUnit, pAiParam) => AI_ThinkAct2SewerTownNpc_6FC3B950_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3bc60, (m, pGame, pUnit, pAiParam) => AI_SimpleMapAiNpc113c(m, pGame, pUnit, pAiParam)],
  [0x6fc3bca0, (m, pGame, pUnit, pAiParam) => AI_SpawnPackMinionOrStartMode_6FC3BCA0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3bf60, (m, pGame, pUnit, pAiParam) => AI_Think_CainAndAnyaPrisonPortal_6FC3BF60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3c1e0, (m, pGame, pUnit, pAiParam) => AI_StepTurnAndCastSkill4_6FC3C1E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3db40, (m, pGame, pUnit, pAiParam) => AI_TownNpcMem113c(m, pGame, pUnit, pAiParam)],
  [0x6fc3dd40, (m, pGame, pUnit, pAiParam) => AI_ThinkMercenaryMain_6FC3DD40_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc3e900, (m, pGame, pUnit, pAiParam) => ITEMS_EvaluateMonsterDropTableEntry_6FC3E900_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9b4e0, (m, pGame, pUnit, pAiParam) => {
    const bnetAi = getBattleNetPrimeEvilAiHook113c(m)
    if (bnetAi !== undefined) {
      bnetAi(m, pGame, pUnit, 0x6fc9b4e0, pAiParam)
      return
    }
    AITHINK_Fn146_UberMephistoNoop113c(m, pGame, pUnit, pAiParam)
  }],
  [0x6fc9bf50, (m, pGame, pUnit, pAiParam) => AI_StationaryMeleeTrap_6FC9BF50_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9c060, (m, pGame, pUnit, pAiParam) => AI_TentacleSkillCastA_6FC9C060_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9c1d0, (m, pGame, pUnit, pAiParam) => AI_TentacleSkillCastB_6FC9C1D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9c340, (m, pGame, pUnit, pAiParam) => AI_WallTrapHorizontalY_6FC9C340_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9c460, (m, pGame, pUnit, pAiParam) => AI_WallTrapVerticalX_6FC9C460_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9c580, (m, pGame, pUnit, pAiParam) => AI_TentacleMeleeAttack_6FC9C580_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9c910, (m, pGame, pUnit, pAiParam) => AI_CardinalBeamTurret_6FC9C910_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9cb10, (m, pGame, pUnit, pAiParam) => AI_LinkedOwnerTurretCycle_6FC9CB10_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9cfd0, (m, pGame, pUnit, pAiParam) => AI_MosquitoNestSpawner_6FC9CFD0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9d170, (m, pGame, pUnit, pAiParam) => AI_FoulCrowNestSpawner_6FC9D170_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9d310, (m, pGame, pUnit, pAiParam) => AI_OneShotSkillTrap_6FC9D310_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9d400, (m, pGame, pUnit, pAiParam) => AI_CastSkillAtRandomOffsetAroundSelf_6FC9D400_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9d7c0, (m, pGame, pUnit, pAiParam) => AI_BasicMeleeOrStepApproach_6FC9D7C0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9d910, (m, pGame, pUnit, pAiParam) => AI_PackBroadcastOrMeleeApproach_6FC9D910_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9db70, (m, pGame, pUnit, pAiParam) => AI_SelfBuffOrSkillAndStrafe_6FC9DB70_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9df00, (m, pGame, pUnit, pAiParam) => AI_MeleeOrPathType13Approach_6FC9DF00_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9e070, (m, pGame, pUnit, pAiParam) => AI_ThinkLowLifeFleeCaster_6FC9E070_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9e4d0, (m, pGame, pUnit, pAiParam) => AI_InitialStall5ThenMeleeApproach_6FC9E4D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9e640, (m, pGame, pUnit, pAiParam) => AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9ea10, (m, pGame, pUnit, pAiParam) => AI_Thinker_Izual_6FC9EA10_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9ed90, (m, pGame, pUnit, pAiParam) => AI_ThinkFetishMelee_6FC9ED90_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9f370, (m, pGame, pUnit, pAiParam) => AI_MeleeStrafeOrStepApproach_6FC9F370_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9f5a0, (m, pGame, pUnit, pAiParam) => AI_ThreeStageSuicideMinion_6FC9F5A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9f760, (m, pGame, pUnit, pAiParam) => AI_ComboMeleeAndDualSkill_6FC9F760_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9f9a0, (m, pGame, pUnit, pAiParam) => AI_AlternatingMeleeOrApproach_6FC9F9A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9fb30, (m, pGame, pUnit, pAiParam) => AI_ChargeRunOrTripleSkillMelee_6FC9FB30_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fc9fe60, (m, pGame, pUnit, pAiParam) => AI_MeleeOrDualSkillPathType7_6FC9FE60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca00c0, (m, pGame, pUnit, pAiParam) => AI_ThinkThreePhaseMeleeRetreat_6FCA00C0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca0450, (m, pGame, pUnit, pAiParam) => AI_RegeneratingMultiStateMonster_6FCA0450_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca08a0, (m, pGame, pUnit, pAiParam) => AI_ThinkMultiStrikeComboMelee_6FCA08A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca0b00, (m, pGame, pUnit, pAiParam) => AI_ThinkSelfBuffRetreatSkirmisher_6FCA0B00_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca0f20, (m, pGame, pUnit, pAiParam) => MONAI_GloamPackLightningDanceThink_6FCA0F20_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca1c80, (m, pGame, pUnit, pAiParam) => MONAI_SandMaggotThink_6FCA1C80_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca1f50, (m, pGame, pUnit, pAiParam) => AI_ThinkMeleeBasic_6FCA1F50_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca20d0, (m, pGame, pUnit, pAiParam) => AI_ThinkPackLeaderCommand1Melee_6FCA20D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca2430, (m, pGame, pUnit, pAiParam) => AI_ThinkSimpleMeleeVariantA_6FCA2430_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca2570, (m, pGame, pUnit, pAiParam) => AI_ThinkSimpleMeleeVariantB_6FCA2570_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca26b0, (m, pGame, pUnit, pAiParam) => MONAI_CorruptRogueArcherThink_6FCA26B0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca2990, (m, pGame, pUnit, pAiParam) => AI_ThinkRegenBoostRetreatMelee_6FCA2990_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca2ec0, (m, pGame, pUnit, pAiParam) => AI_ThinkChargerRunOrAttack_6FCA2EC0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca3130, (m, pGame, pUnit, pAiParam) => AiFallen113c(m, pGame, pUnit, pAiParam)],
  [0x6fca3550, (m, pGame, pUnit, pAiParam) => AI_Skeleton113c(m, pGame, pUnit, pAiParam)],
  [0x6fca38b0, (m, pGame, pUnit, pAiParam) => AiZombie113c(m, pGame, pUnit, pAiParam)],
  [0x6fca3ac0, (m, pGame, pUnit, pAiParam) => AI_ThinkDualAttackMelee_6FCA3AC0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca3ce0, (m, pGame, pUnit, pAiParam) => MONAI_BlunderboreThink_6FCA3CE0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca3fe0, (m, pGame, pUnit, pAiParam) => MONAI_CorpseSpitterThink_6FCA3FE0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca43f0, (m, pGame, pUnit, pAiParam) => MONAI_TentacleBeastHeadThink_6FCA43F0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca4800, (m, pGame, pUnit, pAiParam) => AI_ThinkPackFollowerMelee_6FCA4800_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca4a90, (m, pGame, pUnit, pAiParam) => AI_ThinkChargeStateIconMelee_6FCA4A90_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca4db0, (m, pGame, pUnit, pAiParam) => AI_ThinkOblivionKnightCaster_6FCA4DB0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca51e0, (m, pGame, pUnit, pAiParam) => MONAI_SkirmishApproachFleeAttackThink_6FCA51E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca5500, (m, pGame, pUnit, pAiParam) => MONAI_PutridDefilerImpregnateThink_6FCA5500_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca5780, (m, pGame, pUnit, pAiParam) => AI_SummonerThink_6FCA5780_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca5b60, (m, pGame, pUnit, pAiParam) => AI_ThinkMephistoBoss_6FCA5B60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca6280, (m, pGame, pUnit, pAiParam) => AI_ThinkGiantMosquito_6FCA6280_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca64a0, (m, pGame, pUnit, pAiParam) => AI_ThinkThornHulk_6FCA64A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca6900, (m, pGame, pUnit, pAiParam) => AI_ThinkVampire_6FCA6900_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca7010, (m, pGame, pUnit, pAiParam) => AI_ThinkWillowisp_6FCA7010_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca74a0, (m, pGame, pUnit, pAiParam) => AI_ThinkSlinger_6FCA74A0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca77b0, (m, pGame, pUnit, pAiParam) => AI_ThinkBurrowerSpawner_6FCA77B0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca7a60, (m, pGame, pUnit, pAiParam) => AI_ThinkMonsterSpawnerNest_6FCA7A60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca7bb0, (m, pGame, pUnit, pAiParam) => AI_ThinkFetishShaman_6FCA7BB0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca7e60, (m, pGame, pUnit, pAiParam) => MONAI_OblivionKnightThink_6FCA7E60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca8380, (m, pGame, pUnit, pAiParam) => AI_GreaterMummyThink_6FCA8380_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca8810, (m, pGame, pUnit, pAiParam) => AI_ThinkBloodLord_6FCA8810_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca8a70, (m, pGame, pUnit, pAiParam) => MONAI_SuccubusThink_6FCA8A70_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca8d80, (m, pGame, pUnit, pAiParam) => MONAI_FetishShamanOrCasterThink_6FCA8D80_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca90a0, (m, pGame, pUnit, pAiParam) => AI_FallenShaman113c(m, pGame, pUnit, pAiParam)],
  [0x6fca9430, (m, pGame, pUnit, pAiParam) => MONAI_AuraKnightOrZealotThink_6FCA9430_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca9870, (m, pGame, pUnit, pAiParam) => AI_Think_SandMaggot_6FCA9870_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fca9c30, (m, pGame, pUnit, pAiParam) => AI_Think_BurrowingScarabOrFrog_6FCA9C30_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcbc990, (m, pGame) => MONAI_NoOpStub_6FCBC990_113c(m, pGame)],
  [0x6fcbcb00, (m, pGame, pUnit, pAiParam) => AI_RogueTownMem113c(m, pGame, pUnit, pAiParam)],
  [0x6fcbcc00, (m, pGame, pUnit, pAiParam) => AI_ThinkSpecialAiState3_6FCBCC00_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc39d0, (m, pGame, pUnit, pAiParam) => {
    const bnetAi = getBattleNetPrimeEvilAiHook113c(m)
    if (bnetAi !== undefined) {
      bnetAi(m, pGame, pUnit, 0x6fcc39d0, pAiParam)
      return
    }
    MONAI_NoOpRet4_6FCC39D0_113c(m, pGame, pUnit, pAiParam)
  }],
  [0x6fcc4b90, (m, pGame, pUnit, pAiParam) => AI_AttackWestOffsetThenDie_6FCC4B90_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc4d10, (m, pGame, pUnit, pAiParam) => AI_TickSummonedTimedAttacker_6FCC4D10_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc4f40, (m, pGame, pUnit, pAiParam) => AI_TickAncientStatueRevertCheck_6FCC4F40_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc4fd0, (m, pGame, pUnit, pAiParam) => AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc5350, (m, pGame, pUnit, pAiParam) => AI_TickSummonedFollowTeleportSkill292_6FCC5350_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc5580, (m, pGame, pUnit, pAiParam) => AI_TickEmergeQuadrantAttackAndSubmerge_6FCC5580_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc57e0, (m, pGame, pUnit, pAiParam) => AI_TickTimedSkillCasterOrExpire_6FCC57E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc58d0, (m, pGame, pUnit, pAiParam) => AI_TickAmbientMode8OrStall30_6FCC58D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc5b30, (m, pGame, pUnit, pAiParam) => MONAI_NestOrMeleeWanderThink_6FCC5B30_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc5c80, (m, pGame, pUnit, pAiParam) => MONAI_MinionSwitchToBaseAiThink_6FCC5C80_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc5d40, (m, pGame, pUnit, pAiParam) => MONAI_Stall200IfUnitHasRoom_6FCC5D40_113c(m, pGame, pUnit, pAiParam)],
  [0x6fcc5d70, (m, pGame, pUnit, pAiParam) => MONAI_MeleeSkillOrApproachWithTimerThink_6FCC5D70_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc6530, (m, pGame, pUnit, pAiParam) => MONAI_MeleeAndRangedSkillThink_6FCC6530_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc66e0, (m, pGame, pUnit, pAiParam) => MONAI_SiegeRunnerThink_6FCC66E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc6b70, (m, pGame, pUnit, pAiParam) => AI_ThinkBladeCreeper_6FCC6B70_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc6e60, (m, pGame, pUnit, pAiParam) => MONAI_DarkWandererThink_6FCC6E60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc6fc0, (m, pGame, pUnit, pAiParam) => AI_ThinkTerrorCurse_6FCC6FC0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7290, (m, pGame, pUnit, pAiParam) => MONAI_PutridDefilerThink_6FCC7290_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7410, (m, pGame, pUnit, pAiParam) => MONAI_WorldstoneMinionThink_6FCC7410_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7530, (m, pGame, pUnit, pAiParam) => MONAI_SiegeMinionThinkDispatch_6FCC7530_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7580, (m, pGame, pUnit, pAiParam) => MONAI_NihlathakThink_6FCC7580_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7a10, (m, pGame, pUnit, pAiParam) => MONAI_RescuedBarbarianSoldierThink_6FCC7A10_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7c20, (m, pGame, pUnit, pAiParam) => MONAI_DeathSentryTrapThink_6FCC7C20_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7dc0, (m, pGame, pUnit, pAiParam) => MONAI_StationarySentryTrapThink_6FCC7DC0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc7f60, (m, pGame, pUnit, pAiParam) => MONAI_ImpregnateChaseThink_6FCC7F60_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc80c0, (m, pGame, pUnit, pAiParam) => MONAI_BarricadeTauntAndAttackThink_6FCC80C0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc8270, (m, pGame, pUnit, pAiParam) => MONAI_StationaryMeleeWithin25ThinkA_6FCC8270_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc8350, (m, pGame, pUnit, pAiParam) => MONAI_StationaryMeleeWithin25ThinkB_6FCC8350_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc8430, (m, pGame, pUnit, pAiParam) => MONAI_BaalThroneThink_6FCC8430_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc9610, (m, pGame, pUnit, pAiParam) => AIBAAL_CombatThink_6FCC9610_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc9d40, (m, pGame, pUnit, pAiParam) => AI_Think_TeleportLeashOrApproachOwner_6FCC9D40_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcc9e80, (m, pGame, pUnit, pAiParam) => AI_Think_ShadowWarriorAndMaster_6FCC9E80_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcca1d0, (m, pGame, pUnit, pAiParam) => AI_Think_Raven_6FCCA1D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcca4d0, (m, pGame, pUnit, pAiParam) => D2Game_6FCCA4D0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fccb070, (m, pGame, pUnit, pAiParam) => D2Game_6FCCB070_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fccb360, (m, pGame, pUnit, pAiParam) => D2Game_6FCCB360_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fccb580, (m, pGame, pUnit, pAiParam) => D2Game_6FCCB580_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fccc410, (m, pGame, pUnit, pAiParam) => D2Game_6FCCC410_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fccc8e0, (m, pGame, pUnit, pAiParam) => AI_MercOrShadowWarriorThink_6FCCC8E0_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcd6c80, (m, pGame, pUnit, pAiParam) => {
    const bnetAi = getBattleNetPrimeEvilAiHook113c(m)
    if (bnetAi !== undefined) {
      bnetAi(m, pGame, pUnit, 0x6fcd6c80, pAiParam)
      return
    }
    AIBAAL_NoopThink_6FCD6C80_113c(m, pGame, pUnit, pAiParam)
  }],
  [0x6fcd8460, (m, pGame, pUnit, pAiParam) => AIBAAL_CloneThink_6FCD8460_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
  [0x6fcd8610, (m, pGame, pUnit, pAiParam) => AIBAAL_ThroneRoomThink_6FCD8610_113c(m as SparseMemory113c, pGame, pUnit, pAiParam)],
]
let inPreThinkAiDriverDepth113c = 0
for (const [aiVa, aiHandler] of K2_ALL_MONSTER_AI_THINK_HANDLERS_113C) {
  registerMonsterAiThinkVaHandler113c(aiVa, (m, pGame, pUnit, pAiParam) => {
    const savedPreThink = inPreThinkAiDriverDepth113c
    inPreThinkAiDriverDepth113c = 0
    try {
      aiHandler(m, pGame, pUnit, pAiParam)
    } finally {
      inPreThinkAiDriverDepth113c = savedPreThink
    }
  })
}

const COLLIDE_MASK_INVALID_113C = 0xffff
const PATHTYPE_TOWARD_FINISH_113C = 13
const PATHTYPE_WALL_FOLLOW_113C = 15

export const VA_AI_FALLEN_113C = 0x6fca3130
export const VA_AI_ZOMBIE_113C = 0x6fca38b0
export const VA_MONSTER_STEP_DEATH_113C = 0x6fc959f0
export const VA_MONSTER_STEP_SKILL3_113C = 0x6fc959b0
export const VA_MONSTER_STEP_WALK_113C = 0x6fc97010
export const VA_MONSTER_STEP_RUN_113C = 0x6fc96fe0
export const VA_MONSTER_STEP_ATTACK_113C = 0x6fc95ce0
export const VA_MONSTER_STEP_KNOCKBACK_113C = 0x6fc96a10
export const VA_MONSTER_CLEAR_STEP_113C = 0x6fc95320
export const VA_MONSTER_END_DEATH_113C = 0x6fc96040
export const VA_MONSTER_END_KNOCKBACK_113C = 0x6fc965e0
export const VA_MONSTER_END_MODE8_CAST_A_113C = 0x6fc96a50
export const VA_MONSTER_END_MODE8_CAST_B_113C = 0x6fc96b20
export const VA_MONSTER_END_TO_AI_113C = 0x6fc96bf0

const STAT_STRENGTH = 0
const STAT_DEXTERITY = 2
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_LEVEL = 12
const STAT_EXPERIENCE = 13
const STAT_MAXDAMAGE_PERCENT = 17
const STAT_MINDAMAGE_PERCENT = 18
const STAT_TOHIT = 19
const STAT_TOBLOCK = 20
const STAT_MINDAMAGE = 21
const STAT_MAXDAMAGE = 22
const STAT_DAMAGEPERCENT = 25
const STAT_MANARECOVERY = 26
const STAT_MANARECOVERYBONUS = 27
const STAT_STAMINARECOVERYBONUS = 28
const STAT_ARMORCLASS = 31
const STAT_DAMAGEREDUCTION = 34
const STAT_DAMAGERESIST = 36
const STAT_VELOCITYPERCENT = 67
const STAT_ATTACKRATE = 68
const STAT_DURABILITY = 72
const STAT_MAXDURABILITY = 73
const STAT_HPREGEN = 74
const STAT_ADDEXPERIENCE = 85
const STAT_FASTERATTACKRATE = 93
const STAT_FASTERMOVEVELOCITY = 96
const STAT_MONSTER_PLAYERCOUNT = 100
const STAT_ITEM_NORMALDAMAGE = 111
const STAT_ITEM_TOHIT_PERCENT = 119
const STAT_ITEM_DEADLYSTRIKE = 141
const STAT_ITEM_INDESTRUCTIBLE = 152
const STAT_STAMINADRAINPCT = 154
const STAT_PASSIVE_CRITICAL_STRIKE = 337
const STAT_PASSIVE_DODGE = 338
const STAT_PASSIVE_AVOID = 339
const STAT_PASSIVE_WEAPON_MASTERY_MELEE_TH = 342
const STAT_PASSIVE_WEAPON_MASTERY_MELEE_DMG = 343
const STAT_PASSIVE_WEAPON_MASTERY_MELEE_CRIT = 344
const STAT_PASSIVE_WEAPON_MASTERY_THROW_TH = 345
const STAT_PASSIVE_WEAPON_MASTERY_THROW_DMG = 346
const STAT_PASSIVE_WEAPON_MASTERY_THROW_CRIT = 347
const STAT_LAST_SENT_HP_PCT = 0x160

const PLR_EVENT_MODE_STEP = 0
const PLR_EVENT_MODE_END = 1
const PLR_EVENT_STAMINA = 3
const PLR_EVENT_IDLE = 11

const PLRMODE_NEUTRAL = 1
const PLRMODE_WALK = 2
const PLRMODE_RUN = 3
const PLRMODE_TOWN_NEUTRAL = 5
const PLRMODE_TOWN_WALK = 6
const PLRMODE_ATTACK1 = 7
const PLRMODE_BLOCK = 9

const UNITFLAG_IN_SKILL_ACTION = 0x00000040
const UNITFLAG_MODE_CHANGED_TICK = 0x00080000
const UNITFLAG_PER_TICK_SYNC_MASK = 0x00088511
const UNITFLAG2_CORPSE_SELECTABLE = 0x00020000

const INV_SIGNATURE_113C = 0x01020304
const INV_OFF_PGRIDS = 0x14
const INV_OFF_NGRIDS = 0x18
const INV_OFF_DWWEAPONID = 0x1c
const INVGRID_OFF_PPITEMS = 0x0c
const BODYLOC_COUNT_113C = 13
const BODYLOC_TORSO = 3
const BODYLOC_RARM = 4
const BODYLOC_LARM = 5
const ITYPE_WEAPON_113C = 45
const ITYPE_MELEE_WEAPON_113C = 46
const ITYPE_THROWING_WEAPON_113C = 48
const ITYPE_ANY_ARMOR_113C = 50
const ITEMDATA_OFF_DWFLAGS = 0x18
const ITEMFLAG_BROKEN_113C = 0x00000100
const ITEMFLAG_UNEQUIPPING_113C = 0x00004000
const LEVEL_OFF_DWLEVELNO = 0x1d0

/**
 * `D2Game:0x6FD2E628` (`g_ArmorDurabilityWeights113c`):
 * 7-entry `(bodyLoc, weight)` table scanned by `SUNITDMG_DrainItemDurability` (`0x6FCFEBC6..0x6FCFED1A`)
 * when a player defender takes melee/physical damage.
 */
const ARMOR_DURABILITY_WEIGHTS_113C: ReadonlyArray<{ readonly bodyLoc: number; readonly weight: number }> = [
  { bodyLoc: 1, weight: 3 }, // HEAD
  { bodyLoc: 3, weight: 5 }, // TORSO
  { bodyLoc: 4, weight: 4 }, // RARM
  { bodyLoc: 5, weight: 4 }, // LARM
  { bodyLoc: 8, weight: 2 }, // BELT
  { bodyLoc: 9, weight: 2 }, // FEET
  { bodyLoc: 10, weight: 2 }, // GLOVES
]

export interface D2ItemsTxtRecord113c {
  readonly classId: number
  readonly isWeapon: boolean
  readonly code: string
  readonly wclass: string
  readonly wType1: number
  readonly wType2: number
  readonly strBonus: number
  readonly dexBonus: number
  readonly bNoDurability: number
  readonly dwSpeed: number
}

let replayStackPtr113c = 0x7fb90000

export function hasHydratedItemTables113c(m: Memory113c): boolean {
  return (
    hasLoadedU32_113c(m, D2COMMON_SGPT_DATATABLES_VA_113C) &&
    m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) !== 0 &&
    hasLoadedU32_113c(m, 0x6fdefb94) &&
    m.u32(0x6fdefb94) !== 0 &&
    hasLoadedU32_113c(m, 0x6fdd908c) &&
    m.u32(0x6fdd908c) !== 0
  )
}

/**
 * Checks whether core `D2Common` item/grid/equiv tables are hydrated in memory (true in both full
 * snapshots and fresh bridge worlds hydrated via `hydrateD2GameMonsterTablesIntoMemory113c`),
 * without requiring the full-snapshot `Fog.#10209` IAT marker (`0x6FDD908C`).
 */
export function hasHydratedCoreItemTables113c(m: Memory113c): boolean {
  if (!hasLoadedU32_113c(m, D2COMMON_SGPT_DATATABLES_VA_113C)) return false
  const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  if (sgpt === 0) return false
  if (!hasLoadedU32_113c(m, 0x6fdd90b0)) return false
  const bitMasks = m.u32(0x6fdd90b0) >>> 0
  if (
    bitMasks === 0 ||
    !hasLoadedU32_113c(m, bitMasks) ||
    !hasLoadedU32_113c(m, (bitMasks + 31 * 4) >>> 0) ||
    (m.u32(bitMasks) >>> 0) !== 1 ||
    (m.u32((bitMasks + 31 * 4) >>> 0) >>> 0) !== 0x80000000
  ) {
    return false
  }
  if (!hasLoadedU32_113c(m, 0x6fdefb94) || (m.u32(0x6fdefb94) | 0) <= 0) return false
  if (!hasLoadedU32_113c(m, 0x6fdefb98)) return false
  const pItemsTxt = m.u32(0x6fdefb98) >>> 0
  if (pItemsTxt === 0 || !hasLoadedU32_113c(m, pItemsTxt)) return false
  if (!hasLoadedU32_113c(m, 0x6fdeff6c) || (m.u32(0x6fdeff6c) >>> 0) === 0) return false
  if (
    !hasLoadedByte113c(m, 0x6fded378) ||
    !hasLoadedByte113c(m, 0x6fded379) ||
    m.u8(0x6fded378) === 0 ||
    m.u8(0x6fded379) === 0
  ) {
    return false
  }
  if (!hasLoadedU32_113c(m, (sgpt + 0xbfc) >>> 0) || (m.u32((sgpt + 0xbfc) >>> 0) | 0) <= 0) {
    return false
  }
  if (!hasLoadedU32_113c(m, (sgpt + 0xc00) >>> 0) || (m.u32((sgpt + 0xc00) >>> 0) | 0) <= 0) {
    return false
  }
  if (!hasLoadedU32_113c(m, (sgpt + 0xc04) >>> 0)) return false
  const pEquivTable = m.u32((sgpt + 0xc04) >>> 0) >>> 0
  return pEquivTable !== 0 && hasLoadedU32_113c(m, pEquivTable)
}

/**
 * `@va D2Common:0x6FD74430` (`D2Common.#10744` `ITEMS_CheckItemTypeId`):
 * Delegates directly to canonical `ITEMS_CheckItemTypeIdMemPort113c` when `sgptDataTables` and
 * `D2ItemsTxt` are mapped; falls back to pure static closure only in bare unit tests.
 */
export function ITEMS_CheckItemTypeId113c(
  m: Memory113c,
  pItem: number,
  itemTypeId: number,
): number {
  if (hasHydratedCoreItemTables113c(m)) {
    return ITEMS_CheckItemTypeIdMemPort113c(m, pItem, itemTypeId)
  }
  if (pItem === 0 || m.get(pItem, D2UnitStrc.dwUnitType) !== UNIT_ITEM) return 0
  const { ancestorsByIndex } = getItemTypeClosurePure113c()
  const targetType = itemTypeId | 0
  if (targetType <= 0 || targetType >= ancestorsByIndex.length) return 0
  const rec = getItemsTxtRecordPure113c(m.get(pItem, D2UnitStrc.dwClassId))
  if (rec === null) return 0
  const set1 = ancestorsByIndex[rec.wType1]
  if (set1 !== undefined && set1.has(targetType)) return 1
  if (rec.wType2 > 0) {
    const set2 = ancestorsByIndex[rec.wType2]
    if (set2 !== undefined && set2.has(targetType)) return 1
  }
  return 0
}

/**
 * `@va D2Common:0x6FD73EF0` (`D2Common.#11006` `ITEMS_CheckNotBrokenOrUnequipping`):
 * Returns `0` if `pItem == 0`, `1` if `pItem->dwUnitType != UNIT_ITEM` (`0x6FD73EFD: jne 0x6FD73F26`),
 * and for `UNIT_ITEM` returns `1` iff `pItemData == 0` or `(pItemData->dwFlags (+0x18) & 0x4100) == 0`.
 */
export function ITEMS_CheckNotBrokenOrUnequipping113c(m: Memory113c, pItem: number): number {
  hitD2CommonVa113c(0x6FD73EF0)
  if (pItem === 0) return 0
  if (m.get(pItem, D2UnitStrc.dwUnitType) !== UNIT_ITEM) return 1
  const pItemData = m.get(pItem, D2UnitStrc.pUnitData)
  if (pItemData !== 0) {
    const flags = m.u32(pItemData + ITEMDATA_OFF_DWFLAGS)
    if ((flags & (ITEMFLAG_BROKEN_113C | ITEMFLAG_UNEQUIPPING_113C)) !== 0) return 0
  }
  return 1
}

export const DATATABLES_OFF_MONSTATS_COUNT_113C = 0x0a80
export const STATLIST_FLAG_EXTENDED_113C = 0x80000000

/**
 * `@va D2Common:0x6FD80530` (`D2Common.#10747` `UNITS_CanDualWield`):
 * Returns `1` for Player Barbarian (`4`) / Assassin (`6`) or Monster Shadow Warrior (`417`) / Shadow Master (`418`)
 * when `0 <= classId < sgptDataTables->nMonStatsCount` (`0x6FDE9E1C` -> `+0xA80`).
 */
export function UNITS_CanDualWield113c(m: Memory113c, pUnit: number): number {
  hitD2CommonVa113c(0x6FD80530)
  if (pUnit === 0) return 0
  const uType = m.get(pUnit, D2UnitStrc.dwUnitType)
  const classId = m.get(pUnit, D2UnitStrc.dwClassId) | 0
  if (uType === UNIT_PLAYER) {
    return classId === 4 || classId === 6 ? 1 : 0
  }
  if (uType === UNIT_MONSTER) {
    if (classId < 0) return 0
    const pDataTables = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C)
    const monStatsCount = m.u32(pDataTables + DATATABLES_OFF_MONSTATS_COUNT_113C) | 0
    if (classId >= monStatsCount) return 0
    return classId >= 417 && classId <= 418 ? 1 : 0
  }
  return 0
}

/**
 * `@va D2Common:0x6FD9DE40` (`D2Common.#10397` `SKILLS_GetFlags`):
 * Returns `pSkill->dwFlags (+0x0C)` (`0` if `pSkill == 0`).
 */
export function SKILLS_GetFlags113c(m: Memory113c, pSkill: number): number {
  hitD2CommonVa113c(0x6FD9DE40)
  if (pSkill === 0) return 0
  return m.u32(pSkill + 0x0c)
}

/**
 * `@va D2Common:0x6FD87F80` (`STATLIST_FindSubListByStateAndFlags`, `__fastcall (ecx = pStatListEx, edx = stateId)`):
 * Returns `0` if `pStatListEx == 0`, `stateId == 0`, or `(pStatListEx->dwFlags (+0x10) & 0x80000000) == 0`;
 * otherwise walks `pMyLastList (+0x3C)` then `pMyStats (+0x40)` via `pPrevLink (+0x2C)` and returns the first
 * sublist with `dwStateNo (+0x14) == stateId` (`0` if not found).
 */
export function STATLIST_FindSubListByStateAndFlags113c(
  m: Memory113c,
  pStatListEx: number,
  stateId: number,
): number {
  hitD2CommonVa113c(0x6FD87F80)
  if (pStatListEx === 0 || stateId === 0) return 0
  if ((m.get(pStatListEx, D2StatListStrc.dwFlags) & STATLIST_FLAG_EXTENDED_113C) === 0) {
    return 0
  }
  const target = stateId >>> 0
  for (
    let sub = m.get(pStatListEx, D2StatListExStrc.pMyLastList);
    sub !== 0;
    sub = m.get(sub, D2StatListStrc.pPrevLink)
  ) {
    if (m.get(sub, D2StatListStrc.dwStateNo) === target) return sub
  }
  for (
    let sub = m.get(pStatListEx, D2StatListExStrc.pMyStats);
    sub !== 0;
    sub = m.get(sub, D2StatListStrc.pPrevLink)
  ) {
    if (m.get(sub, D2StatListStrc.dwStateNo) === target) return sub
  }
  return 0
}

const D2GAME_FP_REMOVE_BSS_GUARDS_113C = [
  0x6fd31f90,
  0x6fd18d10,
  0x6fd31c3c,
  0x6fd31c20,
  0x6fd31c1c,
  0x6fd286a0,
  0x6fd31d14,
] as const

function isByteKnownInMemReplay113c(m: Memory113c, va: number): boolean {
  const known = (m as unknown as { known?: Map<number, Uint8Array> }).known
  if (known !== undefined) {
    for (let i = 0; i < 4; i++) {
      const a = (va + i) >>> 0
      const kp = known.get(a >>> 12)
      if (kp === undefined || kp[a & 0xfff] === 0) return false
    }
    return true
  }
  const sm = m as { hasByte?: (addr: number) => boolean }
  if (typeof sm.hasByte === 'function') {
    return sm.hasByte(va >>> 0)
  }
  return true
}

export function dispatchKernelCustomStatListRemoveProc113c(
  m: Memory113c,
  fpRemove: number,
  pUnit: number,
  stateNo: number,
  pStatList: number,
): void {
  const fn = fpRemove >>> 0
  if (fn === 0) return
  if (
    fn !== 0x6fc2c000 &&
    fn !== 0x6fc47190 &&
    fn !== 0x6fc58e60 &&
    fn !== 0x6fc62290 &&
    fn !== 0x6fc622b0 &&
    fn !== 0x6fc64a60 &&
    fn !== 0x6fc6eb90 &&
    fn !== 0x6fc6ebe0 &&
    fn !== 0x6fc70130 &&
    fn !== 0x6fc8a900 &&
    fn !== 0x6fc8a930 &&
    fn !== 0x6fcb0f00 &&
    fn !== 0x6fcb0f10 &&
    fn !== 0x6fcb14f0 &&
    fn !== 0x6fcb8450 &&
    fn !== 0x6fcb85d0 &&
    fn !== 0x6fcb8950 &&
    fn !== 0x6fcbf7a0 &&
    fn !== 0x6fceb1a0 &&
    fn !== 0x6fcfb4c0 &&
    fn !== 0x6fcfbd90
  ) {
    throw new Error(
      `dispatchKernelCustomStatListRemoveProc113c: unknown fpRemove VA 0x${fn.toString(16)}`,
    )
  }
  const unit = pUnit >>> 0
  if (unit === 0) return
  if (
    (fn === 0x6fc2c000 ||
      fn === 0x6fc47190 ||
      fn === 0x6fc622b0 ||
      fn === 0x6fc70130 ||
      fn === 0x6fc8a900 ||
      fn === 0x6fc8a930 ||
      fn === 0x6fcbf7a0) &&
    (!isByteKnownInMemReplay113c(m, (unit + 0x80) >>> 0) || m.u32((unit + 0x80) >>> 0) === 0)
  ) {
    return
  }
  if (
    (fn === 0x6fc6eb90 ||
      fn === 0x6fc6ebe0 ||
      fn === 0x6fcb14f0 ||
      fn === 0x6fcb8950 ||
      fn === 0x6fcfbd90) &&
    !isByteKnownInMemReplay113c(m, (unit + 0x80) >>> 0)
  ) {
    return
  }
  if (
    (fn === 0x6fc2c000 ||
      fn === 0x6fc64a60 ||
      fn === 0x6fc70130 ||
      fn === 0x6fc8a900 ||
      fn === 0x6fc8a930 ||
      fn === 0x6fcb8450 ||
      fn === 0x6fcb85d0 ||
      fn === 0x6fcbf7a0 ||
      fn === 0x6fcfb4c0 ||
      fn === 0x6fcfbd90) &&
    (!isByteKnownInMemReplay113c(m, D2COMMON_SGPT_DATATABLES_VA_113C) ||
      m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) === 0)
  ) {
    return
  }
  const savedBssVals = [0, 0, 0, 0, 0, 0, 0]
  const savedBssLoaded = [false, false, false, false, false, false, false]
  for (let i = 0; i < D2GAME_FP_REMOVE_BSS_GUARDS_113C.length; i++) {
    const addr = D2GAME_FP_REMOVE_BSS_GUARDS_113C[i]!
    if (isByteKnownInMemReplay113c(m, addr)) {
      savedBssLoaded[i] = true
      savedBssVals[i] = m.u32(addr) >>> 0
    }
  }
  const sm = m as SparseMemory113c
  const st = stateNo | 0
  const sub = pStatList >>> 0
  try {
    switch (fn) {
      case 0x6fc2c000:
        STATES_OnRemoveImpregnatedSpawn_6FC2C000_113c(m, unit, st, sub)
        break
      case 0x6fc47190:
        STATES_OnSkillStateRemovedRefreshAnim_6FC47190_113c(sm, unit, st, sub)
        break
      case 0x6fc58e60:
        MISSILE_ClearStateGfxRemoveProc113c(m, unit, st, sub)
        break
      case 0x6fc62290:
        SKILLS_StatListExpireClearState_6FC62290_113c(m, unit, st, sub)
        break
      case 0x6fc622b0:
        STATES_OnBuffStateRemovedRefreshAnim_6FC622B0_113c(sm, unit, st, sub)
        break
      case 0x6fc64a60:
        STATES_OnTransformStateRemoved_6FC64A60_113c(sm, unit, st, sub)
        break
      case 0x6fc6eb90:
        SKILLS_OnCurseExpireResetAlignmentA_6FC6EB90_113c(m, unit, st, sub)
        break
      case 0x6fc6ebe0:
        SKILLS_OnCurseExpireResetAlignmentB_6FC6EBE0_113c(m, unit, st, sub)
        break
      case 0x6fc70130:
        STATES_OnStateRemovedResetMonsterAi_6FC70130_113c(m, unit, st, sub)
        break
      case 0x6fc8a900:
        OBJ_OnStaminaShrineStateRemoved_6FC8A900_113c(sm, unit, st, sub)
        break
      case 0x6fc8a930:
        SHRINES_OnShrineStateRemoved_6FC8A930_113c(sm, unit, st, sub)
        break
      case 0x6fcb0f00:
        STATES_ClearGfxStateFlagCallback_6FCB0F00_113c(m, unit, st, sub)
        break
      case 0x6fcb0f10:
        STATES_ClearGfxStateFlagAndSetUpdate40_6FCB0F10_113c(m, unit, st, sub)
        break
      case 0x6fcb14f0:
        SKILLS_RestoreConvertedMonsterAlignmentAndStats_6FCB14F0_113c(sm, unit, st, sub)
        break
      case 0x6fcb8450:
        STATES_RemoveMorphStateAndClampVitals_6FCB8450_113c(sm, unit, st, sub)
        break
      case 0x6fcb85d0:
        STATES_RemoveFreezeOrShatterStateCallback_6FCB85D0_113c(m, unit, st, sub)
        break
      case 0x6fcb8950:
        SKILLS_RestoreMindBlastConvertedMonster_6FCB8950_113c(sm, unit, st, sub)
        break
      case 0x6fcbf7a0:
        STATES_OnTimedStateRemoved113c(m, unit, st, sub)
        break
      case 0x6fceb1a0:
        STATES_ClearGfxStateFlag_6FCEB1A0_113c(m, unit, st, sub)
        break
      case 0x6fcfb4c0:
        SUNITDMG_OnFreezeStateExpiredCallback_6FCFB4C0_113c(m, unit, st, sub)
        break
      case 0x6fcfbd90:
        SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c(m, unit, st, sub)
        break
    }
  } finally {
    for (let i = 0; i < D2GAME_FP_REMOVE_BSS_GUARDS_113C.length; i++) {
      if (!savedBssLoaded[i] || savedBssVals[i] === 0) continue
      const addr = D2GAME_FP_REMOVE_BSS_GUARDS_113C[i]!
      const cur = m.u32(addr) >>> 0
      if (cur === 0 || (addr === 0x6fd31f90 && cur < savedBssVals[i]!)) {
        m.setU32(addr, savedBssVals[i]!)
      }
    }
  }
}

let kernelRuntimeHooksRegistered113c = false

export function ensureKernelRuntimeHooksRegistered113c(): void {
  if (kernelRuntimeHooksRegistered113c) return
  kernelRuntimeHooksRegistered113c = true
  registerInventoryCheckNotBrokenHook113c(ITEMS_CheckNotBrokenOrUnequipping113c)
  registerUnitCanDualWieldHook113c(UNITS_CanDualWield113c)
  registerStatListFindSubListHook113c(STATLIST_FindSubListByStateAndFlags113c)
  registerStatListRemoveProcHook113c(dispatchKernelCustomStatListRemoveProc113c)
  registerMonsterModeKnockbackHook113c((m, pGame, pModeChangeArgs) =>
    MONSTER_ModeChangeKnockback_6FC95160_113c(m, pGame, pModeChangeArgs),
  )
  registerArenaGetFlagsHook113c((m, pPlayer) => ARENA_GetPlayerArenaFlags113c(m, pPlayer))
  registerSendPacket10BHook113c((m, wStatId, pClient, bPacketId, dwUnitGuid, dwStatVal) =>
    NET_SendPacket10B_UnitByteStat_6FCAB9B0_113c(
      m,
      wStatId,
      pClient,
      bPacketId,
      dwUnitGuid,
      dwStatVal,
    ),
  )
  registerSecondaryTargetSpotObjectHook113c((m, pUnit, pGame) =>
    OBJECTS_TrySpawnTargetSpotObject67_6FC50E50_113c(m, pUnit, pGame),
  )
  registerQuestDefaultSeqFilterHook113c((m, pRefQuest, onChain) =>
    QUESTS_DefaultSequenceFilter_6FC7AFB0_113c(m as SparseMemory113c, pRefQuest, (m2, pChained) =>
      onChain(m2, pChained),
    ),
  )
  registerUnitEnterClientRoomSyncHook113c((m, pClient, pUnit, pGame) => {
    UNIT_SendFullUnitSyncToClient113c(m, pClient, pUnit, 0, undefined, pGame)
  })
  registerMonsterCorpseNoDrawKillHook113c(SUNITDMG_ExecuteDeferredDeathDelayKill113c)
}

/**
 * `@va D2Game:0x6FC572C0` (`PLAYER_GetEquippedWeapon`):
 * Delegates directly to canonical `INVENTORY_GetActiveWeaponMemPort113c` (`0x6FD70700`),
 * `UNITS_CanDualWield113c` (`0x6FD80530`), `SKILLS_GetUsedSkillMemPort113c` (`0x6FD803A0`),
 * `INVENTORY_GetWeaponByHandSlotMemPort113c` (`0x6FD70830`), and `ITEMS_CheckItemTypeIdMemPort113c` (`0x6FD74430`).
 */
export function PLAYER_GetEquippedWeapon113c(m: Memory113c, pUnit: number): number {
  hitD2GameVa113c(0x6FC572C0)
  if (pUnit === 0) return 0
  const pInv = m.get(pUnit, D2UnitStrc.pInventory)
  if (pInv === 0) return 0
  if (!hasHydratedCoreItemTables113c(m)) {
    const pGrids = m.u32(pInv + INV_OFF_PGRIDS) >>> 0
    if (pGrids === 0) return 0
    const ppItems = m.u32(pGrids + INVGRID_OFF_PPITEMS) >>> 0
    if (ppItems === 0) return 0
    const pRight = m.u32(ppItems + BODYLOC_RARM * 4) >>> 0
    if (
      pRight !== 0 &&
      ITEMS_CheckNotBrokenOrUnequipping113c(m, pRight) !== 0 &&
      ITEMS_CheckItemTypeId113c(m, pRight, ITYPE_WEAPON_113C) !== 0
    ) {
      return pRight
    }
    const pLeft = m.u32(ppItems + BODYLOC_LARM * 4) >>> 0
    if (
      pLeft !== 0 &&
      ITEMS_CheckNotBrokenOrUnequipping113c(m, pLeft) !== 0 &&
      ITEMS_CheckItemTypeId113c(m, pLeft, ITYPE_WEAPON_113C) !== 0
    ) {
      return pLeft
    }
    return 0
  }
  const savedSp = replayStackPtr113c
  replayStackPtr113c = (savedSp + 12) >>> 0
  let pDefault = 0
  try {
    m.setU32(savedSp, 0)
    m.setU32((savedSp + 4) >>> 0, 0)
    m.setU32((savedSp + 8) >>> 0, 0)
    INVENTORY_GetActiveWeaponMemPort113c(m, pInv, savedSp, (savedSp + 4) >>> 0, (savedSp + 8) >>> 0)
    pDefault = m.u32(savedSp) >>> 0
  } finally {
    replayStackPtr113c = savedSp
  }
  if (UNITS_CanDualWield113c(m, pUnit) === 0) return pDefault
  const pUsedSkill = SKILLS_GetUsedSkillMemPort113c(m, pUnit)
  if (pUsedSkill === 0) return pDefault
  const pSkillsTxt = m.u32(pUsedSkill)
  if (pSkillsTxt === 0) return pDefault

  const weapSel = m.u8(pSkillsTxt + 0x168)
  let pChosen = 0
  if (weapSel === 1) {
    pChosen = INVENTORY_GetWeaponByHandSlotMemPort113c(m, pInv, 6)
  } else if (weapSel === 2) {
    const useRight = (SKILLS_GetFlags113c(m, pUsedSkill) & 0x2000) !== 0
    const pLeft = INVENTORY_GetWeaponByHandSlotMemPort113c(m, pInv, 5)
    const pRight = INVENTORY_GetWeaponByHandSlotMemPort113c(m, pInv, 6)
    if (pLeft === 0 || ITEMS_CheckItemTypeIdMemPort113c(m, pLeft, ITYPE_WEAPON_113C) === 0) {
      pChosen = pRight
    } else if (
      pRight === 0 ||
      ITEMS_CheckItemTypeIdMemPort113c(m, pRight, ITYPE_WEAPON_113C) === 0
    ) {
      pChosen = pLeft
    } else {
      pChosen = useRight ? pRight : pLeft
    }
  } else if (weapSel === 3) {
    const frameIdx = (m.u32(pUnit + 0x38) | 0) >> 8
    pChosen = INVENTORY_GetWeaponByHandSlotMemPort113c(m, pInv, (frameIdx & 1) !== 0 ? 6 : 5)
  } else if (weapSel === 4) {
    pDefault = 0
    pChosen = 0
  } else {
    pChosen = INVENTORY_GetWeaponByHandSlotMemPort113c(m, pInv, 5)
    if (pChosen === 0 || ITEMS_CheckItemTypeIdMemPort113c(m, pChosen, ITYPE_WEAPON_113C) === 0) {
      pChosen = INVENTORY_GetWeaponByHandSlotMemPort113c(m, pInv, 6)
    }
  }

  if (
    ITEMS_CheckItemTypeIdMemPort113c(m, pChosen, ITYPE_WEAPON_113C) !== 0 &&
    ITEMS_CheckNotBrokenOrUnequipping113c(m, pChosen) !== 0
  ) {
    return pChosen
  }
  return pDefault
}

/**
 * `@va D2Common:0x6FD8C390` (`D2Common.#10057` `DUNGEON_CheckRoomIsTown` -> `0x6FD7D320`):
 * Delegates directly to canonical `DUNGEON_CheckRoomIsTownMemPort113c`.
 */
export function DUNGEON_CheckRoomIsTown113c(m: Memory113c, pRoom: number): number {
  if (pRoom === 0) return 0
  const pRoomEx = m.get(pRoom, D2ActiveRoomStrc.pRoomEx)
  if (pRoomEx === 0) return 0
  const pLevel = m.get(pRoomEx, D2RoomExStrc.pLevel)
  if (pLevel === 0) return 0
  return DUNGEON_CheckRoomIsTownMemPort113c(m, pRoom)
}

function getCharStatsByClassId113c(classId: number): CharStatsPure113c {
  return getCharStatsPure113c(classId)
}

/** `[phase, evType, unitType, unitId, animMode]` record emitted in `a1c-ord-f785.ndjson.gz`. */
export type OrdEventTuple113c = readonly [
  phase: number,
  evType: number,
  unitType: number,
  unitId: number,
  animMode: number,
]

export interface MemdumpBlock113c {
  readonly n: string
  readonly a: number
  readonly h: string
}

export interface MemdumpUnitEntry113c {
  readonly type: number
  readonly id: number
  readonly blocks: readonly MemdumpBlock113c[]
}

export interface MemdumpSnapshot113c {
  readonly frame: number
  readonly mem: readonly MemdumpUnitEntry113c[]
}

export interface SlicePathCollisionGrid113c {
  get(x: number, y: number): number
  set(x: number, y: number, value: number): void
}

export interface MutablePathRoom113c {
  readonly ptr: number
  readonly subX: number
  readonly subY: number
  readonly subW: number
  readonly subH: number
  readonly isTown: boolean
  adjacentRooms: readonly unknown[]
  readonly grid: SlicePathCollisionGrid113c
}

export interface MutablePathUnit113c {
  readonly pUnit: number
  readonly pPath: number
  readonly dwUnitType: number
  readonly dwClassId: number
  readonly dwUnitId: number
  dwAnimMode: number
  dwFlags: number
  dwFlagEx: number
  readonly pDynamicPath?: unknown
  readonly pStaticPath?: unknown
  readonly objectTxt?: unknown
}

export interface FallenSliceWorld113c {
  readonly m: Memory113c
  readonly pGame: number
  readonly pTimer: number
  hasFullDrlg?: boolean
  readonly playerKillsById?: Map<number, number>
  readonly dirtyKillPlayerIds?: Set<number>
  readonly unitsByKey: Map<string, number>
  readonly monsterById: Map<number, number>
  readonly playerById: Map<number, number>
  readonly clientById?: ReadonlyMap<number, number>
  readonly pathUnitByPtr: Map<number, MutablePathUnit113c>
  readonly roomByPtr: Map<number, MutablePathRoom113c>
  readonly minionIdsByLeaderId: Map<number, number[]>
  readonly lastFrameOrd: OrdEventTuple113c[]
  readonly lastFrameDmg: Array<{
    readonly att: readonly [number, number]
    readonly def: readonly [number, number]
    readonly ret: number
  }>
  onTownNpcAi?: (world: MonsterSliceWorldLike113c, pMonster: number) => void
  onRogueTownAi?: (world: MonsterSliceWorldLike113c, pMonster: number) => void
  onNecroPetAi?: (world: MonsterSliceWorldLike113c, pMonster: number) => void
  onMonsterDropItems?: (world: MonsterSliceWorldLike113c, pMonster: number, pKiller: number) => void
  onHireableAiThink?: (world: MonsterSliceWorldLike113c, pMonster: number) => void
  onMonsterStartSkillMode?: (m: Memory113c, pGame: number, pMonster: number) => void
  onApplyHireableVelocityOverride?: (m: Memory113c, pMonster: number, pAiCtrl: number) => boolean
  onMonsterExpireDeathSubLists?: (m: Memory113c, pMonster: number) => void
  onUnitEnteredClientRoom?: (m: Memory113c, pGame: number, pUnit: number, pClient: number) => void
  findAlliedMonsterTarget?: (
    m: Memory113c,
    pGame: number,
    pMonster: number,
  ) => { pTarget: number; distance: number; inMeleeRange: number }
  onTownNpcThink?: (
    world: MonsterSliceWorldLike113c,
    pMonster: number,
    pfnThink: number,
    pAiTickParam: number,
  ) => boolean
  onMonsterAwardKillExp?: (
    world: MonsterSliceWorldLike113c,
    pMonster: number,
    pKiller: number,
    row: MonStatsRow113c,
  ) => void
  onMonsterArenaKillScore?: (
    world: MonsterSliceWorldLike113c,
    pMonster: number,
    pKiller: number,
  ) => void
}

function unitKey(type: number, id: number): string {
  return `${type}:${id}`
}

function decodeHexBytes113c(hex: string): Uint8Array {
  const len = hex.length >>> 1
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function stepUnitSeed(m: Memory113c, pUnit: number): D2SeedStrc {
  const s = UNITS_GetSeed113c(m, pUnit)
  seedNext(s)
  UNITS_SetSeed113c(m, pUnit, s.lo, s.hi)
  return s
}

function rollUnitLimited(m: Memory113c, pUnit: number, limit: number): number {
  const s = UNITS_GetSeed113c(m, pUnit)
  const v = seedRoll(s, limit)
  UNITS_SetSeed113c(m, pUnit, s.lo, s.hi)
  return v
}

function writeUnitAnimState113c(
  m: Memory113c,
  pUnit: number,
  dwFrame0x40: number,
  dwFrame0x44: number,
  dwFrameCount0x48: number,
  wAnimSpeed: number,
  wActionFrame: number,
): void {
  m.setU32(pUnit + 0x40, dwFrame0x40 >>> 0)
  m.setU32(pUnit + 0x44, dwFrame0x44 >>> 0)
  m.setU32(pUnit + 0x48, dwFrameCount0x48 >>> 0)
  m.set(pUnit, D2UnitStrc.wAnimSpeed, wAnimSpeed & 0xffff)
  m.set(pUnit, D2UnitStrc.wActionFrame, wActionFrame & 0xffff)
}

export function ensureSliceWorldPathMemory113c(world: FallenSliceWorld113c): void {
  const { m } = world
  ensureD2CommonPathGlobals113c(m)
  for (const [rPtr, roomObj] of world.roomByPtr) {
    if (m.u32((rPtr + 0x20) >>> 0) === 0) {
      bindRoomCollisionGrid113c(
        m,
        rPtr,
        roomObj.subX,
        roomObj.subY,
        roomObj.subW,
        roomObj.subH,
        (x, y) => roomObj.grid.get(x, y),
      )
    }
  }
}

export function syncDynamicPathFromMem113c(
  world: FallenSliceWorld113c,
  pu: MutablePathUnit113c,
): void {
  const { m } = world
  pu.dwAnimMode = m.get(pu.pUnit, D2UnitStrc.dwAnimMode)
  pu.dwFlags = m.get(pu.pUnit, D2UnitStrc.dwFlags)
  pu.dwFlagEx = m.get(pu.pUnit, D2UnitStrc.dwFlags2)
}

export function syncDynamicPathToMem113c(
  world: FallenSliceWorld113c,
  pu: MutablePathUnit113c,
): void {
  const { m } = world
  m.set(pu.pUnit, D2UnitStrc.dwFlags, pu.dwFlags >>> 0)
  m.set(pu.pUnit, D2UnitStrc.dwFlags2, pu.dwFlagEx >>> 0)
}

export function getUnitPosSubtile113c(m: Memory113c, pUnit: number): { x: number; y: number } {
  const pPath = m.get(pUnit, D2UnitStrc.pPath)
  if (pPath === 0) return { x: 0, y: 0 }
  return {
    x: m.get(pPath, D2DynamicPathStrc.wPosX),
    y: m.get(pPath, D2DynamicPathStrc.wPosY),
  }
}

function getMonStatsRow113c(m: Memory113c, pMonster: number): MonStatsRow113c {
  const classId = m.get(pMonster, D2UnitStrc.dwClassId) >>> 0
  const row = getMonStatsRowByClassId113c(classId)
  if (row === undefined) {
    throw new RangeError(`Missing MonStats.bin row for classId=${classId}`)
  }
  return row
}

/**
 * Difficulty index resolution (`0x6FC94EA4` inside `MONSTER_StartNeutral` `0x6FC94E60`):
 * Classic (`bExpansion == 0 && dwGameType == 0`) uses column `0` for `aidel`/`aidist`/`aip` tables;
 * Expansion clamps `nDifficulty` into `0..2`.
 */
export function getDifficultyIdx113c(m: Memory113c, pGame: number): 0 | 1 | 2 {
  const d = m.get(pGame, D2GameStrc.nDifficulty) & 0xff
  return d >= 2 ? 2 : d === 1 ? 1 : 0
}

function hasHydratedAnimDataTable113c(m: Memory113c): boolean {
  try {
    return m.u32(0x6fdf0b4c) !== 0
  } catch {
    return false
  }
}

/**
 * `@va D2Game:0x6FCFF7B0` (`SUNIT_ScheduleModeAnimEvents`):
 * Exact x86 fixed-point animation event scheduler reading `pUnit->pAnimData (+0x50)`,
 * `UNITS_GetAnimStartFrame113c(pUnit)`, `wAnimSpeed (+0x4C)`, and `dwFrameCount (+0x48)`.
 */
function SUNIT_ScheduleUnitModeAnimEventsFromMem113c(
  m: Memory113c,
  pGame: number,
  pUnit: number,
  evStepType: number,
  evEndType: number,
): number {
  return SUNIT_ScheduleModeAnimEvents113c(m, pGame, pUnit, evStepType, evEndType)
}

let inMonsterSeqStartDepth113c = 0

function preserveMonsterSameRoomCoordNode113c<T>(
  m: Memory113c,
  pUnit: number,
  fn: () => T,
  preserveCoord = true,
): T {
  const isMon = pUnit !== 0 && (m.u32(pUnit >>> 0) | 0) === UNIT_MONSTER
  const pMonData = isMon ? (m.u32((pUnit + 0x14) >>> 0) >>> 0) : 0
  const coordBefore = preserveCoord && pMonData !== 0 ? (m.u32((pMonData + 0x50) >>> 0) >>> 0) : 0
  const roomBefore = coordBefore !== 0 ? (UNITS_GetRoom113c(m, pUnit) >>> 0) : 0
  const res = fn()
  if (isMon) {
    if (
      preserveCoord &&
      coordBefore !== 0 &&
      roomBefore !== 0 &&
      (UNITS_GetRoom113c(m, pUnit) >>> 0) === roomBefore
    ) {
      const mdAfter = m.u32((pUnit + 0x14) >>> 0) >>> 0
      if (mdAfter !== 0 && m.u32((mdAfter + 0x50) >>> 0) === 0) {
        m.setU32((mdAfter + 0x50) >>> 0, coordBefore)
      }
    }
  }
  return res
}

function startMonsterModeFromBridge113c(
  world: FallenSliceWorld113c,
  pUnit: number,
  mode: number,
  pTargetUnit: number,
  targetX: number,
  targetY: number,
  pathTypeArg?: number,
  bClearUsedSkill?: number,
  modeChangeExtra?: MonsterModeChangeExtra113c,
): boolean {
  const ptArg = pathTypeArg !== undefined ? pathTypeArg | 0 : 0
  if ((mode | 0) === 14) {
    if (pTargetUnit === 0 && targetX === 0 && targetY === 0) {
      const pMonData = world.m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
      const pAiCtrl = pMonData !== 0 ? (world.m.get(pMonData, D2MonsterDataStrc.pAiControl) >>> 0) : 0
      if (pAiCtrl !== 0 && (world.m.get(pAiCtrl, D2AiControlStrc.dwPathTypeOverride) | 0) === 0) {
        world.m.set(pAiCtrl, D2AiControlStrc.dwPathTypeOverride, 0x64)
      }
    }
    inMonsterSeqStartDepth113c++
    try {
      return preserveMonsterSameRoomCoordNode113c(
        world.m,
        pUnit,
        () =>
          MONSTER_StartMode113c(
            world,
            pUnit,
            mode,
            pTargetUnit,
            targetX,
            targetY,
            ptArg,
            bClearUsedSkill,
            1,
            false,
            modeChangeExtra,
          ),
        world.hasFullDrlg === true,
      )
    } finally {
      inMonsterSeqStartDepth113c--
    }
  }
  // D2Game:0x6FC95FC4..0x6FC95FD8: MONSTER_StartMode113c clears pUsedSkill iff bClearUsedSkill != 0 && actualMode == mode
  return preserveMonsterSameRoomCoordNode113c(
    world.m,
    pUnit,
    () =>
      MONSTER_StartMode113c(
        world,
        pUnit,
        mode,
        pTargetUnit,
        targetX,
        targetY,
        ptArg,
        bClearUsedSkill,
        1,
        false,
        modeChangeExtra,
      ),
    world.hasFullDrlg === true,
  )
}

let inDeferMonsterQuestKillDepth113c = 0

function killMonsterWithQuestAfterDeath113c(
  world: FallenSliceWorld113c,
  pMonster: number,
  pKiller: number,
  bUpdatePetKill = 1,
): void {
  const { m, pGame } = world
  // D2Game:0x6FCFEF35..0x6FCFEF55 (`SUNITDMG_KillUnit` `0x6FCFEEE0`):
  // Before entering `MONMODE_DEATH` (`0x6FC95E10` -> `0x6FC96270`), if `bUpdatePetKill != 0`
  // and the killed monster has a player pack leader (`AIGENERAL_GetPackLeaderUnit`), notify
  // pet/merc death (`0x6FCB8120`: sets merc pet-node dead flag + sends `S2C 0x9B`, unsummons
  // non-merc pets, and broadcasts `S2C 0x7A`).
  if (bUpdatePetKill !== 0) {
    notifyPetOrMercKilledIfPlayerOwned113c(m, pGame, pMonster)
  }
  // 0x6FC95423..0x6FC9543F: monsters with MonStats2.deadCol (bit 0x13, e.g. Duriel cls=211)
  // retain their living collision footprint on death instead of calling PATH_MarkUnitDeadCollision(pUnit, 1).
  const keepDeadCol =
    pMonster !== 0 &&
    isSgptDataTablesLoaded113c(m) &&
    MONSTATS2_CheckFlagBit113c(m, m.get(pMonster, D2UnitStrc.dwClassId) | 0, 0x13) !== 0
  if (keepDeadCol) {
    setSkipDeadCollisionUnit113c(pMonster)
  }
  inDeferMonsterQuestKillDepth113c++
  try {
    MONSTER_StartDeath113c(world, pMonster, pKiller)
  } finally {
    inDeferMonsterQuestKillDepth113c--
    if (keepDeadCol) {
      setSkipDeadCollisionUnit113c(0)
    }
  }
  if (pMonster === 0) {
    return
  }
  if (((m.u32((pMonster + 0xc4) >>> 0) >>> 31) & 1) === 0) {
    let pQuestKiller = 0
    if (pKiller !== 0) {
      if (m.get(pKiller, D2UnitStrc.dwUnitType) === UNIT_PLAYER) {
        pQuestKiller = pKiller
      } else {
        pQuestKiller = resolveKillerPlayerForMonsterDeathK3_113c(m, pGame, pKiller)
      }
    }
    if (pQuestKiller !== 0) {
      QUESTS_OnMonsterKill113c(m, pGame, pQuestKiller, pMonster)
    }
  }
  // D2Game:0x6FCFF01E..0x6FCFF05D: barricade door monsters (0x1B0=432, 0x1B1=433 with MonStats2 flag 0x12)
  // transition their co-located door object (0x23B=571, 0x23C=572) to OBJMODE_OPENED (2) via 0x6FCFAB00.
  if (isSgptDataTablesLoaded113c(m)) {
    const cid = m.u32((pMonster + 0x04) >>> 0) | 0
    if (MONSTATS2_CheckFlagBit113c(m, cid, 0x12) !== 0) {
      if (cid === 0x1b0) {
        SUNITDMG_OpenMatchingObjectAtUnitPos_6FCFAB00_113c(m as SparseMemory113c, pMonster, 0x23b)
      } else if (cid === 0x1b1) {
        SUNITDMG_OpenMatchingObjectAtUnitPos_6FCFAB00_113c(m as SparseMemory113c, pMonster, 0x23c)
      }
    }
  }
}

/**
 * Authoritative 1.13c monster kill entrypoint for admin/host actions: runs the exact
 * `MONSTER_StartDeath113c` -> `MONSTER_DropDeathItems_6FC95900_113c` + EXP + quest pipeline.
 * When `triggerDrops === false`, sets stock `UNITFLAG_NODROP (0x20000)` before killing.
 */
export function SUNIT_KillMonsterWithDrops113c(
  world: FallenSliceWorld113c,
  pMonster: number,
  pKiller: number,
  triggerDrops = true,
): { readonly killed: boolean; readonly droppedItemCount: number } {
  const { m, pGame } = world
  const mon = pMonster >>> 0
  if (mon === 0 || pGame === 0) {
    return { killed: false, droppedItemCount: 0 }
  }
  if ((m.get(mon, D2UnitStrc.dwUnitType) >>> 0) !== UNIT_MONSTER) {
    return { killed: false, droppedItemCount: 0 }
  }
  const curMode = m.get(mon, D2UnitStrc.dwAnimMode) | 0
  if (curMode === 0 || curMode === 12) {
    return { killed: false, droppedItemCount: 0 }
  }
  attachSliceWorldCallbacks113c(world)
  bindK2KernelGlobals113c(m)
  const beforeItemId = m.u32((pGame + 0xa0) >>> 0) >>> 0
  if (!triggerDrops) {
    const curFlags = m.get(mon, D2UnitStrc.dwFlags) >>> 0
    m.set(mon, D2UnitStrc.dwFlags, (curFlags | 0x20000) >>> 0)
  }
  STATLIST_SetUnitStat113c(m, mon, 6, 0, 0)
  killMonsterWithQuestAfterDeath113c(world, mon, pKiller >>> 0, 0)
  const afterItemId = m.u32((pGame + 0xa0) >>> 0) >>> 0
  const droppedItemCount = afterItemId >= beforeItemId ? (afterItemId - beforeItemId) >>> 0 : 0
  return { killed: true, droppedItemCount }
}

/**
 * Flushes pending room/unit update packets (`S2C 0x69` monster death, `S2C 0x9C` drops, etc.) to
 * all linked state-4 clients and clears per-tick sync flags WITHOUT advancing `dwGameFrame`,
 * ticking AI/timers, or running periodic saves. Used by paused-room admin actions so kills/drops
 * appear immediately and never double-emit on resume.
 */
export function SUNIT_FlushClientRoomUpdatesOnly113c(world: FallenSliceWorld113c): void {
  const { m, pGame } = world
  if (pGame === 0) return
  attachSliceWorldCallbacks113c(world)
  bindK2KernelGlobals113c(m)
  let pWalkClient = hasLoadedU32_113c(m, (pGame + 0x88) >>> 0)
    ? (m.u32((pGame + 0x88) >>> 0) >>> 0)
    : 0
  let guard = 0
  const visited = new Set<number>()
  while (pWalkClient !== 0 && guard++ < 64 && !visited.has(pWalkClient)) {
    visited.add(pWalkClient)
    const pNext = hasLoadedU32_113c(m, (pWalkClient + 0x4a8) >>> 0)
      ? (m.u32((pWalkClient + 0x4a8) >>> 0) >>> 0)
      : 0
    if (
      hasLoadedU32_113c(m, (pWalkClient + 0x04) >>> 0) &&
      (m.u32((pWalkClient + 0x04) >>> 0) >>> 0) === 4 &&
      hasLoadedU32_113c(m, (pWalkClient + 0x174) >>> 0)
    ) {
      const pWalkPlr = m.u32((pWalkClient + 0x174) >>> 0) >>> 0
      if (pWalkPlr !== 0) {
        CLIENTS_UpdatePlayerRoom113c(m, pWalkClient, pGame, {
          syncCallees: buildClientRoomSyncCallees113c(world, pWalkClient, pWalkPlr),
          ignoreActDirtyFlag: true,
          skipArenaSync: true,
          skipRefreshUnit: false,
          onRoomChanged: () => {
            if (world.hasFullDrlg === true) {
              syncActRoomsAndUnitsIntoWorld113c(world)
            }
          },
        })
      }
    }
    pWalkClient = pNext
  }

  const realEndOfFrameReset = hasHydratedItemTables113c(m) || world.hasFullDrlg === true
  if (realEndOfFrameReset) {
    GAME_ClearAllActRoomUpdateLists113c(m, pGame)
    for (const [uPtr, pu] of world.pathUnitByPtr) {
      pu.dwFlags = m.get(uPtr, D2UnitStrc.dwFlags) >>> 0
    }
  }
  const clearUnitFlags = (uUpd: number): void => {
    if (realEndOfFrameReset) {
      SUNIT_DeactivateUnitStatesAndEvents113c(m, uUpd, pGame)
      const pu = world.pathUnitByPtr.get(uUpd)
      if (pu !== undefined) {
        pu.dwFlags = m.get(uUpd, D2UnitStrc.dwFlags) >>> 0
      }
      return
    }
    UNIT_FreeEventNotifyList113c(m, uUpd)
    const uType = m.get(uUpd, D2UnitStrc.dwUnitType) >>> 0
    if (uType === UNIT_ITEM) {
      SUNIT_ClearItemPerTickCommandFlags_6FD00986_113c(m, uUpd)
    }
  }
  for (const rPtr of world.roomByPtr.keys()) {
    let uUpd = m.u32((rPtr + 0x1c) >>> 0) >>> 0
    while (uUpd !== 0) {
      const nextU = m.u32((uUpd + 0xe0) >>> 0) >>> 0
      clearUnitFlags(uUpd)
      uUpd = nextU
    }
    UNITROOM_ClearUpdateQueue113c(m, rPtr)
  }
  for (let actIdx = 0; actIdx < 5; actIdx++) {
    const pActCur = m.u32((pGame + 0xbc + actIdx * 4) >>> 0) >>> 0
    if (pActCur === 0) continue
    let r = m.u32((pActCur + 0x10) >>> 0) >>> 0
    while (r !== 0) {
      let uUpd = m.u32((r + 0x1c) >>> 0) >>> 0
      while (uUpd !== 0) {
        const nextU = m.u32((uUpd + 0xe0) >>> 0) >>> 0
        clearUnitFlags(uUpd)
        uUpd = nextU
      }
      UNITROOM_ClearUpdateQueue113c(m, r)
      r = m.u32((r + 0x7c) >>> 0) >>> 0
    }
  }
  for (const pUnit of world.unitsByKey.values()) {
    const curFlags = m.get(pUnit, D2UnitStrc.dwFlags)
    if ((curFlags & UNITFLAG_PER_TICK_SYNC_MASK) !== 0) {
      const cleared = (curFlags & ~UNITFLAG_PER_TICK_SYNC_MASK) >>> 0
      m.set(pUnit, D2UnitStrc.dwFlags, cleared)
      const pu = world.pathUnitByPtr.get(pUnit)
      if (pu !== undefined) pu.dwFlags = cleared
    }
  }
}

function attachSliceWorldCallbacks113c(world: FallenSliceWorld113c): void {
  ensureKernelRuntimeHooksRegistered113c()
  if (world.onTownNpcAi === undefined) {
    world.onTownNpcAi = (_w, pMonster) => {
      AI_TownNpc113c(world, pMonster)
    }
  }
  if (world.onRogueTownAi === undefined) {
    world.onRogueTownAi = (_w, pMonster) => {
      AI_RogueTown113c(world, pMonster)
    }
  }
  if (world.onNecroPetAi === undefined) {
    world.onNecroPetAi = (_w, pMonster) => {
      ensureSliceWorldPathMemory113c(world)
      runNecroPetAiK3_113c(world.m, world.pGame, pMonster, {
        world,
        approachTarget: (pMon, pTgt, md, tx, ty, steps, fl) =>
          AI_ApproachTarget113c(world, pMon, pTgt, md, tx, ty, steps, fl),
        fleeFrom: (pFrom, pMon, distSteps, clearOnFail) =>
          AI_FleeFrom113c(world, pFrom, pMon, distSteps, clearOnFail),
      idleWander: (pMon, range) =>
        AI_IdleWander113c(world, pMon, inPreThinkAiDriverDepth113c > 0 && range === 8 ? 4 : range),
        stall: (pMon, frames) => AI_Stall113c(world, pMon, frames),
        startMode: (pMon, md, pTgt, tx, ty) =>
          startMonsterModeFromBridge113c(world, pMon, md, pTgt, tx, ty),
      })
      syncActRoomsAndUnitsIntoWorld113c(world)
    }
  }
  if (world.onMonsterDropItems === undefined) {
    world.onMonsterDropItems = (_w, pMonster, pKiller) => {
      const { m, pGame } = world
      bindK2KernelGlobals113c(m)
      MONSTER_DropDeathItems_6FC95900_113c(m, pGame, pMonster, pKiller)
      syncActRoomsAndUnitsIntoWorld113c(world)
    }
  }
  if (world.onHireableAiThink === undefined) {
    world.onHireableAiThink = (_w, pMonster) => {
      runHireableAiThinkK3_113c(world, pMonster)
    }
  }
  if (world.onMonsterStartSkillMode === undefined) {
    world.onMonsterStartSkillMode = (mem, pg, pMonster) => {
      if (world.hasFullDrlg !== true || inMonsterSeqStartDepth113c > 0) return
      const pUsed = SKILLS_GetUsedSkillMemPort113c(mem, pMonster) >>> 0
      if (pUsed === 0) return
      bindK2KernelGlobals113c(mem)
      MONSTER_StartAttackOrCast113c(
        mem,
        pg,
        pMonster,
        {
          onSkillDoStart(m2, pUnit, g2) {
            const used = SKILLS_GetUsedSkillMemPort113c(m2, pUnit) >>> 0
            if (used === 0) return 0
            const skId = SKILLS_GetSkillIdFromSkill113c(m2, used, 0, 0) | 0
            const pSkTxt = skId >= 0 ? SKILLS_GetRecordPtrFast113c(m2, skId) : 0
            const wSrvSt = pSkTxt !== 0 ? ((m2.u16((pSkTxt + 0x2c) >>> 0) << 16) >> 16) : 0
            if (wSrvSt === 4 || wSrvSt === 32) {
              SKILLS_SrvSt32_EnsureWeaponOrQuiverOrStartCast_6FC6C840_113c(m2, g2, pUnit)
            }
            return SKILLS_StartUsedSkill113c(m2, pUnit, g2)
          },
        },
        true,
      )
    }
  }
  if (world.onApplyHireableVelocityOverride === undefined) {
    world.onApplyHireableVelocityOverride = (mem, pMonster, pAiCtrl) =>
      applyHireableModeVelocityOverrideK3_113c(mem, pMonster, pAiCtrl)
  }
  if (world.onMonsterExpireDeathSubLists === undefined) {
    world.onMonsterExpireDeathSubLists = (mem, pMonster) => {
      MONSTER_ExpireDeathStateSubLists113c(
        mem,
        pMonster,
        MISSILE_BuildK3Hooks113c(() => {}),
      )
    }
  }
  if (world.onMonsterAwardKillExp === undefined) {
    world.onMonsterAwardKillExp = (_w, pMonster, pKiller, row) => {
      if (inDeferMonsterQuestKillDepth113c > 0 && pKiller !== 0 && pMonster !== 0) {
        const m = world.m
        const pg = world.pGame
        bindK2KernelGlobals113c(m)
        SUNITDMG_DistributeExperience113c(m, pg, pKiller, pMonster, true)
      } else {
        awardMonsterKillExperienceWithMercK3_113c(world, pMonster, pKiller, row)
      }
    }
  }
  if (world.onMonsterArenaKillScore === undefined) {
    world.onMonsterArenaKillScore = (_w, pMonster, pKiller) => {
      if (pKiller !== 0 && world.m.get(pKiller, D2UnitStrc.dwUnitType) === UNIT_PLAYER) {
        if (
          inDeferMonsterQuestKillDepth113c === 0 &&
          pMonster !== 0 &&
          ((world.m.u32((pMonster + 0xc4) >>> 0) >>> 31) & 1) === 0
        ) {
          QUESTS_OnMonsterKill113c(world.m, world.pGame, pKiller, pMonster)
        }
        ARENA_GetPlayerArenaFlags113c(world.m, pKiller)
        const m = world.m
        const pg = world.pGame
        const needScratchArena =
          pg !== 0 && m.u32((pg + 0x1d28) >>> 0) === 0 && isSgptDataTablesLoaded113c(m)
        if (!needScratchArena) {
          ARENA_ProcessKillScoreUpdate113c(m, pg, pKiller, pMonster)
        } else {
          const pScratchArenaCtrl = 0x7fb94300
          m.fill(pScratchArenaCtrl, 0x10, 0)
          m.setU32((pScratchArenaCtrl + 0x08) >>> 0, 4)
          const pKillerData = m.get(pKiller, D2UnitStrc.pUnitData) >>> 0
          const pKillerArena = pKillerData !== 0 ? (m.u32((pKillerData + 0x34) >>> 0) >>> 0) : 0
          const savedArena0 = pKillerArena !== 0 ? (m.u32(pKillerArena) >>> 0) : 0
          const savedArena4 = pKillerArena !== 0 ? (m.u32((pKillerArena + 0x04) >>> 0) >>> 0) : 0
          const savedArena8 = pKillerArena !== 0 ? (m.u32((pKillerArena + 0x08) >>> 0) >>> 0) : 0
          const savedFlags = m.u32((pKiller + 0xc4) >>> 0) >>> 0
          const savedFlags2 = m.u32((pKiller + 0xc8) >>> 0) >>> 0
          const savedUpdNext = m.u32((pKiller + 0xe0) >>> 0) >>> 0
          const pRoom = UNITS_GetRoom113c(m, pKiller) >>> 0
          const savedRoomUpd = pRoom !== 0 ? (m.u32((pRoom + 0x1c) >>> 0) >>> 0) : 0
          const pActFlag = pRoom !== 0 ? (m.get(pRoom, D2ActiveRoomStrc.pActUpdateFlag) >>> 0) : 0
          const savedActFlag = pActFlag !== 0 ? (m.u32(pActFlag) >>> 0) : 0
          const savedMonFlags = pMonster !== 0 ? (m.u32((pMonster + 0xc4) >>> 0) >>> 0) : 0
          const savedMonUpdNext = pMonster !== 0 ? (m.u32((pMonster + 0xe0) >>> 0) >>> 0) : 0
          const pMonRoom = pMonster !== 0 ? (UNITS_GetRoom113c(m, pMonster) >>> 0) : 0
          const savedMonRoomUpd = pMonRoom !== 0 ? (m.u32((pMonRoom + 0x1c) >>> 0) >>> 0) : 0
          const pMonActFlag = pMonRoom !== 0 ? (m.get(pMonRoom, D2ActiveRoomStrc.pActUpdateFlag) >>> 0) : 0
          const savedMonActFlag = pMonActFlag !== 0 ? (m.u32(pMonActFlag) >>> 0) : 0
          m.setU32((pg + 0x1d28) >>> 0, pScratchArenaCtrl)
          try {
            ARENA_ProcessKillScoreUpdate113c(m, pg, pKiller, pMonster)
          } finally {
            m.setU32((pg + 0x1d28) >>> 0, 0)
            if (pKillerArena !== 0) {
              m.setU32(pKillerArena, savedArena0)
              m.setU32((pKillerArena + 0x04) >>> 0, savedArena4)
              m.setU32((pKillerArena + 0x08) >>> 0, savedArena8)
            }
            if (pMonster !== 0) {
              m.setU32((pMonster + 0xc4) >>> 0, savedMonFlags)
              m.setU32((pMonster + 0xe0) >>> 0, savedMonUpdNext)
            }
            if (pMonRoom !== 0) {
              m.setU32((pMonRoom + 0x1c) >>> 0, savedMonRoomUpd)
            }
            if (pMonActFlag !== 0) {
              m.setU32(pMonActFlag, savedMonActFlag)
            }
            m.setU32((pKiller + 0xc4) >>> 0, savedFlags)
            m.setU32((pKiller + 0xc8) >>> 0, savedFlags2)
            m.setU32((pKiller + 0xe0) >>> 0, savedUpdNext)
            if (pRoom !== 0) {
              m.setU32((pRoom + 0x1c) >>> 0, savedRoomUpd)
            }
            if (pActFlag !== 0) {
              m.setU32(pActFlag, savedActFlag)
            }
          }
        }
      }
      if (inDeferMonsterQuestKillDepth113c > 0 && pKiller !== 0 && pMonster !== 0) {
        const m = world.m
        const pg = world.pGame
        bindK2KernelGlobals113c(m)
        AIGENERAL_GetPackLeaderUnit113c(m, pMonster)
        const killerType = m.get(pKiller, D2UnitStrc.dwUnitType)
        if (killerType === UNIT_MONSTER) {
          // `0x6FCFEEE0` hands the killing unit itself to `ARENA_ProcessKillScoreUpdate`
          // (`0x6FCFEF86: push ebx; push ebp; call 0x6FCD2940`); only the experience path
          // (`0x6FCFEA48`) resolves a pet to its owner. A pet (e.g. Valkyrie) melee kill therefore
          // leaves the owner's arena kill count and its `0x65` broadcast untouched (real DLL trace).
          ARENA_ProcessKillScoreUpdate113c(m, pg, pKiller, pMonster)
        } else if (killerType !== UNIT_PLAYER) {
          const pOwnerPlayer = resolveKillerPlayerForMonsterDeathK3_113c(m, pg, pKiller)
          if (pOwnerPlayer !== 0) {
            ARENA_ProcessKillScoreUpdate113c(m, pg, pOwnerPlayer, pMonster)
          }
        }
      }
    }
  }
  if (world.onUnitEnteredClientRoom === undefined) {
    world.onUnitEnteredClientRoom = (mem, _pg, pUnit, pClient) => {
      const pPlr = (mem.u32((pClient + 0x174) >>> 0) || mem.u32((pClient + 0x1a8) >>> 0)) >>> 0
      buildClientRoomSyncCallees113c(world, pClient, pPlr).onUnitPreSync!(mem, world.pGame, pUnit, pClient)
    }
  }
  if (world.findAlliedMonsterTarget === undefined) {
    world.findAlliedMonsterTarget = (mem, pg, pMonster) => {
      const sm = mem as SparseMemory113c
      const savedSp = replayStackPtr113c
      replayStackPtr113c = (savedSp + 0x10) >>> 0
      try {
        const spDist = savedSp
        const spMelee = (savedSp + 0x04) >>> 0
        const pMonData = sm.get(pMonster, D2UnitStrc.pUnitData) >>> 0
        const pAiCtrl = pMonData !== 0 ? (sm.get(pMonData, D2MonsterDataStrc.pAiControl) >>> 0) : 0
        const pTarget = findTargetForPlayerOrPet6FCD1C90W13B1(sm, pg, pMonster, pAiCtrl, spDist, spMelee) >>> 0
        const distance = pTarget !== 0 ? (sm.u32(spDist) | 0) : 0x7fffffff
        const inMeleeRange = pTarget !== 0 ? (sm.u32(spMelee) | 0) : 0
        return { pTarget, distance, inMeleeRange }
      } finally {
        replayStackPtr113c = savedSp
      }
    }
  }
  if (world.onTownNpcThink === undefined) {
    world.onTownNpcThink = (_w, pMonster, pfnThink, pAiTickParam) => {
      const va = pfnThink >>> 0
      const sm = world.m as SparseMemory113c
      if (va === 0x6fc3db40) {
        AI_TownNpcMem113c(world.m, world.pGame, pMonster, pAiTickParam)
        return true
      }
      if (va === 0x6fc3bc60) {
        AI_SimpleMapAiNpc113c(world.m, world.pGame, pMonster, pAiTickParam)
        return true
      }
      if (va === 0x6fcbcb00) {
        AI_RogueTownMem113c(world.m, world.pGame, pMonster, pAiTickParam)
        return true
      }
      if (va === 0x6fc39880) {
        AI_ThinkTyraelOrIzualGhost_6FC39880_113c(sm, world.pGame, pMonster, pAiTickParam)
        return true
      }
      if (va === 0x6fcca4d0) {
        D2Game_6FCCA4D0_113c(sm, world.pGame, pMonster, pAiTickParam)
        return true
      }
      return false
    }
  }
}

export const MONSTER_StepContinuousMove113c = MONSTER_StepWalk113c

export interface K4ReplayKernelBridge113c {
  readonly hydrateQuestAndNpcState: (m: Memory113c, pGame: number, saveBytes?: Uint8Array) => void
  readonly tryRunTownNpcThink: (
    m: Memory113c,
    pGame: number,
    pMonster: number,
    pfnThink: number,
  ) => boolean
  readonly tryApplyQuestAndNpcC2SPacket: (
    m: Memory113c,
    pGame: number,
    pPlayer: number,
    packetBytes: Uint8Array,
    syncWorld: () => void,
  ) => number | null
  readonly executeQueuedPlayerEntityInteract: (
    m: Memory113c,
    pGame: number,
    pPlayer: number,
    interactAction: number,
    targetType: number,
    targetId: number,
  ) => void
}

let k4ReplayBridge: K4ReplayKernelBridge113c | null = null

export function registerK4ReplayKernelBridge113c(bridge: K4ReplayKernelBridge113c): void {
  k4ReplayBridge = bridge
}

export function getK4ReplayKernelBridge113c(): K4ReplayKernelBridge113c | null {
  return k4ReplayBridge
}

function getActiveMonsterAiEventFrame113c(m: Memory113c, pMonster: number): number {
  if (pMonster === 0) return 0
  let best = 0
  for (let cur = m.get(pMonster, D2UnitStrc.pEventFirst); cur !== 0; cur = m.get(cur, D2EventStrc.pUnitNext)) {
    if (m.get(cur, D2EventStrc.nType) !== MON_EVENT_AI_THINK) continue
    if ((m.get(cur, D2EventStrc.fFlags) & 0x09) !== 0) continue
    const fr = m.get(cur, D2EventStrc.dwFrame) | 0
    if (fr > 0 && (best === 0 || fr < best)) {
      best = fr
    }
  }
  return best >>> 0
}

function snapshotMonsterAiPreState113c(
  world: FallenSliceWorld113c,
  pMonster: number,
): { wFlagsBefore: number; prevAiFrame: number; seedLoBefore: number; bNodeBefore: number } {
  if (world.hasFullDrlg !== true) {
    return { wFlagsBefore: 0, prevAiFrame: 0, seedLoBefore: 0, bNodeBefore: 0 }
  }
  const m = world.m
  const pMonData = pMonster !== 0 ? (m.get(pMonster, D2UnitStrc.pUnitData) >>> 0) : 0
  const pAiGen = pMonData !== 0 ? (m.get(pMonData, D2MonsterDataStrc.pAiGeneral) >>> 0) : 0
  const pCoordNode = pMonData !== 0 ? (m.u32((pMonData + 0x50) >>> 0) >>> 0) : 0
  const coordBNodeAddr = pCoordNode !== 0 ? ((pCoordNode + 0x24) >>> 0) : 0
  const hasCoordBNode = coordBNodeAddr !== 0 && isByteKnownInMemReplay113c(m, coordBNodeAddr)
  return {
    wFlagsBefore: pAiGen !== 0 ? m.u16((pAiGen + 0x08) >>> 0) : 0,
    prevAiFrame: getActiveMonsterAiEventFrame113c(m, pMonster),
    seedLoBefore: pMonster !== 0 ? (m.u32((pMonster + 0x20) >>> 0) >>> 0) : 0,
    bNodeBefore: hasCoordBNode ? (m.u32(coordBNodeAddr) >>> 0) : 0,
  }
}

/**
 * `D2Game:0x6FCD1FE9..0x6FCD1FFC` + `0x6FD13325..0x6FD13347`:
 * When `0x6FCD1C90` (`AI_FindNearestPlayerOrAlly`) returns `pTarget = 0`, it still writes `[esp+0x30]`
 * (`closestDistBeforeLos` across active non-town player buckets `pGame + 0x10F8`) into `*pOutDistance`,
 * which `0x6FD13220` (`AI_GeneralFindTargetOrThrottle`) uses for `AI_Stall` (`<25 => 10`, `<35 => d - 10`).
 */
function fixMonsterNoTargetStallDelay113c(
  world: FallenSliceWorld113c,
  pMonster: number,
  pre: { wFlagsBefore: number; prevAiFrame: number; seedLoBefore: number; bNodeBefore: number },
): void {
  const { m, pGame } = world
  if (world.hasFullDrlg !== true || pGame === 0 || pMonster === 0) return
  if (SUNIT_IsDeadOrDying113c(m, pMonster) !== 0) return
  if (m.get(pMonster, D2UnitStrc.dwAnimMode) !== 1) return
  if ((m.u32((pMonster + 0x20) >>> 0) >>> 0) !== pre.seedLoBefore) return
  const curFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
  const target25 = (curFrame + 25) >>> 0
  if (pre.prevAiFrame === target25) return
  if (getActiveMonsterAiEventFrame113c(m, pMonster) !== target25) return
  if (UNIT_GetAlignment113c(m, pMonster) !== 0) return
  if (!isSgptDataTablesLoaded113c(m)) return

  const cls = m.get(pMonster, D2UnitStrc.dwClassId) >>> 0
  if (
    cls === 147 ||
    cls === 148 ||
    cls === 149 ||
    cls === 150 ||
    cls === 152 ||
    cls === 154 ||
    cls === 155 ||
    cls === 179
  ) {
    return
  }
  const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
  if (pMonData === 0 || m.u32((pMonData + 0x38) >>> 0) !== 0) return
  const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral) >>> 0
  if (pAiGen === 0) return
  const pfnThink = m.get(pAiGen, D2AiGeneralStrc.pfnThink) >>> 0
  if (
    pfnThink === 0x6fc31a20 ||
    pfnThink === 0x6fc3db40 ||
    pfnThink === 0x6fc3bc60 ||
    pfnThink === 0x6fcbcb00 ||
    pfnThink === 0x6fc39880 ||
    pfnThink === 0x6fcca4d0 ||
    pfnThink === 0x6fc3e900
  ) {
    return
  }
  const pRow = AI_LookupDispatchTableRow113c(m, pMonster, m.u32(pAiGen) | 0) >>> 0
  if (pRow === 0) return
  const aiMode = m.u32(pRow) >>> 0
  if (aiMode === 4 || aiMode === 5) {
    AI_ScheduleAiThinkTimer_6FD120C0_113c(m as SparseMemory113c, pGame >>> 0, pMonster >>> 0, 0x14)
    if (aiMode === 5 && pfnThink === 0x6fca9870) {
      const savedSp5 = replayStackPtr113c
      replayStackPtr113c = (savedSp5 + 0x28) >>> 0
      try {
        m.fill(savedSp5, 0x24, 0)
        m.setU32(savedSp5, pAiGen >>> 0)
        m.setU32((savedSp5 + 0x1c) >>> 0, MONSTATS_GetRecordPtr113c(m, cls | 0) >>> 0)
        m.setU32((savedSp5 + 0x20) >>> 0, MONSTATS2_GetRecordPtr113c(m, cls | 0) >>> 0)
        AI_Think_SandMaggot_6FCA9870_113c(m as SparseMemory113c, pGame >>> 0, pMonster >>> 0, savedSp5)
      } finally {
        replayStackPtr113c = savedSp5
      }
    }
    return
  }
  if (aiMode !== 1) return

  const monAct = m.u8((pMonster + 0x18) >>> 0)
  const monX = UNIT_GetPosX113c(m, pMonster) | 0
  const monY = UNIT_GetPosY113c(m, pMonster) | 0
  let bestRawDist = 0x7fffffff
  for (let slot = 0; slot < 8; slot++) {
    const node = m.u32((pGame + 0x10f8 + slot * 4) >>> 0) >>> 0
    if (node === 0) continue
    const headUnit = m.u32(node) >>> 0
    if (headUnit === 0 || (m.u32(headUnit) | 0) !== UNIT_PLAYER) continue
    if (m.u8((headUnit + 0x18) >>> 0) !== monAct) continue
    const uRoom = UNITS_GetRoom113c(m, headUnit) >>> 0
    if (uRoom === 0 || DUNGEON_CheckRoomIsTownMemPort113c(m, uRoom) !== 0) continue
    const d = UNITS_GetDistanceToCoordinates113c(m, headUnit, monX, monY) | 0
    if ((d >>> 0) < (bestRawDist >>> 0)) {
      bestRawDist = d
    }
  }
  if ((bestRawDist >>> 0) >= 35) return

  const curWFlags = m.u16((pAiGen + 0x08) >>> 0)
  // D2Game:0x6FCD20D4..0x6FCD20EB: `AI_FindNearestPlayerOrAlly` (`0x6FCD1C90`) ONLY sets
  // `pAiGen->wFlags |= 0x08` (and toggles shared `pCoordNode->bNode` at `+0x24`) when it
  // acquires a non-null target. If bit 0x08 transitioned 0 -> 1 on this tick, a target WAS
  // acquired and the +25 stall came from the AI thinker itself (e.g. PutridDefiler `0x6FCC7290`),
  // not from `0x6FD13220`'s no-target throttle.
  if ((curWFlags & 0x08) !== 0 && (pre.wFlagsBefore & 0x08) === 0) return

  const savedSp = replayStackPtr113c
  replayStackPtr113c = (savedSp + 0x10) >>> 0
  const pCoordNode = m.u32((pMonData + 0x50) >>> 0) >>> 0
  const coordBNodeAddr = pCoordNode !== 0 ? ((pCoordNode + 0x24) >>> 0) : 0
  const hasCoordBNode = coordBNodeAddr !== 0 && isByteKnownInMemReplay113c(m, coordBNodeAddr)
  const savedBNode = hasCoordBNode ? m.u32(coordBNodeAddr) : 0
  let pTarget = 0
  try {
    m.setU16((pAiGen + 0x08) >>> 0, pre.wFlagsBefore & 0xffff)
    if (hasCoordBNode) {
      m.setU32(coordBNodeAddr, pre.bNodeBefore >>> 0)
    }
    m.setU32(savedSp, 0x7fffffff)
    m.setU32((savedSp + 0x04) >>> 0, 0)
    pTarget =
      AI_FindNearestPlayerOrAlly113c(
        m,
        pGame,
        pMonster,
        pAiGen,
        savedSp,
        (savedSp + 0x04) >>> 0,
        true,
      ) >>> 0
  } finally {
    m.setU16((pAiGen + 0x08) >>> 0, curWFlags)
    if (hasCoordBNode) {
      m.setU32(coordBNodeAddr, savedBNode >>> 0)
    }
    replayStackPtr113c = savedSp
  }
  if (pTarget !== 0) return

  const delay = bestRawDist < 25 ? 10 : (bestRawDist - 10) | 0
  AI_Stall113c(world, pMonster, delay)
}

export function runMonsterAiDriver113c(
  world: FallenSliceWorld113c,
  pMonster: number,
  pfnThink: number,
): void {
  if (SUNIT_IsDeadOrDying113c(world.m, pMonster) !== 0) return
  attachSliceWorldCallbacks113c(world)
  const preAi = snapshotMonsterAiPreState113c(world, pMonster)
  const trackPreThink = (pfnThink >>> 0) !== 0x6fca26b0
  if (trackPreThink) inPreThinkAiDriverDepth113c++
  try {
    preserveMonsterSameRoomCoordNode113c(
      world.m,
      pMonster,
      () => {
        AI_DispatchTargetByAiFlag113c(world, pMonster, pfnThink)
      },
      world.hasFullDrlg === true,
    )
    fixMonsterNoTargetStallDelay113c(world, pMonster, preAi)
  } finally {
    if (trackPreThink) inPreThinkAiDriverDepth113c--
  }
  if (world.hasFullDrlg === true) {
    syncActRoomsAndUnitsIntoWorld113c(world)
  }
}

/**
 * Canonical `D2Game:0x6FCFE5A0` (`SUNITDMG_ExecuteMissileOrMeleeDmg`) wrapper for `FallenSliceWorld113c`:
 * Delegates directly to `SUNITDMG_CheckToHit113c` (`0x6FCFDE90`), `SUNITDMG_RollDodgeAvoidEvadeBlock113c` (`0x6FCFB030`),
 * `SUNITDMG_FillDamageValues113c` (`0x6FCFD450`), and `SUNITDMG_ExecuteEvents113c` (`0x6FCFED30` ->
 * `0x6FCFC0B0` -> `0x6FCFE0C0` -> `0x6FCFEBA0` -> `0x6FCFCF20`) in `./k2-real-s2c-combat-113c.ts`.
 */
function buildSliceMeleeCombatHooks113c(
  world: FallenSliceWorld113c,
  onRetDmg: (pAtt: number, pDef: number, retDmg: number) => void,
): SUnitDmgHooks113c {
  return {
    suppressDirectS2c: true,
    onPreClampDamageResolved: (_mem, pAtt, pDef, preClampTotalDmg) => {
      onRetDmg(pAtt, pDef, preClampTotalDmg)
    },
    onDamagedInMeleeEvents: (mem, pg, pAtt, pDef, dmgPtr) => {
      const retDmg = mem.get(dmgPtr, D2DamageStrc.dwDmgTotal) | 0
      onRetDmg(pAtt, pDef, retDmg)
      setItemdefGapMonsterKillHook113c((_mem, _pg, pMon, pKill) => {
        if (mem.get(pMon, D2UnitStrc.dwUnitType) === UNIT_MONSTER) {
          const curMode = mem.get(pMon, D2UnitStrc.dwAnimMode)
          if (curMode !== 0 && curMode !== 12) {
            killMonsterWithQuestAfterDeath113c(world, pMon, pKill)
          }
        }
      })
      // `D2Game.dll:0x6FCFE1A5..0x6FCFE1F7`: skip unit item/skill events when `RESULTFLAG_NO_EVENTS (0x20)` is set
      // (prevents recursion from reactive skills like Frozen Armor `0x6FC62C70`), otherwise dispatch attacker event `5`
      // (`UNITEVENT_DOINGMELEEDAMAGE`) and defender event `1` (`UNITEVENT_DAMAGEDINMELEE`) via `0x6FC57030`.
      if ((mem.get(dmgPtr, D2DamageStrc.wResultFlags) & 0x20) !== 0) return
      dispatchAttackerMeleeHitItemEventsK3_113c(mem, pg, pAtt, pDef, dmgPtr)
      if (pDef !== 0) {
        let defHead = 0
        try {
          defHead = mem.u32((pDef + 0x90) >>> 0) >>> 0
        } catch {
          defHead = 0
        }
        let defHeadValid = false
        if (defHead !== 0) {
          if (defHead >= 0x40000000) {
            defHeadValid = true
          } else {
            try {
              defHeadValid = mem.u32(defHead) !== 0
            } catch {
              defHeadValid = false
            }
          }
        }
        if (defHeadValid) {
          bindK2KernelGlobals113c(mem)
          SUNIT_DispatchItemEventCallbacks113c(mem, pDef, pg, 1, pAtt, dmgPtr)
        }
      }
    },
    onPlayerDodgeOrAvoid: (mem, pg, pDef, pAtt, wResultFlags) => {
      PLAYER_TryStartDodgeOrAvoidModeK3_113c(
        mem,
        pg,
        pDef,
        pAtt,
        wResultFlags,
        (mInner, pgInner, plr) =>
          SUNIT_ScheduleUnitModeAnimEventsFromMem113c(
            mInner,
            pgInner,
            plr,
            PLR_EVENT_MODE_STEP,
            PLR_EVENT_MODE_END,
          ),
        (mode, flags) => {
          const pu = world.pathUnitByPtr.get(pDef)
          if (pu !== undefined) {
            pu.dwAnimMode = mode
            pu.dwFlags = flags
          }
        },
      )
    },
    onPlayerBlock: (_mem, _pg, pDef) => {
      startPlayerBlockMode113c(world, pDef)
    },
    onKillUnit: (mem, _pg, pDef, pAtt, bUpdatePetKill = 1) => {
      const defType = mem.get(pDef, D2UnitStrc.dwUnitType)
      if (defType === UNIT_MONSTER) {
        const curMode = mem.get(pDef, D2UnitStrc.dwAnimMode)
        if (curMode !== 0 && curMode !== 12) {
          killMonsterWithQuestAfterDeath113c(world, pDef, pAtt, bUpdatePetKill)
        }
      } else if (defType === UNIT_PLAYER) {
        const curMode = mem.get(pDef, D2UnitStrc.dwAnimMode) | 0
        if (curMode !== 0 && curMode !== 0x11) {
          const installedTempArena = prepareArenaForPlayerDeath113c(mem, world.pGame, pDef)
          PLAYER_StartModeOnUnit113c(
            mem,
            world.pGame,
            pDef,
            pAtt,
            0,
            0,
            0,
            0,
            0,
            undefined,
            pAtt !== 0 ? (mem.u32(pAtt >>> 0) >>> 0) : 6,
            pAtt !== 0 ? (mem.u32(((pAtt >>> 0) + 0x0c) >>> 0) >>> 0) : 0xffffffff,
          )
          cleanupUnusedTempDeathArena113c(mem, world.pGame, installedTempArena)
          const pu = world.pathUnitByPtr.get(pDef)
          if (pu !== undefined) {
            pu.dwAnimMode = mem.get(pDef, D2UnitStrc.dwAnimMode) >>> 0
            pu.dwFlags = mem.get(pDef, D2UnitStrc.dwFlags) >>> 0
          }
        }
      }
    },
    onMonsterStartMode: (_mem, _pg, pDef, mode, pTarget) => {
      preserveMonsterSameRoomCoordNode113c(
        world.m,
        pDef,
        () =>
          MONSTER_StartMode113c(
            world,
            pDef,
            mode,
            mode === 6 || mode === 13 ? pTarget : 0,
            0,
            0,
            mode === 13 ? 0x65 : 0x64,
            1,
          ),
        world.hasFullDrlg === true,
      )
      if (pDef !== 0 && (world.m.get(pDef, D2UnitStrc.dwAnimMode) | 0) === (mode | 0)) {
        SKILLS_SetUsedSkillMemPort113c(world.m, pDef, 0)
      }
    },
    onUnitFlagsUpdated: (mem, pUnit, nextFlags) => {
      const pu = world.pathUnitByPtr.get(pUnit)
      if (pu !== undefined) {
        pu.dwFlags = nextFlags
        pu.dwAnimMode = mem.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0
      }
    },
  }
}

export function SUNITDMG_ExecuteMissileOrMeleeDmg113c(
  world: FallenSliceWorld113c,
  pAttacker: number,
  pDefender: number,
  arBonus = 0,
  enhDmgPct = 0,
): boolean {
  attachSliceWorldCallbacks113c(world)
  const { m, pGame } = world
  if (pAttacker === 0 || pDefender === 0) return false

  const attType = m.get(pAttacker, D2UnitStrc.dwUnitType)
  const hydratedAnim = hasLoadedU32_113c(m, 0x6fdf0b4c)
  const pDmg = 0x004ff700
  m.fill(pDmg, D2DamageStrc_SIZE, 0)
  if (!hydratedAnim) {
    m.set(pDmg, D2DamageStrc.dwHitFlags, 0x20)
  }
  m.set(pDmg, D2DamageStrc.dwEnhDmgPct, enhDmgPct >>> 0)

  // 0x6FCFE5A0: melee reach + to-hit + passive avoidance/shield block + `0x36` uninterruptable check
  ensureSliceWorldPathMemory113c(world)
  const resFlags = SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c(
    m,
    pAttacker,
    pDefender,
    pGame,
    arBonus,
    0,
    pDmg,
  )

  let frameRetDmg = 0
  const hooks = buildSliceMeleeCombatHooks113c(
    world,
    (_pAtt, _pDef, ret) => {
      frameRetDmg = ret
    },
  )

  if ((resFlags & 0x01) === 0) {
    if (attType === UNIT_PLAYER) {
      if (hydratedAnim) {
        // `D2Game:0x6FCC2D54` (`SKILLS_SrvDo001_Attack`): sets `dwHitFlags |= 0x02` before `0x6FCFD450`.
        m.set(pDmg, D2DamageStrc.dwHitFlags, (m.get(pDmg, D2DamageStrc.dwHitFlags) | 0x02) >>> 0)
        SUNITDMG_FillDamageValues113c(m, pGame, pAttacker, pDefender, pDmg, 0, 128, 1, true)
      } else {
        SUNITDMG_FillDamageValues113c(m, pGame, pAttacker, pDefender, pDmg, 0, 128, 1)
      }
    }
    SUNITDMG_AllocCombat113c(m, pGame, pAttacker, pDefender, pDmg, 128)
    SUNITDMG_ExecuteEvents113c(m, pGame, pAttacker, pDefender, 1, 0, hooks)
    return false
  }

  if (hydratedAnim) {
    if (attType === UNIT_PLAYER) {
      // `D2Game:0x6FCC2D54` (`SKILLS_SrvDo001_Attack`): player melee sets bit `0x02`, calls
      // `0x6FCFD450` (`dwHitFlags |= 0x20` -> `0x22`), then `0x6FCFDDE0` skips re-filling.
      m.set(pDmg, D2DamageStrc.dwHitFlags, (m.get(pDmg, D2DamageStrc.dwHitFlags) | 0x02) >>> 0)
      SUNITDMG_FillDamageValues113c(m, pGame, pAttacker, pDefender, pDmg, 0, 128, 1, true)
    }
    // Monster melee (`D2Game:0x6FC97790` -> `0x6FCFDDE0`): `dwHitFlags` starts at `0`; `0x6FCFDDE0`
    // sees `(dwHitFlags & 0x02) == 0` and invokes `0x6FCFD450` (`dwHitFlags |= 0x20` -> `0x20`)
    // plus the authentic `0x6FCFD8FE` `+0x14` burn roll (`2`) before `0x6FCFC0B0`.
  } else {
    SUNITDMG_FillDamageValues113c(m, pGame, pAttacker, pDefender, pDmg, 0, 128, 1)
  }
  SUNITDMG_AllocCombat113c(m, pGame, pAttacker, pDefender, pDmg, 128)
  SUNITDMG_FindCombatDamageData113c(m, pAttacker, pDefender)
  SUNITDMG_ExecuteEvents113c(m, pGame, pAttacker, pDefender, 1, 0, hooks)
  world.lastFrameDmg.push({
    att: [m.get(pAttacker, D2UnitStrc.dwUnitType), m.get(pAttacker, D2UnitStrc.dwUnitId)],
    def: [m.get(pDefender, D2UnitStrc.dwUnitType), m.get(pDefender, D2UnitStrc.dwUnitId)],
    ret: frameRetDmg,
  })
  return true
}

function resolvePlayerWeaponClass113c(world: FallenSliceWorld113c, pPlayer: number): string {
  const { m } = world
  const pWeapon = PLAYER_GetEquippedWeapon113c(m, pPlayer)
  if (pWeapon !== 0) {
    const classId = m.get(pWeapon, D2UnitStrc.dwClassId)
    if (hasHydratedCoreItemTables113c(m)) {
      const pTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, classId)
      if (pTxt !== 0) {
        let wc = ''
        for (let i = 0; i < 4; i++) {
          const b = m.u8((pTxt + 0xc0 + i) >>> 0)
          if (b === 0 || b === 0x20) break
          wc += String.fromCharCode(b)
        }
        if (wc.length > 0) return wc
      }
    }
    const rec = getItemsTxtRecordPure113c(classId)
    if (rec !== null && rec.wclass.length > 0) return rec.wclass
  }
  const classId = m.get(pPlayer, D2UnitStrc.dwClassId) >>> 0
  return getCharStatsByClassId113c(classId).baseWClass
}

/**
 * `@va D2Game:0x6FC97BB0` (`PLAYER_DrainRunStamina`):
 * Checks room town flag (`#10057` `0x6FD8C390` at `0x6FC97BBB`, returns `1` if town), requires
 * `pPlayer->pInventory != 0` (`0x6FC97BFE`), multiplies `(CharStats.runDrain << 1)` by torso
 * armor `dwSpeed/10 + 1` (`#11139` `bodyLoc = 3` at `0x6FC97C08..0x6FC97C3A`), scales by
 * `STAT_STAMINADRAINPCT (154)` (`drain += Math.trunc((drainPct * drain) / -100)` at
 * `0x6FC97C4E..0x6FC97C64`), clamps `if (drain < 1) drain = 1` (`0x6FC97C6B`), applies
 * `STATLIST_AddUnitStat(pPlayer, 10, -drain, 0)` (`0x6FC97C78`), and returns `1` if remaining
 * stamina `> 0`, else clamps `STAT_STAMINA = 0` (`0x6FC97C92`) and returns `0`.
 */
export function PLAYER_DrainRunStamina113c(m: Memory113c, pPlayer: number): number {
  hitD2GameVa113c(0x6FC97BB0)
  if (pPlayer === 0 || m.get(pPlayer, D2UnitStrc.dwUnitType) !== UNIT_PLAYER) return 0
  if (DUNGEON_CheckRoomIsTown113c(m, UNITS_GetRoom113c(m, pPlayer)) !== 0) return 1
  const pInventory = m.get(pPlayer, D2UnitStrc.pInventory)
  if (pInventory === 0) return 0

  const classId = m.get(pPlayer, D2UnitStrc.dwClassId) >>> 0
  const charStats = getCharStatsByClassId113c(classId)
  let drain = charStats.runDrain << 1
  const pTorso = hasHydratedCoreItemTables113c(m)
    ? INVENTORY_GetItemFromBodyLocMemPort113c(m, pInventory, BODYLOC_TORSO)
    : (() => {
        const pGrids = m.u32(pInventory + INV_OFF_PGRIDS) >>> 0
        if (pGrids === 0) return 0
        const ppItems = m.u32(pGrids + INVGRID_OFF_PPITEMS) >>> 0
        return ppItems !== 0 ? (m.u32(ppItems + BODYLOC_TORSO * 4) >>> 0) : 0
      })()
  if (pTorso !== 0 && m.get(pTorso, D2UnitStrc.dwUnitType) === UNIT_ITEM) {
    const torsoClassId = m.get(pTorso, D2UnitStrc.dwClassId)
    if (hasHydratedCoreItemTables113c(m)) {
      const pTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, torsoClassId)
      if (pTxt !== 0) {
        const dwSpeed = m.u32((pTxt + 0xd8) >>> 0) | 0
        drain = Math.imul(drain, (Math.trunc(dwSpeed / 10) + 1) | 0)
      }
    } else {
      const rec = getItemsTxtRecordPure113c(torsoClassId)
      if (rec !== null) {
        drain = Math.imul(drain, (Math.trunc(rec.dwSpeed / 10) + 1) | 0)
      }
    }
  }
  const drainPct = STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINADRAINPCT, 0) | 0
  if (drainPct !== 0) {
    drain = (drain + Math.trunc(Math.imul(drainPct, drain) / -100)) | 0
  }
  if (drain < 1) drain = 1

  STATLIST_AddUnitStatMemPort113c(m, pPlayer, STAT_STAMINA, -drain, 0)
  if ((STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0) | 0) > 0) {
    return 1
  }
  STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, 0, 0)
  return 0
}

/**
 * `@va D2Game:0x6FC97CB0` (`PLAYER_UpdateHpRegen`):
 * Adds `STAT_HPREGEN (74)` to `STAT_HITPOINTS (6)`, removes `STATE_HEALTHPOT (100)` when `nextHp > maxHp`
 * (`0x6FC97CE2..0x6FC97CFA`), clamps `if (nextHp < 0x100) nextHp = 0x100` (`0x6FC97CFE`), and updates
 * `stat 352` (`0x6FC97D17..0x6FC97D80`).
 */
/**
 * `@va D2Game:0x6FC97CB0` (`PLAYER_UpdateHpRegen`, `eax = pUnit`, `calleePop = 0`, returns `1`):
 * Works for any unit (`player` or `monster`) with non-zero `STAT_HPREGEN (0x4A)`.
 * Clamps `[0x100, GetMaxLife]`, unlinks & frees `STATE_HEALTHPOT (0x64)` list when capped,
 * and emits S2C `0xAB` via `0x6FC9A260` + updates `stat 0x160` if shifted life percentage (`0..0x80`) changed by `> 4`.
 */
export function PLAYER_UpdateHpRegen113c(m: Memory113c, pPlayer: number): number {
  hitD2GameVa113c(0x6FC97CB0)
  const esi = pPlayer >>> 0
  const hpRegen = STATLIST_GetUnitStat113c(m, esi, STAT_HPREGEN, 0) | 0
  if (hpRegen === 0) return 1

  const curHp = STATLIST_GetUnitStat113c(m, esi, STAT_HITPOINTS, 0) | 0
  const maxHp = isSgptDataTablesLoaded113c(m)
    ? STATLIST_GetMaxLifeFromUnit113c(m, esi) | 0
    : STATLIST_GetUnitStat113c(m, esi, STAT_MAXHP, 0) | 0
  let nextHp = (curHp + hpRegen) | 0
  if (nextHp > maxHp) {
    nextHp = maxHp
    const pPotList = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, esi, 0x64)
    if (pPotList !== 0) {
      const fpRemove = m.get(pPotList, D2StatListStrc.fpRemove) >>> 0
      STATLIST_UnlinkSubList113c(m, esi, pPotList)
      if (fpRemove === D2GAME_FP_REMOVE_TIMED_STATE_VA_113C) {
        STATES_OnTimedStateRemoved113c(m, esi, 0x64, pPotList)
      }
      STATLIST_FreeStatListIfNonExtended113c(m, pPotList)
    }
  }
  if (nextHp < 0x100) nextHp = 0x100
  const dotObs = getFrameDotObserver113c()
  const hp0BeforeSet =
    dotObs !== null && esi !== 0 ? (STATLIST_GetUnitStat113c(m, esi, STAT_HITPOINTS, 0) | 0) : nextHp
  STATLIST_SetUnitStat113c(m, esi, STAT_HITPOINTS, nextHp, 0)
  if (dotObs !== null && esi !== 0 && nextHp !== hp0BeforeSet) {
    dotObs([m.u32(esi) | 0, m.u32((esi + 0x0c) >>> 0) >>> 0, hp0BeforeSet, nextHp])
  }

  const prevPct = STATLIST_GetUnitStat113c(m, esi, STAT_LAST_SENT_HP_PCT, 0) & 0xff
  let pctByte = 0x80
  if (esi !== 0) {
    const curShift = (STATLIST_GetUnitStat113c(m, esi, STAT_HITPOINTS, 0) | 0) >> 8
    const maxShift = (isSgptDataTablesLoaded113c(m)
      ? STATLIST_GetMaxLifeFromUnit113c(m, esi) | 0
      : STATLIST_GetUnitStat113c(m, esi, STAT_MAXHP, 0) | 0) >> 8
    if (maxShift > 0 && curShift < maxShift) {
      pctByte = Math.trunc((curShift << 7) / maxShift) & 0xff
    }
  }
  if (Math.abs(prevPct - pctByte) > 4) {
    MONSTER_QueuePacket0xAB_LifeNotify113c(m, esi, pctByte)
    STATLIST_SetUnitStat113c(m, esi, STAT_LAST_SENT_HP_PCT, pctByte, 0)
  }
  return 1
}

/**
 * `@va D2Game:0x6FC97950` (`PLAYER_UpdateManaRegen`):
 * Computes natural mana regen (`max(1, trunc(maxMana / (25 * manaRegenSeconds)))` with `7500` (`0x1D4C`)
 * default divisor, scaled by `mulDiv113c(100 + stat 27, baseRate, 100)`) unless `STATE_INFERNO (85)` is active
 * (`0x6FC97972..0x6FC97980`), then adds `stat 26` (`manarecovery`), removes `STATE_MANAPOT (0x6A)` when
 * `curMana >= maxMana && delta > 0` BEFORE adding `delta` (`0x6FC979FF..0x6FC97A22`), clamps `delta` to
 * `[-curMana, maxMana - curMana]`, and applies `STATLIST_AddUnitStat(pPlayer, STAT_MANA, delta, 0)`.
 */
export function PLAYER_UpdateManaRegen113c(m: Memory113c, pPlayer: number): void {
  hitD2GameVa113c(0x6FC97950)
  if (pPlayer === 0 || m.get(pPlayer, D2UnitStrc.dwUnitType) !== UNIT_PLAYER) return
  const curMana = STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0) | 0
  const maxMana = isSgptDataTablesLoaded113c(m)
    ? STATLIST_GetMaxManaFromUnit113c(m, pPlayer) | 0
    : STATLIST_GetUnitStat113c(m, pPlayer, STAT_MAXMANA, 0) | 0

  let delta = 0
  if (STATES_CheckState113c(m, pPlayer, 85) === 0) {
    const classId = m.get(pPlayer, D2UnitStrc.dwClassId) | 0
    if (classId < 0 || classId >= 7) return
    const charStats = getCharStatsByClassId113c(classId)
    const regenFrames =
      charStats.manaRegenSeconds > 0 ? Math.imul(charStats.manaRegenSeconds, 25) : 7500
    let baseRate = Math.trunc(maxMana / regenFrames) | 0
    if (baseRate < 1) baseRate = 1
    const manaBonusPct = STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANARECOVERYBONUS, 0) | 0
    delta = mulDiv113c((100 + manaBonusPct) | 0, baseRate, 100) | 0
  }

  const flatManaRec = STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANARECOVERY, 0) | 0
  delta = (delta + flatManaRec) | 0

  if (curMana >= maxMana && delta > 0) {
    const pPotList = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pPlayer, 0x6a)
    if (pPotList !== 0) {
      const fpRemove = m.get(pPotList, D2StatListStrc.fpRemove) >>> 0
      STATLIST_UnlinkSubList113c(m, pPlayer, pPotList)
      if (fpRemove === D2GAME_FP_REMOVE_TIMED_STATE_VA_113C) {
        STATES_OnTimedStateRemoved113c(m, pPlayer, 0x6a, pPotList)
      }
      STATLIST_FreeStatListIfNonExtended113c(m, pPotList)
    }
  }

  const maxAdd = (maxMana - curMana) | 0
  if (delta > maxAdd) {
    delta = maxAdd
  }
  const minSub = -curMana | 0
  if (delta < minSub) {
    delta = minSub
  }
  if (delta !== 0) {
    STATLIST_AddUnitStatMemPort113c(m, pPlayer, STAT_MANA, delta, 0)
  }
}

/**
 * `@va D2Game:0x6FC97A50` (`PLAYER_UpdateStaminaRegen`):
 * Jump-table `0x6FC97B04[mode]` (`mode <= 19`):
 * - `mode 1 (NU)` / `mode 5 (TN)` (`0x6FC97A6E`): `baseDelta = maxStam >> 8`
 * - `mode 2 (WL)` (`0x6FC97A7C`): if `curStam < 256` (`0x100`) return, else `baseDelta = maxStam >> 9`
 * - `mode 6 (TW)` (`0x6FC97AA7`): `baseDelta = maxStam >> 9`
 * - `mode 0 (DT)` / `mode 17 (DD)` (`0x6FC97B03`): return
 * - `mode 3 (RN)` / `mode 4 (GH)` / `7..16` / `18..19` (`0x6FC97A92`): if `stat 28 < 1000` (`0x3E8`) return, else `baseDelta = maxStam >> 8`.
 */
export function PLAYER_UpdateStaminaRegen113c(m: Memory113c, pPlayer: number): void {
  hitD2GameVa113c(0x6FC97A50)
  if (pPlayer === 0 || m.get(pPlayer, D2UnitStrc.dwUnitType) !== UNIT_PLAYER) return
  const mode = m.get(pPlayer, D2UnitStrc.dwAnimMode) >>> 0
  if (mode > 19 || mode === 0 || mode === 17) return

  const curStam = STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0) | 0
  const maxStam = isSgptDataTablesLoaded113c(m)
    ? STATLIST_GetMaxStaminaFromUnit113c(m, pPlayer) | 0
    : STATLIST_GetUnitStat113c(m, pPlayer, STAT_MAXSTAMINA, 0) | 0
  const stamBonusPct = STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINARECOVERYBONUS, 0) | 0

  let baseDelta: number
  if (mode === PLRMODE_NEUTRAL || mode === PLRMODE_TOWN_NEUTRAL) {
    baseDelta = maxStam >> 8
  } else if (mode === PLRMODE_WALK) {
    if (curStam < 0x100) return
    baseDelta = maxStam >> 9
  } else if (mode === PLRMODE_TOWN_WALK) {
    baseDelta = maxStam >> 9
  } else {
    if (stamBonusPct < 1000) return
    baseDelta = maxStam >> 8
  }

  const delta =
    stamBonusPct !== 0
      ? (baseDelta + Math.trunc(Math.imul(baseDelta, stamBonusPct) / 100)) | 0
      : baseDelta
  if (delta <= 0) return

  if (curStam < maxStam) {
    let nextStam = (curStam + delta) | 0
    if (nextStam > maxStam) nextStam = maxStam
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, nextStam, 0)
  }
}

/**
 * `@va D2Game:0x6FC99B10` (`PLAYER_Event3_RegenTick`, `ecx = pGame`, `edx = pUnit`, `[esp+4]=nArg0`, `[esp+8]=nArg1`, `calleePop = 8`):
 * Always reschedules `Event 3` (`frame + 1`) forwarding `(nArg0, nArg1)`, skips null/dead-flag (`+0xc6 & 1`) and
 * terminal modes (`player 0/17`, `monster 0/12`), then executes `HP -> Stamina -> Mana` regen in exact order.
 */
export function PLAYER_Event3_RegenTick113c(
  m: Memory113c,
  pGame: number,
  pPlayer: number,
  nArg0 = 0,
  nArg1 = 0,
): void {
  hitD2GameVa113c(0x6FC99B10)
  const frame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
  EVENT_SetEventFull113c(
    m,
    pGame,
    pPlayer,
    PLR_EVENT_STAMINA,
    (frame + 1) >>> 0,
    0,
    nArg0 | 0,
    nArg1 | 0,
  )
  const u = pPlayer >>> 0
  if (u === 0) return
  if ((m.u8((u + 0xc6) >>> 0) & 1) !== 0) return
  const unitType = m.get(u, D2UnitStrc.dwUnitType) >>> 0
  const animMode = m.get(u, D2UnitStrc.dwAnimMode) >>> 0
  if (unitType === UNIT_PLAYER) {
    if (animMode === 0 || animMode === 0x11) return
  } else if (unitType === UNIT_MONSTER) {
    if (animMode === 0 || animMode === 0x0c) return
  } else {
    return
  }
  const rc = getRoomControlKernelState113c(m, pGame)
  const rcGodModeActive =
    rc !== undefined &&
    rc.godMode &&
    unitType === UNIT_PLAYER &&
    matchesRoomControlTargetPlayer113c(m, u, rc.godModeTarget, pGame)
  const hpBeforeRegen = rcGodModeActive ? (STATLIST_GetUnitStat113c(m, u, STAT_HITPOINTS, 0) | 0) : 0
  if (PLAYER_UpdateHpRegen113c(m, u) !== 0) {
    PLAYER_UpdateStaminaRegen113c(m, u)
    PLAYER_UpdateManaRegen113c(m, u)
  }
  if (rcGodModeActive) {
    const minHp = hpBeforeRegen > 256 ? hpBeforeRegen : 256
    const hpAfterRegen = STATLIST_GetUnitStat113c(m, u, STAT_HITPOINTS, 0) | 0
    if (hpAfterRegen < minHp) {
      STATLIST_SetUnitStat113c(m, u, STAT_HITPOINTS, minHp, 0)
    }
  }
}

/**
 * `@va D2Game:0x6FC99A60` (`PLAYER_Event11_PeriodicTick`, `ecx = pGame`, `edx = pPlayer`, `[esp+4..8]` unused, `calleePop = 8`):
 * Unconditionally dispatches `0x6FCBC620` (`PARTY_SendPartyPetsToClient`), `0x6FCB8250` (`PLRINTRO_SendAllPlayerPetsToClient`),
 * and reschedules `Event 11` (`frame + 0x1E`).
 */
export function PLAYER_Event11_PeriodicTick113c(
  m: Memory113c,
  pGame: number,
  pPlayer: number,
): void {
  hitD2GameVa113c(0x6FC99A60)
  const pPlayerData = pPlayer !== 0 ? m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0 : 0
  const pClient = pPlayerData !== 0 ? (m.u32((pPlayerData + 0x9c) >>> 0) >>> 0) : 0
  PARTY_SendPartyPetsToClient113c(m, pGame, pPlayer)
  PLRINTRO_SendAllPlayerPetsToClient113c(m, pClient, pPlayer, pGame)
  const frame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
  EVENT_SetEventFull113c(m, pGame, pPlayer, PLR_EVENT_IDLE, (frame + 0x1e) >>> 0, 0, 0, 0)
}

function startPlayerBlockMode113c(world: FallenSliceWorld113c, pPlayer: number): void {
  const { m, pGame } = world
  const weaponClass = resolvePlayerWeaponClass113c(world, pPlayer)
  PLAYER_StartBlockMode113c(m, pGame, pPlayer, weaponClass, (mem, pg, plr) => {
    const nextFlags = ((mem.get(plr, D2UnitStrc.dwFlags) & ~UNITFLAG_IN_SKILL_ACTION) | 0x01) >>> 0
    mem.set(plr, D2UnitStrc.dwFlags, nextFlags)
    const pu = world.pathUnitByPtr.get(plr)
    if (pu !== undefined) {
      pu.dwAnimMode = PLRMODE_BLOCK
      pu.dwFlags = nextFlags
    }
    if (hasHydratedAnimDataTable113c(mem)) {
      UNITS_SetUnitAnimMode113c(mem, plr, 0, 0)
      UNITS_UpdateAnimFrame113c(mem, plr)
      SUNIT_ScheduleUnitModeAnimEventsFromMem113c(
        mem,
        pg,
        plr,
        PLR_EVENT_MODE_STEP,
        PLR_EVENT_MODE_END,
      )
      return
    }
    const classId = mem.get(plr, D2UnitStrc.dwClassId) >>> 0
    const clip = getCharAnimClipPure113c(classId, PLRMODE_BLOCK, weaponClass)
    writeUnitAnimState113c(mem, plr, 0, 0, clip.frames << 8, 128, 0)
    SUNIT_ScheduleModeAnimEvents113c(mem, pg, plr, clip, 0, 128)
  })
}

function syncPlayerNeutralAnimAfterReset113c(world: FallenSliceWorld113c, pPlayer: number): void {
  const { m } = world
  const nuMode = m.get(pPlayer, D2UnitStrc.dwAnimMode)
  const nextFlags = (m.get(pPlayer, D2UnitStrc.dwFlags) & ~UNITFLAG_IN_SKILL_ACTION) >>> 0
  m.set(pPlayer, D2UnitStrc.dwFlags, nextFlags)
  const pu = world.pathUnitByPtr.get(pPlayer)
  if (pu !== undefined) {
    pu.dwAnimMode = nuMode
    pu.dwFlags = nextFlags
  }
  if (hasHydratedAnimDataTable113c(m)) {
    UNITS_UpdateAnimFrame113c(m, pPlayer)
    return
  }
  const classId = m.get(pPlayer, D2UnitStrc.dwClassId) >>> 0
  const weaponClass = resolvePlayerWeaponClass113c(world, pPlayer)
  const nuClip = getCharAnimClipPure113c(classId, PLRMODE_NEUTRAL, weaponClass)
  writeUnitAnimState113c(m, pPlayer, 0, 0, nuClip.frames << 8, nuClip.speed, 0)
}

function transitionPlayerToNeutral113c(
  world: FallenSliceWorld113c,
  pPlayer: number,
  fromModeEnd = false,
): void {
  const { m, pGame } = world
  if (fromModeEnd) {
    PLAYER_FinishModeAndResetToNeutral113c(m, pGame, pPlayer, 0, 0)
  } else {
    PLAYER_SetNeutralOrTownNeutralMode113c(m, pGame, pPlayer, PLRMODE_NEUTRAL, 0, 0)
  }
  syncPlayerNeutralAnimAfterReset113c(world, pPlayer)
}

/**
 * `@va D2Game:0x6FCFF7B0` (`SUNIT_ScheduleModeAnimEvents`, `esi = pUnit`, `[esp+4] = pGame`, `calleePop = 4`, void):
 * Exact x86 fixed-point animation event scheduler (`0x6FCFF7B0..0x6FCFF902`):
 * reads `pGfxInfo = [pUnit + 0x30]` (`+0x3C` speed, `+0x34` frames256, `D2Common.#10153` `0x6FD7E6B0` event bytes)
 * or `[pUnit + 0x50]` `AnimData.d2` (`+0x4C` `i16` speed, `+0x48` frames256), scans `edi <= (acc >> 8)` (`edi < 0x90`)
 * to emit `Event 0` (`arg14 = evCode` `1..4`, `arg18 = hitIdx++` for codes `1, 2, 4` per `0x6FCFF908`, `0` for `3`),
 * and emits `Event 1` (`MODE_END`) at `ebx + 1` while recording `dwGameFrame << 8` at `[pUnit + 0x44]` when `stepSpeed !== 0`.
 */
export function SUNIT_ScheduleModeAnimEvents113c<T extends PureCharAnimClip113c | number = number>(
  m: Memory113c,
  pGame: number,
  pUnit: number,
  clipOrEvStepType: T = 0 as T,
  startFrameOrEvEndType = 1,
  stepSpeedArg?: number,
): T extends number ? number : void {
  hitD2GameVa113c(0x6FCFF7B0)
  const gameFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
  if (typeof clipOrEvStepType === 'number') {
    const evStepType = clipOrEvStepType
    const evEndType = startFrameOrEvEndType
    const pGfxInfo = m.u32((pUnit + 0x30) >>> 0) >>> 0
    const stepSpeed =
      pGfxInfo !== 0
        ? (m.u32((pUnit + 0x3c) >>> 0) | 0)
        : ((m.u16((pUnit + 0x4c) >>> 0) << 16) >> 16)
    const frameCount256 =
      pGfxInfo !== 0
        ? (m.u32((pUnit + 0x34) >>> 0) | 0)
        : (m.u32((pUnit + 0x48) >>> 0) | 0)
    if (stepSpeed <= 0) {
      const endF = (gameFrame + 1) >>> 0
      EVENT_SetEventFull113c(m, pGame, pUnit, evEndType, endF, 0, 0, 0)
      return endF as never
    }
    const pAnimData = m.u32((pUnit + 0x50) >>> 0)
    let edi = UNITS_GetAnimStartFrame113c(m, pUnit) | 0
    let acc = ((edi << 8) + stepSpeed) | 0
    let ebx = gameFrame
    let hitIdx = 0

    const savedSp = replayStackPtr113c
    const pEvOut = savedSp >>> 0
    replayStackPtr113c = (savedSp + 8) >>> 0
    try {
      while (acc < frameCount256) {
        const frameIdx = acc >> 8
        ebx = (ebx + 1) >>> 0
        while (edi <= frameIdx && edi < 0x90) {
          let evCode = 0
          if (pGfxInfo !== 0) {
            ANIMSEQ_GetEventAtFrame113c(m, pGfxInfo, edi << 8, pEvOut)
            evCode = m.u32(pEvOut) >>> 0
          } else {
            evCode = pAnimData !== 0 ? m.u8((pAnimData + 0x10 + edi) >>> 0) : 0
          }
          if (evCode >= 1 && evCode <= 4) {
            const arg18 = evCode === 1 || evCode === 2 || evCode === 4 ? hitIdx++ : 0
            EVENT_SetEventFull113c(m, pGame, pUnit, evStepType, ebx, 0, evCode, arg18)
          }
          edi++
        }
        acc = (acc + stepSpeed) | 0
      }
    } finally {
      replayStackPtr113c = savedSp
    }
    if (ebx === gameFrame) {
      ebx = (ebx + 1) >>> 0
    }
    const endFrame = (ebx + 1) >>> 0
    EVENT_SetEventFull113c(m, pGame, pUnit, evEndType, endFrame, 0, 0, 0)
    m.setU32((pUnit + 0x44) >>> 0, (gameFrame << 8) >>> 0)
    return endFrame as never
  }

  const clip = clipOrEvStepType as PureCharAnimClip113c
  const startFrame = startFrameOrEvEndType
  const stepSpeed = stepSpeedArg !== undefined ? stepSpeedArg : 0
  if (stepSpeed <= 0) {
    EVENT_SetEventFull113c(m, pGame, pUnit, PLR_EVENT_MODE_END, (gameFrame + 1) >>> 0, 0, 0, 0)
    return undefined as never
  }
  const frameCount256 = clip.frames << 8
  let edi = startFrame | 0
  let acc = ((edi << 8) + stepSpeed) | 0
  let ebx = gameFrame
  let hitIdx = 0

  while (acc < frameCount256) {
    const frameIdx = acc >> 8
    ebx = (ebx + 1) >>> 0
    while (edi <= frameIdx && edi < 0x90) {
      let evCode = 0
      for (const ev of clip.events) {
        if (ev.f === edi) {
          evCode = ev.c
          break
        }
      }
      if (evCode >= 1 && evCode <= 4) {
        const arg18 = evCode === 1 || evCode === 2 || evCode === 4 ? hitIdx++ : 0
        EVENT_SetEventFull113c(m, pGame, pUnit, PLR_EVENT_MODE_STEP, ebx, 0, evCode, arg18)
      }
      edi++
    }
    acc = (acc + stepSpeed) | 0
  }

  if (ebx === gameFrame) {
    ebx = (ebx + 1) >>> 0
  }
  EVENT_SetEventFull113c(m, pGame, pUnit, PLR_EVENT_MODE_END, (ebx + 1) >>> 0, 0, 0, 0)
  return undefined as never
}

function computeNonHydratedPlayerMoveVelocity113c(
  m: Memory113c,
  pPlayer: number,
  isRun: boolean,
): number {
  const statVelPct = STATLIST_GetUnitStat113c(m, pPlayer, STAT_VELOCITYPERCENT, 0) | 0
  const frwStat = STATLIST_GetUnitStat113c(m, pPlayer, STAT_FASTERMOVEVELOCITY, 0) | 0
  let totalPct =
    (statVelPct !== 0 ? statVelPct : 100) +
    computeFrwDiminishingPure113c(frwStat) +
    (isRun ? 50 : 0)
  if (totalPct < 25) totalPct = 25
  return Math.trunc(((6 << 8) * totalPct) / 100) | 0
}

/**
 * `@va D2Game:0x6FC987C0` (`PLAYER_StartModeAttackWithTarget`) + `D2Common.#11129` (`0x6FD80E80`) +
 * `D2Common.#10031` (`0x6FD82220`) + `D2Common.#10819` (`0x6FD83180`):
 * Handle C2S `0x06` (`AttackUnit`: `06 [unitType:u32] [unitId:u32]`) on `pPlayer` during
 * `D2Game.#10040` (`0x6FC4E460`, before `pGame->dwGameFrame++` in `0x6FC4E050`).
 */
function startPlayerWalkOrRun113c(
  world: FallenSliceWorld113c,
  pPlayer: number,
  targetX: number,
  targetY: number,
  pTargetUnit: number,
  isRun: boolean,
): void {
  const { m, pGame } = world
  const pPath = m.get(pPlayer, D2UnitStrc.pPath)
  if (pPath === 0) return
  ensureSliceWorldPathMemory113c(world)
  const isTown = DUNGEON_CheckRoomIsTown113c(m, UNITS_GetRoom113c(m, pPlayer)) !== 0
  // D2Game:0x6FC9865E..0x6FC98684: `PLRMODE_RUN (3)` with `STAT_STAMINA (10) == 0` falls back to walk (`6` town, `2` field).
  const hasStamina = (STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0) | 0) !== 0
  const effRun = isRun && (hasStamina || hasHydratedAnimDataTable113c(m))
  const moveMode = effRun ? PLRMODE_RUN : isTown ? PLRMODE_TOWN_WALK : PLRMODE_WALK
  const animHydrated = hasHydratedAnimDataTable113c(m)

  if (animHydrated) {
    if (pTargetUnit !== 0) {
      const tPos = getUnitPosSubtile113c(m, pTargetUnit)
      PATH_SetTargetPos113c(m, pPath, tPos.x, tPos.y)
      PLAYER_ScheduleAttackActionFrameEvents113c(m, pGame, pPlayer, -2, moveMode, pTargetUnit)
    } else {
      PATH_SetTargetUnit113c(m, pPath, 0)
      PLAYER_SetPathTargetCoordsAndWalk113c(m, pGame, pPlayer, moveMode, targetX, targetY)
    }
    const pu = world.pathUnitByPtr.get(pPlayer)
    if (pu !== undefined) {
      pu.dwAnimMode = m.get(pPlayer, D2UnitStrc.dwAnimMode)
      pu.dwFlags = m.get(pPlayer, D2UnitStrc.dwFlags)
    }
    return
  }

  const prevMode = m.get(pPlayer, D2UnitStrc.dwAnimMode)
  if (prevMode === PLRMODE_RUN && !effRun) {
    STATLIST_ExpireStateListsOnModeChange113c(m, pPlayer, 0)
  }
  const vel = computeNonHydratedPlayerMoveVelocity113c(m, pPlayer, effRun)
  PATH_SetVelocity113c(m, pPath, vel)
  PATH_SetStepNum113c(m, pPath, 0)
  PATH_SetNewDistance113c(m, pPath, 73)
  PATH_SetType113c(m, pPath, 7)
  if (pTargetUnit !== 0) {
    const tPos = getUnitPosSubtile113c(m, pTargetUnit)
    PATH_SetTargetPos113c(m, pPath, tPos.x, tPos.y)
    PATH_SetTargetUnit113c(m, pPath, pTargetUnit)
  } else {
    PATH_SetTargetUnit113c(m, pPath, 0)
    PATH_SetTargetPos113c(m, pPath, targetX, targetY)
  }

  const pts = PATH_Compute113c(m, pPath, pPlayer, 0)
  if (pts <= 0) {
    transitionPlayerToNeutral113c(world, pPlayer)
    return
  }

  UNITROOM_RefreshUnit113c(m, pPlayer)
  const movePlrFlags = (m.get(pPlayer, D2UnitStrc.dwFlags) | 0x01) >>> 0
  m.set(pPlayer, D2UnitStrc.dwFlags, movePlrFlags)
  if (prevMode !== moveMode) {
    m.set(pPlayer, D2UnitStrc.dwAnimMode, moveMode)
    STATLIST_ExpireStateListsOnModeChangeMemPort113c(m, pPlayer)
  } else {
    m.set(pPlayer, D2UnitStrc.dwAnimMode, moveMode)
  }
  const pu = world.pathUnitByPtr.get(pPlayer)
  if (pu !== undefined) {
    pu.dwAnimMode = moveMode
    pu.dwFlags = m.get(pPlayer, D2UnitStrc.dwFlags)
  }
  MONSTER_ClearModeEvents113c(m, pGame, pPlayer)
  MONSTER_RegisterContinuousModeEvent113c(m, pGame, pPlayer)
}

function clearPlayerPendingSkillAction113c(m: Memory113c, pPlayer: number): void {
  const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
  if (pPlayerData !== 0) {
    m.setU32((pPlayerData + 0x150) >>> 0, 0)
    m.setU32((pPlayerData + 0x154) >>> 0, 0)
  }
}

function startPlayerAttackWithTarget113c(
  world: FallenSliceWorld113c,
  pPlayer: number,
  pTarget: number,
): void {
  const { m, pGame } = world
  PLAYER_BindLeftSkillAsUsedK3_113c(m, pPlayer)
  SUNITDMG_FreeAttackerCombatList113c(m, pPlayer, pGame)
  // D2Common.#11129 (0x6FD80E80): bind target unit into pPlayer->pPath (+0x58/+0x5C/+0x60)
  // 0x6FC9889A -> 0x6FCC0830 -> 0x6FCBFC00: if pTarget is a monster in MONMODE_DEAD (12) and skill
  // is not a corpse skill, clears pPath->pTargetUnit = 0 via D2Common.#10819(pPlayer, 0).
  const pPath = m.get(pPlayer, D2UnitStrc.pPath)
  if (pPath !== 0) {
    const isDeadMonsterCorpse =
      pTarget !== 0 &&
      m.get(pTarget, D2UnitStrc.dwUnitType) === UNIT_MONSTER &&
      m.get(pTarget, D2UnitStrc.dwAnimMode) === 12
    UNITS_SetTargetUnitForDynamicUnit113c(m, pPlayer, isDeadMonsterCorpse ? 0 : pTarget)
  }
  const pu = world.pathUnitByPtr.get(pPlayer)

  if (m.get(pPlayer, D2UnitStrc.dwAnimMode) !== PLRMODE_ATTACK1) {
    STATLIST_ExpireStateListsOnModeChangeMemPort113c(m, pPlayer)
  }
  m.set(pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_ATTACK1)
  // 0x6FC987E4..0x6FC98822: `UNITROOM_RefreshUnit` + `dwFlags |= 0x01`, then clear bit 6 (`0x40`) until keyframe `0x6FCC2C51` sets it.
  if (world.hasFullDrlg === true) {
    UNITROOM_RefreshUnit113c(m, pPlayer)
  }
  const nextFlags = (
    (m.get(pPlayer, D2UnitStrc.dwFlags) & ~UNITFLAG_IN_SKILL_ACTION) |
    (world.hasFullDrlg === true ? 0x01 : 0)
  ) >>> 0
  m.set(pPlayer, D2UnitStrc.dwFlags, nextFlags)
  if (pu !== undefined) {
    pu.dwAnimMode = PLRMODE_ATTACK1
    pu.dwFlags = nextFlags
  }

  const classId = m.get(pPlayer, D2UnitStrc.dwClassId) >>> 0
  const weaponClass = resolvePlayerWeaponClass113c(world, pPlayer)
  const clip = getCharAnimClipPure113c(classId, PLRMODE_ATTACK1, weaponClass)
  const stat93 = STATLIST_GetUnitStat113c(m, pPlayer, STAT_FASTERATTACKRATE, 0) | 0
  const stat68 = STATLIST_GetUnitStat113c(m, pPlayer, STAT_ATTACKRATE, 0) | 0
  const stat67 = STATLIST_GetUnitStat113c(m, pPlayer, STAT_VELOCITYPERCENT, 0) | 0
  const stepSpeed = computeRawPlayerAnimSpeedPure113c({
    mode: PLRMODE_ATTACK1,
    classId,
    statAcc: stat93,
    stat68Acc: stat68,
    stat67Acc: stat67,
    weaponClass,
  })
  const startFrame = playerAnimStartFramePure113c(classId, PLRMODE_ATTACK1, weaponClass)

  writeUnitAnimState113c(m, pPlayer, 0, 0, clip.frames << 8, stepSpeed, 0)

  // 0x6FC98812: MONSTER_ClearModeEvents (0x6FD00750) followed by 0x6FCFF7B0 and 0x6FCC0830
  MONSTER_ClearModeEvents113c(m, pGame, pPlayer)
  SUNIT_ScheduleModeAnimEvents113c(m, pGame, pPlayer, clip, startFrame, stepSpeed)
  if (isSgptDataTablesLoaded113c(m)) {
    SKILLS_StartUsedSkill113c(m, pPlayer, pGame)
  }
}

const SLICE_C2S_PKT_SCRATCH_VA = 0x7fb90c00

function writeC2SPacketScratch113c(m: Memory113c, packetBytes: Uint8Array): number {
  const len = packetBytes.length < 64 ? packetBytes.length : 64
  for (let i = 0; i < len; i++) {
    m.setU8((SLICE_C2S_PKT_SCRATCH_VA + i) >>> 0, packetBytes[i]!)
  }
  return SLICE_C2S_PKT_SCRATCH_VA
}

export function buildSliceC2SCallees113c(world: FallenSliceWorld113c): C2SPacketCallees113c {
  return {
    findServerUnit(_mem, _pg, dwUnitType, dwUnitId) {
      if (dwUnitType === UNIT_MONSTER) {
        const foundMon = world.monsterById.get(dwUnitId)
        if (foundMon !== undefined) return foundMon
        // In full-DRLG mode, fall back to `pGame`'s authoritative unit hash (`0x6FD003A0`) so
        // monsters spawned mid-frame or pre-C2S are immediately targetable before the next sync.
        return world.hasFullDrlg && world.pGame !== 0
          ? SUNIT_GetServerUnit113c(world.m, world.pGame, UNIT_MONSTER, dwUnitId >>> 0) >>> 0
          : 0
      }
      const foundAny = world.unitsByKey.get(unitKey(dwUnitType, dwUnitId))
      if (foundAny !== undefined) return foundAny
      // The real handlers look the target up in the game's unit hash (`0x6FD003A0`); the slice
      // world's own maps do not track every unit type (e.g. `UNIT_TILE` warps, type 5).
      return world.pGame !== 0 && (dwUnitType >>> 0) < 6
        ? SUNIT_GetServerUnit113c(world.m, world.pGame, dwUnitType >>> 0, dwUnitId >>> 0) >>> 0
        : 0
    },
    onStartWalkOrRun(mem, _pg, plr, nPlrMode, nX, nY, pTargetUnit) {
      const isRun = nPlrMode === PLRMODE_RUN
      if (pTargetUnit !== 0) {
        const tPos = getUnitPosSubtile113c(mem, pTargetUnit)
        startPlayerWalkOrRun113c(world, plr, tPos.x, tPos.y, pTargetUnit, isRun)
      } else {
        startPlayerWalkOrRun113c(world, plr, nX, nY, 0, isRun)
      }
    },
    onStartAttackOnUnit(mem, pg, plr, pTargetUnit, mode) {
      if (
        mode !== undefined &&
        hasHydratedAnimDataTable113c(mem) &&
        isSgptDataTablesLoaded113c(mem)
      ) {
        applyPlayerPacket113c(mem, pg, plr, mode, pTargetUnit, {
          clearDeadMonsterCorpse: true,
        })
        return
      }
      startPlayerAttackWithTarget113c(world, plr, pTargetUnit)
    },
    onAfterModeStarted(mem, plr) {
      const pu = world.pathUnitByPtr.get(plr)
      if (pu !== undefined) {
        pu.dwAnimMode = mem.get(plr, D2UnitStrc.dwAnimMode)
        pu.dwFlags = mem.get(plr, D2UnitStrc.dwFlags)
      }
    },
  }
}

function shouldUseTargetedMissileFallbackK3_113c(m: Memory113c, pPlayer: number): boolean {
  const pSkill = SKILLS_GetUsedSkillMemPort113c(m, pPlayer) >>> 0
  if (pSkill === 0) return false
  const nSkillId = SKILLS_GetSkillIdFromSkill113c(m, pSkill, 0, 0) | 0
  if (nSkillId < 0) return false
  const pSkillsTxt = SKILLS_GetRecordPtrFast113c(m, nSkillId)
  if (pSkillsTxt === 0) return false
  const srvDo2e = (m.u16((pSkillsTxt + 0x2e) >>> 0) << 16) >> 16
  const wDoFuncIdx = srvDo2e !== 0 ? srvDo2e : ((m.u16((pSkillsTxt + 0x0a) >>> 0) << 16) >> 16)
  const wSrvMissile = (m.u16((pSkillsTxt + 0x46) >>> 0) << 16) >> 16
  if (wDoFuncIdx > 0 || wSrvMissile < 0) return false
  if ((m.u8((pSkillsTxt + 0x04) >>> 0) & 0x02) === 0) return false
  return MISSILES_GetTxtRecordFast113c(m, wSrvMissile) !== 0
}

function stepTargetedMissileKeyframeK3_113c(
  m: Memory113c,
  pGame: number,
  pPlayer: number,
  arg14: number,
  arg18: number,
): void {
  if (pPlayer === 0 || m.u32((pPlayer + 0x2c) >>> 0) === 0) return
  if (m.u32((pPlayer + 0x30) >>> 0) !== 0) {
    UNITS_SetSeqFrameFromLowByte113c(m, pPlayer, arg18 | 0)
  }
  PLAYER_StartModeDispatch113c(m, pGame, pPlayer, arg14, arg18, '1HS', (mem, pg, plr) => {
    const pSkill = SKILLS_GetUsedSkillMemPort113c(mem, plr) >>> 0
    if (pSkill === 0) return 0
    const nSkillId = SKILLS_GetSkillIdFromSkill113c(mem, pSkill, 0, 0) | 0
    if (nSkillId < 0) return 0
    const pSkillsTxt = SKILLS_GetRecordPtrFast113c(mem, nSkillId)
    if (pSkillsTxt === 0) return 0
    if (pg === 0) return 0
    // D2Game:0x6FCC2060 -> 0x6FCC1A01..0x6FCC1A4E: skip dwFlags |= 0x40 and missile pre-spawn
    // below on town/NULL-room abort; delegate to SKILLS_DoUsedSkillAction113c so pUsedSkill is
    // cleared, UNIT_PLAYER enters PLRMODE_TNEUTRAL (5), and 0x6FCBF3B0 still runs.
    const uType = mem.u32(plr >>> 0) | 0
    let isTownBlocked = false
    if (
      (uType === 0 || uType === 1) &&
      (mem.u32((pSkill + 0x0c) >>> 0) & 0x01) === 0 &&
      (mem.u8((pSkillsTxt + 0x05) >>> 0) & 0x01) === 0
    ) {
      const pRoom = UNITS_GetRoom113c(mem, plr)
      isTownBlocked = pRoom === 0 || DUNGEON_CheckRoomIsTownMemPort113c(mem, pRoom) !== 0
    }
    if (isTownBlocked) {
      SKILLS_DoUsedSkillAction113c(mem, plr, pg)
      return 0
    }
    if ((mem.u8((pSkillsTxt + 0x08) >>> 0) & 0x20) !== 0 && SKILLS_CheckSkillManaAndCharges113c(mem, plr) === 0) {
      return 0
    }
    const effLevel = SKILLS_EvaluateSkillLevel113c(mem, plr, pSkill, 1) | 0
    const wSrvMissile = (mem.u16((pSkillsTxt + 0x46) >>> 0) << 16) >> 16
    if (wSrvMissile < 0 || MISSILES_GetTxtRecordFast113c(mem, wSrvMissile) === 0) return 0
    mem.setU32((plr + 0xc4) >>> 0, (mem.u32((plr + 0xc4) >>> 0) | 0x40) >>> 0)
    SKILLS_CreateProjectileAtOffsetWithAmmoCheck_6FCC1880_113c(
      mem as SparseMemory113c,
      0,
      plr >>> 0,
      pg >>> 0,
      wSrvMissile,
      nSkillId,
      effLevel,
      0,
      0,
      0,
      0,
    )
    const rc = SKILLS_DoUsedSkillAction113c(mem, plr, pg)
    if (rc !== 0) {
      if ((mem.u8((pSkillsTxt + 0x04) >>> 0) & 0x01) !== 0) {
        SKILLS_ConsumeThrowOrQuiverQuantityForPlayer_6FCC1790_113c(mem, plr, pg)
      }
      const delayCalc = mem.u32((pSkillsTxt + 0x190) >>> 0)
      const delay = SKILLS_EvalCalcByOffset113c(mem, plr, delayCalc, nSkillId, effLevel) | 0
      if (
        delay > 0 &&
        (mem.u32(plr >>> 0) | 0) === 0 &&
        (mem.u8((pSkillsTxt + 0x10) >>> 0) !== 0x12 || (mem.u32((plr + 0x38) >>> 0) & 0xffffff00) === 0)
      ) {
        const expireFrame = ((mem.u32((pg + 0xa8) >>> 0) | 0) + delay) >>> 0
        for (let ev = mem.u32((plr + 0xdc) >>> 0) >>> 0; ev !== 0; ) {
          const nextEv = mem.u32((ev + 0x24) >>> 0) >>> 0
          if (mem.u8(ev) === 0x0c && (mem.u32((ev + 0x10) >>> 0) >>> 0) === expireFrame) {
            EVENT_FreeNode113c(mem, pg, ev)
            break
          }
          ev = nextEv
        }
        SKILLS_ApplySkillDelayState121OnPlayer_6FCBFF70_113c(mem, delay, plr, pg)
      }
    }
    return rc
  })
}

export interface PlayerStartModeAttackHooks113c {
  /**
   * When true, clears `pPath->pTargetUnit` to `0` if `pTargetUnit` is a dead monster corpse
   * (`dwUnitType === UNIT_MONSTER && dwAnimMode === 12`) and skips target write when `pPath === 0`.
   */
  readonly clearDeadMonsterCorpse?: boolean
  /**
   * Optional override for step 7 (`D2Game:0x6FCFF7B0` `SUNIT_ScheduleModeAnimEvents`).
   * Defaults to `SUNIT_ScheduleModeAnimEvents113c(m, pGame, pUnit)`.
   */
  readonly scheduleAnimEvents?: (m: Memory113c, pGame: number, pUnit: number) => void
  /**
   * Optional callback run immediately after clearing `pUnit->dwFlags &= ~0x40` (step 8)
   * and before `SKILLS_StartUsedSkill113c` (step 9).
   */
  readonly onAfterClearFlag40?: (m: Memory113c, pGame: number, pUnit: number) => void
  /**
   * Optional `SrvSt` dispatcher forwarded to `SKILLS_StartUsedSkill113c` (step 9).
   */
  readonly onSrvStFunc?: SkillsSrvStDispatcherFn113c
}

export function applyPlayerPacket113c(
  worldOrMem: FallenSliceWorld113c | Memory113c,
  pPlayerOrGame: number,
  packetBytesOrPlayer: Uint8Array | number,
  nModeArg = 0,
  pTargetUnitArg = 0,
  hooks?: PlayerStartModeAttackHooks113c,
): void {
  hitD2GameVa113c(0x6FC987C0)
  if ('u32' in worldOrMem) {
    const m = worldOrMem
    const pGame = pPlayerOrGame >>> 0
    const pUnit = (packetBytesOrPlayer as number) >>> 0
    const nMode = nModeArg | 0
    const pTargetUnit = pTargetUnitArg >>> 0
    SUNITDMG_FreeAttackerCombatList113c(m, pUnit, pGame)
    UNITS_ChangeAnimMode113c(m, pUnit, nMode)
    if (pTargetUnit === 0) {
      throw new D2CommonAssertError('0x6fd19ff9', 1214)
    }
    if (hooks?.clearDeadMonsterCorpse === true) {
      const pPath = m.get(pUnit, D2UnitStrc.pPath)
      if (pPath !== 0) {
        const isDeadMonsterCorpse =
          m.get(pTargetUnit, D2UnitStrc.dwUnitType) === UNIT_MONSTER &&
          m.get(pTargetUnit, D2UnitStrc.dwAnimMode) === 12
        UNITS_SetTargetUnitForDynamicUnit113c(m, pUnit, isDeadMonsterCorpse ? 0 : pTargetUnit)
      }
    } else {
      UNITS_SetTargetUnitForDynamicUnit113c(m, pUnit, pTargetUnit)
    }
    SUNIT_InitUnitAnimData113c(m, pUnit)
    MONSTER_ClearModeEvents113c(m, pGame, pUnit)
    if (hooks?.scheduleAnimEvents !== undefined) {
      hooks.scheduleAnimEvents(m, pGame, pUnit)
    } else {
      SUNIT_ScheduleModeAnimEvents113c(m, pGame, pUnit)
    }
    if (pUnit !== 0) {
      m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) & 0xffffffbf) >>> 0)
    }
    if (hooks?.onAfterClearFlag40 !== undefined) {
      hooks.onAfterClearFlag40(m, pGame, pUnit)
    }
    if (hooks?.onSrvStFunc !== undefined) {
      SKILLS_StartUsedSkill113c(m, pUnit, pGame, hooks.onSrvStFunc)
    } else {
      SKILLS_StartUsedSkill113c(m, pUnit, pGame)
    }
    return
  }
  const world = worldOrMem
  const pPlayer = pPlayerOrGame
  const packetBytes = packetBytesOrPlayer as Uint8Array
  if (packetBytes.length === 0) return
  if (
    k4ReplayBridge !== null &&
    k4ReplayBridge.tryApplyQuestAndNpcC2SPacket(world.m, world.pGame, pPlayer, packetBytes, () => {
      syncActRoomsAndUnitsIntoWorld113c(world)
      pruneRemovedUnitsFromWorld113c(world)
    }) !== null
  ) {
    return
  }
  const { m, pGame } = world
  const op = packetBytes[0]!
  const view = new DataView(packetBytes.buffer, packetBytes.byteOffset, packetBytes.byteLength)
  const hasPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) !== 0
  if ((op === 0x01 || op === 0x03) && packetBytes.length >= 5) {
    ensureSliceWorldPathMemory113c(world)
    if (hasPlayerData) {
      const pPkt = writeC2SPacketScratch113c(m, packetBytes)
      const callees = buildSliceC2SCallees113c(world)
      if (op === 0x01) {
        C2S_Packet01_WalkToLocation113c(m, pGame, pPlayer, pPkt, 5, callees)
      } else {
        C2S_Packet03_RunToLocation113c(m, pGame, pPlayer, pPkt, 5, callees)
      }
      return
    }
    const reqMode = op === 0x03 ? PLRMODE_RUN : PLRMODE_WALK
    if (PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, reqMode, 0) === 0) return
    clearPlayerPendingSkillAction113c(m, pPlayer)
    const x = view.getUint16(1, true)
    const y = view.getUint16(3, true)
    startPlayerWalkOrRun113c(world, pPlayer, x, y, 0, op === 0x03)
    return
  }
  if ((op === 0x02 || op === 0x04) && packetBytes.length >= 9) {
    ensureSliceWorldPathMemory113c(world)
    if (hasPlayerData) {
      const pPkt = writeC2SPacketScratch113c(m, packetBytes)
      const callees = buildSliceC2SCallees113c(world)
      if (op === 0x02) {
        C2S_Packet02_WalkToUnit113c(m, pGame, pPlayer, pPkt, 9, callees)
      } else {
        C2S_Packet04_RunToUnit113c(m, pGame, pPlayer, pPkt, 9, callees)
      }
      return
    }
    const reqMode = op === 0x04 ? PLRMODE_RUN : PLRMODE_WALK
    if (PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, reqMode, 0) === 0) return
    clearPlayerPendingSkillAction113c(m, pPlayer)
    const targetType = view.getUint32(1, true)
    const targetId = view.getUint32(5, true)
    let pTarget = 0
    if (targetType === UNIT_MONSTER) {
      const foundMon = world.monsterById.get(targetId)
      pTarget = foundMon !== undefined ? foundMon : 0
    } else {
      const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
      pTarget = foundAny !== undefined ? foundAny : 0
    }
    if (pTarget !== 0) {
      const tPos = getUnitPosSubtile113c(m, pTarget)
      startPlayerWalkOrRun113c(world, pPlayer, tPos.x, tPos.y, pTarget, op === 0x04)
    }
    return
  }
  if (op === 0x3c && packetBytes.length >= 9) {
    const wSkillId = view.getUint16(1, true)
    const bLeft = packetBytes[4]! !== 0 ? 1 : 0
    const dwItemGuid = view.getInt32(5, true)
    if (pGame !== 0) {
      m.set(pPlayer, D2UnitStrc.pGame, pGame)
    }
    const hydrated = isSgptDataTablesLoaded113c(m)
    if (!hydrated && dwItemGuid === -1 && SKILLS_GetSkillById113c(m, pPlayer, wSkillId, -1) === 0) {
      SKILLS_AddSkillToUnit113c(m, pPlayer, wSkillId)
    }
    const pPkt = writeC2SPacketScratch113c(m, packetBytes)
    const rc = C2S_Packet3C_SelectSkill113c(m, pGame, pPlayer, pPkt, 9)
    if (!hydrated && rc !== 0) {
      SKILLS_AssignHandSkillAndSyncAura113c(m, pPlayer, bLeft, wSkillId, dwItemGuid)
    }
    return
  }
  if (op >= 0x0c && op <= 0x11) {
    ensureSliceWorldPathMemory113c(world)
    PLAYER_HandleC2SRightSkillK3_113c(
      m,
      pGame,
      pPlayer,
      packetBytes,
      (targetType, targetId) => {
        if (targetType === UNIT_MONSTER) {
          const foundMon = world.monsterById.get(targetId)
          return foundMon !== undefined ? foundMon : 0
        }
        const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
        return foundAny !== undefined ? foundAny : 0
      },
      (mode, flags) => {
        const pu = world.pathUnitByPtr.get(pPlayer)
        if (pu !== undefined) {
          pu.dwAnimMode = mode
          pu.dwFlags = flags
        }
      },
    )
    return
  }
  if (op === 0x0b) {
    C2S_Packet0B_Noop1Byte113c(m, pGame, pPlayer, 0, packetBytes.length)
    return
  }
  if (op === 0x5f && packetBytes.length >= 5) {
    ensureSliceWorldPathMemory113c(world)
    const pPkt = writeC2SPacketScratch113c(m, packetBytes)
    const callees = buildSliceC2SCallees113c(world)
    C2S_Packet5F_UpdatePlayerPos113c(m, pGame, pPlayer, pPkt, 5, callees)
    return
  }
  if ((op === 0x05 || op === 0x08) && packetBytes.length >= 5) {
    ensureSliceWorldPathMemory113c(world)
    if (isSgptDataTablesLoaded113c(m) && UNITS_GetLeftSkill113c(m, pPlayer) !== 0) {
      const pPkt = writeC2SPacketScratch113c(m, packetBytes)
      const callees = buildSliceC2SCallees113c(world)
      if (op === 0x05) {
        C2S_Packet05_LeftSkillOnLocation113c(m, pGame, pPlayer, pPkt, 5, callees)
      } else {
        C2S_Packet08_RepeatLeftSkillOnLocation113c(m, pGame, pPlayer, pPkt, 5, callees)
      }
    }
    return
  }
  if (
    (op === 0x07 || op === 0x09 || op === 0x0a) &&
    packetBytes.length >= 9
  ) {
    ensureSliceWorldPathMemory113c(world)
    if (isSgptDataTablesLoaded113c(m) && UNITS_GetLeftSkill113c(m, pPlayer) !== 0) {
      const pPkt = writeC2SPacketScratch113c(m, packetBytes)
      const callees = buildSliceC2SCallees113c(world)
      if (op === 0x07) {
        C2S_Packet07_ShiftLeftSkillOnUnit113c(m, pGame, pPlayer, pPkt, 9, callees)
      } else if (op === 0x09) {
        C2S_Packet09_RepeatLeftSkillOnUnit113c(m, pGame, pPlayer, pPkt, 9, callees)
      } else {
        C2S_Packet0A_RepeatShiftLeftSkillOnUnit113c(m, pGame, pPlayer, pPkt, 9, callees)
      }
    }
    return
  }
  if (packetBytes.length < 9 || op !== 0x06) return
  ensureSliceWorldPathMemory113c(world)
  if (isSgptDataTablesLoaded113c(m) && UNITS_GetLeftSkill113c(m, pPlayer) !== 0) {
    const pPkt = writeC2SPacketScratch113c(m, packetBytes)
    const callees = buildSliceC2SCallees113c(world)
    C2S_Packet06_LeftSkillOnUnit113c(m, pGame, pPlayer, pPkt, 9, callees)
    return
  }
  const targetType = view.getUint32(1, true)
  const targetId = view.getUint32(5, true)

  let pTarget = 0
  if (targetType === UNIT_MONSTER) {
    const foundMon = world.monsterById.get(targetId)
    pTarget = foundMon !== undefined ? foundMon : 0
  } else {
    const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
    pTarget = foundAny !== undefined ? foundAny : 0
  }
  if (pTarget === 0) return

  // 0x6FCEE9D0 -> 0x6FCEE620: check melee range via D2Common.#10793 + D2Common.#11138
  const pLeftSkill = UNITS_GetLeftSkill113c(m, pPlayer)
  const bTargetMoving = UNITS_IsUnitMovingBool113c(m, pTarget)
  if (UNITS_CanUnitMeleeAttackTarget113c(m, pPlayer, pTarget, bTargetMoving) === 0) {
    // 0x6FCEE120 -> 0x6FC98430(..., mode = 3): call 0x6FC98430 first, then record pending skill-on-target (+0x150..+0x15C)
    const canRun = PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, PLRMODE_RUN, 0)
    const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
    if (pPlayerData !== 0) {
      m.setU32((pPlayerData + 0x150) >>> 0, 1)
      m.setU32((pPlayerData + 0x154) >>> 0, 0)
      m.setU32((pPlayerData + 0x158) >>> 0, targetType >>> 0)
      m.setU32((pPlayerData + 0x15c) >>> 0, targetId >>> 0)
    }
    if (canRun === 0) return
    const tPos = getUnitPosSubtile113c(m, pTarget)
    startPlayerWalkOrRun113c(world, pPlayer, tPos.x, tPos.y, pTarget, true)
    return
  }

  if (PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, PLRMODE_ATTACK1, pLeftSkill) === 0) return
  clearPlayerPendingSkillAction113c(m, pPlayer)
  startPlayerAttackWithTarget113c(world, pPlayer, pTarget)
}

/**
 * Hydrate a complete `FallenSliceWorld113c` directly from `a1c-memdump-f785.ndjson.gz` and
 * `a1c-coll-f785.bin.gz` in `SparseMemory113c` (with zero legacy dependencies).
 */
export function hydrateFallenSliceFromMemdump113c(
  m: Memory113c,
  snapshot: MemdumpSnapshot113c,
  collRaw: Uint8Array,
): FallenSliceWorld113c {
  let pGame = 0
  let pTimer = 0
  const unitsByKey = new Map<string, number>()
  const monsterById = new Map<number, number>()
  const playerById = new Map<number, number>()
  const roomPtrs = new Set<number>()
  const capturedRanges: Array<readonly [number, number]> = []
  const capturedItemUnits = new Set<number>()

  for (const uEntry of snapshot.mem) {
    let pUnit = 0
    for (const blk of uEntry.blocks) {
      const bytes = decodeHexBytes113c(blk.h)
      const baseAddr = blk.a >>> 0
      capturedRanges.push([baseAddr, (baseAddr + bytes.length) >>> 0])
      for (let i = 0; i < bytes.length; i++) {
        m.setU8((baseAddr + i) >>> 0, bytes[i]!)
      }
      if (blk.n === 'game') {
        if (pGame === 0 && bytes.length < D2GameStrc_SIZE) {
          for (let i = bytes.length; i < D2GameStrc_SIZE; i++) {
            m.setU8((baseAddr + i) >>> 0, 0)
          }
        }
        pGame = baseAddr
      } else if (blk.n === 'timer') pTimer = baseAddr
      else if (blk.n === 'unit') pUnit = baseAddr
      else if (blk.n === 'itemunit') {
        capturedItemUnits.add(baseAddr)
        const iType = m.get(baseAddr, D2UnitStrc.dwUnitType)
        const iId = m.get(baseAddr, D2UnitStrc.dwUnitId)
        unitsByKey.set(unitKey(iType, iId), baseAddr)
      } else if (blk.n === 'room' || blk.n === 'adjroom' || blk.n === 'nearroom') {
        roomPtrs.add(baseAddr)
      } else if (blk.n === 'childstatlist' && bytes.length < D2StatListExStrc_SIZE) {
        for (let i = bytes.length; i < D2StatListExStrc_SIZE; i++) {
          m.setU8((baseAddr + i) >>> 0, 0)
        }
      }
    }
    if (pUnit !== 0) {
      unitsByKey.set(unitKey(uEntry.type, uEntry.id), pUnit)
      if (uEntry.type === UNIT_MONSTER) monsterById.set(uEntry.id, pUnit)
      else if (uEntry.type === UNIT_PLAYER) playerById.set(uEntry.id, pUnit)
    }
  }

  m.set(pGame, D2GameStrc.dwGameFrame, snapshot.frame >>> 0)
  // `a1c-memdump-f785` does not dump `D2ActStrc`, `pMonRegRoomNodes`, `pQuestCtrl`, or tail controllers.
  m.fill((pGame + 0xbc) >>> 0, 20, 0)
  m.fill((pGame + 0xd8) >>> 0, 20, 0)
  m.setU32((pGame + 0x10f4) >>> 0, 0)
  m.fill((pGame + 0x1d00) >>> 0, 0x38, 0)
  // Populate `pGame->pUnitHash` (`+0x1120`) player hash buckets and `clientById` (`pPlayerData+0x9C -> pClient+0x00`)
  const clientById = new Map<number, number>()
  for (const pUnit of playerById.values()) {
    const uId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
    m.set(pGame, D2GameStrc.pUnitHash, pUnit, uId & 0x7f)
    const pPlrData = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
    if (pPlrData !== 0) {
      m.setU32((pPlrData + 0x44) >>> 0, 0)
      const pClient = m.u32(pPlrData + 0x9c) >>> 0
      if (pClient !== 0) {
        const dwClientId = m.u32(pClient) >>> 0
        clientById.set(dwClientId, pUnit)
      }
    }
  }
  // `a1c-memdump-f785` dumps only the first 0x100 bytes of `D2GameStrc`, omitting `pUnitHash`
  // (`+0x1120..+0x1B24`). Rebuild monster buckets (`pGame+0x1320`, D2Game `0x6FD00310`) via genuine
  // `SUNIT_InsertServerUnit113c` so `SUNIT_ValidatePathTargetUnit` (`0x6FD007A0`) resolves captured
  // monsters. Do NOT insert captured items (their static paths are uncaptured).
  for (const pMon of monsterById.values()) {
    SUNIT_InsertServerUnit113c(m, pGame, pMon)
  }

  // Documented capture truncation: `a1c-memdump-f785` dumped 2 of 8 player inventory items (bodyloc 4/5).
  // Terminate the captured item linked list and null grid pointers whose targets were not captured.
  const isCapturedAddr = (addr: number): boolean => {
    const a = addr >>> 0
    if (a === 0) return false
    for (let i = 0; i < capturedRanges.length; i++) {
      const r = capturedRanges[i]!
      if (a >= r[0] && a < r[1]) return true
    }
    return false
  }
  for (const pItem of capturedItemUnits) {
    const pItemData = m.get(pItem, D2UnitStrc.pUnitData) >>> 0
    if (pItemData === 0 || !isCapturedAddr(pItemData)) continue
    for (const linkOff of [0x04, 0x08, 0x10, 0x14]) {
      const linkAddr = (pItemData + 0x5c + linkOff) >>> 0
      const target = m.u32(linkAddr) >>> 0
      if (target !== 0 && !capturedItemUnits.has(target)) {
        m.setU32(linkAddr, 0)
      }
    }
  }
  for (const pPlr of playerById.values()) {
    const pInv = m.get(pPlr, D2UnitStrc.pInventory) >>> 0
    if (pInv === 0 || !isCapturedAddr(pInv)) continue
    let pCur = m.u32((pInv + 0x0c) >>> 0) >>> 0
    if (pCur !== 0 && !capturedItemUnits.has(pCur)) {
      m.setU32((pInv + 0x0c) >>> 0, 0)
      pCur = 0
    }
    let pLastCaptured = 0
    const seen = new Set<number>()
    while (pCur !== 0 && capturedItemUnits.has(pCur) && !seen.has(pCur)) {
      seen.add(pCur)
      pLastCaptured = pCur
      const pData = m.get(pCur, D2UnitStrc.pUnitData) >>> 0
      pCur = pData !== 0 && isCapturedAddr(pData) ? (m.u32((pData + 0x5c + 0x08) >>> 0) >>> 0) : 0
    }
    const rawLast = m.u32((pInv + 0x10) >>> 0) >>> 0
    if (rawLast !== 0 && !capturedItemUnits.has(rawLast)) {
      m.setU32((pInv + 0x10) >>> 0, pLastCaptured)
    }
    const pGrids = m.u32((pInv + 0x14) >>> 0) >>> 0
    const nGrids = m.u32((pInv + 0x18) >>> 0) >>> 0
    if (pGrids !== 0 && nGrids <= 8) {
      for (let g = 0; g < nGrids; g++) {
        const gAddr = (pGrids + g * 0x10) >>> 0
        if (!isCapturedAddr(gAddr)) break
        const gFirst = m.u32((gAddr + 0x00) >>> 0) >>> 0
        const gLast = m.u32((gAddr + 0x04) >>> 0) >>> 0
        const gItems = m.u32((gAddr + 0x0c) >>> 0) >>> 0
        if (gFirst !== 0 && !capturedItemUnits.has(gFirst)) m.setU32((gAddr + 0x00) >>> 0, 0)
        if (gLast !== 0 && !capturedItemUnits.has(gLast)) m.setU32((gAddr + 0x04) >>> 0, 0)
        if (gItems !== 0 && !isCapturedAddr(gItems)) m.setU32((gAddr + 0x0c) >>> 0, 0)
      }
    }
  }

  // Rebind `pTimer->pPool` to a live `0x7088` chunk in `SparseMemory113c`
  m.set(pTimer, D2TimerStrc.pPool, EVENT_AllocChunk113c(m, pGame))
  ensureD2CommonPathGlobals113c(m)
  hydrateD2GameAiDispatchTables113c(m)

  // Checked `pMonStatsTxt` rebase: memdump monsters carry Wine heap pointers into a single contiguous
  // `D2MonStatsTxt` array (stride 0x1A8) that was not dumped. Verify every monster computes the exact
  // same base and aligned stride before rebasing to hydrated `sgpt->pMonStatsTxt` (`sgpt + 0xA78`).
  if (monsterById.size > 0) {
    const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const pHydratedMonStats = sgpt !== 0 ? (m.u32((sgpt + 0xa78) >>> 0) >>> 0) : 0
    const nHydratedMonStats = sgpt !== 0 ? (m.u32((sgpt + 0xa80) >>> 0) >>> 0) : 0
    if (sgpt === 0 || pHydratedMonStats === 0 || nHydratedMonStats === 0) {
      throw new Error('hydrateFallenSliceFromMemdump113c: hydrated sgpt->pMonStatsTxt is missing')
    }
    let expectedCapturedBase: number | null = null
    const monRebaseTargets: Array<readonly [number, number]> = []
    for (const [monId, pMon] of monsterById) {
      const pMonData = m.get(pMon, D2UnitStrc.pUnitData) >>> 0
      if (pMonData === 0) {
        throw new Error(`hydrateFallenSliceFromMemdump113c: monster 1:${monId} has null pMonsterData`)
      }
      const cls = m.get(pMon, D2UnitStrc.dwClassId) >>> 0
      if (cls >= nHydratedMonStats) {
        throw new Error(`hydrateFallenSliceFromMemdump113c: monster 1:${monId} classId=${cls} >= ${nHydratedMonStats}`)
      }
      const rawPtr = m.u32(pMonData) >>> 0
      const rowOff = Math.imul(cls, 0x1a8) >>> 0
      if (rawPtr === 0) {
        throw new Error(`hydrateFallenSliceFromMemdump113c: monster 1:${monId} has null pMonStatsTxt`)
      }
      if ((rawPtr & 3) !== 0) {
        throw new Error(
          `hydrateFallenSliceFromMemdump113c: misaligned pMonStatsTxt 0x${rawPtr.toString(16)} for monster 1:${monId}`,
        )
      }
      if (rawPtr <= rowOff) {
        throw new Error(
          `hydrateFallenSliceFromMemdump113c: invalid/underflow pMonStatsTxt 0x${rawPtr.toString(16)} for monster 1:${monId} (cls=${cls})`,
        )
      }
      const base = (rawPtr - rowOff) >>> 0
      if (expectedCapturedBase === null) {
        expectedCapturedBase = base
      } else if (base !== expectedCapturedBase) {
        const misalign = ((rawPtr - expectedCapturedBase) >>> 0) % 0x1a8 !== 0
        throw new Error(
          misalign
            ? `hydrateFallenSliceFromMemdump113c: misaligned pMonStatsTxt 0x${rawPtr.toString(16)} for monster 1:${monId}`
            : `hydrateFallenSliceFromMemdump113c: inconsistent pMonStatsTxt base for monster 1:${monId}: ` +
                `0x${base.toString(16)} !== 0x${expectedCapturedBase.toString(16)}`,
        )
      }
      monRebaseTargets.push([pMonData, cls])
    }
    for (const [pMonData, cls] of monRebaseTargets) {
      m.setU32(pMonData, (pHydratedMonStats + Math.imul(cls, 0x1a8)) >>> 0)
    }
  }

  // Parse `a1c-coll-f785.bin.gz`: header `(x0, y0, w, h)` + `uint16[w * h]` at byte 16
  const collView = new DataView(collRaw.buffer, collRaw.byteOffset, collRaw.byteLength)
  const cx0 = collView.getUint32(0, true)
  const cy0 = collView.getUint32(4, true)
  const cw = collView.getUint32(8, true)
  const ch = collView.getUint32(12, true)
  const maskCells = new Uint16Array(cw * ch)
  for (let i = 0; i < cw * ch; i++) {
    maskCells[i] = collView.getUint16(16 + i * 2, true)
  }

  const sharedGrid: SlicePathCollisionGrid113c = {
    get(x: number, y: number): number {
      const rx = (x | 0) - cx0
      const ry = (y | 0) - cy0
      if (rx < 0 || ry < 0 || rx >= cw || ry >= ch) return COLLIDE_MASK_INVALID_113C
      return maskCells[ry * cw + rx]!
    },
    set(x: number, y: number, value: number): void {
      const rx = (x | 0) - cx0
      const ry = (y | 0) - cy0
      if (rx < 0 || ry < 0 || rx >= cw || ry >= ch) return
      maskCells[ry * cw + rx] = value & 0xffff
    },
  }

  // Bind native `D2RoomCollisionGridStrc` (`+0x20`) in `Memory113c` for every dumped room
  const roomByPtr = new Map<number, MutablePathRoom113c>()
  for (const rPtr of roomPtrs) {
    const subX = m.get(rPtr, D2ActiveRoomStrc.nSubtileX) | 0
    const subY = m.get(rPtr, D2ActiveRoomStrc.nSubtileY) | 0
    const subW = m.get(rPtr, D2ActiveRoomStrc.nSubtileWidth) | 0
    const subH = m.get(rPtr, D2ActiveRoomStrc.nSubtileHeight) | 0
    bindRoomCollisionGrid113c(m, rPtr, subX, subY, subW, subH, (x, y) => sharedGrid.get(x, y))
    roomByPtr.set(rPtr, {
      ptr: rPtr,
      subX,
      subY,
      subW,
      subH,
      isTown: DUNGEON_CheckRoomIsTown113c(m, rPtr) !== 0,
      adjacentRooms: [],
      grid: sharedGrid,
    })
  }
  for (const [rPtr, roomObj] of roomByPtr) {
    const ppRoomsNear = m.get(rPtr, D2ActiveRoomStrc.ppRoomsNear) >>> 0
    const nRoomsNear = m.get(rPtr, D2ActiveRoomStrc.nRoomsNear) >>> 0
    const adjList: MutablePathRoom113c[] = []
    if (ppRoomsNear !== 0 && nRoomsNear <= 32) {
      for (let i = 0; i < nRoomsNear; i++) {
        const nearPtr = m.u32(ppRoomsNear + i * 4) >>> 0
        if (nearPtr === 0 || nearPtr === rPtr) continue
        const adj = roomByPtr.get(nearPtr)
        if (adj !== undefined) adjList.push(adj)
      }
    }
    roomObj.adjacentRooms = adjList
  }

  // Normalize Wine `D2Game.dll` (`0x01990000`) `pfnThink` VAs to `0x6FC20000` and build minion lists
  const minionIdsByLeaderId = new Map<number, number[]>()
  for (const [monId, pMon] of monsterById) {
    const pMonData = m.get(pMon, D2UnitStrc.pUnitData)
    if (pMonData === 0) continue
    const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral)
    if (pAiGen === 0) continue
    const rawThink = m.get(pAiGen, D2AiGeneralStrc.pfnThink) >>> 0
    if (rawThink !== 0 && ((rawThink - 0x83130) & 0xffff) === 0) {
      m.set(pAiGen, D2AiGeneralStrc.pfnThink, VA_AI_FALLEN_113C)
    } else if (rawThink !== 0 && ((rawThink - 0x838b0) & 0xffff) === 0) {
      m.set(pAiGen, D2AiGeneralStrc.pfnThink, VA_AI_ZOMBIE_113C)
    }
    m.set(pAiGen, D2AiGeneralStrc.pCommandHead, 0)
    m.set(pAiGen, D2AiGeneralStrc.pCommandTail, 0)

    const pGroup = m.get(pAiGen, D2AiGeneralStrc.pGroup)
    const leaderId = m.get(pAiGen, D2AiGeneralStrc.dwLeaderId)
    const leaderType = m.get(pAiGen, D2AiGeneralStrc.dwLeaderType)
    if (pGroup !== 0 && leaderType === 1 && leaderId !== monId) {
      let list = minionIdsByLeaderId.get(leaderId)
      if (list === undefined) {
        list = []
        minionIdsByLeaderId.set(leaderId, list)
      }
      list.unshift(monId) // `0x6FC40CF0` prepends newest spawned minion first
    }
  }

  const pathUnitByPtr = new Map<number, MutablePathUnit113c>()
  for (const pUnit of unitsByKey.values()) {
    if (m.get(pUnit, D2UnitStrc.dwUnitType) === UNIT_ITEM) continue
    const pPath = m.get(pUnit, D2UnitStrc.pPath)
    const pu: MutablePathUnit113c = {
      pUnit,
      pPath,
      dwUnitType: m.get(pUnit, D2UnitStrc.dwUnitType),
      dwClassId: m.get(pUnit, D2UnitStrc.dwClassId),
      dwUnitId: m.get(pUnit, D2UnitStrc.dwUnitId),
      dwAnimMode: m.get(pUnit, D2UnitStrc.dwAnimMode),
      dwFlags: m.get(pUnit, D2UnitStrc.dwFlags),
      dwFlagEx: m.get(pUnit, D2UnitStrc.dwFlags2),
    }
    pathUnitByPtr.set(pUnit, pu)
  }

  const world: FallenSliceWorld113c = {
    m,
    pGame,
    pTimer,
    hasFullDrlg: false,
    playerKillsById: new Map<number, number>(),
    dirtyKillPlayerIds: new Set<number>(),
    unitsByKey,
    monsterById,
    playerById,
    clientById,
    pathUnitByPtr,
    roomByPtr,
    minionIdsByLeaderId,
    lastFrameOrd: [],
    lastFrameDmg: [],
  }
  attachSliceWorldCallbacks113c(world)
  return world
}

/**
 * `@va D2Game:0x6FC4E460` (`D2Game.#10040`) + `@va D2Game:0x6FC4E050` (`D2Game.#10008` per-frame step):
 * 1. Drain incoming C2S packets (`0x6FC4E485..0x6FC4E4A3`) while `pGame->dwGameFrame` is still at `N`.
 * 2. Increment `pGame->dwGameFrame` to `N + 1` (`0x6FC4E053..0x6FC4E063`).
 * 3. Execute `EVENT_UpdateTimers113c` (`0x6FCAF070`) across partitions `[2, 0, 1, 3, 4]`.
 * 4. Clear per-tick room-sync dirty flags (`dwFlags &= ~0x80001`).
 */
export function stepFallenSliceFrame113c(
  worldOrMem: FallenSliceWorld113c | Memory113c,
  c2sPacketsOrGame: ReadonlyArray<readonly [clientId: number, hexPayload: string]> | number = [],
  dwTickMsArg?: number,
): number {
  hitD2GameVa113c(0x6FC4E050)
  if ('u32' in worldOrMem) {
    const m = worldOrMem
    const pGame = (c2sPacketsOrGame as number) >>> 0
    let dwTickMs = dwTickMsArg !== undefined ? (dwTickMsArg >>> 0) : 0
    if (dwTickMsArg === undefined) {
      try {
        dwTickMs = m.u32(0x6fd18d10) >>> 0
      } catch {
        dwTickMs = 0
      }
    }
    const dwFrame = ((m.u32((pGame + 0xa8) >>> 0) | 0) + 1) | 0
    m.setU32((pGame + 0xa8) >>> 0, dwFrame >>> 0)
    const debugHook = m.u32((pGame + 0x1dc8) >>> 0) | 0
    if (debugHook === 3) {
      throw new D2CommonAssertError('0x6fd19ff9', 0xdc7)
    }
    GAME_StepActEnvironmentCycles113c(m, pGame)
    GAME_UpdateTickRateMetrics113c(m, pGame, { getTickCountMs: () => dwTickMs })
    // D2Game:0x6FC4E0D0 -> 0x6FC4CBE0 -> 0x6FC67820 -> 0x6FC67660 -> 0x6FD0FDB0(8):
    // wire full regpop/initAmbientMonster/objects/presets callees on raw-memory overload too.
    GAME_UpdateActRooms113c(m, pGame, buildActRoomsCalleesForGame113c(pGame))
    EVENT_UpdateTimers113c(m, pGame, () => {})
    GAME_StepClientJoinStatesAndTimeouts113c(m, pGame, dwTickMs)
    GAME_ClearAllActRoomUpdateLists113c(m, pGame)
    ACT_FreeAllActRoomPortalLists113c(m, pGame)
    if (dwFrame % 20 === 0) {
      QUESTS_StepQuestTimers113c(m, pGame)
    }
    if (dwFrame % 12 === 0) {
      GAME_DeactivateUnusedRoomsTick113c(m, pGame)
    }
    if (dwFrame % 11 === 0) {
      for (let actIdx = 0; actIdx < 5; actIdx++) {
        const pActCur = m.u32((pGame + 0xbc + actIdx * 4) >>> 0) >>> 0
        if (pActCur !== 0) {
          DUNGEON_UpdateInactiveLevels113c(m, pActCur)
        }
      }
    }
    GAME_ExpireItemsAndMinionListsPeriodic113c(m, pGame)
    return 0
  }
  const world = worldOrMem
  const c2sPackets = c2sPacketsOrGame as ReadonlyArray<readonly [clientId: number, hexPayload: string]>
  attachSliceWorldCallbacks113c(world)
  const prevDefaultSUnitDmgHooks = getDefaultSUnitDmgHooks113c()
  setDefaultSUnitDmgHooks113c(buildSliceMeleeCombatHooks113c(world, () => {}))
  try {
  const { m, pGame } = world
  world.lastFrameOrd.length = 0
  world.lastFrameDmg.length = 0
  ensureSliceWorldPathMemory113c(world)

  for (const [clientId, hexPayload] of c2sPackets) {
    const pPlayer = world.clientById?.get(clientId >>> 0)
    if (pPlayer === undefined || pPlayer === 0) {
      throw new Error(`Unmapped C2S clientId ${clientId}`)
    }
    applyPlayerPacket113c(world, pPlayer, decodeHexBytes113c(hexPayload))
  }

  const nextFrame = ((m.get(pGame, D2GameStrc.dwGameFrame) >>> 0) + 1) >>> 0
  m.set(pGame, D2GameStrc.dwGameFrame, nextFrame)
  syncVirtualTickCountK3_113c(m, nextFrame)
  if (hasHydratedItemTables113c(m) || world.hasFullDrlg === true) {
    GAME_StepActEnvironmentCycles113c(m, pGame)
    GAME_UpdateTickRateMetrics113c(m, pGame)
    if (hasHydratedItemTables113c(m) && m.u32((pGame + 0x10f4) >>> 0) !== 0) {
      QUESTS_StepQuestTimers113c(m, pGame)
    }
  }

  // 0x6FC4E050 step 1: `GAME_UpdateActRooms` (`0x6FC4CBE0` / `0x6FCBD5B0`)
  let bRoomListDirty = 0
  for (let actIdx = 0; actIdx < 5; actIdx++) {
    const pActCur = m.u32((pGame + 0xbc + actIdx * 4) >>> 0) >>> 0
    if (pActCur !== 0 && (m.u32((pActCur + 0x54) >>> 0) >>> 0) !== 0) {
      bRoomListDirty = 1
      break
    }
  }
  if (bRoomListDirty !== 0) {
    const actCallees = buildActRoomsCallees113c(world)
    GAME_UpdateActRooms113c(m, pGame, actCallees)
    syncActRoomsAndUnitsIntoWorld113c(world)
  }

  const k2MeleeDotHooksBase: K2GapMeleeDotHooks113c = MISSILE_BuildK3Hooks113c(
    (_mem, _pg, pDefender, pAttacker, bUpdatePetKill = 1) => {
      const defType = m.get(pDefender, D2UnitStrc.dwUnitType)
      if (defType === UNIT_MONSTER) {
        const curMode = m.get(pDefender, D2UnitStrc.dwAnimMode)
        if (curMode !== 0 && curMode !== 12) {
          attachSliceWorldCallbacks113c(world)
          killMonsterWithQuestAfterDeath113c(world, pDefender, pAttacker, bUpdatePetKill)
        }
      } else if (defType === UNIT_PLAYER) {
        const curMode = m.get(pDefender, D2UnitStrc.dwAnimMode) | 0
        if (curMode !== 0 && curMode !== 0x11) {
          const installedTempArena = prepareArenaForPlayerDeath113c(m, pGame, pDefender)
          PLAYER_StartModeOnUnit113c(
            m,
            pGame,
            pDefender,
            pAttacker,
            0,
            0,
            0,
            0,
            0,
            undefined,
            pAttacker !== 0 ? (m.u32(pAttacker >>> 0) >>> 0) : 6,
            pAttacker !== 0 ? (m.u32(((pAttacker >>> 0) + 0x0c) >>> 0) >>> 0) : 0xffffffff,
          )
          cleanupUnusedTempDeathArena113c(m, pGame, installedTempArena)
          const pu = world.pathUnitByPtr.get(pDefender)
          if (pu !== undefined) {
            pu.dwAnimMode = m.get(pDefender, D2UnitStrc.dwAnimMode) >>> 0
            pu.dwFlags = m.get(pDefender, D2UnitStrc.dwFlags) >>> 0
          }
        }
      }
    },
  )
  const baseSrvDoMissile = k2MeleeDotHooksBase.srvDoMissile
  const baseSrvHitMissile = k2MeleeDotHooksBase.srvHitMissile
  const k2MeleeDotHooks: K2GapMeleeDotHooks113c = k2MeleeDotHooksBase
  k2MeleeDotHooksBase.srvDoMissile = (mem, wSrvDoIdx, fnVa, pg, pMis) => {
    if ((fnVa >>> 0) === 0x6fc60280) {
      return MISSILE_SrvDo_PeriodicRadialDamageAndStep_6FC60280_113c(
        mem as SparseMemory113c,
        pg,
        pMis,
      )
    }
    if ((fnVa >>> 0) === 0x6fc5f9f0) {
      return MISSILES_SrvDo13_SpawnOppositeSubMissilesAlongStep_6FC5F9F0_113c(
        mem,
        pg,
        pMis,
        k2MeleeDotHooks,
      )
    }
    if (baseSrvDoMissile !== undefined) {
      return baseSrvDoMissile(mem, wSrvDoIdx, fnVa, pg, pMis)
    }
    return 1
  }
  k2MeleeDotHooksBase.srvHitMissile = (mem, wSrvHitIdx, fnVa, pg, pMis, pTgt) => {
    if ((fnVa >>> 0) === 0x6fc5ab30) {
      return MISSILE_SrvHit_SpawnSubMissileAndCopyTargetX_6FC5AB30_113c(
        mem,
        pg,
        pMis,
        pTgt,
      )
    }
    if ((fnVa >>> 0) === 0x6fc5b5f0) {
      return MISSILE_SrvHit_RadialStatsDamageByAuraRange_6FC5B5F0_113c(
        mem,
        pg,
        pMis,
        pTgt,
      )
    }
    if ((fnVa >>> 0) === 0x6fc5bb60) {
      return QUESTS_Act3KurastTemplesSequenceFilter_6FC5BB60_113c(
        mem,
        pg,
        pMis,
        pTgt,
      )
    }
    if (baseSrvHitMissile !== undefined) {
      return baseSrvHitMissile(mem, wSrvHitIdx, fnVa, pg, pMis, pTgt)
    }
    return 1
  }

  const fired = EVENT_UpdateTimers113c(m, pGame, (_mem, _g, pUnit, evType, arg14, arg18, pfnHandler, pNode) => {
    if (pUnit === 0) return
    const uType = m.get(pUnit, D2UnitStrc.dwUnitType)
    const uId = m.get(pUnit, D2UnitStrc.dwUnitId)

    if (uType === UNIT_PLAYER) {
      if (evType === PLR_EVENT_MODE_STEP) {
        const mode = m.get(pUnit, D2UnitStrc.dwAnimMode)
        if (
          mode === PLRMODE_WALK ||
          mode === PLRMODE_RUN ||
          mode === PLRMODE_TOWN_WALK ||
          mode === 19
        ) {
          // 0x6FC99A10 (`PLAYER_StepAnimationModeTick`) -> 0x6FD279D0[mode] = 0x6FC99B90 (locomotion step)
          let finishedMoveToNeutral = false
          PLAYER_StepAnimationModeTick113c(m, pGame, pUnit, arg14, arg18, (mem, pg, plr) => {
            const pPath = mem.get(plr, D2UnitStrc.pPath)
            if (pPath === 0) return 1
            if (
              pg !== 0 &&
              isSgptDataTablesLoaded113c(mem) &&
              STATES_CheckState113c(mem, plr, 0x0d) !== 0
            ) {
              SKILLS_SpawnBlazeTrailMissileOnStep_6FC639A0_113c(mem as SparseMemory113c, plr, pg)
              syncActRoomsAndUnitsIntoWorld113c(world)
            }
            // D2Game:0x6FC99BB8..0x6FC99BD5: in `PLRMODE_RUN (3)`, call `PLAYER_DrainRunStamina (0x6FC97BB0)`;
            // if it returns `0` (stamina exhausted), immediately downgrade to `PLRMODE_WALK (2)` via
            // `PLAYER_StartWalkOrRunMode (0x6FC98610)` before stepping the path at `0x6FC99BDA`.
            const liveMode = mem.get(plr, D2UnitStrc.dwAnimMode) >>> 0
            if (liveMode === PLRMODE_RUN && PLAYER_DrainRunStamina113c(mem, plr) === 0 && pg !== 0) {
              if (hasHydratedAnimDataTable113c(mem)) {
                PLAYER_StartWalkOrRunMode113c(mem, PLRMODE_WALK, plr, pg)
              } else {
                const inTown = DUNGEON_CheckRoomIsTown113c(mem, UNITS_GetRoom113c(mem, plr)) !== 0
                STATLIST_ExpireStateListsOnModeChange113c(mem, plr, 0)
                mem.set(plr, D2UnitStrc.dwAnimMode, inTown ? PLRMODE_TOWN_WALK : PLRMODE_WALK)
                PATH_SetVelocity113c(mem, pPath, computeNonHydratedPlayerMoveVelocity113c(mem, plr, false))
              }
              const puWalk = world.pathUnitByPtr.get(plr)
              if (puWalk !== undefined) {
                puWalk.dwAnimMode = mem.get(plr, D2UnitStrc.dwAnimMode) >>> 0
                puWalk.dwFlags = mem.get(plr, D2UnitStrc.dwFlags) >>> 0
              }
            }
            if (pg !== 0 && isSgptDataTablesLoaded113c(mem)) {
              SUNIT_ValidatePathTargetUnit113c(mem, plr, pg)
            }
            const stepped = PATH_Step113c(mem, plr, 0)
            if (UNITS_GetPathRoomRefreshFlag113c(mem, plr) !== 0) {
              SUNIT_UpdateUnitPositionAndRoom113c(mem, 0, plr, pg)
            }
            recordPlayerWalkBreadcrumbK3_113c(mem, pg, plr)
            if (stepped === 0) {
              const pPlayerData = mem.get(plr, D2UnitStrc.pUnitData) >>> 0
              if (pPlayerData !== 0 && mem.u32((pPlayerData + 0x150) >>> 0) !== 0) {
                const interactAction = mem.u32((pPlayerData + 0x154) >>> 0) | 0
                const targetType = PLAYER_GetParam158_113c(mem, plr) >>> 0
                const targetId = PLAYER_GetParam15C_113c(mem, plr) >>> 0
                if (interactAction < 0) {
                  mem.setU32((pPlayerData + 0x150) >>> 0, 0)
                  PLAYER_FinishModeAndResetToNeutral113c(mem, pg, plr, arg14, arg18)
                  syncPlayerNeutralAnimAfterReset113c(world, plr)
                  if (k4ReplayBridge !== null) {
                    k4ReplayBridge.executeQueuedPlayerEntityInteract(
                      mem,
                      pg,
                      plr,
                      interactAction,
                      targetType,
                      targetId,
                    )
                  } else {
                    const arenaField = ((pg >>> 0) + 0x1d28) >>> 0
                    const needTmpArena = (pg >>> 0) !== 0 && (mem.u32(arenaField) >>> 0) === 0
                    if (needTmpArena) {
                      const tmpArenaVa = 0x7e1ff000
                      mem.fill(tmpArenaVa, 0x10, 0)
                      mem.setU32(arenaField, tmpArenaVa)
                    }
                    try {
                      C2S_ExecuteEntityInteractionOrRunToTarget_6FCF01D0_113c(
                        mem as SparseMemory113c,
                        targetType >>> 0,
                        pg >>> 0,
                        interactAction === -2 ? 1 : 0,
                        plr >>> 0,
                        targetId >>> 0,
                      )
                      if (plr !== 0 && mem.u32(plr >>> 0) === 0) {
                        const pPd = mem.u32((plr + 0x14) >>> 0) >>> 0
                        if (pPd !== 0) {
                          mem.setU32((pPd + 0x150) >>> 0, 0)
                        }
                      }
                      PLAYER_FinishModeAndResetToNeutral113c(mem, pg >>> 0, plr >>> 0, 0, 0)
                    } finally {
                      if (needTmpArena) {
                        mem.setU32(arenaField, 0)
                      }
                    }
                  }
                  syncActRoomsAndUnitsIntoWorld113c(world)
                  return 1
                }
                if (
                  interactAction >= 0 &&
                  isSgptDataTablesLoaded113c(mem) &&
                  hasHydratedAnimDataTable113c(mem)
                ) {
                  const pSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(mem, plr, interactAction) >>> 0
                  if (pSkill === 0) {
                    PLAYER_FinishModeAndResetToNeutral113c(mem, pg, plr, arg14, arg18)
                    syncPlayerNeutralAnimAfterReset113c(world, plr)
                    mem.setU32((pPlayerData + 0x150) >>> 0, 0)
                    return 1
                  }
                  const nPlrMode = SKILLS_GetSkillSlotIndex113c(mem, plr, pSkill) | 0
                  let pTarget = 0
                  if (targetType === UNIT_MONSTER) {
                    const foundMon = world.monsterById.get(targetId)
                    pTarget = foundMon !== undefined ? foundMon : 0
                  } else {
                    const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
                    pTarget = foundAny !== undefined ? foundAny : 0
                  }
                  if (pTarget === 0 && pg !== 0) {
                    pTarget = SUNIT_GetServerUnit113c(mem, pg, targetType, targetId) >>> 0
                  }
                  const arrivalCallees: C2SPacketCallees113c = {
                    findServerUnit(_m2, _pg2, dwType2, dwId2) {
                      if (dwType2 === UNIT_MONSTER) {
                        const foundMon2 = world.monsterById.get(dwId2)
                        return foundMon2 !== undefined ? foundMon2 : 0
                      }
                      const foundAny2 = world.unitsByKey.get(unitKey(dwType2, dwId2))
                      return foundAny2 !== undefined ? foundAny2 : 0
                    },
                    onStartAttackOnUnit(m2, pg2, plr2, tgt2, mode2) {
                      PLAYER_StartCastSkillOnUnitK3_113c(m2, pg2, plr2, mode2, tgt2)
                    },
                    onAfterModeStarted(m2, plr2) {
                      const pu2 = world.pathUnitByPtr.get(plr2)
                      if (pu2 !== undefined) {
                        pu2.dwAnimMode = m2.get(plr2, D2UnitStrc.dwAnimMode)
                        pu2.dwFlags = m2.get(plr2, D2UnitStrc.dwFlags)
                      }
                    },
                  }
                  // D2Game:0x6FC99D54 -> 0x6FC98430 (`PLAYER_StartModeOnUnit`) runs unconditionally
                  // even when `SUNIT_GetServerUnit(targetType, targetId)` returns NULL, so missing
                  // pending targets invoke `D2Common:0x6FD62C00` (`LOGGING_WriteLockedEntry`) 1:1.
                  PLAYER_StartModeOnUnit113c(
                    mem,
                    pg,
                    plr,
                    pTarget,
                    nPlrMode,
                    0,
                    0,
                    0,
                    pSkill,
                    arrivalCallees,
                    targetType,
                    targetId,
                  )
                  mem.setU32((pPlayerData + 0x150) >>> 0, 0)
                  return 1
                }
                mem.setU32((pPlayerData + 0x150) >>> 0, 0)
                mem.setU32((pPlayerData + 0x154) >>> 0, 0)
                if (interactAction >= 0 && isSgptDataTablesLoaded113c(mem)) {
                  SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(mem, plr, interactAction)
                }
                let pTarget = 0
                if (targetType === UNIT_MONSTER) {
                  const foundMon = world.monsterById.get(targetId)
                  pTarget = foundMon !== undefined ? foundMon : 0
                } else {
                  const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
                  pTarget = foundAny !== undefined ? foundAny : 0
                }
                if (pTarget !== 0 && SUNIT_IsDeadOrDying113c(mem, pTarget) === 0) {
                  startPlayerAttackWithTarget113c(world, plr, pTarget)
                  return 1
                }
              }
              finishedMoveToNeutral = true
              return 2
            }
            return 1
          })
          if (finishedMoveToNeutral) {
            syncPlayerNeutralAnimAfterReset113c(world, pUnit)
          }
        } else if (
          mode === 10 ||
          mode === 14 ||
          mode === 15 ||
          mode === 16 ||
          mode === 13 ||
          ((mode === 7 || mode === 8 || mode === 11 || mode === 12 || mode === 18) &&
            PLAYER_IsNonMeleeSequenceSkillK3_113c(m, pUnit))
        ) {
          const prevMonsters = new Set<number>(world.monsterById.values())
          const pUsedSeq = SKILLS_GetUsedSkillMemPort113c(m, pUnit) >>> 0
          const seqFlags = pUsedSeq !== 0 ? (SKILLS_GetFlags113c(m, pUsedSeq) | 0) : 0
          if (mode === 18 && (seqFlags & 1) !== 0 && isSgptDataTablesLoaded113c(m)) {
            ensureSliceWorldPathMemory113c(world)
            attachSliceWorldCallbacks113c(world)
            PLAYER_StartModeDispatch113c(
              m,
              pGame,
              pUnit,
              arg14,
              arg18,
              '',
              (mem, pg, plr) => SKILLS_DoUsedSkillActionK3_113c(mem, plr, pg, k2MeleeDotHooks),
              true,
            )
            const puSeq = world.pathUnitByPtr.get(pUnit)
            if (puSeq !== undefined) {
              puSeq.dwAnimMode = m.get(pUnit, D2UnitStrc.dwAnimMode)
              puSeq.dwFlags = m.get(pUnit, D2UnitStrc.dwFlags)
            }
          } else if (shouldUseTargetedMissileFallbackK3_113c(m, pUnit)) {
            stepTargetedMissileKeyframeK3_113c(m, pGame, pUnit, arg14, arg18)
          } else {
            PLAYER_StepSkillKeyframeK3_113c(m, pGame, pUnit, arg14, arg18, k2MeleeDotHooks)
          }
          syncActRoomsAndUnitsIntoWorld113c(world)
          for (const u of world.monsterById.values()) {
            if (prevMonsters.has(u)) continue
            if (
              m.get(u, D2UnitStrc.dwAnimMode) !== 1 &&
              (m.get(u, D2UnitStrc.dwFlags) & 0x10) !== 0 &&
              EVENT_GetNextEventFrame113c(m, u, MON_EVENT_MODE_END) === 0
            ) {
              MONSTER_ClearModeEvents113c(m, pGame, u)
              SUNIT_ScheduleModeAnimEvents113c(m, pGame, u, MON_EVENT_MODE_STEP, MON_EVENT_MODE_END)
            }
          }
          pruneRemovedUnitsFromWorld113c(world)
        } else if (
          mode >= PLRMODE_ATTACK1 &&
          mode <= 18 &&
          mode !== 17 &&
          mode !== 9 &&
          mode !== 13
        ) {
          // 0x6FD279D0[mode] = 0x6FC99170 (`PLAYER_StartModeDispatch` -> `0x6FCC2060` -> `0x6FCC19A0` -> `0x6FCC2C40`)
          if (arg14 === 1 || arg14 === 2) {
            const pPath = m.get(pUnit, D2UnitStrc.pPath)
            const pDef = pPath !== 0 ? m.get(pPath, D2DynamicPathStrc.pTargetUnit) : 0
            const pUsed = SKILLS_GetUsedSkillMemPort113c(m, pUnit) >>> 0
            if (pUsed !== 0 && isSgptDataTablesLoaded113c(m)) {
              ensureSliceWorldPathMemory113c(world)
              attachSliceWorldCallbacks113c(world)
              let recordedHit = false
              let hitAtt = pUnit
              let hitDef = pDef
              let hitRetDmg = 0
              const meleeHooks = buildSliceMeleeCombatHooks113c(world, (pAtt, pD, ret) => {
                recordedHit = true
                hitAtt = pAtt
                hitDef = pD
                hitRetDmg = ret
              })
              PLAYER_StartModeDispatch113c(m, pGame, pUnit, arg14, arg18, '1HS', (mem, pg, plr) =>
                SKILLS_DoUsedSkillAction113c(
                  mem,
                  plr,
                  pg,
                  (doIdx, skId, effLvl) => {
                    if (doIdx === 2) {
                      return SKILLS_ApplyMeleeHitAuraStatesAndExecuteEvents_6FCC3220_113c(
                        mem,
                        pg,
                        plr,
                        skId,
                        effLvl,
                        meleeHooks,
                      )
                    }
                    if (doIdx === 120) {
                      return SKILLS_SrvDo_DruidChargeUpHit_6FC66000_113c(
                        mem as SparseMemory113c,
                        pg,
                        plr,
                        skId,
                        effLvl,
                      )
                    }
                    return 1
                  },
                  meleeHooks,
                ),
              )
              const puAtk = world.pathUnitByPtr.get(pUnit)
              if (puAtk !== undefined) {
                puAtk.dwAnimMode = m.get(pUnit, D2UnitStrc.dwAnimMode)
                puAtk.dwFlags = m.get(pUnit, D2UnitStrc.dwFlags)
              }
              syncActRoomsAndUnitsIntoWorld113c(world)
              if (recordedHit) {
                world.lastFrameDmg.push({
                  att: [m.get(hitAtt, D2UnitStrc.dwUnitType), m.get(hitAtt, D2UnitStrc.dwUnitId)],
                  def: [m.get(hitDef, D2UnitStrc.dwUnitType), m.get(hitDef, D2UnitStrc.dwUnitId)],
                  ret: hitRetDmg,
                })
              }
            } else if (pDef !== 0) {
              const nextFlags =
                (m.get(pUnit, D2UnitStrc.dwFlags) | UNITFLAG_IN_SKILL_ACTION) >>> 0
              m.set(pUnit, D2UnitStrc.dwFlags, nextFlags)
              const pu = world.pathUnitByPtr.get(pUnit)
              if (pu !== undefined) pu.dwFlags = nextFlags
              SUNITDMG_ExecuteMissileOrMeleeDmg113c(world, pUnit, pDef)
            }
          }
        }
      } else if (evType === PLR_EVENT_MODE_END) {
        const curPlrMode = m.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0
        if (
          curPlrMode === 4 ||
          curPlrMode === PLRMODE_ATTACK1 ||
          curPlrMode === 8 ||
          curPlrMode === PLRMODE_BLOCK ||
          (curPlrMode >= 10 && curPlrMode <= 16) ||
          curPlrMode === 18
        ) {
          transitionPlayerToNeutral113c(world, pUnit, true)
        }
        if (
          (curPlrMode === 0 || curPlrMode === 4 || curPlrMode === 0x13) &&
          (m.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0) === curPlrMode
        ) {
          PLAYER_FinishModeAndResetToNeutral113c(m, pGame, pUnit, arg14, arg18)
          const puDone = world.pathUnitByPtr.get(pUnit)
          if (puDone !== undefined) {
            puDone.dwAnimMode = m.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0
            puDone.dwFlags = m.get(pUnit, D2UnitStrc.dwFlags) >>> 0
          }
          if (curPlrMode === 0) {
            syncActRoomsAndUnitsIntoWorld113c(world)
          }
        }
      } else if (evType === PLR_EVENT_STAMINA) {
        PLAYER_Event3_RegenTick113c(m, pGame, pUnit)
      } else if (evType === 5) {
        const sm = m as SparseMemory113c
        let syncAfterEvent5 = false
        SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c(sm, pGame, pUnit, arg14, arg18, {
          onSrvDoFunc: (_mem, pfn, pg, pu, skId, lvl) => {
            if ((pfn >>> 0) === 0x6fc65af0) {
              return SKILLS_EventFunc05_MoltenBoulderOrPerFrameAura_6FC65AF0_113c(
                sm,
                pg,
                pu,
                skId,
                lvl,
              )
            }
            if ((pfn >>> 0) === 0x6fc65850) {
              syncAfterEvent5 = true
              return SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c(
                sm,
                pg,
                pu,
                skId,
                lvl,
              )
            }
            return SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c(sm, pg, pu, skId, lvl)
          },
        })
        if (syncAfterEvent5) {
          syncActRoomsAndUnitsIntoWorld113c(world)
        }
      } else if (evType === 6) {
        EVENT_HandleFreeHoverMsg_6FC99AA0_113c(m as SparseMemory113c, pGame, pUnit, arg14, arg18)
      } else if (evType === PLR_EVENT_IDLE) {
        PLAYER_Event11_PeriodicTick113c(m, pGame, pUnit)
      } else if (evType === 8) {
        SKILLS_Event08_AuraPulseTick113c(m, pGame, pUnit, arg14, arg18)
      } else if (evType === 9) {
        SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c(
          m as SparseMemory113c,
          pGame,
          pUnit,
          arg14,
          arg18,
        )
      } else if (evType === 12) {
        let hadChannelStateRemove6FC62290 = false
        const pEx = m.u32((pUnit + 0x5c) >>> 0) >>> 0
        if (pEx !== 0 && (m.u32((pEx + 0x10) >>> 0) | 0) < 0) {
          for (let listOff = 0x3c; listOff <= 0x40 && !hadChannelStateRemove6FC62290; listOff += 4) {
            let sub = m.u32((pEx + listOff) >>> 0) >>> 0
            while (sub !== 0) {
              const sFlags = m.u32((sub + 0x10) >>> 0)
              if (
                (sFlags & 0x02) !== 0 &&
                (nextFrame === 0 || (m.u32((sub + 0x18) >>> 0) | 0) <= (nextFrame | 0)) &&
                m.u32((sub + 0x38) >>> 0) === 0x6fc62290
              ) {
                hadChannelStateRemove6FC62290 = true
                break
              }
              sub = m.u32((sub + 0x2c) >>> 0) >>> 0
            }
          }
        }
        PLAYER_Event0C_ExpireTimedStatsWithSyncK3_113c(
          m,
          pGame,
          pUnit,
          arg14,
          arg18,
          k2MeleeDotHooks,
        )
        if (hadChannelStateRemove6FC62290) {
          const nextFlags = (m.get(pUnit, D2UnitStrc.dwFlags) | UNITFLAG_IN_SKILL_ACTION) >>> 0
          m.set(pUnit, D2UnitStrc.dwFlags, nextFlags)
          const pu = world.pathUnitByPtr.get(pUnit)
          if (pu !== undefined) pu.dwFlags = nextFlags
        }
      } else if (evType === 13) {
        // `D2Game:0x6FD1BB74[13]` (`0x6FC93570`): `UNIT_PLAYER` Event `0x0D` (`PLRTRADE_Event0D_StepTradeState`),
        // driving player-trade post-modification cooldown states (`7 -> 8 -> 3`, `5 -> 6 -> 3`, `0x0E -> 0x0F -> 0x10`).
        D2Game_6FC93570_113c(m as SparseMemory113c, pGame, pUnit, arg14, arg18)
      }
      return
    }

    if (uType === UNIT_MONSTER) {
      const isPersistent = (m.get(pNode, D2EventStrc.fFlags) & 0x04) !== 0
      const phase = isPersistent ? 2 : 1
      const preMode = m.get(pUnit, D2UnitStrc.dwAnimMode)
      world.lastFrameOrd.push([phase, evType, uType, uId, preMode])

      const pMonDataEv = m.get(pUnit, D2UnitStrc.pUnitData)
      const pAiGenEv = pMonDataEv !== 0 ? m.get(pMonDataEv, D2MonsterDataStrc.pAiGeneral) : 0
      const pfnEvThink = pAiGenEv !== 0 ? (m.get(pAiGenEv, D2AiGeneralStrc.pfnThink) >>> 0) : 0
      const trackEvPreThink = pfnEvThink !== 0x6fca26b0
      if (trackEvPreThink) inPreThinkAiDriverDepth113c++
      try {
        MONSTER_DispatchEvent113c(m, pGame, pUnit, evType, arg14, arg18, {
          onModeStep(_m, _pg, pMon, entry) {
            if (entry.pfnStep === VA_MONSTER_STEP_WALK_113C) {
              const preStall = snapshotMonsterAiPreState113c(world, pMon)
              const hadTrailState =
                STATES_CheckState113c(m, pMon, 0x0d) !== 0 ||
                STATES_CheckState113c(m, pMon, 0x16) !== 0
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  MONSTER_StepWalk113c(world, pMon)
                },
                world.hasFullDrlg === true,
              )
              fixMonsterNoTargetStallDelay113c(world, pMon, preStall)
              if (hadTrailState) {
                syncActRoomsAndUnitsIntoWorld113c(world)
              }
            } else if (entry.pfnStep === VA_MONSTER_STEP_RUN_113C) {
              const preStall = snapshotMonsterAiPreState113c(world, pMon)
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  MONSTER_StepRun113c(world, pMon)
                },
                world.hasFullDrlg === true,
              )
              fixMonsterNoTargetStallDelay113c(world, pMon, preStall)
            } else if (entry.pfnStep === VA_MONSTER_STEP_ATTACK_113C) {
              const preStall = snapshotMonsterAiPreState113c(world, pMon)
              const prevMonStep = new Set(world.monsterById.values())
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  stepMonsterAttackOrSkillActionK3_113c(world, pMon, arg14, k2MeleeDotHooks)
                },
                world.hasFullDrlg === true,
              )
              fixMonsterNoTargetStallDelay113c(world, pMon, preStall)
              for (const u of world.monsterById.values()) {
                if (prevMonStep.has(u)) continue
                const uMode = m.get(u, D2UnitStrc.dwAnimMode)
                if (
                  uMode !== 1 &&
                  !MONSTER_IsContinuousMode113c(m, u, uMode) &&
                  (m.get(u, D2UnitStrc.dwFlags) & 0x10) !== 0
                ) {
                  let hasModeEnd = false
                  let pEv = m.get(u, D2UnitStrc.pEventFirst) >>> 0
                  while (pEv !== 0) {
                    if (
                      m.get(pEv, D2EventStrc.nType) === MON_EVENT_MODE_END &&
                      (m.get(pEv, D2EventStrc.fFlags) & 0x09) === 0
                    ) {
                      hasModeEnd = true
                      break
                    }
                    pEv = m.get(pEv, D2EventStrc.pUnitNext) >>> 0
                  }
                  if (!hasModeEnd) {
                    MONSTER_ClearModeEvents113c(m, pGame, u)
                    SUNIT_ScheduleModeAnimEvents113c(m, pGame, u, MON_EVENT_MODE_STEP, MON_EVENT_MODE_END)
                  }
                }
              }
            } else if (entry.pfnStep === 0x6fc96f20) {
              const seqRes =
                MONSTER_StepSkillCastAnim_6FC96F20_113c(m, pGame, pMon, undefined, {
                  onAnimFinished(_m2, _pg2, mon2) {
                    const preStall = snapshotMonsterAiPreState113c(world, mon2)
                    MONSTER_EndToAiOrNeutral113c(world, mon2)
                    fixMonsterNoTargetStallDelay113c(world, mon2, preStall)
                  },
                  onDoUsedSkillAction(m2, mon2, pg2) {
                    bindK2KernelGlobals113c(m2)
                    SKILLS_DoUsedSkillActionK3_113c(m2, mon2, pg2, k2MeleeDotHooks)
                    syncActRoomsAndUnitsIntoWorld113c(world)
                  },
                }) | 0
              if (seqRes === 2) {
                return
              }
              const puSeq = world.pathUnitByPtr.get(pMon)
              if (puSeq !== undefined) {
                puSeq.dwAnimMode = m.get(pMon, D2UnitStrc.dwAnimMode)
                puSeq.dwFlags = m.get(pMon, D2UnitStrc.dwFlags)
                puSeq.dwFlagEx = m.get(pMon, D2UnitStrc.dwFlags2)
              }
            } else if (entry.pfnStep === VA_MONSTER_STEP_KNOCKBACK_113C) {
              MONSTER_TickPathStepAndAnim_6FC96A10_113c(m, pGame, pMon, { world })
            } else if (entry.pfnStep === VA_MONSTER_STEP_SKILL3_113C) {
              // D2Game:0x6FD1A538[10].pfnStep -> 0x6FC959B0 (inject canonical 0x6FD01930 owner)
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  MONMODE_StepPathAndAdvanceToMode11_6FC959B0_113c(m, pGame, pMon, (mem, pg, pu) => {
                    ensureSliceWorldPathMemory113c(world)
                    return world.hasFullDrlg === true
                      ? MONSTER_StepPath113c(mem, pu, pg, true)
                      : MONSTER_StepPath113c(world, pu)
                  })
                },
                world.hasFullDrlg === true,
              )
              const puS3 = world.pathUnitByPtr.get(pMon)
              if (puS3 !== undefined) {
                puS3.dwAnimMode = m.get(pMon, D2UnitStrc.dwAnimMode)
                puS3.dwFlags = m.get(pMon, D2UnitStrc.dwFlags)
                puS3.dwFlagEx = m.get(pMon, D2UnitStrc.dwFlags2)
              }
            } else if (entry.pfnStep === VA_MONSTER_STEP_DEATH_113C) {
              // D2Game:0x6FD1A498[0].pfnStep -> 0x6FC959F0 (inject canonical 0x6FD01930 owner)
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  MONMODE_StepPathOrFinishToDeadMode12_6FC959F0_113c(m, pGame, pMon, (mem, pg, pu) => {
                    ensureSliceWorldPathMemory113c(world)
                    return world.hasFullDrlg === true
                      ? MONSTER_StepPath113c(mem, pu, pg, true)
                      : MONSTER_StepPath113c(world, pu)
                  })
                },
                world.hasFullDrlg === true,
              )
              const puDt = world.pathUnitByPtr.get(pMon)
              if (puDt !== undefined) {
                puDt.dwAnimMode = m.get(pMon, D2UnitStrc.dwAnimMode)
                puDt.dwFlags = m.get(pMon, D2UnitStrc.dwFlags)
                puDt.dwFlagEx = m.get(pMon, D2UnitStrc.dwFlags2)
              }
            } else if (entry.pfnStep === VA_MONSTER_CLEAR_STEP_113C) {
              MONSTER_ClearStepEvents113c(m, pGame, pMon)
            }
          },
          onModeEnd(_m, _pg, pMon, entry) {
            if (entry.pfnEnd === VA_MONSTER_END_DEATH_113C) {
              MONSTER_EndDeath113c(world, pMon)
              syncActRoomsAndUnitsIntoWorld113c(world)
            } else if (entry.pfnEnd === VA_MONSTER_END_KNOCKBACK_113C) {
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  MONSTER_StartGetHitOrScheduleAi_6FC965E0_113c(m, pGame, pMon)
                },
                world.hasFullDrlg === true,
              )
            } else if (
              entry.pfnEnd === VA_MONSTER_END_MODE8_CAST_A_113C ||
              entry.pfnEnd === VA_MONSTER_END_MODE8_CAST_B_113C
            ) {
              const fnMode8End =
                entry.pfnEnd === VA_MONSTER_END_MODE8_CAST_A_113C
                  ? MONSTER_StartMode8CastA_6FC96A50_113c
                  : MONSTER_StartMode8CastB_6FC96B20_113c
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  fnMode8End(m, pGame, pMon, (m2, _pg2, mon2) => {
                    const pMonData2 = m2.get(mon2, D2UnitStrc.pUnitData)
                    const pAiGen2 =
                      pMonData2 !== 0 ? m2.get(pMonData2, D2MonsterDataStrc.pAiGeneral) : 0
                    const pfnThink2 =
                      pAiGen2 !== 0 ? (m2.get(pAiGen2, D2AiGeneralStrc.pfnThink) >>> 0) : 0
                    if (pfnThink2 !== 0) {
                      runMonsterAiDriver113c(world, mon2, pfnThink2)
                    }
                  })
                },
                world.hasFullDrlg === true,
              )
            } else if (entry.pfnEnd === VA_MONSTER_END_TO_AI_113C) {
              const preStall = snapshotMonsterAiPreState113c(world, pMon)
              preserveMonsterSameRoomCoordNode113c(
                m,
                pMon,
                () => {
                  MONSTER_EndToAiOrNeutral113c(world, pMon)
                },
                world.hasFullDrlg === true,
              )
              fixMonsterNoTargetStallDelay113c(world, pMon, preStall)
            }
          },
          onAiThink(_m, _pg, pMon, _pAiGen, pfnThink) {
            runMonsterAiDriver113c(world, pMon, pfnThink)
          },
          onStatRegen(mem, pg, pMon, a1, a2) {
            const dotHooks: K2GapMeleeDotHooks113c = {
              ...k2MeleeDotHooks,
              killUnit(m2, pg2, pDef, pAtt, bAwardExp) {
                m2.setU32((pDef + 0xb0) >>> 0, 0)
                k2MeleeDotHooks.killUnit?.(m2, pg2, pDef, pAtt, bAwardExp)
              },
            }
            MONSTER_Event03_RegenAndPoisonTick113c(mem, pg, pMon, a1, a2, dotHooks)
          },
          onOtherEvent(mem, pg, pMon, ev, _hVa, a1, a2) {
            if (ev === 5) {
              const sm = mem as SparseMemory113c
              let syncAfterEvent5 = false
              SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c(sm, pg, pMon, a1, a2, {
                onSrvDoFunc: (_m2, pfn, pg2, pu2, skId, lvl) => {
                  if ((pfn >>> 0) === 0x6fc65af0) {
                    return SKILLS_EventFunc05_MoltenBoulderOrPerFrameAura_6FC65AF0_113c(
                      sm,
                      pg2,
                      pu2,
                      skId,
                      lvl,
                    )
                  }
                  if ((pfn >>> 0) === 0x6fc65850) {
                    syncAfterEvent5 = true
                    return SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c(
                      sm,
                      pg2,
                      pu2,
                      skId,
                      lvl,
                    )
                  }
                  return SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c(sm, pg2, pu2, skId, lvl)
                },
              })
              if (syncAfterEvent5) {
                syncActRoomsAndUnitsIntoWorld113c(world)
              }
            } else if (ev === 6) {
              MONSTER_EventHoverMsgTimeout_6FC96570_113c(mem as SparseMemory113c, pg, pMon, a1, a2)
            } else if (ev === 7) {
              MONSTER_Event7_MonUModEvent2_113c(mem, pg, pMon, a1, a2)
              syncActRoomsAndUnitsIntoWorld113c(world)
              pruneRemovedUnitsFromWorld113c(world)
            } else if (ev === 8) {
              SKILLS_Event08_AuraPulseTick113c(mem, pg, pMon, a1, a2)
            } else if (ev === 9) {
              SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c(
                mem as SparseMemory113c,
                pg,
                pMon,
                a1,
                a2,
              )
            } else if (ev === 10) {
              MONSTER_Event10_ClearMonsterFields34And38_113c(mem, pg, pMon, a1, a2)
            } else if (ev === 12) {
              MONSTER_Event12_ExpireTimedStats113c(mem, pg, pMon, a1, a2, k2MeleeDotHooks)
            }
          },
        })
      } finally {
        if (trackEvPreThink) inPreThinkAiDriverDepth113c--
      }
      return
    }

    if (uType === 3) {
      const savedGame14 = m.u32((pGame + 0x14) >>> 0) >>> 0
      const savedGameD8 = m.get(pGame, D2UnitStrc.pEventFirst) >>> 0
      m.set(pGame, D2UnitStrc.pEventFirst, 0)
      try {
        MISSILE_DispatchFrameTick113c(m, pGame, pUnit, k2MeleeDotHooks)
      } finally {
        m.setU32((pGame + 0x14) >>> 0, savedGame14)
        m.set(pGame, D2UnitStrc.pEventFirst, savedGameD8)
      }
      const misId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
      let pBucketMis = m.u32((pGame + 0x1920 + (misId & 0x7f) * 4) >>> 0) >>> 0
      let stillLinked = false
      while (pBucketMis !== 0) {
        if (pBucketMis === (pUnit >>> 0)) {
          stillLinked = true
          break
        }
        pBucketMis = m.u32((pBucketMis + 0xe4) >>> 0) >>> 0
      }
      if (!stillLinked && m.get(pUnit, D2UnitStrc.pEventFirst) !== 0) {
        MISSILE_DestroyDataAndEvents113c(m, pUnit, pGame)
      }
    } else if (uType === UNIT_ITEM) {
      dispatchItemTimerEventK3_113c(m, pGame, pUnit, evType, pfnHandler, arg14, arg18)
    }
    },
    [
      (mem, pg, pt, slot, disp) =>
        EVENT_ExecuteMissileEvents113c(mem, pg, pt, slot, {
          allowZeroHandler: true,
          dispatchMissileEvent: (m2, fn, g2, u, ev, a14, a18, node) =>
            disp(m2, g2, u, ev, a14, a18, fn, node !== undefined ? node : 0),
        }),
      (mem, pg, pt, slot, disp) =>
        EVENT_ExecutePlayerEvents113c(mem, pg, pt, slot, {
          dispatchPlayerEvent: (m2, g2, u, ev, a14, a18, node) =>
            disp(m2, g2, u, ev, a14, a18, 0, node !== undefined ? node : 0),
        }),
      (mem, pg, pt, slot, disp) =>
        EVENT_ExecuteMonsterEvents113c(mem, pg, pt, slot, {
          dispatchMonsterEvent: (m2, g2, u, ev, a14, a18, node) =>
            disp(m2, g2, u, ev, a14, a18, 0, node !== undefined ? node : 0),
        }),
      (mem, pg, pt, slot) => EVENT_ExecuteObjectEvents113c(mem, pg, pt, slot),
      (mem, pg, pt, slot, disp) =>
        EVENT_ExecuteItemEvents113c(mem, pg, pt, slot, {
          allowZeroHandler: true,
          dispatchItemEvent: (m2, fn, g2, u, ev, a14, a18, node) =>
            disp(m2, g2, u, ev, a14, a18, fn, node !== undefined ? node : 0),
        }),
    ],
  )

  // 0x6FC4E07D -> 0x6FC4D9B0 (`GAME_StepClientJoinStatesAndTimeouts`) -> 0x6FC6B400 (`CLIENTS_UpdatePlayerRoom`)
  // Note: `0x6FC6B400` syncs `pOldRoom`'s adjacent units FIRST (`0x6FCBDEC0`), then changes rooms via
  // `CLIENTS_SetPlayerCurrentRoom113c` (`0x6FC6B1D0`, emitting `0x07`/`0x08`) and triggers `onRoomChanged`.
  const pClient = hasLoadedU32_113c(m, (pGame + 0x88) >>> 0)
    ? (m.u32((pGame + 0x88) >>> 0) >>> 0)
    : 0
  if (pClient !== 0) {
    if (world.dirtyKillPlayerIds !== undefined && world.playerKillsById !== undefined && world.dirtyKillPlayerIds.size > 0) {
      const pArenaCtrl = m.u32((pGame + 0x1d28) >>> 0) >>> 0
      for (const plrId of world.dirtyKillPlayerIds) {
        const pDirtyPlr = world.playerById.get(plrId)
        if (pDirtyPlr !== undefined && pDirtyPlr !== 0) {
          const pPlrData = m.get(pDirtyPlr, D2UnitStrc.pUnitData) >>> 0
          const pArenaUnit = pPlrData !== 0 ? (m.u32((pPlrData + 0x34) >>> 0) >>> 0) : 0
          const kc = world.playerKillsById.get(plrId)
          if (pArenaUnit !== 0 && pArenaCtrl !== 0) {
            if (m.u32((pArenaUnit + 4) >>> 0) === 0) {
              m.setU16(pArenaUnit, (kc !== undefined ? kc : 0) & 0xffff)
              m.setU32((pArenaUnit + 4) >>> 0, 1)
            } else {
              world.playerKillsById.set(plrId, m.u16(pArenaUnit) & 0xffff)
            }
            m.setU32((pArenaCtrl + 8) >>> 0, (m.u32((pArenaCtrl + 8) >>> 0) | 0x400) >>> 0)
            world.dirtyKillPlayerIds.delete(plrId)
          }
        }
      }
    }
    const buildClientRoomOpts = (pTargetClient: number, pTargetPlr: number) => ({
      syncCallees: buildClientRoomSyncCallees113c(world, pTargetClient, pTargetPlr),
      ignoreActDirtyFlag: true,
      skipArenaSync: false,
      skipRefreshUnit: false,
      onRoomChanged: () => {
        if (world.hasFullDrlg === true) {
          syncActRoomsAndUnitsIntoWorld113c(world)
        }
      },
    })
    if (hasHydratedItemTables113c(m) || world.hasFullDrlg === true) {
      GAME_StepClientJoinStatesAndTimeouts113c(m, pGame, 0, {
        getClientRoomOpts: (_mem, pWalkClient, pWalkPlr) =>
          buildClientRoomOpts(pWalkClient, pWalkPlr),
      })
      if (
        world.dirtyKillPlayerIds !== undefined &&
        world.dirtyKillPlayerIds.size > 0 &&
        world.playerKillsById !== undefined
      ) {
        let pWalkClient = pClient
        let clientGuard = 0
        const visitedClients = new Set<number>()
        while (pWalkClient !== 0 && clientGuard++ < 64 && !visitedClients.has(pWalkClient)) {
          visitedClients.add(pWalkClient)
          const pNextClient = hasLoadedU32_113c(m, (pWalkClient + 0x4a8) >>> 0)
            ? (m.u32((pWalkClient + 0x4a8) >>> 0) >>> 0)
            : 0
          const pWalkPlr = hasLoadedU32_113c(m, (pWalkClient + 0x174) >>> 0)
            ? (m.u32((pWalkClient + 0x174) >>> 0) >>> 0)
            : 0
          if (pWalkPlr !== 0) {
            const plrId = m.get(pWalkPlr, D2UnitStrc.dwUnitId) >>> 0
            if (world.dirtyKillPlayerIds.has(plrId)) {
              const kc = world.playerKillsById.get(plrId)
              S2C_SendPacket65_PlayerKillCount113c(m, pWalkClient, plrId, kc !== undefined ? kc : 0)
              world.dirtyKillPlayerIds.delete(plrId)
            }
          }
          pWalkClient = pNextClient
        }
      }
    } else {
      let pWalkClient = pClient
      let clientGuard = 0
      const visitedClients = new Set<number>()
      while (pWalkClient !== 0 && clientGuard++ < 64 && !visitedClients.has(pWalkClient)) {
        visitedClients.add(pWalkClient)
        const pNextClient = hasLoadedU32_113c(m, (pWalkClient + 0x4a8) >>> 0)
          ? (m.u32((pWalkClient + 0x4a8) >>> 0) >>> 0)
          : 0
        if (
          !hasLoadedU32_113c(m, (pWalkClient + 0x174) >>> 0) ||
          !hasLoadedU32_113c(m, (pWalkClient + 0x1b4) >>> 0)
        ) {
          pWalkClient = pNextClient
          continue
        }
        const pWalkRealPlr = m.u32((pWalkClient + 0x174) >>> 0) >>> 0
        const canVerifyOrReadPlayer =
          hasLoadedByte113c(m, (pWalkClient + 0x3d4) >>> 0) &&
          ((m.u8((pWalkClient + 0x3d4) >>> 0) & 1) !== 0 ||
            pWalkRealPlr === 0 ||
            (hasLoadedU32_113c(m, (pWalkClient + 0x1a8) >>> 0) &&
              hasLoadedU32_113c(m, (pWalkClient + 0x16c) >>> 0) &&
              hasLoadedU32_113c(m, (pWalkClient + 0x170) >>> 0)))
        if (canVerifyOrReadPlayer) {
          CLIENTS_UpdatePlayerRoom113c(
            m,
            pWalkClient,
            pGame,
            buildClientRoomOpts(pWalkClient, pWalkRealPlr),
          )
        }
        if (
          world.dirtyKillPlayerIds !== undefined &&
          world.dirtyKillPlayerIds.size > 0 &&
          world.playerKillsById !== undefined
        ) {
          const pWalkPostPlr = hasLoadedU32_113c(m, (pWalkClient + 0x174) >>> 0)
            ? (m.u32((pWalkClient + 0x174) >>> 0) >>> 0)
            : 0
          if (pWalkPostPlr !== 0) {
            const plrId = m.get(pWalkPostPlr, D2UnitStrc.dwUnitId) >>> 0
            if (world.dirtyKillPlayerIds.has(plrId)) {
              const kc = world.playerKillsById.get(plrId)
              S2C_SendPacket65_PlayerKillCount113c(m, pWalkClient, plrId, kc !== undefined ? kc : 0)
              world.dirtyKillPlayerIds.delete(plrId)
            }
          }
        }
        pWalkClient = pNextClient
      }
    }
  }

  // 0x6FCBD850 + 0x6FD00860 end-of-frame room update sweep: clears inventory update nodes
  // (`0x6FCBB3B0`), unit notify lists (`+0xEC`), dirty GFX state dwords (`pStateFlags[6..11]`),
  // `pRoom->pUpdateList`, and per-tick sync bits.
  // CRITICAL ORDERING: `GAME_ClearAllActRoomUpdateLists113c` (`0x6FCBD850`) MUST run BEFORE
  // `UNITROOM_ClearUpdateQueue113c` wipes `pRoom + 0x1C` so `0x6FCBB3B0` sees live update-list
  // units and cleans up `pInventory->pFirstNode`, `D2ItemData+0x14`, `dwFlagsEx`, and `flag 1`
  // consumed items (preventing infinite S2C re-broadcasts).
  // Full snapshots and fresh full-DRLG bridge worlds both carry the tables `0x6FD00860` /
  // `0x6FCBB3B0` need, so both run the genuine end-of-frame unit reset; only table-less legacy
  // slices keep the reduced fallback below. (Without it a fresh world never clears
  // `dwFlagsEx & 1` / statlist flag `0x100`, and `0x6FC98xxx` re-sends `0x47`/`0x48`/`0x11` on
  // every later sync, which the real DLL does not.)
  const realEndOfFrameReset = hasHydratedItemTables113c(m) || world.hasFullDrlg === true
  if (realEndOfFrameReset) {
    GAME_ClearAllActRoomUpdateLists113c(m, pGame)
    for (const [uPtr, pu] of world.pathUnitByPtr) {
      pu.dwFlags = m.get(uPtr, D2UnitStrc.dwFlags) >>> 0
    }
  }
  const clearRoomUnitPerTickState = (uUpd: number): void => {
    if (!realEndOfFrameReset) {
      destroyUnitInventoryNodesIfAny113c(m, uUpd, pGame)
    }
    if (realEndOfFrameReset) {
      SUNIT_DeactivateUnitStatesAndEvents113c(m, uUpd, pGame)
      const pu = world.pathUnitByPtr.get(uUpd)
      if (pu !== undefined) {
        pu.dwFlags = m.get(uUpd, D2UnitStrc.dwFlags) >>> 0
      }
      return
    }
    const pListEx = m.get(uUpd, D2UnitStrc.pStatListEx)
    if (pListEx !== 0 && (m.get(pListEx, D2StatListStrc.dwFlags) & 0x80000000) !== 0) {
      const pStateFlags = m.get(pListEx, D2StatListExStrc.pStateFlags)
      if (pStateFlags !== 0) {
        for (let wIdx = 0; wIdx < 6; wIdx++) {
          m.setU32((pStateFlags + (6 + wIdx) * 4) >>> 0, 0)
        }
      }
    }
    STATLIST_FreeModStats113c(m, uUpd)
    UNIT_FreeEventNotifyList113c(m, uUpd)
    m.setU32((uUpd + 0xc8) >>> 0, (m.u32((uUpd + 0xc8) >>> 0) & 0xffdee7ff) >>> 0)
    const uType = m.get(uUpd, D2UnitStrc.dwUnitType)
    if (uType === UNIT_PLAYER) {
      const pPlrData = m.get(uUpd, D2UnitStrc.pUnitData) >>> 0
      if (pPlrData === 0 || hasLoadedU32_113c(m, (pPlrData + 0x34) >>> 0)) {
        D2GAME_ARENA_ClearPlayerArenaFlags113c(m, uUpd)
      }
    } else if (uType === UNIT_MONSTER) {
      m.setU32((uUpd + 0xc8) >>> 0, (m.u32((uUpd + 0xc8) >>> 0) & 0xfffeffff) >>> 0)
    } else if (uType === UNIT_ITEM) {
      SUNIT_ClearItemPerTickCommandFlags_6FD00986_113c(m, uUpd)
    }
  }
  for (const rPtr of world.roomByPtr.keys()) {
    let uUpd = m.u32((rPtr + 0x1c) >>> 0) >>> 0
    while (uUpd !== 0) {
      const nextU = m.u32((uUpd + 0xe0) >>> 0) >>> 0
      clearRoomUnitPerTickState(uUpd)
      uUpd = nextU
    }
    UNITROOM_ClearUpdateQueue113c(m, rPtr)
  }
  for (let actIdx = 0; actIdx < 5; actIdx++) {
    const pActCur = m.u32((pGame + 0xbc + actIdx * 4) >>> 0) >>> 0
    if (pActCur === 0) continue
    m.setU32((pActCur + 0x50) >>> 0, 0)
    let r = m.u32((pActCur + 0x10) >>> 0) >>> 0
    while (r !== 0) {
      let uUpd = m.u32((r + 0x1c) >>> 0) >>> 0
      while (uUpd !== 0) {
        const nextU = m.u32((uUpd + 0xe0) >>> 0) >>> 0
        clearRoomUnitPerTickState(uUpd)
        uUpd = nextU
      }
      UNITROOM_ClearUpdateQueue113c(m, r)
      r = m.u32((r + 0x7c) >>> 0) >>> 0
    }
    m.setU32(pActCur, 0)
  }
  if (!hasHydratedItemTables113c(m)) {
    flushPendingEndOfFrameFlag1Items113c(m, pGame)
  }
  for (const pUnit of world.unitsByKey.values()) {
    const curFlags = m.get(pUnit, D2UnitStrc.dwFlags)
    if ((curFlags & UNITFLAG_PER_TICK_SYNC_MASK) !== 0) {
      const cleared = (curFlags & ~UNITFLAG_PER_TICK_SYNC_MASK) >>> 0
      m.set(pUnit, D2UnitStrc.dwFlags, cleared)
      const pu = world.pathUnitByPtr.get(pUnit)
      if (pu !== undefined) pu.dwFlags = cleared
    }
  }
  if (hasHydratedItemTables113c(m)) {
    ACT_FreeAllActRoomPortalLists113c(m, pGame)
  } else {
    for (let actIdx = 0; actIdx < 5; actIdx++) {
      const pActCur = m.u32((pGame + 0xbc + actIdx * 4) >>> 0) >>> 0
      if (pActCur === 0) continue
      let r = m.u32((pActCur + 0x10) >>> 0) >>> 0
      while (r !== 0) {
        DUNGEON_FreeRoomPortalList113c(m, r)
        r = m.u32((r + 0x7c) >>> 0) >>> 0
      }
    }
  }
  // 0x6FC4E0EE..0x6FC4E101: `QUESTS_StepQuestTimers` (`0x6FC53B70`) runs every 20 frames on full-DRLG worlds.
  if (
    world.hasFullDrlg === true &&
    !hasHydratedItemTables113c(m) &&
    m.u32((pGame + 0x10f4) >>> 0) !== 0
  ) {
    // Disarm `armedSliceQuestTimerDefer` set by `GAME_UpdateTickRateMetrics113c` so
    // `QUESTS_StepQuestTimers113c` executes directly here after `ACT_FreeAllActRoomPortalLists`.
    flushDeferredSliceQuestTimers113c(m, pGame)
    if (nextFrame % 20 === 0) {
      QUESTS_StepQuestTimers113c(m, pGame)
    }
  }
  if (isFrameS2CTraceActive113c()) {
    drainFrameS2CPackets113c(m, pGame)
  }

  // 0x6FC4E106..0x6FC4E14F: `GAME_DeactivateUnusedRoomsTick` (every 12 frames) + `D2Common.#10025` (every 11 frames)
  let playerOutsideTownAfter = false
  for (const pPlr of world.playerById.values()) {
    const pPlrRoom = UNITS_GetRoom113c(m, pPlr) >>> 0
    if (pPlrRoom !== 0 && DUNGEON_GetLevelIdFromRoom113c(m, pPlrRoom) !== 1) {
      playerOutsideTownAfter = true
      break
    }
  }
  const hasAnyAct =
    (m.u32((pGame + 0xbc) >>> 0) |
      m.u32((pGame + 0xc0) >>> 0) |
      m.u32((pGame + 0xc4) >>> 0) |
      m.u32((pGame + 0xc8) >>> 0) |
      m.u32((pGame + 0xcc) >>> 0)) !== 0
  if ((playerOutsideTownAfter || world.hasFullDrlg === true) && hasAnyAct) {
    if (nextFrame % 12 === 0) {
      GAME_DeactivateUnusedRoomsTick113c(
        m,
        pGame,
        (rPtr) => {
          world.roomByPtr.delete(rPtr >>> 0)
        },
        (pRemoved, uType, uId) => {
          world.unitsByKey.delete(unitKey(uType >>> 0, uId >>> 0))
          if ((uType >>> 0) === UNIT_MONSTER) world.monsterById.delete(uId >>> 0)
          world.pathUnitByPtr.delete(pRemoved >>> 0)
        },
      )
    }
    if (playerOutsideTownAfter && nextFrame % 11 === 0) {
      for (let i = 0; i < 5; i++) {
        const pAct = m.u32((pGame + 0xbc + i * 4) >>> 0) >>> 0
        if (pAct !== 0) {
          DUNGEON_UpdateInactiveLevels113c(m, pAct)
        }
      }
    }
    pruneRemovedUnitsFromWorld113c(world)
  }

  // 0x6FC4E154: `GAME_ExpireItemsAndMinionListsPeriodic` (`0x6FC4C0F0`) runs last in
  // `GAME_UpdateGameFrame`, after client room sync (`0x6FC4D9B0`), update-list clear
  // (`0x6FCBD850`), portal/removal-list free (`0x6FCBD5B0`), and `% 20`/`% 12`/`% 11` ticks,
  // so `S2C 0x0A` removal notices queued at `dwGameFrame % 1500 === 0` flush on the next frame.
  if (hasHydratedItemTables113c(m)) {
    GAME_ExpireItemsAndMinionListsPeriodic113c(m, pGame)
  } else if (nextFrame % 1500 === 0) {
    for (let act = 0; act < 5; act++) {
      ITEMS_ExpireGroundItemsInAct_6FC2FB70_113c(m, pGame, act)
      AIGENERAL_ExpireMinionListsInAct113c(m, pGame, act)
    }
  }
  if (nextFrame % 1500 === 0) {
    pruneRemovedUnitsFromWorld113c(world)
  }

  return fired
  } finally {
    setDefaultSUnitDmgHooks113c(prevDefaultSUnitDmgHooks)
  }
}

function emitPlayer0DPacket113c(
  m: Memory113c,
  pClient: number,
  pUnit: number,
  actionByte: number,
): void {
  const pPath = m.get(pUnit, D2UnitStrc.pPath)
  const wX = pPath !== 0 ? (PATH_GetPosX113c(m, pPath) & 0xffff) : 0
  const wY = pPath !== 0 ? (PATH_GetPosY113c(m, pPath) & 0xffff) : 0
  const uId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
  const hitClass = m.u8((pUnit + 0xb0) >>> 0)
  const lifePct = STATLIST_GetUnitLifePercent113c(m, pUnit) & 0xff
  const pkt = new Uint8Array(13)
  pkt[0] = 0x0d
  pkt[1] = 0x00
  pkt[2] = uId & 0xff
  pkt[3] = (uId >>> 8) & 0xff
  pkt[4] = (uId >>> 16) & 0xff
  pkt[5] = (uId >>> 24) & 0xff
  pkt[6] = actionByte & 0xff
  pkt[7] = wX & 0xff
  pkt[8] = (wX >>> 8) & 0xff
  pkt[9] = wY & 0xff
  pkt[10] = (wY >>> 8) & 0xff
  pkt[11] = hitClass
  pkt[12] = lifePct
  NET_QueuePacketToClient113c(m, pClient, pkt)
}

export function buildClientRoomSyncCallees113c(
  world: FallenSliceWorld113c,
  pClient: number,
  pPlr: number,
): BootInitGapBCallees113c {
  const notifyCallees: BootInitGapACallees113c = {
    onNotifyOpcode(mem, opcode, pCl, pUnit, pNode) {
      const uType = mem.get(pUnit, D2UnitStrc.dwUnitType) & 0xff
      const uId = mem.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
      if (opcode === 0xab) {
        const pClientPlayer = CLIENTS_GetPlayerUnit113c(mem, pCl, 0) >>> 0
        if (
          pClientPlayer === 0 ||
          SUNIT_AreUnitsHostileOrUnaligned113c(
            mem,
            pClientPlayer,
            pUnit,
            D2GAME_SUNIT_GetGameFromUnit113c(mem, pClientPlayer),
          ) !== 0
        ) {
          S2C_SendPacketAB_UnitHeal113c(
            mem,
            pCl,
            mem.u8((pNode + 0x08) >>> 0),
            mem.u32((pNode + 0x0c) >>> 0) >>> 0,
            mem.u8((pNode + 0x10) >>> 0),
          )
        }
      } else if (opcode === 0x99) {
        const skillId = mem.u16((pNode + 0x08) >>> 0)
        const slvl = mem.u8((pNode + 0x0a) >>> 0)
        const defType = mem.u8((pNode + 0x0b) >>> 0)
        const defId = mem.u32((pNode + 0x0c) >>> 0) >>> 0
        const bItem = mem.u16((pNode + 0x10) >>> 0)
        NET_SendUnitTargetedSkillAction113c(
          mem,
          pCl,
          1,
          uType,
          uId,
          defType,
          defId,
          skillId,
          bItem,
          slvl,
        )
      } else if (opcode === 0x23) {
        const itemGuid = mem.u32((pNode + 0x08) >>> 0) >>> 0
        const skillId = mem.u16((pNode + 0x0c) >>> 0)
        const bLeft = mem.u8((pNode + 0x0e) >>> 0)
        S2C_SendPacket23_SetSkill113c(mem, pCl, uType, uId, bLeft, skillId, itemGuid)
      } else if (opcode === 0xa5) {
        NET_SendPacketA5_StateSkill_6FCABA10_113c(
          mem,
          mem.u8((pNode + 0x08) >>> 0),
          mem.u32((pNode + 0x0c) >>> 0) >>> 0,
          pCl,
          mem.u16((pNode + 0x10) >>> 0),
        )
      } else if (opcode === 0xa3) {
        NET_SendPacketA3_AuraTargetSkill_6FCABA90_113c(
          mem,
          mem.u8((pNode + 0x08) >>> 0),
          mem.u16((pNode + 0x0a) >>> 0),
          pCl,
          mem.u16((pNode + 0x0c) >>> 0),
          mem.u32((pNode + 0x10) >>> 0) & 0xff,
          mem.u32((pNode + 0x14) >>> 0) >>> 0,
          mem.u32((pNode + 0x18) >>> 0) & 0xff,
          mem.u32((pNode + 0x1c) >>> 0) >>> 0,
          mem.u32((pNode + 0x20) >>> 0) | 0,
          mem.u32((pNode + 0x24) >>> 0) | 0,
        )
      }
    },
  }

  const monsterSyncCallees: BootInitGapBCallees113c = {
    getSpecialUnit(mem) {
      return pClient !== 0 ? (CLIENTS_GetPlayerUnit113c(mem, pClient, 0) >>> 0) : pPlr
    },
    getMonsterDirection(mem, pUnit) {
      return MONSTER_CalcLifePercentage128_113c(mem, pUnit)
    },
    checkMonsterTargetValid(mem, pTarget, pCl) {
      const effCl = pCl !== undefined ? pCl : pClient
      const inRoom = UNITROOM_IsClientInUnitRoom113c(mem, pTarget, effCl)
      if (inRoom !== 0 || world.hasFullDrlg === true) return inRoom
      const pTargetRoom = UNITS_GetRoom113c(mem, pTarget)
      return pTargetRoom !== 0 && (mem.u32((pTargetRoom + 0x78) >>> 0) | 0) === 0 ? 1 : 0
    },
    onUnitPreSync(mem, pg, u, pCl) {
      UNIT_SendFullUnitSyncToClient113c(mem, pCl, u, 0, {
        ...notifyCallees,
        onUnitFullSyncPreSwitch(m2, uType, cl2, u2) {
          if (uType === UNIT_MONSTER) {
            const pDataTables = m2.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
            D2GAME_PACKET_SendMonsterAssign113c(m2, u2, cl2, D2COMMON_SGPT_DATATABLES_VA_113C)
            const dwClassId = m2.get(u2, D2UnitStrc.dwClassId) | 0
            if (dwClassId === 0x210) {
              const pMonData = m2.get(u2, D2UnitStrc.pUnitData) >>> 0
              const pAiGen = pMonData !== 0 ? (m2.u32((pMonData + 0x24) >>> 0) >>> 0) : 0
              const field3C = pAiGen !== 0 ? (m2.u32((pAiGen + 0x3c) >>> 0) | 0) : 0
              NET_SendPacket98_UnitWordValue_6FCAA6C0_113c(
                m2,
                m2.get(u2, D2UnitStrc.dwUnitId) >>> 0,
                field3C,
                cl2,
              )
            }
            const pMonStatsTxt = DATATBLS_GetMonStatsTxtRecordInline113c(m2, dwClassId) >>> 0
            if (pMonStatsTxt !== 0 && pDataTables !== 0) {
              const nSkillsCount = m2.u32((pDataTables + 0xba0) >>> 0) | 0
              for (let i = 0; i < 8; i++) {
                const byteVal = m2.u8((pMonStatsTxt + 0x16c + (i >> 3)) >>> 0)
                if ((byteVal & (1 << (i & 7))) !== 0) {
                  const rawSkillId = m2.u16((pMonStatsTxt + 0x170 + i * 2) >>> 0)
                  const wSkillId = (rawSkillId << 16) >> 16
                  if (wSkillId >= 0 && wSkillId < nSkillsCount) {
                    const pSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(
                      m2,
                      u2,
                      wSkillId,
                    )
                    if (pSkill !== 0) {
                      const nSlvl = SKILLS_EvaluateSkillLevel113c(m2, u2, pSkill, 0)
                      NET_SendPacket21_UpdateUnitSkill_6FCAD5F0_113c(
                        m2 as SparseMemory113c,
                        cl2,
                        u2,
                        wSkillId,
                        nSlvl,
                        0,
                      )
                    }
                  }
                }
              }
            }
          } else if (uType === 2) {
            const pStaticPath = m2.get(u2, D2UnitStrc.pPath) >>> 0
            const objX = pStaticPath !== 0 ? (m2.u32((pStaticPath + 0x0c) >>> 0) & 0xffff) : 0
            const objY = pStaticPath !== 0 ? (m2.u32((pStaticPath + 0x10) >>> 0) & 0xffff) : 0
            const pObjData = m2.get(u2, D2UnitStrc.pUnitData) >>> 0
            const interactType = pObjData !== 0 ? m2.u8((pObjData + 0x04) >>> 0) : 0
            D2GAME_PACKET_Send0x73MissileSync113c(
              m2,
              cl2,
              2,
              m2.get(u2, D2UnitStrc.dwUnitId) >>> 0,
              0x51,
              m2.get(u2, D2UnitStrc.dwClassId) & 0xffff,
              objX,
              objY,
              m2.get(u2, D2UnitStrc.dwAnimMode) & 0xff,
              interactType & 0xff,
            )
          } else if (uType === UNIT_ITEM) {
            const itemMode = m2.get(u2, D2UnitStrc.dwAnimMode) >>> 0
            if (itemMode === 3 || itemMode === 5) {
              S2C_SendPacket9C_ItemActionWorld113c(m2, cl2, u2, 0, 0, 0)
            }
          }
        },
        onUnitFullSyncPostSwitch(m2, uType, cl2, u2) {
          if (uType === UNIT_MONSTER) {
            // D2Game:0x6FC9B464..0x6FC9B49C: single `0x6FD135C0` call followed by `0x6FC57C90`
            // (any second `0x6FD135C0` when `dwFlags & 1` is emitted by `0x6FD13A40` at `0x6FD13B1F`).
            D2GAME_MONSTER_SendMonsterMovementSync113c(m2, u2, pg, cl2, monsterSyncCallees)
            const cls = m2.u32((u2 + 0x04) >>> 0) >>> 0
            if (
              STATES_CheckState113c(m2, u2, 0x5d) !== 0 ||
              cls === 0x123 ||
              cls === 0x1a1 ||
              cls === 0x1a2
            ) {
              PLAYER_SendInventoryItemsSyncPackets_6FC57C90_113c(
                m2 as SparseMemory113c,
                cl2,
                u2,
              )
            }
          } else if (uType === UNIT_ITEM) {
            UNITROOM_SendDroppedGroundItemToClient113c(m2, u2, cl2)
          }
        },
      })
    },
    syncPlayerUnitToClient(mem, u, pg, pCl, bPreSynced) {
      UNIT_SyncStateAndStatsToClient113c(
        mem,
        pg,
        pCl,
        u,
        {
          ...notifyCallees,
          syncPlayerMode(m2, g2, cl2, u2) {
            D2GAME_PLRMODES_DispatchModeSyncToClient113c(m2, u2, g2, cl2, {
              dispatchPlayerModeHandler(m3, modeIdx, g3, u3, cl3) {
                if (modeIdx === 2 || modeIdx === 3 || modeIdx === 6) {
                  SPLAYER_BroadcastUnitMovementToClient113c(m3, g3, u3, cl3, modeIdx)
                } else if (modeIdx === 19) {
                  NET_SendUnitMovePacket0F113c(m3, g3, u3, cl3, 19)
                } else if (modeIdx === 4 || modeIdx === PLRMODE_BLOCK) {
                  // `D2Game:0x6FCEB950` (`0x6FD22CE0[4/9/17]`): sends 13B `S2C 0x0D` unconditionally to `cl3`
                  // (both self and peer clients in adjacent rooms; unlike `0x6FCED190` which skips self).
                  emitPlayer0DPacket113c(m3, cl3, u3, modeIdx === 4 ? 0x06 : 0x12)
                } else if (
                  modeIdx === 7 ||
                  modeIdx === 8 ||
                  (modeIdx >= 10 && modeIdx <= 16) ||
                  modeIdx === 18
                ) {
                  C2S_BroadcastPlayerSkillOrAttackAction113c(m3, g3, u3, cl3, 0)
                }
              },
            })
          },
          sendUnitEventSound(m2, cl2, u2) {
            MONSTER_BroadcastEventSoundToClients113c(m2, u2, cl2)
          },
          syncUnitFlag8000(m2, _g2, cl2, u2) {
            SUNITDMG_ApplyArmorDurabilityAndGetHit113c(m2, 0, 0, u2, 0, cl2)
          },
          onStatModifiedNotify(m2, u2, statId, val, destPlr) {
            D2GAME_PLRMODES_SendStatToClientOrParty113c(m2, u2, statId, destPlr, val)
          },
        },
        bPreSynced,
      )
    },
    onClearUnitReassignFlags() {
      // D2Game:0x6FD13A40 now invokes `0x6FD135C0` directly at `0x6FD13B1F` after `S2C 0x15`.
    },
    onMonsterPostSync(mem, u, pCl) {
      UNIT_FlushEventNotifyQueueToClient113c(mem, pCl, u, notifyCallees)
    },
    syncMonsterSkillCast(mem, u, _nFlag, pTargetUnit, pCl) {
      if (pCl !== 0 && mem.u32((pCl + 0x1a8) >>> 0) === 0 && world.pGame !== 0) {
        mem.setU32((pCl + 0x1a8) >>> 0, world.pGame >>> 0)
      }
      const pTargetRoom = pTargetUnit !== 0 ? (UNITS_GetRoom113c(mem, pTargetUnit) >>> 0) : 0
      let boundTmpRoomClient = false
      let savedClientsPtr = 0
      let savedClientsCnt = 0
      if (
        world.hasFullDrlg !== true &&
        pTargetRoom !== 0 &&
        (mem.u32((pTargetRoom + 0x78) >>> 0) | 0) === 0
      ) {
        savedClientsPtr = mem.u32((pTargetRoom + 0x48) >>> 0) >>> 0
        savedClientsCnt = mem.u32((pTargetRoom + 0x78) >>> 0) >>> 0
        const pTmpArr = 0x004ff0f0
        mem.setU32(pTmpArr, pCl >>> 0)
        mem.setU32((pTargetRoom + 0x48) >>> 0, pTmpArr)
        mem.setU32((pTargetRoom + 0x78) >>> 0, 1)
        boundTmpRoomClient = true
      }
      try {
        NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c(
          mem as SparseMemory113c,
          u,
          pCl,
          pTargetUnit,
        )
      } finally {
        if (boundTmpRoomClient && pTargetRoom !== 0) {
          mem.setU32((pTargetRoom + 0x48) >>> 0, savedClientsPtr)
          mem.setU32((pTargetRoom + 0x78) >>> 0, savedClientsCnt)
        }
      }
    },
    onMonsterSyncFlag8(mem, u, pCl) {
      SUNIT_SendHoverMsgOrClearPacketToClient_6FC9ACB0_113c(mem as SparseMemory113c, u, pCl)
    },
    onMonsterSyncFlag8000(mem, u, pCl) {
      MONSTER_SendPacket0x0C_LifeSync113c(mem, u, pCl)
    },
    onMonsterSyncGfxStates(mem, u, pCl) {
      UNIT_SendGfxStatesBitstreamToClient113c(mem, u, pCl)
    },
    syncObjectUnitToClient(mem, u, pCl) {
      OBJECT_SyncStateAndEventsToClient113c(mem, u, pCl, notifyCallees)
    },
    syncItemUnitToClient(mem, u, pCl) {
      UNITROOM_BroadcastGroundItemIfUpdated113c(mem, u, pCl)
    },
    onMonsterSyncStatFlag100(mem, u, pCl) {
      UNIT_SendStatB2Packet11ToClient_6FC9A570_113c(mem, u, pCl)
    },
    onMonsterSyncBossMods(mem, u, pCl) {
      NET_SendPacket57MonsterUniqueEnchants_6FD13410_113c(mem as SparseMemory113c, u, pCl)
    },
    onMonsterMovementPacket(
      mem,
      pCl,
      op,
      dwUnitId,
      nAction,
      nPosOrTypeX,
      nPosOrGuidY,
      a7,
      a8,
      a9,
      isExMode13,
    ) {
      // `D2Game:0x6FD138CC..0x6FD1392B`: animMode 13 (`MONMODE_KNOCKBACK`) dispatches `0x68` to
      // `0x6FCAD990` and `0x67` to `0x6FCAD860` directly (distinct from `0x6FCADC30`/`0x6FCADB20`).
      if (isExMode13 === true) {
        if (op === 0x68) {
          NET_SendPacketMonsterTargetUnit_6FCAD990_113c(
            mem,
            pCl,
            0x68,
            dwUnitId,
            nAction,
            nPosOrTypeX,
            nPosOrGuidY,
            a7,
            a8,
            a9,
          )
          return
        }
        if (op === 0x67) {
          NET_SendPacketMonsterMoveCoord_6FCAD860_113c(
            mem,
            pCl,
            0x67,
            dwUnitId,
            nAction,
            nPosOrTypeX,
            nPosOrGuidY,
            a7,
            a8,
            a9,
          )
          return
        }
      }
      const foundMon = world.monsterById.get(dwUnitId >>> 0)
      const pMon = foundMon !== undefined ? foundMon : 0
      const pMonData = pMon !== 0 ? mem.get(pMon, D2UnitStrc.pUnitData) : 0
      const pAiCtrl = pMonData !== 0 ? mem.get(pMonData, D2MonsterDataStrc.pAiControl) : 0
      const hasVelOvList67 =
        pMon !== 0 && STATLIST_GetStatListFromUnitAndFlag113c(mem, pMon, 0x4000) !== 0
      const extraVel =
        !hasVelOvList67 && pAiCtrl !== 0 ? (mem.u32((pAiCtrl + 0x10) >>> 0) | 0) : 0
      if (op === 0x67) {
        const outStep = a7 & 0xff
        const maxDistOvr = a8 !== 0 || a9 !== 0 ? (a8 & 0xff) : -1
        D2NET_SendUnitPosSync0x15ToClient113c(
          mem,
          dwUnitId,
          0x67,
          pCl,
          nAction,
          nPosOrTypeX,
          nPosOrGuidY,
          outStep,
          a9,
          extraVel,
          maxDistOvr,
        )
        return
      }
      if (op === 0x68) {
        const stepByte = a7 & 0xff
        const maxDistOvr = a8 !== 0 || a9 !== 0 ? (a8 & 0xff) : -1
        S2C_SendPacket0F_UnitWalkToTarget113c(
          mem,
          pCl,
          dwUnitId,
          0x68,
          nAction,
          nPosOrTypeX,
          nPosOrGuidY,
          stepByte,
          extraVel,
          a9,
          maxDistOvr,
        )
        return
      }
      if (op === 0x69) {
        S2C_SendPacket0E_UnitCorpseState113c(
          mem,
          0x69,
          dwUnitId,
          pCl,
          nAction,
          nPosOrTypeX,
          nPosOrGuidY,
          a7,
          a8,
        )
        return
      }
      if (op === 0x6a) {
        const pkt = new Uint8Array(12)
        pkt[0] = 0x6a
        pkt[1] = dwUnitId & 0xff
        pkt[2] = (dwUnitId >>> 8) & 0xff
        pkt[3] = (dwUnitId >>> 16) & 0xff
        pkt[4] = (dwUnitId >>> 24) & 0xff
        pkt[5] = nAction & 0xff
        pkt[6] = nPosOrTypeX & 0xff
        pkt[7] = nPosOrGuidY & 0xff
        pkt[8] = (nPosOrGuidY >>> 8) & 0xff
        pkt[9] = (nPosOrGuidY >>> 16) & 0xff
        pkt[10] = (nPosOrGuidY >>> 24) & 0xff
        pkt[11] = a7 & 0xff
        NET_QueuePacketToClient113c(mem, pCl, pkt)
        return
      }
      if (op === 0x6b) {
        D2NET_SendUnitMovePacket0x10BytesToClient113c(
          mem,
          0x6b,
          dwUnitId,
          pCl,
          nAction,
          nPosOrTypeX,
          nPosOrGuidY,
          a9,
          0,
          a7,
          a8,
        )
        return
      }
      if (op === 0x6c) {
        S2C_SendPacket0D_UnitStop113c(
          mem,
          0x6c,
          dwUnitId,
          pCl,
          nAction,
          nPosOrTypeX,
          nPosOrGuidY,
          a9,
          a7,
          a8,
        )
      }
    },
  }
  return monsterSyncCallees
}

// ---------------------------------------------------------------------------
// Town NPC AI (`0x6FC3DB40`, `0x6FC39C20`, `0x6FC3BBC0`, `0x6FCBCB00`)
// ---------------------------------------------------------------------------

const SLICE_WORLD_BY_MEM = new WeakMap<Memory113c, FallenSliceWorld113c>()

export function registerSliceWorldForMem113c(m: Memory113c, world: FallenSliceWorld113c): void {
  SLICE_WORLD_BY_MEM.set(m, world)
}

function getTownNpcAiGeneralPtr113c(m: Memory113c, pMonster: number): number {
  const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
  return pMonData !== 0 ? (m.get(pMonData, D2MonsterDataStrc.pAiGeneral) >>> 0) : 0
}

export function distApprox113c(x1: number, y1: number, x2: number, y2: number): number {
  const dx = Math.abs((x1 | 0) - (x2 | 0))
  const dy = Math.abs((y1 | 0) - (y2 | 0))
  return dx >= dy ? dx + (dy >> 1) : dy + (dx >> 1)
}

function unitSizeSubtractedOctileDistPure113c(
  m: Memory113c,
  pMonster: number,
  pTarget: number,
): number {
  const a = getUnitPosSubtile113c(m, pMonster)
  const b = getUnitPosSubtile113c(m, pTarget)
  const classId = m.get(pMonster, D2UnitStrc.dwClassId) >>> 0
  const row = getMonStatsRowByClassId113c(classId)
  const sizeA = row !== undefined ? row.sizeX : 2
  const dx = Math.max(0, Math.abs(a.x - b.x) - sizeA)
  const dy = Math.max(0, Math.abs(a.y - b.y) - sizeA)
  const num = dx > dy ? dy + dx * 2 : dx + dy * 2
  return Math.trunc(num / 2)
}

function startTownNpcWalkToPos113c(
  world: FallenSliceWorld113c,
  pMonster: number,
  targetX: number,
  targetY: number,
  pathType: number,
  stepNum: number,
): number {
  const { m } = world
  const pPath = m.get(pMonster, D2UnitStrc.pPath)
  if (pPath === 0) return 0
  const pMonData = m.get(pMonster, D2UnitStrc.pUnitData)
  const pAiCtrl = pMonData !== 0 ? m.get(pMonData, D2MonsterDataStrc.pAiControl) : 0
  if (pAiCtrl !== 0) {
    m.set(pAiCtrl, D2AiControlStrc.dwPathTypeOverride, pathType >>> 0)
    m.set(pAiCtrl, D2AiControlStrc.dwVelocityOverride, 0)
    m.set(pAiCtrl, D2AiControlStrc.bNewDistOverride, 5)
  }
  PATH_SetStepNum113c(m, pPath, stepNum)
  const ok = MONSTER_StartMode113c(world, pMonster, 2, 0, targetX, targetY, 0x65, 1)
  if (!ok) return 0
  return m.get(pPath, D2DynamicPathStrc.dwPathPoints) | 0
}

// 0x6FC3BBC0
export function AI_FollowDs1NpcPath113c(
  world: FallenSliceWorld113c,
  pMonster: number,
): void {
  const { m, pGame } = world
  const pAiGen = getTownNpcAiGeneralPtr113c(m, pMonster)
  const pMapAi = pAiGen !== 0 ? (m.u32((pAiGen + 0x38) >>> 0) >>> 0) : 0
  const wpCount = pMapAi !== 0 ? (m.u32(pMapAi) | 0) : 0
  const pWpArr = pMapAi !== 0 ? (m.u32((pMapAi + 4) >>> 0) >>> 0) : 0
  if (wpCount <= 0 || pWpArr === 0) {
    AI_Stall113c(world, pMonster, 20)
    return
  }
  if (rollUnitLimited(m, pMonster, 100) >= 66) {
    AI_Stall113c(world, pMonster, 8)
    return
  }
  const wpIdx = rollUnitLimited(m, pMonster, wpCount)
  const pWp = (pWpArr + wpIdx * 12) >>> 0
  const wpAction = m.u32(pWp) | 0
  const wpX = m.u32((pWp + 4) >>> 0) | 0
  const wpY = m.u32((pWp + 8) >>> 0) | 0
  if (wpAction <= 0 || wpAction >= 6) {
    AI_Stall113c(world, pMonster, 8)
    return
  }
  const pos = getUnitPosSubtile113c(m, pMonster)
  const canMove = wpX !== 0 && wpY !== 0 && distApprox113c(pos.x, pos.y, wpX, wpY) > 0
  let pts = 0
  if (canMove) {
    pts = startTownNpcWalkToPos113c(world, pMonster, wpX, wpY, 7, 0)
  }
  if (wpAction === 2 || canMove) {
    const pCmd4 = AIGENERAL_GetOrAllocAiCommandByType113c(m, pGame, pMonster, 4)
    if (pCmd4 !== 0) {
      m.set(pCmd4, D2AiCmdStrc.dwParam1, wpX >>> 0)
      m.set(pCmd4, D2AiCmdStrc.dwParam2, wpY >>> 0)
      m.set(pCmd4, D2AiCmdStrc.dwParam3, wpAction === 2 ? 20 : 12)
      m.set(pCmd4, D2AiCmdStrc.dwParam4, 10)
    }
  }
  const classId = m.get(pMonster, D2UnitStrc.dwClassId) >>> 0
  const modeFlags = getMonsterModeFlagsPure113c(classId)
  if (canMove && (wpAction === 4 || wpAction === 5)) {
    const pCmd7 = AIGENERAL_GetOrAllocAiCommandByType113c(m, pGame, pMonster, 7)
    if (pCmd7 !== 0) {
      const targetMode =
        wpAction === 4
          ? ((modeFlags & (1 << 8)) !== 0 ? 8 : 1)
          : ((modeFlags & (1 << 9)) !== 0 ? 9 : 1)
      m.set(pCmd7, D2AiCmdStrc.dwParam1, targetMode >>> 0)
      m.set(pCmd7, D2AiCmdStrc.dwParam2, wpX >>> 0)
      m.set(pCmd7, D2AiCmdStrc.dwParam3, wpY >>> 0)
      m.set(pCmd7, D2AiCmdStrc.dwParam4, 4)
    }
  }
  if (pts <= 0) {
    AI_Stall113c(world, pMonster, 8)
  }
}

// 0x6FC39C20
export function AI_WarrivGreet113c(world: FallenSliceWorld113c, pMonster: number): void {
  AI_TownNpc113c(world, pMonster)
}

// 0x6FC3DB40
export function AI_TownNpc113c(world: FallenSliceWorld113c, pMonster: number): void {
  const { m, pGame } = world
  const pAiGen = getTownNpcAiGeneralPtr113c(m, pMonster)
  const pos = getUnitPosSubtile113c(m, pMonster)
  const classId = m.get(pMonster, D2UnitStrc.dwClassId) >>> 0

  EVENT_DeleteEventByArg14_113c(m, pGame, pMonster, MON_EVENT_AI_THINK, 0)

  const pCmdHome = AIGENERAL_FindAiCommandByType113c(m, pMonster, 10)
  if (pCmdHome === 0) {
    const pInitHome = AIGENERAL_GetOrAllocAiCommandByType113c(m, pGame, pMonster, 10)
    if (pInitHome !== 0) {
      m.set(pInitHome, D2AiCmdStrc.dwParam1, pos.x >>> 0)
      m.set(pInitHome, D2AiCmdStrc.dwParam2, pos.y >>> 0)
    }
    AI_Stall113c(world, pMonster, 20)
    return
  }
  const homeX = m.get(pCmdHome, D2AiCmdStrc.dwParam1) | 0
  const homeY = m.get(pCmdHome, D2AiCmdStrc.dwParam2) | 0

  // Warriv greeting & quest alert check in Act 1 Town (`0x6FC54EA0` + `0x6FC39C20`)
  const pRoom = UNITS_GetRoom113c(m, pMonster)
  const levelId = pRoom !== 0 ? DUNGEON_GetLevelIdFromRoom113c(m, pRoom) : 0
  if (classId === 155 && levelId === 1) {
    let nearestPlayer = 0
    let bestDist = 0x7fffffff
    for (const pPlr of world.playerById.values()) {
      if (SUNIT_IsDeadOrDying113c(m, pPlr) !== 0) continue
      const d = unitSizeSubtractedOctileDistPure113c(m, pMonster, pPlr)
      if (d > 15) continue
      if (d < bestDist) {
        bestDist = d
        nearestPlayer = pPlr
      }
    }
    if (nearestPlayer !== 0) {
      const pPlrData = m.get(nearestPlayer, D2UnitStrc.pUnitData) >>> 0
      const pClient = pPlrData !== 0 ? (m.u32((pPlrData + 0x9c) >>> 0) >>> 0) : 0
      if (pClient !== 0) {
        S2C_SendPacket8A_NpcWantsInteract113c(
          m,
          pClient,
          UNIT_MONSTER,
          m.get(pMonster, D2UnitStrc.dwUnitId) >>> 0,
        )
      }
      const dist = bestDist
      if (dist > 2 && dist < 24) {
        if (distApprox113c(pos.x, pos.y, homeX, homeY) > 16) {
          const pCmd4Home = AIGENERAL_GetOrAllocAiCommandByType113c(m, pGame, pMonster, 4)
          if (pCmd4Home !== 0) {
            m.set(pCmd4Home, D2AiCmdStrc.dwParam1, homeX >>> 0)
            m.set(pCmd4Home, D2AiCmdStrc.dwParam2, homeY >>> 0)
            m.set(pCmd4Home, D2AiCmdStrc.dwParam3, 12)
            m.set(pCmd4Home, D2AiCmdStrc.dwParam4, 10)
          }
          AI_Stall113c(world, pMonster, 10)
          return
        }
        const plrPos = getUnitPosSubtile113c(m, nearestPlayer)
        const maxStep = dist >= 5 ? 3 : dist - 2
        const step = Math.min(Math.abs(dist - 2), maxStep)
        const dx = Math.abs(pos.x - plrPos.x)
        const dy = Math.abs(pos.y - plrPos.y)
        const sum = Math.max(dx + dy, step)
        let stepX = sum > 0 ? Math.trunc((dx * step) / sum) : 0
        let stepY = sum > 0 ? Math.trunc((dy * step) / sum) : 0
        while (sum > 0 && stepX + stepY < step) {
          stepX += 1
          stepY += 1
        }
        const dirX = plrPos.x > pos.x ? 1 : plrPos.x < pos.x ? -1 : 0
        const dirY = plrPos.y > pos.y ? 1 : plrPos.y < pos.y ? -1 : 0
        const targetX = pos.x + dirX * stepX
        const targetY = pos.y + dirY * stepY
        const pts = startTownNpcWalkToPos113c(world, pMonster, targetX, targetY, 7, 1)
        if (pts <= 0) {
          AI_Stall113c(world, pMonster, 10)
        }
        return
      }
      AI_Stall113c(world, pMonster, 20)
      return
    }
  }

  // Node 4 waypoint retry loop (`0x6FC36A30`)
  const pCmd4 = AIGENERAL_FindAiCommandByType113c(m, pMonster, 4)
  if (pCmd4 !== 0 && (m.get(pCmd4, D2AiCmdStrc.dwParam3) | 0) > 0) {
    const n4X = m.get(pCmd4, D2AiCmdStrc.dwParam1) | 0
    const n4Y = m.get(pCmd4, D2AiCmdStrc.dwParam2) | 0
    const n4Count = m.get(pCmd4, D2AiCmdStrc.dwParam3) | 0
    const n4Delay = m.get(pCmd4, D2AiCmdStrc.dwParam4) | 0
    if (n4X !== 0 && n4Y !== 0 && distApprox113c(pos.x, pos.y, n4X, n4Y) > 3) {
      const retryCnt = pAiGen !== 0 ? (m.u32((pAiGen + 0x3c) >>> 0) | 0) : 0
      const pathType = (retryCnt & 3) === 0 ? 4 : 7
      if (pAiGen !== 0) {
        m.setU32((pAiGen + 0x3c) >>> 0, ((retryCnt + 1) | 0) >>> 0)
      }
      const pts = startTownNpcWalkToPos113c(world, pMonster, n4X, n4Y, pathType, 0)
      if (pts <= 0) {
        AI_Stall113c(world, pMonster, n4Delay)
      }
    } else {
      AI_Stall113c(world, pMonster, n4Delay)
    }
    m.set(pCmd4, D2AiCmdStrc.dwParam3, ((n4Count - 1) | 0) >>> 0)
    return
  }

  // Node 7 special idle animation check
  const pCmd7 = AIGENERAL_FindAiCommandByType113c(m, pMonster, 7)
  if (pCmd7 !== 0) {
    let n7Mode = m.get(pCmd7, D2AiCmdStrc.dwParam1) | 0
    const n7X = m.get(pCmd7, D2AiCmdStrc.dwParam2) | 0
    const n7Y = m.get(pCmd7, D2AiCmdStrc.dwParam3) | 0
    const n7Ticks = m.get(pCmd7, D2AiCmdStrc.dwParam4) | 0
    if (n7Mode >= 8 && n7Mode <= 11) {
      const dist = distApprox113c(pos.x, pos.y, n7X, n7Y)
      if (dist > 0) {
        if (n7Ticks > 0) {
          const pts = startTownNpcWalkToPos113c(world, pMonster, n7X, n7Y, 7, 0)
          if (pts <= 0) {
            AI_Stall113c(world, pMonster, 25)
          }
          m.set(pCmd7, D2AiCmdStrc.dwParam4, ((n7Ticks - 1) | 0) >>> 0)
          return
        }
        if (dist > 1) {
          n7Mode = 0
          m.set(pCmd7, D2AiCmdStrc.dwParam1, 0)
        }
      }
      if (n7Mode !== 0) {
        const skillMode = n7Mode
        m.set(pCmd7, D2AiCmdStrc.dwParam1, 0)
        m.set(pCmd7, D2AiCmdStrc.dwParam2, pos.x >>> 0)
        m.set(pCmd7, D2AiCmdStrc.dwParam3, pos.y >>> 0)
        m.set(pCmd7, D2AiCmdStrc.dwParam4, 0)
        const skillPt = MONSTER_IsContinuousMode113c(m, pMonster, skillMode) ? 0x65 : 0x64
        MONSTER_StartMode113c(world, pMonster, skillMode, 0, 0, 0, skillPt, 1)
        return
      }
    }
  }

  AI_FollowDs1NpcPath113c(world, pMonster)
}

// 0x6FCBCB00
export function AI_RogueTown113c(world: FallenSliceWorld113c, pMonster: number): void {
  const { m, pGame } = world
  EVENT_DeleteEventByArg14_113c(m, pGame, pMonster, MON_EVENT_AI_THINK, 0)
  AI_Stall113c(world, pMonster, 15)
}

// ---------------------------------------------------------------------------
// Snapshot Hydration & Replay Kernel Entrypoints (`0x6FC4E050`, `0x6FCEC550`)
// ---------------------------------------------------------------------------

export interface ReplayHydrationAssets113c {
  readonly drlgDataTblsImg: Uint8Array
  readonly d2gameDataTblsImg: Uint8Array
  readonly animDataBytes: Uint8Array
  readonly act1Ds1Dt1: {
    readonly ds1: Map<string, Uint8Array>
    readonly dt1: Map<string, Uint8Array>
  }
}

let cachedReplayHydrationAssets113c: ReplayHydrationAssets113c | null = null

export function configureReplayHydrationAssets113c(assets: ReplayHydrationAssets113c): void {
  cachedReplayHydrationAssets113c = assets
}

function requireReplayHydrationAssets113c(): ReplayHydrationAssets113c {
  if (cachedReplayHydrationAssets113c === null) {
    throw new Error('Replay hydration assets not configured; call configureReplayHydrationAssets113c first')
  }
  return cachedReplayHydrationAssets113c
}

function getAnimDataBytes113c(): Uint8Array {
  return requireReplayHydrationAssets113c().animDataBytes
}

function getDrlgDataTblsImg113c(): Uint8Array {
  return requireReplayHydrationAssets113c().drlgDataTblsImg
}

function getD2GameDataTblsImg113c(): Uint8Array {
  return requireReplayHydrationAssets113c().d2gameDataTblsImg
}

function getDrlgAct1Ds1Dt1Bundle113c(): {
  ds1: Map<string, Uint8Array>
  dt1: Map<string, Uint8Array>
} {
  return requireReplayHydrationAssets113c().act1Ds1Dt1
}

function createLiveRoomCollisionGrid113c(
  m: Memory113c,
  rPtr: number,
): SlicePathCollisionGrid113c {
  return {
    get(x: number, y: number): number {
      const pColl = m.u32((rPtr + 0x20) >>> 0) >>> 0
      if (pColl === 0) return COLLIDE_MASK_INVALID_113C
      const x0 = m.u32(pColl) | 0
      const y0 = m.u32((pColl + 0x04) >>> 0) | 0
      const w = m.u32((pColl + 0x08) >>> 0) | 0
      const h = m.u32((pColl + 0x0c) >>> 0) | 0
      const lx = (x | 0) - x0
      const ly = (y | 0) - y0
      if (lx < 0 || ly < 0 || lx >= w || ly >= h) return COLLIDE_MASK_INVALID_113C
      const pMask = m.u32((pColl + 0x20) >>> 0) >>> 0
      if (pMask === 0) return COLLIDE_MASK_INVALID_113C
      return m.u16((pMask + (ly * w + lx) * 2) >>> 0)
    },
    set(x: number, y: number, mask: number): void {
      const pColl = m.u32((rPtr + 0x20) >>> 0) >>> 0
      if (pColl === 0) return
      const x0 = m.u32(pColl) | 0
      const y0 = m.u32((pColl + 0x04) >>> 0) | 0
      const w = m.u32((pColl + 0x08) >>> 0) | 0
      const h = m.u32((pColl + 0x0c) >>> 0) | 0
      const lx = (x | 0) - x0
      const ly = (y | 0) - y0
      if (lx < 0 || ly < 0 || lx >= w || ly >= h) return
      const pMask = m.u32((pColl + 0x20) >>> 0) >>> 0
      if (pMask === 0) return
      m.setU16((pMask + (ly * w + lx) * 2) >>> 0, mask & 0xffff)
    },
  }
}

export function ensureDrlgActTablesHydrated113c(m: Memory113c, pGame: number): boolean {
  const synthSgpt = m.u32(0x6fde9e1c) >>> 0
  const synthMonStats = synthSgpt !== 0 ? m.u32((synthSgpt + 0xa78) >>> 0) >>> 0 : 0
  const synthMonStatsCount = synthSgpt !== 0 ? m.u32((synthSgpt + 0xa80) >>> 0) | 0 : 0
  const synthMonStats2 = synthSgpt !== 0 ? m.u32((synthSgpt + 0xa90) >>> 0) >>> 0 : 0
  const synthMonStats2Count = synthSgpt !== 0 ? m.u32((synthSgpt + 0xa98) >>> 0) | 0 : 0

  const memInternal = m as unknown as {
    pages: Map<number, Uint8Array>
    known: Map<number, Uint8Array>
    allocTop: number
  }
  for (const img of [getDrlgDataTblsImg113c(), getD2GameDataTblsImg113c()]) {
    const dv = new DataView(img.buffer, img.byteOffset, img.byteLength)
    const recordCount = dv.getUint32(0x14, true)
    let off = 32
    for (let i = 0; i < recordCount; i++) {
      const va = dv.getUint32(off, true) >>> 0
      const pageIdx = va >>> 12
      const page = new Uint8Array(4096)
      page.set(img.subarray(off + 4, off + 4 + 4096))
      const k = new Uint8Array(4096)
      k.fill(1)
      memInternal.pages.set(pageIdx, page)
      memInternal.known.set(pageIdx, k)
      off += 4100
    }
  }

  const realSgpt = m.u32(0x6fde9e1c) >>> 0
  initD2GameGlobalsInMem113c(m, realSgpt)
  if (realSgpt !== 0 && synthMonStats !== 0) {
    const realMonStats = m.u32((realSgpt + 0xa78) >>> 0) >>> 0
    for (let i = 0; i < synthMonStatsCount; i++) {
      const recReal = (realMonStats + i * 0x1a8) >>> 0
      const recSynth = (synthMonStats + i * 0x1a8) >>> 0
      const k0 = memInternal.known.get(recReal >>> 12)
      const k1 = memInternal.known.get((recReal + 0x1a7) >>> 12)
      if (
        k0 === undefined ||
        k0[recReal & 0xfff] === 0 ||
        k1 === undefined ||
        k1[(recReal + 0x1a7) & 0xfff] === 0
      ) {
        for (let b = 0; b < 0x1a8; b++) {
          const addr = (recReal + b) >>> 0
          const kp = memInternal.known.get(addr >>> 12)
          if (kp === undefined || kp[addr & 0xfff] === 0) {
            m.setU8(addr, m.u8((recSynth + b) >>> 0))
          }
        }
      }
    }
  }
  if (realSgpt !== 0 && synthMonStats2 !== 0) {
    const realMonStats2 = m.u32((realSgpt + 0xa90) >>> 0) >>> 0
    for (let i = 0; i < synthMonStats2Count; i++) {
      const recReal = (realMonStats2 + i * 0x134) >>> 0
      const recSynth = (synthMonStats2 + i * 0x134) >>> 0
      const k0 = memInternal.known.get(recReal >>> 12)
      const k1 = memInternal.known.get((recReal + 0x133) >>> 12)
      if (
        k0 === undefined ||
        k0[recReal & 0xfff] === 0 ||
        k1 === undefined ||
        k1[(recReal + 0x133) & 0xfff] === 0
      ) {
        for (let b = 0; b < 0x134; b++) {
          const addr = (recReal + b) >>> 0
          const kp = memInternal.known.get(addr >>> 12)
          if (kp === undefined || kp[addr & 0xfff] === 0) {
            m.setU8(addr, m.u8((recSynth + b) >>> 0))
          }
        }
      }
    }
  }

  m.setU32(0x6fdd91fc, 0x00010000)
  const bitMasksVa = 0x6fde0000
  const invBitMasksVa = 0x6fde0080
  m.setU32(0x6fdd90b0, bitMasksVa)
  m.setU32(0x6fdd9078, invBitMasksVa)
  m.setU32(0x6fd19574, 0x6fde9e1c)
  m.setU32(0x6fd19584, bitMasksVa)
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0
    m.setU32((bitMasksVa + i * 4) >>> 0, mask)
    m.setU32((invBitMasksVa + i * 4) >>> 0, (~mask) >>> 0)
  }
  initD2GameGlobalsInMem113c(m, m.u32(0x6fde9e1c) >>> 0)

  const bundle = getDrlgAct1Ds1Dt1Bundle113c()
  let dt1HeapCursor = 0x30000000
  const dt1Alloc = (size: number): number => {
    const aligned = (size + 7) & ~7
    const ptr = dt1HeapCursor >>> 0
    dt1HeapCursor = (dt1HeapCursor + aligned) >>> 0
    m.fill(ptr, aligned, 0)
    return ptr
  }

  // Hydrate `0x6FDF0B4C` (`D2AnimDataTableStrc*`) from `AnimData.d2` (`tests/fixtures/oracle/k1/animdata-113c.bin.gz`)
  const animBytes = getAnimDataBytes113c()
  const pAnimTbl = dt1Alloc(0x420)
  const pAnimFile = dt1Alloc(animBytes.length)
  for (let i = 0; i < animBytes.length; i++) {
    m.setU8((pAnimFile + i) >>> 0, animBytes[i]!)
  }
  m.setU32(pAnimTbl, pAnimFile)
  const animDv = new DataView(animBytes.buffer, animBytes.byteOffset, animBytes.byteLength)
  let animOff = 0
  for (let b = 0; b < 256; b++) {
    m.setU32((pAnimTbl + 4 + b * 4) >>> 0, (pAnimFile + animOff) >>> 0)
    const cnt = animDv.getUint32(animOff, true)
    animOff += 4 + cnt * 160
  }
  m.setU32((pAnimTbl + 1036) >>> 0, 8)
  m.setU32((pAnimTbl + 1040) >>> 0, 256)
  m.setU32(0x6fdf0b4c, pAnimTbl)
  const dt1HashByKey = new Map<string, number>()
  const gHooks = globalThis as unknown as {
    __d2LoadMpqDs1?: (mem: Memory113c, pathStr: string) => Uint8Array | null
    __d2LoadMpqDt1Hash?: (mem: Memory113c, pathStr: string) => number
  }
  gHooks.__d2LoadMpqDs1 = (_mem: Memory113c, pathStr: string): Uint8Array | null => {
    const key = pathStr.replace(/\//g, '\\').toLowerCase()
    const foundDs1 = bundle.ds1.get(key)
    return foundDs1 !== undefined ? foundDs1 : null
  }
  gHooks.__d2LoadMpqDt1Hash = (mem: Memory113c, pathStr: string): number => {
    const normPath = pathStr.replace(/\//g, '\\')
    const key = normPath.toLowerCase()
    const cached = dt1HashByKey.get(key)
    if (cached !== undefined) return cached
    const bytes = bundle.dt1.get(key)
    if (bytes === undefined) return 0
    const bdv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const nTiles = bdv.getInt32(0x10c, true)
    const hdrOff = bdv.getUint32(0x110, true)
    if (nTiles < 0 || hdrOff < 0x114 || hdrOff > bytes.length) return 0
    const hdrBytes = hdrOff + nTiles * 0x60
    const pLib = dt1Alloc(hdrBytes)
    const copyLen = Math.min(bytes.length, hdrBytes)
    for (let i = 0; i < copyLen; i++) mem.setU8(pLib + i, bytes[i]!)
    for (let i = 0; i < normPath.length && i < 259; i++) {
      mem.setU8(pLib + 0x08 + i, normPath.charCodeAt(i) & 0xff)
    }
    mem.setU8(pLib + 0x08 + Math.min(normPath.length, 259), 0)
    const pTilesBase = (pLib + hdrOff) >>> 0
    mem.setU32(pLib + 0x110, pTilesBase)
    for (let i = 0; i < nTiles; i++) {
      const pTile = (pTilesBase + i * 0x60) >>> 0
      mem.setU32(pTile + 0x58, (pLib + 0x08) >>> 0)
    }
    const pHash = dt1Alloc(0x200)
    for (let i = 0; i < nTiles; i++) {
      const pTile = (pTilesBase + i * 0x60) >>> 0
      const orient = mem.u32(pTile + 0x14) | 0
      const style = mem.u32(pTile + 0x18) | 0
      const seq = mem.u32(pTile + 0x1c) | 0
      const bucket = ((((seq & 0xff) << 1) - (orient & 0xff) + (style & 0xff)) & 0x7f) >>> 0
      const bucketAddr = (pHash + bucket * 4) >>> 0
      let pNode = mem.u32(bucketAddr)
      let foundNode = 0
      while (pNode !== 0) {
        if (
          (mem.u32(pNode) | 0) === style &&
          (mem.u32(pNode + 0x04) | 0) === seq &&
          (mem.u32(pNode + 0x08) | 0) === orient
        ) {
          foundNode = pNode
          break
        }
        pNode = mem.u32(pNode + 0x10)
      }
      if (foundNode === 0) {
        const pNewNode = dt1Alloc(0x14)
        mem.setU32(pNewNode + 0x00, style >>> 0)
        mem.setU32(pNewNode + 0x04, seq >>> 0)
        mem.setU32(pNewNode + 0x08, orient >>> 0)
        mem.setU32(pNewNode + 0x10, mem.u32(bucketAddr))
        mem.setU32(bucketAddr, pNewNode)
        const pBlock = dt1Alloc(0x08)
        mem.setU32(pBlock + 0x00, pTile)
        mem.setU32(pBlock + 0x04, 0)
        mem.setU32(pNewNode + 0x0c, pBlock)
      } else {
        let pCurBlock = mem.u32(foundNode + 0x0c)
        let dup = false
        while (pCurBlock !== 0) {
          if (mem.u32(pCurBlock) === pTile) {
            dup = true
            break
          }
          pCurBlock = mem.u32(pCurBlock + 0x04)
        }
        if (!dup) {
          const pBlock = dt1Alloc(0x08)
          mem.setU32(pBlock + 0x00, pTile)
          mem.setU32(pBlock + 0x04, mem.u32(foundNode + 0x0c))
          mem.setU32(foundNode + 0x0c, pBlock)
        }
      }
    }
    dt1HashByKey.set(key, pHash)
    return pHash
  }

  const ACT_TOWN_LEVELS = [1, 40, 75, 103, 109] as const
  let activeActIdx = -1
  let pSnapAct = 0
  let pSnapDrlg = 0
  for (let a = 0; a < 5; a++) {
    const candAct = m.u32((pGame + 0xbc + a * 4) >>> 0) >>> 0
    if (candAct === 0) continue
    const candDrlg = m.u32((candAct + 0x48) >>> 0) >>> 0
    if (candDrlg !== 0) {
      activeActIdx = a
      pSnapAct = candAct
      pSnapDrlg = candDrlg
      break
    }
  }
  if (activeActIdx < 0 || pSnapAct === 0 || pSnapDrlg === 0) return false
  const townLvlId = ACT_TOWN_LEVELS[activeActIdx]!

  const snapLevelsById = new Map<number, number>()
  const snapRoomExByKey = new Map<string, number>()
  let pSnapLvl = m.u32((pSnapDrlg + 0x47c) >>> 0) >>> 0
  while (pSnapLvl !== 0) {
    const lvlId = m.u32((pSnapLvl + 0x1d0) >>> 0) | 0
    snapLevelsById.set(lvlId, pSnapLvl)
    let pSnapRx = m.u32((pSnapLvl + 0x10) >>> 0) >>> 0
    while (pSnapRx !== 0) {
      const tx = m.u32((pSnapRx + 0x34) >>> 0) | 0
      const ty = m.u32((pSnapRx + 0x38) >>> 0) | 0
      snapRoomExByKey.set(`${lvlId}:${tx}:${ty}`, pSnapRx)
      pSnapRx = m.u32((pSnapRx + 0x24) >>> 0) >>> 0
    }
    pSnapLvl = m.u32((pSnapLvl + 0x1ac) >>> 0) >>> 0
  }
  if (activeActIdx === 0 ? !snapLevelsById.has(2) : !snapLevelsById.has(townLvlId)) return false

  const snapRoom1ByKey = new Map<string, number>()
  let pSnapR1 = m.u32((pSnapAct + 0x10) >>> 0) >>> 0
  while (pSnapR1 !== 0) {
    const sx = m.u32((pSnapR1 + 0x4c) >>> 0) | 0
    const sy = m.u32((pSnapR1 + 0x50) >>> 0) | 0
    snapRoom1ByKey.set(`${sx}:${sy}`, pSnapR1)
    pSnapR1 = m.u32((pSnapR1 + 0x7c) >>> 0) >>> 0
  }

  let startTileX = 1128
  let startTileY = 1176
  const pClientInit = m.u32((pGame + 0x88) >>> 0) >>> 0
  if (pClientInit !== 0) {
    const pClientRoom = m.u32((pClientInit + 0x1b4) >>> 0) >>> 0
    if (pClientRoom !== 0 && DUNGEON_GetLevelIdFromRoom113c(m, pClientRoom) === townLvlId) {
      startTileX = Math.trunc((m.u32((pClientRoom + 0x4c) >>> 0) | 0) / 5)
      startTileY = Math.trunc((m.u32((pClientRoom + 0x50) >>> 0) | 0) / 5)
    }
  }

  const allocStart = memInternal.allocTop >>> 0
  const initSeed = m.u32((pSnapAct + 0x0c) >>> 0) >>> 0
  const pSimAct = DUNGEON_AllocAct113c(m, activeActIdx, initSeed, 0, pGame, 0, 0, townLvlId, 0, 0) >>> 0
  m.setU32((pGame + 0xbc + activeActIdx * 4) >>> 0, pSnapAct)
  const pSimDrlg = m.u32((pSimAct + 0x48) >>> 0) >>> 0

  let pStartSimRx = 0
  let pSimLvlIter = m.u32((pSimDrlg + 0x47c) >>> 0) >>> 0
  while (pSimLvlIter !== 0) {
    if ((m.u32((pSimLvlIter + 0x1d0) >>> 0) | 0) === townLvlId) {
      let rx = m.u32((pSimLvlIter + 0x10) >>> 0) >>> 0
      while (rx !== 0) {
        if (
          (m.u32((rx + 0x34) >>> 0) | 0) === startTileX &&
          (m.u32((rx + 0x38) >>> 0) | 0) === startTileY
        ) {
          pStartSimRx = rx
          break
        }
        rx = m.u32((rx + 0x24) >>> 0) >>> 0
      }
      break
    }
    pSimLvlIter = m.u32((pSimLvlIter + 0x1ac) >>> 0) >>> 0
  }
  if (pStartSimRx !== 0) {
    const pStartSimR1 = DRLGROOM_EnsureRoomAndGetRoom1_113c(m, pStartSimRx) >>> 0
    DUNGEON_SyncActiveRoomStatusChange113c(m, 0, pStartSimR1)
  }
  const allocEnd = memInternal.allocTop >>> 0

  const intervals: Array<{ start: number; size: number; dst: number }> = [
    { start: pSimAct, size: 0x60, dst: pSnapAct },
    { start: pSimDrlg, size: 0x48c, dst: pSnapDrlg },
  ]
  const levelPairs: Array<[number, number]> = []
  const roomExPairs: Array<[number, number]> = []
  const room1Pairs: Array<[number, number]> = []

  pSimLvlIter = m.u32((pSimDrlg + 0x47c) >>> 0) >>> 0
  while (pSimLvlIter !== 0) {
    const lvlId = m.u32((pSimLvlIter + 0x1d0) >>> 0) | 0
    const dstLvl = snapLevelsById.get(lvlId)
    if (dstLvl !== undefined) {
      intervals.push({ start: pSimLvlIter, size: 0x230, dst: dstLvl })
      levelPairs.push([pSimLvlIter, dstLvl])
    }
    let pSimRx = m.u32((pSimLvlIter + 0x10) >>> 0) >>> 0
    while (pSimRx !== 0) {
      const tx = m.u32((pSimRx + 0x34) >>> 0) | 0
      const ty = m.u32((pSimRx + 0x38) >>> 0) | 0
      const dstRx = snapRoomExByKey.get(`${lvlId}:${tx}:${ty}`)
      if (dstRx !== undefined) {
        intervals.push({ start: pSimRx, size: 0xec, dst: dstRx })
        roomExPairs.push([pSimRx, dstRx])
      }
      pSimRx = m.u32((pSimRx + 0x24) >>> 0) >>> 0
    }
    pSimLvlIter = m.u32((pSimLvlIter + 0x1ac) >>> 0) >>> 0
  }

  let pSimR1Iter = m.u32((pSimAct + 0x10) >>> 0) >>> 0
  while (pSimR1Iter !== 0) {
    const sx = m.u32((pSimR1Iter + 0x4c) >>> 0) | 0
    const sy = m.u32((pSimR1Iter + 0x50) >>> 0) | 0
    const dstR1 = snapRoom1ByKey.get(`${sx}:${sy}`)
    if (dstR1 !== undefined) {
      intervals.push({ start: pSimR1Iter, size: 0x80, dst: dstR1 })
      room1Pairs.push([pSimR1Iter, dstR1])
    }
    pSimR1Iter = m.u32((pSimR1Iter + 0x7c) >>> 0) >>> 0
  }

  for (let i = 1; i < intervals.length; i++) {
    const cur = intervals[i]!
    let j = i - 1
    while (j >= 0 && intervals[j]!.start > cur.start) {
      intervals[j + 1] = intervals[j]!
      j--
    }
    intervals[j + 1] = cur
  }
  for (let addr = allocStart; addr < allocEnd; addr = (addr + 4) >>> 0) {
    const kPage = memInternal.known.get(addr >>> 12)
    if (
      kPage === undefined ||
      kPage[addr & 0xfff] === 0 ||
      kPage[(addr + 1) & 0xfff] === 0 ||
      kPage[(addr + 2) & 0xfff] === 0 ||
      kPage[(addr + 3) & 0xfff] === 0
    ) {
      continue
    }
    const val = m.u32(addr) >>> 0
    if (val < allocStart || val >= allocEnd) continue
    let lo = 0
    let hi = intervals.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const iv = intervals[mid]!
      if (val < iv.start) {
        hi = mid - 1
      } else if (val >= (iv.start + iv.size) >>> 0) {
        lo = mid + 1
      } else {
        m.setU32(addr, (iv.dst + (val - iv.start)) >>> 0)
        break
      }
    }
  }

  for (let offByte = 0; offByte < 0x48c; offByte += 4) {
    m.setU32((pSnapDrlg + offByte) >>> 0, m.u32((pSimDrlg + offByte) >>> 0))
  }
  for (const [simLvl, snapLvl] of levelPairs) {
    for (let offByte = 0; offByte < 0x230; offByte += 4) {
      m.setU32((snapLvl + offByte) >>> 0, m.u32((simLvl + offByte) >>> 0))
    }
  }
  for (const [simRx, snapRx] of roomExPairs) {
    const orig14 = m.u32((snapRx + 0x14) >>> 0) >>> 0
    const orig18 = m.u32((snapRx + 0x18) >>> 0) >>> 0
    const orig28 = m.u32((snapRx + 0x28) >>> 0) >>> 0
    const orig30 = m.u32((snapRx + 0x30) >>> 0) >>> 0
    for (let offByte = 0; offByte < 0xec; offByte += 4) {
      m.setU32((snapRx + offByte) >>> 0, m.u32((simRx + offByte) >>> 0))
    }
    if (orig30 !== 0) {
      m.setU32((snapRx + 0x14) >>> 0, orig14)
      m.setU32((snapRx + 0x18) >>> 0, orig18)
      m.setU32((snapRx + 0x28) >>> 0, orig28)
      m.setU32((snapRx + 0x30) >>> 0, orig30)
    }
  }

  const pClient = m.u32((pGame + 0x88) >>> 0) >>> 0
  for (const [simR1, snapR1] of room1Pairs) {
    m.setU32((snapR1 + 0x08) >>> 0, m.u32((simR1 + 0x08) >>> 0))
    if (pClient !== 0 && (m.u32((snapR1 + 0x78) >>> 0) >>> 0) > 0) {
      let pClientList = m.u32((snapR1 + 0x48) >>> 0) >>> 0
      if (pClientList === 0) {
        pClientList = m.alloc(16) >>> 0
        m.setU32((snapR1 + 0x48) >>> 0, pClientList)
        if ((m.u32((snapR1 + 0x04) >>> 0) >>> 0) === 0) {
          m.setU32((snapR1 + 0x04) >>> 0, 4)
        }
      }
      m.setU32(pClientList, pClient)
    }
  }

  m.setU32((pSnapAct + 0x54) >>> 0, 0)
  return true
}

/**
 * Builds canonical `ActRoomsCallees113c` for raw-memory `GAME_UpdateActRooms113c` (`0x6FC4CBE0`),
 * including `regpop`, `objects`, `presets`, and `initAmbientMonster` (`0x6FC676DE..0x6FC676E6` →
 * `SUBPARTY_PrependUnitToBucket8Or9_6FD0FDB0_113c(mem, pg, 8, pUnit, 0)`).
 */
export function buildActRoomsCalleesForGame113c(pGame: number): ActRoomsCallees113c {
  const boundGame = pGame >>> 0
  const spawnHooks: RegpopSpawnHooks113c = {
    getLevelRoomCountInAct(mem, pAct, nLevelId) {
      return DUNGEON_CountNonPresetRoomsInLevel113c(mem, pAct, nLevelId)
    },
    onSpawnChampionOrUniquePack(mem, nRarityType, pRoom, pGame, nClassId, pCoordNode = 0) {
      if (nRarityType !== 0) return 0
      return MONSTER_SpawnUniqueBossWithChampionMinionPack_6FC679B0_113c(
        mem as SparseMemory113c,
        pCoordNode,
        pRoom,
        pGame,
        nClassId,
      )
    },
  }
  const objectSpawnCallees: ObjectSpawnCallees113c = {
    initObject(mem, pUnit, pg, nUnitId, pr, x, y) {
      OBJECTS_InitObjectUnit113c(mem, pUnit, pg, nUnitId, pr, x, y)
    },
    placeServerUnit(mem, y, pUnit, pr, x, pg, a2) {
      SUNIT_PlaceServerUnitInRoom113c(mem, pr, y, pUnit, x, pg, a2)
    },
  }
  const objectsCallees: ObjectsPopulateCallees113c = {
    getLevelRoomCountInAct(mem, pAct, nLevelId) {
      return DUNGEON_CountNonPresetRoomsInLevel113c(mem, pAct, nLevelId)
    },
    checkLevelObjectHook(mem, pLevelObjInfo, pg, pr, nHook) {
      return OBJECTS_CheckLevelObjectHook113c(mem, pLevelObjInfo, pr, pg, nHook)
    },
    spawnObjectsByFn(mem, nFnVa, pg, pr, nDensity, nObjectId, nProb) {
      if (nFnVa === 0x6fc51000) {
        return OBJECTS_FindFreeDropCoordsAndSpawnItem_6FC51000_113c(
          mem,
          pg,
          pr,
          nDensity,
          nObjectId,
          nProb,
        )
      }
      if (nFnVa === 0x6fc527d0) {
        return OBJECTS_SpawnShrineFromGroupEntry_6FC527D0_113c(mem, pg, pr, nObjectId, 0, nProb)
      }
      if (nFnVa === 0x6fc50800) {
        return OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c(
          mem,
          pg,
          pr,
          nDensity,
          nObjectId,
          nProb,
        )
      }
      if (nFnVa === 0x6fc50150) {
        return OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c(
          mem,
          pg,
          pr,
          nDensity,
          nObjectId,
          nProb,
        )
      }
      if (nFnVa === 0x6fc53260) {
        return OBJECTS_SpawnDensityWithSecondaryTorch113c(mem, pg, pr, nDensity, nObjectId, nProb)
      }
      if (nFnVa === 0x6fc52df0) {
        return OBJECTS_SpawnChestClusterInRoom_6FC52DF0_113c(mem, pg, pr, nObjectId, nProb)
      }
      if (nFnVa === 0x6fc52a10) {
        return OBJECTS_SpawnWellFromGroupEntry_6FC52A10_113c(
          mem,
          pg,
          pr,
          nDensity,
          nObjectId,
          nProb,
        )
      }
      if (nFnVa === 0x6fc52bc0) {
        return OBJECTS_SpawnSingleDensityObjectInRoom_6FC52BC0_113c(
          mem,
          pg,
          pr,
          nDensity,
          nObjectId,
          nProb,
          { objectSpawn: objectSpawnCallees },
        )
      }
      return 0
    },
    spawn: objectSpawnCallees,
  }
  const presetsCallees: RoomPresetCallees113c = {
    spawnMonsterPreset(mem, pr, nClassId, pg, x, y, nMode) {
      return ROOM_SpawnMonsterPreset113c(
        mem,
        pr,
        nClassId,
        pg,
        x,
        y,
        nMode,
        (m2, cid, mode, pg2, pr2, px, py, maxR, wf) =>
          MONSTER_SpawnAtCoords113c(m2, cid, mode, pg2, pr2, px, py, maxR, wf, spawnHooks),
      )
    },
    spawnSpecialObject(mem, nClassId, pg, pr, x, y, nMode) {
      return OBJECTS_DispatchPresetObjectSpawner_6FC4E830_113c(mem, nClassId, pg, pr, x, y, nMode, {
        onPresetObjectHandler(m2, pfn, pg2, pr2, objId, px, py, initMode) {
          if ((pfn >>> 0) === 0x6fc531b0) {
            return OBJECTS_SpawnPresetBrazierOrTorch244_6FC531B0_113c(
              m2,
              pg2,
              pr2,
              objId,
              px,
              py,
              initMode,
            )
          }
          if ((pfn >>> 0) === 0x6fc52110) {
            return OBJECTS_SpawnPresetFalseTombSymbol_6FC52110_113c(
              m2 as SparseMemory113c,
              pg2,
              pr2,
              objId,
              px,
              py,
              initMode,
            )
          }
          return 0
        },
      })
    },
    allocUnitData(mem, nUnitType, nClassId, x, y, pg, pr, a5, nMode, a7) {
      return SUNIT_AllocUnitData113c(mem, nUnitType, nClassId, x, y, pg, pr, a5, nMode, a7)
    },
    placePresetItem(mem, ppItem, pg, pDropArgs, a2) {
      return ITEMS_InitCreatedItemStats_6FC31070_113c(mem, pg, ppItem, pDropArgs, a2)
    },
    freeUnit(mem, pg, pUnit) {
      SUNIT_FreeUnit113c(mem, pg, pUnit)
    },
    initQuestObject1CB(mem, pg, _pUnit, pSaveChain) {
      ACT5Q3_InitPresetQuestObject1CB_6FC79E10_113c(mem, pg, pSaveChain)
    },
    initQuestObject1CD(mem, pg, _pUnit, pSaveChain) {
      ACT5Q3_InitPresetQuestObject1CD_6FC79D30_113c(mem, pg, pSaveChain)
    },
    initQuestObject21F(mem, pg, _pUnit, pSaveChain) {
      ACT5Q1_InitPresetQuestObject21F_6FC7A5C0_113c(mem, pg, pSaveChain)
    },
  }
  return {
    refreshRoomUnits(mem, pg, pr) {
      ROOM_RefreshUnitsAndLoadSaved113c(mem, pg, pr)
    },
    objects: objectsCallees,
    initAmbientMonster(mem, pUnit) {
      // D2Game:0x6FC676DE..0x6FC676E6: push 0; push pUnit; mov ebx, 8; call 0x6FD0FDB0
      // Prepends ambient spawn (270:rogue2) onto pGame+0x10F8[8] without modifying pAiGen->nFunctionId.
      const pg = boundGame || (pUnit !== 0 ? mem.u32((pUnit + 0x80) >>> 0) >>> 0 : 0)
      if (pg !== 0 && pUnit !== 0) {
        SUBPARTY_PrependUnitToBucket8Or9_6FD0FDB0_113c(mem, pg, 8, pUnit, 0)
      }
    },
    presets: presetsCallees,
    regpop: spawnHooks,
  }
}

export function buildActRoomsCallees113c(world: FallenSliceWorld113c): ActRoomsCallees113c {
  return buildActRoomsCalleesForGame113c(world.pGame)
}

export function syncActRoomsAndUnitsIntoWorld113c(world: FallenSliceWorld113c): void {
  const { m, pGame } = world
  const addRoomPtr = (rPtr: number): void => {
    if (rPtr === 0 || world.roomByPtr.has(rPtr)) return
    const subX = m.get(rPtr, D2ActiveRoomStrc.nSubtileX) | 0
    const subY = m.get(rPtr, D2ActiveRoomStrc.nSubtileY) | 0
    const subW = m.get(rPtr, D2ActiveRoomStrc.nSubtileWidth) | 0
    const subH = m.get(rPtr, D2ActiveRoomStrc.nSubtileHeight) | 0
    world.roomByPtr.set(rPtr, {
      ptr: rPtr,
      subX,
      subY,
      subW,
      subH,
      isTown: DUNGEON_CheckRoomIsTown113c(m, rPtr) !== 0,
      adjacentRooms: [],
      grid: createLiveRoomCollisionGrid113c(m, rPtr),
    })
  }

  for (let actIdx = 0; actIdx < 5; actIdx++) {
    const pAct = m.u32((pGame + 0xbc + actIdx * 4) >>> 0) >>> 0
    if (pAct === 0) continue
    let rPtr = m.u32((pAct + 0x10) >>> 0) >>> 0
    while (rPtr !== 0) {
      addRoomPtr(rPtr)
      const ppNear = m.get(rPtr, D2ActiveRoomStrc.ppRoomsNear) >>> 0
      const nNear = m.get(rPtr, D2ActiveRoomStrc.nRoomsNear) >>> 0
      if (ppNear !== 0 && nNear <= 64) {
        for (let i = 0; i < nNear; i++) {
          addRoomPtr(m.u32((ppNear + i * 4) >>> 0) >>> 0)
        }
      }
      rPtr = m.u32((rPtr + 0x7c) >>> 0) >>> 0
    }
  }

  for (const [rPtr, roomObj] of world.roomByPtr) {
    const ppRoomsNear = m.get(rPtr, D2ActiveRoomStrc.ppRoomsNear) >>> 0
    const nRoomsNear = m.get(rPtr, D2ActiveRoomStrc.nRoomsNear) >>> 0
    const adjList: MutablePathRoom113c[] = []
    if (ppRoomsNear !== 0 && nRoomsNear <= 64) {
      for (let i = 0; i < nRoomsNear; i++) {
        const nearPtr = m.u32((ppRoomsNear + i * 4) >>> 0) >>> 0
        if (nearPtr === 0 || nearPtr === rPtr) continue
        const adj = world.roomByPtr.get(nearPtr)
        if (adj !== undefined) adjList.push(adj)
      }
    }
    roomObj.adjacentRooms = adjList
  }

  for (let listIdx = 0; listIdx < 5; listIdx++) {
    const base = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[listIdx]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pUnit = m.u32((base + b * 4) >>> 0) >>> 0
      while (pUnit !== 0) {
        const uType = m.get(pUnit, D2UnitStrc.dwUnitType) >>> 0
        const uId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
        const classId = m.get(pUnit, D2UnitStrc.dwClassId) >>> 0
        const key = unitKey(uType, uId)
        const isNew = !world.unitsByKey.has(key)
        world.unitsByKey.set(key, pUnit)
        const pRoom = UNITS_GetRoom113c(m, pUnit) >>> 0
        if (pRoom !== 0) addRoomPtr(pRoom)

        if (uType === UNIT_MONSTER) {
          world.monsterById.set(uId, pUnit)
          const pMonData = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
          if (pMonData !== 0) {
            const pTxt = getMonStatsTxtPtrPure113c(m, classId)
            if (pTxt !== 0 && m.get(pMonData, D2MonsterDataStrc.pMonStatsTxt) === 0) {
              m.set(pMonData, D2MonsterDataStrc.pMonStatsTxt, pTxt >>> 0)
            }
            const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral) >>> 0
            if (pAiGen !== 0) {
              const rawThink = m.get(pAiGen, D2AiGeneralStrc.pfnThink) >>> 0
              if (((rawThink - 0x83130) & 0xffff) === 0) {
                m.set(pAiGen, D2AiGeneralStrc.pfnThink, VA_AI_FALLEN_113C)
              } else if (((rawThink - 0x838b0) & 0xffff) === 0) {
                m.set(pAiGen, D2AiGeneralStrc.pfnThink, VA_AI_ZOMBIE_113C)
              }
              const pGroup = m.get(pAiGen, D2AiGeneralStrc.pGroup) >>> 0
              const leaderId = m.get(pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0
              const leaderType = m.get(pAiGen, D2AiGeneralStrc.dwLeaderType) >>> 0
              if (isNew && pGroup !== 0 && leaderType === 1 && leaderId !== uId) {
                let list = world.minionIdsByLeaderId.get(leaderId)
                if (list === undefined) {
                  list = []
                  world.minionIdsByLeaderId.set(leaderId, list)
                }
                if (!list.includes(uId)) {
                  list.unshift(uId)
                }
              }
            }
          }
        }
        if (uType !== UNIT_ITEM) {
          const curPathPtr = m.get(pUnit, D2UnitStrc.pPath)
          const existingPathUnit = world.pathUnitByPtr.get(pUnit)
          if (existingPathUnit === undefined || existingPathUnit.pPath !== curPathPtr) {
            world.pathUnitByPtr.set(pUnit, {
              pUnit,
              pPath: curPathPtr,
              dwUnitType: uType,
              dwClassId: classId,
              dwUnitId: uId,
              dwAnimMode: m.get(pUnit, D2UnitStrc.dwAnimMode),
              dwFlags: m.get(pUnit, D2UnitStrc.dwFlags),
              dwFlagEx: m.get(pUnit, D2UnitStrc.dwFlags2),
            })
          } else {
            existingPathUnit.dwAnimMode = m.get(pUnit, D2UnitStrc.dwAnimMode)
            existingPathUnit.dwFlags = m.get(pUnit, D2UnitStrc.dwFlags)
            existingPathUnit.dwFlagEx = m.get(pUnit, D2UnitStrc.dwFlags2)
          }
        }
        pUnit = m.get(pUnit, D2UnitStrc.pGameHashNext) >>> 0
      }
    }
  }
}

function pruneRemovedUnitsFromWorld113c(world: FallenSliceWorld113c): void {
  const { m, pGame } = world
  const liveUnits = new Set<number>()
  for (let listIdx = 0; listIdx < 5; listIdx++) {
    const base = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[listIdx]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pUnit = m.u32((base + b * 4) >>> 0) >>> 0
      while (pUnit !== 0) {
        liveUnits.add(pUnit)
        pUnit = m.get(pUnit, D2UnitStrc.pGameHashNext) >>> 0
      }
    }
  }
  let pTile = m.u32((pGame + 0x1b20) >>> 0) >>> 0
  while (pTile !== 0) {
    liveUnits.add(pTile)
    pTile = m.get(pTile, D2UnitStrc.pGameHashNext) >>> 0
  }
  for (const [key, pUnit] of world.unitsByKey) {
    if (!liveUnits.has(pUnit)) {
      world.unitsByKey.delete(key)
      world.pathUnitByPtr.delete(pUnit)
    }
  }
  for (const [id, pPlayer] of world.playerById) {
    if (!liveUnits.has(pPlayer)) {
      world.playerById.delete(id)
    }
  }
  for (const [id, pMonster] of world.monsterById) {
    if (!liveUnits.has(pMonster)) {
      world.monsterById.delete(id)
    }
  }
  for (const pUnit of world.pathUnitByPtr.keys()) {
    if (!liveUnits.has(pUnit)) {
      world.pathUnitByPtr.delete(pUnit)
    }
  }
}

export function hydrateSnapshotKernelTables113c(
  m: Memory113c,
  pGame: number,
  snapD2GameBase = 0,
  saveBytes?: Uint8Array,
): FallenSliceWorld113c {
  ensureD2CommonPathGlobals113c(m)
  ensureObjectsTxtTable113c(m)
  const hasFullDrlg = ensureDrlgActTablesHydrated113c(m, pGame)
  if (hasFullDrlg) {
    const pObjCtrl = m.u32((pGame + 0x10f0) >>> 0) >>> 0
    if (pObjCtrl !== 0) {
      const nShrineRecs = DATATBLS_GetObjGroupTxtRecordCount113c(m) | 0
      const cursors = new Int32Array(8)
      for (let i = 0; i < nShrineRecs; i++) {
        const pRec = DATATBLS_GetObjGroupTxtRecord113c(m, i) >>> 0
        if (pRec === 0) continue
        const grpType = m.u8((pRec + 0xb2) >>> 0)
        if (grpType >= 8) continue
        const cap = m.u32((pObjCtrl + 0x08 + (grpType << 2)) >>> 0) | 0
        const pArr = m.u32((pObjCtrl + 0x28 + (grpType << 2)) >>> 0) >>> 0
        const cur = cursors[grpType]!
        if (pArr !== 0 && cur < cap) {
          m.setU32((pArr + (cur << 2)) >>> 0, i >>> 0)
          cursors[grpType] = (cur + 1) | 0
        }
      }
    }
  }

  m.fill((pGame + 0x1d00) >>> 0, D2GameStrc_SIZE - 0x1d00, 0)
  m.setU32((pGame + 0x10f4) >>> 0, 0)

  const pTimer = m.get(pGame, D2GameStrc.pTimer) >>> 0
  if (pTimer !== 0) {
    m.set(pTimer, D2TimerStrc.pPool, EVENT_AllocChunk113c(m, pGame))
  }

  const unitsByKey = new Map<string, number>()
  const monsterById = new Map<number, number>()
  const playerById = new Map<number, number>()
  const clientById = new Map<number, number>()
  const roomPtrs = new Set<number>()

  const addRoomTree = (rPtr: number): void => {
    if (rPtr === 0 || roomPtrs.has(rPtr)) return
    roomPtrs.add(rPtr)
    const ppNear = m.get(rPtr, D2ActiveRoomStrc.ppRoomsNear) >>> 0
    const nNear = m.get(rPtr, D2ActiveRoomStrc.nRoomsNear) >>> 0
    if (ppNear !== 0 && nNear <= 64) {
      for (let i = 0; i < nNear; i++) {
        const nr = m.u32((ppNear + i * 4) >>> 0) >>> 0
        if (nr !== 0) roomPtrs.add(nr)
      }
    }
  }

  const registerUnit = (pUnit: number): void => {
    const uType = m.get(pUnit, D2UnitStrc.dwUnitType) >>> 0
    const uId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
    const classId = m.get(pUnit, D2UnitStrc.dwClassId) >>> 0
    unitsByKey.set(unitKey(uType, uId), pUnit)
    const pRoom = UNITS_GetRoom113c(m, pUnit) >>> 0
    if (pRoom !== 0) addRoomTree(pRoom)

    if (uType === UNIT_PLAYER) {
      playerById.set(uId, pUnit)
      const pPlrData = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
      if (pPlrData !== 0) {
        const pClient = m.u32((pPlrData + 0x9c) >>> 0) >>> 0
        if (pClient !== 0) {
          clientById.set(m.u32(pClient) >>> 0, pUnit)
          m.setU32((pClient + 0x1b8) >>> 0, 0)
          m.setU32((pClient + 0x1bc) >>> 0, 0)
          m.setU32((pClient + 0x1c0) >>> 0, 0)
          m.setU32((pClient + 0x4a8) >>> 0, 0)
        }
      }
    } else if (uType === UNIT_MONSTER) {
      monsterById.set(uId, pUnit)
      const pTxt = getMonStatsTxtPtrPure113c(m, classId)
      if (pTxt !== 0) {
        const pMonData = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
        if (pMonData !== 0) {
          m.set(pMonData, D2MonsterDataStrc.pMonStatsTxt, pTxt >>> 0)
        }
      }
    } else if (uType === 2) {
      const pTxt = getObjectTxtPtrPure113c(m, classId)
      if (pTxt !== 0) {
        const pObjData = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
        if (pObjData !== 0) {
          m.setU32(pObjData, pTxt >>> 0)
        }
      }
    }
  }

  for (let listIdx = 0; listIdx < 5; listIdx++) {
    const base = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[listIdx]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pUnit = m.u32((base + b * 4) >>> 0)
      while (pUnit !== 0) {
        registerUnit(pUnit >>> 0)
        pUnit = m.get(pUnit, D2UnitStrc.pGameHashNext) >>> 0
      }
    }
  }
  let pTile = m.u32((pGame + 0x1b20) >>> 0)
  while (pTile !== 0) {
    registerUnit(pTile >>> 0)
    pTile = m.get(pTile, D2UnitStrc.pGameHashNext) >>> 0
  }

  const dummyGrid: SlicePathCollisionGrid113c = {
    get: () => COLLIDE_MASK_INVALID_113C,
    set: () => {},
  }
  const roomByPtr = new Map<number, MutablePathRoom113c>()
  for (const rPtr of roomPtrs) {
    const subX = m.get(rPtr, D2ActiveRoomStrc.nSubtileX) | 0
    const subY = m.get(rPtr, D2ActiveRoomStrc.nSubtileY) | 0
    const subW = m.get(rPtr, D2ActiveRoomStrc.nSubtileWidth) | 0
    const subH = m.get(rPtr, D2ActiveRoomStrc.nSubtileHeight) | 0
    const pColl = m.u32((rPtr + 0x20) >>> 0)
    roomByPtr.set(rPtr, {
      ptr: rPtr,
      subX,
      subY,
      subW,
      subH,
      isTown: DUNGEON_CheckRoomIsTown113c(m, rPtr) !== 0,
      adjacentRooms: [],
      grid: pColl !== 0 ? createLiveRoomCollisionGrid113c(m, rPtr) : dummyGrid,
    })
  }
  for (const [rPtr, roomObj] of roomByPtr) {
    const ppRoomsNear = m.get(rPtr, D2ActiveRoomStrc.ppRoomsNear) >>> 0
    const nRoomsNear = m.get(rPtr, D2ActiveRoomStrc.nRoomsNear) >>> 0
    const adjList: MutablePathRoom113c[] = []
    if (ppRoomsNear !== 0 && nRoomsNear <= 64) {
      for (let i = 0; i < nRoomsNear; i++) {
        const nearPtr = m.u32((ppRoomsNear + i * 4) >>> 0) >>> 0
        if (nearPtr === 0 || nearPtr === rPtr) continue
        const adj = roomByPtr.get(nearPtr)
        if (adj !== undefined) adjList.push(adj)
      }
    }
    roomObj.adjacentRooms = adjList
  }

  const minionIdsByLeaderId = new Map<number, number[]>()
  for (const [monId, pMon] of monsterById) {
    const pMonData = m.get(pMon, D2UnitStrc.pUnitData)
    if (pMonData === 0) continue
    const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral)
    if (pAiGen === 0) continue
    const rawThink = m.get(pAiGen, D2AiGeneralStrc.pfnThink) >>> 0
    if (rawThink !== 0) {
      if (((rawThink - 0x83130) & 0xffff) === 0) {
        m.set(pAiGen, D2AiGeneralStrc.pfnThink, VA_AI_FALLEN_113C)
      } else if (((rawThink - 0x838b0) & 0xffff) === 0) {
        m.set(pAiGen, D2AiGeneralStrc.pfnThink, VA_AI_ZOMBIE_113C)
      } else if (snapD2GameBase !== 0 && rawThink >= snapD2GameBase && rawThink < (snapD2GameBase + 0x130000) >>> 0) {
        m.set(pAiGen, D2AiGeneralStrc.pfnThink, (0x6fc20000 + ((rawThink - snapD2GameBase) >>> 0)) >>> 0)
      }
    }
    const pGroup = m.get(pAiGen, D2AiGeneralStrc.pGroup)
    const leaderId = m.get(pAiGen, D2AiGeneralStrc.dwLeaderId)
    const leaderType = m.get(pAiGen, D2AiGeneralStrc.dwLeaderType)
    if (pGroup !== 0 && leaderType === 1 && leaderId !== monId) {
      let list = minionIdsByLeaderId.get(leaderId)
      if (list === undefined) {
        list = []
        minionIdsByLeaderId.set(leaderId, list)
      }
      list.unshift(monId)
    }
  }

  const pathUnitByPtr = new Map<number, MutablePathUnit113c>()
  for (const pUnit of unitsByKey.values()) {
    if (m.get(pUnit, D2UnitStrc.dwUnitType) === UNIT_ITEM) continue
    const pPath = m.get(pUnit, D2UnitStrc.pPath)
    pathUnitByPtr.set(pUnit, {
      pUnit,
      pPath,
      dwUnitType: m.get(pUnit, D2UnitStrc.dwUnitType),
      dwClassId: m.get(pUnit, D2UnitStrc.dwClassId),
      dwUnitId: m.get(pUnit, D2UnitStrc.dwUnitId),
      dwAnimMode: m.get(pUnit, D2UnitStrc.dwAnimMode),
      dwFlags: m.get(pUnit, D2UnitStrc.dwFlags),
      dwFlagEx: m.get(pUnit, D2UnitStrc.dwFlags2),
    })
  }

  const world: FallenSliceWorld113c = {
    m,
    pGame,
    pTimer,
    hasFullDrlg,
    playerKillsById: new Map<number, number>(),
    dirtyKillPlayerIds: new Set<number>(),
    unitsByKey,
    monsterById,
    playerById,
    clientById,
    pathUnitByPtr,
    roomByPtr,
    minionIdsByLeaderId,
    lastFrameOrd: [],
    lastFrameDmg: [],
  }
  const memInternal = m as unknown as { known?: Map<number, Uint8Array> }
  const isAddrLoaded = (addr: number): boolean => {
    if (addr === 0) return false
    const kp = memInternal.known?.get(addr >>> 12)
    return kp !== undefined && kp[addr & 0xfff] !== 0
  }
  interface PreHydratePlrState113c {
    flags: number
    flags2: number
    updateNext: number
    roomUpdateHead: number
    gfx6: number
    gfx7: number
    gfx8: number
    gfx9: number
    gfx10: number
    gfx11: number
  }
  const preHydratePlrStateByPtr = new Map<number, PreHydratePlrState113c>()
  for (const pPlr of playerById.values()) {
    const pSlEx = m.u32((pPlr + 0x5c) >>> 0) >>> 0
    const pSf =
      pSlEx !== 0 && isAddrLoaded((pSlEx + 0x58) >>> 0) ? (m.u32((pSlEx + 0x58) >>> 0) >>> 0) : 0
    const hasInitialGfx = pSf !== 0 && isAddrLoaded((pSf + 44) >>> 0)
    const pPlrRoom = UNITS_GetRoom113c(m, pPlr)
    preHydratePlrStateByPtr.set(pPlr, {
      flags: m.u32((pPlr + 0xc4) >>> 0) >>> 0,
      flags2: m.u32((pPlr + 0xc8) >>> 0) >>> 0,
      updateNext: m.u32((pPlr + 0xe0) >>> 0) >>> 0,
      roomUpdateHead: pPlrRoom !== 0 ? (m.u32((pPlrRoom + 0x1c) >>> 0) >>> 0) : 0,
      gfx6: hasInitialGfx ? (m.u32((pSf + 24) >>> 0) >>> 0) : 0,
      gfx7: hasInitialGfx ? (m.u32((pSf + 28) >>> 0) >>> 0) : 0,
      gfx8: hasInitialGfx ? (m.u32((pSf + 32) >>> 0) >>> 0) : 0,
      gfx9: hasInitialGfx ? (m.u32((pSf + 36) >>> 0) >>> 0) : 0,
      gfx10: hasInitialGfx ? (m.u32((pSf + 40) >>> 0) >>> 0) : 0,
      gfx11: hasInitialGfx ? (m.u32((pSf + 44) >>> 0) >>> 0) : 0,
    })
    const pPlrData = m.u32((pPlr + 0x14) >>> 0) >>> 0
    if (pPlrData !== 0) {
      const pClientPlr = m.u32((pPlrData + 0x9c) >>> 0) >>> 0
      if (pClientPlr !== 0) {
        for (let off = 0x200; off < 0x4b0; off += 1) {
          const addr = (pClientPlr + off) >>> 0
          if (!isAddrLoaded(addr)) {
            m.setU8(addr, 0)
          }
        }
      }
      const pArenaUnit = m.u32((pPlrData + 0x34) >>> 0) >>> 0
      if (pArenaUnit === 0) {
        const pFreshArena = m.alloc(0x10) >>> 0
        m.fill(pFreshArena, 0x10, 0)
        m.setU32((pPlrData + 0x34) >>> 0, pFreshArena)
      } else if (!isAddrLoaded(pArenaUnit)) {
        m.fill(pArenaUnit, 0x10, 0)
      }
      const pPets = m.u32((pPlrData + 0x44) >>> 0) >>> 0
      if (pPets !== 0) {
        if (!isAddrLoaded(pPets)) {
          m.setU32((pPlrData + 0x44) >>> 0, 0)
        } else if (!isAddrLoaded(m.u32(pPets) >>> 0)) {
          m.setU32(pPets, 0)
        }
      }
    }
    const pSkills = m.u32((pPlr + 0xa8) >>> 0) >>> 0
    if (pSkills === 0) continue
    if (!isAddrLoaded(m.u32((pSkills + 0x0c) >>> 0) >>> 0)) {
      m.setU32((pSkills + 0x0c) >>> 0, 0)
    }
    const pFirstSkill = m.u32((pSkills + 0x04) >>> 0) >>> 0
    if (pFirstSkill !== 0) {
      const pTables = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
      const pSkillsTxtBase = pTables !== 0 ? (m.u32((pTables + 0xb98) >>> 0) >>> 0) : 0
      const nSkillsCount = pTables !== 0 ? (m.u32((pTables + 0xba0) >>> 0) | 0) : 0
      const oldTxt = m.u32(pFirstSkill) >>> 0
      if (oldTxt !== 0 && pSkillsTxtBase !== 0 && isAddrLoaded(oldTxt)) {
        const wSkillId = (m.u16(oldTxt) << 16) >> 16
        if (wSkillId >= 0 && wSkillId < nSkillsCount) {
          m.setU32(pFirstSkill, (pSkillsTxtBase + Math.imul(wSkillId, 0x23c)) >>> 0)
        }
      }
    }
    if (pFirstSkill !== 0 && !isAddrLoaded(m.u32((pFirstSkill + 0x04) >>> 0) >>> 0)) {
      m.setU32((pFirstSkill + 0x04) >>> 0, 0)
      if (saveBytes !== undefined && saveBytes.length >= 0x300) {
        const classId = m.get(pPlr, D2UnitStrc.dwClassId) >>> 0
        const CLASS_SKILL_BASE = [6, 36, 66, 96, 126, 221, 251]
        const baseSkillId = classId < CLASS_SKILL_BASE.length ? CLASS_SKILL_BASE[classId]! : 0
        let ifOff = -1
        for (let i = saveBytes.length - 32; i >= 0x200; i--) {
          if (saveBytes[i] === 0x69 && saveBytes[i + 1] === 0x66) {
            ifOff = i + 2
            break
          }
        }
        if (ifOff >= 0 && ifOff + 30 <= saveBytes.length) {
          for (let s = 0; s < 30; s++) {
            const pts = saveBytes[ifOff + s]!
            if (pts > 0) {
              SKILLS_SetSkillLevelOnUnit113c(m, pPlr, baseSkillId + s, pts, 1, 0, 0)
            }
          }
        }
        const saveDv = new DataView(saveBytes.buffer, saveBytes.byteOffset, saveBytes.byteLength)
        const rightSkillId = saveDv.getUint32(0x7c, true) | 0
        if (rightSkillId >= 0) {
          SKILLS_SetRightSkill113c(m, pPlr, rightSkillId, 0xffffffff)
        }
      }
      const pStatList = m.u32((pPlr + 0x5c) >>> 0) >>> 0
      if (pStatList !== 0 && isAddrLoaded((pStatList + 0x48) >>> 0)) {
        const pFullArr = m.u32((pStatList + 0x48) >>> 0) >>> 0
        const nFullCnt = m.u16((pStatList + 0x4c) >>> 0)
        if (pFullArr !== 0 && isAddrLoaded(pFullArr)) {
          for (let i = 0; i < nFullCnt; i++) {
            const param = m.u16((pFullArr + i * 8) >>> 0)
            const statId = m.u16((pFullArr + i * 8 + 2) >>> 0)
            const val = m.u32((pFullArr + i * 8 + 4) >>> 0) | 0
            if (
              (statId === 107 || statId === 97) &&
              val > 0 &&
              param > 0 &&
              SKILLS_GetSkillById113c(m, pPlr, param, 0xffffffff) === 0
            ) {
              SKILLS_SetSkillLevelOnUnit113c(m, pPlr, param, 0, 0, 0, 0)
            }
          }
        }
      }
    }
  }
  SLICE_WORLD_BY_MEM.set(m, world)
  registerKernelMonsterAiBridge113c(m, {
    startMode: (pUnit, mode, pTargetUnit, targetX, targetY, pathTypeArg, bClearUsedSkill, modeChangeExtra) =>
      startMonsterModeFromBridge113c(
        world,
        pUnit,
        mode,
        pTargetUnit,
        targetX,
        targetY,
        pathTypeArg,
        bClearUsedSkill,
        modeChangeExtra,
      )
        ? 1
        : 0,
    stall: (pUnit, nDelay) => {
      preserveMonsterSameRoomCoordNode113c(
        m,
        pUnit,
        () => {
          AI_Stall113c(world, pUnit, nDelay)
        },
        world.hasFullDrlg === true,
      )
    },
    idleWander: (pUnit, range) =>
      AI_IdleWander113c(world, pUnit, inPreThinkAiDriverDepth113c > 0 && range === 8 ? 4 : range)
        ? 1
        : 0,
    tryRunTownNpcThink: (pMonster, pfnThink) => {
      if (k4ReplayBridge === null) return false
      const savedPreThink = inPreThinkAiDriverDepth113c
      inPreThinkAiDriverDepth113c = 0
      try {
        return k4ReplayBridge.tryRunTownNpcThink(m, pGame, pMonster, pfnThink)
      } finally {
        inPreThinkAiDriverDepth113c = savedPreThink
      }
    },
    getEquippedWeapon: (pUnit) => PLAYER_GetEquippedWeapon113c(m, pUnit),
    scheduleModeAnimEventsFromMem: (pg, pUnit, evStep, evEnd) =>
      SUNIT_ScheduleModeAnimEvents113c(m, pg, pUnit, evStep, evEnd),
  })
  syncActRoomsAndUnitsIntoWorld113c(world)
  for (const pUnit of unitsByKey.values()) {
    const uType = m.get(pUnit, D2UnitStrc.dwUnitType)
    if (uType !== UNIT_PLAYER && uType !== UNIT_MONSTER) continue
    if (pGame !== 0) {
      m.set(pUnit, D2UnitStrc.pGame, pGame)
    }
    const pStatListEx = m.u32((pUnit + 0x5c) >>> 0) >>> 0
    if (pStatListEx !== 0 && (m.u32((pStatListEx + 0x10) >>> 0) & 0x80000000) !== 0) {
      const rawFpStatChanged = m.u32((pStatListEx + 0x5c) >>> 0) >>> 0
      if (rawFpStatChanged !== 0 && (rawFpStatChanged & 0xffff) === 0x9470) {
        m.setU32((pStatListEx + 0x5c) >>> 0, 0x6fcf9470)
        m.setU32((pStatListEx + 0x60) >>> 0, pGame >>> 0)
      }
    }
    const rawEvHead = m.u32((pUnit + 0x90) >>> 0) >>> 0
    if (rawEvHead !== 0 && rawEvHead < 0x40000000) {
      m.setU32((pUnit + 0x90) >>> 0, 0)
    }
    if (
      uType === UNIT_PLAYER &&
      pStatListEx !== 0 &&
      (m.u32((pStatListEx + 0x10) >>> 0) & 0x80000000) !== 0 &&
      hasHydratedItemTables113c(m)
    ) {
      const pInventory = m.u32((pUnit + 0x60) >>> 0) >>> 0
      if (pInventory !== 0) {
        const prePlr = preHydratePlrStateByPtr.get(pUnit)
        const savedHp = STATLIST_GetUnitBaseStat113c(m, pUnit, 6, 0)
        const savedMana = STATLIST_GetUnitBaseStat113c(m, pUnit, 8, 0)
        const savedStam = STATLIST_GetUnitBaseStat113c(m, pUnit, 10, 0)
        const savedFlags = prePlr !== undefined ? prePlr.flags : (m.u32((pUnit + 0xc4) >>> 0) >>> 0)
        const savedFlags2 = prePlr !== undefined ? prePlr.flags2 : (m.u32((pUnit + 0xc8) >>> 0) >>> 0)
        const savedAnim40 = m.u32((pUnit + 0x40) >>> 0) >>> 0
        const savedAnim44 = m.u32((pUnit + 0x44) >>> 0) >>> 0
        const savedAnim48 = m.u32((pUnit + 0x48) >>> 0) >>> 0
        const savedAnim4C = m.u32((pUnit + 0x4c) >>> 0) >>> 0
        const savedAnim50 = m.u32((pUnit + 0x50) >>> 0) >>> 0
        const savedUpdateNext =
          prePlr !== undefined ? prePlr.updateNext : (m.u32((pUnit + 0xe0) >>> 0) >>> 0)
        const savedModStatCount = m.u16((pStatListEx + 0x54) >>> 0)
        const pStateFlags = isAddrLoaded((pStatListEx + 0x58) >>> 0)
          ? (m.u32((pStatListEx + 0x58) >>> 0) >>> 0)
          : 0
        const hasGfxDirtyWords =
          pStateFlags !== 0 && isAddrLoaded((pStateFlags + 44) >>> 0)
        const savedGfxWord6 =
          prePlr !== undefined
            ? prePlr.gfx6
            : hasGfxDirtyWords
              ? (m.u32((pStateFlags + 24) >>> 0) >>> 0)
              : 0
        const savedGfxWord7 =
          prePlr !== undefined
            ? prePlr.gfx7
            : hasGfxDirtyWords
              ? (m.u32((pStateFlags + 28) >>> 0) >>> 0)
              : 0
        const savedGfxWord8 =
          prePlr !== undefined
            ? prePlr.gfx8
            : hasGfxDirtyWords
              ? (m.u32((pStateFlags + 32) >>> 0) >>> 0)
              : 0
        const savedGfxWord9 =
          prePlr !== undefined
            ? prePlr.gfx9
            : hasGfxDirtyWords
              ? (m.u32((pStateFlags + 36) >>> 0) >>> 0)
              : 0
        const savedGfxWord10 =
          prePlr !== undefined
            ? prePlr.gfx10
            : hasGfxDirtyWords
              ? (m.u32((pStateFlags + 40) >>> 0) >>> 0)
              : 0
        const savedGfxWord11 =
          prePlr !== undefined
            ? prePlr.gfx11
            : hasGfxDirtyWords
              ? (m.u32((pStateFlags + 44) >>> 0) >>> 0)
              : 0
        const savedWeaponId = m.u32((pInventory + 0x1c) >>> 0) >>> 0
        const pUnitRoom = UNITS_GetRoom113c(m, pUnit)
        const savedRoomUpdateHead =
          prePlr !== undefined
            ? prePlr.roomUpdateHead
            : pUnitRoom !== 0
              ? (m.u32((pUnitRoom + 0x1c) >>> 0) >>> 0)
              : 0
        let pScrollNode = INVENTORY_GetFirstItem113c(m, pInventory)
        while (pScrollNode !== 0) {
          const pScrollItem = INVENTORY_UnitIsItem113c(m, pScrollNode)
          if (pScrollItem !== 0) {
            const itemMode = m.u32((pScrollItem + 0x10) >>> 0) >>> 0
            if (itemMode === 0 || itemMode === 2) {
              const scrollSkillId = ITEMS_GetScrollOrTomeSkillId113c(m, pScrollItem) | 0
              if (scrollSkillId >= 0) {
                let pScrollSk = SKILLS_GetSkillById113c(m, pUnit, scrollSkillId, -1) >>> 0
                if (pScrollSk === 0) {
                  pScrollSk = SKILLS_AddSkillToUnit113c(m, pUnit, scrollSkillId) >>> 0
                }
                const isActiveScrollSlot =
                  (itemMode === 0 && (ITEMS_GetInvPage113c(m, pScrollItem) & 0xff) === 0) ||
                  itemMode === 2
                if (pScrollSk !== 0 && isActiveScrollSlot) {
                  let qty = STATLIST_GetUnitStat113c(m, pScrollItem, 0x46, 0) | 0
                  if (qty === 0 && ITEMS_CheckItemTypeIdMemPort113c(m, pScrollItem, 0x12) === 0) {
                    qty = 1
                  }
                  if (qty > 0) {
                    const prevCharges = SKILLS_GetCharges113c(m, pScrollSk) | 0
                    SKILLS_SetCharges113c(m, pScrollSk, (prevCharges + qty) | 0)
                  }
                }
              }
            }
          }
          pScrollNode = INVENTORY_GetNextItem113c(m, pScrollNode)
        }
        if (saveBytes !== undefined && saveBytes.length >= 0x300) {
          const saveDv = new DataView(saveBytes.buffer, saveBytes.byteOffset, saveBytes.byteLength)
          const rightSkillId = saveDv.getUint32(0x7c, true) | 0
          if (rightSkillId >= 217 && rightSkillId <= 220) {
            SKILLS_SetRightSkill113c(m, pUnit, rightSkillId, 0xffffffff)
          }
        }
        // Sanitize undumped D2StatListEx sublist chains (+0x3c pMyLastList, +0x40 pMyStats, and
        // each node's +0x2c pPrevLink) on the snapshot-hydrated unit and all its inventory items.
        // d2oracle snapshots dump +0x3c childstatlists but omit inactive +0x40 sublists (e.g.
        // 0x2040 inactive Set-item bonus sublists), leaving stale native pointers. When a q=5 Set
        // item's +0x40 pointer was non-zero and unloaded, rebuild its inactive 0x2040 partial-set
        // bonus sublists (states 0xA5..0xA9) from SetItems.txt aprop1a..5b (+0x118), matching
        // D2Common:0x6FD960B0 without disturbing the item's live RNG seed.
        const sanitizeStatListExChains = (pListEx: number): boolean => {
          if (pListEx === 0 || !isAddrLoaded((pListEx + 0x43) >>> 0)) return false
          if ((m.u32((pListEx + 0x10) >>> 0) & 0x80000000) === 0) return false
          let truncatedSetList = false
          for (const headOff of [0x3c, 0x40]) {
            let linkAddr = (pListEx + headOff) >>> 0
            let cur = m.u32(linkAddr) >>> 0
            const visited = new Set<number>()
            while (cur !== 0) {
              if (visited.has(cur) || !isAddrLoaded((cur + 0x3b) >>> 0)) {
                m.setU32(linkAddr, 0)
                if (headOff === 0x40) truncatedSetList = true
                break
              }
              visited.add(cur)
              linkAddr = (cur + 0x2c) >>> 0
              cur = m.u32(linkAddr) >>> 0
            }
          }
          return truncatedSetList
        }
        const SET_PARTIAL_STATES = [0xa5, 0xa6, 0xa7, 0xa8, 0xa9] as const
        sanitizeStatListExChains(pStatListEx)
        for (
          let pSanNode = INVENTORY_GetFirstItem113c(m, pInventory);
          pSanNode !== 0;
          pSanNode = INVENTORY_GetNextItem113c(m, pSanNode)
        ) {
          const pSanItem = INVENTORY_UnitIsItem113c(m, pSanNode)
          if (pSanItem !== 0 && isAddrLoaded((pSanItem + 0x5f) >>> 0)) {
            const pItemEx = m.u32((pSanItem + 0x5c) >>> 0) >>> 0
            const hadUndumpedSetList = sanitizeStatListExChains(pItemEx)
            if (hadUndumpedSetList && isAddrLoaded((pSanItem + 0x27) >>> 0)) {
              const pItemData = m.u32((pSanItem + 0x14) >>> 0) >>> 0
              if (
                pItemData !== 0 &&
                isAddrLoaded((pItemData + 0x33) >>> 0) &&
                m.u32(pItemData) === 5 &&
                (ITEMS_GetItemFormat113c(m, pSanItem) & 0xffff) !== 0
              ) {
                const pSetItem = ITEMS_GetSetItemsTxtRecordFromItem113c(m, pSanItem) >>> 0
                if (pSetItem !== 0 && m.u8((pSetItem + 0x87) >>> 0) !== 0) {
                  const existingStates = new Set<number>()
                  for (const headOff of [0x3c, 0x40]) {
                    let c = m.u32((pItemEx + headOff) >>> 0) >>> 0
                    let guard = 0
                    while (c !== 0 && guard++ < 16) {
                      existingStates.add(m.u32((c + 0x14) >>> 0) >>> 0)
                      c = m.u32((c + 0x2c) >>> 0) >>> 0
                    }
                  }
                  const savedSeedLo = m.u32((pSanItem + 0x20) >>> 0)
                  const savedSeedHi = m.u32((pSanItem + 0x24) >>> 0)
                  for (let i = 0; i < 10; i++) {
                    const pProp = (pSetItem + 0x118 + i * 0x10) >>> 0
                    if ((m.u32(pProp) | 0) < 0) continue
                    const nStateId = SET_PARTIAL_STATES[i >> 1]!
                    if (existingStates.has(nStateId)) continue
                    ITEMMODS_ApplyItemProperty113c(
                      m,
                      pSanItem,
                      0x2040,
                      nStateId,
                      pProp,
                      4,
                      0,
                      0,
                      0,
                      0,
                      0,
                      0,
                    )
                  }
                  m.setU32((pSanItem + 0x20) >>> 0, savedSeedLo)
                  m.setU32((pSanItem + 0x24) >>> 0, savedSeedHi)
                }
              }
            }
          }
        }

        const savedSp = replayStackPtr113c
        replayStackPtr113c = (savedSp + 0x20) >>> 0
        const pPreSnap = savedSp
        try {
          D2GAME_ITEMS_SnapshotUnitStatsAndSkills113c(m, pUnit, pPreSnap)

          for (let bodyLoc = 1; bodyLoc < 11; bodyLoc += 1) {
            const pItem = INVENTORY_GetItemFromBodyLocMemPort113c(m, pInventory, bodyLoc)
            if (pItem !== 0) {
              INVENTORY_UpdateWeaponGuidOnRemoval113c(m, pInventory, pItem)
              ITEMS_DeactivateEquippedItemStats113c(m, pUnit, pItem, pGame, 1, 0)
            }
          }
          let pItemNode = INVENTORY_GetFirstItem113c(m, pInventory)
          while (pItemNode !== 0) {
            const pItem = INVENTORY_UnitIsItem113c(m, pItemNode)
            if (
              pItem !== 0 &&
              INVENTORY_GetItemNodePositionOther113c(m, pItemNode) === 1 &&
              ITEMS_CanUseCharmInInventory113c(m, pItem, pUnit) !== 0
            ) {
              STATLIST_UnlinkUnitStatList113c(m, pUnit, pItem)
            }
            pItemNode = INVENTORY_GetNextItem113c(m, pItemNode)
          }

          D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats113c(m, pGame, pUnit, 0)
          D2GAME_ITEMS_RestoreUnitSkillsFromSnapshot113c(m, pUnit, pPreSnap)
        } finally {
          replayStackPtr113c = savedSp
        }

        if (savedHp !== 0) {
          STATLIST_SetUnitStat113c(m, pUnit, 6, 0, 0)
        }
        STATLIST_SetUnitStat113c(m, pUnit, 6, savedHp, 0)
        STATLIST_SetUnitStat113c(m, pUnit, 8, savedMana, 0)
        STATLIST_SetUnitStat113c(m, pUnit, 10, savedStam, 0)
        m.setU32((pInventory + 0x1c) >>> 0, savedWeaponId)
        m.setU32((pUnit + 0x40) >>> 0, savedAnim40)
        m.setU32((pUnit + 0x44) >>> 0, savedAnim44)
        m.setU32((pUnit + 0x48) >>> 0, savedAnim48)
        m.setU32((pUnit + 0x4c) >>> 0, savedAnim4C)
        m.setU32((pUnit + 0x50) >>> 0, savedAnim50)
        m.setU32((pUnit + 0xc4) >>> 0, savedFlags)
        m.setU32((pUnit + 0xc8) >>> 0, savedFlags2)
        m.setU32((pUnit + 0xe0) >>> 0, savedUpdateNext)
        m.setU16((pStatListEx + 0x54) >>> 0, savedModStatCount)
        const curStateFlags = isAddrLoaded((pStatListEx + 0x58) >>> 0)
          ? (m.u32((pStatListEx + 0x58) >>> 0) >>> 0)
          : 0
        if (curStateFlags !== 0 && isAddrLoaded((curStateFlags + 44) >>> 0)) {
          m.setU32((curStateFlags + 24) >>> 0, savedGfxWord6)
          m.setU32((curStateFlags + 28) >>> 0, savedGfxWord7)
          m.setU32((curStateFlags + 32) >>> 0, savedGfxWord8)
          m.setU32((curStateFlags + 36) >>> 0, savedGfxWord9)
          m.setU32((curStateFlags + 40) >>> 0, savedGfxWord10)
          m.setU32((curStateFlags + 44) >>> 0, savedGfxWord11)
        }
        if (pUnitRoom !== 0) {
          m.setU32((pUnitRoom + 0x1c) >>> 0, savedRoomUpdateHead)
        }
        const pPlrDataPostEquip = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
        if (pPlrDataPostEquip !== 0 && isAddrLoaded((pPlrDataPostEquip + 0x9c) >>> 0)) {
          const pClPostEquip = m.u32((pPlrDataPostEquip + 0x9c) >>> 0) >>> 0
          if (pClPostEquip !== 0 && isAddrLoaded((pClPostEquip + 0x1c0) >>> 0)) {
            m.setU32((pClPostEquip + 0x1b8) >>> 0, 0)
            m.setU32((pClPostEquip + 0x1bc) >>> 0, 0)
            m.setU32((pClPostEquip + 0x1c0) >>> 0, 0)
          }
        }
      }
    }
    if (
      rawEvHead !== 0 &&
      rawEvHead < 0x40000000 &&
      pStatListEx !== 0 &&
      (m.u32((pStatListEx + 0x10) >>> 0) & 0x80000000) !== 0
    ) {
      const pFullStat = m.u32((pStatListEx + 0x48) >>> 0) >>> 0
      const wFullCount = m.u16((pStatListEx + 0x4c) >>> 0)
      const pTables = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
      const pIscBase = pTables !== 0 ? (m.u32((pTables + 0xbcc) >>> 0) >>> 0) : 0
      const nIscCount = pTables !== 0 ? (m.u32((pTables + 0xbd4) >>> 0) | 0) : 0
      if (pFullStat !== 0 && pIscBase !== 0) {
        for (let i = 0; i < wFullCount; i += 1) {
          const pEntry = (pFullStat + i * 8) >>> 0
          const dwStatAndLayer = m.u32(pEntry) >>> 0
          const statId = (dwStatAndLayer >>> 16) & 0xffff
          const val = m.u32((pEntry + 4) >>> 0) | 0
          if (val !== 0 && statId >= 0 && statId < nIscCount) {
            const pIsc = (pIscBase + Math.imul(statId, 0x144)) >>> 0
            const ev1 = (m.u16((pIsc + 0x48) >>> 0) << 16) >> 16
            if (
              ev1 > 0 &&
              SUNIT_FindItemEventNode113c(m, pUnit, 2, dwStatAndLayer, dwStatAndLayer) === 0
            ) {
              D2GAME_ITEMSTAT_OnStatChangedCallback113c(
                m,
                pGame,
                pUnit,
                0,
                dwStatAndLayer,
                0,
                val,
              )
            }
          }
        }
      }
    }
  }
  attachSliceWorldCallbacks113c(world)
  ensureK3SkillsSrvStRegistered113c()
  hydrateMercHireableSnapshotStateK3_113c(world, saveBytes)
  for (const pPlr of playerById.values()) {
    const pPlrData = m.u32((pPlr + 0x14) >>> 0) >>> 0
    if (pPlrData === 0 || !isAddrLoaded(pPlrData)) continue
    const pPets = m.u32((pPlrData + 0x44) >>> 0) >>> 0
    if (pPets !== 0 && isAddrLoaded(pPets)) {
      const pSlots = m.u32(pPets) >>> 0
      if (pSlots !== 0 && isAddrLoaded((pSlots + 0x54) >>> 0)) {
        let pMercPetNode = m.u32((pSlots + 0x54) >>> 0) >>> 0
        while (pMercPetNode !== 0 && isAddrLoaded(pMercPetNode)) {
          const mercGuid = m.u32((pMercPetNode + 0x04) >>> 0) >>> 0
          const pMercMon = monsterById.get(mercGuid)
          if (
            pMercMon !== undefined &&
            pMercMon !== 0 &&
            (m.u32((pMercMon + 0x10) >>> 0) === 12 || (m.u32((pMercMon + 0xc4) >>> 0) & 0x10000) !== 0)
          ) {
            m.setU32(pMercPetNode, (m.u32(pMercPetNode) | 1) >>> 0)
            const rawMercMsgPtr = m.u32((pMercMon + 0xec) >>> 0) >>> 0
            if (
              rawMercMsgPtr !== 0 &&
              !isAddrLoaded(rawMercMsgPtr) &&
              UNITS_GetRoom113c(m, pMercMon) === 0
            ) {
              m.setU32((pMercMon + 0xec) >>> 0, 0)
              UNITMSG_QueuePacket9EMercStat_6FC9A3A0_113c(
                m,
                pMercMon,
                0x0d,
                STATLIST_GetUnitStat113c(m, pMercMon, 0x0d, 0),
              )
            }
          }
          pMercPetNode = m.u32((pMercPetNode + 0x14) >>> 0) >>> 0
        }
      }
    }
    const pDataTblPets = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const petTypesCnt = pDataTblPets !== 0 ? (m.u32((pDataTblPets + 0xbf0) >>> 0) >>> 0) : 0
    if (pDataTblPets !== 0 && petTypesCnt > 0) {
      const tblBytes = (petTypesCnt * 0xe0) >>> 0
      for (const tblOff of [0xbe8, 0xbec]) {
        const petTypesBase = m.u32((pDataTblPets + tblOff) >>> 0) >>> 0
        if (petTypesBase === 0) {
          const pFreshPetTbl = m.alloc(tblBytes) >>> 0
          m.fill(pFreshPetTbl, tblBytes, 0)
          m.setU32((pDataTblPets + tblOff) >>> 0, pFreshPetTbl)
        } else {
          for (let rec = 0; rec < petTypesCnt; rec++) {
            const flagAddr = (petTypesBase + rec * 0xe0 + 0x04) >>> 0
            if (!isAddrLoaded(flagAddr)) {
              m.setU8(flagAddr, 0)
            }
          }
        }
      }
    }
    const petBucketBytes = Math.max(0x200, ((petTypesCnt + 2) * 0x0c) >>> 0)
    if (pPets === 0 || !isAddrLoaded(pPets)) {
      const pFreshPets = m.alloc(0x10) >>> 0
      const pFreshBuckets = m.alloc(petBucketBytes) >>> 0
      m.fill(pFreshPets, 0x10, 0)
      m.fill(pFreshBuckets, petBucketBytes, 0)
      m.setU32(pFreshPets, pFreshBuckets)
      m.setU32((pPlrData + 0x44) >>> 0, pFreshPets)
    } else {
      const pBuckets = m.u32(pPets) >>> 0
      if (pBuckets === 0) {
        const pFreshBuckets = m.alloc(petBucketBytes) >>> 0
        m.fill(pFreshBuckets, petBucketBytes, 0)
        m.setU32(pPets, pFreshBuckets)
      } else {
        for (let off = 0; off < petBucketBytes; off += 4) {
          const slotAddr = (pBuckets + off) >>> 0
          if (!isAddrLoaded(slotAddr)) {
            m.setU32(slotAddr, 0)
          }
        }
      }
    }
    const pClBoot = m.u32((pPlrData + 0x9c) >>> 0) >>> 0
    if (pClBoot !== 0 && isAddrLoaded(pClBoot) && pGame !== 0) {
      const savedQHead = m.u32((pClBoot + 0x1b8) >>> 0) >>> 0
      const savedQTail = m.u32((pClBoot + 0x1bc) >>> 0) >>> 0
      const savedQFree = m.u32((pClBoot + 0x1c0) >>> 0) >>> 0
      const savedClState = m.u32((pClBoot + 0x04) >>> 0) >>> 0
      const savedArena1d24 = m.u32((pGame + 0x1d24) >>> 0) >>> 0
      const savedBootSp = replayStackPtr113c
      replayStackPtr113c = (savedBootSp + 0x20) >>> 0
      const pOutSlotIdx = savedBootSp
      const silentJoinCallees: BootInitGapBCallees113c = {
        sendPacketToClient: () => {},
      }
      try {
        if (savedArena1d24 === 0 || !isAddrLoaded(savedArena1d24)) {
          const pTmpArena = m.alloc(0x10) >>> 0
          const pTmpArenaTbl = m.alloc(0x40 * 0x44) >>> 0
          m.fill(pTmpArena, 0x10, 0)
          m.fill(pTmpArenaTbl, 0x40 * 0x44, 0)
          m.setU32((pTmpArena + 4) >>> 0, pTmpArenaTbl)
          m.setU32((pGame + 0x1d24) >>> 0, pTmpArena)
        } else {
          const pExistingTbl = m.u32((savedArena1d24 + 4) >>> 0) >>> 0
          if (pExistingTbl === 0 || !isAddrLoaded(pExistingTbl)) {
            const pTmpArenaTbl = m.alloc(0x40 * 0x44) >>> 0
            m.fill(pTmpArenaTbl, 0x40 * 0x44, 0)
            m.setU32((savedArena1d24 + 4) >>> 0, pTmpArenaTbl)
          }
        }
        const pDataTblBoot = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
        D2GAME_SUNIT_GetGameFromUnit113c(m, pPlr)
        D2GAME_SUNIT_IterateAllLivingPlayers113c(m, pGame, () => {}, 0)
        CLIENTS_ForEachInGameClient113c(m, pGame, 1, 0, () => {})
        GAME_SyncNewClientWithExistingPlayers113c(m, pGame, pClBoot, {
          getClientPartyId: (mem, u) => D2GAME_PARTY_GetPartyIdForUnit113c(mem, u, pGame),
        })
        D2GAME_PARTY_GetPartyIdForUnit113c(m, pPlr, pGame)
        D2GAME_PACKET_Send0x5BPlayerInGame113c(
          m,
          pPlr,
          pClBoot,
          pClBoot,
          pDataTblBoot,
          silentJoinCallees,
        )
        D2GAME_SUMMON_BroadcastPlayerPetsToClient113c(
          m,
          pPlr,
          pClBoot,
          D2COMMON_SGPT_DATATABLES_VA_113C,
          silentJoinCallees,
        )
        D2GAME_ARENA_FindPlayerSlotByUnit113c(m, pOutSlotIdx, pGame, pPlr)
        D2GAME_ARENA_SyncClientKillCountsOnJoin113c(m, pGame, pClBoot, silentJoinCallees)
        D2GAME_PARTY_SyncAllPlayerRelationsOnJoin113c(
          m,
          pGame,
          pPlr,
          pPlr,
          silentJoinCallees,
        )
        D2GAME_PLRMODES_BroadcastPlayerJoinNotification113c(m, pClBoot, pGame)
        D2GAME_PLRMODES_DispatchModeSyncToClient113c(
          m,
          pPlr,
          pGame,
          pClBoot,
          silentJoinCallees,
        )
        const bootPlrLvl = STATLIST_GetUnitStat113c(m, pPlr, 12, 0) | 0
        D2GAME_PLRMODES_SendStatToClientOrParty113c(
          m,
          pPlr,
          12,
          pPlr,
          bootPlrLvl,
          silentJoinCallees,
        )
        UNIT_SendGfxStatesBitstreamToClient113c(m, pPlr, pClBoot)
        D2GAME_ITEMSTAT_OnStatChangedCallback113c(
          m,
          pGame,
          pPlr,
          0,
          12 << 16,
          bootPlrLvl,
          bootPlrLvl,
          D2GAME_IAT_SGPT_DATATABLES_VA_113C,
          silentJoinCallees,
        )
      } finally {
        replayStackPtr113c = savedBootSp
        m.setU32((pGame + 0x1d24) >>> 0, savedArena1d24)
        m.setU32((pClBoot + 0x04) >>> 0, savedClState)
        m.setU32((pClBoot + 0x1b8) >>> 0, savedQHead)
        m.setU32((pClBoot + 0x1bc) >>> 0, savedQTail)
        m.setU32((pClBoot + 0x1c0) >>> 0, savedQFree)
      }
      let didBootMercCheck = false
      let didBootObjSync = false
      for (const pOtherUnit of unitsByKey.values()) {
        const oType = m.get(pOtherUnit, D2UnitStrc.dwUnitType)
        if (!didBootMercCheck && oType === UNIT_MONSTER) {
          D2GAME_MONSTER_ApplyMercStatsOnOwner113c(
            m,
            pOtherUnit,
            0,
            D2COMMON_SGPT_DATATABLES_VA_113C,
            silentJoinCallees,
          )
          didBootMercCheck = true
        } else if (!didBootObjSync && oType === 2) {
          const pObjRoom = UNITS_GetRoom113c(m, pOtherUnit)
          if (pObjRoom !== 0) {
            const savedObjMode = m.u32((pOtherUnit + 0x10) >>> 0) >>> 0
            const savedObjFlags = m.u32((pOtherUnit + 0xc4) >>> 0) >>> 0
            const savedObjFlags2 = m.u32((pOtherUnit + 0xc8) >>> 0) >>> 0
            const savedObjUpdNext = m.u32((pOtherUnit + 0xe0) >>> 0) >>> 0
            const savedObjRoomUpd = m.u32((pObjRoom + 0x1c) >>> 0) >>> 0
            const pObjActFlag = m.get(pObjRoom, D2ActiveRoomStrc.pActUpdateFlag) >>> 0
            const savedObjActFlag = pObjActFlag !== 0 ? (m.u32(pObjActFlag) >>> 0) : 0
            OBJECT_CheckRespawnOrPortalInRoom113c(m, pOtherUnit, pObjRoom)
            QUEST_Act1TownPortalUpdateState113c(m, pOtherUnit, pGame)
            OBJECT_SetAnimMode2Wrapper113c(m, pGame, pOtherUnit)
            m.setU32((pOtherUnit + 0x10) >>> 0, savedObjMode)
            m.setU32((pOtherUnit + 0xc4) >>> 0, savedObjFlags)
            m.setU32((pOtherUnit + 0xc8) >>> 0, savedObjFlags2)
            m.setU32((pOtherUnit + 0xe0) >>> 0, savedObjUpdNext)
            m.setU32((pObjRoom + 0x1c) >>> 0, savedObjRoomUpd)
            if (pObjActFlag !== 0) {
              m.setU32(pObjActFlag, savedObjActFlag)
            }
            didBootObjSync = true
          }
        }
        if (didBootMercCheck && didBootObjSync) break
      }
      {
        const pScratchGame = m.alloc(D2GameStrc_SIZE) >>> 0
        m.set(pScratchGame, D2GameStrc.dwGameFrame, m.get(pGame, D2GameStrc.dwGameFrame))
        m.setU8((pScratchGame + 0x6a) >>> 0, m.u8((pGame + 0x6a) >>> 0))
        m.setU8((pScratchGame + 0x6d) >>> 0, m.u8((pGame + 0x6d) >>> 0))
        m.setU32((pScratchGame + 0x70) >>> 0, m.u32((pGame + 0x70) >>> 0))
        m.setU32((pScratchGame + 0x74) >>> 0, m.u32((pGame + 0x74) >>> 0))
        m.setU16((pScratchGame + 0x78) >>> 0, m.u16((pGame + 0x78) >>> 0))
        m.setU32((pScratchGame + 0xd0) >>> 0, 1)
        m.setU32((pScratchGame + 0xd4) >>> 0, 0x29a)
        m.setU32((pScratchGame + 0x1d20) >>> 0, 1)
        EVENT_InitTimerQueue113c(m, pScratchGame)
        const pScratchMonReg = m.alloc(0x310) >>> 0
        m.setU32((pScratchGame + 0xf0 + 1 * 4) >>> 0, pScratchMonReg)
        const pScratchAct = m.alloc(0x80) >>> 0
        m.setU32((pScratchGame + 0xbc) >>> 0, pScratchAct)

        const pScratchRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
        const pScratchRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
        const pScratchLevel = m.alloc(D2DrlgLevelStrc_SIZE) >>> 0
        const pScratchLogicalInfo = m.alloc(0x20) >>> 0
        m.setU8(pScratchLogicalInfo, 0x01)
        const pScratchColl = m.alloc(D2RoomCollisionGridStrc_SIZE) >>> 0
        const pScratchCollMap = m.alloc(40 * 40 * 2) >>> 0
        const ppScratchNear = m.alloc(4) >>> 0
        m.setU32(ppScratchNear, pScratchRoom)
        m.set(pScratchRoom, D2ActiveRoomStrc.ppRoomsNear, ppScratchNear)
        m.set(pScratchRoom, D2ActiveRoomStrc.nRoomsNear, 1)
        m.set(pScratchRoom, D2ActiveRoomStrc.pRoomEx, pScratchRoomEx)
        m.set(pScratchRoom, D2ActiveRoomStrc.pCollisionGrid, pScratchColl)
        m.set(pScratchRoom, D2ActiveRoomStrc.pAct, pScratchAct)
        m.setU32((pScratchRoom + 0x4c) >>> 0, 5000)
        m.setU32((pScratchRoom + 0x50) >>> 0, 5000)
        m.setU32((pScratchRoom + 0x54) >>> 0, 40)
        m.setU32((pScratchRoom + 0x58) >>> 0, 40)
        m.setU32((pScratchRoom + 0x6c) >>> 0, 1)
        m.setU32((pScratchRoom + 0x70) >>> 0, 0x29a)
        m.set(pScratchRoomEx, D2RoomExStrc.pLevel, pScratchLevel)
        m.set(pScratchRoomEx, D2RoomExStrc.pLogicalRoomInfo, pScratchLogicalInfo)
        m.set(pScratchLevel, D2DrlgLevelStrc.nLevelId, 1)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nSubtileX, 5000)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nSubtileY, 5000)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nSubtileWidth, 40)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nSubtileHeight, 40)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nTileX, 1000)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nTileY, 1000)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nTileWidth, 8)
        m.set(pScratchColl, D2RoomCollisionGridStrc.nTileHeight, 8)
        m.set(pScratchColl, D2RoomCollisionGridStrc.pMapStart, pScratchCollMap)

        const pScratchDrlg = m.alloc(0x490) >>> 0
        m.setU32((pScratchAct + 0x48) >>> 0, pScratchDrlg)
        m.setU32((pScratchDrlg + 0x47c) >>> 0, pScratchLevel)
        m.setU32((pScratchLevel + 0x1b4) >>> 0, pScratchDrlg)
        m.setU32((pScratchLevel + 0x10) >>> 0, pScratchRoomEx)
        m.setU8((pScratchRoomEx + 0x44) >>> 0, 2)
        m.setU32((pScratchRoomEx + 0x2c) >>> 0, 1)
        m.setU32((pScratchRoom + 0x34) >>> 0, 1)
        DUNGEON_AreAllAdjacentRoomsActive113c(m, pScratchRoom)
        DUNGEON_UpdateInactiveLevels113c(m, pScratchAct)
        m.setU32((pScratchMonReg + 0x0c) >>> 0, 0xffffffff)
        REGPOP_CanPopulateRoom113c(m, pScratchGame, pScratchRoom)

        const pScratchObjTxt = DATATBLS_GetObjectsTxtRecord113c(m, 0) >>> 0
        if (pScratchObjTxt !== 0) {
          const pScratchObj = m.alloc(0xf4) >>> 0
          const pScratchObjData = m.alloc(0x38) >>> 0
          m.setU32(pScratchObj, 2)
          m.setU32((pScratchObj + 0x04) >>> 0, 0)
          m.setU32((pScratchObj + 0x14) >>> 0, pScratchObjData)
          m.setU32(pScratchObjData, pScratchObjTxt)
          OBJECTS_InitObjectUnit113c(m, pScratchObj, pScratchGame, 1, pScratchRoom, 5020, 5020)
        }

        ROOM_SpawnMonsterPreset113c(
          m,
          pScratchRoom,
          152,
          pScratchGame,
          5020,
          5020,
          1,
          (m2, cid, mode, pg2, pr2, px, py, maxR, wf) =>
            MONSTER_SpawnAtCoords113c(m2, cid, mode, pg2, pr2, px, py, maxR, wf),
        )
      }
    }
  }
  if (hasFullDrlg && k4ReplayBridge !== null) {
    k4ReplayBridge.hydrateQuestAndNpcState(m, pGame, saveBytes)
    syncActRoomsAndUnitsIntoWorld113c(world)
  }
  const clearPtrIfUnloaded = (base: number, off: number): void => {
    if (!isAddrLoaded(base) || !isAddrLoaded((base + off + 3) >>> 0)) return
    const ptr = m.u32((base + off) >>> 0) >>> 0
    if (ptr !== 0 && !isAddrLoaded(ptr)) {
      m.setU32((base + off) >>> 0, 0)
    }
  }
  for (const pUnit of unitsByKey.values()) {
    const uType = m.u32(pUnit) >>> 0
    if (uType === UNIT_PLAYER) continue
    clearPtrIfUnloaded(pUnit, 0x5c)
    clearPtrIfUnloaded(pUnit, 0x60)
    clearPtrIfUnloaded(pUnit, 0x70)
    clearPtrIfUnloaded(pUnit, 0x74)
    clearPtrIfUnloaded(pUnit, 0x7c)
    clearPtrIfUnloaded(pUnit, 0x90)
    clearPtrIfUnloaded(pUnit, 0xa4)
    clearPtrIfUnloaded(pUnit, 0xa8)
    clearPtrIfUnloaded(pUnit, 0xec)
    const pSkillsUnit = m.u32((pUnit + 0xa8) >>> 0) >>> 0
    if (pSkillsUnit !== 0 && isAddrLoaded(pSkillsUnit)) {
      clearPtrIfUnloaded(pSkillsUnit, 0x04)
      clearPtrIfUnloaded(pSkillsUnit, 0x08)
      clearPtrIfUnloaded(pSkillsUnit, 0x0c)
      clearPtrIfUnloaded(pSkillsUnit, 0x10)
    }
    if (uType === UNIT_MONSTER) {
      const pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
      if (pMonData !== 0 && isAddrLoaded(pMonData)) {
        clearPtrIfUnloaded(pMonData, 0x28)
        clearPtrIfUnloaded(pMonData, 0x2c)
        clearPtrIfUnloaded(pMonData, 0x30)
        const pAiGen = m.u32((pMonData + 0x28) >>> 0) >>> 0
        if (pAiGen !== 0 && isAddrLoaded(pAiGen)) {
          clearPtrIfUnloaded(pAiGen, 0x20)
          clearPtrIfUnloaded(pAiGen, 0x24)
          clearPtrIfUnloaded(pAiGen, 0x34)
          clearPtrIfUnloaded(pAiGen, 0x38)
        }
      }
    }
  }
  for (const pPlr of playerById.values()) {
    const pPlrDataEnd = m.get(pPlr, D2UnitStrc.pUnitData) >>> 0
    if (pPlrDataEnd !== 0 && isAddrLoaded((pPlrDataEnd + 0x9c) >>> 0)) {
      const pClEnd = m.u32((pPlrDataEnd + 0x9c) >>> 0) >>> 0
      if (pClEnd !== 0 && isAddrLoaded((pClEnd + 0x1c0) >>> 0)) {
        m.setU32((pClEnd + 0x1b8) >>> 0, 0)
        m.setU32((pClEnd + 0x1bc) >>> 0, 0)
        m.setU32((pClEnd + 0x1c0) >>> 0, 0)
      }
    }
  }
  syncVirtualTickCountK3_113c(m, m.get(pGame, D2GameStrc.dwGameFrame) >>> 0)
  return world
}

export function getOrHydrateSliceWorld113c(
  m: Memory113c,
  pGame: number,
): FallenSliceWorld113c {
  let world = SLICE_WORLD_BY_MEM.get(m)
  if (world === undefined) {
    world = hydrateSnapshotKernelTables113c(m, pGame, 0)
  }
  return world
}

export function syncAndPruneSliceWorld113c(world: FallenSliceWorld113c): void {
  syncActRoomsAndUnitsIntoWorld113c(world)
  pruneRemovedUnitsFromWorld113c(world)
}

export function applyNonHydratedSliceC2SFallbackK0_113c(
  world: FallenSliceWorld113c,
  pPlayer: number,
  packetBytes: Uint8Array,
): boolean {
  const { m, pGame } = world
  if (packetBytes.length === 0) return false
  const op = packetBytes[0]! & 0xff
  const view = new DataView(packetBytes.buffer, packetBytes.byteOffset, packetBytes.byteLength)
  if ((op === 0x01 || op === 0x03) && packetBytes.length >= 5) {
    const reqMode = op === 0x03 ? PLRMODE_RUN : PLRMODE_WALK
    if (PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, reqMode, 0) === 0) return true
    clearPlayerPendingSkillAction113c(m, pPlayer)
    const x = view.getUint16(1, true)
    const y = view.getUint16(3, true)
    startPlayerWalkOrRun113c(world, pPlayer, x, y, 0, op === 0x03)
    return true
  }
  if ((op === 0x02 || op === 0x04) && packetBytes.length >= 9) {
    const reqMode = op === 0x04 ? PLRMODE_RUN : PLRMODE_WALK
    if (PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, reqMode, 0) === 0) return true
    clearPlayerPendingSkillAction113c(m, pPlayer)
    const targetType = view.getUint32(1, true)
    const targetId = view.getUint32(5, true)
    let pTarget = 0
    if (targetType === UNIT_MONSTER) {
      const foundMon = world.monsterById.get(targetId)
      pTarget = foundMon !== undefined ? foundMon : 0
    } else {
      const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
      pTarget = foundAny !== undefined ? foundAny : 0
    }
    if (pTarget !== 0) {
      const tPos = getUnitPosSubtile113c(m, pTarget)
      startPlayerWalkOrRun113c(world, pPlayer, tPos.x, tPos.y, pTarget, op === 0x04)
    }
    return true
  }
  if (op === 0x06 && packetBytes.length >= 9) {
    const targetType = view.getUint32(1, true)
    const targetId = view.getUint32(5, true)
    let pTarget = 0
    if (targetType === UNIT_MONSTER) {
      const foundMon = world.monsterById.get(targetId)
      pTarget = foundMon !== undefined ? foundMon : 0
    } else {
      const foundAny = world.unitsByKey.get(unitKey(targetType, targetId))
      pTarget = foundAny !== undefined ? foundAny : 0
    }
    if (pTarget === 0) return true
    const pLeftSkill = UNITS_GetLeftSkill113c(m, pPlayer)
    const bTargetMoving = UNITS_IsUnitMovingBool113c(m, pTarget)
    if (UNITS_CanUnitMeleeAttackTarget113c(m, pPlayer, pTarget, bTargetMoving) === 0) {
      const canRun = PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, PLRMODE_RUN, 0)
      const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
      if (pPlayerData !== 0) {
        m.setU32((pPlayerData + 0x150) >>> 0, 1)
        m.setU32((pPlayerData + 0x154) >>> 0, 0)
        m.setU32((pPlayerData + 0x158) >>> 0, targetType >>> 0)
        m.setU32((pPlayerData + 0x15c) >>> 0, targetId >>> 0)
      }
      if (canRun === 0) return true
      const tPos = getUnitPosSubtile113c(m, pTarget)
      startPlayerWalkOrRun113c(world, pPlayer, tPos.x, tPos.y, pTarget, true)
      return true
    }
    if (PLAYER_CanStartModeAndSkillK3_113c(m, pPlayer, pGame, PLRMODE_ATTACK1, pLeftSkill) === 0) {
      return true
    }
    clearPlayerPendingSkillAction113c(m, pPlayer)
    startPlayerAttackWithTarget113c(world, pPlayer, pTarget)
    return true
  }
  return false
}

// 0x6FC4E050
export function GAME_UpdateGameFrame113c(m: Memory113c, pGame: number): number {
  let world = SLICE_WORLD_BY_MEM.get(m)
  if (world === undefined) {
    world = hydrateSnapshotKernelTables113c(m, pGame, 0)
  }
  return stepFallenSliceFrame113c(world, [])
}
