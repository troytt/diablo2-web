/**
 * Client cast-start application (`applySkillCastToUnitImpl`).
 */
import {
  isUnshippedMonsterSoundId113c,
  resolveUnitMonSoundRow113c,
} from '../../../common/audio/mon-sounds-113c.ts'
import { getSkillSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import {
  D2Common_10153,
  D2COMMON_10160_PathUpdateDirection,
  D2COMMON_10212_PATH_SetMoveFlags,
  getMonsterModeBaseAnimSpeed256,
  getMonsterModeBaseFrameCount113c,
  resolveMonsterSequenceFrame113c,
  resolveMonsterSkillAnimMode113c,
} from '../../../common/path/index.ts'
import { getSkillCastOverlay } from '../../../common/skills/missiles-data.ts'
import { getSkillAnimModes, resolveSkillSequenceFrame } from '../../../common/skills/skill-anim-modes.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { isInMeleeRange113c } from '../../../common/skills/weapon-combat-meta.ts'
import { computeOneShotDurationMs, computeSequenceDurationMs } from '../../../common/units/char-anim-speed.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { canMonsterClassBeCursed113c } from '../../../common/units/monstats2-flags.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { unitTypeToId } from '../../../netproto/index.ts'
import { doesNpcModeMove113c } from '../../motion/npc-motion.ts'
import { syncBoneArmorOverlays113c } from '../bone-armor-overlays-113c.ts'
import type { ClientUnit, UnitCastState } from '../client-unit.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import {
  checkSkillLineOfSight0x6FB51D2E,
  initMultiSwingStart113c,
  initStrafeStart0x6FAC5500,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveOwnerBaseSkillLevel113c,
} from '../skill-targeting-113c.ts'
import { playStateCastOverlay113c } from '../state-cast-overlay-113c.ts'
import { isUnitDead0x6FB55440 } from '../state-funcs-113c.ts'
import {
  addPredictedTimedState113c,
  blazeStateDurationFrames113c,
  DEFAULT_PREDICTED_BUFF_TICKS_113C,
  isPredictedState113c,
  isServerAuthoritativeWorld113c,
  removeUnitStateAndStats113c,
} from '../state-ids-113c.ts'
import {
  type ClientWorldInternal,
  CURSE_CLT_MISSILE_A,
  CURSE_SKILL_STATES,
  PALADIN_AURA_SKILL_STATES,
  SELF_BUFF_SKILL_STATES,
} from '../world-skill-state-tables.ts'
import {
  CLT_DO73_74_TELEPORT_113C,
  SEQ_QUEENDEATH_FRAMES_113C,
  spawnHellMeteorCltSt44_113c,
  spawnMagottUpPile0x6FB0724C,
} from './monster-skills.ts'
import {
  computeChargeVelocity113c,
  computeLeapTrajectoryParams113c,
  type LeapTrajectoryParams113c,
  queueMeleeAttackFallback0x6FB53040,
  resolveChargeStat67_113c,
  resolveLeapRunVelocity0x6FB75F82,
  resolveWhirlwindStepSpeed113c,
} from './movement-path-helpers.ts'
import { cltStSucceeds113c, runMovementSkillCltSt113c } from './skill-clt-st.ts'
import {
  CLT_ST19_MISSILE_C_113C,
  isValidReviveCorpse0x6FB784A0,
  refreshChannelCltSt15Or8_113c,
  resolveCorpseForCltSt113c,
  type SkillParams1234_113c,
  spawnBoneCastOffset0x6FB78980,
  spawnCurseCastCltSt18_0x6FB785C0,
  spawnReviveMissile0x6FB78620,
} from './skill-helpers.ts'
import { applyEnchantStateToTarget113c, resolveEnchantTargetUnit113c } from './skill-target-aura.ts'
import {
  advanceCltDo16JabSeqEvents0x6FAC4F40,
  resolvePlayerWeaponClassForUnit113c,
} from './world-sound-emitter.ts'

