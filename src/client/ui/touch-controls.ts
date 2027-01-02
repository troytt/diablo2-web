/**
 * Diablo II: Resurrected (D2R) Mobile Twin-Stick, Cone Targeting, Compact Center HUD & 6x2 Skill Wheel
 * (`src/client/ui/touch-controls.ts`, Phase 2 Issue #1382 & Phase 3 Issue #1383).
 */

import {
  DEFAULT_MOBILE_JOYSTICK_MODE,
  DEFAULT_SKILL_WHEEL_BANK_MODE,
  normalizeMobileJoystickMode,
  type HudLayoutMode,
  type MobileJoystickMode,
  type SkillWheelBankMode,
} from '../settings/client-settings.ts'
import type { D2FontRenderer } from './font.ts'
import { computeCompactD2rHudMetrics } from './touch/compact-hud-layout.ts'
import { drawTouchCompactD2rHudAndWheel } from './touch/compact-hud-renderer.ts'
import {
  drawTouchWorldConeAndTargetOverlay,
  isDirectionalAimSkill,
  selectBestConeTargets,
} from './touch/cone-targeting.ts'
import {
  clampJoystickAnchor,
  computeDefaultJoystickAnchor,
  computeJoystickVector,
  createIdleJoystickState,
  drawTouchJoystick,
  hitTestJoystickLockButton,
} from './touch/joystick.ts'
import { detectMobileTouchEnvironment, matchCachedMedia } from './touch/stone-primitives.ts'
import type { TouchControlsContext } from './touch/touch-context.ts'
import { buildFootLootQueue } from './touch/touch-ground-loot.ts'
import { drawTouchSelectedItemContextOverlay } from './touch/touch-item-context.ts'
import {
  DEFAULT_CONE_HALF_ANGLE_RAD,
  DEFAULT_CONE_MAX_SCREEN_RANGE,
  DEFAULT_INTERACT_MAX_SCREEN_RANGE,
  JOYSTICK_FIXED_HIT_PADDING,
  JOYSTICK_LOCK_FEEDBACK_MS,
  JOYSTICK_OUTER_RADIUS,
  type CompactD2rHudState,
  type ConeInteractableCandidate,
  type ConeMonsterCandidate,
  type ConeTargetSelectionResult,
  type DynamicJoystickState,
  type FootLootCandidate,
  type GroundLootCandidateInput,
  type JoystickLockChangeEvent,
  type ScoredMonsterTarget,
  type SelectedItemContextOverlayContext,
  type SkillWheelSlotDescriptor,
  type TouchActionBarLayout,
  type TouchGroundLabelBox,
  type TouchSelectedPanelItem,
  type TouchWheelHotkeysInput,
  type VectorAimState,
} from './touch/touch-types.ts'

export class TouchControlsHud implements TouchControlsContext {
  private _enabled: boolean = detectMobileTouchEnvironment()
  private _manualOverride: boolean | null = null
  private _hudLayoutMode: HudLayoutMode = 'auto'

  /** Whether mobile/touch twin-stick overlay is active. */
  get enabled(): boolean {
    return this._enabled
  }
  set enabled(val: boolean) {
    const next = Boolean(val)
    this._enabled = next
    this._manualOverride = next
    if (!next) {
      this.resetTransientState()
    }
  }

  /** HUD layout mode (`'auto' | 'classic' | 'compact-d2r'`). */
  get hudLayoutMode(): HudLayoutMode {
    return this._hudLayoutMode
  }
  set hudLayoutMode(mode: HudLayoutMode) {
    this.applyHudLayoutMode(mode)
  }

  /**
   * Apply a user-selected `HudLayoutMode` (`'auto' | 'classic' | 'compact-d2r'`) and synchronize
   * touch control activation immediately against `win`.
   */
  applyHudLayoutMode(
    mode: HudLayoutMode,
    win: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  ): boolean {
    const normalized: HudLayoutMode =
      mode === 'classic' || mode === 'compact-d2r' || mode === 'auto' ? mode : 'auto'
    this._hudLayoutMode = normalized
    this._manualOverride = null
    return this.syncFromEnvironment(win)
  }

