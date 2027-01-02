/**
 * Unit lifecycle, locomotion, position sync, vitals, and combat `ServerEvent` handlers
 * (`src/client/session/events/session-ev-units.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import {
  unitTypeFromId,
  unitTypeToId,
  type ServerEvent,
  type UnitType,
  type UnitTypeId,
} from '../../../netproto/index.ts'
import { toSubTileInt } from '../../../common/path/index.ts'
import { isSkillsTxtRow113c } from '../../../common/skills/skill-input-predicates-113c.ts'
import { OBJECTS_TXT_113C } from '../../../common/world/objects-txt-113c.ts'
import { LOCAL_REASSIGN_NO_CATCH_UP_MS } from '../../loop/logic-clock.ts'
import { localReassignWeatherArg113c } from '../../weather/weather-controller.ts'
import { ENV_EFFECT_OBJECTS } from '../../world/env-effect.ts'
import { objectLitForMode, setObjectLight } from '../../world/object-light.ts'
import type { SessionEventProcessorHost } from '../session-context.ts'
import type { LegacyServerEvent, SkillCastCompat, UnitMoveCompat } from './session-ev-types.ts'

export function resolveReassignWeatherArg(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { type: 'UnitReassign' }>,
): 0 | 1 | null {
  const selfId = host.world.selfId
  if (unitTypeToId(ev.unitType) !== 0 || selfId === 0 || ev.id !== selfId) return null
  const unit = host.world.getUnit(ev.unitType, ev.id)
  return localReassignWeatherArg113c({
    snap: ev.snap,
    dead: host.world.isSelfDead || unit?.dead === true,
    mode: unit?.mode ?? host.world.self.mode,
    usedSkillId: (unit?.castState ?? host.world.self.castState)?.skillId,
  })
}

/**
 * Whether the client knows the unit a packet names by its raw type byte and id (the unit lookup
 * 0x6fb54e20). Vanilla has no range check on the type: the 0xA3 handler takes the hash bucket at
 * `0x6fbba608 + type·0x200` (0x6fb5efc0..0x6fb5efc6, 0x6fb5efe9..0x6fb5efef), so a type above 5 reads
 * past the six-type table. What it finds there is UNVERIFIED; the port treats such a type as unknown.
 */
export function unitKnownByRawType(
  host: SessionEventProcessorHost,
  rawUnitType: number,
  id: number,
): boolean {
  if (!Number.isInteger(rawUnitType) || rawUnitType < 0 || rawUnitType > 5) return false
  return host.world.getUnit(rawUnitType as UnitTypeId, id) !== undefined
}

export function handleLegacyInteractEvent(
  host: SessionEventProcessorHost,
  postEv: Extract<LegacyServerEvent, { readonly type: 'Interact' }>,
): void {
  const actorType: UnitType =
    postEv.actor?.unitType ?? postEv.unit?.unitType ?? postEv.unitType ?? 0
  const actorTypeId = unitTypeToId(actorType)
  const actorId = Number(
    postEv.actor?.id ?? postEv.unit?.id ?? postEv.unitId ?? (host.world.selfId || 1),
  )
  const unit = host.world.getUnit(actorType, actorId)
  if (unit && !unit.dead) {
    const isLocalPlayer =
      actorTypeId === 0 && (actorId === host.world.selfId || host.world.selfId === 0)
    if (isLocalPlayer) {
      host.predictor.stop()
      host.predictor.setTargetDirection(unit.targetDirection, false)
    } else if (actorTypeId !== 1) {
      host.interpolator.setEntityTargetDirection(
        actorTypeId,
        actorId,
        unit.targetDirection,
        false,
      )
    }
  }
  host.hudModel.syncFromWorld()
  host.drainWorldSoundRequests()
}

