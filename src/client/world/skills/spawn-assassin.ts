/**
 * Assassin skill missile/effect spawn handlers.
 */
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  MINDBLAST_CENTER_RANGE_113C,
  MINDBLAST_VISUAL_RADIUS_113C,
  tickCurseCenter113c,
} from '../curse-center-113c.ts'
import { applyClientMonsterInitOverlays113c } from '../monster-overlays-113c.ts'
import {
  checkStationarySpawnRange0x6FB51540,
  initMultiSwingStart113c,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveOwnerBaseSkillLevel113c,
  runMultiSwingDoStep113c,
} from '../skill-targeting-113c.ts'
import { isUnitDead0x6FB55440 } from '../state-funcs-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { stepBladeFuryDo0x6FAF13A0 } from './channeled-skills.ts'
import { cltStSucceeds113c } from './skill-clt-st.ts'
import { setUnitSkSrvDoFuncFlag0x40_113c } from './skill-helpers.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'

// 11. Assassin Traps, Shadow Clones, and Thrown Blades

function spawnSkill251(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #251 'Fire Trauma' (Fire Blast): srvdofunc=43, cltdofunc=4 -> `0x6FB69A80` (flags=0x521, height=30),
  // srvmissilea=cltmissilea='bomb in air' (#385, Range=50, AlwaysExplode=1, pCltHitFunc=44 -> 'bomb on ground' #386 -> 'bomb explosion' #387).
  const m = this.spawnMissileByKey('bomb in air', caster.x, caster.y, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    lob: true,
    lobClampRange: true,
    lobHeight: 0x1e,
  })
  m.alwaysExplode = true
  return
}

function spawnSkill255(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #255 Dragon Talon (SkillCltDoFunc[4] 0x6FAF0670): decrements nParam1 and resets dwFrame=0 while rem>0.
  if (!caster.castState || caster.castState.skillId !== 255) {
    const nowMs = this._clockMs ?? Date.now()
    caster.castState = {
      skillId: 255,
      targetX,
      targetY,
      mode: caster.unitType === 'player' ? 14 : 4,
      startedAtMs: nowMs,
      untilMs: nowMs + 480,
      frames: 12,
      stepSpeed256: caster.animStepSpeed256 ?? 256,
      missileSpawned: true,
    }
    initMultiSwingStart113c(this, caster, 255, skillLevel)
  }
  return runMultiSwingDoStep113c(this, caster, 255, skillLevel).ok
}

function spawnSkill270(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #270 Dragon Tail (SkillCltDoFunc[7] 0x6FAF0910):
  // Executes on Do action frame; strictly requires explicit target unit (#10392, returns false if NULL),
  // checks 0x6FB51540 (x!=0 && y!=0 && distSq<=10000), spawns stationary 'dragontail missile' (#533)
  // at live target coords with skillLevel, and sets caster.flags |= 0x40.
  const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
    return false
  }
  if (!checkStationarySpawnRange0x6FB51540(caster, explicitTarget.x, explicitTarget.y)) {
    return false
  }
  const m = this.spawnMissileByKey(
    'dragontail missile',
    explicitTarget.x,
    explicitTarget.y,
    explicitTarget.x,
    explicitTarget.y,
    {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: Math.max(1, skillLevel),
    },
  )
  m.vx = 0
  m.vy = 0
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  return true
}

