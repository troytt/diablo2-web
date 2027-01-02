/**
 * Game shard worker (`realm-server/game-worker.ts`, SPEC.md §6.2).
 *
 * Hosts up to `maxGamesPerWorker` (default 12) `D2gsKernelBridge113c` closed-realm instances
 * sharing a single `SharedArrayBuffer`-backed 5-Act DRLG bundle, stepped on a drift-compensated
 * 25 FPS (40ms) tick timer with fixed-bucket latency histogram & overrun telemetry.
 *
 * Enforces host-delegated 1.13c realm rules on `C2S 0x68`:
 * - `version === 0x0D` (`u32 LE` at byte offset `+8`)
 * - exact per-socket `dwToken` (`+1`), `wGameId` (`+5`), and `charName` (`+21`) binding
 * - max players cap (`<= 8`)
 *
 * Exports reusable `RealmWorkerHost` + `TickLatencyTracker` (used directly in `'inline'` mode and
 * inside real OS `node:worker_threads` workers when loaded via `new Worker(new URL('./game-worker.ts', import.meta.url))`).
 * Strictly erasable TypeScript; zero `execArgv` or banned loader imports (Rule 13).
 */

import { isMainThread, parentPort, threadId, workerData, type MessagePort } from 'node:worker_threads'
import './hydrate-monstats.ts'
import {
  D2gsC2sFramer,
  REALM_GAME_PROTOCOL_VERSION_113C,
  TypedEmitter,
  defaultTextCodec,
  type ByteStream,
  type CloseReason,
} from '../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  RoomControlController,
  RoomControlError,
  canonicalRealmKey,
  createRoomControlKernelAdapter113c,
  parseInGameWhisperInput,
  type D2gsRealmHost113c,
  type DrlgBundleData113c,
  type RealmFileTime113c,
  type RealmSaveReason,
  type RoomControlCommand,
} from '../src/server-host/index.ts'
import { toDrlgBundleData } from './drlg-loader.ts'
import {
  TICK_HISTOGRAM_BOUNDS_MS,
  TICK_HISTOGRAM_LABELS,
  type GameWorkerInitData,
  type MainToWorkerMessage,
  type TickLatencyHistogramSnapshot,
  type WorkerClientAuthPayload,
  type WorkerCreateGamePayload,
  type WorkerGameRuntimeInfo,
  type WorkerPlayerRuntimeInfo,
  type WorkerStatsSnapshot,
  type WorkerToMainMessage,
  type WorkerWorldEventSojNotifyResult,
  type WorkerWorldEventTriggerDcloneResult,
} from './worker-protocol.ts'

const ACT_TOWN_AREA_IDS: readonly number[] = [1, 40, 75, 103, 109]
const HISTOGRAM_SAMPLE_RING_SIZE = 256
const STATS_PUSH_INTERVAL_TICKS = 25
const OVERRUN_LOG_MIN_INTERVAL_MS = 1_000
const C2S_0X68_LENGTH = 37
const C2S_0X68_NAME_OFFSET = 21
const C2S_0X68_NAME_LEN = 16
const MAX_CATCHUP_TICKS = 4
// Strict C2S framer buffer ceilings to prevent unterminated variable-length packet OOM (C5).
const MAX_PRE_LOGON_FRAMER_INPUT_BYTES = 256
const MAX_PRE_LOGON_FRAMER_TAIL_BYTES = 64
const MAX_POST_LOGON_FRAMER_INPUT_BYTES = 65_536 + 4_096
const MAX_POST_LOGON_FRAMER_TAIL_BYTES = 4_096
const MAX_WHISPERS_PER_C2S_BATCH = 16

function findZeroByte(buf: Uint8Array, start: number): number {
  for (let i = start; i < buf.byteLength; i++) {
    if (buf[i] === 0) return i
  }
  return -1
}

/** Fixed-bucket tick duration histogram + bounded rolling percentile tracker. */
export class TickLatencyTracker {
  private readonly budgetMs: number
  private readonly counts: number[] = [0, 0, 0, 0, 0, 0, 0]
  private readonly ring = new Float64Array(HISTOGRAM_SAMPLE_RING_SIZE)
  private ringCursor = 0
  private ringFilled = 0
  private tickCount = 0
  private overrunCount = 0
  private totalDurationMs = 0
  private maxDurationMs = 0

  constructor(budgetMs: number) {
    this.budgetMs = budgetMs
  }

  /** Records one tick duration in milliseconds; returns `true` when it overran `budgetMs`. */
  record(rawDurationMs: number): boolean {
    const durationMs = Number.isFinite(rawDurationMs) && rawDurationMs >= 0 ? rawDurationMs : 0
    let bucketIdx: number = TICK_HISTOGRAM_BOUNDS_MS.length
    for (let i = 0; i < TICK_HISTOGRAM_BOUNDS_MS.length; i++) {
      if (durationMs < TICK_HISTOGRAM_BOUNDS_MS[i]!) {
        bucketIdx = i
        break
      }
    }
    this.counts[bucketIdx] = (this.counts[bucketIdx] ?? 0) + 1
    this.tickCount++
    this.totalDurationMs += durationMs
    if (durationMs > this.maxDurationMs) {
      this.maxDurationMs = durationMs
    }
    this.ring[this.ringCursor] = durationMs
    this.ringCursor = (this.ringCursor + 1) % HISTOGRAM_SAMPLE_RING_SIZE
    if (this.ringFilled < HISTOGRAM_SAMPLE_RING_SIZE) {
      this.ringFilled++
    }
    const isOverrun = durationMs > this.budgetMs
    if (isOverrun) {
      this.overrunCount++
    }
    return isOverrun
  }

  get totalOverruns(): number {
    return this.overrunCount
  }

  get totalTicks(): number {
    return this.tickCount
  }

  snapshot(): TickLatencyHistogramSnapshot {
    if (this.tickCount === 0 || this.ringFilled === 0) {
      return createEmptyTickHistogram()
    }
    const samples: number[] = new Array<number>(this.ringFilled)
    for (let i = 0; i < this.ringFilled; i++) {
      samples[i] = this.ring[i]!
    }
    samples.sort((a, b) => a - b)
    const pick = (q: number): number => {
      const idx = Math.min(samples.length - 1, Math.max(0, Math.ceil(q * samples.length) - 1))
      return roundMs(samples[idx]!)
    }
    return {
      labels: [...TICK_HISTOGRAM_LABELS],
      counts: [...this.counts],
      tickCount: this.tickCount,
      overrunCount: this.overrunCount,
      totalDurationMs: roundMs(this.totalDurationMs),
      avgMs: roundMs(this.totalDurationMs / this.tickCount),
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      p99Ms: pick(0.99),
      maxMs: roundMs(this.maxDurationMs),
    }
  }
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function createEmptyTickHistogram(): TickLatencyHistogramSnapshot {
  return {
    labels: [...TICK_HISTOGRAM_LABELS],
    counts: [0, 0, 0, 0, 0, 0, 0],
    tickCount: 0,
    overrunCount: 0,
    totalDurationMs: 0,
    avgMs: 0,
    p50Ms: 0,
    p95Ms: 0,
    p99Ms: 0,
    maxMs: 0,
  }
}

/** Aggregates per-worker tick latency histograms for server-wide status telemetry. */
export function mergeTickHistograms(
  snapshots: readonly TickLatencyHistogramSnapshot[],
): TickLatencyHistogramSnapshot {
  if (snapshots.length === 0) return createEmptyTickHistogram()
  const counts = [0, 0, 0, 0, 0, 0, 0]
  let tickCount = 0
  let overrunCount = 0
  let totalDurationMs = 0
  let maxMs = 0
  let p50Ms = 0
  let p95Ms = 0
  let p99Ms = 0
  for (const s of snapshots) {
    for (let i = 0; i < counts.length; i++) {
      counts[i] = (counts[i] ?? 0) + (s.counts[i] ?? 0)
    }
    tickCount += s.tickCount
    overrunCount += s.overrunCount
    const snapTotalMs =
      s.totalDurationMs !== undefined && Number.isFinite(s.totalDurationMs) && s.totalDurationMs >= 0
        ? s.totalDurationMs
        : Number.isFinite(s.avgMs) && s.avgMs >= 0 && Number.isFinite(s.tickCount) && s.tickCount >= 0
          ? s.avgMs * s.tickCount
          : 0
    if (Number.isFinite(snapTotalMs) && snapTotalMs >= 0) {
      totalDurationMs += snapTotalMs
    }
    if (s.maxMs > maxMs) maxMs = s.maxMs
    if (s.p50Ms > p50Ms) p50Ms = s.p50Ms
    if (s.p95Ms > p95Ms) p95Ms = s.p95Ms
    if (s.p99Ms > p99Ms) p99Ms = s.p99Ms
  }
  return {
    labels: [...TICK_HISTOGRAM_LABELS],
    counts,
    tickCount,
    overrunCount,
    totalDurationMs: roundMs(totalDurationMs),
    avgMs: tickCount > 0 ? roundMs(totalDurationMs / tickCount) : 0,
    p50Ms: roundMs(p50Ms),
    p95Ms: roundMs(p95Ms),
    p99Ms: roundMs(p99Ms),
    maxMs: roundMs(maxMs),
  }
}

/** In-worker `ByteStream` bridging a single client's IPC bytes into `D2gsKernelBridge113c`. */
class WorkerClientByteStream implements ByteStream {
  readonly label: string
  private readonly onS2c: (bytes: Uint8Array) => void
  private readonly onClosed: () => void
  private readonly dataEmitter = new TypedEmitter<Uint8Array>()
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private closed = false

