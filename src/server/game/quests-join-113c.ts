/**
 * Diablo II v1.13c `D2Game.dll` quest-control join path:
 * - `QUESTS_MarkQuestInactive` (`0x6FC54440`, `eax = pGame`, `ecx = nQuestId`).
 * - `QUESTS_OnClientJoinGame` (`0x6FC55090`, stdcall `(pGame, pPlayer, bSkipRestore)`, `ret 0xC`).
 * - Static `.data` quest descriptor tables `0x6FD2DBE8..0x6FD2DF8F` consumed by
 *   `QUESTS_AllocAndInitGameQuests` (`0x6FC548A0`) and `0x6FC55090`.
 *
 * Ground truth: `kb/quests/d2game-quests-client-join-113c.md`.
 */

import { UNITS_GetPlayerData113c } from '../common/composit.ts'
import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import { D2CommonAssertError } from '../common/inline-helpers.ts'
import { DRLGWARP_TestRoomTileBit113c } from '../common/items.ts'
import { QUESTRECORD_SetQuestState113c } from '../common/quest-record.ts'
import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { NET_QueuePacketToClientBuffer113c } from './boot-init-gap-a-113c.ts'
import { QUESTS_SendPlayerQuestLogPacket28_113c } from './k2-items-tc-w1-113c.ts'
import { QUESTS_GetQuestData_6FC53F30_113c } from './k2-laneJ-0x6fc4-w1-113c.ts'
import { QUESTS_SendGameQuestStatePacket29_6FC55030_113c } from './k2-laneK-0x6fc5-w1-113c.ts'
import {
  ACT5Q2_Callback14_PlayerJoined_6FC781A0_113c,
  ACT5Q2_Callback15_ClearState04_6FC78240_113c,
  ACT5Q5_Callback15_SetState0AIfCompleted_6FC76EB0_113c,
  ACT5Q6_Callback14_PlayerJoined_6FC77540_113c,
} from './k2-laneM-0x6fc7-w1-113c.ts'
import { ACT3Q7_Callback14_PlayerJoined113c } from './k2-sunit-spawn-w1-113c.ts'
import {
  ACT1Q4_Callback14_CountPlayerInifussScrolls_6FC818D0_113c,
  ACT1Q5_Callback14_PlayerJoinedWithMalus_6FC81C00_113c,
} from './k2-w2b2-113c.ts'
import {
  ACT4Q2_Callback14_PlayerJoined_6FCD8CC0_113c,
  ACT4Q3_Callback14_ClearState09IfAct5Incomplete_6FCD8FE0_113c,
} from './k2-w2b6-113c.ts'
import {
  ACT2Q5_Callback13_UpdateStartedState_6FCE2DC0_113c,
  ACT2Q6_ClearQuest10State9ForPlayer_6FCE29C0_113c,
} from './k2-w2b7-113c.ts'
import { ACT3Q2_OnPlayerEnteredCheckGidbinn_6FD041A0_113c } from './k2-w2b8-113c.ts'
import {
  ACT5Q3_Callback03_OnItemPickedUp_6FC77DD0_113c,
  ACT5Q3_Callback11_OnPlayerConnect_6FC77E80_113c,
  ACT5Q4_Callback11_OnPlayerConnect_6FC79450_113c,
  ACT5Q6_Callback11_OnPlayerConnect_6FC78930_113c,
} from './k2-w3b5-113c.ts'
import {
  ACT1Q1_Callback13_RefreshQuestState_6FC820E0_113c,
  ACT1Q2_Callback13_RefreshQuestState_6FC81E30_113c,
  ACT1Q3_Callback13_RefreshQuestState_6FC80E00_113c,
  ACT1Q4_Callback13_RefreshQuestState_6FC81540_113c,
  ACT1Q5_Callback13_RefreshQuestState_6FC81A80_113c,
  ACT1Q6_Callback13_RefreshQuestState_6FC808B0_113c,
} from './k2-w3b6-113c.ts'
import {
  ACT4Q1_SyncQuestDataFromPlayerFlags_6FCD9320_113c,
  ACT4Q2_SyncQuestDataFromPlayerInventoryAndFlags_6FCD9830_113c,
  ACT4Q3_SyncQuestDataFromPlayerFlags_6FCD8F20_113c,
} from './k2-w4b8-113c.ts'
import {
  ACT2Q2_Callback11_SyncPlayerStaffItems_6FCE3A80_113c,
  ACT2Q2_Callback14_CountStaffItems_6FCE39B0_113c,
  ACT2Q4_Callback11_SyncPlayerQuestState_6FCE3320_113c,
  ACT2Q6_Callback11_SyncPlayerQuestState_6FCE2900_113c,
} from './k2-w5b4-113c.ts'
import {
  ACT2Q0_Callback_PlayerEnterSyncWarrivIntroState_6FCE44E0_113c,
  ACT2Q1_Callback_PlayerEnterSyncRadamentQuestState_6FCE41D0_113c,
} from './k2-w5b5-113c.ts'
import {
  ACT3Q0_SyncHratliIntroQuestFromPlayer_6FD05450_113c,
  ACT3Q1_SyncGoldenBirdQuestStateFromPlayer_6FD03B40_113c,
  ACT3Q4_SyncLamEsensTomeQuestFromPlayer_6FD050C0_113c,
  ACT3Q5_SyncTravincalQuestStateFromPlayer_6FD03850_113c,
  ACT3Q7_SyncGameQuest20FromPlayer_6FD03050_113c,
  ACT3Q7_SyncMephistoQuestStateFromPlayer_6FD03120_113c,
} from './k2-w5b8-113c.ts'
import {
  ACT3Q1_OnPlayerCheckGoldenBirdItems_6FD06A60_113c,
  ACT3Q2_InitPlayerGidbinnQuestState_6FD06000_113c,
  ACT3Q4_OnPlayerCheckLamEsensTome_6FD06F60_113c,
} from './k2-w6b6-113c.ts'
import { ACT5Q4_OnPlayerEnteredOrInitState_6FC7AE20_113c } from './k2-w8b1-113c.ts'
import { ACT2Q3_Callback13_PlayerEnterSyncState_6FCE72C0_113c } from './k2-w9b2-113c.ts'
import { dispatchQuestSeqFilterF0_113c } from './k2-w14b1-113c.ts'

