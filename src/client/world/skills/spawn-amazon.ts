/**
 * Amazon skill missile/effect spawn handlers.
 */
import { canMonsterClassBeCursed113c } from '../../../common/units/monstats2-flags.ts'
import { lightningStrikeHits113c } from '../chain-lightning-clthit16-113c.ts'
import { ClientUnit } from '../client-unit.ts'
import {
  findNextTargetByGuid0x6FB51A50,
  initMultiSwingStart113c,
  initStrafeStart0x6FAC5500,
  resolveExplicitTargetUnit0x6FB55F70,
  runMultiSwingDoStep113c,
} from '../skill-targeting-113c.ts'
import { playStateCastOverlay113c } from '../state-cast-overlay-113c.ts'
import { isUnitDead0x6FB55440 } from '../state-funcs-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { stepStrafeDo0x6FAC5820 } from './channeled-skills.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'
import { findHostileMeleeTargetMonster113c } from './skill-target-aura.ts'

// 0. Amazon & Sorceress Summons, Melee triggers, Buffs & Special Trajectories

function spawnSkills_8_17(this: ClientWorldInternal, caster: ClientUnit, skillId: number): boolean | void {
  const startX = caster.x
  const startY = caster.y
  // #8 Inner Sight / #17 Slow Missiles: cast overlay on caster, innersight overlay on nearby monsters
  // 1.13c Skills.txt: fixed 20 subtiles (13.33 yards) radius (Param1 = 20 for #8, Param2 = 20 for #17), does NOT scale with slvl!
  const castOverlay = skillId === 8 ? 'cast_innersight' : 'cast_slowmissiles'
  const stateId = skillId === 8 ? 17 : 87
  this.attachUnitOverlay(caster, castOverlay, false)
  const radius = 20
  for (const m of this._monsters.values()) {
    if (m.dead || this.isFriendlyOrNonHostileMonster(m) || !canMonsterClassBeCursed113c(m.classId)) continue
    if (Math.hypot(m.x - startX, m.y - startY) <= radius) {
      m.states.add(stateId)
      if (stateId === 87) {
        // Skills.txt #17 Slow Missiles: aurastat1 = skill_handofathena (stat 161) = 33
        m.stats.set(161, 33)
      }
      this.attachUnitOverlay(m, 'innersight', true)
    }
  }
  return
}

function spawnSkills_10_19(): boolean | void {
  // #10 Jab / #19 Impale: pure physical melee skills (cltmissilea = empty, tgtoverlay = empty)
  return true
}

function spawnSkill30(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #30 Fend (SkillCltDoFunc[21] 0x6FAC4FD0): client multi-swing melee rollback (Param2 = 60%).
  if (!caster.castState || caster.castState.skillId !== 30) {
    const nowMs = this._clockMs ?? Date.now()
    caster.castState = {
      skillId: 30,
      targetX,
      targetY,
      mode: caster.unitType === 'player' ? 7 : 4,
      startedAtMs: nowMs,
      untilMs: nowMs + 480,
      frames: 12,
      stepSpeed256: caster.animStepSpeed256 ?? 256,
      missileSpawned: true,
    }
    initMultiSwingStart113c(this, caster, 30, skillLevel)
  }
  return runMultiSwingDoStep113c(this, caster, 30, skillLevel).ok
}

function spawnSkill14(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // #14 Power Strike (1.13c Skills.txt row 14): melee hit with tgtoverlay = lightning (no cltmissilea)
  const targetMon = findHostileMeleeTargetMonster113c(this, caster, targetX, targetY, 4)
  if (targetMon) {
    this.attachUnitOverlay(targetMon, 'lightning', false)
  }
  return
}

function spawnSkill24(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #24 Charged Strike (1.13c SkillCltDoFunc[19] 0x6FAC5AB0):
  // Strictly requires explicit target unit (#10392, returns false if NULL), attaches NO overlay
  // (Skills.txt #24 tgtoverlay is empty), spawns 3 + floor(slvl/5) 'chargedstrikebolt' (#215)
  // from (pTarget.x, pTarget.y) aimed at (2*pTarget.x - caster.x, 2*pTarget.y - caster.y) with
  // 0-based nInitArgs = 0..count-1 (lowSeed = pathTargetX + i in 0x6FB23B60).
  const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
    return false
  }
  const count = 3 + Math.floor(Math.max(1, skillLevel) / 5)
  const ox = explicitTarget.x
  const oy = explicitTarget.y
  const aimX = 2 * ox - caster.x
  const aimY = 2 * oy - caster.y
  for (let i = 0; i < count; i++) {
    this.spawnMissileByKey('chargedstrikebolt', ox, oy, aimX, aimY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      jitterIndex: i,
    })
  }
  return true
}

