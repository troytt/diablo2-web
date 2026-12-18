/**
 * Scheduler, 25 FPS drift-compensated tick latency histogram, least-loaded shard assignment,
 * overrun detection, and periodic save coordination tests (SPEC.md §6.2).
 */

import { afterEach, describe, expect, it } from 'vitest'
import {
  InMemoryAccountStore,
  InMemoryCharacterLockStore,
  InMemoryCharacterStore,
  InMemoryLadderStore,
  RealmDomainError,
  type RealmStorage,
} from '../../src/server-host/index.ts'
import {
  RealmLogger,
  RealmWorkerHost,
  SaveCoordinator,
  TICK_HISTOGRAM_LABELS,
  TickLatencyTracker,
  WorkerScheduler,
  mergeTickHistograms,
  type RealmLogEntry,
  type WorkerToMainMessage,
} from '../../realm-server/index.ts'
import { waitUntil } from './daemon-test-helpers.ts'

function createInMemoryStorage(): RealmStorage {
  return {
    accounts: new InMemoryAccountStore(),
    characters: new InMemoryCharacterStore(),
    locks: new InMemoryCharacterLockStore(),
    ladder: new InMemoryLadderStore(),
    stats: { getStorageErrorCount: () => 0 },
  }
}

describe('Phase 5: Scheduler, Tick Telemetry & Periodic Save Coordination', () => {
  const schedulersToClose: WorkerScheduler[] = []

  afterEach(async () => {
    while (schedulersToClose.length > 0) {
      const s = schedulersToClose.pop()!
      await s.shutdown()
    }
  })

  it('classifies tick durations into the 7 fixed histogram buckets and tracks overruns + percentiles', () => {
    const tracker = new TickLatencyTracker(40)
    // Exact coverage of all 7 buckets: <1, <5, <10, <20, <30, <40, >=40
    expect(tracker.record(0.4)).toBe(false) // <1ms
    expect(tracker.record(2.5)).toBe(false) // <5ms
    expect(tracker.record(7.0)).toBe(false) // <10ms
    expect(tracker.record(15.0)).toBe(false) // <20ms
    expect(tracker.record(25.0)).toBe(false) // <30ms
    expect(tracker.record(39.9)).toBe(false) // <40ms
    expect(tracker.record(40.0)).toBe(false) // >=40ms bucket, not strictly > 40ms budget
    expect(tracker.record(55.5)).toBe(true) // >=40ms bucket AND overrun!

    const snap = tracker.snapshot()
    expect(snap.labels).toEqual([...TICK_HISTOGRAM_LABELS])
    expect(snap.counts).toEqual([1, 1, 1, 1, 1, 1, 2])
    expect(snap.tickCount).toBe(8)
    expect(snap.overrunCount).toBe(1)
    expect(snap.maxMs).toBe(55.5)
    expect(snap.p50Ms).toBe(15)
    expect(snap.p99Ms).toBe(55.5)
    expect(snap.avgMs).toBeGreaterThan(20)

    const merged = mergeTickHistograms([snap, snap])
    expect(merged.tickCount).toBe(16)
    expect(merged.overrunCount).toBe(2)
    expect(merged.counts).toEqual([2, 2, 2, 2, 2, 2, 4])
    expect(merged.maxMs).toBe(55.5)
  })

  it('drift-compensates 25 FPS tick delays and emits tick_overrun telemetry when exceeding 40ms', () => {
    const emitted: WorkerToMainMessage[] = []
    let perfNow = 1_000
    let epochNow = 1_700_000_000_000
    let tickCostMs = 12
    let perfCallsInStep = 0

    const host = new RealmWorkerHost({
      init: {
        workerId: 0,
        tickIntervalMs: 40,
        drlgBundle: null,
        enableBattleNetEvents: false,
        ladderSeasonStart: { lo: 0, hi: 0 },
        emptyGameCheckIntervalMs: 60_000,
        allowTestFaultInjection: false,
      },
      threadId: 0,
      mode: 'inline',
      autoStartTimer: false,
      nowPerfMs: () => {
        perfCallsInStep++
        // On the 2nd call inside stepAllGamesOnce (after stepping), advance by tickCostMs.
        if (perfCallsInStep % 2 === 0) {
          perfNow += tickCostMs
        }
        return perfNow
      },
      nowEpochMs: () => epochNow,
      postMessage: (msg) => {
        emitted.push(msg)
      },
    })

    // Initialize drift target to 0 + 40 via stall snap check, then verify steady-state compensation.
    const snapped = host.computeNextTickDelayMs(1_000)
    expect(snapped).toBe(0) // target snapped to 1_000
    // Next tick ends at 1_012 (took 12ms) -> target is 1_040 -> delay must be 28ms!
    expect(host.computeNextTickDelayMs(1_012)).toBe(28)
    // Next tick ends at 1_045 (5ms late) -> target is 1_080 -> delay compensates down to 35ms!
    expect(host.computeNextTickDelayMs(1_045)).toBe(35)
    // Extreme stall (300ms late > 4*40ms): snaps target forward instead of accumulating unbounded debt.
    expect(host.computeNextTickDelayMs(1_400)).toBe(0)
    expect(host.computeNextTickDelayMs(1_410)).toBe(30)

    // Create a synthetic game and step one normal tick (12ms) and one overrun tick (58ms).
    host.handleMessage({
      type: 'create_game',
      reqId: 1,
      game: {
        gameId: 1,
        name: 'TickTest',
        difficulty: 0,
        expansion: true,
        hardcore: false,
        ladder: false,
        maxPlayers: 8,
        initSeed: 1234,
        objectSeed: 5678,
        gameData: 1,
      },
    })
    perfCallsInStep = 0
    tickCostMs = 12
    const r1 = host.stepAllGamesOnce(epochNow)
    expect(r1.overrun).toBe(false)
    expect(r1.durationMs).toBe(12)

    perfNow += 2_000
    epochNow += 2_000
    tickCostMs = 58
    const r2 = host.stepAllGamesOnce(epochNow)
    expect(r2.overrun).toBe(true)
    expect(r2.durationMs).toBe(58)

    const overruns = emitted.filter((m) => m.type === 'tick_overrun')
    expect(overruns.length).toBe(1)
    if (overruns[0]?.type === 'tick_overrun') {
      expect(overruns[0].durationMs).toBe(58)
      expect(overruns[0].budgetMs).toBe(40)
      expect(overruns[0].overrunCount).toBe(1)
    }

    const stats = host.getStatsSnapshot()
    expect(stats.histogram.tickCount).toBe(2)
    expect(stats.histogram.overrunCount).toBe(1)
    expect(stats.histogram.maxMs).toBe(58)

    host.dispose()
  })

  it('places new games on the least-loaded shard, scales up to maxWorkers, and rejects with SERVER_FULL past cap', async () => {
    const logs: RealmLogEntry[] = []
    const logger = new RealmLogger({ level: 'debug', sink: (e) => logs.push(e) })
    const scheduler = new WorkerScheduler({
      workerMode: 'inline',
      maxGamesPerWorker: 2,
      maxWorkers: 3,
      tickIntervalMs: 40,
      drlgBundle: null,
      enableBattleNetEvents: false,
      ladderSeasonStart: { lo: 0, hi: 0 },
      emptyGameCheckIntervalMs: 60_000,
      logger,
      handlers: {
        onS2cBytes: () => {},
        onClientRejected: () => {},
        onClientDisconnected: () => {},
        onRealmCallback: () => {},
        onGameClosed: () => {},
        onWorkerCrash: () => {},
      },
    })
    schedulersToClose.push(scheduler)
    await scheduler.start()

    const mkGame = (id: number) => ({
      gameId: id,
      name: `Room${id}`,
      difficulty: 0 as const,
      expansion: true,
      hardcore: false,
      ladder: false,
      maxPlayers: 8,
      initSeed: 100 + id,
      objectSeed: 200 + id,
      gameData: id,
    })

    // 5 games with maxGamesPerWorker=2 -> spawns 3 shards: w0(2), w1(2), w2(1)
    const a1 = await scheduler.createGame(mkGame(1))
    const a2 = await scheduler.createGame(mkGame(2))
    const a3 = await scheduler.createGame(mkGame(3))
    const a4 = await scheduler.createGame(mkGame(4))
    const a5 = await scheduler.createGame(mkGame(5))
    expect(a1.workerId).toBe(0)
    expect(a2.workerId).toBe(0)
    expect(a3.workerId).toBe(1)
    expect(a4.workerId).toBe(1)
    expect(a5.workerId).toBe(2)
    expect(scheduler.activeWorkerCount).toBe(3)

    // Close both games on worker 0 -> worker 0 now has 0 games (least-loaded vs w1:2, w2:1)
    await scheduler.endGame(1)
    await scheduler.endGame(2)
    const a6 = await scheduler.createGame(mkGame(6))
    expect(a6.workerId).toBe(0) // picks least-loaded shard (0 < 1 < 2)!

    // Fill remaining 2 slots: w0(1) & w2(1) -> tiebreak picks w0, then w2.
    const a7 = await scheduler.createGame(mkGame(7))
    const a8 = await scheduler.createGame(mkGame(8))
    expect(a7.workerId).toBe(0)
    expect(a8.workerId).toBe(2)

    // All 3 workers at 2/2 -> 7th concurrent game must reject with 503 SERVER_FULL!
    let caught: unknown
    try {
      await scheduler.createGame(mkGame(9))
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RealmDomainError)
    expect((caught as RealmDomainError).code).toBe('SERVER_FULL')
    expect((caught as RealmDomainError).httpStatus).toBe(503)
  })

  it('coordinates periodic save interval with kernel native 8192-frame save (SaveUnchanged resets deadline)', () => {
    let now = 1_000_000
    const logger = new RealmLogger({ level: 'silent' })
    const coord = new SaveCoordinator({
      storage: createInMemoryStorage(),
      logger,
      clock: { nowMs: () => now },
      periodicSaveIntervalMs: 300_000,
    })

    const activeGames = new Set<number>([1, 2]) // game 3 is empty
    coord.recordGameCreated(1, now)
    coord.recordGameCreated(2, now)
    coord.recordGameCreated(3, now)

    // At +200s: native kernel 8192-frame save reports SaveUnchanged for game 1.
    now += 200_000
    coord.recordSaveActivity(1, now)
    expect(coord.getGamesDueForPeriodicSave(now, (gid) => activeGames.has(gid))).toEqual([])

    // At +310s (110s after game 1's kernel save, 310s after game 2's creation):
    // ONLY game 2 is due! Game 1 is skipped (no redundant back-to-back save), game 3 is empty.
    now += 110_000
    expect(coord.getGamesDueForPeriodicSave(now, (gid) => activeGames.has(gid))).toEqual([2])

    // At +505s (305s after game 1's kernel save): game 1 is now due.
    coord.recordSaveActivity(2, now)
    now += 195_000
    expect(coord.getGamesDueForPeriodicSave(now, (gid) => activeGames.has(gid))).toEqual([1])

    // When periodicSaveIntervalMs === 0, host defers strictly to kernel's 8192-frame cadence.
    const kernelOnly = new SaveCoordinator({
      storage: createInMemoryStorage(),
      logger,
      clock: { nowMs: () => now },
      periodicSaveIntervalMs: 0,
    })
    kernelOnly.recordGameCreated(10, 0)
    expect(kernelOnly.getGamesDueForPeriodicSave(9_999_999, () => true)).toEqual([])

    // I4: Closed gameIds must never leak back into periodic save tracking on late SaveUnchanged.
    expect(coord.trackedGameCount).toBe(3)
    coord.removeGame(1)
    coord.removeGame(2)
    coord.removeGame(3)
    expect(coord.trackedGameCount).toBe(0)
    coord.recordSaveActivity(1, now + 1_000)
    coord.recordSaveActivity(999, now + 1_000)
    expect(coord.trackedGameCount).toBe(0)
  })

  it('applies exponential backoff and halts auto-respawn past maxConsecutiveWorkerCrashes (C4)', async () => {
    const logs: RealmLogEntry[] = []
    const logger = new RealmLogger({ level: 'debug', sink: (e) => logs.push(e) })
    const scheduler = new WorkerScheduler({
      workerMode: 'inline',
      maxGamesPerWorker: 2,
      maxWorkers: 2,
      minWorkers: 1,
      tickIntervalMs: 40,
      drlgBundle: null,
      enableBattleNetEvents: false,
      ladderSeasonStart: { lo: 0, hi: 0 },
      emptyGameCheckIntervalMs: 60_000,
      workerCrashRespawnDelayMs: 15,
      workerCrashMaxRespawnDelayMs: 100,
      maxConsecutiveWorkerCrashes: 3,
      workerHealthyResetMs: 10_000,
      allowTestFaultInjection: true,
      logger,
      handlers: {
        onS2cBytes: () => {},
        onClientRejected: () => {},
        onClientDisconnected: () => {},
        onRealmCallback: () => {},
        onGameClosed: () => {},
        onWorkerCrash: () => {},
      },
    })
    schedulersToClose.push(scheduler)
    await scheduler.start()

    // Crash #1 (worker 0) -> schedules replacement worker 1 with 15ms delay.
    await scheduler.forceCrashWorkerForTest(0, 11)
    await waitUntil(() => scheduler.getWorkerStats().some((w) => w.workerId === 1), 2_000, 10, 'respawn worker 1')
    expect(scheduler.isRespawnHalted).toBe(false)
    expect(scheduler.scheduledRespawnDelaysMs).toEqual([15])

    // Crash #2 (worker 1) -> schedules replacement worker 2 with 30ms delay (2^1 * 15).
    await scheduler.forceCrashWorkerForTest(1, 12)
    await waitUntil(() => scheduler.getWorkerStats().some((w) => w.workerId === 2), 2_000, 10, 'respawn worker 2')
    expect(scheduler.isRespawnHalted).toBe(false)
    expect(scheduler.scheduledRespawnDelaysMs).toEqual([15, 30])

    // Crash #3 (worker 2) -> hits circuit breaker (maxConsecutiveWorkerCrashes = 3), halts auto-respawn!
    await scheduler.forceCrashWorkerForTest(2, 13)
    expect(scheduler.isRespawnHalted).toBe(true)
    expect(scheduler.consecutiveCrashes).toBe(3)
    expect(scheduler.workerCrashCount).toBe(3)
    expect(scheduler.scheduledRespawnDelaysMs).toEqual([15, 30])

    // Wait past what a 3rd backoff (60ms) would have been and confirm zero new worker spawned.
    await new Promise<void>((res) => setTimeout(res, 110))
    expect(scheduler.activeWorkerCount).toBe(0)
    expect(scheduler.workerRespawnCount).toBe(2)

    const haltAlerts = logs.filter((l) => l.level === 'error' && l.alert === 'WORKER_RESPAWN_HALTED')
    expect(haltAlerts.length).toBe(1)
    expect(haltAlerts[0]!.maxConsecutiveWorkerCrashes).toBe(3)
  })
})
