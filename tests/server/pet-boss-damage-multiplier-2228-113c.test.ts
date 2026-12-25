/**
 * `#2228` regression tests for 1.13c PvP / pet / hireling / boss damage multiplier parity
 * (`D2Game:0x6FCFAC10`, `SUNITDMG_GetPvpOrPetDamageMultiplier`), called exclusively from
 * `D2Game:0x6FCFC0B0` (`SUNITDMG_ApplyResistancesAndAbsorb`) after `D2Game:0x6FCFE0C0`
 * (`SUNITDMG_ApplyDamage`) runs hostility, room/town, killable, and alive guards.
 *
 * Ground truth (official Diablo II: LoD v1.13c `D2Game.dll`, `D2Common.dll`, `monstats.bin`,
 * `difficultylevels.bin`):
 * - `4x` vs non-hireling `dwFlags & 0x80000000` pets and `2x` vs `dwFlags & 0x80000000` hirelings
 *   require `MonStats.primeevil` (`+0x0C` bit 7 = `0x80`, `D2Common.#10278` `0x6FD6A720`), NOT
 *   `MonStats.boss` (`+0x0C` bit 6 = `0x40`, `D2Common.#10064` `0x6FD6A550`).
 * - Hirelings (`D2Common.#11104` `0x6FD6A2D0`: `271, 338, 359, 560, 561`) deal `25%` to hirelings
 *   and `DifficultyLevels[diff]+0x38` (`50% / 35% / 25%`) to all `boss=1` monsters.
 * - Players take `17%` from players, hirelings, and `dwFlags & 0x80000000` units.
 * - Scaling applies only to the 9 `scalePvP=1` rows of `D2Game:0x6FD22AB0` with `cur > 0`, using
 *   divide-first `/ 100` for `cur > 0x100000`, leaving burn and duration fields untouched.
 */

import { describe, expect, it } from 'vitest'

import { hasLoadedU32_113c } from '../../src/server/common/fog-linker-113c.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import {
  UNIT_MONSTER,
  UNIT_PLAYER,
  UNITS_Create113c,
  UNITS_GetRoom113c,
  UNITS_InitPath113c,
} from '../../src/server/common/unit.ts'
import { SUNIT_AreUnitsHostileOrUnaligned113c } from '../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import {
  registerFrameDmgObserver113c,
  type FrameDmgEvent113c,
} from '../../src/server/game/frame-observers-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../src/server/game/game-strc.ts'
import {
  MISSILE_ApplyDamageStrcToTarget113c,
  MISSILES_GetTxtRecordFast113c,
  type K2GapMeleeDotHooks113c,
} from '../../src/server/game/k2-gap-melee-dot-113c.ts'
import { isSgptDataTablesLoaded113c } from '../../src/server/game/k2-real-itemdrop-113c.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
  SUNITDMG_GetEffectiveResistance113c,
  SUNITDMG_GetPvpOrPetDamageMultiplier113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SUNIT_SetMonsterAlignmentState113c } from '../../src/server/game/regpop-spawn-113c.ts'
import {
  ensureD2CommonPathGlobals113c,
  getMonStatsTxtPtrPure113c,
} from '../../src/server/game/tables-bootstrap-113c.ts'
import {
  D2AiGeneralStrc_SIZE,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2GameStrc_SIZE,
  D2MonLvlTxt_SIZE,
  D2MonStatsTxt_SIZE,
  D2MonsterDataStrc,
  D2MonsterDataStrc_SIZE,
  D2PlayerDataStrc_SIZE,
  D2UnitStrc,
  D2UnitStrc_SIZE,
} from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

const D2COMMON_GDW_BITMASKS_IAT_VA = 0x6fdd90b0
const D2COMMON_SGPT_DATATABLES_VA = 0x6fde9e1c
const D2COMMON_DIFFICULTY_TXT_PTR_VA = 0x6fdf0b54
const D2COMMON_DIFFICULTY_TXT_COUNT_VA = 0x6fdf0b58

const UNIT_MISSILE = 3
const UNITFLAG_IS_PET = 0x80000000
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_DAMAGEREDUCE = 34
const STAT_MAGICDAMAGEREDUCE = 35
const STAT_DAMAGERESIST = 36
const STAT_MAGICRESIST = 37
const STAT_FIRERESIST = 39
const STAT_LIGHTRESIST = 41
const STAT_COLDRESIST = 43
const STAT_POISONRESIST = 45
const STAT_POISONLENGTHREDUCE = 110

const CLEARABLE_DEFENSE_STATS: readonly number[] = [
  STAT_DAMAGEREDUCE,
  STAT_MAGICDAMAGEREDUCE,
  STAT_DAMAGERESIST,
  STAT_MAGICRESIST,
  STAT_FIRERESIST,
  STAT_LIGHTRESIST,
  STAT_COLDRESIST,
  STAT_POISONRESIST,
  STAT_POISONLENGTHREDUCE,
  142, 143, 144, 145, 146, 147, 148, 149, // absorb pct/flat
]

/** All 13 `monstats.bin` rows with `boss=1` (`0x40`) and `primeevil=0` (`0x80` clear). */
const BOSS_ONLY_IDS: readonly number[] = [
  229, // radament
  250, // summoner
  256, // izual
  267, // bloodraven
  365, // griswold
  526, // nihlathakboss
  546, 547, 548, 549, 550, // putriddefiler1..5
  559, // baalcrabstairs
  706, // uberizual
]

/** All 12 `monstats.bin` rows with `boss=1` and `primeevil=1` (`0xC0` set). */
const PRIMEEVIL_IDS: readonly number[] = [
  156, // andariel
  211, // duriel
  242, // mephisto
  243, // diablo
  333, // diabloclone
  544, // baalcrab
  570, // baalclone
  704, // ubermephisto
  705, // uberdiablo
  707, // uberandariel
  708, // uberduriel
  709, // uberbaal
]

/** Representative non-hireling pets/summons (`D2Common.#11104 === 0`). */
const PET_IDS: readonly number[] = [
  289, 290, 291, 292, // clay/blood/iron/fire golem
  356, 357, // decoy, valkyrie
  363, 364, // skeleton, skeletal mage
  417, 418, // shadow warrior, shadow master
  420, 421, // spirit wolf, dire wolf
  424, // oak sage
  428, // grizzly
]

/** All 5 hireling `classId`s (`D2Common.#11104 !== 0`). */
const HIRELING_IDS: readonly number[] = [
  271, // roguehire
  338, // act2hire
  359, // act3hire
  560, // act5hire1
  561, // act5hire2
]

/** The 9 `scalePvP=1` fields of `D2Game:0x6FD22AB0`. */
const SCALED_OFFSETS: readonly number[] = [
  0x08, // dwPhysDamage
  0x10, // dwFireDamage
  0x1c, // dwLtngDamage
  0x20, // dwMagDamage
  0x24, // dwColdDamage
  0x28, // dwPoisDamage
  0x38, // dwLifeLeech
  0x3c, // dwManaLeech
  0x40, // dwStamLeech
]

