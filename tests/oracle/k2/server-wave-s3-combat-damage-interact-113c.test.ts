import { describe, expect, it } from 'vitest'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetExtendedUnitStatsById113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { SUNIT_DeactivateAndRemoveUnit113c } from '../../../src/server/game/a1c-post150-f150-f276-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { MISSILE_BuildDamageStrcFromStats113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  SUNITDMG_AddMonsterTypeDamageBonus113c,
  SUNITDMG_CheckToHit113c,
  SUNITDMG_ComputeHitChance113c,
  SUNITDMG_ComputeWeaponBaseDamage113c,
  SUNITDMG_RollDamageValue113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { AI_Think_Raven_6FCCA1D0_113c } from '../../../src/server/game/k2-w12b1-113c.ts'
import { AI_ThreeStageSuicideMinion_6FC9F5A0_113c } from '../../../src/server/game/k2-w3b8-113c.ts'
import {
  AI_TickSummonedTimedAttacker_6FCC4D10_113c,
  SKILLS_FreeOrDistributeExpForLinkedMonster_6FCC2EE0_113c,
} from '../../../src/server/game/k2-w4b6-113c.ts'
import { SUNITDMG_RollSkillPhysAndElemDamage_6FCFCE00_113c } from '../../../src/server/game/k2-w5b7-113c.ts'
import { SUNIT_CancelPlayerUnitInteraction_6FD00BF0_113c } from '../../../src/server/game/k2-w6b3-113c.ts'
import { AIBAAL_CloneThink_6FCD8460_113c } from '../../../src/server/game/k2-w7b3-113c.ts'
import { SUNIT_FreeUnit113c } from '../../../src/server/game/replay-final11-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import { D2SkillsTxt_SIZE, D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'

const D2GAME_IAT_SGPT_DATATABLES = 0x6fd1829c
const D2GAME_IAT_GDW_BITMASKS = 0x6fd18be0
const D2COMMON_SGPT_DATATABLES = 0x6fde9e1c
const D2COMMON_IAT_GDW_BITMASKS = 0x6fdd90b0

const MONTYPE_COUNT = 64
const MONTYPE_STRIDE_DWORDS = 2 // 64 bits per row (covers bit indices 0..63)

function nextLcgLo(seedLo: number, seedHi: number): number {
  const prod = BigInt(seedLo >>> 0) * 0x6ac690c5n + BigInt(seedHi >>> 0)
  return Number(prod & 0xffffffffn)
}

function findSeedLo(seedHi: number, pred: (nextLo: number) => boolean): number {
  for (let lo = 1; lo < 50000; lo++) {
    if (pred(nextLcgLo(lo, seedHi))) return lo
  }
  throw new Error('findSeedLo: no matching seed in range')
}

interface S3Fixture {
  m: SparseMemory113c
  pGame: number
  pTables: number
  pMonStats: number
  pMonStats2: number
  pMonTypeNest: number
  pSkillsTxt: number
  setMonTypeBit: (rowMonType: number, bitMonType: number) => void
  setMonStatsMonType: (classId: number, monType: number) => void
  setMonStatsKillable: (classId: number) => void
}

function createS3Fixture(): S3Fixture {
  const m = new SparseMemory113c()
  const pTables = m.alloc(0x1000) >>> 0
  const pBitMasks = m.alloc(32 * 4) >>> 0
  for (let i = 0; i < 32; i++) {
    m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
  }

  // Wire both D2Common and D2Game IAT pointers to the same compiled tables & bitmask array.
  m.setU32(D2COMMON_SGPT_DATATABLES, pTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES, D2COMMON_SGPT_DATATABLES)
  m.setU32(D2GAME_IAT_GDW_BITMASKS, pBitMasks)
  m.setU32(D2COMMON_IAT_GDW_BITMASKS, pBitMasks)

  const monCount = 16
  const pMonStats = m.alloc(monCount * 0x1a8) >>> 0
  const pMonStats2 = m.alloc(monCount * 0x134) >>> 0
  m.setU32((pTables + 0xa78) >>> 0, pMonStats)
  m.setU32((pTables + 0xa80) >>> 0, monCount)
  m.setU32((pTables + 0xa90) >>> 0, pMonStats2)
  m.setU32((pTables + 0xa98) >>> 0, monCount)

  // MonType nested bit matrix (+0xC40 count, +0xC44 ptr, +0xC48 stride dwords).
  const pMonTypeNest = m.alloc(MONTYPE_COUNT * MONTYPE_STRIDE_DWORDS * 4) >>> 0
  m.setU32((pTables + 0xc40) >>> 0, MONTYPE_COUNT)
  m.setU32((pTables + 0xc44) >>> 0, pMonTypeNest)
  m.setU32((pTables + 0xc48) >>> 0, MONTYPE_STRIDE_DWORDS)

  // Skills.txt (+0xB98 ptr, +0xBA0 count).
  const skillCount = 32
  const pSkillsTxt = m.alloc(skillCount * D2SkillsTxt_SIZE) >>> 0
  m.setU32((pTables + 0xb98) >>> 0, pSkillsTxt)
  m.setU32((pTables + 0xba0) >>> 0, skillCount)

  const pGame = m.alloc(0x2000) >>> 0
  EVENT_InitTimerQueue113c(m, pGame)
  m.setU32((pGame + 0xa8) >>> 0, 100)

  return {
    m,
    pGame,
    pTables,
    pMonStats,
    pMonStats2,
    pMonTypeNest,
    pSkillsTxt,
    setMonTypeBit(rowMonType: number, bitMonType: number) {
      const addr =
        (pMonTypeNest + ((rowMonType * MONTYPE_STRIDE_DWORDS + (bitMonType >> 5)) << 2)) >>> 0
      m.setU32(addr, (m.u32(addr) | ((1 << (bitMonType & 0x1f)) >>> 0)) >>> 0)
    },
    setMonStatsMonType(classId: number, monType: number) {
      m.setU16((pMonStats + classId * 0x1a8 + 0x1c) >>> 0, monType & 0xffff)
    },
    setMonStatsKillable(classId: number) {
      // Flag bit 0x0F (killable): byte +0x0C + (0x0F >> 3) = +0x0D, bit (0x0F & 7) = 7 -> 0x80.
      const addr = (pMonStats + classId * 0x1a8 + 0x0d) >>> 0
      m.setU8(addr, (m.u8(addr) | 0x80) & 0xff)
    },
  }
}

