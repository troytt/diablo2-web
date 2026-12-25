/**
 * Multi-worker game shard pool scheduler & crash supervisor (`realm-server/scheduler.ts`,
 * SPEC.md §6.2).
 *
 * Responsibilities:
 * - Spawns real OS `node:worker_threads` shards via `new Worker(new URL('./game-worker.ts', import.meta.url), { workerData })`
 *   (or in-process `RealmWorkerHost` when `workerMode === 'inline'`).
 * - Shares a single `SharedArrayBuffer` DRLG bundle across every worker thread (zero copy).
 * - Assigns new games to the least-loaded worker with `< maxGamesPerWorker` games, spawning fresh
 *   workers on demand up to `maxWorkers`.
 * - Supervises every worker for unexpected `error`/`exit` outside graceful shutdown: removes
 *   affected games, rejects pending RPCs, increments `workerCrashCount`, logs structured
 *   `level: "error"` alerts, invokes `onWorkerCrash` recovery hook, and auto-respawns a replacement.
 * - Aggregates per-worker 25 FPS tick latency histograms and overrun telemetry.
 *
 * Strictly erasable TypeScript; zero `execArgv` or banned loader imports (Rule 13).
 */

import { Worker } from 'node:worker_threads'
import {
  RealmDomainError,
  RoomControlError,
  type D2gsRealmCloseGameInfo113c,
  type RealmFileTime113c,
  type RealmSaveReason,
  type RoomControlCommand,
  type RoomControlExecuteResult,
  type RoomControlSnapshot,
} from '../src/server-host/index.ts'
import type { RealmWorkerMode } from './config.ts'
import type { SharedDrlgBundle } from './drlg-loader.ts'
import { RealmWorkerHost, createEmptyTickHistogram, mergeTickHistograms } from './game-worker.ts'
import type { RealmLogger } from './logger.ts'
import type {
  GameWorkerInitData,
  MainToWorkerMessage,
  TickLatencyHistogramSnapshot,
  WorkerClientAuthPayload,
  WorkerCreateGamePayload,
  WorkerInGameWhisperEvent,
  WorkerRealmCallbackPayload,
  WorkerSojSoldEvent,
  WorkerStatsSnapshot,
  WorkerToMainMessage,
  WorkerWorldEventSojNotifyResult,
  WorkerWorldEventTriggerDcloneResult,
} from './worker-protocol.ts'

export type {
  WorkerInGameWhisperEvent,
  WorkerSojSoldEvent,
  WorkerWorldEventSojNotifyResult,
  WorkerWorldEventTriggerDcloneResult,
} from './worker-protocol.ts'

export interface WorkerCrashEvent {
  readonly workerId: number
  readonly threadId: number
  readonly exitCode: number
  readonly errorMessage: string
  readonly affectedGameIds: readonly number[]
}

export interface WorkerRoomControlStateSnapshot {
  readonly paused: boolean
  readonly sandbox: boolean
  readonly locked?: boolean | undefined
  readonly maxPlayers?: number | undefined
  readonly slowMo?: boolean | undefined
}

export interface WorkerSchedulerHandlers {
  readonly onS2cBytes: (gameId: number, clientId: number, bytes: Uint8Array) => void
  readonly onClientRejected: (
    gameId: number,
    clientId: number,
    charName: string,
    code: string,
    message: string,
  ) => void
  readonly onClientDisconnected: (
    gameId: number,
    clientId: number,
    charName: string,
    accountName: string,
    leaveGameFired: boolean,
  ) => void
  readonly onRealmCallback: (workerId: number, payload: WorkerRealmCallbackPayload) => void
  readonly onRoomControlState?: (
    gameId: number,
    paused: boolean,
    sandbox: boolean,
    locked?: boolean | undefined,
    maxPlayers?: number | undefined,
    slowMo?: boolean | undefined,
  ) => void
  readonly onWorldEventSojSold?: (event: WorkerSojSoldEvent) => void
  readonly onInGameWhisper?: ((event: WorkerInGameWhisperEvent) => void) | undefined
  readonly onGameClosed: (workerId: number, gameId: number, info: D2gsRealmCloseGameInfo113c) => void
  readonly onWorkerCrash: (event: WorkerCrashEvent) => Promise<void> | void
}

