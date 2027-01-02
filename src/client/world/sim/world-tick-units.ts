/**
 * Per-unit discrete tick skill and timer helpers (`src/client/world/sim/world-tick-units.ts`).
 */

import { isInMeleeRange113c } from '../../../common/skills/weapon-combat-meta.ts'
import { isMaggotSmallMonster } from '../../../common/units/monster-death-fx.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monsters-data.ts'
import { unitTypeFromId, unitTypeToId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import { stepTraj3dZ } from '../quest-fx-horadric-113c.ts'
import {
  findNextTargetByGuid0x6FB51A50,
  resolveWeaponSwingSoundId0x6FAD2280,
  runMultiSwingDoStep113c,
} from '../skill-targeting-113c.ts'
import { dispatchStateRemFunc0x6FB220B0 } from '../state-funcs-113c.ts'
import { BLAZE_STATE_ID_113C, removeUnitStateAndStats113c } from '../state-ids-113c.ts'
import {
  advanceQueenDeathSequenceTick0x6FB07860,
  clearUnitSkSrvDoFuncFlag0x40_113c,
  CLT_DO54_INFERNO_113C,
  forceStopLeap0x6FB77290,
  resolveWhirlwindStepSpeed113c,
  runCltDo43Leap0x6FB76ED0,
  runCltDo44LeapAttack0x6FB76D00,
  runCltDo45Whirlwind0x6FB764B0,
  spawnCltDo24InfernoTick0x6FB24930,
  spawnCltDo48AndrialSprayStep0x6FB073A0,
  spawnCltDo54InfernoTick113c,
  spawnCltDo56DiabLightTick113c,
  spawnCltDo71ImpInfernoTick113c,
  spawnCltDo77MonInfernoSentryTick0x6FB75BA0,
  stepAlongSubTileSegment113c,
  stepBladeFuryDo0x6FAF13A0,
  stepCltDo59DiabRun0x6FB06790,
  stepStrafeDo0x6FAC5820,
  syncUnitPosToPath113c,
  tickSpiderLayTrail0x6FB078F0,
  tryEmitMonsterNeutralSound113cImpl,
} from '../world-skill-missiles.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'

/** Advances 2-phase `SkillCltDoFunc[37]` (`Charge` / `SerpentCharge`) state machine. */
export function stepDiscreteChargeSkill(
  this: ClientWorldInternal,
  unit: ClientUnit,
): void {
    // 1a''. 1.13c SkillCltDoFunc[37] (`0x6FADB6E0`, `#107 Charge` & `#352 SerpentCharge`) 2-phase SQ state machine
    // for BOTH players AND monsters: dash phase (usedSkillFlags & 1), S2C 0xA5/wall stop (usedSkillFlags & 2),
    // 50-tick failsafe timer, melee arrival SQ advance to `dashEnd + 1`, event-3 hitClass sound, and impact phase.
    if (
      (unit.unitType === 'player' || unit.unitType === 'monster') &&
      !unit.dead &&
      unit.castState &&
      !unit.castState.chargeInPlaceAttack &&
      (unit.castState.skillId === 107 || unit.castState.skillId === 352)
    ) {
      const cs = unit.castState
      const isSelfUnit = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
      const curFlags = unit.usedSkillFlags ?? 0
      const baseMonId = unit.unitType === 'monster' ? MONSTATS_113C_ROWS[unit.classId]?.baseId : undefined
      const isNoTruncateMonster =
        unit.unitType === 'monster' &&
        (unit.classId === 436 ||
          unit.classId === 441 ||
          baseMonId === 'reanimatedhorde1' ||
          baseMonId === 'siegebeast1')

      const emitChargeEvent3Sound = (): void => {
        const sndId = resolveWeaponSwingSoundId0x6FAD2280(this, unit)
        if (sndId > 0) {
          this.pushSoundRequest({
            soundId: sndId,
            skillId: cs.skillId,
            unitId: unit.id,
            unit: {
              unitType: unit.unitType,
              id: unit.id,
              x: unit.x,
              y: unit.y,
              ...(isSelfUnit ? { isLocalPlayer: true } : {}),
            },
            x: unit.x,
            y: unit.y,
            local: isSelfUnit,
          })
        }
      }

      if (cs.chargeFailsafeUntilTick !== undefined && this.frameCount >= cs.chargeFailsafeUntilTick) {
        // 50-tick failsafe statlist expiry (0x6FB53220 -> 0x6FADB4C0)
        unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
        unit.states.remove(18)
        if (isSelfUnit) this._self.states.delete(18)
        this.clearUnitCastState(unit)
      } else if ((curFlags & 1) !== 0) {
        // Dash phase (flags & 1)
        let targetX = cs.targetX
        let targetY = cs.targetY
        let targetUnit: ClientUnit | undefined
        if (cs.chargeTargetType !== undefined && cs.chargeTargetType !== 6 && cs.chargeTargetId !== undefined) {
          targetUnit = this.getUnit(unitTypeFromId(cs.chargeTargetType), cs.chargeTargetId)
        } else if (unit.targetUnit) {
          targetUnit = this.getUnit(unit.targetUnit.unitType, unit.targetUnit.id)
        }
        if (targetUnit && !targetUnit.dead && (targetUnit.x !== 0 || targetUnit.y !== 0)) {
          targetX = targetUnit.x
          targetY = targetUnit.y
          cs.targetX = targetX
          cs.targetY = targetY
        }

        const collisionFn =
          typeof this.hasCollisionData === 'function'
            ? this.hasCollisionData()
              ? (x: number, y: number) => this.isSubTileBlockedByMask113c(x, y, 0x0804)
              : null
            : this._collisionChecker !== null
              ? (x: number, y: number) => this.isSubTileBlockedByMask113c(x, y, 0x0804)
              : null
        const ownerSize =
          typeof this.getUnitSizeX === 'function'
            ? this.getUnitSizeX(unit)
            : unit.unitType === 'monster'
              ? getMonsterSizeXByHcIdx(unit.classId)
              : 2
        const rangeAdder =
          isSelfUnit && typeof this.getSelfWeaponRangeAdder === 'function'
            ? this.getSelfWeaponRangeAdder()
            : 0
        const checkMelee = (tgt: ClientUnit | undefined): boolean => {
          if (!tgt || tgt.dead) return false
          const tgtSize =
            typeof this.getUnitSizeX === 'function'
              ? this.getUnitSizeX(tgt)
              : tgt.unitType === 'monster'
                ? getMonsterSizeXByHcIdx(tgt.classId)
                : 2
          return isInMeleeRange113c(
            unit.x,
            unit.y,
            ownerSize,
            tgt.x,
            tgt.y,
            tgtSize,
            rangeAdder,
            0,
            collisionFn,
            tgt.unitType === 'monster' ? tgt.classId : undefined,
          )
        }

        const handleChargeStopped = (): void => {
          // 0x6FADB830..0x6FADB890: stopped (S2C 0xA5 or collision) -> search radius 3 (0xA283) for melee fallback.
          unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
          unit.states.remove(18)
          if (isSelfUnit) this._self.states.delete(18)
          const fallback = findNextTargetByGuid0x6FB51A50(this, unit, unit.x, unit.y, 3, 0x0003, -1).target
          if (fallback && checkMelee(fallback)) {
            unit.faceToward(fallback.x, fallback.y, true)
            cs.chargeTargetType = unitTypeToId(fallback.unitType)
            cs.chargeTargetId = fallback.id
            const dashEnd = cs.chargeDashEndFrame ?? 4
            const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
            cs.dwFrame = (dashEnd + 1) << 8
            cs.dwFrameRemain = totalFrames << 8
            emitChargeEvent3Sound()
          } else {
            // Truncate dwFrameRemain = 0x100 (except reanimatedhorde1 #436 & siegebeast1 #441).
            if (!isNoTruncateMonster) {
              cs.dwFrameRemain = 0x100
            }
            cs.chargeStopped = true
          }
        }

        if (checkMelee(targetUnit)) {
          // 0x6FADB7D2..0x6FADB820: melee arrival clears dash flags and advances SQ to `dashEnd + 1`!
          unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
          unit.states.remove(18)
          if (isSelfUnit) this._self.states.delete(18)
          const dashEnd = cs.chargeDashEndFrame ?? 4
          const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
          cs.dwFrame = (dashEnd + 1) << 8
          cs.dwFrameRemain = totalFrames << 8
          if (targetUnit) unit.faceToward(targetUnit.x, targetUnit.y, true)
          emitChargeEvent3Sound()
        } else if ((curFlags & 2) !== 0) {
          handleChargeStopped()
        } else {
          const dx = targetX - unit.x
          const dy = targetY - unit.y
          const dist = Math.hypot(dx, dy)
          const stepSpeed = cs.chargeStepSpeed ?? 1.125
          if (dist > 0.05) {
            const chargeMoveMask = unit.unitType === 'monster' ? 0x3c01 : 0x1c09
            const stepped = stepAlongSubTileSegment113c(
              this,
              unit,
              unit.x,
              unit.y,
              targetX,
              targetY,
              stepSpeed,
              chargeMoveMask,
            )
            if (stepped.blocked) {
              unit.x = stepped.x
              unit.y = stepped.y
              unit.targetX = unit.x
              unit.targetY = unit.y
              if (unit.unitType === 'monster') {
                this.npcMotion.syncSkillDisplacement(unit.id, unit.x, unit.y, unit.direction)
              }
              if (isSelfUnit) {
                this._self.x = unit.x
                this._self.y = unit.y
              }
              handleChargeStopped()
            } else {
              unit.x = stepped.x
              unit.y = stepped.y
              unit.targetX = unit.x
              unit.targetY = unit.y
              if (unit.unitType === 'monster') {
                this.npcMotion.syncSkillDisplacement(unit.id, unit.x, unit.y, unit.direction)
              }
              if (isSelfUnit) {
                this._self.x = unit.x
                this._self.y = unit.y
              }
              // Loop dash frame to 0 at dashEnd and clear UNITFLAG_SKILLEND (0x40).
              const dashEnd = cs.chargeDashEndFrame ?? 4
              const nextFrame = ((cs.dwFrame ?? 0) >> 8) + 1
              cs.dwFrame = nextFrame >= dashEnd ? 0 : nextFrame << 8
              clearUnitSkSrvDoFuncFlag0x40_113c(this, unit)
              if (stepped.reached) {
                unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
                unit.states.remove(18)
                if (isSelfUnit) this._self.states.delete(18)
                const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
                cs.dwFrame = (dashEnd + 1) << 8
                cs.dwFrameRemain = totalFrames << 8
                emitChargeEvent3Sound()
              }
            }
          } else {
            unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
            unit.states.remove(18)
            if (isSelfUnit) this._self.states.delete(18)
            const dashEnd = cs.chargeDashEndFrame ?? 4
            const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
            cs.dwFrame = (dashEnd + 1) << 8
            cs.dwFrameRemain = totalFrames << 8
            emitChargeEvent3Sound()
          }
        }
      } else {
        // Impact phase (!(flags & 1)): clear params, fallback radius 3 (0xA283), face target.
        cs.skillParam1 = 0
        cs.skillParam2 = 0
        cs.skillParam3 = 0
        let impTarget: ClientUnit | undefined
        if (cs.chargeTargetType !== undefined && cs.chargeTargetType !== 6 && cs.chargeTargetId !== undefined) {
          impTarget = this.getUnit(unitTypeFromId(cs.chargeTargetType), cs.chargeTargetId)
        }
        if (!impTarget || impTarget.dead) {
          impTarget = findNextTargetByGuid0x6FB51A50(this, unit, unit.x, unit.y, 3, 0x0003, -1).target
        }
        if (impTarget) {
          unit.faceToward(impTarget.x, impTarget.y, true)
        }
        if (cs.chargeStopped && !isNoTruncateMonster) {
          this.clearUnitCastState(unit)
        }
      }
    }
}

/** Advances `#132 Leap`, `#143 Leap Attack`, and `#151 Whirlwind` movement skill states. */
export function stepDiscreteMovementSkills(
  this: ClientWorldInternal,
  unit: ClientUnit,
): void {
    // 1b. Movement skills (#132 Leap, #143 Leap Attack, #151 Whirlwind) for BOTH players & monsters
    // (e.g. sandleaper1..7, Talic #540, Korlic #542).
    if (!unit.dead && (unit.unitType === 'player' || unit.unitType === 'monster') && unit.castState && !unit.castState.chargeInPlaceAttack) {
      const cs = unit.castState
      const csSkill = cs.skillId
      if (csSkill === 132 || csSkill === 143 || csSkill === 151) {
        // 1.13c 0x6FB53220 -> 0x6FB53160: 50-tick failsafe triggers when STATE_SKILL_MOVE (18) is absent and !(flags & 2).
        if (cs.chargeFailsafeUntilTick !== undefined && this.frameCount >= cs.chargeFailsafeUntilTick) {
          cs.chargeFailsafeUntilTick = undefined
          if (!unit.states.has(18) && ((unit.usedSkillFlags ?? 0) & 0x02) === 0) {
            if (csSkill === 132 || csSkill === 143) {
              forceStopLeap0x6FB77290(this, unit)
              unit.altitude = 0
              unit.traj3d = undefined
              this.clearUnitCastState(unit)
            } else {
              if (((unit.usedSkillFlags ?? 0) & 0x01) !== 0) {
                unit.usedSkillFlags = (unit.usedSkillFlags ?? 0) | 0x02
              }
              runCltDo45Whirlwind0x6FB764B0(this, unit, 151, false)
              this.clearUnitCastState(unit)
            }
          }
        }
      }
      if (unit.castState && (csSkill === 132 || csSkill === 143)) {
        // 1.13c CltDo[43] (0x6FB76ED0) / CltDo[44] (0x6FB76D00): 3-phase 0x80 / 0x100 / 0x02 state machine.
        const activeCs = unit.castState
        if (((unit.usedSkillFlags ?? 0) & 0x80) !== 0) {
          if (csSkill === 132) {
            runCltDo43Leap0x6FB76ED0(this, unit, 132)
          } else {
            runCltDo44LeapAttack0x6FB76D00(this, unit, 143)
          }
        }
        if (((unit.usedSkillFlags ?? 0) & 0x02) !== 0) {
          if (csSkill === 132) {
            runCltDo43Leap0x6FB76ED0(this, unit, 132)
          } else {
            runCltDo44LeapAttack0x6FB76D00(this, unit, 143)
          }
          this.clearUnitCastState(unit)
        } else {
          const targetX = activeCs.targetX
          const targetY = activeCs.targetY
          const dx = targetX - unit.x
          const dy = targetY - unit.y
          const dist = Math.hypot(dx, dy)
          const velMag = activeCs.leapVelMag ?? 9
          const stepSpeed = velMag > 0 ? velMag / 16 : 0
          const step = Math.min(dist, stepSpeed)
          if (dist > 0.05 && dist > step && step > 0) {
            unit.x += (dx / dist) * step
            unit.y += (dy / dist) * step
          } else if (dist <= 0.05 || (step > 0 && dist <= step)) {
            unit.x = targetX
            unit.y = targetY
          }
          // 1.13c 0x6FB765B0 + UNIT_Step3DTrajectory (0x6FB77FB0): pure 21.11 fixed-point z >> 11 stepping.
          const zPx = unit.traj3d !== undefined ? stepTraj3dZ(unit.traj3d) : 0
          unit.altitude = Math.max(0, zPx)
          activeCs.leapPosZ = unit.traj3d?.z ?? 0
          activeCs.leapVelZ = unit.traj3d?.vz ?? 0
          activeCs.leapTick = (activeCs.leapTick ?? 0) + 1
          if (zPx === 0) {
            unit.x = targetX
            unit.y = targetY
          }
          unit.targetX = unit.x
          unit.targetY = unit.y
          syncUnitPosToPath113c(this, unit)

          if (((unit.usedSkillFlags ?? 0) & 0x100) !== 0) {
            if (csSkill === 132) {
              if (runCltDo43Leap0x6FB76ED0(this, unit, 132)) {
                this.clearUnitCastState(unit)
              }
            } else {
              const res = runCltDo44LeapAttack0x6FB76D00(this, unit, 143)
              if (res.landed || res.forceStopped) {
                this.clearUnitCastState(unit)
                if (res.landed && !res.hitTarget) {
                  unit.animStepSpeed256 = 0x400
                }
              }
            }
          } else if (zPx === 0) {
            this.clearUnitCastState(unit)
          }
        }
      } else if (unit.castState && csSkill === 151) {
        // 1.13c CltDo[45] (0x6FB764B0, #151 Whirlwind) for both players and monsters (e.g. Talic #540).
        // Recompute live velocity every 25Hz tick to match D2Client StateSet/StateRem -> D2Common.#10819 (0x6FD83110)
        // when mid-spin slows (Holy Freeze, Decrepify, cold chill) or buffs (Vigor, Frenzy) arrive or expire.
        const activeCs = unit.castState
        const liveWwVel = resolveWhirlwindStepSpeed113c(this, unit)
        const stepSpeed = liveWwVel.stepSpeed
        activeCs.chargeStepSpeed = stepSpeed
        activeCs.chargeVelocity = liveWwVel.dwVelocity
        const stopWhirlwind = (): void => {
          unit.usedSkillFlags = (unit.usedSkillFlags ?? 0) | 0x03
          runCltDo45Whirlwind0x6FB764B0(this, unit, 151, false)
          this.clearUnitCastState(unit)
        }
        if (((unit.usedSkillFlags ?? 0) & 0x03) === 0x03) {
          stopWhirlwind()
        } else {
          // 1.13c CltSt[31] (0x6FB774C3): move-test collision mask is 0x401 (COLLIDE_WALL | COLLIDE_OBJECT),
          // NOT 0x101, so Whirlwind passes through monsters and into its own reserved 0x100/0x80 destination cell.
          const wwMoveMask = unit.collisionMask ?? 0x0401
          const waypoints =
            activeCs.whirlwindPathPoints && activeCs.whirlwindPathPoints.length > 0
              ? activeCs.whirlwindPathPoints
              : [{ x: activeCs.targetX, y: activeCs.targetY }]
          let wpIdx = activeCs.whirlwindPathIdx ?? 0
          let remaining = stepSpeed
          let blocked = false
          let curX = unit.x
          let curY = unit.y
          while (wpIdx < waypoints.length && remaining > 1e-6) {
            const wp = waypoints[wpIdx]!
            const stepped = stepAlongSubTileSegment113c(
              this,
              unit,
              curX,
              curY,
              wp.x,
              wp.y,
              remaining,
              wwMoveMask,
            )
            curX = stepped.x
            curY = stepped.y
            remaining = Math.max(0, remaining - stepped.consumed)
            if (stepped.blocked) {
              blocked = true
              break
            }
            if (stepped.reached) {
              wpIdx += 1
            } else {
              break
            }
          }
          activeCs.whirlwindPathIdx = wpIdx
          unit.x = curX
          unit.y = curY
          unit.targetX = unit.x
          unit.targetY = unit.y
          syncUnitPosToPath113c(this, unit)
          if (blocked || wpIdx >= waypoints.length) {
            stopWhirlwind()
          } else {
            // Keep cast expiration behind remaining travel time if slowed mid-spin (e.g. Holy Freeze / Decrepify).
            let remDist = 0
            let rx = curX
            let ry = curY
            for (let i = wpIdx; i < waypoints.length; i += 1) {
              const wp = waypoints[i]!
              remDist += Math.hypot(wp.x - rx, wp.y - ry)
              rx = wp.x
              ry = wp.y
            }
            const neededRemMs = Math.ceil(remDist / stepSpeed) * 40 + 80
            const elapsedMs = activeCs.elapsedMs ?? 0
            activeCs.durationMs = Math.max(activeCs.durationMs ?? 0, elapsedMs + neededRemMs)
            const curNow = this._clockExplicit ? (this._clockMs ?? this._timeMs) : this._timeMs
            activeCs.untilMs = Math.max(activeCs.untilMs, curNow + neededRemMs)
            runCltDo45Whirlwind0x6FB764B0(this, unit, 151)
            unit.setDirection((unit.direction + 16) & 63)
          }
        }
      }
    }
}

/** Advances Blaze trail and per-unit active skill timers for living players and monsters. */
export function stepDiscreteUnitSkillTimers(
  this: ClientWorldInternal,
  unit: ClientUnit,
): void {
    if ((unit.unitType === 'player' || unit.unitType === 'monster') && !unit.dead) {
      // #46 Blaze / #187 PrimeBlaze trail: emitted while STATE_BLAZE (States.txt id 13) is set and the unit moves.
      // State 12 is 'inferno' (nosend) and must not trail. StateSetFunc[3] (0x6FB22320) syncs stats 350/351 onto remote/monster units.
      if (unit.blazeUntilTick !== undefined && this.frameCount >= unit.blazeUntilTick) {
        // Locally predicted Blaze duration (Skills.txt #46 auralencalc dm12) elapsed.
        unit.blazeUntilTick = undefined
        const isSelfBlaze = unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId
        dispatchStateRemFunc0x6FB220B0(this, unit, BLAZE_STATE_ID_113C, isSelfBlaze)
        removeUnitStateAndStats113c(unit, BLAZE_STATE_ID_113C, isSelfBlaze ? this._self : undefined)
      }
      const blazeActive = unit.states.has(BLAZE_STATE_ID_113C)
      if (blazeActive) {
        if (unit.lastBlazeX === undefined || unit.lastBlazeY === undefined) {
          unit.lastBlazeX = unit.x
          unit.lastBlazeY = unit.y
        }
        const blazeDx = unit.x - unit.lastBlazeX
        const blazeDy = unit.y - unit.lastBlazeY
        const blazeDist = Math.hypot(blazeDx, blazeDy)
        if (blazeDist >= 0.75) {
          const state13Stats = unit.stats.getStateStats(BLAZE_STATE_ID_113C)
          let state13Skill: number | undefined
          let state13Level: number | undefined
          if (state13Stats) {
            for (let si = state13Stats.length - 1; si >= 0; si--) {
              const st = state13Stats[si]!
              if ((st.param ?? 0) !== 0) continue
              if (st.statId === 350 && state13Skill === undefined) state13Skill = st.value
              if (st.statId === 351 && state13Level === undefined) state13Level = st.value
            }
          }
          const blazeSkillId =
            state13Skill !== undefined && state13Skill > 0
              ? state13Skill
              : unit.unitType === 'monster'
                ? 187
                : 46
          const blazeLevel = Math.max(
            1,
            (state13Level !== undefined && state13Level > 0 ? state13Level : undefined) ??
              unit.remoteSkillLevels?.get(blazeSkillId) ??
              unit.blazeSkillLevel ??
              unit.skills.get(blazeSkillId) ??
              unit.skillLevel ??
              1,
          )
          const steps = Math.min(8, Math.floor(blazeDist / 0.75))
          for (let s = 1; s <= steps; s++) {
            const bx = unit.lastBlazeX + (blazeDx * (s * 0.75)) / blazeDist
            const by = unit.lastBlazeY + (blazeDy * (s * 0.75)) / blazeDist
            const b = this.spawnMissileByKey('blaze', bx, by, bx, by, {
              ownerType: unit.unitType,
              ownerId: unit.id,
              sourceSkillId: blazeSkillId,
              skillLevel: blazeLevel,
            })
            b.vx = 0
            b.vy = 0
          }
          unit.lastBlazeX = unit.x
          unit.lastBlazeY = unit.y
        }
      } else {
        unit.lastBlazeX = undefined
        unit.lastBlazeY = undefined
      }
    }
}

/** Advances player/monster duration cleanups, temp-summon expiry, and trap/summon timers. Returns `true` to skip the rest of the unit tick. */
export function stepDiscretePlayerMonsterTimers(
  this: ClientWorldInternal,
  unit: ClientUnit,
): boolean {
    if (unit.unitType === 'player' && !unit.dead) {
      // #249 Armageddon / #349 Diablogeddon (state 145 has NO cltactivefunc; meteors come strictly from S2C 0xA3 -> CltDo[92]):
      if (unit.armageddonUntilTick !== undefined && this.frameCount >= unit.armageddonUntilTick) {
        unit.armageddonUntilTick = undefined
        const isSelfArmageddon = this.selfId !== 0 && unit.id === this.selfId
        dispatchStateRemFunc0x6FB220B0(this, unit, 145, isSelfArmageddon)
        removeUnitStateAndStats113c(unit, 145, isSelfArmageddon ? this._self : undefined)
      }

      // #250 Hurricane (state 144 duration cleanup; CltDo[90] runs via updateActiveClientStates0x6FB508E0 below):
      if (unit.hurricaneUntilTick !== undefined && this.frameCount >= unit.hurricaneUntilTick) {
        unit.hurricaneUntilTick = undefined
        const isSelfHurricane = this.selfId !== 0 && unit.id === this.selfId
        dispatchStateRemFunc0x6FB220B0(this, unit, 144, isSelfHurricane)
        removeUnitStateAndStats113c(unit, 144, isSelfHurricane ? this._self : undefined)
      }
    } else if (unit.unitType === 'monster' && !unit.dead) {
      if (unit.tempSummonExpireTick !== undefined && this.frameCount >= unit.tempSummonExpireTick) {
        unit.dead = true
        unit.mode = 0
        unit.lifePct = 0
        this.attachUnitOverlay(unit, 'spawnedminion', false)
        this.triggerMonsterDeathFx(unit)
        return true
      }
      // #349 Diablogeddon / #249 Armageddon state-145 expiration cleanup (NO fake client meteor loop):
      if (unit.armageddonUntilTick !== undefined && this.frameCount >= unit.armageddonUntilTick) {
        unit.armageddonUntilTick = undefined
        dispatchStateRemFunc0x6FB220B0(this, unit, 145, false)
        removeUnitStateAndStats113c(unit, 145)
      }
      // 1.13c 0x6FB078F0: STATE_SPIDERLAY (22) moving monster trail ('spidergoolay' #143 + sound 1830).
      // Monsters stepping via npcMotion already invoke onSpiderLayStep from stepPath0x6FADA700 on exact
      // 16.16 subtile crossings; only run the fallback here when npcMotion is not driving the monster's path.
      if (unit.states.has(22)) {
        const spiderNpc = this.npcMotion.getUnit(unit.id)
        const drivenByNpcMotion =
          spiderNpc !== undefined &&
          (spiderNpc.moving ||
            unit._spiderLayNpcTick === this.frameCount)
        if (!drivenByNpcMotion) {
          tickSpiderLayTrail0x6FB078F0(this, unit)
        }
      }
      tryEmitMonsterNeutralSound113cImpl.call(this, unit)
      if (isMaggotSmallMonster(unit.classId, unit.name)) {
        let stomped = false
        if ((this._self.x !== 0 || this._self.y !== 0) && !this._isSelfDead) {
          if (Math.hypot(this._self.x - unit.x, this._self.y - unit.y) <= 1.5) {
            stomped = true
          }
        }
        if (!stomped) {
          for (const u of this._units.playerUnits()) {
            if (!u.dead && Math.hypot(u.x - unit.x, u.y - unit.y) <= 1.5) {
              stomped = true
              break
            }
          }
        }
        if (stomped) {
          unit.dead = true
          unit.mode = 12
          unit.lifePct = 0
          unit.deathFxTriggered = true
          const npcUnit = this.npcMotion.getUnit(unit.id)
          if (npcUnit) {
            npcUnit.dwAnimMode = 12
            npcUnit.lifeByte = 0
            npcUnit.dwFlags = (npcUnit.dwFlags | 0x10000) >>> 0
          }
          return true
        }
      }
      if (unit.classId >= 351 && unit.classId <= 353) {
        unit.ageTicks = (unit.ageTicks ?? 0) + 1
        if (unit.ageTicks >= 12 && unit.mode === 9) {
          unit.mode = 1
          const npcUnit = this.npcMotion.getUnit(unit.id)
          if (npcUnit) {
            this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1)
          }
        }
        // 1.13c Hydra AI (hydra1..3, MonStats.txt AIDelay=15 + 9-frame A1 attack = ~24 ticks per head,
        // staggered by 5 ticks across the 3 heads after 12-tick S1 emergence):
        const headOffset = (unit.classId - 351) * 5
        const ticksAfterEmerge = unit.ageTicks - 14
        if (
          unit.mode !== 9 &&
          ticksAfterEmerge >= headOffset &&
          (ticksAfterEmerge - headOffset) % 24 === 0
        ) {
          for (const m of this._monsters.values()) {
            if (m.id === unit.id || this.isFriendlyOrNonHostileMonster(m)) {
              continue
            }
            if (Math.hypot(m.x - unit.x, m.y - unit.y) <= 20) {
              unit.faceToward(m.x, m.y, false)
              unit.mode = 4 // A1 attack animation
              const npcUnit = this.npcMotion.getUnit(unit.id)
              if (npcUnit) {
                this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 4)
              }
              unit.modeStartedAtMs = this._simTimeMs
              unit.modeDurationMs = 240
              unit.modeUntilMs = this._simTimeMs + 240
              unit.modeElapsedMs = 0
              this.spawnMissileByKey('hydra', unit.x, unit.y, m.x, m.y, {
                ownerType: 'player',
                ownerId: unit.ownerId ?? 1,
                sourceSkillId: 62,
                maxTicks: 25,
              })
              break
            }
          }
        }
      }
    }
  return false
}

