/**
 * Phase 7 Multi-Worker Full-DRLG Stress Driver (SPEC.md §8.4).
 *
 * Invoked via `./node_modules/.bin/tsx tests/realm-server/stress-multi-worker-driver.ts` so
 * `workerMode: 'thread'` spawns genuine OS `node:worker_threads` shards sharing a single
 * `SharedArrayBuffer` 5-Act DRLG bundle (zero `execArgv`, zero banned loader imports).
 *
 * Environment overrides:
 *   - `REALM_STRESS_GAMES` (default `16`, must be `> 12`)
 *   - `REALM_STRESS_MAX_GAMES_PER_WORKER` (default `6`)
 *   - `REALM_STRESS_MAX_WORKERS` (default `4`)
 *   - `REALM_STRESS_DURATION_MS` (default `2500`)
 *   - `REALM_STRESS_PERIODIC_SAVE_MS` (default `1000`)
 *
 * Emits a single parseable JSON line prefixed with `STRESS_MULTI_WORKER_METRICS:`.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  type CharClassId,
  type GameServerAdapter,
  type RealmOnlineFlow,
} from '../../src/netproto/index.ts'
import { startRealmServer, type RealmServerHandle } from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

export const STRESS_METRICS_PREFIX = 'STRESS_MULTI_WORKER_METRICS:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const ADMIN_TOKEN = 'phase7-stress-multi-worker-admin-token-3c8b21f0'
const CHAR_SUFFIXES = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function parseEnvInt(
  raw: string | undefined,
  label: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim().length === 0) return fallback
  const parsed = Number.parseInt(raw.trim(), 10)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`Invalid ${label}="${raw}": expected integer in [${min}, ${max}]`)
  }
  return parsed
}

function roundNum(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function listLockFilesOnDisk(dataDir: string): string[] {
  const locksDir = join(dataDir, 'locks')
  if (!existsSync(locksDir)) return []
  return readdirSync(locksDir).filter((name) => name.endsWith('.lock.json'))
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

interface AdminHistogramPayload {
  readonly labels: readonly string[]
  readonly counts: readonly number[]
  readonly buckets: ReadonlyArray<{ readonly label: string; readonly count: number }>
  readonly tickCount: number
  readonly overrunCount: number
  readonly avgMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly maxMs: number
}

interface AdminStatusPayload {
  readonly ok: boolean
  readonly status: {
    readonly activeGames: number
    readonly onlinePlayers: number
    readonly workerCrashCount: number
    readonly workerRespawnCount: number
    readonly storageErrorCount: number
    readonly totalOverrunCount: number
    readonly sharedDrlgBytes: number
    readonly memoryUsage: {
      readonly rss: number
      readonly heapTotal: number
      readonly heapUsed: number
      readonly external: number
    }
    readonly tickHistogram: AdminHistogramPayload
    readonly workers: ReadonlyArray<{
      readonly workerId: number
      readonly threadId: number
      readonly mode: string
      readonly state: string
      readonly activeGames: number
      readonly activeClients: number
      readonly sharedDrlgBytes: number
      readonly histogram: AdminHistogramPayload
    }>
  }
}

interface StressClientEntry {
  readonly idx: number
  readonly username: string
  readonly charName: string
  readonly gameName: string
  initialStrength: number
  readonly flow: RealmOnlineFlow
  adapter: GameServerAdapter | null
  selfX: number
  selfY: number
  statPts: number | null
  disconnectedEarly: boolean
}

async function runStress(): Promise<void> {
  const concurrentGames = parseEnvInt(process.env.REALM_STRESS_GAMES, 'REALM_STRESS_GAMES', 16, 13, 26)
  const maxGamesPerWorker = parseEnvInt(
    process.env.REALM_STRESS_MAX_GAMES_PER_WORKER,
    'REALM_STRESS_MAX_GAMES_PER_WORKER',
    6,
    1,
    32,
  )
  const maxWorkers = parseEnvInt(process.env.REALM_STRESS_MAX_WORKERS, 'REALM_STRESS_MAX_WORKERS', 4, 2, 16)
  if (concurrentGames > maxGamesPerWorker * maxWorkers) {
    throw new RangeError(
      `Invalid stress config: REALM_STRESS_GAMES (${concurrentGames}) exceeds maxGamesPerWorker * maxWorkers (${maxGamesPerWorker} * ${maxWorkers} = ${maxGamesPerWorker * maxWorkers})`,
    )
  }
  const sustainMs = parseEnvInt(
    process.env.REALM_STRESS_DURATION_MS,
    'REALM_STRESS_DURATION_MS',
    2_500,
    500,
    60_000,
  )
  const periodicSaveIntervalMs = parseEnvInt(
    process.env.REALM_STRESS_PERIODIC_SAVE_MS,
    'REALM_STRESS_PERIODIC_SAVE_MS',
    1_000,
    200,
    30_000,
  )

  const unhandledRejections: string[] = []
  const uncaughtExceptions: string[] = []
  const onRejection = (reason: unknown): void => {
    unhandledRejections.push(reason instanceof Error ? (reason.stack ?? reason.message) : String(reason))
  }
  const onException = (err: Error): void => {
    uncaughtExceptions.push(err.stack ?? err.message)
  }
  process.on('unhandledRejection', onRejection)
  process.on('uncaughtException', onException)

  const dataDir = makeTempRealmDir('d2realm-p7-stress-')
  let server: RealmServerHandle | null = null
  const clients: StressClientEntry[] = []
  let shuttingDown = false
  let cleanupPromise: Promise<void> | null = null
  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) return cleanupPromise
    shuttingDown = true
    cleanupPromise = (async () => {
      const s = server
      server = null
      if (s !== null) {
        await s.close().catch(() => {})
      }
      await Promise.all(clients.map((c) => c.flow.close().catch(() => {})))
      removeTempRealmDir(dataDir)
    })()
    return cleanupPromise
  }
  const onSigTerm = (): void => {
    void cleanup().finally(() => process.exit(143))
  }
  const onSigInt = (): void => {
    void cleanup().finally(() => process.exit(130))
  }
  process.once('SIGTERM', onSigTerm)
  process.once('SIGINT', onSigInt)
  const startedAtMs = Date.now()

  try {
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'thread',
      maxGamesPerWorker,
      maxWorkers,
      tickIntervalMs: 40,
      periodicSaveIntervalMs,
      maintenanceSweepIntervalMs: Math.min(300, Math.max(100, Math.floor(periodicSaveIntervalMs / 3))),
      workerReadyTimeoutMs: 30_000,
      workerRpcTimeoutMs: 30_000,
      workerShutdownTimeoutMs: 15_000,
      shutdownSaveTimeoutMs: 30_000,
      emptyGameInitialTimeoutMs: 120_000,
      emptyGameTimeoutMs: 60_000,
      logLevel: 'warn',
      scryptParams: FAST_SCRYPT_PARAMS,
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
      limits: {
        maxConnectionsPerIp: Math.max(128, concurrentGames * 4),
        maxGlobalConnections: Math.max(256, concurrentGames * 8),
        rateLimit: {
          register: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          login: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          api: { maxRequests: 5_000, windowMs: 60_000, burst: 5_000 },
        },
      },
    })

    const isSharedArrayBuffer = server.sharedDrlg?.sharedBinBuffer instanceof SharedArrayBuffer
    const sharedDrlgBytes = server.sharedDrlg?.binByteLength ?? 0
    const adminUrl = server.admin!.url

    // 1. Provision accounts & characters in small batches to keep scrypt responsive.
    const batchSize = 4
    for (let start = 0; start < concurrentGames; start += batchSize) {
      const end = Math.min(concurrentGames, start + batchSize)
      const batch: Array<Promise<StressClientEntry>> = []
      for (let i = start; i < end; i++) {
        batch.push(
          (async (): Promise<StressClientEntry> => {
            const username = `stressu${i}`
            const charName = `StressHero${CHAR_SUFFIXES[i]!}`
            const gameName = `StressG${i + 1}`
            const classId = (i % 7) as CharClassId
            const entry: StressClientEntry = {
              idx: i,
              username,
              charName,
              gameName,
              initialStrength: 0,
              flow: createTestRealmFlow(server!.url, {
                requestTimeoutMs: 30_000,
                wsConnectTimeoutMs: 30_000,
                gameHandshakeTimeoutMs: 30_000,
                onSocketClose: (u) => {
                  if (u.endsWith('/ws/game') && !shuttingDown) {
                    entry.disconnectedEarly = true
                  }
                },
              }),
              adapter: null,
              selfX: 0,
              selfY: 0,
              statPts: null,
              disconnectedEarly: false,
            }
            await entry.flow.createAccount(username, 'StressPass123!')
            await entry.flow.login(username, 'StressPass123!')
            await entry.flow.enterRealm()
            await entry.flow.createCharacter({ name: charName, classId, expansion: true })
            const seeded = await seedCharacterAttributes(server!, charName, {
              statpts: 2,
              gold: 100 + i * 10,
            })
            await entry.flow.selectCharacter(charName)
            entry.initialStrength = seeded.initialStrength
            return entry
          })(),
        )
      }
      const created = await Promise.all(batch)
      for (const c of created) clients.push(c)
    }

    // 2. Create all full-DRLG games & join 1 live /ws/game client per game in controlled batches.
    for (let start = 0; start < clients.length; start += batchSize) {
      const slice = clients.slice(start, start + batchSize)
      await Promise.all(
        slice.map(async (c) => {
          await c.flow.createGame({
            name: c.gameName,
            description: 'Phase 7 multi-worker stress',
            difficulty: 0,
            maxPlayers: 8,
          })
          const adapter = await c.flow.joinGame(c.gameName)
          c.adapter = adapter
          adapter.onEvent((ev) => {
            if (ev.type === 'PlayerAssign' && ev.x > 0 && ev.y > 0) {
              c.selfX = ev.x
              c.selfY = ev.y
            } else if (ev.type === 'UnitReassign' && (ev.unitType === 'player' || ev.unitType === 0) && ev.at.x > 0 && c.selfX === 0) {
              c.selfX = ev.at.x
              c.selfY = ev.at.y
            } else if (ev.type === 'StatSet' && ev.stat === 4) {
              c.statPts = ev.value
            }
          })
        }),
      )
    }

    // Wait until all 16 games have active entered players & ingame locks.
    await waitUntil(async () => {
      const rooms = server!.listRooms()
      if (rooms.length !== concurrentGames) return false
      if (server!.listOnlinePlayers().length !== concurrentGames) return false
      for (const c of clients) {
        const lock = await server!.storage.locks.getCharLock(c.charName)
        if (lock === null || lock.state !== 'ingame') return false
      }
      return true
    }, 20_000, 50, `all ${concurrentGames} full-DRLG rooms active simultaneously`)

    const roomsSnapshot = server.listRooms()
    const allRoomsHaveFullDrlg = roomsSnapshot.every((r) => r.hasFullDrlg)
    const distinctWorkerIds = Array.from(new Set(roomsSnapshot.map((r) => r.workerId))).sort((a, b) => a - b)
    const distinctThreadIds = Array.from(new Set(roomsSnapshot.map((r) => r.threadId))).sort((a, b) => a - b)

    // Spend 1 Strength point on every character so periodic + shutdown saves write real modified .d2s bytes!
    for (const c of clients) {
      c.adapter!.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    }

    const savesBeforeSustain = server.saveCoordinator.totalSucceeded
    const sustainStartMs = Date.now()
    let actionRounds = 0
    let c2sActionsSent = 0
    let periodicSaveTriggeredGames = 0

    // 3. Sustained 25 FPS loop while all 16 live clients send walk, chat, and keepalive ping!
    while (Date.now() - sustainStartMs < sustainMs) {
      const dx = actionRounds % 2 === 0 ? 3 : -3
      const dy = actionRounds % 4 < 2 ? 2 : -2
      for (const c of clients) {
        if (c.adapter === null || c.adapter.state !== 'ingame') continue
        const bx = c.selfX > 0 ? c.selfX : 5090
        const by = c.selfY > 0 ? c.selfY : 5050
        c.adapter.send({ type: 'Move', run: true, to: { x: bx + dx, y: by + dy } })
        c2sActionsSent++
        if (actionRounds % 3 === 0) {
          c.adapter.send({ type: 'Chat', text: `stress-tick-${actionRounds}-g${c.idx}` })
          c2sActionsSent++
        }
        if (actionRounds % 2 === 0) {
          c.adapter.send({ type: 'Ping' })
          c2sActionsSent++
        }
      }
      actionRounds++
      await sleep(250)
      if (actionRounds === 5) {
        // Also observe at least one explicit sweep metric alongside the automatic timer.
        const sweep = await server.runMaintenanceSweep()
        periodicSaveTriggeredGames += sweep.periodicSaveGames
      }
    }
    const actualSustainMs = Date.now() - sustainStartMs
    const savesAfterSustain = server.saveCoordinator.totalSucceeded
    const periodicSavesCompleted = Math.max(0, savesAfterSustain - savesBeforeSustain)

    // 4. Fetch live worker telemetry via GET /admin/api/status (triggers live refreshStatus).
    const statusRes = await fetch(`${adminUrl}/admin/api/status`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    if (statusRes.status !== 200) {
      throw new Error(`GET /admin/api/status returned HTTP ${statusRes.status}`)
    }
    const statusBody = (await statusRes.json()) as AdminStatusPayload
    const st = statusBody.status

    const earlyDisconnects = clients.filter((c) => c.disconnectedEarly || c.adapter?.state !== 'ingame').length
    const totalProtocolErrors = clients.reduce((acc, c) => acc + (c.adapter?.stats.protocolErrors ?? 0), 0)

    const workerMetrics = st.workers.map((w) => {
      const totalTicks = w.histogram.tickCount
      const overrunCount = w.histogram.overrunCount
      return {
        workerId: w.workerId,
        threadId: w.threadId,
        mode: w.mode,
        state: w.state,
        activeGames: w.activeGames,
        activeClients: w.activeClients,
        sharedDrlgBytes: w.sharedDrlgBytes,
        totalTicks,
        overrunCount,
        overrunRate: totalTicks > 0 ? roundNum(overrunCount / totalTicks, 4) : 0,
        avgMs: w.histogram.avgMs,
        p50Ms: w.histogram.p50Ms,
        p95Ms: w.histogram.p95Ms,
        p99Ms: w.histogram.p99Ms,
        maxMs: w.histogram.maxMs,
        buckets: w.histogram.buckets,
      }
    })

    const aggTotalTicks = st.tickHistogram.tickCount
    const aggOverrunCount = st.tickHistogram.overrunCount
    const aggOverrunRate = aggTotalTicks > 0 ? roundNum(aggOverrunCount / aggTotalTicks, 4) : 0

    // 5. Dirty every player with their 2nd seeded stat point right before graceful shutdown so
    //    we explicitly verify BOTH periodic saves during sustain (point #1) AND dirty shutdown flush
    //    (point #2, rather than SaveUnchanged deduplication) under full load!
    for (const c of clients) {
      c.adapter!.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    }
    await waitUntil(
      () => clients.every((c) => c.statPts === 0),
      8_000,
      25,
      'all clients ack 2nd stat point before graceful shutdown',
    )

    shuttingDown = true
    const shutdownStartMs = Date.now()
    const totalSavesBeforeClose = server.saveCoordinator.totalSucceeded
    const serverRef = server
    server = null
    await serverRef.close()
    const shutdownMs = Date.now() - shutdownStartMs
    const totalSavesAfterClose = serverRef.saveCoordinator.totalSucceeded
    const storageErrorCountFinal = serverRef.saveCoordinator.getTotalStorageErrorCount()
    const workerCrashCountFinal = serverRef.scheduler.workerCrashCount

    await Promise.all(clients.map((c) => c.flow.close().catch(() => {})))

    // 6. Verify ALL saved .d2s files directly on disk (incl. both periodic + shutdown stat points) and ZERO leftover lock files!
    const tables = getDefault113cItemDataTables()
    let validD2sCount = 0
    let statPersistedCount = 0
    const invalidChars: string[] = []
    for (const c of clients) {
      const p = join(dataDir, 'chars', `${c.charName.toLowerCase()}.d2s`)
      if (!existsSync(p)) {
        invalidChars.push(`${c.charName}:missing`)
        continue
      }
      const bytes = new Uint8Array(readFileSync(p))
      const csumOk = verifyD2sChecksum(bytes)
      const parsed = tryReadD2sSave113c(bytes, tables)
      if (!csumOk || !parsed.ok) {
        invalidChars.push(`${c.charName}:csum=${String(csumOk)},parse=${String(parsed.ok)}`)
        continue
      }
      validD2sCount++
      const decoded = readD2sSave113c(bytes, tables)
      const expStr = c.initialStrength + 2
      const expGold = 100 + c.idx * 10
      if (
        decoded.attributes.strength === expStr &&
        decoded.attributes.statpts === 0 &&
        decoded.attributes.gold === expGold
      ) {
        statPersistedCount++
      } else {
        invalidChars.push(
          `${c.charName}:statMismatch(str=${decoded.attributes.strength}/${expStr},statpts=${decoded.attributes.statpts}/0,gold=${decoded.attributes.gold}/${expGold})`,
        )
      }
    }
    const remainingLockFiles = listLockFilesOnDisk(dataDir)

    const metrics = {
      ok:
        isSharedArrayBuffer &&
        allRoomsHaveFullDrlg &&
        st.activeGames === concurrentGames &&
        st.onlinePlayers === concurrentGames &&
        distinctWorkerIds.length >= 2 &&
        distinctThreadIds.length >= 2 &&
        distinctThreadIds.every((id) => id > 0) &&
        earlyDisconnects === 0 &&
        totalProtocolErrors === 0 &&
        workerCrashCountFinal === 0 &&
        storageErrorCountFinal === 0 &&
        validD2sCount === concurrentGames &&
        statPersistedCount === concurrentGames &&
        remainingLockFiles.length === 0 &&
        unhandledRejections.length === 0 &&
        uncaughtExceptions.length === 0,
      config: {
        concurrentGames,
        maxGamesPerWorker,
        maxWorkers,
        tickIntervalMs: 40,
        sustainMs,
        periodicSaveIntervalMs,
      },
      elapsedMs: Date.now() - startedAtMs,
      actualSustainMs,
      shutdownMs,
      isSharedArrayBuffer,
      sharedDrlgBytes,
      activeRooms: st.activeGames,
      onlinePlayers: st.onlinePlayers,
      allRoomsHaveFullDrlg,
      workerCount: st.workers.length,
      distinctWorkerIds,
      distinctThreadIds,
      distinctPositiveThreadIds: distinctThreadIds.filter((id) => id > 0).length,
      actionRounds,
      c2sActionsSent,
      earlyDisconnects,
      totalProtocolErrors,
      saves: {
        beforeSustain: savesBeforeSustain,
        afterSustain: savesAfterSustain,
        periodicSavesCompleted,
        explicitSweepPeriodicGames: periodicSaveTriggeredGames,
        beforeClose: totalSavesBeforeClose,
        afterClose: totalSavesAfterClose,
      },
      tickHistogram: {
        totalTicks: aggTotalTicks,
        overrunCount: aggOverrunCount,
        overrunRate: aggOverrunRate,
        avgMs: st.tickHistogram.avgMs,
        p50Ms: st.tickHistogram.p50Ms,
        p95Ms: st.tickHistogram.p95Ms,
        p99Ms: st.tickHistogram.p99Ms,
        maxMs: st.tickHistogram.maxMs,
        buckets: st.tickHistogram.buckets,
      },
      workers: workerMetrics,
      rssMiB: roundNum(st.memoryUsage.rss / (1024 * 1024), 2),
      heapUsedMiB: roundNum(st.memoryUsage.heapUsed / (1024 * 1024), 2),
      workerCrashCount: workerCrashCountFinal,
      storageErrorCount: storageErrorCountFinal,
      validD2sCount,
      statPersistedCount,
      invalidChars,
      remainingLockFiles: remainingLockFiles.length,
      unhandledRejections,
      uncaughtExceptions,
    }

    process.stdout.write(`${STRESS_METRICS_PREFIX}${JSON.stringify(metrics)}\n`)
  } finally {
    process.removeListener('SIGTERM', onSigTerm)
    process.removeListener('SIGINT', onSigInt)
    process.removeListener('unhandledRejection', onRejection)
    process.removeListener('uncaughtException', onException)
    await cleanup()
  }
}

void runStress().catch((err: unknown) => {
  process.stderr.write(
    `stress-multi-worker-driver fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exit(1)
})
