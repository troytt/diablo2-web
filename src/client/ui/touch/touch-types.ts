/**
 * Shared constants, safe-area inset helpers, and data contracts for the mobile touch HUD.
 */

import type { MobileJoystickMode } from '../../settings/client-settings.ts'
import type { HotkeySkillEntry, WeaponEquipCheckState } from '../hotkeys.ts'
import type { EquipSlotId, UiInventoryItem } from '../inventory.ts'
import type { MonsterTargetHudInfo } from '../world-panels-context.ts'

/** Pointer id reserved for the desktop mouse-emulated joystick; touch ids are offset above it. */
export const MOUSE_JOYSTICK_POINTER_ID = 1

export const JOYSTICK_OUTER_RADIUS = 68

export const JOYSTICK_WALK_RADIUS = 44

export const JOYSTICK_KNOB_RADIUS = 23

export const JOYSTICK_DEADZONE_RATIO = 0.12

export const JOYSTICK_AUTORUN_RATIO = 0.65

/** Extra radial hit tolerance around the outer ring when left joystick is locked (`fixed`). */
export const JOYSTICK_FIXED_HIT_PADDING = 24

/** Visual radius (logical px) of the on-canvas joystick lock medallion button. */
export const JOYSTICK_LOCK_BTN_RADIUS = 16

/** Touch hit radius (logical px) of the lock medallion (`44x44` touch target). */
export const JOYSTICK_LOCK_BTN_HIT_RADIUS = 22

/** Placement angle for the lock medallion on the upper-left shoulder of the joystick ring. */
export const JOYSTICK_LOCK_BTN_ANGLE_RAD = (-125 * Math.PI) / 180

/** Radial distance from joystick origin to lock medallion center (`84px`). */
export const JOYSTICK_LOCK_BTN_DIST = JOYSTICK_OUTER_RADIUS + 16

/** Duration (ms) of the transient lock/unlock toast pill above the joystick. */
export const JOYSTICK_LOCK_FEEDBACK_MS = 1400

/** Duration (ms) of the converging gold lock pulse ring when locking the joystick. */
export const JOYSTICK_LOCK_PULSE_MS = 350

export const DEFAULT_CONE_HALF_ANGLE_RAD = Math.PI / 4

export const DEFAULT_CONE_MAX_SCREEN_RANGE = 380

export const DEFAULT_INTERACT_MAX_SCREEN_RANGE = 135

export const COMPACT_HUD_WIDTH = 524

export const COMPACT_HUD_HEIGHT = 104

export const COMPACT_BELT_SLOT_SIZE = 48

export const COMPACT_BELT_SLOT_GAP = 6

export const SKILL_WHEEL_MAIN_RADIUS = 39

export const SKILL_WHEEL_SLOT_RADIUS = 27

export const SKILL_WHEEL_ARC_RADIUS = 122

export const SKILL_WHEEL_ARC_ANGLES_DEG: readonly [number, number, number, number, number] = [
  184, 216, 248, 280, 312,
] as const

export function readSafeAreaInsetsLogical(
  logicalWidth: number = 1068,
  logicalHeight: number = 600,
): { top: number; right: number; bottom: number; left: number } {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof window.getComputedStyle !== 'function' ||
    !document.documentElement
  ) {
    return { top: 0, right: 0, bottom: 0, left: 0 }
  }
  const style = window.getComputedStyle(document.documentElement)
  if (!style || typeof style.getPropertyValue !== 'function') {
    return { top: 0, right: 0, bottom: 0, left: 0 }
  }
  const scaleX = logicalWidth / Math.max(1, window.innerWidth || logicalWidth)
  const scaleY = logicalHeight / Math.max(1, window.innerHeight || logicalHeight)
  const parsePx = (prop: string, scale: number): number => {
    const raw = parseFloat(style.getPropertyValue(prop) || '0')
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * scale) : 0
  }
  return {
    top: parsePx('--safe-top', scaleY),
    right: parsePx('--safe-right', scaleX),
    bottom: parsePx('--safe-bottom', scaleY),
    left: parsePx('--safe-left', scaleX),
  }
}

export type JoystickLocomotionMode = 'idle' | 'walk' | 'run'

export interface DynamicJoystickState {
  readonly active: boolean
  readonly pointerId: number | null
  readonly originX: number
  readonly originY: number
  readonly currentX: number
  readonly currentY: number
  readonly knobX: number
  readonly knobY: number
  readonly dx: number
  readonly dy: number
  readonly angleRad: number
  readonly magnitude: number
  readonly locomotionMode: JoystickLocomotionMode
}

