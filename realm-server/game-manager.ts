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
  decodeBytesBase64,
  encodeBytesBase64Url,
  encodeSafeStorageKey,
  getRoomControlSpec,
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
  type RealmSaveReason,
  type RealmStorage,
  type ReclaimedLockEntry,
  type RenewCharLockBatchItem,
  type RenewCharLockBatchResult,
  type RoomControlCommand,
  type RoomControlExecuteResult,
  type RoomControlSnapshot,
  type SessionService,
} from '../src/server-host/index.ts'
import {
  DEFAULT_CLUSTER_LEASE_TTL_MS,
  DEFAULT_SESSION_RESUME_GRACE_MS,
  type RealmWorldEventScope,
} from './config.ts'
import type { ControlHub } from './control-hub.ts'
import type { RealmLogger } from './logger.ts'
import type {
  NodeToControlEventPayload,
  NodeToControlRpcMap,
  RemoteJoinAcceptPayload,
  RemoteRenewLeaseItemResult,
  RemoteRenewLeasesRequest,
  RemoteRenewLeasesResponse,
  RemoteSaveCharRequest,
  RemoteSaveCharResponse,
} from './node-protocol.ts'
import type { SaveCoordinator, SaveExecutionResult } from './save-coordinator.ts'
import type {
  WorkerCrashEvent,
  WorkerInGameWhisperEvent,
  WorkerScheduler,
  WorkerSojSoldEvent,
} from './scheduler.ts'
import type { WorkerRealmCallbackPayload, WorkerStatsSnapshot } from './worker-protocol.ts'
import {
  resolveWorldEventBucket,
  type WorldEventActiveRoom,
  type WorldEventManager,
  type WorldEventNotifyBatchResult,
  type WorldEventRoomInfo,
  type WorldEventSingleRoomTriggerResult,
  type WorldEventTriggerBatchResult,
  type WorldEventTriggerRoomOptions,
} from './world-events.ts'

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
  readonly inGrace?: boolean | undefined
  readonly disconnectedAt?: number | null | undefined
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
  readonly nodeId?: string | undefined
  readonly region?: string | undefined
  readonly hasFullDrlg: boolean
  readonly tickAvgMs: number
  readonly tickP99Ms: number
  readonly sandbox: boolean
  readonly paused: boolean
  readonly locked: boolean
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
  readonly nodeId?: string | undefined
  readonly region?: string | undefined
}

export interface AdminHoldAcquireResult {
  readonly acquired: true
  readonly kicked: boolean
  readonly lock: CharacterLockInfo
}

export interface AdminForceCloseRoomOptions {
  readonly reason?: string | undefined
  readonly broadcastMessage?: string | undefined
  readonly saveReason?: RealmSaveReason | undefined
}

export interface AdminForceCloseRoomResult {
  readonly gameId: number
  readonly roomName: string
  readonly closed: true
  readonly sandbox: boolean
  readonly reason: string
  readonly kickedPlayers: number
  readonly savedPlayers: number
  readonly saveFailures: number
  readonly cancelledPendingJoins: number
  readonly broadcastSent: boolean
  readonly broadcastRecipients: number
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
  readonly preferredRegion?: string | undefined
}

export interface GameJoinRequestInput {
  readonly accountName: string
  readonly charName: string
  readonly gameName: string
  readonly password?: string | undefined
}

interface InFlightCreateEntry {
  readonly gameId: number
  cancelled: boolean
  readonly done: Promise<void>
}

interface PendingJoinEntry {
  readonly gameSessionId: string
  readonly gameId: number
  readonly workerId: number
  readonly nodeId?: string | undefined
  readonly fencingEpoch?: number | undefined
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
  readonly nodeId?: string | undefined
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
  readonly nodeId?: string | undefined
  readonly fencingEpoch?: number | undefined
  leaseExpiresAt?: number | undefined
  readonly charName: string
  readonly accountName: string
  address: string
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
  inGrace: boolean
  disconnectedAt: number | null
  graceTimer: ReturnType<typeof setTimeout> | null
  disconnecting: boolean
  kickInProgressCount: number
  remoteUnlockDone?: Promise<void> | undefined
  resolveRemoteUnlock?: (() => void) | undefined
  readonly sink: GameClientWsSink
}