function allocUnitWithStats(
  m: SparseMemory113c,
  pGame: number,
  unitType: number,
  classId: number,
  unitId: number,
  animMode = 1,
): { pUnit: number; pUnitData: number; pPath: number; pStatListEx: number } {
  const pUnit = m.alloc(0x100) >>> 0
  const pUnitData = m.alloc(0x80) >>> 0
  const pPath = m.alloc(0x80) >>> 0
  m.setU32(pUnit, unitType >>> 0)
  m.setU32((pUnit + 0x04) >>> 0, classId >>> 0)
  m.setU32((pUnit + 0x0c) >>> 0, unitId >>> 0)
  m.setU32((pUnit + 0x10) >>> 0, animMode >>> 0)
  m.setU32((pUnit + 0x14) >>> 0, pUnitData)
  m.setU32((pUnit + 0x20) >>> 0, 0x12345678)
  m.setU32((pUnit + 0x24) >>> 0, 0x29a)
  m.setU32((pUnit + 0x2c) >>> 0, pPath)
  m.setU32((pUnit + 0x64) >>> 0, 0xffffffff)
  m.setU32((pUnit + 0x68) >>> 0, 6)
  m.setU8((pUnit + 0x6c) >>> 0, 0)
  m.setU32((pUnit + 0x80) >>> 0, pGame)
  m.setU32((pUnit + 0xd0) >>> 0, 0x0b)
  // Dynamic path precision coords (100, 100) for types 0/1/3; static path (100, 100) for type 2.
  if (unitType === 2) {
    m.setU32((pPath + 0x0c) >>> 0, 100)
    m.setU32((pPath + 0x10) >>> 0, 100)
  } else {
    m.setU16((pPath + 0x02) >>> 0, 100)
    m.setU16((pPath + 0x06) >>> 0, 100)
    m.setU32((pPath + 0x38) >>> 0, pUnit)
  }
  const pStatListEx = STATLIST_CreateEx113c(m, pUnit, 0, pGame, 0) >>> 0
  m.set(pUnit, D2UnitStrc.pStatListEx, pStatListEx)
  return { pUnit, pUnitData, pPath, pStatListEx }
}

/**
 * Sets extended stat entries `(statId, layer, value)` directly into `pStatListEx` (`FullStats` at `+0x48`
 * via `STATLIST_SetUnitStat113c`, verifying `STATLIST_GetExtendedUnitStatsById113c` returns them).
 */
function setLayeredStats(
  m: SparseMemory113c,
  pUnit: number,
  statId: number,
  entries: ReadonlyArray<readonly [layer: number, value: number]>,
): void {
  for (const [layer, value] of entries) {
    STATLIST_SetUnitStat113c(m, pUnit, statId, value, layer)
  }
  const pCheck = m.alloc(0x40) >>> 0
  const count = STATLIST_GetExtendedUnitStatsById113c(m, pUnit, statId, pCheck, 8)
  expect(count).toBe(entries.length)
}

