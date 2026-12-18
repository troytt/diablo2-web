/**
 * Phase 2 Server Stage 4 (`srv-s4`) deterministic regression suite covering all 13 findings
 * across `#2160`, `#2161`, `#2162`, `#2163`, and `#2165` + class-of-bug sweep siblings.
 *
 * Ground truth: official Diablo II: Lord of Destruction v1.13c `D2Game.dll` and `D2Common.dll`.
 */
import { describe, expect, it } from 'vitest'

import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATABLES_OFF_113C,
} from '../../src/server/common/inline-helpers.ts'
import { QUESTRECORD_AllocRecord113c, QUESTRECORD_SetQuestState113c } from '../../src/server/common/quest-record.ts'
import { STATLIST_CreateEx113c, STATLIST_GetUnitStat113c, STATLIST_SetUnitStat113c } from '../../src/server/common/statlist.ts'
import { UNIT_ITEM, UNIT_MONSTER, UNIT_OBJECT, UNIT_PLAYER } from '../../src/server/common/unit.ts'
import {
  dispatchQuestCallbackByVa113c,
  registerK4QuestCallbackDispatcher113c,
} from '../../src/server/game/a1c-post150-f150-f276-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../src/server/game/game-strc.ts'
import { registerKernelMonsterAiBridge113c } from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { STORM_TSHashTableLookup_6FC22130_113c } from '../../src/server/game/k2-laneH-0x6fc2-w1-113c.ts'
import { OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c, OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c } from '../../src/server/game/k2-w3b2-113c.ts'
import {
  ACT5Q3_Callback00_NpcActivate_6FC7DA70_113c,
  ACT5Q3_TryUseThawPotionOnFrozenAnya_6FC7DDF0_113c,
} from '../../src/server/game/k2-w3b5-113c.ts'
import { OBJ_OperateBookOrSpecialContainer_6FC8A7A0_113c } from '../../src/server/game/k2-w3b7-113c.ts'
import { PETS_ForEachPlayerPetUnit_6FCB6AF0_113c } from '../../src/server/game/k2-w4b5-113c.ts'
import { STORM_TSHashTableGrowAndRehash_6FC222D0_113c } from '../../src/server/game/k2-w5b1-113c.ts'
import {
  ACT1Q5_CheckPlayerOrPartyHasHoradricMalus_6FC84B60_113c,
  ACT1Q5_PropagateQuestStateToPartyCallback_6FC84150_113c,
  OBJ_OperateTrappedChestOrUrn_6FC8EB40_113c,
  OBJ_UseWellHealPlayerAndPets_6FC8A560_113c,
} from '../../src/server/game/k2-w5b2-113c.ts'
import { STORM_TSHashTableInsertOrCreateNode_6FC22090_113c } from '../../src/server/game/k2-w7b1-113c.ts'
import { ACT1Q2_OnBurialGroundsEntered_6FC85440_113c } from '../../src/server/game/k2-w8b1-113c.ts'
import { ACT5Q3_OnMalahOrAnyaScrollCallback_6FC7F5E0_113c } from '../../src/server/game/k2-w14b1-113c.ts'
import { dispatchK4QuestCallback113c } from '../../src/server/game/k4-quest-replay-113c.ts'
import { D2GAME_IAT_SGPT_DATATABLES_VA_113C } from '../../src/server/game/regpop-spawn-113c.ts'
import { buildActRoomsCalleesForGame113c } from '../../src/server/game/replay-kernel-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../src/server/game/timer-wheel.ts'
import { SGPT_ITEMS_TXT_COUNT_VA, SGPT_ITEMS_TXT_PTR_VA } from '../../src/server/tables/datatbls-113c.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DynamicPathStrc,
  D2DynamicPathStrc_SIZE,
  D2GameStrc,
  D2GameStrc_SIZE,
  D2InventoryStrc_SIZE,
  D2ItemStatCostTxt_SIZE,
  D2ObjectsTxt_SIZE,
  D2PlayerDataStrc_SIZE,
  D2RoomCoordListStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2StaticPathStrc_SIZE,
  D2UnitStrc,
  D2UnitStrc_SIZE,
} from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../src/server/mem/sparse-memory.ts'
import { beginFrameS2CTrace113c, endFrameS2CTrace113c } from '../../src/server/net/packet-sink.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'

function allocRoomWithLevel(m: SparseMemory113c, levelId: number, x = 100, y = 100, w = 20, h = 20): number {
  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE)
  const pRoomEx = m.alloc(D2RoomExStrc_SIZE)
  const pLevel = m.alloc(0x200)
  const pCoords = m.alloc(D2RoomCoordListStrc_SIZE)
  m.setU32(pLevel + 0x1d0, levelId >>> 0)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pRoom, D2ActiveRoomStrc.pCoords, pCoords)
  m.setU32(pRoom + 0x4c, x >>> 0)
  m.setU32(pRoom + 0x50, y >>> 0)
  m.setU32(pRoom + 0x54, w >>> 0)
  m.setU32(pRoom + 0x58, h >>> 0)
  m.setU32(pRoom + 0x5c, (x / 5) | 0)
  m.setU32(pRoom + 0x60, (y / 5) | 0)
  m.setU32(pRoom + 0x64, (w / 5) | 0)
  m.setU32(pRoom + 0x68, (h / 5) | 0)
  m.setU32(pCoords + 0x00, x >>> 0)
  m.setU32(pCoords + 0x04, y >>> 0)
  m.setU32(pCoords + 0x08, w >>> 0)
  m.setU32(pCoords + 0x0c, h >>> 0)
  m.setU32(pCoords + 0x10, (x / 5) | 0)
  m.setU32(pCoords + 0x14, (y / 5) | 0)
  m.setU32(pCoords + 0x18, (w / 5) | 0)
  m.setU32(pCoords + 0x1c, (h / 5) | 0)
  return pRoom
}

function initMinimalDataTables(m: SparseMemory113c, nObjects = 64): { pTables: number; pObjectsTxt: number } {
  const pTables = m.alloc(0x1000)
  const pObjectsTxt = m.alloc(nObjects * D2ObjectsTxt_SIZE)
  const pIsc = m.alloc(32 * D2ItemStatCostTxt_SIZE)
  const pBitMasks = m.alloc(32 * 4)
  for (let i = 0; i < 32; i++) {
    m.setU32(pBitMasks + i * 4, (1 << i) >>> 0)
  }
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)
  m.setU32(pTables + 0x0bcc, pIsc)
  m.setU32(pTables + 0x0bd4, 32)
  m.setU32(pTables + 0x0c58, pObjectsTxt)
  m.setU32(pTables + 0x0c5c, nObjects)
  m.setU32(0x6fdf0b94, pObjectsTxt)
  m.setU32(0x6fdf0b98, nObjects)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, D2COMMON_SGPT_DATATABLES_VA_113C)
  return { pTables, pObjectsTxt }
}