  constructor(label: string, onS2c: (bytes: Uint8Array) => void, onClosed: () => void) {
    this.label = label
    this.onS2c = onS2c
    this.onClosed = onClosed
  }

  get isClosed(): boolean {
    return this.closed
  }

  write(bytes: Uint8Array): void {
    if (this.closed || bytes.byteLength === 0) return
    this.onS2c(bytes.slice())
  }

  pushInbound(bytes: Uint8Array): void {
    if (this.closed || bytes.byteLength === 0) return
    this.dataEmitter.emit(bytes)
  }

  notifyRemoteDisconnect(): void {
    if (this.closed) return
    this.closed = true
    this.closeEmitter.emit({ kind: 'remote', code: 1000 })
    this.dataEmitter.clear()
    this.closeEmitter.clear()
    this.onClosed()
  }

  close(codeOrReason?: number | string | CloseReason): void {
    if (this.closed) return
    this.closed = true
    const reason: CloseReason =
      typeof codeOrReason === 'object' && codeOrReason !== null
        ? codeOrReason
        : typeof codeOrReason === 'number'
          ? { kind: 'local', code: codeOrReason }
          : typeof codeOrReason === 'string'
            ? { kind: 'local', reason: codeOrReason }
            : { kind: 'local' }
    this.closeEmitter.emit(reason)
    this.dataEmitter.clear()
    this.closeEmitter.clear()
    this.onClosed()
  }

  onData(cb: (chunk: Uint8Array) => void): () => void {
    if (this.closed) return () => {}
    return this.dataEmitter.on(cb)
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    if (this.closed) {
      cb({ kind: 'local' })
      return () => {}
    }
    return this.closeEmitter.on(cb)
  }
}

interface HostedClient {
  readonly clientId: number
  readonly auth: WorkerClientAuthPayload
  readonly stream: WorkerClientByteStream
  readonly framer: D2gsC2sFramer
  logonValidated: boolean
  tokenConsumed: boolean
  entered: boolean
  leaveGameFired: boolean
  disconnectNotified: boolean
  charClass: number
  level: number
  areaId: number
  rttMs: number
}

interface HostedGame {
  readonly gameId: number
  readonly name: string
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly initialMaxPlayers: number
  maxPlayers: number
  readonly bridge: D2gsKernelBridge113c
  readonly controls: RoomControlController
  readonly clients: Map<number, HostedClient>
  readonly saveReasonStack: RealmSaveReason[]
  active0x68ClientId: number | null
  totalEnterCount: number
  hadAnyPlayer: boolean
  emptySinceMs: number
  lastEmptyCheckMs: number
  slowMoSkipTick: boolean
  lastEmittedPaused: boolean
  lastEmittedSandbox: boolean
  lastEmittedLocked: boolean
  lastEmittedMaxPlayers: number
  lastEmittedSlowMo: boolean
  closed: boolean
}

function parseC2s0x68CharName(pkt: Uint8Array): string | null {
  let end = -1
  for (let i = 0; i < C2S_0X68_NAME_LEN; i++) {
    if (pkt[C2S_0X68_NAME_OFFSET + i] === 0) {
      end = i
      break
    }
  }
  if (end <= 0) return null
  let name = ''
  for (let i = 0; i < end; i++) {
    name += String.fromCharCode(pkt[C2S_0X68_NAME_OFFSET + i]!)
  }
  return name
}

export interface RealmWorkerHostOptions {
  readonly init: GameWorkerInitData
  readonly threadId: number
  readonly mode: 'thread' | 'inline'
  readonly postMessage: (msg: WorkerToMainMessage, transfer?: readonly ArrayBuffer[]) => void
  readonly onCrashRequest?: ((exitCode: number) => void) | undefined
  readonly nowPerfMs?: (() => number) | undefined
  readonly nowEpochMs?: (() => number) | undefined
  readonly autoStartTimer?: boolean | undefined
}

/**
 * Reusable shard host powering both real OS `worker_threads` (`mode: 'thread'`) and
 * in-process test mode (`mode: 'inline'`).
 */
export class RealmWorkerHost {
  private readonly workerId: number
  private readonly hostThreadId: number
  private readonly mode: 'thread' | 'inline'
  private readonly tickIntervalMs: number
  private readonly drlgBundleData: DrlgBundleData113c | undefined
  private readonly sharedDrlgBytes: number
  private readonly enableBattleNetEvents: boolean
  private readonly ladderSeasonStart: RealmFileTime113c
  private readonly emptyGameCheckIntervalMs: number
  private readonly emptyGameInitialTimeoutMs: number | undefined
  private readonly emptyGameTimeoutMs: number | undefined
  private readonly allowTestFaultInjection: boolean
  private readonly emit: (msg: WorkerToMainMessage, transfer?: readonly ArrayBuffer[]) => void
  private readonly onCrashRequest?: ((exitCode: number) => void) | undefined
  private readonly nowPerfMs: () => number
  private readonly nowEpochMs: () => number
  private readonly autoStartTimer: boolean

  private readonly games = new Map<number, HostedGame>()
  private readonly latency: TickLatencyTracker
  private tickTimer: ReturnType<typeof setTimeout> | null = null
  private nextTickTargetPerfMs = 0
  private lastOverrunLogPerfMs = -Infinity
  private ticksSinceStatsPush = 0
  private disposed = false

