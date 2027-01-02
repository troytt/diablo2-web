/**
 * @file src/server-host/room-controls/handlers/phase-a-room-handlers.ts
 * Phase A room-control handlers (11 controls; `ctrl_pause` and `ctrl_kill_all` live in
 * their own modules and `ctrl_reset_all` is native to `RoomControlController`).
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  RoomControlError,
  type ActiveRoomModifierState,
  type RoomControlApplyInput,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerOutput,
  type RoomControlValue,
} from '../types.ts'

export const ANNOUNCE_REPEAT_INTERVAL_FRAMES = 750
export const ANNOUNCE_MAX_TEXT_LENGTH = 200
export const EMPTY_EXTEND_MAX_CAP_MS = 86_400_000

export type AnnounceColorName = 'gold' | 'red' | 'green' | 'orange' | 'purple'
export type EmptyExtendOption = '+10m' | '+30m' | '+1h' | 'keep'

const ANNOUNCE_COLOR_CODE_BY_NAME: ReadonlyMap<string, number> = new Map<string, number>([
  ['gold', 0x04],
  ['red', 0x01],
  ['green', 0x02],
  ['orange', 0x08],
  ['purple', 0x0b],
])

const EMPTY_EXTEND_DELTA_MS: ReadonlyMap<string, number> = new Map<string, number>([
  ['+10m', 10 * 60 * 1000],
  ['+30m', 30 * 60 * 1000],
  ['+1h', 60 * 60 * 1000],
])

function normalizeCanonicalTarget(target: string): string {
  const trimmed = target.trim().toLowerCase()
  return trimmed.length === 0 || trimmed === 'all' ? 'all' : trimmed
}

function resolveOptionalTargetCharName(target: string): string | null {
  const trimmed = target.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'all') return null
  return trimmed
}

function stripAsciiControlChars(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) continue
    out += raw[i]!
  }
  return out
}

function parseMaxPlayersValue(value: RoomControlValue): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 8
  ) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ctrl_max_players value: ${String(value)} (expected integer in [1, 8]).`,
      400,
    )
  }
  return value
}

function parseKeepValuableOpt(rawOpts: Readonly<Record<string, unknown>>): boolean {
  const raw = rawOpts.keepValuable
  if (raw === undefined) return true
  if (typeof raw !== 'boolean') {
    throw new RoomControlError(
      'BAD_REQUEST',
      'Invalid ctrl_clear_ground keepValuable option: expected boolean.',
      400,
    )
  }
  return raw
}

function parseExtendEmptyOpt(input: RoomControlApplyInput): EmptyExtendOption {
  const raw =
    input.opts.extend !== undefined
      ? input.opts.extend
      : typeof input.value === 'string'
        ? input.value
        : '+10m'
  if (
    raw !== '+10m' &&
    raw !== '+30m' &&
    raw !== '+1h' &&
    raw !== 'keep'
  ) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid ctrl_extend_empty extend option: ${String(raw)} (expected '+10m', '+30m', '+1h', or 'keep').`,
      400,
    )
  }
  return raw
}

function parseAnnounceOpts(rawOpts: Readonly<Record<string, unknown>>): {
  readonly text: string
  readonly colorName: AnnounceColorName
  readonly colorCode: number
  readonly repeat: boolean
} {
  const rawText = rawOpts.text
  if (typeof rawText !== 'string') {
    throw new RoomControlError(
      'BAD_REQUEST',
      'ctrl_announce requires opts.text as a non-empty string.',
      400,
    )
  }
  const sanitized = stripAsciiControlChars(rawText).trim()
  if (sanitized.length === 0 || sanitized.length > ANNOUNCE_MAX_TEXT_LENGTH) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `ctrl_announce text must be 1..${ANNOUNCE_MAX_TEXT_LENGTH} printable characters.`,
      400,
    )
  }

  let colorName: AnnounceColorName = 'gold'
  const rawColor = rawOpts.color
  if (rawColor !== undefined) {
    if (typeof rawColor !== 'string' || !ANNOUNCE_COLOR_CODE_BY_NAME.has(rawColor)) {
      throw new RoomControlError(
        'BAD_REQUEST',
        `Invalid ctrl_announce color: ${String(rawColor)} (expected 'gold', 'red', 'green', 'orange', or 'purple').`,
        400,
      )
    }
    colorName = rawColor as AnnounceColorName
  }
  const colorCode = ANNOUNCE_COLOR_CODE_BY_NAME.get(colorName)!

  let repeat = false
  const rawRepeat = rawOpts.repeat
  if (rawRepeat !== undefined) {
    if (typeof rawRepeat !== 'boolean') {
      throw new RoomControlError(
        'BAD_REQUEST',
        'Invalid ctrl_announce repeat option: expected boolean.',
        400,
      )
    }
    repeat = rawRepeat
  }

  return { text: sanitized, colorName, colorCode, repeat }
}

function sendChatToTarget(
  ctx: RoomControlHandlerContext,
  target: string,
  text: string,
  colorCode: number,
): number {
  const targetCharName = resolveOptionalTargetCharName(target)
  if (targetCharName === null) {
    return ctx.bridge.sendSystemChatMessage('all', text, {
      chatType: 0x04,
      color: colorCode,
      senderName: '',
    })
  }
  const needle = targetCharName.toLowerCase()
  const players = ctx.bridge.listLivePlayersForAdmin()
  let recipients = 0
  for (let i = 0; i < players.length; i++) {
    const p = players[i]!
    if (p.charName.toLowerCase() !== needle) continue
    recipients += ctx.bridge.sendSystemChatMessage(p.clientId, text, {
      chatType: 0x04,
      color: colorCode,
      senderName: '',
    })
  }
  return recipients
}

export function createStopSpawnHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_stop_spawn')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ stopSpawn: true })
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { stopSpawn: true },
        broadcastMessage: input.autoBroadcast
          ? '[Admin] New monster spawning paused by administrator.'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ stopSpawn: false })
      return {
        active: false,
        metrics: { stopSpawn: false, reason },
        broadcastMessage: autoBroadcast
          ? '[Admin] Monster spawning resumed.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createLockRoomHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_lock_room')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.setLocked(true)
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { locked: true },
        broadcastMessage: input.autoBroadcast
          ? '[Admin] Room locked (new joins blocked).'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      const wasLocked = ctx.isLocked()
      ctx.setLocked(false)
      return {
        active: false,
        metrics: { locked: false, wasLocked, reason },
        broadcastMessage:
          autoBroadcast && wasLocked
            ? '[Admin] Room unlocked.'
            : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createMaxPlayersHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_max_players')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseMaxPlayersValue(input.value)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const nextMax = parseMaxPlayersValue(input.value)
      const initialMax = ctx.getInitialMaxPlayers()
      ctx.setMaxPlayers(nextMax)
      const isActive = nextMax !== initialMax
      return {
        active: isActive,
        storedValue: nextMax,
        storedOpts: {},
        metrics: {
          maxPlayers: nextMax,
          initialMaxPlayers: initialMax,
        },
        broadcastMessage: input.autoBroadcast
          ? isActive
            ? `[Admin] Room max players set to ${nextMax}.`
            : `[Admin] Room max players restored to ${nextMax}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      const initialMax = ctx.getInitialMaxPlayers()
      ctx.setMaxPlayers(initialMax)
      return {
        active: false,
        metrics: {
          maxPlayers: initialMax,
          initialMaxPlayers: initialMax,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? `[Admin] Room max players restored to ${initialMax}.`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createDisablePvpHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_disable_pvp')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ disablePvp: true })
      const clearedHostilePairs = ctx.bridge.clearAllHostility()
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          disablePvp: true,
          clearedHostilePairs,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Admin] PvP disabled (${clearedHostilePairs} hostile pair(s) cleared).`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ disablePvp: false })
      return {
        active: false,
        metrics: { disablePvp: false, reason },
        broadcastMessage: autoBroadcast
          ? '[Admin] PvP hostility re-enabled.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createDisableLootHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_disable_loot')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ disableLoot: true })
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { disableLoot: true },
        broadcastMessage: input.autoBroadcast
          ? '[Admin] Ground item pickup disabled.'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ disableLoot: false })
      return {
        active: false,
        metrics: { disableLoot: false, reason },
        broadcastMessage: autoBroadcast
          ? '[Admin] Ground item pickup re-enabled.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createGodModeHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_god_mode')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const godModeTarget = normalizeCanonicalTarget(input.target)
      ctx.bridge.setKernelModifiers({
        godMode: true,
        godModeTarget,
      })
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          godMode: true,
          target: godModeTarget,
        },
        broadcastMessage: input.autoBroadcast
          ? godModeTarget === 'all'
            ? '[Sandbox] God Mode enabled for all players.'
            : `[Sandbox] God Mode enabled for ${input.target}.`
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
        godMode: false,
        godModeTarget: 'all',
      })
      return {
        active: false,
        metrics: { godMode: false, reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] God Mode disabled.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createForceSaveHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_force_save')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const res = ctx.forceSaveAllPlayers()
      return {
        active: false,
        metrics: {
          savedCount: res.savedCount,
          skippedSandbox: res.skippedSandbox,
        },
        broadcastMessage: input.autoBroadcast
          ? res.skippedSandbox
            ? '[Sandbox] Force save skipped: character saves are disabled in Sandbox Mode.'
            : `[Admin] Force-saved ${res.savedCount} character(s).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createRecallTownHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_recall_town')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const targetCharName = resolveOptionalTargetCharName(input.target)
      const res = ctx.bridge.recallPlayersToTown(targetCharName)
      return {
        active: false,
        metrics: {
          recalledCount: res.recalledCount,
          alreadyInTownCount: res.alreadyInTownCount,
          failedCount: res.failedCount,
          target: input.target,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Admin] Recalled ${res.recalledCount} player(s) to town.`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createClearGroundHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_clear_ground')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseKeepValuableOpt(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const keepValuable = parseKeepValuableOpt(input.opts)
      const res = ctx.bridge.clearGroundItems(keepValuable)
      return {
        active: false,
        metrics: {
          clearedCount: res.clearedCount,
          keptCount: res.keptCount,
          keepValuable,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Admin] Cleared ${res.clearedCount} ground item(s) (${res.keptCount} kept).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createExtendEmptyHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_extend_empty')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseExtendEmptyOpt(input)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const extend = parseExtendEmptyOpt(input)
      if (extend === 'keep') {
        ctx.setEmptyLifetime(null, true)
        return {
          active: true,
          storedValue: 'keep',
          storedOpts: { extend: 'keep' },
          metrics: {
            extend: 'keep',
            keepEmptyAlive: true,
            extendedUntilMs: null,
          },
          broadcastMessage: input.autoBroadcast
            ? '[Admin] Empty room auto-reclaim disabled (keep alive).'
            : undefined,
          broadcastColor: 0x04,
        }
      }

      const deltaMs = EMPTY_EXTEND_DELTA_MS.get(extend)!
      const currentUntil = ctx.getEmptyExtendedUntilMs() ?? 0
      const baseMs = Math.max(input.nowEpochMs, currentUntil)
      const cappedUntil = Math.min(
        input.nowEpochMs + EMPTY_EXTEND_MAX_CAP_MS,
        baseMs + deltaMs,
      )
      ctx.setEmptyLifetime(cappedUntil, false)
      return {
        active: false,
        metrics: {
          extend,
          keepEmptyAlive: false,
          extendedUntilMs: cappedUntil,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Admin] Extended empty room lifetime (${extend}).`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.setEmptyLifetime(null, false)
      return {
        active: false,
        metrics: {
          keepEmptyAlive: false,
          extendedUntilMs: null,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? '[Admin] Empty room lifetime extension cleared.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAnnounceHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_announce')
  let repeatText = ''
  let repeatColorCode = 0x04
  let repeatTarget = 'all'
  let lastSentFrame = -ANNOUNCE_REPEAT_INTERVAL_FRAMES

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseAnnounceOpts(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const { text, colorName, colorCode, repeat } = parseAnnounceOpts(input.opts)
      const recipients = sendChatToTarget(ctx, input.target, text, colorCode)

      if (repeat) {
        repeatText = text
        repeatColorCode = colorCode
        repeatTarget = input.target
        lastSentFrame = ctx.bridge.frame
        return {
          active: true,
          storedValue: true,
          storedOpts: {
            text,
            color: colorName,
            repeat: true,
          },
          metrics: {
            recipients,
            color: colorName,
            colorCode,
            repeat: true,
          },
        }
      }

      repeatText = ''
      lastSentFrame = -ANNOUNCE_REPEAT_INTERVAL_FRAMES
      return {
        active: false,
        metrics: {
          recipients,
          color: colorName,
          colorCode,
          repeat: false,
        },
      }
    },

    onTick(
      ctx: RoomControlHandlerContext,
      _state: ActiveRoomModifierState,
      frame: number,
      _nowEpochMs: number,
    ): void {
      if (repeatText.length === 0) return
      if (frame - lastSentFrame < ANNOUNCE_REPEAT_INTERVAL_FRAMES) return
      lastSentFrame = frame
      sendChatToTarget(ctx, repeatTarget, repeatText, repeatColorCode)
    },

    revert(
      _ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      const hadRepeat = repeatText.length > 0
      repeatText = ''
      repeatColorCode = 0x04
      repeatTarget = 'all'
      lastSentFrame = -ANNOUNCE_REPEAT_INTERVAL_FRAMES
      return {
        active: false,
        metrics: {
          repeat: false,
          reason,
        },
        broadcastMessage:
          autoBroadcast && hadRepeat
            ? '[Admin] Repeating announcement stopped.'
            : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
