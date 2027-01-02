/**
 * Monster and sub-skill spawn handlers (part A).
 */
import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { CLTDO25_RING_X_113C, CLTDO25_RING_Y_113C } from '../../../common/skills/cltdo25-ring-113c.ts'
import { getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import type { ClientUnit } from '../client-unit.ts'
import { CLT_RING16_DX_113C, CLT_RING16_DY_113C } from '../nec-poison-bone-113c.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import {
  checkMissileSpawnCollision0x6FB51410,
  checkStationarySpawnRange0x6FB51540,
  facingFallbackCoordinates0x6FB50B30,
  resolveBowArrowModifier0x6FDA0D40,
  resolveExplicitTargetUnit0x6FB55F70,
  spawnScatteredDiagonalMissiles0x6FB52380,
} from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { spawnCltDo56DiabLightTick113c } from './channeled-skills.ts'
import {
  computeCltDo60DesertTurretShots113c,
  spawnCltDo48AndrialSprayStep0x6FB073A0,
  spawnHellMeteorCltSt44_113c,
} from './monster-skills.ts'
import { faceUnitToward0x6FD852F0, setUnitSkSrvDoFuncFlag0x40_113c } from './skill-helpers.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'

function spawnSkills_183_202_336(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  // 1.13c SkillCltDoFunc[66] (0x6FB08790, Skills.txt #183 MissileSkill1, #202 HireableMissile, #336 RogueMissile):
  // 1) Sets caster.flags |= 0x40 (UNITFLAG_SKSRVDOFUNC).
  // 2) Queries D2Common.#10709 (0x6FDA0D40): if missileId > 0 && missileId !== 31 (Bolt) -> spawns that
  //    arrow-modifier override (magicarrow #27 / explodingarrow #41) directly with slvl = overrideSkillLevel.
  // 3) Otherwise spawns Skills.txt cltmissilea (#336 -> 'rogue1' #120; #183 & #202 have empty cltmissilea -> 0 missiles).
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const bowMod = resolveBowArrowModifier0x6FDA0D40(this, caster)
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  if (bowMod && bowMod.isModifierOverride) {
    this.spawnMissileByKey(bowMod.missileKey, startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: bowMod.overrideSkillLevel ?? skillLevel,
    })
    return true
  }
  const cltMissileA = skillId === 336 ? 'rogue1' : ''
  if (cltMissileA === '') {
    return false
  }
  this.spawnMissileByKey(cltMissileA, startX, startY, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  return true
}

function spawnSkill179(): boolean | void {
  // 1.13c Skills.txt #179 ZakarumHeal (SrvDoFunc=94 @ 0x6FC29AF0, cltdofunc=empty, castoverlay='healing', tgtoverlay='receiving'):
  // spawns 0 missiles; tgtoverlay is attached by the client Do tail (0x6FB52EA4, runSkillDoTargetTail113c).
  return
}