  /**
   * Reset all transient touch interaction state (active joystick, vector aim, locked targets,
   * tap-selected item, foot loot queue, and skill wheel bank) when touch HUD is turned off.
   */
  resetTransientState(): void {
    if (this.joystick.active || this.joystick.pointerId !== null || this.joystick.locomotionMode !== 'idle') {
      this.joystick =
        this._joystickMode === 'fixed'
          ? createIdleJoystickState(this.joystick.originX, this.joystick.originY)
          : createIdleJoystickState()
    }
    this.vectorAim = null
    this.lockedMonster = null
    this.lockedInteractable = null
    this.selectedPanelItem = null
    this.utilityMenuExpanded = false
    this.wheelPickerSlotIndex = null
    this.l2HeldPointers.clear()
    if (this.footLootQueue.length > 0) {
      this.footLootQueue = []
    }
    if (this.activeGroundLabelBoxes.length > 0) {
      this.activeGroundLabelBoxes = []
    }
    this.activeSkillBank = 0
  }

  /**
   * Synchronize `enabled` with the browser's mobile/touch environment when `hudLayoutMode === 'auto'`.
   * Explicit user choices (`'classic'` or `'compact-d2r'`) and explicit `_manualOverride` take strict
   * priority over environment detection and are never wiped by window resizes.
   */
  syncFromEnvironment(
    win: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  ): boolean {
    if (this._hudLayoutMode === 'compact-d2r') {
      this._enabled = true
      return this._enabled
    }
    if (this._hudLayoutMode === 'classic') {
      this._enabled = false
      this.resetTransientState()
      return this._enabled
    }
    const envDetected = detectMobileTouchEnvironment(win)
    if (this._manualOverride !== null) {
      this._enabled = this._manualOverride
    } else {
      this._enabled = envDetected
    }
    if (!this._enabled) {
      this.resetTransientState()
    }
    return this._enabled
  }

  /**
   * Resolve a 6x2 Skill Wheel slot (`hotkeyIndex` `0..11`, i.e. `F1..F12` / `SKILL9..SKILL12`):
   * - Page 1 (`hotkeyIndex` `0..5`): Left-Hand shortcuts (`hand: 'left'`); Main Button `5` is `leftSkillId`,
   *   Satellites `0..4` (`F1..F5`) are bound left-hand skills (empty `-1` when unbound).
   * - Page 2 (`hotkeyIndex` `6..11`): Right-Hand shortcuts (`hand: 'right'`); Main Button `11` is `rightSkillId`,
   *   Satellites `6..10` (`F7..F11` / `SKILL9..SKILL11`) are bound right-hand skills (empty `-1` when unbound).
   */
  resolveWheelSlot(
    hotkeyIndex: number,
    hotkeys?: TouchWheelHotkeysInput | null,
    lang: string = 'CHI',
  ): SkillWheelSlotDescriptor {
    const custom = this.wheelSlots[hotkeyIndex]
    if (custom) return custom
    const isZh = lang !== 'ENG'
    const attackLabel = isZh ? '普通攻击' : 'Attack'
    const keyLabel = `F${hotkeyIndex + 1}`
    const pageHand: 'left' | 'right' = hotkeyIndex < 6 ? 'left' : 'right'
    if (!hotkeys) {
      const isMainSlot = hotkeyIndex === 5 || hotkeyIndex === 11
      return {
        hotkeyIndex,
        keyLabel,
        skillId: isMainSlot ? 0 : -1,
        name: isMainSlot ? attackLabel : keyLabel,
        hand: pageHand,
      }
    }
    const resolveName = (
      skillId: number,
      entry?: { readonly name?: string; readonly nameZh?: string },
    ): string => {
      if (isZh) {
        return entry?.nameZh || entry?.name || (skillId === 0 ? attackLabel : `#${skillId}`)
      }
      return entry?.name || entry?.nameZh || (skillId === 0 ? attackLabel : `#${skillId}`)
    }
    if (hotkeyIndex === 5) {
      const leftId = hotkeys.leftSkillId >= 0 ? hotkeys.leftSkillId : 0
      const entry = hotkeys.availableSkills?.find((s) => s.skillId === leftId)
      return {
        hotkeyIndex,
        keyLabel,
        skillId: leftId,
        name: resolveName(leftId, entry),
        hand: 'left',
        manaCost: entry?.manaCost,
        charges: entry?.charges,
        directionalAim: isDirectionalAimSkill(leftId),
      }
    }
    if (hotkeyIndex === 11) {
      const rightId = hotkeys.rightSkillId >= 0 ? hotkeys.rightSkillId : 0
      const entry = hotkeys.availableSkills?.find((s) => s.skillId === rightId)
      return {
        hotkeyIndex,
        keyLabel,
        skillId: rightId,
        name: resolveName(rightId, entry),
        hand: 'right',
        manaCost: entry?.manaCost,
        charges: entry?.charges,
        directionalAim: isDirectionalAimSkill(rightId),
      }
    }
    const bound =
      hotkeys.bindings?.get(keyLabel) ??
      (hotkeyIndex >= 8 ? hotkeys.bindings?.get(`SKILL${hotkeyIndex + 1}`) : undefined)
    if (bound && bound.skillId >= 0 && bound.side === pageHand) {
      const entry = hotkeys.availableSkills?.find((s) => s.skillId === bound.skillId)
      return {
        hotkeyIndex,
        keyLabel,
        skillId: bound.skillId,
        name: resolveName(bound.skillId, entry),
        hand: pageHand,
        manaCost: entry?.manaCost,
        charges: entry?.charges,
        directionalAim: isDirectionalAimSkill(bound.skillId),
      }
    }
    return {
      hotkeyIndex,
      keyLabel,
      skillId: -1,
      name: keyLabel,
      hand: pageHand,
    }
  }

