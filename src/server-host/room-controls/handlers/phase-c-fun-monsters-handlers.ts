/**
 * @file src/server-host/room-controls/handlers/phase-c-fun-monsters-handlers.ts
 * Phase C Fun: Monsters & Bosses handlers (7 controls; `fun_all_cows` lives in its own module).
 *
 * Enforces mutual exclusion across Monster Morph controls:
 * `{ fun_all_cows, fun_polymorph, fun_all_diablos }`.
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  DIABLO_CLASS_ID_113C,
  isDiabloConvertibleClass113c,
  isPolymorphConvertibleClass113c,
} from '../monster-filter.ts'
import {
  RoomControlError,
  type RoomControlApplyInput,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerOutput,
  type RoomControlMonsterAura,
} from '../types.ts'

export const UBER_DIABLO_CLASS_ID_113C = 333
export const ALL_UNIQUE_PROMOTE_MAX_BATCH = 64

export type PolymorphMobOption = 'fallen' | 'dolls' | 'souls' | 'skeletons' | 'zombies'
export type DropBossKey = 'andariel' | 'duriel' | 'mephisto' | 'diablo' | 'baal' | 'izual'
export type DropBossOption = DropBossKey | 'random'
export type ChaosAuraOption = Exclude<RoomControlMonsterAura, null>

/** Verified 1.13c `MonStats.txt` classIds for `fun_polymorph`. */
export const POLYMORPH_CLASS_ID_BY_MOB: ReadonlyMap<PolymorphMobOption, number> = new Map<
  PolymorphMobOption,
  number
>([
  ['fallen', 19],     // fallen1
  ['dolls', 216],     // bonefetish5 (Undead Stygian Doll)
  ['souls', 120],     // willowisp3 (Burning Soul)
  ['skeletons', 0],   // skeleton1
  ['zombies', 5],     // zombie1
])

/** Verified 1.13c `MonStats.txt` classIds for `fun_drop_boss`. */
export const DROP_BOSS_CLASS_ID_BY_KEY: ReadonlyMap<DropBossKey, number> = new Map<
  DropBossKey,
  number
>([
  ['andariel', 156],
  ['duriel', 211],
  ['mephisto', 242],
  ['diablo', 243],
  ['baal', 544],      // baalcrab
  ['izual', 256],
])

const DROP_BOSS_DISPLAY_NAME: ReadonlyMap<DropBossKey, string> = new Map<DropBossKey, string>([
  ['andariel', 'Andariel'],
  ['duriel', 'Duriel'],
  ['mephisto', 'Mephisto'],
  ['diablo', 'Diablo'],
  ['baal', 'Baal'],
  ['izual', 'Izual'],
])

const DROP_BOSS_RANDOM_POOL: readonly DropBossKey[] = [
  'andariel',
  'duriel',
  'mephisto',
  'diablo',
  'baal',
  'izual',
]

const VALID_CHAOS_AURAS: ReadonlySet<string> = new Set<string>([
  'fanaticism',
  'conviction',
  'might',
  'holy_freeze',
  'random',
])

function resolveOptionalTargetCharName(target: string): string | null {
  const trimmed = target.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'all') return null
  return trimmed
}

function parsePolymorphMobOpt(rawOpts: Readonly<Record<string, unknown>>): PolymorphMobOption {
  const raw = rawOpts.mob
  if (raw === undefined) return 'fallen'
  if (
    raw !== 'fallen' &&
    raw !== 'dolls' &&
    raw !== 'souls' &&
    raw !== 'skeletons' &&
    raw !== 'zombies'
  ) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_polymorph mob option: ${String(raw)} (expected 'fallen', 'dolls', 'souls', 'skeletons', or 'zombies').`,
      400,
    )
  }
  return raw
}

function parseDropBossOpt(rawOpts: Readonly<Record<string, unknown>>): DropBossOption {
  const raw = rawOpts.boss
  if (raw === undefined) return 'random'
  if (
    raw !== 'andariel' &&
    raw !== 'duriel' &&
    raw !== 'mephisto' &&
    raw !== 'diablo' &&
    raw !== 'baal' &&
    raw !== 'izual' &&
    raw !== 'random'
  ) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_drop_boss boss option: ${String(raw)} (expected 'andariel', 'duriel', 'mephisto', 'diablo', 'baal', 'izual', or 'random').`,
      400,
    )
  }
  return raw
}