function spawnSkill256(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #256 'Shock Field' (SkillCltDoFunc[5] 0x6FAF1890 -> 0x6FB527B0 -> 0x6FB69A80):
  // prgcalc1 = 6 + floor(slvl/4) + floor(skill('Fire Trauma'.blvl)/3) (never reads ItemStatCost stat 251!).
  // Seeds caster.seed from targetX, span = 2*radius ([-r, r-1]), skips distSq(caster, (tx,ty)) < 4,
  // and lobs 'shock field in air' (#388) with flags=0x521.
  const fireBlastBlvl = resolveOwnerBaseSkillLevel113c(this, caster, 251)
  const slvl = Math.max(1, skillLevel)
  const spikeCount = 6 + Math.floor(slvl / 4) + Math.floor(fireBlastBlvl / 3)
  const radius = Math.floor(spikeCount / 4) + 1
  const span = 2 * radius
  SEED_InitLowSeed(caster.seed, Math.floor(targetX) >>> 0)
  const baseTx = Math.floor(targetX)
  const baseTy = Math.floor(targetY)
  const cx = Math.floor(caster.x)
  const cy = Math.floor(caster.y)
  for (let i = 0; i < spikeCount; i++) {
    const offX = SEED_RollLimitedRandomNumber(caster.seed, span) - radius
    const offY = SEED_RollLimitedRandomNumber(caster.seed, span) - radius
    const tx = baseTx + offX
    const ty = baseTy + offY
    const ddx = tx - cx
    const ddy = ty - cy
    if (ddx * ddx + ddy * ddy < 4) continue
    const m = this.spawnMissileByKey('shock field in air', caster.x, caster.y, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      lob: true,
      lobClampRange: true,
      lobHeight: 0x1e,
    })
    m.alwaysExplode = true
  }
  return true
}

function spawnSkill257(): boolean | void {
  // 1.13c Skills.txt #257 'Blade Sentinel': srvdofunc=44, srvmissilea='blade creeper' (#392), summon='bladecreeper' (hcIdx=413).
  // CltDoFunc and cltmissilea..c are empty — client spawns 0 client-predicted missiles on cast.
  return true
}

function spawnSkill266(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // 1.13c Skills.txt #266 ('Blade Fury', SkillCltDoFunc[6] 0x6FAF13A0):
  // Clears UNITFLAG_SKILLEND (0x40), checks nParam1 cooldown (<=0 spawns 'bladefragment2' at Z=15 px and
  // resets nParam1=5; else decrements nParam1 without spawning), and rewinds frame to seqinput-1=11
  // (dwFrameRemain=0x800) while STATE_INFERNO (12) is active.
  return stepBladeFuryDo0x6FAF13A0(this, caster, targetX, targetY, skillLevel)
}

function spawnSkill277(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c Skills.txt #277 ('Blade Shield'): cltmissilea is empty (srvmissilea = #553 server-side),
  // aurastate='bladeshield' (#158, overlay1='bladeshield', no setfunc/remfunc).
  caster.states.add(158)
  if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
    this._self.states.add(158)
  }
  this.attachUnitOverlay(caster, 'bladeshield', true)
  return true
}

function spawnSkill253(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // #253 Psychic Hammer (SkillCltDoFunc[3] 0x6FAF0A40):
  // Calls CltSt5 (0x6FAF09B0); returns false on failure (suppressing Do tail 'psychic_hammer_hit' and tgtsound),
  // else sets caster.flags |= 0x40 and returns true. Never spawns missiles or attaches AoE overlays!
  if (!cltStSucceeds113c(this, caster, 253)) {
    return false
  }
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  return true
}

function spawnSkill273(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // Mind Blast (1.13c SkillCltDoFunc[8] 0x6FAF1290):
  // Spawns stationary 'mindblast center' (#576) with submissile 'mindblast hit' (#551) and radius 4.
  // Never iterates monsters, never attaches AoE overlays, and never sets state 21 (stun) locally!
  const center = this.spawnMissileByKey('mindblast center', targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    maxTicks: MINDBLAST_CENTER_RANGE_113C,
  })
  center.curseSubMissileKey = 'mindblast hit'
  center.curseVisualRadius = MINDBLAST_VISUAL_RADIUS_113C
  const hasRoomAt =
    this._revealedRooms.size > 0
      ? (rx: number, ry: number) => this.resolveAreaFromRevealedRooms(rx, ry) > 0
      : undefined
  tickCurseCenter113c(this.spawnMissileByKey.bind(this), center, 0, hasRoomAt)
  center.curseCenterWave0Spawned = true
  return true
}

