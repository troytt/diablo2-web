/**
 * NpcMotion construction, path-unit resolution, cooldown, and pending melee helpers for `ClientWorld`.
 */

import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import {
  getMonsterModeBaseAnimSpeed256,
  getMonsterModeBaseFrameCount113c,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_KNOCKBACK,
  MONMODE_RUN,
  PATH_AllocDynamicPath,
  PATH_SetPrecisionX,
  PATH_SetPrecisionY,
  PATH_UpdateClientCoords,
  type PathUnit,
  toSubTileInt,
  UNIT_PLAYER,
} from '../../../common/path/index.ts'
import {
  isInMeleeRange113c,
  isMeleeSkill113c,
  resolveEquippedWeaponRangeAdder,
} from '../../../common/skills/weapon-combat-meta.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { CANONICAL_113C_OBJECTS } from '../../../common/world/objects-meta.ts'
import { getObjectsTxtRecord113c, OBJECTS_TXT_113C } from '../../../common/world/objects-txt-113c.ts'
import { NpcMotion, type NpcMotionUnit } from '../../motion/npc-motion.ts'
import type { ClientUnit } from '../client-unit.ts'
import { clearClientMonsterDeadModeOverlays113c } from '../monster-overlays-113c.ts'
import { dispatchMonUniqueEvent113c } from '../world-quest-fx.ts'
import { tickSpiderLayTrail0x6FB078F0 } from '../world-skill-missiles.ts'
import { isMonsterOneShotMode } from '../world-skill-state-tables.ts'
import { staticPathUnitKey } from './tracked-string-set.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

