/**
 * @file src/server-host/room-controls/handlers/phase-c-fun-loot-handlers.ts
 * Phase C Fun: Loot & Drops handlers (7 controls; `fun_gold_rain` lives in its own module).
 *
 * Enforces mutual exclusion across:
 * - Drop Quality Override: `{ fun_all_unique, fun_all_set }`
 * - Drop Pool Override: `{ fun_all_runes, fun_all_gems, fun_charms_jewels }`
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  RoomControlError,
  type RoomControlApplyInput,
  type RoomControlDropPoolOverride,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerOutput,
} from '../types.ts'

export type RunesPoolOption = 'all' | 'midhigh'
export type LootPinataMultOption = '3x' | '5x' | '10x'

const LOOT_PINATA_MULT_BY_LABEL: ReadonlyMap<string, number> = new Map<string, number>([
  ['3x', 3],
  ['5x', 5],
  ['10x', 10],
])

function parseOptionalBooleanOpt(
  rawOpts: Readonly<Record<string, unknown>>,
  key: string,
  defaultValue: boolean,
  controlId: string,
): boolean {
  const raw = rawOpts[key]
  if (raw === undefined) return defaultValue
  if (typeof raw !== 'boolean') {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ${controlId} ${key} option: expected boolean.`,
      400,
    )
  }
  return raw
}

function parseRunesPoolOpt(rawOpts: Readonly<Record<string, unknown>>): RunesPoolOption {
  const raw = rawOpts.pool
  if (raw === undefined) return 'all'
  if (raw !== 'all' && raw !== 'midhigh') {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_all_runes pool option: ${String(raw)} (expected 'all' or 'midhigh').`,
      400,
    )
  }
  return raw
}

function parseLootPinataMultOpt(rawOpts: Readonly<Record<string, unknown>>): {
  readonly label: LootPinataMultOption
  readonly mult: number
} {
  const raw = rawOpts.mult
  if (raw === undefined) {
    return { label: '3x', mult: 3 }
  }
  if (typeof raw !== 'string') {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_loot_pinata mult option: ${String(raw)} (expected '3x', '5x', or '10x').`,
      400,
    )
  }
  const mult = LOOT_PINATA_MULT_BY_LABEL.get(raw)
  if (mult === undefined) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_loot_pinata mult option: '${raw}' (expected '3x', '5x', or '10x').`,
      400,
    )
  }
  return { label: raw as LootPinataMultOption, mult }
}

export function createAllUniqueHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_unique')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseOptionalBooleanOpt(input.opts, 'allowDupes', false, 'fun_all_unique')
      parseOptionalBooleanOpt(input.opts, 'ignoreTc', false, 'fun_all_unique')
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const allowDupes = parseOptionalBooleanOpt(input.opts, 'allowDupes', false, 'fun_all_unique')
      const ignoreTc = parseOptionalBooleanOpt(input.opts, 'ignoreTc', false, 'fun_all_unique')

      ctx.cancelPeer('fun_all_set')
      ctx.bridge.setKernelModifiers({
        forceDropQuality: 7,
        uniqueAllowDupes: allowDupes,
        uniqueIgnoreTc: ignoreTc,
      })

      return {
        active: true,
        storedValue: true,
        storedOpts: { allowDupes, ignoreTc },
        metrics: {
          forceDropQuality: 7,
          allowDupes,
          ignoreTc,
        },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] All Drops Unique enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({
        forceDropQuality: 0,
        uniqueAllowDupes: false,
        uniqueIgnoreTc: false,
      })
      return {
        active: false,
        metrics: { forceDropQuality: 0, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] All Drops Unique ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAllSetHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_set')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.cancelPeer('fun_all_unique')
      ctx.bridge.setKernelModifiers({
        forceDropQuality: 5,
        uniqueAllowDupes: false,
        uniqueIgnoreTc: false,
      })
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { forceDropQuality: 5 },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] All Drops Set enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ forceDropQuality: 0 })
      return {
        active: false,
        metrics: { forceDropQuality: 0, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] All Drops Set ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAllRunesHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_runes')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseRunesPoolOpt(input.opts)
    },

    precheck(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): void {
      if (!Boolean(input.value)) return
      if (!ctx.bridge.isExpansion) {
        throw new RoomControlError(
          'BAD_REQUEST',
          'fun_all_runes is only supported in Lord of Destruction (Expansion) games.',
          400,
          { controlId: 'fun_all_runes' },
        )
      }
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      if (!ctx.bridge.isExpansion) {
        throw new RoomControlError(
          'BAD_REQUEST',
          'fun_all_runes is only supported in Lord of Destruction (Expansion) games.',
          400,
          { controlId: 'fun_all_runes' },
        )
      }
      const pool = parseRunesPoolOpt(input.opts)
      ctx.cancelPeer('fun_all_gems')
      ctx.cancelPeer('fun_charms_jewels')
      const override: RoomControlDropPoolOverride =
        pool === 'midhigh' ? 'runes_midhigh' : 'runes_all'
      ctx.bridge.setKernelModifiers({ dropPoolOverride: override })
      return {
        active: true,
        storedValue: true,
        storedOpts: { pool },
        metrics: { pool, dropPoolOverride: override },
        broadcastMessage: input.autoBroadcast
          ? pool === 'midhigh'
            ? '[Sandbox] All Drops Runes (Mid-High Lem–Zod) enabled!'
            : '[Sandbox] All Drops Runes (All El–Zod) enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ dropPoolOverride: null })
      return {
        active: false,
        metrics: { dropPoolOverride: null, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] All Drops Runes ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAllGemsHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_gems')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseOptionalBooleanOpt(input.opts, 'perfectOnly', false, 'fun_all_gems')
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const perfectOnly = parseOptionalBooleanOpt(input.opts, 'perfectOnly', false, 'fun_all_gems')
      ctx.cancelPeer('fun_all_runes')
      ctx.cancelPeer('fun_charms_jewels')
      const override: RoomControlDropPoolOverride = perfectOnly ? 'gems_perfect' : 'gems_all'
      ctx.bridge.setKernelModifiers({ dropPoolOverride: override })
      return {
        active: true,
        storedValue: true,
        storedOpts: { perfectOnly },
        metrics: { perfectOnly, dropPoolOverride: override },
        broadcastMessage: input.autoBroadcast
          ? perfectOnly
            ? '[Sandbox] All Drops Gems (Perfect Only) enabled!'
            : '[Sandbox] All Drops Gems enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ dropPoolOverride: null })
      return {
        active: false,
        metrics: { dropPoolOverride: null, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] All Drops Gems ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createCharmsJewelsHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_charms_jewels')

  return {
    spec,

    precheck(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): void {
      if (!Boolean(input.value)) return
      if (!ctx.bridge.isExpansion) {
        throw new RoomControlError(
          'BAD_REQUEST',
          'fun_charms_jewels is only supported in Lord of Destruction (Expansion) games.',
          400,
          { controlId: 'fun_charms_jewels' },
        )
      }
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      if (!ctx.bridge.isExpansion) {
        throw new RoomControlError(
          'BAD_REQUEST',
          'fun_charms_jewels is only supported in Lord of Destruction (Expansion) games.',
          400,
          { controlId: 'fun_charms_jewels' },
        )
      }
      ctx.cancelPeer('fun_all_runes')
      ctx.cancelPeer('fun_all_gems')
      ctx.bridge.setKernelModifiers({ dropPoolOverride: 'charms_jewels' })
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { dropPoolOverride: 'charms_jewels' },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Charms & Jewels Only drops enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ dropPoolOverride: null })
      return {
        active: false,
        metrics: { dropPoolOverride: null, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Charms & Jewels Only drops ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createPotionFloodHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_potion_flood')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ potionFlood: true })
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { potionFlood: true },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Potion & Scroll Flood enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ potionFlood: false })
      return {
        active: false,
        metrics: { potionFlood: false, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Potion & Scroll Flood ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createLootPinataHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_loot_pinata')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseLootPinataMultOpt(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const { label, mult } = parseLootPinataMultOpt(input.opts)
      ctx.bridge.setKernelModifiers({ lootPinataMult: mult })
      return {
        active: true,
        storedValue: true,
        storedOpts: { mult: label },
        metrics: { mult: label, lootPinataMult: mult },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Loot Pinata (${label}) enabled!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ lootPinataMult: 1 })
      return {
        active: false,
        metrics: { mult: '1x', lootPinataMult: 1, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Loot Pinata ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
