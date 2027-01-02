/**
 * Channeled and sequential skill steppers (Inferno, DiabLight, SpiderLay, Strafe, Blade Fury, monster mode).
 */
import { SEED_RollLimitedRandomNumber, SEED_RollRandomNumber } from '../../../common/rng/d2-rng.ts'
import { getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { getMonsterInfernoAnim0x6FB06DA0 } from '../../../common/units/mon-skill-client-data-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { unitTypeFromId, unitTypeToId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  computeStrafeRollbackIntervalTicks113c,
  facingFallbackCoordinates0x6FB50B30,
  findNextTargetByGuid0x6FB51A50,
  matchesUnitFilter0x6FB51620,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveOwnerBaseSkillLevel113c,
  resolveSkillTargetCoordinates0x6FB51340,
} from '../skill-targeting-113c.ts'
import { isUnitDead0x6FB55440 } from '../state-funcs-113c.ts'
import { arcticBlastRangeFrames113c, infernoFlameRangeFrames113c } from '../state-ids-113c.ts'
import {
  type ClientWorldInternal,
  getMonsterModeMissile113c,
  SKILL_CLT_MISSILE_AB_113C,
} from '../world-skill-state-tables.ts'
import { resolveRangedAttackMissileKey113c } from './missile-factory.ts'
import {
  clearUnitSkSrvDoFuncFlag0x40_113c,
  faceUnitToward0x6FD852F0,
  readSkillParam1_113c,
  setUnitSeqFrame0x6FD7F0C0,
  writeSkillParam1_113c,
} from './skill-helpers.ts'

/**
 * 1.13c `SkillCltDoFunc[24]` (`0x6FB24D50` -> `0x6FB24930`, `#41 Inferno` & `#230 Arctic Blast`):
 * Spawns 1 flame/cold stream missile immediately on every Do/channel tick (NO priming skip, NO `+0.5` offset),
 * choosing `cltmissilea` vs `cltmissileb` via `SEED_RollLimitedRandomNumber(caster.seed, 2)`,
 * evaluating `calc1 = ln12 / 2`, and scaling `animSpeed = (AnimLen << 8) / calc1` (`animSpeed` in 1/16ths)
 * for BOTH `#41` and `#230`.
 */
export function spawnCltDo24InfernoTick0x6FB24930(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: 41 | 230,
  targetX: number,
  targetY: number,
  skillLevel: number,
): ClientUnit {
  const sLvl = Math.max(1, skillLevel)
  const maxTicks =
    skillId === 230 ? arcticBlastRangeFrames113c(sLvl) : infernoFlameRangeFrames113c(sLvl)
  const variant = SEED_RollLimitedRandomNumber(caster.seed, 2)
  const mKey =
    skillId === 230
      ? variant === 0
        ? 'arcticblast1'
        : 'arcticblast2'
      : variant === 0
        ? 'infernoflame1'
        : 'infernoflame2'
  const rawDx = targetX - caster.x
  const rawDy = targetY - caster.y
  const rawDist = Math.hypot(rawDx, rawDy)
  const angle =
    rawDist > 0.05
      ? Math.atan2(rawDy, rawDx)
      : (((caster.direction ?? 0) & 63) / 64) * Math.PI * 2
  const aimX = caster.x + Math.cos(angle) * 16
  const aimY = caster.y + Math.sin(angle) * 16
  const m = world.spawnMissileByKey(mKey, caster.x, caster.y, aimX, aimY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: skillId,
    skillLevel: sLvl,
    maxTicks,
    pierce: true,
  })
  const animLen = getMissileTxtData(mKey).animLen || 16
  // 0x6FB23BC0: (AnimLen << 8) / calc1 in 1/256ths -> animSpeed in 1/16ths = Math.max(1, Math.floor((animLen * 16) / maxTicks))
  m.animSpeed = Math.max(1, Math.floor((animLen * 16) / Math.max(1, maxTicks)))
  return m
}

