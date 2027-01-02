/**
 * Input -> ClientCommand Mapper (Milestone M5 — F17)
 *
 * Translates browser mouse/pointer and keyboard events in any registered viewport profile
 * into rate-limited `ClientCommand`s and local movement predictions:
 * - Screen-to-world subtile conversion via `screenToSubTile` (isometric 2:1 projection).
 * - HUD hit-test gating via `HudManager.isPointInterceptedByHud(x, y)` so clicks on
 *   status bar, orbs, belt, skill popups, or open panels never trigger ground movement.
 * - Ground movement: `findPathWorld` -> `LocalMovementPredictor` +
 *   rate-limited `Move` (`0x01` walk / `0x03` run) via `OutboundRateLimiter`.
 * - Unit interaction: `MoveToUnit` (`0x02`/`0x04`), `Interact` (`0x13`), `ItemPickup` (`0x16`).
 * - Skill casting: `SkillAt` (`0x05` left / `0x08` right), `SkillOn` (`0x06` left / `0x0c` right).
 * - Hotkeys: `1..4` belt use (`0x26`), `F1..F8` skill select (`0x3c`), `W` weapon swap (`0x60`),
 *   `R` run/walk toggle, `Tab` automap toggle, `C`/`I`/`T`/`Q`/`P`/`M` panel toggles, `Alt` item labels.
 */

