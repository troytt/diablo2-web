/** Primary/secondary world action dispatch and 1.13c walk adjustment for `CommandMapper`. */

import { D2Common_10399_AtSubtiles, toSubTileInt } from '../../../common/path/index.ts'
import type { SubTilePoint } from '../../../common/path/pathfind.ts'
import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import { UNIT_TYPE_TO_ID, type UnitRef } from '../../../netproto/index.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import {
  HOLD_WALK_FRAME_WINDOW_113C,
  resolveSkillMessageFallback113c,
  shouldRightClickWalkH2h113c,
  TARGET_CORPSE_SKILL_IDS_113C,
  walkAdjust113c,
  type WalkAdjustResult113c,
  WARP_CLICK_COOLDOWN_MS_113C,
} from '../click-rules-113c.ts'
import type { CommandMapperContext, DispatchedCommandRecord } from './mapper-context.ts'
import {
  canRightSkillTargetObjectOrItem,
  SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C,
  unitToRef,
} from './mapper-shared.ts'

/**
 * Returns the local player's current animation mode (`[player+0x10]`), or `null` if no self unit exists.
 */
export function getSelfPlayerMode(ctx: CommandMapperContext): number | null {
  const selfUnit =
    ctx.world.selfId !== 0 ? ctx.world.getUnit('player', ctx.world.selfId) : undefined
  return selfUnit ? selfUnit.mode : null
}

/**
 * 1.13c D2Client `0x6fac86a0` walk-click adjust + 7-frame hold-walk gate on a single monotonic 25Hz clock.
 */
export function applyWalkAdjust113c(
  ctx: CommandMapperContext,
  selfX: number,
  selfY: number,
  clickX: number,
  clickY: number,
  run: boolean,
  phase: 'down' | 'hold',
  nowMs: number,
): WalkAdjustResult113c {
  const worldFrame = Math.trunc(ctx.world.frameCount ?? 0)
  const timeFrame = Math.floor((Number.isFinite(nowMs) ? nowMs : 0) / 40)
  const source: 'world' | 'time' = worldFrame > 0 ? 'world' : 'time'
  const frame = source === 'world' ? worldFrame : timeFrame
  if (ctx.walkClockSource !== 'none' && ctx.walkClockSource !== source) {
    ctx.lastWalkFrame = frame - HOLD_WALK_FRAME_WINDOW_113C
  }
  ctx.walkClockSource = source
  const selfMode = getSelfPlayerMode(ctx) ?? ctx.world.self?.mode ?? 1
  const result = walkAdjust113c({
    phase,
    run,
    playerX: Math.round(selfX),
    playerY: Math.round(selfY),
    clickX: Math.round(clickX),
    clickY: Math.round(clickY),
    selfIsPlayer: true,
    selfMode,
    frame,
    lastWalkFrame: ctx.lastWalkFrame,
  })
  if (result.accepted) {
    ctx.lastWalkFrame = result.lastWalkFrame
  }
  return result
}

/**
 * Execute primary (left-click) action at world subtile `(subtileX, subtileY)`.
 */
export function triggerPrimaryWorldAction(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  hoveredUnit: ClientUnit | null = null,
  nowMs = performance.now(),
  isHold = false,
  forceToInventory = false,
): DispatchedCommandRecord | null {
  const outer = ctx.dispatchingFreshPress
  ctx.dispatchingFreshPress = !isHold
  try {
    return runPrimaryWorldAction(ctx, subtileX, subtileY, hoveredUnit, nowMs, isHold, forceToInventory)
  } finally {
    ctx.dispatchingFreshPress = outer
  }
}

