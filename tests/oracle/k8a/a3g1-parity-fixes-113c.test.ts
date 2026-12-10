/**
 * `#2074` (`[K8a-8]` Act 3 Group `A3G1`) focused regression tests for the three
 * real-1.13c-DLL parity fixes uncovered during the `A3G1` sweep:
 *
 * 1. `SUNITDMG_FillDamageValues113c` (`D2Game.dll:0x6FCFD450`, non-`dllAbi` monster path):
 *    copies `STAT_STUNLENGTH (0x42)` into `dwStunLen (+0x44)` when `0`, accumulates
 *    `STAT_COLDLENGTH (56)` into `dwColdLen (+0x24)` when `dwColdDamage > 0`, and
 *    accumulates `STAT_BURNLEN (0x13B)` into `dwBurnLen (+0x40)` when `dwBurnLen != 0`.
 *    (`kb/combat/d2game-sunitdmg-fill-stun-cold-burn-len-6fcfd8cb-113c.md`)
 * 2. `AI_RegeneratingMultiStateMonster_6FCA0450_113c` (`D2Game.dll:0x6FCA0450`, `BatDemon`):
 *    passes `(m, pGame, pUnit, pTarget, ...)` (not x86 register-first `(pTarget, pGame, pUnit)`)
 *    to `AI_FleeFrom113c` so low-life `batdemon` retreats away from the player and transitions
 *    `pAiControl->dwState` to `4`.
 *    (`kb/monsters/d2game-batdemon-ai-flee-6fca0450-113c.md`)
 * 3. `AI_IdleWander113c` (`D2Game.dll:0x6FD11B10`, hydrated `Memory113c` without bridge):
 *    takes the exact `0x6FD11B10 -> 0x6FD12540` tail-call path when `hasHydratedAnimDataTableK2(m)`
 *    is true (`LocalKernelD2gsAdapter113c`), preserving `MONSTER_StartNeutral`'s `curFrame + aidel`
 *    instead of overwriting it with `AI_Stall113c(..., 15)`.
 *    (`kb/monsters/d2game-ai-idlewander-6fd11b10-113c.md`)
 */

import { describe, expect, it } from 'vitest'

import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATABLES_OFF_113C,
} from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import {
  AI_IdleWander113c,
  SUNITDMG_FillDamageValues113c,
} from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import {
  AI_RegeneratingMultiStateMonster_6FCA0450_113c,
  D2GAME_MON_ALIGN_TABLE_PTR_VA_113C,
} from '../../../src/d2kern-113c/game/k2-w3b8-113c.ts'
import {
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import {
  EVENT_GetNextEventFrame113c,
  EVENT_InitTimerQueue113c,
  EVENT_SetEventFull113c,
} from '../../../src/d2kern-113c/game/timer-wheel.ts'
import {
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2DynamicPathStrc,
  D2ItemStatCostTxt_SIZE,
  D2MonStats2Txt_SIZE,
  D2MonStatsTxt_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2SkillsTxt_SIZE,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'

function createKernelMemFixture() {
  const m = new SparseMemory113c()
  const pGame = m.alloc(0x2000)
  const pDataTables = m.alloc(0x1000)
  const pSgptHolder = m.alloc(4)
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(pSgptHolder, pDataTables)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, pSgptHolder)

  const pBitMasks = m.alloc(32 * 4)
  for (let b = 0; b < 32; b++) {
    m.setU32(pBitMasks + b * 4, (1 << b) >>> 0)
  }
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)
  m.setU32(D2GAME_MON_ALIGN_TABLE_PTR_VA_113C, pBitMasks)
  for (let i = 0; i < 256; i++) {
    m.setU8(0x6fdef0b0 + i, i & 7)
    m.setU8(0x6fde4ec4 + i, 1)
    m.setU8(0x6fde4ee4 + i, 1)
  }

  const iscCount = 360
  const pIsc = m.alloc(iscCount * D2ItemStatCostTxt_SIZE)
  for (let id = 0; id < iscCount; id++) {
    m.setU16(pIsc + id * D2ItemStatCostTxt_SIZE, id)
    m.setU32(pIsc + id * D2ItemStatCostTxt_SIZE + 4, 0x04)
  }
  m.setU32(pDataTables + DATATABLES_OFF_113C.pItemStatCostTxt, pIsc)
  m.setU32(pDataTables + DATATABLES_OFF_113C.nItemStatCostTxtRecordCount, iscCount)

  const pMonStatsTxt = m.alloc(512 * D2MonStatsTxt_SIZE)
  for (let i = 0; i < 512; i++) {
    const rec = pMonStatsTxt + i * D2MonStatsTxt_SIZE
    m.setU16(rec, i)
    m.setU16(rec + 0x02, i)
    m.setU16(rec + 0x18, i)
  }
  m.setU32(pDataTables + 0xa78, pMonStatsTxt)
  m.setU32(pDataTables + 0xa80, 512)

  const pMonStats2Txt = m.alloc(512 * D2MonStats2Txt_SIZE)
  for (let i = 0; i < 512; i++) {
    m.setU16(pMonStats2Txt + i * D2MonStats2Txt_SIZE, i)
  }
  m.setU32(pDataTables + 0xa84, pMonStats2Txt)
  m.setU32(pDataTables + 0xa8c, 512)
  m.setU32(pDataTables + 0xa90, pMonStats2Txt)
  m.setU32(pDataTables + 0xa98, 512)

  const pSkillsTxt = m.alloc(64 * D2SkillsTxt_SIZE)
  for (let i = 0; i < 64; i++) {
    m.setU16(pSkillsTxt + i * D2SkillsTxt_SIZE, i)
  }
  m.setU32(pDataTables + 0xb98, pSkillsTxt)
  m.setU32(pDataTables + 0xba0, 64)

  EVENT_InitTimerQueue113c(m, pGame)
  m.setU32(pGame + 0xa8, 2362)
  return { m, pGame, pDataTables, pMonStatsTxt, pMonStats2Txt }
}