/** `ds:0x6FD2DBE8` (`u8 bRestoreCompletedQuests`) .. `0x6FD2DF8F` (end of intro table). */
export const D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C = 0x6fd2dbe8
const D2GAME_QUEST_DESC_TABLE_VA_113C = 0x6fd2dbf0
const D2GAME_QUEST_DESC_COUNT_VA_113C = 0x6fd2df68
const D2GAME_QUEST_DESC_STRIDE_113C = 0x18
const D2GAME_TEXT_BEGIN_VA_113C = 0x6fc21000
const D2GAME_TEXT_END_VA_113C = 0x6fd179b4
const QUESTS_CPP_113C = 'Quests.cpp'

/**
 * Initialized `D2Game.dll` `.data` dwords `0x6FD2DBE8..0x6FD2DF8F` (file offset `0x10DBE8`,
 * `.data` VMA `0x6FD1F000` = file offset `0xFF000`): `bRestoreCompletedQuests`, pad, 37 × `0x18`
 * quest descriptors (`pfnInit, bAct, ?, bSkipRestore, dwQuestId, nQuestStateId`), `nQuests = 37`,
 * 4 × 8 intro descriptors (`pfnInit, bAct`) and `nIntroQuests = 4`.
 */
const D2GAME_QUEST_DESCRIPTOR_DATA_113C: readonly number[] = [
  0x00000001, 0x00000000, 0x6fc82d90, 0x00000000, 0x00000064, 0x00000001,
  0x00000000, 0x00000000, 0x6fc85990, 0x00000000, 0x00000064, 0x00000000,
  0x00000001, 0x00000001, 0x6fc89130, 0x00000000, 0x00000064, 0x00000000,
  0x00000002, 0x00000002, 0x6fc87210, 0x00000000, 0x00000064, 0x00000000,
  0x00000003, 0x00000003, 0x6fc887d0, 0x00000000, 0x00000064, 0x00000000,
  0x00000004, 0x00000004, 0x6fc89200, 0x00000000, 0x00000064, 0x00000000,
  0x00000005, 0x00000005, 0x6fc88060, 0x00000000, 0x00000064, 0x00000000,
  0x00000006, 0x00000006, 0x6fc82fa0, 0x00000000, 0x00000064, 0x00000000,
  0x0000001e, 0x00000029, 0x6fce5690, 0x00000001, 0x00000064, 0x00000001,
  0x00000007, 0x00000008, 0x6fce7b40, 0x00000001, 0x00000064, 0x00000000,
  0x00000008, 0x00000009, 0x6fce7ed0, 0x00000001, 0x00000064, 0x00000001,
  0x00000009, 0x0000000a, 0x6fce7480, 0x00000001, 0x00000064, 0x00000000,
  0x0000000a, 0x0000000b, 0x6fce9400, 0x00000001, 0x00000064, 0x00000000,
  0x0000000b, 0x0000000c, 0x6fce7080, 0x00000001, 0x00000064, 0x00000000,
  0x0000000c, 0x0000000d, 0x6fce9f60, 0x00000001, 0x00000064, 0x00000000,
  0x0000000d, 0x0000000e, 0x6fce5790, 0x00000001, 0x00000064, 0x00000001,
  0x0000001a, 0x0000001e, 0x6fce4880, 0x00000001, 0x00000064, 0x00000001,
  0x0000001b, 0x0000001f, 0x6fd06660, 0x00000002, 0x00000064, 0x00000001,
  0x0000000e, 0x00000010, 0x6fd093c0, 0x00000002, 0x00000064, 0x00000000,
  0x0000000f, 0x00000011, 0x6fd07ce0, 0x00000002, 0x00000064, 0x00000000,
  0x00000010, 0x00000012, 0x6fd09dc0, 0x00000002, 0x00000064, 0x00000000,
  0x00000011, 0x00000013, 0x6fd092d0, 0x00000002, 0x00000064, 0x00000000,
  0x00000012, 0x00000014, 0x6fd09200, 0x00000002, 0x00000064, 0x00000000,
  0x00000013, 0x00000015, 0x6fd0a080, 0x00000002, 0x00000064, 0x00000000,
  0x00000014, 0x00000016, 0x6fd05920, 0x00000002, 0x00000064, 0x00000000,
  0x0000001c, 0x00000020, 0x6fcd9d80, 0x00000003, 0x00000064, 0x00000001,
  0x00000015, 0x00000018, 0x6fcdae40, 0x00000003, 0x00000000, 0x00000000,
  0x00000016, 0x00000019, 0x6fcdc5f0, 0x00000003, 0x00000000, 0x00000000,
  0x00000017, 0x0000001a, 0x6fcdad40, 0x00000003, 0x00000000, 0x00000000,
  0x00000018, 0x0000001b, 0x6fc82fa0, 0x00000000, 0x00000064, 0x00000001,
  0x00000019, 0x0000001d, 0x6fcd97d0, 0x00000003, 0x00000064, 0x00000001,
  0x0000001d, 0x00000021, 0x6fc7bea0, 0x00000004, 0x00000000, 0x00000000,
  0x0000001f, 0x00000023, 0x6fc7cc70, 0x00000004, 0x00000000, 0x00000000,
  0x00000020, 0x00000024, 0x6fc7fc20, 0x00000004, 0x00000000, 0x00000000,
  0x00000021, 0x00000025, 0x6fc7d5c0, 0x00000004, 0x00000000, 0x00000000,
  0x00000022, 0x00000026, 0x6fc7fb50, 0x00000004, 0x00000000, 0x00000000,
  0x00000023, 0x00000027, 0x6fc80080, 0x00000004, 0x00000000, 0x00000000,
  0x00000024, 0x00000028, 0x00000025, 0x6fc83cc0, 0x00000000, 0x6fce5730,
  0x00000001, 0x6fd06700, 0x00000002, 0x6fc7a7c0, 0x00000004, 0x00000004,
]

