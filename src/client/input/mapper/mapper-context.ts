/** Pure type-only leaf contract and shared interfaces for `CommandMapper` companion modules. */

import type { LocalMovementPredictor } from '../../../common/path/movement-predictor.ts'
import type { SubTilePoint } from '../../../common/path/pathfind.ts'
import type { ClientCommand, Hand } from '../../../netproto/index.ts'
import type { AutomapView } from '../../automap/automap-view.ts'
import type { LevelView } from '../../map/level-view.ts'
import type { MapService } from '../../map/map-service.ts'
import type { OutboundRateLimiter, RateLimitAcquireResult } from '../../session/rate-limiter.ts'
import type { HudModel } from '../../ui-model/hud-model.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { InteractableCandidateKind, SkillWheelSlotDescriptor } from '../../ui/touch-controls.ts'
import type { ViewportProfile, ViewportResolution } from '../../view/viewport-profile.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import type { ClientWorld } from '../../world/client-world.ts'
import type { NpcInteractPhase113c, PressKind113c, WalkAdjustResult113c } from '../click-rules-113c.ts'

export interface CameraLike {
  readonly subX: number
  readonly subY: number
  readonly viewportProfile: ViewportProfile
  readonly panelShiftX?: number | undefined
  readonly shakeOffsetX?: number | undefined
  readonly shakeOffsetY?: number | undefined
  screenToSubtile(
    screenX: number,
    screenY: number,
    panelShiftX?: number,
  ): { readonly x: number; readonly y: number }
  subtileToScreen(
    subX: number,
    subY: number,
    panelShiftX?: number,
  ): { readonly x: number; readonly y: number }
  snapTo(subX: number, subY: number): void
  update(subX: number, subY: number): void
  setPanelShiftX?(panelShiftX: number): void
  setShakeOffset?(shakeOffsetX: number, shakeOffsetY: number): void
  resize(widthOrProfile: number | ViewportProfile | ViewportResolution, height?: number): void
}

export interface SkillHotkeyBinding {
  readonly skillId: number
  readonly hand: Hand
  readonly itemId?: number | undefined
}

export interface CommandMapperDeps {
  readonly world: ClientWorld
  readonly camera?: CameraLike | undefined
  readonly hudManager: HudManager
  readonly hudModel?: HudModel | undefined
  readonly predictor?: LocalMovementPredictor | undefined
  readonly mapService?: MapService | undefined
  readonly automapView?: AutomapView | undefined
  readonly rateLimiter?: OutboundRateLimiter | undefined
  readonly sendCommand: (cmd: ClientCommand, nowMs?: number) => void
  /** Optional hook to check if an external UI overlay (e.g. top toolbar / chat input) intercepted the point. */
  readonly isExternalUiIntercepted?: ((screenX: number, screenY: number) => boolean) | undefined
  /** Optional callback when Enter key toggles chat input. */
  readonly onToggleChatInput?: (() => void) | undefined
  /** Optional callback when Escape is pressed with no open HUD panels. */
  readonly onEscapeMenu?: (() => void) | undefined
  /** Optional callback when V key toggles MiniMap / full Automap mode. */
  readonly onToggleAutomapMode?: (() => void) | undefined
  /** Optional callback when F9 cycles Automap fade mode. */
  readonly onAutomapFade?: (() => void) | undefined
  /** Optional callback when F11 toggles Automap party display. */
  readonly onAutomapParty?: (() => void) | undefined
  /** Optional callback when F10 / F12 toggles Automap party names display. */
  readonly onAutomapNames?: (() => void) | undefined
  /** Optional callback when Space / Home re-centers the Automap. */
  readonly onAutomapCenter?: (() => void) | undefined
  /** Optional predicate returning true while the server room is authoritatively paused. */
  readonly isWorldPaused?: (() => boolean) | undefined
}

export interface PointerWorldTarget {
  readonly subtileX: number
  readonly subtileY: number
  readonly hoveredUnit: ClientUnit | null
}

export interface DispatchedCommandRecord {
  readonly command: ClientCommand
  readonly rateLimit: RateLimitAcquireResult
  readonly path: readonly SubTilePoint[]
}

export type ActiveTouchKind = 'joystick' | 'l2Hold' | 'skillWheel' | 'hud' | 'world'