function parseChaosAuraOpt(rawOpts: Readonly<Record<string, unknown>>): ChaosAuraOption {
  const raw = rawOpts.aura
  if (raw === undefined) return 'fanaticism'
  if (typeof raw !== 'string' || !VALID_CHAOS_AURAS.has(raw)) {
    throw new RoomControlError(
      'BAD_REQUEST',
      `Invalid fun_aura_chaos aura option: ${String(raw)} (expected 'fanaticism', 'conviction', 'might', 'holy_freeze', or 'random').`,
      400,
    )
  }
  return raw as ChaosAuraOption
}

function formatBossSpawnFailureMessage(reason: string | undefined): string {
  switch (reason) {
    case 'NO_ALIVE_PLAYER':
      return 'Cannot drop boss: no alive target player found in room.'
    case 'TARGET_IN_TOWN':
      return 'Cannot drop boss: target player is inside a safe town area.'
    case 'MONSTER_CAP_REACHED':
      return 'Cannot drop boss: room has reached the hostile monster cap (512).'
    case 'NO_WALKABLE_TILE':
    case 'SPAWN_FAILED':
    default:
      return 'Cannot drop boss: no walkable spawn tile found near target player.'
  }
}

export function createPolymorphHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_polymorph')
  const convertedOriginals = new Map<number, number>()
  let currentMob: PolymorphMobOption | null = null
  let currentTargetClassId = -1
  let isMutatingLiveMonsters = false
  let hookInstalled = false

  const installSpawnOverride = (ctx: RoomControlHandlerContext, targetClassId: number): void => {
    currentTargetClassId = targetClassId
    if (hookInstalled) return
    ctx.bridge.setMonsterSpawnClassOverride((classId, _wFlags) => {
      if (isMutatingLiveMonsters || currentTargetClassId < 0) return null
      if (!isPolymorphConvertibleClass113c(classId, currentTargetClassId)) return null
      return currentTargetClassId
    })
    hookInstalled = true
  }

  const removeSpawnOverride = (ctx: RoomControlHandlerContext): void => {
    currentTargetClassId = -1
    if (!hookInstalled) return
    ctx.bridge.setMonsterSpawnClassOverride(null)
    hookInstalled = false
  }

  const revertTrackedUnits = (
    ctx: RoomControlHandlerContext,
  ): { readonly revertedCount: number; readonly skippedDeadCount: number } => {
    if (convertedOriginals.size === 0) {
      return { revertedCount: 0, skippedDeadCount: 0 }
    }
    isMutatingLiveMonsters = true
    try {
      return ctx.bridge.revertReplacedMonstersForAdmin(
        convertedOriginals,
        ctx.isPaused(),
      )
    } finally {
      isMutatingLiveMonsters = false
      convertedOriginals.clear()
    }
  }

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parsePolymorphMobOpt(input.opts)
    },

    isHighRisk(input: RoomControlApplyInput): boolean {
      return parsePolymorphMobOpt(input.opts) === 'dolls'
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const mob = parsePolymorphMobOpt(input.opts)
      const targetClassId = POLYMORPH_CLASS_ID_BY_MOB.get(mob)!

      ctx.cancelPeer('fun_all_cows')
      ctx.cancelPeer('fun_all_diablos')

      let revertedPreviousCount = 0
      if (currentMob !== null && currentMob !== mob) {
        removeSpawnOverride(ctx)
        const prevRev = revertTrackedUnits(ctx)
        revertedPreviousCount = prevRev.revertedCount
        currentMob = null
      }

      installSpawnOverride(ctx, targetClassId)
      currentMob = mob

      isMutatingLiveMonsters = true
      let convertedCount = 0
      let skippedCount = 0
      try {
        const res = ctx.bridge.replaceLiveMonstersWithClassForAdmin(
          targetClassId,
          (classId) => isPolymorphConvertibleClass113c(classId, targetClassId),
          ctx.isPaused(),
        )
        convertedCount = res.convertedCount
        skippedCount = res.skippedCount
        for (const [newUnitId, origClassId] of res.originalsByNewUnitId) {
          convertedOriginals.set(newUnitId, origClassId)
        }
      } finally {
        isMutatingLiveMonsters = false
      }

      return {
        active: true,
        storedValue: true,
        storedOpts: { mob },
        metrics: {
          mob,
          targetClassId,
          convertedCount,
          skippedCount,
          revertedPreviousCount,
          trackedConvertedCount: convertedOriginals.size,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Swarm Polymorph (${mob}) transformed ${convertedCount} monster(s)!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      removeSpawnOverride(ctx)
      const prevMob = currentMob
      currentMob = null
      const rev = revertTrackedUnits(ctx)
      return {
        active: false,
        metrics: {
          mob: prevMob,
          revertedCount: rev.revertedCount,
          skippedDeadCount: rev.skippedDeadCount,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] Swarm Polymorph ended (${rev.revertedCount} monster(s) restored).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAllDiablosHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_diablos')
  const convertedOriginals = new Map<number, number>()
  let isMutatingLiveMonsters = false
  let hookInstalled = false

  const installSpawnOverride = (ctx: RoomControlHandlerContext): void => {
    if (hookInstalled) return
    ctx.bridge.setMonsterSpawnClassOverride((classId, _wFlags) => {
      if (isMutatingLiveMonsters) return null
      if (!isDiabloConvertibleClass113c(classId)) return null
      return DIABLO_CLASS_ID_113C
    })
    hookInstalled = true
  }

  const removeSpawnOverride = (ctx: RoomControlHandlerContext): void => {
    if (!hookInstalled) return
    ctx.bridge.setMonsterSpawnClassOverride(null)
    hookInstalled = false
  }

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.cancelPeer('fun_all_cows')
      ctx.cancelPeer('fun_polymorph')
      installSpawnOverride(ctx)

      isMutatingLiveMonsters = true
      let convertedCount = 0
      let skippedCount = 0
      try {
        const res = ctx.bridge.replaceLiveMonstersWithClassForAdmin(
          DIABLO_CLASS_ID_113C,
          isDiabloConvertibleClass113c,
          ctx.isPaused(),
        )
        convertedCount = res.convertedCount
        skippedCount = res.skippedCount
        for (const [newUnitId, origClassId] of res.originalsByNewUnitId) {
          convertedOriginals.set(newUnitId, origClassId)
        }
      } finally {
        isMutatingLiveMonsters = false
      }

      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          targetClassId: DIABLO_CLASS_ID_113C,
          convertedCount,
          skippedCount,
          trackedConvertedCount: convertedOriginals.size,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] All Monsters Are Diablos! Transformed ${convertedCount} monster(s)!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      removeSpawnOverride(ctx)
      let revertedCount = 0
      let skippedDeadCount = 0
      if (convertedOriginals.size > 0) {
        isMutatingLiveMonsters = true
        try {
          const res = ctx.bridge.revertReplacedMonstersForAdmin(
            convertedOriginals,
            ctx.isPaused(),
          )
          revertedCount = res.revertedCount
          skippedDeadCount = res.skippedDeadCount
        } finally {
          isMutatingLiveMonsters = false
          convertedOriginals.clear()
        }
      }
      return {
        active: false,
        metrics: {
          revertedCount,
          skippedDeadCount,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] Diablo swarm transformation ended (${revertedCount} monster(s) restored).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createSpawnDcloneHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_spawn_dclone')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ dcloneArmed: true })
      const eventPacketSent = ctx.bridge.broadcastDcloneWalksEvent()
      return {
        active: false,
        metrics: {
          armed: true,
          classId: UBER_DIABLO_CLASS_ID_113C,
          eventPacketSent,
        },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Diablo Walks the Earth! The next SuperUnique will spawn as Uber Diablo.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createDropBossHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_drop_boss')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseDropBossOpt(input.opts)
    },

    precheck(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): void {
      if (ctx.bridge.canSpawnBossNearPlayer === undefined) return
      const targetCharName = resolveOptionalTargetCharName(input.target)
      const failureReason = ctx.bridge.canSpawnBossNearPlayer(targetCharName)
      if (failureReason !== null) {
        throw new RoomControlError(
          'BAD_REQUEST',
          formatBossSpawnFailureMessage(failureReason),
          400,
          {
            controlId: 'fun_drop_boss',
            reason: failureReason,
          },
        )
      }
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const requested = parseDropBossOpt(input.opts)
      const bossKey: DropBossKey =
        requested === 'random'
          ? DROP_BOSS_RANDOM_POOL[ctx.nextRandomU32() % DROP_BOSS_RANDOM_POOL.length]!
          : requested
      const bossClassId = DROP_BOSS_CLASS_ID_BY_KEY.get(bossKey)!
      const targetCharName = resolveOptionalTargetCharName(input.target)

      const res = ctx.bridge.spawnBossNearPlayer(bossClassId, targetCharName)
      if (!res.ok) {
        const failureReason = res.reason ?? 'SPAWN_FAILED'
        throw new RoomControlError(
          'BAD_REQUEST',
          formatBossSpawnFailureMessage(failureReason),
          400,
          {
            controlId: 'fun_drop_boss',
            reason: failureReason,
            bossKey,
            classId: bossClassId,
            ...(res.liveHostileCount !== undefined
              ? { liveHostileCount: res.liveHostileCount }
              : {}),
          },
        )
      }

      const displayName = DROP_BOSS_DISPLAY_NAME.get(bossKey) ?? bossKey
      return {
        active: false,
        metrics: {
          bossKey,
          classId: res.classId,
          unitId: res.unitId,
          targetCharName: res.targetCharName,
          x: res.x,
          y: res.y,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] ${displayName} has descended near ${res.targetCharName ?? 'the party'}!`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAuraChaosHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_aura_chaos')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseChaosAuraOpt(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const aura = parseChaosAuraOpt(input.opts)
      ctx.bridge.setKernelModifiers({ monChaosAura: aura })
      const affectedMonsters = ctx.bridge.applyLiveMonsterAura()
      return {
        active: true,
        storedValue: true,
        storedOpts: { aura },
        metrics: {
          aura,
          affectedMonsters,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Aura Chaos (${aura}) bestowed on ${affectedMonsters} monster(s)!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ monChaosAura: null })
      const clearedMonsters = ctx.bridge.applyLiveMonsterAura()
      return {
        active: false,
        metrics: {
          aura: null,
          clearedMonsters,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] Aura Chaos ended (${clearedMonsters} monster(s) cleared).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createAllUniqueMonHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_unique_mon')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ allUniqueMon: true })
      const promotedCount = ctx.bridge.promoteLiveMonstersUnique(ALL_UNIQUE_PROMOTE_MAX_BATCH)
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          allUniqueMon: true,
          promotedCount,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Every Pack Is Unique enabled (${promotedCount} live monster(s) promoted)!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ allUniqueMon: false })
      return {
        active: false,
        metrics: {
          allUniqueMon: false,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Every Pack Is Unique ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}

export function createOneHpHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_one_hp')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      if (!Boolean(input.value)) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.bridge.setKernelModifiers({ oneHp: true })
      const updatedLiveMonsters = ctx.bridge.applyLiveMonsterHp()
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          oneHp: true,
          updatedLiveMonsters,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] One-Hit-Kill enabled (${updatedLiveMonsters} live monster(s) set to 1 HP)!`
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      ctx.bridge.setKernelModifiers({ oneHp: false })
      const restoredLiveMonsters = ctx.bridge.applyLiveMonsterHp()
      return {
        active: false,
        metrics: {
          oneHp: false,
          restoredLiveMonsters,
          reason,
        },
        broadcastMessage: autoBroadcast
          ? `[Sandbox] One-Hit-Kill ended (${restoredLiveMonsters} live monster(s) restored).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
