/**
 * @file src/server-host/worker-kernel-adapter-113c.ts
 * Main-thread `GameServerAdapter` proxy backed by a dedicated Web Worker running
 * `LocalKernelStreamHost113c` (`D2gsKernelBridge113c` + pure `src/server/**`).
 *
 * Exchanges raw uncompressed D2GS C2S/S2C byte frames over transferable `ArrayBuffer`s
 * (`postMessage(msg, [buf])`) while hosting the real `D2gsSession` + `D2gsAdapter` locally
 * so `onEvent`, `onBatch`, `onClose`, `stats`, and `d2gsAdapter.listenerErrors` match
 * remote D2GS and in-thread `LocalKernelD2gsAdapter113c` behavior.
 *
 * Strictly isomorphic & deterministic: zero DOM globals, zero Node built-ins, zero
 * `Math.random()` or wall-clock calls, and zero static imports of `src/server/**` or `src/common/**`.
 */

import {
  D2gsAdapter,
  D2gsSession,
  TypedEmitter,
  getDefault113cItemDataTables,
  readD2sSave113c,
  type ByteStream,
  type CharClassId,
  type ClientCommand,
  type Clock,
  type CloseReason,
  type GameServerAdapter,
  type GameServerStats,
  type ItemData,
  type ItemDataTables,
  type LocalAreaActSpawn,
  type LocalAreaLevelGeometry,
  type LocalAreaLevelPresetUnit,
  type LocalAreaLevelRequest,
  type LocalAreaLevelSource,
  type LocalAreaLevelWarp,
  type LocalAreaRoomRect,
  type LocalAreaRoomReveal,
  type LocalDrlgBundleData,
  type ServerEvent,
} from '../netproto/index.ts'
import type { LocalKernelD2gsAdapter113c } from './local-kernel-d2gs-adapter-113c.ts'

const WORKER_KERNEL_FRAME_MS_113C = 40
const WORKER_MAX_CATCHUP_FRAMES_113C = 5

const CLASS_CODE_TO_ID_113C: Readonly<Record<string, CharClassId>> = {
  ama: 0,
  amazon: 0,
  sor: 1,
  sorceress: 1,
  nec: 2,
  necromancer: 2,
  pal: 3,
  paladin: 3,
  bar: 4,
  barbarian: 4,
  dru: 5,
  druid: 5,
  ass: 6,
  asn: 6,
  assassin: 6,
}

function resolveWorkerCharClassId113c(raw: CharClassId | number | string | undefined): CharClassId {
  if (raw === undefined) return 0
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 0 && raw <= 6) return raw as CharClassId
    throw new RangeError(`Invalid 1.13c character class id: ${String(raw)}`)
  }
  const trimmed = raw.trim().toLowerCase()
  const mapped = CLASS_CODE_TO_ID_113C[trimmed]
  if (mapped !== undefined) return mapped
  if (/^[0-6]$/.test(trimmed)) return Number(trimmed) as CharClassId
  throw new RangeError(`Invalid 1.13c character class specifier: "${raw}"`)
}

function resolveWorkerDifficulty113c(raw: 0 | 1 | 2 | undefined): 0 | 1 | 2 {
  if (raw === 2) return 2
  if (raw === 1) return 1
  return 0
}

function cloneToOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function cloneU16ToOwnedArrayBuffer(values: Uint16Array): ArrayBuffer {
  const copy = new Uint16Array(values.length)
  copy.set(values)
  return copy.buffer
}

function serializeAreaLevelGeometry(
  level: LocalAreaLevelGeometry,
  transfer: ArrayBuffer[],
): SerializedAreaLevelGeometry113c {
  const blockedBuffer = cloneToOwnedArrayBuffer(level.blocked)
  transfer.push(blockedBuffer)
  let collisionBuffer: ArrayBuffer | undefined
  if (level.collision !== undefined) {
    collisionBuffer = cloneU16ToOwnedArrayBuffer(level.collision)
    transfer.push(collisionBuffer)
  }
  return {
    areaId: level.areaId,
    originX: level.originX,
    originY: level.originY,
    subWidth: level.subWidth,
    subHeight: level.subHeight,
    blockedBuffer,
    ...(collisionBuffer !== undefined ? { collisionBuffer } : {}),
    spawnTileX: level.spawnTileX,
    spawnTileY: level.spawnTileY,
    rooms: level.rooms,
    roomRects: level.roomRects,
    ...(level.adjacentAreaIds !== undefined ? { adjacentAreaIds: level.adjacentAreaIds } : {}),
    presetUnits: level.presetUnits,
    warps: level.warps,
    ...(level.actSpawn !== undefined ? { actSpawn: level.actSpawn } : {}),
  }
}

