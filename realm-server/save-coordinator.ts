/**
 * Single-flight character save coordinator with retry backoff, alerting, and native 8192-frame
 * kernel save coordination (`realm-server/save-coordinator.ts`, SPEC.md §6.2).
 *
 * Guarantees:
 * - Saves for the same character execute strictly sequentially (no out-of-order overwrite).
 * - `waitForChar(charName)` blocks until the final retry attempt finishes so `GameManager` NEVER
 *   releases a character lock while a save write is still in flight.
 * - Transient write failures retry up to `retryDelaysMs.length` times (default `[50, 200, 500]`).
 * - Persistent failures increment `storageErrorCount` (without double-counting storage errors
 *   already counted by `FileRealmStorage`) and emit structured `level: "error"` alert logs.
 * - Tracks `lastSavedAtMs` per game (updated on BOTH `SaveDatabaseCharacter` and `SaveUnchanged`)
 *   so host periodic saves only trigger when `periodicSaveIntervalMs > 0 && nowMs - last >= interval`,
 *   coordinating cleanly with the kernel's native 8192-frame (327.68s) periodic save (`0x6FC4D9B0`).
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import {
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables,
  type ItemDataTables,
} from '../src/netproto/index.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  charSummaryToJson,
  validateRealmD2sBytes,
  type RealmCharacterSummaryJson,
  type RealmClock,
  type RealmSaveReason,
  type RealmStorage,
  type SaveCharacterD2sOptions,
} from '../src/server-host/index.ts'
import type { RealmLogger } from './logger.ts'

export interface EnqueueSaveInput {
  readonly gameId: number
  readonly charName: string
  readonly accountName: string
  readonly d2sBytes: Uint8Array
  readonly reason: RealmSaveReason
  /** Optional monotonic fencing epoch enforced atomically by `storage.characters.saveD2s`. */
  readonly expectedFencingEpoch?: number | undefined
  /** Optional active character lock token enforced alongside `expectedFencingEpoch`. */
  readonly expectedLockToken?: string | undefined
  /** Optional monotonic per-character save sequence number enabling retry-queue deduplication. */
  readonly saveSeq?: number | undefined
}

export interface SaveExecutionResult {
  readonly ok: boolean
  readonly charName: string
  readonly reason: RealmSaveReason
  readonly attempts: number
  readonly retries: number
  readonly backupVersionId?: string | null | undefined
  readonly summary?: RealmCharacterSummaryJson | undefined
  readonly errorMessage?: string | undefined
  /** True when rejected atomically by storage due to `STALE_EPOCH` or `LOCK_TOKEN_MISMATCH`. */
  readonly staleEpoch?: boolean | undefined
  /** True when superseded in queue or retry backoff by a newer `saveSeq` snapshot for the same character. */
  readonly superseded?: boolean | undefined
}

interface CharEpochSeqState {
  seq: number
  taskId: number
}

interface CharSaveSeqTracker {
  readonly byEpoch: Map<number | 'none', Map<string | null, CharEpochSeqState>>
  highestNumericEpoch: number | undefined
  readonly wakeWaiters: Set<() => void>
}

export interface FlushSavesResult {
  readonly drained: boolean
  readonly pendingCount: number
}

export interface SaveCoordinatorOptions {
  readonly storage: RealmStorage
  readonly logger: RealmLogger
  readonly clock?: RealmClock | undefined
  readonly tables?: ItemDataTables | undefined
  readonly retryDelaysMs?: readonly number[] | undefined
  readonly periodicSaveIntervalMs?: number | undefined
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined
  readonly onSaveCompleted?: ((result: SaveExecutionResult) => void) | undefined
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms)
  })
}

export class SaveCoordinator {
  private readonly storage: RealmStorage
  private readonly logger: RealmLogger
  private readonly clock: RealmClock
  private readonly tables: ItemDataTables
  private readonly retryDelaysMs: readonly number[]
  private readonly periodicSaveIntervalMs: number
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly onSaveCompleted?: ((result: SaveExecutionResult) => void) | undefined