/**
 * 1.13c `Skills.txt` rows with `cltdofunc = 54` (`0x6FB08C90` -> `0x6FB08370` -> `0x6FB06E10`, Issue #1173):
 * - `#178 FetishInferno`: `cltmissilea = 'fetishinferno1'` (#338), `cltmissileb = 'fetishinferno2'` (#339), `Param2 = 7`
 * - `#317 Baal Inferno`: `cltmissilea = 'baal inferno'` (#522), `cltmissileb = ''`, `Param2 = 12`
 * - `#319 MegademonInferno`: `cltmissilea = 'fetishinferno1'` (#338), `cltmissileb = 'fetishinferno2'` (#339), `Param2 = 7`
 * - `#323 Horror Arctic Blast`: `cltmissilea = 'frozenhorror arcticblast1'` (#531), `cltmissileb = 'frozenhorror arcticblast1'` (#531), `Param2 = 7`
 */
interface CltDo54InfernoSpec113c {
  readonly cltMissileA: string
  readonly cltMissileB: string
  readonly param2: number
}

export const CLT_DO54_INFERNO_113C: Readonly<Record<number, CltDo54InfernoSpec113c>> = Object.freeze({
  178: Object.freeze({ cltMissileA: 'fetishinferno1', cltMissileB: 'fetishinferno2', param2: 7 }),
  317: Object.freeze({ cltMissileA: 'baal inferno', cltMissileB: '', param2: 12 }),
  319: Object.freeze({ cltMissileA: 'fetishinferno1', cltMissileB: 'fetishinferno2', param2: 7 }),
  323: Object.freeze({
    cltMissileA: 'frozenhorror arcticblast1',
    cltMissileB: 'frozenhorror arcticblast1',
    param2: 7,
  }),
})

const CLT_DO54_VEL_DELTA_TABLE_113C = [-2, -1, 0, 1, 2] as const

/**
 * `D2Client.dll 0x6FB06DA0` (called by `SkillCltDoFunc[56]` `0x6FB08B80` at `0x6FB08C6C`):
 * Holds/rewinds the channeling unit's cast animation frame using `MonStats2.InfernoAnim` (`+0x109`).
 * - Monster (`unitType === 1`): looks up `MonStats2` (`0x6FAB1260`). If `Skills.txt monanim` (`+0x11`)
 *   is `0x0e` (`MONMODE_SEQUENCE`), calls `D2Common.#10542(unit, infernoAnim - 1)` and sets
 *   `[unit+0x48] = (infernoAnim + 1) << 8`. Otherwise (including `#193 DiabLight`, `monanim = 7` `SC`),
 *   sets `[unit+0x44] = (infernoAnim << 8) - 0x100` (`0x800` for Diablo/DClone/UberDiablo).
 * - Non-monster: calls `D2Common.#10542(unit, 8)` and sets `[unit+0x48] = 0x500`.
 */
function holdDiabLightAnimFrame0x6FB06DA0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  monAnim: number,
): void {
  const cs = caster.castState
  if (caster.unitType === 'monster') {
    const infernoAnim = getMonsterInfernoAnim0x6FB06DA0(caster.classId)
    if (infernoAnim === undefined) return
    const npcUnit = world.npcMotion?.getUnit(caster.id)
    if (monAnim === 0x0e) {
      setUnitSeqFrame0x6FD7F0C0(caster, infernoAnim - 1)
      const remain = ((infernoAnim + 1) << 8) | 0
      if (npcUnit) npcUnit.wFrameCount = remain
      if (cs) cs.dwFrameRemain = remain
    } else {
      const holdFrame = ((infernoAnim << 8) - 0x100) | 0
      if (npcUnit) npcUnit.wFrame = holdFrame
      if (cs) cs.dwFrame = holdFrame
    }
    return
  }
  setUnitSeqFrame0x6FD7F0C0(caster, 8)
  if (cs) cs.dwFrameRemain = 0x500
}