/** Advances continuous channeling and multi-swing rollback skills (Strafe, Zeal/Fury, Blade Fury, Inferno, Arctic Blast). */
export function stepDiscreteChannelingSkills(
  this: ClientWorldInternal,
  unit: ClientUnit,
): void {
    const cs = unit.castState
    if (unit.dead || !cs) return
    const skillId = cs.skillId
    // 2. Continuous channeling & multi-swing rollback skill stepping
    // (#26 Strafe, #30/#106/#248/#255 multi-swing rollback, #266 Blade Fury, #41 Inferno, #230 Arctic Blast, CltDo54/56/71)
    if (
      skillId === 26 &&
      cs.strafeNextShotTick !== undefined &&
      this.frameCount >= cs.strafeNextShotTick
    ) {
      const tx = cs.strafeTargetX ?? cs.targetX
      const ty = cs.strafeTargetY ?? cs.targetY
      const sLvl = Math.max(
        1,
        cs.strafeSkillLevel ?? cs.missileSkillLevel ?? unit.skillLevel ?? 1,
      )
      const stepRes = stepStrafeDo0x6FAC5820(this, unit, tx, ty, sLvl)
      cs.strafeShotsFired = (cs.strafeShotsFired ?? 0) + 1
      if (stepRes.rolledBack && (cs.skillParam1 ?? 0) > 0) {
        cs.strafeNextShotTick = this.frameCount + Math.max(1, stepRes.intervalTicks)
      } else {
        cs.strafeTotalShots = cs.strafeShotsFired
        cs.strafeNextShotTick = undefined
      }
    } else if (
      (skillId === 30 || skillId === 106 || skillId === 248 || skillId === 255) &&
      cs.multiSwingNextTick !== undefined &&
      this.frameCount >= cs.multiSwingNextTick
    ) {
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      runMultiSwingDoStep113c(this, unit, skillId, sLvl)
    } else if (
      skillId === 266 &&
      cs.missileSpawned === true &&
      unit.states.has(12)
    ) {
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      stepBladeFuryDo0x6FAF13A0(this, unit, cs.targetX, cs.targetY, sLvl)
    } else if (CLT_DO54_INFERNO_113C[skillId] !== undefined) {
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo54InfernoTick113c(
        this,
        unit,
        skillId,
        cs.targetX,
        cs.targetY,
        sLvl,
      )
      cs.missileSpawned = true
    } else if (skillId === 193) {
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo56DiabLightTick113c(
        this,
        unit,
        cs.targetX,
        cs.targetY,
        sLvl,
      )
      cs.missileSpawned = true
    } else if (skillId === 282) {
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo71ImpInfernoTick113c(
        this,
        unit,
        cs.targetX,
        cs.targetY,
        sLvl,
      )
      cs.missileSpawned = true
    } else if (
      skillId === 311 &&
      unit.states.has(12)
    ) {
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo77MonInfernoSentryTick0x6FB75BA0(
        this,
        unit,
        cs.targetX,
        cs.targetY,
        sLvl,
      )
      cs.missileSpawned = true
    } else if (
      skillId === 164 &&
      cs.missileSpawned === true &&
      Number(cs.andarialSprayStep ?? 0) < 9
    ) {
      const step = Number(cs.andarialSprayStep ?? 0)
      const sLvl = Math.max(1, cs.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo48AndrialSprayStep0x6FB073A0(
        this,
        unit,
        cs.targetX,
        cs.targetY,
        sLvl,
        step,
      )
      cs.andarialSprayStep = step + 1
    } else if (skillId === 198) {
      const step256 = Math.max(1, cs.stepSpeed256 ?? unit.animStepSpeed256 ?? 256)
      cs.dwFrame = (cs.dwFrame ?? 0) + step256
      stepCltDo59DiabRun0x6FB06790(this, unit, cs.targetX, cs.targetY)
      cs.missileSpawned = true
    } else if (skillId === 216) {
      const step256 = Math.max(1, cs.stepSpeed256 ?? unit.animStepSpeed256 ?? 256)
      advanceQueenDeathSequenceTick0x6FB07860(this, unit, step256)
      if (unit.castState) unit.castState.missileSpawned = true
    } else if (skillId === 41 || skillId === 230) {
      const chSkillId = skillId as 41 | 230
      const sLvl =
        unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
          ? Math.max(1, this._self.skills.get(chSkillId) ?? unit.skillLevel ?? 1)
          : Math.max(1, unit.skillLevel ?? 1)
      spawnCltDo24InfernoTick0x6FB24930(
        this,
        unit,
        chSkillId,
        cs.targetX,
        cs.targetY,
        sLvl,
      )
      cs.missileSpawned = true
    }
}
