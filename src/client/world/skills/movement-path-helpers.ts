/**
 * Leap, Charge, and Whirlwind velocity, collision, ray-cast, and path-finding helpers.
 */
import { resolveUnitMonSoundRow113c } from '../../../common/audio/mon-sounds-113c.ts'
import { computeDiminishingReturns } from '../../../common/data/calc-ast.ts'
import {
  buildAdjacentRoomLists,
  D2Common_10142,
  D2Common_10153,
  D2COMMON_10212_PATH_SetMoveFlags,
  getMonsterModeBaseAnimSpeed256,
  getMonsterModeBaseFrameCount113c,
  PATH_SetType,
  toSubTileInt,
} from '../../../common/path/index.ts'
import {
  D2COMMON_10170_PathSetTargetPos,
  PATH_AddCollisionFootprintForUnit,
  PATH_AllocDynamicPath,
  PATH_RemoveCollisionFootprintForUnit,
  PATH_SetMoveTestCollisionMask,
  PATH_SetPrecisionX,
  PATH_SetPrecisionY,
  PATH_UpdateClientCoords,
} from '../../../common/path/path.ts'
import {
  type PathCollisionGrid,
  type PathRoom,
  type PathUnit,
  UNIT_MONSTER,
  UNIT_PLAYER,
} from '../../../common/path/types.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import {
  computeFrwDiminishing113c,
  computeOneShotDurationMs,
  STAT_FASTERMOVEVELOCITY,
} from '../../../common/units/char-anim-speed.ts'
import { CANONICAL_CHARSTATS, CHARACTER_CLASS_CODES } from '../../../common/units/classes.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { collisionGetFreeCoordinates, isBlockedWithUnitSize } from '../../../common/world/act-spawn-location.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { unitTypeToId } from '../../../netproto/index.ts'
import { resolve0x2CPlaySound113c } from '../../audio/d2gs-play-sound-113c.ts'
import {
  resolveFootstepSoundId113c,
  resolvePlayerFootstepSoundId113c,
  resolveSndUnitIdentity113c,
} from '../../audio/footstep-113c.ts'
import type { ClientUnit, UnitCastState } from '../client-unit.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import { isUnitInMeleeRange0x6FD826C0 } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { queryUnitTileFootstepMaterial113c } from './world-sound-emitter.ts'

/**
 * 1.13c `D2Client.dll` `D2LeapGravityTable113c` at `0x6FB85F54` (used by `SKILLS_CltDo46_Leap` `0x6FB765B0`
 * and `SKILLS_CltDo47_LeapAttack` `0x6FB76AA0`):
 * - Velocity for player is CharStatsTxt.nRunSpeed << 8 (9 << 8 = 2304) per 0x6FB75F20 / 0x6FB765B0,
 *   which translates to 9 / 16 = 0.5625 sub-tiles/tick in 16.16 fixed-point (velMag = 9).
 * - Gravity is piecewise linear from .rdata 0x6FB85F54:
 *   - dist < 27: rawGravity = -270 * dist + 8462
 *   - dist >= 27: rawGravity = -72 * dist + 1224
 *   - gravity = max(500, rawGravity), accelZ = -gravity
 * - Trajectory calculation per UNIT_SetTrajectoryTargetZ (0x6FB77C80) & UNIT_StepTrajectoryZ (0x6FB77FB0):
 *   - rawTicks = (intDist * 16) / 9
 *   - flightTicks = rawTicks > 1 ? rawTicks - 1 : 1
 *   - initialVelZ = Math.trunc(-Math.trunc((flightTicks * flightTicks * accelZ) / 2) / flightTicks)
 *   - peakZ = Math.max(1, Math.round((flightTicks * flightTicks * gravity) / 16384))
 */
export const LEAP_SETUP_TABLE_113C: readonly { readonly velMag: number; readonly peakZ: number }[] =
  Object.freeze([
    { velMag: 9, peakZ: 34 },
    { velMag: 9, peakZ: 127 },
    { velMag: 9, peakZ: 216 },
    { velMag: 9, peakZ: 70 },
  ])

export interface LeapTrajectoryParams113c {
  readonly sizeIdx: number
  readonly velMag: number
  readonly peakZ: number
  readonly stepSpeed: number
  readonly totalTicks: number
  readonly initialVelZ: number
  readonly accelZ: number
}

/**
 * Computes 1.13c Leap / Leap Attack trajectory parameters from integer jump distance in sub-tiles
 * and velocity magnitude (`MonStats.Run` for monsters, `CharStats.RunVelocity = 9` for players)
 * (`D2Client.dll` `0x6FB75F20` + `0x6FB765B0` + `UNIT_SetTrajectoryTargetZ` `0x6FB77C80`).
 */
