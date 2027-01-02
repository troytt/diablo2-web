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
import './hydrate-monstats.ts'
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
  InMemorySocialStore,
  LadderService,
  MotdService,
  RealmDomainError,
  SessionService,
  SocialService,
  canonicalRealmKey,
  compareLadderStoredEntries,
  resolveCharacterTitle113c,
  type ChatCharacterStatsInfo,
  type ChatGamePresence,
  type ChatStatsLookupQuery,
  type ChatUserLookupQuery,
  type MotdSnapshot,
  type RealmAccountInfo,
  type RealmCharacterMeta,
  type RealmClock,
  type RealmLadderMode,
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
  type RealmServerRole,
  type RealmStorageBackend,
  type RealmTlsPathConfig,
} from './config.ts'
import { ControlHub, type ClusterNodeStatusSnapshot } from './control-hub.ts'
import {
  SYNTHETIC_DRLG_HASH,
  computeDrlgDirHash,
  loadSharedDrlgBundle,
  type SharedDrlgBundle,
} from './drlg-loader.ts'
import {
  GameManager,
  type AdminForceCloseRoomOptions,
  type AdminForceCloseRoomResult,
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
import { SqliteRealmStorage } from './storage/sqlite-storage.ts'
import type { TickLatencyHistogramSnapshot, WorkerStatsSnapshot } from './worker-protocol.ts'
import {
  WorldEventManager,
  type AdminAdjustSojRequest,
  type AdminAdjustSojResult,
  type AdminTriggerDcloneRequest,
  type AdminTriggerDcloneResult,
  type WorldEventsStatusSnapshot,
} from './world-events.ts'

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

export interface RealmSetMotdOptions {
  readonly updatedBy?: string | undefined
  readonly broadcast?: boolean | undefined
}

export interface RealmSetMotdResult {
  readonly motd: MotdSnapshot
  readonly broadcast: {
    readonly sent: boolean
    readonly chatRecipients: number
  }
}

export interface RealmDrainStateSnapshot {
  readonly enabled: boolean
  readonly reason: string | null
  readonly startedAt: number | null
  readonly deadlineMs: number | null
  readonly remainingMs: number | null
  readonly expiredAt: number | null
  readonly autoClosing: boolean
  readonly autoClosedRooms: number
}

export interface RealmSetDrainRequest {
  readonly enabled: boolean
  readonly reason?: string | undefined
  readonly timeoutSec?: number | undefined
  readonly deadlineMs?: number | undefined
  readonly broadcast?: boolean | string | undefined
}

export interface RealmSetDrainResult {
  readonly draining: boolean
  readonly changed: boolean
  readonly drain: RealmDrainStateSnapshot
  readonly activeGames: number
  readonly onlinePlayers: number
  readonly broadcast: {
    readonly sent: boolean
    readonly inGameRecipients: number
    readonly chatRecipients: number
  }
}

export interface RealmServerStatusSnapshot {
  readonly status: 'ok' | 'draining' | 'shutting_down'
  readonly draining: boolean
  readonly drain: RealmDrainStateSnapshot
  readonly role?: RealmServerRole | undefined
  readonly storageBackend?: RealmStorageBackend | undefined
  readonly nodes?: readonly ClusterNodeStatusSnapshot[] | undefined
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
  readonly social: SocialService
  readonly motd: MotdService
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
  readonly controlHub: ControlHub | null
  readonly gameManager: GameManager
  readonly worldEvents: WorldEventManager
  readonly chatWs: ChatWsServer
  readonly gameWs: GameWsServer
  readonly admin: AdminServerHandle | null
  readonly isShuttingDown: boolean
  readonly isDraining: boolean

  // ── Phase 6 Admin API & Cluster hooks ──
  listClusterNodes(): readonly ClusterNodeStatusSnapshot[]
  setClusterNodeDraining(
    nodeId: string,
    enabled: boolean,
    reason?: string | null,
  ): Promise<ClusterNodeStatusSnapshot | null>
  listRooms(): readonly AdminRoomSummary[]
  getRoomDetail(gameId: number): Promise<AdminRoomDetail | null>
  getRoomControls(gameId: number): Promise<RoomControlSnapshot>
  executeRoomControl(gameId: number, command: RoomControlCommand): Promise<RoomControlExecuteResult>
  forceCloseRoom(
    gameId: number,
    opts?: AdminForceCloseRoomOptions,
  ): Promise<AdminForceCloseRoomResult>
  getDrainState(): RealmDrainStateSnapshot
  setDrainMode(req: RealmSetDrainRequest): Promise<RealmSetDrainResult>
  getWorldEventsStatus(): WorldEventsStatusSnapshot
  adjustWorldEventSoj(req: AdminAdjustSojRequest): Promise<AdminAdjustSojResult>
  triggerWorldEventDclone(req: AdminTriggerDcloneRequest): Promise<AdminTriggerDcloneResult>
  getMotd(): MotdSnapshot
  setMotd(text: string, opts?: RealmSetMotdOptions): Promise<RealmSetMotdResult>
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

// eslint-disable-next-line no-control-regex
const DRAIN_CTRL_CHAR_RE = /[\x00-\x1f\x7f]/
// eslint-disable-next-line no-control-regex
const DRAIN_CTRL_REPLACE_RE = /[\x00-\x1f\x7f]+/g
const MAX_DRAIN_WINDOW_SEC = 86_400
const MAX_DRAIN_WINDOW_MS = MAX_DRAIN_WINDOW_SEC * 1000

function truncateUtf8(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return ''
  let out = ''
  let usedBytes = 0
  for (const ch of input) {
    const codePoint = ch.codePointAt(0)!
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue
    const chBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (usedBytes + chBytes > maxBytes) break
    out += ch
    usedBytes += chBytes
  }
  return out
}

function sanitizeDrainReason(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    throw new RealmDomainError('BAD_REQUEST', 'reason must be a string', 400)
  }
  const cleaned = raw.replace(DRAIN_CTRL_REPLACE_RE, ' ').trim()
  if (cleaned.length === 0) return null
  if (cleaned.length <= 200) return cleaned
  let cut = 197
  while (cut > 0) {
    const code = cleaned.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      cut--
    } else {
      break
    }
  }
  return `${cleaned.slice(0, cut)}...`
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

/** Starts the single-port `realm-server` daemon (`role: 'all' | 'control'`) and resolves once bound and ready to accept traffic. */
export async function startRealmServer(
  configInput: RealmServerConfigInput,
): Promise<RealmServerHandle> {
  const config = resolveRealmServerConfig(configInput)
  if (config.role === 'game-node') {
    throw new RangeError(
      'startRealmServer only supports role "all" or "control"; use startGameNode() for role "game-node"',
    )
  }
  const isControlRole = config.role === 'control'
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

  // 1. In single-node `'all'` mode, load 5-Act DRLG bundle ONCE into SharedArrayBuffer.
  //    In `'control'` role, retain 0 MB DRLG memory and only compute the expected SHA-256 digest.
  let sharedDrlg: SharedDrlgBundle | null = null
  let expectedDrlgHash: string | null = null
  if (isControlRole) {
    if (config.cluster?.expectedDrlgHash !== undefined) {
      expectedDrlgHash = config.cluster.expectedDrlgHash
    } else if (config.drlgBundleDir !== null) {
      expectedDrlgHash = computeDrlgDirHash(config.drlgBundleDir)
    }
    logger.info('drlg-loader', 'Control Plane running with zero local DRLG memory', {
      expectedDrlgHash,
      allowSyntheticWorldForTests: config.allowSyntheticWorldForTests,
    })
  } else {
    sharedDrlg = loadSharedDrlgBundle({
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
  }

  // 2. Initialize storage backend (`file` or `sqlite`) & recover stale locks from crashed prior boots.
  let storage: RealmStorage
  let sqliteStorage: SqliteRealmStorage | null = null
  let recoveredLocks: readonly StaleLockRecoveryEntry[] = []
  if (config.storageOverride !== undefined) {
    storage = config.storageOverride
    recoveredLocks = await storage.locks.recoverStaleLocks(bootId)
  } else if (config.storage === 'sqlite') {
    sqliteStorage = new SqliteRealmStorage({
      sqlitePath: config.sqlitePath,
      maxBackupsPerChar: config.maxBackupsPerChar,
      tables,
      busyTimeoutMs: config.sqliteBusyTimeoutMs,
      walAutocheckpoint: config.sqliteWalAutocheckpoint,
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
    try {
      const initRes = await sqliteStorage.init(bootId)
      recoveredLocks = initRes.recoveredLocks
      logger.info('storage', 'Initialized SQLite WAL realm storage', {
        bootId,
        sqlitePath: sqliteStorage.sqlitePath,
        schemaVersion: initRes.schemaVersion,
        recoveredLockCount: recoveredLocks.length,
      })
    } catch (err) {
      sqliteStorage.close()
      throw err
    }
    storage = sqliteStorage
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
    const initRes = await fileStorage.init(bootId, { hydrateSessions: config.persistSessions })
    recoveredLocks = initRes.recoveredLocks
    if (
      initRes.cleanedTempFiles > 0 ||
      recoveredLocks.length > 0 ||
      initRes.migratedLegacySessions > 0
    ) {
      logger.info('storage', 'Completed startup storage recovery', {
        bootId,
        cleanedTempFiles: initRes.cleanedTempFiles,
        recoveredLockCount: recoveredLocks.length,
        ...(initRes.migratedLegacySessions > 0
          ? { migratedLegacySessions: initRes.migratedLegacySessions }
          : {}),
      })
    }
    storage = fileStorage
  }

  // Guard all post-storage startup steps so any sync/async throw releases storage and listeners (Audit I2).
  let startupControlHub: ControlHub | null = null
  let startupScheduler: WorkerScheduler | null = null
  let startupWorldEvents: WorldEventManager | null = null
  let startupChatWs: ChatWsServer | null = null
  let startupGameWs: GameWsServer | null = null
  let startupHttpServer: HttpServer | HttpsServer | null = null
  const startupActiveSockets = new Set<Socket>()
  let startupMaintenanceTimer: ReturnType<typeof setInterval> | null = null
  let startupHandedOff = false

  try {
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
    const isSafeLookupCharKey = (raw: string): boolean => {
      const trimmed = raw.trim()
      if (trimmed.length === 0 || trimmed.length > 64) return false
      if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return false
      for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i)
        if (code < 0x20 || code >= 0x7f) return false
        if (code === 0x2f || code === 0x5c || code === 0x3a) return false
      }
      return true
    }

    const safeGetCharMeta = async (name: string): Promise<RealmCharacterMeta | null> => {
      if (!isSafeLookupCharKey(name)) return null
      try {
        return await storage.characters.getMeta(name)
      } catch (err) {
        if (err instanceof RealmDomainError && err.code === 'BAD_REQUEST') {
          return null
        }
        throw err
      }
    }

    const buildCharStats = async (meta: RealmCharacterMeta): Promise<ChatCharacterStatsInfo> => {
      const liveGame = games.findPlayerGame(meta.charName)
      const level =
        liveGame !== null &&
        canonicalRealmKey(liveGame.charName) === canonicalRealmKey(meta.charName)
          ? liveGame.level
          : meta.summary.level
      const title = resolveCharacterTitle113c(
        meta.summary.expansion,
        meta.summary.hardcore,
        meta.summary.charClass,
        meta.summary.progression ?? 0,
      )
      let ladderRank: number | undefined
      if (meta.summary.ladder) {
        const mode: RealmLadderMode = meta.summary.expansion
          ? meta.summary.hardcore
            ? 'hc_exp'
            : 'sc_exp'
          : meta.summary.hardcore
            ? 'hc_classic'
            : 'sc_classic'
        try {
          const allLadder = await storage.ladder.getAll()
          const modeEntries = allLadder
            .filter((entry) => entry.mode === mode)
            .sort(compareLadderStoredEntries)
          const targetKey = canonicalRealmKey(meta.charName)
          const idx = modeEntries.findIndex((entry) => canonicalRealmKey(entry.name) === targetKey)
          if (idx >= 0) {
            ladderRank = idx + 1
          }
        } catch {
          // Ladder snapshot unavailable; return character stats without rank.
        }
      }
      return {
        accountName: meta.accountName,
        charName: meta.charName,
        charClass: meta.summary.charClass,
        level,
        hardcore: meta.summary.hardcore,
        dead: meta.summary.dead,
        expansion: meta.summary.expansion,
        ladder: meta.summary.ladder,
        ...(title !== undefined ? { title } : {}),
        ...(ladderRank !== undefined ? { ladderRank } : {}),
      }
    }

    let chatRef: ChatChannelService | null = null
    let chatWsRef: ChatWsServer | null = null
    let gameManagerRef: GameManager | null = null
    let shuttingDown = false

    // Hydrate persisted MOTD BEFORE spawning worker threads so corrupt/symlinked meta/motd.json fails fast.
    const motd = new MotdService({
      ...(storage.motd !== undefined ? { store: storage.motd } : {}),
      clock,
      initialMotd: config.motd,
    })
    await motd.init()

    const resolveCharToAccount = async (charName: string): Promise<string | null> => {
      const meta = await safeGetCharMeta(charName)
      return meta !== null ? meta.accountName : null
    }

    const social = new SocialService({
      store: storage.social ?? new InMemorySocialStore(),
      accounts: storage.accounts,
      clock,
      maxFriends: config.maxFriends,
      maxSquelched: config.maxSquelched,
      resolveCharToAccount,
      onSquelchChanged: (ownerAccount, action, targetAccount) => {
        chatWsRef?.applySquelchChanged(ownerAccount, action, targetAccount)
      },
    })

    const resolveAccountStats = async (accountName: string): Promise<ChatCharacterStatsInfo | null> => {
      const acct = await accounts.getAccount(accountName)
      if (acct === null) return null
      const acctKey = canonicalRealmKey(acct.username)
      const inGameChar = games.findPlayerGame(`*${acct.username}`)?.charName
      if (inGameChar !== undefined) {
        const meta = await safeGetCharMeta(inGameChar)
        if (meta !== null && canonicalRealmKey(meta.accountName) === acctKey) {
          return buildCharStats(meta)
        }
      }
      const chatChar = chatRef?.getUserInfo(acct.username)?.charName
      if (chatChar !== undefined && chatChar !== inGameChar) {
        const meta = await safeGetCharMeta(chatChar)
        if (meta !== null && canonicalRealmKey(meta.accountName) === acctKey) {
          return buildCharStats(meta)
        }
      }
      const chars = await storage.characters.listByAccount(acct.username)
      if (chars.length > 0) {
        return buildCharStats(chars[0]!)
      }
      return {
        accountName: acct.username,
        characterCount: 0,
      }
    }

    const presenceLookup = (query: ChatUserLookupQuery): ChatGamePresence | null => {
      const found = games.findPlayerGame(
        query.isAccountStrict ? `*${query.queryKey}` : query.queryKey,
      )
      if (found === null) return null
      return {
        charName: found.charName,
        accountName: found.accountName,
        ...(found.hasPassword ? {} : { gameName: found.gameName }),
        hasPassword: found.hasPassword,
        expansion: found.expansion,
        hardcore: found.hardcore,
        ladder: found.ladder,
        difficulty: found.difficulty,
      }
    }

    const statsLookupAsync = async (
      query: ChatStatsLookupQuery,
    ): Promise<ChatCharacterStatsInfo | null> => {
      if (query.isSelf) {
        if (query.requesterCharName !== undefined) {
          const meta = await safeGetCharMeta(query.requesterCharName)
          if (
            meta !== null &&
            canonicalRealmKey(meta.accountName) === canonicalRealmKey(query.requesterAccount)
          ) {
            return buildCharStats(meta)
          }
        }
        return resolveAccountStats(query.requesterAccount)
      }
      if (query.isAccountStrict) {
        return resolveAccountStats(query.queryKey)
      }
      const charMeta = await safeGetCharMeta(query.queryKey)
      if (charMeta !== null) {
        return buildCharStats(charMeta)
      }
      return resolveAccountStats(query.queryKey)
    }

    const chat = new ChatChannelService({
      defaultChannel: config.defaultChatChannel,
      clock,
      presenceLookup,
      statsLookupAsync,
      social,
      maxSquelched: config.maxSquelched,
      inGameWhisperDeliver: async (req) => {
        if (gameManagerRef === null || shuttingDown) return false
        return await gameManagerRef.sendWhisperToAccount(
          req.recipientAccount,
          req.recipientCharName,
          req.senderDisplayName,
          req.message,
          req.strictAccount,
        )
      },
    })
    chatRef = chat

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
      sessionResumeGraceMs: config.limits.sessionResumeGraceMs,
      ...(config.cluster !== undefined ? { leaseTtlMs: config.cluster.leaseTtlMs } : {}),
      onPlayerEnteredGame: (ev) => {
        chatWsRef?.notifyFriendsEnteredGame(ev)
      },
      onPlayerLeftGame: (ev) => {
        chatWsRef?.notifyFriendsLeftGame(ev)
        if (
          !gameManager.isAccountInGame(ev.accountName) &&
          !(chatWsRef?.hasAccount(ev.accountName) ?? false)
        ) {
          chat.clearOfflineEphemeralState(ev.accountName)
        }
      },
      consumeInGameWhisperRateLimit: (accountName, ip) =>
        chatWsRef?.consumeWhisperRateLimit(accountName, ip) ?? true,
      onInGameWhisper: async (ev) => {
        if (shuttingDown) return
        const result = await chat.routeInGameWhisperAsync({
          senderAccount: ev.accountName,
          senderCharName: ev.charName,
          isReply: ev.isReply,
          ...(ev.target !== undefined ? { target: ev.target } : {}),
          ...(ev.targetTooLong === true ? { targetTooLong: true } : {}),
          rawText: ev.text,
        })
        if (shuttingDown) return
        if (result.lobbyDispatches.length > 0) {
          chatWsRef?.deliverDispatches(result.lobbyDispatches)
        }
        for (const fb of result.senderFeedback) {
          if (shuttingDown) break
          const ok = await gameManager.sendChatToClient(ev.gameId, ev.clientId, fb.message, {
            chatType: fb.chatType,
            color: fb.color,
            senderName: fb.senderName,
          })
          if (!ok) break
        }
      },
    })
    gameManagerRef = gameManager

    const worldEvents = new WorldEventManager({
      enabled: config.enableBattleNetEvents,
      dataDir: config.dataDir,
      config: config.worldEvents,
      logger,
      ...(sqliteStorage !== null ? { store: sqliteStorage.worldEvents } : {}),
      listRooms: (scope) => gameManager.listWorldEventRooms(scope),
      getRoomInfo: (gameId) => gameManager.getWorldEventRoomInfo(gameId),
      notifyRooms: (gameIds, sojCount, emitS2c0x26) =>
        gameManager.notifyWorldEventSojToRooms(gameIds, sojCount, emitS2c0x26),
      triggerDcloneInRooms: (gameIds, opts) =>
        gameManager.triggerWorldEventDcloneInRooms(gameIds, opts),
      triggerDcloneInRoom: (gameId, opts) =>
        gameManager.triggerWorldEventDcloneInRoom(gameId, opts),
    })
    startupWorldEvents = worldEvents
    gameManager.bindWorldEvents(worldEvents)

    // Keep `scheduler` non-null even in `role: 'control'` (0-worker idle instance; never started)
    // so existing fixtures accessing `handle.scheduler` remain 100% source-compatible.
    const scheduler = new WorkerScheduler({
      workerMode: config.workerMode,
      maxGamesPerWorker: config.maxGamesPerWorker,
      maxWorkers: config.maxWorkers,
      minWorkers: isControlRole ? 0 : config.minWorkers,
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
        onRoomControlState: (gameId, paused, sandbox, locked, maxPlayers, slowMo) => {
          gameManager.handleWorkerRoomControlState(gameId, paused, sandbox, locked, maxPlayers, slowMo)
        },
        onWorldEventSojSold: (event) => {
          gameManager.handleWorkerWorldEventSojSold(event)
        },
        onInGameWhisper: (event) => {
          gameManager.handleWorkerInGameWhisper(event)
        },
        onGameClosed: (workerId, gameId, info) => {
          gameManager.handleWorkerGameClosed(workerId, gameId, info)
        },
        onWorkerCrash: async (event) => {
          await gameManager.handleWorkerCrash(event)
        },
      },
    })
    startupScheduler = scheduler
    gameManager.bindScheduler(scheduler)

    let controlHub: ControlHub | null = null
    if (isControlRole) {
      if (config.cluster === undefined) {
        throw new RangeError('role "control" requires config.cluster configuration')
      }
      controlHub = new ControlHub({
        clusterBootId: bootId,
        cluster: config.cluster,
        enableBattleNetEvents: config.enableBattleNetEvents,
        ladderSeasonStart: config.ladderSeasonStart,
        allowSyntheticWorldForTests: config.allowSyntheticWorldForTests,
        expectedDrlgHash,
        logger,
        clock,
        handlers: {
          onValidateJoinHello: (nodeId, hello, clientIp) =>
            gameManager.handleRemoteValidateJoinHello(nodeId, hello, clientIp),
          onValidateResumeAuth: (nodeId, sessionToken) =>
            gameManager.handleRemoteValidateResumeAuth(nodeId, sessionToken),
          onSaveChar: (nodeId, req) => gameManager.handleRemoteSaveChar(nodeId, req),
          onClientLeftUnlock: (nodeId, req) => gameManager.handleRemoteClientLeftUnlock(nodeId, req),
          onClientCancelJoin: (nodeId, req) => gameManager.handleRemoteClientCancelJoin(nodeId, req),
          onRenewLeases: (nodeId, req) => gameManager.handleRemoteRenewLeases(nodeId, req),
          onNodeEvent: (nodeId, payload) => gameManager.handleRemoteNodeEvent(nodeId, payload),
          onNodeOffline: (nodeId, affectedGameIds) =>
            gameManager.handleNodeOffline(nodeId, affectedGameIds),
          onNodeRebooted: (nodeId, prevGameIds) =>
            gameManager.handleNodeRebooted(nodeId, prevGameIds),
        },
      })
      startupControlHub = controlHub
      gameManager.bindControlHub(controlHub)
    }

    // 5. Wire single-port HTTP router + `/ws/chat` + `/ws/game` upgrade dispatcher BEFORE spawning
    //    workers so invalid/missing TLS certificate files fail fast without leaking worker threads (I7).
    let closePromise: Promise<void> | null = null
    let adminHandle: AdminServerHandle | null = null
    let drainEnabled = false
    let drainReason: string | null = null
    let drainStartedAt: number | null = null
    let drainDeadlineMs: number | null = null
    let drainExpiredAt: number | null = null
    let drainAutoClosing = false
    let drainAutoClosedRooms = 0
    let drainGeneration = 0
    let drainTimer: ReturnType<typeof setTimeout> | null = null
    let drainAutoClosePromise: Promise<void> | null = null

    const clearDrainTimer = (): void => {
      if (drainTimer !== null) {
        clearTimeout(drainTimer)
        drainTimer = null
      }
    }

    const getDrainState = (): RealmDrainStateSnapshot => ({
      enabled: drainEnabled,
      reason: drainReason,
      startedAt: drainStartedAt,
      deadlineMs: drainDeadlineMs,
      remainingMs: drainDeadlineMs === null ? null : Math.max(0, drainDeadlineMs - Date.now()),
      expiredAt: drainExpiredAt,
      autoClosing: drainAutoClosing,
      autoClosedRooms: drainAutoClosedRooms,
    })
    const rateLimiter = new TokenBucketRateLimiter(config.limits.rateLimit)
    const connTracker = new ConnectionTracker(
      config.limits.maxConnectionsPerIp,
      config.limits.maxGlobalConnections,
    )
    const corsSet = new Set<string>(config.corsAllowedOrigins)
    const activeSockets = startupActiveSockets

    const chatWs = new ChatWsServer({
      chat,
      sessions,
      accounts,
      logger,
      defaultChannel: config.defaultChatChannel,
      authTimeoutMs: config.chatAuthTimeoutMs,
      maxFrameBytes: config.limits.maxChatFrameBytes,
      maxOutboundBufferBytes: config.limits.maxWsOutboundBufferBytes,
      statsRateLimit: config.limits.rateLimit.chatStats,
      socialRateLimit: config.limits.rateLimit.chatSocial,
      whisperRateLimit: config.limits.rateLimit.chatWhisper,
      social,
      motd,
      isAccountInGame: (accountName) => gameManager.isAccountInGame(accountName),
      isShuttingDown: () => shuttingDown,
      clock,
    })
    startupChatWs = chatWs
    chatWsRef = chatWs

    const gameWs = new GameWsServer({
      gameManager,
      logger,
      helloTimeoutMs: config.gameHelloTimeoutMs,
      maxPayloadBytes: config.limits.maxGamePayloadBytes,
      maxOutboundBufferBytes: config.limits.maxWsOutboundBufferBytes,
      sessionResumeGraceMs: config.limits.sessionResumeGraceMs,
      maxResumeBufferFrames: config.limits.maxResumeBufferFrames,
      maxResumeBufferBytes: config.limits.maxResumeBufferBytes,
    })
    startupGameWs = gameWs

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
      chat,
      social,
      motd,
      gameManager,
      logger,
      isShuttingDown: () => shuttingDown,
      isDraining: () => drainEnabled,
      getDrainReason: () => drainReason,
      onSessionLogout: (token) => {
        chatWs.disconnectToken(token, 'Logged out')
      },
      onPasswordChanged: (accountName, keepToken) =>
        chatWs.disconnectAccountExceptToken(
          accountName,
          keepToken,
          'Password changed',
          4001,
          'UNAUTHENTICATED',
        ),
      onCharacterSelected: (accountName, charName) => {
        chatWs.setActiveCharacter(accountName, charName)
      },
      onCharacterDeleted: (accountName, charName) => {
        chatWs.clearActiveCharacterIfMatches(accountName, charName)
      },
    })

    const httpServer = createUnderlyingServer(config, httpHandler)
    startupHttpServer = httpServer
    await worldEvents.init()
    if (controlHub !== null) {
      await controlHub.start()
    } else {
      await scheduler.start()
    }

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
        // Audit C6: in Control Plane role, /ws/game is hosted exclusively on stateless Game Nodes.
        if (isControlRole) {
          writeUpgradeRejection(socket, '404 Not Found')
          return
        }
        gameWs.handleUpgrade(req, socket, head, url, ip)
        return
      }
      writeUpgradeRejection(socket, '404 Not Found')
    })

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
      const nowMs = Date.now()
      const gm = await gameManager.runMaintenanceSweep(nowMs)
      const prunedRateBuckets = rateLimiter.pruneStale(nowMs) + chatWs.pruneRateBuckets(nowMs)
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
    startupMaintenanceTimer = maintenanceTimer
    if (typeof maintenanceTimer === 'object' && maintenanceTimer !== null && 'unref' in maintenanceTimer) {
      maintenanceTimer.unref()
    }

    const buildStatus = (
      workers: readonly WorkerStatsSnapshot[],
      nodesOverride?: readonly ClusterNodeStatusSnapshot[],
    ): RealmServerStatusSnapshot => {
      const clusterNodes =
        controlHub !== null ? (nodesOverride ?? controlHub.listNodes()) : undefined
      const tickHistogram =
        controlHub !== null
          ? controlHub.getAggregatedTickHistogram()
          : mergeTickHistograms(workers.map((w) => w.histogram))
      const hasFullDrlg =
        controlHub !== null
          ? (controlHub.expectedDrlgHash !== null &&
              controlHub.expectedDrlgHash !== SYNTHETIC_DRLG_HASH) ||
            (clusterNodes !== undefined &&
              clusterNodes.some((n) => n.drlgHash !== SYNTHETIC_DRLG_HASH))
          : sharedDrlg !== null
      const mem = process.memoryUsage()
      const drain = getDrainState()
      return {
        status: shuttingDown ? 'shutting_down' : drain.enabled ? 'draining' : 'ok',
        draining: drain.enabled,
        drain,
        role: config.role,
        storageBackend: config.storage,
        ...(clusterNodes !== undefined ? { nodes: clusterNodes } : {}),
        version: '1.13c',
        bootId,
        startedAt,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        workerMode: config.workerMode,
        hasFullDrlg,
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

    const broadcastImpl = async (req: RealmBroadcastRequest): Promise<RealmBroadcastResult> => {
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
    }

    const onDrainDeadlineExpired = (gen: number): void => {
      if (gen !== drainGeneration || shuttingDown || !drainEnabled) return
      drainTimer = null
      drainExpiredAt = Date.now()
      drainAutoClosing = true

      const closeReason = drainReason ?? 'Server drain countdown expired'
      const closeBroadcast = truncateUtf8(
        drainReason !== null
          ? `Server maintenance drain expired; closing room: ${drainReason}`
          : 'Server maintenance drain expired; closing room.',
        255,
      )

      let runPromise!: Promise<void>
      runPromise = Promise.resolve().then(async () => {
        try {
          const res = await gameManager.forceCloseAllRooms({
            reason: closeReason,
            broadcastMessage: closeBroadcast,
            saveReason: 'drain_close',
          })
          if (gen === drainGeneration && !shuttingDown && drainEnabled) {
            drainAutoClosedRooms += res.closedRooms
          }
          logger.log(
            res.failedRooms > 0 ? 'warn' : 'info',
            'server',
            'Drain countdown expired; completed room auto-close',
            {
              closedRooms: res.closedRooms,
              failedRooms: res.failedRooms,
              kickedPlayers: res.kickedPlayers,
              savedPlayers: res.savedPlayers,
            },
          )
          // CRITICAL: Never append to adminHandle.auditLog once shuttingDown is true (step 0 closes adminHandle).
          if (!shuttingDown && adminHandle !== null) {
            await adminHandle.auditLog
              .append({
                actor: 'system',
                method: 'POST',
                path: '/admin/api/drain',
                params: {
                  event: 'drain_deadline_expired',
                  closedRooms: res.closedRooms,
                  failedRooms: res.failedRooms,
                  kickedPlayers: res.kickedPlayers,
                  savedPlayers: res.savedPlayers,
                },
                ok: res.failedRooms === 0,
                statusCode: res.failedRooms === 0 ? 200 : 500,
                summary: `Drain deadline expired; auto-closed ${res.closedRooms} room(s) (kicked=${res.kickedPlayers}, saved=${res.savedPlayers}, failed=${res.failedRooms})`,
              })
              .catch(() => {})
          }
        } catch (err) {
          logger.error('server', 'Unexpected error during drain deadline auto-close', {
            error: err instanceof Error ? err.message : String(err),
          })
        } finally {
          if (gen === drainGeneration && !shuttingDown) {
            drainAutoClosing = false
          }
          if (drainAutoClosePromise === runPromise) {
            drainAutoClosePromise = null
          }
        }
      })
      drainAutoClosePromise = runPromise
    }

    const armDrainTimer = (deadlineMs: number, nowMs: number, gen: number): void => {
      const delayMs = Math.max(0, deadlineMs - nowMs)
      const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
        onDrainDeadlineExpired(gen)
      }, delayMs)
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        timer.unref()
      }
      drainTimer = timer
    }

    const setDrainMode = async (req: RealmSetDrainRequest): Promise<RealmSetDrainResult> => {
      if (shuttingDown) {
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503, {
          apiCode: 'SERVER_DOWN',
        })
      }
      if (typeof req.enabled !== 'boolean') {
        throw new RealmDomainError('BAD_REQUEST', 'enabled boolean is required', 400)
      }
      if (req.timeoutSec !== undefined && req.deadlineMs !== undefined) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'Specify at most one of timeoutSec or deadlineMs',
          400,
        )
      }
      if (!req.enabled && (req.timeoutSec !== undefined || req.deadlineMs !== undefined)) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'timeoutSec and deadlineMs are only valid when enabled is true',
          400,
        )
      }

      const cleanReason = sanitizeDrainReason(req.reason)
      const nowMs = Date.now()
      let resolvedDeadlineMs: number | null = null
      if (req.timeoutSec !== undefined) {
        if (
          typeof req.timeoutSec !== 'number' ||
          !Number.isFinite(req.timeoutSec) ||
          req.timeoutSec <= 0 ||
          req.timeoutSec > MAX_DRAIN_WINDOW_SEC
        ) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `timeoutSec must be a finite number in (0, ${MAX_DRAIN_WINDOW_SEC}]`,
            400,
          )
        }
        resolvedDeadlineMs = nowMs + Math.max(1, Math.ceil(req.timeoutSec * 1000))
      } else if (req.deadlineMs !== undefined) {
        if (
          typeof req.deadlineMs !== 'number' ||
          !Number.isSafeInteger(req.deadlineMs) ||
          req.deadlineMs <= nowMs ||
          req.deadlineMs > nowMs + MAX_DRAIN_WINDOW_MS
        ) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'deadlineMs must be a future safe integer epoch ms within 24 hours',
            400,
          )
        }
        resolvedDeadlineMs = req.deadlineMs
      }

      let broadcastMessage: string | null = null
      if (req.broadcast === undefined || req.broadcast === false) {
        broadcastMessage = null
      } else if (req.broadcast === true) {
        if (req.enabled) {
          if (resolvedDeadlineMs !== null) {
            const secs = Math.max(1, Math.ceil((resolvedDeadlineMs - nowMs) / 1000))
            const raw =
              cleanReason !== null
                ? `Server entering maintenance drain (closing in ${secs}s): ${cleanReason}`
                : `Server entering maintenance drain (closing in ${secs}s).`
            broadcastMessage = truncateUtf8(raw, 255)
          } else {
            const raw =
              cleanReason !== null
                ? `Server entering maintenance drain: ${cleanReason}`
                : 'Server entering maintenance drain.'
            broadcastMessage = truncateUtf8(raw, 255)
          }
        } else {
          broadcastMessage = 'Server maintenance drain cancelled; new games are now open.'
        }
      } else if (typeof req.broadcast === 'string') {
        if (req.broadcast.trim().length === 0) {
          throw new RealmDomainError('BAD_REQUEST', 'broadcast message must not be empty', 400)
        }
        if (DRAIN_CTRL_CHAR_RE.test(req.broadcast)) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'broadcast message must not contain control characters',
            400,
          )
        }
        if (Buffer.byteLength(req.broadcast, 'utf8') > 255) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'broadcast message must be at most 255 UTF-8 bytes',
            400,
          )
        }
        broadcastMessage = req.broadcast
      } else {
        throw new RealmDomainError('BAD_REQUEST', 'broadcast must be a boolean or string', 400)
      }

      let changed = false
      if (req.enabled) {
        if (!drainEnabled) {
          changed = true
          drainGeneration++
          clearDrainTimer()
          drainEnabled = true
          drainStartedAt = nowMs
          drainReason = cleanReason
          drainDeadlineMs = resolvedDeadlineMs
          drainExpiredAt = null
          drainAutoClosing = false
          drainAutoClosedRooms = 0
        } else {
          changed = drainReason !== cleanReason || drainDeadlineMs !== resolvedDeadlineMs
          drainGeneration++
          clearDrainTimer()
          drainReason = cleanReason
          drainDeadlineMs = resolvedDeadlineMs
          drainExpiredAt = null
          drainAutoClosing = false
        }
        gameManager.setDraining(true, drainReason)
        if (drainDeadlineMs !== null) {
          armDrainTimer(drainDeadlineMs, nowMs, drainGeneration)
        }
        logger.info('server', 'Drain mode enabled', {
          changed,
          reason: drainReason,
          deadlineMs: drainDeadlineMs,
          activeGames: gameManager.activeGameCount,
          onlinePlayers: gameManager.onlinePlayerCount,
        })
      } else {
        changed = drainEnabled
        drainGeneration++
        clearDrainTimer()
        drainEnabled = false
        drainStartedAt = null
        drainReason = null
        drainDeadlineMs = null
        drainExpiredAt = null
        drainAutoClosing = false
        drainAutoClosedRooms = 0
        gameManager.setDraining(false, null)
        logger.info('server', 'Drain mode disabled', {
          changed,
          activeGames: gameManager.activeGameCount,
          onlinePlayers: gameManager.onlinePlayerCount,
        })
      }

      let broadcastSent = false
      let inGameRecipients = 0
      let chatRecipients = 0
      if (broadcastMessage !== null) {
        const bRes = await broadcastImpl({
          scope: 'global',
          message: broadcastMessage,
          color: 4,
          chatType: 4,
          senderName: 'Server',
        })
        broadcastSent = true
        inGameRecipients = bRes.inGameRecipients
        chatRecipients = bRes.chatRecipients
      }

      return {
        draining: drainEnabled,
        changed,
        drain: getDrainState(),
        activeGames: gameManager.activeGameCount,
        onlinePlayers: gameManager.onlinePlayerCount,
        broadcast: {
          sent: broadcastSent,
          inGameRecipients,
          chatRecipients,
        },
      }
    }

    const setMotd = async (
      text: string,
      opts?: RealmSetMotdOptions,
    ): Promise<RealmSetMotdResult> => {
      if (shuttingDown) {
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503, {
          apiCode: 'SERVER_DOWN',
        })
      }
      const updated = await motd.setMotd(text, opts?.updatedBy)
      let sent = false
      let chatRecipients = 0
      if (opts?.broadcast === true && updated.lines.length > 0) {
        sent = true
        for (const line of updated.lines) {
          const count = chatWs.broadcastGlobal(line, 'Server')
          if (count > chatRecipients) {
            chatRecipients = count
          }
        }
      }
      logger.info('server', 'Updated realm MOTD', {
        updatedBy: updated.updatedBy,
        lineCount: updated.lines.length,
        cleared: updated.text.length === 0,
        broadcastSent: sent,
        chatRecipients,
      })
      return {
        motd: updated,
        broadcast: {
          sent,
          chatRecipients,
        },
      }
    }

    const close = (): Promise<void> => {
      if (closePromise !== null) return closePromise
      shuttingDown = true
      drainGeneration++
      clearDrainTimer()
      drainAutoClosing = false
      gameManager.setShuttingDown(true)
      worldEvents.setShuttingDown(true)
      clearInterval(maintenanceTimer)

      closePromise = (async () => {
        const shutdownDeadlineMs = Date.now() + config.shutdownSaveTimeoutMs
        let firstError: unknown
        let hasFirstError = false
        const recordCloseError = (step: string, err: unknown): void => {
          if (!hasFirstError) {
            firstError = err
            hasFirstError = true
          }
          logger.error('server', `Error during realm server shutdown step (${step})`, {
            bootId,
            error: err instanceof Error ? err.message : String(err),
          })
        }

        logger.info('server', 'Starting graceful realm server shutdown', {
          bootId,
          activeGames: gameManager.activeGameCount,
          onlinePlayers: gameManager.onlinePlayerCount,
          inFlightSaves: saveCoordinator.inFlightCount,
        })

        try {
          // 0. Close optional Admin HTTP listener (flushes audit log before shutdown finishes).
          if (adminHandle !== null) {
            try {
              await adminHandle.close().catch(() => {})
            } catch (err) {
              recordCloseError('admin.close', err)
            }
          }

          // 1. End all active games while listener returns 503 SERVER_DOWN to new create/join & WS upgrades.
          try {
            await gameManager.shutdownAllGames(Math.max(0, shutdownDeadlineMs - Date.now()))
          } catch (err) {
            recordCloseError('shutdownAllGames', err)
          }

          // 1b. Boundedly await any in-flight drain auto-close promise within remaining shutdown budget (C1/C3).
          if (drainAutoClosePromise !== null) {
            const remainingAutoCloseMs = Math.max(0, shutdownDeadlineMs - Date.now())
            if (remainingAutoCloseMs > 0) {
              let acTimer: ReturnType<typeof setTimeout> | null = null
              try {
                await Promise.race([
                  drainAutoClosePromise.catch(() => {}),
                  new Promise<void>((resolveWait) => {
                    acTimer = setTimeout(resolveWait, remainingAutoCloseMs)
                  }),
                ])
              } finally {
                if (acTimer !== null) clearTimeout(acTimer)
              }
            }
          }

          // 2. Flush in-flight SaveCoordinator writes within the configured shutdownSaveTimeoutMs budget (C6).
          const flushBudgetMs = Math.max(0, shutdownDeadlineMs - Date.now())
          try {
            await saveCoordinator.flushAll(flushBudgetMs)
          } catch (err) {
            recordCloseError('saveCoordinator.flushAll', err)
          }

          // 3. Terminate worker threads BEFORE releasing any character locks so no live worker can
          //    emit late mutations or saves after unlock (C6).
          try {
            await scheduler.shutdown()
          } catch (err) {
            recordCloseError('scheduler.shutdown', err)
          }

          // 3b. Flush any in-flight WorldEventManager disk persistence (including late consumed SoJs).
          try {
            await worldEvents.flush().catch((err: unknown) => {
              logger.error('server', 'Failed to flush world events state during shutdown', {
                error: err instanceof Error ? err.message : String(err),
              })
            })
          } catch (err) {
            logger.error('server', 'Failed to flush world events state during shutdown', {
              error: err instanceof Error ? err.message : String(err),
            })
          }

          // 4. Briefly drain any late saves posted during worker teardown within remaining budget.
          if (saveCoordinator.inFlightCount > 0) {
            const lateBudgetMs = Math.min(1_000, Math.max(0, shutdownDeadlineMs - Date.now()))
            if (lateBudgetMs > 0) {
              try {
                await saveCoordinator.flushAll(lateBudgetMs)
              } catch (err) {
                recordCloseError('saveCoordinator.lateFlush', err)
              }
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
          try {
            await gameManager.releaseAllOwnedLocks(lockReleaseBudgetMs)
          } catch (err) {
            recordCloseError('releaseAllOwnedLocks', err)
          }
        } finally {
          // 5b. Close ControlHub AFTER all remote games drained & locks released (Audit C6 / Rev-C I1).
          if (controlHub !== null) {
            try {
              await controlHub.close()
            } catch (err) {
              logger.warn('server', 'Error closing ControlHub during shutdown', {
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }

          // 6. Close HTTP listener and WS servers cleanly.
          try {
            const httpClosedPromise = httpServer.listening
              ? new Promise<void>((resolveHttp) => {
                  httpServer.close(() => resolveHttp())
                })
              : Promise.resolve()
            await Promise.allSettled([
              Promise.resolve().then(() => gameWs.closeAll()),
              Promise.resolve().then(() => chatWs.closeAll()),
            ])
            for (const sock of Array.from(activeSockets)) {
              if (!sock.destroyed) {
                sock.destroy()
              }
            }
            await httpClosedPromise
          } catch (err) {
            logger.warn('server', 'Error closing HTTP/WS listeners during shutdown', {
              error: err instanceof Error ? err.message : String(err),
            })
          }

          // 7. Close persistence storage (SQLite DatabaseSync) strictly LAST (Audit C6 / Rev-C I1).
          try {
            storage.close?.()
          } catch (err) {
            logger.warn('server', 'Error closing realm storage during shutdown', {
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }

        if (hasFirstError) {
          throw firstError
        }
        logger.info('server', 'Realm server stopped cleanly', { bootId })
      })()

      return closePromise
    }

    logger.info('server', 'Realm server listening', {
      bootId,
      role: config.role,
      storage: config.storage,
      url,
      ...(controlHub !== null ? { clusterUrl: controlHub.url } : {}),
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
        social,
        motd,
      },
      saveCoordinator,
      scheduler,
      controlHub,
      gameManager,
      worldEvents,
      chatWs,
      gameWs,
      get admin(): AdminServerHandle | null {
        return adminHandle
      },
      get isShuttingDown(): boolean {
        return shuttingDown
      },
      get isDraining(): boolean {
        return drainEnabled
      },

      listClusterNodes: () => (controlHub !== null ? controlHub.listNodes() : []),
      setClusterNodeDraining: async (
        nodeId: string,
        enabled: boolean,
        reason?: string | null,
      ): Promise<ClusterNodeStatusSnapshot | null> => {
        if (controlHub === null) return null
        return await controlHub.setNodeDraining(nodeId, enabled, reason)
      },
      listRooms: () => gameManager.listRooms(),
      getRoomDetail: (gameId: number) => gameManager.getRoomDetail(gameId),
      getRoomControls: (gameId: number) => gameManager.getRoomControls(gameId),
      executeRoomControl: (gameId: number, command: RoomControlCommand) =>
        gameManager.executeRoomControl(gameId, command),
      forceCloseRoom: async (
        gameId: number,
        opts?: AdminForceCloseRoomOptions,
      ): Promise<AdminForceCloseRoomResult> => {
        if (shuttingDown) {
          throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503, {
            apiCode: 'SERVER_DOWN',
          })
        }
        return await gameManager.forceCloseRoom(gameId, opts)
      },
      getDrainState,
      setDrainMode,
      getWorldEventsStatus: () => worldEvents.getSnapshot(),
      adjustWorldEventSoj: (req: AdminAdjustSojRequest) => worldEvents.adminAdjustSoj(req),
      triggerWorldEventDclone: (req: AdminTriggerDcloneRequest) =>
        worldEvents.adminTriggerDclone(req),
      getMotd: () => motd.getMotd(),
      setMotd,
      listOnlinePlayers: () => gameManager.listOnlinePlayers(),
      kickPlayer: (charName: string, reason?: string) => gameManager.kickPlayer(charName, reason),
      kickAndAcquireAdminHold: (
        charName: string,
        adminHoldToken: string,
        reason?: string,
        timeoutMs?: number,
      ) => gameManager.kickAndAcquireAdminHold(charName, adminHoldToken, reason, timeoutMs),

      broadcast: broadcastImpl,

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

      getStatus: () =>
        controlHub !== null
          ? buildStatus(controlHub.getAggregatedWorkers(), controlHub.listNodes())
          : buildStatus(scheduler.getWorkerStats()),
      refreshStatus: async () => {
        if (controlHub !== null) {
          const nodes = await controlHub.refreshAllNodeStats(2_000)
          return buildStatus(controlHub.getAggregatedWorkers(), nodes)
        }
        return buildStatus(await scheduler.refreshWorkerStats())
      },
      runMaintenanceSweep,
      forceCrashWorkerForTest: (workerId: number, exitCode?: number) =>
        scheduler.forceCrashWorkerForTest(workerId, exitCode),
      close,
    }

    startupHandedOff = true
    if (config.admin !== undefined && config.admin.enabled) {
      try {
        adminHandle = await startAdminServer(handle, config.admin)
      } catch (err) {
        await close().catch(() => {})
        throw err
      }
    }

    return handle
  } catch (startupErr) {
    if (!startupHandedOff) {
      if (startupMaintenanceTimer !== null) {
        clearInterval(startupMaintenanceTimer)
      }
      startupWorldEvents?.setShuttingDown(true)
      if (startupControlHub !== null) {
        try {
          await startupControlHub.close()
        } catch {
          // ignore secondary cleanup error
        }
      }
      if (startupScheduler !== null) {
        try {
          await startupScheduler.shutdown()
        } catch {
          // ignore secondary cleanup error
        }
      }
      if (startupWorldEvents !== null) {
        try {
          await startupWorldEvents.flush()
        } catch {
          // ignore secondary cleanup error
        }
      }
      const wsCloses: Promise<unknown>[] = []
      if (startupGameWs !== null) {
        const gws = startupGameWs
        wsCloses.push(Promise.resolve().then(() => gws.closeAll()))
      }
      if (startupChatWs !== null) {
        const cws = startupChatWs
        wsCloses.push(Promise.resolve().then(() => cws.closeAll()))
      }
      if (wsCloses.length > 0) {
        await Promise.allSettled(wsCloses)
      }
      for (const sock of Array.from(startupActiveSockets)) {
        if (!sock.destroyed) {
          sock.destroy()
        }
      }
      if (startupHttpServer !== null && startupHttpServer.listening) {
        const srv = startupHttpServer
        await new Promise<void>((resolveHttp) => {
          srv.close(() => resolveHttp())
        })
      }
      try {
        storage.close?.()
      } catch {
        // ignore secondary storage close error
      }
    }
    throw startupErr
  }
}