export function handleUnitAssignEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'UnitAssign' }>,
): void {
  const u = ev.unit
  const uTypeId = unitTypeToId(u.unitType)
  if (ev.source === 0x0b) {
    // D2Client.dll 0x6fb5d6e0: ignore missing unit; on hit sync predictor/camera and clear direction to 0.
    const controlled = host.world.getUnit(u.unitType, u.id)
    if (!controlled) {
      return
    }
    host.interpolator.removeEntity(uTypeId, u.id)
    if (uTypeId === 0) {
      host.syncAudioSkillPacks()
    }
    if (controlled.x !== 0 || controlled.y !== 0) {
      host.predictor.setPosition(controlled.x, controlled.y)
      host.camera.snapTo(controlled.x, controlled.y)
    }
    host.predictor.setDirection(0)
    return
  }
  const isLocalPlayer =
    Boolean(ev.isSelf) ||
    (uTypeId === 0 && host.world.selfId !== 0 && host.world.selfId === u.id)

  if (uTypeId === 0) {
    host.syncAudioSkillPacks()
  }
  if (isLocalPlayer) {
    if (u.x !== 0 || u.y !== 0) {
      host.predictor.setPosition(u.x, u.y)
      host.camera.snapTo(u.x, u.y)
    }
    if (u.direction !== undefined) {
      host.predictor.setDirection(u.direction)
    }
  } else if (uTypeId === 0 && (u.x !== 0 || u.y !== 0)) {
    const assignedUnit = host.world.getUnit(u.unitType, u.id)
    host.interpolator.spawnOrSnap({
      unitType: uTypeId,
      unitId: u.id,
      x: u.x,
      y: u.y,
      ...(u.classId !== undefined
        ? { classId: u.classId }
        : assignedUnit?.classId !== undefined
          ? { classId: assignedUnit.classId }
          : {}),
      ...(u.direction !== undefined ? { dir64: u.direction } : {}),
      ...(assignedUnit?.dead ? { dead: true } : {}),
    })
  }
  if (uTypeId === 2) {
    // S2C 0x51 (D2Client 0x6fb57400) builds a new object unit and runs its init 0x6fad5490,
    // which applies the EnvEffect day/night switch 0x6fad5280 with the client act's period.
    const objectUnit = host.world.getUnit(u.unitType, u.id)
    if (objectUnit === undefined) {
      // D2Client.dll 0x6FB575C0 returns NULL when 0x51 classId/mode is out of bounds; skip 0x6FAD5490 init.
      return
    }
    if (ENV_EFFECT_OBJECTS.has(objectUnit.classId) && !host.clientActLoaded) {
      // 0x6fad5294: the switch reads the period of `gpAct` (#11044 has no null check).
      host.handleUnexpectedDisconnect(
        `0x51 UnitAssign of EnvEffect object class ${String(objectUnit.classId)} before 0x03 LoadAct: its day/night switch reads the period of a null client act`,
      )
      return
    }
    if (
      !host.envEffects.onObjectCreated(
        objectUnit,
        host.environmentValue.period,
        performance.now(),
      )
    ) {
      // 0x6fad564e: without an EnvEffect switch, the init light is `Lit[mode]` of the packet mode.
      const objectRecord =
        Number.isInteger(objectUnit.classId) &&
        objectUnit.classId >= 0 &&
        objectUnit.classId < OBJECTS_TXT_113C.length
          ? OBJECTS_TXT_113C[objectUnit.classId]
          : undefined
      if (
        objectRecord &&
        Number.isInteger(objectUnit.mode) &&
        objectUnit.mode >= 0 &&
        objectUnit.mode < objectRecord.lit.length
      ) {
        setObjectLight(objectUnit, objectRecord, objectLitForMode(objectRecord, objectUnit.mode))
      }
    }
  }
}

export function handleUnitReassignEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'UnitReassign' }>,
  preReassignUnitKnown: boolean,
  preReassignDead: boolean,
  reassignWeatherArg: 0 | 1 | null,
): void {
  // D2Client.dll 0x6FB5F664: unknown unit -> return without touching predictor/camera/interpolator.
  if (!preReassignUnitKnown) return
  const evTypeId = unitTypeToId(ev.unitType)
  const isLocalPlayer =
    evTypeId === 0 && host.world.selfId !== 0 && ev.id === host.world.selfId
  if (isLocalPlayer) {
    // D2Client.dll 0x6FB57E40..0x6FB57E78: clear selectionLocked [0x6FBCC2F8] BEFORE dead guard!
    host.commandMapper.clearSelectionLock()
    if (!preReassignDead) {
      // 1.13c D2Client 0x6FB5F640 → 0x6FB57E20: `0x15` repositions the living player directly,
      // with no tolerance check whatever its flag byte, and drops the path.
      host.predictor.setPosition(ev.at.x, ev.at.y)
      host.camera.snapTo(ev.at.x, ev.at.y)
      host.world.recordSmoothingSnap('@player')
      host.world.recordSmoothingSnap(`player:${String(ev.id)}`)
      if (host.lastSyncedAreaId > 0) {
        host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
      }
      // 0x6fb58012: the weather 0x6fb31720 after the move (see `resolveReassignWeatherArg`).
      if (reassignWeatherArg !== null) host.weather.onLocalReassign(reassignWeatherArg)
    }
    // 0x6FB5F6EC `cmp esi,[0x6fbcbbfc]` (local player) → `[0x6FBC981C] = max(old, now + 3000)`
    // (0x6FB5F70B..0x6FB5F720).
    host.logicClock.suppressCatchUp(performance.now() + LOCAL_REASSIGN_NO_CATCH_UP_MS)
  } else if (evTypeId === 0 && !preReassignDead) {
    host.interpolator.spawnOrSnap({
      unitType: evTypeId,
      unitId: ev.id,
      x: ev.at.x,
      y: ev.at.y,
    })
    host.world.recordSmoothingSnap(`player:${String(ev.id)}`)
  } else if (!preReassignDead && evTypeId === 1) {
    host.world.recordSmoothingSnap(`monster:${String(ev.id)}`)
  }
}

