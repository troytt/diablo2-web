/**
 * Client skill-start (CltSt) gating and movement skill CltSt initialization.
 */
import {
  D2Common_10142,
  D2Common_10231,
  PATH_GetNumberOfPathPoints,
  PATH_SetNewDistance,
  PATH_SetTargetUnit,
  PATH_SetType,
} from '../../../common/path/index.ts'
import { PATH_SetMoveTestCollisionMask } from '../../../common/path/path.ts'
import {
  type D2SeedStrc,
  SEED_InitLowSeed,
  SEED_InitSeed,
  SEED_RollLimitedRandomNumber,
} from '../../../common/rng/d2-rng.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import { getMonsterSpawnInfo113c } from '../../../common/units/mon-spawn-info-113c.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { collisionGetFreeCoordinates, isBlockedWithUnitSize } from '../../../common/world/act-spawn-location.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { unitTypeToId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  checkPlayerAmmo0x6FB50A30,
  checkPlayerAttackWeapon0x6FB50EA0,
  checkPlayerThrowStart0x6FB50E70,
  isUnitInMeleeRange0x6FD826C0,
  isValidIronGolemItem0x6FB782A0,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveSkillTargetCoordinates0x6FB51340,
} from '../skill-targeting-113c.ts'
import { areClientUnitsHostile0x6FB562A0 } from '../state-funcs-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  checkSkillTargetRoom0x6FB75FE0,
  computeWhirlwindPath0x6FB77370,
  emitPlayerSpeech0x6FAD3200,
  findLeapLandingPos0x6FB766A0,
  findMeleeTargetPosition0x6FDA1870,
  LEAP_MONSTER_COLMASK_113C,
  LEAP_MONSTER_FOOTPRINT_113C,
  LEAP_PLAYER_COLMASK_113C,
  LEAP_PLAYER_FOOTPRINT_113C,
  queueMeleeAttackFallback0x6FB53040,
  resolveUnitCollisionPattern0x6FD845D0,
  resolveUnitCollisionSize0x6FD80F80,
  resolveUnitPathUnit113c,
  SPEECH_CODE_IMPOSSIBLE_113C,
} from './movement-path-helpers.ts'
import {
  hasUdeadState113c,
  isValidReviveCorpse0x6FB784A0,
  resolveCorpseForCltSt113c,
  setUnitTargetFlags0x0E113c,
  type SkillParams1234_113c,
  writeSkillParam1_113c,
  writeSkillParams1234_113c,
} from './skill-helpers.ts'

type MovementCltStResult113c =
  | { readonly ok: false }
  | { readonly ok: true; readonly fallbackAttack: true; readonly target: ClientUnit | undefined }
  | {
      readonly ok: true
      readonly fallbackAttack: false
      readonly destX: number
      readonly destY: number
      readonly waypoints?: readonly { readonly x: number; readonly y: number }[] | undefined
      readonly params: SkillParams1234_113c
    }

/**
 * Shared implementation of `CltSt[29]` (`0x6FB776C0`, `#132 Leap`), `CltSt[30]` (`0x6FB77550`,
 * `#143 Leap Attack`), and `CltSt[31]` (`0x6FB77370`, `#151 Whirlwind`).
 */
