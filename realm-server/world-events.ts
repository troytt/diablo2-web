/**
 * Persistent cross-room Battle.net World Events store & coordinator
 * (`realm-server/world-events.ts`, Issue #2203).
 *
 * Manages Stone of Jordan (SoJ) merchant-sale counters, randomized DClone walk thresholds,
 * atomic crash-safe persistence (`<dataDir>/meta/world-events.json`), strict FIFO async
 * serialization, rollback-on-I/O-error semantics, and cross-room fan-out delivery.
 *
 * Security & durability invariants:
 * - Strict opt-in gate: when `enabled === false`, `init()` performs ZERO filesystem reads or
 *   writes and never creates `meta/world-events.json`.
 * - Symlink & non-regular file rejection: validates `lstat(metaDir)` both BEFORE and AFTER
 *   `mkdir`, opens `world-events.json` with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` +
 *   `fstat().isFile()` (failing closed immediately on symlinks, FIFOs, and non-regular files),
 *   and writes atomically via unique `'wx'` temp file + `fh.chmod(0o600)` + `fsync` + `rename` +
 *   best-effort parent dir `fsync`.
 * - Fault vs. corruption separation: fails closed (`500 STORAGE_ERROR`, zero quarantine/overwrite)
 *   on symlinks (`ELOOP`), non-regular files, or OS I/O errors; quarantines to
 *   `world-events.json.corrupt.<ts>` ONLY on JSON syntax or top-level schema validation failure.
 * - Poison-proof FIFO queue (`this.tail = op.then(() => undefined, () => undefined)`) so a
 *   transient I/O error rolls back in-memory state without blocking subsequent operations.
 * - Zero lost consumed SoJs during shutdown: `handleInGameSojSale` still persists consumed SoJ
 *   credit when `shuttingDown === true` while skipping room broadcast/trigger fan-out.
 *
 * Strictly erasable TypeScript; Boundary Rule 13 compliant.
 */

import { randomBytes, randomInt } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { RealmDomainError } from '../src/server-host/index.ts'
import type {
  RealmWorldEventBucketKey,
  RealmWorldEventScope,
  RealmWorldEventsConfig,
} from './config.ts'
import type { RealmLogger } from './logger.ts'

export const WORLD_EVENTS_SCHEMA_VERSION = 1
export const WORLD_EVENTS_FILE_NAME = 'world-events.json'
/** Maximum tracked SoJ count (`S2C 0x5A` carries u32LE arg; leaves headroom for threshold rollover). */
export const MAX_WORLD_EVENT_SOJ_COUNT = 1_000_000_000
/** Maximum persisted/rolled next DClone walk threshold (full u32 ceiling). */
export const MAX_WORLD_EVENT_NEXT_THRESHOLD = 0xffff_ffff
/** Maximum single-request admin SoJ increment (`POST /admin/api/world-events/soj` `delta`). */
export const MAX_ADMIN_SOJ_DELTA = 10_000

const MAX_WORLD_EVENTS_FILE_BYTES = 4 * 1024 * 1024
const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const NONBLOCK_FLAG = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
const READ_FLAGS = fsConstants.O_RDONLY | NOFOLLOW_FLAG | NONBLOCK_FLAG
const TEMP_FILE_RE = /^world-events\.json\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$/

const MODE_LADDER_BUCKETS: readonly RealmWorldEventBucketKey[] = [
  'sc_exp_ladder',
  'sc_exp_nonladder',
  'hc_exp_ladder',
  'hc_exp_nonladder',
]
const MODE_BUCKETS: readonly RealmWorldEventBucketKey[] = ['sc_exp', 'hc_exp']
const GLOBAL_BUCKETS: readonly RealmWorldEventBucketKey[] = ['global']

const ALL_KNOWN_BUCKET_KEYS = new Set<string>([
  'sc_exp_ladder',
  'sc_exp_nonladder',
  'hc_exp_ladder',
  'hc_exp_nonladder',
  'sc_exp',
  'hc_exp',
  'global',
])

// Process-wide temp sequence & active in-flight temp-path registry so orphan cleanup never
// deletes an in-flight write belonging to another instance in the same process.
let globalWorldEventsTmpSeq = 0
const activeWorldEventsTempPaths = new Set<string>()

// ─── Pure Bucket Mapping Helpers ─────────────────────────────────────────────

export interface WorldEventRoomFlags {
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
}

/** Returns the ordered bucket keys active under `scope`. */
export function getBucketKeysForScope(
  scope: RealmWorldEventScope,
): readonly RealmWorldEventBucketKey[] {
  switch (scope) {
    case 'mode_ladder':
      return MODE_LADDER_BUCKETS
    case 'mode':
      return MODE_BUCKETS
    case 'global':
      return GLOBAL_BUCKETS
  }
}

/**
 * Resolves the World Event bucket key for a room's mode flags under `scope`.
 * Returns `null` for Classic (`expansion === false`) rooms (1.13c DClone is LoD-only).
 */
export function resolveWorldEventBucket(
  scope: RealmWorldEventScope,
  room: WorldEventRoomFlags,
): RealmWorldEventBucketKey | null {
  if (!room.expansion) return null
  if (scope === 'global') return 'global'
  if (scope === 'mode') return room.hardcore ? 'hc_exp' : 'sc_exp'
  if (room.hardcore) {
    return room.ladder ? 'hc_exp_ladder' : 'hc_exp_nonladder'
  }
  return room.ladder ? 'sc_exp_ladder' : 'sc_exp_nonladder'
}

/** Type guard verifying that `bucket` is a valid bucket key for `scope`. */
export function isValidBucketForScope(
  scope: RealmWorldEventScope,
  bucket: unknown,
): bucket is RealmWorldEventBucketKey {
  if (typeof bucket !== 'string') return false
  const allowed = getBucketKeysForScope(scope)
  for (let i = 0; i < allowed.length; i++) {
    if (allowed[i] === bucket) return true
  }
  return false
}

// ─── Persisted & Runtime State Types ─────────────────────────────────────────

export interface WorldEventBucketRecord {
  readonly sojCount: number
  readonly nextThreshold: number
  readonly walkCount: number
  readonly lastSojSoldAt: number | null
  readonly lastWalkAt: number | null
}

export interface WorldEventBucketState extends WorldEventBucketRecord {
  readonly bucket: RealmWorldEventBucketKey
}

export interface WorldEventBucketSnapshot extends WorldEventBucketState {
  readonly activeExpansionRooms: number
  readonly eligibleHellRooms: number
}

export interface WorldEventsStatusSnapshot {
  readonly enabled: boolean
  readonly scope: RealmWorldEventScope
  readonly config: RealmWorldEventsConfig
  readonly buckets: readonly WorldEventBucketSnapshot[]
}

export interface WorldEventsFileData {
  readonly schemaVersion: 1
  readonly scope: RealmWorldEventScope
  readonly updatedAt: number
  readonly buckets: Readonly<Record<string, WorldEventBucketRecord>>
}

export interface WorldEventRoomInfo {
  readonly gameId: number
  readonly name: string
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly sandbox: boolean
}

export interface WorldEventActiveRoom extends WorldEventRoomInfo {
  readonly bucket: RealmWorldEventBucketKey | null
}

export interface WorldEventNotifyBatchResult {
  readonly notifiedRooms: number
  readonly notifiedClients: number
}

export interface WorldEventTriggerRoomOptions {
  readonly sojCount?: number | undefined
  readonly forceRearm?: boolean | undefined
  readonly emitS2c0x26: boolean
  readonly allowSandbox?: boolean | undefined
}

