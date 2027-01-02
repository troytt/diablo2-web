/** Per-tick deferred interaction loop, melee chase, stamina/run state, and rate-limited command dispatch. */

import type { SubTilePoint } from '../../../common/path/pathfind.ts'
import { type ClientCommand, UNIT_TYPE_TO_ID } from '../../../netproto/index.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import {
  clickGate113c,
  TARGET_CORPSE_SKILL_IDS_113C,
  WARP_CLICK_COOLDOWN_MS_113C,
} from '../click-rules-113c.ts'
import type { CommandMapperContext, DispatchedCommandRecord } from './mapper-context.ts'
import { SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C, unitToRef } from './mapper-shared.ts'

function selfTickPosition(ctx: CommandMapperContext): { readonly x: number; readonly y: number } {
  return ctx.predictor?.getSnapshot() ?? ctx.world.self
}

export function distanceFromSelf(ctx: CommandMapperContext): (unit: ClientUnit) => number {
  const self = selfTickPosition(ctx)
  return (unit) => Math.hypot(unit.x - self.x, unit.y - self.y)
}

export function stepToward(ctx: CommandMapperContext, x: number, y: number, nowMs: number): void {
  const running = isCurrentlyRunning(ctx)
  ctx.predictor?.setPath([{ x, y }], running)
  ctx.sendCommand({ type: running ? 'RunToLocation' : 'WalkToLocation', x: Math.round(x), y: Math.round(y) }, nowMs)
}

export function centerCameraOnSelf(ctx: CommandMapperContext): void {
  ctx.syncCameraState()
}

/**
 * Advance periodic input state:
 * - Flushes any coalesced movement command when its 120ms cooldown expires.
 * - Completes deferred arrival pickup when player walks within <= 4 subtiles of a distant clicked item.
 * - Repeats held mouse actions at rate-limited intervals.
 */
