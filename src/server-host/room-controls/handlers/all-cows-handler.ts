/**
 * @file src/server-host/room-controls/handlers/all-cows-handler.ts
 * `fun_all_cows` handler: transforms existing + newly spawned eligible non-boss hostile
 * monsters into authentic 1.13c Hell Bovines (`hellbovine`, classId 391, code `EC`), and
 * restores surviving converted cows back to their original class on disable/expiry/reset.
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  HELL_BOVINE_CLASS_ID_113C,
  isCowConvertibleClass113c,
} from '../monster-filter.ts'
import type {
  RoomControlApplyInput,
  RoomControlHandler,
  RoomControlHandlerContext,
  RoomControlHandlerOutput,
} from '../types.ts'

export function createAllCowsHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_all_cows')
  const convertedOriginals = new Map<number, number>()
  let isMutatingLiveMonsters = false
  let hookInstalled = false

  const installSpawnOverride = (ctx: RoomControlHandlerContext): void => {
    if (hookInstalled) return
    ctx.bridge.setMonsterSpawnClassOverride((classId, _wFlags) => {
      if (isMutatingLiveMonsters) return null
      if (!isCowConvertibleClass113c(classId)) return null
      return HELL_BOVINE_CLASS_ID_113C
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
      const enabled = Boolean(input.value)
      if (!enabled) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.cancelPeer('fun_polymorph')
      ctx.cancelPeer('fun_all_diablos')
      installSpawnOverride(ctx)

      isMutatingLiveMonsters = true
      let convertedCount = 0
      let skippedCount = 0
      try {
        const res = ctx.bridge.replaceLiveMonstersWithClassForAdmin(
          HELL_BOVINE_CLASS_ID_113C,
          isCowConvertibleClass113c,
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
          targetClassId: HELL_BOVINE_CLASS_ID_113C,
          convertedCount,
          skippedCount,
          trackedConvertedCount: convertedOriginals.size,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Moo! Transformed ${convertedCount} monster(s) into Hell Bovines!`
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
          ? `[Sandbox] Hell Bovine transformation ended (${revertedCount} monster(s) restored).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