/**
 * Initialized `D2Game.dll` `.data` dwords `0x6FD2DF90..0x6FD2E00B` (Act 1/2/3/5 town NPC intro ID
 * arrays consumed by `QUESTS_SendNpcIntroPacket91_6FC55B60_113c` -> `QUESTS_PackNpcIntroFlags_6FC54C70_113c`).
 */
const D2GAME_ACT_NPC_INTRO_IDS_VA_113C = 0x6fd2df90
const D2GAME_ACT_NPC_INTRO_IDS_DATA_113C: readonly number[] = [
  // Act 1 (6): Akara, Charsi, Kashya, Gheed, Warriv, Cain
  0x00000094, 0x0000009a, 0x00000096, 0x00000093, 0x0000009b, 0x00000109,
  // Act 2 (11): Warriv, Atma, Drognan, Fara, Lysander, Geglash, Meshif, Jerhyn, Greiz, Elzix, Cain
  0x000000af, 0x000000b0, 0x000000b1, 0x000000b2, 0x000000ca, 0x000000c8,
  0x000000d2, 0x000000c9, 0x000000c6, 0x000000c7, 0x000000f4,
  // Act 3 (7): Cain, Asheara, Hratli, Alkor, Ormus, Meshif, Natalya
  0x000000f5, 0x000000fc, 0x000000fd, 0x000000fe, 0x000000ff, 0x00000108, 0x00000129,
  // Act 5 (7): Cain, Tyrael, Larzuk, Anya, Malah, Qual-Kehk, Nihlathak
  0x00000208, 0x00000209, 0x000001ff, 0x00000200, 0x00000201, 0x00000202, 0x00000203,
]

