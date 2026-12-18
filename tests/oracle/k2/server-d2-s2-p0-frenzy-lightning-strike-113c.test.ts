/**
 * Permanent regression tests for v1.13c D2Game.dll P0 skill defects (#2144, #2145, #2150):
 *
 * 1. `D2Game:0x6FC49600` (Barbarian Frenzy, `SrvDo[9]` @ `0x6FD274CC`), `0x6FC6C870` (Amazon Strafe,
 *    `SrvSt[8]` @ `0x6FD27358`), and `0x6FCC1630` (Bow/Crossbow `SrvSt[1]` @ `0x6FD2733C`):
 *    - `0x6FC99100` (`PLAYER_ConsumeDualHandWeaponQuantity`, `ret 4`, `eax = pPlayer`, `[esp+4] = pGame`)
 *      must be called via 3-arg `PLAYER_ScheduleSkillActionFrameEvents113c(m, pGame, pUnit)` so it snapshots
 *      hand skills (`0x6FC978A0`), checks bodyLoc 4/5 via `0x6FC98DD0`, and restores hand skills (`0x6FC97B20`)
 *      without calling `0x6FC98760` (which wipes Event 6 / Event 7).
 *    - `0x6FC98A90` (`PLAYER_CheckEquippedWeaponsBroken`, `ret 4`, `ebx = pPlayer`, `[esp+4] = pGame`)
 *      must be called with `bCheckBrokenOnly = true` (`0, '1HS', true`) so healthy weapons keep the player's
 *      current animation mode (e.g. `PLRMODE_SEQUENCE = 18` during Frenzy, NOT `PLRMODE_CAST = 10`), while
 *      equipped zero-durability weapons (`pos === 3`, itemType `0x2D`) trigger `0x6FCF5740` teardown and switch
 *      to `PLRMODE_NEUTRAL = 1`.
 *
 * 2. `D2Game:0x6FC6C3A0` (Amazon Lightning Strike, `SrvSt[10]` @ `0x6FD27360`):
 *    - At `0x6FC6C473: push edi; mov DWORD PTR [esp+0x3c], eax`, `pDmg = esp_before + 0x1c = esp_after + 0x20`,
 *      so `[esp+0x3c]` is `pDmg + 0x1C` (`D2DamageStrc.dwLtngDamage`), NOT `pDmg + 0x20` (`dwMagDamage`).
 */
import { describe, expect, it } from 'vitest'
import {
  COMPOSIT_IsUnitUsingBowOrCrossbow113c,
  D2COMMON_WEAPON_CLASS_TABLE_VA_113C,
} from '../../../src/server/common/composit.ts'
import { D2COMMON_GDWBITMASKS_IAT_VA_113C } from '../../../src/server/common/inline-helpers.ts'
import {
  D2COMMON_ITEMS_TXT_COUNT_VA_113C,
  D2COMMON_ITEMS_TXT_PTR_VA_113C,
  INVENTORY_AllocInventory113c,
  ITEM_EXTRA_OFF_113C,
  ITEMS_TXT_STRIDE_113C,
} from '../../../src/server/common/inventory.ts'
import { PATH_SetTargetUnit113c } from '../../../src/server/common/path.ts'
import {
  STATLIST_AllocList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  SKILLS_StartPlayerSkillAnimOrCast113c,
  SUNIT_AreUnitsHostileOrUnaligned113c,
} from '../../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { SUNITDMG_FindCombatDamageData113c } from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SKILLS_SrvSt_MeleeWithSkillElemDamage_6FC6C3A0_113c } from '../../../src/server/game/k2-w3b4-113c.ts'
import {
  SKILLS_SrvDo_ProgressiveChargeDualHit_6FC49600_113c,
  SKILLS_SrvSt_PrepareMultiTargetRangedVolley_6FC6C870_113c,
} from '../../../src/server/game/k2-w6b1-113c.ts'
import { initD2GameGlobalsInMem113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { ensureD2CommonPathGlobals113c } from '../../../src/server/game/tables-bootstrap-113c.ts'
import {
  EVENT_InitTimerQueue113c,
  EVENT_SetEventFull113c,
} from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DamageStrc,
  D2DrlgLevelStrc,
  D2DrlgLevelStrc_SIZE,
  D2DynamicPathStrc,
  D2EventStrc,
  D2InventoryStrc,
  D2ItemsTxt,
  D2LevelsTxt,
  D2LevelsTxt_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  SGPT_ITEMS_TXT_COUNT_VA,
  SGPT_ITEMS_TXT_PTR_VA,
} from '../../../src/server/tables/datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'

const ITEM_TYPE_WEAPON = 0x2d
const ITEM_CLASS_STACKABLE = 1
const ITEM_CLASS_DURABLE_WEAPON = 2
const PLRMODE_NEUTRAL = 1
const PLRMODE_ATTACK1 = 7
const PLRMODE_CAST = 10
const PLRMODE_SEQUENCE = 18

interface TestWorld {
  m: SparseMemory113c
  pGame: number
  pDataTables: number
  pSkillsTxt: number
  pSkillCode: number
  pCharStatsTxt: number
  pItemsTxt: number
  pRoom: number
}

function writeRpnImm32(m: SparseMemory113c, pSkillCode: number, offset: number, val: number): number {
  const addr = (pSkillCode + offset) >>> 0
  m.setU8(addr, 0x09)
  m.setU32((addr + 1) >>> 0, val >>> 0)
  m.setU8((addr + 5) >>> 0, 0x00)
  return offset
}