/** Structural dedicated-worker handle (ES2022-only; testable in Node/Vitest without real Workers). */
export interface WorkerPortLike {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  addEventListener(
    type: 'error',
    listener: (event: { readonly message?: string; readonly error?: unknown }) => void,
  ): void
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  removeEventListener(
    type: 'error',
    listener: (event: { readonly message?: string; readonly error?: unknown }) => void,
  ): void
  terminate(): void
}

/** Structural worker-side global scope contract implemented by dedicated browser workers and mocks. */
export interface WorkerGlobalScopeLike {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
}

/** Structured-cloneable `LocalAreaLevelGeometry` payload with transferable collision/blocked buffers. */
export interface SerializedAreaLevelGeometry113c {
  readonly areaId: number
  readonly originX: number
  readonly originY: number
  readonly subWidth: number
  readonly subHeight: number
  readonly blockedBuffer: ArrayBuffer
  readonly collisionBuffer?: ArrayBuffer | undefined
  readonly spawnTileX: number
  readonly spawnTileY: number
  readonly rooms: readonly LocalAreaRoomReveal[]
  readonly roomRects: readonly LocalAreaRoomRect[]
  readonly adjacentAreaIds?: readonly number[] | undefined
  readonly presetUnits: readonly LocalAreaLevelPresetUnit[]
  readonly warps: readonly LocalAreaLevelWarp[]
  readonly actSpawn?: LocalAreaActSpawn | undefined
}

export type MainToWorkerKernelMessage113c =
  | { readonly type: 'prewarm' }
  | {
      readonly type: 'init'
      readonly charName: string
      readonly classId: CharClassId
      readonly level?: number | undefined
      readonly difficulty: 0 | 1 | 2
      readonly gameType?: 0 | 1 | 2 | 3 | undefined
      readonly mapSeed: number
      readonly areaId?: number | undefined
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly playersX: number
      readonly allowPause: boolean
      readonly d2sBuffer?: ArrayBuffer | undefined
      readonly drlgManifestJson?: string | undefined
      readonly drlgBinBuffer?: ArrayBuffer | undefined
      readonly initialLevel?: SerializedAreaLevelGeometry113c | undefined
      readonly hasAreaLevelSource?: boolean | undefined
      readonly autoSaveIntervalFrames?: number | undefined
    }
  | { readonly type: 'c2s'; readonly buffer: ArrayBuffer }
  | { readonly type: 'logonComplete' }
  | { readonly type: 'step'; readonly frames: number }
  | { readonly type: 'pump' }
  | { readonly type: 'sync'; readonly requestId: number }
  | { readonly type: 'setPaused'; readonly paused: boolean }
  | { readonly type: 'setPlayersX'; readonly value: number }
  | { readonly type: 'exportD2s'; readonly requestId: number }
  | {
      readonly type: 'spawnGroundItem'
      readonly item: Partial<ItemData> & { readonly code: string }
      readonly requestId?: number | undefined
    }
  | {
      readonly type: 'areaGeometry'
      readonly areaId: number
      readonly level: SerializedAreaLevelGeometry113c | null
    }
  | { readonly type: 'leave' }

export type WorkerToMainKernelMessage113c =
  | { readonly type: 's2c'; readonly buffer: ArrayBuffer }
  | {
      readonly type: 'ready'
      readonly playerUnitId: number
      readonly hasFullDrlg: boolean
      readonly frame: number
      readonly playersX: number
      readonly d2sBuffer: ArrayBuffer
    }
  | { readonly type: 'state'; readonly frame: number; readonly playersX?: number | undefined }
  | { readonly type: 'syncAck'; readonly requestId: number }
  | {
      readonly type: 'spawnedGroundItem'
      readonly requestId: number
      readonly item?: ItemData | undefined
      readonly error?: string | undefined
    }
  | {
      readonly type: 'requestAreaGeometry'
      readonly act: number
      readonly areaId: number
      readonly mapSeed: number
      readonly difficulty: 0 | 1 | 2
    }
  | {
      readonly type: 'd2s'
      readonly d2sBuffer: ArrayBuffer
      readonly requestId?: number | undefined
      readonly reason: 'autosave' | 'snapshot' | 'leave'
    }
  | {
      readonly type: 'closed'
      readonly reason: 'local' | 'remote' | 'error'
      readonly message?: string | undefined
    }
  | { readonly type: 'error'; readonly message: string; readonly fatal: boolean }

/** Minimal read-only bridge summary exposed on `WorkerKernelD2gsAdapter113c.bridge`. */
export interface WorkerKernelBridgeSummary113c {
  readonly hasFullDrlg: boolean
  readonly frame: number
}