import type { LocalMovementPredictor } from '../../common/path/movement-predictor.ts'
import type { SubTilePoint } from '../../common/path/pathfind.ts'
import { isSkillAllowedInTown } from '../../common/skills/skills-meta.ts'
import type { ClientCommand, Hand, UnitRef } from '../../netproto/index.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import type { LevelView } from '../map/level-view.ts'
import type { MapService } from '../map/map-service.ts'
import { OutboundRateLimiter } from '../session/rate-limiter.ts'
import type { HudModel } from '../ui-model/hud-model.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type {
  InteractableCandidateKind,
  SkillWheelSlotDescriptor,
  TouchControlsHud,
} from '../ui/touch-controls.ts'
import { type ClientUnit, isUnitTargetableCleared113c } from '../world/client-unit.ts'
import type { ClientWorld } from '../world/client-world.ts'
import {
  HOLD_WALK_FRAME_WINDOW_113C,
  type NpcInteractPhase113c,
  type PressKind113c,
  type WalkAdjustResult113c,
} from './click-rules-113c.ts'
import type {
  ActiveTouchEntry,
  ActiveTouchKind,
  CameraLike,
  CommandMapperContext,
  CommandMapperDeps,
  DispatchedCommandRecord,
  PointerModifierState,
  PointerWorldTarget,
  SkillHotkeyBinding,
} from './mapper/mapper-context.ts'
import { ViewportCamera } from './mapper/viewport-camera.ts'
import { type PlayAssistHost, PlayAssists } from './play-assists.ts'
import {
  isTownArea as isTownAreaImpl,
  isSkillSelectable113c as isSkillSelectable113cImpl,
  isSkillWeaponUsable as isSkillWeaponUsableImpl,
  hasEnoughManaForSkill as hasEnoughManaForSkillImpl,
  triggerNeedManaSpeech as triggerNeedManaSpeechImpl,
  triggerImpossibleSpeech as triggerImpossibleSpeechImpl,
  triggerNotInTownSpeech as triggerNotInTownSpeechImpl,
  canOperateObject113c as canOperateObject113cImpl,
  clearPendingNpcInteract as clearPendingNpcInteractImpl,
  clearPendingItemPickup as clearPendingItemPickupImpl,
  clearAllPendingInteractions as clearAllPendingInteractionsImpl,
  canSendMonsterInteract113c as canSendMonsterInteract113cImpl,
  isFriendlySummonOrPet as isFriendlySummonOrPetImpl,
  isSkillTargetOwnedPet113c as isSkillTargetOwnedPet113cImpl,
  arePlayersInSameParty113c as arePlayersInSameParty113cImpl,
  isSkillTargetAlliedUnit113c as isSkillTargetAlliedUnit113cImpl,
  isOwnUnsummonablePet113c as isOwnUnsummonablePet113cImpl,
  isTownOrInteractiveNpc as isTownOrInteractiveNpcImpl,
  isMonsterCorpse as isMonsterCorpseImpl,
  isMonsterDead as isMonsterDeadImpl,
  isDeadOutOfReach as isDeadOutOfReachImpl,
  isPlayerCorpse as isPlayerCorpseImpl,
  isPlayerCorpseSelectable113c as isPlayerCorpseSelectable113cImpl,
  isPlayerHostile as isPlayerHostileImpl,
  isValidSkillTargetUnit as isValidSkillTargetUnitImpl,
  isUnitInTownArea113c as isUnitInTownArea113cImpl,
  canInterruptActiveSkill113c as canInterruptActiveSkill113cImpl,
  isPlayerBusyCasting as isPlayerBusyCastingImpl,
  isSelfDeadForCommands113c as isSelfDeadForCommands113cImpl,
  isModalInputMode113c as isModalInputMode113cImpl,
  isCommandAllowedInModal113c as isCommandAllowedInModal113cImpl,
} from './mapper/skill-gates.ts'
import {
  resolveLeftHoldAction as resolveLeftHoldActionImpl,
  findNearestValidCorpseForSkill as findNearestValidCorpseForSkillImpl,
  findNearestValidMetalItemForIronGolem as findNearestValidMetalItemForIronGolemImpl,
  findNearestValidMeleeTarget as findNearestValidMeleeTargetImpl,
  findNearestMonsterForTargetableOnlySkill as findNearestMonsterForTargetableOnlySkillImpl,
  syncCameraState as syncCameraStateImpl,
  cameraSubtileToScreen as cameraSubtileToScreenImpl,
  syncHoverAfterPanelChange as syncHoverAfterPanelChangeImpl,
  notifyRoomChanged as notifyRoomChangedImpl,
  findUnitAtScreenPoint as findUnitAtScreenPointImpl,
  resolvePointerTarget as resolvePointerTargetImpl,
  pickUnitAtSubtile as pickUnitAtSubtileImpl,
  isPointIntercepted as isPointInterceptedImpl,
  setHoveredUnit as setHoveredUnitImpl,
  getPendingMoveTargetRef as getPendingMoveTargetRefImpl,
  isInteractionLosBlocked0x804 as isInteractionLosBlocked0x804Impl,
  isWithinInteractionMeleeRange as isWithinInteractionMeleeRangeImpl,
  resolveLockedHoldTarget113c as resolveLockedHoldTarget113cImpl,
  resolveLiveCursorSubtile as resolveLiveCursorSubtileImpl,
} from './mapper/target-picker.ts'
import {
  getSelfPlayerMode as getSelfPlayerModeImpl,
  applyWalkAdjust113c as applyWalkAdjust113cImpl,
  triggerPrimaryWorldAction as triggerPrimaryWorldActionImpl,
  triggerSecondaryWorldAction as triggerSecondaryWorldActionImpl,
} from './mapper/world-actions.ts'
import {
  cancelActiveNpcOrStashForWorldAction as cancelActiveNpcOrStashForWorldActionImpl,
  quickCastSkillAtCursor as quickCastSkillAtCursorImpl,
  flushPendingQuickCastRestore as flushPendingQuickCastRestoreImpl,
  dispatchSkillSelectForQuickCast as dispatchSkillSelectForQuickCastImpl,
} from './mapper/world-actions-aux.ts'
import {
  isShiftBoundToStandStill as isShiftBoundToStandStillImpl,
  fromMouseDown as fromMouseDownImpl,
  handleWheel as handleWheelImpl,
  handlePointerMove as handlePointerMoveImpl,
  handlePointerDown as handlePointerDownImpl,
  handleMouseDown as handleMouseDownImpl,
  handlePointerUp as handlePointerUpImpl,
  resetModifiers as resetModifiersImpl,
  resetInputState as resetInputStateImpl,
} from './mapper/pointer-router.ts'
import {
  bindSkillHotkey as bindSkillHotkeyImpl,
  getSkillHotkey as getSkillHotkeyImpl,
  cycleBoundSkills113c as cycleBoundSkills113cImpl,
  handleKeyDown as handleKeyDownImpl,
  handleKeyUp as handleKeyUpImpl,
} from './mapper/keyboard-router.ts'
import {
  castTouchWheelSkill as castTouchWheelSkillImpl,
  handleTouchStart as handleTouchStartImpl,
  handleTouchMove as handleTouchMoveImpl,
  handleTouchEnd as handleTouchEndImpl,
  cancelAllTouches as cancelAllTouchesImpl,
  castTouchSkillAtScreen as castTouchSkillAtScreenImpl,
  stopTouchLocomotion as stopTouchLocomotionImpl,
  touchContextInteract as touchContextInteractImpl,
  tickTouchControls as tickTouchControlsImpl,
} from './mapper/touch-router.ts'
import {
  levelViewAt as levelViewAtImpl,
  applyDynamicCollisionsToGrid as applyDynamicCollisionsToGridImpl,
  computeLocalPath as computeLocalPathImpl,
  commitLocalPath as commitLocalPathImpl,
  startLocalPathPrediction as startLocalPathPredictionImpl,
} from './mapper/local-pathing.ts'
import {
  distanceFromSelf as distanceFromSelfImpl,
  stepToward as stepTowardImpl,
  centerCameraOnSelf as centerCameraOnSelfImpl,
  tick as tickImpl,
  checkPendingMeleeChaseArrival as checkPendingMeleeChaseArrivalImpl,
  syncPendingMeleeChasePath as syncPendingMeleeChasePathImpl,
  isStaminaExhausted as isStaminaExhaustedImpl,
  isCurrentlyRunning as isCurrentlyRunningImpl,
  dispatchRateLimited as dispatchRateLimitedImpl,
} from './mapper/movement-chase.ts'

