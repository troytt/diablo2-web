/**
 * Opt-in live wall-clock + monotonic-tick provider for `SEED_GenerateLoopSeed113c`
 * (`D2Common:0x6FD86760`, `_time64(0)` + `GetTickCount()`).
 *
 * Lives in the outer host runtime so deterministic kernel and host layers retain zero
 * `Date.now()` / `performance.now()` calls (Boundary Rule 4). Strictly erasable TypeScript
 * importing only `src/server-host/index.ts` (Boundary Rule 13).
 */

import type { SeedLoopClockProvider113c } from '../src/server-host/index.ts'

export const LIVE_SEED_LOOP_CLOCK_PROVIDER_113C: SeedLoopClockProvider113c = () => ({
  unixTimeSec: Math.floor(Date.now() / 1000) >>> 0,
  tickCountMs:
    (typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? Math.floor(performance.now())
      : Date.now()) >>> 0,
})
