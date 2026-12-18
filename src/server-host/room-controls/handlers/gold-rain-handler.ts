/**
 * @file src/server-host/room-controls/handlers/gold-rain-handler.ts
 * `fun_gold_rain` handler: periodically showers authentic 1.13c ground gold piles (`gld`,
 * classId 523) around targeted alive players with `S2C 0x9C action=0x02` airborne drop animation.
 *
 * Cadence (per spec):
 * - 7 frames/wave at 25 FPS (280ms ≈ 3.57 waves/sec → 3–4 waves/sec)
 * - 1–3 gold piles per wave per targeted alive player
 * - Scatter radius 2..7 subtiles around each player
 * - Active ground-item safety cap: 256 items
 */

import { requireRoomControlSpec } from '../catalog.ts'
import type {
  ActiveRoomModifierState,
  RoomControlApplyInput,
  RoomControlHandler,
  RoomControlHandlerContext,
  RoomControlHandlerOutput,
  RoomControlLivePlayerInfo,
} from '../types.ts'

/** 25 FPS / 7 ticks = ~3.57 waves/sec (3–4 waves per second). */
export const GOLD_RAIN_INTERVAL_TICKS = 7
export const GOLD_RAIN_MIN_PILES_PER_WAVE = 1
export const GOLD_RAIN_MAX_PILES_PER_WAVE = 3
export const GOLD_RAIN_MIN_RADIUS = 2
export const GOLD_RAIN_MAX_RADIUS = 7
export const GOLD_RAIN_MAX_GROUND_ITEMS = 256

function selectTargetPlayers(
  players: readonly RoomControlLivePlayerInfo[],
  target: string,
): readonly RoomControlLivePlayerInfo[] {
  const alive = players.filter((p) => p.alive && p.pPlayer !== 0)
  if (!target || target === 'all') return alive
  const needle = target.trim().toLowerCase()
  if (needle.length === 0) return alive
  return alive.filter((p) => p.charName.toLowerCase() === needle)
}

function rollScatterOffset(ctx: RoomControlHandlerContext): { readonly dx: number; readonly dy: number } {
  const span = GOLD_RAIN_MAX_RADIUS * 2 + 1 // -7..+7
  for (let attempt = 0; attempt < 8; attempt++) {
    const dx = ((ctx.nextRandomU32() % span) | 0) - GOLD_RAIN_MAX_RADIUS
    const dy = ((ctx.nextRandomU32() % span) | 0) - GOLD_RAIN_MAX_RADIUS
    const chebyshev = Math.max(Math.abs(dx), Math.abs(dy))
    if (chebyshev >= GOLD_RAIN_MIN_RADIUS && chebyshev <= GOLD_RAIN_MAX_RADIUS) {
      return { dx, dy }
    }
  }
  const signX = (ctx.nextRandomU32() & 1) === 0 ? 1 : -1
  const signY = (ctx.nextRandomU32() & 1) === 0 ? 1 : -1
  const magX = GOLD_RAIN_MIN_RADIUS + (ctx.nextRandomU32() % (GOLD_RAIN_MAX_RADIUS - GOLD_RAIN_MIN_RADIUS + 1))
  const magY = ctx.nextRandomU32() % (GOLD_RAIN_MAX_RADIUS + 1)
  return { dx: signX * magX, dy: signY * magY }
}

function computeGoldPileAmount(ctx: RoomControlHandlerContext, playerLevel: number, difficulty: number): number {
  const safeLevel = Math.max(1, Math.min(99, playerLevel | 0))
  const diffMult = Math.max(0, Math.min(2, difficulty | 0)) + 1
  const factor = 5 + (ctx.nextRandomU32() % 21) // 5..25
  const raw = safeLevel * diffMult * factor
  return Math.max(50, Math.min(50_000, raw))
}

function spawnGoldRainWave(
  ctx: RoomControlHandlerContext,
  target: string,
): { readonly droppedPiles: number; readonly totalGold: number; readonly capped: boolean } {
  const targets = selectTargetPlayers(ctx.bridge.listLivePlayersForAdmin(), target)
  if (targets.length === 0) {
    return { droppedPiles: 0, totalGold: 0, capped: false }
  }
  let currentGroundItems = ctx.bridge.countGroundItemsInGame()
  if (currentGroundItems >= GOLD_RAIN_MAX_GROUND_ITEMS) {
    return { droppedPiles: 0, totalGold: 0, capped: true }
  }

  let droppedPiles = 0
  let totalGold = 0
  let capped = false
  const paused = ctx.isPaused()
  const difficulty = ctx.bridge.difficulty
  const pileSpan = GOLD_RAIN_MAX_PILES_PER_WAVE - GOLD_RAIN_MIN_PILES_PER_WAVE + 1

  for (let i = 0; i < targets.length; i++) {
    const player = targets[i]!
    const pilesForPlayer = GOLD_RAIN_MIN_PILES_PER_WAVE + (ctx.nextRandomU32() % pileSpan)
    for (let k = 0; k < pilesForPlayer; k++) {
      if (currentGroundItems >= GOLD_RAIN_MAX_GROUND_ITEMS) {
        capped = true
        break
      }
      const { dx, dy } = rollScatterOffset(ctx)
      const goldAmount = computeGoldPileAmount(ctx, player.level, difficulty)
      const ok = ctx.bridge.dropGoldPileNearPlayerForAdmin(
        player.pPlayer,
        dx,
        dy,
        goldAmount,
        paused,
      )
      if (ok) {
        droppedPiles++
        totalGold += goldAmount
        currentGroundItems++
      }
    }
    if (capped) break
  }

  return { droppedPiles, totalGold, capped }
}

export function createGoldRainHandler(): RoomControlHandler {
  const spec = requireRoomControlSpec('fun_gold_rain')
  let lastWaveFrame = -GOLD_RAIN_INTERVAL_TICKS

  return {
    spec,

    apply(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): RoomControlHandlerOutput {
      const enabled = Boolean(input.value)
      if (!enabled) {
        return this.revert!(ctx, 'disabled', input.autoBroadcast)
      }
      const wave = spawnGoldRainWave(ctx, input.target)
      lastWaveFrame = ctx.bridge.frame
      return {
        active: true,
        storedValue: true,
        storedOpts: {},
        metrics: {
          intervalTicks: GOLD_RAIN_INTERVAL_TICKS,
          minPilesPerWave: GOLD_RAIN_MIN_PILES_PER_WAVE,
          maxPilesPerWave: GOLD_RAIN_MAX_PILES_PER_WAVE,
          initialDroppedPiles: wave.droppedPiles,
          initialTotalGold: wave.totalGold,
          capped: wave.capped,
        },
        broadcastMessage: input.autoBroadcast
          ? '[Sandbox] Gold Rain started! Coins are falling from the sky!'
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
      if (frame - lastWaveFrame < GOLD_RAIN_INTERVAL_TICKS) return
      lastWaveFrame = frame
      spawnGoldRainWave(ctx, state.target)
    },

    revert(
      _ctx: RoomControlHandlerContext,
      reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
      autoBroadcast: boolean,
    ): RoomControlHandlerOutput {
      lastWaveFrame = -GOLD_RAIN_INTERVAL_TICKS
      return {
        active: false,
        metrics: { reason },
        broadcastMessage: autoBroadcast
          ? '[Sandbox] Gold Rain ended.'
          : undefined,
        broadcastColor: 0x04,
      }
    },
  }
}
