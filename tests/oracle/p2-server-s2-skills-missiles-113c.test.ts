/**
 * Phase 2 Server Stage 2 (`srv-s2`) deterministic regression suite covering all 21 findings
 * across `#2146`, `#2147`, `#2148`, `#2149`, `#2150`, and `#2151` + class-of-bug sweep siblings.
 *
 * Ground truth: official Diablo II: Lord of Destruction v1.13c `D2Game.dll` and `D2Common.dll`.
 */
import { describe, expect, it } from 'vitest'

import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2CommonAssertError,
  DATATABLES_OFF_113C,
} from '../../src/server/common/inline-helpers.ts'
import {
  MISSILE_GetRemainingFrames113c,
  MISSILE_GetTotalFrames113c,
  MISSILE_SetActivateFrame113c,
  MISSILE_SetLevel113c,
  MISSILE_SetRemainingFrames113c,
  MISSILE_SetSkill113c,
} from '../../src/server/common/missile.ts'
import {
  PATH_SetTargetUnit113c,
  PATH_SetType113c,
} from '../../src/server/common/path.ts'
import {
  SKILLS_SetParam1113c,
  SKILLS_SetParam2113c,
} from '../../src/server/common/skills.ts'
import {
  STATLIST_AllocList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
  STATES_ToggleState113c,
} from '../../src/server/common/statlist.ts'
import { UNITS_SetTargetUnitForDynamicUnit113c } from '../../src/server/common/waypoint.ts'
import { UNITS_SetRoom113c } from '../../src/server/common/unit.ts'
import { SKILLS_SetUsedSkillMemPort113c } from '../../src/server/common/k0-d2common-memports.ts'
import {
  SKILLS_ExecuteSkillDoFunc113c,
  SUNITDMG_ApplyOpenWoundsAndCrushingBlowSideEffects113c,
  SrvDoFunc_001_Attack113c,
} from '../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../src/server/game/game-strc.ts'
import { SKILLS_CastTriggeredSkillCore113c } from '../../src/server/game/k2-gap-itemdef-113c.ts'
import {
  MISSILE_SrvDo01_LinearProjectile113c,
  STATES_OnTimedStateRemoved113c,
} from '../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  getDefaultSUnitDmgHooks113c,
  setDefaultSUnitDmgHooks113c,
  type SUnitDmgHooks113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SKILLS_RegisterSummonedMonsterPet_6FCC3090_113c } from '../../src/server/game/k2-w12b1-113c.ts'
import { SKILLS_DispatchSrvDoFunc_6FCBE420_113c } from '../../src/server/game/k2-w2b4-113c.ts'
import {
  MISSILES_SrvDmg05_DispatchSkillSrvDo_6FC59DA0_113c,
  MISSILES_SrvDmg29_ApplySkillStateAndAuraStatsCalc1_6FC5E8A0_113c,
  MISSILES_SrvDmg30_ApplySkillStateAndAuraStatsCalc4_6FC5EC10_113c,
  MISSILES_TargetFilter_MonstersOnly_6FC5ADD0_113c,
  MISSILES_TargetFilter_PlayersAndAlignedMonsters_6FC5AD70_113c,
} from '../../src/server/game/k2-w3b3-113c.ts'
import { SKILLS_IronMaidenThornsReflectDamage_6FC6F090_113c } from '../../src/server/game/k2-w3b4-113c.ts'
import { MISSILE_SrvDo_LinearWithTrailingCalc80SubMissile_6FC61B80_113c } from '../../src/server/game/k2-w4b2-113c.ts'
import { SKILLS_FreeOrDistributeExpForLinkedMonster_6FCC2EE0_113c } from '../../src/server/game/k2-w4b6-113c.ts'
import {
  ITEMMODS_ApplyAttackerTakesDamage_6FCCD6C0_113c,
  SKILLS_RestartAuraEvent9AndTriggerOnSkillChange_6FCCDB30_113c,
} from '../../src/server/game/k2-w4b7-113c.ts'
import { SKILLS_ExecuteTargetedMeleeSkillHit_6FC47A10_113c } from '../../src/server/game/k2-w5b1-113c.ts'
import {
  SKILLS_ApplyProgressiveElemChargeWithFreeze_6FCB1A30_113c,
  SKILLS_RadialAvoidAndApplyDamageCallback_6FCB2CC0_113c,
  SKILLS_SrvDo_SpawnChargeScaledAreaRainMissiles_6FCB4970_113c,
  SKILLS_SrvDo_SpawnChargeScaledClusterMissiles_6FCB3BC0_113c,
} from '../../src/server/game/k2-w5b2-113c.ts'
import {
  SKILLS_DoFindPotionOrGrimWardRadiusCurse_6FCD39F0_113c,
  SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c,
  withScopedRadialCombatHooks113c,
} from '../../src/server/game/k2-w5b3-113c.ts'
import { SKILLS_SrvDo_MonsterLeapStep_6FCD60C0_113c } from '../../src/server/game/k2-w5b6-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../src/server/game/regpop-spawn-113c.ts'
import { ensureD2CommonPathGlobals113c } from '../../src/server/game/tables-bootstrap-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../src/server/game/timer-wheel.ts'
import {
  getTriggeredSkillSrvDoDispatcher113c,
  registerTriggeredSkillSrvDoDispatcher113c,
} from '../../src/server/game/triggered-skill-dispatch-113c.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DrlgLevelStrc,
  D2DrlgLevelStrc_SIZE,
  D2DynamicPathStrc,
  D2DynamicPathStrc_SIZE,
  D2LevelsTxt,
  D2LevelsTxt_SIZE,
  D2MonStats2Txt,
  D2MonStats2Txt_SIZE,
  D2MonStatsTxt,
  D2MonStatsTxt_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
} from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'

interface S2TestEnv {
  m: SparseMemory113c
  pDataTables: number
  pSkillsTxt: number
  pMissilesTxt: number
  pStatesTxt: number
  pMonStatsTxt: number
  pPetTypeTxt: number
  pSkillCode: number
  pMissileCode: number
  pGame: number
  pRoom: number
  pGrid: number
  pLevel: number
  pPlayer: number
  pPlayerPath: number
  pPlayerData: number
  pMonster: number
  pMonsterPath: number
  pMonsterData: number
  pMissile: number
  pMissilePath: number
  pMissileData: number
}