function allocPlayerUnit(
  m: SparseMemory113c,
  pGame: number,
  guid: number,
  pRoom: number,
  clientId = 1,
): { pPlayer: number; pPlayerData: number; pClient: number; pQuestRec: number } {
  const pPlayer = m.alloc(D2UnitStrc_SIZE)
  const pPlayerData = m.alloc(D2PlayerDataStrc_SIZE)
  const pClient = m.alloc(0x500)
  const pInv = m.alloc(D2InventoryStrc_SIZE)
  const pPath = m.alloc(D2DynamicPathStrc_SIZE)
  const pQuestRec = QUESTRECORD_AllocRecord113c(m, 0)

  m.set(pPlayer, D2UnitStrc.dwUnitType, UNIT_PLAYER)
  m.set(pPlayer, D2UnitStrc.dwClassId, 0)
  m.set(pPlayer, D2UnitStrc.dwUnitId, guid >>> 0)
  const pStatListEx = STATLIST_CreateEx113c(m, pPlayer, 0, pGame, 0)

  m.setU32(pClient + 0x00, clientId >>> 0)
  m.setU32(pClient + 0x174, pPlayer)
  m.setU32(pClient + 0x1a8, pGame)
  m.setU32(pPlayerData + 0x10, pQuestRec)
  m.setU32(pPlayerData + 0x14, pQuestRec)
  m.setU32(pPlayerData + 0x18, pQuestRec)
  m.setU32(pPlayerData + 0x9c, pClient)
  m.set(pPath, D2DynamicPathStrc.pRoom, pRoom)

  m.setU32(pInv + 0x00, 0x1020304)
  m.setU32(pInv + 0x08, pPlayer)
  m.setU32(pInv + 0x24, guid >>> 0)

  m.set(pPlayer, D2UnitStrc.pUnitData, pPlayerData)
  m.set(pPlayer, D2UnitStrc.pPath, pPath)
  m.set(pPlayer, D2UnitStrc.pStatListEx, pStatListEx)
  m.set(pPlayer, D2UnitStrc.pInventory, pInv)
  m.set(pPlayer, D2UnitStrc.pGame, pGame)
  m.setU32(pPlayer + 0x64, 0xffffffff)
  m.setU32(pPlayer + 0x68, 6)
  m.setU8(pPlayer + 0x6c, 0)
  SUNIT_InsertServerUnit113c(m, pGame, pPlayer)
  return { pPlayer, pPlayerData, pClient, pQuestRec }
}