export function computeLeapTrajectoryParams113c(
  distSubtiles: number,
  velMagInput = 9,
): LeapTrajectoryParams113c {
  const safeDist = Number.isFinite(distSubtiles) && distSubtiles > 0 ? distSubtiles : 1
  const intDist = Math.max(1, Math.trunc(safeDist))
  const velMag =
    Number.isFinite(velMagInput) && Math.trunc(velMagInput) > 0 ? Math.trunc(velMagInput) : 1
  const stepSpeed = velMag / 16 // velMag / 16 sub-tiles/tick (0.5625 for player Run=9, 0.625 for Run=10)
  // 1.13c SKILLS_InitLeapTrajectory 0x6FB76608..0x6FB7661D + UNIT_SetTrajectoryTargetZ 0x6FB77CA7:
  // rawTicks = (intDist << 16) / (velMag << 12); flightTicks = max(1, rawTicks > 1 ? rawTicks - 1 : rawTicks)
  const rawTicks = Math.trunc((intDist << 16) / (velMag << 12))
  const flightTicks = Math.max(1, rawTicks > 1 ? rawTicks - 1 : rawTicks)

  // 1.13c D2Client.dll 0x6FB76625..0x6FB7665E (.rdata 0x6FB85F54):
  const rawGravity = intDist < 27 ? -270 * intDist + 8462 : -72 * intDist + 1224
  const gravity = Math.max(500, rawGravity)
  const accelZ = -gravity

  // 1.13c UNIT_SetTrajectoryTargetZ (0x6FB77C80):
  const initialVelZ = Math.trunc(-Math.trunc((flightTicks * flightTicks * accelZ) / 2) / flightTicks)
  // Continuous midpoint estimate retained on the struct; runtime stepping uses pure 21.11 fixed-point z >> 11.
  const peakZ = Math.max(1, Math.round((flightTicks * flightTicks * gravity) / 16384))
  const sizeIdx = Math.min(3, Math.max(0, (intDist - 1) >> 3))

  return {
    sizeIdx,
    velMag,
    peakZ,
    stepSpeed,
    totalTicks: flightTicks,
    initialVelZ,
    accelZ,
  }
}

/**
 * 1.13c Paladin Charge (#107) velocity computation (D2Client.dll 0x6FADC073..0x6FADC103 / D2Game.dll 0x6FCB9762..0x6FCB97FA):
 * - baseVel: CharStatsTxt.nRunSpeed << 8 (9 << 8 = 2304) for player; (animSpeed || 9) << 8 for monster
 * - velPct: Math.max(50, stat67VelocityPercent)
 * - totalPct: 150 + velPct (Skills.txt Param1 = 150)
 * - dwVelocity: Math.trunc((baseVel * totalPct) / 100)
 * - stepSpeed: dwVelocity / 4096 sub-tiles/tick (1.125 sub-tiles/tick at base velocity)
 */
export function computeChargeVelocity113c(
  stat67VelocityPercent = 0,
  baseRunSpeed = 9,
): { dwVelocity: number; stepSpeed: number } {
  const velPct = Math.max(50, stat67VelocityPercent)
  const totalPct = 150 + velPct
  const baseVel = baseRunSpeed << 8
  const dwVelocity = Math.trunc((baseVel * totalPct) / 100)
  const stepSpeed = dwVelocity / 4096
  return { dwVelocity, stepSpeed }
}

/**
 * Resolves live 1.13c Whirlwind (#151) movement velocity (`D2Common.#10819` `0x6FD83331..0x6FD833CF`
 * via `D2Game.dll` `SrvSt38` `0x6FC48290` → `0x6FC648E0` and `D2Client.dll` `StateSet`/`StateRem`):
 * - Entering `PLRMODE_SEQUENCE` (mode 18) strips `STATLIST_MODE` (flag `0x04`), so there is NO
 *   `+50%` Run bonus; `UNITS_IsMovingMode` (`0x6FD80C70`) still returns `1` for Whirlwind
 *   (`(dwFlags & 0x01) !== 0 && (dwFlags & 0x1000) === 0`).
 * - Players use `CharStats.WalkVelocity = 6` (`6 << 8 = 1536`) scaled by
 *   `max(25, stat67 + effItemFrw)` where `stat67` includes base 100, `Increased Speed #148`,
 *   active `S2C 0xA8` velocity buffs/slows, and armor speed penalty, and `effItemFrw` applies
 *   `trunc(150 * frw / (150 + frw))` across equipped items, sockets, set bonuses, and active charms.
 * - Monsters (e.g. Talic `#540`) use `MonStats.Velocity << 8` scaled by `max(25, npcStat67 + effItemFrw)`
 *   where `npcStat67` starts at base `75` (`0x6FAFD1FF`).
 * - Fixed-point velocity: `dwVelocity = trunc(((baseWalk << 8) * velocityPercent) / 100)`,
 *   `stepSpeed = dwVelocity / 4096` sub-tiles per 25Hz tick.
 */
export function resolveWhirlwindStepSpeed113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
): { dwVelocity: number; stepSpeed: number; velocityPercent: number } {
  if (unit.unitType === 'player') {
    const speedInfo = world.resolvePlayerAnimSpeed('wl', unit.id, 151)
    const velocityPercent = Math.max(25, Math.trunc(speedInfo.velocityPercent ?? 100))
    const baseWalk = 6
    const dwVelocity = Math.trunc(((baseWalk << 8) * velocityPercent) / 100)
    const stepSpeed = Math.max(0.0625, dwVelocity / 4096)
    return { dwVelocity, stepSpeed, velocityPercent }
  }
  const monRow = MONSTATS_113C_ROWS[unit.classId]
  const baseWalk = Math.max(1, monRow?.velocity || 6)
  const npcUnit = world.npcMotion?.getUnit?.(unit.id)
  let stat67: number
  if (unit.velocityPercent !== undefined && Math.trunc(unit.velocityPercent) !== 0) {
    stat67 = Math.trunc(unit.velocityPercent)
  } else if (npcUnit) {
    stat67 = Math.trunc(npcUnit.stat67)
  } else {
    const hasBase = unit.stats.has(67)
    stat67 = hasBase ? Math.trunc(unit.stats.get(67)) : 75 + Math.trunc(unit.stats.get(67))
  }
  const itemFrw = (npcUnit?.stat96 ?? 0) || unit.stats.get(STAT_FASTERMOVEVELOCITY)
  const velocityPercent = Math.max(25, stat67 + computeFrwDiminishing113c(itemFrw))
  const dwVelocity = Math.trunc(((baseWalk << 8) * velocityPercent) / 100)
  const stepSpeed = Math.max(0.0625, dwVelocity / 4096)
  return { dwVelocity, stepSpeed, velocityPercent }
}