export function handleProtocolSyncEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'ProtocolSync' }>,
  preSync0x16Pos: ReadonlyMap<string, { readonly x: number; readonly y: number }> | null,
): void {
  // S2C 0x16 UnitPositionUpdate (D2Client.dll 0x6fb5d9d0 -> 0x6fada1b0):
  // sync local player predictor (flag=0 drift check -> C2S 0x5F) and remote unit interpolator.
  if (ev.opcode === 0x16 && ev.entries) {
    for (const entry of ev.entries) {
      if (entry.x === 0 || entry.y === 0) continue
      const evTypeId = unitTypeToId(entry.unitType)
      if (evTypeId === 1) continue // Monsters already ran npcMotion.runDriftCheck0x6FADA1B0
      const unit = host.world.getUnit(entry.unitType, entry.id)
      if (!unit || unit.dead || (evTypeId === 0 && (unit.mode === 0 || unit.mode === 17))) {
        continue
      }
      if (evTypeId === 0 && host.world.selfId !== 0 && entry.id === host.world.selfId) {
        host.verifyLocalPlayerPosition(entry.x, entry.y, { kind: 'unit-update' })
      } else {
        const prev = preSync0x16Pos?.get(`${evTypeId}:${entry.id}`)
        const worldSnapped =
          prev !== undefined &&
          (prev.x !== unit.x || prev.y !== unit.y) &&
          unit.x === entry.x &&
          unit.y === entry.y
        const interp = host.interpolator.getEntityState(evTypeId, entry.id)
        const interpDrifted =
          interp !== null &&
          (Math.abs(entry.x - toSubTileInt(interp.x)) > 15 ||
            Math.abs(entry.y - toSubTileInt(interp.y)) > 15)
        if (worldSnapped || interpDrifted) {
          if (evTypeId === 0) {
            // D2Client.dll 0x6FADA1B0 -> 0x6FAC8E20: preserve active walk/run path on remote player drift snap.
            host.interpolator.snapPositionPreservingPath(evTypeId, entry.id, entry.x, entry.y)
          } else {
            host.interpolator.spawnOrSnap({
              unitType: evTypeId,
              unitId: entry.id,
              x: entry.x,
              y: entry.y,
            })
          }
        }
      }
    }
  }
}

export function handleWalkVerifyEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'WalkVerify' }>,
): void {
  // S2C 0x96 WalkVerify (D2Client.dll 0x6fb5d950 -> 0x6fb5c140):
  // writes STAT_STAMINA (in ClientWorld), verifies local player position via 0x6fada1b0
  // with flag=0 and target = ((u16)(x + vx), (u16)(y + vy)), and updates staminaExhausted.
  const selfUnit =
    host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
  if (!selfUnit) return
  const isDeadSelf = selfUnit.dead || selfUnit.mode === 0 || selfUnit.mode === 17
  if (!isDeadSelf && ev.x !== 0 && ev.y !== 0) {
    const prevSnap = host.predictor.getSnapshot()
    if (prevSnap.logicalX === 0 && prevSnap.logicalY === 0) {
      host.predictor.setPosition(ev.x, ev.y)
      host.camera.snapTo(ev.x, ev.y)
    } else {
      host.verifyLocalPlayerPosition(ev.x, ev.y, {
        kind: 'life-mana',
        vx: ev.vx,
        vy: ev.vy,
      })
    }
  }
  const self = host.world.self
  if (self.maxStamina > 0 || self.stats.has(10) || self.stats.has(11)) {
    host.predictor.setStaminaExhausted(self.stamina <= 0)
  }
}

export function handleStatSetEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'StatSet' }>,
): void {
  if (
    !ev.unit ||
    (unitTypeToId(ev.unit.unitType) === 0 &&
      host.world.selfId !== 0 &&
      ev.unit.id === host.world.selfId)
  ) {
    const self = host.world.self
    if (
      self.maxStamina > 0 ||
      self.stats.has(10) ||
      self.stats.has(11)
    ) {
      host.predictor.setStaminaExhausted(self.stamina <= 0)
    }
  }
}

