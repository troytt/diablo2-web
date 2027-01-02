/**
 * Shared unit, shrine, drift-check, stamina, and roster helpers for world event handlers.
 */

import {
  CANONICAL_113C_OBJECTS,
  CANONICAL_113C_SHRINES,
  SHRINE_CODE_TO_OVERLAYS_113C,
} from '../../../common/world/objects-meta.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  enirhsReverseName113c,
  resolveShrineOperateFx113c,
  resolveShrineOperateSoundId113c,
  SHRINE_PLAYER_LEVEL_STAT,
} from '../shrine-operate-fx-113c.ts'
import { removeUnitStateAndStats113c } from '../state-ids-113c.ts'
import type { ClientWorldInternal, PartyMemberState } from '../world-skill-state-tables.ts'

/** `D2Unit.dwFlags` (`+0xC4`) bit 1 set by S2C 0x62 unitType 1 (D2Client.dll 0x6faf93a6). */

export const UNITFLAG_SELECTABLE = 0x00000002

/** `D2Client.dll 0x6fb55440` (`IsUnitDead`): `UNITFLAG_DEAD` (`0x10000`), monster mode 0/12, or player mode 0/17. */

export function isUnitDead0x6FB55440(unit: ClientUnit): boolean {
  if (unit.dead || (unit.flags & 0x10000) !== 0) return true
  if (unit.unitType === 'monster') return unit.mode === 0 || unit.mode === 12
  if (unit.unitType === 'player') return unit.mode === 0 || unit.mode === 17
  return false
}

export const CHAR_CLASS_CODES_113C: readonly CharacterClassCode[] = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass']

export const RED_TEXT = 1

 // D2Common.#11056 (0x6fb5f6e1 / 0x6fb760bb)

/** `D2Client.dll 0x6fac9a2d..0x6fac9a96`: elemental hit overlay IDs attached by player cmd `0x13` when `(hitClass & 0xf0) && (hitClass & 0x0f)`. */

const PLAYER_NOFHR_HIT_OVERLAY_113C: Readonly<Record<number, number>> = {
  0x10: 0x36,
  0x20: 0x51,
  0x30: 0x24,
  0x40: 0x01,
  0x70: 0x93,
  0x80: 0x15,
  0x90: 0x71,
}

/**
 * `D2Client.dll 0x6fada1b0` (`MoveUnitToPoint` drift check) for players, monsters (fallback), and other units (types 0..5).
 * - Early exits on `x == 0 || y == 0`, dead flag, monster modes `0`/`12`, or player modes `0`/`17`.
 * - Records `unit.lastServerX/Y` (`unit+0x8c/+0x8e`).
 * - Threshold: `flag == 1 -> 10`, `flag == 2 -> 0`, `flag == 0`: local player `(mode==1 ? 3 : mode==3 ? 7 : 5) + ((rtt+50)>>>7)`,
 *   monster `(3..5 ? 5 : 6..11 ? 7 : 15)`, remote player / other `15`.
 * - Non-self units exceeding threshold snap to `(x, y)`; local player records `_lastSelfDriftCheck` without teleporting
 *   (in `0x6fada3ea..0x6fada40d`, local player sends C2S `0x5F` at L2 instead of snapping).
 */