export interface WorldEventTriggerBatchResult {
  readonly triggeredRooms: number
  readonly alreadyWalkedRooms: number
  readonly deliveredWalkClients: number
}

export interface WorldEventSingleRoomTriggerResult {
  readonly armed: boolean
  readonly alreadyWalked: boolean
  readonly alreadySpawned: boolean
  readonly deliveredClients: number
}

export interface WorldEventRoomGateway {
  readonly listRooms: (scope: RealmWorldEventScope) => readonly WorldEventActiveRoom[]
  readonly getRoomInfo: (gameId: number) => WorldEventRoomInfo
  readonly notifyRooms: (
    gameIds: readonly number[],
    sojCount: number,
    emitS2c0x26: boolean,
  ) => Promise<WorldEventNotifyBatchResult>
  readonly triggerDcloneInRooms: (
    gameIds: readonly number[],
    opts: WorldEventTriggerRoomOptions,
  ) => Promise<WorldEventTriggerBatchResult>
  readonly triggerDcloneInRoom?:
    | ((
        gameId: number,
        opts: WorldEventTriggerRoomOptions,
      ) => Promise<WorldEventSingleRoomTriggerResult>)
    | undefined
}

export interface InGameSojSaleInput {
  readonly workerId?: number | undefined
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly itemId: number
  readonly room: {
    readonly expansion: boolean
    readonly hardcore: boolean
    readonly ladder: boolean
    readonly difficulty: 0 | 1 | 2
    readonly sandbox: boolean
  }
}

export type InGameSojSaleResult =
  | {
      readonly accepted: false
      readonly reason: 'disabled' | 'sandbox' | 'classic'
    }
  | {
      readonly accepted: true
      readonly bucket: RealmWorldEventBucketKey
      readonly previousSojCount: number
      readonly sojCount: number
      readonly previousNextThreshold: number
      readonly nextThreshold: number
      readonly walkCount: number
      readonly triggeredWalk: boolean
      readonly notifiedRooms: number
      readonly notifiedClients: number
      readonly triggeredRooms: number
      readonly alreadyWalkedRooms: number
      readonly deliveredWalkClients: number
    }

export interface AdminAdjustSojRequest {
  readonly bucket?: RealmWorldEventBucketKey | undefined
  readonly delta?: number | undefined
  readonly sojCount?: number | undefined
  readonly nextThreshold?: number | undefined
  readonly broadcast?: boolean | undefined
  readonly triggerIfReached?: boolean | undefined
  readonly reason?: string | undefined
}

export interface AdminAdjustSojResult {
  readonly bucket: RealmWorldEventBucketKey
  readonly previousSojCount: number
  readonly sojCount: number
  readonly previousNextThreshold: number
  readonly nextThreshold: number
  readonly walkCount: number
  readonly triggeredWalk: boolean
  readonly notifiedRooms: number
  readonly notifiedClients: number
  readonly triggeredRooms: number
  readonly alreadyWalkedRooms: number
  readonly deliveredWalkClients: number
}

export interface AdminTriggerDcloneRequest {
  readonly gameId?: number | undefined
  readonly bucket?: RealmWorldEventBucketKey | 'all' | undefined
  readonly force?: boolean | undefined
  readonly resetThreshold?: boolean | undefined
  readonly reason?: string | undefined
}

export interface AdminTriggerDcloneRoomResult {
  readonly target: 'room'
  readonly gameId: number
  readonly roomName: string
  readonly sandbox: boolean
  readonly bucket: RealmWorldEventBucketKey
  readonly armed: boolean
  readonly alreadyWalked: boolean
  readonly alreadySpawned: boolean
  readonly triggeredRooms: number
  readonly alreadyWalkedRooms: number
  readonly deliveredWalkClients: number
  readonly walkCount: number
  readonly nextThreshold: number
}

export interface AdminTriggerDcloneBucketResult {
  readonly target: 'bucket' | 'all'
  readonly buckets: readonly RealmWorldEventBucketKey[]
  readonly triggeredRooms: number
  readonly alreadyWalkedRooms: number
  readonly deliveredWalkClients: number
  readonly bucketStates: readonly WorldEventBucketState[]
}

export type AdminTriggerDcloneResult =
  | AdminTriggerDcloneRoomResult
  | AdminTriggerDcloneBucketResult

// ─── Internal Helpers ────────────────────────────────────────────────────────

function getErrCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { readonly code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function formatSafePrimitive(value: unknown): string {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    value === null ||
    value === undefined
  ) {
    return String(value)
  }
  return Array.isArray(value) ? 'array' : typeof value
}

