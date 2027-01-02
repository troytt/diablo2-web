/**
 * Real OS `node:worker_threads` integration test driver invoked under the repository's TS runner
 * binary so `new Worker(new URL('./game-worker.ts', import.meta.url), { workerData })` spawns
 * genuine OS worker threads (distinct positive `threadId`s, shared `SharedArrayBuffer` DRLG)
 * with zero `execArgv` or banned loader imports.
 *
 * Modes:
 *   - `sharding`: spawns 5 concurrent games with `maxGamesPerWorker: 2` across >= 3 real OS
 *     worker threads sharing the full 5-Act `SharedArrayBuffer` DRLG, joins real clients on 3
 *     distinct worker threads, verifies S2C broadcast across shards, leaves & cleans up.
 *   - `crash`: runs 2 active players across 2 real OS worker threads (`maxGamesPerWorker: 1`),
 *     corrupts Player A's live `.d2s` on disk, injects a genuine non-zero worker exit (code 42),
 *     verifies WS close `1011`, directory removal, automatic backup restore, lock release,
 *     replacement worker respawn, unaffected Player B, structured error logs, and Player A rejoin!
 */

import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  startRealmServer,
  type RealmLogEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const RESULT_PREFIX = 'REALM_DRIVER_RESULT:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')

async function runShardingScenario(): Promise<Record<string, unknown>> {
  const dir = makeTempRealmDir('d2realm-os-shard-')
  let server: RealmServerHandle | null = null
  const flows: ReturnType<typeof createTestRealmFlow>[] = []
  try {
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'thread',
      maxGamesPerWorker: 2,
      maxWorkers: 4,
      tickIntervalMs: 40,
      logLevel: 'warn',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
    })

    const sharedDrlgBytes = server.sharedDrlg?.binByteLength ?? 0
    const isSharedArrayBuffer = server.sharedDrlg?.sharedBinBuffer instanceof SharedArrayBuffer

    // Create 3 distinct accounts/characters + 5 concurrent games -> requires >= 3 real OS threads!
    const charNames = ['ShardAlpha', 'ShardBeta', 'ShardGamma'] as const
    for (let i = 0; i < charNames.length; i++) {
      const f = createTestRealmFlow(server.url, {
        requestTimeoutMs: 25_000,
        wsConnectTimeoutMs: 25_000,
        gameHandshakeTimeoutMs: 25_000,
      })
      flows.push(f)
      await f.createAccount(`sharduser${i}`, 'pass123')
      await f.login(`sharduser${i}`, 'pass123')
      await f.enterRealm()
      await f.createCharacter({ name: charNames[i]!, classId: (i + 1) as 1 | 2 | 3 })
      await f.selectCharacter(charNames[i]!)
    }

    const gameNames = ['ShardG1', 'ShardG2', 'ShardG3', 'ShardG4', 'ShardG5'] as const
    for (const gName of gameNames) {
      await flows[0]!.createGame({ name: gName, difficulty: 0 })
    }

    const rooms = server.listRooms()
    const distinctWorkerIds = Array.from(new Set(rooms.map((r) => r.workerId))).sort((a, b) => a - b)
    const distinctThreadIds = Array.from(new Set(rooms.map((r) => r.threadId))).sort((a, b) => a - b)

    // Pick 1 game from each of the 3 distinct OS worker threads and join a live client into each!
    const targetGames: string[] = []
    for (const wid of distinctWorkerIds.slice(0, 3)) {
      const found = rooms.find((r) => r.workerId === wid)
      if (found !== undefined) targetGames.push(found.name)
    }

    const receivedBroadcasts: boolean[] = [false, false, false]
    const adapters = await Promise.all(
      targetGames.map(async (gName, idx) => {
        const ad = await flows[idx]!.joinGame(gName)
        ad.onEvent((ev: ServerEvent) => {
          if (ev.type === 'Chat' && ev.text.includes('CrossShardPing')) {
            receivedBroadcasts[idx] = true
          }
        })
        return ad
      }),
    )

    // Wait for all 3 players to have ingame locks and for worker ticks to advance.
    await waitUntil(async () => {
      for (const name of charNames) {
        const lock = await server!.storage.locks.getCharLock(name)
        if (lock === null || lock.state !== 'ingame') return false
      }
      return true
    }, 10_000)

    const broadcastRes = await server.broadcast({
      scope: 'global',
      message: 'CrossShardPing across OS threads',
    })
    await waitUntil(() => receivedBroadcasts.every((v) => v === true), 8_000)

    const joinedClientStates = adapters.map((a) => a.state)
    await new Promise<void>((res) => setTimeout(res, 160))
    const status = await server.refreshStatus()

    // Leave cleanly and confirm every lock releases.
    for (let i = 0; i < flows.length; i++) {
      await flows[i]!.leaveToLobby()
    }
    await waitUntil(async () => (await server!.storage.locks.listLocks()).length === 0, 10_000)

    const result = {
      ok: true,
      isSharedArrayBuffer,
      sharedDrlgBytes,
      roomCount: rooms.length,
      allRoomsHaveFullDrlg: rooms.every((r) => r.hasFullDrlg),
      distinctWorkerIds,
      distinctThreadIds,
      workerSummary: status.workers.map((w) => ({
        workerId: w.workerId,
        threadId: w.threadId,
        mode: w.mode,
        activeGames: w.activeGames,
        sharedDrlgBytes: w.sharedDrlgBytes,
        tickCount: w.histogram.tickCount,
      })),
      joinedClientStates,
      broadcastInGameRecipients: broadcastRes.inGameRecipients,
      receivedBroadcasts,
      remainingLocksAfterLeave: (await server.storage.locks.listLocks()).length,
    }

    for (const f of flows) {
      await f.close()
    }
    await server.close()
    server = null
    return result
  } finally {
    if (server !== null) {
      await server.close().catch(() => {})
    }
    removeTempRealmDir(dir)
  }
}

