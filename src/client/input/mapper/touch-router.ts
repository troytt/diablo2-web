/** Multi-touch, virtual joystick, skill wheel, and mobile auto-pickup routing for `CommandMapper`. */

import { isAuraSkill } from '../../../common/skills/skills-meta.ts'
import { isObjectSelectableInMode } from '../../../common/world/objects-meta.ts'
import {
  applyWheelSkillPickerSelection,
  buildCompactHudLayoutOptions,
  clearWheelSkillPickerSlot,
  resolveTouchHudContext,
} from '../../ui/hud-input-router.ts'
import {
  collectAutoPickupCandidates,
  computeCompactD2rHudMetrics,
  computeJoystickWorldSubTileTarget,
  type ConeInteractableCandidate,
  type ConeMonsterCandidate,
  type GroundLootCandidateInput,
  hitTestCompactD2rHud,
  hitTestTouchGroundLabels,
  type InteractableCandidateKind,
  MOUSE_JOYSTICK_POINTER_ID,
  type SkillWheelSlotDescriptor,
  type TouchControlsHud,
  triggerMobileHaptic,
} from '../../ui/touch-controls.ts'
import { isUnitTargetableCleared113c } from '../../world/client-unit.ts'
import type {
  ActiveTouchEntry,
  ActiveTouchKind,
  CommandMapperContext,
  DispatchedCommandRecord,
} from './mapper-context.ts'
import {
  D2_ITEM_QUALITY_NAMES,
  TOUCH_AUTO_PICKUP_COOLDOWN_MS,
  TOUCH_JOYSTICK_REPEAT_MS,
  TOUCH_KIND_TO_UNIT_TYPE,
  TOUCH_POINTER_ID_OFFSET,
  TOUCH_SATELLITE_LONG_PRESS_MS,
  TOUCH_SKILL_REPEAT_MS,
  TOUCH_VECTOR_AIM_DRAG_PX,
} from './mapper-shared.ts'

/**
 * Mobile Phase 3 (#1383): Cast a tapped 6x2 Skill Wheel slot in the forward cone / locked monster direction.
 */