/**
 * Resolves signed `STAT_VELOCITYPERCENT` (stat 67) for Charge (`#107`/`#352`), matching
 * `D2Game.dll` `0x6FCB97B8` & `D2Client.dll` `0x6FADC0C2` (`STATLIST_GetUnitStatSigned(pUnit, 67, 0)`):
 * excludes item FRW (`stat 96`) and the `+50%` Run bonus, with base `100` for players and `75` for monsters.
 */
export function resolveChargeStat67_113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
): number {
  if (unit.unitType === 'player') {
    return world.resolvePlayerVelocityStat67(unit.id)
  }
  if (unit.velocityPercent !== undefined && Math.trunc(unit.velocityPercent) !== 0) {
    return Math.trunc(unit.velocityPercent)
  }
  const npcUnit = world.npcMotion?.getUnit?.(unit.id)
  if (npcUnit) {
    return Math.trunc(npcUnit.stat67)
  }
  return unit.stats.has(67) ? Math.trunc(unit.stats.get(67)) : 75 + Math.trunc(unit.stats.get(67))
}

export const LEAP_PLAYER_FOOTPRINT_113C = 0x80

export const LEAP_MONSTER_FOOTPRINT_113C = 0x100

export const LEAP_PLAYER_COLMASK_113C = 0x1c09

export const LEAP_MONSTER_COLMASK_113C = 0x3c01

export const LEAP_CORPSE_FOOTPRINT_113C = 0x8000

const WW_LOOP_SOUND_ID_113C = 0x9e3

 // 2531 (barbarian_whirlwind)
export const LEAP_LAND_SOUND_ID_113C = 0x9d5

 // 2517 (barbarian_leap_land)
export const SPEECH_CODE_IMPOSSIBLE_113C = 0x13

 // 19 ("I can't do that")

let monStatsIdToHcIdxCache: Map<string, number> | undefined

/** `D2Client.dll 0x6FB76B02..0x6FB76B3D`: resolves `MonStats.wBaseId` (`+0x02`) hcIdx (`-1` if invalid). */
export function resolveMonsterBaseId0x6FB76B02(classId: number): number {
  if (!Number.isInteger(classId) || classId < 0 || classId >= MONSTATS_113C_ROWS.length) {
    return -1
  }
  const row = MONSTATS_113C_ROWS[classId]
  if (!row) return -1
  if (!row.baseId || row.baseId === row.id) return row.hcIdx
  if (!monStatsIdToHcIdxCache) {
    monStatsIdToHcIdxCache = new Map<string, number>()
    for (const r of MONSTATS_113C_ROWS) {
      if (r && r.id) monStatsIdToHcIdxCache.set(r.id, r.hcIdx)
    }
  }
  return monStatsIdToHcIdxCache.get(row.baseId) ?? -1
}

export function resolveUnitPathUnit113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  createPlayerPath = true,
): PathUnit | null {
  if (unit.unitType === 'monster') {
    return world.npcMotion?.getUnit(unit.id) ?? null
  }
  if (unit.unitType === 'player') {
    if (!createPlayerPath) {
      return world._playerPathUnits.get(unit.id) ?? null
    }
    return world.resolvePathUnitForNpcMotion?.(0, unit.id) ?? null
  }
  return null
}

/** Syncs `unit.x`/`unit.y` to `npcMotion`, existing player `pDynamicPath`, and `_self` (if local). */
export function syncUnitPosToPath113c(world: ClientWorldInternal, unit: ClientUnit): void {
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  if (isSelf) {
    world._self.x = unit.x
    world._self.y = unit.y
  }
  if (unit.unitType === 'monster') {
    world.npcMotion?.syncSkillDisplacement(unit.id, unit.x, unit.y, unit.direction)
  } else if (unit.unitType === 'player') {
    const pathUnit = resolveUnitPathUnit113c(world, unit, false)
    const pPath = pathUnit?.pDynamicPath
    if (pathUnit && pPath) {
      const oldSx = pPath.dwPrecisionX >>> 16
      const oldSy = pPath.dwPrecisionY >>> 16
      const px = (Math.round(unit.x * 65536) + 0x8000) >>> 0
      const py = (Math.round(unit.y * 65536) + 0x8000) >>> 0
      const newSx = px >>> 16
      const newSy = py >>> 16
      const movedSubTile = newSx !== oldSx || newSy !== oldSy
      const hadFootprint =
        movedSubTile && pPath.pRoom !== null ? PATH_RemoveCollisionFootprintForUnit(pathUnit, true) : false
      const room = world.npcMotion?.findOrCreateRoomAt(newSx, newSy, pPath.pRoom) ?? null
      if (room) pPath.pRoom = room
      PATH_SetPrecisionX(pPath, px)
      PATH_SetPrecisionY(pPath, py)
      PATH_UpdateClientCoords(pPath)
      if (hadFootprint && pPath.pRoom !== null) {
        PATH_AddCollisionFootprintForUnit(pathUnit)
      }
    }
  }
}