/**
 * Loads the static `.data` quest descriptor tables (`0x6FD2DBE8..0x6FD2DF8F`) and Act NPC intro ID
 * arrays (`0x6FD2DF90..0x6FD2E00B`) into `m` unless already present (e.g. a real-DLL snapshot).
 */
export function hydrateD2GameQuestDescriptorData113c(m: Memory113c): void {
  if (
    !hasLoadedU32_113c(m, D2GAME_QUEST_DESC_COUNT_VA_113C) ||
    (m.u32(D2GAME_QUEST_DESC_COUNT_VA_113C) | 0) === 0
  ) {
    for (let i = 0; i < D2GAME_QUEST_DESCRIPTOR_DATA_113C.length; i++) {
      m.setU32(
        (D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C + i * 4) >>> 0,
        D2GAME_QUEST_DESCRIPTOR_DATA_113C[i]! >>> 0,
      )
    }
  }
  const lastIntroVa = (D2GAME_ACT_NPC_INTRO_IDS_VA_113C + (D2GAME_ACT_NPC_INTRO_IDS_DATA_113C.length - 1) * 4) >>> 0
  if (
    !hasLoadedU32_113c(m, D2GAME_ACT_NPC_INTRO_IDS_VA_113C) ||
    (m.u32(D2GAME_ACT_NPC_INTRO_IDS_VA_113C) >>> 0) === 0 ||
    !hasLoadedU32_113c(m, lastIntroVa) ||
    (m.u32(lastIntroVa) >>> 0) === 0
  ) {
    for (let i = 0; i < D2GAME_ACT_NPC_INTRO_IDS_DATA_113C.length; i++) {
      const addr = (D2GAME_ACT_NPC_INTRO_IDS_VA_113C + i * 4) >>> 0
      if (!hasLoadedU32_113c(m, addr) || (m.u32(addr) >>> 0) === 0) {
        m.setU32(addr, D2GAME_ACT_NPC_INTRO_IDS_DATA_113C[i]! >>> 0)
      }
    }
  }
}

/** Reentrant scratch stack for the `0x6FC55090` locals (`[esp+0x10..0x37]`). */
let questsJoinStackPtr = 0x7e150000

function allocQuestsJoinStack113c(m: Memory113c, size: number): number {
  const p = questsJoinStackPtr >>> 0
  questsJoinStackPtr = (p + ((size + 15) & ~15)) >>> 0
  m.fill(p, size, 0)
  return p
}

/** `Fog` IAT `ds:0x6FD18D14` (`IsBadCodePtr`): a callback is bad unless it lies in `D2Game.dll` `.text`. */
function isBadD2GameCodePtr113c(pfn: number): boolean {
  const va = pfn >>> 0
  return va < D2GAME_TEXT_BEGIN_VA_113C || va >= D2GAME_TEXT_END_VA_113C
}

/**
 * `call [pQuest + 0xD4 | 0xD8]` (`ecx = pQuest`, `edx = &args`) dispatch for the node callbacks the
 * join path installs (cb `0x0D` / `0x0E`). Unported targets throw explicitly.
 */