export interface WorkerKernelD2gsAdapterOptions113c {
  readonly port: WorkerPortLike
  readonly charName?: string | undefined
  readonly playerName?: string | undefined
  readonly name?: string | undefined
  readonly classId?: CharClassId | number | string | undefined
  readonly charClass?: CharClassId | number | string | undefined
  readonly level?: number | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly gameType?: 0 | 1 | 2 | 3 | undefined
  readonly mapSeed?: number | undefined
  readonly seed?: number | undefined
  readonly areaId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly playersX?: number | undefined
  readonly onPlayersXChange?: ((playersX: number) => void) | undefined
  readonly allowPause?: boolean | undefined
  readonly d2s?: Uint8Array | undefined
  readonly d2sBytes?: Uint8Array | undefined
  readonly onAutoSave?: ((d2sBytes: Uint8Array) => void) | undefined
  readonly initialLevel?: LocalAreaLevelGeometry | null | undefined
  /** Main-thread area geometry resolver queried asynchronously on uncached `!hasFullDrlg` warps. */
  readonly areaLevelSource?: LocalAreaLevelSource | undefined
  readonly drlgBundleData?: LocalDrlgBundleData | undefined
  readonly tables?: ItemDataTables | undefined
  /** Periodic worker-side `.d2s` refresh cadence in frames (`default 125` = 5 s at 25 Hz; `0` disables). */
  readonly autoSaveIntervalFrames?: number | undefined
}

/** Union of the in-thread and worker-backed `d2kern-113c` local adapters. */
export type LocalKernelAdapter113c = LocalKernelD2gsAdapter113c | WorkerKernelD2gsAdapter113c

class WorkerClientByteStream implements ByteStream {
  readonly label = 'worker-d2kern-113c:client'
  private readonly port: WorkerPortLike
  private readonly onWrite: (() => void) | undefined
  private readonly dataEmitter = new TypedEmitter<Uint8Array>()
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private closed = false

  constructor(port: WorkerPortLike, onWrite?: () => void) {
    this.port = port
    this.onWrite = onWrite
  }

  write(bytes: Uint8Array): void {
    if (this.closed) return
    const buffer = cloneToOwnedArrayBuffer(bytes)
    const msg: MainToWorkerKernelMessage113c = { type: 'c2s', buffer }
    this.port.postMessage(msg, [buffer])
    this.onWrite?.()
  }

  receive(chunk: Uint8Array): void {
    if (this.closed) return
    this.dataEmitter.emit(chunk)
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
  }

  onData(cb: (chunk: Uint8Array) => void): () => void {
    return this.dataEmitter.on(cb)
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    return this.closeEmitter.on(cb)
  }
}

function buildPendingGroundItemPlaceholder(
  item: Partial<ItemData> & { readonly code: string },
): ItemData {
  const code = item.code.trim()
  const rawCode = item.rawCode ?? code.padEnd(4, ' ').slice(0, 4)
  return {
    id: item.id ?? 0,
    itemId: item.itemId ?? item.id ?? 0,
    opcode: item.opcode ?? 0x9c,
    action: item.action ?? 0x02,
    category: item.category ?? 0,
    flags: item.flags ?? 0,
    rawFlags: item.rawFlags ?? item.flags ?? 0,
    version: item.version ?? 101,
    location: item.location ?? 3,
    container: item.container ?? 'ground',
    bodyLoc: item.bodyLoc ?? 0,
    equippedSlot: item.equippedSlot ?? 0,
    gridX: item.gridX ?? item.x ?? 0,
    gridY: item.gridY ?? item.y ?? 0,
    storePage: item.storePage ?? 0,
    storagePage: item.storagePage ?? 0,
    worldX: item.worldX ?? item.x ?? 0,
    worldY: item.worldY ?? item.y ?? 0,
    x: item.x ?? item.worldX ?? 0,
    y: item.y ?? item.worldY ?? 0,
    code,
    rawCode,
    compact: item.compact ?? false,
    simple: item.simple ?? false,
    identified: item.identified ?? true,
    socketed: item.socketed ?? false,
    ethereal: item.ethereal ?? false,
    runeword: item.runeword ?? false,
    personalized: item.personalized ?? false,
    isEar: item.isEar ?? false,
    newItem: item.newItem ?? true,
    starterItem: item.starterItem ?? false,
    broken: item.broken ?? false,
    inSocket: item.inSocket ?? false,
    equipped: item.equipped ?? false,
    socketedChildCount: item.socketedChildCount ?? 0,
    usedSockets: item.usedSockets ?? 0,
    totalSockets: item.totalSockets ?? 0,
    invWidth: item.invWidth ?? 1,
    invHeight: item.invHeight ?? 1,
    stats: item.stats ?? [],
    setBonusStats: item.setBonusStats ?? [],
    runewordStats: item.runewordStats ?? [],
  }
}

