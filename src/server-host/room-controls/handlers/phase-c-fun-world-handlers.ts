/**
 * @file src/server-host/room-controls/handlers/phase-c-fun-world-handlers.ts
 * Phase C Fun: Player & World handlers (all 7 controls).
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  RoomControlError,
  type ActiveRoomModifierState,
  type RoomControlApplyInput,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerOutput,
  type RoomControlPlayerAura,
  type RoomControlSecretPortalKind,
} from '../types.ts'

export const TURBO_RESYNC_INTERVAL_TICKS = 25
export const FIREWORKS_SOUND_CODE = 0x02
export const FIREWORKS_WAVE_DELAYS_FRAMES: readonly number[] = [15, 30, 45]
export const EMOTE_ANNOUNCE_COLOR_CODE = 0x0b
export const EMOTE_ANNOUNCE_SOUND_CODE = 0x02
export const EMOTE_ANNOUNCE_MAX_TEXT_LENGTH = 200

const VALID_PLAYER_AURAS: ReadonlySet<string> = new Set<string>([
  'redemption',
  'meditation',
  'fanaticism',
  'vigor',
  'holy_shock',
])

const VALID_SECRET_PORTALS: ReadonlySet<string> = new Set<string>([
  'cow',
  'uber_tristram',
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

function parsePlayerAuraOpt(rawOpts: Readonly<Record<string, unknown>>): RoomControlPlayerAura {
  const raw = rawOpts.aura
  if (raw === undefined) return 'redemption'
  if (typeof raw !== 'string' || !VALID_PLAYER_AURAS.has(raw)) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_player_aura aura option: ${String(raw)} (expected 'redemption', 'meditation', 'fanaticism', 'vigor', or 'holy_shock').`,
      400,
    )
  }
  return raw as RoomControlPlayerAura
}

function parseSecretPortalOpt(
  rawOpts: Readonly<Record<string, unknown>>,
): RoomControlSecretPortalKind {
  const raw = rawOpts.portal
  if (raw === undefined) return 'cow'
  if (typeof raw !== 'string' || !VALID_SECRET_PORTALS.has(raw)) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_secret_portal portal option: ${String(raw)} (expected 'cow' or 'uber_tristram').`,
      400,
    )
  }
  return raw as RoomControlSecretPortalKind
}

function parseEmoteAnnounceText(rawOpts: Readonly<Record<string, unknown>>): string {
  const rawText = rawOpts.text
  if (typeof rawText !== 'string') {
    throw new RoomControlError(
      'BAD_REQUEST',
      'fun_emote_announce requires opts.text as a non-empty string.',
      400,
    )
  }
  const sanitized = stripAsciiControlChars(rawText).trim()
  if (sanitized.length === 0 || sanitized.length > EMOTE_ANNOUNCE_MAX_TEXT_LENGTH) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `fun_emote_announce text must be 1..${EMOTE_ANNOUNCE_MAX_TEXT_LENGTH} printable characters.`,
      400,
    )
  }
  return sanitized
}

function sendPurpleEmoteChatToTarget(
  ctx: RoomControlHandlerContext,
  target: string,
  text: string,
): number {
  const targetCharName = resolveOptionalTargetCharName(target)
  if (targetCharName === null) {
    return ctx.bridge.sendSystemChatMessage('all', text, {
      chatType: 0x04,
      color: EMOTE_ANNOUNCE_COLOR_CODE,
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
      color: EMOTE_ANNOUNCE_COLOR_CODE,
      senderName: '',
    })
  }
  return recipients
}

export function createTurboHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_turbo')
  let lastSyncFrame = -TURBO_RESYNC_INTERVAL_TICKS

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const targetCharName = resolveOptionalTargetCharName(input.target)
      const affectedPlayers = ctx.bridge.syncPlayerTurbo(true, targetCharName)
      lastSyncFrame = ctx.bridge.frame
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          enabled: true,
          affectedPlayers,
          target: input.target,
        },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Turbo Mode (+100% FRW/FCR/IAS) enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    onTick(
      ctx: RoomControlHandlerContext,
      state: ActiveRoomModifierState,
      frame: number,
      _nowEpochMs: number,
    ): void {
      if (state.target !== 'all') return
      if (frame - lastSyncFrame < TURBO_RESYNC_INTERVAL_TICKS) return
      lastSyncFrame = frame
      ctx.bridge.syncPlayerTurbo(true, null)
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      lastSyncFrame = -TURBO_RESYNC_INTERVAL_TICKS
      const revertedPlayers = ctx.bridge.syncPlayerTurbo(false, null)
      return {
        active: false,
        metrics: {
          enabled: false,
          revertedPlayers,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Turbo Mode ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createInfManaHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_inf_mana')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const infManaTarget = normalizeCanonicalTarget(input.target)
      const targetCharName = resolveOptionalTargetCharName(input.target)
      ctx.bridge.setKernelModifiers({ infManaTarget })
      const refilledPlayers = ctx.bridge.refillPlayerManaStamina(targetCharName)
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          enabled: true,
          refilledPlayers,
          target: infManaTarget,
        },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Infinite Mana & Stamina enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    onTick(
      ctx: RoomControlHandlerContext,
      state: ActiveRoomModifierState,
      _frame: number,
      _nowEpochMs: number,
    ): void {
      const targetCharName = resolveOptionalTargetCharName(state.target)
      ctx.bridge.refillPlayerManaStamina(targetCharName)
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ infManaTarget: null })
      return {
        active: false,
        metrics: {
          enabled: false,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Infinite Mana & Stamina ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createPlayerAuraHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_player_aura')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parsePlayerAuraOpt(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const aura = parsePlayerAuraOpt(input.opts)
      const targetCharName = resolveOptionalTargetCharName(input.target)
      const affectedPlayers = ctx.bridge.syncPlayerAura(aura, targetCharName)
      return {
        active: true,
        storedValue: true,
        storedOpts: { aura },
        metrics: {
          aura,
          affectedPlayers,
          target: input.target,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Player Aura (${aura}) granted to ${affectedPlayers} player(s)!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      const clearedPlayers = ctx.bridge.syncPlayerAura(null, null)
      return {
        active: false,
        metrics: {
          aura: null,
          clearedPlayers,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Player Aura ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createSlowMoHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_slowmo')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.setSlowMo(true)
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { slowMo: true },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Slow-Motion (0.5x simulation speed) enabled!'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      const wasSlowMo = ctx.isSlowMo()
      ctx.setSlowMo(false)
      return {
        active: false,
        metrics: { slowMo: false, wasSlowMo, reason },
        broadcastMessage:
          autoBroadcast && wasSlowMo
            ? '[Sandbox] Slow-Motion ended.'
            : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createFireworksHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_fireworks')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const targetCharName = resolveOptionalTargetCharName(input.target)
      ctx.clearScheduledFrameTasks('fun_fireworks')
      const soundSent = ctx.bridge.sendPlaySoundToTarget(FIREWORKS_SOUND_CODE, targetCharName)
      const wave0Recipients = ctx.bridge.sendFireworksWaveToTarget(0, targetCharName)

      for (let i = 0; i < FIREWORKS_WAVE_DELAYS_FRAMES.length; i++) {
        const waveIdx = i + 1
        const delayFrames = FIREWORKS_WAVE_DELAYS_FRAMES[i]!
        ctx.scheduleFrameTask(
          delayFrames,
          (taskCtx) => {
            taskCtx.bridge.sendFireworksWaveToTarget(waveIdx, targetCharName)
          },
          'fun_fireworks',
        )
      }

      return {
        active: false,
        metrics: {
          recipients: wave0Recipients > 0 ? wave0Recipients : soundSent,
          wavesScheduled: 4,
          soundCode: FIREWORKS_SOUND_CODE,
        },
        broadcastMessage: input.autoBroadcast
          ? '[Admin] Fireworks celebration launched!'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createSecretPortalHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_secret_portal')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseSecretPortalOpt(input.opts)
    },

    precheck(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): void {
      const portal = parseSecretPortalOpt(input.opts)
      if (portal === 'uber_tristram' && !ctx.bridge.isExpansion) {
        throw new RoomControlError(
          'BAD_REQUEST',
          'Uber Tristram portal is only supported in Lord of Destruction (Expansion) games.',
          400,
          { controlId: 'fun_secret_portal', portal },
        )
      }
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const portal = parseSecretPortalOpt(input.opts)
      if (portal === 'uber_tristram' && !ctx.bridge.isExpansion) {
        throw new RoomControlError(
          'BAD_REQUEST',
          'Uber Tristram portal is only supported in Lord of Destruction (Expansion) games.',
          400,
          { controlId: 'fun_secret_portal', portal },
        )
      }
      const targetCharName = resolveOptionalTargetCharName(input.target)
      const res = ctx.bridge.openSecretPortal(portal, targetCharName)
      if (!res.ok) {
        throw new RoomControlError(
          'BAD_REQUEST',
          `Failed to open secret portal '${portal}' in Act town (level ${res.townLevel}).`,
          400,
          {
            controlId: 'fun_secret_portal',
            portal: res.portal,
            destLevel: res.destLevel,
            townLevel: res.townLevel,
          },
        )
      }
      return {
        active: false,
        metrics: {
          portal: res.portal,
          destLevel: res.destLevel,
          townLevel: res.townLevel,
          portalUnitId: res.portalUnitId,
          x: res.x,
          y: res.y,
        },
        broadcastMessage: input.autoBroadcast
          ? portal === 'uber_tristram'
            ? '[Sandbox] A red portal to Uber Tristram has opened in Harrogath!'
            : '[Sandbox] A red portal to the Secret Cow Level has opened in Rogue Encampment!'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createEmoteAnnounceHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_emote_announce')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseEmoteAnnounceText(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const text = parseEmoteAnnounceText(input.opts)
      const targetCharName = resolveOptionalTargetCharName(input.target)
      const recipients = sendPurpleEmoteChatToTarget(ctx, input.target, text)
      const soundSent = ctx.bridge.sendPlaySoundToTarget(
        EMOTE_ANNOUNCE_SOUND_CODE,
        targetCharName,
      )
      return {
        active: false,
        metrics: {
          recipients,
          soundSent,
          soundCode: EMOTE_ANNOUNCE_SOUND_CODE,
          color: EMOTE_ANNOUNCE_COLOR_CODE,
          text,
        },
      }
    },
  }
}