  /** L2 Bank switching behavior (`'toggle'` on tap by default for mobile, or `'hold'` while pressed). */
  skillWheelBankMode: SkillWheelBankMode = DEFAULT_SKILL_WHEEL_BANK_MODE
  /** Active skill wheel bank: `0` = Bank 1 (Left Hand `F1–F6`), `1` = Bank 2 (Right Hand `F7–F12`). */
  activeSkillBank: 0 | 1 = 0
  /** Active pointers holding the L2/LT bank shift button when `skillWheelBankMode === 'hold'`. */
  readonly l2HeldPointers = new Set<number>()
  /** Custom 12-slot skill wheel descriptors (`F1..F12`). */
  wheelSlots: SkillWheelSlotDescriptor[] = []
  /** Active hold-to-drag vector aiming state for directional skills (e.g. Teleport, Blizzard). */
  vectorAim: VectorAimState | null = null
  /** Currently tap-locked panel item for Phase 4 (#1384) zero-drag inspection & context actions. */
  selectedPanelItem: TouchSelectedPanelItem | null = null
  /** Whether the secondary utility drawer (`[任务][佣兵][队伍][日志][聊天]`) is expanded. */
  utilityMenuExpanded = false
  /** Whether the top-right utility bar is collapsed to the single pull-out grip tab. */
  utilityBarCollapsed = false
  private utilityDrag: number | null = null
  private utilityAnim: { readonly from: number; readonly to: number; readonly startMs: number } | null = null

  get utilitySlide(): number {
    if (this.utilityDrag !== null) return this.utilityDrag
    const target = Number(this.utilityBarCollapsed)
    if (!this.utilityAnim) return target
    const elapsed = performance.now() - this.utilityAnim.startMs
    if (elapsed >= 160) {
      this.utilityAnim = null
      return target
    }
    const t = Math.max(0, Math.min(1, elapsed / 160))
    const eased = 1 - Math.pow(1 - t, 3)
    return this.utilityAnim.from + (this.utilityAnim.to - this.utilityAnim.from) * eased
  }

  get utilityMoving(): boolean {
    if (this.utilityDrag !== null) return true
    if (!this.utilityAnim) return false
    if (performance.now() - this.utilityAnim.startMs >= 160) {
      this.utilityAnim = null
      return false
    }
    return true
  }

  dragUtilityBar(delta: number): void {
    this.utilityAnim = null
    this.utilityDrag = Math.max(0, Math.min(1, Number(this.utilityBarCollapsed) + delta))
  }

  settleUtilityBar(collapsed: boolean): void {
    const from = this.utilitySlide
    this.utilityDrag = null
    this.utilityBarCollapsed = collapsed
    if (collapsed) {
      this.utilityMenuExpanded = false
    }
    const to = Number(collapsed)
    const reducedMotion =
      typeof window !== 'undefined' &&
      matchCachedMedia(window, '(prefers-reduced-motion: reduce)')
    if (reducedMotion || Math.abs(to - from) < 0.01) {
      this.utilityAnim = null
    } else {
      this.utilityAnim = { from, to, startMs: performance.now() }
    }
  }
  /** Currently opened satellite slot index (`0..4` on Page 1 or `6..10` on Page 2) in the Wheel Skill Picker Popup. */
  wheelPickerSlotIndex: number | null = null
  /** Latest non-overlapping spring-repulsion ground label boxes rendered this frame. */
  activeGroundLabelBoxes: TouchGroundLabelBox[] = []
  /** Priority-sorted foot-proximity ground loot queue for Phase 5 (#1385) sequential [拾取 A] pickup. */
  footLootQueue: FootLootCandidate[] = []
  /** Optional mobile walk-over auto-pickup for gold and beltable potions. */
  autoPickupGoldAndPotions = false
  /** Whether mobile haptic vibration feedback is enabled (Phase 6, Issue #1386). */
  hapticsEnabled = true