export function tick(ctx: CommandMapperContext, nowMs = performance.now()): ClientCommand | null {
  ctx.syncHoverAfterPanelChange()
  ctx.tickTouchControls(nowMs)
  const flushed = ctx.rateLimiter.flushPendingMove(nowMs)
  if (flushed) {
    const predSnap = ctx.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : undefined
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : undefined
    ctx.world.noteOutgoingCommand?.(flushed, nowMs, selfX, selfY)
    ctx.sendCommand(flushed, nowMs)
    return flushed
  }

  // Check deferred melee chase arrival within 1.13c melee range (UNITS_IsInMeleeRange)
  ctx.checkPendingMeleeChaseArrival(nowMs)

  // Check deferred ground item pickup upon arrival within reach (<= 4 subtiles)
  if (ctx.pendingItemPickupId !== null) {
    const pendingItem = ctx.world.getUnit('item', ctx.pendingItemPickupId)
    if (
      !pendingItem ||
      pendingItem.selectableCleared ||
      (pendingItem.flags !== 0 && (pendingItem.flags & 0x02) === 0)
    ) {
      ctx.clearPendingItemPickup()
      if (ctx.lockedTargetUnit?.unitType === 'item' && ctx.lockedTargetUnit.id === pendingItem?.id) {
        ctx.lockedTargetUnit = null
        ctx.selectionLocked = false
      }
    } else {
      const predSnap = ctx.predictor?.getSnapshot()
      const selfX =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : ctx.world.self.x
      const selfY =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : ctx.world.self.y
      const dist = Math.hypot(pendingItem.x - selfX, pendingItem.y - selfY)
      if (dist <= 4) {
        const forceToInventory = ctx.pendingItemPickupToInventory
        const toCursor = !forceToInventory && ctx.hudManager?.rightPanel === 'inv'
        const hasCursorItem = Boolean(
          ctx.hudManager?.inventory?.cursorItem || ctx.world.containers.cursor,
        )
        if ((toCursor || forceToInventory) && hasCursorItem) {
          ctx.clearPendingItemPickup()
          return null
        }
        const record = ctx.dispatchRateLimited(
          {
            type: 'ItemPickup',
            itemId: pendingItem.id,
            toCursor,
          },
          nowMs,
        )
        if (record.rateLimit.allowed) {
          ctx.clearPendingItemPickup()
          return record.command
        }
      }
    }
  }

  // Check deferred UNIT_PLAYER (0) interaction upon arrival: 1.13c D2Client 0x6FADB090 -> 0x6FADAFB0 -> 0x6FAC9EF0
  if (ctx.pendingPlayerInteractId !== null) {
    const pendingPlayer = ctx.world.getUnit('player', ctx.pendingPlayerInteractId)
    if (!pendingPlayer || pendingPlayer.selectableCleared) {
      ctx.pendingPlayerInteractId = null
      if (ctx.lockedTargetUnit?.unitType === 'player') {
        ctx.lockedTargetUnit = null
        ctx.selectionLocked = false
      }
    } else {
      const predSnap = ctx.predictor?.getSnapshot()
      const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
      const selfX = hasPredPos ? predSnap!.x : ctx.world.self.x
      const selfY = hasPredPos ? predSnap!.y : ctx.world.self.y
      const inRangePred =
        ctx.isWithinInteractionMeleeRange(selfX, selfY, pendingPlayer, 'arrival') &&
        !ctx.isInteractionLosBlocked0x804(selfX, selfY, pendingPlayer.x, pendingPlayer.y, 2, 2)
      const inRangeServer =
        !inRangePred &&
        !predSnap?.moving &&
        (ctx.world.self.x !== 0 || ctx.world.self.y !== 0) &&
        ctx.isWithinInteractionMeleeRange(ctx.world.self.x, ctx.world.self.y, pendingPlayer, 'arrival') &&
        !ctx.isInteractionLosBlocked0x804(ctx.world.self.x, ctx.world.self.y, pendingPlayer.x, pendingPlayer.y, 2, 2)
      if (inRangePred || inRangeServer) {
        const ref = unitToRef(pendingPlayer)
        ctx.rateLimiter.clearPendingMove()
        ctx.predictor?.stop()
        ctx.predictor?.facePoint(pendingPlayer.x, pendingPlayer.y, false)
        const interactRecord = ctx.dispatchRateLimited({ type: 'Interact', target: ref }, nowMs)
        if (interactRecord.rateLimit.allowed) {
          ctx.pendingPlayerInteractId = null
          return interactRecord.command
        }
      } else if (predSnap && !predSnap.moving) {
        const d = Math.hypot(pendingPlayer.x - selfX, pendingPlayer.y - selfY)
        if (d <= 50 && nowMs - ctx.lastDeferredRechaseAtMs >= 280) {
          ctx.lastDeferredRechaseAtMs = nowMs
          const isRunning = isCurrentlyRunning(ctx)
          const path = ctx.computeLocalPath(pendingPlayer.x, pendingPlayer.y, isRunning, pendingPlayer)
          const moveRecord = ctx.dispatchRateLimited(
            { type: 'MoveToUnit', run: isRunning, target: unitToRef(pendingPlayer) },
            nowMs,
            path,
          )
          if (moveRecord.rateLimit.allowed) {
            return moveRecord.command
          }
        } else if (d > 50) {
          ctx.pendingPlayerInteractId = null
        }
      }
    }
  }

  // Check deferred NPC interaction upon arrival: 1.13c deferred interaction 0x6fadb090 -> 0x6fadaea0 (#10407 <= 2)
  if (ctx.pendingNpcInteractId !== null) {
    const pendingNpc = ctx.world.getUnit('monster', ctx.pendingNpcInteractId)
    if (
      !pendingNpc ||
      pendingNpc.lifePct <= 0 ||
      pendingNpc.mode === 0 ||
      pendingNpc.mode === 12 ||
      pendingNpc.selectableCleared
    ) {
      ctx.pendingNpcInteractId = null
      if (ctx.lockedTargetUnit?.unitType === 'monster') {
        ctx.lockedTargetUnit = null
        ctx.selectionLocked = false
      }
    } else {
      const predSnap = ctx.predictor?.getSnapshot()
      const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
      const selfX = hasPredPos ? predSnap!.x : ctx.world.self.x
      const selfY = hasPredPos ? predSnap!.y : ctx.world.self.y
      const arrivedViaPredictor = ctx.isWithinInteractionMeleeRange(selfX, selfY, pendingNpc, 'arrival')
      const arrivedViaServer =
        !arrivedViaPredictor &&
        !predSnap?.moving &&
        (ctx.world.self.x !== 0 || ctx.world.self.y !== 0) &&
        ctx.isWithinInteractionMeleeRange(ctx.world.self.x, ctx.world.self.y, pendingNpc, 'arrival')
      if (arrivedViaPredictor || arrivedViaServer) {
        const ref = unitToRef(pendingNpc)
        ctx.rateLimiter.clearPendingMove()
        ctx.predictor?.stop()
        if (!ctx.canSendMonsterInteract113c(pendingNpc.id, nowMs, false)) {
          ctx.predictor?.facePoint(pendingNpc.x, pendingNpc.y, false)
        } else {
          const interactRecord = ctx.dispatchRateLimited({ type: 'Interact', target: ref }, nowMs)
          if (interactRecord.rateLimit.allowed) {
            ctx.canSendMonsterInteract113c(pendingNpc.id, nowMs, true)
            ctx.pendingNpcInteractId = null
            return interactRecord.command
          }
        }
      } else if (predSnap && !predSnap.moving) {
        // 1.13c D2Client 0x6FADAF67..0x6FADAF82: target NPC moved out of arrival range after path end -> re-chase!
        const d = Math.hypot(pendingNpc.x - selfX, pendingNpc.y - selfY)
        if (d <= 50 && nowMs - ctx.lastDeferredRechaseAtMs >= 280) {
          ctx.lastDeferredRechaseAtMs = nowMs
          const isRunning = isCurrentlyRunning(ctx)
          const path = ctx.computeLocalPath(pendingNpc.x, pendingNpc.y, isRunning, pendingNpc)
          const moveRecord = ctx.dispatchRateLimited(
            { type: 'MoveToUnit', run: isRunning, target: unitToRef(pendingNpc) },
            nowMs,
            path,
          )
          if (moveRecord.rateLimit.allowed) {
            return moveRecord.command
          }
        } else if (d > 50) {
          ctx.pendingNpcInteractId = null
        }
      }
    }
  }

  // Check deferred object interaction (e.g. waypoint, shrine, chest, portal) upon arrival within melee contact range
  if (ctx.pendingObjectInteractId !== null) {
    const pendingObj = ctx.world.getUnit('object', ctx.pendingObjectInteractId)
    if (!pendingObj) {
      ctx.pendingObjectInteractId = null
    } else {
      const predSnap = ctx.predictor?.getSnapshot()
      const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
      const selfX = hasPredPos ? predSnap!.x : ctx.world.self.x
      const selfY = hasPredPos ? predSnap!.y : ctx.world.self.y
      const pendingObjSize = ctx.world.getUnitSizeX(pendingObj)
      const arrivedViaPredictor =
        ctx.isWithinInteractionMeleeRange(selfX, selfY, pendingObj) &&
        !ctx.isInteractionLosBlocked0x804(selfX, selfY, pendingObj.x, pendingObj.y, 2, pendingObjSize)
      const arrivedViaServer =
        !arrivedViaPredictor &&
        !predSnap?.moving &&
        (ctx.world.self.x !== 0 || ctx.world.self.y !== 0) &&
        ctx.isWithinInteractionMeleeRange(ctx.world.self.x, ctx.world.self.y, pendingObj) &&
        !ctx.isInteractionLosBlocked0x804(
          ctx.world.self.x,
          ctx.world.self.y,
          pendingObj.x,
          pendingObj.y,
          2,
          pendingObjSize,
        )
      if (arrivedViaPredictor || arrivedViaServer) {
        const npcInt = ctx.world.npcInteraction
        const wp = ctx.hudManager.worldPanels
        const activeOrificeId =
          (npcInt.unitType === 2 ? npcInt.npcId : null) ??
          wp?.activeNpcId ??
          npcInt.npcId ??
          null
        const isOrificeAlreadyOpenForUnit =
          Boolean(
            npcInt.window === 'orifice' ||
              npcInt.activeWindow === 'orifice' ||
              ctx.hudManager.leftPanel === 'orifice' ||
              wp?.activePanel === 'orifice',
          ) &&
          (pendingObj.classId === 152 ||
            (activeOrificeId !== null && pendingObj.id === activeOrificeId))
        if (isOrificeAlreadyOpenForUnit) {
          ctx.pendingObjectInteractId = null
          ctx.predictor?.stop()
          return null
        }
        if (!ctx.canOperateObject113c(pendingObj, nowMs, ctx.world)) {
          ctx.pendingObjectInteractId = null
          ctx.predictor?.stop()
          return null
        }
        ctx.pendingObjectInteractId = null
        const record = ctx.dispatchRateLimited(
          {
            type: 'Interact',
            target: unitToRef(pendingObj),
          },
          nowMs,
        )
        if (record.rateLimit.allowed) {
          ctx.predictor?.stop()
          return record.command
        }
        ctx.pendingObjectInteractId = pendingObj.id
      }
    }
  }

  // Check deferred warp (tile) interaction upon arrival: 1.13c D2Client 0x6fadb090 / 0x6facc41b (#10407 <= 4)
  if (ctx.pendingWarpInteractId !== null) {
    const pendingWarp = ctx.world.getUnit('tile', ctx.pendingWarpInteractId)
    if (
      !pendingWarp ||
      pendingWarp.selectableCleared ||
      (pendingWarp.flags !== 0 && (pendingWarp.flags & 0x02) === 0)
    ) {
      ctx.pendingWarpInteractId = null
      if (ctx.lockedTargetUnit?.unitType === 'tile') {
        ctx.lockedTargetUnit = null
        ctx.selectionLocked = false
      }
    } else {
      const predSnap = ctx.predictor?.getSnapshot()
      const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
      const selfX = hasPredPos ? predSnap!.x : ctx.world.self.x
      const selfY = hasPredPos ? predSnap!.y : ctx.world.self.y
      const arrivedViaPredictor = ctx.isWithinInteractionMeleeRange(selfX, selfY, pendingWarp)
      const arrivedViaServer =
        !arrivedViaPredictor &&
        !predSnap?.moving &&
        (ctx.world.self.x !== 0 || ctx.world.self.y !== 0) &&
        ctx.isWithinInteractionMeleeRange(ctx.world.self.x, ctx.world.self.y, pendingWarp)
      if (arrivedViaPredictor || arrivedViaServer) {
        ctx.pendingWarpInteractId = null
        const record = ctx.dispatchRateLimited(
          {
            type: 'Interact',
            target: {
              unitType: UNIT_TYPE_TO_ID.tile,
              id: pendingWarp.id,
            },
          },
          nowMs,
        )
        if (record.rateLimit.allowed) {
          ctx.nextWarpClickAllowedMs = nowMs + WARP_CLICK_COOLDOWN_MS_113C
          ctx.rateLimiter.clearPendingMove()
          ctx.predictor?.stop()
          return record.command
        }
        ctx.pendingWarpInteractId = pendingWarp.id
      }
    }
  }

  if (ctx.leftMouseDown && !ctx.isPointIntercepted(ctx.lastPointerX, ctx.lastPointerY)) {
    if (!ctx.dragInteractMode && (ctx.lockedPointerUnit?.unitType === 'item' || ctx.lockedPointerUnit?.unitType === 'object')) {
      return null
    }
    const leftSkillId =
      ctx.world.self?.leftSkill ||
      (ctx.hudModel ? ctx.hudModel.leftSkillId : ctx.hudManager.hotkeys.leftSkillId)
    if (ctx.isPlayerBusyCasting(nowMs, leftSkillId)) {
      return null
    }
    if (nowMs - ctx.lastHoldDispatchMs < 40) {
      return null
    }
    const liveSubtile = ctx.resolveLiveCursorSubtile(ctx.lastPointerX, ctx.lastPointerY)
    const hold = ctx.resolveLeftHoldAction(ctx.lastPointerX, ctx.lastPointerY, () =>
      ctx.selectionLocked ? ctx.resolveLockedHoldTarget113c(leftSkillId) : ctx.resolvePointerTarget(ctx.lastPointerX, ctx.lastPointerY).hoveredUnit,
    )
    if (hold === null) return null
    ctx.lastHoldDispatchMs = nowMs
    const record = ctx.triggerPrimaryWorldAction(
      liveSubtile.x,
      liveSubtile.y,
      hold.unit,
      nowMs,
      true,
    )
    return record?.rateLimit.allowed ? record.command : null
  }

  if (ctx.rightMouseDown && !ctx.isPointIntercepted(ctx.lastPointerX, ctx.lastPointerY)) {
    const rightSkillId =
      ctx.world.self?.rightSkill ||
      (ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId)
    if (ctx.isPlayerBusyCasting(nowMs, rightSkillId)) {
      return null
    }
    if (nowMs - ctx.lastHoldDispatchMs < 40) {
      return null
    }
    const liveSubtile = ctx.resolveLiveCursorSubtile(ctx.lastPointerX, ctx.lastPointerY)
    let holdUnit = ctx.selectionLocked
      ? ctx.resolveLockedHoldTarget113c(rightSkillId)
      : ctx.resolvePointerTarget(ctx.lastPointerX, ctx.lastPointerY).hoveredUnit
    const hasValidHoldTarget =
      holdUnit !== null &&
      (rightSkillId === 90
        ? holdUnit.unitType === 'item' && ctx.isValidSkillTargetUnit(holdUnit, 90)
        : ctx.isValidSkillTargetUnit(holdUnit, rightSkillId))
    if (!hasValidHoldTarget && TARGET_CORPSE_SKILL_IDS_113C.has(rightSkillId)) {
      holdUnit = ctx.findNearestValidCorpseForSkill(liveSubtile.x, liveSubtile.y, rightSkillId, ctx.world, 9, holdUnit)
    } else if (!hasValidHoldTarget && rightSkillId === 90) {
      holdUnit = ctx.findNearestValidMetalItemForIronGolem(liveSubtile.x, liveSubtile.y, ctx.world, 9, holdUnit)
    } else if (!hasValidHoldTarget && SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId)) {
      holdUnit = ctx.findNearestMonsterForTargetableOnlySkill(liveSubtile.x, liveSubtile.y, rightSkillId, ctx.world, 9, holdUnit)
    }
    const gate = clickGate113c({
      phase: 'hold',
      pressKind: ctx.pressKind,
      targetType: holdUnit ? holdUnit.unitType : null,
      selfMode: ctx.getSelfPlayerMode(),
    })
    if (!gate.pass) {
      return null
    }
    ctx.lastHoldDispatchMs = nowMs
    const record = ctx.triggerSecondaryWorldAction(
      liveSubtile.x,
      liveSubtile.y,
      holdUnit,
      nowMs,
      true,
    )
    return record?.rateLimit.allowed ? record.command : null
  }

  return null
}

