/**
 * Diablo II v1.13c Main HUD Frame & World-Space Overlays Renderer (`src/client/ui/hud-world-overlays.ts`).
 *
 * Thin facade re-exporting HUD frame orchestration, repaint dirty checks,
 * ground item loot beams/portraits/speech bubbles, chat overlays, and cursor layer helpers.
 */

export {
  PORTRAIT_STRIP_FIRST_FRAME_X_113C,
  PORTRAIT_STRIP_STRIDE_113C,
  drawPortraitLifeBar113c,
  getMercPortraitFrameX113c,
  getPortraitStripPartyAllies113c,
  hasVisibleTopLeftPortraits,
  renderGroundItemBeams,
  renderOverheadSpeechBubbles,
  renderStandaloneObjectBanner,
} from './hud-overlays/ground-item-labels.ts'
export {
  FPS_OVERLAY_LAYOUT_113C,
  isTouchCursorHidden,
  renderChatInputBox,
  renderChatOverlay,
  renderCursor,
  renderCursorLayer,
  setCursorLayerActive,
} from './hud-overlays/hud-chat-overlay.ts'
export { renderHudFrame, resolveLoadingDoorSourceRect113c } from './hud-overlays/hud-frame-renderer.ts'
export { ensureCanvas2DContext, hudRepaintUnchanged, syncHudPublishedState } from './hud-overlays/hud-repaint-dirty.ts'