async function runCrashRecoveryScenario(): Promise<Record<string, unknown>> {
  const dir = makeTempRealmDir('d2realm-os-crash-')
  let server: RealmServerHandle | null = null
  const logs: RealmLogEntry[] = []
  try {
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'thread',
      maxGamesPerWorker: 1,
      maxWorkers: 3,
      tickIntervalMs: 40,
      workerCrashRespawnDelayMs: 30,
      allowTestFaultInjection: true,
      logLevel: 'info',
      logSink: (entry) => {
        logs.push(entry)
      },
      scryptParams: FAST_SCRYPT_PARAMS,
    })

    const playerAGameCloseCodes: number[] = []
    const flowA = createTestRealmFlow(server.url, {
      onSocketClose: (u, code) => {
        if (u.endsWith('/ws/game')) playerAGameCloseCodes.push(code)
      },
      requestTimeoutMs: 25_000,
      wsConnectTimeoutMs: 25_000,
      gameHandshakeTimeoutMs: 25_000,
    })
    const flowB = createTestRealmFlow(server.url, {
      requestTimeoutMs: 25_000,
      wsConnectTimeoutMs: 25_000,
      gameHandshakeTimeoutMs: 25_000,
    })

    await flowA.createAccount('crashacct', 'pass123')
    await flowA.login('crashacct', 'pass123')
    await flowA.enterRealm()
    await flowA.createCharacter({ name: 'CrashHero', classId: 1 })
    // Two imports ensure the latest backup in backups/crashhero/ explicitly holds gold=1234!
    await seedCharacterAttributes(server, 'CrashHero', { gold: 1234, statpts: 2 })
    await seedCharacterAttributes(server, 'CrashHero', { gold: 1234, statpts: 3 })
    await flowA.selectCharacter('CrashHero')

    await flowB.createAccount('safeacct', 'pass123')
    await flowB.login('safeacct', 'pass123')
    await flowB.enterRealm()
    await flowB.createCharacter({ name: 'SafeHero', classId: 3 })
    await flowB.selectCharacter('SafeHero')

    await flowA.createGame({ name: 'DoomedRoom', difficulty: 0 })
    await flowB.createGame({ name: 'HealthyRoom', difficulty: 0 })

    const roomsBefore = server.listRooms()
    const doomedRoom = roomsBefore.find((r) => r.name === 'DoomedRoom')!
    const healthyRoom = roomsBefore.find((r) => r.name === 'HealthyRoom')!

    await flowA.joinGame('DoomedRoom')
    const adapterB = await flowB.joinGame('HealthyRoom')
    let playerBReceivedBroadcast = false
    adapterB.onEvent((ev: ServerEvent) => {
      if (ev.type === 'Chat' && ev.text.includes('StillAlive')) {
        playerBReceivedBroadcast = true
      }
    })

    await waitUntil(async () => {
      const lockA = await server!.storage.locks.getCharLock('CrashHero')
      const lockB = await server!.storage.locks.getCharLock('SafeHero')
      return (
        lockA !== null &&
        lockA.state === 'ingame' &&
        lockA.workerId === doomedRoom.workerId &&
        lockB !== null &&
        lockB.state === 'ingame' &&
        lockB.workerId === healthyRoom.workerId
      )
    }, 10_000)

    // Simulate a corrupt live .d2s on disk right before the unexpected worker crash!
    const liveD2sPath = join(dir, 'chars', 'crashhero.d2s')
    writeFileSync(liveD2sPath, new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x11, 0x22, 0x33]))

    // Inject REAL abnormal OS worker exit (process.exit(42))!
    await server.forceCrashWorkerForTest(doomedRoom.workerId, 42)

    // Wait for WS close 1011, lock release, and replacement worker respawn.
    await waitUntil(() => playerAGameCloseCodes.length >= 1, 8_000, 20, 'Player A WS close')
    await waitUntil(
      async () => (await server!.storage.locks.getCharLock('CrashHero')) === null,
      8_000,
      20,
      'CrashHero lock released',
    )
    await waitUntil(
      () =>
        server!
          .getStatus()
          .workers.some(
            (w) =>
              w.workerId !== doomedRoom.workerId &&
              w.workerId !== healthyRoom.workerId &&
              w.state === 'ready' &&
              w.threadId > 0,
          ),
      15_000,
      50,
      'replacement worker ready',
    )

    const roomsAfterCrash = server.listRooms()
    const statusAfterCrash = server.getStatus()
    const replacementWorkers = statusAfterCrash.workers.filter(
      (w) => w.workerId !== doomedRoom.workerId && w.workerId !== healthyRoom.workerId,
    )

    // Verify corrupt live .d2s was automatically restored from latest valid backup!
    const restoredRec = await server.storage.characters.get('CrashHero')
    const tables = getDefault113cItemDataTables()
    const checksumValid = restoredRec !== null && verifyD2sChecksum(restoredRec.d2sBytes)
    const parsedRestored = restoredRec !== null ? tryReadD2sSave113c(restoredRec.d2sBytes, tables) : null
    const restoredGold =
      restoredRec !== null && parsedRestored?.ok
        ? readD2sSave113c(restoredRec.d2sBytes, tables).attributes.gold
        : -1

    // Verify Player B on sibling worker thread stayed alive and receives S2C 0x26!
    const bBroadcast = await server.broadcast({
      scope: 'room',
      gameId: healthyRoom.gameId,
      message: 'StillAlive',
    })
    await waitUntil(() => playerBReceivedBroadcast, 6_000)

    // Verify Player A immediately logs back in, creates a new game, and rejoins on a live replacement worker!
    const flowARejoin = createTestRealmFlow(server.url, {
      requestTimeoutMs: 25_000,
      wsConnectTimeoutMs: 25_000,
      gameHandshakeTimeoutMs: 25_000,
    })
    await flowARejoin.login('crashacct', 'pass123')
    await flowARejoin.enterRealm()
    await flowARejoin.selectCharacter('CrashHero')
    await flowARejoin.createGame({ name: 'PhoenixRoom', difficulty: 0 })
    await flowARejoin.joinGame('PhoenixRoom')
    const phoenixRoom = server.listRooms().find((r) => r.name === 'PhoenixRoom')!

    const errorAlerts = logs
      .filter((l) => l.level === 'error' && typeof l.alert === 'string')
      .map((l) => String(l.alert))

    const result = {
      ok: true,
      crashedWorkerId: doomedRoom.workerId,
      crashedThreadId: doomedRoom.threadId,
      healthyWorkerId: healthyRoom.workerId,
      healthyThreadId: healthyRoom.threadId,
      playerACloseCodes: playerAGameCloseCodes,
      roomsAfterCrashNames: roomsAfterCrash.map((r) => r.name),
      checksumValid,
      restoredParseOk: parsedRestored?.ok === true,
      restoredGold,
      workerCrashCount: statusAfterCrash.workerCrashCount,
      replacementWorkerIds: replacementWorkers.map((w) => w.workerId),
      replacementThreadIds: replacementWorkers.map((w) => w.threadId),
      playerBState: flowB.state,
      playerBBroadcastRecipients: bBroadcast.inGameRecipients,
      playerBReceivedBroadcast,
      rejoinState: flowARejoin.state,
      rejoinWorkerId: phoenixRoom.workerId,
      rejoinThreadId: phoenixRoom.threadId,
      errorAlerts,
    }

    await flowARejoin.leaveToLobby()
    await flowB.leaveToLobby()
    await flowARejoin.close()
    await flowB.close()
    await flowA.close()
    await server.close()
    server = null
    return result
  } finally {
    if (server !== null) {
      await server.close().catch(() => {})
    }
    removeTempRealmDir(dir)
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2]
  let payload: Record<string, unknown>
  if (mode === 'sharding') {
    payload = await runShardingScenario()
  } else if (mode === 'crash') {
    payload = await runCrashRecoveryScenario()
  } else {
    throw new Error(`Unknown driver mode "${String(mode)}" (expected "sharding" or "crash")`)
  }
  process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(payload)}\n`)
}

void main().catch((err: unknown) => {
  process.stderr.write(
    `Driver error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exit(1)
})
