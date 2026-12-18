/**
 * Authoritative closed-realm game lifecycle & character-lock coordinator
 * (`realm-server/game-manager.ts`, SPEC.md §6.2 & §7.3 hooks).
 *
 * Bridges pure Phase 4 domain services (`GameDirectoryService`, `SessionService`,
 * `CharacterService`, `LadderService`), atomic `RealmStorage` character locks, single-flight
 * `SaveCoordinator`, `WorkerScheduler`, and `/ws/game` client sockets.
 *
 * Key invariants:
 * - Main thread is the SOLE owner of disk I/O and character locks (zero disk access in workers).
 * - Synchronous per-game slot reservation prevents concurrent `/join` calls from exceeding `maxPlayers` (<= 8).
 * - Character lock lifecycle: `pending` (acquired on `/join` with `O_CREAT|O_EXCL`) -> `ingame`
 *   (on kernel `EnterGame` with `workerId`) -> released ONLY after `SaveCoordinator.waitForChar()`
 *   finishes on `LeaveGame`/`UnlockDatabaseCharacter`/disconnect/shutdown — OR atomically handed
 *   off in-place to `admin_maintenance` when `pendingAdminHold` is armed (`kickAndAcquireAdminHold`).
 * - Worker crash recovery: closes affected `/ws/game` sockets with `1011`, removes games from
 *   directory, awaits any in-flight save, verifies/restores latest valid `.d2s` backup, releases
 *   every lock owned by the crashed `workerId`, and logs a structured `level: "error"` alert.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { randomBytes } from 'node:crypto'
import {
  REALM_GAME_PROTOCOL_VERSION_113C,
  type CharClassId,
  type RealmGameControlPayload,
  type RealmGameHelloC2s,
  type RealmJoinGameTicket,
} from '../src/netproto/index.ts'
import {
  MAX_PLAYERS_PER_GAME,
  RealmDomainError,
  RoomControlError,
  canonicalRealmKey,
  encodeBytesBase64Url,
  encodeSafeStorageKey,
  validateRealmD2sBytes,
  type AccountService,
  type CharacterLockInfo,
  type CharacterService,
  type D2gsRealmCloseGameInfo113c,
  type GameDirectoryService,
  type LadderService,
  type RealmGameCharacterDescriptor,
  type RealmGameJoinToken,
  type RealmGameRecord,
  type RealmStorage,
  type RoomControlCommand,
  type RoomControlExecuteResult,
  type RoomControlSnapshot,
  type SessionService,
} from '../src/server-host/index.ts'
import type { RealmLogger } from './logger.ts'
import type { SaveCoordinator } from './save-coordinator.ts'
import type { WorkerCrashEvent, WorkerScheduler } from './scheduler.ts'
import type { WorkerRealmCallbackPayload, WorkerStatsSnapshot } from './worker-protocol.ts'

export interface GameClientWsSink {
  sendS2c(bytes: Uint8Array): void
  sendControl?(payload: RealmGameControlPayload): void
  close(code: number, reason: string, sendCloseFrame?: boolean): void
}

export interface AcceptedGameWsHello {
  readonly gameId: number
  readonly clientId: number
  readonly workerId: number
  readonly ticket: RealmGameJoinToken
  readonly charClass: CharClassId
  readonly address: string
  readonly lockToken: string
  cancelBeforeAttach(): Promise<void>
}

export interface AdminRoomPlayerView {
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: number
  readonly level: number
  readonly areaId: number
  readonly rttMs: number
  readonly entered: boolean
  readonly connectedAt: number
}

export interface AdminRoomSummary {
  readonly gameId: number
  readonly name: string
  readonly description: string
  readonly hasPassword: boolean
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly maxPlayers: number
  readonly playerCount: number
  readonly pendingCount: number
  readonly uptimeSec: number
  readonly workerId: number
  readonly threadId: number
  readonly hasFullDrlg: boolean
  readonly tickAvgMs: number
  readonly tickP99Ms: number
  readonly sandbox: boolean
  readonly paused: boolean
  readonly activeModifierCount: number
  readonly createdAt: number
}

export interface AdminRoomDetail extends AdminRoomSummary {
  readonly frame: number
  readonly controls: RoomControlSnapshot
  readonly players: readonly AdminRoomPlayerView[]
}

export interface AdminOnlinePlayerView extends AdminRoomPlayerView {
  readonly gameId: number
  readonly gameName: string
  readonly workerId: number
}

export interface AdminHoldAcquireResult {
  readonly acquired: true
  readonly kicked: boolean
  readonly lock: CharacterLockInfo
}

export interface GameCreateRequestInput {
  readonly accountName: string
  readonly charName: string
  readonly name: string
  readonly password?: string | undefined
  readonly description?: string | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly maxPlayers?: number | undefined
  readonly levelDiff?: number | undefined
}

export interface GameJoinRequestInput {
  readonly accountName: string
  readonly charName: string
  readonly gameName: string
  readonly password?: string | undefined
}

interface PendingJoinEntry {
  readonly gameSessionId: string
  readonly gameId: number
  readonly workerId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly lockToken: string
  readonly expiresAt: number
  consumedOrCancelled: boolean
}

interface InFlightJoinEntry {
  readonly gameId: number
  readonly workerId: number
  readonly charName: string
  readonly accountName: string
  readonly lockToken: string
  lockAcquired: boolean
  cancelled: boolean
  readonly done: Promise<void>
  readonly resolveDone: () => void
}

interface AcceptedPendingAttachEntry {
  readonly gameId: number
  readonly clientId: number
  readonly workerId: number
  readonly charName: string
  readonly accountName: string
  readonly lockToken: string
  cancelled: boolean
  readonly releaseLockOnce: () => Promise<void>
}

interface ActiveClientEntry {
  readonly gameId: number
  readonly clientId: number
  readonly workerId: number
  readonly charName: string
  readonly accountName: string
  charClass: number
  level: number
  areaId: number
  rttMs: number
  readonly lockToken: string
  lockState: 'pending' | 'ingame' | 'released'
  lockTransitionPromise: Promise<void> | null
  lockReleasePromise: Promise<void> | null
  attachedToWorker: boolean
  socketClosed: boolean
  cancelledBeforeAttach: boolean
  attachPromise: Promise<void> | null
  entered: boolean
  readonly connectedAt: number
  logonTimer: ReturnType<typeof setTimeout> | null
  readonly sink: GameClientWsSink
}

interface GameRuntimeMeta {
  readonly gameId: number
  readonly name: string
  readonly workerId: number
  readonly threadId: number
  readonly createdAt: number
  readonly hasFullDrlg: boolean
}

interface AdminHoldWaiter {
  readonly adminHoldToken: string
  readonly resolve: (lock: CharacterLockInfo) => void
  readonly reject: (err: Error) => void
}

interface VerifiableCharacterStore {
  verifyOrRestoreLatestBackupBySafeKey(
    safeKey: string,
    displayCharName: string,
    restoredAt: number,
  ): Promise<{ readonly d2sValid: boolean; readonly restoredBackupId?: string | undefined }>
}

function hasSafeKeyVerifier(store: unknown): store is VerifiableCharacterStore {
  return (
    typeof store === 'object' &&
    store !== null &&
    'verifyOrRestoreLatestBackupBySafeKey' in store &&
    typeof (store as { readonly verifyOrRestoreLatestBackupBySafeKey?: unknown })
      .verifyOrRestoreLatestBackupBySafeKey === 'function'
  )
}

function randomNonZeroU32(): number {
  const val = randomBytes(4).readUInt32LE(0) >>> 0
  return val === 0 ? 1 : val
}

function makeClientKey(gameId: number, clientId: number): string {
  return `${gameId}:${clientId}`
}

function buildCharDescriptor(
  charName: string,
  accountName: string,
  d2sBytes: Uint8Array,
  summary: { readonly charClass: CharClassId; readonly level: number; readonly progression?: number | undefined },
  playerInfoFileTime: { readonly lo: number; readonly hi: number },
): RealmGameCharacterDescriptor {
  const statusFlags = d2sBytes.byteLength > 0x24 ? d2sBytes[0x24]! : 0x20
  const progression =
    summary.progression !== undefined
      ? summary.progression & 0x1f
      : d2sBytes.byteLength > 0x25
        ? d2sBytes[0x25]! & 0x1f
        : 0
  return {
    charName,
    accountName,
    charClass: summary.charClass,
    level: summary.level,
    statusFlags,
    progression,
    playerInfoFileTime,
  }
}

export interface GameManagerOptions {
  readonly bootId: string
  readonly storage: RealmStorage
  readonly accounts: AccountService
  readonly characters: CharacterService
  readonly sessions: SessionService
  readonly games: GameDirectoryService
  readonly ladder: LadderService
  readonly saveCoordinator: SaveCoordinator
  readonly logger: RealmLogger
  readonly joinTokenTtlMs: number
  readonly c2sLogonTimeoutMs: number
}

export class GameManager {
  private readonly bootId: string
  private readonly storage: RealmStorage
  private readonly accounts: AccountService
  private readonly characters: CharacterService
  private readonly sessions: SessionService
  private readonly games: GameDirectoryService
  private readonly ladder: LadderService
  private readonly saveCoordinator: SaveCoordinator
  private readonly logger: RealmLogger
  private readonly joinTokenTtlMs: number
  private readonly c2sLogonTimeoutMs: number

  private scheduler: WorkerScheduler | null = null
  private readonly runtimeByGameId = new Map<number, GameRuntimeMeta>()
  /** Authoritative main-thread defense-in-depth latch for sandboxed rooms (blocks saves & ladder). */
  private readonly sandboxGameIds = new Set<number>()
  /** Authoritative main-thread mirror of paused rooms for out-of-band `/ws/game` CONTROL frame sync. */
  private readonly pausedGameIds = new Set<number>()
  private readonly pendingTickets = new Map<string, PendingJoinEntry>()
  private readonly inFlightJoinsByChar = new Map<string, Set<InFlightJoinEntry>>()
  private readonly acceptedJoinsByChar = new Map<string, AcceptedPendingAttachEntry>()
  private readonly clientsByKey = new Map<string, ActiveClientEntry>()
  private readonly clientByChar = new Map<string, ActiveClientEntry>()
  private readonly crashRecoveryBarrierByChar = new Map<string, Promise<void>>()
  private readonly adminHoldWaiters = new Map<string, AdminHoldWaiter[]>()
  private readonly inFlightLockReleases = new Set<Promise<void>>()
  private nextClientId = 1
  private nextGameData = 1
  private shuttingDown = false

  constructor(options: GameManagerOptions) {
    this.bootId = options.bootId
    this.storage = options.storage
    this.accounts = options.accounts
    this.characters = options.characters
    this.sessions = options.sessions
    this.games = options.games
    this.ladder = options.ladder
    this.saveCoordinator = options.saveCoordinator
    this.logger = options.logger
    this.joinTokenTtlMs = options.joinTokenTtlMs
    this.c2sLogonTimeoutMs = options.c2sLogonTimeoutMs
  }

  bindScheduler(scheduler: WorkerScheduler): void {
    this.scheduler = scheduler
  }

  setShuttingDown(value: boolean): void {
    this.shuttingDown = value
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown
  }

  private requireScheduler(): WorkerScheduler {
    if (this.scheduler === null) {
      throw new Error('GameManager scheduler is not bound')
    }
    return this.scheduler
  }

  private allocateClientId(): number {
    const id = this.nextClientId >>> 0
    this.nextClientId = id >= 0xffff_ffff ? 1 : (id + 1) >>> 0
    return id === 0 ? 1 : id
  }

  private allocateGameData(): number {
    const id = this.nextGameData >>> 0
    this.nextGameData = id >= 0xffff_ffff ? 1 : (id + 1) >>> 0
    return id === 0 ? 1 : id
  }

  private countReservedSlots(gameId: number): number {
    const uniqueChars = new Set<string>()
    const dir = this.games.getGameById(gameId)
    if (dir !== undefined && dir !== null) {
      for (const p of dir.players) {
        uniqueChars.add(canonicalRealmKey(p.name))
      }
    }
    for (const set of this.inFlightJoinsByChar.values()) {
      for (const inf of set) {
        if (inf.gameId === gameId && !inf.cancelled) {
          uniqueChars.add(canonicalRealmKey(inf.charName))
        }
      }
    }
    for (const p of this.pendingTickets.values()) {
      if (p.gameId === gameId && !p.consumedOrCancelled) {
        uniqueChars.add(canonicalRealmKey(p.charName))
      }
    }
    for (const acc of this.acceptedJoinsByChar.values()) {
      if (acc.gameId === gameId && !acc.cancelled) {
        uniqueChars.add(canonicalRealmKey(acc.charName))
      }
    }
    for (const c of this.clientsByKey.values()) {
      if (c.gameId === gameId) {
        uniqueChars.add(canonicalRealmKey(c.charName))
      }
    }
    return uniqueChars.size
  }

  private removeActiveClientEntry(entry: ActiveClientEntry): void {
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    entry.entered = false
    const key = makeClientKey(entry.gameId, entry.clientId)
    if (this.clientsByKey.get(key) === entry) {
      this.clientsByKey.delete(key)
    }
    const charKey = canonicalRealmKey(entry.charName)
    if (this.clientByChar.get(charKey) === entry) {
      this.clientByChar.delete(charKey)
    }
  }

  private trackLockRelease(promise: Promise<void>): Promise<void> {
    this.inFlightLockReleases.add(promise)
    void promise.finally(() => {
      this.inFlightLockReleases.delete(promise)
    })
    return promise
  }

  private async notifyAdminHoldIfHandedOff(charName: string): Promise<void> {
    const key = canonicalRealmKey(charName)
    const waiters = this.adminHoldWaiters.get(key)
    if (waiters === undefined || waiters.length === 0) return
    const current = await this.storage.locks.getCharLock(charName).catch(() => null)
    if (current === null || current.state !== 'admin_maintenance') return
    const remaining: AdminHoldWaiter[] = []
    for (const w of waiters) {
      if (current.lockToken === w.adminHoldToken) {
        w.resolve(current)
      } else {
        remaining.push(w)
      }
    }
    if (remaining.length === 0) {
      this.adminHoldWaiters.delete(key)
    } else {
      this.adminHoldWaiters.set(key, remaining)
    }
  }

  private async releaseLockByToken(charName: string, lockToken: string): Promise<void> {
    try {
      const deleted = await this.storage.locks.releaseCharLock(charName, lockToken)
      if (!deleted) {
        await this.notifyAdminHoldIfHandedOff(charName)
      }
    } catch (err) {
      if (err instanceof RealmDomainError && err.code === 'LOCK_TOKEN_MISMATCH') {
        await this.notifyAdminHoldIfHandedOff(charName)
        return
      }
      this.logger.error('game-manager', 'Failed to release character lock', {
        charName,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private releaseClientLockOnce(entry: ActiveClientEntry): Promise<void> {
    if (entry.lockReleasePromise !== null) {
      return entry.lockReleasePromise
    }
    const charKey = canonicalRealmKey(entry.charName)
    const task = this.trackLockRelease(
      (async () => {
        if (entry.lockTransitionPromise !== null) {
          await entry.lockTransitionPromise.catch(() => {})
        }
        // CRITICAL: Never release a character lock while any save (or retry) is still in flight.
        await this.saveCoordinator.waitForChar(entry.charName)
        // CRITICAL (I1): Never release a lock ahead of an active worker crash-recovery .d2s restore.
        const barrier = this.crashRecoveryBarrierByChar.get(charKey)
        if (barrier !== undefined) {
          await barrier.catch(() => {})
        }
        if (entry.lockState === 'released') return
        entry.lockState = 'released'
        await this.releaseLockByToken(entry.charName, entry.lockToken)
      })(),
    )
    entry.lockReleasePromise = task
    return task
  }

  private async loadOwnedCharacter(accountName: string, charName: string) {
    const cleanName = typeof charName === 'string' ? charName.trim() : ''
    if (cleanName.length === 0) {
      throw new RealmDomainError('BAD_REQUEST', 'charName is required', 400)
    }
    const view = await this.characters.getCharacter(cleanName)
    if (view === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${cleanName}" not found`, 404)
    }
    if (canonicalRealmKey(view.meta.accountName) !== canonicalRealmKey(accountName)) {
      throw new RealmDomainError(
        'FORBIDDEN',
        `Character "${cleanName}" does not belong to account "${accountName}"`,
        403,
      )
    }
    return view
  }

  /** Creates a new closed-realm game in the directory and instantiates its bridge on the least-loaded shard. */
  async createGame(input: GameCreateRequestInput): Promise<RealmGameRecord> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    const scheduler = this.requireScheduler()
    const charView = await this.loadOwnedCharacter(input.accountName, input.charName)
    const creator = buildCharDescriptor(
      charView.meta.charName,
      charView.meta.accountName,
      charView.d2sBytes,
      charView.summary,
      charView.meta.playerInfoFileTime,
    )
    const clampedMaxPlayers =
      input.maxPlayers !== undefined && Number.isFinite(input.maxPlayers)
        ? Math.max(1, Math.min(MAX_PLAYERS_PER_GAME, Math.trunc(input.maxPlayers)))
        : MAX_PLAYERS_PER_GAME

    const record = this.games.createGame({
      name: input.name,
      ...(input.password !== undefined ? { password: input.password } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
      maxPlayers: clampedMaxPlayers,
      ...(input.levelDiff !== undefined ? { levelDiff: input.levelDiff } : {}),
      creator,
    })

    const gameData = this.allocateGameData()
    try {
      const assigned = await scheduler.createGame({
        gameId: record.gameId,
        name: record.name,
        ...(input.password !== undefined ? { password: input.password } : {}),
        description: record.description,
        difficulty: record.difficulty,
        expansion: record.expansion,
        hardcore: record.hardcore,
        ladder: record.ladder,
        maxPlayers: record.maxPlayers,
        initSeed: randomNonZeroU32(),
        objectSeed: randomNonZeroU32(),
        gameData,
      })
      if (this.shuttingDown) {
        await scheduler.endGame(record.gameId).catch(() => false)
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
      }
      this.games.setWorkerId(record.gameId, assigned.workerId)
      this.runtimeByGameId.set(record.gameId, {
        gameId: record.gameId,
        name: record.name,
        workerId: assigned.workerId,
        threadId: assigned.threadId,
        createdAt: record.createdAt,
        hasFullDrlg: assigned.hasFullDrlg,
      })
      this.saveCoordinator.recordGameCreated(record.gameId, record.createdAt)
      this.logger.info('game-manager', 'Created realm game', {
        gameId: record.gameId,
        gameName: record.name,
        workerId: assigned.workerId,
        threadId: assigned.threadId,
        difficulty: record.difficulty,
        expansion: record.expansion,
        hardcore: record.hardcore,
        ladder: record.ladder,
        hasFullDrlg: assigned.hasFullDrlg,
      })
      return this.games.getGameById(record.gameId) ?? { ...record, workerId: assigned.workerId }
    } catch (err) {
      this.games.removeGame(record.gameId)
      this.runtimeByGameId.delete(record.gameId)
      this.saveCoordinator.removeGame(record.gameId)
      throw err
    }
  }

  /**
   * Validates eligibility, reserves a slot (`<= maxPlayers <= 8`), acquires an exclusive `pending`
   * character lock (`O_CREAT|O_EXCL`), and mints a single-use `/ws/game` join ticket.
   */
  async issueJoinTicket(input: GameJoinRequestInput): Promise<RealmJoinGameTicket> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    const charView = await this.loadOwnedCharacter(input.accountName, input.charName)
    const descriptor = buildCharDescriptor(
      charView.meta.charName,
      charView.meta.accountName,
      charView.d2sBytes,
      charView.summary,
      charView.meta.playerInfoFileTime,
    )
    const game = this.games.assertCanJoin(input.gameName, {
      ...(input.password !== undefined ? { password: input.password } : {}),
      character: descriptor,
    })
    const runtime = this.runtimeByGameId.get(game.gameId)
    if (runtime === undefined) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game "${input.gameName}" is not active`, 404)
    }

    // Reserve slot & register in-flight join synchronously BEFORE awaiting lock acquisition (C3).
    const reserved = this.countReservedSlots(game.gameId)
    if (reserved >= game.maxPlayers) {
      throw new RealmDomainError('GAME_FULL', `Game "${game.name}" is full`, 409)
    }
    const lockToken = encodeBytesBase64Url(randomBytes(16))
    const charKey = canonicalRealmKey(charView.meta.charName)
    let resolveDone!: () => void
    const done = new Promise<void>((res) => {
      resolveDone = res
    })
    const inFlight: InFlightJoinEntry = {
      gameId: game.gameId,
      workerId: runtime.workerId,
      charName: charView.meta.charName,
      accountName: charView.meta.accountName,
      lockToken,
      lockAcquired: false,
      cancelled: false,
      done,
      resolveDone,
    }
    let inflightSet = this.inFlightJoinsByChar.get(charKey)
    if (inflightSet === undefined) {
      inflightSet = new Set()
      this.inFlightJoinsByChar.set(charKey, inflightSet)
    }
    inflightSet.add(inFlight)

    const nowMs = Date.now()
    let lockAcquired = false
    try {
      await this.storage.locks.acquireCharLock(charView.meta.charName, {
        accountName: charView.meta.accountName,
        state: 'pending',
        owner: 'game',
        bootId: this.bootId,
        lockToken,
        acquiredAt: nowMs,
        gameId: game.gameId,
        workerId: runtime.workerId,
        expiresAt: nowMs + this.joinTokenTtlMs,
      })
      lockAcquired = true
      inFlight.lockAcquired = true

      // Re-verify post-lock: shutdown, cancellation/kick, ban, pendingAdminHold, and live room (C3).
      const [acctAfter, lockAfter] = await Promise.all([
        this.accounts.getAccount(charView.meta.accountName),
        this.storage.locks.getCharLock(charView.meta.charName),
      ])
      if (this.shuttingDown) {
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
      }
      if (acctAfter === null || acctAfter.banned) {
        throw new RealmDomainError('ACCOUNT_BANNED', 'Account is banned', 403)
      }
      if (
        inFlight.cancelled ||
        lockAfter === null ||
        lockAfter.lockToken !== lockToken ||
        lockAfter.pendingAdminHold === true ||
        lockAfter.state === 'admin_maintenance'
      ) {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${charView.meta.charName}" join was cancelled for maintenance`,
          409,
        )
      }
      if (!this.runtimeByGameId.has(game.gameId)) {
        throw new RealmDomainError('GAME_NOT_FOUND', `Game "${game.name}" closed`, 404)
      }

      const ticket = this.sessions.issueGameJoinToken({
        gameId: game.gameId,
        gameName: game.name,
        charName: charView.meta.charName,
        accountName: charView.meta.accountName,
        ttlMs: this.joinTokenTtlMs,
      })
      this.pendingTickets.set(ticket.gameSessionId, {
        gameSessionId: ticket.gameSessionId,
        gameId: game.gameId,
        workerId: runtime.workerId,
        charName: charView.meta.charName,
        accountName: charView.meta.accountName,
        charClass: charView.summary.charClass,
        lockToken,
        expiresAt: ticket.expiresAt,
        consumedOrCancelled: false,
      })

      return {
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        gameSessionId: ticket.gameSessionId,
        wsGamePath: '/ws/game',
        expiresAt: ticket.expiresAt,
      }
    } catch (err) {
      if (lockAcquired) {
        await this.releaseLockByToken(charView.meta.charName, lockToken)
      }
      throw err
    } finally {
      inflightSet.delete(inFlight)
      if (inflightSet.size === 0 && this.inFlightJoinsByChar.get(charKey) === inflightSet) {
        this.inFlightJoinsByChar.delete(charKey)
      }
      resolveDone()
    }
  }

  /**
   * Validates `/ws/game` binary `HELLO`, checks `version === 0x0D`, authenticates bearer token,
   * and atomically consumes the single-use join ticket.
   */
  async acceptGameWsHello(
    hello: RealmGameHelloC2s,
    address: string,
  ): Promise<AcceptedGameWsHello> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    if (hello.version !== REALM_GAME_PROTOCOL_VERSION_113C) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Unsupported client version 0x${(hello.version >>> 0).toString(16)} (expected 0x0d)`,
        400,
        { apiCode: 'GAME_VERSION_MISMATCH' },
      )
    }
    const session = await this.sessions.requireSession(hello.sessionToken)
    const account = await this.accounts.getAccount(session.accountName)
    if (account === null) {
      throw new RealmDomainError('UNAUTHENTICATED', 'Account no longer exists', 401)
    }
    if (account.banned) {
      throw new RealmDomainError('ACCOUNT_BANNED', 'Account is banned', 403)
    }

    let ticket: RealmGameJoinToken
    try {
      ticket = this.sessions.consumeGameJoinToken(hello.gameSessionId, {
        gameId: hello.gameId,
        gameToken: hello.gameToken,
        charName: hello.charName,
        accountName: session.accountName,
      })
    } catch (err) {
      // M2: release pending lock immediately when consumeGameJoinToken detects expiration.
      if (err instanceof RealmDomainError && err.code === 'GAME_TICKET_EXPIRED') {
        const expired = this.pendingTickets.get(hello.gameSessionId)
        if (expired !== undefined && !expired.consumedOrCancelled) {
          expired.consumedOrCancelled = true
          this.pendingTickets.delete(hello.gameSessionId)
          await this.releaseLockByToken(expired.charName, expired.lockToken)
        }
      }
      throw err
    }

    const pending = this.pendingTickets.get(ticket.gameSessionId)
    if (pending === undefined || pending.consumedOrCancelled) {
      throw new RealmDomainError('INVALID_GAME_TICKET', 'Join ticket state is no longer valid', 401)
    }
    pending.consumedOrCancelled = true
    this.pendingTickets.delete(ticket.gameSessionId)

    const charKey = canonicalRealmKey(pending.charName)
    const runtime = this.runtimeByGameId.get(ticket.gameId)
    const dir = this.games.getGameById(ticket.gameId)
    if (this.shuttingDown || runtime === undefined || dir === null) {
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      throw new RealmDomainError(
        this.shuttingDown ? 'SERVER_FULL' : 'GAME_NOT_FOUND',
        this.shuttingDown ? 'Realm server is shutting down' : 'Game is no longer active',
        this.shuttingDown ? 503 : 404,
      )
    }

    // Count currently attached + accepted-not-yet-attached sockets (pending was just popped above).
    let activeCount = 0
    for (const c of this.clientsByKey.values()) {
      if (c.gameId === ticket.gameId) activeCount++
    }
    for (const acc of this.acceptedJoinsByChar.values()) {
      if (acc.gameId === ticket.gameId && !acc.cancelled) activeCount++
    }
    if (activeCount >= dir.maxPlayers) {
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      throw new RealmDomainError('GAME_FULL', `Game "${dir.name}" is full`, 409)
    }

    const clientId = this.allocateClientId()
    let releasePromise: Promise<void> | null = null
    const acceptedEntry: AcceptedPendingAttachEntry = {
      gameId: ticket.gameId,
      clientId,
      workerId: runtime.workerId,
      charName: pending.charName,
      accountName: pending.accountName,
      lockToken: pending.lockToken,
      cancelled: false,
      releaseLockOnce: () => {
        if (releasePromise !== null) return releasePromise
        if (this.acceptedJoinsByChar.get(charKey) === acceptedEntry) {
          this.acceptedJoinsByChar.delete(charKey)
        }
        releasePromise = this.trackLockRelease(
          (async () => {
            const barrier = this.crashRecoveryBarrierByChar.get(charKey)
            if (barrier !== undefined) await barrier.catch(() => {})
            await this.releaseLockByToken(pending.charName, pending.lockToken)
          })(),
        )
        return releasePromise
      },
    }
    // Synchronously bridge pendingTickets -> acceptedJoinsByChar with ZERO tracking gap (C3).
    this.acceptedJoinsByChar.set(charKey, acceptedEntry)

    return {
      gameId: ticket.gameId,
      clientId,
      workerId: runtime.workerId,
      ticket,
      charClass: pending.charClass,
      address,
      lockToken: pending.lockToken,
      cancelBeforeAttach: async () => {
        acceptedEntry.cancelled = true
        await acceptedEntry.releaseLockOnce()
      },
    }
  }

  /**
   * Attaches a validated `/ws/game` client socket to its worker shard.
   * Caller MUST send binary `HELLO S2C { ok: true, gameId }` BEFORE calling this method so the
   * worker's immediate `[0xAF, 0x01]` greeting arrives strictly after `HELLO S2C`.
   */
  async attachGameClient(accepted: AcceptedGameWsHello, sink: GameClientWsSink): Promise<void> {
    const scheduler = this.requireScheduler()
    const key = makeClientKey(accepted.gameId, accepted.clientId)
    const charKey = canonicalRealmKey(accepted.ticket.charName)
    const pendingAccept = this.acceptedJoinsByChar.get(charKey)
    if (pendingAccept !== undefined && pendingAccept.lockToken === accepted.lockToken) {
      this.acceptedJoinsByChar.delete(charKey)
      if (pendingAccept.cancelled) {
        await pendingAccept.releaseLockOnce()
        throw new RealmDomainError('CHARACTER_LOCKED', 'Join cancelled before worker attach', 409)
      }
    }

    const entry: ActiveClientEntry = {
      gameId: accepted.gameId,
      clientId: accepted.clientId,
      workerId: accepted.workerId,
      charName: accepted.ticket.charName,
      accountName: accepted.ticket.accountName,
      charClass: accepted.charClass,
      level: 1,
      areaId: 1,
      rttMs: 0,
      lockToken: accepted.lockToken,
      lockState: 'pending',
      lockTransitionPromise: null,
      lockReleasePromise: null,
      attachedToWorker: false,
      socketClosed: false,
      cancelledBeforeAttach: false,
      attachPromise: null,
      entered: false,
      connectedAt: Date.now(),
      logonTimer: null,
      sink,
    }
    this.clientsByKey.set(key, entry)
    this.clientByChar.set(charKey, entry)

    const runAttach = async (): Promise<void> => {
      try {
        // Re-check shutdown, live game, ban, and pendingAdminHold right before worker attach (C3).
        const [acctNow, lockNow] = await Promise.all([
          this.accounts.getAccount(entry.accountName),
          this.storage.locks.getCharLock(entry.charName),
        ])
        if (
          this.shuttingDown ||
          entry.socketClosed ||
          entry.cancelledBeforeAttach ||
          !this.runtimeByGameId.has(accepted.gameId) ||
          acctNow === null ||
          acctNow.banned ||
          lockNow === null ||
          lockNow.lockToken !== entry.lockToken ||
          lockNow.pendingAdminHold === true ||
          lockNow.state === 'admin_maintenance'
        ) {
          this.removeActiveClientEntry(entry)
          await this.releaseClientLockOnce(entry)
          if (acctNow?.banned) {
            throw new RealmDomainError('ACCOUNT_BANNED', 'Account is banned', 403)
          }
          if (lockNow?.pendingAdminHold === true || lockNow?.state === 'admin_maintenance' || entry.cancelledBeforeAttach) {
            throw new RealmDomainError('CHARACTER_LOCKED', 'Character join cancelled for maintenance', 409)
          }
          if (entry.socketClosed) {
            return
          }
          throw new RealmDomainError('GAME_NOT_FOUND', 'Game is no longer active', 404)
        }

        await scheduler.attachClient(accepted.gameId, {
          clientId: accepted.clientId,
          charName: accepted.ticket.charName,
          accountName: accepted.ticket.accountName,
          charClass: accepted.charClass,
          gameToken: accepted.ticket.gameToken,
          playerData: accepted.ticket.playerData,
          address: accepted.address,
        })
        entry.attachedToWorker = true

        // If socket closed or admin cancelled while attachClient was in flight, tear down now (C1).
        if (entry.socketClosed || entry.cancelledBeforeAttach || this.shuttingDown) {
          const sent = scheduler.disconnectClient(entry.gameId, entry.clientId)
          if (!sent) {
            this.removeActiveClientEntry(entry)
            this.games.removePlayer(entry.gameId, entry.charName)
            await this.releaseClientLockOnce(entry)
            entry.sink.close(1000, 'Disconnected from game', false)
          }
          return
        }
        if (this.pausedGameIds.has(entry.gameId) || this.sandboxGameIds.has(entry.gameId)) {
          entry.sink.sendControl?.({
            paused: this.pausedGameIds.has(entry.gameId),
            sandbox: this.sandboxGameIds.has(entry.gameId),
          })
        }

        // Start C2S 0x68/0x6B logon timeout strictly AFTER worker attach completes (C1).
        if (!entry.entered && this.clientsByKey.get(key) === entry) {
          entry.logonTimer = setTimeout(() => {
            entry.logonTimer = null
            if (!entry.entered && this.clientsByKey.get(key) === entry) {
              this.logger.warn('game-manager', 'Client timed out before completing C2S 0x68/0x6B logon', {
                gameId: entry.gameId,
                clientId: entry.clientId,
                charName: entry.charName,
              })
              sink.close(4001, 'D2GS logon timeout', false)
              const sent = scheduler.disconnectClient(entry.gameId, entry.clientId)
              if (!sent) {
                this.removeActiveClientEntry(entry)
                this.games.removePlayer(entry.gameId, entry.charName)
                void this.releaseClientLockOnce(entry)
              }
            }
          }, this.c2sLogonTimeoutMs)
        }
      } catch (err) {
        this.removeActiveClientEntry(entry)
        this.games.removePlayer(entry.gameId, entry.charName)
        await this.releaseClientLockOnce(entry)
        throw err
      }
    }

    const p = runAttach()
    entry.attachPromise = p
    await p
  }

  forwardClientC2s(gameId: number, clientId: number, bytes: Uint8Array): void {
    this.scheduler?.sendC2sBytes(gameId, clientId, bytes)
  }

  handleClientSocketClosed(gameId: number, clientId: number): void {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return
    entry.socketClosed = true
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    // C1: if attachClient is still in flight, post-attach branch will handle disconnect/unlock.
    if (!entry.attachedToWorker) {
      return
    }
    const sent = this.scheduler?.disconnectClient(gameId, clientId) ?? false
    if (!sent) {
      this.removeActiveClientEntry(entry)
      this.games.removePlayer(gameId, entry.charName)
      void this.releaseClientLockOnce(entry)
    }
  }

  // ─── Worker Event Callbacks ────────────────────────────────────────────────

  handleWorkerS2cBytes(gameId: number, clientId: number, bytes: Uint8Array): void {
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) return
    entry.sink.sendS2c(bytes)
  }

  handleWorkerClientRejected(
    gameId: number,
    clientId: number,
    charName: string,
    code: string,
    message: string,
  ): void {
    this.logger.warn('game-manager', 'Rejected D2GS client packet', {
      gameId,
      clientId,
      charName,
      code,
      reason: message,
    })
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) return
    entry.sink.close(4002, code, false)
  }

  handleWorkerClientDisconnected(
    gameId: number,
    clientId: number,
    charName: string,
    _accountName: string,
    _leaveGameFired: boolean,
  ): void {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    entry.entered = false
    this.clientsByKey.delete(key)
    const charKey = canonicalRealmKey(charName)
    if (this.clientByChar.get(charKey) === entry) {
      this.clientByChar.delete(charKey)
    }
    this.games.removePlayer(gameId, charName)
    void this.releaseClientLockOnce(entry)
    entry.sink.close(1000, 'Disconnected from game', true)
  }

  handleWorkerRealmCallback(workerId: number, payload: WorkerRealmCallbackPayload): void {
    switch (payload.cb) {
      case 'get_char': {
        const key = makeClientKey(payload.gameId, payload.clientId)
        const entry = this.clientsByKey.get(key)
        if (entry === undefined) return
        void this.fulfillGetDatabaseCharacter(entry, payload.playerData)
        break
      }
      case 'save_char': {
        if (this.sandboxGameIds.has(payload.gameId)) {
          this.logger.info('game-manager', 'Suppressed save_char callback for sandboxed game', {
            gameId: payload.gameId,
            charName: payload.charName,
            reason: payload.reason,
          })
          break
        }
        // Synchronously registers in-flight save before any subsequent `leave_game` runs.
        void this.saveCoordinator.enqueueSave({
          gameId: payload.gameId,
          charName: payload.charName,
          accountName: payload.accountName,
          d2sBytes: payload.d2sBytes,
          reason: payload.reason,
        })
        break
      }
      case 'save_unchanged': {
        if (this.runtimeByGameId.has(payload.gameId)) {
          this.saveCoordinator.recordSaveActivity(payload.gameId)
        }
        break
      }
      case 'unlock_char': {
        const entry = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        if (entry !== undefined && entry.gameId === payload.gameId) {
          void this.releaseClientLockOnce(entry)
        }
        break
      }
      case 'enter_game': {
        const byChar = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        const entry =
          this.clientsByKey.get(makeClientKey(payload.gameId, payload.clientId)) ??
          (byChar !== undefined && byChar.gameId === payload.gameId ? byChar : undefined)
        if (entry !== undefined) {
          if (entry.logonTimer !== null) {
            clearTimeout(entry.logonTimer)
            entry.logonTimer = null
          }
          entry.entered = true
          entry.charClass = payload.info.charClass
          entry.level = payload.info.level
          entry.areaId = payload.areaId
          const validClass = (
            payload.info.charClass >= 0 && payload.info.charClass <= 6 ? payload.info.charClass : 0
          ) as CharClassId
          try {
            this.games.addPlayer(payload.gameId, {
              name: entry.charName,
              accountName: entry.accountName,
              charClass: validClass,
              level: payload.info.level,
            })
          } catch (err) {
            this.logger.warn('game-manager', 'Failed adding entered player to directory', {
              gameId: payload.gameId,
              charName: entry.charName,
              error: err instanceof Error ? err.message : String(err),
            })
          }
          if (entry.lockState === 'pending') {
            entry.lockTransitionPromise = this.storage.locks
              .transitionCharLock(entry.charName, entry.lockToken, {
                state: 'ingame',
                owner: 'game',
                gameId: payload.gameId,
                workerId,
              })
              .then(() => {
                if (entry.lockState === 'pending') {
                  entry.lockState = 'ingame'
                }
              })
              .catch((err: unknown) => {
                this.logger.error('game-manager', 'Failed to transition character lock to ingame; kicking client', {
                  gameId: payload.gameId,
                  workerId,
                  charName: entry.charName,
                  error: err instanceof Error ? err.message : String(err),
                })
                entry.sink.close(1011, 'Character lock transition failed', false)
                void this.scheduler?.kickClient(payload.gameId, entry.clientId).catch(() => false)
              })
          }
        }
        break
      }
      case 'leave_game': {
        const byChar = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        const entry =
          this.clientsByKey.get(makeClientKey(payload.gameId, payload.info.clientId)) ??
          (byChar !== undefined && byChar.gameId === payload.gameId ? byChar : undefined)
        const removeName = entry?.charName ?? payload.info.charName
        this.games.removePlayer(payload.gameId, removeName)
        if (entry !== undefined) {
          entry.entered = false
          if (entry.logonTimer !== null) {
            clearTimeout(entry.logonTimer)
            entry.logonTimer = null
          }
          void this.releaseClientLockOnce(entry)
        }
        break
      }
      case 'update_ladder': {
        if (this.sandboxGameIds.has(payload.gameId)) {
          this.logger.info('game-manager', 'Suppressed update_ladder callback for sandboxed game', {
            gameId: payload.gameId,
            charName: payload.info.charName,
          })
          break
        }
        void this.ladder.updateFromKernel(payload.info).catch((err: unknown) => {
          this.logger.error('game-manager', 'Failed to update ladder from kernel callback', {
            gameId: payload.gameId,
            charName: payload.info.charName,
            error: err instanceof Error ? err.message : String(err),
          })
        })
        break
      }
      case 'level_up': {
        const entry = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        if (entry !== undefined && entry.gameId === payload.gameId) {
          entry.level = payload.info.level
        }
        this.games.updatePlayerLevel(payload.gameId, payload.info.charName, payload.info.level)
        break
      }
    }
  }

  private async fulfillGetDatabaseCharacter(
    entry: ActiveClientEntry,
    playerData: number,
  ): Promise<void> {
    const key = makeClientKey(entry.gameId, entry.clientId)
    try {
      await this.saveCoordinator.waitForChar(entry.charName)
      if (this.clientsByKey.get(key) !== entry) return
      const rec = await this.storage.characters.get(entry.charName)
      if (this.clientsByKey.get(key) !== entry) return
      if (rec === null) {
        this.scheduler?.deliverCharacter(entry.gameId, entry.clientId, playerData, { lo: 0, hi: 0 }, null)
        return
      }
      entry.level = rec.meta.summary.level
      entry.charClass = rec.meta.summary.charClass
      this.scheduler?.deliverCharacter(
        entry.gameId,
        entry.clientId,
        playerData,
        rec.meta.playerInfoFileTime,
        rec.d2sBytes,
      )
    } catch (err) {
      this.logger.error('game-manager', 'Failed to load character save for getDatabaseCharacter', {
        gameId: entry.gameId,
        clientId: entry.clientId,
        charName: entry.charName,
        error: err instanceof Error ? err.message : String(err),
      })
      if (this.clientsByKey.get(key) === entry) {
        this.scheduler?.deliverCharacter(entry.gameId, entry.clientId, playerData, { lo: 0, hi: 0 }, null)
      }
    }
  }

  handleWorkerGameClosed(
    workerId: number,
    gameId: number,
    info: D2gsRealmCloseGameInfo113c,
  ): void {
    const meta = this.runtimeByGameId.get(gameId)
    this.runtimeByGameId.delete(gameId)
    this.sandboxGameIds.delete(gameId)
    this.pausedGameIds.delete(gameId)
    this.saveCoordinator.removeGame(gameId)
    this.games.removeGame(gameId)

    // Cancel any in-flight, accepted-not-yet-attached, and pending joins pointing to the closed game (C3).
    for (const set of this.inFlightJoinsByChar.values()) {
      for (const inf of set) {
        if (inf.gameId === gameId) inf.cancelled = true
      }
    }
    for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
      if (acc.gameId !== gameId) continue
      acc.cancelled = true
      void this.trackLockRelease(acc.releaseLockOnce())
    }
    for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
      if (pending.gameId !== gameId) continue
      pending.consumedOrCancelled = true
      this.pendingTickets.delete(sid)
      this.sessions.revokeGameJoinToken(sid)
      void this.trackLockRelease(this.releaseLockByToken(pending.charName, pending.lockToken))
    }

    // Release any lingering attached client entries.
    for (const [ckey, entry] of Array.from(this.clientsByKey.entries())) {
      if (entry.gameId !== gameId) continue
      if (entry.logonTimer !== null) {
        clearTimeout(entry.logonTimer)
        entry.logonTimer = null
      }
      this.clientsByKey.delete(ckey)
      const charKey = canonicalRealmKey(entry.charName)
      if (this.clientByChar.get(charKey) === entry) {
        this.clientByChar.delete(charKey)
      }
      void this.releaseClientLockOnce(entry)
      entry.sink.close(1000, 'Game closed', true)
    }

    this.logger.info('game-manager', 'Closed realm game', {
      gameId,
      gameName: meta?.name,
      workerId,
      totalEnter: info.totalEnter,
      lifeSeconds: info.lifeSeconds,
    })
  }

  /**
   * Recovers cleanly from an unexpected worker shard crash (SPEC.md §6.2):
   * 1. Closes all `/ws/game` sockets for that worker's games with `1011`.
   * 2. Removes those games from `GameDirectoryService` and revokes pending tickets.
   * 3. For every affected character lock owned by `workerId`, awaits in-flight save, verifies
   *    live `.d2s` integrity (restoring latest valid backup if corrupt), and releases the lock.
   */
  async handleWorkerCrash(event: WorkerCrashEvent): Promise<void> {
    const affectedGameSet = new Set<number>(event.affectedGameIds)
    for (const [gid, meta] of this.runtimeByGameId.entries()) {
      if (meta.workerId === event.workerId) affectedGameSet.add(gid)
    }
    for (const rec of this.games.listGameRecords()) {
      if (rec.workerId === event.workerId) affectedGameSet.add(rec.gameId)
    }

    const locksToRecover = new Map<
      string,
      {
        readonly charName: string
        readonly lockToken: string
        readonly transitionPromise: Promise<void> | null
        readonly entry?: ActiveClientEntry | undefined
      }
    >()

    // I1: Create a crash-recovery barrier synchronously BEFORE any await so concurrent
    // `releaseClientLockOnce()` calls wait for `.d2s` verification/restore and never race-delete locks.
    let resolveBarrier!: () => void
    const barrierPromise = new Promise<void>((res) => {
      resolveBarrier = res
    })
    const barrierChars = new Set<string>()
    const registerBarrier = (charKey: string): void => {
      const existing = this.crashRecoveryBarrierByChar.get(charKey)
      if (existing !== undefined) {
        this.crashRecoveryBarrierByChar.set(
          charKey,
          Promise.allSettled([existing, barrierPromise]).then(() => {}),
        )
      } else {
        this.crashRecoveryBarrierByChar.set(charKey, barrierPromise)
      }
      barrierChars.add(charKey)
    }

    try {
      // 1. Close all bound /ws/game sockets with 1011, mark lockState released synchronously, and clear maps.
      for (const [ckey, entry] of Array.from(this.clientsByKey.entries())) {
        if (entry.workerId !== event.workerId && !affectedGameSet.has(entry.gameId)) continue
        if (entry.logonTimer !== null) {
          clearTimeout(entry.logonTimer)
          entry.logonTimer = null
        }
        entry.entered = false
        entry.cancelledBeforeAttach = true
        // Prevent any in-flight releaseClientLockOnce from deleting the lock before backup restore.
        entry.lockState = 'released'
        this.clientsByKey.delete(ckey)
        const charKey = canonicalRealmKey(entry.charName)
        if (this.clientByChar.get(charKey) === entry) {
          this.clientByChar.delete(charKey)
        }
        registerBarrier(charKey)
        locksToRecover.set(charKey, {
          charName: entry.charName,
          lockToken: entry.lockToken,
          transitionPromise: entry.lockTransitionPromise,
          entry,
        })
        // Close with RFC 6455 1011 Internal Error directly (no app-level CLOSE frame).
        entry.sink.close(1011, 'Game worker crashed', false)
      }

      // 2. Cancel unconsumed pending join tickets, accepted-not-yet-attached, and in-flight joins.
      for (const [charKey, acc] of Array.from(this.acceptedJoinsByChar.entries())) {
        if (acc.workerId !== event.workerId && !affectedGameSet.has(acc.gameId)) continue
        acc.cancelled = true
        this.acceptedJoinsByChar.delete(charKey)
        registerBarrier(charKey)
        if (!locksToRecover.has(charKey)) {
          locksToRecover.set(charKey, {
            charName: acc.charName,
            lockToken: acc.lockToken,
            transitionPromise: null,
          })
        }
      }
      for (const [charKey, set] of this.inFlightJoinsByChar.entries()) {
        for (const inf of set) {
          if (inf.workerId === event.workerId || affectedGameSet.has(inf.gameId)) {
            inf.cancelled = true
            registerBarrier(charKey)
          }
        }
      }
      for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
        if (pending.workerId !== event.workerId && !affectedGameSet.has(pending.gameId)) continue
        pending.consumedOrCancelled = true
        this.pendingTickets.delete(sid)
        this.sessions.revokeGameJoinToken(sid)
        const charKey = canonicalRealmKey(pending.charName)
        registerBarrier(charKey)
        if (!locksToRecover.has(charKey)) {
          locksToRecover.set(charKey, {
            charName: pending.charName,
            lockToken: pending.lockToken,
            transitionPromise: null,
          })
        }
      }

      // 3. Remove affected games from directory and runtime tracking.
      for (const gid of affectedGameSet) {
        this.runtimeByGameId.delete(gid)
        this.sandboxGameIds.delete(gid)
        this.pausedGameIds.delete(gid)
        this.saveCoordinator.removeGame(gid)
        this.games.removeGame(gid)
      }

      // 4. Also scan persistent locks for any lock owned by `event.workerId` under current `bootId`.
      try {
        const persistedLocks = await this.storage.locks.listLocks()
        for (const lock of persistedLocks) {
          if (lock.bootId !== this.bootId) continue
          if (lock.state === 'admin_maintenance') continue
          if (
            lock.workerId === event.workerId ||
            (lock.gameId !== undefined && affectedGameSet.has(lock.gameId))
          ) {
            const charKey = canonicalRealmKey(lock.charName)
            registerBarrier(charKey)
            if (!locksToRecover.has(charKey)) {
              locksToRecover.set(charKey, {
                charName: lock.charName,
                lockToken: lock.lockToken,
                transitionPromise: null,
              })
            }
          }
        }
      } catch (err) {
        this.logger.error('game-manager', 'Failed to enumerate persistent locks during crash recovery', {
          workerId: event.workerId,
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 5. Verify/restore live .d2s integrity and release every recovered character lock.
      const recoveredChars: string[] = []
      const restoredBackups: Array<{ readonly charName: string; readonly backupId: string }> = []
      const nowMs = Date.now()
      for (const item of locksToRecover.values()) {
        if (item.transitionPromise !== null) {
          await item.transitionPromise.catch(() => {})
        }
        await this.saveCoordinator.waitForChar(item.charName)
        const check = await this.verifyOrRestoreCharacterD2s(item.charName, nowMs)
        if (!check.d2sValid) {
          if (check.restoredBackupId !== undefined) {
            restoredBackups.push({ charName: item.charName, backupId: check.restoredBackupId })
            this.logger.error('game-manager', 'Restored corrupt live .d2s from backup after worker crash', {
              alert: 'CORRUPT_SAVE_RESTORED',
              workerId: event.workerId,
              charName: item.charName,
              restoredBackupId: check.restoredBackupId,
            })
          } else {
            this.logger.error('game-manager', 'Corrupt live .d2s detected after worker crash with no valid backup', {
              alert: 'CORRUPT_SAVE_NO_BACKUP',
              workerId: event.workerId,
              charName: item.charName,
            })
          }
        }
        await this.releaseLockByToken(item.charName, item.lockToken)
        recoveredChars.push(item.charName)
      }

      this.logger.error('game-manager', 'Completed worker crash recovery', {
        alert: 'WORKER_CRASH_RECOVERED',
        workerId: event.workerId,
        threadId: event.threadId,
        exitCode: event.exitCode,
        affectedGameIds: Array.from(affectedGameSet),
        recoveredChars,
        restoredBackups,
      })
    } finally {
      for (const charKey of barrierChars) {
        if (this.crashRecoveryBarrierByChar.get(charKey) === barrierPromise) {
          this.crashRecoveryBarrierByChar.delete(charKey)
        }
      }
      resolveBarrier()
    }
  }

  private async verifyOrRestoreCharacterD2s(
    charName: string,
    nowMs: number,
  ): Promise<{ readonly d2sValid: boolean; readonly restoredBackupId?: string | undefined }> {
    if (hasSafeKeyVerifier(this.storage.characters)) {
      const safeKey = encodeSafeStorageKey(canonicalRealmKey(charName))
      return await this.storage.characters.verifyOrRestoreLatestBackupBySafeKey(safeKey, charName, nowMs)
    }
    let liveMissing = false
    try {
      const rec = await this.storage.characters.get(charName)
      if (rec === null) {
        liveMissing = true
      } else {
        validateRealmD2sBytes(rec.d2sBytes)
        return { d2sValid: true }
      }
    } catch {
      // Live save read failed or bytes are corrupt; do NOT treat as missing!
      liveMissing = false
    }
    const backups = await this.storage.characters.listBackups(charName).catch(() => [])
    for (const b of backups) {
      try {
        await this.storage.characters.restoreBackup(charName, b.versionId, nowMs)
        return { d2sValid: false, restoredBackupId: b.versionId }
      } catch {
        // Try next older backup.
      }
    }
    return { d2sValid: liveMissing && backups.length === 0 }
  }

  // ─── Periodic Maintenance & Shutdown ───────────────────────────────────────

  /** Sweeps expired pending join tickets/locks, prunes expired sessions, and triggers due periodic saves. */
  async runMaintenanceSweep(nowMs = Date.now()): Promise<{
    readonly expiredPendingTickets: number
    readonly prunedSessions: number
    readonly periodicSaveGames: number
  }> {
    let expiredPendingTickets = 0
    for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
      if (nowMs >= pending.expiresAt) {
        pending.consumedOrCancelled = true
        this.pendingTickets.delete(sid)
        this.sessions.revokeGameJoinToken(sid)
        await this.releaseLockByToken(pending.charName, pending.lockToken)
        expiredPendingTickets++
      }
    }

    const pruned = await this.sessions.pruneExpired()

    let periodicSaveGames = 0
    if (!this.shuttingDown && this.scheduler !== null) {
      const due = this.saveCoordinator.getGamesDueForPeriodicSave(nowMs, (gid) => {
        if (this.sandboxGameIds.has(gid)) return false
        const g = this.games.getGameById(gid)
        return g !== null && g.players.length > 0
      })
      for (const gid of due) {
        this.saveCoordinator.recordSaveActivity(gid, nowMs)
        periodicSaveGames++
        void this.scheduler.saveAllPlayers(gid).catch((err: unknown) => {
          this.logger.warn('game-manager', 'Periodic saveAllPlayers failed', {
            gameId: gid,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
    }

    return {
      expiredPendingTickets,
      prunedSessions: pruned.sessions,
      periodicSaveGames,
    }
  }

  /** Ends every active game across all shards (triggering final saves + S2C B0/06 + LeaveGame/CloseGame). */
  async shutdownAllGames(): Promise<void> {
    this.shuttingDown = true
    // Cancel all in-flight, accepted-not-yet-attached, and pending join tickets first (C3).
    for (const set of this.inFlightJoinsByChar.values()) {
      for (const inf of set) {
        inf.cancelled = true
      }
    }
    for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
      acc.cancelled = true
      void acc.releaseLockOnce()
    }
    for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
      pending.consumedOrCancelled = true
      this.pendingTickets.delete(sid)
      this.sessions.revokeGameJoinToken(sid)
      void this.trackLockRelease(this.releaseLockByToken(pending.charName, pending.lockToken))
    }
    for (const entry of this.clientsByKey.values()) {
      if (!entry.attachedToWorker) {
        entry.cancelledBeforeAttach = true
      }
    }
    if (this.scheduler !== null) {
      await this.scheduler.endAllGames()
    }
  }

  private async awaitBounded(promise: Promise<unknown>, deadlineMs: number): Promise<boolean> {
    const remainingMs = Math.max(0, deadlineMs - Date.now())
    if (remainingMs === 0) return false
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      return await Promise.race<boolean>([
        promise.then(() => true, () => true),
        new Promise<boolean>((resolvePromise) => {
          timer = setTimeout(() => resolvePromise(false), remainingMs)
        }),
      ])
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  /**
   * Boundedly awaits completed lock releases and cleans up remaining game locks for this bootId.
   * CRITICAL (C6): NEVER blocks past `timeoutMs` and NEVER releases a character lock whose save
   * is still in flight (leaving it on disk so next-boot `recoverStaleLocks` verifies/restores `.d2s`).
   */
  async releaseAllOwnedLocks(timeoutMs = 5_000): Promise<void> {
    const deadlineMs = Date.now() + Math.max(0, timeoutMs)

    // Reject any pending admin hold waiters on shutdown.
    for (const waiters of this.adminHoldWaiters.values()) {
      for (const w of waiters) {
        w.reject(new Error('Realm server is shutting down'))
      }
    }
    this.adminHoldWaiters.clear()

    // Wait boundedly for any in-flight join / lock-release tasks.
    const inFlightJoinPromises: Promise<void>[] = []
    for (const set of this.inFlightJoinsByChar.values()) {
      for (const inf of set) {
        inf.cancelled = true
        inFlightJoinPromises.push(inf.done)
      }
    }
    if (inFlightJoinPromises.length > 0) {
      await this.awaitBounded(Promise.allSettled(inFlightJoinPromises), deadlineMs)
    }
    for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
      acc.cancelled = true
      await this.awaitBounded(acc.releaseLockOnce(), deadlineMs)
    }

    while (this.inFlightLockReleases.size > 0) {
      const done = await this.awaitBounded(
        Promise.allSettled(Array.from(this.inFlightLockReleases)),
        deadlineMs,
      )
      if (!done) break
    }

    // Close lingering active client sockets; release locks ONLY for chars with no in-flight save!
    for (const entry of Array.from(this.clientsByKey.values())) {
      if (entry.logonTimer !== null) {
        clearTimeout(entry.logonTimer)
        entry.logonTimer = null
      }
      entry.sink.close(1001, 'Server shutting down', false)
      if (this.saveCoordinator.hasInFlightForChar(entry.charName)) {
        this.logger.warn(
          'game-manager',
          'Preserving character lock on shutdown due to un-drained save (next boot will recover)',
          { charName: entry.charName, gameId: entry.gameId },
        )
        continue
      }
      await this.awaitBounded(this.releaseClientLockOnce(entry), deadlineMs)
    }
    this.clientsByKey.clear()
    this.clientByChar.clear()

    // Safety sweep: release remaining pending/ingame locks owned by this bootId ONLY when drained.
    try {
      const remaining = await this.storage.locks.listLocks()
      for (const lock of remaining) {
        if (lock.bootId !== this.bootId || lock.state === 'admin_maintenance') continue
        if (this.saveCoordinator.hasInFlightForChar(lock.charName)) {
          this.logger.warn(
            'game-manager',
            'Preserving persisted lock on shutdown because save is still in flight',
            { charName: lock.charName, gameId: lock.gameId },
          )
          continue
        }
        await this.awaitBounded(this.releaseLockByToken(lock.charName, lock.lockToken), deadlineMs)
      }
    } catch (err) {
      this.logger.warn('game-manager', 'Failed final lock cleanup sweep during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ─── Phase 6 Admin API Hooks ───────────────────────────────────────────────

  listRooms(nowMs = Date.now()): readonly AdminRoomSummary[] {
    const statsByWorker = new Map<number, WorkerStatsSnapshot>()
    if (this.scheduler !== null) {
      for (const s of this.scheduler.getWorkerStats()) {
        statsByWorker.set(s.workerId, s)
      }
    }
    const records = this.games.listGameRecords()
    return records.map((rec) => {
      const meta = this.runtimeByGameId.get(rec.gameId)
      const workerId = meta?.workerId ?? rec.workerId ?? 0
      const wStats = statsByWorker.get(workerId)
      const gStats = wStats?.games.find((g) => g.gameId === rec.gameId)
      let pendingCount = 0
      for (const p of this.pendingTickets.values()) {
        if (p.gameId === rec.gameId && !p.consumedOrCancelled) pendingCount++
      }
      return {
        gameId: rec.gameId,
        name: rec.name,
        description: rec.description,
        hasPassword: rec.hasPassword,
        difficulty: rec.difficulty,
        expansion: rec.expansion,
        hardcore: rec.hardcore,
        ladder: rec.ladder,
        maxPlayers: rec.maxPlayers,
        playerCount: rec.players.length,
        pendingCount,
        uptimeSec: Math.max(0, Math.floor((nowMs - rec.createdAt) / 1000)),
        workerId,
        threadId: meta?.threadId ?? wStats?.threadId ?? 0,
        hasFullDrlg: meta?.hasFullDrlg ?? false,
        tickAvgMs: wStats?.histogram.avgMs ?? 0,
        tickP99Ms: wStats?.histogram.p99Ms ?? 0,
        sandbox: this.sandboxGameIds.has(rec.gameId) || gStats?.sandbox === true,
        paused: this.pausedGameIds.has(rec.gameId) || gStats?.paused === true,
        activeModifierCount: gStats?.activeModifierCount ?? 0,
        createdAt: rec.createdAt,
      }
    })
  }

  async getRoomDetail(gameId: number): Promise<AdminRoomDetail | null> {
    const rec = this.games.getGameById(gameId)
    if (rec === null) return null
    const meta = this.runtimeByGameId.get(gameId)
    const workerId = meta?.workerId ?? rec.workerId ?? 0
    const allStats =
      this.scheduler !== null ? await this.scheduler.refreshWorkerStats(1_500, workerId) : []
    const wStats = allStats.find((s) => s.workerId === workerId)
    const gStats = wStats?.games.find((g) => g.gameId === gameId)

    const liveByClient = new Map<number, { readonly areaId: number; readonly rttMs: number; readonly level: number }>()
    if (gStats !== undefined) {
      for (const p of gStats.players) {
        liveByClient.set(p.clientId, { areaId: p.areaId, rttMs: p.rttMs, level: p.level })
      }
    }

    const players: AdminRoomPlayerView[] = []
    for (const c of this.clientsByKey.values()) {
      if (c.gameId !== gameId) continue
      const live = liveByClient.get(c.clientId)
      players.push({
        clientId: c.clientId,
        charName: c.charName,
        accountName: c.accountName,
        charClass: c.charClass,
        level: live?.level ?? c.level,
        areaId: live?.areaId ?? c.areaId,
        rttMs: live?.rttMs ?? c.rttMs,
        entered: c.entered,
        connectedAt: c.connectedAt,
      })
    }

    let pendingCount = 0
    for (const p of this.pendingTickets.values()) {
      if (p.gameId === gameId && !p.consumedOrCancelled) pendingCount++
    }

    const fallbackControls: RoomControlSnapshot = {
      sandbox: this.sandboxGameIds.has(gameId) || gStats?.sandbox === true,
      sandboxEnabledAtMs: null,
      paused: gStats?.paused === true,
      active: {},
      supportedControlIds: [],
    }
    const controls =
      this.scheduler !== null
        ? await this.scheduler.getRoomControls(gameId).catch(() => fallbackControls)
        : fallbackControls
    if (controls.sandbox) {
      this.sandboxGameIds.add(gameId)
    }

    return {
      gameId: rec.gameId,
      name: rec.name,
      description: rec.description,
      hasPassword: rec.hasPassword,
      difficulty: rec.difficulty,
      expansion: rec.expansion,
      hardcore: rec.hardcore,
      ladder: rec.ladder,
      maxPlayers: rec.maxPlayers,
      playerCount: rec.players.length,
      pendingCount,
      uptimeSec: Math.max(0, Math.floor((Date.now() - rec.createdAt) / 1000)),
      workerId,
      threadId: meta?.threadId ?? wStats?.threadId ?? 0,
      hasFullDrlg: meta?.hasFullDrlg ?? gStats?.hasFullDrlg ?? false,
      tickAvgMs: wStats?.histogram.avgMs ?? 0,
      tickP99Ms: wStats?.histogram.p99Ms ?? 0,
      sandbox: controls.sandbox,
      paused: controls.paused,
      activeModifierCount: Object.keys(controls.active).length,
      createdAt: rec.createdAt,
      frame: gStats?.frame ?? 0,
      controls,
      players,
    }
  }

  listOnlinePlayers(): readonly AdminOnlinePlayerView[] {
    const out: AdminOnlinePlayerView[] = []
    for (const c of this.clientsByKey.values()) {
      const meta = this.runtimeByGameId.get(c.gameId)
      out.push({
        gameId: c.gameId,
        gameName: meta?.name ?? '',
        workerId: c.workerId,
        clientId: c.clientId,
        charName: c.charName,
        accountName: c.accountName,
        charClass: c.charClass,
        level: c.level,
        areaId: c.areaId,
        rttMs: c.rttMs,
        entered: c.entered,
        connectedAt: c.connectedAt,
      })
    }
    return out
  }

  /**
   * Kicks an active character (saving BEFORE removing via kernel `kickClient`) and awaits save +
   * lock release. Also cancels any accepted-not-yet-attached, pending, or in-flight join.
   * CRITICAL (C2): NEVER swallows `kickClient` RPC failures/timeouts on a live worker to release
   * the lock — propagates the error to prevent split-brain lock handoff!
   */
  async kickPlayer(charName: string, reason = 'Kicked by administrator'): Promise<boolean> {
    const charKey = canonicalRealmKey(charName)
    let kickedAny = false

    // 1. Cancel any in-flight issueJoinTicket() for this character and wait for it to finish/release.
    const inflightSet = this.inFlightJoinsByChar.get(charKey)
    if (inflightSet !== undefined && inflightSet.size > 0) {
      const snapshot = Array.from(inflightSet)
      for (const inf of snapshot) {
        inf.cancelled = true
      }
      await Promise.allSettled(snapshot.map((inf) => inf.done))
      kickedAny = true
    }

    // 2. Cancel any accepted-not-yet-attached HELLO handshake for this character.
    const accepted = this.acceptedJoinsByChar.get(charKey)
    if (accepted !== undefined) {
      accepted.cancelled = true
      await accepted.releaseLockOnce()
      kickedAny = true
    }

    // 3. Cancel any unconsumed pending join ticket for this character.
    for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
      if (canonicalRealmKey(pending.charName) !== charKey) continue
      pending.consumedOrCancelled = true
      this.pendingTickets.delete(sid)
      this.sessions.revokeGameJoinToken(sid)
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      kickedAny = true
    }

    // 4. Kick active client entry (if still attaching, mark cancelled and wait for attach to settle).
    const entry = this.clientByChar.get(charKey)
    if (entry !== undefined) {
      if (!entry.attachedToWorker) {
        entry.cancelledBeforeAttach = true
        if (entry.attachPromise !== null) {
          await entry.attachPromise.catch(() => {})
        }
        if (entry.lockReleasePromise !== null) {
          await entry.lockReleasePromise
          return true
        }
        if (this.clientByChar.get(charKey) !== entry) {
          return true
        }
      }

      this.logger.info('game-manager', 'Kicking player character', {
        gameId: entry.gameId,
        clientId: entry.clientId,
        charName: entry.charName,
        reason,
      })

      if (this.scheduler !== null) {
        try {
          await this.scheduler.kickClient(entry.gameId, entry.clientId)
        } catch (err) {
          const gameGone =
            !this.runtimeByGameId.has(entry.gameId) ||
            this.scheduler.getWorkerIdForGame(entry.gameId) === undefined
          if (!gameGone && entry.lockReleasePromise === null) {
            this.logger.error('game-manager', 'kickClient RPC failed on live worker; keeping lock intact', {
              gameId: entry.gameId,
              clientId: entry.clientId,
              charName: entry.charName,
              error: err instanceof Error ? err.message : String(err),
            })
            throw err
          }
          // Worker/game is confirmed gone: wait for crash recovery (if any) or existing release.
          await this.scheduler.waitForCrashRecoveries()
          if (entry.lockReleasePromise !== null) {
            await entry.lockReleasePromise
          } else {
            await this.releaseClientLockOnce(entry)
          }
          return true
        }
      }

      await this.saveCoordinator.waitForChar(entry.charName)
      if (entry.lockReleasePromise !== null) {
        await entry.lockReleasePromise
      } else {
        await this.releaseClientLockOnce(entry)
      }
      return true
    }

    return kickedAny
  }

  /** Cancels in-flight/accepted/pending unconsumed join tickets for `accountName` and releases their pending locks without kicking already-attached characters. */
  async cancelPendingTicketsForAccount(accountName: string): Promise<number> {
    const acctKey = canonicalRealmKey(accountName)
    let cancelled = 0
    for (const set of Array.from(this.inFlightJoinsByChar.values())) {
      const matching = Array.from(set).filter((inf) => canonicalRealmKey(inf.accountName) === acctKey)
      if (matching.length === 0) continue
      for (const inf of matching) {
        inf.cancelled = true
      }
      await Promise.allSettled(matching.map((inf) => inf.done))
      cancelled += matching.length
    }
    for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
      if (canonicalRealmKey(acc.accountName) !== acctKey) continue
      acc.cancelled = true
      await acc.releaseLockOnce()
      cancelled++
    }
    for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
      if (canonicalRealmKey(pending.accountName) !== acctKey) continue
      pending.consumedOrCancelled = true
      this.pendingTickets.delete(sid)
      this.sessions.revokeGameJoinToken(sid)
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      cancelled++
    }
    return cancelled
  }

  /** Kicks every active in-game character and cancels every pending/in-flight join for `accountName`. */
  async kickAllForAccount(accountName: string, reason = 'Account disconnected'): Promise<number> {
    const acctKey = canonicalRealmKey(accountName)
    const charNames = new Set<string>()
    for (const set of this.inFlightJoinsByChar.values()) {
      for (const inf of set) {
        if (canonicalRealmKey(inf.accountName) === acctKey) {
          inf.cancelled = true
          charNames.add(inf.charName)
        }
      }
    }
    for (const acc of this.acceptedJoinsByChar.values()) {
      if (canonicalRealmKey(acc.accountName) === acctKey) {
        acc.cancelled = true
        charNames.add(acc.charName)
      }
    }
    for (const pending of this.pendingTickets.values()) {
      if (canonicalRealmKey(pending.accountName) === acctKey) {
        charNames.add(pending.charName)
      }
    }
    for (const entry of this.clientsByKey.values()) {
      if (canonicalRealmKey(entry.accountName) === acctKey) {
        charNames.add(entry.charName)
      }
    }
    let kicked = 0
    for (const name of charNames) {
      const ok = await this.kickPlayer(name, reason).catch((err: unknown) => {
        this.logger.error('game-manager', 'Failed to kick character during account disconnect', {
          accountName,
          charName: name,
          error: err instanceof Error ? err.message : String(err),
        })
        return false
      })
      if (ok) kicked++
    }
    return kicked
  }

  /**
   * TOCTOU-free atomic maintenance hold (SPEC.md §7.3):
   * - If unlocked: directly acquires `admin_maintenance` with `adminHoldToken` (`O_CREAT|O_EXCL`).
   * - If locked (`pending`/`ingame`): arms `setPendingAdminHold(charName, true, adminHoldToken)`,
   *   kicks the player (saving first!) bounded by the shared `timeoutMs` deadline, and waits until
   *   the lock transitions in-place to `admin_maintenance` with ZERO unlock gap!
   * - Cancels the pending hold cleanly on timeout/error with ZERO unhandled rejections (C2/C3).
   */
  async kickAndAcquireAdminHold(
    charName: string,
    adminHoldToken: string,
    reason = 'Admin maintenance',
    timeoutMs = 10_000,
  ): Promise<AdminHoldAcquireResult> {
    if (typeof adminHoldToken !== 'string' || adminHoldToken.trim().length === 0) {
      throw new RealmDomainError('BAD_REQUEST', 'adminHoldToken must be a non-empty string', 400)
    }
    const meta = await this.storage.characters.getMeta(charName)
    if (meta === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    const canonicalName = meta.charName
    const charKey = canonicalRealmKey(canonicalName)
    const deadlineMs = Date.now() + Math.max(1, timeoutMs)

    const makeTimeoutError = (): RealmDomainError =>
      new RealmDomainError(
        'CHARACTER_LOCKED',
        `Timed out waiting for admin maintenance hold on "${canonicalName}"`,
        409,
      )

    const raceDeadline = async <T>(promise: Promise<T>): Promise<T> => {
      const remaining = Math.max(0, deadlineMs - Date.now())
      if (remaining === 0) {
        promise.catch(() => {})
        throw makeTimeoutError()
      }
      let t: ReturnType<typeof setTimeout> | null = null
      try {
        return await Promise.race<T>([
          promise,
          new Promise<T>((_res, rej) => {
            t = setTimeout(() => rej(makeTimeoutError()), remaining)
          }),
        ])
      } catch (err) {
        promise.catch(() => {})
        throw err
      } finally {
        if (t !== null) clearTimeout(t)
      }
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const existing = await this.storage.locks.getCharLock(canonicalName)
      if (existing === null) {
        try {
          const lock = await this.storage.locks.acquireCharLock(canonicalName, {
            accountName: meta.accountName,
            state: 'admin_maintenance',
            owner: 'admin_maintenance',
            bootId: this.bootId,
            lockToken: adminHoldToken,
            acquiredAt: Date.now(),
          })
          return { acquired: true, kicked: false, lock }
        } catch (err) {
          if (err instanceof RealmDomainError && err.code === 'CHARACTER_LOCKED' && attempt === 0) {
            continue // Raced with a join — retry into arm-and-kick path.
          }
          throw err
        }
      }

      if (existing.state === 'admin_maintenance') {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${canonicalName}" is already in admin_maintenance`,
          409,
        )
      }

      // Arm pendingAdminHold atomically BEFORE kicking!
      try {
        await this.storage.locks.setPendingAdminHold(canonicalName, true, adminHoldToken)
      } catch (err) {
        if (err instanceof RealmDomainError && err.code === 'LOCK_TOKEN_MISMATCH' && attempt === 0) {
          continue // Lock was just released — loop to acquire directly.
        }
        throw err
      }

      let waiterRef: AdminHoldWaiter | null = null
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const remainingForHold = Math.max(1, deadlineMs - Date.now())
        const holdPromise = new Promise<CharacterLockInfo>((resolveHold, rejectHold) => {
          waiterRef = { adminHoldToken, resolve: resolveHold, reject: rejectHold }
          const list = this.adminHoldWaiters.get(charKey)
          if (list !== undefined) {
            list.push(waiterRef)
          } else {
            this.adminHoldWaiters.set(charKey, [waiterRef])
          }
          timer = setTimeout(() => {
            rejectHold(makeTimeoutError())
          }, remainingForHold)
        })
        // Attach noop rejection handler immediately so timeout during kickPlayer NEVER emits unhandledRejection (C3).
        holdPromise.catch(() => {})

        const kicked = await raceDeadline(this.kickPlayer(canonicalName, reason))
        // Check if handoff already completed during kickPlayer.
        const afterKick = await raceDeadline(this.storage.locks.getCharLock(canonicalName))
        if (
          afterKick !== null &&
          afterKick.state === 'admin_maintenance' &&
          afterKick.lockToken === adminHoldToken
        ) {
          return { acquired: true, kicked, lock: afterKick }
        }
        if (afterKick === null) {
          throw new RealmDomainError(
            'CHARACTER_LOCKED',
            `Character lock for "${canonicalName}" disappeared before admin hold handoff`,
            409,
          )
        }
        const lock = await holdPromise
        return { acquired: true, kicked, lock }
      } catch (err) {
        // Cancel armed pending hold (or release if it handed off just as we timed out).
        const cur = await this.storage.locks.getCharLock(canonicalName).catch(() => null)
        if (cur !== null) {
          if (cur.state === 'admin_maintenance' && cur.lockToken === adminHoldToken) {
            await this.storage.locks.releaseCharLock(canonicalName, adminHoldToken).catch(() => {})
          } else if (cur.pendingAdminHold === true && cur.adminHoldToken === adminHoldToken) {
            await this.storage.locks
              .setPendingAdminHold(canonicalName, false, adminHoldToken)
              .catch(() => {})
          }
        }
        throw err
      } finally {
        if (timer !== null) clearTimeout(timer)
        if (waiterRef !== null) {
          const list = this.adminHoldWaiters.get(charKey)
          if (list !== undefined) {
            const next = list.filter((w) => w !== waiterRef)
            if (next.length === 0) {
              this.adminHoldWaiters.delete(charKey)
            } else {
              this.adminHoldWaiters.set(charKey, next)
            }
          }
        }
      }
    }

    throw new RealmDomainError(
      'CHARACTER_LOCKED',
      `Failed to acquire admin maintenance hold for "${canonicalName}"`,
      409,
    )
  }

  /** Returns the authoritative room-control snapshot from the hosting worker shard. */
  async getRoomControls(gameId: number): Promise<RoomControlSnapshot> {
    if (!this.runtimeByGameId.has(gameId) || this.scheduler === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Room ${gameId} not found`, 404)
    }
    const snap = await this.scheduler.getRoomControls(gameId)
    if (snap.sandbox) {
      this.sandboxGameIds.add(gameId)
    }
    return snap
  }

  /**
   * Executes a modular room-control command (`set_sandbox` | `execute` | `cancel` | `reset_all`).
   * Pre-latches `sandboxGameIds` BEFORE dispatching any sandbox-enabling RPC to eliminate any
   * race window where an in-flight `save_char` or `update_ladder` could slip through to disk.
   */
  async executeRoomControl(
    gameId: number,
    command: RoomControlCommand,
  ): Promise<RoomControlExecuteResult> {
    if (!this.runtimeByGameId.has(gameId) || this.scheduler === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Room ${gameId} not found`, 404)
    }
    const wasAlreadySandbox = this.sandboxGameIds.has(gameId)
    const mayEnableSandbox =
      (command.action === 'set_sandbox' && command.enabled) ||
      (command.action === 'execute' && command.enableSandbox === true)
    if (mayEnableSandbox) {
      this.sandboxGameIds.add(gameId)
    }
    try {
      const res = await this.scheduler.executeRoomControl(gameId, command)
      if (res.snapshot.sandbox) {
        this.sandboxGameIds.add(gameId)
      }
      this.handleWorkerRoomControlState(gameId, res.snapshot.paused, res.snapshot.sandbox)
      return res
    } catch (err) {
      if (!wasAlreadySandbox && mayEnableSandbox && err instanceof RoomControlError) {
        this.sandboxGameIds.delete(gameId)
      }
      throw err
    }
  }

  /**
   * Synchronizes authoritative room-control pause/sandbox state from the worker and pushes
   * an out-of-band `/ws/game` `CONTROL (0x05)` frame to every connected client in `gameId`
   * so clients freeze/resume world animations instantaneously on pause/resume.
   */
  handleWorkerRoomControlState(gameId: number, paused: boolean, sandbox: boolean): void {
    const prevPaused = this.pausedGameIds.has(gameId)
    const prevSandbox = this.sandboxGameIds.has(gameId)
    if (paused) {
      this.pausedGameIds.add(gameId)
    } else {
      this.pausedGameIds.delete(gameId)
    }
    if (sandbox) {
      this.sandboxGameIds.add(gameId)
    }
    if (prevPaused === paused && prevSandbox === sandbox) return
    const payload: RealmGameControlPayload = { paused, sandbox }
    for (const client of this.clientsByKey.values()) {
      if (client.gameId !== gameId || client.socketClosed) continue
      client.sink.sendControl?.(payload)
    }
  }

  /** Broadcasts an in-game `S2C 0x26` system chat message to one room or all rooms. */
  async broadcastToRooms(
    gameId: number | 'all',
    message: string,
    opts?: {
      readonly senderName?: string | undefined
      readonly chatType?: number | undefined
      readonly color?: number | undefined
    },
  ): Promise<number> {
    if (this.scheduler === null) return 0
    if (gameId !== 'all') {
      return await this.scheduler.broadcastChat(gameId, 'all', message, opts)
    }
    const gids = Array.from(this.runtimeByGameId.keys())
    const counts = await Promise.all(
      gids.map((gid) => this.scheduler!.broadcastChat(gid, 'all', message, opts).catch(() => 0)),
    )
    let total = 0
    for (const c of counts) total += c
    return total
  }

  get activeGameCount(): number {
    return this.runtimeByGameId.size
  }

  get onlinePlayerCount(): number {
    let count = 0
    for (const c of this.clientsByKey.values()) {
      if (c.entered) count++
    }
    return count
  }

  get attachedClientCount(): number {
    return this.clientsByKey.size
  }

  get pendingTicketCount(): number {
    return this.pendingTickets.size
  }
}
