/**
 * Layer 3 Live `realm-server` Multiplayer Golden E2E Scenarios (`/ws/game`, dual-mode
 * `inline` + real OS `thread` workers).
 *
 * Exercises ALL 5 live multiplayer workflows in BOTH `workerMode: 'inline'` AND real OS
 * `workerMode: 'thread'` (via `./node_modules/.bin/tsx tests/realm-server/e2e-mp-golden-worker-driver.ts`):
 *   - E2E-1: 2P party cancel invite (`0x5E 0x07`), re-invite/accept (`0x8D`), `RunToTarget`
 *            (`0x10`), stitched Act 1 BFS to Blood Moor, shared Town Portal (`Obj 59`),
 *            shared party XP kill, clean `C2S 0x69` leave, and disk `.d2s` XP growth on BOTH players.
 *   - E2E-2: 2P socket `r01` into 2os `qui` (`C2S 0x28`) from `k9-core-socket-cube.d2s`,
 *            atomic Trade #1 (`qui(r01) + 250g <-> r02 + 100g`), mid-trade abrupt `ws.terminate()`
 *            Trade #2 rollback (`0x77 0x0c` + `0x5C`), and disk `.d2s` conservation + socketed `r01` on P2.
 *   - E2E-3: 2P hostility (`0x8C`), Blood Moor 17% PvP Fire Ball damage check & kill, ear drop,
 *            0 XP loss live & disk `.d2s`, `PLRMODE_DEAD` (`17`) -> `Resurrect` (`0x41`) town respawn,
 *            `>= 5,000ms` hostile TP cooldown return to town, unhostile & 60s re-hostile cooldown
 *            rejection (`S2C 0x5A 0x10`).
 *   - E2E-4: Mid-game `C2S 0x69` leave + stat/gold mutation + `.d2s` save + lock release +
 *            rejoin SAME live room with persisted mutated stats.
 *   - E2E-5: 4P simultaneous ground-item loot contention (single winner, 0 dupes across all 4
 *            `.d2s` saves) + public chat broadcast & private whisper isolation.
 */

import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnWithGroupTimeout } from './daemon-test-helpers.ts'
import {
  ALL_MP_GOLDEN_SCENARIO_IDS,
  createMpGoldenHarness,
  type MpGoldenHarness,
  type MpGoldenScenarioId,
  type MpGoldenScenarioSummary,
  type MpGoldenSuiteResult,
} from './e2e-mp-golden-runner.ts'

const RESULT_PREFIX = 'MP_GOLDEN_WORKER_RESULT:'

async function runThreadedWorkerDriver(
  onlyScenario?: MpGoldenScenarioId,
  timeoutMs = 240_000,
): Promise<MpGoldenSuiteResult> {
  const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
  const driverPath = resolve(
    process.cwd(),
    'tests',
    'realm-server',
    'e2e-mp-golden-worker-driver.ts',
  )
  const args =
    onlyScenario !== undefined ? [driverPath, '--scenario', onlyScenario] : [driverPath]
  const { stdout, stderr } = await spawnWithGroupTimeout(runnerBin, args, {
    cwd: process.cwd(),
    timeoutMs,
    maxBufferBytes: 8 * 1024 * 1024,
    label: `e2e-mp-golden-worker-driver(${onlyScenario ?? 'all'})`,
  })
  const line = stdout.split('\n').find((l) => l.startsWith(RESULT_PREFIX))
  if (line === undefined) {
    throw new Error(
      `Missing ${RESULT_PREFIX} marker from worker driver.\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`,
    )
  }
  return JSON.parse(line.slice(RESULT_PREFIX.length)) as MpGoldenSuiteResult
}