export function handleLifeManaEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'LifeMana' }>,
  preLifeManaDead: boolean,
): void {
  const selfUnit =
    host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
  const isDeadSelf =
    preLifeManaDead ||
    Boolean(
      selfUnit &&
        (selfUnit.dead ||
          (selfUnit.flags & 0x10000) !== 0 ||
          selfUnit.mode === 0 ||
          selfUnit.mode === 17),
    )
  // D2Client.dll 0x6fb5ec73 (0x95) / 0x6fb5ed53 (0x18) -> 0x6fada1b0:
  // skip only when x == 0 || y == 0 or UNITFLAG_DEAD (never skip during movement skills;
  // 0x6fada1b0 never teleports local player — it only validates drift and sends C2S 0x5F).
  if (!isDeadSelf && ev.at && ev.at.x !== 0 && ev.at.y !== 0) {
    const prevSnap = host.predictor.getSnapshot()
    if (prevSnap.logicalX === 0 && prevSnap.logicalY === 0) {
      host.predictor.setPosition(ev.at.x, ev.at.y)
      host.camera.snapTo(ev.at.x, ev.at.y)
      host.world.recordSmoothingSnap('@player')
      if (host.world.selfId !== 0) {
        host.world.recordSmoothingSnap(`player:${String(host.world.selfId)}`)
      }
    } else {
      if (ev.vx === undefined || ev.vy === undefined) {
        throw new Error(
          'LifeMana has a position but no vx/vy motion vector (0x18/0x95/0x96 always carry both)',
        )
      }
      host.verifyLocalPlayerPosition(ev.at.x, ev.at.y, {
        kind: 'life-mana',
        vx: ev.vx,
        vy: ev.vy,
      })
    }
  }
  const self = host.world.self
  if (
    self.maxStamina > 0 ||
    self.stats.has(10) ||
    self.stats.has(11)
  ) {
    host.predictor.setStaminaExhausted(self.stamina <= 0)
  }
}