function runPrimaryWorldAction(ctx: CommandMapperContext, subtileX: number, subtileY: number, hoveredUnit: ClientUnit | null, nowMs: number, isHold: boolean, forceToInventory = false): DispatchedCommandRecord | null {
  const isRunning = ctx.isCurrentlyRunning()
  const rawLeftSkillId =
    ctx.world.self?.leftSkill || (ctx.hudModel ? ctx.hudModel.leftSkillId : ctx.hudManager.hotkeys.leftSkillId)
  // 1.13c D2Client 0x6FAC8F90 + 0x6FAC9030: AttackNoMana=1 falls back to skill 0 (Attack) and clears itemGuid (-1).
  const rawLeftItemGuid = ctx.world.self?.leftSkillItemId ?? 0xffffffff
  const leftFallback = resolveSkillMessageFallback113c(
    rawLeftSkillId,
    rawLeftItemGuid,
    ctx.hasEnoughManaForSkill(rawLeftSkillId, ctx.world),
  )
  const leftSkillId = leftFallback.skillId
  if (leftFallback.rewritten) {
    ctx.world.setPendingSkillFallback0x6FAC9030?.('left', leftSkillId, leftFallback.itemGuid)
  }
  const hoveredTargetInTown =
    hoveredUnit !== null && ctx.isUnitInTownArea113c(hoveredUnit, ctx.world)
  const canCastLeftSkillHere =
    (!ctx.isTownArea() && !hoveredTargetInTown) || isSkillAllowedInTown(leftSkillId)
  const predSnap = ctx.predictor?.getSnapshot()
  const selfX =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : ctx.world.self.x
  const selfY =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : ctx.world.self.y

  // 1.13c D2Client ProcessClick 0x6FACB844..0x6FACB8BE + 0x6FB01650: plain left-click (!this.shiftHeld) on
  // empty ground walks unconditionally; Shift+left-click snaps SearchEnemyNear=1 living-target skills (radius 9).
  if (
    ctx.shiftHeld &&
    canCastLeftSkillHere &&
    SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(leftSkillId) &&
    !(hoveredUnit !== null && ctx.isValidSkillTargetUnit(hoveredUnit, leftSkillId, ctx.world))
  ) {
    hoveredUnit =
      ctx.findNearestMonsterForTargetableOnlySkill(subtileX, subtileY, leftSkillId, ctx.world, 9, hoveredUnit) ??
      hoveredUnit
  }

  // Stand-still modifier (Shift): cast left skill on location/target instead of moving (when skill is allowed in current area)
  if (ctx.shiftHeld && canCastLeftSkillHere) {
    if (!ctx.isSkillWeaponUsable(leftSkillId)) {
      if (!isHold) {
        ctx.triggerImpossibleSpeech(nowMs, ctx.world)
      }
      return null
    }
    if (
      ctx.isPlayerBusyCasting(nowMs, leftSkillId) ||
      ctx.world.isSkillOnCooldown?.(leftSkillId, nowMs)
    ) {
      return null
    }
    if (!ctx.hasEnoughManaForSkill(leftSkillId, ctx.world)) {
      ctx.triggerNeedManaSpeech(nowMs, leftSkillId, ctx.world)
      return null
    }
    ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
    ctx.clearPendingItemPickup()
    ctx.pendingNpcInteractId = null
    ctx.pendingObjectInteractId = null
    ctx.pendingPlayerInteractId = null
    ctx.pendingWarpInteractId = null
    ctx.world.cancelPendingMeleeAttack()
    if (ctx.isValidSkillTargetUnit(hoveredUnit, leftSkillId)) {
      return ctx.dispatchRateLimited(
        {
          type: 'SkillOn',
          hand: 'left',
          target: unitToRef(hoveredUnit!),
          shift: true,
          hold: isHold,
        },
        nowMs,
      )
    }
    return ctx.dispatchRateLimited(
      {
        type: 'SkillAt',
        hand: 'left',
        at: { x: subtileX, y: subtileY },
        hold: isHold,
      },
      nowMs,
    )
  }

  // Unit interaction when clicking directly on an entity
  if (hoveredUnit) {
    if (hoveredUnit.unitType === 'item') {
      if (!ctx.canInterruptActiveSkill113c()) {
        return null
      }
      if (hoveredUnit.selectableCleared || (hoveredUnit.flags !== 0 && (hoveredUnit.flags & 0x02) === 0)) {
        return null
      }
      ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
      ctx.pendingNpcInteractId = null
      ctx.pendingObjectInteractId = null
      ctx.pendingPlayerInteractId = null
      ctx.pendingWarpInteractId = null
      ctx.world.cancelPendingMeleeAttack()
      const toCursor =
        !forceToInventory &&
        Boolean(
          ctx.hudManager.inventory?.visible ||
            ctx.hudManager.rightPanel === 'inv' ||
            (ctx.hudModel?.hudManager && (ctx.hudModel.hudManager.inventory?.visible || ctx.hudModel.hudManager.rightPanel === 'inv')),
        )
      const hasCursorItem = Boolean(
        ctx.hudManager?.inventory?.cursorItem || ctx.world.containers.cursor,
      )
      if ((toCursor || forceToInventory) && hasCursorItem) {
        ctx.clearPendingItemPickup()
        return null
      }
      const dist = D2Common_10399_AtSubtiles(
        toSubTileInt(hoveredUnit.x),
        toSubTileInt(hoveredUnit.y),
        0,
        toSubTileInt(selfX),
        toSubTileInt(selfY),
        2,
      )
      const itemLosBlocked = ctx.isInteractionLosBlocked0x804(
        selfX,
        selfY,
        hoveredUnit.x,
        hoveredUnit.y,
        2,
        0,
      )
      let path: readonly SubTilePoint[] = []
      if (dist > 4 || itemLosBlocked) {
        path = ctx.computeLocalPath(hoveredUnit.x, hoveredUnit.y, isRunning, hoveredUnit)
        ctx.pendingItemPickupId = hoveredUnit.id
        ctx.pendingItemPickupToInventory = forceToInventory
        ctx.sendCommand(
          {
            type: 'MoveToUnit',
            run: isRunning,
            target: unitToRef(hoveredUnit),
          },
          nowMs,
        )
        ctx.commitLocalPath(path, isRunning)
      } else {
        ctx.clearPendingItemPickup()
        ctx.predictor?.stop()
      }
      return ctx.dispatchRateLimited(
        {
          type: 'ItemPickup',
          itemId: hoveredUnit.id,
          toCursor,
        },
        nowMs,
        path,
      )
    }

    if (hoveredUnit.unitType === 'tile' || (hoveredUnit as { kind?: unknown }).kind === 'warp') {
      if (!ctx.canInterruptActiveSkill113c()) {
        return null
      }
      // 1.13c D2Client 0x6facaed0..0x6facafe7 (`UNIT_TILE = 5` warp branch):
      // 1) 500ms warp click cooldown (`[0x6fbc9828]`): ignore click without side effects when `nowMs < nextWarpClickAllowedMs`.
      if (nowMs < ctx.nextWarpClickAllowedMs) {
        return null
      }
      ctx.nextWarpClickAllowedMs = nowMs + WARP_CLICK_COOLDOWN_MS_113C
      ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
      ctx.clearPendingItemPickup()
      ctx.pendingNpcInteractId = null
      ctx.pendingObjectInteractId = null
      ctx.pendingPlayerInteractId = null
      ctx.world.cancelPendingMeleeAttack()
      const targetRef: UnitRef = {
        unitType: UNIT_TYPE_TO_ID.tile,
        id: hoveredUnit.id,
      }
      // 2) Range test `D2Common #10407(warp, player) <= 4` (`0x6facaee7..0x6facaeef`):
      //    - Outside range (`#10407 > 4`): walk/run via `MoveToUnit` (`0x02`/`0x04`) and queue deferred `0x13` (`0x6facaf0c`).
      //    - Within range (`#10407 <= 4`): stop movement and send `C2S 0x13 Interact` (`0x6facafbd..0x6facafd0`).
      const inRange = ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
      if (!inRange) {
        let path = ctx.computeLocalPath(hoveredUnit.x, hoveredUnit.y, isRunning, hoveredUnit)
        const endPt = path[path.length - 1]
        if (
          !endPt ||
          (path.length <= 1 && toSubTileInt(endPt.x) === toSubTileInt(selfX) && toSubTileInt(endPt.y) === toSubTileInt(selfY)) ||
          !ctx.isWithinInteractionMeleeRange(endPt.x, endPt.y, hoveredUnit)
        ) {
          const candidates: { x: number; y: number; distWarpSq: number; distSelfSq: number }[] = []
          const wx = toSubTileInt(hoveredUnit.x)
          const wy = toSubTileInt(hoveredUnit.y)
          for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
              if (dx === 0 && dy === 0) continue
              const cx = wx + dx
              const cy = wy + dy
              if (!ctx.isWithinInteractionMeleeRange(cx, cy, hoveredUnit)) continue
              candidates.push({
                x: cx,
                y: cy,
                distWarpSq: dx * dx + dy * dy,
                distSelfSq: (cx - selfX) * (cx - selfX) + (cy - selfY) * (cy - selfY),
              })
            }
          }
          candidates.sort((a, b) => a.distWarpSq - b.distWarpSq || a.distSelfSq - b.distSelfSq)
          for (const cand of candidates) {
            const candPath = ctx.computeLocalPath(cand.x, cand.y, isRunning)
            const candEnd = candPath[candPath.length - 1]
            if (
              candPath.length > 1 &&
              candEnd &&
              ctx.isWithinInteractionMeleeRange(candEnd.x, candEnd.y, hoveredUnit)
            ) {
              path = candPath
              break
            }
          }
        }
        ctx.pendingWarpInteractId = hoveredUnit.id
        return ctx.dispatchRateLimited(
          {
            type: 'MoveToUnit',
            run: isRunning,
            target: targetRef,
          },
          nowMs,
          path,
        )
      }
      ctx.pendingWarpInteractId = null
      ctx.rateLimiter.clearPendingMove()
      ctx.predictor?.stop()
      return ctx.dispatchRateLimited(
        {
          type: 'Interact',
          target: targetRef,
        },
        nowMs,
      )
    }

    ctx.clearPendingItemPickup()
    ctx.pendingNpcInteractId = null
    ctx.pendingPlayerInteractId = null
    ctx.pendingWarpInteractId = null

    if (hoveredUnit.unitType === 'object') {
      if (!ctx.canInterruptActiveSkill113c()) {
        return null
      }
      // 1.13c D2Client 0x6FACAB78..0x6FACAB8E: suppress Town Portal (classId 59 = 0x3B) clicks
      // while local player has STATE_JUSTPORTALED (102 = 0x66).
      const selfUnitObj =
        ctx.world.selfId !== 0 ? ctx.world.getUnit('player', ctx.world.selfId) : undefined
      if (
        hoveredUnit.classId === 59 &&
        (ctx.world.self.states.has(102) || selfUnitObj?.states.has(102))
      ) {
        return null
      }
      ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
      ctx.world.cancelPendingMeleeAttack()
      const inMeleeRange = ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
      const losBlocked =
        inMeleeRange &&
        ctx.isInteractionLosBlocked0x804(
          selfX,
          selfY,
          hoveredUnit.x,
          hoveredUnit.y,
          2,
          ctx.world.getUnitSizeX(hoveredUnit),
        )
      if (!inMeleeRange || losBlocked) {
        const path = ctx.computeLocalPath(hoveredUnit.x, hoveredUnit.y, isRunning, hoveredUnit)
        ctx.pendingObjectInteractId = hoveredUnit.id
        return ctx.dispatchRateLimited(
          {
            type: 'MoveToUnit',
            run: isRunning,
            target: unitToRef(hoveredUnit),
          },
          nowMs,
          path,
        )
      }
      ctx.pendingObjectInteractId = null
      ctx.predictor?.stop()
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
        (hoveredUnit.classId === 152 ||
          (activeOrificeId !== null && hoveredUnit.id === activeOrificeId))
      if (isOrificeAlreadyOpenForUnit) {
        return null
      }
      if (!ctx.canOperateObject113c(hoveredUnit, nowMs, ctx.world)) {
        return null
      }
      return ctx.dispatchRateLimited(
        {
          type: 'Interact',
          target: unitToRef(hoveredUnit),
        },
        nowMs,
      )
    }

    ctx.pendingObjectInteractId = null

    if (hoveredUnit.unitType === 'player') {
      if (canCastLeftSkillHere && ctx.isValidSkillTargetUnit(hoveredUnit, leftSkillId)) {
        if (!ctx.isSkillWeaponUsable(leftSkillId)) {
          if (!isHold) {
            ctx.triggerImpossibleSpeech(nowMs, ctx.world)
          }
          return null
        }
        if (
          ctx.isPlayerBusyCasting(nowMs, leftSkillId) ||
          ctx.world.isSkillOnCooldown?.(leftSkillId, nowMs)
        ) {
          return null
        }
        if (!ctx.hasEnoughManaForSkill(leftSkillId, ctx.world)) {
          ctx.triggerNeedManaSpeech(nowMs, leftSkillId, ctx.world)
          return null
        }
        ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        return ctx.dispatchRateLimited(
          {
            type: 'SkillOn',
            hand: 'left',
            target: unitToRef(hoveredUnit),
            shift: ctx.shiftHeld,
            hold: isHold,
          },
          nowMs,
        )
      }
      const partyMember = ctx.world.party?.get(hoveredUnit.id)
      const explicitlyFriendly =
        partyMember?.hostile === false ||
        (hoveredUnit as { hostile?: boolean | undefined }).hostile === false
      // A player body is not attackable: router 0x6facb7f0 -> interact handler 0x6facab20 / 0x6fac9ef0,
      // player case 0x6facadba sends C2S 0x13 (type 0, body/player GUID) when in range (#10407 <= 2 + 0x804 LOS),
      // else walks and queues deferred UNIT_PLAYER (0) interact on arrival (Issue #922 / 0x6FAC9EF0).
      if (
        ctx.isPlayerCorpseSelectable113c(hoveredUnit) ||
        ctx.isTownArea() ||
        (!explicitlyFriendly && leftSkillId === 0)
      ) {
        if (!ctx.canInterruptActiveSkill113c()) {
          return null
        }
        ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        ctx.world.cancelPendingMeleeAttack()
        const ref = unitToRef(hoveredUnit)
        // 1.13c D2Client 0x6FAC9EF0 / 0x6FACADD3: player interact uses D2Common #10407 <= 2 + 0x804 LOS clearance.
        const inPlayerRange =
          ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit, 'arrival') &&
          !ctx.isInteractionLosBlocked0x804(selfX, selfY, hoveredUnit.x, hoveredUnit.y, 2, 2)
        if (!inPlayerRange) {
          const path = ctx.computeLocalPath(hoveredUnit.x, hoveredUnit.y, isRunning, hoveredUnit)
          ctx.pendingPlayerInteractId = hoveredUnit.id
          ctx.lastDeferredRechaseAtMs = nowMs
          return ctx.dispatchRateLimited(
            {
              type: 'MoveToUnit',
              run: isRunning,
              target: ref,
            },
            nowMs,
            path,
          )
        }
        ctx.pendingPlayerInteractId = null
        ctx.rateLimiter.clearPendingMove()
        ctx.predictor?.stop()
        ctx.predictor?.facePoint(hoveredUnit.x, hoveredUnit.y, false)
        return ctx.dispatchRateLimited(
          {
            type: 'Interact',
            target: ref,
          },
          nowMs,
        )
      }
    }

    if (hoveredUnit.unitType === 'monster') {
      if (ctx.isTownOrInteractiveNpc(hoveredUnit)) {
        if (!ctx.canInterruptActiveSkill113c()) {
          return null
        }
        const activeNpcId =
          ctx.world.npcInteraction.unitType !== 2 ? ctx.world.npcInteraction.npcId : null
        const wp = ctx.hudManager.worldPanels as
          | { readonly npcMenu?: { readonly npcId?: number | null } | null }
          | undefined
        const isSameNpcActive =
          activeNpcId === hoveredUnit.id || wp?.npcMenu?.npcId === hoveredUnit.id
        if (isHold && isSameNpcActive) {
          return null
        }
        ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        ctx.world.cancelPendingMeleeAttack()
        const ref = unitToRef(hoveredUnit)
        const inMeleeRange = ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
        const dist = D2Common_10399_AtSubtiles(
          toSubTileInt(hoveredUnit.x),
          toSubTileInt(hoveredUnit.y),
          ctx.world.getUnitSizeX(hoveredUnit),
          toSubTileInt(selfX),
          toSubTileInt(selfY),
          2,
        )
        if (!inMeleeRange) {
          const path = ctx.computeLocalPath(hoveredUnit.x, hoveredUnit.y, isRunning, hoveredUnit)
          const moveRecord = ctx.dispatchRateLimited(
            {
              type: 'MoveToUnit',
              run: isRunning,
              target: ref,
            },
            nowMs,
            path,
          )
          if (dist <= 25) {
            ctx.sendCommand(
              {
                type: 'MakeEntityMove',
                target: ref,
                to: { x: Math.round(selfX), y: Math.round(selfY) },
              },
              nowMs,
            )
          }
          ctx.pendingNpcInteractId = hoveredUnit.id
          ctx.lastDeferredRechaseAtMs = nowMs
          return moveRecord
        }
        ctx.pendingNpcInteractId = null
        ctx.rateLimiter.clearPendingMove()
        ctx.predictor?.stop()
        if (!ctx.canSendMonsterInteract113c(hoveredUnit.id, nowMs, false)) {
          ctx.predictor?.facePoint(hoveredUnit.x, hoveredUnit.y, false)
          return null
        }
        if (dist <= 25) {
          ctx.sendCommand(
            {
              type: 'MakeEntityMove',
              target: ref,
              to: { x: Math.round(selfX), y: Math.round(selfY) },
            },
            nowMs,
          )
        }
        const interactRecord = ctx.dispatchRateLimited(
          {
            type: 'Interact',
            target: ref,
          },
          nowMs,
        )
        if (interactRecord.rateLimit.allowed) {
          ctx.canSendMonsterInteract113c(hoveredUnit.id, nowMs, true)
        }
        return interactRecord
      }

      if (canCastLeftSkillHere && ctx.isValidSkillTargetUnit(hoveredUnit, leftSkillId)) {
        // Hostile monster or valid corpse/pet skill target: attack/cast left skill on unit
        ctx.pendingNpcInteractId = null
        if (!ctx.isSkillWeaponUsable(leftSkillId)) {
          if (!isHold) {
            ctx.triggerImpossibleSpeech(nowMs, ctx.world)
          }
          return null
        }
        if (
          ctx.isPlayerBusyCasting(nowMs, leftSkillId) ||
          ctx.world.isSkillOnCooldown?.(leftSkillId, nowMs)
        ) {
          return null
        }
        if (!ctx.hasEnoughManaForSkill(leftSkillId, ctx.world)) {
          ctx.triggerNeedManaSpeech(nowMs, leftSkillId, ctx.world)
          return null
        }
        ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        if (hoveredUnit.unitType === 'monster') ctx.assists.engageMonster(hoveredUnit.id)
        return ctx.dispatchRateLimited(
          {
            type: 'SkillOn',
            hand: 'left',
            target: unitToRef(hoveredUnit),
            shift: ctx.shiftHeld,
            hold: isHold,
          },
          nowMs,
        )
      }
    }
  }

  // Ground walk / run (D2Client.dll 0x6FAD9F30: interrupt === 1 skills allow movement clicks to
  // interrupt; interrupt === 0 skills like Zeal/Whirlwind/Jab/Strafe block until NU/TN).
  if (!ctx.canInterruptActiveSkill113c()) {
    return null
  }
  const walkAdj = applyWalkAdjust113c(ctx, 
    selfX,
    selfY,
    subtileX,
    subtileY,
    isRunning,
    isHold ? 'hold' : 'down',
    nowMs,
  )
  if (!walkAdj.accepted) {
    return null
  }
  ctx.cancelActiveNpcOrStashForWorldAction(null, selfX, selfY, nowMs)
  ctx.clearPendingItemPickup()
  ctx.pendingNpcInteractId = null
  ctx.pendingObjectInteractId = null
  ctx.pendingPlayerInteractId = null
  ctx.pendingWarpInteractId = null
  ctx.world.cancelPendingMeleeAttack()
  ctx.flushPendingQuickCastRestore(nowMs)
  const path = ctx.computeLocalPath(walkAdj.x, walkAdj.y, isRunning)
  return ctx.dispatchRateLimited(
    {
      type: 'Move',
      run: isRunning,
      to: { x: walkAdj.x, y: walkAdj.y },
    },
    nowMs,
    path,
  )
}