export function createWorldNpcMotion(ctx: ClientWorldHostContext): NpcMotion {
  const npcMotion = new NpcMotion({
    resolveTargetUnit: (unitType, unitId) => ctx.resolvePathUnitForNpcMotion(unitType, unitId),
    // SyntheticRoomStore uses this callback exclusively to bake base terrain bit 0x0001 (COLLIDE_BLOCK_PLAYER);
    // restrict dynamic bit checks to 0x0001 so monster/player pattern reservations (0x0100/0x0080, already written
    // directly into room.grid by COLLISION_SetMaskWithPattern) are never promoted into solid 0x0001 walls.
    isSubTileBlocked: (subX, subY) => ctx.isSubTileBlocked(subX, subY, 0x0001),
    getCollisionRevision: () => ctx.collisionRevision,
    getAnimMetrics: (classId, mode, unitId) => {
      let unit = unitId !== undefined ? ctx._monsters.get(unitId) : undefined
      if (!unit || unit.classId !== classId) {
        unit = undefined
        for (const m of ctx._monsters.values()) {
          if (m.classId === classId) {
            unit = m
            break
          }
        }
      }
      const frameCount =
        unit?.totalFrames && unit.totalFrames > 0
          ? unit.totalFrames
          : getMonsterModeBaseFrameCount113c(
              classId,
              mode,
              unit?.castState?.skillId ?? unit?.lastSkillId,
            )
      // Engine base speed for this monster's CURRENT mode (pAnimData->dwAnimSpeed) —
      // NOT a flat 256 and NOT the previous mode's scaled `unit.animStepSpeed256` (#852).
      const animSpeed =
        unit?.animSpeed && unit.animSpeed > 0
          ? Math.round((unit.animSpeed / 16) * 256)
          : getMonsterModeBaseAnimSpeed256(classId, mode)
      return { frameCount, animSpeed }
    },
    onUnitUpdated: (npcUnit, prevMode, animRestarted) =>
      ctx.syncClientUnitFromNpcMotion(npcUnit, prevMode, animRestarted),
    getLocalPlayerPos: () =>
      ctx._self.x !== 0 || ctx._self.y !== 0 ? { x: ctx._self.x, y: ctx._self.y } : null,
    onMonUniqueEvent: (npcUnit, evIdx) => {
      const u = ctx._monsters.get(npcUnit.dwUnitId)
      if (u) {
        dispatchMonUniqueEvent113c(ctx, u, evIdx)
      }
    },
    onMonsterAttachOverlay: (npcUnit, overlayId) => {
      const u = ctx._monsters.get(npcUnit.dwUnitId)
      if (u) {
        ctx.attachServerOverlay(u, overlayId)
      }
    },
    onEvilHutDeathObject: (npcUnit) => {
      const u = ctx._monsters.get(npcUnit.dwUnitId)
      if (!u) return
      const clientObjId = 940000 + ((ctx._nextOverlayId++ & 0x7fff))
      ctx.apply({
        type: 'UnitAssign',
        unit: {
          unitType: 'object',
          id: clientObjId,
          classId: 478,
          x: u.x,
          y: u.y,
          mode: 2,
          flags: 0x200000,
        },
      })
    },
    onCatapultMode4End: (npcUnit) => {
      const u = ctx._monsters.get(npcUnit.dwUnitId)
      if (u) {
        u.targetUnit = undefined
      }
    },
    onSplEndDeathSplit: (npcUnit) => {
      // D2Client.dll 0x6FAFE3CF -> 0x6FAFD610: MonStats.bin SplEndDeath === 1 -> wMinion1
      // (fetishshaman1..5 278..282 -> fetish1..5 141..145; fetishshaman6..8 662..664 -> fetish6..8 656..658).
      const u = ctx._monsters.get(npcUnit.dwUnitId)
      if (!u) return
      const SPL_END_DEATH_MINION1_113C: Readonly<Record<number, number>> = {
        278: 141,
        279: 142,
        280: 143,
        281: 144,
        282: 145,
        662: 656,
        663: 657,
        664: 658,
      }
      const splitTarget = SPL_END_DEATH_MINION1_113C[u.classId]
      if (splitTarget !== undefined) {
        ctx.npcMotion.changeMonsterClass0x6FAFD610(u.id, splitTarget)
        u.classId = splitTarget
        const monRow = MONSTATS_113C_ROWS[splitTarget]
        if (monRow) {
          const diffIdx = Math.max(0, Math.min(2, ctx.difficulty | 0)) as 0 | 1 | 2
          u.stats.set(36, monRow.resDm[diffIdx] ?? 0, 0)
          u.stats.set(37, monRow.resMa[diffIdx] ?? 0, 0)
          u.stats.set(39, monRow.resFi[diffIdx] ?? 0, 0)
          u.stats.set(41, monRow.resLi[diffIdx] ?? 0, 0)
          u.stats.set(43, monRow.resCo[diffIdx] ?? 0, 0)
          u.stats.set(45, monRow.resPo[diffIdx] ?? 0, 0)
        }
        ctx.initMonsterPaletteIndex(u)
      }
    },
    onSpiderLayStep: (npcUnit) => {
      // D2Client.dll 0x6FADA700 -> 0x6FB078F0: STATE_SPIDERLAY (22) spawns client spider web trail on new sub-tile.
      const u = ctx._monsters.get(npcUnit.dwUnitId)
      if (!u || u.dead) return
      u.x = npcUnit.preciseX
      u.y = npcUnit.preciseY
      u.setDirection(npcUnit.direction)
      u._spiderLayNpcTick = ctx.frameCount
      tickSpiderLayTrail0x6FB078F0(
        ctx,
        u,
        true,
        npcUnit.subtileX,
        npcUnit.subtileY,
      )
    },
  })
  npcMotion.roomStore.setHasCollisionData(() => ctx.hasCollisionData())
  return npcMotion
}

/** Marks a renderable unit key (e.g. `player:1` or `@player`) to snap without interpolation on the next scene commit. */
export function recordSmoothingSnap(ctx: ClientWorldHostContext, key: string): void {
  const tick = ctx.frameCount
  if (ctx._smoothingSnapKeysTick !== tick) {
    ctx._smoothingSnapKeys.clear()
    ctx._smoothingSnapKeysTick = tick
  }
  ctx._smoothingSnapKeys.add(key)
}