/**
 * 1.13c `SkillCltDoFunc[54]` (`0x6FB08C90` -> `0x6FB08370` -> `0x6FB06E10`, Issue #1173):
 * Re-resolves live target coordinates via `0x6FB51340` (which always returns 1, substituting
 * `0x6FB50B30` facing offset when either coordinate is 0), rotates the caster toward `(tx, ty)`
 * via `D2Common.#10739` (`bInstant = 0`, `0x6FB08D24`), computes `rangeFrames = clamp(Param2 + slvl - 1, 1, 255)`,
 * and spawns 2 flame puffs per tick with `velocity = Vel + [-2,-1,0,1,2][rand % 5]` and
 * `animSpeed = max(1, floor((AnimLen * 16) / rangeFrames))`.
 */
export function spawnCltDo54InfernoTick113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit[] {
  const spec = CLT_DO54_INFERNO_113C[skillId]
  if (!spec) return []
  const slvl = Math.max(1, skillLevel)
  const rangeFrames = Math.max(1, Math.min(255, spec.param2 + slvl - 1))
  const aim = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
  faceUnitToward0x6FD852F0(world, caster, aim.x, aim.y)
  const coincident =
    Math.floor(aim.x) === Math.floor(caster.x) && Math.floor(aim.y) === Math.floor(caster.y)
  const dest = coincident ? facingFallbackCoordinates0x6FB50B30(caster) : aim
  const destX = dest.x
  const destY = dest.y

  const out: ClientUnit[] = []
  for (let i = 0; i < 2; i++) {
    const pickB =
      spec.cltMissileB !== '' && (SEED_RollRandomNumber(caster.seed) & 1) !== 0
    const mKey = pickB ? spec.cltMissileB : spec.cltMissileA
    const row = getMissileTxtData(mKey)
    // 1.13c 0x6FB08370 (0x6FB0838C..0x6FB083BF): roll caster.seed BEFORE velocity-delta table;
    // when (r & 3) !== 0 (75% of puffs), tag MISSILEFLAG_NOLIGHT (0x4025 -> noLight: true).
    const lightRoll = SEED_RollRandomNumber(caster.seed)
    const noLight = (lightRoll & 3) !== 0
    const velDelta =
      CLT_DO54_VEL_DELTA_TABLE_113C[(SEED_RollRandomNumber(caster.seed) >>> 0) % 5] ?? 0
    const velocity = Math.max(1, row.vel + velDelta)
    const animSpeed = Math.max(1, Math.floor((Math.max(1, row.animLen) * 16) / rangeFrames))
    const m = world.spawnMissileByKey(mKey, caster.x, caster.y, destX, destY, {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: skillId,
      skillLevel: slvl,
      maxTicks: rangeFrames,
      velocity,
      pierce: true,
      noLight,
      missileCreateFlags: noLight ? 0x4025 : 0x25,
    })
    m.animSpeed = animSpeed
    out.push(m)
  }
  return out
}

const CLT_DO56_VEL_DELTA_TABLE_113C = [-1, -3, -2, -1, 0] as const

/**
 * 1.13c `SkillCltDoFunc[56]` (`0x6FB08B80` -> `0x6FB08370` -> `0x6FB06E10` + `0x6FB06DA0`, `Skills.txt` #193 `DiabLight`, Issue #1174):
 * - Checks the `cltcalc1` cadence gate (`Param1 + 1 < cltcalc1` -> stores `Param1 + 1` and returns `undefined`, else zeroes `Param1`).
 * - Re-resolves live target coordinates via `0x6FB51340` and rotates caster via `D2Common.#10739` (`bInstant = 0`, `0x6FB08C4A`).
 * - Rolls `caster.seed` (`(r & 3) !== 0` -> 75% `MISSILEFLAG_NOLIGHT 0x4025`) BEFORE the 5-entry velocity delta roll.
 * - Rewinds/holds caster cast frame via `0x6FB06DA0` (`MonStats2.InfernoAnim` `+0x109`, `skills.bin #193 monanim = 7`).
 */