export function handleUnitMoveEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'UnitMove' }>,
  preMoveUnitPos: { readonly x: number; readonly y: number } | undefined,
): void {
  const rawMove: UnitMoveCompat = ev
  const evTypeId =
    typeof rawMove.unitType === 'number' ? rawMove.unitType : unitTypeToId(ev.unitType)
  if (evTypeId === 1) {
    // Monsters are driven by `this.world.npcMotion` (1.13c D2Client + D2Common DynamicPath).
    return
  }
  const evUnitId = Number(rawMove.id ?? rawMove.unitId ?? (evTypeId === 0 ? 1 : 0))
  const unit = host.world.getUnit(evTypeId as UnitType, evUnitId)
  const isWirePlayerMove = ev.source === 0x0f || ev.source === 0x10
  if (isWirePlayerMove && (!unit || evTypeId !== 0)) {
    return
  }
  if (
    isWirePlayerMove &&
    (host.world.deferUnitPackets113c || rawMove.deferToUnitQueue113c === true)
  ) {
    // Deferred onto the per-unit FIFO queue (unit+0xd8) in ClientWorld; wait until tick drain.
    return
  }
  if (
    isWirePlayerMove &&
    evTypeId === 0 &&
    ev.moveType !== undefined &&
    ev.moveType !== 0x00 &&
    ev.moveType !== 0x01 &&
    ev.moveType !== 0x17 &&
    ev.moveType !== 0x18
  ) {
    // Non-locomotion 0x0F / 0x10 command (e.g. 0x13 non-FHR hit): run flag=0 drift check on `from`
    // for local player without overwriting player mode or stopping movement on 0x13.
    if (
      host.world.selfId !== 0 &&
      evUnitId === host.world.selfId &&
      ev.from &&
      ev.from.x !== 0 &&
      ev.from.y !== 0 &&
      !unit?.dead &&
      unit !== undefined &&
      (unit.flags & 0x10000) === 0 &&
      unit.mode !== 0 &&
      unit.mode !== 17
    ) {
      host.verifyLocalPlayerPosition(ev.from.x, ev.from.y, { kind: 'unit-update' })
    }
    if (ev.moveType === 0x08 || ev.moveType === 0x09) {
      if (host.world.selfId !== 0 && evUnitId === host.world.selfId) {
        host.predictor.stop()
      } else {
        const isDeadMode = Boolean(unit?.dead) || unit?.mode === 0 || unit?.mode === 17
        if (isDeadMode) {
          host.interpolator.freezeEntityAt({ unitType: evTypeId, unitId: evUnitId })
        } else {
          host.interpolator.stopEntity({
            unitType: evTypeId,
            unitId: evUnitId,
            x: unit?.x ?? ev.from?.x ?? 0,
            y: unit?.y ?? ev.from?.y ?? 0,
          })
        }
      }
    }
    return
  }
  if (
    unit?.dead ||
    (isWirePlayerMove &&
      unit !== undefined &&
      ((unit.flags & 0x10000) !== 0 || unit.mode === 0 || unit.mode === 17))
  ) {
    return
  }
  const is0x10TargetCmd =
    ev.source === 0x10 &&
    evTypeId === 0 &&
    (ev.moveType === 0x00 || ev.moveType === 0x18)
  const is0x10TargetMissing =
    is0x10TargetCmd &&
    (ev.target === undefined ||
      (host.world.getUnit(ev.target.unitType, ev.target.id) === undefined &&
        !(
          unitTypeFromId(ev.target.unitType) === 'player' &&
          host.world.selfId !== 0 &&
          ev.target.id === host.world.selfId
        )))
  if (is0x10TargetMissing && unit && unit.moveMode === 'stop' && !unit.moving) {
    // D2Client.dll 0x6fac9963 / 0x6fac99a2 -> 0x6fada070 failed target lookup -> 0x6fac98fa (NU/TN):
    // preserve the L3 neutral fallback instead of overwriting mode back to WL/TW/RN or starting movement.
    const isLocal = host.world.selfId !== 0 && evUnitId === host.world.selfId
    const prevMode = unit.mode
    const inTown = host.isSubTileInTown(unit.x, unit.y)
    unit.mode = inTown ? 5 : 1
    if (isLocal) {
      if (
        ev.from &&
        ev.from.x !== 0 &&
        ev.from.y !== 0 &&
        (unit.flags & 0x10000) === 0 &&
        prevMode !== 0 &&
        prevMode !== 17
      ) {
        host.verifyLocalPlayerPosition(ev.from.x, ev.from.y, { kind: 'unit-update' })
      }
    } else {
      host.interpolator.stopEntity({
        unitType: evTypeId,
        unitId: evUnitId,
        x: unit.x,
        y: unit.y,
      })
    }
    return
  }
  const is0x10LocCmd =
    ev.source === 0x10 && (ev.moveType === 0x01 || ev.moveType === 0x17)
  const rawToX = Number(rawMove.to?.x ?? rawMove.targetX ?? rawMove.x ?? 0)
  const rawToY = Number(rawMove.to?.y ?? rawMove.targetY ?? rawMove.y ?? 0)
  let toX =
    unit?.targetX !== undefined && (rawToX === 0 || rawMove.target !== undefined || is0x10LocCmd)
      ? unit.targetX
      : rawToX
  let toY =
    unit?.targetY !== undefined && (rawToY === 0 || rawMove.target !== undefined || is0x10LocCmd)
      ? unit.targetY
      : rawToY
  const explicitFromX = rawMove.from?.x ?? rawMove.currentX ?? rawMove.x
  const explicitFromY = rawMove.from?.y ?? rawMove.currentY ?? rawMove.y
  const existingInterp = host.interpolator.getEntityState(evTypeId, evUnitId)
  const fromX =
    explicitFromX !== undefined
      ? Number(explicitFromX)
      : !existingInterp && preMoveUnitPos !== undefined
        ? preMoveUnitPos.x
        : undefined
  const fromY =
    explicitFromY !== undefined
      ? Number(explicitFromY)
      : !existingInterp && preMoveUnitPos !== undefined
        ? preMoveUnitPos.y
        : undefined

  if (
    !is0x10LocCmd &&
    ev.target &&
    ((rawToX === 0 && rawToY === 0) ||
      (ev.from !== undefined && rawToX === ev.from.x && rawToY === ev.from.y))
  ) {
    const targetPos = host.resolveTargetUnitWorldPos(ev.target.unitType, ev.target.id)
    if (targetPos) {
      toX = targetPos.x
      toY = targetPos.y
    }
    if (unit && (toX !== 0 || toY !== 0)) {
      unit.targetX = toX
      unit.targetY = toY
    }
  }
  const isLocalPlayer =
    evTypeId === 0 && (evUnitId === host.world.selfId || host.world.selfId === 0)
  const preOverwriteMode = unit?.mode
  if (unit && unit.unitType === 'player') {
    const posForTownX = ev.mode === 'stop' ? toX : Number(fromX ?? unit.x ?? toX)
    const posForTownY = ev.mode === 'stop' ? toY : Number(fromY ?? unit.y ?? toY)
    const inTown = host.isSubTileInTown(posForTownX, posForTownY)
    const isStaminaDepleted =
      isLocalPlayer &&
      (host.predictor.isStaminaExhausted() ||
        ((host.world.self.maxStamina > 0 ||
          host.world.self.stats.has(10) ||
          host.world.self.stats.has(11)) &&
          host.world.self.stamina <= 0))
    if (ev.mode === 'stop') {
      unit.mode = inTown ? 5 : 1
    } else if (ev.mode === 'run' && !isStaminaDepleted) {
      unit.mode = 3
    } else if (ev.mode === 'knockback') {
      unit.mode = 19
    } else {
      unit.mode = inTown ? 6 : 2
      if (isStaminaDepleted && unit.moveMode === 'run') {
        unit.moveMode = 'walk'
      }
    }
  }
  if (isLocalPlayer) {
    if (
      isWirePlayerMove &&
      ev.from &&
      ev.from.x !== 0 &&
      ev.from.y !== 0 &&
      ((unit?.flags ?? 0) & 0x10000) === 0 &&
      preOverwriteMode !== 0 &&
      preOverwriteMode !== 17
    ) {
      host.verifyLocalPlayerPosition(ev.from.x, ev.from.y, { kind: 'unit-update' })
    }
    if (ev.mode === 'stop') {
      host.verifyLocalPlayerPosition(toX, toY, { kind: 'player-stop' })
    }
  } else if (ev.mode === 'stop') {
    const motionState = host.interpolator.stopEntity({
      unitType: evTypeId,
      unitId: evUnitId,
      x: toX,
      y: toY,
    })
    if (unit) {
      unit.x = motionState.x
      unit.y = motionState.y
      unit.targetX = motionState.targetX
      unit.targetY = motionState.targetY
      unit.moving = motionState.moving
      if (motionState.moving && evTypeId === 0) {
        const unitInTown = host.isSubTileInTown(motionState.x, motionState.y)
        unit.mode = motionState.running ? 3 : unitInTown ? 6 : 2
        unit.moveMode = motionState.running ? 'run' : 'walk'
      } else {
        unit.moveMode = 'stop'
      }
      unit.targetUnit = undefined
      unit.syncTurnState(motionState.dir64, motionState.targetDir64, motionState.stepDir)
    }
  } else {
    const resolvedVelPct =
      ev.velocityPercent ??
      (evTypeId === 0 && unit
        ? host.world.resolvePlayerAnimSpeed(unit.mode, evUnitId).velocityPercent
        : undefined)
    const motionState = host.interpolator.startMove({
      unitType: evTypeId,
      unitId: evUnitId,
      classId: unit?.classId,
      ...(fromX !== undefined ? { currentX: fromX } : {}),
      ...(fromY !== undefined ? { currentY: fromY } : {}),
      targetX: toX,
      targetY: toY,
      running: ev.mode === 'run',
      ...(resolvedVelPct !== undefined ? { velocityPercent: resolvedVelPct } : {}),
      ...(ev.pathType !== undefined ? { pathType: ev.pathType } : {}),
    })
    if (unit) {
      unit.x = motionState.x
      unit.y = motionState.y
      unit.targetX = motionState.targetX
      unit.targetY = motionState.targetY
      unit.moving = motionState.moving
      unit.syncTurnState(motionState.dir64, motionState.targetDir64, motionState.stepDir)
    }
    const worldUnit = host.world.getUnit(ev.unitType, evUnitId)
    if (worldUnit && ev.target) {
      host.interpolator.setEntityTargetDirection(
        evTypeId,
        evUnitId,
        worldUnit.targetDirection,
        false,
      )
    }
  }
}

