/**
 * @file src/server/net/d2gs-kernel-bridge-113c.ts
 * [K5] Direct `ByteStream` <-> `d2kern-113c` (`D2Game.dll` / `D2Net.dll` / `Fog.dll` v1.13c)
 * host bridge (`D2gsKernelBridge113c`).
 *
 * Strictly isomorphic & deterministic:
 * - Lives outside `src/d2kern-113c/`, importing `src/d2kern-113c/**` one-way.
 * - Imports `src/netproto/index.ts` for `ByteStream`, `D2gsC2sFramer`, `D2gsSession`, and `D2gsAdapter`.
 * - Zero DOM globals, zero Node built-ins, zero ambient RNG or wall-clock calls.
 */

import {
  PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c,
  SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c,
} from '../../d2kern-113c/game/k2-w5b9-113c.ts'
import {
  PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c,
  PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c,
  PLAYERSAVE_LoadHireling_6FD0D960_113c,
  PLAYERSAVE_LoadIronGolem_6FD0D880_113c,
  PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c,
  PLAYERSAVE_PLR_INTRO_MAGIC_113C,
  PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C,
  PLAYERSAVE_PlaceLoadedCompanionsInTown_6FC6B624_113c,
} from '../../d2kern-113c/game/playersave-load-113c.ts'
import { ITEMS_ActivateEquippedItemStats113c } from '../../d2kern-113c/game/k2-gap-itemdef-113c.ts'
import {
  ITEMS_FindFreeGroundDropCoords_6FC2E930_113c,
  ITEMS_ScheduleReplenishDurabilityEvent_6FC2EA70_113c,
  ITEMS_ScheduleReplenishQuantityEvent_6FC2EA10_113c,
} from '../../d2kern-113c/game/k2-real-itemdrop-113c.ts'
import {
  SUNIT_IsDeadOrDying113c,
  UNITS_ChangeAnimMode113c,
} from '../../d2kern-113c/game/monster-events.ts'
import {
  COLLISION_CheckMaskWithPattern1_113c,
  COLLISION_FindFreePosition113c,
} from '../../d2kern-113c/common/collision.ts'
import {
  DUNGEON_AddClientToRoom113c,
  DUNGEON_FindFreeSpawnPositionInLevel113c,
  DUNGEON_GetAdjacentRoomsListFromRoom113c,
  DUNGEON_GetLevelIdFromRoom113c,
  DUNGEON_RemoveClientFromRoom113c,
} from '../../d2kern-113c/common/dungeon.ts'
import { hasLoadedU32_113c } from '../../d2kern-113c/common/fog-linker-113c.ts'
import {
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATBLS_CheckMonStats2FlagInline113c,
  DATATBLS_GetMonStats2TxtRecordFromMonStatsIdInline113c,
  DATATBLS_GetMonStatsTxtRecordInline113c,
} from '../../d2kern-113c/common/inline-helpers.ts'
import {
  D2COMMON_ITEMS_CODE_LINK_VA_113C,
  INVENTORY_AllocInventory113c,
  INVENTORY_GetCorpseUnitId113c,
  INVENTORY_GetCursorItem113c,
  INVENTORY_GetFirstCorpse113c,
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetItemCount113c,
  INVENTORY_GetNextCorpse113c,
  INVENTORY_GetNextItem113c,
  INVENTORY_PlaceItemInSocket113c,
  INVENTORY_UnitIsItem113c,
  fogGetLinkIndex113c,
} from '../../d2kern-113c/common/inventory.ts'
import {
  ITEMS_GetBaseCode113c,
  ITEMS_GetBodyLocation113c,
  ITEMS_GetCommandFlags113c,
  ITEMS_GetInvPage113c,
  ITEMS_GetItemDropSound113c,
  ITEMS_GetTransactionCost113c,
  ITEMS_SerializeItemToBuffer113c,
  ITEMS_SetInvPage113c,
  ITEMS_SetOrClearCommandFlags113c,
} from '../../d2kern-113c/common/items.ts'
import { ITEMS_CheckItemTypeIdMemPort113c } from '../../d2kern-113c/common/k0-d2common-memports.ts'
import {
  PLAYER_StoreLeftSkill113c,
  PLAYER_StoreRightSkill113c,
  QUESTRECORD_AllocRecord113c,
  QUESTRECORD_CopyBufferToRecord113c,
  QUESTRECORD_CopyRecordToBuffer113c,
} from '../../d2kern-113c/common/quest-record.ts'
import {
  GDW_WAYPOINT_TABLE_COUNT_VA_113C,
  GW_WAYPOINT_TABLE_BASE_VA_113C,
  WAYPOINT_CopyAndValidateWaypointData113c,
  WAYPOINT_LoadWaypointData113c,
  WAYPOINT_GetWaypointNoFromLevelId113c,
  WAYPOINT_GetWaypointState113c,
} from '../../d2kern-113c/common/waypoint.ts'
import {
  SKILLS_AllocSkillList113c,
  SKILLS_GetFirstSkillFromSkillList113c,
  SKILLS_GetLeftSkillFromSkillList113c,
  SKILLS_GetNextSkill113c,
  SKILLS_GetOwnerItemGuid113c,
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
  SKILLS_GetSkillLevel113c,
  SKILLS_SetLeftSkill113c,
  SKILLS_SetRightSkill113c,
  SKILLS_SetSkillLevelOnUnit113c,
  SKILLS_InitCharStartSkills113c,
} from '../../d2kern-113c/common/skills.ts'
import {
  ITEMMODS_GetOrCreateStatList113c,
  ITEMS_LoadStatsFromBitstream113c,
  STATES_CheckState113c,
  STATES_ToggleState113c,
  STATLIST_CreateEx113c,
  STATLIST_FreeModStats113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
  STATLIST_UpdateUnitByTimeStats113c,
} from '../../d2kern-113c/common/statlist.ts'
import {
  DATATBLS_GetObjectsTxtRecord113c,
  UNITROOM_AddUnitToRoom113c,
  UNITROOM_RefreshUnit113c,
  UNITROOM_RemoveUnitFromRoom113c,
  UNITS_Create113c,
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
  UNITS_SetCollisionMaskAtCoords113c,
  UNITS_UpdateAnimFrame113c,
  UNIT_MONSTER,
  UNIT_PLAYER,
} from '../../d2kern-113c/common/unit.ts'
import { S2C_SendPacket9C_ItemActionWorld113c } from '../../d2kern-113c/game/a1c-post150-f786-f1040-113c.ts'
import {
  CLIENTS_SetPlayerCurrentRoom113c,
  GAME_UpdateActRooms113c,
} from '../../d2kern-113c/game/act-rooms-113c.ts'
import {
  GAME_StepClientJoinStatesAndTimeouts113c,
  GAME_SyncNewClientWithExistingPlayers113c,
  NET_QueuePacketToClientBuffer113c,
  UNIT_FlushEventNotifyQueueToClient113c,
  UNIT_FreeEventNotifyList113c,
  UNIT_SendAllStatesBitstreamToClient113c,
} from '../../d2kern-113c/game/boot-init-gap-a-113c.ts'
import {
  D2GAME_ARENA_FindPlayerSlotByUnit113c,
  D2GAME_ARENA_SyncClientKillCountsOnJoin113c,
  D2GAME_PACKET_SendMonsterAssign113c,
  D2GAME_PACKET_SendStatByteWordDword113c,
  D2GAME_PACKET_SendUnitStop113c,
  type BootInitGapBCallees113c,
} from '../../d2kern-113c/game/boot-init-gap-b-113c.ts'
import { C2S_DispatchPacketMem113c } from '../../d2kern-113c/game/c2s-dispatch-113c.ts'
import {
  D2ClientStrcOffsets,
  PLRMODE_NEUTRAL,
  type C2SPacketCallees113c,
} from '../../d2kern-113c/game/c2s-packet-113c.ts'
import {
  NET_SendReassignUnitPacket15_113c,
  NET_SendUnitMovePacket0F113c,
} from '../../d2kern-113c/game/k2-combat-core-w1-113c.ts'
import {
  NET_SendPacket0x23_AssignSkill113c,
  NET_SendPacket0x3E_ItemStatBitStream113c,
  SKILLS_AssignHandSkillAndSyncAura113c,
} from '../../d2kern-113c/game/k2-gap-melee-dot-113c.ts'
import { PLAYER_SetClientSkillHotkeySlot113c } from '../../d2kern-113c/game/k2-items-tc-w1-113c.ts'
import {
  PLAYER_GetQuestRecordForDifficulty_6FC21020_113c,
  PLAYER_GetWaypointDataForDifficulty_6FC21720_113c,
} from '../../d2kern-113c/game/k2-laneH-0x6fc2-w1-113c.ts'
import { CLIENT_BroadcastPlayerLeftPacket5C_6FC4BED0_113c } from '../../d2kern-113c/game/k2-laneJ-0x6fc4-w1-113c.ts'
import { PETS_AllocAndInitPlayerPetTable_6FCB7120_113c } from '../../d2kern-113c/game/k2-w10b1-113c.ts'
import { ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c } from '../../d2kern-113c/game/k2-w12b1-113c.ts'
import { NET_SendPacket07_RoomTileCoords_6FCABF50_113c } from '../../d2kern-113c/game/k2-w2b3-113c.ts'
import { ARENA_AllocPlayerArenaUnit_6FCD24D0_113c } from '../../d2kern-113c/game/k2-w2b5-113c.ts'
import { OBJRGN_AllocObjectControl_6FC2B9A0_113c } from '../../d2kern-113c/game/k2-w3b1-113c.ts'
import { QUESTS_AllocAndInitGameQuests_6FC548A0_113c } from '../../d2kern-113c/game/k2-w3b3-113c.ts'
import {
  MONSTER_SendMercStatPackets9EForPlayer_6FC68950_113c,
  PLAYER_AllocPlayerDataQuestBitBuffers_6FC576F0_113c,
} from '../../d2kern-113c/game/k2-w4b2-113c.ts'
import {
  PETS_FindPetArgByGuid_6FCB6570_113c,
  PETS_FindPetTypeByGuid_6FCB6600_113c,
  PETS_GetFirstPetUnitByType_6FCB6A40_113c,
} from '../../d2kern-113c/game/k2-w4b5-113c.ts'
import {
  ACT_AllocGameActAndInitEclipse_6FCBD6F0_113c,
  CLIENT_SendLoadActAndEnvStatePackets_6FCBD610_113c,
} from '../../d2kern-113c/game/k2-w4b6-113c.ts'
import { CLIENTS_SendHandshakeAndSetInitState1_6FC4AC60_113c } from '../../d2kern-113c/game/k2-w5b1-113c.ts'
import { NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710_113c } from '../../d2kern-113c/game/k2-w5b2-113c.ts'
import { PACKET_Srv3C_SetSkillHotkey_6FCEBC70_113c } from '../../d2kern-113c/game/k2-w5b5-113c.ts'
import {
  C2S_ValidateStoredItem_6FCECF00_113c,
  NPCS_InitGameNpcControl_6FCAFBE0_113c,
} from '../../d2kern-113c/game/k2-w5b6-113c.ts'
import {
  ITEMS_ConsumeGridItemAndNotify9D_6FCF39B0_113c,
  PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c,
} from '../../d2kern-113c/game/k2-w6b6-113c.ts'
import { PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c } from '../../d2kern-113c/game/k2-w7b1-113c.ts'
import { ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10_113c } from '../../d2kern-113c/game/k2-w7b3-113c.ts'
import { MONREG_InitGameMonsterRegionsFromGameSeed_6FCEACC0_113c } from '../../d2kern-113c/game/k2-w7b4-113c.ts'
import {
  PLAYER_StartCastSkillOnUnitK3_113c,
  ensureK3SkillsSrvStRegistered113c,
} from '../../d2kern-113c/game/k3-p52-sorc-handlers-113c.ts'
import { syncVirtualTickCountK3_113c } from '../../d2kern-113c/game/k3-summon-curse-replay-113c.ts'
import {
  SUNITNPC_BuildVendorStaticTable_6FCAF1B0_113c,
  installK4QuestReplay113c,
  tryApplyQuestAndNpcC2SPacketK4_113c,
} from '../../d2kern-113c/game/k4-quest-replay-113c.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_HASH_OFFSET_BY_TYPE_113C,
  SUNIT_InsertServerUnit113c,
  SUNIT_RemoveServerUnit113c,
} from '../../d2kern-113c/game/game-strc.ts'
import {
  MONSTER_Create113c,
  ROOM_FindRoomContainingSubtile113c,
  SKILLS_GetRecordPtrFast113c,
  SUNIT_AllocUnitData113c,
  SUNIT_InitUnitSeed113c,
  SUNIT_SetMonsterAlignmentState113c,
  initD2GameGlobalsInMem113c,
} from '../../d2kern-113c/game/regpop-spawn-113c.ts'
import {
  GAME_ClearAllActRoomUpdateLists113c,
  SUNIT_FreeUnit113c,
  destroyUnitInventoryNodesIfAny113c,
} from '../../d2kern-113c/game/replay-final11-113c.ts'
import {
  QUESTS_OnClientJoinGame_6FC55090_113c,
  hydrateD2GameQuestDescriptorData113c,
} from '../../d2kern-113c/game/quests-join-113c.ts'
import {
  DUNGEON_CheckRoomIsTown113c,
  GAME_UpdateGameFrame113c,
  PLAYER_Event3_RegenTick113c,
  buildActRoomsCallees113c,
  buildClientRoomSyncCallees113c,
  buildSliceC2SCallees113c,
  ensureSliceWorldPathMemory113c,
  getOrHydrateSliceWorld113c,
  registerSliceWorldForMem113c,
  syncAndPruneSliceWorld113c,
  type FallenSliceWorld113c,
  type MutablePathRoom113c,
  type MutablePathUnit113c,
  type SlicePathCollisionGrid113c,
} from '../../d2kern-113c/game/replay-kernel-113c.ts'
import {
  bindRoomCollisionGrid113c,
  ensureD2CommonPathGlobals113c,
  ensureObjectsTxtTable113c,
  getCharStatsPure113c,
} from '../../d2kern-113c/game/tables-bootstrap-113c.ts'
import {
  EVENT_DeleteEventByType113c,
  EVENT_InitTimerQueue113c,
  EVENT_SetEventFull113c,
} from '../../d2kern-113c/game/timer-wheel.ts'
import {
  D2ActStrc,
  D2ActStrc_SIZE,
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DynamicPathStrc,
  D2DynamicPathStrc_SIZE,
  D2GameStrc,
  D2GameStrc_SIZE,
  D2InventoryStrc,
  D2InventoryStrc_SIZE,
  D2ItemsTxt,
  D2ItemsTxt_SIZE,
  D2PlayerDataStrc_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCoordListStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2RoomLogicalInfoStrc,
  D2RoomLogicalInfoStrc_SIZE,
  D2SkillListStrc,
  D2UnitStrc,
} from '../../d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../d2kern-113c/mem/sparse-memory.ts'
import { PATH_AllocDynamicPath113c } from '../../d2kern-113c/common/path.ts'
import { SEED_InitLowSeed113c, SEED_InitSeed113c } from '../../d2kern-113c/prng.ts'
import {
  hydrateDrlgDataTablesIntoMemory113c,
  registerDrlgBundleHooks113c,
  type DrlgBundleData113c,
} from '../../d2kern-113c/tables/drlg-datatbls-113c.ts'
import {
  CHAR_CLASS_CODES_113C,
  getCharClassNameFromBin113c,
  type CharClassCode113c,
} from '../../d2kern-113c/tables/monster-datatbls-113c.ts'
import { DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c } from '../../d2kern-113c/tables/monster-tbls-113c.ts'
import { isWaypointObjectClassIdInMem113c } from '../../d2kern-113c/tables/phase2d-datatbls-113c.ts'
import {
  D2NET_MODE_SERVER_113C,
  D2NetPacketSink113c,
  type CapturedS2CPacket113c,
} from '../../d2kern-113c/net/packet-sink.ts'
import {
  BitWriter,
  D2gsAdapter,
  D2gsC2sFramer,
  D2gsSession,
  createDefaultNpcIntroData,
  createMemoryStreamPair,
  decodeItemBitstream,
  encodeItemBitstream,
  getDefault113cItemDataTables,
  resolveS2cPacketSize,
  validateC2sPacket,
  type ByteStream,
  type CharClassId,
  type Clock,
  type D2gsGameLogonParams,
  type D2sDecodedMercData,
  type ItemData,
  type ItemDataTables,
  type ItemStat,
  type LocalAreaBootstrap,
  type LocalAreaBootstrapResolver,
  type MemoryStream,
  type ServerEvent,
  type PacketTap,
} from '../../netproto/index.ts'

/** Canonical 25fps (`40ms`) server tick interval of `D2Game.dll` v1.13c. */
export const D2GS_KERNEL_FRAME_MS_113C = 40

/** `D2Game.dll` -> `D2Net.dll` PE Import Address Table slots (`0x6FD18B48..0x6FD18B70`). */
export const D2GAME_NET_IAT_VA_113C = {
  getLastError_10003: 0x6fd18b48,
  getClientIp_10017: 0x6fd18b4c,
  disconnectClient_10000: 0x6fd18b50,
  dequeueQ1_10016: 0x6fd18b54,
  dequeueQ0_10035: 0x6fd18b58,
  dequeueQ2_10014: 0x6fd18b5c,
  getClientGameTag_10015: 0x6fd18b60,
  sendPacket_10002: 0x6fd18b64,
  dropClientSource_10001: 0x6fd18b68,
  setCloseCallback_10009: 0x6fd18b6c,
  setClientGameTag_10021: 0x6fd18b70,
} as const

const D2GAME_IAT_SGPT_DATATABLES_VA = 0x6fd1829c
const D2GAME_IAT_GDW_BITMASKS_VA = 0x6fd18be0
const D2GAME_GDW_DIFFICULTY_PLAYERS_VA_113C = 0x6fd31c1c
const D2CLIENT_STRC_SIZE_113C = 0x510
// Disjoint scratch region above replay/K4/C2S staging (`0x7F000000..0x7F00FFFF`) used when
// adopting a pre-hydrated snapshot so `SparseMemory113c.allocTop` stays bit-identical to replay.
const BRIDGE_SNAPSHOT_RECV_SCRATCH_VA_113C = 0x7f010000
const BRIDGE_SNAPSHOT_SEND_SCRATCH_VA_113C = 0x7f010600
const BRIDGE_SNAPSHOT_SMALL_SCRATCH_VA_113C = 0x7f010820
const D2PACKET_DATA_MAX_BATCH_113C = 0x200
const SKILLS_TXT_COUNT_113C = 357

export const CLASS_SKILL_BASE_113C: Readonly<Record<number, number>> = {
  0: 6,
  1: 36,
  2: 66,
  3: 96,
  4: 126,
  5: 221,
  6: 251,
}

export function requireValidCharClassId113c(rawClass: number): CharClassId {
  if (!Number.isInteger(rawClass) || rawClass < 0 || rawClass > 6) {
    throw new RangeError(`Invalid 1.13c character class ID: ${rawClass} (expected integer 0..6)`)
  }
  return rawClass as CharClassId
}

function computeCleanItemFlags113c(
  baseFlags: number,
  isCompact: boolean,
  resolvedIdentified: boolean,
  isSocketed: boolean,
): number {
  return (
    ((baseFlags &
      ~ITEM_FLAG_DELETED_113C &
      ~ITEM_FLAG_IDENTIFIED_113C &
      ~(isCompact ? 0 : ITEM_FLAG_COMPACT_113C)) |
      (resolvedIdentified ? ITEM_FLAG_IDENTIFIED_113C : 0) |
      (isCompact ? ITEM_FLAG_COMPACT_113C : 0) |
      (isSocketed ? ITEM_FLAG_SOCKETED_113C : 0)) >>>
    0
  )
}

function requireValidNonCompactItemQuality113c(
  isCompact: boolean,
  quality: number | undefined,
  code: string,
  contextLabel: string,
): void {
  if (!isCompact && quality !== undefined) {
    if (!Number.isInteger(quality) || quality < 1 || quality > 8) {
      throw new RangeError(
        `Invalid 1.13c ${contextLabel} quality=${quality} for code="${code}" (expected 1..8)`,
      )
    }
  }
}

export function requireCharClassCode113c(charClass: number): CharClassCode113c {
  const validId = requireValidCharClassId113c(charClass)
  const code = CHAR_CLASS_CODES_113C[validId]
  if (code === undefined) {
    throw new RangeError(`Missing 1.13c character class code for class ID: ${validId}`)
  }
  return code
}

export function requireCharClassName113c(charClass: number): string {
  const validId = requireValidCharClassId113c(charClass)
  return getCharClassNameFromBin113c(validId)
}

export function requireClassSkillBase113c(charClass: number): number {
  const validId = requireValidCharClassId113c(charClass)
  const base = CLASS_SKILL_BASE_113C[validId]
  if (base === undefined) {
    throw new RangeError(`Missing 1.13c skill base for class ID: ${validId}`)
  }
  return base
}

export function requireValidActIdx113c(actIdx: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isInteger(actIdx) || actIdx < 0 || actIdx > 4) {
    throw new RangeError(`Invalid 1.13c Act index: ${actIdx} (expected integer 0..4)`)
  }
  return actIdx as 0 | 1 | 2 | 3 | 4
}

export function requireTownAreaForAct113c(actIdx: number): number {
  const valid = requireValidActIdx113c(actIdx)
  return ACT_TOWN_AREA_BY_INDEX_113C[valid]
}

export function requireValidDifficulty113c(difficulty: number): 0 | 1 | 2 {
  if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 2) {
    throw new RangeError(`Invalid 1.13c difficulty: ${difficulty} (expected integer 0..2)`)
  }
  return difficulty as 0 | 1 | 2
}

function requireValidSkillId113c(skillId: number, label: string): number {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId >= SKILLS_TXT_COUNT_113C) {
    throw new RangeError(
      `Invalid 1.13c ${label}=${skillId} (expected integer 0..${SKILLS_TXT_COUNT_113C - 1})`,
    )
  }
  return skillId
}

const STAT_STRENGTH = 0
const STAT_ENERGY = 1
const STAT_DEXTERITY = 2
const STAT_VITALITY = 3
const STAT_STATPTS = 4
const STAT_NEWSKILLS = 5
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_LEVEL = 12
const STAT_EXPERIENCE = 13
const STAT_GOLD = 14
const STAT_GOLDBANK = 15
const STAT_VELOCITYPERCENT = 67
const STAT_ATTACKRATE = 68
const STAT_ITEM_NUMSOCKETS = 194

const ITEM_FLAG_IDENTIFIED_113C = 0x00000010
const ITEM_FLAG_DELETED_113C = 0x00000020
const ITEM_FLAG_SOCKETED_113C = 0x00000800
const ITEM_FLAG_COMPACT_113C = 0x00200000

const OBJECT_CLASS_PORTAL_113C = 59
const ACT_TOWN_AREA_BY_INDEX_113C: readonly [number, number, number, number, number] = [
  1, 40, 75, 103, 109,
]

const PLRMODE_WALK = 2
const PLRMODE_RUN = 3
const PLRMODE_TOWN_NEUTRAL = 5
const PLRMODE_TOWN_WALK = 6

const UNIT_OBJECT_113C = 2
const UNIT_ITEM_113C = 4
const NPC_TETHER_RANGE_SUBTILES_113C = 10

/** Canonical 1.13c town healers (`NPC.txt` / `D2Game.dll` `0x6FCDD810` -> `0x6FCDD490`). */
export const TOWN_HEALER_CLASS_IDS_113C: ReadonlySet<number> = new Set([
  148, // Akara (Act 1)
  176, // Atma (Act 2)
  178, // Fara (Act 2)
  255, // Ormus (Act 3)
  405, // Jamella (Act 4)
  513, // Malah (Act 5)
])

/** Canonical 39 waypoint `Levels.txt` area IDs (`waypointIndex 0..38`, `D2Common.dll` `0x6FDB7E50`). */
export const WAYPOINT_AREA_IDS_113C: readonly number[] = [
  // Act 1 (0..8)
  1, 3, 4, 5, 6, 27, 29, 32, 35,
  // Act 2 (9..17)
  40, 48, 42, 57, 43, 44, 52, 74, 46,
  // Act 3 (18..26)
  75, 76, 77, 78, 79, 80, 81, 83, 101,
  // Act 4 (27..29)
  103, 106, 107,
  // Act 5 (30..38)
  109, 111, 112, 113, 115, 123, 117, 118, 129,
]

/** Canonical 5 town area IDs in 1.13c (`Levels.txt`). */
export const TOWN_AREA_IDS_113C: ReadonlySet<number> = new Set([1, 40, 75, 103, 109])

/** Server-only invisible NPC spawner marker objects in 1.13c DS1 presets (`Objects.txt`). */
export const SERVER_ONLY_NPC_SPAWNER_OBJECT_IDS_113C: ReadonlySet<number> = new Set([
  382, 385, 459, 460, 461, 462, 542, 543, 567,
])

export function areaIdToActIdx113c(areaId: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isInteger(areaId) || areaId < 1 || areaId > 136) {
    throw new RangeError(`Invalid 1.13c areaId=${areaId} (expected integer 1..136)`)
  }
  if (areaId >= 109) return 4
  if (areaId >= 103) return 3
  if (areaId >= 75) return 2
  if (areaId >= 40) return 1
  return 0
}

function normalizeInitialQuestBuffers113c(
  raw: Uint8Array | readonly Uint8Array[] | undefined,
  activeDiff: 0 | 1 | 2,
): readonly [Uint8Array, Uint8Array, Uint8Array] {
  const b0 = new Uint8Array(96)
  const b1 = new Uint8Array(96)
  const b2 = new Uint8Array(96)
  const slots: readonly [Uint8Array, Uint8Array, Uint8Array] = [b0, b1, b2]
  if (raw instanceof Uint8Array) {
    if (
      raw.byteLength >= 298 &&
      raw[0] === 0x57 &&
      raw[1] === 0x6f &&
      raw[2] === 0x6f &&
      raw[3] === 0x21
    ) {
      b0.set(raw.subarray(10, 106))
      b1.set(raw.subarray(106, 202))
      b2.set(raw.subarray(202, 298))
    } else {
      slots[activeDiff].set(raw.subarray(0, Math.min(96, raw.byteLength)))
    }
  } else if (Array.isArray(raw)) {
    for (let d = 0; d < 3; d++) {
      const item = raw[d]
      if (item instanceof Uint8Array) {
        slots[d as 0 | 1 | 2].set(item.subarray(0, Math.min(96, item.byteLength)))
      }
    }
  }
  return slots
}

function makeDefaultWaypointSlice16(): Uint8Array {
  const out = new Uint8Array(16)
  out[0] = 0x02
  out[1] = 0x01
  out[2] = 0x01 // Bit 0 = Rogue Encampment (Area 1) unlocked by default in 1.13c
  return out
}

function copyWaypointSliceInto16(dst: Uint8Array, src: Uint8Array): void {
  dst.fill(0)
  if (src.byteLength === 14) {
    dst[0] = 0x02
    dst[1] = 0x01
    dst.set(src, 2)
    return
  }
  dst.set(src.subarray(0, Math.min(16, src.byteLength)))
  const wMagic = ((dst[1]! << 8) | dst[0]!) & 0xffff
  if (wMagic !== 0x0102 && wMagic !== 0x0101 && wMagic !== 0x0000) {
    dst[0] = 0x02
    dst[1] = 0x01
  }
}

function normalizeInitialWaypointBuffers113c(
  raw: Uint8Array | readonly Uint8Array[] | undefined,
  activeDiff: 0 | 1 | 2,
): readonly [Uint8Array, Uint8Array, Uint8Array] {
  const slots: readonly [Uint8Array, Uint8Array, Uint8Array] = [
    makeDefaultWaypointSlice16(),
    makeDefaultWaypointSlice16(),
    makeDefaultWaypointSlice16(),
  ]
  if (raw instanceof Uint8Array) {
    if (raw.byteLength >= 80 && raw[0] === 0x57 && raw[1] === 0x53) {
      copyWaypointSliceInto16(slots[0], raw.subarray(8, 24))
      copyWaypointSliceInto16(slots[1], raw.subarray(32, 48))
      copyWaypointSliceInto16(slots[2], raw.subarray(56, 72))
    } else {
      copyWaypointSliceInto16(slots[activeDiff], raw)
    }
  } else if (Array.isArray(raw)) {
    for (let d = 0; d < 3; d++) {
      const item = raw[d]
      if (item instanceof Uint8Array) {
        copyWaypointSliceInto16(slots[d as 0 | 1 | 2], item)
      }
    }
  }
  return slots
}

function normalizeInitialNpcIntroBuffer113c(raw: Uint8Array | undefined): Uint8Array | null {
  if (raw === undefined) return null
  if (!(raw instanceof Uint8Array) || raw.byteLength !== PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C) {
    throw new RangeError(
      `Invalid 1.13c initialNpcIntroData length=${raw instanceof Uint8Array ? raw.byteLength : 'non-Uint8Array'} (expected ${PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C} bytes for 0x7701 section)`,
    )
  }
  const magic = (raw[0]! | (raw[1]! << 8)) & 0xffff
  if (magic !== PLAYERSAVE_PLR_INTRO_MAGIC_113C) {
    throw new RangeError(
      `Invalid 1.13c initialNpcIntroData header 0x${magic.toString(16).padStart(4, '0')} (expected 0x7701; D2Game:0x6FD0B440 rc=0x11)`,
    )
  }
  return new Uint8Array(raw)
}

export interface D2gsKernelBridgeOptions113c {
  /** Pre-initialized `SparseMemory113c` instance (allocates a fresh arena if omitted). */
  readonly memory?: SparseMemory113c
  /** Pre-allocated `D2GameStrc*` in `memory` (initializes a fresh 1.13c game world if omitted). */
  readonly pGame?: number
  /**
   * Adopt a pre-hydrated 1.13c kernel snapshot (`memory` + `pGame` booted via `bootFromSnapshot113c`):
   * preserves snapshot memory & `SLICE_WORLD_BY_MEM` `FallenSliceWorld113c` untouched, registers
   * existing in-game `D2ClientStrc`/`D2UnitStrc` player entries without allocating new units, and
   * omits standalone synthetic local-sync shims (`0x0F`/`0x0D`/`0x95`/`0x96`) while keeping all
   * gameplay C2S dispatch paths active.
   */
  readonly adoptSnapshot?: boolean
  /** Deterministic `dwInitSeed` (`pGame + 0x7C`, default `0x12345678`). */
  readonly initSeed?: number
  /** Deterministic `dwObjectSeed` (`pGame + 0x80`, default `0x9ABCDEF0`). */
  readonly objectSeed?: number
  /** Game difficulty `0..2` (`pGame + 0x6D`, default `0`). */
  readonly difficulty?: 0 | 1 | 2
  /** Expansion flag (`pGame + 0x70`, default `true`). */
  readonly expansion?: boolean
  /** Hardcore arena flag (`0x0800` on `pArena + 0x08`, default `false`). */
  readonly hardcore?: boolean
  /** Ladder flag (`pGame + 0x74`, default `false`). */
  readonly ladder?: boolean
  /** Act index `0..4` (`default 0`). */
  readonly act?: 0 | 1 | 2 | 3 | 4
  /** Starting area ID `1..136` (`default 1`, Rogue Encampment). */
  readonly areaId?: number
  /** Room subtile origin X (defaults to `spawnX - roomSubtileWidth / 2` when `spawnX` is given, else `5000`). */
  readonly roomSubtileX?: number
  /** Room subtile origin Y (defaults to `spawnY - roomSubtileHeight / 2` when `spawnY` is given, else `5000`). */
  readonly roomSubtileY?: number
  /** Room subtile width (`default 80`). */
  readonly roomSubtileWidth?: number
  /** Room subtile height (`default 80`). */
  readonly roomSubtileHeight?: number
  /** Default player spawn subtile X (`default roomSubtileX + 40`). */
  readonly spawnX?: number
  /** Default player spawn subtile Y (`default roomSubtileY + 40`). */
  readonly spawnY?: number
  /** Optional custom collision mask callback `(subX, subY) => u16Mask` (`0` = walkable floor). */
  readonly collisionMaskAt?: ((subX: number, subY: number) => number) | undefined
  /**
   * Optional plain-data `drlg-bundle` payload (`manifestJson` + `binData`, zero callbacks) enabling
   * full 1.13c multi-room kernel DRLG (`DUNGEON_AllocAct113c`, `GAME_UpdateActRooms113c`, native
   * `C2S 0x49` / `0x20` / `0x13` portal & waypoint traversal).
   */
  readonly drlgBundleData?: DrlgBundleData113c | undefined
  /** Additional DRLG rooms (`0x07 RoomReveal`) revealed to clients upon room entry. */
  readonly extraRevealedRooms?:
    | readonly { readonly areaId: number; readonly tileX: number; readonly tileY: number }[]
    | undefined
  /** Optional initial player base stats (`statId -> rawValue`) hydrated before room-entry bootstrap. */
  readonly initialPlayerStats?: Readonly<Record<number, number>> | undefined
  /** Optional initial player base skill levels (`skillId -> baseLevel`, `.d2s` `if` 30-byte section). */
  readonly initialSkillLevels?: Readonly<Record<number, number>> | undefined
  /** Optional initial 16 skill hotkey words (`.d2s` `0x38..0x77`). */
  readonly initialHotkeys?: readonly number[] | undefined
  /** Optional initial `/players 1..8` count stored in `D2GameStrc` (`+0x1D20` & `0x6FD31C1C`). */
  readonly initialPlayersX?: number | undefined
  /** Optional callback fired when `/players 1..8` changes via `setPlayersX` or C2S `0x15` chat. */
  readonly onPlayersXChange?: ((playersX: number) => void) | undefined
  /** Optional initial player items (`.d2s` `JM` item list) streamed as `0x9C`/`0x9D` on game entry. */
  readonly initialItems?: readonly ItemData[] | undefined
  /** Optional initial corpse items (`.d2s` corpse `'JM'` section) loaded via `0x6FD0CF30`. */
  readonly initialCorpseItems?: readonly ItemData[] | undefined
  /** Optional saved corpse X coordinate from `.d2s` 12-byte corpse header (ignored for town placement). */
  readonly initialCorpseX?: number | undefined
  /** Optional saved corpse Y coordinate from `.d2s` 12-byte corpse header (ignored for town placement). */
  readonly initialCorpseY?: number | undefined
  /**
   * Optional initial mercenary header (`.d2s` offsets `0xAF..0xBE`) loaded via `0x6FD0D960`.
   * `flags` is the full `u32` at `+0xAF` (bit `0x10000` = dead); `dead: true` also sets `0x10000`.
   */
  readonly initialMerc?:
    | {
        readonly flags: number
        readonly dead: boolean
        readonly seed: number
        readonly nameId: number
        readonly typeId: number
        readonly experience: number
      }
    | undefined
  /** Optional initial Expansion mercenary equipped items (`.d2s` `'jf'` section) loaded via `0x6FD0CBD0`. */
  readonly initialMercItems?: readonly ItemData[] | undefined
  /** Optional initial Expansion Necromancer Iron Golem item (`.d2s` `'kf'` section) loaded via `0x6FD0D880`. */
  readonly initialIronGolem?: ItemData | null | undefined
  /**
   * Optional `.d2s` quest buffers (`298`-byte `"Woo!"` section, `[norm96, nm96, hell96]`, or active-difficulty `96`-byte buffer)
   * hydrated into `pPlayerData->pQuestData[0..2]` (`+0x10..+0x18`) via `D2BitBufferStrc`.
   */
  readonly initialQuestData?: Uint8Array | readonly Uint8Array[] | undefined
  /**
   * Optional `.d2s` waypoint buffers (`80`-byte `"WS"` section, `[norm, nm, hell]`, or active-difficulty `16`/`24`-byte buffer)
   * hydrated into `pPlayerData->pWaypointData[0..2]` (`+0x1C..+0x24`).
   */
  readonly initialWaypointData?: Uint8Array | readonly Uint8Array[] | undefined
  /**
   * Optional `.d2s` `0x7701` NPC intro flags section (`52` bytes, `[0x01, 0x77, 0x34, 0x00, ...48B]`)
   * loaded into `pPlayerData->pNpcIntro[0..2]` (`+0x60..+0x68`) via
   * `PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c` immediately after
   * `PLAYER_AllocPlayerDataQuestBitBuffers_6FC576F0_113c` and before quest join (`0x6FC55090`).
   */
  readonly initialNpcIntroData?: Uint8Array | undefined
  /** Optional area bootstrap resolver used by `C2S 0x49` multi-area waypoint travel. */
  readonly resolveAreaBootstrap?: LocalAreaBootstrapResolver | undefined
  /** Optional callback fired whenever the active area / Act changes (e.g. via `C2S 0x49` waypoint travel). */
  readonly onAreaChange?: ((areaId: number, act: 0 | 1 | 2 | 3 | 4) => void) | undefined
  /** Optional initial left-hand skill ID (`default 0`). */
  readonly initialLeftSkill?: number | undefined
  /** Optional initial right-hand skill ID (`default 0`). */
  readonly initialRightSkill?: number | undefined
  /** Optional initial active weapon swap set (`0` = I, `1` = II, `.d2s` `activeWeapon`). */
  readonly initialWeaponSet?: 0 | 1 | undefined
  /** Optional initial alternate weapon-swap left-hand skill ID (`.d2s` `altLeftSkill`). */
  readonly initialAltLeftSkill?: number | undefined
  /** Optional initial alternate weapon-swap right-hand skill ID (`.d2s` `altRightSkill`). */
  readonly initialAltRightSkill?: number | undefined
  /** 1.13c item/stat tables for `0xA8` bitstream encoding & `D2gsAdapter` decoding. */
  readonly tables?: ItemDataTables | undefined
  /**
   * When `true` (default), inbound Queue 0 system/handshake packets (`0x68`, `0x6B`, `0x6D`, `0x69`)
   * arriving over an attached `ByteStream` are processed immediately (matching `D2Game`'s dedicated
   * system packet thread) so `D2gsSession` / `D2gsAdapter` handshakes complete without blocking.
   */
  readonly autoProcessSystemPackets?: boolean
  /**
   * Optional passive observer invoked for every inbound C2S packet accepted into a `D2Net` queue,
   * with the kernel frame at enqueue time (`#2037` Single-Player play recorder). Must not mutate
   * `packetBytes` or kernel state.
   */
  readonly onC2sPacket?:
    | ((frame: number, queue: 0 | 1, packetBytes: Uint8Array) => void)
    | undefined
}

export interface D2gsAttachClientStreamOptions113c {
  /** Explicit `dwClientId` (`>= 1`, auto-incremented if omitted). */
  readonly clientId?: number
  /** Simulated peer IPv4 string stored in `D2Net.#10017` (`default "127.0.0.1"`). */
  readonly address?: string
  /** Default character name if client enters via `0x6B` fast-path without `0x68` (`default "Hero"`). */
  readonly defaultCharName?: string
  /** Default character class `0..6` if client enters via `0x6B` fast-path (`default 1` Sorceress). */
  readonly defaultCharClass?: CharClassId
  /** Stream framing mode: `'compressed'` (`[0xAF, 0x01]` + `Fog.#10223` wire blocks, default) or `'uncompressed'`. */
  readonly wireFormat?: 'compressed' | 'uncompressed'
  /** Emit `[0xAF, 0x01]` greeting upon attach when `wireFormat === 'compressed'` (`default true`). */
  readonly sendCompressionGreeting?: boolean
}

export interface D2gsConnectAdapterOptions113c extends D2gsAttachClientStreamOptions113c {
  /** Optional `0x68 GameLogon` parameters for full `D2gsSession` handshake. */
  readonly logon?: D2gsGameLogonParams
  /** Optional `ItemDataTables` override for `D2gsAdapter`. */
  readonly tables?: ItemDataTables
  /** Optional `Clock` override for `D2gsSession` & `D2gsAdapter` (defaults to virtual kernel clock). */
  readonly clock?: Clock
  /** Optional listener registered on `D2gsAdapter` prior to `[0xAF, 0x01]` stream greeting. */
  readonly onEvent?: (ev: ServerEvent) => void
  /** Optional `PacketTap` handed to the client-side `D2gsSession` (captures the handshake too). */
  readonly tap?: PacketTap | undefined
}

export interface UncompressedS2CPacketRecord113c {
  readonly queue: number
  readonly clientId: number
  readonly opcode: number
  readonly frame: number
  readonly bytes: Uint8Array
}

export interface WireS2CPacketRecord113c {
  readonly queue: number
  readonly clientId: number
  readonly firstOpcode: number
  readonly frame: number
  readonly uncompressedBytes: Uint8Array
  readonly wireBytes: Uint8Array
}

export interface D2gsBridgeClientHandle113c {
  readonly clientId: number
  readonly pClient: number
  readonly stream: ByteStream | null
  readonly wireFormat: 'compressed' | 'uncompressed'
  getPlayerPtr(): number
  getPlayerUnitId(): number
  getClientState(): number
  close(): void
}

export interface ConnectedD2gsAdapter113c {
  readonly clientId: number
  readonly adapter: D2gsAdapter
  readonly session: D2gsSession
  readonly clientStream: MemoryStream
  readonly serverStream: MemoryStream
  readonly handle: D2gsBridgeClientHandle113c
}

export interface SpawnBridgeMonsterOptions113c {
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly unitId?: number | undefined
  readonly animMode?: number | undefined
  readonly hp?: number | undefined
  readonly maxHp?: number | undefined
}

export interface SpawnBridgeObjectOptions113c {
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly unitId?: number | undefined
  readonly mode?: number | undefined
  readonly flags?: number | undefined
}

interface GroundItemRecord113c {
  readonly item: ItemData
  readonly x: number
  readonly y: number
  readonly areaId: number
}

interface PortalTargetRecord113c {
  readonly destAreaId: number
  readonly destX?: number | undefined
  readonly destY?: number | undefined
}

interface InternalClientEntry113c {
  readonly clientId: number
  pClient: number
  pPlayer: number
  playerUnitId: number
  charName: string
  charClass: CharClassId
  readonly stream: ByteStream | null
  readonly framer: D2gsC2sFramer
  readonly wireFormat: 'compressed' | 'uncompressed'
  readonly unsubs: Array<() => void>
  activeWaypointUnitId: number
  initialItemsLoaded: boolean
  initialCompanionsLoaded: boolean
  closed: boolean
}

const INITIAL_SYNC_STAT_IDS_113C: readonly number[] = [
  STAT_STRENGTH,
  STAT_ENERGY,
  STAT_DEXTERITY,
  STAT_VITALITY,
  STAT_STATPTS,
  STAT_NEWSKILLS,
  STAT_HITPOINTS,
  STAT_MAXHP,
  STAT_MANA,
  STAT_MAXMANA,
  STAT_STAMINA,
  STAT_MAXSTAMINA,
  STAT_LEVEL,
  STAT_EXPERIENCE,
  STAT_GOLD,
  STAT_GOLDBANK,
]

function isSystemQueue0C2sOpcode113c(opcode: number): boolean {
  return opcode >= 0x67 && opcode <= 0x70
}

function writeFixedAscii16(m: Memory113c, dstPtr: number, text: string): void {
  const base = dstPtr >>> 0
  const maxChars = Math.min(15, text.length)
  for (let i = 0; i < 16; i++) {
    m.setU8((base + i) >>> 0, i < maxChars ? text.charCodeAt(i) & 0x7f : 0)
  }
}

function readFixedAscii16(m: Memory113c, srcPtr: number): string {
  const base = srcPtr >>> 0
  let out = ''
  for (let i = 0; i < 16; i++) {
    const ch = m.u8((base + i) >>> 0)
    if (ch === 0) break
    out += String.fromCharCode(ch)
  }
  return out
}

/**
 * `[K5]` Direct `ByteStream` <-> `d2kern-113c` (`D2Game` + `D2Net` + `Fog` v1.13c) host bridge.
 */
export class D2gsKernelBridge113c {
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly packetSink: D2NetPacketSink113c
  readonly tables: ItemDataTables

  private actIdx: 0 | 1 | 2 | 3 | 4
  private areaId: number
  private defaultRoomPtr: number
  private readonly initialActIdx: 0 | 1 | 2 | 3 | 4
  private readonly initialAreaId: number
  private readonly initialSpawnRoomPtr: number
  private readonly difficultyValue: 0 | 1 | 2
  private readonly initSeedValue: number
  private readonly spawnX: number
  private readonly spawnY: number
  private readonly wGameId: number
  private readonly autoProcessSystemPackets: boolean
  private readonly onC2sPacket:
    | ((frame: number, queue: 0 | 1, packetBytes: Uint8Array) => void)
    | undefined
  private extraRevealedRooms: readonly {
    readonly areaId: number
    readonly tileX: number
    readonly tileY: number
  }[]
  private activeRevealedRooms: Array<{
    readonly areaId: number
    readonly tileX: number
    readonly tileY: number
  }>
  private readonly initialPlayerStats: Readonly<Record<number, number>> | undefined
  private readonly initialSkillLevels: Readonly<Record<number, number>> | undefined
  private readonly initialHotkeys: readonly number[] | undefined
  private readonly initialItems: readonly ItemData[] | undefined
  private readonly initialCorpseItems: readonly ItemData[] | undefined
  private readonly initialCorpseX: number | undefined
  private readonly initialCorpseY: number | undefined
  private readonly initialMerc:
    | {
        readonly flags: number
        readonly dead: boolean
        readonly seed: number
        readonly nameId: number
        readonly typeId: number
        readonly experience: number
      }
    | undefined
  private readonly initialMercItems: readonly ItemData[] | undefined
  private readonly initialIronGolem: ItemData | null | undefined
  private readonly initialQuestBuffers: readonly [Uint8Array, Uint8Array, Uint8Array]
  private readonly initialWaypointBuffers: readonly [Uint8Array, Uint8Array, Uint8Array]
  private readonly initialNpcIntroBuffer: Uint8Array | null
  private readonly resolveAreaBootstrap: LocalAreaBootstrapResolver | undefined
  private readonly onAreaChange: ((areaId: number, act: 0 | 1 | 2 | 3 | 4) => void) | undefined
  private readonly onPlayersXChange: ((playersX: number) => void) | undefined
  private readonly initialLeftSkill: number
  private readonly initialRightSkill: number
  private readonly initialWeaponSet: 0 | 1
  private readonly initialAltLeftSkill: number
  private readonly initialAltRightSkill: number
  private playersXValue: number

  private readonly pRecvScratch: number
  private readonly pSendScratch: number
  private readonly pSmallScratch: number
  private readonly adoptedSnapshot: boolean
  private readonly hasFullDrlgWorld: boolean
  private preFrame2EnvState: {
    readonly pEnv: number
    readonly dwCycleIndex: number
    readonly dwTicks: number
    readonly bEclipse: number
  } | null = null

  private nextClientId = 1
  private nextUnitId = 1
  private accumTimeMs = 0
  private virtualTickMs = 0

  private readonly clients = new Map<number, InternalClientEntry113c>()
  private readonly sliceClientById = new Map<number, number>()
  private readonly sliceWorld: FallenSliceWorld113c
  private readonly portalsByObjectId = new Map<number, PortalTargetRecord113c>()
  private readonly uncompressedOutbox: UncompressedS2CPacketRecord113c[] = []
  private readonly wireOutbox: WireS2CPacketRecord113c[] = []
  private readonly uncompressedListeners = new Set<(pkt: UncompressedS2CPacketRecord113c) => void>()
  private readonly wireListeners = new Set<(pkt: WireS2CPacketRecord113c) => void>()

  private readonly gapBCallees: BootInitGapBCallees113c

  constructor(options: D2gsKernelBridgeOptions113c = {}) {
    installK4QuestReplay113c()
    this.adoptedSnapshot = options.adoptSnapshot === true
    if (this.adoptedSnapshot) {
      if (options.memory === undefined) {
        throw new Error('D2gsKernelBridge113c adoptSnapshot requires pre-hydrated options.memory')
      }
      if (options.pGame === undefined || (options.pGame >>> 0) === 0) {
        throw new Error('D2gsKernelBridge113c adoptSnapshot requires non-zero options.pGame')
      }
    }

    this.m = options.memory !== undefined ? options.memory : new SparseMemory113c()
    this.tables = options.tables !== undefined ? options.tables : getDefault113cItemDataTables()
    this.autoProcessSystemPackets = options.autoProcessSystemPackets !== false
    this.onC2sPacket = options.onC2sPacket
    this.extraRevealedRooms =
      options.extraRevealedRooms !== undefined ? options.extraRevealedRooms : []
    this.activeRevealedRooms = []
    this.initialPlayerStats = options.initialPlayerStats
    if (options.initialSkillLevels !== undefined) {
      for (const rawKey of Object.keys(options.initialSkillLevels)) {
        if (!/^[1-9]\d*$/.test(rawKey)) {
          throw new RangeError(
            `Invalid 1.13c initialSkillLevels skillId=${rawKey} (expected decimal integer 1..${SKILLS_TXT_COUNT_113C - 1})`,
          )
        }
        const skillId = Number(rawKey)
        if (!Number.isInteger(skillId) || skillId <= 0 || skillId >= SKILLS_TXT_COUNT_113C) {
          throw new RangeError(
            `Invalid 1.13c initialSkillLevels skillId=${rawKey} (expected decimal integer 1..${SKILLS_TXT_COUNT_113C - 1})`,
          )
        }
      }
    }
    this.initialSkillLevels = options.initialSkillLevels
    this.initialHotkeys = options.initialHotkeys
    this.initialItems = options.initialItems
    this.initialCorpseItems = options.initialCorpseItems
    this.initialCorpseX = options.initialCorpseX
    this.initialCorpseY = options.initialCorpseY
    this.initialMerc = options.initialMerc
    this.initialMercItems = options.initialMercItems
    this.initialIronGolem = options.initialIronGolem
    this.initialNpcIntroBuffer = normalizeInitialNpcIntroBuffer113c(options.initialNpcIntroData)
    this.resolveAreaBootstrap = options.resolveAreaBootstrap
    this.onAreaChange = options.onAreaChange
    this.onPlayersXChange = options.onPlayersXChange
    this.initialLeftSkill =
      options.initialLeftSkill !== undefined
        ? requireValidSkillId113c(options.initialLeftSkill, 'initialLeftSkill')
        : 0
    this.initialRightSkill =
      options.initialRightSkill !== undefined
        ? requireValidSkillId113c(options.initialRightSkill, 'initialRightSkill')
        : 0
    this.initialWeaponSet = options.initialWeaponSet === 1 ? 1 : 0
    this.initialAltLeftSkill =
      options.initialAltLeftSkill !== undefined
        ? requireValidSkillId113c(options.initialAltLeftSkill, 'initialAltLeftSkill')
        : 0
    this.initialAltRightSkill =
      options.initialAltRightSkill !== undefined
        ? requireValidSkillId113c(options.initialAltRightSkill, 'initialAltRightSkill')
        : 0
    this.playersXValue =
      options.initialPlayersX !== undefined
        ? Math.max(1, Math.min(8, Math.floor(Number(options.initialPlayersX) || 1)))
        : 1

    this.packetSink = new D2NetPacketSink113c({ netMode: D2NET_MODE_SERVER_113C })
    this.gapBCallees = {
      sendPacketToClient: (mem, pClient, packet) => {
        this.queueBytesToClientBuffer(mem, pClient, packet)
      },
      getMercRelationType: (mem, pOwner, dwMonUnitId) =>
        PETS_FindPetTypeByGuid_6FCB6600_113c(
          mem as SparseMemory113c,
          pOwner >>> 0,
          dwMonUnitId >>> 0,
        ) | 0,
    }

    if (this.adoptedSnapshot) {
      this.pGame = options.pGame! >>> 0
      this.wGameId = this.m.u16((this.pGame + 0x28) >>> 0) || 1
      this.difficultyValue = requireValidDifficulty113c(this.m.u8((this.pGame + 0x6d) >>> 0))
      this.initSeedValue = this.m.u32((this.pGame + 0x7c) >>> 0) >>> 0
      this.initialQuestBuffers = normalizeInitialQuestBuffers113c(
        options.initialQuestData,
        this.difficultyValue,
      )
      this.initialWaypointBuffers = normalizeInitialWaypointBuffers113c(
        options.initialWaypointData,
        this.difficultyValue,
      )

      let foundAct: number = 0
      let foundDefaultRoom = 0
      for (let act = 0; act < 5; act++) {
        const pAct = this.m.u32((this.pGame + 0xbc + act * 4) >>> 0) >>> 0
        if (pAct !== 0) {
          foundAct = act
          foundDefaultRoom = this.m.u32((pAct + 0x10) >>> 0) >>> 0
          break
        }
      }
      this.actIdx = requireValidActIdx113c(foundAct)
      this.defaultRoomPtr = foundDefaultRoom >>> 0
      if (options.areaId !== undefined) {
        areaIdToActIdx113c(options.areaId)
        this.areaId = options.areaId
      } else {
        this.areaId = requireTownAreaForAct113c(this.actIdx)
      }
      this.spawnX = options.spawnX !== undefined ? options.spawnX : 5560
      this.spawnY = options.spawnY !== undefined ? options.spawnY : 5920

      this.sliceWorld = getOrHydrateSliceWorld113c(this.m, this.pGame)
      this.hasFullDrlgWorld = this.sliceWorld.hasFullDrlg === true
      this.activeRevealedRooms = []
      this.pRecvScratch = BRIDGE_SNAPSHOT_RECV_SCRATCH_VA_113C
      this.pSendScratch = BRIDGE_SNAPSHOT_SEND_SCRATCH_VA_113C
      this.pSmallScratch = BRIDGE_SNAPSHOT_SMALL_SCRATCH_VA_113C
      this.virtualTickMs = (this.frame * D2GS_KERNEL_FRAME_MS_113C) >>> 0

      this.adoptSnapshotClients()
      for (const entry of this.clients.values()) {
        if (entry.pPlayer !== 0) {
          const pPlrRoom = UNITS_GetRoom113c(this.m, entry.pPlayer) >>> 0
          if (pPlrRoom !== 0) {
            this.defaultRoomPtr = pPlrRoom
            const lvlId = DUNGEON_GetLevelIdFromRoom113c(this.m, pPlrRoom) | 0
            if (lvlId > 0) {
              this.areaId = lvlId
              this.actIdx = areaIdToActIdx113c(lvlId)
            }
          }
          break
        }
      }
      this.initialActIdx = this.actIdx
      this.initialAreaId = this.areaId
      this.initialSpawnRoomPtr = this.defaultRoomPtr
      return
    }

    this.difficultyValue = requireValidDifficulty113c(
      options.difficulty !== undefined ? options.difficulty : 0,
    )
    this.initSeedValue = options.initSeed !== undefined ? options.initSeed >>> 0 : 0x12345678
    const resolvedAreaId = options.areaId !== undefined ? options.areaId : 1
    const areaActIdx = areaIdToActIdx113c(resolvedAreaId)
    if (options.act !== undefined) {
      const validAct = requireValidActIdx113c(options.act)
      if (options.areaId !== undefined && areaActIdx !== validAct) {
        throw new RangeError(
          `Inconsistent 1.13c bridge options: act=${validAct} does not match areaId=${resolvedAreaId} (act=${areaActIdx})`,
        )
      }
      this.actIdx = validAct
    } else {
      this.actIdx = areaActIdx
    }
    this.areaId = resolvedAreaId
    this.initialQuestBuffers = normalizeInitialQuestBuffers113c(
      options.initialQuestData,
      this.difficultyValue,
    )
    this.initialWaypointBuffers = normalizeInitialWaypointBuffers113c(
      options.initialWaypointData,
      this.difficultyValue,
    )

    ensureD2CommonPathGlobals113c(this.m)
    ensureObjectsTxtTable113c(this.m)
    const hydratedSgpt = hasLoadedU32_113c(this.m, D2COMMON_SGPT_DATATABLES_VA_113C)
      ? (this.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0)
      : 0
    if (hydratedSgpt !== 0) {
      initD2GameGlobalsInMem113c(this.m, hydratedSgpt)
    }
    ensureK3SkillsSrvStRegistered113c()
    this.ensureD2GameBitMasksGlobal()

    const roomSubW = options.roomSubtileWidth !== undefined ? options.roomSubtileWidth : 80
    const roomSubH = options.roomSubtileHeight !== undefined ? options.roomSubtileHeight : 80
    const defaultRoomSubX =
      options.spawnX !== undefined ? Math.max(0, options.spawnX - (roomSubW >> 1)) : 5000
    const defaultRoomSubY =
      options.spawnY !== undefined ? Math.max(0, options.spawnY - (roomSubH >> 1)) : 5000
    const roomSubX = options.roomSubtileX !== undefined ? options.roomSubtileX : defaultRoomSubX
    const roomSubY = options.roomSubtileY !== undefined ? options.roomSubtileY : defaultRoomSubY
    let resolvedSpawnX = options.spawnX !== undefined ? options.spawnX : roomSubX + (roomSubW >> 1)
    let resolvedSpawnY =
      options.spawnY !== undefined ? options.spawnY : roomSubY + (roomSubW > 0 ? roomSubH >> 1 : 40)

    if (options.pGame !== undefined && options.pGame !== 0) {
      this.pGame = options.pGame >>> 0
      this.wGameId = this.m.u16((this.pGame + 0x28) >>> 0) || 1
      const pAct = this.m.u32((this.pGame + 0xbc + this.actIdx * 4) >>> 0) >>> 0
      this.defaultRoomPtr = pAct !== 0 ? this.m.u32((pAct + 0x10) >>> 0) >>> 0 : 0
      this.hasFullDrlgWorld = false
    } else {
      const booted = this.initFreshKernelWorld({
        initSeed: options.initSeed !== undefined ? options.initSeed : 0x12345678,
        objectSeed: options.objectSeed !== undefined ? options.objectSeed : 0x9abcdef0,
        difficulty: this.difficultyValue,
        expansion: options.expansion !== false,
        hardcore: options.hardcore === true,
        ladder: options.ladder === true,
        act: this.actIdx,
        areaId: this.areaId,
        roomSubX,
        roomSubY,
        roomSubW,
        roomSubH,
        collisionMaskAt: options.collisionMaskAt,
        drlgBundleData: options.drlgBundleData,
        explicitSpawnX: options.spawnX,
        explicitSpawnY: options.spawnY,
      })
      this.pGame = booted.pGame
      this.defaultRoomPtr = booted.pRoom
      this.wGameId = booted.wGameId
      this.hasFullDrlgWorld = booted.hasFullDrlg
      if (booted.hasFullDrlg) {
        const spawn = this.resolveFreshDrlgSpawn(options.spawnX, options.spawnY)
        this.defaultRoomPtr = spawn.pRoom
        resolvedSpawnX = spawn.spawnX
        resolvedSpawnY = spawn.spawnY
      }
    }
    this.spawnX = resolvedSpawnX
    this.spawnY = resolvedSpawnY
    this.initialActIdx = this.actIdx
    this.initialAreaId = this.areaId
    this.initialSpawnRoomPtr = this.defaultRoomPtr

    this.applyPlayersXToKernelMemory(this.playersXValue)

    this.sliceWorld = this.buildSliceWorld()
    if (this.hasFullDrlgWorld) {
      syncAndPruneSliceWorld113c(this.sliceWorld)
    }
    this.activeRevealedRooms = this.collectActiveRevealedRooms(this.defaultRoomPtr)

    this.pRecvScratch = this.m.alloc(0x600) >>> 0
    this.pSendScratch = this.m.alloc(0x210) >>> 0
    this.pSmallScratch = this.m.alloc(0x140) >>> 0
    this.virtualTickMs = (this.frame * D2GS_KERNEL_FRAME_MS_113C) >>> 0
  }

  /** Client IDs currently registered on this bridge (e.g. adopted snapshot clients). */
  getAdoptedClientIds(): readonly number[] {
    return [...this.clients.keys()]
  }

  /** Current deterministic 25fps `pGame->dwGameFrame` (`+0xA8`). */
  get frame(): number {
    return this.m.get(this.pGame, D2GameStrc.dwGameFrame) >>> 0
  }

  /** Current deterministic virtual server clock in milliseconds (`frame * 40`). */
  get tickMs(): number {
    return this.virtualTickMs >>> 0
  }

  /** Default active `D2ActiveRoomStrc*` in `SparseMemory113c`. */
  get pDefaultRoom(): number {
    return this.defaultRoomPtr >>> 0
  }

  /** Active Act index (`0..4`). */
  get currentAct(): 0 | 1 | 2 | 3 | 4 {
    return this.actIdx
  }

  /** Active `Levels.txt` area ID (`1..136`). */
  get currentAreaId(): number {
    return this.areaId
  }

  /** Game difficulty (`0` Normal, `1` Nightmare, `2` Hell). */
  get difficulty(): 0 | 1 | 2 {
    return this.difficultyValue
  }

  /** True when the live 1.13c multi-room kernel DRLG world is active (`pAct->pDrlg`). */
  get hasFullDrlg(): boolean {
    return this.sliceWorld.hasFullDrlg === true
  }

  /**
   * Resolve `pPlayerData->pQuestData[difficulty]` (`D2BitBufferStrc*`) in `SparseMemory113c`
   * via `PLAYER_GetQuestRecordForDifficulty_6FC21020_113c`.
   */
  getPlayerQuestRecordPtr(clientId: number, difficulty: 0 | 1 | 2 = this.difficultyValue): number {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0) return 0
    if (difficulty === this.difficultyValue && this.pGame !== 0) {
      return PLAYER_GetQuestRecordForDifficulty_6FC21020_113c(this.m, entry.pPlayer, this.pGame) >>> 0
    }
    const pPlayerData = this.m.get(entry.pPlayer, D2UnitStrc.pUnitData) >>> 0
    if (pPlayerData === 0) return 0
    return this.m.u32((pPlayerData + (difficulty << 2) + 0x10) >>> 0) >>> 0
  }

  /**
   * Copy the live `96`-byte (`0x60`) `D2QuestRecordStrc` buffer for `difficulty` out of
   * `SparseMemory113c` via `QUESTRECORD_CopyRecordToBuffer113c`.
   */
  getPlayerQuestDataBytes(
    clientId: number,
    difficulty: 0 | 1 | 2 = this.difficultyValue,
  ): Uint8Array {
    const out = new Uint8Array(96)
    const pQuestRec = this.getPlayerQuestRecordPtr(clientId, difficulty)
    if (pQuestRec === 0) {
      out.set(this.initialQuestBuffers[difficulty])
      return out
    }
    QUESTRECORD_CopyRecordToBuffer113c(this.m, pQuestRec, this.pSmallScratch, 0x60, 0)
    for (let i = 0; i < 96; i++) {
      out[i] = this.m.u8((this.pSmallScratch + i) >>> 0)
    }
    return out
  }

  /**
   * Resolve `pPlayerData->pWaypointData[difficulty]` (`D2WaypointDataStrc*`, `16` bytes) in
   * `SparseMemory113c` via `PLAYER_GetWaypointDataForDifficulty_6FC21720_113c`.
   */
  getPlayerWaypointDataPtr(
    clientId: number,
    difficulty: 0 | 1 | 2 = this.difficultyValue,
  ): number {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0) return 0
    if (difficulty === this.difficultyValue && this.pGame !== 0) {
      return (
        PLAYER_GetWaypointDataForDifficulty_6FC21720_113c(this.m, entry.pPlayer, this.pGame) >>> 0
      )
    }
    const pPlayerData = this.m.get(entry.pPlayer, D2UnitStrc.pUnitData) >>> 0
    if (pPlayerData === 0) return 0
    return this.m.u32((pPlayerData + (difficulty << 2) + 0x1c) >>> 0) >>> 0
  }

  /**
   * Read the live `16`-byte (`0x10`) `D2WaypointDataStrc` (`[0x02, 0x01, ...14B bitfield]`)
   * for `difficulty` out of `SparseMemory113c`.
   */
  getPlayerWaypointDataBytes(
    clientId: number,
    difficulty: 0 | 1 | 2 = this.difficultyValue,
  ): Uint8Array {
    const out = new Uint8Array(16)
    const pWpData = this.getPlayerWaypointDataPtr(clientId, difficulty)
    if (pWpData === 0) {
      out.set(this.initialWaypointBuffers[difficulty])
      return out
    }
    WAYPOINT_CopyAndValidateWaypointData113c(this.m, pWpData, this.pSmallScratch)
    for (let i = 0; i < 16; i++) {
      out[i] = this.m.u8((this.pSmallScratch + i) >>> 0)
    }
    return out
  }

  /**
   * Serialize the live `52`-byte (`0x34`, header `0x7701`) NPC intro flags section for `clientId`
   * out of `SparseMemory113c` via `PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c`.
   */
  getPlayerNpcIntroBytes(clientId: number): Uint8Array {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0) {
      return this.initialNpcIntroBuffer !== null
        ? new Uint8Array(this.initialNpcIntroBuffer)
        : createDefaultNpcIntroData()
    }
    const pPlayerData = this.m.get(entry.pPlayer, D2UnitStrc.pUnitData) >>> 0
    if (pPlayerData === 0) {
      return this.initialNpcIntroBuffer !== null
        ? new Uint8Array(this.initialNpcIntroBuffer)
        : createDefaultNpcIntroData()
    }
    for (let d = 0; d < 3; d++) {
      const pPair = this.m.u32((pPlayerData + 0x60 + d * 4) >>> 0) >>> 0
      if (pPair === 0) {
        return this.initialNpcIntroBuffer !== null
          ? new Uint8Array(this.initialNpcIntroBuffer)
          : createDefaultNpcIntroData()
      }
      const pIntroBitBuf = this.m.u32(pPair) >>> 0
      const pWelcomeBitBuf = this.m.u32((pPair + 0x04) >>> 0) >>> 0
      if (
        pIntroBitBuf === 0 ||
        pWelcomeBitBuf === 0 ||
        (this.m.u32(pIntroBitBuf) >>> 0) === 0 ||
        (this.m.u32(pWelcomeBitBuf) >>> 0) === 0
      ) {
        return this.initialNpcIntroBuffer !== null
          ? new Uint8Array(this.initialNpcIntroBuffer)
          : createDefaultNpcIntroData()
      }
    }
    const ppCurPos = this.pSmallScratch >>> 0
    const pOutStart = (this.pSmallScratch + 0x10) >>> 0
    const pOutEnd = (pOutStart + PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C) >>> 0
    this.m.setU32(ppCurPos, pOutStart)
    const rc = PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c(
      this.m,
      entry.pPlayer,
      ppCurPos,
      pOutEnd,
    )
    if (rc !== 0) {
      throw new Error(
        `PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c failed with rc=${rc}`,
      )
    }
    const out = new Uint8Array(PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C)
    for (let i = 0; i < PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C; i++) {
      out[i] = this.m.u8((pOutStart + i) >>> 0)
    }
    return out
  }

  /**
   * Check whether `areaId` has an unlocked 1.13c waypoint bit for `difficulty`.
   */
  isAreaWaypointUnlocked(
    clientId: number,
    areaId: number,
    difficulty: 0 | 1 | 2 = this.difficultyValue,
  ): boolean {
    if (WAYPOINT_GetWaypointNoFromLevelId113c(this.m, areaId, this.pSmallScratch) === 0) {
      return false
    }
    const wpIdx = this.m.u16(this.pSmallScratch) & 0xffff
    const pWpData = this.getPlayerWaypointDataPtr(clientId, difficulty)
    if (pWpData !== 0) {
      return WAYPOINT_GetWaypointState113c(this.m, pWpData, wpIdx) !== 0
    }
    const initSlice = this.initialWaypointBuffers[difficulty]
    const byteIdx = 2 + (wpIdx >> 3)
    const bitMask = 1 << (wpIdx & 7)
    return byteIdx < initSlice.byteLength && (initSlice[byteIdx]! & bitMask) !== 0
  }

  /** Current `/players 1..8` override stored in `D2GameStrc` (`+0x1D20` & `0x6FD31C1C`). */
  getPlayersX(): number {
    return this.playersXValue
  }

  /**
   * One-way read-only projection of live kernel `pPlayer->pInventory` + cursor items for `clientId`
   * (top-level items with nested `socketedItems` plus immediately following flat `location === 6`
   * socketed child entries for `.d2s` export and K5 inspection).
   */
  getPlayerOwnedItems(clientId: number): ItemData[] {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0) {
      return this.initialItems !== undefined ? this.initialItems.map((item) => ({ ...item })) : []
    }
    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
    if (pInv === 0 || m.get(pInv, D2InventoryStrc.dwSignature) !== 0x01020304) {
      return []
    }

    const out: ItemData[] = []
    const seenPtrs = new Set<number>()
    const appendProjected = (pItem: number): void => {
      const ptr = pItem >>> 0
      if (ptr === 0 || seenPtrs.has(ptr)) return
      seenPtrs.add(ptr)
      const projected = this.projectKernelOwnedItemToItemData(ptr, entry.playerUnitId, false)
      if (projected === null) return
      out.push(projected)
      if (projected.socketedItems !== undefined && projected.socketedItems.length > 0) {
        for (let i = 0; i < projected.socketedItems.length; i++) {
          out.push(projected.socketedItems[i]!)
        }
      }
    }

    let pCur = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
    let guard = 0
    while (pCur !== 0 && guard++ < 512) {
      appendProjected(pCur)
      pCur = INVENTORY_GetNextItem113c(m, pCur) >>> 0
    }
    const pCursor = INVENTORY_GetCursorItem113c(m, pInv) >>> 0
    if (pCursor !== 0) {
      appendProjected(pCursor)
    }
    return out
  }

  /**
   * Read-only projection of live kernel player corpse state for `.d2s` export, mirroring
   * `PLAYERSAVE_WriteCorpseSection_6FD0C260_113c` (`0x6FD0C260`): selects the highest-value corpse
   * registered on `pPlayer->pInventory` with `INVENTORY_GetItemCount113c > 0`.
   */
  getPlayerCorpseExportState(clientId: number): {
    readonly items: ItemData[]
    readonly x?: number
    readonly y?: number
  } {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0 || this.pGame === 0) {
      return {
        items:
          this.initialCorpseItems !== undefined
            ? this.initialCorpseItems.map((item) => ({ ...item }))
            : [],
        ...(this.initialCorpseX !== undefined ? { x: this.initialCorpseX } : {}),
        ...(this.initialCorpseY !== undefined ? { y: this.initialCorpseY } : {}),
      }
    }
    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    const pPlayerInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
    if (pPlayerInv === 0 || m.get(pPlayerInv, D2InventoryStrc.dwSignature) !== 0x01020304) {
      return { items: [] }
    }

    let pCorpseRec = INVENTORY_GetFirstCorpse113c(m, pPlayerInv) >>> 0
    let pBestCorpse = 0
    let dwBestGoldValue = 0
    let corpseGuard = 0
    while (pCorpseRec !== 0 && corpseGuard++ < 32) {
      const dwCorpseGuid = INVENTORY_GetCorpseUnitId113c(m, pCorpseRec) >>> 0
      const pCorpseUnit = SUNIT_GetServerUnit113c(m, this.pGame, UNIT_PLAYER, dwCorpseGuid) >>> 0
      if (pCorpseUnit !== 0) {
        const pCorpseInv = m.get(pCorpseUnit, D2UnitStrc.pInventory) >>> 0
        if (pCorpseInv !== 0 && (INVENTORY_GetItemCount113c(m, pCorpseInv) >>> 0) > 0) {
          let pItem = INVENTORY_GetFirstItem113c(m, pCorpseInv) >>> 0
          let dwCorpseValue = 1
          let itemGuard = 0
          while (pItem !== 0 && itemGuard++ < 512) {
            const pValidItem = INVENTORY_UnitIsItem113c(m, pItem) >>> 0
            if (pValidItem !== 0 && ITEMS_CheckItemTypeIdMemPort113c(m, pValidItem, 4) === 0) {
              const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
              const nDiff = m.u8((this.pGame + 0x6d) >>> 0)
              const pQuestRec =
                pPlayerData !== 0 ? (m.u32((pPlayerData + nDiff * 4 + 0x10) >>> 0) >>> 0) : 0
              dwCorpseValue =
                (dwCorpseValue +
                  ITEMS_GetTransactionCost113c(m, pPlayer, pValidItem, 3, pQuestRec, 0x201, 0)) >>>
                0
            }
            pItem = INVENTORY_GetNextItem113c(m, pItem) >>> 0
          }
          if (dwCorpseValue >= dwBestGoldValue) {
            dwBestGoldValue = dwCorpseValue
            pBestCorpse = pCorpseUnit
          }
        }
      }
      pCorpseRec = INVENTORY_GetNextCorpse113c(m, pCorpseRec) >>> 0
    }

    if (pBestCorpse === 0) {
      return { items: [] }
    }

    const corpseUnitId = m.get(pBestCorpse, D2UnitStrc.dwUnitId) >>> 0
    const pBestInv = m.get(pBestCorpse, D2UnitStrc.pInventory) >>> 0
    const items: ItemData[] = []
    const seenPtrs = new Set<number>()
    if (pBestInv !== 0 && m.get(pBestInv, D2InventoryStrc.dwSignature) === 0x01020304) {
      let pCur = INVENTORY_GetFirstItem113c(m, pBestInv) >>> 0
      let guard = 0
      while (pCur !== 0 && guard++ < 512) {
        if (!seenPtrs.has(pCur)) {
          seenPtrs.add(pCur)
          const projected = this.projectKernelOwnedItemToItemData(pCur, corpseUnitId, false, 0)
          if (projected !== null) {
            items.push(projected)
            if (projected.socketedItems !== undefined && projected.socketedItems.length > 0) {
              for (let i = 0; i < projected.socketedItems.length; i++) {
                items.push(projected.socketedItems[i]!)
              }
            }
          }
        }
        pCur = INVENTORY_GetNextItem113c(m, pCur) >>> 0
      }
    }
    return {
      items,
      x: UNITS_GetX113c(m, pBestCorpse) & 0xffff,
      y: UNITS_GetY113c(m, pBestCorpse) & 0xffff,
    }
  }

  /**
   * Read-only projection of live kernel mercenary header (`0x6FD0C120`) and equipped `'jf'` items
   * (`0x6FD0C1E0`) for `.d2s` export. Populates both `merc.items` and top-level `mercItems`.
   */
  getPlayerMercExportState(clientId: number): {
    readonly merc: D2sDecodedMercData
    readonly mercItems: ItemData[]
  } {
    const emptyMerc = (): { readonly merc: D2sDecodedMercData; readonly mercItems: ItemData[] } => ({
      merc: {
        dead: false,
        flags: 0,
        isDead: false,
        seed: 0,
        guid: 0,
        nameId: 0,
        typeId: 0,
        experience: 0,
        items: [],
      },
      mercItems: [],
    })

    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0 || this.pGame === 0) {
      if (this.initialMerc === undefined) return emptyMerc()
      const dead = this.initialMerc.dead || (this.initialMerc.flags & 0x10000) !== 0
      const fallbackItems =
        this.initialMercItems !== undefined
          ? this.initialMercItems.map((item) => ({ ...item }))
          : []
      return {
        merc: {
          dead,
          flags: dead ? 1 : 0,
          isDead: dead,
          seed: this.initialMerc.seed >>> 0,
          guid: this.initialMerc.seed >>> 0,
          nameId: this.initialMerc.nameId & 0xffff,
          typeId: this.initialMerc.typeId & 0xffff,
          experience: this.initialMerc.experience >>> 0,
          items: fallbackItems,
        },
        mercItems: fallbackItems,
      }
    }

    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 1, this.pGame) >>> 0
    if (pMerc === 0) {
      return emptyMerc()
    }
    const dwMercGuid = m.get(pMerc, D2UnitStrc.dwUnitId) >>> 0
    const pPetArg = PETS_FindPetArgByGuid_6FCB6570_113c(m, pPlayer, dwMercGuid) >>> 0
    if (pPetArg === 0) {
      return emptyMerc()
    }

    const bExpansion = m.u32((this.pGame + 0x70) >>> 0) >>> 0
    const seed = m.u32(pPetArg) >>> 0
    const absName = m.u16((pPetArg + 0x04) >>> 0)
    const typeId = m.u16((pPetArg + 0x08) >>> 0)
    const level = STATLIST_GetUnitStat113c(m, pMerc, STAT_LEVEL, 0) | 0
    const experience = STATLIST_GetUnitStat113c(m, pMerc, STAT_EXPERIENCE, 0) >>> 0
    let pHirelingTxt =
      DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, bExpansion, typeId, level) >>> 0
    if (pHirelingTxt === 0) {
      pHirelingTxt =
        DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, bExpansion, typeId, 1) >>> 0
    }
    if (pHirelingTxt === 0) {
      return emptyMerc()
    }
    const wNameFirst = m.u16((pHirelingTxt + 0x114) >>> 0)
    const relNameId = (absName - wNameFirst) & 0xffff
    const dead = (SUNIT_IsDeadOrDying113c(m, pMerc) | 0) !== 0

    const mercItems: ItemData[] = []
    if (bExpansion !== 0) {
      const pMercInv = m.get(pMerc, D2UnitStrc.pInventory) >>> 0
      const seenPtrs = new Set<number>()
      if (pMercInv !== 0 && m.get(pMercInv, D2InventoryStrc.dwSignature) === 0x01020304) {
        let pCur = INVENTORY_GetFirstItem113c(m, pMercInv) >>> 0
        let guard = 0
        while (pCur !== 0 && guard++ < 64) {
          if (!seenPtrs.has(pCur)) {
            seenPtrs.add(pCur)
            const projected = this.projectKernelOwnedItemToItemData(pCur, dwMercGuid, false, 1)
            if (projected !== null) {
              mercItems.push(projected)
              if (projected.socketedItems !== undefined && projected.socketedItems.length > 0) {
                for (let i = 0; i < projected.socketedItems.length; i++) {
                  mercItems.push(projected.socketedItems[i]!)
                }
              }
            }
          }
          pCur = INVENTORY_GetNextItem113c(m, pCur) >>> 0
        }
      }
    }

    return {
      merc: {
        dead,
        flags: dead ? 1 : 0,
        isDead: dead,
        seed,
        guid: seed,
        nameId: relNameId,
        typeId,
        experience,
        items: mercItems,
      },
      mercItems,
    }
  }

  /**
   * Read-only projection of live kernel Expansion Iron Golem item (`0x6FD0C020`) for `.d2s` export.
   */
  getPlayerIronGolemExportItem(clientId: number): ItemData | null {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pPlayer === 0 || this.pGame === 0) {
      return this.initialIronGolem !== undefined && this.initialIronGolem !== null
        ? { ...this.initialIronGolem }
        : null
    }
    const m = this.m
    if (m.u32((this.pGame + 0x70) >>> 0) === 0) {
      return null
    }
    const pPlayer = entry.pPlayer >>> 0
    const pPet = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 3, 1, this.pGame) >>> 0
    if (pPet === 0 || (m.get(pPet, D2UnitStrc.dwClassId) | 0) !== 0x123) {
      return null
    }
    if (SKILLS_GetSkillById113c(m, pPlayer, 0x5a, -1) === 0) {
      return null
    }
    const pPetInv = m.get(pPet, D2UnitStrc.pInventory) >>> 0
    if (pPetInv === 0) return null
    const pFirst = INVENTORY_GetFirstItem113c(m, pPetInv) >>> 0
    if (pFirst === 0) return null
    const pGolemItem = INVENTORY_UnitIsItem113c(m, pFirst) >>> 0
    if (pGolemItem === 0) return null
    const petUnitId = m.get(pPet, D2UnitStrc.dwUnitId) >>> 0
    return this.projectKernelOwnedItemToItemData(pGolemItem, petUnitId, false, 1)
  }

  /** Read live weapon-swap set (`pClient+0x45C`) and alternate left/right skills (`pPlayerData+0x84/+0x80`). */
  getPlayerWeaponSwapState(clientId: number): {
    readonly activeWeapon: 0 | 1
    readonly altLeftSkill: number
    readonly altRightSkill: number
  } {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.pClient === 0 || entry.pPlayer === 0) {
      return {
        activeWeapon: this.initialWeaponSet,
        altLeftSkill: this.initialAltLeftSkill,
        altRightSkill: this.initialAltRightSkill,
      }
    }
    const activeWeapon: 0 | 1 = this.m.u8((entry.pClient + 0x45c) >>> 0) !== 0 ? 1 : 0
    const pPlayerData = this.m.get(entry.pPlayer, D2UnitStrc.pUnitData) >>> 0
    const altLeftSkill =
      pPlayerData !== 0 ? (this.m.u32((pPlayerData + 0x84) >>> 0) >>> 0) : this.initialAltLeftSkill
    const altRightSkill =
      pPlayerData !== 0 ? (this.m.u32((pPlayerData + 0x80) >>> 0) >>> 0) : this.initialAltRightSkill
    return { activeWeapon, altLeftSkill, altRightSkill }
  }

  private getKernelItemsTxtPtrByCode(code: string): { readonly classId: number; readonly pRec: number } {
    const m = this.m
    const trimmed = code.trim()
    const pLinker = hasLoadedU32_113c(m, D2COMMON_ITEMS_CODE_LINK_VA_113C)
      ? (m.u32(D2COMMON_ITEMS_CODE_LINK_VA_113C) >>> 0)
      : 0
    const classId = pLinker !== 0 ? fogGetLinkIndex113c(m, pLinker, this.packItemCode4(trimmed)) : -1
    if (classId < 0) {
      throw new Error(`Unknown 1.13c item code "${trimmed}" in kernel ItemsTxt linker`)
    }
    const pItemsTxtBase = hasLoadedU32_113c(m, 0x6fdefb98) ? (m.u32(0x6fdefb98) >>> 0) : 0
    const nItemsTxtCount = hasLoadedU32_113c(m, 0x6fdefb94) ? (m.u32(0x6fdefb94) | 0) : 0
    if (pItemsTxtBase === 0 || classId >= nItemsTxtCount) {
      throw new Error(`Missing kernel D2ItemsTxt record for code="${trimmed}" classId=${classId}`)
    }
    const pRec = (pItemsTxtBase + Math.imul(classId, D2ItemsTxt_SIZE)) >>> 0
    return { classId, pRec }
  }

  private projectKernelOwnedItemToItemData(
    pItem: number,
    ownerId: number,
    isSocketChild: boolean,
    ownerType: 0 | 1 = 0,
  ): ItemData | null {
    const m = this.m
    const itemPtr = pItem >>> 0
    if (itemPtr === 0 || m.get(itemPtr, D2UnitStrc.dwUnitType) !== UNIT_ITEM_113C) return null
    const unitId = m.get(itemPtr, D2UnitStrc.dwUnitId) >>> 0
    const pBuf = this.pSmallScratch >>> 0
    const savedFlags = ITEMS_GetCommandFlags113c(m, itemPtr) >>> 0
    const nSerialized = ITEMS_SerializeItemToBuffer113c(m, itemPtr, pBuf, 0x13c, 1, 0, 0) | 0
    ITEMS_SetOrClearCommandFlags113c(m, itemPtr, 0xffffffff, 0)
    ITEMS_SetOrClearCommandFlags113c(m, itemPtr, savedFlags, 1)
    if (nSerialized <= 0) return null

    const rawBytes = new Uint8Array(nSerialized)
    for (let i = 0; i < nSerialized; i++) {
      rawBytes[i] = m.u8((pBuf + i) >>> 0)
    }
    const decoded = decodeItemBitstream(
      rawBytes,
      {
        opcode: 0x9c,
        action: 0,
        category: 0,
        itemId: unitId,
      },
      this.tables,
      { saveFormat: true, expectJmHeader: true },
    )
    const code = decoded.code.trim()
    const dwAnimMode = m.get(itemPtr, D2UnitStrc.dwAnimMode) >>> 0
    const loc = isSocketChild
      ? 6
      : dwAnimMode === 1
        ? 1
        : dwAnimMode === 2
          ? 2
          : dwAnimMode === 4
            ? 4
            : 0
    const bodyLoc = loc === 1 ? (ITEMS_GetBodyLocation113c(m, itemPtr) & 0xff) : 0
    const invPage = loc === 0 ? (ITEMS_GetInvPage113c(m, itemPtr) & 0xff) : 0xff
    const storePage = loc === 0 ? (invPage === 3 ? 4 : invPage === 4 ? 5 : 1) : 0
    const container =
      loc === 6
        ? ('socket' as const)
        : loc === 1
          ? ('equipment' as const)
          : loc === 2
            ? ('belt' as const)
            : loc === 4
              ? ('cursor' as const)
              : storePage === 5
                ? ('stash' as const)
                : storePage === 4
                  ? ('cube' as const)
                  : ('inventory' as const)
    const sz = this.getItemGridSize({ code, invWidth: decoded.invWidth, invHeight: decoded.invHeight })
    const gridX = loc === 0 || loc === 2 ? (decoded.gridX ?? 0) : 0
    const gridY = loc === 0 ? (decoded.gridY ?? 0) : 0

    let socketedItems: ItemData[] | undefined
    if (!isSocketChild) {
      const pItemInv = m.get(itemPtr, D2UnitStrc.pInventory) >>> 0
      if (pItemInv !== 0 && m.get(pItemInv, D2InventoryStrc.dwSignature) === 0x01020304) {
        let pChild = INVENTORY_GetFirstItem113c(m, pItemInv) >>> 0
        let guard = 0
        while (pChild !== 0 && guard++ < 16) {
          const childData = this.projectKernelOwnedItemToItemData(pChild, unitId, true)
          if (childData !== null) {
            if (socketedItems === undefined) socketedItems = []
            socketedItems.push(childData)
          }
          pChild = INVENTORY_GetNextItem113c(m, pChild) >>> 0
        }
      }
    }

    return {
      ...decoded,
      id: unitId,
      itemId: unitId,
      code,
      rawCode: code.padEnd(4, ' ').slice(0, 4),
      invWidth: sz.width,
      invHeight: sz.height,
      location: loc,
      container,
      bodyLoc,
      equippedSlot: bodyLoc,
      equipped: loc === 1,
      inSocket: isSocketChild,
      storePage,
      storagePage: storePage,
      gridX,
      gridY,
      x: gridX,
      y: gridY,
      ownerType: isSocketChild ? 4 : ownerType,
      ownerId,
      ...(socketedItems !== undefined && socketedItems.length > 0
        ? {
            socketedItems,
            usedSockets: socketedItems.length,
            socketedChildCount: socketedItems.length,
          }
        : {}),
    }
  }

  private normalizeInitialItemForJm(
    rawItem: ItemData,
    isSocketChild: boolean,
    socketedChildCount: number,
  ): ItemData {
    const code = rawItem.code.trim()
    const { pRec } = this.getKernelItemsTxtPtrByCode(code)
    const isGold = code.toLowerCase() === 'gld'
    const isCompactTxt = this.m.get(pRec, D2ItemsTxt.nDropSound) !== 0
    const isCompact = isGold || isCompactTxt

    requireValidNonCompactItemQuality113c(isCompact, rawItem.quality, code, 'initial item')

    const hasExplicitFlags = rawItem.rawFlags !== undefined || rawItem.flags !== undefined
    const defaultFlags = rawItem.identified === false ? 0 : ITEM_FLAG_IDENTIFIED_113C
    let baseFlags = Number(rawItem.rawFlags ?? rawItem.flags ?? defaultFlags) >>> 0
    if (rawItem.ethereal) baseFlags = (baseFlags | 0x00400000) >>> 0
    if (rawItem.runeword) baseFlags = (baseFlags | 0x04000000) >>> 0
    if (rawItem.personalized) baseFlags = (baseFlags | 0x01000000) >>> 0
    const resolvedIdentified =
      rawItem.identified !== undefined
        ? rawItem.identified
        : hasExplicitFlags
          ? (baseFlags & ITEM_FLAG_IDENTIFIED_113C) !== 0
          : true

    let stat194Sum = 0
    for (const s of rawItem.stats ?? []) {
      if (s.statId === STAT_ITEM_NUMSOCKETS) {
        stat194Sum = (stat194Sum + (s.value | 0)) | 0
      }
    }
    const resolvedTotalSockets = Math.max(
      0,
      Math.trunc(rawItem.totalSockets || stat194Sum || socketedChildCount || 0),
    )
    const isSocketed = Boolean(
      !isCompact &&
        !isSocketChild &&
        (rawItem.socketed ||
          (baseFlags & ITEM_FLAG_SOCKETED_113C) !== 0 ||
          resolvedTotalSockets > 0 ||
          socketedChildCount > 0),
    )

    const cleanFlags = computeCleanItemFlags113c(baseFlags, isCompact, resolvedIdentified, isSocketed)

    const filteredStats =
      isSocketed && rawItem.stats !== undefined
        ? rawItem.stats.filter((s) => s.statId !== STAT_ITEM_NUMSOCKETS)
        : rawItem.stats
    const aggregatedStats =
      filteredStats !== undefined ? this.aggregateItemStatsForBitstream(filteredStats) : undefined
    const aggregatedRunewordStats =
      rawItem.runewordStats !== undefined
        ? this.aggregateItemStatsForBitstream(rawItem.runewordStats)
        : undefined
    const aggregatedSetBonusStats =
      rawItem.setBonusStats !== undefined
        ? rawItem.setBonusStats.map((list) => ({
            index: list.index,
            stats: this.aggregateItemStatsForBitstream(list.stats),
          }))
        : undefined

    const loc = isSocketChild ? 6 : (rawItem.location ?? 0)
    const bodyLoc = loc === 1 ? (rawItem.bodyLoc ?? rawItem.equippedSlot ?? 0) : 0
    const storePage = loc === 0 ? (rawItem.storePage ?? rawItem.storagePage ?? 1) || 1 : 0
    const gridX = loc === 0 || loc === 2 ? (rawItem.gridX ?? rawItem.x ?? 0) : 0
    const gridY = loc === 0 ? (rawItem.gridY ?? rawItem.y ?? 0) : 0

    return {
      ...rawItem,
      code,
      rawCode: code.padEnd(4, ' ').slice(0, 4),
      version: rawItem.version ?? 101,
      quality: !isCompact ? (rawItem.quality ?? 2) : rawItem.quality,
      ilvl: !isCompact ? (rawItem.ilvl ?? 1) : rawItem.ilvl,
      flags: cleanFlags,
      rawFlags: cleanFlags,
      compact: isCompact,
      simple: isCompact,
      identified: resolvedIdentified,
      socketed: isSocketed,
      totalSockets: isSocketed ? resolvedTotalSockets : 0,
      socketedChildCount: isSocketChild ? 0 : socketedChildCount,
      usedSockets: isSocketChild ? 0 : socketedChildCount,
      location: loc,
      inSocket: isSocketChild,
      equipped: loc === 1,
      bodyLoc,
      equippedSlot: bodyLoc,
      storePage,
      storagePage: storePage,
      gridX,
      gridY,
      x: gridX,
      y: gridY,
      ...(aggregatedStats !== undefined ? { stats: aggregatedStats } : {}),
      ...(aggregatedRunewordStats !== undefined ? { runewordStats: aggregatedRunewordStats } : {}),
      ...(aggregatedSetBonusStats !== undefined ? { setBonusStats: aggregatedSetBonusStats } : {}),
    }
  }

  private encodeJmItemList113c(items: readonly ItemData[]): {
    readonly bytes: Uint8Array
    readonly topLevelCount: number
    readonly socketChildCount: number
  } {
    interface GroupedItem {
      readonly host: ItemData
      readonly children: ItemData[]
      readonly locPriority: number
      readonly origIndex: number
    }

    const groups: GroupedItem[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      const isFlatChild = item.location === 6 || Boolean(item.inSocket)
      if (isFlatChild) {
        if (groups.length === 0) {
          throw new Error(`Orphan socketed child item "${item.code}" in initialItems without host item`)
        }
        groups[groups.length - 1]!.children.push(item)
        continue
      }
      const loc = item.location ?? 0
      // Real 1.13c `0x6FC74810` (`ITEMS_DeserializeAndPlaceItemListFromJMStream`) loads `.d2s`
      // `JM` items in exact save-file order (assigning `dwUnitId` `1..N` sequentially). Real
      // game saves routinely store belt potions/scrolls BEFORE equipped weapons/armor (e.g.
      // `hp1[0..3], tsc, isc, sst`). Preserve exact save-file order so every item receives the
      // identical `dwUnitId` as real `D2Game.dll`; only promote an equipped belt (`bodyLoc == 8`)
      // if a hand-built list placed a row-2+ belt potion (`x >= 4`) before it, and keep any
      // cursor item (`loc == 4`) last.
      const locPriority = loc === 4 ? 2 : 1
      const nextIsFlat =
        i + 1 < items.length &&
        (items[i + 1]!.location === 6 || Boolean(items[i + 1]!.inSocket))
      const children: ItemData[] = []
      if (!nextIsFlat && item.socketedItems !== undefined && item.socketedItems.length > 0) {
        for (let c = 0; c < item.socketedItems.length; c++) {
          children.push(item.socketedItems[c]! as ItemData)
        }
      }
      groups.push({ host: item, children, locPriority, origIndex: groups.length })
    }

    const firstRow2BeltPotIdx = groups.findIndex(
      (g) => (g.host.location ?? 0) === 2 && (g.host.x ?? 0) >= 4,
    )
    const equippedBeltIdx = groups.findIndex(
      (g) => (g.host.location ?? 0) === 1 && (g.host.equippedSlot ?? g.host.bodyLoc ?? 0) === 8,
    )
    const needsBeltFirst =
      firstRow2BeltPotIdx !== -1 && equippedBeltIdx !== -1 && equippedBeltIdx > firstRow2BeltPotIdx

    groups.sort((a, b) => {
      const pa = needsBeltFirst && a.origIndex === equippedBeltIdx ? 0 : a.locPriority
      const pb = needsBeltFirst && b.origIndex === equippedBeltIdx ? 0 : b.locPriority
      return pa - pb || a.origIndex - b.origIndex
    })

    const chunks: Uint8Array[] = []
    let socketChildCount = 0
    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g]!
      const normHost = this.normalizeInitialItemForJm(grp.host, false, grp.children.length)
      chunks.push(
        encodeItemBitstream(normHost, this.tables, {
          saveFormat: true,
          includeJmHeader: true,
        }),
      )
      for (let c = 0; c < grp.children.length; c++) {
        const normChild = this.normalizeInitialItemForJm(grp.children[c]!, true, 0)
        chunks.push(
          encodeItemBitstream(normChild, this.tables, {
            saveFormat: true,
            includeJmHeader: true,
          }),
        )
        socketChildCount++
      }
    }

    let totalLen = 4
    for (let i = 0; i < chunks.length; i++) {
      totalLen += chunks[i]!.byteLength
    }
    const out = new Uint8Array(totalLen)
    out[0] = 0x4a // 'J'
    out[1] = 0x4d // 'M'
    out[2] = groups.length & 0xff
    out[3] = (groups.length >>> 8) & 0xff
    let off = 4
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i]!, off)
      off += chunks[i]!.byteLength
    }
    return { bytes: out, topLevelCount: groups.length, socketChildCount }
  }

  private loadInitialItemsIntoKernelInventory(entry: InternalClientEntry113c): void {
    if (entry.initialItemsLoaded) return
    entry.initialItemsLoaded = true
    const items = this.initialItems
    if (items === undefined || items.length === 0) return

    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    if (pPlayer === 0) return

    this.syncItemUnitIdCounters()
    const { bytes: jmBytes, topLevelCount, socketChildCount } = this.encodeJmItemList113c(items)
    const pJmBuf = m.alloc(jmBytes.byteLength + 16) >>> 0
    const pOutBytesRead = (pJmBuf + jmBytes.byteLength + 4) >>> 0
    for (let i = 0; i < jmBytes.byteLength; i++) {
      m.setU8((pJmBuf + i) >>> 0, jmBytes[i]!)
    }
    m.setU32(pOutBytesRead, 0)

    const rc =
      ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
        m,
        pJmBuf,
        this.pGame,
        pPlayer,
        0x60,
        jmBytes.byteLength,
        0,
        pOutBytesRead,
      ) | 0
    this.syncItemUnitIdCounters()

    if (rc !== 0) {
      throw new Error(
        `ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c failed for initialItems (rc=${rc})`,
      )
    }

    const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
    let placedTop = 0
    let placedChildren = 0
    const seenPtrs = new Set<number>()
    if (pInv !== 0) {
      const countItem = (pItem: number): void => {
        const ptr = pItem >>> 0
        if (ptr === 0 || seenPtrs.has(ptr)) return
        seenPtrs.add(ptr)
        placedTop++
        const pSubInv = m.get(ptr, D2UnitStrc.pInventory) >>> 0
        if (pSubInv !== 0 && m.get(pSubInv, D2InventoryStrc.dwSignature) === 0x01020304) {
          let pChild = INVENTORY_GetFirstItem113c(m, pSubInv) >>> 0
          let cGuard = 0
          while (pChild !== 0 && cGuard++ < 16) {
            placedChildren++
            pChild = INVENTORY_GetNextItem113c(m, pChild) >>> 0
          }
        }
      }
      let pCur = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
      let guard = 0
      while (pCur !== 0 && guard++ < 512) {
        countItem(pCur)
        pCur = INVENTORY_GetNextItem113c(m, pCur) >>> 0
      }
      const pCursor = INVENTORY_GetCursorItem113c(m, pInv) >>> 0
      if (pCursor !== 0) {
        countItem(pCursor)
      }
    }

    if (placedTop !== topLevelCount || placedChildren !== socketChildCount) {
      throw new Error(
        `Invalid 1.13c initialItems placement: kernel pPlayer->pInventory placed ${placedTop}/${topLevelCount} top-level items and ${placedChildren}/${socketChildCount} socketed children`,
      )
    }
  }

  /**
   * Executes the v96 `.d2s` companion load sequence strictly after player items (`0x6FC74810`) and
   * strictly before `PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c` and `QUESTS_OnClientJoinGame_6FC55090_113c`:
   * 1. Corpse section (`0x6FD0CF30`)
   * 2. Mercenary unit (`0x6FD0D960`)
   * 3. Expansion `'jf'` mercenary items (`0x6FD0CBD0`)
   * 4. Mercenary stat packets (`0x6FC68950`)
   * 5. Expansion `'kf'` Iron Golem item (`0x6FD0D880` -> `pClient + 0x484`)
   */
  private loadInitialCompanionsFromSave(entry: InternalClientEntry113c): void {
    if (this.adoptedSnapshot || entry.initialCompanionsLoaded) return
    entry.initialCompanionsLoaded = true

    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    if (pPlayer === 0 || this.pGame === 0) return
    const bExpansion = m.u32((this.pGame + 0x70) >>> 0) !== 0

    // 1. Corpse section (`D2Game:0x6FD0CF30`)
    if (this.initialCorpseItems !== undefined && this.initialCorpseItems.length > 0) {
      const { bytes: corpseJmBytes } = this.encodeJmItemList113c(this.initialCorpseItems)
      const corpseSection = new Uint8Array(16 + corpseJmBytes.byteLength)
      const corpseView = new DataView(corpseSection.buffer)
      corpseSection[0] = 0x4a // 'J'
      corpseSection[1] = 0x4d // 'M'
      corpseView.setUint16(2, 1, true)
      corpseView.setUint32(4, 0, true)
      corpseView.setUint32(8, Math.max(0, Math.round(this.initialCorpseX ?? 0)) >>> 0, true)
      corpseView.setUint32(12, Math.max(0, Math.round(this.initialCorpseY ?? 0)) >>> 0, true)
      corpseSection.set(corpseJmBytes, 16)

      const pBuf = m.alloc(corpseSection.byteLength + 16) >>> 0
      const pCurPtr = (pBuf + corpseSection.byteLength + 4) >>> 0
      const pSubErr = (pCurPtr + 4) >>> 0
      for (let i = 0; i < corpseSection.byteLength; i++) {
        m.setU8((pBuf + i) >>> 0, corpseSection[i]!)
      }
      m.setU32(pCurPtr, pBuf)
      m.setU32(pSubErr, 0)

      this.syncItemUnitIdCounters()
      const rc =
        PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(
          m,
          this.pGame,
          pPlayer,
          pCurPtr,
          (pBuf + corpseSection.byteLength) >>> 0,
          0x60,
          pSubErr,
        ) | 0
      this.syncItemUnitIdCounters()
      if (rc !== 0) {
        const subErr = m.u32(pSubErr) >>> 0
        throw new Error(
          `PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c failed (rc=0x${rc.toString(16)}, subErr=0x${subErr.toString(16)})`,
        )
      }
    }

    // 2. Mercenary unit (`D2Game:0x6FD0D960`)
    let pMerc = 0
    if (this.initialMerc !== undefined) {
      const mercFlags =
        (this.initialMerc.dead
          ? (this.initialMerc.flags >>> 0) | 0x10000
          : this.initialMerc.flags >>> 0) >>> 0
      const pMercHdr = m.alloc(16) >>> 0
      m.setU32(pMercHdr, mercFlags)
      m.setU32((pMercHdr + 0x04) >>> 0, this.initialMerc.seed >>> 0)
      m.setU16((pMercHdr + 0x08) >>> 0, this.initialMerc.nameId & 0xffff)
      m.setU16((pMercHdr + 0x0a) >>> 0, this.initialMerc.typeId & 0xffff)
      m.setU32((pMercHdr + 0x0c) >>> 0, this.initialMerc.experience >>> 0)
      pMerc = PLAYERSAVE_LoadHireling_6FD0D960_113c(m, this.pGame, pPlayer, pMercHdr) >>> 0
    }

    // 3. Expansion `'jf'` mercenary items (`D2Game:0x6FD0CBD0`)
    if (bExpansion && pMerc !== 0) {
      const mercItems = this.initialMercItems ?? []
      const { bytes: mercJmBytes } = this.encodeJmItemList113c(mercItems)
      const jfSection = new Uint8Array(2 + mercJmBytes.byteLength)
      jfSection[0] = 0x6a // 'j'
      jfSection[1] = 0x66 // 'f'
      jfSection.set(mercJmBytes, 2)

      const pBuf = m.alloc(jfSection.byteLength + 16) >>> 0
      const pCurPtr = (pBuf + jfSection.byteLength + 4) >>> 0
      const pSubErr = (pCurPtr + 4) >>> 0
      for (let i = 0; i < jfSection.byteLength; i++) {
        m.setU8((pBuf + i) >>> 0, jfSection[i]!)
      }
      m.setU32(pCurPtr, pBuf)
      m.setU32(pSubErr, 0)

      this.syncItemUnitIdCounters()
      const rc =
        PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c(
          m,
          this.pGame,
          pMerc,
          pCurPtr,
          (pBuf + jfSection.byteLength) >>> 0,
          0x60,
          pSubErr,
        ) | 0
      this.syncItemUnitIdCounters()
      if (rc !== 0) {
        const subErr = m.u32(pSubErr) >>> 0
        throw new Error(
          `PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c failed (rc=0x${rc.toString(16)}, subErr=0x${subErr.toString(16)})`,
        )
      }
    }

    // 4. Mercenary stat packets (`D2Game:0x6FC68950`)
    if (pMerc !== 0) {
      MONSTER_SendMercStatPackets9EForPlayer_6FC68950_113c(m, pPlayer, this.pGame)
    }

    // 5. Expansion `'kf'` Iron Golem item (`D2Game:0x6FD0D880` -> `pClient + 0x484`)
    if (bExpansion && this.initialIronGolem !== null && this.initialIronGolem !== undefined) {
      const golem = this.initialIronGolem
      const golemChildren = golem.socketedItems ?? []
      const normHost = this.normalizeInitialItemForJm(golem, false, golemChildren.length)
      const chunks: Uint8Array[] = [
        new Uint8Array([0x6b, 0x66, 0x01]),
        encodeItemBitstream(normHost, this.tables, {
          saveFormat: true,
          includeJmHeader: true,
        }),
      ]
      for (let c = 0; c < golemChildren.length; c++) {
        const normChild = this.normalizeInitialItemForJm(golemChildren[c]! as ItemData, true, 0)
        chunks.push(
          encodeItemBitstream(normChild, this.tables, {
            saveFormat: true,
            includeJmHeader: true,
          }),
        )
      }
      let totalLen = 0
      for (let i = 0; i < chunks.length; i++) totalLen += chunks[i]!.byteLength
      const kfSection = new Uint8Array(totalLen)
      let off = 0
      for (let i = 0; i < chunks.length; i++) {
        kfSection.set(chunks[i]!, off)
        off += chunks[i]!.byteLength
      }

      const pBuf = m.alloc(kfSection.byteLength + 16) >>> 0
      const pCurPtr = (pBuf + kfSection.byteLength + 4) >>> 0
      for (let i = 0; i < kfSection.byteLength; i++) {
        m.setU8((pBuf + i) >>> 0, kfSection[i]!)
      }
      m.setU32(pCurPtr, pBuf)

      this.syncItemUnitIdCounters()
      const rc =
        PLAYERSAVE_LoadIronGolem_6FD0D880_113c(
          m,
          this.pGame,
          pPlayer,
          pCurPtr,
          (pBuf + kfSection.byteLength) >>> 0,
          0x60,
        ) | 0
      this.syncItemUnitIdCounters()
      if (rc !== 0) {
        throw new Error(`PLAYERSAVE_LoadIronGolem_6FD0D880_113c failed (rc=0x${rc.toString(16)})`)
      }
    }
  }

  private packItemCode4(code: string): number {
    const padded = code.padEnd(4, ' ').slice(0, 4)
    return (
      ((padded.charCodeAt(0) & 0xff) |
        ((padded.charCodeAt(1) & 0xff) << 8) |
        ((padded.charCodeAt(2) & 0xff) << 16) |
        ((padded.charCodeAt(3) & 0xff) << 24)) >>>
      0
    )
  }

  private projectKernelItemUnitToItemData(
    pItem: number,
    action = 0x00,
    isSocketChild = false,
  ): ItemData | null {
    const m = this.m
    const itemPtr = pItem >>> 0
    if (itemPtr === 0) return null
    if (m.get(itemPtr, D2UnitStrc.dwUnitType) !== UNIT_ITEM_113C) return null
    const unitId = m.get(itemPtr, D2UnitStrc.dwUnitId) >>> 0
    const pBuf = this.pSmallScratch >>> 0
    const savedFlags = ITEMS_GetCommandFlags113c(m, itemPtr) >>> 0
    const nSerialized =
      ITEMS_SerializeItemToBuffer113c(m, itemPtr, pBuf, 0x13c, 1, 0, 0) | 0
    ITEMS_SetOrClearCommandFlags113c(m, itemPtr, 0xffffffff, 0)
    ITEMS_SetOrClearCommandFlags113c(m, itemPtr, savedFlags, 1)
    if (nSerialized <= 0) return null

    const rawBytes = new Uint8Array(nSerialized)
    for (let i = 0; i < nSerialized; i++) {
      rawBytes[i] = m.u8((pBuf + i) >>> 0)
    }
    const decoded = decodeItemBitstream(
      rawBytes,
      {
        opcode: 0x9c,
        action,
        category: 0,
        itemId: unitId,
      },
      this.tables,
      { saveFormat: true, expectJmHeader: true },
    )
    const code = decoded.code.trim()
    const isGold = code.toLowerCase() === 'gld'
    const posX = UNITS_GetX113c(m, itemPtr) & 0xffff
    const posY = UNITS_GetY113c(m, itemPtr) & 0xffff
    const sz = this.getItemGridSize({ code, invWidth: decoded.invWidth, invHeight: decoded.invHeight })
    const goldAmt = isGold
      ? Math.max(0, STATLIST_GetUnitStat113c(m, itemPtr, STAT_GOLD, 0) | 0)
      : decoded.goldAmount

    let socketedItems: ItemData[] | undefined
    if (!isSocketChild) {
      const pInv = m.get(itemPtr, D2UnitStrc.pInventory) >>> 0
      if (pInv !== 0 && m.get(pInv, D2InventoryStrc.dwSignature) === 0x01020304) {
        let pChild = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
        let guard = 0
        while (pChild !== 0 && guard++ < 16) {
          const childData = this.projectKernelItemUnitToItemData(pChild, 0x0c, true)
          if (childData !== null) {
            if (socketedItems === undefined) socketedItems = []
            socketedItems.push({
              ...childData,
              location: 6,
              container: 'socket',
              inSocket: true,
              ownerType: 4,
              ownerId: unitId,
            })
          }
          pChild = INVENTORY_GetNextItem113c(m, pChild) >>> 0
        }
      }
    }

    return {
      ...decoded,
      id: unitId,
      itemId: unitId,
      code,
      rawCode: code.padEnd(4, ' ').slice(0, 4),
      invWidth: sz.width,
      invHeight: sz.height,
      ...(isGold ? { goldAmount: goldAmt, quantity: goldAmt } : {}),
      ...(socketedItems !== undefined && socketedItems.length > 0
        ? {
            socketedItems,
            usedSockets: socketedItems.length,
            socketedChildCount: socketedItems.length,
          }
        : {}),
      ...(isSocketChild
        ? { location: 6, container: 'socket' as const, inSocket: true }
        : {
            location: 3,
            container: 'ground' as const,
            worldX: posX,
            worldY: posY,
            x: posX,
            y: posY,
          }),
    }
  }

  private projectKernelGroundItemRecord(pItem: number): GroundItemRecord113c | null {
    const m = this.m
    const itemPtr = pItem >>> 0
    if (itemPtr === 0) return null
    if (m.get(itemPtr, D2UnitStrc.dwUnitType) !== UNIT_ITEM_113C) return null
    const dwMode = m.get(itemPtr, D2UnitStrc.dwAnimMode) >>> 0
    if (dwMode !== 3 && dwMode !== 5) return null
    const pRoom = UNITS_GetRoom113c(m, itemPtr) >>> 0
    if (pRoom === 0) return null

    const item = this.projectKernelItemUnitToItemData(itemPtr, 0x00, false)
    if (item === null) return null
    const posX = UNITS_GetX113c(m, itemPtr) & 0xffff
    const posY = UNITS_GetY113c(m, itemPtr) & 0xffff
    const itemAreaId =
      m.u32((pRoom + 0x10) >>> 0) !== 0
        ? (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0)
        : this.areaId
    return {
      item,
      x: posX,
      y: posY,
      areaId: itemAreaId,
    }
  }

  private removeKernelGroundItem(pItem: number, itemId: number): void {
    const m = this.m
    const itemPtr = pItem >>> 0
    if (itemPtr === 0) return
    UNITROOM_RemoveUnitFromRoom113c(m, itemPtr)
    this.removeUnitFromGameHash(itemPtr, UNIT_ITEM_113C, itemId >>> 0)
    SUNIT_FreeUnit113c(m, this.pGame, itemPtr)
  }

  private aggregateItemStatsForBitstream(stats: readonly ItemStat[]): ItemStat[] {
    if (stats.length <= 1) return [...stats]
    const m = this.m
    const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const nIscCount = sgpt !== 0 ? (m.u32((sgpt + 0xbd4) >>> 0) | 0) : 0
    const pIscBase = sgpt !== 0 ? (m.u32((sgpt + 0xbcc) >>> 0) >>> 0) : 0
    if (pIscBase === 0 || nIscCount <= 0) {
      throw new Error('Kernel ItemStatCost table is not hydrated in sgptDataTables')
    }
    const out: ItemStat[] = []
    const additiveIndexByKey = new Map<string, number>()
    for (let i = 0; i < stats.length; i++) {
      const st = stats[i]!
      const statId = st.statId | 0
      let bEncode = 0
      let saveParamBits = 0
      if (statId >= 0 && statId < nIscCount) {
        const pIsc = (pIscBase + Math.imul(statId, 0x144)) >>> 0
        bEncode = m.u8((pIsc + 0x30) >>> 0)
        saveParamBits = m.u32((pIsc + 0x24) >>> 0) | 0
      }
      // D2Common.dll: `bEncode === 3` (`item_charged_skill` `(max<<8)|cur`, `0x6FD97420`) and
      // `bEncode === 4` (`*_bytime` 22-bit packed period/min/max, `0x6FD97350`) store bitfields
      // via `STATLIST_SetStat`, not additive sums (`0x6FD8A330`). Keep them unmerged.
      if (bEncode === 3 || bEncode === 4) {
        out.push(st)
        continue
      }
      const rawParam = (st.param ?? 0) | 0
      const param =
        saveParamBits > 0
          ? (rawParam & (saveParamBits >= 31 ? 0x7fffffff : (1 << saveParamBits) - 1)) >>> 0
          : 0
      const key = `${statId}:${param}`
      const existingIdx = additiveIndexByKey.get(key)
      if (existingIdx !== undefined) {
        const prev = out[existingIdx]!
        out[existingIdx] = {
          statId,
          param,
          value: ((prev.value | 0) + (st.value | 0)) | 0,
        }
      } else {
        additiveIndexByKey.set(key, out.length)
        out.push({ statId, param, value: st.value | 0 })
      }
    }
    return out.filter((st) => (st.value | 0) !== 0)
  }

  private populateKernelItemUnitFromItemData(
    pItem: number,
    itemData: ItemData,
    posX: number,
    posY: number,
    mode: 3 | 6,
  ): void {
    const m = this.m
    const itemPtr = pItem >>> 0
    const code = itemData.code.trim()
    const isGold = code.toLowerCase() === 'gld'
    const isCompactTxt = ITEMS_GetItemDropSound113c(m, itemPtr) !== 0
    const isCompact = isGold || isCompactTxt
    const hasExplicitFlags = itemData.rawFlags !== undefined || itemData.flags !== undefined
    const defaultFlags = itemData.identified === false ? 0 : ITEM_FLAG_IDENTIFIED_113C
    let baseFlags = Number(itemData.rawFlags ?? itemData.flags ?? defaultFlags) >>> 0
    if (itemData.ethereal) baseFlags = (baseFlags | 0x00400000) >>> 0
    if (itemData.runeword) baseFlags = (baseFlags | 0x04000000) >>> 0
    if (itemData.personalized) baseFlags = (baseFlags | 0x01000000) >>> 0
    const resolvedIdentified =
      itemData.identified !== undefined
        ? itemData.identified
        : hasExplicitFlags
          ? (baseFlags & ITEM_FLAG_IDENTIFIED_113C) !== 0
          : true
    let stat194Sum = 0
    for (const s of itemData.stats ?? []) {
      if (s.statId === STAT_ITEM_NUMSOCKETS) {
        stat194Sum = (stat194Sum + (s.value | 0)) | 0
      }
    }
    const stat194Val = Math.max(0, stat194Sum)
    const resolvedTotalSockets = Math.max(
      0,
      Math.trunc(itemData.totalSockets || stat194Val || itemData.socketedItems?.length || 0),
    )
    const isSocketed = Boolean(
      !isCompact &&
        (itemData.socketed || (baseFlags & ITEM_FLAG_SOCKETED_113C) !== 0 || resolvedTotalSockets > 0),
    )
    const cleanFlags = computeCleanItemFlags113c(baseFlags, isCompact, resolvedIdentified, isSocketed)
    const goldAmt = isGold
      ? Math.max(0, Math.trunc(itemData.goldAmount ?? itemData.quantity ?? 1))
      : undefined
    // 1.13c item bitstreams serialize `STAT_ITEM_NUMSOCKETS (194)` solely in the 4-bit socket
    // header (`ITEMS_ReadItemBitstream113c` calls `ITEMS_AddSockets113c`); strip stat 194 from
    // `stats` when socketed so `ITEMS_LoadStatsFromBitstream113c` never doubles socket count.
    // Aggregate duplicate additive `(statId, param)` entries into summed unique keys matching
    // 1.13c `D2StatListStrc` (`0x6FD8A330`) before encoding because `ITEMS_ReadItemBitstream113c`
    // uses overwrite `STATLIST_SetStat113c` and rejects consecutive `statId === 0`.
    const filteredStats =
      isSocketed && itemData.stats !== undefined
        ? itemData.stats.filter((s) => s.statId !== STAT_ITEM_NUMSOCKETS)
        : itemData.stats
    const aggregatedStats =
      filteredStats !== undefined ? this.aggregateItemStatsForBitstream(filteredStats) : undefined
    const aggregatedRunewordStats =
      itemData.runewordStats !== undefined
        ? this.aggregateItemStatsForBitstream(itemData.runewordStats)
        : undefined
    const aggregatedSetBonusStats =
      itemData.setBonusStats !== undefined
        ? itemData.setBonusStats.map((list) => ({
            index: list.index,
            stats: this.aggregateItemStatsForBitstream(list.stats),
          }))
        : undefined
    const encodedItem: ItemData = {
      ...itemData,
      code,
      rawCode: code.padEnd(4, ' ').slice(0, 4),
      version: itemData.version ?? 101,
      flags: cleanFlags,
      rawFlags: cleanFlags,
      compact: isCompact,
      simple: isCompact,
      identified: resolvedIdentified,
      socketed: isSocketed,
      totalSockets: isSocketed ? resolvedTotalSockets : 0,
      ...(aggregatedStats !== undefined ? { stats: aggregatedStats } : {}),
      ...(aggregatedRunewordStats !== undefined ? { runewordStats: aggregatedRunewordStats } : {}),
      ...(aggregatedSetBonusStats !== undefined ? { setBonusStats: aggregatedSetBonusStats } : {}),
      inSocket: mode === 6,
      location: mode,
      container: mode === 6 ? 'socket' : 'ground',
      ...(mode === 3
        ? { worldX: posX & 0xffff, worldY: posY & 0xffff, x: posX & 0xffff, y: posY & 0xffff }
        : { bodyLoc: 0, gridX: 0, gridY: 0, storePage: 0, storagePage: 0 }),
      ...(goldAmt !== undefined ? { goldAmount: goldAmt, quantity: goldAmt } : {}),
    }
    const bsBytes = encodeItemBitstream(encodedItem, this.tables, {
      saveFormat: true,
      includeJmHeader: true,
    })
    const bufNeeded = bsBytes.byteLength + 16
    const pBuf = (bufNeeded <= 0x140 ? this.pSmallScratch : m.alloc(bufNeeded)) >>> 0
    const pOutSock = (pBuf + bsBytes.byteLength + 4) >>> 0
    const pOutFail = (pBuf + bsBytes.byteLength + 8) >>> 0
    for (let i = 0; i < bsBytes.byteLength; i++) {
      m.setU8((pBuf + i) >>> 0, bsBytes[i]!)
    }
    m.setU32(pOutSock, 0)
    m.setU32(pOutFail, 0)
    const bytesRead =
      ITEMS_LoadStatsFromBitstream113c(
        m,
        itemPtr,
        pBuf,
        bsBytes.byteLength,
        1,
        pOutSock,
        0x60,
        pOutFail,
      ) | 0
    const failed = m.u32(pOutFail) | 0
    if (bytesRead <= 0 || failed !== 0) {
      throw new Error(
        `ITEMS_LoadStatsFromBitstream113c failed for ground item code="${code}" (bytesRead=${bytesRead}, failed=${failed})`,
      )
    }
    if (isGold && goldAmt !== undefined) {
      STATLIST_SetUnitStat113c(m, itemPtr, STAT_GOLD, goldAmt | 0, 0)
    }
    ITEMS_SetOrClearCommandFlags113c(m, itemPtr, 0x80000, 1)
    ITEMS_SetInvPage113c(m, itemPtr, 0xff)
  }

  /** List all kernel ground `UNIT_ITEM` units currently spawned in active rooms (`pGame + 0x1720`). */
  getGroundItems(): readonly GroundItemRecord113c[] {
    if (this.pGame === 0) return []
    const m = this.m
    const itemHashBase = (this.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_ITEM_113C]!) >>> 0
    const records: GroundItemRecord113c[] = []
    for (let b = 0; b < 128; b++) {
      let pUnit = m.u32((itemHashBase + (b << 2)) >>> 0) >>> 0
      let guard = 0
      while (pUnit !== 0 && guard++ < 256) {
        const rec = this.projectKernelGroundItemRecord(pUnit)
        if (rec !== null) {
          records.push(rec)
        }
        pUnit = m.get(pUnit, D2UnitStrc.pGameHashNext) >>> 0
      }
    }
    records.sort((a, b) => a.item.id - b.item.id)
    return records
  }

  /**
   * Allocate a genuine kernel ground `UNIT_ITEM` unit (`pGame + 0x1720` + `pRoom->pUnitFirst`) in
   * the active room and broadcast authentic kernel S2C `0x9C` (`0x6FCAD3D0`, `action = 0x00` or
   * `0x02`) to all in-game clients.
   */
  spawnGroundItemInRoom(
    rawItem: Partial<ItemData> & { readonly code: string },
    x: number,
    y: number,
    dropAction: 'groundSpawn' | 'drop' = 'groundSpawn',
  ): ItemData {
    const m = this.m
    const code = rawItem.code.trim()
    const sz = this.getItemGridSize({ code, invWidth: rawItem.invWidth, invHeight: rawItem.invHeight })
    const pLinker = m.u32(D2COMMON_ITEMS_CODE_LINK_VA_113C) >>> 0
    const nClassId = pLinker !== 0 ? fogGetLinkIndex113c(m, pLinker, this.packItemCode4(code)) : -1
    if (nClassId < 0) {
      throw new Error(`Unknown 1.13c item code "${code}" in kernel ItemsTxt linker`)
    }
    const { pRec } = this.getKernelItemsTxtPtrByCode(code)
    const isGold = code.toLowerCase() === 'gld'
    const isCompactTxt = m.get(pRec, D2ItemsTxt.nDropSound) !== 0
    const isCompact = isGold || isCompactTxt
    requireValidNonCompactItemQuality113c(isCompact, rawItem.quality, code, 'ground item')
    const pRoom = this.resolveRoomAtSubtile(x | 0, y | 0)
    if (pRoom === 0) {
      throw new Error(`Cannot spawn kernel ground item "${code}" without an active room`)
    }

    const validatedSocketChildren: Array<{ readonly rawChild: ItemData; readonly childClassId: number }> =
      []
    if (rawItem.socketedItems !== undefined && rawItem.socketedItems.length > 0) {
      for (let i = 0; i < rawItem.socketedItems.length; i++) {
        const rawChild = rawItem.socketedItems[i]!
        const childCode = rawChild.code.trim()
        const childClassId = fogGetLinkIndex113c(m, pLinker, this.packItemCode4(childCode))
        if (childClassId < 0) {
          throw new Error(
            `Unknown 1.13c socketed child item code "${childCode}" in kernel ItemsTxt linker`,
          )
        }
        validatedSocketChildren.push({ rawChild, childClassId })
      }
    }

    const posX = x & 0xffff
    const posY = y & 0xffff
    const requestedId =
      rawItem.id !== undefined && rawItem.id > 0
        ? rawItem.id >>> 0
        : rawItem.itemId !== undefined && rawItem.itemId > 0
          ? rawItem.itemId >>> 0
          : 0

    this.syncItemUnitIdCounters()
    if (requestedId > 0) {
      const existing = SUNIT_GetServerUnit113c(m, this.pGame, UNIT_ITEM_113C, requestedId) >>> 0
      if (existing !== 0) {
        this.removeKernelGroundItem(existing, requestedId)
      }
    }

    let pItem = 0
    if (requestedId > 0 && requestedId !== 0xffffffff) {
      const prevLastItemId = m.u32((this.pGame + 0xa0) >>> 0) >>> 0
      m.setU32((this.pGame + 0xa0) >>> 0, (requestedId - 1) >>> 0)
      try {
        pItem =
          SUNIT_AllocUnitData113c(
            m,
            UNIT_ITEM_113C,
            nClassId,
            posX,
            posY,
            this.pGame,
            pRoom,
            1,
            3,
            0,
          ) >>> 0
      } finally {
        const restored = requestedId > prevLastItemId ? requestedId : prevLastItemId
        m.setU32((this.pGame + 0xa0) >>> 0, restored >>> 0)
      }
    } else {
      pItem =
        SUNIT_AllocUnitData113c(
          m,
          UNIT_ITEM_113C,
          nClassId,
          posX,
          posY,
          this.pGame,
          pRoom,
          1,
          3,
          0,
        ) >>> 0
    }
    if (pItem === 0) {
      throw new Error(`SUNIT_AllocUnitData113c failed for ground item code="${code}"`)
    }

    const assignedId = m.get(pItem, D2UnitStrc.dwUnitId) >>> 0
    this.syncItemUnitIdCounters()

    const hasExplicitFlags = rawItem.rawFlags !== undefined || rawItem.flags !== undefined
    const defaultFlags = rawItem.identified === false ? 0 : ITEM_FLAG_IDENTIFIED_113C
    let baseFlags = Number(rawItem.rawFlags ?? rawItem.flags ?? defaultFlags) >>> 0
    if (rawItem.ethereal) baseFlags = (baseFlags | 0x00400000) >>> 0
    if (rawItem.runeword) baseFlags = (baseFlags | 0x04000000) >>> 0
    if (rawItem.personalized) baseFlags = (baseFlags | 0x01000000) >>> 0
    const resolvedIdentified =
      rawItem.identified !== undefined
        ? rawItem.identified
        : hasExplicitFlags
          ? (baseFlags & ITEM_FLAG_IDENTIFIED_113C) !== 0
          : true
    const isSocketed = Boolean(
      !isCompact &&
        (rawItem.socketed ||
          (baseFlags & ITEM_FLAG_SOCKETED_113C) !== 0 ||
          validatedSocketChildren.length > 0 ||
          (rawItem.totalSockets ?? 0) > 0),
    )
    const cleanFlags = computeCleanItemFlags113c(baseFlags, isCompact, resolvedIdentified, isSocketed)
    const normalizedInput: ItemData = {
      opcode: 0x9c,
      action: dropAction === 'drop' ? 0x02 : 0x00,
      category: 0,
      ownerType: 0,
      ownerId: 0,
      version: 101,
      bodyLoc: 0,
      equippedSlot: 0,
      gridX: 0,
      gridY: 0,
      storePage: 0,
      storagePage: 0,
      compact: isGold,
      simple: isGold,
      socketed: false,
      ethereal: false,
      runeword: false,
      personalized: false,
      isEar: false,
      newItem: false,
      starterItem: false,
      broken: false,
      inSocket: false,
      equipped: false,
      socketedChildCount: validatedSocketChildren.length,
      usedSockets: validatedSocketChildren.length,
      totalSockets: 0,
      quality: 2,
      stats: [],
      setBonusStats: [],
      runewordStats: [],
      ...rawItem,
      invWidth: sz.width,
      invHeight: sz.height,
      id: assignedId,
      itemId: assignedId,
      code,
      rawCode: code.padEnd(4, ' ').slice(0, 4),
      identified: resolvedIdentified,
      flags: cleanFlags,
      rawFlags: cleanFlags,
      location: 3,
      container: 'ground',
      worldX: posX,
      worldY: posY,
      x: posX,
      y: posY,
    }

    try {
      this.populateKernelItemUnitFromItemData(pItem, normalizedInput, posX, posY, 3)

      if (validatedSocketChildren.length > 0) {
        let pInv = m.get(pItem, D2UnitStrc.pInventory) >>> 0
        if (pInv === 0) {
          pInv = INVENTORY_AllocInventory113c(m, 0, pItem) >>> 0
        }
        if (pInv === 0) {
          throw new Error(
            `INVENTORY_AllocInventory113c failed for socketed ground item unitId=${assignedId} code="${code}"`,
          )
        }
        for (let i = 0; i < validatedSocketChildren.length; i++) {
          const { rawChild, childClassId } = validatedSocketChildren[i]!
          const childCode = rawChild.code.trim()
          const childReqId =
            rawChild.id !== undefined && rawChild.id > 0
              ? rawChild.id >>> 0
              : rawChild.itemId !== undefined && rawChild.itemId > 0
                ? rawChild.itemId >>> 0
                : 0
          this.syncItemUnitIdCounters()
          const childReqCollides =
            childReqId > 0 &&
            childReqId !== 0xffffffff &&
            (SUNIT_GetServerUnit113c(m, this.pGame, UNIT_ITEM_113C, childReqId) >>> 0) !== 0
          let pChild = 0
          if (childReqId > 0 && childReqId !== 0xffffffff && !childReqCollides) {
            const prevLast = m.u32((this.pGame + 0xa0) >>> 0) >>> 0
            m.setU32((this.pGame + 0xa0) >>> 0, (childReqId - 1) >>> 0)
            try {
              pChild =
                SUNIT_AllocUnitData113c(m, UNIT_ITEM_113C, childClassId, 0, 0, this.pGame, 0, 0, 6, 0) >>>
                0
            } finally {
              m.setU32((this.pGame + 0xa0) >>> 0, (childReqId > prevLast ? childReqId : prevLast) >>> 0)
            }
          } else {
            let nextCandidate = ((m.u32((this.pGame + 0xa0) >>> 0) >>> 0) + 1) >>> 0
            let guard = 0
            while (
              (nextCandidate === 0 ||
                (SUNIT_GetServerUnit113c(m, this.pGame, UNIT_ITEM_113C, nextCandidate) >>> 0) !== 0) &&
              guard++ < 1024
            ) {
              nextCandidate = (nextCandidate + 1) >>> 0
            }
            m.setU32((this.pGame + 0xa0) >>> 0, (nextCandidate - 1) >>> 0)
            pChild =
              SUNIT_AllocUnitData113c(m, UNIT_ITEM_113C, childClassId, 0, 0, this.pGame, 0, 0, 6, 0) >>>
              0
          }
          if (pChild === 0) {
            throw new Error(
              `SUNIT_AllocUnitData113c failed for socketed child item code="${childCode}" of unitId=${assignedId}`,
            )
          }
          const childAssignedId = m.get(pChild, D2UnitStrc.dwUnitId) >>> 0
          try {
            this.populateKernelItemUnitFromItemData(
              pChild,
              { ...rawChild, id: childAssignedId, itemId: childAssignedId },
              0,
              0,
              6,
            )
            INVENTORY_PlaceItemInSocket113c(m, pInv, pChild, 1)
            ITEMS_ActivateEquippedItemStats113c(m, pItem, pChild, 0)
            STATLIST_UpdateUnitByTimeStats113c(m, pChild, pItem)
            UNITS_ChangeAnimMode113c(m, pChild, 6)
          } catch (childErr) {
            this.removeKernelGroundItem(pChild, childAssignedId)
            throw childErr
          }
          m.setU32((pChild + 0xc4) >>> 0, (m.u32((pChild + 0xc4) >>> 0) & ~0x11) >>> 0)
          this.syncItemUnitIdCounters()
        }
      }
    } catch (err) {
      this.removeKernelGroundItem(pItem, assignedId)
      throw err
    }

    this.sliceWorld.unitsByKey.set(`${UNIT_ITEM_113C}:${assignedId}`, pItem)
    if (pRoom !== 0) {
      UNITS_SetCollisionMaskAtCoords113c(m, pItem, pRoom, posX, posY)
    }
    if (this.pGame !== 0) {
      ITEMS_ScheduleReplenishDurabilityEvent_6FC2EA70_113c(m, this.pGame, pItem)
      ITEMS_ScheduleReplenishQuantityEvent_6FC2EA10_113c(m, this.pGame, pItem)
    }

    const bAction = dropAction === 'drop' ? 0x02 : 0x00
    for (const entry of this.clients.values()) {
      if (entry.closed || entry.pClient === 0) continue
      if (m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
      S2C_SendPacket9C_ItemActionWorld113c(m, entry.pClient, pItem, bAction, 0, 0)
      if (this.getQueuedByteCount(entry.pClient) >= 0x280) {
        this.flushClientQueueToSink(entry)
      }
    }
    // Clear `UNITFLAG_ISINIT (0x10)` and `UNITFLAG_DOUPDATE (0x01)` now that `0x9C` has been
    // emitted so the next `stepFallenSliceFrame113c` frame does not re-broadcast a duplicate `0x9C`.
    m.setU32((pItem + 0xc4) >>> 0, (m.u32((pItem + 0xc4) >>> 0) & ~0x11) >>> 0)
    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()

    const projected = this.projectKernelItemUnitToItemData(pItem, bAction, false)
    if (projected === null) {
      throw new Error(`Failed to project spawned kernel ground item unitId=${assignedId} code="${code}"`)
    }
    return projected
  }

  /**
   * Find an unobstructed, walkable ground sub-tile near the local player via 1.13c
   * `ITEMS_FindFreeGroundDropCoords_6FC2E930_113c` (`COLLISION_FindFreePositionBasic`) and
   * spawn `rawItem` on the ground with authentic drop action (`0x02`).
   */
  spawnGroundItemNearPlayer(
    rawItem: Partial<ItemData> & { readonly code: string },
    clientId?: number,
  ): ItemData {
    const m = this.m
    let pPlayer = 0
    if (clientId !== undefined) {
      pPlayer = this.clients.get(clientId >>> 0)?.pPlayer ?? 0
    } else {
      for (const entry of this.clients.values()) {
        if (!entry.closed && entry.pPlayer !== 0) {
          pPlayer = entry.pPlayer
          break
        }
      }
    }
    if (pPlayer === 0) {
      throw new Error('Cannot spawn ground item: no active player unit in kernel session')
    }
    const px = UNITS_GetX113c(m, pPlayer) | 0
    const py = UNITS_GetY113c(m, pPlayer) | 0
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0

    const occupied = new Set<string>()
    for (const rec of this.getGroundItems()) {
      occupied.add(`${rec.x}:${rec.y}`)
    }

    let dropX = px
    let dropY = py
    let foundFree = false
    if (pRoom !== 0) {
      const pCenter = this.pSmallScratch >>> 0
      const pOut = (pCenter + 8) >>> 0
      m.setU32(pCenter, px >>> 0)
      m.setU32((pCenter + 4) >>> 0, py >>> 0)
      m.setU32(pOut, px >>> 0)
      m.setU32((pOut + 4) >>> 0, py >>> 0)
      const pFoundRoom = ITEMS_FindFreeGroundDropCoords_6FC2E930_113c(m, pRoom, pCenter, pOut, 1) >>> 0
      if (pFoundRoom !== 0) {
        const cx = m.u32(pOut) | 0
        const cy = m.u32((pOut + 4) >>> 0) | 0
        if (!occupied.has(`${cx}:${cy}`) && this.resolveRoomAtSubtile(cx, cy) !== 0) {
          dropX = cx
          dropY = cy
          foundFree = true
        }
      }
    }

    if (!foundFree) {
      outer: for (let radius = 0; radius <= 12; radius++) {
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue
            const candX = (px + dx) | 0
            const candY = (py + dy) | 0
            if (occupied.has(`${candX}:${candY}`)) continue
            const candRoom = this.resolveRoomAtSubtile(candX, candY)
            if (candRoom === 0) continue
            if (COLLISION_CheckMaskWithPattern1_113c(m, candRoom, candX, candY, 1, 0x3e01) !== 0) {
              continue
            }
            dropX = candX
            dropY = candY
            foundFree = true
            break outer
          }
        }
      }
    }

    const { id: _ignoredId, itemId: _ignoredItemId, ...itemWithoutId } = rawItem
    return this.spawnGroundItemInRoom(itemWithoutId, dropX, dropY, 'drop')
  }

  /**
   * Update `/players 1..8` in `SparseMemory113c` (`pGame + 0x1D20` and `0x6FD31C1C`
   * `gdwDifficultyPlayers`, read by `GAME_GetEffectivePlayerCount113c` at `0x6FC579A0`).
   */
  setPlayersX(value: number): number {
    const clamped = Math.max(1, Math.min(8, Math.floor(Number(value) || 1)))
    this.playersXValue = clamped
    this.applyPlayersXToKernelMemory(clamped)
    if (this.onPlayersXChange !== undefined) {
      this.onPlayersXChange(clamped)
    }
    return clamped
  }

  private applyPlayersXToKernelMemory(playersX: number): void {
    const next = Math.max(1, Math.min(8, playersX | 0))
    if (this.pGame !== 0) {
      const gameType = this.m.u8((this.pGame + 0x6a) >>> 0)
      if (gameType < 1 || gameType > 3) {
        this.m.setU8((this.pGame + 0x6a) >>> 0, 3)
      }
      this.m.setU32((this.pGame + 0x1d20) >>> 0, next >>> 0)
    }
    this.m.setU32(D2GAME_GDW_DIFFICULTY_PLAYERS_VA_113C, next >>> 0)
  }

  private ensureD2GameBitMasksGlobal(): void {
    const existing = hasLoadedU32_113c(this.m, D2GAME_IAT_GDW_BITMASKS_VA)
      ? (this.m.u32(D2GAME_IAT_GDW_BITMASKS_VA) >>> 0)
      : 0
    if (existing === 0) {
      const pMasks = this.m.alloc(32 * 4) >>> 0
      for (let i = 0; i < 32; i++) {
        this.m.setU32((pMasks + i * 4) >>> 0, (1 << i) >>> 0)
      }
      this.m.setU32(D2GAME_IAT_GDW_BITMASKS_VA, pMasks)
    }

    const wpTableCount = hasLoadedU32_113c(this.m, GDW_WAYPOINT_TABLE_COUNT_VA_113C)
      ? (this.m.u32(GDW_WAYPOINT_TABLE_COUNT_VA_113C) >>> 0)
      : 0
    if (wpTableCount !== 0x70) {
      for (let i = 0; i < 0x70; i++) {
        this.m.setU16((GW_WAYPOINT_TABLE_BASE_VA_113C + i * 4) >>> 0, (1 + (i >> 4)) & 0xffff)
        this.m.setU16((GW_WAYPOINT_TABLE_BASE_VA_113C + 2 + i * 4) >>> 0, (1 << (i & 15)) & 0xffff)
      }
      this.m.setU32(GDW_WAYPOINT_TABLE_COUNT_VA_113C, 0x70)
    }

    const sgptIat = hasLoadedU32_113c(this.m, D2GAME_IAT_SGPT_DATATABLES_VA)
      ? (this.m.u32(D2GAME_IAT_SGPT_DATATABLES_VA) >>> 0)
      : 0
    if (sgptIat === 0) {
      this.m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA, D2COMMON_SGPT_DATATABLES_VA_113C)
    }
  }

  private registerRoomInSliceMap(
    rPtr: number,
    roomByPtr: Map<number, MutablePathRoom113c> = this.sliceWorld.roomByPtr,
  ): void {
    if (rPtr === 0 || roomByPtr.has(rPtr)) return
    const m = this.m
    const subX = m.get(rPtr, D2ActiveRoomStrc.nSubtileX) | 0
    const subY = m.get(rPtr, D2ActiveRoomStrc.nSubtileY) | 0
    const subW = m.get(rPtr, D2ActiveRoomStrc.nSubtileWidth) | 0
    const subH = m.get(rPtr, D2ActiveRoomStrc.nSubtileHeight) | 0
    const pColl = m.get(rPtr, D2ActiveRoomStrc.pCollisionGrid) >>> 0
    const pMap = pColl !== 0 ? (m.get(pColl, D2RoomCollisionGridStrc.pMapStart) >>> 0) : 0
    const grid: SlicePathCollisionGrid113c = {
      get: (x: number, y: number): number => {
        const rx = (x | 0) - subX
        const ry = (y | 0) - subY
        if (rx < 0 || ry < 0 || rx >= subW || ry >= subH || pMap === 0) return 0xffff
        return m.u16((pMap + (ry * subW + rx) * 2) >>> 0)
      },
      set: (x: number, y: number, val: number): void => {
        const rx = (x | 0) - subX
        const ry = (y | 0) - subY
        if (rx < 0 || ry < 0 || rx >= subW || ry >= subH || pMap === 0) return
        m.setU16((pMap + (ry * subW + rx) * 2) >>> 0, val & 0xffff)
      },
    }
    roomByPtr.set(rPtr, {
      ptr: rPtr,
      subX,
      subY,
      subW,
      subH,
      isTown: DUNGEON_CheckRoomIsTown113c(m, rPtr) !== 0,
      adjacentRooms: [],
      grid,
    })
  }

  private collectActiveRevealedRooms(pRoom: number): Array<{
    readonly areaId: number
    readonly tileX: number
    readonly tileY: number
  }> {
    const out: Array<{ readonly areaId: number; readonly tileX: number; readonly tileY: number }> = []
    const seen = new Set<string>()
    if (pRoom !== 0) {
      const tileX = this.m.get(pRoom, D2ActiveRoomStrc.nTileX) & 0xffff
      const tileY = this.m.get(pRoom, D2ActiveRoomStrc.nTileY) & 0xffff
      const levelId = DUNGEON_GetLevelIdFromRoom113c(this.m, pRoom) || this.areaId
      seen.add(`${levelId}:${tileX}:${tileY}`)
      out.push({ areaId: levelId, tileX, tileY })
    }
    for (let i = 0; i < this.extraRevealedRooms.length; i++) {
      const rm = this.extraRevealedRooms[i]!
      const tileX = rm.tileX & 0xffff
      const tileY = rm.tileY & 0xffff
      const key = `${rm.areaId}:${tileX}:${tileY}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ areaId: rm.areaId, tileX, tileY })
    }
    return out
  }

  /**
   * Full-DRLG fresh boot, Single Player logon order (`Game.exe`, reproduced by `d2host-113c.exe`):
   * the freshly created game (Act allocated, no room active, no client) has run its empty frames 1
   * and 2 by the time the first `0x6B EnterGame` takes effect, and only then is the join spawn
   * location searched (`DUNGEON_FindFreeSpawnPositionInLevel`), which allocates the spawn rooms.
   * The join state therefore carries `dwGameFrame == 2` (real DLL frame-2 trace row and snapshot)
   * with the game seed untouched by rooms, and the first post-join step is frame 3.
   */
  private resolveFreshDrlgSpawn(
    explicitSpawnX: number | undefined,
    explicitSpawnY: number | undefined,
  ): { readonly pRoom: number; readonly spawnX: number; readonly spawnY: number } {
    const m = this.m
    const pGame = this.pGame
    this.buildSliceWorld()
    // Real SP logon order (`d2host-113c.c` steps 10-12):
    //   Step 10 (Frame 1): `pAct[actIdx]` is NULL -> `pEnv->dwTicks` stays `0`.
    //   Step 11 (`C2S 0x6B`): creates `pAct[actIdx]` and sends `0x03` + `0x53` with pre-Frame-2
    //     `pEnv` state (`dwTicks == 0`).
    //   Step 12 (Frame 2): `GAME_StepActEnvironmentCycles` steps `pEnv->dwTicks` (`0 -> 1` in Act 1),
    //     so Frame 2177 reaches `0x880 = 2176` -> `S2C 0x53`.
    // Because `resolveFreshDrlgSpawn` advances Frame 2 before `handleJoinGame` runs, capture the
    // pre-Frame-2 `pEnv` tuple here so initial logon `0x53` emits `dwTicks == 0` while Frame 3+
    // continues from the post-Frame-2 environment state.
    const actSlotAddr = (pGame + 0xbc + this.actIdx * 4) >>> 0
    const savedActPtr = m.u32(actSlotAddr) >>> 0
    m.setU32(actSlotAddr, 0)
    GAME_UpdateGameFrame113c(m, pGame)
    m.setU32(actSlotAddr, savedActPtr)
    const pPreEnv = savedActPtr !== 0 ? m.u32((savedActPtr + 0x04) >>> 0) >>> 0 : 0
    if (pPreEnv !== 0) {
      this.preFrame2EnvState = {
        pEnv: pPreEnv,
        dwCycleIndex: m.u32(pPreEnv) >>> 0,
        dwTicks: m.u32((pPreEnv + 0x08) >>> 0) >>> 0,
        bEclipse: m.u32((pPreEnv + 0x30) >>> 0) >>> 0,
      }
    }
    GAME_UpdateGameFrame113c(m, pGame)

    const pAct = m.u32((pGame + 0xbc + this.actIdx * 4) >>> 0) >>> 0
    const pSpawnBuf = m.alloc(16) >>> 0
    const pOutX = pSpawnBuf
    const pOutY = (pSpawnBuf + 4) >>> 0
    m.setU32(pOutX, 0)
    m.setU32(pOutY, 0)
    const pSpawnRoom =
      DUNGEON_FindFreeSpawnPositionInLevel113c(m, pAct, this.areaId, 0, pOutX, pOutY, 2) >>> 0
    if (pSpawnRoom === 0) {
      throw new Error(
        `DUNGEON_FindFreeSpawnPositionInLevel113c failed for act=${this.actIdx} areaId=${this.areaId}`,
      )
    }
    let finalRoom = pSpawnRoom
    let finalSpawnX = m.u32(pOutX) | 0
    let finalSpawnY = m.u32(pOutY) | 0
    if (explicitSpawnX !== undefined && explicitSpawnY !== undefined) {
      const explicitRoom =
        ROOM_FindRoomContainingSubtile113c(m, pSpawnRoom, explicitSpawnX | 0, explicitSpawnY | 0) >>> 0
      if (explicitRoom !== 0) {
        finalRoom = explicitRoom
        finalSpawnX = explicitSpawnX | 0
        finalSpawnY = explicitSpawnY | 0
      }
    }
    return { pRoom: finalRoom, spawnX: finalSpawnX, spawnY: finalSpawnY }
  }

  private buildSliceWorld(): FallenSliceWorld113c {
    const m = this.m
    let pTimer = m.get(this.pGame, D2GameStrc.pTimer) >>> 0
    if (pTimer === 0) {
      pTimer = EVENT_InitTimerQueue113c(m, this.pGame) >>> 0
    }
    const unitsByKey = new Map<string, number>()
    const monsterById = new Map<number, number>()
    const playerById = new Map<number, number>()
    const pathUnitByPtr = new Map<number, MutablePathUnit113c>()
    const roomByPtr = new Map<number, MutablePathRoom113c>()
    const minionIdsByLeaderId = new Map<number, number[]>()

    for (let act = 0; act < 5; act++) {
      const pAct = m.u32((this.pGame + 0xbc + act * 4) >>> 0) >>> 0
      if (pAct === 0) continue
      let rPtr = m.u32((pAct + 0x10) >>> 0) >>> 0
      let guard = 0
      while (rPtr !== 0 && guard++ < 256) {
        this.registerRoomInSliceMap(rPtr, roomByPtr)
        rPtr = m.get(rPtr, D2ActiveRoomStrc.pRoomNext) >>> 0
      }
    }

    const world: FallenSliceWorld113c = {
      m,
      pGame: this.pGame,
      pTimer,
      unitsByKey,
      monsterById,
      playerById,
      clientById: this.sliceClientById,
      pathUnitByPtr,
      roomByPtr,
      minionIdsByLeaderId,
      lastFrameOrd: [],
      lastFrameDmg: [],
      hasFullDrlg: this.hasFullDrlgWorld,
    }
    this.syncUnitIntoSliceWorld(world)
    registerSliceWorldForMem113c(m, world)
    return world
  }

  private findActiveRoomInActAtSubtile(pAct: number, subX: number, subY: number): number {
    const actPtr = pAct >>> 0
    if (actPtr === 0) return 0
    let rPtr = this.m.u32((actPtr + 0x10) >>> 0) >>> 0
    let guard = 0
    while (rPtr !== 0 && guard++ < 512) {
      const rx = this.m.get(rPtr, D2ActiveRoomStrc.nSubtileX) | 0
      const ry = this.m.get(rPtr, D2ActiveRoomStrc.nSubtileY) | 0
      const rw = this.m.get(rPtr, D2ActiveRoomStrc.nSubtileWidth) | 0
      const rh = this.m.get(rPtr, D2ActiveRoomStrc.nSubtileHeight) | 0
      if (subX >= rx && subX < rx + rw && subY >= ry && subY < ry + rh) {
        return rPtr
      }
      rPtr = this.m.get(rPtr, D2ActiveRoomStrc.pRoomNext) >>> 0
    }
    return 0
  }

  private resolveRoomAtSubtile(
    subX: number,
    subY: number,
    fallbackRoom: number = this.defaultRoomPtr,
  ): number {
    const base = fallbackRoom >>> 0
    if (base !== 0) {
      const found = ROOM_FindRoomContainingSubtile113c(this.m, base, subX | 0, subY | 0) >>> 0
      if (found !== 0) return found
    }
    if (this.pGame !== 0) {
      const pCurAct = this.m.u32((this.pGame + 0xbc + this.actIdx * 4) >>> 0) >>> 0
      const inCurAct = this.findActiveRoomInActAtSubtile(pCurAct, subX, subY)
      if (inCurAct !== 0) return inCurAct
      for (let act = 0; act < 5; act++) {
        if (act === this.actIdx) continue
        const pAct = this.m.u32((this.pGame + 0xbc + act * 4) >>> 0) >>> 0
        const inOtherAct = this.findActiveRoomInActAtSubtile(pAct, subX, subY)
        if (inOtherAct !== 0) return inOtherAct
      }
    }
    return base
  }

  private syncLivePlayerRoomAndAreaState(): void {
    if (this.adoptedSnapshot || !this.sliceWorld.hasFullDrlg) return
    for (const entry of this.clients.values()) {
      if (entry.closed || entry.pPlayer === 0) continue
      if (
        entry.pClient !== 0 &&
        (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) >>> 0) === 5
      ) {
        continue
      }
      const pPlrRoom = UNITS_GetRoom113c(this.m, entry.pPlayer) >>> 0
      if (pPlrRoom === 0) continue
      this.defaultRoomPtr = pPlrRoom
      const nextAreaId = DUNGEON_GetLevelIdFromRoom113c(this.m, pPlrRoom) | 0
      if (nextAreaId >= 1 && nextAreaId <= 136 && nextAreaId !== this.areaId) {
        this.areaId = nextAreaId
        this.actIdx = areaIdToActIdx113c(nextAreaId)
        if (this.onAreaChange !== undefined) {
          this.onAreaChange(this.areaId, this.actIdx)
        }
      }
      break
    }
  }

  private syncUnitIntoSliceWorld(world: FallenSliceWorld113c = this.sliceWorld): void {
    const m = this.m
    for (let typeIdx = 0; typeIdx < 5; typeIdx++) {
      for (let b = 0; b < 128; b++) {
        const bucketIdx = ((typeIdx << 7) + b) | 0
        let pUnit = m.get(this.pGame, D2GameStrc.pUnitHash, bucketIdx) >>> 0
        let guard = 0
        while (pUnit !== 0 && guard++ < 256) {
          const uType = m.get(pUnit, D2UnitStrc.dwUnitType) >>> 0
          const uId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
          const classId = m.get(pUnit, D2UnitStrc.dwClassId) >>> 0
          world.unitsByKey.set(`${uType}:${uId}`, pUnit)
          if (uType === UNIT_PLAYER) {
            world.playerById.set(uId, pUnit)
          } else if (uType === UNIT_MONSTER) {
            world.monsterById.set(uId, pUnit)
          }
          if (uType !== 4 && !world.pathUnitByPtr.has(pUnit)) {
            world.pathUnitByPtr.set(pUnit, {
              pUnit,
              pPath: m.get(pUnit, D2UnitStrc.pPath),
              dwUnitType: uType,
              dwClassId: classId,
              dwUnitId: uId,
              dwAnimMode: m.get(pUnit, D2UnitStrc.dwAnimMode),
              dwFlags: m.get(pUnit, D2UnitStrc.dwFlags),
              dwFlagEx: m.get(pUnit, D2UnitStrc.dwFlags2),
            })
          }
          pUnit = m.get(pUnit, D2UnitStrc.pGameHashNext) >>> 0
        }
      }
    }
  }

  private ensureMonRegForArea(areaId: number, pGame: number = this.pGame): number {
    if (pGame === 0 || areaId < 0 || areaId >= 1024) return 0
    const slotVa = (pGame + 0xf0 + areaId * 4) >>> 0
    const existing = this.m.u32(slotVa) >>> 0
    if (existing !== 0) return existing
    const pMonReg = this.m.alloc(0x2dc) >>> 0
    this.m.setU32((pMonReg + 0x2c0) >>> 0, areaId >>> 0)
    this.m.setU32(slotVa, pMonReg)
    return pMonReg
  }

  private bindRoomLogicalInfo(
    pRoomEx: number,
    tileX: number,
    tileY: number,
    tileW: number,
    tileH: number,
  ): void {
    const pLogicalInfo = this.m.alloc(D2RoomLogicalInfoStrc_SIZE) >>> 0
    const pCoordNode = this.m.alloc(D2RoomCoordListStrc_SIZE) >>> 0
    this.m.setU32((pCoordNode + 0x10) >>> 0, tileX >>> 0)
    this.m.setU32((pCoordNode + 0x14) >>> 0, tileY >>> 0)
    this.m.setU32((pCoordNode + 0x18) >>> 0, (tileX + tileW) >>> 0)
    this.m.setU32((pCoordNode + 0x1c) >>> 0, (tileY + tileH) >>> 0)
    this.m.setU8(pLogicalInfo, 0x01)
    this.m.set(pLogicalInfo, D2RoomLogicalInfoStrc.pCoordList, pCoordNode)
    this.m.set(pRoomEx, D2RoomExStrc.pLogicalRoomInfo, pLogicalInfo)
  }

  private initFreshKernelWorld(cfg: {
    readonly initSeed: number
    readonly objectSeed: number
    readonly difficulty: 0 | 1 | 2
    readonly expansion: boolean
    readonly hardcore: boolean
    readonly ladder: boolean
    readonly act: number
    readonly areaId: number
    readonly roomSubX: number
    readonly roomSubY: number
    readonly roomSubW: number
    readonly roomSubH: number
    readonly collisionMaskAt?: ((subX: number, subY: number) => number) | undefined
    readonly drlgBundleData?: DrlgBundleData113c | undefined
    readonly explicitSpawnX?: number | undefined
    readonly explicitSpawnY?: number | undefined
  }): {
    readonly pGame: number
    readonly pRoom: number
    readonly wGameId: number
    readonly spawnX: number
    readonly spawnY: number
    readonly hasFullDrlg: boolean
  } {
    const m = this.m
    syncVirtualTickCountK3_113c(m, 0)
    const pGame = m.alloc(D2GameStrc_SIZE) >>> 0
    const wGameId = 1
    m.setU16((pGame + 0x28) >>> 0, wGameId)
    m.setU8((pGame + 0x6a) >>> 0, 3)
    m.setU8((pGame + 0x6d) >>> 0, cfg.difficulty & 0xff)
    m.setU32((pGame + 0x70) >>> 0, cfg.expansion ? 1 : 0)
    m.setU32((pGame + 0x74) >>> 0, cfg.ladder ? 1 : 0)
    m.setU16((pGame + 0x78) >>> 0, cfg.expansion ? 0x65 : 2)
    m.setU32((pGame + 0x7c) >>> 0, cfg.initSeed >>> 0)
    m.setU32((pGame + 0x80) >>> 0, cfg.objectSeed >>> 0)
    SEED_InitSeed113c(m, (pGame + 0xd0) >>> 0)
    SEED_InitLowSeed113c(m, (pGame + 0xd0) >>> 0, cfg.initSeed >>> 0)
    m.set(pGame, D2GameStrc.dwGameFrame, 0)

    const pArena = m.alloc(0x20) >>> 0
    const arenaFlags = ((cfg.hardcore ? 0x0804 : 0x0004) | (cfg.expansion ? 0x00100000 : 0)) >>> 0
    m.setU32(pArena, cfg.areaId >>> 0)
    m.setU32((pArena + 0x08) >>> 0, arenaFlags)
    m.setU32((pGame + 0x1d28) >>> 0, pArena)

    EVENT_InitTimerQueue113c(m, pGame)

    // `GAME_CreateNewGame` -> `OBJRGN_AllocObjectControl` (`0x6FC2B9A0`), `QUESTS_AllocAndInitGameQuests`
    // (`0x6FC548A0`), and `NPCS_InitGameNpcControl` (`0x6FCAFBE0`) MUST precede Act allocation so
    // `ACT_AllocGameActAndInitEclipse_6FCBD6F0_113c` sees live `pQuestControl (+0x10F4)`.
    const initNpcControl = (): void => {
      if (!hasLoadedU32_113c(m, 0x6fd31c0c)) {
        m.setU32(0x6fd31c0c, 0)
      }
      if (!hasLoadedU32_113c(m, 0x6fd31c10)) {
        m.setU32(0x6fd31c10, 0)
      }
      if (!hasLoadedU32_113c(m, 0x6fd301f0)) {
        m.fill(0x6fd301f0, 0x128, 0)
      }
      for (let vIdx = 0; vIdx <= 0x10; vIdx++) {
        SUNITNPC_BuildVendorStaticTable_6FCAF1B0_113c(m, vIdx)
      }
      NPCS_InitGameNpcControl_6FCAFBE0_113c(m, pGame)
    }
    const initQuestControl = (): void => {
      hydrateD2GameQuestDescriptorData113c(m)
      QUESTS_AllocAndInitGameQuests_6FC548A0_113c(m, pGame)
    }

    if (cfg.drlgBundleData !== undefined) {
      // Full-DRLG world: real 1.13c game-creation order of the four `pGame->pGameSeed (+0xD0)` rolls
      // (DLL frame-2 snapshot): roll 1 -> `MONREG_InitGameMonsterRegionsFromGameSeed`
      // (`pGame+0xEC`), roll 2 -> `OBJRGN_AllocObjectControl` (object-control seed, mirrored in
      // `pGame+0x80`), roll 3 -> NPC control, roll 4 -> quest control.
      hydrateDrlgDataTablesIntoMemory113c(m)
      registerDrlgBundleHooks113c(m, cfg.drlgBundleData)
      MONREG_InitGameMonsterRegionsFromGameSeed_6FCEACC0_113c(m, pGame)
      if (m.u32((pGame + 0x10f0) >>> 0) === 0) {
        OBJRGN_AllocObjectControl_6FC2B9A0_113c(m, pGame)
        const pObjectCtrl = m.u32((pGame + 0x10f0) >>> 0) >>> 0
        m.setU32((pGame + 0x80) >>> 0, m.u32(pObjectCtrl) >>> 0)
      }
      initNpcControl()
      initQuestControl()
    } else {
      // Single-room sandbox stand-in (no real-DLL counterpart): keeps its historical game-seed
      // stream, i.e. `OBJRGN_AllocObjectControl` leaves `pGame->pGameSeed` untouched and quest
      // control is seeded before NPC control.
      if (m.u32((pGame + 0x10f0) >>> 0) === 0) {
        const savedObjGameSeedLo = m.u32((pGame + 0xd0) >>> 0) >>> 0
        const savedObjGameSeedHi = m.u32((pGame + 0xd4) >>> 0) >>> 0
        OBJRGN_AllocObjectControl_6FC2B9A0_113c(m, pGame)
        m.setU32((pGame + 0xd0) >>> 0, savedObjGameSeedLo)
        m.setU32((pGame + 0xd4) >>> 0, savedObjGameSeedHi)
      }
      initQuestControl()
      initNpcControl()
    }

    if (cfg.drlgBundleData !== undefined) {
      ACT_AllocGameActAndInitEclipse_6FCBD6F0_113c(m, pGame, cfg.act)
      const pAct = m.u32((pGame + 0xbc + cfg.act * 4) >>> 0) >>> 0
      if (pAct === 0) {
        throw new Error(`ACT_AllocGameActAndInitEclipse_6FCBD6F0_113c failed for act=${cfg.act}`)
      }
      // The spawn room is resolved by `resolveFreshDrlgSpawn` after the pre-join frame.
      return {
        pGame,
        pRoom: 0,
        wGameId,
        spawnX: 0,
        spawnY: 0,
        hasFullDrlg: true,
      }
    }

    this.ensureMonRegForArea(cfg.areaId, pGame)

    const pAct = m.alloc(D2ActStrc_SIZE) >>> 0
    const pActMisc = m.alloc(0x4c0) >>> 0
    const pEnv = m.alloc(0x40) >>> 0
    const pLevel = m.alloc(0x240) >>> 0
    m.setU32((pLevel + 0x1d0) >>> 0, cfg.areaId >>> 0)

    const pRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
    const tileX = Math.trunc(cfg.roomSubX / 5)
    const tileY = Math.trunc(cfg.roomSubY / 5)
    const tileW = Math.trunc(cfg.roomSubW / 5)
    const tileH = Math.trunc(cfg.roomSubH / 5)
    m.setU32((pRoomEx + 0x08) >>> 0, pAct)
    m.setU32((pRoomEx + 0x24) >>> 0, TOWN_AREA_IDS_113C.has(cfg.areaId) ? 2 : 0)
    m.setU32((pRoomEx + 0x34) >>> 0, tileX >>> 0)
    m.setU32((pRoomEx + 0x38) >>> 0, tileY >>> 0)
    m.setU32((pRoomEx + 0x3c) >>> 0, tileW >>> 0)
    m.setU32((pRoomEx + 0x40) >>> 0, tileH >>> 0)
    m.setU32((pRoomEx + 0x58) >>> 0, pLevel)
    this.bindRoomLogicalInfo(pRoomEx, tileX, tileY, tileW, tileH)

    const pRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
    m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
    m.set(pRoom, D2ActiveRoomStrc.pAct, pAct)
    m.set(pRoom, D2ActiveRoomStrc.nSubtileX, cfg.roomSubX >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nSubtileY, cfg.roomSubY >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, cfg.roomSubW >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, cfg.roomSubH >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nTileX, tileX >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nTileY, tileY >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nTileWidth, tileW >>> 0)
    m.set(pRoom, D2ActiveRoomStrc.nTileHeight, tileH >>> 0)
    m.setU32((pRoomEx + 0x28) >>> 0, pRoom)
    SEED_InitSeed113c(m, (pRoom + 0x6c) >>> 0)
    SEED_InitLowSeed113c(m, (pRoom + 0x6c) >>> 0, cfg.initSeed >>> 0)

    const ppRoomsNear = m.alloc(16) >>> 0
    m.setU32(ppRoomsNear, pRoom)
    m.set(pRoom, D2ActiveRoomStrc.ppRoomsNear, ppRoomsNear)
    m.set(pRoom, D2ActiveRoomStrc.nRoomsNear, 1)

    const maskFn =
      cfg.collisionMaskAt !== undefined
        ? cfg.collisionMaskAt
        : (sx: number, sy: number): number => {
            if (
              sx <= cfg.roomSubX ||
              sy <= cfg.roomSubY ||
              sx >= cfg.roomSubX + cfg.roomSubW - 1 ||
              sy >= cfg.roomSubY + cfg.roomSubH - 1
            ) {
              return 0x0001
            }
            return 0x0000
          }
    bindRoomCollisionGrid113c(m, pRoom, cfg.roomSubX, cfg.roomSubY, cfg.roomSubW, cfg.roomSubH, maskFn)

    m.set(pAct, D2ActStrc.dwMapSeed, cfg.initSeed >>> 0)
    m.set(pAct, D2ActStrc.nAct, cfg.act >>> 0)
    m.set(pAct, D2ActStrc.dwTownId, cfg.areaId >>> 0)
    m.set(pAct, D2ActStrc.pRoom1, pRoom)
    m.set(pAct, D2ActStrc.pEnvironment, pEnv)
    m.set(pAct, D2ActStrc.pActMisc, pActMisc)
    m.setU32((pGame + 0xbc + cfg.act * 4) >>> 0, pAct)

    return {
      pGame,
      pRoom,
      wGameId,
      spawnX: cfg.explicitSpawnX !== undefined ? cfg.explicitSpawnX : cfg.roomSubX + (cfg.roomSubW >> 1),
      spawnY: cfg.explicitSpawnY !== undefined ? cfg.explicitSpawnY : cfg.roomSubY + (cfg.roomSubH >> 1),
      hasFullDrlg: false,
    }
  }

  /** Subscribe to discrete uncompressed S2C game-stream packets emitted by `d2kern-113c`. */
  onUncompressedS2CPacket(cb: (pkt: UncompressedS2CPacketRecord113c) => void): () => void {
    this.uncompressedListeners.add(cb)
    return () => {
      this.uncompressedListeners.delete(cb)
    }
  }

  /** Subscribe to `Fog.#10223`-framed D2GS wire chunks emitted by `D2Net.#10002`. */
  onWirePacket(cb: (pkt: WireS2CPacketRecord113c) => void): () => void {
    this.wireListeners.add(cb)
    return () => {
      this.wireListeners.delete(cb)
    }
  }

  /** Drain captured discrete uncompressed S2C packets (optionally filtered by `clientId`). */
  drainUncompressedS2CPackets(clientId?: number): UncompressedS2CPacketRecord113c[] {
    if (clientId === undefined) {
      return this.uncompressedOutbox.splice(0, this.uncompressedOutbox.length)
    }
    const cid = clientId >>> 0
    const matched: UncompressedS2CPacketRecord113c[] = []
    const kept: UncompressedS2CPacketRecord113c[] = []
    for (let i = 0; i < this.uncompressedOutbox.length; i++) {
      const item = this.uncompressedOutbox[i]!
      if (item.clientId === cid) matched.push(item)
      else kept.push(item)
    }
    this.uncompressedOutbox.length = 0
    this.uncompressedOutbox.push(...kept)
    return matched
  }

  /** Drain captured `Fog.#10223` D2GS wire blocks (optionally filtered by `clientId`). */
  drainWirePackets(clientId?: number): WireS2CPacketRecord113c[] {
    if (clientId === undefined) {
      return this.wireOutbox.splice(0, this.wireOutbox.length)
    }
    const cid = clientId >>> 0
    const matched: WireS2CPacketRecord113c[] = []
    const kept: WireS2CPacketRecord113c[] = []
    for (let i = 0; i < this.wireOutbox.length; i++) {
      const item = this.wireOutbox[i]!
      if (item.clientId === cid) matched.push(item)
      else kept.push(item)
    }
    this.wireOutbox.length = 0
    this.wireOutbox.push(...kept)
    return matched
  }

  /**
   * Attach a server-side `ByteStream` endpoint (`client <-> D2gsKernelBridge113c`).
   * Automatically frames incoming C2S bytes (`0x01..0x6D`) and drains outgoing `D2Net.#10002`
   * packets onto `stream`.
   */
  attachClientStream(
    stream: ByteStream,
    options: D2gsAttachClientStreamOptions113c = {},
  ): D2gsBridgeClientHandle113c {
    const clientId =
      options.clientId !== undefined ? options.clientId >>> 0 : this.nextClientId++
    if (clientId >= this.nextClientId) {
      this.nextClientId = (clientId + 1) >>> 0
    }
    const wireFormat = options.wireFormat !== undefined ? options.wireFormat : 'compressed'
    const address = options.address !== undefined ? options.address : '127.0.0.1'
    const defaultCharName = options.defaultCharName !== undefined ? options.defaultCharName : 'Hero'
    const defaultCharClass: CharClassId =
      options.defaultCharClass !== undefined ? options.defaultCharClass : 1

    const entry = this.ensureClientEntry(clientId, {
      stream,
      address,
      defaultCharName,
      defaultCharClass,
      wireFormat,
    })

    const unsubData = stream.onData((chunk) => {
      if (entry.closed) return
      this.feedC2SStreamChunk(clientId, chunk)
    })
    const unsubClose = stream.onClose(() => {
      if (entry.closed) return
      entry.closed = true
      this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.disconnectClient_10000, this.m, [clientId])
    })
    entry.unsubs.push(unsubData, unsubClose)

    if (wireFormat === 'compressed' && options.sendCompressionGreeting !== false) {
      // `D2Net` initial server greeting `[0xAF, 0x01]` on Queue `0`:
      // `frameServerPacket113c(0, [0xAF, 0x01])` passes `[0xAF, 0x01]` raw uncompressed!
      this.m.setU8(this.pSendScratch, 0xaf)
      this.m.setU8((this.pSendScratch + 1) >>> 0, 0x01)
      this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.sendPacket_10002, this.m, [
        0,
        clientId,
        this.pSendScratch,
        2,
      ])
      this.drainSinkToConsumers()
    }

    return this.createClientHandle(entry)
  }

  /**
   * Create an in-memory `MemoryStream` pair, attach the server end to `D2gsKernelBridge113c`,
   * and connect a `D2gsSession` + `D2gsAdapter` on the client end through the full 1.13c
   * `[0xAF, 0x01] -> 0x68 -> 0x01/0x02 -> 0x6B -> 0x03..0x04` wire handshake.
   */
  connectD2gsAdapter(options: D2gsConnectAdapterOptions113c = {}): ConnectedD2gsAdapter113c {
    const [clientStream, serverStream] = createMemoryStreamPair()
    const defaultCharName = options.defaultCharName !== undefined ? options.defaultCharName : 'Hero'
    const defaultCharClass: CharClassId =
      options.defaultCharClass !== undefined ? options.defaultCharClass : 1
    const logon: D2gsGameLogonParams =
      options.logon !== undefined
        ? options.logon
        : {
            gameHash: 0xdeadbeef,
            gameToken: this.wGameId,
            charClass: defaultCharClass,
            versionByte: 0x0d,
            charName: defaultCharName,
          }

    const virtualClock: Clock =
      options.clock !== undefined
        ? options.clock
        : {
            now: () => (1000 + this.virtualTickMs) >>> 0,
            setTimeout: () => () => {},
            setInterval: () => () => {},
          }

    const session = new D2gsSession({
      stream: clientStream,
      logon,
      clock: virtualClock,
      ...(options.tap !== undefined ? { tap: options.tap } : {}),
    })
    const adapter = new D2gsAdapter({
      session,
      tables: options.tables !== undefined ? options.tables : this.tables,
      clock: virtualClock,
    })
    if (options.onEvent !== undefined) {
      adapter.onEvent(options.onEvent)
    }

    const handle = this.attachClientStream(serverStream, {
      ...options,
      defaultCharName: logon.charName,
      defaultCharClass: logon.charClass as CharClassId,
      wireFormat: 'compressed',
    })

    return {
      clientId: handle.clientId,
      adapter,
      session,
      clientStream,
      serverStream,
      handle,
    }
  }

  /** Register a headless client (without a `ByteStream`) for direct packet-level testing. */
  registerHeadlessClient(
    clientId = this.nextClientId++,
    options: Omit<D2gsAttachClientStreamOptions113c, 'clientId'> = {},
  ): D2gsBridgeClientHandle113c {
    if (clientId >= this.nextClientId) {
      this.nextClientId = (clientId + 1) >>> 0
    }
    const entry = this.ensureClientEntry(clientId >>> 0, {
      stream: null,
      address: options.address !== undefined ? options.address : '127.0.0.1',
      defaultCharName: options.defaultCharName !== undefined ? options.defaultCharName : 'Hero',
      defaultCharClass: options.defaultCharClass !== undefined ? options.defaultCharClass : 1,
      wireFormat: options.wireFormat !== undefined ? options.wireFormat : 'compressed',
    })
    return this.createClientHandle(entry)
  }

  /**
   * Feed an arbitrary raw C2S stream chunk (potentially fragmented or coalesced multiple packets)
   * through `D2gsC2sFramer` (`D2Net.#10006` `0x6FBF65D0`) into `D2NetPacketSink113c`.
   */
  feedC2SStreamChunk(clientId: number, chunk: Uint8Array): number {
    const cid = clientId >>> 0
    const entry = this.ensureClientEntry(cid, {
      stream: null,
      address: '127.0.0.1',
      defaultCharName: 'Hero',
      defaultCharClass: 1,
      wireFormat: 'compressed',
    })
    const packets = entry.framer.push(chunk)
    for (let i = 0; i < packets.length; i++) {
      this.feedC2SPacket(cid, packets[i]!)
    }
    return packets.length
  }

  /**
   * Enqueue a discrete C2S packet (`0x01..0x6D`) onto `D2NetPacketSink113c` Queue `0` (`#10035`,
   * system/handshake `0x67..0x70`) or Queue `1` (`#10016`, gameplay `0x01..0x66`).
   */
  feedC2SPacket(clientId: number, packetBytes: Uint8Array): boolean {
    if (packetBytes.byteLength === 0) return false
    const cid = clientId >>> 0
    this.ensureClientEntry(cid, {
      stream: null,
      address: '127.0.0.1',
      defaultCharName: 'Hero',
      defaultCharClass: 1,
      wireFormat: 'compressed',
    })
    const opcode = packetBytes[0]!
    const queue: 0 | 1 = isSystemQueue0C2sOpcode113c(opcode) ? 0 : 1
    const ok = this.packetSink.enqueueC2SPacket(cid, packetBytes, queue)
    if (ok && this.onC2sPacket !== undefined) {
      this.onC2sPacket(this.frame, queue, packetBytes)
    }
    if (ok && queue === 0 && this.autoProcessSystemPackets) {
      this.pumpSystemQueue0()
      this.flushAllClientQueuesToSink()
      this.drainSinkToConsumers()
    }
    return ok
  }

  /**
   * Pump all pending `D2Net` Queue `0` (`#10035`) and Queue `1` (`#10016`) C2S packets into
   * `SparseMemory113c` (`D2Game.#10040` `0x6FC4E460`) without advancing `dwGameFrame`.
   */
  pumpInboundQueues(): number {
    let processed = 0
    processed += this.pumpSystemQueue0()
    processed += this.pumpGameplayQueue1()
    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return processed
  }

  /**
   * Step exactly one deterministic 25fps (`40ms`) 1.13c server frame:
   * 1. Dequeue & dispatch all inbound C2S packets (`Queue 0` `#10035` + `Queue 1` `#10016`)
   *    while `dwGameFrame` is at `N` (`D2Game.#10040` `0x6FC4E460`).
   * 2. Advance `GAME_UpdateGameFrame113c` (`0x6FC4E050`) to `N + 1` (`+40ms` virtual clock).
   * 3. Emit post-step movement/vital sync packets (`0x0D`, `0x96`, `0x95`) and drain `D2Net.#10002`
   *    outbox to uncompressed and `ByteStream` (`Fog.#10223`) consumers.
   */
  stepFrame(): number {
    this.pumpSystemQueue0()
    this.pumpGameplayQueue1()

    const preStateByClient = new Map<number, { mode: number; x: number; y: number }>()
    if (!this.adoptedSnapshot) {
      for (const entry of this.clients.values()) {
        if (entry.closed || entry.pPlayer === 0 || entry.pClient === 0) continue
        if (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
        const pPlr = entry.pPlayer
        preStateByClient.set(entry.clientId, {
          mode: this.m.get(pPlr, D2UnitStrc.dwAnimMode) >>> 0,
          x: UNITS_GetX113c(this.m, pPlr) & 0xffff,
          y: UNITS_GetY113c(this.m, pPlr) & 0xffff,
        })
      }
    }

    GAME_UpdateGameFrame113c(this.m, this.pGame)
    this.syncItemUnitIdCounters()
    this.syncLivePlayerRoomAndAreaState()
    this.virtualTickMs = (this.virtualTickMs + D2GS_KERNEL_FRAME_MS_113C) >>> 0

    if (!this.adoptedSnapshot) {
      for (const entry of this.clients.values()) {
        const pre = preStateByClient.get(entry.clientId)
        if (pre === undefined || entry.pPlayer === 0 || entry.pClient === 0) continue
        const pPlr = entry.pPlayer
        const curMode = this.m.get(pPlr, D2UnitStrc.dwAnimMode) >>> 0
        const curX = UNITS_GetX113c(this.m, pPlr) & 0xffff
        const curY = UNITS_GetY113c(this.m, pPlr) & 0xffff
        const curHp = (STATLIST_GetUnitStat113c(this.m, pPlr, STAT_HITPOINTS, 0) >> 8) & 0x7fff
        const maxHp = Math.max(1, STATLIST_GetUnitStat113c(this.m, pPlr, STAT_MAXHP, 0) >> 8)

        const wasMoving =
          pre.mode === PLRMODE_WALK || pre.mode === PLRMODE_RUN || pre.mode === PLRMODE_TOWN_WALK
        const isNeutral = curMode === PLRMODE_NEUTRAL || curMode === PLRMODE_TOWN_NEUTRAL
        if (wasMoving && isNeutral) {
          const lifePct = Math.min(100, Math.max(0, Math.trunc((curHp * 100) / maxHp)))
          for (const recipient of this.clients.values()) {
            if (recipient.closed || recipient.pClient === 0) continue
            if (this.sliceWorld.hasFullDrlg && recipient.clientId === entry.clientId) continue
            if (this.m.u32((recipient.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) {
              continue
            }
            D2GAME_PACKET_SendUnitStop113c(
              this.m,
              recipient.pClient,
              entry.playerUnitId,
              curX,
              curY,
              lifePct,
              this.gapBCallees,
            )
          }
        }

        // Authentic `D2Game.dll:0x6FC4D500` -> `0x6FC4BE20` -> `0x6FCEC030` cadence:
        // emits `0x95` / `0x96` / `0x18`, `0x19` gold delta, and `0x1A..1C` exp update on
        // >= 10% life delta or `pClient+0x1b0 >= 10` (with pending S2C) / `>= 20` (idle).
        PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c(this.m, entry.pClient)
      }
    }

    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return this.frame
  }

  /**
   * Advance deterministic simulation time by `deltaMs` milliseconds, stepping `floor(accum / 40)`
   * 25fps frames (`D2GS_KERNEL_FRAME_MS_113C = 40`). Returns the number of frames stepped.
   */
  advanceTimeMs(deltaMs: number): number {
    if (deltaMs <= 0) return 0
    this.accumTimeMs += deltaMs
    let stepped = 0
    while (this.accumTimeMs >= D2GS_KERNEL_FRAME_MS_113C) {
      this.accumTimeMs -= D2GS_KERNEL_FRAME_MS_113C
      this.stepFrame()
      stepped++
    }
    return stepped
  }

  /**
   * Spawn a 1.13c monster unit in the active room via authentic `D2Game.dll`
   * `MONSTER_Create113c` (`0x6FD0EF10`) -> `SUNIT_AllocUnitData113c` (`0x6FD01D90`) ->
   * `MONSTER_InitMonsterUnit113c` (`0x6FCD0320`) -> `MONSTER_InitStats113c` (`0x6FCCFDB0`)
   * and broadcast S2C `0xAC AssignNpc` via `D2GAME_PACKET_SendMonsterAssign113c` (`0x6FCACA20`)
   * to all in-game clients.
   */
  createKernelMonsterInRoom(opts: SpawnBridgeMonsterOptions113c): {
    readonly pMonster: number
    readonly unitId: number
  } {
    if (!Number.isInteger(opts.classId) || opts.classId < 0 || opts.classId > 0xffffffff) {
      throw new RangeError(`Invalid 1.13c monster classId=${opts.classId} in createKernelMonsterInRoom`)
    }
    const classId = opts.classId
    const pMonStats = DATATBLS_GetMonStatsTxtRecordInline113c(this.m, classId) >>> 0
    if (pMonStats === 0) {
      throw new Error(`Unknown 1.13c MonStats classId=${classId} in createKernelMonsterInRoom`)
    }
    const pMonStats2 =
      DATATBLS_GetMonStats2TxtRecordFromMonStatsIdInline113c(this.m, classId) >>> 0
    if (pMonStats2 === 0) {
      throw new Error(`Unknown 1.13c MonStats2 record for classId=${classId} in createKernelMonsterInRoom`)
    }
    const sgpt = hasLoadedU32_113c(this.m, D2COMMON_SGPT_DATATABLES_VA_113C)
      ? (this.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0)
      : 0
    if (
      sgpt === 0 ||
      (this.m.u32((sgpt + 0xb70) >>> 0) >>> 0) === 0 ||
      (this.m.u32((sgpt + 0xb74) >>> 0) | 0) <= 0
    ) {
      throw new Error(
        `Missing 1.13c MonLvl.txt table in sgptDataTables during createKernelMonsterInRoom (classId=${classId})`,
      )
    }

    const posX = opts.x | 0
    const posY = opts.y | 0
    const pRoom = this.resolveRoomAtSubtile(posX, posY)
    if (pRoom === 0) {
      throw new Error(
        `Missing active D2ActiveRoomStrc in createKernelMonsterInRoom (classId=${classId} at ${posX},${posY})`,
      )
    }
    const roomLevelId = DUNGEON_GetLevelIdFromRoom113c(this.m, pRoom) | 0
    if (roomLevelId > 0) {
      this.ensureMonRegForArea(roomLevelId)
    }

    const animMode = opts.animMode !== undefined ? opts.animMode >>> 0 : 1
    const hasExplicitUnitId = opts.unitId !== undefined
    const explicitUnitId = hasExplicitUnitId ? opts.unitId! >>> 0 : 0
    const wFlags = ((hasExplicitUnitId ? 0x20 : 0) | 0x40 | 0x80) & 0xffff

    const pSpawnArgs = this.pSmallScratch >>> 0
    this.m.setU32((pSpawnArgs + 0x00) >>> 0, this.pGame >>> 0)
    this.m.setU32((pSpawnArgs + 0x04) >>> 0, pRoom >>> 0)
    this.m.setU32((pSpawnArgs + 0x08) >>> 0, 0)
    this.m.setU32((pSpawnArgs + 0x0c) >>> 0, classId >>> 0)
    this.m.setU32((pSpawnArgs + 0x10) >>> 0, animMode >>> 0)
    this.m.setU32((pSpawnArgs + 0x14) >>> 0, explicitUnitId >>> 0)
    this.m.setU32((pSpawnArgs + 0x18) >>> 0, posX >>> 0)
    this.m.setU32((pSpawnArgs + 0x1c) >>> 0, posY >>> 0)
    this.m.setU32((pSpawnArgs + 0x20) >>> 0, 0xffffffff)
    this.m.setU16((pSpawnArgs + 0x24) >>> 0, wFlags)

    const pMonster = MONSTER_Create113c(this.m, pSpawnArgs) >>> 0
    if (pMonster === 0) {
      throw new Error(
        `MONSTER_Create113c failed for classId=${classId} at (${posX}, ${posY}) in areaId=${this.areaId}`,
      )
    }

    const unitId = this.m.get(pMonster, D2UnitStrc.dwUnitId) >>> 0
    // Link town NPC monster units (`pMon->pInventory +0x60`) to their persistent `pNpcControl`
    // record inventory (`rec.pInv +0x04`), matching `D2Game.dll` town NPC spawn (`0x6FCAFBE0`).
    if (classId !== 0 && (this.m.u32((this.pGame + 0x1d24) >>> 0) >>> 0) !== 0) {
      const pNpcSlot =
        D2GAME_ARENA_FindPlayerSlotByUnit113c(
          this.m,
          this.pSmallScratch,
          this.pGame,
          classId >>> 0,
        ) >>> 0
      if (pNpcSlot !== 0) {
        const curMonInv = this.m.u32((pMonster + 0x60) >>> 0) >>> 0
        if (curMonInv === 0 || !hasLoadedU32_113c(this.m, curMonInv)) {
          const pSlotInv = this.m.u32((pNpcSlot + 0x04) >>> 0) >>> 0
          if (pSlotInv !== 0) {
            this.m.setU32((pMonster + 0x60) >>> 0, pSlotInv)
          }
        }
      }
    }
    if (hasExplicitUnitId) {
      const lastMonIdVa = (this.pGame + 0x94) >>> 0
      const curLastMonId = this.m.u32(lastMonIdVa) >>> 0
      if (unitId > curLastMonId) {
        this.m.setU32(lastMonIdVa, unitId)
      }
      if ((unitId + 1) >>> 0 > this.nextUnitId) {
        this.nextUnitId = (unitId + 1) >>> 0
      }
    }

    if (opts.maxHp !== undefined) {
      const maxHpVal = Math.max(1, opts.maxHp | 0)
      STATLIST_SetUnitStat113c(this.m, pMonster, STAT_MAXHP, (maxHpVal << 8) | 0, 0)
      if (opts.hp === undefined) {
        STATLIST_SetUnitStat113c(this.m, pMonster, STAT_HITPOINTS, (maxHpVal << 8) | 0, 0)
      }
    }
    if (opts.hp !== undefined) {
      const hpVal = Math.max(0, opts.hp | 0)
      STATLIST_SetUnitStat113c(this.m, pMonster, STAT_HITPOINTS, (hpVal << 8) | 0, 0)
    }

    this.syncUnitIntoSliceWorld()

    for (const entry of this.clients.values()) {
      if (entry.closed || entry.pClient === 0) continue
      if (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
      D2GAME_PACKET_SendMonsterAssign113c(
        this.m,
        pMonster,
        entry.pClient,
        D2COMMON_SGPT_DATATABLES_VA_113C,
        this.gapBCallees,
      )
    }

    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return { pMonster, unitId }
  }

  /**
   * Spawn a 1.13c object unit (`UNIT_OBJECT = 2`) in the active room (`SparseMemory113c`) and
   * broadcast 14-byte S2C `0x51 AssignObject` to all in-game clients.
   */
  spawnObjectInRoom(opts: SpawnBridgeObjectOptions113c): {
    readonly pObject: number
    readonly unitId: number
  } {
    const UNIT_OBJECT_113C = 2
    const unitId = opts.unitId !== undefined ? opts.unitId >>> 0 : this.allocUnitId()
    const mode = opts.mode !== undefined ? opts.mode & 0xff : 0
    const flags = opts.flags !== undefined ? opts.flags & 0xff : 0

    const pObject = UNITS_Create113c(
      this.m,
      UNIT_OBJECT_113C,
      opts.classId >>> 0,
      unitId,
      this.pGame,
    )
    const pObjRoom = this.resolveRoomAtSubtile(opts.x | 0, opts.y | 0)
    const objRoomAreaId = pObjRoom !== 0 ? (DUNGEON_GetLevelIdFromRoom113c(this.m, pObjRoom) | 0) : 0
    const objActIdx =
      objRoomAreaId >= 1 && objRoomAreaId <= 136 ? areaIdToActIdx113c(objRoomAreaId) : this.actIdx
    const pObjAct = this.m.u32((this.pGame + 0xbc + objActIdx * 4) >>> 0) >>> 0
    this.m.set(pObject, D2UnitStrc.nAct, objActIdx & 0xff)
    this.m.set(pObject, D2UnitStrc.pAct, pObjAct)
    this.m.set(pObject, D2UnitStrc.dwAnimMode, mode)
    this.m.setU32((pObject + 0x80) >>> 0, this.pGame)

    const pStaticPath = this.m.alloc(0x20) >>> 0
    this.m.setU32(pStaticPath, pObjRoom)
    this.m.setU32((pStaticPath + 0x0c) >>> 0, opts.x >>> 0)
    this.m.setU32((pStaticPath + 0x10) >>> 0, opts.y >>> 0)
    this.m.set(pObject, D2UnitStrc.pPath, pStaticPath)

    const pObjData = this.m.alloc(0x38) >>> 0
    const pObjTxt = DATATBLS_GetObjectsTxtRecord113c(this.m, opts.classId >>> 0) >>> 0
    this.m.setU32(pObjData, pObjTxt)
    this.m.setU8((pObjData + 0x04) >>> 0, flags)
    this.m.set(pObject, D2UnitStrc.pUnitData, pObjData)

    if (pObjRoom !== 0) {
      UNITROOM_AddUnitToRoom113c(this.m, pObject, pObjRoom)
    }
    this.insertUnitIntoGameHash(pObject, UNIT_OBJECT_113C, unitId)
    this.syncUnitIntoSliceWorld()

    const pkt = this.encodePacket0x51AssignObject(unitId, opts.classId, opts.x, opts.y, mode, flags)
    for (const entry of this.clients.values()) {
      if (entry.closed || entry.pClient === 0) continue
      if (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
      this.queueBytesToClientBuffer(this.m, entry.pClient, pkt)
      if (this.getQueuedByteCount(entry.pClient) >= 0x280) {
        this.flushClientQueueToSink(entry)
      }
    }

    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return { pObject, unitId }
  }

  private encodePacket0x51AssignObject(
    unitId: number,
    classId: number,
    x: number,
    y: number,
    mode: number,
    flags: number,
  ): Uint8Array {
    const pkt = new Uint8Array(14)
    pkt[0] = 0x51
    pkt[1] = 0x02
    pkt[2] = unitId & 0xff
    pkt[3] = (unitId >>> 8) & 0xff
    pkt[4] = (unitId >>> 16) & 0xff
    pkt[5] = (unitId >>> 24) & 0xff
    pkt[6] = classId & 0xff
    pkt[7] = (classId >>> 8) & 0xff
    pkt[8] = x & 0xff
    pkt[9] = (x >>> 8) & 0xff
    pkt[10] = y & 0xff
    pkt[11] = (y >>> 8) & 0xff
    pkt[12] = mode & 0xff
    pkt[13] = flags & 0xff
    return pkt
  }

  /**
   * Mutate a player's stat in `SparseMemory113c` via `STATLIST_SetUnitStat113c` and emit the
   * exact 1.13c `0x1D` / `0x1E` / `0x1F` attribute packet via `D2GAME_PACKET_SendStatByteWordDword113c` (`0x6FCABD00`).
   */
  setPlayerStatAndSync(clientId: number, statId: number, value: number, layer = 0): boolean {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.closed || entry.pPlayer === 0 || entry.pClient === 0) {
      return false
    }
    STATLIST_SetUnitStat113c(this.m, entry.pPlayer, statId, value, layer)
    D2GAME_PACKET_SendStatByteWordDword113c(
      this.m,
      entry.pClient,
      statId,
      value,
      this.gapBCallees,
    )
    this.syncClientSaveHeaderShadow113c(entry, statId)
    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return true
  }

  /**
   * Toggle a state on `pUnit` in `SparseMemory113c` (`STATES_ToggleState113c`) and broadcast
   * S2C `0xA7` (`DelayedState`), `0xA8` (`SetState` with `ItemStatCost` bit widths), or `0xA9` (`EndState`).
   */
  setUnitStateAndSync(
    pUnit: number,
    stateId: number,
    active: boolean,
    stateStats?: readonly ItemStat[],
  ): void {
    const u = pUnit >>> 0
    if (u === 0) return
    const unitType = this.m.get(u, D2UnitStrc.dwUnitType) & 0xff
    const unitId = this.m.get(u, D2UnitStrc.dwUnitId) >>> 0
    const st = stateId & 0xff

    STATES_ToggleState113c(this.m, u, st, active ? 1 : 0)

    if (active && stateStats !== undefined && stateStats.length > 0) {
      const pSubList = ITEMMODS_GetOrCreateStatList113c(this.m, 0, u, st, 0x40)
      if (pSubList !== 0) {
        for (let i = 0; i < stateStats.length; i++) {
          const s = stateStats[i]!
          STATLIST_SetUnitStat113c(
            this.m,
            u,
            s.statId,
            s.value,
            s.param !== undefined ? s.param : 0,
          )
        }
      }
      const pkt = this.encodePacket0xA8SetState(unitType, unitId, st, stateStats)
      for (const entry of this.clients.values()) {
        if (entry.closed || entry.pClient === 0) continue
        if (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
        this.queueBytesToClientBuffer(this.m, entry.pClient, pkt)
      }
    } else if (active) {
      for (const entry of this.clients.values()) {
        if (entry.closed || entry.pClient === 0) continue
        if (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
        const pkt = new Uint8Array(7)
        pkt[0] = 0xa7
        pkt[1] = unitType
        pkt[2] = unitId & 0xff
        pkt[3] = (unitId >>> 8) & 0xff
        pkt[4] = (unitId >>> 16) & 0xff
        pkt[5] = (unitId >>> 24) & 0xff
        pkt[6] = st
        this.queueBytesToClientBuffer(this.m, entry.pClient, pkt)
      }
    } else {
      for (const entry of this.clients.values()) {
        if (entry.closed || entry.pClient === 0) continue
        if (this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
        const pkt = new Uint8Array(7)
        pkt[0] = 0xa9
        pkt[1] = unitType
        pkt[2] = unitId & 0xff
        pkt[3] = (unitId >>> 8) & 0xff
        pkt[4] = (unitId >>> 16) & 0xff
        pkt[5] = (unitId >>> 24) & 0xff
        pkt[6] = st
        this.queueBytesToClientBuffer(this.m, entry.pClient, pkt)
      }
    }

    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
  }

  /** Emit 6-byte S2C `0x07 RoomReveal` (`MapAdd`) via `NET_SendPacket07_RoomTileCoords_6FCABF50_113c`. */
  revealRoomToClient(clientId: number, tileX: number, tileY: number, areaId = this.areaId): boolean {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.closed || entry.pClient === 0) return false
    NET_SendPacket07_RoomTileCoords_6FCABF50_113c(this.m, tileX, tileY, entry.pClient, areaId)
    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return true
  }

  /** Emit 6-byte S2C `0x08 RoomHide` (`MapRemove`) to `clientId`. */
  hideRoomFromClient(clientId: number, tileX: number, tileY: number, areaId = this.areaId): boolean {
    const entry = this.clients.get(clientId >>> 0)
    if (entry === undefined || entry.closed || entry.pClient === 0) return false
    const pkt = new Uint8Array(6)
    pkt[0] = 0x08
    pkt[1] = tileX & 0xff
    pkt[2] = (tileX >>> 8) & 0xff
    pkt[3] = tileY & 0xff
    pkt[4] = (tileY >>> 8) & 0xff
    pkt[5] = areaId & 0xff
    this.queueBytesToClientBuffer(this.m, entry.pClient, pkt)
    this.flushAllClientQueuesToSink()
    this.drainSinkToConsumers()
    return true
  }

  private encodePacket0xA8SetState(
    unitType: number,
    unitId: number,
    stateId: number,
    stats: readonly ItemStat[],
  ): Uint8Array {
    const bw = new BitWriter()
    for (let i = 0; i < stats.length; i++) {
      const s = stats[i]!
      const meta = this.tables.getStatCost(s.statId)
      if (!meta || meta.sendBits <= 0) continue
      bw.writeBits(s.statId & 0x1ff, 9)
      if (meta.sendParamBits > 0) {
        bw.writeBits((s.param !== undefined ? s.param : 0) >>> 0, meta.sendParamBits)
      }
      bw.writeBits(s.value >>> 0, meta.sendBits)
    }
    bw.writeBits(0x1ff, 9)
    const statPayload = bw.toUint8Array()
    const totalLen = 8 + statPayload.byteLength
    const pkt = new Uint8Array(totalLen)
    pkt[0] = 0xa8
    pkt[1] = unitType & 0xff
    pkt[2] = unitId & 0xff
    pkt[3] = (unitId >>> 8) & 0xff
    pkt[4] = (unitId >>> 16) & 0xff
    pkt[5] = (unitId >>> 24) & 0xff
    pkt[6] = totalLen & 0xff
    pkt[7] = stateId & 0xff
    pkt.set(statPayload, 8)
    return pkt
  }

  private adoptSnapshotClients(): void {
    const m = this.m
    const clientPtrs = new Set<number>()

    let walk = m.u32((this.pGame + 0x88) >>> 0) >>> 0
    let guard = 0
    while (walk !== 0 && guard++ < 64 && !clientPtrs.has(walk)) {
      clientPtrs.add(walk)
      walk = m.u32((walk + 0x4a8) >>> 0) >>> 0
    }

    for (const pPlr of this.sliceWorld.playerById.values()) {
      const pPlrData = m.get(pPlr, D2UnitStrc.pUnitData) >>> 0
      if (pPlrData !== 0) {
        const pPlrClient = m.u32((pPlrData + 0x9c) >>> 0) >>> 0
        if (pPlrClient !== 0) {
          clientPtrs.add(pPlrClient)
        }
      }
    }

    for (const pClient of clientPtrs) {
      // Clear any boot-hydration S2C packet queue residue (`pPacketDataHead`/`Tail`/`Free` at
      // `pClient+0x1B8..+0x1C0`) queued during snapshot equipment/skills hydration before Frame 3.
      m.setU32((pClient + 0x1b8) >>> 0, 0)
      m.setU32((pClient + 0x1bc) >>> 0, 0)
      m.setU32((pClient + 0x1c0) >>> 0, 0)
      const clientId = m.u32((pClient + D2ClientStrcOffsets.dwClientId) >>> 0) >>> 0
      let pPlayer = m.u32((pClient + D2ClientStrcOffsets.pPlayer) >>> 0) >>> 0
      if (pPlayer === 0) {
        for (const candPlr of this.sliceWorld.playerById.values()) {
          const candData = m.get(candPlr, D2UnitStrc.pUnitData) >>> 0
          if (candData !== 0 && (m.u32((candData + 0x9c) >>> 0) >>> 0) === pClient) {
            pPlayer = candPlr >>> 0
            break
          }
        }
      }
      if (pPlayer === 0) {
        throw new Error(
          `adoptSnapshotClients: snapshot client (pClient=0x${pClient.toString(16)}, clientId=${clientId}) has null pPlayer`,
        )
      }
      const playerUnitId = m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
      const rawClass = m.get(pPlayer, D2UnitStrc.dwClassId) >>> 0
      const charClass = requireValidCharClassId113c(rawClass)
      const pPlrData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
      const charName = readFixedAscii16(m, pPlrData !== 0 ? pPlrData : ((pClient + 0x0d) >>> 0))

      this.packetSink.registerClient(clientId, '127.0.0.1', this.wGameId, 1)
      const entry: InternalClientEntry113c = {
        clientId,
        pClient,
        pPlayer,
        playerUnitId,
        charName,
        charClass,
        stream: null,
        framer: new D2gsC2sFramer(),
        wireFormat: 'uncompressed',
        unsubs: [],
        activeWaypointUnitId: 0,
        initialItemsLoaded: true,
        initialCompanionsLoaded: true,
        closed: false,
      }
      this.clients.set(clientId, entry)
      if ((clientId + 1) >>> 0 > this.nextClientId) {
        this.nextClientId = (clientId + 1) >>> 0
      }
      if ((playerUnitId + 1) >>> 0 > this.nextUnitId) {
        this.nextUnitId = (playerUnitId + 1) >>> 0
      }
    }

    if (this.clients.size === 0) {
      throw new Error('adoptSnapshotClients: no client/player units found in snapshot')
    }
  }

  private ensureClientEntry(
    clientId: number,
    cfg: {
      readonly stream: ByteStream | null
      readonly address: string
      readonly defaultCharName: string
      readonly defaultCharClass: CharClassId
      readonly wireFormat: 'compressed' | 'uncompressed'
    },
  ): InternalClientEntry113c {
    const existing = this.clients.get(clientId)
    if (existing !== undefined) return existing

    const validCharClass = requireValidCharClassId113c(cfg.defaultCharClass)
    this.packetSink.registerClient(clientId, cfg.address, this.wGameId, 1)
    const pClient = this.allocD2ClientStrc(clientId, cfg.defaultCharName, validCharClass)
    const entry: InternalClientEntry113c = {
      clientId,
      pClient,
      pPlayer: 0,
      playerUnitId: 0,
      charName: cfg.defaultCharName,
      charClass: validCharClass,
      stream: cfg.stream,
      framer: new D2gsC2sFramer(),
      wireFormat: cfg.wireFormat,
      unsubs: [],
      activeWaypointUnitId: 0,
      initialItemsLoaded: false,
      initialCompanionsLoaded: false,
      closed: false,
    }
    this.clients.set(clientId, entry)
    return entry
  }

  private createClientHandle(entry: InternalClientEntry113c): D2gsBridgeClientHandle113c {
    return {
      clientId: entry.clientId,
      pClient: entry.pClient,
      stream: entry.stream,
      wireFormat: entry.wireFormat,
      getPlayerPtr: () => entry.pPlayer >>> 0,
      getPlayerUnitId: () => entry.playerUnitId >>> 0,
      getClientState: () =>
        entry.pClient !== 0
          ? this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) >>> 0
          : 0,
      close: () => {
        if (entry.closed) return
        entry.closed = true
        for (let i = 0; i < entry.unsubs.length; i++) {
          entry.unsubs[i]!()
        }
        entry.unsubs.length = 0
        this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.disconnectClient_10000, this.m, [
          entry.clientId,
        ])
        if (entry.stream !== null) {
          entry.stream.close({ kind: 'local' })
        }
      },
    }
  }

  private allocD2ClientStrc(
    clientId: number,
    charName: string,
    charClass: CharClassId,
  ): number {
    const m = this.m
    const pClient = m.alloc(D2CLIENT_STRC_SIZE_113C) >>> 0
    m.setU32((pClient + D2ClientStrcOffsets.dwClientId) >>> 0, clientId >>> 0)
    m.setU32((pClient + D2ClientStrcOffsets.dwClientState) >>> 0, 0)
    m.setU8((pClient + 0x08) >>> 0, charClass & 0xff)
    m.setU8((pClient + 0x0c) >>> 0, charClass & 0xff)
    writeFixedAscii16(m, (pClient + 0x0d) >>> 0, charName)
    m.setU32((pClient + 0x19c) >>> 0, this.virtualTickMs >>> 0)
    m.setU32((pClient + 0x1a8) >>> 0, this.pGame)
    const clientInitAct = this.hasFullDrlgWorld ? this.initialActIdx : this.actIdx
    m.setU8((pClient + 0x1ac) >>> 0, clientInitAct & 0xff)

    m.setU32((pClient + 0x1b8) >>> 0, 0)
    m.setU32((pClient + 0x1bc) >>> 0, 0)
    m.setU32((pClient + 0x1c0) >>> 0, 0)

    m.setU32((pClient + 0x3d4) >>> 0, 0x01)
    m.setU32((pClient + 0x3d8) >>> 0, this.virtualTickMs >>> 0)
    for (let slot = 0; slot < 16; slot++) {
      const slotAddr = (pClient + slot * 8) >>> 0
      m.setU16((slotAddr + 0x3dc) >>> 0, 0xffff)
      m.setU8((slotAddr + 0x3de) >>> 0, 0)
      m.setU32((slotAddr + 0x3e0) >>> 0, 0xffffffff)
    }

    m.setU32((pClient + 0x484) >>> 0, 0xffffffff)
    const prevHead = m.u32((this.pGame + 0x88) >>> 0) >>> 0
    m.setU32((pClient + 0x4a8) >>> 0, prevHead)
    m.setU32((this.pGame + 0x88) >>> 0, pClient)
    return pClient
  }

  /**
   * Keep `this.nextUnitId` (next bridge ID to allocate) and `pGame + 0xA0`
   * (`D2GameStrc.dwLastUnitId[UNIT_ITEM]`, last kernel item ID allocated) synchronized in both
   * directions for fresh-bridge worlds so kernel ground `UNIT_ITEM` GUIDs never collide with
   * bridge-managed unit IDs (leaving `adoptedSnapshot` worlds bit-for-bit untouched).
   */
  private syncItemUnitIdCounters(): void {
    if (this.adoptedSnapshot || this.pGame === 0) return
    const lastKernelItemId = this.m.u32((this.pGame + 0xa0) >>> 0) >>> 0
    if (lastKernelItemId >= (this.nextUnitId >>> 0)) {
      this.nextUnitId = (lastKernelItemId + 1) >>> 0
    }
    const desiredLast = (this.nextUnitId >>> 0) > 1 ? ((this.nextUnitId - 1) >>> 0) : 0
    if (desiredLast > lastKernelItemId) {
      this.m.setU32((this.pGame + 0xa0) >>> 0, desiredLast)
    }
  }

  private allocUnitId(): number {
    this.syncItemUnitIdCounters()
    const id = this.nextUnitId++ >>> 0
    this.syncItemUnitIdCounters()
    return id
  }

  private insertUnitIntoGameHash(pUnit: number, _unitType: number, _unitId: number): void {
    const target = pUnit >>> 0
    if (target === 0 || this.pGame === 0) return
    SUNIT_InsertServerUnit113c(this.m, this.pGame, target)
  }

  private removeUnitFromGameHash(pUnit: number, unitType: number, unitId: number): void {
    const target = pUnit >>> 0
    if (target === 0) return
    if (this.pGame !== 0) {
      SUNIT_RemoveServerUnit113c(this.m, this.pGame, target)
      this.m.set(target, D2UnitStrc.pGameHashNext, 0)
    }
    this.sliceWorld.unitsByKey.delete(`${unitType}:${unitId}`)
    if (unitType === UNIT_MONSTER) {
      this.sliceWorld.monsterById.delete(unitId)
    } else if (unitType === UNIT_PLAYER) {
      this.sliceWorld.playerById.delete(unitId)
    }
    this.sliceWorld.pathUnitByPtr.delete(target)
  }

  private queueBytesToClientBuffer(m: Memory113c, pClient: number, bytes: Uint8Array): void {
    if (pClient === 0 || bytes.byteLength === 0) return
    const pBuf =
      bytes.byteLength <= 0x140
        ? this.pSmallScratch
        : (m.alloc(bytes.byteLength) >>> 0)
    for (let i = 0; i < bytes.byteLength; i++) {
      m.setU8((pBuf + i) >>> 0, bytes[i]!)
    }
    NET_QueuePacketToClientBuffer113c(m, pClient, 1, pBuf, bytes.byteLength)
  }

  /**
   * `D2Game.#10040` (`0x6FC4E460..0x6FC4E483`) -> `0x6FCEAF30`:
   * Dequeues Queue `0` (`#10035`) system/handshake C2S packets (`0x67..0x70`) via
   * `IAT 0x6FD18B58` (`Fog.#10156`) into `SparseMemory113c`.
   */
  private pumpSystemQueue0(): number {
    let count = 0
    while (true) {
      const pktLen =
        this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.dequeueQ0_10035, this.m, [
          this.pRecvScratch,
          0x200,
        ]) | 0
      if (pktLen < 0) break
      const clientId = this.m.u32(this.pRecvScratch) >>> 0
      const pPacket = (this.pRecvScratch + 4) >>> 0
      this.handleSystemQueue0Packet(clientId, pPacket, pktLen)
      count++
    }
    return count
  }

  /**
   * `D2Game.#10040` (`0x6FC4E485..0x6FC4E4A3`) -> `0x6FCEAE80` -> `0x6FCEC550`:
   * Dequeues Queue `1` (`#10016`) gameplay C2S packets (`0x01..0x66`) via
   * `IAT 0x6FD18B54` (`Fog.#10156`) into `SparseMemory113c` and dispatches via `C2S_DispatchPacketMem113c`.
   */
  private pumpGameplayQueue1(): number {
    let count = 0
    while (true) {
      const pktLen =
        this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.dequeueQ1_10016, this.m, [
          this.pRecvScratch,
          0x200,
        ]) | 0
      if (pktLen < 0) break
      const clientId = this.m.u32(this.pRecvScratch) >>> 0
      const pPacket = (this.pRecvScratch + 4) >>> 0
      this.handleGameplayQueue1Packet(clientId, pPacket, pktLen)
      count++
    }
    return count
  }

  private handleSystemQueue0Packet(clientId: number, pPacket: number, pktLen: number): void {
    if (pktLen <= 0) return
    const entry = this.clients.get(clientId)
    if (entry === undefined || entry.closed) return
    const opcode = this.m.u8(pPacket)

    switch (opcode) {
      case 0x68: {
        // `0x68 GameLogon` (37B, `0x6FCEAFC2` -> `0x6FC4A740` -> `0x6FC4AC60`)
        if (pktLen < 37) return
        const rawClass = this.m.u8((pPacket + 7) >>> 0)
        const charClass = requireValidCharClassId113c(rawClass)
        const charName = readFixedAscii16(this.m, (pPacket + 21) >>> 0) || entry.charName
        entry.charClass = charClass
        entry.charName = charName
        this.m.setU8((entry.pClient + 0x08) >>> 0, charClass)
        this.m.setU8((entry.pClient + 0x0c) >>> 0, charClass)
        writeFixedAscii16(this.m, (entry.pClient + 0x0d) >>> 0, charName)
        this.m.setU32((entry.pClient + 0x19c) >>> 0, this.virtualTickMs >>> 0)

        this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.setClientGameTag_10021, this.m, [
          clientId,
          this.wGameId,
        ])

        // `0x6FC4AC60`: emits 8B `0x01 GameFlags` + 1B `0x00 GameLoading` and sets `dwClientState = 1`
        CLIENTS_SendHandshakeAndSetInitState1_6FC4AC60_113c(this.m, entry.pClient, this.pGame)

        // Transition `dwClientState` `1 -> 2` and emit 1B `0x02 GameLogonSuccess`
        this.queueBytesToClientBuffer(this.m, entry.pClient, new Uint8Array([0x02]))
        this.m.setU32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0, 2)
        break
      }

      case 0x6b: {
        // `0x6B EnterGame` (1B, `0x6FCEB0BA` -> `0x6FC4E360` + `0x6FC4D9B0` join state 3 -> 4)
        const curState = this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0)
        if (curState === 0) {
          CLIENTS_SendHandshakeAndSetInitState1_6FC4AC60_113c(this.m, entry.pClient, this.pGame)
          this.queueBytesToClientBuffer(this.m, entry.pClient, new Uint8Array([0x02]))
        }
        this.m.setU32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0, 3)
        this.enterGameAndSyncWorld(entry)
        break
      }

      case 0x6d: {
        // `0x6D Ping` (9B: `[0x6D, u32 tickCount, u32 delay]`, `0x6FCEAFAA` -> `0x6FC6A780`)
        if (pktLen < 9) return
        const clientTick = this.m.u32((pPacket + 1) >>> 0) >>> 0
        const delay = this.m.u32((pPacket + 5) >>> 0) >>> 0
        const sample = (this.virtualTickMs - clientTick - delay) | 0
        const pingIdx = this.m.u32((entry.pClient + 0x500) >>> 0) >>> 0
        this.m.setU32((entry.pClient + 0x4b4 + (pingIdx & 0x0f) * 4) >>> 0, sample >>> 0)
        this.m.setU32((entry.pClient + 0x500) >>> 0, (pingIdx + 1) >>> 0)
        this.m.setU32((entry.pClient + 0x3d8) >>> 0, this.virtualTickMs >>> 0)

        const pong = new Uint8Array(33)
        pong[0] = 0x8f
        this.queueBytesToClientBuffer(this.m, entry.pClient, pong)
        break
      }

      case 0x69: {
        // `0x69 LeaveGame` (1B, `0x6FCEB08A` -> `0x6FC4DC70` -> `0x6FCAA4A0` `0x06 GameLogoutSuccess` + `0x6FC4BED0` `0x5C` + `#10000`)
        this.flushClientQueueToSink(entry)
        this.m.setU8(this.pSendScratch, 0x06)
        this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.sendPacket_10002, this.m, [
          1,
          clientId,
          this.pSendScratch,
          1,
        ])
        this.drainSinkToConsumers()

        this.m.setU32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0, 5)
        if (entry.pPlayer !== 0) {
          CLIENT_BroadcastPlayerLeftPacket5C_6FC4BED0_113c(this.m, entry.pClient, this.pGame)
          const pRoom = UNITS_GetRoom113c(this.m, entry.pPlayer) >>> 0
          if (this.sliceWorld.hasFullDrlg) {
            CLIENTS_SetPlayerCurrentRoom113c(this.m, entry.pClient, 0)
            // Drop any room-hide packets queued onto the disconnecting client after `0x06`
            this.m.setU32((entry.pClient + 0x1b8) >>> 0, 0)
            this.m.setU32((entry.pClient + 0x1bc) >>> 0, 0)
            if (pRoom !== 0) {
              UNITROOM_RemoveUnitFromRoom113c(this.m, entry.pPlayer)
            }
          } else if (pRoom !== 0) {
            UNITROOM_RemoveUnitFromRoom113c(this.m, entry.pPlayer)
            DUNGEON_RemoveClientFromRoom113c(this.m, pRoom, entry.pClient)
          }
          this.removeUnitFromGameHash(entry.pPlayer, UNIT_PLAYER, entry.playerUnitId)
        }
        // Unlink disconnected client from `pGame->pClientList (+0x88)` so `0x6FC4D9B0` does not
        // treat `dwClientState == 5` as an active act-transitioning client on future frames.
        let pPrev = 0
        let pCur = this.m.u32((this.pGame + 0x88) >>> 0) >>> 0
        let unlinkGuard = 0
        while (pCur !== 0 && unlinkGuard++ < 64) {
          const pNext = this.m.u32((pCur + 0x4a8) >>> 0) >>> 0
          if (pCur === (entry.pClient >>> 0)) {
            if (pPrev === 0) {
              this.m.setU32((this.pGame + 0x88) >>> 0, pNext)
            } else {
              this.m.setU32((pPrev + 0x4a8) >>> 0, pNext)
            }
            this.m.setU32((entry.pClient + 0x4a8) >>> 0, 0)
            break
          }
          pPrev = pCur
          pCur = pNext
        }
        this.sliceClientById.delete(clientId)
        this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.disconnectClient_10000, this.m, [
          clientId,
        ])
        this.flushAllClientQueuesToSink()
        this.drainSinkToConsumers()
        break
      }

      default:
        break
    }
  }

  private enterGameAndSyncWorld(entry: InternalClientEntry113c): void {
    const m = this.m
    if (entry.pPlayer === 0) {
      let existingPlayer = 0
      const base = (this.pGame + 0x1120) >>> 0
      for (let b = 0; b < 128 && existingPlayer === 0; b++) {
        const candidate = m.u32((base + b * 4) >>> 0) >>> 0
        if (candidate !== 0 && this.clients.size === 1) {
          const pPlrData = m.get(candidate, D2UnitStrc.pUnitData) >>> 0
          const boundCli = pPlrData !== 0 ? (m.u32((pPlrData + 0x9c) >>> 0) >>> 0) : 0
          if (boundCli === 0 || boundCli === entry.pClient) {
            existingPlayer = candidate
          }
        }
      }

      if (existingPlayer !== 0) {
        entry.pPlayer = existingPlayer
        entry.playerUnitId = m.get(existingPlayer, D2UnitStrc.dwUnitId) >>> 0
        if (!this.adoptedSnapshot && this.pGame !== 0) {
          const curPlrCounter = m.u32((this.pGame + 0x90) >>> 0) >>> 0
          if (curPlrCounter < (entry.playerUnitId >>> 0)) {
            m.setU32((this.pGame + 0x90) >>> 0, entry.playerUnitId >>> 0)
          }
        }
        const pPlrData = m.get(existingPlayer, D2UnitStrc.pUnitData) >>> 0
        if (pPlrData !== 0) {
          m.setU32((pPlrData + 0x9c) >>> 0, entry.pClient)
        }
      } else {
        entry.pPlayer = this.spawnPlayerUnitForClient(entry)
      }
    }

    const pPlayer = entry.pPlayer >>> 0
    const useFullDrlg = this.sliceWorld.hasFullDrlg === true
    const pRoom =
      (UNITS_GetRoom113c(m, pPlayer) || (useFullDrlg ? this.initialSpawnRoomPtr : this.defaultRoomPtr)) >>>
      0
    if (!this.adoptedSnapshot) {
      m.setU8((entry.pClient + 0x1ac) >>> 0, m.get(pPlayer, D2UnitStrc.nAct) & 0xff)
    }

    m.setU32((entry.pClient + 0x16c) >>> 0, UNIT_PLAYER)
    m.setU32((entry.pClient + 0x170) >>> 0, entry.playerUnitId >>> 0)
    m.setU32((entry.pClient + D2ClientStrcOffsets.pPlayer) >>> 0, pPlayer)
    if (useFullDrlg) {
      // Leave `pClient->pRoom (+0x1B4) = 0` until `CLIENTS_SetPlayerCurrentRoom113c` runs below
      // so `0x6FC6B1D0` -> `0x6FCBDC10` emits `0x07` and registers the client across all adjacent rooms.
      m.setU32((entry.pClient + 0x1b4) >>> 0, 0)
    } else {
      m.setU32((entry.pClient + 0x1b4) >>> 0, pRoom)
      if (pRoom !== 0) {
        DUNGEON_AddClientToRoom113c(m, pRoom, entry.pClient)
      }
    }

    this.sliceClientById.set(entry.clientId, pPlayer)
    this.syncUnitIntoSliceWorld()

    const flushIfNearCapacity = (): void => {
      if (this.getQueuedByteCount(entry.pClient) >= 0x280) {
        this.flushClientQueueToSink(entry)
      }
    }

    // 1. `0x0B GameHandshake` (6B, `0x6FCAC060` -> `D2Client.dll 0x6FB5D6E0` assigns local `selfId`)
    const pkt0b = new Uint8Array(6)
    pkt0b[0] = 0x0b
    pkt0b[1] = UNIT_PLAYER
    new DataView(pkt0b.buffer).setUint32(2, entry.playerUnitId >>> 0, true)
    this.queueBytesToClientBuffer(m, entry.pClient, pkt0b)

    // 2. `0x59 AssignPlayer` (26B) + `0x75 PlayerPartyInfo` (13B) (`0x6FCAD710`)
    // Must precede `0x53 EnvironmentSync` because `D2Client.dll 0x6FB5E9C0` dereferences `player->pAct`.
    const posX = UNITS_GetX113c(m, pPlayer) & 0xffff
    const posY = UNITS_GetY113c(m, pPlayer) & 0xffff
    NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710_113c(
      m,
      entry.pClient,
      entry.charClass,
      entry.playerUnitId,
      (entry.pClient + 0x0d) >>> 0,
      posX,
      posY,
    )

    // Save items are deserialized into `pPlayer->pInventory` (`0x6FC74810`) once the client knows
    // its player unit (`0x59`) and before the spawn rooms activate, so their unit/item seeds take
    // the game-seed rolls that follow the player's (real 1.13c join order: player, items, room
    // presets). Streaming `0x9C`/`0x9D` to the client stays in 5a.
    // They are loaded before the quest join: `D2Game:0x6FC761A0` runs the whole save load
    // (`0x6FC76201`, item list at `0x6FD0DC83`) and only then `0x6FC55090` (`0x6FC76238`), whose
    // node callbacks look for quest items in the player's inventory (`0x6FC2E660`).
    // Real `D2Game:0x6FD0DB50` (`PLAYERSAVE_ReadPlayerSaveData`) captures saved current HP
    // (`0x6FD0DC3C`) and mana (`0x6FD0DC49`) before deserializing items (`0x6FD0DC83` ->
    // `0x6FC74810`), then restores them in `0x6FD0CC90` (`0x6FD0CE9B..0x6FD0CEB8`) so equipment
    // stat activation (`0x6FCF9470`) does not refill missing vitals to the item-boosted maximum.
    const savedHp = STATLIST_GetUnitStat113c(m, pPlayer, STAT_HITPOINTS, 0) | 0
    const savedMana = STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0) | 0

    this.loadInitialItemsIntoKernelInventory(entry)
    this.loadInitialCompanionsFromSave(entry)
    flushIfNearCapacity()

    // Last loader step (`0x6FD0DD9A` -> `0x6FD0CC90`), still ahead of the quest join
    // (`0x6FC55090` at `0x6FC76238` / `0x6FC7640E`): gold limits, stamina refilled to its maximum,
    // saved left/right hand skills (`0x6FD0CDF1..0x6FD0CE96` -> `0x6FCC2100`; legacy `0x6FC75E10`
    // at `0x6FC75FEA` / `0x6FC75FFE`), raw saved HP/Mana restored via `STATLIST_SetUnitStat`
    // (`0x6FD0CE9B..0x6FD0CEB8`, without clamping inside `0x6FD0CC90`), and `nextexp` (stat `0x1e`)
    // derived from the loaded level. Skip for adopted mid-game memory snapshots, which already ran
    // `0x6FD0CC90` on real DLL load.
    if (!this.adoptedSnapshot) {
      // Saved hand skills are assigned as soon as the items (and their +skills) exist, strictly
      // before `QUESTS_OnClientJoinGame_6FC55090_113c` and before spawn rooms are synced: the real
      // join burst lists a saved right-hand aura's `0xA8` with the player's other states
      // (ascending state id), not one frame later.
      if (
        this.initialLeftSkill > 0 &&
        this.initialLeftSkill !== 5 &&
        this.initialLeftSkill < SKILLS_TXT_COUNT_113C &&
        SKILLS_GetSkillById113c(m, pPlayer, this.initialLeftSkill, -1) !== 0
      ) {
        SKILLS_SetLeftSkill113c(m, pPlayer, this.initialLeftSkill, -1)
        PLAYER_StoreLeftSkill113c(m, pPlayer)
      }
      if (
        this.initialRightSkill > 0 &&
        this.initialRightSkill !== 5 &&
        this.initialRightSkill < SKILLS_TXT_COUNT_113C &&
        SKILLS_GetSkillById113c(m, pPlayer, this.initialRightSkill, -1) !== 0
      ) {
        // Real `0x6FCC2100` (`0x6FD0CE96`) -> `0x6FCC1D10` -> `0x6FCBF3B0`:
        // - For the 10 `immediate` auras (`pSkillsTxt+0x05 & 0x80 !== 0`), `0x6FCC1D10` runs
        //   `SKILLS_ExecuteSkillDoFunc` once and schedules `EVENT_AURAPULSE` (`ev8`) at `51`.
        // - For the 10 non-`immediate` auras (e.g., Prayer `99`, Holy Fire `102`, Sanctuary `119`,
        //   Redemption `124`), `0x6FCC1D10` toggles gfx state `auraState`, creates `pStatList`
        //   with `[stat 350 = skillId, stat 351 = effLvl]` only, and schedules `ev8(51)` without
        //   running `0x6FCC1E80` (`0x6FCC1E80` has 0 direct `E8` callers in `D2Game.dll`).
        // Its `0x23` is intentionally suppressed here via `{ queuePacket: () => {} }` so F2
        // join-burst packet ordering stays identical until `#2097` aligns the full F2 join burst;
        // step 5d below sends the initial `0x23` pair.
        SKILLS_AssignHandSkillAndSyncAura113c(m, pPlayer, 0, this.initialRightSkill, 0xffffffff, {
          queuePacket: () => {},
        })
        PLAYER_StoreRightSkill113c(m, pPlayer)
      }

      PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c(m, pPlayer, savedHp, savedMana)
      // Re-run `D2Common.#10595 UNITS_UpdateAnimFrame` (`0x6FD835F0`) after equipment load so
      // `dwFrameCountPrecise (+0x48)` and `wAnimSpeed (+0x4C)` reflect any equipped weapon class.
      UNITS_UpdateAnimFrame113c(m, pPlayer)
    }

    // Quest join (`D2Game:0x6FC55090`, `bSkipRestore = 0` as at the save-load join sites
    // `0x6FC76238` / `0x6FC7640E`): S2C `0x5E` / `0x28` / `0x29` (/ `0x89`) follow `0x59` and precede
    // `0x03 LoadAct`, matching the captured D2GS join order.
    QUESTS_OnClientJoinGame_6FC55090_113c(m, this.pGame, pPlayer, 0)

    // Pre-`0x03` join sync (`D2Game:0x6FC6BCC0` `CLIENTS_JoinPlayerToGame`, matching
    // `tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap`): stream base skill levels (`0x94`),
    // owned inventory/equipment (`0x9C`/`0x9D` via `0x6FCBBB10` + arming `dwFlags2 |= 0x200000`
    // at `0x6FC6BE3D` when `dwFlags2 & 1 != 0`), bound hotkeys (`0x7B`), and initial hand skills
    // (`0x23`), then clear inventory update nodes (`0x6FC6BEFE` -> `dwFlags2 &= ~1`) strictly BEFORE
    // `0x03 LoadAct` / `0x53` / `0x07` / `0x15` (`0x6FC6B500`).
    const pSkillsList = m.get(pPlayer, D2UnitStrc.pSkills) >>> 0
    if (pSkillsList !== 0) {
      const learnedBaseSkills: Array<{ readonly skillId: number; readonly baseLevel: number }> = []
      let pSk = SKILLS_GetFirstSkillFromSkillList113c(m, pSkillsList) >>> 0
      let skGuard = 0
      while (pSk !== 0 && skGuard++ < 512) {
        if ((SKILLS_GetOwnerItemGuid113c(m, pSk) >>> 0) === 0xffffffff) {
          const skId = SKILLS_GetSkillIdFromSkill113c(m, pSk, 0, 0) | 0
          const baseLvl = SKILLS_GetSkillLevel113c(m, pPlayer, pSk, 0) | 0
          if (skId >= 0 && baseLvl > 0) {
            learnedBaseSkills.push({ skillId: skId, baseLevel: Math.min(255, baseLvl) })
          }
        }
        pSk = SKILLS_GetNextSkill113c(m, pSk) >>> 0
      }
      if (learnedBaseSkills.length > 0) {
        // Skill-list order, Attack included: a real D2GS join sends e.g.
        // `(0,1) (2,1) (1,1) (217,1) (218,1) (219,1) (220,1) (5,1) (3,1)` for a fresh character
        // (`tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap`).
        for (let start = 0; start < learnedBaseSkills.length; start += 160) {
          const chunk = learnedBaseSkills.slice(start, start + 160)
          const pkt94 = new Uint8Array(6 + chunk.length * 3)
          const dv94 = new DataView(pkt94.buffer)
          pkt94[0] = 0x94
          pkt94[1] = chunk.length & 0xff
          dv94.setUint32(2, entry.playerUnitId >>> 0, true)
          for (let k = 0; k < chunk.length; k++) {
            const item = chunk[k]!
            dv94.setUint16(6 + k * 3, item.skillId & 0xffff, true)
            pkt94[6 + k * 3 + 2] = item.baseLevel & 0xff
          }
          this.queueBytesToClientBuffer(m, entry.pClient, pkt94)
          flushIfNearCapacity()
        }
      }
    }

    // Owned items (`0x9C`/`0x9D`, incl. socketed children) via authentic `0x6FCBBB10` (`0x6FC6BE38`).
    const hadInvUpdateFlag = (m.u32((pPlayer + 0xc8) >>> 0) & 0x01) !== 0
    ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10_113c(m, 0, this.pGame, pPlayer, entry.pClient)
    if (useFullDrlg && !this.adoptedSnapshot && hadInvUpdateFlag) {
      // `D2Game:0x6FC6BE3D`: `or dword ptr [pPlayer+0xC8], 0x200000` arms the first Frame-2
      // `0x6FCF51A0(..., 1)` pass inside `CLIENTS_UpdatePlayerRoom113c` (`0x6FC6B400`).
      m.setU32((pPlayer + 0xc8) >>> 0, (m.u32((pPlayer + 0xc8) >>> 0) | 0x00200000) >>> 0)
    }
    flushIfNearCapacity()

    // Bound skill hotkeys (`0x7B AssignSkillHotkey`, 8B per bound slot `0..15`, `0x6FC6BE49..0x6FC6BE86`).
    for (let slot = 0; slot < 16; slot++) {
      const slotAddr = (entry.pClient + slot * 8) >>> 0
      const wSkillId = m.u16((slotAddr + 0x3dc) >>> 0) & 0xffff
      if (wSkillId === 0xffff) continue
      const bLeft = m.u8((slotAddr + 0x3de) >>> 0) & 0x01
      const dwItemGuid = m.u32((slotAddr + 0x3e0) >>> 0) >>> 0
      const word = ((wSkillId & 0x0fff) | (bLeft !== 0 ? 0x8000 : 0)) & 0xffff
      const pkt7b = new Uint8Array(8)
      const dv7b = new DataView(pkt7b.buffer)
      pkt7b[0] = 0x7b
      pkt7b[1] = slot & 0xff
      dv7b.setUint16(2, word, true)
      dv7b.setUint32(4, dwItemGuid, true)
      this.queueBytesToClientBuffer(m, entry.pClient, pkt7b)
      flushIfNearCapacity()
    }

    // Initial left & right hand skill assignment (`0x23 AssignSkill`, `0x6FC6BEB5` / `0x6FC6BEDB`).
    let liveLeftSkill = this.initialLeftSkill
    let liveRightSkill = this.initialRightSkill
    if (pSkillsList !== 0) {
      const pLeft = SKILLS_GetLeftSkillFromSkillList113c(m, pSkillsList) >>> 0
      if (pLeft !== 0) {
        const leftId = SKILLS_GetSkillIdFromSkill113c(m, pLeft, 0, 0) | 0
        if (leftId >= 0) liveLeftSkill = leftId
      }
      const pRight = m.get(pSkillsList, D2SkillListStrc.pRightSkill) >>> 0
      if (pRight !== 0) {
        const rightId = SKILLS_GetSkillIdFromSkill113c(m, pRight, 0, 0) | 0
        if (rightId >= 0) liveRightSkill = rightId
      }
    }
    NET_SendPacket0x23_AssignSkill113c(
      m,
      UNIT_PLAYER,
      entry.playerUnitId,
      entry.pClient,
      1,
      liveLeftSkill,
      -1,
      {
        queuePacket: (mem, cli, pktPtr, pktSize) => {
          NET_QueuePacketToClientBuffer113c(mem, cli, 1, pktPtr, pktSize)
        },
      },
    )
    NET_SendPacket0x23_AssignSkill113c(
      m,
      UNIT_PLAYER,
      entry.playerUnitId,
      entry.pClient,
      0,
      liveRightSkill,
      -1,
      {
        queuePacket: (mem, cli, pktPtr, pktSize) => {
          NET_QueuePacketToClientBuffer113c(mem, cli, 1, pktPtr, pktSize)
        },
      },
    )

    // `D2Game:0x6FC6BEFE` (`0x6FCBB3B0`): clears `dwFlags2 & 1` (preserving `0x02` and `0x200000`)
    // so Frame-2 `0x6FC988B0` does not emit a spurious `0x47`/`0x48`/`0x9C`.
    destroyUnitInventoryNodesIfAny113c(m, pPlayer, this.pGame)
    m.setU32((pPlayer + 0xc4) >>> 0, (m.u32((pPlayer + 0xc4) >>> 0) & ~0x01) >>> 0)
    if (useFullDrlg && pRoom !== 0) {
      // Mirror `0x6FC6B5E4` -> `0x6FD00F40` -> `0x6FC57E20`: ensure `pPlayer` is registered on
      // `pSpawnRoom->pUpdateList` BEFORE `GAME_UpdateActRooms113c` prepends town presets, so
      // `pPlayer` stays at the tail of `pSpawnRoom->pUpdateList` during Frame-2 room sync.
      UNITROOM_RefreshUnit113c(m, pPlayer)
    }

    // 2. `0x03 LoadAct` (12B) + `0x53 EnvironmentSync` (10B) (`0x6FCBD610`)
    const preFrame2Env = this.frame === 2 ? this.preFrame2EnvState : null
    if (preFrame2Env !== null) {
      this.preFrame2EnvState = null
      const pEnv = preFrame2Env.pEnv
      const postCycleIndex = m.u32(pEnv) >>> 0
      const postTicks = m.u32((pEnv + 0x08) >>> 0) >>> 0
      const postEclipse = m.u32((pEnv + 0x30) >>> 0) >>> 0
      m.setU32(pEnv, preFrame2Env.dwCycleIndex)
      m.setU32((pEnv + 0x08) >>> 0, preFrame2Env.dwTicks)
      m.setU32((pEnv + 0x30) >>> 0, preFrame2Env.bEclipse)
      try {
        CLIENT_SendLoadActAndEnvStatePackets_6FCBD610_113c(m, entry.pClient, this.pGame)
      } finally {
        m.setU32(pEnv, postCycleIndex)
        m.setU32((pEnv + 0x08) >>> 0, postTicks)
        m.setU32((pEnv + 0x30) >>> 0, postEclipse)
      }
    } else {
      CLIENT_SendLoadActAndEnvStatePackets_6FCBD610_113c(m, entry.pClient, this.pGame)
    }

    // 3. `0x07 RoomReveal` (`MapAdd`, 6B) (`0x6FCABF50`) + `0x15 ReassignPlayer` (`0x6FCEBB10`) +
    // Frame-2 join burst completion (`0x6FC4D9B0` for `useFullDrlg`; K5 sandbox bootstrap otherwise).
    if (useFullDrlg && pRoom !== 0) {
      flushIfNearCapacity()
      CLIENTS_SetPlayerCurrentRoom113c(m, entry.pClient, pRoom)
      flushIfNearCapacity()
      // `D2Game:0x6FC6B60C`: `0x15 ReassignPlayer` (`bFlash = 1`) immediately follows `0x07 × N`.
      NET_SendReassignUnitPacket15_113c(m, pPlayer, entry.pClient, 1)
      if (!this.adoptedSnapshot) {
        // Real 1.13c SP logon runs `C2S 0x6B` -> `0x6FC6B500` (`0x6FC6B624..0x6FC6B7DE`) while
        // `pGame->dwGameFrame == 1` (Step 11), one frame before Frame 2 populates town rooms
        // (`GAME_UpdateActRooms113c`), matching `spawnPlayerUnitForClient`'s `placedFrame` offset so
        // alive merc `EVENT_AITHINK` (`+2 = Frame 3`) and Iron Golem spawn timers land on the exact
        // real-DLL frames.
        const curFrame = m.get(this.pGame, D2GameStrc.dwGameFrame) >>> 0
        const restoreFrame = curFrame > 0
        if (restoreFrame) {
          m.set(this.pGame, D2GameStrc.dwGameFrame, (curFrame - 1) >>> 0)
        }
        try {
          PLAYERSAVE_PlaceLoadedCompanionsInTown_6FC6B624_113c(
            m,
            this.pGame,
            entry.pClient,
            pPlayer,
            pRoom,
          )
        } finally {
          if (restoreFrame) {
            m.set(this.pGame, D2GameStrc.dwGameFrame, curFrame)
          }
        }
        this.syncItemUnitIdCounters()
        flushIfNearCapacity()
      }
      GAME_UpdateActRooms113c(m, this.pGame, buildActRoomsCallees113c(this.sliceWorld))
      syncAndPruneSliceWorld113c(this.sliceWorld)
      if (!this.adoptedSnapshot) {
        // Real `D2Game.dll` places the player on frame 1 (`0x6FC57E20`), scheduling `EVENT 3`
        // (`0x6FC99B10`) for frame 2 (`0x6FC57E81`), which executes before `0x6FC4D9B0` inside
        // Frame 2's `GAME_UpdateGameFrame`. Catch up frame 2's `EVENT 3` regen tick here (replacing
        // the pre-scheduled frame-3 node so only one `EVENT 3` exists for frame 3).
        EVENT_DeleteEventByType113c(m, this.pGame, pPlayer, 3, 0)
        PLAYER_Event3_RegenTick113c(m, this.pGame, pPlayer)
      }
      // `D2Game:0x6FC4D9B0` preconditions: ensure `pClient->dwLastRecvTick (+0x3D8)` matches
      // `this.virtualTickMs` (preventing `0x6FC4D670` timeout disconnect) and `pArenaCtrl` at
      // `pGame + 0x1D28` has bit `0x04` set.
      m.setU32((entry.pClient + 0x3d8) >>> 0, this.virtualTickMs >>> 0)
      const pArenaCtrl = m.u32((this.pGame + 0x1d28) >>> 0) >>> 0
      if (pArenaCtrl !== 0 && (m.u8((pArenaCtrl + 0x08) >>> 0) & 4) === 0) {
        m.setU32((pArenaCtrl + 0x08) >>> 0, (m.u32((pArenaCtrl + 0x08) >>> 0) | 4) >>> 0)
      }
      // Authentic Frame-2 join-burst completion (`D2Game:0x6FC4D9B0`, `dwClientState = 3 -> 4`):
      // 1. `CLIENTS_UpdatePlayerRoom` (`0x6FC6B400`): adjacent room units + self `0xA8`/`0xA7` +
      //    `0x6FC988B0` `1D`/`1E` (`0x0C, 0x00, 0x02`) + `0x6FC6B463` copy-list `1D`/`1E`/`1F` +
      //    1st `0x6FCF51A0(..., 1)` (`0x21`×k + `0x48`) + `0x6FCD2D90` (`skipArenaSync` removed).
      // 2. `0x04 LoadDone` + `dwClientState = 4`.
      // 3. 2nd `0x6FCF51A0(..., 1)` (`0x21`×k + `0x48`).
      // 4. `0x6FC4C120`: `0x5B PlayerInGame` + `0x6FCD2D40` `0x65 PlayerKillCount`.
      // 5. `0x6FD10480`: `0x8D AssignPlayerToParty`.
      // 6. `0x6FCEBDB0`: `0x5A EventMessage` join broadcast.
      GAME_StepClientJoinStatesAndTimeouts113c(m, this.pGame, this.virtualTickMs >>> 0, {
        getClientRoomOpts: (_mem, pWalkClient, pWalkPlr) => ({
          syncCallees: buildClientRoomSyncCallees113c(this.sliceWorld, pWalkClient, pWalkPlr),
          ignoreActDirtyFlag: true,
          skipRefreshUnit: true,
        }),
        onPostClientJoinSync: (mem, pg, pCli) => {
          D2GAME_ARENA_SyncClientKillCountsOnJoin113c(mem, pg, pCli)
        },
      })
      if (this.clients.size > 1) {
        for (const peer of this.clients.values()) {
          if (peer.clientId === entry.clientId || peer.closed || peer.pClient === 0 || peer.pPlayer === 0) {
            continue
          }
          if (m.u32((peer.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
          let peerSeesNew = false
          const peerRoom = UNITS_GetRoom113c(m, peer.pPlayer) >>> 0
          if (peerRoom === pRoom) {
            peerSeesNew = true
          } else if (peerRoom !== 0) {
            DUNGEON_GetAdjacentRoomsListFromRoom113c(
              m,
              peerRoom,
              this.pSmallScratch,
              (this.pSmallScratch + 4) >>> 0,
            )
            const ppAdj = m.u32(this.pSmallScratch) >>> 0
            const nAdj = m.u32((this.pSmallScratch + 4) >>> 0) | 0
            for (let a = 0; a < nAdj; a++) {
              if ((m.u32((ppAdj + a * 4) >>> 0) >>> 0) === pRoom) {
                peerSeesNew = true
                break
              }
            }
          }
          if (peerSeesNew) {
            NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710_113c(
              m,
              peer.pClient,
              entry.charClass,
              entry.playerUnitId,
              (entry.pClient + 0x0d) >>> 0,
              posX,
              posY,
            )
          }
        }
      }
      GAME_ClearAllActRoomUpdateLists113c(m, this.pGame)
      for (const pUnit of this.sliceWorld.unitsByKey.values()) {
        const curFlags = m.get(pUnit, D2UnitStrc.dwFlags) >>> 0
        if ((curFlags & 0x11) !== 0) {
          const cleared = (curFlags & ~0x11) >>> 0
          m.set(pUnit, D2UnitStrc.dwFlags, cleared)
          const pu = this.sliceWorld.pathUnitByPtr.get(pUnit)
          if (pu !== undefined) pu.dwFlags = cleared
        }
      }
      flushIfNearCapacity()
    } else {
      this.activeRevealedRooms = this.collectActiveRevealedRooms(pRoom)
      for (let i = 0; i < this.activeRevealedRooms.length; i++) {
        const rm = this.activeRevealedRooms[i]!
        NET_SendPacket07_RoomTileCoords_6FCABF50_113c(
          m,
          rm.tileX & 0xffff,
          rm.tileY & 0xffff,
          entry.pClient,
          rm.areaId & 0xff,
        )
        flushIfNearCapacity()
      }
      if (!this.adoptedSnapshot && pRoom !== 0) {
        PLAYERSAVE_PlaceLoadedCompanionsInTown_6FC6B624_113c(
          m,
          this.pGame,
          entry.pClient,
          pPlayer,
          pRoom,
        )
        this.syncItemUnitIdCounters()
        this.syncUnitIntoSliceWorld()
        flushIfNearCapacity()
      }

      // 4. `0x15 ReassignPlayer` (11B, `bFlash = 1`) (`0x6FCEBB10`)
      NET_SendReassignUnitPacket15_113c(m, pPlayer, entry.pClient, 1)

      // 6. K5 single-room sandbox base attribute bootstrap (`0x1D` / `0x1E` / `0x1F`) (`0x6FCABD00`)
      for (let i = 0; i < INITIAL_SYNC_STAT_IDS_113C.length; i++) {
        const statId = INITIAL_SYNC_STAT_IDS_113C[i]!
        const val = STATLIST_GetUnitBaseStat113c(m, pPlayer, statId, 0) | 0
        D2GAME_PACKET_SendStatByteWordDword113c(m, entry.pClient, statId, val, this.gapBCallees)
      }

      // 7. K5 single-room sandbox active unit states (`0xA7` / `0xA8` / `0xAA`) (`0x6FC9A940`)
      UNIT_SendAllStatesBitstreamToClient113c(m, pPlayer, entry.pClient)
      flushIfNearCapacity()

      // 8. Active room monsters (`0xAC AssignNpc`, `0x6FCACA20`), objects (`0x51 AssignObject`) &
      // ground `UNIT_ITEM` units (`0x9C`).
      const sentGroundItemPtrs = new Set<number>()
      if (pRoom !== 0) {
        let pUnit = m.get(pRoom, D2ActiveRoomStrc.pUnitFirst) >>> 0
        let guard = 0
        while (pUnit !== 0 && guard++ < 2048) {
          const uType = m.get(pUnit, D2UnitStrc.dwUnitType) >>> 0
          if (uType === UNIT_MONSTER) {
            D2GAME_PACKET_SendMonsterAssign113c(
              m,
              pUnit,
              entry.pClient,
              D2COMMON_SGPT_DATATABLES_VA_113C,
              this.gapBCallees,
            )
            if ((m.u32((pUnit + 0xec) >>> 0) >>> 0) !== 0) {
              UNIT_FlushEventNotifyQueueToClient113c(m, entry.pClient, pUnit)
              if (this.clients.size <= 1) {
                UNIT_FreeEventNotifyList113c(m, pUnit)
              }
            }
            flushIfNearCapacity()
          } else if (
            uType === UNIT_PLAYER &&
            pUnit !== pPlayer &&
            (m.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0) === 0x11
          ) {
            const corpseId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
            const corpseClass = m.get(pUnit, D2UnitStrc.dwClassId) & 0xff
            const corpseX = UNITS_GetX113c(m, pUnit) & 0xffff
            const corpseY = UNITS_GetY113c(m, pUnit) & 0xffff
            NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710_113c(
              m,
              entry.pClient,
              corpseClass,
              corpseId,
              (entry.pClient + 0x0d) >>> 0,
              corpseX,
              corpseY,
            )
            flushIfNearCapacity()
          } else if (uType === 2) {
            const objId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
            const objClass = m.get(pUnit, D2UnitStrc.dwClassId) & 0xffff
            const objX = UNITS_GetX113c(m, pUnit) & 0xffff
            const objY = UNITS_GetY113c(m, pUnit) & 0xffff
            const objMode = m.get(pUnit, D2UnitStrc.dwAnimMode) & 0xff
            const pObjData = m.get(pUnit, D2UnitStrc.pUnitData) >>> 0
            const objFlags = pObjData !== 0 ? m.u8((pObjData + 0x04) >>> 0) : 0
            this.queueBytesToClientBuffer(
              m,
              entry.pClient,
              this.encodePacket0x51AssignObject(objId, objClass, objX, objY, objMode, objFlags),
            )
            flushIfNearCapacity()
          } else if (uType === UNIT_ITEM_113C) {
            const itemMode = m.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0
            if (itemMode === 3 || itemMode === 5) {
              S2C_SendPacket9C_ItemActionWorld113c(m, entry.pClient, pUnit, 0x00, 0, 0)
              sentGroundItemPtrs.add(pUnit)
              flushIfNearCapacity()
            }
          }
          pUnit = m.get(pUnit, D2UnitStrc.pRoomUnitNext) >>> 0
        }
      }
      if (this.pGame !== 0) {
        const activeAreaId = this.areaId | 0
        const itemHashBase = (this.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_ITEM_113C]!) >>> 0
        for (let b = 0; b < 128; b++) {
          let pHashItem = m.u32((itemHashBase + (b << 2)) >>> 0) >>> 0
          let hashGuard = 0
          while (pHashItem !== 0 && hashGuard++ < 256) {
            if (
              !sentGroundItemPtrs.has(pHashItem) &&
              m.get(pHashItem, D2UnitStrc.dwUnitType) === UNIT_ITEM_113C
            ) {
              const itemMode = m.get(pHashItem, D2UnitStrc.dwAnimMode) >>> 0
              if (itemMode === 3 || itemMode === 5) {
                const pItemRoom = UNITS_GetRoom113c(m, pHashItem) >>> 0
                if (pItemRoom !== 0 && m.u32((pItemRoom + 0x10) >>> 0) !== 0) {
                  const itemAreaId = DUNGEON_GetLevelIdFromRoom113c(m, pItemRoom) | 0
                  if (itemAreaId === activeAreaId) {
                    S2C_SendPacket9C_ItemActionWorld113c(m, entry.pClient, pHashItem, 0x00, 0, 0)
                    sentGroundItemPtrs.add(pHashItem)
                    flushIfNearCapacity()
                  }
                }
              }
            }
            pHashItem = m.get(pHashItem, D2UnitStrc.pGameHashNext) >>> 0
          }
        }
      }

      // 9. `0x04 LoadDone` (1B) + `dwClientState = 4` (`0x6FC4DA98..0x6FC4DAAC`)
      this.queueBytesToClientBuffer(m, entry.pClient, new Uint8Array([0x04]))
      m.setU32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0, 4)

      // 9b. Multi-client join broadcast (`0x6FC4C120`: bidirectional `0x5B PlayerInGame` + peer `0x59` in shared rooms)
      if (this.clients.size > 1) {
        let hasActivePeer = false
        for (const peer of this.clients.values()) {
          if (peer.clientId === entry.clientId || peer.closed || peer.pClient === 0 || peer.pPlayer === 0) {
            continue
          }
          if (m.u32((peer.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
          hasActivePeer = true
          NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710_113c(
            m,
            peer.pClient,
            entry.charClass,
            entry.playerUnitId,
            (entry.pClient + 0x0d) >>> 0,
            posX,
            posY,
          )
          const peerX = UNITS_GetX113c(m, peer.pPlayer) & 0xffff
          const peerY = UNITS_GetY113c(m, peer.pPlayer) & 0xffff
          NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710_113c(
            m,
            entry.pClient,
            peer.charClass,
            peer.playerUnitId,
            (peer.pClient + 0x0d) >>> 0,
            peerX,
            peerY,
          )
        }
        if (hasActivePeer) {
          GAME_SyncNewClientWithExistingPlayers113c(m, this.pGame, entry.pClient)
        }
      }
    }

    if (!this.adoptedSnapshot) {
      this.syncLivePlayerRoomAndAreaState()
      STATLIST_FreeModStats113c(m, pPlayer)
      this.syncClientSaveHeaderShadow113c(entry)
    }
  }

  private initDynamicPathOnUnit(
    pUnit: number,
    x: number,
    y: number,
    pRoom: number,
    isPlayer: boolean,
  ): number {
    if (isPlayer) {
      // Players get the genuine `D2Common.#11003 PATH_AllocDynamicPath` (`0x6FD86030`) layout:
      // path type `7`, velocity `0x800`, `nDistMax 0x49`, IDA* init f-score `0x46`, saved step 0.
      PATH_AllocDynamicPath113c(this.m, 0, pRoom >>> 0, x, y, pUnit >>> 0, 0)
      const pKernelPath = this.m.get(pUnit, D2UnitStrc.pPath) >>> 0
      if (pKernelPath === 0) {
        throw new Error('PATH_AllocDynamicPath113c failed for player unit')
      }
      return pKernelPath
    }
    const m = this.m
    const pPath = m.alloc(D2DynamicPathStrc_SIZE) >>> 0
    m.set(pUnit, D2UnitStrc.pPath, pPath)
    m.set(pPath, D2DynamicPathStrc.wOffsetX, 0x8000)
    m.set(pPath, D2DynamicPathStrc.wPosX, x & 0xffff)
    m.set(pPath, D2DynamicPathStrc.wOffsetY, 0x8000)
    m.set(pPath, D2DynamicPathStrc.wPosY, y & 0xffff)
    m.set(pPath, D2DynamicPathStrc.wTargetX, x & 0xffff)
    m.set(pPath, D2DynamicPathStrc.wTargetY, y & 0xffff)
    m.set(pPath, D2DynamicPathStrc.pRoom, pRoom >>> 0)
    m.set(pPath, D2DynamicPathStrc.pUnit, pUnit >>> 0)
    m.set(pPath, D2DynamicPathStrc.dwPathType, 2)
    m.set(pPath, D2DynamicPathStrc.dwUnitSize, 2)
    m.set(pPath, D2DynamicPathStrc.dwCollisionPattern, 1)
    m.set(pPath, D2DynamicPathStrc.nFootprintCollisionMask, isPlayer ? 0x80 : 0x100)
    m.set(pPath, D2DynamicPathStrc.nMoveTestCollisionMask, isPlayer ? 0x1c09 : 0x3c01)
    return pPath
  }

  private spawnPlayerUnitForClient(entry: InternalClientEntry113c): number {
    const m = this.m
    if (this.pGame !== 0) {
      const curPlrCounter = m.u32((this.pGame + 0x90) >>> 0) >>> 0
      if ((this.nextUnitId >>> 0) <= curPlrCounter) {
        this.nextUnitId = (curPlrCounter + 1) >>> 0
      }
    }
    // Full-DRLG worlds number players from the per-type `pGame->dwUnitCounter[UNIT_PLAYER]` (`+0x90`)
    // alone, as the real DLL does, leaving the item counter (`+0xA0`) untouched so the save's items
    // get GUIDs `1..n` (DLL frame-2 snapshot: 8 starter items, item counter `8`). The single-room
    // sandbox keeps its shared bridge allocator.
    const unitId =
      this.hasFullDrlgWorld && this.pGame !== 0
        ? ((m.u32((this.pGame + 0x90) >>> 0) + 1) >>> 0)
        : this.allocUnitId()
    entry.playerUnitId = unitId
    // Keep `pGame->dwUnitCounter[UNIT_PLAYER]` (`+0x90`) at least `unitId` so kernel corpse
    // creation (`PLAYER_CreateCorpseOnDeath_6FC99210_113c`) allocates a distinct corpse GUID.
    if (this.pGame !== 0) {
      const curPlrCounter = m.u32((this.pGame + 0x90) >>> 0) >>> 0
      if (curPlrCounter < (unitId >>> 0)) {
        m.setU32((this.pGame + 0x90) >>> 0, unitId >>> 0)
      }
    }

    const pPlayer = UNITS_Create113c(m, UNIT_PLAYER, entry.charClass, unitId, this.pGame)
    // `PLAYER_InitPlayerUnitSubsystems` (`D2Game:0x6FC58620`): set `UNITFLAG_TARGETABLE|CANBEATTACKED|ISALIVE` (`0x0E`).
    m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) | 0x0e) >>> 0)
    // `SUNIT_AllocUnitData` (`D2Game:0x6FD01E1F..0x6FD01E48`): set `0x04000000` (server unit)
    // unconditionally and `0x02000000` iff `pGame->bExpansion (+0x70) != 0` (Classic vs Expansion).
    const bExpansion = this.pGame !== 0 && m.u32((this.pGame + 0x70) >>> 0) !== 0
    const curFlags2 = m.u32((pPlayer + 0xc8) >>> 0) >>> 0
    m.setU32(
      (pPlayer + 0xc8) >>> 0,
      (((bExpansion ? curFlags2 | 0x02000000 : curFlags2 & ~0x02000000) | 0x04000000) >>> 0),
    )
    const useFullDrlg = this.sliceWorld.hasFullDrlg === true
    if (useFullDrlg && this.pGame !== 0) {
      // Save-load player creation (`D2Game:0x6FD0D613..0x6FD0D642`, same tail as `0x6FC75913..0x6FC75942`):
      // `pUnit->dwGroupIdx (+0xD0) = 0x0B`, then `SUBPARTY_CreatePlayerBucketHead (0x6FD0FED0)` gives the
      // player the head node of a free `pGame + 0x10F8` bucket. Monster target search (`0x6FCD1C90`)
      // and summon linking (`0x6FD0FE40`) walk these buckets.
      m.setU32((pPlayer + 0xd0) >>> 0, 0x0b)
      SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c(m, this.pGame, pPlayer, 0)
    }
    const spawnActIdx = useFullDrlg ? this.initialActIdx : this.actIdx
    const pAct = m.u32((this.pGame + 0xbc + spawnActIdx * 4) >>> 0) >>> 0
    m.set(pPlayer, D2UnitStrc.nAct, spawnActIdx & 0xff)
    m.set(pPlayer, D2UnitStrc.pAct, pAct)
    if (useFullDrlg) {
      // `SUNIT_AllocUnitData` -> `SUNIT_InitUnitSeed` (`D2Game:0x6FD00110`): the player unit seed is
      // the next `pGame->pGameSeed (+0xD0)` roll, drawn before the save's items and the spawn
      // rooms' presets (real 1.13c join order).
      SUNIT_InitUnitSeed113c(m, pPlayer, (this.pGame + 0xd0) >>> 0)
    } else {
      // Single-room sandbox stand-in: historical per-unit seed that leaves the game seed untouched.
      const playerSeed = ((this.initSeedValue ^ Math.imul(unitId, 0x9e3779b1)) >>> 0) || 1
      SEED_InitSeed113c(m, (pPlayer + 0x20) >>> 0)
      SEED_InitLowSeed113c(m, (pPlayer + 0x20) >>> 0, playerSeed)
      m.setU32((pPlayer + 0x28) >>> 0, playerSeed)
    }
    // A player standing in a town level idles in `PLRMODE_TNEUTRAL (5)`, elsewhere in
    // `PLRMODE_NEUTRAL (1)` (real 1.13c DLL join state in the Rogue Encampment: mode `5`).
    const spawnAreaId = useFullDrlg ? this.initialAreaId : this.areaId
    m.set(
      pPlayer,
      D2UnitStrc.dwAnimMode,
      TOWN_AREA_IDS_113C.has(spawnAreaId) ? PLRMODE_TOWN_NEUTRAL : PLRMODE_NEUTRAL,
    )
    m.setU32((pPlayer + 0x80) >>> 0, this.pGame)

    const pPlayerData = m.alloc(D2PlayerDataStrc_SIZE) >>> 0
    writeFixedAscii16(m, pPlayerData, entry.charName)
    m.setU32((pPlayerData + 0x9c) >>> 0, entry.pClient)
    m.setU32((pPlayerData + 0x80) >>> 0, this.initialAltRightSkill >>> 0)
    m.setU32((pPlayerData + 0x84) >>> 0, this.initialAltLeftSkill >>> 0)
    m.setU32((pPlayerData + 0x88) >>> 0, 0xffffffff)
    m.setU32((pPlayerData + 0x8c) >>> 0, 0xffffffff)
    if (entry.pClient !== 0) {
      m.setU8((entry.pClient + 0x45c) >>> 0, this.initialWeaponSet & 0xff)
    }
    for (let d = 0; d < 3; d++) {
      const pQuestRec = QUESTRECORD_AllocRecord113c(m, 0) >>> 0
      const initQuest = this.initialQuestBuffers[d as 0 | 1 | 2]
      for (let b = 0; b < 96; b++) {
        m.setU8((this.pSmallScratch + b) >>> 0, initQuest[b]!)
      }
      // `.d2s` `Woo!` load (`D2Game:0x6FD0B5A9` / `0x6FC73138`): `D2Common:0x6FD7D140` with
      // `wSize = 0x60`, `bResetSessionBits = 1`.
      QUESTRECORD_CopyBufferToRecord113c(m, pQuestRec, this.pSmallScratch, 0x60, 1)
      m.setU32((pPlayerData + 0x10 + d * 4) >>> 0, pQuestRec)

      const initWp = this.initialWaypointBuffers[d as 0 | 1 | 2]
      for (let b = 0; b < 16; b++) {
        m.setU8((this.pSmallScratch + b) >>> 0, initWp[b]!)
      }
      const pWpData = m.alloc(0x10) >>> 0
      // `.d2s` `WS` load (`D2Game:0x6FD0B52C` / `0x6FC7309D`): `D2Common:0x6FDB7D60`.
      WAYPOINT_LoadWaypointData113c(m, pWpData, this.pSmallScratch)
      m.setU32((pPlayerData + 0x1c + d * 4) >>> 0, pWpData)
    }
    m.set(pPlayer, D2UnitStrc.pUnitData, pPlayerData)
    // `PLAYER_InitPlayerUnitSubsystems` (`0x6FC58620`) -> `0x6FC576F0` / `0x6FCD24D0` / `0x6FCB7120`:
    // per-difficulty NPC intro bit-buffer pairs, `pArenaUnit (+0x34)`, and pet table (`+0x44`).
    PLAYER_AllocPlayerDataQuestBitBuffers_6FC576F0_113c(m, pPlayer, this.pGame)
    if (this.initialNpcIntroBuffer !== null) {
      for (let b = 0; b < PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C; b++) {
        m.setU8((this.pSmallScratch + b) >>> 0, this.initialNpcIntroBuffer[b]!)
      }
      // `.d2s` `0x7701` load (`D2Game:0x6FD0DC00` -> `0x6FD0B440`): verbatim 6×8B copy strictly
      // before `QUESTS_OnClientJoinGame_6FC55090_113c`.
      const introRc = PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(
        m,
        pPlayer,
        this.pSmallScratch,
        this.initialNpcIntroBuffer.byteLength,
      )
      if (introRc !== 0) {
        throw new Error(
          `PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c failed with rc=0x${introRc.toString(16)}`,
        )
      }
    }
    ARENA_AllocPlayerArenaUnit_6FCD24D0_113c(m, this.pGame, pPlayer)
    PETS_AllocAndInitPlayerPetTable_6FCB7120_113c(m, this.pGame, pPlayer)

    const pInventory = m.alloc(D2InventoryStrc_SIZE) >>> 0
    m.set(pInventory, D2InventoryStrc.dwSignature, 0x01020304)
    m.set(pInventory, D2InventoryStrc.pOwner, pPlayer)
    m.set(pInventory, D2InventoryStrc.dwWeaponId, 0xffffffff)
    m.set(pPlayer, D2UnitStrc.pInventory, pInventory)

    let pSpawnRoom = this.defaultRoomPtr >>> 0
    let spawnX = this.spawnX
    let spawnY = this.spawnY
    if (useFullDrlg) {
      if (pAct === 0) {
        throw new Error(
          `Missing pGame->pAct[${spawnActIdx}] for full-DRLG player spawn (areaId=${this.initialAreaId})`,
        )
      }
      const existingSpawnRoom = this.findActiveRoomInActAtSubtile(pAct, this.spawnX, this.spawnY)
      if (
        existingSpawnRoom !== 0 &&
        (COLLISION_CheckMaskWithPattern1_113c(m, existingSpawnRoom, this.spawnX, this.spawnY, 2, 0x1c09) &
          0xffff) === 0
      ) {
        pSpawnRoom = existingSpawnRoom
      } else {
        const pOutX = this.pSmallScratch >>> 0
        const pOutY = (this.pSmallScratch + 4) >>> 0
        m.setU32(pOutX, 0)
        m.setU32(pOutY, 0)
        const pFreshRoom =
          DUNGEON_FindFreeSpawnPositionInLevel113c(
            m,
            pAct,
            this.initialAreaId,
            0,
            pOutX,
            pOutY,
            2,
          ) >>> 0
        if (pFreshRoom === 0) {
          throw new Error(
            `DUNGEON_FindFreeSpawnPositionInLevel113c failed for act=${spawnActIdx} areaId=${this.initialAreaId}`,
          )
        }
        pSpawnRoom = pFreshRoom
        spawnX = m.u32(pOutX) | 0
        spawnY = m.u32(pOutY) | 0
      }
    }

    // `PATH_AllocDynamicPath` (`0x6FD86030`) stamps the collision footprint and links the unit into
    // `pSpawnRoom` itself when the room is non-NULL.
    this.initDynamicPathOnUnit(pPlayer, spawnX, spawnY, pSpawnRoom, true)
    this.insertUnitIntoGameHash(pPlayer, UNIT_PLAYER, unitId)

    // Create the player's extended stat list with `fpStatChanged = 0` while hydrating base &
    // `initialPlayerStats` so setting `MAXHP (7)` / `MAXMANA (9)` / `MAXSTAMINA (11)` does NOT
    // trigger `0x6FCF9470`'s `scaleResourceStat` and clobber depleted initial HP/Mana/Stamina.
    // `fpStatChanged = 0x6FCF9470` is installed immediately below before `initialItems` load.
    const pStatListEx = STATLIST_CreateEx113c(m, pPlayer, 0x80000000, this.pGame, 0) >>> 0
    // `PLAYER_InitPlayerUnitSubsystems` (`D2Game:0x6FC58620`) -> `0x6FD00460`: establish player
    // alignment `2` (GOOD) on `STATE_ALIGNMENT (0x69)` so `UNITS_AreUnitsAligned` (`0x6FDD4D30`)
    // distinguishes players from hostile evil monsters (`alignment = 0`).
    SUNIT_SetMonsterAlignmentState113c(m, pPlayer, 2, 1)
    const charStats = getCharStatsPure113c(entry.charClass)
    if (
      charStats.str === undefined ||
      charStats.dex === undefined ||
      charStats.vit === undefined ||
      charStats.int === undefined ||
      charStats.hpAdd === undefined ||
      charStats.stamina === undefined
    ) {
      throw new Error(`Incomplete 1.13c CharStats record for classId=${entry.charClass}`)
    }
    const str = charStats.str
    const dex = charStats.dex
    const vit = charStats.vit
    const ene = charStats.int
    const hpAdd = charStats.hpAdd
    const stamBase = charStats.stamina
    const baseHp = (vit + hpAdd) << 8
    const baseMana = ene << 8
    const baseStam = stamBase << 8

    STATLIST_SetUnitStat113c(m, pPlayer, STAT_STRENGTH, str, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_ENERGY, ene, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_DEXTERITY, dex, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_VITALITY, vit, 0)
    if (!useFullDrlg) {
      STATLIST_SetUnitStat113c(m, pPlayer, STAT_STATPTS, 5, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, STAT_NEWSKILLS, 1, 0)
    }
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_HITPOINTS, baseHp, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXHP, baseHp, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, baseMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXMANA, baseMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, baseStam, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXSTAMINA, baseStam, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_LEVEL, 1, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_EXPERIENCE, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_GOLD, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_GOLDBANK, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_VELOCITYPERCENT, 100, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_ATTACKRATE, 100, 0)
    // `other_animrate` (stat `0x45`) scales every animation that is neither cast / walk / run /
    // get-hit / attack (`D2Common 0x6FD83110` default branch, clamped to `15..175`). A real player
    // has 100 here (a 9-frame Dodge ends after 9 frames); 0 would run those modes at 15% speed.
    STATLIST_SetUnitStat113c(m, pPlayer, 0x45, 100, 0)
    if (this.initialPlayerStats !== undefined) {
      for (const [rawKey, val] of Object.entries(this.initialPlayerStats)) {
        const statId = Number(rawKey)
        if (Number.isInteger(statId) && statId >= 0) {
          STATLIST_SetUnitStat113c(m, pPlayer, statId, val | 0, 0)
        }
      }
    }
    // Wire authentic `D2GAME_ITEMSTAT_OnStatChangedCallback113c` (`0x6FCF9470`) after base stat
    // hydration so equipped, unequipped, swapped, socketed, and charm stats update `+skills` /
    // `oskill` / vitals scaling natively in kernel.
    if (pStatListEx !== 0) {
      m.setU32((pStatListEx + 0x5c) >>> 0, 0x6fcf9470)
    }
    // `D2Game:0x6FD00F40` -> `0x6FC57E20` -> `0x6FC982F0` -> `D2Common.#11090/#10595`
    // (`UNITS_UpdateAnimFrame`, `0x6FD835F0`): populate `dwFrameCountPrecise (+0x48)` and
    // `wAnimSpeed (+0x4C)` from `AnimData.d2` for `(dwClassId, weaponClass, dwAnimMode)` + stat `0x45`.
    UNITS_UpdateAnimFrame113c(m, pPlayer)

    const pSkills = SKILLS_AllocSkillList113c(m, 0) >>> 0
    m.set(pPlayer, D2UnitStrc.pSkills, pSkills)
    // Real player init (`D2Game 0x6FC5864D` + `D2Common.#10506`): Attack plus the class's
    // `CharStats.txt` `Skill 1..10` (Kick, Throw, Unsummon, ...), then default hand skills.
    SKILLS_InitCharStartSkills113c(m, pPlayer)
    entry.pPlayer = pPlayer

    if (this.initialSkillLevels !== undefined) {
      // Real `'if'` skill loader (`D2Game:0x6FD0CA60`, `0x6FD0CAEA..0x6FD0CAEC`): only skills with
      // `baseLvl > 0` create a `D2SkillStrc` node (`SKILLS_SetSkillLevelOnUnit`). Synthesizing a
      // `baseLvl = 0` node for unlearned saved hand skills or hotkeys would allow `+All Skills` /
      // `+Class Skills` gear (`0x6FDA05C0`) to evaluate and activate an unlearned class skill.
      // Innate universal skills (`0..5`, `217..220`) are already installed by
      // `SKILLS_InitCharStartSkills113c` above, and item-granted `+Specific Skill` (`107`) /
      // `oskill` (`97`) / charged (`204`) skills are added natively by `0x6FCF9470` during
      // `loadInitialItemsIntoKernelInventory` before `0x6FD0CC90` assigns saved hand skills.
      for (const [rawKey, rawLvl] of Object.entries(this.initialSkillLevels)) {
        const skillId = Number(rawKey)
        const baseLvl = Math.max(0, Math.min(255, Math.floor(Number(rawLvl) || 0)))
        if (
          Number.isInteger(skillId) &&
          skillId > 0 &&
          skillId < SKILLS_TXT_COUNT_113C &&
          baseLvl > 0
        ) {
          SKILLS_SetSkillLevelOnUnit113c(m, pPlayer, skillId, baseLvl, 1, 0, 0)
        }
      }
    } else {
      if (this.initialLeftSkill > 0 && this.initialLeftSkill < SKILLS_TXT_COUNT_113C) {
        SKILLS_SetSkillLevelOnUnit113c(m, pPlayer, this.initialLeftSkill, 1, 1, 0, 0)
      }
      if (
        this.initialRightSkill > 0 &&
        this.initialRightSkill < SKILLS_TXT_COUNT_113C &&
        this.initialRightSkill !== this.initialLeftSkill
      ) {
        SKILLS_SetSkillLevelOnUnit113c(m, pPlayer, this.initialRightSkill, 1, 1, 0, 0)
      }
    }

    const leftId =
      this.initialLeftSkill >= 0 &&
      this.initialLeftSkill !== 5 &&
      this.initialLeftSkill < SKILLS_TXT_COUNT_113C &&
      SKILLS_GetSkillById113c(m, pPlayer, this.initialLeftSkill, -1) !== 0
        ? this.initialLeftSkill
        : 0
    const rightId =
      this.initialRightSkill >= 0 &&
      this.initialRightSkill !== 5 &&
      this.initialRightSkill < SKILLS_TXT_COUNT_113C &&
      SKILLS_GetSkillById113c(m, pPlayer, this.initialRightSkill, -1) !== 0
        ? this.initialRightSkill
        : 0
    SKILLS_SetLeftSkill113c(m, pPlayer, leftId, -1)
    SKILLS_SetRightSkill113c(m, pPlayer, rightId, -1)
    PLAYER_StoreLeftSkill113c(m, pPlayer)
    PLAYER_StoreRightSkill113c(m, pPlayer)

    if (this.initialHotkeys !== undefined) {
      const count = Math.min(16, this.initialHotkeys.length)
      for (let slot = 0; slot < count; slot++) {
        const raw = this.initialHotkeys[slot]! >>> 0
        const word = raw & 0xffff
        if (word === 0xffff || (word & 0x7fff) === 0x7fff) continue
        const skId = word & 0x7fff
        const bLeft = (word & 0x8000) !== 0 ? 1 : 0
        if (skId >= 0 && skId < SKILLS_TXT_COUNT_113C) {
          // Real `D2Game:0x6FD0D411..0x6FD0D453` -> `0x6FC694E0` writes hotkey slots into
          // `pClient+0x3DC` only and never synthesizes `baseLvl = 0` nodes on `pPlayer->pSkills`.
          PLAYER_SetClientSkillHotkeySlot113c(m, pPlayer, slot, skId, bLeft, 0xffffffff)
        }
      }
    }

    // Prime `pClient+0x48C..+0x4A4` save-header sync shadow (`D2Game.dll:0x6FC6BEF2` join sync)
    // directly without queueing or wiping previously queued handshake packets (`0x01`/`0x00`/`0x02`).
    // Under `useFullDrlg`, keep `pModStat` intact so Frame-2 `0x6FC988B0` + `0x6FC6B463` emit the
    // real-DLL `0x1D`/`0x1E`/`0x1F` attribute sync before `0x6FCBD850` frees `pModStat` at end of F2.
    if (!this.adoptedSnapshot && entry.pClient !== 0) {
      m.setU32((entry.pClient + 0x1b0) >>> 0, 0)
      this.syncClientSaveHeaderShadow113c(entry)
      if (!useFullDrlg) {
        STATLIST_FreeModStats113c(m, pPlayer)
      }
      // Schedule initial player `EVENT 3` (`EVENT_REGEN`, `dwGameFrame + 1`) so life/mana/stamina
      // and timed potion regen (`0x6FCCEDC0`) tick identically to real `D2Game.dll` player spawn.
      const curFrame = m.get(this.pGame, D2GameStrc.dwGameFrame) >>> 0
      EVENT_SetEventFull113c(m, this.pGame, pPlayer, 3, (curFrame + 1) >>> 0, 0, 0, 0)
      // `0x6FC57E20` also schedules `EVENT 0x0B` (`PLAYER_Event11_PeriodicTick`, `0x6FC99A60`) at
      // `dwGameFrame + 250`; it re-arms itself every 30 frames and is what announces new pets
      // (`0x7F`). The real DLL places the player one frame before a full-DRLG join frame here
      // (its ticks land on frames `251 + 30k`).
      const placedFrame = this.sliceWorld.hasFullDrlg === true && curFrame > 0 ? curFrame - 1 : curFrame
      EVENT_SetEventFull113c(m, this.pGame, pPlayer, 0x0b, (placedFrame + 0xfa) >>> 0, 0, 0, 0)
    }

    return pPlayer
  }

  private handleGameplayQueue1Packet(clientId: number, pPacket: number, pktLen: number): number {
    if (pktLen <= 0) return 3
    const entry = this.clients.get(clientId)
    if (entry === undefined || entry.closed || entry.pClient === 0) return 2
    if (!this.adoptedSnapshot) {
      this.m.setU32((entry.pClient + 0x3d8) >>> 0, this.virtualTickMs >>> 0)
    }

    const rawBytes = new Uint8Array(pktLen)
    for (let i = 0; i < pktLen; i++) {
      rawBytes[i] = this.m.u8((pPacket + i) >>> 0)
    }

    const firstOp = rawBytes[0]!
    const isSkillOp =
      (firstOp >= 0x05 && firstOp <= 0x0a) || (firstOp >= 0x0c && firstOp <= 0x11)
    if (isSkillOp) {
      const expectedSkillLen =
        firstOp === 0x05 || firstOp === 0x08 || firstOp === 0x0c || firstOp === 0x0f ? 5 : 9
      if (pktLen < expectedSkillLen) return 3
    }
    if (firstOp === 0x3a || firstOp === 0x3b) {
      return C2S_DispatchPacketMem113c(this.m, this.pGame, entry.pClient, pPacket, pktLen)
    }
    if ((firstOp >= 0x01 && firstOp <= 0x04) || isSkillOp || firstOp === 0x5f) {
      ensureSliceWorldPathMemory113c(this.sliceWorld)
    }

    if (
      !this.adoptedSnapshot &&
      isSkillOp &&
      entry.pPlayer !== 0 &&
      this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) === 4
    ) {
      entry.activeWaypointUnitId = 0
      const pSkills = this.m.get(entry.pPlayer, D2UnitStrc.pSkills) >>> 0
      const pSk =
        pSkills !== 0
          ? firstOp <= 0x0a
            ? (SKILLS_GetLeftSkillFromSkillList113c(this.m, pSkills) >>> 0)
            : (this.m.get(pSkills, D2SkillListStrc.pRightSkill) >>> 0)
          : 0
      const activeSkillId = pSk !== 0 ? (SKILLS_GetSkillIdFromSkill113c(this.m, pSk, 0, 0) | 0) : 0
      this.requirePlayerSkillsTxtRecord(activeSkillId, 'handleGameplayQueue1Packet')
    }

    const sliceCallees = buildSliceC2SCallees113c(this.sliceWorld)
    if (firstOp >= 0x0c && firstOp <= 0x11) {
      if (
        entry.pPlayer !== 0 &&
        this.m.u32((entry.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) === 4
      ) {
        if (
          this.m.get(entry.pPlayer, D2UnitStrc.pStatListEx) !== 0 &&
          STATES_CheckState113c(this.m, entry.pPlayer, 1) !== 0
        ) {
          return 0
        }
        if (firstOp === 0x0c || firstOp === 0x0f) {
          const x = this.m.u16((pPacket + 1) >>> 0)
          const y = this.m.u16((pPacket + 3) >>> 0)
          if (x === 0 || y === 0) {
            return 0
          }
        }
      }
      const rightSkillCallees: C2SPacketCallees113c = {
        ...(sliceCallees.findServerUnit !== undefined
          ? { findServerUnit: sliceCallees.findServerUnit }
          : {}),
        onStartAttackOnUnit: (mem, pg, plr, tgt, mode) => {
          PLAYER_StartCastSkillOnUnitK3_113c(mem, pg, plr, mode, tgt)
        },
        onAfterModeStarted: (mem, plr) => {
          sliceCallees.onAfterModeStarted?.(mem, plr)
          if (!this.adoptedSnapshot && !this.sliceWorld.hasFullDrlg) {
            const activeMode = mem.get(plr, D2UnitStrc.dwAnimMode) >>> 0
            if (
              activeMode === PLRMODE_WALK ||
              activeMode === PLRMODE_RUN ||
              activeMode === PLRMODE_TOWN_WALK
            ) {
              this.broadcastPlayerMove0F(plr, activeMode)
            }
          }
        },
      }
      return C2S_DispatchPacketMem113c(
        this.m,
        this.pGame,
        entry.pClient,
        pPacket,
        pktLen,
        rightSkillCallees,
      )
    }

    const callees: C2SPacketCallees113c = {
      ...(sliceCallees.findServerUnit !== undefined
        ? { findServerUnit: sliceCallees.findServerUnit }
        : {}),
      ...(sliceCallees.onStartAttackOnUnit !== undefined
        ? { onStartAttackOnUnit: sliceCallees.onStartAttackOnUnit }
        : {}),
      ...(sliceCallees.onAfterModeStarted !== undefined
        ? { onAfterModeStarted: sliceCallees.onAfterModeStarted }
        : {}),
      onStartWalkOrRun: (mem, pg, plr, nPlrMode, nX, nY, pTargetUnit) => {
        entry.activeWaypointUnitId = 0
        sliceCallees.onStartWalkOrRun?.(mem, pg, plr, nPlrMode, nX, nY, pTargetUnit)
        if (!this.adoptedSnapshot && !this.sliceWorld.hasFullDrlg) {
          const activeMode = mem.get(plr, D2UnitStrc.dwAnimMode) >>> 0
          if (
            activeMode === PLRMODE_WALK ||
            activeMode === PLRMODE_RUN ||
            activeMode === PLRMODE_TOWN_WALK
          ) {
            this.broadcastPlayerMove0F(plr, activeMode)
          }
        }
      },
      onUnhandledOpcode: (mem, pGame, pPlayer, opcode, pktPtr, len) => {
        if (!this.adoptedSnapshot) {
          // Single-room sandbox boundaries (bypassed when full kernel DRLG is active so C2S 0x49
          // and C2S 0x13 execute natively through `0x6FCF0D30` / `0x6FCF0910` -> `0x6FC8D0F0`):
          if (!this.sliceWorld.hasFullDrlg) {
            if (opcode === 0x49 && len >= 9) {
              const waypointUnitId = mem.u32((pktPtr + 1) >>> 0) >>> 0
              const destAreaId = mem.u32((pktPtr + 5) >>> 0) >>> 0
              this.handleC2SWaypointTravel(entry, waypointUnitId, destAreaId)
              return 9
            }
            if (opcode === 0x13 && len >= 9) {
              const targetType = mem.u32((pktPtr + 1) >>> 0) >>> 0
              const targetId = mem.u32((pktPtr + 5) >>> 0) >>> 0
              if (targetType === UNIT_OBJECT_113C && this.portalsByObjectId.has(targetId)) {
                this.executePortalInteract(entry, targetId)
                return 9
              }
              if (targetType === UNIT_OBJECT_113C) {
                const pObj = SUNIT_GetServerUnit113c(mem, pGame, UNIT_OBJECT_113C, targetId) >>> 0
                if (pObj !== 0 && isWaypointObjectClassIdInMem113c(mem, mem.get(pObj, D2UnitStrc.dwClassId) >>> 0)) {
                  entry.activeWaypointUnitId = targetId
                }
              }
            }
          }
          if (opcode === 0x51 && len >= 9) {
            const rc = PACKET_Srv3C_SetSkillHotkey_6FCEBC70_113c(mem, pGame, pPlayer, pktPtr, 9)
            if (rc === 0) {
              const dwRaw = mem.u32((pktPtr + 1) >>> 0) >>> 0
              const slot = (dwRaw >>> 16) & 0x0f
              const slotAddr = (entry.pClient + slot * 8) >>> 0
              const wSkillId = mem.u16((slotAddr + 0x3dc) >>> 0) & 0xffff
              const bLeft = mem.u8((slotAddr + 0x3de) >>> 0) & 0x01
              const dwItemGuid = mem.u32((slotAddr + 0x3e0) >>> 0) >>> 0
              const word =
                wSkillId === 0xffff
                  ? 0xffff
                  : (((wSkillId & 0x0fff) | (bLeft !== 0 ? 0x8000 : 0)) & 0xffff)
              const pkt7b = new Uint8Array(8)
              const dv7b = new DataView(pkt7b.buffer)
              pkt7b[0] = 0x7b
              pkt7b[1] = slot & 0xff
              dv7b.setUint16(2, word, true)
              dv7b.setUint32(4, dwItemGuid, true)
              this.queueBytesToClientBuffer(mem, entry.pClient, pkt7b)
            }
            return 9
          }
          if (opcode === 0x15 && len >= 4) {
            let s1End = 3
            while (s1End < len && rawBytes[s1End] !== 0) s1End++
            const msgBytes = rawBytes.subarray(3, s1End)
            let msgText = ''
            for (let i = 0; i < msgBytes.byteLength; i++) {
              msgText += String.fromCharCode(msgBytes[i]!)
            }
            const trimmed = msgText.trim()
            const playersSetMatch = /^players set to (-?\d+)$/i.exec(trimmed)
            const slashPlayersMatch = /^\/players(.*)$/i.exec(trimmed)
            const barePlayersMatch = /^players(?:\s+(?:set\s+)?|\s*:\s*)(-?\d+)$/i.exec(trimmed)
            if (playersSetMatch || slashPlayersMatch || barePlayersMatch) {
              let parsedVal: number
              if (playersSetMatch) {
                parsedVal = Number(playersSetMatch[1])
              } else if (slashPlayersMatch) {
                const atoiMatch = /^[\t\n\v\f\r :]*([+-]?\d+)/.exec(slashPlayersMatch[1] ?? '')
                parsedVal = atoiMatch ? Number.parseInt(atoiMatch[1]!, 10) : 1
              } else {
                parsedVal = Number(barePlayersMatch![1])
              }
              const applied = this.setPlayersX(parsedVal)
              const sysReply = `players set to ${applied}`
              const srvName = 'Server'
              const s2cSys = new Uint8Array(10 + srvName.length + 1 + sysReply.length + 1)
              s2cSys[0] = 0x26
              s2cSys[1] = 0x04
              for (let i = 0; i < srvName.length; i++) {
                s2cSys[10 + i] = srvName.charCodeAt(i) & 0x7f
              }
              s2cSys[10 + srvName.length] = 0
              for (let i = 0; i < sysReply.length; i++) {
                s2cSys[10 + srvName.length + 1 + i] = sysReply.charCodeAt(i) & 0x7f
              }
              s2cSys[s2cSys.byteLength - 1] = 0
              this.queueBytesToClientBuffer(mem, entry.pClient, s2cSys)
              return len
            }

            // Standard `0x15 ChatMessage`: echo `0x26 ChatMessage` (`chatType=1`)
            const nameLen = entry.charName.length
            const s2c26 = new Uint8Array(10 + nameLen + 1 + msgBytes.byteLength + 1)
            s2c26[0] = 0x26
            s2c26[1] = 0x01
            // `nUnitType = 2` (+0x03) and name colour `1` (+0x09), as emitted by the real 1.13c DLL and
            // captured from a live D2GS (`26 01 00 02 00000000 00 01 <name>\0 <text>\0`).
            s2c26[3] = 0x02
            s2c26[9] = 0x01
            for (let i = 0; i < nameLen; i++) {
              s2c26[10 + i] = entry.charName.charCodeAt(i) & 0x7f
            }
            s2c26[10 + nameLen] = 0
            s2c26.set(msgBytes, 10 + nameLen + 1)
            s2c26[s2c26.byteLength - 1] = 0
            for (const recipient of this.clients.values()) {
              if (recipient.closed || recipient.pClient === 0) continue
              if (this.m.u32((recipient.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) {
                continue
              }
              this.queueBytesToClientBuffer(mem, recipient.pClient, s2c26)
            }
            return len
          }
        }

        // Non-town TP scroll/tome (`0x20`) on fresh single-room bridge (pre-Phase 2E DRLG):
        // without full DRLG (`pActMisc->pDrlg === 0`), kernel `0x6FCC24C0` cannot allocate Act Town
        // `pLevel`. Enforce all authentic 1.13c guards (`0x6FCEF730` -> `0x6FCECF00` -> `0x6FCF9BF0`
        // -> `0x6FCCF450`: exact len 13, owned stored item, empty cursor, inventory grid page 0,
        // `|dx|,|dy| <= 50`, and non-Uber-Tristram `areaId !== 0x88`) before consuming scroll/tome
        // charge via kernel helpers and spawning a local portal; reject cleanly without falling
        // through to `0x6FCC24C0` while `!hasFullDrlg`.
        if (!this.adoptedSnapshot && !this.sliceWorld.hasFullDrlg && opcode === 0x20 && len === 13) {
          const itemId = mem.u32((pktPtr + 1) >>> 0) >>> 0
          const targetX = mem.u32((pktPtr + 5) >>> 0) | 0
          const targetY = mem.u32((pktPtr + 9) >>> 0) | 0
          const pItem = SUNIT_GetServerUnit113c(mem, pGame, UNIT_ITEM_113C, itemId) >>> 0
          const pPlrRoom = (UNITS_GetRoom113c(mem, pPlayer) >>> 0) || this.defaultRoomPtr
          if (pItem !== 0 && pPlrRoom !== 0 && DUNGEON_CheckRoomIsTown113c(mem, pPlrRoom) === 0) {
            const baseCode = ITEMS_GetBaseCode113c(mem, pItem) >>> 0
            if (baseCode === 0x20637374 || baseCode === 0x206b6274) {
              const pPlrInv = mem.get(pPlayer, D2UnitStrc.pInventory) >>> 0
              const isValidStored =
                C2S_ValidateStoredItem_6FCECF00_113c(mem, pGame, itemId, pPlayer) === 0
              const hasEmptyCursor =
                pPlrInv !== 0 && (INVENTORY_GetCursorItem113c(mem, pPlrInv) >>> 0) === 0
              const isInventoryGridPage = ITEMS_GetInvPage113c(mem, pItem) === 0
              const plrX = UNITS_GetX113c(mem, pPlayer) | 0
              const plrY = UNITS_GetY113c(mem, pPlayer) | 0
              const inRange = Math.abs(plrX - targetX) <= 50 && Math.abs(plrY - targetY) <= 50
              const notUberTristram = this.areaId !== 0x88
              if (
                isValidStored &&
                hasEmptyCursor &&
                isInventoryGridPage &&
                inRange &&
                notUberTristram
              ) {
                let shouldSpawnPortal = true
                if (baseCode === 0x206b6274) {
                  const curQty = STATLIST_GetUnitStat113c(mem, pItem, 70, 0) | 0
                  if (curQty <= 0) {
                    shouldSpawnPortal = false
                  } else {
                    const nextQty = (curQty - 1) | 0
                    STATLIST_SetUnitStat113c(mem, pItem, 70, nextQty, 0)
                    if (entry.pClient !== 0) {
                      NET_SendPacket0x3E_ItemStatBitStream113c(
                        mem,
                        pItem,
                        0,
                        entry.pClient,
                        1,
                        70,
                        nextQty >>> 0,
                      )
                    }
                  }
                } else {
                  ITEMS_ConsumeGridItemAndNotify9D_6FCF39B0_113c(mem, pItem, pPlayer, pGame)
                }
                if (shouldSpawnPortal) {
                  this.openTownPortalForPlayer(entry)
                }
                this.syncItemUnitIdCounters()
              }
              return len
            }
          }
        }

        const k4Rc = tryApplyQuestAndNpcC2SPacketK4_113c(
          mem,
          pGame,
          pPlayer,
          rawBytes,
          () => {
            syncAndPruneSliceWorld113c(this.sliceWorld)
          },
        )
        this.syncItemUnitIdCounters()

        if (k4Rc !== null) {
          return k4Rc === 0 ? len : k4Rc
        }
        return C2S_DispatchPacketMem113c(mem, pGame, entry.pClient, pktPtr, len)
      },
    }

    // `0x5F` goes through the real `C2S_Packet5F_UpdatePlayerPos` (`D2Game 0x6FCF0790`) like every
    // other opcode: the handler ignores the report while a skill is in use / the player is dying /
    // the drift is below 5 sub-tiles, and never answers with an unconditional `0x15`.
    const dispatchRc = C2S_DispatchPacketMem113c(
      this.m,
      this.pGame,
      entry.pClient,
      pPacket,
      pktLen,
      callees,
    )
    this.syncLivePlayerRoomAndAreaState()
    return dispatchRc
  }

  private findUnitInActiveRoom(unitType: number, unitId: number): number {
    if (this.pGame !== 0) {
      const fromHash = SUNIT_GetServerUnit113c(this.m, this.pGame, unitType >>> 0, unitId >>> 0) >>> 0
      if (fromHash !== 0) return fromHash
    }
    const pRoom = this.defaultRoomPtr >>> 0
    if (pRoom === 0) return 0
    let pUnit = this.m.get(pRoom, D2ActiveRoomStrc.pUnitFirst) >>> 0
    let guard = 0
    while (pUnit !== 0 && guard++ < 2048) {
      if (
        (this.m.get(pUnit, D2UnitStrc.dwUnitType) >>> 0) === (unitType >>> 0) &&
        (this.m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0) === (unitId >>> 0)
      ) {
        return pUnit
      }
      pUnit = this.m.get(pUnit, D2UnitStrc.pRoomUnitNext) >>> 0
    }
    return 0
  }

  private stopPlayerMovementInPlace(entry: InternalClientEntry113c): void {
    const pPlayer = entry.pPlayer >>> 0
    if (pPlayer === 0) return
    const pPlrRoom = (UNITS_GetRoom113c(this.m, pPlayer) >>> 0) || this.defaultRoomPtr
    const isTown = DUNGEON_CheckRoomIsTown113c(this.m, pPlrRoom) !== 0
    const neutralMode = isTown ? PLRMODE_TOWN_NEUTRAL : PLRMODE_NEUTRAL
    this.m.set(pPlayer, D2UnitStrc.dwAnimMode, neutralMode)
    const pPath = this.m.get(pPlayer, D2UnitStrc.pPath) >>> 0
    if (pPath !== 0) {
      const curX = this.m.get(pPath, D2DynamicPathStrc.wPosX) & 0xffff
      const curY = this.m.get(pPath, D2DynamicPathStrc.wPosY) & 0xffff
      this.m.set(pPath, D2DynamicPathStrc.wTargetX, curX)
      this.m.set(pPath, D2DynamicPathStrc.wTargetY, curY)
      this.m.set(pPath, D2DynamicPathStrc.pTargetUnit, 0)
      this.m.set(pPath, D2DynamicPathStrc.nDist, 0)
      this.m.set(pPath, D2DynamicPathStrc.nStepNum, 0)
      this.m.set(pPath, D2DynamicPathStrc.nDistance, 0)
    }
    const pu = this.sliceWorld.pathUnitByPtr.get(pPlayer)
    if (pu !== undefined) {
      pu.dwAnimMode = neutralMode
    }
  }

  private handleC2SWaypointTravel(
    entry: InternalClientEntry113c,
    waypointUnitId: number,
    destAreaId: number,
  ): void {
    const pPlayer = entry.pPlayer >>> 0
    if (pPlayer === 0 || entry.pClient === 0) return
    // Clear `pPlayer->bInteract (+0x6C)` set by kernel `OBJ_OperateWaypoint_6FC8CF90_113c` on close/travel
    this.m.setU8((pPlayer + 0x6c) >>> 0, 0)

    if (destAreaId === 0 || destAreaId === this.areaId) {
      entry.activeWaypointUnitId = 0
      return
    }

    if (destAreaId < 1 || destAreaId > 136) {
      entry.activeWaypointUnitId = 0
      return
    }

    if (WAYPOINT_GetWaypointNoFromLevelId113c(this.m, destAreaId, this.pSmallScratch) === 0) {
      entry.activeWaypointUnitId = 0
      return
    }
    const destWpIdx = this.m.u16(this.pSmallScratch) & 0xffff

    const pWpData =
      PLAYER_GetWaypointDataForDifficulty_6FC21720_113c(this.m, pPlayer, this.pGame) >>> 0
    if (pWpData === 0 || WAYPOINT_GetWaypointState113c(this.m, pWpData, destWpIdx) === 0) {
      entry.activeWaypointUnitId = 0
      return
    }

    const candidateWpId =
      entry.activeWaypointUnitId !== 0 ? entry.activeWaypointUnitId : waypointUnitId
    if (candidateWpId === 0) return
    const pWpObj = this.findUnitInActiveRoom(UNIT_OBJECT_113C, candidateWpId)
    if (pWpObj === 0) {
      entry.activeWaypointUnitId = 0
      return
    }
    const wpObjClass = this.m.get(pWpObj, D2UnitStrc.dwClassId) >>> 0
    if (!isWaypointObjectClassIdInMem113c(this.m, wpObjClass)) {
      entry.activeWaypointUnitId = 0
      return
    }
    const plrX = UNITS_GetX113c(this.m, pPlayer) & 0xffff
    const plrY = UNITS_GetY113c(this.m, pPlayer) & 0xffff
    const wpX = UNITS_GetX113c(this.m, pWpObj) & 0xffff
    const wpY = UNITS_GetY113c(this.m, pWpObj) & 0xffff
    if (Math.hypot(plrX - wpX, plrY - wpY) > NPC_TETHER_RANGE_SUBTILES_113C) {
      entry.activeWaypointUnitId = 0
      return
    }

    this.warpClientToArea(entry, destAreaId)
  }

  /**
   * Bootstrap `destAreaId` in `SparseMemory113c` via `resolveAreaBootstrap`, warp `entry`'s player
   * to the destination waypoint/entry coordinates, update Act/room/collision state, and stream the
   * 1.13c S2C area transition sequence (`0x0A`, `0x08`, `0x03`/`0x53`, `0x07`, `0x15`, `0xAC`, `0x51`).
   */
  private warpClientToArea(entry: InternalClientEntry113c, destAreaId: number): boolean {
    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    if (pPlayer === 0 || entry.pClient === 0) return false

    const prevActIdx = this.actIdx
    const destActIdx = areaIdToActIdx113c(destAreaId)
    const rawBootstrap: LocalAreaBootstrap | null | undefined =
      this.resolveAreaBootstrap !== undefined
        ? this.resolveAreaBootstrap({
            act: destActIdx + 1,
            areaId: destAreaId,
            mapSeed: this.initSeedValue,
            difficulty: this.difficultyValue,
          })
        : null
    const bootstrap: LocalAreaBootstrap | null =
      rawBootstrap !== undefined && rawBootstrap !== null ? rawBootstrap : null

    const roomSubW =
      bootstrap !== null && bootstrap.subWidth !== undefined && bootstrap.subWidth > 0
        ? bootstrap.subWidth
        : 80
    const roomSubH =
      bootstrap !== null && bootstrap.subHeight !== undefined && bootstrap.subHeight > 0
        ? bootstrap.subHeight
        : 80
    const roomSubX =
      bootstrap !== null
        ? bootstrap.originX !== undefined
          ? bootstrap.originX
          : Math.max(0, bootstrap.spawnX - 20)
        : 4000 + destAreaId * 160
    const roomSubY =
      bootstrap !== null
        ? bootstrap.originY !== undefined
          ? bootstrap.originY
          : Math.max(0, bootstrap.spawnY - 20)
        : 4000

    let destX = bootstrap !== null ? bootstrap.spawnX : roomSubX + 20
    let destY = bootstrap !== null ? bootstrap.spawnY : roomSubY + 20
    const wpPreset =
      bootstrap !== null
        ? bootstrap.objects.find(
            (o) => o.isWaypoint === true || isWaypointObjectClassIdInMem113c(m, o.classId),
          )
        : undefined

    entry.activeWaypointUnitId = 0
    m.setU8((pPlayer + 0x6c) >>> 0, 0)

    const flushIfNearCapacity = (): void => {
      if (this.getQueuedByteCount(entry.pClient) >= 0x280) {
        this.flushClientQueueToSink(entry)
      }
    }

    // 0. Reset area portal caches
    this.portalsByObjectId.clear()

    // 1. Remove old room non-player units (`0x0A RemoveGroundUnit` for monsters, objects & ground
    // `UNIT_ITEM` units across BOTH `pOldRoom` and `pGame + 0x1720` matching `prevAreaId`) and
    // unlink/free them from `SparseMemory113c`
    const prevAreaId = this.areaId | 0
    const pOldRoom = this.defaultRoomPtr >>> 0
    const seenOldUnitPtrs = new Set<number>()
    const oldUnits: Array<{ readonly pUnit: number; readonly uType: number; readonly uId: number }> = []
    if (pOldRoom !== 0) {
      let pWalk = m.get(pOldRoom, D2ActiveRoomStrc.pUnitFirst) >>> 0
      let guard = 0
      while (pWalk !== 0 && guard++ < 2048) {
        const uType = m.get(pWalk, D2UnitStrc.dwUnitType) >>> 0
        const uId = m.get(pWalk, D2UnitStrc.dwUnitId) >>> 0
        if (uType !== UNIT_PLAYER && !seenOldUnitPtrs.has(pWalk)) {
          seenOldUnitPtrs.add(pWalk)
          oldUnits.push({ pUnit: pWalk, uType, uId })
        }
        pWalk = m.get(pWalk, D2UnitStrc.pRoomUnitNext) >>> 0
      }
    }
    if (this.pGame !== 0) {
      const oldItemHashBase = (this.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_ITEM_113C]!) >>> 0
      for (let b = 0; b < 128; b++) {
        let pHashItem = m.u32((oldItemHashBase + (b << 2)) >>> 0) >>> 0
        let hashGuard = 0
        while (pHashItem !== 0 && hashGuard++ < 256) {
          if (
            !seenOldUnitPtrs.has(pHashItem) &&
            m.get(pHashItem, D2UnitStrc.dwUnitType) === UNIT_ITEM_113C
          ) {
            const itemMode = m.get(pHashItem, D2UnitStrc.dwAnimMode) >>> 0
            if (itemMode === 3 || itemMode === 5) {
              const pItemRoom = UNITS_GetRoom113c(m, pHashItem) >>> 0
              if (pItemRoom !== 0 && m.u32((pItemRoom + 0x10) >>> 0) !== 0) {
                const itemAreaId = DUNGEON_GetLevelIdFromRoom113c(m, pItemRoom) | 0
                if (itemAreaId === prevAreaId) {
                  seenOldUnitPtrs.add(pHashItem)
                  oldUnits.push({
                    pUnit: pHashItem,
                    uType: UNIT_ITEM_113C,
                    uId: m.get(pHashItem, D2UnitStrc.dwUnitId) >>> 0,
                  })
                }
              }
            }
          }
          pHashItem = m.get(pHashItem, D2UnitStrc.pGameHashNext) >>> 0
        }
      }
    }
    for (let i = 0; i < oldUnits.length; i++) {
      const item = oldUnits[i]!
      UNITROOM_RemoveUnitFromRoom113c(m, item.pUnit)
      this.removeUnitFromGameHash(item.pUnit, item.uType, item.uId)
      if (item.uType === UNIT_ITEM_113C) {
        SUNIT_FreeUnit113c(m, this.pGame, item.pUnit)
      }
      if (
        item.uType === UNIT_MONSTER ||
        item.uType === UNIT_OBJECT_113C ||
        item.uType === UNIT_ITEM_113C
      ) {
        const pkt0a = new Uint8Array(6)
        const dv0a = new DataView(pkt0a.buffer)
        pkt0a[0] = 0x0a
        pkt0a[1] = item.uType & 0xff
        dv0a.setUint32(2, item.uId >>> 0, true)
        this.queueBytesToClientBuffer(m, entry.pClient, pkt0a)
        flushIfNearCapacity()
      }
    }
    if (pOldRoom !== 0) {
      UNITROOM_RemoveUnitFromRoom113c(m, pPlayer)
      DUNGEON_RemoveClientFromRoom113c(m, pOldRoom, entry.pClient)
      this.sliceWorld.roomByPtr.delete(pOldRoom)
    }

    // 2. Emit `0x08 RoomHide` (`MapRemove`) for all previously revealed rooms
    for (let i = 0; i < this.activeRevealedRooms.length; i++) {
      const rm = this.activeRevealedRooms[i]!
      const pkt08 = new Uint8Array(6)
      pkt08[0] = 0x08
      pkt08[1] = rm.tileX & 0xff
      pkt08[2] = (rm.tileX >>> 8) & 0xff
      pkt08[3] = rm.tileY & 0xff
      pkt08[4] = (rm.tileY >>> 8) & 0xff
      pkt08[5] = rm.areaId & 0xff
      this.queueBytesToClientBuffer(m, entry.pClient, pkt08)
      flushIfNearCapacity()
    }

    // 3. Allocate/bind destination `D2ActStrc` + `D2ActiveRoomStrc` + collision grid in `SparseMemory113c`
    this.actIdx = destActIdx
    this.areaId = destAreaId
    this.extraRevealedRooms = bootstrap !== null ? bootstrap.rooms : []

    const pArena = m.u32((this.pGame + 0x1d28) >>> 0) >>> 0
    if (pArena !== 0) {
      m.setU32(pArena, destAreaId >>> 0)
    }

    let pAct = m.u32((this.pGame + 0xbc + destActIdx * 4) >>> 0) >>> 0
    if (pAct === 0) {
      pAct = m.alloc(D2ActStrc_SIZE) >>> 0
      const pActMisc = m.alloc(0x4c0) >>> 0
      const pEnv = m.alloc(0x40) >>> 0
      m.set(pAct, D2ActStrc.dwMapSeed, this.initSeedValue >>> 0)
      m.set(pAct, D2ActStrc.nAct, destActIdx >>> 0)
      m.set(pAct, D2ActStrc.pEnvironment, pEnv)
      m.set(pAct, D2ActStrc.pActMisc, pActMisc)
      m.setU32((this.pGame + 0xbc + destActIdx * 4) >>> 0, pAct)
    }
    m.set(pAct, D2ActStrc.dwTownId, destAreaId >>> 0)

    const pLevel = m.alloc(0x240) >>> 0
    m.setU32((pLevel + 0x1d0) >>> 0, destAreaId >>> 0)

    const pRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
    const tileX = Math.trunc(roomSubX / 5)
    const tileY = Math.trunc(roomSubY / 5)
    const tileW = Math.trunc(roomSubW / 5)
    const tileH = Math.trunc(roomSubH / 5)
    const isDestTown = TOWN_AREA_IDS_113C.has(destAreaId)
    m.setU32((pRoomEx + 0x08) >>> 0, pAct)
    m.setU32((pRoomEx + 0x24) >>> 0, isDestTown ? 2 : 0)
    m.setU32((pRoomEx + 0x34) >>> 0, tileX >>> 0)
    m.setU32((pRoomEx + 0x38) >>> 0, tileY >>> 0)
    m.setU32((pRoomEx + 0x3c) >>> 0, tileW >>> 0)
    m.setU32((pRoomEx + 0x40) >>> 0, tileH >>> 0)
    m.setU32((pRoomEx + 0x58) >>> 0, pLevel)
    this.bindRoomLogicalInfo(pRoomEx, tileX, tileY, tileW, tileH)

    const pNewRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
    m.set(pNewRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
    m.set(pNewRoom, D2ActiveRoomStrc.pAct, pAct)
    m.set(pNewRoom, D2ActiveRoomStrc.nSubtileX, roomSubX >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nSubtileY, roomSubY >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nSubtileWidth, roomSubW >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nSubtileHeight, roomSubH >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nTileX, tileX >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nTileY, tileY >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nTileWidth, tileW >>> 0)
    m.set(pNewRoom, D2ActiveRoomStrc.nTileHeight, tileH >>> 0)
    m.setU32((pRoomEx + 0x28) >>> 0, pNewRoom)
    SEED_InitSeed113c(m, (pNewRoom + 0x6c) >>> 0)
    SEED_InitLowSeed113c(m, (pNewRoom + 0x6c) >>> 0, (this.initSeedValue ^ destAreaId) >>> 0)
    this.ensureMonRegForArea(destAreaId)

    const ppRoomsNear = m.alloc(16) >>> 0
    m.setU32(ppRoomsNear, pNewRoom)
    m.set(pNewRoom, D2ActiveRoomStrc.ppRoomsNear, ppRoomsNear)
    m.set(pNewRoom, D2ActiveRoomStrc.nRoomsNear, 1)

    const maskFn =
      bootstrap !== null
        ? (sx: number, sy: number): number => {
            const lx = (sx | 0) - roomSubX
            const ly = (sy | 0) - roomSubY
            if (lx < 0 || ly < 0 || lx >= roomSubW || ly >= roomSubH) {
              return 0x0001
            }
            if (
              bootstrap.collision !== undefined &&
              bootstrap.originX !== undefined &&
              bootstrap.originY !== undefined
            ) {
              return bootstrap.collision[ly * roomSubW + lx]! & 0xffff
            }
            return bootstrap.isWalkable(destAreaId, sx, sy) ? 0x0000 : 0x0001
          }
        : (sx: number, sy: number): number => {
            if (
              sx <= roomSubX ||
              sy <= roomSubY ||
              sx >= roomSubX + roomSubW - 1 ||
              sy >= roomSubY + roomSubH - 1
            ) {
              return 0x0001
            }
            return 0x0000
          }
    bindRoomCollisionGrid113c(m, pNewRoom, roomSubX, roomSubY, roomSubW, roomSubH, maskFn)

    if (wpPreset !== undefined) {
      const pCoords = this.pSmallScratch >>> 0
      m.setU32(pCoords, wpPreset.x >>> 0)
      m.setU32((pCoords + 4) >>> 0, wpPreset.y >>> 0)
      let foundRoom = COLLISION_FindFreePosition113c(m, pNewRoom, pCoords, 0, 2, 0x1c09, 0x1c09, 0, 50, 1) >>> 0
      if (foundRoom === 0) {
        m.setU32(pCoords, wpPreset.x >>> 0)
        m.setU32((pCoords + 4) >>> 0, wpPreset.y >>> 0)
        foundRoom = COLLISION_FindFreePosition113c(m, pNewRoom, pCoords, 0, 1, 0x1c09, 0x1c09, 0, 50, 1) >>> 0
      }
      if (foundRoom !== 0) {
        destX = m.u32(pCoords) | 0
        destY = m.u32((pCoords + 4) >>> 0) | 0
      } else {
        destX = wpPreset.x
        destY = wpPreset.y
      }
    }

    m.set(pAct, D2ActStrc.pRoom1, pNewRoom)
    this.defaultRoomPtr = pNewRoom
    this.registerRoomInSliceMap(pNewRoom, this.sliceWorld.roomByPtr)

    // 4. Reposition `pPlayer` and bind `entry.pClient` to `pNewRoom`
    m.setU8((entry.pClient + 0x1ac) >>> 0, destActIdx & 0xff)
    m.setU32((entry.pClient + 0x1b4) >>> 0, pNewRoom)
    m.set(pPlayer, D2UnitStrc.nAct, destActIdx & 0xff)
    m.set(pPlayer, D2UnitStrc.pAct, pAct)

    const nextMode = isDestTown ? PLRMODE_TOWN_NEUTRAL : PLRMODE_NEUTRAL
    m.set(pPlayer, D2UnitStrc.dwAnimMode, nextMode)
    const pPath = m.get(pPlayer, D2UnitStrc.pPath) >>> 0
    if (pPath !== 0) {
      m.set(pPath, D2DynamicPathStrc.wOffsetX, 0x8000)
      m.set(pPath, D2DynamicPathStrc.wPosX, destX & 0xffff)
      m.set(pPath, D2DynamicPathStrc.wOffsetY, 0x8000)
      m.set(pPath, D2DynamicPathStrc.wPosY, destY & 0xffff)
      m.set(pPath, D2DynamicPathStrc.wTargetX, destX & 0xffff)
      m.set(pPath, D2DynamicPathStrc.wTargetY, destY & 0xffff)
      m.set(pPath, D2DynamicPathStrc.pTargetUnit, 0)
      m.set(pPath, D2DynamicPathStrc.nDist, 0)
      m.set(pPath, D2DynamicPathStrc.nStepNum, 0)
      m.set(pPath, D2DynamicPathStrc.nDistance, 0)
      m.set(pPath, D2DynamicPathStrc.pRoom, pNewRoom)
    }
    const pu = this.sliceWorld.pathUnitByPtr.get(pPlayer)
    if (pu !== undefined) {
      pu.dwAnimMode = nextMode
    }
    UNITROOM_AddUnitToRoom113c(m, pPlayer, pNewRoom)
    DUNGEON_AddClientToRoom113c(m, pNewRoom, entry.pClient)

    // 5. Stream S2C transition sequence (`0x03` + `0x53` on Act change, else `0x53`; `0x07`; `0x15`)
    if (destActIdx !== prevActIdx) {
      CLIENT_SendLoadActAndEnvStatePackets_6FCBD610_113c(m, entry.pClient, this.pGame)
    } else {
      const pkt53 = new Uint8Array(10)
      pkt53[0] = 0x53
      this.queueBytesToClientBuffer(m, entry.pClient, pkt53)
    }

    this.activeRevealedRooms = this.collectActiveRevealedRooms(pNewRoom)
    for (let i = 0; i < this.activeRevealedRooms.length; i++) {
      const rm = this.activeRevealedRooms[i]!
      NET_SendPacket07_RoomTileCoords_6FCABF50_113c(
        m,
        rm.tileX & 0xffff,
        rm.tileY & 0xffff,
        entry.pClient,
        rm.areaId & 0xff,
      )
      flushIfNearCapacity()
    }

    NET_SendReassignUnitPacket15_113c(m, pPlayer, entry.pClient, 1)
    flushIfNearCapacity()

    // 6. Populate destination area preset NPCs/monsters (`0xAC`) and objects/waypoint (`0x51`)
    if (bootstrap !== null) {
      for (let i = 0; i < bootstrap.monsters.length; i++) {
        const mon = bootstrap.monsters[i]!
        if (DATATBLS_CheckMonStats2FlagInline113c(this.m, mon.classId, 13) !== 0) continue
        this.createKernelMonsterInRoom({
          classId: mon.classId,
          x: mon.x,
          y: mon.y,
          animMode: 1,
        })
      }
      const isDestWpUnlocked = this.isAreaWaypointUnlocked(entry.clientId, destAreaId)
      for (let i = 0; i < bootstrap.objects.length; i++) {
        const obj = bootstrap.objects[i]!
        if (SERVER_ONLY_NPC_SPAWNER_OBJECT_IDS_113C.has(obj.classId)) continue
        const isWp = obj.isWaypoint === true || isWaypointObjectClassIdInMem113c(m, obj.classId)
        const mode = isWp
          ? isDestWpUnlocked
            ? 2
            : 0
          : obj.mode !== undefined
            ? obj.mode
            : 0
        this.spawnObjectInRoom({
          classId: obj.classId,
          x: obj.x,
          y: obj.y,
          mode,
        })
      }
    }

    // 7. Broadcast kernel `0x9C` for any existing ground `UNIT_ITEM` units in destination area rooms
    const sentDestGroundItemPtrs = new Set<number>()
    let pDestWalk = m.get(pNewRoom, D2ActiveRoomStrc.pUnitFirst) >>> 0
    let destGuard = 0
    while (pDestWalk !== 0 && destGuard++ < 2048) {
      if (m.get(pDestWalk, D2UnitStrc.dwUnitType) === UNIT_ITEM_113C) {
        const itemMode = m.get(pDestWalk, D2UnitStrc.dwAnimMode) >>> 0
        if (itemMode === 3 || itemMode === 5) {
          S2C_SendPacket9C_ItemActionWorld113c(m, entry.pClient, pDestWalk, 0x00, 0, 0)
          sentDestGroundItemPtrs.add(pDestWalk)
          flushIfNearCapacity()
        }
      }
      pDestWalk = m.get(pDestWalk, D2UnitStrc.pRoomUnitNext) >>> 0
    }
    const destItemHashBase = (this.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_ITEM_113C]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pHashItem = m.u32((destItemHashBase + (b << 2)) >>> 0) >>> 0
      let hashGuard = 0
      while (pHashItem !== 0 && hashGuard++ < 256) {
        if (!sentDestGroundItemPtrs.has(pHashItem)) {
          const itemMode = m.get(pHashItem, D2UnitStrc.dwAnimMode) >>> 0
          if (itemMode === 3 || itemMode === 5) {
            const pItemRoom = UNITS_GetRoom113c(m, pHashItem) >>> 0
            if (pItemRoom !== 0 && m.u32((pItemRoom + 0x10) >>> 0) !== 0) {
              const itemAreaId = DUNGEON_GetLevelIdFromRoom113c(m, pItemRoom) | 0
              if (itemAreaId === destAreaId) {
                S2C_SendPacket9C_ItemActionWorld113c(m, entry.pClient, pHashItem, 0x00, 0, 0)
                sentDestGroundItemPtrs.add(pHashItem)
                flushIfNearCapacity()
              }
            }
          }
        }
        pHashItem = m.get(pHashItem, D2UnitStrc.pGameHashNext) >>> 0
      }
    }

    if (this.onAreaChange !== undefined) {
      this.onAreaChange(destAreaId, destActIdx)
    }
    return true
  }

  // ============================================================================
  // Kernel Sync, Grid Lookup, Skill Validation & Phase 2E Portal Helpers
  // ============================================================================

  private syncClientSaveHeaderShadow113c(
    entry: InternalClientEntry113c,
    statId?: number,
  ): void {
    if (this.adoptedSnapshot || entry.pClient === 0 || entry.pPlayer === 0) return
    const m = this.m
    const pSync = (entry.pClient + 0x48c) >>> 0
    const pPlayer = entry.pPlayer >>> 0
    if (statId === undefined) {
      const hp = (STATLIST_GetUnitStat113c(m, pPlayer, STAT_HITPOINTS, 0) >> 8) & 0xffff
      const mana = (STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0) >> 8) & 0xffff
      const stam = (STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0) >> 8) & 0xffff
      const posX = UNITS_GetX113c(m, pPlayer) & 0xffff
      const posY = UNITS_GetY113c(m, pPlayer) & 0xffff
      const gold = STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0
      const exp = STATLIST_GetUnitStat113c(m, pPlayer, STAT_EXPERIENCE, 0) >>> 0
      m.setU32(pSync, 0)
      m.setU16((pSync + 0x04) >>> 0, hp)
      m.setU16((pSync + 0x06) >>> 0, mana)
      m.setU16((pSync + 0x08) >>> 0, stam)
      m.setU8((pSync + 0x0a) >>> 0, 0)
      m.setU8((pSync + 0x0b) >>> 0, 0)
      m.setU16((pSync + 0x0c) >>> 0, posX)
      m.setU16((pSync + 0x0e) >>> 0, posY)
      m.setU16((pSync + 0x10) >>> 0, 0)
      m.setU16((pSync + 0x12) >>> 0, 0)
      m.setU32((pSync + 0x14) >>> 0, gold)
      m.setU32((pSync + 0x18) >>> 0, exp)
      return
    }
    if (statId === STAT_HITPOINTS) {
      m.setU16(
        (pSync + 0x04) >>> 0,
        (STATLIST_GetUnitStat113c(m, pPlayer, STAT_HITPOINTS, 0) >> 8) & 0xffff,
      )
    } else if (statId === STAT_MANA) {
      m.setU16(
        (pSync + 0x06) >>> 0,
        (STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0) >> 8) & 0xffff,
      )
    } else if (statId === STAT_STAMINA) {
      m.setU16(
        (pSync + 0x08) >>> 0,
        (STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0) >> 8) & 0xffff,
      )
    } else if (statId === STAT_GOLD) {
      m.setU32((pSync + 0x14) >>> 0, STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0)
    } else if (statId === STAT_EXPERIENCE) {
      m.setU32(
        (pSync + 0x18) >>> 0,
        STATLIST_GetUnitStat113c(m, pPlayer, STAT_EXPERIENCE, 0) >>> 0,
      )
    }
  }

  private getItemGridSize(item: {
    readonly code: string
    readonly invWidth?: number | undefined
    readonly invHeight?: number | undefined
  }): { readonly width: number; readonly height: number } {
    const { pRec } = this.getKernelItemsTxtPtrByCode(item.code)
    const width = Math.max(1, this.m.get(pRec, D2ItemsTxt.nInvWidth))
    const height = Math.max(1, this.m.get(pRec, D2ItemsTxt.nInvHeight))
    return { width, height }
  }

  private findWalkableDropCoord(originX: number, originY: number): { readonly x: number; readonly y: number } {
    const pRoom = this.resolveRoomAtSubtile(originX | 0, originY | 0)
    if (pRoom === 0) {
      throw new Error('Missing active D2ActiveRoomStrc in findWalkableDropCoord')
    }
    const pCoords = this.pSmallScratch >>> 0
    this.m.setU32(pCoords, originX >>> 0)
    this.m.setU32((pCoords + 4) >>> 0, originY >>> 0)
    const foundRoom =
      COLLISION_FindFreePosition113c(this.m, pRoom, pCoords, 0, 1, 0x1c09, 0x1c09, 0, 8, 1) >>> 0
    if (foundRoom !== 0) {
      return {
        x: this.m.u32(pCoords) & 0xffff,
        y: this.m.u32((pCoords + 4) >>> 0) & 0xffff,
      }
    }
    return { x: originX & 0xffff, y: originY & 0xffff }
  }

  private requirePlayerSkillsTxtRecord(
    skillId: number,
    caller: string,
  ): { readonly pSkillsTxt: number; readonly isClassSkill: boolean } {
    const pSkillsTxt = SKILLS_GetRecordPtrFast113c(this.m, skillId) >>> 0
    if (pSkillsTxt === 0) {
      throw new Error(`Unknown 1.13c player skillId=${skillId} in ${caller}`)
    }
    const charClass = (this.m.u8((pSkillsTxt + 0x0c) >>> 0) << 24) >> 24
    if (charClass >= 0 && charClass <= 6) {
      return { pSkillsTxt, isClassSkill: true }
    }
    // Non-class basic player skills in `Skills.txt` (`Attack..Left Hand Swing`, scrolls/books).
    if ((skillId >= 0 && skillId <= 5) || (skillId >= 217 && skillId <= 220)) {
      return { pSkillsTxt, isClassSkill: false }
    }
    throw new Error(`Unknown 1.13c player skillId=${skillId} in ${caller}`)
  }

  private openTownPortalForPlayer(entry: InternalClientEntry113c): boolean {
    const m = this.m
    const pPlayer = entry.pPlayer >>> 0
    if (pPlayer === 0) return false
    const pPlrRoom = (UNITS_GetRoom113c(m, pPlayer) >>> 0) || this.defaultRoomPtr
    const inTown =
      TOWN_AREA_IDS_113C.has(this.areaId) ||
      DUNGEON_CheckRoomIsTown113c(m, pPlrRoom) !== 0
    if (inTown) {
      return false
    }
    const plrX = UNITS_GetX113c(m, pPlayer) & 0xffff
    const plrY = UNITS_GetY113c(m, pPlayer) & 0xffff
    const pos = this.findWalkableDropCoord(plrX + 2, plrY)
    const spawned = this.spawnObjectInRoom({
      classId: OBJECT_CLASS_PORTAL_113C,
      x: pos.x,
      y: pos.y,
      mode: 2,
    })
    const townAreaId = requireTownAreaForAct113c(this.actIdx)
    this.portalsByObjectId.set(spawned.unitId, { destAreaId: townAreaId })
    return true
  }

  private executePortalInteract(entry: InternalClientEntry113c, portalObjId: number): void {
    const rec = this.portalsByObjectId.get(portalObjId)
    if (rec === undefined) return
    this.stopPlayerMovementInPlace(entry)
    this.warpClientToArea(entry, rec.destAreaId)
  }

  private broadcastPlayerMove0F(pPlayer: number, animMode: number): void {
    for (const recipient of this.clients.values()) {
      if (recipient.closed || recipient.pClient === 0) continue
      if (this.m.u32((recipient.pClient + D2ClientStrcOffsets.dwClientState) >>> 0) !== 4) continue
      NET_SendUnitMovePacket0F113c(this.m, this.pGame, pPlayer, recipient.pClient, animMode)
    }
  }

  private flushAllClientQueuesToSink(): void {
    for (const entry of this.clients.values()) {
      if (entry.closed || entry.pClient === 0) continue
      this.flushClientQueueToSink(entry)
    }
  }

  private getQueuedByteCount(pClient: number): number {
    if (pClient === 0) return 0
    let total = 0
    let walk = this.m.u32((pClient + 0x1b8) >>> 0) >>> 0
    let guard = 0
    while (walk !== 0 && guard++ < 64) {
      total += this.m.u32(walk) >>> 0
      walk = this.m.u32((walk + 0x204) >>> 0) >>> 0
    }
    return total
  }

  /**
   * Drains `pClient->pPacketDataHead` (`+0x1B8`, `0x208`-byte `D2PacketDataStrc` nodes per `0x6FC4D500`)
   * into discrete validated S2C packets, records each uncompressed packet, and dispatches
   * `<= 0x200`-byte `D2PacketDataStrc` batches through `D2NetPacketSink113c` via `IAT 0x6FD18B64`.
   */
  private flushClientQueueToSink(entry: InternalClientEntry113c): void {
    const m = this.m
    const pHeadQueue = m.u32((entry.pClient + 0x1b8) >>> 0) >>> 0
    if (pHeadQueue === 0) return

    let totalQueued = 0
    let walk = pHeadQueue
    let guard = 0
    while (walk !== 0 && guard++ < 256) {
      const used = m.u32(walk) >>> 0
      totalQueued += used <= 0x200 ? used : 0x200
      walk = m.u32((walk + 0x204) >>> 0) >>> 0
    }
    if (totalQueued === 0) {
      m.setU32((entry.pClient + 0x1b8) >>> 0, 0)
      m.setU32((entry.pClient + 0x1bc) >>> 0, 0)
      return
    }

    const joined = new Uint8Array(totalQueued)
    let writeCursor = 0
    walk = pHeadQueue
    m.setU32((entry.pClient + 0x1b8) >>> 0, 0)
    m.setU32((entry.pClient + 0x1bc) >>> 0, 0)
    guard = 0
    while (walk !== 0 && guard++ < 256) {
      const rawUsed = m.u32(walk) >>> 0
      const used = rawUsed <= 0x200 ? rawUsed : 0x200
      for (let i = 0; i < used; i++) {
        joined[writeCursor++] = m.u8((walk + 0x04 + i) >>> 0)
      }
      const nextNode = m.u32((walk + 0x204) >>> 0) >>> 0
      m.setU32(walk, 0)
      m.setU32((walk + 0x204) >>> 0, m.u32((entry.pClient + 0x1c0) >>> 0) >>> 0)
      m.setU32((entry.pClient + 0x1c0) >>> 0, walk)
      walk = nextNode
    }

    const discretePackets: Uint8Array[] = []
    let offset = 0
    while (offset < joined.byteLength) {
      let pktSize = resolveS2cPacketSize(joined, offset)
      // D2Game.dll@0x6FCAB010 queues 0x22-byte zero-padded S2C 0x3E packets with valid byte count at +1
      // (matches drainClientS2CPackets113c in src/d2kern-113c/net/packet-sink.ts).
      if (
        pktSize !== null &&
        joined[offset] === 0x3e &&
        pktSize > 0 &&
        pktSize < 0x22 &&
        offset + 0x22 <= joined.byteLength
      ) {
        let trailingZero = true
        for (let z = pktSize; z < 0x22; z++) {
          if (joined[offset + z] !== 0) {
            trailingZero = false
            break
          }
        }
        if (trailingZero) {
          pktSize = 0x22
        }
      }
      if (pktSize === null || pktSize <= 0 || offset + pktSize > joined.byteLength) {
        discretePackets.push(joined.slice(offset))
        break
      }
      discretePackets.push(joined.slice(offset, offset + pktSize))
      offset += pktSize
    }

    const curFrame = this.frame
    for (let i = 0; i < discretePackets.length; i++) {
      const pktBytes = discretePackets[i]!
      const rec: UncompressedS2CPacketRecord113c = {
        queue: 1,
        clientId: entry.clientId,
        opcode: pktBytes[0]!,
        frame: curFrame,
        bytes: pktBytes,
      }
      this.uncompressedOutbox.push(rec)
      for (const cb of this.uncompressedListeners) {
        cb(rec)
      }
    }

    // Batch discrete packets into `<= 0x200` (`512B`) `D2PacketDataStrc` blocks (`0x6FC4D500` -> `D2Net.#10002`)
    let batchStart = 0
    while (batchStart < discretePackets.length) {
      let batchLen = 0
      let batchEnd = batchStart
      while (batchEnd < discretePackets.length) {
        const nextLen = discretePackets[batchEnd]!.byteLength
        if (batchLen > 0 && batchLen + nextLen > D2PACKET_DATA_MAX_BATCH_113C) {
          break
        }
        batchLen += nextLen
        batchEnd++
      }
      let dstOff = 0
      for (let k = batchStart; k < batchEnd; k++) {
        const part = discretePackets[k]!
        for (let b = 0; b < part.byteLength; b++) {
          m.setU8((this.pSendScratch + dstOff + b) >>> 0, part[b]!)
        }
        dstOff += part.byteLength
      }
      this.packetSink.dispatchIat(D2GAME_NET_IAT_VA_113C.sendPacket_10002, m, [
        1,
        entry.clientId,
        this.pSendScratch,
        dstOff,
      ])
      batchStart = batchEnd
    }
  }

  private drainSinkToConsumers(): void {
    const drained: CapturedS2CPacket113c[] = this.packetSink.drain()
    if (drained.length === 0) return
    const curFrame = this.frame

    for (let i = 0; i < drained.length; i++) {
      const pkt = drained[i]!
      const entry = this.clients.get(pkt.clientId)

      // Direct Queue `0` / immediate `sendPacket_10002` packets (e.g. `[0xAF, 0x01]`, `0x06 GameLogoutSuccess`)
      // that bypassed `pClient->pPacketQueue` are also recorded on the uncompressed stream.
      if (pkt.queue === 0 || (pkt.bytes.byteLength === 1 && pkt.opcode === 0x06)) {
        const uncomp: UncompressedS2CPacketRecord113c = {
          queue: pkt.queue,
          clientId: pkt.clientId,
          opcode: pkt.opcode,
          frame: curFrame,
          bytes: pkt.bytes.slice(),
        }
        this.uncompressedOutbox.push(uncomp)
        for (const cb of this.uncompressedListeners) {
          cb(uncomp)
        }
      }

      const wireBytes = pkt.wireBytes !== undefined ? pkt.wireBytes : pkt.bytes
      const wireRec: WireS2CPacketRecord113c = {
        queue: pkt.queue,
        clientId: pkt.clientId,
        firstOpcode: pkt.opcode,
        frame: curFrame,
        uncompressedBytes: pkt.bytes,
        wireBytes,
      }
      this.wireOutbox.push(wireRec)
      for (const cb of this.wireListeners) {
        cb(wireRec)
      }

      if (entry !== undefined && !entry.closed && entry.stream !== null) {
        if (entry.wireFormat === 'compressed') {
          entry.stream.write(wireBytes)
        } else if (!(pkt.queue === 0 && pkt.opcode === 0xaf)) {
          entry.stream.write(pkt.bytes)
        }
      }
    }
  }
}

export { validateC2sPacket }
