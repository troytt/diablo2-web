/**
 * @file src/server-host/room-controls/handlers/pause-handler.ts
 * `ctrl_pause` handler: freezes/resumes 25 FPS room simulation ticks.
 * Allowed on both normal and sandbox rooms (`requiresSandbox: false`).
 */

import { requireRoomControlSpec } from '../catalog.ts'
import type {
  RoomControlApplyInput,
  RoomControlHandler,
  RoomControlHandlerContext,
  RoomControlHandlerOutput,
} from '../types.ts'

export function createPauseHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_pause')

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const nextPaused = Boolean(input.value)
      if (!nextPaused) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      ctx.setPaused(true)
      const frozenPlayers = ctx.bridge.freezeLivePlayersForPause()
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: { paused: true, frozenPlayers },
        broadcastMessage: input.autoBroadcast
          ? '[Admin] Game paused by administrator.'
          : undefined,
        broadcastColor: 0x04,
      }
    },

    revert(
      ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      const wasPaused = ctx.isPaused()
      ctx.setPaused(false)
      return {
        active: false,
        metrics: { paused: false, wasPaused, reason },
        broadcastMessage:
          autoBroadcast && wasPaused
            ? '[Admin] Game resumed by administrator.'
            : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
