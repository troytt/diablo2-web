/**
 * @file src/server-host/room-controls/handlers/register-all.ts
 * Central handler registration hook for `createDefaultRoomControlRegistry()`.
 *
 * `ctrl_reset_all` is handled natively by `RoomControlController`; all other 54 controls
 * in the 55-control catalog register their handler factories here.
 */

import type { RoomControlRegistrar } from '../types.ts'
import { createAllCowsHandler } from './all-cows-handler.ts'
import { createGoldRainHandler } from './gold-rain-handler.ts'
import { createKillAllHandler } from './kill-all-handler.ts'
import { createPauseHandler } from './pause-handler.ts'
import {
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
} from './phase-a-room-handlers.ts'
import {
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
} from './phase-b-boost-handlers.ts'
import {
  createAllGemsHandler,
  createAllRunesHandler,
  createAllSetHandler,
  createAllUniqueHandler,
  createCharmsJewelsHandler,
  createLootPinataHandler,
  createPotionFloodHandler,
} from './phase-c-fun-loot-handlers.ts'
import {
  createAllDiablosHandler,
  createAllUniqueMonHandler,
  createAuraChaosHandler,
  createDropBossHandler,
  createOneHpHandler,
  createPolymorphHandler,
  createSpawnDcloneHandler,
} from './phase-c-fun-monsters-handlers.ts'
import {
  createEmoteAnnounceHandler,
  createFireworksHandler,
  createInfManaHandler,
  createPlayerAuraHandler,
  createSecretPortalHandler,
  createSlowMoHandler,
  createTurboHandler,
} from './phase-c-fun-world-handlers.ts'
import {
  createPresetCowFiestaHandler,
  createPresetDcloneHandler,
  createPresetHellGauntletHandler,
  createPresetLootPinataHandler,
  createPresetWeekendHandler,
} from './presets-handlers.ts'

export function registerAllRoomControlHandlers<T extends RoomControlRegistrar>(registry: T): T {
  // ── 5 Presets ────────────────────────────────────────────────────────────
  registry.register('preset_weekend', createPresetWeekendHandler)
  registry.register('preset_cow_fiesta', createPresetCowFiestaHandler)
  registry.register('preset_loot_pinata', createPresetLootPinataHandler)
  registry.register('preset_hell_gauntlet', createPresetHellGauntletHandler)
  registry.register('preset_dclone', createPresetDcloneHandler)

  // ── 13 Room Controls (+ native ctrl_reset_all = 14) ──────────────────────
  registry.register('ctrl_pause', createPauseHandler)
  registry.register('ctrl_stop_spawn', createStopSpawnHandler)
  registry.register('ctrl_lock_room', createLockRoomHandler)
  registry.register('ctrl_max_players', createMaxPlayersHandler)
  registry.register('ctrl_disable_pvp', createDisablePvpHandler)
  registry.register('ctrl_disable_loot', createDisableLootHandler)
  registry.register('ctrl_god_mode', createGodModeHandler)
  registry.register('ctrl_force_save', createForceSaveHandler)
  registry.register('ctrl_recall_town', createRecallTownHandler)
  registry.register('ctrl_kill_all', createKillAllHandler)
  registry.register('ctrl_clear_ground', createClearGroundHandler)
  registry.register('ctrl_extend_empty', createExtendEmptyHandler)
  registry.register('ctrl_announce', createAnnounceHandler)

  // ── 13 Boosts & Multipliers ──────────────────────────────────────────────
  registry.register('boost_players_n', createBoostPlayersNHandler)
  registry.register('boost_drop_rate', createBoostDropRateHandler)
  registry.register('boost_mf', createBoostMfHandler)
  registry.register('boost_xp', createBoostXpHandler)
  registry.register('boost_gf', createBoostGfHandler)
  registry.register('boost_rune', createBoostRuneHandler)
  registry.register('boost_density', createBoostDensityHandler)
  registry.register('boost_champ_ratio', createBoostChampRatioHandler)
  registry.register('boost_mon_hp', createBoostMonHpHandler)
  registry.register('boost_mon_dmg', createBoostMonDmgHandler)
  registry.register('boost_mon_spd', createBoostMonSpdHandler)
  registry.register('boost_mon_res', createBoostMonResHandler)
  registry.register('boost_alvl', createBoostAlvlHandler)

  // ── 8 Fun: Loot & Drops ──────────────────────────────────────────────────
  registry.register('fun_gold_rain', createGoldRainHandler)
  registry.register('fun_all_unique', createAllUniqueHandler)
  registry.register('fun_all_set', createAllSetHandler)
  registry.register('fun_all_runes', createAllRunesHandler)
  registry.register('fun_all_gems', createAllGemsHandler)
  registry.register('fun_charms_jewels', createCharmsJewelsHandler)
  registry.register('fun_potion_flood', createPotionFloodHandler)
  registry.register('fun_loot_pinata', createLootPinataHandler)

  // ── 8 Fun: Monsters & Bosses ─────────────────────────────────────────────
  registry.register('fun_all_cows', createAllCowsHandler)
  registry.register('fun_polymorph', createPolymorphHandler)
  registry.register('fun_all_diablos', createAllDiablosHandler)
  registry.register('fun_spawn_dclone', createSpawnDcloneHandler)
  registry.register('fun_drop_boss', createDropBossHandler)
  registry.register('fun_aura_chaos', createAuraChaosHandler)
  registry.register('fun_all_unique_mon', createAllUniqueMonHandler)
  registry.register('fun_one_hp', createOneHpHandler)

  // ── 7 Fun: Player & World ────────────────────────────────────────────────
  registry.register('fun_turbo', createTurboHandler)
  registry.register('fun_inf_mana', createInfManaHandler)
  registry.register('fun_player_aura', createPlayerAuraHandler)
  registry.register('fun_slowmo', createSlowMoHandler)
  registry.register('fun_fireworks', createFireworksHandler)
  registry.register('fun_secret_portal', createSecretPortalHandler)
  registry.register('fun_emote_announce', createEmoteAnnounceHandler)

  return registry
}