export { MOUSE_JOYSTICK_POINTER_ID } from '../ui/touch-controls.ts'
export { ViewportCamera } from './mapper/viewport-camera.ts'
export type {
  ActiveTouchEntry,
  ActiveTouchKind,
  CameraLike,
  CommandMapperDeps,
  DispatchedCommandRecord,
  PointerModifierState,
  PointerWorldTarget,
  SkillHotkeyBinding,
} from './mapper/mapper-context.ts'
export {
  CORPSE_TARGET_SKILL_IDS,
  SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C,
  isClosedDoorSeparatingPlayerAndUnit113c,
  TARGET_PET_SKILL_IDS,
  TARGET_ALLY_SKILL_IDS,
  ALLY_OR_PET_TARGET_SKILL_IDS,
  isPlayerSummonClassId,
  SKILL_HOTKEY_KEY_RE_113C,
  TOUCH_POINTER_ID_OFFSET,
  TOUCH_JOYSTICK_REPEAT_MS,
  TOUCH_SKILL_REPEAT_MS,
  TOUCH_VECTOR_AIM_DRAG_PX,
  TOUCH_AUTO_PICKUP_COOLDOWN_MS,
  TOUCH_SATELLITE_LONG_PRESS_MS,
} from './mapper/mapper-shared.ts'

export class CommandMapper implements CommandMapperContext {
  /** @internal */ readonly world: ClientWorld
  /** @internal */ readonly camera: CameraLike
  /** @internal */ readonly hudManager: HudManager
  /** @internal */ readonly hudModel: HudModel | null
  /** @internal */ readonly predictor: LocalMovementPredictor | null
  /** @internal */ readonly mapService: MapService | null
  /** @internal */ readonly automapView: AutomapView | null
  /** @internal */ readonly rateLimiter: OutboundRateLimiter
  /** @internal */ readonly sendCommand: (cmd: ClientCommand, nowMs?: number) => void
  /** @internal */ readonly isExternalUiIntercepted?: ((screenX: number, screenY: number) => boolean) | undefined
  /** @internal */ readonly onToggleChatInput?: (() => void) | undefined
  /** @internal */ readonly onEscapeMenu?: (() => void) | undefined
  /** @internal */ readonly onToggleAutomapMode?: (() => void) | undefined
  /** @internal */ readonly onAutomapFade?: (() => void) | undefined
  /** @internal */ readonly onAutomapParty?: (() => void) | undefined
  /** @internal */ readonly onAutomapNames?: (() => void) | undefined
  /** @internal */ readonly onAutomapCenter?: (() => void) | undefined
  /** @internal */ readonly isWorldPaused?: (() => boolean) | undefined
  /** @internal */ dispatchingFreshPress = false
  /** @internal */ shiftKeyHeld = false
  /** @internal */ customStandStillHeld = false
  /** @internal */ altHeld = false
  /** @internal */ ctrlHeld = false
  /** @internal */ runKeyHeld = false
  /** @internal */ lastNeedManaSpeechAtMs = -Infinity
  /** @internal */ lastImpossibleSpeechAtMs = -Infinity
  /** @internal */ lastNotInTownSpeechAtMs = -Infinity
  /** @internal */ leftMouseDown = false
  /** @internal */ rightMouseDown = false
  /** @internal */ hasPointerMoved = false
  /** @internal */ lastPointerX = 0
  /** @internal */ lastPointerY = 0
  /** @internal */ pointerDownX = 0
  /** @internal */ pointerDownY = 0
  /** @internal */ lastSyncedLeftPanel = 'none'
  /** @internal */ lastSyncedRightPanel = 'none'
  /** @internal */ lastSyncedPanelShiftX = 0
  /** @internal */ hoveredUnit: ClientUnit | null = null
  /** @internal */ lockedPointerUnit: ClientUnit | null = null
  /** @internal */ selectionLocked = false
  /** @internal */ lockedTargetUnit: ClientUnit | null = null
  /** @internal */ pressKind: PressKind113c = 0
  /** @internal */ pendingItemPickupId: number | null = null
  /** @internal */ pendingItemPickupToInventory = false
  /** @internal */ pendingNpcInteractId: number | null = null
  /** @internal */ pendingObjectInteractId: number | null = null
  /** @internal */ pendingPlayerInteractId: number | null = null
  /** @internal */ pendingWarpInteractId: number | null = null
  /** @internal */ lastDeferredRechaseAtMs = -Infinity
  /** @internal */ nextWarpClickAllowedMs = -Infinity
  /** @internal */ lastHoverRoomKey = ''
  /** @internal */ warpHoverDebounceArmed = false
  /** @internal */ warpHoverDebounceUntilMs = -Infinity
  /** @internal */ readonly lastMonsterInteractAtMsByUnitId = new Map<number, number>()
  /** @internal */ lastMeleeChaseTargetPos: { unitType: number | string; id: number; x: number; y: number } | null =
    null
  /** @internal */ pendingQuickCastRestoreSkillId: number | null = null
  /** @internal */ lastPath: readonly SubTilePoint[] = []
  /** @internal */ lastHoldDispatchMs = 0
  /** @internal */ lastWalkFrame = -HOLD_WALK_FRAME_WINDOW_113C
  /** @internal */ walkClockSource: 'none' | 'world' | 'time' = 'none'
  quickCastMode = false
  dragInteractMode = false
  /** @internal */ readonly dragPickupAttempts = new Set<number>()
  readonly assists: PlayAssists
  /** @internal */ readonly skillHotkeys = new Map<string, SkillHotkeyBinding>()
  readonly activeTouches = new Map<number, ActiveTouchEntry>()
  /** @internal */ lastJoystickMoveMs = -Infinity
  /** @internal */ readonly autoPickupAttemptAtMs = new Map<number, number>()
  /** @internal */ lastSelectedHotkeySlot113c = 0

