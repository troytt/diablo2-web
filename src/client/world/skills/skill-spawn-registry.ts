/**
 * Skill spawn handler registry and `spawnMissilesForSkillImpl` dispatcher.
 */
import { cltDo25Velocity113c, getCltDo25Skill113c } from '../../../common/skills/cltdo25-ring-113c.ts'
import { getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import type { ClientUnit } from '../client-unit.ts'
import { skillTargetOrFacing0x6FB51340 } from '../skill-targeting-113c.ts'
import {
  type ClientWorldInternal,
  CURSE_CLT_MISSILE_A,
  CURSE_SKILL_STATES,
} from '../world-skill-state-tables.ts'
import { CLT_DO54_INFERNO_113C, spawnCltDo54InfernoTick113c } from './channeled-skills.ts'
import { spawnCltDo25Ring113c } from './missile-factory.ts'
import { CLT_DO73_74_TELEPORT_113C, CLT_ST47_CATAPULT_BALL_113C } from './monster-skills.ts'
import {
  CLT_DO32_CORPSE_EXPLOSION_113C,
  CLT_ST19_MISSILE_C_113C,
  CLTDO25_WARCRY_SKILLS,
  spawnBoneCastOffset0x6FB78980,
} from './skill-helpers.ts'
import {
  registerSharedSkillSpawners,
  type SkillSpawnHandler,
  trySpawnLinearSkillMissile,
} from './skill-spawn-shared.ts'
import { registerAmazonSkillSpawners } from './spawn-amazon.ts'
import { registerAssassinSkillSpawners } from './spawn-assassin.ts'
import { registerBarDruSkillSpawners } from './spawn-bar-dru.ts'
import { registerMonsterASkillSpawners } from './spawn-monster-a.ts'
import {
  registerMonsterBSkillSpawners,
  spawnCltDo73Teleport,
  spawnCltSt47CatapultBall,
} from './spawn-monster-b.ts'
import { registerNecPalSkillSpawners, spawnCltDo32CorpseExplosion, spawnCurseSkill } from './spawn-nec-pal.ts'
import { registerSorcSkillSpawners } from './spawn-sorc.ts'

const SKILL_SPAWN_HANDLERS = new Map<number, SkillSpawnHandler>()
registerSharedSkillSpawners(SKILL_SPAWN_HANDLERS)
registerAmazonSkillSpawners(SKILL_SPAWN_HANDLERS)
registerSorcSkillSpawners(SKILL_SPAWN_HANDLERS)
registerNecPalSkillSpawners(SKILL_SPAWN_HANDLERS)
registerBarDruSkillSpawners(SKILL_SPAWN_HANDLERS)
registerAssassinSkillSpawners(SKILL_SPAWN_HANDLERS)
registerMonsterASkillSpawners(SKILL_SPAWN_HANDLERS)
registerMonsterBSkillSpawners(SKILL_SPAWN_HANDLERS)

export function spawnMissilesForSkillImpl(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel = 1,
  isSecondHand = false,
): boolean | void {
  // D2Client.dll 0x6FB51340 (0x6FB513EB..0x6FB513FB): a target with EITHER coordinate 0 is replaced by the
  // facing point of 0x6FB50B30 (caster position + 8-direction offset), for every CltDo that reads its target.
  const pathTargetX = targetX
  const pathTargetY = targetY
  {
    const aim = skillTargetOrFacing0x6FB51340(caster, targetX, targetY)
    targetX = aim.x
    targetY = aim.y
  }

  // Skills 0, 5, 183, 202, 336 are not in CLT_ST19_MISSILE_C_113C (only 67 and 84), so this pre-check is safe first.
  const cltSt19MissileC = CLT_ST19_MISSILE_C_113C[skillId]
  if (
    cltSt19MissileC !== undefined &&
    !(caster.castState?.skillId === skillId && caster.castState.cltSt19Spawned)
  ) {
    // 1.13c SkillCltStFunc[19] (0x6FB78F50 -> 0x6FB78980): ensure cltmissilec (#218 bonecast) is spawned at
    // the 2-subtile forward offset even when spawnMissilesForSkill is invoked directly without startUnitCastAnim.
    spawnBoneCastOffset0x6FB78980(this, caster, skillId, targetX, targetY, skillLevel)
  }

  // CltDoFunc 25 (64-way ring): runs before warcry state/overlay handlers (which fall through) and returns immediately for other ring skills.
  const cltDo25 = getCltDo25Skill113c(skillId)
  if (cltDo25 !== undefined) {
    const ringMissile = getMissileTxtData(cltDo25.cltMissileA)
    spawnCltDo25Ring113c(this, cltDo25.cltMissileA, caster.x, caster.y, cltDo25Velocity113c(cltDo25, ringMissile, skillLevel), {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: skillId,
      skillLevel,
    })
    // The warcries continue to section 8 for their states / cast overlays; the ring itself is complete here.
    if (!CLTDO25_WARCRY_SKILLS.has(skillId)) return
  }

  // Dispatch registered per-skill handlers (includes 22, 93, 211 which precede LINEAR_SKILL_MISSILES).
  const handler = SKILL_SPAWN_HANDLERS.get(skillId)
  if (handler !== undefined) {
    return handler.call(this, caster, skillId, targetX, targetY, skillLevel, isSecondHand, pathTargetX, pathTargetY)
  }

  if (trySpawnLinearSkillMissile.call(this, caster, skillId, targetX, targetY, skillLevel)) {
    return
  }

  if (CLT_DO54_INFERNO_113C[skillId] !== undefined) {
    // 1.13c SkillCltDoFunc[54] (0x6FB08C90 -> 0x6FB08370 -> 0x6FB06E10, Issue #1173):
    // #178 FetishInferno, #317 Baal Inferno, #319 MegademonInferno, #323 Horror Arctic Blast.
    return spawnCltDo54InfernoTick113c(this, caster, skillId, pathTargetX, pathTargetY, skillLevel).length > 0
  }

  if (CLT_DO32_CORPSE_EXPLOSION_113C[skillId] !== undefined) {
    return spawnCltDo32CorpseExplosion.call(this, caster, skillId, targetX, targetY, skillLevel)
  }

  if (CURSE_CLT_MISSILE_A[skillId] !== undefined || CURSE_SKILL_STATES[skillId] !== undefined) {
    return spawnCurseSkill.call(this, caster, skillId, targetX, targetY, skillLevel)
  }

  if (CLT_DO73_74_TELEPORT_113C[skillId] !== undefined) {
    return spawnCltDo73Teleport.call(this, caster, skillId, pathTargetX, pathTargetY, skillLevel)
  }

  if (CLT_ST47_CATAPULT_BALL_113C[skillId] !== undefined) {
    return spawnCltSt47CatapultBall.call(this, caster, skillId, targetX, targetY, skillLevel)
  }
}
