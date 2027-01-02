/**
 * Issue #2227 regression suite: asymmetric `mulDiv113c(factor, value, divisor)`
 * (`D2Game:0x6FC214D0` / `D2Common:0x6FD511E0`) argument-order parity against
 * official Diablo II: Lord of Destruction v1.13c binaries.
 *
 * Register contract (`eax = factor`, `edx = value`, `ecx = divisor`):
 * - `ecx === 0` -> `0`
 * - `edx > 0x100000` -> `ecx > (edx >> 4) ? __alldiv(edx * eax, ecx) : (edx / ecx) * eax`
 * - `eax > 0x10000`  -> `ecx > (eax >> 4) ? __alldiv(edx * eax, ecx) : (eax / ecx) * edx`
 * - else `(int32)(edx * eax) / ecx`
 *
 * Swapped `(value, factor, 100)` callsites covered:
 * 1. `D2Game:0x6FC59CE0` (`Magic Arrow`, `Fire Arrow`, `Cold Arrow`)
 * 2. `D2Game:0x6FCB18D0` (`Fists of Fire` / progressive elemental conversion)
 * 3. `D2Game:0x6FC65000` (`Hunger` physical damage scaling)
 * 4. `D2Game:0x6FC97950` (`PLAYER_UpdateManaRegen`)
 *
 * Do-not-swap controls:
 * - `D2Game:0x6FC5A850` (`lightningjavelin`, already `(pct, physDmg, 100)`)
 * - `D2Game:0x6FC6F4D0` (`Corpse Explosion`, intentionally `(baseMaxHp, pct, 100)`)
 * - `D2Common:0x6FDA4A00` (`DATATBLS_CalculateMonsterStatsByLevel`, `(MonStatsTxt, MonLvlTxt, 100)`)
 */

