/** Active NPC/stash/waypoint cancellation and quick-cast helpers for `CommandMapper`. */

import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import { ClickButtonId, type ClientCommand, type Hand, UNIT_TYPE_TO_ID } from '../../../netproto/index.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import type { CommandMapperContext } from './mapper-context.ts'

// ─── World Action Execution ──────────────────────────────────

/**
 * 1.13c `D2Client.dll` (`0x6faf7b20` `NPC_Cancel` / `0x6fb09ed0` `UI_CloseStash` -> `0x4F 0x12`):
 * Any world-space action (ground movement, item pickup, warp, casting, or clicking a different
 * entity) cancels an active NPC session (`C2S 0x30 NpcCancel`) or closes an open Stash (`C2S 0x4F 0x12`).
 */
export function cancelActiveNpcOrStashForWorldAction(
  ctx: CommandMapperContext,
  hoveredUnit: ClientUnit | null,
  selfX: number,
  selfY: number,
  nowMs: number,
): void {
  const npcInt = (ctx.world.npcInteraction ?? {}) as typeof ctx.world.npcInteraction
  const wp = ctx.hudManager.worldPanels
  const activeNpcId =
    (npcInt.unitType !== 2 ? (npcInt.npcId ?? null) : null) ??
    wp?.npcMenu?.npcUnitId ??
    wp?.npcMenu?.npcId ??
    (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0
      ? wp.npcSpeech.npcId
      : null) ??
    (ctx.hudManager.leftPanel === 'vendor' ? wp?.vendorNpcId : null) ??
    (ctx.hudManager.leftPanel === 'hire' ||
    ctx.hudManager.leftPanel === 'imbue' ||
    ctx.hudManager.leftPanel === 'add_sockets' ||
    ctx.hudManager.leftPanel === 'personalize'
      ? wp?.activeNpcId
      : null) ??
    null
  const hasActiveNpcUi =
    (npcInt.unitType !== 2 && (npcInt.npcId ?? null) !== null) ||
    Boolean(wp?.npcMenu) ||
    (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0) ||
    ctx.hudManager.leftPanel === 'vendor' ||
    ctx.hudManager.leftPanel === 'hire' ||
    ctx.hudManager.leftPanel === 'imbue' ||
    ctx.hudManager.leftPanel === 'add_sockets' ||
    ctx.hudManager.leftPanel === 'personalize'

  if (hasActiveNpcUi) {
    const clickingSameNpcInRange =
      hoveredUnit !== null &&
      hoveredUnit.unitType === 'monster' &&
      activeNpcId !== null &&
      hoveredUnit.id === activeNpcId &&
      ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
    if (!clickingSameNpcInRange) {
      if (ctx.hudModel) {
        ctx.hudModel.cancelNpcSession(activeNpcId ?? undefined)
        if (ctx.hudManager.leftPanel === 'vendor') {
          wp?.clearVendorShop?.()
          ctx.hudManager.hideLeftPanelFromWorld('vendor')
        }
      } else {
        if (activeNpcId !== null && activeNpcId > 0) {
          const cancelCmd: ClientCommand = {
            type: 'NpcCancel',
            target: { unitType: UNIT_TYPE_TO_ID.monster, id: activeNpcId },
          }
          ctx.world.noteOutgoingCommand(cancelCmd, nowMs)
          ctx.sendCommand(cancelCmd, nowMs)
        }
        if (wp) {
          wp.npcMenu = null
          if (wp.npcSpeech && (activeNpcId === null || wp.npcSpeech.npcId === activeNpcId)) {
            wp.npcSpeech = null
          }
        }
        if (ctx.hudManager.leftPanel === 'vendor') {
          wp?.clearVendorShop?.()
          ctx.hudManager.hideLeftPanelFromWorld('vendor')
        } else if (
          ctx.hudManager.leftPanel === 'hire' ||
          ctx.hudManager.leftPanel === 'imbue' ||
          ctx.hudManager.leftPanel === 'add_sockets' ||
          ctx.hudManager.leftPanel === 'personalize'
        ) {
          ctx.hudManager.leftPanel = 'none'
          if (wp) wp.activePanel = 'none'
          if (ctx.hudManager.rightPanel === 'inv') {
            ctx.hudManager.rightPanel = 'none'
            ctx.hudManager.inventory.visible = false
          }
          ctx.hudManager.syncPublishedState()
        }
      }
    }
  }

  const isStashOpen = Boolean(npcInt.stashOpen || ctx.hudManager.leftPanel === 'stash')
  if (isStashOpen) {
    const clickingStashInRange =
      hoveredUnit !== null &&
      hoveredUnit.unitType === 'object' &&
      hoveredUnit.classId === 267 &&
      ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
    if (!clickingStashInRange) {
      if (ctx.hudModel) {
        ctx.hudModel.closeStash()
        if (ctx.hudManager.leftPanel === 'stash') {
          ctx.hudManager.hideLeftPanelFromWorld('stash')
        }
      } else {
        const closeCmd: ClientCommand = {
          type: 'ClickButton',
          buttonId: ClickButtonId.CloseStash,
          amount: 0,
        }
        ctx.world.noteOutgoingCommand(closeCmd, nowMs)
        ctx.sendCommand(closeCmd, nowMs)
        ctx.hudManager.hideLeftPanelFromWorld('stash')
      }
    }
  }

  const isCubeOpen = Boolean(npcInt.cubeOpen || ctx.hudManager.leftPanel === 'cube')
  if (isCubeOpen) {
    if (ctx.hudModel) {
      ctx.hudModel.closeCube()
      if (ctx.hudManager.leftPanel === 'cube') {
        ctx.hudManager.hideLeftPanelFromWorld('cube')
      }
    } else {
      const closeCmd: ClientCommand = {
        type: 'ClickButton',
        buttonId: ClickButtonId.CloseCube,
        amount: 0,
      }
      ctx.world.noteOutgoingCommand(closeCmd, nowMs)
      ctx.sendCommand(closeCmd, nowMs)
      ctx.hudManager.hideLeftPanelFromWorld('cube')
    }
  }

  // D2Client.dll 0x6FB5A4E0..0x6FB5A6D7 (`WaypointUI_OnLButtonDown` -> `0x6FB5A380` `WaypointUI_Close`):
  // Clicking in the world (`mouseX > screenWidth / 2`) while `UI_WAYPOINT` (`0x14`) is open closes the
  // Waypoint UI and sends `C2S 0x49 { waypointGUID, 0 }` BEFORE forwarding the click to the world so
  // `D2Game.dll` (`0x6FC8E930`) clears `pPlayer->bInteract = 0` (`+0x6C`) while the player is still in
  // range of the waypoint (`distSq <= 51` at `0x6FCECB50`), allowing subsequent `0x13` object interactions
  // (Town Portal / Waypoint / Chest) to succeed.
  const activeWaypointId =
    (ctx.hudModel ? (ctx.hudModel.activeWaypointUnitId ?? null) : null) ??
    ctx.world.waypointUnitId ??
    null
  const isWaypointOpen = Boolean(
    ctx.world.waypointOpen ||
      ctx.hudManager.leftPanel === 'waypoint' ||
      wp?.activePanel === 'waypoint' ||
      (ctx.hudModel && !ctx.hudModel.waypointPacketSent && activeWaypointId !== null),
  )
  if (isWaypointOpen) {
    if (ctx.hudModel) {
      ctx.hudModel.closeWaypoint()
      if (ctx.hudManager.leftPanel === 'waypoint') {
        ctx.hudManager.hideLeftPanelFromWorld('waypoint')
      }
    } else {
      if (activeWaypointId !== null && activeWaypointId > 0) {
        const closeCmd: ClientCommand = {
          type: 'WaypointGo',
          waypointId: activeWaypointId,
          destAreaId: 0,
        }
        ctx.world.noteOutgoingCommand(closeCmd, nowMs)
        ctx.sendCommand(closeCmd, nowMs)
      }
      ctx.world.clearWaypointInteraction?.()
      ctx.hudManager.hideLeftPanelFromWorld('waypoint')
    }
    if (wp && wp.activePanel === 'waypoint') {
      wp.activePanel = 'none'
    }
  }

  const isOrificeOpen = Boolean(
    npcInt.window === 'orifice' ||
      npcInt.activeWindow === 'orifice' ||
      ctx.hudManager.leftPanel === 'orifice' ||
      wp?.activePanel === 'orifice',
  )
  if (isOrificeOpen) {
    const activeOrificeId =
      (npcInt.unitType === 2 ? npcInt.npcId : null) ??
      wp?.activeNpcId ??
      npcInt.npcId ??
      null
    const clickingOrificeInRange =
      hoveredUnit !== null &&
      hoveredUnit.unitType === 'object' &&
      (hoveredUnit.classId === 152 ||
        (activeOrificeId !== null && hoveredUnit.id === activeOrificeId)) &&
      ctx.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
    if (!clickingOrificeInRange) {
      if (ctx.hudModel) {
        ctx.hudModel.closeHoradricOrifice(activeOrificeId ?? undefined)
        if (ctx.hudManager.leftPanel === 'orifice') {
          ctx.hudManager.hideLeftPanelFromWorld('orifice')
        }
      } else {
        if (wp?.questRewardItem) {
          if (!ctx.hudManager.inventory.cursorItem) {
            ctx.hudManager.inventory.cursorItem = wp.questRewardItem
          } else {
            ctx.hudManager.inventory.autoPlaceInGrid(wp.questRewardItem)
          }
          wp.questRewardItem = null
        }
        if (wp) {
          wp.hoveredQuestRewardItem = null
          wp.activeNpcId = null
        }
        if (activeOrificeId !== null && activeOrificeId > 0) {
          const closeCmd: ClientCommand = {
            type: 'StaffInOrifice',
            orificeObjectId: activeOrificeId >>> 0,
            staffItemId: 0,
            state: 2,
            playerUnitId: (ctx.world.selfId || 0xffffffff) >>> 0,
          }
          ctx.world.noteOutgoingCommand(closeCmd, nowMs)
          ctx.sendCommand(closeCmd, nowMs)
        }
        ctx.hudManager.hideLeftPanelFromWorld('orifice')
      }
    }
  } else if (npcInt.unitType === 2 && (npcInt.npcId ?? null) !== null) {
    const objId = npcInt.npcId!
    const clickingSameObject =
      hoveredUnit !== null &&
      hoveredUnit.unitType === 'object' &&
      hoveredUnit.id === objId
    if (!clickingSameObject) {
      if (typeof wp?.closeNpcSpeech === 'function') {
        wp.closeNpcSpeech()
      } else if (wp) {
        wp.npcSpeech = null
        wp.onCloseNpcSpeech?.()
      }
      ctx.world.clearObjectNpcInteraction?.(objId)
    }
  }
}

