/**
 * `#2221` regression tests for `AI_GeneralFindTargetOrThrottle113c` (`D2Game:0x6FD13220`)
 * write-back of mutated `D2AiParamStrc` fields from `AI_AcquireOrValidateCombatTarget113c`
 * (`D2Game:0x6FCBCFE0`, called at `D2Game:0x6FCBD4A2`).
 *
 * When `0x6FCBCFE0` returns `0` after retargeting a blocked primary target on a level with
 * `Levels.bin +0x2F` (`MonSpcWalk`) `> 0`, it writes `pAiParam+0x08` (`pTarget`) and
 * `pAiParam+0x14` (size-adjusted `nDistanceToTarget` from `D2Game:0x6FCD0A20`) while leaving
 * `pAiParam+0x18` (`bInMeleeRange`) untouched (`D2Game:0x6FCBD0CF..0x6FCBD0DC`).
 *
 * Covers:
 * - Hydration of `0x6fcd1520` (`MONAI_FindClosestWalkableHostileMeleeTargetCallback_6FCD1520_113c`)
 *   via `LocalKernelD2gsAdapter113c`.
 * - Case 1: `fetishshaman3` (`280`) in `L78` (`MonSpcWalk = 5`) on the exact `F2538` geometry,
 *   verifying `runSliceWorldAiThinkWithStackK2` receives `pPlayer` / `dist = 13` / `inMelee = 0`
 *   and `AI_ThinkFetishShaman_6FCA7BB0_113c` casts `FetishInferno` (`178`) at `pPlayer`.
 * - Case 1b: `L29` (`MonSpcWalk = 1`) melee-range retargeting preserving `bInMeleeRange === 1`
 *   when blocking only the 3 `0x6FCD0E90` probe tiles with collision bit `0x001`.
 * - Case 2: inline `AiFallen113c` (`0x6FCA3130`) and `AiZombie113c` (`0x6FCA38B0`) sub-branches.
 * - Case 3: boundary controls (`MonSpcWalk === 0`, unblocked target, `nDist <= MonSpcWalk`,
 *   `isMelee === 0`, all alternate targets blocked returning `1` without calling `pfnThink`,
 *   and `threat <= 1` filtering in `0x6FCD1520`).
 */

import { describe, expect, it } from 'vitest'