export function spawnCltDo56DiabLightTick113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit | undefined {
  const skillRow = getSkillClientRow113c(193)
  const rawCalc1 = skillRow?.cltCalc[0] ?? ''
  const cadence = rawCalc1 !== '' && Number.isFinite(Number(rawCalc1)) ? Math.trunc(Number(rawCalc1)) : 0
  const nextCount = (readSkillParam1_113c(caster, 193) | 0) + 1
  if (nextCount < cadence) {
    writeSkillParam1_113c(caster, 193, nextCount)
    return undefined
  }
  writeSkillParam1_113c(caster, 193, 0)
  const slvl = Math.max(1, skillLevel)
  const row = getMissileTxtData('diablight')
  const rangeFrames = Math.max(1, Math.min(255, 30 + slvl - 1))
  const aim = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
  faceUnitToward0x6FD852F0(world, caster, aim.x, aim.y)
  const coincident =
    Math.floor(aim.x) === Math.floor(caster.x) && Math.floor(aim.y) === Math.floor(caster.y)
  const dest = coincident ? facingFallbackCoordinates0x6FB50B30(caster) : aim
  const destX = dest.x
  const destY = dest.y
  // 1.13c 0x6FB08370: roll caster.seed BEFORE velocity-delta table; 75% get MISSILEFLAG_NOLIGHT (0x4025).
  const lightRoll = SEED_RollRandomNumber(caster.seed)
  const noLight = (lightRoll & 3) !== 0
  const velDelta =
    CLT_DO56_VEL_DELTA_TABLE_113C[(SEED_RollRandomNumber(caster.seed) >>> 0) % 5] ?? 0
  const velocity = Math.max(1, row.vel + velDelta)
  const animSpeed = Math.max(1, Math.floor((Math.max(1, row.animLen) * 16) / rangeFrames))
  const m = world.spawnMissileByKey('diablight', caster.x, caster.y, destX, destY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 193,
    skillLevel: slvl,
    maxTicks: rangeFrames,
    velocity,
    pierce: true,
    noLight,
    missileCreateFlags: noLight ? 0x4025 : 0x25,
  })
  m.animSpeed = animSpeed
  // 0x6FB08C6C: skills.bin row 193 +0x11 monanim = 7 (SC, MONMODE_CAST != 0x0e SQ).
  holdDiabLightAnimFrame0x6FB06DA0(world, caster, 7)
  return m
}

const CLT_DO71_VEL_DELTA_TABLE_113C = [-2, -1, 0, 1, 2] as const

/**
 * 1.13c `SkillCltDoFunc[71]` (`0x6FB757D0`, `Skills.txt` #282 `Imp Inferno`):
 * - Spawns ONLY 1 flame per tick chosen via `SEED_RollLimitedRandomNumber(caster.seed, 2)` (`impinfernoflame1`/`2`).
 * - Refreshes target coordinates from live `caster.targetUnit` if present.
 * - `posZ = 8 + trunc(caster.altitude)` (`cltcalc1 = 8 + 0x6FB77EC0(pCaster)`).
 * - Integer `velZ = trunc((-2 * posZ) / rangeFrames)` (0 px/tick for unmounted imp at slvl >= 2!).
 */
export function spawnCltDo71ImpInfernoTick113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit[] {
  const slvl = Math.max(1, skillLevel)
  const rangeFrames = Math.max(1, Math.min(255, 16 + slvl - 1))
  const posZ = 8 + Math.trunc(caster.altitude ?? 0)
  // 0x6FB7596D..0x6FB75989: integer idiv trunc((-2 * posZ) / rangeFrames)
  const velZ = Math.trunc((-2 * posZ) / rangeFrames)
  const verticalDescentPerTick = velZ === 0 ? 0 : -velZ

  let tx = targetX
  let ty = targetY
  const liveTarget = resolveExplicitTargetUnit0x6FB55F70(world, caster)
  if (liveTarget && (liveTarget.x !== 0 || liveTarget.y !== 0)) {
    tx = liveTarget.x
    ty = liveTarget.y
  }
  const dx = tx - caster.x
  const dy = ty - caster.y
  const angle =
    Math.hypot(dx, dy) > 1e-5
      ? Math.atan2(dy, dx)
      : (((caster.direction ?? 0) & 63) / 64) * Math.PI * 2
  const destX = Math.hypot(dx, dy) > 1e-5 ? tx : caster.x + Math.cos(angle) * 16
  const destY = Math.hypot(dx, dy) > 1e-5 ? ty : caster.y + Math.sin(angle) * 16

  const pick = SEED_RollLimitedRandomNumber(caster.seed, 2)
  const mKey = pick === 0 ? 'impinfernoflame1' : 'impinfernoflame2'
  const row = getMissileTxtData(mKey)
  const velDelta =
    CLT_DO71_VEL_DELTA_TABLE_113C[(SEED_RollRandomNumber(caster.seed) >>> 0) % 5] ?? 0
  const velocity = Math.max(1, row.vel + velDelta)
  const animSpeed = Math.max(1, Math.floor((Math.max(1, row.animLen) * 16) / rangeFrames))
  const m = world.spawnMissileByKey(mKey, caster.x, caster.y, destX, destY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 282,
    skillLevel: slvl,
    maxTicks: rangeFrames,
    velocity,
    pierce: true,
    altitude: posZ,
    verticalDescentPerTick,
  })
  m.animSpeed = animSpeed
  return [m]
}

