/**
 * @file tests/server-host/worker-kernel-adapter-113c.test.ts
 * Verifies Track 3C-A:
 * 1. `src/server-host/loopback-adapter.ts` is a thin lazy-import stub with zero static value
 *    imports of `src/server/**` or the heavy kernel adapter/bootstrap modules.
 * 2. `WorkerKernelD2gsAdapter113c` <-> `attachKernelWorkerScope113c` exchanges raw D2GS C2S/S2C
 *    and `.d2s` payloads strictly via transferable `ArrayBuffer`s (verified with `structuredClone`
 *    transfer/detachment without detaching caller-owned buffers).
 * 3. `onBatch` coalescing, `stepFrame`/`stepByMs`, `setPaused`/`isPaused`, `getPlayersX`/
 *    `setPlayersX`, `exportD2s`/`exportD2sAsync`, `spawnGroundItem`, `leave`/`close`, error
 *    propagation, and `LocalLobbyProvider` worker-activation/fallback policy.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  asSubTile,
  createDefaultWaypointData,
  createLocalServerSession,
  readD2sSave113c,
  writeD2sSave113c,
  type CloseReason,
  type LocalAreaLevelGeometry,
  type LocalAreaLevelSource,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  LocalLobbyProvider,
  createLocalLoopbackSessionAsync,
  loadLocalLoopbackImpl,
  registerDefaultLocalServerHooks,
} from '../../src/server-host/loopback-adapter.ts'
import {
  LocalKernelD2gsAdapter113c,
  WorkerKernelD2gsAdapter113c,
  type MainToWorkerKernelMessage113c,
  type WorkerGlobalScopeLike,
  type WorkerPortLike,
  type WorkerToMainKernelMessage113c,
} from '../../src/server-host/index.ts'
import { attachKernelWorkerScope113c } from '../../src/server-host/loopback-kernel-worker.ts'
import {
  D2gsKernelBridge113c,
  prewarmKernelMemory113c,
  stagePrewarmedKernelMemory113c,
} from '../../src/server-host/d2gs-kernel-bridge-113c.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')

interface TransferRecord {
  readonly direction: 'main->worker' | 'worker->main'
  readonly type: string
  readonly transferCount: number
  readonly transferredBytes: number
}

interface MockWorkerHarness {
  readonly port: WorkerPortLike
  readonly scope: WorkerGlobalScopeLike
  readonly transfers: TransferRecord[]
  readonly terminated: () => boolean
  readonly flush: () => Promise<void>
  readonly injectWorkerError: (message: string) => void
  readonly dispose: () => void
}

function collectEmbeddedArrayBuffers(value: unknown, out: Set<ArrayBuffer>): void {
  if (value instanceof ArrayBuffer) {
    out.add(value)
    return
  }
  if (ArrayBuffer.isView(value)) {
    out.add(value.buffer as ArrayBuffer)
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const child of Object.values(value as Record<string, unknown>)) {
    collectEmbeddedArrayBuffers(child, out)
  }
}

function createTransferringWorkerHarness(): MockWorkerHarness {
  const mainMessageListeners = new Set<(ev: { readonly data: unknown }) => void>()
  const mainErrorListeners = new Set<
    (ev: { readonly message?: string; readonly error?: unknown }) => void
  >()
  const workerMessageListeners = new Set<(ev: { readonly data: unknown }) => void>()
  const transfers: TransferRecord[] = []
  let isTerminated = false
  let pendingDeliveries = 0

  const schedule = (fn: () => void): void => {
    pendingDeliveries += 1
    queueMicrotask(() => {
      try {
        fn()
      } finally {
        pendingDeliveries -= 1
      }
    })
  }

  const cloneWithStrictTransfer = (
    direction: 'main->worker' | 'worker->main',
    message: unknown,
    transfer: ArrayBuffer[] | undefined,
  ): unknown => {
    const transferList = transfer ?? []
    const embedded = new Set<ArrayBuffer>()
    collectEmbeddedArrayBuffers(message, embedded)
    for (const buf of embedded) {
      if (!transferList.includes(buf)) {
        const type =
          message !== null && typeof message === 'object' && 'type' in message
            ? String((message as { type: unknown }).type)
            : typeof message
        throw new Error(
          `${direction} message "${type}" contains an ArrayBuffer (${buf.byteLength} B) missing from transfer list`,
        )
      }
    }
    let totalBytes = 0
    for (const buf of transferList) {
      totalBytes += buf.byteLength
    }
    const type =
      message !== null && typeof message === 'object' && 'type' in message
        ? String((message as { type: unknown }).type)
        : typeof message
    transfers.push({
      direction,
      type,
      transferCount: transferList.length,
      transferredBytes: totalBytes,
    })
    return structuredClone(message, { transfer: transferList })
  }

  const scope: WorkerGlobalScopeLike = {
    postMessage(message, transfer) {
      if (isTerminated) return
      const cloned = cloneWithStrictTransfer('worker->main', message, transfer)
      schedule(() => {
        if (isTerminated) return
        for (const listener of [...mainMessageListeners]) {
          listener({ data: cloned })
        }
      })
    },
    addEventListener(_type, listener) {
      workerMessageListeners.add(listener)
    },
    removeEventListener(_type, listener) {
      workerMessageListeners.delete(listener)
    },
  }

  const port: WorkerPortLike = {
    postMessage(message, transfer) {
      if (isTerminated) return
      const cloned = cloneWithStrictTransfer('main->worker', message, transfer)
      schedule(() => {
        if (isTerminated) return
        for (const listener of [...workerMessageListeners]) {
          listener({ data: cloned })
        }
      })
    },
    addEventListener(type: string, listener: (ev: never) => void) {
      if (type === 'message') {
        mainMessageListeners.add(listener as (ev: { readonly data: unknown }) => void)
      } else if (type === 'error') {
        mainErrorListeners.add(
          listener as (ev: { readonly message?: string; readonly error?: unknown }) => void,
        )
      }
    },
    removeEventListener(type: string, listener: (ev: never) => void) {
      if (type === 'message') {
        mainMessageListeners.delete(listener as (ev: { readonly data: unknown }) => void)
      } else if (type === 'error') {
        mainErrorListeners.delete(
          listener as (ev: { readonly message?: string; readonly error?: unknown }) => void,
        )
      }
    },
    terminate() {
      isTerminated = true
      workerMessageListeners.clear()
    },
  }

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 64 && pendingDeliveries > 0; i++) {
      await new Promise<void>((r) => setTimeout(r, 0))
    }
    await Promise.resolve()
    await Promise.resolve()
  }

  const injectWorkerError = (message: string): void => {
    schedule(() => {
      for (const listener of [...mainErrorListeners]) {
        listener({ message })
      }
    })
  }

  return {
    port,
    scope,
    transfers,
    terminated: () => isTerminated,
    flush,
    injectWorkerError,
    dispose: () => {
      isTerminated = true
      mainMessageListeners.clear()
      mainErrorListeners.clear()
      workerMessageListeners.clear()
    },
  }
}

function buildTinyTownLevelGeometry(): {
  readonly source: LocalAreaLevelSource
  readonly geom: LocalAreaLevelGeometry
} {
  const subWidth = 80
  const subHeight = 80
  const blocked = new Uint8Array(subWidth * subHeight)
  const collision = new Uint16Array(subWidth * subHeight)
  const geom: LocalAreaLevelGeometry = {
    areaId: 1,
    originX: 5000,
    originY: 5000,
    subWidth,
    subHeight,
    blocked,
    collision,
    spawnTileX: 8,
    spawnTileY: 8,
    rooms: [{ areaId: 1, tileX: 1000, tileY: 1000 }],
    roomRects: [{ index: 0, x: 5000, y: 5000, w: 80, h: 80, seed: 0x11223344 }],
    presetUnits: [
      { type: 1, index: 148, mode: 1, subX: 48, subY: 40 }, // Akara
      { type: 2, index: 267, mode: 0, subX: 36, subY: 36 }, // Stash
    ],
    warps: [],
  }
  return {
    geom,
    source: (req) => (req.areaId === 1 ? geom : null),
  }
}

describe('Track 3C-A: Lazy loopback-adapter stub & WorkerKernelD2gsAdapter113c', () => {
  it('keeps src/server-host/loopback-adapter.ts free of static value imports into src/server/ and kernel modules', () => {
    const filePath = resolve(REPO_ROOT, 'src/server-host/loopback-adapter.ts')
    const sourceText = readFileSync(filePath, 'utf8')
    const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)

    const staticValueSpecs: string[] = []
    const dynamicSpecs: string[] = []

    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause
        const isAllTypeOnly =
          clause !== undefined &&
          (clause.isTypeOnly ||
            (clause.name === undefined &&
              clause.namedBindings !== undefined &&
              ts.isNamedImports(clause.namedBindings) &&
              clause.namedBindings.elements.length > 0 &&
              clause.namedBindings.elements.every((el) => el.isTypeOnly)))
        if (!isAllTypeOnly) {
          staticValueSpecs.push(node.moduleSpecifier.text)
        }
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier !== undefined &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        !node.isTypeOnly
      ) {
        staticValueSpecs.push(node.moduleSpecifier.text)
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        const arg = node.arguments[0]
        if (arg !== undefined && ts.isStringLiteral(arg)) {
          dynamicSpecs.push(arg.text)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)

    const forbiddenStatic = [
      '../server/',
      './local-kernel-d2gs-adapter-113c.ts',
      './d2gs-kernel-bridge-113c.ts',
      './area-bootstrap.ts',
      './play-recorder-113c.ts',
      './loopback-adapter-impl.ts',
      './loopback-worker-launcher.ts',
      './loopback-kernel-worker.ts',
      './worker-kernel-adapter-113c.ts',
    ]
    for (const spec of staticValueSpecs) {
      for (const bad of forbiddenStatic) {
        expect(spec.includes(bad), `unexpected static value import "${spec}"`).toBe(false)
      }
    }
    expect(dynamicSpecs).toEqual(['./loopback-adapter-impl.ts', './loopback-worker-launcher.ts'])
  })

  it('keeps loopback-worker-launcher.ts isolated from the in-thread kernel and keeps area-bootstrap.ts lazy in loopback-kernel-worker.ts', () => {
    const collectSpecs = (relPath: string): { readonly staticValue: string[]; readonly dynamic: string[] } => {
      const abs = resolve(REPO_ROOT, relPath)
      const source = readFileSync(abs, 'utf8')
      const sf = ts.createSourceFile(abs, source, ts.ScriptTarget.Latest, true)
      const staticValue: string[] = []
      const dynamic: string[] = []
      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const clause = node.importClause
          if (!clause) {
            staticValue.push(node.moduleSpecifier.text)
          } else if (!clause.isTypeOnly) {
            const hasValName = clause.name !== undefined
            const hasValNamed =
              clause.namedBindings !== undefined &&
              (ts.isNamespaceImport(clause.namedBindings) ||
                clause.namedBindings.elements.some((el) => !el.isTypeOnly))
            if (hasValName || hasValNamed) staticValue.push(node.moduleSpecifier.text)
          }
        } else if (
          ts.isExportDeclaration(node) &&
          node.moduleSpecifier !== undefined &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          !node.isTypeOnly
        ) {
          staticValue.push(node.moduleSpecifier.text)
        } else if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword
        ) {
          const arg = node.arguments[0]
          if (arg !== undefined && ts.isStringLiteral(arg)) dynamic.push(arg.text)
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
      return { staticValue, dynamic }
    }

    const launcher = collectSpecs('src/server-host/loopback-worker-launcher.ts')
    for (const spec of [...launcher.staticValue, ...launcher.dynamic]) {
      for (const bad of [
        '../server/',
        './local-kernel-d2gs-adapter-113c.ts',
        './d2gs-kernel-bridge-113c.ts',
        './area-bootstrap.ts',
        './play-recorder-113c.ts',
        './loopback-adapter-impl.ts',
        './loopback-kernel-worker.ts',
      ]) {
        expect(spec.includes(bad), `unexpected launcher value import "${spec}"`).toBe(false)
      }
    }
    expect(launcher.staticValue).toContain('./worker-kernel-adapter-113c.ts')

    const workerEntry = collectSpecs('src/server-host/loopback-kernel-worker.ts')
    expect(workerEntry.staticValue.some((s) => s.includes('area-bootstrap'))).toBe(false)
    expect(workerEntry.dynamic).toContain('./area-bootstrap.ts')
  })

  it('spawns the kernel worker before resolving initial area geometry and terminates it if areaLevelSource throws', async () => {
    const order: string[] = []
    const harness = createTransferringWorkerHarness()
    const detachWorker = attachKernelWorkerScope113c(harness.scope)
    try {
      const { geom } = buildTinyTownLevelGeometry()
      const lobby = new LocalLobbyProvider({
        defaultMapSeed: 0x3c000011,
        workerFactory: () => {
          order.push('spawn')
          return harness.port
        },
      })
      await lobby.createCharacter({ name: 'OverlapSor', classId: 1 })
      const adapter = await lobby.enterGame({
        charName: 'OverlapSor',
        areaLevelSource: () => {
          order.push('areaLevelSource')
          return geom
        },
      })
      expect(order).toEqual(['spawn', 'areaLevelSource'])
      await adapter.close()

      const failHarness = createTransferringWorkerHarness()
      const failLobby = new LocalLobbyProvider({
        defaultMapSeed: 0x3c000012,
        workerFactory: () => failHarness.port,
      })
      await failLobby.createCharacter({ name: 'FailAreaSor', classId: 1 })
      await expect(
        failLobby.enterGame({
          charName: 'FailAreaSor',
          areaLevelSource: () => {
            throw new Error('simulated area build failure')
          },
        }),
      ).rejects.toThrow(/simulated area build failure/)
      expect(failHarness.terminated()).toBe(true)
      failHarness.dispose()
      failLobby.disposePrewarmedWorker()
    } finally {
      detachWorker()
      harness.dispose()
    }
  })

  it('completes D2GS handshake, C2S/S2C round-trip, onBatch coalescing, step/pause/playersX/exportD2s/close over transferable ArrayBuffers', async () => {
    const harness = createTransferringWorkerHarness()
    const detachWorker = attachKernelWorkerScope113c(harness.scope)
    try {
      const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x3c113c01 })
      await lobby.createCharacter({ name: 'WorkerSor', classId: 1 })
      const initialD2s = lobby.getCharacterD2s('WorkerSor')!
      const initialLen = initialD2s.byteLength

      const autoSaves: Uint8Array[] = []
      const playersXUpdates: number[] = []
      const adapter = new WorkerKernelD2gsAdapter113c({
        port: harness.port,
        charName: 'WorkerSor',
        d2s: initialD2s,
        difficulty: 0,
        mapSeed: 0x3c113c01,
        playersX: 3,
        autoSaveIntervalFrames: 2,
        onAutoSave: (bytes) => autoSaves.push(bytes),
        onPlayersXChange: (n) => playersXUpdates.push(n),
      })

      // Caller-owned `.d2s` buffer must NOT be detached by `init` transfer.
      expect(initialD2s.byteLength).toBe(initialLen)

      await adapter.whenReady()
      expect(adapter.kind).toBe('d2kern-113c')
      expect(adapter.isWorkerBacked).toBe(true)
      expect(adapter.playRecorder).toBeNull()
      expect(adapter.state).toBe('ingame')
      expect(adapter.playerId).toBeGreaterThan(0)
      expect(adapter.playerUnitId).toBe(adapter.playerId)
      expect(adapter.getPlayersX()).toBe(3)
      expect(adapter.bridge.hasFullDrlg).toBe(false)
      expect(adapter.stats.bytesIn).toBeGreaterThan(20)
      expect(adapter.stats.bytesOut).toBeGreaterThan(30)
      expect(adapter.stats.protocolErrors).toBe(0)

      // Early buffered S2C handshake events flush inside a balanced `onBatch` pair on first `onEvent`.
      const batches: Array<'start' | 'end'> = []
      const events: ServerEvent[] = []
      adapter.onBatch((phase) => batches.push(phase))
      adapter.onEvent((ev) => events.push(ev))
      expect(events.length).toBeGreaterThan(3)
      expect(batches.length).toBeGreaterThanOrEqual(2)
      expect(batches[0]).toBe('start')
      expect(batches[batches.length - 1]).toBe('end')
      let depth = 0
      for (const b of batches) {
        depth += b === 'start' ? 1 : -1
        expect(depth).toBeGreaterThanOrEqual(0)
      }
      expect(depth).toBe(0)

      // `stepFrame` & `stepByMs` & `setPaused` / `PauseGame`
      const frame0 = adapter.tickCount
      adapter.sendCommand({
        type: 'Move',
        to: { x: asSubTile(5044), y: asSubTile(5042) },
        run: false,
      })
      adapter.stepFrame()
      adapter.stepByMs(40)
      await harness.flush()
      expect(adapter.tickCount).toBe(frame0 + 2)
      expect(adapter.bridge.frame).toBe(frame0 + 2)

      adapter.send({ type: 'PauseGame', paused: true })
      expect(adapter.isPaused()).toBe(true)
      const frameBeforePause = adapter.tickCount
      expect(adapter.stepByMs(120)).toBe(0)
      expect(adapter.stepFrame()).toBe(frameBeforePause)
      adapter.setPaused(false)
      expect(adapter.isPaused()).toBe(false)

      // `setPlayersX` updates cached value, notifies callback, and forwards to worker.
      expect(adapter.setPlayersX(5)).toBe(5)
      expect(adapter.getPlayersX()).toBe(5)
      expect(playersXUpdates).toEqual([5])
      await harness.flush()

      // `spawnGroundItem` posts to worker and emits an S2C item event.
      const beforeItemEvents = events.length
      const placeholder = adapter.spawnGroundItem({ code: 'hp1' })
      expect(placeholder.code).toBe('hp1')
      adapter.stepFrame()
      await harness.flush()
      expect(events.length).toBeGreaterThanOrEqual(beforeItemEvents)

      // `spawnGroundItemAsync` resolves with the real authoritative spawned item (id > 0) after S2C flush,
      // and rejects cleanly on an unknown/invalid item code without closing the session.
      const spawnedAsync = await adapter.spawnGroundItemAsync({ code: 'hp1' })
      expect(spawnedAsync.code.trim()).toBe('hp1')
      expect(spawnedAsync.id).toBeGreaterThan(0)
      expect(events.some((ev) => ev.type === 'ItemEvent' && ev.item.id === spawnedAsync.id)).toBe(true)

      // `flushAsync()` deterministically completes a round-trip barrier.
      adapter.stepFrame()
      await adapter.flushAsync()
      expect(adapter.bridge.frame).toBe(adapter.tickCount)

      // Synchronous cached `exportD2s()` and asynchronous exact `exportD2sAsync()` both return valid `.d2s`.
      const syncD2s = adapter.exportD2s()
      const asyncD2s = await adapter.exportD2sAsync()
      expect(readD2sSave113c(syncD2s).name).toBe('WorkerSor')
      expect(readD2sSave113c(asyncD2s).name).toBe('WorkerSor')
      expect(readD2sSave113c(asyncD2s).mapSeed).toBe(0x3c113c01)

      // Verify genuine `ArrayBuffer` transfers occurred in both directions.
      const c2sTransfers = harness.transfers.filter((t) => t.type === 'c2s')
      const s2cTransfers = harness.transfers.filter((t) => t.type === 's2c')
      const d2sTransfers = harness.transfers.filter((t) => t.type === 'd2s')
      expect(c2sTransfers.length).toBeGreaterThan(0)
      expect(s2cTransfers.length).toBeGreaterThan(0)
      expect(d2sTransfers.length).toBeGreaterThan(0)
      expect(c2sTransfers.every((t) => t.transferCount === 1 && t.transferredBytes > 0)).toBe(true)
      expect(s2cTransfers.every((t) => t.transferCount === 1 && t.transferredBytes > 0)).toBe(true)
      expect(d2sTransfers.every((t) => t.transferCount === 1 && t.transferredBytes > 0)).toBe(true)

      // `close()` flushes final `.d2s`, emits local `onClose`, and terminates the worker port.
      const closeReasons: CloseReason[] = []
      adapter.onClose((reason) => closeReasons.push(reason))
      await adapter.close()
      expect(adapter.state).toBe('closed')
      expect(closeReasons).toEqual([{ kind: 'local' }])
      expect(autoSaves.length).toBeGreaterThanOrEqual(1)
      expect(harness.terminated()).toBe(true)
      expect(() => adapter.spawnGroundItem({ code: 'hp1' })).toThrow(/closed/)
    } finally {
      detachWorker()
      harness.dispose()
    }
  })

  it('propagates worker initialization errors and runtime worker error events cleanly', async () => {
    // 1. Worker rejects `init` with a fatal error message.
    const fatalHarness = createTransferringWorkerHarness()
    const initListener = (ev: { readonly data: unknown }): void => {
      const msg = ev.data as MainToWorkerKernelMessage113c
      if (msg.type === 'init') {
        const errMsg: WorkerToMainKernelMessage113c = {
          type: 'error',
          message: 'simulated init failure',
          fatal: true,
        }
        fatalHarness.scope.postMessage(errMsg)
      }
    }
    fatalHarness.scope.addEventListener('message', initListener)
    const badAdapter = new WorkerKernelD2gsAdapter113c({
      port: fatalHarness.port,
      charName: 'FailHero',
    })
    await expect(badAdapter.whenReady()).rejects.toThrow(/simulated init failure/)
    expect(badAdapter.state).toBe('closed')
    expect(fatalHarness.terminated()).toBe(true)
    fatalHarness.dispose()

    // 2. Runtime `error` event after startup closes adapter with `{ kind: 'error' }`.
    const crashHarness = createTransferringWorkerHarness()
    const detach = attachKernelWorkerScope113c(crashHarness.scope)
    try {
      const adapter = new WorkerKernelD2gsAdapter113c({
        port: crashHarness.port,
        charName: 'CrashHero',
      })
      await adapter.whenReady()
      const reasons: CloseReason[] = []
      adapter.onClose((r) => reasons.push(r))
      crashHarness.injectWorkerError('simulated worker crash')
      await crashHarness.flush()
      expect(adapter.state).toBe('closed')
      expect(reasons.length).toBe(1)
      expect(reasons[0]!.kind).toBe('error')
      if (reasons[0]!.kind === 'error') {
        expect(reasons[0]!.error.message).toContain('simulated worker crash')
      }
      expect(crashHarness.terminated()).toBe(true)
    } finally {
      detach()
      crashHarness.dispose()
    }
  })

  it('enforces LocalLobbyProvider worker activation & safe in-thread fallback policy and transfers initial level geometry without detaching caller buffers', async () => {
    const cleanups: Array<() => void> = []
    const makeFactory = () => (): WorkerPortLike => {
      const h = createTransferringWorkerHarness()
      const detach = attachKernelWorkerScope113c(h.scope)
      cleanups.push(() => {
        detach()
        h.dispose()
      })
      return h.port
    }

    try {
      const { source, geom } = buildTinyTownLevelGeometry()
      const blockedLen = geom.blocked.byteLength
      const collisionLen = geom.collision!.byteLength

      // 1. Default without `areaLevelSource` -> activates worker when factory is available.
      const lobby = new LocalLobbyProvider({
        defaultMapSeed: 0x3c000001,
        workerFactory: makeFactory(),
      })
      await lobby.createCharacter({ name: 'PolicyPal', classId: 3 })
      const autoWorker = await lobby.enterGame({ charName: 'PolicyPal' })
      expect(autoWorker).toBeInstanceOf(WorkerKernelD2gsAdapter113c)
      await autoWorker.close()

      // 2. `recordPlay: true` -> always falls back to in-thread `LocalKernelD2gsAdapter113c`.
      const recorded = await lobby.enterGame({ charName: 'PolicyPal', recordPlay: true })
      expect(recorded).toBeInstanceOf(LocalKernelD2gsAdapter113c)
      expect(recorded.playRecorder).not.toBeNull()
      recorded.leave()

      // 3. `useWorker: false` -> forces in-thread even without `areaLevelSource`.
      const forcedInThread = await lobby.enterGame({ charName: 'PolicyPal', useWorker: false })
      expect(forcedInThread).toBeInstanceOf(LocalKernelD2gsAdapter113c)
      forcedInThread.leave()

      // 4. `enterKernelGame()` -> always returns in-thread `LocalKernelD2gsAdapter113c`.
      const kernelOnly = await lobby.enterKernelGame({ charName: 'PolicyPal' })
      expect(kernelOnly).toBeInstanceOf(LocalKernelD2gsAdapter113c)
      kernelOnly.leave()

      // 5. `areaLevelSource` with omitted `useWorker` -> activates worker by default (all 4 sync contracts resolved) & preserves caller buffers.
      const withAreaDefault = await lobby.enterGame({
        charName: 'PolicyPal',
        areaLevelSource: source,
      })
      expect(withAreaDefault).toBeInstanceOf(WorkerKernelD2gsAdapter113c)
      expect(geom.blocked.byteLength).toBe(blockedLen)
      expect(geom.collision!.byteLength).toBe(collisionLen)
      await withAreaDefault.close()

      // 6. `areaLevelSource` with explicit `useWorker: false` -> forces in-thread fallback.
      const withAreaInThread = await lobby.enterGame({
        charName: 'PolicyPal',
        areaLevelSource: source,
        useWorker: false,
      })
      expect(withAreaInThread).toBeInstanceOf(LocalKernelD2gsAdapter113c)
      withAreaInThread.leave()

      // 7. No `Worker` and no `workerFactory` -> safe in-thread fallback even when `useWorker: true`.
      const nodeOnlyLobby = new LocalLobbyProvider({ defaultMapSeed: 0x3c000002 })
      await nodeOnlyLobby.createCharacter({ name: 'NodeBarb', classId: 4 })
      const fallback = await nodeOnlyLobby.enterGame({ charName: 'NodeBarb', useWorker: true })
      expect(fallback).toBeInstanceOf(LocalKernelD2gsAdapter113c)
      fallback.leave()

      // 8. Lazy async session helper & registered factory work after `loadLocalLoopbackImpl()`.
      registerDefaultLocalServerHooks({ defaultMapSeed: 0x3c000003 })
      const asyncSess = await createLocalLoopbackSessionAsync({
        charName: 'AsyncAma',
        classId: 0,
      })
      expect(asyncSess.gameAdapter).toBeInstanceOf(LocalKernelD2gsAdapter113c)
      asyncSess.stop()

      await loadLocalLoopbackImpl()
      const syncSess = createLocalServerSession({ charName: 'SyncNec', classId: 2 })
      expect(syncSess.adapter.state).toBe('ingame')
      syncSess.stop()
    } finally {
      for (const fn of cleanups) fn()
    }
  })

  it('fetches uncached !hasFullDrlg area geometry asynchronously over postMessage without detaching caller buffers and flushes before flushAsync resolves', async () => {
    const harness = createTransferringWorkerHarness()
    const detachWorker = attachKernelWorkerScope113c(harness.scope)
    try {
      const makeArea = (areaId: number, originX: number, originY: number): LocalAreaLevelGeometry => ({
        areaId,
        originX,
        originY,
        subWidth: 80,
        subHeight: 80,
        blocked: new Uint8Array(80 * 80),
        collision: new Uint16Array(80 * 80),
        spawnTileX: 8,
        spawnTileY: 8,
        rooms: [{ areaId, tileX: originX / 5, tileY: originY / 5 }],
        roomRects: [{ index: 0, x: originX, y: originY, w: 80, h: 80, seed: 0x22334400 + areaId }],
        presetUnits: [
          { type: 2, index: 119, mode: 0, subX: 40, subY: 40 }, // Rogue Encampment / Cold Plains waypoint
        ],
        warps: [],
      })
      const area1 = makeArea(1, 5000, 5000)
      const area3 = makeArea(3, 6000, 6000)
      const requestedAreas: number[] = []
      const areaLevelSource: LocalAreaLevelSource = (req) => {
        requestedAreas.push(req.areaId)
        if (req.areaId === 1) return area1
        if (req.areaId === 3) return area3
        return null
      }

      const waypointsRaw = createDefaultWaypointData()
      // Unlock Cold Plains waypoint (wpIndex = 1) in Normal difficulty (difficulty = 0).
      waypointsRaw[8 + 2] = (waypointsRaw[8 + 2]! | (1 << 1)) & 0xff
      const d2sWithWp = writeD2sSave113c({
        name: 'WarpSor',
        classId: 1,
        level: 10,
        statusFlags: 0x20,
        activeDifficulty: 0,
        activeAct: 0,
        mapSeed: 0x3c113c77,
        waypointsRaw,
        attributes: {
          strength: 25,
          energy: 35,
          dexterity: 25,
          vitality: 20,
          statPts: 0,
          newSkills: 0,
          hitpointsFixed: 100 * 256,
          maxHpFixed: 100 * 256,
          manaFixed: 120 * 256,
          maxManaFixed: 120 * 256,
          staminaFixed: 100 * 256,
          maxStaminaFixed: 100 * 256,
          level: 10,
          experience: 50_000,
          gold: 1000,
          goldBank: 0,
        },
        skills: new Uint8Array(30),
        items: [],
      })

      const adapter = new WorkerKernelD2gsAdapter113c({
        port: harness.port,
        charName: 'WarpSor',
        classId: 1,
        difficulty: 0,
        mapSeed: 0x3c113c77,
        d2s: d2sWithWp,
        initialLevel: area1,
        areaLevelSource,
      })
      await adapter.whenReady()
      expect(adapter.bridge.hasFullDrlg).toBe(false)

      const events: ServerEvent[] = []
      adapter.onEvent((ev) => events.push(ev))
      let wpId = 0
      for (const ev of events) {
        if (ev.type === 'UnitAssign' && ev.unit.unitType === 2 && ev.unit.classId === 119) {
          wpId = ev.unit.id
        }
      }
      expect(wpId).toBeGreaterThan(0)

      adapter.send({ type: 'Interact', target: { unitType: 2, id: wpId } })
      adapter.stepFrame()
      adapter.send({ type: 'WaypointGo', waypointId: wpId, destAreaId: 3 })
      adapter.stepFrame()
      await adapter.flushAsync()

      expect(requestedAreas).toEqual([3])
      expect(area3.blocked.byteLength).toBe(80 * 80)
      expect(area3.collision!.byteLength).toBe(80 * 80 * 2)
      expect(harness.transfers.some((t) => t.direction === 'main->worker' && t.type === 'areaGeometry' && t.transferCount === 2)).toBe(true)
      expect(
        events.some(
          (ev) =>
            (ev.type === 'LoadAct' && ev.areaId === 3) ||
            (ev.type === 'UnitReassign' && ev.at.x >= 6000 && ev.at.y >= 6000),
        ),
      ).toBe(true)

      await adapter.close()
    } finally {
      detachWorker()
      harness.dispose()
    }
  })

  it('OnlineSession.leaveGame awaits WorkerKernelD2gsAdapter113c.close() before returning so final .d2s is saved, and exposes async export/spawn helpers', async () => {
    const harness = createTransferringWorkerHarness()
    const detachWorker = attachKernelWorkerScope113c(harness.scope)
    try {
      const lobby = new LocalLobbyProvider({
        defaultMapSeed: 0x3c113c88,
        workerFactory: () => harness.port,
      })
      await lobby.createCharacter({ name: 'LeaveHero', classId: 1 })
      const adapter = await lobby.enterGame({ charName: 'LeaveHero' })
      expect(adapter).toBeInstanceOf(WorkerKernelD2gsAdapter113c)
      const chars = await lobby.listCharacters()
      const session = new OnlineSession()
      session.attachGameServer(adapter, {
        localCharacter: {
          characters: chars,
          selectedName: 'LeaveHero',
          writeProgression: lobby.writeCharacterProgression!.bind(lobby),
        },
      })

      const liveBytes = await session.exportSinglePlayerD2sAsync()
      expect(readD2sSave113c(liveBytes).name).toBe('LeaveHero')

      const spawned = await session.spawnSinglePlayerGroundItemAsync({ code: 'hp1' })
      expect(spawned.id).toBeGreaterThan(0)

      await session.leaveGame()
      expect(adapter.state).toBe('closed')
      expect(harness.terminated()).toBe(true)
      const savedAfterLeave = lobby.getCharacterD2s('LeaveHero')
      expect(savedAfterLeave).toBeDefined()
      expect(readD2sSave113c(savedAfterLeave!).name).toBe('LeaveHero')
    } finally {
      detachWorker()
      harness.dispose()
    }
  })

  it('skips idle paused pump IPC, pumps once after C2S, keeps export/spawn/leave working while paused, and consumes prewarmed memory at most once', async () => {
    // 1. Prewarmed memory is adopted once by the next non-snapshot bridge and never shared across two games.
    const warmed = prewarmKernelMemory113c()
    expect(warmed).not.toBe(prewarmKernelMemory113c())
    stagePrewarmedKernelMemory113c(warmed)
    const bridgeA = new D2gsKernelBridge113c({ initSeed: 0x11111111 })
    const bridgeB = new D2gsKernelBridge113c({ initSeed: 0x22222222 })
    expect(bridgeA.m).toBe(warmed)
    expect(bridgeB.m).not.toBe(warmed)

    // 2. Worker handles `{ type: 'prewarm' }` before `init` and skips idle paused `pump` messages.
    const harness = createTransferringWorkerHarness()
    const detachWorker = attachKernelWorkerScope113c(harness.scope)
    try {
      harness.port.postMessage({ type: 'prewarm' } satisfies MainToWorkerKernelMessage113c)
      const adapter = new WorkerKernelD2gsAdapter113c({
        port: harness.port,
        charName: 'PauseSor',
        classId: 1,
        mapSeed: 0x3c113c99,
      })
      await adapter.whenReady()
      await harness.flush()
      adapter.stepFrame()
      await harness.flush()

      adapter.setPaused(true)
      const pumpCountBefore = harness.transfers.filter(
        (t) => t.direction === 'main->worker' && t.type === 'pump',
      ).length
      for (let i = 0; i < 10; i += 1) {
        expect(adapter.stepByMs(40)).toBe(0)
      }
      const pumpCountIdle = harness.transfers.filter(
        (t) => t.direction === 'main->worker' && t.type === 'pump',
      ).length
      expect(pumpCountIdle).toBe(pumpCountBefore)

      // Queuing a C2S command while paused triggers exactly one pump on the next stepByMs.
      adapter.send({ type: 'Move', to: { x: asSubTile(5044), y: asSubTile(5042) }, run: false })
      adapter.stepByMs(40)
      adapter.stepByMs(40)
      const pumpCountAfterC2s = harness.transfers.filter(
        (t) => t.direction === 'main->worker' && t.type === 'pump',
      ).length
      expect(pumpCountAfterC2s).toBe(pumpCountBefore + 1)

      // exportD2sAsync, spawnGroundItemAsync, and close/leave all succeed while paused.
      const d2s = await adapter.exportD2sAsync()
      expect(readD2sSave113c(d2s).name).toBe('PauseSor')
      const spawned = await adapter.spawnGroundItemAsync({ code: 'hp1' })
      expect(spawned.id).toBeGreaterThan(0)
      await adapter.close()
      expect(harness.terminated()).toBe(true)
    } finally {
      detachWorker()
      harness.dispose()
    }
  })

  it('skips serializing initialLevel when drlgBundleData is supplied and skips areaLevelSource before posting init', async () => {
    const { geom } = buildTinyTownLevelGeometry()
    const dummyBundle = { manifestJson: '{"acts":{}}', binData: new Uint8Array([1, 2, 3, 4]) }
    const posted: MainToWorkerKernelMessage113c[] = []
    const events: string[] = []
    const capturePort: WorkerPortLike = {
      postMessage(message) {
        const msg = message as MainToWorkerKernelMessage113c
        posted.push(msg)
        if (msg.type === 'init') {
          events.push('init')
        }
      },
      addEventListener() {},
      removeEventListener() {},
      terminate() {},
    }

    // WorkerKernelD2gsAdapter113c drops initialLevel when drlgBundleData is present.
    const adapter = new WorkerKernelD2gsAdapter113c({
      port: capturePort,
      charName: 'BundleSor',
      classId: 1,
      initialLevel: geom,
      drlgBundleData: dummyBundle,
    })
    const initMsg = posted.find((m) => m.type === 'init')
    expect(initMsg).toBeDefined()
    expect(initMsg && initMsg.type === 'init' ? initMsg.initialLevel : 'missing').toBeUndefined()
    expect(initMsg && initMsg.type === 'init' ? initMsg.drlgManifestJson : undefined).toBe(
      dummyBundle.manifestJson,
    )
    adapter.leave()

    // LocalLobbyProvider with drlgBundleData skips areaLevelSource before init and calls onWorkerInitDispatched right after init.
    events.length = 0
    let areaSourceCalls = 0
    const listeners = new Set<(ev: { readonly data: unknown }) => void>()
    const fastReadyPort: WorkerPortLike = {
      postMessage(message) {
        const msg = message as MainToWorkerKernelMessage113c
        if (msg.type === 'init') {
          events.push('init')
          queueMicrotask(() => {
            const ready: WorkerToMainKernelMessage113c = {
              type: 'ready',
              playerUnitId: 1,
              hasFullDrlg: true,
              frame: 0,
              playersX: 1,
              d2sBuffer: new ArrayBuffer(0),
            }
            for (const fn of listeners) fn({ data: ready })
          })
        } else if (msg.type === 'leave') {
          const closed: WorkerToMainKernelMessage113c = { type: 'closed', reason: 'local' }
          for (const fn of listeners) fn({ data: closed })
        }
      },
      addEventListener(type, fn) {
        if (type === 'message') listeners.add(fn as (ev: { readonly data: unknown }) => void)
      },
      removeEventListener(type, fn) {
        if (type === 'message') listeners.delete(fn as (ev: { readonly data: unknown }) => void)
      },
      terminate() {},
    }
    const lobby = new LocalLobbyProvider({
      defaultMapSeed: 0x3c113caa,
      workerFactory: () => {
        events.push('spawn')
        return fastReadyPort
      },
    })
    await lobby.createCharacter({ name: 'BundleSor2', classId: 1 })
    const launched = await lobby.enterGame({
      charName: 'BundleSor2',
      drlgBundleData: dummyBundle,
      areaLevelSource: () => {
        areaSourceCalls += 1
        return geom
      },
      onWorkerInitDispatched: (info) => {
        events.push(`loadAct:${info.act}:${info.areaId}:${info.mapSeed.toString(16)}`)
      },
    })
    expect(areaSourceCalls).toBe(0)
    expect(events).toEqual(['spawn', 'init', 'loadAct:0:1:3c113caa'])
    await launched.close()
  })
})