function dispatchQuestJoinNodeCallback113c(
  m: Memory113c,
  pfn: number,
  pQuest: number,
  pArgs: number,
): void {
  const sm = m as SparseMemory113c
  switch (pfn >>> 0) {
    // +0xD4 (cb 0x0D)
    case 0x6fc820e0: ACT1Q1_Callback13_RefreshQuestState_6FC820E0_113c(m, pQuest, pArgs); return
    case 0x6fc81e30: ACT1Q2_Callback13_RefreshQuestState_6FC81E30_113c(m, pQuest, pArgs); return
    case 0x6fc80e00: ACT1Q3_Callback13_RefreshQuestState_6FC80E00_113c(m, pQuest, pArgs); return
    case 0x6fc81540: ACT1Q4_Callback13_RefreshQuestState_6FC81540_113c(m, pQuest, pArgs); return
    case 0x6fc81a80: ACT1Q5_Callback13_RefreshQuestState_6FC81A80_113c(m, pQuest, pArgs); return
    case 0x6fc808b0: ACT1Q6_Callback13_RefreshQuestState_6FC808B0_113c(m, pQuest, pArgs); return
    case 0x6fce44e0: ACT2Q0_Callback_PlayerEnterSyncWarrivIntroState_6FCE44E0_113c(m, pQuest, pArgs); return
    case 0x6fce41d0: ACT2Q1_Callback_PlayerEnterSyncRadamentQuestState_6FCE41D0_113c(m, pQuest, pArgs); return
    case 0x6fce3a80: ACT2Q2_Callback11_SyncPlayerStaffItems_6FCE3A80_113c(m, pQuest, pArgs); return
    case 0x6fce72c0: ACT2Q3_Callback13_PlayerEnterSyncState_6FCE72C0_113c(sm, pQuest, pArgs); return
    case 0x6fce3320: ACT2Q4_Callback11_SyncPlayerQuestState_6FCE3320_113c(m, pQuest, pArgs); return
    case 0x6fce2dc0: ACT2Q5_Callback13_UpdateStartedState_6FCE2DC0_113c(m, pQuest, pArgs); return
    case 0x6fce2900: ACT2Q6_Callback11_SyncPlayerQuestState_6FCE2900_113c(m, pQuest, pArgs); return
    case 0x6fd05450: ACT3Q0_SyncHratliIntroQuestFromPlayer_6FD05450_113c(m, pQuest, pArgs); return
    case 0x6fd03b40: ACT3Q1_SyncGoldenBirdQuestStateFromPlayer_6FD03B40_113c(m, pQuest, pArgs); return
    case 0x6fd06000: ACT3Q2_InitPlayerGidbinnQuestState_6FD06000_113c(m, pQuest, pArgs); return
    case 0x6fd050c0: ACT3Q4_SyncLamEsensTomeQuestFromPlayer_6FD050C0_113c(m, pQuest, pArgs); return
    case 0x6fd03850: ACT3Q5_SyncTravincalQuestStateFromPlayer_6FD03850_113c(m, pQuest, pArgs); return
    case 0x6fd03120: ACT3Q7_SyncMephistoQuestStateFromPlayer_6FD03120_113c(m, pQuest, pArgs); return
    case 0x6fd03050: ACT3Q7_SyncGameQuest20FromPlayer_6FD03050_113c(m, pQuest, pArgs); return
    case 0x6fd049e0: ACT3Q7_Callback14_PlayerJoined113c(m, pQuest, pArgs); return
    case 0x6fcd9320: ACT4Q1_SyncQuestDataFromPlayerFlags_6FCD9320_113c(m, pQuest, pArgs); return
    case 0x6fcd9830: ACT4Q2_SyncQuestDataFromPlayerInventoryAndFlags_6FCD9830_113c(m, pQuest, pArgs); return
    case 0x6fcd8f20: ACT4Q3_SyncQuestDataFromPlayerFlags_6FCD8F20_113c(m, pQuest, pArgs); return
    case 0x6fc781a0: ACT5Q2_Callback14_PlayerJoined_6FC781A0_113c(m, pQuest, pArgs); return
    case 0x6fc77e80: ACT5Q3_Callback11_OnPlayerConnect_6FC77E80_113c(m, pQuest, pArgs); return
    case 0x6fc79450: ACT5Q4_Callback11_OnPlayerConnect_6FC79450_113c(m, pQuest, pArgs); return
    case 0x6fc7ae20: ACT5Q4_OnPlayerEnteredOrInitState_6FC7AE20_113c(sm, pQuest, pArgs); return
    case 0x6fc77540: ACT5Q6_Callback14_PlayerJoined_6FC77540_113c(m, pQuest, pArgs); return
    case 0x6fc78930: ACT5Q6_Callback11_OnPlayerConnect_6FC78930_113c(m, pQuest, pArgs); return
    // +0xD8 (cb 0x0E)
    case 0x6fc818d0: ACT1Q4_Callback14_CountPlayerInifussScrolls_6FC818D0_113c(m, pQuest, pArgs); return
    case 0x6fc81c00: ACT1Q5_Callback14_PlayerJoinedWithMalus_6FC81C00_113c(m, pQuest, pArgs); return
    case 0x6fce39b0: ACT2Q2_Callback14_CountStaffItems_6FCE39B0_113c(m, pQuest, pArgs); return
    case 0x6fce29c0: ACT2Q6_ClearQuest10State9ForPlayer_6FCE29C0_113c(m, pQuest, pArgs); return
    case 0x6fd06a60: ACT3Q1_OnPlayerCheckGoldenBirdItems_6FD06A60_113c(m, pQuest, pArgs); return
    case 0x6fd041a0: ACT3Q2_OnPlayerEnteredCheckGidbinn_6FD041A0_113c(m, pQuest, pArgs); return
    case 0x6fd06f60: ACT3Q4_OnPlayerCheckLamEsensTome_6FD06F60_113c(m, pQuest, pArgs); return
    case 0x6fcd8cc0: ACT4Q2_Callback14_PlayerJoined_6FCD8CC0_113c(m, pQuest, pArgs); return
    case 0x6fcd8fe0: ACT4Q3_Callback14_ClearState09IfAct5Incomplete_6FCD8FE0_113c(m, pQuest, pArgs); return
    case 0x6fc78240: ACT5Q2_Callback15_ClearState04_6FC78240_113c(m, pQuest, pArgs); return
    case 0x6fc77dd0: ACT5Q3_Callback03_OnItemPickedUp_6FC77DD0_113c(m, pQuest, pArgs); return
    case 0x6fc76eb0: ACT5Q5_Callback15_SetState0AIfCompleted_6FC76EB0_113c(m, pQuest, pArgs); return
    default:
      throw new Error(
        `QUESTS_OnClientJoinGame_6FC55090_113c: unported quest node callback 0x${(pfn >>> 0).toString(16)}`,
      )
  }
}