/**
 * Execute secondary (right-click) skill action at world subtile `(subtileX, subtileY)`.
 */
export function triggerSecondaryWorldAction(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  hoveredUnit: ClientUnit | null = null,
  nowMs = performance.now(),
  isHold = false,
  /** Explicit skill id overriding the current right-hand slot read (Quick Cast, Issue #952). */
  overrideSkillId?: number | undefined,
): DispatchedCommandRecord | null {
  const rawRightSkillId =
    overrideSkillId ??
    (ctx.world.self?.rightSkill ||
      (ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId))
  // 1.13c D2Client 0x6FAC8F90 + 0x6FAC9030: AttackNoMana=1 falls back to basic Attack (0) and clears itemGuid (-1).
  const rawRightItemGuid = ctx.world.self?.rightSkillItemId ?? 0xffffffff
  const rightFallback = resolveSkillMessageFallback113c(
    rawRightSkillId,
    rawRightItemGuid,
    ctx.hasEnoughManaForSkill(rawRightSkillId, ctx.world),
  )
  const rightSkillId = rightFallback.skillId
  if (rightFallback.rewritten) {
    ctx.world.setPendingSkillFallback0x6FAC9030?.('right', rightSkillId, rightFallback.itemGuid)
  }
  if (rightSkillId > 0 && !ctx.isSkillSelectable113c(rightSkillId)) {
    return null
  }
  const rightTargetInTown =
    hoveredUnit !== null && ctx.isUnitInTownArea113c(hoveredUnit, ctx.world)
  if ((ctx.isTownArea() || rightTargetInTown) && !isSkillAllowedInTown(rightSkillId)) {
    if (!isHold) {
      ctx.triggerNotInTownSpeech(nowMs, rightSkillId, ctx.world)
    }
    return null
  }
  if (!ctx.isSkillWeaponUsable(rightSkillId)) {
    if (!isHold) {
      ctx.triggerImpossibleSpeech(nowMs, ctx.world)
    }
    return null
  }
  // 1.13c corpse skills (Skills.txt TargetCorpse=1: Raise Skeleton 70, Corpse Explosion 74,
  // Raise Skeletal Mage 80, Poison Explosion 83, Revive 95, Find Potion 131, Find Item 142,
  // Grim Ward 150) never cast on empty ground — if the cursor is near a valid corpse (or
  // another unit like a ground item / live monster overlaps the corpse), resolve the nearest
  // valid corpse within range (Issue #1010).
  if (
    TARGET_CORPSE_SKILL_IDS_113C.has(rightSkillId) &&
    !(hoveredUnit !== null && ctx.isValidSkillTargetUnit(hoveredUnit, rightSkillId, ctx.world))
  ) {
    hoveredUnit = ctx.findNearestValidCorpseForSkill(subtileX, subtileY, rightSkillId, ctx.world, 9, hoveredUnit)
    if (!hoveredUnit) {
      return null
    }
  }
  if (
    SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId) &&
    !(hoveredUnit !== null && ctx.isValidSkillTargetUnit(hoveredUnit, rightSkillId, ctx.world))
  ) {
    hoveredUnit =
      ctx.findNearestMonsterForTargetableOnlySkill(subtileX, subtileY, rightSkillId, ctx.world, 9, hoveredUnit) ??
      hoveredUnit
  }
  // 1.13c Iron Golem (#90, SearchEnemyNear=1, TargetItem=1, 0x6FB01741..0x6FB01766):
  // search nearby metallic ground items within radius 9 before failing.
  if (
    rightSkillId === 90 &&
    !(
      hoveredUnit !== null &&
      hoveredUnit.unitType === 'item' &&
      ctx.isValidSkillTargetUnit(hoveredUnit, rightSkillId, ctx.world)
    )
  ) {
    hoveredUnit = ctx.findNearestValidMetalItemForIronGolem(subtileX, subtileY, ctx.world, 9, hoveredUnit)
    if (!hoveredUnit) {
      return null
    }
  }
  if (ctx.isPlayerBusyCasting(nowMs, rightSkillId) || ctx.world.isSkillOnCooldown?.(rightSkillId, nowMs)) {
    return null
  }
  if (!ctx.hasEnoughManaForSkill(rightSkillId, ctx.world)) {
    ctx.triggerNeedManaSpeech(nowMs, rightSkillId, ctx.world)
    return null
  }
  const predSnap = ctx.predictor?.getSnapshot()
  const selfX =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : ctx.world.self.x
  const selfY =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : ctx.world.self.y
  ctx.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
  ctx.clearPendingItemPickup()
  ctx.pendingNpcInteractId = null
  ctx.pendingObjectInteractId = null
  ctx.pendingPlayerInteractId = null
  ctx.pendingWarpInteractId = null
  const isRightItemOrObject =
    hoveredUnit !== null &&
    (hoveredUnit.unitType === 'object' || hoveredUnit.unitType === 'item')
  // 1.13c D2Client 0x6FACBBC0 / 0x6FACBC40 right-click melee behavior (Issue #1298):
  // Without Shift held, a right-hand melee/h2h skill (e.g. Attack #0, Power Strike #14, Jab #10, Zeal #106)
  // does NOT swing in place on empty ground; it checks for a nearby valid monster within 2.5
  // sub-tiles to lock/chase, or else walks/runs to the clicked ground location.
  const isRightWalkH2h =
    shouldRightClickWalkH2h113c(rightSkillId, ctx.shiftHeld) ||
    (!ctx.shiftHeld &&
      typeof ctx.world.isSelfMeleeSkill === 'function' &&
      ctx.world.isSelfMeleeSkill(rightSkillId))
  if (
    isRightWalkH2h &&
    !(
      hoveredUnit !== null &&
      (ctx.isValidSkillTargetUnit(hoveredUnit, rightSkillId, ctx.world) ||
        (isRightItemOrObject && canRightSkillTargetObjectOrItem(rightSkillId)))
    )
  ) {
    const nearbyTarget =
      !isHold || !ctx.selectionLocked || ctx.pressKind !== 1
        ? ctx.findNearestValidMeleeTarget(subtileX, subtileY, rightSkillId, ctx.world, 2.5)
        : null
    if (nearbyTarget) {
      hoveredUnit = nearbyTarget
    } else {
      const isRunning = ctx.isCurrentlyRunning()
      const walkAdj = applyWalkAdjust113c(ctx, 
        selfX,
        selfY,
        subtileX,
        subtileY,
        isRunning,
        isHold ? 'hold' : 'down',
        nowMs,
      )
      if (!walkAdj.accepted) {
        return null
      }
      ctx.world.cancelPendingMeleeAttack()
      ctx.flushPendingQuickCastRestore(nowMs)
      const path = ctx.computeLocalPath(walkAdj.x, walkAdj.y, isRunning)
      return ctx.dispatchRateLimited(
        {
          type: 'Move',
          run: isRunning,
          to: { x: walkAdj.x, y: walkAdj.y },
        },
        nowMs,
        path,
      )
    }
  }
  if (
    hoveredUnit &&
    (ctx.isValidSkillTargetUnit(hoveredUnit, rightSkillId) ||
      (isRightItemOrObject && canRightSkillTargetObjectOrItem(rightSkillId)))
  ) {
    return ctx.dispatchRateLimited(
      {
        type: 'SkillOn',
        hand: 'right',
        target: unitToRef(hoveredUnit),
        shift: ctx.shiftHeld,
        hold: isHold,
      },
      nowMs,
    )
  }

  const targetAt =
    isRightItemOrObject && hoveredUnit && canRightSkillTargetObjectOrItem(rightSkillId)
      ? { x: Math.round(hoveredUnit.x), y: Math.round(hoveredUnit.y) }
      : { x: subtileX, y: subtileY }
  ctx.world.cancelPendingMeleeAttack()
  ctx.flushPendingQuickCastRestore(nowMs)
  return ctx.dispatchRateLimited(
    {
      type: 'SkillAt',
      hand: 'right',
      at: targetAt,
      hold: isHold,
    },
    nowMs,
  )
}
