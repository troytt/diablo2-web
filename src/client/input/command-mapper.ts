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

import {
  ClickButtonId,
  UNIT_TYPE_TO_ID,
  type ClientCommand,
  type Hand,
  type UnitRef,
} from '../../netproto/index.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import { decideUiOpen113c, UI_113C } from '../ui/ui-policy-113c.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import { getCollisionWorldSubTile, type LevelView } from '../map/level-view.ts'
import type { MapService } from '../map/map-service.ts'
import {
  findPlayerPathD2Common113c,
  type SubTilePoint,
} from '../motion/pathfind.ts'
import type { LocalMovementPredictor } from '../motion/predictor.ts'
import { OutboundRateLimiter, type RateLimitAcquireResult } from '../session/rate-limiter.ts'
import type { HudModel } from '../ui-model/hud-model.ts'
import { resolveClientWeaponGateRejectHint113c } from '../world/quest-item-difficulty-qol.ts'
import {
  VIEWPORT_800x600,
  computePanelCameraShift,
  getViewportProfile,
  getViewportProfileBySize,
  panelDockWidth,
  screenToSubTile,
  subTileToScreen,
  unitScreenPixelDistSq113c,
  type ViewportProfile,
  type ViewportResolution,
} from '../view/viewport-profile.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import type { ClientWorld } from '../world/client-world.ts'
import type { ClientWorldInternal } from '../world/world-skill-state-tables.ts'
import { hasUdeadState113c } from '../world/world-skill-missiles.ts'
import { isValidIronGolemItem0x6FB782A0 } from '../world/skill-targeting-113c.ts'
import { isUnitTargetableCleared113c } from '../world/client-unit.ts'
import { MONSTATS_113C_ROWS, getMonsterKindByHcIdx } from '../../common/units/monsters-data.ts'
import { getTownNpcDescriptorByHcIdx, isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import {
  CANONICAL_113C_OBJECTS,
  WAYPOINT_CLASS_IDS_113C,
  isObjectInInteractRange113c,
  isObjectSelectableInMode,
} from '../../common/world/objects-meta.ts'
import {
  canUseSkillInMorphState,
  isAuraSkill,
  isPassiveSkill,
  isSkillAllowedInTown,
} from '../../common/skills/skills-meta.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { calculateManaCost } from '../../common/skills/skill-calc-engine.ts'
import { PLAYER_SOUND_TABLE_0x6FBA7694 } from '../audio/d2gs-play-sound-113c.ts'
import { SkillHotkeysHud } from '../ui/hotkeys.ts'
import {
  collectAutoPickupCandidates,
  computeJoystickWorldSubTileTarget,
  hitTestCompactD2rHud,
  hitTestTouchGroundLabels,
  MOUSE_JOYSTICK_POINTER_ID,
  triggerMobileHaptic,
  type ConeInteractableCandidate,
  type ConeMonsterCandidate,
  type GroundLootCandidateInput,
  type InteractableCandidateKind,
  type SkillWheelSlotDescriptor,
  type TouchControlsHud,
} from '../ui/touch-controls.ts'
import {
  applyWheelSkillPickerSelection,
  buildCompactHudLayoutOptions,
  clearWheelSkillPickerSlot,
  resolveTouchHudContext,
} from '../ui/hud-input-router.ts'
import { handleEscapeSubmenuKeyDown } from '../ui/world-panels.ts'
import { matchesKeyBinding } from '../settings/client-settings.ts'
import { mouseButtonToBindingCode113c } from '../settings/default-key-113c.ts'
import { SAY_MESSAGE_PHRASE_113C, type ControlActionId } from '../settings/key-bindings.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import {
  busyGate113c,
  clickGate113c,
  HOLD_WALK_FRAME_WINDOW_113C,
  isNpcInInteractRange113c,
  isSkillsTxtRow113c,
  isWarpInInteractRange113c,
  monsterHasInteractFlag113c,
  resolveSkillMessageFallback113c,
  shouldRightClickWalkH2h113c,
  skillHasAttackNoMana113c,
  skillHasInterrupt113c,
  skillHasTargetItem113c,
  skillRange113c,
  TARGET_ALLY_SKILL_IDS_113C,
  TARGET_CORPSE_SKILL_IDS_113C,
  TARGET_PET_OR_ALLY_SKILL_IDS_113C,
  TARGET_PET_SKILL_IDS_113C,
  getSkillFailSpeechEventCode113c,
  walkAdjust113c,
  WARP_CLICK_COOLDOWN_MS_113C,
  type NpcInteractPhase113c,
  type PressKind113c,
  type WalkAdjustResult113c,
} from './click-rules-113c.ts'
import { D2Common_10399_AtSubtiles } from '../../common/path/step.ts'
import { MONSTATS2FLAG_REVIVE, getMonsterPathRecord } from '../../common/path/units.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { MONSTATS2_FLAGS_BY_HCIDX } from '../../common/units/monstats2-flags-data.ts'
import { SKILL_INPUT_FLAGS_113C } from './generated/input-tables-113c.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import { ITEM_PICKUP_REACH_SUBTILES, PlayAssists, type PlayAssistHost } from './play-assists.ts'
import { PET_TYPE_UNSUMMON_IDX_113C } from '../../common/units/pet-type-table.ts'

export const CORPSE_TARGET_SKILL_IDS = new Set<number>(TARGET_CORPSE_SKILL_IDS_113C)

/**
 * `Skills.txt SearchEnemyNear=1` living-target player skills (`D2Client.dll 0x6FB01650`, radius `9` subtiles):
 * - #86 Attract, #88 Bone Prison, #121 Fist of the Heavens, #137 Taunt, #253 Psychic Hammer, #275 Dragon Flight.
 */
export const SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C: ReadonlySet<number> = new Set<number>([
  86, 88, 121, 137, 253, 275,
])

/**
 * `D2Client.dll 0x6FB01230` / `0x6FB012E0`: returns `true` when `door` is a closed (`mode === 0`)
 * `Objects.txt IsDoor != 0` object strictly separating `(playerX, playerY)` and `(other.x, other.y)`
 * along the Y axis (`Orientation === 1`) or X axis (`Orientation !== 1`).
 */
export function isClosedDoorSeparatingPlayerAndUnit113c(
  door: ClientUnit,
  other: ClientUnit,
  playerX: number,
  playerY: number,
): boolean {
  if (door.unitType !== 'object' || door.mode !== 0) return false
  const rec = OBJECTS_TXT_113C[door.classId]
  if (!rec || rec.isDoor === 0) return false
  if (rec.orientation === 1) {
    return (other.y > door.y && door.y > playerY) || (other.y < door.y && door.y < playerY)
  }
  return (other.x > door.x && door.x > playerX) || (other.x < door.x && door.x < playerX)
}

export const TARGET_PET_SKILL_IDS = new Set<number>(TARGET_PET_SKILL_IDS_113C)
export const TARGET_ALLY_SKILL_IDS = new Set<number>(TARGET_ALLY_SKILL_IDS_113C)
export const ALLY_OR_PET_TARGET_SKILL_IDS = new Set<number>(TARGET_PET_OR_ALLY_SKILL_IDS_113C)

function canRightSkillTargetObjectOrItem(skillId: number): boolean {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId >= SKILL_INPUT_FLAGS_113C.length) {
    return false
  }
  return skillHasTargetItem113c(skillId)
}

/**
 * Returns true if `classId` (`MonStats.txt` `hcIdx`) is a player summon, pet, or trap:
 * - `289..292`: Clay, Blood, Iron, Fire Golem
 * - `351..353`: Hydra heads
 * - `356..357`: Decoy (Dopplezon), Valkyrie
 * - `363..364`: Necromancer Skeleton, Skeletal Mage
 * - `410..418`: Assassin Traps (`410..416`, including `wakeofdestruction` 410, `bladecreeper` 413) & Shadow Warrior/Master (`417..418`)
 * - `419..428`: Druid Raven, Spirit Wolf, Dire Wolf, Spirits, Vines, Grizzly
 */
export function isPlayerSummonClassId(classId: number): boolean {
  return (
    (classId >= 289 && classId <= 292) ||
    classId === 344 ||
    (classId >= 351 && classId <= 353) ||
    (classId >= 356 && classId <= 357) ||
    (classId >= 363 && classId <= 364) ||
    (classId >= 410 && classId <= 428)
  )
}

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

/**
 * Isometric sub-tile camera tracking the player center for any registered `ViewportProfile`.
 */
export class ViewportCamera implements CameraLike {
  subX = 0
  subY = 0
  panelShiftX = 0
  shakeOffsetX = 0
  shakeOffsetY = 0
  viewportProfile: ViewportProfile

  constructor(
    widthOrProfile: number | ViewportProfile | ViewportResolution = VIEWPORT_800x600,
    height?: number,
  ) {
    this.viewportProfile =
      typeof widthOrProfile === 'number'
        ? getViewportProfileBySize(widthOrProfile, height)
        : getViewportProfile(widthOrProfile)
  }

  setPanelShiftX(panelShiftX: number): void {
    this.panelShiftX = panelShiftX
  }

  setShakeOffset(shakeOffsetX: number, shakeOffsetY: number): void {
    this.shakeOffsetX = shakeOffsetX
    this.shakeOffsetY = shakeOffsetY
  }

  screenToSubtile(
    screenX: number,
    screenY: number,
    panelShiftX = this.panelShiftX,
  ): { readonly x: number; readonly y: number } {
    const raw = screenToSubTile(
      screenX,
      screenY,
      this.subX,
      this.subY,
      this.viewportProfile,
      panelShiftX,
      this.shakeOffsetX,
      this.shakeOffsetY,
    )
    return {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
    }
  }

  subtileToScreen(
    subX: number,
    subY: number,
    panelShiftX = this.panelShiftX,
  ): { readonly x: number; readonly y: number } {
    return subTileToScreen(
      subX,
      subY,
      this.subX,
      this.subY,
      this.viewportProfile,
      panelShiftX,
      this.shakeOffsetX,
      this.shakeOffsetY,
    )
  }

  snapTo(subX: number, subY: number): void {
    this.subX = subX
    this.subY = subY
  }

  update(subX: number, subY: number): void {
    this.subX = subX
    this.subY = subY
  }

  resize(widthOrProfile: number | ViewportProfile | ViewportResolution, height?: number): void {
    this.viewportProfile =
      typeof widthOrProfile === 'number'
        ? getViewportProfileBySize(widthOrProfile, height)
        : getViewportProfile(widthOrProfile)
  }
}

export interface SkillHotkeyBinding {
  readonly skillId: number
  readonly hand: Hand
  readonly itemId?: number | undefined
}

/**
 * Single source of truth for skill-hotkey keys *bindable* from the skill popup
 * (vanilla 1.13c: F1..F8 / SKILL9..SKILL16 `0x6faed300`..`0x6faed6d0`). Widen this regex
 * (and only this regex) to support more bindable keys — hotkey *execution* follows the
 * binding maps, not this regex, so already-bound keys keep working regardless of range changes.
 */
export const SKILL_HOTKEY_KEY_RE_113C = /^(?:F[1-8]|SKILL(?:9|1[0-6]))$/i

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

export { MOUSE_JOYSTICK_POINTER_ID }
/** Touch `identifier`s are shifted by this offset so they never collide with the mouse pointer id. */
export const TOUCH_POINTER_ID_OFFSET = 1000
/** Joystick hold loop: re-issue a forward `Move` at least this often while the stick is held (#1966). */
export const TOUCH_JOYSTICK_REPEAT_MS = 45
/** Skill wheel press-and-hold repeat cadence (#1967). */
export const TOUCH_SKILL_REPEAT_MS = 200
/** Drag distance that converts a held skill wheel press into directional vector aiming (#1967). */
export const TOUCH_VECTOR_AIM_DRAG_PX = 18
/** Per-item cooldown for walk-over auto-pickup (#1967). */
export const TOUCH_AUTO_PICKUP_COOLDOWN_MS = 500
/** Stationary hold duration on a satellite skill slot (`arcIndex = 0..4`) that opens the Wheel Skill Picker Popup. */
export const TOUCH_SATELLITE_LONG_PRESS_MS = 400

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
}

const D2_ITEM_QUALITY_NAMES: Readonly<Record<number, string>> = {
  1: 'low',
  2: 'normal',
  3: 'superior',
  4: 'magic',
  5: 'set',
  6: 'rare',
  7: 'unique',
  8: 'crafted',
}

export interface PointerModifierState {
  readonly shiftKey?: boolean | undefined
  readonly ctrlKey?: boolean | undefined
  readonly altKey?: boolean | undefined
}

const TOUCH_KIND_TO_UNIT_TYPE: Readonly<Record<InteractableCandidateKind, ClientUnit['unitType']>> = {
  item: 'item',
  npc: 'monster',
  object: 'object',
  warp: 'tile',
}

function unitToRef(unit: ClientUnit): UnitRef {
  return {
    unitType: UNIT_TYPE_TO_ID[unit.unitType],
    id: unit.id,
  }
}

export class CommandMapper {
  private readonly world: ClientWorld
  private readonly camera: CameraLike
  private readonly hudManager: HudManager
  private readonly hudModel: HudModel | null
  private readonly predictor: LocalMovementPredictor | null
  private readonly mapService: MapService | null
  private readonly automapView: AutomapView | null
  private readonly rateLimiter: OutboundRateLimiter
  private readonly sendCommand: (cmd: ClientCommand, nowMs?: number) => void
  private readonly isExternalUiIntercepted?: ((screenX: number, screenY: number) => boolean) | undefined
  private readonly onToggleChatInput?: (() => void) | undefined
  private readonly onEscapeMenu?: (() => void) | undefined
  private readonly onToggleAutomapMode?: (() => void) | undefined
  private readonly onAutomapFade?: (() => void) | undefined
  private readonly onAutomapParty?: (() => void) | undefined
  private readonly onAutomapNames?: (() => void) | undefined
  private readonly onAutomapCenter?: (() => void) | undefined
  private readonly isWorldPaused?: (() => boolean) | undefined
  private dispatchingFreshPress = false

  private shiftKeyHeld = false
  private customStandStillHeld = false
  private altHeld = false
  private ctrlHeld = false

  private get shiftHeld(): boolean {
    return this.shiftKeyHeld || this.customStandStillHeld
  }

  private set shiftHeld(value: boolean) {
    this.shiftKeyHeld = value
    if (!value) {
      this.customStandStillHeld = false
    }
  }
  /** Run command (34) held: D2Client.dll run-held flag `0x6FBCC3E8`. */
  private runKeyHeld = false
  /** 1.13c D2Client.dll 0x6fad34ba..0x6fad34f6 (`[0x6fbcc4cc]`): 75-tick (3000ms) duplicate error speech cooldown. */
  private lastNeedManaSpeechAtMs = -Infinity
  private lastImpossibleSpeechAtMs = -Infinity
  private lastNotInTownSpeechAtMs = -Infinity
  private leftMouseDown = false
  private rightMouseDown = false
  private hasPointerMoved = false
  private lastPointerX = 0
  private lastPointerY = 0
  private pointerDownX = 0
  private pointerDownY = 0
  private lastSyncedLeftPanel = 'none'
  private lastSyncedRightPanel = 'none'
  private lastSyncedPanelShiftX = 0
  private hoveredUnit: ClientUnit | null = null
  private lockedPointerUnit: ClientUnit | null = null
  /** 1.13c D2Client 0x6fbcc2f8: selection lock active for the current mouse button press. */
  private selectionLocked = false
  /** 1.13c D2Client 0x6fbc9638/0x6fbc964c: unit locked on mouse-down when `selectionLocked` is true. */
  private lockedTargetUnit: ClientUnit | null = null
  /** 1.13c D2Client 0x6fbd34c0: 0 = none, 1 = pressed on ground, 2 = pressed on a unit. */
  private pressKind: PressKind113c = 0
  private pendingItemPickupId: number | null = null
  private pendingItemPickupToInventory = false
  private pendingNpcInteractId: number | null = null
  private pendingObjectInteractId: number | null = null
  /** 1.13c D2Client pPlayerData+0x150..+0x15c (`0x6fac9ef0` / `0x6fadafb0`): deferred player (type 0) 0x13 interaction. */
  private pendingPlayerInteractId: number | null = null
  /** 1.13c D2Client pPlayerData+0x150..+0x15c (`0x6facaf0c` -> `0x6fab2d50`): deferred warp (type 5) 0x13 interaction. */
  private pendingWarpInteractId: number | null = null
  private lastDeferredRechaseAtMs = -Infinity
  /** 1.13c D2Client `[0x6fbc9828]` (`0x6facaed0..0x6facaedc` / `0x6fadb11f` / `0x6fb01470`): 500ms warp cooldown/hover debounce. */
  private nextWarpClickAllowedMs = -Infinity
  /** 1.13c D2Client `[0x6fbd347c]` (`0x6fb01f13..0x6fb01f28`): last observed player room key for warp hover debounce. */
  private lastHoverRoomKey = ''
  /** 1.13c D2Client `[0x6fbd3480]` (`0x6fb01470`): armed on room/area transition; suppresses warp hover for 500ms (`0x1f4`). */
  private warpHoverDebounceArmed = false
  private warpHoverDebounceUntilMs = -Infinity
  /** 1.13c D2Client `unit[+0xD4]` (`0x6fadadbc..0x6fadadda`): per-monster 200ms (`0xC8`) `C2S 0x13` (`Interact`) throttle. */
  private readonly lastMonsterInteractAtMsByUnitId = new Map<number, number>()
  private lastMeleeChaseTargetPos: { unitType: number | string; id: number; x: number; y: number } | null =
    null
  private pendingQuickCastRestoreSkillId: number | null = null
  private lastPath: readonly SubTilePoint[] = []
  private lastHoldDispatchMs = 0
  /** 1.13c D2Client `[0x6fbd34c4]` (`0x6fac86a0`): frame of the last accepted walk/run click on one monotonic 25Hz clock. */
  private lastWalkFrame = -HOLD_WALK_FRAME_WINDOW_113C
  private walkClockSource: 'none' | 'world' | 'time' = 'none'

  /**
   * NOT 1.13c: Quick Cast mode (Issue #952, PD2/D2R parity; toggled by the `quick-cast`
   * plugin). While `true`, pressing a bound skill hotkey casts the bound skill at the live
   * cursor via {@link quickCastSkillAtCursor} instead of switching the active skill
   * selection. Execution follows the binding maps (`skillHotkeys` / HUD `bindings`), so the
   * supported key set is whatever the binding flow allows. The native binding UX (skill
   * popup hover + bindable key) is unaffected.
   */
  quickCastMode = false

  dragInteractMode = false
  private readonly dragPickupAttempts = new Set<number>()

  readonly assists: PlayAssists

  /** Default F1..F8 skill hotkey bindings (`key.toUpperCase()` -> binding). */
  private readonly skillHotkeys = new Map<string, SkillHotkeyBinding>()

  /** Multi-touch pointer table (#1966): every finger is routed independently by its `identifier`. */
  readonly activeTouches = new Map<number, ActiveTouchEntry>()
  private lastJoystickMoveMs = -Infinity
  private readonly autoPickupAttemptAtMs = new Map<number, number>()

  private isShiftBoundToStandStill(): boolean {
    const kb = this.hudManager.getActiveKeyBindings?.()
    return (
      matchesKeyBinding(kb, 'standStill', { key: 'Shift', code: 'ShiftLeft' }) ||
      matchesKeyBinding(kb, 'standStill', { key: 'Shift', code: 'ShiftRight' })
    )
  }

