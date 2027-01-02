/**
 * Necromancer and Paladin skill missile/effect spawn handlers (including corpse explosion and curses).
 */
import { getSkillSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import {
  canMonsterClassBeCursed113c,
  hasMonStats2Flag,
  MONSTATS2_FLAGINDEX,
} from '../../../common/units/monstats2-flags.ts'
import { unitTypeToId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  createCurseCenterLight0x6FB78C49,
  CURSECENTER_RANGE_113C,
  curseVisualRadius113c,
} from '../curse-center-113c.ts'
import {
  POISONEXPLOSIONCLOUD_113C,
  poisonExplosionCloudOffsets113c,
  ringMissileSpeedSubTilesPerTick113c,
} from '../nec-poison-bone-113c.ts'
import {
  initMultiSwingStart113c,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveSkillTargetCoordinates0x6FB51340,
  runMultiSwingDoStep113c,
  spawnScatteredDiagonalMissiles0x6FB52380,
} from '../skill-targeting-113c.ts'
import { playStateCastOverlay113c } from '../state-cast-overlay-113c.ts'
import { isUnitDead0x6FB55440 } from '../state-funcs-113c.ts'
import {
  addPredictedTimedState113c,
  DEFAULT_PREDICTED_BUFF_TICKS_113C,
  isServerAuthoritativeWorld113c,
  removeUnitStateAndStats113c,
} from '../state-ids-113c.ts'
import { stateOnSoundRequest113c } from '../state-on-sound-113c.ts'
import {
  ALL_CURSE_TARGET_OVERLAY_SET,
  ALL_TYPE1_CURSE_STATES,
  type ClientWorldInternal,
  CURSE_CLT_MISSILE_A,
  CURSE_SKILL_STATES,
  CURSE_TARGET_OVERLAYS,
  getCurseRadiusSubtiles113c,
} from '../world-skill-state-tables.ts'
import {
  CLT_DO32_CORPSE_EXPLOSION_113C,
  hasUdeadState113c,
  readSkillParams12_113c,
  setUnitSkSrvDoFuncFlag0x40_113c,
  spawnCurseCastCltSt18_0x6FB785C0,
  writeSkillParams1234_113c,
} from './skill-helpers.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'

// 4. SkillCltDoFunc[35] (D2Client.dll 0x6FADBE30, #112 Blessed Hammer):
// Sets UNITFLAG_SKSRVDOFUNC (0x40), resolves target via 0x6FB51340, creates 'blessedhammer' (#92) with
// flags = 0x20, then assigns PATHTYPE_BLESSEDHAMMER (0x0E) via D2Common.#10647 + #10334 (0x6FDB6920).

function spawnSkill112(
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
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
  const hammer = this.spawnMissileByKey('blessedhammer', startX, startY, aim.x, aim.y, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    missileCreateFlags: 0x20,
    originX: startX,
    originY: startY,
    blessedHammerPath: true,
  })
  return hammer.aborted !== true
}