export interface ConeMonsterCandidate {
  readonly unitId: number
  readonly name: string
  readonly screenX: number
  readonly screenY: number
  readonly hp: number
  readonly maxHp: number
  readonly isDead?: boolean | undefined
  readonly isBoss?: boolean | undefined
  readonly isSuperUnique?: boolean | undefined
  readonly isUnique?: boolean | undefined
  readonly isChampion?: boolean | undefined
  readonly isUndead?: boolean | undefined
  readonly isDemon?: boolean | undefined
  readonly descriptors?: readonly string[] | undefined
  readonly resists?: MonsterTargetHudInfo['resists'] | undefined
}

export type InteractableCandidateKind = 'item' | 'npc' | 'object' | 'warp'

export interface ConeInteractableCandidate {
  readonly id: number
  readonly kind: InteractableCandidateKind
  readonly label: string
  readonly screenX: number
  readonly screenY: number
  readonly qualityRank?: number | undefined
}

export interface ScoredMonsterTarget {
  readonly candidate: ConeMonsterCandidate
  readonly score: number
  readonly distancePx: number
  readonly angleDiffRad: number
}

export interface ConeTargetSelectionResult {
  readonly lockedMonster: ScoredMonsterTarget | null
  readonly lockedInteractable: ConeInteractableCandidate | null
  readonly coneAngleRad: number
  readonly coneHalfAngleRad: number
}

export type TouchHudContext = 'world' | 'panel' | 'dialog' | 'menu'

export type CompactUtilityAction = 'char' | 'inv' | 'skill' | 'automap' | 'altLabels' | 'menu'

export type CompactExtendedUtilityAction =
  | 'quest'
  | 'party'
  | 'msg'
  | 'merc'
  | 'chat'
  | 'closePanels'

export interface CompactHudLayoutOptions {
  readonly context?: TouchHudContext | undefined
  readonly panelOffsetY?: number | undefined
  readonly leftPanel?: string | undefined
  readonly rightPanel?: string | undefined
  readonly utilityMenuExpanded?: boolean | undefined
  readonly portraitRight?: number | undefined
  readonly utilityBarCollapsed?: boolean | undefined
  readonly utilitySlide?: number | undefined
  readonly utilityMoving?: boolean | undefined
  readonly beltMaxRows?: number | undefined
  readonly marginRightPx?: number | undefined
  readonly wheelPickerSlotIndex?: number | null | undefined
  readonly availableSkills?: readonly HotkeySkillEntry[] | undefined
  readonly weaponEquipState?: WeaponEquipCheckState | undefined
}

export interface WheelSkillPickerCellMetrics {
  readonly index: number
  readonly skillId: number
  readonly itemId?: number | undefined
  readonly name: string
  readonly nameZh?: string | undefined
  readonly isAura: boolean
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface WheelSkillPickerMetrics {
  readonly hotkeyIndex: number
  readonly keyLabel: string
  readonly side: 'left' | 'right'
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly clearBtn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly closeBtn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly cells: readonly WheelSkillPickerCellMetrics[]
}

export interface CompactD2rHudMetrics {
  readonly logicalWidth: number
  readonly logicalHeight: number
  readonly barX: number
  readonly barY: number
  readonly barWidth: number
  readonly barHeight: number
  readonly leftGlobe: { readonly cx: number; readonly cy: number; readonly r: number }
  readonly rightGlobe: { readonly cx: number; readonly cy: number; readonly r: number }
  readonly consoleBox: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly beltSlots: readonly { readonly col: 0 | 1 | 2 | 3; readonly x: number; readonly y: number; readonly size: number }[]
  readonly popbeltDrawer: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly refillBtn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly runBtn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly wheel: {
    readonly cx: number
    readonly cy: number
    readonly mainR: number
    readonly arcRadius: number
    readonly slotR: number
    readonly arcSlots: readonly {
      readonly arcIndex: 0 | 1 | 2 | 3 | 4
      readonly cx: number
      readonly cy: number
      readonly r: number
    }[]
  }
  readonly l2PreviewBar: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly l2Btn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  }
  readonly lootBtn: { readonly cx: number; readonly cy: number; readonly r: number }
  readonly weaponSwapBtn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly topUtilityBar: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly buttons: readonly {
      readonly action: CompactUtilityAction
      readonly labelZh: string
      readonly labelEn: string
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }[]
  }
  readonly moreUtilityBtn: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly utilityGrip: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly utilityTravel: number
  readonly extendedUtilityDrawer: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly buttons: readonly {
      readonly action: CompactExtendedUtilityAction
      readonly labelZh: string
      readonly labelEn: string
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }[]
  }
  readonly panelContextStrip: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly buttons: readonly {
      readonly action: CompactUtilityAction | CompactExtendedUtilityAction
      readonly labelZh: string
      readonly labelEn: string
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }[]
  }
  readonly wheelSkillPicker: WheelSkillPickerMetrics | null
}