/**
 * Check whether a pending melee chase has arrived within 1.13c `UNITS_IsInMeleeRange`
 * (`D2Common_10399`) and transition into the melee attack animation, or update the chase path
 * if the target unit moved.
 */
export function checkPendingMeleeChaseArrival(ctx: CommandMapperContext, nowMs = performance.now()): boolean {
  if (ctx.world.pendingMeleeAttack !== null) {
    const predSnap = ctx.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : ctx.world.self.x
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : ctx.world.self.y
    if (ctx.world.checkPendingMeleeAttack(nowMs, selfX, selfY)) {
      ctx.lastMeleeChaseTargetPos = null
      ctx.predictor?.stop()
      const selfUnit = ctx.world.getUnit('player', ctx.world.selfId || 1)
      if (selfUnit && ctx.predictor) {
        ctx.predictor.setTargetDirection(selfUnit.targetDirection, false)
      }
      ctx.flushPendingQuickCastRestore(nowMs)
      return true
    }
    if (ctx.world.pendingMeleeAttack !== null) {
      ctx.syncPendingMeleeChasePath()
    } else {
      ctx.lastMeleeChaseTargetPos = null
      ctx.flushPendingQuickCastRestore(nowMs)
    }
  } else if (ctx.lastMeleeChaseTargetPos !== null || ctx.pendingQuickCastRestoreSkillId !== null) {
    ctx.lastMeleeChaseTargetPos = null
    ctx.flushPendingQuickCastRestore(nowMs)
  }
  return false
}

