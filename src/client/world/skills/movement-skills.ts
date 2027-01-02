/**
 * Leap, Leap Attack, and Whirlwind client execution helpers (CltDo 43-45).
 */
import {
  D2Common_10142,
  D2COMMON_10212_PATH_SetMoveFlags,
  PATH_SetNewDistance,
  PATH_SetTargetUnit,
  PATH_SetType,
} from '../../../common/path/index.ts'
import {
  D2COMMON_10170_PathSetTargetPos,
  D2COMMON_10190_PATH_SetDistance,
  PATH_GetVelocity,
  PATH_RecacheRoomIfNeeded,
  PATH_SetFootprintCollisionMask,
  PATH_SetMoveTestCollisionMask,
  PATH_SetStepNum,
  PATH_SetUnitDeadCollision,
  PATH_SetVelocity,
} from '../../../common/path/path.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { unitTypeFromId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import { lobTraj3d } from '../missile-lob-113c.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import { findNextTargetByGuid0x6FB51A50, resolveWeaponSwingSoundId0x6FAD2280 } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  alignUnitFrameRemain0x100,
  computeLeapTrajectoryParams113c,
  emitWhirlwindStopSound0x6FB7655D,
  LEAP_CORPSE_FOOTPRINT_113C,
  LEAP_LAND_SOUND_ID_113C,
  LEAP_MONSTER_COLMASK_113C,
  LEAP_MONSTER_FOOTPRINT_113C,
  LEAP_PLAYER_COLMASK_113C,
  LEAP_PLAYER_FOOTPRINT_113C,
  type LeapTrajectoryParams113c,
  resolveLeapRunVelocity0x6FB75F82,
  resolveMonsterBaseId0x6FB76B02,
  resolveUnitCollisionPattern0x6FD845D0,
  resolveUnitFootstepSound0x6FAD2FB0,
  resolveUnitPathUnit113c,
  syncUnitPosToPath113c,
} from './movement-path-helpers.ts'
import { readSkillParams12_113c, readSkillParams1234_113c, setUnitSeqFrame0x6FD7F0C0 } from './skill-helpers.ts'

/**
 * `D2Client.dll 0x6FB76060` (`RestoreLeapCollision`):
 * Clears reserved pattern collision at `(x, y)` via `#11073` when `x !== 0 && y !== 0`
 * (`0x100` monster / `0x80` player), restores footprint (`#11056`), move-test mask (`#11164`:
 * `0x3c01` monster / `0x1c09` player), and `pathType` (`#10647`: `2` monster / `7` player),
 * and calls `D2Common.#10084(unit, 0)` when the unit is dead.
 */
function restoreLeapCollision0x6FB76060(
  world: ClientWorldInternal,
  unit: ClientUnit,
  x: number,
  y: number,
): void {
  const isMon = unit.unitType === 'monster'
  const footprint = isMon ? LEAP_MONSTER_FOOTPRINT_113C : LEAP_PLAYER_FOOTPRINT_113C
  const colMask = isMon ? LEAP_MONSTER_COLMASK_113C : LEAP_PLAYER_COLMASK_113C
  const pathType = isMon ? 2 : 7
  const ix = x | 0
  const iy = y | 0
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, unit)
  if (ix !== 0 && iy !== 0) {
    world.clearSubTileCollisionPattern113c(ix, iy, pattern, footprint, unit.x, unit.y)
  }
  const isDeadUnit =
    unit.dead || (isMon ? unit.mode === 0 || unit.mode === 12 : unit.mode === 0 || unit.mode === 17)
  unit.footprintCollisionMask = isDeadUnit && isMon ? LEAP_CORPSE_FOOTPRINT_113C : footprint
  unit.collisionMask = colMask
  unit.pathType = pathType
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const pPath = pathUnit?.pDynamicPath
  if (pathUnit && pPath) {
    PATH_SetFootprintCollisionMask(pPath, footprint)
    PATH_SetMoveTestCollisionMask(pPath, colMask)
    PATH_SetType(pPath, pathType)
    if (isDeadUnit) {
      PATH_SetUnitDeadCollision(pathUnit, 0)
    }
  }
}