function spawnSkill83(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // Poison Explosion (Skills.txt cltdofunc=33, SKILLS_CltDo33 0x6FB78C90 -> 0x6FB78710):
  // Reads snapshotted Param1..3 (x, y, monClassId) written by CltSt[21] (castState or usedSkillParams),
  // sets caster.flags |= 0x40 (0x6FB787AC), spawns cltmissilea (poisoncorpseexplosion, flags=0x2001),
  // spawns cltmissilec (greenlightmissile #152) with hardcoded skillLevel = 2 (0x6FB78816 -> 30 frames),
  // emits the 8-point cltmissileb (poisonexplosioncloud) ring via 0x6FB66BC0(step=2), and when
  // 0x6FB55F70(caster) is NULL plays tgtsound (2458) directly on the poisoncorpseexplosion missile (0x6FB78852).
  const cltRow = getSkillClientRow113c(skillId)
  if (!cltRow || cltRow.cltMissileA === '') return false
  const savedParams =
    caster.castState?.skillId === skillId &&
    caster.castState.skillParam1 !== undefined &&
    caster.castState.skillParam2 !== undefined &&
    caster.castState.skillParam3 !== undefined
      ? {
          param1: caster.castState.skillParam1,
          param2: caster.castState.skillParam2,
          param3: caster.castState.skillParam3,
        }
      : caster.usedSkillParams?.skillId === skillId && caster.usedSkillParams.param3 !== undefined
        ? caster.usedSkillParams
        : undefined
  let cx: number
  let cy: number
  if (savedParams !== undefined) {
    if (
      savedParams.param3 === undefined ||
      savedParams.param3 < 0 ||
      savedParams.param3 >= MONSTATS_113C_ROWS.length ||
      savedParams.param1 === 0 ||
      savedParams.param2 === 0
    ) {
      return false
    }
    cx = savedParams.param1
    cy = savedParams.param2
  } else {
    let corpseUnit: ClientUnit | undefined
    let bestDistSq = 16 // 4 subtiles radius squared
    for (const m of this._monsters.values()) {
      if (!m.dead && m.mode !== 0 && m.mode !== 12 && m.lifePct > 0) continue
      if (hasUdeadState113c(m)) {
        continue
      }
      const cdx = m.x - targetX
      const cdy = m.y - targetY
      const dSq = cdx * cdx + cdy * cdy
      if (dSq <= bestDistSq) {
        bestDistSq = dSq
        corpseUnit = m
      }
    }
    if (corpseUnit) {
      corpseUnit.states.add(118)
    }
    cx = corpseUnit ? corpseUnit.x : targetX
    cy = corpseUnit ? corpseUnit.y : targetY
    if (Math.floor(cx) === 0 || Math.floor(cy) === 0) return false
  }
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const slvl = Math.max(0, skillLevel)
  const pceM = this.spawnMissileByKey(cltRow.cltMissileA, cx, cy, cx, cy, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
    missileCreateFlags: 0x2001,
    randomDirection: true,
  })
  pceM.vx = 0
  pceM.vy = 0
  if (cltRow.cltMissileC !== '') {
    // 0x6FB78816: hardcoded skillLevel = 2 for greenlightmissile (#152, Range=10, LevRange=10 -> 30 ticks).
    const greenLight = this.spawnMissileByKey(cltRow.cltMissileC, cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: 2,
      missileCreateFlags: 0x2001,
      randomDirection: true,
    })
    greenLight.vx = 0
    greenLight.vy = 0
  }
  if (!pceM.aborted) {
    if (cltRow.cltMissileB !== '') {
      const cloudSpeed = ringMissileSpeedSubTilesPerTick113c(POISONEXPLOSIONCLOUD_113C.param1)
      for (const off of poisonExplosionCloudOffsets113c()) {
        const cloud = this.spawnMissileByKey(cltRow.cltMissileB, cx, cy, cx + off.x, cy + off.y, {
          ownerType,
          ownerId,
          sourceSkillId: skillId,
          skillLevel: slvl,
          // Missiles.txt poisonexplosioncloud: CollideKill=0 — unit collisions do not end it.
          pierce: true,
        })
        const len = Math.hypot(off.x, off.y)
        cloud.vx = (off.x / len) * cloudSpeed
        cloud.vy = (off.y / len) * cloudSpeed
      }
    }
    // 0x6FB78852..0x6FB78877: when 0x6FB55F70(caster) is NULL, play tgtsound directly on pceM.
    if (!resolveExplicitTargetUnit0x6FB55F70(this, caster)) {
      const tgtSound = cltRow.tgtSound > 0 ? cltRow.tgtSound : (getSkillSoundEntry113c(skillId)?.tgtsound ?? 0)
      if (tgtSound > 0) {
        this.pushSoundRequest({
          kind: 'skill-keyframe',
          soundId: tgtSound,
          skillId,
          unitId: pceM.id,
          unit: { unitType: 'missile', id: pceM.id, x: cx, y: cy },
          x: cx,
          y: cy,
          local: caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0),
        })
      }
    }
  }
  return true
}

