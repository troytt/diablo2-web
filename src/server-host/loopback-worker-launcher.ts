/**
 * @file src/server-host/loopback-worker-launcher.ts
 * Lightweight worker-only launcher for `WorkerKernelD2gsAdapter113c`.
 *
 * Kept strictly isolated from `d2gs-kernel-bridge-113c.ts`, `local-kernel-d2gs-adapter-113c.ts`,
 * `area-bootstrap.ts`, and `src/server/**` so worker-backed Single-Player entry never downloads
 * or parses the in-thread 1.13c kernel on the main thread.
 *
 * Strictly isomorphic & deterministic: zero DOM globals, zero Node built-ins, zero
 * `Math.random()` or wall-clock calls.
 */

import { readD2sSave113c, type LocalAreaLevelGeometry } from '../netproto/index.ts'
import type { CreateLocalKernelAdapterOptions113c } from './loopback-adapter-impl.ts'
import { WorkerKernelD2gsAdapter113c, type WorkerPortLike } from './worker-kernel-adapter-113c.ts'

export const KERNEL_WORKER_SCRIPT_URL = './d2kern-loopback-worker.js'
export const KERNEL_WORKER_NAME = 'd2kern-113c-loopback'

const ACT_TOWN_AREA_BY_INDEX_113C: readonly [number, number, number, number, number] = [
  1, 40, 75, 103, 109,
]

function requireTownAreaForAct113c(actIdx: number): number {
  if (!Number.isInteger(actIdx) || actIdx < 0 || actIdx > 4) {
    throw new RangeError(`Invalid 1.13c act index: ${actIdx} (expected integer 0..4)`)
  }
  return ACT_TOWN_AREA_BY_INDEX_113C[actIdx]!
}

function areaIdToActIdx113c(areaId: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isInteger(areaId) || areaId < 1 || areaId > 136) {
    throw new RangeError(`Invalid 1.13c areaId=${areaId} (expected integer 1..136)`)
  }
  if (areaId >= 109) return 4
  if (areaId >= 103) return 3
  if (areaId >= 75) return 2
  if (areaId >= 40) return 1
  return 0
}

export interface GlobalWorkerConstructor {
  new (url: string, options?: { readonly type?: 'module'; readonly name?: string }): WorkerPortLike
}

export function getDedicatedWorkerConstructor(): GlobalWorkerConstructor | null {
  const g = globalThis as { readonly Worker?: unknown }
  return typeof g.Worker === 'function' ? (g.Worker as GlobalWorkerConstructor) : null
}

export function spawnDefaultKernelWorker(): WorkerPortLike {
  const WorkerCtor = getDedicatedWorkerConstructor()
  if (WorkerCtor === null) {
    throw new Error('Dedicated Web Worker constructor is not available in this environment')
  }
  return new WorkerCtor(KERNEL_WORKER_SCRIPT_URL, {
    type: 'module',
    name: KERNEL_WORKER_NAME,
  })
}

export interface WorkerInitDispatchInfo113c {
  /** 0-based act index (`0..4`). */
  readonly act: 0 | 1 | 2 | 3 | 4
  /** 1.13c level ID (`1..136`). */
  readonly areaId: number
  readonly mapSeed: number
  readonly difficulty: 0 | 1 | 2
}

export interface LaunchWorkerKernelAdapterOptions113c extends CreateLocalKernelAdapterOptions113c {
  /**
   * Invoked synchronously right after `WorkerKernelD2gsAdapter113c` posts `{ type: 'init' }`
   * (and before awaiting `adapter.whenReady()`), allowing callers to overlap main-thread
   * `MapService.loadAct` with worker kernel bootstrap when `drlgBundleData` is supplied.
   */
  readonly onWorkerInitDispatched?: ((info: WorkerInitDispatchInfo113c) => void) | undefined
}

function resolveInitialAreaTarget(
  options: CreateLocalKernelAdapterOptions113c,
): WorkerInitDispatchInfo113c {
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
  return {
    act: actIdx,
    areaId: targetAreaId,
    mapSeed: (rawSeed >>> 0) || 1,
    difficulty,
  }
}

function resolveInitialAreaGeometry(
  options: CreateLocalKernelAdapterOptions113c,
  target: WorkerInitDispatchInfo113c,
): LocalAreaLevelGeometry | null {
  const source = options.areaLevelSource
  if (source === undefined) return null
  return source({
    act: target.act + 1,
    areaId: target.areaId,
    mapSeed: target.mapSeed,
    difficulty: target.difficulty,
  })
}

function safeTerminatePort(port: WorkerPortLike): void {
  try {
    port.terminate()
  } catch {
    // Best-effort cleanup on failed launch.
  }
}

/**
 * Spawns (or reuses via `options.workerFactory`) the dedicated kernel worker. When `drlgBundleData`
 * is provided, skips calling `resolveInitialAreaGeometry` before posting `init` (the worker builds
 * full DRLG natively from the bundle) and triggers `onWorkerInitDispatched` immediately after
 * `postMessage(init)` so main-thread `MapService.loadAct` overlaps worker initialization.
 */
export async function launchWorkerKernelAdapter113c(
  options: LaunchWorkerKernelAdapterOptions113c,
): Promise<WorkerKernelD2gsAdapter113c> {
  let port: WorkerPortLike | undefined
  let portPromise: Promise<WorkerPortLike> | undefined
  if (options.workerFactory !== undefined) {
    const maybePort = options.workerFactory()
    if (
      typeof maybePort === 'object' &&
      maybePort !== null &&
      'then' in maybePort &&
      typeof (maybePort as { readonly then?: unknown }).then === 'function'
    ) {
      portPromise = maybePort as Promise<WorkerPortLike>
    } else {
      port = maybePort as WorkerPortLike
    }
  } else {
    port = spawnDefaultKernelWorker()
  }

  const cleanupSpawnedPort = (): void => {
    if (port !== undefined) {
      safeTerminatePort(port)
      port = undefined
    } else if (portPromise !== undefined) {
      const pending = portPromise
      portPromise = undefined
      void pending.then(safeTerminatePort, () => undefined)
    }
  }

  let initialLevel: LocalAreaLevelGeometry | null
  let adapter: WorkerKernelD2gsAdapter113c
  try {
    const initialTarget = resolveInitialAreaTarget(options)
    initialLevel =
      options.drlgBundleData === undefined
        ? resolveInitialAreaGeometry(options, initialTarget)
        : null
    const resolvedPort = port !== undefined ? port : await portPromise!
    port = resolvedPort
    portPromise = undefined
    adapter = new WorkerKernelD2gsAdapter113c({
      port: resolvedPort,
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
      ...(options.areaLevelSource !== undefined
        ? { areaLevelSource: options.areaLevelSource }
        : {}),
      ...(options.drlgBundleData !== undefined ? { drlgBundleData: options.drlgBundleData } : {}),
      ...(options.tables !== undefined ? { tables: options.tables } : {}),
    })
    options.onWorkerInitDispatched?.(initialTarget)
  } catch (err) {
    cleanupSpawnedPort()
    throw err
  }

  await adapter.whenReady()
  return adapter
}