function createTestWorld(): TestWorld {
  const m = new SparseMemory113c()
  m.fill(0x6fd18000, 0x20000, 0)
  m.fill(0x6fdd6000, 0x20000, 0)

  const pDataTables = m.alloc(0x1000) >>> 0
  initD2GameGlobalsInMem113c(m, pDataTables)
  ensureD2CommonPathGlobals113c(m)
  m.setU32(0x6fde9e1c, pDataTables)
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, m.u32(0x6fd18be0))

  // SkillsTxt
  const skillsCount = 360
  const pSkillsTxt = m.alloc(skillsCount * 0x23c) >>> 0
  m.setU32((pDataTables + 0xb98) >>> 0, pSkillsTxt)
  m.setU32((pDataTables + 0xba0) >>> 0, skillsCount)
  for (let i = 0; i < skillsCount; i++) {
    const rec = (pSkillsTxt + i * 0x23c) >>> 0
    m.setU16(rec, i)
    m.setU32((rec + 0x210) >>> 0, 0xffffffff) // no elem dmg synergy calc by default
  }

  const pSkillCode = m.alloc(0x400) >>> 0
  m.setU32((pDataTables + 0x40) >>> 0, pSkillCode)
  m.setU32((pDataTables + 0x44) >>> 0, 0x400)

  // ItemStatCostTxt
  const iscCount = 400
  const pIscTxt = m.alloc(iscCount * 0x144) >>> 0
  m.setU32((pDataTables + 0xbcc) >>> 0, pIscTxt)
  m.setU32((pDataTables + 0xbd4) >>> 0, iscCount)

  // StatesTxt + state masks
  const statesCount = 200
  const pStatesTxt = m.alloc(statesCount * 0x3c) >>> 0
  m.setU32((pDataTables + 0xbc) >>> 0, pStatesTxt)
  m.setU32((pDataTables + 0xc4) >>> 0, statesCount)
  m.setU32((pDataTables + 0xbb8) >>> 0, pStatesTxt)
  m.setU32((pDataTables + 0xbc0) >>> 0, statesCount)
  const pStateMask = m.alloc(64) >>> 0
  for (let off = 0xc8; off <= 0x178; off += 4) {
    m.setU32((pDataTables + off) >>> 0, pStateMask)
  }

  // CharStatsTxt (classes 0..6)
  const pCharStatsTxt = m.alloc(8 * 0xc4) >>> 0
  m.setU32((pDataTables + 0xbc4) >>> 0, pCharStatsTxt)
  m.setU32((pDataTables + 0xbc8) >>> 0, 8)
  for (let c = 0; c < 7; c++) {
    m.setU32((pCharStatsTxt + c * 0xc4 + 0x4c) >>> 0, 0x20687468) // 'hth '
  }

  // Weapon class code lookup table for COMPOSIT_GetWeaponClassIdFromCode113c
  m.setU32(D2COMMON_WEAPON_CLASS_TABLE_VA_113C, 0x20687468) // 'hth ' -> 0
  m.setU32((D2COMMON_WEAPON_CLASS_TABLE_VA_113C + 4) >>> 0, 0)
  m.setU32((D2COMMON_WEAPON_CLASS_TABLE_VA_113C + 8) >>> 0, 0x20776f62) // 'bow ' -> 1
  m.setU32((D2COMMON_WEAPON_CLASS_TABLE_VA_113C + 12) >>> 0, 1)

  // MonStatsTxt / MonStats2Txt / MonLvlTxt
  const monCount = 64
  const pMonStatsTxt = m.alloc(monCount * 0x1a8) >>> 0
  m.setU32((pDataTables + 0xa78) >>> 0, pMonStatsTxt)
  m.setU32((pDataTables + 0xa80) >>> 0, monCount)
  for (let i = 0; i < monCount; i++) {
    m.setU16((pMonStatsTxt + i * 0x1a8 + 0x06) >>> 0, i)
    m.setU16((pMonStatsTxt + i * 0x1a8 + 0x18) >>> 0, i)
  }
  const pMonStats2Txt = m.alloc(monCount * 0x134) >>> 0
  m.setU32((pDataTables + 0xa90) >>> 0, pMonStats2Txt)
  m.setU32((pDataTables + 0xa98) >>> 0, monCount)
  const pMonLvlTxt = m.alloc(120 * 0x78) >>> 0
  m.setU32((pDataTables + 0xb70) >>> 0, pMonLvlTxt)
  m.setU32((pDataTables + 0xb74) >>> 0, 120)

  // LevelsTxt (level 2 = Blood Moor, non-town)
  const pLevelsTxt = m.alloc(140 * D2LevelsTxt_SIZE) >>> 0
  m.setU32((pDataTables + 0x1dc) >>> 0, pLevelsTxt)
  m.setU32((pDataTables + 0x1e0) >>> 0, 140)
  for (let lvl = 1; lvl < 140; lvl++) {
    m.set((pLevelsTxt + lvl * D2LevelsTxt_SIZE) >>> 0, D2LevelsTxt.nAct, 0)
  }

  // ItemTypesTxt + equivalence matrix marking type 0x2D (weapon) equivalent to itself
  const itemTypesCount = 64
  const equivDwords = 2
  const pItemTypesTxt = m.alloc(itemTypesCount * 0xe4) >>> 0
  const pItemTypesEquiv = m.alloc(itemTypesCount * equivDwords * 4) >>> 0
  m.setU32((pDataTables + 0xbf8) >>> 0, pItemTypesTxt)
  m.setU32((pDataTables + 0xbfc) >>> 0, itemTypesCount)
  m.setU32((pDataTables + 0xc00) >>> 0, equivDwords)
  m.setU32((pDataTables + 0xc04) >>> 0, pItemTypesEquiv)
  // Row ITEM_TYPE_WEAPON (0x2d = 45): col = 45 >> 5 = 1, bit = 45 & 31 = 13
  m.setU32((pItemTypesEquiv + (ITEM_TYPE_WEAPON * equivDwords + 1) * 4) >>> 0, (1 << (ITEM_TYPE_WEAPON & 31)) >>> 0)

  // ItemsTxt
  const itemsCount = 16
  const pItemsTxt = m.alloc(itemsCount * ITEMS_TXT_STRIDE_113C) >>> 0
  m.setU32(D2COMMON_ITEMS_TXT_PTR_VA_113C, pItemsTxt)
  m.setU32(D2COMMON_ITEMS_TXT_COUNT_VA_113C, itemsCount)
  m.setU32(SGPT_ITEMS_TXT_PTR_VA, pItemsTxt)
  m.setU32(SGPT_ITEMS_TXT_COUNT_VA, itemsCount)
  // Class 1: stackable non-durability weapon/quiver (for 0x6FC99100 -> 0x6FC98DD0 check)
  const pStackRec = (pItemsTxt + ITEM_CLASS_STACKABLE * ITEMS_TXT_STRIDE_113C) >>> 0
  m.set(pStackRec, D2ItemsTxt.wType1, 1)
  m.set(pStackRec, D2ItemsTxt.bStackable, 1)
  m.setU8((pStackRec + 0x113) >>> 0, 1) // bNoDurability = 1
  // Class 2: durable weapon (type 0x2D, bDurability = 20, bNoDurability = 0, for 0x6FC98A90 -> 0x6FCF5740)
  const pWpnRec = (pItemsTxt + ITEM_CLASS_DURABLE_WEAPON * ITEMS_TXT_STRIDE_113C) >>> 0
  m.set(pWpnRec, D2ItemsTxt.wType1, ITEM_TYPE_WEAPON)
  m.setU8((pWpnRec + 0x112) >>> 0, 20) // bDurability > 0
  m.setU8((pWpnRec + 0x113) >>> 0, 0) // bNoDurability = 0

  // AnimData table + PlrMode globals (so if PLRMODE_CAST were triggered, it would visibly rewrite mode/speed/events)
  const pAnimDataTable = m.alloc(0x500) >>> 0
  const pEmptyBucket = m.alloc(16) >>> 0
  for (let i = 0; i < 256; i++) {
    m.setU32((pAnimDataTable + i * 4) >>> 0, pEmptyBucket)
  }
  m.setU32((pAnimDataTable + 0x40c) >>> 0, 8)
  m.setU32((pAnimDataTable + 0x410) >>> 0, 256)
  m.setU32(0x6fdf0b4c, pAnimDataTable)
  m.setU32(0x6fdf13a4, 20)
  m.setU32(0x6fdf13b0, m.alloc(20 * 0x34) >>> 0)
  m.setU32(0x6fdf13c4, 20)
  m.setU32(0x6fdf13c8, 1)
  m.setU32(0x6fdf13cc, m.alloc(20 * 0x34) >>> 0)
  m.setU32(0x6fdf13d0, m.alloc(20 * 0x34) >>> 0)

  // Game + timer queue
  const pGame = m.alloc(0x2000) >>> 0
  m.setU32((pGame + 0xa8) >>> 0, 100) // dwGameFrame = 100
  m.setU32((pGame + 0x1d28) >>> 0, m.alloc(0x20) >>> 0)
  EVENT_InitTimerQueue113c(m, pGame)

  // Non-town room (level 2)
  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
  const pRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
  const pLevel = m.alloc(D2DrlgLevelStrc_SIZE) >>> 0
  const pActFlag = m.alloc(16) >>> 0
  const pGrid = m.alloc(D2RoomCollisionGridStrc_SIZE) >>> 0
  const pCells = m.alloc(40 * 40 * 2) >>> 0
  m.set(pLevel, D2DrlgLevelStrc.nLevelId, 2)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pRoom, D2ActiveRoomStrc.pActUpdateFlag, pActFlag)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, 100)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, 100)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, 40)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, 100)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, 100)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)
  m.set(pRoom, D2ActiveRoomStrc.pCollisionGrid, pGrid)
  const pCoords = m.alloc(0x28) >>> 0
  m.setU32(pCoords, 100)
  m.setU32((pCoords + 0x04) >>> 0, 100)
  m.setU32((pCoords + 0x08) >>> 0, 40)
  m.setU32((pCoords + 0x0c) >>> 0, 40)
  m.set(pRoom, D2ActiveRoomStrc.pCoords, pCoords)

  return { m, pGame, pDataTables, pSkillsTxt, pSkillCode, pCharStatsTxt, pItemsTxt, pRoom }
}

