/** Mouse/pointer, wheel, and input-reset handlers for `CommandMapper`. */

import { canUseSkillInMorphState, isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import type { ClientCommand } from '../../../netproto/index.ts'
import { matchesKeyBinding } from '../../settings/client-settings.ts'
import { mouseButtonToBindingCode113c } from '../../settings/default-key-113c.ts'
import {
  computeJoystickWorldSubTileTarget,
  MOUSE_JOYSTICK_POINTER_ID,
  type TouchControlsHud,
} from '../../ui/touch-controls.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import type { ClientWorld } from '../../world/client-world.ts'
import {
  clickGate113c,
  HOLD_WALK_FRAME_WINDOW_113C,
  resolveSkillMessageFallback113c,
  shouldRightClickWalkH2h113c,
  TARGET_CORPSE_SKILL_IDS_113C,
} from '../click-rules-113c.ts'
import type {
  CommandMapperContext,
  DispatchedCommandRecord,
  PointerModifierState,
  PointerWorldTarget,
} from './mapper-context.ts'
import {
  canRightSkillTargetObjectOrItem,
  SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C,
  unitToRef,
} from './mapper-shared.ts'

export function isShiftBoundToStandStill(ctx: CommandMapperContext): boolean {
  const kb = ctx.hudManager.getActiveKeyBindings?.()
  return (
    matchesKeyBinding(kb, 'standStill', { key: 'Shift', code: 'ShiftLeft' }) ||
    matchesKeyBinding(kb, 'standStill', { key: 'Shift', code: 'ShiftRight' })
  )
}

function syncPointerModifiers(ctx: CommandMapperContext, modifiers?: PointerModifierState): void {
  if (!modifiers) return
  if (modifiers.shiftKey !== undefined) {
    ctx.shiftKeyHeld = modifiers.shiftKey ? isShiftBoundToStandStill(ctx) : false
  }
  if (modifiers.ctrlKey === false && ctx.ctrlHeld) {
    ctx.ctrlHeld = false
  }
  if (typeof modifiers.buttons === 'number') {
    if (ctx.leftMouseDown && (modifiers.buttons & 1) === 0) {
      ctx.handlePointerUp(0)
    }
    if (ctx.rightMouseDown && (modifiers.buttons & 2) === 0) {
      ctx.handlePointerUp(2)
    }
  }
}

/**
 * Direct world-coordinate mouse down translator (used by headless/unit tests and direct callers).
 * Respects 1.13c skill casting delay (`state 121` / `skilldelay`) and town skill restrictions (`InTown`).
 */
export function fromMouseDown(
  ctx: CommandMapperContext,
  ev: {
    readonly button: 'left' | 'right' | 0 | 2
    readonly shiftKey?: boolean | undefined
    readonly hold?: boolean | undefined
    readonly worldX: number
    readonly worldY: number
    readonly hoveredUnit?: ClientUnit | null | undefined
  },
  worldOverride?: ClientWorld,
  nowMs?: number,
): ClientCommand | null {
  const activeWorld = worldOverride ?? ctx.world
  const isRight = ev.button === 'right' || ev.button === 2
  const isShift = Boolean(ev.shiftKey ?? ctx.shiftHeld)
  const isHold = Boolean(ev.hold)
  const rawSkillId = isRight
    ? (activeWorld.self?.rightSkill ?? ctx.hudModel?.rightSkillId ?? ctx.hudManager.hotkeys.rightSkillId)
    : (activeWorld.self?.leftSkill ?? ctx.hudModel?.leftSkillId ?? ctx.hudManager.hotkeys.leftSkillId)
  // 1.13c D2Client 0x6FAC8F90 + 0x6FAC9030 (sCheckSkillMessage): if out of mana and Skills.txt
  // AttackNoMana=1 (byte+7 & 0x10), rewrite skill to basic Attack (0) and clear owner itemGuid (-1).
  const rawItemGuid = isRight
    ? (activeWorld.self?.rightSkillItemId ?? 0xffffffff)
    : (activeWorld.self?.leftSkillItemId ?? 0xffffffff)
  const resolvedMsg = resolveSkillMessageFallback113c(
    rawSkillId,
    rawItemGuid,
    ctx.hasEnoughManaForSkill(rawSkillId, activeWorld),
  )
  const skillId = resolvedMsg.skillId
  if (resolvedMsg.rewritten) {
    activeWorld.setPendingSkillFallback0x6FAC9030?.(isRight ? 'right' : 'left', skillId, resolvedMsg.itemGuid)
  }
  const morphAllowed = canUseSkillInMorphState(skillId, activeWorld.self?.states)
  // 1.13c D2Client 0x6FACBA99..0x6FACBAF6: check town status for BOTH self area and target unit room.
  const targetInTown =
    ev.hoveredUnit !== null &&
    ev.hoveredUnit !== undefined &&
    ctx.isUnitInTownArea113c(ev.hoveredUnit, activeWorld)
  const canCastSkillHere =
    ((!ctx.isTownArea(activeWorld) && !targetInTown) || isSkillAllowedInTown(skillId)) && morphAllowed
  if (
    !isRight &&
    !morphAllowed &&
    (isShift ||
      (((!ctx.isTownArea(activeWorld) && !targetInTown) || isSkillAllowedInTown(skillId)) &&
        ctx.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)))
  ) {
    if (!isHold) {
      ctx.triggerImpossibleSpeech(nowMs, activeWorld)
    }
    return null
  }
  const hoveredUnit =
    canCastSkillHere &&
    TARGET_CORPSE_SKILL_IDS_113C.has(skillId) &&
    !(ev.hoveredUnit && ctx.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)) &&
    (isRight || isShift)
      ? ctx.findNearestValidCorpseForSkill(ev.worldX, ev.worldY, skillId, activeWorld, 9, ev.hoveredUnit)
      : canCastSkillHere &&
          skillId === 90 &&
          !(
            ev.hoveredUnit &&
            ev.hoveredUnit.unitType === 'item' &&
            ctx.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)
          ) &&
          (isRight || isShift)
        ? ctx.findNearestValidMetalItemForIronGolem(ev.worldX, ev.worldY, activeWorld, 9, ev.hoveredUnit)
        : canCastSkillHere &&
            SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(skillId) &&
            !(ev.hoveredUnit && ctx.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)) &&
            (isRight || isShift)
          ? (ctx.findNearestMonsterForTargetableOnlySkill(
              ev.worldX,
              ev.worldY,
              skillId,
              activeWorld,
              9,
              ev.hoveredUnit,
            ) ?? ev.hoveredUnit)
          : ev.hoveredUnit
  const validTarget = canCastSkillHere && ctx.isValidSkillTargetUnit(hoveredUnit, skillId, activeWorld)

  if (isRight) {
    if (!canCastSkillHere) {
      if (!isHold) {
        if ((ctx.isTownArea(activeWorld) || targetInTown) && !isSkillAllowedInTown(skillId)) {
          ctx.triggerNotInTownSpeech(nowMs, skillId, activeWorld)
        } else if (!morphAllowed) {
          ctx.triggerImpossibleSpeech(nowMs, activeWorld)
        }
      }
      return null
    }
    // 1.13c TargetCorpse=1 skills require a valid corpse target and never cast on empty ground or live monsters.
    if (TARGET_CORPSE_SKILL_IDS_113C.has(skillId) && !(hoveredUnit && validTarget)) {
      return null
    }
    // 1.13c Iron Golem (#90, TargetItem=1, cltstfunc=19) requires a valid metallic ground item target.
    if (skillId === 90 && !(hoveredUnit?.unitType === 'item' && validTarget)) {
      return null
    }
    if (typeof activeWorld.isSkillOnCooldown === 'function' && activeWorld.isSkillOnCooldown(skillId, nowMs)) {
      return null
    }
    if (!ctx.hasEnoughManaForSkill(skillId, activeWorld)) {
      ctx.triggerNeedManaSpeech(nowMs, skillId, activeWorld)
      return null
    }
    const isRightItemOrObject =
      hoveredUnit !== null &&
      hoveredUnit !== undefined &&
      (hoveredUnit.unitType === 'object' || hoveredUnit.unitType === 'item')
    if (
      hoveredUnit &&
      (validTarget || (isRightItemOrObject && canRightSkillTargetObjectOrItem(skillId)))
    ) {
      return {
        type: 'SkillOn',
        hand: 'right',
        target: unitToRef(hoveredUnit),
        shift: isShift,
        hold: isHold,
      }
    }
    // 1.13c D2Client 0x6FACBBC0 / 0x6FACBC40 -> 0x6FACB7F0: right-click on empty ground without Shift
    // when skill range == h2h (or AttackNoMana fell back to Attack 0) walks instead of swinging in place.
    if (!hoveredUnit && shouldRightClickWalkH2h113c(skillId, isShift)) {
      return {
        type: 'Move',
        run: ctx.isCurrentlyRunning(),
        to: { x: ev.worldX, y: ev.worldY },
      }
    }
    const targetAt =
      isRightItemOrObject && hoveredUnit && canRightSkillTargetObjectOrItem(skillId)
        ? { x: Math.round(hoveredUnit.x), y: Math.round(hoveredUnit.y) }
        : { x: ev.worldX, y: ev.worldY }
    return {
      type: 'SkillAt',
      hand: 'right',
      at: targetAt,
      hold: isHold,
    }
  }

  if (canCastSkillHere && (isShift || validTarget)) {
    if (typeof activeWorld.isSkillOnCooldown === 'function' && activeWorld.isSkillOnCooldown(skillId, nowMs)) {
      return null
    }
    if (!ctx.hasEnoughManaForSkill(skillId, activeWorld)) {
      ctx.triggerNeedManaSpeech(nowMs, skillId, activeWorld)
      return null
    }
  }

  if (isShift && canCastSkillHere) {
    if (validTarget && hoveredUnit) {
      return {
        type: 'SkillOn',
        hand: 'left',
        target: unitToRef(hoveredUnit),
        shift: true,
        hold: isHold,
      }
    }
    return {
      type: 'SkillAt',
      hand: 'left',
      at: { x: ev.worldX, y: ev.worldY },
      hold: isHold,
    }
  }

  if (validTarget && hoveredUnit) {
    return {
      type: 'SkillOn',
      hand: 'left',
      target: unitToRef(hoveredUnit),
      shift: false,
      hold: isHold,
    }
  }

  return {
    type: 'Move',
    run: ctx.isCurrentlyRunning(),
    to: { x: ev.worldX, y: ev.worldY },
  }
}