/** Returns the set of unit keys marked to snap on `tick`, or `undefined` if none. */
export function getSmoothingSnapsForTick(ctx: ClientWorldHostContext, tick: number): ReadonlySet<string> | undefined {
  if (ctx._smoothingSnapKeysTick !== tick || ctx._smoothingSnapKeys.size === 0) {
    return undefined
  }
  return ctx._smoothingSnapKeys
}

export function resolvePathUnitForNpcMotion(ctx: ClientWorldHostContext, unitType: number, unitId: number): PathUnit | null {
  if (unitType === 1) {
    return ctx.npcMotion.getUnit(unitId) ?? null
  }
  if (unitType === 0) {
    // D2Client.dll 0x6FADA070 / 0x6FB56040: look up in server unit table 0x6fbba608;
    // return null immediately if absent (never synthesize a missing player from _self.x/y).
    const playerUnit = ctx.getUnit('player', unitId)
    if (!playerUnit) {
      return null
    }
    const px = playerUnit.x
    const py = playerUnit.y
    let pathUnit = ctx._playerPathUnits.get(unitId)
    if (!pathUnit || !pathUnit.pDynamicPath) {
      const created: PathUnit = {
        dwUnitType: UNIT_PLAYER,
        dwClassId: playerUnit.classId,
        dwUnitId: unitId,
        dwAnimMode: playerUnit.mode,
        dwFlags: playerUnit.dead ? 0x10000 : 0,
        dwFlagEx: 0,
        pDynamicPath: null,
        pStaticPath: null,
        objectTxt: null,
      }
      const path = PATH_AllocDynamicPath(null, toSubTileInt(px), toSubTileInt(py), created, false)
      created.pDynamicPath = path
      ctx._playerPathUnits.set(unitId, created)
      pathUnit = created
    }
    pathUnit.dwAnimMode = playerUnit.mode
    pathUnit.dwFlags = playerUnit.dead ? 0x10000 : 0
    if (pathUnit.pDynamicPath) {
      const room = ctx.npcMotion.findOrCreateRoomAt(toSubTileInt(px), toSubTileInt(py), null)
      pathUnit.pDynamicPath.pRoom = room
      PATH_SetPrecisionX(pathUnit.pDynamicPath, Math.round(px * 65536) + 0x8000)
      PATH_SetPrecisionY(pathUnit.pDynamicPath, Math.round(py * 65536) + 0x8000)
      PATH_UpdateClientCoords(pathUnit.pDynamicPath)
    }
    return pathUnit
  }
  // D2Client.dll 0x6FADA070 / 0x6FB56040: resolve and cache server object (2), item (4), and tile (5) units
  // so pointer identity in `recheckTargetUnit0x6FADA0B0` stays stable across ticks.
  if (unitType === 2 || unitType === 4 || unitType === 5) {
    const targetUnit = ctx.getUnit(unitType, unitId)
    if (!targetUnit) return null
    const tx = toSubTileInt(targetUnit.x)
    const ty = toSubTileInt(targetUnit.y)
    const room = ctx.npcMotion.findOrCreateRoomAt(tx, ty, null)
    const cacheKey = staticPathUnitKey(unitType, unitId)
    let cached = ctx._staticPathUnits.get(cacheKey)
    if (!cached || cached.dwClassId !== targetUnit.classId || !cached.pStaticPath) {
      let objTxt: PathUnit['objectTxt'] = null
      if (unitType === 2) {
        const meta = CANONICAL_113C_OBJECTS[targetUnit.classId]
        const rec =
          Number.isInteger(targetUnit.classId) &&
          targetUnit.classId >= 0 &&
          targetUnit.classId < OBJECTS_TXT_113C.length
            ? getObjectsTxtRecord113c(targetUnit.classId)
            : undefined
        const mask = meta?.hasCollisionMask ?? 0
        objTxt = {
          sizeX: meta?.sizeX ?? 0,
          sizeY: meta?.sizeY ?? 0,
          isDoor: (rec?.isDoor ?? 0) !== 0 || Boolean(meta?.isDoor),
          orientation: rec?.orientation ?? 0,
          blocksVis: Boolean(meta?.blocksVis),
          blockMissile: Boolean(meta?.blockMissile),
          subClass:
            rec?.subClass ??
            meta?.subClass ??
            (targetUnit.classId === 59 || targetUnit.classId === 60 ? 4 : 0),
          hasCollision: [0, 1, 2, 3, 4, 5, 6, 7].map((m) => ((mask >>> m) & 1) !== 0),
        }
      }
      cached = {
        dwUnitType: unitType as PathUnit['dwUnitType'],
        dwClassId: targetUnit.classId,
        dwUnitId: unitId,
        dwAnimMode: targetUnit.mode,
        dwFlags: targetUnit.flags,
        dwFlagEx: targetUnit.flagsEx,
        pDynamicPath: null,
        pStaticPath: {
          room,
          x: tx,
          y: ty,
        },
        objectTxt: objTxt,
      }
      ctx._staticPathUnits.set(cacheKey, cached)
      return cached
    }
    cached.dwAnimMode = targetUnit.mode
    cached.dwFlags = targetUnit.flags
    cached.dwFlagEx = targetUnit.flagsEx
    cached.pStaticPath.room = room
    cached.pStaticPath.x = tx
    cached.pStaticPath.y = ty
    return cached
  }
  return null
}