/**
 * Synchronize local path prediction toward the pending melee chase target unit
 * when a melee attack was clicked out of range (`D2Game` `sub_6FC836D0` -> `sub_6FC82FB0`).
 */
export function syncPendingMeleeChasePath(ctx: CommandMapperContext): readonly SubTilePoint[] {
  const pending = ctx.world.pendingMeleeAttack
  if (!pending) {
    ctx.lastMeleeChaseTargetPos = null
    return []
  }
  const targetUnit = ctx.world.getUnit(pending.target.unitType, pending.target.id)
  if (!targetUnit) {
    ctx.lastMeleeChaseTargetPos = null
    return []
  }
  const targetX = Math.round(targetUnit.x)
  const targetY = Math.round(targetUnit.y)
  const snap = ctx.predictor?.getSnapshot()
  const isPredictorMoving = ctx.predictor ? Boolean(snap?.moving) : ctx.lastPath.length > 0
  const prev = ctx.lastMeleeChaseTargetPos
  if (
    !isPredictorMoving ||
    !prev ||
    prev.unitType !== pending.target.unitType ||
    prev.id !== pending.target.id ||
    Math.abs(targetX - prev.x) > 5 ||
    Math.abs(targetY - prev.y) > 5
  ) {
    ctx.lastMeleeChaseTargetPos = {
      unitType: pending.target.unitType,
      id: pending.target.id,
      x: targetX,
      y: targetY,
    }
    return ctx.startLocalPathPrediction(targetX, targetY, isCurrentlyRunning(ctx), targetUnit)
  }
  return ctx.lastPath
}

