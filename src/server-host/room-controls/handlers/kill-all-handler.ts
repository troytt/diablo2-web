/**
 * @file src/server-host/room-controls/handlers/kill-all-handler.ts
 * `ctrl_kill_all` handler: eliminates live hostile monsters in the selected scope
 * (`area` | `act` | `all`, optionally scoped by `target` player) using the authentic
 * 1.13c death & TreasureClass drop pipeline (`triggerDrops` defaults to `true`).
 */

import { requireRoomControlSpec } from '../catalog.ts'
import {
  RoomControlError,
  type KillMonstersScope,
  type RoomControlApplyInput,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerOutput,
} from '../types.ts'

const VALID_SCOPES: ReadonlySet<string> = new Set(['area', 'act', 'all'])

function parseKillAllOpts(rawOpts: Readonly<Record<string, unknown>>): {
  readonly scope: KillMonstersScope
  readonly triggerDrops: boolean
} {
  const rawScope = rawOpts.scope
  let scope: KillMonstersScope = 'area'
  if (rawScope !== undefined) {
    if (typeof rawScope !== 'string' || !VALID_SCOPES.has(rawScope)) {
      throw new RoomControlError(
        'BAD_REQUEST',
        `Invalid ctrl_kill_all scope: ${String(rawScope)} (expected 'area', 'act', or 'all')`,
        400,
      )
    }
    scope = rawScope as KillMonstersScope
  }
  const rawTriggerDrops = rawOpts.triggerDrops
  let triggerDrops = true
  if (rawTriggerDrops !== undefined) {
    if (typeof rawTriggerDrops !== 'boolean') {
      throw new RoomControlError(
        'BAD_REQUEST',
        'Invalid ctrl_kill_all triggerDrops option: expected boolean',
        400,
      )
    }
    triggerDrops = rawTriggerDrops
  }
  return { scope, triggerDrops }
}

export function createKillAllHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('ctrl_kill_all')

  return {
    spec,

    validate(input: RoomControlApplyInput): void {
      parseKillAllOpts(input.opts)
    },

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const { scope, triggerDrops } = parseKillAllOpts(input.opts)
      const targetCharName =
        input.target && input.target !== 'all' ? input.target.trim() : null

      const result = ctx.bridge.killMonstersInScopeForAdmin({
        scope,
        targetCharName: targetCharName && targetCharName.length > 0 ? targetCharName : null,
        triggerDrops,
        paused: ctx.isPaused(),
      })

      const dropsTag = result.triggerDrops ? 'drops=ON' : 'drops=OFF'
      return {
        active: false,
        metrics: {
          killedCount: result.killedCount,
          droppedItemCount: result.droppedItemCount,
          scope: result.scope,
          triggerDrops: result.triggerDrops,
        },
        broadcastMessage: input.autoBroadcast
          ? `[Sandbox] Cleared ${result.killedCount} monster(s) (${result.scope}, ${dropsTag}, dropped ${result.droppedItemCount} item(s)).`
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