describe('Realm-Server E2E MP Golden Scenarios [workerMode=inline]', () => {
  let harness!: MpGoldenHarness
  const completed: MpGoldenScenarioSummary[] = []

  beforeAll(async () => {
    harness = await createMpGoldenHarness('inline')
  }, 45_000)

  afterAll(async () => {
    if (harness !== undefined) {
      try {
        if (completed.length > 0) {
          const telemetry = await harness.verifyTelemetry(completed)
          expect(telemetry.workerCrashCount).toBe(0)
          expect(telemetry.storageErrorCount).toBe(0)
        }
      } finally {
        await harness.close()
      }
    }
  }, 30_000)

  it('E2E-1: 2P party cancel invite (0x5E 0x07), re-invite/accept (0x8D), RunToTarget (0x10), shared TP, shared XP & .d2s XP growth', async () => {
    const res = await harness.runScenario('e2e-1')
    completed.push(res)
    expect(res.passed).toBe(true)
    expect(res.workerMode).toBe('inline')
    expect(Number(res.details.p1XpGain)).toBeGreaterThan(0)
    expect(Number(res.details.p2XpGain)).toBeGreaterThan(0)
    expect(Number(res.details.townPortalId)).toBeGreaterThan(0)
  }, 120_000)

  it('E2E-2: 2P socket r01 into 2os qui + atomic trade + mid-trade abrupt WS disconnect rollback with socketed .d2s conservation', async () => {
    const res = await harness.runScenario('e2e-2')
    completed.push(res)
    expect(res.passed).toBe(true)
    expect(res.workerMode).toBe('inline')
    expect(res.details.p2SocketedCodes).toEqual(['r01'])
  }, 120_000)

  it('E2E-3: 2P hostility, 17% PvP Fire Ball kill, ear drop, 0 XP loss, PLRMODE_DEAD->Resurrect respawn, hostile TP, unhostile & 60s cooldown rejection', async () => {
    const res = await harness.runScenario('e2e-3')
    completed.push(res)
    expect(res.passed).toBe(true)
    expect(res.workerMode).toBe('inline')
    expect(Number(res.details.firstHitPvpDamage)).toBeGreaterThanOrEqual(40)
    expect(Number(res.details.firstHitPvpDamage)).toBeLessThanOrEqual(65)
    expect(Number(res.details.p2LifeAfterFirstHit)).toBeGreaterThan(0)
    expect(Number(res.details.earItemId)).toBeGreaterThan(0)
    expect(res.details.earName).toMatch(/^MpPvpB/)
  }, 120_000)

  it('E2E-4: mid-game C2S 0x69 leave + mutated .d2s save + lock release + rejoin SAME live room with persisted state', async () => {
    const res = await harness.runScenario('e2e-4')
    completed.push(res)
    expect(res.passed).toBe(true)
    expect(res.workerMode).toBe('inline')
    expect(res.details.persistedGold).toBe(2490)
    expect(res.details.rejoinedGold).toBe(2490)
  }, 120_000)

  it('E2E-5: 4P simultaneous loot contention (single winner, 0 dupes) + public chat & private whisper isolation', async () => {
    const res = await harness.runScenario('e2e-5')
    completed.push(res)
    expect(res.passed).toBe(true)
    expect(res.workerMode).toBe('inline')
    expect(res.details.totalR01Owned).toBe(1)
  }, 120_000)
})