/**
 * 1.13c `SkillCltDoFunc[77]` (`0x6FB75BA0`, `Skills.txt` #311 `'mon inferno sentry'`):
 * - Compares `world.frameCount` against `CltSt[52]` expiry tick (clearing `STATE_INFERNO = 12` on expiry).
 * - Evaluates `calc1 = ln34/2 + skill('Wake of Fire Sentry' #262).blvl` via `resolveOwnerBaseSkillLevel113c`
 *   (NEVER `caster.stats.get(262)` which is `item_absorb_slash`!).
 * - Spawns 1 random flame (`'inferno sentry 1'`/`'inferno sentry 2'`) per tick with `altitude = -37` (`cltcalc1`),
 *   `trajectoryFlags = 0x20`, `animSpeed = max(1, floor((15 * 16) / range))`, and clears `caster.flags &= ~0x40`.
 */
export function spawnCltDo77MonInfernoSentryTick0x6FB75BA0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit | undefined {
  const expiryTick = caster.castState?.skillParam1 ?? caster.infernoStateUntilTick
  if (expiryTick !== undefined && world.frameCount > expiryTick) {
    caster.states.remove(12)
    caster.infernoStateUntilTick = undefined
    return undefined
  }
  const wofBlvl = resolveOwnerBaseSkillLevel113c(world, caster, 262)
  const maxTicks = Math.max(1, 20 + wofBlvl)
  const dx = targetX - caster.x
  const dy = targetY - caster.y
  const angle =
    Math.hypot(dx, dy) > 1e-5
      ? Math.atan2(dy, dx)
      : (((caster.direction ?? 0) & 63) / 64) * Math.PI * 2
  const tx = Math.hypot(dx, dy) > 1e-5 ? targetX : caster.x + Math.cos(angle) * 16
  const ty = Math.hypot(dx, dy) > 1e-5 ? targetY : caster.y + Math.sin(angle) * 16
  const pick = SEED_RollLimitedRandomNumber(caster.seed, 2)
  const mKey = pick === 0 ? 'inferno sentry 1' : 'inferno sentry 2'
  const row = getMissileTxtData(mKey)
  const m = world.spawnMissileByKey(mKey, caster.x, caster.y, tx, ty, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 311,
    skillLevel: Math.max(1, skillLevel),
    maxTicks,
    pierce: true,
    altitude: -37,
    trajectoryFlags: 0x20,
  })
  const animLen = row.animLen || 15
  m.animSpeed = Math.max(1, Math.floor((animLen * 16) / maxTicks))
  clearUnitSkSrvDoFuncFlag0x40_113c(world, caster)
  return m
}

/**
 * 1.13c `D2Client.dll 0x6FB078F0` (`STATE_SPIDERLAY = 22`, `Skills.txt` #173 `SpiderLay`):
 * Moving monster outside town spawns `'spidergoolay'` (#143, `vel = 3`) behind its rounded 8-way facing
 * (`[(-2,-2),(0,-2),(2,-2),(2,0),(2,2),(0,2),(-2,2),(-2,0)]`) aimed at `(x + 3*dx, y + 3*dy)` and plays sound `1830` (`spider_web_1`).
 */