// Trap Sentries: 261, 262, 271, 272, 276
// 1.13c Skills.txt: srvdofunc=45, summon -> MonStats.txt hcIdx:
// 261 Charged Bolt Sentry -> 'chargeboltsentry' (411)
// 262 Wake of Fire        -> 'wakeofdestruction' (410)
// 271 Lightning Sentry    -> 'lightningsentry' (412)
// 272 Wake of Inferno     -> 'infernosentry' (415)
// 276 Death Sentry        -> 'deathsentry' (416)
// Placement skills have NO cltdofunc and NO cltmissile — 0 missiles are spawned on the cast frame.

function spawnSkills_261_262_271_272_276(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  let trapClassId = 411
  if (skillId === 261) {
    trapClassId = 411 // chargeboltsentry (MonStats.txt hcIdx = 411)
  } else if (skillId === 262) {
    trapClassId = 410 // wakeofdestruction (MonStats.txt hcIdx = 410)
  } else if (skillId === 271) {
    trapClassId = 412 // lightningsentry (MonStats.txt hcIdx = 412)
  } else if (skillId === 272) {
    trapClassId = 415 // infernosentry (MonStats.txt hcIdx = 415)
  } else if (skillId === 276) {
    trapClassId = 416 // deathsentry (MonStats.txt hcIdx = 416)
  }

  // Maintain max 5 traps per caster
  if (!this._trapIdsByOwner) this._trapIdsByOwner = new Map<number, number[]>()
  const trapIds: number[] = this._trapIdsByOwner.get(ownerId) ?? []
  if (trapIds.length >= 5) {
    const oldestTrapId = trapIds.shift()!
    const oldestTrap = this.getUnit('monster', oldestTrapId)
    if (oldestTrap) {
      this._units.delete(oldestTrap.key)
      this._monsters.delete(oldestTrap.id)
    }
  }

  const trapId = 8600 + skillId * 10 + (trapIds.length % 5)
  trapIds.push(trapId)
  this._trapIdsByOwner.set(ownerId, trapIds)

  const trapUnit = this.ensureUnit('monster', trapId)
  trapUnit.classId = trapClassId
  trapUnit.ownerType = ownerType
  trapUnit.ownerId = ownerId
  trapUnit.x = targetX
  trapUnit.y = targetY
  trapUnit.mode = 1 // NU mode
  trapUnit.dead = false
  trapUnit.lifePct = 128
  for (const synSkillId of [251, 256, 261, 262, 271, 272, 276]) {
    const v = caster.stats.get(synSkillId)
    if (v !== undefined) {
      trapUnit.stats.set(synSkillId, v)
    }
  }
  this._monsters.set(trapId, trapUnit)
  return
}

// Shadow Clones: 268 Shadow Warrior, 279 Shadow Master

function spawnSkills_268_279(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const cloneClassId = skillId === 268 ? 417 : 418
  const cloneId = 8800 + ownerId
  // Clones are unique per caster: replace old clone if exists
  const oldClone = this.getUnit('monster', cloneId)
  if (oldClone) {
    this._units.delete(oldClone.key)
    this._monsters.delete(oldClone.id)
  }

  const cloneUnit = this.ensureUnit('monster', cloneId)
  cloneUnit.classId = cloneClassId
  cloneUnit.ownerType = ownerType
  cloneUnit.ownerId = ownerId
  cloneUnit.x = targetX
  cloneUnit.y = targetY
  cloneUnit.mode = 1 // NU mode
  cloneUnit.dead = false
  cloneUnit.lifePct = 128
  cloneUnit.states.add(119) // state 119 = shadowwarrior
  this._monsters.set(cloneId, cloneUnit)
  applyClientMonsterInitOverlays113c(cloneUnit, () => this._nextOverlayId++)
  return
}

export function registerAssassinSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  map.set(251, spawnSkill251)
  map.set(255, spawnSkill255)
  map.set(270, spawnSkill270)
  map.set(256, spawnSkill256)
  map.set(257, spawnSkill257)
  map.set(266, spawnSkill266)
  map.set(277, spawnSkill277)
  map.set(253, spawnSkill253)
  map.set(273, spawnSkill273)
  registerSkillIds(map, [261, 262, 271, 272, 276], spawnSkills_261_262_271_272_276)
  registerSkillIds(map, [268, 279], spawnSkills_268_279)
}