interface GameRuntimeMeta {
  readonly gameId: number
  readonly name: string
  readonly workerId: number
  readonly threadId: number
  readonly nodeId?: string | undefined
  readonly region?: string | undefined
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

function makeCharEpochKey(charKey: string, fencingEpoch: number): string {
  return `${charKey}:${fencingEpoch}`
}

/** Bookkeeping for remote `save_char` handlers suspended on persistence for one `(charKey, fencingEpoch)`. */
interface InFlightRemoteSaveTracker {
  count: number
  lockReleased: boolean
}

/** Waiter awaiting release of a specific remote character lock token. */
interface RemoteUnlockWaiter {
  readonly lockToken: string
  readonly wake: () => void
}

/**
 * Reads the current `lockState`. Callers that already compared `entry.lockState` before an
 * `await` use this to observe a concurrent transition instead of the stale narrowed type.
 */
function isClientLockReleased(entry: ActiveClientEntry): boolean {
  return entry.lockState === 'released'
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

export const MAX_PENDING_INGAME_WHISPERS = 16

export interface InGameWhisperEvent extends WorkerInGameWhisperEvent {
  readonly ip: string
}

export interface GamePresenceChangeEvent {
  readonly accountName: string
  readonly charName: string
  readonly gameId: number
  readonly gameName: string
  readonly hasPassword: boolean
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly difficulty: 0 | 1 | 2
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
  readonly sessionResumeGraceMs?: number | undefined
  readonly leaseTtlMs?: number | undefined
  readonly onPlayerEnteredGame?: ((ev: GamePresenceChangeEvent) => void) | undefined
  readonly onPlayerLeftGame?: ((ev: GamePresenceChangeEvent) => void) | undefined
  readonly onInGameWhisper?: ((ev: InGameWhisperEvent) => Promise<void> | void) | undefined
  readonly consumeInGameWhisperRateLimit?: ((accountName: string, ip: string) => boolean) | undefined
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
  private readonly sessionResumeGraceMs: number
  private readonly leaseTtlMs: number
  private readonly onPlayerEnteredGame?: ((ev: GamePresenceChangeEvent) => void) | undefined
  private readonly onPlayerLeftGame?: ((ev: GamePresenceChangeEvent) => void) | undefined
  private readonly onInGameWhisper?: ((ev: InGameWhisperEvent) => Promise<void> | void) | undefined
  private readonly consumeInGameWhisperRateLimit?: ((accountName: string, ip: string) => boolean) | undefined

  private scheduler: WorkerScheduler | null = null
  private controlHub: ControlHub | null = null
  private worldEvents: WorldEventManager | null = null
  private readonly runtimeByGameId = new Map<number, GameRuntimeMeta>()
  /** Monotonic accepted remote `saveSeq` per `(charKey, fencingEpoch)` to reject out-of-order replays (Audit I7). */
  private readonly lastAcceptedSaveSeqByCharEpoch = new Map<string, number>()
  /**
   * Remote `save_char` handlers currently awaiting persistence, per `(charKey, fencingEpoch)`.
   * `lockReleased` is latched by `clearSaveSeqForCharEpoch` so a handler that resumes after the
   * lock was released cannot re-insert a dead `lastAcceptedSaveSeqByCharEpoch` key. Entries live
   * only while at least one handler is in flight.
   */
  private readonly inFlightRemoteSavesByCharEpoch = new Map<string, InFlightRemoteSaveTracker>()
  /** Latched `(charKey, fencingEpoch)` entries copied from `sandboxGameIds` on remote room close/offline/crash (Rev-B M4). */
  private readonly sandboxedCharEpochs = new Set<string>()
  /** Remote games whose `endGameOnNode` did not complete cleanly during shutdown; skip unlocking so next boot recovers (Rev-B M6). */
  private readonly unendedRemoteGameIds = new Set<number>()
  private readonly remoteUnlockWaitersByChar = new Map<string, Set<RemoteUnlockWaiter>>()
  /** Authoritative main-thread defense-in-depth latch for sandboxed rooms (blocks saves & ladder). */
  private readonly sandboxGameIds = new Set<number>()
  /** Monotonic confirmed sandbox set: once latched ON by the worker, error rollback never clears `sandboxGameIds`. */
  private readonly confirmedSandboxGameIds = new Set<number>()
  /** Per-room serialized FIFO promise chain for `executeRoomControl` to eliminate concurrent sandbox/reset TOCTOU races. */
  private readonly roomControlQueueByGameId = new Map<number, Promise<void>>()
  /** Original `maxPlayers` captured at room creation for fallback snapshots. */
  private readonly initialMaxPlayersByGameId = new Map<number, number>()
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
  private readonly closingGameIds = new Set<number>()
  private readonly closingReasonByGameId = new Map<number, string>()
  private readonly closingSavePromisesByGameId = new Map<number, Promise<SaveExecutionResult>[]>()
  private readonly inFlightCloseByGameId = new Map<number, Promise<AdminForceCloseRoomResult>>()
  private readonly inFlightCreateByGameId = new Map<number, InFlightCreateEntry>()
  private readonly inGameWhisperTailByAccount = new Map<string, Promise<void>>()
  private readonly inGameWhisperPendingCountByAccount = new Map<string, number>()
  private readonly backpressureNotifiedByAccount = new Set<string>()
  private readonly throttleNoticeInFlightByAccount = new Set<string>()
  private nextClientId = 1
  private nextGameData = 1
  private shuttingDown = false
  private draining = false
  private drainReason: string | null = null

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
    this.sessionResumeGraceMs = options.sessionResumeGraceMs ?? DEFAULT_SESSION_RESUME_GRACE_MS
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_CLUSTER_LEASE_TTL_MS
    this.onPlayerEnteredGame = options.onPlayerEnteredGame
    this.onPlayerLeftGame = options.onPlayerLeftGame
    this.onInGameWhisper = options.onInGameWhisper
    this.consumeInGameWhisperRateLimit = options.consumeInGameWhisperRateLimit
  }

  bindScheduler(scheduler: WorkerScheduler): void {
    this.scheduler = scheduler
  }

  bindControlHub(controlHub: ControlHub): void {
    this.controlHub = controlHub
  }

  bindWorldEvents(worldEvents: WorldEventManager): void {
    this.worldEvents = worldEvents
  }

  private getRemoteNodeIdForGame(gameId: number): string | undefined {
    return this.runtimeByGameId.get(gameId)?.nodeId ?? this.controlHub?.getNodeIdForGame(gameId)
  }

  private clearSaveSeqForCharEpoch(charName: string, fencingEpoch: number | undefined): void {
    if (fencingEpoch === undefined) return
    const key = makeCharEpochKey(canonicalRealmKey(charName), fencingEpoch)
    this.lastAcceptedSaveSeqByCharEpoch.delete(key)
    this.sandboxedCharEpochs.delete(key)
    const inFlight = this.inFlightRemoteSavesByCharEpoch.get(key)
    if (inFlight !== undefined) {
      inFlight.lockReleased = true
    }
  }

  private latchSandboxedCharEpochsForGame(gameId: number): void {
    if (!this.sandboxGameIds.has(gameId)) return
    for (const entry of this.clientsByKey.values()) {
      if (entry.gameId !== gameId || entry.fencingEpoch === undefined) continue
      this.sandboxedCharEpochs.add(
        makeCharEpochKey(canonicalRealmKey(entry.charName), entry.fencingEpoch),
      )
    }
    for (const pending of this.pendingTickets.values()) {
      if (pending.gameId !== gameId || pending.fencingEpoch === undefined) continue
      this.sandboxedCharEpochs.add(
        makeCharEpochKey(canonicalRealmKey(pending.charName), pending.fencingEpoch),
      )
    }
  }

  private wakeRemoteUnlockWaiters(charName: string, releasedLockToken?: string): void {
    const charKey = canonicalRealmKey(charName)
    const waiters = this.remoteUnlockWaitersByChar.get(charKey)
    if (waiters === undefined) return
    if (releasedLockToken === undefined) {
      this.remoteUnlockWaitersByChar.delete(charKey)
      for (const waiter of waiters) {
        waiter.wake()
      }
      return
    }
    const toWake: RemoteUnlockWaiter[] = []
    for (const waiter of waiters) {
      if (waiter.lockToken === releasedLockToken) {
        waiters.delete(waiter)
        toWake.push(waiter)
      }
    }
    if (waiters.size === 0) {
      this.remoteUnlockWaitersByChar.delete(charKey)
    }
    for (const waiter of toWake) {
      waiter.wake()
    }
  }

  private async awaitRemoteUnlock(entry: ActiveClientEntry, timeoutMs: number): Promise<boolean> {
    if (entry.lockState === 'released') return true
    const charKey = canonicalRealmKey(entry.charName)
    let woke = false
    let waiter!: RemoteUnlockWaiter
    // Always subscribe to `remoteUnlockWaitersByChar` in addition to `entry.remoteUnlockDone`
    // so both `entry.resolveRemoteUnlock` and `wakeRemoteUnlockWaiters` wake callers even after
    // `game_closed` / `cleanupNodeRuntimeAndTickets` evicts `entry` from `clientsByKey` (Chal-B #1).
    const waiterPromise = new Promise<void>((res) => {
      waiter = {
        lockToken: entry.lockToken,
        wake: () => {
          woke = true
          res()
        },
      }
      let set = this.remoteUnlockWaitersByChar.get(charKey)
      if (set === undefined) {
        set = new Set()
        this.remoteUnlockWaitersByChar.set(charKey, set)
      }
      set.add(waiter)
    })
    try {
      const promises: Promise<void>[] = [waiterPromise]
      if (entry.remoteUnlockDone !== undefined) {
        promises.push(entry.remoteUnlockDone)
      }
      if (this.clientsByKey.get(makeClientKey(entry.gameId, entry.clientId)) !== entry) {
        let lock: CharacterLockInfo | null | undefined
        try {
          lock = await this.storage.locks.getCharLock(entry.charName)
        } catch {
          lock = undefined
        }
        // `entry.lockState` may have been flipped to 'released' by another task during the await
        // above, so it is re-read through a helper rather than through the narrowed reference.
        if (
          woke ||
          isClientLockReleased(entry) ||
          (lock !== undefined && (lock === null || lock.lockToken !== entry.lockToken))
        ) {
          return true
        }
      }
      return await this.awaitBounded(Promise.race(promises), Date.now() + Math.max(1, timeoutMs))
    } finally {
      const set = this.remoteUnlockWaitersByChar.get(charKey)
      if (set !== undefined) {
        set.delete(waiter)
        if (set.size === 0) {
          this.remoteUnlockWaitersByChar.delete(charKey)
        }
      }
    }
  }

  setShuttingDown(value: boolean): void {
    this.shuttingDown = value
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown
  }

  setDraining(enabled: boolean, reason?: string | null): void {
    this.draining = enabled
    this.drainReason =
      enabled && typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : null
  }

  get isDraining(): boolean {
    return this.draining
  }

  private makeDrainingError(): RealmDomainError {
    const message =
      this.drainReason !== null
        ? `Realm server is draining: ${this.drainReason}`
        : 'Realm server is draining and not accepting new games'
    return new RealmDomainError('SERVER_FULL', message, 503, { apiCode: 'SERVER_DRAINING' })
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

  private clearGraceState(entry: ActiveClientEntry): void {
    if (entry.graceTimer !== null) {
      clearTimeout(entry.graceTimer)
      entry.graceTimer = null
    }
    entry.inGrace = false
    entry.disconnectedAt = null
  }

  private buildGamePresenceEvent(
    entry: ActiveClientEntry,
    game: RealmGameRecord | null,
  ): GamePresenceChangeEvent {
    const runtime = this.runtimeByGameId.get(entry.gameId)
    return {
      accountName: entry.accountName,
      charName: entry.charName,
      gameId: entry.gameId,
      gameName: game?.name ?? runtime?.name ?? '',
      // Fail-safe: if game metadata is unavailable, treat as private so game names never leak.
      hasPassword: game !== null ? game.hasPassword : true,
      expansion: game?.expansion ?? true,
      hardcore: game?.hardcore ?? false,
      ladder: game?.ladder ?? false,
      difficulty: game?.difficulty ?? 0,
    }
  }

  private emitPlayerEnteredGame(entry: ActiveClientEntry, game: RealmGameRecord | null): void {
    if (this.onPlayerEnteredGame === undefined) return
    const ev = this.buildGamePresenceEvent(entry, game)
    try {
      this.onPlayerEnteredGame(ev)
    } catch (err) {
      this.logger.warn('game-manager', 'onPlayerEnteredGame callback threw', {
        gameId: entry.gameId,
        charName: entry.charName,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Centralized strictly-once exit hook across all game exit paths.
   *
   * Session Resume (#2200) contract:
   * - Temporary grace-window detach (`handleClientSocketClosed` returning `true`) does NOT call
   *   `emitPlayerLeftGameIfEntered` because the player remains in-game until grace expires or is evicted.
   * - Final grace-timeout / grace-abort / kick / worker-disconnect teardown routes through
   *   `emitPlayerLeftGameIfEntered(entry, preCapturedGame)` strictly once.
   */
  private emitPlayerLeftGameIfEntered(
    entry: ActiveClientEntry,
    preCapturedGame?: RealmGameRecord | null,
  ): void {
    if (!entry.entered) return
    entry.entered = false
    if (this.onPlayerLeftGame === undefined) return
    const game = preCapturedGame ?? this.games.getGameById(entry.gameId)
    const ev = this.buildGamePresenceEvent(entry, game)
    try {
      this.onPlayerLeftGame(ev)
    } catch (err) {
      this.logger.warn('game-manager', 'onPlayerLeftGame callback threw', {
        gameId: entry.gameId,
        charName: entry.charName,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private removeActiveClientEntry(
    entry: ActiveClientEntry,
    preCapturedGame?: RealmGameRecord | null,
  ): void {
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    this.clearGraceState(entry)
    const key = makeClientKey(entry.gameId, entry.clientId)
    if (this.clientsByKey.get(key) === entry) {
      this.clientsByKey.delete(key)
    }
    const charKey = canonicalRealmKey(entry.charName)
    if (this.clientByChar.get(charKey) === entry) {
      this.clientByChar.delete(charKey)
    }
    this.emitPlayerLeftGameIfEntered(entry, preCapturedGame)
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
        this.clearSaveSeqForCharEpoch(entry.charName, entry.fencingEpoch)
        try {
          await this.releaseLockByToken(entry.charName, entry.lockToken)
        } finally {
          this.clearSaveSeqForCharEpoch(entry.charName, entry.fencingEpoch)
          entry.resolveRemoteUnlock?.()
          this.wakeRemoteUnlockWaiters(entry.charName, entry.lockToken)
        }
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

  /** Creates a new closed-realm game in the directory and instantiates its bridge on the least-loaded shard or Game Node. */
  async createGame(input: GameCreateRequestInput): Promise<RealmGameRecord> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    if (this.draining) {
      throw this.makeDrainingError()
    }
    const controlHub = this.controlHub
    const scheduler = controlHub === null ? this.requireScheduler() : null
    const charView = await this.loadOwnedCharacter(input.accountName, input.charName)
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    if (this.draining) {
      throw this.makeDrainingError()
    }
    const selectedNode =
      controlHub !== null ? controlHub.selectNodeForGame(input.preferredRegion) : null
    if (controlHub !== null && selectedNode === null) {
      throw new RealmDomainError('SERVER_FULL', 'No healthy game node available', 503)
    }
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
    let resolveCreateDone!: () => void
    const createDone = new Promise<void>((res) => {
      resolveCreateDone = res
    })
    const createState: InFlightCreateEntry = {
      gameId: record.gameId,
      cancelled: false,
      done: createDone,
    }
    this.inFlightCreateByGameId.set(record.gameId, createState)

    try {
      const createPayload = {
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
      }
      const assigned =
        controlHub !== null && selectedNode !== null
          ? await controlHub.createGameOnNode(selectedNode.nodeId, createPayload)
          : await scheduler!.createGame(createPayload)
      if (
        this.shuttingDown ||
        this.draining ||
        createState.cancelled ||
        this.closingGameIds.has(record.gameId) ||
        this.games.getGameById(record.gameId) === null
      ) {
        const rollbackSaveReason: RealmSaveReason = this.shuttingDown
          ? 'shutdown'
          : this.draining
            ? 'drain_close'
            : 'admin_close'
        if (controlHub !== null) {
          await controlHub
            .endGameOnNode(record.gameId, rollbackSaveReason)
            .catch(() => ({ closed: false, drainedSaves: 0 }))
        } else {
          await scheduler!.endGame(record.gameId, rollbackSaveReason).catch(() => false)
        }
        if (this.shuttingDown) {
          throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
        }
        if (this.draining) {
          throw this.makeDrainingError()
        }
        throw new RealmDomainError(
          'GAME_NOT_FOUND',
          `Game "${record.name}" was closed during creation`,
          404,
        )
      }
      this.games.setWorkerId(record.gameId, assigned.workerId)
      this.initialMaxPlayersByGameId.set(record.gameId, record.maxPlayers)
      this.runtimeByGameId.set(record.gameId, {
        gameId: record.gameId,
        name: record.name,
        workerId: assigned.workerId,
        threadId: assigned.threadId,
        ...(selectedNode !== null
          ? { nodeId: selectedNode.nodeId, region: selectedNode.region }
          : {}),
        createdAt: record.createdAt,
        hasFullDrlg: assigned.hasFullDrlg,
      })
      this.saveCoordinator.recordGameCreated(record.gameId, record.createdAt)
      this.logger.info('game-manager', 'Created realm game', {
        gameId: record.gameId,
        gameName: record.name,
        workerId: assigned.workerId,
        threadId: assigned.threadId,
        ...(selectedNode !== null
          ? { nodeId: selectedNode.nodeId, region: selectedNode.region }
          : {}),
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
      this.sandboxGameIds.delete(record.gameId)
      this.confirmedSandboxGameIds.delete(record.gameId)
      this.roomControlQueueByGameId.delete(record.gameId)
      this.initialMaxPlayersByGameId.delete(record.gameId)
      this.pausedGameIds.delete(record.gameId)
      this.saveCoordinator.removeGame(record.gameId)
      throw err
    } finally {
      if (this.inFlightCreateByGameId.get(record.gameId) === createState) {
        this.inFlightCreateByGameId.delete(record.gameId)
      }
      resolveCreateDone()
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
    if (game.locked) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Game "${game.name}" is locked by administrator`,
        409,
        { apiCode: 'ROOM_LOCKED' },
      )
    }
    const runtime = this.runtimeByGameId.get(game.gameId)
    if (runtime === undefined || this.closingGameIds.has(game.gameId)) {
      throw new RealmDomainError(
        'GAME_NOT_FOUND',
        this.closingGameIds.has(game.gameId)
          ? `Game "${input.gameName}" is closing`
          : `Game "${input.gameName}" is not active`,
        404,
      )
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
      ...(runtime.nodeId !== undefined ? { nodeId: runtime.nodeId } : {}),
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
    const isClusterRoom = this.controlHub !== null && runtime.nodeId !== undefined
    let lockAcquired = false
    try {
      const acquiredLock = await this.storage.locks.acquireCharLock(charView.meta.charName, {
        accountName: charView.meta.accountName,
        state: 'pending',
        owner: 'game',
        bootId: this.bootId,
        lockToken,
        acquiredAt: nowMs,
        gameId: game.gameId,
        workerId: runtime.workerId,
        ...(isClusterRoom
          ? { nodeId: runtime.nodeId, leaseExpiresAt: nowMs + this.leaseTtlMs }
          : {}),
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
      if (!this.runtimeByGameId.has(game.gameId) || this.closingGameIds.has(game.gameId)) {
        throw new RealmDomainError(
          'GAME_NOT_FOUND',
          this.closingGameIds.has(game.gameId)
            ? `Game "${game.name}" is closing`
            : `Game "${game.name}" closed`,
          404,
        )
      }
      const dirAfter = this.games.getGameById(game.gameId)
      if (dirAfter === null) {
        throw new RealmDomainError('GAME_NOT_FOUND', `Game "${game.name}" closed`, 404)
      }
      if (dirAfter.locked) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `Game "${dirAfter.name}" is locked by administrator`,
          409,
          { apiCode: 'ROOM_LOCKED' },
        )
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

      const ticket = this.sessions.issueGameJoinToken({
        gameId: game.gameId,
        gameName: game.name,
        charName: charView.meta.charName,
        accountName: charView.meta.accountName,
        ttlMs: this.joinTokenTtlMs,
      })
      const effectiveEpoch = lockAfter.fencingEpoch ?? acquiredLock.fencingEpoch
      this.pendingTickets.set(ticket.gameSessionId, {
        gameSessionId: ticket.gameSessionId,
        gameId: game.gameId,
        workerId: runtime.workerId,
        ...(isClusterRoom ? { nodeId: runtime.nodeId } : {}),
        ...(effectiveEpoch !== undefined ? { fencingEpoch: effectiveEpoch } : {}),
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
        wsGamePath: isClusterRoom ? `/ws/game/${runtime.nodeId}` : '/ws/game',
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
    if (
      this.shuttingDown ||
      this.closingGameIds.has(ticket.gameId) ||
      runtime === undefined ||
      dir === null
    ) {
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      throw new RealmDomainError(
        this.shuttingDown ? 'SERVER_FULL' : 'GAME_NOT_FOUND',
        this.shuttingDown
          ? 'Realm server is shutting down'
          : this.closingGameIds.has(ticket.gameId)
            ? 'Game is closing'
            : 'Game is no longer active',
        this.shuttingDown ? 503 : 404,
      )
    }
    if (dir.locked) {
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Game "${dir.name}" is locked by administrator`,
        409,
        { apiCode: 'ROOM_LOCKED' },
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
    const pendingMatches =
      pendingAccept !== undefined && pendingAccept.lockToken === accepted.lockToken

    // Race-free pre-map guard: reject BEFORE touching clientsByKey/clientByChar so a cancelled
    // or closing join can never clobber an active entry or be double-counted.
    if (
      this.shuttingDown ||
      this.closingGameIds.has(accepted.gameId) ||
      !this.runtimeByGameId.has(accepted.gameId) ||
      !pendingMatches ||
      pendingAccept.cancelled
    ) {
      if (pendingMatches) {
        this.acceptedJoinsByChar.delete(charKey)
      }
      await accepted.cancelBeforeAttach()
      if (this.shuttingDown) {
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
      }
      if (this.closingGameIds.has(accepted.gameId) || !this.runtimeByGameId.has(accepted.gameId)) {
        throw new RealmDomainError(
          'GAME_NOT_FOUND',
          this.closingGameIds.has(accepted.gameId) ? 'Game is closing' : 'Game is no longer active',
          404,
        )
      }
      throw new RealmDomainError('CHARACTER_LOCKED', 'Join cancelled before worker attach', 409)
    }

    this.acceptedJoinsByChar.delete(charKey)

    const entry: ActiveClientEntry = {
      gameId: accepted.gameId,
      clientId: accepted.clientId,
      workerId: accepted.workerId,
      charName: accepted.ticket.charName,
      accountName: accepted.ticket.accountName,
      address: accepted.address,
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
      inGrace: false,
      disconnectedAt: null,
      graceTimer: null,
      disconnecting: false,
      kickInProgressCount: 0,
      sink,
    }
    this.clientsByKey.set(key, entry)
    this.clientByChar.set(charKey, entry)

    const runAttach = async (): Promise<void> => {
      try {
        // Re-check shutdown, closing room, live game, lock state, ban, and pendingAdminHold right before worker attach (C3).
        const [acctNow, lockNow] = await Promise.all([
          this.accounts.getAccount(entry.accountName),
          this.storage.locks.getCharLock(entry.charName),
        ])
        const dirNow = this.games.getGameById(accepted.gameId)
        if (
          this.shuttingDown ||
          this.closingGameIds.has(accepted.gameId) ||
          entry.socketClosed ||
          entry.cancelledBeforeAttach ||
          !this.runtimeByGameId.has(accepted.gameId) ||
          dirNow === null ||
          dirNow.locked ||
          acctNow === null ||
          acctNow.banned ||
          lockNow === null ||
          lockNow.lockToken !== entry.lockToken ||
          lockNow.pendingAdminHold === true ||
          lockNow.state === 'admin_maintenance'
        ) {
          this.removeActiveClientEntry(entry)
          await this.releaseClientLockOnce(entry)
          if (this.shuttingDown) {
            throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
          }
          if (acctNow?.banned) {
            throw new RealmDomainError('ACCOUNT_BANNED', 'Account is banned', 403)
          }
          if (
            this.closingGameIds.has(accepted.gameId) ||
            !this.runtimeByGameId.has(accepted.gameId) ||
            dirNow === null
          ) {
            throw new RealmDomainError(
              'GAME_NOT_FOUND',
              this.closingGameIds.has(accepted.gameId)
                ? 'Game is closing'
                : 'Game is no longer active',
              404,
            )
          }
          if (dirNow.locked) {
            throw new RealmDomainError(
              'BAD_REQUEST',
              `Game "${dirNow.name}" is locked by administrator`,
              409,
              { apiCode: 'ROOM_LOCKED' },
            )
          }
          if (
            lockNow?.pendingAdminHold === true ||
            lockNow?.state === 'admin_maintenance' ||
            entry.cancelledBeforeAttach
          ) {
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

        // If socket closed or admin cancelled/closed room while attachClient was in flight, tear down now (C1/C2).
        if (
          entry.socketClosed ||
          entry.cancelledBeforeAttach ||
          entry.disconnecting ||
          this.shuttingDown ||
          this.closingGameIds.has(entry.gameId)
        ) {
          this.clearGraceState(entry)
          entry.disconnecting = true
          const sent = scheduler.disconnectClient(entry.gameId, entry.clientId)
          if (!sent) {
            const preCapturedGame = this.games.getGameById(entry.gameId)
            this.games.removePlayer(entry.gameId, entry.charName)
            this.removeActiveClientEntry(entry, preCapturedGame)
            await this.releaseClientLockOnce(entry)
            entry.sink.close(
              1000,
              this.closingReasonByGameId.get(entry.gameId) ?? 'Disconnected from game',
              false,
            )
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
              this.clearGraceState(entry)
              entry.disconnecting = true
              sink.close(4001, 'D2GS logon timeout', false)
              const sent = scheduler.disconnectClient(entry.gameId, entry.clientId)
              if (!sent) {
                const preCapturedGame = this.games.getGameById(entry.gameId)
                this.games.removePlayer(entry.gameId, entry.charName)
                this.removeActiveClientEntry(entry, preCapturedGame)
                void this.releaseClientLockOnce(entry)
              }
            }
          }, this.c2sLogonTimeoutMs)
        }
      } catch (err) {
        const preCapturedGame = this.games.getGameById(entry.gameId)
        this.games.removePlayer(entry.gameId, entry.charName)
        this.removeActiveClientEntry(entry, preCapturedGame)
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

  private hasActiveIngameLock(entry: ActiveClientEntry): boolean {
    return (
      entry.lockState === 'ingame' ||
      (entry.lockState === 'pending' && entry.lockTransitionPromise !== null)
    )
  }

  /**
   * Handles a `/ws/game` socket close for `(gameId, clientId)`.
   * Returns `true` iff the client entered the disconnect grace window (character remains in room
   * and keeps its `ingame` lock until resumed or the grace timer expires).
   */
  handleClientSocketClosed(
    gameId: number,
    clientId: number,
    opts?: { readonly abnormal?: boolean | undefined },
  ): boolean {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return false
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    // C1: if attachClient is still in flight, post-attach branch will handle disconnect/unlock.
    if (!entry.attachedToWorker) {
      this.clearGraceState(entry)
      entry.socketClosed = true
      entry.disconnecting = true
      return false
    }

    const canEnterGrace =
      opts?.abnormal === true &&
      this.sessionResumeGraceMs > 0 &&
      !this.shuttingDown &&
      entry.entered &&
      entry.attachedToWorker &&
      !entry.cancelledBeforeAttach &&
      !entry.disconnecting &&
      entry.kickInProgressCount === 0 &&
      this.hasActiveIngameLock(entry) &&
      this.runtimeByGameId.has(gameId) &&
      !this.closingGameIds.has(gameId)

    if (canEnterGrace) {
      if (!entry.inGrace) {
        entry.socketClosed = true
        entry.inGrace = true
        entry.disconnectedAt = Date.now()
        entry.graceTimer = setTimeout(() => {
          this.handleGraceTimeout(entry)
        }, this.sessionResumeGraceMs)
        this.logger.info('game-manager', 'Client entered session resume grace window', {
          gameId,
          clientId,
          charName: entry.charName,
          graceMs: this.sessionResumeGraceMs,
        })
      }
      return true
    }

    this.clearGraceState(entry)
    entry.socketClosed = true
    entry.disconnecting = true
    const sent = this.scheduler?.disconnectClient(gameId, clientId) ?? false
    if (!sent) {
      const preCapturedGame = this.games.getGameById(gameId)
      this.games.removePlayer(gameId, entry.charName)
      this.removeActiveClientEntry(entry, preCapturedGame)
      void this.releaseClientLockOnce(entry)
    }
    return false
  }

  private handleGraceTimeout(entry: ActiveClientEntry): void {
    const key = makeClientKey(entry.gameId, entry.clientId)
    if (
      this.clientsByKey.get(key) !== entry ||
      !entry.inGrace ||
      entry.disconnecting ||
      this.closingGameIds.has(entry.gameId)
    ) {
      return
    }
    this.clearGraceState(entry)
    entry.socketClosed = true
    entry.disconnecting = true
    this.logger.info('game-manager', 'Session resume grace window expired; disconnecting character', {
      gameId: entry.gameId,
      clientId: entry.clientId,
      charName: entry.charName,
    })
    entry.sink.close(4008, 'Session resume grace expired', false)
    const sent = this.scheduler?.disconnectClient(entry.gameId, entry.clientId) ?? false
    if (!sent) {
      const preCapturedGame = this.games.getGameById(entry.gameId)
      this.games.removePlayer(entry.gameId, entry.charName)
      this.removeActiveClientEntry(entry, preCapturedGame)
      void this.releaseClientLockOnce(entry)
    }
  }

  /** Validates bearer `sessionToken` and non-banned account status for `/ws/game` session resume. */
  async authenticateResumeAccount(
    sessionToken: string,
  ): Promise<{ readonly accountName: string }> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    const session = await this.sessions.requireSession(sessionToken)
    const account = await this.accounts.getAccount(session.accountName)
    if (account === null) {
      throw new RealmDomainError('UNAUTHENTICATED', 'Account no longer exists', 401)
    }
    if (account.banned) {
      throw new RealmDomainError('ACCOUNT_BANNED', 'Account is banned', 403)
    }
    return { accountName: session.accountName }
  }

  /** Synchronously checks whether `(gameId, clientId)` is eligible for `/ws/game` session resume. */
  canResumeClient(gameId: number, clientId: number): boolean {
    if (this.shuttingDown) return false
    if (this.closingGameIds.has(gameId)) return false
    if (!this.runtimeByGameId.has(gameId)) return false
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) return false
    if (!entry.entered || !entry.attachedToWorker) return false
    if (entry.cancelledBeforeAttach || entry.disconnecting || entry.kickInProgressCount > 0) return false
    if (entry.socketClosed && !entry.inGrace) return false
    if (!this.hasActiveIngameLock(entry)) return false
    return true
  }

  /**
   * Synchronously commits a validated resume, cancels any grace timer, and returns the live
   * authoritative `{ paused, sandbox }` room control state for immediate client reconciliation.
   */
  markClientResumed(
    gameId: number,
    clientId: number,
    address?: string,
  ): { readonly ok: true; readonly paused: boolean; readonly sandbox: boolean } | { readonly ok: false } {
    if (!this.canResumeClient(gameId, clientId)) {
      return { ok: false }
    }
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) {
      return { ok: false }
    }
    this.clearGraceState(entry)
    entry.socketClosed = false
    if (address !== undefined && address.length > 0) {
      entry.address = address
    }
    this.logger.info('game-manager', 'Resumed game client session', {
      gameId,
      clientId,
      charName: entry.charName,
    })
    return {
      ok: true,
      paused: this.pausedGameIds.has(gameId),
      sandbox: this.sandboxGameIds.has(gameId),
    }
  }

  /**
   * Immediately aborts an active/grace client session (e.g. authenticated `RESUME_BUFFER_OVERFLOW`
   * or invalid future `lastAckSeq`), closes its logical sink, and dispatches worker disconnect +
   * save + lock release so the player can rejoin cleanly from lobby without `409 CHARACTER_LOCKED`.
   */
  abortClientGrace(gameId: number, clientId: number, reason: string, closeCode = 4009): void {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return
    this.clearGraceState(entry)
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    if (entry.disconnecting) {
      entry.sink.close(closeCode, reason, false)
      return
    }
    entry.socketClosed = true
    entry.disconnecting = true
    entry.sink.close(closeCode, reason, false)
    const sent = this.scheduler?.disconnectClient(gameId, clientId) ?? false
    if (!sent) {
      const preCapturedGame = this.games.getGameById(gameId)
      this.games.removePlayer(gameId, entry.charName)
      this.removeActiveClientEntry(entry, preCapturedGame)
      void this.releaseClientLockOnce(entry)
    }
  }

  // ─── Cluster ControlHub RPC & Event Handlers (SPEC_2212 §4.4) ──────────────

  /**
   * Validates `/ws/game/<nodeId>` binary `HELLO` on behalf of a stateless Game Node.
   * Audit C6: verifies node ownership BEFORE consuming the join ticket so cross-node ticket
   * theft attempts fail closed WITHOUT burning a legitimate pending ticket.
   */
  async handleRemoteValidateJoinHello(
    requestingNodeId: string,
    hello: RealmGameHelloC2s,
    clientIp: string,
  ): Promise<RemoteJoinAcceptPayload> {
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

    // Audit C6: check cross-node ticket ownership BEFORE touching/consuming the join token!
    const prePending = this.pendingTickets.get(hello.gameSessionId)
    if (prePending !== undefined && !prePending.consumedOrCancelled) {
      if (prePending.nodeId !== requestingNodeId) {
        this.logger.warn('game-manager', 'Rejected cross-node join ticket attempt before consumption', {
          requestingNodeId,
          expectedNodeId: prePending.nodeId,
          gameId: prePending.gameId,
          charName: prePending.charName,
        })
        throw new RealmDomainError(
          'INVALID_GAME_TICKET',
          'Join ticket belongs to a different game node',
          403,
        )
      }
    }
    const ownerNodeId = this.getRemoteNodeIdForGame(hello.gameId)
    if (ownerNodeId !== undefined && ownerNodeId !== requestingNodeId) {
      this.logger.warn('game-manager', 'Rejected cross-node join for game hosted on another node', {
        requestingNodeId,
        expectedNodeId: ownerNodeId,
        gameId: hello.gameId,
      })
      throw new RealmDomainError(
        'INVALID_GAME_TICKET',
        'Target game belongs to a different game node',
        403,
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

    // Re-check node ownership after async auth before consuming ticket (Audit C6).
    const prePendingAfterAuth = this.pendingTickets.get(hello.gameSessionId)
    if (
      prePendingAfterAuth !== undefined &&
      !prePendingAfterAuth.consumedOrCancelled &&
      prePendingAfterAuth.nodeId !== requestingNodeId
    ) {
      throw new RealmDomainError(
        'INVALID_GAME_TICKET',
        'Join ticket belongs to a different game node',
        403,
      )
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
    if (
      this.shuttingDown ||
      this.closingGameIds.has(ticket.gameId) ||
      runtime === undefined ||
      runtime.nodeId !== requestingNodeId ||
      dir === null
    ) {
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      throw new RealmDomainError(
        this.shuttingDown ? 'SERVER_FULL' : 'GAME_NOT_FOUND',
        this.shuttingDown
          ? 'Realm server is shutting down'
          : this.closingGameIds.has(ticket.gameId)
            ? 'Game is closing'
            : 'Game is no longer active on requesting node',
        this.shuttingDown ? 503 : 404,
      )
    }
    if (dir.locked) {
      await this.releaseLockByToken(pending.charName, pending.lockToken)
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Game "${dir.name}" is locked by administrator`,
        409,
        { apiCode: 'ROOM_LOCKED' },
      )
    }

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
    this.acceptedJoinsByChar.set(charKey, acceptedEntry)

    try {
      // Zero stale reads: wait for any prior in-flight save before loading .d2s!
      await this.saveCoordinator.waitForChar(pending.charName)
      const rec = await this.storage.characters.get(pending.charName)
      if (rec === null) {
        throw new RealmDomainError(
          'CHARACTER_NOT_FOUND',
          `Character "${pending.charName}" not found`,
          404,
        )
      }

      const nowMs = Date.now()
      const leaseExpiresAt = nowMs + this.leaseTtlMs
      let refreshedLock: CharacterLockInfo | null
      if (this.storage.locks.renewCharLock !== undefined) {
        refreshedLock = await this.storage.locks.renewCharLock(
          pending.charName,
          pending.lockToken,
          leaseExpiresAt,
          pending.fencingEpoch,
          requestingNodeId,
        )
      } else {
        refreshedLock = await this.storage.locks.getCharLock(pending.charName)
      }

      const dirAfter = this.games.getGameById(ticket.gameId)
      const runtimeAfter = this.runtimeByGameId.get(ticket.gameId)
      if (
        acceptedEntry.cancelled ||
        this.shuttingDown ||
        this.closingGameIds.has(ticket.gameId) ||
        runtimeAfter === undefined ||
        runtimeAfter.nodeId !== requestingNodeId ||
        dirAfter === null ||
        dirAfter.locked ||
        refreshedLock === null ||
        refreshedLock.lockToken !== pending.lockToken ||
        refreshedLock.pendingAdminHold === true ||
        refreshedLock.state === 'admin_maintenance'
      ) {
        if (this.shuttingDown) {
          throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
        }
        if (dirAfter?.locked) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `Game "${dirAfter.name}" is locked by administrator`,
            409,
            { apiCode: 'ROOM_LOCKED' },
          )
        }
        if (
          acceptedEntry.cancelled ||
          refreshedLock === null ||
          refreshedLock.pendingAdminHold === true ||
          refreshedLock.state === 'admin_maintenance'
        ) {
          throw new RealmDomainError(
            'CHARACTER_LOCKED',
            `Character "${pending.charName}" join was cancelled for maintenance`,
            409,
          )
        }
        throw new RealmDomainError('GAME_NOT_FOUND', 'Game is no longer active', 404)
      }

      const fencingEpoch =
        refreshedLock.fencingEpoch ?? pending.fencingEpoch ?? rec.meta.fencingEpoch ?? 1
      if (this.acceptedJoinsByChar.get(charKey) === acceptedEntry) {
        this.acceptedJoinsByChar.delete(charKey)
      }

      let resolveRemoteUnlock!: () => void
      const remoteUnlockDone = new Promise<void>((res) => {
        resolveRemoteUnlock = res
      })
      const key = makeClientKey(ticket.gameId, clientId)
      const remoteSink: GameClientWsSink = {
        sendS2c: () => {},
        close: (_code, closeReason) => {
          if (!entry.disconnecting && this.controlHub !== null) {
            void this.controlHub
              .kickClientOnNode(ticket.gameId, clientId, closeReason)
              .catch(() => {})
          }
        },
      }
      const entry: ActiveClientEntry = {
        gameId: ticket.gameId,
        clientId,
        workerId: runtimeAfter.workerId,
        nodeId: requestingNodeId,
        fencingEpoch,
        leaseExpiresAt,
        charName: pending.charName,
        accountName: pending.accountName,
        address: clientIp,
        charClass: rec.meta.summary.charClass,
        level: rec.meta.summary.level,
        areaId: 1,
        rttMs: 0,
        lockToken: pending.lockToken,
        lockState: 'pending',
        lockTransitionPromise: null,
        lockReleasePromise: null,
        attachedToWorker: true,
        socketClosed: false,
        cancelledBeforeAttach: false,
        attachPromise: null,
        entered: false,
        connectedAt: nowMs,
        logonTimer: null,
        inGrace: false,
        disconnectedAt: null,
        graceTimer: null,
        disconnecting: false,
        kickInProgressCount: 0,
        remoteUnlockDone,
        resolveRemoteUnlock,
        sink: remoteSink,
      }
      this.clientsByKey.set(key, entry)
      this.clientByChar.set(charKey, entry)

      const d2sBase64 = Buffer.from(
        rec.d2sBytes.buffer,
        rec.d2sBytes.byteOffset,
        rec.d2sBytes.byteLength,
      ).toString('base64')

      return {
        gameId: ticket.gameId,
        clientId,
        charName: pending.charName,
        accountName: pending.accountName,
        charClass: rec.meta.summary.charClass,
        gameToken: ticket.gameToken,
        playerData: ticket.playerData,
        lockToken: pending.lockToken,
        fencingEpoch,
        leaseExpiresAt,
        leaseTtlMs: this.leaseTtlMs,
        playerInfoFileTime: rec.meta.playerInfoFileTime,
        d2sBase64,
        paused: this.pausedGameIds.has(ticket.gameId),
        sandbox: this.sandboxGameIds.has(ticket.gameId),
      }
    } catch (err) {
      acceptedEntry.cancelled = true
      await acceptedEntry.releaseLockOnce()
      throw err
    }
  }

  /** Audit C5: 1-arg resume bearer-token & ban check matching `GameWsBackend.authenticateResumeAccount`. */
  async handleRemoteValidateResumeAuth(
    _requestingNodeId: string,
    sessionToken: string,
  ): Promise<{ readonly ok: true; readonly accountName: string }> {
    const { accountName } = await this.authenticateResumeAccount(sessionToken)
    return { ok: true, accountName }
  }

  /**
   * Handles a remote `save_char` RPC from a stateless Game Node:
   * - Suppresses saves for sandboxed rooms (`sandboxGameIds`).
   * - Enforces monotonic `saveSeq` per `(charKey, fencingEpoch)` (Audit I7).
   * - Routes through `SaveCoordinator` with `expectedFencingEpoch` + `expectedLockToken` so stale
   *   epochs fail closed with `STALE_EPOCH` without overwriting newer progress.
   */
  async handleRemoteSaveChar(
    nodeId: string,
    req: RemoteSaveCharRequest,
  ): Promise<RemoteSaveCharResponse> {
    if (
      typeof req.charName !== 'string' ||
      req.charName.trim().length === 0 ||
      typeof req.lockToken !== 'string' ||
      req.lockToken.length === 0 ||
      typeof req.fencingEpoch !== 'number' ||
      !Number.isSafeInteger(req.fencingEpoch) ||
      req.fencingEpoch < 1 ||
      typeof req.saveSeq !== 'number' ||
      !Number.isSafeInteger(req.saveSeq) ||
      req.saveSeq < 1 ||
      typeof req.d2sBase64 !== 'string' ||
      req.d2sBase64.length === 0
    ) {
      return {
        ok: false,
        code: 'STALE_EPOCH',
        message: 'Invalid remote save_char fencing parameters',
      }
    }

    const runtime = this.runtimeByGameId.get(req.gameId)
    if (runtime !== undefined && runtime.nodeId !== undefined && runtime.nodeId !== nodeId) {
      return {
        ok: false,
        code: 'STALE_EPOCH',
        message: `Save originated from non-owning node "${nodeId}"`,
      }
    }

    const charKey = canonicalRealmKey(req.charName)
    const seqKey = makeCharEpochKey(charKey, req.fencingEpoch)
    const entry = this.clientsByKey.get(makeClientKey(req.gameId, req.clientId))
    const byChar = this.clientByChar.get(charKey)
    let isSandboxed = this.sandboxGameIds.has(req.gameId) || this.sandboxedCharEpochs.has(seqKey)

    if (entry !== undefined) {
      if (
        entry.nodeId !== nodeId ||
        entry.lockToken !== req.lockToken ||
        entry.fencingEpoch !== req.fencingEpoch ||
        canonicalRealmKey(entry.charName) !== charKey
      ) {
        return {
          ok: false,
          code: 'STALE_EPOCH',
          message: `Character "${req.charName}" lock token or fencing epoch mismatch`,
        }
      }
    } else if (byChar !== undefined) {
      if (
        byChar.nodeId !== nodeId ||
        byChar.lockToken !== req.lockToken ||
        byChar.fencingEpoch !== req.fencingEpoch
      ) {
        return {
          ok: false,
          code: 'STALE_EPOCH',
          message: `Character "${req.charName}" lock token or fencing epoch mismatch`,
        }
      }
      if (this.sandboxGameIds.has(byChar.gameId)) {
        isSandboxed = true
      }
    } else {
      // Post-`game_closed` draining save where neither `entry` nor `byChar` exists: verify
      // ownership, `lockToken`, and `fencingEpoch` against the persisted lock before checking
      // `lastAcceptedSaveSeqByCharEpoch` or touching `SaveCoordinator`.
      let curLock: CharacterLockInfo | null
      try {
        curLock = await this.storage.locks.getCharLock(req.charName)
      } catch (err) {
        if (err instanceof RealmDomainError && err.httpStatus < 500) {
          return {
            ok: false,
            code: 'STALE_EPOCH',
            message: err.message,
          }
        }
        return {
          ok: false,
          code: 'STORAGE_ERROR',
          message: err instanceof Error ? err.message : 'Failed to verify character lock',
        }
      }
      if (
        curLock === null ||
        curLock.state === 'admin_maintenance' ||
        curLock.nodeId !== nodeId ||
        curLock.lockToken !== req.lockToken ||
        curLock.fencingEpoch !== req.fencingEpoch
      ) {
        return {
          ok: false,
          code: 'STALE_EPOCH',
          message: `Character "${req.charName}" lock token or fencing epoch mismatch`,
        }
      }
      if (
        (curLock.gameId !== undefined && this.sandboxGameIds.has(curLock.gameId)) ||
        this.sandboxedCharEpochs.has(seqKey)
      ) {
        isSandboxed = true
      }
    }

    if (isSandboxed) {
      this.logger.info('game-manager', 'Suppressed remote save_char for sandboxed game', {
        nodeId,
        gameId: req.gameId,
        charName: req.charName,
        fencingEpoch: req.fencingEpoch,
        reason: req.reason,
      })
      return { ok: true, suppressed: true }
    }

    let d2sBytes: Uint8Array
    try {
      d2sBytes = decodeBytesBase64(req.d2sBase64)
    } catch (err) {
      return {
        ok: false,
        code: 'CORRUPT_SAVE',
        message: `Invalid d2sBase64 payload: ${err instanceof Error ? err.message : String(err)}`,
      }
    }

    const prevAcceptedSeq = this.lastAcceptedSaveSeqByCharEpoch.get(seqKey)
    if (prevAcceptedSeq !== undefined && req.saveSeq <= prevAcceptedSeq) {
      return { ok: true, superseded: true }
    }

    // Registered synchronously (before any await) so every `clearSaveSeqForCharEpoch` call that
    // runs while this handler is suspended is observed below.
    let inFlight = this.inFlightRemoteSavesByCharEpoch.get(seqKey)
    if (inFlight === undefined) {
      inFlight = { count: 0, lockReleased: false }
      this.inFlightRemoteSavesByCharEpoch.set(seqKey, inFlight)
    }
    inFlight.count++

    let res: SaveExecutionResult
    try {
      const savePromise = this.saveCoordinator.enqueueSave({
        gameId: req.gameId,
        charName: req.charName,
        accountName: req.accountName,
        d2sBytes,
        reason: req.reason,
        expectedFencingEpoch: req.fencingEpoch,
        expectedLockToken: req.lockToken,
        saveSeq: req.saveSeq,
      })
      const closingSaves = this.closingSavePromisesByGameId.get(req.gameId)
      if (closingSaves !== undefined) {
        closingSaves.push(savePromise)
      }
      res = await savePromise
    } finally {
      inFlight.count--
      if (inFlight.count <= 0 && this.inFlightRemoteSavesByCharEpoch.get(seqKey) === inFlight) {
        this.inFlightRemoteSavesByCharEpoch.delete(seqKey)
      }
    }
    if (res.superseded === true) {
      return { ok: true, superseded: true }
    }
    if (res.ok) {
      // Storage accepted the write under `(fencingEpoch, lockToken)`, so the lock was held at
      // write time. Record the sequence for as long as the lock stays held, including after
      // `game_closed` evicted the client entry while the node is still draining saves; otherwise
      // a late replay of an older `saveSeq` could overwrite these bytes. Skip only when a lock
      // release cleared this epoch while the handler was suspended, which would leave a dead key
      // (Rev-B I6).
      if (!inFlight.lockReleased) {
        const latest = this.lastAcceptedSaveSeqByCharEpoch.get(seqKey) ?? 0
        if (req.saveSeq > latest) {
          this.lastAcceptedSaveSeqByCharEpoch.set(seqKey, req.saveSeq)
        }
      }
      return {
        ok: true,
        ...(res.backupVersionId !== undefined ? { backupVersionId: res.backupVersionId } : {}),
      }
    }
    if (res.staleEpoch === true) {
      return {
        ok: false,
        code: 'STALE_EPOCH',
        message: res.errorMessage ?? 'Stale fencing epoch',
      }
    }
    const errMsg = res.errorMessage ?? 'Failed to persist character save'
    const isCorrupt =
      res.attempts === 1 &&
      res.retries === 0 &&
      /d2s|checksum|magic|version|corrupt|byte|truncated/i.test(errMsg)
    return {
      ok: false,
      code: isCorrupt ? 'CORRUPT_SAVE' : 'STORAGE_ERROR',
      message: errMsg,
    }
  }

  /** Renews active/grace character leases for `nodeId` in a single atomic batch transaction. */
  async handleRemoteRenewLeases(
    nodeId: string,
    req: RemoteRenewLeasesRequest,
  ): Promise<RemoteRenewLeasesResponse> {
    const nowMs = Date.now()
    const newLeaseExpiresAt = nowMs + this.leaseTtlMs
    if (req.leases.length === 0) {
      return { results: [], serverTimeMs: nowMs }
    }

    // Rev-B C2: verify each lease belongs to an active, node-owned room & matching client entry
    // before touching storage so orphaned ghost rooms after a heartbeat-timeout reconnect are
    // immediately fenced and evicted with `LOCK_MISSING`.
    const out: RemoteRenewLeaseItemResult[] = req.leases.map((item) => ({
      charName: item.charName,
      ok: false,
      code: 'LOCK_MISSING',
    }))
    const items: RenewCharLockBatchItem[] = []
    const eligibleIndices: number[] = []
    for (let i = 0; i < req.leases.length; i++) {
      const item = req.leases[i]!
      const ownsGame = this.runtimeByGameId.get(item.gameId)?.nodeId === nodeId
      const active = this.clientsByKey.get(makeClientKey(item.gameId, item.clientId))
      const matchesClient =
        active !== undefined &&
        active.nodeId === nodeId &&
        active.lockToken === item.lockToken &&
        active.fencingEpoch === item.fencingEpoch &&
        active.lockState !== 'released'
      if (!ownsGame || !matchesClient) {
        continue
      }
      eligibleIndices.push(i)
      items.push({
        charName: item.charName,
        lockToken: item.lockToken,
        fencingEpoch: item.fencingEpoch,
        nodeId,
        newLeaseExpiresAt,
      })
    }
    if (items.length === 0) {
      return { results: out, serverTimeMs: nowMs }
    }

    let batchRes: readonly RenewCharLockBatchResult[]
    if (this.storage.locks.renewCharLocksBatch !== undefined) {
      batchRes = await this.storage.locks.renewCharLocksBatch(items)
    } else if (this.storage.locks.renewCharLock !== undefined) {
      const fallback: RenewCharLockBatchResult[] = []
      for (const item of items) {
        try {
          const updated = await this.storage.locks.renewCharLock(
            item.charName,
            item.lockToken,
            item.newLeaseExpiresAt,
            item.fencingEpoch,
            item.nodeId,
          )
          fallback.push({
            charName: item.charName,
            ok: true,
            ...(updated.fencingEpoch !== undefined ? { fencingEpoch: updated.fencingEpoch } : {}),
            ...(updated.leaseExpiresAt !== undefined
              ? { leaseExpiresAt: updated.leaseExpiresAt }
              : {}),
          })
        } catch (err) {
          const code =
            err instanceof RealmDomainError && err.code === 'STALE_EPOCH'
              ? 'STALE_EPOCH'
              : err instanceof RealmDomainError && err.code === 'CHARACTER_LOCKED'
                ? 'ADMIN_HOLD'
                : 'LOCK_TOKEN_MISMATCH'
          fallback.push({ charName: item.charName, ok: false, code })
        }
      }
      batchRes = fallback
    } else {
      batchRes = items.map((item) => ({
        charName: item.charName,
        ok: true,
        leaseExpiresAt: newLeaseExpiresAt,
      }))
    }

    for (let i = 0; i < batchRes.length; i++) {
      const r = batchRes[i]!
      const origIdx = eligibleIndices[i]!
      const orig = req.leases[origIdx]!
      if (r.ok) {
        const entry = this.clientsByKey.get(makeClientKey(orig.gameId, orig.clientId))
        if (
          entry !== undefined &&
          entry.nodeId === nodeId &&
          entry.lockToken === orig.lockToken &&
          entry.fencingEpoch === orig.fencingEpoch
        ) {
          entry.leaseExpiresAt = r.leaseExpiresAt ?? newLeaseExpiresAt
        }
      }
      out[origIdx] = {
        charName: r.charName,
        ok: r.ok,
        ...(r.code !== undefined ? { code: r.code } : {}),
        ...(r.leaseExpiresAt !== undefined ? { leaseExpiresAt: r.leaseExpiresAt } : {}),
        ...(r.ok ? { leaseTtlMs: this.leaseTtlMs } : {}),
      }
    }
    return { results: out, serverTimeMs: nowMs }
  }

  /** Releases a remote pending join lock if the Game Node cancelled before attaching to worker. */
  async handleRemoteClientCancelJoin(
    nodeId: string,
    req: NodeToControlRpcMap['client_cancel_join']['req'],
  ): Promise<{ readonly released: boolean }> {
    const key = makeClientKey(req.gameId, req.clientId)
    const entry = this.clientsByKey.get(key)
    if (
      entry !== undefined &&
      entry.lockToken === req.lockToken &&
      entry.fencingEpoch === req.fencingEpoch &&
      (entry.nodeId === undefined || entry.nodeId === nodeId)
    ) {
      const preCapturedGame = this.games.getGameById(req.gameId)
      this.games.removePlayer(req.gameId, entry.charName)
      entry.disconnecting = true
      this.removeActiveClientEntry(entry, preCapturedGame)
      await this.releaseClientLockOnce(entry)
      return { released: true }
    }
    const curLock = await this.storage.locks.getCharLock(req.charName).catch(() => undefined)
    if (
      curLock !== undefined &&
      curLock !== null &&
      curLock.lockToken === req.lockToken &&
      curLock.fencingEpoch === req.fencingEpoch &&
      (curLock.nodeId === undefined || curLock.nodeId === nodeId)
    ) {
      this.clearSaveSeqForCharEpoch(req.charName, curLock.fencingEpoch)
      await this.releaseLockByToken(req.charName, req.lockToken)
      this.clearSaveSeqForCharEpoch(req.charName, curLock.fencingEpoch)
      this.wakeRemoteUnlockWaiters(req.charName, req.lockToken)
      return { released: true }
    }
    if (
      curLock !== undefined &&
      (curLock === null ||
        curLock.state === 'admin_maintenance' ||
        curLock.fencingEpoch !== req.fencingEpoch)
    ) {
      this.clearSaveSeqForCharEpoch(req.charName, req.fencingEpoch)
    }
    if (curLock !== undefined && (curLock === null || curLock.state === 'admin_maintenance')) {
      this.wakeRemoteUnlockWaiters(req.charName)
    }
    return { released: false }
  }

  /** Releases a remote character lock strictly AFTER Game Node drained its `RemoteSaveQueue`. */
  async handleRemoteClientLeftUnlock(
    nodeId: string,
    req: NodeToControlRpcMap['client_left_unlock']['req'],
  ): Promise<{ readonly released: boolean }> {
    const key = makeClientKey(req.gameId, req.clientId)
    const byChar = this.clientByChar.get(canonicalRealmKey(req.charName))
    const entry =
      this.clientsByKey.get(key) ??
      (byChar !== undefined &&
      byChar.gameId === req.gameId &&
      byChar.lockToken === req.lockToken &&
      byChar.fencingEpoch === req.fencingEpoch
        ? byChar
        : undefined)

    if (
      entry !== undefined &&
      entry.lockToken === req.lockToken &&
      entry.fencingEpoch === req.fencingEpoch &&
      (entry.nodeId === undefined || entry.nodeId === nodeId)
    ) {
      const preCapturedGame = this.games.getGameById(req.gameId)
      this.games.removePlayer(req.gameId, entry.charName)
      entry.disconnecting = true
      this.removeActiveClientEntry(entry, preCapturedGame)
      await this.releaseClientLockOnce(entry)
      return { released: true }
    }

    // Entry may already have been removed by `leave_game` / `game_closed`; verify exact lockToken + nodeId + fencingEpoch.
    await this.saveCoordinator.waitForChar(req.charName)
    const curLock = await this.storage.locks.getCharLock(req.charName).catch(() => undefined)
    if (
      curLock !== undefined &&
      curLock !== null &&
      curLock.lockToken === req.lockToken &&
      curLock.fencingEpoch === req.fencingEpoch &&
      (curLock.nodeId === undefined || curLock.nodeId === nodeId)
    ) {
      this.clearSaveSeqForCharEpoch(req.charName, curLock.fencingEpoch)
      await this.releaseLockByToken(req.charName, req.lockToken)
      this.clearSaveSeqForCharEpoch(req.charName, curLock.fencingEpoch)
      this.wakeRemoteUnlockWaiters(req.charName, req.lockToken)
      return { released: true }
    }
    if (
      curLock !== undefined &&
      (curLock === null ||
        curLock.state === 'admin_maintenance' ||
        curLock.fencingEpoch !== req.fencingEpoch)
    ) {
      this.clearSaveSeqForCharEpoch(req.charName, req.fencingEpoch)
    }
    if (curLock !== undefined && (curLock === null || curLock.state === 'admin_maintenance')) {
      this.wakeRemoteUnlockWaiters(req.charName)
    }
    return { released: false }
  }

  /** Processes one-way lifecycle & feature events streamed from a remote Game Node. */
  handleRemoteNodeEvent(nodeId: string, payload: NodeToControlEventPayload): void {
    if (payload.event === 'heartbeat') return
    if (payload.event === 'worker_crash') {
      void this.handleRemoteWorkerCrash(nodeId, payload)
      return
    }
    // Rev-B I7: enforce owning `nodeId` for ALL `gameId`-scoped remote node events.
    if (this.runtimeByGameId.get(payload.gameId)?.nodeId !== nodeId) {
      this.logger.warn('game-manager', 'Ignored remote node event for unowned or unknown game', {
        nodeId,
        event: payload.event,
        gameId: payload.gameId,
      })
      return
    }
    switch (payload.event) {
      case 'enter_game': {
        const byKey = this.clientsByKey.get(makeClientKey(payload.gameId, payload.clientId))
        const byChar = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        const entry =
          (byKey !== undefined && byKey.nodeId === nodeId ? byKey : undefined) ??
          (byChar !== undefined && byChar.gameId === payload.gameId && byChar.nodeId === nodeId
            ? byChar
            : undefined)
        if (entry === undefined) break
        const wasEntered = entry.entered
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
          this.logger.warn('game-manager', 'Failed adding remote entered player to directory', {
            nodeId,
            gameId: payload.gameId,
            charName: entry.charName,
            error: err instanceof Error ? err.message : String(err),
          })
        }
        if (!wasEntered) {
          this.emitPlayerEnteredGame(entry, this.games.getGameById(payload.gameId))
        }
        if (entry.lockState === 'pending') {
          const leaseExpiresAt = Date.now() + this.leaseTtlMs
          const transitionTask = this.storage.locks
            .transitionCharLock(entry.charName, entry.lockToken, {
              state: 'ingame',
              owner: 'game',
              gameId: payload.gameId,
              workerId: payload.workerId,
              nodeId,
              leaseExpiresAt,
            })
            .then(() => {
              if (entry.lockState === 'pending') {
                entry.lockState = 'ingame'
                entry.leaseExpiresAt = leaseExpiresAt
              }
              if (entry.lockTransitionPromise === transitionTask) {
                entry.lockTransitionPromise = null
              }
            })
            .catch((err: unknown) => {
              if (entry.lockTransitionPromise === transitionTask) {
                entry.lockTransitionPromise = null
              }
              if (entry.lockState === 'released' || entry.disconnecting) return
              this.logger.error(
                'game-manager',
                'Failed to transition remote character lock to ingame; kicking client on node',
                {
                  nodeId,
                  gameId: payload.gameId,
                  charName: entry.charName,
                  error: err instanceof Error ? err.message : String(err),
                },
              )
              entry.disconnecting = true
              void this.controlHub
                ?.kickClientOnNode(payload.gameId, entry.clientId, 'Character lock transition failed')
                .catch(() => {})
            })
          entry.lockTransitionPromise = transitionTask
        }
        break
      }
      case 'leave_game': {
        const byKey = this.clientsByKey.get(makeClientKey(payload.gameId, payload.info.clientId))
        const byChar = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        const entry =
          (byKey !== undefined && byKey.nodeId === nodeId ? byKey : undefined) ??
          (byChar !== undefined && byChar.gameId === payload.gameId && byChar.nodeId === nodeId
            ? byChar
            : undefined)
        const preCapturedGame = this.games.getGameById(payload.gameId)
        this.games.removePlayer(payload.gameId, entry?.charName ?? payload.info.charName)
        if (entry !== undefined) {
          // Do NOT unlock early on one-way `leave_game`; await `client_left_unlock` RPC which
          // arrives strictly AFTER the Game Node's `RemoteSaveQueue` drains the final save!
          entry.disconnecting = true
          this.emitPlayerLeftGameIfEntered(entry, preCapturedGame)
        }
        break
      }
      case 'update_ladder': {
        if (this.sandboxGameIds.has(payload.gameId)) {
          this.logger.info('game-manager', 'Suppressed remote update_ladder for sandboxed game', {
            nodeId,
            gameId: payload.gameId,
            charName: payload.info.charName,
          })
          break
        }
        void this.ladder.updateFromKernel(payload.info).catch((err: unknown) => {
          this.logger.error('game-manager', 'Failed to update ladder from remote node event', {
            nodeId,
            gameId: payload.gameId,
            charName: payload.info.charName,
            error: err instanceof Error ? err.message : String(err),
          })
        })
        break
      }
      case 'level_up': {
        const entry = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        if (entry !== undefined && entry.gameId === payload.gameId && entry.nodeId === nodeId) {
          entry.level = payload.info.level
        }
        this.games.updatePlayerLevel(payload.gameId, payload.info.charName, payload.info.level)
        break
      }
      case 'save_unchanged': {
        if (this.runtimeByGameId.has(payload.gameId)) {
          this.saveCoordinator.recordSaveActivity(payload.gameId)
        }
        break
      }
      case 'game_closed': {
        const meta = this.runtimeByGameId.get(payload.gameId)
        const preCapturedGame = this.games.getGameById(payload.gameId)
        this.latchSandboxedCharEpochsForGame(payload.gameId)
        this.runtimeByGameId.delete(payload.gameId)
        this.sandboxGameIds.delete(payload.gameId)
        this.confirmedSandboxGameIds.delete(payload.gameId)
        this.roomControlQueueByGameId.delete(payload.gameId)
        this.initialMaxPlayersByGameId.delete(payload.gameId)
        this.pausedGameIds.delete(payload.gameId)
        this.saveCoordinator.removeGame(payload.gameId)
        this.games.removeGame(payload.gameId)

        for (const set of this.inFlightJoinsByChar.values()) {
          for (const inf of set) {
            if (inf.gameId === payload.gameId) inf.cancelled = true
          }
        }
        for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
          if (acc.gameId !== payload.gameId) continue
          acc.cancelled = true
          void this.trackLockRelease(acc.releaseLockOnce())
        }
        for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
          if (pending.gameId !== payload.gameId) continue
          pending.consumedOrCancelled = true
          this.pendingTickets.delete(sid)
          this.sessions.revokeGameJoinToken(sid)
          this.clearSaveSeqForCharEpoch(pending.charName, pending.fencingEpoch)
          void this.trackLockRelease(
            this.releaseLockByToken(pending.charName, pending.lockToken).finally(() => {
              this.clearSaveSeqForCharEpoch(pending.charName, pending.fencingEpoch)
            }),
          )
        }
        for (const [, entry] of Array.from(this.clientsByKey.entries())) {
          if (entry.gameId !== payload.gameId) continue
          entry.disconnecting = true
          this.removeActiveClientEntry(entry, preCapturedGame)
        }

        this.logger.info('game-manager', 'Closed remote realm game', {
          nodeId,
          gameId: payload.gameId,
          gameName: meta?.name,
          workerId: payload.workerId,
          totalEnter: payload.info.totalEnter,
          lifeSeconds: payload.info.lifeSeconds,
        })
        break
      }
      case 'room_control_state': {
        this.handleWorkerRoomControlState(
          payload.gameId,
          payload.paused,
          payload.sandbox,
          payload.locked,
          payload.maxPlayers,
          payload.slowMo,
        )
        break
      }
      case 'world_event_soj_sold': {
        this.handleWorkerWorldEventSojSold(payload)
        break
      }
      case 'ingame_whisper': {
        const entry = this.clientsByKey.get(makeClientKey(payload.gameId, payload.clientId))
        if (
          entry !== undefined &&
          entry.nodeId === nodeId &&
          typeof payload.clientIp === 'string' &&
          payload.clientIp.length > 0 &&
          payload.clientIp !== 'unknown'
        ) {
          entry.address = payload.clientIp
        }
        this.handleWorkerInGameWhisper(payload)
        break
      }
      case 'lease_kicked': {
        const key = makeClientKey(payload.gameId, payload.clientId)
        const byKey = this.clientsByKey.get(key)
        const byChar = this.clientByChar.get(canonicalRealmKey(payload.charName))
        const entry =
          (byKey !== undefined && byKey.nodeId === nodeId ? byKey : undefined) ??
          (byChar !== undefined && byChar.gameId === payload.gameId && byChar.nodeId === nodeId
            ? byChar
            : undefined)
        if (entry !== undefined) {
          if (
            entry.nodeId !== nodeId ||
            entry.lockToken !== payload.lockToken ||
            entry.fencingEpoch !== payload.fencingEpoch
          ) {
            this.logger.warn(
              'game-manager',
              'Ignored remote lease_kicked with mismatched nodeId, lockToken, or fencingEpoch',
              {
                nodeId,
                gameId: payload.gameId,
                clientId: payload.clientId,
                charName: payload.charName,
              },
            )
            break
          }
          const preCapturedGame = this.games.getGameById(payload.gameId)
          this.games.removePlayer(payload.gameId, entry.charName)
          entry.disconnecting = true
          this.removeActiveClientEntry(entry, preCapturedGame)
          void this.releaseClientLockOnce(entry)
        } else {
          void this.trackLockRelease(
            (async () => {
              await this.saveCoordinator.waitForChar(payload.charName)
              const curLock = await this.storage.locks.getCharLock(payload.charName).catch(() => undefined)
              if (
                curLock !== undefined &&
                curLock !== null &&
                curLock.nodeId === nodeId &&
                curLock.lockToken === payload.lockToken &&
                curLock.fencingEpoch === payload.fencingEpoch
              ) {
                this.clearSaveSeqForCharEpoch(payload.charName, curLock.fencingEpoch)
                await this.releaseLockByToken(payload.charName, payload.lockToken)
                this.clearSaveSeqForCharEpoch(payload.charName, curLock.fencingEpoch)
                if (this.runtimeByGameId.get(payload.gameId)?.nodeId === nodeId) {
                  this.games.removePlayer(payload.gameId, payload.charName)
                }
                this.wakeRemoteUnlockWaiters(payload.charName, payload.lockToken)
              } else if (curLock !== undefined) {
                if (
                  curLock === null ||
                  curLock.state === 'admin_maintenance' ||
                  curLock.fencingEpoch !== payload.fencingEpoch
                ) {
                  this.clearSaveSeqForCharEpoch(payload.charName, payload.fencingEpoch)
                }
                if (curLock === null || curLock.state === 'admin_maintenance') {
                  this.wakeRemoteUnlockWaiters(payload.charName)
                }
              }
            })(),
          )
        }
        this.logger.warn('game-manager', 'Processed remote lease_kicked event from Game Node', {
          nodeId,
          gameId: payload.gameId,
          clientId: payload.clientId,
          charName: payload.charName,
          fencingEpoch: payload.fencingEpoch,
          reason: payload.reason,
        })
        break
      }
    }
  }

  private async handleRemoteWorkerCrash(
    nodeId: string,
    event: WorkerCrashEvent,
  ): Promise<void> {
    // Rev-B I7: filter `affectedGameSet` strictly to games owned by `nodeId`.
    const affectedGameSet = new Set<number>()
    for (const gid of event.affectedGameIds) {
      if (this.runtimeByGameId.get(gid)?.nodeId === nodeId) {
        affectedGameSet.add(gid)
      }
    }
    if (affectedGameSet.size === 0) {
      return
    }

    const locksToRecover = new Map<
      string,
      {
        readonly charName: string
        readonly lockToken: string
        readonly fencingEpoch: number | undefined
        readonly transitionPromise: Promise<void> | null
        readonly entry?: ActiveClientEntry | undefined
      }
    >()

    // Register crash-recovery barriers synchronously BEFORE any await (matching single-node `handleWorkerCrash`).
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
      const preCapturedGames = new Map<number, RealmGameRecord | null>()
      for (const gid of affectedGameSet) {
        preCapturedGames.set(gid, this.games.getGameById(gid))
        this.latchSandboxedCharEpochsForGame(gid)
      }
      const crashedEntries: ActiveClientEntry[] = []

      for (const [ckey, entry] of Array.from(this.clientsByKey.entries())) {
        if (entry.nodeId !== nodeId || !affectedGameSet.has(entry.gameId)) continue
        entry.disconnecting = true
        entry.lockState = 'released'
        this.clientsByKey.delete(ckey)
        const charKey = canonicalRealmKey(entry.charName)
        if (this.clientByChar.get(charKey) === entry) {
          this.clientByChar.delete(charKey)
        }
        crashedEntries.push(entry)
        registerBarrier(charKey)
        locksToRecover.set(charKey, {
          charName: entry.charName,
          lockToken: entry.lockToken,
          fencingEpoch: entry.fencingEpoch,
          transitionPromise: entry.lockTransitionPromise,
          entry,
        })
      }

      for (const [charKey, acc] of Array.from(this.acceptedJoinsByChar.entries())) {
        if (!affectedGameSet.has(acc.gameId)) continue
        acc.cancelled = true
        this.acceptedJoinsByChar.delete(charKey)
        registerBarrier(charKey)
        if (!locksToRecover.has(charKey)) {
          locksToRecover.set(charKey, {
            charName: acc.charName,
            lockToken: acc.lockToken,
            fencingEpoch: undefined,
            transitionPromise: null,
          })
        }
      }
      for (const [charKey, set] of this.inFlightJoinsByChar.entries()) {
        for (const inf of set) {
          if (affectedGameSet.has(inf.gameId)) {
            inf.cancelled = true
            registerBarrier(charKey)
          }
        }
      }

      for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
        if (pending.nodeId !== nodeId || !affectedGameSet.has(pending.gameId)) continue
        pending.consumedOrCancelled = true
        this.pendingTickets.delete(sid)
        this.sessions.revokeGameJoinToken(sid)
        const charKey = canonicalRealmKey(pending.charName)
        registerBarrier(charKey)
        if (!locksToRecover.has(charKey)) {
          locksToRecover.set(charKey, {
            charName: pending.charName,
            lockToken: pending.lockToken,
            fencingEpoch: pending.fencingEpoch,
            transitionPromise: null,
          })
        }
      }

      for (const gid of affectedGameSet) {
        this.runtimeByGameId.delete(gid)
        this.sandboxGameIds.delete(gid)
        this.confirmedSandboxGameIds.delete(gid)
        this.roomControlQueueByGameId.delete(gid)
        this.initialMaxPlayersByGameId.delete(gid)
        this.pausedGameIds.delete(gid)
        this.saveCoordinator.removeGame(gid)
        this.games.removeGame(gid)
      }
      for (const entry of crashedEntries) {
        this.emitPlayerLeftGameIfEntered(entry, preCapturedGames.get(entry.gameId) ?? null)
      }

      const nowMs = Date.now()
      for (const item of locksToRecover.values()) {
        try {
          if (item.transitionPromise !== null) {
            await item.transitionPromise.catch(() => {})
          }
          await this.saveCoordinator.waitForChar(item.charName)
          await this.verifyOrRestoreCharacterD2s(item.charName, nowMs)
          this.clearSaveSeqForCharEpoch(item.charName, item.fencingEpoch)
          await this.releaseLockByToken(item.charName, item.lockToken)
          this.clearSaveSeqForCharEpoch(item.charName, item.fencingEpoch)
        } finally {
          item.entry?.resolveRemoteUnlock?.()
          this.wakeRemoteUnlockWaiters(item.charName, item.lockToken)
        }
      }

      this.logger.error('game-manager', 'Completed remote Game Node worker crash recovery', {
        alert: 'REMOTE_WORKER_CRASH_RECOVERED',
        nodeId,
        workerId: event.workerId,
        exitCode: event.exitCode,
        affectedGameIds: Array.from(affectedGameSet),
        recoveredCount: locksToRecover.size,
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

  private cleanupNodeRuntimeAndTickets(
    nodeId: string,
    affectedGameIds: readonly number[],
  ): void {
    const affectedSet = new Set<number>(affectedGameIds)
    for (const [gid, meta] of this.runtimeByGameId.entries()) {
      if (meta.nodeId === nodeId) affectedSet.add(gid)
    }

    const preCapturedGames = new Map<number, RealmGameRecord | null>()
    for (const gid of affectedSet) {
      preCapturedGames.set(gid, this.games.getGameById(gid))
      this.latchSandboxedCharEpochsForGame(gid)
    }

    // Cancel unconsumed pending join tickets & in-flight joins (zero Game Node ever received them).
    for (const set of this.inFlightJoinsByChar.values()) {
      for (const inf of set) {
        if (inf.nodeId === nodeId || affectedSet.has(inf.gameId)) {
          inf.cancelled = true
        }
      }
    }
    for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
      if (!affectedSet.has(acc.gameId)) continue
      acc.cancelled = true
      void this.trackLockRelease(acc.releaseLockOnce())
    }
    for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
      if (pending.nodeId !== nodeId && !affectedSet.has(pending.gameId)) continue
      pending.consumedOrCancelled = true
      this.pendingTickets.delete(sid)
      this.sessions.revokeGameJoinToken(sid)
      this.clearSaveSeqForCharEpoch(pending.charName, pending.fencingEpoch)
      void this.trackLockRelease(
        this.releaseLockByToken(pending.charName, pending.lockToken).finally(() => {
          this.clearSaveSeqForCharEpoch(pending.charName, pending.fencingEpoch)
        }),
      )
    }

    // Remove active clients hosted on this node from in-memory presence/directory.
    for (const [, entry] of Array.from(this.clientsByKey.entries())) {
      if (entry.nodeId !== nodeId && !affectedSet.has(entry.gameId)) continue
      entry.disconnecting = true
      this.removeActiveClientEntry(entry, preCapturedGames.get(entry.gameId) ?? null)
    }

    // Remove all games hosted on this node from directory & runtime maps.
    for (const gid of affectedSet) {
      this.runtimeByGameId.delete(gid)
      this.sandboxGameIds.delete(gid)
      this.confirmedSandboxGameIds.delete(gid)
      this.roomControlQueueByGameId.delete(gid)
      this.initialMaxPlayersByGameId.delete(gid)
      this.pausedGameIds.delete(gid)
      this.saveCoordinator.removeGame(gid)
      this.games.removeGame(gid)
    }
  }

  private async handleReclaimedLocks(
    reclaimed: readonly ReclaimedLockEntry[],
    nowMs: number,
  ): Promise<void> {
    for (let i = 0; i < reclaimed.length; i++) {
      const item = reclaimed[i]!
      const charKey = canonicalRealmKey(item.charName)
      this.clearSaveSeqForCharEpoch(item.charName, item.previousEpoch)

      // Clean any lingering in-memory client entry matching this reclaimed lock.
      const active = this.clientByChar.get(charKey)
      if (active !== undefined && active.lockToken === item.lockToken) {
        const preCapturedGame = this.games.getGameById(active.gameId)
        this.games.removePlayer(active.gameId, active.charName)
        active.disconnecting = true
        active.lockState = 'released'
        this.removeActiveClientEntry(active, preCapturedGame)
        active.resolveRemoteUnlock?.()
      }

      await this.saveCoordinator.waitForChar(item.charName)
      this.clearSaveSeqForCharEpoch(item.charName, item.previousEpoch)
      const check = await this.verifyOrRestoreCharacterD2s(item.charName, nowMs)
      if (!check.d2sValid && check.restoredBackupId !== undefined) {
        this.logger.error('game-manager', 'Restored corrupt .d2s from backup after cluster lock reclaim', {
          alert: 'CORRUPT_SAVE_RESTORED',
          charName: item.charName,
          nodeId: item.nodeId,
          restoredBackupId: check.restoredBackupId,
        })
      }
      if (item.handedOffToAdmin) {
        await this.notifyAdminHoldIfHandedOff(item.charName)
      }
      this.wakeRemoteUnlockWaiters(item.charName, item.lockToken)
    }
  }

  /**
   * Handles a Game Node heartbeat timeout / offline transition (Audit C4):
   * - Cleans room directory, unconsumed pending tickets, and in-memory presence.
   * - Reclaims ONLY locks whose `lease_expires_at <= nowMs` (NEVER `ignoreLeaseExpiry: true`!).
   * - Unexpired locks remain protected until `runMaintenanceSweep` reclaims them after lease expiry.
   */
  async handleNodeOffline(
    nodeId: string,
    affectedGameIds: readonly number[],
  ): Promise<void> {
    this.cleanupNodeRuntimeAndTickets(nodeId, affectedGameIds)
    const nowMs = Date.now()
    if (this.storage.locks.forceReclaimExpiredOrNodeLocks !== undefined) {
      const reclaimed = await this.storage.locks.forceReclaimExpiredOrNodeLocks({
        nodeId,
        expiredBeforeMs: nowMs,
        nowMs,
      })
      if (reclaimed.length > 0) {
        await this.handleReclaimedLocks(reclaimed, nowMs)
      }
    }
    this.logger.warn('game-manager', 'Handled offline game node (lease-bounded reclamation)', {
      nodeId,
      affectedGameIds,
    })
  }

  /**
   * Handles a verified Game Node reboot with a distinct `nodeBootId` (Audit C4):
   * Because a new `nodeBootId` proves the previous process is dead, immediately reclaims ALL
   * locks held by `nodeId` (`ignoreLeaseExpiry: true`), bumping `fencing_epoch` and handing off
   * any `pendingAdminHold` in-place to `admin_maintenance`.
   */
  async handleNodeRebooted(
    nodeId: string,
    prevGameIds: readonly number[],
  ): Promise<void> {
    this.cleanupNodeRuntimeAndTickets(nodeId, prevGameIds)
    const nowMs = Date.now()
    if (this.storage.locks.forceReclaimExpiredOrNodeLocks !== undefined) {
      const reclaimed = await this.storage.locks.forceReclaimExpiredOrNodeLocks({
        nodeId,
        ignoreLeaseExpiry: true,
        nowMs,
      })
      if (reclaimed.length > 0) {
        await this.handleReclaimedLocks(reclaimed, nowMs)
      }
      this.logger.warn('game-manager', 'Reclaimed locks immediately after verified Game Node reboot', {
        nodeId,
        prevGameIds,
        reclaimedCount: reclaimed.length,
      })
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
    this.clearGraceState(entry)
    entry.disconnecting = true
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
    const preCapturedGame = this.games.getGameById(gameId)
    this.games.removePlayer(gameId, charName)
    entry.disconnecting = true
    const charKey = canonicalRealmKey(charName)
    if (this.clientByChar.get(charKey) === entry) {
      this.clientByChar.delete(charKey)
    }
    this.removeActiveClientEntry(entry, preCapturedGame)
    void this.releaseClientLockOnce(entry)
    const closeReason = this.closingReasonByGameId.get(gameId) ?? 'Disconnected from game'
    entry.sink.close(1000, closeReason, true)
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
        const savePromise = this.saveCoordinator.enqueueSave({
          gameId: payload.gameId,
          charName: payload.charName,
          accountName: payload.accountName,
          d2sBytes: payload.d2sBytes,
          reason: payload.reason,
        })
        const closingSaves = this.closingSavePromisesByGameId.get(payload.gameId)
        if (closingSaves !== undefined) {
          closingSaves.push(savePromise)
        }
        void savePromise.catch(() => {})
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
          const wasEntered = entry.entered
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
          if (!wasEntered) {
            this.emitPlayerEnteredGame(entry, this.games.getGameById(payload.gameId))
          }
          if (entry.lockState === 'pending') {
            const transitionTask = this.storage.locks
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
                if (entry.lockTransitionPromise === transitionTask) {
                  entry.lockTransitionPromise = null
                }
              })
              .catch((err: unknown) => {
                if (entry.lockTransitionPromise === transitionTask) {
                  entry.lockTransitionPromise = null
                }
                if (entry.lockState === 'released' || entry.disconnecting) {
                  this.clearGraceState(entry)
                  return
                }
                this.logger.error('game-manager', 'Failed to transition character lock to ingame; kicking client', {
                  gameId: payload.gameId,
                  workerId,
                  charName: entry.charName,
                  error: err instanceof Error ? err.message : String(err),
                })
                this.clearGraceState(entry)
                entry.socketClosed = true
                entry.disconnecting = true
                entry.sink.close(1011, 'Character lock transition failed', false)
                const sched = this.scheduler
                if (sched !== null) {
                  void sched
                    .kickClient(payload.gameId, entry.clientId)
                    .then((kicked) => {
                      if (
                        !kicked &&
                        this.clientsByKey.get(makeClientKey(payload.gameId, entry.clientId)) === entry
                      ) {
                        const preCapturedGame = this.games.getGameById(payload.gameId)
                        this.games.removePlayer(payload.gameId, entry.charName)
                        this.removeActiveClientEntry(entry, preCapturedGame)
                        void this.releaseClientLockOnce(entry)
                      }
                    })
                    .catch(() => {
                      const gameGone =
                        !this.runtimeByGameId.has(payload.gameId) ||
                        sched.getWorkerIdForGame(payload.gameId) === undefined
                      if (
                        gameGone &&
                        this.clientsByKey.get(makeClientKey(payload.gameId, entry.clientId)) === entry
                      ) {
                        const preCapturedGame = this.games.getGameById(payload.gameId)
                        this.games.removePlayer(payload.gameId, entry.charName)
                        this.removeActiveClientEntry(entry, preCapturedGame)
                        void this.releaseClientLockOnce(entry)
                      }
                    })
                } else {
                  const preCapturedGame = this.games.getGameById(payload.gameId)
                  this.games.removePlayer(payload.gameId, entry.charName)
                  this.removeActiveClientEntry(entry, preCapturedGame)
                  void this.releaseClientLockOnce(entry)
                }
              })
            entry.lockTransitionPromise = transitionTask
          }
        }
        break
      }
      case 'leave_game': {
        const byChar = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        const entry =
          this.clientsByKey.get(makeClientKey(payload.gameId, payload.info.clientId)) ??
          (byChar !== undefined && byChar.gameId === payload.gameId ? byChar : undefined)
        const preCapturedGame = this.games.getGameById(payload.gameId)
        const removeName = entry?.charName ?? payload.info.charName
        this.games.removePlayer(payload.gameId, removeName)
        if (entry !== undefined) {
          this.clearGraceState(entry)
          entry.disconnecting = true
          if (entry.logonTimer !== null) {
            clearTimeout(entry.logonTimer)
            entry.logonTimer = null
          }
          this.emitPlayerLeftGameIfEntered(entry, preCapturedGame)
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
    const preCapturedGame = this.games.getGameById(gameId)
    this.runtimeByGameId.delete(gameId)
    this.sandboxGameIds.delete(gameId)
    this.confirmedSandboxGameIds.delete(gameId)
    this.roomControlQueueByGameId.delete(gameId)
    this.initialMaxPlayersByGameId.delete(gameId)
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
    const closeReason = this.closingReasonByGameId.get(gameId) ?? 'Game closed'
    for (const [, entry] of Array.from(this.clientsByKey.entries())) {
      if (entry.gameId !== gameId) continue
      entry.disconnecting = true
      this.removeActiveClientEntry(entry, preCapturedGame)
      void this.releaseClientLockOnce(entry)
      entry.sink.close(1000, closeReason, true)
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
      // Capture game metadata BEFORE removing games so presence leave notices preserve hasPassword.
      const preCapturedGames = new Map<number, RealmGameRecord | null>()
      for (const gid of affectedGameSet) {
        preCapturedGames.set(gid, this.games.getGameById(gid))
      }
      const crashedEntries: ActiveClientEntry[] = []

      // 1. Close all bound /ws/game sockets with 1011, mark lockState released synchronously, and clear maps.
      for (const [ckey, entry] of Array.from(this.clientsByKey.entries())) {
        if (entry.workerId !== event.workerId && !affectedGameSet.has(entry.gameId)) continue
        if (entry.logonTimer !== null) {
          clearTimeout(entry.logonTimer)
          entry.logonTimer = null
        }
        this.clearGraceState(entry)
        entry.disconnecting = true
        entry.cancelledBeforeAttach = true
        // Prevent any in-flight releaseClientLockOnce from deleting the lock before backup restore.
        entry.lockState = 'released'
        this.clientsByKey.delete(ckey)
        const charKey = canonicalRealmKey(entry.charName)
        if (this.clientByChar.get(charKey) === entry) {
          this.clientByChar.delete(charKey)
        }
        crashedEntries.push(entry)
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
        this.confirmedSandboxGameIds.delete(gid)
        this.roomControlQueueByGameId.delete(gid)
        this.initialMaxPlayersByGameId.delete(gid)
        this.pausedGameIds.delete(gid)
        this.saveCoordinator.removeGame(gid)
        this.games.removeGame(gid)
      }
      for (const entry of crashedEntries) {
        this.emitPlayerLeftGameIfEntered(entry, preCapturedGames.get(entry.gameId) ?? null)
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

    // Audit C4: reclaim cluster locks strictly AFTER their lease expires (including offline nodes).
    if (
      this.controlHub !== null &&
      this.storage.locks.forceReclaimExpiredOrNodeLocks !== undefined
    ) {
      try {
        const reclaimed = await this.storage.locks.forceReclaimExpiredOrNodeLocks({
          expiredBeforeMs: nowMs,
          nowMs,
        })
        if (reclaimed.length > 0) {
          await this.handleReclaimedLocks(reclaimed, nowMs)
        }
      } catch (err) {
        this.logger.warn('game-manager', 'Failed sweeping expired cluster character leases', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    let periodicSaveGames = 0
    if (!this.shuttingDown && (this.controlHub !== null || this.scheduler !== null)) {
      const due = this.saveCoordinator.getGamesDueForPeriodicSave(nowMs, (gid) => {
        if (this.sandboxGameIds.has(gid) || this.closingGameIds.has(gid)) return false
        const g = this.games.getGameById(gid)
        return g !== null && g.players.length > 0
      })
      for (const gid of due) {
        this.saveCoordinator.recordSaveActivity(gid, nowMs)
        periodicSaveGames++
        const remoteNodeId = this.getRemoteNodeIdForGame(gid)
        if (this.controlHub !== null && remoteNodeId !== undefined) {
          void this.controlHub.saveAllPlayersOnNode(gid).catch((err: unknown) => {
            this.logger.warn('game-manager', 'Periodic remote saveAllPlayers failed', {
              nodeId: remoteNodeId,
              gameId: gid,
              error: err instanceof Error ? err.message : String(err),
            })
          })
        } else if (this.scheduler !== null) {
          void this.scheduler.saveAllPlayers(gid).catch((err: unknown) => {
            this.logger.warn('game-manager', 'Periodic saveAllPlayers failed', {
              gameId: gid,
              error: err instanceof Error ? err.message : String(err),
            })
          })
        }
      }
    }

    return {
      expiredPendingTickets,
      prunedSessions: pruned.sessions,
      periodicSaveGames,
    }
  }

  /** Ends every active game across all shards (triggering final saves + S2C B0/06 + LeaveGame/CloseGame). */
  async shutdownAllGames(timeoutMs?: number): Promise<void> {
    this.shuttingDown = true
    const deadlineMs = timeoutMs !== undefined ? Date.now() + Math.max(0, timeoutMs) : undefined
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
      this.clearGraceState(entry)
      entry.disconnecting = true
      if (!entry.attachedToWorker) {
        entry.cancelledBeforeAttach = true
      }
    }
    for (const ic of this.inFlightCreateByGameId.values()) {
      ic.cancelled = true
    }
    if (this.controlHub !== null) {
      const remoteGameIds = Array.from(this.runtimeByGameId.entries())
        .filter(([, meta]) => meta.nodeId !== undefined)
        .map(([gid]) => gid)
      if (remoteGameIds.length > 0) {
        const endBudgetMs =
          deadlineMs !== undefined ? Math.max(200, deadlineMs - Date.now()) : undefined
        await Promise.allSettled(
          remoteGameIds.map(async (gid) => {
            try {
              const res = await this.controlHub!.endGameOnNode(gid, 'shutdown', endBudgetMs)
              if (!res.closed) {
                this.unendedRemoteGameIds.add(gid)
              }
            } catch {
              this.unendedRemoteGameIds.add(gid)
            }
          }),
        )
      }
    }
    if (this.scheduler !== null) {
      await this.scheduler.endAllGames()
    }
    if (this.inFlightCloseByGameId.size > 0) {
      const pendingCloses = Promise.allSettled(Array.from(this.inFlightCloseByGameId.values()))
      if (deadlineMs !== undefined) {
        await this.awaitBounded(pendingCloses, deadlineMs)
      } else {
        await pendingCloses
      }
    }
    if (this.inFlightCreateByGameId.size > 0) {
      const pendingCreates = Promise.allSettled(
        Array.from(this.inFlightCreateByGameId.values()).map((c) => c.done),
      )
      if (deadlineMs !== undefined) {
        await this.awaitBounded(pendingCreates, deadlineMs)
      } else {
        await pendingCreates
      }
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

    // Close lingering active client sockets; release locks ONLY for chars with no in-flight save
    // and (for remote games) only when the remote game was cleanly ended (Rev-B M6).
    const nowMs = Date.now()
    for (const entry of Array.from(this.clientsByKey.values())) {
      if (entry.logonTimer !== null) {
        clearTimeout(entry.logonTimer)
        entry.logonTimer = null
      }
      this.clearGraceState(entry)
      entry.disconnecting = true
      entry.sink.close(1001, 'Server shutting down', false)
      if (this.saveCoordinator.hasInFlightForChar(entry.charName)) {
        this.logger.warn(
          'game-manager',
          'Preserving character lock on shutdown due to un-drained save (next boot will recover)',
          { charName: entry.charName, gameId: entry.gameId },
        )
        continue
      }
      if (
        entry.nodeId !== undefined &&
        (this.unendedRemoteGameIds.has(entry.gameId) ||
          (this.controlHub?.getNodeStatus(entry.nodeId)?.state === 'offline' &&
            entry.leaseExpiresAt !== undefined &&
            entry.leaseExpiresAt > nowMs))
      ) {
        this.logger.warn(
          'game-manager',
          'Preserving remote character lock on shutdown because game did not end cleanly (next boot will recover)',
          { charName: entry.charName, gameId: entry.gameId, nodeId: entry.nodeId },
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
      const sweepNowMs = Date.now()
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
        if (
          lock.nodeId !== undefined &&
          ((lock.gameId !== undefined && this.unendedRemoteGameIds.has(lock.gameId)) ||
            (this.controlHub?.getNodeStatus(lock.nodeId)?.state === 'offline' &&
              lock.leaseExpiresAt !== undefined &&
              lock.leaseExpiresAt > sweepNowMs))
        ) {
          this.logger.warn(
            'game-manager',
            'Preserving persisted remote lock on shutdown because game did not end cleanly (next boot will recover)',
            { charName: lock.charName, gameId: lock.gameId, nodeId: lock.nodeId },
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
    const remoteWorkers =
      this.controlHub !== null ? this.controlHub.getAggregatedWorkers() : []
    if (this.controlHub === null && this.scheduler !== null) {
      for (const s of this.scheduler.getWorkerStats()) {
        statsByWorker.set(s.workerId, s)
      }
    }
    const records = this.games.listGameRecords()
    return records.map((rec) => {
      const meta = this.runtimeByGameId.get(rec.gameId)
      const workerId = meta?.workerId ?? rec.workerId ?? 0
      const nodeId = meta?.nodeId ?? this.controlHub?.getNodeIdForGame(rec.gameId)
      const nodeSnap =
        nodeId !== undefined && this.controlHub !== null
          ? this.controlHub.getNodeStatus(nodeId)
          : null
      const region = meta?.region ?? nodeSnap?.region
      const wStats =
        nodeId !== undefined
          ? remoteWorkers.find((w) => w.games.some((g) => g.gameId === rec.gameId))
          : statsByWorker.get(workerId)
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
        ...(nodeId !== undefined ? { nodeId } : {}),
        ...(region !== undefined ? { region } : {}),
        hasFullDrlg: meta?.hasFullDrlg ?? false,
        tickAvgMs: wStats?.histogram.avgMs ?? nodeSnap?.tickAvgMs ?? 0,
        tickP99Ms: wStats?.histogram.p99Ms ?? nodeSnap?.tickP99Ms ?? 0,
        sandbox: this.sandboxGameIds.has(rec.gameId) || gStats?.sandbox === true,
        paused: this.pausedGameIds.has(rec.gameId) || gStats?.paused === true,
        locked: rec.locked,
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
    const remoteNodeId = meta?.nodeId ?? this.controlHub?.getNodeIdForGame(gameId)
    const isRemote = this.controlHub !== null && remoteNodeId !== undefined

    let wStats: WorkerStatsSnapshot | undefined
    if (isRemote) {
      await this.controlHub!.refreshAllNodeStats(1_500).catch(() => {})
      wStats = this.controlHub!
        .getAggregatedWorkers()
        .find((s) => s.games.some((g) => g.gameId === gameId))
    } else if (this.scheduler !== null) {
      const allStats = await this.scheduler.refreshWorkerStats(1_500, workerId)
      wStats = allStats.find((s) => s.workerId === workerId)
    }
    const gStats = wStats?.games.find((g) => g.gameId === gameId)
    const nodeSnap = isRemote ? this.controlHub!.getNodeStatus(remoteNodeId) : null
    const region = meta?.region ?? nodeSnap?.region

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
        inGrace: c.inGrace,
        disconnectedAt: c.disconnectedAt,
      })
    }

    let pendingCount = 0
    for (const p of this.pendingTickets.values()) {
      if (p.gameId === gameId && !p.consumedOrCancelled) pendingCount++
    }

    const initialMaxPlayers = this.initialMaxPlayersByGameId.get(gameId) ?? rec.maxPlayers
    const fallbackControls: RoomControlSnapshot = {
      sandbox: this.sandboxGameIds.has(gameId) || gStats?.sandbox === true,
      sandboxEnabledAtMs: null,
      paused: this.pausedGameIds.has(gameId) || gStats?.paused === true,
      locked: rec.locked,
      maxPlayers: rec.maxPlayers,
      initialMaxPlayers,
      slowMo: gStats?.slowMo === true,
      keepEmptyAlive: false,
      emptyExtendedUntilMs: null,
      active: {},
      supportedControlIds: [],
    }
    let controls = fallbackControls
    let controlsFromWorker = false
    if (isRemote) {
      try {
        controls = await this.controlHub!.getRoomControlsOnNode(gameId)
        controlsFromWorker = true
      } catch {
        controls = fallbackControls
      }
    } else if (this.scheduler !== null) {
      try {
        controls = await this.scheduler.getRoomControls(gameId)
        controlsFromWorker = true
      } catch {
        controls = fallbackControls
      }
    }
    if (controlsFromWorker) {
      this.handleWorkerRoomControlState(
        gameId,
        controls.paused,
        controls.sandbox,
        controls.locked,
        controls.maxPlayers,
        controls.slowMo,
      )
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
      maxPlayers: controls.maxPlayers,
      playerCount: rec.players.length,
      pendingCount,
      uptimeSec: Math.max(0, Math.floor((Date.now() - rec.createdAt) / 1000)),
      workerId,
      threadId: meta?.threadId ?? wStats?.threadId ?? 0,
      ...(remoteNodeId !== undefined ? { nodeId: remoteNodeId } : {}),
      ...(region !== undefined ? { region } : {}),
      hasFullDrlg: meta?.hasFullDrlg ?? gStats?.hasFullDrlg ?? false,
      tickAvgMs: wStats?.histogram.avgMs ?? nodeSnap?.tickAvgMs ?? 0,
      tickP99Ms: wStats?.histogram.p99Ms ?? nodeSnap?.tickP99Ms ?? 0,
      sandbox: controls.sandbox,
      paused: controls.paused,
      locked: controls.locked,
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
      const nodeId = c.nodeId ?? meta?.nodeId
      const region =
        meta?.region ??
        (nodeId !== undefined ? this.controlHub?.getNodeRegion(nodeId) : undefined)
      out.push({
        gameId: c.gameId,
        gameName: meta?.name ?? '',
        workerId: c.workerId,
        ...(nodeId !== undefined ? { nodeId } : {}),
        ...(region !== undefined ? { region } : {}),
        clientId: c.clientId,
        charName: c.charName,
        accountName: c.accountName,
        charClass: c.charClass,
        level: c.level,
        areaId: c.areaId,
        rttMs: c.rttMs,
        entered: c.entered,
        connectedAt: c.connectedAt,
        inGrace: c.inGrace,
        disconnectedAt: c.disconnectedAt,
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

      const wasInGrace = entry.inGrace || entry.graceTimer !== null
      let incrementedKickCount = false
      if (wasInGrace) {
        this.clearGraceState(entry)
        entry.socketClosed = true
        entry.disconnecting = true
        entry.sink.close(1000, reason, false)
      } else {
        entry.kickInProgressCount += 1
        incrementedKickCount = true
      }

      if (entry.nodeId !== undefined && this.controlHub !== null) {
        try {
          const kicked = await this.controlHub.kickClientOnNode(
            entry.gameId,
            entry.clientId,
            reason,
          )
          entry.disconnecting = true
          if (kicked) {
            // Wait for Game Node to drain its final save and invoke `client_left_unlock`.
            await this.awaitRemoteUnlock(entry, Math.min(10_000, this.leaseTtlMs))
            await this.saveCoordinator.waitForChar(entry.charName)
            if (entry.lockReleasePromise !== null) {
              await entry.lockReleasePromise
            }
            return true
          }
          const nodeSnap = this.controlHub.getNodeStatus(entry.nodeId)
          const nodeLive =
            nodeSnap !== null &&
            nodeSnap.state !== 'offline' &&
            this.runtimeByGameId.has(entry.gameId)
          if (!nodeLive) {
            // Rev-B C1 / Audit C4: never unlock early when node went offline or runtime vanished concurrently.
            this.logger.warn(
              'game-manager',
              'Game Node offline or game removed when kickClientOnNode returned false; preserving lock until lease expiry or reboot',
              {
                nodeId: entry.nodeId,
                gameId: entry.gameId,
                charName: entry.charName,
              },
            )
            return true
          }
          // Node reported client already gone; safely wait for in-flight saves & release lock.
          await this.saveCoordinator.waitForChar(entry.charName)
          const preCapturedGame = this.games.getGameById(entry.gameId)
          this.games.removePlayer(entry.gameId, entry.charName)
          this.removeActiveClientEntry(entry, preCapturedGame)
          await this.releaseClientLockOnce(entry)
          return true
        } catch (err) {
          const nodeSnap = this.controlHub.getNodeStatus(entry.nodeId)
          const nodeOffline =
            nodeSnap === null ||
            nodeSnap.state === 'offline' ||
            !this.runtimeByGameId.has(entry.gameId) ||
            (err instanceof RealmDomainError && err.httpStatus === 503)
          if (!nodeOffline) {
            this.logger.error(
              'game-manager',
              'kickClientOnNode RPC failed on live Game Node; keeping lock intact',
              {
                nodeId: entry.nodeId,
                gameId: entry.gameId,
                clientId: entry.clientId,
                charName: entry.charName,
                error: err instanceof Error ? err.message : String(err),
              },
            )
            throw err
          }
          // Audit C4: node died/disconnected mid-kick. NEVER unlock early before lease expiry!
          // Leave lock intact so `pendingAdminHold` hands off cleanly upon lease expiry or node reboot.
          entry.disconnecting = true
          this.logger.warn(
            'game-manager',
            'Game Node went offline during kickPlayer; preserving lock until lease expiry or reboot',
            {
              nodeId: entry.nodeId,
              gameId: entry.gameId,
              charName: entry.charName,
            },
          )
          return true
        } finally {
          if (incrementedKickCount) {
            entry.kickInProgressCount = Math.max(0, entry.kickInProgressCount - 1)
          }
        }
      } else if (this.scheduler !== null) {
        try {
          await this.scheduler.kickClient(entry.gameId, entry.clientId)
          entry.disconnecting = true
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
          entry.disconnecting = true
          // Worker/game is confirmed gone: wait for crash recovery (if any) or existing release.
          await this.scheduler.waitForCrashRecoveries()
          if (entry.lockReleasePromise !== null) {
            await entry.lockReleasePromise
          } else {
            await this.releaseClientLockOnce(entry)
          }
          return true
        } finally {
          if (incrementedKickCount) {
            entry.kickInProgressCount = Math.max(0, entry.kickInProgressCount - 1)
          }
        }
      } else {
        entry.disconnecting = true
        if (incrementedKickCount) {
          entry.kickInProgressCount = Math.max(0, entry.kickInProgressCount - 1)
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

        // The hold can be handed off before `kickPlayer` settles: on a cluster room the node may
        // release the lock through the `renew_leases` ADMIN_HOLD answer while the `kick_client`
        // RPC is still delayed or lost. The handoff only happens after the final save drained and
        // re-keys the lock to `adminHoldToken`, so nothing the still-running kick does afterwards
        // (it only knows the previous lock token) can release it. Take whichever settles first.
        const kickPromise = this.kickPlayer(canonicalName, reason)
        kickPromise.catch(() => {})
        const first = await raceDeadline(
          Promise.race([
            kickPromise.then((kickedNow) => ({ kind: 'kick' as const, kicked: kickedNow })),
            holdPromise.then((heldLock) => ({ kind: 'hold' as const, lock: heldLock })),
          ]),
        )
        if (first.kind === 'hold') {
          kickPromise.catch((err: unknown) => {
            this.logger.warn(
              'game-manager',
              'kickPlayer failed after the admin maintenance hold was already handed off',
              {
                charName: canonicalName,
                error: err instanceof Error ? err.message : String(err),
              },
            )
          })
          return { acquired: true, kicked: true, lock: first.lock }
        }
        const kicked = first.kicked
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

  /** Returns the authoritative room-control snapshot from the hosting worker shard or Game Node. */
  async getRoomControls(gameId: number): Promise<RoomControlSnapshot> {
    if (this.closingGameIds.has(gameId)) {
      throw new RealmDomainError('BAD_REQUEST', `Room ${gameId} is closing`, 409, {
        apiCode: 'ROOM_CLOSING',
      })
    }
    const remoteNodeId = this.getRemoteNodeIdForGame(gameId)
    const isRemote = this.controlHub !== null && remoteNodeId !== undefined
    if (!this.runtimeByGameId.has(gameId) || (!isRemote && this.scheduler === null)) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Room ${gameId} not found`, 404)
    }
    const snap = isRemote
      ? await this.controlHub!.getRoomControlsOnNode(gameId)
      : await this.scheduler!.getRoomControls(gameId)
    this.handleWorkerRoomControlState(
      gameId,
      snap.paused,
      snap.sandbox,
      snap.locked,
      snap.maxPlayers,
      snap.slowMo,
    )
    return snap
  }

  /**
   * Executes a modular room-control command (`set_sandbox` | `execute` | `cancel` | `reset_all`).
   * Serializes execution per `gameId` to eliminate concurrent sandbox/reset TOCTOU races,
   * pre-latches `sandboxGameIds` BEFORE dispatching any sandbox-enabling RPC to eliminate any
   * race window where an in-flight `save_char` or `update_ladder` could slip through to disk,
   * and tracks monotonic `confirmedSandboxGameIds` so error-path rollback can NEVER clear
   * Sandbox Mode once confirmed latched ON.
   */
  async executeRoomControl(
    gameId: number,
    command: RoomControlCommand,
  ): Promise<RoomControlExecuteResult> {
    const prev = this.roomControlQueueByGameId.get(gameId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((res) => {
      release = res
    })
    const tail = prev.then(
      () => current,
      () => current,
    )
    this.roomControlQueueByGameId.set(gameId, tail)
    await prev
    try {
      return await this.executeRoomControlSerialized(gameId, command)
    } finally {
      release()
      if (this.roomControlQueueByGameId.get(gameId) === tail) {
        this.roomControlQueueByGameId.delete(gameId)
      }
    }
  }

  private async executeRoomControlSerialized(
    gameId: number,
    command: RoomControlCommand,
  ): Promise<RoomControlExecuteResult> {
    if (this.closingGameIds.has(gameId)) {
      throw new RealmDomainError('BAD_REQUEST', `Room ${gameId} is closing`, 409, {
        apiCode: 'ROOM_CLOSING',
      })
    }
    const remoteNodeId = this.getRemoteNodeIdForGame(gameId)
    const isRemote = this.controlHub !== null && remoteNodeId !== undefined
    if (!this.runtimeByGameId.has(gameId) || (!isRemote && this.scheduler === null)) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Room ${gameId} not found`, 404)
    }
    const wasConfirmedSandbox = this.confirmedSandboxGameIds.has(gameId)
    const wasAlreadySandbox = wasConfirmedSandbox || this.sandboxGameIds.has(gameId)

    // Atomic non-sandbox RBAC precondition inside the serialized per-room critical section.
    if (command.action !== 'set_sandbox' && command.requireNonSandbox === true) {
      const trimmedId =
        command.action === 'reset_all' ? 'ctrl_reset_all' : command.controlId.trim()
      const isReset = command.action === 'reset_all' || trimmedId === 'ctrl_reset_all'
      if (isReset) {
        if (wasAlreadySandbox) {
          throw new RoomControlError(
            'INSUFFICIENT_PERMISSION',
            'Sandbox control permission (rooms:control_sandbox) is required to reset a sandboxed room.',
            403,
            { requiredPermission: 'rooms:control_sandbox', controlId: 'ctrl_reset_all' },
          )
        }
      } else if (
        (command.action === 'execute' && command.enableSandbox === true) ||
        getRoomControlSpec(trimmedId)?.requiresSandbox === true
      ) {
        throw new RoomControlError(
          'INSUFFICIENT_PERMISSION',
          `Sandbox control permission (rooms:control_sandbox) is required for '${trimmedId}'.`,
          403,
          { requiredPermission: 'rooms:control_sandbox', controlId: trimmedId },
        )
      }
    }

    const specForLatch =
      command.action === 'execute' ? getRoomControlSpec(command.controlId.trim()) : undefined
    const mayEnableSandbox =
      (command.action === 'set_sandbox' && command.enabled) ||
      (command.action === 'execute' &&
        command.enableSandbox === true &&
        specForLatch?.requiresSandbox !== false)
    if (mayEnableSandbox) {
      this.sandboxGameIds.add(gameId)
    }
    try {
      const res = isRemote
        ? await this.controlHub!.executeRoomControlOnNode(gameId, command)
        : await this.scheduler!.executeRoomControl(gameId, command)
      if (!res.snapshot.sandbox && mayEnableSandbox && !this.confirmedSandboxGameIds.has(gameId)) {
        this.sandboxGameIds.delete(gameId)
      }
      this.handleWorkerRoomControlState(
        gameId,
        res.snapshot.paused,
        res.snapshot.sandbox,
        res.snapshot.locked,
        res.snapshot.maxPlayers,
        res.snapshot.slowMo,
      )
      return res
    } catch (err) {
      const isCleanRejection =
        err instanceof RoomControlError ||
        (err instanceof RealmDomainError && err.code === 'BAD_REQUEST')
      if (
        !wasAlreadySandbox &&
        !this.confirmedSandboxGameIds.has(gameId) &&
        mayEnableSandbox &&
        isCleanRejection
      ) {
        this.sandboxGameIds.delete(gameId)
      }
      throw err
    }
  }

  /**
   * Atomically force-closes an active room:
   * 1. Latches `closingGameIds` synchronously and cancels all in-flight/accepted/pending/attaching joins.
   * 2. Optionally broadcasts a pre-close `S2C 0x26` notice before disconnecting clients.
   * 3. Invokes kernel `endGame` (saving dirty normal-room characters while respecting sandbox isolation).
   * 4. Awaits all enqueued saves and character lock releases (respecting C6 during shutdown) before returning.
   */
  async forceCloseRoom(
    gameId: number,
    opts?: AdminForceCloseRoomOptions,
  ): Promise<AdminForceCloseRoomResult> {
    if (this.inFlightCloseByGameId.has(gameId)) {
      throw new RealmDomainError('BAD_REQUEST', `Room ${gameId} is already closing`, 409, {
        apiCode: 'ROOM_CLOSING',
      })
    }
    const runtime = this.runtimeByGameId.get(gameId)
    const dir = this.games.getGameById(gameId)
    if (runtime === undefined && dir === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Room ${gameId} not found`, 404)
    }

    const reason =
      opts?.reason !== undefined && opts.reason.trim().length > 0
        ? opts.reason.trim()
        : 'Closed by administrator'
    const roomName = runtime?.name ?? dir?.name ?? ''
    const isSandbox = this.sandboxGameIds.has(gameId)

    // Synchronously latch closing state and cancel any in-flight create or pre-attach joins BEFORE yielding.
    this.closingGameIds.add(gameId)
    this.closingReasonByGameId.set(gameId, reason)
    const savePromises: Promise<SaveExecutionResult>[] = []
    this.closingSavePromisesByGameId.set(gameId, savePromises)
    const inFlightCreate = this.inFlightCreateByGameId.get(gameId)
    if (inFlightCreate !== undefined) {
      inFlightCreate.cancelled = true
    }

    const cancelledJoinPromises: Promise<unknown>[] = []
    let cancelledPendingJoins = 0
    const cancelledAttachEntries: ActiveClientEntry[] = []

    try {
      for (const set of this.inFlightJoinsByChar.values()) {
        for (const inf of set) {
          if (inf.gameId !== gameId || inf.cancelled) continue
          inf.cancelled = true
          cancelledJoinPromises.push(inf.done)
          cancelledPendingJoins++
        }
      }
      for (const acc of Array.from(this.acceptedJoinsByChar.values())) {
        if (acc.gameId !== gameId || acc.cancelled) continue
        acc.cancelled = true
        cancelledJoinPromises.push(acc.releaseLockOnce())
        cancelledPendingJoins++
      }
      for (const [sid, pending] of Array.from(this.pendingTickets.entries())) {
        if (pending.gameId !== gameId || pending.consumedOrCancelled) continue
        pending.consumedOrCancelled = true
        this.pendingTickets.delete(sid)
        this.sessions.revokeGameJoinToken(sid)
        cancelledJoinPromises.push(
          this.trackLockRelease(this.releaseLockByToken(pending.charName, pending.lockToken)),
        )
        cancelledPendingJoins++
      }
      // Capture mid-attach entries BEFORE awaiting any attachPromise so Step 5 awaits their locks,
      // and immediately evict any grace-suspended clients so their grace timers cannot race with
      // forceCloseRoom and late resume attempts immediately get 4008 RESUME_EXPIRED.
      for (const c of this.clientsByKey.values()) {
        if (c.gameId !== gameId) continue
        if (!c.attachedToWorker) {
          c.cancelledBeforeAttach = true
          cancelledAttachEntries.push(c)
        } else if (c.inGrace || c.graceTimer !== null) {
          this.clearGraceState(c)
          c.socketClosed = true
          c.disconnecting = true
          c.sink.close(1000, reason, false)
        }
      }
      cancelledPendingJoins += cancelledAttachEntries.length
    } catch (syncErr) {
      this.closingGameIds.delete(gameId)
      this.closingReasonByGameId.delete(gameId)
      this.closingSavePromisesByGameId.delete(gameId)
      throw syncErr
    }

    let closePromise!: Promise<AdminForceCloseRoomResult>
    closePromise = Promise.resolve().then(async (): Promise<AdminForceCloseRoomResult> => {
      try {
        // Fast path when racing with an in-flight createGame that has not yet populated runtimeByGameId:
        // zero clients/tickets can exist yet; mark create cancelled, remove directory metadata immediately,
        // and tear down worker game if already assigned (otherwise createGame rolls back on resolution).
        if (inFlightCreate !== undefined && !this.runtimeByGameId.has(gameId)) {
          this.games.removeGame(gameId)
          this.sandboxGameIds.delete(gameId)
          this.confirmedSandboxGameIds.delete(gameId)
          this.roomControlQueueByGameId.delete(gameId)
          this.initialMaxPlayersByGameId.delete(gameId)
          this.pausedGameIds.delete(gameId)
          this.saveCoordinator.removeGame(gameId)
          const saveReason: RealmSaveReason = opts?.saveReason ?? 'admin_close'
          const remoteNodeId = this.getRemoteNodeIdForGame(gameId)
          if (this.controlHub !== null && remoteNodeId !== undefined) {
            await this.controlHub
              .endGameOnNode(gameId, saveReason)
              .catch(() => ({ closed: false, drainedSaves: 0 }))
          } else if (
            this.scheduler !== null &&
            this.scheduler.getWorkerIdForGame(gameId) !== undefined
          ) {
            await this.scheduler.endGame(gameId, saveReason).catch(() => false)
          }
          if (cancelledJoinPromises.length > 0) {
            await Promise.allSettled(cancelledJoinPromises)
          }
          this.logger.info('game-manager', 'Force-closed room during in-flight creation', {
            gameId,
            roomName,
            reason,
            cancelledPendingJoins,
          })
          return {
            gameId,
            roomName,
            closed: true,
            sandbox: isSandbox,
            reason,
            kickedPlayers: 0,
            savedPlayers: 0,
            saveFailures: 0,
            cancelledPendingJoins,
            broadcastSent: false,
            broadcastRecipients: 0,
          }
        }

        if (cancelledAttachEntries.length > 0) {
          await Promise.allSettled(
            cancelledAttachEntries.map((e) => e.attachPromise ?? Promise.resolve()),
          )
        }

        // Snapshot truly attached entries (excluding cancelledAttachEntries so inline & thread match).
        const attachedEntries = Array.from(this.clientsByKey.values()).filter(
          (c) => c.gameId === gameId && !c.cancelledBeforeAttach,
        )
        const kickedPlayers = attachedEntries.length

        // Step 3: Optional pre-close S2C 0x26 broadcast.
        const remoteNodeId = runtime?.nodeId ?? this.controlHub?.getNodeIdForGame(gameId)
        const isRemote = this.controlHub !== null && remoteNodeId !== undefined
        let broadcastSent = false
        let broadcastRecipients = 0
        const broadcastMessage = opts?.broadcastMessage
        if (
          broadcastMessage !== undefined &&
          broadcastMessage.length > 0 &&
          (isRemote || this.scheduler !== null)
        ) {
          try {
            broadcastRecipients = isRemote
              ? await this.controlHub!.broadcastChatOnNode(gameId, 'all', broadcastMessage, {
                  senderName: 'Server',
                  chatType: 4,
                  color: 4,
                })
              : await this.scheduler!.broadcastChat(gameId, 'all', broadcastMessage, {
                  senderName: 'Server',
                  chatType: 4,
                  color: 4,
                })
            broadcastSent = true
          } catch (err) {
            this.logger.warn(
              'game-manager',
              'Pre-close broadcast failed; continuing room force-close',
              {
                gameId,
                roomName,
                error: err instanceof Error ? err.message : String(err),
              },
            )
          }
        }

        // Step 4: Atomic kernel save + kick + room destroy via ControlHub or scheduler.endGame.
        const saveReason: RealmSaveReason = opts?.saveReason ?? 'admin_close'
        let endGameReturned = false
        if (isRemote) {
          try {
            const endRes = await this.controlHub!.endGameOnNode(gameId, saveReason)
            endGameReturned = endRes.closed
          } catch (err) {
            const nodeSnap = this.controlHub!.getNodeStatus(remoteNodeId)
            const nodeGone =
              nodeSnap === null ||
              nodeSnap.state === 'offline' ||
              !this.runtimeByGameId.has(gameId)
            if (!nodeGone) {
              this.logger.error(
                'game-manager',
                'endGameOnNode RPC failed on live Game Node during forceCloseRoom; keeping locks intact',
                {
                  nodeId: remoteNodeId,
                  gameId,
                  roomName,
                  error: err instanceof Error ? err.message : String(err),
                },
              )
              throw err
            }
            this.logger.warn(
              'game-manager',
              'Game Node went offline concurrently during forceCloseRoom',
              {
                nodeId: remoteNodeId,
                gameId,
                roomName,
                error: err instanceof Error ? err.message : String(err),
              },
            )
            await this.controlHub!.waitForLifecycleHandlers()
          }
        } else if (this.scheduler !== null) {
          try {
            endGameReturned = await this.scheduler.endGame(gameId, saveReason)
          } catch (err) {
            const gameGone =
              !this.runtimeByGameId.has(gameId) ||
              this.scheduler.getWorkerIdForGame(gameId) === undefined
            if (!gameGone) {
              this.logger.error(
                'game-manager',
                'endGame RPC failed on live worker during forceCloseRoom; keeping locks intact',
                {
                  gameId,
                  roomName,
                  error: err instanceof Error ? err.message : String(err),
                },
              )
              throw err
            }
            this.logger.warn(
              'game-manager',
              'Worker crashed or game ended concurrently during forceCloseRoom; awaiting crash recovery',
              {
                gameId,
                roomName,
                error: err instanceof Error ? err.message : String(err),
              },
            )
            await this.scheduler.waitForCrashRecoveries()
          }
        }

        // Step 5: Await ALL cancelled joins, ALL saves, and ALL lock releases before returning.
        if (cancelledJoinPromises.length > 0) {
          await Promise.allSettled(cancelledJoinPromises)
        }

        let savedPlayers = 0
        let saveFailures = 0
        if (savePromises.length > 0) {
          const settledSaves = await Promise.allSettled(savePromises)
          const savedCharKeys = new Set<string>()
          for (const item of settledSaves) {
            if (item.status === 'fulfilled') {
              if (item.value.ok) {
                if (item.value.superseded !== true) {
                  savedCharKeys.add(canonicalRealmKey(item.value.charName))
                }
              } else {
                saveFailures++
              }
            } else {
              saveFailures++
            }
          }
          savedPlayers = savedCharKeys.size
        }

        const allClientEntries = [...attachedEntries, ...cancelledAttachEntries]
        for (const entry of allClientEntries) {
          if (this.shuttingDown && this.saveCoordinator.hasInFlightForChar(entry.charName)) {
            // Preserve C6 lock-on-disk recovery invariant during shutdown.
            continue
          }
          if (isRemote && entry.nodeId !== undefined && endGameReturned) {
            await this.awaitRemoteUnlock(entry, Math.min(5_000, this.leaseTtlMs))
          }
          await this.saveCoordinator.waitForChar(entry.charName)
          if (this.shuttingDown && this.saveCoordinator.hasInFlightForChar(entry.charName)) {
            continue
          }
          if (entry.lockReleasePromise !== null) {
            await entry.lockReleasePromise
          } else if (!isRemote || endGameReturned) {
            await this.releaseClientLockOnce(entry)
          }
        }

        // Defensive cleanup if endGame returned false and game is gone on worker/node while metadata remained.
        const remoteStillHasGame =
          isRemote && this.controlHub!.getNodeIdForGame(gameId) !== undefined
        const workerStillHasGame =
          !isRemote &&
          this.scheduler !== null &&
          this.scheduler.getWorkerIdForGame(gameId) !== undefined
        if (isRemote && !endGameReturned && remoteStillHasGame) {
          throw new RealmDomainError(
            'SERVER_FULL',
            `Game node "${remoteNodeId}" did not close room ${gameId}`,
            503,
          )
        }
        if (
          !endGameReturned &&
          !remoteStillHasGame &&
          !workerStillHasGame &&
          (this.runtimeByGameId.has(gameId) || this.games.getGameById(gameId) !== null)
        ) {
          const preCapturedGame = this.games.getGameById(gameId)
          if (isRemote) {
            this.latchSandboxedCharEpochsForGame(gameId)
          }
          this.runtimeByGameId.delete(gameId)
          this.sandboxGameIds.delete(gameId)
          this.confirmedSandboxGameIds.delete(gameId)
          this.roomControlQueueByGameId.delete(gameId)
          this.initialMaxPlayersByGameId.delete(gameId)
          this.pausedGameIds.delete(gameId)
          this.saveCoordinator.removeGame(gameId)
          this.games.removeGame(gameId)
          for (const entry of Array.from(this.clientsByKey.values())) {
            if (entry.gameId !== gameId) continue
            entry.disconnecting = true
            this.removeActiveClientEntry(entry, preCapturedGame)
            entry.sink.close(1000, reason, true)
            if (
              !isRemote &&
              !(this.shuttingDown && this.saveCoordinator.hasInFlightForChar(entry.charName))
            ) {
              await (entry.lockReleasePromise ?? this.releaseClientLockOnce(entry))
            }
          }
        }

        this.logger.info('game-manager', 'Force-closed realm room', {
          gameId,
          roomName,
          sandbox: isSandbox,
          reason,
          kickedPlayers,
          savedPlayers,
          saveFailures,
          cancelledPendingJoins,
          broadcastSent,
          broadcastRecipients,
        })

        return {
          gameId,
          roomName,
          closed: true,
          sandbox: isSandbox,
          reason,
          kickedPlayers,
          savedPlayers,
          saveFailures,
          cancelledPendingJoins,
          broadcastSent,
          broadcastRecipients,
        }
      } finally {
        this.closingGameIds.delete(gameId)
        this.closingReasonByGameId.delete(gameId)
        this.closingSavePromisesByGameId.delete(gameId)
        if (this.inFlightCloseByGameId.get(gameId) === closePromise) {
          this.inFlightCloseByGameId.delete(gameId)
        }
      }
    })

    this.inFlightCloseByGameId.set(gameId, closePromise)
    return await closePromise
  }

  /** Force-closes every active room (or joins any in-flight close), ignoring rooms that closed naturally. */
  async forceCloseAllRooms(opts?: AdminForceCloseRoomOptions): Promise<{
    readonly closedRooms: number
    readonly failedRooms: number
    readonly kickedPlayers: number
    readonly savedPlayers: number
  }> {
    const gameIds = new Set<number>()
    for (const gid of this.runtimeByGameId.keys()) gameIds.add(gid)
    for (const gid of this.inFlightCloseByGameId.keys()) gameIds.add(gid)
    for (const gid of this.inFlightCreateByGameId.keys()) gameIds.add(gid)

    if (gameIds.size === 0) {
      return { closedRooms: 0, failedRooms: 0, kickedPlayers: 0, savedPlayers: 0 }
    }

    const closeOpts: AdminForceCloseRoomOptions = {
      ...(opts?.reason !== undefined ? { reason: opts.reason } : {}),
      ...(opts?.broadcastMessage !== undefined ? { broadcastMessage: opts.broadcastMessage } : {}),
      saveReason: opts?.saveReason ?? 'drain_close',
    }

    const results = await Promise.allSettled(
      Array.from(gameIds).map(async (gid) => {
        const existing = this.inFlightCloseByGameId.get(gid)
        if (existing !== undefined) {
          return await existing
        }
        try {
          return await this.forceCloseRoom(gid, closeOpts)
        } catch (err) {
          if (err instanceof RealmDomainError && err.code === 'GAME_NOT_FOUND') {
            return null
          }
          if (err instanceof RealmDomainError && err.details?.apiCode === 'ROOM_CLOSING') {
            const raced = this.inFlightCloseByGameId.get(gid)
            if (raced !== undefined) {
              return await raced
            }
            return null
          }
          throw err
        }
      }),
    )

    let closedRooms = 0
    let failedRooms = 0
    let kickedPlayers = 0
    let savedPlayers = 0
    for (const r of results) {
      if (r.status === 'fulfilled') {
        if (r.value !== null) {
          closedRooms++
          kickedPlayers += r.value.kickedPlayers
          savedPlayers += r.value.savedPlayers
        }
      } else {
        failedRooms++
        this.logger.error('game-manager', 'Failed to force-close room during forceCloseAllRooms', {
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
        })
      }
    }

    return { closedRooms, failedRooms, kickedPlayers, savedPlayers }
  }

  /**
   * Synchronizes authoritative room-control pause/sandbox/lock/maxPlayers state from the worker,
   * updates `GameDirectoryService` immediately, and pushes an out-of-band `/ws/game` `CONTROL (0x05)`
   * frame to every connected client in `gameId` whenever `paused` or `sandbox` changes.
   */
  handleWorkerRoomControlState(
    gameId: number,
    paused: boolean,
    sandbox: boolean,
    locked?: boolean | undefined,
    maxPlayers?: number | undefined,
    _slowMo?: boolean | undefined,
  ): void {
    const cached =
      locked === undefined || maxPlayers === undefined
        ? this.scheduler?.getRoomControlState(gameId)
        : undefined
    const resolvedLocked = locked ?? cached?.locked
    const resolvedMaxPlayers = maxPlayers ?? cached?.maxPlayers
    if (resolvedLocked !== undefined) {
      this.games.setLocked(gameId, resolvedLocked)
    }
    if (resolvedMaxPlayers !== undefined && Number.isFinite(resolvedMaxPlayers)) {
      this.games.setMaxPlayers(gameId, resolvedMaxPlayers)
    }

    const prevPaused = this.pausedGameIds.has(gameId)
    const prevSandbox = this.confirmedSandboxGameIds.has(gameId)
    if (paused) {
      this.pausedGameIds.add(gameId)
    } else {
      this.pausedGameIds.delete(gameId)
    }
    if (sandbox) {
      this.sandboxGameIds.add(gameId)
      this.confirmedSandboxGameIds.add(gameId)
    }
    if (prevPaused === paused && prevSandbox === sandbox) return
    const payload: RealmGameControlPayload = { paused, sandbox }
    for (const client of this.clientsByKey.values()) {
      if (client.gameId !== gameId || (client.socketClosed && !client.inGrace) || client.disconnecting) {
        continue
      }
      client.sink.sendControl?.(payload)
    }
  }

  // ─── Cross-Room Battle.net World Events (Issue #2203) ──────────────────────

  /**
   * Routes a genuine in-game Stone of Jordan merchant sale (`C2S 0x33`) to `WorldEventManager`.
   * Defense-in-depth drops ONLY when world events are disabled, the room is sandboxed, the room
   * record is missing, or the room is Classic (`!expansion`). Never drops an already-consumed SoJ
   * on `closingGameIds` or `shuttingDown` so consumed SoJ credit is durably persisted.
   */
  handleWorkerWorldEventSojSold(event: WorkerSojSoldEvent): void {
    if (this.worldEvents === null || !this.worldEvents.enabled) return
    if (this.sandboxGameIds.has(event.gameId)) {
      this.logger.info('game-manager', 'Suppressed world_event_soj_sold callback for sandboxed game', {
        workerId: event.workerId,
        gameId: event.gameId,
        clientId: event.clientId,
        charName: event.charName,
        accountName: event.accountName,
        itemId: event.itemId,
      })
      return
    }
    const rec = this.games.getGameById(event.gameId)
    if (rec === null || !rec.expansion) return

    void this.worldEvents
      .handleInGameSojSale({
        workerId: event.workerId,
        gameId: event.gameId,
        clientId: event.clientId,
        charName: event.charName,
        accountName: event.accountName,
        itemId: event.itemId,
        room: {
          expansion: rec.expansion,
          hardcore: rec.hardcore,
          ladder: rec.ladder,
          difficulty: rec.difficulty,
          sandbox: false,
        },
      })
      .catch((err: unknown) => {
        this.logger.error('game-manager', 'Failed to process world event SoJ sale', {
          workerId: event.workerId,
          gameId: event.gameId,
          clientId: event.clientId,
          charName: event.charName,
          itemId: event.itemId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
  }

  /**
   * Lists live rooms eligible for World Event status/fan-out, iterating `runtimeByGameId`
   * (strictly excluding `inFlightCreateByGameId` and `closingGameIds`).
   */
  listWorldEventRooms(scope: RealmWorldEventScope): readonly WorldEventActiveRoom[] {
    const out: WorldEventActiveRoom[] = []
    for (const gameId of this.runtimeByGameId.keys()) {
      if (this.inFlightCreateByGameId.has(gameId) || this.closingGameIds.has(gameId)) continue
      const rec = this.games.getGameById(gameId)
      if (rec === null) continue
      out.push({
        gameId: rec.gameId,
        name: rec.name,
        difficulty: rec.difficulty,
        expansion: rec.expansion,
        hardcore: rec.hardcore,
        ladder: rec.ladder,
        sandbox: this.sandboxGameIds.has(gameId),
        bucket: resolveWorldEventBucket(scope, {
          expansion: rec.expansion,
          hardcore: rec.hardcore,
          ladder: rec.ladder,
        }),
      })
    }
    return out
  }

  /**
   * Returns room metadata for single-room World Event targeting.
   * Checks `closingGameIds` (`409 ROOM_CLOSING`) BEFORE `runtimeByGameId`/`games` (`404 GAME_NOT_FOUND`).
   */
  getWorldEventRoomInfo(gameId: number): WorldEventRoomInfo {
    if (this.closingGameIds.has(gameId)) {
      throw new RealmDomainError('BAD_REQUEST', `Room ${gameId} is closing`, 409, {
        apiCode: 'ROOM_CLOSING',
      })
    }
    const runtime = this.runtimeByGameId.get(gameId)
    const rec = this.games.getGameById(gameId)
    if (runtime === undefined || rec === null || this.inFlightCreateByGameId.has(gameId)) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Room ${gameId} not found`, 404)
    }
    return {
      gameId: rec.gameId,
      name: rec.name,
      difficulty: rec.difficulty,
      expansion: rec.expansion,
      hardcore: rec.hardcore,
      ladder: rec.ladder,
      sandbox: this.sandboxGameIds.has(gameId),
    }
  }

  /** Resilient per-room `Promise.allSettled` fan-out for SoJ count notices (`S2C 0x5A` + optional `0x26`). */
  async notifyWorldEventSojToRooms(
    gameIds: readonly number[],
    sojCount: number,
    emitS2c0x26: boolean,
  ): Promise<WorldEventNotifyBatchResult> {
    if ((this.controlHub === null && this.scheduler === null) || gameIds.length === 0) {
      return { notifiedRooms: 0, notifiedClients: 0 }
    }
    const targetIds = gameIds.filter(
      (gid) =>
        this.runtimeByGameId.has(gid) &&
        !this.closingGameIds.has(gid) &&
        !this.sandboxGameIds.has(gid),
    )
    if (targetIds.length === 0) {
      return { notifiedRooms: 0, notifiedClients: 0 }
    }
    const settled = await Promise.allSettled(
      targetIds.map((gid) => {
        if (this.controlHub !== null && this.getRemoteNodeIdForGame(gid) !== undefined) {
          return this.controlHub.notifyWorldEventSojOnNode(gid, sojCount, emitS2c0x26)
        }
        if (this.scheduler !== null) {
          return this.scheduler.notifyWorldEventSoj(gid, sojCount, emitS2c0x26)
        }
        return Promise.resolve({ accepted: false, deliveredClients: 0 })
      }),
    )
    let notifiedRooms = 0
    let notifiedClients = 0
    for (let i = 0; i < settled.length; i++) {
      const item = settled[i]!
      if (item.status === 'fulfilled') {
        if (item.value.accepted) {
          notifiedRooms++
          notifiedClients += item.value.deliveredClients
        }
      } else {
        this.logger.warn('game-manager', 'Failed to notify room of SoJ count', {
          gameId: targetIds[i],
          sojCount,
          error: item.reason instanceof Error ? item.reason.message : String(item.reason),
        })
      }
    }
    return { notifiedRooms, notifiedClients }
  }

  /** Arms Diablo Clone walk in a single targeted room (preserving `alreadySpawned` telemetry). */
  async triggerWorldEventDcloneInRoom(
    gameId: number,
    opts: WorldEventTriggerRoomOptions,
  ): Promise<WorldEventSingleRoomTriggerResult> {
    const isRemote =
      this.controlHub !== null && this.getRemoteNodeIdForGame(gameId) !== undefined
    if (
      (!isRemote && this.scheduler === null) ||
      !this.runtimeByGameId.has(gameId) ||
      this.closingGameIds.has(gameId) ||
      (this.sandboxGameIds.has(gameId) && opts.allowSandbox !== true)
    ) {
      return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
    }
    try {
      return isRemote
        ? await this.controlHub!.triggerWorldEventDcloneOnNode(gameId, opts)
        : await this.scheduler!.triggerWorldEventDclone(gameId, opts)
    } catch (err) {
      this.logger.warn('game-manager', 'Failed to trigger Diablo Clone in room', {
        gameId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
    }
  }

  /** Resilient per-room `Promise.allSettled` fan-out for Diablo Clone walks (`S2C 0x5A` + optional `0x26`). */
  async triggerWorldEventDcloneInRooms(
    gameIds: readonly number[],
    opts: WorldEventTriggerRoomOptions,
  ): Promise<WorldEventTriggerBatchResult> {
    if ((this.controlHub === null && this.scheduler === null) || gameIds.length === 0) {
      return { triggeredRooms: 0, alreadyWalkedRooms: 0, deliveredWalkClients: 0 }
    }
    const targetIds = gameIds.filter(
      (gid) =>
        this.runtimeByGameId.has(gid) &&
        !this.closingGameIds.has(gid) &&
        (opts.allowSandbox === true || !this.sandboxGameIds.has(gid)),
    )
    if (targetIds.length === 0) {
      return { triggeredRooms: 0, alreadyWalkedRooms: 0, deliveredWalkClients: 0 }
    }
    const settled = await Promise.allSettled(
      targetIds.map((gid) => {
        if (this.controlHub !== null && this.getRemoteNodeIdForGame(gid) !== undefined) {
          return this.controlHub.triggerWorldEventDcloneOnNode(gid, opts)
        }
        if (this.scheduler !== null) {
          return this.scheduler.triggerWorldEventDclone(gid, opts)
        }
        return Promise.resolve({
          armed: false,
          alreadyWalked: false,
          alreadySpawned: false,
          deliveredClients: 0,
        })
      }),
    )
    let triggeredRooms = 0
    let alreadyWalkedRooms = 0
    let deliveredWalkClients = 0
    for (let i = 0; i < settled.length; i++) {
      const item = settled[i]!
      if (item.status === 'fulfilled') {
        if (item.value.armed) {
          triggeredRooms++
          deliveredWalkClients += item.value.deliveredClients
        } else if (item.value.alreadyWalked) {
          alreadyWalkedRooms++
        }
      } else {
        this.logger.warn('game-manager', 'Failed to trigger Diablo Clone in room', {
          gameId: targetIds[i],
          error: item.reason instanceof Error ? item.reason.message : String(item.reason),
        })
      }
    }
    return { triggeredRooms, alreadyWalkedRooms, deliveredWalkClients }
  }

  // ─── In-Game Whisper Routing & Targeted S2C 0x26 Delivery (Issue #2207) ────

  private isClientDeliverable(entry: ActiveClientEntry): boolean {
    return (
      entry.entered &&
      entry.attachedToWorker &&
      !entry.disconnecting &&
      (!entry.socketClosed || entry.inGrace) &&
      !this.closingGameIds.has(entry.gameId)
    )
  }

  /**
   * Resolves a deliverable active in-game client for whisper delivery.
   * When `strictAccount === true` (or `charName` is omitted), automatically skips closing or
   * disconnecting rooms and picks any healthy active character on `accountName`.
   */
  findActiveInGameClient(query: {
    readonly accountName: string
    readonly charName?: string | undefined
    readonly strictAccount?: boolean | undefined
  }): {
    readonly gameId: number
    readonly clientId: number
    readonly charName: string
    readonly accountName: string
  } | null {
    const acctKey = canonicalRealmKey(query.accountName)
    if (acctKey.length === 0) return null

    if (query.charName !== undefined && query.strictAccount !== true) {
      const entry = this.clientByChar.get(canonicalRealmKey(query.charName))
      if (
        entry !== undefined &&
        this.isClientDeliverable(entry) &&
        canonicalRealmKey(entry.accountName) === acctKey
      ) {
        return {
          gameId: entry.gameId,
          clientId: entry.clientId,
          charName: entry.charName,
          accountName: entry.accountName,
        }
      }
      return null
    }

    if (query.charName !== undefined) {
      const preferred = this.clientByChar.get(canonicalRealmKey(query.charName))
      if (
        preferred !== undefined &&
        this.isClientDeliverable(preferred) &&
        canonicalRealmKey(preferred.accountName) === acctKey
      ) {
        return {
          gameId: preferred.gameId,
          clientId: preferred.clientId,
          charName: preferred.charName,
          accountName: preferred.accountName,
        }
      }
    }

    for (const entry of this.clientsByKey.values()) {
      if (canonicalRealmKey(entry.accountName) === acctKey && this.isClientDeliverable(entry)) {
        return {
          gameId: entry.gameId,
          clientId: entry.clientId,
          charName: entry.charName,
          accountName: entry.accountName,
        }
      }
    }
    return null
  }

  /**
   * Delivers a single targeted `S2C 0x26` chat packet to `(gameId, clientId)`.
   * Catches any worker RPC rejection (worker crash, timeout) and returns `false`.
   */
  async sendChatToClient(
    gameId: number,
    clientId: number,
    message: string,
    opts: {
      readonly chatType: number
      readonly color: number
      readonly senderName: string
    },
  ): Promise<boolean> {
    if (this.shuttingDown || this.closingGameIds.has(gameId)) {
      return false
    }
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined || !this.isClientDeliverable(entry)) {
      return false
    }
    const isRemote =
      this.controlHub !== null &&
      (entry.nodeId !== undefined || this.getRemoteNodeIdForGame(gameId) !== undefined)
    if (!isRemote && this.scheduler === null) {
      return false
    }
    try {
      const sent = isRemote
        ? await this.controlHub!.broadcastChatOnNode(gameId, clientId, message, opts)
        : await this.scheduler!.broadcastChat(gameId, clientId, message, opts)
      return sent > 0
    } catch (err) {
      this.logger.warn('game-manager', 'Targeted S2C 0x26 delivery failed', {
        gameId,
        clientId,
        error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  /** Delivers an incoming green `S2C 0x26` (`chatType=0x02, color=0x02`) whisper to an active in-game account. */
  async sendWhisperToAccount(
    recipientAccount: string,
    recipientCharName: string | undefined,
    senderDisplayName: string,
    message: string,
    strictAccount?: boolean,
  ): Promise<boolean> {
    const target = this.findActiveInGameClient({
      accountName: recipientAccount,
      ...(recipientCharName !== undefined ? { charName: recipientCharName } : {}),
      ...(strictAccount !== undefined ? { strictAccount } : {}),
    })
    if (target === null) return false
    return await this.sendChatToClient(target.gameId, target.clientId, message, {
      chatType: 0x02,
      color: 0x02,
      senderName: senderDisplayName,
    })
  }

  /**
   * Handles an intercepted `C2S 0x15` whisper IPC event from a game worker on the authoritative
   * main thread:
   * 1. Verifies authoritative `ActiveClientEntry` identity (never trusts worker strings).
   * 2. Enforces unified per-account + per-IP rate limiting synchronously BEFORE queueing,
   *    coalescing throttle notices to at most 1 in-flight RPC per burst.
   * 3. Serializes routing on a bounded per-account FIFO queue (`MAX_PENDING_INGAME_WHISPERS = 16`)
   *    with coalesced backpressure notices and full empty-key map cleanup.
   */
  handleWorkerInGameWhisper(event: WorkerInGameWhisperEvent): void {
    const key = makeClientKey(event.gameId, event.clientId)
    const entry = this.clientsByKey.get(key)
    if (
      entry === undefined ||
      !entry.entered ||
      entry.disconnecting ||
      this.shuttingDown ||
      this.closingGameIds.has(entry.gameId)
    ) {
      return
    }
    const acctKey = canonicalRealmKey(entry.accountName)

    if (
      this.consumeInGameWhisperRateLimit !== undefined &&
      !this.consumeInGameWhisperRateLimit(entry.accountName, entry.address)
    ) {
      if (!this.throttleNoticeInFlightByAccount.has(acctKey)) {
        this.throttleNoticeInFlightByAccount.add(acctKey)
        void this.sendChatToClient(
          entry.gameId,
          entry.clientId,
          'You are sending whispers too quickly; please wait.',
          { chatType: 0x04, color: 0x01, senderName: '' },
        ).finally(() => {
          this.throttleNoticeInFlightByAccount.delete(acctKey)
        })
      }
      return
    }

    const pending = this.inGameWhisperPendingCountByAccount.get(acctKey) ?? 0
    if (pending >= MAX_PENDING_INGAME_WHISPERS) {
      if (!this.backpressureNotifiedByAccount.has(acctKey)) {
        this.backpressureNotifiedByAccount.add(acctKey)
        void this.sendChatToClient(
          entry.gameId,
          entry.clientId,
          'Too many pending whispers; please wait.',
          { chatType: 0x04, color: 0x01, senderName: '' },
        )
      }
      return
    }

    this.inGameWhisperPendingCountByAccount.set(acctKey, pending + 1)
    const prev = this.inGameWhisperTailByAccount.get(acctKey)
    const runTask = async (): Promise<void> => {
      if (
        this.shuttingDown ||
        this.clientsByKey.get(key) !== entry ||
        !entry.entered ||
        entry.disconnecting ||
        this.closingGameIds.has(entry.gameId)
      ) {
        return
      }
      if (event.usageError !== undefined) {
        await this.sendChatToClient(entry.gameId, entry.clientId, event.usageError, {
          chatType: 0x04,
          color: 0x01,
          senderName: '',
        })
        return
      }
      if (this.onInGameWhisper === undefined) return
      try {
        await this.onInGameWhisper({
          ...event,
          charName: entry.charName,
          accountName: entry.accountName,
          ip: entry.address,
        })
      } catch (err) {
        this.logger.warn('game-manager', 'Error handling in-game whisper', {
          gameId: entry.gameId,
          clientId: entry.clientId,
          accountName: entry.accountName,
          charName: entry.charName,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    const tail: Promise<void> = (
      prev !== undefined ? prev.then(runTask, runTask) : runTask()
    ).finally(() => {
      const next = (this.inGameWhisperPendingCountByAccount.get(acctKey) ?? 0) - 1
      if (next <= 0) {
        this.inGameWhisperPendingCountByAccount.delete(acctKey)
      } else {
        this.inGameWhisperPendingCountByAccount.set(acctKey, next)
      }
      if (next < MAX_PENDING_INGAME_WHISPERS) {
        this.backpressureNotifiedByAccount.delete(acctKey)
      }
      if (this.inGameWhisperTailByAccount.get(acctKey) === tail) {
        this.inGameWhisperTailByAccount.delete(acctKey)
      }
    })
    this.inGameWhisperTailByAccount.set(acctKey, tail)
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
    if (this.controlHub === null && this.scheduler === null) return 0
    const sendOne = (gid: number): Promise<number> => {
      if (this.controlHub !== null && this.getRemoteNodeIdForGame(gid) !== undefined) {
        return this.controlHub.broadcastChatOnNode(gid, 'all', message, opts)
      }
      if (this.scheduler !== null) {
        return this.scheduler.broadcastChat(gid, 'all', message, opts)
      }
      return Promise.resolve(0)
    }
    if (gameId !== 'all') {
      return await sendOne(gameId)
    }
    const gids = Array.from(this.runtimeByGameId.keys())
    const counts = await Promise.all(gids.map((gid) => sendOne(gid).catch(() => 0)))
    let total = 0
    for (const c of counts) total += c
    return total
  }

  /** Returns `true` if `accountName` currently has any entered in-game character. */
  isAccountInGame(accountName: string, gameId?: number): boolean {
    const acctKey = canonicalRealmKey(accountName)
    for (const c of this.clientsByKey.values()) {
      if (c.entered && canonicalRealmKey(c.accountName) === acctKey) {
        if (gameId === undefined || c.gameId === gameId) return true
      }
    }
    return false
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

  /**
   * Number of `(character, fencingEpoch)` pairs with remote save-sequence bookkeeping: accepted
   * sequences for held locks plus handlers still awaiting persistence. Returns to 0 once every
   * remote lock is released and no remote save is in flight.
   */
  get remoteSaveSeqTrackedCount(): number {
    let count = this.lastAcceptedSaveSeqByCharEpoch.size
    for (const key of this.inFlightRemoteSavesByCharEpoch.keys()) {
      if (!this.lastAcceptedSaveSeqByCharEpoch.has(key)) count++
    }
    return count
  }

  get graceClientCount(): number {
    let count = 0
    for (const c of this.clientsByKey.values()) {
      if (c.inGrace) count++
    }
    return count
  }
}
