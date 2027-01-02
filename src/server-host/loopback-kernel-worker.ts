/**
 * @file src/server-host/loopback-kernel-worker.ts
 * Dedicated Web Worker entrypoint hosting `LocalKernelStreamHost113c` (`D2gsKernelBridge113c` +
 * pure `src/server/**`) off the browser main thread.
 *
 * Strictly isomorphic & deterministic: zero DOM globals, zero Node built-ins, zero
 * `Math.random()` or wall-clock calls. All C2S/S2C and `.d2s` payloads move across
 * `postMessage` via transferable `ArrayBuffer`s.
 */

import {
  TypedEmitter,
  type ByteStream,
  type CloseReason,
  type LocalAreaLevelGeometry,
  type LocalDrlgBundleData,
} from '../netproto/index.ts'
import type { buildAreaBootstrap as BuildAreaBootstrapFn } from './area-bootstrap.ts'
import {
  prewarmKernelMemory113c,
  stagePrewarmedKernelMemory113c,
} from './d2gs-kernel-bridge-113c.ts'
import { LocalKernelStreamHost113c } from './local-kernel-d2gs-adapter-113c.ts'
import type {
  MainToWorkerKernelMessage113c,
  SerializedAreaLevelGeometry113c,
  WorkerGlobalScopeLike,
  WorkerToMainKernelMessage113c,
} from './worker-kernel-adapter-113c.ts'

const DEFAULT_AUTOSAVE_INTERVAL_FRAMES = 125

type AreaBootstrapModule = typeof import('./area-bootstrap.ts')

let areaBootstrapModulePromise: Promise<AreaBootstrapModule> | null = null
let loadedBuildAreaBootstrap: typeof BuildAreaBootstrapFn | null = null

/**
 * Lazily imports `./area-bootstrap.ts` (and its legacy `src/common/**` lookup tables) ONLY when
 * running without `drlgBundleData` (`!hasFullDrlg` synthetic single-room fallback / unit tests).
 */
function loadAreaBootstrapModule(): Promise<AreaBootstrapModule> {
  if (areaBootstrapModulePromise === null) {
    areaBootstrapModulePromise = import('./area-bootstrap.ts').then(
      (mod) => {
        loadedBuildAreaBootstrap = mod.buildAreaBootstrap
        return mod
      },
      (err: unknown) => {
        areaBootstrapModulePromise = null
        throw err
      },
    )
  }
  return areaBootstrapModulePromise
}

function cloneToOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

class WorkerServerByteStream implements ByteStream {
  readonly label = 'worker-d2kern-113c:server'
  private readonly scope: WorkerGlobalScopeLike
  private readonly dataEmitter = new TypedEmitter<Uint8Array>()
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private readonly pendingOutbound: Uint8Array[] = []
  private buffering = false
  private closed = false

  constructor(scope: WorkerGlobalScopeLike) {
    this.scope = scope
  }

  setBuffering(enabled: boolean): void {
    this.buffering = enabled
    if (!enabled) {
      this.flush()
    }
  }

  write(bytes: Uint8Array): void {
    if (this.closed || bytes.byteLength === 0) return
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    if (this.buffering) {
      this.pendingOutbound.push(copy)
      return
    }
    const msg: WorkerToMainKernelMessage113c = { type: 's2c', buffer: copy.buffer }
    this.scope.postMessage(msg, [copy.buffer])
  }