  /** @internal */ get shiftHeld(): boolean {
    return this.shiftKeyHeld || this.customStandStillHeld
  }

  /** @internal */ set shiftHeld(value: boolean) {
    this.shiftKeyHeld = value
    if (!value) {
      this.customStandStillHeld = false
    }
  }

  constructor(deps?: Partial<CommandMapperDeps>) {
    this.world = deps?.world ?? ({} as ClientWorld)
    this.hudManager =
      deps?.hudManager ??
      ({
        screenWidth: 800,
        screenHeight: 600,
        isRunning: true,
        hotkeys: { leftSkillId: 0, rightSkillId: 0 },
        groundItemLabelBoxes: [],
        handleMouseMove: () => {},
        isPointInterceptedByHud: () => false,
        handleClick: () => false,
        syncPublishedState: () => {},
      } as unknown as HudManager)
    this.camera =
      deps?.camera ?? new ViewportCamera(this.hudManager.screenWidth, this.hudManager.screenHeight)
    this.hudModel = deps?.hudModel ?? null
    this.predictor = deps?.predictor ?? null
    this.mapService = deps?.mapService ?? null
    this.automapView = deps?.automapView ?? null
    this.rateLimiter = deps?.rateLimiter ?? new OutboundRateLimiter()
    this.sendCommand = deps?.sendCommand ?? (() => {})
    this.isExternalUiIntercepted = deps?.isExternalUiIntercepted
    this.onToggleChatInput = deps?.onToggleChatInput
    this.onEscapeMenu = deps?.onEscapeMenu
    this.onToggleAutomapMode = deps?.onToggleAutomapMode
    this.onAutomapFade = deps?.onAutomapFade
    this.onAutomapParty = deps?.onAutomapParty
    this.onAutomapNames = deps?.onAutomapNames
    this.onAutomapCenter = deps?.onAutomapCenter
    this.isWorldPaused = deps?.isWorldPaused
    this.assists = new PlayAssists(this.assistHost())
    const hudWithTouch = this.hudManager as {
      onTouchSkillCast?: (slot: SkillWheelSlotDescriptor) => void
      touchControls?: TouchControlsHud
    }
    if (hudWithTouch && typeof hudWithTouch === 'object' && !hudWithTouch.onTouchSkillCast) {
      hudWithTouch.onTouchSkillCast = (slot: SkillWheelSlotDescriptor) => {
        this.castTouchWheelSkill(slot)
      }
    }
    const hudWithLoot = this.hudManager as {
      onTouchLootInteract?: (target: { readonly id: number; readonly kind: InteractableCandidateKind }) => void
    }
    if (hudWithLoot && typeof hudWithLoot === 'object' && !hudWithLoot.onTouchLootInteract) {
      hudWithLoot.onTouchLootInteract = (target) => {
        this.touchContextInteract(target.id, target.kind)
      }
    }
  }

  private assistHost(): PlayAssistHost {
    return {
      world: this.world,
      hudManager: this.hudManager,
      hudModel: this.hudModel,
      camera: this.camera,
      mouseHeld: () => ({ left: this.leftMouseDown, right: this.rightMouseDown }),
      isMoving: () => Boolean(this.predictor?.getSnapshot().moving),
      distanceFromSelf: () => this.distanceFromSelf(),
      centerCameraOnSelf: () => this.centerCameraOnSelf(),
      levelViewAt: (sx, sy) => this.levelViewAt(sx, sy),
      walkableWith: (view, sx, sy, objects) =>
        this.applyDynamicCollisionsToGrid(view.walkable, view.subOriginX ?? 0, view.subOriginY ?? 0, view.subWidth, view.subHeight, sx, sy, view.levelId === 102 || this.world.areaId === 102, objects, true),
      triggerPrimaryWorldAction: (x, y, unit, nowMs, isHold, forceToInventory) => this.triggerPrimaryWorldAction(x, y, unit, nowMs, isHold, forceToInventory),
      triggerSecondaryWorldAction: (x, y, unit, nowMs) => this.triggerSecondaryWorldAction(x, y, unit, nowMs),
      selectSkill: (hand, skillId, nowMs) => this.dispatchSkillSelectForQuickCast(hand, skillId, 0xffffffff, nowMs),
      canCastSkill: (skillId, nowMs) =>
        (!this.isTownArea() || isSkillAllowedInTown(skillId)) && this.isSkillWeaponUsable(skillId) && this.hasEnoughManaForSkill(skillId, this.world) && !this.world.isSkillOnCooldown?.(skillId, nowMs),
      sendCommand: (command, nowMs) => this.sendCommand(command, nowMs),
      stepToward: (x, y, nowMs) => this.stepToward(x, y, nowMs),
      isHostile: (unit) =>
        unit.unitType === 'monster' &&
        !this.isTownOrInteractiveNpc(unit) &&
        !this.isFriendlySummonOrPet(unit) &&
        !this.isMonsterDead(unit) &&
        !isUnitTargetableCleared113c(unit),
      isPointIntercepted: (x, y) => this.isPointIntercepted(x, y),
      isPlayerBusyCasting: (nowMs) => this.isPlayerBusyCasting(nowMs),
      isTownArea: () => this.isTownArea(),
    }
  }