/**
 * Worker-backed Single-Player `GameServerAdapter` using transferable `ArrayBuffer` D2GS byte frames.
 * Await `whenReady()` before attaching to `OnlineSession` so the initial `[0xAF, 0x00] -> 0x68 ->
 * 0x02 -> 0x6B -> 0x03..0x04` handshake is complete and buffered in `d2gsAdapter`.
 */
export class WorkerKernelD2gsAdapter113c implements GameServerAdapter {
  readonly kind = 'd2kern-113c' as const
  readonly isWorkerBacked = true as const
  readonly playRecorder = null
  readonly d2gsAdapter: D2gsAdapter
  readonly session: D2gsSession
  readonly mapSeed: number
  readonly bridge: WorkerKernelBridgeSummary113c

  private readonly port: WorkerPortLike
  private readonly clientStream: WorkerClientByteStream
  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private readonly onAutoSave: ((d2sBytes: Uint8Array) => void) | undefined
  private readonly onPlayersXChange: ((playersX: number) => void) | undefined
  private readonly areaLevelSource: LocalAreaLevelSource | undefined
  private readonly allowPause: boolean

  private playerUnitIdValue = 0
  private hasFullDrlgValue = false
  private frameValue = 0
  private playersXValue: number
  private paused = false
  private pendingPausedPump = false
  private accumMs = 0
  private closed = false
  private terminated = false
  private ready = false
  private logonCompleteSent = false
  private cachedD2sBytes: Uint8Array | undefined
  private lastSavedD2sBytes: Uint8Array | undefined

  private nextExportRequestId = 1
  private readonly pendingExports = new Map<
    number,
    { readonly resolve: (bytes: Uint8Array) => void; readonly reject: (err: Error) => void }
  >()
  private nextSpawnRequestId = 1
  private readonly pendingSpawns = new Map<
    number,
    { readonly resolve: (item: ItemData) => void; readonly reject: (err: Error) => void }
  >()
  private nextSyncRequestId = 1
  private readonly pendingSyncs = new Map<number, () => void>()

  private readonly readyPromise: Promise<void>
  private resolveReady!: () => void
  private rejectReady!: (err: Error) => void

  private readonly closedPromise: Promise<void>
  private resolveClosed!: () => void

  private readonly onPortMessage: (event: { readonly data: unknown }) => void
  private readonly onPortError: (event: { readonly message?: string; readonly error?: unknown }) => void