export function syncClientUnitFromNpcMotion(ctx: ClientWorldHostContext, npcUnit: NpcMotionUnit, prevNpcMode?: number, animRestarted?: boolean): void {
  const unit = ctx.getUnit('monster', npcUnit.dwUnitId)
  if (!unit) return
  const wasDead = unit.dead
  const prevClientMode = unit.mode
  unit.x = npcUnit.preciseX
  unit.y = npcUnit.preciseY
  unit.hitClass = npcUnit.hitClass
  if (npcUnit.monsterData17Updated) {
    unit.monsterData17 = npcUnit.monsterData17
  }
  if (unit.monsterSkills && npcUnit.monsterSkills !== unit.monsterSkills) {
    npcUnit.monsterSkills = unit.monsterSkills
  }
  unit.lastServerX = npcUnit.lastServerX
  unit.lastServerY = npcUnit.lastServerY
  if (npcUnit.pDynamicPath) {
    unit.footprintCollisionMask = npcUnit.pDynamicPath.nFootprintCollisionMask
    unit.collisionMask = npcUnit.pDynamicPath.nMoveTestCollisionMask
  }
  const npcDead =
    (npcUnit.dwFlags & 0x10000) !== 0 ||
    npcUnit.dwAnimMode === MONMODE_DEATH ||
    npcUnit.dwAnimMode === MONMODE_DEAD
  if (npcDead) {
    unit.mode = npcUnit.dwAnimMode
    unit.dead = true
  } else if (!wasDead) {
    unit.mode = npcUnit.dwAnimMode
  }
  if (unit.mode !== 14) {
    unit.activeSeqMode = undefined
  }
  if (!wasDead && unit.dead) {
    unit.diedAtMs = ctx._timeMs
  }
  if (!unit.dead && npcUnit.lifeByte > 0) {
    unit.lifePct = npcUnit.lifeByte
  }
  unit.moving = npcUnit.moving
  unit.moveMode =
    npcUnit.dwAnimMode === MONMODE_RUN
      ? 'run'
      : npcUnit.dwAnimMode === MONMODE_KNOCKBACK
        ? 'knockback'
        : npcUnit.moving
          ? 'walk'
          : 'stop'
  unit.syncTurnState(npcUnit.direction, npcUnit.targetDirection, npcUnit.turnStepDir)
  unit.animStepSpeed256 = npcUnit.wAnimSpeed
  const modeChanged =
    (prevNpcMode !== undefined && prevNpcMode !== npcUnit.dwAnimMode) ||
    prevClientMode !== npcUnit.dwAnimMode
  if (modeChanged || animRestarted) {
    const now = ctx._clockMs !== null ? ctx._clockMs : ctx._timeMs
    unit.modeStartedAtMs = now
    if (isMonsterOneShotMode(npcUnit.dwAnimMode) || npcUnit.dwAnimMode === 14) {
      unit.animStartedAtMs = now
    } else {
      unit.animStartedAtMs = undefined
      if (
        npcUnit.dwAnimMode === 0 ||
        npcUnit.dwAnimMode === 2 ||
        npcUnit.dwAnimMode === 12 ||
        npcUnit.dwAnimMode === 15 ||
        (npcUnit.dwAnimMode === 1 && modeChanged)
      ) {
        ctx.clearUnitCastState(unit)
      }
    }
    if (npcUnit.dwAnimMode === MONMODE_DEAD) {
      clearClientMonsterDeadModeOverlays113c(unit)
    }
  }
  if (npcUnit.pDynamicPath && npcUnit.moving) {
    unit.targetX = npcUnit.pDynamicPath.tTargetCoord.X
    unit.targetY = npcUnit.pDynamicPath.tTargetCoord.Y
  } else if (!npcUnit.moving) {
    unit.targetX = unit.x
    unit.targetY = unit.y
  }
  if ((npcUnit.dwFlags & 0x01) !== 0) {
    npcUnit.dwFlags = (npcUnit.dwFlags & ~0x01) >>> 0
    ctx.emitMonsterModeSound(unit, npcUnit.dwAnimMode)
  }
}

