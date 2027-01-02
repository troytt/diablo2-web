/**
 * Shared skill-spawn handler types, registration helper, linear missile fallback, and cross-class skill spawners.
 */
import {
  isThrowingPotionType0x6FD730F0,
  resolveItemMissileTypeId0x6FD72F50,
} from '../../../common/items/active-weapon-113c.ts'
import { resolveMissileNameById113c } from '../../../common/skills/weapon-combat-meta.ts'
import { chainLightningHits113c } from '../chain-lightning-clthit16-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { lobFrames } from '../missile-lob-113c.ts'
import { computeCltDo17FanAimPoints113c } from '../nec-poison-bone-113c.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import {
  facingFallbackCoordinates0x6FB50B30,
  resolveActivePlayerWeapon0x6FD81B90,
  resolveBowArrowModifier0x6FDA0D40,
  resolveOwnerBaseSkillLevel113c,
  resolveSkillTargetCoordinates0x6FB51340,
} from '../skill-targeting-113c.ts'
import {
  type ClientWorldInternal,
  getMonsterModeMissile113c,
  LINEAR_SKILL_MISSILES,
} from '../world-skill-state-tables.ts'
import { setUnitSkSrvDoFuncFlag0x40_113c } from './skill-helpers.ts'

export type SkillSpawnHandler = (
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
  isSecondHand: boolean,
  pathTargetX: number,
  pathTargetY: number,
) => boolean | void

export function registerSkillIds(
  map: Map<number, SkillSpawnHandler>,
  ids: readonly number[],
  handler: SkillSpawnHandler,
): void {
  for (const id of ids) {
    map.set(id, handler)
  }
}

// Basic attack (monster & player) and throw (skill 5).
function spawnBasicAttackOrThrow(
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

  if (caster.unitType === 'monster' && skillId === 0) {
    // 1.13c D2Common_11050 (0x6FDA54E0) / SkillCltDoFunc[1] (0x6FB52230 -> D2Common.#10709 0x6FDA0D40):
    const bowMod = resolveBowArrowModifier0x6FDA0D40(this, caster)
    const modeMissileKey =
      (bowMod?.isModifierOverride ? bowMod.missileKey : undefined) ??
      getMonsterModeMissile113c(caster.classId, caster.mode) ??
      getMonsterModeMissile113c(caster.classId, 4) ??
      bowMod?.missileKey
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    if (modeMissileKey) {
      const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
      const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
      caster._lastModeMissileMode = caster.mode
      this.spawnMissileByKey(modeMissileKey, startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: 0,
        skillLevel: bowMod?.overrideSkillLevel ?? skillLevel,
      })
    }
    return true
  }

  if (caster.unitType === 'player' && (skillId === 0 || skillId === 5)) {
    // 1.13c SkillCltDoFunc[1] (0x6FB52230 -> D2Common.#10709 0x6FDA0D40):
    // ORs UNITFLAG_SKSRVDOFUNC (0x40), resolves active-slot bow/crossbow projectile including
    // stat 157 (item_magicarrow -> magicarrow #27, slvl=statVal) and stat 158 (item_explosivearrow -> explodingarrow #41, slvl=statVal).
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const bowMod = resolveBowArrowModifier0x6FDA0D40(this, caster)
    if (bowMod) {
      const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
      const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
      this.spawnMissileByKey(bowMod.missileKey, startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: bowMod.overrideSkillLevel ?? skillLevel,
      })
    }
    return true
  }
}

function spawnSkill3(): boolean | void {
  // #3 Unsummon: cltstfunc 3 (0x6FB51110) only validates the targeted own pet and cltdofunc is 0. The pet is
  // despawned by the server (SKILLS_SrvDo004_Unsummon -> S2C UnitRemove / 0x7A action 0), never client-side.
  return
}

// 1. Single-bolt linear projectiles
// Skills 2/4 (Throw / Left Hand Throw — CltDoFunc[2] @ 0x6FB52F60):
// - ORs UNITFLAG_SKSRVDOFUNC (0x40) first (0x6FB52F6E);
// - weapon = D2Common.#10641(unit, 0): NULL -> return 0 without spawning (0x6FB52F81);
// - missile = D2Common.#10321(weapon) (Items.txt `missiletype`);
// - item type == 0x26 (`tpot`, #11088): lob through 0x6FB69A80 at the 0x6FB51340 coordinates, slvl pushed as
//   the constant 1 (0x6FB52FB8); otherwise 0x6FB515C0(unit, missile, skillId, 1) (0x6FB52FD8), which spawns
//   nothing when either 0x6FB51340 coordinate is 0. Returns 1 in both cases.

