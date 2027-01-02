/**
 * Missile acceleration, 3D trajectory, horizontal movement, CltDo[8] trail, and terrain ray collision (`src/client/world/sim/missile-physics.ts`).
 */

import { getMissileSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import type { MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { ClientUnit } from '../client-unit.ts'
import { cltDo8Decide, cltDo8SubInit, pathEnteredNewSubtile } from '../missile-cltdo8-trail-113c.ts'
import {
  BONESPIRIT_CLT_PARAM1_113C,
  BONESPIRIT_SIZE_113C,
  shouldCltDo07Repath113c,
  unitDistance113c,
} from '../nec-poison-bone-113c.ts'
import { stepTraj3dZ, TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import { isAlliedCombatMonster113c } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { type CachedStepMissileRow, isUnitDead113c, type MissileTraj3d } from './missile-helpers.ts'

/**
 * 1.13c D2Common.dll `0x6FD5CEB0` (`PATH_Step` additive acceleration, called by `0x6FD5E2D9` for all missile path types):
 * every 5 ticks (`++dwAccelCounter >= 5`), `dwVelocity += dwAccel`; clamps to `dwMaxVelocity` (zeroing `dwAccel`)
 * or `>= 0`; converts fixed-point velocity via `(16 * dwVelocity) / 65536`.
 */
function applyMissilePathAccel0x6FD5CEB0(unit: ClientUnit, rowMaxVel?: number): void {
  const effDwAccel = unit.dwAccel ?? unit.accel ?? 0
  if (effDwAccel === 0) return
  if (unit.dwVelocity === undefined) {
    unit.dwVelocity = Math.round((Math.hypot(unit.vx ?? 0, unit.vy ?? 0) * 65536) / 16)
  }
  if (unit.dwAccel === undefined) {
    unit.dwAccel = effDwAccel
  }
  if (unit.dwMaxVelocity === undefined) {
    unit.dwMaxVelocity = (rowMaxVel ?? 32) << 8
  }
  const initSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
  if (initSpeed > 1e-6) {
    unit.missileDirX = (unit.vx ?? 0) / initSpeed
    unit.missileDirY = (unit.vy ?? 0) / initSpeed
  } else if (unit.missileDirX === undefined || unit.missileDirY === undefined) {
    const rad = ((unit.direction & 0x3f) * Math.PI * 2) / 64
    unit.missileDirX = Math.cos(rad)
    unit.missileDirY = Math.sin(rad)
  }
  unit.dwAccelCounter = (unit.dwAccelCounter ?? 0) + 1
  if (unit.dwAccelCounter >= 5) {
    unit.dwAccelCounter = 0
    let nextVel = unit.dwVelocity + unit.dwAccel
    if (nextVel > unit.dwMaxVelocity) {
      nextVel = unit.dwMaxVelocity
      unit.dwAccel = 0
    } else if (nextVel < 0) {
      nextVel = 0
    }
    unit.dwVelocity = nextVel
    const newSpeed = (16 * nextVel) / 65536
    unit.vx = (unit.missileDirX ?? 0) * newSpeed
    unit.vy = (unit.missileDirY ?? 0) * newSpeed
  }
}

/**
 * 1.13c MissCltDoFunc[8] (`0x6FB691C0`) running BEFORE `CltDo[1]`; returns `true` when the missile was removed
 * (`CltSubMissile1 < 0 -> 0x6FB61720`). Uses prior-step `_cltNewSubtile` (`#10203`), integer `(Math.floor(prevX), Math.floor(prevY))`,
 * inherits `unit.skillLevel` (`#11029`), sets `flags = 0x1` (no `0x8` SubLoop extension), and runs `0x6FB60F40` sub-init
 * (parent-seeded altitude jitter, sub-seeded random start frame, and locked direction).
 */
export function stepCltDo8Trail(
  this: ClientWorldInternal,
  unit: ClientUnit,
  row: MissileCltColsRow113c,
  prevX: number,
  prevY: number,
  elapsed: number,
): boolean {
  const decision = cltDo8Decide(row, elapsed, Boolean(unit._cltNewSubtile))
  if (decision.kind === 'remove') {
    this._units.delete(unit.key)
    return true
  }
  if (decision.kind === 'skip') return false
  const px = Math.floor(prevX)
  const py = Math.floor(prevY)
  const seg = this.spawnMissileByKey(
    decision.sub.name,
    px,
    py,
    px + (unit.vx ?? 0),
    py + (unit.vy ?? 0),
    {
      classId: decision.sub.id,
      ownerType: unit.ownerType,
      ownerId: unit.ownerId,
      sourceSkillId: unit.sourceSkillId,
      skillLevel: unit.skillLevel,
      direction: unit.direction,
      fixedDirection: true,
    },
  )
  const init = cltDo8SubInit(decision.sub, unit.seed, seg.seed)
  seg.vx = 0
  seg.vy = 0
  seg.altitude = init.altitude
  // 1.13c D2Client.dll 0x6FB60F40 (`0x6FB60FA1..0x6FB60FC0`): static 3D trajectory (0, 0, z << 11) so non-lightninghit
  // sub-missiles (e.g. `viper_firecloud` #651) hold constant altitude instead of falling from 240px on Tick 1.
  seg.traj3d = {
    z: init.altitude << TRAJ_FIXED_SHIFT,
    vz: 0,
    az: 0,
    targetZ: init.altitude,
    rising: false,
    stopped: true,
  }
  seg.frame = init.initialFrame
  seg.initialFrame = init.initialFrame
  return false
}

/** Steps 3D trajectory, horizontal movement, acceleration, and altitude decay for a missile. Returns `true` if the missile exited early. */
export function stepMissileMotion(
  this: ClientWorldInternal,
  unit: ClientUnit,
  isDoubleStepSecondPass: boolean,
  stepMissileRow: CachedStepMissileRow,
  cltRow: MissileCltColsRow113c | undefined,
  prevAgeTicks: number,
  vx: number,
  vy: number,
  isMeteor3D: boolean,
  isMoving: boolean,
  traj3d: MissileTraj3d,
): boolean {
  if (traj3d !== undefined) {
    unit.altitude = stepTraj3dZ(traj3d)
    if (traj3d.stopped && traj3d.explodeOnStop) {
      this.triggerMissileImpact(unit, unit.x, unit.y, true)
      const expSoundEntry = getMissileSoundEntry113c(
        unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
      )
      if (expSoundEntry && expSoundEntry.travelSound > 0) {
        this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
      }
      this._units.delete(unit.key)
      return true
    }
  }

  if (isMoving) {
    if (isMeteor3D) {
      // 1.13c D2Client.dll UNIT_Step3DTrajectory (0x6fb77fb0) & D2Common_10132 (0x6fd9db40):
      // Step xOffset (+slideRate sub-units/tick = +15/32 sub-tiles/tick) and zOffset (-fallRate px/tick)
      // continuously over descentFrames (59) until landing at (targetX, targetY) with altitude = 0.
      const destX = unit.targetX ?? unit.originX ?? unit.x
      const destY = unit.targetY ?? unit.originY ?? unit.y
      if (traj3d !== undefined && traj3d.x !== undefined) {
        unit.vx = (traj3d.vx ?? (15 << TRAJ_FIXED_SHIFT)) / (1 << TRAJ_FIXED_SHIFT) / 32
        unit.vy = 0
        unit.x = destX + (traj3d.x >> TRAJ_FIXED_SHIFT) / 32
        unit.y = destY
      } else {
        const nextTick = (unit.ageTicks ?? 0) + 1
        const descentTicks = Math.max(1, (unit.maxTicks ?? 60) - 1)
        const rem = Math.max(0, descentTicks - nextTick)
        unit.vx = 15 / 32
        unit.vy = 0
        unit.x = destX - (15 * rem) / 32
        unit.y = destY
        unit.altitude = 25 * rem
      }
    } else if (unit.pathWaypoints && unit.pathWaypoints.length > 0) {
      const waypoints = unit.pathWaypoints
      if (unit.pathType === 0x0a || unit.pathType === 0x0e) {
        // 1.13c D2Common.dll `0x6FD5E2D9` -> `0x6FD5CEB0` (accel) -> `0x6FD5D0A0` (single-waypoint clamp) ->
        // `0x6FD5DC80` (`PATH_Stop` on completion) for `PATHTYPE_CHARGEDBOLT` (0x0A) & `PATHTYPE_BLESSEDHAMMER` (0x0E).
        applyMissilePathAccel0x6FD5CEB0(unit, stepMissileRow?.maxVel)
        const speed =
          Math.hypot(unit.vx ?? 0, unit.vy ?? 0) ||
          ((unit.dwVelocity ?? 0) > 0 ? (16 * unit.dwVelocity!) / 65536 : 0)
        const idx = unit.pathWaypointIndex ?? 0
        if (idx >= waypoints.length || speed <= 1e-6) {
          unit.vx = 0
          unit.vy = 0
        } else {
          const wp = waypoints[idx]!
          const wpDx = wp.x - unit.x
          const wpDy = wp.y - unit.y
          const wpDist = Math.hypot(wpDx, wpDy)
          const stepVx = wpDist > 1e-5 ? (wpDx / wpDist) * speed : 0
          const stepVy = wpDist > 1e-5 ? (wpDy / wpDist) * speed : 0
          const maxAxis = Math.max(Math.abs(stepVx), Math.abs(stepVy))
          if (Math.abs(wpDx) <= maxAxis && Math.abs(wpDy) <= maxAxis) {
            unit.x = wp.x
            unit.y = wp.y
            const nextIdx = idx + 1
            unit.pathWaypointIndex = nextIdx
            if (nextIdx < waypoints.length) {
              const nextWp = waypoints[nextIdx]!
              const nextDx = nextWp.x - unit.x
              const nextDy = nextWp.y - unit.y
              const nextDist = Math.hypot(nextDx, nextDy)
              if (nextDist > 1e-5) {
                unit.vx = (nextDx / nextDist) * speed
                unit.vy = (nextDy / nextDist) * speed
              }
            } else {
              unit.vx = 0
              unit.vy = 0
            }
          } else {
            unit.vx = stepVx
            unit.vy = stepVy
            unit.x += stepVx
            unit.y += stepVy
          }
        }
      } else {
        // Sinuous / legacy waypoint path (e.g. `0x6FAF0200` `royalstrikechainlightning`).
        const speed = Math.hypot(vx, vy) || 0.5625
        let remaining = speed
        let idx = unit.pathWaypointIndex ?? 0
        while (remaining > 1e-5 && idx < waypoints.length) {
          const wp = waypoints[idx]!
          const wpDx = wp.x - unit.x
          const wpDy = wp.y - unit.y
          const wpDist = Math.hypot(wpDx, wpDy)
          if (wpDist <= remaining) {
            unit.x = wp.x
            unit.y = wp.y
            remaining -= wpDist
            idx++
            unit.pathWaypointIndex = idx
            if (idx < waypoints.length) {
              const nextWp = waypoints[idx]!
              const nextDx = nextWp.x - unit.x
              const nextDy = nextWp.y - unit.y
              const nextDist = Math.hypot(nextDx, nextDy)
              if (nextDist > 1e-5) {
                unit.vx = (nextDx / nextDist) * speed
                unit.vy = (nextDy / nextDist) * speed
              }
            }
          } else {
            const inv = 1 / wpDist
            unit.vx = wpDx * inv * speed
            unit.vy = wpDy * inv * speed
            unit.x += wpDx * inv * remaining
            unit.y += wpDy * inv * remaining
            remaining = 0
          }
        }
        if (remaining > 1e-5) {
          const len = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
          if (len > 1e-5) {
            unit.x += ((unit.vx ?? 0) / len) * remaining
            unit.y += ((unit.vy ?? 0) / len) * remaining
          }
        }
      }
    } else {
      if (
        !isDoubleStepSecondPass &&
        (cltRow?.pCltDoFunc === 7 ||
          unit.missileKey === 'guidedarrow' ||
          unit.missileKey === 'bonespirit' ||
          unit.missileKey === 'monbonespirit')
      ) {
        // 1.13c D2Client.dll MISSMODE_CltDo07 (0x6FB62EB0):
        // Missiles.txt #86 `guidedarrow`, #193 `bonespirit`, #329 `monbonespirit`.
        // - Removes missile if in town (0x6FB62F0B).
        // - ONLY when locked (`TargetX & 1`): confirms target is alive and hostile to owner (clears if not);
        //   every `CltParam1 > 0 ? CltParam1 : 5` elapsed frames repaths ONLY when footprint distance satisfies
        //   strict `3 < dist < 25` (`shouldCltDo07Repath113c`: [4..24], no `<= 3` bypass and no unlocked mid-flight scan;
        //   target acquisition occurs only in CltHit[13] 0x6FB61350 -> 0x6FB61270 at ground-seek range end).
        const cltDo07Area = this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId
        if (isTownLevel(cltDo07Area)) {
          this._units.delete(unit.key)
          return true
        }
        const homingFlags = unit.cltCountdown ?? (unit.homingTarget !== undefined ? 1 : 0)
        if ((homingFlags & 1) !== 0 && unit.homingTarget !== undefined) {
          const target = this.getUnit(unit.homingTarget.unitType, unit.homingTarget.id) as
            | ClientUnit
            | undefined
          const isValidHostileTarget = (cand: ClientUnit | undefined): cand is ClientUnit => {
            if (isUnitDead113c(cand)) return false
            if (unit.ownerType === 'monster') {
              return (
                cand!.unitType === 'player' ||
                Boolean(this._merc && cand!.id === this._merc.mercId) ||
                this._pets.has(cand!.id) ||
                cand!.ownerType === 'player' ||
                isAlliedCombatMonster113c(this, cand!)
              )
            }
            if (cand!.unitType === 'player') {
              const ownerId = unit.ownerId ?? this.selfId
              return (
                ownerId !== undefined &&
                ownerId !== cand!.id &&
                typeof this.testPlayerRelationBit === 'function' &&
                this.testPlayerRelationBit(ownerId, cand!.id, 0x08)
              )
            }
            return cand!.unitType === 'monster' && !this.isFriendlyOrNonHostileMonster(cand!)
          }
          if (!isValidHostileTarget(target)) {
            unit.homingTarget = undefined
          } else {
            const repathInterval =
              (cltRow?.cltParam[0] ?? stepMissileRow?.cltParam1 ?? 0) > 0
                ? (cltRow?.cltParam[0] ?? stepMissileRow!.cltParam1!)
                : BONESPIRIT_CLT_PARAM1_113C
            const mSize = cltRow?.size ?? BONESPIRIT_SIZE_113C
            const targetSize =
              target.unitType === 'monster'
                ? getMonsterSizeXByHcIdx(target.classId)
                : target.unitType === 'player'
                  ? 2
                  : 0
            const distance = unitDistance113c(unit.x, unit.y, mSize, target.x, target.y, targetSize)
            if (shouldCltDo07Repath113c(prevAgeTicks, repathInterval, distance)) {
              const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
              const dx = target.x - unit.x
              const dy = target.y - unit.y
              const dist = Math.hypot(dx, dy)
              if (curSpeed > 0 && dist > 1e-5) {
                unit.vx = (dx / dist) * curSpeed
                unit.vy = (dy / dist) * curSpeed
                unit.direction = dir64FromPoints(unit.x, unit.y, target.x, target.y, unit.direction)
              }
            }
          }
        }
      }
      if (!isDoubleStepSecondPass && unit.missileKey === 'frozenorbnova') {
        // 1.13c D2Client.dll MISSMODE_CltDo20_FrozenOrbNova (0x6FB629B0):
        // Checks ELAPSED frames (#10985): while `elapsed < CltParam1 (6)` and `elapsed % CltParam2 (2) === 0`
        // (i.e. ticks 0, 2, 4 at launch), rotates integer (TargetX, TargetY) seeded by CltHit[30] via
        // `nx = trunc((tx - ty) / 2)`, `ny = trunc((tx + ty) / 2)`, steers path, and stores `(nx, ny)` back.
        const cltParam1 = cltRow?.cltParam[0] ?? stepMissileRow?.cltParam1 ?? 6
        const cltParam2 = Math.max(1, cltRow?.cltParam[1] ?? stepMissileRow?.cltParam2 ?? 2)
        if (prevAgeTicks < cltParam1 && prevAgeTicks % cltParam2 === 0) {
          let tx = unit.cltCountdown
          let ty = unit.cltCountdownY
          if (tx === undefined || ty === undefined) {
            tx = Math.round(((unit.targetX ?? unit.x) - unit.x) || (unit.vx ?? 0) * 10)
            ty = Math.round(((unit.targetY ?? unit.y) - unit.y) || (unit.vy ?? 0) * 10)
          }
          const nx = Math.trunc((tx - ty) / 2)
          const ny = Math.trunc((tx + ty) / 2)
          unit.cltCountdown = nx
          unit.cltCountdownY = ny
          const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
          const nLen = Math.hypot(nx, ny)
          if (curSpeed > 0 && nLen > 1e-5) {
            unit.vx = (nx / nLen) * curSpeed
            unit.vy = (ny / nLen) * curSpeed
            unit.direction = dir64FromPoints(0, 0, nx, ny, unit.direction)
          }
        }
      }
      applyMissilePathAccel0x6FD5CEB0(unit, stepMissileRow?.maxVel)
      unit.x += unit.vx ?? 0
      unit.y += unit.vy ?? 0
      if (traj3d !== undefined) {
        // altitude already stepped above
      } else if (unit.lobPeakAltitude !== undefined && (unit.maxTicks ?? 0) > 0) {
        const nextAge = (unit.ageTicks ?? 0) + 1
        const t = Math.min(1, Math.max(0, nextAge / unit.maxTicks!))
        unit.altitude = Math.round(4 * unit.lobPeakAltitude * t * (1 - t))
      } else if (unit.verticalDescentPerTick !== undefined && unit.verticalDescentPerTick !== 0) {
        unit.altitude = Math.max(0, (unit.altitude ?? 0) - unit.verticalDescentPerTick)
      } else if (
        unit.altitude !== undefined &&
        unit.altitude > 0 &&
        unit.missileKey !== 'lightninghit' &&
        unit.missileKey !== 'brdeathlightningbolt' &&
        unit.missileKey !== 'brdeathlightninghit'
      ) {
        const startAlt =
          unit.missileKey?.startsWith('blizzard') || unit.missileKey?.startsWith('monbliz')
            ? 120
            : 240
        const progress = Math.min(
          1,
          ((unit.ageTicks ?? 0) + 1) / Math.max(1, unit.maxTicks ?? 1),
        )
        unit.altitude = Math.max(0, Math.round(startAlt * (1 - progress)))
      }
    }
    if (unit.fixedDirection !== true && ((unit.vx ?? 0) !== 0 || (unit.vy ?? 0) !== 0)) {
      unit.direction = dir64FromPoints(0, 0, unit.vx ?? 0, unit.vy ?? 0, unit.direction)
    }
    const mSoundEntry = getMissileSoundEntry113c(
      unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
    )
    if (mSoundEntry && mSoundEntry.travelSound > 0) {
      this.pushSoundRequest({
        kind: 'missile-tick',
        entityId: unit.id,
        x: unit.x,
        y: unit.y,
      })
    }
  } else if (!isMeteor3D && traj3d === undefined && unit.lobPeakAltitude === undefined && unit.altitude !== undefined) {
    if (unit.verticalDescentPerTick !== undefined && unit.verticalDescentPerTick !== 0) {
      // 1.13c D2Client CltDoFunc 22 (0x6fb627a0) / CltStFunc 44 (0x6fb07540): zOffset steps by verticalDescentPerTick
      unit.altitude = Math.max(0, unit.altitude - unit.verticalDescentPerTick)
    } else if (
      unit.altitude > 0 &&
      unit.missileKey !== 'lightninghit' &&
      unit.missileKey !== 'brdeathlightningbolt' &&
      unit.missileKey !== 'brdeathlightninghit'
    ) {
      // Purely vertical falling missiles (e.g. 1.13c blizzard1..4 / monbliz1..4 with vel=0, range=9)
      const startAlt =
        unit.missileKey?.startsWith('blizzard') || unit.missileKey?.startsWith('monbliz')
          ? 120
          : 240
      const progress = Math.min(
        1,
        ((unit.ageTicks ?? 0) + 1) / Math.max(1, unit.maxTicks ?? 1),
      )
      unit.altitude = Math.max(0, Math.round(startAlt * (1 - progress)))
    }
  }
  return false
}

/** Sweeps the missile step segment against terrain collision masks. Returns `true` on wall impact. */
export function stepMissileWallCollision(
  this: ClientWorldInternal,
  unit: ClientUnit,
  prevX: number,
  prevY: number,
  missileCollideType: number,
  missileSize: number,
): boolean {
    let rayPrevX = prevX
    let rayPrevY = prevY
    let hitWall = false
    const wallSize = Math.max(1, missileSize)
    const endX = unit.x
    const endY = unit.y
    let rStepX = endX - prevX
    let rStepY = endY - prevY
    let rSteps = 1
    while ((Math.abs(rStepX) > 1 || Math.abs(rStepY) > 1) && rSteps < 256) {
      rStepX *= 0.5
      rStepY *= 0.5
      rSteps <<= 1
    }
    for (let i = 1; i <= rSteps; i++) {
      const sx = i === rSteps ? endX : prevX + rStepX * i
      const sy = i === rSteps ? endY : prevY + rStepY * i
      const enteredNewSubtile = pathEnteredNewSubtile(rayPrevX, rayPrevY, sx, sy)
      rayPrevX = sx
      rayPrevY = sy
      if (!enteredNewSubtile) continue
      if (
        this.isSubTileMissileBlocked(
          Math.floor(sx),
          Math.floor(sy),
          missileCollideType,
          wallSize,
        )
      ) {
        unit.x = sx
        unit.y = sy
        const wallAccepted = this.triggerMissileImpact(unit, unit.x, unit.y, true)
        if (wallAccepted) {
          const wallSoundEntry = getMissileSoundEntry113c(
            unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
          )
          if (wallSoundEntry && wallSoundEntry.travelSound > 0) {
            this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
          }
          this._units.delete(unit.key)
        } else {
          // 1.13c D2Common.#10202 PATH_Step: stay on the unblocked pre-step position rather than
          // advancing onto the blocked wall cell (prevents ground-seek CltHit[13] tunneling through walls).
          unit.x = prevX
          unit.y = prevY
          unit._cltNewSubtile = false
        }
        hitWall = true
        break
      }
    }
    if (hitWall) return true
  return false
}
