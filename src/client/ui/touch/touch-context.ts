/**
 * Pure type-only leaf context implemented directly by `TouchControlsHud`.
 *
 * Extracted draw helpers depend only on this interface (never on `touch-controls.ts`)
 * so the touch module graph stays strictly acyclic with zero wrapper allocation.
 */

import type { MobileJoystickMode } from '../../settings/client-settings.ts'
import type {
  ConeInteractableCandidate,
  DynamicJoystickState,
  FootLootCandidate,
  ScoredMonsterTarget,
  SkillWheelSlotDescriptor,
  TouchSelectedPanelItem,
  TouchWheelHotkeysInput,
  VectorAimState,
} from './touch-types.ts'

export interface TouchControlsContext {
  readonly enabled: boolean
  readonly joystick: DynamicJoystickState
  /** @internal */
  readonly _joystickMode: MobileJoystickMode
  /** @internal */
  readonly _lastViewportWidth: number
  /** @internal */
  readonly _lastViewportHeight: number
  readonly lockChangedAtMs: number
  readonly lockFeedbackUntilMs: number
  isLockFeedbackActive(nowMs?: number): boolean
  readonly lastFacingAngleRad: number
  readonly lockedMonster: ScoredMonsterTarget | null
  readonly lockedInteractable: ConeInteractableCandidate | null
  readonly coneHalfAngleRad: number
  readonly vectorAim: VectorAimState | null
  readonly activeSkillBank: 0 | 1
  readonly l2HeldPointers: ReadonlySet<number>
  readonly utilityBarCollapsed: boolean
  readonly utilityMenuExpanded: boolean
  readonly utilityMoving: boolean
  readonly utilitySlide: number
  readonly wheelPickerSlotIndex: number | null
  readonly footLootQueue: readonly FootLootCandidate[]
  readonly selectedPanelItem: TouchSelectedPanelItem | null
  resolveWheelSlot(
    hotkeyIndex: number,
    hotkeys?: TouchWheelHotkeysInput | null,
    lang?: string,
  ): SkillWheelSlotDescriptor
}