function spawnSkill96(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #96 Sacrifice: SkillCltDoFunc[34] (D2Client.dll 0x6FADB530).
  // Strictly requires explicit pTarget = 0x6FB55F70(caster) (monster OR player; returns false if NULL).
  // dir8 = moving ? (dir64 >> 3) & 7 : RAND(8); rolls jitter = RAND(3) FIRST, computes
  // octant = (((dir8 + 4) & 7) + jitter - 1) & 7, rolls missileOffset = RAND(3) SECOND,
  // and spawns blood1/blood2/bigblood1 AT THE CASTER spraying opposite caster facing!
  const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
    return false
  }
  const isMoving =
    Boolean(caster.moving) ||
    (caster.moveMode !== undefined && caster.moveMode !== 'stop') ||
    (caster.dwVelocity ?? 0) > 0
  const dir8 = isMoving
    ? ((caster.direction ?? 0) >> 3) & 7
    : SEED_RollLimitedRandomNumber(caster.seed, 8)
  // 0x6FADB5E4: jitter RAND(3) rolled FIRST
  const jitter = SEED_RollLimitedRandomNumber(caster.seed, 3)
  const octant = (((dir8 + 4) & 7) + jitter - 1) & 7
  const offsetXTable = [0, -1, -2, -1, 0, 1, 2, 1] as const
  const offsetYTable = [2, 1, 0, -1, -2, -1, 0, 1] as const
  // 0x6FADB646: missile offset RAND(cltcalc1=3) rolled SECOND
  const bloodKeys = ['blood1', 'blood2', 'bigblood1'] as const
  const missileOffset = SEED_RollLimitedRandomNumber(caster.seed, 3)
  const missileClassId = 18 + missileOffset
  const bloodKey = bloodKeys[missileOffset] ?? 'blood1'
  const aimX = caster.x + offsetXTable[octant]!
  const aimY = caster.y + offsetYTable[octant]!
  this.spawnMissileByKey(bloodKey, caster.x, caster.y, aimX, aimY, {
    classId: missileClassId,
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  return true
}

function spawnSkill97(): boolean | void {
  // #97 Smite (Skills.txt row 97: SrvDoFunc 73 single-target shield bash; no client columns or overlays in 1.13c.
  // Stun state 21 -> 'stun' overlay comes exclusively from the server via StateSet/StateEnd, Issue #1076).
  return true
}

function spawnSkill106(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #106 Zeal (SkillCltDoFunc[21] 0x6FAC4FD0): client multi-swing melee rollback (Param2 = 100%).
  if (!caster.castState || caster.castState.skillId !== 106) {
    const nowMs = this._clockMs ?? Date.now()
    caster.castState = {
      skillId: 106,
      targetX,
      targetY,
      mode: caster.unitType === 'player' ? 7 : 4,
      startedAtMs: nowMs,
      untilMs: nowMs + 480,
      frames: 12,
      stepSpeed256: caster.animStepSpeed256 ?? 256,
      missileSpawned: true,
    }
    initMultiSwingStart113c(this, caster, 106, skillLevel)
  }
  return runMultiSwingDoStep113c(this, caster, 106, skillLevel).ok
}

function spawnSkill107(): boolean | void {
  // #107 Charge (Skills.txt row 107: SrvDoFunc 67 / CltDoFunc 37; no tgtoverlay/castoverlay/srvoverlay or cltmissile in 1.13c, Issue #1167).
  return true
}

function spawnSkill111(): boolean | void {
  // #111 Vengeance (Skills.txt row 111: SrvDoFunc 71; no client overlay or missile in 1.13c, Issue #1075).
  return true
}

function spawnSkill116(): boolean | void {
  // #116 Conversion (Skills.txt row 116: SrvDoFunc 79; state 53 conversion -> 'conversionaura' via STATE_OVERLAYS, Issue #1074).
  return true
}

function spawnSkill117(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // #117 Holy Shield (Skills.txt row 117: SrvDoFunc 77; state 101 holyshield makes the component resolver 0x6FB1E289 draw sh='hsh', with no Overlay.txt row, Issue #1073 / #1278).
  caster.states.add(101)
  if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
    this._self.states.add(101)
  }
  return true
}

function spawnSkill121(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #121 Fist of the Heavens (1.13c SkillCltDoFunc[36] 0x6FADBD20):
  // Strictly requires explicit pTarget = 0x6FB55F70(caster) (monster OR player; returns false if NULL),
  // spawns stationary 'fistoftheheavensdelay' (#233) at (pTarget.x, pTarget.y), stores (unitType, id) in
  // (cltCountdown, cltCountdownY) so CltHit[26] excludes primaryTarget, and does NOT attach srvoverlay 'handofgod'.
  const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
    return false
  }
  const tx = explicitTarget.x
  const ty = explicitTarget.y
  const foa = this.spawnMissileByKey('fistoftheheavensdelay', tx, ty, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  foa.vx = 0
  foa.vy = 0
  foa.cltCountdown = unitTypeToId(explicitTarget.unitType)
  foa.cltCountdownY = explicitTarget.id
  return true
}