  private readonly tailByChar = new Map<string, Promise<void>>()
  private readonly activeCountByChar = new Map<string, number>()
  private readonly latestInFlightSeqByChar = new Map<string, CharSaveSeqTracker>()
  private readonly lastSavedAtMsByGame = new Map<number, number>()
  private nextSaveTaskId = 1
  private totalInFlight = 0
  private failedSaveAttempts = 0
  private validationErrorCount = 0
  private persistentFailureCount = 0
  private totalRetryCount = 0
  private totalSucceededCount = 0
  private totalSupersededCount = 0

  constructor(options: SaveCoordinatorOptions) {
    this.storage = options.storage
    this.logger = options.logger
    this.clock = options.clock ?? { nowMs: () => Date.now() }
    this.tables = options.tables ?? getDefault113cItemDataTables()
    this.retryDelaysMs = options.retryDelaysMs ? [...options.retryDelaysMs] : [50, 200, 500]
    this.periodicSaveIntervalMs = options.periodicSaveIntervalMs ?? 300_000
    this.sleepFn = options.sleepFn ?? defaultSleep
    this.onSaveCompleted = options.onSaveCompleted
  }

  /** Initializes periodic-save tracking timestamp when a game is created. */
  registerGame(gameId: number, nowMs = this.clock.nowMs()): void {
    this.lastSavedAtMsByGame.set(gameId, nowMs)
  }

  /** Alias for `registerGame`: initializes periodic-save tracking when a game is created. */
  recordGameCreated(gameId: number, nowMs = this.clock.nowMs()): void {
    this.registerGame(gameId, nowMs)
  }

  /**
   * Updates per-game `lastSavedAtMs` on ANY kernel `SaveDatabaseCharacter` or `SaveUnchanged`,
   * strictly ignoring games already removed via `removeGame()` to prevent unbounded Map leaks.
   */
  recordSaveActivity(gameId: number, nowMs = this.clock.nowMs()): void {
    if (!this.lastSavedAtMsByGame.has(gameId)) return
    this.lastSavedAtMsByGame.set(gameId, nowMs)
  }

  /** Stops periodic-save tracking once a game closes. */
  removeGame(gameId: number): void {
    this.lastSavedAtMsByGame.delete(gameId)
  }

  /** Returns last observed kernel save timestamp (`SaveDatabaseCharacter` or `SaveUnchanged`) for `gameId`. */
  getLastSavedAtMs(gameId: number): number | undefined {
    return this.lastSavedAtMsByGame.get(gameId)
  }

  /**
   * Returns game IDs whose elapsed time since last kernel save meets or exceeds
   * `periodicSaveIntervalMs`. Returns `[]` when `periodicSaveIntervalMs === 0` (native 8192-frame
   * kernel save cadence only).
   */
  getGamesDueForPeriodicSave(
    nowMs = this.clock.nowMs(),
    hasActivePlayers?: (gameId: number) => boolean,
  ): readonly number[] {
    if (this.periodicSaveIntervalMs <= 0) return []
    const due: number[] = []
    for (const [gameId, lastMs] of this.lastSavedAtMsByGame.entries()) {
      if (hasActivePlayers !== undefined && !hasActivePlayers(gameId)) {
        // Keep idle/empty games refreshed so they don't immediately double-save upon first entry.
        this.lastSavedAtMsByGame.set(gameId, nowMs)
        continue
      }
      if (nowMs - lastMs >= this.periodicSaveIntervalMs) {
        due.push(gameId)
      }
    }
    return due
  }

