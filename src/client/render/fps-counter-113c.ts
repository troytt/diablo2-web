/**
 * The 1.13c client FPS counter 0x6fb0a9a0 (called once per rendered game frame at 0x6faf4392, after
 * the UI). Its value `[0x6fbcc2ac]` gates the lightning flash (`cmp 0xa; jb` @0x6fb306c2).
 *
 * ```c
 * DWORD now = GetTickCount();                                       // [0x6fb7ef5c]
 * if ((DWORD)(now - windowStart) <= 1000) frames++;                 // 0x6fb0a9de `ja`
 * else { windowStart = now; fps = frames; frames = 0; }             // 0x6fb0a9fa..0x6fb0aa09
 * ```
 *
 * All three globals are BSS (`windowStart` 0x6fbcc2b0, `frames` 0x6fbcc2b4, `fps` 0x6fbcc2ac) and are
 * never reset per game: the first call publishes 0, and `fps` stays 0 for the first second. The port
 * feeds integer milliseconds of `performance.now()` instead of `GetTickCount` (same algorithm).
 */
/** `D2Client.dll 0x6FAF23B1`: skip-rate averaging window in ms (`0xBB8` = 3000 ms, divided by 3). */
export const FPS_SKIP_WINDOW_MS_113C = 3000

/** `D2Client.dll 0x6FB0AAB8..0x6FB0AB23` (`D2gfx.#10078` video mode jump table at `0x6FB0ABE4`). */
export function videoModeLabel113c(gfxMode: number): string {
  switch (gfxMode) {
    case 1:
    case 2:
      return 'Software'
    case 3:
      return 'DirectDraw'
    case 4:
      return 'Glide'
    case 5:
      return 'OpenGL'
    case 6:
      return 'Direct3D'
    case 7:
      return 'RAVE'
    default:
      return 'Unknown'
  }
}

export class FpsCounter113c {
  /** 0x6fbcc2b0 */
  private windowStart = 0
  /** 0x6fbcc2b4 */
  private frames = 0
  /** 0x6fbcc2ac */
  private fpsValue = 0
  /** 0x6fbc9818 */
  private skipWindowStart = 0
  /** 0x6fbc9814 */
  private skippedFrames = 0
  /** 0x6fbc9810 */
  private skipValue = 0

  /** Frames counted in the last completed window (`[0x6fbcc2ac]`). */
  get fps(): number {
    return this.fpsValue
  }

  /** Average skipped frames/sec from the last completed 3-second window (`[0x6fbc9810]`). */
  get skip(): number {
    return this.skipValue
  }

  /** Record `count` skipped render frames (`D2Client.dll 0x6FAF4E94`). */
  recordSkippedFrames(count = 1): void {
    if (count > 0 && Number.isInteger(count)) {
      this.skippedFrames = (this.skippedFrames + count) | 0
    }
  }

  /**
   * One rendered frame at `nowMs` (integer milliseconds; the subtraction wraps like a DWORD).
   * Also rolls the 3000 ms skip counter window (`D2Client.dll 0x6FAF23A0..0x6FAF23FE`).
   *
   * @returns the published FPS value after this frame.
   */
  frame(nowMs: number): number {
    if (!Number.isInteger(nowMs) || nowMs < 0) throw new Error(`FpsCounter113c.frame: now ${String(nowMs)}`)
    const now = nowMs >>> 0
    if (((now - this.windowStart) >>> 0) <= 1000) {
      this.frames = (this.frames + 1) >>> 0
    } else {
      this.windowStart = now
      this.fpsValue = this.frames
      this.frames = 0
    }
    if (((now - this.skipWindowStart) >>> 0) > FPS_SKIP_WINDOW_MS_113C) {
      this.skipValue = Math.trunc(this.skippedFrames / 3)
      this.skipWindowStart = now
      this.skippedFrames = 0
    }
    return this.fpsValue
  }
}