  joystick: DynamicJoystickState = createIdleJoystickState()
  /** @internal */ _joystickMode: MobileJoystickMode = DEFAULT_MOBILE_JOYSTICK_MODE
  private _fixedAnchorRatio: { readonly rx: number; readonly ry: number } | null = null
  private _hasUserMovedJoystick = false
  /** @internal */ _lastViewportWidth = 1068
  /** @internal */ _lastViewportHeight = 600
  lockChangedAtMs = -Infinity
  lockFeedbackUntilMs = -Infinity
  onJoystickLockChange?: ((event: JoystickLockChangeEvent) => void) | undefined
  lastFacingAngleRad: number = -Math.PI / 5
  lockedMonster: ScoredMonsterTarget | null = null
  lockedInteractable: ConeInteractableCandidate | null = null
  coneHalfAngleRad: number = DEFAULT_CONE_HALF_ANGLE_RAD

  get joystickMode(): MobileJoystickMode {
    return this._joystickMode
  }

  set joystickMode(mode: MobileJoystickMode) {
    this._joystickMode = normalizeMobileJoystickMode(mode, DEFAULT_MOBILE_JOYSTICK_MODE)
  }

  get fixedAnchorRatio(): { readonly rx: number; readonly ry: number } | null {
    return this._fixedAnchorRatio
  }

  isLockFeedbackActive(nowMs: number = performance.now()): boolean {
    return Number.isFinite(this.lockFeedbackUntilMs) && nowMs < this.lockFeedbackUntilMs
  }

  private resolveFixedAnchor(
    logicalWidth: number,
    logicalHeight: number,
  ): { readonly x: number; readonly y: number } {
    if (this._fixedAnchorRatio !== null) {
      return clampJoystickAnchor(
        this._fixedAnchorRatio.rx * logicalWidth,
        this._fixedAnchorRatio.ry * logicalHeight,
        logicalWidth,
        logicalHeight,
        this.compactHudActive,
      )
    }
    return computeDefaultJoystickAnchor(logicalWidth, logicalHeight, this.compactHudActive)
  }

  syncViewport(logicalWidth: number, logicalHeight: number): void {
    if (!Number.isFinite(logicalWidth) || !Number.isFinite(logicalHeight) || logicalWidth <= 0 || logicalHeight <= 0) {
      return
    }
    this._lastViewportWidth = logicalWidth
    this._lastViewportHeight = logicalHeight
    if (this._joystickMode === 'fixed') {
      const anchor = this.resolveFixedAnchor(logicalWidth, logicalHeight)
      if (this.joystick.active && this.joystick.pointerId !== null) {
        this.joystick = computeJoystickVector(
          anchor.x,
          anchor.y,
          this.joystick.currentX,
          this.joystick.currentY,
          this.joystick.pointerId,
          JOYSTICK_OUTER_RADIUS,
          this.lastFacingAngleRad,
        )
      } else {
        this.joystick = {
          ...createIdleJoystickState(anchor.x, anchor.y),
          angleRad: this.lastFacingAngleRad,
        }
      }
      return
    }
    if (!this._hasUserMovedJoystick && !this.joystick.active) {
      const anchor = computeDefaultJoystickAnchor(logicalWidth, logicalHeight, this.compactHudActive)
      this.joystick = {
        ...createIdleJoystickState(anchor.x, anchor.y),
        angleRad: this.lastFacingAngleRad,
      }
    }
  }