/**
 * Returns `true` when `skillId` has a casting delay (`delay > 0` in 1.13c `Skills.txt`)
 * and the player currently has state 121 (`skilldelay`) active.
 */
export function isSkillOnCooldown(ctx: ClientWorldHostContext, skillId: number, nowMs?: number): boolean {
  const delayFrames = SKILLS_BY_ID[skillId]?.delay ?? 0
  if (delayFrames <= 0) return false
  const selfUnit = ctx.selfId !== 0 ? ctx.getUnit('player', ctx.selfId) : undefined
  const hasDelayState = ctx._self.states.has(121) || Boolean(selfUnit?.states.has(121))
  if (!hasDelayState) return false
  if (ctx._skillDelayUntilMs > 0) {
    const effNow =
      nowMs !== undefined && Number.isFinite(nowMs)
        ? nowMs
        : ctx._clockMs
    if (effNow !== null && effNow >= ctx._skillDelayUntilMs) {
      return false
    }
  }
  return true
}

export function getSkillCooldownRemainingMs(ctx: ClientWorldHostContext, skillId: number, nowMs?: number): number {
  if (!ctx.isSkillOnCooldown(skillId, nowMs)) return 0
  const effNow =
    nowMs !== undefined && Number.isFinite(nowMs)
      ? nowMs
      : (ctx._clockMs ?? 0)
  if (ctx._skillDelayUntilMs > effNow) {
    return ctx._skillDelayUntilMs - effNow
  }
  return ctx._skillDelayDurationMs || (SKILLS_BY_ID[skillId]?.delay ?? 0) * 40
}

export function isSelfMeleeSkill(ctx: ClientWorldHostContext, skillId: number): boolean {
  if (
    skillId === 107 ||
    skillId === 132 ||
    skillId === 143 ||
    skillId === 151 ||
    skillId === 275
  ) {
    return false
  }
  return isMeleeSkill113c(skillId, ctx._containers.equipmentBySlot)
}

export function getSelfWeaponRangeAdder(ctx: ClientWorldHostContext): number {
  return resolveEquippedWeaponRangeAdder(ctx._containers.equipmentBySlot)
}

export function getUnitSizeX(unit: ClientUnit): number {
  if (unit.unitType === 'player') return 2
  if (unit.unitType === 'monster') return getMonsterSizeXByHcIdx(unit.classId)
  if (unit.unitType === 'object') return CANONICAL_113C_OBJECTS[unit.classId]?.sizeX ?? 0
  if (unit.unitType === 'item') return 1
  return 2
}

