/**
 * Direction 2 Server Stage 4 P0 Regression Suite (`#2158`, `#2159`, `#2164`):
 *
 * 1. `#2158`:
 *    - C2S `0x44` (`0x6FCF0E90` -> `0x6FC8E680` -> `0x6FC89E50` -> `0x6FC89650`/`0x6FC89670`/`0x6FC89730`)
 *      passes `pPlayer` (not `pObject`), stepping `pPlayer->tSeed` (`+0x20/+0x24`) and mutating `pPlayer`
 *      stats while leaving `pObject->tSeed` and `pObject` stats untouched.
 *    - `0x6FC8E680` Horadric Staff Orifice (`0x98`) branch forwards `pObject` to `0x6FCE9CB0`.
 *    - Full `IsBadCodePtr` IAT (`0x6FD18D14`) sweep across all 4 sites (`0x6FC89E50`, `0x6FC8DA00`,
 *      `0x6FCBEEB0`, `0x6FCDA5E0`): real non-zero PE/Wine IAT values (`0x7C809F83`, `0x000FE2E2`) succeed,
 *      while `pfn === 0`, non-`.text` pointers, and explicit `[0x6FD18D14] === 1` sentinel still assert.
 *
 * 2. `#2159` + `#2164`:
 *    - Live disconnect (`0x6FC6B7F0` -> `0x6FC54760` with `hooks = undefined`) dispatches all 7
 *      `cbIdx 0x09` (`+0xC4`) quest-item leave callbacks (including `0x6FC854A0` resetting Tree of Inifuss
 *      mode `1 -> 0`) and all 26 `cbIdx 0x0A` (`+0xC8`) player-leave callbacks across Acts 1–5 (including
 *      `0x6FC80A30` A1Q6 GUID cleanup and all 6 Act 5 `+0xC8` callbacks).
 *    - Live `D2gsKernelBridge113c` multiplayer disconnect (`C2S 0x69` -> `unlinkClientFromGame` -> `0x6FC54760`)
 *      executes both `cbIdx 0x09` and `cbIdx 0x0A` callbacks live.
 */
import { describe, expect, it } from 'vitest'
import { encodeC2sGameLogon } from '../../../src/netproto/index.ts'
import {
  D2CommonAssertError,
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
} from '../../../src/server/common/inline-helpers.ts'
import {
  INVENTORY_AllocInventory113c,
  INVENTORY_SetCursorItem113c,
  INVENTORY_SIGNATURE_113C,
} from '../../../src/server/common/inventory.ts'
import { QUESTRECORD_AllocRecord113c, QUESTRECORD_SetQuestState113c } from '../../../src/server/common/quest-record.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { QUESTS_GuidListAdd113c } from '../../../src/server/game/k2-items-tc-w1-113c.ts'
import { QUESTS_RefreshInventoryQuestItems_6FC54760_113c } from '../../../src/server/game/k2-laneK-0x6fc5-w1-113c.ts'
import { CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c } from '../../../src/server/game/k2-w14b1-113c.ts'
import {
  C2S_HandlePacket1C_ShrineOrOrificeItemAction_6FCF0E90_113c,
  OBJ_HandleShrineOrOrificeItemAction_6FC8E680_113c,
} from '../../../src/server/game/k2-w16b1-113c.ts'
import {
  OBJ_OperateShrine_6FC8DA00_113c,
  OBJ_RollAndDispatchObjectEffectTable_6FC89E50_113c,
} from '../../../src/server/game/k2-w3b7-113c.ts'
import { SKILLS_ForEachUnitInSearchRadius_6FCBEEB0_113c } from '../../../src/server/game/k2-w4b6-113c.ts'
import { ACT4Q1_OnNpcMessage_6FCDA5E0_113c } from '../../../src/server/game/k2-w8b2-113c.ts'
import { installK4QuestReplay113c } from '../../../src/server/game/k4-quest-replay-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ItemDataStrc,
  D2ItemsTxt_SIZE,
  D2ItemTypesTxt_SIZE,
  D2LevelsTxt_SIZE,
  D2MonStats2Txt_SIZE,
  D2MonStatsTxt_SIZE,
  D2RoomExStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  SGPT_ITEMS_TXT_COUNT_VA,
  SGPT_ITEMS_TXT_PTR_VA,
} from '../../../src/server/tables/datatbls-113c.ts'
import { SG_ITEM_DATATABLES_VA_113C } from '../../../src/server/tables/item-tbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server-host/d2gs-kernel-bridge-113c.ts'

const REAL_WINE_IS_BAD_CODE_PTR_VA = 0x7c809f83
const REAL_PE_IAT_THUNK_RVA = 0x000fe2e2

interface TestWorld {
  m: SparseMemory113c
  pGame: number
  pRoom: number
  pDataTables: number
  pObjectsTxtBase: number
  pItemsTxt: number
}