export function runMovementSkillCltSt113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  cltStFunc: 29 | 30 | 31,
  skillId: number,
  targetX: number | undefined,
  targetY: number | undefined,
  skillLevel: number,
  prevCastSkillId: number | undefined,
  prevUsedSkillFlags: number,
): MovementCltStResult113c {
  const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
  if (isSelf) {
    if (caster.states.has(54)) return { ok: false }
    if (prevCastSkillId === skillId && (prevUsedSkillFlags & 0x01) !== 0) return { ok: false }
  }
  const ux = Math.floor(caster.x)
  const uy = Math.floor(caster.y)

  if (cltStFunc === 31) {
    // D2Client.dll 0x6FB77370 (CltSt[31], #151 Whirlwind):
    // 0x6FB7737D: player (0) or monster (1) only; 0x6FB77408..23: in-melee Attack1 fallback (0x6FB53040).
    if (caster.unitType !== 'player' && caster.unitType !== 'monster') return { ok: false }
    const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (target && isUnitInMeleeRange0x6FD826C0(world, caster, target, 0)) {
      return { ok: true, fallbackAttack: true, target }
    }
    const isPlayer = caster.unitType === 'player'
    const restoreMask = isPlayer ? LEAP_PLAYER_COLMASK_113C : LEAP_MONSTER_COLMASK_113C
    const footprint = isPlayer ? LEAP_PLAYER_FOOTPRINT_113C : LEAP_MONSTER_FOOTPRINT_113C
    const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
    const pathUnit = resolveUnitPathUnit113c(world, caster, false)
    // 0x6FB7743B..0x6FB774FB: compute PATHTYPE_STRAIGHT (7) with 0x0C01 via D2Common.#10334 (bAllowInTown=0).
    // On failure (0 points: flush against wall, out of near-rooms, delta > 100), restore 0x1C09/0x3C01 and fail.
    const wwPath = computeWhirlwindPath0x6FB77370(world, caster, coords.x, coords.y)
    if (!wwPath) {
      caster.collisionMask = restoreMask
      if (pathUnit?.pDynamicPath) {
        PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, restoreMask)
      }
      return { ok: false }
    }
    const { destX, destY, waypoints } = wwPath
    // 0x6FB774C3: moveTestMask = 0x401 during WW; 0x6FB774FE..0x6FB7750F: reserve truncated destination cell.
    caster.collisionMask = 0x0401
    if (pathUnit?.pDynamicPath) {
      PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, 0x0401)
      PATH_SetType(pathUnit.pDynamicPath, 7)
    }
    caster.pathType = 7
    world.setSubTileCollisionPattern113c(destX, destY, pattern, footprint, ux, uy)
    const params: SkillParams1234_113c = { param1: destX, param2: destY }
    writeSkillParams1234_113c(caster, skillId, params)
    caster.usedSkillFlags = 1
    return { ok: true, fallbackAttack: false, destX, destY, waypoints, params }
  }

  if (cltStFunc === 30) {
    // D2Client.dll 0x6FB77550 (CltSt[30], #143 Leap Attack):
    // #10566 landing resolution -> in-melee 0x6FB53040 fallback -> player speech 0x13 on failure.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    const pos = findMeleeTargetPosition0x6FDA1870(world, caster, target, targetX, targetY)
    if (!pos) {
      if (target && isUnitInMeleeRange0x6FD826C0(world, caster, target, 0)) {
        return { ok: true, fallbackAttack: true, target }
      }
      if (caster.unitType !== 'monster') {
        emitPlayerSpeech0x6FAD3200(world, caster, SPEECH_CODE_IMPOSSIBLE_113C)
      }
      return { ok: false }
    }
    if (world._revealedRooms.size > 0 && world.resolveAreaFromRevealedRooms(ux, uy) <= 0) {
      return { ok: false }
    }
    const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
    // 0x6FB77649: v1.13c pushes hardcoded mask 0x80 for both players and monsters.
    world.setSubTileCollisionPattern113c(pos.x, pos.y, pattern, LEAP_PLAYER_FOOTPRINT_113C, ux, uy)
    const params: SkillParams1234_113c = target
      ? { param1: pos.x, param2: pos.y, param3: unitTypeToId(target.unitType), param4: target.id }
      : { param1: pos.x, param2: pos.y, param3: 6 }
    writeSkillParams1234_113c(caster, skillId, params)
    caster.usedSkillFlags = 0x1080
    return { ok: true, fallbackAttack: false, destX: pos.x, destY: pos.y, params }
  }

  // D2Client.dll 0x6FB776C0 (CltSt[29], #132 Leap):
  const isMon = caster.unitType === 'monster'
  let destX = 0
  let destY = 0
  let noTargetMonsterParam4: number | undefined
  if (isMon) {
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    let rawX: number
    let rawY: number
    if (target) {
      // 0x6FB77776..0x6FB777A5: monster overshoot dest = (2*tx - cx, 2*ty - cy).
      rawX = (2 * Math.floor(target.x) - ux) | 0
      rawY = (2 * Math.floor(target.y) - uy) | 0
    } else {
      const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
      rawX = Math.floor(coords.x)
      rawY = Math.floor(coords.y)
      noTargetMonsterParam4 = -1
    }
    const unitSize = resolveUnitCollisionSize0x6FD80F80(caster)
    const isCellBlocked = (cx: number, cy: number): boolean =>
      world.isSubTileBlockedByMask113c(cx, cy, LEAP_MONSTER_COLMASK_113C, ux, uy)
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      rawX,
      rawY,
      50,
      1,
    )
    if (!free) return { ok: false }
    destX = free.x
    destY = free.y
  } else {
    const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
    if (!checkSkillTargetRoom0x6FB75FE0(world, caster, skillId, coords.x, coords.y)) {
      return { ok: false }
    }
    const landed = findLeapLandingPos0x6FB766A0(world, caster, skillId, skillLevel, coords.x, coords.y)
    if (!landed) return { ok: false }
    destX = landed.x
    destY = landed.y
  }
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
  // 0x6FB77841: v1.13c pushes hardcoded mask 0x80 for both players and monsters.
  world.setSubTileCollisionPattern113c(destX, destY, pattern, LEAP_PLAYER_FOOTPRINT_113C, ux, uy)
  let param3: number | undefined
  let param4: number | undefined = noTargetMonsterParam4
  if (isMon) {
    const recheckTarget = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (recheckTarget) {
      param3 = unitTypeToId(recheckTarget.unitType)
      param4 = recheckTarget.id
    }
  }
  const params: SkillParams1234_113c = {
    param1: destX,
    param2: destY,
    ...(param3 !== undefined ? { param3 } : {}),
    ...(param4 !== undefined ? { param4 } : {}),
  }
  writeSkillParams1234_113c(caster, skillId, params)
  // 0x6FB77891: push 0x1080; call D2Common.#10137.
  caster.usedSkillFlags = 0x1080
  return { ok: true, fallbackAttack: false, destX, destY, params }
}

