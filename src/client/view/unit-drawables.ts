export type { LightEmitterInput, PointLightInput } from '../scene/lighting-presets.ts'
export {
  STATES_TXT_COLOR_SHIFT_ROWS_113C,
  computeOverlayLoopFrame113c,
  resolveHighestStateColorShiftRow113c,
  resolveStateLightColor113c,
  type StatesTxtColorShiftRow113c,
} from '../../common/data/state-light-and-overlay-loop.ts'
export type {
  BuildSceneDrawablesResult,
  DrawableBlendMode,
  OverlayMeta,
  RenderableUnit,
  RenderableUnitInput,
  SceneEntityDrawable,
  SceneMissileDrawable,
  SceneOverlayDrawable,
  SceneUnitDrawable,
  SceneUnitKind,
  StateColorShift,
  UnitHitBox,
  UnitOverlayState,
} from './drawable-types.ts'
export {
  AURA_CYCLE_STATES_113C,
  CORPSE_HIDE_STATES_113C,
  MISSILE_ID_TO_KEY,
  OVERLAY_METADATA,
  OVERLAY_ROW_BY_NAME,
  STATE_COLOR_SHIFTS,
  STATE_NOOVERLAYS_113C,
  computeMissileClipDirection,
  computeMissileDir64,
  getActiveActForStateColorshifts113c,
  isUnitDrawUnder113c,
  meteor3dPathSubTile,
  overlayTransToBlendMode,
  resolveMissileMetadata,
  resolveStateColorshiftPaletteRow113c,
  resolveStateOverlayTokens113c,
  resolveUnitToken,
  sceneEntityCellDepth,
  setActiveActForStateColorshifts113c,
  setArtlessMissileDrawableFilter,
  setArtlessOverlayDrawableFilter,
  transToBlendMode,
} from './state-overlay-tokens.ts'
export { pushOverlayLight } from './drawable-lights.ts'
export { buildSceneDrawables } from './build-unit-drawables.ts'