function createStage4World(): TestWorld {
  const m = new SparseMemory113c()
  const pDataTables = m.alloc(0x1000)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, D2COMMON_SGPT_DATATABLES_VA_113C)

  const pBitMasks = m.alloc(128)
  for (let i = 0; i < 32; i++) m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)
  m.setU32(D2GAME_IAT_GDW_BITMASKS_VA_113C, pBitMasks)

  const pItemStatCostTxt = m.alloc(360 * 0x144)
  m.setU32((pDataTables + 0xbcc) >>> 0, pItemStatCostTxt)
  m.setU32((pDataTables + 0xbd4) >>> 0, 360)

  const pItemsTxt = m.alloc(128 * D2ItemsTxt_SIZE)
  m.setU32(SGPT_ITEMS_TXT_PTR_VA, pItemsTxt)
  m.setU32(SGPT_ITEMS_TXT_COUNT_VA, 128)
  m.setU32((pDataTables + 0xcd8) >>> 0, pItemsTxt)
  m.setU32((pDataTables + 0xce0) >>> 0, 128)
  m.setU32(SG_ITEM_DATATABLES_VA_113C, 128)

  const pItemTypesTxt = m.alloc(16 * D2ItemTypesTxt_SIZE)
  const pItemTypesEquiv = m.alloc(16 * 4)
  for (let i = 0; i < 16; i++) m.setU32((pItemTypesEquiv + i * 4) >>> 0, (1 << i) >>> 0)
  m.setU32((pDataTables + 0xbf8) >>> 0, pItemTypesTxt)
  m.setU32((pDataTables + 0xbfc) >>> 0, 16)
  m.setU32((pDataTables + 0xc00) >>> 0, 1)
  m.setU32((pDataTables + 0xc04) >>> 0, pItemTypesEquiv)
  m.setU32((pDataTables + 0xcf8) >>> 0, pItemTypesTxt)
  m.setU32((pDataTables + 0xcfc) >>> 0, 16)

  const pObjectsTxtBase = m.alloc(256 * 0x1c0)
  m.setU32((pDataTables + 0xc20) >>> 0, pObjectsTxtBase)
  m.setU32((pDataTables + 0xc24) >>> 0, 256)
  m.setU32(0x6fdf0b94, pObjectsTxtBase)
  m.setU32(0x6fdf0b98, 256)

  const pZeroStateMask = m.alloc(0x40)
  for (let off = 0xdc; off <= 0x160; off += 4) {
    m.setU32((pDataTables + off) >>> 0, pZeroStateMask)
  }

  const pLevelsTxt = m.alloc(16 * D2LevelsTxt_SIZE)
  m.setU32((pDataTables + 0xc58) >>> 0, pLevelsTxt)
  m.setU32((pDataTables + 0xc5c) >>> 0, 16)

  const pMonStatsTxt = m.alloc(16 * D2MonStatsTxt_SIZE)
  const pMonStats2Txt = m.alloc(16 * D2MonStats2Txt_SIZE)
  m.setU32((pDataTables + 0xa78) >>> 0, pMonStatsTxt)
  m.setU32((pDataTables + 0xa80) >>> 0, 16)
  m.setU32((pDataTables + 0xa94) >>> 0, pMonStats2Txt)
  m.setU32((pDataTables + 0xa9c) >>> 0, 16)

  const pMissilesTxt = m.alloc(0x160 * 0x1a4)
  m.setU32((pDataTables + 0xb64) >>> 0, pMissilesTxt)
  m.setU32((pDataTables + 0xb6c) >>> 0, 0x160)
  // Missile 0x152 range for 0x6FCE9CB0 timer delay calculation
  m.setU16((pMissilesTxt + 0x22a88 + 0x96) >>> 0, 0x73)

  // Hydrate D2Game.dll static 0x6FD27D50 object effect table (21 slots, count=0x15 @ 0x6FD27E4C)
  m.setU32(0x6fd27e4c, 21)
  const tableEntries: ReadonlyArray<readonly [number, number, number]> = [
    [0x6fc89730, 100, 1], // 0
    [0x6fc89730, 100, 1], // 1
    [0x6fc89730, 100, 2], // 2
    [0x6fc89710, 5, 1], // 3
    [0x6fc89710, 10, 1], // 4
    [0x6fc89710, 15, 1], // 5
    [0x6fc896f0, 5, 1], // 6
    [0x6fc896f0, 10, 1], // 7
    [0x6fc896f0, 15, 1], // 8
    [0x6fc896d0, 5, 1], // 9
    [0x6fc896d0, 10, 1], // 10
    [0x6fc896d0, 15, 1], // 11
    [0x6fc896b0, 5, 1], // 12
    [0x6fc896b0, 10, 1], // 13
    [0x6fc896b0, 15, 1], // 14
    [0x6fc89670, 100, 1], // 15
    [0x6fc89670, 100, 1], // 16
    [0x6fc89670, 100, 2], // 17
    [0x6fc89650, 3, 1], // 18
    [0x6fc89650, 6, 1], // 19
    [0x6fc89650, 10, 1], // 20
  ]
  for (let i = 0; i < tableEntries.length; i++) {
    const [pfn, chance, arg] = tableEntries[i]!
    const addr = (0x6fd27d50 + i * 12) >>> 0
    m.setU32(addr, pfn)
    m.setU32((addr + 4) >>> 0, chance)
    m.setU32((addr + 8) >>> 0, arg)
  }

  // Hydrate D2Game .rdata format string for 0x6FC8DA00 hover text
  const fmtStr = '%d'
  for (let i = 0; i <= fmtStr.length; i++) {
    m.setU8((0x6fd1bdb4 + i) >>> 0, i < fmtStr.length ? fmtStr.charCodeAt(i) : 0)
  }
  m.setU32(0x6fd31c18, 0)
  m.setU32(0x6fd31c20, 0)
  m.setU32(0x6fd31c3c, 0)
  m.setU32(0x6fd18d10, 1000)

  const pGame = m.alloc(0x2000)
  m.setU32((pGame + 0xa8) >>> 0, 100)
  EVENT_InitTimerQueue113c(m, pGame)

  const pAct = m.alloc(0x100)
  const pDrlg = m.alloc(0x400)
  const pLevel = m.alloc(0x240)
  const pRoom = m.alloc(0x100)
  const pRoomEx = m.alloc(0x120)
  const ppAdjRooms = m.alloc(8)
  m.setU32((pAct + 0x0c) >>> 0, pDrlg)
  m.setU32((pAct + 0x10) >>> 0, pRoom)
  const pWarpEntry = m.alloc(0x40)
  m.setU32(pWarpEntry, 1) // nLevelId = 1
  m.setU32((pDrlg + 0x90) >>> 0, pWarpEntry)
  m.setU32((pLevel + 0x00) >>> 0, pDrlg)
  m.setU32((pLevel + 0x1b4) >>> 0, pDrlg)
  m.setU32((pLevel + 0x1d0) >>> 0, 1) // Rogue Encampment
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.setU32(ppAdjRooms, pRoom)
  m.setU32((pRoom + 0x00) >>> 0, ppAdjRooms)
  m.setU32((pRoom + 0x10) >>> 0, pRoomEx)
  m.setU32((pRoom + 0x24) >>> 0, 1)
  m.setU32((pRoom + 0x2c) >>> 0, pAct)
  m.setU32((pRoom + 0x4c) >>> 0, 100)
  m.setU32((pRoom + 0x50) >>> 0, 100)
  m.setU32((pRoom + 0x54) >>> 0, 40)
  m.setU32((pRoom + 0x58) >>> 0, 40)
  m.setU32((pGame + 0xbc) >>> 0, pAct)

  return { m, pGame, pRoom, pDataTables, pObjectsTxtBase, pItemsTxt }
}

function createPlayerUnit(
  w: TestWorld,
  guid: number,
  clientId: number,
  x = 110,
  y = 110,
): { pPlayer: number; pPlayerData: number; pClient: number; pInv: number; pQuestRecord: number } {
  const { m, pGame, pRoom } = w
  const pPlayer = m.alloc(0x100)
  const pPlayerData = m.alloc(0x180)
  const pClient = m.alloc(0x520)
  const pPath = m.alloc(0x80)
  const pQuestRecord = QUESTRECORD_AllocRecord113c(m, 0) >>> 0

  m.setU32(pPlayer, 0) // UNIT_PLAYER
  m.setU32((pPlayer + 0x04) >>> 0, 1) // Sorceress
  m.setU32((pPlayer + 0x0c) >>> 0, guid >>> 0)
  m.setU32((pPlayer + 0x14) >>> 0, pPlayerData)
  m.setU32((pPlayer + 0x2c) >>> 0, pPath)
  const pInv = INVENTORY_AllocInventory113c(m, 0, pPlayer) >>> 0
  m.setU32((pPlayer + 0x60) >>> 0, pInv)
  m.setU32((pPlayer + 0x80) >>> 0, pGame)

  m.setU32((pPath + 0x00) >>> 0, (x << 16) >>> 0)
  m.setU32((pPath + 0x04) >>> 0, (y << 16) >>> 0)
  m.setU16((pPath + 0x02) >>> 0, x & 0xffff)
  m.setU16((pPath + 0x06) >>> 0, y & 0xffff)
  m.setU32((pPath + 0x1c) >>> 0, pRoom)

  m.setU32((pPlayerData + 0x10) >>> 0, pQuestRecord)
  m.setU32((pPlayerData + 0x9c) >>> 0, pClient)

  m.setU32(pClient, clientId >>> 0)
  m.setU32((pClient + 0x04) >>> 0, 4) // dwClientState = 4 (ingame)
  m.setU32((pClient + 0x16c) >>> 0, 0) // dwUnitType = player
  m.setU32((pClient + 0x170) >>> 0, guid >>> 0) // dwUnitGUID
  m.setU32((pClient + 0x174) >>> 0, pPlayer)
  m.setU32((pClient + 0x1a8) >>> 0, pGame)
  // Link pClient onto pGame->pClientList (+0x88)
  const prevHead = m.u32((pGame + 0x88) >>> 0) >>> 0
  m.setU32((pClient + 0x4a8) >>> 0, prevHead)
  m.setU32((pGame + 0x88) >>> 0, pClient)
  m.setU32((pGame + 0x8c) >>> 0, (m.u32((pGame + 0x8c) >>> 0) + 1) >>> 0)

  STATLIST_CreateEx113c(m, pPlayer, 0x80000000, pGame)
  SUNIT_InsertServerUnit113c(m, pGame, pPlayer)
  return { pPlayer, pPlayerData, pClient, pInv, pQuestRecord }
}

