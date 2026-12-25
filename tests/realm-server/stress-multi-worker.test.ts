/**
 * Phase 7 Multi-Worker Full-DRLG Stress Test (SPEC.md §8.4):
 * Runs `stress-multi-worker-driver.ts` under `./node_modules/.bin/tsx` so `startRealmServer`
 * launches real OS `node:worker_threads` shards (`workerMode: 'thread'`) sharing a single
 * `SharedArrayBuffer` 5-Act DRLG bundle across `16` (`> 12`) simultaneous full-DRLG games with
 * 16 active `/ws/game` clients ticking at 25 FPS (`40ms`) + periodic saves (`1000ms`), records
 * the full per-worker and aggregate tick latency histogram from `GET /admin/api/status`, and
 * verifies clean shutdown save integrity & zero lock leaks.
 */

import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { spawnWithGroupTimeout } from './daemon-test-helpers.ts'

const STRESS_METRICS_PREFIX = 'STRESS_MULTI_WORKER_METRICS:'

interface BucketEntry {
  readonly label: string
  readonly count: number
}

interface WorkerStressMetric {
  readonly workerId: number
  readonly threadId: number
  readonly mode: string
  readonly state: string
  readonly activeGames: number
  readonly activeClients: number
  readonly sharedDrlgBytes: number
  readonly totalTicks: number
  readonly overrunCount: number
  readonly overrunRate: number
  readonly avgMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly maxMs: number
  readonly buckets: readonly BucketEntry[]
}

interface StressMultiWorkerMetrics {
  readonly ok: boolean
  readonly config: {
    readonly concurrentGames: number
    readonly maxGamesPerWorker: number
    readonly maxWorkers: number
    readonly tickIntervalMs: number
    readonly sustainMs: number
    readonly periodicSaveIntervalMs: number
  }
  readonly elapsedMs: number
  readonly actualSustainMs: number
  readonly shutdownMs: number
  readonly isSharedArrayBuffer: boolean
  readonly sharedDrlgBytes: number
  readonly activeRooms: number
  readonly onlinePlayers: number
  readonly allRoomsHaveFullDrlg: boolean
  readonly workerCount: number
  readonly distinctWorkerIds: readonly number[]
  readonly distinctThreadIds: readonly number[]
  readonly distinctPositiveThreadIds: number
  readonly actionRounds: number
  readonly c2sActionsSent: number
  readonly earlyDisconnects: number
  readonly totalProtocolErrors: number
  readonly saves: {
    readonly beforeSustain: number
    readonly afterSustain: number
    readonly periodicSavesCompleted: number
    readonly explicitSweepPeriodicGames: number
    readonly beforeClose: number
    readonly afterClose: number
  }
  readonly tickHistogram: {
    readonly totalTicks: number
    readonly overrunCount: number
    readonly overrunRate: number
    readonly avgMs: number
    readonly p50Ms: number
    readonly p95Ms: number
    readonly p99Ms: number
    readonly maxMs: number
    readonly buckets: readonly BucketEntry[]
  }
  readonly workers: readonly WorkerStressMetric[]
  readonly rssMiB: number
  readonly heapUsedMiB: number
  readonly workerCrashCount: number
  readonly storageErrorCount: number
  readonly validD2sCount: number
  readonly statPersistedCount: number
  readonly invalidChars: readonly string[]
  readonly remainingLockFiles: number
  readonly unhandledRejections: readonly string[]
  readonly uncaughtExceptions: readonly string[]
}

