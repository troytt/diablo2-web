/**
 * Issue #2223 — Regression tests for Paladin Blessed Hammer (`#112`, `D2Game:0x6FCB94C0`,
 * `SrvDoFunc[73]`) Concentration Aura (`#113`, `STATE_CONCENTRATION = 42`) 50% ED scaling.
 *
 * Ground truth (Diablo II: LoD v1.13c):
 * - `D2Game:0x6FCB95AC..0x6FCB9604` reloads `nSkillId` from `[esp+0x7c]` (NOT `nSkillLevel` from
 *   `[esp+0x80]`) and invokes `D2Common.#10037` (`0x6FD9FE80`). When the returned bonus is
 *   non-zero, it scales the spawned missile's `STAT_MAGICMINDAM (0x34)` and
 *   `STAT_MAGICMAXDAM (0x35)` base stats at spawn time via `mulDiv113c(bonus + 100, base, 100)`.
 * - `D2Common:0x6FD9FE80` reads `STAT_DAMAGEPERCENT (25)` from the `dwStateNo == 42` sub-list
 *   base array (`+0x24`), multiplies by `Skills.bin[nSkillId].Param1 (+0x148)` (`4` for Blessed
 *   Hammer), and divides by `8` with truncation toward zero (`cdq; and edx, 7; add; sar 3`).
 * - `D2Game:0x6FC5A790` (`Missiles.bin[92]` `pSrvDmgFunc = 5`) applies the `+50%` undead and
 *   `+50%` demon bonuses at hit time using `mulDiv113c(50, baseElem, 100)` after spawn-time
 *   Concentration scaling and its truncation.
 */