  get isShiftHeld(): boolean {
    return this.shiftHeld
  }

  get isAltHeld(): boolean {
    return this.altHeld
  }

  get currentHoveredUnit(): ClientUnit | null {
    return this.hoveredUnit
  }

  get currentPath(): readonly SubTilePoint[] {
    return this.lastPath
  }

  getCamera(): CameraLike {
    return this.camera
  }

  getRateLimiter(): OutboundRateLimiter {
    return this.rateLimiter
  }

  getPendingNpcInteractId(): number | null {
    return this.pendingNpcInteractId
  }

  getPendingObjectInteractId(): number | null {
    return this.pendingObjectInteractId
  }

  getPendingWarpInteractId(): number | null {
    return this.pendingWarpInteractId
  }

  clearSelectionLock(): void {
    this.selectionLocked = false
    this.lockedTargetUnit = null
  }

  isPointerDown(): boolean {
    const tc = (this.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
    return this.leftMouseDown || this.rightMouseDown || Boolean(tc?.joystick?.active)
  }

  /** @internal */ isTownArea(world?: ClientWorld | undefined): boolean { return isTownAreaImpl(this, world) }
  /** @internal */ isSkillSelectable113c(skillId: number, itemId?: number | undefined): boolean { return isSkillSelectable113cImpl(this, skillId, itemId) }
  /** @internal */ isSkillWeaponUsable(skillId: number, world?: ClientWorld | undefined): boolean { return isSkillWeaponUsableImpl(this, skillId, world) }
  /** @internal */ hasEnoughManaForSkill(skillId: number, world?: ClientWorld | undefined, ownerItemId?: number | undefined): boolean { return hasEnoughManaForSkillImpl(this, skillId, world, ownerItemId) }
  /** @internal */ triggerNeedManaSpeech(nowMs?: number | undefined, skillId?: number | undefined, world?: ClientWorld | undefined): void { return triggerNeedManaSpeechImpl(this, nowMs, skillId, world) }
  /** @internal */ triggerImpossibleSpeech(nowMs?: number | undefined, world?: ClientWorld | undefined): void { return triggerImpossibleSpeechImpl(this, nowMs, world) }
  /** @internal */ triggerNotInTownSpeech(nowMs?: number | undefined, skillId?: number | undefined, world?: ClientWorld | undefined): void { return triggerNotInTownSpeechImpl(this, nowMs, skillId, world) }
  /** @internal */ canOperateObject113c(obj: ClientUnit, nowMs: number, world?: ClientWorld | undefined): boolean { return canOperateObject113cImpl(this, obj, nowMs, world) }
  clearPendingNpcInteract(npcId?: number | undefined): void { return clearPendingNpcInteractImpl(this, npcId) }
  /** @internal */ clearPendingItemPickup(): void { return clearPendingItemPickupImpl(this) }
  clearAllPendingInteractions(): void { return clearAllPendingInteractionsImpl(this) }
  /** @internal */ canSendMonsterInteract113c(monsterId: number, nowMs: number, record?: boolean | undefined): boolean { return canSendMonsterInteract113cImpl(this, monsterId, nowMs, record) }
  isFriendlySummonOrPet(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isFriendlySummonOrPetImpl(this, unit, world) }
  isSkillTargetOwnedPet113c(unit: ClientUnit, skillId: number, world?: ClientWorld | undefined): boolean { return isSkillTargetOwnedPet113cImpl(this, unit, skillId, world) }
  arePlayersInSameParty113c(playerIdA: number, playerIdB: number, world?: ClientWorld | undefined): boolean { return arePlayersInSameParty113cImpl(this, playerIdA, playerIdB, world) }
  isSkillTargetAlliedUnit113c(unit: ClientUnit, skillId: number, world?: ClientWorld | undefined): boolean { return isSkillTargetAlliedUnit113cImpl(this, unit, skillId, world) }
  isOwnUnsummonablePet113c(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isOwnUnsummonablePet113cImpl(this, unit, world) }
  isTownOrInteractiveNpc(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isTownOrInteractiveNpcImpl(this, unit, world) }
  isMonsterCorpse(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isMonsterCorpseImpl(this, unit, world) }
  isMonsterDead(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isMonsterDeadImpl(this, unit, world) }
  /** @internal */ isDeadOutOfReach(unit: ClientUnit, canTargetCorpse: boolean): boolean { return isDeadOutOfReachImpl(this, unit, canTargetCorpse) }
  isPlayerCorpse(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isPlayerCorpseImpl(this, unit, world) }
  isPlayerCorpseSelectable113c(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isPlayerCorpseSelectable113cImpl(this, unit, world) }
  isPlayerHostile(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isPlayerHostileImpl(this, unit, world) }
  isValidSkillTargetUnit(unit: ClientUnit | null | undefined, skillId: number, world?: ClientWorld | undefined): boolean { return isValidSkillTargetUnitImpl(this, unit, skillId, world) }
  isUnitInTownArea113c(unit: ClientUnit, world?: ClientWorld | undefined): boolean { return isUnitInTownArea113cImpl(this, unit, world) }
  canInterruptActiveSkill113c(): boolean { return canInterruptActiveSkill113cImpl(this) }
  isPlayerBusyCasting(nowMs?: number | undefined, activeSkillId?: number | undefined): boolean { return isPlayerBusyCastingImpl(this, nowMs, activeSkillId) }
  /** @internal */ isSelfDeadForCommands113c(): boolean { return isSelfDeadForCommands113cImpl(this) }
  /** @internal */ isModalInputMode113c(): boolean { return isModalInputMode113cImpl(this) }
  /** @internal */ isCommandAllowedInModal113c(kb: ReturnType<HudManager['getActiveKeyBindings']> | undefined, event: { key: string; code?: string | undefined; }): boolean { return isCommandAllowedInModal113cImpl(this, kb, event) }
  /** @internal */ resolveLeftHoldAction(screenX: number, screenY: number, vanillaTarget: () => ClientUnit | null): { readonly unit: ClientUnit | null; } | null { return resolveLeftHoldActionImpl(this, screenX, screenY, vanillaTarget) }
  findNearestValidCorpseForSkill(subtileX: number, subtileY: number, skillId: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined, hoveredUnit?: ClientUnit | null | undefined): ClientUnit | null { return findNearestValidCorpseForSkillImpl(this, subtileX, subtileY, skillId, world, radiusSubtiles, hoveredUnit) }
  findNearestValidMetalItemForIronGolem(subtileX: number, subtileY: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined, hoveredUnit?: ClientUnit | null | undefined): ClientUnit | null { return findNearestValidMetalItemForIronGolemImpl(this, subtileX, subtileY, world, radiusSubtiles, hoveredUnit) }
  findNearestValidMeleeTarget(subtileX: number, subtileY: number, skillId: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined): ClientUnit | null { return findNearestValidMeleeTargetImpl(this, subtileX, subtileY, skillId, world, radiusSubtiles) }
  findNearestMonsterForTargetableOnlySkill(subtileX: number, subtileY: number, skillId: number, world?: ClientWorld | undefined, radiusSubtiles?: number | undefined, hoveredUnit?: ClientUnit | null | undefined): ClientUnit | null { return findNearestMonsterForTargetableOnlySkillImpl(this, subtileX, subtileY, skillId, world, radiusSubtiles, hoveredUnit) }
  /** @internal */ syncCameraState(): number { return syncCameraStateImpl(this) }
  /** @internal */ cameraSubtileToScreen(subX: number, subY: number, panelShiftX?: number | undefined): { readonly x: number; readonly y: number; } { return cameraSubtileToScreenImpl(this, subX, subY, panelShiftX) }
  /** @internal */ syncHoverAfterPanelChange(): void { return syncHoverAfterPanelChangeImpl(this) }
  notifyRoomChanged(nowMs?: number | undefined): void { return notifyRoomChangedImpl(this, nowMs) }
  findUnitAtScreenPoint(screenX: number, screenY: number, nowMs?: number | undefined): ClientUnit | null { return findUnitAtScreenPointImpl(this, screenX, screenY, nowMs) }
  resolvePointerTarget(screenX: number, screenY: number, _hitRadiusSubtiles?: number | undefined): PointerWorldTarget { return resolvePointerTargetImpl(this, screenX, screenY, _hitRadiusSubtiles) }
  pickUnitAtSubtile(subtileX: number, subtileY: number, radiusSubtiles?: number | undefined, altSubtileX?: number | undefined, altSubtileY?: number | undefined): ClientUnit | null { return pickUnitAtSubtileImpl(this, subtileX, subtileY, radiusSubtiles, altSubtileX, altSubtileY) }
  isPointIntercepted(screenX: number, screenY: number): boolean { return isPointInterceptedImpl(this, screenX, screenY) }
  setHoveredUnit(unit: ClientUnit | null): void { return setHoveredUnitImpl(this, unit) }
  getPendingMoveTargetRef(): UnitRef | undefined { return getPendingMoveTargetRefImpl(this) }
  isInteractionLosBlocked0x804(fromX: number, fromY: number, toX: number, toY: number, fromSize?: number | undefined, toSize?: number | undefined): boolean { return isInteractionLosBlocked0x804Impl(this, fromX, fromY, toX, toY, fromSize, toSize) }
  isWithinInteractionMeleeRange(selfX: number, selfY: number, targetUnit: ClientUnit, phase?: NpcInteractPhase113c | undefined, world?: ClientWorld | undefined): boolean { return isWithinInteractionMeleeRangeImpl(this, selfX, selfY, targetUnit, phase, world) }
  /** @internal */ resolveLockedHoldTarget113c(skillId: number): ClientUnit | null { return resolveLockedHoldTarget113cImpl(this, skillId) }
  /** @internal */ resolveLiveCursorSubtile(screenX: number, screenY: number): { readonly x: number; readonly y: number; } { return resolveLiveCursorSubtileImpl(this, screenX, screenY) }
  /** @internal */ getSelfPlayerMode(): number | null { return getSelfPlayerModeImpl(this) }
  /** @internal */ applyWalkAdjust113c(selfX: number, selfY: number, clickX: number, clickY: number, run: boolean, phase: 'down' | 'hold', nowMs: number): WalkAdjustResult113c { return applyWalkAdjust113cImpl(this, selfX, selfY, clickX, clickY, run, phase, nowMs) }
  triggerPrimaryWorldAction(subtileX: number, subtileY: number, hoveredUnit?: ClientUnit | null | undefined, nowMs?: number | undefined, isHold?: boolean | undefined, forceToInventory?: boolean | undefined): DispatchedCommandRecord | null { return triggerPrimaryWorldActionImpl(this, subtileX, subtileY, hoveredUnit, nowMs, isHold, forceToInventory) }
  triggerSecondaryWorldAction(subtileX: number, subtileY: number, hoveredUnit?: ClientUnit | null | undefined, nowMs?: number | undefined, isHold?: boolean | undefined, overrideSkillId?: number | undefined): DispatchedCommandRecord | null { return triggerSecondaryWorldActionImpl(this, subtileX, subtileY, hoveredUnit, nowMs, isHold, overrideSkillId) }
  /** @internal */ cancelActiveNpcOrStashForWorldAction(hoveredUnit: ClientUnit | null, selfX: number, selfY: number, nowMs: number): void { return cancelActiveNpcOrStashForWorldActionImpl(this, hoveredUnit, selfX, selfY, nowMs) }
  quickCastSkillAtCursor(skillId: number, options?: { readonly itemId?: number | undefined; }, nowMs?: number | undefined): boolean { return quickCastSkillAtCursorImpl(this, skillId, options, nowMs) }
  /** @internal */ flushPendingQuickCastRestore(nowMs: number): void { return flushPendingQuickCastRestoreImpl(this, nowMs) }
  /** @internal */ dispatchSkillSelectForQuickCast(hand: Hand, skillId: number, itemId: number, nowMs: number): void { return dispatchSkillSelectForQuickCastImpl(this, hand, skillId, itemId, nowMs) }
  /** @internal */ isShiftBoundToStandStill(): boolean { return isShiftBoundToStandStillImpl(this) }
  fromMouseDown(ev: { readonly button: 'left' | 'right' | 0 | 2; readonly shiftKey?: boolean | undefined; readonly hold?: boolean | undefined; readonly worldX: number; readonly worldY: number; readonly hoveredUnit?: ClientUnit | null | undefined; }, worldOverride?: ClientWorld | undefined, nowMs?: number | undefined): ClientCommand | null { return fromMouseDownImpl(this, ev, worldOverride, nowMs) }
  handleWheel(deltaY: number, nowMs?: number | undefined): boolean { return handleWheelImpl(this, deltaY, nowMs) }
  handlePointerMove(screenXOrEvent: number | ({ readonly clientX: number; readonly clientY: number; } & PointerModifierState), screenY?: number | undefined, nowMs?: number | undefined, modifiers?: PointerModifierState | undefined): void { return handlePointerMoveImpl(this, screenXOrEvent, screenY, nowMs, modifiers) }
  handlePointerDown(screenXOrEvent: number | ({ readonly clientX: number; readonly clientY: number; readonly button?: number; } & PointerModifierState), screenY?: number | undefined, button?: number | undefined, nowMs?: number | undefined, modifiers?: PointerModifierState | undefined): DispatchedCommandRecord | null { return handlePointerDownImpl(this, screenXOrEvent, screenY, button, nowMs, modifiers) }
  handleMouseDown(screenXOrEvent: number | ({ readonly clientX: number; readonly clientY: number; readonly button?: number; } & PointerModifierState), screenY?: number | undefined, button?: number | undefined, nowMs?: number | undefined, modifiers?: PointerModifierState | undefined): DispatchedCommandRecord | null { return handleMouseDownImpl(this, screenXOrEvent, screenY, button, nowMs, modifiers) }
  handlePointerUp(button: number): void { return handlePointerUpImpl(this, button) }
  resetModifiers(): void { return resetModifiersImpl(this) }
  resetInputState(): void { return resetInputStateImpl(this) }
  bindSkillHotkey(key: string, binding: SkillHotkeyBinding): void { return bindSkillHotkeyImpl(this, key, binding) }
  getSkillHotkey(key: string): SkillHotkeyBinding | undefined { return getSkillHotkeyImpl(this, key) }
  cycleBoundSkills113c(step: -1 | 1, nowMs?: number | undefined): boolean { return cycleBoundSkills113cImpl(this, step, nowMs) }
  handleKeyDown(event: { key: string; code?: string | undefined; shiftKey?: boolean | undefined; altKey?: boolean | undefined; ctrlKey?: boolean | undefined; metaKey?: boolean | undefined; repeat?: boolean | undefined; preventDefault?: (() => void) | undefined; }, nowMs?: number | undefined): boolean { return handleKeyDownImpl(this, event, nowMs) }
  handleKeyUp(event: { key: string; code?: string | undefined; shiftKey?: boolean | undefined; altKey?: boolean | undefined; ctrlKey?: boolean | undefined; }, nowMs?: number | undefined): void { return handleKeyUpImpl(this, event, nowMs) }
  castTouchWheelSkill(slot: SkillWheelSlotDescriptor, nowMs?: number | undefined): void { return castTouchWheelSkillImpl(this, slot, nowMs) }
  handleTouchStart(touchId: number, screenX: number, screenY: number, nowMs?: number | undefined): ActiveTouchKind | null { return handleTouchStartImpl(this, touchId, screenX, screenY, nowMs) }
  handleTouchMove(touchId: number, screenX: number, screenY: number, nowMs?: number | undefined): void { return handleTouchMoveImpl(this, touchId, screenX, screenY, nowMs) }
  handleTouchEnd(touchId: number, screenX: number, screenY: number, nowMs?: number | undefined, cancelled?: boolean | undefined): void { return handleTouchEndImpl(this, touchId, screenX, screenY, nowMs, cancelled) }
  cancelAllTouches(nowMs?: number | undefined): void { return cancelAllTouchesImpl(this, nowMs) }
  castTouchSkillAtScreen(slot: SkillWheelSlotDescriptor, targetScreenX: number, targetScreenY: number, nowMs?: number | undefined): void { return castTouchSkillAtScreenImpl(this, slot, targetScreenX, targetScreenY, nowMs) }
  /** @internal */ stopTouchLocomotion(nowMs: number): void { return stopTouchLocomotionImpl(this, nowMs) }
  touchContextInteract(id: number, kind: InteractableCandidateKind, nowMs?: number | undefined): DispatchedCommandRecord | null { return touchContextInteractImpl(this, id, kind, nowMs) }
  /** @internal */ tickTouchControls(nowMs: number): void { return tickTouchControlsImpl(this, nowMs) }
  /** @internal */ levelViewAt(sx: number, sy: number): LevelView | null { return levelViewAtImpl(this, sx, sy) }
  /** @internal */ applyDynamicCollisionsToGrid(baseWalkable: Uint8Array, subOriginX: number, subOriginY: number, subWidth: number, subHeight: number, startX: number, startY: number, isDuranceL3: boolean, objects: readonly ClientUnit[], cloneGrid: boolean): Uint8Array { return applyDynamicCollisionsToGridImpl(this, baseWalkable, subOriginX, subOriginY, subWidth, subHeight, startX, startY, isDuranceL3, objects, cloneGrid) }
  computeLocalPath(targetX: number, targetY: number, _isRunning: boolean, targetUnit?: ClientUnit | undefined): readonly SubTilePoint[] { return computeLocalPathImpl(this, targetX, targetY, _isRunning, targetUnit) }
  /** @internal */ commitLocalPath(path: readonly SubTilePoint[], isRunning: boolean): readonly SubTilePoint[] { return commitLocalPathImpl(this, path, isRunning) }
  /** @internal */ startLocalPathPrediction(targetX: number, targetY: number, isRunning: boolean, targetUnit?: ClientUnit | undefined): readonly SubTilePoint[] { return startLocalPathPredictionImpl(this, targetX, targetY, isRunning, targetUnit) }
  /** @internal */ distanceFromSelf(): (unit: ClientUnit) => number { return distanceFromSelfImpl(this) }
  /** @internal */ stepToward(x: number, y: number, nowMs: number): void { return stepTowardImpl(this, x, y, nowMs) }
  /** @internal */ centerCameraOnSelf(): void { return centerCameraOnSelfImpl(this) }
  tick(nowMs?: number | undefined): ClientCommand | null { return tickImpl(this, nowMs) }
  checkPendingMeleeChaseArrival(nowMs?: number | undefined): boolean { return checkPendingMeleeChaseArrivalImpl(this, nowMs) }
  syncPendingMeleeChasePath(): readonly SubTilePoint[] { return syncPendingMeleeChasePathImpl(this) }
  isStaminaExhausted(): boolean { return isStaminaExhaustedImpl(this) }
  /** @internal */ isCurrentlyRunning(): boolean { return isCurrentlyRunningImpl(this) }
  dispatchRateLimited(command: ClientCommand, nowMs?: number | undefined, path?: readonly SubTilePoint[] | undefined): DispatchedCommandRecord { return dispatchRateLimitedImpl(this, command, nowMs, path) }
}