function spawnSkills_2_4(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const weapon = resolveActivePlayerWeapon0x6FD81B90(this, caster, skillId)
  if (!weapon) return false
  const missileId = resolveItemMissileTypeId0x6FD72F50(weapon)
  const key = missileId > 0 ? resolveMissileNameById113c(missileId) : null
  if (key) {
    const isTpot = isThrowingPotionType0x6FD730F0(weapon)
    this.spawnMissileByKey(key, startX, startY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: 1,
      ...(isTpot ? { lob: true, lobClampRange: true, lobHeight: 0x1e } : {}),
    })
  }
  return true
}

function spawnSkills_22_93_211(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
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
  // 1.13c SkillCltDoFunc[18] (D2Client.dll 0x6FAC5C40): #22 Guided Arrow, #93 Bone Spirit, #211 MonBoneSpirit.
  // - Sets UNITFLAG_SKSRVDOFUNC (0x40) on caster (0x6FAC5C80).
  // - Resolves target coords via 0x6FB51340 and explicit target via 0x6FB55F70 (no dead filter here;
  //   MissCltDo[7] 0x6FB62EB0 checks liveness/hostility per tick).
  // - flags = 0x20 when lockedTarget != NULL, else 0x420 (0x6FB6359C flight-time range via D2Common.#10080
  //   octagonal distance clamped 0 -> 1, without altering vx/vy or inventing a 10-subtile cast-on-self offset).
  // - Stores TargetX (#10637) = lockedTarget ? 1 : 2 and TargetY (#10019) = ((s16)(ty - cy) << 16) + (s16)(tx - cx)
  //   (exact `movsx; shl 16; add` at 0x6FAC5D65..0x6FAC5D6E). Skips both if 0x6FB630F0 aborted (returns true).
  const missileKey = skillId === 22 ? 'guidedarrow' : skillId === 93 ? 'bonespirit' : 'monbonespirit'
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
  const lockedTarget = aim.target
  const createFlags = lockedTarget !== undefined ? 0x20 : 0x420
  const sameTileTarget =
    lockedTarget !== undefined &&
    lockedTarget !== caster &&
    Math.floor(lockedTarget.x) === Math.floor(startX) &&
    Math.floor(lockedTarget.y) === Math.floor(startY)
  const facingFallback = sameTileTarget ? facingFallbackCoordinates0x6FB50B30(caster) : undefined
  const spawnTargetX = facingFallback !== undefined ? facingFallback.x : aim.x
  const spawnTargetY = facingFallback !== undefined ? facingFallback.y : aim.y
  const mUnit = this.spawnMissileByKey(missileKey, startX, startY, spawnTargetX, spawnTargetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    missileCreateFlags: createFlags,
    lobClampRange: false,
    ...(lockedTarget !== undefined && !sameTileTarget
      ? { targetUnit: { unitType: lockedTarget.unitType, id: lockedTarget.id } }
      : {}),
  })
  if (mUnit.aborted === true) {
    return true
  }
  if (lockedTarget !== undefined) {
    mUnit.cltCountdown = 1
  } else {
    mUnit.homingTarget = undefined
    mUnit.cltCountdown = 2
    const dwVel = mUnit.dwVelocity ?? 0
    if (dwVel > 0) {
      const octDist = d2OctagonalDistance0x6FDCF5E0(
        Math.floor(startX),
        Math.floor(startY),
        Math.floor(mUnit.targetX ?? spawnTargetX),
        Math.floor(mUnit.targetY ?? spawnTargetY),
      )
      mUnit.maxTicks = lobFrames(octDist, dwVel)
    }
  }
  const dx16 = ((Math.trunc(aim.x) - Math.trunc(startX)) << 16) >> 16
  const dy16 = ((Math.trunc(aim.y) - Math.trunc(startY)) << 16) >> 16
  mUnit.cltCountdownY = ((dy16 << 16) + dx16) | 0
  return true
}

// 2a. CltDoFunc 23 Charged Bolt family (#38 Charged Bolt, #186 PrimeBolt, #306 BoltSentry, #322 ImpBolt, Issue #1164):
// 1.13c srvdofunc[17] (0x6FC63B60) / cltdofunc[23] (0x6FB24AC0) spawns all bolts at the caster position aiming at
// the exact same target coordinates; divergence comes from PATHTYPE_CHARGEDBOLT (0x6FDB6AA0) random-walk waypoints.