export function isTargetInSelfMeleeRange(ctx: ClientWorldHostContext, targetUnit: ClientUnit, selfXOverride?: number, selfYOverride?: number): boolean {
  const selfUnit = ctx.selfId !== 0 ? ctx.getUnit('player', ctx.selfId) : undefined
  const sx =
    selfXOverride ??
    (selfUnit && (selfUnit.x !== 0 || selfUnit.y !== 0) ? selfUnit.x : ctx._self.x)
  const sy =
    selfYOverride ??
    (selfUnit && (selfUnit.x !== 0 || selfUnit.y !== 0) ? selfUnit.y : ctx._self.y)
  const rangeAdder = ctx.getSelfWeaponRangeAdder()
  const targetSizeX = ctx.getUnitSizeX(targetUnit)
  const isTargetMoving =
    targetUnit.mode === 2 ||
    targetUnit.mode === 15 ||
    targetUnit.moveMode === 'walk' ||
    targetUnit.moveMode === 'run'
  const collisionFn = ctx.hasCollisionData()
    ? (x: number, y: number) => ctx.isSubTileBlockedByMask113c(x, y, 0x0804)
    : null
  return isInMeleeRange113c(
    sx,
    sy,
    2,
    targetUnit.x,
    targetUnit.y,
    targetSizeX,
    rangeAdder,
    isTargetMoving ? 1 : 0,
    collisionFn,
    targetUnit.unitType === 'monster' ? targetUnit.classId : undefined,
  )
}

/**
 * Checks whether a pending walk-to-melee-range chase has reached `UNITS_IsInMeleeRange`
 * (`D2Common_10399`), and if so transitions the local player into the attack animation (`sub_6FC7F780`).
 * Returns `true` when the melee swing is triggered on this check.
 */
export function checkPendingMeleeAttack(ctx: ClientWorldHostContext, nowMs?: number, selfXOverride?: number, selfYOverride?: number): boolean {
  const pending = ctx._pendingMeleeAttack
  if (!pending) return false
  const targetUnit = ctx.getUnit(pending.target.unitType, pending.target.id)
  if (
    !targetUnit ||
    targetUnit.dead ||
    (targetUnit.unitType === 'monster' &&
      (targetUnit.mode === 0 || targetUnit.mode === 12 || targetUnit.lifePct <= 0))
  ) {
    ctx._pendingMeleeAttack = null
    return false
  }
  if (!ctx.isTargetInSelfMeleeRange(targetUnit, selfXOverride, selfYOverride)) {
    return false
  }
  ctx._pendingMeleeAttack = null
  const now = ctx.resolveEventNowMs(nowMs)
  if (ctx.selfId !== 0) {
    const selfUnit = ctx.ensureUnit('player', ctx.selfId)
    if (selfXOverride !== undefined && selfYOverride !== undefined) {
      selfUnit.x = selfXOverride
      selfUnit.y = selfYOverride
    }
    selfUnit.targetX = undefined
    selfUnit.targetY = undefined
    selfUnit.targetUnit = pending.target
    ctx._lastLocalCastSkillId = pending.skillId
    ctx._lastLocalCastAtMs = now
    ctx.applySkillCastToUnit(
      selfUnit,
      pending.skillId,
      targetUnit.x,
      targetUnit.y,
      1,
      true,
      nowMs,
    )
  } else {
    ctx._lastLocalCastSkillId = pending.skillId
    ctx._lastLocalCastAtMs = now
  }
  return true
}

export function stepUnitTurns(ctx: ClientWorldHostContext, dtMs = 40): void {
  if (!Number.isFinite(dtMs)) {
    throw new RangeError(`dtMs must be a finite number, got ${String(dtMs)}`)
  }
  for (const unit of ctx._units.values()) {
    if (unit.dead) continue
    unit.advanceTurn(dtMs)
  }
}
