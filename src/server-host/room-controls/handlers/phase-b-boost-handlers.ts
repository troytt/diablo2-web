/**
 * @file src/server-host/room-controls/handlers/phase-b-boost-handlers.ts
 * Phase B Boosts & Multipliers handlers (all 13 timed sandbox controls).
 * Resetting any boost back to its default value cleanly reverts and deactivates it.
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  RoomControlError,
  type RoomControlApplyInput,
  type RoomControlDropRateMode,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerOutput,
  type RoomControlValue,
} from '../types.ts'

const DROP_RATE_MODES: ReadonlySet<string> = new Set<string>([
  '1x',
  '2x',
  '3x',
  '5x',
  '10x',
  '0-NoDrop',
])

const RUNE_MULT_BY_LABEL: ReadonlyMap<string, number> = new Map<string, number>([
  ['1x', 1],
  ['2x', 2],
  ['5x', 5],
  ['10x', 10],
])

const DENSITY_MULT_BY_LABEL: ReadonlyMap<string, number> = new Map<string, number>([
  ['0.5x', 0.5],
  ['1x', 1],
  ['2x', 2],
  ['3x', 3],
  ['5x', 5],
])

const CHAMP_RATIO_MULT_BY_LABEL: ReadonlyMap<string, number> = new Map<string, number>([
  ['1x', 1],
  ['2x', 2],
  ['3x', 3],
  ['5x', 5],
])

function normalizeCanonicalTarget(target: string): string {
  const trimmed = target.trim().toLowerCase()
  return trimmed.length === 0 || trimmed === 'all' ? 'all' : trimmed
}

function parseBoundedNumber(
  value: RoomControlValue,
  min: number,
  max: number,
  controlId: string,
  integerOnly: boolean,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ${controlId} value: ${String(value)} (expected ${integerOnly ? 'integer' : 'number'} in [${min}, ${max}]).`,
      400,
    )
  }
  if (integerOnly && !Number.isInteger(value)) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ${controlId} value: ${String(value)} (expected integer in [${min}, ${max}]).`,
      400,
    )
  }
  return value
}

function parseDropRateMode(value: RoomControlValue): RoomControlDropRateMode {
  if (typeof value !== 'string' || !DROP_RATE_MODES.has(value)) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid boost_drop_rate value: ${String(value)} (expected '1x', '2x', '3x', '5x', '10x', or '0-NoDrop').`,
      400,
    )
  }
  return value as RoomControlDropRateMode
}

function parseSelectMultiplier(
  value: RoomControlValue,
  table: ReadonlyMap<string, number>,
  controlId: string,
): { readonly label: string; readonly mult: number } {
  if (typeof value !== 'string') {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ${controlId} value: ${String(value)} (expected string option).`,
      400,
    )
  }
  const mult = table.get(value)
  if (mult === undefined) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ${controlId} option: '${value}'.`,
      400,
    )
  }
  return { label: value, mult }
}

function parseAlvlAll85Opt(rawOpts: Readonly<Record<string, unknown>>): boolean {
  const raw = rawOpts.all85
  if (raw === undefined) return false
  if (typeof raw !== 'boolean') {
    throw new RoomControlError(
      'BAD_REQUEST',
      'Invalid boost_alvl all85 option: expected boolean.',
      400,
    )
  }
  return raw
}

export function createBoostPlayersNHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_players_n')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 1, 8, 'boost_players_n', true)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const playersN = parseBoundedNumber(input.value, 1, 8, 'boost_players_n', true)
      if (playersN === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ simulatedPlayers: playersN })
      return {
        active: true,
        storedValue: playersN,
        storedOpts: {},
        metrics: { simulatedPlayers: playersN },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Simulated player count set to /players ${playersN}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ simulatedPlayers: 0 })
      return {
        active: false,
        metrics: { simulatedPlayers: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Simulated player count restored to normal.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostDropRateHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_drop_rate')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseDropRateMode(input.value)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const mode = parseDropRateMode(input.value)
      if (mode === '1x') {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ dropRateMode: mode })
      return {
        active: true,
        storedValue: mode,
        storedOpts: {},
        metrics: { dropRateMode: mode },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Drop Rate set to ${mode}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ dropRateMode: '1x' })
      return {
        active: false,
        metrics: { dropRateMode: '1x', reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Drop Rate restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostMfHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_mf')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 0, 1000, 'boost_mf', true)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const bonusMf = parseBoundedNumber(input.value, 0, 1000, 'boost_mf', true)
      if (bonusMf === 0) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const bonusMfTarget = normalizeCanonicalTarget(input.target)
      ctx.bridge.setKernelModifiers({ bonusMf, bonusMfTarget })
      return {
        active: true,
        storedValue: bonusMf,
        storedOpts: {},
        metrics: { bonusMf, target: bonusMfTarget },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Bonus Magic Find set to +${bonusMf}%.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ bonusMf: 0, bonusMfTarget: 'all' })
      return {
        active: false,
        metrics: { bonusMf: 0, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Bonus Magic Find ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostXpHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_xp')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 0.5, 10, 'boost_xp', false)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const xpMult = parseBoundedNumber(input.value, 0.5, 10, 'boost_xp', false)
      if (xpMult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const xpTarget = normalizeCanonicalTarget(input.target)
      ctx.bridge.setKernelModifiers({ xpMult, xpTarget })
      return {
        active: true,
        storedValue: xpMult,
        storedOpts: {},
        metrics: { xpMult, target: xpTarget },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Experience multiplier set to ${xpMult}x.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ xpMult: 1, xpTarget: 'all' })
      return {
        active: false,
        metrics: { xpMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Experience multiplier restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostGfHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_gf')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 1, 20, 'boost_gf', true)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const gfMult = parseBoundedNumber(input.value, 1, 20, 'boost_gf', true)
      if (gfMult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const gfTarget = normalizeCanonicalTarget(input.target)
      ctx.bridge.setKernelModifiers({ gfMult, gfTarget })
      return {
        active: true,
        storedValue: gfMult,
        storedOpts: {},
        metrics: { gfMult, target: gfTarget },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Gold Find multiplier set to ${gfMult}x.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ gfMult: 1, gfTarget: 'all' })
      return {
        active: false,
        metrics: { gfMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Gold Find multiplier restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostRuneHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_rune')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseSelectMultiplier(input.value, RUNE_MULT_BY_LABEL, 'boost_rune')
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const { label, mult } = parseSelectMultiplier(input.value, RUNE_MULT_BY_LABEL, 'boost_rune')
      if (mult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ runeWeightMult: mult })
      return {
        active: true,
        storedValue: label,
        storedOpts: {},
        metrics: { label, runeWeightMult: mult },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Rune Drop Rate boosted to ${label}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ runeWeightMult: 1 })
      return {
        active: false,
        metrics: { label: '1x', runeWeightMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Rune Drop Rate restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostDensityHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_density')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseSelectMultiplier(input.value, DENSITY_MULT_BY_LABEL, 'boost_density')
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const { label, mult } = parseSelectMultiplier(
        input.value,
        DENSITY_MULT_BY_LABEL,
        'boost_density',
      )
      if (mult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ densityMult: mult })
      return {
        active: true,
        storedValue: label,
        storedOpts: {},
        metrics: { label, densityMult: mult },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Monster Density set to ${label}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ densityMult: 1 })
      return {
        active: false,
        metrics: { label: '1x', densityMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Monster Density restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostChampRatioHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_champ_ratio')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseSelectMultiplier(input.value, CHAMP_RATIO_MULT_BY_LABEL, 'boost_champ_ratio')
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const { label, mult } = parseSelectMultiplier(
        input.value,
        CHAMP_RATIO_MULT_BY_LABEL,
        'boost_champ_ratio',
      )
      if (mult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ champRatioMult: mult })
      return {
        active: true,
        storedValue: label,
        storedOpts: {},
        metrics: { label, champRatioMult: mult },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Champion & Unique ratio boosted to ${label}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ champRatioMult: 1 })
      return {
        active: false,
        metrics: { label: '1x', champRatioMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Champion & Unique ratio restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostMonHpHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_mon_hp')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 0.5, 10, 'boost_mon_hp', false)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const monHpMult = parseBoundedNumber(input.value, 0.5, 10, 'boost_mon_hp', false)
      if (monHpMult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ monHpMult })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterHp()
      return {
        active: true,
        storedValue: monHpMult,
        storedOpts: {},
        metrics: { monHpMult, updatedLiveMonsters },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Monster HP multiplier set to ${monHpMult}x (${updatedLiveMonsters} live monster(s) updated).`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ monHpMult: 1 })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterHp()
      return {
        active: false,
        metrics: { monHpMult: 1, updatedLiveMonsters, reason },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] Monster HP multiplier restored to 1x (${updatedLiveMonsters} live monster(s) updated).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostMonDmgHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_mon_dmg')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 0.5, 5, 'boost_mon_dmg', false)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const monDmgMult = parseBoundedNumber(input.value, 0.5, 5, 'boost_mon_dmg', false)
      if (monDmgMult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ monDmgMult })
      return {
        active: true,
        storedValue: monDmgMult,
        storedOpts: {},
        metrics: { monDmgMult },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Monster Damage multiplier set to ${monDmgMult}x.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ monDmgMult: 1 })
      return {
        active: false,
        metrics: { monDmgMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Monster Damage multiplier restored to 1x.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostMonSpdHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_mon_spd')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 0.5, 2, 'boost_mon_spd', false)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const monSpdMult = parseBoundedNumber(input.value, 0.5, 2, 'boost_mon_spd', false)
      if (monSpdMult === 1) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ monSpdMult })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterSpeed()
      return {
        active: true,
        storedValue: monSpdMult,
        storedOpts: {},
        metrics: { monSpdMult, updatedLiveMonsters },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Monster Speed multiplier set to ${monSpdMult.toFixed(1)}x (${updatedLiveMonsters} live monster(s) updated).`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ monSpdMult: 1 })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterSpeed()
      return {
        active: false,
        metrics: { monSpdMult: 1, updatedLiveMonsters, reason },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] Monster Speed multiplier restored to 1.0x (${updatedLiveMonsters} live monster(s) updated).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostMonResHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_mon_res')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, -50, 75, 'boost_mon_res', true)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const monResDelta = parseBoundedNumber(input.value, -50, 75, 'boost_mon_res', true)
      if (monResDelta === 0) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ monResDelta })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterResist()
      const sign = monResDelta > 0 ? '+' : ''
      return {
        active: true,
        storedValue: monResDelta,
        storedOpts: {},
        metrics: { monResDelta, updatedLiveMonsters },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Monster Resistances adjusted by ${sign}${monResDelta}% (${updatedLiveMonsters} live monster(s) updated).`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ monResDelta: 0 })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterResist()
      return {
        active: false,
        metrics: { monResDelta: 0, updatedLiveMonsters, reason },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] Monster Resistances restored to baseline (${updatedLiveMonsters} live monster(s) updated).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createBoostAlvlHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('boost_alvl')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseBoundedNumber(input.value, 0, 15, 'boost_alvl', true)
      parseAlvlAll85Opt(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const alvlBonus = parseBoundedNumber(input.value, 0, 15, 'boost_alvl', true)
      const allAreas85 = parseAlvlAll85Opt(input.opts)
      if (alvlBonus === 0 && !allAreas85) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ alvlBonus, allAreas85 })
      return {
        active: true,
        storedValue: alvlBonus,
        storedOpts: { all85: allAreas85 },
        metrics: { alvlBonus, allAreas85, all85: allAreas85 },
        broadcastMessage: input.autoBroadcast
          ? allAreas85 && alvlBonus > 0
            ? `[Sandbox] Area Level set to min 85 (+${alvlBonus} bonus).`
            : allAreas85
              ? '[Sandbox] All areas raised to minimum Area Level 85.'
              : `[Sandbox] Area Level bonus set to +${alvlBonus}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ alvlBonus: 0, allAreas85: false })
      return {
        active: false,
        metrics: { alvlBonus: 0, allAreas85: false, all85: false, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Area Level bonus ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