/**
 * Outcome of ALL `SkillCltStFunc` validation gates (`D2Client.dll 0x6FB51CF0`), covering all 13
 * `stsuccessonly=1` `Skills.txt` slots (`5, 17, 20, 21, 23, 24, 25, 26, 28, 29, 30, 31, 53`) plus `13` (Strafe ammo):
 * - `CltSt5`  (`0x6FAF09B0`, #253 Psychic Hammer, #275 Dragon Flight): explicit living target, non-town.
 * - `CltSt13` (`0x6FAC5500`, #26 Strafe): ammo verification via `0x6FB50A30`.
 * - `CltSt17` (`0x6FB23C10`, #62 Hydra): non-town, non-zero target coords, unblocked cell.
 * - `CltSt20` (`0x6FB78410`, #70/#80 Raise Skeleton / Mage): selectable dead monster corpse.
 * - `CltSt21` (`0x6FB78330`, #74/#83/#351 Corpse / Poison Explosion): selectable dead monster corpse.
 * - `CltSt23` (`0x6FB782A0`, #90 Iron Golem): ground metallic item target (`unitType === 'item'`).
 * - `CltSt24` (`0x6FB78620`, #95 Revive): `isValidReviveCorpse0x6FB784A0`.
 * - `CltSt25` (`0x6FADBF40`, #107/#352 Charge): active local-player re-entry guard.
 * - `CltSt26` (`0x6FB76400`, #131 Find Potion): selectable dead SOFT monster corpse (`MonStats2.SOFT`).
 * - `CltSt28` (`0x6FB76350`, #142 Find Item): selectable dead monster corpse (`CORPSESEL`, SOFT checked in Do[40]).
 * - `CltSt29/30/31` (`#132 Leap`, `#143 Leap Attack`, `#151 Whirlwind`): local `STATE_UNINTERRUPTABLE (54)` & active re-entry guard.
 * - `CltSt53` (`0x6FAC51B0`, #106 Zeal): valid skill row / non-town.
 */