export function handleUnitModeEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'UnitMode' }>,
  preUnitModeDead: boolean,
): void {
  if (ev.eventCode !== undefined || ev.source === 0x0e) {
    // S2C 0x0E is queued on unit+0xd8 until the unit's 25 Hz tick (0x6fb5c630 / 0x6fb5bc20).
    return
  }
  const uType = unitTypeToId(ev.unitType)
  if (uType !== 0) {
    // Monsters are driven by `this.world.npcMotion`; objects/items/tiles are static.
    return
  }
  const uId = ev.id
  const unit = host.world.getUnit(ev.unitType, uId)
  if ((ev.source === 0x0c || ev.source === 0x0d) && !unit) {
    return
  }
  const isNoFhrHit = ev.rawCmd === 0x13 && ev.mode === undefined
  const isLocalPlayer =
    uType === 0 &&
    (ev.source === 0x0c || ev.source === 0x0d
      ? host.world.selfId !== 0 && uId === host.world.selfId
      : uId === host.world.selfId || host.world.selfId === 0)
  if (isLocalPlayer) {
    if (ev.mode === 0 || ev.mode === 17) {
      host.predictor.stop()
    }
    if (ev.source === 0x0d && ev.at && ev.at.x !== 0 && ev.at.y !== 0) {
      if (ev.rawCmd === 0x06 || ev.rawCmd === 0x12 || ev.rawCmd === 0x13) {
        host.verifyLocalPlayerPosition(ev.at.x, ev.at.y, { kind: 'player-stop' })
      } else if (ev.rawCmd === 0x08 || ev.rawCmd === 0x19) {
        host.verifyLocalPlayerPosition(ev.at.x, ev.at.y, { kind: 'unit-update' })
      } else if (ev.rawCmd === 0x07 && !unit?.dead && !preUnitModeDead) {
        // D2Client.dll 0x6FADA460: local player StopUnitAtCoords > 1 sub-tile -> WALK (0x01) catch-up.
        const pred = host.predictor.getSnapshot()
        if (
          Math.abs(toSubTileInt(ev.at.x) - toSubTileInt(pred.logicalX)) > 1 ||
          Math.abs(toSubTileInt(ev.at.y) - toSubTileInt(pred.logicalY)) > 1
        ) {
          const catchUpPath = host.commandMapper.computeLocalPath(ev.at.x, ev.at.y, false)
          if (catchUpPath.length > 0) {
            host.predictor.setPath(catchUpPath, false)
          } else {
            const hasMap =
              host.levelView != null ||
              host.mapService != null ||
              host.automapView.getLevelView() != null
            if (!hasMap) {
              host.predictor.setPath([{ x: ev.at.x, y: ev.at.y }], false)
            }
          }
        }
      }
    }
  } else if (isNoFhrHit) {
    // D2Client.dll 0x6fac9a0d..0x6fac9ac2: non-FHR hit does NOT stop remote player movement;
    // only snap interpolator if drift exceeded flag-1 threshold (10), preserving active waypoints (0x6FAC8E20).
    if (ev.at && ev.at.x !== 0 && ev.at.y !== 0) {
      const interp = host.interpolator.getEntityState(uType, uId)
      if (
        interp !== null &&
        (Math.abs(ev.at.x - Math.trunc(interp.x)) > 10 ||
          Math.abs(ev.at.y - Math.trunc(interp.y)) > 10)
      ) {
        host.interpolator.snapPositionPreservingPath(uType, uId, ev.at.x, ev.at.y)
      }
    }
  } else {
    const isDeadMode =
      Boolean(unit?.dead) ||
      (uType === 0 && (ev.mode === 0 || ev.mode === 17)) ||
      (uType !== 0 && ev.lifePct !== undefined && ev.lifePct <= 0)
    if (isDeadMode) {
      // D2Client.dll 0x6fac9c1b (0x0D cmd 0x09 DD) never touches position; cmd 0x08 (DT, 0x6fac9b8d)
      // already ran the flag-0 drift check (0x6fada1b0) into unit.x/y at L3.
      const useUnitPosFrom0x0D = ev.source === 0x0d && (ev.rawCmd === 0x09 || ev.rawCmd === 0x08)
      const usePacketAt =
        !useUnitPosFrom0x0D && ev.at !== undefined && (ev.at.x !== 0 || ev.at.y !== 0)
      const hasMotionState = host.interpolator.getEntityState(uType, uId) !== null
      const deathX = useUnitPosFrom0x0D
        ? unit?.x
        : usePacketAt
          ? ev.at!.x
          : hasMotionState
            ? undefined
            : unit?.x
      const deathY = useUnitPosFrom0x0D
        ? unit?.y
        : usePacketAt
          ? ev.at!.y
          : hasMotionState
            ? undefined
            : unit?.y
      const frozen = host.interpolator.freezeEntityAt({
        unitType: uType,
        unitId: uId,
        ...(deathX !== undefined ? { x: deathX } : {}),
        ...(deathY !== undefined ? { y: deathY } : {}),
      })
      if (unit) {
        unit.x = frozen.x
        unit.y = frozen.y
        unit.targetX = frozen.x
        unit.targetY = frozen.y
        unit.setDirection(frozen.dir64)
      }
    } else {
      host.interpolator.unfreezeEntity(uType, uId)
      // For 0x0D cmd 0x07 (NU/TN, 0x6fada460), let stopEntity smoothly finish the final sub-tile
      // to ev.at; for drift-checked cmds (0x06/0x12 flag=1, 0x19 flag=0), sync to L3's gated unit.x/y.
      const isDriftGated0x0D = ev.source === 0x0d && ev.rawCmd !== 0x07
      const stopX = isDriftGated0x0D
        ? unit?.x
        : ev.at && (ev.at.x !== 0 || ev.at.y !== 0)
          ? ev.at.x
          : unit?.x
      const stopY = isDriftGated0x0D
        ? unit?.y
        : ev.at && (ev.at.x !== 0 || ev.at.y !== 0)
          ? ev.at.y
          : unit?.y
      const isMovingMode =
        ev.mode === 2 || ev.mode === 3 || ev.mode === 6 || ev.mode === 19
      const skipNonMode0x0D = ev.source === 0x0d && ev.mode === undefined
      if (stopX !== undefined && stopY !== undefined && !isMovingMode && !skipNonMode0x0D) {
        const isNeutralStop = ev.mode === 1 || ev.mode === 5
        const isReviveSnap = isNeutralStop && preUnitModeDead
        const stopped = host.interpolator.stopEntity({
          unitType: uType,
          unitId: uId,
          x: stopX,
          y: stopY,
          ...(isNeutralStop && !isReviveSnap ? {} : { hardSnapThreshold: 0 }),
        })
        if (unit) {
          unit.x = stopped.x
          unit.y = stopped.y
          unit.targetX = stopped.targetX
          unit.targetY = stopped.targetY
          unit.moving = stopped.moving
          if (stopped.moving && uType === 0 && isNeutralStop) {
            // D2Client.dll 0x6FADA460: living remote player > 1 sub-tile dispatches RUN (0x17).
            unit.mode = 3
            unit.moveMode = 'run'
          } else {
            unit.moveMode = 'stop'
          }
          unit.targetUnit = undefined
          unit.syncTurnState(stopped.dir64, stopped.targetDir64, stopped.stepDir)
        }
      }
    }
  }
}

