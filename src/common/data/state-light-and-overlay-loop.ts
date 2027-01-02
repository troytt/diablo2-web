/**
 * Pure 1.13c `States.txt` colorshift light lookup and overlay loop frame computation.
 * Shared by `src/client/world/` and `src/client/view/`.
 */

export interface StatesTxtColorShiftRow113c {
  readonly stateId: number
  readonly state: string
  readonly colorpri: number
  readonly colorshift: number
  readonly lightRgb: readonly [number, number, number]
}

/**
 * 1.13c `States.txt` / `states.bin` rows with non-zero `colorshift` (`states.bin +0x20 colorpri`,
 * `+0x21 colorshift`, `+0x22..+0x24 light-r/g/b`), resolved by `D2Client 0x6FB22130` and drawn via
 * `D2Client 0x6FB1C5F8` -> `D2Win #10164` (`0x6F8EEE50`, `hueVariations[colorshift - 1]`).
 */
export const STATES_TXT_COLOR_SHIFT_ROWS_113C: readonly StatesTxtColorShiftRow113c[] = [
  { stateId: 1, state: 'freeze', colorpri: 100, colorshift: 108, lightRgb: [150, 215, 255] },
  { stateId: 2, state: 'poison', colorpri: 95, colorshift: 104, lightRgb: [128, 255, 128] },
  { stateId: 11, state: 'cold', colorpri: 100, colorshift: 108, lightRgb: [150, 215, 255] },
  { stateId: 44, state: 'holywindcold', colorpri: 100, colorshift: 108, lightRgb: [150, 215, 255] },
  { stateId: 90, state: 'blue', colorpri: 100, colorshift: 108, lightRgb: [150, 215, 255] },
  { stateId: 91, state: 'red', colorpri: 70, colorshift: 100, lightRgb: [255, 255, 255] },
  { stateId: 96, state: 'revive', colorpri: 85, colorshift: 73, lightRgb: [255, 255, 255] },
]

/**
 * Resolves the highest-priority active `States.txt` colorshift row (`D2Client 0x6FB22130`:
 * ascending `stateId` scan with strict `>` priority tie-breaking).
 */
export function resolveHighestStateColorShiftRow113c(
  hasState: (stateId: number) => boolean,
): StatesTxtColorShiftRow113c | undefined {
  let bestRow: StatesTxtColorShiftRow113c | undefined
  let bestPriority = -1
  for (const row of STATES_TXT_COLOR_SHIFT_ROWS_113C) {
    if (hasState(row.stateId) && row.colorpri > bestPriority) {
      bestRow = row
      bestPriority = row.colorpri
    }
  }
  return bestRow
}

/**
 * Resolves the local player's state-driven light colour (`0xRRGGBB`) per `D2Client 0x6FB221E3..0x6FB22203`,
 * or `undefined` when no colorshift state is active (`D2Client 0x6FB22225` resets to `255, 255, 255`).
 */
export function resolveStateLightColor113c(
  hasState: (stateId: number) => boolean,
): number | undefined {
  const row = resolveHighestStateColorShiftRow113c(hasState)
  if (!row) return undefined
  const [r, g, b] = row.lightRgb
  return (((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) >>> 0
}

/**
 * 1.13c overlay animation frame advancement (`D2Client 0x6FB1C1FF` / `0x6FB1C321`).
 */
export function computeOverlayLoopFrame113c(
  tick: number,
  totalFrames: number,
  animRate: number,
  loopWaitTimeMs = 0,
): number | null {
  const frames = Math.max(1, totalFrames)
  const rate = Math.max(1, animRate)
  const intTick = Math.floor(tick)
  if (!(loopWaitTimeMs > 0)) {
    const rawFrame = Math.floor((intTick * rate) / 16)
    return ((rawFrame % frames) + frames) % frames
  }
  const playTicks = Math.max(1, Math.ceil((frames * 16) / rate))
  const waitTicks = Math.max(0, Math.round(loopWaitTimeMs / 40))
  const cycleTicks = playTicks + waitTicks
  const cyclePos = ((intTick % cycleTicks) + cycleTicks) % cycleTicks
  if (cyclePos >= playTicks) {
    return null
  }
  return Math.min(frames - 1, Math.max(0, Math.floor((cyclePos * rate) / 16)))
}
