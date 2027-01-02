/**
 * Lazy-loaded runtime chunk entrypoint for D2R PopcornFX v2 parsing, bridging,
 * and WebGL2 rendering. Loaded on demand by `D2rVfxService` only when enabled.
 */

export { parsePvfxPack } from '../../../common/d2r-vfx/pkfx-loader.ts'
export { isD2rVfxUnitPartActive } from './d2r-vfx-bridge.ts'
export { acquireD2rVfxRenderer, releaseD2rVfxRenderer } from './d2r-vfx-renderer.ts'