function createS2Env(opts?: { seedPathGlobals?: boolean; zeroFillTables?: boolean }): S2TestEnv {
  const m = new SparseMemory113c()
  if (opts?.zeroFillTables !== false) {
    m.fill(0x6fd20000, 0x20000, 0)
    m.fill(0x6fdd6000, 0x20000, 0)
  }
  const pDataTables = m.alloc(0x2000)
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(0x6fde9e1c, pDataTables)
  m.setU32(0x6fdefb94, 16)
  m.setU32(0x6fdefb98, m.alloc(16 * 0x1a8))
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C))
  if (opts?.seedPathGlobals !== false) {
    ensureD2CommonPathGlobals113c(m)
  }

  const pSkillsTxt = m.alloc(200 * 0x23c)
  m.setU32(pDataTables + 0xb98, pSkillsTxt)
  m.setU32(pDataTables + 0xba0, 200)

  const pMissilesTxt = m.alloc(64 * 0x1a4)
  m.setU32(pDataTables + 0xb64, pMissilesTxt)
  m.setU32(pDataTables + 0xb6c, 64)

  const pStatesTxt = m.alloc(185 * 0x40)
  m.setU32(pDataTables + 0xbc, pStatesTxt)
  m.setU32(pDataTables + 0xc4, 185)
  m.setU32(pDataTables + 0xbb8, pStatesTxt)
  m.setU32(pDataTables + 0xbc0, 185)
  // State mask pointer table at pDataTables + 0xCC..0x16B (40 mask indices * 4B ptr to 24B bitmask)
  for (let idx = 0; idx < 0x28; idx++) {
    m.setU32(pDataTables + 0xcc + idx * 4, m.alloc(24))
  }
  // CharStatsTxt table (8 classes * 0xC4 bytes) at pDataTables + 0xBC4 / +0xBC8
  m.setU32(pDataTables + 0xbc4, m.alloc(8 * 0xc4))
  m.setU32(pDataTables + 0xbc8, 8)

  const pMonStatsTxt = m.alloc(64 * D2MonStatsTxt_SIZE)
  m.setU32(pDataTables + DATATABLES_OFF_113C.pMonStatsTxt, pMonStatsTxt)
  m.setU32(pDataTables + DATATABLES_OFF_113C.nMonStatsTxtRecordCount, 64)
  const pMonStats2Txt = m.alloc(64 * D2MonStats2Txt_SIZE)
  m.setU32(pDataTables + DATATABLES_OFF_113C.pMonStats2Txt, pMonStats2Txt)
  m.setU32(pDataTables + DATATABLES_OFF_113C.nMonStats2TxtRecordCount, 64)
  for (let i = 0; i < 64; i++) {
    const ms = (pMonStatsTxt + i * D2MonStatsTxt_SIZE) >>> 0
    m.setU16(ms + 0x00, i)
    m.setU16(ms + 0x02, i)
    m.set(ms, D2MonStatsTxt.wMonStatsEx, i)
    const ms2 = (pMonStats2Txt + i * D2MonStats2Txt_SIZE) >>> 0
    m.set(ms2, D2MonStats2Txt.dwFlags, (1 << 7) >>> 0) // corpseSel flag bit 7
    m.set(ms2, D2MonStats2Txt.nSizeX, 1)
    m.set(ms2, D2MonStats2Txt.nSizeY, 1)
  }

  const pPetTypeTxt = m.alloc(16 * 0xe0)
  m.setU32(pDataTables + 0xbe8, pPetTypeTxt)
  m.setU32(pDataTables + 0xbf0, 16)

  const pIscTxt = m.alloc(360 * 0x144)
  m.setU32(pDataTables + 0xbcc, pIscTxt)
  m.setU32(pDataTables + 0xbd4, 360)

  const pSkillCode = m.alloc(0x100)
  // RPN bytecode: 0x07 = push u8 literal, 0x00 = end
  m.setU8(pSkillCode + 0x04, 0x07)
  m.setU8(pSkillCode + 0x05, 1)
  m.setU8(pSkillCode + 0x08, 0x07)
  m.setU8(pSkillCode + 0x09, 3)
  m.setU8(pSkillCode + 0x0c, 0x07)
  m.setU8(pSkillCode + 0x0d, 20)
  m.setU8(pSkillCode + 0x10, 0x07)
  m.setU8(pSkillCode + 0x11, 100)
  m.setU32(pDataTables + 0x40, pSkillCode)
  m.setU32(pDataTables + 0x44, 0x100)

  const pMissileCode = m.alloc(0x100)
  m.setU8(pMissileCode + 0x08, 0x07)
  m.setU8(pMissileCode + 0x09, 3)
  m.setU32(pDataTables + 0x60, pMissileCode)
  m.setU32(pDataTables + 0x64, 0x100)

  // AnimData table + class/weapon anim code globals
  const pAnimDataTable = m.alloc(0x500)
  const pEmptyAnimBucket = m.alloc(8)
  for (let i = 0; i < 256; i++) m.setU32(pAnimDataTable + i * 4, pEmptyAnimBucket)
  m.setU32(pAnimDataTable + 0x40c, 8)
  m.setU32(pAnimDataTable + 0x410, 256)
  m.setU32(0x6fdf0b4c, pAnimDataTable)
  m.setU32(0x6fdf13c4, 7)
  m.setU32(0x6fdf13c8, 1)
  m.setU32(0x6fdf13cc, m.alloc(20 * 0x34))
  m.setU32(0x6fdf13d0, m.alloc(20 * 0x34))

  // LevelsTxt (level 1 = town, level 2 = wilderness)
  const pLevelsTxt = m.alloc(140 * D2LevelsTxt_SIZE)
  m.setU32(pDataTables + 0x1dc, pLevelsTxt)
  m.setU32(pDataTables + 0x1e0, 140)
  for (let lvl = 1; lvl < 140; lvl++) {
    const act = lvl < 40 ? 0 : lvl < 75 ? 1 : lvl < 103 ? 2 : lvl < 109 ? 3 : 4
    m.set(pLevelsTxt + lvl * D2LevelsTxt_SIZE, D2LevelsTxt.nAct, act)
  }

  const pGame = m.alloc(0x1f00)
  m.setU32(pGame + 0x1c, 0x55aa1234) // pMemPool sentinel
  m.setU32(pGame + 0xa8, 100) // dwGameFrame
  EVENT_InitTimerQueue113c(m, pGame)
  const pAct = m.alloc(0x80)
  const pDrlg = m.alloc(0x500)
  m.setU32(pAct + 0x14, pDrlg)
  m.setU32(pGame + 0xc0, pAct)

  // ActiveRoom + CollisionGrid covering (80..120, 80..120)
  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE)
  const pRoomEx = m.alloc(D2RoomExStrc_SIZE)
  const pLevel = m.alloc(D2DrlgLevelStrc_SIZE)
  const pGrid = m.alloc(D2RoomCollisionGridStrc_SIZE)
  const pGridCells = m.alloc(40 * 40 * 2)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, 80)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, 80)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pGridCells)

  const pRoomsNear = m.alloc(4)
  m.setU32(pRoomsNear, pRoom)
  m.set(pRoom, D2ActiveRoomStrc.ppRoomsNear, pRoomsNear)
  m.set(pRoom, D2ActiveRoomStrc.nRoomsNear, 1)
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pRoom, D2ActiveRoomStrc.pCollisionGrid, pGrid)
  m.set(pRoom, D2ActiveRoomStrc.pActUpdateFlag, m.alloc(8))
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, 80)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, 80)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, 40)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, 40)
  const pCoords = m.alloc(0x20)
  m.setU32(pCoords + 0x00, 80)
  m.setU32(pCoords + 0x04, 80)
  m.setU32(pCoords + 0x08, 40)
  m.setU32(pCoords + 0x0c, 40)
  m.set(pRoom, D2ActiveRoomStrc.pCoords, pCoords)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pLevel, D2DrlgLevelStrc.nLevelId, 2) // wilderness (non-town)

  // Player unit (type=0, guid=1)
  const pPlayer = m.alloc(0x100)
  const pPlayerPath = m.alloc(D2DynamicPathStrc_SIZE)
  const pPlayerData = m.alloc(0x100)
  const pSkillList = m.alloc(0x20)
  m.setU32(pPlayer + 0x00, 0)
  m.setU32(pPlayer + 0x04, 1) // Sorceress
  m.setU32(pPlayer + 0x0c, 1)
  m.setU32(pPlayer + 0x10, 1) // neutral
  m.setU32(pPlayer + 0x14, pPlayerData)
  m.setU32(pPlayer + 0x20, 0x12345678)
  m.setU32(pPlayer + 0x24, 0x9abcdef0)
  m.setU32(pPlayer + 0x2c, pPlayerPath)
  m.setU32(pPlayer + 0x60, m.alloc(0x80)) // pInventory
  m.setU32(pPlayer + 0x80, pGame)
  m.setU32(pPlayer + 0xa8, pSkillList)
  m.setU32(pPlayer + 0xc4, 0x0c) // selectable/attackable
  m.set(pPlayerPath, D2DynamicPathStrc.wPosX, 100)
  m.set(pPlayerPath, D2DynamicPathStrc.wPosY, 100)
  m.set(pPlayerPath, D2DynamicPathStrc.pRoom, pRoom)
  m.set(pPlayerPath, D2DynamicPathStrc.pUnit, pPlayer)
  STATLIST_CreateEx113c(m, pPlayer, 0, pGame, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 6, 500 << 8, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 7, 500 << 8, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 8, 500 << 8, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 9, 500 << 8, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 12, 20, 0)
  // Attach STATE_ALIGNMENT (0x69) statlist with STAT_ALIGNMENT (172) = 2 (friendly/player)
  const pPlayerAlign = STATLIST_AllocList113c(m, 0, 0, 1, 0x69, 0)
  STATLIST_SetState113c(m, pPlayerAlign, 0x69)
  STATLIST_MergeStatLists113c(m, pPlayer, pPlayerAlign, 1)
  STATLIST_SetStat113c(m, pPlayerAlign, 172, 2, 0)
  STATES_ToggleState113c(m, pPlayer, 0x69, 1)
  UNITS_SetRoom113c(m, pPlayer, pRoom)
  SUNIT_InsertServerUnit113c(m, pGame, pPlayer)

  // Monster unit (type=1, guid=2)
  const pMonster = m.alloc(0x100)
  const pMonsterPath = m.alloc(D2DynamicPathStrc_SIZE)
  const pMonsterData = m.alloc(0x100)
  m.setU32(pMonster + 0x00, 1)
  m.setU32(pMonster + 0x04, 1)
  m.setU32(pMonster + 0x0c, 2)
  m.setU32(pMonster + 0x10, 1)
  m.setU32(pMonster + 0x14, pMonsterData)
  m.setU32(pMonster + 0x20, 0x23456789)
  m.setU32(pMonster + 0x24, 0x11223344)
  m.setU32(pMonster + 0x2c, pMonsterPath)
  m.setU32(pMonster + 0x80, pGame)
  m.setU32(pMonster + 0xc4, 0x0c)
  m.set(pMonsterPath, D2DynamicPathStrc.wPosX, 102)
  m.set(pMonsterPath, D2DynamicPathStrc.wPosY, 100)
  m.set(pMonsterPath, D2DynamicPathStrc.pRoom, pRoom)
  m.set(pMonsterPath, D2DynamicPathStrc.pUnit, pMonster)
  STATLIST_CreateEx113c(m, pMonster, 0, pGame, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 6, 400 << 8, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 7, 400 << 8, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 12, 15, 0)
  UNITS_SetRoom113c(m, pMonster, pRoom)
  SUNIT_InsertServerUnit113c(m, pGame, pMonster)

  // Link units into room unit list
  m.set(pRoom, D2ActiveRoomStrc.pUnitFirst, pPlayer)
  m.setU32(pPlayer + 0xe8, pMonster)
  m.setU32(pMonster + 0xe8, 0)

  // Missile unit (type=3, guid=3, owned by player)
  const pMissile = m.alloc(0x100)
  const pMissilePath = m.alloc(D2DynamicPathStrc_SIZE)
  const pMissileData = m.alloc(0x40)
  m.setU32(pMissile + 0x00, 3)
  m.setU32(pMissile + 0x04, 1)
  m.setU32(pMissile + 0x0c, 3)
  m.setU32(pMissile + 0x10, 0)
  m.setU32(pMissile + 0x14, pMissileData)
  m.setU32(pMissile + 0x20, 0x33334444)
  m.setU32(pMissile + 0x24, 0x55556666)
  m.setU32(pMissile + 0x2c, pMissilePath)
  m.setU32(pMissile + 0x80, pGame)
  m.setU32(pMissile + 0x94, 0) // owner type = player
  m.setU32(pMissile + 0x98, 1) // owner guid = 1
  m.setU32(pMissile + 0xc8, 1 << 10) // bit 10 = has owner
  m.set(pMissilePath, D2DynamicPathStrc.wPosX, 100)
  m.set(pMissilePath, D2DynamicPathStrc.wPosY, 100)
  m.set(pMissilePath, D2DynamicPathStrc.pRoom, pRoom)
  m.set(pMissilePath, D2DynamicPathStrc.pUnit, pMissile)
  STATLIST_CreateEx113c(m, pMissile, 0, pGame, 0)
  MISSILE_SetSkill113c(m, pMissile, 1)
  MISSILE_SetLevel113c(m, pMissile, 5)
  UNITS_SetRoom113c(m, pMissile, pRoom)

  return {
    m,
    pDataTables,
    pSkillsTxt,
    pMissilesTxt,
    pStatesTxt,
    pMonStatsTxt,
    pPetTypeTxt,
    pSkillCode,
    pMissileCode,
    pGame,
    pRoom,
    pGrid,
    pLevel,
    pPlayer,
    pPlayerPath,
    pPlayerData,
    pMonster,
    pMonsterPath,
    pMonsterData,
    pMissile,
    pMissilePath,
    pMissileData,
  }
}