/** `D2Common.#10589` (`0x6FD80F80`): unit collision size X (`1..3`). */
export function resolveUnitCollisionSize0x6FD80F80(unit: ClientUnit): number {
  if (unit.unitType === 'monster') return getMonsterSizeXByHcIdx(unit.classId)
  if (unit.unitType === 'player') return 2
  if (unit.unitType === 'object') return unit.objectMeta?.sizeX ?? 1
  return 1
}

/** `D2Common.#10123` (`0x6FD845D0`): reads `pPath->dwCollisionPattern` (`+0x48`), defaulting from unit size. */
export function resolveUnitCollisionPattern0x6FD845D0(world: ClientWorldInternal, unit: ClientUnit): number {
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  if (pathUnit?.pDynamicPath) {
    return pathUnit.pDynamicPath.dwCollisionPattern | 0
  }
  if (unit.collisionPattern !== undefined) {
    return unit.collisionPattern | 0
  }
  const size = resolveUnitCollisionSize0x6FD80F80(unit)
  return size >= 3 ? 2 : 1
}

/** `D2Client.dll 0x6FB75F82..0x6FB75FAA`: `MonStats.Run` (`+0x34`) for monsters or `CharStats.RunVelocity` (`+0x41`) for players. */
export function resolveLeapRunVelocity0x6FB75F82(unit: ClientUnit): number | null {
  if (unit.unitType === 'monster') {
    const monRow =
      Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < MONSTATS_113C_ROWS.length
        ? MONSTATS_113C_ROWS[unit.classId]
        : undefined
    if (!monRow) return null
    return monRow.run | 0
  }
  const code = CHARACTER_CLASS_CODES[unit.classId]
  const stats = code !== undefined ? CANONICAL_CHARSTATS[code] : undefined
  return (stats?.runVelocity ?? 9) | 0
}

export function alignUnitFrameRemain0x100(world: ClientWorldInternal, unit: ClientUnit): void {
  const npcUnit = unit.unitType === 'monster' ? world.npcMotion?.getUnit(unit.id) : undefined
  const cs = unit.castState
  if (npcUnit) {
    const nextRemain = ((npcUnit.wFrameCount & ~0xff) + 0x100) | 0
    npcUnit.wFrameCount = nextRemain
    if (cs) cs.dwFrameRemain = nextRemain
  } else if (cs) {
    cs.dwFrameRemain = (((cs.dwFrameRemain ?? 0) & ~0xff) + 0x100) | 0
  }
}