function getErrMessage(err: unknown): string {
  return err instanceof Error ? formatSafePrimitive(err.message) : formatSafePrimitive(err)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function bestEffortFsyncDir(dirPath: string): Promise<void> {
  let dh: Awaited<ReturnType<typeof open>> | null = null
  try {
    dh = await open(dirPath, READ_FLAGS)
    await dh.sync()
  } catch (err) {
    const code = getErrCode(err)
    if (
      code !== 'EINVAL' &&
      code !== 'EBADF' &&
      code !== 'EISDIR' &&
      code !== 'EPERM' &&
      code !== 'EROFS' &&
      code !== 'ENOSYS'
    ) {
      // Directory fsync unsupported on some virtual/tmpfs filesystems; ignore gracefully.
    }
  } finally {
    if (dh !== null) {
      await dh.close().catch(() => {})
    }
  }
}

function validateBucketRecord(raw: unknown): WorldEventBucketRecord | null {
  if (!isPlainObject(raw)) return null
  const { sojCount, nextThreshold, walkCount, lastSojSoldAt, lastWalkAt } = raw
  if (
    typeof sojCount !== 'number' ||
    !Number.isSafeInteger(sojCount) ||
    sojCount < 0 ||
    sojCount > MAX_WORLD_EVENT_SOJ_COUNT
  ) {
    return null
  }
  if (
    typeof nextThreshold !== 'number' ||
    !Number.isSafeInteger(nextThreshold) ||
    nextThreshold < 1 ||
    nextThreshold > MAX_WORLD_EVENT_NEXT_THRESHOLD
  ) {
    return null
  }
  if (typeof walkCount !== 'number' || !Number.isSafeInteger(walkCount) || walkCount < 0) {
    return null
  }
  if (
    lastSojSoldAt !== null &&
    (typeof lastSojSoldAt !== 'number' ||
      !Number.isSafeInteger(lastSojSoldAt) ||
      lastSojSoldAt < 0)
  ) {
    return null
  }
  if (
    lastWalkAt !== null &&
    (typeof lastWalkAt !== 'number' || !Number.isSafeInteger(lastWalkAt) || lastWalkAt < 0)
  ) {
    return null
  }
  return {
    sojCount,
    nextThreshold,
    walkCount,
    lastSojSoldAt,
    lastWalkAt,
  }
}

// ─── FileWorldEventStore ─────────────────────────────────────────────────────

export type WorldEventStoreReadResult =
  | { readonly kind: 'missing' }
  | { readonly kind: 'corrupt'; readonly reason: string }
  | {
      readonly kind: 'ok'
      readonly raw: {
        readonly schemaVersion: 1
        readonly scope: unknown
        readonly updatedAt: unknown
        readonly buckets: Readonly<Record<string, unknown>>
      }
    }

/** Persistence abstraction for Battle.net World Events state (file-backed or SQLite-backed). */
export interface WorldEventStore {
  readonly filePath: string
  cleanOrphanTempFiles(): Promise<number>
  read(): Promise<WorldEventStoreReadResult>
  quarantineCorrupt(nowMs: number): Promise<string | null>
  write(data: WorldEventsFileData): Promise<void>
}

/**
 * Crash-safe, symlink-hardened atomic JSON store for `<dataDir>/meta/world-events.json`.
 */
export class FileWorldEventStore implements WorldEventStore {
  readonly dataDir: string
  readonly metaDir: string
  readonly filePath: string

  constructor(dataDir: string) {
    if (typeof dataDir !== 'string' || dataDir.trim().length === 0) {
      throw new RangeError('FileWorldEventStore requires a non-empty dataDir')
    }
    this.dataDir = resolve(dataDir.trim())
    this.metaDir = resolve(this.dataDir, 'meta')
    this.filePath = resolve(this.metaDir, WORLD_EVENTS_FILE_NAME)
  }

  private async assertExistingMetaDirSafe(): Promise<boolean> {
    try {
      const st = await lstat(this.metaDir)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'World events metadata directory must be a real directory (symlinks rejected)',
          500,
        )
      }
      return true
    } catch (err) {
      if (err instanceof RealmDomainError) throw err
      if (getErrCode(err) === 'ENOENT') return false
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to inspect world events metadata directory: ${getErrMessage(err)}`,
        500,
      )
    }
  }

  private async ensureMetaDir(): Promise<void> {
    // Reject symlink/non-directory BEFORE mkdir so mkdir cannot follow or mask a symlink.
    await this.assertExistingMetaDirSafe()
    try {
      await mkdir(this.metaDir, { recursive: true })
    } catch (err) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to create world events metadata directory: ${getErrMessage(err)}`,
        500,
      )
    }
    // Re-verify lstat(metaDir) AFTER mkdir to eliminate any creation race.
    const exists = await this.assertExistingMetaDirSafe()
    if (!exists) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        'World events metadata directory missing after creation',
        500,
      )
    }
  }

  private async assertTargetFileNotSymlinkIfExists(): Promise<boolean> {
    try {
      const st = await lstat(this.filePath)
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'World events file must be a regular file (symlinks rejected)',
          500,
        )
      }
      return true
    } catch (err) {
      if (err instanceof RealmDomainError) throw err
      if (getErrCode(err) === 'ENOENT') return false
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to inspect world events file: ${getErrMessage(err)}`,
        500,
      )
    }
  }

  /** Removes stale orphan `world-events.json.tmp.*` files left behind by a prior crash. */
  async cleanOrphanTempFiles(): Promise<number> {
    const dirExists = await this.assertExistingMetaDirSafe()
    if (!dirExists) return 0

    let entries: string[]
    try {
      entries = await readdir(this.metaDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return 0
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to scan world events metadata directory: ${getErrMessage(err)}`,
        500,
      )
    }

    let cleaned = 0
    for (let i = 0; i < entries.length; i++) {
      const name = entries[i]!
      if (!TEMP_FILE_RE.test(name)) continue
      const fullPath = resolve(this.metaDir, name)
      if (activeWorldEventsTempPaths.has(fullPath)) continue
      const st = await lstat(fullPath).catch(() => null)
      if (st === null || st.isSymbolicLink() || !st.isFile()) continue
      await unlink(fullPath).catch(() => {})
      cleaned++
    }
    return cleaned
  }

  /**
   * Reads `meta/world-events.json` directly via `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` + `fstat().isFile()`.
   * - Returns `{ kind: 'missing' }` on `ENOENT`.
   * - Returns `{ kind: 'corrupt' }` ONLY on JSON syntax error or top-level schema mismatch.
   * - Throws `RealmDomainError('STORAGE_ERROR', ..., 500)` on symlinks (`ELOOP`), FIFOs, non-regular
   *   files (`EISDIR` / `!isFile()`), symlinked `metaDir`, or OS I/O errors (fail-closed).
   */
  async read(): Promise<WorldEventStoreReadResult> {
    const dirExists = await this.assertExistingMetaDirSafe()
    if (!dirExists) return { kind: 'missing' }

    let fh: Awaited<ReturnType<typeof open>>
    try {
      fh = await open(this.filePath, READ_FLAGS)
    } catch (err) {
      const code = getErrCode(err)
      if (code === 'ENOENT') return { kind: 'missing' }
      if (code === 'ELOOP') {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'World events file must be a regular file (symlinks rejected)',
          500,
        )
      }
      if (code === 'EISDIR') {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'World events target is a directory, expected regular file',
          500,
        )
      }
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to open world events file: ${getErrMessage(err)}`,
        500,
      )
    }

    let rawText: string
    try {
      const st = await fh.stat()
      if (!st.isFile()) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'World events file must be a regular file',
          500,
        )
      }
      if (st.size > MAX_WORLD_EVENTS_FILE_BYTES) {
        return {
          kind: 'corrupt',
          reason: `World events file exceeds size limit (${st.size} bytes)`,
        }
      }
      rawText = await fh.readFile('utf8')
    } catch (err) {
      if (err instanceof RealmDomainError) throw err
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to read world events file: ${getErrMessage(err)}`,
        500,
      )
    } finally {
      await fh.close().catch(() => {})
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return { kind: 'corrupt', reason: 'Invalid JSON syntax' }
    }
    if (!isPlainObject(parsed)) {
      return { kind: 'corrupt', reason: 'Top-level JSON value must be an object' }
    }
    if (parsed.schemaVersion !== WORLD_EVENTS_SCHEMA_VERSION) {
      return {
        kind: 'corrupt',
        reason: `Unsupported schemaVersion ${formatSafePrimitive(parsed.schemaVersion)}`,
      }
    }
    if (!isPlainObject(parsed.buckets)) {
      return { kind: 'corrupt', reason: 'Missing or invalid buckets object' }
    }

    return {
      kind: 'ok',
      raw: {
        schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
        scope: parsed.scope,
        updatedAt: parsed.updatedAt,
        buckets: parsed.buckets,
      },
    }
  }

  /**
   * Best-effort quarantine rename of a verified regular corrupt `world-events.json` file.
   * NEVER invoked on symlink/ELOOP/OS I/O faults.
   */
  async quarantineCorrupt(nowMs: number): Promise<string | null> {
    try {
      const dirExists = await this.assertExistingMetaDirSafe()
      if (!dirExists) return null
      const st = await lstat(this.filePath).catch(() => null)
      if (st === null || st.isSymbolicLink() || !st.isFile()) return null
      const stamp = Math.max(0, Math.trunc(nowMs))
      let quarantinePath = `${this.filePath}.corrupt.${stamp}`
      const existing = await lstat(quarantinePath).catch(() => null)
      if (existing !== null) {
        quarantinePath = `${quarantinePath}.${randomBytes(4).toString('hex')}`
      }
      await rename(this.filePath, quarantinePath)
      await bestEffortFsyncDir(this.metaDir)
      return quarantinePath
    } catch {
      return null
    }
  }

  /**
   * Atomically persists `data` to `meta/world-events.json` via:
   * `lstat(metaDir) -> mkdir -> lstat(metaDir) -> lstat(filePath) -> open('wx', 0o600) ->
   *  chmod(0o600) -> write -> fsync -> close -> rename -> dir fsync`.
   */
  async write(data: WorldEventsFileData): Promise<void> {
    await this.ensureMetaDir()
    await this.assertTargetFileNotSymlinkIfExists()

    const seq = ++globalWorldEventsTmpSeq
    const randHex = randomBytes(4).toString('hex')
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${seq}.${randHex}`
    activeWorldEventsTempPaths.add(tmpPath)

    const payload = `${JSON.stringify(data, null, 2)}\n`
    let fh: Awaited<ReturnType<typeof open>> | null = null
    let created = false

    try {
      fh = await open(tmpPath, 'wx', 0o600)
      created = true
      await fh.chmod(0o600).catch(() => {})
      await fh.writeFile(payload, 'utf8')
      await fh.sync()
      await fh.close()
      fh = null

      await this.assertExistingMetaDirSafe()
      await this.assertTargetFileNotSymlinkIfExists()
      await rename(tmpPath, this.filePath)
      await bestEffortFsyncDir(this.metaDir)
    } catch (err) {
      if (fh !== null) {
        await fh.close().catch(() => {})
      }
      if (created) {
        await unlink(tmpPath).catch(() => {})
      }
      if (err instanceof RealmDomainError) throw err
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Failed to persist world events state: ${getErrMessage(err)}`,
        500,
      )
    } finally {
      activeWorldEventsTempPaths.delete(tmpPath)
    }
  }
}