import { COLLISION_SetSubtileMaskInRoom113c } from '../../../src/server/common/collision.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../../src/server/common/dungeon.ts'
import {
  DATATBLS_GetMonStatsTxtRecordInline113c,
} from '../../../src/server/common/inline-helpers.ts'
import { PATH_GetTargetUnit113c } from '../../../src/server/common/path.ts'
import { SKILLS_GetUsedSkill113c } from '../../../src/server/common/skills.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetUnitSizeX113c,
} from '../../../src/server/common/unit.ts'
import { AI_CalcApproxUnitDistSubtiles113c } from '../../../src/server/game/ai-fallen-113c.ts'
import {
  AI_FindNearestPlayerOrAlly113c,
  AI_GeneralFindTargetOrThrottle113c,
  VA_AI_FALLEN_K2,
  VA_AI_ZOMBIE_K2,
  type MonsterSliceWorldLike113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  MONAI_GetUnitMeleeVelocity_6FCD08A0_113c,
  MONAI_IsUnitValidHostileCombatTarget_6FCD13B0_113c,
} from '../../../src/server/game/k2-w2b5-113c.ts'
import { MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c } from '../../../src/server/game/k2-w4b7-113c.ts'
import { SUBPARTY_InsertUnitAfterBucketHead_6FD0FE40_113c } from '../../../src/server/game/k2-w5b9-113c.ts'
import {
  getRegisteredAiTargetModeCallback113c,
  getRegisteredMonsterAiThinkVaHandler113c,
  registerMonsterAiThinkVaHandler113c,
} from '../../../src/server/game/monster-events.ts'
import {
  MONSTATS2_CheckModeBit113c,
  MONSTATS_CheckFlagBit113c,
  SUNIT_SetMonsterAlignmentState113c,
  UNIT_GetPosX113c,
  UNIT_GetPosY113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import {
  D2MonsterDataStrc,
  D2SkillStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import type { Memory113c } from '../../../src/server/mem/sparse-memory.ts'
import { DATATBLS_GetLevelsTxtRecord113c } from '../../../src/server/tables/lvl-tbls-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'

const LEVEL_BLOOD_MOOR = 2 // MonSpcWalk = 0
const LEVEL_JAIL_1 = 29 // MonSpcWalk = 1
const LEVEL_FLAYER_JUNGLE = 78 // MonSpcWalk = 5

const CLASS_ZOMBIE1 = 5 // AI = Zombie (0x6FCA38B0), isMelee=1, WL=1
const CLASS_FALLEN1 = 19 // AI = Fallen (0x6FCA3130), isMelee=1, WL=1
const CLASS_FLYING_SCIMITAR = 234 // isMelee=1, WL=1, SizeX=1, MeleeRng=2
const CLASS_FETISH_SHAMAN3 = 280 // AI = FetishShaman (0x6FCA7BB0), isMelee=1, WL=1, SizeX=2
const CLASS_ACT2_HIRE = 338 // threat=11, SizeX=2
const CLASS_FETISH_BLOW3 = 398 // isMelee=0, WL=1
const CLASS_ACT5_POW = 534 // threat=1, WL=1, SizeX=2

const SKILL_FETISH_INFERNO = 178
const VA_AI_FETISH_SHAMAN = 0x6fca7bb0
const CB_FIND_CLOSEST_WALKABLE_HOSTILE = 0x6fcd1520

interface CapturedAiThinkCall {
  readonly pUnit: number
  readonly pTarget: number
  readonly nDistanceToTarget: number
  readonly bInMeleeRange: number
}

interface TestHarness {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly m: Memory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly pRoom: number
  readonly world: MonsterSliceWorldLike113c & { readonly hasFullDrlg: true; readonly pTimer: number }
  spawnMonster(classId: number, x: number, y: number): number
  spawnAlliedMonster(classId: number, x: number, y: number, attachSubParty: boolean): number
}

function createHarness(
  areaId: number,
  playerX: number,
  playerY: number,
  difficulty: 0 | 1 | 2 = 2,
): TestHarness {
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'Tester',
    charClass: 4,
    areaId,
    x: playerX,
    y: playerY,
    difficulty,
    mapSeed: 77777,
  })
  const m = adapter.bridge.m
  const pGame = adapter.bridge.pGame
  const pPlayer = adapter.handle.getPlayerPtr() >>> 0
  const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
  expect(pPlayer).not.toBe(0)
  expect(pRoom).not.toBe(0)
  expect(DUNGEON_GetLevelIdFromRoom113c(m, pRoom)).toBe(areaId)

  const monsterById = new Map<number, number>()
  const playerById = new Map<number, number>([[adapter.playerUnitId, pPlayer]])
  const world = {
    m,
    pGame,
    pTimer: 0,
    hasFullDrlg: true as const,
    monsterById,
    playerById,
    minionIdsByLeaderId: new Map<number, number[]>(),
    pathUnitByPtr: new Map(),
    roomByPtr: new Map(),
  }

  const spawnMonster = (classId: number, x: number, y: number): number => {
    const { pMonster, unitId } = adapter.bridge.createKernelMonsterInRoom({
      classId,
      x,
      y,
      hp: 100,
      maxHp: 100,
    })
    monsterById.set(unitId, pMonster)
    return pMonster >>> 0
  }

  const spawnAlliedMonster = (
    classId: number,
    x: number,
    y: number,
    attachSubParty: boolean,
  ): number => {
    const pAlly = spawnMonster(classId, x, y)
    SUNIT_SetMonsterAlignmentState113c(m, pAlly, 2, 0)
    if (attachSubParty) {
      SUBPARTY_InsertUnitAfterBucketHead_6FD0FE40_113c(
        m,
        pGame,
        pAlly,
        m.u32((pPlayer + 0xd0) >>> 0),
        0,
      )
    }
    return pAlly
  }

  return { adapter, m, pGame, pPlayer, pRoom, world, spawnMonster, spawnAlliedMonster }
}