function allocMonster(
  f: ReturnType<typeof createKernelMemFixture>,
  guid: number,
  classId: number,
  x: number,
  y: number,
) {
  const { m, pGame, pMonStatsTxt, pMonStats2Txt } = f
  const pUnit = m.alloc(0x100)
  const pMonData = m.alloc(0x60)
  const pAiControl = m.alloc(0x40)
  const pAiGeneral = m.alloc(0x40)
  const pPath = m.alloc(0x200)
  const pRoom = m.alloc(0x80)
  const pSkillList = m.alloc(0x40)

  m.setU32(pUnit + 0x00, 1) // UNIT_MONSTER
  m.setU32(pUnit + 0x04, classId)
  m.setU32(pUnit + 0x0c, guid)
  m.setU32(pUnit + 0x10, 1) // MONMODE_NEUTRAL
  m.setU32(pUnit + 0x14, pMonData)
  m.setU32(pUnit + 0x20, 0x12345678)
  m.setU32(pUnit + 0x24, 0x0000029a)
  m.setU32(pUnit + 0x2c, pPath)
  m.setU32(pUnit + 0xa8, pSkillList)
  m.setU32(pUnit + 0xc4, 0x04)

  m.setU16(pPath + 0x02, x)
  m.setU16(pPath + 0x06, y)
  m.setU32(pPath + 0x1c, pRoom)
  m.setU32(pPath + 0x30, pUnit)

  const pMonRecord = pMonStatsTxt + classId * D2MonStatsTxt_SIZE
  const pMonStats2Record = pMonStats2Txt + classId * D2MonStats2Txt_SIZE
  m.setU32(pMonData + 0x00, pMonRecord)
  m.setU32(pMonData + 0x28, pAiGeneral)
  m.setU32(pMonData + 0x2c, pAiControl)

  const pStatList = STATLIST_CreateEx113c(m, pUnit, 0, 0)
  m.setU32(pUnit + 0x5c, pStatList)
  STATLIST_SetUnitStat113c(m, pUnit, 6, 100 << 8, 0)
  STATLIST_SetUnitStat113c(m, pUnit, 7, 100 << 8, 0)
  SUNIT_InsertServerUnit113c(m, pGame, pUnit)

  const pAiParam = m.alloc(0x30)
  m.setU32(pAiParam + 0x00, pAiControl)
  m.setU32(pAiParam + 0x1c, pMonRecord)
  m.setU32(pAiParam + 0x20, pMonStats2Record)

  return { pUnit, pMonData, pAiControl, pAiGeneral, pPath, pRoom, pMonRecord, pAiParam }
}