function spawnSkill335(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // #335 DoomKnightMissile (Oblivion Knight), SkillCltDoFunc[94] SKILLS_CltDo94_DoomKnightMissile (0x6FB08990):
  // fires cltmissilea + element, element = monster S3 component [pMonsterData+0x0e] (compVariants[10]).
  // 0x6FB089E2..0x6FB089F7 defaults to 0 (`xor cl, cl`) when non-monster or missing component data;
  // out-of-range offsets return cleanly (0x6FB089FE..0x6FB08A66) without throwing.
  const rawElement = caster.unitType === 'monster' ? caster.compVariants?.[10] : 0
  const element = rawElement === undefined ? 0 : rawElement
  if (!Number.isInteger(element) || element < 0 || element > 3) {
    return
  }
  this.spawnMissileByKey(`undeadmissile${String(element + 1)}`, startX, startY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  return
}

function spawnSkill338(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // #338 NecromageMissile (Skeletal Mage), SkillCltDoFunc[95] SKILLS_CltDo95_NecromageMissile (0x6FB088B0):
  // fires cltmissilea + element, element = monster S4 component [pMonsterData+0x0f] (compVariants[11]).
  // 0x6FB08902..0x6FB08917 defaults to 0 (`xor cl, cl`) when non-monster or missing component data;
  // out-of-range offsets return cleanly (0x6FB0891E..0x6FB08986) without throwing.
  const rawElement = caster.unitType === 'monster' ? caster.compVariants?.[11] : 0
  const element = rawElement === undefined ? 0 : rawElement
  if (!Number.isInteger(element) || element < 0 || element > 3) {
    return
  }
  this.spawnMissileByKey(`necromage${String(element + 1)}`, startX, startY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  return
}

function spawnSkill193(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
  _isSecondHand: boolean,
  pathTargetX: number,
  pathTargetY: number,
): boolean | void {
  // 1.13c Skills.txt #193 DiabLight (cltstfunc=40 @ 0x6FB06930, cltdofunc=56 @ 0x6FB08B80, Issue #1174):
  // Spawns 1 'diablight' (#172, Pierce=1, Param2=30) per channeled frame after cadence gate & target refresh.
  return spawnCltDo56DiabLightTick113c(this, caster, pathTargetX, pathTargetY, skillLevel) !== undefined
}

function spawnSkill164(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // 1.13c Skills.txt #164 AndrialSpray (cltstfunc=34 @ 0x6FB07120, cltdofunc=48 @ 0x6FB073A0):
  // Fires ONLY 1 'andarielspray' bolt per sequence event frame (step = clamp(curFrame - 4, 0, 8), sweeping
  // across 9 sequence frames), spawned AT CASTER (caster.x, caster.y) with rounded dir8 = ((dir64 + 4) >> 3) & 7.
  const cs = caster.castState?.skillId === 164 ? caster.castState : undefined
  const curFrame = cs?.dwFrame !== undefined ? cs.dwFrame >> 8 : 4
  const step =
    cs?.andarialSprayStep !== undefined
      ? Number(cs.andarialSprayStep)
      : Math.max(0, Math.min(8, curFrame - 4))
  spawnCltDo48AndrialSprayStep0x6FB073A0(this, caster, targetX, targetY, skillLevel, step)
  if (cs) {
    cs.andarialSprayStep = step + 1
  }
  return true
}

function spawnSkill192(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #192 PrimePoisonNova (cltdofunc=55 @ 0x6FB081F0):
  // Ring 1 (8 even entries) uses rawVelocity = Param1 << 6 (2 << 6 = 128);
  // Ring 2 (8 odd entries) uses rawVelocity = Param2 << 6 (4 << 6 = 256) (NOT << 7!);
  // Missiles.txt #220 'primepoisoncloud' has Pierce empty (do NOT force pierce: true).
  const slvl = Math.max(1, skillLevel)
  const subLoops = Math.max(0, slvl - 1)
  const sx = Math.floor(startX)
  const sy = Math.floor(startY)
  for (let i = 0; i < 16; i += 2) {
    const rx = CLT_RING16_DX_113C[i]!
    const ry = CLT_RING16_DY_113C[i]!
    this.spawnMissileByKey('primepoisoncloud', sx, sy, sx + rx, sy + ry, {
      classId: 220,
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      rawVelocity: 2 << 6,
      ...(subLoops > 0 ? { subLoopCount: subLoops } : {}),
    })
  }
  for (let i = 1; i < 16; i += 2) {
    const rx = CLT_RING16_DX_113C[i]!
    const ry = CLT_RING16_DY_113C[i]!
    this.spawnMissileByKey('primepoisoncloud', sx, sy, sx + rx, sy + ry, {
      classId: 220,
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      rawVelocity: 4 << 6,
      ...(subLoops > 0 ? { subLoopCount: subLoops } : {}),
    })
  }
  return true
}

function spawnSkill203(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #203 DesertTurret (cltdofunc=60 @ 0x6FB07D50, calc1=3):
  // Returns false when dx === 0 && dy === 0; uses / 6 spawn origin offset; does NOT force alwaysExplode.
  const shots = computeCltDo60DesertTurretShots113c(startX, startY, targetX, targetY, 3)
  if (shots.length === 0) {
    return false
  }
  for (const shot of shots) {
    this.spawnMissileByKey('desertfireball', shot.sx, shot.sy, shot.tx, shot.ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
  }
  return true
}

function spawnSkill204(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #204 ArcaneTower (cltdofunc=61 @ 0x6FB07BB0):
  // Requires confirmed explicit target unit (0x6FB55F70, returns false if NULL);
  // D2Trajectory 11-bit fixed-point Z: posZ = 0x3C000 >> 11 = 120 px, velZ = -0x3000 >> 11 = -6 px/tick,
  // trajectoryFlags = 8 ((flags & ~1) | 8; flags &= ~0x20).
  const confirmedTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!confirmedTarget) {
    return false
  }
  const zAlt = 0x3c000 >> TRAJ_FIXED_SHIFT // 120
  const zStep = 0x3000 >> TRAJ_FIXED_SHIFT // 6
  for (let i = 0; i < 64; i++) {
    const rx = CLTDO25_RING_X_113C[i]!
    const ry = CLTDO25_RING_Y_113C[i]!
    this.spawnMissileByKey('lightningtowernova', startX, startY, startX + rx, startY + ry, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      altitude: zAlt,
      verticalDescentPerTick: zStep,
      trajectoryFlags: 8,
    })
  }
  return true
}

function spawnSkill177(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #177 FetishAura (cltdofunc=53 @ 0x6FB084D0 -> 0x6FB66D40):
  // aurarangecalc = ln12 (P1=10, P2=50) -> radius = max(1, auraRange - 6) = max(1, 4 + 50*(slvl-1));
  // scans full disk dx^2 + dy^2 <= radius^2 (checking room validity when revealedRooms present) and spawns
  // 'curseeffectred' (#142) with 1 / cltcalc1 (1/3) probability per tile and randomized initialFrame.
  const slvl = Math.max(1, skillLevel)
  const auraRange = 10 + 50 * (slvl - 1)
  const radius = Math.max(1, Math.min(64, auraRange - 6))
  const rSq = radius * radius
  const baseX = Math.floor(targetX)
  const baseY = Math.floor(targetY)
  const checkRooms = this._revealedRooms.size > 0
  const animLen = Math.max(1, getMissileTxtData('curseeffectred').animLen || 12)
  for (let oy = -radius; oy <= radius; oy++) {
    for (let ox = -radius; ox <= radius; ox++) {
      if (ox * ox + oy * oy > rSq) continue
      const cx = baseX + ox
      const cy = baseY + oy
      if (checkRooms && this.resolveAreaFromRevealedRooms(cx, cy) <= 0) continue
      if (SEED_RollLimitedRandomNumber(caster.seed, 3) !== 0) continue
      const initFrame = SEED_RollLimitedRandomNumber(caster.seed, animLen)
      const m = this.spawnMissileByKey('curseeffectred', cx, cy, cx, cy, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: slvl,
        initialFrame: initFrame,
      })
      m.vx = 0
      m.vy = 0
    }
  }
  return true
}