// ─── WorldEventManager ───────────────────────────────────────────────────────

export interface WorldEventManagerOptions {
  readonly enabled: boolean
  readonly dataDir: string
  readonly config: RealmWorldEventsConfig
  readonly logger: RealmLogger
  /** Optional injected store (defaults to `new FileWorldEventStore(dataDir)`). */
  readonly store?: WorldEventStore | undefined
  /** Optional wall-clock override (defaults to `() => Date.now()`). */
  readonly nowMs?: (() => number) | undefined
  /** Optional unbiased delta roller in `[min, max]` inclusive (defaults to `crypto.randomInt`). */
  readonly rollDelta?: ((min: number, max: number) => number) | undefined
  /** Active room enumerator for fan-out & status reporting. */
  readonly listRooms?: ((scope: RealmWorldEventScope) => readonly WorldEventActiveRoom[]) | undefined
  /** Single-room lookup by `gameId` (must throw `409 ROOM_CLOSING` before `404 GAME_NOT_FOUND`). */
  readonly getRoomInfo?: ((gameId: number) => WorldEventRoomInfo) | undefined
  /** Per-room resilient SoJ count notification fan-out callback. */
  readonly notifyRooms?:
    | ((
        gameIds: readonly number[],
        sojCount: number,
        emitS2c0x26: boolean,
      ) => Promise<WorldEventNotifyBatchResult>)
    | undefined
  /** Per-room resilient DClone walk arming fan-out callback. */
  readonly triggerDcloneInRooms?:
    | ((
        gameIds: readonly number[],
        opts: WorldEventTriggerRoomOptions,
      ) => Promise<WorldEventTriggerBatchResult>)
    | undefined
  /** Single-room DClone walk arming callback preserving `alreadySpawned`. */
  readonly triggerDcloneInRoom?:
    | ((
        gameId: number,
        opts: WorldEventTriggerRoomOptions,
      ) => Promise<WorldEventSingleRoomTriggerResult>)
    | undefined
}

const DEFAULT_EMPTY_ROOMS = (): readonly WorldEventActiveRoom[] => []

/**
 * Authoritative cross-room Battle.net World Events coordinator (SoJ counter & DClone walk).
 */
export class WorldEventManager {
  readonly enabled: boolean
  readonly scope: RealmWorldEventScope
  readonly config: RealmWorldEventsConfig
  readonly store: WorldEventStore
  readonly filePath: string

  private readonly logger: RealmLogger
  private readonly nowMs: () => number
  private readonly rollDeltaFn: (min: number, max: number) => number
  private listRoomsFn: (scope: RealmWorldEventScope) => readonly WorldEventActiveRoom[]
  private getRoomInfoFn: ((gameId: number) => WorldEventRoomInfo) | undefined
  private notifyRoomsFn:
    | ((
        gameIds: readonly number[],
        sojCount: number,
        emitS2c0x26: boolean,
      ) => Promise<WorldEventNotifyBatchResult>)
    | undefined
  private triggerDcloneInRoomsFn:
    | ((
        gameIds: readonly number[],
        opts: WorldEventTriggerRoomOptions,
      ) => Promise<WorldEventTriggerBatchResult>)
    | undefined
  private triggerDcloneInRoomFn:
    | ((
        gameId: number,
        opts: WorldEventTriggerRoomOptions,
      ) => Promise<WorldEventSingleRoomTriggerResult>)
    | undefined

  private buckets = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>()
  private preservedOtherBuckets = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>()
  private initialized = false
  private shuttingDown = false
  private tail: Promise<void> = Promise.resolve()

  constructor(options: WorldEventManagerOptions) {
    this.enabled = options.enabled === true
    this.config = { ...options.config }
    this.scope = this.config.scope
    this.store = options.store ?? new FileWorldEventStore(options.dataDir)
    this.filePath = this.store.filePath
    this.logger = options.logger
    this.nowMs = options.nowMs ?? (() => Date.now())
    this.rollDeltaFn = options.rollDelta ?? ((min, max) => randomInt(min, max + 1))
    this.listRoomsFn = options.listRooms ?? DEFAULT_EMPTY_ROOMS
    this.getRoomInfoFn = options.getRoomInfo
    this.notifyRoomsFn = options.notifyRooms
    this.triggerDcloneInRoomsFn = options.triggerDcloneInRooms
    this.triggerDcloneInRoomFn = options.triggerDcloneInRoom
  }

  /** Binds or updates room query and cross-room worker delivery callbacks. */
  bindRoomGateway(gateway: Partial<WorldEventRoomGateway>): void {
    if (gateway.listRooms !== undefined) this.listRoomsFn = gateway.listRooms
    if (gateway.getRoomInfo !== undefined) this.getRoomInfoFn = gateway.getRoomInfo
    if (gateway.notifyRooms !== undefined) this.notifyRoomsFn = gateway.notifyRooms
    if (gateway.triggerDcloneInRooms !== undefined) {
      this.triggerDcloneInRoomsFn = gateway.triggerDcloneInRooms
    }
    if (gateway.triggerDcloneInRoom !== undefined) {
      this.triggerDcloneInRoomFn = gateway.triggerDcloneInRoom
    }
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown
  }

  get isInitialized(): boolean {
    return this.initialized
  }

  /**
   * Marks shutdown state: blocks new admin mutations (`503 SERVER_DOWN`) and suppresses
   * worker fan-out, while still allowing already-consumed in-game SoJ sales to persist.
   */
  setShuttingDown(shuttingDown: boolean): void {
    this.shuttingDown = shuttingDown === true
  }

  /** Awaits all queued serialized operations & in-flight `world-events.json` atomic writes. */
  async flush(): Promise<void> {
    await this.tail
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const op = this.tail.then(run, run)
    this.tail = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  private rollThresholdDelta(): number {
    const min = this.config.sojThresholdMin
    const max = this.config.sojThresholdMax
    const raw = this.rollDeltaFn(min, max)
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return min
    }
    return Math.max(min, Math.min(max, Math.trunc(raw)))
  }

  private createFreshBucket(): WorldEventBucketRecord {
    return {
      sojCount: 0,
      nextThreshold: this.rollThresholdDelta(),
      walkCount: 0,
      lastSojSoldAt: null,
      lastWalkAt: null,
    }
  }

  private getOrInitBucket(bucket: RealmWorldEventBucketKey): WorldEventBucketRecord {
    const existing = this.buckets.get(bucket)
    if (existing !== undefined) return existing
    const fresh = this.createFreshBucket()
    this.buckets.set(bucket, fresh)
    return fresh
  }

