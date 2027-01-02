import { clearMissingArtEntries as clearMissingArtRegistry } from '../config/missing-art.ts'

/** Player feet footprint height (scene px), used to anchor sprite baselines. */
export const FEET_HEIGHT = 10

interface TrackedOneShotState {
  readonly clipKey: string
  readonly rawStartedAtMs: number | undefined
  readonly effectiveStartMs: number
}

export const dropStartMsByItemId = new Map<number, number>()

export const oneShotStartMsByUnitKey = new Map<string, TrackedOneShotState>()

export function resolveOneShotStartMs(
  unitKey: string,
  clipKey: string,
  rawStartedAtMs: number | undefined,
  nowMs: number,
): number {
  if (rawStartedAtMs !== undefined && Number.isFinite(rawStartedAtMs) && rawStartedAtMs <= nowMs) {
    oneShotStartMsByUnitKey.set(unitKey, {
      clipKey,
      rawStartedAtMs,
      effectiveStartMs: rawStartedAtMs,
    })
    return rawStartedAtMs
  }
  const prev = oneShotStartMsByUnitKey.get(unitKey)
  if (
    prev !== undefined &&
    prev.clipKey === clipKey &&
    prev.rawStartedAtMs === rawStartedAtMs &&
    nowMs >= prev.effectiveStartMs
  ) {
    return prev.effectiveStartMs
  }
  oneShotStartMsByUnitKey.set(unitKey, {
    clipKey,
    rawStartedAtMs,
    effectiveStartMs: nowMs,
  })
  return nowMs
}

export function clearMissingArtEntries(): void {
  clearMissingArtRegistry()
  dropStartMsByItemId.clear()
  oneShotStartMsByUnitKey.clear()
}

/**
 * Compute 0-based animation frame index from elapsed time `nowMs` and 1.13c 8.8 fixed-point
 * animation speed (`speed256`, where `256 = 1.0` frame per 25Hz / 40ms game tick;
 * `D2Common.dll` `0x6FDBE510` / `0x6FDBEFF0`).
 */
export function computeAnimDataFrameIndex(
  nowMs: number,
  speed256: number,
  frameCount: number,
  loop = true,
): number {
  if (frameCount <= 1) return 0
  const safeTicks = Math.max(0, nowMs) / 40
  const rawFrame = Math.floor((safeTicks * speed256) / 256)
  if (!loop) {
    return Math.min(frameCount - 1, Math.max(0, rawFrame))
  }
  return ((rawFrame % frameCount) + frameCount) % frameCount
}

export const MONSTER_MODE_TO_CLIP: Readonly<Record<number, string>> = {
  0: 'dt',
  1: 'nu',
  2: 'wl',
  3: 'gh',
  4: 'a1',
  5: 'a2',
  6: 'bl',
  7: 'sc',
  8: 's1',
  9: 's2',
  10: 's3',
  11: 's4',
  12: 'dd',
  13: 'gh',
  14: 'xx',
  15: 'rn',
}

export const OBJECT_MODE_TO_CLIP: Readonly<Record<number, string>> = {
  0: 'nu',
  1: 'op',
  2: 'on',
  3: 's1',
  4: 's2',
  5: 's3',
  6: 's4',
  7: 's5',
}

export function clearUnitTransientTimers(): void {
  dropStartMsByItemId.clear()
  oneShotStartMsByUnitKey.clear()
}