  /**
   * Enqueues a validated `.d2s` persistence task serialized per character.
   * Synchronously registers the in-flight promise BEFORE any `await` so an immediately following
   * `waitForChar(charName)` or `flushAll()` is guaranteed to wait for it.
   *
   * When `input.saveSeq` is supplied, any older queued or retry-sleeping save for the same
   * character/epoch is superseded immediately and resolves `{ ok: true, superseded: true }`
   * without inflating `persistentFailureCount` or emitting `SAVE_FAILURE` alerts.
   */
  enqueueSave(input: EnqueueSaveInput): Promise<SaveExecutionResult> {
    const key = canonicalRealmKey(input.charName)
    const snapshot = new Uint8Array(input.d2sBytes)
    const taskId = this.nextSaveTaskId++
    this.recordSaveActivity(input.gameId, this.clock.nowMs())

    if (input.saveSeq !== undefined || input.expectedFencingEpoch !== undefined) {
      this.registerInFlightSave(
        key,
        input.saveSeq,
        input.expectedFencingEpoch,
        input.expectedLockToken,
        taskId,
      )
    }

    const prev = this.tailByChar.get(key)
    this.totalInFlight++
    this.activeCountByChar.set(key, (this.activeCountByChar.get(key) ?? 0) + 1)

    let releaseTail!: () => void
    const gate = new Promise<void>((res) => {
      releaseTail = res
    })
    const tail = prev !== undefined ? prev.then(() => gate, () => gate) : gate
    this.tailByChar.set(key, tail)

    const exec = async (): Promise<SaveExecutionResult> => {
      if (prev !== undefined) {
        await prev.catch(() => {})
      }
      try {
        const result = await this.executeWithRetry(
          key,
          {
            ...input,
            d2sBytes: snapshot,
          },
          taskId,
        )
        if (this.onSaveCompleted !== undefined) {
          try {
            this.onSaveCompleted(result)
          } catch (cbErr) {
            this.logger.warn('save-coordinator', 'onSaveCompleted callback threw an error', {
              gameId: input.gameId,
              charName: input.charName,
              error: cbErr instanceof Error ? cbErr.message : String(cbErr),
            })
          }
        }
        return result
      } finally {
        this.totalInFlight = Math.max(0, this.totalInFlight - 1)
        const remaining = (this.activeCountByChar.get(key) ?? 1) - 1
        if (remaining <= 0) {
          this.activeCountByChar.delete(key)
          this.latestInFlightSeqByChar.delete(key)
        } else {
          this.activeCountByChar.set(key, remaining)
        }
        releaseTail()
        if (this.tailByChar.get(key) === tail) {
          this.tailByChar.delete(key)
        }
      }
    }

    return exec()
  }

  private registerInFlightSave(
    key: string,
    saveSeq: number | undefined,
    expectedFencingEpoch: number | undefined,
    expectedLockToken: string | undefined,
    taskId: number,
  ): void {
    let tracker = this.latestInFlightSeqByChar.get(key)
    if (tracker === undefined) {
      tracker = {
        byEpoch: new Map(),
        highestNumericEpoch: expectedFencingEpoch,
        wakeWaiters: new Set(),
      }
      this.latestInFlightSeqByChar.set(key, tracker)
    }

    let shouldWake = false
    if (expectedFencingEpoch !== undefined) {
      const hadOtherInFlight =
        tracker.highestNumericEpoch !== undefined || tracker.byEpoch.size > 0
      if (
        tracker.highestNumericEpoch === undefined ||
        expectedFencingEpoch > tracker.highestNumericEpoch
      ) {
        if (hadOtherInFlight && tracker.highestNumericEpoch !== expectedFencingEpoch) {
          // Wake sleeping lower-epoch retries so they fail fast with STALE_EPOCH instead of stalling.
          shouldWake = true
        }
        tracker.highestNumericEpoch = expectedFencingEpoch
      }
    }

    if (saveSeq !== undefined) {
      const epochKey: number | 'none' = expectedFencingEpoch ?? 'none'
      const tokenKey: string | null = expectedLockToken ?? null
      let byToken = tracker.byEpoch.get(epochKey)
      if (byToken === undefined) {
        byToken = new Map()
        tracker.byEpoch.set(epochKey, byToken)
      }
      const existing = byToken.get(tokenKey)
      if (existing === undefined) {
        byToken.set(tokenKey, { seq: saveSeq, taskId })
      } else if (saveSeq > existing.seq) {
        existing.seq = saveSeq
        existing.taskId = taskId
        shouldWake = true
      }
      // On saveSeq === existing.seq, preserve the first taskId as owner so duplicates resolve superseded.
    }

    if (shouldWake && tracker.wakeWaiters.size > 0) {
      const waiters = Array.from(tracker.wakeWaiters)
      tracker.wakeWaiters.clear()
      for (const wake of waiters) {
        wake()
      }
    }
  }