describe('Phase 2 Server S4 (srv-s4): Quests, Objects, Shrines, DRLG & Timer Queue (v1.13c)', () => {
  it('#2160 SRV-S4-0x6FD069E0-01, 0x6FD06D90-01, sibling 0x6FD06910 & #2165 0x6FCE27C0-01: cbIdx 0x02 quest callbacks wired in dispatchK4QuestCallback113c', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pRoomAct3 = allocRoomWithLevel(m, 75)
    const { pPlayer, pQuestRec } = allocPlayerUnit(m, pGame, 10, pRoomAct3, 1)
    registerK4QuestCallbackDispatcher113c(dispatchK4QuestCallback113c)

    // 1. SRV-S4-0x6FD069E0-01: Act 3 Q5 Ormus (0xFF) cbIdx 0x02
    const pQuestA3Q5 = m.alloc(0x100)
    const pExtA3Q5 = m.alloc(0x40)
    const pOrmus = m.alloc(D2UnitStrc_SIZE)
    const pArgA3Q5 = m.alloc(0x20)
    m.setU32(pOrmus + 0x00, UNIT_MONSTER)
    m.setU32(pOrmus + 0x04, 0xff)
    m.setU32(pQuestA3Q5 + 0x04, pGame)
    m.setU32(pQuestA3Q5 + 0x18, pExtA3Q5)
    m.setU8(pQuestA3Q5 + 0x14, 1)
    m.setU8(pQuestA3Q5 + 0x0b, 0)
    m.setU32(pQuestA3Q5 + 0xa8, 0x6fd069e0)
    m.setU8(pExtA3Q5 + 0x04, 1)
    m.setU32(pArgA3Q5 + 0x00, pGame)
    m.setU32(pArgA3Q5 + 0x08, pOrmus)
    m.setU32(pArgA3Q5 + 0x0c, pPlayer)

    beginVaTrace113c()
    dispatchQuestCallbackByVa113c(m, 0x6fd069e0, pQuestA3Q5, pArgA3Q5)
    const hitsA3Q5 = endVaTrace113c()

    expect(hitsA3Q5.has('D2Game:0x6FD069E0')).toBe(true)
    expect(hitsA3Q5.has('D2Game:0x6FD05D20')).toBe(true)
    expect(hitsA3Q5.has('D2Game:0x6FD03A80')).toBe(true)
    expect(m.u8(pQuestA3Q5 + 0x14)).toBe(0)
    expect(m.u8(pQuestA3Q5 + 0x0b)).toBe(2)
    expect(m.u8(pExtA3Q5 + 0x04)).toBe(0)
    expect(m.u32(pQuestA3Q5 + 0xa8)).toBe(0)
    expect(pQuestRec).not.toBe(0)

    // 2. SRV-S4-0x6FD06D90-01: Act 3 Q3 Cain (0xF5) cbIdx 0x02
    const pQuestA3Q3 = m.alloc(0x100)
    const pExtA3Q3 = m.alloc(0x40)
    const pCain = m.alloc(D2UnitStrc_SIZE)
    const pArgA3Q3 = m.alloc(0x20)
    m.setU32(pCain + 0x00, UNIT_MONSTER)
    m.setU32(pCain + 0x04, 0xf5)
    m.setU32(pQuestA3Q3 + 0x04, pGame)
    m.setU32(pQuestA3Q3 + 0x18, pExtA3Q3)
    m.setU8(pQuestA3Q3 + 0x14, 1)
    m.setU8(pQuestA3Q3 + 0x0b, 0)
    m.setU32(pQuestA3Q3 + 0xa8, 0x6fd06d90)
    m.setU8(pExtA3Q3 + 0x01, 1)
    m.setU32(pArgA3Q3 + 0x00, pGame)
    m.setU32(pArgA3Q3 + 0x08, pCain)

    beginVaTrace113c()
    dispatchQuestCallbackByVa113c(m, 0x6fd06d90, pQuestA3Q3, pArgA3Q3)
    const hitsA3Q3 = endVaTrace113c()

    expect(hitsA3Q3.has('D2Game:0x6FD06D90')).toBe(true)
    expect(hitsA3Q3.has('D2Game:0x6FD06420')).toBe(true)
    expect(m.u8(pQuestA3Q3 + 0x14)).toBe(0)
    expect(m.u8(pQuestA3Q3 + 0x0b)).toBe(1)
    expect(m.u32(pQuestA3Q3 + 0xa8)).toBe(0)

    // 3. Sibling sweep 0x6FD06910: Act 3 Q7 Ormus (0xFF) cbIdx 0x02
    const pQuestA3Q7 = m.alloc(0x100)
    const pExtA3Q7 = m.alloc(0x40)
    m.setU32(pQuestA3Q7 + 0x04, pGame)
    m.setU32(pQuestA3Q7 + 0x18, pExtA3Q7)
    m.setU8(pQuestA3Q7 + 0x14, 1)
    m.setU8(pQuestA3Q7 + 0x0b, 0)
    m.setU32(pQuestA3Q7 + 0xa8, 0x6fd06910)
    m.setU8(pExtA3Q7 + 0x03, 1)

    beginVaTrace113c()
    dispatchQuestCallbackByVa113c(m, 0x6fd06910, pQuestA3Q7, pArgA3Q5)
    const hitsA3Q7 = endVaTrace113c()

    expect(hitsA3Q7.has('D2Game:0x6FD06910')).toBe(true)
    expect(hitsA3Q7.has('D2Game:0x6FD05BE0')).toBe(true)
    expect(m.u8(pQuestA3Q7 + 0x14)).toBe(0)
    expect(m.u8(pQuestA3Q7 + 0x0b)).toBe(2)
    expect(m.u8(pExtA3Q7 + 0x03)).toBe(0)
    expect(m.u32(pQuestA3Q7 + 0xa8)).toBe(0)

    // 4. #2165 SRV-S4-0x6FCE27C0-01: Act 2 Q7 Jerhyn (0x179) cbIdx 0x02
    const pQuestA2Q7 = m.alloc(0x100)
    const pExtA2Q7 = m.alloc(0x40)
    const pJerhyn = m.alloc(D2UnitStrc_SIZE)
    const pArgA2Q7 = m.alloc(0x20)
    m.setU32(pJerhyn + 0x00, UNIT_MONSTER)
    m.setU32(pJerhyn + 0x04, 0x179)
    m.setU32(pQuestA2Q7 + 0x04, pGame)
    m.setU32(pQuestA2Q7 + 0x18, pExtA2Q7)
    m.setU32(pQuestA2Q7 + 0xa8, 0x6fce27c0)
    m.setU8(pExtA2Q7 + 0x00, 1)
    m.setU32(pArgA2Q7 + 0x08, pJerhyn)

    beginVaTrace113c()
    dispatchQuestCallbackByVa113c(m, 0x6fce27c0, pQuestA2Q7, pArgA2Q7)
    const hitsA2Q7 = endVaTrace113c()

    expect(hitsA2Q7.has('D2Game:0x6FCE27C0')).toBe(true)
    expect(m.u8(pExtA2Q7 + 0x00)).toBe(0)
    expect(m.u32(pQuestA2Q7 + 0xa8)).toBe(0)
  })

  it('#2161 SRV-S4-0x6FC22090-01: STORM_TSHashTableInsertOrCreateNode default InternalNew preserves TSLink invariants across collisions and post-rehash', () => {
    const m = new SparseMemory113c()
    const pTable = m.alloc(0x40)
    const pVtable = m.alloc(0x20)
    const pBuckets = m.alloc(4 * 0x0c)
    m.setU32(pVtable + 0x04, 0x6fab2400) // non-zero InternalNew slot
    m.setU32(pTable + 0x00, pVtable)
    m.setU32(pTable + 0x04, 0x0c) // m_fulllist linkOff = 0x0C
    const fullTerm = (pTable + 0x08) >>> 0
    m.setU32(fullTerm, fullTerm)
    m.setU32((pTable + 0x0c) >>> 0, (~fullTerm) >>> 0)
    m.setU32(pTable + 0x14, 4) // bucket count
    m.setU32(pTable + 0x1c, pBuckets)
    m.setU32(pTable + 0x24, 3) // bucket mask (4 buckets)

    for (let i = 0; i < 4; i++) {
      const b = (pBuckets + i * 0x0c) >>> 0
      const term = (b + 0x04) >>> 0
      m.setU32(b, 4) // slot linkOff = 4
      m.setU32(term, term)
      m.setU32((b + 0x08) >>> 0, (~term) >>> 0)
    }

    // Insert two colliding keys (key 1 and key 5 both map to bucket 1) without onInternalNew
    const pNode1 = STORM_TSHashTableInsertOrCreateNode_6FC22090_113c(m, pTable, 1, 0, 0)
    const pNode2 = STORM_TSHashTableInsertOrCreateNode_6FC22090_113c(m, pTable, 5, 0, 0)
    const bucket1 = (pBuckets + 1 * 0x0c) >>> 0
    const bucket1Head = (bucket1 + 0x04) >>> 0

    // Exact Storm TSLink invariants:
    // [bucket1+4] stores pNode2 + linkOff (not pNode2), [pNode1+8] = pNode2, [pNode2+4] = pNode1 + linkOff
    expect(m.u32(bucket1Head)).toBe((pNode2 + 4) >>> 0)
    expect(m.u32((bucket1 + 0x08) >>> 0)).toBe(pNode1)
    expect(m.u32((pNode1 + 0x04) >>> 0)).toBe(bucket1Head)
    expect(m.u32((pNode1 + 0x08) >>> 0)).toBe(pNode2)
    expect(m.u32((pNode2 + 0x04) >>> 0)).toBe((pNode1 + 4) >>> 0)
    expect(m.u32((pNode2 + 0x08) >>> 0)).toBe((~bucket1Head) >>> 0)
    // m_fulllist link (+0x0C) on pNode1 must remain intact (pointing to fullTerm, not clobbered)
    expect(m.u32((pNode1 + 0x0c) >>> 0)).toBe(fullTerm)
    expect(STORM_TSHashTableLookup_6FC22130_113c(m, pTable, 1)).toBe(pNode1)
    expect(STORM_TSHashTableLookup_6FC22130_113c(m, pTable, 5)).toBe(pNode2)

    // Now grow & rehash via 0x6FC222D0 (mask becomes 7 -> 8 buckets), then insert key 9 (collides with key 1 in bucket 1)
    STORM_TSHashTableGrowAndRehash_6FC222D0_113c(m, pTable)
    const pNode1FullPrevBefore = m.u32((pNode1 + 0x0c) >>> 0)
    const pNode3 = STORM_TSHashTableInsertOrCreateNode_6FC22090_113c(m, pTable, 9, 0, 0)

    expect(m.u32((pNode1 + 0x0c) >>> 0)).toBe(pNode1FullPrevBefore)
    expect(m.u32((pNode1 + 0x08) >>> 0)).toBe(pNode3)
    expect(STORM_TSHashTableLookup_6FC22130_113c(m, pTable, 1)).toBe(pNode1)
    expect(STORM_TSHashTableLookup_6FC22130_113c(m, pTable, 5)).toBe(pNode2)
    expect(STORM_TSHashTableLookup_6FC22130_113c(m, pTable, 9)).toBe(pNode3)
  })

  it('#2162 SRV-S4-0x6FC50150-01 (+ sibling 0x6FC50800): spawnObjectsByFn forwards nObjectId/nProb, 0x6FD2E224=0 skips seed roll, and scratch frame reserves 0x30B', () => {
    const m = new SparseMemory113c()
    const { pObjectsTxt } = initMinimalDataTables(m, 128)
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pObjCtrl = m.alloc(0x40)
    m.setU32(pGame + 0x10f0, pObjCtrl)
    const pRoom = allocRoomWithLevel(m, 2, 100, 100, 32, 32)

    // Populate ObjectsTxt[0x2E] and ObjectsTxt[0x09] with valid sizes
    for (const id of [7, 9, 46]) {
      const rec = pObjectsTxt + id * D2ObjectsTxt_SIZE
      m.setU32(rec + 0xd0, 1)
      m.setU32(rec + 0xd4, 1)
      m.setU8(rec + 0x162, 1)
      m.setU8(rec + 0x163, 1)
    }

    // 1. Live spawnObjectsByFn forwards nProb (nProb = 0 must gate out when roll % 100 > 0)
    const callees = buildActRoomsCalleesForGame113c(pGame)
    m.setU32(pObjCtrl + 0x00, 12345)
    m.setU32(pObjCtrl + 0x04, 6789)
    // First step produces a non-zero mod-100 roll; with nProb=0 forwarded, both 0x6FC50150 and 0x6FC50800 return 0 immediately
    expect(callees.objects.spawnObjectsByFn(m, 0x6fc50150, pGame, pRoom, 0x40, 0x09, 0)).toBe(0)
    const seedAfterCrateGate = m.u32(pObjCtrl + 0x00)
    expect(seedAfterCrateGate).not.toBe(12345)

    m.setU32(pObjCtrl + 0x00, 12345)
    m.setU32(pObjCtrl + 0x04, 6789)
    expect(callees.objects.spawnObjectsByFn(m, 0x6fc50800, pGame, pRoom, 0x40, 0x07, 0)).toBe(0)
    expect(m.u32(pObjCtrl + 0x00)).toBe(seedAfterCrateGate)

    // 2. When nObjectId != 0x2E and 0x6FD2E224 == 5, spawnObjectsByFn forwards nObjectId (causing RNG step vs nObjectId=0x2E)
    m.setU32(0x6fd2e224, 5)
    m.setU32(0x6fd2e1f8 + 0, 4)
    m.setU32(0x6fd2e1f8 + 4, 9)
    m.setU32(0x6fd2e1f8 + 8, 52)
    m.setU32(0x6fd2e1f8 + 12, 94)
    m.setU32(0x6fd2e1f8 + 16, 95)

    // Use zero collision grid room so CheckSpawnSpotClearMargin2 returns 0 and we observe pure RNG difference
    const mA = new SparseMemory113c()
    const mB = new SparseMemory113c()
    for (const mem of [mA, mB]) {
      const { pObjectsTxt: ot } = initMinimalDataTables(mem, 128)
      for (const id of [4, 7, 9, 46, 52, 94, 95]) {
        mem.setU32(ot + id * D2ObjectsTxt_SIZE + 0xd0, 1)
        mem.setU32(ot + id * D2ObjectsTxt_SIZE + 0xd4, 1)
      }
      mem.setU32(0x6fd2e224, 5)
      mem.setU32(0x6fd2e1f8 + 0, 4)
      mem.setU32(0x6fd2e1f8 + 4, 9)
      mem.setU32(0x6fd2e1f8 + 8, 52)
      mem.setU32(0x6fd2e1f8 + 12, 94)
      mem.setU32(0x6fd2e1f8 + 16, 95)
    }
    const gA = mA.alloc(D2GameStrc_SIZE)
    const sA = mA.alloc(0x10)
    mA.setU32(gA + 0x10f0, sA)
    mA.setU32(sA, 0x11111111)
    mA.setU32(sA + 4, 0x22222222)
    const rA = allocRoomWithLevel(mA, 2, 100, 100, 32, 32)

    const gB = mB.alloc(D2GameStrc_SIZE)
    const sB = mB.alloc(0x10)
    mB.setU32(gB + 0x10f0, sB)
    mB.setU32(sB, 0x11111111)
    mB.setU32(sB + 4, 0x22222222)
    const rB = allocRoomWithLevel(mB, 2, 100, 100, 32, 32)

    buildActRoomsCalleesForGame113c(gA).objects.spawnObjectsByFn(mA, 0x6fc50150, gA, rA, 0x40, 0x2e, 100)
    buildActRoomsCalleesForGame113c(gB).objects.spawnObjectsByFn(mB, 0x6fc50150, gB, rB, 0x40, 0x09, 100)
    // Non-0x2E takes extra crate-table RNG roll per attempt, advancing seed further than 0x2E
    expect(mB.u32(sB)).not.toBe(mA.u32(sA))

    // 3. When m.u32(0x6fd2e224) === 0, non-0x2E uses idx=0 WITHOUT stepping seed (same final seed as 0x2E)
    const mZero = new SparseMemory113c()
    const { pObjectsTxt: otZ } = initMinimalDataTables(mZero, 128)
    for (const id of [4, 9, 46]) {
      mZero.setU32(otZ + id * D2ObjectsTxt_SIZE + 0xd0, 1)
      mZero.setU32(otZ + id * D2ObjectsTxt_SIZE + 0xd4, 1)
    }
    mZero.setU32(0x6fd2e224, 0)
    mZero.setU32(0x6fd2e1f8, 4)
    const gZ = mZero.alloc(D2GameStrc_SIZE)
    const sZ = mZero.alloc(0x10)
    mZero.setU32(gZ + 0x10f0, sZ)
    mZero.setU32(sZ, 0x11111111)
    mZero.setU32(sZ + 4, 0x22222222)
    const rZ = allocRoomWithLevel(mZero, 2, 100, 100, 32, 32)
    OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c(mZero, gZ, rZ, 0x40, 0x09, 100)
    expect(mZero.u32(sZ)).toBe(mA.u32(sA))

    // 4. Barrel cluster sibling runs cleanly with full 0x30-byte scratch frame
    const rBarrel = allocRoomWithLevel(mZero, 2, 100, 100, 32, 32)
    expect(OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c(mZero, gZ, rBarrel, 0x40, 7, 100)).toBe(0)
  })

  it('#2162 SRV-S4-0x6FC89940-01: k2-w5b2 trapped chest handlers delegate to canonical 0x6FC8DD60 with real 0x6FD27B8C trap table', () => {
    const setupTrappedChest = (trapIndex: number) => {
      const m = new SparseMemory113c()
      const { pTables, pObjectsTxt } = initMinimalDataTables(m, 64)
      m.setU32(pTables + 0x0a80, 0x300) // nMonStatsCount > 0xEA
      const pGame = m.alloc(D2GameStrc_SIZE)
      EVENT_InitTimerQueue113c(m, pGame)
      m.setU32(pGame + 0xa8, 100)
      const pRoom = allocRoomWithLevel(m, 2) // Act 1 (Blood Moor, Act 0)
      const { pPlayer } = allocPlayerUnit(m, pGame, 1, pRoom)

      // Wire pObjectControl (+0x10F0) -> level 2 region entry at +0x48 + 2*4 so 0x6FC2B510 returns cachedId = 0xEA (Flying Scimitar)
      const pObjCtrl = m.alloc(0x100)
      const pRegion = m.alloc(0x40)
      m.setU32(pRegion + 0x1c, 0xea) // Flying Scimitar
      m.setU32(pObjCtrl + 0x48 + 2 * 4, pRegion)
      m.setU32(pGame + 0x10f0, pObjCtrl)

      // ObjectsTxt[5]
      const rec = pObjectsTxt + 5 * D2ObjectsTxt_SIZE
      m.setU32(rec + 0xdc, 0x0500)
      m.setU32(rec + 0x17c, 20)
      m.setU8(rec + 0x121, 1)

      const pObj = m.alloc(D2UnitStrc_SIZE)
      const pObjData = m.alloc(0x40)
      const pObjPath = m.alloc(D2StaticPathStrc_SIZE)
      m.setU32(pObjPath + 0x00, pRoom)
      m.setU8(pObjData + 0x04, trapIndex & 0x7f)
      m.set(pObj, D2UnitStrc.dwUnitType, UNIT_OBJECT)
      m.set(pObj, D2UnitStrc.dwClassId, 5)
      m.set(pObj, D2UnitStrc.dwUnitId, 55)
      m.set(pObj, D2UnitStrc.pUnitData, pObjData)
      m.set(pObj, D2UnitStrc.pPath, pObjPath)
      m.set(pObj, D2UnitStrc.pGame, pGame)

      const pOpArgs = m.alloc(0x20)
      m.setU32(pOpArgs + 0x00, pGame)
      m.setU32(pOpArgs + 0x04, pObj)
      m.setU32(pOpArgs + 0x08, pPlayer)
      m.setU32(pOpArgs + 0x10, 5)

      // Leave 0x6FD27B8C..0x6FD27BB4 explicitly zeroed (unhydrated) so fallback table is exercised
      m.setU32(0x6fd27bb4, 0)
      for (let i = 0; i < 10; i++) m.setU32((0x6fd27b8c + i * 4) >>> 0, 0)

      beginVaTrace113c()
      OBJ_OperateTrappedChestOrUrn_6FC8EB40_113c(m, pOpArgs)
      const hits = endVaTrace113c()

      // Check whether event type 4 was scheduled on pObj (pObj->pEventFirst at +0xDC, next at +0x24)
      let hasEvent4 = false
      let pEv = m.u32((pObj + 0xdc) >>> 0) >>> 0
      while (pEv !== 0) {
        if (m.u8(pEv) === 4) hasEvent4 = true
        pEv = m.u32((pEv + 0x24) >>> 0) >>> 0
      }
      return { hits, hasEvent4 }
    }

    // Slot 1 is 0x6FC8B890 (NOT 0x6FC8A4E0): must hit 0x6FC8DD60, skip 0x6FC89940, and schedule event 4
    const slot1 = setupTrappedChest(1)
    expect(slot1.hits.has('D2Game:0x6FC8DD60')).toBe(true)
    expect(slot1.hits.has('D2Game:0x6FC89940')).toBe(false)
    expect(slot1.hasEvent4).toBe(true)

    // Slots 8 & 9 are 0x6FC8A4E0: must hit 0x6FC8DD60 AND 0x6FC89940, suppressing Act-1 Flying Scimitar trap
    for (const idx of [8, 9]) {
      const slot = setupTrappedChest(idx)
      expect(slot.hits.has('D2Game:0x6FC8DD60')).toBe(true)
      expect(slot.hits.has('D2Game:0x6FC89940')).toBe(true)
      expect(slot.hasEvent4).toBe(false)
    }
  })

  it('#2162 SRV-S4-0x6FC8A7A0-01: OBJ_OperateBookOrSpecialContainer zero-initializes S2C 0x58 byte +0x06 on fresh SparseMemory113c', () => {
    const m = new SparseMemory113c()
    const { pTables } = initMinimalDataTables(m, 100)
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pRoom = allocRoomWithLevel(m, 2)
    const { pPlayer, pClient } = allocPlayerUnit(m, pGame, 1, pRoom, 7)

    // Minimal ItemsTxt + ItemTypesTxt + Equiv bitmap so ITEMS_CheckItemTypeIdMem113c recognizes itemType 0x14 (gem)
    const pItemsTxt = m.alloc(4 * 0x1a8)
    m.setU16(pItemsTxt + 1 * 0x1a8 + 0x11e, 0x14) // wType = 0x14 (gem)
    m.setU32(SGPT_ITEMS_TXT_PTR_VA, pItemsTxt)
    m.setU32(SGPT_ITEMS_TXT_COUNT_VA, 4)
    m.setU32(pTables + 0x0cd8, pItemsTxt)
    m.setU32(pTables + 0x0cdc, 4)

    const pItemTypesTxt = m.alloc(0x20 * 0xe4)
    const pEquiv = m.alloc(0x20 * 4)
    m.setU32(pEquiv + 0x14 * 4, (1 << 0x14) >>> 0)
    m.setU32(pTables + DATATABLES_OFF_113C.pItemTypesTxt, pItemTypesTxt)
    m.setU32(pTables + DATATABLES_OFF_113C.nItemTypesTxtRecordCount, 0x20)
    m.setU32(pTables + DATATABLES_OFF_113C.pItemTypesEquiv, pEquiv)
    m.setU32(pTables + DATATABLES_OFF_113C.nItemTypesEquivDwords, 1)

    // Place a gem item in player inventory (mode 0 = stored)
    const pItem = m.alloc(D2UnitStrc_SIZE)
    const pItemData = m.alloc(0x80)
    m.set(pItem, D2UnitStrc.dwUnitType, UNIT_ITEM)
    m.set(pItem, D2UnitStrc.dwClassId, 1)
    m.set(pItem, D2UnitStrc.dwUnitId, 99)
    m.set(pItem, D2UnitStrc.dwAnimMode, 0)
    m.set(pItem, D2UnitStrc.pUnitData, pItemData)
    m.setU8(pItemData + 0x45, 0) // invPage = 0 (inventory)
    const pInv = m.get(pPlayer, D2UnitStrc.pInventory)
    m.setU32(pInv + 0x00, 0x1020304) // D2Inventory magic signature
    m.setU32(pInv + 0x0c, pItem) // pFirstItem

    // Mode-0 Obelisk object
    const pObj = m.alloc(D2UnitStrc_SIZE)
    const pObjPath = m.alloc(D2StaticPathStrc_SIZE)
    m.setU32(pObjPath + 0x00, pRoom)
    m.set(pObj, D2UnitStrc.dwUnitType, UNIT_OBJECT)
    m.set(pObj, D2UnitStrc.dwClassId, 80)
    m.set(pObj, D2UnitStrc.dwUnitId, 0x12345678)
    m.set(pObj, D2UnitStrc.dwAnimMode, 0)
    m.set(pObj, D2UnitStrc.pPath, pObjPath)
    m.set(pObj, D2UnitStrc.pGame, pGame)

    const pOpArgs = m.alloc(0x20)
    m.setU32(pOpArgs + 0x00, pGame)
    m.setU32(pOpArgs + 0x04, pObj)
    m.setU32(pOpArgs + 0x08, pPlayer)
    m.setU32(pOpArgs + 0x10, 80)
    expect(pClient).not.toBe(0)

    beginFrameS2CTrace113c()
    const rc = OBJ_OperateBookOrSpecialContainer_6FC8A7A0_113c(m, pOpArgs)
    const pkts = endFrameS2CTrace113c()

    expect(rc).toBe(1)
    expect(m.get(pObj, D2UnitStrc.dwAnimMode)).toBe(3)
    const pkt58Hex = pkts.find((hex) => hex.startsWith('58'))
    expect(pkt58Hex).toBe('58785634120000')
  })

  it('#2163 SRV-S4-0x6FC7DDF0-01: 0x6FC7F5E0 passes (pGame, 4, 0x20F) to 0x6FC3EC40 and 0x6FC7DDF0 / 0x6FC7DA70 pass explicit pathTypeArg=0x64', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pRoom = allocRoomWithLevel(m, 109) // Harrogath (Act 5)
    const { pPlayer, pQuestRec } = allocPlayerUnit(m, pGame, 1, pRoom, 1)
    // Quest 0x25 bit 1 must be set (and bit 0 clear) to enter the Malah 0x4EA4 reward & Frozen Anya despawn branch
    QUESTRECORD_SetQuestState113c(m, pQuestRec, 0x25, 1)

    // Seed an inactive Frozen Anya (0x20F) in Act 5 inactive monster region list (pGame + 0xD8 + 4*4 = pGame + 0xE8)
    const pRoomNode = m.alloc(0x40)
    const pSavedAnya = m.alloc(0x60)
    m.setU32(pSavedAnya + 0x08, 0x20f)
    m.setU32(pSavedAnya + 0x58, 0)
    m.setU32(pRoomNode + 0x0c, pSavedAnya)
    m.setU32(pGame + 0xe8, pRoomNode)

    // Quest 0x25 (A5Q3) state setup for Malah scroll 0x4EA4 with pExt+0x84 = 1
    const pQuestData = m.alloc(0x100)
    const pExt = m.alloc(0x100)
    const pQuestArg = m.alloc(0x20)
    m.setU32(pQuestData + 0x00, 0x25)
    m.setU32(pQuestData + 0x04, pGame)
    m.setU8(pQuestData + 0x09, 1)
    m.setU8(pQuestData + 0x0b, 6)
    m.setU32(pQuestData + 0x18, pExt)
    m.setU32(pQuestData + 0xe0, 0x25)
    m.setU32(pExt + 0x84, 1)
    m.setU32(pQuestArg + 0x00, pGame)
    m.setU32(pQuestArg + 0x0c, pPlayer)
    m.setU16(pQuestArg + 0x14, 0x201) // Malah
    m.setU16(pQuestArg + 0x18, 0x4ea4)

    beginVaTrace113c()
    ACT5Q3_OnMalahOrAnyaScrollCallback_6FC7F5E0_113c(m, pQuestData, pQuestArg, () => 0x10000100)
    const hits = endVaTrace113c()

    expect(hits.has('D2Game:0x6FC3EC40')).toBe(true)
    // Inactive Frozen Anya node must have been unlinked from pRoomNode + 0x0C!
    expect(m.u32(pRoomNode + 0x0c)).toBe(0)
    expect(m.u32(pExt + 0x84)).toBe(2)

    // Verify explicit pathTypeArg=0x64 (pModeArgs+0x1D = 0x64) and bForce=1 in both 0x6FC7DDF0 and sibling 0x6FC7DA70
    const pFrozenAnya = m.alloc(D2UnitStrc_SIZE)
    const pMonData = m.alloc(0x80)
    const pInteractHeadPtr = m.alloc(0x10)
    m.setU32(pMonData + 0x30, pInteractHeadPtr)
    m.set(pFrozenAnya, D2UnitStrc.dwUnitType, UNIT_MONSTER)
    m.set(pFrozenAnya, D2UnitStrc.dwClassId, 0x20f)
    m.set(pFrozenAnya, D2UnitStrc.pUnitData, pMonData)
    m.set(pFrozenAnya, D2UnitStrc.pGame, pGame)

    const observed: Array<{ mode: number; ptArg: number; clrArg: number }> = []
    registerKernelMonsterAiBridge113c(m, {
      startMode(_pMonster, mode, _pTarget, _tx, _ty, ptArg = 0, clrArg = 0) {
        observed.push({ mode: mode | 0, ptArg: ptArg | 0, clrArg: clrArg | 0 })
        return 1
      },
      stall() {},
      idleWander: () => 0,
    })

    ACT5Q3_TryUseThawPotionOnFrozenAnya_6FC7DDF0_113c(m, pGame, pFrozenAnya, pPlayer)

    m.setU8(pQuestData + 0x0c, 6)
    m.setU32(pQuestArg + 0x08, pFrozenAnya)
    ACT5Q3_Callback00_NpcActivate_6FC7DA70_113c(m, pQuestData, pQuestArg)

    expect(observed).toEqual([
      { mode: 0x0c, ptArg: 0x64, clrArg: 1 },
      { mode: 0x0c, ptArg: 0x64, clrArg: 1 },
    ])
  })

  it('#2165 SRV-S4-0x6FC80EC0-01 & 0x6FC81B20-01: k2-w5b2 party quest helpers call canonical 0x6FCBC160', () => {
    const m = new SparseMemory113c()
    const { pTables } = initMinimalDataTables(m, 32)
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pRoomAct1 = allocRoomWithLevel(m, 2) // Act 1
    const p1 = allocPlayerUnit(m, pGame, 1, pRoomAct1, 1)
    const p2 = allocPlayerUnit(m, pGame, 2, pRoomAct1, 2)

    // Setup PartyControl at pGame + 0x1D2C with subparty ID 7 containing players 1 and 2
    const pPartyCtrl = m.alloc(0x20)
    const pSubParty = m.alloc(0x20)
    const pMem1 = m.alloc(0x10)
    const pMem2 = m.alloc(0x10)
    m.setU32(pMem1 + 0x00, 1)
    m.setU32(pMem1 + 0x04, pMem2)
    m.setU32(pMem2 + 0x00, 2)
    m.setU32(pMem2 + 0x04, 0)
    m.setU16(pSubParty + 0x00, 7)
    m.setU32(pSubParty + 0x04, pMem1)
    m.setU32(pPartyCtrl + 0x04, pSubParty)
    m.setU32(pGame + 0x1d2c, pPartyCtrl)

    // 1. SRV-S4-0x6FC80EC0-01: Countess party quest 5 propagation
    QUESTRECORD_SetQuestState113c(m, p1.pQuestRec, 5, 0x0d)

    beginVaTrace113c()
    ACT1Q5_PropagateQuestStateToPartyCallback_6FC84150_113c(m, pGame, p1.pPlayer, 0)
    const hitsQ5 = endVaTrace113c()

    expect(hitsQ5.has('D2Game:0x6FCBC160')).toBe(true)
    expect(hitsQ5.has('D2Game:0x6FC80EC0')).toBe(true)
    const pBits2 = m.u32(p2.pQuestRec)
    expect(m.u16(pBits2 + 5 * 2) & ((1 << 0x0d) | 1)).toBe((1 << 0x0d) | 1)

    // 2. SRV-S4-0x6FC81B20-01: Tools of the Trade ('hdm ') party Malus scan
    const pItemsTxt = m.alloc(4 * 0x1a8)
    m.setU32(pItemsTxt + 1 * 0x1a8 + 0x80, 0x206d6468) // 'hdm '
    m.setU32(SGPT_ITEMS_TXT_PTR_VA, pItemsTxt)
    m.setU32(SGPT_ITEMS_TXT_COUNT_VA, 4)
    m.setU32(pTables + 0x0cd8, pItemsTxt)
    m.setU32(pTables + 0x0cdc, 4)

    const pMalus = m.alloc(D2UnitStrc_SIZE)
    const pMalusData = m.alloc(0x80)
    m.set(pMalus, D2UnitStrc.dwUnitType, UNIT_ITEM)
    m.set(pMalus, D2UnitStrc.dwClassId, 1)
    m.set(pMalus, D2UnitStrc.dwUnitId, 77)
    m.set(pMalus, D2UnitStrc.pUnitData, pMalusData)
    const pInv2 = m.get(p2.pPlayer, D2UnitStrc.pInventory)
    m.setU32(pInv2 + 0x00, 0x1020304)
    m.setU32(pInv2 + 0x0c, pMalus)

    const pQuestCtrl = m.alloc(0x10)
    const pQuest3 = m.alloc(0x100)
    const pQuest3Ex = m.alloc(0xc0)
    m.setU32(pQuest3 + 0x00, 3)
    m.setU32(pQuest3 + 0x04, pGame)
    m.setU32(pQuest3 + 0x18, pQuest3Ex)
    m.setU32(pQuestCtrl + 0x00, pQuest3)
    m.setU32(pGame + 0x10f4, pQuestCtrl)

    beginVaTrace113c()
    const hasMalus = ACT1Q5_CheckPlayerOrPartyHasHoradricMalus_6FC84B60_113c(m, p1.pPlayer, pQuest3)
    const hitsMalus = endVaTrace113c()

    expect(hasMalus).toBe(1)
    expect(hitsMalus.has('D2Game:0x6FCBC160')).toBe(true)
    expect(hitsMalus.has('D2Game:0x6FC81B20')).toBe(true)
    expect(m.u8(pQuest3Ex + 0xa0)).toBe(1)
  })

  it('#2165 SRV-S4-0x6FC85440-01: ACT1Q2_OnBurialGroundsEntered formats "changing state to 3\\n" (0x6FD1CC2C)', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pRoom = allocRoomWithLevel(m, 1)
    const { pClient } = allocPlayerUnit(m, pGame, 1, pRoom, 1)
    m.setU32(pGame + 0x88, pClient)
    m.setU32(pClient + 0x04, 4) // active client state

    const pQuestData = m.alloc(0x100)
    const pQuestDataEx = m.alloc(0x80)
    m.setU32(pQuestData + 0x04, pGame)
    m.setU8(pQuestData + 0x0c, 2)
    m.setU32(pQuestData + 0x18, pQuestDataEx)
    m.setU8(pQuestDataEx + 0x4f, 0)
    m.setU32(0x6fd31c20, 1) // gdwDebugQuestNotices = 1

    beginFrameS2CTrace113c()
    ACT1Q2_OnBurialGroundsEntered_6FC85440_113c(m, pQuestData)
    const pkts = endFrameS2CTrace113c()

    expect(m.u8(pQuestData + 0x0c)).toBe(3)
    const chatHex = pkts.find((hex) => hex.startsWith('26'))
    expect(chatHex).toBeDefined()
    const text = Buffer.from(chatHex!, 'hex').toString('latin1')
    expect(text).toContain('changing state to 3\n')
    expect(text).not.toContain('queststate = 3')
  })

  it('#2165 SRV-S4-0x6FC8A560-01: OBJ_UseWellHealPlayerAndPets routes pet healing through canonical 0x6FCB6AF0 with per-iteration [sgptDataTables+0xBF0] reload', () => {
    const m = new SparseMemory113c()
    const { pTables, pObjectsTxt } = initMinimalDataTables(m, 32)
    m.setU32(pTables + 0x0bf0, 4) // nPetTypesCount = 4

    const pGame = m.alloc(D2GameStrc_SIZE)
    const pRoom = allocRoomWithLevel(m, 2)
    const { pPlayer, pPlayerData } = allocPlayerUnit(m, pGame, 1, pRoom, 1)

    // Player stats: damaged life (50/100 << 8)
    STATLIST_SetUnitStat113c(m, pPlayer, 7, 100 << 8, 0) // maxhp
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 50 << 8, 0) // hitpoints
    STATLIST_SetUnitStat113c(m, pPlayer, 9, 100 << 8, 0) // maxmana
    STATLIST_SetUnitStat113c(m, pPlayer, 8, 100 << 8, 0) // mana
    STATLIST_SetUnitStat113c(m, pPlayer, 11, 100 << 8, 0) // maxstamina
    STATLIST_SetUnitStat113c(m, pPlayer, 10, 100 << 8, 0) // stamina

    // Active pet (monster unit GUID 42) with damaged life (40/100 << 8)
    const pPet = m.alloc(D2UnitStrc_SIZE)
    m.set(pPet, D2UnitStrc.dwUnitType, UNIT_MONSTER)
    m.set(pPet, D2UnitStrc.dwClassId, 1)
    m.set(pPet, D2UnitStrc.dwUnitId, 42)
    const pPetStatEx = STATLIST_CreateEx113c(m, pPet, 0, pGame, 0)
    m.set(pPet, D2UnitStrc.pStatListEx, pPetStatEx)
    m.set(pPet, D2UnitStrc.pGame, pGame)
    STATLIST_SetUnitStat113c(m, pPet, 7, 100 << 8, 0)
    STATLIST_SetUnitStat113c(m, pPet, 6, 40 << 8, 0)
    SUNIT_InsertServerUnit113c(m, pGame, pPet)

    // Wire pPlayerData->pPlayerPets (+0x44) with petType 1 slot (+0x0C) pointing to pet node
    const pPetList = m.alloc(0x10)
    const pPetSlots = m.alloc(4 * 0x0c)
    const pPetNode = m.alloc(0x20)
    m.setU8(pPetNode + 0x00, 0) // flags & 1 == 0 (active)
    m.setU32(pPetNode + 0x04, 42)
    m.setU32(pPetSlots + 0x0c, pPetNode)
    m.setU32(pPetList + 0x00, pPetSlots)
    m.setU32(pPlayerData + 0x44, pPetList)

    // Well ObjectsTxt record: Parm1 (+0x17C) = 128 (50%), Parm3 (+0x184) = 3 (life + mana)
    const pWellTxt = pObjectsTxt + 14 * D2ObjectsTxt_SIZE
    m.setU32(pWellTxt + 0x17c, 128)
    m.setU32(pWellTxt + 0x184, 3)

    beginVaTrace113c()
    const healed = OBJ_UseWellHealPlayerAndPets_6FC8A560_113c(m, pWellTxt, pPlayer, pGame)
    const hits = endVaTrace113c()

    expect(healed).toBe(1)
    expect(hits.has('D2Game:0x6FCB6AF0')).toBe(true)
    expect(hits.has('D2Game:0x6FC89DE0')).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0)).toBe(100 << 8)
    expect(STATLIST_GetUnitStat113c(m, pPet, 6, 0)).toBe(100 << 8)

    // Verify PETS_ForEachPlayerPetUnit reloads [sgptDataTables+0xBF0] each iteration (0x6FCB6BAE)
    const pPet2 = m.alloc(D2UnitStrc_SIZE)
    m.set(pPet2, D2UnitStrc.dwUnitType, UNIT_MONSTER)
    m.set(pPet2, D2UnitStrc.dwUnitId, 43)
    SUNIT_InsertServerUnit113c(m, pGame, pPet2)
    const pPetNode2 = m.alloc(0x20)
    m.setU8(pPetNode2 + 0x00, 0)
    m.setU32(pPetNode2 + 0x04, 43)
    m.setU32(pPetSlots + 2 * 0x0c, pPetNode2)
    const seenPets: number[] = []
    PETS_ForEachPlayerPetUnit_6FCB6AF0_113c(
      m,
      pGame,
      pPlayer,
      (mem, _g, _o, petUnit) => {
        seenPets.push(mem.u32(petUnit + 0x0c))
        // Shrink nPetTypesCount to 2 during petType 1 callback; reloaded bound stops before petType 2!
        mem.setU32(pTables + 0x0bf0, 2)
      },
      0,
    )
    expect(seenPets).toEqual([42])
  })

  it('#2165 SRV-S4-0x6FCAE630-01: EVENT_InitTimerQueue tears down pre-existing queue via 0x6FCAE4D0 before allocating replacement', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(D2GameStrc_SIZE)
    m.setU32(pGame + 0x1c, 0x12340000) // pMemoryPool

    // First init: [pGame+0xB8] == 0 -> must NOT invoke 0x6FCAE4D0
    beginVaTrace113c()
    const pTimer1 = EVENT_InitTimerQueue113c(m, pGame)
    const hits1 = endVaTrace113c()
    expect(hits1.has('D2Game:0x6FCAE630')).toBe(true)
    expect(hits1.has('D2Game:0x6FCAE4D0')).toBe(false)
    const chunk1 = m.u32((pTimer1 + 0xa1c) >>> 0)
    expect(chunk1).not.toBe(0)
    expect(m.get(pGame, D2GameStrc.pTimer)).toBe(pTimer1)

    // Second init on active D2GameStrc: must invoke 0x6FCAE4D0 to free prior slab(s) + old pTimer, then install fresh queue
    const freedPtrs: number[] = []
    beginVaTrace113c()
    const pTimer2 = EVENT_InitTimerQueue113c(m, pGame, {
      freePoolMemory(_mem, _pool, ptr) {
        freedPtrs.push(ptr >>> 0)
      },
    })
    const hits2 = endVaTrace113c()

    expect(hits2.has('D2Game:0x6FCAE630')).toBe(true)
    expect(hits2.has('D2Game:0x6FCAE4D0')).toBe(true)
    expect(freedPtrs).toEqual([chunk1 >>> 0, pTimer1 >>> 0])
    expect(pTimer2).not.toBe(pTimer1)
    expect(m.get(pGame, D2GameStrc.pTimer)).toBe(pTimer2)
    expect(m.u32((pTimer2 + 0xa1c) >>> 0)).not.toBe(0)
  })
})