import { describe, expect, it } from 'vitest'
import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
} from '../../../src/server/common/inline-helpers.ts'
import { mulDiv113c } from '../../../src/server/common/int-math.ts'
import {
  D2COMMON_ITEMS_TXT_COUNT_VA_113C,
  D2COMMON_ITEMS_TXT_PTR_VA_113C,
  ITEMS_TXT_STRIDE_113C,
} from '../../../src/server/common/inventory.ts'
import { MISSILE_SetLevel113c, MISSILE_SetSkill113c } from '../../../src/server/common/missile.ts'
import { PATH_SetTargetUnit113c } from '../../../src/server/common/path.ts'
import {
  DATATBLS_CalculateMonsterStatsByLevel113c,
  STATES_CheckState113c,
  STATLIST_AllocList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { MISSILES_ConvertPhysToElemDamageByCalc_6FC59CE0_113c } from '../../../src/server/game/k2-w3b3-113c.ts'
import { SKILLS_SrvDo_CorpseExplosion_6FC6F4D0_113c } from '../../../src/server/game/k2-w3b4-113c.ts'
import { MISSILES_ConvertPhysToElemByCalc90_6FC5A850_113c } from '../../../src/server/game/k2-w4b2-113c.ts'
import { SKILLS_SrvDo036_MeleeHitWithPhysScaleAndLeech_6FC65000_113c } from '../../../src/server/game/k2-w5b1-113c.ts'
import { SKILLS_ApplyProgressiveElemChargeAndConversion_6FCB18D0_113c } from '../../../src/server/game/k2-w5b2-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { PLAYER_UpdateManaRegen113c } from '../../../src/server/game/replay-kernel-113c.ts'
import { ensureD2CommonPathGlobals113c } from '../../../src/server/game/tables-bootstrap-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DrlgLevelStrc,
  D2DrlgLevelStrc_SIZE,
  D2LevelsTxt_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'

const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_LEVEL = 12
const STAT_MINDAMAGE = 21
const STAT_MAXDAMAGE = 22
const STAT_DAMAGEPERCENT = 25
const STAT_MANARECOVERYBONUS = 27
const STAT_PROGRESSIVE_FIRE = 321

const MISSILE_ID_FIREARROW = 12
const MISSILE_ID_MAGICARROW = 27
const MISSILE_ID_COLDARROW = 40
const MISSILE_ID_LIGHTNINGJAVELIN = 205
const MISSILES_COUNT = 256

const SKILL_ID_CORPSE_EXPLOSION = 74
const SKILL_ID_HUNGER = 242
const SKILL_ID_FISTS_OF_FIRE = 259
const SKILLS_COUNT = 357

const K2_W5B1_DMG_STACK_VA = 0x7e0f0000
const K2_W3B4_CE_DMG_STACK_VA = (0x7ef10000 - 0xc0 + 0x48) >>> 0

const DL12_MISCODE_OFFSET = 0x04

interface SyntheticFixture {
  m: SparseMemory113c
  pGame: number
  pDataTables: number
  pMissilesTxt: number
  pSkillsTxt: number
  pMisCode: number
  pSkillCode: number
  pMonStatsTxt: number
  pMonStats2Txt: number
  pMonLvlTxt: number
  pRoom: number
}

function readI32(m: SparseMemory113c, addr: number): number {
  return m.u32(addr >>> 0) | 0
}

function writeRpnImm32(m: SparseMemory113c, pCodeBase: number, offset: number, val: number): number {
  const addr = (pCodeBase + offset) >>> 0
  m.setU8(addr, 0x09)
  m.setU32((addr + 1) >>> 0, val >>> 0)
  m.setU8((addr + 5) >>> 0, 0x00)
  return offset
}

function withVaTrace(fn: () => void): Set<string> {
  let hits: Set<string> = new Set()
  beginVaTrace113c()
  try {
    fn()
  } finally {
    hits = endVaTrace113c()
  }
  return hits
}

function createFixture(options: { hydrateItemTable?: boolean } = {}): SyntheticFixture {
  const { hydrateItemTable = true } = options
  const m = new SparseMemory113c()
  m.fill(0x6fd18000, 0x20000, 0)
  m.fill(0x6fdd6000, 0x20000, 0)

  const pDataTables = m.alloc(0x1000)
  initD2GameGlobalsInMem113c(m, pDataTables)
  ensureD2CommonPathGlobals113c(m)
  const pSgptHolder = m.alloc(4)
  m.setU32(pSgptHolder, pDataTables)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, pSgptHolder)
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C))

  const pMissilesTxt = m.alloc(MISSILES_COUNT * 0x1a4)
  m.setU32(pDataTables + 0xb64, pMissilesTxt)
  m.setU32(pDataTables + 0xb6c, MISSILES_COUNT)

  // `misscode`: offset 0 = empty terminator (0); `DL12_MISCODE_OFFSET` = `04 29 00` (`dl12`).
  const pMisCode = m.alloc(0x100)
  m.setU8(pMisCode + DL12_MISCODE_OFFSET + 0, 0x04)
  m.setU8(pMisCode + DL12_MISCODE_OFFSET + 1, 0x29)
  m.setU8(pMisCode + DL12_MISCODE_OFFSET + 2, 0x00)
  m.setU32(pDataTables + 0x60, pMisCode)
  m.setU32(pDataTables + 0x64, 0x100)

  const pSkillsTxt = m.alloc(SKILLS_COUNT * 0x23c)
  for (let i = 0; i < SKILLS_COUNT; i++) {
    m.setU16(pSkillsTxt + i * 0x23c, i)
  }
  m.setU32(pDataTables + 0xb98, pSkillsTxt)
  m.setU32(pDataTables + 0xba0, SKILLS_COUNT)

  // `skillcode`: offset 0 = empty terminator (0).
  const pSkillCode = m.alloc(0x100)
  m.setU32(pDataTables + 0x40, pSkillCode)
  m.setU32(pDataTables + 0x44, 0x100)

  const iscCount = 360
  const pIscTxt = m.alloc(iscCount * 0x144)
  for (let id = 0; id < iscCount; id++) {
    m.setU16(pIscTxt + id * 0x144, id)
    m.setU32(pIscTxt + id * 0x144 + 0x04, 0x04)
  }
  m.setU32(pDataTables + 0xbcc, pIscTxt)
  m.setU32(pDataTables + 0xbd4, iscCount)

  const statesCount = 200
  const pStatesTxt = m.alloc(statesCount * 0x3c)
  m.setU32(pDataTables + 0xbc, pStatesTxt)
  m.setU32(pDataTables + 0xc4, statesCount)
  m.setU32(pDataTables + 0xbb8, pStatesTxt)
  m.setU32(pDataTables + 0xbc0, statesCount)

  const pStateMask = m.alloc(64)
  for (let off = 0xc8; off <= 0x178; off += 4) {
    m.setU32(pDataTables + off, pStateMask)
  }

  const pCharStatsTxt = m.alloc(7 * 0xc4)
  for (let c = 0; c < 7; c++) {
    m.setU32(pCharStatsTxt + c * 0xc4 + 0x4c, 0x20687468) // 'hth '
  }
  m.setU32(pDataTables + 0xbc4, pCharStatsTxt)
  m.setU32(pDataTables + 0xbc8, 7)

  const monStatsCount = 64
  const pMonStatsTxt = m.alloc(monStatsCount * 0x1a8)
  for (let i = 0; i < monStatsCount; i++) {
    const rec = pMonStatsTxt + i * 0x1a8
    m.setU16(rec, i)
    m.setU16(rec + 0x02, i)
    m.setU16(rec + 0x06, i)
    m.setU16(rec + 0x18, i)
  }
  m.setU32(pDataTables + 0xa78, pMonStatsTxt)
  m.setU32(pDataTables + 0xa80, monStatsCount)

  const pMonStats2Txt = m.alloc(monStatsCount * 0x134)
  for (let i = 0; i < monStatsCount; i++) {
    m.setU16(pMonStats2Txt + i * 0x134, i)
    m.setU8(pMonStats2Txt + i * 0x134 + 0x08, 2) // SizeX = 2
  }
  m.setU32(pDataTables + 0xa84, pMonStats2Txt)
  m.setU32(pDataTables + 0xa8c, monStatsCount)
  m.setU32(pDataTables + 0xa90, pMonStats2Txt)
  m.setU32(pDataTables + 0xa98, monStatsCount)

  const monLvlCount = 120
  const pMonLvlTxt = m.alloc(monLvlCount * 0x78)
  m.setU32(pDataTables + 0xb70, pMonLvlTxt)
  m.setU32(pDataTables + 0xb74, monLvlCount)

  const pLevelsTxt = m.alloc(16 * D2LevelsTxt_SIZE)
  m.setU32(pDataTables + 0x1dc, pLevelsTxt)
  m.setU32(pDataTables + 0x1e0, 16)

  if (hydrateItemTable) {
    const pItemsTxt = m.alloc(16 * ITEMS_TXT_STRIDE_113C)
    m.setU32(D2COMMON_ITEMS_TXT_PTR_VA_113C, pItemsTxt)
    m.setU32(D2COMMON_ITEMS_TXT_COUNT_VA_113C, 16)
  } else {
    m.setU32(D2COMMON_ITEMS_TXT_PTR_VA_113C, 0)
    m.setU32(D2COMMON_ITEMS_TXT_COUNT_VA_113C, 0)
  }

  const pAnimData = m.alloc(0x500)
  const pEmptyBucket = m.alloc(16)
  for (let i = 0; i < 256; i++) {
    m.setU32(pAnimData + 0x04 + i * 4, pEmptyBucket)
  }
  m.setU32(pAnimData + 0x40c, 8)
  m.setU32(pAnimData + 0x410, 256)
  const pAnimModes = m.alloc(20 * 0x34)
  m.setU32(0x6fdf0b4c, pAnimData)
  m.setU32(0x6fdf13a4, 20)
  m.setU32(0x6fdf13b0, pAnimModes)
  m.setU32(0x6fdf13c4, 20)
  m.setU32(0x6fdf13c8, 1)
  m.setU32(0x6fdf13cc, pAnimModes)
  m.setU32(0x6fdf13d0, pAnimModes)

  const pGame = m.alloc(0x2000)
  m.setU32(pGame + 0xa8, 100)
  m.setU32(pGame + 0x1d28, m.alloc(0x20))
  EVENT_InitTimerQueue113c(m, pGame)

  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE)
  const pRoomEx = m.alloc(D2RoomExStrc_SIZE)
  const pLevel = m.alloc(D2DrlgLevelStrc_SIZE)
  const pGrid = m.alloc(D2RoomCollisionGridStrc_SIZE)
  const pCells = m.alloc(40 * 40 * 2)
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pRoom, D2ActiveRoomStrc.pActUpdateFlag, m.alloc(16))
  m.set(pRoom, D2ActiveRoomStrc.pCollisionGrid, pGrid)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, 100)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, 200)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, 40)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, 40)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pLevel, D2DrlgLevelStrc.nLevelId, 2)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, 100)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, 200)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, 40)
  m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)

  return {
    m,
    pGame,
    pDataTables,
    pMissilesTxt,
    pSkillsTxt,
    pMisCode,
    pSkillCode,
    pMonStatsTxt,
    pMonStats2Txt,
    pMonLvlTxt,
    pRoom,
  }
}