function spawnSkill213(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // 1.13c Skills.txt #213 HellMeteor (cltstfunc=44 @ 0x6FB07540, cltdofunc=empty, Issue #1172):
  // When spawnMissilesForSkill is invoked directly without applySkillCastToUnit, run cltstfunc=44 here.
  if (!(caster.castState?.skillId === 213 && caster.castState.cltSt44Spawned)) {
    spawnHellMeteorCltSt44_113c(this, caster, targetX, targetY, skillLevel)
  }
  return
}

function spawnSkill205(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #205 MonBlizzard (1.13c SkillCltDoFunc[28] 0x6FB23DF0, cltmissilea='monblizcenter' #106):
  // Enforces 0x6FB51410 & 0x6FB51540; Range=25, LevRange=15 -> lifetime = 25 + 15 * slvl (0x6FB63417).
  const mRow = getMissileTxtData('monblizcenter')
  if (
    !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
    !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
  ) {
    return false
  }
  const slvl = Math.max(1, skillLevel)
  const maxTicks = 25 + 15 * slvl
  this.spawnMissileByKey('monblizcenter', targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
    maxTicks,
  })
  return true
}

function spawnSkill214(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #214 RegurgitatorEat (cltdofunc=63 @ 0x6FB08A70 -> 0x6FB52380):
  // Spawns AT CASTER (caster.x, caster.y) with exact counts 1 'corpseexplosion' (radius=2) and
  // 5 'bigblood1' (radius=4, full Missiles.txt Range=128); NEVER mutates STATE_CORPSE_NODRAW (104) locally!
  spawnScatteredDiagonalMissiles0x6FB52380(
    this,
    caster,
    'corpseexplosion',
    1,
    2,
    startX,
    startY,
    214,
    skillLevel,
  )
  spawnScatteredDiagonalMissiles0x6FB52380(
    this,
    caster,
    'bigblood1',
    5,
    4,
    startX,
    startY,
    214,
    skillLevel,
  )
  return true
}