/**
 * `D2Client.dll 0x6FB77290` (Leap / Leap Attack force-stop, called by S2C `0xA5` `0x6FB5F86F` and
 * 50-tick failsafe `0x6FB531E7` for `srvdofunc` `0x4D`/`0x4E`):
 * - No-op if current footprint (`#10259`) already equals default (`0x80` player / `0x100` monster).
 * - Reads saved `(Param1, Param2)` from used skill (or current unit pos when absent), clears reserved
 *   collision via `#11073`, repositions living unit to `(p1, p2)` (`0x6FB57E20`), and calls `0x6FB76060`.
 * - Does NOT attach any `'dust'` overlay.
 */
export function forceStopLeap0x6FB77290(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const isMon = unit.unitType === 'monster'
  const defaultFootprint = isMon ? LEAP_MONSTER_FOOTPRINT_113C : LEAP_PLAYER_FOOTPRINT_113C
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const curFootprint =
    unit.footprintCollisionMask !== undefined
      ? unit.footprintCollisionMask
      : pathUnit?.pDynamicPath
        ? pathUnit.pDynamicPath.nFootprintCollisionMask
        : unit.unitType === 'player'
          ? LEAP_PLAYER_FOOTPRINT_113C
          : undefined
  if (curFootprint === defaultFootprint) return false

  const activeSkillId =
    unit.castState && (unit.castState.skillId === 132 || unit.castState.skillId === 143)
      ? unit.castState.skillId
      : unit.usedSkillParams &&
          (unit.usedSkillParams.skillId === 132 || unit.usedSkillParams.skillId === 143)
        ? unit.usedSkillParams.skillId
        : undefined
  let p1 = Math.floor(unit.x)
  let p2 = Math.floor(unit.y)
  if (activeSkillId !== undefined) {
    const saved = readSkillParams12_113c(unit, activeSkillId)
    if (saved.param1 !== 0 || saved.param2 !== 0) {
      p1 = saved.param1 | 0
      p2 = saved.param2 | 0
    }
  }
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, unit)
  world.clearSubTileCollisionPattern113c(p1, p2, pattern, defaultFootprint, unit.x, unit.y)
  const isDeadUnit =
    unit.dead || (isMon ? unit.mode === 0 || unit.mode === 12 : unit.mode === 0 || unit.mode === 17)
  if (!isDeadUnit) {
    // 0x6FB57E20(unit, p1, p2, 0): skips dead units (0x6FB57E80..0x6FB57EBF).
    unit.x = p1
    unit.y = p2
    unit.targetX = p1
    unit.targetY = p2
    syncUnitPosToPath113c(world, unit)
  }
  restoreLeapCollision0x6FB76060(world, unit, p1, p2)
  return true
}

/**
 * `D2Client.dll 0x6FB75F20` (`InitLeapPath`):
 * Reads `(Param1, Param2)` (`0` -> return `false`), sets `usedSkillFlags = 0x1101` (`#10137`),
 * clears move-test (`#11164`) and footprint (`#11056`) collision masks to `0`, sets path target
 * `(Param1, Param2)` (`#10286`), sets `pathType = 9` (`#10647`), sets velocity to `MonStats.Run << 8`
 * (monsters) or `CharStats.RunVelocity << 8` (players) (`#10488`), and runs `#10334`.
 */