function allocUnit(
  f: SyntheticFixture,
  unitType: number,
  classId: number,
  unitId: number,
  x = 110,
  y = 210,
): { pUnit: number; pPath: number; pUnitData: number; pStatList: number } {
  const { m, pGame, pRoom, pMonStatsTxt } = f
  const pUnit = m.alloc(0x100)
  const pUnitData = m.alloc(0x100)
  const pPath = m.alloc(0x80)
  m.set(pUnit, D2UnitStrc.dwUnitType, unitType >>> 0)
  m.set(pUnit, D2UnitStrc.dwClassId, classId >>> 0)
  m.set(pUnit, D2UnitStrc.dwUnitId, unitId >>> 0)
  m.setU32(pUnit + 0x10, 1) // neutral/alive anim mode
  m.set(pUnit, D2UnitStrc.pUnitData, pUnitData)
  if (unitType === 1) {
    m.setU32(pUnitData, (pMonStatsTxt + classId * 0x1a8) >>> 0)
  }
  m.set(pUnit, D2UnitStrc.pPath, pPath)
  m.set(pUnit, D2UnitStrc.pAnimData, m.alloc(0x40))
  m.setU32(pUnit + 0x80, pGame)
  m.setU16(pPath + 0x02, x & 0xffff)
  m.setU16(pPath + 0x06, y & 0xffff)
  m.setU32(pPath + 0x1c, pRoom)
  m.setU32(pPath + 0x30, pUnit)
  const pStatList = STATLIST_CreateEx113c(m, pUnit, 0, 0)
  m.setU32(pUnit + 0x5c, pStatList)
  if (unitType === 0) {
    const pAlignList = STATLIST_AllocList113c(m, 0, 2, 0, 0, unitId)
    STATLIST_SetState113c(m, pAlignList, 0x69)
    STATLIST_SetStat113c(m, pAlignList, 0xac, 2, 0)
    STATLIST_MergeStatLists113c(m, pUnit, pAlignList, 1)
  }
  m.setU32(pUnit + 0xc4, 0x02) // UNITFLAG_TARGETABLE
  SUNIT_InsertServerUnit113c(m, pGame, pUnit)
  return { pUnit, pPath, pUnitData, pStatList }
}