export function handleWheel(ctx: CommandMapperContext, deltaY: number, nowMs = performance.now()): boolean {
  if (deltaY === 0) return false
  const wp = ctx.hudManager.worldPanels
  if (
    (wp?.escapeMenuOpen && wp?.escapeMenuScreen === 'controls') ||
    wp?.npcMenu?.talking ||
    wp?.npcSpeech != null ||
    ctx.hudManager.leftPanel === 'hire' ||
    wp?.activePanel === 'hire' ||
    ctx.hudManager.leftPanel === 'msg'
  ) {
    if (typeof ctx.hudManager.handleWheel === 'function') {
      return ctx.hudManager.handleWheel(deltaY)
    }
  }
  const wheelKey = deltaY < 0 ? 'WheelUp' : 'WheelDown'
  const wheelEvent = { key: wheelKey, code: wheelKey }
  const kb = ctx.hudManager.getActiveKeyBindings?.()
  if (kb) {
    if (matchesKeyBinding(kb, 'selectPreviousSkill', wheelEvent)) {
      return ctx.cycleBoundSkills113c(-1, nowMs)
    }
    if (matchesKeyBinding(kb, 'selectNextSkill', wheelEvent)) {
      return ctx.cycleBoundSkills113c(1, nowMs)
    }
    return ctx.handleKeyDown(wheelEvent, nowMs)
  }
  return ctx.cycleBoundSkills113c(deltaY < 0 ? -1 : 1, nowMs)
}