/** The 5 damage/duration fields never scaled by `0x6FCFAC10`. */
const UNSCALED_OFFSETS: readonly number[] = [
  0x14, // dwBurnDamage
  0x18, // dwBurnLen
  0x2c, // dwPoisLen
  0x30, // dwColdLen
  0x34, // dwFrzLen
]

interface SampledChannels {
  readonly phys: number
  readonly fire: number
  readonly burn: number
  readonly burnLen: number
  readonly ltng: number
  readonly mag: number
  readonly cold: number
  readonly pois: number
  readonly poisLen: number
  readonly coldLen: number
  readonly frzLen: number
  readonly lifeLeech: number
  readonly manaLeech: number
  readonly stamLeech: number
}

const ALL_CHANNEL_SAMPLE: SampledChannels = {
  phys: 1003,
  fire: 1207,
  burn: 311,
  burnLen: 75,
  ltng: 1409,
  mag: 1601,
  cold: 1811,
  pois: 2003,
  poisLen: 125,
  coldLen: 100,
  frzLen: 50,
  lifeLeech: 509,
  manaLeech: 613,
  stamLeech: 719,
}

/** High-value sample with `> 0x100000` (not divisible by 100) to verify divide-first scaling. */
const DIVIDE_FIRST_SAMPLE: SampledChannels = {
  phys: 0x100063, // 1,048,675 -> trunc(1048675/100)*400 = 4,194,400 (vs 4,194,700 multiply-first)
  fire: 0x100063,
  burn: 0x100063,
  burnLen: 90,
  ltng: 1234,
  mag: 2345,
  cold: 3456,
  pois: 4567,
  poisLen: 80,
  coldLen: 60,
  frzLen: 40,
  lifeLeech: 0x100063,
  manaLeech: 801,
  stamLeech: 907,
}

const LARGE_RESOURCE_POOL = 0x02000000 // 33,554,432 (> 4 * 0x100063)
const NO_BLOCK_HOOKS: K2GapMeleeDotHooks113c = { rollBlock: () => 0 }

function readU32OrZero(m: Memory113c, addr: number): number {
  return hasLoadedU32_113c(m, addr) ? m.u32(addr >>> 0) >>> 0 : 0
}

function isHydratedMultiplierBranch(m: Memory113c): boolean {
  return isSgptDataTablesLoaded113c(m) && readU32OrZero(m, D2COMMON_GDW_BITMASKS_IAT_VA) !== 0
}

/**
 * Sets `(lo=0, hi=99)` so `stepSeed64Inline` in `MONSTER_ApplyCritDamage113c` yields `99`
 * (`99 % 100 = 99`), suppressing random monster crits without mutating `monstats.bin`.
 */
function setNoCritSeed(m: Memory113c, pUnit: number): void {
  m.setU32((pUnit + 0x20) >>> 0, 0)
  m.setU32((pUnit + 0x24) >>> 0, 99)
}

function findNeutralMissileId(m: Memory113c): number {
  const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA) >>> 0
  const count = sgpt !== 0 ? (m.u32((sgpt + 0xb6c) >>> 0) | 0) : 0
  for (let id = 0; id < count; id++) {
    const rec = MISSILES_GetTxtRecordFast113c(m, id) >>> 0
    if (rec !== 0 && (m.u8((rec + 0x04) >>> 0) & 0xc0) === 0 && m.u8((rec + 0xae) >>> 0) === 0) {
      return id
    }
  }
  const sample0 = count > 0 ? MISSILES_GetTxtRecordFast113c(m, 0) >>> 0 : 0
  throw new Error(
    `Could not find a 1.13c missile record with (flags04 & 0xc0)===0 and kbChance===0 (count=${count}, rec0=0x${sample0.toString(16)})`,
  )
}

function scaleDivRatio100(val: number, mult100: number): number {
  const a = val | 0
  if (a <= 0) return a
  if (a > 0x100000) {
    return Math.imul(Math.trunc(a / 100) | 0, mult100 | 0) | 0
  }
  return Math.trunc(Math.imul(a, mult100 | 0) / 100) | 0
}

function writeDamageSample(m: Memory113c, pDmg: number, sample: SampledChannels): void {
  m.fill(pDmg >>> 0, D2DamageStrc_SIZE, 0)
  m.set(pDmg, D2DamageStrc.wResultFlags, 1)
  m.set(pDmg, D2DamageStrc.dwPhysDamage, sample.phys >>> 0)
  m.set(pDmg, D2DamageStrc.dwFireDamage, sample.fire >>> 0)
  m.set(pDmg, D2DamageStrc.dwBurnDamage, sample.burn >>> 0)
  m.set(pDmg, D2DamageStrc.dwBurnLen, sample.burnLen >>> 0)
  m.set(pDmg, D2DamageStrc.dwLtngDamage, sample.ltng >>> 0)
  m.set(pDmg, D2DamageStrc.dwMagDamage, sample.mag >>> 0)
  m.set(pDmg, D2DamageStrc.dwColdDamage, sample.cold >>> 0)
  m.set(pDmg, D2DamageStrc.dwPoisDamage, sample.pois >>> 0)
  m.set(pDmg, D2DamageStrc.dwPoisLen, sample.poisLen >>> 0)
  m.set(pDmg, D2DamageStrc.dwColdLen, sample.coldLen >>> 0)
  m.set(pDmg, D2DamageStrc.dwFrzLen, sample.frzLen >>> 0)
  m.set(pDmg, D2DamageStrc.dwLifeLeech, sample.lifeLeech >>> 0)
  m.set(pDmg, D2DamageStrc.dwManaLeech, sample.manaLeech >>> 0)
  m.set(pDmg, D2DamageStrc.dwStamLeech, sample.stamLeech >>> 0)
}

function readRawDwords(m: Memory113c, pDmg: number): number[] {
  const out: number[] = []
  for (let i = 0; i < 18; i++) {
    out.push(m.u32((pDmg + i * 4) >>> 0) >>> 0)
  }
  return out
}

function resetUnitDefensesAndPools(
  m: Memory113c,
  pUnit: number,
  overrides: Readonly<Record<number, number>> = {},
): void {
  m.set(pUnit, D2UnitStrc.dwAnimMode, 1)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_MAXHP, LARGE_RESOURCE_POOL, 0)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_HITPOINTS, LARGE_RESOURCE_POOL, 0)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_MAXMANA, LARGE_RESOURCE_POOL, 0)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_MANA, LARGE_RESOURCE_POOL, 0)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_MAXSTAMINA, LARGE_RESOURCE_POOL, 0)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_STAMINA, LARGE_RESOURCE_POOL, 0)
  for (const statId of CLEARABLE_DEFENSE_STATS) {
    STATLIST_SetUnitStat113c(m, pUnit, statId, 0, 0)
    const remaining = STATLIST_GetUnitStat113c(m, pUnit, statId, 0) | 0
    if (remaining !== 0) {
      STATLIST_SetUnitStat113c(m, pUnit, statId, (-remaining) | 0, 0)
    }
  }
  for (const [key, val] of Object.entries(overrides)) {
    const statId = Number(key)
    const cur = STATLIST_GetUnitStat113c(m, pUnit, statId, 0) | 0
    STATLIST_SetUnitStat113c(m, pUnit, statId, (val - cur) | 0, 0)
  }
}