  private isSuperseded(
    key: string,
    saveSeq: number | undefined,
    expectedFencingEpoch: number | undefined,
    expectedLockToken: string | undefined,
    taskId: number,
  ): boolean {
    if (saveSeq === undefined) return false
    const tracker = this.latestInFlightSeqByChar.get(key)
    if (tracker === undefined) return false
    // Strictly same-epoch, same-lock-token superseding only; cross-epoch or mismatched-token
    // writes must reach storage to emit STALE_EPOCH / LOCK_TOKEN_MISMATCH.
    const state = tracker.byEpoch.get(expectedFencingEpoch ?? 'none')?.get(expectedLockToken ?? null)
    if (state === undefined) return false
    return state.seq > saveSeq || (state.seq === saveSeq && state.taskId !== taskId)
  }

  private async sleepOrSupersede(
    key: string,
    saveSeq: number | undefined,
    expectedFencingEpoch: number | undefined,
    expectedLockToken: string | undefined,
    taskId: number,
    delayMs: number,
  ): Promise<void> {
    if (this.isSuperseded(key, saveSeq, expectedFencingEpoch, expectedLockToken, taskId)) return
    const sleepPromise = this.sleepFn(delayMs)
    if (saveSeq === undefined && expectedFencingEpoch === undefined) {
      await sleepPromise
      return
    }
    const tracker = this.latestInFlightSeqByChar.get(key)
    if (tracker === undefined) {
      await sleepPromise
      return
    }
    // Suppress unhandled rejection if supersede/wake resolves before sleepPromise settles.
    sleepPromise.catch(() => {})
    let wakeRef: (() => void) | null = null
    const wakePromise = new Promise<void>((resolveWake) => {
      wakeRef = resolveWake
      tracker.wakeWaiters.add(resolveWake)
    })
    try {
      await Promise.race([sleepPromise, wakePromise])
    } finally {
      if (wakeRef !== null) {
        tracker.wakeWaiters.delete(wakeRef)
      }
    }
  }

  private async executeWithRetry(
    key: string,
    input: EnqueueSaveInput,
    taskId: number,
  ): Promise<SaveExecutionResult> {
    if (this.isSuperseded(key, input.saveSeq, input.expectedFencingEpoch, input.expectedLockToken, taskId)) {
      this.totalSupersededCount++
      return {
        ok: true,
        superseded: true,
        charName: input.charName,
        reason: input.reason,
        attempts: 0,
        retries: 0,
      }
    }

    let summaryJson: RealmCharacterSummaryJson
    try {
      validateRealmD2sBytes(input.d2sBytes, this.tables)
      summaryJson = charSummaryToJson(extractCharSummaryFromD2s(input.d2sBytes, this.tables))
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err)
      this.validationErrorCount++
      this.persistentFailureCount++
      this.logger.error('save-coordinator', 'Refusing to persist corrupt .d2s payload', {
        gameId: input.gameId,
        charName: input.charName,
        accountName: input.accountName,
        reason: input.reason,
        sizeBytes: input.d2sBytes.byteLength,
        error: errorMessage,
      })
      return {
        ok: false,
        charName: input.charName,
        reason: input.reason,
        attempts: 1,
        retries: 0,
        errorMessage,
      }
    }