function configureMissileRecord(
  f: SyntheticFixture,
  missileId: number,
  eType: number,
  calcOffset: number,
  dParam1 = 0,
  dParam2 = 0,
): void {
  const { m, pMissilesTxt } = f
  const rec = (pMissilesTxt + missileId * 0x1a4) >>> 0
  m.setU32(rec + 0x78, dParam1 >>> 0)
  m.setU32(rec + 0x7c, dParam2 >>> 0)
  m.setU32(rec + 0x90, calcOffset >>> 0)
  m.setU8(rec + 0xe4, eType & 0xff)
}

function allocMissile(
  f: SyntheticFixture,
  missileId: number,
  skillId: number,
  skillLevel: number,
): number {
  const { m } = f
  const pMissile = m.alloc(0x100)
  const pMissileData = m.alloc(0x40)
  m.set(pMissile, D2UnitStrc.dwUnitType, 3)
  m.set(pMissile, D2UnitStrc.dwClassId, missileId >>> 0)
  m.set(pMissile, D2UnitStrc.dwUnitId, 50)
  m.set(pMissile, D2UnitStrc.pUnitData, pMissileData)
  STATLIST_CreateEx113c(m, pMissile, 0, 0)
  MISSILE_SetSkill113c(m, pMissile, skillId)
  MISSILE_SetLevel113c(m, pMissile, skillLevel)
  return pMissile
}

describe('[#2227] mulDiv113c (0x6FC214D0 / 0x6FD511E0) boundaries and asymmetry', () => {
  it.each([
    { label: 'zero value', factor: 6, value: 0, divisor: 100, expected: 0 },
    { label: 'zero factor', factor: 0, value: 79381, divisor: 100, expected: 0 },
    { label: 'negative factor (-10, 79381)', factor: -10, value: 79381, divisor: 100, expected: -7938 },
    { label: 'negative factor swapped (79381, -10)', factor: 79381, value: -10, divisor: 100, expected: -7930 },
    { label: '0x10000 threshold (6, 65536)', factor: 6, value: 0x10000, divisor: 100, expected: 3932 },
    { label: '0x10000 swapped (65536, 6)', factor: 0x10000, value: 6, divisor: 100, expected: 3932 },
    { label: '0x10001 first divergence (6, 65537)', factor: 6, value: 0x10001, divisor: 100, expected: 3932 },
    { label: '0x10001 swapped divides-first (65537, 6)', factor: 0x10001, value: 6, divisor: 100, expected: 3930 },
    { label: '#2227 vector (6, 79381)', factor: 6, value: 79381, divisor: 100, expected: 4762 },
    { label: '#2227 vector swapped (79381, 6)', factor: 79381, value: 6, divisor: 100, expected: 4758 },
    { label: '0x100000 last divergence (6, 1048576)', factor: 6, value: 0x100000, divisor: 100, expected: 62914 },
    { label: '0x100000 swapped (1048576, 6)', factor: 0x100000, value: 6, divisor: 100, expected: 62910 },
    { label: '0x100001 both divide-first (6, 1048577)', factor: 6, value: 0x100001, divisor: 100, expected: 62910 },
    { label: '0x100001 swapped (1048577, 6)', factor: 0x100001, value: 6, divisor: 100, expected: 62910 },
    { label: '0x7fffffff at 100% retains mod 100', factor: 100, value: 0x7fffffff, divisor: 100, expected: 2147483600 },
    { label: '0x7fffffff at 99%', factor: 99, value: 0x7fffffff, divisor: 100, expected: 2126008764 },
    { label: '0x7fffffff at 6%', factor: 6, value: 0x7fffffff, divisor: 100, expected: 128849016 },
    { label: 'negative value (-79381)', factor: 6, value: -79381, divisor: 100, expected: -4762 },
    { label: 'negative value swapped (-79381, 6)', factor: -79381, value: 6, divisor: 100, expected: -4762 },
    { label: '100% inside window (100, 79381)', factor: 100, value: 79381, divisor: 100, expected: 79381 },
    { label: '100% swapped drops mod 100 (79381, 100)', factor: 79381, value: 100, divisor: 100, expected: 79300 },
    { label: '150% inside window (150, 79381)', factor: 150, value: 79381, divisor: 100, expected: 119071 },
    { label: '150% swapped (79381, 150)', factor: 79381, value: 150, divisor: 100, expected: 118950 },
    { label: '70% CE asymmetry (79381, 70)', factor: 79381, value: 70, divisor: 100, expected: 55510 },
    { label: '70% CE asymmetry reversed (70, 79381)', factor: 70, value: 79381, divisor: 100, expected: 55566 },
    { label: 'divisor=0 returns 0', factor: 6, value: 79381, divisor: 0, expected: 0 },
    { label: 'divisor=0 swapped returns 0', factor: 79381, value: 6, divisor: 0, expected: 0 },
    { label: '64-bit __alldiv path (value > 0x100000, div > val>>4)', factor: 6, value: 0x100001, divisor: 0x10001, expected: 95 },
    { label: '64-bit __alldiv path (factor > 0x10000, div > fac>>4)', factor: 0x10001, value: 6, divisor: 0x1001, expected: 95 },
  ])('$label', ({ factor, value, divisor, expected }) => {
    expect(mulDiv113c(factor, value, divisor)).toBe(expected)
  })
})