export interface WorkerSchedulerOptions {
  readonly workerMode: RealmWorkerMode
  readonly maxGamesPerWorker: number
  readonly maxWorkers: number
  readonly minWorkers?: number | undefined
  readonly tickIntervalMs: number
  readonly drlgBundle: SharedDrlgBundle | null
  readonly enableBattleNetEvents: boolean
  readonly ladderSeasonStart: RealmFileTime113c
  readonly emptyGameCheckIntervalMs: number
  readonly emptyGameInitialTimeoutMs?: number | undefined
  readonly emptyGameTimeoutMs?: number | undefined
  readonly workerReadyTimeoutMs?: number | undefined
  readonly workerRpcTimeoutMs?: number | undefined
  readonly workerShutdownTimeoutMs?: number | undefined
  readonly workerCrashRespawnDelayMs?: number | undefined
  readonly workerCrashMaxRespawnDelayMs?: number | undefined
  readonly maxConsecutiveWorkerCrashes?: number | undefined
  readonly workerHealthyResetMs?: number | undefined
  readonly allowTestFaultInjection?: boolean | undefined
  readonly logger: RealmLogger
  readonly handlers: WorkerSchedulerHandlers
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface WorkerSlot {
  readonly workerId: number
  threadId: number
  readonly mode: RealmWorkerMode
  readonly gameIds: Set<number>
  state: 'starting' | 'ready' | 'crashed' | 'stopping' | 'stopped'
  worker: Worker | null
  inlineHost: RealmWorkerHost | null
  readonly pendingRpcs: Map<number, PendingRpc>
  lastStats: WorkerStatsSnapshot
  lastError: Error | null
  readyPromise: Promise<void>
  resolveReady: () => void
  rejectReady: (err: Error) => void
  readyTimer: ReturnType<typeof setTimeout> | null
  healthyResetTimer: ReturnType<typeof setTimeout> | null
}

export interface AssignedGameResult {
  readonly gameId: number
  readonly workerId: number
  readonly threadId: number
  readonly hasFullDrlg: boolean
}

export class WorkerScheduler {
  private readonly workerMode: RealmWorkerMode
  private readonly maxGamesPerWorker: number
  private readonly maxWorkers: number
  private readonly minWorkers: number
  private readonly tickIntervalMs: number
  private readonly drlgBundle: SharedDrlgBundle | null
  private readonly enableBattleNetEvents: boolean
  private readonly ladderSeasonStart: RealmFileTime113c
  private readonly emptyGameCheckIntervalMs: number
  private readonly emptyGameInitialTimeoutMs: number | undefined
  private readonly emptyGameTimeoutMs: number | undefined
  private readonly workerReadyTimeoutMs: number
  private readonly workerRpcTimeoutMs: number
  private readonly workerShutdownTimeoutMs: number
  private readonly workerCrashRespawnDelayMs: number
  private readonly workerCrashMaxRespawnDelayMs: number
  private readonly maxConsecutiveWorkerCrashes: number
  private readonly workerHealthyResetMs: number
  private readonly allowTestFaultInjection: boolean
  private readonly logger: RealmLogger
  private readonly handlers: WorkerSchedulerHandlers

  private readonly workers = new Map<number, WorkerSlot>()
  private readonly gameToWorker = new Map<number, number>()
  private readonly roomControlStateByGameId = new Map<number, WorkerRoomControlStateSnapshot>()
  private readonly respawnTimers = new Set<ReturnType<typeof setTimeout>>()
  private readonly pendingCrashRecoveries = new Set<Promise<void>>()
  private readonly respawnDelayHistoryMs: number[] = []
  private retiredTickHistogram: TickLatencyHistogramSnapshot = createEmptyTickHistogram()
  private nextWorkerId = 0
  private nextRpcId = 1
  private crashCount = 0
  private consecutiveCrashCount = 0
  private respawnCount = 0
  private respawnHalted = false
  private shuttingDown = false

  constructor(options: WorkerSchedulerOptions) {
    this.workerMode = options.workerMode
    this.maxGamesPerWorker = Math.max(1, Math.trunc(options.maxGamesPerWorker))
    this.maxWorkers = Math.max(1, Math.trunc(options.maxWorkers))
    this.minWorkers = Math.max(0, Math.min(this.maxWorkers, Math.trunc(options.minWorkers ?? 0)))
    this.tickIntervalMs = options.tickIntervalMs
    this.drlgBundle = options.drlgBundle
    this.enableBattleNetEvents = options.enableBattleNetEvents
    this.ladderSeasonStart = { ...options.ladderSeasonStart }
    this.emptyGameCheckIntervalMs = options.emptyGameCheckIntervalMs
    this.emptyGameInitialTimeoutMs = options.emptyGameInitialTimeoutMs
    this.emptyGameTimeoutMs = options.emptyGameTimeoutMs
    this.workerReadyTimeoutMs = options.workerReadyTimeoutMs ?? 15_000
    this.workerRpcTimeoutMs = options.workerRpcTimeoutMs ?? 15_000
    this.workerShutdownTimeoutMs = options.workerShutdownTimeoutMs ?? 5_000
    this.workerCrashRespawnDelayMs = options.workerCrashRespawnDelayMs ?? 50
    this.workerCrashMaxRespawnDelayMs = options.workerCrashMaxRespawnDelayMs ?? 30_000
    this.maxConsecutiveWorkerCrashes = options.maxConsecutiveWorkerCrashes ?? 5
    this.workerHealthyResetMs = options.workerHealthyResetMs ?? 10_000
    this.allowTestFaultInjection = options.allowTestFaultInjection === true
    this.logger = options.logger
    this.handlers = options.handlers
  }

  /** Pre-spawns `minWorkers` shards if configured (`minWorkers === 0` uses lazy spawn on first game). */
  async start(): Promise<void> {
    if (this.minWorkers <= 0) return
    const spawns: Promise<void>[] = []
    for (let i = 0; i < this.minWorkers; i++) {
      const slot = this.spawnWorker()
      spawns.push(slot.readyPromise)
    }
    await Promise.all(spawns)
  }

  /**
   * Pure least-loaded worker selection: picks the active worker with `< maxGamesPerWorker` games
   * holding the fewest assigned games (tiebreak: lowest `workerId`), or spawns a new worker if
   * all existing shards are full and `workers.size < maxWorkers`.
   */
  private selectOrSpawnWorker(): WorkerSlot {
    let best: WorkerSlot | null = null
    for (const slot of this.workers.values()) {
      if (slot.state !== 'ready' && slot.state !== 'starting') continue
      if (slot.gameIds.size >= this.maxGamesPerWorker) continue
      if (
        best === null ||
        slot.gameIds.size < best.gameIds.size ||
        (slot.gameIds.size === best.gameIds.size && slot.workerId < best.workerId)
      ) {
        best = slot
      }
    }
    if (best !== null) return best
    if (this.workers.size < this.maxWorkers) {
      return this.spawnWorker()
    }
    throw new RealmDomainError(
      'SERVER_FULL',
      `All ${this.maxWorkers} game worker shard(s) are at capacity (${this.maxGamesPerWorker} games/worker)`,
      503,
    )
  }

