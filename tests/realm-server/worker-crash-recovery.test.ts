/**
 * Real OS `node:worker_threads` abnormal crash recovery test (SPEC.md §6.2):
 * Terminates an active OS worker thread abnormally (`process.exit(42)`), verifying:
 * - Bound `/ws/game` client closes cleanly with RFC 6455 `1011`
 * - Crashed worker's games are removed from `GameDirectoryService`
 * - Corrupt live `.d2s` is automatically restored from the latest valid backup
 * - Character lock owned by crashed `workerId` is released
 * - `workerCrashCount` increments and structured `level: "error"` alerts emit
 * - Fresh replacement worker thread auto-respawns while sibling worker remains unaffected
 * - Disconnected player immediately rejoins on a live replacement worker thread
 */

import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const RESULT_PREFIX = 'REALM_DRIVER_RESULT:'

interface CrashDriverResult {
  readonly ok: boolean
  readonly crashedWorkerId: number
  readonly crashedThreadId: number
  readonly healthyWorkerId: number
  readonly healthyThreadId: number
  readonly playerACloseCodes: readonly number[]
  readonly roomsAfterCrashNames: readonly string[]
  readonly checksumValid: boolean
  readonly restoredParseOk: boolean
  readonly restoredGold: number
  readonly workerCrashCount: number
  readonly replacementWorkerIds: readonly number[]
  readonly replacementThreadIds: readonly number[]
  readonly playerBState: string
  readonly playerBBroadcastRecipients: number
  readonly playerBReceivedBroadcast: boolean
  readonly rejoinState: string
  readonly rejoinWorkerId: number
  readonly rejoinThreadId: number
  readonly errorAlerts: readonly string[]
}

function runCrashDriver(): Promise<CrashDriverResult> {
  const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
  const driverPath = resolve(process.cwd(), 'tests', 'realm-server', 'real-worker-driver.ts')
  return new Promise((resolveRun, rejectRun) => {
    execFile(
      runnerBin,
      [driverPath, 'crash'],
      { cwd: process.cwd(), timeout: 90_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err !== null) {
          rejectRun(new Error(`real-worker-driver(crash) failed: ${err.message}\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`))
          return
        }
        const line = stdout
          .split('\n')
          .find((l) => l.startsWith(RESULT_PREFIX))
        if (line === undefined) {
          rejectRun(new Error(`Missing result marker from real-worker-driver(crash).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
          return
        }
        resolveRun(JSON.parse(line.slice(RESULT_PREFIX.length)) as CrashDriverResult)
      },
    )
  })
}

describe('Phase 5: Real OS worker_threads Crash Supervision & Recovery', () => {
  it('closes affected /ws/game with 1011, removes crashed games, restores corrupt .d2s from backup, releases locks, isolates sibling shard, respawns worker, and allows immediate rejoin', async () => {
    const res = await runCrashDriver()

    expect(res.ok).toBe(true)
    expect(res.crashedThreadId).toBeGreaterThan(0)
    expect(res.healthyThreadId).toBeGreaterThan(0)
    expect(res.crashedWorkerId).not.toBe(res.healthyWorkerId)
    expect(res.crashedThreadId).not.toBe(res.healthyThreadId)

    // 1. Affected /ws/game closed with exact code 1011.
    expect(res.playerACloseCodes).toContain(1011)

    // 2. Crashed room removed; healthy sibling room preserved.
    expect(res.roomsAfterCrashNames).not.toContain('DoomedRoom')
    expect(res.roomsAfterCrashNames).toContain('HealthyRoom')

    // 3. Corrupt live .d2s auto-restored from valid backup.
    expect(res.checksumValid).toBe(true)
    expect(res.restoredParseOk).toBe(true)
    expect(res.restoredGold).toBe(1234)

    // 4. Crash counter, structured error alerts, and fresh replacement OS worker thread!
    expect(res.workerCrashCount).toBe(1)
    expect(res.errorAlerts).toContain('WORKER_CRASH')
    expect(res.errorAlerts).toContain('CORRUPT_SAVE_RESTORED')
    expect(res.errorAlerts).toContain('WORKER_CRASH_RECOVERED')
    expect(res.replacementWorkerIds.length).toBeGreaterThanOrEqual(1)
    expect(res.replacementThreadIds.every((id) => id > 0 && id !== res.crashedThreadId)).toBe(true)

    // 5. Sibling worker shard was completely unaffected.
    expect(res.playerBState).toBe('ingame')
    expect(res.playerBBroadcastRecipients).toBe(1)
    expect(res.playerBReceivedBroadcast).toBe(true)

    // 6. Released lock allowed immediate rejoin on freshly spawned replacement worker!
    expect(res.rejoinState).toBe('ingame')
    expect(res.rejoinWorkerId).not.toBe(res.crashedWorkerId)
    expect(res.rejoinThreadId).toBeGreaterThan(0)
  }, 95_000)
})
