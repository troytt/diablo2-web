import { resetD2rVfxSceneSyncState } from './d2r-vfx-scene-sync.ts'
import { clearUnitTransientTimers } from './scene-runtime-state.ts'

export {
  computeAnimFrameIndex,
  computeStepSpeed256,
  getCharAnimClip113c,
} from '../../common/units/char-anim-speed.ts'
export { layoutGroundItemLabels } from '../../common/items/ground-items.ts'
export { TileAtlasGpuCache } from './tile-atlas-gpu-cache.ts'
export { PlayerPaperdollGpuCache, getPlayerPaperdollGpuCache } from './paperdoll-gpu-cache.ts'
export type { SceneSourceRenderContext, SpriteOutlineDrawer } from './scene-context.ts'
export { clearMissingArtEntries, computeAnimDataFrameIndex } from './scene-runtime-state.ts'
export {
  SHADOW_TINT,
  computeUnitShadowQuad,
  drawUnitPerspectiveShadow,
  shouldDrawUnitShadow113c,
} from './unit-shadows.ts'
export { drawLoadingMonsterPlaceholder113c } from './loading-placeholder.ts'
export { drawSceneUnitDrawable } from './unit-drawable-renderer.ts'
export {
  resolveD2rMonsterActiveParts,
  resolveD2rPlayerClassToken,
  resolveD2rPlayerTimelineModeToken,
  resolveD2rSourceSkillName,
  type D2rVfxPlayerClassToken,
} from './d2r-vfx-scene-sync.ts'
export { drawSceneMissileDrawable, drawSceneOverlayDrawable } from './missile-overlay-draw.ts'
export {
  buildAutomapShrineDescriptor,
  classifyAutomapMonsterMarker,
  resolveDynamicAutomapObjectCell113c,
  resolveGroundItemLootBeamQuality,
  syncDynamicAutomapObjectCells113c,
} from './automap-markers.ts'
export { renderSceneSourceFrame } from './frame-passes.ts'

export function clearWorldRendererTransientState(): void {
  clearUnitTransientTimers()
  resetD2rVfxSceneSyncState()
}