/**
 * Sets `mask` on the exact 3 target-side ray endpoints probed by `D2Game:0x6FCD0E90` via
 * `D2Common:0x6FD80730` (`COLLISION_RayTraceBetweenSizedPoints113c`, `s2 = 2`).
 */
function blockThreeWalkProbeTiles(
  m: Memory113c,
  pRoom: number,
  pOrigin: number,
  pTarget: number,
  mask: number,
): void {
  const dist = AI_CalcApproxUnitDistSubtiles113c(m, pOrigin, pTarget) | 0
  let step = 3
  if (dist >= 0 && dist < 25) {
    if (dist < 3) step = 2
    else if (dist < 11) step = 3
    else step = 4
  }
  const x1 = UNIT_GetPosX113c(m, pOrigin) | 0
  const y1 = UNIT_GetPosY113c(m, pOrigin) | 0
  const x2 = UNIT_GetPosX113c(m, pTarget) | 0
  const y2 = UNIT_GetPosY113c(m, pTarget) | 0
  const dx = (x1 - x2) | 0
  const dy = (y1 - y2) | 0
  const sx = dx < 0 ? -step : dx > 0 ? step : 0
  const sy = dy < 0 ? -step : dy > 0 ? step : 0
  const s1 = Math.min(UNITS_GetUnitSizeX113c(m, pOrigin) | 0, 2)
  const s2 = 2

  const probes: ReadonlyArray<readonly [number, number]> = [
    [x2, y2],
    [(x2 - sy) | 0, (y2 + sx) | 0],
    [(x2 + sy) | 0, (y2 - sx) | 0],
  ]
  for (const [tx, ty] of probes) {
    const adx = Math.abs((tx - x1) | 0)
    const ady = Math.abs((ty - y1) | 0)
    expect(adx + ady).toBeGreaterThanOrEqual(s1 + s2)
    let rx2 = tx
    let ry2 = ty
    if (adx >= ady) {
      rx2 = tx > x1 ? (tx - s2) | 0 : (tx + s2) | 0
    }
    if (ady >= adx) {
      ry2 = ty > y1 ? (ty - s2) | 0 : (ty + s2) | 0
    }
    COLLISION_SetSubtileMaskInRoom113c(m, pRoom, ry2, rx2, mask)
  }
}

function setAiSeenTargetFlag(m: Memory113c, pMonster: number): void {
  const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
  const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral) >>> 0
  expect(pAiGen).not.toBe(0)
  m.setU8((pAiGen + 0x08) >>> 0, (m.u8((pAiGen + 0x08) >>> 0) | 0x08) & 0xff)
}

function setAlwaysChase(m: Memory113c, pMonster: number): void {
  const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
  expect(pMonData).not.toBe(0)
  m.set(pMonData, D2MonsterDataStrc.dwAlwaysChaseField, 3)
}

function withThinkSpy(
  va: number,
  forward: boolean,
  run: (calls: CapturedAiThinkCall[]) => void,
): void {
  const prev = getRegisteredMonsterAiThinkVaHandler113c(va)
  expect(prev).toBeDefined()
  const calls: CapturedAiThinkCall[] = []
  registerMonsterAiThinkVaHandler113c(va, (m, pGame, pUnit, pAiParam) => {
    calls.push({
      pUnit: pUnit >>> 0,
      pTarget: m.u32((pAiParam + 0x08) >>> 0) >>> 0,
      nDistanceToTarget: m.u32((pAiParam + 0x14) >>> 0) | 0,
      bInMeleeRange: m.u32((pAiParam + 0x18) >>> 0) | 0,
    })
    if (forward) {
      prev!(m, pGame, pUnit, pAiParam)
    }
  })
  try {
    run(calls)
  } finally {
    registerMonsterAiThinkVaHandler113c(va, prev!)
  }
}