  private buildCandidateFileData(
    overrides: ReadonlyMap<RealmWorldEventBucketKey, WorldEventBucketRecord>,
    nowMs: number,
    activeSource: ReadonlyMap<RealmWorldEventBucketKey, WorldEventBucketRecord> = this.buckets,
    otherSource: ReadonlyMap<RealmWorldEventBucketKey, WorldEventBucketRecord> = this
      .preservedOtherBuckets,
  ): WorldEventsFileData {
    const merged: Record<string, WorldEventBucketRecord> = {}
    for (const [k, v] of otherSource.entries()) {
      merged[k] = { ...v }
    }
    for (const [k, v] of activeSource.entries()) {
      merged[k] = { ...v }
    }
    for (const [k, v] of overrides.entries()) {
      merged[k] = { ...v }
    }
    return {
      schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
      scope: this.scope,
      updatedAt: nowMs,
      buckets: merged,
    }
  }

  /**
   * Loads persisted state from `<dataDir>/meta/world-events.json` and seeds active-scope buckets.
   * Strictly a no-op with ZERO filesystem side effects when `this.enabled === false`.
   */
  async init(): Promise<void> {
    if (!this.enabled) {
      this.initialized = true
      return
    }
    await this.enqueue(async () => {
      await this.store.cleanOrphanTempFiles()
      const loaded = await this.store.read()
      const nowMs = this.nowMs()
      const activeKeys = getBucketKeysForScope(this.scope)
      const activeKeySet = new Set<string>(activeKeys)

      const nextActive = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>()
      const nextOther = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>()
      let needsPersist = false

      if (loaded.kind === 'missing') {
        needsPersist = true
      } else if (loaded.kind === 'corrupt') {
        const quarantinedPath = await this.store.quarantineCorrupt(nowMs)
        this.logger.error(
          'world-events',
          'ALERT: corrupt world-events.json quarantined; reinitializing state',
          {
            alert: 'CORRUPT_WORLD_EVENTS_STATE',
            reason: loaded.reason,
            quarantinedFile: quarantinedPath !== null ? basename(quarantinedPath) : null,
          },
        )
        needsPersist = true
      } else {
        if (loaded.raw.scope !== this.scope) {
          needsPersist = true
        }
        for (const [key, rawRec] of Object.entries(loaded.raw.buckets)) {
          if (!ALL_KNOWN_BUCKET_KEYS.has(key)) {
            this.logger.warn('world-events', 'Ignoring unknown bucket key in world-events.json', {
              bucket: key,
            })
            needsPersist = true
            continue
          }
          const valid = validateBucketRecord(rawRec)
          if (valid === null) {
            this.logger.warn(
              'world-events',
              'Resetting invalid bucket record in world-events.json',
              { bucket: key },
            )
            needsPersist = true
            continue
          }
          const typedKey = key as RealmWorldEventBucketKey
          if (activeKeySet.has(typedKey)) {
            nextActive.set(typedKey, valid)
          } else {
            nextOther.set(typedKey, valid)
          }
        }
      }

      for (let i = 0; i < activeKeys.length; i++) {
        const key = activeKeys[i]!
        if (!nextActive.has(key)) {
          nextActive.set(key, this.createFreshBucket())
          needsPersist = true
        }
      }

      if (needsPersist) {
        const candidate = this.buildCandidateFileData(new Map(), nowMs, nextActive, nextOther)
        await this.store.write(candidate)
      }

      this.buckets = nextActive
      this.preservedOtherBuckets = nextOther
      this.initialized = true
      this.logger.info('world-events', 'Initialized Battle.net World Events state', {
        scope: this.scope,
        buckets: activeKeys.length,
        persistedOnInit: needsPersist,
      })
    })
  }

  /**
   * Returns a read-only status snapshot of all active-scope buckets.
   * When `enabled === false`, returns `buckets: []` without exposing uninitialized thresholds.
   */
  getSnapshot(
    eligibleRoomsByBucket?: Readonly<Record<string, number>>,
  ): WorldEventsStatusSnapshot {
    if (!this.enabled) {
      return {
        enabled: false,
        scope: this.scope,
        config: { ...this.config },
        buckets: [],
      }
    }

    const activeExpansionCounts = new Map<RealmWorldEventBucketKey, number>()
    const eligibleHellCounts = new Map<RealmWorldEventBucketKey, number>()
    const activeRooms = this.listRoomsFn(this.scope)
    for (let i = 0; i < activeRooms.length; i++) {
      const room = activeRooms[i]!
      if (room.sandbox || !room.expansion || room.bucket === null) continue
      activeExpansionCounts.set(room.bucket, (activeExpansionCounts.get(room.bucket) ?? 0) + 1)
      if (room.difficulty === 2) {
        eligibleHellCounts.set(room.bucket, (eligibleHellCounts.get(room.bucket) ?? 0) + 1)
      }
    }

    const activeKeys = getBucketKeysForScope(this.scope)
    const buckets: WorldEventBucketSnapshot[] = []
    for (let i = 0; i < activeKeys.length; i++) {
      const key = activeKeys[i]!
      const rec = this.buckets.get(key) ?? {
        sojCount: 0,
        nextThreshold: this.config.sojThresholdMin,
        walkCount: 0,
        lastSojSoldAt: null,
        lastWalkAt: null,
      }
      const overrideHell =
        eligibleRoomsByBucket !== undefined && typeof eligibleRoomsByBucket[key] === 'number'
          ? Math.max(0, Math.trunc(eligibleRoomsByBucket[key]!))
          : undefined
      const eligibleHellRooms = overrideHell ?? (eligibleHellCounts.get(key) ?? 0)
      const activeExpansionRooms = Math.max(
        activeExpansionCounts.get(key) ?? 0,
        eligibleHellRooms,
      )
      buckets.push({
        bucket: key,
        sojCount: rec.sojCount,
        nextThreshold: rec.nextThreshold,
        walkCount: rec.walkCount,
        lastSojSoldAt: rec.lastSojSoldAt,
        lastWalkAt: rec.lastWalkAt,
        activeExpansionRooms,
        eligibleHellRooms,
      })
    }

    return {
      enabled: true,
      scope: this.scope,
      config: { ...this.config },
      buckets,
    }
  }

  private async safeNotifyRooms(
    gameIds: readonly number[],
    sojCount: number,
  ): Promise<WorldEventNotifyBatchResult> {
    if (gameIds.length === 0 || this.notifyRoomsFn === undefined) {
      return { notifiedRooms: 0, notifiedClients: 0 }
    }
    try {
      return await this.notifyRoomsFn(gameIds, sojCount, this.config.emitS2c0x26Notice)
    } catch (err) {
      this.logger.warn('world-events', 'Failed to broadcast SoJ count to rooms', {
        roomCount: gameIds.length,
        sojCount,
        error: getErrMessage(err),
      })
      return { notifiedRooms: 0, notifiedClients: 0 }
    }
  }

  private async safeTriggerDcloneInRooms(
    gameIds: readonly number[],
    opts: WorldEventTriggerRoomOptions,
  ): Promise<WorldEventTriggerBatchResult> {
    if (gameIds.length === 0 || this.triggerDcloneInRoomsFn === undefined) {
      return { triggeredRooms: 0, alreadyWalkedRooms: 0, deliveredWalkClients: 0 }
    }
    try {
      return await this.triggerDcloneInRoomsFn(gameIds, opts)
    } catch (err) {
      this.logger.warn('world-events', 'Failed to fan-out Diablo Clone walk to rooms', {
        roomCount: gameIds.length,
        error: getErrMessage(err),
      })
      return { triggeredRooms: 0, alreadyWalkedRooms: 0, deliveredWalkClients: 0 }
    }
  }