export function cltStSucceeds113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX?: number,
  targetY?: number,
  prevCastSkillId: number | undefined = caster.castState?.skillId,
  prevUsedSkillFlags: number = caster.usedSkillFlags ?? 0,
  skillLevel: number = caster.castState?.skillLevel ?? caster.skillLevel ?? 1,
): boolean {
  const row = getSkillClientRow113c(skillId)
  if (!row) return true
  const f = row.cltStFunc
  const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)

  if (f === 1) {
    // D2Client.dll 0x6FB50EA0 (#0 Attack): bow/xbow calls CheckAmmo (0x6FB50A30); melee rejects tpot (0x26).
    return checkPlayerAttackWeapon0x6FB50EA0(world, caster)
  }
  if (f === 2) {
    // D2Client.dll 0x6FB50E70 (#2 Throw & #4 Left Hand Throw): CheckAmmo (0x6FB50A30) + active weapon != NULL.
    return checkPlayerThrowStart0x6FB50E70(world, caster, skillId)
  }
  if (f === 7) {
    // D2Client.dll 0x6FAF01A0 (#264 Cloak of Shadows): rejects recast while Skills.txt aurastate (153) is active.
    const auraState = row.auraState
    if (auraState < 0 || auraState >= 185) return false
    return !caster.states.has(auraState)
  }
  if (f === 11 || f === 13) {
    // D2Client.dll 0x6FAC4F30 (CltSt[11], 19 bow/jav/throw skills) & 0x6FAC5500 (CltSt[13], #26 Strafe).
    return checkPlayerAmmo0x6FB50A30(world, caster, skillId)
  }
  if (f === 17 || f === 22) {
    // D2Client.dll 0x6FB23C10 (CltSt[17] #62 Hydra) & 0x6FB78510 (CltSt[22] #78 Bone Wall / #88 Bone Prison):
    // 1) pRoom = D2Common.#10331(caster); NULL -> 0;
    // 2) (x, y) = 0x6FB51340 (target unit / path target, facing point when either coordinate is 0);
    // 3) pTargetRoom = 0x6FAB1400(pRoom, x, y) — the caster's room or one of its near rooms; NULL -> 0;
    // 4) unless Skills.txt `InTown` (+0x05 bit 0) is set, a town target room (D2Common.#10057) -> 0.
    // A world that has received no S2C 0x07 room reveal carries no room partition at all; it is one room of
    // level `world.areaId` (the convention of CltSt[5] below and of filter bit 0x100 in 0x6FB51620).
    const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
    let targetArea: number
    if (world._revealedRooms.size > 0) {
      const rooms = world.resolveNearRoom0x6FAB1400(caster.x, caster.y, coords.x, coords.y) as {
        readonly fromArea: number
        readonly targetArea: number
      }
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return false
      targetArea = rooms.targetArea
    } else {
      targetArea = world.areaId
    }
    if (!isSkillAllowedInTown(skillId) && isTownLevel(targetArea)) return false
    return true
  }
  if (f === 25) {
    if (isSelf && prevCastSkillId === skillId && (prevUsedSkillFlags & 1) !== 0) {
      return false
    }
    return true
  }
  if (f === 29 || f === 30 || f === 31) {
    const res = runMovementSkillCltSt113c(
      world,
      caster,
      f,
      skillId,
      targetX,
      targetY,
      skillLevel,
      prevCastSkillId,
      prevUsedSkillFlags,
    )
    if (!res.ok) return false
    if (res.fallbackAttack) {
      return queueMeleeAttackFallback0x6FB53040(world, caster, res.target)
    }
    return true
  }
  if (f === 32) {
    // D2Client.dll 0x6FB07200 (CltSt[32], #161 MagottUp):
    // 1) D2Common.#10595 anim init; 2) dwFlags |= 0x0E; 3) pile missile (spawned in applySkillCastToUnitImpl);
    // 4) D2Common.#10589 size + #10509 free-tile search (mask 0x1c09, radius 50); 5) #10075 relocate;
    // 6) #10565(room, x, y, pattern=1, mask=0x1000).
    const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
    if (npcUnit) {
      world.npcMotion.initAnimStartFrame10595(npcUnit)
    }
    setUnitTargetFlags0x0E113c(world, caster, true)
    const ox = Math.floor(caster.x)
    const oy = Math.floor(caster.y)
    if (world._revealedRooms.size > 0 && world.resolveAreaFromRevealedRooms(ox, oy) <= 0) {
      return false
    }
    const unitSize =
      caster.unitType === 'monster'
        ? getMonsterSizeXByHcIdx(caster.classId)
        : caster.unitType === 'player'
          ? 2
          : caster.unitType === 'object'
            ? (caster.objectMeta?.sizeX ?? 1)
            : 1
    const isCellBlocked = (cx: number, cy: number): boolean =>
      world.isSubTileBlockedByMask113c(cx, cy, 0x1c09, ox, oy)
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      ox,
      oy,
      50,
      1,
    )
    if (!free) return false
    const pathUnit =
      caster.unitType === 'monster'
        ? npcUnit
        : world.resolvePathUnitForNpcMotion?.(unitTypeToId(caster.unitType), caster.id)
    const pPath = pathUnit?.pDynamicPath
    if (!pathUnit || !pPath) return false
    const destRoom = world.npcMotion?.findOrCreateRoomAt(free.x, free.y, pPath.pRoom) ?? null
    if (!destRoom) return false
    if (D2Common_10231(pPath, pathUnit, destRoom, free.x, free.y) === 0) return false
    caster.x = free.x
    caster.y = free.y
    caster.targetX = free.x
    caster.targetY = free.y
    world.setSubTileCollisionPattern113c(free.x, free.y, 1, 0x1000, free.x, free.y)
    return true
  }
  if (f === 33) {
    // D2Client.dll 0x6FB06BB0 (CltSt[33], #162 MagottDown):
    // clears dwFlags &= ~0x0E and removes pattern-5 collision mask 0x1000 at caster position (#11073).
    setUnitTargetFlags0x0E113c(world, caster, false)
    const cx = Math.floor(caster.x)
    const cy = Math.floor(caster.y)
    world.clearSubTileCollisionPattern113c(cx, cy, 5, 0x1000, cx, cy)
    return true
  }
  if (f === 34) {
    // D2Client.dll 0x6FB07120 (CltSt[34], #164 AndrialSpray):
    // requires confirmed target unit (0x6FADA0B0 + #10392); returns 0 without writing params if NULL.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const tx = Math.floor(target.x)
    const ty = Math.floor(target.y)
    caster.usedSkillParams = { skillId, param1: tx, param2: ty }
    const cs = caster.castState
    if (cs && cs.skillId === skillId) {
      cs.skillParam1 = tx
      cs.skillParam2 = ty
      cs.andarialSprayTargetX = tx
      cs.andarialSprayTargetY = ty
      cs.andarialSprayStep = 0
      cs.dwFrame = 0
    }
    return true
  }
  if (f === 35) {
    // D2Client.dll 0x6FB07060 (CltSt[35], #166 Swarm Move):
    // requires confirmed target unit (#10392) and dynamic path; sets dist=5 (#10168), pathType=2 (#10647),
    // computes path (#10334), falls back to pathType=1 when #10800 <= 0, then sets usedSkillFlags=1 (#10137).
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const pathUnit =
      caster.unitType === 'monster'
        ? world.npcMotion?.getUnit(caster.id)
        : world.resolvePathUnitForNpcMotion?.(unitTypeToId(caster.unitType), caster.id)
    const pPath = pathUnit?.pDynamicPath
    if (!pathUnit || !pPath) return false
    if (!pPath.pRoom) {
      pPath.pRoom = world.npcMotion?.findOrCreateRoomAt(Math.floor(caster.x), Math.floor(caster.y), null) ?? null
    }
    const targetPathUnit = world.resolvePathUnitForNpcMotion?.(unitTypeToId(target.unitType), target.id) ?? null
    if (!targetPathUnit) return false
    world.npcMotion?.findOrCreateRoomAt(Math.floor(target.x), Math.floor(target.y), pPath.pRoom)
    PATH_SetTargetUnit(pPath, targetPathUnit)
    PATH_SetNewDistance(pPath, 5)
    PATH_SetType(pPath, 2)
    D2Common_10142(pPath, pathUnit, 0)
    if (PATH_GetNumberOfPathPoints(pPath) <= 0) {
      PATH_SetType(pPath, 1)
      D2Common_10142(pPath, pathUnit, 0)
      if (PATH_GetNumberOfPathPoints(pPath) <= 0) return false
    }
    caster.pathType = pPath.dwPathType
    caster.usedSkillFlags = 1
    return true
  }
  if (f === 36) {
    // D2Client.dll 0x6FB06A60 (CltSt[36], #167 Nest / #320 EvilHutSpawner):
    // calls D2Common.#11086(caster, 1, skillId, slvl, &mode, &x, &y) -> MonStats.txt spawn/spawnx/spawny
    // (returns 0 if spawnId < 0; both #167 and #320 have empty Skills.txt summon for non-monsters).
    // Stores (x, y) in Param2/Param3 (#10554/#10748) and stamps pattern-1 collision 0x100 (#10565).
    if (caster.unitType !== 'monster') return false
    const spawnInfo = getMonsterSpawnInfo113c(caster.classId)
    if (!spawnInfo || spawnInfo.spawnId < 0) return false
    const sx = Math.floor(caster.x) + spawnInfo.spawnX
    const sy = Math.floor(caster.y) + spawnInfo.spawnY
    const prevP1 =
      caster.castState?.skillId === skillId && caster.castState.skillParam1 !== undefined
        ? caster.castState.skillParam1
        : caster.usedSkillParams?.skillId === skillId
          ? caster.usedSkillParams.param1
          : 0
    caster.usedSkillParams = { skillId, param1: prevP1, param2: sx, param3: sy }
    if (caster.castState && caster.castState.skillId === skillId) {
      caster.castState.skillParam2 = sx
      caster.castState.skillParam3 = sy
    }
    caster.nestCollisionX = sx
    caster.nestCollisionY = sy
    world.setSubTileCollisionPattern113c(sx, sy, 1, 0x100, caster.x, caster.y)
    return true
  }
  if (f === 37) {
    // D2Client.dll 0x6FB069C0 (CltSt[37], #176 Submerge): clears dwFlags &= ~0x0E and returns 1.
    setUnitTargetFlags0x0E113c(world, caster, false)
    return true
  }
  if (f === 38) {
    // D2Client.dll 0x6FB069A0 (CltSt[38], #180 Emerge / #293 Self-resurrect): sets dwFlags |= 0x0E and returns 1.
    setUnitTargetFlags0x0E113c(world, caster, true)
    return true
  }
  if (f === 39) {
    // D2Client.dll 0x6FB07000 (CltSt[39], #181 Resurrect / #327 Resurrect2):
    // requires confirmed target unit (#10392); clears UNITFLAGEX_NODRAW (0x40000) on caster.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    caster.clientNoDraw = false
    if (caster.unitType === 'monster') {
      const npcUnit = world.npcMotion?.getUnit(caster.id)
      if (npcUnit) npcUnit.dwFlagEx = (npcUnit.dwFlagEx & ~0x40000) >>> 0
    }
    return true
  }
  if (f === 40) {
    // D2Client.dll 0x6FB06930 (CltSt[40], #193 DiabLight): initializes Param1 = eval(cltcalc1) (#10243).
    const rawCalc1 = row.cltCalc[0] ?? ''
    const cadence = rawCalc1 !== '' && Number.isFinite(Number(rawCalc1)) ? Math.trunc(Number(rawCalc1)) : 0
    writeSkillParam1_113c(caster, skillId, cadence)
    return true
  }
  if (f === 41) {
    // D2Client.dll 0x6FB066E0 (CltSt[41], #198 DiabRun): clears active skill flags to 0 (#10137) and returns 1.
    caster.usedSkillFlags = 0
    return true
  }
  if (f === 42) {
    // D2Client.dll 0x6FB06EE0 (CltSt[42], #206 Mosquito: calc1=4, calc2=7):
    // requires confirmed target unit (#10392); seeds local RNG with casterGUID + targetGUID (#10936/#10614),
    // rolls count in [calc1, calc2) clamped >= 1, and stores Param1=count, Param2=targetGUID, Param3=targetType.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const localSeed: D2SeedStrc = { lo: 0, hi: 0 }
    SEED_InitSeed(localSeed)
    SEED_InitLowSeed(localSeed, ((caster.id >>> 0) + (target.id >>> 0)) >>> 0)
    const calc1 = 4
    const calc2 = 7
    const count = Math.max(1, calc1 + SEED_RollLimitedRandomNumber(localSeed, calc2 - calc1))
    const targetGuid = target.id >>> 0
    const targetTypeId = unitTypeToId(target.unitType)
    caster.usedSkillParams = { skillId, param1: count, param2: targetGuid, param3: targetTypeId }
    if (caster.castState && caster.castState.skillId === skillId) {
      caster.castState.skillParam1 = count
      caster.castState.skillParam2 = targetGuid
      caster.castState.skillParam3 = targetTypeId
    }
    return true
  }
  if (f === 50) {
    // D2Client.dll 0x6FB74A20 (CltSt[50], #312 mon death sentry):
    // requires confirmed target unit (0x6FADA0B0 + #10392, NO #10096 corpse check); returns 0 if NULL.
    // Locks target (x, y) into Param1/Param2 (#10243/#10554) for CltDo[78].
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const tx = Math.floor(target.x)
    const ty = Math.floor(target.y)
    caster.usedSkillParams = { skillId, param1: tx, param2: ty }
    const cs = caster.castState
    if (cs && cs.skillId === skillId) {
      cs.skillParam1 = tx
      cs.skillParam2 = ty
    }
    return true
  }
  if (f === 51) {
    // D2Client.dll 0x6FB74990 (CltSt[51], #314 fenris rage):
    // requires confirmed target unit (0x6FADA0B0 + #10392, no proximity fallback) passing D2Common.#10096
    // (0x6FDA00E0: monster, mode === 12, no udead state, MonStats2 flag 7 corpseSel & flag 12 soft).
    // Caches (corpseX, corpseY, corpseClassId) into Param1..3 (#10243/#10554/#10748) for CltDo[79].
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target || target.unitType !== 'monster') return false
    if (target.mode !== 12) return false
    if (hasUdeadState113c(target)) return false
    if (
      !Number.isInteger(target.classId) ||
      target.classId < 0 ||
      target.classId >= MONSTATS_113C_ROWS.length ||
      !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.CORPSESEL) ||
      !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.SOFT)
    ) {
      return false
    }
    const tx = Math.floor(target.x)
    const ty = Math.floor(target.y)
    caster.usedSkillParams = { skillId, param1: tx, param2: ty, param3: target.classId }
    const cs = caster.castState
    if (cs && cs.skillId === skillId) {
      cs.skillParam1 = tx
      cs.skillParam2 = ty
      cs.skillParam3 = target.classId
    }
    return true
  }
  if (f === 53) {
    return !isTownLevel(world.areaId)
  }
  if (f === 5) {
    // D2Client.dll 0x6FAF09B0 (CltSt[5], #253 Psychic Hammer / #275 Dragon Flight):
    // 1) target = D2Common.#10392 after the 0x6FADA0B0 sync (which only drops a target unit that no longer
    //    exists); NULL -> 0;
    // 2) caster room in town (#10057(#10331(caster))) -> 0; 3) target room in town -> 0 (a NULL room is not town);
    // 4) target unit type must be player (0) or monster (1) (0x6FAF0A0D..0x6FAF0A16);
    // 5) result = 0x6FB562A0(target, caster) != 0. Nothing here tests the target's life: 0x6FB562A0 only has a
    //    dead-PLAYER branch (0x6FB5644F..0x6FB5646B) and decides monsters by MonStats2 / alignment (#10666).
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const roomArea = (u: ClientUnit): number =>
      world._revealedRooms.size > 0 ? world.resolveAreaFromRevealedRooms(u.x, u.y) : world.areaId
    if (isTownLevel(roomArea(caster))) return false
    if ((target as { inTown?: boolean }).inTown === true || isTownLevel(roomArea(target))) return false
    if (target.unitType !== 'player' && target.unitType !== 'monster') return false
    return areClientUnitsHostile0x6FB562A0(world, caster, target)
  }
  if (f === 23) {
    // 0x6FB782A0 (#90 Iron Golem): UNIT_ITEM, strict mode===3, metal (bitfield1 & 2),
    // ITEMFLAG_IDENTIFIED (0x10), valid room, unclaimed (!#11160).
    let target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target && caster.targetUnit === undefined && targetX !== undefined && targetY !== undefined) {
      for (const u of world._units.values()) {
        if (u.unitType === 'item' && !u.dead && Math.hypot(u.x - targetX, u.y - targetY) <= 4) {
          target = u
          break
        }
      }
    }
    return isValidIronGolemItem0x6FB782A0(world, target)
  }
  if (f === 24) {
    const corpse = resolveCorpseForCltSt113c(world, caster, targetX, targetY)
    return isValidReviveCorpse0x6FB784A0(corpse)
  }
  if (f === 20 || f === 21 || f === 26 || f === 28) {
    // Snapshot written by CltSt[20] / CltSt[21] into the used skill (D2Common.#10243 / #10554 / #10748 ->
    // Param1 / Param2 / Param3) so the Do function still has the corpse data if the corpse unit is gone.
    const snapshot = (corpse: ClientUnit, withClassId: boolean): void => {
      const param1 = Math.floor(corpse.x)
      const param2 = Math.floor(corpse.y)
      caster.usedSkillParams = withClassId
        ? { skillId, param1, param2, param3: corpse.classId }
        : { skillId, param1, param2 }
      const cs = caster.castState
      if (!cs || cs.skillId !== skillId) return
      cs.skillParam1 = param1
      cs.skillParam2 = param2
      if (withClassId) cs.skillParam3 = corpse.classId
    }
    // 0x6FB78330 (CltSt[21] #74/#83/#351): only the local player (`caster == gpPlayer`, 0x6FB78387) has its
    // target validated by D2Common.#11157; every other caster passes with any non-NULL target unit.
    if (f === 21 && !isSelf) {
      const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
      if (!target) return false
      snapshot(target, true)
      return true
    }
    const target = resolveCorpseForCltSt113c(world, caster, targetX, targetY)
    // D2Common.#11157 (0x6FD9FFD0) / #10678 (0x6FDA0090) / #10096 (0x6FDA00E0) / #10444(unit, 0) (0x6FDA0150):
    // unit type monster, mode exactly 12 (DEAD), no States.txt `udead` state ([sgptDataTables+0x150] mask),
    // MonStats2 flag 7 (`corpseSel`).
    if (!target || target.unitType !== 'monster') return false
    if (target.mode !== 12) return false
    if (hasUdeadState113c(target)) {
      return false
    }
    if (
      !Number.isInteger(target.classId) ||
      target.classId < 0 ||
      target.classId >= MONSTATS_113C_ROWS.length ||
      !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.CORPSESEL)
    ) {
      return false
    }
    if (f === 20) {
      // 0x6FDA01A4..0x6FDA01C5: MonStats `Velocity` (+0x32) must be non-zero; 0x6FB7846C..0x6FB78483 then
      // stores the corpse (x, y) in Param1 / Param2.
      if ((MONSTATS_113C_ROWS[target.classId]?.velocity ?? 0) === 0) {
        return false
      }
      snapshot(target, false)
      return true
    }
    if (f === 21) {
      // 0x6FB78399..: corpse (x, y, classId) -> Param1 / Param2 / Param3.
      snapshot(target, true)
      return true
    }
    if (f === 26) {
      // 0x6FB76400 -> D2Common.#10096 (#131 Find Potion / #150 Grim Ward): additionally MonStats2 flag 12 (`soft`).
      return hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.SOFT)
    }
    // 0x6FB76350 -> D2Common.#10678 (#142 Find Item).
    return true
  }
  return true
}