export function initLeapPath0x6FB75F20(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
): boolean {
  const pathUnit = resolveUnitPathUnit113c(world, unit, true)
  const pPath = pathUnit?.pDynamicPath
  if (!pathUnit || !pPath) return false
  const { param1: p1, param2: p2 } = readSkillParams12_113c(unit, skillId)
  if (p1 === 0 || p2 === 0) return false
  const runVel = resolveLeapRunVelocity0x6FB75F82(unit)
  if (runVel === null) return false

  unit.usedSkillFlags = 0x1101
  if (unit.castState && unit.castState.skillId === skillId) {
    unit.castState.leapPhaseFlags = 0x100
  }
  unit.collisionMask = 0
  unit.footprintCollisionMask = 0
  unit.pathType = 9
  const dwVelocity = (runVel << 8) | 0
  unit.dwVelocity = dwVelocity

  PATH_SetMoveTestCollisionMask(pPath, 0)
  PATH_SetFootprintCollisionMask(pPath, 0)
  D2COMMON_10170_PathSetTargetPos(pPath, p1, p2)
  unit.targetX = p1
  unit.targetY = p2
  unit.targetUnit = undefined
  PATH_SetType(pPath, 9)
  PATH_SetVelocity(pPath, dwVelocity, '..\\Source\\D2Client\\SKILLS\\SkillsBar.cpp', 0x237)
  D2Common_10142(pPath, pathUnit, 0)
  return true
}

/**
 * `D2Client.dll 0x6FB765B0` (`InitLeapTrajectory`):
 * Reads `vel = #10777(pPath) >> 8` (`0` -> return `undefined`), `dist = max(1, #10080(unit, p1, p2))`,
 * `rawTicks = (dist << 16) / (vel << 12)`, `flightTicks = max(1, rawTicks > 1 ? rawTicks - 1 : rawTicks)`,
 * gravity from `.rdata 0x6FB85F54`, and initializes `unit.traj3d` via `0x6FB77C80` (`lobTraj3d`).
 */
export function initLeapTrajectory0x6FB765B0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
): LeapTrajectoryParams113c | undefined {
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const pPath = pathUnit?.pDynamicPath
  if (!pPath && unit.dwVelocity === undefined) return undefined
  const { param1: p1, param2: p2 } = readSkillParams12_113c(unit, skillId)
  const rawVel = pPath ? PATH_GetVelocity(pPath) : (unit.dwVelocity ?? 0)
  const velMag = rawVel >> 8
  if (velMag === 0) return undefined
  const dist = Math.max(1, d2OctagonalDistance0x6FDCF5E0(unit.x, unit.y, p1, p2))
  const params = computeLeapTrajectoryParams113c(dist, velMag)
  unit.traj3d = {
    ...lobTraj3d(params.totalTicks, 0, params.accelZ),
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    ax: 0,
    ay: 0,
  }
  unit.altitude = 0
  const cs = unit.castState?.skillId === skillId ? unit.castState : undefined
  if (cs) {
    cs.leapVelMag = params.velMag
    cs.leapPeakZ = params.peakZ
    cs.leapTotalTicks = params.totalTicks
    cs.leapSizeIdx = params.sizeIdx
    cs.leapPosZ = 0
    cs.leapVelZ = params.initialVelZ
    cs.leapAccelZ = params.accelZ
    cs.leapTick = 0
  }
  return params
}

/**
 * `D2Client.dll 0x6FB76150`: `sandleaper1` (`BaseId === 78`) post-leap bounce/retreat.
 * Looks up `(Param3, Param4)` target unit; if found, sets `usedSkillFlags = 1`, rewinds `dwSeqFrame`
 * to `12`, aligns `+0x48`, clears move flags/target unit, computes `(3*landX - 2*tx, 3*landY - 2*ty)`,
 * skips town destinations, and initializes `PATHTYPE_KNOCKBACK_CLIENT` (`11`, `nDist = 5`).
 */