/**
 * NOT 1.13c: Quick Cast (Issue #952, PD2/D2R parity) — cast `skillId` immediately at the
 * live cursor without permanently changing the right-hand skill selection.
 *
 * The 1.13c wire protocol carries no skill id on the cast packets (0x05..0x11): the server
 * casts whatever skill is currently selected on the hand. Quick Cast therefore issues the
 * PD2 atomic sequence — `SelectSkill (0x3C)` → `SkillAt`/`SkillOn` at the cursor →
 * `SelectSkill` restore — queued back-to-back on the same ordered channel so the server
 * executes select → cast → restore; the `0x23` acks converge the HUD back to the original
 * selection. The 1.13c shared-slot identical-packet dedupe (0x6fac4415) never fires because
 * the interleaved three-command sequence contains no adjacent byte-identical repeats.
 *
 * Mirrors the right-click gates of `triggerSecondaryWorldAction` (town skill restriction,
 * cast-lock, cooldown). Returns `true` when a cast command was dispatched.
 */
export function quickCastSkillAtCursor(
  ctx: CommandMapperContext,
  skillId: number,
  options?: { readonly itemId?: number | undefined },
  nowMs = performance.now(),
): boolean {
  if (!Number.isInteger(skillId) || skillId <= 0) return false
  const itemId = options?.itemId ?? 0xffffffff
  if (!ctx.isSkillSelectable113c(skillId, itemId)) return false
  if (ctx.hudManager.goldDialog) return false
  // Pre-gate before the swap so a blocked cast never emits the SelectSkill round-trip.
  const quickTarget =
    typeof ctx.world.getUnitsByType === 'function'
      ? ctx.resolvePointerTarget(ctx.lastPointerX, ctx.lastPointerY)
      : null
  const quickTargetInTown =
    quickTarget?.hoveredUnit !== null &&
    quickTarget?.hoveredUnit !== undefined &&
    ctx.isUnitInTownArea113c(quickTarget.hoveredUnit, ctx.world)
  if ((ctx.isTownArea() || quickTargetInTown) && !isSkillAllowedInTown(skillId)) {
    ctx.triggerNotInTownSpeech(nowMs, skillId, ctx.world)
    return false
  }
  if (!ctx.isSkillWeaponUsable(skillId)) {
    ctx.triggerImpossibleSpeech(nowMs, ctx.world)
    return false
  }
  if (ctx.isPlayerBusyCasting(nowMs, skillId) || ctx.world.isSkillOnCooldown?.(skillId, nowMs)) {
    return false
  }
  if (itemId === 0xffffffff && !ctx.hasEnoughManaForSkill(skillId, ctx.world, itemId)) {
    ctx.triggerNeedManaSpeech(nowMs, skillId, ctx.world)
    return false
  }
  const originalRaw =
    ctx.pendingQuickCastRestoreSkillId ??
    (ctx.world.self?.rightSkill ||
      (ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId))
  const originalSkillId = originalRaw > 0 ? originalRaw : null
  if (originalSkillId === skillId) {
    // Already selected: vanilla right-click path, no swap and no restore.
    const target = ctx.resolvePointerTarget(ctx.lastPointerX, ctx.lastPointerY)
    return (
      ctx.triggerSecondaryWorldAction(
        target.subtileX,
        target.subtileY,
        target.hoveredUnit,
        nowMs,
        false,
      ) !== null
    )
  }
  dispatchSkillSelectForQuickCast(ctx, 'right', skillId, itemId, nowMs)
  const target = ctx.resolvePointerTarget(ctx.lastPointerX, ctx.lastPointerY)
  const dispatched = ctx.triggerSecondaryWorldAction(
    target.subtileX,
    target.subtileY,
    target.hoveredUnit,
    nowMs,
    false,
    skillId,
  )
  if (originalSkillId !== null) {
    const hasPendingMeleeChase =
      dispatched?.command.type === 'SkillOn' &&
      typeof ctx.world.isSelfMeleeSkill === 'function' &&
      ctx.world.isSelfMeleeSkill(skillId) &&
      Boolean(ctx.world.pendingMeleeAttack)
    if (hasPendingMeleeChase) {
      // Defer restoring the original right-hand skill until the pending melee chase
      // arrives within melee range and executes the swing (or is cancelled) (Issue #1298).
      ctx.pendingQuickCastRestoreSkillId = originalSkillId
    } else {
      ctx.pendingQuickCastRestoreSkillId = null
      // Item-granted originals (charged items) restore as class skills (0xffffffff); the 0x23
      // ack re-asserts the authoritative assignment. v1 limitation.
      dispatchSkillSelectForQuickCast(ctx, 'right', originalSkillId, 0xffffffff, nowMs)
    }
  }
  return dispatched !== null
}

export function flushPendingQuickCastRestore(ctx: CommandMapperContext, nowMs: number): void {
  const restoreSkillId = ctx.pendingQuickCastRestoreSkillId
  if (restoreSkillId === null) return
  ctx.pendingQuickCastRestoreSkillId = null
  if (restoreSkillId > 0 && ctx.world.self?.rightSkill !== restoreSkillId) {
    dispatchSkillSelectForQuickCast(ctx, 'right', restoreSkillId, 0xffffffff, nowMs)
  }
}

export function dispatchSkillSelectForQuickCast(
  ctx: CommandMapperContext,
  hand: Hand,
  skillId: number,
  itemId: number,
  nowMs: number,
): void {
  const cmd: ClientCommand = { type: 'SelectSkill', hand, skill: skillId, itemId }
  // Optimistic mirror (ClientWorld `SelectSkill` case) so the cast prediction resolves the
  // just-selected skill before the 0x23 ack arrives.
  ctx.world.noteOutgoingCommand(cmd, nowMs)
  ctx.sendCommand(cmd, nowMs)
}