function spawnSkill26(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #26 Strafe (1.13c SkillCltStFunc[13] 0x6FAC5500 & SkillCltDoFunc[20] 0x6FAC5820):
  // Fires 1 arrow/bolt at saved target (or cursor when 0 hostiles -> returns without rollback!).
  const slvl = Math.max(1, skillLevel)
  const nowMs = this._clockMs ?? Date.now()
  if (!caster.castState || caster.castState.skillId !== 26) {
    caster.castState = {
      skillId: 26,
      targetX,
      targetY,
      mode: caster.unitType === 'player' ? 7 : 4,
      startedAtMs: nowMs,
      untilMs: nowMs + 480,
      durationMs: 480,
      elapsedMs: 0,
      frames: 12,
      stepSpeed256: caster.animStepSpeed256 ?? 256,
      missileSkillLevel: slvl,
      missileSpawned: true,
    }
    if (!initStrafeStart0x6FAC5500(this, caster, slvl)) {
      return false
    }
  } else if (caster.castState.skillParam1 === undefined) {
    if (!initStrafeStart0x6FAC5500(this, caster, slvl)) {
      return false
    }
  }
  const cs = caster.castState!
  const stepRes = stepStrafeDo0x6FAC5820(this, caster, targetX, targetY, slvl)
  cs.strafeShotsFired = (cs.strafeShotsFired ?? 0) + 1
  cs.strafeTargetX = targetX
  cs.strafeTargetY = targetY
  cs.strafeSkillLevel = slvl
  if (stepRes.rolledBack && (cs.skillParam1 ?? 0) > 0) {
    const intervalTicks = Math.max(1, stepRes.intervalTicks)
    const remainingShots = cs.skillParam1 ?? 0
    const remainingMs = remainingShots * intervalTicks * 40 + 40
    const elapsed = cs.elapsedMs ?? 0
    cs.durationMs = elapsed + remainingMs
    cs.untilMs = Math.max(cs.untilMs, cs.startedAtMs + elapsed + remainingMs)
    cs.strafeTotalShots = cs.strafeShotsFired + remainingShots
    cs.strafeIntervalTicks = intervalTicks
    cs.strafeNextShotTick = this.frameCount + intervalTicks
    return true
  }
  cs.strafeTotalShots = cs.strafeShotsFired
  cs.strafeNextShotTick = undefined
  return stepRes.ok
}

function spawnSkill28(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  let existingServerDecoy: ClientUnit | undefined
  for (const m of this._monsters.values()) {
    if (m.classId === 356 && !m.dead) {
      if (m.id < 900000) {
        existingServerDecoy = m
      } else {
        m.dead = true
        m.mode = 12
        this._units.delete(m.key)
        this._monsters.delete(m.id)
        this._pets.delete(m.id)
        this.npcMotion.removeMonster(m.id)
      }
    }
  }
  if (existingServerDecoy) {
    existingServerDecoy.ownerType = 'player'
    existingServerDecoy.ownerId = caster.id
    if (!existingServerDecoy.overlays.some((o) => o.token === 'dopllezon_appear')) {
      this.attachUnitOverlay(existingServerDecoy, 'dopllezon_appear', false)
    }
    return
  }
  // #28 Decoy (Dopplezon): summon monster hcIdx=356, sumoverlay=dopllezon_appear
  const summonId = 900000 + Math.floor(Math.random() * 90000)
  const decoyUnit = new ClientUnit({
    unitType: 'monster',
    id: summonId,
    classId: 356, // dopplezon
    x: targetX,
    y: targetY,
    mode: 1, // NU
    direction: caster.direction,
  })
  decoyUnit.ownerType = 'player'
  decoyUnit.ownerId = caster.id
  decoyUnit.name = 'Decoy'
  decoyUnit.nameZh = '诱饵'
  decoyUnit.states.add(63) // dopplezon disguise (States.txt row 63, gfxtype=2, gfxclass=0)
  this._units.set(decoyUnit.key, decoyUnit)
  this._monsters.set(decoyUnit.id, decoyUnit)
  this._pets.set(decoyUnit.id, {
    unitId: decoyUnit.id,
    ownerId: caster.id,
    petType: 6, // dopplezon
    classId: 356,
    lifePct: 128,
    isDead: false,
  })
  this.attachUnitOverlay(decoyUnit, 'dopllezon_appear', false)
  return
}