describe('[#2227] Site 1: D2Game:0x6FC59CE0 missile phys-to-elem conversion', () => {
  it('matches F3056 Magic Arrow (slvl 6, pct=6, phys=79381, fire=911) -> 74619 phys / 4762 mag', () => {
    const f = createFixture()
    const { m, pGame } = f
    configureMissileRecord(f, MISSILE_ID_MAGICARROW, 3, DL12_MISCODE_OFFSET, 1, 1)
    const pMissile = allocMissile(f, MISSILE_ID_MAGICARROW, 6, 6)
    const pDmg = m.alloc(0x70)
    m.setU32(pDmg + 0x08, 79381)
    m.setU32(pDmg + 0x10, 911)

    const hits = withVaTrace(() => {
      MISSILES_ConvertPhysToElemDamageByCalc_6FC59CE0_113c(m, pGame, pMissile, 0, pDmg)
    })
    expect(hits.has('D2Game:0x6FC59CE0')).toBe(true)
    expect({
      phys: readI32(m, pDmg + 0x08),
      mag: readI32(m, pDmg + 0x20),
      fire: readI32(m, pDmg + 0x10),
    }).toEqual({ phys: 74619, mag: 4762, fire: 911 })
  })

  it.each([
    { name: 'firearrow', missileId: MISSILE_ID_FIREARROW, skillId: 7, eType: 1, elemOff: 0x10 },
    { name: 'coldarrow', missileId: MISSILE_ID_COLDARROW, skillId: 11, eType: 4, elemOff: 0x24 },
  ])('matches $name slvl 1 (pct=3, phys=79381) -> 77000 phys / 2381 elem', ({ missileId, skillId, eType, elemOff }) => {
    const f = createFixture()
    const { m, pGame } = f
    configureMissileRecord(f, missileId, eType, DL12_MISCODE_OFFSET, 3, 2)
    const pMissile = allocMissile(f, missileId, skillId, 1)
    const pDmg = m.alloc(0x70)
    m.setU32(pDmg + 0x08, 79381)

    MISSILES_ConvertPhysToElemDamageByCalc_6FC59CE0_113c(m, pGame, pMissile, 0, pDmg)
    expect({
      phys: readI32(m, pDmg + 0x08),
      elem: readI32(m, pDmg + elemOff),
    }).toEqual({ phys: 77000, elem: 2381 })
  })

  it.each([
    { label: 'pct=0 early exit', phys: 79381, rawPct: 0, expectedRem: 79381, expectedConv: 0 },
    { label: 'pct=-10 early exit', phys: 79381, rawPct: -10, expectedRem: 79381, expectedConv: 0 },
    { label: 'phys=0', phys: 0, rawPct: 6, expectedRem: 0, expectedConv: 0 },
    { label: 'phys=0x10000 (65536)', phys: 0x10000, rawPct: 6, expectedRem: 61604, expectedConv: 3932 },
    { label: 'phys=0x10001 (65537) diverging', phys: 0x10001, rawPct: 6, expectedRem: 61605, expectedConv: 3932 },
    { label: 'phys=79381 pct=100', phys: 79381, rawPct: 100, expectedRem: 0, expectedConv: 79381 },
    { label: 'phys=79381 pct=150 clamped to 100', phys: 79381, rawPct: 150, expectedRem: 0, expectedConv: 79381 },
    { label: 'phys=0x100000 (1048576) diverging', phys: 0x100000, rawPct: 6, expectedRem: 985662, expectedConv: 62914 },
    { label: 'phys=0x100001 (1048577) divide-first', phys: 0x100001, rawPct: 6, expectedRem: 985667, expectedConv: 62910 },
    { label: 'phys=0x7fffffff pct=100 retains mod 100', phys: 0x7fffffff, rawPct: 100, expectedRem: 47, expectedConv: 2147483600 },
    { label: 'phys=0x7fffffff pct=99', phys: 0x7fffffff, rawPct: 99, expectedRem: 21474883, expectedConv: 2126008764 },
    { label: 'phys=0x7fffffff pct=6', phys: 0x7fffffff, rawPct: 6, expectedRem: 2018634631, expectedConv: 128849016 },
    { label: 'phys=-79381 signed clamp', phys: -79381, rawPct: 6, expectedRem: 0, expectedConv: -79381 },
  ])('boundary: $label', ({ phys, rawPct, expectedRem, expectedConv }) => {
    const f = createFixture()
    const { m, pGame, pMisCode } = f
    const calcOff = writeRpnImm32(m, pMisCode, 0x20, rawPct)
    configureMissileRecord(f, MISSILE_ID_MAGICARROW, 3, calcOff)
    const pMissile = allocMissile(f, MISSILE_ID_MAGICARROW, 6, 1)
    const pDmg = m.alloc(0x70)
    m.setU32(pDmg + 0x08, phys >>> 0)
    m.setU32(pDmg + 0x20, 0)

    MISSILES_ConvertPhysToElemDamageByCalc_6FC59CE0_113c(m, pGame, pMissile, 0, pDmg)
    expect({
      phys: readI32(m, pDmg + 0x08),
      mag: readI32(m, pDmg + 0x20),
    }).toEqual({ phys: expectedRem, mag: expectedConv })
  })

  it('is a no-op for null missile and out-of-range missile IDs', () => {
    const f = createFixture()
    const { m, pGame } = f
    const pDmg = m.alloc(0x70)
    m.setU32(pDmg + 0x08, 79381)

    MISSILES_ConvertPhysToElemDamageByCalc_6FC59CE0_113c(m, pGame, 0, 0, pDmg)
    for (const badId of [-1, MISSILES_COUNT]) {
      const pBad = allocMissile(f, badId, 6, 6)
      MISSILES_ConvertPhysToElemDamageByCalc_6FC59CE0_113c(m, pGame, pBad, 0, pDmg)
    }
    expect(readI32(m, pDmg + 0x08)).toBe(79381)
    expect(readI32(m, pDmg + 0x20)).toBe(0)
  })
})