const SPIDERLAY_REAR_OFFSETS_0x6FB078F0: readonly (readonly [number, number])[] = Object.freeze([
  [-2, -2],
  [0, -2],
  [2, -2],
  [2, 0],
  [2, 2],
  [0, 2],
  [-2, 2],
  [-2, 0],
])

export function tickSpiderLayTrail0x6FB078F0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  forceSubtileChanged = false,
  overrideSubX?: number,
  overrideSubY?: number,
): ClientUnit | undefined {
  if (unit.unitType !== 'monster' || isUnitDead0x6FB55440(unit)) return undefined
  if (!unit.states.has(22)) return undefined
  const isMoving =
    forceSubtileChanged ||
    unit.moving ||
    unit.mode === 2 ||
    unit.mode === 15 ||
    Boolean(unit._wasMovingThisTick)
  if (!isMoving) return undefined
  const bx = overrideSubX ?? Math.floor(unit.x)
  const by = overrideSubY ?? Math.floor(unit.y)
  // D2Client:0x6FB07903 -> D2Common.#10203 (0x6FD5CE90): fire only when crossing into a new subtile.
  if (!forceSubtileChanged && unit._spiderLayLastSubX === bx && unit._spiderLayLastSubY === by) {
    return undefined
  }
  unit._spiderLayLastSubX = bx
  unit._spiderLayLastSubY = by
  const dir8 = (((unit.direction ?? 0) + 4) >> 3) & 7
  const [dx, dy] = SPIDERLAY_REAR_OFFSETS_0x6FB078F0[dir8]!
  const rx = bx + dx
  const ry = by + dy
  // D2Client:0x6FB079F2: test town status on the rear spawn coordinate's room (falling back to world.areaId).
  const rearArea =
    world._revealedRooms.size > 0
      ? world.resolveAreaFromRevealedRooms(rx, ry) || world.areaId
      : world.areaId
  if (isTownLevel(rearArea)) return undefined
  const slvl = Math.max(1, unit.skills.get(173) ?? unit.skillLevel ?? 1)
  const m = world.spawnMissileByKey('spidergoolay', rx, ry, bx + 3 * dx, by + 3 * dy, {
    classId: 143,
    ownerType: 'monster',
    ownerId: unit.id,
    sourceSkillId: 173,
    skillLevel: slvl,
    velocity: 3,
    missileCreateFlags: 0x25,
  })
  world.pushSoundRequest({
    kind: 'sound',
    soundId: 1830, // spider_web_1
    skillId: 173,
    unitId: unit.id,
    unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
    x: unit.x,
    y: unit.y,
    local: false,
  })
  return m
}

/**
 * 1.13c `D2Common_11050` (`0x6FDA54E0`, `MonStats.txt` `MissA1`..`MissSQ`, Issue #1162):
 * Spawns the monster's mode projectile for `mode` (`4=A1`, `5=A2`, `7=C`, `8=S1`, `9=S2`, `10=S3`, `11=S4`, `14=SQ`)
 * from `(unit.x, unit.y)` toward its target.
 */
export function spawnMonsterModeMissileImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  mode = unit.mode,
  targetX?: number,
  targetY?: number,
): ClientUnit | undefined {
  if (unit.unitType !== 'monster' || unit.dead) return undefined
  const missileKey =
    getMonsterModeMissile113c(unit.classId, mode) ??
    (mode === 4 || mode === 5 ? resolveRangedAttackMissileKey113c(this, unit, mode) : undefined)
  if (!missileKey) return undefined

  let tx = targetX
  let ty = targetY
  if (
    tx === undefined ||
    ty === undefined ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    (tx === unit.x && ty === unit.y)
  ) {
    tx = undefined
    ty = undefined
    if (unit.targetUnit) {
      const tUnit = this.getUnit(unit.targetUnit.unitType, unit.targetUnit.id)
      if (tUnit && (tUnit.x !== unit.x || tUnit.y !== unit.y)) {
        tx = tUnit.x
        ty = tUnit.y
      } else if (
        (unit.targetUnit.unitType === 'player' || (unit.targetUnit.unitType as unknown) === 0) &&
        (unit.targetUnit.id === this.selfId || this.selfId === 0) &&
        (this._self.x !== unit.x || this._self.y !== unit.y)
      ) {
        tx = this._self.x
        ty = this._self.y
      }
    }
    if (
      (tx === undefined || ty === undefined) &&
      unit.targetX !== undefined &&
      unit.targetY !== undefined &&
      (unit.targetX !== 0 || unit.targetY !== 0) &&
      (unit.targetX !== unit.x || unit.targetY !== unit.y)
    ) {
      tx = unit.targetX
      ty = unit.targetY
    }
    if (
      (tx === undefined || ty === undefined) &&
      !this.isFriendlyOrNonHostileMonster(unit) &&
      (this._self.x !== 0 || this._self.y !== 0) &&
      (this._self.x !== unit.x || this._self.y !== unit.y)
    ) {
      tx = this._self.x
      ty = this._self.y
    }
    if ((tx === undefined || ty === undefined) && this.isFriendlyOrNonHostileMonster(unit)) {
      let bestHostile: ClientUnit | undefined
      let bestDist = Infinity
      for (const m of this._monsters.values()) {
        if (m.dead || m.id === unit.id || this.isFriendlyOrNonHostileMonster(m)) continue
        const d = Math.hypot(m.x - unit.x, m.y - unit.y)
        if (d > 1e-5 && d < bestDist) {
          bestDist = d
          bestHostile = m
        }
      }
      if (bestHostile) {
        tx = bestHostile.x
        ty = bestHostile.y
      }
    }
    if (tx === undefined || ty === undefined) {
      const dirAngle = (((unit.direction ?? 0) & 63) / 64) * Math.PI * 2
      tx = unit.x + Math.cos(dirAngle) * 10
      ty = unit.y + Math.sin(dirAngle) * 10
    }
  }

  unit._lastModeMissileMode = mode
  return this.spawnMissileByKey(missileKey, unit.x, unit.y, tx, ty, {
    ownerType: 'monster',
    ownerId: unit.id,
    sourceSkillId: unit.lastSkillId ?? 0,
    skillLevel: Math.max(1, unit.skillLevel ?? 1),
  })
}

/**
 * 1.13c `SKILLS_CltDo20_Strafe` (`0x6FAC5820`, `Skills.txt` #26 `Strafe`):
 * Fires 1 `cltmissilea` (`'multipleshotarrow'`) or `cltmissileb` (`'multipleshotbolt'`) at the saved target
 * `(skillParam2, skillParam3)` or next `0xA283` enemy in `aurarangecalc = 35` (or raw cursor coords when none;
 * NEVER an angular fan), decrements `skillParam1`, and rolls back `dwFrame` by `Param6 = 50%` ONLY when a hostile
 * exists in range (ascending `dwUnitId` wrap-around via `0x6FB51A50`). With 0 hostiles, fires 1 straight arrow
 * and returns `rolledBack: false`.
 */