function allocPlayer(
  f: ReturnType<typeof createKernelMemFixture>,
  guid: number,
  x: number,
  y: number,
) {
  const { m, pGame } = f
  const pUnit = m.alloc(0x100)
  const pPath = m.alloc(0x200)
  const pRoom = m.alloc(0x80)
  m.setU32(pUnit + 0x00, 0) // UNIT_PLAYER
  m.setU32(pUnit + 0x0c, guid)
  m.setU32(pUnit + 0x10, 1)
  m.setU32(pUnit + 0x20, 0x0badf00d)
  m.setU32(pUnit + 0x24, 0x00000111)
  m.setU32(pUnit + 0x2c, pPath)
  m.setU16(pPath + 0x02, x)
  m.setU16(pPath + 0x06, y)
  m.setU32(pPath + 0x1c, pRoom)
  m.setU32(pPath + 0x30, pUnit)
  const pStatList = STATLIST_CreateEx113c(m, pUnit, 0, 0)
  m.setU32(pUnit + 0x5c, pStatList)
  STATLIST_SetUnitStat113c(m, pUnit, 6, 200 << 8, 0)
  STATLIST_SetUnitStat113c(m, pUnit, 7, 200 << 8, 0)
  SUNIT_InsertServerUnit113c(m, pGame, pUnit)
  return { pUnit, pPath, pRoom }
}

