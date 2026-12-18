/**
 * @file src/server-host/room-controls/index.ts
 * Barrel exports for the modular Room Controls engine (Issue #2201).
 */

export * from './types.ts'
export * from './catalog.ts'
export * from './monster-filter.ts'
export * from './controller.ts'
export {
  RoomControlKernelAdapter113c,
  createRoomControlKernelAdapter113c,
} from './kernel-adapter-113c.ts'
export { createPauseHandler } from './handlers/pause-handler.ts'
export { createKillAllHandler } from './handlers/kill-all-handler.ts'
export {
  createGoldRainHandler,
  GOLD_RAIN_INTERVAL_TICKS,
  GOLD_RAIN_MAX_GROUND_ITEMS,
  GOLD_RAIN_MAX_PILES_PER_WAVE,
  GOLD_RAIN_MAX_RADIUS,
  GOLD_RAIN_MIN_PILES_PER_WAVE,
  GOLD_RAIN_MIN_RADIUS,
} from './handlers/gold-rain-handler.ts'
export { createAllCowsHandler } from './handlers/all-cows-handler.ts'