export function handleUnitRemoveEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'UnitRemove' }>,
  initialCancelNpcId: number | null,
  preRemoveStashClose: boolean,
): number | null {
  let cancelNpcId = initialCancelNpcId
  // D2Client.dll 0x6FB5CA40: if own roster merc was protected from removal, keep interpolator state intact.
  const unitStillPresent = host.world.getUnit(ev.unitType, ev.id) !== undefined
  if (!unitStillPresent) {
    host.interpolator.removeEntity(unitTypeToId(ev.unitType), ev.id)
  } else {
    cancelNpcId = null
  }
  if (cancelNpcId !== null) {
    host.hudModel.cancelNpcSession(cancelNpcId)
    if (host.hudManager.leftPanel === 'vendor') {
      host.hudManager.worldPanels.clearVendorShop()
      host.hudManager.hideLeftPanelFromWorld('vendor')
    }
  }
  if (preRemoveStashClose) {
    host.hudModel.closeStash()
    if (host.hudManager.leftPanel === 'stash') {
      host.hudManager.hideLeftPanelFromWorld('stash')
    }
  }
  return cancelNpcId
}

export function resolveTargetUnitWorldPos(
  host: Pick<SessionEventProcessorHost, 'world' | 'predictor' | 'interpolator'>,
  unitType: UnitType,
  unitId: number,
): { readonly x: number; readonly y: number } | null {
  const targetTypeId = unitTypeToId(unitType)
  const isTargetLocalPlayer =
    targetTypeId === 0 && (unitId === host.world.selfId || host.world.selfId === 0)
  if (isTargetLocalPlayer) {
    const predSnap = host.predictor.getSnapshot()
    if (predSnap.x !== 0 || predSnap.y !== 0) {
      return { x: predSnap.x, y: predSnap.y }
    }
    if (host.world.self.x !== 0 || host.world.self.y !== 0) {
      return { x: host.world.self.x, y: host.world.self.y }
    }
  } else if (targetTypeId !== 1) {
    const targetInterp = host.interpolator.getEntityState(targetTypeId, unitId)
    if (targetInterp && (targetInterp.x !== 0 || targetInterp.y !== 0)) {
      return { x: targetInterp.x, y: targetInterp.y }
    }
  }
  const targetUnit = host.world.getUnit(unitType, unitId)
  if (targetUnit && (targetUnit.x !== 0 || targetUnit.y !== 0)) {
    return { x: targetUnit.x, y: targetUnit.y }
  }
  return null
}