export function applyUnitDriftCheck0x6FADA1B0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  x: number,
  y: number,
  flag: 0 | 1 | 2,
  targetX = 0,
  targetY = 0,
): { readonly checked: boolean; readonly drifted: boolean; readonly threshold: number } {
  const sx = x & 0xffff
  const sy = y & 0xffff
  if (sx === 0 || sy === 0) return { checked: false, drifted: false, threshold: 0 }
  if (unit.dead || (unit.flags & 0x10000) !== 0) return { checked: false, drifted: false, threshold: 0 }
  if (unit.unitType === 'monster' && (unit.mode === 0 || unit.mode === 12)) {
    return { checked: false, drifted: false, threshold: 0 }
  }
  if (unit.unitType === 'player' && (unit.mode === 0 || unit.mode === 17)) {
    return { checked: false, drifted: false, threshold: 0 }
  }
  unit.lastServerX = sx
  unit.lastServerY = sy

  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  let threshold: number
  if (flag === 1) {
    threshold = 10
  } else if (flag === 2) {
    threshold = 0
  } else if (isSelf) {
    const modeBase = unit.mode === 1 ? 3 : unit.mode === 3 ? 7 : 5
    const rttMs = Math.max(0, Math.trunc(world.lastRttMs ?? 0))
    threshold = modeBase + ((rttMs + 50) >>> 7)
  } else if (unit.unitType === 'monster') {
    threshold =
      unit.mode >= 3 && unit.mode <= 5 ? 5 : unit.mode >= 6 && unit.mode <= 11 ? 7 : 15
  } else {
    threshold = 15
  }

  const curX = Math.trunc(unit.x)
  const curY = Math.trunc(unit.y)
  if (curX === 0 && curY === 0) {
    if (isSelf) {
      // D2Client.dll 0x6FADA3EA..0x6FADA40D: local player NEVER snaps on (0,0) in 0x6FADA1B0;
      // record drifted=true so L2 sends C2S 0x5F.
      world._lastSelfDriftCheck = {
        serverX: sx,
        serverY: sy,
        clientX: 0,
        clientY: 0,
        targetX: targetX & 0xffff,
        targetY: targetY & 0xffff,
        threshold,
        flag,
        drifted: true,
      }
      return { checked: true, drifted: true, threshold }
    }
    unit.x = sx
    unit.y = sy
    if (!unit.moving) {
      unit.targetX = sx
      unit.targetY = sy
    }
    return { checked: true, drifted: true, threshold }
  }

  const tx = targetX & 0xffff
  const ty = targetY & 0xffff
  let drifted = Math.abs(sx - curX) > threshold || Math.abs(sy - curY) > threshold
  // D2Client.dll 0x6FADA1B0 -> 0x6FB1E860: when flag === 0, if BOTH current and server positions
  // are offscreen relative to the local player (> 50 sub-tiles), always snap non-self units.
  if (!drifted && flag === 0 && !isSelf && (world._self.x !== 0 || world._self.y !== 0)) {
    const selfX = Math.trunc(world._self.x)
    const selfY = Math.trunc(world._self.y)
    const curOffscreen = Math.abs(curX - selfX) > 50 || Math.abs(curY - selfY) > 50
    const srvOffscreen = Math.abs(sx - selfX) > 50 || Math.abs(sy - selfY) > 50
    if (curOffscreen && srvOffscreen) {
      drifted = true
    }
  }
  if (drifted && flag === 0 && tx > 0) {
    const dxS = curX - sx
    const dyS = curY - sy
    const distServerSq = dxS * dxS + dyS * dyS
    if (distServerSq < 0x64) {
      const dxT = curX - tx
      const dyT = curY - ty
      if (dxT * dxT + dyT * dyT < distServerSq) {
        drifted = false
      }
    }
  }
  if (isSelf) {
    world._lastSelfDriftCheck = {
      serverX: sx,
      serverY: sy,
      clientX: curX,
      clientY: curY,
      targetX: tx,
      targetY: ty,
      threshold,
      flag,
      drifted,
    }
  } else if (drifted) {
    unit.x = sx
    unit.y = sy
    if (!unit.moving) {
      unit.targetX = sx
      unit.targetY = sy
    }
  }
  return { checked: true, drifted, threshold }
}

/** `D2Client.dll 0x6fada590`: attach elemental hit-class overlay on player/monster DT/GH/KB or no-FHR hit. */

export function applyElementalHitClassOverlay0x6FADA590(
  world: ClientWorldInternal,
  unit: ClientUnit,
  hitClass: number,
): void {
  const elem = hitClass & 0xf0
  if (elem === 0) return
  const overlayId = PLAYER_NOFHR_HIT_OVERLAY_113C[elem]
  if (overlayId !== undefined) {
    world.attachServerOverlay(unit, overlayId)
  }
}

/**
 * `D2Client.dll 0x6fb5eb10` (jump table `0x6fb5eb7c`/`0x6fb5eb8c`, stats `0..12`):
 * Shared post-stat hook invoked by S2C 0x1D..0x1F (local) and S2C 0x20 (both local and remote players).
 * - stat 0 (str) / 2 (dex): `0x6fb32fe0(player)` equipment recalc.
 * - stat 6 (hp): when `value !== 0 && player.mode === 17` (`PLRMODE_DEAD`, never `0` `PLRMODE_DEATH`),
 *   unconditionally sets `mode = 5` (`PLRMODE_TOWNNEUTRAL`, `0x6fb5eb39`) and clears dead flag (`0x6fb56210`).
 * - stat 12 (lvl): calls `0x6fb5e3f0(gpPlayer)` -> `0x6fb32fe0(gpPlayer)` even when a remote player levels up;
 *   if `player === gpPlayer`, also calls `0x6fb5c970(gpPlayer)` then `0x6fb32fe0(gpPlayer)`.
 */
/**
 * 1.13c `D2Client.dll 0x6fb56210`: clears `UNITFLAG_ISDEAD` (`0x10000`) and sets `UNITFLAG_ATTACKABLE` (`0x04`).
 * Called on player revive (`0x6fb5eb43`, `0x6fb5ec8c`, `0x6fb5ed6c`) and hireling assign (`0x6fad1e38`).
 */