/**
 * Handle pointer move at `(screenX, screenY)` in canvas coordinates.
 */
export function handlePointerMove(
  ctx: CommandMapperContext,
  screenXOrEvent:
    | number
    | ({ readonly clientX: number; readonly clientY: number } & PointerModifierState),
  screenY = 0,
  nowMs = performance.now(),
  modifiers?: PointerModifierState,
): void {
  const screenX =
    typeof screenXOrEvent === 'number' ? screenXOrEvent : screenXOrEvent.clientX
  const resolvedY =
    typeof screenXOrEvent === 'number' ? screenY : screenXOrEvent.clientY
  const resolvedNowMs =
    typeof screenXOrEvent === 'number' ? nowMs : (screenY || performance.now())
  const resolvedModifiers =
    typeof screenXOrEvent === 'number' ? modifiers : (modifiers ?? screenXOrEvent)
  syncPointerModifiers(ctx, resolvedModifiers)
  ctx.hasPointerMoved = true
  ctx.lastPointerX = screenX
  ctx.lastPointerY = resolvedY
  const hud = (ctx.hudManager ?? ctx.hudModel?.hudManager) as
    | {
        readonly leftPanel?: string | undefined
        readonly rightPanel?: string | undefined
      }
    | undefined
  ctx.lastSyncedLeftPanel = String(hud?.leftPanel ?? 'none')
  ctx.lastSyncedRightPanel = String(hud?.rightPanel ?? 'none')
  ctx.lastSyncedPanelShiftX = ctx.syncCameraState()
  ctx.hudManager.handleMouseMove(screenX, resolvedY)

  const tc = (ctx.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
  if (tc?.enabled && tc.joystick.active && tc.joystick.pointerId === MOUSE_JOYSTICK_POINTER_ID) {
    if (tc.joystick.magnitude > 0 && resolvedNowMs - ctx.lastHoldDispatchMs >= 40) {
      const predSnap = ctx.predictor?.getSnapshot()
      const selfX =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : (ctx.world.self?.x ?? 0)
      const selfY =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : (ctx.world.self?.y ?? 0)
      const joyTarget = computeJoystickWorldSubTileTarget(
        selfX,
        selfY,
        tc.joystick.dx,
        tc.joystick.dy,
        6,
      )
      const isRunning = tc.joystick.locomotionMode === 'run' || ctx.isCurrentlyRunning()
      const walkAdj = ctx.applyWalkAdjust113c(
        selfX,
        selfY,
        joyTarget.x,
        joyTarget.y,
        isRunning,
        'hold',
        resolvedNowMs,
      )
      if (walkAdj.accepted) {
        ctx.lastHoldDispatchMs = resolvedNowMs
        ctx.cancelActiveNpcOrStashForWorldAction(null, selfX, selfY, resolvedNowMs)
        ctx.clearPendingItemPickup()
        ctx.pendingNpcInteractId = null
        ctx.pendingObjectInteractId = null
        ctx.pendingWarpInteractId = null
        ctx.world.cancelPendingMeleeAttack?.()
        const path = ctx.computeLocalPath(walkAdj.x, walkAdj.y, isRunning)
        ctx.dispatchRateLimited(
          {
            type: 'Move',
            run: isRunning,
            to: { x: walkAdj.x, y: walkAdj.y },
          },
          resolvedNowMs,
          path,
        )
      }
    }
    return
  }

  if (ctx.isPointIntercepted(screenX, resolvedY)) {
    if (!ctx.selectionLocked) {
      ctx.hoveredUnit = null
      ctx.assists.showHoveredMonster(null)
    }
    return
  }

  // 1.13c D2Client 0x6fb01e80 HoverUpdate: skipped while selection lock (0x6fbcc2f8) is active!
  if (!ctx.selectionLocked) {
    const target = ctx.resolvePointerTarget(screenX, resolvedY)
    ctx.hoveredUnit = target.hoveredUnit
    if (
      target.hoveredUnit &&
      target.hoveredUnit.unitType === 'monster' &&
      !ctx.isTownOrInteractiveNpc(target.hoveredUnit) &&
      !ctx.isFriendlySummonOrPet(target.hoveredUnit) &&
      !ctx.isMonsterDead(target.hoveredUnit)
    ) {
      ctx.assists.showHoveredMonster(target.hoveredUnit.id)
    } else {
      ctx.assists.showHoveredMonster(null)
    }
  }

  const liveSubtile = ctx.resolveLiveCursorSubtile(screenX, resolvedY)

  // If holding left mouse button in world space, evaluate hold repeat against locked selection / ground lock
  if (ctx.leftMouseDown) {
    if (ctx.lockedPointerUnit?.unitType === 'item') {
      if (Math.hypot(screenX - ctx.pointerDownX, resolvedY - ctx.pointerDownY) <= 12) {
        return
      }
      ctx.lockedPointerUnit = null
    }
    const leftSkillId =
      ctx.world.self?.leftSkill ||
      (ctx.hudModel ? ctx.hudModel.leftSkillId : ctx.hudManager.hotkeys.leftSkillId)
    if (ctx.isPlayerBusyCasting(resolvedNowMs, leftSkillId)) {
      return
    }
    if (resolvedNowMs - ctx.lastHoldDispatchMs >= 40) {
      const hold = ctx.resolveLeftHoldAction(screenX, resolvedY, () => (ctx.selectionLocked ? ctx.resolveLockedHoldTarget113c(leftSkillId) : ctx.hoveredUnit))
      if (hold === null) return
      ctx.lastHoldDispatchMs = resolvedNowMs
      ctx.triggerPrimaryWorldAction(
        liveSubtile.x,
        liveSubtile.y,
        hold.unit,
        resolvedNowMs,
        true,
      )
    }
  } else if (ctx.rightMouseDown) {
    const rightSkillId =
      ctx.world.self?.rightSkill ||
      (ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId)
    if (ctx.isPlayerBusyCasting(resolvedNowMs, rightSkillId)) {
      return
    }
    if (resolvedNowMs - ctx.lastHoldDispatchMs >= 40) {
      let holdUnit = ctx.selectionLocked
        ? ctx.resolveLockedHoldTarget113c(rightSkillId)
        : ctx.hoveredUnit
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
        return
      }
      ctx.lastHoldDispatchMs = resolvedNowMs
      ctx.triggerSecondaryWorldAction(
        liveSubtile.x,
        liveSubtile.y,
        holdUnit,
        resolvedNowMs,
        true,
      )
    }
  }
}