  constructor(options: WorkerKernelD2gsAdapterOptions113c) {
    this.port = options.port
    this.onAutoSave = options.onAutoSave
    this.onPlayersXChange = options.onPlayersXChange
    this.areaLevelSource = options.areaLevelSource
    this.allowPause = options.allowPause !== false

    const rawD2s = options.d2s !== undefined ? options.d2s : options.d2sBytes
    if (rawD2s !== undefined) {
      this.cachedD2sBytes = new Uint8Array(rawD2s)
    }
    const parsedD2s = rawD2s !== undefined ? readD2sSave113c(rawD2s) : null

    const charName =
      options.charName !== undefined
        ? options.charName
        : options.playerName !== undefined
          ? options.playerName
          : options.name !== undefined
            ? options.name
            : parsedD2s !== null
              ? parsedD2s.name
              : 'Hero'

    const rawClass =
      options.classId !== undefined
        ? options.classId
        : options.charClass !== undefined
          ? options.charClass
          : parsedD2s !== null
            ? parsedD2s.charClass
            : 0
    const charClass = resolveWorkerCharClassId113c(rawClass)

    const difficulty = resolveWorkerDifficulty113c(
      options.difficulty !== undefined
        ? options.difficulty
        : parsedD2s !== null
          ? parsedD2s.activeDifficulty
          : 0,
    )

    const rawSeed =
      options.mapSeed !== undefined
        ? options.mapSeed
        : options.seed !== undefined
          ? options.seed
          : parsedD2s !== null && parsedD2s.mapSeed !== 0
            ? parsedD2s.mapSeed
            : 0x12345678
    this.mapSeed = (rawSeed >>> 0) || 1

    this.playersXValue =
      options.playersX !== undefined
        ? Math.max(1, Math.min(8, Math.floor(Number(options.playersX) || 1)))
        : 1

    this.bridge = {
      get hasFullDrlg(): boolean {
        return getHasFullDrlg()
      },
      get frame(): number {
        return getFrame()
      },
    }
    const getHasFullDrlg = (): boolean => this.hasFullDrlgValue
    const getFrame = (): number => this.frameValue

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    // Prevent unhandled-rejection noise if the worker fails synchronously before caller awaits `whenReady()`.
    this.readyPromise.catch(() => {})

    this.closedPromise = new Promise<void>((resolve) => {
      this.resolveClosed = resolve
    })

    const virtualClock: Clock = {
      now: () => (1000 + this.frameValue * WORKER_KERNEL_FRAME_MS_113C) >>> 0,
      setTimeout: () => () => {},
      setInterval: () => () => {},
    }

    this.clientStream = new WorkerClientByteStream(this.port, () => {
      this.pendingPausedPump = true
    })
    this.session = new D2gsSession({
      stream: this.clientStream,
      logon: {
        gameHash: this.mapSeed,
        gameToken: 1,
        charClass,
        versionByte: 0x0d,
        charName,
      },
      clock: virtualClock,
      pingIntervalMs: 60_000,
    })
    this.d2gsAdapter = new D2gsAdapter({
      session: this.session,
      tables: options.tables !== undefined ? options.tables : getDefault113cItemDataTables(),
      clock: virtualClock,
    })

    this.d2gsAdapter.onClose((reason) => {
      if (!this.ready) {
        const err =
          reason.kind === 'error'
            ? reason.error
            : new Error(`Worker kernel closed during logon (${reason.kind})`)
        this.failStartup(err)
      }
      if (!this.closed) {
        this.closed = true
        this.closeEmitter.emit(reason)
        this.terminatePort()
      }
    })

    this.onPortMessage = (event) => {
      this.handleWorkerMessage(event.data as WorkerToMainKernelMessage113c)
    }
    this.onPortError = (event) => {
      const detail =
        event.error instanceof Error
          ? event.error.message
          : typeof event.message === 'string' && event.message.length > 0
            ? event.message
            : 'Dedicated kernel worker error'
      this.handleWorkerFailure(new Error(detail))
    }

    this.port.addEventListener('message', this.onPortMessage)
    this.port.addEventListener('error', this.onPortError)

    const transfer: ArrayBuffer[] = []
    let d2sBuffer: ArrayBuffer | undefined
    if (rawD2s !== undefined) {
      d2sBuffer = cloneToOwnedArrayBuffer(rawD2s)
      transfer.push(d2sBuffer)
    }

    const level = options.initialLevel ?? null
    const drlgBundle =
      options.drlgBundleData !== undefined ? options.drlgBundleData : level?.drlgBundleData
    let drlgManifestJson: string | undefined
    let drlgBinBuffer: ArrayBuffer | undefined
    if (drlgBundle !== undefined) {
      drlgManifestJson = drlgBundle.manifestJson
      drlgBinBuffer = cloneToOwnedArrayBuffer(drlgBundle.binData)
      transfer.push(drlgBinBuffer)
    }

    // When full-DRLG `drlgBundle` is provided, the worker ignores `initialLevel` entirely;
    // skip cloning and transferring discarded `blocked`/`collision` buffers.
    const initialLevel =
      drlgBundle === undefined && level !== null
        ? serializeAreaLevelGeometry(level, transfer)
        : undefined

    const initMsg: MainToWorkerKernelMessage113c = {
      type: 'init',
      charName,
      classId: charClass,
      ...(options.level !== undefined ? { level: options.level } : {}),
      difficulty,
      ...(options.gameType !== undefined ? { gameType: options.gameType } : {}),
      mapSeed: this.mapSeed,
      ...(options.areaId !== undefined ? { areaId: options.areaId } : {}),
      ...(options.x !== undefined ? { x: options.x } : {}),
      ...(options.y !== undefined ? { y: options.y } : {}),
      playersX: this.playersXValue,
      allowPause: this.allowPause,
      ...(d2sBuffer !== undefined ? { d2sBuffer } : {}),
      ...(drlgManifestJson !== undefined ? { drlgManifestJson } : {}),
      ...(drlgBinBuffer !== undefined ? { drlgBinBuffer } : {}),
      ...(initialLevel !== undefined ? { initialLevel } : {}),
      ...(this.areaLevelSource !== undefined ? { hasAreaLevelSource: true } : {}),
      ...(options.autoSaveIntervalFrames !== undefined
        ? { autoSaveIntervalFrames: options.autoSaveIntervalFrames }
        : {}),
    }

    try {
      this.port.postMessage(initMsg, transfer)
    } catch (err) {
      this.handleWorkerFailure(err instanceof Error ? err : new Error(String(err)))
    }
  }

  whenReady(): Promise<void> {
    return this.readyPromise
  }

  private failStartup(err: Error): void {
    if (this.ready) return
    this.ready = true
    this.rejectReady(err)
  }

  private rejectPendingExports(err: Error): void {
    for (const pending of this.pendingExports.values()) {
      pending.reject(err)
    }
    this.pendingExports.clear()
  }

  private settlePendingRequestsOnClose(err: Error): void {
    this.rejectPendingExports(err)
    for (const pending of this.pendingSpawns.values()) {
      pending.reject(err)
    }
    this.pendingSpawns.clear()
    for (const resolveSync of this.pendingSyncs.values()) {
      resolveSync()
    }
    this.pendingSyncs.clear()
  }