  private spawnWorker(): WorkerSlot {
    const workerId = this.nextWorkerId++
    let resolveReady!: () => void
    let rejectReady!: (err: Error) => void
    const readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res
      rejectReady = rej
    })
    // Avoid unhandled rejection if a worker dies before any caller awaits `readyPromise` (e.g. respawn).
    readyPromise.catch(() => {})

    const sharedDrlgBytes = this.drlgBundle !== null ? this.drlgBundle.binByteLength : 0
    const slot: WorkerSlot = {
      workerId,
      threadId: 0,
      mode: this.workerMode,
      gameIds: new Set(),
      state: 'starting',
      worker: null,
      inlineHost: null,
      pendingRpcs: new Map(),
      lastStats: {
        workerId,
        threadId: 0,
        mode: this.workerMode,
        state: 'starting',
        activeGames: 0,
        activeClients: 0,
        gameIds: [],
        histogram: createEmptyTickHistogram(),
        sharedDrlgBytes,
        games: [],
      },
      lastError: null,
      readyPromise,
      resolveReady,
      rejectReady,
      readyTimer: null,
      healthyResetTimer: null,
    }
    this.workers.set(workerId, slot)

    const initData: GameWorkerInitData = {
      workerId,
      tickIntervalMs: this.tickIntervalMs,
      drlgBundle:
        this.drlgBundle !== null
          ? {
              manifestJson: this.drlgBundle.manifestJson,
              sharedBinBuffer: this.drlgBundle.sharedBinBuffer,
            }
          : null,
      enableBattleNetEvents: this.enableBattleNetEvents,
      ladderSeasonStart: { ...this.ladderSeasonStart },
      emptyGameCheckIntervalMs: this.emptyGameCheckIntervalMs,
      ...(this.emptyGameInitialTimeoutMs !== undefined
        ? { emptyGameInitialTimeoutMs: this.emptyGameInitialTimeoutMs }
        : {}),
      ...(this.emptyGameTimeoutMs !== undefined
        ? { emptyGameTimeoutMs: this.emptyGameTimeoutMs }
        : {}),
      allowTestFaultInjection: this.allowTestFaultInjection,
    }

    if (this.workerMode === 'inline') {
      const inlineHost = new RealmWorkerHost({
        init: initData,
        threadId: 0,
        mode: 'inline',
        postMessage: (msg) => {
          this.handleWorkerMessage(slot, msg)
        },
        onCrashRequest: (exitCode) => {
          this.handleUnexpectedWorkerExit(
            slot,
            exitCode,
            new Error(`Injected inline worker crash (code ${exitCode})`),
          )
        },
      })
      slot.inlineHost = inlineHost
      inlineHost.emitReady()
      this.logger.info('scheduler', 'Started inline game shard', {
        workerId,
        mode: 'inline',
        sharedDrlgBytes,
      })
      return slot
    }

    slot.readyTimer = setTimeout(() => {
      if (slot.state === 'starting') {
        const err = new Error(`Worker ${workerId} failed to emit ready within ${this.workerReadyTimeoutMs}ms`)
        slot.lastError = err
        slot.rejectReady(err)
        if (slot.worker !== null) {
          void slot.worker.terminate().catch(() => {})
        }
        this.handleUnexpectedWorkerExit(slot, 1, err)
      }
    }, this.workerReadyTimeoutMs)

    const workerUrl = new URL('./game-worker.ts', import.meta.url)
    const worker = new Worker(workerUrl, { workerData: initData })
    slot.worker = worker
    slot.threadId = worker.threadId

    worker.on('message', (msg: WorkerToMainMessage) => {
      this.handleWorkerMessage(slot, msg)
    })
    worker.on('error', (err: Error) => {
      slot.lastError = err
      void worker.terminate().catch(() => {})
      this.handleUnexpectedWorkerExit(slot, 1, err)
    })
    worker.on('exit', (code: number) => {
      if (!this.shuttingDown && slot.state !== 'stopping' && slot.state !== 'stopped') {
        this.handleUnexpectedWorkerExit(
          slot,
          code,
          slot.lastError ?? new Error(`Worker ${workerId} exited unexpectedly with code ${code}`),
        )
      } else {
        slot.state = 'stopped'
      }
    })