/**
 * Handle mouse/pointer button down at `(screenX, screenY)`.
 * @param button 0 = left button, 2 = right button
 */
export function handlePointerDown(
  ctx: CommandMapperContext,
  screenXOrEvent:
    | number
    | ({ readonly clientX: number; readonly clientY: number; readonly button?: number } &
        PointerModifierState),
  screenY = 0,
  button = 0,
  nowMs = performance.now(),
  modifiers?: PointerModifierState,
): DispatchedCommandRecord | null {
  const screenX =
    typeof screenXOrEvent === 'number' ? screenXOrEvent : screenXOrEvent.clientX
  const resolvedY =
    typeof screenXOrEvent === 'number' ? screenY : screenXOrEvent.clientY
  const resolvedButton =
    typeof screenXOrEvent === 'number' ? button : (screenXOrEvent.button ?? 0)
  const resolvedNowMs =
    typeof screenXOrEvent === 'number' ? nowMs : (screenY || performance.now())
  const resolvedModifiers =
    typeof screenXOrEvent === 'number' ? modifiers : (modifiers ?? screenXOrEvent)
  syncPointerModifiers(ctx, resolvedModifiers)
  if (typeof screenXOrEvent !== 'number') {
    ;(screenXOrEvent as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper = true
  }
  ctx.assists.noteManual(resolvedNowMs)
  ctx.lastPointerX = screenX
  ctx.lastPointerY = resolvedY
  ctx.pointerDownX = screenX
  ctx.pointerDownY = resolvedY
  ctx.hudManager.handleMouseMove(screenX, resolvedY)

  // D2Client.dll 0x6FBA8C40 (`WM_MBUTTONDOWN` -> `0x6FAC2050` `0x100`),
  // `0x6FBA8C4C` (`WM_XBUTTONDOWN` -> `0x6FAC2000` `0x101`/`0x102`): route middle/side mouse
  // buttons through the command binding table so secondary defaults (Automap/ShowItems/ToggleRunWalk)
  // and custom mouse bindings execute cleanly.
  const mouseBindingCode = mouseButtonToBindingCode113c(resolvedButton)
  if (mouseBindingCode !== null) {
    ctx.handleKeyDown({ key: mouseBindingCode, code: mouseBindingCode }, resolvedNowMs)
    return null
  }

  // 1.13c D2Client 0x6faf48fb / 0x6faf474a: next button-down clears previous selection lock first
  if (resolvedButton === 0 || resolvedButton === 2) {
    ctx.selectionLocked = false
    ctx.lockedTargetUnit = null
    ctx.pressKind = 0
  }

  // 1. Check external UI interception first
  if (ctx.isExternalUiIntercepted?.(screenX, resolvedY)) {
    if ((resolvedButton === 0 && ctx.leftMouseDown) || (resolvedButton === 2 && ctx.rightMouseDown)) {
      ctx.handlePointerUp(resolvedButton)
    }
    return null
  }

  // 2. Route HUD clicks to HudManager (status bar, orbs, skill popup, belt, open panels, or modal speech/cursor state)
  const wp = ctx.hudManager.worldPanels as
    | {
        readonly npcMenu?: { readonly talking?: boolean } | null
        readonly npcSpeech?: unknown
        readonly npcConfirmDialog?: unknown
        readonly npcTransactionErrorModal?: unknown
        readonly vendorTradeState?: string
        readonly trade?: { readonly pendingModal?: 'wait' | 'request' | null } | null
      }
    | undefined
  const pendingIdentifyId = (ctx.hudManager as { readonly pendingIdentifyScrollId?: unknown })
    .pendingIdentifyScrollId
  const hasModalHudSpeechOrCursor = Boolean(
    wp?.npcMenu?.talking ||
      (!wp?.npcMenu && wp?.npcSpeech !== null && wp?.npcSpeech !== undefined) ||
      wp?.npcConfirmDialog != null ||
      wp?.npcTransactionErrorModal != null ||
      wp?.trade?.pendingModal === 'wait' ||
      wp?.trade?.pendingModal === 'request' ||
      ctx.hudManager.inventory?.isIdentifyMode?.() ||
      (pendingIdentifyId !== null && pendingIdentifyId !== undefined) ||
      (wp?.vendorTradeState !== undefined && wp.vendorTradeState !== 'idle') ||
      (ctx.hudManager.inventory?.cursorItem !== null &&
        ctx.hudManager.inventory?.cursorItem !== undefined),
  )
  if (ctx.hudManager.isPointInterceptedByHud(screenX, resolvedY) || hasModalHudSpeechOrCursor) {
    if (resolvedButton === 0 || resolvedButton === 2) {
      if ((resolvedButton === 0 && ctx.leftMouseDown) || (resolvedButton === 2 && ctx.rightMouseDown)) {
        ctx.handlePointerUp(resolvedButton)
      }
      ctx.hudManager.handleClick(screenX, resolvedY, resolvedButton, {
        shiftKey: ctx.shiftHeld,
        ctrlKey: ctx.ctrlHeld,
        altKey: ctx.altHeld,
      })
      ctx.syncHoverAfterPanelChange()
    }
    return null
  }

  // 3. World-space action
  const preHovered = ctx.hoveredUnit
  const resolvedTarget = ctx.resolvePointerTarget(screenX, resolvedY)
  const target: PointerWorldTarget =
    resolvedTarget.hoveredUnit === null && preHovered !== null && screenX === 0 && resolvedY === 0
      ? { subtileX: preHovered.x, subtileY: preHovered.y, hoveredUnit: preHovered }
      : resolvedTarget
  ctx.hoveredUnit = target.hoveredUnit

  if (resolvedButton === 0) {
    ctx.leftMouseDown = true
    ctx.dragPickupAttempts.clear()
    ctx.lastHoldDispatchMs = resolvedNowMs
    ctx.lockedPointerUnit =
      target.hoveredUnit?.unitType === 'item' ? target.hoveredUnit : null
    const leftSkillId =
      ctx.world.self?.leftSkill ||
      (ctx.hudModel ? ctx.hudModel.leftSkillId : ctx.hudManager.hotkeys.leftSkillId)
    const downGate = clickGate113c({
      phase: 'down',
      pressKind: ctx.pressKind,
      targetType: target.hoveredUnit ? target.hoveredUnit.unitType : null,
      selfMode: ctx.getSelfPlayerMode(),
    })
    ctx.pressKind = downGate.pressKind
    // 1.13c D2Client 0x6fb01e30 (unit lock) / 0x6facb8f0 (location lock):
    // Lock selection for the entire mouse press so moving monsters stay locked and ground holds never pick passing monsters.
    ctx.selectionLocked = true
    ctx.lockedTargetUnit = target.hoveredUnit
    if (ctx.isPlayerBusyCasting(resolvedNowMs, leftSkillId)) {
      return null
    }
    return ctx.triggerPrimaryWorldAction(
      target.subtileX,
      target.subtileY,
      target.hoveredUnit,
      resolvedNowMs,
      false,
    )
  }

  if (resolvedButton === 2) {
    ctx.rightMouseDown = true
    ctx.lastHoldDispatchMs = resolvedNowMs
    ctx.lockedPointerUnit = null
    const rightSkillId =
      ctx.world.self?.rightSkill ||
      (ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId)
    const resolvedRightUnit =
      TARGET_CORPSE_SKILL_IDS_113C.has(rightSkillId) &&
      !(target.hoveredUnit && ctx.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId))
        ? ctx.findNearestValidCorpseForSkill(target.subtileX, target.subtileY, rightSkillId, ctx.world, 9, target.hoveredUnit)
        : rightSkillId === 90 &&
            !(
              target.hoveredUnit &&
              target.hoveredUnit.unitType === 'item' &&
              ctx.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId)
            )
          ? ctx.findNearestValidMetalItemForIronGolem(target.subtileX, target.subtileY, ctx.world, 9, target.hoveredUnit)
          : SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId) &&
              !(target.hoveredUnit && ctx.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId))
            ? (ctx.findNearestMonsterForTargetableOnlySkill(
                target.subtileX,
                target.subtileY,
                rightSkillId,
                ctx.world,
                9,
                target.hoveredUnit,
              ) ?? target.hoveredUnit)
            : !ctx.shiftHeld &&
                typeof ctx.world.isSelfMeleeSkill === 'function' &&
                ctx.world.isSelfMeleeSkill(rightSkillId) &&
                !(target.hoveredUnit && ctx.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId))
              ? ctx.findNearestValidMeleeTarget(target.subtileX, target.subtileY, rightSkillId)
            : target.hoveredUnit
    const isRightItemOrObject =
      resolvedRightUnit !== null &&
      (resolvedRightUnit.unitType === 'object' || resolvedRightUnit.unitType === 'item')
    const effectiveRightUnit =
      resolvedRightUnit &&
      (ctx.isValidSkillTargetUnit(resolvedRightUnit, rightSkillId) ||
        (isRightItemOrObject && canRightSkillTargetObjectOrItem(rightSkillId)))
        ? resolvedRightUnit
        : null
    const downGate = clickGate113c({
      phase: 'down',
      pressKind: ctx.pressKind,
      targetType: effectiveRightUnit ? effectiveRightUnit.unitType : null,
      selfMode: ctx.getSelfPlayerMode(),
    })
    ctx.pressKind = downGate.pressKind
    ctx.selectionLocked = true
    ctx.lockedTargetUnit = effectiveRightUnit
    if (ctx.isPlayerBusyCasting(resolvedNowMs, rightSkillId)) {
      return null
    }
    return ctx.triggerSecondaryWorldAction(
      target.subtileX,
      target.subtileY,
      resolvedRightUnit,
      resolvedNowMs,
      false,
    )
  }

  return null
}