function spawnSkill95(): boolean | void {
  // 1.13c Skills.txt #95 Revive (cltstfunc=24 @ 0x6FB78620, cltdofunc=0, stsuccessonly=1):
  // The revive{small,medium,large} missile is spawned strictly at CAST START (CltSt[24]) in applySkillCastToUnitImpl
  // based on MonStats2.nOverlayHeight (1 -> small, 3 -> large, else medium); Do spawns 0 missiles.
  return true
}

function spawnSkills_70_80(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // Necromancer corpse summons (1.13c SkillCltStFunc[20] 0x6FB78410 & SkillCltDoFunc[31] 0x6FB788A0):
  // Requires active skill (#10511), reads snapshotted (Param1, Param2), spawns ONLY ONE cltmissilea
  // ('corpseexplosion' #115, dwFlags=0x2001) at (Param1, Param2) when non-zero (0x6FB630F0 drops (0,0)),
  // clears Param1/2 to 0 (#10243/#10554), and returns 1. No extra blood missiles, no local state 104, no scan.
  const cltRow = getSkillClientRow113c(skillId)
  if (!cltRow || cltRow.cltMissileA === '') return false
  const hasActiveSkill =
    caster.castState?.skillId === skillId || caster.usedSkillParams?.skillId === skillId
  if (!hasActiveSkill) return false
  const { param1: px, param2: py } = readSkillParams12_113c(caster, skillId)
  if (px !== 0 || py !== 0) {
    const ce = this.spawnMissileByKey(cltRow.cltMissileA, px, py, px, py, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: Math.max(0, skillLevel),
      missileCreateFlags: 0x2001,
      randomDirection: true,
    })
    ce.vx = 0
    ce.vy = 0
  }
  writeSkillParams1234_113c(caster, skillId, { param1: 0, param2: 0 })
  return true
}