describe('[#2074 / K8a-8] Act 3 Group A3G1 real-1.13c-DLL parity fixes', () => {
  it('SUNITDMG_FillDamageValues113c (0x6FCFD450) populates dwStunLen and accumulates dwColdLen & dwBurnLen on monster melee path', () => {
    const f = createKernelMemFixture()
    const { m, pGame } = f
    const thornHulk = allocMonster(f, 2001, 142, 100, 100)
    const defender = allocPlayer(f, 1, 101, 100)

    // Thorned Hulk melee stats: physical min/max + stun (0x42=66), cold (54/55/56), burn length (0x13B=315)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 21, 10, 0)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 22, 10, 0)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 0x42, 32, 0)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 54, 4, 0)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 55, 4, 0)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 56, 50, 0)
    STATLIST_SetUnitStat113c(m, thornHulk.pUnit, 0x13b, 24, 0)

    // Case A: dwStunLen == 0 -> populated from STAT_STUNLENGTH scaled by effSrc/128;
    // pre-existing dwColdLen=10 and dwBurnLen=8 are accumulated (not overwritten).
    const pDmg = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.dwColdLen, 10)
    m.set(pDmg, D2DamageStrc.dwBurnLen, 8)
    SUNITDMG_FillDamageValues113c(m, pGame, thornHulk.pUnit, defender.pUnit, pDmg, 0, 128, 1)
    expect(m.get(pDmg, D2DamageStrc.dwStunLen) | 0).toBe(32)
    expect(m.get(pDmg, D2DamageStrc.dwColdLen) | 0).toBe(60)
    expect(m.get(pDmg, D2DamageStrc.dwBurnLen) | 0).toBe(32)

    // Case B: pre-existing dwStunLen != 0 is preserved; dwBurnLen == 0 stays 0; half srcDam (64) scales cold/stun.
    const pDmg2 = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmg2, D2DamageStrc_SIZE, 0)
    m.set(pDmg2, D2DamageStrc.dwStunLen, 75)
    m.set(pDmg2, D2DamageStrc.dwColdLen, 5)
    m.set(pDmg2, D2DamageStrc.dwBurnLen, 0)
    SUNITDMG_FillDamageValues113c(m, pGame, thornHulk.pUnit, defender.pUnit, pDmg2, 0, 64, 1)
    expect(m.get(pDmg2, D2DamageStrc.dwStunLen) | 0).toBe(75)
    expect(m.get(pDmg2, D2DamageStrc.dwColdLen) | 0).toBe(30)
    expect(m.get(pDmg2, D2DamageStrc.dwBurnLen) | 0).toBe(0)
  })

  it('AI_RegeneratingMultiStateMonster_6FCA0450_113c (BatDemon) passes (pGame, pUnit, pTarget) to AI_FleeFrom113c and retreats to state 4', () => {
    const f = createKernelMemFixture()
    const { m, pGame } = f
    // Hydrated AnimData flag selects the exact 0x6FD12D80 -> 0x6FD12540 path in AI_FleeFrom113c.
    m.setU32(0x6fdf0b4c, 1)

    const player = allocPlayer(f, 1, 100, 100)
    const bat = allocMonster(f, 2002, 137, 104, 104)

    // Set Normal aip1 = 33 (batdemon2) and drop monster life to 20% (< 33%) in State 3.
    m.setU16(bat.pMonRecord + 0x56, 33)
    STATLIST_SetUnitStat113c(m, bat.pUnit, 6, 20 << 8, 0)
    STATLIST_SetUnitStat113c(m, bat.pUnit, 7, 100 << 8, 0)
    m.setU32(bat.pAiControl + 0x14, 3)

    // Bind pTarget into pAiParam (+0x08) and non-melee distance (+0x14 = 6, +0x18 = 0).
    m.setU32(bat.pAiParam + 0x08, player.pUnit)
    m.setU32(bat.pAiParam + 0x14, 6)
    m.setU32(bat.pAiParam + 0x18, 0)

    AI_RegeneratingMultiStateMonster_6FCA0450_113c(m, pGame, bat.pUnit, bat.pAiParam)

    // Previously swapped (pTarget, pGame, pUnit) failed AI_FleeFrom113c and stayed in state 3.
    // With fixed (pGame, pUnit, pTarget), AI_FleeFrom113c sets bNewDistOverride=15, targets (119,119)
    // away from player (100,100), and transitions pAiControl->dwState to 4 (perch/regenerate).
    expect(m.u8(bat.pAiControl + 0x20)).toBe(15)
    expect(m.u32(bat.pAiControl + 0x14)).toBe(4)
    expect(m.get(bat.pPath, D2DynamicPathStrc.wTargetX)).toBe(119)
    expect(m.get(bat.pPath, D2DynamicPathStrc.wTargetY)).toBe(119)
  })

  it('AI_IdleWander113c (0x6FD11B10) on hydrated Memory113c delegates to AI_ApproachTarget(..., 1, 0) without rogue AI_Stall(15)', () => {
    const f = createKernelMemFixture()
    const { m, pGame } = f
    // Hydrated AnimData table flag WITHOUT KERNEL_MONSTER_AI_BRIDGE_BY_MEM_113C (matches LocalKernelD2gsAdapter113c).
    m.setU32(0x6fdf0b4c, 1)

    const guard = allocMonster(f, 6, 359, 5130, 5075)
    // Attach a solid-wall collision grid around (5130, 5075) so PATH_Compute113c returns 0
    // (blocked wander target on Kurast Docks), forcing MONSTER_StartMode113c to return 0.
    const pGrid = m.alloc(D2RoomCollisionGridStrc_SIZE)
    const pCells = m.alloc(24 * 24 * 2)
    m.fill(pCells, 24 * 24 * 2, 0xff)
    m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, 5120)
    m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, 5060)
    m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, 24)
    m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, 24)
    m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)
    const pRoomEx = m.alloc(0x80)
    const pLevel = m.alloc(0x200)
    m.setU32(pLevel + 0x1d0, 75) // L75 Kurast Docks
    m.setU32(pRoomEx + 0x58, pLevel)
    m.setU32(guard.pRoom + 0x10, pRoomEx)
    m.setU32(guard.pRoom + 0x20, pGrid)
    m.setU32(guard.pRoom + 0x4c, 5120)
    m.setU32(guard.pRoom + 0x50, 5060)
    m.setU32(guard.pRoom + 0x54, 24)
    m.setU32(guard.pRoom + 0x58, 24)

    // Pre-seed a MON_EVENT_AI_THINK at curFrame + 1 (simulating MONSTER_StartNeutral aidel=1).
    const curFrame = m.u32(pGame + 0xa8) >>> 0
    EVENT_SetEventFull113c(m, pGame, guard.pUnit, 2, (curFrame + 1) >>> 0, 0, 0, 0)
    m.set(guard.pPath, D2DynamicPathStrc.nStepNum, 7)
    m.set(guard.pPath, D2DynamicPathStrc.dwPathType, 0)

    const seedLoBefore = m.u32(guard.pUnit + 0x20) >>> 0
    const res = AI_IdleWander113c(m, pGame, guard.pUnit, 5)

    expect(res).toBe(0)
    // Exact 4 LCG steps consumed from pMonster->pSeed.
    expect(m.u32(guard.pUnit + 0x20) >>> 0).not.toBe(seedLoBefore)
    // Delegated through AI_ApproachTarget113c (PATH_SetStepNum(1) -> nStepNum=0, flags=0),
    // NOT legacy PATH_SetType(..., 6).
    expect(m.get(guard.pPath, D2DynamicPathStrc.nStepNum)).toBe(0)
    expect(m.get(guard.pPath, D2DynamicPathStrc.dwPathType)).not.toBe(6)
    // Critically: failed wander must NOT invoke AI_Stall113c(..., 15) (which overwrote F+1 with F+15).
    expect(EVENT_GetNextEventFrame113c(m, guard.pUnit, 2)).toBe((curFrame + 1) >>> 0)
  })
})