/**
 * Applies L2 movement/facing side effects for a non-triggered S2C `0x4C`/`0x4D` `SkillCast` event
 * (stopping local prediction and forwarding `unit.targetDirection` after L3 `applySkillCastToUnit`).
 * Called synchronously when `deferUnitPackets113c` is false, or from `ClientWorld.onQueuedUnitPacketDrained`
 * at the end of the unit's 25 Hz tick when deferred onto `unit.queuedPackets` (`unit+0xd8`, `0x6fb5c630`).
 */
export function applySkillCastSessionSideEffects(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'SkillCast' }>,
): void {
  const raw: SkillCastCompat = ev
  if (raw.triggered === true) return
  const actorType: UnitType =
    raw.caster?.unitType ??
    raw.actor?.unitType ??
    raw.unit?.unitType ??
    (raw.kind === 'monsterAttack' ? 1 : (raw.unitType ?? raw.attackerType ?? 0))
  const actorTypeId = unitTypeToId(actorType)
  if (actorTypeId === 3) return // 0x73 missile cast carries no actor locomotion change
  const skillId = Number(raw.skillId ?? raw.skill ?? raw.attackType ?? 0)
  if (!isSkillsTxtRow113c(skillId)) return
  const actorId = Number(
    raw.caster?.id ??
      raw.actor?.id ??
      raw.unit?.id ??
      raw.monsterId ??
      raw.unitId ??
      raw.attackerId ??
      (host.world.selfId || 1),
  )
  const unit = host.world.getUnit(actorType, actorId)
  if (!unit || unit.dead) return
  const isLocalPlayer =
    actorTypeId === 0 && (actorId === host.world.selfId || host.world.selfId === 0)
  if (isLocalPlayer) {
    host.predictor.stop()
    host.predictor.setTargetDirection(unit.targetDirection, false)
  } else if (actorTypeId === 0) {
    host.interpolator.setEntityTargetDirection(
      actorTypeId,
      actorId,
      unit.targetDirection,
      false,
    )
  }
}