export function spawnCltDo32CorpseExplosion(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const cltDo32 = CLT_DO32_CORPSE_EXPLOSION_113C[skillId]
  if (cltDo32 === undefined) return undefined
  const ownerType = caster.unitType
  const ownerId = caster.id
  // Corpse Explosion (#74) / NihlathakCorpseExplosion (#351)
  // (SkillCltDoFunc[32] 0x6FB78FB0 -> 0x6FB78CE0 + 0x6FB52380):
  // Resolves target corpse (explicit target unit, saved CltSt[21] (skillParam1..3), or dead selectable corpse
  // within 4 subtiles), branches by MonStats2 SMALL/LARGE/MEDIUM flags using 0x6FB52380 scatter, spawns
  // explodingarrowexp + redlightmissile with hardcoded skillLevel=2 (30 ticks), and plays tgtsound fallback when corpseUnit is NULL.
  let corpseUnit = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (
    corpseUnit &&
    !(
      corpseUnit.unitType === 'monster' &&
      isUnitDead0x6FB55440(corpseUnit) &&
      !hasUdeadState113c(corpseUnit)
    )
  ) {
    corpseUnit = undefined
  }
  // Param1..3 written by CltSt[21] (0x6FB78330): from the running cast, else from the used-skill snapshot an
  // item cast (0x6FB79030 -> 0x6FB51CF0) left on the unit.
  const savedParams =
    caster.castState?.skillId === skillId &&
    caster.castState.skillParam1 !== undefined &&
    caster.castState.skillParam2 !== undefined &&
    caster.castState.skillParam3 !== undefined
      ? {
          param1: caster.castState.skillParam1,
          param2: caster.castState.skillParam2,
          param3: caster.castState.skillParam3,
        }
      : caster.usedSkillParams?.skillId === skillId && caster.usedSkillParams.param3 !== undefined
        ? caster.usedSkillParams
        : undefined
  const savedClassId = savedParams?.param3
  const hasSavedCoords = savedParams !== undefined
  if (!corpseUnit && !hasSavedCoords) {
    let bestDistSq = 16 // 4 subtiles radius squared
    for (const m of this._monsters.values()) {
      if (!isUnitDead0x6FB55440(m) && m.lifePct > 0) continue
      if (hasUdeadState113c(m)) {
        continue
      }
      const cdx = m.x - targetX
      const cdy = m.y - targetY
      const dSq = cdx * cdx + cdy * cdy
      if (dSq <= bestDistSq) {
        bestDistSq = dSq
        corpseUnit = m
      }
    }
  }
  const corpseClassId = corpseUnit ? corpseUnit.classId : savedClassId
  if (corpseClassId === undefined || corpseClassId < 0) {
    return false
  }
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  if (corpseUnit) {
    corpseUnit.states.add(104)
  }
  const cx = corpseUnit ? corpseUnit.x : (savedParams?.param1 ?? targetX)
  const cy = corpseUnit ? corpseUnit.y : (savedParams?.param2 ?? targetY)
  const isSmall = hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.SMALL)
  const isLarge = !isSmall && hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.LARGE)
  if (isSmall) {
    // 0x6FB78DE6: SMALL (bit 10) -> 1x corpseexplosion (r=0), 0 blood submissiles
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      cltDo32.cltMissileA,
      1,
      0,
      cx,
      cy,
      skillId,
      skillLevel,
    )
  } else if (isLarge) {
    // 0x6FB78E15: LARGE (bit 11) -> 3x corpseexplosion (r=3) + 4x bigblood1 (r=2)
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      cltDo32.cltMissileA,
      3,
      3,
      cx,
      cy,
      skillId,
      skillLevel,
    )
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      'bigblood1',
      4,
      2,
      cx,
      cy,
      skillId,
      skillLevel,
    )
  } else {
    // 0x6FB78E54: MEDIUM -> 2x corpseexplosion (r=2) + 3x bigblood2 (r=1)
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      cltDo32.cltMissileA,
      2,
      2,
      cx,
      cy,
      skillId,
      skillLevel,
    )
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      'bigblood2',
      3,
      1,
      cx,
      cy,
      skillId,
      skillLevel,
    )
  }
  const expM = this.spawnMissileByKey(cltDo32.cltMissileB, cx, cy, cx, cy, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  expM.vx = 0
  expM.vy = 0
  // 0x6FB78EEF: cltmissilec = redlightmissile (#151, Range=10, LevRange=10) with hardcoded skillLevel = 2 -> 30 ticks!
  const redLight = this.spawnMissileByKey(cltDo32.cltMissileC, cx, cy, cx, cy, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: 2,
  })
  redLight.vx = 0
  redLight.vy = 0
  // 0x6FB78F12: when target corpse unit vanished (corpseUnit == NULL), play tgtsound fallback on explodingarrowexp.
  if (!corpseUnit) {
    const tgtSound = getSkillSoundEntry113c(skillId)?.tgtsound ?? 0
    if (tgtSound > 0) {
      this.pushSoundRequest({
        kind: 'skill-keyframe',
        soundId: tgtSound,
        skillId,
        unitId: expM.id,
        unit: { unitType: 'missile', id: expM.id, x: cx, y: cy },
        x: cx,
        y: cy,
        local: caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0),
      })
    }
  }
  return true
}

// 7. CltDo30 Curses (#66..#91 Necromancer curses & #212/#309/#310 Monster curses, Issues #1165, #1166):
// cltmissilec="cursecast" (#147) is spawned at cast start by SKILLS_CltSt18_Curse (applySkillCastToUnit)
// or here if spawnMissilesForSkill was called directly without applySkillCastToUnit.
// On the Do frame ONE invisible cursecenter (#191) is created at the target carrying wCltMissileA (#181..#190 or
// #142 curseeffectred), nVisualRadius = max(aurarangecalc - 3, 2), and an unconditional expanding red light
// (0x6FB78C49 -> 0x6FB58BE0, r=1 -> min(nVisualRadius, 18), RGB=255,0,0).
// Local state/overlay prediction on hostile monsters ONLY applies when `caster.unitType === 'player'` (Issue #1165).

