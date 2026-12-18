/**
 * Single-port HTTPS/WSS (or explicit dev HTTP/WS) closed-realm server daemon
 * (`realm-server/server.ts`, SPEC.md §6.1–§6.2 & Phase 6 Admin API hooks).
 *
 * One listener serves:
 * - `/api/v1/*` JSON REST API (`http-routes.ts`)
 * - `/ws/chat` lobby/in-game chat WebSocket (`chat-ws.ts`, first-frame auth only)
 * - `/ws/game` 28-byte binary-framed raw 1.13c D2GS WebSocket (`game-ws.ts`)
 *
 * Enforces per-IP & global TCP connection caps, exact-match CORS/Origin allowlist, shared
 * `SharedArrayBuffer` 5-Act DRLG bundle loading, stale lock crash recovery on boot, worker
 * shard pool crash supervision, periodic maintenance sweep, and graceful shutdown saving all
 * active players before releasing locks & terminating workers.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { getDefault113cItemDataTables } from '../src/netproto/index.ts'
import {
  AccountService,
  CharacterService,
  ChatChannelService,
  GameDirectoryService,
  LadderService,
  SessionService,
  type RealmAccountInfo,
  type RealmClock,
  type RealmRandom,
  type RealmStorage,
  type RoomControlCommand,
  type RoomControlExecuteResult,
  type RoomControlSnapshot,
  type StaleLockRecoveryEntry,
} from '../src/server-host/index.ts'
import { startAdminServer, type AdminServerHandle } from './admin/admin-server.ts'
import { ChatWsServer } from './chat-ws.ts'
import {
  isLoopbackBindHost,
  resolveRealmServerConfig,
  type RealmServerConfig,
  type RealmServerConfigInput,
  type RealmTlsPathConfig,
} from './config.ts'
import { loadSharedDrlgBundle, type SharedDrlgBundle } from './drlg-loader.ts'
import {
  GameManager,
  type AdminHoldAcquireResult,
  type AdminOnlinePlayerView,
  type AdminRoomDetail,
  type AdminRoomSummary,
} from './game-manager.ts'
import { mergeTickHistograms } from './game-worker.ts'
import { GameWsServer } from './game-ws.ts'
import { createRealmHttpRequestHandler, parseIncomingUrl } from './http-routes.ts'
import { RealmLogger } from './logger.ts'
import { ConnectionTracker, TokenBucketRateLimiter, extractClientIp } from './rate-limit.ts'
import { SaveCoordinator } from './save-coordinator.ts'
import { WorkerScheduler } from './scheduler.ts'
import { FileRealmStorage } from './storage/file-storage.ts'
import { createNodeRealmPasswordHasher } from './storage/password-hasher.ts'
import type { TickLatencyHistogramSnapshot, WorkerStatsSnapshot } from './worker-protocol.ts'

export interface RealmBroadcastRequest {
  readonly scope: 'global' | 'room' | 'channel'
  /** Room `gameId` (for `scope: 'room'`) or channel display name (for `scope: 'channel'`). */
  readonly target?: number | string | undefined
  readonly gameId?: number | undefined
  readonly channel?: string | undefined
  readonly message: string
  readonly senderName?: string | undefined
  readonly chatType?: number | undefined
  readonly color?: number | undefined
}

export interface RealmBroadcastResult {
  readonly scope: 'global' | 'room' | 'channel'
  readonly inGameRecipients: number
  readonly chatRecipients: number
}

export interface RealmBanDisconnectResult {
  readonly account: RealmAccountInfo
  readonly closedChatSockets: number
  readonly kickedCharacters: number
}