  flush(): void {
    if (this.pendingOutbound.length === 0) return
    if (this.pendingOutbound.length === 1) {
      const single = this.pendingOutbound.pop()!
      const msg: WorkerToMainKernelMessage113c = { type: 's2c', buffer: single.buffer as ArrayBuffer }
      this.scope.postMessage(msg, [single.buffer as ArrayBuffer])
      return
    }
    let total = 0
    for (let i = 0; i < this.pendingOutbound.length; i++) {
      total += this.pendingOutbound[i]!.byteLength
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (let i = 0; i < this.pendingOutbound.length; i++) {
      const chunk = this.pendingOutbound[i]!
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    this.pendingOutbound.length = 0
    const msg: WorkerToMainKernelMessage113c = { type: 's2c', buffer: merged.buffer }
    this.scope.postMessage(msg, [merged.buffer])
  }

  receive(chunk: Uint8Array): void {
    if (this.closed) return
    this.dataEmitter.emit(chunk)
  }

  close(codeOrReason?: number | string | CloseReason): void {
    if (this.closed) return
    this.flush()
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
  }

  onData(cb: (chunk: Uint8Array) => void): () => void {
    return this.dataEmitter.on(cb)
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    return this.closeEmitter.on(cb)
  }
}

function hydrateSerializedLevel(
  raw: SerializedAreaLevelGeometry113c,
  drlgBundleData: LocalDrlgBundleData | undefined,
): LocalAreaLevelGeometry {
  return {
    areaId: raw.areaId,
    originX: raw.originX,
    originY: raw.originY,
    subWidth: raw.subWidth,
    subHeight: raw.subHeight,
    blocked: new Uint8Array(raw.blockedBuffer),
    ...(raw.collisionBuffer !== undefined
      ? { collision: new Uint16Array(raw.collisionBuffer) }
      : {}),
    spawnTileX: raw.spawnTileX,
    spawnTileY: raw.spawnTileY,
    rooms: raw.rooms,
    roomRects: raw.roomRects,
    ...(raw.adjacentAreaIds !== undefined ? { adjacentAreaIds: raw.adjacentAreaIds } : {}),
    presetUnits: raw.presetUnits,
    warps: raw.warps,
    ...(raw.actSpawn !== undefined ? { actSpawn: raw.actSpawn } : {}),
    ...(drlgBundleData !== undefined ? { drlgBundleData } : {}),
  }
}

/**
 * Attaches the `d2kern-113c` worker message loop to `scope`.
 * Exported so unit tests can exercise the real worker protocol over an in-memory port pair.
 */
export function attachKernelWorkerScope113c(scope: WorkerGlobalScopeLike): () => void {
  let host: LocalKernelStreamHost113c | null = null
  let serverStream: WorkerServerByteStream | null = null
  let prewarmedMemory: ReturnType<typeof prewarmKernelMemory113c> | null = null
  let autoSaveIntervalFrames = DEFAULT_AUTOSAVE_INTERVAL_FRAMES
  let lastAutoSaveFrame = 0
  let hasAreaLevelSource = false
  let areaGeometryCache = new Map<number, LocalAreaLevelGeometry | null>()
  let inFlightAreaRequests = new Set<number>()
  let deferredSyncIds: number[] = []
  const pendingMessages: MainToWorkerKernelMessage113c[] = []
  let drainingAsync = false
  let leaving = false
  let closed = false

  const flushDeferredSyncs = (): void => {
    if (deferredSyncIds.length === 0) return
    const ids = deferredSyncIds
    deferredSyncIds = []
    for (let i = 0; i < ids.length; i++) {
      const ack: WorkerToMainKernelMessage113c = { type: 'syncAck', requestId: ids[i]! }
      scope.postMessage(ack)
    }
  }

  const postError = (err: unknown, fatal: boolean): void => {
    const message = err instanceof Error ? err.message : String(err)
    const msg: WorkerToMainKernelMessage113c = { type: 'error', message, fatal }
    scope.postMessage(msg)
  }

  const postD2s = (
    bytes: Uint8Array,
    reason: 'autosave' | 'snapshot' | 'leave',
    requestId?: number,
  ): void => {
    const d2sBuffer = cloneToOwnedArrayBuffer(bytes)
    const msg: WorkerToMainKernelMessage113c = {
      type: 'd2s',
      d2sBuffer,
      reason,
      ...(requestId !== undefined ? { requestId } : {}),
    }
    scope.postMessage(msg, [d2sBuffer])
  }

  const processInit = (
    msg: Extract<MainToWorkerKernelMessage113c, { readonly type: 'init' }>,
    drlgBundleData: LocalDrlgBundleData | undefined,
    hydratedLevel: LocalAreaLevelGeometry | null,
    buildAreaBootstrapFn: typeof BuildAreaBootstrapFn | null,
  ): void => {
    try {
      autoSaveIntervalFrames =
        msg.autoSaveIntervalFrames !== undefined
          ? Math.max(0, Math.floor(msg.autoSaveIntervalFrames))
          : DEFAULT_AUTOSAVE_INTERVAL_FRAMES
      const stream = new WorkerServerByteStream(scope)
      serverStream = stream

      hasAreaLevelSource = msg.hasAreaLevelSource === true
      areaGeometryCache = new Map()
      inFlightAreaRequests = new Set()
      deferredSyncIds = []
      if (hydratedLevel !== null) {
        areaGeometryCache.set(hydratedLevel.areaId, hydratedLevel)
      }
      const useAreaResolver =
        drlgBundleData === undefined && (hydratedLevel !== null || hasAreaLevelSource)

      const memoryToAdopt = prewarmedMemory
      prewarmedMemory = null
      stagePrewarmedKernelMemory113c(memoryToAdopt)
      let created: LocalKernelStreamHost113c
      try {
        created = new LocalKernelStreamHost113c(
        {
          charName: msg.charName,
          classId: msg.classId,
          ...(msg.level !== undefined ? { level: msg.level } : {}),
          difficulty: msg.difficulty,
          ...(msg.gameType !== undefined ? { gameType: msg.gameType } : {}),
          mapSeed: msg.mapSeed,
          ...(msg.areaId !== undefined ? { areaId: msg.areaId } : {}),
          ...(msg.x !== undefined ? { x: msg.x } : {}),
          ...(msg.y !== undefined ? { y: msg.y } : {}),
          playersX: msg.playersX,
          allowPause: msg.allowPause,
          ...(msg.d2sBuffer !== undefined ? { d2s: new Uint8Array(msg.d2sBuffer) } : {}),
          ...(drlgBundleData !== undefined ? { drlgBundleData } : {}),
          ...(useAreaResolver
            ? {
                resolveAreaBootstrap: (req) => {
                  if (areaGeometryCache.has(req.areaId)) {
                    const cached = areaGeometryCache.get(req.areaId) ?? null
                    if (cached === null) return null
                    const builder = buildAreaBootstrapFn ?? loadedBuildAreaBootstrap
                    if (builder === null) {
                      throw new Error('area-bootstrap.ts must be loaded before building synthetic area geometry')
                    }
                    return builder(cached)
                  }
                  return hasAreaLevelSource ? undefined : null
                },
                requestAreaBootstrapAsync: (req) => {
                  if (!hasAreaLevelSource || closed) return false
                  if (!inFlightAreaRequests.has(req.areaId)) {
                    inFlightAreaRequests.add(req.areaId)
                    const reqMsg: WorkerToMainKernelMessage113c = {
                      type: 'requestAreaGeometry',
                      act: req.act,
                      areaId: req.areaId,
                      mapSeed: req.mapSeed,
                      difficulty: req.difficulty,
                    }
                    scope.postMessage(reqMsg)
                  }
                  return true
                },
              }
            : {}),
          wireFormat: 'uncompressed',
          onPlayersXChange: (nextPlayersX) => {
            const stateMsg: WorkerToMainKernelMessage113c = {
              type: 'state',
              frame: host !== null ? host.tickCount : 0,
              playersX: nextPlayersX,
            }
            scope.postMessage(stateMsg)
          },
          onAutoSave: (savedBytes) => {
            if (!leaving) {
              postD2s(savedBytes, 'autosave')
            }
          },
        },
        stream,
      )
      } finally {
        stagePrewarmedKernelMemory113c(null)
      }
      host = created
      lastAutoSaveFrame = created.tickCount

      created.onClose((reason) => {
        if (closed) return
        closed = true
        pendingMessages.length = 0
        stream.flush()
        const closedMsg: WorkerToMainKernelMessage113c =
          reason.kind === 'error'
            ? { type: 'closed', reason: 'error', message: reason.error.message }
            : reason.kind === 'remote'
              ? {
                  type: 'closed',
                  reason: 'remote',
                  ...(reason.reason !== undefined ? { message: reason.reason } : {}),
                }
              : { type: 'closed', reason: 'local' }
        scope.postMessage(closedMsg)
      })
    } catch (err) {
      closed = true
      pendingMessages.length = 0
      postError(err, true)
    }
  }

  const processAreaGeometry = (
    msg: Extract<MainToWorkerKernelMessage113c, { readonly type: 'areaGeometry' }>,
  ): void => {
    if (host === null || serverStream === null || closed) return
    const nextLevel = msg.level !== null ? hydrateSerializedLevel(msg.level, undefined) : null
    areaGeometryCache.set(msg.areaId, nextLevel)
    inFlightAreaRequests.delete(msg.areaId)
    serverStream.setBuffering(true)
    try {
      host.resumePendingAreaWarp(msg.areaId)
    } catch (err) {
      serverStream.setBuffering(false)
      postError(err, false)
    } finally {
      serverStream.setBuffering(false)
    }
    if (inFlightAreaRequests.size === 0) {
      flushDeferredSyncs()
    }
  }

  const drainPending = (): void => {
    drainingAsync = false
    while (!closed && !drainingAsync && pendingMessages.length > 0) {
      const next = pendingMessages.shift()!
      dispatchMessage(next)
    }
    if (closed) {
      pendingMessages.length = 0
    }
  }

  const dispatchMessage = (msg: MainToWorkerKernelMessage113c): void => {
    if (closed) return

    if (msg.type === 'prewarm') {
      if (host === null && prewarmedMemory === null && !drainingAsync) {
        try {
          prewarmedMemory = prewarmKernelMemory113c()
        } catch {
          prewarmedMemory = null
        }
      }
      return
    }

    if (msg.type === 'init') {
      if (host !== null) {
        postError(new Error('Kernel worker already initialized'), false)
        return
      }
      const drlgBundleData: LocalDrlgBundleData | undefined =
        msg.drlgManifestJson !== undefined && msg.drlgBinBuffer !== undefined
          ? { manifestJson: msg.drlgManifestJson, binData: new Uint8Array(msg.drlgBinBuffer) }
          : undefined
      const hydratedLevel =
        drlgBundleData === undefined && msg.initialLevel !== undefined
          ? hydrateSerializedLevel(msg.initialLevel, undefined)
          : null
      if (hydratedLevel !== null && loadedBuildAreaBootstrap === null) {
        drainingAsync = true
        void loadAreaBootstrapModule().then(
          (mod) => {
            if (!closed) {
              processInit(msg, drlgBundleData, hydratedLevel, mod.buildAreaBootstrap)
            }
            drainPending()
          },
          (err: unknown) => {
            if (!closed) {
              closed = true
              postError(err, true)
            }
            drainingAsync = false
            pendingMessages.length = 0
          },
        )
        return
      }
      processInit(msg, drlgBundleData, hydratedLevel, loadedBuildAreaBootstrap)
      return
    }

    if (host === null || serverStream === null) {
      if (msg.type === 'leave') {
        closed = true
        prewarmedMemory = null
        const closedMsg: WorkerToMainKernelMessage113c = { type: 'closed', reason: 'local' }
        scope.postMessage(closedMsg)
      }
      return
    }

    try {
      switch (msg.type) {
        case 'c2s': {
          serverStream.receive(new Uint8Array(msg.buffer))
          return
        }
        case 'logonComplete': {
          host.markLogonComplete()
          serverStream.flush()
          const initialD2s = host.exportD2s()
          const d2sBuffer = cloneToOwnedArrayBuffer(initialD2s)
          const readyMsg: WorkerToMainKernelMessage113c = {
            type: 'ready',
            playerUnitId: host.playerUnitId,
            hasFullDrlg: host.hasFullDrlg,
            frame: host.tickCount,
            playersX: host.getPlayersX(),
            d2sBuffer,
          }
          scope.postMessage(readyMsg, [d2sBuffer])
          return
        }
        case 'step': {
          const count = Math.max(1, Math.floor(msg.frames))
          serverStream.setBuffering(true)
          try {
            host.stepFrames(count)
          } finally {
            serverStream.setBuffering(false)
          }
          const frame = host.tickCount
          const stateMsg: WorkerToMainKernelMessage113c = { type: 'state', frame }
          scope.postMessage(stateMsg)
          if (
            autoSaveIntervalFrames > 0 &&
            frame - lastAutoSaveFrame >= autoSaveIntervalFrames
          ) {
            lastAutoSaveFrame = frame
            postD2s(host.exportD2s(), 'snapshot')
          }
          return
        }
        case 'pump': {
          serverStream.setBuffering(true)
          try {
            host.pumpInboundQueues()
          } finally {
            serverStream.setBuffering(false)
          }
          return
        }
        case 'sync': {
          serverStream.flush()
          if (inFlightAreaRequests.size > 0) {
            deferredSyncIds.push(msg.requestId)
          } else {
            const ack: WorkerToMainKernelMessage113c = { type: 'syncAck', requestId: msg.requestId }
            scope.postMessage(ack)
          }
          return
        }
        case 'areaGeometry': {
          if (host.hasFullDrlg) {
            inFlightAreaRequests.delete(msg.areaId)
            if (inFlightAreaRequests.size === 0) {
              flushDeferredSyncs()
            }
            return
          }
          if (msg.level !== null && loadedBuildAreaBootstrap === null) {
            drainingAsync = true
            void loadAreaBootstrapModule().then(
              () => {
                processAreaGeometry(msg)
                drainPending()
              },
              (err: unknown) => {
                inFlightAreaRequests.delete(msg.areaId)
                if (!closed) {
                  postError(err, false)
                  if (inFlightAreaRequests.size === 0) {
                    flushDeferredSyncs()
                  }
                }
                drainPending()
              },
            )
            return
          }
          processAreaGeometry(msg)
          return
        }
        case 'setPaused': {
          host.setPaused(msg.paused)
          return
        }
        case 'setPlayersX': {
          const next = host.setPlayersX(msg.value)
          const stateMsg: WorkerToMainKernelMessage113c = {
            type: 'state',
            frame: host.tickCount,
            playersX: next,
          }
          scope.postMessage(stateMsg)
          return
        }
        case 'exportD2s': {
          const bytes = host.exportD2s()
          postD2s(bytes, 'snapshot', msg.requestId > 0 ? msg.requestId : undefined)
          return
        }
        case 'spawnGroundItem': {
          serverStream.setBuffering(true)
          try {
            const spawned = host.spawnGroundItem(msg.item)
            serverStream.setBuffering(false)
            if (msg.requestId !== undefined) {
              const reply: WorkerToMainKernelMessage113c = {
                type: 'spawnedGroundItem',
                requestId: msg.requestId,
                item: spawned,
              }
              scope.postMessage(reply)
            }
          } catch (err) {
            serverStream.setBuffering(false)
            if (msg.requestId !== undefined) {
              const reply: WorkerToMainKernelMessage113c = {
                type: 'spawnedGroundItem',
                requestId: msg.requestId,
                error: err instanceof Error ? err.message : String(err),
              }
              scope.postMessage(reply)
            } else {
              throw err
            }
          }
          return
        }
        case 'leave': {
          leaving = true
          flushDeferredSyncs()
          const finalBytes = host.exportD2s()
          postD2s(finalBytes, 'leave')
          host.leave()
          serverStream.close({ kind: 'local' })
          if (!closed) {
            closed = true
            const closedMsg: WorkerToMainKernelMessage113c = { type: 'closed', reason: 'local' }
            scope.postMessage(closedMsg)
          }
          return
        }
      }
    } catch (err) {
      serverStream.setBuffering(false)
      postError(err, msg.type === 'logonComplete' || msg.type === 'leave')
    }
  }

  const onMessage = (event: { readonly data: unknown }): void => {
    const msg = event.data as MainToWorkerKernelMessage113c | null
    if (msg === null || typeof msg !== 'object' || closed) return
    if (drainingAsync) {
      pendingMessages.push(msg)
      return
    }
    dispatchMessage(msg)
  }

  scope.addEventListener('message', onMessage)
  return () => {
    scope.removeEventListener('message', onMessage)
    pendingMessages.length = 0
    prewarmedMemory = null
    if (!closed) {
      closed = true
      if (host !== null) {
        host.leave()
      }
    }
  }
}

if (
  typeof (globalThis as { readonly WorkerGlobalScope?: unknown }).WorkerGlobalScope !==
    'undefined' &&
  typeof (globalThis as unknown as Partial<WorkerGlobalScopeLike>).postMessage === 'function' &&
  typeof (globalThis as unknown as Partial<WorkerGlobalScopeLike>).addEventListener ===
    'function' &&
  typeof (globalThis as unknown as Partial<WorkerGlobalScopeLike>).removeEventListener ===
    'function'
) {
  attachKernelWorkerScope113c({
    postMessage(message, transfer) {
      ;(globalThis as unknown as WorkerGlobalScopeLike).postMessage(message, transfer)
    },
    addEventListener(type, listener) {
      ;(globalThis as unknown as WorkerGlobalScopeLike).addEventListener(type, listener)
    },
    removeEventListener(type, listener) {
      ;(globalThis as unknown as WorkerGlobalScopeLike).removeEventListener(type, listener)
    },
  })
}