    this.logger.info('scheduler', 'Spawned worker_threads game shard', {
      workerId,
      threadId: worker.threadId,
      mode: 'thread',
      sharedDrlgBytes,
    })
    return slot
  }

  private postToSlot(slot: WorkerSlot, msg: MainToWorkerMessage, transfer?: readonly ArrayBuffer[]): void {
    if (slot.mode === 'inline') {
      slot.inlineHost?.handleMessage(msg)
      return
    }
    if (slot.worker === null) return
    if (transfer !== undefined && transfer.length > 0) {
      slot.worker.postMessage(msg, [...transfer])
    } else {
      slot.worker.postMessage(msg)
    }
  }

  private sendRpc<T>(
    slot: WorkerSlot,
    buildMsg: (reqId: number) => MainToWorkerMessage,
    timeoutMs = this.workerRpcTimeoutMs,
    allowWhileStopping = false,
  ): Promise<T> {
    if (
      slot.state === 'crashed' ||
      slot.state === 'stopped' ||
      (slot.state === 'stopping' && !allowWhileStopping)
    ) {
      return Promise.reject(
        new RealmDomainError('SERVER_FULL', `Worker ${slot.workerId} is no longer running`, 503),
      )
    }
    const reqId = this.nextRpcId++
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (slot.pendingRpcs.delete(reqId)) {
          rejectPromise(new Error(`Worker ${slot.workerId} RPC ${reqId} timed out after ${timeoutMs}ms`))
        }
      }, timeoutMs)
      slot.pendingRpcs.set(reqId, {
        resolve: (val) => resolvePromise(val as T),
        reject: rejectPromise,
        timer,
      })
      try {
        this.postToSlot(slot, buildMsg(reqId))
      } catch (err) {
        if (slot.pendingRpcs.delete(reqId)) {
          clearTimeout(timer)
          rejectPromise(err instanceof Error ? err : new Error(String(err)))
        }
      }
    })
  }

  private handleWorkerMessage(slot: WorkerSlot, msg: WorkerToMainMessage): void {
    if (slot.state === 'crashed' || slot.state === 'stopped') return
    switch (msg.type) {
      case 'ready': {
        if (slot.readyTimer !== null) {
          clearTimeout(slot.readyTimer)
          slot.readyTimer = null
        }
        slot.threadId = msg.threadId
        if (slot.state === 'starting') {
          slot.state = 'ready'
          // Reset consecutive crash backoff only after the worker remains healthy for workerHealthyResetMs.
          if (slot.healthyResetTimer === null && this.consecutiveCrashCount > 0) {
            const healthyTimer: ReturnType<typeof setTimeout> = setTimeout(() => {
              slot.healthyResetTimer = null
              if (!this.shuttingDown && slot.state === 'ready') {
                this.consecutiveCrashCount = 0
                this.respawnHalted = false
              }
            }, this.workerHealthyResetMs)
            if (typeof healthyTimer === 'object' && healthyTimer !== null && 'unref' in healthyTimer) {
              healthyTimer.unref()
            }
            slot.healthyResetTimer = healthyTimer
          }
        }
        slot.lastStats = {
          ...slot.lastStats,
          threadId: msg.threadId,
          state: slot.state,
          sharedDrlgBytes: msg.sharedDrlgBytes,
        }
        slot.resolveReady()
        break
      }
      case 'rpc_ok': {
        const pending = slot.pendingRpcs.get(msg.reqId)
        if (pending !== undefined) {
          slot.pendingRpcs.delete(msg.reqId)
          clearTimeout(pending.timer)
          pending.resolve(msg.value)
        }
        break
      }
      case 'rpc_err': {
        const pending = slot.pendingRpcs.get(msg.reqId)
        if (pending !== undefined) {
          slot.pendingRpcs.delete(msg.reqId)
          clearTimeout(pending.timer)
          if (
            msg.code === 'SANDBOX_REQUIRED' ||
            msg.code === 'SANDBOX_IRREVERSIBLE' ||
            msg.code === 'CONFIRMATION_REQUIRED' ||
            msg.code === 'CONTROL_NOT_IMPLEMENTED' ||
            msg.code === 'INSUFFICIENT_PERMISSION'
          ) {
            const rcStatus =
              msg.code === 'SANDBOX_REQUIRED'
                ? 409
                : msg.code === 'CONTROL_NOT_IMPLEMENTED'
                  ? 501
                  : msg.code === 'INSUFFICIENT_PERMISSION'
                    ? 403
                    : 400
            pending.reject(new RoomControlError(msg.code, msg.message, rcStatus))
            break
          }
          if (msg.code === 'ROOM_LOCKED') {
            pending.reject(
              new RealmDomainError('BAD_REQUEST', msg.message, 409, { apiCode: 'ROOM_LOCKED' }),
            )
            break
          }
          const status =
            msg.code === 'GAME_NOT_FOUND'
              ? 404
              : msg.code === 'GAME_FULL' || msg.code === 'GAME_ALREADY_EXISTS'
                ? 409
                : msg.code === 'BAD_REQUEST'
                  ? 400
                  : 500
          const domainCode =
            msg.code === 'GAME_NOT_FOUND' ||
            msg.code === 'GAME_FULL' ||
            msg.code === 'GAME_ALREADY_EXISTS' ||
            msg.code === 'BAD_REQUEST'
              ? msg.code
              : 'INTERNAL_ERROR'
          pending.reject(new RealmDomainError(domainCode, msg.message, status))
        }
        break
      }
      case 's2c_bytes':
        this.handlers.onS2cBytes(msg.gameId, msg.clientId, msg.bytes)
        break
      case 'client_rejected':
        this.handlers.onClientRejected(msg.gameId, msg.clientId, msg.charName, msg.code, msg.message)
        break
      case 'client_disconnected':
        this.handlers.onClientDisconnected(
          msg.gameId,
          msg.clientId,
          msg.charName,
          msg.accountName,
          msg.leaveGameFired,
        )
        break
      case 'realm_cb':
        this.handlers.onRealmCallback(slot.workerId, msg.payload)
        break
      case 'room_control_state':
        this.roomControlStateByGameId.set(msg.gameId, {
          paused: msg.paused,
          sandbox: msg.sandbox,
          ...(msg.locked !== undefined ? { locked: msg.locked } : {}),
          ...(msg.maxPlayers !== undefined ? { maxPlayers: msg.maxPlayers } : {}),
          ...(msg.slowMo !== undefined ? { slowMo: msg.slowMo } : {}),
        })
        this.handlers.onRoomControlState?.(
          msg.gameId,
          msg.paused,
          msg.sandbox,
          msg.locked,
          msg.maxPlayers,
          msg.slowMo,
        )
        break
      case 'world_event_soj_sold':
        this.handlers.onWorldEventSojSold?.({
          workerId: slot.workerId,
          gameId: msg.gameId,
          clientId: msg.clientId,
          charName: msg.charName,
          accountName: msg.accountName,
          itemId: msg.itemId,
        })
        break
      case 'ingame_whisper':
        this.handlers.onInGameWhisper?.({
          workerId: slot.workerId,
          gameId: msg.gameId,
          clientId: msg.clientId,
          charName: msg.charName,
          accountName: msg.accountName,
          isReply: msg.isReply,
          ...(msg.target !== undefined ? { target: msg.target } : {}),
          ...(msg.targetTooLong === true ? { targetTooLong: true } : {}),
          text: msg.text,
          ...(msg.usageError !== undefined ? { usageError: msg.usageError } : {}),
        })
        break
      case 'game_closed':
        slot.gameIds.delete(msg.gameId)
        this.roomControlStateByGameId.delete(msg.gameId)
        if (this.gameToWorker.get(msg.gameId) === slot.workerId) {
          this.gameToWorker.delete(msg.gameId)
        }
        this.handlers.onGameClosed(slot.workerId, msg.gameId, msg.info)
        break
      case 'worker_stats':
        slot.lastStats = msg.stats
        break
      case 'tick_overrun':
        this.logger.warn('scheduler', 'Worker tick exceeded 25 FPS budget', {
          workerId: msg.workerId,
          durationMs: msg.durationMs,
          budgetMs: msg.budgetMs,
          activeGames: msg.activeGames,
          overrunCount: msg.overrunCount,
        })
        break
      case 'worker_log':
        this.logger.log(msg.level, 'game-worker', msg.msg, msg.fields)
        break
    }
  }

  private handleUnexpectedWorkerExit(slot: WorkerSlot, exitCode: number, err: Error | null): void {
    if (slot.state === 'crashed' || slot.state === 'stopping' || slot.state === 'stopped') {
      return
    }
    slot.state = 'crashed'
    if (slot.readyTimer !== null) {
      clearTimeout(slot.readyTimer)
      slot.readyTimer = null
    }
    if (slot.healthyResetTimer !== null) {
      clearTimeout(slot.healthyResetTimer)
      slot.healthyResetTimer = null
    }
    const errorMessage = err !== null ? err.message : `Worker exited with code ${exitCode}`
    slot.rejectReady(err ?? new Error(errorMessage))

    const affectedGameIds = Array.from(slot.gameIds)
    slot.gameIds.clear()
    for (const gid of affectedGameIds) {
      this.roomControlStateByGameId.delete(gid)
      if (this.gameToWorker.get(gid) === slot.workerId) {
        this.gameToWorker.delete(gid)
      }
    }
    const finalHist =
      slot.mode === 'inline' && slot.inlineHost !== null
        ? slot.inlineHost.getStatsSnapshot().histogram
        : slot.lastStats.histogram
    this.retiredTickHistogram = mergeTickHistograms([this.retiredTickHistogram, finalHist])
    this.workers.delete(slot.workerId)

    for (const [reqId, pending] of slot.pendingRpcs.entries()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(`Worker ${slot.workerId} crashed during RPC ${reqId}: ${errorMessage}`))
    }
    slot.pendingRpcs.clear()

    this.crashCount++
    this.consecutiveCrashCount++
    this.logger.error('scheduler', 'ALERT: game worker exited unexpectedly', {
      alert: 'WORKER_CRASH',
      workerId: slot.workerId,
      threadId: slot.threadId,
      exitCode,
      affectedGameIds,
      workerCrashCount: this.crashCount,
      consecutiveCrashCount: this.consecutiveCrashCount,
      error: errorMessage,
    })

    const recoveryPromise = Promise.resolve()
      .then(() =>
        this.handlers.onWorkerCrash({
          workerId: slot.workerId,
          threadId: slot.threadId,
          exitCode,
          errorMessage,
          affectedGameIds,
        }),
      )
      .catch((recErr: unknown) => {
        this.logger.error('scheduler', 'Worker crash recovery handler threw an error', {
          workerId: slot.workerId,
          error: recErr instanceof Error ? recErr.message : String(recErr),
        })
      })
      .finally(() => {
        this.pendingCrashRecoveries.delete(recoveryPromise)
      })
    this.pendingCrashRecoveries.add(recoveryPromise)

    this.scheduleReplacementRespawn(slot.workerId)
  }

  private scheduleReplacementRespawn(crashedWorkerId: number): void {
    if (this.shuttingDown || this.workers.size >= this.maxWorkers) return
    if (this.consecutiveCrashCount >= this.maxConsecutiveWorkerCrashes) {
      this.respawnHalted = true
      this.logger.error('scheduler', 'ALERT: halting worker auto-respawn after consecutive crashes', {
        alert: 'WORKER_RESPAWN_HALTED',
        crashedWorkerId,
        consecutiveCrashCount: this.consecutiveCrashCount,
        maxConsecutiveWorkerCrashes: this.maxConsecutiveWorkerCrashes,
        workerCrashCount: this.crashCount,
      })
      return
    }
    const exponent = Math.min(20, Math.max(0, this.consecutiveCrashCount - 1))
    const delayMs = Math.min(
      this.workerCrashMaxRespawnDelayMs,
      this.workerCrashRespawnDelayMs * Math.pow(2, exponent),
    )
    this.respawnDelayHistoryMs.push(delayMs)
    if (this.respawnDelayHistoryMs.length > 64) {
      this.respawnDelayHistoryMs.shift()
    }

    const doRespawn = (): void => {
      if (this.shuttingDown || this.workers.size >= this.maxWorkers) return
      try {
        const replacement = this.spawnWorker()
        this.respawnCount++
        this.logger.info('scheduler', 'Spawned replacement game worker after crash', {
          crashedWorkerId,
          replacementWorkerId: replacement.workerId,
          replacementThreadId: replacement.threadId,
          backoffDelayMs: delayMs,
        })
      } catch (spawnErr) {
        this.crashCount++
        this.consecutiveCrashCount++
        this.logger.error('scheduler', 'Failed to spawn replacement game worker', {
          alert: 'WORKER_RESPAWN_FAILED',
          crashedWorkerId,
          consecutiveCrashCount: this.consecutiveCrashCount,
          error: spawnErr instanceof Error ? spawnErr.message : String(spawnErr),
        })
        this.scheduleReplacementRespawn(crashedWorkerId)
      }
    }

    if (delayMs <= 0) {
      doRespawn()
    } else {
      const timer = setTimeout(() => {
        this.respawnTimers.delete(timer)
        doRespawn()
      }, delayMs)
      this.respawnTimers.add(timer)
    }
  }

  private getSlotForGame(gameId: number): WorkerSlot | null {
    const workerId = this.gameToWorker.get(gameId)
    if (workerId === undefined) return null
    const slot = this.workers.get(workerId)
    if (slot === undefined || slot.state === 'crashed' || slot.state === 'stopped') return null
    return slot
  }

  async createGame(payload: WorkerCreateGamePayload): Promise<AssignedGameResult> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503)
    }
    const slot = this.selectOrSpawnWorker()
    // Reserve capacity synchronously before any await so concurrent creates shard evenly.
    slot.gameIds.add(payload.gameId)
    this.gameToWorker.set(payload.gameId, slot.workerId)
    let rpcSent = false
    try {
      if (slot.state !== 'ready') {
        await slot.readyPromise
      }
      if (this.shuttingDown || slot.state !== 'ready') {
        throw new RealmDomainError('SERVER_FULL', 'Game worker is unavailable or shutting down', 503)
      }
      rpcSent = true
      const res = await this.sendRpc<{
        readonly gameId: number
        readonly workerId: number
        readonly threadId: number
        readonly hasFullDrlg: boolean
      }>(slot, (reqId) => ({
        type: 'create_game',
        reqId,
        game: payload,
      }))
      return res
    } catch (err) {
      slot.gameIds.delete(payload.gameId)
      if (this.gameToWorker.get(payload.gameId) === slot.workerId) {
        this.gameToWorker.delete(payload.gameId)
      }
      if (rpcSent && slot.state === 'ready' && !(err instanceof RealmDomainError)) {
        // Best-effort cleanup if create_game RPC timed out while worker finished constructing it.
        try {
          this.postToSlot(slot, { type: 'end_game', reqId: this.nextRpcId++, gameId: payload.gameId })
        } catch {
          // ignore
        }
      }
      throw err
    }
  }

  async attachClient(gameId: number, auth: WorkerClientAuthPayload): Promise<void> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null || slot.state === 'stopping') {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game ${gameId} is no longer active`, 404)
    }
    if (slot.state !== 'ready') {
      await slot.readyPromise
    }
    if (this.shuttingDown || slot.state !== 'ready') {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game ${gameId} is no longer active`, 404)
    }
    // Posted synchronously when already ready so subsequent c2s/disconnect preserve strict FIFO.
    await this.sendRpc(slot, (reqId) => ({
      type: 'attach_client',
      reqId,
      gameId,
      auth,
    }))
  }

  sendC2sBytes(gameId: number, clientId: number, bytes: Uint8Array): boolean {
    const slot = this.getSlotForGame(gameId)
    if (slot === null || slot.state !== 'ready' || bytes.byteLength === 0) return false
    const copy = bytes.slice()
    const transfer = slot.mode === 'thread' ? [copy.buffer] : undefined
    try {
      this.postToSlot(slot, { type: 'c2s_bytes', gameId, clientId, bytes: copy }, transfer)
      return true
    } catch (err) {
      this.logger.warn('scheduler', 'Failed to post c2s_bytes to worker', {
        workerId: slot.workerId,
        gameId,
        clientId,
        error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  disconnectClient(gameId: number, clientId: number): boolean {
    const slot = this.getSlotForGame(gameId)
    if (slot === null || slot.state !== 'ready') return false
    try {
      this.postToSlot(slot, { type: 'disconnect_client', gameId, clientId })
      return true
    } catch (err) {
      this.logger.warn('scheduler', 'Failed to post disconnect_client to worker', {
        workerId: slot.workerId,
        gameId,
        clientId,
        error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  deliverCharacter(
    gameId: number,
    clientId: number,
    playerData: number,
    playerInfo: RealmFileTime113c,
    d2sBytes: Uint8Array | null,
  ): boolean {
    const slot = this.getSlotForGame(gameId)
    if (slot === null || slot.state !== 'ready') return false
    const copy = d2sBytes !== null ? d2sBytes.slice() : null
    const transfer = slot.mode === 'thread' && copy !== null ? [copy.buffer] : undefined
    try {
      this.postToSlot(
        slot,
        {
          type: 'deliver_char',
          gameId,
          clientId,
          playerData: playerData >>> 0,
          playerInfo,
          d2sBytes: copy,
        },
        transfer,
      )
      return true
    } catch (err) {
      this.logger.warn('scheduler', 'Failed to post deliver_char to worker', {
        workerId: slot.workerId,
        gameId,
        clientId,
        error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  async kickClient(gameId: number, clientId: number): Promise<boolean> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) return false
    return await this.sendRpc<boolean>(slot, (reqId) => ({
      type: 'kick_client',
      reqId,
      gameId,
      clientId,
    }))
  }

  async endGame(gameId: number, saveReason?: RealmSaveReason): Promise<boolean> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) return false
    return await this.sendRpc<boolean>(slot, (reqId) => ({
      type: 'end_game',
      reqId,
      gameId,
      ...(saveReason !== undefined ? { saveReason } : {}),
    }))
  }

  async endAllGames(): Promise<void> {
    const gameIds = Array.from(this.gameToWorker.keys())
    await Promise.allSettled(gameIds.map((gid) => this.endGame(gid)))
  }

  async broadcastChat(
    gameId: number,
    clientId: number | 'all',
    message: string,
    opts?: {
      readonly chatType?: number | undefined
      readonly color?: number | undefined
      readonly senderName?: string | undefined
    },
  ): Promise<number> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) return 0
    return await this.sendRpc<number>(slot, (reqId) => ({
      type: 'broadcast_chat',
      reqId,
      gameId,
      clientId,
      message,
      ...(opts?.chatType !== undefined ? { chatType: opts.chatType } : {}),
      ...(opts?.color !== undefined ? { color: opts.color } : {}),
      ...(opts?.senderName !== undefined ? { senderName: opts.senderName } : {}),
    }))
  }

  async saveAllPlayers(gameId: number): Promise<number> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) return 0
    return await this.sendRpc<number>(slot, (reqId) => ({
      type: 'save_all',
      reqId,
      gameId,
    }))
  }

  async getRoomControls(gameId: number): Promise<RoomControlSnapshot> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game ${gameId} is not active`, 404)
    }
    return await this.sendRpc<RoomControlSnapshot>(slot, (reqId) => ({
      type: 'room_control_get',
      reqId,
      gameId,
    }))
  }

  async executeRoomControl(
    gameId: number,
    command: RoomControlCommand,
  ): Promise<RoomControlExecuteResult> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game ${gameId} is not active`, 404)
    }
    return await this.sendRpc<RoomControlExecuteResult>(slot, (reqId) => ({
      type: 'room_control_exec',
      reqId,
      gameId,
      command,
    }))
  }

  async notifyWorldEventSoj(
    gameId: number,
    sojCount: number,
    emitS2c0x26: boolean,
  ): Promise<WorkerWorldEventSojNotifyResult> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null || slot.state !== 'ready') {
      return { accepted: false, deliveredClients: 0 }
    }
    try {
      return await this.sendRpc<WorkerWorldEventSojNotifyResult>(slot, (reqId) => ({
        type: 'world_event_soj_notify',
        reqId,
        gameId,
        sojCount,
        emitS2c0x26,
      }))
    } catch (err) {
      this.logger.warn('scheduler', 'World event SoJ notification RPC failed', {
        workerId: slot.workerId,
        gameId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { accepted: false, deliveredClients: 0 }
    }
  }

  async triggerWorldEventDclone(
    gameId: number,
    opts: {
      readonly sojCount?: number | undefined
      readonly forceRearm?: boolean | undefined
      readonly emitS2c0x26: boolean
      readonly allowSandbox?: boolean | undefined
    },
  ): Promise<WorkerWorldEventTriggerDcloneResult> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null || slot.state !== 'ready') {
      return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
    }
    try {
      return await this.sendRpc<WorkerWorldEventTriggerDcloneResult>(slot, (reqId) => ({
        type: 'world_event_trigger_dclone',
        reqId,
        gameId,
        ...(opts.sojCount !== undefined ? { sojCount: opts.sojCount } : {}),
        ...(opts.forceRearm !== undefined ? { forceRearm: opts.forceRearm } : {}),
        emitS2c0x26: opts.emitS2c0x26,
        ...(opts.allowSandbox !== undefined ? { allowSandbox: opts.allowSandbox } : {}),
      }))
    } catch (err) {
      this.logger.warn('scheduler', 'World event DClone trigger RPC failed', {
        workerId: slot.workerId,
        gameId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
    }
  }

  /** Returns latest cached stats snapshot for all active workers (live for inline shards). */
  getWorkerStats(): readonly WorkerStatsSnapshot[] {
    const out: WorkerStatsSnapshot[] = []
    const ordered = Array.from(this.workers.values()).sort((a, b) => a.workerId - b.workerId)
    for (const slot of ordered) {
      if (slot.mode === 'inline' && slot.inlineHost !== null) {
        slot.lastStats = slot.inlineHost.getStatsSnapshot()
      }
      out.push({
        ...slot.lastStats,
        state: slot.state,
        activeGames: slot.gameIds.size,
        gameIds: Array.from(slot.gameIds),
      })
    }
    return out
  }

  /** Queries every ready worker shard (or only `targetWorkerId`) for fresh telemetry. */
  async refreshWorkerStats(
    timeoutMs = 2_000,
    targetWorkerId?: number,
  ): Promise<readonly WorkerStatsSnapshot[]> {
    const ordered = Array.from(this.workers.values())
      .filter((slot) => targetWorkerId === undefined || slot.workerId === targetWorkerId)
      .sort((a, b) => a.workerId - b.workerId)
    await Promise.allSettled(
      ordered.map(async (slot) => {
        if (slot.mode === 'inline' && slot.inlineHost !== null) {
          slot.lastStats = slot.inlineHost.getStatsSnapshot()
          return
        }
        if (slot.state !== 'ready') return
        const snap = await this.sendRpc<WorkerStatsSnapshot>(
          slot,
          (reqId) => ({ type: 'stats_req', reqId }),
          timeoutMs,
        )
        slot.lastStats = snap
      }),
    )
    return this.getWorkerStats()
  }

  getWorkerIdForGame(gameId: number): number | undefined {
    return this.gameToWorker.get(gameId)
  }

  getRoomControlState(gameId: number): WorkerRoomControlStateSnapshot | undefined {
    return this.roomControlStateByGameId.get(gameId)
  }

  get activeWorkerCount(): number {
    return this.workers.size
  }

  get workerCrashCount(): number {
    return this.crashCount
  }

  get consecutiveCrashes(): number {
    return this.consecutiveCrashCount
  }

  get isRespawnHalted(): boolean {
    return this.respawnHalted
  }

  get scheduledRespawnDelaysMs(): readonly number[] {
    return [...this.respawnDelayHistoryMs]
  }

  get workerRespawnCount(): number {
    return this.respawnCount
  }

  /** Returns accumulated tick latency histogram from all retired (crashed) workers. */
  getRetiredTickHistogram(): TickLatencyHistogramSnapshot {
    return {
      ...this.retiredTickHistogram,
      labels: [...this.retiredTickHistogram.labels],
      counts: [...this.retiredTickHistogram.counts],
    }
  }

  /** Awaits any currently running crash-recovery handlers. */
  async waitForCrashRecoveries(): Promise<void> {
    while (this.pendingCrashRecoveries.size > 0) {
      await Promise.allSettled(Array.from(this.pendingCrashRecoveries))
    }
  }

  /**
   * Test-only fault injection: triggers a genuine abnormal exit on `workerId`.
   * Throws unless `allowTestFaultInjection === true`.
   */
  async forceCrashWorkerForTest(workerId: number, exitCode = 42): Promise<void> {
    if (!this.allowTestFaultInjection) {
      throw new Error('forceCrashWorkerForTest is disabled (set allowTestFaultInjection: true)')
    }
    const slot = this.workers.get(workerId)
    if (slot === undefined) {
      throw new Error(`Worker ${workerId} not found`)
    }
    if (slot.mode === 'inline') {
      slot.inlineHost?.handleMessage({ type: 'debug_crash', exitCode })
      await this.waitForCrashRecoveries()
      return
    }
    const worker = slot.worker
    if (worker === null) return
    await new Promise<void>((resolveExit) => {
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(fallbackTimer)
        resolveExit()
      }
      worker.once('exit', finish)
      const fallbackTimer = setTimeout(() => {
        void worker.terminate().finally(finish)
      }, 1_000)
      try {
        worker.postMessage({ type: 'debug_crash', exitCode } satisfies MainToWorkerMessage)
      } catch {
        void worker.terminate().finally(finish)
      }
    })
    await this.waitForCrashRecoveries()
  }

  /** Gracefully stops all worker shards (sending `shutdown` RPC first, then terminating threads). */
  async shutdown(): Promise<void> {
    this.shuttingDown = true
    for (const timer of this.respawnTimers) {
      clearTimeout(timer)
    }
    this.respawnTimers.clear()

    const slots = Array.from(this.workers.values())
    await Promise.allSettled(
      slots.map(async (slot) => {
        if (slot.state === 'crashed' || slot.state === 'stopped') return
        const wasStarting = slot.state === 'starting'
        slot.state = 'stopping'
        if (slot.readyTimer !== null) {
          clearTimeout(slot.readyTimer)
          slot.readyTimer = null
        }
        if (slot.healthyResetTimer !== null) {
          clearTimeout(slot.healthyResetTimer)
          slot.healthyResetTimer = null
        }
        slot.rejectReady(new Error('Scheduler shutting down'))
        if (slot.mode === 'inline') {
          slot.inlineHost?.dispose()
          slot.state = 'stopped'
          return
        }
        if (!wasStarting) {
          try {
            await this.sendRpc(
              slot,
              (reqId) => ({ type: 'shutdown', reqId }),
              this.workerShutdownTimeoutMs,
              true,
            )
          } catch {
            // Proceed to terminate worker thread.
          }
        }
        if (slot.worker !== null) {
          try {
            await slot.worker.terminate()
          } catch {
            // Already exited.
          }
        }
        slot.state = 'stopped'
      }),
    )

    for (const slot of slots) {
      for (const pending of slot.pendingRpcs.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Scheduler shutting down'))
      }
      slot.pendingRpcs.clear()
      slot.gameIds.clear()
    }
    this.workers.clear()
    this.gameToWorker.clear()
    this.roomControlStateByGameId.clear()
    await this.waitForCrashRecoveries()
  }
}