export interface RealmServerStatusSnapshot {
  readonly status: 'ok' | 'shutting_down'
  readonly version: '1.13c'
  readonly bootId: string
  readonly startedAt: number
  readonly uptimeSec: number
  readonly workerMode: 'thread' | 'inline'
  readonly hasFullDrlg: boolean
  readonly sharedDrlgBytes: number
  readonly connections: {
    readonly total: number
    readonly chatWs: number
    readonly gameWs: number
  }
  readonly activeGames: number
  readonly onlinePlayers: number
  readonly attachedGameClients: number
  readonly pendingJoinTickets: number
  readonly onlineChatUsers: number
  readonly workers: readonly WorkerStatsSnapshot[]
  readonly tickHistogram: TickLatencyHistogramSnapshot
  readonly totalOverrunCount: number
  readonly workerCrashCount: number
  readonly workerRespawnCount: number
  readonly storageErrorCount: number
  readonly inFlightSaves: number
  readonly memoryUsage: {
    readonly rss: number
    readonly heapTotal: number
    readonly heapUsed: number
    readonly external: number
  }
}

export interface RealmServerServices {
  readonly accounts: AccountService
  readonly characters: CharacterService
  readonly sessions: SessionService
  readonly games: GameDirectoryService
  readonly ladder: LadderService
  readonly chat: ChatChannelService
}

export interface RealmServerHandle {
  readonly config: RealmServerConfig
  readonly bootId: string
  readonly startedAt: number
  readonly host: string
  readonly port: number
  readonly url: string
  readonly wsBaseUrl: string
  readonly recoveredLocks: readonly StaleLockRecoveryEntry[]
  readonly sharedDrlg: SharedDrlgBundle | null
  readonly storage: RealmStorage
  readonly logger: RealmLogger
  readonly services: RealmServerServices
  readonly saveCoordinator: SaveCoordinator
  readonly scheduler: WorkerScheduler
  readonly gameManager: GameManager
  readonly chatWs: ChatWsServer
  readonly gameWs: GameWsServer
  readonly admin: AdminServerHandle | null
  readonly isShuttingDown: boolean

  // ── Phase 6 Admin API hooks ──
  listRooms(): readonly AdminRoomSummary[]
  getRoomDetail(gameId: number): Promise<AdminRoomDetail | null>
  getRoomControls(gameId: number): Promise<RoomControlSnapshot>
  executeRoomControl(gameId: number, command: RoomControlCommand): Promise<RoomControlExecuteResult>
  listOnlinePlayers(): readonly AdminOnlinePlayerView[]
  kickPlayer(charName: string, reason?: string): Promise<boolean>
  kickAndAcquireAdminHold(
    charName: string,
    adminHoldToken: string,
    reason?: string,
    timeoutMs?: number,
  ): Promise<AdminHoldAcquireResult>
  broadcast(req: RealmBroadcastRequest): Promise<RealmBroadcastResult>
  banAccountAndDisconnect(accountName: string, reason?: string): Promise<RealmBanDisconnectResult>
  getStatus(): RealmServerStatusSnapshot
  refreshStatus(): Promise<RealmServerStatusSnapshot>
  runMaintenanceSweep(): Promise<{
    readonly expiredPendingTickets: number
    readonly prunedSessions: number
    readonly periodicSaveGames: number
    readonly prunedRateBuckets: number
  }>
  /** Strictly gated by `config.allowTestFaultInjection === true`. */
  forceCrashWorkerForTest(workerId: number, exitCode?: number): Promise<void>
  close(): Promise<void>
}

function writeUpgradeRejection(socket: Duplex, statusLine: string): void {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  } catch {
    // ignore
  }
  socket.destroy()
}