export function clearUnitDeadFlag0x6FB56210(unit: ClientUnit): void {
  unit.flags = ((unit.flags & ~0x10000) | 0x4) >>> 0
}

/**
 * 1.13c `D2Client.dll 0x6fb4d630`: look up roster entry by player unitId OR corpse GUID (`roster+0x38`).
 * Returns `undefined` for `0xFFFFFFFF` or when absent.
 */
export function findRosterEntry0x6FB4D630(
  world: ClientWorldInternal,
  unitId: number,
): PartyMemberState | undefined {
  const id = unitId >>> 0
  if (id === 0xffffffff) return undefined
  const direct = world._party.get(id)
  if (direct) return direct
  const ownerId = world._corpses.get(id)
  return ownerId !== undefined ? world._party.get(ownerId) : undefined
}

/** 1.13c `D2Client.dll 0x6faffd90`: read directed 16-bit relation flags `srcId -> dstId` (`roster+0x34`). */

export function getDirectedRelationFlags0x6FAFFD90(
  world: ClientWorldInternal,
  srcId: number,
  dstId: number,
): number {
  const s = srcId >>> 0
  const d = dstId >>> 0
  if (s === d) return 0
  const roster = findRosterEntry0x6FB4D630(world, s)
  if (!roster) return 0
  return world._playerRelations.get(roster.unitId)?.get(d) ?? 0
}

/**
 * 1.13c `D2Client.dll` (`0x6facbfd5..0x6facbfee`, `0x6fac9d80`) & `D2Game.dll` (`0x6fc9865e..0x6fc98684`):
 * Returns `true` when the local player's stamina stat has been initialized and `stamina <= 0`.
 */
export function isSelfStaminaExhausted(world: ClientWorldInternal): boolean {
  const self = world._self
  const hasStaminaInitialized =
    self.maxStamina > 0 || self.stats.has(10) || self.stats.has(11)
  return hasStaminaInitialized && self.stamina <= 0
}

/**
 * 1.13c `D2Client.dll` `0x6facc50c -> 0x6fac9d80` (`Player_CheckRunStaminaExhausted`):
 * When the local player is in `PLRMODE_RUN (3)` and `STAT_STAMINA (10) == 0`, immediately
 * transitions the local player into walk mode (`PLRMODE_WALK = 2` or `PLRMODE_TWALK = 6` in town).
 */
const PLAYER_DEATH_MODES = new Set([0, 17])

export function clearZeroLifeDeathInTown(world: ClientWorldInternal): void {
  const mode = world.getUnit('player', world.selfId)?.mode
  if (world._self.isDead && isTownLevel(world.areaId) && (mode === undefined || !PLAYER_DEATH_MODES.has(mode))) [world._self.isDead, world._isSelfDead] = [false, false]
}

export function downgradeSelfRunOnStaminaExhausted(world: ClientWorldInternal): void {
  if (!isSelfStaminaExhausted(world)) return
  const walkMode = isTownLevel(world.areaId) ? 6 : 2
  const resolvedSelfId = world.selfId || (world.getUnit('player', 1) ? 1 : 0)
  if (resolvedSelfId !== 0) {
    const selfUnit = world.getUnit('player', resolvedSelfId)
    if (selfUnit && !selfUnit.dead) {
      if (selfUnit.moveMode === 'run') {
        selfUnit.moveMode = 'walk'
      }
      if (selfUnit.mode === 3) {
        selfUnit.mode = walkMode
        const speedInfo = world.resolvePlayerAnimSpeed(walkMode, selfUnit.id)
        selfUnit.modeDurationMs = undefined
        selfUnit.modeUntilMs = undefined
        selfUnit.animStepSpeed256 = speedInfo.stepSpeed256
        selfUnit.animEffRate = speedInfo.effRate
        world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
      }
    }
  }
  if (!world._self.isDead && world._self.mode === 3) {
    world._self.mode = walkMode
  }
}

/**
 * Revive (#95) resurrects the corpse unit in place (D2Game `SKILLS_SrvDo058_Revive` 0x6FC71340: same unitId and
 * classId, mode 12 -> 1, then STATE_REVIVE 96), unlike Raise Skeleton/Mage which spawn a new unit. The client cast
 * (`SKILLS_CltSt24_Revive` 0x6FB78620) only spawns revivesmall/medium/large, so a living unit must never keep the
 * corpse-consumption marks STATE_CORPSE_NODRAW (104) / STATE_CORPSE_NOSELECT (118) / `corpseSuppressed`, which
 * the drawables and pickers treat as "corpse gone".
 */