describe('Server Wave S3 (#2139 final 3/10 + 0x6FCFEEE0 sweep)', () => {
  describe('SRV-0x6FC21620-01: canonical MONTYPE_TestNestedBit_6FC21620_113c across all 3 native callers', () => {
    it('SUNITDMG_ComputeHitChance113c & SUNITDMG_CheckToHit113c non-dllAbi accumulate stat 0xB3 with exact (bit=layer, row=monType) order', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      // Asymmetric matrix: row=5 has bit=37 (dword 1, bit 5) set; bit=12 in row=5 is 0; bit=5 in row=37 is 0.
      fx.setMonTypeBit(5, 37)
      fx.setMonStatsMonType(1, 5)
      fx.setMonStatsMonType(2, 37)

      const playerBase = allocUnitWithStats(m, pGame, 0, 0, 1)
      const playerWithB3 = allocUnitWithStats(m, pGame, 0, 0, 2)
      const monMatch = allocUnitWithStats(m, pGame, 1, 1, 10)
      const monReversed = allocUnitWithStats(m, pGame, 1, 2, 11)

      for (const p of [playerBase.pUnit, playerWithB3.pUnit]) {
        STATLIST_SetUnitStat113c(m, p, 12, 10, 0) // level 10
        STATLIST_SetUnitStat113c(m, p, 19, 100, 0) // flat AR 100
      }
      for (const mon of [monMatch.pUnit, monReversed.pUnit]) {
        STATLIST_SetUnitStat113c(m, mon, 12, 10, 0) // level 10
        STATLIST_SetUnitStat113c(m, mon, 31, 400, 0) // defense 400
      }

      // Layer 5 must NOT match row=37 (proves (param, monType) order); layer 12 must NOT match row=5;
      // only layer 37 (+200% AR) matches row=5!
      setLayeredStats(m, playerWithB3.pUnit, 0xb3, [
        [5, 500],
        [12, 500],
        [37, 200],
      ])

      // Match against row=5: identical to +200% arBonusPct on baseline attacker, NOT +700% or +1200%.
      const expectedBaseline = SUNITDMG_ComputeHitChance113c(m, pGame, playerBase.pUnit, monMatch.pUnit, 0, 0)
      const expectedPlus200 = SUNITDMG_ComputeHitChance113c(m, pGame, playerBase.pUnit, monMatch.pUnit, 200, 0)
      expect(expectedPlus200).toBeGreaterThan(expectedBaseline)

      beginVaTrace113c()
      const actualMatch = SUNITDMG_ComputeHitChance113c(m, pGame, playerWithB3.pUnit, monMatch.pUnit, 0, 0)
      const traceMatch = endVaTrace113c()
      expect(traceMatch.has('D2Game:0x6FC21620')).toBe(true)
      expect(actualMatch).toBe(expectedPlus200)

      // Reversed orientation (row=37, layer=5 present) MUST NOT match.
      beginVaTrace113c()
      const actualReversed = SUNITDMG_ComputeHitChance113c(m, pGame, playerWithB3.pUnit, monReversed.pUnit, 0, 0)
      const traceRev = endVaTrace113c()
      expect(traceRev.has('D2Game:0x6FC21620')).toBe(true)
      expect(actualReversed).toBe(expectedBaseline)

      // Verify non-dllAbi SUNITDMG_CheckToHit113c also propagates 0x6FC21620.
      beginVaTrace113c()
      SUNITDMG_CheckToHit113c(m, pGame, playerWithB3.pUnit, monMatch.pUnit, 0)
      expect(endVaTrace113c().has('D2Game:0x6FC21620')).toBe(true)
    })

    it('SUNITDMG_AddMonsterTypeDamageBonus113c & SUNITDMG_ComputeWeaponBaseDamage113c non-dllAbi accumulate stat 0xB4 via 0x6FC21620', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      fx.setMonTypeBit(5, 37)
      fx.setMonStatsMonType(1, 5)
      fx.setMonStatsMonType(2, 37)

      const attacker = allocUnitWithStats(m, pGame, 0, 0, 1)
      const monMatch = allocUnitWithStats(m, pGame, 1, 1, 10)
      const monReversed = allocUnitWithStats(m, pGame, 1, 2, 11)

      setLayeredStats(m, attacker.pUnit, 0xb4, [
        [5, 400],
        [12, 400],
        [37, 150],
      ])

      beginVaTrace113c()
      const bonusMatch = SUNITDMG_AddMonsterTypeDamageBonus113c(m, attacker.pUnit, monMatch.pUnit)
      expect(endVaTrace113c().has('D2Game:0x6FC21620')).toBe(true)
      expect(bonusMatch).toBe(150)

      beginVaTrace113c()
      const bonusRev = SUNITDMG_AddMonsterTypeDamageBonus113c(m, attacker.pUnit, monReversed.pUnit)
      expect(endVaTrace113c().has('D2Game:0x6FC21620')).toBe(true)
      expect(bonusRev).toBe(0)

      // End-to-end through non-dllAbi SUNITDMG_ComputeWeaponBaseDamage113c:
      // min=100 (25600), max=101 (25856), +150% ED vs monMatch -> [64000, 64640) vs [25600, 25856) on monReversed.
      STATLIST_SetUnitStat113c(m, attacker.pUnit, 21, 100, 0)
      STATLIST_SetUnitStat113c(m, attacker.pUnit, 22, 101, 0)
      const pDmgMatch = m.alloc(0x70) >>> 0
      const pDmgRev = m.alloc(0x70) >>> 0

      beginVaTrace113c()
      const physMatch = SUNITDMG_ComputeWeaponBaseDamage113c(m, attacker.pUnit, monMatch.pUnit, pDmgMatch, 0, 0)
      expect(endVaTrace113c().has('D2Game:0x6FC21620')).toBe(true)
      expect(physMatch).toBeGreaterThanOrEqual(64000)
      expect(physMatch).toBeLessThan(64640)

      const physRev = SUNITDMG_ComputeWeaponBaseDamage113c(m, attacker.pUnit, monReversed.pUnit, pDmgRev, 0, 0)
      expect(physRev).toBeGreaterThanOrEqual(25600)
      expect(physRev).toBeLessThan(25856)
    })

    it('MISSILE_BuildDamageStrcFromStats113c (0x6FC5A4E0) calls canonical 0x6FC21620 (no inline duplicate) with exact (param, monType) order', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      fx.setMonTypeBit(5, 37)
      fx.setMonStatsMonType(1, 5)
      fx.setMonStatsMonType(2, 37)

      const missile = allocUnitWithStats(m, pGame, 3, 1, 20)
      const monMatch = allocUnitWithStats(m, pGame, 1, 1, 10)
      const monReversed = allocUnitWithStats(m, pGame, 1, 2, 11)

      STATLIST_SetUnitStat113c(m, missile.pUnit, 0x15, 1000, 0)
      STATLIST_SetUnitStat113c(m, missile.pUnit, 0x16, 1000, 0)
      setLayeredStats(m, missile.pUnit, 0xb4, [
        [5, 300],
        [12, 300],
        [37, 100],
      ])

      const pDmgMatch = m.alloc(0x70) >>> 0
      beginVaTrace113c()
      MISSILE_BuildDamageStrcFromStats113c(m, missile.pUnit, monMatch.pUnit, pDmgMatch)
      const trace = endVaTrace113c()
      expect(trace.has('D2Game:0x6FC5A4E0')).toBe(true)
      expect(trace.has('D2Game:0x6FC21620')).toBe(true)
      expect(m.u32((pDmgMatch + 0x08) >>> 0)).toBe(2000)

      const pDmgRev = m.alloc(0x70) >>> 0
      beginVaTrace113c()
      MISSILE_BuildDamageStrcFromStats113c(m, missile.pUnit, monReversed.pUnit, pDmgRev)
      expect(endVaTrace113c().has('D2Game:0x6FC21620')).toBe(true)
      expect(m.u32((pDmgRev + 0x08) >>> 0)).toBe(1000)
    })
  })

  describe('SRV-0x6FCFCE00-01: 0x6FCFBED0 divide-first scaling + unclamped roll-before-clamp & 0x6FCFCE00 dllAbi=true', () => {
    it('SUNITDMG_RollDamageValue113c non-dllAbi uses divide-first scaling when val > 0x100000 or pct > 0x10000', () => {
      const m = new SparseMemory113c()
      const pUnit = m.alloc(0x100) >>> 0
      m.setU32((pUnit + 0x20) >>> 0, 12345)
      m.setU32((pUnit + 0x24) >>> 0, 666)

      // val = 0x100001 (1048577) > 0x100000, pct = 50:
      // divide-first: 1048577 + Math.trunc(1048577 / 100) * 50 = 1048577 + 524250 = 1572827
      // (naive mul-first would be 1572865, delta = 38).
      const highValNonDll = SUNITDMG_RollDamageValue113c(m, pUnit, 0x100001, 0x100001, 0, 0, 50, 0, 0)
      const highValDll = SUNITDMG_RollDamageValue113c(m, pUnit, 0, 0x100001, 0x100001, 50, 50, 0, 0, true)
      expect(highValNonDll).toBe(1572827)
      expect(highValNonDll).toBe(highValDll)

      // val = 50, pct = 0x10001 (65537) > 0x10000:
      // divide-first: 50 + Math.trunc(65537 / 100) * 50 = 50 + 32750 = 32800
      // (naive mul-first would be 32818, delta = 18).
      const highPctNonDll = SUNITDMG_RollDamageValue113c(m, pUnit, 50, 50, 0, 0, 0x10001, 0, 0)
      const highPctDll = SUNITDMG_RollDamageValue113c(m, pUnit, 0, 50, 50, 0x10001, 0x10001, 0, 0, true)
      expect(highPctNonDll).toBe(32800)
      expect(highPctNonDll).toBe(highPctDll)
    })

    it('SUNITDMG_RollDamageValue113c non-dllAbi rolls 0x6FC211D0 on signed unclamped (hi - lo) BEFORE clamping final sum >= 0', () => {
      const m = new SparseMemory113c()
      const pUnit = m.alloc(0x100) >>> 0
      const seedHi = 0x29a

      // Case 1: lo = 1000 + (-1500) = -500, hi = 1000 + 500 = +1500 -> delta = 2000 (NOT clamped 1500).
      // Pick seed where (nextLo % 2000) < 500 -> rolled < 0 -> clamped to 0, seed advances, 0x6FC211D0 hit.
      const seedLoNeg = findSeedLo(seedHi, (n) => n % 2000 < 500)
      m.setU32((pUnit + 0x20) >>> 0, seedLoNeg)
      m.setU32((pUnit + 0x24) >>> 0, seedHi)
      beginVaTrace113c()
      const resNeg = SUNITDMG_RollDamageValue113c(m, pUnit, 1000, 1000, 0, 0, 0, -150, 50)
      const traceNeg = endVaTrace113c()
      expect(traceNeg.has('D2Game:0x6FC211D0')).toBe(true)
      expect(resNeg).toBe(0)
      expect(m.u32((pUnit + 0x20) >>> 0)).toBe(nextLcgLo(seedLoNeg, seedHi))

      // Case 2: pick seed where r = (nextLo % 2000) >= 500 -> exact -500 + r, matching dllAbi=true.
      const seedLoPos = findSeedLo(seedHi, (n) => n % 2000 >= 500 && (n % 2000) - 500 !== n % 1500)
      const expectedPos = -500 + (nextLcgLo(seedLoPos, seedHi) % 2000)
      m.setU32((pUnit + 0x20) >>> 0, seedLoPos)
      m.setU32((pUnit + 0x24) >>> 0, seedHi)
      const resPosNonDll = SUNITDMG_RollDamageValue113c(m, pUnit, 1000, 1000, 0, 0, 0, -150, 50)
      m.setU32((pUnit + 0x20) >>> 0, seedLoPos)
      m.setU32((pUnit + 0x24) >>> 0, seedHi)
      const resPosDll = SUNITDMG_RollDamageValue113c(m, pUnit, 0, 1000, 1000, -150, 50, 0, 0, true)
      expect(resPosNonDll).toBe(expectedPos)
      expect(resPosNonDll).toBe(resPosDll)

      // Case 3: both scaled endpoints negative (lo = -500, hi = -100) with hi > lo:
      // still consumes RNG via 0x6FC211D0(400) before clamping final result to 0.
      m.setU32((pUnit + 0x20) >>> 0, 777)
      m.setU32((pUnit + 0x24) >>> 0, seedHi)
      beginVaTrace113c()
      const resBothNeg = SUNITDMG_RollDamageValue113c(m, pUnit, 1000, 1000, 0, 0, 0, -150, -110)
      expect(endVaTrace113c().has('D2Game:0x6FC211D0')).toBe(true)
      expect(resBothNeg).toBe(0)
      expect(m.u32((pUnit + 0x20) >>> 0)).toBe(nextLcgLo(777, seedHi))
    })

    it('SUNITDMG_RollSkillPhysAndElemDamage_6FCFCE00_113c routes through dllAbi=true 0x6FCFC530 -> 0x6FCFBED0 (divide-first + unclamped roll)', () => {
      const fx = createS3Fixture()
      const { m, pGame, pSkillsTxt } = fx
      const skillId = 5
      const pSk = (pSkillsTxt + skillId * D2SkillsTxt_SIZE) >>> 0
      // nHitShift = 0, dwMinDam = 0x100001 (1048577), dwMaxDam = 0x100002 (1048578) -> delta=1 -> deterministic roll 0.
      m.setU8((pSk + 0x1a4) >>> 0, 0)
      m.setU32((pSk + 0x1a8) >>> 0, 0x100001)
      m.setU32((pSk + 0x1ac) >>> 0, 0x100002)
      m.setU32((pSk + 0x1d8) >>> 0, 0xffffffff) // no extra dmg% calc
      m.setU8((pSk + 0x1dc) >>> 0, 0) // no elem dmg

      const attacker = allocUnitWithStats(m, pGame, 0, 0, 1)
      STATLIST_SetUnitStat113c(m, attacker.pUnit, 25, 50, 0) // +50% ED
      const pDmg = m.alloc(0x70) >>> 0

      beginVaTrace113c()
      SUNITDMG_RollSkillPhysAndElemDamage_6FCFCE00_113c(m, attacker.pUnit, skillId, 1, pDmg)
      const trace = endVaTrace113c()
      expect(trace.has('D2Game:0x6FCFCE00')).toBe(true)
      expect(trace.has('D2Game:0x6FCFC530')).toBe(true)
      expect(trace.has('D2Game:0x6FCFBED0')).toBe(true)
      expect(trace.has('D2Game:0x6FC211D0')).toBe(true)
      // Divide-first: 1048577 + Math.trunc(1048577 / 100) * 50 = 1572827 (NOT naive 1572865).
      expect(m.u32((pDmg + 0x08) >>> 0)).toBe(1572827)

      // Also verify skillPhysOverride path uses divide-first scaleDivRatioDll113c(phys, srcDmg, 128):
      // phys = 1572827 (> 0x100000), srcDmg = 65 -> Math.trunc(1572827 / 128) * 65 = 12287 * 65 = 798655
      // (naive Math.trunc(1572827 * 65 / 128) would be 798701, delta = 46).
      const pDmgOverride = m.alloc(0x70) >>> 0
      const physScaled = SUNITDMG_ComputeWeaponBaseDamage113c(m, attacker.pUnit, 0, pDmgOverride, 0, 0, 0, {
        min256: 0x100001,
        max256: 0x100002,
        nSrcDamage: 65,
      })
      expect(physScaled).toBe(798655)
      expect(m.u32((pDmgOverride + 0x08) >>> 0)).toBe(798655)
    })
  })

  describe('SRV-0x6FC68300-01: 0x6FD00C80 -> 0x6FD00BF0 -> 0x6FC68300 NPC/object interact teardown', () => {
    function linkPlayerInteractNode(
      m: SparseMemory113c,
      pPlayer: number,
      pNext: number,
    ): number {
      const pNode = m.alloc(0x10) >>> 0
      m.setU32(pNode, pPlayer)
      m.setU32((pNode + 0x08) >>> 0, pNext)
      return pNode
    }

    it('SUNIT_DeactivateAndRemoveUnit113c unlinks middle and head player nodes from NPC pInteract (+0x30) and clears +0x64..+0x6C', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      // Test both with pGame+0x1d24 === 0 (guarded cleanly in 0x6FCAF5C0) and non-zero pNpcControl.
      const npc = allocUnitWithStats(m, pGame, 1, 1, 100)
      const pOther1 = allocUnitWithStats(m, pGame, 0, 0, 1)
      const pPlayerMid = allocUnitWithStats(m, pGame, 0, 0, 2)
      const pOther2 = allocUnitWithStats(m, pGame, 0, 0, 3)
      SUNIT_InsertServerUnit113c(m, pGame, npc.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, pOther1.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, pPlayerMid.pUnit)

      const pInteract = m.alloc(0x10) >>> 0
      const nodeTail = linkPlayerInteractNode(m, pOther2.pUnit, 0)
      const nodeMid = linkPlayerInteractNode(m, pPlayerMid.pUnit, nodeTail)
      const nodeHead = linkPlayerInteractNode(m, pOther1.pUnit, nodeMid)
      m.setU32(pInteract, nodeHead)
      m.setU32((npc.pUnitData + 0x30) >>> 0, pInteract)

      // Mark pPlayerMid interacting with NPC (type=1, guid=100) with pGame+0x1d24 === 0.
      m.setU32((pPlayerMid.pUnit + 0x64) >>> 0, 100)
      m.setU32((pPlayerMid.pUnit + 0x68) >>> 0, 1)
      m.setU8((pPlayerMid.pUnit + 0x6c) >>> 0, 1)

      beginVaTrace113c()
      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, pPlayerMid.pUnit, 1)
      const traceMid = endVaTrace113c()
      expect(traceMid.has('D2Game:0x6FD00C80')).toBe(true)
      expect(traceMid.has('D2Game:0x6FD00BF0')).toBe(true)
      expect(traceMid.has('D2Game:0x6FC68300')).toBe(true)
      expect(traceMid.has('D2Game:0x6FCAFAF0')).toBe(true)
      expect(m.u32(pInteract)).toBe(nodeHead)
      expect(m.u32((nodeHead + 0x08) >>> 0)).toBe(nodeTail)
      expect(m.u32((pPlayerMid.pUnit + 0x64) >>> 0)).toBe(0xffffffff)
      expect(m.u32((pPlayerMid.pUnit + 0x68) >>> 0)).toBe(6)
      expect(m.u8((pPlayerMid.pUnit + 0x6c) >>> 0)).toBe(0)

      // Now attach a real pNpcControl table at pGame+0x1d24 and remove head node (pOther1).
      const pNpcControl = m.alloc(0x10) >>> 0
      const pNpcTable = m.alloc(0x40 * 0x44) >>> 0
      m.setU32((pNpcControl + 0x04) >>> 0, pNpcTable)
      m.setU32((pGame + 0x1d24) >>> 0, pNpcControl)
      m.setU32((pOther1.pUnit + 0x64) >>> 0, 100)
      m.setU32((pOther1.pUnit + 0x68) >>> 0, 1)
      m.setU8((pOther1.pUnit + 0x6c) >>> 0, 1)

      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, pOther1.pUnit, 1)
      expect(m.u32(pInteract)).toBe(nodeTail)
      expect(m.u8((pOther1.pUnit + 0x6c) >>> 0)).toBe(0)
    })

    it('SUNIT_FreeUnit113c inherits 0x6FD00BF0 -> 0x6FC68300 teardown for player units', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      const npc = allocUnitWithStats(m, pGame, 1, 1, 101)
      const player = allocUnitWithStats(m, pGame, 0, 0, 4)
      SUNIT_InsertServerUnit113c(m, pGame, npc.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, player.pUnit)

      const pInteract = m.alloc(0x10) >>> 0
      const node = linkPlayerInteractNode(m, player.pUnit, 0)
      m.setU32(pInteract, node)
      m.setU32((npc.pUnitData + 0x30) >>> 0, pInteract)

      m.setU32((player.pUnit + 0x64) >>> 0, 101)
      m.setU32((player.pUnit + 0x68) >>> 0, 1)
      m.setU8((player.pUnit + 0x6c) >>> 0, 1)

      beginVaTrace113c()
      SUNIT_FreeUnit113c(m, pGame, player.pUnit)
      const trace = endVaTrace113c()
      expect(trace.has('D2Game:0x6FD020A0')).toBe(true)
      expect(trace.has('D2Game:0x6FD00C80')).toBe(true)
      expect(trace.has('D2Game:0x6FD00BF0')).toBe(true)
      expect(trace.has('D2Game:0x6FC68300')).toBe(true)
      expect(m.u32(pInteract)).toBe(0)
      expect(m.u8((player.pUnit + 0x6c) >>> 0)).toBe(0)
    })

    it('handles pInteract===0, pGame===0, bInteracting===0, monster type===1, and object type===2 (0x151 & normal)', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      const npcNoInteract = allocUnitWithStats(m, pGame, 1, 1, 200)
      const objSpecial = allocUnitWithStats(m, pGame, 2, 0x151, 201, 2)
      const objNormal = allocUnitWithStats(m, pGame, 2, 0x3b, 202, 2)
      const pSub7c = m.alloc(0x08) >>> 0
      const pField7c = m.alloc(0x08) >>> 0
      m.setU32(pSub7c, 42)
      m.setU32(pField7c, pSub7c)
      m.setU32((objSpecial.pUnit + 0x7c) >>> 0, pField7c)
      SUNIT_InsertServerUnit113c(m, pGame, npcNoInteract.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, objSpecial.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, objNormal.pUnit)

      // pGame === 0: safe early return without throw.
      const p0 = allocUnitWithStats(m, pGame, 0, 0, 10)
      m.setU32((p0.pUnit + 0x64) >>> 0, 200)
      m.setU32((p0.pUnit + 0x68) >>> 0, 1)
      m.setU8((p0.pUnit + 0x6c) >>> 0, 1)
      expect(() => SUNIT_CancelPlayerUnitInteraction_6FD00BF0_113c(m, p0.pUnit, 0)).not.toThrow()

      // pInteract === 0: hits 0x6FC68300 cleanly without throw and clears player interact fields.
      SUNIT_InsertServerUnit113c(m, pGame, p0.pUnit)
      beginVaTrace113c()
      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, p0.pUnit, 1)
      expect(endVaTrace113c().has('D2Game:0x6FC68300')).toBe(true)
      expect(m.u32((p0.pUnit + 0x64) >>> 0)).toBe(0xffffffff)
      expect(m.u8((p0.pUnit + 0x6c) >>> 0)).toBe(0)

      // bInteracting === 0: hits 0x6FD00BF0, does NOT hit 0x6FC68300.
      const pIdle = allocUnitWithStats(m, pGame, 0, 0, 11)
      SUNIT_InsertServerUnit113c(m, pGame, pIdle.pUnit)
      beginVaTrace113c()
      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, pIdle.pUnit, 1)
      const traceIdle = endVaTrace113c()
      expect(traceIdle.has('D2Game:0x6FD00BF0')).toBe(true)
      expect(traceIdle.has('D2Game:0x6FC68300')).toBe(false)

      // Monster unit (type === 1): jump table 0x6FD00CE8 skips 0x6FD00BF0 completely.
      const mon = allocUnitWithStats(m, pGame, 1, 1, 203)
      SUNIT_InsertServerUnit113c(m, pGame, mon.pUnit)
      beginVaTrace113c()
      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, mon.pUnit, 1)
      expect(endVaTrace113c().has('D2Game:0x6FD00BF0')).toBe(false)

      // Object classId === 0x151: clears *(pField7C) to 0xFFFFFFFF.
      const pObjA = allocUnitWithStats(m, pGame, 0, 0, 12)
      m.setU32((pObjA.pUnit + 0x64) >>> 0, 201)
      m.setU32((pObjA.pUnit + 0x68) >>> 0, 2)
      m.setU8((pObjA.pUnit + 0x6c) >>> 0, 1)
      SUNIT_InsertServerUnit113c(m, pGame, pObjA.pUnit)
      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, pObjA.pUnit, 1)
      expect(m.u32(pSub7c)).toBe(0xffffffff)
      expect(m.u8((pObjA.pUnit + 0x6c) >>> 0)).toBe(0)

      // Normal object: resets anim mode to 0.
      const pObjB = allocUnitWithStats(m, pGame, 0, 0, 13)
      m.setU32((pObjB.pUnit + 0x64) >>> 0, 202)
      m.setU32((pObjB.pUnit + 0x68) >>> 0, 2)
      m.setU8((pObjB.pUnit + 0x6c) >>> 0, 1)
      SUNIT_InsertServerUnit113c(m, pGame, pObjB.pUnit)
      SUNIT_DeactivateAndRemoveUnit113c(m, pGame, pObjB.pUnit, 1)
      expect(m.u32((objNormal.pUnit + 0x10) >>> 0)).toBe(0)
      expect(m.u8((pObjB.pUnit + 0x6c) >>> 0)).toBe(0)
    })
  })

  describe('SUNITDMG_DistributeExperience113c (0x6FCFEEE0) sweep: dllAbi=true with bUpdatePetKill=1', () => {
    function attachPlayerPackLeader(
      m: SparseMemory113c,
      pGame: number,
      pMonData: number,
      ownerGuid: number,
    ): void {
      const pAiGen = m.alloc(0x40) >>> 0
      m.setU32((pAiGen + 0x28) >>> 0, pGame)
      m.setU32((pAiGen + 0x2c) >>> 0, ownerGuid >>> 0)
      m.setU32((pAiGen + 0x30) >>> 0, 0) // UNIT_PLAYER
      m.setU32((pMonData + 0x28) >>> 0, pAiGen)
    }

    it('AI_ThreeStageSuicideMinion_6FC9F5A0_113c (stage 2) calls 0x6FCFEEE0 dllAbi=true (arena + quest + mode 0 death)', () => {
      const fx = createS3Fixture()
      const { m, pGame, pMonStats } = fx
      fx.setMonStatsKillable(1)
      const target = allocUnitWithStats(m, pGame, 0, 0, 1)
      const minion = allocUnitWithStats(m, pGame, 1, 1, 10, 1)
      SUNIT_InsertServerUnit113c(m, pGame, target.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, minion.pUnit)

      const pAiCtrl = m.alloc(0x30) >>> 0
      m.setU32((pAiCtrl + 0x14) >>> 0, 2) // nStage = 2
      const pAiParam = m.alloc(0x30) >>> 0
      m.setU32(pAiParam, pAiCtrl)
      m.setU32((pAiParam + 0x08) >>> 0, target.pUnit)
      m.setU32((pAiParam + 0x1c) >>> 0, (pMonStats + 1 * 0x1a8) >>> 0)

      beginVaTrace113c()
      AI_ThreeStageSuicideMinion_6FC9F5A0_113c(m, pGame, minion.pUnit, pAiParam)
      const trace = endVaTrace113c()
      expect(trace.has('D2Game:0x6FCFEEE0')).toBe(true)
      expect(trace.has('D2Game:0x6FCD2940')).toBe(true) // ARENA_ProcessKillScoreUpdate
      expect(trace.has('D2Game:0x6FC55EF0')).toBe(true) // QUESTS_OnMonsterKill
      expect(m.u32((minion.pUnit + 0x10) >>> 0)).toBe(0) // MONMODE_DEATH
      expect(m.u32((target.pUnit + 0x10) >>> 0)).toBe(1) // attacker untouched
    })

    it('AI_TickSummonedTimedAttacker_6FCC4D10_113c, AIBAAL_CloneThink_6FCD8460_113c & AI_Think_Raven_6FCCA1D0_113c pass bUpdatePetKill=1 (0x6FCB8120)', () => {
      const fx = createS3Fixture()
      const { m, pGame, pMonStats } = fx
      fx.setMonStatsKillable(1)
      const owner = allocUnitWithStats(m, pGame, 0, 0, 50)
      SUNIT_InsertServerUnit113c(m, pGame, owner.pUnit)

      // 1. k2-w4b6: AI_TickSummonedTimedAttacker_6FCC4D10_113c (missing owner bit 10 -> kill with bUpdatePetKill=1)
      const petA = allocUnitWithStats(m, pGame, 1, 1, 51, 1)
      attachPlayerPackLeader(m, pGame, petA.pUnitData, 50)
      beginVaTrace113c()
      AI_TickSummonedTimedAttacker_6FCC4D10_113c(m, pGame, petA.pUnit, m.alloc(0x30) >>> 0)
      const traceA = endVaTrace113c()
      expect(traceA.has('D2Game:0x6FCFEEE0')).toBe(true)
      expect(traceA.has('D2Game:0x6FCB8120')).toBe(true) // PETS_OnPetOrMercKilled
      expect(m.u32((petA.pUnit + 0x10) >>> 0)).toBe(0)

      // 2. k2-w7b3: AIBAAL_CloneThink_6FCD8460_113c (missing owner bit 10 -> kill with bUpdatePetKill=1)
      const petB = allocUnitWithStats(m, pGame, 1, 1, 52, 1)
      attachPlayerPackLeader(m, pGame, petB.pUnitData, 50)
      beginVaTrace113c()
      AIBAAL_CloneThink_6FCD8460_113c(m, pGame, petB.pUnit, m.alloc(0x30) >>> 0)
      const traceB = endVaTrace113c()
      expect(traceB.has('D2Game:0x6FCFEEE0')).toBe(true)
      expect(traceB.has('D2Game:0x6FCB8120')).toBe(true)
      expect(m.u32((petB.pUnit + 0x10) >>> 0)).toBe(0)

      // 3. k2-w12b1: AI_Think_Raven_6FCCA1D0_113c (nHitsLeft === 0 -> kill self with bUpdatePetKill=1)
      const raven = allocUnitWithStats(m, pGame, 1, 1, 53, 1)
      attachPlayerPackLeader(m, pGame, raven.pUnitData, 50)
      const pRavenCtrl = m.alloc(0x30) >>> 0
      m.setU32((pRavenCtrl + 0x14) >>> 0, 0) // nHitsLeft = 0
      const pRavenArgs = m.alloc(0x30) >>> 0
      m.setU32(pRavenArgs, pRavenCtrl)
      m.setU32((pRavenArgs + 0x1c) >>> 0, (pMonStats + 1 * 0x1a8) >>> 0)
      beginVaTrace113c()
      AI_Think_Raven_6FCCA1D0_113c(m, pGame, raven.pUnit, pRavenArgs)
      const traceR = endVaTrace113c()
      expect(traceR.has('D2Game:0x6FCFEEE0')).toBe(true)
      expect(traceR.has('D2Game:0x6FCB8120')).toBe(true)
      expect(m.u32((raven.pUnit + 0x10) >>> 0)).toBe(0)
    })

    it('SKILLS_FreeOrDistributeExpForLinkedMonster_6FCC2EE0_113c kills linked pNode (victim) with pUnit (attacker) unswapped', () => {
      const fx = createS3Fixture()
      const { m, pGame } = fx
      fx.setMonStatsKillable(1)
      const pCaster = allocUnitWithStats(m, pGame, 1, 1, 60, 1)
      const pLinked = allocUnitWithStats(m, pGame, 1, 1, 61, 1)
      SUNIT_InsertServerUnit113c(m, pGame, pCaster.pUnit)
      SUNIT_InsertServerUnit113c(m, pGame, pLinked.pUnit)
      m.setU32((pCaster.pUnitData + 0x40) >>> 0, 61) // linked target guid

      beginVaTrace113c()
      SKILLS_FreeOrDistributeExpForLinkedMonster_6FCC2EE0_113c(m, pCaster.pUnit, pGame)
      const trace = endVaTrace113c()
      expect(trace.has('D2Game:0x6FCFEEE0')).toBe(true)
      expect(m.u32((pLinked.pUnit + 0xc4) >>> 0) & 0x04000000).toBe(0x04000000)
      expect(m.u32((pLinked.pUnit + 0x10) >>> 0)).toBe(0) // victim died
      expect(m.u32((pCaster.pUnit + 0x10) >>> 0)).toBe(1) // attacker stayed alive
      expect(m.u32((pCaster.pUnitData + 0x40) >>> 0)).toBe(0xffffffff)
    })
  })
})