function createObjectUnit(
  w: TestWorld,
  classId: number,
  guid: number,
  x = 112,
  y = 110,
): { pObject: number; pObjData: number; pObjPath: number } {
  const { m, pGame, pRoom, pObjectsTxtBase } = w
  const pObject = m.alloc(0x100)
  const pObjData = m.alloc(0x40)
  const pObjPath = m.alloc(0x40)
  const pObjTxt = (pObjectsTxtBase + classId * 0x1c0) >>> 0

  m.setU32(pObject, 2) // UNIT_OBJECT
  m.setU32((pObject + 0x04) >>> 0, classId >>> 0)
  m.setU32((pObject + 0x0c) >>> 0, guid >>> 0)
  m.setU32((pObject + 0x10) >>> 0, 0)
  m.setU32((pObject + 0x14) >>> 0, pObjData)
  m.setU32((pObject + 0x2c) >>> 0, pObjPath)
  m.setU32((pObject + 0x80) >>> 0, pGame)
  m.setU32(pObjData, pObjTxt)
  m.setU32((pObjPath + 0x00) >>> 0, pRoom)
  m.setU32((pObjPath + 0x0c) >>> 0, x >>> 0)
  m.setU32((pObjPath + 0x10) >>> 0, y >>> 0)

  STATLIST_CreateEx113c(m, pObject, 0x80000000, pGame)
  SUNIT_InsertServerUnit113c(m, pGame, pObject)
  return { pObject, pObjData, pObjPath }
}

function createCursorItem(
  w: TestWorld,
  pInv: number,
  classId: number,
  guid: number,
  fourCC: number,
  effectSlotIdx: number,
): number {
  const { m, pGame, pItemsTxt } = w
  const pRow = (pItemsTxt + classId * D2ItemsTxt_SIZE) >>> 0
  m.setU32((pRow + 0x80) >>> 0, fourCC >>> 0)
  m.setU8((pRow + 0x122) >>> 0, effectSlotIdx & 0xff)

  const pItem = m.alloc(0x100)
  const pItemData = m.alloc(0x80)
  const pItemPath = m.alloc(0x40)
  m.setU32(pItem, 4) // UNIT_ITEM
  m.setU32((pItem + 0x04) >>> 0, classId >>> 0)
  m.setU32((pItem + 0x0c) >>> 0, guid >>> 0)
  m.setU32((pItem + 0x10) >>> 0, 4) // IMODE_ONCURSOR
  m.setU32((pItem + 0x14) >>> 0, pItemData)
  m.setU32((pItem + 0x2c) >>> 0, pItemPath)
  m.setU32((pItem + 0x80) >>> 0, pGame)
  INVENTORY_SetCursorItem113c(m, pInv, pItem)
  SUNIT_InsertServerUnit113c(m, pGame, pItem)
  return pItem
}

function addInventoryQuestItem(
  w: TestWorld,
  pInv: number,
  classId: number,
  guid: number,
  fourCC: number,
  nQuestByte: number,
): number {
  const { m, pGame, pItemsTxt } = w
  const pRow = (pItemsTxt + classId * D2ItemsTxt_SIZE) >>> 0
  m.setU32((pRow + 0x80) >>> 0, fourCC >>> 0)
  m.setU8((pRow + 0x12a) >>> 0, nQuestByte & 0xff)

  const pItem = m.alloc(0x100)
  const pItemData = m.alloc(0x80)
  const pItemPath = m.alloc(0x40)
  m.setU32(pItem, 4) // UNIT_ITEM
  m.setU32((pItem + 0x04) >>> 0, classId >>> 0)
  m.setU32((pItem + 0x0c) >>> 0, guid >>> 0)
  m.setU32((pItem + 0x10) >>> 0, 0) // IMODE_STORED
  m.setU32((pItem + 0x14) >>> 0, pItemData)
  m.setU32((pItem + 0x2c) >>> 0, pItemPath)
  m.setU32((pItem + 0x80) >>> 0, pGame)

  const prevFirst = m.u32((pInv + 0x0c) >>> 0) >>> 0
  const extraOff = D2ItemDataStrc.pExtraOwnerInventory.off
  m.setU32((pItemData + extraOff + 0x00) >>> 0, pInv) // pOwnerInventory
  m.setU32((pItemData + extraOff + 0x04) >>> 0, 0) // pPrevItem
  m.setU32((pItemData + extraOff + 0x08) >>> 0, prevFirst) // pNextItem
  if (prevFirst !== 0) {
    const prevFirstData = m.u32((prevFirst + 0x14) >>> 0) >>> 0
    m.setU32((prevFirstData + extraOff + 0x04) >>> 0, pItem)
  } else {
    m.setU32((pInv + 0x10) >>> 0, pItem) // pLastItem
  }
  m.setU32((pInv + 0x0c) >>> 0, pItem)
  SUNIT_InsertServerUnit113c(m, pGame, pItem)
  return pItem
}

function makeC2sPacket44(m: SparseMemory113c, objGuid: number, itemGuid: number, subAction: number): number {
  const pPkt = m.alloc(0x18)
  m.setU8(pPkt, 0x44)
  m.setU32((pPkt + 1) >>> 0, 2)
  m.setU32((pPkt + 5) >>> 0, objGuid >>> 0)
  m.setU32((pPkt + 9) >>> 0, itemGuid >>> 0)
  m.setU16((pPkt + 13) >>> 0, subAction & 0xffff)
  m.setU16((pPkt + 15) >>> 0, 0)
  return pPkt
}