/**
 * D2Client.dll `0x6FB57605..0x6FB57622` -> `0x6FAD46F0` (`OBJECTS_InitShrine`) -> `0x6FAD5950`:
 * For a shrine object (`D2Common.#10934`, `Objects.txt` `isShrine`), binds `Shrines.txt` record
 * (`D2Common.#10403` / `#10128`) from `pObjectData+0x04` (`interactType ?? flags`), clears any prior
 * shrine overlays (`0x6FB19660`), and when `unit.mode === 0` attaches `0x6FB82F60[code]` overlays
 * (`ovl1` 59..68 & `ovl2` 57..58, type 3 looping) for codes `6..15`.
 */
export function syncShrineInit0x6FAD46F0(world: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.unitType !== 'object') return
  const meta = CANONICAL_113C_OBJECTS[unit.classId]
  if (!meta?.isShrine) return
  if (meta.selectableMask === 0 || unit.classId === 625 || meta.nameEn?.toLowerCase() === 'an evil force') {
    return
  }
  const shrineCode = (unit.interactType ?? unit.flags) & 0xff
  unit.shrineType = shrineCode
  unit.shrineRecord = CANONICAL_113C_SHRINES[shrineCode]
  const pair = SHRINE_CODE_TO_OVERLAYS_113C[shrineCode]
  if (!pair) return
  const iconLower = pair.icon.toLowerCase()
  const shimmerLower = pair.shimmer.toLowerCase()
  unit.overlays = unit.overlays.filter(
    (o) => o.token.toLowerCase() !== iconLower && o.token.toLowerCase() !== shimmerLower,
  )
  if (unit.mode === 0) {
    world.attachUnitOverlay(unit, pair.icon, true)
    world.attachUnitOverlay(unit, pair.shimmer, true)
  }
}

export function clearRevivedCorpseMarks113c(unit: ClientUnit): void {
  if (unit.unitType !== 'monster') return
  removeUnitStateAndStats113c(unit, 104)
  removeUnitStateAndStats113c(unit, 118)
  unit.corpseSuppressed = false
  unit.clientNoDraw = false
}

/**
 * S2C 0x0E event 0x15 → 0x6fad4b90 (ShrineOperateEvent) + 0x6fad4a70 (PlayShrineOperateSound):
 * - Checks D2Common #10934 (`IsShrine`) for shrine code (#10945); non-shrines fall back to `Objects.txt`
 *   `ShrineFunction` (+0x16F, which is 0 for all 573 rows in 1.13c).
 * - Looks up the operating player (`pkt[7]`) in the client unit table; returns on miss (`0x6fad4bed`).
 * - Reads player level via stat 12 (`D2Common #10973`).
 * - Unconditionally finishes with `0x6fad4a70(shrine, player)`, anchoring the operate sound on the operating player.
 */
export function applyShrineOperateFx(this: ClientWorldInternal, shrine: ClientUnit, playerId: number): void {
  const player: ClientUnit | undefined = this.getUnit('player', playerId)
  if (player === undefined) return
  const meta = CANONICAL_113C_OBJECTS[shrine.classId]
  const isShrineObj = meta?.isShrine === true
  const shrineCode = isShrineObj ? (shrine.interactType ?? shrine.flags ?? 0) : 0
  const levelStat = player.stats.get(SHRINE_PLAYER_LEVEL_STAT)
  const level =
    levelStat > 0
      ? levelStat
      : player.id === this.selfId
        ? this._self.stats.get(SHRINE_PLAYER_LEVEL_STAT) || this._self.level
        : 0
  const fx = resolveShrineOperateFx113c(shrineCode, shrine.x, shrine.y, level)
  for (const m of fx.missiles) {
    this.spawnMissileByKey(m.missile, m.sourceX, m.sourceY, m.targetX, m.targetY, {
      ownerType: 'player',
      ownerId: player.id,
      skillLevel: m.level,
    })
  }
  if (fx.reverseName && typeof player.name === 'string') {
    player.name = enirhsReverseName113c(player.name)
    if (player.id === this.selfId) this._self.name = enirhsReverseName113c(this._self.name)
  }
  // 0x6FAD4C39 -> 0x6FAD4A70(shrine, player): play shrine operate sound anchored on operating player.
  const soundId = resolveShrineOperateSoundId113c(shrineCode)
  if (soundId > 0) {
    shrine.shrineOperateSoundEmittedBy0x15 = true
    this.pushSoundRequest({
      soundId,
      unit: { unitType: 'player', id: player.id, x: player.x, y: player.y },
      x: player.x,
      y: player.y,
    })
  }
}