function spawnSkills_38_186_306_322(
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
  let missileKey = 'chargedbolt'
  let count = Math.min(24, 2 + Math.max(1, skillLevel))
  if (skillId === 186) {
    // Skills.txt #186 PrimeBolt: cltmissilea=chargedbolt, calc1=lvl+2
    missileKey = 'chargedbolt'
    count = Math.max(1, skillLevel) + 2
  } else if (skillId === 306) {
    // Skills.txt #306 BoltSentry (0x6FB24AC0): cltmissilea=sentrychargedbolt,
    // calc1 = ln12 + skill('Shock Field'.blvl)/3 (Param1=5, Param2=0); never reads ItemStatCost stat 256!
    const shockWebBlvl = resolveOwnerBaseSkillLevel113c(this, caster, 256)
    missileKey = 'sentrychargedbolt'
    count = 5 + Math.floor(shockWebBlvl / 3)
  } else if (skillId === 322) {
    // Skills.txt #322 ImpBolt: cltmissilea='imp charged bolt', calc1=lvl+2
    missileKey = 'imp charged bolt'
    count = Math.max(1, skillLevel) + 2
  }
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 20 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 20 : targetY
  for (let i = 0; i < count; i++) {
    // 0x6FB24AC0 -> 0x6FB23B60: 0-based nInitArgs = 0..count-1 (lowSeed = pathTargetX + i).
    this.spawnMissileByKey(missileKey, startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      jitterIndex: i,
    })
  }
  return true
}

// 2b. SkillCltDoFunc[17] (0x6FAC5DA0) perpendicular fan family:
// #12 Multiple Shot (calc1=min(24,ln12), calc2=1), #67 Teeth (calc1=min(24,ln12), calc2=0),
// #191 PrimePoisonball (cltmissilea='poisonball', calc1=3, calc2=1), #243 Shock Wave (cltmissilea='shockwave', calc1=5, calc2=0).

function spawnSkills_67_12_191_243(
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
  const missileKey =
    skillId === 67
      ? 'teeth'
      : skillId === 191
        ? 'poisonball'
        : skillId === 243
          ? 'shockwave'
          : this.isCrossbowEquipped(caster)
            ? 'multipleshotbolt'
            : 'multipleshotarrow'
  const count =
    skillId === 191
      ? 3
      : skillId === 243
        ? 5
        : Math.min(24, 1 + Math.max(1, skillLevel))
  // 0x6FAC5EF6..0x6FAC5F1D -> 0x6FB6348F (flags |= 0x800): activateOverride = eval(calc2).
  const activateOverride = skillId === 12 || skillId === 191 ? 1 : 0
  for (const aim of computeCltDo17FanAimPoints113c(startX, startY, targetX, targetY, count)) {
    this.spawnMissileByKey(missileKey, startX, startY, aim.x, aim.y, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      activateOverride,
      ...(skillId === 243 ? { pierce: true } : {}),
    })
  }
  return true
}

export function trySpawnLinearSkillMissile(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  const linear = LINEAR_SKILL_MISSILES[skillId]
  if (!linear) return false
  const destX = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const destY = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  const srcSkillId = skillId === 313 ? 271 : skillId === 324 ? 276 : skillId
  const mUnit = this.spawnMissileByKey(linear.key, startX, startY, destX, destY, {
    ownerType,
    ownerId,
    sourceSkillId: srcSkillId,
    skillLevel,
    pierce: linear.pierce,
  })
  if (skillId === 53) {
    // SkillCltDoFunc[27] (0x6fb23e80): #10637(missile, calc1) = bounce count read by MissCltHitFunc[16].
    mUnit.cltCountdown = chainLightningHits113c(skillLevel)
  }
  if (skillId === 16 || skillId === 342) {
    mUnit.explosionMissile = 'explodingarrowexp'
    mUnit.alwaysExplode = true
  } else if (skillId === 27 || skillId === 31 || skillId === 343) {
    mUnit.alwaysExplode = true
  } else if (skillId === 25) {
    mUnit.alwaysExplode = true
  }
  return true
}

export function registerSharedSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  registerSkillIds(map, [0, 5], spawnBasicAttackOrThrow)
  map.set(3, spawnSkill3)
  registerSkillIds(map, [2, 4], spawnSkills_2_4)
  registerSkillIds(map, [22, 93, 211], spawnSkills_22_93_211)
  registerSkillIds(map, [38, 186, 306, 322], spawnSkills_38_186_306_322)
  registerSkillIds(map, [67, 12, 191, 243], spawnSkills_67_12_191_243)
}
