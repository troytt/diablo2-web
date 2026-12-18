/**
 * Real OS `node:worker_threads` sharding integration test (SPEC.md §6.2):
 * Spawns `>= 5` concurrent full-DRLG games with `maxGamesPerWorker: 2` across `>= 3` real OS
 * worker threads (distinct positive `threadId`s) sharing a single `SharedArrayBuffer` DRLG
 * bundle, enters live clients across 3 separate shards, verifies cross-shard S2C broadcasts and
 * tick telemetry, and checks clean lock release & teardown.
 */

import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const RESULT_PREFIX = 'REALM_DRIVER_RESULT:'

interface ShardingDriverResult {
  readonly ok: boolean
  readonly isSharedArrayBuffer: boolean
  readonly sharedDrlgBytes: number
  readonly roomCount: number
  readonly allRoomsHaveFullDrlg: boolean
  readonly distinctWorkerIds: readonly number[]
  readonly distinctThreadIds: readonly number[]
  readonly workerSummary: ReadonlyArray<{
    readonly workerId: number
    readonly threadId: number
    readonly mode: string
    readonly activeGames: number
    readonly sharedDrlgBytes: number
    readonly tickCount: number
  }>
  readonly joinedClientStates: readonly string[]
  readonly broadcastInGameRecipients: number
  readonly receivedBroadcasts: readonly boolean[]
  readonly remainingLocksAfterLeave: number
}

function runRealWorkerDriver(mode: 'sharding'): Promise<ShardingDriverResult> {
  const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
  const driverPath = resolve(process.cwd(), 'tests', 'realm-server', 'real-worker-driver.ts')
  return new Promise((resolveRun, rejectRun) => {
    execFile(
      runnerBin,
      [driverPath, mode],
      { cwd: process.cwd(), timeout: 90_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err !== null) {
          rejectRun(new Error(`real-worker-driver(${mode}) failed: ${err.message}\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`))
          return
        }
        const line = stdout
          .split('\n')
          .find((l) => l.startsWith(RESULT_PREFIX))
        if (line === undefined) {
          rejectRun(new Error(`Missing result marker from real-worker-driver(${mode}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
          return
        }
        resolveRun(JSON.parse(line.slice(RESULT_PREFIX.length)) as ShardingDriverResult)
      },
    )
  })
}

describe('Phase 5: Real OS worker_threads Sharding (SharedArrayBuffer DRLG)', () => {
  it('shards 5 full-DRLG games across >= 3 distinct OS worker threads sharing one SharedArrayBuffer and serves active clients on each shard', async () => {
    const res = await runRealWorkerDriver('sharding')

    expect(res.ok).toBe(true)
    expect(res.isSharedArrayBuffer).toBe(true)
    expect(res.sharedDrlgBytes).toBeGreaterThan(10_000_000)
    expect(res.roomCount).toBe(5)
    expect(res.allRoomsHaveFullDrlg).toBe(true)

    // Must have >= 3 real OS worker threads with distinct positive threadIds and <= 2 games each!
    expect(res.distinctWorkerIds.length).toBeGreaterThanOrEqual(3)
    expect(res.distinctThreadIds.length).toBeGreaterThanOrEqual(3)
    for (const tid of res.distinctThreadIds) {
      expect(tid).toBeGreaterThan(0)
    }
    expect(res.workerSummary.length).toBeGreaterThanOrEqual(3)
    for (const w of res.workerSummary) {
      expect(w.mode).toBe('thread')
      expect(w.threadId).toBeGreaterThan(0)
      expect(w.activeGames).toBeLessThanOrEqual(2)
      expect(w.sharedDrlgBytes).toBe(res.sharedDrlgBytes)
      expect(w.tickCount).toBeGreaterThan(0)
    }

    // All 3 live clients on 3 distinct OS threads entered game and received S2C 0x26 broadcast!
    expect(res.joinedClientStates.length).toBe(3)
    for (const st of res.joinedClientStates) {
      expect(st === 'ingame' || st === 'inGame').toBe(true)
    }
    expect(res.broadcastInGameRecipients).toBe(3)
    expect(res.receivedBroadcasts).toEqual([true, true, true])
    expect(res.remainingLocksAfterLeave).toBe(0)
  }, 95_000)
})