  applyJoystickSettings(
    mode: MobileJoystickMode | undefined,
    anchorRx: number | undefined,
    anchorRy: number | undefined,
    logicalWidth: number = this._lastViewportWidth,
    logicalHeight: number = this._lastViewportHeight,
    nowMs: number = performance.now(),
    showFeedback: boolean = false,
  ): JoystickLockChangeEvent {
    if (Number.isFinite(logicalWidth) && logicalWidth > 0) this._lastViewportWidth = logicalWidth
    if (Number.isFinite(logicalHeight) && logicalHeight > 0) this._lastViewportHeight = logicalHeight
    const prevMode = this._joystickMode
    const nextMode = normalizeMobileJoystickMode(mode, DEFAULT_MOBILE_JOYSTICK_MODE)
    if (
      typeof anchorRx === 'number' &&
      Number.isFinite(anchorRx) &&
      typeof anchorRy === 'number' &&
      Number.isFinite(anchorRy)
    ) {
      this._fixedAnchorRatio = { rx: anchorRx, ry: anchorRy }
    } else if (anchorRx === undefined && anchorRy === undefined && nextMode === 'floating') {
      this._fixedAnchorRatio = null
    }
    this._joystickMode = nextMode
    if (nextMode === 'fixed') {
      let target: { readonly x: number; readonly y: number }
      if (prevMode !== 'fixed' && this._hasUserMovedJoystick) {
        target = clampJoystickAnchor(
          this.joystick.originX,
          this.joystick.originY,
          this._lastViewportWidth,
          this._lastViewportHeight,
          this.compactHudActive,
        )
        this._fixedAnchorRatio = {
          rx: Math.round((target.x / Math.max(1, this._lastViewportWidth)) * 10000) / 10000,
          ry: Math.round((target.y / Math.max(1, this._lastViewportHeight)) * 10000) / 10000,
        }
      } else if (this._fixedAnchorRatio !== null) {
        target = this.resolveFixedAnchor(this._lastViewportWidth, this._lastViewportHeight)
      } else {
        target = computeDefaultJoystickAnchor(
          this._lastViewportWidth,
          this._lastViewportHeight,
          this.compactHudActive,
        )
        this._fixedAnchorRatio = {
          rx: Math.round((target.x / Math.max(1, this._lastViewportWidth)) * 10000) / 10000,
          ry: Math.round((target.y / Math.max(1, this._lastViewportHeight)) * 10000) / 10000,
        }
      }
      if (!this.joystick.active) {
        this.joystick = {
          ...createIdleJoystickState(target.x, target.y),
          angleRad: this.lastFacingAngleRad,
        }
      }
    } else if (prevMode === 'fixed') {
      this._hasUserMovedJoystick = false
    }
    if (showFeedback && nextMode !== prevMode) {
      this.lockChangedAtMs = nowMs
      this.lockFeedbackUntilMs = nowMs + JOYSTICK_LOCK_FEEDBACK_MS
    }
    return {
      mode: this._joystickMode,
      ...(this._fixedAnchorRatio !== null
        ? { anchorRx: this._fixedAnchorRatio.rx, anchorRy: this._fixedAnchorRatio.ry }
        : {}),
    }
  }

  toggleJoystickLock(
    logicalWidth: number = this._lastViewportWidth,
    logicalHeight: number = this._lastViewportHeight,
    nowMs: number = performance.now(),
  ): JoystickLockChangeEvent {
    if (Number.isFinite(logicalWidth) && logicalWidth > 0) this._lastViewportWidth = logicalWidth
    if (Number.isFinite(logicalHeight) && logicalHeight > 0) this._lastViewportHeight = logicalHeight
    const nextMode: MobileJoystickMode = this._joystickMode === 'fixed' ? 'floating' : 'fixed'
    if (nextMode === 'fixed') {
      const target = this._hasUserMovedJoystick
        ? clampJoystickAnchor(
            this.joystick.originX,
            this.joystick.originY,
            this._lastViewportWidth,
            this._lastViewportHeight,
            this.compactHudActive,
          )
        : this._fixedAnchorRatio !== null
          ? this.resolveFixedAnchor(this._lastViewportWidth, this._lastViewportHeight)
          : computeDefaultJoystickAnchor(
              this._lastViewportWidth,
              this._lastViewportHeight,
              this.compactHudActive,
            )
      this._fixedAnchorRatio = {
        rx: Math.round((target.x / Math.max(1, this._lastViewportWidth)) * 10000) / 10000,
        ry: Math.round((target.y / Math.max(1, this._lastViewportHeight)) * 10000) / 10000,
      }
      this._joystickMode = 'fixed'
      this.joystick = {
        ...createIdleJoystickState(target.x, target.y),
        angleRad: this.lastFacingAngleRad,
      }
    } else {
      this._joystickMode = 'floating'
      this._hasUserMovedJoystick = false
    }
    this.lockChangedAtMs = nowMs
    this.lockFeedbackUntilMs = nowMs + JOYSTICK_LOCK_FEEDBACK_MS
    const event: JoystickLockChangeEvent = {
      mode: this._joystickMode,
      ...(this._fixedAnchorRatio !== null
        ? { anchorRx: this._fixedAnchorRatio.rx, anchorRy: this._fixedAnchorRatio.ry }
        : {}),
    }
    this.onJoystickLockChange?.(event)
    return event
  }