describe('Direction 2 Server Stage 4 P0 Fixes (#2158, #2159, #2164)', () => {
  describe('#2158: C2S 0x44 -> 0x6FC8E680 -> 0x6FC89E50 unit contract & IsBadCodePtr IAT sweep', () => {
    it('passes pPlayer (not pObject) on C2S 0x44 across 0x6FC89650 / 0x6FC89670 / 0x6FC89730 with real PE/Wine IAT at 0x6FD18D14', () => {
      const w = createStage4World()
      const { m, pGame } = w
      // Populate IAT slot 0x6FD18D14 with realistic non-zero Wine KERNEL32!IsBadCodePtr VA
      m.setU32(0x6fd18d14, REAL_WINE_IS_BAD_CODE_PTR_VA)

      const { pPlayer, pInv } = createPlayerUnit(w, 1001, 1, 110, 110)
      const { pObject } = createObjectUnit(w, 25, 2001, 112, 110)

      // Initialize player & object stats and distinguishable RNG seeds
      STATLIST_SetUnitStat113c(m, pPlayer, 5, 1, 0) // skill pts = 1
      STATLIST_SetUnitStat113c(m, pPlayer, 6, 40 << 8, 0) // hp = 40
      STATLIST_SetUnitStat113c(m, pPlayer, 7, 50 << 8, 0) // maxhp = 50
      STATLIST_SetUnitStat113c(m, pPlayer, 8, 20 << 8, 0) // mana = 20
      STATLIST_SetUnitStat113c(m, pPlayer, 9, 30 << 8, 0) // maxmana = 30
      STATLIST_SetUnitStat113c(m, pObject, 5, 0, 0)
      STATLIST_SetUnitStat113c(m, pObject, 7, 0, 0)
      STATLIST_SetUnitStat113c(m, pObject, 9, 0, 0)

      // Seed pPlayer so stepSeed64 yields newLo = 1 (1 % 100 = 1 < 3 for slot 18)
      m.setU32((pPlayer + 0x20) >>> 0, 0)
      m.setU32((pPlayer + 0x24) >>> 0, 1)
      m.setU32((pObject + 0x20) >>> 0, 0x11112222)
      m.setU32((pObject + 0x24) >>> 0, 0x33334444)

      // (a) Slot 18 -> 0x6FC89650 (+1 skill point)
      createCursorItem(w, pInv, 10, 3001, 0x20736b73, 18)
      const pktSkill = makeC2sPacket44(m, 2001, 3001, 3)
      beginVaTrace113c()
      const rc1 = C2S_HandlePacket1C_ShrineOrOrificeItemAction_6FCF0E90_113c(m, pGame, pPlayer, pktSkill, 0x11)
      const hits1 = endVaTrace113c()
      expect(rc1).toBe(0)
      expect(hits1.has('D2Game:0x6FC8E680')).toBe(true)
      expect(hits1.has('D2Game:0x6FC89E50')).toBe(true)
      expect(hits1.has('D2Game:0x6FC89650')).toBe(true)
      // pPlayer seed stepped; pObject seed UNCHANGED
      expect(m.u32((pPlayer + 0x20) >>> 0)).toBe(1)
      expect(m.u32((pPlayer + 0x24) >>> 0)).toBe(0)
      expect(m.u32((pObject + 0x20) >>> 0)).toBe(0x11112222)
      expect(m.u32((pObject + 0x24) >>> 0)).toBe(0x33334444)
      // Stat 5 granted to pPlayer, NOT pObject
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 5, 0)).toBe(2)
      expect(STATLIST_GetUnitStat113c(m, pObject, 5, 0)).toBe(0)

      // (b) Slot 17 -> 0x6FC89670 (+2 max & current life << 8) with PE IAT thunk RVA
      m.setU32(0x6fd18d14, REAL_PE_IAT_THUNK_RVA)
      createCursorItem(w, pInv, 11, 3002, 0x20687073, 17)
      const pktLife = makeC2sPacket44(m, 2001, 3002, 3)
      beginVaTrace113c()
      const rc2 = C2S_HandlePacket1C_ShrineOrOrificeItemAction_6FCF0E90_113c(m, pGame, pPlayer, pktLife, 0x11)
      const hits2 = endVaTrace113c()
      expect(rc2).toBe(0)
      expect(hits2.has('D2Game:0x6FC89670')).toBe(true)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0)).toBe(52 << 8)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 7, 0)).toBe(52 << 8)
      expect(STATLIST_GetUnitStat113c(m, pObject, 7, 0)).toBe(0)

      // (c) Slot 2 -> 0x6FC89730 (+2 max & current mana << 8)
      createCursorItem(w, pInv, 12, 3003, 0x206d7073, 2)
      const pktMana = makeC2sPacket44(m, 2001, 3003, 3)
      beginVaTrace113c()
      const rc3 = C2S_HandlePacket1C_ShrineOrOrificeItemAction_6FCF0E90_113c(m, pGame, pPlayer, pktMana, 0x11)
      const hits3 = endVaTrace113c()
      expect(rc3).toBe(0)
      expect(hits3.has('D2Game:0x6FC89730')).toBe(true)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0)).toBe(32 << 8)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 9, 0)).toBe(32 << 8)
      expect(STATLIST_GetUnitStat113c(m, pObject, 9, 0)).toBe(0)
      // pObject seed STILL untouched across all 3 C2S 0x44 calls
      expect(m.u32((pObject + 0x20) >>> 0)).toBe(0x11112222)
      expect(m.u32((pObject + 0x24) >>> 0)).toBe(0x33334444)
    })

    it('0x6FC8E680 Horadric Staff Orifice (0x98) forwards pObject to 0x6FCE9CB0', () => {
      const w = createStage4World()
      const { m, pGame } = w
      const { pPlayer, pInv } = createPlayerUnit(w, 1010, 1, 110, 110)
      const { pObject: pOrifice } = createObjectUnit(w, 0x98, 2010, 112, 110)

      // Set up minimal quest 0x0D node so 0x6FCE9CB0 sets state flags and updates orifice mode
      const pQuestCtrl = m.alloc(0x24)
      const pQuest0D = m.alloc(0x100)
      const pState0D = m.alloc(0x40)
      m.setU32((pGame + 0x10f4) >>> 0, pQuestCtrl)
      m.setU32(pQuestCtrl, pQuest0D)
      m.setU32(pQuest0D, 0x0d)
      m.setU32((pQuest0D + 0x04) >>> 0, pGame)
      m.setU32((pQuest0D + 0x18) >>> 0, pState0D)

      // Cursor item with FourCC 'hst ' (0x20747368)
      createCursorItem(w, pInv, 20, 3010, 0x20747368, 0)

      beginVaTrace113c()
      const rc = OBJ_HandleShrineOrOrificeItemAction_6FC8E680_113c(m, 3010, 1010, pGame, 2010, 3)
      const hits = endVaTrace113c()
      expect(rc).toBe(1)
      expect(hits.has('D2Game:0x6FCE9CB0')).toBe(true)
      expect(hits.has('D2Game:0x6FC89E50')).toBe(false)
      expect(m.u8((pState0D + 0x0d) >>> 0)).toBe(1)
      expect(m.u8((pState0D + 0x0e) >>> 0)).toBe(1)
      expect(m.u8((pState0D + 0x03) >>> 0)).toBe(1)
      // 0x6FCE9CB0 directly received pOrifice and transitioned its anim mode to 1
      expect(m.u32((pOrifice + 0x10) >>> 0)).toBe(1)
    })

    it('IsBadCodePtr IAT sweep: 0x6FC89E50, 0x6FC8DA00, 0x6FCBEEB0, and 0x6FCDA5E0 accept real IAT pointers and reject NULL/bad/sentinel=1', () => {
      const w = createStage4World()
      const { m, pGame, pRoom } = w
      const { pPlayer, pQuestRecord } = createPlayerUnit(w, 1020, 1, 110, 110)
      STATLIST_SetUnitStat113c(m, pPlayer, 7, 100 << 8, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 6, 20 << 8, 0)

      // 1. 0x6FC89E50: succeeds with real IAT VA, rejects NULL / non-.text / sentinel === 1
      m.setU32(0x6fd18d14, REAL_WINE_IS_BAD_CODE_PTR_VA)
      expect(OBJ_RollAndDispatchObjectEffectTable_6FC89E50_113c(m, 0, pPlayer, pGame)).toBe(1)
      m.setU32(0x6fd18d14, 1)
      expect(() => OBJ_RollAndDispatchObjectEffectTable_6FC89E50_113c(m, 0, pPlayer, pGame)).toThrow(
        D2CommonAssertError,
      )
      m.setU32(0x6fd18d14, REAL_PE_IAT_THUNK_RVA)
      m.setU32((0x6fd27d50 + 19 * 12) >>> 0, 0x00001234)
      m.setU32((0x6fd27d50 + 19 * 12 + 4) >>> 0, 100)
      expect(() => OBJ_RollAndDispatchObjectEffectTable_6FC89E50_113c(m, 19, pPlayer, pGame)).toThrow(
        D2CommonAssertError,
      )
      m.setU32((0x6fd27d50 + 19 * 12) >>> 0, 0)
      expect(() => OBJ_RollAndDispatchObjectEffectTable_6FC89E50_113c(m, 19, pPlayer, pGame)).toThrow(
        D2CommonAssertError,
      )

      // 2. 0x6FC8DA00 (shrine dispatcher): succeeds with real IAT VA, rejects sentinel === 1 & bad ptr
      const { pObject: pShrine, pObjData } = createObjectUnit(w, 30, 2020, 112, 110)
      const pShrineTxt = m.alloc(0x40)
      m.setU8((pObjData + 0x04) >>> 0, 5)
      m.setU32((pObjData + 0x08) >>> 0, pShrineTxt)
      m.setU8(pShrineTxt, 2)
      m.setU32(0x6fd27d4c, 24)
      m.setU32((0x6fd1a5f8 + 2 * 12) >>> 0, 0x6fc898a0) // health recharge shrine
      const pOpArgs = m.alloc(0x20)
      m.setU32(pOpArgs, pGame)
      m.setU32((pOpArgs + 0x04) >>> 0, pShrine)
      m.setU32((pOpArgs + 0x08) >>> 0, pPlayer)
      m.setU32((pOpArgs + 0x10) >>> 0, 30)

      m.setU32(0x6fd18d14, REAL_WINE_IS_BAD_CODE_PTR_VA)
      beginVaTrace113c()
      expect(OBJ_OperateShrine_6FC8DA00_113c(m, pOpArgs)).toBe(1)
      const shrineHits = endVaTrace113c()
      expect(shrineHits.has('D2Game:0x6FC8DA00')).toBe(true)
      expect(shrineHits.has('D2Game:0x6FC898A0')).toBe(true)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0)).toBe(100 << 8)

      // Reset shrine mode & verify sentinel === 1 throws 0xA5D
      m.setU32((pObjData + 0x0c) >>> 0, 0)
      m.setU32((pShrine + 0x10) >>> 0, 0)
      m.setU32(0x6fd18d14, 1)
      expect(() => OBJ_OperateShrine_6FC8DA00_113c(m, pOpArgs)).toThrow(D2CommonAssertError)

      // Bad non-.text shrine handler VA throws 0xA5D even with real IAT VA
      m.setU32((pObjData + 0x0c) >>> 0, 0)
      m.setU32((pShrine + 0x10) >>> 0, 0)
      m.setU32(0x6fd18d14, REAL_PE_IAT_THUNK_RVA)
      m.setU32((0x6fd1a5f8 + 2 * 12) >>> 0, 0x00001234)
      expect(() => OBJ_OperateShrine_6FC8DA00_113c(m, pOpArgs)).toThrow(D2CommonAssertError)

      // 3. 0x6FCBEEB0: succeeds with real IAT VA, rejects bad ptr / sentinel === 1
      const pSearchSpec = m.alloc(0x28)
      m.setU32((pSearchSpec + 0x00) >>> 0, 0)
      m.setU32((pSearchSpec + 0x04) >>> 0, pPlayer)
      m.setU32((pSearchSpec + 0x0c) >>> 0, 110)
      m.setU32((pSearchSpec + 0x10) >>> 0, 110)
      m.setU32((pSearchSpec + 0x14) >>> 0, 5)
      m.setU32((pSearchSpec + 0x20) >>> 0, 0x6fc2c8d0)
      m.setU32(0x6fd18d14, REAL_WINE_IS_BAD_CODE_PTR_VA)
      expect(() => SKILLS_ForEachUnitInSearchRadius_6FCBEEB0_113c(m, pSearchSpec, pGame)).not.toThrow()
      m.setU32((pSearchSpec + 0x20) >>> 0, 0x00001234)
      expect(() => SKILLS_ForEachUnitInSearchRadius_6FCBEEB0_113c(m, pSearchSpec, pGame)).toThrow(
        D2CommonAssertError,
      )
      m.setU32((pSearchSpec + 0x20) >>> 0, 0x6fc2c8d0)
      m.setU32(0x6fd18d14, 1)
      expect(() => SKILLS_ForEachUnitInSearchRadius_6FCBEEB0_113c(m, pSearchSpec, pGame)).toThrow(
        D2CommonAssertError,
      )

      // 4. 0x6FCDA5E0: succeeds with real IAT VA, rejects bad ptr / sentinel === 1
      const pQuestCtrl4 = m.alloc(0x24)
      const pGlobalFlags4 = QUESTRECORD_AllocRecord113c(m, 0) >>> 0
      m.setU32((pQuestCtrl4 + 0x08) >>> 0, 1) // bInitialized
      m.setU32((pQuestCtrl4 + 0x0c) >>> 0, pGlobalFlags4) // pQuestFlags
      m.setU32((pGame + 0x10f4) >>> 0, pQuestCtrl4)
      const pQuestData = m.alloc(0x100)
      const pQuestExt = m.alloc(0x40)
      const pQuestArg = m.alloc(0x20)
      m.setU32((pQuestData + 0x04) >>> 0, pGame)
      m.setU8((pQuestData + 0x0c) >>> 0, 1)
      m.setU32((pQuestData + 0x18) >>> 0, pQuestExt)
      m.setU32((pQuestData + 0xe0) >>> 0, 0x19)
      m.setU32((pQuestData + 0xf0) >>> 0, 0x6fcd8a70)
      m.setU32(pQuestArg, pGame)
      m.setU32((pQuestArg + 0x0c) >>> 0, pPlayer)
      m.setU16((pQuestArg + 0x14) >>> 0, 0x16f)
      m.setU16((pQuestArg + 0x18) >>> 0, 0x2a4)
      QUESTRECORD_SetQuestState113c(m, pQuestRecord, 0x19, 1)
      QUESTRECORD_SetQuestState113c(m, pQuestRecord, 0x19, 0x0d)
      m.setU32(0x6fd18d14, REAL_WINE_IS_BAD_CODE_PTR_VA)
      expect(() => ACT4Q1_OnNpcMessage_6FCDA5E0_113c(m, pQuestData, pQuestArg)).not.toThrow()
      // Reset state to re-test bad pointer & sentinel === 1
      m.setU8((pQuestData + 0x0c) >>> 0, 1)
      QUESTRECORD_SetQuestState113c(m, pQuestRecord, 0x19, 1)
      QUESTRECORD_SetQuestState113c(m, pQuestRecord, 0x19, 0x0d)
      m.setU32(0x6fd18d14, 1)
      expect(() => ACT4Q1_OnNpcMessage_6FCDA5E0_113c(m, pQuestData, pQuestArg)).toThrow(
        D2CommonAssertError,
      )
      m.setU32(0x6fd18d14, REAL_PE_IAT_THUNK_RVA)
      m.setU8((pQuestData + 0x0c) >>> 0, 1)
      m.setU32((pQuestData + 0xf0) >>> 0, 0x00001234)
      expect(() => ACT4Q1_OnNpcMessage_6FCDA5E0_113c(m, pQuestData, pQuestArg)).toThrow(
        D2CommonAssertError,
      )
      void pRoom
    })
  })

  describe('#2159 + #2164: Live disconnect dispatches all 7 cbIdx 0x09 (+0xC4) and all 26 cbIdx 0x0A (+0xC8) callbacks', () => {
    it('CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c -> 0x6FC54760 (hooks=undefined) dispatches all 7 cbIdx 0x09 handlers without softlock', () => {
      installK4QuestReplay113c()
      const w = createStage4World()
      const { m, pGame } = w
      const { pInv } = createPlayerUnit(w, 4001, 10, 110, 110)
      // Keep a second player in the game to receive quest alerts
      createPlayerUnit(w, 4002, 11, 112, 110)

      // Tree of Inifuss (classId 0x1E) currently stuck in mode 1
      const { pObject: pTree } = createObjectUnit(w, 0x1e, 5001, 115, 110)
      m.setU32((pTree + 0x10) >>> 0, 1)

      const pQuestCtrl = m.alloc(0x24)
      m.setU32((pGame + 0x10f4) >>> 0, pQuestCtrl)

      const allocQuestNode = (nQuestIdx: number, cb9Va: number, extSize = 0x100) => {
        const pQ = m.alloc(0x100)
        const pExt = m.alloc(extSize)
        m.setU32(pQ, nQuestIdx >>> 0)
        m.setU32((pQ + 0x04) >>> 0, pGame)
        m.setU8((pQ + 0x09) >>> 0, 1) // bActive
        m.setU8((pQ + 0x0a) >>> 0, 1) // bNotIntro
        m.setU32((pQ + 0x18) >>> 0, pExt)
        m.setU32((pQ + 0xc4) >>> 0, cb9Va >>> 0)
        const head = m.u32(pQuestCtrl) >>> 0
        m.setU32((pQ + 0xf4) >>> 0, head)
        m.setU32(pQuestCtrl, pQ)
        return { pQ, pExt }
      }

      // 1. A1Q4 (0x6FC854A0, quest idx 4 -> ItemsTxt+0x12A = 5, 'bks ')
      const qA1Q4 = allocQuestNode(4, 0x6fc854a0, 0x100)
      m.setU8((qA1Q4.pQ + 0x0c) >>> 0, 2)
      m.setU32((qA1Q4.pExt + 0x30) >>> 0, 5001) // Tree of Inifuss GUID
      m.setU8((qA1Q4.pExt + 0x47) >>> 0, 1) // tree spawned/activated
      m.setU8((qA1Q4.pExt + 0x4f) >>> 0, 0) // stones not activated yet
      m.setU32((qA1Q4.pExt + 0x7c) >>> 0, 1) // scroll carrier count = 1
      addInventoryQuestItem(w, pInv, 40, 6001, 0x20736b62, 5) // 'bks '

      // 2. A1Q3 (0x6FC836C0, quest idx 3 -> ItemsTxt+0x12A = 4, Horadric Malus 'hdm ')
      const qA1Q3 = allocQuestNode(3, 0x6fc836c0, 0x100)
      m.setU8((qA1Q3.pQ + 0x0c) >>> 0, 2)
      m.setU8((qA1Q3.pExt + 0x01) >>> 0, 1)
      m.setU32((qA1Q3.pExt + 0x98) >>> 0, 2)
      m.setU32((qA1Q3.pExt + 0x9c) >>> 0, 1)
      addInventoryQuestItem(w, pInv, 41, 6002, 0x206d6468, 4) // 'hdm '

      // 3. A4Q2 (0x6FCD87F0, quest idx 24 -> ItemsTxt+0x12A = 25, Hellforge Hammer 'hfh ')
      const qA4Q2 = allocQuestNode(24, 0x6fcd87f0, 0x80)
      m.setU32((qA4Q2.pExt + 0x10) >>> 0, 1)
      addInventoryQuestItem(w, pInv, 42, 6003, 0x20686668, 25) // 'hfh '

      // 4. A2Q2 (0x6FCE23C0, quest idx 10 -> ItemsTxt+0x12A = 11, Staff of Kings 'msf ')
      const qA2Q2 = allocQuestNode(10, 0x6fce23c0, 0x80)
      m.setU32((qA2Q2.pExt + 0x18) >>> 0, 1) // msf count = 1
      m.setU32((qA2Q2.pExt + 0x1c) >>> 0, 0) // hst count = 0
      m.setU8((qA2Q2.pExt + 0x28) >>> 0, 1) // msf acquired flag
      m.setU8((qA2Q2.pExt + 0x2b) >>> 0, 0) // lost latch = 0
      addInventoryQuestItem(w, pInv, 43, 6004, 0x2066736d, 11) // 'msf '

      // 5. A3Q2 (0x6FD02D00, quest idx 19 -> ItemsTxt+0x12A = 20, The Gidbinn 'g33 ')
      const qA3Q2 = allocQuestNode(19, 0x6fd02d00, 0x80)
      m.setU8((qA3Q2.pQ + 0x0c) >>> 0, 2)
      m.setU8((qA3Q2.pExt + 0x00) >>> 0, 1)
      m.setU32((qA3Q2.pExt + 0x1c) >>> 0, 1)
      m.setU8((qA3Q2.pExt + 0x20) >>> 0, 0)
      addInventoryQuestItem(w, pInv, 44, 6005, 0x20333367, 20) // 'g33 '

      // 6. A3Q1 (0x6FD06B20, quest idx 20 -> ItemsTxt+0x12A = 21, Jade Figurine 'j34 ')
      const qA3Q1 = allocQuestNode(20, 0x6fd06b20, 0x80)
      m.setU8((qA3Q1.pQ + 0x0c) >>> 0, 2)
      m.setU32((qA3Q1.pExt + 0x10) >>> 0, 1)
      m.setU8((qA3Q1.pExt + 0x14) >>> 0, 1)
      m.setU8((qA3Q1.pExt + 0x15) >>> 0, 0)
      addInventoryQuestItem(w, pInv, 45, 6006, 0x2034336a, 21) // 'j34 '

      // 7. A3Q4 (0x6FD06FE0, quest idx 17 -> ItemsTxt+0x12A = 18, Lam Esen's Tome 'bbb ')
      const qA3Q4 = allocQuestNode(17, 0x6fd06fe0, 0x80)
      m.setU8((qA3Q4.pQ + 0x0c) >>> 0, 2)
      m.setU32((qA3Q4.pExt + 0x08) >>> 0, 1)
      m.setU8((qA3Q4.pExt + 0x02) >>> 0, 1)
      m.setU8((qA3Q4.pExt + 0x05) >>> 0, 0)
      addInventoryQuestItem(w, pInv, 46, 6007, 0x20626262, 18) // 'bbb '

      // Trigger live client removal via 0x6FC6B7F0 (calls 0x6FC54760 with hooks=undefined!)
      beginVaTrace113c()
      CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c(m, 10, pGame, 0)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FC6B7F0')).toBe(true)
      expect(hits.has('D2Game:0x6FC54760')).toBe(true)
      // All 7 cbIdx 0x09 callbacks fired!
      expect(hits.has('D2Game:0x6FC854A0')).toBe(true)
      expect(hits.has('D2Game:0x6FC84940')).toBe(true)
      expect(hits.has('D2Game:0x6FC836C0')).toBe(true)
      expect(hits.has('D2Game:0x6FCD87F0')).toBe(true)
      expect(hits.has('D2Game:0x6FCE23C0')).toBe(true)
      expect(hits.has('D2Game:0x6FD02D00')).toBe(true)
      expect(hits.has('D2Game:0x6FD06B20')).toBe(true)
      expect(hits.has('D2Game:0x6FD06FE0')).toBe(true)

      // Verify concrete state transitions for all 7 quests:
      // 1. A1Q4: scroll count decremented to 0, quest state = 3, Tree of Inifuss reset mode 1 -> 0!
      expect(m.u32((qA1Q4.pExt + 0x7c) >>> 0)).toBe(0)
      expect(m.u8((qA1Q4.pQ + 0x0c) >>> 0)).toBe(3)
      expect(m.u32((pTree + 0x10) >>> 0)).toBe(0)
      // 2. A1Q3: Malus count 1 -> 0, alert byte = 3
      expect(m.u32((qA1Q3.pExt + 0x9c) >>> 0)).toBe(0)
      expect(m.u8((qA1Q3.pQ + 0x0b) >>> 0)).toBe(3)
      // 3. A4Q2: Hellforge Hammer count 1 -> 0
      expect(m.u32((qA4Q2.pExt + 0x10) >>> 0)).toBe(0)
      // 4. A2Q2: Staff of Kings count 1 -> 0, lost latch = 1
      expect(m.u32((qA2Q2.pExt + 0x18) >>> 0)).toBe(0)
      expect(m.u8((qA2Q2.pExt + 0x2b) >>> 0)).toBe(1)
      // 5. A3Q2: Gidbinn count 1 -> 0, lost flag = 1
      expect(m.u32((qA3Q2.pExt + 0x1c) >>> 0)).toBe(0)
      expect(m.u8((qA3Q2.pExt + 0x20) >>> 0)).toBe(1)
      // 6. A3Q1: Golden Bird count 1 -> 0, lost flag = 1, alert byte = 6
      expect(m.u32((qA3Q1.pExt + 0x10) >>> 0)).toBe(0)
      expect(m.u8((qA3Q1.pExt + 0x15) >>> 0)).toBe(1)
      expect(m.u8((qA3Q1.pQ + 0x0b) >>> 0)).toBe(6)
      // 7. A3Q4: Lam Esen's Tome count 1 -> 0, lost flag = 1, alert byte = 8
      expect(m.u32((qA3Q4.pExt + 0x08) >>> 0)).toBe(0)
      expect(m.u8((qA3Q4.pExt + 0x05) >>> 0)).toBe(1)
      expect(m.u8((qA3Q4.pQ + 0x0b) >>> 0)).toBe(8)
    })

    it('0x6FC54760 -> 0x6FC53CE0 (hooks=undefined) dispatches all 26 cbIdx 0x0A (+0xC8) leave callbacks across Acts 1–5', () => {
      installK4QuestReplay113c()
      const w = createStage4World()
      const { m, pGame } = w
      const { pPlayer, pInv, pQuestRecord } = createPlayerUnit(w, 7001, 20, 110, 110)

      // Add Malah's Potion ('ice ') so 0x6FC78040 decrements pQuestDataEx+0xD8
      addInventoryQuestItem(w, pInv, 50, 7501, 0x20656369, 0) // 'ice ' (nQuestByte=0 -> cb09 skipped, found by 0x6FC78040)

      const pQuestCtrl = m.alloc(0x24)
      m.setU32((pGame + 0x10f4) >>> 0, pQuestCtrl)

      const ALL_CB0A_VAS: readonly number[] = [
        // Act 5 (6)
        0x6fc76fc0, 0x6fc775d0, 0x6fc77a20, 0x6fc78040, 0x6fc782a0, 0x6fc787a0,
        // Act 1 (6)
        0x6fc80a30, 0x6fc811b0, 0x6fc81880, 0x6fc81be0, 0x6fc81f30, 0x6fc82170,
        // Act 4 (2)
        0x6fcd8e60, 0x6fcd94d0,
        // Act 2 (7)
        0x6fce2af0, 0x6fce2f00, 0x6fce3620, 0x6fce3970, 0x6fce3eb0, 0x6fce44d0, 0x6fce4550,
        // Act 3 (5)
        0x6fd02ef0, 0x6fd03390, 0x6fd03960, 0x6fd03b30, 0x6fd05220,
      ]
      expect(ALL_CB0A_VAS.length).toBe(26)

      const nodesByVa = new Map<number, { pQ: number; pExt: number }>()
      for (let i = 0; i < ALL_CB0A_VAS.length; i++) {
        const va = ALL_CB0A_VAS[i]!
        const pQ = m.alloc(0x100)
        const pExt = m.alloc(0x200)
        m.setU32(pQ, i)
        m.setU32((pQ + 0x04) >>> 0, pGame)
        m.setU8((pQ + 0x0a) >>> 0, 1)
        m.setU32((pQ + 0x18) >>> 0, pExt)
        m.setU32((pQ + 0xc8) >>> 0, va >>> 0)
        m.setU32((pQ + 0xe0) >>> 0, 6) // quest record id 6 for 0x6FC540C0
        const head = m.u32(pQuestCtrl) >>> 0
        m.setU32((pQ + 0xf4) >>> 0, head)
        m.setU32(pQuestCtrl, pQ)
        nodesByVa.set(va, { pQ, pExt })
      }

      // Mark quest record 6 bits 0 & 1 so 0x6FC540C0 removes from pQ+0x1C too
      QUESTRECORD_SetQuestState113c(m, pQuestRecord, 6, 0)
      QUESTRECORD_SetQuestState113c(m, pQuestRecord, 6, 1)

      // Populate A1Q6 (0x6FC80A30) GUID lists (+0x00, +0x84, +0x108) and pQ+0x1C with leaving GUID 7001 and peer GUID 7002
      const a1q6 = nodesByVa.get(0x6fc80a30)!
      QUESTS_GuidListAdd113c(m, (a1q6.pQ + 0x1c) >>> 0, 7001)
      QUESTS_GuidListAdd113c(m, (a1q6.pQ + 0x1c) >>> 0, 7002)
      for (const off of [0x00, 0x84, 0x108]) {
        QUESTS_GuidListAdd113c(m, (a1q6.pExt + off) >>> 0, 7001)
        QUESTS_GuidListAdd113c(m, (a1q6.pExt + off) >>> 0, 7002)
      }

      // Populate Act 5 Q3 (0x6FC78040) GUID lists & Malah's Potion counter (+0xD8 = 1)
      const a5q3 = nodesByVa.get(0x6fc78040)!
      QUESTS_GuidListAdd113c(m, (a5q3.pQ + 0x1c) >>> 0, 7001)
      QUESTS_GuidListAdd113c(m, a5q3.pExt, 7001)
      m.setU32((a5q3.pExt + 0xd8) >>> 0, 1)

      // Populate Act 5 Q2 (0x6FC782A0) and Act 5 Q5 (0x6FC76FC0) GUID lists
      const a5q2 = nodesByVa.get(0x6fc782a0)!
      QUESTS_GuidListAdd113c(m, (a5q2.pQ + 0x1c) >>> 0, 7001)
      QUESTS_GuidListAdd113c(m, a5q2.pExt, 7001)
      const a5q5 = nodesByVa.get(0x6fc76fc0)!
      QUESTS_GuidListAdd113c(m, (a5q5.pQ + 0x1c) >>> 0, 7001)
      QUESTS_GuidListAdd113c(m, a5q5.pExt, 7001)

      beginVaTrace113c()
      QUESTS_RefreshInventoryQuestItems_6FC54760_113c(m, pPlayer, pGame)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FC54760')).toBe(true)
      expect(hits.has('D2Game:0x6FC53CE0')).toBe(true)
      expect(hits.has('D2Game:0x6FC540C0')).toBe(true)
      for (const va of ALL_CB0A_VAS) {
        expect(hits.has(`D2Game:0x${va.toString(16).toUpperCase()}`)).toBe(true)
      }

      // Verify A1Q6 (0x6FC80A30) purged 7001 from pQ+0x1C and all 3 pExt lists while preserving 7002
      expect(m.u16((a1q6.pQ + 0x1c + 0x80) >>> 0)).toBe(1)
      expect(m.u32((a1q6.pQ + 0x1c) >>> 0)).toBe(7002)
      for (const off of [0x00, 0x84, 0x108]) {
        expect(m.u16((a1q6.pExt + off + 0x80) >>> 0)).toBe(1)
        expect(m.u32((a1q6.pExt + off) >>> 0)).toBe(7002)
      }

      // Verify Act 5 Q3 (0x6FC78040) removed GUID 7001 and decremented 'ice ' counter 1 -> 0
      expect(m.u16((a5q3.pQ + 0x1c + 0x80) >>> 0)).toBe(0)
      expect(m.u16((a5q3.pExt + 0x80) >>> 0)).toBe(0)
      expect(m.u32((a5q3.pExt + 0xd8) >>> 0)).toBe(0)

      // Verify Act 5 Q2 (0x6FC782A0) and Q5 (0x6FC76FC0) removed GUID 7001
      expect(m.u16((a5q2.pQ + 0x1c + 0x80) >>> 0)).toBe(0)
      expect(m.u16((a5q2.pExt + 0x80) >>> 0)).toBe(0)
      expect(m.u16((a5q5.pQ + 0x1c + 0x80) >>> 0)).toBe(0)
      expect(m.u16((a5q5.pExt + 0x80) >>> 0)).toBe(0)
    })

    it('live D2gsKernelBridge113c multiplayer disconnect (C2S 0x69 -> unlinkClientFromGame) runs 0x6FC54760, 0x6FC854A0, and 0x6FC80A30', () => {
      const bridge = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5040,
        spawnY: 5040,
      })

      const bootClient = (clientId: number, charName: string) => {
        const handle = bridge.registerHeadlessClient(clientId, { defaultCharClass: 1 })
        bridge.feedC2SPacket(
          clientId,
          encodeC2sGameLogon({
            gameHash: 0x21592164,
            gameToken: clientId,
            charClass: 1,
            versionByte: 0x0d,
            charName,
          }),
        )
        bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
        bridge.stepFrame()
        bridge.stepFrame()
        bridge.drainUncompressedS2CPackets(clientId)
        return handle
      }

      const h1 = bootClient(1, 'CarrierOne')
      const h2 = bootClient(2, 'WatcherTwo')
      const pPlayer1 = h1.getPlayerPtr()
      const pPlayer2 = h2.getPlayerPtr()
      expect(pPlayer1).not.toBe(0)
      expect(pPlayer2).not.toBe(0)

      const m = bridge.m
      const pGame = bridge.pGame
      const guid1 = m.u32((pPlayer1 + 0x0c) >>> 0) >>> 0
      const guid2 = m.u32((pPlayer2 + 0x0c) >>> 0) >>> 0

      // Locate A1Q4 (questNo = 4) and A1Q6 (questNo = 6) in live pGame->pQuestControl
      const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
      expect(pQuestCtrl).not.toBe(0)
      let pQuestA1Q4 = 0
      let pQuestA1Q6 = 0
      let pCurQ = m.u32(pQuestCtrl) >>> 0
      while (pCurQ !== 0) {
        const qNo = m.u32(pCurQ) >>> 0
        if (qNo === 4) pQuestA1Q4 = pCurQ
        if (qNo === 6) pQuestA1Q6 = pCurQ
        pCurQ = m.u32((pCurQ + 0xf4) >>> 0) >>> 0
      }
      expect(pQuestA1Q4).not.toBe(0)
      expect(pQuestA1Q6).not.toBe(0)

      // Spawn a Tree of Inifuss (classId 0x1E) in mode 1 and wire A1Q4 state + Scroll of Inifuss in Player 1 inventory
      const pTree = m.alloc(0x100)
      const pTreeData = m.alloc(0x40)
      const pTreePath = m.alloc(0x40)
      const treeGuid = 0x55aa1001
      m.setU32(pTree, 2)
      m.setU32((pTree + 0x04) >>> 0, 0x1e)
      m.setU32((pTree + 0x0c) >>> 0, treeGuid)
      m.setU32((pTree + 0x10) >>> 0, 1) // stuck in mode 1
      m.setU32((pTree + 0x14) >>> 0, pTreeData)
      m.setU32((pTree + 0x2c) >>> 0, pTreePath)
      m.setU32((pTree + 0x80) >>> 0, pGame)
      SUNIT_InsertServerUnit113c(m, pGame, pTree)

      const pA1Q4Ext = m.u32((pQuestA1Q4 + 0x18) >>> 0) >>> 0
      expect(pA1Q4Ext).not.toBe(0)
      m.setU8((pQuestA1Q4 + 0x09) >>> 0, 1)
      m.setU8((pQuestA1Q4 + 0x0c) >>> 0, 2)
      m.setU32((pQuestA1Q4 + 0xc4) >>> 0, 0x6fc854a0)
      m.setU32((pA1Q4Ext + 0x30) >>> 0, treeGuid)
      m.setU8((pA1Q4Ext + 0x47) >>> 0, 1)
      m.setU8((pA1Q4Ext + 0x4f) >>> 0, 0)
      m.setU32((pA1Q4Ext + 0x7c) >>> 0, 1)

      // Place Scroll of Inifuss ('bks ', nQuestByte = 5 -> questNo 4) into Player 1's inventory
      const pItemsTxt = m.u32(SGPT_ITEMS_TXT_PTR_VA) >>> 0
      const itemCount = m.u32(SGPT_ITEMS_TXT_COUNT_VA) >>> 0
      let bksClassId = -1
      for (let i = 0; i < itemCount; i++) {
        if (m.u32((pItemsTxt + i * D2ItemsTxt_SIZE + 0x80) >>> 0) === 0x20736b62) {
          bksClassId = i
          break
        }
      }
      expect(bksClassId).toBeGreaterThanOrEqual(0)
      // Ensure ItemsTxt+0x12A = 5 (Act 1 Q4) for 'bks '
      m.setU8((pItemsTxt + bksClassId * D2ItemsTxt_SIZE + 0x12a) >>> 0, 5)

      const pInv1 = m.u32((pPlayer1 + 0x60) >>> 0) >>> 0
      expect(pInv1).not.toBe(0)
      expect(m.u32(pInv1)).toBe(INVENTORY_SIGNATURE_113C)
      const pScroll = m.alloc(0x100)
      const pScrollData = m.alloc(0x80)
      const pScrollPath = m.alloc(0x20)
      m.setU32(pScroll, 4)
      m.setU32((pScroll + 0x04) >>> 0, bksClassId >>> 0)
      m.setU32((pScroll + 0x0c) >>> 0, 0x55aa2001)
      m.setU32((pScroll + 0x10) >>> 0, 0)
      m.setU32((pScroll + 0x14) >>> 0, pScrollData)
      m.setU32((pScroll + 0x2c) >>> 0, pScrollPath)
      m.setU32((pScroll + 0x80) >>> 0, pGame)
      const prevFirst = m.u32((pInv1 + 0x0c) >>> 0) >>> 0
      m.setU32((pScrollData + 0x5c) >>> 0, pInv1)
      m.setU32((pScrollData + 0x60) >>> 0, 0)
      m.setU32((pScrollData + 0x64) >>> 0, prevFirst)
      if (prevFirst !== 0) {
        const prevData = m.u32((prevFirst + 0x14) >>> 0) >>> 0
        if (prevData !== 0) m.setU32((prevData + 0x60) >>> 0, pScroll)
      } else {
        m.setU32((pInv1 + 0x10) >>> 0, pScroll)
      }
      m.setU32((pInv1 + 0x0c) >>> 0, pScroll)
      m.setU32((pInv1 + 0x28) >>> 0, (m.u32((pInv1 + 0x28) >>> 0) + 1) >>> 0)
      SUNIT_InsertServerUnit113c(m, pGame, pScroll)

      // Wire A1Q6 Andariel-killed +0xC8 = 0x6FC80A30 with both players' GUIDs in +0x00/+0x84/+0x108
      let pA1Q6Ext = m.u32((pQuestA1Q6 + 0x18) >>> 0) >>> 0
      if (pA1Q6Ext === 0) {
        pA1Q6Ext = m.alloc(0x200)
        m.setU32((pQuestA1Q6 + 0x18) >>> 0, pA1Q6Ext)
      }
      m.setU32((pQuestA1Q6 + 0xc8) >>> 0, 0x6fc80a30)
      for (const off of [0x00, 0x84, 0x108]) {
        QUESTS_GuidListAdd113c(m, (pA1Q6Ext + off) >>> 0, guid1)
        QUESTS_GuidListAdd113c(m, (pA1Q6Ext + off) >>> 0, guid2)
      }

      // Disconnect Player 1 via live C2S 0x69 LeaveGame
      beginVaTrace113c()
      bridge.feedC2SPacket(1, new Uint8Array([0x69]))
      bridge.stepFrame()
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FC54760')).toBe(true)
      expect(hits.has('D2Game:0x6FC854A0')).toBe(true)
      expect(hits.has('D2Game:0x6FC84940')).toBe(true)
      expect(hits.has('D2Game:0x6FC80A30')).toBe(true)

      // Tree of Inifuss reset mode 1 -> 0 so WatcherTwo is NOT softlocked!
      expect(m.u32((pA1Q4Ext + 0x7c) >>> 0)).toBe(0)
      expect(m.u32((pTree + 0x10) >>> 0)).toBe(0)

      // A1Q6 GUID lists removed CarrierOne (guid1) while preserving WatcherTwo (guid2)
      for (const off of [0x00, 0x84, 0x108]) {
        expect(m.u16((pA1Q6Ext + off + 0x80) >>> 0)).toBe(1)
        expect(m.u32((pA1Q6Ext + off) >>> 0)).toBe(guid2)
      }

      h1.close()
      h2.close()
    })
  })
})