export function applySkillCastToUnitImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel = 1,
  spawnVisuals = true,
  nowMs?: number,
  itemOrigin = false,
): void {
  const isSelf = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
  // 1.13c sCastSkillClient (0x6FB51D2E..0x6FB51D9E): enforce Skills.txt LineOfSight (1..5 -> masks 0x4/0x1C09/0x180/0x804/0x805).
  if (!checkSkillLineOfSight0x6FB51D2E(this, unit, targetX, targetY, skillId)) {
    unit.castState = undefined
    unit.activeSeqMode = undefined
    unit.usedSkillFlags = 0
    if (isSelf) this._self.castState = undefined
    const neutralMode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
    unit.mode = neutralMode
    if (unit.unitType === 'monster') {
      const npcUnit = this.npcMotion.getUnit(unit.id)
      if (npcUnit) this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
    }
    return
  }
  const prevCastSkillId = unit.castState?.skillId
  const prevUsedSkillFlags = unit.usedSkillFlags ?? 0
  // 1.13c SkillCltStFunc[25] (0x6FADBF40, #107/#352), CltSt[29] (0x6FB776C0, #132),
  // CltSt[30] (0x6FB77550, #143), CltSt[31] (0x6FB77370, #151):
  // Reject local-player re-entry when already executing the same movement skill (usedSkillFlags & 1).
  if (
    (skillId === 107 || skillId === 352 || skillId === 132 || skillId === 143 || skillId === 151) &&
    isSelf &&
    prevCastSkillId === skillId &&
    (prevUsedSkillFlags & 1) !== 0
  ) {
    return
  }
  // 1.13c CltSt[29/30/31]: reject local player start when STATE_UNINTERRUPTABLE (54) is active.
  if ((skillId === 132 || skillId === 143 || skillId === 151) && isSelf && unit.states.has(54)) {
    unit.castState = undefined
    unit.activeSeqMode = undefined
    unit.usedSkillFlags = 0
    this._self.castState = undefined
    unit.mode = isTownLevel(this.areaId) ? 5 : 1
    return
  }
  unit.lastSkillId = skillId
  unit.skillLevel = Math.max(0, skillLevel)
  unit.moveMode = 'stop'
  if (unit.castState?.skillId === 151) {
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 2531,
      skillId: 151,
      unitId: unit.id,
      unit: {
        unitType: unit.unitType,
        id: unit.id,
        x: unit.x,
        y: unit.y,
        ...(isSelf ? { isLocalPlayer: true } : {}),
      },
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
  }
  const now = this.resolveEventNowMs(nowMs)
  let movementCltStRes:
    | {
        readonly destX: number
        readonly destY: number
        readonly waypoints?: readonly { readonly x: number; readonly y: number }[] | undefined
        readonly params: SkillParams1234_113c
      }
    | undefined
  let preValidatedCltSt = false
  if (skillId === 132 || skillId === 143 || skillId === 151) {
    const cltStFunc: 29 | 30 | 31 = skillId === 132 ? 29 : skillId === 143 ? 30 : 31
    const res = runMovementSkillCltSt113c(
      this,
      unit,
      cltStFunc,
      skillId,
      targetX,
      targetY,
      Math.max(0, skillLevel),
      prevCastSkillId,
      prevUsedSkillFlags,
    )
    if (!res.ok) {
      unit.castState = undefined
      unit.usedSkillFlags = 0
      unit.states.remove(18)
      if (skillId === 151) unit.states.remove(174)
      if (isSelf) {
        this._self.castState = undefined
        this._self.states.delete(18)
        if (skillId === 151) this._self.states.delete(174)
      }
      unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
      if (unit.unitType === 'monster') {
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit) this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
      }
      return
    }
    if (res.fallbackAttack) {
      queueMeleeAttackFallback0x6FB53040(this, unit, res.target, now)
      return
    }
    movementCltStRes = {
      destX: res.destX,
      destY: res.destY,
      ...(res.waypoints !== undefined ? { waypoints: res.waypoints } : {}),
      params: res.params,
    }
    targetX = res.destX
    targetY = res.destY
    preValidatedCltSt = true
  }
  const isMovementSkill =
    skillId === 107 || skillId === 352 || skillId === 132 || skillId === 143 || skillId === 151
  // Turn toward the cast/attack target via D2Common.#10425; movement skills (#107 Charge, #132 Leap,
  // #143 Leap Attack, #151 Whirlwind) snap initial facing to the travel vector (`bInstant = 1`).
  unit.faceToward(targetX, targetY, isMovementSkill)
  if (unit.unitType === 'monster') {
    const npcUnit = this.npcMotion.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, unit.targetDirection)
    }
  }
  const animModes = getSkillAnimModes(skillId)
  let mode =
    unit.unitType === 'monster'
      ? resolveMonsterSkillAnimMode113c(unit.classId, skillId, animModes.monsterMode)
      : animModes.playerMode
  unit.mode = mode
  if (unit.unitType === 'monster') {
    unit.lastSkillId = skillId
    const npcUnit = this.npcMotion.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.lastSkillId = skillId
      D2COMMON_10212_PATH_SetMoveFlags(npcUnit, 0)
      if (!doesNpcModeMove113c(unit.classId, mode) && npcUnit.pDynamicPath) {
        D2Common_10153(npcUnit.pDynamicPath)
        unit.moving = false
        unit.moveMode = 'stop'
      }
      this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, mode, true)
      npcUnit.dwFlags = (npcUnit.dwFlags & ~0x01) >>> 0
      mode = npcUnit.dwAnimMode
      unit.mode = mode
      unit.animStepSpeed256 = npcUnit.wAnimSpeed
    }
    if (spawnVisuals) {
      this.emitMonsterModeSound(unit, mode, skillId)
    }
  }
  const castOverlayToken = getSkillCastOverlay(skillId)
  let frames = 12
  let baseSpeed = 256
  let effRate = 0
  let stepSpeed256 = 256
  let durationMs = computeOneShotDurationMs(frames, stepSpeed256)

  unit.activeSeqMode = undefined
  if (unit.unitType === 'player') {
    const animParams = this.resolvePlayerAnimSpeed(mode, unit.id, skillId)
    frames = animParams.frames
    baseSpeed = animParams.baseSpeed
    effRate = animParams.effRate
    stepSpeed256 = animParams.stepSpeed256
    durationMs = animParams.durationMs
    if (mode === 18) {
      const wclass = resolvePlayerWeaponClassForUnit113c(this, unit)
      const seq0 = resolveSkillSequenceFrame(skillId, wclass, 0, stepSpeed256)
      if (seq0) {
        frames = seq0.totalSequenceFrames
        durationMs = computeSequenceDurationMs(frames, stepSpeed256)
        unit.activeSeqMode = seq0.mode
      }
    }
  } else if (unit.unitType === 'monster') {
    frames =
      unit.totalFrames && unit.totalFrames > 0
        ? unit.totalFrames
        : getMonsterModeBaseFrameCount113c(unit.classId, mode, skillId)
    baseSpeed =
      unit.animSpeed && unit.animSpeed > 0
        ? Math.round((unit.animSpeed / 16) * 256)
        : getMonsterModeBaseAnimSpeed256(unit.classId, mode)
    const npcUnit = this.npcMotion.getUnit(unit.id)
    if (npcUnit && npcUnit.wAnimSpeed > 0) {
      stepSpeed256 = npcUnit.wAnimSpeed
    } else if (unit.animStepSpeed256 && unit.animStepSpeed256 > 0) {
      stepSpeed256 = unit.animStepSpeed256
    } else {
      stepSpeed256 = baseSpeed
    }
    if (mode === 14) {
      const monSeq0 = resolveMonsterSequenceFrame113c(unit.classId, 0, stepSpeed256, skillId)
      if (monSeq0) {
        const monClipToMode: Record<string, number> = {
          dt: 0, nu: 1, wl: 2, gh: 3, a1: 4, a2: 5, bl: 6, sc: 7,
          s1: 8, s2: 9, s3: 10, s4: 11, dd: 12, kb: 13, sq: 14, rn: 15,
        }
        unit.activeSeqMode = monClipToMode[monSeq0.clipKey.toLowerCase()]
      }
    }
    durationMs =
      mode === 14
        ? computeSequenceDurationMs(frames, stepSpeed256)
        : computeOneShotDurationMs(frames, stepSpeed256)
  }

  if (skillId === 193) {
    // 1.13c Skills.txt #193 DiabLight: Param1=40 (40-frame channel duration).
    frames = Math.max(frames, 40)
    durationMs = Math.max(durationMs, 40 * 40)
  }

  let leapParams: LeapTrajectoryParams113c | undefined
  let chargeParams: { dwVelocity: number; stepSpeed: number } | undefined
  let isChargeInPlace = false
  let chargeTargetType: number | undefined
  let chargeTargetId: number | undefined
  let chargeEffTargetX = targetX
  let chargeEffTargetY = targetY

  let chargeFallbackTarget: ClientUnit | undefined
  if (skillId === 107 || skillId === 352) {
    // 1.13c CltSt25 (0x6FADBF40, #107 Charge & #352 SerpentCharge):
    // - In-melee Attack1 redirect applies to PLAYERS ONLY (`[esi] == 0` at 0x6FADBFC8).
    // - Target `(type, id)` saved ONLY if `!CheckState(target, 54 UNINTERRUPTABLE)`, else `(6, 0)`.
    // - Velocity uses `CharStats.RunVelocity` (9) for players or `MonStats.wRun` for monsters;
    //   Duriel (`hcIdx=211`) uses range 15 vs 7, monster max path clamped to 30 subtiles.
    const targetUnit = resolveExplicitTargetUnit0x6FB55F70(this, unit)
    if (
      unit.unitType === 'player' &&
      targetUnit &&
      !isUnitDead0x6FB55440(targetUnit) &&
      (targetUnit.x !== 0 || targetUnit.y !== 0)
    ) {
      const targetSizeX =
        typeof this.getUnitSizeX === 'function'
          ? this.getUnitSizeX(targetUnit)
          : targetUnit.unitType === 'monster'
            ? getMonsterSizeXByHcIdx(targetUnit.classId)
            : 2
      const rangeAdder =
        isSelf && typeof this.getSelfWeaponRangeAdder === 'function' ? this.getSelfWeaponRangeAdder() : 0
      const collisionFn =
        typeof this.hasCollisionData === 'function'
          ? this.hasCollisionData()
            ? (x: number, y: number) => this.isSubTileBlockedByMask113c(x, y, 0x0804)
            : null
          : this._collisionChecker !== null
            ? (x: number, y: number) => this.isSubTileBlockedByMask113c(x, y, 0x0804)
            : null
      const inMelee = isInMeleeRange113c(
        unit.x,
        unit.y,
        2,
        targetUnit.x,
        targetUnit.y,
        targetSizeX,
        rangeAdder,
        0,
        collisionFn,
        targetUnit.unitType === 'monster' ? targetUnit.classId : undefined,
      )
      if (inMelee) {
        isChargeInPlace = true
        chargeFallbackTarget = targetUnit
      }
    }
    if (!isChargeInPlace) {
      if (targetUnit && !isUnitDead0x6FB55440(targetUnit) && !targetUnit.states.has(54)) {
        chargeTargetType = unitTypeToId(targetUnit.unitType)
        chargeTargetId = targetUnit.id
      } else {
        // 0x6FADC040: state 54 (UNINTERRUPTABLE) or absent target stores sentinel (6, 0).
        chargeTargetType = 6
        chargeTargetId = 0
      }
      if (unit.unitType === 'monster') {
        const ddx = chargeEffTargetX - unit.x
        const ddy = chargeEffTargetY - unit.y
        const rawDist = Math.hypot(ddx, ddy)
        // 0x6FADC120..0x6FADC150: monster max charge path = 30 subtiles (#10168); Duriel (211) min range 15 vs 7.
        if (rawDist > 30) {
          chargeEffTargetX = unit.x + (ddx / rawDist) * 30
          chargeEffTargetY = unit.y + (ddy / rawDist) * 30
        }
      }
      if (spawnVisuals) {
        if (unit.unitType === 'player') {
          const doSnd = getSkillSoundEntry113c(skillId)?.dosound ?? 0
          if (doSnd > 0) {
            this.pushSoundRequest({
              soundId: doSnd,
              skillId,
              unitId: unit.id,
              unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y, ...(isSelf ? { isLocalPlayer: true } : {}) },
              x: unit.x,
              y: unit.y,
              local: isSelf,
            })
          }
        } else {
          const monSoundRow = resolveUnitMonSoundRow113c(unit)
          const skillSnd = monSoundRow?.skill1 ?? 0
          if (skillSnd > 0 && !isUnshippedMonsterSoundId113c(skillSnd)) {
            this.pushSoundRequest({
              soundId: skillSnd,
              skillId,
              unitId: unit.id,
              unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
              x: unit.x,
              y: unit.y,
              local: false,
            })
          }
        }
      }
    }
  }

  let wwStepSpeed: number | undefined
  let wwVelocity: number | undefined
  if (skillId === 151) {
    // D2Game SrvSt38 (0x6FC48290 -> 0x6FC648E0 -> D2Common.#10819 0x6FD83110):
    // WalkVelocity (6 -> 1536 fp8) / MonStats.Velocity scaled by max(25, stat67 + effItemFrw), no +50% Run bonus.
    const wwVel = resolveWhirlwindStepSpeed113c(this, unit)
    wwStepSpeed = wwVel.stepSpeed
    wwVelocity = wwVel.dwVelocity
  }

  if (isChargeInPlace) {
    // 1.13c CltSt[25] 0x6FADBFEA -> 0x6FB53040: queue Attack (skillId=0) in-place Attack1.
    queueMeleeAttackFallback0x6FB53040(this, unit, chargeFallbackTarget, now)
    return
  } else if (skillId === 107 || skillId === 352 || skillId === 132 || skillId === 143 || skillId === 151) {
    let dist = Math.hypot(chargeEffTargetX - unit.x, chargeEffTargetY - unit.y)
    if (skillId === 151 && movementCltStRes?.waypoints && movementCltStRes.waypoints.length > 0) {
      let pathLen = 0
      let px = unit.x
      let py = unit.y
      for (const wp of movementCltStRes.waypoints) {
        pathLen += Math.hypot(wp.x - px, wp.y - py)
        px = wp.x
        py = wp.y
      }
      dist = pathLen
    }
    if (skillId === 132 || skillId === 143) {
      const octDist = Math.max(1, d2OctagonalDistance0x6FDCF5E0(unit.x, unit.y, chargeEffTargetX, chargeEffTargetY))
      const runVel = resolveLeapRunVelocity0x6FB75F82(unit) ?? 9
      leapParams = computeLeapTrajectoryParams113c(octDist, runVel > 0 ? runVel : 1)
    } else if (skillId === 107 || skillId === 352) {
      const stat67 = resolveChargeStat67_113c(this, unit)
      const monRow = unit.unitType === 'monster' ? MONSTATS_113C_ROWS[unit.classId] : undefined
      const baseRun =
        unit.unitType === 'monster'
          ? Math.max(1, monRow?.run || monRow?.velocity || 9)
          : 9
      chargeParams = computeChargeVelocity113c(stat67, baseRun)
      unit.usedSkillFlags = 0x1001
    }
    const stepSpeed =
      skillId === 151
        ? (wwStepSpeed ?? 0.375)
        : leapParams !== undefined
          ? leapParams.stepSpeed
          : chargeParams !== undefined
            ? chargeParams.stepSpeed
            : 1.125
    durationMs = Math.max(durationMs, Math.ceil(dist / stepSpeed) * 40 + 80)
    frames = Math.max(frames, Math.ceil(durationMs / 40))
    unit.states.add(18)
    if (skillId === 151) {
      unit.states.add(174)
    }
    if (isSelf) {
      this._self.states.add(18)
      if (skillId === 151) {
        this._self.states.add(174)
      }
    }
  }

  const castState: UnitCastState = {
    skillId,
    skillLevel: Math.max(0, skillLevel),
    targetX: chargeEffTargetX,
    targetY: chargeEffTargetY,
    ...(unit.targetUnit !== undefined ? { targetUnit: unit.targetUnit } : {}),
    mode,
    startedAtMs: now,
    untilMs: now + durationMs,
    castOverlayToken,
    durationMs,
    elapsedMs: 0,
    stepSpeed256,
    frames,
    baseSpeed,
    effRate,
    ...(chargeParams !== undefined
      ? {
          chargeStepSpeed: chargeParams.stepSpeed,
          chargeVelocity: chargeParams.dwVelocity,
          chargeDashEndFrame: Math.max(1, Math.min(4, Math.floor(frames / 2))),
          chargeTotalFrames: frames,
          chargeFailsafeUntilTick: this.frameCount + 50,
          chargeTargetType,
          chargeTargetId,
          skillParam3: 0,
          // 0x6FADC066..0x6FADC0B5 -> D2Common.#11031 (SKILLS_SetParam4): 15 for Duriel (hcIdx=211), else 7.
          skillParam4: unit.unitType === 'monster' && unit.classId === 211 ? 15 : 7,
          dwFrame: 0,
          dwFrameRemain: frames << 8,
        }
      : {}),
    ...(movementCltStRes !== undefined
      ? {
          skillParam1: movementCltStRes.params.param1,
          skillParam2: movementCltStRes.params.param2,
          ...(movementCltStRes.params.param3 !== undefined ? { skillParam3: movementCltStRes.params.param3 } : {}),
          ...(movementCltStRes.params.param4 !== undefined ? { skillParam4: movementCltStRes.params.param4 } : {}),
          movementDestLocked: true,
          ...(movementCltStRes.waypoints !== undefined
            ? {
                whirlwindPathPoints: movementCltStRes.waypoints,
                whirlwindPathIdx: 0,
              }
            : {}),
          // 0x6FB53220: 50-tick (0x32) failsafe timer (callback 0x6FB53160).
          chargeFailsafeUntilTick: this.frameCount + 50,
        }
      : {}),
    ...(skillId === 151
      ? {
          whirlwindBaseDir64: unit.direction,
          chargeStepSpeed: wwStepSpeed ?? 0.375,
          ...(wwVelocity !== undefined ? { chargeVelocity: wwVelocity } : {}),
        }
      : {}),
    ...(leapParams !== undefined
      ? {
          leapStartX: unit.x,
          leapStartY: unit.y,
          leapTotalDist: Math.hypot(targetX - unit.x, targetY - unit.y),
          leapSizeIdx: leapParams.sizeIdx,
          leapVelMag: leapParams.velMag,
          leapPeakZ: leapParams.peakZ,
          leapTotalTicks: leapParams.totalTicks,
          leapTick: 0,
          leapPosZ: 0,
          leapVelZ: leapParams.initialVelZ,
          leapAccelZ: leapParams.accelZ,
          leapPhaseFlags: 0x80,
          ...(unit.targetUnit !== undefined
            ? {
                chargeTargetType: unitTypeToId(unit.targetUnit.unitType),
                chargeTargetId: unit.targetUnit.id,
              }
            : {}),
        }
      : {}),
  }
  if (leapParams !== undefined) {
    unit.altitude = 0
  }
  if (skillId === 230) {
    // 1.13c CltDo[24]: continuous channeling emits 1 missile per tick in stepDiscreteSimulationTick.
    castState.missileSpawned = true
  } else if (skillId === 198) {
    // 1.13c SkillCltStFunc[41] (0x6FB066E0) + CltDo[59] (#198 DiabRun @ 0x6FB06790):
    // frame 5 launch, frame 13 loop -> 6, arrival -> 14; usedSkillFlags cleared to 0 in CltSt[41].
    castState.dwFrame = 0
    castState.dwFrameRemain = Math.max(16, frames) << 8
    castState.diabRunPhase = 0
    castState.durationMs = Math.max(castState.durationMs ?? 0, 2400)
    castState.untilMs = now + castState.durationMs
  } else if (skillId === 216) {
    // 1.13c SkillCltDoFunc[64] (#216 QueenDeath @ 0x6FB07860): MonSeq seq_queendeath death convulsion machine.
    castState.dwSeqFrame = 0
    castState.dwFrame = 0
    castState.dwFrameRemain = SEQ_QUEENDEATH_FRAMES_113C.length << 8
    castState.queenDeathConvulsions = 0
    castState.durationMs = Math.max(castState.durationMs ?? 0, 8000)
    castState.untilMs = now + castState.durationMs
  } else if (skillId === 311) {
    // 1.13c SkillCltStFunc[52] (#311 mon inferno sentry @ 0x6FB74370):
    // calc2 = par1 (15) + skill('Wake of Fire Sentry' #262).blvl (clamped >= 1); saves expiryTick into Param1 & sets STATE_INFERNO (12).
    const wofBlvl = resolveOwnerBaseSkillLevel113c(this, unit, 262)
    const dur = Math.max(1, 15 + wofBlvl)
    const expiryTick = this.frameCount + dur
    castState.skillParam1 = expiryTick
    castState.missileSpawned = true
    castState.durationMs = Math.max(castState.durationMs ?? 0, (dur + 1) * 40)
    castState.untilMs = now + castState.durationMs
    unit.infernoStateUntilTick = expiryTick
    unit.states.add(12)
  }
  unit.castState = castState
  unit.animStartedAtMs = now
  unit.modeStartedAtMs = now
  unit.modeUntilMs = now + durationMs
  unit.modeDurationMs = durationMs
  unit.modeElapsedMs = 0
  unit.animStepSpeed256 = stepSpeed256
  unit.animEffRate = effRate
  if (isSelf) {
    this._self.castState = castState
  }

  // 1.13c SkillCltStFuncs: initialize multi-swing (#30 Fend, #106 Zeal, #248 Fury, #255 Dragon Talon) and #26 Strafe.
  if (skillId === 30 || skillId === 106 || skillId === 248 || skillId === 255) {
    initMultiSwingStart113c(this, unit, skillId, skillLevel)
  } else if (skillId === 26) {
    initStrafeStart0x6FAC5500(this, unit, skillLevel)
  }

  // 1.13c SKILLS_ClientStart 0x6FB52037..0x6FB52071:
  // When CltStFunc returns 0, unconditionally clear usedSkill/castState and revert player/monster mode
  // to NU/TN so the Do action frame NEVER executes; also skip stsound/castoverlay/cast-light when stSuccessOnly=1.
  const preCltStX = unit.x
  const preCltStY = unit.y
  const stOk = preValidatedCltSt
    ? true
    : cltStSucceeds113c(
        this,
        unit,
        skillId,
        targetX,
        targetY,
        prevCastSkillId,
        prevUsedSkillFlags,
        Math.max(0, skillLevel),
      )
  const stRow = getSkillClientRow113c(skillId)
  // 1.13c CltSt[32] (0x6FB0724C..0x6FB072B8, #161 MagottUp): spawns sand/dirt pile at the pre-relocation
  // position before returning (even when #10509 fails to find a free tile).
  if (stRow?.cltStFunc === 32 && spawnVisuals) {
    spawnMagottUpPile0x6FB0724C(this, unit, preCltStX, preCltStY, skillLevel)
    castState.cltSt32Spawned = true
  }
  if (!stOk) {
    castState.cltStFailed = true
    unit.castState = undefined
    unit.activeSeqMode = undefined
    unit.usedSkillFlags = 0
    unit.states.remove(18)
    if (skillId === 151) unit.states.remove(174)
    if (isSelf) {
      this._self.castState = undefined
      this._self.states.delete(18)
      if (skillId === 151) this._self.states.delete(174)
    }
    const neutralMode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
    unit.mode = neutralMode
    if (unit.unitType === 'monster') {
      const npcUnit = this.npcMotion.getUnit(unit.id)
      if (npcUnit) this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
    }
    if (stRow?.stSuccessOnly) {
      return
    }
    // D2Client.dll 0x6FB52061..0x6FB520DB: when stsuccessonly == 0 (e.g. #26 Strafe out of ammo),
    // CltSt failure clears castState & reverts to neutral (skipping CltDo), then falls through to play
    // stsound and attach castoverlay.
    if (spawnVisuals) {
      this.emitSkillCastSound({
        skillId,
        ...(unit.unitType === 'player'
          ? { charclass: (isSelf ? this._self.charClass : unit.classId) ?? unit.classId }
          : {}),
        x: unit.x,
        y: unit.y,
        unitId: unit.id,
        unitType: unit.unitType,
        local: isSelf,
        itemOrigin,
      })
      const castOverlayName =
        itemOrigin && stRow && stRow.itemCastOverlay !== '' ? stRow.itemCastOverlay : castOverlayToken
      if (castOverlayName) {
        const castTok = castOverlayName.trim().toLowerCase()
        if (!unit.overlays.some((o) => o.token === castTok)) {
          this.attachUnitOverlay(unit, castOverlayName, false)
        }
      }
    }
    return
  }
  // 1.13c CltSt[24] (0x6FB78620, #95 Revive): spawn revive{small,medium,large} at CAST START (not Do!).
  if (stRow?.cltStFunc === 24 && spawnVisuals) {
    const corpse = resolveCorpseForCltSt113c(this, unit, targetX, targetY)
    if (corpse && isValidReviveCorpse0x6FB784A0(corpse)) {
      spawnReviveMissile0x6FB78620(this, unit, corpse, skillLevel)
    }
  }
  if (itemOrigin && unit.castState) unit.castState.itemOrigin = true
  // 1.13c CltSt[15] (0x6FB240F0: #41 Inferno, #230 Arctic Blast) & CltSt[8] (0x6FAF0DE0: #266 Blade Fury):
  // Always update STATE_INFERNO (12), dwFrame/dwFrameRemain, and infernoStateUntilTick even on expired
  // self-echo casts (spawnVisuals = false), gating only prgoverlay & prgsound on spawnVisuals.
  if (stRow && (stRow.cltStFunc === 15 || stRow.cltStFunc === 8)) {
    refreshChannelCltSt15Or8_113c(this, unit, castState, skillId, isSelf, spawnVisuals)
  }
  if (spawnVisuals && (stOk || !stRow?.stSuccessOnly)) {
    this.emitSkillCastSound({
      skillId,
      ...(unit.unitType === 'player'
        ? { charclass: (isSelf ? this._self.charClass : unit.classId) ?? unit.classId }
        : {}),
      x: unit.x,
      y: unit.y,
      unitId: unit.id,
      unitType: unit.unitType,
      local: isSelf,
      itemOrigin,
    })
    // 0x6FB521A7: an item cast replaces castoverlay with ItemCastOverlay (+0x124) when that is set.
    const castOverlayName =
      itemOrigin && stRow && stRow.itemCastOverlay !== '' ? stRow.itemCastOverlay : castOverlayToken
    if (castOverlayName) {
      // 1.13c attaches exactly the skill's castoverlay — the extra 'light_cast_3'
      // companion attach was an invented token absent from Overlay.txt (Issue #955).
      // 0x6FB521CE -> 0x6FB19130: when the unit already carries that overlay (still playing) it is not attached again.
      const castTok = castOverlayName.trim().toLowerCase()
      if (!unit.overlays.some(o => o.token === castTok)) {
        this.attachUnitOverlay(unit, castOverlayName, false)
      }
    }
    const cltRow = getSkillClientRow113c(skillId)
    if (cltRow && cltRow.cltStFunc === 46 && cltRow.prgSound > 0) {
      // 1.13c CltSt46 Baal Taunt (0x6FB75008): non-positional prgsound (`PlaySound(prgsound, 0, 0, 0, 0)`).
      this.pushSoundRequest({ soundId: cltRow.prgSound, skillId, local: isSelf })
    }
    if (skillId === 52) {
      // #52 Enchant: Skills.txt TargetAlly=1, TargetPet=1, aurastate=enchant (16);
      // States.txt row 16 castoverlay=enchant (one-shot on target unit).
      const enchantTarget = resolveEnchantTargetUnit113c(this, unit, targetX, targetY)
      applyEnchantStateToTarget113c(this, enchantTarget, true)
    }
    if (CURSE_CLT_MISSILE_A[skillId] !== undefined || CURSE_SKILL_STATES[skillId] !== undefined) {
      // 1.13c SKILLS_CltSt18_Curse (0x6fb785c0): spawns Skills.txt cltmissilec (#147 cursecast) at caster
      // aimed toward (tx, ty) via 0x6FB515C0 -> 0x6FB60450 for all 13 CltSt18 curses.
      spawnCurseCastCltSt18_0x6FB785C0(this, unit, skillId, targetX, targetY, skillLevel)
      if (unit.castState) {
        unit.castState.cltSt18Spawned = true
      }
    }
    const cltSt19MissileC = CLT_ST19_MISSILE_C_113C[skillId]
    if (cltSt19MissileC !== undefined) {
      // 1.13c SkillCltStFunc[19] (0x6FB78F50 -> 0x6FB78980): spawns cltmissilec (#218 bonecast) at
      // 2-subtile forward offset facing target on cast start.
      spawnBoneCastOffset0x6FB78980(this, unit, skillId, targetX, targetY, skillLevel)
      if (unit.castState) {
        unit.castState.cltSt19Spawned = true
      }
    }
    if (skillId === 213) {
      // 1.13c SkillCltStFunc[44] (0x6FB07540, Skills.txt #213 HellMeteor, Issue #1172):
      // Spawns hellmeteordown + hellmeteorball at target and hellmeteorup + hellmeteorball + hellmeteorlaunch2 + hellmeteorlaunch1 at caster on cast start.
      spawnHellMeteorCltSt44_113c(this, unit, targetX, targetY, skillLevel)
      if (unit.castState) {
        unit.castState.cltSt44Spawned = true
      }
    }
    const cltSt48MissileA = CLT_DO73_74_TELEPORT_113C[skillId]?.cltMissileA
    if (cltSt48MissileA !== undefined) {
      // 1.13c SkillCltStFunc[48] (0x6FB74550, #330 Imp Teleport / #331 Baal Clone Teleport, Issues #1190, #1191):
      // Spawns cltmissilea stationary at the caster's origin on cast start.
      const originM = this.spawnMissileByKey(cltSt48MissileA, unit.x, unit.y, unit.x, unit.y, {
        ownerType: unit.unitType,
        ownerId: unit.id,
        sourceSkillId: skillId,
        skillLevel: Math.max(1, skillLevel),
      })
      originM.vx = 0
      originM.vy = 0
      if (unit.castState) {
        unit.castState.cltSt48Spawned = true
      }
    }
    const serverAuth = isServerAuthoritativeWorld113c(this)
    const selfMirror = isSelf ? this._self : undefined
    const predictedUntilTick = this.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C
    if (!serverAuth && skillId === 68) {
      // #68 Bone Armor (state 14, nooverlays=1): StateSetFunc[6] 0x6FB23230 owns the bonearmor_cast →
      // bonearmor_front/back chain and the 1..3 phase-offset bone pairs (stats 132/133 via 0xA8).
      addPredictedTimedState113c(unit, 14, predictedUntilTick, selfMirror)
      syncBoneArmorOverlays113c(unit, () => this._nextOverlayId++)
    }
    if (!serverAuth && (skillId === 40 || skillId === 50 || skillId === 60)) {
      // 1.13c Cold Armors are strictly mutually exclusive: clear existing cold armor states (10, 88, 20)
      removeUnitStateAndStats113c(unit, 10, selfMirror)
      removeUnitStateAndStats113c(unit, 88, selfMirror)
      removeUnitStateAndStats113c(unit, 20, selfMirror)
      unit.overlays = unit.overlays.filter(
        (o) =>
          o.token !== 'frozenarmor' &&
          o.token !== 'shiverarmor' &&
          o.token !== 'chillarmor' &&
          o.token !== 'chillingarmor',
      )
    }
    if (!serverAuth && PALADIN_AURA_SKILL_STATES[skillId] !== undefined) {
      // Only clear locally predicted Paladin aura states (never wipe server-owned ally/merc/item auras).
      this.removePaladinAuraStatesAndOverlays(unit, isSelf)
      if (skillId === 100) this.attachUnitOverlay(unit, 'cast_resistfire', false)
      if (skillId === 105) this.attachUnitOverlay(unit, 'cast_resistcold', false)
      if (skillId === 110) this.attachUnitOverlay(unit, 'cast_resistlight', false)
      if (skillId === 125) this.attachUnitOverlay(unit, 'cast_resistall', false)
    }
    const morphRow = getSkillClientRow113c(skillId)
    if (morphRow?.cltStFunc === 45) {
      // 1.13c SkillCltStFunc[45] 0x6FB79420 (#223 Werewolf, #228 Werebear, #350 Delerium Change): picks Skills.txt
      // cltoverlayb (+0x112) when STATES_CheckState(unit, aurastate) (0x6FABC1FC), else cltoverlaya (+0x110), and
      // attaches it (0x6FB1B300). It returns 0 without an overlay when cltoverlaya is empty (#350) and never writes a
      // state: the morph state comes from the server (S2C 0xA8 / 0xA9).
      if (morphRow.cltOverlayA !== '') {
        const inForm = morphRow.auraState >= 0 && unit.states.has(morphRow.auraState)
        const tok = inForm && morphRow.cltOverlayB !== '' ? morphRow.cltOverlayB : morphRow.cltOverlayA
        this.attachUnitOverlay(unit, tok, false)
      }
    } else if (!serverAuth && skillId === 235) {
      // Cyclone Armor (state 151): StateSetFunc[8] 0x6FB23000 draws staged cyclonearmor1front..3front via state 151 (#1081)
      addPredictedTimedState113c(unit, 151, predictedUntilTick, selfMirror)
    } else if (!serverAuth && skillId === 249) {
      // Armageddon (state 145): 250 + Fissure(blvl)*50 frame meteor storm timer
      const syn234 = Math.max(0, isSelf ? (this._self.skillEntries.get(234)?.baseLevel ?? 0) : 0)
      const untilTick = this.frameCount + 250 + syn234 * 50
      addPredictedTimedState113c(unit, 145, untilTick, selfMirror)
      unit.armageddonSkillLevel = Math.max(1, skillLevel)
      unit.armageddonSkillId = 249
      unit.armageddonUntilTick = untilTick
    } else if (!serverAuth && skillId === 349) {
      // Diablogeddon (state 145, Issue #1197): auralencalc = ln12 (1000 + (slvl - 1) * 50)
      const slvl = Math.max(1, skillLevel)
      const untilTick = this.frameCount + 1000 + (slvl - 1) * 50
      addPredictedTimedState113c(unit, 145, untilTick, selfMirror)
      unit.armageddonSkillLevel = slvl
      unit.armageddonSkillId = 349
      unit.armageddonUntilTick = untilTick
    } else if (!serverAuth && skillId === 250) {
      // Hurricane (state 144): 250 + CycloneArmor(blvl)*50 frame cold vortex timer
      const syn235 = Math.max(0, isSelf ? (this._self.skillEntries.get(235)?.baseLevel ?? 0) : 0)
      const untilTick = this.frameCount + 250 + syn235 * 50
      addPredictedTimedState113c(unit, 144, untilTick, selfMirror)
      unit.hurricaneSkillLevel = Math.max(1, skillLevel)
      unit.hurricaneUntilTick = untilTick
    }

    // Assassin Self-Buffs & Shadow Disciplines (offline/test prediction only; server 0xA8/0xA9 owns states online)
    if (!serverAuth && skillId === 258) {
      // Burst of Speed (state 157) removes Fade (state 159); one-shot cast overlay 'quickness' (loop: false)
      removeUnitStateAndStats113c(unit, 159, selfMirror)
      unit.overlays = unit.overlays.filter(o => o.token !== 'fade')
      addPredictedTimedState113c(unit, 157, predictedUntilTick, selfMirror)
      this.attachUnitOverlay(unit, 'quickness', false)
    } else if (!serverAuth && skillId === 267) {
      // Fade (state 159 translucent render) removes Burst of Speed (state 157); state 159 draws 'fade' via STATE_OVERLAYS[159]
      removeUnitStateAndStats113c(unit, 157, selfMirror)
      unit.overlays = unit.overlays.filter(o => o.token !== 'quickness' && o.token !== 'fade')
      addPredictedTimedState113c(unit, 159, predictedUntilTick, selfMirror)
    } else if (!serverAuth && skillId === 277) {
      // Blade Shield (state 158): Skills.txt cltmissilea is empty; renders strictly via the persistent
      // 'bladeshield' state overlay (States.txt #158 has no setfunc/remfunc).
      addPredictedTimedState113c(unit, 158, predictedUntilTick, selfMirror)
      this.attachUnitOverlay(unit, 'bladeshield', true)
    } else if (!serverAuth && skillId === 278) {
      // Venom (state 31 'venomclaws' only; independent of state 178 'antidote' in States.txt)
      addPredictedTimedState113c(unit, 31, predictedUntilTick, selfMirror)
      this.attachUnitOverlay(unit, 'venomclaws', false)
    } else if (!serverAuth && skillId === 264) {
      // Cloak of Shadows (#264): caster gets aurastate=cloak_of_shadows (153, no overlay, setfunc 2);
      // monsters in 30 sub-tiles get auratargetstate=cloaked (156, overlay1='cloaked' via STATE_OVERLAYS[156], #1084).
      addPredictedTimedState113c(unit, 153, predictedUntilTick, selfMirror)
      for (const m of this._monsters.values()) {
        if (
          !m.dead &&
          !this.isFriendlyOrNonHostileMonster(m) &&
          canMonsterClassBeCursed113c(m.classId) &&
          Math.hypot(m.x - unit.x, m.y - unit.y) <= 30
        ) {
          addPredictedTimedState113c(m, 156, predictedUntilTick)
        }
      }
    }

    // Martial Arts Charge-Up skills (1.13c States.txt pgsvoverlay -> Overlay.txt progressive_*_1..3)
    // Each sets only its Skills.txt aurastate (States.txt progressive_* 122..127). States 147..152 are the Druid
    // barbs / wolverine / oaksage / vine_beast / cyclonearmor / clawmastery rows and are never touched (#1049).
    const chargeSkillMap: Record<number, { state: number; prefix: string }> = {
      254: { state: 122, prefix: 'progressive_damage_' },
      265: { state: 123, prefix: 'progressive_steal_' },
      280: { state: 124, prefix: 'progressive_other_' },
      259: { state: 125, prefix: 'progressive_fire_' },
      274: { state: 126, prefix: 'progressive_cold_' },
      269: { state: 127, prefix: 'progressive_lightning_' },
    }
    if (!serverAuth && chargeSkillMap[skillId]) {
      const { state, prefix } = chargeSkillMap[skillId]
      if (!unit.chargeCounts) unit.chargeCounts = new Map<number, number>()
      // 1.13c Martial Arts Charge-Up skills (SrvDo032..035): charges only increment on a successful melee hit!
      // A missed swing leaves chargeCounts and progressive overlays/states unchanged.
      const unitHitExt = unit as ClientUnit & { readonly lastAttackHit?: boolean; readonly lastAttackMissed?: boolean }
      const explicitHit = unitHitExt.lastAttackHit
      const explicitMiss = unitHitExt.lastAttackMissed === true || explicitHit === false
      let didHit = false
      if (!explicitMiss) {
        if (explicitHit === true) {
          didHit = true
        } else if (this._monsters.size > 0) {
          for (const m of this._monsters.values()) {
            if (m.dead || m.mode === 0 || m.mode === 12 || m.lifePct <= 0) continue
            if (this.isFriendlyOrNonHostileMonster(m)) continue
            const mHitExt = m as ClientUnit & { readonly lastHitResult?: string; readonly missed?: boolean }
            if (mHitExt.lastHitResult === 'miss' || mHitExt.missed === true) continue
            if (
              Math.hypot(m.x - targetX, m.y - targetY) <= 4 &&
              Math.hypot(m.x - unit.x, m.y - unit.y) <= 12
            ) {
              didHit = true
              break
            }
          }
        } else {
          // Synthetic unit test context with no monster registry populated: require target within melee reach
          didHit = Math.hypot(targetX - unit.x, targetY - unit.y) <= 12
        }
      }
      if (didHit) {
        const currentCharges = unit.chargeCounts.get(skillId) ?? 0
        const nextCharge = Math.min(3, currentCharges + 1)
        unit.chargeCounts.set(skillId, nextCharge)
        addPredictedTimedState113c(unit, state, predictedUntilTick, selfMirror)
        unit.overlays = unit.overlays.filter((o) => !o.token.startsWith(prefix))
        this.attachUnitOverlay(unit, `${prefix}${nextCharge}`, true)
      }
    }

    // Martial Arts Finishing moves (Normal Attack 0, Dragon Talon 255, Dragon Claw 260, Dragon Tail 270, Dragon Flight 275):
    // Progressive charge releases & state removal happen strictly on server S2C 0xA3 (0x6FB52950) and S2C 0xA9,
    // never speculatively at finisher cast start (which caused phantom releases on miss and duplicate FX on hit).
    // Note: #270 Dragon Tail missile ('dragontail missile') spawns strictly in CltDo[7] (0x6FAF0910) on the Do action frame.
    if (skillId === 275) {
      // Dragon Flight (Skills.txt #275: tgtoverlay = 'dragonflight' attached to kick target; caster position is server-authoritative)
      let bestTarget: ClientUnit | undefined
      let bestDist = 4
      for (const m of this._monsters.values()) {
        if (m.dead || this.isFriendlyOrNonHostileMonster(m)) continue
        const d = Math.hypot(m.x - targetX, m.y - targetY)
        if (d <= bestDist) {
          bestDist = d
          bestTarget = m
        }
      }
      if (bestTarget) {
        this.attachUnitOverlay(bestTarget, 'dragonflight', false)
      }
    }

    const buffStateId = SELF_BUFF_SKILL_STATES[skillId]
    if (
      !serverAuth &&
      buffStateId !== undefined &&
      skillId !== 223 &&
      skillId !== 228 &&
      skillId !== 258 &&
      skillId !== 267 &&
      skillId !== 314
    ) {
      const wasBuffStateSet = unit.states.has(buffStateId)
      const buffUntilTick =
        skillId === 46 ? this.frameCount + blazeStateDurationFrames113c(skillLevel) : predictedUntilTick
      addPredictedTimedState113c(unit, buffStateId, buffUntilTick, selfMirror)
      if (isSelf && PALADIN_AURA_SKILL_STATES[skillId] !== undefined && isPredictedState113c(unit, buffStateId)) {
        this._predictedSelfAuraState = buffStateId
      }
      if (!wasBuffStateSet) {
        playStateCastOverlay113c(this, unit, buffStateId)
      }
    }
    const effectiveLevel =
      unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
        ? Math.max(0, this._self.skills.get(skillId) ?? skillLevel)
        : Math.max(0, skillLevel)
    // 1.13c D2Client spawns cltmissilea on the cast animation's ACTION FRAME
    // (AnimData.d2 frame event), not at cast start — otherwise the projectile
    // visibly leaves while the actor is still winding up (Issue #905 feedback:
    // knife/fireball flying out before the character's motion).
    const actionFrameDelayMs = this.resolveCastActionFrameDelayMs(
      unit,
      mode,
      skillId,
      animModes.seqNum,
      stepSpeed256,
      durationMs,
    )
    if (actionFrameDelayMs > 0) {
      const firstDelayMs =
        skillId === 140 || skillId === 133 || skillId === 147
          ? Math.max(40, Math.round((3 / 12) * durationMs))
          : actionFrameDelayMs
      castState.missileFireDelayMs = firstDelayMs
      castState.missileSkillLevel = effectiveLevel
      castState.missileSpawned = false
      if (skillId === 140 || skillId === 133 || skillId === 147) {
        castState.secondMissileFireDelayMs = Math.max(
          firstDelayMs + 40,
          Math.round((8 / 12) * durationMs),
        )
        castState.secondMissileSpawned = false
      }
    } else {
      // 1.13c SKILLS_ClientDo (0x6FB52E4B..0x6FB52E55): gate Do keyframe sound strictly on Do return value.
      const doOk = this.spawnMissilesForSkill(unit, skillId, targetX, targetY, effectiveLevel)
      castState.missileSpawned = true
      if (doOk !== false) {
        this.emitSkillKeyframeSound({
          skillId,
          flag: 1,
          x: unit.x,
          y: unit.y,
          unitId: unit.id,
          unitType: unit.unitType,
          local: isSelf,
        })
      }
    }
    if (getSkillClientRow113c(skillId)?.cltDoFunc === 16) {
      advanceCltDo16JabSeqEvents0x6FAC4F40(this, unit, 0)
    }
  }
}