export function castTouchWheelSkill(ctx: CommandMapperContext, slot: SkillWheelSlotDescriptor, nowMs = performance.now()): void {
  if (!slot || slot.skillId < 0) return
  // Paladin Auras on Right Hand are activated via SelectSkill (0x3C) and never emit SkillAt/SkillOn casts.
  if (isAuraSkill(slot.skillId)) return
  const tc = (ctx.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
  const predSnap = ctx.predictor?.getSnapshot()
  const selfX =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : (ctx.world.self?.x ?? 0)
  const selfY =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : (ctx.world.self?.y ?? 0)
  const isGroundTeleport = slot.skillId === 54
  if (!isGroundTeleport && tc?.enabled) {
    refreshTouchTargets(ctx, tc)
  }
  const lockedId = tc?.lockedMonster?.candidate.unitId
  const lockedUnit =
    isGroundTeleport
      ? null
      : lockedId !== undefined
        ? (ctx.world.getUnit?.('monster', lockedId) ?? null)
        : null
  const angle = tc?.lastFacingAngleRad ?? -Math.PI / 5
  const stepDistance = slot.skillId === 54 ? 12 : 6
  const aimTarget = computeJoystickWorldSubTileTarget(
    selfX,
    selfY,
    Math.cos(angle),
    Math.sin(angle),
    stepDistance,
  )
  if (slot.hand === 'left') {
    const hasValidTarget =
      lockedUnit !== null && ctx.isValidSkillTargetUnit(lockedUnit, slot.skillId)
    const prevShift = ctx.shiftHeld
    if (!hasValidTarget) {
      ctx.shiftHeld = true
    }
    try {
      ctx.triggerPrimaryWorldAction(aimTarget.x, aimTarget.y, lockedUnit, nowMs, false)
    } finally {
      ctx.shiftHeld = prevShift
    }
  } else if (slot.skillId > 0) {
    ctx.triggerSecondaryWorldAction(
      aimTarget.x,
      aimTarget.y,
      lockedUnit,
      nowMs,
      false,
      slot.skillId,
    )
  }
}

// ─── Frame Tick & Rate-Limiter Coalescing ────────────────────

// ─── Mobile Multi-Touch Twin-Stick (#1966 / #1967) ───────────
function getTouchControls(ctx: CommandMapperContext): TouchControlsHud | null {
  const tc = (ctx.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
  return tc ?? null
}

function selfSubtile(ctx: CommandMapperContext): { readonly x: number; readonly y: number } {
  const predSnap = ctx.predictor?.getSnapshot()
  if (predSnap && (predSnap.x !== 0 || predSnap.y !== 0)) return { x: predSnap.x, y: predSnap.y }
  return { x: ctx.world.self?.x ?? 0, y: ctx.world.self?.y ?? 0 }
}

function selfScreen(ctx: CommandMapperContext): { readonly x: number; readonly y: number } {
  const self = selfSubtile(ctx)
  if (self.x === 0 && self.y === 0) {
    const profile = ctx.camera.viewportProfile
    return { x: Math.round(profile.width / 2), y: Math.round(profile.height / 2 - 20) }
  }
  return ctx.cameraSubtileToScreen(self.x, self.y)
}

/**
 * Route a touch start for finger `touchId` (#1966). Each finger is classified once
 * (`joystick` / `l2Hold` / `skillWheel` / `hud` / `world`) and keeps that role until it lifts,
 * so a left-thumb joystick and right-thumb skill wheel never clobber each other.
 */
export function handleTouchStart(ctx: CommandMapperContext, touchId: number, screenX: number, screenY: number, nowMs = performance.now()): ActiveTouchKind | null {
  const pid = touchId + TOUCH_POINTER_ID_OFFSET
  if (ctx.activeTouches.has(pid)) ctx.handleTouchEnd(touchId, screenX, screenY, nowMs)
  const tc = getTouchControls(ctx)
  const hud = ctx.hudManager
  const track = (kind: ActiveTouchKind, extra?: Partial<ActiveTouchEntry>): ActiveTouchKind => {
    ctx.activeTouches.set(pid, {
      kind,
      startX: screenX,
      startY: screenY,
      startMs: nowMs,
      lastX: screenX,
      lastY: screenY,
      lastRepeatMs: nowMs,
      aiming: false,
      ...extra,
    })
    return kind
  }
  if (!tc?.enabled) {
    if (hasActiveTouchKind(ctx, 'world') || hasActiveTouchKind(ctx, 'hud')) return null
    ctx.handlePointerMove(screenX, screenY, nowMs)
    const intercepted = hud.isPointInterceptedByHud(screenX, screenY)
    ctx.handlePointerDown(screenX, screenY, 0, nowMs)
    return track(intercepted ? 'hud' : 'world')
  }
  hud.handleMouseMove(screenX, screenY)
  ctx.assists.noteManual(nowMs)
  const profile = ctx.camera.viewportProfile
  const context = resolveTouchHudContext(hud)

  // 1. Compact HUD: L2 switch, wheel skill picker popup, and skill wheel get dedicated per-finger handling.
  if (tc.compactHudActive && context === 'world' && !ctx.isExternalUiIntercepted?.(screenX, screenY)) {
    const hit = hitTestCompactD2rHud(
      screenX,
      screenY,
      profile.width,
      profile.height,
      hud.belt.isExpanded,
      tc.activeSkillBank,
      buildCompactHudLayoutOptions(hud),
    )
    if (hit?.kind === 'wheelSkillPickerSelect') {
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      applyWheelSkillPickerSelection(hud, hit.hotkeyIndex, hit.side, hit.skillId, hit.itemId)
      if (ctx.world.self) {
        if (hit.side === 'left') {
          ctx.world.self.leftSkill = hit.skillId
        } else {
          ctx.world.self.rightSkill = hit.skillId
        }
      }
      return track('hud')
    }
    if (hit?.kind === 'wheelSkillPickerClear') {
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      clearWheelSkillPickerSlot(hud, hit.hotkeyIndex, hit.side)
      return track('hud')
    }
    if (hit?.kind === 'wheelSkillPickerClose') {
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      tc.closeWheelSkillPicker()
      hud.syncPublishedState()
      return track('hud')
    }
    if (hit?.kind === 'utilityBarToggle') {
      const m = computeCompactD2rHudMetrics(profile.width, profile.height, buildCompactHudLayoutOptions(hud))
      tc.dragUtilityBar(0)
      return track('hud', {
        utilityGesture: { grip: m.utilityGrip, travel: m.utilityTravel, areaId: ctx.world.areaId, maxDistance: 0 },
      })
    }
    if (hit?.kind === 'l2BankSwitch') {
      tc.toggleSkillBank()
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      hud.syncPublishedState()
      return track('l2Hold')
    }
    if (hit?.kind === 'primarySkill') {
      tc.closeWheelSkillPicker()
      const slot = tc.resolveWheelSlot(hit.hotkeyIndex, hud.hotkeys, hud.lang)
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      if (slot.skillId < 0) return track('hud')
      selectTouchWheelSkill(ctx, slot)
      if (slot.directionalAim) {
        // Defer casting until release (quick tap casts forward / at lockedMonster; drag >= 18px casts at vectorAim target; hold repeats).
        hud.syncPublishedState()
        return track('skillWheel', { slot, aiming: false, isSatellite: false, castDuringHold: false })
      }
      ctx.castTouchWheelSkill(slot, nowMs)
      hud.syncPublishedState()
      return track('skillWheel', { slot, aiming: false, isSatellite: false, castDuringHold: true })
    }
    if (hit?.kind === 'wheelSkill') {
      const slot = tc.resolveWheelSlot(hit.hotkeyIndex, hud.hotkeys, hud.lang)
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      if (slot.skillId < 0) {
        // Empty satellite button: short tap immediately opens the Wheel Skill Picker Popup!
        tc.openWheelSkillPicker(hit.hotkeyIndex)
        hud.syncPublishedState()
        return track('skillWheel', { slot, isSatellite: true, longPressTriggered: true })
      }
      tc.closeWheelSkillPicker()
      selectTouchWheelSkill(ctx, slot)
      hud.syncPublishedState()
      return track('skillWheel', { slot, isSatellite: true, longPressTriggered: false })
    }
    if (tc.wheelPickerSlotIndex !== null && hit === null) {
      tc.closeWheelSkillPicker()
      hud.syncPublishedState()
      return track('hud')
    }
    if (hit !== null) {
      // Any remaining compact HUD hit (e.g. popbeltCell col 0 at x=258..280 in 800x600, beltSlot, runToggle, weaponSwap, etc.)
      // must be routed directly to HUD click handling and never intercepted by the left joystick zone in step 2!
      if (hasActiveTouchKind(ctx, 'hud') || hasActiveTouchKind(ctx, 'world')) return null
      ctx.handlePointerDown(screenX, screenY, 0, nowMs)
      return track('hud')
    }
  }

  // 1b. Left-joystick on-canvas lock medallion button (world context only; ignored while dragging stick).
  if (
    context === 'world' &&
    !tc.joystick.active &&
    !ctx.isExternalUiIntercepted?.(screenX, screenY) &&
    tc.hitTestLockButton(
      screenX,
      screenY,
      profile.width,
      profile.height,
      hud.leftPanel !== 'none',
      hud.belt.isExpanded,
    )
  ) {
    tc.toggleJoystickLock(profile.width, profile.height, nowMs)
    triggerMobileHaptic('tap', tc.hapticsEnabled)
    hud.syncPublishedState()
    return track('hud')
  }

  // 2. Left-thumb floating joystick (world context, or free world space while an NPC dialog is open).
  const canUseFloatingJoystick =
    context === 'world' ||
    (context === 'dialog' &&
      hud.goldDialog === null &&
      hud.leftPanel === 'none' &&
      hud.rightPanel === 'none' &&
      (hud.worldPanels.npcMenu !== null || hud.worldPanels.npcSpeech !== null) &&
      !hud.isPointInterceptedByHud(screenX, screenY) &&
      !ctx.isExternalUiIntercepted?.(screenX, screenY))
  if (
    canUseFloatingJoystick &&
    !tc.joystick.active &&
    tc.handlePointerDown(
      pid,
      screenX,
      screenY,
      profile.width,
      profile.height,
      hud.leftPanel !== 'none',
      hud.belt.isExpanded,
    )
  ) {
    ctx.lastJoystickMoveMs = -Infinity
    emitJoystickMove(ctx, nowMs)
    hud.syncPublishedState()
    return track('joystick')
  }

  // 3. Any other HUD / panel / dialog element: classic single-pointer click routing.
  const modalCursor =
    hud.inventory?.cursorItem != null ||
    hud.inventory?.isIdentifyMode?.() === true ||
    hud.pendingIdentifyScrollId != null ||
    (hud.worldPanels?.vendorTradeState ?? 'idle') !== 'idle'
  if (
    context !== 'world' ||
    modalCursor ||
    hud.isPointInterceptedByHud(screenX, screenY) ||
    ctx.isExternalUiIntercepted?.(screenX, screenY)
  ) {
    if (hasActiveTouchKind(ctx, 'hud') || hasActiveTouchKind(ctx, 'world')) return null
    ctx.handlePointerDown(screenX, screenY, 0, nowMs)
    return track('hud')
  }

  // 4. Touch-sized ground item labels (Alt labels on touch, #1385 / #1967).
  const label = hitTestTouchGroundLabels(screenX, screenY, tc.activeGroundLabelBoxes)
  if (label) {
    triggerMobileHaptic('tap', tc.hapticsEnabled)
    ctx.touchContextInteract(label.id, 'item', nowMs)
    return track('hud')
  }

  // 5. Free world tap: classic click-to-move / attack / interact (one world finger at a time).
  if (hasActiveTouchKind(ctx, 'world')) return null
  ctx.handlePointerMove(screenX, screenY, nowMs)
  ctx.handlePointerDown(screenX, screenY, 0, nowMs)
  return track('world')
}

export function handleTouchMove(ctx: CommandMapperContext, touchId: number, screenX: number, screenY: number, nowMs = performance.now()): void {
  const pid = touchId + TOUCH_POINTER_ID_OFFSET
  const entry = ctx.activeTouches.get(pid)
  if (!entry) return
  entry.lastX = screenX
  entry.lastY = screenY
  const tc = getTouchControls(ctx)
  switch (entry.kind) {
    case 'joystick':
      if (tc?.handlePointerMove(pid, screenX, screenY)) {
        emitJoystickMove(ctx, nowMs)
        ctx.hudManager.syncPublishedState()
      }
      return
    case 'skillWheel': {
      if (!tc || !entry.slot || entry.longPressTriggered || entry.slot.skillId < 0) return
      // Non-directional skills ignore slight thumb jitter and continue repeat-casting smoothly while held.
      if (!entry.slot.directionalAim) return
      const ps = selfScreen(ctx)
      if (!entry.aiming) {
        const dragged = Math.hypot(screenX - entry.startX, screenY - entry.startY)
        if (dragged < TOUCH_VECTOR_AIM_DRAG_PX) return
        tc.beginVectorAim(pid, entry.slot.hotkeyIndex, entry.slot.skillId, entry.startX, entry.startY, ps.x, ps.y)
        entry.aiming = true
      }
      tc.updateVectorAim(pid, screenX, screenY, ps.x, ps.y)
      ctx.hudManager.syncPublishedState()
      return
    }
    case 'hud':
      if (entry.utilityGesture) {
        const dx = screenX - entry.startX
        const dy = screenY - entry.startY
        const gesture = entry.utilityGesture
        gesture.maxDistance = Math.max(gesture.maxDistance, Math.hypot(dx, dy))
        tc?.dragUtilityBar(Math.abs(dx) > 1.5 * Math.abs(dy) ? dx / gesture.travel : 0)
        return
      }
      ctx.hudManager.handleMouseMove(screenX, screenY)
      return
    case 'world':
      ctx.handlePointerMove(screenX, screenY, nowMs)
      return
    default:
      return
  }
}

export function handleTouchEnd(
  ctx: CommandMapperContext,
  touchId: number,
  screenX: number,
  screenY: number,
  nowMs = performance.now(),
  cancelled = false,
): void {
  const pid = touchId + TOUCH_POINTER_ID_OFFSET
  const entry = ctx.activeTouches.get(pid)
  if (!entry) return
  ctx.activeTouches.delete(pid)
  const tc = getTouchControls(ctx)
  switch (entry.kind) {
    case 'joystick':
      if (tc?.handlePointerUp(pid)) {
        stopTouchLocomotion(ctx, nowMs)
        ctx.hudManager.syncPublishedState()
      }
      return
    case 'l2Hold':
      ctx.hudManager.syncPublishedState()
      return
    case 'skillWheel': {
      if (!tc || !entry.slot) return
      const finished = entry.aiming ? tc.endVectorAim(pid) : null
      if (finished) {
        if (!entry.castDuringHold) {
          ctx.castTouchSkillAtScreen(entry.slot, finished.targetScreenX, finished.targetScreenY, nowMs)
        }
        ctx.hudManager.syncPublishedState()
        return
      }
      if (entry.isSatellite) {
        if (!entry.longPressTriggered && nowMs - entry.startMs >= TOUCH_SATELLITE_LONG_PRESS_MS) {
          entry.longPressTriggered = true
          tc.openWheelSkillPicker(entry.slot.hotkeyIndex)
          triggerMobileHaptic('tap', tc.hapticsEnabled)
          ctx.hudManager.syncPublishedState()
          return
        }
        if (!entry.longPressTriggered && entry.slot.skillId >= 0) {
          selectTouchWheelSkill(ctx, entry.slot)
          ctx.castTouchWheelSkill(entry.slot, nowMs)
          ctx.hudManager.syncPublishedState()
          return
        }
      } else if (!entry.castDuringHold && entry.slot.skillId >= 0) {
        ctx.castTouchWheelSkill(entry.slot, nowMs)
      }
      ctx.hudManager.syncPublishedState()
      return
    }
    case 'hud':
      if (entry.utilityGesture) {
        if (!tc) return
        const { grip, areaId, maxDistance } = entry.utilityGesture
        const dx = screenX - entry.startX
        const dy = screenY - entry.startY
        const tap =
          Math.max(maxDistance, Math.hypot(dx, dy)) <= 8 &&
          screenX >= grip.x &&
          screenX <= grip.x + grip.width &&
          screenY >= grip.y &&
          screenY <= grip.y + grip.height
        const swipe = (tc.utilityBarCollapsed ? -dx : dx) >= 24 && Math.abs(dx) > 1.5 * Math.abs(dy)
        const commit =
          !cancelled &&
          tc.compactHudActive &&
          areaId === ctx.world.areaId &&
          resolveTouchHudContext(ctx.hudManager) === 'world' &&
          (tap || swipe)
        tc.settleUtilityBar(commit ? !tc.utilityBarCollapsed : tc.utilityBarCollapsed)
        if (commit) triggerMobileHaptic('tap', tc.hapticsEnabled)
        ctx.hudManager.syncPublishedState()
        return
      }
      ctx.hudManager.handleHudMouseUp?.(screenX, screenY, 0)
      ctx.handlePointerUp(0)
      return
    case 'world':
      ctx.hudManager.handleHudMouseUp?.(screenX, screenY, 0)
      ctx.handlePointerUp(0)
      return
  }
}

/** Lift every tracked finger (e.g. `touchcancel` storms, orientation change, focus loss). */
export function cancelAllTouches(ctx: CommandMapperContext, nowMs = performance.now()): void {
  for (const pid of Array.from(ctx.activeTouches.keys())) {
    const entry = ctx.activeTouches.get(pid)!
    ctx.handleTouchEnd(pid - TOUCH_POINTER_ID_OFFSET, entry.lastX, entry.lastY, nowMs, true)
  }
}

function hasActiveTouchKind(ctx: CommandMapperContext, kind: ActiveTouchKind): boolean {
  for (const entry of ctx.activeTouches.values()) {
    if (entry.kind === kind) return true
  }
  return false
}

function isHoldingActiveTouchSkillCast(ctx: CommandMapperContext): boolean {
  for (const entry of ctx.activeTouches.values()) {
    if (
      entry.kind === 'skillWheel' &&
      !entry.isSatellite &&
      entry.slot &&
      entry.slot.skillId >= 0 &&
      !isAuraSkill(entry.slot.skillId)
    ) {
      return true
    }
  }
  return false
}

function selectTouchWheelSkill(ctx: CommandMapperContext, slot: SkillWheelSlotDescriptor): void {
  const hotkeys = ctx.hudManager.hotkeys
  if (slot.hand === 'left') {
    if (hotkeys.leftSkillId !== slot.skillId) {
      hotkeys.leftSkillId = slot.skillId
      ctx.hudManager.commandSink?.selectSkill?.('left', slot.skillId)
    }
    if (ctx.world.self) {
      ctx.world.self.leftSkill = slot.skillId
    }
  } else if (slot.skillId >= 0) {
    if (hotkeys.rightSkillId !== slot.skillId) {
      hotkeys.rightSkillId = slot.skillId
      ctx.hudManager.commandSink?.selectSkill?.('right', slot.skillId)
    }
    if (ctx.world.self) {
      ctx.world.self.rightSkill = slot.skillId
    }
  }
}

/** Release-to-cast for a vector-aimed skill wheel press (#1967). */
export function castTouchSkillAtScreen(ctx: CommandMapperContext, slot: SkillWheelSlotDescriptor, targetScreenX: number, targetScreenY: number, nowMs = performance.now()): void {
  if (slot.skillId < 0 || isAuraSkill(slot.skillId)) return
  const target = ctx.resolveLiveCursorSubtile(targetScreenX, targetScreenY)
  if (slot.hand === 'left') {
    const prevShift = ctx.shiftHeld
    ctx.shiftHeld = true
    try {
      ctx.triggerPrimaryWorldAction(target.x, target.y, null, nowMs, false)
    } finally {
      ctx.shiftHeld = prevShift
    }
  } else if (slot.skillId > 0) {
    ctx.triggerSecondaryWorldAction(target.x, target.y, null, nowMs, false, slot.skillId)
  }
}

/**
 * Emit a forward `Move` six subtiles along the joystick vector (#1966), honouring the 1.13c
 * hold-walk frame gate and syncing walk/run from the stick deflection.
 */
function emitJoystickMove(ctx: CommandMapperContext, nowMs: number): boolean {
  const tc = getTouchControls(ctx)
  if (!tc?.joystick.active || tc.joystick.magnitude <= 0) return false
  if (isHoldingActiveTouchSkillCast(ctx)) return false
  if (nowMs - ctx.lastJoystickMoveMs < TOUCH_JOYSTICK_REPEAT_MS) return false
  if (ctx.isPlayerBusyCasting(nowMs, 0)) return false
  const self = selfSubtile(ctx)
  if (self.x === 0 && self.y === 0) return false
  const joyTarget = computeJoystickWorldSubTileTarget(self.x, self.y, tc.joystick.dx, tc.joystick.dy, 6)
  const isRunning = tc.joystick.locomotionMode === 'run' && !ctx.isStaminaExhausted()
  const walkAdj = ctx.applyWalkAdjust113c(self.x, self.y, joyTarget.x, joyTarget.y, isRunning, 'hold', nowMs)
  if (!walkAdj.accepted) return false
  ctx.lastJoystickMoveMs = nowMs
  ctx.cancelActiveNpcOrStashForWorldAction(null, self.x, self.y, nowMs)
  ctx.clearPendingItemPickup()
  ctx.pendingNpcInteractId = null
  ctx.pendingObjectInteractId = null
  ctx.pendingWarpInteractId = null
  ctx.world.cancelPendingMeleeAttack?.()
  const path = ctx.computeLocalPath(walkAdj.x, walkAdj.y, isRunning)
  ctx.dispatchRateLimited({ type: 'Move', run: isRunning, to: { x: walkAdj.x, y: walkAdj.y } }, nowMs, path)
  return true
}

/** Joystick released: stop local prediction and plant the character where it stands (#1966). */
export function stopTouchLocomotion(ctx: CommandMapperContext, nowMs: number): void {
  ctx.lastJoystickMoveMs = -Infinity
  const wasMoving = Boolean(ctx.predictor?.getSnapshot().moving)
  ctx.rateLimiter.clearPendingMove()
  ctx.predictor?.stop()
  if (!wasMoving) return
  const self = selfSubtile(ctx)
  if (self.x === 0 && self.y === 0) return
  const x = Math.round(self.x)
  const y = Math.round(self.y)
  ctx.dispatchRateLimited({ type: 'Move', run: false, to: { x, y } }, nowMs, [{ x, y }])
}

/**
 * Context `[A]` / label tap (#1967): pick up an item, talk to an NPC, operate an object or
 * take a warp, reusing the exact 1.13c left-click interaction pipeline (walk-to + deferred interact).
 */
export function touchContextInteract(ctx: CommandMapperContext, id: number, kind: InteractableCandidateKind, nowMs = performance.now()): DispatchedCommandRecord | null {
  const unit = ctx.world.getUnit?.(TOUCH_KIND_TO_UNIT_TYPE[kind] as never, id)
  if (!unit) return null
  return ctx.triggerPrimaryWorldAction(unit.x, unit.y, unit, nowMs, false)
}

function refreshTouchTargets(ctx: CommandMapperContext, tc: TouchControlsHud): GroundLootCandidateInput[] {
  if (typeof ctx.world.listUnits !== 'function') return []
  ctx.syncCameraState()
  const ps = selfScreen(ctx)
  const monsters: ConeMonsterCandidate[] = []
  const interactables: ConeInteractableCandidate[] = []
  const groundItems: GroundLootCandidateInput[] = []
  for (const unit of ctx.world.listUnits()) {
    if (unit.unitType === 'player') continue
    const scr = ctx.cameraSubtileToScreen(unit.x, unit.y)
    if (unit.unitType === 'monster') {
      if (ctx.isTownOrInteractiveNpc(unit)) {
        interactables.push({ id: unit.id, kind: 'npc', label: unit.name ?? '', screenX: scr.x, screenY: scr.y })
        continue
      }
      if (ctx.isFriendlySummonOrPet(unit) || ctx.isMonsterDead(unit)) continue
      if (isUnitTargetableCleared113c(unit)) continue
      monsters.push({
        unitId: unit.id,
        name: unit.name ?? '',
        screenX: scr.x,
        screenY: scr.y,
        hp: Math.max(0, unit.lifePct ?? 100),
        maxHp: 100,
      })
    } else if (unit.unitType === 'item') {
      const quality = D2_ITEM_QUALITY_NAMES[unit.quality ?? 2] ?? 'normal'
      const candidate: GroundLootCandidateInput = {
        id: unit.id,
        code: unit.itemCode,
        label: unit.name ?? unit.itemCode ?? '',
        quality,
        screenX: scr.x,
        screenY: scr.y,
      }
      groundItems.push(candidate)
      interactables.push({ id: unit.id, kind: 'item', label: candidate.label, screenX: scr.x, screenY: scr.y })
    } else if (unit.unitType === 'object') {
      if (!isObjectSelectableInMode(unit.classId, unit.mode)) continue
      interactables.push({ id: unit.id, kind: 'object', label: unit.name ?? '', screenX: scr.x, screenY: scr.y })
    } else if (unit.unitType === 'tile') {
      interactables.push({ id: unit.id, kind: 'warp', label: unit.name ?? '', screenX: scr.x, screenY: scr.y })
    }
  }
  tc.updateTargets(ps.x, ps.y, monsters, interactables)
  return groundItems
}

/** Per-tick touch upkeep: cone targets, skill hold repeat, joystick hold loop, loot queue, auto-pickup. */
export function tickTouchControls(ctx: CommandMapperContext, nowMs: number): void {
  const tc = getTouchControls(ctx)
  if (!tc?.enabled) return
  const hasListUnits = typeof ctx.world.listUnits === 'function'
  const groundItems = hasListUnits ? refreshTouchTargets(ctx, tc) : []
  for (const entry of ctx.activeTouches.values()) {
    if (entry.kind !== 'skillWheel' || !entry.slot) continue
    if (entry.isSatellite) {
      if (!entry.longPressTriggered && !entry.aiming && nowMs - entry.startMs >= TOUCH_SATELLITE_LONG_PRESS_MS) {
        entry.longPressTriggered = true
        tc.openWheelSkillPicker(entry.slot.hotkeyIndex)
        triggerMobileHaptic('tap', tc.hapticsEnabled)
        ctx.hudManager.syncPublishedState()
      }
      continue
    }
    if (nowMs - entry.lastRepeatMs < TOUCH_SKILL_REPEAT_MS) continue
    if (ctx.isPlayerBusyCasting(nowMs, entry.slot.skillId)) continue
    entry.lastRepeatMs = nowMs
    entry.castDuringHold = true
    if (entry.aiming && tc.vectorAim?.active) {
      ctx.castTouchSkillAtScreen(entry.slot, tc.vectorAim.targetScreenX, tc.vectorAim.targetScreenY, nowMs)
    } else {
      ctx.castTouchWheelSkill(entry.slot, nowMs)
    }
  }
  if (tc.joystick.active && tc.joystick.pointerId !== MOUSE_JOYSTICK_POINTER_ID) {
    emitJoystickMove(ctx, nowMs)
  }
  if (!hasListUnits) return
  const ps = selfScreen(ctx)
  tc.updateFootLootQueue(ps.x, ps.y, groundItems)
  if (!tc.autoPickupGoldAndPotions || ctx.pendingItemPickupId !== null) return
  const belt = ctx.hudManager.belt
  let beltHasSpace = false
  for (let row = 0; row < Math.max(1, belt.maxRows) && !beltHasSpace; row++) {
    for (let col = 0; col < 4; col++) {
      if (!belt.getSlot(col, row)) {
        beltHasSpace = true
        break
      }
    }
  }
  const picks = collectAutoPickupCandidates(ps.x, ps.y, groundItems, { enabled: true, beltHasSpace })
  for (const pick of picks) {
    const last = ctx.autoPickupAttemptAtMs.get(pick.id) ?? -Infinity
    if (nowMs - last < TOUCH_AUTO_PICKUP_COOLDOWN_MS) continue
    ctx.autoPickupAttemptAtMs.set(pick.id, nowMs)
    const unit = ctx.world.getUnit('item', pick.id)
    if (!unit) continue
    ctx.dispatchRateLimited({ type: 'ItemPickup', itemId: unit.id, toCursor: false }, nowMs)
    break
  }
  if (ctx.autoPickupAttemptAtMs.size > 256) {
    for (const [id, at] of ctx.autoPickupAttemptAtMs) {
      if (nowMs - at > 10_000) ctx.autoPickupAttemptAtMs.delete(id)
    }
  }
}