  hitTestLockButton(
    x: number,
    y: number,
    logicalWidth: number,
    logicalHeight: number,
    leftPanelOpen: boolean,
    beltExpanded = false,
  ): boolean {
    if (!this.enabled || leftPanelOpen || this.joystick.active) return false
    if (this.compactHudActive) {
      const m = computeCompactD2rHudMetrics(logicalWidth, logicalHeight)
      if (x >= m.barX && x <= m.barX + m.barWidth && y >= m.barY + 16) return false
      if (
        beltExpanded &&
        x >= m.popbeltDrawer.x &&
        x <= m.popbeltDrawer.x + m.popbeltDrawer.width &&
        y >= m.popbeltDrawer.y &&
        y <= m.popbeltDrawer.y + m.popbeltDrawer.height
      ) {
        return false
      }
    }
    return hitTestJoystickLockButton(
      x,
      y,
      this.joystick.originX,
      this.joystick.originY,
      logicalWidth,
      logicalHeight,
    )
  }

  /** Whether the D2R 524px Compact Center Bar & 6x2 Skill Wheel should replace the 800px PC bottom bar. */
  get compactHudActive(): boolean {
    if (this.hudLayoutMode === 'compact-d2r') return true
    if (this.hudLayoutMode === 'classic') return false
    return this.enabled
  }

  openWheelSkillPicker(hotkeyIndex: number): void {
    if (!Number.isInteger(hotkeyIndex) || hotkeyIndex < 0 || hotkeyIndex > 11) return
    this.wheelPickerSlotIndex = hotkeyIndex
    this.activeSkillBank = hotkeyIndex >= 6 ? 1 : 0
  }

  closeWheelSkillPicker(): void {
    this.wheelPickerSlotIndex = null
  }

  toggleSkillBank(): 0 | 1 {
    this.wheelPickerSlotIndex = null
    this.activeSkillBank = this.activeSkillBank === 0 ? 1 : 0
    return this.activeSkillBank
  }

  beginL2BankPress(pointerId: number): 0 | 1 {
    if (this.skillWheelBankMode === 'hold') {
      this.l2HeldPointers.add(pointerId)
      this.activeSkillBank = 1
      return this.activeSkillBank
    }
    return this.toggleSkillBank()
  }

  endL2BankPress(pointerId: number): boolean {
    if (!this.l2HeldPointers.has(pointerId)) return false
    this.l2HeldPointers.delete(pointerId)
    if (this.skillWheelBankMode === 'hold' && this.l2HeldPointers.size === 0) {
      this.activeSkillBank = 0
    }
    return true
  }

  beginVectorAim(
    pointerId: number,
    hotkeyIndex: number,
    skillId: number,
    originX: number,
    originY: number,
    playerScreenX: number,
    playerScreenY: number,
  ): void {
    this.vectorAim = {
      active: true,
      pointerId,
      hotkeyIndex,
      skillId,
      originX,
      originY,
      targetScreenX: playerScreenX,
      targetScreenY: playerScreenY,
    }
  }

  updateVectorAim(
    pointerId: number,
    currentX: number,
    currentY: number,
    playerScreenX: number,
    playerScreenY: number,
    maxDragR: number = 64,
    maxWorldSpreadPx: number = 240,
  ): boolean {
    if (!this.vectorAim || !this.vectorAim.active || this.vectorAim.pointerId !== pointerId) {
      return false
    }
    const dx = currentX - this.vectorAim.originX
    const dy = currentY - this.vectorAim.originY
    const dist = Math.hypot(dx, dy)
    const ratio = Math.min(1, dist / Math.max(1, maxDragR))
    const ux = dist > 1e-3 ? dx / dist : 0
    const uy = dist > 1e-3 ? dy / dist : 0
    this.vectorAim = {
      ...this.vectorAim,
      targetScreenX: Math.round(playerScreenX + ux * ratio * maxWorldSpreadPx),
      targetScreenY: Math.round(playerScreenY + uy * ratio * maxWorldSpreadPx * 0.65),
    }
    return true
  }

  endVectorAim(pointerId: number): VectorAimState | null {
    if (!this.vectorAim || this.vectorAim.pointerId !== pointerId) return null
    const finished = this.vectorAim
    this.vectorAim = null
    return finished
  }