export function emitWhirlwindStopSound0x6FB7655D(world: ClientWorldInternal, unit: ClientUnit): void {
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  world.pushSoundRequest({
    kind: 'unit-sound-stop',
    soundId: WW_LOOP_SOUND_ID_113C,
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

/** `D2Client.dll 0x6FAD3200`: emits player voice line (e.g. `0x13` = `impossible1`) with active-speech & 75-tick dedup. */
export function emitPlayerSpeech0x6FAD3200(
  world: ClientWorldInternal,
  unit: ClientUnit,
  code: number,
): void {
  if (unit.unitType !== 'player') return
  const isLocal = world.selfId !== 0 && unit.id === world.selfId
  if (isLocal && (unit.mode === 0x11 || world.isSelfDead)) return
  if (code >= 19 && code <= 24) {
    if (world.isSpeechPlaying?.()) return
    if (
      world._last0x2CVoiceCode === code &&
      world.frameCount - (world._last0x2CVoiceTick ?? -100) < 75
    ) {
      return
    }
    world._last0x2CVoiceCode = code
    world._last0x2CVoiceTick = world.frameCount
  }
  const resolved = resolve0x2CPlaySound113c(
    code,
    {
      unitType: 'player',
      id: unit.id,
      classId: unit.classId,
      x: unit.x,
      y: unit.y,
      mode: unit.mode,
      isLocalPlayer: isLocal,
    },
    {
      localPlayerId: world.selfId,
      localPlayerX: world._self.x,
      localPlayerY: world._self.y,
    },
  )
  if (resolved !== null) {
    world.pushSoundRequest(resolved)
  }
}

/** `D2Client.dll 0x6FAD2FB0(pUnit, bRun)`: terrain-adjusted footstep sound ID (`0` when none). */
export function resolveUnitFootstepSound0x6FAD2FB0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  running: boolean,
): number {
  const sndId = resolveSndUnitIdentity113c(unit)
  const tileMat = queryUnitTileFootstepMaterial113c(world, unit)
  if (sndId.unitType === 'player') {
    return resolvePlayerFootstepSoundId113c(sndId.classId, running ? 3 : 2, world.areaId, tileMat)
  }
  if (sndId.unitType === 'monster') {
    const row = resolveUnitMonSoundRow113c({ classId: sndId.classId })
    if (!row || row.footstep <= 0) return 0
    return resolveFootstepSoundId113c(row.footstep, world.areaId, running, tileMat)
  }
  return 0
}

/** `D2Common.#10851` (`0x6FD9CE90`): pattern-based collision test against `mask`. */
function isBlockedWithPattern0x6FD9CE90(
  world: ClientWorldInternal,
  x: number,
  y: number,
  pattern: number,
  mask: number,
  fromX?: number,
  fromY?: number,
): boolean {
  const size =
    pattern === 0 ? 1 : pattern === 2 || pattern === 4 ? 3 : pattern === 1 || pattern === 3 || pattern === 5 ? 2 : -1
  if (size < 0) return true
  return isBlockedWithUnitSize(
    (cx, cy) => world.isSubTileBlockedByMask113c(cx, cy, mask, fromX, fromY),
    x,
    y,
    size,
  )
}

/**
 * `D2Client.dll 0x6FB7743B..0x6FB774FB` / `D2Game.dll 0x6FC4838D..0x6FC4841D`:
 * Runs `D2Common.#10334` (`D2Common_10142`, `PATHTYPE_STRAIGHT = 7`) with move-test mask `0x0C01`
 * (`COLLIDE_WALL | COLLIDE_OBJECT | COLLIDE_DOOR`) and `bAllowInTown = 0`, returning the computed
 * path waypoints and truncated final point `(PathPoints[n - 1].X, PathPoints[n - 1].Y)`, or `null`
 * if `#10334` returns `0` (flush against a wall, out of bounds / outside near rooms, delta > 100,
 * or monster targeting a town room).
 */
export function computeWhirlwindPath0x6FB77370(
  world: ClientWorldInternal,
  caster: ClientUnit,
  rawTargetX: number,
  rawTargetY: number,
): {
  readonly destX: number
  readonly destY: number
  readonly waypoints: readonly { readonly x: number; readonly y: number }[]
} | null {
  const ux = toSubTileInt(caster.x)
  const uy = toSubTileInt(caster.y)
  const tx = toSubTileInt(rawTargetX)
  const ty = toSubTileInt(rawTargetY)
  if (ux === tx && uy === ty) return null
  if (Math.abs(tx - ux) > 100 || Math.abs(ty - uy) > 100) return null

  const footprintOverlay = new Map<number, number>()
  const sharedGrid: PathCollisionGrid = {
    get(x: number, y: number): number {
      const key = ((x & 0xffff) << 16) | (y & 0xffff)
      const ov = footprintOverlay.get(key)
      if (ov !== undefined) return ov
      return world.getSubTileCollisionWord113c(x, y)
    },
    set(x: number, y: number, value: number): void {
      const key = ((x & 0xffff) << 16) | (y & 0xffff)
      footprintOverlay.set(key, value & 0xffff)
    },
  }

  let startRoom: PathRoom | null = null
  const revealed = world.getRevealedRoomRects() as readonly {
    readonly areaId: number
    readonly subX: number
    readonly subY: number
    readonly subW: number
    readonly subH: number
  }[]
  if (revealed.length > 0) {
    const rooms: (PathRoom & { adjacentRooms: readonly PathRoom[] })[] = []
    for (let i = 0; i < revealed.length; i += 1) {
      const r = revealed[i]!
      rooms.push({
        subX: r.subX,
        subY: r.subY,
        subW: r.subW,
        subH: r.subH,
        isTown: isTownLevel(r.areaId),
        adjacentRooms: [],
        grid: sharedGrid,
      })
    }
    const adjMap = buildAdjacentRoomLists(rooms)
    for (let i = 0; i < rooms.length; i += 1) {
      const r = rooms[i]!
      r.adjacentRooms = adjMap.get(r) ?? [r]
      if (!startRoom && ux >= r.subX && uy >= r.subY && ux < r.subX + r.subW && uy < r.subY + r.subH) {
        startRoom = r
      }
    }
    if (!startRoom) return null
  } else {
    const minX = Math.min(ux, tx) - 48
    const minY = Math.min(uy, ty) - 48
    const maxX = Math.max(ux, tx) + 48
    const maxY = Math.max(uy, ty) + 48
    const singleRoom: PathRoom & { adjacentRooms: readonly PathRoom[] } = {
      subX: minX,
      subY: minY,
      subW: maxX - minX + 1,
      subH: maxY - minY + 1,
      isTown: isTownLevel(world.areaId),
      adjacentRooms: [],
      grid: sharedGrid,
    }
    singleRoom.adjacentRooms = [singleRoom]
    startRoom = singleRoom
  }

  const isPlayer = caster.unitType === 'player'
  const safeClassId =
    !isPlayer && (caster.classId < 0 || caster.classId >= MONSTATS_113C_ROWS.length)
      ? 0
      : caster.classId
  const pathUnit: PathUnit = {
    dwUnitType: isPlayer ? UNIT_PLAYER : UNIT_MONSTER,
    dwClassId: safeClassId,
    dwUnitId: caster.id >>> 0,
    dwAnimMode: caster.mode | 0,
    dwFlags: 1,
    dwFlagEx: 0,
    pDynamicPath: null,
    pStaticPath: null,
    objectTxt: null,
  }
  const pPath = PATH_AllocDynamicPath(startRoom, ux, uy, pathUnit, 1)
  // Align unit size & collision pattern with the live client unit.
  const unitSize = resolveUnitCollisionSize0x6FD80F80(caster)
  const colPattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
  pPath.dwUnitSize = unitSize
  pPath.dwCollisionPattern = colPattern
  // 0x6FB7743B: move-test mask = 0x0C01 (COLLIDE_WALL | COLLIDE_OBJECT | COLLIDE_DOOR), pathType = 7.
  PATH_SetMoveTestCollisionMask(pPath, 0x0c01)
  PATH_SetType(pPath, 7)
  D2COMMON_10170_PathSetTargetPos(pPath, tx, ty)

  const nPoints = D2Common_10142(pPath, pathUnit, 0)
  if (nPoints <= 0) return null

  const waypoints: { readonly x: number; readonly y: number }[] = []
  for (let i = 0; i < nPoints; i += 1) {
    const pt = pPath.PathPoints[i]!
    const prev = waypoints.length > 0 ? waypoints[waypoints.length - 1]! : { x: ux, y: uy }
    if (pt.X !== prev.x || pt.Y !== prev.y) {
      waypoints.push({ x: pt.X, y: pt.Y })
    }
  }
  if (waypoints.length === 0) return null
  const last = waypoints[waypoints.length - 1]!
  return { destX: last.x, destY: last.y, waypoints }
}

/**
 * `D2Common.dll sub_6FD5D580` (`halveUntilSubtileStep` + `COLLISION_TryTeleportUnitCollisionMask`):
 * Advances `(curX, curY)` toward `(targetX, targetY)` by at most `stepBudget`, subdividing into
 * `<= 0.5` sub-tile sub-steps so fast movement (`Charge` >= 1.125/tick, high-FRW `Whirlwind`) can
 * never tunnel through thin walls or cut across solid diagonal corners.
 * Checks the unit's full 1.13c collision `pattern` (`+` cross for `sizeX = 2`) against `moveMask`
 * whenever crossing into a new sub-tile.
 */
export function stepAlongSubTileSegment113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  curX: number,
  curY: number,
  targetX: number,
  targetY: number,
  stepBudget: number,
  moveMask: number,
  patternOverride?: number,
): {
  readonly x: number
  readonly y: number
  readonly blocked: boolean
  readonly reached: boolean
  readonly consumed: number
} {
  const dx = targetX - curX
  const dy = targetY - curY
  const dist = Math.hypot(dx, dy)
  if (dist <= 1e-6 || stepBudget <= 0) {
    return { x: curX, y: curY, blocked: false, reached: dist <= 0.05, consumed: 0 }
  }
  const move = Math.min(dist, stepBudget)
  const mx = (dx / dist) * move
  const my = (dy / dist) * move
  const maxAxis = Math.max(Math.abs(mx), Math.abs(my))
  const subSteps = Math.max(1, Math.ceil(maxAxis * 2))
  const pattern = patternOverride ?? resolveUnitCollisionPattern0x6FD845D0(world, caster)

  const toSubTile = (v: number): number => Math.floor(v + 0.5)
  let x = curX
  let y = curY
  let prevIx = toSubTile(x)
  let prevIy = toSubTile(y)
  // 1.13c COLLISION_TryTeleportUnitCollisionMask (#10551 / 0x6FD9C540): temporarily lift the unit's own
  // presence footprint (0x1000 | 0x80/0x100) while probing candidate cells so a moving unit cannot self-block
  // on its own center COLLIDE_NO_PATH (0x1000) bit during Charge (0x1C09 / 0x3C01).
  const pathUnit = resolveUnitPathUnit113c(world, caster, false)
  const liftedOwnFootprint =
    pathUnit?.pDynamicPath && pathUnit.pDynamicPath.pRoom !== null
      ? PATH_RemoveCollisionFootprintForUnit(pathUnit, true)
      : false
  try {
    for (let i = 1; i <= subSteps; i += 1) {
      const candX = curX + (mx * i) / subSteps
      const candY = curY + (my * i) / subSteps
      const candIx = toSubTile(candX)
      const candIy = toSubTile(candY)
      if (candIx !== prevIx || candIy !== prevIy) {
        if (isBlockedWithPattern0x6FD9CE90(world, candIx, candIy, pattern, moveMask, prevIx, prevIy)) {
          return { x, y, blocked: true, reached: false, consumed: Math.hypot(x - curX, y - curY) }
        }
        // Prevent diagonal corner squeezing even for size-1 units (`pattern === 0`).
        if (
          pattern === 0 &&
          candIx !== prevIx &&
          candIy !== prevIy &&
          (world.isSubTileBlockedByMask113c(candIx, prevIy, moveMask, prevIx, prevIy) ||
            world.isSubTileBlockedByMask113c(prevIx, candIy, moveMask, prevIx, prevIy))
        ) {
          return { x, y, blocked: true, reached: false, consumed: Math.hypot(x - curX, y - curY) }
        }
        prevIx = candIx
        prevIy = candIy
      }
      x = candX
      y = candY
    }
  } finally {
    if (liftedOwnFootprint && pathUnit?.pDynamicPath && pathUnit.pDynamicPath.pRoom !== null) {
      PATH_AddCollisionFootprintForUnit(pathUnit)
    }
  }
  const reached = dist <= stepBudget + 1e-6
  return {
    x: reached ? targetX : x,
    y: reached ? targetY : y,
    blocked: false,
    reached,
    consumed: move,
  }
}

/** `D2Common.#10864` (`0x6FD9E750` -> `0x6FD9AD20`): returns `true` when Bresenham ray `[start, end]` is clear of `mask`. */
function isRayClear0x6FD9E750(
  world: ClientWorldInternal,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  mask: number,
): boolean {
  let x = Math.floor(x0)
  let y = Math.floor(y0)
  const ex = Math.floor(x1)
  const ey = Math.floor(y1)
  const dx = Math.abs(ex - x)
  const dy = Math.abs(ey - y)
  const sx = ex < x ? -1 : 1
  const sy = ey < y ? -1 : 1
  const xMajor = dx >= dy
  const major = xMajor ? dx : dy
  const minor = xMajor ? dy : dx
  let acc = 0
  for (let step = 0; step <= major; step += 1) {
    if ((mask & 0x0804) !== 0 && world.isSubTileMissileBlocked(x, y, 3)) return false
    if (world.isSubTileBlockedByMask113c(x, y, mask, x0, y0)) return false
    acc += minor
    if (xMajor) {
      x += sx
      if (acc >= major) {
        acc -= major
        y += sy
      }
    } else {
      y += sy
      if (acc >= major) {
        acc -= major
        x += sx
      }
    }
  }
  return true
}

/** `D2Client.dll 0x6FB75FE0`: verifies `(x, y)` is in a reachable near room and (unless `InTown`) not a town room. */
export function checkSkillTargetRoom0x6FB75FE0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  x: number,
  y: number,
): boolean {
  let targetArea: number
  if (world._revealedRooms.size > 0) {
    const rooms = world.resolveNearRoom0x6FAB1400(caster.x, caster.y, x, y) as {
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

/**
 * `D2Client.dll 0x6FB766A0`: clamps player Leap (`#132`) target to `aurarangecalc` (`dm12(Param1, Param2, slvl)`),
 * then tries `(x, y)` and two perpendicular `[-2, 2]` offsets with `#10509` (radius 50, mask `0x1c09`),
 * `#10851` (mask `0x1c09`), `#10864` ray (mask `0x804`), and `#10080 <= maxRange`. Emits speech `0x13` for
 * players when all 3 attempts fail.
 */
export function findLeapLandingPos0x6FB766A0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  skillLevel: number,
  inX: number,
  inY: number,
): { readonly x: number; readonly y: number } | null {
  const row = getSkillClientRow113c(skillId)
  if (!row) return null
  const ux = Math.floor(caster.x)
  const uy = Math.floor(caster.y)
  const maxRange = computeDiminishingReturns(row.params[0] ?? 4, row.params[1] ?? 30, skillLevel)
  let x = Math.floor(inX)
  let y = Math.floor(inY)
  const dist = Math.max(1, d2OctagonalDistance0x6FDCF5E0(ux, uy, x, y))
  if (dist > maxRange) {
    x = ux + Math.trunc(((x - ux) * maxRange) / dist)
    y = uy + Math.trunc(((y - uy) * maxRange) / dist)
  }
  const clamp2 = (v: number): number => (v <= -2 ? -2 : v >= 2 ? 2 : v)
  const stepX = clamp2(y - uy)
  const stepY = clamp2(ux - x)
  const unitSize = resolveUnitCollisionSize0x6FD80F80(caster)
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
  const isCellBlocked = (cx: number, cy: number): boolean =>
    world.isSubTileBlockedByMask113c(cx, cy, LEAP_PLAYER_COLMASK_113C, ux, uy)

  const candidates: readonly (readonly [number, number])[] = [
    [x, y],
    [x + stepX, y + stepY],
    [x - stepX, y - stepY],
  ]
  for (const [candX, candY] of candidates) {
    if (world._revealedRooms.size > 0) {
      const rooms = world.resolveNearRoom0x6FAB1400(ux, uy, candX, candY) as {
        readonly fromArea: number
        readonly targetArea: number
      }
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) continue
    }
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      candX,
      candY,
      50,
      1,
    )
    if (!free) continue
    if (isBlockedWithPattern0x6FD9CE90(world, free.x, free.y, pattern, LEAP_PLAYER_COLMASK_113C, ux, uy)) {
      continue
    }
    if (!isRayClear0x6FD9E750(world, ux, uy, free.x, free.y, 0x0804)) continue
    if (d2OctagonalDistance0x6FDCF5E0(ux, uy, free.x, free.y) <= maxRange) {
      return free
    }
  }
  if (caster.unitType === 'player') {
    emitPlayerSpeech0x6FAD3200(world, caster, SPEECH_CODE_IMPOSSIBLE_113C)
  }
  return null
}