// Assassin Trap Monster Sub-Skills (fired by sentry monsters during their AI attack ticks):
// #306 BoltSentry is handled by CltDoFunc 23 (section 2a); #313 sentry lightning & #324 death sentry ltng
// are handled by LINEAR_SKILL_MISSILES (section 1). Here: #281 Wake Of Destruction Sentry, #311 mon inferno sentry, #312 mon death sentry.

function spawnSkill281(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  // 1.13c Skills.txt #281 'Wake Of Destruction Sentry' (SrvDoFunc=125 @ 0x6FC2D680, CltDoFunc=70 @ 0x6FB75A80, Issue #1188):
  // Spawns cltmissilea = 'wake of destruction maker' (#517, Range=25, LevRange=2, Vel=10, pCltDoFunc=52 @ 0x6FB672D0)
  // and records perpendicular vector (-dy, dx) (`InitSteps = -dy`, `InitDrift = dx`) for V-wave wing emission.
  const slvl = Math.max(1, skillLevel)
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  const mdx = tx - startX
  const mdy = ty - startY
  const maker = this.spawnMissileByKey('wake of destruction maker', startX, startY, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: 281,
    skillLevel: slvl,
    maxTicks: 25 + 2 * (slvl - 1),
  })
  maker.cltCountdown = Math.round(-mdy)
  maker.cltCountdownY = Math.round(mdx)
  maker.perpDx = -mdy
  maker.perpDy = mdx
  return
}

function spawnSkill318(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  // 1.13c Skills.txt #318 'Baal Cold Missiles' (SrvDoFunc=139 @ 0x6FC2D620, CltDoFunc=81 @ 0x6FB74C10, Issue #1196):
  // Spawns cltmissilea = 'baal cold maker' (#589, Range=50, Vel=20, pCltDoFunc=52 @ 0x6FB672D0)
  // and records perpendicular vector (-dy, dx) in TargetX/TargetY for V-wave wing emission
  // of CltSubMissile1 = 'baal cold trail' (#590, Range=20, Vel=13).
  const slvl = Math.max(1, skillLevel)
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  const mdx = tx - startX
  const mdy = ty - startY
  const maker = this.spawnMissileByKey('baal cold maker', startX, startY, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: 318,
    skillLevel: slvl,
    maxTicks: 50,
  })
  maker.cltCountdown = Math.round(-mdy)
  maker.cltCountdownY = Math.round(mdx)
  maker.perpDx = -mdy
  maker.perpDy = mdx
  return
}

function spawnSkill172(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #172 'GargoyleTrap' (CltDoFunc=51 @ 0x6FB085C0):
  // 1) Confirmed target unit gate (0x6FB55F70, returns false if NULL).
  // 2) Minor-axis +/-4 subtile clamp on target delta.
  // 3) Spawn origin offset (cx + trunc(dx/6) - 1, cy + trunc(dy/6) - 1).
  // 4) 4-way turret facing snap via 0x6FB85C90 -> {0x31, 0x1f, 0x11, 0x00}.
  const confirmedTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!confirmedTarget) {
    return false
  }
  const slvl = Math.max(1, skillLevel)
  const cx = Math.floor(startX)
  const cy = Math.floor(startY)
  let gdx = Math.floor(confirmedTarget.x) - cx
  let gdy = Math.floor(confirmedTarget.y) - cy
  if (Math.abs(gdx) >= Math.abs(gdy)) {
    gdy = Math.max(-4, Math.min(4, gdy))
  } else {
    gdx = Math.max(-4, Math.min(4, gdx))
  }
  const sx = cx + Math.trunc(gdx / 6) - 1
  const sy = cy + Math.trunc(gdy / 6) - 1
  const rawDir64 = dir64FromPoints(cx, cy, cx + gdx, cy + gdy, caster.direction ?? 0) & 63
  const bucket =
    rawDir64 <= 8 || rawDir64 >= 57
      ? 0
      : rawDir64 <= 24
        ? 1
        : rawDir64 <= 40
          ? 2
          : 3
  const GARGOYLE_DIRS_0x6FB85C8C = [0x31, 0x1f, 0x11, 0x00] as const
  caster.setDirection(GARGOYLE_DIRS_0x6FB85C8C[bucket]!)
  const m = this.spawnMissileByKey('shafire3', sx, sy, sx + gdx, sy + gdy, {
    ownerType,
    ownerId,
    sourceSkillId: 172,
    skillLevel: slvl,
    pierce: true,
  })
  m.explosionMissile = 'shamanexp'
  return true
}