export function spawnCurseSkill(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const cltMissileA = CURSE_CLT_MISSILE_A[skillId]
  const curseStateId = CURSE_SKILL_STATES[skillId]
  if (cltMissileA === undefined && curseStateId === undefined) return undefined
  const ownerType = caster.unitType
  const ownerId = caster.id
  if (!(caster.castState?.skillId === skillId && caster.castState.cltSt18Spawned)) {
    spawnCurseCastCltSt18_0x6FB785C0(this, caster, skillId, targetX, targetY, skillLevel)
  }
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const radiusSubtiles = getCurseRadiusSubtiles113c(skillId, skillLevel)
  if (cltMissileA) {
    const center = this.spawnMissileByKey('cursecenter', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      maxTicks: CURSECENTER_RANGE_113C,
      missileCreateFlags: 1,
    })
    if (center.aborted) {
      return false
    }
    const visualRadius = curseVisualRadius113c(radiusSubtiles)
    center.curseSubMissileKey = cltMissileA
    center.curseVisualRadius = visualRadius
    center.missileLight = createCurseCenterLight0x6FB78C49(visualRadius)
  }
  if (caster.unitType !== 'player' || curseStateId === undefined) {
    return
  }
  const curseOverlay = CURSE_TARGET_OVERLAYS[skillId]
  const isAiCurse = skillId === 71 || skillId === 77 || skillId === 81 || skillId === 86
  const candidates: ClientUnit[] = []
  for (const m of this._units.values()) {
    if (m.unitType !== 'monster' || m.dead) continue
    if (this.isFriendlyOrNonHostileMonster(m)) continue
    if (!canMonsterClassBeCursed113c(m.classId)) continue
    if (isAiCurse && (m.isUnique || m.isChampion || m.isSuperUnique)) continue
    if (Math.hypot(m.x - targetX, m.y - targetY) <= radiusSubtiles) {
      candidates.push(m)
    }
  }
  if (isServerAuthoritativeWorld113c(this)) {
    return
  }
  const curseUntilTick = this.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C
  if (curseStateId === 57) {
    // #86 Attract (SkillDo035_Attract, cursetype=2, TargetableOnly=1): single closest hostile target
    candidates.sort(
      (a, b) => Math.hypot(a.x - targetX, a.y - targetY) - Math.hypot(b.x - targetX, b.y - targetY),
    )
    const targetMon = candidates[0]
    if (targetMon && !targetMon.states.has(57)) {
      for (const s of ALL_TYPE1_CURSE_STATES) {
        removeUnitStateAndStats113c(targetMon, s)
      }
      removeUnitStateAndStats113c(targetMon, 89)
      targetMon.overlays = targetMon.overlays.filter(
        (o) => !ALL_CURSE_TARGET_OVERLAY_SET.has(o.token),
      )
      const attractOnSound = stateOnSoundRequest113c(targetMon, 57, false)
      if (attractOnSound) this.pushSoundRequest(attractOnSound)
      addPredictedTimedState113c(targetMon, 57, curseUntilTick, undefined, Boolean(attractOnSound))
      playStateCastOverlay113c(this, targetMon, 57)
      if (curseOverlay) {
        this.attachUnitOverlay(targetMon, curseOverlay, true)
      }
    }
  } else {
    for (const m of candidates) {
      // Standard type-1 curse: cannot overwrite Attract (state 57, cursetype=2)
      if (m.states.has(57)) continue
      const wasAlreadyCursed = m.states.has(curseStateId)
      // D2Client 0x6fb23760: onsound only on the inactive -> active transition (a refresh is silent).
      const curseOnSound = stateOnSoundRequest113c(m, curseStateId, wasAlreadyCursed)
      for (const s of ALL_TYPE1_CURSE_STATES) {
        if (s === curseStateId) continue
        removeUnitStateAndStats113c(m, s)
      }
      removeUnitStateAndStats113c(m, 89)
      m.overlays = m.overlays.filter((o) => !ALL_CURSE_TARGET_OVERLAY_SET.has(o.token))
      if (curseOnSound) this.pushSoundRequest(curseOnSound)
      addPredictedTimedState113c(m, curseStateId, curseUntilTick, undefined, Boolean(curseOnSound))
      if (!wasAlreadyCursed) {
        playStateCastOverlay113c(this, m, curseStateId)
      }
      if (curseOverlay) {
        this.attachUnitOverlay(m, curseOverlay, true)
      }
    }
  }
  return
}

export function registerNecPalSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  map.set(112, spawnSkill112)
  map.set(83, spawnSkill83)
  map.set(96, spawnSkill96)
  map.set(97, spawnSkill97)
  map.set(106, spawnSkill106)
  map.set(107, spawnSkill107)
  map.set(111, spawnSkill111)
  map.set(116, spawnSkill116)
  map.set(117, spawnSkill117)
  map.set(121, spawnSkill121)
  map.set(95, spawnSkill95)
  registerSkillIds(map, [70, 80], spawnSkills_70_80)
}