  isInLeftJoystickZone(
    x: number,
    y: number,
    logicalWidth: number,
    logicalHeight: number,
    leftPanelOpen: boolean,
    beltExpanded = false,
  ): boolean {
    if (!this.enabled || leftPanelOpen) return false
    if (this.compactHudActive) {
      const m = computeCompactD2rHudMetrics(logicalWidth, logicalHeight)
      if (x >= m.barX && x <= m.barX + m.barWidth && y >= m.barY + 16) return false
      if (
        beltExpanded &&
        x >= m.popbeltDrawer.x &&
        x <= m.popbeltDrawer.x + m.popbeltDrawer.width &&
        y >= m.popbeltDrawer.y &&
        y <= m.popbeltDrawer.y + m.popbeltDrawer.height
      ) {
        return false
      }
    }
    if (this._joystickMode === 'fixed') {
      const anchor = clampJoystickAnchor(
        this.joystick.originX,
        this.joystick.originY,
        logicalWidth,
        logicalHeight,
        this.compactHudActive,
      )
      return (
        Math.hypot(x - anchor.x, y - anchor.y) <=
        JOYSTICK_OUTER_RADIUS + JOYSTICK_FIXED_HIT_PADDING
      )
    }
    return (
      x >= 0 &&
      x <= logicalWidth * 0.35 &&
      y >= logicalHeight * 0.35 &&
      y <= logicalHeight
    )
  }

  handlePointerDown(
    pointerId: number,
    x: number,
    y: number,
    logicalWidth: number,
    logicalHeight: number,
    leftPanelOpen: boolean,
    beltExpanded = false,
  ): boolean {
    if (this.joystick.active && this.joystick.pointerId !== pointerId) {
      return false
    }
    if (!this.isInLeftJoystickZone(x, y, logicalWidth, logicalHeight, leftPanelOpen, beltExpanded)) {
      return false
    }
    if (this._joystickMode === 'fixed') {
      const anchor = clampJoystickAnchor(
        this.joystick.originX,
        this.joystick.originY,
        logicalWidth,
        logicalHeight,
        this.compactHudActive,
      )
      this.joystick = computeJoystickVector(
        anchor.x,
        anchor.y,
        x,
        y,
        pointerId,
        JOYSTICK_OUTER_RADIUS,
        this.lastFacingAngleRad,
      )
      if (this.joystick.magnitude > 0) {
        this.lastFacingAngleRad = this.joystick.angleRad
      }
      return true
    }
    const clampedOriginX = Math.max(
      JOYSTICK_OUTER_RADIUS + 14,
      Math.min(logicalWidth * 0.3, x),
    )
    const clampedOriginY = Math.max(
      logicalHeight * 0.42,
      Math.min(logicalHeight - JOYSTICK_OUTER_RADIUS - 20, y),
    )
    this._hasUserMovedJoystick = true
    this.joystick = computeJoystickVector(
      clampedOriginX,
      clampedOriginY,
      x,
      y,
      pointerId,
      JOYSTICK_OUTER_RADIUS,
      this.lastFacingAngleRad,
    )
    if (this.joystick.magnitude > 0) {
      this.lastFacingAngleRad = this.joystick.angleRad
    }
    return true
  }

  handlePointerMove(pointerId: number, x: number, y: number): boolean {
    if (!this.joystick.active || this.joystick.pointerId !== pointerId) {
      return false
    }
    this.joystick = computeJoystickVector(
      this.joystick.originX,
      this.joystick.originY,
      x,
      y,
      pointerId,
      JOYSTICK_OUTER_RADIUS,
      this.lastFacingAngleRad,
    )
    if (this.joystick.magnitude > 0) {
      this.lastFacingAngleRad = this.joystick.angleRad
    }
    return true
  }

  handlePointerUp(pointerId: number): boolean {
    if (!this.joystick.active || this.joystick.pointerId !== pointerId) {
      return false
    }
    this.joystick = createIdleJoystickState(this.joystick.originX, this.joystick.originY)
    this.joystick = {
      ...this.joystick,
      angleRad: this.lastFacingAngleRad,
    }
    return true
  }

  updateTargets(
    playerScreenX: number,
    playerScreenY: number,
    monsters: readonly ConeMonsterCandidate[],
    interactables: readonly ConeInteractableCandidate[] = [],
  ): ConeTargetSelectionResult {
    const activeAngle =
      this.joystick.active && this.joystick.magnitude > 0
        ? this.joystick.angleRad
        : this.lastFacingAngleRad
    const prevLockedId = this.lockedMonster?.candidate.unitId ?? null
    const result = selectBestConeTargets(
      playerScreenX,
      playerScreenY,
      activeAngle,
      monsters,
      interactables,
      this.coneHalfAngleRad,
      DEFAULT_CONE_MAX_SCREEN_RANGE,
      DEFAULT_INTERACT_MAX_SCREEN_RANGE,
      prevLockedId,
    )
    this.lockedMonster = result.lockedMonster
    this.lockedInteractable = result.lockedInteractable
    return result
  }

  drawWorldConeAndTargetOverlay(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    playerScreenX: number,
    playerScreenY: number,
  ): void {
    drawTouchWorldConeAndTargetOverlay(this, ctx, font, playerScreenX, playerScreenY)
  }