function spawnSkill196(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
  _isSecondHand: boolean,
  pathTargetX: number,
  pathTargetY: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #196 'FingerMageSpider' (SrvDoFunc=107, CltDoFunc=57 @ 0x6FB08070, Issue #1193):
  // 1) Sets caster dwFlags |= 0x40 (UNITFLAG_SKSRVDOFUNC, 0x6FB080EB).
  // 2) Evaluates calc1 = 'lvl-1' into [params+0x34] (subLoopCount; unused for range since dwFlags=0x3 lacks 0x8 & SubLoop=0).
  // 3) Checks confirmed target via 0x6FB55F70 (0x6FB08148): when non-NULL turns caster toward it via
  //    D2Common.#10739 (bInstant=0, 0x6FB08169) and aims at target's (x, y); else aims at raw path target
  //    (#10983/#10764, 0x6FB0818D) without turning caster. params.pTarget stays NULL (no synthetic homingTarget on spawn;
  //    MissCltDo[15] 0x6FB68C64 resolves owner's 0x6FB55F70 target at repath ticks).
  // 4) Stores slvl into missile TargetX via D2Common.#10637 (0x6FB081D0 -> m.cltCountdown).
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const slvl = Math.max(0, Math.trunc(skillLevel))
  const ix = Math.floor(startX)
  const iy = Math.floor(startY)
  const target = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  let rawAimX: number
  let rawAimY: number
  if (target !== undefined) {
    rawAimX = Math.floor(target.x)
    rawAimY = Math.floor(target.y)
    faceUnitToward0x6FD852F0(this, caster, rawAimX, rawAimY)
  } else {
    rawAimX = Math.floor(pathTargetX)
    rawAimY = Math.floor(pathTargetY)
  }
  const aim =
    rawAimX === ix && rawAimY === iy
      ? facingFallbackCoordinates0x6FB50B30(caster)
      : { x: rawAimX, y: rawAimY }
  const m = this.spawnMissileByKey('fingermagespider', ix, iy, aim.x, aim.y, {
    ownerType,
    ownerId,
    sourceSkillId: 196,
    skillLevel: slvl,
    missileCreateFlags: 0x3,
    subLoopCount: slvl - 1,
  })
  if (!m.aborted) {
    m.spiderTrailActive = true
    m.cltCountdown = slvl
  }
  return true
}

function spawnSkill197(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  // 1.13c Skills.txt #197 'DiabWall' (SrvDoFunc=108, CltDoFunc=58 @ 0x6FB07F60 + CltInit 0x6FB06D00, Issue #1194):
  // Spawns calc1 = lvl instances of cltmissilea = 'diabwallmaker' (#179, Vel=20, Range=80 clamped to 77,
  // PATHTYPE_CHARGEDBOLT, pCltDoFunc=16 @ 0x6FB68AA0 -> spawns CltSubMissile1 = 'diabwall' #180 on each sub-tile step).
  const slvl = Math.max(1, skillLevel)
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  for (let i = 0; i < slvl; i++) {
    this.spawnMissileByKey('diabwallmaker', startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: 197,
      skillLevel: slvl,
      jitterIndex: i,
    })
  }
  return
}

export function registerMonsterASkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  registerSkillIds(map, [183, 202, 336], spawnSkills_183_202_336)
  map.set(179, spawnSkill179)
  map.set(335, spawnSkill335)
  map.set(338, spawnSkill338)
  map.set(193, spawnSkill193)
  map.set(164, spawnSkill164)
  map.set(192, spawnSkill192)
  map.set(203, spawnSkill203)
  map.set(204, spawnSkill204)
  map.set(177, spawnSkill177)
  map.set(213, spawnSkill213)
  map.set(205, spawnSkill205)
  map.set(214, spawnSkill214)
  map.set(281, spawnSkill281)
  map.set(318, spawnSkill318)
  map.set(172, spawnSkill172)
  map.set(196, spawnSkill196)
  map.set(197, spawnSkill197)
}