describe('[#2227] Site 2: D2Game:0x6FCB18D0 progressive elemental conversion (Fists of Fire)', () => {
  it.each([
    { label: 'Fists of Fire 60% of 79381 -> 31753 / 47628', phys: 79381, rawPct: 60, expectedRem: 31753, expectedFire: 47628 },
    { label: '0x10000 at 60%', phys: 0x10000, rawPct: 60, expectedRem: 26215, expectedFire: 39321 },
    { label: '0x10001 at 60% diverging', phys: 0x10001, rawPct: 60, expectedRem: 26215, expectedFire: 39322 },
    { label: '0x100000 at 60% diverging', phys: 0x100000, rawPct: 60, expectedRem: 419431, expectedFire: 629145 },
    { label: '0x100001 at 60% divide-first', phys: 0x100001, rawPct: 60, expectedRem: 419477, expectedFire: 629100 },
    { label: '100% of 79381', phys: 79381, rawPct: 100, expectedRem: 0, expectedFire: 79381 },
    { label: '150% clamped to 100%', phys: 79381, rawPct: 150, expectedRem: 0, expectedFire: 79381 },
    { label: '0% no conversion', phys: 79381, rawPct: 0, expectedRem: 79381, expectedFire: 0 },
    { label: '-10% no conversion', phys: 79381, rawPct: -10, expectedRem: 79381, expectedFire: 0 },
    { label: '0x7fffffff at 100% retains mod 100', phys: 0x7fffffff, rawPct: 100, expectedRem: 47, expectedFire: 2147483600 },
    { label: '-79381 signed clamp', phys: -79381, rawPct: 60, expectedRem: 0, expectedFire: -79381 },
  ])('$label', ({ phys, rawPct, expectedRem, expectedFire }) => {
    const f = createFixture()
    const { m, pGame, pSkillsTxt, pSkillCode } = f
    const { pUnit: pAttacker } = allocUnit(f, 0, 6, 1)
    const skillRec = (pSkillsTxt + SKILL_ID_FISTS_OF_FIRE * 0x23c) >>> 0
    m.setU16(skillRec + 0x54, STAT_PROGRESSIVE_FIRE)
    m.setU8(skillRec + 0x1dc, 1) // fire
    m.setU32(skillRec + 0x138, writeRpnImm32(m, pSkillCode, 0x10, rawPct))

    const pChargeList = STATLIST_CreateEx113c(m, pAttacker, 0, pGame)
    STATLIST_SetStat113c(m, pChargeList, 0x15e, SKILL_ID_FISTS_OF_FIRE, 0)
    STATLIST_SetStat113c(m, pChargeList, 0x15f, 20, 0)
    STATLIST_SetStat113c(m, pChargeList, STAT_PROGRESSIVE_FIRE, 1, 0)

    const pDmg = m.alloc(0x70)
    m.setU32(pDmg + 0x08, phys >>> 0)

    const hits = withVaTrace(() => {
      SKILLS_ApplyProgressiveElemChargeAndConversion_6FCB18D0_113c(m, pAttacker, pDmg, pChargeList)
    })
    expect(hits.has('D2Game:0x6FCB18D0')).toBe(true)
    expect({
      phys: readI32(m, pDmg + 0x08),
      fire: readI32(m, pDmg + 0x10),
    }).toEqual({ phys: expectedRem, fire: expectedFire })
  })
})