export interface ActiveTouchEntry {
  readonly kind: ActiveTouchKind
  readonly startX: number
  readonly startY: number
  readonly startMs: number
  lastX: number
  lastY: number
  lastRepeatMs: number
  aiming: boolean
  readonly isSatellite?: boolean | undefined
  longPressTriggered?: boolean | undefined
  castDuringHold?: boolean | undefined
  readonly slot?: SkillWheelSlotDescriptor | undefined
  readonly utilityGesture?: {
    readonly grip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
    readonly travel: number
    readonly areaId: number
    maxDistance: number
  } | undefined
}

export interface PointerModifierState {
  readonly shiftKey?: boolean | undefined
  readonly ctrlKey?: boolean | undefined
  readonly altKey?: boolean | undefined
  /** Optional `MouseEvent.buttons` bitmask (bit 0 = LMB, bit 1 = RMB) used to clear missed `mouseup` latches. */
  readonly buttons?: number | undefined
}

/** Structural subset of `PlayAssists` used by `CommandMapper` companion modules (keeps this file a type-only leaf). */
interface PlayAssistsHandle {
  handleKey(event: {
    readonly key: string
    readonly repeat?: boolean | undefined
    readonly preventDefault?: (() => void) | undefined
  }): boolean
  reset(): void
  cancelPending(): void
  engageMonster(id: number): void
  showHoveredMonster(id: number | null): void
  noteManual(nowMs: number): void
}

/** Optional legacy automap hooks guarded by runtime `typeof` checks in keyboard routing. */
export type AutomapViewCompat = AutomapView & {
  resetManualPan?(): void
  toggleMiniMap?(): void
  cycleFadeMode?(): void
  toggleShowParty?(): void
  toggleShowPartyNames?(): void
}

/**
 * Strictly typed contract implemented directly by `CommandMapper` so companion modules
 * receive `this` with zero wrapper allocation and zero circular imports.
 */