/**
 * 1.13c `D2Client.dll` (`ProcessClick` `0x6facbfd5..0x6facbfee`, `0x6faeae73`):
 * Checks `D2Common_GetUnitStat(pPlayer, STAT_STAMINA = 10, 0) == 0`.
 * Returns `true` when the local player's stamina has been initialized/tracked and is `<= 0`.
 */
export function isStaminaExhausted(ctx: CommandMapperContext): boolean {
  const self = ctx.world.self
  const hasSelfStamina =
    self.maxStamina > 0 || self.stats?.has(10) || self.stats?.has(11)
  if (hasSelfStamina) {
    return self.stamina <= 0
  }
  if (ctx.hudManager.maxStamina > 0) {
    return ctx.hudManager.stamina <= 0
  }
  if (ctx.predictor?.isStaminaExhausted()) {
    return true
  }
  return false
}

export function isCurrentlyRunning(ctx: CommandMapperContext): boolean {
  if (ctx.isStaminaExhausted()) {
    return false
  }
  return (
    (ctx.hudModel ? ctx.hudModel.isRunMode : ctx.hudManager.isRunning) ||
    ctx.runKeyHeld
  )
}

export function dispatchRateLimited(
  ctx: CommandMapperContext,
  command: ClientCommand,
  nowMs = performance.now(),
  path: readonly SubTilePoint[] = [],
): DispatchedCommandRecord {
  const rateLimit = ctx.rateLimiter.tryAcquire(command, nowMs, { freshPress: ctx.dispatchingFreshPress })
  if (rateLimit.allowed) {
    const predSnap = ctx.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : undefined
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : undefined
    if (
      command.type === 'Move' ||
      command.type === 'WalkToLocation' ||
      command.type === 'RunToLocation' ||
      command.type === 'MoveToUnit' ||
      command.type === 'WalkToTarget' ||
      command.type === 'RunToTarget' ||
      command.type === 'SkillAt' ||
      command.type === 'SkillOn' ||
      command.type === 'CastLeftSkillOnLocation' ||
      command.type === 'CastRightSkillOnLocation' ||
      command.type === 'CastLeftSkillOnTarget' ||
      command.type === 'CastRightSkillOnTarget' ||
      command.type === 'Interact' ||
      command.type === 'OperateObject' ||
      command.type === 'NpcInit' ||
      command.type === 'Resurrect'
    ) {
      ctx.world.noteOutgoingCommand(command, nowMs, selfX, selfY)
    }
    ctx.sendCommand(command, nowMs)
    if (ctx.predictor) {
      if (command.type === 'Move' || command.type === 'MoveToUnit') {
        ctx.commitLocalPath(path, Boolean(command.run))
      } else if (command.type === 'WalkToLocation' || command.type === 'WalkToTarget') {
        ctx.commitLocalPath(path, false)
      } else if (command.type === 'RunToLocation' || command.type === 'RunToTarget') {
        ctx.commitLocalPath(path, true)
      } else if (command.type === 'ItemPickup') {
        if (ctx.pendingItemPickupId === null) {
          ctx.predictor.stop()
        }
      } else if (command.type === 'SkillAt') {
        ctx.predictor.stop()
        ctx.predictor.facePoint(command.at.x, command.at.y, false)
      } else if (
        command.type === 'CastLeftSkillOnLocation' ||
        command.type === 'CastRightSkillOnLocation'
      ) {
        ctx.predictor.stop()
        ctx.predictor.facePoint(command.x, command.y, false)
      } else if (command.type === 'SkillOn') {
        if (ctx.world.pendingMeleeAttack !== null) {
          path = ctx.syncPendingMeleeChasePath()
        } else {
          ctx.predictor.stop()
          const targetUnit = ctx.world.getUnit(command.target.unitType, command.target.id)
          if (targetUnit) {
            ctx.predictor.facePoint(targetUnit.x, targetUnit.y, false)
          }
        }
      } else if (
        command.type === 'Interact' ||
        command.type === 'NpcInit'
      ) {
        const keepWalkingToObject =
          command.type === 'Interact' &&
          command.target.unitType === UNIT_TYPE_TO_ID.object &&
          ctx.pendingObjectInteractId === command.target.id
        if (!keepWalkingToObject) {
          ctx.predictor.stop()
        }
        const targetUnit = ctx.world.getUnit(command.target.unitType, command.target.id)
        if (targetUnit) {
          ctx.predictor.facePoint(targetUnit.x, targetUnit.y, false)
        }
      } else if (
        command.type === 'CastLeftSkillOnTarget' ||
        command.type === 'CastRightSkillOnTarget'
      ) {
        if (ctx.world.pendingMeleeAttack !== null) {
          path = ctx.syncPendingMeleeChasePath()
        } else {
          ctx.predictor.stop()
          const targetUnit = ctx.world.getUnit(command.unitKind, command.unitId)
          if (targetUnit) {
            ctx.predictor.facePoint(targetUnit.x, targetUnit.y, false)
          }
        }
      } else if (command.type === 'OperateObject') {
        ctx.predictor.stop()
        const targetUnit = ctx.world.getUnit('object', command.objectId)
        if (targetUnit) {
          ctx.predictor.facePoint(targetUnit.x, targetUnit.y, false)
        }
      }
    }
  }
  return {
    command,
    rateLimit,
    path,
  }
}