  private async safeTriggerDcloneInSingleRoom(
    gameId: number,
    opts: WorldEventTriggerRoomOptions,
  ): Promise<WorldEventSingleRoomTriggerResult> {
    if (this.triggerDcloneInRoomFn !== undefined) {
      try {
        return await this.triggerDcloneInRoomFn(gameId, opts)
      } catch (err) {
        this.logger.warn('world-events', 'Failed to trigger Diablo Clone in target room', {
          gameId,
          error: getErrMessage(err),
        })
        return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
      }
    }
    if (this.triggerDcloneInRoomsFn !== undefined) {
      const batch = await this.safeTriggerDcloneInRooms([gameId], opts)
      return {
        armed: batch.triggeredRooms > 0,
        alreadyWalked: batch.alreadyWalkedRooms > 0,
        alreadySpawned: false,
        deliveredClients: batch.deliveredWalkClients,
      }
    }
    return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
  }

  private collectEligibleRoomIdsForBucket(bucket: RealmWorldEventBucketKey): {
    readonly expansionRoomIds: readonly number[]
    readonly hellRoomIds: readonly number[]
  } {
    const rooms = this.listRoomsFn(this.scope)
    const expansionRoomIds: number[] = []
    const hellRoomIds: number[] = []
    for (let i = 0; i < rooms.length; i++) {
      const room = rooms[i]!
      if (room.sandbox || !room.expansion || room.bucket !== bucket) continue
      expansionRoomIds.push(room.gameId)
      if (room.difficulty === 2) {
        hellRoomIds.push(room.gameId)
      }
    }
    return { expansionRoomIds, hellRoomIds }
  }

  /**
   * Processes a genuine in-game Stone of Jordan merchant sale (`C2S 0x33`).
   * Even when `shuttingDown === true`, still persists the consumed SoJ atomically to
   * `world-events.json` while skipping worker fan-out.
   */
  handleInGameSojSale(input: InGameSojSaleInput): Promise<InGameSojSaleResult> {
    if (!this.enabled) {
      return Promise.resolve({ accepted: false, reason: 'disabled' })
    }
    if (input.room.sandbox) {
      return Promise.resolve({ accepted: false, reason: 'sandbox' })
    }
    const bucket = resolveWorldEventBucket(this.scope, input.room)
    if (!input.room.expansion || bucket === null) {
      return Promise.resolve({ accepted: false, reason: 'classic' })
    }

    return this.enqueue(async (): Promise<InGameSojSaleResult> => {
      if (!this.enabled) return { accepted: false, reason: 'disabled' }
      if (input.room.sandbox) return { accepted: false, reason: 'sandbox' }
      if (!input.room.expansion) return { accepted: false, reason: 'classic' }

      const current = this.getOrInitBucket(bucket)
      const nowMs = this.nowMs()
      const previousSojCount = current.sojCount
      const previousNextThreshold = current.nextThreshold

      // Saturate safely at MAX_WORLD_EVENT_SOJ_COUNT without overflow or throwing.
      const nextSojCount = Math.min(MAX_WORLD_EVENT_SOJ_COUNT, current.sojCount + 1)
      const triggeredWalk = nextSojCount >= current.nextThreshold
      const nextWalkCount = triggeredWalk ? current.walkCount + 1 : current.walkCount
      const nextLastWalkAt = triggeredWalk ? nowMs : current.lastWalkAt
      const nextThreshold = triggeredWalk
        ? Math.min(MAX_WORLD_EVENT_NEXT_THRESHOLD, nextSojCount + this.rollThresholdDelta())
        : current.nextThreshold

      const nextRecord: WorldEventBucketRecord = {
        sojCount: nextSojCount,
        nextThreshold,
        walkCount: nextWalkCount,
        lastSojSoldAt: nowMs,
        lastWalkAt: nextLastWalkAt,
      }

      const overrides = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>([
        [bucket, nextRecord],
      ])
      try {
        await this.store.write(this.buildCandidateFileData(overrides, nowMs))
      } catch (err) {
        this.logger.error(
          'world-events',
          'ALERT: failed to persist world-events.json for in-game SoJ sale; rolled back',
          {
            alert: 'WORLD_EVENT_PERSIST_FAILED',
            bucket,
            gameId: input.gameId,
            charName: input.charName,
            error: getErrMessage(err),
          },
        )
        throw err
      }

      // Commit in-memory state ONLY after atomic disk write succeeds.
      this.buckets.set(bucket, nextRecord)

      this.logger.info('world-events', 'Recorded Stone of Jordan merchant sale', {
        bucket,
        gameId: input.gameId,
        charName: input.charName,
        sojCount: nextSojCount,
        nextThreshold,
        triggeredWalk,
        walkCount: nextWalkCount,
        shuttingDown: this.shuttingDown,
      })

      if (this.shuttingDown) {
        return {
          accepted: true,
          bucket,
          previousSojCount,
          sojCount: nextSojCount,
          previousNextThreshold,
          nextThreshold,
          walkCount: nextWalkCount,
          triggeredWalk,
          notifiedRooms: 0,
          notifiedClients: 0,
          triggeredRooms: 0,
          alreadyWalkedRooms: 0,
          deliveredWalkClients: 0,
        }
      }

      const { expansionRoomIds, hellRoomIds } = this.collectEligibleRoomIdsForBucket(bucket)
      const notifyRes = await this.safeNotifyRooms(expansionRoomIds, nextSojCount)
      const walkRes = triggeredWalk
        ? await this.safeTriggerDcloneInRooms(hellRoomIds, {
            sojCount: nextSojCount,
            forceRearm: this.config.allowMultipleWalksPerGame,
            emitS2c0x26: this.config.emitS2c0x26Notice,
            allowSandbox: false,
          })
        : { triggeredRooms: 0, alreadyWalkedRooms: 0, deliveredWalkClients: 0 }

      return {
        accepted: true,
        bucket,
        previousSojCount,
        sojCount: nextSojCount,
        previousNextThreshold,
        nextThreshold,
        walkCount: nextWalkCount,
        triggeredWalk,
        notifiedRooms: notifyRes.notifiedRooms,
        notifiedClients: notifyRes.notifiedClients,
        triggeredRooms: walkRes.triggeredRooms,
        alreadyWalkedRooms: walkRes.alreadyWalkedRooms,
        deliveredWalkClients: walkRes.deliveredWalkClients,
      }
    })
  }

  /**
   * Administrative SoJ counter & threshold adjustment (`POST /admin/api/world-events/soj`).
   * Triggers at most ONE walk per call even when `delta` spans multiple intervals.
   */
  adminAdjustSoj(req: AdminAdjustSojRequest): Promise<AdminAdjustSojResult> {
    return this.enqueue(async (): Promise<AdminAdjustSojResult> => {
      if (this.shuttingDown) {
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503, {
          apiCode: 'SERVER_DOWN',
        })
      }
      if (!this.enabled) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'Battle.net world events are disabled (enableBattleNetEvents=false)',
          409,
          { apiCode: 'WORLD_EVENTS_DISABLED' },
        )
      }