export function stepStrafeDo0x6FAC5820(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
): { readonly missile: ClientUnit; readonly rolledBack: boolean; readonly intervalTicks: number; readonly ok: boolean } {
  const startX = caster.x
  const startY = caster.y
  const isXBow = world.isCrossbowEquipped(caster)
  const cltAb = SKILL_CLT_MISSILE_AB_113C[26]!
  const missileKey = isXBow ? cltAb.cltMissileB : cltAb.cltMissileA
  const slvl = Math.max(1, skillLevel)
  const cs = caster.castState?.skillId === 26 ? caster.castState : undefined

  let curTarget: ClientUnit | undefined
  let lastGuid = -1
  if (cs && cs.skillParam2 !== undefined && cs.skillParam3 !== undefined && cs.skillParam3 >= 0) {
    const saved = world.getUnit(unitTypeFromId(cs.skillParam2), cs.skillParam3)
    if (
      saved &&
      Math.hypot(saved.x - startX, saved.y - startY) <= 35 &&
      matchesUnitFilter0x6FB51620(world, caster, saved, 0xa283)
    ) {
      curTarget = saved
      lastGuid = saved.id
    }
  }
  if (!curTarget) {
    const first = findNextTargetByGuid0x6FB51A50(world, caster, startX, startY, 35, 0x0003, lastGuid)
    curTarget = first.target
    if (curTarget) lastGuid = curTarget.id
  }

  const aimX = curTarget ? curTarget.x : targetX
  const aimY = curTarget ? curTarget.y : targetY
  caster.faceToward(aimX, aimY, true)
  const missile = world.spawnMissileByKey(missileKey, startX, startY, aimX, aimY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 26,
    skillLevel: slvl,
  })

  if (cs) {
    const prevRem = cs.skillParam1 ?? cs.strafeTotalShots ?? 1
    const rem = Math.max(0, prevRem - 1)
    cs.skillParam1 = rem
    if (rem > 0) {
      // 0x6FAC5A45..0x6FAC5AA1: find next hostile in 35 subtiles via ascending dwUnitId wrap-around.
      // If NO hostile exists in range (`je 0x6fac5aa1`), return WITHOUT rolling back (only 1 straight arrow).
      const next = findNextTargetByGuid0x6FB51A50(world, caster, startX, startY, 35, 0x0003, lastGuid).target
      if (next) {
        caster.faceToward(next.x, next.y, true)
        cs.skillParam2 = unitTypeToId(next.unitType)
        cs.skillParam3 = next.id
        const { rolledDwFrame, intervalTicks } = computeStrafeRollbackIntervalTicks113c(
          cs.frames ?? 12,
          cs.stepSpeed256 ?? caster.animStepSpeed256 ?? 256,
        )
        cs.dwFrame = rolledDwFrame
        cs.strafeIntervalTicks = intervalTicks
        return { missile, rolledBack: true, intervalTicks, ok: true }
      }
      cs.skillParam1 = 0
      return { missile, rolledBack: false, intervalTicks: 0, ok: false }
    }
  }

  return { missile, rolledBack: false, intervalTicks: 0, ok: true }
}

/**
 * `D2Client.dll 0x6FAF13A0` (`SkillCltDoFunc[6]` `#266 Blade Fury`):
 * Clears `UNITFLAG_SKILLEND` (`0x40`), fires 1 `'bladefragment2'` at initial height `Z = 15 px` when
 * `nParam1 <= 0` and resets `nParam1 = 5` (prgcalc1 = Param4 = 5 cooldown ticks -> 1 blade every 6 frames),
 * else decrements `nParam1`. Rewinds frame to `seqinput - 1 = 11` (`dwFrameRemain = 0x800`) while
 * `STATE_INFERNO (12)` is active.
 */
export function stepBladeFuryDo0x6FAF13A0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean {
  clearUnitSkSrvDoFuncFlag0x40_113c(world, caster)
  const rem = caster.bladeFuryCooldownParam1 ?? caster.castState?.skillParam1 ?? 0
  if (rem <= 0) {
    const startX = caster.x
    const startY = caster.y
    const dx = targetX - startX
    const dy = targetY - startY
    const baseAngle = dx === 0 && dy === 0 ? ((caster.direction & 63) / 64) * Math.PI * 2 : Math.atan2(dy, dx)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 20 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 20 : targetY
    world.spawnMissileByKey('bladefragment2', startX, startY, tx, ty, {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: 266,
      skillLevel: Math.max(1, skillLevel),
      altitude: 15,
    })
    caster.bladeFuryCooldownParam1 = 5
    if (caster.castState?.skillId === 266) {
      caster.castState.skillParam1 = 5
    }
  } else {
    caster.bladeFuryCooldownParam1 = rem - 1
    if (caster.castState?.skillId === 266) {
      caster.castState.skillParam1 = rem - 1
    }
  }
  if (caster.states.has(12) && caster.castState?.skillId === 266) {
    caster.castState.dwFrame = 11 << 8
    caster.castState.dwFrameRemain = 0x800
  }
  return true
}