function runSandLeaperLanding0x6FB76150(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  landX: number,
  landY: number,
): void {
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const pPath = pathUnit?.pDynamicPath
  if (!pathUnit || !pPath) return
  const params = readSkillParams1234_113c(unit, skillId)
  if (params.param3 === undefined || params.param4 === undefined) return
  if (params.param3 < 0 || params.param3 > 5) return
  const target = world.getUnit(unitTypeFromId(params.param3 as 0 | 1 | 2 | 3 | 4 | 5), params.param4)
  if (!target) return

  unit.usedSkillFlags = 1
  setUnitSeqFrame0x6FD7F0C0(unit, 12)
  alignUnitFrameRemain0x100(world, unit)
  D2COMMON_10212_PATH_SetMoveFlags(pathUnit, 0)
  PATH_RecacheRoomIfNeeded(pPath)
  PATH_SetNewDistance(pPath, 5)
  PATH_SetStepNum(pPath, 1)
  PATH_SetTargetUnit(pPath, null)

  const runX = (3 * (landX | 0) - 2 * Math.floor(target.x)) | 0
  const runY = (3 * (landY | 0) - 2 * Math.floor(target.y)) | 0
  if (world._revealedRooms.size > 0) {
    const rooms = world.resolveNearRoom0x6FAB1400(unit.x, unit.y, runX, runY) as {
      readonly fromArea: number
      readonly targetArea: number
    }
    if (rooms.targetArea > 0 && isTownLevel(rooms.targetArea)) return
  } else if (isTownLevel(world.areaId)) {
    return
  }
  D2COMMON_10170_PathSetTargetPos(pPath, runX, runY)
  PATH_SetType(pPath, 11)
  D2COMMON_10190_PATH_SetDistance(pPath, 5)
  D2Common_10142(pPath, pathUnit, 0)
  unit.pathType = 11
  unit.targetX = runX
  unit.targetY = runY
  unit.targetUnit = undefined
}

/**
 * `D2Client.dll 0x6FB76AA0` (`StepAndLandLeap`, returns `false` while airborne, `true` on landing):
 * - Airborne (`(z >> 11) !== 0 && (unitTileX !== p1 || unitTileY !== p2)`): holds `dwSeqFrame` via `#10542`
 *   (`10` player, `8` `MonStats.BaseId === 0x4E` `sandleaper1`, `12` if `#10080 < 2` else `10` for
 *   `MonStats.BaseId === 0x21C` `ancientbarb1`, `0` other monsters) and aligns `+0x48` (`(r & ~0xff) + 0x100`).
 * - Landing: calls `0x6FB76060`, zeroes 3D trajectory pos, attaches overlay `0x50` (`'dust'`) iff `bLandingDust`,
 *   plays terrain footstep `0x6FAD2FB0(unit, 1)`, plays `0x9D5` (`2517`) for players only, and calls
 *   `0x6FB76150` for `sandleaper1` (`BaseId === 0x4E`).
 */
