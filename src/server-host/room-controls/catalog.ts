/**
 * @file src/server-host/room-controls/catalog.ts
 * Declarative 55-control catalog matching `realm-server/admin/admin-ui.html` and Issue #2201.
 *
 * Adding future Phase A/B/C controls or presets only requires flipping `implemented: true`
 * and registering the handler factory in `createDefaultRoomControlRegistry()`.
 */

import type { RoomControlId, RoomControlSpec } from './types.ts'

export const ROOM_CONTROL_CATALOG: readonly RoomControlSpec[] = [
  // ── 5 Presets ────────────────────────────────────────────────────────────
  { id: 'preset_weekend', category: 'preset', kind: 'preset', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'preset_cow_fiesta', category: 'preset', kind: 'preset', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'preset_loot_pinata', category: 'preset', kind: 'preset', tier: 'red', timed: true, requiresSandbox: true, highRisk: true, implemented: false },
  { id: 'preset_hell_gauntlet', category: 'preset', kind: 'preset', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'preset_dclone', category: 'preset', kind: 'preset', tier: 'red', timed: false, requiresSandbox: true, highRisk: true, implemented: false },

  // ── 14 Room Controls ─────────────────────────────────────────────────────
  { id: 'ctrl_pause', category: 'control', kind: 'toggle', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: true },
  { id: 'ctrl_stop_spawn', category: 'control', kind: 'toggle', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_lock_room', category: 'control', kind: 'toggle', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_max_players', category: 'control', kind: 'slider', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_disable_pvp', category: 'control', kind: 'toggle', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_disable_loot', category: 'control', kind: 'toggle', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_god_mode', category: 'control', kind: 'toggle', tier: 'blue', timed: false, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'ctrl_force_save', category: 'control', kind: 'button', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_recall_town', category: 'control', kind: 'button', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_kill_all', category: 'control', kind: 'button', tier: 'red', timed: false, requiresSandbox: true, highRisk: true, implemented: true },
  { id: 'ctrl_clear_ground', category: 'control', kind: 'button', tier: 'red', timed: false, requiresSandbox: false, highRisk: true, implemented: false },
  { id: 'ctrl_extend_empty', category: 'control', kind: 'button', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_announce', category: 'control', kind: 'button', tier: 'blue', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'ctrl_reset_all', category: 'control', kind: 'button', tier: 'red', timed: false, requiresSandbox: false, highRisk: true, implemented: true },

  // ── 13 Boosts & Multipliers ──────────────────────────────────────────────
  { id: 'boost_players_n', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'boost_drop_rate', category: 'boost', kind: 'select', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_mf', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_xp', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_gf', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_rune', category: 'boost', kind: 'select', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_density', category: 'boost', kind: 'select', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_champ_ratio', category: 'boost', kind: 'select', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_mon_hp', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_mon_dmg', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_mon_spd', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_mon_res', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'boost_alvl', category: 'boost', kind: 'slider', tier: 'green', timed: true, requiresSandbox: true, highRisk: false, implemented: false },

  // ── 8 Fun: Loot & Drops ──────────────────────────────────────────────────
  { id: 'fun_gold_rain', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: true },
  { id: 'fun_all_unique', category: 'fun_loot', kind: 'toggle', tier: 'red', timed: true, requiresSandbox: true, highRisk: true, implemented: false },
  { id: 'fun_all_set', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_all_runes', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_all_gems', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_charms_jewels', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_potion_flood', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_loot_pinata', category: 'fun_loot', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },

  // ── 8 Fun: Monsters & Bosses ─────────────────────────────────────────────
  { id: 'fun_all_cows', category: 'fun_monsters', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: true },
  { id: 'fun_polymorph', category: 'fun_monsters', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_all_diablos', category: 'fun_monsters', kind: 'toggle', tier: 'red', timed: true, requiresSandbox: true, highRisk: true, implemented: false },
  { id: 'fun_spawn_dclone', category: 'fun_monsters', kind: 'button', tier: 'red', timed: false, requiresSandbox: true, highRisk: true, implemented: false },
  { id: 'fun_drop_boss', category: 'fun_monsters', kind: 'button', tier: 'red', timed: false, requiresSandbox: true, highRisk: true, implemented: false },
  { id: 'fun_aura_chaos', category: 'fun_monsters', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_all_unique_mon', category: 'fun_monsters', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_one_hp', category: 'fun_monsters', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },

  // ── 7 Fun: Player & World ────────────────────────────────────────────────
  { id: 'fun_turbo', category: 'fun_world', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_inf_mana', category: 'fun_world', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_player_aura', category: 'fun_world', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_slowmo', category: 'fun_world', kind: 'toggle', tier: 'purple', timed: true, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_fireworks', category: 'fun_world', kind: 'button', tier: 'purple', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
  { id: 'fun_secret_portal', category: 'fun_world', kind: 'button', tier: 'purple', timed: false, requiresSandbox: true, highRisk: false, implemented: false },
  { id: 'fun_emote_announce', category: 'fun_world', kind: 'button', tier: 'purple', timed: false, requiresSandbox: false, highRisk: false, implemented: false },
] as const

export const ROOM_CONTROL_SPEC_BY_ID: ReadonlyMap<string, RoomControlSpec> = new Map(
  ROOM_CONTROL_CATALOG.map((spec) => [spec.id, spec]),
)

export function getRoomControlSpec(controlId: string): RoomControlSpec | undefined {
  return ROOM_CONTROL_SPEC_BY_ID.get(controlId)
}

export function requireRoomControlSpec(controlId: RoomControlId): RoomControlSpec {
  const spec = ROOM_CONTROL_SPEC_BY_ID.get(controlId)
  if (spec === undefined) {
    throw new Error(`Missing catalog entry for room control: ${controlId}`)
  }
  return spec
}
