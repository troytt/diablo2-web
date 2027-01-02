/**
 * @file src/server-host/loopback-adapter-impl.ts
 * Lazily-loaded implementation of the Single-Player `d2kern-113c` loopback adapter and session
 * factories. Kept separate from `src/server-host/loopback-adapter.ts` so `play.html` does not
 * eagerly download or parse `src/server/**` (~12.95 MB TS) during initial or online loads.
 */

import {
  getLocalLobbyProvider,
  readD2sSave113c,
  type GameDifficulty,
  type LocalAreaLevelGeometry,
  type LocalAreaLevelSource,
  type LocalServerSessionHandle,
  type LocalServerSessionRequest,
  type SinglePlayerBackendMode,
} from '../netproto/index.ts'
import { createAreaBootstrapResolver } from './area-bootstrap.ts'
import {
  areaIdToActIdx113c,
  requireTownAreaForAct113c,
} from './d2gs-kernel-bridge-113c.ts'
import {
  LocalKernelD2gsAdapter113c,
  LocalKernelStreamHost113c,
  type LocalKernelD2gsAdapterOptions113c,
} from './local-kernel-d2gs-adapter-113c.ts'
import { PlayRecorder113c } from './play-recorder-113c.ts'
import {
  WorkerKernelD2gsAdapter113c,
  type LocalKernelAdapter113c,
  type WorkerPortLike,
} from './worker-kernel-adapter-113c.ts'

export {
  LocalKernelD2gsAdapter113c,
  LocalKernelStreamHost113c,
  WorkerKernelD2gsAdapter113c,
  type LocalKernelAdapter113c,
  type LocalKernelD2gsAdapterOptions113c,
  type SinglePlayerBackendMode,
}

function assertSupportedBackend(backend: unknown): 'd2kern-113c' {
  if (backend !== undefined && backend !== 'd2kern-113c') {
    throw new Error(
      `Unsupported Single-Player backend "${String(backend)}": only "d2kern-113c" is supported`,
    )
  }
  return 'd2kern-113c'
}

function resolveDifficultyNum(diff: GameDifficulty | number | undefined): 0 | 1 | 2 {
  if (diff === 'hell' || diff === 2) return 2
  if (diff === 'nightmare' || diff === 1) return 1
  return 0
}

interface GlobalWorkerConstructor {
  new (url: string, options?: { readonly type?: 'module'; readonly name?: string }): WorkerPortLike
}

function getDedicatedWorkerConstructor(): GlobalWorkerConstructor | null {
  const g = globalThis as { readonly Worker?: unknown }
  return typeof g.Worker === 'function' ? (g.Worker as GlobalWorkerConstructor) : null
}

function spawnDefaultKernelWorker(): WorkerPortLike {
  const WorkerCtor = getDedicatedWorkerConstructor()
  if (WorkerCtor === null) {
    throw new Error('Dedicated Web Worker constructor is not available in this environment')
  }
  return new WorkerCtor('./d2kern-loopback-worker.js', {
    type: 'module',
    name: 'd2kern-113c-loopback',
  })
}

function resolveInitialAreaGeometry(
  options: CreateLocalKernelAdapterOptions113c,
): LocalAreaLevelGeometry | null {
  const source = options.areaLevelSource
  if (source === undefined) return null
  const rawD2s = options.d2s !== undefined ? options.d2s : options.d2sBytes
  const parsed = rawD2s !== undefined ? readD2sSave113c(rawD2s) : null
  const defaultAct = parsed !== null ? parsed.activeAct : 0
  const targetAreaId =
    options.areaId !== undefined ? options.areaId : requireTownAreaForAct113c(defaultAct)
  const actIdx = areaIdToActIdx113c(targetAreaId)
  const difficulty =
    options.difficulty !== undefined
      ? options.difficulty
      : parsed !== null
        ? parsed.activeDifficulty
        : 0
  const rawSeed =
    options.mapSeed !== undefined
      ? options.mapSeed
      : options.seed !== undefined
        ? options.seed
        : parsed !== null && parsed.mapSeed !== 0
          ? parsed.mapSeed
          : 0x12345678
  return source({
    act: actIdx + 1,
    areaId: targetAreaId,
    mapSeed: (rawSeed >>> 0) || 1,
    difficulty,
  })
}

export interface CreateLocalKernelAdapterOptions113c
  extends Omit<LocalKernelD2gsAdapterOptions113c, 'playRecorder' | 'resolveAreaBootstrap'> {
  readonly areaLevelSource?: LocalAreaLevelSource | undefined
  readonly recordPlay?: boolean | undefined
  /**
   * Run `LocalKernelStreamHost113c` inside a dedicated Web Worker over transferable `ArrayBuffer`
   * D2GS C2S/S2C streams when `Worker` (or `workerFactory`) is available and `recordPlay` is false.
   *
   * Defaults to `true` whenever `Worker` (or `workerFactory`) is present and `recordPlay` is false,
   * including when `areaLevelSource` is provided (initial geometry transfers at startup and
   * uncached `!hasFullDrlg` waypoint/portal transitions fetch geometry asynchronously from
   * `areaLevelSource`). Pass `useWorker: false` to force in-thread execution.
   */
  readonly useWorker?: boolean | undefined
  /** Optional custom worker port factory (primarily for unit tests). */
  readonly workerFactory?: (() => WorkerPortLike | Promise<WorkerPortLike>) | undefined
}