describe('Phase 2 Server Stage 2 (srv-s2) v1.13c parity regressions (#2146-#2151)', () => {
  it('#2146 SRV-S2-0x6FC5ADD0-01 + sibling 0x6FC5AD70 & #2151 SRV-S2-0x6FC59510-01: missile collide filter ctx layout and live canonical dispatch', () => {
    const env = createS2Env()
    const { m, pGame, pRoom, pGrid, pPlayer, pMonster, pMissile, pMissilePath, pMissilesTxt } = env
    const m1 = (pMissilesTxt + 1 * 0x1a4) >>> 0
    m.setU8(m1 + 0x04, 0x10) // dwMissileFlags bit 4 set (for CollideType=7 test)
    m.setU8(m1 + 0x187, 0) // CollideFriend = 0
    m.setU8(m1 + 0x188, 0) // NextHit = 0

    // Exact v1.13c D2MissileSrvCollideCtxStrc: {+0: pGame, +4: pMissile, +8: pOwner, +0xC: pMissilesTxt}
    const pCtx = m.alloc(0x10)
    m.setU32(pCtx + 0x00, pGame)
    m.setU32(pCtx + 0x04, pMissile)
    m.setU32(pCtx + 0x08, pPlayer)
    m.setU32(pCtx + 0x0c, m1)

    // 0x6FC5ADD0: rejects player (type 0), accepts hostile monster (type 1)
    beginVaTrace113c()
    expect(MISSILES_TargetFilter_MonstersOnly_6FC5ADD0_113c(m, pPlayer, pCtx)).toBe(0)
    expect(MISSILES_TargetFilter_MonstersOnly_6FC5ADD0_113c(m, pMonster, pCtx)).toBe(1)
    const vasAdd0 = endVaTrace113c()
    expect(vasAdd0.has('D2Game:0x6FC5ADD0')).toBe(true)

    // Sibling 0x6FC5AD70: rejects unaligned monster (alignment 0), accepts alignment-2 monster with CollideFriend=1
    m.setU8(m1 + 0x187, 1) // CollideFriend = 1 so aligned ally can collide
    expect(MISSILES_TargetFilter_PlayersAndAlignedMonsters_6FC5AD70_113c(m, pMonster, pCtx)).toBe(0)
    const pMonAlign = STATLIST_AllocList113c(m, 0, 1, 2, 0x69, 0)
    STATLIST_SetState113c(m, pMonAlign, 0x69)
    STATLIST_MergeStatLists113c(m, pMonster, pMonAlign, 1)
    STATLIST_SetStat113c(m, pMonAlign, 172, 2, 0)
    STATES_ToggleState113c(m, pMonster, 0x69, 1)
    beginVaTrace113c()
    expect(MISSILES_TargetFilter_PlayersAndAlignedMonsters_6FC5AD70_113c(m, pMonster, pCtx)).toBe(1)
    const vasAd70 = endVaTrace113c()
    expect(vasAd70.has('D2Game:0x6FC5AD70')).toBe(true)
    STATLIST_SetStat113c(m, pMonAlign, 172, 0, 0)
    STATES_ToggleState113c(m, pMonster, 0x69, 0)
    m.setU8(m1 + 0x187, 0)

    // Live dispatch in MISSILE_SrvDo01_LinearProjectile113c (0x6FC5F320) uses canonical exports for CollideMode 1, 2, 7
    const pGridCells = m.get(pGrid, D2RoomCollisionGridStrc.pMapStart)
    const cellMissile = (100 - 80) * 40 + (100 - 80) // missile pos (100, 100) for PATH_GetOrCheckLastCollisionMask
    const cellStep = (100 - 80) * 40 + (102 - 80) // saved step (102, 100) where monster / other missile sits
    m.setU16(pGridCells + cellMissile * 2, 0x01c0)
    m.setU16(pGridCells + cellStep * 2, 0x01c0)
    m.setU8(m1 + 0x18a, 1) // bSize = 1 (read by UNITS_GetUnitSizeX113c for UNIT_MISSILE)
    m.setU32(pMissilePath + 0x7c, 0) // dwVelocity = 0 (skip stepping; PATH_GetOrCheckLastCollisionMask checks pGrid)
    m.setU32(pMissilePath + 0x34, 0x20000) // PATH_FLAG_SAVED_STEPS
    m.setU32(pMissilePath + 0x44, 1) // unitSize = 1
    m.setU32(pMissilePath + 0x1d4, 1) // nSavedSteps = 1
    m.setU16(pMissilePath + 0x1d8, 102)
    m.setU16(pMissilePath + 0x1da, 100)
    m.setU32(pMissile + 0x10, 2) // CollideType = 2 -> 0x6FC5ADD0
    MISSILE_SetRemainingFrames113c(m, pMissile, 10)
    MISSILE_SetActivateFrame113c(m, pMissile, 100)

    beginVaTrace113c()
    MISSILE_SrvDo01_LinearProjectile113c(m, pMissile, pGame)
    const vasMode2 = endVaTrace113c()
    expect(vasMode2.has('D2Game:0x6FC5ADD0')).toBe(true)

    // Mode 7 -> canonical 0x6FC59510 with missile unit in room at (102, 100)
    const pOtherMissile = m.alloc(0x100)
    const pOtherPath = m.alloc(D2DynamicPathStrc_SIZE)
    const pOtherData = m.alloc(0x40)
    m.setU32(pOtherMissile + 0x00, 3)
    m.setU32(pOtherMissile + 0x04, 1)
    m.setU32(pOtherMissile + 0x0c, 99)
    m.setU32(pOtherMissile + 0x14, pOtherData)
    m.setU32(pOtherMissile + 0x2c, pOtherPath)
    m.setU32(pOtherMissile + 0x80, pGame)
    m.set(pOtherPath, D2DynamicPathStrc.wPosX, 102)
    m.set(pOtherPath, D2DynamicPathStrc.wPosY, 100)
    m.set(pOtherPath, D2DynamicPathStrc.pRoom, pRoom)
    STATLIST_CreateEx113c(m, pOtherMissile, 0, pGame, 0)
    m.setU32(pMonster + 0xe8, pOtherMissile)
    m.setU32(pMissile + 0x10, 7) // CollideType = 7 -> 0x6FC59510
    MISSILE_SetRemainingFrames113c(m, pMissile, 10)

    beginVaTrace113c()
    MISSILE_SrvDo01_LinearProjectile113c(m, pMissile, pGame)
    const vasMode7 = endVaTrace113c()
    expect(vasMode7.has('D2Game:0x6FC59510')).toBe(true)
  })

  it('#2147 SRV-S2-0x6FC5D320-01: SrvDo[2] (0x6FC61B80) passes SrvCalc1 as nVelFlag (arg6) with nRangeOverride=0 (arg3)', () => {
    const env = createS2Env()
    const { m, pGame, pRoom, pMissile, pMissilePath, pMissilesTxt } = env
    const mParent = (pMissilesTxt + 1 * 0x1a4) >>> 0
    const mCloud = (pMissilesTxt + 2 * 0x1a4) >>> 0

    // Parent missile (viper_poisjav model): SubMissile1=2, dwSrvCalc1=offset 0x08 (evaluates to 3)
    m.setU16(mParent + 0x18, 2)
    m.setU32(mParent + 0x80, 0x08)

    // Sub-missile (viper_poisjavcloud model): Range=60 (+0x96), LevRange=0 (+0x98), SubLoop=1 (+0x180), SubStart=10 (+0x181), SubStop=19 (+0x182)
    m.setU16(mCloud + 0x96, 60) // wRange
    m.setU16(mCloud + 0x98, 0) // wLevRange
    m.setU8(mCloud + 0x180, 1) // bSubLoop = 1
    m.setU8(mCloud + 0x181, 10) // bSubStart = 10
    m.setU8(mCloud + 0x182, 19) // bSubStop = 19

    // Mark parent missile path flag 0x08 (moved) so 0x6FC5D320 spawns trailing cloud
    m.setU32(pMissilePath + 0x34, 0x08)
    m.setU32(pMissilePath + 0x20, 0) // velocity 0 so linear step doesn't fail
    m.setU32(env.pMissileData + 0x14, 20)
    MISSILE_SetLevel113c(m, pMissile, 11)

    const prevFirst = m.get(pRoom, D2ActiveRoomStrc.pUnitFirst)
    MISSILE_SrvDo_LinearWithTrailingCalc80SubMissile_6FC61B80_113c(m, pGame, pMissile)
    const spawned = m.get(pRoom, D2ActiveRoomStrc.pUnitFirst)
    expect(spawned).not.toBe(prevFirst)
    expect(m.u32(spawned)).toBe(3) // UNIT_MISSILE
    expect(m.u32(spawned + 0x04)).toBe(2) // sub-missile class 2
    // v1.13c: dwFlags = 0x000D -> 60 + (19 - 10) * (2 * 11 - 2) = 240 frames (NOT 3 frames!)
    expect(MISSILE_GetTotalFrames113c(m, spawned)).toBe(240)
    expect(MISSILE_GetRemainingFrames113c(m, spawned)).toBe(240)
  })

  it('#2148 SRV-S2-0x6FC6F090-01 + sibling sweep: Iron Maiden / Thorns / AttackerTakesDamage execute ApplySideEffectsAndKill strictly once', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pMonster, pSkillsTxt } = env
    const sIm = (pSkillsTxt + 76 * 0x23c) >>> 0
    m.setU16(sIm + 0x82, 55) // wAuraTargetState = 55 (STATE_IRONMAIDEN)
    m.setU16(sIm + 0x12e, 0x4001) // ResultFlags
    m.setU32(sIm + 0x130, 0) // HitFlags
    m.setU32(sIm + 0x134, 0x8d) // HitClass
    m.setU32(sIm + 0x138, 0x10) // calc1 = 100%

    // Apply Iron Maiden state 55 statlist (owned by pPlayer) onto pMonster (the cursed attacker)
    const pImList = STATLIST_AllocList113c(m, 0, 0, 1, 55, 0)
    STATLIST_SetState113c(m, pImList, 55)
    STATLIST_MergeStatLists113c(m, pMonster, pImList, 1)
    STATES_ToggleState113c(m, pMonster, 55, 1)

    const pDmgIn = m.alloc(0x70)
    m.setU32(pDmgIn + 0x08, 100 << 8)

    let sideEffectFlagsCalls = 0
    const prevDefaultHooks = getDefaultSUnitDmgHooks113c()
    setDefaultSUnitDmgHooks113c({
      onUnitFlagsUpdated: () => {
        sideEffectFlagsCalls++
      },
    })
    try {
      // 1. Iron Maiden (0x6FC6F090): pUnit = pMonster (cursed melee attacker), pTarget = pPlayer (defender)
      const rc = SKILLS_IronMaidenThornsReflectDamage_6FC6F090_113c(
        m,
        pGame,
        5,
        pMonster,
        pPlayer,
        pDmgIn,
        76,
        5,
      )
      expect(rc).toBe(1)
      expect(sideEffectFlagsCalls).toBe(1)

      // 2. Sibling 0x6FCB8A70 (Thorns reflect in a1c-post150)
      sideEffectFlagsCalls = 0
      STATLIST_SetUnitStat113c(m, pPlayer, 0x83, 100, 0) // item_thorns_percent = 100
      SUNITDMG_ApplyOpenWoundsAndCrushingBlowSideEffects113c(m, pMonster, pGame, pPlayer, pDmgIn)
      expect(sideEffectFlagsCalls).toBe(1)

      // 3. Sibling 0x6FCCD6C0 (Attacker Takes Cold Damage in k2-w4b7)
      sideEffectFlagsCalls = 0
      STATLIST_SetUnitStat113c(m, pPlayer, 0x4e, 25, 0) // item_attackertakesdamage = 25
      ITEMMODS_ApplyAttackerTakesDamage_6FCCD6C0_113c(m, pGame, pPlayer, pMonster, 0, (0x4e << 16) >>> 0)
      expect(sideEffectFlagsCalls).toBe(1)
    } finally {
      setDefaultSUnitDmgHooks113c(prevDefaultHooks)
    }
  })

  it('#2148 SRV-S2-0x6FCB2CC0-01: radial callback calls canonical 0x6FCC10B0 and forwards explicit and scoped combatHooks', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pMonster } = env
    const pSrcDmg = m.alloc(0x70)
    m.setU16(pSrcDmg + 0x04, 0x0001) // RESULTFLAG_HIT
    m.setU32(pSrcDmg + 0x10, 50 << 8) // fire damage

    const pAuraCtx = m.alloc(0x10)
    m.setU32(pAuraCtx + 0x00, pGame)
    m.setU32(pAuraCtx + 0x04, pPlayer)
    m.setU32(pAuraCtx + 0x0c, pSrcDmg)

    let scopedFlagHits = 0
    const scopedHooks: SUnitDmgHooks113c = {
      onUnitFlagsUpdated: () => {
        scopedFlagHits++
      },
    }
    beginVaTrace113c()
    withScopedRadialCombatHooks113c(scopedHooks, () => {
      expect(SKILLS_RadialAvoidAndApplyDamageCallback_6FCB2CC0_113c(m, pAuraCtx, pMonster)).toBe(1)
    })
    const vas = endVaTrace113c()
    expect(vas.has('D2Game:0x6FCB2CC0')).toBe(true)
    expect(vas.has('D2Game:0x6FCC10B0')).toBe(true)
    expect(scopedFlagHits).toBe(1)

    // Explicit combatHooks parameter also works directly
    let explicitFlagHits = 0
    expect(
      SKILLS_RadialAvoidAndApplyDamageCallback_6FCB2CC0_113c(m, pAuraCtx, pMonster, {
        onUnitFlagsUpdated: () => {
          explicitFlagHits++
        },
      }),
    ).toBe(1)
    expect(explicitFlagHits).toBe(1)
  })

  it('#2148 SRV-S2-0x6FCC37D0-01 & #2151 SRV-S2-0x6FCCDB30-01: Event 9 item auras dispatch SrvDo 66/81/82 and bypass unrelated charged pUsedSkill / town check', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pSkillsTxt, pLevel } = env

    // Skill 102 (Holy Fire, SrvDo=66), Skill 114 (Holy Freeze, SrvDo=81), Skill 124 (Redemption, SrvDo=82)
    for (const [sid, srvDo, auraState] of [
      [102, 66, 2],
      [114, 81, 3],
      [124, 82, 4],
    ] as const) {
      const rec = (pSkillsTxt + sid * 0x23c) >>> 0
      m.setU8(rec + 0x04, 0x20) // aura flag (bit 5)
      m.setU8(rec + 0x05, 0x80) // immediate flag (bit 7), inTown=0
      m.setU16(rec + 0x2e, srvDo) // wSrvDoFunc
      m.setU16(rec + 0x80, auraState) // wAuraState
      m.setU16(rec + 0x82, auraState) // wAuraTargetState
      m.setU32(rec + 0x64, 0x0c) // dwAuraLenCalc / range calc = 20
      STATLIST_SetUnitStat113c(m, pPlayer, 0x97, 12, sid) // stat 151 (item_aura) = lvl 12
    }

    // Attach an unrelated 0-charge item skill as pUsedSkill — must NOT abort or override item aura!
    const pChargedSkill = m.alloc(0x40)
    m.setU32(pChargedSkill + 0x00, (pSkillsTxt + 50 * 0x23c) >>> 0)
    m.setU32(pChargedSkill + 0x0c, 0) // flags = 0
    m.setU32(pChargedSkill + 0x34, 0x7777) // nOwnerItemGuid != 0 (charged item skill)
    m.setU32(pChargedSkill + 0x38, 0) // 0 charges left
    SKILLS_SetUsedSkillMemPort113c(m, pPlayer, pChargedSkill)

    // Event 9 ticks for SrvDo 66, 81, 82 must execute their real SrvDo VAs
    beginVaTrace113c()
    SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c(m, pGame, pPlayer, 1, 102)
    SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c(m, pGame, pPlayer, 2, 114)
    SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c(m, pGame, pPlayer, 3, 124)
    const vasEv9 = endVaTrace113c()
    expect(vasEv9.has('D2Game:0x6FCBAF50')).toBe(true) // SrvDo[66]
    expect(vasEv9.has('D2Game:0x6FCBABC0')).toBe(true) // SrvDo[81]
    expect(vasEv9.has('D2Game:0x6FCBA400')).toBe(true) // SrvDo[82]

    // 0x6FCCDB30 immediate item-aura equip trigger for non-65 SrvDo (66)
    beginVaTrace113c()
    SKILLS_RestartAuraEvent9AndTriggerOnSkillChange_6FCCDB30_113c(m, pPlayer, pGame, 1, 102, 12)
    const vasRestart = endVaTrace113c()
    expect(vasRestart.has('D2Game:0x6FCCDB30')).toBe(true)
    expect(vasRestart.has('D2Game:0x6FCBAF50')).toBe(true)

    // In town (level 1) with pUsedSkill === 0: 0x6FCC19A0 skips the in-town check (0x6FCC1A21)
    m.set(pLevel, D2DrlgLevelStrc.nLevelId, 1)
    SKILLS_SetUsedSkillMemPort113c(m, pPlayer, 0)
    let calledLevel = 0
    const rcTown = SKILLS_ExecuteSkillDoFunc113c(
      m,
      pPlayer,
      pGame,
      102,
      15,
      1,
      1,
      0,
      (_idx, _sid, lvl) => {
        calledLevel = lvl
        return 1
      },
    )
    expect(rcTown).toBe(1)
    expect(calledLevel).toBe(15)
  })

  it('#2149 SRV-S2-0x6FCC20C0-01: Attack in meleeonly state (mask 0x26) returns 0x6FCC20C0 result verbatim and forwards combatHooks', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pPlayerPath, pMonster } = env

    // Mark state 139 (Werewolf) in state mask 0x26 (meleeonly) table at pDataTables + 0xCC + 0x26*4
    const pMask26 = m.u32(env.pDataTables + 0xcc + 0x26 * 4) >>> 0
    const state139Word = (pMask26 + ((139 >>> 5) << 2)) >>> 0
    m.setU32(state139Word, (m.u32(state139Word) | (1 << (139 & 31))) >>> 0)
    STATES_ToggleState113c(m, pPlayer, 139, 1)

    // (a) Invalid/self path target -> 0x6FCC20C0 returns 0, SrvDoFunc_001_Attack113c returns 0 (NOT 1)
    PATH_SetTargetUnit113c(m, pPlayerPath, 0)
    expect(SrvDoFunc_001_Attack113c(m, pGame, pPlayer, 0, 1)).toBe(0)

    // (b) Valid target -> forwards hooks to SUNITDMG_ExecuteEvents113c and returns 1
    m.set(env.pMonsterPath, D2DynamicPathStrc.wPosX, 101) // adjacent within melee reach
    m.setU32(pPlayer + 0x20, 1)
    m.setU32(pPlayer + 0x24, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 19, 50000, 0) // high AR to guarantee melee hit
    STATLIST_SetUnitStat113c(m, pPlayer, 21, 10, 0) // min dmg
    STATLIST_SetUnitStat113c(m, pPlayer, 22, 10, 0) // max dmg
    UNITS_SetTargetUnitForDynamicUnit113c(m, pPlayer, pMonster)
    let hookFired = false
    const rcHit = SrvDoFunc_001_Attack113c(m, pGame, pPlayer, 0, 1, {
      onPreClampDamageResolved: () => {
        hookFired = true
      },
      onDamagedInMeleeEvents: () => {
        hookFired = true
      },
      onUnitFlagsUpdated: () => {
        hookFired = true
      },
    })
    expect(rcHit).toBe(1)
    expect(hookFired).toBe(true)
  })

  it('#2149 SRV-S2-0x6FCD60C0-01: MonsterLeapStep landing PATH_SetType(0x65) uses exact v1.13c .rdata dwords without crashing SparseMemory113c', () => {
    // Test with zeroFillTables=false so 0x6FDE42CC / 0x6FDE4314 are NOT pre-zeroed
    const env = createS2Env({ seedPathGlobals: true, zeroFillTables: false })
    const { m, pGame, pMonster, pMonsterPath, pSkillsTxt } = env

    // Verify ensureD2CommonPathGlobals113c seeded exact D2Common.dll .rdata dwords
    expect(m.u32(0x6fde42cc)).toBe(0x6372756f)
    expect(m.u32(0x6fde4314)).toBe(0x6fdb77f0)

    // Set up pUsedSkill on monster with flags=0x100 and dest == curPos (102, 100)
    const pSkillList = m.alloc(0x20)
    const pSkill = m.alloc(0x40)
    m.setU32(pSkill + 0x00, (pSkillsTxt + 165 * 0x23c) >>> 0)
    m.setU32(pSkill + 0x0c, 0x100) // landing flag
    SKILLS_SetParam1113c(m, pSkill, 102)
    SKILLS_SetParam2113c(m, pSkill, 100)
    m.setU32(pSkillList + 0x10, pSkill)
    m.setU32(pMonster + 0xa8, pSkillList)
    m.setU32(pMonsterPath + 0x3c, 7) // prev path type = 7 (not 8 or 11)
    m.setU32(pMonsterPath + 0x34, 0)

    expect(SKILLS_SrvDo_MonsterLeapStep_6FCD60C0_113c(m, pGame, pMonster, 165, 1)).toBe(1)
    expect(m.u32(pMonsterPath + 0x3c)).toBe(0x65)
    expect(m.u32(pMonsterPath + 0x40)).toBe(7) // saved dwPrevPathType because 0x6FDB77F0 has bit 0x2000
    expect(m.u32(pMonsterPath + 0x34)).toBe(0x6fdb77f0)
    expect(m.u32(pMonsterPath + 0x98)).toBe(0x6372756f)

    // Also verify PATH_SetType113c on unbootstrapped SparseMemory113c falls back to exact v1.13c .rdata dwords
    const mBare = new SparseMemory113c()
    const pBarePath = mBare.alloc(D2DynamicPathStrc_SIZE)
    mBare.setU32(pBarePath + 0x3c, 4)
    PATH_SetType113c(mBare, pBarePath, 0x65)
    expect(mBare.u32(pBarePath + 0x34)).toBe(0x6fdb77f0)
    expect(mBare.u32(pBarePath + 0x98)).toBe(0x6372756f)
  })

  it('#2150 SRV-S2-0x6FCB67B0-01: timed state expiry clamps player pet cap via canonical 0x6FCB6EA0 -> 0x6FCB67B0 -> 0x6FCB7B50', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pPlayerData, pMonster, pPetTypeTxt } = env

    // PetType 3 (Skeleton) baseMax = 1
    m.setU16(pPetTypeTxt + 3 * 0xe0 + 0x0a, 1)

    // Set up player pet container with nCurCount=2, nMax=2, and two pet nodes in bucket 3
    const pPetsContainer = m.alloc(0x10)
    const pPetArray = m.alloc(16 * 12)
    m.setU32(pPetsContainer, pPetArray)
    m.setU32(pPlayerData + 0x44, pPetsContainer)

    const pPetNode1 = m.alloc(0x10)
    const pPetNode2 = m.alloc(0x10)
    m.setU32(pPetNode1 + 0x00, 3) // petType
    m.setU32(pPetNode1 + 0x04, m.u32(pMonster + 0x0c)) // guid = 2 (pMonster)
    m.setU32(pPetNode1 + 0x08, pPetNode2)
    m.setU32(pPetNode2 + 0x00, 3)
    m.setU32(pPetNode2 + 0x04, 999)
    m.setU32(pPetNode2 + 0x08, 0)

    const pBucket3 = (pPetArray + 3 * 12) >>> 0
    m.setU32(pBucket3 + 0x00, pPetNode1)
    m.setU32(pBucket3 + 0x04, 2) // nCurCount = 2
    m.setU32(pBucket3 + 0x08, 2) // nMax = 2

    // Trigger STATES_OnTimedStateRemoved113c with NO hooks.despawnExcessPet
    beginVaTrace113c()
    STATES_OnTimedStateRemoved113c(m, pPlayer, 10, 0)
    const vas = endVaTrace113c()
    expect(vas.has('D2Game:0x6FCB6EA0')).toBe(true)
    expect(vas.has('D2Game:0x6FCB67B0')).toBe(true)
    expect(vas.has('D2Game:0x6FCB7B50')).toBe(true)
    expect(m.u32(pBucket3 + 0x08)).toBe(1) // new cap
    expect(m.u32(pBucket3 + 0x04)).toBe(1) // excess pet unsummoned
  })

  it('#2150 SRV-S2-0x6FCC2EE0-01: SKILLS_RegisterSummonedMonsterPet passes (pOwner, pGame) unswapped without corrupting pGame+0x14', () => {
    const env = createS2Env()
    const { m, pGame, pMonster, pMonsterData } = env

    // Place a sentinel at [[pGame + 0x14] + 0x40] to prove pGame is never misread as pOwner
    const pGameSub14 = m.alloc(0x80)
    m.setU32(pGame + 0x14, pGameSub14)
    m.setU32(pGameSub14 + 0x40, 0xdeadbeef)

    // Create an old linked monster (guid=42, summon bit 8 set in +0xC8 so SUNIT_FreeUnit113c runs)
    const pOldLinked = m.alloc(0x100)
    m.setU32(pOldLinked + 0x00, 1)
    m.setU32(pOldLinked + 0x04, 1)
    m.setU32(pOldLinked + 0x0c, 42)
    m.setU32(pOldLinked + 0xc8, 1 << 8)
    m.setU32(pOldLinked + 0x80, pGame)
    SUNIT_InsertServerUnit113c(m, pGame, pOldLinked)
    m.setU32(pMonsterData + 0x40, 42)

    // Create a new pet unit (guid=77)
    const pNewPet = m.alloc(0x100)
    m.setU32(pNewPet + 0x00, 1)
    m.setU32(pNewPet + 0x0c, 77)

    // pSummonArg with bFlags = 0x02, pOwner = pMonster, petType = 0, count = 1
    const pSummonArg = m.alloc(0x30)
    m.setU8(pSummonArg + 0x00, 0x02)
    m.setU32(pSummonArg + 0x04, pMonster)
    m.setU32(pSummonArg + 0x1c, 0)
    m.setU32(pSummonArg + 0x20, 1)

    beginVaTrace113c()
    SKILLS_RegisterSummonedMonsterPet_6FCC3090_113c(m, pSummonArg, pNewPet, pGame)
    const vas = endVaTrace113c()
    expect(vas.has('D2Game:0x6FCC2EE0')).toBe(true)
    expect(m.u32(pGameSub14 + 0x40)).toBe(0xdeadbeef) // NOT corrupted!
    expect(m.u32(pMonsterData + 0x40)).toBe(77) // updated to new pet GUID

    // Null pUnit / pGame asserts when assertFault hook is absent
    expect(() => SKILLS_FreeOrDistributeExpForLinkedMonster_6FCC2EE0_113c(m, 0, pGame)).toThrow(
      D2CommonAssertError,
    )
    expect(() => SKILLS_FreeOrDistributeExpForLinkedMonster_6FCC2EE0_113c(m, pMonster, 0)).toThrow(
      D2CommonAssertError,
    )
  })

  it('#2150 SRV-S2-0x6FD11490-01 & #2151 SRV-S2-0x6FD112C0-01 / 0x6FD11420-01: triggered skill ItemTarget 2/3/4 use canonical exports without corpse-search crash', () => {
    const env = createS2Env()
    const { m, pGame, pRoom, pPlayer, pPlayerPath, pMonster, pSkillsTxt } = env

    // Skill 54: ItemTarget=2 (Teleport), Skill 74: ItemTarget=3 (Corpse Explosion), Skill 93: ItemTarget=4 (Bone Spirit)
    for (const [sid, itemTarget] of [
      [54, 2],
      [74, 3],
      [93, 4],
    ] as const) {
      const rec = (pSkillsTxt + sid * 0x23c) >>> 0
      m.setU8(rec + 0x05, 0x01) // inTown ok
      m.setU8(rec + 0x120, itemTarget) // bItemTarget
      m.setU16(rec + 0x16a, 1) // wItemEffect != 0
      m.setU16(rec + 0x2e, 0) // wSrvDoFunc = 0 (no-op do func)
      m.setU16(rec + 0x46, 0xffff)
    }

    const pOutType = m.alloc(4)
    const pOutId = m.alloc(4)
    const pOutX = m.alloc(4)
    const pOutY = m.alloc(4)

    // ItemTarget == 2 -> canonical 0x6FD112C0
    beginVaTrace113c()
    SKILLS_CastTriggeredSkillCore113c(m, 0, pPlayer, pGame, 54, 5, 0, 0, pOutType, pOutId, pOutX, pOutY, 1)
    const vas2 = endVaTrace113c()
    expect(vas2.has('D2Game:0x6FD112C0')).toBe(true)
    expect(m.u32(pOutX)).toBeGreaterThanOrEqual(80)
    expect(m.u32(pOutY)).toBeGreaterThanOrEqual(80)

    // ItemTarget == 3 -> canonical 0x6FD11490 -> 0x6FCBE810 -> 0x6FCBE2E0
    // (a) No corpses in room -> must return 0 cleanly (not read +0x08 pRoom as match count!)
    m.setU32(pOutType, 0)
    m.setU32(pOutId, 0)
    beginVaTrace113c()
    const rcNoCorpse = SKILLS_CastTriggeredSkillCore113c(
      m,
      pMonster,
      pPlayer,
      pGame,
      74,
      5,
      0,
      0,
      pOutType,
      pOutId,
      pOutX,
      pOutY,
      1,
    )
    const vas3Empty = endVaTrace113c()
    expect(vas3Empty.has('D2Game:0x6FD11490')).toBe(true)
    expect(vas3Empty.has('D2Game:0x6FCBE810')).toBe(true)
    expect(rcNoCorpse).toBe(0)

    // (b) Add a selectable corpse within radius 10 of pMonster (102, 100) -> finds corpse without crashing on anchorY
    const pCorpse = m.alloc(0x100)
    const pCorpsePath = m.alloc(D2DynamicPathStrc_SIZE)
    m.setU32(pCorpse + 0x00, 1) // UNIT_MONSTER
    m.setU32(pCorpse + 0x04, 1)
    m.setU32(pCorpse + 0x0c, 88)
    m.setU32(pCorpse + 0x10, 12) // MONMODE_DEAD
    m.setU32(pCorpse + 0x2c, pCorpsePath)
    m.setU32(pCorpse + 0x80, pGame)
    m.setU32(pCorpse + 0xc4, 0x01)
    m.set(pCorpsePath, D2DynamicPathStrc.wPosX, 104)
    m.set(pCorpsePath, D2DynamicPathStrc.wPosY, 100)
    m.set(pCorpsePath, D2DynamicPathStrc.pRoom, pRoom)
    m.set(pCorpsePath, D2DynamicPathStrc.pUnit, pCorpse)
    STATLIST_CreateEx113c(m, pCorpse, 0, pGame, 0)
    UNITS_SetRoom113c(m, pCorpse, pRoom)
    SUNIT_InsertServerUnit113c(m, pGame, pCorpse)
    m.setU32(pMonster + 0xe8, pCorpse)

    beginVaTrace113c()
    SKILLS_CastTriggeredSkillCore113c(
      m,
      pMonster,
      pPlayer,
      pGame,
      74,
      5,
      0,
      0,
      pOutType,
      pOutId,
      pOutX,
      pOutY,
      1,
    )
    const vas3Hit = endVaTrace113c()
    expect(vas3Hit.has('D2Game:0x6FD11490')).toBe(true)
    expect(vas3Hit.has('D2Game:0x6FCBE810')).toBe(true)
    expect(vas3Hit.has('D2Game:0x6FCBE2E0')).toBe(true)
    expect(m.u32(pOutType)).toBe(1)
    expect(m.u32(pOutId)).toBe(88)

    // ItemTarget == 4 -> canonical 0x6FD11420
    PATH_SetTargetUnit113c(m, pPlayerPath, 0)
    beginVaTrace113c()
    SKILLS_CastTriggeredSkillCore113c(
      m,
      0,
      pPlayer,
      pGame,
      93,
      5,
      0,
      0,
      pOutType,
      pOutId,
      pOutX,
      pOutY,
      1,
    )
    const vas4 = endVaTrace113c()
    expect(vas4.has('D2Game:0x6FD11420')).toBe(true)
  })

  it('#2151 SRV-S2-0x6FC47A10-01: Frenzy hit helper passes pDmgArg=0 to SUNITDMG_ExecuteEvents113c', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pSkillsTxt } = env
    const sFrenzy = (pSkillsTxt + 147 * 0x23c) >>> 0
    m.setU16(sFrenzy + 0x12e, 0x0001)

    // Target is UNIT_OBJECT (type=2) so SUNITDMG_AllocCombat113c returns 0
    const pObj = m.alloc(0x100)
    m.setU32(pObj + 0x00, 2)
    m.setU32(pObj + 0x0c, 55)
    m.setU32(pObj + 0x2c, m.alloc(0x40))
    STATLIST_CreateEx113c(m, pObj, 0, pGame, 0)

    let sideEffectCalls = 0
    const prevHooks = getDefaultSUnitDmgHooks113c()
    setDefaultSUnitDmgHooks113c({
      onUnitFlagsUpdated: () => {
        sideEffectCalls++
      },
    })
    try {
      const rc = SKILLS_ExecuteTargetedMeleeSkillHit_6FC47A10_113c(m, 147, pPlayer, pGame, pObj, 5)
      expect(rc).toBe(1)
      // Must NOT fall back to unlinked stack pDmg when AllocCombat created no combat node
      expect(sideEffectCalls).toBe(0)
    } finally {
      setDefaultSUnitDmgHooks113c(prevHooks)
    }
  })

  it('#2151 SRV-S2-0x6FC59DA0-01: SKILLS_DispatchSrvDoFunc_6FCBE420 falls back to registered dispatcher when hooks.w2b4 omitted or table unhydrated', () => {
    const env = createS2Env()
    const { m, pGame, pMonster, pMissile, pMissilesTxt } = env
    const m1 = (pMissilesTxt + 1 * 0x1a4) >>> 0
    m.setU32(m1 + 0x4c, 46) // sHitPar1 = SrvDoFunc 46

    const calls: Array<{ idx: number; sid: number; lvl: number; unit: number }> = []
    const prevDispatcher = getTriggeredSkillSrvDoDispatcher113c()
    registerTriggeredSkillSrvDoDispatcher113c((_mem, _g, u, idx, sid, lvl) => {
      calls.push({ idx, sid, lvl, unit: u })
      return 1
    })
    try {
      // 1. Hydrated 0x6FD274A8 table, no hooks.w2b4
      m.setU32(0x6fd274a8 + 1 * 4, 0x6fcc2c40)
      m.setU32(0x6fd274a8 + 46 * 4, 0x6fc63fa0)
      expect(MISSILES_SrvDmg05_DispatchSkillSrvDo_6FC59DA0_113c(m, pGame, pMissile, pMonster)).toBe(1)
      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({ idx: 46, sid: 1, lvl: 5, unit: pMissile })

      // 2. Unhydrated 0x6FD274A8 table (all zeros)
      m.setU32(0x6fd274a8 + 1 * 4, 0)
      m.setU32(0x6fd274a8 + 46 * 4, 0)
      expect(MISSILES_SrvDmg05_DispatchSkillSrvDo_6FC59DA0_113c(m, pGame, pMissile, pMonster)).toBe(1)
      expect(calls).toHaveLength(2)

      // 3. Direct call with pGame=0, pUnit=0 still returns raw pfn for isolated vector/unit tests
      m.setU32(0x6fd274a8 + 1 * 4, 0x6fcc2c40)
      m.setU32(0x6fd274a8 + 5 * 4, 0x6fcc2a40)
      expect(SKILLS_DispatchSrvDoFunc_6FCBE420_113c(m, 5, 0, 0, 0, 0)).toBe(0x6fcc2a40)
    } finally {
      registerTriggeredSkillSrvDoDispatcher113c(prevDispatcher)
    }
  })

  it('#2151 SRV-S2-0x6FC5EC10-01 + sibling 0x6FC5E8A0: writes pGame->pMemPool (+0x1C) into newly allocated D2StatListStrc+0x00', () => {
    const env = createS2Env()
    const { m, pGame, pMonster, pMissile, pSkillsTxt } = env
    const s1 = (pSkillsTxt + 1 * 0x23c) >>> 0
    m.setU16(s1 + 0x82, 14) // wAuraTargetState = 14
    m.setU32(s1 + 0x144, 0x0c) // calc4 = 20 frames
    m.setU32(s1 + 0x60, 0x0c) // auraLenCalc = 20 frames

    expect(MISSILES_SrvDmg30_ApplySkillStateAndAuraStatsCalc4_6FC5EC10_113c(m, pGame, pMissile, pMonster)).toBe(0)
    const pList14 = STATLIST_GetStatListFromUnitAndState113c(m, pMonster, 14) >>> 0
    expect(pList14).not.toBe(0)
    expect(m.u32(pList14 + 0x00)).toBe(0x55aa1234) // pGame->pMemPool

    // Sibling 0x6FC5E8A0 with state 15
    m.setU16(s1 + 0x82, 15)
    expect(MISSILES_SrvDmg29_ApplySkillStateAndAuraStatsCalc1_6FC5E8A0_113c(m, pGame, pMissile, pMonster)).toBe(3)
    const pList15 = STATLIST_GetStatListFromUnitAndState113c(m, pMonster, 15) >>> 0
    expect(pList15).not.toBe(0)
    expect(m.u32(pList15 + 0x00)).toBe(0x55aa1234)
  })

  it('#2151 SRV-S2-0x6FCB1A30-01, 0x6FCB3BC0-01, 0x6FCB4970-01: canonical 0x6FCBF210 / 0x6FCBFA30 / 0x6FCB1240 calls', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pPlayerPath, pMonster, pSkillsTxt } = env

    // 1. 0x6FCB1A30 (progressive elem charge + freeze)
    const sProg = (pSkillsTxt + 10 * 0x23c) >>> 0
    m.setU8(sProg + 0x1dc, 4) // EType = 4 (cold)
    m.setU16(sProg + 0x54, 150) // wAuraStat1 = 150 (charge count stat)
    m.setU32(sProg + 0x14c, 2) // dwParam2 = 2
    m.setU32(sProg + 0x21c, 40) // dwELen = 40 frames
    const pStatList = STATLIST_AllocList113c(m, 0, 0, 1, 5, 0)
    STATLIST_SetState113c(m, pStatList, 5)
    STATLIST_MergeStatLists113c(m, pPlayer, pStatList, 1)
    STATLIST_SetStat113c(m, pStatList, 0x15e, 10, 0)
    STATLIST_SetStat113c(m, pStatList, 0x15f, 5, 0)
    STATLIST_SetStat113c(m, pStatList, 150, 2, 0) // 2 charges
    const pDmg = m.alloc(0x70)

    beginVaTrace113c()
    SKILLS_ApplyProgressiveElemChargeWithFreeze_6FCB1A30_113c(m, pPlayer, pStatList, pDmg)
    const vas1a30 = endVaTrace113c()
    expect(vas1a30.has('D2Game:0x6FCB1A30')).toBe(true)
    expect(vas1a30.has('D2Game:0x6FCBF210')).toBe(true)
    expect(m.u8(pDmg + 0x05) & 0x40).toBe(0x40)

    // 2. 0x6FCB3BC0 (SrvDo[41] Phoenix Strike cluster missiles) -> canonical 0x6FCBFA30 + 0x6FCB1240
    const sCluster = (pSkillsTxt + 11 * 0x23c) >>> 0
    m.setU16(sCluster + 0x48, 1) // wSrvMissileA = 1
    m.setU32(sCluster + 0x38, 0x08) // dwCalc = 3 missiles
    PATH_SetTargetUnit113c(m, pPlayerPath, pMonster)

    beginVaTrace113c()
    expect(SKILLS_SrvDo_SpawnChargeScaledClusterMissiles_6FCB3BC0_113c(m, pGame, pPlayer, 11, 5)).toBe(1)
    const vas3bc0 = endVaTrace113c()
    expect(vas3bc0.has('D2Game:0x6FCB3BC0')).toBe(true)
    expect(vas3bc0.has('D2Game:0x6FCBFA30')).toBe(true)
    expect(vas3bc0.has('D2Game:0x6FCB1240')).toBe(true)

    // 3. 0x6FCB4970 (SrvDo[39] FoF/BoI area rain missiles) -> canonical 0x6FCB1240
    const sRain = (pSkillsTxt + 12 * 0x23c) >>> 0
    m.setU16(sRain + 0x48, 1) // wSrvMissileA = 1
    m.setU32(sRain + 0x38, 0x08) // radius = 3

    beginVaTrace113c()
    expect(SKILLS_SrvDo_SpawnChargeScaledAreaRainMissiles_6FCB4970_113c(m, pGame, pPlayer, 12, 5)).toBe(1)
    const vas4970 = endVaTrace113c()
    expect(vas4970.has('D2Game:0x6FCB4970')).toBe(true)
    expect(vas4970.has('D2Game:0x6FCB1240')).toBe(true)
  })

  it('#2151 SRV-S2-0x6FCD39F0-01: frees 0x2C-byte D2UnitFindDataStrc via freePoolMemory hook and Memory113c.free()', () => {
    const env = createS2Env()
    const { m, pGame, pPlayer, pPlayerPath, pMonster, pSkillsTxt } = env
    const sFetish = (pSkillsTxt + 177 * 0x23c) >>> 0
    m.setU32(sFetish + 0x154, 4) // Param4 = 4
    PATH_SetTargetUnit113c(m, pPlayerPath, pMonster)

    // 1. Tracking freePoolMemory hook (matching Fog.#10046 at 0x6FCD3B02)
    let allocatedPtr = 0
    const freedCalls: Array<{ pool: number; ptr: number; fileVa: number; line: number; zero: number }> = []
    expect(
      SKILLS_DoFindPotionOrGrimWardRadiusCurse_6FCD39F0_113c(m, pGame, pPlayer, 177, 2, {
        allocPoolMemory: (mem, _pool, size) => {
          allocatedPtr = mem.alloc(size) >>> 0
          return allocatedPtr
        },
        freePoolMemory: (_mem, pool, ptr, fileVa, line, zero) => {
          freedCalls.push({ pool, ptr, fileVa, line, zero })
        },
      }),
    ).toBe(1)
    expect(allocatedPtr).not.toBe(0)
    expect(freedCalls).toEqual([
      { pool: 0x55aa1234, ptr: allocatedPtr, fileVa: 0x6fd1b980, line: 0x465, zero: 0 },
    ])

    // 2. Freeing Memory113c backend without explicit hook calls m.free(pUnitFindData)
    const freedPtrs: number[] = []
    const freeingMem: Memory113c & { free(ptr: number): void } = Object.assign(
      Object.create(m) as Memory113c,
      {
        alloc: (size: number) => m.alloc(size),
        u8: (p: number) => m.u8(p),
        u16: (p: number) => m.u16(p),
        u32: (p: number) => m.u32(p),
        setU8: (p: number, v: number) => m.setU8(p, v),
        setU16: (p: number, v: number) => m.setU16(p, v),
        setU32: (p: number, v: number) => m.setU32(p, v),
        get: m.get.bind(m),
        set: m.set.bind(m),
        fill: m.fill.bind(m),
        free: (ptr: number) => {
          freedPtrs.push(ptr >>> 0)
        },
      },
    )
    expect(SKILLS_DoFindPotionOrGrimWardRadiusCurse_6FCD39F0_113c(freeingMem, pGame, pPlayer, 177, 2)).toBe(1)
    // Frees both pUnitsArray (inside UNITFINDS_FreeUnitFindData113c) and pUnitFindData (matching Fog.#10046)
    expect(freedPtrs.length).toBeGreaterThanOrEqual(2)
    expect(freedPtrs.every((p) => p > 0)).toBe(true)
  })
})