export type CompactHudHitResult =
  | { readonly kind: 'beltSlot'; readonly col: 0 | 1 | 2 | 3 }
  | { readonly kind: 'popbeltCell'; readonly col: 0 | 1 | 2 | 3; readonly row: 1 | 2 | 3 }
  | { readonly kind: 'beltAutoRefill' }
  | { readonly kind: 'runToggle' }
  | { readonly kind: 'lifeGlobe' }
  | { readonly kind: 'manaGlobe' }
  | { readonly kind: 'l2BankSwitch' }
  | { readonly kind: 'primarySkill'; readonly hotkeyIndex: number }
  | { readonly kind: 'wheelSkill'; readonly arcIndex: 0 | 1 | 2 | 3 | 4; readonly hotkeyIndex: number }
  | { readonly kind: 'contextLootInteract' }
  | { readonly kind: 'weaponSwap' }
  | { readonly kind: 'utilityAction'; readonly action: CompactUtilityAction }
  | { readonly kind: 'utilityBarToggle' }
  | { readonly kind: 'moreUtilityToggle' }
  | { readonly kind: 'extendedUtilityAction'; readonly action: CompactExtendedUtilityAction }
  | {
      readonly kind: 'wheelSkillPickerSelect'
      readonly hotkeyIndex: number
      readonly side: 'left' | 'right'
      readonly skillId: number
      readonly itemId?: number | undefined
    }
  | { readonly kind: 'wheelSkillPickerClear'; readonly hotkeyIndex: number; readonly side: 'left' | 'right' }
  | { readonly kind: 'wheelSkillPickerClose' }
  | { readonly kind: 'compactBarChrome' }

export interface SkillWheelSlotDescriptor {
  readonly hotkeyIndex: number
  readonly keyLabel: string
  readonly skillId: number
  readonly name: string
  readonly hand?: 'left' | 'right' | undefined
  readonly manaCost?: number | undefined
  readonly cooldownRemainingSec?: number | undefined
  readonly charges?: number | undefined
  readonly directionalAim?: boolean | undefined
}

export interface VectorAimState {
  readonly active: boolean
  readonly pointerId: number
  readonly hotkeyIndex: number
  readonly skillId: number
  readonly originX: number
  readonly originY: number
  readonly targetScreenX: number
  readonly targetScreenY: number
}

export interface JoystickLockButtonMetrics {
  readonly cx: number
  readonly cy: number
  readonly r: number
  readonly hitR: number
}

export interface JoystickLockChangeEvent {
  readonly mode: MobileJoystickMode
  readonly anchorRx?: number | undefined
  readonly anchorRy?: number | undefined
}

// ============================================================================
// Phase 4 (#1384): Panel Touch Inspection, Comparison Card & Context Action Bar
// ============================================================================

type TouchItemContainerSource =
  | 'inv'
  | 'equip'
  | 'stash'
  | 'cube'
  | 'vendor'
  | 'merc'

export type TouchContextActionKind =
  | 'equip'
  | 'unequip'
  | 'use'
  | 'putBelt'
  | 'toStash'
  | 'toCube'
  | 'toBag'
  | 'equipMerc'
  | 'buy'
  | 'sell'
  | 'drop'

export interface TouchSelectedPanelItem {
  readonly source: TouchItemContainerSource
  readonly item: UiInventoryItem
  readonly col?: number | undefined
  readonly row?: number | undefined
  readonly equipSlot?: EquipSlotId | undefined
  readonly anchorX: number
  readonly anchorY: number
}

export interface TouchContextActionSpec {
  readonly action: TouchContextActionKind
  readonly labelZh: string
  readonly labelEn: string
}