function spawnSkill32(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  let existingServerValk: ClientUnit | undefined
  for (const m of this._monsters.values()) {
    if (m.classId === 357 && !m.dead) {
      if (m.id < 900000) {
        existingServerValk = m
      } else {
        m.dead = true
        m.mode = 12
        this._units.delete(m.key)
        this._monsters.delete(m.id)
        this._pets.delete(m.id)
        this.npcMotion.removeMonster(m.id)
      }
    }
  }
  if (existingServerValk) {
    existingServerValk.ownerType = 'player'
    existingServerValk.ownerId = caster.id
    existingServerValk.states.add(93)
    playStateCastOverlay113c(this, existingServerValk, 93)
    if (!existingServerValk.overlays.some((o) => o.token === 'valkyrie')) {
      this.attachUnitOverlay(existingServerValk, 'valkyrie', true)
    }
    return
  }
  // #32 Valkyrie: summon monster hcIdx=357, sumoverlay=valkyriestart, state=valkyrie
  const summonId = 910000 + Math.floor(Math.random() * 90000)
  const valkUnit = new ClientUnit({
    unitType: 'monster',
    id: summonId,
    classId: 357, // valkyrie
    x: targetX,
    y: targetY,
    mode: 1, // NU
    direction: caster.direction,
  })
  valkUnit.ownerType = 'player'
  valkUnit.ownerId = caster.id
  valkUnit.name = 'Valkyrie'
  valkUnit.nameZh = '女武神'
  valkUnit.states.add(93) // valkyrie
  this._units.set(valkUnit.key, valkUnit)
  this._monsters.set(valkUnit.id, valkUnit)
  this._pets.set(valkUnit.id, {
    unitId: valkUnit.id,
    ownerId: caster.id,
    petType: 7, // valkyrie
    classId: 357,
    lifePct: 128,
    isDead: false,
  })
  playStateCastOverlay113c(this, valkUnit, 93)
  this.attachUnitOverlay(valkUnit, 'valkyrie', true)
  return
}

function spawnSkill34(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #34 Lightning Strike (1.13c SkillCltDoFunc[22] 0x6FAC5660):
  // Strictly requires explicit pTarget = 0x6FB55F70(caster) (monster OR player; returns false if NULL),
  // attaches NO overlay (Skills.txt #34 tgtoverlay is empty), searches radius 20 around pTarget via
  // 0x6FB51860 (filter 0xA283, ascending dwUnitId wrap-around past pTarget.id), and spawns 'lightningstrike'
  // (#232) from (pTarget.x, pTarget.y) toward that unit with cltCountdown = 2 + slvl - 1.
  const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
    return false
  }
  const nextRes = findNextTargetByGuid0x6FB51A50(
    this,
    caster,
    explicitTarget.x,
    explicitTarget.y,
    20,
    0x0003,
    explicitTarget.id,
  )
  const secondUnit = nextRes.target
  if (!secondUnit) {
    return false
  }
  const ls = this.spawnMissileByKey(
    'lightningstrike',
    explicitTarget.x,
    explicitTarget.y,
    secondUnit.x,
    secondUnit.y,
    {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      pierce: false,
    },
  )
  // SkillCltDoFunc[22] (0x6fac577c-0x6fac57f0): #10637(missile, calc2) = bounce count for MissCltHitFunc[16].
  ls.cltCountdown = lightningStrikeHits113c(skillLevel)
  ls.originX = explicitTarget.x
  ls.originY = explicitTarget.y
  ls.hitUnitIds = new Set<number>([explicitTarget.id])
  return true
}

export function registerAmazonSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  registerSkillIds(map, [8, 17], spawnSkills_8_17)
  registerSkillIds(map, [10, 19], spawnSkills_10_19)
  map.set(30, spawnSkill30)
  map.set(14, spawnSkill14)
  map.set(24, spawnSkill24)
  map.set(26, spawnSkill26)
  map.set(28, spawnSkill28)
  map.set(32, spawnSkill32)
  map.set(34, spawnSkill34)
}