describe('[#2221] AI_GeneralFindTargetOrThrottle113c 0x6FCBCFE0 write-back', () => {
  it('hydrates 0x6fcd1520 target callback and exposes Levels.bin +0x2F MonSpcWalk', () => {
    const { m } = createHarness(LEVEL_FLAYER_JUNGLE, 5276, 3639)
    expect(getRegisteredAiTargetModeCallback113c(CB_FIND_CLOSEST_WALKABLE_HOSTILE)).toBeTypeOf(
      'function',
    )
    expect(m.u8((DATATBLS_GetLevelsTxtRecord113c(m, LEVEL_BLOOD_MOOR) + 0x2f) >>> 0)).toBe(0)
    expect(m.u8((DATATBLS_GetLevelsTxtRecord113c(m, LEVEL_JAIL_1) + 0x2f) >>> 0)).toBe(1)
    expect(m.u8((DATATBLS_GetLevelsTxtRecord113c(m, LEVEL_FLAYER_JUNGLE) + 0x2f) >>> 0)).toBe(5)
    expect(MONSTATS_CheckFlagBit113c(m, CLASS_FETISH_SHAMAN3, 1)).not.toBe(0)
    expect(MONSTATS2_CheckModeBit113c(m, CLASS_FETISH_SHAMAN3, 2)).not.toBe(0)
    expect(MONSTATS_CheckFlagBit113c(m, CLASS_FETISH_BLOW3, 1)).toBe(0)
  })

  it('Case 1: retargets blocked Act 2 merc to player (dist 13) on L78 and casts FetishInferno (178) at player', () => {
    // Exact F2538 Hell Flayer Jungle coordinates: merc d_08f0=15 < player d_08f0=16,
    // size-adjusted 0x6FCD0A20 distance to player = ((2 * 11 + 5) >> 1) = 13 < slvl 16.
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5276, 3639, 2)
    expect(getRegisteredAiTargetModeCallback113c(CB_FIND_CLOSEST_WALKABLE_HOSTILE)).toBeDefined()
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3633, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    setAiSeenTargetFlag(h.m, pShaman)

    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, pMerc, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(0)
    expect(
      MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, h.pPlayer),
    ).toBe(1)

    const nearest = AI_FindNearestPlayerOrAlly113c(h.world, pShaman)
    expect(nearest).toEqual({ pTarget: pMerc, distance: 15, inMeleeRange: 0 })

    withThinkSpy(VA_AI_FETISH_SHAMAN, true, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({
        pUnit: pShaman,
        pTarget: h.pPlayer,
        nDistanceToTarget: 13,
        bInMeleeRange: 0,
      })
    })

    const pPath = h.m.get(pShaman, D2UnitStrc.pPath) >>> 0
    const pUsedSkill = SKILLS_GetUsedSkill113c(h.m, pShaman) >>> 0
    expect(pUsedSkill).not.toBe(0)
    const pSkillsTxt = h.m.get(pUsedSkill, D2SkillStrc.pSkillsTxt) >>> 0
    expect(h.m.get(pShaman, D2UnitStrc.dwAnimMode)).toBe(4) // MONMODE_ATTACK1 (A1)
    expect(h.m.u16(pSkillsTxt)).toBe(SKILL_FETISH_INFERNO)
    expect(PATH_GetTargetUnit113c(h.m, pPath) >>> 0).toBe(h.pPlayer)
  })

  it.each([
    // SizeX=1 (`s1=1, s2=2`, MeleeRng=2 -> maxDist=2+0+1=3): dx=3, dy=0 satisfies dx+dy=3 >= s1+s2, DIST_TABLE[3]+1 = 1 <= 3.
    { label: 'flyingscimitar (234, SizeX=1) at dx=3, dy=0', classId: CLASS_FLYING_SCIMITAR, dx: 3, dy: 0 },
    // SizeX=2 (`s1=2, s2=2`): dx=3, dy=0 exits early in D2Common:0x6FD80730 (3 < 4), so
    // dx=3, dy=1 is the minimal melee-range offset (dx+dy=4, DIST_TABLE[1*8+3] = 1 <= 1, d_08f0=3).
    { label: 'fetishshaman3 (280, SizeX=2) at dx=3, dy=1', classId: CLASS_FETISH_SHAMAN3, dx: 3, dy: 1 },
  ])(
    'Case 1b: preserves bInMeleeRange === 1 after retargeting on L29 (MonSpcWalk=1) for $label',
    ({ classId, dx, dy }) => {
      const mercX = 5280
      const mercY = 3630
      const h = createHarness(LEVEL_JAIL_1, 5295, 3630, 2)
      const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, mercX, mercY, true)
      const pMon = h.spawnMonster(classId, mercX + dx, mercY + dy)

      // Block with 0x001 only so sight LOS (0x004) and melee LOS (0x0804) remain open.
      blockThreeWalkProbeTiles(h.m, h.pRoom, pMon, pMerc, 0x001)
      expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pMon, pMerc)).toBe(0)
      expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pMon, h.pPlayer)).toBe(
        1,
      )

      const nearest = AI_FindNearestPlayerOrAlly113c(h.world, pMon)
      expect(nearest).toEqual({ pTarget: pMerc, distance: 3, inMeleeRange: 1 })
      const expectedAltDist = AI_CalcApproxUnitDistSubtiles113c(h.m, h.pPlayer, pMon) | 0

      withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
        AI_GeneralFindTargetOrThrottle113c(h.world, pMon, VA_AI_FETISH_SHAMAN)
        expect(calls).toHaveLength(1)
        expect(calls[0]).toEqual({
          pUnit: pMon,
          pTarget: h.pPlayer,
          nDistanceToTarget: expectedAltDist,
          bInMeleeRange: 1,
        })
      })
    },
  )

  it.each([
    { label: 'AiFallen113c (0x6FCA3130)', classId: CLASS_FALLEN1, pfnThink: VA_AI_FALLEN_K2 },
    { label: 'AiZombie113c (0x6FCA38B0)', classId: CLASS_ZOMBIE1, pfnThink: VA_AI_ZOMBIE_K2 },
  ])('Case 2: inline $label branch approaches retargeted player on L78', ({ classId, pfnThink }) => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5276, 3639, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3633, true)
    const pMon = h.spawnMonster(classId, 5283, 3626)
    setAiSeenTargetFlag(h.m, pMon)
    setAlwaysChase(h.m, pMon)

    blockThreeWalkProbeTiles(h.m, h.pRoom, pMon, pMerc, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pMon, pMerc)).toBe(0)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pMon, h.pPlayer)).toBe(1)
    expect(AI_FindNearestPlayerOrAlly113c(h.world, pMon).pTarget).toBe(pMerc)

    AI_GeneralFindTargetOrThrottle113c(h.world, pMon, pfnThink)

    const pPath = h.m.get(pMon, D2UnitStrc.pPath) >>> 0
    expect(PATH_GetTargetUnit113c(h.m, pPath) >>> 0).toBe(h.pPlayer)
  })

  it('Case 3a: keeps blocked closer merc when level MonSpcWalk === 0 (L2)', () => {
    const h = createHarness(LEVEL_BLOOD_MOOR, 5276, 3639, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3633, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    setAiSeenTargetFlag(h.m, pShaman)
    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, pMerc, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(0)

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.pTarget).toBe(pMerc)
      expect(calls[0]!.nDistanceToTarget).toBe(15)
    })
  })

  it('Case 3b: keeps closer merc on L78 when 0x6FCD0E90 walk probe is unblocked', () => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5276, 3639, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3633, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(1)

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.pTarget).toBe(pMerc)
      expect(calls[0]!.nDistanceToTarget).toBe(15)
    })
  })

  it('Case 3c: keeps blocked merc when nDist <= MonSpcWalk (d === 5 on L78)', () => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5295, 3626, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5278, 3626, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    setAiSeenTargetFlag(h.m, pShaman)
    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, pMerc, 0x001)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(0)
    expect(AI_FindNearestPlayerOrAlly113c(h.world, pShaman).distance).toBe(5)

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.pTarget).toBe(pMerc)
      expect(calls[0]!.nDistanceToTarget).toBe(5)
    })
  })

  it('Case 3d: keeps blocked merc for isMelee === 0 monster (fetishblow3, 398) on L78', () => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5276, 3639, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3633, true)
    const pBlowgun = h.spawnMonster(CLASS_FETISH_BLOW3, 5283, 3626)
    setAiSeenTargetFlag(h.m, pBlowgun)
    blockThreeWalkProbeTiles(h.m, h.pRoom, pBlowgun, pMerc, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pBlowgun, pMerc)).toBe(0)

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pBlowgun, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.pTarget).toBe(pMerc)
      expect(calls[0]!.nDistanceToTarget).toBe(15)
    })
  })

  it('Case 3e: aborts without invoking pfnThink when 0x6FCBCFE0 finds no unblocked alternate target', () => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5295, 3626, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3626, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    setAiSeenTargetFlag(h.m, pShaman)
    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, pMerc, 0x805)
    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, h.pPlayer, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(0)
    expect(
      MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, h.pPlayer),
    ).toBe(0)

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(0)
    })
  })

  it('Case 3f: ignores reachable alternate target with threat <= 1 (act5pow, 534)', () => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5295, 3626, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3626, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    const pLowThreat = h.spawnAlliedMonster(CLASS_ACT5_POW, 5283, 3640, false)
    setAiSeenTargetFlag(h.m, pShaman)

    const pPowTxt = DATATBLS_GetMonStatsTxtRecordInline113c(h.m, CLASS_ACT5_POW) >>> 0
    expect(h.m.u8((pPowTxt + 0x4e) >>> 0)).toBe(1)
    expect(MONAI_GetUnitMeleeVelocity_6FCD08A0_113c(h.m, pLowThreat)).toBe(1)
    expect(
      MONAI_IsUnitValidHostileCombatTarget_6FCD13B0_113c(h.m, pLowThreat, h.pGame, pShaman),
    ).toBe(1)

    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, pMerc, 0x805)
    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, h.pPlayer, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(0)
    expect(
      MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, h.pPlayer),
    ).toBe(0)
    expect(
      MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pLowThreat),
    ).toBe(1)

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(0)
    })
  })

  it('Case 3g: skips closer reachable threat <= 1 target in favor of farther player when retargeting', () => {
    const h = createHarness(LEVEL_FLAYER_JUNGLE, 5276, 3639, 2)
    const pMerc = h.spawnAlliedMonster(CLASS_ACT2_HIRE, 5271, 3633, true)
    const pShaman = h.spawnMonster(CLASS_FETISH_SHAMAN3, 5283, 3626)
    const pLowThreat = h.spawnAlliedMonster(CLASS_ACT5_POW, 5291, 3626, false)
    setAiSeenTargetFlag(h.m, pShaman)

    blockThreeWalkProbeTiles(h.m, h.pRoom, pShaman, pMerc, 0x805)
    expect(MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pMerc)).toBe(0)
    expect(
      MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, pLowThreat),
    ).toBe(1)
    expect(
      MONAI_CheckLineOfWalkFreeCoordsBetweenUnits_6FCD0E90_113c(h.m, pShaman, h.pPlayer),
    ).toBe(1)
    expect(AI_CalcApproxUnitDistSubtiles113c(h.m, pLowThreat, pShaman)).toBeLessThan(
      AI_CalcApproxUnitDistSubtiles113c(h.m, h.pPlayer, pShaman),
    )

    withThinkSpy(VA_AI_FETISH_SHAMAN, false, (calls) => {
      AI_GeneralFindTargetOrThrottle113c(h.world, pShaman, VA_AI_FETISH_SHAMAN)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.pTarget).toBe(h.pPlayer)
      expect(calls[0]!.nDistanceToTarget).toBe(13)
    })
  })
})