export function handleMouseDown(
  ctx: CommandMapperContext,
  screenXOrEvent:
    | number
    | ({ readonly clientX: number; readonly clientY: number; readonly button?: number } &
        PointerModifierState),
  screenY = 0,
  button = 0,
  nowMs = performance.now(),
  modifiers?: PointerModifierState,
): DispatchedCommandRecord | null {
  return ctx.handlePointerDown(screenXOrEvent, screenY, button, nowMs, modifiers)
}

/**
 * Handle mouse/pointer button release.
 */
export function handlePointerUp(ctx: CommandMapperContext, button: number): void {
  if (button === 0) {
    const tc = (ctx.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
    if (tc?.joystick?.active && (tc.joystick.pointerId ?? MOUSE_JOYSTICK_POINTER_ID) === MOUSE_JOYSTICK_POINTER_ID) {
      tc.handlePointerUp(MOUSE_JOYSTICK_POINTER_ID)
      ctx.stopTouchLocomotion(performance.now())
      ctx.hudManager.syncPublishedState?.()
    }
    ctx.leftMouseDown = false
    ctx.dragPickupAttempts.clear()
    ctx.lastHoldDispatchMs = 0
    ctx.lockedPointerUnit = null
    if (!ctx.rightMouseDown) {
      ctx.selectionLocked = false
      ctx.lockedTargetUnit = null
      ctx.pressKind = 0
    }
  } else if (button === 2) {
    ctx.rightMouseDown = false
    ctx.lastHoldDispatchMs = 0
    if (!ctx.leftMouseDown) {
      ctx.selectionLocked = false
      ctx.lockedTargetUnit = null
      ctx.pressKind = 0
    }
  } else {
    const mouseBindingCode = mouseButtonToBindingCode113c(button)
    if (mouseBindingCode !== null) {
      ctx.handleKeyUp({ key: mouseBindingCode, code: mouseBindingCode })
    }
  }
}

/**
 * Reset transient modifier and mouse down states (e.g. on window blur).
 */
export function resetModifiers(ctx: CommandMapperContext): void {
  ctx.assists.reset()
  ctx.shiftKeyHeld = false
  ctx.customStandStillHeld = false
  ctx.altHeld = false
  ctx.ctrlHeld = false
  ctx.runKeyHeld = false
  ctx.leftMouseDown = false
  ctx.dragPickupAttempts.clear()
  ctx.rightMouseDown = false
  ctx.lockedPointerUnit = null
  ctx.selectionLocked = false
  ctx.lockedTargetUnit = null
  ctx.pressKind = 0
  if (ctx.hudManager.showGroundLabels) {
    ctx.hudManager.showGroundLabels = false
    ctx.hudManager.syncPublishedState()
  }
}

/**
 * Reset all transient modifier/mouse latches AND clear deferred arrival interactions
 * and queued movement commands (used by toolbar Refresh Display & Resync Position).
 */
export function resetInputState(ctx: CommandMapperContext): void {
  ctx.resetModifiers()
  ctx.assists.cancelPending()
  ctx.hoveredUnit = null
  ctx.clearPendingItemPickup()
  ctx.pendingNpcInteractId = null
  ctx.pendingObjectInteractId = null
  ctx.pendingPlayerInteractId = null
  ctx.pendingWarpInteractId = null
  ctx.lastMeleeChaseTargetPos = null
  ctx.pendingQuickCastRestoreSkillId = null
  ctx.lastWalkFrame = -HOLD_WALK_FRAME_WINDOW_113C
  ctx.walkClockSource = 'none'
  ctx.rateLimiter.clearPendingMove()
}