export function stepAndLandLeap0x6FB76AA0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  bLandingDust: boolean,
): boolean {
  const { param1: p1, param2: p2 } = readSkillParams12_113c(unit, skillId)
  const zPx = unit.traj3d !== undefined ? unit.traj3d.z >> TRAJ_FIXED_SHIFT : 0
  const isMon = unit.unitType === 'monster'
  const baseId = isMon ? resolveMonsterBaseId0x6FB76B02(unit.classId) : -1

  if (zPx !== 0 && (Math.floor(unit.x) !== p1 || Math.floor(unit.y) !== p2)) {
    let holdFrame = 10
    if (isMon) {
      if (baseId === 0x4e) {
        holdFrame = 8
      } else if (baseId === 0x21c) {
        holdFrame = d2OctagonalDistance0x6FDCF5E0(unit.x, unit.y, p1, p2) < 2 ? 12 : 10
      } else {
        holdFrame = 0
      }
    }
    setUnitSeqFrame0x6FD7F0C0(unit, holdFrame)
    alignUnitFrameRemain0x100(world, unit)
    return false
  }

  restoreLeapCollision0x6FB76060(world, unit, p1, p2)
  if (unit.traj3d !== undefined) {
    unit.traj3d.x = 0
    unit.traj3d.y = 0
    unit.traj3d.z = 0
  }
  unit.altitude = 0
  if (bLandingDust) {
    world.attachUnitOverlay(unit, 'dust', false)
  }
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  const unitRef = {
    unitType: unit.unitType,
    id: unit.id,
    x: unit.x,
    y: unit.y,
    ...(isSelf ? { isLocalPlayer: true } : {}),
  }
  const fsId = resolveUnitFootstepSound0x6FAD2FB0(world, unit, true)
  if (fsId > 0) {
    world.pushSoundRequest({
      soundId: fsId,
      unitId: unit.id,
      unit: unitRef,
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
  }
  if (isMon) {
    if (baseId === 0x4e) {
      runSandLeaperLanding0x6FB76150(world, unit, skillId, p1, p2)
    }
  } else {
    world.pushSoundRequest({
      kind: 'sound',
      soundId: LEAP_LAND_SOUND_ID_113C,
      unitId: unit.id,
      unit: unitRef,
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
  }
  return true
}

/**
 * `SkillCltDoFunc[43]` (`D2Client.dll 0x6FB76ED0`, `Skills.txt` `#132 Leap`):
 * 3-phase flag machine (`0x100` -> `stepAndLandLeap0x6FB76AA0(true)`, `0x02` -> `restoreLeapCollision0x6FB76060(curX, curY)`
 * + flags `0`, `0x80` -> `initLeapPath0x6FB75F20` + `initLeapTrajectory0x6FB765B0`, else sets flags `0x1000`
 * for non-monsters only so `sandleaper1`'s `usedSkillFlags = 1` from `0x6FB76150` is preserved).
 */
export function runCltDo43Leap0x6FB76ED0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId = 132,
): boolean {
  const flags = caster.usedSkillFlags ?? 0
  if ((flags & 0x100) !== 0) {
    const landed = stepAndLandLeap0x6FB76AA0(world, caster, skillId, true)
    if (!landed && (flags & 0x02) === 0) {
      return false
    }
  }
  if ((flags & 0x02) !== 0) {
    restoreLeapCollision0x6FB76060(world, caster, Math.floor(caster.x), Math.floor(caster.y))
    caster.usedSkillFlags = 0
    return true
  }
  if ((flags & 0x80) !== 0) {
    initLeapPath0x6FB75F20(world, caster, skillId)
    initLeapTrajectory0x6FB765B0(world, caster, skillId)
    return true
  }
  if (caster.unitType !== 'monster') {
    caster.usedSkillFlags = 0x1000
  }
  if (caster.castState && caster.castState.skillId === skillId) {
    caster.castState.leapPhaseFlags = 0x1000
  }
  return true
}

/**
 * `SkillCltDoFunc[44]` (`D2Client.dll 0x6FB76D00`, `Skills.txt` `#143 Leap Attack`):
 * Shares the 3-phase `0x100`/`0x02`/`0x80` machine with `CltDo[43]`; on touchdown, resolves saved
 * `(Param3, Param4)` target or falls back to radius-3 GUID search (`0xA783`), faces target and plays
 * weapon swing sound (`0x6FAD2280`) on hit, or sets fast-finish `0x400` on miss, then sets flags `0x1000`.
 */
export function runCltDo44LeapAttack0x6FB76D00(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId = 143,
): { readonly landed: boolean; readonly hitTarget: boolean; readonly forceStopped: boolean; readonly ok: boolean } {
  const flags = caster.usedSkillFlags ?? 0
  let landed = false
  let hitTarget = false
  if ((flags & 0x100) !== 0) {
    landed = stepAndLandLeap0x6FB76AA0(world, caster, skillId, true)
    if (!landed && (flags & 0x02) === 0) {
      return { landed: false, hitTarget: false, forceStopped: false, ok: false }
    }
    if (landed) {
      const params = readSkillParams1234_113c(caster, skillId)
      const savedType = params.param3 ?? caster.castState?.chargeTargetType
      const savedId = params.param4 ?? caster.castState?.chargeTargetId
      let landTarget: ClientUnit | undefined
      if (savedType !== undefined && savedType !== 6 && savedType >= 0 && savedType <= 5 && savedId !== undefined) {
        landTarget = world.getUnit(unitTypeFromId(savedType as 0 | 1 | 2 | 3 | 4 | 5), savedId)
      }
      if (!landTarget) {
        landTarget = findNextTargetByGuid0x6FB51A50(
          world,
          caster,
          caster.x,
          caster.y,
          3,
          0x0503,
          -1,
        ).target
      }
      if (landTarget) {
        caster.faceToward(landTarget.x, landTarget.y, true)
        const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
        const swingSnd = resolveWeaponSwingSoundId0x6FAD2280(world, caster)
        if (swingSnd > 0) {
          world.pushSoundRequest({
            kind: 'skill-keyframe',
            soundId: swingSnd,
            skillId,
            unitId: caster.id,
            unit: {
              unitType: caster.unitType,
              id: caster.id,
              x: caster.x,
              y: caster.y,
              ...(isSelf ? { isLocalPlayer: true } : {}),
            },
            x: caster.x,
            y: caster.y,
            local: isSelf,
          })
        }
        hitTarget = true
      } else {
        caster.animStepSpeed256 = 0x400
      }
    }
  }
  if ((flags & 0x02) !== 0) {
    restoreLeapCollision0x6FB76060(world, caster, Math.floor(caster.x), Math.floor(caster.y))
    caster.usedSkillFlags = 0
    return { landed, hitTarget, forceStopped: true, ok: true }
  }
  if ((flags & 0x80) !== 0) {
    initLeapPath0x6FB75F20(world, caster, skillId)
    initLeapTrajectory0x6FB765B0(world, caster, skillId)
    return { landed: false, hitTarget: false, forceStopped: false, ok: true }
  }
  caster.usedSkillFlags = 0x1000
  if (caster.castState && caster.castState.skillId === skillId) {
    caster.castState.leapPhaseFlags = 0x1000
  }
  return { landed, hitTarget, forceStopped: false, ok: hitTarget }
}

/**
 * `SkillCltDoFunc[45]` (`D2Client.dll 0x6FB764B0`, `Skills.txt` `#151 Whirlwind`):
 * - `(flags & 3) === 3`: clears reserved destination collision at `(Param1, Param2)` (`#11073`),
 *   restores footprint (`0x80` player / `0x100` monster, `#11056`) & move-test mask (`0x1c09` / `0x3c01`, `#11164`),
 *   clears `usedSkillFlags = 0` (`#10137`), and stops loop sound `0x9E3` (`2531`).
 * - Else `(flags & 1) !== 0`: rewinds `dwSeqFrame` to `3` (`#10542`) and sets `[unit+0x48] = 0x500`
 *   (`dwFrameRemain` / `npcUnit.wFrameCount`).
 * - Never attaches `'whirlwind'` overlay or mutates state `174` (driven solely by server `aurastate`).
 */
export function runCltDo45Whirlwind0x6FB764B0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId = 151,
  emitStopSound = true,
): boolean {
  const isPlayer = caster.unitType === 'player'
  const footprint = isPlayer ? LEAP_PLAYER_FOOTPRINT_113C : LEAP_MONSTER_FOOTPRINT_113C
  const moveMask = isPlayer ? LEAP_PLAYER_COLMASK_113C : LEAP_MONSTER_COLMASK_113C
  const { param1: p1, param2: p2 } = readSkillParams12_113c(caster, skillId)
  const flags = caster.usedSkillFlags ?? 0
  if ((flags & 0x03) === 0x03) {
    if (p1 !== 0 || p2 !== 0) {
      const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
      world.clearSubTileCollisionPattern113c(p1, p2, pattern, footprint, caster.x, caster.y)
    }
    caster.footprintCollisionMask = footprint
    caster.collisionMask = moveMask
    const pathUnit = resolveUnitPathUnit113c(world, caster, false)
    if (pathUnit?.pDynamicPath) {
      PATH_SetFootprintCollisionMask(pathUnit.pDynamicPath, footprint)
      PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, moveMask)
    }
    caster.usedSkillFlags = 0
    if (emitStopSound) {
      emitWhirlwindStopSound0x6FB7655D(world, caster)
    }
    return true
  }
  if ((flags & 0x01) !== 0) {
    setUnitSeqFrame0x6FD7F0C0(caster, 3)
    const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
    if (npcUnit) {
      npcUnit.wFrameCount = 0x500
    }
    if (caster.castState) {
      caster.castState.dwFrameRemain = 0x500
    }
  }
  return true
}