  private syncPointerModifiers(modifiers?: PointerModifierState): void {
    if (!modifiers) return
    if (modifiers.shiftKey !== undefined) {
      this.shiftKeyHeld = modifiers.shiftKey ? this.isShiftBoundToStandStill() : false
    }
    if (modifiers.ctrlKey === false && this.ctrlHeld) {
      this.ctrlHeld = false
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

  /**
   * Mobile Phase 3 (#1383): Cast a tapped 6x2 Skill Wheel slot in the forward cone / locked monster direction.
   */
  castTouchWheelSkill(slot: SkillWheelSlotDescriptor, nowMs = performance.now()): void {
    if (!slot || slot.skillId < 0) return
    // Paladin Auras on Right Hand are activated via SelectSkill (0x3C) and never emit SkillAt/SkillOn casts.
    if (isAuraSkill(slot.skillId)) return
    const tc = (this.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
    const predSnap = this.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : (this.world.self?.x ?? 0)
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : (this.world.self?.y ?? 0)
    const isGroundTeleport = slot.skillId === 54
    if (!isGroundTeleport && tc?.enabled) {
      this.refreshTouchTargets(tc)
    }
    const lockedId = tc?.lockedMonster?.candidate.unitId
    const lockedUnit =
      isGroundTeleport
        ? null
        : lockedId !== undefined
          ? (this.world.getUnit?.('monster', lockedId) ?? null)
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
        lockedUnit !== null && this.isValidSkillTargetUnit(lockedUnit, slot.skillId)
      const prevShift = this.shiftHeld
      if (!hasValidTarget) {
        this.shiftHeld = true
      }
      try {
        this.triggerPrimaryWorldAction(aimTarget.x, aimTarget.y, lockedUnit, nowMs, false)
      } finally {
        this.shiftHeld = prevShift
      }
    } else if (slot.skillId > 0) {
      this.triggerSecondaryWorldAction(
        aimTarget.x,
        aimTarget.y,
        lockedUnit,
        nowMs,
        false,
        slot.skillId,
      )
    }
  }

  private selfTickPosition(): { readonly x: number; readonly y: number } {
    return this.predictor?.getSnapshot() ?? this.world.self
  }

  private distanceFromSelf(): (unit: ClientUnit) => number {
    const self = this.selfTickPosition()
    return (unit) => Math.hypot(unit.x - self.x, unit.y - self.y)
  }

  private isAwaitingInteractionWith(unit: ClientUnit): boolean {
    const pendingIds: Partial<Record<ClientUnit['unitType'], number | null>> = {
      item: this.pendingItemPickupId,
      monster: this.pendingNpcInteractId,
      object: this.pendingObjectInteractId,
      tile: this.pendingWarpInteractId,
    }
    return pendingIds[unit.unitType] === unit.id
  }

  private isFriendlyInteraction(unit: ClientUnit | null): boolean {
    return unit !== null && (unit.unitType === 'object' || unit.unitType === 'tile' || (unit.unitType === 'monster' && (this.isTownOrInteractiveNpc(unit) || this.isFriendlySummonOrPet(unit))))
  }

  private resolveDragHoldTarget(screenX: number, screenY: number): ClientUnit | null | 'wait' {
    if (this.isFriendlyInteraction(this.lockedTargetUnit)) return 'wait'
    const hovered = this.resolvePointerTarget(screenX, screenY).hoveredUnit
    if (hovered === null) return null
    if (this.isAwaitingInteractionWith(hovered)) return 'wait'
    if (hovered.unitType === 'monster') return this.isTownOrInteractiveNpc(hovered) || this.isFriendlySummonOrPet(hovered) ? null : hovered
    if (hovered.unitType !== 'item' || this.dragPickupAttempts.has(hovered.id) || this.distanceFromSelf()(hovered) > ITEM_PICKUP_REACH_SUBTILES) return null
    this.dragPickupAttempts.add(hovered.id)
    return hovered
  }

  private resolveLeftHoldAction(screenX: number, screenY: number, vanillaTarget: () => ClientUnit | null): { readonly unit: ClientUnit | null } | null {
    const target = this.dragInteractMode ? this.resolveDragHoldTarget(screenX, screenY) : vanillaTarget()
    if (target === 'wait') return null
    const passes = (this.dragInteractMode && target !== null) || clickGate113c({ phase: 'hold', pressKind: this.pressKind, targetType: target?.unitType ?? null, selfMode: this.getSelfPlayerMode() }).pass
    return passes ? { unit: target } : null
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

  private stepToward(x: number, y: number, nowMs: number): void {
    const running = this.isCurrentlyRunning()
    this.predictor?.setPath([{ x, y }], running)
    this.sendCommand({ type: running ? 'RunToLocation' : 'WalkToLocation', x: Math.round(x), y: Math.round(y) }, nowMs)
  }

  private levelViewAt(sx: number, sy: number): LevelView | null {
    const areas = [...(this.world.areaId > 0 ? [this.world.areaId] : []), ...this.world.getRevealedAreaIds()]
    return (
      (this.mapService && areas.length > 0 && (sx !== 0 || sy !== 0) ? this.mapService.findLevelViewAtWorldSubTile(sx, sy, areas) : null) ??
      (this.world.areaId > 0 ? this.automapView?.getLevelView(this.world.areaId) : undefined) ??
      this.mapService?.getActiveLevelView() ??
      this.automapView?.getLevelView() ??
      null
    )
  }

  private centerCameraOnSelf(): void {
    this.syncCameraState()
  }

  private isTownArea(world: ClientWorld = this.world): boolean {
    return isTownLevel(world.areaId)
  }

  private isSkillSelectable113c(skillId: number, itemId = 0xffffffff): boolean {
    if (!Number.isInteger(skillId) || skillId < 0 || skillId === 0xffff || skillId === 0x7fff) {
      return false
    }
    if (skillId === 0) return true
    const self = this.world?.self
    const available = (this.hudModel?.hudManager?.hotkeys ?? this.hudManager?.hotkeys)?.availableSkills
    if (available && available.length > 0) {
      const match = available.find(
        (s) =>
          s.skillId === skillId &&
          (s.charges !== undefined ? s.charges > 0 : (s.level ?? 0) > 0),
      )
      if (match) return true
      if (
        self?.skillEntries?.has(skillId) ||
        self?.skillCharges?.has(skillId) ||
        self?.skillQuantities?.has(skillId)
      ) {
        return false
      }
    }
    if (self?.skillCharges?.has(skillId) || self?.skillQuantities?.has(skillId)) {
      const ch = Math.max(self.skillCharges?.get(skillId) ?? 0, self.skillQuantities?.get(skillId) ?? 0)
      if (ch > 0) return true
      const entry = self?.skillEntries?.get(skillId)
      const eff = entry ? (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0) : 0
      if (eff <= 0) return false
    }
    if (self?.skillEntries?.has(skillId)) {
      const entry = self.skillEntries.get(skillId)!
      const eff = (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0)
      const charges = Math.max(self.skillCharges?.get(skillId) ?? 0, self.skillQuantities?.get(skillId) ?? 0)
      if (eff <= 0 && charges <= 0 && (itemId === undefined || itemId === 0xffffffff)) {
        return false
      }
    }
    return true
  }

  private isSkillWeaponUsable(skillId: number, world: ClientWorld = this.world): boolean {
    if (!canUseSkillInMorphState(skillId, world.self?.states)) {
      return false
    }
    const hotkeys = (this.hudModel?.hudManager?.hotkeys ?? this.hudManager?.hotkeys) as
      | { isSkillWeaponUsable?: (id: number) => boolean }
      | undefined
    if (typeof hotkeys?.isSkillWeaponUsable === 'function') {
      return hotkeys.isSkillWeaponUsable(skillId)
    }
    return true
  }

  /**
   * 1.13c `D2Common.#10787` (`0x6fda2340`, `SKILLS_CheckSkill`) -> `0x6fda0af0` (`SKILLS_CheckSkillMana`)
   * & `0x6fd9fdc0` (`wStartMana` check):
   * Returns `false` when the player's current mana is constrained and lower than `skillId`'s mana cost.
   */
  private hasEnoughManaForSkill(skillId: number, world: ClientWorld = this.world, ownerItemId?: number): boolean {
    if (skillId <= 0 || isPassiveSkill(skillId) || isAuraSkill(skillId)) {
      return true
    }
    if (skillId === 217 || skillId === 218 || skillId === 219 || skillId === 220) {
      return true
    }
    const self = world?.self as
      | {
          readonly mana?: number
          readonly maxMana?: number
          readonly hasManaState?: boolean
          readonly states?: ReadonlySet<number>
          readonly skills?: ReadonlyMap<number, number>
          readonly skillEntries?: ReadonlyMap<
            number,
            { readonly level?: number; readonly baseLevel?: number; readonly bonus?: number }
          >
          readonly skillCharges?: ReadonlyMap<number, number>
          readonly skillQuantities?: ReadonlyMap<number, number>
          readonly castState?: { readonly skillId?: number } | undefined
        }
      | undefined
    const hotkeys = (this.hudModel?.hudManager?.hotkeys ?? this.hudManager?.hotkeys) as
      | {
          readonly currentMana?: number | null
          readonly availableSkills?: readonly {
            readonly skillId: number
            readonly manaCost?: number
            readonly isItemSkill?: boolean
            readonly charges?: number
          }[]
          readonly getSkillCharges?: (id: number, itemId?: number) => number | undefined
        }
      | undefined
    // 1.13c 0x6fda0b17: item-granted charged skills (`pSkill->dwItemId != -1`) bypass mana check.
    // Issue #289: only the item's charged node is free; the player's own skill of the same id still costs mana.
    // The owner is the item GUID of the hand currently holding `skillId` (`0x23 AssignSkill`), else resolved.
    const handSelf = world?.self as
      | {
          readonly leftSkill?: number
          readonly rightSkill?: number
          readonly leftSkillItemId?: number | undefined
          readonly rightSkillItemId?: number | undefined
        }
      | undefined
    const handOwner =
      ownerItemId !== undefined
        ? ownerItemId
        : handSelf?.rightSkill === skillId
          ? handSelf.rightSkillItemId
          : handSelf?.leftSkill === skillId
            ? handSelf.leftSkillItemId
            : undefined
    if (handOwner !== undefined && handOwner !== 0xffffffff) {
      return true
    }
    const nativeEntry = self?.skillEntries?.get(skillId)
    const nativeLevel = nativeEntry
      ? (nativeEntry.baseLevel ?? nativeEntry.level ?? 0) + (nativeEntry.bonus ?? 0)
      : 0
    if (nativeLevel <= 0) {
      if (
        self?.skillCharges?.has(skillId) ||
        self?.skillQuantities?.has(skillId) ||
        hotkeys?.getSkillCharges?.(skillId) !== undefined
      ) {
        return true
      }
    } else if (hotkeys?.getSkillCharges?.(skillId, 0xffffffff) !== undefined) {
      // Scroll / tome style native counts.
      return true
    }
    // 1.13c 0x6fda0beb (`nocostinstate = 1` in `Skills.txt`): unshifting from Werewolf (#223 in state 139)
    // or Werebear (#228 in state 140) costs 0 mana.
    if (
      (skillId === 223 && self?.states?.has(139)) ||
      (skillId === 228 && self?.states?.has(140))
    ) {
      return true
    }
    let currentMana: number | null = null
    if (self && (self.hasManaState || (self.maxMana ?? 0) > 0 || (self.mana ?? 0) > 0)) {
      currentMana = self.mana ?? 0
    } else if (hotkeys && typeof hotkeys.currentMana === 'number') {
      currentMana = hotkeys.currentMana
    } else if (
      this.hudManager &&
      ((this.hudManager.maxMana ?? 0) > 0 || (this.hudManager.mana ?? 0) > 0)
    ) {
      currentMana = this.hudManager.mana ?? 0
    }
    if (currentMana === null) {
      return true
    }
    const entry = hotkeys?.availableSkills?.find(s => s.skillId === skillId)
    if (entry?.isItemSkill || entry?.charges !== undefined) {
      return true
    }
    let manaCost: number
    if (entry !== undefined && typeof entry.manaCost === 'number') {
      manaCost = entry.manaCost
    } else {
      const sl = self?.skillEntries?.get(skillId)
      const effectiveLevel =
        sl !== undefined
          ? (sl.baseLevel ?? sl.level ?? 0) + (sl.bonus ?? 0)
          : (self?.skills?.get(skillId) ?? 1)
      const cat = SKILLS_BY_ID[skillId]
      manaCost = cat ? calculateManaCost(cat, Math.max(1, effectiveLevel)) : 0
    }
    // 1.13c 0x6fd9fdc0 (`wStartMana` in `Skills.txt`): initial Inferno (#41), Arctic Blast (#230),
    // and Blade Fury (#266) casts require `startmana` (6) when not already channeling (`STATE_INFERNO` = 12).
    const startMana =
      SKILLS_BY_ID[skillId]?.startmana ??
      (skillId === 41 || skillId === 230 || skillId === 266 ? 6 : 0)
    if (startMana > 0 && self?.castState?.skillId !== skillId && !self?.states?.has(12)) {
      manaCost = Math.max(manaCost, startMana)
    }
    if (manaCost <= 0) {
      return true
    }
    return currentMana >= manaCost
  }

  private resolveSelfClassId(skillId = 0, world: ClientWorld = this.world): number {
    const codeToClassId: Readonly<Record<string, number>> = {
      ama: 0,
      amazon: 0,
      sor: 1,
      sorceress: 1,
      nec: 2,
      necromancer: 2,
      pal: 3,
      paladin: 3,
      bar: 4,
      barbarian: 4,
      dru: 5,
      druid: 5,
      ass: 6,
      assassin: 6,
    }
    let classId: number | null =
      typeof world?.self?.charClass === 'number' &&
      world.self.charClass >= 0 &&
      world.self.charClass <= 6
        ? world.self.charClass
        : null
    if (classId === null) {
      const hudClass =
        (this.hudManager as { currentClass?: string | null } | undefined)?.currentClass ??
        this.hudManager?.inventory?.playerContext?.classCode ??
        SKILLS_BY_ID[skillId]?.classCode
      if (typeof hudClass === 'string') {
        const mapped = codeToClassId[hudClass.trim().toLowerCase()]
        if (mapped !== undefined) {
          classId = mapped
        }
      }
    }
    return classId ?? 1
  }

  /**
   * 1.13c `D2Client.dll` `0x6fac8f90` -> `0x6fac8f40(1, pPlayer)` -> `0x6fad3200(pPlayer, 21)`:
   * Plays the local player's class `<class>_needmana_1` speech (`eventCode = 21` / `0x15` in
   * `PLAYER_SOUND_TABLE_0x6FBA7694`) with the 75-tick (`3000ms`) duplicate suppression cooldown
   * (`0x6fad34ba..0x6fad34f6`).
   */
  private triggerNeedManaSpeech(
    nowMs = performance.now(),
    skillId = 0,
    world: ClientWorld = this.world,
  ): void {
    const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
    if (resolvedNow - this.lastNeedManaSpeechAtMs < 3000) {
      return
    }
    this.lastNeedManaSpeechAtMs = resolvedNow
    const classId = this.resolveSelfClassId(skillId, world)
    const entry = PLAYER_SOUND_TABLE_0x6FBA7694[classId] ?? PLAYER_SOUND_TABLE_0x6FBA7694[1]!
    const soundId = entry.needMana1
    // D2Client.dll 0x6FAC8F40 / table 0x6FBA8508: fail reason 1 -> eventCode 21 (needMana1).
    const eventCode = getSkillFailSpeechEventCode113c(1)
    world?.pushSoundRequest?.({
      soundId,
      speechSoundId: soundId,
      eventCode,
      local: true,
    })
    if (!this.hudModel) {
      this.hudManager?.onPlayUiSound?.(soundId)
    }
  }

  /**
   * 1.13c `D2Client.dll` `0x6fadadac` -> `0x6fad3200(pPlayer, 19)`:
   * Plays the local player's class `<class>_impossible_1` speech (`eventCode = 19` / `0x13` in
   * `PLAYER_SOUND_TABLE_0x6FBA7694`) with the 75-tick (`3000ms`) duplicate suppression cooldown
   * (`0x6fad34ba..0x6fad34f6`, Issue #1707).
   */
  private triggerImpossibleSpeech(
    nowMs = performance.now(),
    world: ClientWorld = this.world,
  ): void {
    const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
    if (resolvedNow - this.lastImpossibleSpeechAtMs < 3000) {
      return
    }
    this.lastImpossibleSpeechAtMs = resolvedNow
    const classId = this.resolveSelfClassId(0, world)
    const entry = PLAYER_SOUND_TABLE_0x6FBA7694[classId] ?? PLAYER_SOUND_TABLE_0x6FBA7694[1]!
    const soundId = entry.impossible1
    // D2Client.dll 0x6FAC8F40 / table 0x6FBA8508: fail reasons 2/3/4 -> eventCode 19 (impossible1).
    const eventCode = getSkillFailSpeechEventCode113c(2)
    world?.pushSoundRequest?.({
      soundId,
      speechSoundId: soundId,
      eventCode,
      local: true,
    })
    if (!this.hudModel) {
      this.hudManager?.onPlayUiSound?.(soundId)
    }
  }

  /**
   * 1.13c `D2Client.dll` `0x6fac938d..0x6fac93a4` -> `0x6fad3200(pPlayer, 24)` (Issue #2024):
   * Plays the local player's class `<class>_not_in_town_1` speech (`eventCode = 24` / `0x18` in
   * `PLAYER_SOUND_TABLE_0x6FBA7694`) with the 75-tick (`3000ms`) duplicate suppression cooldown
   * (`0x6fad34ba..0x6fad34f6`).
   */
  private triggerNotInTownSpeech(
    nowMs = performance.now(),
    skillId = 0,
    world: ClientWorld = this.world,
  ): void {
    const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
    if (resolvedNow - this.lastNotInTownSpeechAtMs < 3000) {
      return
    }
    this.lastNotInTownSpeechAtMs = resolvedNow
    const classId = this.resolveSelfClassId(skillId, world)
    const entry = PLAYER_SOUND_TABLE_0x6FBA7694[classId] ?? PLAYER_SOUND_TABLE_0x6FBA7694[1]!
    const soundId = entry.notInTown1
    world?.pushSoundRequest?.({
      soundId,
      speechSoundId: soundId,
      eventCode: 24,
      local: true,
    })
    if (!this.hudModel) {
      this.hudManager?.onPlayUiSound?.(soundId)
    }
  }

  /**
   * 1.13c `D2Common.#10061` (`INVENTORY_GetLeftHandWeapon`) + `D2Common.#10802` (`ITEMS_GetItemCode`):
   * Checks whether the local player's active wielded weapon (slot 4 / 5) matches `requiredCode`.
   */
  private hasEquippedPrimaryWeaponCode113c(
    requiredCode: string,
    world: ClientWorld = this.world,
  ): boolean {
    const target = requiredCode.trim().toLowerCase()
    const matchCode = (code: unknown): boolean =>
      typeof code === 'string' && code.trim().toLowerCase() === target

    const bySlot = world?.containers?.equipmentBySlot
    if (bySlot) {
      if (matchCode(bySlot.get(4)?.code) || matchCode(bySlot.get(5)?.code)) {
        return true
      }
    }
    const eqMap = world?.containers?.equipment
    if (eqMap) {
      for (const item of eqMap.values()) {
        const rec = item as {
          bodyLoc?: number
          slot?: number
          equippedSlot?: number
          equipSlot?: number
        }
        const slot = rec.bodyLoc ?? rec.slot ?? rec.equippedSlot ?? rec.equipSlot
        if (slot === undefined || slot === 0 || slot === 4 || slot === 5) {
          if (matchCode(item.code)) {
            return true
          }
        }
      }
    }
    const hudEquipped = this.hudManager?.inventory?.equipped
    if (hudEquipped) {
      if (
        matchCode(hudEquipped.get('rarm')?.code) ||
        matchCode(hudEquipped.get('larm')?.code) ||
        matchCode(hudEquipped.get('weapon')?.code) ||
        matchCode(hudEquipped.get('weapon1')?.code)
      ) {
        return true
      }
    }
    const selfAny = world?.self as
      | { weaponCode?: string | undefined; equippedWeaponCode?: string | undefined }
      | undefined
    if (matchCode(selfAny?.weaponCode) || matchCode(selfAny?.equippedWeaponCode)) {
      return true
    }
    return false
  }

  /**
   * 1.13c `D2Client.dll` `0x6fadacc9..0x6fadadbb` (Issue #1707):
   * Object class gates before sending `C2S 0x13` (`Interact`):
   * - `classId === 404` (`0x194`, `compellingorb`) in `mode === 0`: requires wielded `'qf2'` (`Khalim's Will`),
   *   otherwise plays character speech `19` (`impossible1`) and suppresses `0x13`.
   * - `classId === 376` (`0x178`, `Hellforge`) in `mode === 2`: requires wielded `'hfh'` (`Hellforge Hammer`),
   *   otherwise plays character speech `19` (`impossible1`) and suppresses `0x13`.
   */
  private canOperateObject113c(
    obj: ClientUnit,
    nowMs: number,
    world: ClientWorld = this.world,
  ): boolean {
    const mode = obj.mode ?? 0
    if (obj.classId === 404 && mode === 0) {
      if (!this.hasEquippedPrimaryWeaponCode113c('qf2', world)) {
        this.triggerImpossibleSpeech(nowMs, world)
        const hint = resolveClientWeaponGateRejectHint113c({
          classId: 404,
          gameDifficulty: world?.difficulty ?? 0,
          containers: world?.containers,
          lang: this.hudManager?.lang ?? world?.lang,
        })
        world?.emitQuestQolHint?.(hint, nowMs)
        return false
      }
    } else if (obj.classId === 376 && mode === 2) {
      if (!this.hasEquippedPrimaryWeaponCode113c('hfh', world)) {
        this.triggerImpossibleSpeech(nowMs, world)
        const hint = resolveClientWeaponGateRejectHint113c({
          classId: 376,
          gameDifficulty: world?.difficulty ?? 0,
          containers: world?.containers,
          lang: this.hudManager?.lang ?? world?.lang,
        })
        world?.emitQuestQolHint?.(hint, nowMs)
        return false
      }
    }
    return true
  }

  /**
   * Clears any deferred walk-to-NPC interaction target (e.g. once authoritative `S2C 0x28`
   * confirms the server already initiated NPC interaction).
   */
  clearPendingNpcInteract(npcId?: number): void {
    if (npcId === undefined || this.pendingNpcInteractId === npcId) {
      if (this.pendingNpcInteractId !== null) {
        this.pendingNpcInteractId = null
        this.rateLimiter.clearPendingMove()
      }
    }
  }

  private clearPendingItemPickup(): void {
    this.pendingItemPickupId = null
    this.pendingItemPickupToInventory = false
  }

  /**
   * Clears all deferred unit interactions and queued client-side action fields, matching
   * `D2Client.dll 0x6fafb8ee..0x6fafb922` (zeroing `pPlayerData+0x150..+0x15C` on S2C 0x28 miss).
   */
  clearAllPendingInteractions(): void {
    const hadAny =
      this.pendingNpcInteractId !== null ||
      this.pendingObjectInteractId !== null ||
      this.pendingPlayerInteractId !== null ||
      this.pendingItemPickupId !== null ||
      this.pendingWarpInteractId !== null ||
      this.lastMeleeChaseTargetPos !== null ||
      this.pendingQuickCastRestoreSkillId !== null
    this.pendingNpcInteractId = null
    this.pendingObjectInteractId = null
    this.pendingPlayerInteractId = null
    this.clearPendingItemPickup()
    this.pendingWarpInteractId = null
    this.lastMeleeChaseTargetPos = null
    this.pendingQuickCastRestoreSkillId = null
    this.lockedTargetUnit = null
    this.selectionLocked = false
    if (hadAny) {
      this.rateLimiter.clearPendingMove()
    }
  }

  /**
   * 1.13c `D2Client.dll` `0x6fadadbc..0x6fadadda` (Issue #1711):
   * Per-monster `unit[+0xD4]` 200ms (`0xC8`) throttle on sending `C2S 0x13` (`Interact`).
   */
  private canSendMonsterInteract113c(monsterId: number, nowMs: number, record = true): boolean {
    const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
    const lastAt = this.lastMonsterInteractAtMsByUnitId.get(monsterId)
    if (lastAt !== undefined && resolvedNow - lastAt < 200) {
      return false
    }
    if (record) {
      this.lastMonsterInteractAtMsByUnitId.set(monsterId, resolvedNow)
    }
    return true
  }

  isFriendlySummonOrPet(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    if (unit.unitType !== 'monster') return false
    // 1.13c D2Client 0x6FB562A0 -> D2Common.#10666: dynamic STAT_ALIGNMENT (172) populated by S2C 0xAC
    // takes precedence over static MonStats.txt align (handles Conversion/Mind Blast/Revive).
    if (unit.stats?.has(172)) {
      const dynAlign = unit.stats.get(172)
      if (dynAlign === 2) return true
      if (dynAlign === 0) {
        // Explicit hostile alignment (unless pet roster / own merc overrides)
        if (!world.pets?.has(unit.id) && !(world.merc && world.merc.mercId === unit.id)) {
          return false
        }
      }
    }
    if (isPlayerSummonClassId(unit.classId)) return true
    if (
      unit.classId === 271 ||
      unit.classId === 338 ||
      unit.classId === 359 ||
      unit.classId === 560 ||
      unit.classId === 561
    ) {
      return true
    }
    if (world.pets?.has(unit.id)) return true
    if (world.merc && world.merc.mercId === unit.id) return true
    if (unit.ownerType === 'player' || (unit as { ownerType?: unknown }).ownerType === 0) return true
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId !== 0 && unit.ownerId === selfId) return true
    if ((unit as { align?: number }).align === 1) return true
    const isExplicitNpc =
      Boolean(unit.isNpc) ||
      isTownNpcHcIdx(unit.classId) ||
      getTownNpcDescriptorByHcIdx(unit.classId) !== undefined
    if ((unit as { killable?: boolean }).killable === false && !isExplicitNpc) {
      return true
    }
    // 1.13c D2Client 0x6FB562A0: consult MonStats.txt Align & MonStats2.txt isAtt/critter
    // for non-NPC monster units when unit.align / unit.killable properties are not attached.
    if (
      !isExplicitNpc &&
      Number.isInteger(unit.classId) &&
      unit.classId >= 0 &&
      unit.classId < MONSTATS_113C_ROWS.length
    ) {
      const monRow = MONSTATS_113C_ROWS[unit.classId]
      if (monRow && !monRow.npc && !monRow.interact) {
        if (monRow.align !== 0) return true
        if (
          !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISATT) ||
          hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER)
        ) {
          return true
        }
      }
    }
    return false
  }

