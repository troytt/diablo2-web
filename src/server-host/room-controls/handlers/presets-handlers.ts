/**
 * @file src/server-host/room-controls/handlers/presets-handlers.ts
 * Phase C One-Click Preset handlers (all 5 presets).
 *
 * Each preset applies its constituent sub-controls deterministically via
 * `ctx.applySubControl(...)` (inheriting `target`, `durationSec`, and `nowEpochMs`
 * with `autoBroadcast: false`) and emits a single unified preset broadcast.
 */

import { requireRoomControlSpec } from '../catalog.ts'
import type {
  RoomControlApplyInput,
  RoomControlHandler,
  RoomControlHandlerContext,
  RoomControlHandlerOutput,
  RoomControlId,
  RoomControlSubControlRequest,
  RoomControlSubControlResult,
} from '../types.ts'

function createPresetHandler(
  presetId: RoomControlId,
  steps: readonly RoomControlSubControlRequest[],
  broadcastText: string,
  broadcastColor = 0x04,
): RoomControlHandler {
  const spec = requireRoomControlSpec(presetId)

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const applied: string[] = []
      const subResults: RoomControlSubControlResult[] = []
      for (let i = 0; i < steps.length; i++) {
        const res = ctx.applySubControl(steps[i]!)
        applied.push(res.controlId)
        subResults.push(res)
      }
      return {
        active: false,
        metrics: {
          presetId,
          applied,
          appliedCount: applied.length,
          subResults,
        },
        broadcastMessage: input.autoBroadcast ? broadcastText : undefined,
        broadcastColor,
      }
    },
  }
}

export function createPresetWeekendHandler(): RoomControlHandler {
  return createPresetHandler(
    'preset_weekend',
    [
      { controlId: 'boost_xp', value: 2 },
      { controlId: 'boost_drop_rate', value: '2x' },
      { controlId: 'boost_mf', value: 100 },
    ],
    '[Sandbox] Preset activated: 2x Weekend (2x XP, 2x Drop Rate, +100% MF)!',
  )
}

export function createPresetCowFiestaHandler(): RoomControlHandler {
  return createPresetHandler(
    'preset_cow_fiesta',
    [
      { controlId: 'fun_all_cows', value: true },
      { controlId: 'boost_density', value: '3x' },
      { controlId: 'fun_gold_rain', value: true },
    ],
    '[Sandbox] Preset activated: Cow Fiesta (All Cows, 3x Density, Gold Rain)!',
  )
}

export function createPresetLootPinataHandler(): RoomControlHandler {
  return createPresetHandler(
    'preset_loot_pinata',
    [
      { controlId: 'fun_one_hp', value: true },
      { controlId: 'boost_density', value: '3x' },
      {
        controlId: 'fun_all_unique',
        value: true,
        opts: { allowDupes: false, ignoreTc: false },
      },
      { controlId: 'fun_inf_mana', value: true },
    ],
    '[Sandbox] Preset activated: Loot Pinata (1 HP Monsters, 3x Density, All Unique, Infinite Mana)!',
  )
}

export function createPresetHellGauntletHandler(): RoomControlHandler {
  return createPresetHandler(
    'preset_hell_gauntlet',
    [
      { controlId: 'boost_players_n', value: 8 },
      { controlId: 'boost_mon_dmg', value: 2 },
      { controlId: 'boost_mon_res', value: 25 },
      {
        controlId: 'fun_aura_chaos',
        value: true,
        opts: { aura: 'fanaticism' },
      },
    ],
    '[Sandbox] Preset activated: Hell Gauntlet (/players 8, 2x Monster DMG, +25% Monster Res, Fanaticism Aura Chaos)!',
  )
}

export function createPresetDcloneHandler(): RoomControlHandler {
  return createPresetHandler(
    'preset_dclone',
    [
      { controlId: 'fun_fireworks' },
      { controlId: 'fun_spawn_dclone' },
    ],
    'Diablo Walks the Earth.',
    0x04,
  )
}