function allocUnit(
  m: SparseMemory113c,
  pGame: number,
  pRoom: number,
  unitType: number,
  classId: number,
  unitId: number,
  x: number,
  y: number,
): { pUnit: number; pPath: number; pUnitData: number; pInv: number } {
  const pUnit = m.alloc(0x100) >>> 0
  const pPath = m.alloc(0x200) >>> 0
  const pUnitData = m.alloc(0x100) >>> 0
  m.set(pUnit, D2UnitStrc.dwUnitType, unitType)
  m.set(pUnit, D2UnitStrc.dwClassId, classId)
  m.set(pUnit, D2UnitStrc.dwUnitId, unitId)
  m.set(pUnit, D2UnitStrc.dwAnimMode, PLRMODE_NEUTRAL)
  m.set(pUnit, D2UnitStrc.pUnitData, pUnitData)
  m.set(pUnit, D2UnitStrc.pPath, pPath)
  m.setU32((pUnit + 0x20) >>> 0, 0x12345679)
  m.setU32((pUnit + 0x24) >>> 0, 0x0000029a)
  m.setU32((pUnit + 0x80) >>> 0, pGame)
  m.set(pPath, D2DynamicPathStrc.pRoom, pRoom)
  m.setU32((pPath + 0x00) >>> 0, (x << 16) >>> 0)
  m.setU32((pPath + 0x04) >>> 0, (y << 16) >>> 0)
  m.setU32((pPath + 0x1c) >>> 0, pRoom)
  m.setU32((pPath + 0x44) >>> 0, pUnit)
  STATLIST_CreateEx113c(m, pUnit, 0, 0)
  const pInv = unitType === 0 ? INVENTORY_AllocInventory113c(m, 0, pUnit) >>> 0 : 0
  if (pInv !== 0) {
    m.set(pUnit, D2UnitStrc.pInventory, pInv)
  }
  SUNIT_InsertServerUnit113c(m, pGame, pUnit)
  return { pUnit, pPath, pUnitData, pInv }
}