export interface CommandMapperContext {
  readonly world: ClientWorld
  readonly camera: CameraLike
  readonly hudManager: HudManager
  readonly hudModel: HudModel | null
  readonly predictor: LocalMovementPredictor | null
  readonly mapService: MapService | null
  readonly automapView: AutomapView | null
  readonly rateLimiter: OutboundRateLimiter
  readonly sendCommand: (cmd: ClientCommand, nowMs?: number) => void
  readonly isExternalUiIntercepted?: ((screenX: number, screenY: number) => boolean) | undefined
  readonly onToggleChatInput?: (() => void) | undefined
  readonly onEscapeMenu?: (() => void) | undefined
  readonly onToggleAutomapMode?: (() => void) | undefined
  readonly onAutomapFade?: (() => void) | undefined
  readonly onAutomapParty?: (() => void) | undefined
  readonly onAutomapNames?: (() => void) | undefined
  readonly onAutomapCenter?: (() => void) | undefined
  readonly isWorldPaused?: (() => boolean) | undefined
  dispatchingFreshPress: boolean
  shiftKeyHeld: boolean
  customStandStillHeld: boolean
  altHeld: boolean
  ctrlHeld: boolean
  runKeyHeld: boolean
  lastNeedManaSpeechAtMs: number
  lastImpossibleSpeechAtMs: number
  lastNotInTownSpeechAtMs: number
  leftMouseDown: boolean
  rightMouseDown: boolean
  hasPointerMoved: boolean
  lastPointerX: number
  lastPointerY: number
  pointerDownX: number
  pointerDownY: number
  lastSyncedLeftPanel: string
  lastSyncedRightPanel: string
  lastSyncedPanelShiftX: number
  hoveredUnit: ClientUnit | null
  lockedPointerUnit: ClientUnit | null
  selectionLocked: boolean
  lockedTargetUnit: ClientUnit | null
  pressKind: PressKind113c
  pendingItemPickupId: number | null
  pendingItemPickupToInventory: boolean
  pendingNpcInteractId: number | null
  pendingObjectInteractId: number | null
  pendingPlayerInteractId: number | null
  pendingWarpInteractId: number | null
  lastDeferredRechaseAtMs: number
  nextWarpClickAllowedMs: number
  lastHoverRoomKey: string
  warpHoverDebounceArmed: boolean
  warpHoverDebounceUntilMs: number
  readonly lastMonsterInteractAtMsByUnitId: Map<number, number>
  lastMeleeChaseTargetPos: { unitType: number | string; id: number; x: number; y: number; } | null
  pendingQuickCastRestoreSkillId: number | null
  lastPath: readonly SubTilePoint[]
  lastHoldDispatchMs: number
  lastWalkFrame: number
  walkClockSource: 'none' | 'world' | 'time'
  quickCastMode: boolean
  dragInteractMode: boolean
  readonly dragPickupAttempts: Set<number>
  readonly assists: PlayAssistsHandle
  readonly skillHotkeys: Map<string, SkillHotkeyBinding>
  readonly activeTouches: Map<number, ActiveTouchEntry>
  lastJoystickMoveMs: number
  readonly autoPickupAttemptAtMs: Map<number, number>
  lastSelectedHotkeySlot113c: number
  shiftHeld: boolean
  applyWalkAdjust113c(selfX: number, selfY: number, clickX: number, clickY: number, run: boolean, phase: 'down' | 'hold', nowMs: number): WalkAdjustResult113c
  arePlayersInSameParty113c(playerIdA: number, playerIdB: number, world?: ClientWorld | undefined): boolean
  bindSkillHotkey(key: string, binding: SkillHotkeyBinding): void
  cameraSubtileToScreen(subX: number, subY: number, panelShiftX?: number | undefined): { readonly x: number; readonly y: number; }
  canInterruptActiveSkill113c(): boolean
  canOperateObject113c(obj: ClientUnit, nowMs: number, world?: ClientWorld | undefined): boolean
  canSendMonsterInteract113c(monsterId: number, nowMs: number, record?: boolean | undefined): boolean
  cancelActiveNpcOrStashForWorldAction(hoveredUnit: ClientUnit | null, selfX: number, selfY: number, nowMs: number): void
  castTouchSkillAtScreen(slot: SkillWheelSlotDescriptor, targetScreenX: number, targetScreenY: number, nowMs?: number | undefined): void
  castTouchWheelSkill(slot: SkillWheelSlotDescriptor, nowMs?: number | undefined): void
  checkPendingMeleeChaseArrival(nowMs?: number | undefined): boolean
  clearPendingItemPickup(): void
  commitLocalPath(path: readonly SubTilePoint[], isRunning: boolean): readonly SubTilePoint[]
  computeLocalPath(targetX: number, targetY: number, _isRunning: boolean, targetUnit?: ClientUnit | undefined): readonly SubTilePoint[]
  cycleBoundSkills113c(step: -1 | 1, nowMs?: number | undefined): boolean
  dispatchRateLimited(command: ClientCommand, nowMs?: number | undefined, path?: readonly SubTilePoint[] | undefined): DispatchedCommandRecord
  distanceFromSelf(): (unit: ClientUnit) => number
  findNearestMonsterForTargetableOnlySkill(subtileX: number, subtileY: number, skillId: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined, hoveredUnit?: ClientUnit | null | undefined): ClientUnit | null
  findNearestValidCorpseForSkill(subtileX: number, subtileY: number, skillId: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined, hoveredUnit?: ClientUnit | null | undefined): ClientUnit | null
  findNearestValidMeleeTarget(subtileX: number, subtileY: number, skillId: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined): ClientUnit | null
  findNearestValidMetalItemForIronGolem(subtileX: number, subtileY: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined, hoveredUnit?: ClientUnit | null | undefined): ClientUnit | null
  findUnitAtScreenPoint(screenX: number, screenY: number, nowMs?: number | undefined): ClientUnit | null
  flushPendingQuickCastRestore(nowMs: number): void
  getSelfPlayerMode(): number | null
  handleKeyDown(event: { key: string; code?: string | undefined; shiftKey?: boolean | undefined; altKey?: boolean | undefined; ctrlKey?: boolean | undefined; metaKey?: boolean | undefined; repeat?: boolean | undefined; preventDefault?: (() => void) | undefined; }, nowMs?: number | undefined): boolean
  handleKeyUp(event: { key: string; code?: string | undefined; shiftKey?: boolean | undefined; altKey?: boolean | undefined; ctrlKey?: boolean | undefined; }, nowMs?: number | undefined): void
  handlePointerDown(screenXOrEvent: number | ({ readonly clientX: number; readonly clientY: number; readonly button?: number; } & PointerModifierState), screenY?: number | undefined, button?: number | undefined, nowMs?: number | undefined, modifiers?: PointerModifierState | undefined): DispatchedCommandRecord | null
  handlePointerMove(screenXOrEvent: number | ({ readonly clientX: number; readonly clientY: number; } & PointerModifierState), screenY?: number | undefined, nowMs?: number | undefined, modifiers?: PointerModifierState | undefined): void
  handlePointerUp(button: number): void
  handleTouchEnd(touchId: number, screenX: number, screenY: number, nowMs?: number | undefined, cancelled?: boolean | undefined): void
  hasEnoughManaForSkill(skillId: number, world?: ClientWorld | undefined, ownerItemId?: number | undefined): boolean
  isCommandAllowedInModal113c(kb: ReturnType<HudManager['getActiveKeyBindings']> | undefined, event: { key: string; code?: string | undefined; }): boolean
  isCurrentlyRunning(): boolean
  isDeadOutOfReach(unit: ClientUnit, canTargetCorpse: boolean): boolean
  isFriendlySummonOrPet(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isInteractionLosBlocked0x804(fromX: number, fromY: number, toX: number, toY: number, fromSize?: number | undefined, toSize?: number | undefined): boolean
  isModalInputMode113c(): boolean
  isMonsterCorpse(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isMonsterDead(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isOwnUnsummonablePet113c(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isPlayerBusyCasting(nowMs?: number | undefined, activeSkillId?: number | undefined): boolean
  isPlayerCorpse(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isPlayerCorpseSelectable113c(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isPlayerHostile(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isPointIntercepted(screenX: number, screenY: number): boolean
  isSelfDeadForCommands113c(): boolean
  isShiftBoundToStandStill(): boolean
  isSkillSelectable113c(skillId: number, itemId?: number | undefined): boolean
  isSkillTargetAlliedUnit113c(unit: ClientUnit, skillId: number, world?: ClientWorld | undefined): boolean
  isSkillTargetOwnedPet113c(unit: ClientUnit, skillId: number, world?: ClientWorld | undefined): boolean
  isSkillWeaponUsable(skillId: number, world?: ClientWorld | undefined): boolean
  isStaminaExhausted(): boolean
  isTownArea(world?: ClientWorld | undefined): boolean
  isTownOrInteractiveNpc(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isUnitInTownArea113c(unit: ClientUnit, world?: ClientWorld | undefined): boolean
  isValidSkillTargetUnit(unit: ClientUnit | null | undefined, skillId: number, world?: ClientWorld | undefined): boolean
  isWithinInteractionMeleeRange(selfX: number, selfY: number, targetUnit: ClientUnit, phase?: NpcInteractPhase113c | undefined, world?: ClientWorld | undefined): boolean
  levelViewAt(sx: number, sy: number): LevelView | null
  quickCastSkillAtCursor(skillId: number, options?: { readonly itemId?: number | undefined; }, nowMs?: number | undefined): boolean
  resetModifiers(): void
  resolveLeftHoldAction(screenX: number, screenY: number, vanillaTarget: () => ClientUnit | null): { readonly unit: ClientUnit | null; } | null
  resolveLiveCursorSubtile(screenX: number, screenY: number): { readonly x: number; readonly y: number; }
  resolveLockedHoldTarget113c(skillId: number): ClientUnit | null
  resolvePointerTarget(screenX: number, screenY: number, _hitRadiusSubtiles?: number | undefined): PointerWorldTarget
  setHoveredUnit(unit: ClientUnit | null): void
  startLocalPathPrediction(targetX: number, targetY: number, isRunning: boolean, targetUnit?: ClientUnit | undefined): readonly SubTilePoint[]
  stopTouchLocomotion(nowMs: number): void
  syncCameraState(): number
  syncHoverAfterPanelChange(): void
  syncPendingMeleeChasePath(): readonly SubTilePoint[]
  tickTouchControls(nowMs: number): void
  touchContextInteract(id: number, kind: InteractableCandidateKind, nowMs?: number | undefined): DispatchedCommandRecord | null
  triggerImpossibleSpeech(nowMs?: number | undefined, world?: ClientWorld | undefined): void
  triggerNeedManaSpeech(nowMs?: number | undefined, skillId?: number | undefined, world?: ClientWorld | undefined): void
  triggerNotInTownSpeech(nowMs?: number | undefined, skillId?: number | undefined, world?: ClientWorld | undefined): void
  triggerPrimaryWorldAction(subtileX: number, subtileY: number, hoveredUnit?: ClientUnit | null | undefined, nowMs?: number | undefined, isHold?: boolean | undefined, forceToInventory?: boolean | undefined): DispatchedCommandRecord | null
  triggerSecondaryWorldAction(subtileX: number, subtileY: number, hoveredUnit?: ClientUnit | null | undefined, nowMs?: number | undefined, isHold?: boolean | undefined, overrideSkillId?: number | undefined): DispatchedCommandRecord | null
}