describe('[#2227] Site 3: D2Game:0x6FC65000 Hunger physical damage scaling', () => {
  it.each([
    { label: 'baseline basePhys=79381 with pctAdd=0', minMax: 323, ed: -4, pctAdd: 0, expectedPhys: 79381 },
    { label: 'basePhys=79381 with pctAdd=-75 -> 19846 (not 19906)', minMax: 323, ed: -4, pctAdd: -75, expectedPhys: 19846 },
    { label: 'basePhys=79360 with pctAdd=-75 -> 19840 (not 19885)', minMax: 310, ed: 0, pctAdd: -75, expectedPhys: 19840 },
  ])('$label', ({ minMax, ed, pctAdd, expectedPhys }) => {
    const f = createFixture({ hydrateItemTable: true })
    const { m, pGame, pSkillsTxt, pSkillCode } = f
    const { pUnit: pDruid, pPath: pDruidPath } = allocUnit(f, 0, 5, 1, 110, 210)
    const { pUnit: pTarget } = allocUnit(f, 1, 10, 2, 111, 210)
    // Zero seed makes `SEED_RollLimitedFast` return 0 so `basePhys` is deterministic.
    m.setU32(pDruid + 0x20, 0)
    m.setU32(pDruid + 0x24, 0)
    STATLIST_SetUnitStat113c(m, pDruid, STAT_MINDAMAGE, minMax, 0)
    STATLIST_SetUnitStat113c(m, pDruid, STAT_MAXDAMAGE, minMax, 0)
    STATLIST_SetUnitStat113c(m, pDruid, STAT_DAMAGEPERCENT, ed, 0)

    const startHp = 1_000_000
    STATLIST_SetUnitStat113c(m, pTarget, STAT_HITPOINTS, startHp, 0)
    STATLIST_SetUnitStat113c(m, pTarget, STAT_MAXHP, startHp, 0)
    PATH_SetTargetUnit113c(m, pDruidPath, pTarget)

    const skillRec = (pSkillsTxt + SKILL_ID_HUNGER * 0x23c) >>> 0
    m.setU16(skillRec + 0x12e, 1) // always-hit flag in `0x6FCC11B0`
    m.setU8(skillRec + 0x1a5, 0x80) // SrcDam = 128/128
    m.setU32(skillRec + 0x138, writeRpnImm32(m, pSkillCode, 0x10, pctAdd))

    let rc = 0
    const hits = withVaTrace(() => {
      rc = SKILLS_SrvDo036_MeleeHitWithPhysScaleAndLeech_6FC65000_113c(m, pGame, pDruid, SKILL_ID_HUNGER, 1)
    })
    expect(rc).toBe(1)
    expect(hits.has('D2Game:0x6FC65000')).toBe(true)
    expect(readI32(m, K2_W5B1_DMG_STACK_VA + 0x08)).toBe(expectedPhys)
  })
})

describe('[#2227] Site 4: D2Game:0x6FC97950 PLAYER_UpdateManaRegen113c', () => {
  const AMAZON_REGEN_FRAMES = 120 * 25 // 3000 frames

  it.each([
    { label: 'baseRate=79381, bonus=50% -> 119071 (not 118950)', baseRate: 79381, bonusPct: 50, expectedMana: 119071 },
    { label: 'baseRate=79381, bonus=0% -> 79381 (not 79300)', baseRate: 79381, bonusPct: 0, expectedMana: 79381 },
    { label: 'baseRate=0x10000, bonus=50% -> 98304', baseRate: 0x10000, bonusPct: 50, expectedMana: 98304 },
    { label: 'baseRate=0x10001, bonus=50% -> 98305 (not 98250)', baseRate: 0x10001, bonusPct: 50, expectedMana: 98305 },
  ])('$label', ({ baseRate, bonusPct, expectedMana }) => {
    const f = createFixture({ hydrateItemTable: false })
    const { m } = f
    const { pUnit: pPlayer } = allocUnit(f, 0, 0, 1) // Amazon (`manaRegenSeconds = 120`)
    const maxMana = baseRate * AMAZON_REGEN_FRAMES
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXMANA, maxMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANARECOVERYBONUS, bonusPct, 0)

    const hits = withVaTrace(() => {
      PLAYER_UpdateManaRegen113c(m, pPlayer)
    })
    expect(hits.has('D2Game:0x6FC97950')).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0) | 0).toBe(expectedMana)
  })
})