export interface TouchContextActionButton extends TouchContextActionSpec {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface TouchActionBarLayout {
  readonly barX: number
  readonly barY: number
  readonly barWidth: number
  readonly barHeight: number
  readonly buttons: readonly TouchContextActionButton[]
  readonly selectedCard: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly equippedCard: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  } | null
}

export interface GroundLootCandidateInput {
  readonly id: number
  readonly code?: string | undefined
  readonly label: string
  readonly quality?: string | undefined
  readonly screenX: number
  readonly screenY: number
  readonly textWidthPx?: number | undefined
}

export interface TouchGroundLabelBox {
  readonly id: number
  readonly label: string
  readonly quality: string
  readonly anchorX: number
  readonly anchorY: number
  readonly boxX: number
  readonly boxY: number
  readonly boxWidth: number
  readonly boxHeight: number
  readonly displaced: boolean
}

export interface FootLootCandidate extends GroundLootCandidateInput {
  readonly priorityTier: number
  readonly distancePx: number
  readonly score: number
}

export type TouchWheelHotkeysInput = {
  readonly leftSkillId: number
  readonly rightSkillId: number
  readonly bindings?: ReadonlyMap<string, { readonly side: 'left' | 'right'; readonly skillId: number }>
  readonly availableSkills?: readonly {
    readonly skillId: number
    readonly name?: string
    readonly nameZh?: string
    readonly manaCost?: number
    readonly charges?: number
    readonly leftUsable?: boolean
  }[]
}

export type CompactD2rHudState = {
  readonly logicalWidth: number
  readonly logicalHeight: number
  readonly hp: number
  readonly maxHp: number
  readonly mana: number
  readonly maxMana: number
  readonly stamina: number
  readonly maxStamina: number
  readonly xpRatio: number
  readonly isRunning: boolean
  readonly beltExpanded: boolean
  readonly showGroundLabels: boolean
  readonly unspentStatPoints: number
  readonly unspentSkillPoints: number
  readonly weaponSwapSet: 0 | 1
  readonly leftPanel: string
  readonly rightPanel: string
  readonly images: ReadonlyMap<string, HTMLImageElement>
  readonly context?: TouchHudContext | undefined
  readonly panelOffsetY?: number | undefined
  readonly marginRightPx?: number | undefined
  readonly portraitRight?: number | undefined
  readonly lang?: string | undefined
  readonly nowMs?: number | undefined
  readonly poisoned?: boolean | undefined
  readonly healthPotActive?: boolean | undefined
  readonly potionLifePercent?: number | undefined
  readonly manaPotActive?: boolean | undefined
  readonly potionManaPercent?: number | undefined
  readonly showLifeText?: boolean | undefined
  readonly showManaText?: boolean | undefined
  readonly beltMaxRows?: number | undefined
  readonly itemRects?: Readonly<
    Record<string, { readonly x: number; readonly y: number; readonly w: number; readonly h: number }>
  > | undefined
  readonly hotkeys?: {
    readonly leftSkillId: number
    readonly rightSkillId: number
    readonly bindings?: ReadonlyMap<string, { readonly side: 'left' | 'right'; readonly skillId: number }>
    readonly availableSkills?: readonly {
      readonly skillId: number
      readonly name?: string
      readonly nameZh?: string
      readonly manaCost?: number
      readonly charges?: number
      readonly leftUsable?: boolean
    }[]
    readonly getSkillIcon?: (skillId: number) => HTMLImageElement | undefined
    readonly swordImage?: HTMLImageElement | null
    readonly hasEnoughMana?: (skillId: number) => boolean
    readonly isSkillOnCooldown?: (skillId: number, nowMs: number) => boolean
    readonly weaponEquipState?: WeaponEquipCheckState | undefined
  } | null
  readonly belt?: {
    readonly maxRows?: number | undefined
    readonly getSlot: (
      col: number,
      row: number,
    ) => {
      readonly code?: string
      readonly invFile?: string
      readonly name?: string
      readonly nameZh?: string
    } | null
  } | null
}

export type SelectedItemContextOverlayContext = {
  readonly logicalWidth: number
  readonly logicalHeight: number
  readonly leftPanel: string
  readonly rightPanel: string
  readonly vendorMode?: 'trade' | 'gamble' | undefined
  readonly equipped: Partial<Record<EquipSlotId, UiInventoryItem>>
  readonly lang?: string | undefined
  readonly images?: ReadonlyMap<string, HTMLImageElement> | undefined
}