    const saveOptions: SaveCharacterD2sOptions | undefined =
      input.expectedFencingEpoch !== undefined || input.expectedLockToken !== undefined
        ? {
            ...(input.expectedFencingEpoch !== undefined
              ? { expectedFencingEpoch: input.expectedFencingEpoch }
              : {}),
            ...(input.expectedLockToken !== undefined
              ? { expectedLockToken: input.expectedLockToken }
              : {}),
          }
        : undefined

    const maxRetries = this.retryDelaysMs.length
    let lastError = 'Unknown save failure'
    let attemptsMade = 0

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      if (this.isSuperseded(key, input.saveSeq, input.expectedFencingEpoch, input.expectedLockToken, taskId)) {
        this.totalSupersededCount++
        return {
          ok: true,
          superseded: true,
          charName: input.charName,
          reason: input.reason,
          attempts: attemptsMade,
          retries: Math.max(0, attemptsMade - 1),
        }
      }
      attemptsMade = attempt
      try {
        const res =
          saveOptions !== undefined
            ? await this.storage.characters.saveD2s(
                input.charName,
                input.d2sBytes,
                summaryJson,
                input.reason,
                this.clock.nowMs(),
                saveOptions,
              )
            : await this.storage.characters.saveD2s(
                input.charName,
                input.d2sBytes,
                summaryJson,
                input.reason,
                this.clock.nowMs(),
              )
        this.totalSucceededCount++
        this.recordSaveActivity(input.gameId, this.clock.nowMs())
        if (attempt > 1) {
          this.logger.info('save-coordinator', 'Character save succeeded after retry', {
            gameId: input.gameId,
            charName: input.charName,
            reason: input.reason,
            attempts: attempt,
            retries: attempt - 1,
          })
        }
        return {
          ok: true,
          charName: input.charName,
          reason: input.reason,
          attempts: attempt,
          retries: attempt - 1,
          backupVersionId: res.backupVersionId,
          summary: res.meta.summary,
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
        const isStaleEpoch =
          err instanceof RealmDomainError &&
          (err.code === 'STALE_EPOCH' || err.code === 'LOCK_TOKEN_MISMATCH')
        if (isStaleEpoch) {
          this.logger.warn('save-coordinator', 'Rejected stale-epoch character save', {
            gameId: input.gameId,
            charName: input.charName,
            accountName: input.accountName,
            reason: input.reason,
            expectedFencingEpoch: input.expectedFencingEpoch,
            code: err.code,
            error: lastError,
          })
          return {
            ok: false,
            staleEpoch: true,
            charName: input.charName,
            reason: input.reason,
            attempts: attemptsMade,
            retries: Math.max(0, attemptsMade - 1),
            errorMessage: lastError,
          }
        }
        this.failedSaveAttempts++
        const isPermanent =
          err instanceof RealmDomainError &&
          (err.code === 'CHARACTER_NOT_FOUND' ||
            err.httpStatus === 404 ||
            err.code === 'CORRUPT_SAVE')
        if (this.isSuperseded(key, input.saveSeq, input.expectedFencingEpoch, input.expectedLockToken, taskId)) {
          this.totalSupersededCount++
          return {
            ok: true,
            superseded: true,
            charName: input.charName,
            reason: input.reason,
            attempts: attemptsMade,
            retries: Math.max(0, attemptsMade - 1),
          }
        }
        if (!isPermanent && attempt <= maxRetries) {
          const delayMs = this.retryDelaysMs[attempt - 1]!
          this.totalRetryCount++
          this.logger.warn('save-coordinator', 'Transient character save failure; scheduling retry', {
            gameId: input.gameId,
            charName: input.charName,
            reason: input.reason,
            attempt,
            maxAttempts: maxRetries + 1,
            retryDelayMs: delayMs,
            error: lastError,
          })
          await this.sleepOrSupersede(
            key,
            input.saveSeq,
            input.expectedFencingEpoch,
            input.expectedLockToken,
            taskId,
            delayMs,
          )
        } else {
          break
        }
      }
    }