describe('[#2227] Do-not-swap controls matching official 1.13c register order', () => {
  it('D2Game:0x6FC5A850 (lightningjavelin) keeps (pct, physDmg, 100)', () => {
    const f = createFixture()
    const { m, pGame } = f
    configureMissileRecord(f, MISSILE_ID_LIGHTNINGJAVELIN, 2, DL12_MISCODE_OFFSET, 100, 0)
    const pMissile = allocMissile(f, MISSILE_ID_LIGHTNINGJAVELIN, 20, 1)
    const pDmg = m.alloc(0x70)
    m.setU32(pDmg + 0x08, 79381)

    MISSILES_ConvertPhysToElemByCalc90_6FC5A850_113c(m, pGame, pMissile, 0, pDmg)
    expect(readI32(m, pDmg + 0x08)).toBe(0)
    expect(readI32(m, pDmg + 0x1c)).toBe(79381)

    m.fill(pDmg, 0x70, 0)
    m.setU32(pDmg + 0x08, 0x7fffffff)
    MISSILES_ConvertPhysToElemByCalc90_6FC5A850_113c(m, pGame, pMissile, 0, pDmg)
    expect(readI32(m, pDmg + 0x1c)).toBe(2147483600)
  })

  it('D2Game:0x6FC6F4D0 (Corpse Explosion) keeps intentional (baseMaxHp, pct, 100) divide-first order', () => {
    const f = createFixture()
    const { m, pGame, pSkillsTxt, pSkillCode, pMonStatsTxt, pMonStats2Txt, pMonLvlTxt } = f
    const { pUnit: pNecro, pPath: pNecroPath } = allocUnit(f, 0, 2, 1, 110, 210)
    const { pUnit: pCorpse } = allocUnit(f, 1, 10, 2, 112, 210)
    STATLIST_SetUnitStat113c(m, pNecro, STAT_LEVEL, 20, 0)
    STATLIST_SetUnitStat113c(m, pCorpse, STAT_LEVEL, 5, 0)
    m.setU32(pCorpse + 0x10, 0x0c) // dead mode 12 (selectable corpse)
    m.setU32(pCorpse + 0x20, 0x12345678) // non-zero seed catches accidental swap of maxPct (0x6FC6F67A) alone
    m.setU32(pCorpse + 0x24, 0x9abcdef0)
    m.setU8(pMonStats2Txt + 10 * 0x134 + 0x04, 0x80) // MonStats2 selectable corpse flag (bit 7)

    // `baseMaxHp = (310 + 310) << 7 = 79360`; `mulDiv113c(79360, 70, 100) = 55510` (swapped would be `55552`).
    const pMon10 = (pMonStatsTxt + 10 * 0x1a8) >>> 0
    m.setU16(pMon10 + 0xb0, 310)
    m.setU16(pMon10 + 0xb6, 310)
    m.setU32(pMonLvlTxt + 5 * 0x78 + 0x30, 100) // Normal classic HP ratio = 100%

    const pSkill74 = (pSkillsTxt + SKILL_ID_CORPSE_EXPLOSION * 0x23c) >>> 0
    m.setU32(pSkill74 + 0x64, writeRpnImm32(m, pSkillCode, 0x10, 8)) // radius = 8
    m.setU32(pSkill74 + 0x138, writeRpnImm32(m, pSkillCode, 0x20, 70)) // minPct = 70
    m.setU32(pSkill74 + 0x13c, writeRpnImm32(m, pSkillCode, 0x30, 70)) // maxPct = 70
    m.setU32(pSkill74 + 0x140, 0) // elemPct = 0 (isolate raw physical total)

    PATH_SetTargetUnit113c(m, pNecroPath, pCorpse)
    const rc = SKILLS_SrvDo_CorpseExplosion_6FC6F4D0_113c(m, pGame, pNecro, SKILL_ID_CORPSE_EXPLOSION, 1)
    expect(rc).toBe(1)
    expect(STATES_CheckState113c(m, pCorpse, 0x68)).not.toBe(0)
    expect(readI32(m, K2_W3B4_CE_DMG_STACK_VA + 0x08)).toBe(55510)
  })

  it('D2Common:0x6FDA4A00 (DATATBLS_CalculateMonsterStatsByLevel) keeps (MonStatsTxt, MonLvlTxt, 100)', () => {
    const f = createFixture()
    const { m, pMonStatsTxt, pMonLvlTxt } = f
    const pMon10 = (pMonStatsTxt + 10 * 0x1a8) >>> 0
    m.setU16(pMon10 + 0xb0, 70)
    m.setU16(pMon10 + 0xb6, 70)
    m.setU32(pMonLvlTxt + 5 * 0x78 + 0x30, 79381) // Normal classic HP ratio

    const pOut = m.alloc(0x40)
    const rc = DATATBLS_CalculateMonsterStatsByLevel113c(m, 10, 0, 0, 5, 0x01, pOut)
    expect(rc).toBe(1)
    // `mulDiv113c(70, 79381, 100) = 55566` (swapped would be `55510`).
    expect(readI32(m, pOut + 0x00)).toBe(55566)
    expect(readI32(m, pOut + 0x04)).toBe(55566)
  })
})