  /**
   * 1.13c D2Client `0x6FB551F0` (`SkillIsTargetOwnedPet`):
   * Returns true iff `skillId` has `Skills.txt TargetPet` (bit 1: `#3`, `#52`, `#101`) AND
   * `target` is a monster whose roster owner (`0x6FAD16A0` over `g_pRosterPetList`) equals `selfId`.
   */
  isSkillTargetOwnedPet113c(unit: ClientUnit, skillId: number, world: ClientWorld = this.world): boolean {
    if (unit.unitType !== 'monster') return false
    if (!TARGET_PET_SKILL_IDS_113C.has(skillId)) return false
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId === 0) return false
    const pet = world.pets?.get(unit.id)
    if (pet !== undefined) {
      return pet.ownerId === selfId
    }
    return world.merc !== null && world.merc !== undefined && world.merc.mercId === unit.id
  }

  /**
   * 1.13c D2Client `0x6FB4D6C0` (`CheckPlayersInSameParty`):
   * Returns true iff both players share a valid `partyId !== 0xFFFF` (`0x6FB55B90` ally check).
   */
  arePlayersInSameParty113c(playerIdA: number, playerIdB: number, world: ClientWorld = this.world): boolean {
    if (playerIdA === 0 || playerIdB === 0) return false
    const pa = world.party?.get(playerIdA)
    const pb = world.party?.get(playerIdB)
    const partyA = pa?.partyId ?? 0xffff
    const partyB = pb?.partyId ?? 0xffff
    return partyA !== 0xffff && partyA === partyB
  }

  /**
   * 1.13c D2Client `0x6FB55B90` (`SkillIsTargetAlliedUnit`):
   * Returns true iff `skillId` has `Skills.txt TargetAlly` (bit 2: `#52`, `#101`) AND:
   * - for monster: resolves roster owner via `g_pRosterPetList` (rejecting non-roster `-1`),
   *   then requires same party (`0x6FB4D6C0`) or own pet (`ownerId === selfId`).
   * - for remote player: requires same party (`0x6FB4D6C0`, equal `partyId != 0xFFFF`).
   */
  isSkillTargetAlliedUnit113c(unit: ClientUnit, skillId: number, world: ClientWorld = this.world): boolean {
    if (!TARGET_ALLY_SKILL_IDS_113C.has(skillId)) return false
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId === 0) return false
    if (unit.unitType === 'monster') {
      const pet = world.pets?.get(unit.id)
      const ownerId =
        pet !== undefined
          ? pet.ownerId
          : world.merc && world.merc.mercId === unit.id
            ? selfId
            : -1
      if (ownerId < 0) return false
      if (ownerId === selfId) return true
      return this.arePlayersInSameParty113c(selfId, ownerId, world)
    }
    if (unit.unitType === 'player') {
      if (unit.id === selfId) return false
      return this.arePlayersInSameParty113c(selfId, unit.id, world)
    }
    return false
  }

  /**
   * 1.13c Unsummon client start (`SkillCltStFunc[3]` 0x6FB51110): walks the client pet roster (S2C 0x7A, 0x6FBCC4D4)
   * for `pPet->dwUnitId == target && pPet->dwOwnerId == self`, then requires the pet's PetType.txt `unsummon = 1`.
   */
  isOwnUnsummonablePet113c(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    if (unit.unitType !== 'monster') return false
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId === 0) return false
    const pet = world.pets?.get(unit.id)
    if (pet === undefined || pet.ownerId !== selfId) return false
    return PET_TYPE_UNSUMMON_IDX_113C.has(pet.petType)
  }

  isTownOrInteractiveNpc(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    if (unit.unitType !== 'monster') return false
    if (this.isFriendlySummonOrPet(unit, world)) return false
    const inTown = this.isTownArea(world)
    const monKind = getMonsterKindByHcIdx(unit.classId, world.difficulty)
    return (
      Boolean(unit.isNpc) ||
      Boolean(monKind?.interact || monKind?.npc || monKind?.inTown) ||
      isTownNpcHcIdx(unit.classId) ||
      getTownNpcDescriptorByHcIdx(unit.classId) !== undefined ||
      inTown
    )
  }

  isMonsterCorpse(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    if (!this.isMonsterDead(unit, world)) return false
    if (unit.corpseSuppressed || unit.clientNoDraw) return false
    // 1.13c D2Common_10633_CheckCorpseCanBeSelected & D2Common.#11157:
    // corpses with any States.txt udead=1 state (all 13 states: 1,63,96,99,104,107,118,119,143,154,172,173,184)
    // cannot be targeted by corpse skills.
    if (hasUdeadState113c(unit)) {
      return false
    }
    return true
  }

  isMonsterDead(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    // D2Client.dll 0x6FB55440 (UNIT_IsDead): never uses lifePct <= 0 on living monster modes.
    return (
      unit.unitType === 'monster' &&
      !this.isTownOrInteractiveNpc(unit, world) &&
      (unit.dead || unit.mode === 0 || unit.mode === 12 || (unit.flags & 0x10000) !== 0)
    )
  }

  private isDeadOutOfReach(unit: ClientUnit, canTargetCorpse: boolean): boolean {
    return this.isMonsterDead(unit) && !(canTargetCorpse && this.isMonsterCorpse(unit))
  }

  /**
   * A dead player-type unit other than the local player: a player body (Issue #922).
   *
   * 1.13c D2Game `D2GAME_CORPSE_Handler_6FC7FBD0` allocates the body as a new `UNIT_PLAYER` (own GUID, owner class and
   * name, `PLRMODE_DEAD`, `UNITFLAG_CANBEATTACKED` cleared); clients get `0x59`, the mode-17 `0x0D` (code `0x09`) and
   * `0x74`. D2Client `0x6fb55440` treats player modes `0` / `0x11` (and `UNITFLAG_ISDEAD`) as dead.
   */
  isPlayerCorpse(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    if (unit.unitType !== 'player') return false
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId !== 0 && unit.id === selfId) return false
    return unit.dead
  }

  /**
   * 1.13c D2Client `0x6FB4DC30`: a dead player corpse is selectable/lootable ONLY if it is the
   * local player's own corpse OR the corpse owner granted directed loot-permit bit `0x01`
   * (`S2C 0x8C`, `0x6FAFFD90(..., 0x01)`).
   */
  isPlayerCorpseSelectable113c(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    if (!this.isPlayerCorpse(unit, world)) return false
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    const corpseOwnerId = world.corpses?.get(unit.id)
    if (corpseOwnerId !== undefined) {
      if (selfId !== 0 && corpseOwnerId === selfId) return true
      if (selfId !== 0 && typeof world.getPlayerRelationFlags === 'function') {
        return (world.getPlayerRelationFlags(corpseOwnerId, selfId) & 0x01) !== 0
      }
      return false
    }
    // Fallback when S2C 0x74/0x8E corpse roster was not populated: check own name or direct relation bit 0x01.
    if (selfId !== 0 && typeof world.getPlayerRelationFlags === 'function') {
      if ((world.getPlayerRelationFlags(unit.id, selfId) & 0x01) !== 0) return true
    }
    const selfName = world.self?.name
    if (selfName && unit.name && unit.name === selfName) return true
    return false
  }

  /**
   * 1.13c D2Client `0x6FB5646D` -> `0x6FAFFD90(self, targetOwner, 0x08)`:
   * Checks directed hostility bit `0x08` in `_playerRelations` (including resolving monster pet -> owner).
   */
  isPlayerHostile(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId === 0) return false
    let targetOwnerId = 0
    if (unit.unitType === 'player') {
      if (unit.id === selfId) return false
      targetOwnerId = unit.id
    } else if (unit.unitType === 'monster') {
      const pet = world.pets?.get(unit.id)
      if (pet && pet.ownerId !== selfId) {
        targetOwnerId = pet.ownerId
      } else {
        return false
      }
    } else {
      return false
    }
    if (typeof world.getPlayerRelationFlags === 'function') {
      if (
        (world.getPlayerRelationFlags(selfId, targetOwnerId) & 0x08) !== 0 ||
        (world.getPlayerRelationFlags(targetOwnerId, selfId) & 0x08) !== 0
      ) {
        return true
      }
    }
    return false
  }

  isValidSkillTargetUnit(
    unit: ClientUnit | null | undefined,
    skillId: number,
    world: ClientWorld = this.world,
  ): boolean {
    if (!unit) return false
    // 1.13c SkillCltStFunc[23] (SKILLS_CltSt23_IronGolem 0x6FB782A0, Iron Golem #90):
    // UNIT_ITEM, strict ITEMMODE_ONGROUND (mode === 3), metallic (bitfield1 & 2), ITEMFLAG_IDENTIFIED (0x10),
    // valid room (#10331 != NULL), and unclaimed (!#11160).
    if (skillId === 90) {
      return isValidIronGolemItem0x6FB782A0(world as unknown as ClientWorldInternal, unit)
    }
    // 1.13c SkillCltStFunc[3] (Unsummon #3, 0x6FB51110): the target must be in the local pet roster
    // (S2C 0x7A, pPet->dwOwnerId == self) and its PetType.txt row must have `unsummon = 1`.
    if (skillId === 3) {
      return this.isOwnUnsummonablePet113c(unit, world)
    }
    if (unit.unitType === 'monster') {
      if (this.isTownOrInteractiveNpc(unit, world)) return false
      if (this.isFriendlySummonOrPet(unit, world)) {
        if ((unit as { killable?: boolean }).killable === false) return false
        if (
          Number.isInteger(unit.classId) &&
          unit.classId >= 0 &&
          unit.classId < MONSTATS_113C_ROWS.length &&
          (!hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISATT) ||
            hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER) ||
            MONSTATS_113C_ROWS[unit.classId]?.align === 2)
        ) {
          return false
        }
        // Outside town, hostile player's pet can be attacked per 0x6FB5646D.
        if (!this.isTownArea(world) && this.isPlayerHostile(unit, world)) {
          return true
        }
        // D2Client.dll 0x6FB551F0 (TargetPet: strict roster owner === selfId) &
        // 0x6FB55B90 (TargetAlly: roster pet whose owner is in the same party).
        return (
          this.isSkillTargetOwnedPet113c(unit, skillId, world) ||
          this.isSkillTargetAlliedUnit113c(unit, skillId, world)
        )
      }
      if (this.isMonsterCorpse(unit, world)) {
        if (!CORPSE_TARGET_SKILL_IDS.has(skillId)) return false
        const validClassId =
          Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < MONSTATS_113C_ROWS.length
        // 1.13c D2Common.#11157/#10678/#10096/#10444: corpse must carry MonStats2.CORPSESEL (flag index 7).
        if (!validClassId || !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CORPSESEL)) {
          return false
        }
        // 1.13c SkillCltStFunc[20] (0x6FB78410 -> D2Common.#10444, #70 Raise Skeleton & #80 Raise Skeletal Mage):
        // requires MonStats.Velocity (+0x32) != 0 (immobile monsters cannot be raised; note #10444 checks Velocity, not boss).
        if (skillId === 70 || skillId === 80) {
          if ((MONSTATS_113C_ROWS[unit.classId]?.velocity ?? 0) === 0) return false
        }
        // 1.13c SkillCltStFunc[26] (0x6FB76400 -> D2Common.#10096, #131 Find Potion & #150 Grim Ward):
        // requires MonStats2.SOFT (flag index 12) at click/start time.
        if (skillId === 131 || skillId === 150) {
          if (!hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.SOFT)) return false
        }
        // 1.13c SkillCltStFunc[24] (0x6FB78620) & SKILLS_CanUnitBeRevived (0x6FD13180):
        // Revive (#95) additionally rejects bosses, Unique / Champion / SuperUnique / already-revived (state 96)
        // monsters and requires MonStats2.txt revive == 1.
        if (skillId === 95) {
          const monKind = getMonsterKindByHcIdx(unit.classId, world.difficulty)
          if (monKind?.boss || Boolean((unit as { isBoss?: boolean }).isBoss)) return false
          if (unit.isUnique || unit.isChampion || unit.isSuperUnique || unit.states?.has(96)) {
            return false
          }
          if (Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < 734) {
            const pathRec = getMonsterPathRecord(unit.classId)
            if ((pathRec.monStats2Flags & MONSTATS2FLAG_REVIVE) === 0) {
              return false
            }
          }
        }
        return true
      }
      if (this.isMonsterDead(unit, world)) return false
      if (isUnitTargetableCleared113c(unit)) {
        return false
      }
      // Live monster: 1.13c TargetCorpse=1 skills (70/74/80/83/95/131/142/150) cannot target live monsters.
      if (TARGET_CORPSE_SKILL_IDS_113C.has(skillId)) return false
      if ((unit as { killable?: boolean }).killable === false) return false
      const monKind = getMonsterKindByHcIdx(unit.classId, world.difficulty)
      if (monKind !== undefined && !monKind.killable) return false
      if (
        Number.isInteger(unit.classId) &&
        unit.classId >= 0 &&
        unit.classId < MONSTATS_113C_ROWS.length &&
        (!hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISATT) ||
          hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER) ||
          MONSTATS_113C_ROWS[unit.classId]?.align === 2)
      ) {
        return false
      }
      return true
    }
    if (unit.unitType === 'player') {
      const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
      if (selfId !== 0 && unit.id === selfId) return false
      // Player bodies have no UNITFLAG_CANBEATTACKED: D2Client click router 0x6facb7f0 sends them (any non-monster
      // that cannot be attacked) to the interact handler 0x6facab20 (@0x6facbb55), never to a skill (Issue #922).
      if (this.isPlayerCorpse(unit, world)) return false
      // Outside town, directed hostility (0x8C bit 0x08) permits offensive skills; otherwise
      // TargetAlly (0x6FB55B90) requires same-party membership (partyId != 0xFFFF).
      if (!this.isTownArea(world) && this.isPlayerHostile(unit, world)) return true
      return this.isSkillTargetAlliedUnit113c(unit, skillId, world)
    }
    return false
  }

  /**
   * Find the nearest valid corpse for a `Skills.txt SearchEnemyNear=1, TargetCorpse=1` skill
   * (`#70, #74, #80, #83, #95, #131, #142, #150`) within `radiusSubtiles` (`9` per `D2Client 0x6FB0179F..0x6FB017C2`),
   * using `D2Common.#10080` (`0x6FDCF5E0`) octagonal distance `trunc((2*max + min) / 2) < radius + 1`.
   * Re-centers search coordinates onto a hovered non-matching unit per `0x6FB016AC..0x6FB0170C`.
   */
  findNearestValidCorpseForSkill(
    subtileX: number,
    subtileY: number,
    skillId: number,
    world: ClientWorld = this.world,
    radiusSubtiles = 9,
    hoveredUnit?: ClientUnit | null,
  ): ClientUnit | null {
    if (!TARGET_CORPSE_SKILL_IDS_113C.has(skillId)) return null
    const cx = hoveredUnit ? hoveredUnit.x : subtileX
    const cy = hoveredUnit ? hoveredUnit.y : subtileY
    const maxOctDist = radiusSubtiles + 1
    let bestCorpse: ClientUnit | null = null
    let bestOctDist = maxOctDist
    for (const unit of world.getUnitsByType(1)) {
      if (unit.hidden || unit.clientNoDraw || unit.states?.has(0x8f)) continue
      if (!this.isValidSkillTargetUnit(unit, skillId, world)) continue
      const ax = Math.abs(unit.x - cx)
      const ay = Math.abs(unit.y - cy)
      const octDist = Math.trunc((2 * Math.max(ax, ay) + Math.min(ax, ay)) / 2)
      if (octDist < bestOctDist) {
        bestOctDist = octDist
        bestCorpse = unit
      }
    }
    return bestCorpse
  }

  /**
   * `D2Client.dll 0x6FB01741..0x6FB01766` (Iron Golem `#90`, `SearchEnemyNear=1`, `TargetItem=1`):
   * Searches nearby metallic ground `UNIT_ITEM`s (`D2Common.#11064` / `isMetalItemCode113c`) within octagonal
   * radius `9` subtiles (`D2Common.#10080`, re-centered on any hovered non-matching unit per `0x6FB016AC..0x6FB0170C`).
   */
  findNearestValidMetalItemForIronGolem(
    subtileX: number,
    subtileY: number,
    world: ClientWorld = this.world,
    radiusSubtiles = 9,
    hoveredUnit?: ClientUnit | null,
  ): ClientUnit | null {
    if (typeof world.getUnitsByType !== 'function') return null
    const cx = hoveredUnit ? hoveredUnit.x : subtileX
    const cy = hoveredUnit ? hoveredUnit.y : subtileY
    const maxOctDist = radiusSubtiles + 1
    let bestItem: ClientUnit | null = null
    let bestOctDist = maxOctDist
    for (const unit of world.getUnitsByType(4)) {
      if (unit.hidden || unit.clientNoDraw) continue
      if (!this.isValidSkillTargetUnit(unit, 90, world)) continue
      const ax = Math.abs(unit.x - cx)
      const ay = Math.abs(unit.y - cy)
      const octDist = Math.trunc((2 * Math.max(ax, ay) + Math.min(ax, ay)) / 2)
      if (octDist < bestOctDist) {
        bestOctDist = octDist
        bestItem = unit
      }
    }
    return bestItem
  }

  /**
   * Find the nearest valid living monster target for a melee skill within `radiusSubtiles`
   * of `(subtileX, subtileY)`.
   * Allows right-click melee skills (without Shift) to acquire and chase a nearby monster
   * when clicking slightly outside its bounding box (Issue #1298).
   */
  findNearestValidMeleeTarget(
    subtileX: number,
    subtileY: number,
    skillId: number,
    world: ClientWorld = this.world,
    radiusSubtiles = 2.5,
  ): ClientUnit | null {
    if (typeof world.getUnitsByType !== 'function') return null
    const maxDistSq = radiusSubtiles * radiusSubtiles
    let bestTarget: ClientUnit | null = null
    let bestDistSq = maxDistSq
    for (const unit of world.getUnitsByType(1)) {
      if (unit.hidden || unit.clientNoDraw || unit.states?.has(0x8f)) continue
      if (unit.x === 0 && unit.y === 0) continue
      if (this.isMonsterDead(unit, world)) continue
      if (!this.isValidSkillTargetUnit(unit, skillId, world)) continue
      const dx = unit.x - subtileX
      const dy = unit.y - subtileY
      const dSq = dx * dx + dy * dy
      if (dSq <= bestDistSq && (bestTarget === null || dSq < bestDistSq)) {
        bestDistSq = dSq
        bestTarget = unit
      }
    }
    return bestTarget
  }

  /**
   * `D2Client.dll 0x6FB01650` (`SearchEnemyNear=1` living-target branch, `nFindFlags=0x2003`, radius `9`):
   * Finds the nearest valid living hostile monster for ALL `SearchEnemyNear=1` living-target skills
   * (`#86 Attract`, `#88 Bone Prison`, `#121 Fist of the Heavens`, `#137 Taunt`, `#253 Psychic Hammer`,
   * `#275 Dragon Flight`) within `radiusSubtiles` (`9`), re-centering onto a hovered non-matching unit.
   */
  findNearestMonsterForTargetableOnlySkill(
    subtileX: number,
    subtileY: number,
    skillId: number,
    world: ClientWorld = this.world,
    radiusSubtiles = 9,
    hoveredUnit?: ClientUnit | null,
  ): ClientUnit | null {
    if (!SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(skillId)) return null
    if (typeof world.getUnitsByType !== 'function') return null
    const cx = hoveredUnit ? hoveredUnit.x : subtileX
    const cy = hoveredUnit ? hoveredUnit.y : subtileY
    const maxOctDist = radiusSubtiles + 1
    let bestMon: ClientUnit | null = null
    let bestOctDist = maxOctDist
    for (const unit of world.getUnitsByType(1)) {
      if (unit.hidden || unit.clientNoDraw || unit.states?.has(0x8f)) continue
      if (!this.isValidSkillTargetUnit(unit, skillId, world)) continue
      const ax = Math.abs(unit.x - cx)
      const ay = Math.abs(unit.y - cy)
      const octDist = Math.trunc((2 * Math.max(ax, ay) + Math.min(ax, ay)) / 2)
      if (octDist < bestOctDist) {
        bestOctDist = octDist
        bestMon = unit
      }
    }
    return bestMon
  }

  /**
   * Direct world-coordinate mouse down translator (used by headless/unit tests and direct callers).
   * Respects 1.13c skill casting delay (`state 121` / `skilldelay`) and town skill restrictions (`InTown`).
   */
  fromMouseDown(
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
    const activeWorld = worldOverride ?? this.world
    const isRight = ev.button === 'right' || ev.button === 2
    const isShift = Boolean(ev.shiftKey ?? this.shiftHeld)
    const isHold = Boolean(ev.hold)
    const rawSkillId = isRight
      ? (activeWorld.self?.rightSkill ?? this.hudModel?.rightSkillId ?? this.hudManager.hotkeys.rightSkillId)
      : (activeWorld.self?.leftSkill ?? this.hudModel?.leftSkillId ?? this.hudManager.hotkeys.leftSkillId)
    // 1.13c D2Client 0x6FAC8F90 + 0x6FAC9030 (sCheckSkillMessage): if out of mana and Skills.txt
    // AttackNoMana=1 (byte+7 & 0x10), rewrite skill to basic Attack (0) and clear owner itemGuid (-1).
    const rawItemGuid = isRight
      ? (activeWorld.self?.rightSkillItemId ?? 0xffffffff)
      : (activeWorld.self?.leftSkillItemId ?? 0xffffffff)
    const resolvedMsg = resolveSkillMessageFallback113c(
      rawSkillId,
      rawItemGuid,
      this.hasEnoughManaForSkill(rawSkillId, activeWorld),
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
      this.isUnitInTownArea113c(ev.hoveredUnit, activeWorld)
    const canCastSkillHere =
      ((!this.isTownArea(activeWorld) && !targetInTown) || isSkillAllowedInTown(skillId)) && morphAllowed
    if (
      !isRight &&
      !morphAllowed &&
      (isShift ||
        (((!this.isTownArea(activeWorld) && !targetInTown) || isSkillAllowedInTown(skillId)) &&
          this.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)))
    ) {
      if (!isHold) {
        this.triggerImpossibleSpeech(nowMs, activeWorld)
      }
      return null
    }
    const hoveredUnit =
      canCastSkillHere &&
      TARGET_CORPSE_SKILL_IDS_113C.has(skillId) &&
      !(ev.hoveredUnit && this.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)) &&
      (isRight || isShift)
        ? this.findNearestValidCorpseForSkill(ev.worldX, ev.worldY, skillId, activeWorld, 9, ev.hoveredUnit)
        : canCastSkillHere &&
            skillId === 90 &&
            !(
              ev.hoveredUnit &&
              ev.hoveredUnit.unitType === 'item' &&
              this.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)
            ) &&
            (isRight || isShift)
          ? this.findNearestValidMetalItemForIronGolem(ev.worldX, ev.worldY, activeWorld, 9, ev.hoveredUnit)
          : canCastSkillHere &&
              SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(skillId) &&
              !(ev.hoveredUnit && this.isValidSkillTargetUnit(ev.hoveredUnit, skillId, activeWorld)) &&
              (isRight || isShift)
            ? (this.findNearestMonsterForTargetableOnlySkill(
                ev.worldX,
                ev.worldY,
                skillId,
                activeWorld,
                9,
                ev.hoveredUnit,
              ) ?? ev.hoveredUnit)
            : ev.hoveredUnit
    const validTarget = canCastSkillHere && this.isValidSkillTargetUnit(hoveredUnit, skillId, activeWorld)

    if (isRight) {
      if (!canCastSkillHere) {
        if (!isHold) {
          if ((this.isTownArea(activeWorld) || targetInTown) && !isSkillAllowedInTown(skillId)) {
            this.triggerNotInTownSpeech(nowMs, skillId, activeWorld)
          } else if (!morphAllowed) {
            this.triggerImpossibleSpeech(nowMs, activeWorld)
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
      if (!this.hasEnoughManaForSkill(skillId, activeWorld)) {
        this.triggerNeedManaSpeech(nowMs, skillId, activeWorld)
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
          run: this.isCurrentlyRunning(),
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
      if (!this.hasEnoughManaForSkill(skillId, activeWorld)) {
        this.triggerNeedManaSpeech(nowMs, skillId, activeWorld)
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
      run: this.isCurrentlyRunning(),
      to: { x: ev.worldX, y: ev.worldY },
    }
  }

  // ─── State Queries & Configuration ───────────────────────────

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

  bindSkillHotkey(key: string, binding: SkillHotkeyBinding): void {
    const normalized = key.toUpperCase()
    const normItemId = binding.itemId ?? 0xffffffff
    for (const [k, existing] of this.skillHotkeys.entries()) {
      if (
        k !== normalized &&
        existing.hand === binding.hand &&
        existing.skillId === binding.skillId &&
        (existing.itemId ?? 0xffffffff) === normItemId
      ) {
        this.skillHotkeys.delete(k)
      }
    }
    this.skillHotkeys.set(normalized, binding)
  }

  getSkillHotkey(key: string): SkillHotkeyBinding | undefined {
    const normalized = key.toUpperCase()
    const b = this.skillHotkeys.get(normalized)
    if (b && !this.isSkillSelectable113c(b.skillId, b.itemId)) {
      this.skillHotkeys.delete(normalized)
      return undefined
    }
    return b
  }

  /** Last selected skill hotkey slot `0..15` (`0x6FBC9D70` in `D2Client.dll`). */
  private lastSelectedHotkeySlot113c = 0

  handleWheel(deltaY: number, nowMs = performance.now()): boolean {
    if (deltaY === 0) return false
    const wp = this.hudManager.worldPanels as any
    if (
      (wp?.escapeMenuOpen && wp?.escapeMenuScreen === 'controls') ||
      wp?.npcMenu?.talking ||
      wp?.npcSpeech != null ||
      this.hudManager.leftPanel === 'hire' ||
      wp?.activePanel === 'hire' ||
      this.hudManager.leftPanel === 'msg'
    ) {
      if (typeof (this.hudManager as any).handleWheel === 'function') {
        return (this.hudManager as any).handleWheel(deltaY)
      }
    }
    const wheelKey = deltaY < 0 ? 'WheelUp' : 'WheelDown'
    const wheelEvent = { key: wheelKey, code: wheelKey }
    const kb = this.hudManager.getActiveKeyBindings?.()
    if (kb) {
      if (matchesKeyBinding(kb, 'selectPreviousSkill', wheelEvent)) {
        return this.cycleBoundSkills113c(-1, nowMs)
      }
      if (matchesKeyBinding(kb, 'selectNextSkill', wheelEvent)) {
        return this.cycleBoundSkills113c(1, nowMs)
      }
      return this.handleKeyDown(wheelEvent, nowMs)
    }
    return this.cycleBoundSkills113c(deltaY < 0 ? -1 : 1, nowMs)
  }

  /**
   * 1.13c `SelectPreviousSkill` (`0x6FAEA8E0`, command 39, `step = -1`) /
   * `SelectNextSkill` (`0x6FAEA8C0`, command 40, `step = 1`) -> `sub_6FAED6D0(step)` (`0x6FAED6D0`).
   */
  cycleBoundSkills113c(step: -1 | 1, nowMs = performance.now()): boolean {
    if (this.isSelfDeadForCommands113c() || this.isModalInputMode113c()) {
      return false
    }
    if (this.hudModel && this.skillHotkeys.size === 0) {
      return this.hudModel.cycleBoundSkills(step)
    }
    const dir = step > 0 ? 1 : -1
    let count = Math.abs(step) || 1
    const currentRightSkill =
      this.world.self?.rightSkill || this.hudManager.hotkeys?.rightSkillId || 0

    const resolveSlot = (
      slot: number,
    ): { hand: Hand; skillId: number; itemId: number; key: string } | null => {
      const key = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
      const cb = this.skillHotkeys.get(key)
      const wb = this.world.skillHotkeys?.get(slot)
      const hb = this.hudManager.hotkeys?.bindings?.get(key)
      const hand: Hand | undefined = cb?.hand ?? wb?.hand ?? hb?.side
      const skillId = cb?.skillId ?? wb?.skill ?? hb?.skillId
      const itemId = cb?.itemId ?? wb?.itemId ?? hb?.itemId ?? 0xffffffff
      if (!hand || skillId === undefined || skillId < 0 || skillId === 0xffff || skillId === 0x7fff) {
        return null
      }
      return { hand, skillId, itemId, key }
    }

    let startSlot = this.lastSelectedHotkeySlot113c & 0x0f
    const startEntry = resolveSlot(startSlot)
    if (!startEntry || startEntry.hand !== 'right' || startEntry.skillId !== currentRightSkill) {
      for (let s = 0; s < 16; s++) {
        const e = resolveSlot(s)
        if (e && e.hand === 'right' && e.skillId === currentRightSkill) {
          startSlot = s
          break
        }
      }
    }

    let matchedSlot = -1
    let matchedEntry: { hand: Hand; skillId: number; itemId: number; key: string } | null = null
    let edi = startSlot + dir
    for (let ebx = 0; ebx < 16; ebx++) {
      if (edi < 0) edi = 15
      else if (edi >= 16) edi = 0
      const entry = resolveSlot(edi)
      if (entry && entry.hand === 'right') {
        // D2Client.dll 0x6FAED6D0: skip temporarily unavailable slots WITHOUT deleting any binding.
        if (this.isSkillSelectable113c(entry.skillId, entry.itemId)) {
          matchedSlot = edi
          matchedEntry = entry
          count -= 1
          if (count === 0) break
        }
      }
      edi += dir
    }

    if (matchedSlot === -1 || !matchedEntry) return false
    this.lastSelectedHotkeySlot113c = matchedSlot
    if (this.hudManager.hotkeys) {
      this.hudManager.hotkeys.lastSelectedSlot = matchedSlot
      this.hudManager.hotkeys.rightSkillId = matchedEntry.skillId
    }
    this.pendingQuickCastRestoreSkillId = null
    if (this.hudModel) {
      this.hudModel.selectSkill('right', matchedEntry.skillId, matchedEntry.itemId)
    } else {
      if (this.world.self) {
        ;(this.world.self as { rightSkill?: number }).rightSkill = matchedEntry.skillId
      }
      this.dispatchRateLimited(
        {
          type: 'SelectSkill',
          hand: 'right',
          skill: matchedEntry.skillId,
          itemId: matchedEntry.itemId,
        },
        nowMs,
      )
    }
    return true
  }

  // ─── Coordinate & Hit-Testing Helpers ────────────────────────

  /**
   * 1.13c D2Client `0x6fb01e80` HoverUpdate priority score (`0x6fba2190`):
   * - `player`: `0` (`+1` when dead `0x6fb55440`)
   * - `monster`: `0` (`-8` when dead corpse `#10648` / mode DT/DD)
   * - `tile` (warp): `0`
   * - `item`: `-4` (`+10` when Alt is held so ground items take precedence)
   * - `object`: `-6`
   */
  private computeHoverPriority113c(unit: ClientUnit): number {
    switch (unit.unitType) {
      case 'player':
        return unit.dead ? 1 : 0
      case 'monster':
        return this.isMonsterDead(unit) ? -8 : 0
      case 'tile':
        return 0
      case 'item':
        // D2Client.dll 0x6FB56BA3: Alt disables world-sprite hit-tests on ground items so only
        // Alt label plaques capture clicks (no +10 sprite boost).
        return -4
      case 'object':
        return -6
      default:
        return -10
    }
  }

  /**
   * Compute the active 1.13c horizontal camera shift (`computePanelCameraShift`) from open HUD
   * side panels (`leftPanel` / `rightPanel`) and the active viewport profile's dock width.
   */
  private resolvePanelShiftX(): number {
    const hud = (this.hudManager ?? this.hudModel?.hudManager) as
      | {
          readonly leftPanel?: string | undefined
          readonly rightPanel?: string | undefined
          readonly viewportProfile?: ViewportProfile | undefined
        }
      | undefined
    const profile = hud?.viewportProfile ?? this.camera.viewportProfile ?? VIEWPORT_800x600
    const tradeState = (hud as any)?.trade ?? (hud as any)?.worldPanels?.trade
    const isPendingTradeOnly =
      hud?.leftPanel === 'trade' &&
      !tradeState?.active &&
      (tradeState?.pendingModal === 'wait' || tradeState?.pendingModal === 'request')
    const leftOpen = Boolean(hud?.leftPanel && hud.leftPanel !== 'none' && !isPendingTradeOnly)
    const rightOpen = Boolean(hud?.rightPanel && hud.rightPanel !== 'none')
    return computePanelCameraShift(leftOpen, rightOpen, panelDockWidth(profile))
  }

  /**
   * Sync the camera sub-tile anchor from the local movement predictor / server position and
   * update its `panelShiftX` from open HUD side panels. Returns the active `panelShiftX`.
   */
  private syncCameraState(): number {
    if (this.predictor) {
      const snap = this.predictor.getSnapshot()
      if (snap.x !== 0 || snap.y !== 0) {
        this.camera.update(snap.x, snap.y)
      }
    } else if (this.world.self.x !== 0 || this.world.self.y !== 0) {
      this.camera.update(this.world.self.x, this.world.self.y)
    }
    const panelShiftX = this.resolvePanelShiftX()
    if (typeof this.camera.setPanelShiftX === 'function') {
      this.camera.setPanelShiftX(panelShiftX)
    }
    // D2Client.dll 0x6FB010F0..0x6FB01169 + 0x6FB3B158..0x6FB3B1A7: `gWorldOffsetX/Y` include
    // active `UpdateScreenShake` pixel offsets so pointer unprojection matches rendered sprites.
    const shake = this.world.screenShake
    if (typeof this.camera.setShakeOffset === 'function') {
      this.camera.setShakeOffset(shake?.offsetX ?? 0, shake?.offsetY ?? 0)
    }
    return panelShiftX
  }

  private cameraScreenToSubtile(
    screenX: number,
    screenY: number,
    panelShiftX = this.resolvePanelShiftX(),
  ): { readonly x: number; readonly y: number } {
    this.camera.setPanelShiftX?.(panelShiftX)
    return this.camera.screenToSubtile(screenX, screenY, panelShiftX)
  }

  private cameraSubtileToScreen(
    subX: number,
    subY: number,
    panelShiftX = this.resolvePanelShiftX(),
  ): { readonly x: number; readonly y: number } {
    this.camera.setPanelShiftX?.(panelShiftX)
    return this.camera.subtileToScreen(subX, subY, panelShiftX)
  }

  /**
   * When a side panel opens or closes while the pointer is on screen, re-evaluate HUD
   * interception and world hover against the newly panned camera (`panelShiftX`).
   */
  private syncHoverAfterPanelChange(): void {
    const hud = (this.hudManager ?? this.hudModel?.hudManager) as
      | {
          readonly leftPanel?: string | undefined
          readonly rightPanel?: string | undefined
        }
      | undefined
    const leftPanel = String(hud?.leftPanel ?? 'none')
    const rightPanel = String(hud?.rightPanel ?? 'none')
    const panelShiftX = this.syncCameraState()
    const changed =
      leftPanel !== this.lastSyncedLeftPanel ||
      rightPanel !== this.lastSyncedRightPanel ||
      panelShiftX !== this.lastSyncedPanelShiftX
    this.lastSyncedLeftPanel = leftPanel
    this.lastSyncedRightPanel = rightPanel
    this.lastSyncedPanelShiftX = panelShiftX
    if (!changed || !this.hasPointerMoved || this.selectionLocked) {
      return
    }
    if (this.isPointIntercepted(this.lastPointerX, this.lastPointerY)) {
      this.setHoveredUnit(null)
      return
    }
    const target = this.resolvePointerTarget(this.lastPointerX, this.lastPointerY)
    this.setHoveredUnit(target.hoveredUnit)
  }

  /** Arm the 500ms (`0x1F4`) warp-tile hover debounce after a room/area transition (`D2Client 0x6FB01F1B -> 0x6FB01470`). */
  notifyRoomChanged(nowMs = Date.now()): void {
    this.warpHoverDebounceArmed = true
    this.warpHoverDebounceUntilMs = nowMs + 500
  }

  /**
   * Test if unit's screen-space bounding box contains `(screenX, screenY)`.
   * Follows 1.13c `D2Client.dll` `0x6fb01e80` (`HoverUpdate`):
   * - Sticky selection (`0x6fb01ec0..0x6fb01eef`) keeps ANY previously hovered unit still passing hit-test
   *   (dropping `UNIT_ITEM` when `/nopickup` or Alt is active).
   * - 500ms (`0x1F4`) warp-tile hover debounce after room/area change (`0x6fb01f13..0x6fb01f28` -> `0x6fb01470`).
   * - Closed-door occlusion priority (`0x6fb020c4..0x6fb0210b` -> `0x6fb01230`/`0x6fb012e0`): a closed door
   *   strictly separating player and a non-object target beats units behind it.
   * - Base priority (`0x6fba2190`), breaking ties by smallest squared distance to the **local player** (`0x6fb010b0`).
   */
  findUnitAtScreenPoint(screenX: number, screenY: number, nowMs = Date.now()): ClientUnit | null {
    const panelShiftX = this.syncCameraState()
    const localPlayerId = this.world.selfId
    const predSnap = this.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : this.world.self.x
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : this.world.self.y

    // 1.13c D2Client 0x6FB01F13..0x6FB01F28: detect room/area change and arm 500ms warp-tile hover debounce.
    const revealedRoomKey =
      typeof this.world.resolveRoomKeyAt === 'function'
        ? this.world.resolveRoomKeyAt(selfX, selfY)
        : null
    const activeRoomTag = revealedRoomKey
      ? `area:${this.world.areaId}:r:${revealedRoomKey}`
      : `area:${this.world.areaId}`
    if (this.lastHoverRoomKey !== '' && activeRoomTag !== this.lastHoverRoomKey) {
      this.warpHoverDebounceArmed = true
      this.warpHoverDebounceUntilMs = nowMs + 500
    }
    this.lastHoverRoomKey = activeRoomTag
    if (this.warpHoverDebounceArmed && nowMs >= this.warpHoverDebounceUntilMs) {
      this.warpHoverDebounceArmed = false
    }
    const leftSkill = this.hudModel ? this.hudModel.leftSkillId : this.hudManager.hotkeys.leftSkillId
    const rightSkill = this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId
    const equippedSkills = [
      this.world.self.leftSkill,
      this.world.self.rightSkill,
      leftSkill,
      rightSkill,
    ]
    const canTargetCorpse = equippedSkills.some((s) => CORPSE_TARGET_SKILL_IDS.has(s))

    const isSelectableCandidate = (unit: ClientUnit): boolean => {
      if (unit.hidden || unit.clientNoDraw) {
        return false
      }
      // 1.13c D2Client 0x6FB5693B: reject client-only units (dwFlags bit 21 = 0x200000).
      if ((unit.flags & 0x200000) !== 0) {
        return false
      }
      // 1.13c D2Client 0x6FB568E0: require flagsEx bit 7 (0x80) when explicitly cleared.
      if (typeof unit.flagsEx === 'number' && (unit.flagsEx & 0x80) === 0) {
        return false
      }
      const skillTargetsPetOrAlly = (u: ClientUnit): boolean =>
        equippedSkills.some(
          (s) =>
            this.isSkillTargetOwnedPet113c(u, s, this.world) ||
            this.isSkillTargetAlliedUnit113c(u, s, this.world),
        )
      if (unit.unitType === 'player') {
        if (localPlayerId !== 0 && unit.id === localPlayerId) {
          return false
        }
        // 1.13c D2Client 0x6FB56321 / 0x6FB4DC30: dead player corpse requires own corpse OR loot-permit bit 0x01.
        if (this.isPlayerCorpse(unit)) {
          return this.isPlayerCorpseSelectable113c(unit, this.world)
        }
        // 1.13c D2Client 0x6FB562A0: in town, living remote players are selectable (trade/interact);
        // outside town, living remote players require hostility (bit 0x08) OR same-party TargetAlly skill.
        if (
          !this.isTownArea() &&
          !this.isPlayerHostile(unit) &&
          !equippedSkills.some((s) => this.isSkillTargetAlliedUnit113c(unit, s, this.world))
        ) {
          return false
        }
      } else if (unit.unitType === 'item') {
        // /nopickup (0x6FBCC2F0): HoverUpdate 0x6fb01e80 never selects ground items while it is set.
        if (this.world.noPickup) {
          return false
        }
        // D2Client.dll 0x6FB56B99..0x6FB56BA3: UNIT_ITEM sprite hit-test requires mode === 3 AND !UI_HOLDALT.
        if (unit.mode !== 3 || this.altHeld) {
          return false
        }
      } else if (unit.unitType === 'object') {
        if (!isObjectSelectableInMode(unit.classId, unit.mode)) {
          return false
        }
      } else if (unit.unitType === 'monster') {
        if (unit.selectableCleared === true || unit.states?.has(0x8f)) {
          return false
        }
        // 1.13c Submerge (#176 CltSt[37] `0x6FB069C0`: `dwFlags &= ~0x0E`) & MagottDown (#162 CltSt[33] `0x6FB06BB0`):
        // units whose 0x0E targetability bits are cleared (or spawned submerged in MONMODE_SEQUENCE) are non-targetable.
        if (!this.isMonsterDead(unit) && isUnitTargetableCleared113c(unit)) {
          return false
        }
        // 1.13c SelectProc 0x6FB56250 (sandleaper baseId 0x4E = 78..82): non-selectable in mode 14/leap-hide.
        if (
          unit.classId >= 78 &&
          unit.classId <= 82 &&
          unit.mode === 14
        ) {
          return false
        }
        // 1.13c D2Client 0x6FB56491..0x6FB564B0: check MonStats2.alSel (bit 4) BEFORE noSel (bit 5)!
        const hasAlSel = hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ALSEL)
        if (!hasAlSel && !unit.isNpc && !isTownNpcHcIdx(unit.classId)) {
          if (hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOSEL)) {
            return false
          }
          if (
            !this.isMonsterDead(unit) &&
            unit.classId >= 0 &&
            unit.classId < MONSTATS2_FLAGS_BY_HCIDX.length &&
            MONSTATS2_FLAGS_BY_HCIDX[unit.classId] != null &&
            !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISSEL)
          ) {
            return false
          }
        }
        if (this.isFriendlySummonOrPet(unit)) {
          if (this.isTownArea()) {
            // 1.13c D2Client 0x6FB56363: in town, monster pets require SkillIsTargetOwnedPet (0x6FB551F0).
            if (!equippedSkills.some((s) => this.isSkillTargetOwnedPet113c(unit, s, this.world))) {
              return false
            }
          } else if (!this.isPlayerHostile(unit) && !skillTargetsPetOrAlly(unit)) {
            return false
          }
        }
        if (this.isDeadOutOfReach(unit, canTargetCorpse)) {
          return false
        }
      }
      return true
    }

    const testUnit = (unit: ClientUnit): boolean => {
      // 1.13c D2Client 0x6FB56C80..0x6FB56C86: Barbarian (type==0, classId==4) in mode 18 (Whirlwind/Seq) auto-hits.
      if (unit.unitType === 'player' && unit.classId === 4 && unit.mode === 18) {
        return true
      }
      const hb = typeof (unit as any).getHitBox === 'function'
        ? (unit as any).getHitBox()
        : ((unit as any).hitBox ?? { left: -24, top: -48, width: 48, height: 48 })
      if (hb.width <= 0 || hb.height <= 0) {
        return false
      }
      const pos = this.cameraSubtileToScreen(unit.x, unit.y, panelShiftX)
      // 1.13c D2Client 0x6FB557E0 (WarpIsPointInClickArea): inclusive [SelectX, SelectX+SelectDX] x [SelectY, SelectY+SelectDY].
      if (unit.unitType === 'tile') {
        return (
          screenX >= pos.x + hb.left &&
          screenX <= pos.x + hb.left + hb.width &&
          screenY >= pos.y + hb.top &&
          screenY <= pos.y + hb.top + hb.height
        )
      }
      // 1.13c D2Client 0x6FB1A677 / 0x6FB56CC1: half-open [left, left+width) == inclusive [left, left+width-1].
      return (
        screenX >= pos.x + hb.left &&
        screenX < pos.x + hb.left + hb.width &&
        screenY >= pos.y + hb.top &&
        screenY < pos.y + hb.top + hb.height
      )
    }

    // 1. Sticky current selection (`0x6fb01ec0..0x6fb01eef`): retain ANY previously hovered unit that still
    // passes HitTest(u, x, y, 1) and selectable checks (incl. objects -6, items -4, corpses -8), dropping
    // UNIT_ITEM when /nopickup (`0x6fbcc2f0`) or Alt-label mode is active and skipping debounced warps.
    if (
      this.hoveredUnit &&
      !(this.hoveredUnit.unitType === 'tile' && this.warpHoverDebounceArmed && nowMs < this.warpHoverDebounceUntilMs) &&
      (!this.altHeld || this.hoveredUnit.unitType === 'item') &&
      this.world.getUnit(this.hoveredUnit.unitType, this.hoveredUnit.id) === this.hoveredUnit &&
      isSelectableCandidate(this.hoveredUnit) &&
      testUnit(this.hoveredUnit)
    ) {
      return this.hoveredUnit
    }

    let bestUnit: ClientUnit | null = null
    let bestScore = -Infinity
    let bestPlayerDistSq = Infinity

    for (const unitType of [1, 0, 5, 4, 2] as const) {
      for (const unit of this.world.getUnitsByType(unitType)) {
        if (unitType === 5 && this.warpHoverDebounceArmed && nowMs < this.warpHoverDebounceUntilMs) {
          continue
        }
        if (!isSelectableCandidate(unit)) continue
        if (!testUnit(unit)) continue
        const score = this.computeHoverPriority113c(unit)
        // D2Client.dll 0x6FB010B0..0x6FB010E2 (`D2Common.#10651` X, `#11142` Y): squared isometric screen-pixel distance.
        const playerDistSq = unitScreenPixelDistSq113c(unit.x, unit.y, selfX, selfY)
        if (bestUnit === null) {
          bestUnit = unit
          bestScore = score
          bestPlayerDistSq = playerDistSq
          continue
        }
        // D2Client.dll 0x6FB020C4..0x6FB0210B (`0x6FB01230`/`0x6FB012E0`): a closed door (`IsDoor != 0`,
        // `mode === 0`) strictly separating the local player and a non-object unit takes hover precedence
        // over that occluded unit behind the door.
        if (unit.unitType !== 'object' && bestUnit.unitType === 'object') {
          if (isClosedDoorSeparatingPlayerAndUnit113c(bestUnit, unit, selfX, selfY)) {
            continue
          }
        } else if (unit.unitType === 'object' && bestUnit.unitType !== 'object') {
          if (isClosedDoorSeparatingPlayerAndUnit113c(unit, bestUnit, selfX, selfY)) {
            bestUnit = unit
            bestScore = score
            bestPlayerDistSq = playerDistSq
            continue
          }
        }
        if (
          score > bestScore ||
          (score === bestScore && playerDistSq < bestPlayerDistSq)
        ) {
          bestUnit = unit
          bestScore = score
          bestPlayerDistSq = playerDistSq
        }
      }
    }

    return bestUnit
  }

  /**
   * Convert screen coordinates `(screenX, screenY)` (in canvas pixels, supporting
   * any registered `ViewportProfile`) to world subtile coordinates and hit-test units.
   */
  resolvePointerTarget(screenX: number, screenY: number, _hitRadiusSubtiles = 2.5): PointerWorldTarget {
    const panelShiftX = this.syncCameraState()
    const subtile = this.cameraScreenToSubtile(screenX, screenY, panelShiftX)

    // 1. Hit-test visible ground item label plaques (`Alt` or hovered item label boxes)
    const labelBoxes = this.hudManager.groundItemLabelBoxes
    if (labelBoxes && labelBoxes.length > 0) {
      for (let i = labelBoxes.length - 1; i >= 0; i--) {
        const box = labelBoxes[i]!
        if (
          screenX >= box.x &&
          screenX <= box.x + box.width &&
          screenY >= box.y &&
          screenY <= box.y + box.height
        ) {
          const itemUnit = this.world.getUnit('item', box.id)
          if (itemUnit && itemUnit.mode !== 5) {
            return {
              subtileX: subtile.x,
              subtileY: subtile.y,
              hoveredUnit: itemUnit,
            }
          }
        }
      }
    }

    // 2. Hit-test world units using screen-space bounding box (1.13c HoverUpdate 0x6fb01e80 -> HitTest 0x6fb568e0)
    const screenUnit = this.findUnitAtScreenPoint(screenX, screenY)
    return {
      subtileX: subtile.x,
      subtileY: subtile.y,
      hoveredUnit: screenUnit,
    }
  }

  /**
   * Pick the closest interactive unit within `radiusSubtiles` of `(subtileX, subtileY)`.
   * Excludes the local player unit, friendly summons/pets/traps, monsters with state `0x8F`,
   * and dead/corpse monsters unless corpse skill is active.
   */
  pickUnitAtSubtile(
    subtileX: number,
    subtileY: number,
    radiusSubtiles = 2.5,
    altSubtileX?: number,
    altSubtileY?: number,
  ): ClientUnit | null {
    const localPlayerId = this.world.selfId
    const radiusSq = radiusSubtiles * radiusSubtiles
    let bestUnit: ClientUnit | null = null
    let bestScore = -Infinity
    let bestDistSq = radiusSq
    const hasAlt = altSubtileX !== undefined && altSubtileY !== undefined
    const leftSkill = this.hudModel ? this.hudModel.leftSkillId : this.hudManager.hotkeys.leftSkillId
    const rightSkill = this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId
    const canTargetCorpse =
      CORPSE_TARGET_SKILL_IDS.has(this.world.self.leftSkill) ||
      CORPSE_TARGET_SKILL_IDS.has(this.world.self.rightSkill) ||
      CORPSE_TARGET_SKILL_IDS.has(leftSkill) ||
      CORPSE_TARGET_SKILL_IDS.has(rightSkill)
    const canTargetAllyOrPet =
      ALLY_OR_PET_TARGET_SKILL_IDS.has(this.world.self.leftSkill) ||
      ALLY_OR_PET_TARGET_SKILL_IDS.has(this.world.self.rightSkill) ||
      ALLY_OR_PET_TARGET_SKILL_IDS.has(leftSkill) ||
      ALLY_OR_PET_TARGET_SKILL_IDS.has(rightSkill)

    const candidateTypes = [1, 0, 5, 4, 2] as const
    for (const unitType of candidateTypes) {
      for (const unit of this.world.getUnitsByType(unitType)) {
        if (unit.hidden || unit.clientNoDraw) {
          continue
        }
        if (unitType === 0) {
          if (localPlayerId !== 0 && unit.id === localPlayerId) {
            continue
          }
          if (
            !this.isPlayerCorpse(unit) &&
            !this.isTownArea() &&
            !this.isPlayerHostile(unit) &&
            !canTargetAllyOrPet &&
            (this.world.party?.get(unit.id)?.hostile === false ||
              (unit as { hostile?: boolean }).hostile === false)
          ) {
            continue
          }
        }
        if (unitType === 4 && unit.mode === 5) {
          continue
        }
        if (unitType === 2 && !isObjectSelectableInMode(unit.classId, unit.mode)) {
          continue
        }
        if (unitType === 1) {
          if (unit.states?.has(0x8f)) {
            continue
          }
          if (!unit.isNpc && !isTownNpcHcIdx(unit.classId)) {
            if (hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOSEL)) {
              continue
            }
            if (
              !this.isMonsterDead(unit) &&
              unit.classId >= 0 &&
              unit.classId < MONSTATS2_FLAGS_BY_HCIDX.length &&
              MONSTATS2_FLAGS_BY_HCIDX[unit.classId] != null &&
              !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISSEL)
            ) {
              continue
            }
          }
          if (this.isFriendlySummonOrPet(unit) && !canTargetAllyOrPet) {
            continue
          }
          if (this.isDeadOutOfReach(unit, canTargetCorpse)) {
            continue
          }
        }
        let unitSubX = unit.x
        let unitSubY = unit.y
        if (unitType === 5) {
          const hb =
            typeof (unit as { getHitBox?: () => { left: number; top: number; width: number; height: number } })
              .getHitBox === 'function'
              ? unit.getHitBox()
              : unit.hitBox
          if (hb) {
            const ox = hb.left + hb.width / 2
            const oy = hb.top + hb.height / 2
            unitSubX += (ox / 16 + oy / 8) / 2
            unitSubY += (oy / 8 - ox / 16) / 2
          }
        }
        const dx = unitSubX - subtileX
        const dy = unitSubY - subtileY
        const d2Primary = dx * dx + dy * dy
        const d2 = hasAlt
          ? Math.min(d2Primary, (unitSubX - altSubtileX!) ** 2 + (unitSubY - altSubtileY!) ** 2)
          : d2Primary
        const objMeta = unitType === 2 ? CANONICAL_113C_OBJECTS[unit.classId] : undefined
        const objMaxSpan = objMeta ? Math.max(objMeta.sizeX ?? 0, objMeta.sizeY ?? 0) : 0
        const isLargeInteractiveObj =
          unitType === 2 &&
          (objMaxSpan > 2 ||
            unit.classId === 59 ||
            unit.classId === 60 ||
            unit.classId === 342 ||
            unit.classId === 563 ||
            unit.classId === 565 ||
            unit.classId === 566 ||
            unit.classId === 569 ||
            WAYPOINT_CLASS_IDS_113C.has(unit.classId) ||
            Boolean(objMeta?.isDoor))
        const minObjRadius = Math.max(4, objMaxSpan / 2 + 1.5)
        const effRadiusSq = isLargeInteractiveObj
          ? Math.max(radiusSq, minObjRadius * minObjRadius)
          : radiusSq
        if (d2 <= effRadiusSq) {
          const score = this.computeHoverPriority113c(unit)
          if (bestUnit === null || score > bestScore || (score === bestScore && d2 < bestDistSq)) {
            bestScore = score
            bestDistSq = d2
            bestUnit = unit
          }
        }
      }
    }

    return bestUnit
  }

  /**
   * Returns true if `(screenX, screenY)` is intercepted by the HUD (any `ViewportProfile`)
   * or an external UI overlay.
   */
  isPointIntercepted(screenX: number, screenY: number): boolean {
    if (this.isExternalUiIntercepted?.(screenX, screenY)) {
      return true
    }
    return this.hudManager.isPointInterceptedByHud(screenX, screenY)
  }

  /**
   * Checks whether `unit` stands in a town room/area (`D2Client.dll 0x6FACBA99..0x6FACBAF6`),
   * resolving via `world.resolveAreaFromRevealedRooms(unit.x, unit.y)` first (falling back to
   * synthetic `unit.areaId` only when no revealed room covers `(unit.x, unit.y)`).
   */
  isUnitInTownArea113c(unit: ClientUnit, world: ClientWorld = this.world): boolean {
    const revealedArea =
      typeof world.resolveAreaFromRevealedRooms === 'function'
        ? world.resolveAreaFromRevealedRooms(unit.x, unit.y)
        : 0
    if (revealedArea > 0) {
      return isTownLevel(revealedArea)
    }
    const syntheticArea = (unit as { areaId?: number }).areaId
    return typeof syntheticArea === 'number' && syntheticArea > 0 && isTownLevel(syntheticArea)
  }

  /**
   * 1.13c D2Client `0x6FAD9F30` (`sCanInterruptSkill`): direct busy-gate check via `busyGate113c`.
   * Returns `true` when no skill is active, skillId is out of range, `Skills.txt interrupt=1`,
   * or the local player has returned to mode 1 (NU) / 5 (TN).
   */
  canInterruptActiveSkill113c(): boolean {
    const selfUnit =
      this.world.selfId !== 0 ? this.world.getUnit('player', this.world.selfId) : undefined
    const castState = selfUnit?.castState ?? this.world.self.castState
    const selfMode = selfUnit ? selfUnit.mode : this.world.self.mode
    return busyGate113c({
      usedSkillId: castState ? castState.skillId : null,
      selfMode,
    })
  }

  /**
   * 1.13c D2Client `0x6FAD9F30` (`sCanInterruptSkill`) integrated with active cast animation gating:
   * - If the player has returned to mode 1 (NU) or 5 (TN), never busy (even before `castState.untilMs`).
   * - If `busyGate113c` returns `false` (`Skills.txt interrupt === 0` e.g. Zeal/Whirlwind/Jab/Strafe),
   *   blocks until mode returns to NU/TN.
   * - For `interrupt === 1` skills: channeling sustain (`#41`/`#230`) or switching to a different skill
   *   is allowed; same-skill hold repeats wait for the active cast frame window to complete.
   */
  isPlayerBusyCasting(nowMs = performance.now(), activeSkillId?: number): boolean {
    const selfUnit =
      this.world.selfId !== 0 ? this.world.getUnit('player', this.world.selfId) : undefined
    const castState = selfUnit?.castState ?? this.world.self.castState
    if (!castState) return false
    const selfMode = selfUnit ? selfUnit.mode : this.world.self.mode
    // 1.13c 0x6FAD9F81..0x6FAD9F8C: NU (1) / TN (5) always passes immediately even before untilMs expires.
    if (selfMode === 1 || selfMode === 5) {
      return false
    }
    const canInterrupt = busyGate113c({
      usedSkillId: castState.skillId,
      selfMode,
    })
    if (!canInterrupt) {
      return true
    }
    if (
      activeSkillId !== undefined &&
      (activeSkillId !== castState.skillId || activeSkillId === 41 || activeSkillId === 230)
    ) {
      return false
    }
    if (castState.untilMs !== undefined) {
      return nowMs < castState.untilMs
    }
    const elapsed = castState.elapsedMs ?? 0
    const duration = castState.durationMs ?? 0
    return duration > 0 && elapsed < duration
  }

  // ─── Mouse / Pointer Input Handlers ──────────────────────────

  /**
   * Explicitly set or clear the currently hovered world unit and sync HUD monster target.
   */
  setHoveredUnit(unit: ClientUnit | null): void {
    this.hoveredUnit = unit
    if (
      unit &&
      unit.unitType === 'monster' &&
      !this.isTownOrInteractiveNpc(unit) &&
      !this.isFriendlySummonOrPet(unit) &&
      !this.isMonsterDead(unit)
    ) {
      this.hudModel?.setHoveredMonster(unit.id)
    } else {
      this.hudModel?.setHoveredMonster(null)
    }
  }

  /**
   * Returns the server unit ID of the NPC currently targeted for deferred interaction upon arrival, or null.
   */
  getPendingNpcInteractId(): number | null {
    return this.pendingNpcInteractId
  }

  /**
   * Returns the server unit ID of the object currently targeted for deferred interaction upon arrival, or null.
   */
  getPendingObjectInteractId(): number | null {
    return this.pendingObjectInteractId
  }

  /**
   * Returns the server unit ID of the warp (`UNIT_TILE = 5`) currently targeted for deferred interaction upon arrival, or null.
   */
  getPendingWarpInteractId(): number | null {
    return this.pendingWarpInteractId
  }

  /**
   * Checks whether the player at `(selfX, selfY)` is within canonical 1.13c interaction range:
   * - For `UNIT_TILE` (warp): `D2Common #10407(warp, player) <= 4` (`0x6facaee7` / `0x6fcf02dc`,
   *   {@link isWarpInInteractRange113c}).
   * - For `UNIT_OBJECT`: `D2Common #10594` (`0x6fd81000`, `UNITS_IsObjectInInteractRange`) using
   *   `Objects.txt` `(SizeX, SizeY)` (`+0x0d0, +0x0d4`). Waypoints follow this box exactly like
   *   vanilla — the click walks the player up to the `SizeX/SizeY` footprint ±2 sub-tiles
   *   (corner-trimmed) before `C2S 0x13` fires (`OperateRange` is a legacy column unused by
   *   `#10594`); no extra Euclidean slack (the old `hypot <= 4.5` let 1x1 waypoints open from
   *   ~2x too far).
   * - For NPCs / monsters: the D2Client NPC interaction range {@link isNpcInInteractRange113c}
   *   (`#10407(npc, player)` table distance `<= 2` for MonStats `interact` NPCs and `<= 5` for other
   *   monsters on `'click'` (ProcessClick 0x6facb00f / 0x6facb01b), `<= 2` on `'arrival'` (deferred
   *   interaction 0x6fac9ef07)), on integer sub-tile coordinates (`Math.round` = `wPosX/wPosY`).
   *   Whether the NPC is walking does not matter (#890).
   */
  /**
   * 1.13c D2Client `0x6FB57E38..0x6FB57E3D` (`TeleportUnitToPosition` S2C 0x15 UnitReassign):
   * Clears `[0x6fbcc2f8]` (`selectionLocked`) and `[0x6fbcc2f4]` (`lockedTargetUnit`) on local player reassign.
   */
  clearSelectionLock(): void {
    this.selectionLocked = false
    this.lockedTargetUnit = null
  }

  /**
   * 1.13c D2Client `0x6FACABAD` / `0x6FACACBF` / `0x6FACADD3` (`D2Common.#10324(player, target, 0x804)`):
   * Checks whether a solid wall / missile-barrier (`0x804`) blocks direct line-of-sight between
   * `(fromX, fromY)` and `(toX, toY)` before immediate interaction.
   */
  isInteractionLosBlocked0x804(fromX: number, fromY: number, toX: number, toY: number): boolean {
    const lv = this.levelViewAt(fromX, fromY)
    if (!lv || !lv.collision || lv.collision.length === 0) return false
    const x0 = Math.round(fromX)
    const y0 = Math.round(fromY)
    const x1 = Math.round(toX)
    const y1 = Math.round(toY)
    const dx = Math.abs(x1 - x0)
    const dy = Math.abs(y1 - y0)
    const steps = Math.max(dx, dy)
    if (steps <= 1) return false
    for (let i = 1; i < steps; i++) {
      const cx = Math.round(x0 + ((x1 - x0) * i) / steps)
      const cy = Math.round(y0 + ((y1 - y0) * i) / steps)
      if ((getCollisionWorldSubTile(lv, cx, cy) & 0x804) !== 0) {
        return true
      }
    }
    return false
  }

  isWithinInteractionMeleeRange(
    selfX: number,
    selfY: number,
    targetUnit: ClientUnit,
    phase: NpcInteractPhase113c = 'click',
    world: ClientWorld = this.world,
  ): boolean {
    if (!Number.isFinite(selfX) || !Number.isFinite(selfY) || !Number.isFinite(targetUnit.x) || !Number.isFinite(targetUnit.y)) {
      return false
    }
    // 1.13c D2Common.#10594 (0x6fd81051) / #10162: integer part of 16.16 fixed-point coordinates.
    const sx = Math.trunc(selfX)
    const sy = Math.trunc(selfY)
    const tx = Math.trunc(targetUnit.x)
    const ty = Math.trunc(targetUnit.y)
    if (targetUnit.unitType === 'tile' || (targetUnit as { kind?: unknown }).kind === 'warp') {
      return isWarpInInteractRange113c(sx, sy, tx, ty)
    }
    if (targetUnit.unitType === 'object') {
      return isObjectInInteractRange113c(sx, sy, 2, tx, ty, targetUnit.classId)
    }
    if (targetUnit.unitType === 'player' || targetUnit.unitType === 'item') {
      // 1.13c D2Client 0x6FACACBF / 0x6FACADD3: D2Common #10407(target, player) <= 2 (never throws RangeError).
      const targetSizeX = targetUnit.unitType === 'player' ? 2 : 0
      return D2Common_10399_AtSubtiles(tx, ty, targetSizeX, sx, sy, 2) <= 2
    }
    if (targetUnit.unitType !== 'monster') {
      return false
    }
    const validMonClass =
      Number.isInteger(targetUnit.classId) &&
      targetUnit.classId >= 0 &&
      targetUnit.classId < 734
    return isNpcInInteractRange113c({
      phase,
      interact: validMonClass && monsterHasInteractFlag113c(targetUnit.classId),
      playerX: sx,
      playerY: sy,
      npcX: tx,
      npcY: ty,
      npcSizeX: validMonClass ? world.getUnitSizeX(targetUnit) : 0,
    })
  }


  /**
   * 1.13c D2Client `GetSelectedUnit` (`0x6fb01a80` -> `HitTest(unit, 0, 0, 0)` `0x6fb568e0`):
   * When `gHasSelectedUnit` (`this.lockedTargetUnit`) is empty, returns `null` without modifying
   * `this.selectionLocked` (`0x6fb01a80..0x6fb01a87`, preserving empty-ground hold lock `0x6facb8f0`).
   * Otherwise re-validates the locked unit without testing cursor point-in-box (`bCursor = 0`). If
   * lookup returns null or `HitTest` fails (hidden, `clientNoDraw`, submerged/non-targetable, dead
   * without a `TargetCorpse` skill, airborne item `mode !== 3`, or non-selectable object mode),
   * clears BOTH `this.selectionLocked = false` (`0x6fbcc2f8`) and `this.lockedTargetUnit = null`
   * (`0x6fbcc2f4`) before returning `null` (`0x6fb01ac4..0x6fb01ad8`).
   * (Note: `/nopickup` `[0x6fbcc2f0]` is checked only in `0x6fb01e80` hover-pick at `0x6fb01edb` /
   * `0x6fb02011`, not inside `HitTest` `0x6fb568e0`.)
   */
  private resolveLockedHoldTarget113c(skillId: number): ClientUnit | null {
    const locked = this.lockedTargetUnit
    if (!locked) return null
    const clearLock = (): null => {
      this.lockedTargetUnit = null
      this.selectionLocked = false
      if (this.hoveredUnit?.unitType === locked.unitType && this.hoveredUnit?.id === locked.id) {
        this.hoveredUnit = null
      }
      return null
    }
    const liveUnit = this.world.getUnit(locked.unitType, locked.id)
    if (!liveUnit || liveUnit.hidden || liveUnit.clientNoDraw || liveUnit.selectableCleared || (liveUnit.flags & 0x200000) !== 0) {
      return clearLock()
    }
    if (liveUnit.unitType === 'item') {
      if (liveUnit.mode !== 3 || this.altHeld || (liveUnit.flags !== 0 && (liveUnit.flags & 0x02) === 0)) {
        return clearLock()
      }
    } else if (liveUnit.unitType === 'monster') {
      if (liveUnit.states?.has(0x8f)) {
        return clearLock()
      }
      if (!this.isMonsterDead(liveUnit) && isUnitTargetableCleared113c(liveUnit)) {
        return clearLock()
      }
      if (liveUnit.classId >= 78 && liveUnit.classId <= 82 && liveUnit.mode === 14) {
        return clearLock()
      }
      if (TARGET_CORPSE_SKILL_IDS_113C.has(skillId)) {
        if (!this.isValidSkillTargetUnit(liveUnit, skillId)) {
          return clearLock()
        }
      } else if (
        this.isDeadOutOfReach(liveUnit, CORPSE_TARGET_SKILL_IDS.has(skillId))
      ) {
        return clearLock()
      }
    } else if (liveUnit.unitType === 'player') {
      if (liveUnit.dead || liveUnit.mode === 0 || liveUnit.mode === 17) {
        if (!TARGET_CORPSE_SKILL_IDS_113C.has(skillId) && !this.isPlayerCorpseSelectable113c(liveUnit)) {
          return clearLock()
        }
      }
    } else if (liveUnit.unitType === 'object') {
      if (!isObjectSelectableInMode(liveUnit.classId, liveUnit.mode)) {
        return clearLock()
      }
    }
    this.lockedTargetUnit = liveUnit
    return liveUnit
  }

  /**
   * Returns the local player's current animation mode (`[player+0x10]`), or `null` if no self unit exists.
   */
  private getSelfPlayerMode(): number | null {
    const selfUnit =
      this.world.selfId !== 0 ? this.world.getUnit('player', this.world.selfId) : undefined
    return selfUnit ? selfUnit.mode : null
  }

  /**
   * 1.13c D2Client `0x6fac86a0` walk-click adjust + 7-frame hold-walk gate on a single monotonic 25Hz clock.
   */
  private applyWalkAdjust113c(
    selfX: number,
    selfY: number,
    clickX: number,
    clickY: number,
    run: boolean,
    phase: 'down' | 'hold',
    nowMs: number,
  ): WalkAdjustResult113c {
    const worldFrame = Math.trunc(this.world.frameCount ?? 0)
    const timeFrame = Math.floor((Number.isFinite(nowMs) ? nowMs : 0) / 40)
    const source: 'world' | 'time' = worldFrame > 0 ? 'world' : 'time'
    const frame = source === 'world' ? worldFrame : timeFrame
    if (this.walkClockSource !== 'none' && this.walkClockSource !== source) {
      this.lastWalkFrame = frame - HOLD_WALK_FRAME_WINDOW_113C
    }
    this.walkClockSource = source
    const selfMode = this.getSelfPlayerMode() ?? this.world.self?.mode ?? 1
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
      lastWalkFrame: this.lastWalkFrame,
    })
    if (result.accepted) {
      this.lastWalkFrame = result.lastWalkFrame
    }
    return result
  }

  /**
   * Returns the live world sub-tile coordinates under `(screenX, screenY)`.
   */
  private resolveLiveCursorSubtile(screenX: number, screenY: number): { readonly x: number; readonly y: number } {
    const panelShiftX = this.syncCameraState()
    return this.cameraScreenToSubtile(screenX, screenY, panelShiftX)
  }

  /**
   * Handle pointer move at `(screenX, screenY)` in canvas coordinates.
   */
  handlePointerMove(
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
    this.syncPointerModifiers(resolvedModifiers)
    this.hasPointerMoved = true
    this.lastPointerX = screenX
    this.lastPointerY = resolvedY
    const hud = (this.hudManager ?? this.hudModel?.hudManager) as
      | {
          readonly leftPanel?: string | undefined
          readonly rightPanel?: string | undefined
        }
      | undefined
    this.lastSyncedLeftPanel = String(hud?.leftPanel ?? 'none')
    this.lastSyncedRightPanel = String(hud?.rightPanel ?? 'none')
    this.lastSyncedPanelShiftX = this.syncCameraState()
    this.hudManager.handleMouseMove(screenX, resolvedY)

    const tc = (this.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
    if (tc?.enabled && tc.joystick.active && tc.joystick.pointerId === MOUSE_JOYSTICK_POINTER_ID) {
      if (tc.joystick.magnitude > 0 && resolvedNowMs - this.lastHoldDispatchMs >= 40) {
        const predSnap = this.predictor?.getSnapshot()
        const selfX =
          predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : (this.world.self?.x ?? 0)
        const selfY =
          predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : (this.world.self?.y ?? 0)
        const joyTarget = computeJoystickWorldSubTileTarget(
          selfX,
          selfY,
          tc.joystick.dx,
          tc.joystick.dy,
          6,
        )
        const isRunning = tc.joystick.locomotionMode === 'run' || this.isCurrentlyRunning()
        const walkAdj = this.applyWalkAdjust113c(
          selfX,
          selfY,
          joyTarget.x,
          joyTarget.y,
          isRunning,
          'hold',
          resolvedNowMs,
        )
        if (walkAdj.accepted) {
          this.lastHoldDispatchMs = resolvedNowMs
          this.cancelActiveNpcOrStashForWorldAction(null, selfX, selfY, resolvedNowMs)
          this.clearPendingItemPickup()
          this.pendingNpcInteractId = null
          this.pendingObjectInteractId = null
          this.pendingWarpInteractId = null
          this.world.cancelPendingMeleeAttack?.()
          const path = this.startLocalPathPrediction(walkAdj.x, walkAdj.y, isRunning)
          this.dispatchRateLimited(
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

    if (this.isPointIntercepted(screenX, resolvedY)) {
      if (!this.selectionLocked) {
        this.hoveredUnit = null
        this.assists.showHoveredMonster(null)
      }
      return
    }

    // 1.13c D2Client 0x6fb01e80 HoverUpdate: skipped while selection lock (0x6fbcc2f8) is active!
    if (!this.selectionLocked) {
      const target = this.resolvePointerTarget(screenX, resolvedY)
      this.hoveredUnit = target.hoveredUnit
      if (
        target.hoveredUnit &&
        target.hoveredUnit.unitType === 'monster' &&
        !this.isTownOrInteractiveNpc(target.hoveredUnit) &&
        !this.isFriendlySummonOrPet(target.hoveredUnit) &&
        !this.isMonsterDead(target.hoveredUnit)
      ) {
        this.assists.showHoveredMonster(target.hoveredUnit.id)
      } else {
        this.assists.showHoveredMonster(null)
      }
    }

    const liveSubtile = this.resolveLiveCursorSubtile(screenX, resolvedY)

    // If holding left mouse button in world space, evaluate hold repeat against locked selection / ground lock
    if (this.leftMouseDown) {
      if (this.lockedPointerUnit?.unitType === 'item') {
        if (Math.hypot(screenX - this.pointerDownX, resolvedY - this.pointerDownY) <= 12) {
          return
        }
        this.lockedPointerUnit = null
      }
      const leftSkillId =
        this.world.self?.leftSkill ||
        (this.hudModel ? this.hudModel.leftSkillId : this.hudManager.hotkeys.leftSkillId)
      if (this.isPlayerBusyCasting(resolvedNowMs, leftSkillId)) {
        return
      }
      if (resolvedNowMs - this.lastHoldDispatchMs >= 40) {
        const hold = this.resolveLeftHoldAction(screenX, resolvedY, () => (this.selectionLocked ? this.resolveLockedHoldTarget113c(leftSkillId) : this.hoveredUnit))
        if (hold === null) return
        this.lastHoldDispatchMs = resolvedNowMs
        this.triggerPrimaryWorldAction(
          liveSubtile.x,
          liveSubtile.y,
          hold.unit,
          resolvedNowMs,
          true,
        )
      }
    } else if (this.rightMouseDown) {
      const rightSkillId =
        this.world.self?.rightSkill ||
        (this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId)
      if (this.isPlayerBusyCasting(resolvedNowMs, rightSkillId)) {
        return
      }
      if (resolvedNowMs - this.lastHoldDispatchMs >= 40) {
        let holdUnit = this.selectionLocked
          ? this.resolveLockedHoldTarget113c(rightSkillId)
          : this.hoveredUnit
        const hasValidHoldTarget =
          holdUnit !== null &&
          (rightSkillId === 90
            ? holdUnit.unitType === 'item' && this.isValidSkillTargetUnit(holdUnit, 90)
            : this.isValidSkillTargetUnit(holdUnit, rightSkillId))
        if (!hasValidHoldTarget && TARGET_CORPSE_SKILL_IDS_113C.has(rightSkillId)) {
          holdUnit = this.findNearestValidCorpseForSkill(liveSubtile.x, liveSubtile.y, rightSkillId, this.world, 9, holdUnit)
        } else if (!hasValidHoldTarget && rightSkillId === 90) {
          holdUnit = this.findNearestValidMetalItemForIronGolem(liveSubtile.x, liveSubtile.y, this.world, 9, holdUnit)
        } else if (!hasValidHoldTarget && SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId)) {
          holdUnit = this.findNearestMonsterForTargetableOnlySkill(liveSubtile.x, liveSubtile.y, rightSkillId, this.world, 9, holdUnit)
        }
        const gate = clickGate113c({
          phase: 'hold',
          pressKind: this.pressKind,
          targetType: holdUnit ? holdUnit.unitType : null,
          selfMode: this.getSelfPlayerMode(),
        })
        if (!gate.pass) {
          return
        }
        this.lastHoldDispatchMs = resolvedNowMs
        this.triggerSecondaryWorldAction(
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
  handlePointerDown(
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
    this.syncPointerModifiers(resolvedModifiers)
    if (typeof screenXOrEvent !== 'number') {
      ;(screenXOrEvent as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper = true
    }
    this.assists.noteManual(resolvedNowMs)
    this.lastPointerX = screenX
    this.lastPointerY = resolvedY
    this.pointerDownX = screenX
    this.pointerDownY = resolvedY
    this.hudManager.handleMouseMove(screenX, resolvedY)

    // D2Client.dll 0x6FBA8C40 (`WM_MBUTTONDOWN` -> `0x6FAC2050` `0x100`),
    // `0x6FBA8C4C` (`WM_XBUTTONDOWN` -> `0x6FAC2000` `0x101`/`0x102`): route middle/side mouse
    // buttons through the command binding table so secondary defaults (Automap/ShowItems/ToggleRunWalk)
    // and custom mouse bindings execute cleanly.
    const mouseBindingCode = mouseButtonToBindingCode113c(resolvedButton)
    if (mouseBindingCode !== null) {
      this.handleKeyDown({ key: mouseBindingCode, code: mouseBindingCode }, resolvedNowMs)
      return null
    }

    // 1.13c D2Client 0x6faf48fb / 0x6faf474a: next button-down clears previous selection lock first
    if (resolvedButton === 0 || resolvedButton === 2) {
      this.selectionLocked = false
      this.lockedTargetUnit = null
      this.pressKind = 0
    }

    // 1. Check external UI interception first
    if (this.isExternalUiIntercepted?.(screenX, resolvedY)) {
      return null
    }

    // 2. Route HUD clicks to HudManager (status bar, orbs, skill popup, belt, open panels, or modal speech/cursor state)
    const wp = this.hudManager.worldPanels as
      | {
          readonly npcMenu?: { readonly talking?: boolean } | null
          readonly npcSpeech?: unknown
          readonly npcConfirmDialog?: unknown
          readonly npcTransactionErrorModal?: unknown
          readonly vendorTradeState?: string
          readonly trade?: { readonly pendingModal?: 'wait' | 'request' | null } | null
        }
      | undefined
    const pendingIdentifyId = (this.hudManager as { readonly pendingIdentifyScrollId?: unknown })
      .pendingIdentifyScrollId
    const hasModalHudSpeechOrCursor = Boolean(
      wp?.npcMenu?.talking ||
        (!wp?.npcMenu && wp?.npcSpeech !== null && wp?.npcSpeech !== undefined) ||
        wp?.npcConfirmDialog != null ||
        wp?.npcTransactionErrorModal != null ||
        wp?.trade?.pendingModal === 'wait' ||
        wp?.trade?.pendingModal === 'request' ||
        this.hudManager.inventory?.isIdentifyMode?.() ||
        (pendingIdentifyId !== null && pendingIdentifyId !== undefined) ||
        (wp?.vendorTradeState !== undefined && wp.vendorTradeState !== 'idle') ||
        (this.hudManager.inventory?.cursorItem !== null &&
          this.hudManager.inventory?.cursorItem !== undefined),
    )
    if (this.hudManager.isPointInterceptedByHud(screenX, resolvedY) || hasModalHudSpeechOrCursor) {
      if (resolvedButton === 0 || resolvedButton === 2) {
        this.hudManager.handleClick(screenX, resolvedY, resolvedButton, {
          shiftKey: this.shiftHeld,
          ctrlKey: this.ctrlHeld,
          altKey: this.altHeld,
        })
        this.syncHoverAfterPanelChange()
      }
      return null
    }

    // 3. World-space action
    const preHovered = this.hoveredUnit
    const resolvedTarget = this.resolvePointerTarget(screenX, resolvedY)
    const target: PointerWorldTarget =
      resolvedTarget.hoveredUnit === null && preHovered !== null && screenX === 0 && resolvedY === 0
        ? { subtileX: preHovered.x, subtileY: preHovered.y, hoveredUnit: preHovered }
        : resolvedTarget
    this.hoveredUnit = target.hoveredUnit

    if (resolvedButton === 0) {
      this.leftMouseDown = true
      this.dragPickupAttempts.clear()
      this.lastHoldDispatchMs = resolvedNowMs
      this.lockedPointerUnit =
        target.hoveredUnit?.unitType === 'item' ? target.hoveredUnit : null
      const leftSkillId =
        this.world.self?.leftSkill ||
        (this.hudModel ? this.hudModel.leftSkillId : this.hudManager.hotkeys.leftSkillId)
      const downGate = clickGate113c({
        phase: 'down',
        pressKind: this.pressKind,
        targetType: target.hoveredUnit ? target.hoveredUnit.unitType : null,
        selfMode: this.getSelfPlayerMode(),
      })
      this.pressKind = downGate.pressKind
      // 1.13c D2Client 0x6fb01e30 (unit lock) / 0x6facb8f0 (location lock):
      // Lock selection for the entire mouse press so moving monsters stay locked and ground holds never pick passing monsters.
      this.selectionLocked = true
      this.lockedTargetUnit = target.hoveredUnit
      if (this.isPlayerBusyCasting(resolvedNowMs, leftSkillId)) {
        return null
      }
      return this.triggerPrimaryWorldAction(
        target.subtileX,
        target.subtileY,
        target.hoveredUnit,
        resolvedNowMs,
        false,
      )
    }

    if (resolvedButton === 2) {
      this.rightMouseDown = true
      this.lastHoldDispatchMs = resolvedNowMs
      this.lockedPointerUnit = null
      const rightSkillId =
        this.world.self?.rightSkill ||
        (this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId)
      const resolvedRightUnit =
        TARGET_CORPSE_SKILL_IDS_113C.has(rightSkillId) &&
        !(target.hoveredUnit && this.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId))
          ? this.findNearestValidCorpseForSkill(target.subtileX, target.subtileY, rightSkillId, this.world, 9, target.hoveredUnit)
          : rightSkillId === 90 &&
              !(
                target.hoveredUnit &&
                target.hoveredUnit.unitType === 'item' &&
                this.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId)
              )
            ? this.findNearestValidMetalItemForIronGolem(target.subtileX, target.subtileY, this.world, 9, target.hoveredUnit)
            : SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId) &&
                !(target.hoveredUnit && this.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId))
              ? (this.findNearestMonsterForTargetableOnlySkill(
                  target.subtileX,
                  target.subtileY,
                  rightSkillId,
                  this.world,
                  9,
                  target.hoveredUnit,
                ) ?? target.hoveredUnit)
              : !this.shiftHeld &&
                  typeof this.world.isSelfMeleeSkill === 'function' &&
                  this.world.isSelfMeleeSkill(rightSkillId) &&
                  !(target.hoveredUnit && this.isValidSkillTargetUnit(target.hoveredUnit, rightSkillId))
                ? this.findNearestValidMeleeTarget(target.subtileX, target.subtileY, rightSkillId)
              : target.hoveredUnit
      const isRightItemOrObject =
        resolvedRightUnit !== null &&
        (resolvedRightUnit.unitType === 'object' || resolvedRightUnit.unitType === 'item')
      const effectiveRightUnit =
        resolvedRightUnit &&
        (this.isValidSkillTargetUnit(resolvedRightUnit, rightSkillId) ||
          (isRightItemOrObject && canRightSkillTargetObjectOrItem(rightSkillId)))
          ? resolvedRightUnit
          : null
      const downGate = clickGate113c({
        phase: 'down',
        pressKind: this.pressKind,
        targetType: effectiveRightUnit ? effectiveRightUnit.unitType : null,
        selfMode: this.getSelfPlayerMode(),
      })
      this.pressKind = downGate.pressKind
      this.selectionLocked = true
      this.lockedTargetUnit = effectiveRightUnit
      if (this.isPlayerBusyCasting(resolvedNowMs, rightSkillId)) {
        return null
      }
      return this.triggerSecondaryWorldAction(
        target.subtileX,
        target.subtileY,
        resolvedRightUnit,
        resolvedNowMs,
        false,
      )
    }

    return null
  }

  handleMouseDown(
    screenXOrEvent:
      | number
      | ({ readonly clientX: number; readonly clientY: number; readonly button?: number } &
          PointerModifierState),
    screenY = 0,
    button = 0,
    nowMs = performance.now(),
    modifiers?: PointerModifierState,
  ): DispatchedCommandRecord | null {
    return this.handlePointerDown(screenXOrEvent, screenY, button, nowMs, modifiers)
  }

  /**
   * Whether the primary (left) or secondary (right) mouse button is currently held down.
   */
  isPointerDown(): boolean {
    const tc = (this.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
    return this.leftMouseDown || this.rightMouseDown || Boolean(tc?.joystick?.active)
  }

  /**
   * Handle mouse/pointer button release.
   */
  handlePointerUp(button: number): void {
    if (button === 0) {
      const tc = (this.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
      if (tc?.joystick?.active && (tc.joystick.pointerId ?? MOUSE_JOYSTICK_POINTER_ID) === MOUSE_JOYSTICK_POINTER_ID) {
        tc.handlePointerUp(MOUSE_JOYSTICK_POINTER_ID)
        this.stopTouchLocomotion(performance.now())
        this.hudManager.syncPublishedState?.()
      }
      this.leftMouseDown = false
      this.dragPickupAttempts.clear()
      this.lastHoldDispatchMs = 0
      this.lockedPointerUnit = null
      if (!this.rightMouseDown) {
        this.selectionLocked = false
        this.lockedTargetUnit = null
        this.pressKind = 0
      }
    } else if (button === 2) {
      this.rightMouseDown = false
      this.lastHoldDispatchMs = 0
      if (!this.leftMouseDown) {
        this.selectionLocked = false
        this.lockedTargetUnit = null
        this.pressKind = 0
      }
    } else {
      const mouseBindingCode = mouseButtonToBindingCode113c(button)
      if (mouseBindingCode !== null) {
        this.handleKeyUp({ key: mouseBindingCode, code: mouseBindingCode })
      }
    }
  }

  // ─── World Action Execution ──────────────────────────────────

  /**
   * 1.13c `D2Client.dll` (`0x6faf7b20` `NPC_Cancel` / `0x6fb09ed0` `UI_CloseStash` -> `0x4F 0x12`):
   * Any world-space action (ground movement, item pickup, warp, casting, or clicking a different
   * entity) cancels an active NPC session (`C2S 0x30 NpcCancel`) or closes an open Stash (`C2S 0x4F 0x12`).
   */
  private cancelActiveNpcOrStashForWorldAction(
    hoveredUnit: ClientUnit | null,
    selfX: number,
    selfY: number,
    nowMs: number,
  ): void {
    const npcInt = (this.world.npcInteraction ?? {}) as typeof this.world.npcInteraction
    const wp = this.hudManager.worldPanels as any
    const activeNpcId =
      (npcInt.unitType !== 2 ? (npcInt.npcId ?? null) : null) ??
      wp?.npcMenu?.npcUnitId ??
      wp?.npcMenu?.npcId ??
      (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0
        ? wp.npcSpeech.npcId
        : null) ??
      (this.hudManager.leftPanel === 'vendor' ? wp?.vendorNpcId : null) ??
      (this.hudManager.leftPanel === 'hire' ||
      this.hudManager.leftPanel === 'imbue' ||
      this.hudManager.leftPanel === 'add_sockets' ||
      this.hudManager.leftPanel === 'personalize'
        ? wp?.activeNpcId
        : null) ??
      null
    const hasActiveNpcUi =
      (npcInt.unitType !== 2 && (npcInt.npcId ?? null) !== null) ||
      Boolean(wp?.npcMenu) ||
      (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0) ||
      this.hudManager.leftPanel === 'vendor' ||
      this.hudManager.leftPanel === 'hire' ||
      this.hudManager.leftPanel === 'imbue' ||
      this.hudManager.leftPanel === 'add_sockets' ||
      this.hudManager.leftPanel === 'personalize'

    if (hasActiveNpcUi) {
      const clickingSameNpcInRange =
        hoveredUnit !== null &&
        hoveredUnit.unitType === 'monster' &&
        activeNpcId !== null &&
        hoveredUnit.id === activeNpcId &&
        this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
      if (!clickingSameNpcInRange) {
        if (this.hudModel) {
          this.hudModel.cancelNpcSession(activeNpcId ?? undefined)
          if (this.hudManager.leftPanel === 'vendor') {
            wp?.clearVendorShop?.()
            this.hudManager.hideLeftPanelFromWorld('vendor')
          }
        } else {
          if (activeNpcId !== null && activeNpcId > 0) {
            const cancelCmd: ClientCommand = {
              type: 'NpcCancel',
              target: { unitType: UNIT_TYPE_TO_ID.monster, id: activeNpcId },
            }
            this.world.noteOutgoingCommand(cancelCmd, nowMs)
            this.sendCommand(cancelCmd, nowMs)
          }
          if (wp) {
            wp.npcMenu = null
            if (wp.npcSpeech && (activeNpcId === null || wp.npcSpeech.npcId === activeNpcId)) {
              wp.npcSpeech = null
            }
          }
          if (this.hudManager.leftPanel === 'vendor') {
            wp?.clearVendorShop?.()
            this.hudManager.hideLeftPanelFromWorld('vendor')
          } else if (
            this.hudManager.leftPanel === 'hire' ||
            this.hudManager.leftPanel === 'imbue' ||
            this.hudManager.leftPanel === 'add_sockets' ||
            this.hudManager.leftPanel === 'personalize'
          ) {
            this.hudManager.leftPanel = 'none'
            if (wp) wp.activePanel = 'none'
            if (this.hudManager.rightPanel === 'inv') {
              this.hudManager.rightPanel = 'none'
              this.hudManager.inventory.visible = false
            }
            this.hudManager.syncPublishedState()
          }
        }
      }
    }

    const isStashOpen = Boolean(npcInt.stashOpen || this.hudManager.leftPanel === 'stash')
    if (isStashOpen) {
      const clickingStashInRange =
        hoveredUnit !== null &&
        hoveredUnit.unitType === 'object' &&
        hoveredUnit.classId === 267 &&
        this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
      if (!clickingStashInRange) {
        if (this.hudModel) {
          this.hudModel.closeStash()
          if (this.hudManager.leftPanel === 'stash') {
            this.hudManager.hideLeftPanelFromWorld('stash')
          }
        } else {
          const closeCmd: ClientCommand = {
            type: 'ClickButton',
            buttonId: ClickButtonId.CloseStash,
            amount: 0,
          }
          this.world.noteOutgoingCommand(closeCmd, nowMs)
          this.sendCommand(closeCmd, nowMs)
          this.hudManager.hideLeftPanelFromWorld('stash')
        }
      }
    }

    const isCubeOpen = Boolean(npcInt.cubeOpen || this.hudManager.leftPanel === 'cube')
    if (isCubeOpen) {
      if (this.hudModel) {
        this.hudModel.closeCube()
        if (this.hudManager.leftPanel === 'cube') {
          this.hudManager.hideLeftPanelFromWorld('cube')
        }
      } else {
        const closeCmd: ClientCommand = {
          type: 'ClickButton',
          buttonId: ClickButtonId.CloseCube,
          amount: 0,
        }
        this.world.noteOutgoingCommand(closeCmd, nowMs)
        this.sendCommand(closeCmd, nowMs)
        this.hudManager.hideLeftPanelFromWorld('cube')
      }
    }

    // D2Client.dll 0x6FB5A4E0..0x6FB5A6D7 (`WaypointUI_OnLButtonDown` -> `0x6FB5A380` `WaypointUI_Close`):
    // Clicking in the world (`mouseX > screenWidth / 2`) while `UI_WAYPOINT` (`0x14`) is open closes the
    // Waypoint UI and sends `C2S 0x49 { waypointGUID, 0 }` BEFORE forwarding the click to the world so
    // `D2Game.dll` (`0x6FC8E930`) clears `pPlayer->bInteract = 0` (`+0x6C`) while the player is still in
    // range of the waypoint (`distSq <= 51` at `0x6FCECB50`), allowing subsequent `0x13` object interactions
    // (Town Portal / Waypoint / Chest) to succeed.
    const activeWaypointId =
      (this.hudModel ? ((this.hudModel as any).activeWaypointUnitId ?? null) : null) ??
      this.world.waypointUnitId ??
      null
    const isWaypointOpen = Boolean(
      this.world.waypointOpen ||
        this.hudManager.leftPanel === 'waypoint' ||
        wp?.activePanel === 'waypoint' ||
        (this.hudModel && !(this.hudModel as any).waypointPacketSent && activeWaypointId !== null),
    )
    if (isWaypointOpen) {
      if (this.hudModel) {
        this.hudModel.closeWaypoint()
        if (this.hudManager.leftPanel === 'waypoint') {
          this.hudManager.hideLeftPanelFromWorld('waypoint')
        }
      } else {
        if (activeWaypointId !== null && activeWaypointId > 0) {
          const closeCmd: ClientCommand = {
            type: 'WaypointGo',
            waypointId: activeWaypointId,
            destAreaId: 0,
          }
          this.world.noteOutgoingCommand(closeCmd, nowMs)
          this.sendCommand(closeCmd, nowMs)
        }
        this.world.clearWaypointInteraction?.()
        this.hudManager.hideLeftPanelFromWorld('waypoint')
      }
      if (wp && wp.activePanel === 'waypoint') {
        wp.activePanel = 'none'
      }
    }

    const isOrificeOpen = Boolean(
      npcInt.window === 'orifice' ||
        npcInt.activeWindow === 'orifice' ||
        this.hudManager.leftPanel === 'orifice' ||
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
        this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
      if (!clickingOrificeInRange) {
        if (this.hudModel) {
          this.hudModel.closeHoradricOrifice(activeOrificeId ?? undefined)
          if (this.hudManager.leftPanel === 'orifice') {
            this.hudManager.hideLeftPanelFromWorld('orifice')
          }
        } else {
          if (wp?.questRewardItem) {
            if (!this.hudManager.inventory.cursorItem) {
              this.hudManager.inventory.cursorItem = wp.questRewardItem
            } else {
              this.hudManager.inventory.autoPlaceInGrid(wp.questRewardItem)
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
              playerUnitId: (this.world.selfId || 0xffffffff) >>> 0,
            }
            this.world.noteOutgoingCommand(closeCmd, nowMs)
            this.sendCommand(closeCmd, nowMs)
          }
          this.hudManager.hideLeftPanelFromWorld('orifice')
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
        this.world.clearObjectNpcInteraction?.(objId)
      }
    }
  }

  /**
   * Execute primary (left-click) action at world subtile `(subtileX, subtileY)`.
   */
  triggerPrimaryWorldAction(
    subtileX: number,
    subtileY: number,
    hoveredUnit: ClientUnit | null = null,
    nowMs = performance.now(),
    isHold = false,
    forceToInventory = false,
  ): DispatchedCommandRecord | null {
    const outer = this.dispatchingFreshPress
    this.dispatchingFreshPress = !isHold
    try {
      return this.runPrimaryWorldAction(subtileX, subtileY, hoveredUnit, nowMs, isHold, forceToInventory)
    } finally {
      this.dispatchingFreshPress = outer
    }
  }

  private runPrimaryWorldAction(subtileX: number, subtileY: number, hoveredUnit: ClientUnit | null, nowMs: number, isHold: boolean, forceToInventory = false): DispatchedCommandRecord | null {
    const isRunning = this.isCurrentlyRunning()
    const rawLeftSkillId =
      this.world.self?.leftSkill || (this.hudModel ? this.hudModel.leftSkillId : this.hudManager.hotkeys.leftSkillId)
    // 1.13c D2Client 0x6FAC8F90 + 0x6FAC9030: AttackNoMana=1 falls back to skill 0 (Attack) and clears itemGuid (-1).
    const rawLeftItemGuid = this.world.self?.leftSkillItemId ?? 0xffffffff
    const leftFallback = resolveSkillMessageFallback113c(
      rawLeftSkillId,
      rawLeftItemGuid,
      this.hasEnoughManaForSkill(rawLeftSkillId, this.world),
    )
    const leftSkillId = leftFallback.skillId
    if (leftFallback.rewritten) {
      this.world.setPendingSkillFallback0x6FAC9030?.('left', leftSkillId, leftFallback.itemGuid)
    }
    const hoveredTargetInTown =
      hoveredUnit !== null && this.isUnitInTownArea113c(hoveredUnit, this.world)
    const canCastLeftSkillHere =
      (!this.isTownArea() && !hoveredTargetInTown) || isSkillAllowedInTown(leftSkillId)
    const predSnap = this.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : this.world.self.x
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : this.world.self.y

    // 1.13c D2Client ProcessClick 0x6FACB844..0x6FACB8BE + 0x6FB01650: plain left-click (!this.shiftHeld) on
    // empty ground walks unconditionally; Shift+left-click snaps SearchEnemyNear=1 living-target skills (radius 9).
    if (
      this.shiftHeld &&
      canCastLeftSkillHere &&
      SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(leftSkillId) &&
      !(hoveredUnit !== null && this.isValidSkillTargetUnit(hoveredUnit, leftSkillId, this.world))
    ) {
      hoveredUnit =
        this.findNearestMonsterForTargetableOnlySkill(subtileX, subtileY, leftSkillId, this.world, 9, hoveredUnit) ??
        hoveredUnit
    }

    // Stand-still modifier (Shift): cast left skill on location/target instead of moving (when skill is allowed in current area)
    if (this.shiftHeld && canCastLeftSkillHere) {
      if (!this.isSkillWeaponUsable(leftSkillId)) {
        if (!isHold) {
          this.triggerImpossibleSpeech(nowMs, this.world)
        }
        return null
      }
      if (
        this.isPlayerBusyCasting(nowMs, leftSkillId) ||
        this.world.isSkillOnCooldown?.(leftSkillId, nowMs)
      ) {
        return null
      }
      if (!this.hasEnoughManaForSkill(leftSkillId, this.world)) {
        this.triggerNeedManaSpeech(nowMs, leftSkillId, this.world)
        return null
      }
      this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
      this.clearPendingItemPickup()
      this.pendingNpcInteractId = null
      this.pendingObjectInteractId = null
      this.pendingPlayerInteractId = null
      this.pendingWarpInteractId = null
      this.world.cancelPendingMeleeAttack()
      if (this.isValidSkillTargetUnit(hoveredUnit, leftSkillId)) {
        return this.dispatchRateLimited(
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
      return this.dispatchRateLimited(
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
        if (!this.canInterruptActiveSkill113c()) {
          return null
        }
        if (hoveredUnit.selectableCleared || (hoveredUnit.flags !== 0 && (hoveredUnit.flags & 0x02) === 0)) {
          return null
        }
        this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        this.pendingNpcInteractId = null
        this.pendingObjectInteractId = null
        this.pendingPlayerInteractId = null
        this.pendingWarpInteractId = null
        this.world.cancelPendingMeleeAttack()
        const path = this.startLocalPathPrediction(hoveredUnit.x, hoveredUnit.y, isRunning)
        const dist = Math.hypot(hoveredUnit.x - selfX, hoveredUnit.y - selfY)
        const itemLosBlocked = this.isInteractionLosBlocked0x804(selfX, selfY, hoveredUnit.x, hoveredUnit.y)
        if (dist > 4 || itemLosBlocked) {
          this.pendingItemPickupId = hoveredUnit.id
          this.pendingItemPickupToInventory = forceToInventory
          this.sendCommand(
            {
              type: 'MoveToUnit',
              run: isRunning,
              target: unitToRef(hoveredUnit),
            },
            nowMs,
          )
        } else {
          this.clearPendingItemPickup()
        }
        const toCursor =
          !forceToInventory &&
          Boolean(
            this.hudManager.inventory?.visible ||
              this.hudManager.rightPanel === 'inv' ||
              (this.hudModel?.hudManager && (this.hudModel.hudManager.inventory?.visible || this.hudModel.hudManager.rightPanel === 'inv')),
          )
        const hasCursorItem = Boolean(
          this.hudManager?.inventory?.cursorItem || this.world.containers.cursor,
        )
        if ((toCursor || forceToInventory) && hasCursorItem) {
          this.clearPendingItemPickup()
          return null
        }
        return this.dispatchRateLimited(
          {
            type: 'ItemPickup',
            itemId: hoveredUnit.id,
            toCursor,
          },
          nowMs,
          path,
        )
      }

      if (hoveredUnit.unitType === 'tile' || (hoveredUnit as any).kind === 'warp') {
        if (!this.canInterruptActiveSkill113c()) {
          return null
        }
        // 1.13c D2Client 0x6facaed0..0x6facafe7 (`UNIT_TILE = 5` warp branch):
        // 1) 500ms warp click cooldown (`[0x6fbc9828]`): ignore click without side effects when `nowMs < nextWarpClickAllowedMs`.
        if (nowMs < this.nextWarpClickAllowedMs) {
          return null
        }
        this.nextWarpClickAllowedMs = nowMs + WARP_CLICK_COOLDOWN_MS_113C
        this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        this.clearPendingItemPickup()
        this.pendingNpcInteractId = null
        this.pendingObjectInteractId = null
        this.pendingPlayerInteractId = null
        this.world.cancelPendingMeleeAttack()
        const targetRef: UnitRef = {
          unitType: UNIT_TYPE_TO_ID.tile,
          id: hoveredUnit.id,
        }
        // 2) Range test `D2Common #10407(warp, player) <= 4` (`0x6facaee7..0x6facaeef`):
        //    - Outside range (`#10407 > 4`): walk/run via `MoveToUnit` (`0x02`/`0x04`) and queue deferred `0x13` (`0x6facaf0c`).
        //    - Within range (`#10407 <= 4`): stop movement and send `C2S 0x13 Interact` (`0x6facafbd..0x6facafd0`).
        const inRange = this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
        if (!inRange) {
          let path = this.startLocalPathPrediction(hoveredUnit.x, hoveredUnit.y, isRunning)
          const endPt = path[path.length - 1]
          if (
            !endPt ||
            (path.length <= 1 && Math.floor(endPt.x) === Math.floor(selfX) && Math.floor(endPt.y) === Math.floor(selfY)) ||
            !this.isWithinInteractionMeleeRange(endPt.x, endPt.y, hoveredUnit)
          ) {
            const candidates: { x: number; y: number; distWarpSq: number; distSelfSq: number }[] = []
            const wx = Math.floor(hoveredUnit.x)
            const wy = Math.floor(hoveredUnit.y)
            for (let dy = -4; dy <= 4; dy++) {
              for (let dx = -4; dx <= 4; dx++) {
                if (dx === 0 && dy === 0) continue
                const cx = wx + dx
                const cy = wy + dy
                if (!this.isWithinInteractionMeleeRange(cx, cy, hoveredUnit)) continue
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
              const candPath = this.startLocalPathPrediction(cand.x, cand.y, isRunning)
              const candEnd = candPath[candPath.length - 1]
              if (
                candPath.length > 1 &&
                candEnd &&
                this.isWithinInteractionMeleeRange(candEnd.x, candEnd.y, hoveredUnit)
              ) {
                path = candPath
                break
              }
            }
          }
          this.pendingWarpInteractId = hoveredUnit.id
          return this.dispatchRateLimited(
            {
              type: 'MoveToUnit',
              run: isRunning,
              target: targetRef,
            },
            nowMs,
            path,
          )
        }
        this.pendingWarpInteractId = null
        this.rateLimiter.clearPendingMove()
        this.predictor?.stop()
        return this.dispatchRateLimited(
          {
            type: 'Interact',
            target: targetRef,
          },
          nowMs,
        )
      }

      this.clearPendingItemPickup()
      this.pendingNpcInteractId = null
      this.pendingPlayerInteractId = null
      this.pendingWarpInteractId = null

      if (hoveredUnit.unitType === 'object') {
        if (!this.canInterruptActiveSkill113c()) {
          return null
        }
        // 1.13c D2Client 0x6FACAB78..0x6FACAB8E: suppress Town Portal (classId 59 = 0x3B) clicks
        // while local player has STATE_JUSTPORTALED (102 = 0x66).
        const selfUnitObj =
          this.world.selfId !== 0 ? this.world.getUnit('player', this.world.selfId) : undefined
        if (
          hoveredUnit.classId === 59 &&
          (this.world.self.states.has(102) || selfUnitObj?.states.has(102))
        ) {
          return null
        }
        this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
        this.world.cancelPendingMeleeAttack()
        const inMeleeRange = this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
        const losBlocked =
          inMeleeRange && this.isInteractionLosBlocked0x804(selfX, selfY, hoveredUnit.x, hoveredUnit.y)
        if (!inMeleeRange || losBlocked) {
          const path = this.startLocalPathPrediction(hoveredUnit.x, hoveredUnit.y, isRunning)
          this.pendingObjectInteractId = hoveredUnit.id
          return this.dispatchRateLimited(
            {
              type: 'MoveToUnit',
              run: isRunning,
              target: unitToRef(hoveredUnit),
            },
            nowMs,
            path,
          )
        }
        this.pendingObjectInteractId = null
        this.predictor?.stop()
        const npcInt = this.world.npcInteraction
        const wp = this.hudManager.worldPanels as any
        const activeOrificeId =
          (npcInt.unitType === 2 ? npcInt.npcId : null) ??
          wp?.activeNpcId ??
          npcInt.npcId ??
          null
        const isOrificeAlreadyOpenForUnit =
          Boolean(
            npcInt.window === 'orifice' ||
              npcInt.activeWindow === 'orifice' ||
              this.hudManager.leftPanel === 'orifice' ||
              wp?.activePanel === 'orifice',
          ) &&
          (hoveredUnit.classId === 152 ||
            (activeOrificeId !== null && hoveredUnit.id === activeOrificeId))
        if (isOrificeAlreadyOpenForUnit) {
          return null
        }
        if (!this.canOperateObject113c(hoveredUnit, nowMs, this.world)) {
          return null
        }
        return this.dispatchRateLimited(
          {
            type: 'Interact',
            target: unitToRef(hoveredUnit),
          },
          nowMs,
        )
      }

      this.pendingObjectInteractId = null

      if (hoveredUnit.unitType === 'player') {
        if (canCastLeftSkillHere && this.isValidSkillTargetUnit(hoveredUnit, leftSkillId)) {
          if (!this.isSkillWeaponUsable(leftSkillId)) {
            if (!isHold) {
              this.triggerImpossibleSpeech(nowMs, this.world)
            }
            return null
          }
          if (
            this.isPlayerBusyCasting(nowMs, leftSkillId) ||
            this.world.isSkillOnCooldown?.(leftSkillId, nowMs)
          ) {
            return null
          }
          if (!this.hasEnoughManaForSkill(leftSkillId, this.world)) {
            this.triggerNeedManaSpeech(nowMs, leftSkillId, this.world)
            return null
          }
          this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
          return this.dispatchRateLimited(
            {
              type: 'SkillOn',
              hand: 'left',
              target: unitToRef(hoveredUnit),
              shift: this.shiftHeld,
              hold: isHold,
            },
            nowMs,
          )
        }
        const partyMember = this.world.party?.get(hoveredUnit.id)
        const explicitlyFriendly =
          partyMember?.hostile === false ||
          (hoveredUnit as { hostile?: boolean | undefined }).hostile === false
        // A player body is not attackable: router 0x6facb7f0 -> interact handler 0x6facab20 / 0x6fac9ef0,
        // player case 0x6facadba sends C2S 0x13 (type 0, body/player GUID) when in range (#10407 <= 2 + 0x804 LOS),
        // else walks and queues deferred UNIT_PLAYER (0) interact on arrival (Issue #922 / 0x6FAC9EF0).
        if (
          this.isPlayerCorpseSelectable113c(hoveredUnit) ||
          this.isTownArea() ||
          (!explicitlyFriendly && leftSkillId === 0)
        ) {
          if (!this.canInterruptActiveSkill113c()) {
            return null
          }
          this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
          this.world.cancelPendingMeleeAttack()
          const ref = unitToRef(hoveredUnit)
          // 1.13c D2Client 0x6FAC9EF0 / 0x6FACADD3: player interact uses D2Common #10407 <= 2 + 0x804 LOS clearance.
          const inPlayerRange =
            this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit, 'arrival') &&
            !this.isInteractionLosBlocked0x804(selfX, selfY, hoveredUnit.x, hoveredUnit.y)
          if (!inPlayerRange) {
            const path = this.startLocalPathPrediction(hoveredUnit.x, hoveredUnit.y, isRunning)
            this.pendingPlayerInteractId = hoveredUnit.id
            this.lastDeferredRechaseAtMs = nowMs
            return this.dispatchRateLimited(
              {
                type: 'MoveToUnit',
                run: isRunning,
                target: ref,
              },
              nowMs,
              path,
            )
          }
          this.pendingPlayerInteractId = null
          this.rateLimiter.clearPendingMove()
          this.predictor?.stop()
          this.predictor?.facePoint(hoveredUnit.x, hoveredUnit.y, false)
          return this.dispatchRateLimited(
            {
              type: 'Interact',
              target: ref,
            },
            nowMs,
          )
        }
      }

      if (hoveredUnit.unitType === 'monster') {
        if (this.isTownOrInteractiveNpc(hoveredUnit)) {
          if (!this.canInterruptActiveSkill113c()) {
            return null
          }
          const activeNpcId =
            this.world.npcInteraction.unitType !== 2 ? this.world.npcInteraction.npcId : null
          const wp = this.hudManager.worldPanels as
            | { readonly npcMenu?: { readonly npcId?: number | null } | null }
            | undefined
          const isSameNpcActive =
            activeNpcId === hoveredUnit.id || wp?.npcMenu?.npcId === hoveredUnit.id
          if (isHold && isSameNpcActive) {
            return null
          }
          this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
          this.world.cancelPendingMeleeAttack()
          const ref = unitToRef(hoveredUnit)
          const inMeleeRange = this.isWithinInteractionMeleeRange(selfX, selfY, hoveredUnit)
          const dist = Math.hypot(hoveredUnit.x - selfX, hoveredUnit.y - selfY)
          if (!inMeleeRange) {
            const path = this.startLocalPathPrediction(hoveredUnit.x, hoveredUnit.y, isRunning)
            const moveRecord = this.dispatchRateLimited(
              {
                type: 'MoveToUnit',
                run: isRunning,
                target: ref,
              },
              nowMs,
              path,
            )
            if (dist <= 25) {
              this.sendCommand(
                {
                  type: 'MakeEntityMove',
                  target: ref,
                  to: { x: Math.round(selfX), y: Math.round(selfY) },
                },
                nowMs,
              )
            }
            this.pendingNpcInteractId = hoveredUnit.id
            this.lastDeferredRechaseAtMs = nowMs
            return moveRecord
          }
          this.pendingNpcInteractId = null
          this.rateLimiter.clearPendingMove()
          this.predictor?.stop()
          if (!this.canSendMonsterInteract113c(hoveredUnit.id, nowMs, false)) {
            this.predictor?.facePoint(hoveredUnit.x, hoveredUnit.y, false)
            return null
          }
          if (dist <= 25) {
            this.sendCommand(
              {
                type: 'MakeEntityMove',
                target: ref,
                to: { x: Math.round(selfX), y: Math.round(selfY) },
              },
              nowMs,
            )
          }
          const interactRecord = this.dispatchRateLimited(
            {
              type: 'Interact',
              target: ref,
            },
            nowMs,
          )
          if (interactRecord.rateLimit.allowed) {
            this.canSendMonsterInteract113c(hoveredUnit.id, nowMs, true)
          }
          return interactRecord
        }

        if (canCastLeftSkillHere && this.isValidSkillTargetUnit(hoveredUnit, leftSkillId)) {
          // Hostile monster or valid corpse/pet skill target: attack/cast left skill on unit
          this.pendingNpcInteractId = null
          if (!this.isSkillWeaponUsable(leftSkillId)) {
            if (!isHold) {
              this.triggerImpossibleSpeech(nowMs, this.world)
            }
            return null
          }
          if (
            this.isPlayerBusyCasting(nowMs, leftSkillId) ||
            this.world.isSkillOnCooldown?.(leftSkillId, nowMs)
          ) {
            return null
          }
          if (!this.hasEnoughManaForSkill(leftSkillId, this.world)) {
            this.triggerNeedManaSpeech(nowMs, leftSkillId, this.world)
            return null
          }
          this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
          if (hoveredUnit.unitType === 'monster') this.assists.engageMonster(hoveredUnit.id)
          return this.dispatchRateLimited(
            {
              type: 'SkillOn',
              hand: 'left',
              target: unitToRef(hoveredUnit),
              shift: this.shiftHeld,
              hold: isHold,
            },
            nowMs,
          )
        }
      }
    }

    // Ground walk / run (D2Client.dll 0x6FAD9F30: interrupt === 1 skills allow movement clicks to
    // interrupt; interrupt === 0 skills like Zeal/Whirlwind/Jab/Strafe block until NU/TN).
    if (!this.canInterruptActiveSkill113c()) {
      return null
    }
    const walkAdj = this.applyWalkAdjust113c(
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
    this.cancelActiveNpcOrStashForWorldAction(null, selfX, selfY, nowMs)
    this.clearPendingItemPickup()
    this.pendingNpcInteractId = null
    this.pendingObjectInteractId = null
    this.pendingPlayerInteractId = null
    this.pendingWarpInteractId = null
    this.world.cancelPendingMeleeAttack()
    this.flushPendingQuickCastRestore(nowMs)
    const path = this.startLocalPathPrediction(walkAdj.x, walkAdj.y, isRunning)
    return this.dispatchRateLimited(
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
  triggerSecondaryWorldAction(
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
      (this.world.self?.rightSkill ||
        (this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId))
    // 1.13c D2Client 0x6FAC8F90 + 0x6FAC9030: AttackNoMana=1 falls back to basic Attack (0) and clears itemGuid (-1).
    const rawRightItemGuid = this.world.self?.rightSkillItemId ?? 0xffffffff
    const rightFallback = resolveSkillMessageFallback113c(
      rawRightSkillId,
      rawRightItemGuid,
      this.hasEnoughManaForSkill(rawRightSkillId, this.world),
    )
    const rightSkillId = rightFallback.skillId
    if (rightFallback.rewritten) {
      this.world.setPendingSkillFallback0x6FAC9030?.('right', rightSkillId, rightFallback.itemGuid)
    }
    if (rightSkillId > 0 && !this.isSkillSelectable113c(rightSkillId)) {
      return null
    }
    const rightTargetInTown =
      hoveredUnit !== null && this.isUnitInTownArea113c(hoveredUnit, this.world)
    if ((this.isTownArea() || rightTargetInTown) && !isSkillAllowedInTown(rightSkillId)) {
      if (!isHold) {
        this.triggerNotInTownSpeech(nowMs, rightSkillId, this.world)
      }
      return null
    }
    if (!this.isSkillWeaponUsable(rightSkillId)) {
      if (!isHold) {
        this.triggerImpossibleSpeech(nowMs, this.world)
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
      !(hoveredUnit !== null && this.isValidSkillTargetUnit(hoveredUnit, rightSkillId, this.world))
    ) {
      hoveredUnit = this.findNearestValidCorpseForSkill(subtileX, subtileY, rightSkillId, this.world, 9, hoveredUnit)
      if (!hoveredUnit) {
        return null
      }
    }
    if (
      SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId) &&
      !(hoveredUnit !== null && this.isValidSkillTargetUnit(hoveredUnit, rightSkillId, this.world))
    ) {
      hoveredUnit =
        this.findNearestMonsterForTargetableOnlySkill(subtileX, subtileY, rightSkillId, this.world, 9, hoveredUnit) ??
        hoveredUnit
    }
    // 1.13c Iron Golem (#90, SearchEnemyNear=1, TargetItem=1, 0x6FB01741..0x6FB01766):
    // search nearby metallic ground items within radius 9 before failing.
    if (
      rightSkillId === 90 &&
      !(
        hoveredUnit !== null &&
        hoveredUnit.unitType === 'item' &&
        this.isValidSkillTargetUnit(hoveredUnit, rightSkillId, this.world)
      )
    ) {
      hoveredUnit = this.findNearestValidMetalItemForIronGolem(subtileX, subtileY, this.world, 9, hoveredUnit)
      if (!hoveredUnit) {
        return null
      }
    }
    if (this.isPlayerBusyCasting(nowMs, rightSkillId) || this.world.isSkillOnCooldown?.(rightSkillId, nowMs)) {
      return null
    }
    if (!this.hasEnoughManaForSkill(rightSkillId, this.world)) {
      this.triggerNeedManaSpeech(nowMs, rightSkillId, this.world)
      return null
    }
    const predSnap = this.predictor?.getSnapshot()
    const selfX =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : this.world.self.x
    const selfY =
      predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : this.world.self.y
    this.cancelActiveNpcOrStashForWorldAction(hoveredUnit, selfX, selfY, nowMs)
    this.clearPendingItemPickup()
    this.pendingNpcInteractId = null
    this.pendingObjectInteractId = null
    this.pendingPlayerInteractId = null
    this.pendingWarpInteractId = null
    const isRightItemOrObject =
      hoveredUnit !== null &&
      (hoveredUnit.unitType === 'object' || hoveredUnit.unitType === 'item')
    // 1.13c D2Client 0x6FACBBC0 / 0x6FACBC40 right-click melee behavior (Issue #1298):
    // Without Shift held, a right-hand melee/h2h skill (e.g. Attack #0, Power Strike #14, Jab #10, Zeal #106)
    // does NOT swing in place on empty ground; it checks for a nearby valid monster within 2.5
    // sub-tiles to lock/chase, or else walks/runs to the clicked ground location.
    const isRightWalkH2h =
      shouldRightClickWalkH2h113c(rightSkillId, this.shiftHeld) ||
      (!this.shiftHeld &&
        typeof this.world.isSelfMeleeSkill === 'function' &&
        this.world.isSelfMeleeSkill(rightSkillId))
    if (
      isRightWalkH2h &&
      !(
        hoveredUnit !== null &&
        (this.isValidSkillTargetUnit(hoveredUnit, rightSkillId, this.world) ||
          (isRightItemOrObject && canRightSkillTargetObjectOrItem(rightSkillId)))
      )
    ) {
      const nearbyTarget =
        !isHold || !this.selectionLocked || this.pressKind !== 1
          ? this.findNearestValidMeleeTarget(subtileX, subtileY, rightSkillId, this.world, 2.5)
          : null
      if (nearbyTarget) {
        hoveredUnit = nearbyTarget
      } else {
        const isRunning = this.isCurrentlyRunning()
        const walkAdj = this.applyWalkAdjust113c(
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
        this.world.cancelPendingMeleeAttack()
        this.flushPendingQuickCastRestore(nowMs)
        const path = this.startLocalPathPrediction(walkAdj.x, walkAdj.y, isRunning)
        return this.dispatchRateLimited(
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
      (this.isValidSkillTargetUnit(hoveredUnit, rightSkillId) ||
        (isRightItemOrObject && canRightSkillTargetObjectOrItem(rightSkillId)))
    ) {
      return this.dispatchRateLimited(
        {
          type: 'SkillOn',
          hand: 'right',
          target: unitToRef(hoveredUnit),
          shift: this.shiftHeld,
          hold: isHold,
        },
        nowMs,
      )
    }

    const targetAt =
      isRightItemOrObject && hoveredUnit && canRightSkillTargetObjectOrItem(rightSkillId)
        ? { x: Math.round(hoveredUnit.x), y: Math.round(hoveredUnit.y) }
        : { x: subtileX, y: subtileY }
    this.world.cancelPendingMeleeAttack()
    this.flushPendingQuickCastRestore(nowMs)
    return this.dispatchRateLimited(
      {
        type: 'SkillAt',
        hand: 'right',
        at: targetAt,
        hold: isHold,
      },
      nowMs,
    )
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
  quickCastSkillAtCursor(
    skillId: number,
    options?: { readonly itemId?: number | undefined },
    nowMs = performance.now(),
  ): boolean {
    if (!Number.isInteger(skillId) || skillId <= 0) return false
    const itemId = options?.itemId ?? 0xffffffff
    if (!this.isSkillSelectable113c(skillId, itemId)) return false
    if (this.hudManager.goldDialog) return false
    // Pre-gate before the swap so a blocked cast never emits the SelectSkill round-trip.
    const quickTarget =
      typeof this.world.getUnitsByType === 'function'
        ? this.resolvePointerTarget(this.lastPointerX, this.lastPointerY)
        : null
    const quickTargetInTown =
      quickTarget?.hoveredUnit !== null &&
      quickTarget?.hoveredUnit !== undefined &&
      this.isUnitInTownArea113c(quickTarget.hoveredUnit, this.world)
    if ((this.isTownArea() || quickTargetInTown) && !isSkillAllowedInTown(skillId)) {
      this.triggerNotInTownSpeech(nowMs, skillId, this.world)
      return false
    }
    if (!this.isSkillWeaponUsable(skillId)) {
      this.triggerImpossibleSpeech(nowMs, this.world)
      return false
    }
    if (this.isPlayerBusyCasting(nowMs, skillId) || this.world.isSkillOnCooldown?.(skillId, nowMs)) {
      return false
    }
    if (itemId === 0xffffffff && !this.hasEnoughManaForSkill(skillId, this.world, itemId)) {
      this.triggerNeedManaSpeech(nowMs, skillId, this.world)
      return false
    }
    const originalRaw =
      this.pendingQuickCastRestoreSkillId ??
      (this.world.self?.rightSkill ||
        (this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId))
    const originalSkillId = originalRaw > 0 ? originalRaw : null
    if (originalSkillId === skillId) {
      // Already selected: vanilla right-click path, no swap and no restore.
      const target = this.resolvePointerTarget(this.lastPointerX, this.lastPointerY)
      return (
        this.triggerSecondaryWorldAction(
          target.subtileX,
          target.subtileY,
          target.hoveredUnit,
          nowMs,
          false,
        ) !== null
      )
    }
    this.dispatchSkillSelectForQuickCast('right', skillId, itemId, nowMs)
    const target = this.resolvePointerTarget(this.lastPointerX, this.lastPointerY)
    const dispatched = this.triggerSecondaryWorldAction(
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
        typeof this.world.isSelfMeleeSkill === 'function' &&
        this.world.isSelfMeleeSkill(skillId) &&
        Boolean(this.world.pendingMeleeAttack)
      if (hasPendingMeleeChase) {
        // Defer restoring the original right-hand skill until the pending melee chase
        // arrives within melee range and executes the swing (or is cancelled) (Issue #1298).
        this.pendingQuickCastRestoreSkillId = originalSkillId
      } else {
        this.pendingQuickCastRestoreSkillId = null
        // Item-granted originals (charged items) restore as class skills (0xffffffff); the 0x23
        // ack re-asserts the authoritative assignment. v1 limitation.
        this.dispatchSkillSelectForQuickCast('right', originalSkillId, 0xffffffff, nowMs)
      }
    }
    return dispatched !== null
  }

  private flushPendingQuickCastRestore(nowMs: number): void {
    const restoreSkillId = this.pendingQuickCastRestoreSkillId
    if (restoreSkillId === null) return
    this.pendingQuickCastRestoreSkillId = null
    if (restoreSkillId > 0 && this.world.self?.rightSkill !== restoreSkillId) {
      this.dispatchSkillSelectForQuickCast('right', restoreSkillId, 0xffffffff, nowMs)
    }
  }

  private dispatchSkillSelectForQuickCast(
    hand: Hand,
    skillId: number,
    itemId: number,
    nowMs: number,
  ): void {
    const cmd: ClientCommand = { type: 'SelectSkill', hand, skill: skillId, itemId }
    // Optimistic mirror (ClientWorld `SelectSkill` case) so the cast prediction resolves the
    // just-selected skill before the 0x23 ack arrives.
    this.world.noteOutgoingCommand(cmd, nowMs)
    this.sendCommand(cmd, nowMs)
  }

  // ─── Keyboard Input Handlers ─────────────────────────────────

  /**
   * Handle keydown events for D2 hotkeys.
   * Returns true if the key was handled by the command mapper.
   */
  handleKeyDown(
    event: {
      key: string
      code?: string | undefined
      shiftKey?: boolean | undefined
      altKey?: boolean | undefined
      ctrlKey?: boolean | undefined
      metaKey?: boolean | undefined
      repeat?: boolean | undefined
      preventDefault?: (() => void) | undefined
    },
    nowMs = performance.now(),
  ): boolean {
    if (event && typeof event === 'object') {
      const ev = event as { _d2KeyHandled?: boolean; _d2HandledByCommandMapper?: boolean }
      if (ev._d2KeyHandled || ev._d2HandledByCommandMapper) {
        return false
      }
    }
    const handled = this.handleKeyDownInternal(event, nowMs)
    this.syncHoverAfterPanelChange()
    if (handled && event && typeof event === 'object') {
      const ev = event as { _d2KeyHandled?: boolean; _d2HandledByCommandMapper?: boolean }
      ev._d2HandledByCommandMapper = true
      ev._d2KeyHandled = true
    }
    return handled
  }

  private handleKeyDownInternal(
    event: {
      key: string
      code?: string | undefined
      shiftKey?: boolean | undefined
      altKey?: boolean | undefined
      ctrlKey?: boolean | undefined
      metaKey?: boolean | undefined
      repeat?: boolean | undefined
      preventDefault?: (() => void) | undefined
    },
    nowMs = performance.now(),
  ): boolean {
    if (this.hudManager.escapeMenuOpen && this.hudManager.escapeMenuScreen !== 'main') {
      handleEscapeSubmenuKeyDown(this.hudManager.worldPanels, event)
      this.hudManager.onPlayUiSound?.(2)
      this.hudManager.syncPublishedState?.()
      return true
    }

    if (this.assists.handleKey(event)) return true

    // D2Client.dll 0x6FAE8C12..0x6FAE8C26: exempt Alt+F4 (`vk == 0x73 && GetKeyState(0x12) < 0`)
    if ((event.key === 'F4' || event.code === 'F4') && event.altKey) {
      return false
    }

    const kb = this.hudManager.getActiveKeyBindings?.()

    // Track physical Shift/Control modifier state for HUD mouse chords (e.g. Ctrl+click vendor sell
    // at 0x6fb46cb7) WITHOUT early-returning so commands bound to Control (like Run cmd 34) still dispatch.
    const isPhysicalShiftKey =
      event.key === 'Shift' || event.code === 'ShiftLeft' || event.code === 'ShiftRight'
    const isPhysicalCtrlKey =
      event.key === 'Control' || event.code === 'ControlLeft' || event.code === 'ControlRight'
    if (isPhysicalCtrlKey) {
      this.ctrlHeld = true
    }

    // The 1.13c dispatcher (0x6fae8bb0) does not look at Ctrl/Shift; only browser/OS (Meta) chords are
    // left to the host page.
    if (event.metaKey) {
      return false
    }

    // Defer digit/Enter/Escape keys to HudManager when the gold drop/transfer dialog is open
    if (this.hudManager.goldDialog) {
      return false
    }

    // D2Client.dll 0x6fae8bb5 (keydown command dispatcher): `test [msg.lParam], 0x40000000; jne skip`
    // -- an auto-repeated WM_KEYDOWN (previous-key-state bit set) never re-runs a command's fnDown.
    // Do NOT call preventDefault() unconditionally on unbound browser keys/shortcuts.
    if (event.repeat && !(this.hudManager.escapeMenuOpen || this.hudModel?.getSnapshot().panels.escapeMenu)) {
      return false
    }

    // Escape: when dead (strictly mode == 0x11 per 0x6FB71B08..0x6FB71B66) -> Resurrect (0x41),
    // plus C2S 0x69 Save & Exit if Hardcore; otherwise close open HUD panels first, then escape menu.
    if (event.key === 'Escape') {
      // 0x6FB71AEB..0x6FB71AF7: 100 ms reopen debounce (`0x6FBAAD50`) runs before `mode == 0x11` resurrect.
      // 0x6FB71B08..0x6FB71B11: unit type 0 AND mode == 0x11; any other mode (including the dying
      // mode 0) takes the regular UI-open path at 0x6FB71B6B.
      if (this.world.self?.mode === 17) {
        if (this.hudManager.isChatOrMenuOpenBlocked113c?.(nowMs)) {
          event.preventDefault?.()
          return true
        }
        const cmd: ClientCommand = { type: 'Resurrect' }
        this.sendCommand(cmd)
        this.world.noteOutgoingCommand(cmd)
        if (this.world.hardcore) {
          const leaveCmd: ClientCommand = { type: 'LeaveGame' }
          this.sendCommand(leaveCmd)
          this.world.noteOutgoingCommand(leaveCmd)
        }
        event.preventDefault?.()
        return true
      }
      const worldPanelOpen =
        (this.hudManager.worldPanels as any)?.activePanel &&
        (this.hudManager.worldPanels as any).activePanel !== 'none'
      const isNpcMenuOrSpeechOpen = Boolean(
        this.hudManager.worldPanels.npcMenu ||
        this.hudManager.worldPanels.npcSpeech ||
        ((this.world as any)?.npcInteraction?.npcId !== null && (this.world as any)?.npcInteraction?.npcId !== undefined)
      )
      // D2Client.dll 0x6FB4FD70..0x6FB4FD82: swallow Escape while item-accept is in state 3 (waiting confirm).
      if (
        this.world.itemAcceptState === 3 ||
        Boolean((this.hudManager.worldPanels as any)?.itemAcceptWaiting)
      ) {
        event.preventDefault?.()
        return true
      }
      // D2Client.dll 0x6FAEC880 -> 0x6FB6E350(0, 1): close every open UI whose table entry at
      // 0x6FB809D8[0..0x25] is 1 — including UI[0x03] skill speedbar, UI[0x1F] belt popup,
      // UI[0x21] help overlay, and modal/confirm/cursor-identify states — and open GameMenu ONLY if zero UIs were closed.
      const hasModalOrIdentifyOpen =
        (this.hudManager.worldPanels as any)?.npcConfirmDialog != null ||
        (this.hudManager.worldPanels as any)?.npcTransactionErrorModal != null ||
        Boolean((this.hudManager.worldPanels as any)?.replaceMercConfirmOpen) ||
        Boolean(this.hudManager.inventory?.isIdentifyMode?.()) ||
        (this.hudManager as any)?.pendingIdentifyScrollId != null ||
        (this.hudManager as any)?.cursorTargetMode === 6 ||
        Boolean(this.hudManager.hirelingTutorialPopupVisible113c)
      if (
        this.hudManager.leftPanel !== 'none' ||
        this.hudManager.rightPanel !== 'none' ||
        this.hudManager.hotkeys.openPopup !== null ||
        this.hudManager.belt.lockedOpen ||
        this.hudManager.helpOverlayOpen ||
        worldPanelOpen ||
        isNpcMenuOrSpeechOpen ||
        hasModalOrIdentifyOpen
      ) {
        if (this.hudManager.hirelingTutorialPopupVisible113c) {
          this.hudManager.dismissHirelingTutorialPopup113c?.()
        }
        const npcId =
          (this.hudManager.worldPanels as any)?.npcMenu?.npcUnitId ??
          (this.hudManager.worldPanels as any)?.npcMenu?.npcId ??
          (this.hudManager.worldPanels as any)?.npcSpeech?.npcUnitId ??
          (this.hudManager.worldPanels as any)?.npcSpeech?.npcId ??
          (this.hudManager.worldPanels as any)?.activeNpcId ??
          (this.world as any)?.npcInteraction?.npcId ??
          null

        if (this.hudModel) {
          this.hudModel.closeActiveNpcPanel()
        } else {
          this.hudManager.closeAllPanels()
          if (npcId !== null && npcId > 0) {
            const cancelCmd: ClientCommand = {
              type: 'NpcCancel',
              target: { unitType: 1, id: npcId },
              npcId,
            }
            this.sendCommand(cancelCmd)
            this.world.noteOutgoingCommand(cancelCmd)
          }
        }
        event.preventDefault?.()
        return true
      }

      // 0x6faec892 -> 0x6fb156b0: closing an already-open game menu never consults 0x6FBAAD50;
      // 0x6fb71aeb / 0x6fb1599c: opening the game menu via Escape is blocked within 100 ms of a panel close.
      const escapeMenuCurrentlyOpen = Boolean(
        this.hudManager.escapeMenuOpen || this.hudModel?.getSnapshot().panels.escapeMenu,
      )
      if (!escapeMenuCurrentlyOpen && this.hudManager.isChatOrMenuOpenBlocked113c?.(nowMs)) {
        event.preventDefault?.()
        return true
      }
      if (this.onEscapeMenu) {
        this.onEscapeMenu()
        event.preventDefault?.()
        return true
      }
      if (this.hudModel) {
        this.hudModel.togglePanel('escapeMenu')
        event.preventDefault?.()
        return true
      }
      this.hudManager.toggleEscapeMenu({ nowMs })
      event.preventDefault?.()
      return true
    }

    // While Escape menu is open, route Up/Down/Enter to the Escape menu and block gameplay hotkeys
    if (this.hudManager.escapeMenuOpen || this.hudModel?.getSnapshot().panels.escapeMenu) {
      if (event.key === 'ArrowUp') {
        event.preventDefault?.()
        this.hudManager.moveEscapeMenuSelection(-1)
        return true
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault?.()
        this.hudManager.moveEscapeMenuSelection(1)
        return true
      }
      if (event.key === 'Enter') {
        event.preventDefault?.()
        this.hudManager.activateEscapeMenuIndex()
        return true
      }
      return true
    }

    // Enter: confirm active NPC menu/speech (`0x6faed300` action 0x4C) before toggling chat input
    if (event.key === 'Enter' || matchesKeyBinding(kb, 'say', event)) {
      // The NPC dialog consumes Enter itself (its own message handler, 0x6faed300 action 0x4C).
      if (
        (this.hudManager.worldPanels?.npcMenu || this.hudManager.worldPanels?.npcSpeech) &&
        typeof this.hudManager.worldPanels.handleNpcSpeechKeyDown === 'function' &&
        this.hudManager.worldPanels.handleNpcSpeechKeyDown('Enter')
      ) {
        event.preventDefault?.()
        this.hudManager.syncPublishedState()
        return true
      }
      if (matchesKeyBinding(kb, 'say', event)) {
        // D2Client.dll 0x6FAEBC10 (0x6FAEBC53..0x6FAEBC8B): check UI[0x05] (`chatInputOpen`) FIRST;
        // closing already-open chat never consults the 100ms reopen guard (`[0x6FBAAD50]`), whereas
        // opening chat delegates to `requestOpenChatInput113c(nowMs)` which enforces both `[0x6FBAAD50]`
        // and UI policy column 0x05 (`0x6FB8D538`).
        if (
          !this.hudManager.chatInputOpen &&
          typeof this.hudManager.requestOpenChatInput113c === 'function' &&
          !this.hudManager.requestOpenChatInput113c(nowMs)
        ) {
          event.preventDefault?.()
          return true
        }
        if (this.onToggleChatInput) {
          this.shiftKeyHeld = false
          this.customStandStillHeld = false
          this.onToggleChatInput()
          event.preventDefault?.()
          return true
        }
        return false
      }
      // Enter rebound away from Chat: continue with the binding table below.
    }

    // D2Client.dll 0x6fae8c28: while the input mode 0x6FBCC434 == 2 (set when the NPC shop 0x0C,
    // stash 0x19 or cube 0x1A opens -- 0x6fb71e06 / 0x6fb71fb8 / 0x6fb72037 -- and by the NPC interaction
    // 0x6fafad26 / 0x6fafb07d) only commands whose `dwAllowInModal` (0x6FBA4F18) is 1 are dispatched:
    // chat, show belt, the eight say commands (handled above), clear messages, screenshot, swap weapons
    // and toggle minimap.
    if (this.isModalInputMode113c() && !this.isCommandAllowedInModal113c(kb, event)) {
      event.preventDefault?.()
      return true
    }

    // Say commands 27..33 / 55 (0x6fae9d60..0x6fae9ca0, 0x6fae9c80, allowModal=1): dispatched AFTER
    // Escape-menu & modal check so they never fire inside Escape Menu.
    for (const [actionId, phraseId] of Object.entries(SAY_MESSAGE_PHRASE_113C) as [ControlActionId, number][]) {
      if (matchesKeyBinding(kb, actionId, event)) {
        event.preventDefault?.()
        const cmd: ClientCommand = { type: 'Say', phraseId }
        this.world.noteOutgoingCommand?.(cmd, nowMs)
        this.sendCommand(cmd, nowMs)
        return true
      }
    }

    // Stand Still (cmd 36, allowModal=0): gated behind Escape menu and modal input mode (`0x6FAE8C28`).
    const shiftBoundToStandStill = this.isShiftBoundToStandStill()
    if ((isPhysicalShiftKey || event.shiftKey) && shiftBoundToStandStill) {
      this.shiftKeyHeld = true
    }
    if (!isPhysicalShiftKey && matchesKeyBinding(kb, 'standStill', event)) {
      this.customStandStillHeld = true
    }
    if ((isPhysicalShiftKey && shiftBoundToStandStill) || matchesKeyBinding(kb, 'standStill', event)) {
      if (isPhysicalShiftKey) return false
      return true
    }

    // ShowItems (cmd 37, UI[0x0D], allowModal=0, `0x6FAEB230`):
    // Enforces UI policy column 0x0D, active NPC speech, dead player, and modal gates, and respects rebound keys.
    if (matchesKeyBinding(kb, 'showItems', event)) {
      event.preventDefault?.()
      if (
        !this.isSelfDeadForCommands113c() &&
        !this.hudManager.worldPanels?.npcSpeech
      ) {
        const openUiIds =
          typeof this.hudManager.getOpenUiIds113c === 'function'
            ? this.hudManager.getOpenUiIds113c()
            : []
        const decision = decideUiOpen113c(
          openUiIds,
          UI_113C.showItems,
          this.hudManager.getUiOpenContext113c?.(nowMs),
        )
        if (decision.allowed) {
          this.altHeld = true
          this.hudManager.showGroundLabels = true
          this.hudManager.syncPublishedState()
        }
      }
      return true
    }

    // Hold Run (cmd 34, allowModal=0, `0x6FAEAE40`):
    // Sets runKeyHeld = true; switches walk -> run + sends C2S 0x53 ONLY when player is alive,
    // walking (mode 2), AND STAT_STAMINA (0x0A) > 0 (`0x6FAEAE73..0x6FAEAE7F`).
    if (matchesKeyBinding(kb, 'run', event)) {
      event.preventDefault?.()
      if (!this.runKeyHeld) {
        this.runKeyHeld = true
        const selfUnit = this.world.getUnit?.('player', this.world.selfId || 1)
        const curStamina = this.world.self?.stamina ?? 0
        if (selfUnit && !this.world.isSelfDead && selfUnit.moveMode === 'walk' && curStamina > 0) {
          const cmd: ClientCommand = { type: 'RunToggle', run: true }
          this.world.noteOutgoingCommand?.(cmd, nowMs)
          this.sendCommand(cmd, nowMs)
        }
      }
      return true
    }

    if (isPhysicalCtrlKey) {
      return true
    }

    // ClearScreen (`D2Client.dll 0x6FAF3870`, command 38 = Space):
    // Phase 1: CloseCancelableUI(bCloseAutomap=0, bSetUiArg=1); if any panel closed, return immediately
    // WITHOUT touching automap pan or visibility (`0x6faf3888: jne 0x6faf3910`).
    // Phase 2 (only when no other panel was open): re-center automap if AutoMapCenter (`0x6fba16b4`) != 0,
    // then CloseCancelableUI(bCloseAutomap=1, bSetUiArg=0) closing Automap (`UI 0x0A`).
    if (matchesKeyBinding(kb, 'clearScreen', event)) {
      event.preventDefault?.()
      // D2Client.dll 0x6FB4FD70..0x6FB4FD82: swallow ClearScreen while item-accept is in state 3.
      if ((this.hudManager.worldPanels as { itemAcceptWaiting?: boolean } | undefined)?.itemAcceptWaiting) {
        return true
      }
      const closed = this.hudModel
        ? this.hudModel.closeAllPanels({ closeAutomap: false, setUiArg: true })
        : Boolean(this.hudManager.closeAllPanels?.({ closeAutomap: false, setUiArg: true }))
      if (closed) {
        return true
      }
      const hudCbs = (
        this.hudManager as unknown as {
          callbacks?: { onClearScreenAutomapCenter?: () => void }
        } | null
      )?.callbacks
      if (typeof hudCbs?.onClearScreenAutomapCenter === 'function') {
        hudCbs.onClearScreenAutomapCenter()
      } else {
        const autoCenterEnabled =
          this.hudManager.worldPanels?.getEscapeMenuSettings?.().automapCenter ??
          this.hudManager.worldPanels?.escapeMenuFallbackSettings?.automapCenter ??
          true
        if (autoCenterEnabled) {
          if (this.onAutomapCenter) {
            this.onAutomapCenter()
          } else if (
            this.automapView &&
            typeof (this.automapView as any).resetManualPan === 'function'
          ) {
            ;(this.automapView as any).resetManualPan()
          }
        }
      }
      if (this.hudModel) {
        this.hudModel.closeAutomap()
      } else {
        ;(this.automapView as any)?.requestClose?.()
        this.hudManager.closeAllPanels?.({ closeAutomap: true, setUiArg: false })
      }
      return true
    }

    // Tab: toggle automap overlay
    if (matchesKeyBinding(kb, 'automap', event)) {
      event.preventDefault?.()
      if (this.hudModel) {
        this.hudModel.toggleAutomap()
      } else if (this.automapView) {
        this.automapView.requestVisibilityToggle()
      }
      return true
    }

    // Belt slots 1..4 -> BeltUse (0x26) (match key '1'..'4', '!'..'$', code 'Digit1'..'Digit4', and custom bindings)
    const beltSlotMatch =
      matchesKeyBinding(kb, 'useBeltSlot1', event) || event.key === '!'
        ? 0
        : matchesKeyBinding(kb, 'useBeltSlot2', event) || event.key === '@'
          ? 1
          : matchesKeyBinding(kb, 'useBeltSlot3', event) || event.key === '#'
            ? 2
            : matchesKeyBinding(kb, 'useBeltSlot4', event) || event.key === '$'
              ? 3
              : -1
    if (beltSlotMatch >= 0) {
      // 0x6faec9a0..0x6faec8e0: belt commands do nothing while the player is dead ([player+0x10] == 0x11).
      if (this.isSelfDeadForCommands113c()) {
        event.preventDefault?.()
        return true
      }
      const slotIndex = beltSlotMatch
      const shiftToMerc =
        Boolean(event.shiftKey) ||
        event.key === '!' ||
        event.key === '@' ||
        event.key === '#' ||
        event.key === '$'
      event.preventDefault?.()
      // BeltUse needs the real server item id of the potion, which only HudModel (ClientWorld) knows.
      if (!this.hudModel) return false
      // Route through HudManager.drinkBeltSlot when it is bound to this HudModel: it sends the
      // same `0x26 BeltUse` via `commandSink.onUseBeltSlot` and also plays the potion's
      // Misc.txt `usesound` (D2Client.dll 0x6fb31d70), which a bare `useBeltSlot` skips.
      if (this.hudManager.commandSink === this.hudModel) {
        this.hudManager.drinkBeltSlot(slotIndex, shiftToMerc)
      } else {
        this.hudModel.useBeltSlot(slotIndex, shiftToMerc)
      }
      return true
    }

    // ─── Skill hotkeys ────────────────────────────────────────────────────────
    // `SKILL_HOTKEY_KEY_RE_113C` is the single source of truth for which keys may be
    // *bound* from the skill popup (vanilla 1.13c = F1..F8 / SKILL9..SKILL16). Execution
    // follows the binding maps instead of the regex, so any key that ever gets bound is
    // executed — and Quick Cast (Issue #952) reinterprets it as cast-at-cursor.
    const customSkillKey = matchesKeyBinding(kb, 'selectSkill1', event)
      ? 'F1'
      : matchesKeyBinding(kb, 'selectSkill2', event)
        ? 'F2'
        : matchesKeyBinding(kb, 'selectSkill3', event)
          ? 'F3'
          : matchesKeyBinding(kb, 'selectSkill4', event)
            ? 'F4'
            : matchesKeyBinding(kb, 'selectSkill5', event)
              ? 'F5'
              : matchesKeyBinding(kb, 'selectSkill6', event)
                ? 'F6'
                : matchesKeyBinding(kb, 'selectSkill7', event)
                  ? 'F7'
                  : matchesKeyBinding(kb, 'selectSkill8', event)
                    ? 'F8'
                    : this.matchSkill9To16Binding(kb, event)
    // Slot names F1..F8 / SKILL9..16 are reached only through their bindings (0x6FBCA2E0); a non-slot key
    // that carries its own skill binding (binding-map extension) still executes.
    const rawKey = event.key.toUpperCase()
    const effectiveSkillKey = customSkillKey ?? (SKILL_HOTKEY_KEY_RE_113C.test(rawKey) ? '' : rawKey)
    const slotIdx = SkillHotkeysHud.slotIndexFromKey(effectiveSkillKey)
    const worldSkillHotkeyBinding = slotIdx !== null ? this.world.skillHotkeys?.get(slotIdx) : undefined
    const skillHotkeyBinding = this.skillHotkeys.get(effectiveSkillKey)
    const hudSkillHotkeyBinding = this.hudManager.hotkeys.bindings.get(effectiveSkillKey)
    if (
      SKILL_HOTKEY_KEY_RE_113C.test(effectiveSkillKey) ||
      skillHotkeyBinding !== undefined ||
      hudSkillHotkeyBinding !== undefined ||
      worldSkillHotkeyBinding !== undefined
    ) {
      event.preventDefault?.()
      // 0x6faeadb0..0x6faea9f0 (skills 1..16): no bind/select while dead (mode 0x11).
      // Slots 9..15 (`SelectSkill10..16`, 0x6FAEAB70..0x6FAEA9F0) additionally check bExpansion
      // (`[0x6FBC9854] != 0`); slots 0..8 (`SelectSkill1..9`, 0x6FAEADB0..0x6FAEABB0) do not.
      if (this.isSelfDeadForCommands113c()) {
        return true
      }
      if (slotIdx !== null && slotIdx >= 9 && this.world.expansion === false) {
        return true
      }
      // D2Client.dll 0x6FAEADB0..0x6FAEA9F0: when speedbar UI[0x03] (`[0x6FBAAD8C]`) is open,
      // invoke ONLY `0x6FAED180(slot)` (bind if hovering an icon, else no-op) and return without
      // falling through to activate the previously bound skill (`0x6FAED5B0`).
      if (this.hudManager.hotkeys.openPopup !== null) {
        // Enhancement row: equipment-granted auras / passives are display-only and can never take an F-key.
        if (this.hudManager.hotkeys.hoveredGrantedSkill != null) {
          return true
        }
        if (
          SKILL_HOTKEY_KEY_RE_113C.test(effectiveSkillKey) &&
          this.hudManager.hotkeys.hoveredPopupSkill !== null
        ) {
          const hovered = this.hudManager.hotkeys.hoveredPopupSkill
          const hoveredItemId = hovered.itemId ?? 0xffffffff
          this.hudManager.hotkeys.bindHotkey(
            effectiveSkillKey,
            hovered.side,
            hovered.skillId,
            hoveredItemId,
          )
          this.bindSkillHotkey(effectiveSkillKey, {
            skillId: hovered.skillId,
            hand: hovered.side,
            itemId: hoveredItemId,
          })
          if (slotIdx !== null) {
            if (this.hudManager.hotkeys.onAssignHotkey) {
              this.hudManager.hotkeys.onAssignHotkey(
                slotIdx,
                hovered.side,
                hovered.skillId,
                hoveredItemId,
              )
            } else if (this.hudModel) {
              this.hudModel.assignSkillHotkey(slotIdx, hovered.side, hovered.skillId, hoveredItemId)
            }
          }
        }
        return true
      }
      const hand =
        skillHotkeyBinding?.hand ??
        hudSkillHotkeyBinding?.side ??
        worldSkillHotkeyBinding?.hand ??
        'right'
      const skillId =
        skillHotkeyBinding?.skillId ??
        hudSkillHotkeyBinding?.skillId ??
        worldSkillHotkeyBinding?.skill
      const itemId =
        skillHotkeyBinding?.itemId ??
        hudSkillHotkeyBinding?.itemId ??
        worldSkillHotkeyBinding?.itemId ??
        0xffffffff
      if (skillId !== undefined) {
        // D2Client.dll 0x6FAED5B0: return immediately WITHOUT deleting binding when temporarily unavailable.
        if (!this.isSkillSelectable113c(skillId, itemId)) {
          return true
        }
        if (slotIdx !== null) {
          this.lastSelectedHotkeySlot113c = slotIdx
          if (this.hudManager.hotkeys) {
            this.hudManager.hotkeys.lastSelectedSlot = slotIdx
          }
        }
        if (this.quickCastMode) {
          // The 1.13c cast packets carry no skill id, so the cast executes the PD2 sequence
          // SelectSkill -> SkillAt/SkillOn -> SelectSkill restore regardless of which hand
          // the binding was made on.
          this.quickCastSkillAtCursor(skillId, { itemId }, nowMs)
        } else {
          if (hand === 'right') {
            this.pendingQuickCastRestoreSkillId = null
          }
          if (this.hudModel) {
            this.hudModel.selectSkill(hand, skillId, itemId)
          } else {
            this.dispatchRateLimited(
              {
                type: 'SelectSkill',
                hand,
                skill: skillId,
                itemId,
              },
              nowMs,
            )
          }
        }
      }
      return true
    }

    // Custom keybinding checks before default switch
    if (matchesKeyBinding(kb, 'characterScreen', event)) {
      this.hudManager.toggleLeftPanel('char')
      return true
    }
    if (matchesKeyBinding(kb, 'inventoryScreen', event)) {
      this.hudManager.toggleRightPanel('inv')
      return true
    }
    if (matchesKeyBinding(kb, 'skillTree', event)) {
      this.hudManager.toggleRightPanel('skill')
      return true
    }
    if (matchesKeyBinding(kb, 'skillSpeedBar', event)) {
      this.hudManager.toggleSkillSpeedBar113c()
      return true
    }
    if (matchesKeyBinding(kb, 'questLog', event)) {
      // 0x6faec8c0: the quest log command is ignored while the player is dead.
      if (this.isSelfDeadForCommands113c()) return true
      this.hudManager.toggleLeftPanel('quest')
      return true
    }
    if (matchesKeyBinding(kb, 'partyScreen', event)) {
      if (this.hudModel) {
        this.hudModel.togglePanel('party')
      } else {
        this.hudManager.toggleLeftPanel('party' as any)
      }
      return true
    }
    if (matchesKeyBinding(kb, 'messageLog', event)) {
      if (this.hudModel) {
        this.hudModel.togglePanel('msg')
      } else {
        this.hudManager.toggleLeftPanel('msg' as any)
      }
      return true
    }
    if (matchesKeyBinding(kb, 'hirelingScreen', event)) {
      // D2Client.dll 0x6FAEAEE0: requires bExpansion ([0x6FBC9854] != 0) and an alive petType-7 merc.
      if (this.world.expansion !== false && this.world.merc && !this.world.merc.isDead) {
        if (this.hudModel) {
          const prevLeft = this.hudManager.leftPanel as string
          const res = this.hudModel.togglePanel('merc')
          if (!res && prevLeft !== 'merc' && (this.hudManager.leftPanel as string) !== 'merc') {
            this.hudManager.toggleLeftPanel('merc' as any)
          }
        } else {
          this.hudManager.toggleLeftPanel('merc' as any)
        }
      }
      return true
    }
    if (matchesKeyBinding(kb, 'helpScreen', event)) {
      if (typeof (this.hudManager as any).toggleHelpOverlay === 'function') {
        ;(this.hudManager as any).toggleHelpOverlay()
      } else {
        ;(this.hudManager as any).helpOverlayOpen = !Boolean((this.hudManager as any).helpOverlayOpen)
        this.hudManager.syncPublishedState?.()
      }
      return true
    }
    if (matchesKeyBinding(kb, 'showBelt', event)) {
      this.hudManager.toggleBeltPopup113c()
      this.hudManager.syncPublishedState?.()
      return true
    }
    if (matchesKeyBinding(kb, 'swapWeapons', event)) {
      // D2Client.dll 0x6FAEA9C0 -> 0x6FB40F60:
      // Blocked when UI[0x0C] NPC shop, UI[0x17] trade, or UI[0x19] stash is open, or Classic
      // (`!Fog.#10227` clientExpansion at 0x6FB40F61 or `![0x6FBC9854]` expansion).
      const leftP = this.hudManager.leftPanel
      if (leftP === 'vendor' || leftP === 'trade' || leftP === 'stash') {
        return true
      }
      if (this.world.expansion === false || this.world.clientExpansion === false) {
        return true
      }
      if (this.hudModel) {
        this.hudModel.swapWeapons()
      } else {
        if (this.hudManager.worldPanels) {
          ;(this.hudManager.worldPanels as any).hoveredItem = null
        }
        // 0x6FB40F7D..0x6FB40F91: sound 1 (`mov ebx,1; call 0x6FB38A70`), then C2S 0x60.
        this.hudManager.onPlayUiSound?.(1)
        this.dispatchRateLimited({ type: 'SwapWeapons' }, nowMs)
      }
      return true
    }
    if (matchesKeyBinding(kb, 'toggleRunWalk', event)) {
      if (this.hudModel) {
        this.hudModel.toggleRunWalk()
      } else {
        this.hudManager.isRunning = !this.hudManager.isRunning
        this.hudManager.syncPublishedState()
      }
      return true
    }
    if (matchesKeyBinding(kb, 'toggleMiniMap', event)) {
      const hudCbs = (this.hudManager as any)?.callbacks
      if (this.onToggleAutomapMode) {
        this.onToggleAutomapMode()
      } else if (typeof hudCbs?.onToggleAutomapMode === 'function') {
        hudCbs.onToggleAutomapMode()
      } else if (this.automapView && typeof (this.automapView as any).toggleMiniMap === 'function') {
        ;(this.automapView as any).toggleMiniMap()
      }
      this.hudManager.syncPublishedState?.()
      return true
    }

    // Automap hotkeys -- 1.13c default.key: F9 Center (cmd 8, 0x6faea690), F10 Fade (cmd 9, 0x6fae9e20),
    // F11 Party (cmd 10, 0x6fae9df0), F12 Names (cmd 11, 0x6fae9dc0). Dispatched only through the binding table.
    if (matchesKeyBinding(kb, 'centerAutomap', event)) {
      event.preventDefault?.()
      const hudCbs = (this.hudManager as any)?.callbacks
      if (this.onAutomapCenter) {
        this.onAutomapCenter()
      } else if (typeof hudCbs?.onResetAutomapPan === 'function') {
        hudCbs.onResetAutomapPan()
      } else if (this.automapView && typeof (this.automapView as any).resetManualPan === 'function') {
        ;(this.automapView as any).resetManualPan()
      }
      return true
    }
    if (matchesKeyBinding(kb, 'fadeAutomap', event)) {
      event.preventDefault?.()
      const hudCbs = (this.hudManager as any)?.callbacks
      if (this.onAutomapFade) {
        this.onAutomapFade()
      } else if (typeof hudCbs?.onCycleAutomapFade === 'function') {
        hudCbs.onCycleAutomapFade()
      } else if (this.automapView && typeof (this.automapView as any).cycleFadeMode === 'function') {
        ;(this.automapView as any).cycleFadeMode()
      }
      return true
    }
    if (matchesKeyBinding(kb, 'partyOnAutomap', event)) {
      event.preventDefault?.()
      const hudCbs = (this.hudManager as any)?.callbacks
      if (this.onAutomapParty) {
        this.onAutomapParty()
      } else if (typeof hudCbs?.onToggleAutomapParty === 'function') {
        hudCbs.onToggleAutomapParty()
      } else if (this.automapView && typeof (this.automapView as any).toggleShowParty === 'function') {
        ;(this.automapView as any).toggleShowParty()
      }
      return true
    }
    if (matchesKeyBinding(kb, 'namesOnAutomap', event)) {
      event.preventDefault?.()
      const hudCbs = (this.hudManager as any)?.callbacks
      if (this.onAutomapNames) {
        this.onAutomapNames()
      } else if (typeof hudCbs?.onToggleAutomapNames === 'function') {
        hudCbs.onToggleAutomapNames()
      } else if (this.automapView && typeof (this.automapView as any).toggleShowPartyNames === 'function') {
        ;(this.automapView as any).toggleShowPartyNames()
      }
      return true
    }

    // Select Previous Skill (command 39, 0x6faea8e0) / Select Next Skill (command 40, 0x6faea8c0) -> 0x6faed6d0.
    if (matchesKeyBinding(kb, 'selectPreviousSkill', event)) {
      event.preventDefault?.()
      this.cycleBoundSkills113c(-1, nowMs)
      return true
    }
    if (matchesKeyBinding(kb, 'selectNextSkill', event)) {
      event.preventDefault?.()
      this.cycleBoundSkills113c(1, nowMs)
      return true
    }

    // Clear Messages (command 41, 0x6fae9c30) and Show Portraits (command 43, 0x6fb0c3d0) via the binding table.
    if (matchesKeyBinding(kb, 'clearMessages', event)) {
      this.world.clearActiveChatOverlay?.()
      ;(this.hudManager as any).chatOverlayMessages = []
      this.hudManager.syncPublishedState?.()
      return true
    }
    if (matchesKeyBinding(kb, 'showPortraits', event)) {
      if (typeof (this.hudManager as any).togglePartyPortraits === 'function') {
        const isMp =
          this.world.gameType !== undefined ? this.world.gameType !== 0 : undefined
        ;(this.hudManager as any).togglePartyPortraits(isMp)
      } else {
        ;(this.hudManager as any).showPartyPortraits = !((this.hudManager as any).showPartyPortraits ?? true)
        this.hudManager.syncPublishedState?.()
      }
      return true
    }

    // D2Client.dll dispatches commands only through the binding table 0x6FBCA2E0 (0x6fae8bd0..0x6fae8c05):
    // a key that matched no binding above does nothing.
    return false
  }

  /** Player unit dead check used by the command handlers ([player+0x10] == 0x11, PLRMODE_DEAD). */
  private isSelfDeadForCommands113c(): boolean {
    return Boolean(this.world.isSelfDead || this.world.isDead)
  }

  /** Skill 9..16 commands (46..53, 0x6faeabb0..0x6faea9f0) map to the speed-bar slots `SKILL9..SKILL16`. */
  private matchSkill9To16Binding(
    kb: ReturnType<HudManager['getActiveKeyBindings']> | undefined,
    event: { key: string; code?: string | undefined },
  ): string | null {
    for (let n = 9; n <= 16; n++) {
      if (matchesKeyBinding(kb, `selectSkill${n}` as ControlActionId, event)) return `SKILL${n}`
    }
    return null
  }

  /** Input mode 2 of D2Client.dll (`0x6FBCC434`): NPC shop / stash / cube open or an NPC dialog active. */
  private isModalInputMode113c(): boolean {
    const left = this.hudManager.leftPanel as string
    if (left === 'vendor' || left === 'stash' || left === 'cube') return true
    const wp = this.hudManager.worldPanels as any
    return Boolean(wp?.npcMenu || wp?.npcSpeech)
  }

  /** Commands with `dwAllowInModal = 1` in the D2Client.dll command table `0x6FBA4F10`. */
  private isCommandAllowedInModal113c(
    kb: ReturnType<HudManager['getActiveKeyBindings']> | undefined,
    event: { key: string; code?: string | undefined },
  ): boolean {
    if (
      matchesKeyBinding(kb, 'showBelt', event) || // cmd 22
      matchesKeyBinding(kb, 'swapWeapons', event) || // cmd 44
      matchesKeyBinding(kb, 'toggleMiniMap', event) || // cmd 45
      matchesKeyBinding(kb, 'clearMessages', event) || // cmd 41
      event.code === 'PrintScreen' // cmd 42 Screenshot
    ) {
      return true
    }
    for (const actionId of Object.keys(SAY_MESSAGE_PHRASE_113C) as ControlActionId[]) {
      if (matchesKeyBinding(kb, actionId, event)) return true
    }
    return false
  }

  /**
   * Handle keyup events (releases Shift stand-still, Control momentary run, and Alt item-labels).
   */
  handleKeyUp(
    event: {
      key: string
      code?: string | undefined
      shiftKey?: boolean | undefined
      altKey?: boolean | undefined
      ctrlKey?: boolean | undefined
    },
    nowMs = performance.now(),
  ): void {
    const kb = this.hudManager.getActiveKeyBindings?.()
    const isPhysicalShiftKey =
      event.key === 'Shift' || event.code === 'ShiftLeft' || event.code === 'ShiftRight'
    if (isPhysicalShiftKey || event.shiftKey === false) {
      this.shiftKeyHeld = false
    }
    if (!isPhysicalShiftKey && matchesKeyBinding(kb, 'standStill', event)) {
      this.customStandStillHeld = false
    }
    if (
      event.key === 'Control' ||
      event.code === 'ControlLeft' ||
      event.code === 'ControlRight' ||
      event.ctrlKey === false
    ) {
      this.ctrlHeld = false
    }
    // Run released (0x6faeadf0): clear 0x6FBCC3E8; only when Always Run (0x6FBCC3EC) is off and the
    // player is running (mode 3) switch back to walking with C2S 0x54.
    if (this.runKeyHeld && matchesKeyBinding(kb, 'run', event)) {
      this.runKeyHeld = false
      const alwaysRun = this.hudModel ? this.hudModel.isRunMode : Boolean(this.hudManager.isRunning)
      const self = this.world.getUnit?.('player', this.world.selfId || 1)
      if (!alwaysRun && self && self.moveMode === 'run') {
        const cmd: ClientCommand = { type: 'RunToggle', run: false }
        this.world.noteOutgoingCommand?.(cmd, nowMs)
        this.sendCommand(cmd, nowMs)
      }
    }
    // ShowItems keyup (`0x6FAEB230` companion): clear ground labels ONLY when the actual bound
    // showItems key is released (never on unrelated keyup with `event.altKey === false` when rebound).
    if (matchesKeyBinding(kb, 'showItems', event)) {
      this.altHeld = false
      this.hudManager.showGroundLabels = false
      this.hudManager.syncPublishedState()
    }
  }

  /**
   * Reset transient modifier and mouse down states (e.g. on window blur).
   */
  resetModifiers(): void {
    this.assists.reset()
    this.shiftKeyHeld = false
    this.customStandStillHeld = false
    this.altHeld = false
    this.ctrlHeld = false
    this.runKeyHeld = false
    this.leftMouseDown = false
    this.dragPickupAttempts.clear()
    this.rightMouseDown = false
    this.lockedPointerUnit = null
    this.selectionLocked = false
    this.lockedTargetUnit = null
    this.pressKind = 0
    if (this.hudManager.showGroundLabels) {
      this.hudManager.showGroundLabels = false
      this.hudManager.syncPublishedState()
    }
  }

  /**
   * Reset all transient modifier/mouse latches AND clear deferred arrival interactions
   * and queued movement commands (used by toolbar Refresh Display & Resync Position).
   */
  resetInputState(): void {
    this.resetModifiers()
    this.assists.cancelPending()
    this.hoveredUnit = null
    this.clearPendingItemPickup()
    this.pendingNpcInteractId = null
    this.pendingObjectInteractId = null
    this.pendingPlayerInteractId = null
    this.pendingWarpInteractId = null
    this.lastMeleeChaseTargetPos = null
    this.pendingQuickCastRestoreSkillId = null
    this.lastWalkFrame = -HOLD_WALK_FRAME_WINDOW_113C
    this.walkClockSource = 'none'
    this.rateLimiter.clearPendingMove()
  }

  // ─── Frame Tick & Rate-Limiter Coalescing ────────────────────

  // ─── Mobile Multi-Touch Twin-Stick (#1966 / #1967) ───────────

  private get touchControls(): TouchControlsHud | null {
    const tc = (this.hudManager as { touchControls?: TouchControlsHud } | undefined)?.touchControls
    return tc ?? null
  }

  private selfSubtile(): { readonly x: number; readonly y: number } {
    const predSnap = this.predictor?.getSnapshot()
    if (predSnap && (predSnap.x !== 0 || predSnap.y !== 0)) return { x: predSnap.x, y: predSnap.y }
    return { x: this.world.self?.x ?? 0, y: this.world.self?.y ?? 0 }
  }

  private selfScreen(): { readonly x: number; readonly y: number } {
    const self = this.selfSubtile()
    if (self.x === 0 && self.y === 0) {
      const profile = this.camera.viewportProfile
      return { x: Math.round(profile.width / 2), y: Math.round(profile.height / 2 - 20) }
    }
    return this.cameraSubtileToScreen(self.x, self.y)
  }

  /**
   * Route a touch start for finger `touchId` (#1966). Each finger is classified once
   * (`joystick` / `l2Hold` / `skillWheel` / `hud` / `world`) and keeps that role until it lifts,
   * so a left-thumb joystick and right-thumb skill wheel never clobber each other.
   */
  handleTouchStart(touchId: number, screenX: number, screenY: number, nowMs = performance.now()): ActiveTouchKind | null {
    const pid = touchId + TOUCH_POINTER_ID_OFFSET
    if (this.activeTouches.has(pid)) this.handleTouchEnd(touchId, screenX, screenY, nowMs)
    const tc = this.touchControls
    const hud = this.hudManager
    const track = (kind: ActiveTouchKind, extra?: Partial<ActiveTouchEntry>): ActiveTouchKind => {
      this.activeTouches.set(pid, {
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
      if (this.hasActiveTouchKind('world') || this.hasActiveTouchKind('hud')) return null
      this.handlePointerMove(screenX, screenY, nowMs)
      const intercepted = hud.isPointInterceptedByHud(screenX, screenY)
      this.handlePointerDown(screenX, screenY, 0, nowMs)
      return track(intercepted ? 'hud' : 'world')
    }
    hud.handleMouseMove(screenX, screenY)
    this.assists.noteManual(nowMs)
    const profile = this.camera.viewportProfile
    const context = resolveTouchHudContext(hud)

    // 1. Compact HUD: L2 switch, wheel skill picker popup, and skill wheel get dedicated per-finger handling.
    if (tc.compactHudActive && context === 'world' && !this.isExternalUiIntercepted?.(screenX, screenY)) {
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
        if (this.world.self) {
          if (hit.side === 'left') {
            this.world.self.leftSkill = hit.skillId
          } else {
            this.world.self.rightSkill = hit.skillId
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
        this.selectTouchWheelSkill(slot)
        if (slot.directionalAim) {
          // Defer casting until release (quick tap casts forward / at lockedMonster; drag >= 18px casts at vectorAim target; hold repeats).
          hud.syncPublishedState()
          return track('skillWheel', { slot, aiming: false, isSatellite: false, castDuringHold: false })
        }
        this.castTouchWheelSkill(slot, nowMs)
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
        this.selectTouchWheelSkill(slot)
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
        if (this.hasActiveTouchKind('hud') || this.hasActiveTouchKind('world')) return null
        this.handlePointerDown(screenX, screenY, 0, nowMs)
        return track('hud')
      }
    }

    // 1b. Left-joystick on-canvas lock medallion button (world context only; ignored while dragging stick).
    if (
      context === 'world' &&
      !tc.joystick.active &&
      !this.isExternalUiIntercepted?.(screenX, screenY) &&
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
        !this.isExternalUiIntercepted?.(screenX, screenY))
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
      this.lastJoystickMoveMs = -Infinity
      this.emitJoystickMove(nowMs)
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
      this.isExternalUiIntercepted?.(screenX, screenY)
    ) {
      if (this.hasActiveTouchKind('hud') || this.hasActiveTouchKind('world')) return null
      this.handlePointerDown(screenX, screenY, 0, nowMs)
      return track('hud')
    }

    // 4. Touch-sized ground item labels (Alt labels on touch, #1385 / #1967).
    const label = hitTestTouchGroundLabels(screenX, screenY, tc.activeGroundLabelBoxes)
    if (label) {
      triggerMobileHaptic('tap', tc.hapticsEnabled)
      this.touchContextInteract(label.id, 'item', nowMs)
      return track('hud')
    }

    // 5. Free world tap: classic click-to-move / attack / interact (one world finger at a time).
    if (this.hasActiveTouchKind('world')) return null
    this.handlePointerMove(screenX, screenY, nowMs)
    this.handlePointerDown(screenX, screenY, 0, nowMs)
    return track('world')
  }

  handleTouchMove(touchId: number, screenX: number, screenY: number, nowMs = performance.now()): void {
    const pid = touchId + TOUCH_POINTER_ID_OFFSET
    const entry = this.activeTouches.get(pid)
    if (!entry) return
    entry.lastX = screenX
    entry.lastY = screenY
    const tc = this.touchControls
    switch (entry.kind) {
      case 'joystick':
        if (tc?.handlePointerMove(pid, screenX, screenY)) {
          this.emitJoystickMove(nowMs)
          this.hudManager.syncPublishedState()
        }
        return
      case 'skillWheel': {
        if (!tc || !entry.slot || entry.longPressTriggered || entry.slot.skillId < 0) return
        // Non-directional skills ignore slight thumb jitter and continue repeat-casting smoothly while held.
        if (!entry.slot.directionalAim) return
        const ps = this.selfScreen()
        if (!entry.aiming) {
          const dragged = Math.hypot(screenX - entry.startX, screenY - entry.startY)
          if (dragged < TOUCH_VECTOR_AIM_DRAG_PX) return
          tc.beginVectorAim(pid, entry.slot.hotkeyIndex, entry.slot.skillId, entry.startX, entry.startY, ps.x, ps.y)
          entry.aiming = true
        }
        tc.updateVectorAim(pid, screenX, screenY, ps.x, ps.y)
        this.hudManager.syncPublishedState()
        return
      }
      case 'hud':
        this.hudManager.handleMouseMove(screenX, screenY)
        return
      case 'world':
        this.handlePointerMove(screenX, screenY, nowMs)
        return
      default:
        return
    }
  }

  handleTouchEnd(touchId: number, screenX: number, screenY: number, nowMs = performance.now()): void {
    const pid = touchId + TOUCH_POINTER_ID_OFFSET
    const entry = this.activeTouches.get(pid)
    if (!entry) return
    this.activeTouches.delete(pid)
    const tc = this.touchControls
    switch (entry.kind) {
      case 'joystick':
        if (tc?.handlePointerUp(pid)) {
          this.stopTouchLocomotion(nowMs)
          this.hudManager.syncPublishedState()
        }
        return
      case 'l2Hold':
        this.hudManager.syncPublishedState()
        return
      case 'skillWheel': {
        if (!tc || !entry.slot) return
        const finished = entry.aiming ? tc.endVectorAim(pid) : null
        if (finished) {
          if (!entry.castDuringHold) {
            this.castTouchSkillAtScreen(entry.slot, finished.targetScreenX, finished.targetScreenY, nowMs)
          }
          this.hudManager.syncPublishedState()
          return
        }
        if (entry.isSatellite) {
          if (!entry.longPressTriggered && nowMs - entry.startMs >= TOUCH_SATELLITE_LONG_PRESS_MS) {
            entry.longPressTriggered = true
            tc.openWheelSkillPicker(entry.slot.hotkeyIndex)
            triggerMobileHaptic('tap', tc.hapticsEnabled)
            this.hudManager.syncPublishedState()
            return
          }
          if (!entry.longPressTriggered && entry.slot.skillId >= 0) {
            this.selectTouchWheelSkill(entry.slot)
            this.castTouchWheelSkill(entry.slot, nowMs)
            this.hudManager.syncPublishedState()
            return
          }
        } else if (!entry.castDuringHold && entry.slot.skillId >= 0) {
          this.castTouchWheelSkill(entry.slot, nowMs)
        }
        this.hudManager.syncPublishedState()
        return
      }
      case 'hud':
      case 'world':
        this.hudManager.handleHudMouseUp?.(screenX, screenY, 0)
        this.handlePointerUp(0)
        return
    }
  }

  /** Lift every tracked finger (e.g. `touchcancel` storms, orientation change, focus loss). */
  cancelAllTouches(nowMs = performance.now()): void {
    for (const pid of Array.from(this.activeTouches.keys())) {
      const entry = this.activeTouches.get(pid)!
      this.handleTouchEnd(pid - TOUCH_POINTER_ID_OFFSET, entry.lastX, entry.lastY, nowMs)
    }
  }

  private hasActiveTouchKind(kind: ActiveTouchKind): boolean {
    for (const entry of this.activeTouches.values()) {
      if (entry.kind === kind) return true
    }
    return false
  }

  private isHoldingActiveTouchSkillCast(): boolean {
    for (const entry of this.activeTouches.values()) {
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

  private selectTouchWheelSkill(slot: SkillWheelSlotDescriptor): void {
    const hotkeys = this.hudManager.hotkeys
    if (slot.hand === 'left') {
      if (hotkeys.leftSkillId !== slot.skillId) {
        hotkeys.leftSkillId = slot.skillId
        this.hudManager.commandSink?.selectSkill?.('left', slot.skillId)
      }
      if (this.world.self) {
        this.world.self.leftSkill = slot.skillId
      }
    } else if (slot.skillId >= 0) {
      if (hotkeys.rightSkillId !== slot.skillId) {
        hotkeys.rightSkillId = slot.skillId
        this.hudManager.commandSink?.selectSkill?.('right', slot.skillId)
      }
      if (this.world.self) {
        this.world.self.rightSkill = slot.skillId
      }
    }
  }

  /** Release-to-cast for a vector-aimed skill wheel press (#1967). */
  castTouchSkillAtScreen(slot: SkillWheelSlotDescriptor, targetScreenX: number, targetScreenY: number, nowMs = performance.now()): void {
    if (slot.skillId < 0 || isAuraSkill(slot.skillId)) return
    const target = this.resolveLiveCursorSubtile(targetScreenX, targetScreenY)
    if (slot.hand === 'left') {
      const prevShift = this.shiftHeld
      this.shiftHeld = true
      try {
        this.triggerPrimaryWorldAction(target.x, target.y, null, nowMs, false)
      } finally {
        this.shiftHeld = prevShift
      }
    } else if (slot.skillId > 0) {
      this.triggerSecondaryWorldAction(target.x, target.y, null, nowMs, false, slot.skillId)
    }
  }

  /**
   * Emit a forward `Move` six subtiles along the joystick vector (#1966), honouring the 1.13c
   * hold-walk frame gate and syncing walk/run from the stick deflection.
   */
  private emitJoystickMove(nowMs: number): boolean {
    const tc = this.touchControls
    if (!tc?.joystick.active || tc.joystick.magnitude <= 0) return false
    if (this.isHoldingActiveTouchSkillCast()) return false
    if (nowMs - this.lastJoystickMoveMs < TOUCH_JOYSTICK_REPEAT_MS) return false
    if (this.isPlayerBusyCasting(nowMs, 0)) return false
    const self = this.selfSubtile()
    if (self.x === 0 && self.y === 0) return false
    const joyTarget = computeJoystickWorldSubTileTarget(self.x, self.y, tc.joystick.dx, tc.joystick.dy, 6)
    const isRunning = tc.joystick.locomotionMode === 'run' && !this.isStaminaExhausted()
    const walkAdj = this.applyWalkAdjust113c(self.x, self.y, joyTarget.x, joyTarget.y, isRunning, 'hold', nowMs)
    if (!walkAdj.accepted) return false
    this.lastJoystickMoveMs = nowMs
    this.cancelActiveNpcOrStashForWorldAction(null, self.x, self.y, nowMs)
    this.clearPendingItemPickup()
    this.pendingNpcInteractId = null
    this.pendingObjectInteractId = null
    this.pendingWarpInteractId = null
    this.world.cancelPendingMeleeAttack?.()
    const path = this.startLocalPathPrediction(walkAdj.x, walkAdj.y, isRunning)
    this.dispatchRateLimited({ type: 'Move', run: isRunning, to: { x: walkAdj.x, y: walkAdj.y } }, nowMs, path)
    return true
  }

  /** Joystick released: stop local prediction and plant the character where it stands (#1966). */
  private stopTouchLocomotion(nowMs: number): void {
    this.lastJoystickMoveMs = -Infinity
    const wasMoving = Boolean(this.predictor?.getSnapshot().moving)
    this.rateLimiter.clearPendingMove()
    this.predictor?.stop()
    if (!wasMoving) return
    const self = this.selfSubtile()
    if (self.x === 0 && self.y === 0) return
    const x = Math.round(self.x)
    const y = Math.round(self.y)
    this.dispatchRateLimited({ type: 'Move', run: false, to: { x, y } }, nowMs, [{ x, y }])
  }

  /**
   * Context `[A]` / label tap (#1967): pick up an item, talk to an NPC, operate an object or
   * take a warp, reusing the exact 1.13c left-click interaction pipeline (walk-to + deferred interact).
   */
  touchContextInteract(id: number, kind: InteractableCandidateKind, nowMs = performance.now()): DispatchedCommandRecord | null {
    const unit = this.world.getUnit?.(TOUCH_KIND_TO_UNIT_TYPE[kind] as never, id)
    if (!unit) return null
    return this.triggerPrimaryWorldAction(unit.x, unit.y, unit, nowMs, false)
  }

  private refreshTouchTargets(tc: TouchControlsHud): GroundLootCandidateInput[] {
    if (typeof this.world.listUnits !== 'function') return []
    this.syncCameraState()
    const ps = this.selfScreen()
    const monsters: ConeMonsterCandidate[] = []
    const interactables: ConeInteractableCandidate[] = []
    const groundItems: GroundLootCandidateInput[] = []
    for (const unit of this.world.listUnits()) {
      if (unit.unitType === 'player') continue
      const scr = this.cameraSubtileToScreen(unit.x, unit.y)
      if (unit.unitType === 'monster') {
        if (this.isTownOrInteractiveNpc(unit)) {
          interactables.push({ id: unit.id, kind: 'npc', label: unit.name ?? '', screenX: scr.x, screenY: scr.y })
          continue
        }
        if (this.isFriendlySummonOrPet(unit) || this.isMonsterDead(unit)) continue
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
  private tickTouchControls(nowMs: number): void {
    const tc = this.touchControls
    if (!tc?.enabled) return
    const hasListUnits = typeof this.world.listUnits === 'function'
    const groundItems = hasListUnits ? this.refreshTouchTargets(tc) : []
    for (const entry of this.activeTouches.values()) {
      if (entry.kind !== 'skillWheel' || !entry.slot) continue
      if (entry.isSatellite) {
        if (!entry.longPressTriggered && !entry.aiming && nowMs - entry.startMs >= TOUCH_SATELLITE_LONG_PRESS_MS) {
          entry.longPressTriggered = true
          tc.openWheelSkillPicker(entry.slot.hotkeyIndex)
          triggerMobileHaptic('tap', tc.hapticsEnabled)
          this.hudManager.syncPublishedState()
        }
        continue
      }
      if (nowMs - entry.lastRepeatMs < TOUCH_SKILL_REPEAT_MS) continue
      if (this.isPlayerBusyCasting(nowMs, entry.slot.skillId)) continue
      entry.lastRepeatMs = nowMs
      entry.castDuringHold = true
      if (entry.aiming && tc.vectorAim?.active) {
        this.castTouchSkillAtScreen(entry.slot, tc.vectorAim.targetScreenX, tc.vectorAim.targetScreenY, nowMs)
      } else {
        this.castTouchWheelSkill(entry.slot, nowMs)
      }
    }
    if (tc.joystick.active && tc.joystick.pointerId !== MOUSE_JOYSTICK_POINTER_ID) {
      this.emitJoystickMove(nowMs)
    }
    if (!hasListUnits) return
    const ps = this.selfScreen()
    tc.updateFootLootQueue(ps.x, ps.y, groundItems)
    if (!tc.autoPickupGoldAndPotions || this.pendingItemPickupId !== null) return
    const belt = this.hudManager.belt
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
      const last = this.autoPickupAttemptAtMs.get(pick.id) ?? -Infinity
      if (nowMs - last < TOUCH_AUTO_PICKUP_COOLDOWN_MS) continue
      this.autoPickupAttemptAtMs.set(pick.id, nowMs)
      const unit = this.world.getUnit('item', pick.id)
      if (!unit) continue
      this.dispatchRateLimited({ type: 'ItemPickup', itemId: unit.id, toCursor: false }, nowMs)
      break
    }
    if (this.autoPickupAttemptAtMs.size > 256) {
      for (const [id, at] of this.autoPickupAttemptAtMs) {
        if (nowMs - at > 10_000) this.autoPickupAttemptAtMs.delete(id)
      }
    }
  }

  /**
   * Advance periodic input state:
   * - Flushes any coalesced movement command when its 120ms cooldown expires.
   * - Completes deferred arrival pickup when player walks within <= 4 subtiles of a distant clicked item.
   * - Repeats held mouse actions at rate-limited intervals.
   */
  tick(nowMs = performance.now()): ClientCommand | null {
    this.syncHoverAfterPanelChange()
    this.tickTouchControls(nowMs)
    const flushed = this.rateLimiter.flushPendingMove(nowMs)
    if (flushed) {
      const predSnap = this.predictor?.getSnapshot()
      const selfX =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : undefined
      const selfY =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : undefined
      this.world.noteOutgoingCommand?.(flushed, nowMs, selfX, selfY)
      this.sendCommand(flushed, nowMs)
      return flushed
    }

    // Check deferred melee chase arrival within 1.13c melee range (UNITS_IsInMeleeRange)
    this.checkPendingMeleeChaseArrival(nowMs)

    // Check deferred ground item pickup upon arrival within reach (<= 4 subtiles)
    if (this.pendingItemPickupId !== null) {
      const pendingItem = this.world.getUnit('item', this.pendingItemPickupId)
      if (
        !pendingItem ||
        pendingItem.selectableCleared ||
        (pendingItem.flags !== 0 && (pendingItem.flags & 0x02) === 0)
      ) {
        this.clearPendingItemPickup()
        if (this.lockedTargetUnit?.unitType === 'item' && this.lockedTargetUnit.id === pendingItem?.id) {
          this.lockedTargetUnit = null
          this.selectionLocked = false
        }
      } else {
        const predSnap = this.predictor?.getSnapshot()
        const selfX =
          predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : this.world.self.x
        const selfY =
          predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : this.world.self.y
        const dist = Math.hypot(pendingItem.x - selfX, pendingItem.y - selfY)
        if (dist <= 4) {
          const forceToInventory = this.pendingItemPickupToInventory
          const toCursor = !forceToInventory && this.hudManager?.rightPanel === 'inv'
          const hasCursorItem = Boolean(
            this.hudManager?.inventory?.cursorItem || this.world.containers.cursor,
          )
          if ((toCursor || forceToInventory) && hasCursorItem) {
            this.clearPendingItemPickup()
            return null
          }
          const record = this.dispatchRateLimited(
            {
              type: 'ItemPickup',
              itemId: pendingItem.id,
              toCursor,
            },
            nowMs,
          )
          if (record.rateLimit.allowed) {
            this.clearPendingItemPickup()
            return record.command
          }
        }
      }
    }

    // Check deferred UNIT_PLAYER (0) interaction upon arrival: 1.13c D2Client 0x6FADB090 -> 0x6FADAFB0 -> 0x6FAC9EF0
    if (this.pendingPlayerInteractId !== null) {
      const pendingPlayer = this.world.getUnit('player', this.pendingPlayerInteractId)
      if (!pendingPlayer || pendingPlayer.selectableCleared) {
        this.pendingPlayerInteractId = null
        if (this.lockedTargetUnit?.unitType === 'player') {
          this.lockedTargetUnit = null
          this.selectionLocked = false
        }
      } else {
        const predSnap = this.predictor?.getSnapshot()
        const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
        const selfX = hasPredPos ? predSnap!.x : this.world.self.x
        const selfY = hasPredPos ? predSnap!.y : this.world.self.y
        const inRangePred =
          this.isWithinInteractionMeleeRange(selfX, selfY, pendingPlayer, 'arrival') &&
          !this.isInteractionLosBlocked0x804(selfX, selfY, pendingPlayer.x, pendingPlayer.y)
        const inRangeServer =
          !inRangePred &&
          !predSnap?.moving &&
          (this.world.self.x !== 0 || this.world.self.y !== 0) &&
          this.isWithinInteractionMeleeRange(this.world.self.x, this.world.self.y, pendingPlayer, 'arrival') &&
          !this.isInteractionLosBlocked0x804(this.world.self.x, this.world.self.y, pendingPlayer.x, pendingPlayer.y)
        if (inRangePred || inRangeServer) {
          const ref = unitToRef(pendingPlayer)
          this.rateLimiter.clearPendingMove()
          this.predictor?.stop()
          this.predictor?.facePoint(pendingPlayer.x, pendingPlayer.y, false)
          const interactRecord = this.dispatchRateLimited({ type: 'Interact', target: ref }, nowMs)
          if (interactRecord.rateLimit.allowed) {
            this.pendingPlayerInteractId = null
            return interactRecord.command
          }
        } else if (predSnap && !predSnap.moving) {
          const d = Math.hypot(pendingPlayer.x - selfX, pendingPlayer.y - selfY)
          if (d <= 50 && nowMs - this.lastDeferredRechaseAtMs >= 280) {
            this.lastDeferredRechaseAtMs = nowMs
            const isRunning = this.isCurrentlyRunning()
            const path = this.startLocalPathPrediction(pendingPlayer.x, pendingPlayer.y, isRunning)
            const moveRecord = this.dispatchRateLimited(
              { type: 'MoveToUnit', run: isRunning, target: unitToRef(pendingPlayer) },
              nowMs,
              path,
            )
            if (moveRecord.rateLimit.allowed) {
              return moveRecord.command
            }
          } else if (d > 50) {
            this.pendingPlayerInteractId = null
          }
        }
      }
    }

    // Check deferred NPC interaction upon arrival: 1.13c deferred interaction 0x6fadb090 -> 0x6fadaea0 (#10407 <= 2)
    if (this.pendingNpcInteractId !== null) {
      const pendingNpc = this.world.getUnit('monster', this.pendingNpcInteractId)
      if (
        !pendingNpc ||
        pendingNpc.lifePct <= 0 ||
        pendingNpc.mode === 0 ||
        pendingNpc.mode === 12 ||
        pendingNpc.selectableCleared
      ) {
        this.pendingNpcInteractId = null
        if (this.lockedTargetUnit?.unitType === 'monster') {
          this.lockedTargetUnit = null
          this.selectionLocked = false
        }
      } else {
        const predSnap = this.predictor?.getSnapshot()
        const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
        const selfX = hasPredPos ? predSnap!.x : this.world.self.x
        const selfY = hasPredPos ? predSnap!.y : this.world.self.y
        const arrivedViaPredictor = this.isWithinInteractionMeleeRange(selfX, selfY, pendingNpc, 'arrival')
        const arrivedViaServer =
          !arrivedViaPredictor &&
          !predSnap?.moving &&
          (this.world.self.x !== 0 || this.world.self.y !== 0) &&
          this.isWithinInteractionMeleeRange(this.world.self.x, this.world.self.y, pendingNpc, 'arrival')
        if (arrivedViaPredictor || arrivedViaServer) {
          const ref = unitToRef(pendingNpc)
          this.rateLimiter.clearPendingMove()
          this.predictor?.stop()
          if (!this.canSendMonsterInteract113c(pendingNpc.id, nowMs, false)) {
            this.predictor?.facePoint(pendingNpc.x, pendingNpc.y, false)
          } else {
            const interactRecord = this.dispatchRateLimited({ type: 'Interact', target: ref }, nowMs)
            if (interactRecord.rateLimit.allowed) {
              this.canSendMonsterInteract113c(pendingNpc.id, nowMs, true)
              this.pendingNpcInteractId = null
              return interactRecord.command
            }
          }
        } else if (predSnap && !predSnap.moving) {
          // 1.13c D2Client 0x6FADAF67..0x6FADAF82: target NPC moved out of arrival range after path end -> re-chase!
          const d = Math.hypot(pendingNpc.x - selfX, pendingNpc.y - selfY)
          if (d <= 50 && nowMs - this.lastDeferredRechaseAtMs >= 280) {
            this.lastDeferredRechaseAtMs = nowMs
            const isRunning = this.isCurrentlyRunning()
            const path = this.startLocalPathPrediction(pendingNpc.x, pendingNpc.y, isRunning)
            const moveRecord = this.dispatchRateLimited(
              { type: 'MoveToUnit', run: isRunning, target: unitToRef(pendingNpc) },
              nowMs,
              path,
            )
            if (moveRecord.rateLimit.allowed) {
              return moveRecord.command
            }
          } else if (d > 50) {
            this.pendingNpcInteractId = null
          }
        }
      }
    }

    // Check deferred object interaction (e.g. waypoint, shrine, chest, portal) upon arrival within melee contact range
    if (this.pendingObjectInteractId !== null) {
      const pendingObj = this.world.getUnit('object', this.pendingObjectInteractId)
      if (!pendingObj) {
        this.pendingObjectInteractId = null
      } else {
        const predSnap = this.predictor?.getSnapshot()
        const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
        const selfX = hasPredPos ? predSnap!.x : this.world.self.x
        const selfY = hasPredPos ? predSnap!.y : this.world.self.y
        const arrivedViaPredictor = this.isWithinInteractionMeleeRange(selfX, selfY, pendingObj)
        const arrivedViaServer =
          !arrivedViaPredictor &&
          !predSnap?.moving &&
          (this.world.self.x !== 0 || this.world.self.y !== 0) &&
          this.isWithinInteractionMeleeRange(this.world.self.x, this.world.self.y, pendingObj)
        if (arrivedViaPredictor || arrivedViaServer) {
          const npcInt = this.world.npcInteraction
          const wp = this.hudManager.worldPanels as any
          const activeOrificeId =
            (npcInt.unitType === 2 ? npcInt.npcId : null) ??
            wp?.activeNpcId ??
            npcInt.npcId ??
            null
          const isOrificeAlreadyOpenForUnit =
            Boolean(
              npcInt.window === 'orifice' ||
                npcInt.activeWindow === 'orifice' ||
                this.hudManager.leftPanel === 'orifice' ||
                wp?.activePanel === 'orifice',
            ) &&
            (pendingObj.classId === 152 ||
              (activeOrificeId !== null && pendingObj.id === activeOrificeId))
          if (isOrificeAlreadyOpenForUnit) {
            this.pendingObjectInteractId = null
            this.predictor?.stop()
            return null
          }
          if (!this.canOperateObject113c(pendingObj, nowMs, this.world)) {
            this.pendingObjectInteractId = null
            this.predictor?.stop()
            return null
          }
          this.pendingObjectInteractId = null
          const record = this.dispatchRateLimited(
            {
              type: 'Interact',
              target: unitToRef(pendingObj),
            },
            nowMs,
          )
          if (record.rateLimit.allowed) {
            this.predictor?.stop()
            return record.command
          }
          this.pendingObjectInteractId = pendingObj.id
        }
      }
    }

    // Check deferred warp (tile) interaction upon arrival: 1.13c D2Client 0x6fadb090 / 0x6facc41b (#10407 <= 4)
    if (this.pendingWarpInteractId !== null) {
      const pendingWarp = this.world.getUnit('tile', this.pendingWarpInteractId)
      if (
        !pendingWarp ||
        pendingWarp.selectableCleared ||
        (pendingWarp.flags !== 0 && (pendingWarp.flags & 0x02) === 0)
      ) {
        this.pendingWarpInteractId = null
        if (this.lockedTargetUnit?.unitType === 'tile') {
          this.lockedTargetUnit = null
          this.selectionLocked = false
        }
      } else {
        const predSnap = this.predictor?.getSnapshot()
        const hasPredPos = Boolean(predSnap && (predSnap.x !== 0 || predSnap.y !== 0))
        const selfX = hasPredPos ? predSnap!.x : this.world.self.x
        const selfY = hasPredPos ? predSnap!.y : this.world.self.y
        const arrivedViaPredictor = this.isWithinInteractionMeleeRange(selfX, selfY, pendingWarp)
        const arrivedViaServer =
          !arrivedViaPredictor &&
          !predSnap?.moving &&
          (this.world.self.x !== 0 || this.world.self.y !== 0) &&
          this.isWithinInteractionMeleeRange(this.world.self.x, this.world.self.y, pendingWarp)
        if (arrivedViaPredictor || arrivedViaServer) {
          this.pendingWarpInteractId = null
          const record = this.dispatchRateLimited(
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
            this.nextWarpClickAllowedMs = nowMs + WARP_CLICK_COOLDOWN_MS_113C
            this.rateLimiter.clearPendingMove()
            this.predictor?.stop()
            return record.command
          }
          this.pendingWarpInteractId = pendingWarp.id
        }
      }
    }

    if (this.leftMouseDown && !this.isPointIntercepted(this.lastPointerX, this.lastPointerY)) {
      if (!this.dragInteractMode && (this.lockedPointerUnit?.unitType === 'item' || this.lockedPointerUnit?.unitType === 'object')) {
        return null
      }
      const leftSkillId =
        this.world.self?.leftSkill ||
        (this.hudModel ? this.hudModel.leftSkillId : this.hudManager.hotkeys.leftSkillId)
      if (this.isPlayerBusyCasting(nowMs, leftSkillId)) {
        return null
      }
      if (nowMs - this.lastHoldDispatchMs < 40) {
        return null
      }
      const liveSubtile = this.resolveLiveCursorSubtile(this.lastPointerX, this.lastPointerY)
      const hold = this.resolveLeftHoldAction(this.lastPointerX, this.lastPointerY, () =>
        this.selectionLocked ? this.resolveLockedHoldTarget113c(leftSkillId) : this.resolvePointerTarget(this.lastPointerX, this.lastPointerY).hoveredUnit,
      )
      if (hold === null) return null
      this.lastHoldDispatchMs = nowMs
      const record = this.triggerPrimaryWorldAction(
        liveSubtile.x,
        liveSubtile.y,
        hold.unit,
        nowMs,
        true,
      )
      return record?.rateLimit.allowed ? record.command : null
    }

    if (this.rightMouseDown && !this.isPointIntercepted(this.lastPointerX, this.lastPointerY)) {
      const rightSkillId =
        this.world.self?.rightSkill ||
        (this.hudModel ? this.hudModel.rightSkillId : this.hudManager.hotkeys.rightSkillId)
      if (this.isPlayerBusyCasting(nowMs, rightSkillId)) {
        return null
      }
      if (nowMs - this.lastHoldDispatchMs < 40) {
        return null
      }
      const liveSubtile = this.resolveLiveCursorSubtile(this.lastPointerX, this.lastPointerY)
      let holdUnit = this.selectionLocked
        ? this.resolveLockedHoldTarget113c(rightSkillId)
        : this.resolvePointerTarget(this.lastPointerX, this.lastPointerY).hoveredUnit
      const hasValidHoldTarget =
        holdUnit !== null &&
        (rightSkillId === 90
          ? holdUnit.unitType === 'item' && this.isValidSkillTargetUnit(holdUnit, 90)
          : this.isValidSkillTargetUnit(holdUnit, rightSkillId))
      if (!hasValidHoldTarget && TARGET_CORPSE_SKILL_IDS_113C.has(rightSkillId)) {
        holdUnit = this.findNearestValidCorpseForSkill(liveSubtile.x, liveSubtile.y, rightSkillId, this.world, 9, holdUnit)
      } else if (!hasValidHoldTarget && rightSkillId === 90) {
        holdUnit = this.findNearestValidMetalItemForIronGolem(liveSubtile.x, liveSubtile.y, this.world, 9, holdUnit)
      } else if (!hasValidHoldTarget && SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(rightSkillId)) {
        holdUnit = this.findNearestMonsterForTargetableOnlySkill(liveSubtile.x, liveSubtile.y, rightSkillId, this.world, 9, holdUnit)
      }
      const gate = clickGate113c({
        phase: 'hold',
        pressKind: this.pressKind,
        targetType: holdUnit ? holdUnit.unitType : null,
        selfMode: this.getSelfPlayerMode(),
      })
      if (!gate.pass) {
        return null
      }
      this.lastHoldDispatchMs = nowMs
      const record = this.triggerSecondaryWorldAction(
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
  checkPendingMeleeChaseArrival(nowMs = performance.now()): boolean {
    if (this.world.pendingMeleeAttack !== null) {
      const predSnap = this.predictor?.getSnapshot()
      const selfX =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : this.world.self.x
      const selfY =
        predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : this.world.self.y
      if (this.world.checkPendingMeleeAttack(nowMs, selfX, selfY)) {
        this.lastMeleeChaseTargetPos = null
        this.predictor?.stop()
        const selfUnit = this.world.getUnit('player', this.world.selfId || 1)
        if (selfUnit && this.predictor) {
          this.predictor.setTargetDirection(selfUnit.targetDirection, false)
        }
        this.flushPendingQuickCastRestore(nowMs)
        return true
      }
      if (this.world.pendingMeleeAttack !== null) {
        this.syncPendingMeleeChasePath()
      } else {
        this.lastMeleeChaseTargetPos = null
        this.flushPendingQuickCastRestore(nowMs)
      }
    } else if (this.lastMeleeChaseTargetPos !== null || this.pendingQuickCastRestoreSkillId !== null) {
      this.lastMeleeChaseTargetPos = null
      this.flushPendingQuickCastRestore(nowMs)
    }
    return false
  }

  /**
   * Synchronize local path prediction toward the pending melee chase target unit
   * when a melee attack was clicked out of range (`D2Game` `sub_6FC836D0` -> `sub_6FC82FB0`).
   */
  syncPendingMeleeChasePath(): readonly SubTilePoint[] {
    const pending = this.world.pendingMeleeAttack
    if (!pending) {
      this.lastMeleeChaseTargetPos = null
      return []
    }
    const targetUnit = this.world.getUnit(pending.target.unitType, pending.target.id)
    if (!targetUnit) {
      this.lastMeleeChaseTargetPos = null
      return []
    }
    const targetX = Math.round(targetUnit.x)
    const targetY = Math.round(targetUnit.y)
    const snap = this.predictor?.getSnapshot()
    const isPredictorMoving = this.predictor ? Boolean(snap?.moving) : this.lastPath.length > 0
    const prev = this.lastMeleeChaseTargetPos
    if (
      !isPredictorMoving ||
      !prev ||
      prev.unitType !== pending.target.unitType ||
      prev.id !== pending.target.id ||
      Math.abs(targetX - prev.x) > 1 ||
      Math.abs(targetY - prev.y) > 1
    ) {
      this.lastMeleeChaseTargetPos = {
        unitType: pending.target.unitType,
        id: pending.target.id,
        x: targetX,
        y: targetY,
      }
      return this.startLocalPathPrediction(targetX, targetY, this.isCurrentlyRunning())
    }
    return this.lastPath
  }

  /**
   * 1.13c `D2Client.dll` (`ProcessClick` `0x6facbfd5..0x6facbfee`, `0x6faeae73`):
   * Checks `D2Common_GetUnitStat(pPlayer, STAT_STAMINA = 10, 0) == 0`.
   * Returns `true` when the local player's stamina has been initialized/tracked and is `<= 0`.
   */
  isStaminaExhausted(): boolean {
    const self = this.world.self
    const hasSelfStamina =
      self.maxStamina > 0 || self.stats?.has(10) || self.stats?.has(11)
    if (hasSelfStamina) {
      return self.stamina <= 0
    }
    if (this.hudManager.maxStamina > 0) {
      return this.hudManager.stamina <= 0
    }
    if (this.predictor?.isStaminaExhausted()) {
      return true
    }
    return false
  }

  private isCurrentlyRunning(): boolean {
    if (this.isStaminaExhausted()) {
      return false
    }
    return (
      (this.hudModel ? this.hudModel.isRunMode : this.hudManager.isRunning) ||
      this.runKeyHeld
    )
  }

  // ─── Internal Helpers ────────────────────────────────────────

  private applyDynamicCollisionsToGrid(
    baseWalkable: Uint8Array,
    subOriginX: number,
    subOriginY: number,
    subWidth: number,
    subHeight: number,
    startX: number,
    startY: number,
    isDuranceL3: boolean,
    objects: readonly ClientUnit[],
    cloneGrid: boolean,
  ): Uint8Array {
    const hasDynamicCollision =
      isDuranceL3 ||
      objects.some((u) => {
        if (u.hidden || u.dead || (u.x === 0 && u.y === 0)) return false
        if (u.classId === 341 || u.classId === 342) return true
        const meta = u.objectMeta ?? CANONICAL_113C_OBJECTS[u.classId]
        if (!meta || ((meta.subClass ?? 0) & 0x04) !== 0) return false
        const mode = Math.max(0, Math.min(7, Math.floor(u.mode || 0)))
        const hasCollision = ((meta.hasCollisionMask ?? 0) & (1 << mode)) !== 0
        if (meta.isDoor && !hasCollision) return true
        return hasCollision && (meta.sizeX ?? 0) >= 1 && (meta.sizeY ?? 0) >= 1
      })
    if (!hasDynamicCollision) {
      return baseWalkable
    }

    const walkable = cloneGrid ? new Uint8Array(baseWalkable) : baseWalkable
    const setLocalRect = (
      minLX: number,
      maxLX: number,
      minLY: number,
      maxLY: number,
      val: 0 | 1,
    ) => {
      const x0 = Math.max(0, Math.floor(minLX))
      const x1 = Math.min(subWidth - 1, Math.ceil(maxLX))
      const y0 = Math.max(0, Math.floor(minLY))
      const y1 = Math.min(subHeight - 1, Math.ceil(maxLY))
      for (let ly = y0; ly <= y1; ly++) {
        const rowOffset = ly * subWidth
        for (let lx = x0; lx <= x1; lx++) {
          walkable[rowOffset + lx] = val
        }
      }
    }
    const isLocalBlocked = (lx: number, ly: number): boolean => {
      if (lx < 0 || ly < 0 || lx >= subWidth || ly >= subHeight) return true
      return walkable[ly * subWidth + lx] === 0
    }

    // 1. Stamp solid object & closed door footprints (`Objects.txt` `HasCollision[mode] != 0`, `D2Common.dll` `0x6fd81850`)
    for (const obj of objects) {
      if (obj.hidden || obj.dead || (obj.x === 0 && obj.y === 0)) continue
      if (obj.classId === 341 || obj.classId === 342) continue
      const meta = obj.objectMeta ?? CANONICAL_113C_OBJECTS[obj.classId]
      if (!meta || ((meta.subClass ?? 0) & 0x04) !== 0) continue
      const mode = Math.max(0, Math.min(7, Math.floor(obj.mode || 0)))
      const hasCollision = ((meta.hasCollisionMask ?? 0) & (1 << mode)) !== 0
      if (!hasCollision) continue
      const sizeX = meta.sizeX ?? 0
      const sizeY = meta.sizeY ?? 0
      if (sizeX >= 1 && sizeY >= 1) {
        const minWX = Math.floor(obj.x) - (sizeX >>> 1)
        const minWY = Math.floor(obj.y) - (sizeY >>> 1)
        const minLX = minWX - subOriginX
        const maxLX = minWX + sizeX - 1 - subOriginX
        const minLY = minWY - subOriginY
        const maxLY = minWY + sizeY - 1 - subOriginY
        setLocalRect(minLX, maxLX, minLY, maxLY, 0)
        // 1.13c player `dwUnitSize = 2` ("+" 5-cell cross `0x6FD9C140`) cannot squeeze through a
        // 1-subtile gap between a closed door (`3x1` / `1x3`) and its flanking doorway wall.
        if (meta.isDoor) {
          if (sizeX >= sizeY) {
            for (let ly = minLY; ly <= maxLY; ly++) {
              if (isLocalBlocked(minLX - 2, ly)) setLocalRect(minLX - 1, minLX - 1, ly, ly, 0)
              if (isLocalBlocked(maxLX + 2, ly)) setLocalRect(maxLX + 1, maxLX + 1, ly, ly, 0)
            }
          }
          if (sizeY >= sizeX) {
            for (let lx = minLX; lx <= maxLX; lx++) {
              if (isLocalBlocked(lx, minLY - 2)) setLocalRect(lx, lx, minLY - 1, minLY - 1, 0)
              if (isLocalBlocked(lx, maxLY + 2)) setLocalRect(lx, lx, maxLY + 1, maxLY + 1, 0)
            }
          }
        }
      }
    }

    // 2. Open MephistoBridge / HellGate and open doors (`HasCollision[mode] === 0`, e.g. `mode === 2`)
    if (isDuranceL3) {
      // Canonical Durance of Hate Level 3 (102) MephistoBridge (341, 11x5) & HellGate (342) span
      setLocalRect(103, 120, 66, 74, 1)
    }
    for (const obj of objects) {
      if (obj.hidden || obj.dead || (obj.x === 0 && obj.y === 0)) continue
      const meta = obj.objectMeta ?? CANONICAL_113C_OBJECTS[obj.classId]
      const mode = Math.max(0, Math.min(7, Math.floor(obj.mode || 0)))
      const hasCollision = ((meta?.hasCollisionMask ?? 0) & (1 << mode)) !== 0
      if (obj.classId === 341 || obj.classId === 342) {
        const halfX = Math.max(3, Math.ceil((meta?.sizeX ?? 11) / 2) + 1)
        const halfY = Math.max(2, Math.ceil((meta?.sizeY ?? 5) / 2) + 1)
        const cx = obj.x - subOriginX
        const cy = obj.y - subOriginY
        setLocalRect(cx - halfX, cx + halfX, cy - halfY, cy + halfY, 1)
      } else if (meta?.isDoor && !hasCollision) {
        const halfX = Math.max(2, Math.ceil((meta.sizeX ?? 5) / 2))
        const halfY = Math.max(2, Math.ceil((meta.sizeY ?? 5) / 2))
        const cx = obj.x - subOriginX
        const cy = obj.y - subOriginY
        setLocalRect(cx - halfX, cx + halfX, cy - halfY, cy + halfY, 1)
      }
    }

    // Keep the player's current subtile walkable if it was walkable in static DS1
    const startLX = startX - subOriginX
    const startLY = startY - subOriginY
    if (startLX >= 0 && startLY >= 0 && startLX < subWidth && startLY < subHeight) {
      const startIdx = startLY * subWidth + startLX
      if (baseWalkable[startIdx] === 1) {
        walkable[startIdx] = 1
      }
    }
    return walkable
  }

  private startLocalPathPrediction(
    targetX: number,
    targetY: number,
    isRunning: boolean,
  ): readonly SubTilePoint[] {
    if (this.isWorldPaused?.() === true) {
      this.lastPath = []
      this.predictor?.stop()
      return this.lastPath
    }
    if (!this.predictor) {
      this.lastPath = [{ x: targetX, y: targetY }]
      return this.lastPath
    }
    this.lastPath = []
    const self = this.world.self
    const hasSelfStamina =
      self.maxStamina > 0 || self.stats?.has(10) || self.stats?.has(11)
    if (hasSelfStamina) {
      this.predictor.setStaminaExhausted(self.stamina <= 0)
    } else if (this.hudManager.maxStamina > 0) {
      this.predictor.setStaminaExhausted(this.hudManager.stamina <= 0)
    }
    isRunning = isRunning && !this.isStaminaExhausted()

    const snap = this.predictor.getSnapshot()
    const sx = Math.round(snap.logicalX)
    const sy = Math.round(snap.logicalY)
    const candidateAreas = [
      ...(this.world.areaId > 0 ? [this.world.areaId] : []),
      ...this.world.getRevealedAreaIds(),
    ]
    const levelView =
      (this.mapService && candidateAreas.length > 0 && (sx !== 0 || sy !== 0)
        ? this.mapService.findLevelViewAtWorldSubTile(sx, sy, candidateAreas)
        : null) ??
      (this.world.areaId > 0 ? this.automapView?.getLevelView(this.world.areaId) : undefined) ??
      this.mapService?.getActiveLevelView() ??
      this.automapView?.getLevelView() ??
      null

    if (levelView && levelView.walkable.length > 0) {
      const ox = levelView.subOriginX ?? 0
      const oy = levelView.subOriginY ?? 0
      const startInBounds =
        sx >= ox &&
        sy >= oy &&
        sx < ox + levelView.subWidth &&
        sy < oy + levelView.subHeight
      const inBounds =
        startInBounds &&
        targetX >= ox &&
        targetY >= oy &&
        targetX < ox + levelView.subWidth &&
        targetY < oy + levelView.subHeight

      const objects = this.world.getUnitsByType ? this.world.getUnitsByType(2) : []
      const isDuranceL3 = levelView.levelId === 102 || this.world.areaId === 102
      let effectiveView = levelView
      if (startInBounds) {
        const stampedWalkable = this.applyDynamicCollisionsToGrid(
          levelView.walkable,
          ox,
          oy,
          levelView.subWidth,
          levelView.subHeight,
          sx,
          sy,
          isDuranceL3,
          objects,
          true,
        )
        if (stampedWalkable !== levelView.walkable) {
          effectiveView = { ...levelView, walkable: stampedWalkable }
        }
      }

      if (inBounds) {
        const pathResult = findPlayerPathD2Common113c(effectiveView, sx, sy, targetX, targetY)
        const endPt = pathResult.path[pathResult.path.length - 1]
        const targetIdx = (Math.floor(targetY) - oy) * levelView.subWidth + (Math.floor(targetX) - ox)
        const targetStampedSolid =
          effectiveView !== levelView &&
          effectiveView.walkable[targetIdx] === 0 &&
          levelView.walkable[targetIdx] === 1
        if (
          pathResult.path.length > 0 &&
          pathResult.reachedGoal &&
          endPt &&
          (targetStampedSolid ||
            (Math.abs(endPt.x - pathResult.finalTarget.x) <= 1 &&
              Math.abs(endPt.y - pathResult.finalTarget.y) <= 1))
        ) {
          this.lastPath = pathResult.path
          this.predictor.setPath(pathResult.path, isRunning)
          return this.lastPath
        }
        // Keep partial single-view path as fallback if no cross-border path succeeds below
        if (pathResult.path.length > 0) {
          this.lastPath = pathResult.path
        }
      }

      // Seamless cross-border pathfinding across connected LevelViews when target lies in an
      // adjacent level or on a border seam that is blocked/sparse in the primary LevelView.
      const extraViews: LevelView[] = []
      if (this.mapService) {
        if (typeof this.mapService.getConnectedLevelViews === 'function' && levelView.areaId > 0) {
          try {
            for (const nv of this.mapService.getConnectedLevelViews(
              levelView.areaId,
              candidateAreas,
            )) {
              if (nv !== levelView && nv.walkable.length > 0 && !extraViews.includes(nv)) {
                extraViews.push(nv)
              }
            }
          } catch {
            // Ignore in partial mocks
          }
        }
        if (typeof this.mapService.findAllLevelViewsAtWorldSubTile === 'function') {
          for (const nv of this.mapService.findAllLevelViewsAtWorldSubTile(
            targetX,
            targetY,
            candidateAreas,
          )) {
            if (nv !== levelView && nv.walkable.length > 0 && !extraViews.includes(nv)) {
              extraViews.push(nv)
            }
          }
        } else if (typeof this.mapService.findLevelViewAtWorldSubTile === 'function') {
          const targetView = this.mapService.findLevelViewAtWorldSubTile(
            targetX,
            targetY,
            candidateAreas,
          )
          if (
            targetView &&
            targetView !== levelView &&
            targetView.walkable.length > 0 &&
            !extraViews.includes(targetView)
          ) {
            extraViews.push(targetView)
          }
        }
      }

      if (extraViews.length > 0 && Math.hypot(targetX - sx, targetY - sy) <= 300) {
        const crossPath = findPlayerPathD2Common113c(
          effectiveView,
          sx,
          sy,
          targetX,
          targetY,
          extraViews,
        )
        if (
          crossPath.path.length > 0 &&
          (!inBounds || this.lastPath.length === 0 || crossPath.reachedGoal)
        ) {
          this.lastPath = crossPath.path
          this.predictor.setPath(crossPath.path, isRunning)
          return this.lastPath
        }
      }

      if (startInBounds || this.lastPath.length > 0) {
        this.predictor.setPath(this.lastPath, isRunning)
        return this.lastPath
      }
    }

    this.lastPath = [{ x: targetX, y: targetY }]
    this.predictor.setPath(this.lastPath, isRunning)
    return this.lastPath
  }

  dispatchRateLimited(
    command: ClientCommand,
    nowMs = performance.now(),
    path: readonly SubTilePoint[] = [],
  ): DispatchedCommandRecord {
    const rateLimit = this.rateLimiter.tryAcquire(command, nowMs, { freshPress: this.dispatchingFreshPress })
    if (rateLimit.allowed) {
      const predSnap = this.predictor?.getSnapshot()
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
        this.world.noteOutgoingCommand(command, nowMs, selfX, selfY)
      }
      this.sendCommand(command, nowMs)
      if (this.predictor) {
        if (command.type === 'SkillAt') {
          this.predictor.stop()
          this.predictor.facePoint(command.at.x, command.at.y, false)
        } else if (
          command.type === 'CastLeftSkillOnLocation' ||
          command.type === 'CastRightSkillOnLocation'
        ) {
          this.predictor.stop()
          this.predictor.facePoint(command.x, command.y, false)
        } else if (command.type === 'SkillOn') {
          if (this.world.pendingMeleeAttack !== null) {
            path = this.syncPendingMeleeChasePath()
          } else {
            this.predictor.stop()
            const targetUnit = this.world.getUnit(command.target.unitType, command.target.id)
            if (targetUnit) {
              this.predictor.facePoint(targetUnit.x, targetUnit.y, false)
            }
          }
        } else if (
          command.type === 'Interact' ||
          command.type === 'NpcInit'
        ) {
          const keepWalkingToObject =
            command.type === 'Interact' &&
            command.target.unitType === UNIT_TYPE_TO_ID.object &&
            this.pendingObjectInteractId === command.target.id
          if (!keepWalkingToObject) {
            this.predictor.stop()
          }
          const targetUnit = this.world.getUnit(command.target.unitType, command.target.id)
          if (targetUnit) {
            this.predictor.facePoint(targetUnit.x, targetUnit.y, false)
          }
        } else if (
          command.type === 'CastLeftSkillOnTarget' ||
          command.type === 'CastRightSkillOnTarget'
        ) {
          if (this.world.pendingMeleeAttack !== null) {
            path = this.syncPendingMeleeChasePath()
          } else {
            this.predictor.stop()
            const targetUnit = this.world.getUnit(command.unitKind, command.unitId)
            if (targetUnit) {
              this.predictor.facePoint(targetUnit.x, targetUnit.y, false)
            }
          }
        } else if (command.type === 'OperateObject') {
          this.predictor.stop()
          const targetUnit = this.world.getUnit('object', command.objectId)
          if (targetUnit) {
            this.predictor.facePoint(targetUnit.x, targetUnit.y, false)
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
}