/** Synchronously constructs an in-thread `LocalKernelD2gsAdapter113c`. */
export function createLocalKernelAdapterInThread113c(
  options: CreateLocalKernelAdapterOptions113c,
): LocalKernelD2gsAdapter113c {
  const { areaLevelSource, recordPlay, useWorker: _useWorker, workerFactory: _wf, ...rest } = options
  return new LocalKernelD2gsAdapter113c({
    ...rest,
    ...(recordPlay === true ? { playRecorder: new PlayRecorder113c() } : {}),
    ...(areaLevelSource !== undefined
      ? { resolveAreaBootstrap: createAreaBootstrapResolver(areaLevelSource) }
      : {}),
  })
}

/**
 * Constructs either a worker-backed `WorkerKernelD2gsAdapter113c` (awaited until the initial D2GS
 * logon handshake completes) or an in-thread `LocalKernelD2gsAdapter113c`.
 */
export async function createLocalKernelAdapter113c(
  options: CreateLocalKernelAdapterOptions113c,
): Promise<LocalKernelAdapter113c> {
  const recordPlay = options.recordPlay === true
  const canUseWorker =
    !recordPlay && (options.workerFactory !== undefined || getDedicatedWorkerConstructor() !== null)
  const shouldUseWorker = canUseWorker && options.useWorker !== false

  if (!shouldUseWorker) {
    return createLocalKernelAdapterInThread113c(options)
  }

  const initialLevel = resolveInitialAreaGeometry(options)
  const port =
    options.workerFactory !== undefined
      ? await options.workerFactory()
      : spawnDefaultKernelWorker()

  const adapter = new WorkerKernelD2gsAdapter113c({
    port,
    ...(options.charName !== undefined ? { charName: options.charName } : {}),
    ...(options.playerName !== undefined ? { playerName: options.playerName } : {}),
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.classId !== undefined ? { classId: options.classId } : {}),
    ...(options.charClass !== undefined ? { charClass: options.charClass } : {}),
    ...(options.level !== undefined ? { level: options.level } : {}),
    ...(options.difficulty !== undefined ? { difficulty: options.difficulty } : {}),
    ...(options.gameType !== undefined ? { gameType: options.gameType } : {}),
    ...(options.mapSeed !== undefined ? { mapSeed: options.mapSeed } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.areaId !== undefined ? { areaId: options.areaId } : {}),
    ...(options.x !== undefined ? { x: options.x } : {}),
    ...(options.y !== undefined ? { y: options.y } : {}),
    ...(options.playersX !== undefined ? { playersX: options.playersX } : {}),
    ...(options.onPlayersXChange !== undefined
      ? { onPlayersXChange: options.onPlayersXChange }
      : {}),
    ...(options.allowPause !== undefined ? { allowPause: options.allowPause } : {}),
    ...(options.d2s !== undefined ? { d2s: options.d2s } : {}),
    ...(options.d2sBytes !== undefined ? { d2sBytes: options.d2sBytes } : {}),
    ...(options.onAutoSave !== undefined ? { onAutoSave: options.onAutoSave } : {}),
    ...(initialLevel !== null ? { initialLevel } : {}),
    ...(options.areaLevelSource !== undefined ? { areaLevelSource: options.areaLevelSource } : {}),
    ...(options.drlgBundleData !== undefined ? { drlgBundleData: options.drlgBundleData } : {}),
    ...(options.tables !== undefined ? { tables: options.tables } : {}),
  })
  await adapter.whenReady()
  return adapter
}

export function createLocalKernelSession113c(
  req: LocalServerSessionRequest = {},
): LocalServerSessionHandle & { readonly gameAdapter: LocalKernelD2gsAdapter113c } {
  assertSupportedBackend(req.backend)
  const diffNum = resolveDifficultyNum(req.difficulty)
  const lobby = getLocalLobbyProvider()
  if (req.playersX !== undefined) {
    lobby?.setPersistedPlayersX?.(req.playersX)
  }
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: req.charName,
    classId: req.classId ?? req.charClass ?? req.charClassId ?? 0,
    level: req.charLevel,
    areaId: req.levelId,
    difficulty: diffNum,
    mapSeed: req.mapSeed,
    playersX: req.playersX,
    onPlayersXChange: (nextPlayersX) => {
      lobby?.setPersistedPlayersX?.(nextPlayersX)
    },
    d2sBytes: req.d2sBytes,
    allowPause: req.allowPause,
    resolveAreaBootstrap: req.areaLevelSource
      ? createAreaBootstrapResolver(req.areaLevelSource)
      : undefined,
    onAutoSave:
      req.onSaveD2s && req.charName
        ? (bytes) => req.onSaveD2s!(req.charName!, bytes)
        : undefined,
  })
  return {
    adapter,
    gameAdapter: adapter,
    stepFrame(): void {
      adapter.stepFrame()
    },
    stepTick(): void {
      adapter.stepFrame()
    },
    setPaused(paused: boolean): void {
      adapter.setPaused(paused)
    },
    isPaused(): boolean {
      return adapter.isPaused()
    },
    getPlayersX(): number {
      return adapter.getPlayersX()
    },
    exportD2s(): Uint8Array {
      return adapter.exportD2s()
    },
    stop(): void {
      adapter.leave()
    },
  }
}

export function createLocalLoopbackSession(
  req: LocalServerSessionRequest = {},
): LocalServerSessionHandle & { readonly gameAdapter: LocalKernelD2gsAdapter113c } {
  const lobby = getLocalLobbyProvider()
  assertSupportedBackend(req.backend !== undefined ? req.backend : lobby?.getBackend?.())
  return createLocalKernelSession113c(req)
}