import { describe, expect, it } from 'vitest'
import { D2gsKernelBridge113c } from '../../../src/server-host/index.ts'
import { MONSTER_CheckMonTypeFlag0x20_113c } from '../../../src/server/common/drlg/drlg-ver.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/server/common/inline-helpers.ts'
import { PATH_SetTargetPos113c } from '../../../src/server/common/path.ts'
import {
  SKILLS_AddSkillToUnit113c,
  SKILLS_ScaleValueByMasteryAndSkillParam1113c,
  SKILLS_SetSkillLevelOnUnit113c,
} from '../../../src/server/common/skills.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleState113c,
  STATLIST_AllocList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_GetStatValue113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_MergeStatLists113c,
  STATLIST_RemoveSubList113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { UNITS_GetRoom113c } from '../../../src/server/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import {
  AURA_CheckUnitMatchesFilterFlags113c,
  SrvDoFunc_065_AuraRadialStatBuff113c,
} from '../../../src/server/game/k2-gap-itemdef-113c.ts'
import { MISSILES_ApplyDemonUndeadElemBonus_6FC5A790_113c } from '../../../src/server/game/k2-w4b2-113c.ts'
import { SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c } from '../../../src/server/game/k2-w5b2-113c.ts'
import {
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  SUNIT_AllocUnitData113c,
  UNIT_GetPosX113c,
  UNIT_GetPosY113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { UNIT_MISSILE, UNIT_MONSTER, UNIT_PLAYER } from '../../../src/server/index.ts'
import {
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2SkillsTxt_SIZE,
  D2StatListStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import type { Memory113c } from '../../../src/server/mem/sparse-memory.ts'
import { MONSTERS_IsDemonOrUndead113c } from '../../../src/server/tables/datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { createK2DatatblsMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'

const SKILL_BLESSED_AIM = 108
const SKILL_BLESSED_HAMMER = 112
const SKILL_CONCENTRATION = 113
const SKILL_VIGOR = 115

const MISSILE_BLESSED_HAMMER = 92

const STATE_MIGHT = 33
const STATE_CONCENTRATION = 42
const STATE_FANATICISM = 49

const STAT_DAMAGEPERCENT = 25 // 0x19
const STAT_MAGICMINDAM = 0x34 // 52
const STAT_MAGICMAXDAM = 0x35 // 53

const MON_FALLEN1 = 19 // demon (bit 5)
const MON_CROWNEST1 = 206 // neutral (neither undead nor demon)
const MON_REANIMATEDHORDE5 = 440 // lUndead (bit 3)

const SKILLS_TXT_COUNT = 357
const SKILLS_PARAM1_OFF = 0x148
const STATLIST_FLAG_EXTENDED = 0x80000000
const CONC_AURA_FILTER = 0x12003

interface HammerWorld {
  readonly bridge: D2gsKernelBridge113c
  readonly m: Memory113c
  readonly pGame: number
  readonly pCaster: number
  readonly pRoom: number
}

function createHammerWorld(opts?: {
  readonly difficulty?: 0 | 1 | 2
  readonly vigorBlvl?: number
  readonly blessedAimBlvl?: number
}): HammerWorld {
  const initialSkillLevels: Record<number, number> = {
    [SKILL_BLESSED_HAMMER]: 20,
  }
  if ((opts?.vigorBlvl ?? 0) > 0) initialSkillLevels[SKILL_VIGOR] = opts!.vigorBlvl!
  if ((opts?.blessedAimBlvl ?? 0) > 0) initialSkillLevels[SKILL_BLESSED_AIM] = opts!.blessedAimBlvl!

  // areaId 2 (Blood Moor) is non-town so Concentration aurafilter 0x12003 applies to allies.
  const bridge = new D2gsKernelBridge113c({
    areaId: 2,
    initSeed: 12345,
    difficulty: opts?.difficulty ?? 1,
    initialSkillLevels,
  })
  const conn = bridge.connectD2gsAdapter({
    defaultCharName: 'Hammer',
    defaultCharClass: 3, // Paladin
  })
  for (let i = 0; i < 4; i += 1) bridge.stepFrame()
  bridge.drainUncompressedS2CPackets()

  const m = bridge.m
  const pGame = bridge.pGame >>> 0
  const pCaster = conn.handle.getPlayerPtr() >>> 0
  const pRoom = UNITS_GetRoom113c(m, pCaster) >>> 0

  // Ensure non-zero base skills are registered when explicitly requested after bridge boot.
  if (opts?.vigorBlvl !== undefined && opts.vigorBlvl > 0) {
    SKILLS_AddSkillToUnit113c(m, pCaster, SKILL_VIGOR)
    SKILLS_SetSkillLevelOnUnit113c(m, pCaster, SKILL_VIGOR, opts.vigorBlvl, 0, 0, 0)
  }
  if (opts?.blessedAimBlvl !== undefined && opts.blessedAimBlvl > 0) {
    SKILLS_AddSkillToUnit113c(m, pCaster, SKILL_BLESSED_AIM)
    SKILLS_SetSkillLevelOnUnit113c(m, pCaster, SKILL_BLESSED_AIM, opts.blessedAimBlvl, 0, 0, 0)
  }

  // Give the caster a valid non-zero target coordinate for 0x6FCBFA30.
  const px = UNIT_GetPosX113c(m, pCaster) | 0
  const py = UNIT_GetPosY113c(m, pCaster) | 0
  const pPath = m.get(pCaster, D2UnitStrc.pPath) >>> 0
  PATH_SetTargetPos113c(m, pPath, (px + 4) | 0, (py + 2) | 0)

  return { bridge, m, pGame, pCaster, pRoom }
}

function getSkillRecordPtr(m: Memory113c, skillId: number): number {
  const pSgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  const pBase = m.u32((pSgpt + 0xb98) >>> 0) >>> 0
  return (pBase + Math.imul(skillId | 0, D2SkillsTxt_SIZE)) >>> 0
}

function setStateDamagePercent(
  m: Memory113c,
  pUnit: number,
  stateId: number,
  edPercent: number,
): number {
  const existing = STATLIST_GetStatListFromUnitAndState113c(m, pUnit, stateId) >>> 0
  if (existing !== 0) {
    STATLIST_RemoveSubList113c(m, existing)
  }
  const ownerId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
  const pSub = STATLIST_AllocList113c(m, 0, UNIT_PLAYER, ownerId, stateId, 0) >>> 0
  STATLIST_SetState113c(m, pSub, stateId)
  STATLIST_SetStat113c(m, pSub, STAT_DAMAGEPERCENT, edPercent | 0, 0)
  STATLIST_MergeStatLists113c(m, pUnit, pSub, 1)
  STATES_ToggleState113c(m, pUnit, stateId, true)
  return pSub
}

function clearStateSubList(m: Memory113c, pUnit: number, stateId: number): void {
  const existing = STATLIST_GetStatListFromUnitAndState113c(m, pUnit, stateId) >>> 0
  if (existing !== 0) {
    STATLIST_RemoveSubList113c(m, existing)
  }
  STATES_ToggleState113c(m, pUnit, stateId, false)
}

function spawnBlessedHammer(
  w: HammerWorld,
  skillLevel: number,
  traceVas?: { out: Set<string> },
): {
  readonly pMissile: number
  readonly minBase: number
  readonly maxBase: number
} {
  const prevGuid = w.m.u32((w.pGame + 0x9c) >>> 0) >>> 0
  let rc = 0
  if (traceVas !== undefined) {
    beginVaTrace113c()
    try {
      rc = SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c(
        w.m,
        w.pGame,
        w.pCaster,
        SKILL_BLESSED_HAMMER,
        skillLevel,
      )
    } finally {
      traceVas.out = endVaTrace113c()
    }
  } else {
    rc = SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c(
      w.m,
      w.pGame,
      w.pCaster,
      SKILL_BLESSED_HAMMER,
      skillLevel,
    )
  }
  expect(rc).toBe(1)

  const nextGuid = w.m.u32((w.pGame + 0x9c) >>> 0) >>> 0
  expect(nextGuid).not.toBe(prevGuid)

  const pMissile = SUNIT_GetServerUnit113c(w.m, w.pGame, UNIT_MISSILE, nextGuid) >>> 0
  expect(pMissile).toBeGreaterThan(0)
  expect(w.m.get(pMissile, D2UnitStrc.dwClassId)).toBe(MISSILE_BLESSED_HAMMER)

  return {
    pMissile,
    minBase: STATLIST_GetUnitBaseStat113c(w.m, pMissile, STAT_MAGICMINDAM, 0) | 0,
    maxBase: STATLIST_GetUnitBaseStat113c(w.m, pMissile, STAT_MAGICMAXDAM, 0) | 0,
  }
}

/**
 * Overrides `Skills.bin[112]` on an isolated `D2gsKernelBridge113c` instance so `0x6FDA0460` /
 * `0x6FDA0360` emit exact fixed-point `[minVal, maxVal]` prior to `0x6FCB95AC` Concentration scaling.
 */
function pinBlessedHammerBaseDamage(m: Memory113c, minVal: number, maxVal: number): void {
  const pSk = getSkillRecordPtr(m, SKILL_BLESSED_HAMMER)
  m.setU8((pSk + 0x1a4) >>> 0, 0) // HitShift = 0
  m.setU32((pSk + 0x1e0) >>> 0, minVal >>> 0) // EMin
  m.setU32((pSk + 0x1e4) >>> 0, maxVal >>> 0) // EMax
  m.fill((pSk + 0x1e8) >>> 0, 20, 0) // EMinLev1..5 = 0
  m.fill((pSk + 0x1fc) >>> 0, 20, 0) // EMaxLev1..5 = 0
  m.setU32((pSk + 0x210) >>> 0, 0xffffffff) // EDmgSymPerCalc = none
}

function evalHammerHitMagicDamage(w: HammerWorld, pMissile: number, pTarget: number): number {
  const pDamage = w.m.alloc(D2DamageStrc_SIZE) >>> 0
  w.m.fill(pDamage, D2DamageStrc_SIZE, 0)
  MISSILES_ApplyDemonUndeadElemBonus_6FC5A790_113c(w.m, w.pGame, pMissile, pTarget, pDamage)
  return w.m.get(pDamage, D2DamageStrc.dwMagDamage) | 0
}

function spawnMonsterTarget(w: HammerWorld, hcIdx: number, dx: number): number {
  const px = UNIT_GetPosX113c(w.m, w.pCaster) | 0
  const py = UNIT_GetPosY113c(w.m, w.pCaster) | 0
  const pMon =
    SUNIT_AllocUnitData113c(w.m, UNIT_MONSTER, hcIdx, (px + dx) | 0, py, w.pGame, w.pRoom, 1, 0, 0) >>> 0
  expect(pMon).toBeGreaterThan(0)
  w.m.set(pMon, D2UnitStrc.dwAnimMode, 1) // alive neutral
  return pMon
}

describe('[#2223] Blessed Hammer (112) Concentration Aura (113) 50% ED bonus (1.13c)', () => {
  it('matches compiled 1.13c Skills.bin Param1 values across bridge tables and d2game-datatbls-113c.img.gz', () => {
    const w = createHammerWorld()
    const dumpMem = createK2DatatblsMemory113c()

    const bridgeSgpt = w.m.u32(w.m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C)) >>> 0
    const dumpSgpt = dumpMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    expect(w.m.u32((bridgeSgpt + 0xba0) >>> 0)).toBe(SKILLS_TXT_COUNT)
    expect(dumpMem.u32((dumpSgpt + 0xba0) >>> 0)).toBe(SKILLS_TXT_COUNT)

    const expectedParam1: ReadonlyArray<readonly [number, number]> = [
      [0, 0], // Attack
      [19, 300], // Impale
      [25, 0], // Plague Javelin (hit by buggy slvl=25)
      [27, 3], // Immolation Arrow (hit by buggy slvl=27)
      [28, 250], // Dopplezon
      [SKILL_BLESSED_HAMMER, 4], // Blessed Hammer (4/8 = 50%)
    ]
    for (const [skillId, expected] of expectedParam1) {
      expect(w.m.u32((getSkillRecordPtr(w.m, skillId) + SKILLS_PARAM1_OFF) >>> 0) | 0).toBe(expected)
      expect(dumpMem.u32((getSkillRecordPtr(dumpMem, skillId) + SKILLS_PARAM1_OFF) >>> 0) | 0).toBe(
        expected,
      )
    }
  })

  it('reproduces NM g3 F266: slvl=25, syn=70%, Conc ED=390 scales [112_716, 114_457] -> [332_512, 337_648]', () => {
    const w = createHammerWorld({ difficulty: 1, vigorBlvl: 4, blessedAimBlvl: 1 })

    const unbuffed = spawnBlessedHammer(w, 25)
    expect([unbuffed.minBase, unbuffed.maxBase]).toEqual([112_716, 114_457])

    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 390)
    const buffed = spawnBlessedHammer(w, 25)
    expect([buffed.minBase, buffed.maxBase]).toEqual([332_512, 337_648])

    // Oracle observed magic hit against crownest1 (hcIdx=206, ResMa=0) at F266: 336_512.
    expect(336_512).toBeGreaterThanOrEqual(buffed.minBase)
    expect(336_512).toBeLessThanOrEqual(buffed.maxBase)
  })

  it('reproduces Hell g3 F267: slvl=27, syn=112%, Conc ED=420 uses Param1=4 (not Skills.bin[27].Param1=3)', () => {
    const w = createHammerWorld({ difficulty: 2, vigorBlvl: 3, blessedAimBlvl: 5 })

    const unbuffed = spawnBlessedHammer(w, 27)
    expect([unbuffed.minBase, unbuffed.maxBase]).toEqual([154_675, 156_846])

    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 420)
    const buffed = spawnBlessedHammer(w, 27)
    expect([buffed.minBase, buffed.maxBase]).toEqual([479_492, 486_222])
    expect([buffed.minBase, buffed.maxBase]).not.toEqual([397_514, 403_094])

    // Oracle observed magic hit against crownest1 (hcIdx=206, ResMa=0) at F267: 486_057.
    expect(486_057).toBeGreaterThanOrEqual(buffed.minBase)
    expect(486_057).toBeLessThanOrEqual(buffed.maxBase)
  })

  it.each([
    { label: 'slvl=28 (Dopplezon Param1=250)', slvl: 28, baseMin: 76_288, baseMax: 77_312, scaledMin: 236_492, scaledMax: 239_667 },
    { label: 'slvl=19 (Impale Param1=300)', slvl: 19, baseMin: 47_104, baseMax: 48_128, scaledMin: 146_022, scaledMax: 149_196 },
  ])('guards against extreme mis-index at $label with Conc ED=420 (factor=310)', ({ slvl, baseMin, baseMax, scaledMin, scaledMax }) => {
    const w = createHammerWorld({ difficulty: 2 })

    const unbuffed = spawnBlessedHammer(w, slvl)
    expect([unbuffed.minBase, unbuffed.maxBase]).toEqual([baseMin, baseMax])

    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 420)
    const buffed = spawnBlessedHammer(w, slvl)
    expect([buffed.minBase, buffed.maxBase]).toEqual([scaledMin, scaledMax])
  })

  it('reproduces NM a5-missing F847: slvl=25, syn=448%, Conc ED=390 + undead hcIdx=440 (+50% > 0x100000 branch)', () => {
    const w = createHammerWorld({ difficulty: 1, vigorBlvl: 12, blessedAimBlvl: 20 })

    const unbuffed = spawnBlessedHammer(w, 25)
    expect([unbuffed.minBase, unbuffed.maxBase]).toEqual([363_345, 368_957])

    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 390)
    const buffed = spawnBlessedHammer(w, 25)
    expect([buffed.minBase, buffed.maxBase]).toEqual([1_071_867, 1_088_423])

    const pUndead = spawnMonsterTarget(w, MON_REANIMATEDHORDE5, 3)
    const pNeutral = spawnMonsterTarget(w, MON_CROWNEST1, 6)
    expect(MONSTERS_IsDemonOrUndead113c(w.m, pUndead)).not.toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(w.m, pUndead)).toBe(0)
    expect(MONSTERS_IsDemonOrUndead113c(w.m, pNeutral)).toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(w.m, pNeutral)).toBe(0)

    const rolledUndead = evalHammerHitMagicDamage(w, buffed.pMissile, pUndead)
    expect(rolledUndead).toBeGreaterThanOrEqual(1_607_767)
    expect(rolledUndead).toBeLessThanOrEqual(1_632_623)

    // Pin deterministic endpoints on the spawned missile to verify mulDiv113c > 0x100000 rounding.
    STATLIST_SetUnitStat113c(w.m, buffed.pMissile, STAT_MAGICMINDAM, 1_071_867, 0)
    STATLIST_SetUnitStat113c(w.m, buffed.pMissile, STAT_MAGICMAXDAM, 1_071_867, 0)
    expect(evalHammerHitMagicDamage(w, buffed.pMissile, pUndead)).toBe(1_607_767)
    expect(evalHammerHitMagicDamage(w, buffed.pMissile, pNeutral)).toBe(1_071_867)

    STATLIST_SetUnitStat113c(w.m, buffed.pMissile, STAT_MAGICMINDAM, 1_088_423, 0)
    STATLIST_SetUnitStat113c(w.m, buffed.pMissile, STAT_MAGICMAXDAM, 1_088_423, 0)
    expect(evalHammerHitMagicDamage(w, buffed.pMissile, pUndead)).toBe(1_632_623)
  })

  it('truncates odd, zero, and negative Concentration ED toward zero in 0x6FD9FE80 (Param1=4)', () => {
    const w = createHammerWorld()
    const cases: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [1, 0],
      [2, 1],
      [3, 1],
      [-1, 0],
      [-2, -1],
      [-3, -1],
      [60, 30],
      [75, 37],
      [375, 187],
      [390, 195],
      [405, 202],
      [420, 210],
    ]
    for (const [ed, expectedBonus] of cases) {
      setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, ed)
      expect(
        SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, SKILL_BLESSED_HAMMER),
        `ED=${ed}`,
      ).toBe(expectedBonus)
    }
  })

  it('applies odd/negative ED truncation toward zero at spawn time and skips scaling when bonus === 0 (ED=1)', () => {
    const w = createHammerWorld()
    pinBlessedHammerBaseDamage(w.m, 1000, 1000)

    // slvl=25 guarantees Skills.bin[25].Param1=0 if skillLevel is mistakenly passed.
    const spawnCases: ReadonlyArray<readonly [number, number, boolean]> = [
      [0, 1000, false],
      [1, 1000, false],
      [-1, 1000, false],
      [2, 1010, true],
      [3, 1010, true],
      [-2, 990, true],
      [-3, 990, true],
      [75, 1370, true],
    ]
    for (const [ed, expectedDmg, expectScaleBlock] of spawnCases) {
      setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, ed)
      const trace = { out: new Set<string>() }
      const spawned = spawnBlessedHammer(w, 25, trace)
      expect([spawned.minBase, spawned.maxBase], `ED=${ed}`).toEqual([expectedDmg, expectedDmg])
      expect(trace.out.has('D2Game:0x6FCB94C0'), `ED=${ed}`).toBe(true)
      expect(trace.out.has('D2Common:0x6FD9FE80'), `ED=${ed}`).toBe(true)
      // With synergy disabled (EDmgSymPerCalc=none), 0x6FCB95B9 skips 0x6FC214D0 (mulDiv113c) when bonus=0.
      expect(trace.out.has('D2Game:0x6FC214D0'), `ED=${ed} mulDiv`).toBe(expectScaleBlock)
    }
  })

  it('uses mulDiv113c > 0x100000 branch on 0x34/0x35 (1_048_613 * 295 / 100 -> 3_093_370, not 3_093_408)', () => {
    const w = createHammerWorld()
    pinBlessedHammerBaseDamage(w.m, 1_048_613, 1_048_613)
    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 390)

    const spawned = spawnBlessedHammer(w, 25)
    expect([spawned.minBase, spawned.maxBase]).toEqual([3_093_370, 3_093_370])
  })

  it('ignores missing Concentration, off-weapon ED, Might (33), Fanaticism (49), and caster === 0', () => {
    const w = createHammerWorld({ difficulty: 1, vigorBlvl: 4, blessedAimBlvl: 1 })

    // Off-weapon base damagepercent + Might + Fanaticism without state 42.
    STATLIST_SetUnitStat113c(w.m, w.pCaster, STAT_DAMAGEPERCENT, 300, 0)
    setStateDamagePercent(w.m, w.pCaster, STATE_MIGHT, 200)
    setStateDamagePercent(w.m, w.pCaster, STATE_FANATICISM, 250)
    expect(STATES_CheckState113c(w.m, w.pCaster, STATE_CONCENTRATION)).toBe(0)

    const spawned = spawnBlessedHammer(w, 25)
    expect([spawned.minBase, spawned.maxBase]).toEqual([112_716, 114_457])

    // Null caster returns 0 in D2Common.#10037 (0x6FD9FE86); D2Game:0x6FCB94C0 reaches
    // 0x6FCBFA30 -> SUNIT_ValidatePathTargetUnit (0x6FD007A0), which asserts pUnit == NULL.
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, 0, SKILL_BLESSED_HAMMER)).toBe(0)
    expect(() =>
      SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c(
        w.m,
        w.pGame,
        0,
        SKILL_BLESSED_HAMMER,
        25,
      ),
    ).toThrow('pUnit == NULL')
  })

  it('enforces pUnit, dwUnitType, pStatListEx, state-mask/sublist, and nSkillId/Param1 boundaries on 0x6FD9FE80', () => {
    const w = createHammerWorld()
    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 390)

    // Valid dwUnitType in {0, 1, 3}; invalid outside {0, 1, 3}.
    const pProbe = w.m.alloc(0x100) >>> 0
    STATLIST_CreateEx113c(w.m, pProbe, 0, w.pGame)
    setStateDamagePercent(w.m, pProbe, STATE_CONCENTRATION, 390)
    for (const unitType of [0, 1, 3]) {
      w.m.setU32(pProbe, unitType >>> 0)
      expect(
        SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, pProbe, SKILL_BLESSED_HAMMER),
        `unitType=${unitType}`,
      ).toBe(195)
    }
    for (const unitType of [2, 4, 5, -1]) {
      w.m.setU32(pProbe, unitType >>> 0)
      expect(
        SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, pProbe, SKILL_BLESSED_HAMMER),
        `unitType=${unitType}`,
      ).toBe(0)
    }

    // Null pStatListEx and non-extended pStatListEx (dwFlags without 0x80000000) -> 0.
    w.m.setU32(pProbe, UNIT_PLAYER)
    const savedEx = w.m.get(pProbe, D2UnitStrc.pStatListEx) >>> 0
    w.m.set(pProbe, D2UnitStrc.pStatListEx, 0)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, pProbe, SKILL_BLESSED_HAMMER)).toBe(0)

    w.m.set(pProbe, D2UnitStrc.pStatListEx, savedEx)
    const savedFlags = w.m.get(savedEx, D2StatListStrc.dwFlags) >>> 0
    w.m.set(savedEx, D2StatListStrc.dwFlags, (savedFlags & ~STATLIST_FLAG_EXTENDED) >>> 0)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, pProbe, SKILL_BLESSED_HAMMER)).toBe(0)
    w.m.set(savedEx, D2StatListStrc.dwFlags, savedFlags)

    // State bit set without sublist -> 0; sublist present without state bit -> 0.
    const pSub = STATLIST_GetStatListFromUnitAndState113c(w.m, pProbe, STATE_CONCENTRATION) >>> 0
    expect(pSub).toBeGreaterThan(0)
    STATLIST_RemoveSubList113c(w.m, pSub)
    expect(STATES_CheckState113c(w.m, pProbe, STATE_CONCENTRATION)).not.toBe(0)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, pProbe, SKILL_BLESSED_HAMMER)).toBe(0)

    setStateDamagePercent(w.m, pProbe, STATE_CONCENTRATION, 390)
    STATES_ToggleState113c(w.m, pProbe, STATE_CONCENTRATION, false)
    expect(STATLIST_GetStatListFromUnitAndState113c(w.m, pProbe, STATE_CONCENTRATION)).not.toBe(0)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, pProbe, SKILL_BLESSED_HAMMER)).toBe(0)

    // nSkillId boundaries: out-of-range (-1, 357) and Param1 === 0 (nSkillId = 25).
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, -1)).toBe(0)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, SKILLS_TXT_COUNT)).toBe(0)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, 25)).toBe(0)
    expect(SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c(w.m, w.pGame, w.pCaster, -1, 1)).toBe(0)
    expect(
      SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c(
        w.m,
        w.pGame,
        w.pCaster,
        SKILLS_TXT_COUNT,
        1,
      ),
    ).toBe(0)

    // nSkillId = 0 with default Param1 = 0 -> 0; mutated non-zero on this isolated copy -> scales.
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, 0)).toBe(0)
    const pSk0 = getSkillRecordPtr(w.m, 0)
    w.m.setU32((pSk0 + SKILLS_PARAM1_OFF) >>> 0, 4)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, 0)).toBe(195)
    w.m.setU32((pSk0 + SKILLS_PARAM1_OFF) >>> 0, 3)
    expect(SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, 0)).toBe(146)
  })

  it('scales Blessed Hammer from party-shared Concentration (113) applied via state 42 from an allied unit', () => {
    const w = createHammerWorld({ difficulty: 1, vigorBlvl: 4, blessedAimBlvl: 1 })
    const casterId = w.m.get(w.pCaster, D2UnitStrc.dwUnitId) >>> 0

    // Spawn an allied mercenary (act 2 guard hcIdx=338) owned by the casting Paladin via pAiGeneral.
    const pAlly = spawnMonsterTarget(w, 338, 2)
    expect(pAlly).not.toBe(w.pCaster)
    const pMonData = w.m.get(pAlly, D2UnitStrc.pUnitData) >>> 0
    const pAiGen = w.m.alloc(0x40) >>> 0
    w.m.setU32((pAiGen + 0x28) >>> 0, w.pGame)
    w.m.setU32((pAiGen + 0x2c) >>> 0, casterId)
    w.m.setU32((pAiGen + 0x30) >>> 0, UNIT_PLAYER)
    w.m.setU32((pMonData + 0x28) >>> 0, pAiGen)

    expect(AURA_CheckUnitMatchesFilterFlags113c(w.m, CONC_AURA_FILTER, pAlly, w.pCaster)).toBe(1)

    // Pulse Concentration (113) slvl=23 (ln34 = 60 + 22 * 15 = 390 ED) from the allied unit.
    expect(SrvDoFunc_065_AuraRadialStatBuff113c(w.m, w.pGame, pAlly, SKILL_CONCENTRATION, 23)).toBe(1)
    expect(STATES_CheckState113c(w.m, w.pCaster, STATE_CONCENTRATION)).not.toBe(0)
    const pCasterConcList =
      STATLIST_GetStatListFromUnitAndState113c(w.m, w.pCaster, STATE_CONCENTRATION) >>> 0
    expect(pCasterConcList).toBeGreaterThan(0)
    expect(STATLIST_GetStatValue113c(w.m, pCasterConcList, STAT_DAMAGEPERCENT, 0) | 0).toBe(390)
    expect(
      SKILLS_ScaleValueByMasteryAndSkillParam1113c(w.m, w.pCaster, SKILL_BLESSED_HAMMER),
    ).toBe(195)

    const spawned = spawnBlessedHammer(w, 25)
    expect([spawned.minBase, spawned.maxBase]).toEqual([332_512, 337_648])
  })

  it('snapshots Concentration at spawn time on pMissile stats 0x34/0x35 regardless of subsequent aura toggles', () => {
    const w = createHammerWorld({ difficulty: 1, vigorBlvl: 4, blessedAimBlvl: 1 })
    const pNeutral = spawnMonsterTarget(w, MON_CROWNEST1, 4)

    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 390)
    const hammerA = spawnBlessedHammer(w, 25)
    expect([hammerA.minBase, hammerA.maxBase]).toEqual([332_512, 337_648])

    // Toggle Concentration off mid-flight: hammerA keeps scaled stats, hammerB spawns unscaled.
    clearStateSubList(w.m, w.pCaster, STATE_CONCENTRATION)
    expect(STATLIST_GetUnitStat113c(w.m, hammerA.pMissile, STAT_MAGICMINDAM, 0)).toBe(332_512)
    expect(STATLIST_GetUnitStat113c(w.m, hammerA.pMissile, STAT_MAGICMAXDAM, 0)).toBe(337_648)

    const hammerB = spawnBlessedHammer(w, 25)
    expect([hammerB.minBase, hammerB.maxBase]).toEqual([112_716, 114_457])

    // Re-enable Concentration at a higher level: neither in-flight missile changes.
    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 420)
    expect(STATLIST_GetUnitBaseStat113c(w.m, hammerA.pMissile, STAT_MAGICMINDAM, 0)).toBe(332_512)
    expect(STATLIST_GetUnitBaseStat113c(w.m, hammerA.pMissile, STAT_MAGICMAXDAM, 0)).toBe(337_648)
    expect(STATLIST_GetUnitBaseStat113c(w.m, hammerB.pMissile, STAT_MAGICMINDAM, 0)).toBe(112_716)
    expect(STATLIST_GetUnitBaseStat113c(w.m, hammerB.pMissile, STAT_MAGICMAXDAM, 0)).toBe(114_457)

    const hitA = evalHammerHitMagicDamage(w, hammerA.pMissile, pNeutral)
    const hitB = evalHammerHitMagicDamage(w, hammerB.pMissile, pNeutral)
    expect(hitA).toBeGreaterThanOrEqual(332_512)
    expect(hitA).toBeLessThanOrEqual(337_648)
    expect(hitB).toBeGreaterThanOrEqual(112_716)
    expect(hitB).toBeLessThanOrEqual(114_457)
  })

  it('orders Concentration truncation before +50% undead/demon bonus (min === max === 112_717 -> 498_772, not 498_771)', () => {
    const w = createHammerWorld()
    pinBlessedHammerBaseDamage(w.m, 112_717, 112_717)
    setStateDamagePercent(w.m, w.pCaster, STATE_CONCENTRATION, 390)

    const spawned = spawnBlessedHammer(w, 25)
    expect([spawned.minBase, spawned.maxBase]).toEqual([332_515, 332_515])

    const pUndead = spawnMonsterTarget(w, MON_REANIMATEDHORDE5, 3)
    const pDemon = spawnMonsterTarget(w, MON_FALLEN1, 5)
    const pNeutral = spawnMonsterTarget(w, MON_CROWNEST1, 7)

    expect(MONSTERS_IsDemonOrUndead113c(w.m, pUndead)).not.toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(w.m, pUndead)).toBe(0)
    expect(MONSTERS_IsDemonOrUndead113c(w.m, pDemon)).toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(w.m, pDemon)).not.toBe(0)
    expect(MONSTERS_IsDemonOrUndead113c(w.m, pNeutral)).toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(w.m, pNeutral)).toBe(0)

    // 332_515 + trunc(332_515 * 50 / 100) = 332_515 + 166_257 = 498_772 (undead/demon-first yields 498_771).
    expect(evalHammerHitMagicDamage(w, spawned.pMissile, pUndead)).toBe(498_772)
    expect(evalHammerHitMagicDamage(w, spawned.pMissile, pDemon)).toBe(498_772)
    expect(evalHammerHitMagicDamage(w, spawned.pMissile, pNeutral)).toBe(332_515)
  })
})