    if (this.isSuperseded(key, input.saveSeq, input.expectedFencingEpoch, input.expectedLockToken, taskId)) {
      this.totalSupersededCount++
      return {
        ok: true,
        superseded: true,
        charName: input.charName,
        reason: input.reason,
        attempts: attemptsMade,
        retries: Math.max(0, attemptsMade - 1),
      }
    }

    const retriesPerformed = Math.max(0, attemptsMade - 1)
    this.persistentFailureCount++
    this.logger.error('save-coordinator', 'ALERT: character save failed after exhausting all retries', {
      alert: 'SAVE_FAILURE',
      gameId: input.gameId,
      charName: input.charName,
      accountName: input.accountName,
      reason: input.reason,
      attempts: attemptsMade,
      retries: retriesPerformed,
      error: lastError,
      storageErrorCount: this.getTotalStorageErrorCount(),
    })
    return {
      ok: false,
      charName: input.charName,
      reason: input.reason,
      attempts: attemptsMade,
      retries: retriesPerformed,
      errorMessage: lastError,
    }
  }

  /** Waits until all queued/in-flight saves (including retries) for `charName` complete. */
  async waitForChar(charName: string): Promise<void> {
    const key = canonicalRealmKey(charName)
    while (true) {
      const tail = this.tailByChar.get(key)
      if (tail === undefined) return
      await tail.catch(() => {})
      if (this.tailByChar.get(key) === tail) return
    }
  }

  /** Returns `true` if `charName` currently has any save in flight or queued. */
  hasInFlightForChar(charName: string): boolean {
    return (this.activeCountByChar.get(canonicalRealmKey(charName)) ?? 0) > 0
  }

  /** Waits for all in-flight saves across all characters up to `timeoutMs`. */
  async flushAll(timeoutMs: number): Promise<FlushSavesResult> {
    const deadlineMs = this.clock.nowMs() + Math.max(0, timeoutMs)
    while (this.tailByChar.size > 0) {
      const pending = Array.from(this.tailByChar.values())
      const remainingMs = Math.max(0, deadlineMs - this.clock.nowMs())
      if (remainingMs === 0) {
        return { drained: false, pendingCount: this.totalInFlight }
      }
      let timer: ReturnType<typeof setTimeout> | null = null
      const timedOut = await Promise.race<boolean>([
        Promise.allSettled(pending).then(() => false),
        new Promise<boolean>((resolvePromise) => {
          timer = setTimeout(() => resolvePromise(true), remainingMs)
        }),
      ])
      if (timer !== null) clearTimeout(timer)
      if (timedOut) {
        return { drained: false, pendingCount: this.totalInFlight }
      }
    }
    return { drained: true, pendingCount: 0 }
  }

  /** Number of currently active tracked games for periodic-save coordination. */
  get trackedGameCount(): number {
    return this.lastSavedAtMsByGame.size
  }

  get inFlightCount(): number {
    return this.totalInFlight
  }

  get persistentFailures(): number {
    return this.persistentFailureCount
  }

  get totalRetries(): number {
    return this.totalRetryCount
  }

  get totalSucceeded(): number {
    return this.totalSucceededCount
  }

  get totalSuperseded(): number {
    return this.totalSupersededCount
  }

  /** Deterministic count of save validation & write failures observed by this coordinator. */
  getSaveErrorCount(): number {
    return this.failedSaveAttempts + this.validationErrorCount
  }

  /** Race-free combined storage error count (backend errors vs coordinator-observed save failures). */
  getTotalStorageErrorCount(): number {
    return Math.max(
      this.storage.stats.getStorageErrorCount() + this.validationErrorCount,
      this.failedSaveAttempts + this.validationErrorCount,
    )
  }
}