interface HydratedHarness {
  readonly bridge: D2gsKernelBridge113c
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly pDmg: number
  readonly pDmgRef: number
  readonly pMissile: number
  readonly missileId: number
  readonly spawnMonster: (
    classId: number,
    opts?: { align?: 0 | 1 | 2; petFlag?: boolean; x?: number; y?: number },
  ) => number
  readonly spawnPlayer: (unitId: number, pRoom: number) => number
  readonly setMissileOwner: (pOwner: number) => void
}

function createHydratedHarness(
  difficulty: 0 | 1 | 2,
  areaId = 17, // L17 Burial Grounds
): HydratedHarness {
  const bridge = new D2gsKernelBridge113c({
    areaId,
    difficulty,
    spawnX: 5560,
    spawnY: 5920,
  })
  const m = bridge.m
  const pGame = bridge.pGame
  expect(isHydratedMultiplierBranch(m)).toBe(true)
  expect(m.u8((pGame + 0x6d) >>> 0)).toBe(difficulty)

  const missileId = findNeutralMissileId(m)
  const pDmg = m.alloc(D2DamageStrc_SIZE) >>> 0
  const pDmgRef = m.alloc(D2DamageStrc_SIZE) >>> 0
  const pMissile = m.alloc(D2UnitStrc_SIZE) >>> 0
  m.setU32(pMissile, UNIT_MISSILE)
  m.setU32((pMissile + 0x04) >>> 0, missileId >>> 0)
  m.setU32((pMissile + 0x80) >>> 0, pGame >>> 0)
  m.setU32((pMissile + 0xc8) >>> 0, (1 << 10) >>> 0)

  let spawnIdx = 0
  const spawnMonster: HydratedHarness['spawnMonster'] = (classId, opts = {}) => {
    const { align = 0, petFlag = false } = opts
    const x = opts.x ?? 5560 + (spawnIdx % 16)
    const y = opts.y ?? 5920 + Math.floor(spawnIdx / 16)
    spawnIdx++
    const { pMonster } = bridge.createKernelMonsterInRoom({ classId, x, y, animMode: 1 })
    // Set alignment before setting UNITFLAG_IS_PET because 0x6FD00460 rejects align=0 when bit 31 is set.
    SUNIT_SetMonsterAlignmentState113c(m, pMonster, align, 0)
    const curFlags = m.get(pMonster, D2UnitStrc.dwFlags) >>> 0
    m.set(
      pMonster,
      D2UnitStrc.dwFlags,
      petFlag ? (curFlags | UNITFLAG_IS_PET) >>> 0 : (curFlags & ~UNITFLAG_IS_PET) >>> 0,
    )
    setNoCritSeed(m, pMonster)
    return pMonster >>> 0
  }

  const spawnPlayer: HydratedHarness['spawnPlayer'] = (unitId, pRoom) => {
    const pPlr = UNITS_Create113c(m, UNIT_PLAYER, 2, unitId, pGame) >>> 0
    const pPlrData = m.alloc(D2PlayerDataStrc_SIZE) >>> 0
    m.set(pPlr, D2UnitStrc.pUnitData, pPlrData)
    m.set(pPlr, D2UnitStrc.dwAnimMode, 1)
    m.set(pPlr, D2UnitStrc.dwFlags, 0x0c)
    UNITS_InitPath113c(m, pPlr, 5562, 5922, pRoom)
    STATLIST_CreateEx113c(m, pPlr, 0, pGame)
    SUNIT_InsertServerUnit113c(m, pGame, pPlr)
    return pPlr
  }

  const setMissileOwner: HydratedHarness['setMissileOwner'] = (pOwner) => {
    m.setU32((pMissile + 0x94) >>> 0, m.u32(pOwner >>> 0) >>> 0)
    m.setU32((pMissile + 0x98) >>> 0, m.u32((pOwner + 0x0c) >>> 0) >>> 0)
  }

  return {
    bridge,
    m,
    pGame,
    pDmg,
    pDmgRef,
    pMissile,
    missileId,
    spawnMonster,
    spawnPlayer,
    setMissileOwner,
  }
}

function fireMissileAndCapture0x6FCFC0B0(
  h: HydratedHarness,
  pAtt: number,
  pDef: number,
  sample: SampledChannels,
  hooks: K2GapMeleeDotHooks113c = NO_BLOCK_HOOKS,
): FrameDmgEvent113c | null {
  setNoCritSeed(h.m, pAtt)
  h.setMissileOwner(pAtt)
  writeDamageSample(h.m, h.pDmg, sample)
  let captured: FrameDmgEvent113c | null = null
  registerFrameDmgObserver113c((ev) => {
    captured = ev
  })
  try {
    MISSILE_ApplyDamageStrcToTarget113c(h.m, h.pDmg, h.pGame, h.pMissile, pDef, hooks)
  } finally {
    registerFrameDmgObserver113c(null)
  }
  return captured
}

function computeDllAbiRef(
  h: HydratedHarness,
  pAtt: number,
  pDef: number,
  sample: SampledChannels,
): { readonly total: number; readonly raw: readonly number[] } {
  writeDamageSample(h.m, h.pDmgRef, sample)
  const total = SUNITDMG_ApplyResistancesAndAbsorb113c(
    h.m,
    h.pGame,
    pAtt,
    pDef,
    h.pDmgRef,
    true,
  )
  return { total: total | 0, raw: readRawDwords(h.m, h.pDmgRef) }
}

function makeMinimalUnit(
  m: SparseMemory113c,
  unitType: number,
  classId: number,
  opts: {
    dwFlags?: number | undefined
    pGame?: number | undefined
    playerAiOwnerId?: number | undefined
  } = {},
): number {
  const pUnit = m.alloc(D2UnitStrc_SIZE) >>> 0
  m.setU32(pUnit, unitType >>> 0)
  m.setU32((pUnit + 0x04) >>> 0, classId >>> 0)
  m.setU32((pUnit + 0x80) >>> 0, (opts.pGame ?? 0) >>> 0)
  m.setU32((pUnit + 0xc4) >>> 0, (opts.dwFlags ?? 0) >>> 0)
  if (unitType === UNIT_MONSTER && opts.playerAiOwnerId !== undefined) {
    const pMonData = m.alloc(D2MonsterDataStrc_SIZE) >>> 0
    const pAiGen = m.alloc(D2AiGeneralStrc_SIZE) >>> 0
    m.setU32((pAiGen + 0x0c) >>> 0, opts.playerAiOwnerId >>> 0)
    m.setU32((pAiGen + 0x10) >>> 0, UNIT_PLAYER)
    m.set(pMonData, D2MonsterDataStrc.pAiGeneral, pAiGen)
    m.set(pUnit, D2UnitStrc.pUnitData, pMonData)
  }
  return pUnit
}