      let bucket: RealmWorldEventBucketKey
      if (req.bucket === undefined) {
        if (this.scope === 'global') {
          bucket = 'global'
        } else {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `bucket is required when world event scope is "${this.scope}"`,
            400,
          )
        }
      } else if (isValidBucketForScope(this.scope, req.bucket)) {
        bucket = req.bucket
      } else {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `Invalid bucket "${formatSafePrimitive(req.bucket)}" for scope "${this.scope}"`,
          400,
        )
      }

      if (
        req.delta === undefined &&
        req.sojCount === undefined &&
        req.nextThreshold === undefined
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'At least one of delta, sojCount, or nextThreshold must be provided',
          400,
        )
      }
      if (req.delta !== undefined && req.sojCount !== undefined) {
        throw new RealmDomainError('BAD_REQUEST', 'delta and sojCount are mutually exclusive', 400)
      }
      if (
        req.delta !== undefined &&
        (typeof req.delta !== 'number' ||
          !Number.isSafeInteger(req.delta) ||
          req.delta < 1 ||
          req.delta > MAX_ADMIN_SOJ_DELTA)
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `delta must be an integer in [1, ${MAX_ADMIN_SOJ_DELTA}]`,
          400,
        )
      }
      if (
        req.sojCount !== undefined &&
        (typeof req.sojCount !== 'number' ||
          !Number.isSafeInteger(req.sojCount) ||
          req.sojCount < 0 ||
          req.sojCount > MAX_WORLD_EVENT_SOJ_COUNT)
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `sojCount must be an integer in [0, ${MAX_WORLD_EVENT_SOJ_COUNT}]`,
          400,
        )
      }
      if (
        req.nextThreshold !== undefined &&
        (typeof req.nextThreshold !== 'number' ||
          !Number.isSafeInteger(req.nextThreshold) ||
          req.nextThreshold < 1 ||
          req.nextThreshold > MAX_WORLD_EVENT_NEXT_THRESHOLD)
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `nextThreshold must be an integer in [1, ${MAX_WORLD_EVENT_NEXT_THRESHOLD}]`,
          400,
        )
      }
      if (req.broadcast !== undefined && typeof req.broadcast !== 'boolean') {
        throw new RealmDomainError('BAD_REQUEST', 'broadcast must be a boolean', 400)
      }
      if (req.triggerIfReached !== undefined && typeof req.triggerIfReached !== 'boolean') {
        throw new RealmDomainError('BAD_REQUEST', 'triggerIfReached must be a boolean', 400)
      }

      const current = this.getOrInitBucket(bucket)
      const nowMs = this.nowMs()
      const previousSojCount = current.sojCount
      const previousNextThreshold = current.nextThreshold

      let nextSojCount = current.sojCount
      if (req.delta !== undefined) {
        if (current.sojCount + req.delta > MAX_WORLD_EVENT_SOJ_COUNT) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `sojCount (${current.sojCount}) + delta (${req.delta}) exceeds maximum (${MAX_WORLD_EVENT_SOJ_COUNT})`,
            400,
          )
        }
        nextSojCount = current.sojCount + req.delta
      } else if (req.sojCount !== undefined) {
        nextSojCount = req.sojCount
      }

      const candidateThreshold = req.nextThreshold ?? current.nextThreshold
      const shouldTrigger =
        (req.triggerIfReached ?? (req.delta !== undefined)) && nextSojCount >= candidateThreshold

      // Single-walk-per-call: even on multi-interval admin delta, increment walkCount by at most 1
      // and ALWAYS roll nextThreshold past nextSojCount whenever a walk triggers.
      const nextWalkCount = shouldTrigger ? current.walkCount + 1 : current.walkCount
      const nextLastWalkAt = shouldTrigger ? nowMs : current.lastWalkAt
      const finalNextThreshold = shouldTrigger
        ? Math.min(MAX_WORLD_EVENT_NEXT_THRESHOLD, nextSojCount + this.rollThresholdDelta())
        : candidateThreshold
      const nextLastSojSoldAt =
        req.delta !== undefined && req.delta > 0 ? nowMs : current.lastSojSoldAt

      const nextRecord: WorldEventBucketRecord = {
        sojCount: nextSojCount,
        nextThreshold: finalNextThreshold,
        walkCount: nextWalkCount,
        lastSojSoldAt: nextLastSojSoldAt,
        lastWalkAt: nextLastWalkAt,
      }

      const overrides = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>([
        [bucket, nextRecord],
      ])
      await this.store.write(this.buildCandidateFileData(overrides, nowMs))
      this.buckets.set(bucket, nextRecord)

      const shouldBroadcast = req.broadcast ?? (req.delta !== undefined)
      const { expansionRoomIds, hellRoomIds } = this.collectEligibleRoomIdsForBucket(bucket)
      const notifyRes = shouldBroadcast
        ? await this.safeNotifyRooms(expansionRoomIds, nextSojCount)
        : { notifiedRooms: 0, notifiedClients: 0 }
      const walkRes = shouldTrigger
        ? await this.safeTriggerDcloneInRooms(hellRoomIds, {
            sojCount: nextSojCount,
            forceRearm: this.config.allowMultipleWalksPerGame,
            emitS2c0x26: this.config.emitS2c0x26Notice,
            allowSandbox: false,
          })
        : { triggeredRooms: 0, alreadyWalkedRooms: 0, deliveredWalkClients: 0 }

      return {
        bucket,
        previousSojCount,
        sojCount: nextSojCount,
        previousNextThreshold,
        nextThreshold: finalNextThreshold,
        walkCount: nextWalkCount,
        triggeredWalk: shouldTrigger,
        notifiedRooms: notifyRes.notifiedRooms,
        notifiedClients: notifyRes.notifiedClients,
        triggeredRooms: walkRes.triggeredRooms,
        alreadyWalkedRooms: walkRes.alreadyWalkedRooms,
        deliveredWalkClients: walkRes.deliveredWalkClients,
      }
    })
  }

  /**
   * Administrative Diablo Clone walk trigger (`POST /admin/api/world-events/trigger-dclone`).
   * Supports single-room targeting (`gameId`, including isolated sandbox rooms that never mutate
   * live bucket state or disk) and bucket / all-buckets fan-out.
   */
  adminTriggerDclone(req: AdminTriggerDcloneRequest): Promise<AdminTriggerDcloneResult> {
    return this.enqueue(async (): Promise<AdminTriggerDcloneResult> => {
      if (this.shuttingDown) {
        throw new RealmDomainError('SERVER_FULL', 'Realm server is shutting down', 503, {
          apiCode: 'SERVER_DOWN',
        })
      }
      if (!this.enabled) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'Battle.net world events are disabled (enableBattleNetEvents=false)',
          409,
          { apiCode: 'WORLD_EVENTS_DISABLED' },
        )
      }
      if (req.force !== undefined && typeof req.force !== 'boolean') {
        throw new RealmDomainError('BAD_REQUEST', 'force must be a boolean', 400)
      }
      if (req.resetThreshold !== undefined && typeof req.resetThreshold !== 'boolean') {
        throw new RealmDomainError('BAD_REQUEST', 'resetThreshold must be a boolean', 400)
      }
      if (req.gameId !== undefined && req.bucket !== undefined) {
        throw new RealmDomainError('BAD_REQUEST', 'gameId and bucket are mutually exclusive', 400)
      }

      const forceRearm = req.force === true || this.config.allowMultipleWalksPerGame

      // ── Single-room targeting mode ─────────────────────────────────────────
      if (req.gameId !== undefined) {
        if (
          typeof req.gameId !== 'number' ||
          !Number.isSafeInteger(req.gameId) ||
          req.gameId < 1 ||
          req.gameId > 0x7fff_ffff
        ) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'gameId must be a positive integer in [1, 2147483647]',
            400,
          )
        }
        if (this.getRoomInfoFn === undefined) {
          throw new RealmDomainError('GAME_NOT_FOUND', `Room ${req.gameId} not found`, 404)
        }
        const room = this.getRoomInfoFn(req.gameId)
        if (!room.expansion) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `Room ${room.gameId} is Classic; Diablo Clone requires Hell Expansion`,
            400,
            { apiCode: 'ROOM_NOT_ELIGIBLE' },
          )
        }
        if (room.difficulty !== 2) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `Room ${room.gameId} is not Hell difficulty; Diablo Clone requires Hell Expansion`,
            400,
            { apiCode: 'ROOM_NOT_ELIGIBLE' },
          )
        }

        const bucket = resolveWorldEventBucket(this.scope, room)!
        const current = this.getOrInitBucket(bucket)

        // Sandbox single-room isolation: reject resetThreshold: true BEFORE arming, and NEVER
        // mutate live bucket state or write world-events.json.
        if (room.sandbox) {
          if (req.resetThreshold === true) {
            throw new RealmDomainError(
              'BAD_REQUEST',
              'resetThreshold is not allowed when targeting a sandbox room',
              400,
            )
          }
          const res = await this.safeTriggerDcloneInSingleRoom(room.gameId, {
            sojCount: current.sojCount,
            forceRearm,
            emitS2c0x26: this.config.emitS2c0x26Notice,
            allowSandbox: true,
          })
          return {
            target: 'room',
            gameId: room.gameId,
            roomName: room.name,
            sandbox: true,
            bucket,
            armed: res.armed,
            alreadyWalked: res.alreadyWalked,
            alreadySpawned: res.alreadySpawned,
            triggeredRooms: res.armed ? 1 : 0,
            alreadyWalkedRooms: !res.armed && res.alreadyWalked ? 1 : 0,
            deliveredWalkClients: res.deliveredClients,
            walkCount: current.walkCount,
            nextThreshold: current.nextThreshold,
          }
        }

        const res = await this.safeTriggerDcloneInSingleRoom(room.gameId, {
          sojCount: current.sojCount,
          forceRearm,
          emitS2c0x26: this.config.emitS2c0x26Notice,
          allowSandbox: false,
        })

        let finalRecord = current
        if (res.armed) {
          const nowMs = this.nowMs()
          const nextThreshold =
            req.resetThreshold === true
              ? Math.min(
                  MAX_WORLD_EVENT_NEXT_THRESHOLD,
                  current.sojCount + this.rollThresholdDelta(),
                )
              : current.nextThreshold
          const candidateRecord: WorldEventBucketRecord = {
            sojCount: current.sojCount,
            nextThreshold,
            walkCount: current.walkCount + 1,
            lastSojSoldAt: current.lastSojSoldAt,
            lastWalkAt: nowMs,
          }
          const overrides = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>([
            [bucket, candidateRecord],
          ])
          try {
            await this.store.write(this.buildCandidateFileData(overrides, nowMs))
          } catch (err) {
            this.logger.error(
              'world-events',
              'ALERT: failed to persist world-events.json after single-room DClone arming',
              {
                alert: 'WORLD_EVENT_PERSIST_FAILED',
                gameId: room.gameId,
                bucket,
                error: getErrMessage(err),
              },
            )
            if (err instanceof RealmDomainError) throw err
            throw new RealmDomainError(
              'STORAGE_ERROR',
              'Failed to persist world events state after arming DClone',
              500,
            )
          }
          this.buckets.set(bucket, candidateRecord)
          finalRecord = candidateRecord
        }

        return {
          target: 'room',
          gameId: room.gameId,
          roomName: room.name,
          sandbox: false,
          bucket,
          armed: res.armed,
          alreadyWalked: res.alreadyWalked,
          alreadySpawned: res.alreadySpawned,
          triggeredRooms: res.armed ? 1 : 0,
          alreadyWalkedRooms: !res.armed && res.alreadyWalked ? 1 : 0,
          deliveredWalkClients: res.deliveredClients,
          walkCount: finalRecord.walkCount,
          nextThreshold: finalRecord.nextThreshold,
        }
      }

      // ── Bucket / all-buckets mode ──────────────────────────────────────────
      let target: 'bucket' | 'all'
      let targetBuckets: RealmWorldEventBucketKey[]
      if (req.bucket === undefined) {
        if (this.scope === 'global') {
          target = 'bucket'
          targetBuckets = ['global']
        } else {
          throw new RealmDomainError(
            'BAD_REQUEST',
            `Either gameId or bucket is required when world event scope is "${this.scope}"`,
            400,
          )
        }
      } else if (req.bucket === 'all') {
        target = 'all'
        targetBuckets = [...getBucketKeysForScope(this.scope)]
      } else if (isValidBucketForScope(this.scope, req.bucket)) {
        target = 'bucket'
        targetBuckets = [req.bucket]
      } else {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `Invalid bucket "${formatSafePrimitive(req.bucket)}" for scope "${this.scope}"`,
          400,
        )
      }

      const nowMs = this.nowMs()
      const updates = new Map<RealmWorldEventBucketKey, WorldEventBucketRecord>()
      for (let i = 0; i < targetBuckets.length; i++) {
        const b = targetBuckets[i]!
        const cur = this.getOrInitBucket(b)
        const nextThreshold =
          req.resetThreshold === true
            ? Math.min(MAX_WORLD_EVENT_NEXT_THRESHOLD, cur.sojCount + this.rollThresholdDelta())
            : cur.nextThreshold
        updates.set(b, {
          sojCount: cur.sojCount,
          nextThreshold,
          walkCount: cur.walkCount + 1,
          lastSojSoldAt: cur.lastSojSoldAt,
          lastWalkAt: nowMs,
        })
      }

      await this.store.write(this.buildCandidateFileData(updates, nowMs))
      for (const [b, rec] of updates.entries()) {
        this.buckets.set(b, rec)
      }

      const targetBucketSet = new Set<RealmWorldEventBucketKey>(targetBuckets)
      const hellRoomIdsByBucket = new Map<RealmWorldEventBucketKey, number[]>()
      const activeRooms = this.listRoomsFn(this.scope)
      for (let i = 0; i < activeRooms.length; i++) {
        const room = activeRooms[i]!
        if (
          room.sandbox ||
          !room.expansion ||
          room.difficulty !== 2 ||
          room.bucket === null ||
          !targetBucketSet.has(room.bucket)
        ) {
          continue
        }
        let list = hellRoomIdsByBucket.get(room.bucket)
        if (list === undefined) {
          list = []
          hellRoomIdsByBucket.set(room.bucket, list)
        }
        list.push(room.gameId)
      }

      let triggeredRooms = 0
      let alreadyWalkedRooms = 0
      let deliveredWalkClients = 0
      for (let i = 0; i < targetBuckets.length; i++) {
        const b = targetBuckets[i]!
        const roomIds = hellRoomIdsByBucket.get(b)
        if (roomIds === undefined || roomIds.length === 0) continue
        const rec = this.buckets.get(b)!
        const batch = await this.safeTriggerDcloneInRooms(roomIds, {
          sojCount: rec.sojCount,
          forceRearm,
          emitS2c0x26: this.config.emitS2c0x26Notice,
          allowSandbox: false,
        })
        triggeredRooms += batch.triggeredRooms
        alreadyWalkedRooms += batch.alreadyWalkedRooms
        deliveredWalkClients += batch.deliveredWalkClients
      }

      const bucketStates: WorldEventBucketState[] = targetBuckets.map((b) => {
        const rec = this.buckets.get(b)!
        return {
          bucket: b,
          sojCount: rec.sojCount,
          nextThreshold: rec.nextThreshold,
          walkCount: rec.walkCount,
          lastSojSoldAt: rec.lastSojSoldAt,
          lastWalkAt: rec.lastWalkAt,
        }
      })

      return {
        target,
        buckets: targetBuckets,
        triggeredRooms,
        alreadyWalkedRooms,
        deliveredWalkClients,
        bucketStates,
      }
    })
  }
}
