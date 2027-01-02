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
export { registerAllRoomControlHandlers } from './handlers/register-all.ts'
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
export {
  ANNOUNCE_MAX_TEXT_LENGTH,
  ANNOUNCE_REPEAT_INTERVAL_FRAMES,
  EMPTY_EXTEND_MAX_CAP_MS,
  createAnnounceHandler,
  createClearGroundHandler,
  createDisableLootHandler,
  createDisablePvpHandler,
  createExtendEmptyHandler,
  createForceSaveHandler,
  createGodModeHandler,
  createLockRoomHandler,
  createMaxPlayersHandler,
  createRecallTownHandler,
  createStopSpawnHandler,
  type AnnounceColorName,
  type EmptyExtendOption,
} from './handlers/phase-a-room-handlers.ts'
export {
  createBoostAlvlHandler,
  createBoostChampRatioHandler,
  createBoostDensityHandler,
  createBoostDropRateHandler,
  createBoostGfHandler,
  createBoostMfHandler,
  createBoostMonDmgHandler,
  createBoostMonHpHandler,
  createBoostMonResHandler,
  createBoostMonSpdHandler,
  createBoostPlayersNHandler,
  createBoostRuneHandler,
  createBoostXpHandler,
} from './handlers/phase-b-boost-handlers.ts'
export {
  createAllGemsHandler,
  createAllRunesHandler,
  createAllSetHandler,
  createAllUniqueHandler,
  createCharmsJewelsHandler,
  createLootPinataHandler,
  createPotionFloodHandler,
  type LootPinataMultOption,
  type RunesPoolOption,
} from './handlers/phase-c-fun-loot-handlers.ts'
export {
  ALL_UNIQUE_PROMOTE_MAX_BATCH,
  DROP_BOSS_CLASS_ID_BY_KEY,
  POLYMORPH_CLASS_ID_BY_MOB,
  UBER_DIABLO_CLASS_ID_113C,
  createAllDiablosHandler,
  createAllUniqueMonHandler,
  createAuraChaosHandler,
  createDropBossHandler,
  createOneHpHandler,
  createPolymorphHandler,
  createSpawnDcloneHandler,
  type ChaosAuraOption,
  type DropBossKey,
  type DropBossOption,
  type PolymorphMobOption,
} from './handlers/phase-c-fun-monsters-handlers.ts'
export {
  EMOTE_ANNOUNCE_COLOR_CODE,
  EMOTE_ANNOUNCE_MAX_TEXT_LENGTH,
  EMOTE_ANNOUNCE_SOUND_CODE,
  FIREWORKS_SOUND_CODE,
  FIREWORKS_WAVE_DELAYS_FRAMES,
  TURBO_RESYNC_INTERVAL_TICKS,
  createEmoteAnnounceHandler,
  createFireworksHandler,
  createInfManaHandler,
  createPlayerAuraHandler,
  createSecretPortalHandler,
  createSlowMoHandler,
  createTurboHandler,
} from './handlers/phase-c-fun-world-handlers.ts'
export {
  createPresetCowFiestaHandler,
  createPresetDcloneHandler,
  createPresetHellGauntletHandler,
  createPresetLootPinataHandler,
  createPresetWeekendHandler,
} from './handlers/presets-handlers.ts'