/**
 * `D2Common.#10566` (`0x6FDA1870`, `SKILLS_FindMeleeTargetPosition`):
 * - Fails if explicit `target` is already in melee range (`#11138`) or `#10080` distance is `0`.
 * - Overshoots 2 sub-tiles past target: `out = tgt + trunc(((tgt - unit) << 1) / dist)`.
 * - If `#10851(out, pattern, 0x1c09)` is blocked, searches via `#10509` (radius 50, `unitSize`, mask `0x1c09`) around `tgt`.
 * - Verifies `#10864` ray clear of `0x804` and destination room reachable & non-town (`0x6FD9F120`).
 */
export function findMeleeTargetPosition0x6FDA1870(
  world: ClientWorldInternal,
  unit: ClientUnit,
  target: ClientUnit | undefined,
  targetX?: number,
  targetY?: number,
): { readonly x: number; readonly y: number } | null {
  if (target && isUnitInMeleeRange0x6FD826C0(world, unit, target, 0)) {
    return null
  }
  const ux = Math.floor(unit.x)
  const uy = Math.floor(unit.y)
  const tx = target ? Math.floor(target.x) : Math.floor(targetX ?? unit.targetX ?? 0)
  const ty = target ? Math.floor(target.y) : Math.floor(targetY ?? unit.targetY ?? 0)
  const dist = d2OctagonalDistance0x6FDCF5E0(ux, uy, tx, ty)
  if (dist === 0) return null
  if (world._revealedRooms.size > 0 && world.resolveAreaFromRevealedRooms(ux, uy) <= 0) {
    return null
  }
  let outX = tx + Math.trunc(((tx - ux) << 1) / dist)
  let outY = ty + Math.trunc(((ty - uy) << 1) / dist)
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, unit)
  if (isBlockedWithPattern0x6FD9CE90(world, outX, outY, pattern, LEAP_PLAYER_COLMASK_113C, ux, uy)) {
    const unitSize = resolveUnitCollisionSize0x6FD80F80(unit)
    const isCellBlocked = (cx: number, cy: number): boolean =>
      world.isSubTileBlockedByMask113c(cx, cy, LEAP_PLAYER_COLMASK_113C, ux, uy)
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      tx,
      ty,
      50,
      1,
    )
    if (!free) return null
    outX = free.x
    outY = free.y
  }
  if (!isRayClear0x6FD9E750(world, ux, uy, outX, outY, 0x0804)) return null
  const destArea =
    world._revealedRooms.size > 0
      ? (
          world.resolveNearRoom0x6FAB1400(ux, uy, outX, outY) as {
            readonly fromArea: number
            readonly targetArea: number
          }
        ).targetArea
      : world.areaId
  if (world._revealedRooms.size > 0 && destArea <= 0) return null
  if (isTownLevel(destArea)) return null
  return { x: outX, y: outY }
}

