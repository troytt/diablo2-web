/**
 * Diablo II v1.13c HUD Input Router (`src/client/ui/hud-input-router.ts`).
 *
 * Thin facade re-exporting HUD hit-testing, touch input, keyboard shortcuts,
 * mouse press/release routing, and container grid click handlers.
 */

export {
  forwardGridClick,
  forwardInventoryPanelClick,
  handleSkillAllocated,
  handleVendorInventoryClick,
} from './hud-input/hud-grid-clicks.ts'
export { handleHudMouseMove, isPointInterceptedByHud } from './hud-input/hud-hit-test.ts'
export {
  buildCompactHudLayoutOptions,
  canFeedOrEquipCursorItemOnMerc113c,
  computeSelectedItemActionBar,
  drinkHudBeltSlot,
  playHudCantCarrySound,
  playHudCantUseSound,
  playHudItemDropUiSound,
  playHudItemUseUiSound,
  resolveTouchHudContext,
  triggerHudResurrect,
} from './hud-input/hud-input-shared.ts'
export { bindHudWindowEvents, disposeHudWindowEvents, handleHudKeyDown } from './hud-input/hud-keyboard.ts'
export { handleHudMouseDown } from './hud-input/hud-mouse-down.ts'
export { createControlBarReleaseCallbacks, handleHudMouseUp } from './hud-input/hud-mouse-up.ts'
export {
  applyWheelSkillPickerSelection,
  clearWheelSkillPickerSlot,
  executeTouchContextAction,
  handleCompactD2rHudClick,
} from './hud-input/hud-touch-input.ts'