function mapDifficultyLevelsTable(
  m: SparseMemory113c,
  hireableBossDamagePct: readonly [number, number, number],
): number {
  const pTbl = m.alloc(3 * D2MonLvlTxt_SIZE) >>> 0
  for (let d = 0; d < 3; d++) {
    m.setU32((pTbl + d * D2MonLvlTxt_SIZE + 0x38) >>> 0, hireableBossDamagePct[d]! >>> 0)
  }
  m.setU32(D2COMMON_DIFFICULTY_TXT_PTR_VA, pTbl)
  m.setU32(D2COMMON_DIFFICULTY_TXT_COUNT_VA, 3)
  return pTbl
}

function allocGameWithDifficulty(m: SparseMemory113c, diff: 0 | 1 | 2): number {
  const pGame = m.alloc(D2GameStrc_SIZE) >>> 0
  m.setU8((pGame + 0x6d) >>> 0, diff)
  return pGame
}

describe('[#2228] 1.13c PvP/pet/hireling/boss damage multiplier parity (D2Game:0x6FCFAC10)', () => {
  it('classifies all 734 hydrated monstats.bin rows into exact 12 primeevil and 13 boss-only IDs', () => {
    const h = createHydratedHarness(2)
    const sgpt = h.m.u32(D2COMMON_SGPT_DATATABLES_VA) >>> 0
    const pBase = h.m.u32((sgpt + 0xa78) >>> 0) >>> 0
    const count = h.m.u32((sgpt + 0xa80) >>> 0) | 0
    expect(count).toBeGreaterThanOrEqual(734)

    const bossOnly: number[] = []
    const primeEvil: number[] = []
    const primeOnly: number[] = []
    for (let id = 0; id < count; id++) {
      const bf = h.m.u8((pBase + id * D2MonStatsTxt_SIZE + 0x0c) >>> 0) & 0xc0
      if (bf === 0x40) bossOnly.push(id)
      else if (bf === 0xc0) primeEvil.push(id)
      else if (bf === 0x80) primeOnly.push(id)
    }

    expect(bossOnly).toEqual([...BOSS_ONLY_IDS])
    expect(primeEvil).toEqual([...PRIMEEVIL_IDS])
    expect(primeOnly).toEqual([])
  })

  it('reproduces Blood Raven (267) -> Clay Golem (289) Hell missile at 5,145 (not buggy 20,584)', () => {
    const h = createHydratedHarness(2)
    const pBloodRaven = h.spawnMonster(267, { align: 0 })
    const pClayGolem = h.spawnMonster(289, { align: 2, petFlag: true })
    expect(SUNIT_AreUnitsHostileOrUnaligned113c(h.m, pBloodRaven, pClayGolem, h.pGame)).toBe(1)

    resetUnitDefensesAndPools(h.m, pClayGolem, {
      [STAT_DAMAGERESIST]: 25,
      [STAT_FIRERESIST]: 57,
    })
    expect(SUNITDMG_GetEffectiveResistance113c(h.m, pClayGolem, STAT_DAMAGERESIST, 0)).toBe(25)
    expect(SUNITDMG_GetEffectiveResistance113c(h.m, pClayGolem, STAT_FIRERESIST, 0)).toBe(57)

    const sample: SampledChannels = {
      phys: 4003,
      fire: 4986,
      burn: 0,
      burnLen: 0,
      ltng: 0,
      mag: 0,
      cold: 0,
      pois: 0,
      poisLen: 0,
      coldLen: 0,
      frzLen: 0,
      lifeLeech: 0,
      manaLeech: 0,
      stamLeech: 0,
    }
    expect(
      SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pBloodRaven, pClayGolem, false, h.pGame),
    ).toBe(1000)

    const ref = computeDllAbiRef(h, pBloodRaven, pClayGolem, sample)
    expect(ref.total).toBe(5145)

    const obs = fireMissileAndCapture0x6FCFC0B0(h, pBloodRaven, pClayGolem, sample)
    expect(obs).not.toBeNull()
    expect(obs!.ret).toBe(5145)
    expect(obs!.raw).toEqual(ref.raw)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(5145)
  })

  it('keeps Andariel (156) -> Clay Golem (289) at 20,584 and Blood Raven (267) -> Act 2 Merc (338) matching dllAbi=true', () => {
    const h = createHydratedHarness(2)
    const pBloodRaven = h.spawnMonster(267, { align: 0 })
    const pAndariel = h.spawnMonster(156, { align: 0 })
    const pClayGolem = h.spawnMonster(289, { align: 2, petFlag: true })
    const pAct2Merc = h.spawnMonster(338, { align: 2, petFlag: true })

    resetUnitDefensesAndPools(h.m, pClayGolem, {
      [STAT_DAMAGERESIST]: 25,
      [STAT_FIRERESIST]: 57,
    })
    resetUnitDefensesAndPools(h.m, pAct2Merc)

    const sample: SampledChannels = {
      phys: 4003,
      fire: 4986,
      burn: 0,
      burnLen: 0,
      ltng: 0,
      mag: 0,
      cold: 0,
      pois: 0,
      poisLen: 0,
      coldLen: 0,
      frzLen: 0,
      lifeLeech: 0,
      manaLeech: 0,
      stamLeech: 0,
    }

    const andRef = computeDllAbiRef(h, pAndariel, pClayGolem, sample)
    expect(andRef.total).toBe(20584)
    const andObs = fireMissileAndCapture0x6FCFC0B0(h, pAndariel, pClayGolem, sample)
    expect(andObs?.raw).toEqual(andRef.raw)

    const mercRef = computeDllAbiRef(h, pBloodRaven, pAct2Merc, sample)
    expect(mercRef.total).toBe(13975)
    const mercObs = fireMissileAndCapture0x6FCFC0B0(h, pBloodRaven, pAct2Merc, sample)
    expect(mercObs?.raw).toEqual(mercRef.raw)
  })

  it('scales all 13 boss-only attackers at 1x against all 14 non-hireling bit-31 pets across all 9 scaled + 5 unscaled fields', () => {
    const h = createHydratedHarness(0)
    const attackers = BOSS_ONLY_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 0 }) }))
    const pets = PET_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 2, petFlag: true }) }))

    for (const att of attackers) {
      for (const pet of pets) {
        resetUnitDefensesAndPools(h.m, pet.ptr)
        const ref = computeDllAbiRef(h, att.ptr, pet.ptr, ALL_CHANNEL_SAMPLE)
        const obs = fireMissileAndCapture0x6FCFC0B0(h, att.ptr, pet.ptr, ALL_CHANNEL_SAMPLE)
        expect(obs, `att=${att.id} -> pet=${pet.id}`).not.toBeNull()
        expect(obs!.raw, `att=${att.id} -> pet=${pet.id}`).toEqual(ref.raw)
        expect(obs!.raw[0x08 / 4] | 0, `att=${att.id} -> pet=${pet.id} phys`).toBe(ALL_CHANNEL_SAMPLE.phys)
        expect(obs!.raw[0x10 / 4] | 0, `att=${att.id} -> pet=${pet.id} fire`).toBe(ALL_CHANNEL_SAMPLE.fire)
        expect(obs!.raw[0x14 / 4] | 0, `att=${att.id} -> pet=${pet.id} burn`).toBe(ALL_CHANNEL_SAMPLE.burn)
        expect(obs!.raw[0x30 / 4] | 0, `att=${att.id} -> pet=${pet.id} coldLen`).toBe(ALL_CHANNEL_SAMPLE.coldLen)
      }
    }
  })

  it('scales all 13 boss-only attackers at 1x against all 5 bit-31 hirelings', () => {
    const h = createHydratedHarness(0)
    const attackers = BOSS_ONLY_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 0 }) }))
    const mercs = HIRELING_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 2, petFlag: true }) }))

    for (const att of attackers) {
      for (const merc of mercs) {
        resetUnitDefensesAndPools(h.m, merc.ptr)
        const ref = computeDllAbiRef(h, att.ptr, merc.ptr, ALL_CHANNEL_SAMPLE)
        const obs = fireMissileAndCapture0x6FCFC0B0(h, att.ptr, merc.ptr, ALL_CHANNEL_SAMPLE)
        expect(obs, `att=${att.id} -> merc=${merc.id}`).not.toBeNull()
        expect(obs!.raw, `att=${att.id} -> merc=${merc.id}`).toEqual(ref.raw)
        expect(obs!.raw[0x08 / 4] | 0, `att=${att.id} -> merc=${merc.id} phys`).toBe(ALL_CHANNEL_SAMPLE.phys)
      }
    }
  })

  it('scales all 12 primeevil attackers at 4x vs all 14 pets and 2x vs all 5 hirelings (all 9 scaled + 5 unscaled fields and > 0x100000 divide-first)', () => {
    const h = createHydratedHarness(0)
    const attackers = PRIMEEVIL_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 0 }) }))
    const pets = PET_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 2, petFlag: true }) }))
    const mercs = HIRELING_IDS.map((id) => ({ id, ptr: h.spawnMonster(id, { align: 2, petFlag: true }) }))

    for (const att of attackers) {
      for (const pet of pets) {
        resetUnitDefensesAndPools(h.m, pet.ptr)
        const sample = pet.id === 289 ? DIVIDE_FIRST_SAMPLE : ALL_CHANNEL_SAMPLE
        const ref = computeDllAbiRef(h, att.ptr, pet.ptr, sample)
        const obs = fireMissileAndCapture0x6FCFC0B0(h, att.ptr, pet.ptr, sample)
        expect(obs, `att=${att.id} -> pet=${pet.id}`).not.toBeNull()
        expect(obs!.raw, `att=${att.id} -> pet=${pet.id}`).toEqual(ref.raw)
        expect(obs!.raw[0x08 / 4] | 0, `att=${att.id} -> pet=${pet.id} phys`).toBe(
          scaleDivRatio100(sample.phys, 400),
        )
        expect(obs!.raw[0x14 / 4] | 0, `att=${att.id} -> pet=${pet.id} burn`).toBe(sample.burn)
        expect(obs!.raw[0x18 / 4] | 0, `att=${att.id} -> pet=${pet.id} burnLen`).toBe(sample.burnLen)
      }
      for (const merc of mercs) {
        resetUnitDefensesAndPools(h.m, merc.ptr)
        const sample = merc.id === 338 ? DIVIDE_FIRST_SAMPLE : ALL_CHANNEL_SAMPLE
        const ref = computeDllAbiRef(h, att.ptr, merc.ptr, sample)
        const obs = fireMissileAndCapture0x6FCFC0B0(h, att.ptr, merc.ptr, sample)
        expect(obs, `att=${att.id} -> merc=${merc.id}`).not.toBeNull()
        expect(obs!.raw, `att=${att.id} -> merc=${merc.id}`).toEqual(ref.raw)
        expect(obs!.raw[0x08 / 4] | 0, `att=${att.id} -> merc=${merc.id} phys`).toBe(
          scaleDivRatio100(sample.phys, 200),
        )
        expect(obs!.raw[0x14 / 4] | 0, `att=${att.id} -> merc=${merc.id} burn`).toBe(sample.burn)
        expect(obs!.raw[0x18 / 4] | 0, `att=${att.id} -> merc=${merc.id} burnLen`).toBe(sample.burnLen)
      }
    }

    // Explicitly verify all 9 scalePvP=1 and 5 unscaled fields on Andariel (156) -> Clay Golem (289)
    // with > 0x100000 divide-first scaling (4,194,400 rather than 4,194,700 multiply-first).
    const pAnd = attackers.find((a) => a.id === 156)!.ptr
    const pGolem = pets.find((p) => p.id === 289)!.ptr
    resetUnitDefensesAndPools(h.m, pGolem)
    const obs = fireMissileAndCapture0x6FCFC0B0(h, pAnd, pGolem, DIVIDE_FIRST_SAMPLE)!
    const refInput = h.m.alloc(D2DamageStrc_SIZE) >>> 0
    writeDamageSample(h.m, refInput, DIVIDE_FIRST_SAMPLE)
    for (const off of SCALED_OFFSETS) {
      const expected = scaleDivRatio100(h.m.u32((refInput + off) >>> 0) | 0, 400)
      expect(obs.raw[off / 4] | 0, `scaled +0x${off.toString(16)}`).toBe(expected)
    }
    expect(obs.raw[0x08 / 4] | 0).toBe(4194400)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwPhysDamage) | 0).toBe(4194400)
    for (const off of UNSCALED_OFFSETS) {
      const expected = h.m.u32((refInput + off) >>> 0) | 0
      expect(obs.raw[off / 4] | 0, `unscaled +0x${off.toString(16)}`).toBe(expected)
    }
  })

  it.each([
    { diff: 0 as const, expectedPct: 50 },
    { diff: 1 as const, expectedPct: 35 },
    { diff: 2 as const, expectedPct: 25 },
  ])(
    'scales all 5 hirelings at $expectedPct% against both boss-only (267) and primeevil (156) on difficulty=$diff',
    ({ diff, expectedPct }) => {
      const h = createHydratedHarness(diff)
      const bosses = [h.spawnMonster(267, { align: 0 }), h.spawnMonster(156, { align: 0 })]
      for (const mercId of HIRELING_IDS) {
        const pMerc = h.spawnMonster(mercId, { align: 2, petFlag: true })
        for (const pBoss of bosses) {
          resetUnitDefensesAndPools(h.m, pBoss)
          const ref = computeDllAbiRef(h, pMerc, pBoss, ALL_CHANNEL_SAMPLE)
          const obs = fireMissileAndCapture0x6FCFC0B0(h, pMerc, pBoss, ALL_CHANNEL_SAMPLE)
          expect(obs).not.toBeNull()
          expect(obs!.raw).toEqual(ref.raw)
          expect(obs!.raw[0x08 / 4] | 0).toBe(scaleDivRatio100(ALL_CHANNEL_SAMPLE.phys, expectedPct))
        }
      }
    },
  )

  describe('early-exit non-mutation and hooks.applyDamage ABI', () => {
    const flatSample: SampledChannels = {
      phys: 1000,
      fire: 1000,
      burn: 100,
      burnLen: 25,
      ltng: 1000,
      mag: 1000,
      cold: 1000,
      pois: 1000,
      poisLen: 25,
      coldLen: 25,
      frzLen: 25,
      lifeLeech: 1000,
      manaLeech: 1000,
      stamLeech: 1000,
    }

    const assertAllScaledUnchanged = (m: Memory113c, pDmg: number, label: string) => {
      for (const off of SCALED_OFFSETS) {
        expect(m.u32((pDmg + off) >>> 0) | 0, `${label} +0x${off.toString(16)}`).toBe(1000)
      }
    }

    it('does not mutate pDamage on non-hostile pet missile hit', () => {
      const h = createHydratedHarness(2)
      for (const attId of [267, 156]) {
        const pAtt = h.spawnMonster(attId, { align: 0 })
        const pFriendlyPet = h.spawnMonster(289, { align: 0, petFlag: true })
        resetUnitDefensesAndPools(h.m, pFriendlyPet)
        expect(SUNIT_AreUnitsHostileOrUnaligned113c(h.m, pAtt, pFriendlyPet, h.pGame)).toBe(0)
        expect(fireMissileAndCapture0x6FCFC0B0(h, pAtt, pFriendlyPet, flatSample)).toBeNull()
        assertAllScaledUnchanged(h.m, h.pDmg, `non-hostile att=${attId}`)
      }
    })

    it('does not mutate pDamage on dead pet missile hit', () => {
      const h = createHydratedHarness(2)
      for (const attId of [267, 156]) {
        const pAtt = h.spawnMonster(attId, { align: 0 })
        const pDeadPet = h.spawnMonster(289, { align: 2, petFlag: true })
        STATLIST_SetUnitStat113c(h.m, pDeadPet, STAT_HITPOINTS, 0, 0)
        h.m.set(pDeadPet, D2UnitStrc.dwAnimMode, 12)
        expect(fireMissileAndCapture0x6FCFC0B0(h, pAtt, pDeadPet, flatSample)).toBeNull()
        assertAllScaledUnchanged(h.m, h.pDmg, `dead att=${attId}`)
      }
    })

    it('does not mutate pDamage on in-town pet missile hit', () => {
      const hTown = createHydratedHarness(2, 1) // L1 Rogue Encampment
      for (const attId of [267, 156]) {
        const pTownAtt = hTown.spawnMonster(attId, { align: 0 })
        const pTownPet = hTown.spawnMonster(289, { align: 2, petFlag: true })
        resetUnitDefensesAndPools(hTown.m, pTownPet)
        expect(fireMissileAndCapture0x6FCFC0B0(hTown, pTownAtt, pTownPet, flatSample)).toBeNull()
        assertAllScaledUnchanged(hTown.m, hTown.pDmg, `in-town att=${attId}`)
      }
    })

    it('passes un-mutated pDamage to hooks.applyDamage matching 0x6FCFE0C0 ABI', () => {
      const h = createHydratedHarness(2)
      for (const attId of [267, 156]) {
        const pAtt = h.spawnMonster(attId, { align: 0 })
        const pHostilePet = h.spawnMonster(289, { align: 2, petFlag: true })
        resetUnitDefensesAndPools(h.m, pHostilePet)
        let hookCalled = false
        fireMissileAndCapture0x6FCFC0B0(h, pAtt, pHostilePet, flatSample, {
          rollBlock: () => 0,
          applyDamage: (mem, _pg, _a, _d, _bRes, pDamage) => {
            hookCalled = true
            assertAllScaledUnchanged(mem, pDamage, `hook att=${attId}`)
          },
        })
        expect(hookCalled, `hook invoked att=${attId}`).toBe(true)
      }
    })
  })

  it.each([
    { label: 'Blood Raven (267)', attId: 267 },
    { label: 'Andariel (156)', attId: 156 },
  ])(
    'records D2Game:0x6FCFAC10 and D2Common:0x6FD6A720 VA hits on missile hit from $label -> Clay Golem (289)',
    ({ attId }) => {
      const h = createHydratedHarness(2)
      const pAtt = h.spawnMonster(attId, { align: 0 })
      const pGolem = h.spawnMonster(289, { align: 2, petFlag: true })
      resetUnitDefensesAndPools(h.m, pGolem)
      setNoCritSeed(h.m, pAtt)
      h.setMissileOwner(pAtt)
      writeDamageSample(h.m, h.pDmg, ALL_CHANNEL_SAMPLE)

      beginVaTrace113c()
      let hits: Set<string>
      try {
        MISSILE_ApplyDamageStrcToTarget113c(h.m, h.pDmg, h.pGame, h.pMissile, pGolem, NO_BLOCK_HOOKS)
      } finally {
        hits = endVaTrace113c()
      }
      expect(hits.has('D2Game:0x6FCFAC10')).toBe(true)
      expect(hits.has('D2Common:0x6FD6A720')).toBe(true)
    },
  )

  it('handles hydrated boundary, zero-flag, <= 0, and bApplyResists=0 cases', () => {
    const h = createHydratedHarness(0)
    const pAndariel = h.spawnMonster(156, { align: 0 })
    const pBloodRaven = h.spawnMonster(267, { align: 0 })
    const pSkeleton = h.spawnMonster(0, { align: 0 })
    const pGolemPet = h.spawnMonster(289, { align: 2, petFlag: true })
    const pGolemNoFlag = h.spawnMonster(289, { align: 2, petFlag: false })
    const pMercNoFlag = h.spawnMonster(338, { align: 2, petFlag: false })
    const pMercEvil = h.spawnMonster(338, { align: 0, petFlag: true })
    const pMercGood = h.spawnMonster(271, { align: 2, petFlag: true })
    const pRoom = UNITS_GetRoom113c(h.m, pAndariel) >>> 0
    const pPlayer1 = h.spawnPlayer(9001, pRoom)
    const pPlayer2 = h.spawnPlayer(9002, pRoom)
    const pObject = makeMinimalUnit(h.m, 2, 156, { pGame: h.pGame })
    const pOobNeg = makeMinimalUnit(h.m, UNIT_MONSTER, -1, { pGame: h.pGame })
    const pOobHigh = makeMinimalUnit(h.m, UNIT_MONSTER, 9999, { pGame: h.pGame })

    // Bit 31 clear -> 1x even vs Andariel
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pAndariel, pGolemNoFlag, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pAndariel, pMercNoFlag, false, h.pGame)).toBe(1000)

    // Null / self / non-monster / OOB classId -> 1x
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, 0, pGolemPet, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pAndariel, 0, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pAndariel, pAndariel, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pPlayer1, pGolemPet, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pObject, pGolemPet, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pOobNeg, pGolemPet, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pOobHigh, pGolemPet, false, h.pGame)).toBe(1000)

    // Hireling -> hireling -> 25% (multiplier and hostile missile path)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pMercEvil, pMercGood, false, h.pGame)).toBe(250)
    resetUnitDefensesAndPools(h.m, pMercGood)
    const mercObs = fireMissileAndCapture0x6FCFC0B0(h, pMercEvil, pMercGood, ALL_CHANNEL_SAMPLE)
    expect(mercObs).not.toBeNull()
    expect(mercObs!.raw[0x08 / 4] | 0).toBe(scaleDivRatio100(ALL_CHANNEL_SAMPLE.phys, 25))

    // Pet / hireling / player -> player = 17%; normal monster / boss (bit 31 clear) -> player = 100%
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pGolemPet, pPlayer1, false, h.pGame)).toBe(170)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pMercGood, pPlayer1, false, h.pGame)).toBe(170)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pMercNoFlag, pPlayer1, false, h.pGame)).toBe(170)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pPlayer2, pPlayer1, false, h.pGame)).toBe(170)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pSkeleton, pPlayer1, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pBloodRaven, pPlayer1, false, h.pGame)).toBe(1000)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pAndariel, pPlayer1, false, h.pGame)).toBe(1000)

    // Channel values <= 0 are skipped by 0x6FCFC1B2 (and zeroed by 0x6FCFBD00 when that row runs).
    // 1. Standard elemental rows (0x6FCFBD00 runs): 0 and -256 become 0, matching dllAbi=true.
    resetUnitDefensesAndPools(h.m, pGolemPet)
    const negSample: SampledChannels = {
      phys: 0,
      fire: -256,
      burn: 0,
      burnLen: 0,
      ltng: 500,
      mag: 0,
      cold: 0,
      pois: 0,
      poisLen: 0,
      coldLen: 0,
      frzLen: 0,
      lifeLeech: 0,
      manaLeech: 0,
      stamLeech: 0,
    }
    const negRef = computeDllAbiRef(h, pAndariel, pGolemPet, negSample)
    writeDamageSample(h.m, h.pDmg, negSample)
    SUNITDMG_ApplyResistancesAndAbsorb113c(h.m, pAndariel, pGolemPet, h.pDmg, h.pGame, false)
    expect(readRawDwords(h.m, h.pDmg)).toEqual(negRef.raw)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwPhysDamage) | 0).toBe(0)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwFireDamage) | 0).toBe(0)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwLtngDamage) | 0).toBe(2000)

    // 2. Rows 9..11 when bAttNonHireMon=0 (0x6FCFBD00 breaks before them): 0 and -256 remain intact
    //    (not scaled to -128 under 50% hireling-vs-boss multiplier), while +400 scales to +200.
    resetUnitDefensesAndPools(h.m, pBloodRaven)
    const drainNegSample: SampledChannels = {
      ...negSample,
      fire: 0,
      ltng: 0,
      lifeLeech: 0,
      manaLeech: -256,
      stamLeech: 400,
    }
    const drainNegRef = computeDllAbiRef(h, pMercGood, pBloodRaven, drainNegSample)
    writeDamageSample(h.m, h.pDmg, drainNegSample)
    SUNITDMG_ApplyResistancesAndAbsorb113c(h.m, pMercGood, pBloodRaven, h.pDmg, h.pGame, false)
    expect(readRawDwords(h.m, h.pDmg)).toEqual(drainNegRef.raw)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwLifeLeech) | 0).toBe(0)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwManaLeech) | 0).toBe(-256)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwStamLeech) | 0).toBe(200)

    // bApplyResists = 0 directly via SUNITDMG_ApplyDamage113c skips 0x6FCFC0B0 / 0x6FCFAC10
    for (const pAtt of [pAndariel, pBloodRaven]) {
      resetUnitDefensesAndPools(h.m, pGolemPet)
      h.m.fill(h.pDmg, D2DamageStrc_SIZE, 0)
      h.m.set(h.pDmg, D2DamageStrc.wResultFlags, 1)
      h.m.set(h.pDmg, D2DamageStrc.dwPhysDamage, 1000)
      h.m.set(h.pDmg, D2DamageStrc.dwFireDamage, 500)
      beginVaTrace113c()
      let hits: Set<string>
      try {
        SUNITDMG_ApplyDamage113c(h.m, h.pGame, pAtt, pGolemPet, h.pDmg, 0)
      } finally {
        hits = endVaTrace113c()
      }
      expect(hits.has('D2Game:0x6FCFAC10')).toBe(false)
      expect(h.m.get(h.pDmg, D2DamageStrc.dwPhysDamage) | 0).toBe(1000)
      expect(h.m.get(h.pDmg, D2DamageStrc.dwFireDamage) | 0).toBe(500)
      expect(STATLIST_GetUnitStat113c(h.m, pGolemPet, STAT_HITPOINTS, 0) | 0).toBe(
        LARGE_RESOURCE_POOL - 1500,
      )
    }

    // Hydrated fallback when DifficultyLevels count is -1 (0xFFFFFFFF)
    const savedCount = h.m.u32(D2COMMON_DIFFICULTY_TXT_COUNT_VA)
    try {
      h.m.setU32(D2COMMON_DIFFICULTY_TXT_COUNT_VA, 0xffffffff)
      expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(h.m, pMercGood, pBloodRaven, false, h.pGame)).toBe(500)
    } finally {
      h.m.setU32(D2COMMON_DIFFICULTY_TXT_COUNT_VA, savedCount)
    }

    // Null attacker in SUNITDMG_ApplyResistancesAndAbsorb113c leaves channels at 1x
    resetUnitDefensesAndPools(h.m, pGolemPet)
    h.m.fill(h.pDmg, D2DamageStrc_SIZE, 0)
    h.m.set(h.pDmg, D2DamageStrc.dwPhysDamage, 777)
    SUNITDMG_ApplyResistancesAndAbsorb113c(h.m, 0, pGolemPet, h.pDmg, h.pGame, false)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwPhysDamage) | 0).toBe(777)
  })

  it('ignores deprecated 7th parameter bSkipMeleeDotPreScaled=true on SUNITDMG_ApplyResistancesAndAbsorb113c', () => {
    const h = createHydratedHarness(0)
    const pAndariel = h.spawnMonster(156, { align: 0 })
    const pGolemPet = h.spawnMonster(289, { align: 2, petFlag: true })
    resetUnitDefensesAndPools(h.m, pGolemPet)
    h.m.fill(h.pDmg, D2DamageStrc_SIZE, 0)
    h.m.set(h.pDmg, D2DamageStrc.dwPhysDamage, 1000)

    SUNITDMG_ApplyResistancesAndAbsorb113c(h.m, pAndariel, pGolemPet, h.pDmg, h.pGame, false, true)
    expect(h.m.get(h.pDmg, D2DamageStrc.dwPhysDamage) | 0).toBe(4000)
  })

  describe('non-hydrated SUNITDMG_GetPvpOrPetDamageMultiplier113c (isolated fresh memory per case)', () => {
    it.each([
      {
        name: '267 (boss-only) -> 289 (bit-31 pet) = 1000',
        att: { type: UNIT_MONSTER, id: 267 },
        def: { type: UNIT_MONSTER, id: 289, dwFlags: UNITFLAG_IS_PET },
        expected: 1000,
      },
      {
        name: '156 (primeevil) -> 289 (bit-31 pet) = 4000',
        att: { type: UNIT_MONSTER, id: 156 },
        def: { type: UNIT_MONSTER, id: 289, dwFlags: UNITFLAG_IS_PET },
        expected: 4000,
      },
      {
        name: '156 (primeevil) -> 338 (bit-31 hireling) = 2000',
        att: { type: UNIT_MONSTER, id: 156 },
        def: { type: UNIT_MONSTER, id: 338, dwFlags: UNITFLAG_IS_PET },
        expected: 2000,
      },
      {
        name: '156 (primeevil) -> 338 (bit-31 clear) = 1000',
        att: { type: UNIT_MONSTER, id: 156 },
        def: { type: UNIT_MONSTER, id: 338, dwFlags: 0 },
        expected: 1000,
      },
      {
        name: '156 (primeevil) -> 417 (shadowwarrior, +0x18=0xA1 bit 7 set, bit-31 pet) = 4000',
        att: { type: UNIT_MONSTER, id: 156 },
        def: { type: UNIT_MONSTER, id: 417, dwFlags: UNITFLAG_IS_PET },
        expected: 4000,
      },
      {
        name: '417 (shadowwarrior, +0x18=0xA1 bit 7 set) -> 267 (boss-only) = 1000',
        att: { type: UNIT_MONSTER, id: 417 },
        def: { type: UNIT_MONSTER, id: 267 },
        expected: 1000,
      },
      {
        name: '338 (hireling) -> 271 (bit-31 hireling) = 250',
        att: { type: UNIT_MONSTER, id: 338 },
        def: { type: UNIT_MONSTER, id: 271, dwFlags: UNITFLAG_IS_PET },
        expected: 250,
      },
      {
        name: '289 (bit-31 pet) -> player = 170',
        att: { type: UNIT_MONSTER, id: 289, dwFlags: UNITFLAG_IS_PET },
        def: { type: UNIT_PLAYER, id: 2 },
        expected: 170,
      },
      {
        name: 'pAiGen-owned 289 (bit-31 clear) -> player = 1000',
        att: { type: UNIT_MONSTER, id: 289, dwFlags: 0, playerAiOwnerId: 42 },
        def: { type: UNIT_PLAYER, id: 2 },
        expected: 1000,
      },
    ])('$name', ({ att, def, expected }) => {
      const m = new SparseMemory113c()
      const pAtt = makeMinimalUnit(m, att.type, att.id, {
        dwFlags: att.dwFlags,
        playerAiOwnerId: att.playerAiOwnerId,
      })
      const pDef = makeMinimalUnit(m, def.type, def.id, {
        dwFlags: def.dwFlags,
      })
      expect(isHydratedMultiplierBranch(m)).toBe(false)
      expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(m, pAtt, pDef, false, 0)).toBe(expected)
    })

    it.each([
      { diff: 0 as const, expected: 500 },
      { diff: 1 as const, expected: 350 },
      { diff: 2 as const, expected: 250 },
    ])(
      '338 (hireling) -> 267 (boss-only) with mapped DifficultyLevels across diff=$diff = $expected',
      ({ diff, expected }) => {
        const m = new SparseMemory113c()
        mapDifficultyLevelsTable(m, [50, 35, 25])
        const pGame = allocGameWithDifficulty(m, diff)
        const pAtt = makeMinimalUnit(m, UNIT_MONSTER, 338, { pGame })
        const pDef = makeMinimalUnit(m, UNIT_MONSTER, 267, { pGame })
        expect(isHydratedMultiplierBranch(m)).toBe(false)
        expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(m, pAtt, pDef, false, pGame)).toBe(expected)
      },
    )

    it('reads custom DifficultyLevels[1]+0x38 override when 0x6fdd90b0 is zeroed on pre-populated memory', () => {
      const m = new SparseMemory113c()
      ensureD2CommonPathGlobals113c(m)
      expect(getMonStatsTxtPtrPure113c(m, 267)).not.toBe(0)
      mapDifficultyLevelsTable(m, [50, 77, 25])
      m.setU32(D2COMMON_GDW_BITMASKS_IAT_VA, 0)

      const pGame = allocGameWithDifficulty(m, 1)
      const pAtt = makeMinimalUnit(m, UNIT_MONSTER, 338, { pGame })
      const pDef = makeMinimalUnit(m, UNIT_MONSTER, 267, { pGame })
      expect(isHydratedMultiplierBranch(m)).toBe(false)
      expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(m, pAtt, pDef, false, pGame)).toBe(770)
    })

    it.each([
      { attId: 156, defId: 289, defFlags: UNITFLAG_IS_PET, expectedFirst: 4000 },
      { attId: 267, defId: 289, defFlags: UNITFLAG_IS_PET, expectedFirst: 1000 },
      { attId: 338, defId: 0, defFlags: 0, expectedFirst: 1000 },
      { attId: 338, defId: 267, defFlags: 0, expectedFirst: 770 },
    ])(
      'preserves custom DifficultyLevels [50,77,25] pointers across lazy hydration for $attId -> $defId (flags=$defFlags)',
      ({ attId, defId, defFlags, expectedFirst }) => {
        const m = new SparseMemory113c()
        const pCust = mapDifficultyLevelsTable(m, [50, 77, 25])
        const pGame = allocGameWithDifficulty(m, 1) // Nightmare
        const pAtt = makeMinimalUnit(m, UNIT_MONSTER, attId, { pGame })
        const pDef = makeMinimalUnit(m, UNIT_MONSTER, defId, { pGame, dwFlags: defFlags })
        expect(isHydratedMultiplierBranch(m)).toBe(false)

        const r1 = SUNITDMG_GetPvpOrPetDamageMultiplier113c(m, pAtt, pDef, false, pGame)
        expect(r1).toBe(expectedFirst)
        expect(m.u32(D2COMMON_DIFFICULTY_TXT_PTR_VA) >>> 0).toBe(pCust)
        expect(m.u32(D2COMMON_DIFFICULTY_TXT_COUNT_VA)).toBe(3)
        expect(isHydratedMultiplierBranch(m)).toBe(true)

        const pMerc = makeMinimalUnit(m, UNIT_MONSTER, 338, { pGame })
        const pBr = makeMinimalUnit(m, UNIT_MONSTER, 267, { pGame })
        expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(m, pMerc, pBr, false, pGame)).toBe(770)
      },
    )
  })
})