function attachUsedSkill(
  m: SparseMemory113c,
  pUnit: number,
  pSkillsTxt: number,
  skillId: number,
  level: number,
): number {
  const pSkillList = m.alloc(0x20) >>> 0
  const pSkill = m.alloc(0x40) >>> 0
  m.setU32(pSkill, (pSkillsTxt + skillId * 0x23c) >>> 0)
  m.setU32((pSkill + 0x28) >>> 0, level >>> 0)
  m.setU32(pSkillList, pSkill)
  m.setU32((pSkillList + 0x04) >>> 0, pSkill)
  m.setU32((pSkillList + 0x08) >>> 0, pSkill)
  m.setU32((pSkillList + 0x10) >>> 0, pSkill)
  m.setU32((pUnit + 0xa8) >>> 0, pSkillList)
  return pSkill
}

function equipLinkedItem(
  m: SparseMemory113c,
  pInv: number,
  classId: number,
  unitId: number,
  bodyLoc: number,
  nodePosOther = 3,
): { pItem: number; pItemData: number } {
  const pItem = m.alloc(0x100) >>> 0
  const pItemData = m.alloc(0x80) >>> 0
  m.set(pItem, D2UnitStrc.dwUnitType, 4)
  m.set(pItem, D2UnitStrc.dwClassId, classId)
  m.set(pItem, D2UnitStrc.dwUnitId, unitId)
  m.set(pItem, D2UnitStrc.dwAnimMode, 1) // ITEMMODE_EQUIP
  m.set(pItem, D2UnitStrc.pUnitData, pItemData)
  m.setU8((pItemData + 0x44) >>> 0, bodyLoc & 0xff)
  m.setU8((pItemData + 0x45) >>> 0, 0xff) // equipped (no inv page)
  const pExtra = (pItemData + 0x5c) >>> 0
  m.setU32((pExtra + ITEM_EXTRA_OFF_113C.pOwnerInventory) >>> 0, pInv)
  m.setU8((pExtra + ITEM_EXTRA_OFF_113C.nNodePosOther) >>> 0, nodePosOther & 0xff)
  const prevFirst = m.u32((pInv + 0x0c) >>> 0) >>> 0
  m.setU32((pExtra + ITEM_EXTRA_OFF_113C.pNextItem) >>> 0, prevFirst)
  if (prevFirst !== 0) {
    const prevData = m.u32((prevFirst + 0x14) >>> 0) >>> 0
    m.setU32((prevData + 0x5c + ITEM_EXTRA_OFF_113C.pPrevItem) >>> 0, pItem)
  } else {
    m.setU32((pInv + 0x10) >>> 0, pItem)
  }
  m.set(pInv, D2InventoryStrc.pFirstItem, pItem)
  m.set(pInv, D2InventoryStrc.dwItemCount, (m.get(pInv, D2InventoryStrc.dwItemCount) + 1) >>> 0)
  // If Grid 0 (equipped bodyLoc array) was already initialized (e.g. by COMPOSIT_*), populate slot bodyLoc too.
  if (m.get(pInv, D2InventoryStrc.nGridCount) > 0) {
    const pGrid0 = m.get(pInv, D2InventoryStrc.pGrids) >>> 0
    const ppItems = pGrid0 !== 0 ? m.u32((pGrid0 + 0x0c) >>> 0) >>> 0 : 0
    if (ppItems !== 0) {
      m.setU32((ppItems + bodyLoc * 4) >>> 0, pItem)
    }
  }
  STATLIST_CreateEx113c(m, pItem, 0, 0)
  return { pItem, pItemData }
}

function collectUnitEvents(m: SparseMemory113c, pUnit: number): Array<{ type: number; frame: number; node: number }> {
  const out: Array<{ type: number; frame: number; node: number }> = []
  let cur = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  let guard = 0
  while (cur !== 0 && guard < 32) {
    out.push({
      type: m.get(cur, D2EventStrc.nType) & 0xff,
      frame: m.get(cur, D2EventStrc.dwFrame) >>> 0,
      node: cur,
    })
    cur = m.get(cur, D2EventStrc.pUnitNext) >>> 0
    guard++
  }
  return out
}