  constructor(options: RealmWorkerHostOptions) {
    const init = options.init
    this.workerId = init.workerId
    this.hostThreadId = options.threadId
    this.mode = options.mode
    this.tickIntervalMs = init.tickIntervalMs
    this.drlgBundleData = toDrlgBundleData(init.drlgBundle)
    this.sharedDrlgBytes = init.drlgBundle !== null ? init.drlgBundle.sharedBinBuffer.byteLength : 0
    this.enableBattleNetEvents = init.enableBattleNetEvents === true
    this.ladderSeasonStart = {
      lo: init.ladderSeasonStart.lo >>> 0,
      hi: init.ladderSeasonStart.hi >>> 0,
    }
    this.emptyGameCheckIntervalMs = init.emptyGameCheckIntervalMs
    this.emptyGameInitialTimeoutMs = init.emptyGameInitialTimeoutMs
    this.emptyGameTimeoutMs = init.emptyGameTimeoutMs
    this.allowTestFaultInjection = init.allowTestFaultInjection === true
    this.emit = options.postMessage
    this.onCrashRequest = options.onCrashRequest
    this.nowPerfMs = options.nowPerfMs ?? (() => performance.now())
    this.nowEpochMs = options.nowEpochMs ?? (() => Date.now())
    this.autoStartTimer = options.autoStartTimer ?? true
    this.latency = new TickLatencyTracker(this.tickIntervalMs)
  }

  emitReady(): void {
    this.emit({
      type: 'ready',
      workerId: this.workerId,
      threadId: this.hostThreadId,
      sharedDrlgBytes: this.sharedDrlgBytes,
    })
  }