  drawJoystick(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    lang: string = 'CHI',
    logicalWidth: number = this._lastViewportWidth,
    logicalHeight: number = this._lastViewportHeight,
    nowMs: number = performance.now(),
    mobileHudAtlas?: HTMLImageElement | undefined,
  ): void {
    drawTouchJoystick(this, ctx, font, lang, logicalWidth, logicalHeight, nowMs, mobileHudAtlas)
  }

  /**
   * Draw the Phase 3 (#1383) D2R 524px Compact Center Bar (1.13c Demon/Angel Gargoyle Island + 4x1/4x4 Belt),
   * Top-Right Utility Bar, and Bottom-Right 6x2 Skill Wheel (`F1–F6` / `F7–F12` + `LT/L2` + Context `[A]`),
   * or the zero-occlusion Panel Context Strip (`y >= panelOffsetY + 555`) when panels are open.
   */
  drawCompactD2rHudAndWheel(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    state: CompactD2rHudState,
  ): void {
    drawTouchCompactD2rHudAndWheel(this, ctx, font, state)
  }

  selectPanelItem(selected: TouchSelectedPanelItem | null): void {
    this.selectedPanelItem = selected
  }

  clearSelectedPanelItem(): void {
    this.selectedPanelItem = null
  }

  updateFootLootQueue(
    playerScreenX: number,
    playerScreenY: number,
    groundItems: readonly GroundLootCandidateInput[],
    maxPickupRadiusPx: number = DEFAULT_INTERACT_MAX_SCREEN_RANGE,
  ): FootLootCandidate[] {
    this.footLootQueue = buildFootLootQueue(
      playerScreenX,
      playerScreenY,
      groundItems,
      maxPickupRadiusPx,
    )
    return this.footLootQueue
  }

  popNextFootLoot(): FootLootCandidate | null {
    if (this.footLootQueue.length === 0) return null
    const next = this.footLootQueue[0]!
    this.footLootQueue = this.footLootQueue.slice(1)
    return next
  }

  drawSelectedItemContextOverlay(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    context: SelectedItemContextOverlayContext,
  ): TouchActionBarLayout | null {
    return drawTouchSelectedItemContextOverlay(this, ctx, font, context)
  }
}

export { computeCompactD2rHudMetrics, hitTestCompactD2rHud } from './touch/compact-hud-layout.ts'
export { scoreConeMonsterCandidate, selectBestConeTargets, toMonsterTargetHudInfo } from './touch/cone-targeting.ts'
export {
  clampJoystickAnchor,
  computeDefaultJoystickAnchor,
  computeJoystickLockButtonMetrics,
  computeJoystickVector,
  computeJoystickWorldSubTileTarget,
} from './touch/joystick.ts'
export {
  buildMobileSoftKeyboardInputAttrs,
  clampMobileDevicePixelRatio,
  evaluateMobileThermalFrameStep,
  resolveGoldQuickPresetAmount,
  syncMobileAudioVisibility,
  triggerMobileHaptic,
  unlockMobileAudioContext,
  type GoldQuickPreset,
} from './touch/mobile-platform.ts'
export { detectMobileTouchEnvironment } from './touch/stone-primitives.ts'
export {
  TOUCH_GROUND_LABEL_MIN_HEIGHT,
  buildFootLootQueue,
  collectAutoPickupCandidates,
  hitTestTouchGroundLabels,
  layoutTouchGroundLabels,
  resolveLootPriorityTier,
} from './touch/touch-ground-loot.ts'
export {
  allocateStatPointsBatch,
  buildTouchContextActions,
  computeTouchActionBarLayout,
  hitTestTouchActionBar,
  resolveEquippedComparisonCounterpart,
} from './touch/touch-item-context.ts'
export {
  COMPACT_HUD_WIDTH,
  JOYSTICK_FIXED_HIT_PADDING,
  JOYSTICK_LOCK_FEEDBACK_MS,
  JOYSTICK_OUTER_RADIUS,
  MOUSE_JOYSTICK_POINTER_ID,
  SKILL_WHEEL_MAIN_RADIUS,
  readSafeAreaInsetsLogical,
  type CompactHudHitResult,
  type CompactHudLayoutOptions,
  type ConeInteractableCandidate,
  type ConeMonsterCandidate,
  type GroundLootCandidateInput,
  type InteractableCandidateKind,
  type SkillWheelSlotDescriptor,
  type TouchActionBarLayout,
  type TouchContextActionKind,
  type TouchHudContext,
  type TouchSelectedPanelItem,
} from './touch/touch-types.ts'
