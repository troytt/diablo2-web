/**
 * Sorceress skill missile/effect spawn handlers.
 */
import { getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  checkMissileSpawnCollision0x6FB51410,
  checkStationarySpawnRange0x6FB51540,
  facingFallbackCoordinates0x6FB50B30,
} from '../skill-targeting-113c.ts'
import { BLAZE_STATE_ID_113C, blazeStateDurationFrames113c } from '../state-ids-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { spawnCltDo24InfernoTick0x6FB24930 } from './channeled-skills.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'
import { applyEnchantStateToTarget113c, resolveEnchantTargetUnit113c } from './skill-target-aura.ts'

function spawnSkill41(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #41 Inferno: 1.13c SkillCltDoFunc[24] (0x6FB24D50 -> 0x6FB24930):
  // Spawns 1 missile immediately on every Do call (no Param1 priming skip) at caster origin,
  // choosing cltmissilea vs cltmissileb via RAND(caster.seed, 2) and scaling animSpeed=(AnimLen<<8)/calc1.
  spawnCltDo24InfernoTick0x6FB24930(this, caster, 41, targetX, targetY, skillLevel)
  return true
}

function spawnSkill62(): boolean | void {
  // #62 Hydra (Issue #1168): 1.13c Skills.txt srvstfunc=14, srvdofunc=144, cltstfunc=17 (0x6FB23C10), cltdofunc=empty.
  // Client does not synthesize ghost hydra units in _monsters or _pets; summoned hydras are server-authoritative.
  return
}

// 5. Sub-missile emitter: Frozen Orb (64)

function spawnSkill64(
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
  const fb = dx === 0 && dy === 0 ? facingFallbackCoordinates0x6FB50B30(caster) : null
  const tx = fb ? fb.x : targetX
  const ty = fb ? fb.y : targetY
  this.spawnMissileByKey('frozenorb', startX, startY, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    pierce: true,
    emitterKind: 'frozenorb',
  })
  return
}

// 6. Ground / Skyfall / Instant-target spells
// Static Field (#42) & Telekinesis (#43): 1.13c Skills.txt has an EMPTY tgtoverlay for
// both — no target overlay is attached client-side (the old 'staticfield' /
// 'telekinesis' attachments were invented tokens absent from Overlay.txt and aborted
// the render loop via pushOverlayLight, Issue #955). Static Field's caster visual is
// its real castOverlay 'light_cast_1', applied by the generic cast path.

function spawnSkill46(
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
  // #46 Blaze: Skills.txt aurastate=blaze -> States.txt id 13 (id 12 is 'inferno', nosend=1).
  // Duration = auralencalc dm12 over Skills.txt Param1=50 / Param2=500 (frames).
  // Patch lifetime derives from Missiles.txt blaze Range=90 + LevRange=25 * slvl.
  caster.states.add(BLAZE_STATE_ID_113C)
  caster.lastBlazeX = startX
  caster.lastBlazeY = startY
  caster.skillLevel = Math.max(1, skillLevel)
  caster.blazeSkillLevel = skillLevel
  caster.blazeUntilTick = this.frameCount + blazeStateDurationFrames113c(skillLevel)
  const b = this.spawnMissileByKey('blaze', startX, startY, startX, startY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  b.vx = 0
  b.vy = 0
  return
}

function spawnSkill52(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // #52 Enchant: Skills.txt TargetAlly=1, TargetPet=1, aurastate=enchant (16);
  // States.txt row 16 castoverlay=enchant (one-shot).
  const enchantTarget = resolveEnchantTargetUnit113c(this, caster, targetX, targetY)
  applyEnchantStateToTarget113c(this, enchantTarget, true)
  return
}

function spawnSkills_51_170_188_321(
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
  // 1.13c SkillCltDoFunc[26] (0x6FB24770):
  // Enforces collision check 0x6FB51410 (mask 0x05) and non-town target room (0x6FB24838..56),
  // spawns the two perpendicular *firewallmaker missiles FIRST at native Missiles.txt Vel=12
  // targeting (tx - dy, ty + dx) & (tx + dy, ty - dx) where d = caster - target, THEN stationary
  // center *firewall with Range + LevRange * slvl (0x6FB63417).
  const slvl = Math.max(1, skillLevel)
  const makerKey =
    skillId === 170 || skillId === 188
      ? 'vampirefirewallmaker'
      : skillId === 321
        ? 'countessfirewallmaker'
        : 'firewallmaker'
  const centerKey =
    skillId === 170 || skillId === 188
      ? 'vampirefirewall'
      : skillId === 321
        ? 'countessfirewall'
        : 'firewall'
  const makerRow = getMissileTxtData(makerKey)
  const centerRow = getMissileTxtData(centerKey)
  if (!checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, makerRow.size || 1)) {
    return false
  }
  const targetArea =
    this._revealedRooms.size > 0
      ? this.resolveAreaFromRevealedRooms(targetX, targetY)
      : this.areaId
  if (isTownLevel(targetArea)) {
    return false
  }
  const makerRange = makerRow.range + (makerRow.levRange ?? 0) * slvl
  const centerRange = centerRow.range + (centerRow.levRange ?? 0) * slvl
  let ddx = startX - targetX
  let ddy = startY - targetY
  if (ddx === 0 && ddy === 0) {
    ddx = 0
    ddy = 10
  }
  const perpTargets: readonly (readonly [number, number])[] = [
    [targetX - ddy, targetY + ddx],
    [targetX + ddy, targetY - ddx],
  ]
  for (const [destX, destY] of perpTargets) {
    this.spawnMissileByKey(makerKey, targetX, targetY, destX, destY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      maxTicks: makerRange,
      pierce: true,
    })
  }
  const centerWall = this.spawnMissileByKey(centerKey, targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
    maxTicks: centerRange,
  })
  centerWall.vx = 0
  centerWall.vy = 0
  return true
}

function spawnSkills_56_171(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #56 Meteor / #171 VampireMeteor (SkillCltDoFunc[28] 0x6FB23DF0):
  // Enforces 0x6FB51410 (mask 0x05) & 0x6FB51540 (x!=0 && y!=0 && distSq<=10000).
  const centerKey = skillId === 171 ? 'vampiremeteorcenter' : 'meteorcenter'
  const mRow = getMissileTxtData(centerKey)
  if (
    !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
    !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
  ) {
    return false
  }
  this.spawnMissileByKey(centerKey, targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    maxTicks: 60,
  })
  return true
}

function spawnSkill59(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // Blizzard (#59): SkillCltDoFunc[28] (0x6FB23DF0) enforces 0x6FB51410 & 0x6FB51540.
  const mRow = getMissileTxtData('blizzardcenter')
  if (
    !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
    !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
  ) {
    return false
  }
  this.spawnMissileByKey('blizzardcenter', targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    emitterKind: 'blizzard_controller',
    maxTicks: 100,
  })
  return true
}

export function registerSorcSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  map.set(41, spawnSkill41)
  map.set(62, spawnSkill62)
  map.set(64, spawnSkill64)
  map.set(46, spawnSkill46)
  map.set(52, spawnSkill52)
  registerSkillIds(map, [51, 170, 188, 321], spawnSkills_51_170_188_321)
  registerSkillIds(map, [56, 171], spawnSkills_56_171)
  map.set(59, spawnSkill59)
}