  handleMessage(msg: MainToWorkerMessage): void {
    if (this.disposed) return
    switch (msg.type) {
      case 'create_game':
        this.handleCreateGame(msg.reqId, msg.game)
        break
      case 'attach_client':
        this.handleAttachClient(msg.reqId, msg.gameId, msg.auth)
        break
      case 'c2s_bytes':
        this.handleC2sBytes(msg.gameId, msg.clientId, msg.bytes)
        break
      case 'disconnect_client':
        this.handleDisconnectClient(msg.gameId, msg.clientId)
        break
      case 'deliver_char':
        this.handleDeliverChar(
          msg.gameId,
          msg.clientId,
          msg.playerData,
          msg.playerInfo,
          msg.d2sBytes,
        )
        break
      case 'kick_client':
        this.handleKickClient(msg.reqId, msg.gameId, msg.clientId)
        break
      case 'end_game':
        this.handleEndGame(msg.reqId, msg.gameId, msg.saveReason)
        break
      case 'broadcast_chat':
        this.handleBroadcastChat(msg)
        break
      case 'save_all':
        this.handleSaveAll(msg.reqId, msg.gameId)
        break
      case 'room_control_get':
        this.handleRoomControlGet(msg.reqId, msg.gameId)
        break
      case 'room_control_exec':
        this.handleRoomControlExec(msg.reqId, msg.gameId, msg.command)
        break
      case 'world_event_soj_notify':
        this.handleWorldEventSojNotify(msg)
        break
      case 'world_event_trigger_dclone':
        this.handleWorldEventTriggerDclone(msg)
        break
      case 'stats_req':
        this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: this.getStatsSnapshot() })
        break
      case 'shutdown':
        this.handleShutdown(msg.reqId)
        break
      case 'debug_crash':
        if (this.allowTestFaultInjection) {
          const code = typeof msg.exitCode === 'number' && Number.isInteger(msg.exitCode) && msg.exitCode > 0
            ? msg.exitCode
            : 42
          this.disposed = true
          this.stopTickTimer()
          if (this.onCrashRequest !== undefined) {
            this.onCrashRequest(code)
          }
        }
        break
    }
  }

  /** Steps every active game once, recording tick latency & handling empty-game reclamation. */
  stepAllGamesOnce(nowEpochMs = this.nowEpochMs()): { readonly durationMs: number; readonly overrun: boolean } {
    const startPerf = this.nowPerfMs()
    const snapshot = Array.from(this.games.values())
    for (const game of snapshot) {
      if (game.closed || game.bridge.isClosed) continue
      try {
        game.controls.checkExpirations(nowEpochMs)
        this.emitRoomControlStateIfChanged(game)
        if (game.controls.isPaused) {
          game.bridge.pumpSystemOnlyWhilePaused()
        } else if (game.controls.isSlowMo) {
          game.slowMoSkipTick = !game.slowMoSkipTick
          if (game.slowMoSkipTick) {
            game.bridge.pumpInboundQueues()
          } else {
            game.bridge.stepFrame()
            if (game.controls.hasActiveTickHandlers) {
              game.controls.onFrameTick(game.bridge.frame, nowEpochMs)
            }
          }
        } else {
          game.slowMoSkipTick = false
          game.bridge.stepFrame()
          if (game.controls.hasActiveTickHandlers) {
            game.controls.onFrameTick(game.bridge.frame, nowEpochMs)
          }
        }
        this.emitRoomControlStateIfChanged(game)
      } catch (err) {
        this.emit({
          type: 'worker_log',
          level: 'error',
          msg: 'Unhandled exception stepping game frame; closing affected game',
          fields: {
            workerId: this.workerId,
            gameId: game.gameId,
            error: err instanceof Error ? err.message : String(err),
          },
        })
        this.endGameInternal(game, 'shutdown')
        continue
      }

      if (!game.closed && nowEpochMs - game.lastEmptyCheckMs >= this.emptyGameCheckIntervalMs) {
        game.lastEmptyCheckMs = nowEpochMs
        this.checkEmptyGame(game, nowEpochMs)
      }
    }

    const durationMs = this.nowPerfMs() - startPerf
    const overrun = this.latency.record(durationMs)
    if (overrun && startPerf - this.lastOverrunLogPerfMs >= OVERRUN_LOG_MIN_INTERVAL_MS) {
      this.lastOverrunLogPerfMs = startPerf
      this.emit({
        type: 'tick_overrun',
        workerId: this.workerId,
        durationMs: roundMs(durationMs),
        budgetMs: this.tickIntervalMs,
        activeGames: this.games.size,
        overrunCount: this.latency.totalOverruns,
      })
    }

    this.ticksSinceStatsPush++
    if (this.ticksSinceStatsPush >= STATS_PUSH_INTERVAL_TICKS) {
      this.ticksSinceStatsPush = 0
      this.emit({ type: 'worker_stats', stats: this.getStatsSnapshot() })
    }

    if (this.games.size === 0) {
      this.stopTickTimer()
    }
    return { durationMs, overrun }
  }

  getStatsSnapshot(): WorkerStatsSnapshot {
    let activeClients = 0
    const gameIds: number[] = []
    const gamesInfo: WorkerGameRuntimeInfo[] = []
    for (const game of this.games.values()) {
      if (game.closed) continue
      gameIds.push(game.gameId)
      const players: WorkerPlayerRuntimeInfo[] = []
      for (const client of game.clients.values()) {
        if (client.disconnectNotified) continue
        activeClients++
        players.push({
          clientId: client.clientId,
          charName: client.auth.charName,
          accountName: client.auth.accountName,
          charClass: client.charClass,
          level: client.level,
          areaId: client.areaId,
          rttMs: client.rttMs,
          entered: client.entered,
        })
      }
      gamesInfo.push({
        gameId: game.gameId,
        name: game.name,
        frame: game.bridge.frame,
        playerCount: players.filter((p) => p.entered).length,
        hasFullDrlg: game.bridge.hasFullDrlg,
        sandbox: game.controls.isSandbox,
        paused: game.controls.isPaused,
        locked: game.controls.isLocked,
        maxPlayers: game.maxPlayers,
        slowMo: game.controls.isSlowMo,
        activeModifierCount: game.controls.activeModifierCount,
        ...(this.enableBattleNetEvents
          ? {
              diabloWalks: game.bridge.battleNetEvents.worldEvent.diabloWalks,
              dcloneSpawned: game.bridge.battleNetEvents.worldEvent.dcloneSpawned,
            }
          : {}),
        players,
      })
    }
    return {
      workerId: this.workerId,
      threadId: this.hostThreadId,
      mode: this.mode,
      state: this.disposed ? 'stopped' : 'ready',
      activeGames: gameIds.length,
      activeClients,
      gameIds,
      histogram: this.latency.snapshot(),
      sharedDrlgBytes: this.sharedDrlgBytes,
      games: gamesInfo,
    }
  }

  get gameCount(): number {
    return this.games.size
  }

  /** Computes the next drift-compensated timer delay after finishing a tick. */
  computeNextTickDelayMs(afterPerfMs: number): number {
    this.nextTickTargetPerfMs += this.tickIntervalMs
    if (this.nextTickTargetPerfMs < afterPerfMs - this.tickIntervalMs * MAX_CATCHUP_TICKS) {
      // Snap forward after extreme stall to prevent runaway catch-up bursts.
      this.nextTickTargetPerfMs = afterPerfMs
    }
    return Math.max(0, Math.round(this.nextTickTargetPerfMs - afterPerfMs))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopTickTimer()
    for (const game of Array.from(this.games.values())) {
      this.endGameInternal(game, 'shutdown')
    }
    this.games.clear()
  }

  private ensureTickTimer(): void {
    if (!this.autoStartTimer || this.disposed || this.tickTimer !== null || this.games.size === 0) {
      return
    }
    this.nextTickTargetPerfMs = this.nowPerfMs() + this.tickIntervalMs
    this.tickTimer = setTimeout(() => {
      this.onTickTimer()
    }, this.tickIntervalMs)
  }

  private stopTickTimer(): void {
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer)
      this.tickTimer = null
    }
  }

  private onTickTimer(): void {
    this.tickTimer = null
    if (this.disposed || this.games.size === 0) return
    this.stepAllGamesOnce()
    if (this.disposed || this.games.size === 0) return
    const delayMs = this.computeNextTickDelayMs(this.nowPerfMs())
    this.tickTimer = setTimeout(() => {
      this.onTickTimer()
    }, delayMs)
  }

  private checkEmptyGame(game: HostedGame, nowEpochMs: number): void {
    if (game.clients.size > 0) {
      game.emptySinceMs = 0
      game.bridge.checkEmptyGameLifetime(nowEpochMs)
      return
    }
    const extendedUntilMs = game.controls.emptyExtendedUntilMs
    if (
      game.controls.keepEmptyAlive ||
      (extendedUntilMs !== null && nowEpochMs < extendedUntilMs)
    ) {
      game.emptySinceMs = 0
      game.bridge.getRoomControlBridgeAccess().resetEmptySinceTimer()
      return
    }
    if (game.emptySinceMs === 0) {
      game.emptySinceMs = nowEpochMs
    }
    // Optional fast test overrides; when unset, strictly enforce stock D2Game.#10024.
    const overrideMs = game.hadAnyPlayer ? this.emptyGameTimeoutMs : this.emptyGameInitialTimeoutMs
    if (overrideMs !== undefined && nowEpochMs - game.emptySinceMs >= overrideMs) {
      this.endGameInternal(game, 'shutdown')
      return
    }
    // Stock 1.13c D2Game.#10024 check (closes and fires `closeGame` callback when due).
    game.saveReasonStack.push('shutdown')
    try {
      game.bridge.checkEmptyGameLifetime(nowEpochMs)
    } finally {
      game.saveReasonStack.pop()
    }
  }

  private resolveCurrentSaveReason(game: HostedGame, d2sBytes: Uint8Array): RealmSaveReason {
    if (game.saveReasonStack.length > 0) {
      return game.saveReasonStack[game.saveReasonStack.length - 1]!
    }
    const statusFlags = d2sBytes.byteLength > 0x24 ? d2sBytes[0x24]! : 0
    if ((statusFlags & 0x0c) === 0x0c) {
      return 'hc_death'
    }
    return 'periodic'
  }

  private handleCreateGame(reqId: number, payload: WorkerCreateGamePayload): void {
    if (this.games.has(payload.gameId)) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_ALREADY_EXISTS',
        message: `Game ${payload.gameId} already exists on worker ${this.workerId}`,
      })
      return
    }

    const nowMs = this.nowEpochMs()
    const maxPlayers = Math.max(1, Math.min(8, Math.trunc(payload.maxPlayers)))
    let hostedRef: HostedGame | null = null

    const realmHost: D2gsRealmHost113c = {
      setGameData: () => payload.gameData >>> 0,
      getLadderSeasonStart: () => ({ ...this.ladderSeasonStart }),
      findPlayerToken: (charName, token, logonGameId) => {
        const game = hostedRef
        if (game === null || game.closed) return null
        if (game.active0x68ClientId === null) return null
        const client = game.clients.get(game.active0x68ClientId)
        if (client === undefined || client.tokenConsumed || client.disconnectNotified) return null
        if (canonicalRealmKey(charName) !== canonicalRealmKey(client.auth.charName)) return null
        if ((token >>> 0) !== (client.auth.gameToken >>> 0)) return null
        if ((logonGameId & 0xffff) !== (game.gameId & 0xffff)) return null
        let activeOthers = 0
        for (const other of game.clients.values()) {
          if (other !== client && !other.disconnectNotified && (other.tokenConsumed || other.entered)) {
            activeOthers++
          }
        }
        if (activeOthers >= game.maxPlayers) return null
        client.tokenConsumed = true
        return {
          accountName: client.auth.accountName,
          playerData: client.auth.playerData >>> 0,
        }
      },
      getDatabaseCharacter: (clientId, charName, accountName) => {
        const game = hostedRef
        const client = game?.clients.get(clientId >>> 0)
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'get_char',
            gameId: payload.gameId,
            clientId: clientId >>> 0,
            charName,
            accountName,
            playerData: client?.auth.playerData ?? 0,
          },
        })
      },
      saveDatabaseCharacter: (info) => {
        const game = hostedRef
        // Sandbox isolation (Issue #2201): never persist .d2s progress from a sandbox room.
        if (game !== null && game.controls.isSandbox) {
          this.emit({
            type: 'realm_cb',
            workerId: this.workerId,
            payload: {
              cb: 'save_unchanged',
              gameId: payload.gameId,
              gameData: info.gameData,
              charName: info.charName,
              accountName: info.accountName,
            },
          })
          return
        }
        const reason: RealmSaveReason =
          game !== null ? this.resolveCurrentSaveReason(game, info.d2sBytes) : 'leave'
        const copy = info.d2sBytes.slice()
        const transfer = this.mode === 'thread' ? [copy.buffer] : undefined
        this.emit(
          {
            type: 'realm_cb',
            workerId: this.workerId,
            payload: {
              cb: 'save_char',
              gameId: payload.gameId,
              gameData: info.gameData,
              charName: info.charName,
              accountName: info.accountName,
              playerData: info.playerData,
              reason,
              d2sBytes: copy,
            },
          },
          transfer,
        )
      },
      saveUnchanged: (info) => {
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'save_unchanged',
            gameId: payload.gameId,
            gameData: info.gameData,
            charName: info.charName,
            accountName: info.accountName,
          },
        })
      },
      unlockDatabaseCharacter: (info) => {
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'unlock_char',
            gameId: payload.gameId,
            info,
          },
        })
      },
      enterGame: (info) => {
        const game = hostedRef
        const targetKey = canonicalRealmKey(info.charName)
        let matched: HostedClient | undefined
        if (game !== null) {
          game.hadAnyPlayer = true
          game.totalEnterCount++
          game.emptySinceMs = 0
          for (const c of game.clients.values()) {
            if (canonicalRealmKey(c.auth.charName) === targetKey) {
              matched = c
              c.entered = true
              c.charClass = info.charClass
              c.level = info.level
              break
            }
          }
        }
        if (game !== null && game.controls.isSandbox && matched !== undefined) {
          game.bridge.sendSystemChatMessage(
            matched.clientId,
            '[Sandbox] This room is in Sandbox Mode. Progress will NOT be saved to your character or ladder.',
            { chatType: 0x04, color: 0x04, senderName: '' },
          )
        }
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'enter_game',
            gameId: payload.gameId,
            clientId: matched?.clientId ?? 0,
            accountName: matched?.auth.accountName ?? '',
            areaId: matched?.areaId ?? game?.bridge.currentAreaId ?? 1,
            info,
          },
        })
      },
      leaveGame: (info) => {
        const game = hostedRef
        const client = game?.clients.get(info.clientId >>> 0)
        if (client !== undefined) {
          client.leaveGameFired = true
          client.entered = false
        }
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'leave_game',
            gameId: payload.gameId,
            info,
          },
        })
      },
      updateCharacterLadder: (info) => {
        const game = hostedRef
        if (game !== null && game.controls.isSandbox) {
          return
        }
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'update_ladder',
            gameId: payload.gameId,
            info,
          },
        })
      },
      updateGameInformation: (info) => {
        const game = hostedRef
        if (game !== null) {
          const targetKey = canonicalRealmKey(info.charName)
          for (const c of game.clients.values()) {
            if (canonicalRealmKey(c.auth.charName) === targetKey) {
              c.level = info.level
              break
            }
          }
        }
        this.emit({
          type: 'realm_cb',
          workerId: this.workerId,
          payload: {
            cb: 'level_up',
            gameId: payload.gameId,
            info,
          },
        })
      },
      closeGame: (info) => {
        const game = hostedRef
        if (game === null || game.closed) return
        game.closed = true
        game.controls.dispose()
        for (const c of Array.from(game.clients.values())) {
          this.notifyClientDisconnected(game, c)
        }
        game.clients.clear()
        this.games.delete(game.gameId)
        this.emit({
          type: 'game_closed',
          workerId: this.workerId,
          gameId: payload.gameId,
          info,
        })
        if (this.games.size === 0) {
          this.stopTickTimer()
        }
      },
    }

    try {
      const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
        realmHost,
        captureOutboxes: false,
        gameId: payload.gameId & 0xffff,
        gameName: payload.name,
        gamePassword: payload.password ?? '',
        gameDescription: payload.description ?? '',
        difficulty: payload.difficulty,
        expansion: payload.expansion,
        hardcore: payload.hardcore,
        ladder: payload.ladder,
        maxRealmClients: maxPlayers,
        initSeed: payload.initSeed >>> 0,
        objectSeed: payload.objectSeed >>> 0,
        enableBattleNetEvents: this.enableBattleNetEvents,
        ...(this.enableBattleNetEvents
          ? {
              onBattleNetSojSold: (info) => {
                const game = hostedRef
                if (game === null || game.closed || !game.expansion || game.controls.isSandbox) {
                  return true
                }
                this.emit({
                  type: 'world_event_soj_sold',
                  workerId: this.workerId,
                  gameId: payload.gameId,
                  clientId: info.clientId,
                  charName: info.charName,
                  accountName: info.accountName,
                  itemId: info.itemId,
                })
                return true
              },
            }
          : {}),
        ...(this.drlgBundleData !== undefined ? { drlgBundleData: this.drlgBundleData } : {}),
        onAreaChange: (areaId) => {
          const game = hostedRef
          if (game !== null && game.clients.size === 1) {
            const only = game.clients.values().next()
            if (!only.done) {
              only.value.areaId = areaId
            }
          }
        },
      })

      bridge.onUncompressedS2CPacket((pkt) => {
        const game = hostedRef
        if (game === null) return
        const client = game.clients.get(pkt.clientId >>> 0)
        if (client === undefined) return
        // S2C 0x03 LoadAct: byte 1 is act index 0..4.
        if (pkt.opcode === 0x03 && pkt.bytes.byteLength >= 2) {
          const act = pkt.bytes[1]!
          client.areaId = ACT_TOWN_AREA_IDS[act] ?? 1
        }
      })

      const controlsAdapter = createRoomControlKernelAdapter113c(bridge)
      const controls = new RoomControlController(controlsAdapter, undefined, {
        initialMaxPlayers: maxPlayers,
        forceSaveAllPlayers: () => {
          const game = hostedRef
          if (game === null || game.closed || game.controls.isSandbox) {
            return 0
          }
          game.saveReasonStack.push('periodic')
          try {
            return game.bridge.saveAllPlayers()
          } finally {
            game.saveReasonStack.pop()
          }
        },
        onMaxPlayersChanged: (nextMaxPlayers: number) => {
          const game = hostedRef
          if (game === null || game.closed) return
          game.maxPlayers = Math.max(1, Math.min(8, Math.trunc(nextMaxPlayers)))
        },
        onLockedChanged: (_locked: boolean) => {
          // State diff emitted by `emitRoomControlStateIfChanged` after execute/tick.
        },
        onEmptyLifetimeExtended: (_extendedUntilMs: number | null, _keepEmptyAlive: boolean) => {
          const game = hostedRef
          if (game === null || game.closed) return
          game.emptySinceMs = 0
          game.bridge.getRoomControlBridgeAccess().resetEmptySinceTimer()
        },
      })
      const hosted: HostedGame = {
        gameId: payload.gameId,
        name: payload.name,
        difficulty: payload.difficulty,
        expansion: payload.expansion,
        initialMaxPlayers: maxPlayers,
        maxPlayers,
        bridge,
        controls,
        clients: new Map(),
        saveReasonStack: [],
        active0x68ClientId: null,
        totalEnterCount: 0,
        hadAnyPlayer: false,
        emptySinceMs: nowMs,
        lastEmptyCheckMs: nowMs,
        slowMoSkipTick: false,
        lastEmittedPaused: false,
        lastEmittedSandbox: false,
        lastEmittedLocked: false,
        lastEmittedMaxPlayers: maxPlayers,
        lastEmittedSlowMo: false,
        closed: false,
      }
      hostedRef = hosted
      this.games.set(payload.gameId, hosted)
      this.ensureTickTimer()
      this.emit({
        type: 'rpc_ok',
        reqId,
        value: {
          gameId: payload.gameId,
          workerId: this.workerId,
          threadId: this.hostThreadId,
          hasFullDrlg: bridge.hasFullDrlg,
        },
      })
    } catch (err) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_CREATE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private handleAttachClient(
    reqId: number,
    gameId: number,
    auth: WorkerClientAuthPayload,
  ): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed || game.bridge.isClosed) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_NOT_FOUND',
        message: `Game ${gameId} is not active on worker ${this.workerId}`,
      })
      return
    }
    if (game.controls.isLocked) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'ROOM_LOCKED',
        message: `Game "${game.name}" is locked by administrator`,
      })
      return
    }
    if (game.clients.size >= game.maxPlayers) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_FULL',
        message: `Game ${game.name} is full (${game.maxPlayers}/${game.maxPlayers})`,
      })
      return
    }

    let clientRef: HostedClient | null = null
    const stream = new WorkerClientByteStream(
      `realm-g${gameId}-c${auth.clientId}`,
      (bytes) => {
        const transfer =
          this.mode === 'thread' && bytes.buffer instanceof ArrayBuffer ? [bytes.buffer] : undefined
        this.emit(
          {
            type: 's2c_bytes',
            gameId,
            clientId: auth.clientId,
            bytes,
          },
          transfer,
        )
      },
      () => {
        if (clientRef !== null) {
          this.notifyClientDisconnected(game, clientRef)
        }
      },
    )

    const client: HostedClient = {
      clientId: auth.clientId,
      auth,
      stream,
      framer: new D2gsC2sFramer(),
      logonValidated: false,
      tokenConsumed: false,
      entered: false,
      leaveGameFired: false,
      disconnectNotified: false,
      charClass: auth.charClass,
      level: 1,
      areaId: 1,
      rttMs: 0,
    }
    clientRef = client
    game.clients.set(auth.clientId, client)
    game.emptySinceMs = 0

    try {
      // `attachClientStream` with `wireFormat: 'compressed'` immediately emits raw `[0xAF, 0x01]`
      // on Queue 0 via `stream.write`, which is delivered as `/ws/game` DATA seq=1.
      game.bridge.attachClientStream(stream, {
        clientId: auth.clientId,
        address: auth.address,
        defaultCharName: auth.charName,
        defaultCharClass: auth.charClass,
        wireFormat: 'compressed',
        sendCompressionGreeting: true,
        deferJoinTick: true,
      })
      this.emit({ type: 'rpc_ok', reqId, value: { clientId: auth.clientId } })
    } catch (err) {
      game.clients.delete(auth.clientId)
      if (game.clients.size === 0) {
        game.emptySinceMs = this.nowEpochMs()
      }
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_JOIN_FAILED',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private rejectAndDropClient(
    game: HostedGame,
    client: HostedClient,
    code: string,
    message: string,
  ): void {
    client.framer.reset()
    this.emit({
      type: 'client_rejected',
      gameId: game.gameId,
      clientId: client.clientId,
      charName: client.auth.charName,
      code,
      message,
    })
    game.saveReasonStack.push('kick')
    try {
      try {
        game.bridge.kickClient(client.clientId)
      } catch (err) {
        this.emit({
          type: 'worker_log',
          level: 'warn',
          msg: 'Error kicking rejected client from bridge',
          fields: {
            workerId: this.workerId,
            gameId: game.gameId,
            clientId: client.clientId,
            error: err instanceof Error ? err.message : String(err),
          },
        })
      }
      try {
        client.stream.close({ kind: 'local', reason: code })
      } catch (err) {
        this.emit({
          type: 'worker_log',
          level: 'warn',
          msg: 'Error closing rejected client stream',
          fields: {
            workerId: this.workerId,
            gameId: game.gameId,
            clientId: client.clientId,
            error: err instanceof Error ? err.message : String(err),
          },
        })
      }
    } finally {
      game.saveReasonStack.pop()
    }
    this.notifyClientDisconnected(game, client)
  }

  private handleC2sBytes(gameId: number, clientId: number, bytes: Uint8Array): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) return
    const client = game.clients.get(clientId)
    if (client === undefined || client.disconnectNotified || client.stream.isClosed) return

    // Enforce bounded framer input ceiling BEFORE buffering untrusted bytes (C5).
    const inputCap = client.logonValidated
      ? MAX_POST_LOGON_FRAMER_INPUT_BYTES
      : MAX_PRE_LOGON_FRAMER_INPUT_BYTES
    if (client.framer.bufferedBytes + bytes.byteLength > inputCap) {
      this.rejectAndDropClient(
        game,
        client,
        'PROTOCOL_ERROR',
        'C2S framer buffer limit exceeded',
      )
      return
    }

    let packets: Uint8Array[]
    try {
      packets = client.framer.push(bytes)
    } catch (err) {
      this.rejectAndDropClient(
        game,
        client,
        'PROTOCOL_ERROR',
        `Malformed C2S D2GS stream: ${err instanceof Error ? err.message : String(err)}`,
      )
      return
    }

    // Enforce strict post-extraction partial-packet tail ceiling (prevents unterminated 0x15 OOM).
    const initialTailCap = client.logonValidated
      ? MAX_POST_LOGON_FRAMER_TAIL_BYTES
      : MAX_PRE_LOGON_FRAMER_TAIL_BYTES
    if (client.framer.bufferedBytes > initialTailCap) {
      this.rejectAndDropClient(
        game,
        client,
        'PROTOCOL_ERROR',
        'C2S framer buffer limit exceeded',
      )
      return
    }

    let emittedWhispersInBatch = 0
    for (const pkt of packets) {
      if (game.closed || client.disconnectNotified || client.stream.isClosed) break
      if (pkt.byteLength === 0) continue
      const opcode = pkt[0]!

      if (opcode === 0x68) {
        if (client.logonValidated) {
          this.rejectAndDropClient(game, client, 'PROTOCOL_ERROR', 'Duplicate C2S 0x68 GameLogon')
          return
        }
        if (pkt.byteLength !== C2S_0X68_LENGTH) {
          this.rejectAndDropClient(
            game,
            client,
            'PROTOCOL_ERROR',
            `Invalid C2S 0x68 length ${pkt.byteLength} (expected ${C2S_0X68_LENGTH})`,
          )
          return
        }
        const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength)
        const dwToken = view.getUint32(1, true) >>> 0
        const wGameId = view.getUint16(5, true) & 0xffff
        const charClass = pkt[7]!
        // Exact 1.13c C2S 0x68 layout: u8 0x68 | u32 dwToken (+1) | u16 wGameId (+5) | u8 charClass (+7) | u32 version (+8) | ... | u8 locale (+20) | char[16] name (+21)
        const version = view.getUint32(8, true) >>> 0
        const locale = pkt[20]!
        if (version !== REALM_GAME_PROTOCOL_VERSION_113C) {
          this.rejectAndDropClient(
            game,
            client,
            'GAME_VERSION_MISMATCH',
            `Unsupported D2GS client version 0x${version.toString(16)} (expected 0x0d)`,
          )
          return
        }
        if (charClass >= 7 || charClass !== client.auth.charClass) {
          this.rejectAndDropClient(
            game,
            client,
            'INVALID_GAME_TICKET',
            `C2S 0x68 charClass ${charClass} does not match authenticated character class`,
          )
          return
        }
        if (locale >= 0x0d) {
          this.rejectAndDropClient(
            game,
            client,
            'PROTOCOL_ERROR',
            `Invalid C2S 0x68 locale 0x${locale.toString(16)}`,
          )
          return
        }
        const charName = parseC2s0x68CharName(pkt)
        if (
          charName === null ||
          canonicalRealmKey(charName) !== canonicalRealmKey(client.auth.charName) ||
          dwToken !== (client.auth.gameToken >>> 0) ||
          wGameId !== (game.gameId & 0xffff)
        ) {
          this.rejectAndDropClient(
            game,
            client,
            'INVALID_GAME_TICKET',
            'C2S 0x68 logon fields do not match authenticated join ticket',
          )
          return
        }
        let activeOthers = 0
        for (const other of game.clients.values()) {
          if (other !== client && !other.disconnectNotified && (other.tokenConsumed || other.entered)) {
            activeOthers++
          }
        }
        if (activeOthers >= game.maxPlayers) {
          this.rejectAndDropClient(
            game,
            client,
            'GAME_FULL',
            `Game "${game.name}" has reached max capacity (${game.maxPlayers})`,
          )
          return
        }

        game.active0x68ClientId = client.clientId
        try {
          client.stream.pushInbound(pkt)
        } catch (err) {
          this.rejectAndDropClient(
            game,
            client,
            'PROTOCOL_ERROR',
            `Failed to process C2S 0x68: ${err instanceof Error ? err.message : String(err)}`,
          )
          return
        } finally {
          game.active0x68ClientId = null
        }
        if (!client.tokenConsumed && !client.disconnectNotified) {
          this.rejectAndDropClient(
            game,
            client,
            'INVALID_GAME_TICKET',
            'C2S 0x68 logon rejected by realm kernel',
          )
          return
        }
        client.logonValidated = true
        continue
      }

      if (opcode === 0x6d) {
        if (pkt.byteLength >= 9) {
          const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength)
          client.rttMs = view.getUint32(5, true) >>> 0
        }
        try {
          client.stream.pushInbound(pkt)
        } catch (err) {
          this.rejectAndDropClient(
            game,
            client,
            'PROTOCOL_ERROR',
            `Failed to process C2S 0x6d ping: ${err instanceof Error ? err.message : String(err)}`,
          )
          return
        }
        continue
      }

      if (!client.logonValidated) {
        this.rejectAndDropClient(
          game,
          client,
          'PROTOCOL_ERROR',
          `Unexpected C2S opcode 0x${opcode.toString(16)} before C2S 0x68 logon`,
        )
        return
      }

      if (opcode === 0x15) {
        const s1End = findZeroByte(pkt, 3)
        const s2End = s1End >= 3 ? findZeroByte(pkt, s1End + 1) : -1
        if (pkt.byteLength < 6 || s1End < 3 || s2End < s1End + 1 || s2End + 1 >= pkt.byteLength) {
          // Malformed or truncated C2S 0x15 (e.g. crafted negative trailing length byte): drop silently.
          continue
        }
        const s1Bytes = pkt.subarray(3, s1End)
        const s2Bytes = pkt.subarray(s1End + 1, s2End)
        const s1Text = defaultTextCodec.decode(s1Bytes)
        const s2Text = defaultTextCodec.decode(s2Bytes)
        // Force structured-wire branch whenever raw s2Bytes is non-empty (even if TextDecoder strips a lone UTF-8 BOM).
        const effectiveChatType = s2Bytes.byteLength > 0 ? 0x02 : pkt[1]!
        const parsed = parseInGameWhisperInput(s1Text, s2Text, effectiveChatType)
        if (parsed !== null) {
          // Strict non-leakage invariant: NEVER forward any parsed whisper/reply/usage_error to pushInbound.
          if (client.entered && emittedWhispersInBatch < MAX_WHISPERS_PER_C2S_BATCH) {
            emittedWhispersInBatch++
            this.emit({
              type: 'ingame_whisper',
              workerId: this.workerId,
              gameId,
              clientId: client.clientId,
              charName: client.auth.charName,
              accountName: client.auth.accountName,
              isReply: parsed.kind === 'reply',
              ...(parsed.kind === 'whisper'
                ? {
                    target: parsed.target,
                    ...(parsed.targetTooLong === true ? { targetTooLong: true } : {}),
                  }
                : {}),
              text: parsed.kind === 'usage_error' ? '' : parsed.text,
              ...(parsed.kind === 'usage_error' ? { usageError: parsed.message } : {}),
            })
          }
          continue
        }
      }

      if (opcode === 0x69) {
        game.saveReasonStack.push('leave')
        try {
          client.stream.pushInbound(pkt)
        } catch (err) {
          this.emit({
            type: 'worker_log',
            level: 'error',
            msg: 'Error handling C2S 0x69 leave; forcing client teardown',
            fields: {
              workerId: this.workerId,
              gameId,
              clientId,
              error: err instanceof Error ? err.message : String(err),
            },
          })
          this.notifyClientDisconnected(game, client)
        } finally {
          game.saveReasonStack.pop()
        }
        continue
      }

      try {
        client.stream.pushInbound(pkt)
      } catch (err) {
        this.emit({
          type: 'worker_log',
          level: 'warn',
          msg: 'Error handling client C2S packet; disconnecting client',
          fields: {
            workerId: this.workerId,
            gameId,
            clientId,
            opcode,
            error: err instanceof Error ? err.message : String(err),
          },
        })
        this.rejectAndDropClient(game, client, 'PROTOCOL_ERROR', 'C2S packet processing error')
        return
      }
    }
  }

  private handleDisconnectClient(gameId: number, clientId: number): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) return
    const client = game.clients.get(clientId)
    if (client === undefined) return
    game.saveReasonStack.push('leave')
    try {
      client.stream.notifyRemoteDisconnect()
    } catch (err) {
      this.emit({
        type: 'worker_log',
        level: 'error',
        msg: 'Error handling client disconnect in bridge',
        fields: {
          workerId: this.workerId,
          gameId,
          clientId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
    } finally {
      game.saveReasonStack.pop()
    }
    this.notifyClientDisconnected(game, client)
  }

  private handleDeliverChar(
    gameId: number,
    clientId: number,
    playerData: number,
    playerInfo: RealmFileTime113c,
    d2sBytes: Uint8Array | null,
  ): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) return
    const client = game.clients.get(clientId)
    if (client === undefined || client.disconnectNotified) return
    try {
      game.bridge.deliverRealmCharacter(clientId, {
        save: d2sBytes,
        playerData: playerData >>> 0,
        playerInfo,
      })
    } catch (err) {
      this.emit({
        type: 'worker_log',
        level: 'error',
        msg: 'deliverRealmCharacter failed; dropping client',
        fields: {
          workerId: this.workerId,
          gameId,
          clientId,
          charName: client.auth.charName,
          error: err instanceof Error ? err.message : String(err),
        },
      })
      this.rejectAndDropClient(game, client, 'GAME_JOIN_FAILED', 'Failed to load character save')
    }
  }

  private handleKickClient(reqId: number, gameId: number, clientId: number): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) {
      this.emit({ type: 'rpc_ok', reqId, value: false })
      return
    }
    const client = game.clients.get(clientId)
    let kicked = false
    game.saveReasonStack.push('kick')
    try {
      kicked = game.bridge.kickClient(clientId)
    } catch (err) {
      this.emit({
        type: 'worker_log',
        level: 'error',
        msg: 'Error executing kickClient in bridge',
        fields: {
          workerId: this.workerId,
          gameId,
          clientId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
    } finally {
      game.saveReasonStack.pop()
    }
    if (client !== undefined) {
      client.stream.close({ kind: 'local', reason: 'kicked' })
      this.notifyClientDisconnected(game, client)
    }
    this.emit({ type: 'rpc_ok', reqId, value: kicked })
  }

  private endGameInternal(game: HostedGame, reason: RealmSaveReason): boolean {
    if (game.closed) return false
    game.saveReasonStack.push(reason)
    let ended = false
    try {
      ended = game.bridge.endGame()
    } catch (err) {
      this.emit({
        type: 'worker_log',
        level: 'error',
        msg: 'Error executing endGame in bridge; finalizing game teardown',
        fields: {
          workerId: this.workerId,
          gameId: game.gameId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
    } finally {
      game.saveReasonStack.pop()
    }
    if (!game.closed) {
      game.closed = true
      game.controls.dispose()
      for (const c of Array.from(game.clients.values())) {
        this.notifyClientDisconnected(game, c)
      }
      game.clients.clear()
      this.games.delete(game.gameId)
      this.emit({
        type: 'game_closed',
        workerId: this.workerId,
        gameId: game.gameId,
        info: {
          gameId: game.gameId & 0xffff,
          gameTag: game.expansion ? 0x44325850 : 0x44324456,
          totalEnter: game.totalEnterCount,
          lifeSeconds: Math.trunc(game.bridge.frame / 25),
        },
      })
      if (this.games.size === 0) {
        this.stopTickTimer()
      }
    }
    return ended
  }

  private handleEndGame(reqId: number, gameId: number, saveReason?: RealmSaveReason): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) {
      this.emit({ type: 'rpc_ok', reqId, value: false })
      return
    }
    const ended = this.endGameInternal(game, saveReason ?? 'shutdown')
    this.emit({ type: 'rpc_ok', reqId, value: ended })
  }

  private handleBroadcastChat(
    msg: Extract<MainToWorkerMessage, { readonly type: 'broadcast_chat' }>,
  ): void {
    const game = this.games.get(msg.gameId)
    if (game === undefined || game.closed) {
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: 0 })
      return
    }
    if (typeof msg.clientId === 'number') {
      const target = game.clients.get(msg.clientId)
      if (target === undefined || target.disconnectNotified || !target.entered) {
        this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: 0 })
        return
      }
    }
    try {
      const sent = game.bridge.sendSystemChatMessage(msg.clientId, msg.message, {
        ...(msg.chatType !== undefined ? { chatType: msg.chatType } : {}),
        ...(msg.color !== undefined ? { color: msg.color } : {}),
        ...(msg.senderName !== undefined ? { senderName: msg.senderName } : {}),
      })
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: sent })
    } catch (err) {
      this.emit({
        type: 'rpc_err',
        reqId: msg.reqId,
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private handleSaveAll(reqId: number, gameId: number): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed || game.controls.isSandbox) {
      this.emit({ type: 'rpc_ok', reqId, value: 0 })
      return
    }
    game.saveReasonStack.push('periodic')
    try {
      const count = game.bridge.saveAllPlayers()
      this.emit({ type: 'rpc_ok', reqId, value: count })
    } catch (err) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      game.saveReasonStack.pop()
    }
  }

  private handleRoomControlGet(reqId: number, gameId: number): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_NOT_FOUND',
        message: `Game ${gameId} is not active on worker ${this.workerId}`,
      })
      return
    }
    this.emit({ type: 'rpc_ok', reqId, value: game.controls.getSnapshot() })
  }

  private handleRoomControlExec(reqId: number, gameId: number, command: RoomControlCommand): void {
    const game = this.games.get(gameId)
    if (game === undefined || game.closed) {
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'GAME_NOT_FOUND',
        message: `Game ${gameId} is not active on worker ${this.workerId}`,
      })
      return
    }
    try {
      const result = game.controls.execute(command, this.nowEpochMs())
      this.emitRoomControlStateIfChanged(game)
      this.emit({ type: 'rpc_ok', reqId, value: result })
    } catch (err) {
      this.emitRoomControlStateIfChanged(game)
      if (err instanceof RoomControlError) {
        this.emit({
          type: 'rpc_err',
          reqId,
          code: err.code,
          message: err.message,
        })
        return
      }
      this.emit({
        type: 'rpc_err',
        reqId,
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  private handleWorldEventSojNotify(
    msg: Extract<MainToWorkerMessage, { readonly type: 'world_event_soj_notify' }>,
  ): void {
    const game = this.games.get(msg.gameId)
    if (
      !this.enableBattleNetEvents ||
      game === undefined ||
      game.closed ||
      !game.expansion ||
      game.controls.isSandbox
    ) {
      const ignored: WorkerWorldEventSojNotifyResult = { accepted: false, deliveredClients: 0 }
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: ignored })
      return
    }
    try {
      const res: WorkerWorldEventSojNotifyResult = game.bridge.notifyRealmSojCount(msg.sojCount, {
        emitS2c0x26: msg.emitS2c0x26,
      })
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: res })
    } catch (err) {
      this.emit({
        type: 'worker_log',
        level: 'warn',
        msg: 'Error delivering world event SoJ notice to game bridge',
        fields: {
          workerId: this.workerId,
          gameId: msg.gameId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
      const fallback: WorkerWorldEventSojNotifyResult = { accepted: false, deliveredClients: 0 }
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: fallback })
    }
  }

  private handleWorldEventTriggerDclone(
    msg: Extract<MainToWorkerMessage, { readonly type: 'world_event_trigger_dclone' }>,
  ): void {
    const game = this.games.get(msg.gameId)
    if (
      !this.enableBattleNetEvents ||
      game === undefined ||
      game.closed ||
      (game.controls.isSandbox && msg.allowSandbox !== true)
    ) {
      const ignored: WorkerWorldEventTriggerDcloneResult = {
        armed: false,
        alreadyWalked: false,
        alreadySpawned: false,
        deliveredClients: 0,
      }
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: ignored })
      return
    }
    if (!game.expansion || game.difficulty !== 2) {
      const ineligible: WorkerWorldEventTriggerDcloneResult = {
        armed: false,
        alreadyWalked: game.bridge.battleNetEvents.worldEvent.diabloWalks,
        alreadySpawned: game.bridge.battleNetEvents.worldEvent.dcloneSpawned,
        deliveredClients: 0,
      }
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: ineligible })
      return
    }
    try {
      const res: WorkerWorldEventTriggerDcloneResult = game.bridge.triggerRealmDiabloWalks({
        ...(msg.sojCount !== undefined ? { sojCount: msg.sojCount } : {}),
        ...(msg.forceRearm !== undefined ? { forceRearm: msg.forceRearm } : {}),
        emitS2c0x26: msg.emitS2c0x26,
      })
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: res })
    } catch (err) {
      this.emit({
        type: 'worker_log',
        level: 'warn',
        msg: 'Error arming Diablo Clone walk in game bridge',
        fields: {
          workerId: this.workerId,
          gameId: msg.gameId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
      const fallback: WorkerWorldEventTriggerDcloneResult = {
        armed: false,
        alreadyWalked: false,
        alreadySpawned: false,
        deliveredClients: 0,
      }
      this.emit({ type: 'rpc_ok', reqId: msg.reqId, value: fallback })
    }
  }

  private emitRoomControlStateIfChanged(game: HostedGame): void {
    const paused = game.controls.isPaused
    const sandbox = game.controls.isSandbox
    const locked = game.controls.isLocked
    const maxPlayers = game.maxPlayers
    const slowMo = game.controls.isSlowMo
    if (
      paused === game.lastEmittedPaused &&
      sandbox === game.lastEmittedSandbox &&
      locked === game.lastEmittedLocked &&
      maxPlayers === game.lastEmittedMaxPlayers &&
      slowMo === game.lastEmittedSlowMo
    ) {
      return
    }
    game.lastEmittedPaused = paused
    game.lastEmittedSandbox = sandbox
    game.lastEmittedLocked = locked
    game.lastEmittedMaxPlayers = maxPlayers
    game.lastEmittedSlowMo = slowMo
    this.emit({
      type: 'room_control_state',
      gameId: game.gameId,
      paused,
      sandbox,
      locked,
      maxPlayers,
      slowMo,
    })
  }

  private handleShutdown(reqId: number): void {
    this.stopTickTimer()
    for (const game of Array.from(this.games.values())) {
      this.endGameInternal(game, 'shutdown')
    }
    this.games.clear()
    this.disposed = true
    this.emit({ type: 'rpc_ok', reqId, value: true })
  }

  private notifyClientDisconnected(game: HostedGame, client: HostedClient): void {
    if (client.disconnectNotified) return
    client.disconnectNotified = true
    client.entered = false
    game.clients.delete(client.clientId)
    if (game.clients.size === 0 && !game.closed) {
      game.emptySinceMs = this.nowEpochMs()
    }
    this.emit({
      type: 'client_disconnected',
      gameId: game.gameId,
      clientId: client.clientId,
      charName: client.auth.charName,
      accountName: client.auth.accountName,
      leaveGameFired: client.leaveGameFired,
    })
  }
}

function startGameWorkerThread(port: MessagePort, init: GameWorkerInitData): void {
  const host = new RealmWorkerHost({
    init,
    threadId,
    mode: 'thread',
    postMessage: (msg, transfer) => {
      if (transfer !== undefined && transfer.length > 0) {
        port.postMessage(msg, [...transfer])
      } else {
        port.postMessage(msg)
      }
    },
    onCrashRequest: (exitCode) => {
      process.exit(exitCode)
    },
  })

  port.on('message', (msg: MainToWorkerMessage) => {
    host.handleMessage(msg)
    if (msg.type === 'shutdown') {
      port.close()
    }
  })

  host.emitReady()
}

if (!isMainThread && parentPort !== null) {
  startGameWorkerThread(parentPort, workerData as GameWorkerInitData)
}