/**
 * `D2Client.dll 0x6FB53040` (`QueueMeleeAttackFallback`, called by Charge `0x6FADBFEA`,
 * Whirlwind `CltSt[31]` `0x6FB77423`, and Leap Attack `CltSt[30]` `0x6FB7760B`):
 * Builds command `0x16` with `skillId = 0` (Attack), `owner = -1`, `targetType/targetId` (or `6/-1` when NULL),
 * `flag = 1`, transitioning `unit` into an in-place Attack1 (`mode 7` player / `mode 4` monster) without entering
 * movement state (`18`) or Whirlwind (`174`), and returns `true` (`mov eax, 1`).
 */
export function queueMeleeAttackFallback0x6FB53040(
  world: ClientWorldInternal,
  unit: ClientUnit,
  target: ClientUnit | undefined,
  nowMs?: number,
): boolean {
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  const isMon = unit.unitType === 'monster'
  const attackMode = isMon ? 4 : 7
  const targetType = target ? unitTypeToId(target.unitType) : 6
  const targetId = target ? target.id : -1
  const tx = target ? target.x : unit.x
  const ty = target ? target.y : unit.y
  const now = world.resolveEventNowMs(nowMs)

  unit.lastSkillId = 0
  unit.usedSkillFlags = 0
  unit.moveMode = 'stop'
  unit.mode = attackMode
  unit.activeSeqMode = undefined
  unit.states.remove(18)
  unit.states.remove(174)
  if (isSelf) {
    world._self.states.delete(18)
    world._self.states.delete(174)
    world._self.mode = attackMode
  }
  if (target) {
    unit.faceToward(target.x, target.y, true)
  }

  let frames = 12
  let baseSpeed = 256
  let effRate = 0
  let stepSpeed256 = 256
  let durationMs = computeOneShotDurationMs(frames, stepSpeed256)
  if (unit.unitType === 'player') {
    const animParams = world.resolvePlayerAnimSpeed(attackMode, unit.id, 0)
    frames = animParams.frames
    baseSpeed = animParams.baseSpeed
    effRate = animParams.effRate
    stepSpeed256 = animParams.stepSpeed256
    durationMs = animParams.durationMs
  } else if (isMon) {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.lastSkillId = 0
      D2COMMON_10212_PATH_SetMoveFlags(npcUnit, 0)
      if (npcUnit.pDynamicPath) {
        D2Common_10153(npcUnit.pDynamicPath)
        unit.moving = false
      }
      world.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, attackMode, true)
      if (npcUnit.wAnimSpeed > 0) stepSpeed256 = npcUnit.wAnimSpeed
      unit.animStepSpeed256 = npcUnit.wAnimSpeed
    }
    frames = getMonsterModeBaseFrameCount113c(unit.classId, attackMode, 0)
    baseSpeed = getMonsterModeBaseAnimSpeed256(unit.classId, attackMode)
    durationMs = computeOneShotDurationMs(frames, stepSpeed256)
  }

  const castState: UnitCastState = {
    skillId: 0,
    skillLevel: 1,
    targetX: tx,
    targetY: ty,
    ...(target ? { targetUnit: { unitType: target.unitType, id: target.id } } : {}),
    mode: attackMode,
    startedAtMs: now,
    untilMs: now + durationMs,
    castOverlayToken: undefined,
    durationMs,
    elapsedMs: 0,
    stepSpeed256,
    frames,
    baseSpeed,
    effRate,
    chargeInPlaceAttack: true,
    chargeTargetType: targetType,
    chargeTargetId: targetId,
  }
  unit.castState = castState
  unit.modeUntilMs = now + durationMs
  unit.modeDurationMs = durationMs
  unit.modeElapsedMs = 0
  unit.animStepSpeed256 = stepSpeed256
  unit.animEffRate = effRate
  if (isSelf) {
    world._self.castState = castState
  }
  return true
}