describe('D2Game v1.13c Stage 2 P0 fixes (#2144, #2145, #2150)', () => {
  it('#2144/#2150: Frenzy (0x6FC49600) even & odd arms preserve PLRMODE_SEQUENCE (18) + Event 6/7 and execute 0x6FC99100 & 0x6FC98A90', () => {
    for (const arm of [
      { label: 'even', seqFrame: 0x0200, bodyLoc: 4, expectFlag40: false },
      { label: 'odd', seqFrame: 0x0300, bodyLoc: 5, expectFlag40: true },
    ] as const) {
      const { m, pGame, pSkillsTxt, pRoom } = createTestWorld()
      const { pUnit: pBarb, pPath: pBarbPath, pInv } = allocUnit(m, pGame, pRoom, 0, 4, 100, 110, 110)
      const { pUnit: pMon } = allocUnit(m, pGame, pRoom, 1, 5, 101, 111, 110)
      STATLIST_SetUnitStat113c(m, pMon, 6, 5000 << 8, 0)
      STATLIST_SetUnitStat113c(m, pMon, 7, 5000 << 8, 0)
      PATH_SetTargetUnit113c(m, pBarbPath, pMon)
      attachUsedSkill(m, pBarb, pSkillsTxt, 147, 5)

      // Equip depleted stackable weapon (stat 125 != 0, stat 70 = -1) so 0x6FC99100 -> 0x6FC98DD0 clamps qty to 0
      const { pItem: pStack } = equipLinkedItem(m, pInv, ITEM_CLASS_STACKABLE, 200, arm.bodyLoc)
      STATLIST_SetUnitStat113c(m, pStack, 0x7d, 1, 0)
      STATLIST_SetUnitStat113c(m, pStack, 70, -1, 0)

      // Place Barbarian mid-Frenzy in PLRMODE_SEQUENCE (18) with active Event 6 and Event 7
      m.set(pBarb, D2UnitStrc.dwAnimMode, PLRMODE_SEQUENCE)
      m.setU32((pBarb + 0x38) >>> 0, arm.seqFrame) // frameIdx = seqFrame >> 8
      m.setU32((pBarb + 0x44) >>> 0, 0x0400) // dwFramePrecise
      m.setU16((pBarb + 0x4c) >>> 0, 0x0140) // wAnimSpeed
      m.setU32((pBarb + 0xc4) >>> 0, 0)
      EVENT_SetEventFull113c(m, pGame, pBarb, 6, 107, 0, 0, 0)
      EVENT_SetEventFull113c(m, pGame, pBarb, 7, 115, 0, 0, 0)
      const beforeEvents = collectUnitEvents(m, pBarb)
      expect(beforeEvents.map((e) => [e.type, e.frame]).sort()).toEqual([
        [6, 107],
        [7, 115],
      ])

      beginVaTrace113c()
      SKILLS_SrvDo_ProgressiveChargeDualHit_6FC49600_113c(m, pGame, pBarb, 147, 5)
      const hits = endVaTrace113c()

      // Must NOT hijack mode to PLRMODE_CAST (10) or reset animation timing
      expect(m.get(pBarb, D2UnitStrc.dwAnimMode), `${arm.label}: dwAnimMode`).toBe(PLRMODE_SEQUENCE)
      expect(m.get(pBarb, D2UnitStrc.dwAnimMode)).not.toBe(PLRMODE_CAST)
      expect(m.u32((pBarb + 0x44) >>> 0), `${arm.label}: dwFramePrecise`).toBe(0x0400)
      expect(m.u16((pBarb + 0x4c) >>> 0), `${arm.label}: wAnimSpeed`).toBe(0x0140)
      expect((m.u32((pBarb + 0xc4) >>> 0) & 0x40) !== 0, `${arm.label}: flag 0x40`).toBe(arm.expectFlag40)

      // Must NOT wipe or replace Event 6 & Event 7
      const afterEvents = collectUnitEvents(m, pBarb)
      expect(afterEvents.map((e) => [e.type, e.frame]).sort(), `${arm.label}: events`).toEqual([
        [6, 107],
        [7, 115],
      ])
      expect(afterEvents.map((e) => e.node).sort()).toEqual(beforeEvents.map((e) => e.node).sort())

      // Must invoke real 0x6FC99100 cleanup (snapshot 0x6FC978A0 -> check 0x6FC98DD0 -> restore 0x6FC97B20)
      // and 0x6FC98A90, without hitting 0x6FC98760 (attack event wiper)
      expect(hits.has('D2Game:0x6FC49600')).toBe(true)
      expect(hits.has('D2Game:0x6FC99100')).toBe(true)
      expect(hits.has('D2Game:0x6FC978A0')).toBe(true)
      expect(hits.has('D2Game:0x6FC98DD0')).toBe(true)
      expect(hits.has('D2Game:0x6FC97B20')).toBe(true)
      expect(hits.has('D2Game:0x6FC98A90')).toBe(true)
      expect(hits.has('D2Game:0x6FC98760')).toBe(false)
      expect(STATLIST_GetUnitStat113c(m, pStack, 70, 0), `${arm.label}: clamped qty`).toBe(0)
    }
  })

  it('#2144: Frenzy (0x6FC49600) executes 0x6FC98A90 broken-item teardown (0x6FCF5740) -> PLRMODE_NEUTRAL (1), never CAST (10)', () => {
    for (const seqFrame of [0x0200, 0x0300] as const) {
      const { m, pGame, pSkillsTxt, pRoom } = createTestWorld()
      const { pUnit: pBarb, pPath: pBarbPath, pInv } = allocUnit(m, pGame, pRoom, 0, 4, 110, 110, 110)
      const { pUnit: pMon } = allocUnit(m, pGame, pRoom, 1, 5, 111, 111, 110)
      PATH_SetTargetUnit113c(m, pBarbPath, pMon)
      attachUsedSkill(m, pBarb, pSkillsTxt, 147, 5)

      const { pItem: pWpn, pItemData: pWpnData } = equipLinkedItem(m, pInv, ITEM_CLASS_DURABLE_WEAPON, 210, 4, 3)
      STATLIST_SetUnitStat113c(m, pWpn, 73, 20, 0) // STAT_MAXDURABILITY = 20
      STATLIST_SetUnitStat113c(m, pWpn, 72, 0, 0) // STAT_DURABILITY = 0 -> broken!
      m.setU32((pWpnData + 0x18) >>> 0, 0) // not yet flagged ITEMFLAG_BROKEN (0x100)

      m.set(pBarb, D2UnitStrc.dwAnimMode, PLRMODE_SEQUENCE)
      m.setU32((pBarb + 0x38) >>> 0, seqFrame)

      beginVaTrace113c()
      SKILLS_SrvDo_ProgressiveChargeDualHit_6FC49600_113c(m, pGame, pBarb, 147, 5)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FC98A90')).toBe(true)
      expect(hits.has('D2Game:0x6FCF5740')).toBe(true)
      expect(hits.has('D2Game:0x6FC98760')).toBe(false)
      expect((m.u32((pWpnData + 0x18) >>> 0) & 0x100) !== 0).toBe(true)
      expect(m.get(pBarb, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_NEUTRAL)
    }
  })

  it('#2144/#2150: Strafe SrvSt[8] (0x6FC6C870) out-of-ammo invokes 0x6FC99100 + 0x6FC98A90 (bCheckBrokenOnly=true) without CAST hijack or event wipe', () => {
    // Subcase A: healthy equipped stackable item with depleted qty -> stays in PLRMODE_ATTACK1 (7), preserves Event 6/7
    const { m, pGame, pSkillsTxt, pRoom } = createTestWorld()
    const { pUnit: pAma, pInv } = allocUnit(m, pGame, pRoom, 0, 0, 120, 110, 110)
    attachUsedSkill(m, pAma, pSkillsTxt, 26, 5) // Skill 26 = Strafe
    const { pItem: pQuiv } = equipLinkedItem(m, pInv, ITEM_CLASS_STACKABLE, 220, 5, 3)
    STATLIST_SetUnitStat113c(m, pQuiv, 0x7d, 1, 0)
    STATLIST_SetUnitStat113c(m, pQuiv, 70, -1, 0)

    m.set(pAma, D2UnitStrc.dwAnimMode, PLRMODE_ATTACK1)
    m.setU32((pAma + 0x44) >>> 0, 0x0200)
    m.setU16((pAma + 0x4c) >>> 0, 0x0110)
    EVENT_SetEventFull113c(m, pGame, pAma, 6, 106, 0, 0, 0)
    EVENT_SetEventFull113c(m, pGame, pAma, 7, 114, 0, 0, 0)

    beginVaTrace113c()
    const res = SKILLS_SrvSt_PrepareMultiTargetRangedVolley_6FC6C870_113c(m, pGame, pAma, 26, 5)
    const hits = endVaTrace113c()

    expect(res).toBe(0)
    expect(m.get(pAma, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_ATTACK1)
    expect(m.u32((pAma + 0x44) >>> 0)).toBe(0x0200)
    expect(m.u16((pAma + 0x4c) >>> 0)).toBe(0x0110)
    expect(collectUnitEvents(m, pAma).map((e) => [e.type, e.frame]).sort()).toEqual([
      [6, 106],
      [7, 114],
    ])
    expect(hits.has('D2Game:0x6FC99100')).toBe(true)
    expect(hits.has('D2Game:0x6FC978A0')).toBe(true)
    expect(hits.has('D2Game:0x6FC98DD0')).toBe(true)
    expect(hits.has('D2Game:0x6FC97B20')).toBe(true)
    expect(hits.has('D2Game:0x6FC98A90')).toBe(true)
    expect(hits.has('D2Game:0x6FC98760')).toBe(false)
    expect(STATLIST_GetUnitStat113c(m, pQuiv, 70, 0)).toBe(0)

    // Subcase B: zero-durability equipped weapon -> calls 0x6FCF5740 and transitions to PLRMODE_NEUTRAL (1)
    const { pItem: pBow, pItemData: pBowData } = equipLinkedItem(m, pInv, ITEM_CLASS_DURABLE_WEAPON, 221, 4, 3)
    STATLIST_SetUnitStat113c(m, pBow, 73, 20, 0)
    STATLIST_SetUnitStat113c(m, pBow, 72, 0, 0)
    m.setU32((pBowData + 0x18) >>> 0, 0)
    beginVaTrace113c()
    expect(SKILLS_SrvSt_PrepareMultiTargetRangedVolley_6FC6C870_113c(m, pGame, pAma, 26, 5)).toBe(0)
    const breakHits = endVaTrace113c()
    expect(breakHits.has('D2Game:0x6FCF5740')).toBe(true)
    expect((m.u32((pBowData + 0x18) >>> 0) & 0x100) !== 0).toBe(true)
    expect(m.get(pAma, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_NEUTRAL)
  })

  it('#2144/#2150: Bow/Crossbow SrvSt[1] (0x6FCC1630) out-of-ammo invokes 0x6FC99100 + 0x6FC98A90 (bCheckBrokenOnly=true) without CAST hijack or 1-tick Event 7', () => {
    const { m, pGame, pSkillsTxt, pCharStatsTxt, pRoom } = createTestWorld()
    // Configure Amazon base weapon class to 'bow ' (wcid = 1) so COMPOSIT_IsUnitUsingBowOrCrossbow113c === 1
    m.setU32((pCharStatsTxt + 0 * 0xc4 + 0x4c) >>> 0, 0x20776f62)
    const { pUnit: pAma, pInv } = allocUnit(m, pGame, pRoom, 0, 0, 130, 110, 110)
    attachUsedSkill(m, pAma, pSkillsTxt, 12, 3)
    expect(COMPOSIT_IsUnitUsingBowOrCrossbow113c(m, pAma)).toBe(1)

    // Equip a healthy non-stackable bow on bodyLoc 4 (primary weapon) and a depleted stackable quiver on
    // bodyLoc 5 (stat 125 = 1, stat 70 = -1) so 0x6FCBEB80 sees out-of-ammo (returns 0), while 0x6FC99100
    // inspects both hands and invokes 0x6FC98DD0 on bodyLoc 5 to clamp qty to 0.
    const { pItem: pBow, pItemData: pBowData } = equipLinkedItem(m, pInv, ITEM_CLASS_DURABLE_WEAPON, 229, 4, 3)
    m.set(pInv, D2InventoryStrc.dwWeaponGuid, 229)
    STATLIST_SetUnitStat113c(m, pBow, 73, 20, 0)
    STATLIST_SetUnitStat113c(m, pBow, 72, 10, 0) // healthy durability > 0
    m.setU32((pBowData + 0x18) >>> 0, 0)
    const { pItem: pQuiv } = equipLinkedItem(m, pInv, ITEM_CLASS_STACKABLE, 230, 5, 3)
    STATLIST_SetUnitStat113c(m, pQuiv, 0x7d, 1, 0)
    STATLIST_SetUnitStat113c(m, pQuiv, 70, -1, 0)

    m.set(pAma, D2UnitStrc.dwAnimMode, PLRMODE_ATTACK1)
    m.setU16((pAma + 0x4c) >>> 0, 0x0120)
    EVENT_SetEventFull113c(m, pGame, pAma, 6, 108, 0, 0, 0)
    EVENT_SetEventFull113c(m, pGame, pAma, 7, 118, 0, 0, 0)

    beginVaTrace113c()
    const res = SKILLS_StartPlayerSkillAnimOrCast113c(m, pGame, pAma, 12, 3)
    const hits = endVaTrace113c()

    expect(res).toBe(0)
    expect(m.get(pAma, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_ATTACK1)
    expect(m.get(pAma, D2UnitStrc.dwAnimMode)).not.toBe(PLRMODE_CAST)
    expect(m.u16((pAma + 0x4c) >>> 0)).toBe(0x0120)
    // Must keep original Event 6/7 (previously (0, 1) wiped Event 6 and replaced Event 7 with frame 101)
    expect(collectUnitEvents(m, pAma).map((e) => [e.type, e.frame]).sort()).toEqual([
      [6, 108],
      [7, 118],
    ])
    expect(hits.has('D2Game:0x6FCC1630')).toBe(true)
    expect(hits.has('D2Game:0x6FC99100')).toBe(true)
    expect(hits.has('D2Game:0x6FC978A0')).toBe(true)
    expect(hits.has('D2Game:0x6FC98DD0')).toBe(true)
    expect(hits.has('D2Game:0x6FC97B20')).toBe(true)
    expect(hits.has('D2Game:0x6FC98A90')).toBe(true)
    expect(hits.has('D2Game:0x6FC98760')).toBe(false)
    expect(STATLIST_GetUnitStat113c(m, pQuiv, 70, 0)).toBe(0)

    // Broken durable weapon path -> invokes 0x6FCF5740 and transitions to PLRMODE_NEUTRAL (1)
    STATLIST_SetUnitStat113c(m, pBow, 72, 0, 0)
    m.setU32((pBowData + 0x18) >>> 0, 0)
    beginVaTrace113c()
    expect(SKILLS_StartPlayerSkillAnimOrCast113c(m, pGame, pAma, 12, 3)).toBe(0)
    const breakHits = endVaTrace113c()
    expect(breakHits.has('D2Game:0x6FCF5740')).toBe(true)
    expect((m.u32((pBowData + 0x18) >>> 0) & 0x100) !== 0).toBe(true)
    expect(m.get(pAma, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_NEUTRAL)
  })

  it('#2145: Lightning Strike SrvSt[10] (0x6FC6C3A0) writes rolled damage to D2DamageStrc.dwLtngDamage (+0x1C), leaving dwMagDamage (+0x20) === 0', () => {
    const { m, pGame, pDataTables, pSkillsTxt, pSkillCode, pRoom } = createTestWorld()
    const pMonStatsTxt = m.u32((pDataTables + 0xa78) >>> 0) >>> 0
    m.setU8((pMonStatsTxt + 5 * 0x1a8 + 0x0e) >>> 0, 1) // attackable/killable
    const { pUnit: pAma, pPath: pAmaPath } = allocUnit(m, pGame, pRoom, 0, 0, 140, 110, 110)
    const { pUnit: pMon, pUnitData: pMonData } = allocUnit(m, pGame, pRoom, 1, 5, 141, 110, 110)
    m.setU32(pMonData, (pMonStatsTxt + 5 * 0x1a8) >>> 0)
    m.setU32((pMon + 0xc4) >>> 0, 0x04) // UNITFLAG_CANBEATTACKED
    // Attach STATE_ALIGNMENT (0x69) sub-list with STAT_ALIGNMENT (0xAC) = 2 (good) on Amazon vs 0 (evil) monster
    const pAlignList = STATLIST_AllocList113c(m, 0, 0, 140, 0, 0) >>> 0
    STATLIST_SetState113c(m, pAlignList, 0x69)
    STATLIST_SetStat113c(m, pAlignList, 0xac, 2, 0)
    STATLIST_MergeStatLists113c(m, pAma, pAlignList, 1)
    expect(SUNIT_AreUnitsHostileOrUnaligned113c(m, pMon, pAma, pGame)).toBe(1)
    STATLIST_SetUnitStat113c(m, pAma, 12, 80, 0) // level
    STATLIST_SetUnitStat113c(m, pAma, 19, 50000, 0) // tohit
    STATLIST_SetUnitStat113c(m, pMon, 12, 1, 0)
    STATLIST_SetUnitStat113c(m, pMon, 6, 50000 << 8, 0)
    STATLIST_SetUnitStat113c(m, pMon, 7, 50000 << 8, 0)
    PATH_SetTargetUnit113c(m, pAmaPath, pMon)

    // Configure Skill 34 (Lightning Strike): EType = 2 (ltng), HitShift = 8, EMin = 75, EMax = 75
    const pSk34 = (pSkillsTxt + 34 * 0x23c) >>> 0
    m.setU8((pSk34 + 0x1a4) >>> 0, 8) // bHitShift
    m.setU8((pSk34 + 0x1a5) >>> 0, 0x80) // bSrcDam = 128
    m.setU8((pSk34 + 0x1dc) >>> 0, 2) // bEType = ELEMTYPE_LTNG (2)
    m.setU32((pSk34 + 0x1e0) >>> 0, 75) // dwEMin = 75 -> 75 << 8 = 19200
    m.setU32((pSk34 + 0x1e4) >>> 0, 75) // dwEMax = 75 -> 75 << 8 = 19200
    m.setU32((pSk34 + 0x138) >>> 0, writeRpnImm32(m, pSkillCode, 0x10, 40)) // dwCalc1 (dwEnhDmgPct +0x0C)
    m.setU32((pSk34 + 0x144) >>> 0, writeRpnImm32(m, pSkillCode, 0x20, 0)) // dwCalc4 = 0 (isolate elem roll)
    attachUsedSkill(m, pAma, pSkillsTxt, 34, 1)

    // Ensure deterministic hit roll
    let pCombatDmg = 0
    for (let seed = 1; seed <= 16; seed++) {
      m.setU32((pAma + 0x20) >>> 0, seed * 0x01010101)
      m.setU32((pAma + 0x24) >>> 0, 0x0000029a)
      m.set(pAma, D2UnitStrc.pCombat, 0)
      expect(SKILLS_SrvSt_MeleeWithSkillElemDamage_6FC6C3A0_113c(m, pGame, pAma, 34, 1)).toBe(1)
      const pDmg = SUNITDMG_FindCombatDamageData113c(m, pAma, pMon) >>> 0
      if (pDmg !== 0 && (m.u16((pDmg + 0x04) >>> 0) & 1) !== 0) {
        pCombatDmg = pDmg
        break
      }
    }
    expect(pCombatDmg).not.toBe(0)

    const ltngDmg = m.get(pCombatDmg, D2DamageStrc.dwLtngDamage)
    const magDmg = m.get(pCombatDmg, D2DamageStrc.dwMagDamage)
    const fireDmg = m.get(pCombatDmg, D2DamageStrc.dwFireDamage)
    const coldDmg = m.get(pCombatDmg, D2DamageStrc.dwColdDamage)
    expect(ltngDmg).toBe(75 << 8)
    expect(magDmg).toBe(0)
    expect(fireDmg).toBe(0)
    expect(coldDmg).toBe(0)
    expect(m.get(pCombatDmg, D2DamageStrc.dwEnhDmgPct)).toBe(40)

    // Also verify a non-degenerate range [100, 150] + elemental conversion fields (+0x65/+0x68)
    m.setU32((pSk34 + 0x1e0) >>> 0, 100)
    m.setU32((pSk34 + 0x1e4) >>> 0, 150)
    m.setU32((pSk34 + 0x144) >>> 0, writeRpnImm32(m, pSkillCode, 0x30, 25))
    let pRangeDmg = 0
    for (let seed = 1; seed <= 16; seed++) {
      m.setU32((pAma + 0x20) >>> 0, seed * 0x01010101)
      m.setU32((pAma + 0x24) >>> 0, 0x0000029a)
      m.set(pAma, D2UnitStrc.pCombat, 0)
      expect(SKILLS_SrvSt_MeleeWithSkillElemDamage_6FC6C3A0_113c(m, pGame, pAma, 34, 1)).toBe(1)
      const pDmg = SUNITDMG_FindCombatDamageData113c(m, pAma, pMon) >>> 0
      if (pDmg !== 0 && (m.u16((pDmg + 0x04) >>> 0) & 1) !== 0) {
        pRangeDmg = pDmg
        break
      }
    }
    expect(pRangeDmg).not.toBe(0)
    const rolledLtng = m.get(pRangeDmg, D2DamageStrc.dwLtngDamage)
    expect(rolledLtng).toBeGreaterThanOrEqual(100 << 8)
    expect(rolledLtng).toBeLessThanOrEqual(150 << 8)
    expect(m.get(pRangeDmg, D2DamageStrc.dwMagDamage)).toBe(0)
    expect(m.get(pRangeDmg, D2DamageStrc.eConvType)).toBe(2)
    expect(m.get(pRangeDmg, D2DamageStrc.dwConvPct)).toBe(25)
  })
})