/** `+0xF0` targets installed for quests `1, 8, 0x12, 0x16, 0x1F` (dispatched by `dispatchQuestSeqFilterF0_113c`). */
const QUEST_JOIN_F0_TARGETS_113C: ReadonlySet<number> = new Set([
  0x6fc806e0, 0x6fce24a0, 0x6fd02b70, 0x6fcd8a70, 0x6fc76d10,
])

function findQuestNodeById113c(m: Memory113c, pGame: number, nQuestId: number): number {
  const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
  if (pQuestCtrl === 0) return 0
  let pQuest = m.u32(pQuestCtrl) >>> 0
  while (pQuest !== 0) {
    if ((m.u32(pQuest) | 0) === nQuestId) return pQuest
    pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
  }
  return 0
}

/**
 * `D2Game:0x6FC54440` (`eax = pGame`, `ecx = nQuestId`): clears `pQuest->+0x09/+0x0A/+0x0B` of the
 * node returned by `QUESTS_GetQuestData` (`0x6FC53F30`), asserting `Quests.cpp` line `0x5F3` when absent.
 *
 * @va D2Game:0x6FC54440
 */
export function QUESTS_MarkQuestInactive_6FC54440_113c(m: Memory113c, pGame: number, nQuestId: number): void {
  const pQuest = QUESTS_GetQuestData_6FC53F30_113c(m, pGame, nQuestId) >>> 0
  if (pQuest === 0) {
    throw new D2CommonAssertError(QUESTS_CPP_113C, 0x5f3)
  }
  m.setU8((pQuest + 0x09) >>> 0, 0)
  m.setU8((pQuest + 0x0a) >>> 0, 0)
  m.setU8((pQuest + 0x0b) >>> 0, 0)
}