function formatPublicHost(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '::' || host === '[::]') return '[::1]'
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`
  return host
}

function isTlsPathConfig(tls: Exclude<RealmServerConfig['tls'], false>): tls is RealmTlsPathConfig {
  return 'certPath' in tls
}

function createUnderlyingServer(
  config: RealmServerConfig,
  requestHandler: (req: IncomingMessage, res: ServerResponse) => void,
): HttpServer | HttpsServer {
  if (config.tls === false) {
    return createHttpServer(requestHandler)
  }
  if (isTlsPathConfig(config.tls)) {
    const cert = readFileSync(config.tls.certPath)
    const key = readFileSync(config.tls.keyPath)
    const ca = config.tls.caPath !== undefined ? readFileSync(config.tls.caPath) : undefined
    return createHttpsServer({ cert, key, ...(ca !== undefined ? { ca } : {}) }, requestHandler)
  }
  const toPem = (value: string | Uint8Array): string | Buffer =>
    typeof value === 'string' ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return createHttpsServer(
    {
      cert: toPem(config.tls.cert),
      key: toPem(config.tls.key),
      ...(config.tls.ca !== undefined ? { ca: toPem(config.tls.ca) } : {}),
    },
    requestHandler,
  )
}

/** Starts the single-port `realm-server` daemon and resolves once bound and ready to accept traffic. */
export async function startRealmServer(
  configInput: RealmServerConfigInput,
): Promise<RealmServerHandle> {
  const config = resolveRealmServerConfig(configInput)
  const startedAt = Date.now()
  const bootId = `realm-${process.pid}-${startedAt}-${randomUUID()}`

  const logger = new RealmLogger({
    level: config.logLevel,
    ...(config.logSink !== undefined ? { sink: config.logSink } : {}),
  })

  if (config.tls === false && !isLoopbackBindHost(config.host)) {
    logger.warn(
      'server',
      'Plaintext HTTP/WS enabled on non-loopback host (allowInsecureNonLocalHttp=true); ensure TLS terminates upstream',
      { host: config.host, port: config.port },
    )
  }

  const tables = getDefault113cItemDataTables()

  // 1. Load 5-Act DRLG bundle ONCE into a single SharedArrayBuffer shared across all workers.
  const sharedDrlg = loadSharedDrlgBundle({
    drlgBundleDir: config.drlgBundleDir,
    allowSyntheticWorldForTests: config.allowSyntheticWorldForTests,
  })
  if (sharedDrlg !== null) {
    logger.info('drlg-loader', 'Loaded shared 5-Act DRLG bundle into SharedArrayBuffer', {
      binByteLength: sharedDrlg.binByteLength,
      ds1Count: sharedDrlg.ds1Count,
      dt1Count: sharedDrlg.dt1Count,
      usedGzip: sharedDrlg.usedGzip,
    })
  } else {
    logger.warn('drlg-loader', 'Running in synthetic test world mode (allowSyntheticWorldForTests=true)')
  }

  // 2. Initialize atomic file storage & recover any stale locks from crashed prior boots.
  let storage: RealmStorage
  let recoveredLocks: readonly StaleLockRecoveryEntry[] = []
  if (config.storageOverride !== undefined) {
    storage = config.storageOverride
    recoveredLocks = await storage.locks.recoverStaleLocks(bootId)
  } else {
    const fileStorage = new FileRealmStorage({
      dataDir: config.dataDir,
      maxBackupsPerChar: config.maxBackupsPerChar,
      tables,
      onRecoveryWarning: (entry) => {
        logger.warn('storage', entry.warning, {
          charName: entry.charName,
          oldBootId: entry.oldBootId,
          state: entry.state,
          gameId: entry.gameId,
          d2sValid: entry.d2sValid,
          restoredBackupId: entry.restoredBackupId,
        })
      },
    })
    const initRes = await fileStorage.init(bootId)
    recoveredLocks = initRes.recoveredLocks
    if (initRes.cleanedTempFiles > 0 || recoveredLocks.length > 0) {
      logger.info('storage', 'Completed startup storage recovery', {
        bootId,
        cleanedTempFiles: initRes.cleanedTempFiles,
        recoveredLockCount: recoveredLocks.length,
      })
    }
    storage = fileStorage
  }

  // 3. Instantiate pure Phase 4 domain services with explicit Node clock/random/hasher ports.
  const clock: RealmClock = { nowMs: () => Date.now() }
  const random: RealmRandom = {
    randomBytes: (len: number) => {
      const buf = randomBytes(len)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
    },
  }
  const hasher = createNodeRealmPasswordHasher(
    config.scryptParams !== undefined ? { params: config.scryptParams } : undefined,
  )

  const sessions = new SessionService({
    ...(config.persistSessions && storage.sessions !== undefined ? { store: storage.sessions } : {}),
    clock,
    random,
    sessionTtlMs: config.sessionTtlMs,
    slidingExpiration: config.slidingSessionExpiration,
    joinTokenTtlMs: config.joinTokenTtlMs,
  })
  const accounts = new AccountService({
    accounts: storage.accounts,
    hasher,
    clock,
    sessions,
  })
  const characters = new CharacterService({
    characters: storage.characters,
    locks: storage.locks,
    clock,
    random,
    bootId,
    maxCharsPerAccount: config.maxCharsPerAccount,
    enforceClassicClassRestriction: config.enforceClassicClassRestriction,
    tables,
    sessions,
  })
  const games = new GameDirectoryService({
    clock,
    maxGames: config.maxGames,
    ladderSeasonStart: config.ladderSeasonStart,
  })
  const ladder = new LadderService({
    store: storage.ladder,
    clock,
    ladderSeasonStart: config.ladderSeasonStart,
  })
  const chat = new ChatChannelService({
    defaultChannel: config.defaultChatChannel,
  })

  // 4. Wire SaveCoordinator, GameManager, and WorkerScheduler.
  const saveCoordinator = new SaveCoordinator({
    storage,
    logger,
    clock,
    tables,
    retryDelaysMs: config.saveRetryDelaysMs,
    periodicSaveIntervalMs: config.periodicSaveIntervalMs,
  })

  const gameManager = new GameManager({
    bootId,
    storage,
    accounts,
    characters,
    sessions,
    games,
    ladder,
    saveCoordinator,
    logger,
    joinTokenTtlMs: config.joinTokenTtlMs,
    c2sLogonTimeoutMs: config.c2sLogonTimeoutMs,
  })

  const scheduler = new WorkerScheduler({
    workerMode: config.workerMode,
    maxGamesPerWorker: config.maxGamesPerWorker,
    maxWorkers: config.maxWorkers,
    minWorkers: config.minWorkers,
    tickIntervalMs: config.tickIntervalMs,
    drlgBundle: sharedDrlg,
    enableBattleNetEvents: config.enableBattleNetEvents,
    ladderSeasonStart: config.ladderSeasonStart,
    emptyGameCheckIntervalMs: config.emptyGameCheckIntervalMs,
    ...(config.emptyGameInitialTimeoutMs !== undefined
      ? { emptyGameInitialTimeoutMs: config.emptyGameInitialTimeoutMs }
      : {}),
    ...(config.emptyGameTimeoutMs !== undefined
      ? { emptyGameTimeoutMs: config.emptyGameTimeoutMs }
      : {}),
    workerReadyTimeoutMs: config.workerReadyTimeoutMs,
    workerRpcTimeoutMs: config.workerRpcTimeoutMs,
    workerShutdownTimeoutMs: config.workerShutdownTimeoutMs,
    workerCrashRespawnDelayMs: config.workerCrashRespawnDelayMs,
    workerCrashMaxRespawnDelayMs: config.workerCrashMaxRespawnDelayMs,
    maxConsecutiveWorkerCrashes: config.maxConsecutiveWorkerCrashes,
    workerHealthyResetMs: config.workerHealthyResetMs,
    allowTestFaultInjection: config.allowTestFaultInjection,
    logger,
    handlers: {
      onS2cBytes: (gameId, clientId, bytes) => {
        gameManager.handleWorkerS2cBytes(gameId, clientId, bytes)
      },
      onClientRejected: (gameId, clientId, charName, code, message) => {
        gameManager.handleWorkerClientRejected(gameId, clientId, charName, code, message)
      },
      onClientDisconnected: (gameId, clientId, charName, accountName, leaveGameFired) => {
        gameManager.handleWorkerClientDisconnected(gameId, clientId, charName, accountName, leaveGameFired)
      },
      onRealmCallback: (workerId, payload) => {
        gameManager.handleWorkerRealmCallback(workerId, payload)
      },
      onRoomControlState: (gameId, paused, sandbox) => {
        gameManager.handleWorkerRoomControlState(gameId, paused, sandbox)
      },
      onGameClosed: (workerId, gameId, info) => {
        gameManager.handleWorkerGameClosed(workerId, gameId, info)
      },
      onWorkerCrash: async (event) => {
        await gameManager.handleWorkerCrash(event)
      },
    },
  })
  gameManager.bindScheduler(scheduler)

  // 5. Wire single-port HTTP router + `/ws/chat` + `/ws/game` upgrade dispatcher BEFORE spawning
  //    workers so invalid/missing TLS certificate files fail fast without leaking worker threads (I7).
  let shuttingDown = false
  let closePromise: Promise<void> | null = null
  let adminHandle: AdminServerHandle | null = null
  const rateLimiter = new TokenBucketRateLimiter(config.limits.rateLimit)
  const connTracker = new ConnectionTracker(
    config.limits.maxConnectionsPerIp,
    config.limits.maxGlobalConnections,
  )
  const corsSet = new Set<string>(config.corsAllowedOrigins)
  const activeSockets = new Set<Socket>()

  const chatWs = new ChatWsServer({
    chat,
    sessions,
    accounts,
    logger,
    defaultChannel: config.defaultChatChannel,
    authTimeoutMs: config.chatAuthTimeoutMs,
    maxFrameBytes: config.limits.maxChatFrameBytes,
    maxOutboundBufferBytes: config.limits.maxWsOutboundBufferBytes,
  })

  const gameWs = new GameWsServer({
    gameManager,
    logger,
    helloTimeoutMs: config.gameHelloTimeoutMs,
    maxPayloadBytes: config.limits.maxGamePayloadBytes,
    maxOutboundBufferBytes: config.limits.maxWsOutboundBufferBytes,
  })

  const httpHandler = createRealmHttpRequestHandler({
    realmInfo: config.realmInfo,
    corsAllowedOrigins: config.corsAllowedOrigins,
    trustProxy: config.trustProxy,
    trustedProxyHops: config.trustedProxyHops,
    maxHttpBodyBytes: config.limits.maxHttpBodyBytes,
    rateLimiter,
    storage,
    accounts,
    characters,
    sessions,
    games,
    ladder,
    gameManager,
    logger,
    isShuttingDown: () => shuttingDown,
    onSessionLogout: (token) => {
      chatWs.disconnectToken(token, 'Logged out')
    },
    onCharacterSelected: (accountName, charName) => {
      chatWs.setActiveCharacter(accountName, charName)
    },
    onCharacterDeleted: (accountName, charName) => {
      chatWs.clearActiveCharacterIfMatches(accountName, charName)
    },
  })

  const httpServer = createUnderlyingServer(config, httpHandler)
  await scheduler.start()

  httpServer.on('connection', (socket: Socket) => {
    const acquired = connTracker.tryAcquire(socket.remoteAddress)
    if (!acquired.allowed) {
      logger.warn('server', 'Rejected TCP connection exceeding limit', {
        reason: acquired.reason,
        remoteIp: socket.remoteAddress,
        totalConnections: connTracker.totalConnections,
      })
      socket.destroy()
      return
    }
    activeSockets.add(socket)
    socket.once('close', () => {
      activeSockets.delete(socket)
      acquired.release()
    })
  })

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Guard raw upgrade socket against abrupt peer RST/EPIPE before ws attaches listeners (I2).
    socket.on('error', () => {
      if (!socket.destroyed) {
        socket.destroy()
      }
    })
    if (shuttingDown) {
      writeUpgradeRejection(socket, '503 Service Unavailable')
      return
    }
    if (corsSet.size > 0 && typeof req.headers.origin === 'string') {
      const normalized = req.headers.origin.trim().replace(/\/+$/, '')
      if (!corsSet.has(normalized)) {
        logger.warn('server', 'Rejected WebSocket upgrade from disallowed Origin', {
          origin: normalized,
        })
        writeUpgradeRejection(socket, '403 Forbidden')
        return
      }
    }
    const url = parseIncomingUrl(req, config.host)
    if (url === null) {
      writeUpgradeRejection(socket, '400 Bad Request')
      return
    }
    const ip = extractClientIp(req, config.trustProxy, config.trustedProxyHops)
    if (url.pathname === '/ws/chat') {
      chatWs.handleUpgrade(req, socket, head, url, ip)
      return
    }
    if (url.pathname === '/ws/game') {
      gameWs.handleUpgrade(req, socket, head, url, ip)
      return
    }
    writeUpgradeRejection(socket, '404 Not Found')
  })

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      const onErr = (err: Error): void => {
        httpServer.removeListener('listening', onListening)
        rejectListen(err)
      }
      const onListening = (): void => {
        httpServer.removeListener('error', onErr)
        resolveListen()
      }
      httpServer.once('error', onErr)
      httpServer.once('listening', onListening)
      httpServer.listen(config.port, config.host)
    })
  } catch (err) {
    await scheduler.shutdown().catch(() => {})
    throw err
  }

  // Persistent runtime error listener after listen succeeds (M10).
  httpServer.on('error', (err: Error) => {
    logger.error('server', 'HTTP server error', { error: err.message })
  })

  const addr = httpServer.address() as AddressInfo
  const boundPort = addr.port
  const boundHost = addr.address
  const httpScheme = config.tls === false ? 'http' : 'https'
  const wsScheme = config.tls === false ? 'ws' : 'wss'
  const publicHost = formatPublicHost(boundHost)
  const url = `${httpScheme}://${publicHost}:${boundPort}`
  const wsBaseUrl = `${wsScheme}://${publicHost}:${boundPort}`

  // 6. Periodic maintenance sweep (pending ticket lock expiry, session pruning, rate-limit GC, periodic saves).
  const runMaintenanceSweep = async () => {
    const gm = await gameManager.runMaintenanceSweep(Date.now())
    const prunedRateBuckets = rateLimiter.pruneStale(Date.now())
    return {
      ...gm,
      prunedRateBuckets,
    }
  }
  const maintenanceTimer: ReturnType<typeof setInterval> = setInterval(() => {
    if (shuttingDown) return
    void runMaintenanceSweep().catch((err: unknown) => {
      logger.warn('server', 'Maintenance sweep error', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }, config.maintenanceSweepIntervalMs)
  if (typeof maintenanceTimer === 'object' && maintenanceTimer !== null && 'unref' in maintenanceTimer) {
    maintenanceTimer.unref()
  }

  const buildStatus = (workers: readonly WorkerStatsSnapshot[]): RealmServerStatusSnapshot => {
    const tickHistogram = mergeTickHistograms(workers.map((w) => w.histogram))
    const mem = process.memoryUsage()
    return {
      status: shuttingDown ? 'shutting_down' : 'ok',
      version: '1.13c',
      bootId,
      startedAt,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
      workerMode: config.workerMode,
      hasFullDrlg: sharedDrlg !== null,
      sharedDrlgBytes: sharedDrlg !== null ? sharedDrlg.binByteLength : 0,
      connections: {
        total: connTracker.totalConnections,
        chatWs: chatWs.connectionCount,
        gameWs: gameWs.connectionCount,
      },
      activeGames: gameManager.activeGameCount,
      onlinePlayers: gameManager.onlinePlayerCount,
      attachedGameClients: gameManager.attachedClientCount,
      pendingJoinTickets: gameManager.pendingTicketCount,
      onlineChatUsers: chatWs.onlineUserCount,
      workers,
      tickHistogram,
      totalOverrunCount: tickHistogram.overrunCount,
      workerCrashCount: scheduler.workerCrashCount,
      workerRespawnCount: scheduler.workerRespawnCount,
      storageErrorCount: saveCoordinator.getTotalStorageErrorCount(),
      inFlightSaves: saveCoordinator.inFlightCount,
      memoryUsage: {
        rss: mem.rss,
        heapTotal: mem.heapTotal,
        heapUsed: mem.heapUsed,
        external: mem.external,
      },
    }
  }

  const close = (): Promise<void> => {
    if (closePromise !== null) return closePromise
    shuttingDown = true
    gameManager.setShuttingDown(true)
    clearInterval(maintenanceTimer)

    closePromise = (async () => {
      const shutdownDeadlineMs = Date.now() + config.shutdownSaveTimeoutMs
      logger.info('server', 'Starting graceful realm server shutdown', {
        bootId,
        activeGames: gameManager.activeGameCount,
        onlinePlayers: gameManager.onlinePlayerCount,
        inFlightSaves: saveCoordinator.inFlightCount,
      })

      // 0. Close optional Admin HTTP listener (flushes audit log before shutdown finishes).
      if (adminHandle !== null) {
        await adminHandle.close().catch(() => {})
      }

      // 1. End all active games while listener returns 503 SERVER_DOWN to new create/join & WS upgrades.
      await gameManager.shutdownAllGames()

      // 2. Flush in-flight SaveCoordinator writes within the configured shutdownSaveTimeoutMs budget (C6).
      const flushBudgetMs = Math.max(0, shutdownDeadlineMs - Date.now())
      await saveCoordinator.flushAll(flushBudgetMs)

      // 3. Terminate worker threads BEFORE releasing any character locks so no live worker can
      //    emit late mutations or saves after unlock (C6).
      await scheduler.shutdown()

      // 4. Briefly drain any late saves posted during worker teardown within remaining budget.
      if (saveCoordinator.inFlightCount > 0) {
        const lateBudgetMs = Math.min(1_000, Math.max(0, shutdownDeadlineMs - Date.now()))
        if (lateBudgetMs > 0) {
          await saveCoordinator.flushAll(lateBudgetMs)
        }
      }
      if (saveCoordinator.inFlightCount > 0) {
        logger.error('server', 'Shutdown save flush timed out with pending writes; preserving un-drained locks', {
          pendingCount: saveCoordinator.inFlightCount,
          timeoutMs: config.shutdownSaveTimeoutMs,
        })
      }

      // 5. Release owned locks ONLY for drained characters with a strictly bounded timeout (C6).
      //    Characters with pending un-drained saves keep their lock files for next-boot recovery.
      const remainingMs = Math.max(0, shutdownDeadlineMs - Date.now())
      const lockReleaseBudgetMs =
        remainingMs > 0
          ? Math.min(5_000, remainingMs)
          : Math.min(250, Math.max(50, config.shutdownSaveTimeoutMs))
      await gameManager.releaseAllOwnedLocks(lockReleaseBudgetMs)

      // 6. Close HTTP listener and WS servers cleanly.
      const httpClosedPromise = new Promise<void>((resolveHttp) => {
        httpServer.close(() => resolveHttp())
      })
      await Promise.allSettled([gameWs.closeAll(), chatWs.closeAll()])
      for (const sock of Array.from(activeSockets)) {
        if (!sock.destroyed) {
          sock.destroy()
        }
      }
      await httpClosedPromise
      logger.info('server', 'Realm server stopped cleanly', { bootId })
    })()

    return closePromise
  }

  logger.info('server', 'Realm server listening', {
    bootId,
    url,
    workerMode: config.workerMode,
    maxGamesPerWorker: config.maxGamesPerWorker,
    maxWorkers: config.maxWorkers,
    tls: config.tls !== false,
    hasFullDrlg: sharedDrlg !== null,
    enableBattleNetEvents: config.enableBattleNetEvents,
  })

  const handle: RealmServerHandle = {
    config,
    bootId,
    startedAt,
    host: boundHost,
    port: boundPort,
    url,
    wsBaseUrl,
    recoveredLocks,
    sharedDrlg,
    storage,
    logger,
    services: {
      accounts,
      characters,
      sessions,
      games,
      ladder,
      chat,
    },
    saveCoordinator,
    scheduler,
    gameManager,
    chatWs,
    gameWs,
    get admin(): AdminServerHandle | null {
      return adminHandle
    },
    get isShuttingDown(): boolean {
      return shuttingDown
    },

    listRooms: () => gameManager.listRooms(),
    getRoomDetail: (gameId: number) => gameManager.getRoomDetail(gameId),
    getRoomControls: (gameId: number) => gameManager.getRoomControls(gameId),
    executeRoomControl: (gameId: number, command: RoomControlCommand) =>
      gameManager.executeRoomControl(gameId, command),
    listOnlinePlayers: () => gameManager.listOnlinePlayers(),
    kickPlayer: (charName: string, reason?: string) => gameManager.kickPlayer(charName, reason),
    kickAndAcquireAdminHold: (
      charName: string,
      adminHoldToken: string,
      reason?: string,
      timeoutMs?: number,
    ) => gameManager.kickAndAcquireAdminHold(charName, adminHoldToken, reason, timeoutMs),

    broadcast: async (req: RealmBroadcastRequest): Promise<RealmBroadcastResult> => {
      const senderName = req.senderName ?? 'Server'
      const chatOpts = {
        senderName,
        ...(req.chatType !== undefined ? { chatType: req.chatType } : {}),
        ...(req.color !== undefined ? { color: req.color } : {}),
      }
      if (req.scope === 'room') {
        const targetId =
          req.gameId !== undefined
            ? req.gameId
            : typeof req.target === 'number'
              ? req.target
              : typeof req.target === 'string' && /^\d+$/.test(req.target)
                ? Number.parseInt(req.target, 10)
                : typeof req.target === 'string'
                  ? games.getGame(req.target)?.gameId
                  : undefined
        if (targetId === undefined) {
          return { scope: 'room', inGameRecipients: 0, chatRecipients: 0 }
        }
        const inGameRecipients = await gameManager.broadcastToRooms(targetId, req.message, chatOpts)
        return { scope: 'room', inGameRecipients, chatRecipients: 0 }
      }
      if (req.scope === 'channel') {
        const targetChannel =
          req.channel ?? (typeof req.target === 'string' ? req.target : config.defaultChatChannel)
        const chatRecipients = chatWs.broadcastChannel(targetChannel, req.message, senderName)
        return { scope: 'channel', inGameRecipients: 0, chatRecipients }
      }
      const inGameRecipients = await gameManager.broadcastToRooms('all', req.message, chatOpts)
      const chatRecipients = chatWs.broadcastGlobal(req.message, senderName)
      return { scope: 'global', inGameRecipients, chatRecipients }
    },

    banAccountAndDisconnect: async (
      accountName: string,
      reason?: string,
    ): Promise<RealmBanDisconnectResult> => {
      const account = await accounts.banAccount(accountName, reason)
      const disconnectReason =
        reason !== undefined && reason.trim().length > 0
          ? `Account banned: ${reason.trim()}`
          : 'Account banned'
      const closedChatSockets = chatWs.disconnectAccount(account.username, disconnectReason, 4001)
      const kickedCharacters = await gameManager.kickAllForAccount(account.username, disconnectReason)
      logger.info('server', 'Banned account and disconnected active sessions', {
        username: account.username,
        closedChatSockets,
        kickedCharacters,
      })
      return { account, closedChatSockets, kickedCharacters }
    },

    getStatus: () => buildStatus(scheduler.getWorkerStats()),
    refreshStatus: async () => buildStatus(await scheduler.refreshWorkerStats()),
    runMaintenanceSweep,
    forceCrashWorkerForTest: (workerId: number, exitCode?: number) =>
      scheduler.forceCrashWorkerForTest(workerId, exitCode),
    close,
  }

  if (config.admin !== undefined && config.admin.enabled) {
    try {
      adminHandle = await startAdminServer(handle, config.admin)
    } catch (err) {
      await close().catch(() => {})
      throw err
    }
  }

  return handle
}