async function runStressDriver(): Promise<StressMultiWorkerMetrics> {
  const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
  const driverPath = resolve(process.cwd(), 'tests', 'realm-server', 'stress-multi-worker-driver.ts')
  const { stdout, stderr } = await spawnWithGroupTimeout(runnerBin, [driverPath], {
    cwd: process.cwd(),
    timeoutMs: 140_000,
    maxBufferBytes: 8 * 1024 * 1024,
    env: process.env,
    label: 'stress-multi-worker-driver',
  })
  const line = stdout.split('\n').find((l) => l.startsWith(STRESS_METRICS_PREFIX))
  if (line === undefined) {
    throw new Error(
      `Missing ${STRESS_METRICS_PREFIX} line.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
    )
  }
  return JSON.parse(line.slice(STRESS_METRICS_PREFIX.length)) as StressMultiWorkerMetrics
}

describe('Phase 7: Multi-Worker Real OS worker_threads Full-DRLG Stress', () => {
  it('sustains >= 16 concurrent full-DRLG games across >= 2 real OS worker threads at 25 FPS with periodic saves, bounded tick latency, valid .d2s saves, and zero lock leaks', async () => {
    const metrics = await runStressDriver()
    // Emit structured JSON line for test logs and benchmark documentation.
    process.stdout.write(`${STRESS_METRICS_PREFIX}${JSON.stringify(metrics)}\n`)

    const expectedGames = metrics.config.concurrentGames
    expect(expectedGames).toBeGreaterThan(12)
    expect(metrics.unhandledRejections).toEqual([])
    expect(metrics.uncaughtExceptions).toEqual([])
    expect(metrics.invalidChars).toEqual([])
    expect(metrics.ok).toBe(true)

    // Single SharedArrayBuffer 5-Act DRLG bundle shared across all real OS worker threads.
    expect(metrics.isSharedArrayBuffer).toBe(true)
    expect(metrics.sharedDrlgBytes).toBeGreaterThan(10_000_000)
    expect(metrics.allRoomsHaveFullDrlg).toBe(true)
    expect(metrics.activeRooms).toBe(expectedGames)
    expect(metrics.onlinePlayers).toBe(expectedGames)

    expect(metrics.workerCount).toBeGreaterThanOrEqual(2)
    expect(metrics.distinctPositiveThreadIds).toBe(metrics.workerCount)
    let summedActiveGames = 0
    for (const w of metrics.workers) {
      expect(w.mode).toBe('thread')
      expect(w.state).toBe('ready')
      expect(w.threadId).toBeGreaterThan(0)
      expect(w.activeGames).toBeLessThanOrEqual(metrics.config.maxGamesPerWorker)
      expect(w.sharedDrlgBytes).toBe(metrics.sharedDrlgBytes)
      expect(w.totalTicks).toBeGreaterThan(0)
      expect(w.buckets.length).toBe(7)
      summedActiveGames += w.activeGames
    }
    expect(summedActiveGames).toBe(expectedGames)

    // Sustained 25 FPS ticking + bounded overrun rate.
    expect(metrics.tickHistogram.totalTicks).toBeGreaterThanOrEqual(metrics.workerCount * 25)
    expect(metrics.tickHistogram.buckets.length).toBe(7)
    expect(metrics.tickHistogram.p50Ms).toBeGreaterThanOrEqual(0)
    expect(metrics.tickHistogram.p95Ms).toBeGreaterThanOrEqual(metrics.tickHistogram.p50Ms)
    expect(metrics.tickHistogram.p99Ms).toBeGreaterThanOrEqual(metrics.tickHistogram.p95Ms)
    expect(metrics.tickHistogram.maxMs).toBeGreaterThanOrEqual(metrics.tickHistogram.p99Ms)
    expect(metrics.tickHistogram.overrunRate).toBeLessThanOrEqual(0.5)

    // Active client traffic, periodic save execution, dirty shutdown save flush, zero crashes/errors.
    expect(metrics.c2sActionsSent).toBeGreaterThanOrEqual(expectedGames * 5)
    expect(metrics.earlyDisconnects).toBe(0)
    expect(metrics.totalProtocolErrors).toBe(0)
    expect(metrics.saves.periodicSavesCompleted).toBeGreaterThan(0)
    expect(metrics.saves.afterClose).toBeGreaterThan(metrics.saves.beforeClose)
    expect(metrics.saves.afterClose).toBeGreaterThanOrEqual(expectedGames)
    expect(metrics.workerCrashCount).toBe(0)
    expect(metrics.storageErrorCount).toBe(0)
    expect(metrics.rssMiB).toBeGreaterThan(0)
    expect(metrics.validD2sCount).toBe(expectedGames)
    expect(metrics.statPersistedCount).toBe(expectedGames)
    expect(metrics.remainingLockFiles).toBe(0)
  }, 150_000)
})