describe('Realm-Server E2E MP Golden Scenarios [workerMode=thread]', () => {
  let threadSuite!: MpGoldenSuiteResult
  const byId = new Map<MpGoldenScenarioId, MpGoldenScenarioSummary>()

  beforeAll(async () => {
    threadSuite = await runThreadedWorkerDriver(undefined, 270_000)
    for (const sc of threadSuite.scenarios) {
      byId.set(sc.scenarioId, sc)
    }
  }, 280_000)

  it('runs on genuine OS worker threads (workerMode=thread, threadId > 0, 0 crashes, 0 storage errors)', () => {
    expect(threadSuite.ok).toBe(true)
    expect(threadSuite.workerMode).toBe('thread')
    expect(threadSuite.workerCrashCount).toBe(0)
    expect(threadSuite.storageErrorCount).toBe(0)
    expect(threadSuite.threadIds.length).toBeGreaterThanOrEqual(1)
    for (const tid of threadSuite.threadIds) {
      expect(tid).toBeGreaterThan(0)
    }
    expect(threadSuite.scenarios.map((s) => s.scenarioId)).toEqual(ALL_MP_GOLDEN_SCENARIO_IDS)
  })

  it('E2E-1 [thread]: 2P party cancel invite, re-invite/accept, RunToTarget, shared TP, shared XP & .d2s XP growth', () => {
    const res = byId.get('e2e-1')
    expect(res).toBeDefined()
    expect(res!.passed).toBe(true)
    expect(res!.workerMode).toBe('thread')
    expect(res!.roomThreadIds.length).toBeGreaterThan(0)
    expect(res!.roomThreadIds.every((tid) => tid > 0)).toBe(true)
    expect(Number(res!.details.p1XpGain)).toBeGreaterThan(0)
    expect(Number(res!.details.p2XpGain)).toBeGreaterThan(0)
    expect(Number(res!.details.townPortalId)).toBeGreaterThan(0)
  })

  it('E2E-2 [thread]: 2P socket r01 into 2os qui + atomic trade + abrupt WS disconnect rollback with socketed .d2s conservation', () => {
    const res = byId.get('e2e-2')
    expect(res).toBeDefined()
    expect(res!.passed).toBe(true)
    expect(res!.workerMode).toBe('thread')
    expect(res!.roomThreadIds.length).toBeGreaterThan(0)
    expect(res!.roomThreadIds.every((tid) => tid > 0)).toBe(true)
    expect(res!.details.p2SocketedCodes).toEqual(['r01'])
  })

  it('E2E-3 [thread]: 2P hostility, 17% PvP Fire Ball kill, ear drop, 0 XP loss, PLRMODE_DEAD->Resurrect respawn, hostile TP, unhostile & 60s cooldown rejection', () => {
    const res = byId.get('e2e-3')
    expect(res).toBeDefined()
    expect(res!.passed).toBe(true)
    expect(res!.workerMode).toBe('thread')
    expect(res!.roomThreadIds.length).toBeGreaterThan(0)
    expect(res!.roomThreadIds.every((tid) => tid > 0)).toBe(true)
    expect(Number(res!.details.firstHitPvpDamage)).toBeGreaterThanOrEqual(40)
    expect(Number(res!.details.firstHitPvpDamage)).toBeLessThanOrEqual(65)
    expect(Number(res!.details.p2LifeAfterFirstHit)).toBeGreaterThan(0)
    expect(Number(res!.details.earItemId)).toBeGreaterThan(0)
    expect(res!.details.earName).toMatch(/^MpPvpB/)
  })

  it('E2E-4 [thread]: mid-game C2S 0x69 leave + mutated .d2s save + lock release + rejoin SAME live room with persisted state', () => {
    const res = byId.get('e2e-4')
    expect(res).toBeDefined()
    expect(res!.passed).toBe(true)
    expect(res!.workerMode).toBe('thread')
    expect(res!.roomThreadIds.length).toBeGreaterThan(0)
    expect(res!.roomThreadIds.every((tid) => tid > 0)).toBe(true)
    expect(res!.details.persistedGold).toBe(2490)
    expect(res!.details.rejoinedGold).toBe(2490)
  })

  it('E2E-5 [thread]: 4P simultaneous loot contention (single winner, 0 dupes) + public chat & private whisper isolation', () => {
    const res = byId.get('e2e-5')
    expect(res).toBeDefined()
    expect(res!.passed).toBe(true)
    expect(res!.workerMode).toBe('thread')
    expect(res!.roomThreadIds.length).toBeGreaterThan(0)
    expect(res!.roomThreadIds.every((tid) => tid > 0)).toBe(true)
    expect(res!.details.totalR01Owned).toBe(1)
  })
})