/**
 * `D2Game:0x6FC55090` (stdcall `(pGame, pPlayer, bSkipRestore)`, `ret 0xC`): client quest join.
 * First joiner (`pQuestControl->bInit == 0`): sets `bInit = 1`, optionally restores completed quests
 * from the player's difficulty quest flags, runs every node's `+0xD4` (cb `0x0D`) and the `+0xF0`
 * filters of quests `1, 8, 0x12, 0x16, 0x1F`. Later joiners run every node's `+0xD8` (cb `0x0E`).
 * Both then send S2C `0x5E` (38 B), `0x28` (`0x6FC54C00`), `0x29` (`0x6FC55030`) and, when quest 1 is
 * active with `+0x0C >= 4`, `[0x89, 0x00]`.
 *
 * @va D2Game:0x6FC55090
 */
export function QUESTS_OnClientJoinGame_6FC55090_113c(
  m: Memory113c,
  pGame: number,
  pPlayer: number,
  bSkipRestore: number,
): void {
  const game = pGame >>> 0
  const pQuestCtrl = m.u32((game + 0x10f4) >>> 0) >>> 0
  const savedSp = questsJoinStackPtr
  // [esp+0x10..0x37]: 5-dword callback args / per-act counters, reused as the 0x5E packet buffer.
  const pLocals = allocQuestsJoinStack113c(m, 0x28)
  try {
    if (m.u32((pQuestCtrl + 0x08) >>> 0) === 0) {
      // 0x6FC550AC..0x6FC550DA
      const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
      const nDiff = m.u8((game + 0x6d) >>> 0)
      const pPlayerQuestFlags = m.u32((pPlayerData + nDiff * 4 + 0x10) >>> 0) >>> 0
      m.setU32((pQuestCtrl + 0x08) >>> 0, 1)
      if ((bSkipRestore | 0) === 0) {
        // 0x6FC550E7..0x6FC55163: restore previously completed quests
        if (m.u8(D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C) !== 0) {
          const nQuests = m.u32(D2GAME_QUEST_DESC_COUNT_VA_113C) | 0
          for (let i = 0; i < nQuests; i++) {
            const pDesc = (D2GAME_QUEST_DESC_TABLE_VA_113C + i * D2GAME_QUEST_DESC_STRIDE_113C) >>> 0
            const bAct = m.u8((pDesc + 0x04) >>> 0)
            if (bAct >= 5) {
              throw new D2CommonAssertError(QUESTS_CPP_113C, 0x637)
            }
            if (m.u8((pDesc + 0x0c) >>> 0) !== 0) continue
            const nState = m.u32((pDesc + 0x14) >>> 0) | 0
            if (
              DRLGWARP_TestRoomTileBit113c(m, pPlayerQuestFlags, nState, 0) === 0 &&
              DRLGWARP_TestRoomTileBit113c(m, pPlayerQuestFlags, nState, 0x0f) === 0
            ) {
              continue
            }
            QUESTS_MarkQuestInactive_6FC54440_113c(m, game, m.u32((pDesc + 0x10) >>> 0) | 0)
            const pCount = (pLocals + bAct * 4) >>> 0
            m.setU32(pCount, (m.u32(pCount) + 1) >>> 0)
            QUESTRECORD_SetQuestState113c(m, m.u32((pQuestCtrl + 0x0c) >>> 0) >>> 0, nState, 0x0f)
          }
        }
        // 0x6FC55165..0x6FC551AD: every node's +0xD4 (cb 0x0D)
        let pQuest = m.u32(pQuestCtrl) >>> 0
        while (pQuest !== 0) {
          const pfn = m.u32((pQuest + 0xd4) >>> 0) >>> 0
          if (pfn !== 0) {
            if (isBadD2GameCodePtr113c(pfn)) {
              throw new D2CommonAssertError(QUESTS_CPP_113C, 0x640)
            }
            m.setU32(pLocals, game)
            m.setU32((pLocals + 0x0c) >>> 0, pPlayer >>> 0)
            m.setU32((pLocals + 0x04) >>> 0, 0x0d)
            dispatchQuestJoinNodeCallback113c(m, pfn, pQuest, pLocals)
          }
          pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
        }
      }
      // 0x6FC551AF..0x6FC55323: +0xF0 filters of quests 1, 8, 0x12, 0x16, 0x1F
      const f0Quests: ReadonlyArray<readonly [number, number]> = [
        [0x01, 0x64d],
        [0x08, 0x650],
        [0x12, 0x653],
        [0x16, 0x656],
        [0x1f, 0x65a],
      ]
      for (const [nQuestId, nLine] of f0Quests) {
        const pQuest = findQuestNodeById113c(m, game, nQuestId)
        if (pQuest === 0) {
          throw new Error(
            `QUESTS_OnClientJoinGame_6FC55090_113c: quest ${nQuestId} node missing (NULL +0xF0 read)`,
          )
        }
        const pfn = m.u32((pQuest + 0xf0) >>> 0) >>> 0
        if (isBadD2GameCodePtr113c(pfn)) {
          throw new D2CommonAssertError(QUESTS_CPP_113C, nLine)
        }
        if (!QUEST_JOIN_F0_TARGETS_113C.has(pfn)) {
          throw new Error(`QUESTS_OnClientJoinGame_6FC55090_113c: unported +0xF0 callback 0x${pfn.toString(16)}`)
        }
        dispatchQuestSeqFilterF0_113c(m as SparseMemory113c, pQuest)
      }
    } else {
      // 0x6FC55395..0x6FC553E7: later joiner, every node's +0xD8 (cb 0x0E)
      let pQuest = m.u32(pQuestCtrl) >>> 0
      while (pQuest !== 0) {
        const pfn = m.u32((pQuest + 0xd8) >>> 0) >>> 0
        if (pfn !== 0) {
          if (isBadD2GameCodePtr113c(pfn)) {
            throw new D2CommonAssertError(QUESTS_CPP_113C, 0x666)
          }
          m.setU32(pLocals, game)
          m.setU32((pLocals + 0x04) >>> 0, 0x0e)
          m.setU32((pLocals + 0x0c) >>> 0, pPlayer >>> 0)
          dispatchQuestJoinNodeCallback113c(m, pfn, pQuest, pLocals)
        }
        pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
      }
    }

    // 0x6FC5532D..0x6FC55406: S2C 0x5E (38 B) = per-descriptor node +0x09
    const nQuests = m.u32(D2GAME_QUEST_DESC_COUNT_VA_113C) | 0
    m.setU8(pLocals, 0x5e)
    for (let i = 0; i < nQuests; i++) {
      const nQuestId = m.u32((D2GAME_QUEST_DESC_TABLE_VA_113C + i * D2GAME_QUEST_DESC_STRIDE_113C + 0x10) >>> 0) | 0
      if (nQuestId < 0) {
        throw new D2CommonAssertError(QUESTS_CPP_113C, 0x77)
      }
      const pQuest = findQuestNodeById113c(m, game, nQuestId)
      if (pQuest === 0) {
        throw new D2CommonAssertError(QUESTS_CPP_113C, 0x67c)
      }
      m.setU8((pLocals + 1 + i) >>> 0, m.u8((pQuest + 0x09) >>> 0))
    }
    // 0x6FC55406..0x6FC55443
    const pPlr = pPlayer >>> 0
    const pClient = pPlr !== 0 && m.u32(pPlr) === 0
      ? (m.u32((UNITS_GetPlayerData113c(m, pPlr) + 0x9c) >>> 0) >>> 0)
      : 0
    NET_QueuePacketToClientBuffer113c(m, pClient, 1, pLocals, 0x26)
    QUESTS_SendPlayerQuestLogPacket28_113c(m, pPlr, game)
    QUESTS_SendGameQuestStatePacket29_6FC55030_113c(m, game, pClient)
    // 0x6FC55448..0x6FC55491
    const pQuest1 = findQuestNodeById113c(m, game, 1)
    if (pQuest1 !== 0 && m.u8((pQuest1 + 0x09) >>> 0) !== 0 && m.u8((pQuest1 + 0x0c) >>> 0) >= 4) {
      m.setU8(pLocals, 0x89)
      m.setU8((pLocals + 1) >>> 0, 0x00)
      NET_QueuePacketToClientBuffer113c(m, pClient, 1, pLocals, 2)
    }
  } finally {
    questsJoinStackPtr = savedSp
  }
}