  private terminatePort(): void {
    if (this.terminated) return
    this.terminated = true
    this.port.removeEventListener('message', this.onPortMessage)
    this.port.removeEventListener('error', this.onPortError)
    this.settlePendingRequestsOnClose(
      new Error('Worker kernel session closed before request completed'),
    )
    try {
      this.port.terminate()
    } catch {
      // Ignore duplicate termination errors from mock ports.
    }
    this.resolveClosed()
  }

  private handleWorkerFailure(err: Error): void {
    this.failStartup(err)
    this.rejectPendingExports(err)
    if (!this.closed) {
      this.closed = true
      this.clientStream.close({ kind: 'error', error: err })
      this.closeEmitter.emit({ kind: 'error', error: err })
    }
    this.terminatePort()
  }

  private handleWorkerMessage(msg: WorkerToMainKernelMessage113c): void {
    if (msg === null || typeof msg !== 'object') return
    switch (msg.type) {
      case 's2c': {
        if (this.closed) return
        this.clientStream.receive(new Uint8Array(msg.buffer))
        if (!this.logonCompleteSent && this.session.gameLogonSuccessCount > 0 && !this.closed) {
          this.logonCompleteSent = true
          const completeMsg: MainToWorkerKernelMessage113c = { type: 'logonComplete' }
          this.port.postMessage(completeMsg)
        }
        return
      }
      case 'ready': {
        if (this.ready) return
        this.playerUnitIdValue = msg.playerUnitId
        this.hasFullDrlgValue = msg.hasFullDrlg
        this.frameValue = msg.frame
        this.playersXValue = msg.playersX
        this.cachedD2sBytes = new Uint8Array(msg.d2sBuffer)
        this.ready = true
        this.resolveReady()
        return
      }
      case 'state': {
        if (this.closed) return
        this.frameValue = msg.frame
        if (msg.playersX !== undefined && msg.playersX !== this.playersXValue) {
          this.playersXValue = msg.playersX
          this.onPlayersXChange?.(msg.playersX)
        }
        return
      }
      case 'syncAck': {
        const resolveSync = this.pendingSyncs.get(msg.requestId)
        if (resolveSync !== undefined) {
          this.pendingSyncs.delete(msg.requestId)
          resolveSync()
        }
        return
      }
      case 'spawnedGroundItem': {
        const pending = this.pendingSpawns.get(msg.requestId)
        if (pending !== undefined) {
          this.pendingSpawns.delete(msg.requestId)
          if (msg.error !== undefined || msg.item === undefined) {
            pending.reject(new Error(msg.error ?? 'Worker failed to spawn ground item'))
          } else {
            pending.resolve(msg.item)
          }
        }
        return
      }
      case 'requestAreaGeometry': {
        if (this.closed || this.terminated) return
        const req: LocalAreaLevelRequest = {
          act: msg.act,
          areaId: msg.areaId,
          mapSeed: msg.mapSeed,
          difficulty: msg.difficulty,
        }
        let geom: LocalAreaLevelGeometry | null = null
        try {
          geom = this.areaLevelSource !== undefined ? (this.areaLevelSource(req) ?? null) : null
        } catch (err) {
          console.error(
            `[d2kern-worker] areaLevelSource failed for area ${String(msg.areaId)}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          )
        }
        const transfer: ArrayBuffer[] = []
        const level = geom !== null ? serializeAreaLevelGeometry(geom, transfer) : null
        const reply: MainToWorkerKernelMessage113c = {
          type: 'areaGeometry',
          areaId: msg.areaId,
          level,
        }
        try {
          this.port.postMessage(reply, transfer)
        } catch {
          // Port closed concurrently while resolving geometry.
        }
        return
      }
      case 'd2s': {
        const bytes = new Uint8Array(msg.d2sBuffer)
        this.cachedD2sBytes = bytes
        if (msg.reason === 'autosave' || msg.reason === 'leave') {
          this.lastSavedD2sBytes = bytes
          this.onAutoSave?.(new Uint8Array(bytes))
        }
        if (msg.requestId !== undefined) {
          const pending = this.pendingExports.get(msg.requestId)
          if (pending !== undefined) {
            this.pendingExports.delete(msg.requestId)
            pending.resolve(new Uint8Array(bytes))
          }
        }
        return
      }
      case 'closed': {
        const reason: CloseReason =
          msg.reason === 'error'
            ? { kind: 'error', error: new Error(msg.message ?? 'Worker kernel closed with error') }
            : msg.reason === 'remote'
              ? { kind: 'remote', ...(msg.message !== undefined ? { reason: msg.message } : {}) }
              : { kind: 'local' }
        if (!this.ready) {
          this.failStartup(
            reason.kind === 'error' ? reason.error : new Error('Worker kernel closed before ready'),
          )
        }
        if (!this.closed) {
          this.closed = true
          this.clientStream.close(reason)
          this.closeEmitter.emit(reason)
        }
        this.terminatePort()
        return
      }
      case 'error': {
        const err = new Error(msg.message)
        if (msg.fatal || !this.ready) {
          this.handleWorkerFailure(err)
        } else {
          this.rejectPendingExports(err)
          console.error(`[d2kern-worker] ${msg.message}`)
        }
        return
      }
    }
  }

  get playerUnitId(): number {
    return this.playerUnitIdValue
  }

  get playerId(): number {
    return this.playerUnitIdValue
  }

  get tickCount(): number {
    return this.frameValue
  }

  get state(): 'loading' | 'ingame' | 'inGame' | 'closed' {
    if (this.closed) return 'closed'
    return this.d2gsAdapter.state
  }

  get lastSavedD2s(): Uint8Array | undefined {
    return this.lastSavedD2sBytes
  }

  get stats(): GameServerStats {
    return this.d2gsAdapter.stats
  }

  getStats(): GameServerStats {
    return this.d2gsAdapter.stats
  }

  connect(): void {
    // Handshake is initiated automatically by the constructor and completes on `whenReady()`.
  }

  onEvent(cb: (ev: ServerEvent) => void): () => void {
    return this.d2gsAdapter.onEvent(cb)
  }

  onBatch(cb: (phase: 'start' | 'end') => void): () => void {
    return this.d2gsAdapter.onBatch(cb)
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    return this.closeEmitter.on(cb)
  }

  send(cmd: ClientCommand): void {
    if (this.closed) return
    if (cmd.type === 'LeaveGame') {
      this.leave()
      return
    }
    if (cmd.type === 'PauseGame') {
      this.setPaused(cmd.paused)
      return
    }
    this.d2gsAdapter.send(cmd)
  }

  sendCommand(cmd: ClientCommand): void {
    this.send(cmd)
  }

  private postPumpIfNeeded(): void {
    if (!this.pendingPausedPump) return
    this.pendingPausedPump = false
    const pumpMsg: MainToWorkerKernelMessage113c = { type: 'pump' }
    this.port.postMessage(pumpMsg)
  }

  stepFrame(): number {
    if (this.closed) return this.frameValue
    if (this.paused) {
      this.postPumpIfNeeded()
      return this.frameValue
    }
    this.pendingPausedPump = false
    this.frameValue += 1
    const stepMsg: MainToWorkerKernelMessage113c = { type: 'step', frames: 1 }
    this.port.postMessage(stepMsg)
    return this.frameValue
  }

  stepFrames(count: number): number {
    if (this.closed || !Number.isFinite(count) || count <= 0) {
      return this.frameValue
    }
    const n = Math.floor(count)
    if (this.paused) {
      this.postPumpIfNeeded()
      return this.frameValue
    }
    this.pendingPausedPump = false
    this.frameValue += n
    const stepMsg: MainToWorkerKernelMessage113c = { type: 'step', frames: n }
    this.port.postMessage(stepMsg)
    return this.frameValue
  }

  stepByMs(dtMs: number = WORKER_KERNEL_FRAME_MS_113C): number {
    if (this.closed) return 0
    if (this.paused) {
      this.accumMs = 0
      this.postPumpIfNeeded()
      return 0
    }
    const clampedDt = Math.max(
      0,
      Math.min(
        Number.isFinite(dtMs) ? dtMs : WORKER_KERNEL_FRAME_MS_113C,
        WORKER_MAX_CATCHUP_FRAMES_113C * WORKER_KERNEL_FRAME_MS_113C,
      ),
    )
    this.accumMs += clampedDt
    let steps = 0
    while (this.accumMs >= WORKER_KERNEL_FRAME_MS_113C && steps < WORKER_MAX_CATCHUP_FRAMES_113C) {
      this.accumMs -= WORKER_KERNEL_FRAME_MS_113C
      steps++
    }
    if (steps > 0) {
      this.pendingPausedPump = false
      this.frameValue += steps
      const stepMsg: MainToWorkerKernelMessage113c = { type: 'step', frames: steps }
      this.port.postMessage(stepMsg)
    }
    return steps
  }

  tick(dtMs: number = WORKER_KERNEL_FRAME_MS_113C): number {
    return this.stepByMs(dtMs)
  }

  /**
   * Resolves once the worker finishes processing all previously posted C2S commands, ticks, and
   * any in-flight `!hasFullDrlg` area-geometry lookups, and flushes all resulting S2C frames.
   */
  flushAsync(): Promise<void> {
    if (this.closed || this.terminated) return Promise.resolve()
    const requestId = this.nextSyncRequestId++
    return new Promise<void>((resolve) => {
      this.pendingSyncs.set(requestId, resolve)
      if (this.paused) this.pendingPausedPump = true
      const msg: MainToWorkerKernelMessage113c = { type: 'sync', requestId }
      this.port.postMessage(msg)
    })
  }

  setPaused(paused: boolean): void {
    if (!this.allowPause) return
    this.paused = Boolean(paused)
    if (this.paused) {
      this.accumMs = 0
    }
    if (!this.closed) {
      const msg: MainToWorkerKernelMessage113c = { type: 'setPaused', paused: this.paused }
      this.port.postMessage(msg)
    }
  }

  isPaused(): boolean {
    return this.paused
  }

  getPlayersX(): number {
    return this.playersXValue
  }

  setPlayersX(value: number): number {
    const clamped = Math.max(1, Math.min(8, Math.floor(Number(value) || 1)))
    if (clamped !== this.playersXValue) {
      this.playersXValue = clamped
      this.onPlayersXChange?.(clamped)
    }
    if (!this.closed) {
      const msg: MainToWorkerKernelMessage113c = { type: 'setPlayersX', value: clamped }
      this.port.postMessage(msg)
    }
    return clamped
  }

  spawnGroundItem(item: Partial<ItemData> & { readonly code: string }): ItemData {
    if (this.closed) {
      throw new Error('Cannot spawn ground item on a closed Single Player session')
    }
    if (this.paused) this.pendingPausedPump = true
    const msg: MainToWorkerKernelMessage113c = { type: 'spawnGroundItem', item }
    this.port.postMessage(msg)
    return buildPendingGroundItemPlaceholder(item)
  }

  /** Requests an authoritative ground-item spawn in the worker and resolves with the spawned item. */
  spawnGroundItemAsync(item: Partial<ItemData> & { readonly code: string }): Promise<ItemData> {
    if (this.closed) {
      return Promise.reject(new Error('Cannot spawn ground item on a closed Single Player session'))
    }
    const requestId = this.nextSpawnRequestId++
    return new Promise<ItemData>((resolve, reject) => {
      this.pendingSpawns.set(requestId, { resolve, reject })
      if (this.paused) this.pendingPausedPump = true
      const msg: MainToWorkerKernelMessage113c = { type: 'spawnGroundItem', item, requestId }
      this.port.postMessage(msg)
    })
  }

  /**
   * Returns the latest cached `.d2s` snapshot synchronously (and triggers an asynchronous refresh
   * from the worker while open). For an exact frame-synchronous snapshot, await `exportD2sAsync()`.
   */
  exportD2s(): Uint8Array {
    if (this.cachedD2sBytes === undefined) {
      throw new Error('Worker kernel adapter has no cached .d2s snapshot yet; await whenReady() first')
    }
    if (!this.closed) {
      if (this.paused) this.pendingPausedPump = true
      const msg: MainToWorkerKernelMessage113c = { type: 'exportD2s', requestId: 0 }
      this.port.postMessage(msg)
    }
    return new Uint8Array(this.cachedD2sBytes)
  }

  /** Requests an exact live `.d2s` serialization from the worker over a transferable `ArrayBuffer`. */
  exportD2sAsync(): Promise<Uint8Array> {
    if (this.closed) {
      if (this.cachedD2sBytes !== undefined) {
        return Promise.resolve(new Uint8Array(this.cachedD2sBytes))
      }
      return Promise.reject(new Error('Worker kernel session is closed with no saved .d2s'))
    }
    const requestId = this.nextExportRequestId++
    return new Promise<Uint8Array>((resolve, reject) => {
      this.pendingExports.set(requestId, { resolve, reject })
      if (this.paused) this.pendingPausedPump = true
      const msg: MainToWorkerKernelMessage113c = { type: 'exportD2s', requestId }
      this.port.postMessage(msg)
    })
  }

  leave(): void {
    if (this.closed) return
    this.closed = true
    this.accumMs = 0
    if (!this.ready) {
      this.failStartup(new Error('Worker kernel session left before ready'))
    }
    if (this.cachedD2sBytes !== undefined) {
      this.lastSavedD2sBytes = this.cachedD2sBytes
      this.onAutoSave?.(new Uint8Array(this.cachedD2sBytes))
    }
    try {
      this.d2gsAdapter.leave()
    } catch {
      // Ignore write errors if stream is already closing.
    }
    this.clientStream.close({ kind: 'local' })
    if (!this.terminated) {
      try {
        const leaveMsg: MainToWorkerKernelMessage113c = { type: 'leave' }
        this.port.postMessage(leaveMsg)
      } catch {
        this.terminatePort()
      }
    }
    this.closeEmitter.emit({ kind: 'local' })
  }

  async close(): Promise<void> {
    this.leave()
    await this.closedPromise
  }
}
