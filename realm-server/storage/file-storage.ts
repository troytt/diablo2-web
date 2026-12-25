/**
 * Atomic file-backed `RealmStorage` implementation (`realm-server/storage/file-storage.ts`).
 *
 * Durability & concurrency guarantees (SPEC.md §5.3–§5.4):
 * - Safe bijective `%xx` lowercase filename encoding (supports legacy PvPGN `[clan]bob`,
 *   apostrophe character names `Foo'Bar`, edge dots, and Windows reserved stems; strict
 *   directory containment + `lstat()` symlink rejection).
 * - Atomic data-file writes: unique `<target>.tmp.<pid>.<seq>.<rand>` created with `O_CREAT|O_EXCL`
 *   (`'wx'`), tracked in an active in-flight set, `fd.sync()` -> close -> `rename()` -> best-effort
 *   parent directory `fsync`.
 * - Exclusive character locks via `fs.open(lockPath, 'wx')` (`O_CREAT | O_EXCL` — NEVER rename!).
 * - In-place atomic lock transition (`pending -> ingame`, `ingame -> admin_maintenance`) and
 *   holder-validated TOCTOU-free `pendingAdminHold` handoff with zero unlock gap.
 * - Crash recovery (`recoverStaleLocks(currentBootId)`): cleans non-active orphan temp files,
 *   acquires ordered `['char:<safeKey>', 'lock:<safeKey>']` mutexes, derives `safeKey` safely from
 *   the lock stem (never double-encoding `%xx`), tolerates corrupt lock/meta JSON, verifies live
 *   `.d2s` integrity, restores the latest valid backup if corrupt, and unlinks the stale lock.
 * - Per-key re-entrant async mutex queue (`AsyncLocalStorage` with active-frame guard so detached
 *   tasks cannot bypass mutual exclusion after release) and deadlock-free ordered locking.
 * - Per-token 256-way prefix-sharded atomic session storage (`sessions/<xx>/<sha256(token)>.json`,
 *   mode `0o600`, `schemaVersion: 2`) with coherent in-memory index, per-token mutex
 *   (`session:<hash>`), zero global write lock, crash-safe idempotent legacy `sessions.json`
 *   migration, and bounded-concurrency partial-failure-isolated batch deletion/pruning.
 * - Hardened per-account social storage (`social/<safeKey>.json`) and global MOTD storage
 *   (`meta/motd.json`) with `O_NOFOLLOW` bounded (`<= 64 KiB`) reads, parent/target symlink
 *   rejection, strict schema validation, per-account/global mutexes, and atomic `0o600` writes.
 * - Pre-overwrite `.d2s` guard: rejects bad magic/version/checksum/parse BEFORE touching live
 *   saves or backups; rotates bounded backup ring with post-write pruning, post-restart sequence
 *   monotonicity, and corrupt-live preservation during rollback; removes backups on char delete.
 *
 * Strictly erasable TypeScript; imports only `node:*`, `src/netproto/index.ts`, and
 * `src/server-host/index.ts` (Boundary Rule 13).
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, unlink } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import {
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  charSummaryToJson,
  compareLadderStoredEntries,
  constantTimeStringEquals,
  decodeSafeStorageKey,
  encodeSafeStorageKey,
  queryLadderEntries,
  validateRealmD2sBytes,
  type AccountStore,
  type AcquireCharLockInput,
  type CharacterLockInfo,
  type CharacterLockStore,
  type CharacterStore,
  type CreateCharacterStoreOptions,
  type LadderStore,
  type MotdStore,
  type RealmAccountRecord,
  type RealmBackupInfo,
  type RealmCharLockState,
  type RealmCharacterMeta,
  type RealmCharacterRecord,
  type RealmCharacterSummaryJson,
  type RealmClock,
  type RealmLadderMode,
  type RealmLadderQuery,
  type RealmLadderQueryResult,
  type RealmLadderStoredEntry,
  type RealmMotdRecord,
  type RealmSaveReason,
  type RealmSessionRecord,
  type RealmSocialRecord,
  type RealmStorage,
  type RealmStorageStats,
  type ReclaimLocksFilter,
  type ReclaimedLockEntry,
  type RenewCharLockBatchItem,
  type RenewCharLockBatchResult,
  type SaveCharacterD2sOptions,
  type SaveCharacterD2sResult,
  type SessionStore,
  type SocialStore,
  type StaleLockRecoveryEntry,
  type TransitionCharLockInput,
} from '../../src/server-host/index.ts'

export const DEFAULT_MAX_BACKUPS_PER_CHAR = 20
export const SESSION_RECORD_SCHEMA_VERSION = 2
export const MAX_SOCIAL_FILE_BYTES = 64 * 1024
export const MAX_MOTD_FILE_BYTES = 64 * 1024
const BACKUP_FILE_RE = /^(\d+)-(\d+)-([A-Za-z0-9_-]+)\.d2s$/
const TEMP_FILE_RE = /\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$/
const SESSION_SHARD_DIR_RE = /^[0-9a-f]{2}$/
const SESSION_FILE_RE = /^[0-9a-f]{64}\.json$/
const SESSION_BATCH_DELETE_CONCURRENCY = 16
export const STORAGE_SCHEMA_VERSION = 1
const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const NONBLOCK_FLAG = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
const HARDENED_READ_FLAGS = fsConstants.O_RDONLY | NOFOLLOW_FLAG | NONBLOCK_FLAG

/** Returns the canonical 64-char lowercase SHA-256 hex digest of a session bearer token. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

// Process-wide monotonic counter & active temp-file registry so concurrent instances never collide
// and orphan temp cleanup never unlinks an in-flight write.
let globalTmpSeq = 0
const activeTempPaths = new Set<string>()

function getErrCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { readonly code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidLockState(value: unknown): value is RealmCharLockState {
  return value === 'pending' || value === 'ingame' || value === 'admin_maintenance'
}

function resolveInsideDir(baseDir: string, fileName: string): string {
  if (
    fileName.length === 0 ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('\0') ||
    fileName === '.' ||
    fileName === '..'
  ) {
    throw new RealmDomainError('BAD_REQUEST', 'Invalid filename for storage path', 400)
  }
  const absBase = resolve(baseDir)
  const absTarget = resolve(absBase, fileName)
  if (!absTarget.startsWith(absBase + sep)) {
    throw new RealmDomainError('BAD_REQUEST', 'Storage path escapes base directory', 400)
  }
  return absTarget
}

function normalizePaginationOffset(offset: number): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 0
  return Math.max(0, Math.trunc(offset))
}

function normalizePaginationLimit(limit: number, fallback: number, min = 0): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return fallback
  return Math.max(min, Math.trunc(limit))
}

interface HeldLockFrame {
  active: boolean
}

/**
 * Re-entrant (per live async execution frame) FIFO keyed async mutex queue.
 * Marks each frame `active = false` on release so detached tasks spawned inside `runExclusive`
 * cannot bypass mutual exclusion after the owning scope finishes.
 */
export class KeyedAsyncMutex {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly held = new AsyncLocalStorage<ReadonlyMap<string, HeldLockFrame>>()

  private isCurrentlyHeld(key: string): boolean {
    const store = this.held.getStore()
    if (store === undefined) return false
    const frame = store.get(key)
    return frame !== undefined && frame.active
  }

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.isCurrentlyHeld(key)) {
      return fn()
    }

    const prev = this.tails.get(key)
    let release!: () => void
    const gate = new Promise<void>((resolvePromise) => {
      release = resolvePromise
    })
    const tail = prev !== undefined ? prev.then(() => gate, () => gate) : gate
    this.tails.set(key, tail)

    if (prev !== undefined) {
      await prev.catch(() => {})
    }

    const currentHeld = this.held.getStore()
    const nextHeld = new Map<string, HeldLockFrame>()
    if (currentHeld !== undefined) {
      for (const [heldKey, frame] of currentHeld.entries()) {
        if (frame.active) {
          nextHeld.set(heldKey, frame)
        }
      }
    }
    const myFrame: HeldLockFrame = { active: true }
    nextHeld.set(key, myFrame)
    try {
      return await this.held.run(nextHeld, fn)
    } finally {
      myFrame.active = false
      release()
      if (this.tails.get(key) === tail) {
        this.tails.delete(key)
      }
    }
  }

  /** Acquires multiple keys in canonical ascending order to prevent deadlocks. */
  async runExclusiveOrdered<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
    const unique: string[] = []
    const seen = new Set<string>()
    for (const k of keys) {
      if (seen.has(k) || this.isCurrentlyHeld(k)) continue
      seen.add(k)
      unique.push(k)
    }
    unique.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

    const runAt = (idx: number): Promise<T> => {
      if (idx >= unique.length) return fn()
      return this.runExclusive(unique[idx]!, () => runAt(idx + 1))
    }
    return runAt(0)
  }
}

interface StorageIoContext {
  readonly rootDir: string
  readonly metaDir: string
  readonly accountsDir: string
  readonly charsDir: string
  readonly backupsDir: string
  readonly locksDir: string
  readonly ladderDir: string
  readonly sessionsDir: string
  readonly socialDir: string
  readonly auditDir: string
  readonly mutex: KeyedAsyncMutex
  readonly tables: ItemDataTables
  readonly clock: RealmClock
  readonly maxBackupsPerChar: number
  readonly onRecoveryWarning?: ((entry: StaleLockRecoveryEntry) => void) | undefined
  readonly recordError: () => void
  readonly atomicWriteFile: (targetPath: string, data: Uint8Array | string) => Promise<void>
  readonly atomicWriteExclusiveFile: (targetPath: string, data: Uint8Array) => Promise<void>
  readonly cleanOrphanTempFiles: () => Promise<number>
  readonly getEpochWatermark: (charKey: string) => Promise<number>
  readonly setEpochWatermark: (charKey: string, epoch: number) => Promise<number>
  readonly bumpEpochWatermark: (charKey: string, floorEpoch?: number) => Promise<number>
  readonly getAllEpochWatermarks: () => Promise<ReadonlyMap<string, number>>
}

async function bestEffortFsyncDir(dirPath: string): Promise<void> {
  let dh: Awaited<ReturnType<typeof open>> | null = null
  try {
    dh = await open(dirPath, 'r')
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

function toPlainUint8Array(buf: Buffer): Uint8Array {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
}

/** Parses JSON and verifies the top-level value is a plain non-array object (never leaks full paths). */
function parseJsonObject<T>(raw: string, recordLabel: string): T {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RealmDomainError('STORAGE_ERROR', `Corrupt JSON in ${recordLabel}`, 500)
  }
  if (!isPlainObject(parsed)) {
    throw new RealmDomainError(
      'STORAGE_ERROR',
      `Invalid JSON structure in ${recordLabel} (expected object)`,
      500,
    )
  }
  return parsed as T
}

async function assertNotSymlinkIfExists(filePath: string, recordLabel: string): Promise<boolean> {
  try {
    const st = await lstat(filePath)
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-regular file or symlink for ${recordLabel}`,
        500,
      )
    }
    return true
  } catch (err) {
    if (getErrCode(err) === 'ENOENT') return false
    throw err
  }
}

async function assertNotSymlinkDirIfExists(
  dirPath: string,
  recordLabel: string,
): Promise<boolean> {
  try {
    const st = await lstat(dirPath)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-directory or symlink for ${recordLabel}`,
        500,
      )
    }
    return true
  } catch (err) {
    const code = getErrCode(err)
    if (code === 'ENOENT') return false
    if (err instanceof RealmDomainError) throw err
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'ENOTDIR') {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-directory or symlink for ${recordLabel}`,
        500,
      )
    }
    throw err
  }
}

function isSymlinkOrNonRegularFsCode(code: string | undefined): boolean {
  return code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR' || code === 'ENOTDIR'
}

async function assertSafeWriteTarget(
  io: StorageIoContext,
  dirPath: string,
  dirLabel: string,
  filePath: string,
  fileLabel: string,
): Promise<void> {
  try {
    await assertNotSymlinkDirIfExists(dirPath, dirLabel)
    await assertNotSymlinkIfExists(filePath, fileLabel)
  } catch (err) {
    io.recordError()
    if (err instanceof RealmDomainError) throw err
    if (isSymlinkOrNonRegularFsCode(getErrCode(err))) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-regular file or symlink for ${fileLabel}`,
        500,
      )
    }
    throw new RealmDomainError('STORAGE_ERROR', `Unable to verify write target for ${fileLabel}`, 500)
  }
}

async function readHardenedJsonRecord<T>(
  io: StorageIoContext,
  dirPath: string,
  dirLabel: string,
  filePath: string,
  fileLabel: string,
  maxBytes: number,
  validate: (obj: Record<string, unknown>) => T,
): Promise<T | null> {
  try {
    await assertNotSymlinkDirIfExists(dirPath, dirLabel)
  } catch (err) {
    io.recordError()
    if (err instanceof RealmDomainError) throw err
    throw new RealmDomainError('STORAGE_ERROR', `Unable to inspect ${dirLabel}`, 500)
  }

  let fh: Awaited<ReturnType<typeof open>>
  try {
    fh = await open(filePath, HARDENED_READ_FLAGS)
  } catch (err) {
    const code = getErrCode(err)
    if (code === 'ENOENT') return null
    io.recordError()
    if (isSymlinkOrNonRegularFsCode(code)) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-regular file or symlink for ${fileLabel}`,
        500,
      )
    }
    throw new RealmDomainError('STORAGE_ERROR', `Unable to read ${fileLabel}`, 500)
  }

  try {
    const st = await fh.stat()
    if (!st.isFile()) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-regular file for ${fileLabel}`,
        500,
      )
    }
    if (st.size > maxBytes) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Oversized ${fileLabel} (exceeds ${maxBytes} bytes)`,
        500,
      )
    }
    const raw = await fh.readFile({ encoding: 'utf8' })
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Oversized ${fileLabel} (exceeds ${maxBytes} bytes)`,
        500,
      )
    }
    const obj = parseJsonObject<Record<string, unknown>>(raw, fileLabel)
    return validate(obj)
  } catch (err) {
    io.recordError()
    if (err instanceof RealmDomainError) throw err
    if (isSymlinkOrNonRegularFsCode(getErrCode(err))) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-regular file or symlink for ${fileLabel}`,
        500,
      )
    }
    throw new RealmDomainError('STORAGE_ERROR', `Unable to read ${fileLabel}`, 500)
  } finally {
    await fh.close().catch(() => {})
  }
}

function isNonEmptyStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (typeof item !== 'string' || item.trim().length === 0) return false
  }
  return true
}

function validateSafeKeyFromStem(stem: string): {
  readonly safeKey: string
  readonly displayName: string
  readonly valid: boolean
} {
  try {
    const decoded = decodeSafeStorageKey(stem)
    const reencoded = encodeSafeStorageKey(decoded)
    if (reencoded === stem) {
      return { safeKey: stem, displayName: decoded, valid: true }
    }
    // Accept canonical lowercase stems whose decoded key differs only by newly added rules
    // (e.g. a legacy lock file written with a plain reserved stem), without double-encoding.
    return { safeKey: stem, displayName: decoded, valid: !stem.includes('/') && !stem.includes('\\') && !stem.includes('..') }
  } catch {
    return { safeKey: stem, displayName: stem, valid: false }
  }
}

// ─── FileAccountStore ────────────────────────────────────────────────────────

export class FileAccountStore implements AccountStore {
  private readonly io: StorageIoContext

  constructor(io: StorageIoContext) {
    this.io = io
  }

  private accountPath(username: string): { readonly safeKey: string; readonly filePath: string } {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(username))
    return { safeKey, filePath: resolveInsideDir(this.io.accountsDir, `${safeKey}.json`) }
  }

  withAccountLock<T>(username: string, fn: () => Promise<T>): Promise<T> {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(username))
    return this.io.mutex.runExclusive(`account:${safeKey}`, fn)
  }

  private async readAccountFile(filePath: string): Promise<RealmAccountRecord | null> {
    try {
      const exists = await assertNotSymlinkIfExists(filePath, 'account record')
      if (!exists) return null
      const raw = await readFile(filePath, 'utf8')
      return parseJsonObject<RealmAccountRecord>(raw, 'account record')
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return null
      this.io.recordError()
      throw err
    }
  }

  async getByUsername(username: string): Promise<RealmAccountRecord | null> {
    const { filePath } = this.accountPath(username)
    return this.readAccountFile(filePath)
  }

  async create(record: RealmAccountRecord): Promise<RealmAccountRecord> {
    const { safeKey, filePath } = this.accountPath(record.username)
    return this.io.mutex.runExclusive(`account:${safeKey}`, async () => {
      const existing = await this.readAccountFile(filePath)
      if (existing !== null) {
        throw new RealmDomainError(
          'ACCOUNT_ALREADY_EXISTS',
          `Account "${record.username}" already exists`,
          409,
        )
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(record, null, 2)}\n`)
      return record
    })
  }

  async update(record: RealmAccountRecord): Promise<RealmAccountRecord> {
    const { safeKey, filePath } = this.accountPath(record.username)
    return this.io.mutex.runExclusive(`account:${safeKey}`, async () => {
      const existing = await this.readAccountFile(filePath)
      if (existing === null) {
        throw new RealmDomainError(
          'ACCOUNT_NOT_FOUND',
          `Account "${record.username}" not found`,
          404,
        )
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(record, null, 2)}\n`)
      return record
    })
  }

  private async readAllAccounts(): Promise<RealmAccountRecord[]> {
    let entries: string[]
    try {
      entries = await readdir(this.io.accountsDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }
    const records: RealmAccountRecord[] = []
    for (const name of entries) {
      if (!name.endsWith('.json') || TEMP_FILE_RE.test(name)) continue
      const full = resolveInsideDir(this.io.accountsDir, name)
      const st = await lstat(full).catch(() => null)
      if (st === null || st.isSymbolicLink() || !st.isFile()) continue
      const rec = await this.readAccountFile(full)
      if (rec !== null) records.push(rec)
    }
    records.sort((a, b) => {
      const ak = a.username.trim().toLowerCase()
      const bk = b.username.trim().toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    return records
  }

  async list(offset = 0, limit = 100): Promise<readonly RealmAccountRecord[]> {
    const all = await this.readAllAccounts()
    const start = normalizePaginationOffset(offset)
    const count = normalizePaginationLimit(limit, 100, 0)
    return all.slice(start, start + count)
  }

  async search(query: string, limit = 50): Promise<readonly RealmAccountRecord[]> {
    const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
    const cap = normalizePaginationLimit(limit, 50, 1)
    const all = await this.readAllAccounts()
    const out: RealmAccountRecord[] = []
    for (const rec of all) {
      if (needle.length === 0 || rec.username.trim().toLowerCase().includes(needle)) {
        out.push(rec)
        if (out.length >= cap) break
      }
    }
    return out
  }
}

// ─── FileCharacterStore ──────────────────────────────────────────────────────

export class FileCharacterStore implements CharacterStore {
  private readonly io: StorageIoContext
  private backupSeq = 0

  constructor(io: StorageIoContext) {
    this.io = io
  }

  private pathsBySafeKey(safeKey: string): {
    readonly safeKey: string
    readonly metaPath: string
    readonly d2sPath: string
    readonly backupDir: string
  } {
    return {
      safeKey,
      metaPath: resolveInsideDir(this.io.charsDir, `${safeKey}.meta.json`),
      d2sPath: resolveInsideDir(this.io.charsDir, `${safeKey}.d2s`),
      backupDir: resolveInsideDir(this.io.backupsDir, safeKey),
    }
  }

  private charPaths(charName: string): {
    readonly safeKey: string
    readonly metaPath: string
    readonly d2sPath: string
    readonly backupDir: string
  } {
    return this.pathsBySafeKey(encodeSafeStorageKey(canonicalRealmKey(charName)))
  }

  private async readMetaFile(metaPath: string): Promise<RealmCharacterMeta | null> {
    try {
      const exists = await assertNotSymlinkIfExists(metaPath, 'character metadata')
      if (!exists) return null
      const raw = await readFile(metaPath, 'utf8')
      return parseJsonObject<RealmCharacterMeta>(raw, 'character metadata')
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return null
      this.io.recordError()
      throw err
    }
  }

  private async readD2sFile(d2sPath: string): Promise<Uint8Array | null> {
    try {
      const exists = await assertNotSymlinkIfExists(d2sPath, 'character save')
      if (!exists) return null
      const buf = await readFile(d2sPath)
      return toPlainUint8Array(buf)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return null
      this.io.recordError()
      throw err
    }
  }

  private isValidD2s(bytes: Uint8Array): boolean {
    try {
      validateRealmD2sBytes(bytes, this.io.tables)
      return true
    } catch {
      return false
    }
  }

  private async listBackupsBySafeKey(
    safeKey: string,
    displayCharName: string,
  ): Promise<readonly RealmBackupInfo[]> {
    const { backupDir } = this.pathsBySafeKey(safeKey)
    const dirStat = await lstat(backupDir).catch(() => null)
    if (dirStat === null || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return []
    let names: string[]
    try {
      names = await readdir(backupDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }
    const items: RealmBackupInfo[] = []
    for (const name of names) {
      if (TEMP_FILE_RE.test(name)) continue
      const match = BACKUP_FILE_RE.exec(name)
      if (match === null) continue
      const full = resolveInsideDir(backupDir, name)
      try {
        const st = await lstat(full)
        if (st.isSymbolicLink() || !st.isFile()) continue
        items.push({
          versionId: name,
          charName: displayCharName,
          timestampMs: Number(match[1]!),
          seq: Number(match[2]!),
          reason: match[3]!,
          sizeBytes: st.size,
        })
      } catch (err) {
        if (getErrCode(err) !== 'ENOENT') {
          this.io.recordError()
          throw err
        }
      }
    }
    items.sort((a, b) => (b.timestampMs !== a.timestampMs ? b.timestampMs - a.timestampMs : b.seq - a.seq))
    return items
  }

  private async readBackupBySafeKey(
    safeKey: string,
    displayCharName: string,
    versionId: string,
  ): Promise<Uint8Array> {
    if (!BACKUP_FILE_RE.test(versionId)) {
      throw new RealmDomainError('BACKUP_NOT_FOUND', `Invalid backup versionId "${versionId}"`, 400)
    }
    const { backupDir } = this.pathsBySafeKey(safeKey)
    const dirStat = await lstat(backupDir).catch(() => null)
    if (dirStat === null || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new RealmDomainError(
        'BACKUP_NOT_FOUND',
        `Backup "${versionId}" not found for character "${displayCharName}"`,
        404,
      )
    }
    const targetPath = resolveInsideDir(backupDir, versionId)
    try {
      const exists = await assertNotSymlinkIfExists(targetPath, 'character backup')
      if (!exists) {
        throw new RealmDomainError(
          'BACKUP_NOT_FOUND',
          `Backup "${versionId}" not found for character "${displayCharName}"`,
          404,
        )
      }
      const buf = await readFile(targetPath)
      return toPlainUint8Array(buf)
    } catch (err) {
      if (err instanceof RealmDomainError) throw err
      if (getErrCode(err) === 'ENOENT') {
        throw new RealmDomainError(
          'BACKUP_NOT_FOUND',
          `Backup "${versionId}" not found for character "${displayCharName}"`,
          404,
        )
      }
      this.io.recordError()
      throw err
    }
  }

  /**
   * Atomically creates a unique backup snapshot WITHOUT pruning existing backups.
   * Call `pruneBackupRing` strictly AFTER the new live `.d2s` replace succeeds.
   */
  private async writeBackupSnapshot(
    safeKey: string,
    displayCharName: string,
    backupDir: string,
    prevBytes: Uint8Array,
    reason: string,
    timestampMs: number,
  ): Promise<string | null> {
    if (this.io.maxBackupsPerChar <= 0) return null
    await mkdir(backupDir, { recursive: true })
    // Ensure monotonic sequence across process restarts even for identical (timestampMs, reason).
    const existing = await this.listBackupsBySafeKey(safeKey, displayCharName)
    let maxExistingSeq = 0
    for (const item of existing) {
      if (item.seq > maxExistingSeq) maxExistingSeq = item.seq
    }
    if (maxExistingSeq > this.backupSeq) {
      this.backupSeq = maxExistingSeq
    }

    const safeReason = reason.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) || 'save'
    const safeTs = Number.isFinite(timestampMs) && timestampMs > 0 ? Math.trunc(timestampMs) : 0
    const tsPart = String(safeTs).padStart(15, '0')

    for (let attempt = 0; attempt < 64; attempt++) {
      const seq = ++this.backupSeq
      const seqPart = String(seq).padStart(6, '0')
      const versionId = `${tsPart}-${seqPart}-${safeReason}.d2s`
      const targetPath = resolveInsideDir(backupDir, versionId)
      try {
        await this.io.atomicWriteExclusiveFile(targetPath, prevBytes)
        return versionId
      } catch (err) {
        if (getErrCode(err) === 'EEXIST') continue
        throw err
      }
    }
    this.io.recordError()
    throw new RealmDomainError('STORAGE_ERROR', 'Failed to allocate unique backup filename', 500)
  }

  private async pruneBackupRing(
    safeKey: string,
    displayCharName: string,
    backupDir: string,
  ): Promise<void> {
    const existing = await this.listBackupsBySafeKey(safeKey, displayCharName)
    if (existing.length <= this.io.maxBackupsPerChar) return
    const toRemove = existing.slice(this.io.maxBackupsPerChar)
    let removedAny = false
    for (const old of toRemove) {
      const oldPath = resolveInsideDir(backupDir, old.versionId)
      try {
        await unlink(oldPath)
        removedAny = true
      } catch {
        // Best-effort pruning; older backup may already have been removed.
      }
    }
    if (removedAny) {
      await bestEffortFsyncDir(backupDir)
    }
  }

  async listAll(): Promise<readonly RealmCharacterMeta[]> {
    let entries: string[]
    try {
      entries = await readdir(this.io.charsDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }
    const metas: RealmCharacterMeta[] = []
    for (const name of entries) {
      if (!name.endsWith('.meta.json') || TEMP_FILE_RE.test(name)) continue
      const full = resolveInsideDir(this.io.charsDir, name)
      const st = await lstat(full).catch(() => null)
      if (st === null || st.isSymbolicLink() || !st.isFile()) continue
      const meta = await this.readMetaFile(full)
      if (meta !== null) metas.push(meta)
    }
    metas.sort((a, b) => {
      const ak = a.charName.trim().toLowerCase()
      const bk = b.charName.trim().toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    return metas
  }

  async listByAccount(accountName: string): Promise<readonly RealmCharacterMeta[]> {
    const targetKey = canonicalRealmKey(accountName)
    const all = await this.listAll()
    return all
      .filter((m) => canonicalRealmKey(m.accountName) === targetKey)
      .sort((a, b) => {
        if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
        const ak = a.charName.trim().toLowerCase()
        const bk = b.charName.trim().toLowerCase()
        return ak < bk ? -1 : ak > bk ? 1 : 0
      })
  }

  async getMeta(charName: string): Promise<RealmCharacterMeta | null> {
    const { metaPath } = this.charPaths(charName)
    return this.readMetaFile(metaPath)
  }

  async get(charName: string): Promise<RealmCharacterRecord | null> {
    const { safeKey, metaPath, d2sPath } = this.charPaths(charName)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      const meta = await this.readMetaFile(metaPath)
      if (meta === null) return null
      const d2sBytes = await this.readD2sFile(d2sPath)
      if (d2sBytes === null) {
        this.io.recordError()
        throw new RealmDomainError(
          'CORRUPT_SAVE',
          `Missing .d2s payload for character "${meta.charName}"`,
          500,
        )
      }
      return { meta, d2sBytes }
    })
  }

  /** Reads persisted fencingEpoch from `.meta.json` while `char:<safeKey>` is already held. */
  async readMetaEpochLocked(safeKey: string): Promise<number> {
    const { metaPath } = this.pathsBySafeKey(safeKey)
    try {
      const meta = await this.readMetaFile(metaPath)
      if (
        meta !== null &&
        typeof meta.fencingEpoch === 'number' &&
        Number.isSafeInteger(meta.fencingEpoch) &&
        meta.fencingEpoch >= 0
      ) {
        return meta.fencingEpoch
      }
    } catch {
      // Tolerate corrupt or missing meta file during lock recovery/standalone lock ops.
    }
    return 0
  }

  /** Monotonically syncs `fencingEpoch` onto `.meta.json` while `char:<safeKey>` is already held. */
  async syncMetaEpochLocked(safeKey: string, epoch: number): Promise<void> {
    const { metaPath } = this.pathsBySafeKey(safeKey)
    try {
      const existing = await this.readMetaFile(metaPath)
      if (existing === null) return
      const prev =
        typeof existing.fencingEpoch === 'number' &&
        Number.isSafeInteger(existing.fencingEpoch) &&
        existing.fencingEpoch >= 0
          ? existing.fencingEpoch
          : 0
      if (epoch <= prev) return
      const updated: RealmCharacterMeta = { ...existing, fencingEpoch: epoch }
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(updated, null, 2)}\n`)
    } catch {
      // Tolerate corrupt or missing meta file so lock operations remain resilient.
    }
  }

  /** Direct backup file writer preserving exact versionId for offline migrations. */
  async writeBackupDirect(charName: string, versionId: string, bytes: Uint8Array): Promise<void> {
    if (!BACKUP_FILE_RE.test(versionId)) {
      throw new RealmDomainError('BACKUP_NOT_FOUND', `Invalid backup versionId "${versionId}"`, 400)
    }
    const { safeKey, backupDir } = this.charPaths(charName)
    await this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      await mkdir(backupDir, { recursive: true })
      const targetPath = resolveInsideDir(backupDir, versionId)
      await this.io.atomicWriteFile(targetPath, new Uint8Array(bytes))
    })
  }

  /** Monotonically sets epoch watermark for `charKey` (used by migrations). */
  setEpochWatermark(charKey: string, epoch: number): Promise<number> {
    return this.io.setEpochWatermark(canonicalRealmKey(charKey), epoch)
  }

  /** Returns all tracked epoch watermarks (`charKey -> fencingEpoch`). */
  getEpochWatermarks(): Promise<ReadonlyMap<string, number>> {
    return this.io.getAllEpochWatermarks()
  }

  async create(
    meta: RealmCharacterMeta,
    d2sBytes: Uint8Array,
    options?: CreateCharacterStoreOptions,
  ): Promise<RealmCharacterRecord> {
    // Snapshot caller buffer synchronously BEFORE validation / awaiting locks.
    const bytes = d2sBytes instanceof Uint8Array ? d2sBytes.slice() : d2sBytes
    // Validate strictly before acquiring locks or creating files.
    validateRealmD2sBytes(bytes, this.io.tables)
    const { safeKey: charSafe, metaPath, d2sPath } = this.charPaths(meta.charName)
    const acctSafe = encodeSafeStorageKey(canonicalRealmKey(meta.accountName))

    return this.io.mutex.runExclusiveOrdered(
      [`account:${acctSafe}`, `char:${charSafe}`],
      async () => {
        const existing = await this.readMetaFile(metaPath)
        if (existing !== null) {
          throw new RealmDomainError(
            'CHARACTER_ALREADY_EXISTS',
            `Character "${meta.charName}" already exists`,
            409,
          )
        }
        if (options?.maxCharsPerAccount !== undefined) {
          const owned = await this.listByAccount(meta.accountName)
          if (owned.length >= options.maxCharsPerAccount) {
            throw new RealmDomainError(
              'CHARACTER_LIMIT_REACHED',
              `Account "${meta.accountName}" reached character limit (${options.maxCharsPerAccount})`,
              409,
            )
          }
        }
        const charKey = canonicalRealmKey(meta.charName)
        const watermark = await this.io.getEpochWatermark(charKey)
        const requested =
          typeof meta.fencingEpoch === 'number' &&
          Number.isSafeInteger(meta.fencingEpoch) &&
          meta.fencingEpoch >= 0
            ? meta.fencingEpoch
            : 0
        const initialEpoch = Math.max(watermark, requested)
        if (initialEpoch > 0) {
          await this.io.setEpochWatermark(charKey, initialEpoch)
        }
        const storedMeta: RealmCharacterMeta =
          initialEpoch > 0 || meta.fencingEpoch !== undefined
            ? { ...meta, fencingEpoch: initialEpoch }
            : meta
        await this.io.atomicWriteFile(d2sPath, bytes)
        await this.io.atomicWriteFile(metaPath, `${JSON.stringify(storedMeta, null, 2)}\n`)
        return { meta: storedMeta, d2sBytes: bytes.slice() }
      },
    )
  }

  async saveD2s(
    charName: string,
    d2sBytes: Uint8Array,
    summary: RealmCharacterSummaryJson,
    reason: RealmSaveReason,
    updatedAt: number,
    options?: SaveCharacterD2sOptions,
  ): Promise<SaveCharacterD2sResult> {
    // Snapshot caller buffer synchronously BEFORE validation / awaiting locks so post-call
    // mutations cannot persist corrupt `.d2s` bytes.
    const bytes = d2sBytes instanceof Uint8Array ? d2sBytes.slice() : d2sBytes
    // Pre-overwrite guard: reject corrupt bytes BEFORE touching live save or backup ring.
    validateRealmD2sBytes(bytes, this.io.tables)
    const { safeKey, metaPath, d2sPath, backupDir } = this.charPaths(charName)
    const runSave = async (): Promise<SaveCharacterD2sResult> => {
      const existingMeta = await this.readMetaFile(metaPath)
      if (existingMeta === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      const charKey = canonicalRealmKey(existingMeta.charName)
      const watermark = await this.io.getEpochWatermark(charKey)
      const currentEpoch = Math.max(
        typeof existingMeta.fencingEpoch === 'number' && Number.isSafeInteger(existingMeta.fencingEpoch)
          ? existingMeta.fencingEpoch
          : 0,
        watermark,
      )

      if (options?.expectedFencingEpoch !== undefined) {
        if (currentEpoch !== options.expectedFencingEpoch) {
          throw new RealmDomainError(
            'STALE_EPOCH',
            `Stale fencing epoch for character "${existingMeta.charName}" (expected ${options.expectedFencingEpoch}, current ${currentEpoch})`,
            409,
          )
        }
      }
      if (options?.expectedLockToken !== undefined) {
        const lockPath = resolveInsideDir(this.io.locksDir, `${safeKey}.lock.json`)
        let lockObj: CharacterLockInfo | null = null
        try {
          const exists = await assertNotSymlinkIfExists(lockPath, 'character lock')
          if (exists) {
            const raw = await readFile(lockPath, 'utf8')
            const parsed = parseJsonObject<Record<string, unknown>>(raw, 'character lock')
            if (
              typeof parsed.charName === 'string' &&
              typeof parsed.lockToken === 'string' &&
              isValidLockState(parsed.state)
            ) {
              lockObj = parsed as unknown as CharacterLockInfo
            }
          }
        } catch (err) {
          if (getErrCode(err) !== 'ENOENT') {
            this.io.recordError()
            throw err
          }
        }
        if (
          lockObj === null ||
          lockObj.state === 'admin_maintenance' ||
          lockObj.lockToken !== options.expectedLockToken ||
          (options.expectedFencingEpoch !== undefined &&
            lockObj.fencingEpoch !== options.expectedFencingEpoch)
        ) {
          throw new RealmDomainError(
            'STALE_EPOCH',
            `Character "${existingMeta.charName}" lock token or fencing epoch mismatch`,
            409,
          )
        }
      }

      const prevBytes = await this.readD2sFile(d2sPath)
      const backupVersionId =
        prevBytes !== null && this.isValidD2s(prevBytes)
          ? await this.writeBackupSnapshot(
              safeKey,
              existingMeta.charName,
              backupDir,
              prevBytes,
              reason,
              updatedAt,
            )
          : null
      const nextMeta: RealmCharacterMeta = {
        ...existingMeta,
        updatedAt,
        summary,
        ...(currentEpoch > 0 || existingMeta.fencingEpoch !== undefined
          ? { fencingEpoch: currentEpoch }
          : {}),
      }
      await this.io.atomicWriteFile(d2sPath, bytes)
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`)
      // Prune strictly AFTER live save replace succeeds so a failed write never loses an old backup.
      if (backupVersionId !== null) {
        await this.pruneBackupRing(safeKey, existingMeta.charName, backupDir)
      }
      return { meta: nextMeta, backupVersionId, fencingEpoch: currentEpoch }
    }

    if (options?.expectedFencingEpoch !== undefined || options?.expectedLockToken !== undefined) {
      return this.io.mutex.runExclusiveOrdered([`char:${safeKey}`, `lock:${safeKey}`], runSave)
    }
    return this.io.mutex.runExclusive(`char:${safeKey}`, runSave)
  }

  async updateMeta(meta: RealmCharacterMeta): Promise<RealmCharacterMeta> {
    const { safeKey, metaPath } = this.charPaths(meta.charName)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      const existing = await this.readMetaFile(metaPath)
      if (existing === null) {
        throw new RealmDomainError(
          'CHARACTER_NOT_FOUND',
          `Character "${meta.charName}" not found`,
          404,
        )
      }
      const charKey = canonicalRealmKey(meta.charName)
      const existingEpoch =
        typeof existing.fencingEpoch === 'number' &&
        Number.isSafeInteger(existing.fencingEpoch) &&
        existing.fencingEpoch >= 0
          ? existing.fencingEpoch
          : 0
      const incomingEpoch =
        typeof meta.fencingEpoch === 'number' &&
        Number.isSafeInteger(meta.fencingEpoch) &&
        meta.fencingEpoch >= 0
          ? meta.fencingEpoch
          : 0
      const watermark = await this.io.getEpochWatermark(charKey)
      const finalEpoch = Math.max(existingEpoch, incomingEpoch, watermark)
      if (finalEpoch > watermark) {
        await this.io.setEpochWatermark(charKey, finalEpoch)
      }
      const merged: RealmCharacterMeta =
        finalEpoch > 0 || meta.fencingEpoch !== undefined || existing.fencingEpoch !== undefined
          ? { ...meta, fencingEpoch: finalEpoch }
          : meta
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(merged, null, 2)}\n`)
      return merged
    })
  }

  async touchSelectedAt(
    charName: string,
    accountName: string,
    selectedAt: number,
  ): Promise<RealmCharacterMeta> {
    const { safeKey, metaPath } = this.charPaths(charName)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      const existing = await this.readMetaFile(metaPath)
      if (existing === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      if (canonicalRealmKey(existing.accountName) !== canonicalRealmKey(accountName)) {
        throw new RealmDomainError(
          'FORBIDDEN',
          `Character "${charName}" does not belong to account "${accountName}"`,
          403,
        )
      }
      const updated: RealmCharacterMeta = { ...existing, selectedAt }
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(updated, null, 2)}\n`)
      return updated
    })
  }

  async delete(charName: string): Promise<boolean> {
    const { safeKey, metaPath, d2sPath, backupDir } = this.charPaths(charName)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      const existing = await this.readMetaFile(metaPath)
      if (existing === null) return false
      await unlink(metaPath).catch((err: unknown) => {
        if (getErrCode(err) !== 'ENOENT') throw err
      })
      await unlink(d2sPath).catch((err: unknown) => {
        if (getErrCode(err) !== 'ENOENT') throw err
      })
      await bestEffortFsyncDir(this.io.charsDir)
      // Remove versioned backups so a future character created with the same name never inherits them.
      const backupStat = await lstat(backupDir).catch(() => null)
      if (backupStat !== null && !backupStat.isSymbolicLink() && backupStat.isDirectory()) {
        await rm(backupDir, { recursive: true, force: true })
        await bestEffortFsyncDir(this.io.backupsDir)
      }
      return true
    })
  }

  async listBackups(charName: string): Promise<readonly RealmBackupInfo[]> {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(charName))
    return this.listBackupsBySafeKey(safeKey, charName)
  }

  async readBackup(charName: string, versionId: string): Promise<Uint8Array> {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(charName))
    return this.readBackupBySafeKey(safeKey, charName, versionId)
  }

  async restoreBackup(
    charName: string,
    versionId: string,
    restoredAt: number,
  ): Promise<SaveCharacterD2sResult> {
    const { safeKey, metaPath, d2sPath, backupDir } = this.charPaths(charName)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      const backupBytes = await this.readBackupBySafeKey(safeKey, charName, versionId)
      validateRealmD2sBytes(backupBytes, this.io.tables)
      const existingMeta = await this.readMetaFile(metaPath)
      if (existingMeta === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      const prevBytes = await this.readD2sFile(d2sPath)
      // Only snapshot live bytes if valid so corrupt data can never evict the last valid backup!
      const backupVersionId =
        prevBytes !== null && this.isValidD2s(prevBytes)
          ? await this.writeBackupSnapshot(
              safeKey,
              existingMeta.charName,
              backupDir,
              prevBytes,
              'pre_rollback',
              restoredAt,
            )
          : null
      const summary = charSummaryToJson(extractCharSummaryFromD2s(backupBytes, this.io.tables))
      const charKey = canonicalRealmKey(existingMeta.charName)
      const watermark = await this.io.getEpochWatermark(charKey)
      const fencingEpoch = Math.max(
        typeof existingMeta.fencingEpoch === 'number' &&
          Number.isSafeInteger(existingMeta.fencingEpoch) &&
          existingMeta.fencingEpoch >= 0
          ? existingMeta.fencingEpoch
          : 0,
        watermark,
      )
      const nextMeta: RealmCharacterMeta = {
        ...existingMeta,
        updatedAt: restoredAt,
        summary,
        ...(fencingEpoch > 0 || existingMeta.fencingEpoch !== undefined ? { fencingEpoch } : {}),
      }
      await this.io.atomicWriteFile(d2sPath, backupBytes)
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`)
      if (backupVersionId !== null) {
        await this.pruneBackupRing(safeKey, existingMeta.charName, backupDir)
      }
      return { meta: nextMeta, backupVersionId, fencingEpoch }
    })
  }

  /**
   * Verifies live `.d2s` integrity using a pre-encoded `safeKey` (never re-encoding stems such as
   * `foo%27bar`). Tolerates corrupt `.meta.json` so crash recovery still restores the latest valid
   * backup without aborting remaining locks.
   */
  async verifyOrRestoreLatestBackupBySafeKey(
    safeKey: string,
    displayCharName: string,
    restoredAt: number,
  ): Promise<{ readonly d2sValid: boolean; readonly restoredBackupId?: string | undefined }> {
    const { metaPath, d2sPath } = this.pathsBySafeKey(safeKey)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      let liveBytes: Uint8Array | null = null
      try {
        liveBytes = await this.readD2sFile(d2sPath)
      } catch {
        liveBytes = null
      }
      let existingMeta: RealmCharacterMeta | null = null
      let hasMetaFile = false
      try {
        hasMetaFile = (await lstat(metaPath).catch(() => null)) !== null
        if (hasMetaFile) {
          existingMeta = await this.readMetaFile(metaPath)
        }
      } catch {
        // Corrupt `.meta.json` must not prevent `.d2s` recovery.
        existingMeta = null
      }

      if (liveBytes !== null && this.isValidD2s(liveBytes)) {
        return { d2sValid: true }
      }
      const backups = await this.listBackupsBySafeKey(safeKey, displayCharName)
      if (liveBytes === null && !hasMetaFile && backups.length === 0) {
        return { d2sValid: true }
      }

      for (const candidate of backups) {
        try {
          const candidateBytes = await this.readBackupBySafeKey(
            safeKey,
            displayCharName,
            candidate.versionId,
          )
          validateRealmD2sBytes(candidateBytes, this.io.tables)
          await this.io.atomicWriteFile(d2sPath, candidateBytes)
          if (existingMeta !== null) {
            const summary = charSummaryToJson(
              extractCharSummaryFromD2s(candidateBytes, this.io.tables),
            )
            await this.io.atomicWriteFile(
              metaPath,
              `${JSON.stringify({ ...existingMeta, updatedAt: restoredAt, summary }, null, 2)}\n`,
            )
          }
          return { d2sValid: false, restoredBackupId: candidate.versionId }
        } catch {
          // Try next older backup.
        }
      }
      return { d2sValid: false }
    })
  }
}

// ─── FileCharacterLockStore ──────────────────────────────────────────────────

export class FileCharacterLockStore implements CharacterLockStore {
  private readonly io: StorageIoContext
  private readonly characters: FileCharacterStore

  constructor(io: StorageIoContext, characters: FileCharacterStore) {
    this.io = io
    this.characters = characters
  }

  private lockPath(charName: string): { readonly safeKey: string; readonly filePath: string } {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(charName))
    return { safeKey, filePath: resolveInsideDir(this.io.locksDir, `${safeKey}.lock.json`) }
  }

  private async readLockFile(filePath: string): Promise<CharacterLockInfo | null> {
    try {
      const exists = await assertNotSymlinkIfExists(filePath, 'character lock')
      if (!exists) return null
      const raw = await readFile(filePath, 'utf8')
      const obj = parseJsonObject<Record<string, unknown>>(raw, 'character lock')
      if (
        typeof obj.charName !== 'string' ||
        typeof obj.accountName !== 'string' ||
        !isValidLockState(obj.state) ||
        typeof obj.bootId !== 'string' ||
        typeof obj.lockToken !== 'string'
      ) {
        throw new RealmDomainError('STORAGE_ERROR', 'Malformed character lock record', 500)
      }
      return obj as unknown as CharacterLockInfo
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return null
      this.io.recordError()
      throw err
    }
  }

  async getCharLock(charName: string): Promise<CharacterLockInfo | null> {
    const { filePath } = this.lockPath(charName)
    return this.readLockFile(filePath)
  }

  /**
   * Acquires an exclusive character lock via `fs.open(lockPath, 'wx')` (`O_CREAT | O_EXCL`).
   * Never uses tmp+rename for initial creation; rejects with `CHARACTER_LOCKED` on `EEXIST`.
   * Allocates a strictly monotonic `fencingEpoch` ONLY after `O_EXCL` succeeds.
   */
  async acquireCharLock(
    charName: string,
    input: AcquireCharLockInput,
  ): Promise<CharacterLockInfo> {
    if (
      input.leaseExpiresAt !== undefined &&
      input.leaseExpiresAt !== null &&
      (typeof input.leaseExpiresAt !== 'number' || !Number.isFinite(input.leaseExpiresAt))
    ) {
      throw new RealmDomainError('BAD_REQUEST', 'leaseExpiresAt must be a finite number', 400)
    }
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusiveOrdered([`char:${safeKey}`, `lock:${safeKey}`], async () => {
      await mkdir(this.io.locksDir, { recursive: true })
      const owner =
        input.owner ?? (input.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')

      let fh: Awaited<ReturnType<typeof open>> | null = null
      let createdFile = false
      let payload!: CharacterLockInfo
      try {
        fh = await open(filePath, 'wx', 0o600)
        createdFile = true
        const metaEpoch = await this.characters.readMetaEpochLocked(safeKey)
        const nextEpoch = await this.io.bumpEpochWatermark(canonicalRealmKey(charName), metaEpoch)
        payload = {
          charName,
          accountName: input.accountName,
          state: input.state,
          owner,
          bootId: input.bootId,
          lockToken: input.lockToken,
          acquiredAt: input.acquiredAt,
          ...(input.gameId !== undefined ? { gameId: input.gameId } : {}),
          ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
          ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}),
          fencingEpoch: nextEpoch,
          ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
          ...(input.leaseExpiresAt !== undefined ? { leaseExpiresAt: input.leaseExpiresAt } : {}),
        }
        await fh.writeFile(`${JSON.stringify(payload, null, 2)}\n`, 'utf8')
        await fh.sync()
        await fh.close()
        fh = null
      } catch (err) {
        if (getErrCode(err) === 'EEXIST') {
          throw new RealmDomainError(
            'CHARACTER_LOCKED',
            `Character "${charName}" is currently locked`,
            409,
          )
        }
        this.io.recordError()
        if (fh !== null) {
          await fh.close().catch(() => {})
          fh = null
        }
        if (createdFile) {
          await unlink(filePath).catch(() => {})
        }
        throw err
      }
      await bestEffortFsyncDir(this.io.locksDir)
      await this.characters.syncMetaEpochLocked(safeKey, payload.fencingEpoch!)
      return payload
    })
  }

  /** Atomically transitions an existing lock in-place (zero unlock gap). */
  async transitionCharLock(
    charName: string,
    expectedToken: string,
    nextState: TransitionCharLockInput,
  ): Promise<CharacterLockInfo> {
    if (
      nextState.leaseExpiresAt !== undefined &&
      nextState.leaseExpiresAt !== null &&
      (typeof nextState.leaseExpiresAt !== 'number' || !Number.isFinite(nextState.leaseExpiresAt))
    ) {
      throw new RealmDomainError('BAD_REQUEST', 'leaseExpiresAt must be a finite number', 400)
    }
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusiveOrdered([`char:${safeKey}`, `lock:${safeKey}`], async () => {
      const existing = await this.readLockFile(filePath)
      if (existing === null || existing.lockToken !== expectedToken) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot transition lock for "${charName}": lock missing or token mismatch`,
          409,
        )
      }
      const owner =
        nextState.owner ?? (nextState.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')
      const nextToken = nextState.lockToken ?? existing.lockToken
      const enteringMaintenance = nextState.state === 'admin_maintenance'
      let nextPendingHold: boolean | undefined
      let nextHoldToken: string | undefined
      // Entering admin_maintenance always clears any prior pendingAdminHold / adminHoldToken.
      if (!enteringMaintenance) {
        if (nextState.pendingAdminHold === true) {
          const candidateHold = nextState.adminHoldToken ?? existing.adminHoldToken
          if (
            typeof candidateHold !== 'string' ||
            candidateHold.trim().length === 0 ||
            candidateHold === nextToken
          ) {
            throw new RealmDomainError(
              'BAD_REQUEST',
              'pendingAdminHold requires a non-empty adminHoldToken distinct from lockToken',
              400,
            )
          }
          nextPendingHold = true
          nextHoldToken = candidateHold
        } else if (nextState.pendingAdminHold === undefined && existing.pendingAdminHold === true) {
          nextPendingHold = true
          nextHoldToken = existing.adminHoldToken
        }
      }

      // Audit I1: preserve fencingEpoch, nodeId, and leaseExpiresAt on non-maintenance transitions;
      // on entering admin_maintenance, clear nodeId/leaseExpiresAt and bump fencingEpoch.
      const nextEpoch = enteringMaintenance
        ? await this.io.bumpEpochWatermark(
            canonicalRealmKey(existing.charName),
            Math.max(existing.fencingEpoch ?? 0, await this.characters.readMetaEpochLocked(safeKey)),
          )
        : existing.fencingEpoch
      const nextNodeId = enteringMaintenance
        ? undefined
        : nextState.nodeId !== undefined
          ? nextState.nodeId
          : existing.nodeId
      const nextLeaseExpiresAt = enteringMaintenance
        ? undefined
        : nextState.leaseExpiresAt !== undefined
          ? nextState.leaseExpiresAt
          : existing.leaseExpiresAt

      const updated: CharacterLockInfo = {
        charName: existing.charName,
        accountName: existing.accountName,
        state: nextState.state,
        owner,
        bootId: existing.bootId,
        lockToken: nextToken,
        acquiredAt: nextState.acquiredAt ?? existing.acquiredAt,
        ...(nextState.gameId !== undefined
          ? { gameId: nextState.gameId }
          : !enteringMaintenance && existing.gameId !== undefined
            ? { gameId: existing.gameId }
            : {}),
        ...(nextState.workerId !== undefined
          ? { workerId: nextState.workerId }
          : !enteringMaintenance && existing.workerId !== undefined
            ? { workerId: existing.workerId }
            : {}),
        ...(nextNodeId !== undefined ? { nodeId: nextNodeId } : {}),
        ...(nextEpoch !== undefined ? { fencingEpoch: nextEpoch } : {}),
        ...(nextState.expiresAt !== undefined ? { expiresAt: nextState.expiresAt } : {}),
        ...(nextLeaseExpiresAt !== undefined ? { leaseExpiresAt: nextLeaseExpiresAt } : {}),
        ...(nextPendingHold === true ? { pendingAdminHold: true } : {}),
        ...(nextPendingHold === true && nextHoldToken !== undefined
          ? { adminHoldToken: nextHoldToken }
          : {}),
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(updated, null, 2)}\n`)
      if (enteringMaintenance && nextEpoch !== undefined) {
        await this.characters.syncMetaEpochLocked(safeKey, nextEpoch)
      }
      return updated
    })
  }

  /** Convenience wrapper for atomic owner transitions such as `game -> admin_maintenance`. */
  transitionLockOwner(
    charName: string,
    expectedToken: string,
    nextState: TransitionCharLockInput,
  ): Promise<CharacterLockInfo> {
    return this.transitionCharLock(charName, expectedToken, nextState)
  }

  /**
   * Arms or clears a holder-validated `pendingAdminHold` on an active game lock.
   * - `pending === true`: requires non-empty `adminHoldToken` distinct from `existing.lockToken`;
   *   rejects with `CHARACTER_LOCKED` if already in `admin_maintenance` or if another distinct
   *   admin hold is already armed.
   * - `pending === false`: requires matching `adminHoldToken` when one is armed.
   */
  async setPendingAdminHold(
    charName: string,
    pending: boolean,
    adminHoldToken?: string,
  ): Promise<CharacterLockInfo> {
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusive(`lock:${safeKey}`, async () => {
      const existing = await this.readLockFile(filePath)
      if (existing === null) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot set admin hold: "${charName}" is not locked`,
          409,
        )
      }
      if (pending) {
        if (typeof adminHoldToken !== 'string' || adminHoldToken.trim().length === 0) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'Arming pendingAdminHold requires a non-empty adminHoldToken',
            400,
          )
        }
        if (adminHoldToken === existing.lockToken) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'adminHoldToken must be distinct from the active lockToken',
            400,
          )
        }
        if (existing.state === 'admin_maintenance') {
          throw new RealmDomainError(
            'CHARACTER_LOCKED',
            `Character "${charName}" is already in admin_maintenance`,
            409,
          )
        }
        if (
          existing.pendingAdminHold === true &&
          existing.adminHoldToken !== undefined &&
          existing.adminHoldToken !== adminHoldToken
        ) {
          throw new RealmDomainError(
            'CHARACTER_LOCKED',
            `Character "${charName}" already has a pending admin maintenance hold`,
            409,
          )
        }
      } else if (
        existing.adminHoldToken !== undefined &&
        adminHoldToken !== existing.adminHoldToken
      ) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot cancel admin hold for "${charName}": adminHoldToken mismatch`,
          409,
        )
      }
      const updated: CharacterLockInfo = {
        charName: existing.charName,
        accountName: existing.accountName,
        state: existing.state,
        owner: existing.owner,
        bootId: existing.bootId,
        lockToken: existing.lockToken,
        acquiredAt: existing.acquiredAt,
        ...(existing.gameId !== undefined ? { gameId: existing.gameId } : {}),
        ...(existing.workerId !== undefined ? { workerId: existing.workerId } : {}),
        ...(existing.nodeId !== undefined ? { nodeId: existing.nodeId } : {}),
        ...(existing.fencingEpoch !== undefined ? { fencingEpoch: existing.fencingEpoch } : {}),
        ...(existing.expiresAt !== undefined ? { expiresAt: existing.expiresAt } : {}),
        ...(existing.leaseExpiresAt !== undefined
          ? { leaseExpiresAt: existing.leaseExpiresAt }
          : {}),
        ...(pending && adminHoldToken !== undefined
          ? { pendingAdminHold: true, adminHoldToken }
          : {}),
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(updated, null, 2)}\n`)
      return updated
    })
  }

  /**
   * Releases a character lock matching `ownerToken`. If `pendingAdminHold` is armed on a game
   * lock, transitions in-place to `admin_maintenance` owned exclusively by `adminHoldToken`
   * (never falling back to `existing.lockToken`, bumping `fencingEpoch`, clearing hold/lease
   * metadata, returning `false`).
   */
  async releaseCharLock(charName: string, ownerToken: string): Promise<boolean> {
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusiveOrdered([`char:${safeKey}`, `lock:${safeKey}`], async () => {
      const existing = await this.readLockFile(filePath)
      if (existing === null) return false
      if (existing.lockToken !== ownerToken) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot release lock for "${charName}": token mismatch`,
          409,
        )
      }
      if (existing.pendingAdminHold === true && existing.state !== 'admin_maintenance') {
        if (
          typeof existing.adminHoldToken !== 'string' ||
          existing.adminHoldToken.trim().length === 0 ||
          existing.adminHoldToken === existing.lockToken
        ) {
          this.io.recordError()
          throw new RealmDomainError(
            'STORAGE_ERROR',
            `Cannot hand off lock for "${charName}": missing distinct adminHoldToken`,
            500,
          )
        }
        const nextEpoch = await this.io.bumpEpochWatermark(
          canonicalRealmKey(existing.charName),
          Math.max(existing.fencingEpoch ?? 0, await this.characters.readMetaEpochLocked(safeKey)),
        )
        const handedOff: CharacterLockInfo = {
          charName: existing.charName,
          accountName: existing.accountName,
          state: 'admin_maintenance',
          owner: 'admin_maintenance',
          bootId: existing.bootId,
          lockToken: existing.adminHoldToken,
          acquiredAt: existing.acquiredAt,
          fencingEpoch: nextEpoch,
        }
        await this.io.atomicWriteFile(filePath, `${JSON.stringify(handedOff, null, 2)}\n`)
        await this.characters.syncMetaEpochLocked(safeKey, nextEpoch)
        return false
      }
      await unlink(filePath).catch((err: unknown) => {
        if (getErrCode(err) !== 'ENOENT') throw err
      })
      await bestEffortFsyncDir(this.io.locksDir)
      return true
    })
  }

  async renewCharLock(
    charName: string,
    ownerToken: string,
    newLeaseExpiresAt: number,
    expectedFencingEpoch?: number,
    nodeId?: string,
  ): Promise<CharacterLockInfo> {
    if (typeof newLeaseExpiresAt !== 'number' || !Number.isFinite(newLeaseExpiresAt)) {
      throw new RealmDomainError('BAD_REQUEST', 'newLeaseExpiresAt must be a finite number', 400)
    }
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusive(`lock:${safeKey}`, async () => {
      const existing = await this.readLockFile(filePath)
      if (existing === null) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot renew lock for "${charName}": lock not found`,
          409,
        )
      }
      if (existing.state === 'admin_maintenance' || existing.pendingAdminHold === true) {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Cannot renew lock for "${charName}": admin maintenance hold active`,
          409,
        )
      }
      if (existing.lockToken !== ownerToken) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot renew lock for "${charName}": token mismatch`,
          409,
        )
      }
      if (expectedFencingEpoch !== undefined && existing.fencingEpoch !== expectedFencingEpoch) {
        throw new RealmDomainError(
          'STALE_EPOCH',
          `Cannot renew lock for "${charName}": stale fencing epoch`,
          409,
        )
      }
      if (nodeId !== undefined && existing.nodeId !== nodeId) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot renew lock for "${charName}": node mismatch`,
          409,
        )
      }
      const updated: CharacterLockInfo = {
        ...existing,
        leaseExpiresAt: newLeaseExpiresAt,
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(updated, null, 2)}\n`)
      return updated
    })
  }

  async renewCharLocksBatch(
    items: readonly RenewCharLockBatchItem[],
  ): Promise<readonly RenewCharLockBatchResult[]> {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      if (typeof item.newLeaseExpiresAt !== 'number' || !Number.isFinite(item.newLeaseExpiresAt)) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          `newLeaseExpiresAt must be a finite number (index ${i})`,
          400,
        )
      }
    }
    if (items.length === 0) return []

    const resolvedItems: Array<
      | { readonly valid: false; readonly item: RenewCharLockBatchItem }
      | {
          readonly valid: true
          readonly item: RenewCharLockBatchItem
          readonly safeKey: string
          readonly filePath: string
        }
    > = []
    const lockKeys: string[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      try {
        const { safeKey, filePath } = this.lockPath(item.charName)
        resolvedItems.push({ valid: true, item, safeKey, filePath })
        lockKeys.push(`lock:${safeKey}`)
      } catch (err) {
        if (err instanceof RealmDomainError) {
          resolvedItems.push({ valid: false, item })
        } else {
          throw err
        }
      }
    }

    return this.io.mutex.runExclusiveOrdered(lockKeys, async () => {
      const results: RenewCharLockBatchResult[] = []
      for (let i = 0; i < resolvedItems.length; i++) {
        const entry = resolvedItems[i]!
        if (!entry.valid) {
          results.push({ charName: entry.item.charName, ok: false, code: 'LOCK_MISSING' })
          continue
        }
        const { item, filePath } = entry
        const existing = await this.readLockFile(filePath)
        if (existing === null) {
          results.push({ charName: item.charName, ok: false, code: 'LOCK_MISSING' })
          continue
        }
        if (existing.state === 'admin_maintenance' || existing.pendingAdminHold === true) {
          results.push({
            charName: item.charName,
            ok: false,
            code: 'ADMIN_HOLD',
            ...(existing.fencingEpoch !== undefined ? { fencingEpoch: existing.fencingEpoch } : {}),
            ...(existing.leaseExpiresAt !== undefined
              ? { leaseExpiresAt: existing.leaseExpiresAt }
              : {}),
          })
          continue
        }
        if (existing.lockToken !== item.lockToken) {
          results.push({
            charName: item.charName,
            ok: false,
            code: 'LOCK_TOKEN_MISMATCH',
            ...(existing.fencingEpoch !== undefined ? { fencingEpoch: existing.fencingEpoch } : {}),
          })
          continue
        }
        if (item.fencingEpoch !== undefined && existing.fencingEpoch !== item.fencingEpoch) {
          results.push({
            charName: item.charName,
            ok: false,
            code: 'STALE_EPOCH',
            ...(existing.fencingEpoch !== undefined ? { fencingEpoch: existing.fencingEpoch } : {}),
          })
          continue
        }
        if (item.nodeId !== undefined && existing.nodeId !== item.nodeId) {
          results.push({
            charName: item.charName,
            ok: false,
            code: 'NODE_MISMATCH',
            ...(existing.fencingEpoch !== undefined ? { fencingEpoch: existing.fencingEpoch } : {}),
          })
          continue
        }
        const updated: CharacterLockInfo = {
          ...existing,
          leaseExpiresAt: item.newLeaseExpiresAt,
        }
        await this.io.atomicWriteFile(filePath, `${JSON.stringify(updated, null, 2)}\n`)
        results.push({
          charName: item.charName,
          ok: true,
          ...(existing.fencingEpoch !== undefined ? { fencingEpoch: existing.fencingEpoch } : {}),
          leaseExpiresAt: item.newLeaseExpiresAt,
        })
      }
      return results
    })
  }

  /**
   * Reclaims expired or dead-node locks with strict `AND` semantics and in-place
   * `pendingAdminHold` -> `admin_maintenance` handoff (Audit C4 parity with `SqliteRealmStorage`).
   */
  async forceReclaimExpiredOrNodeLocks(
    filter: ReclaimLocksFilter,
  ): Promise<readonly ReclaimedLockEntry[]> {
    if (typeof filter.nowMs !== 'number' || !Number.isFinite(filter.nowMs)) {
      throw new RangeError('forceReclaimExpiredOrNodeLocks requires a finite nowMs')
    }
    const hasNode = filter.nodeId !== undefined
    const hasExpired = filter.expiredBeforeMs !== undefined
    const ignoreLease = filter.ignoreLeaseExpiry === true

    if (!hasNode && !hasExpired) {
      throw new RangeError(
        'forceReclaimExpiredOrNodeLocks requires expiredBeforeMs or (nodeId with ignoreLeaseExpiry: true)',
      )
    }
    if (hasNode && !hasExpired && !ignoreLease) {
      throw new RangeError(
        'forceReclaimExpiredOrNodeLocks with nodeId without expiredBeforeMs requires explicit ignoreLeaseExpiry: true',
      )
    }
    if (hasExpired && (typeof filter.expiredBeforeMs !== 'number' || !Number.isFinite(filter.expiredBeforeMs))) {
      throw new RangeError('forceReclaimExpiredOrNodeLocks expiredBeforeMs must be finite')
    }

    let entries: string[]
    try {
      entries = await readdir(this.io.locksDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }

    const reclaimed: ReclaimedLockEntry[] = []
    let unlinkedAny = false

    for (const name of entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!name.endsWith('.lock.json') || TEMP_FILE_RE.test(name)) continue
      const full = resolveInsideDir(this.io.locksDir, name)
      const st = await lstat(full).catch(() => null)
      if (st === null || st.isSymbolicLink() || !st.isFile()) continue

      const stem = name.slice(0, -'.lock.json'.length)
      const stemInfo = validateSafeKeyFromStem(stem)

      const entry = await this.io.mutex.runExclusiveOrdered(
        [`char:${stemInfo.safeKey}`, `lock:${stemInfo.safeKey}`],
        async (): Promise<ReclaimedLockEntry | null> => {
          let existing: CharacterLockInfo | null
          try {
            existing = await this.readLockFile(full)
          } catch (err) {
            if (err instanceof RealmDomainError) {
              // readLockFile already recorded the error; leave corrupt lock intact for recovery.
              return null
            }
            throw err
          }
          if (existing === null || existing.state === 'admin_maintenance') {
            return null
          }
          if (hasNode && existing.nodeId !== filter.nodeId) {
            return null
          }
          if (!(hasNode && ignoreLease)) {
            if (
              typeof existing.leaseExpiresAt !== 'number' ||
              existing.leaseExpiresAt > filter.expiredBeforeMs!
            ) {
              return null
            }
          }

          const previousEpoch = existing.fencingEpoch ?? 0
          const metaEpoch = await this.characters.readMetaEpochLocked(stemInfo.safeKey)
          const newEpoch = await this.io.bumpEpochWatermark(
            canonicalRealmKey(existing.charName),
            Math.max(previousEpoch, metaEpoch),
          )
          await this.characters.syncMetaEpochLocked(stemInfo.safeKey, newEpoch)

          const canHandOff =
            existing.pendingAdminHold === true &&
            typeof existing.adminHoldToken === 'string' &&
            existing.adminHoldToken.trim().length > 0 &&
            existing.adminHoldToken !== existing.lockToken

          if (canHandOff) {
            const handedOff: CharacterLockInfo = {
              charName: existing.charName,
              accountName: existing.accountName,
              state: 'admin_maintenance',
              owner: 'admin_maintenance',
              bootId: existing.bootId,
              lockToken: existing.adminHoldToken!,
              acquiredAt: existing.acquiredAt,
              fencingEpoch: newEpoch,
            }
            await this.io.atomicWriteFile(full, `${JSON.stringify(handedOff, null, 2)}\n`)
            return {
              charName: existing.charName,
              accountName: existing.accountName,
              lockToken: existing.lockToken,
              ...(existing.nodeId !== undefined ? { nodeId: existing.nodeId } : {}),
              ...(existing.gameId !== undefined ? { gameId: existing.gameId } : {}),
              previousEpoch,
              newEpoch,
              handedOffToAdmin: true,
              adminHoldToken: existing.adminHoldToken!,
            }
          }

          await unlink(full).catch((err: unknown) => {
            if (getErrCode(err) !== 'ENOENT') throw err
          })
          unlinkedAny = true
          return {
            charName: existing.charName,
            accountName: existing.accountName,
            lockToken: existing.lockToken,
            ...(existing.nodeId !== undefined ? { nodeId: existing.nodeId } : {}),
            ...(existing.gameId !== undefined ? { gameId: existing.gameId } : {}),
            previousEpoch,
            newEpoch,
            handedOffToAdmin: false,
          }
        },
      )

      if (entry !== null) {
        reclaimed.push(entry)
      }
    }

    if (unlinkedAny) {
      await bestEffortFsyncDir(this.io.locksDir)
    }
    reclaimed.sort((a, b) => {
      const ak = canonicalRealmKey(a.charName)
      const bk = canonicalRealmKey(b.charName)
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    return reclaimed
  }

  async listLocks(): Promise<readonly CharacterLockInfo[]> {
    let entries: string[]
    try {
      entries = await readdir(this.io.locksDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }
    const out: CharacterLockInfo[] = []
    for (const name of entries) {
      if (!name.endsWith('.lock.json') || TEMP_FILE_RE.test(name)) continue
      const full = resolveInsideDir(this.io.locksDir, name)
      const st = await lstat(full).catch(() => null)
      if (st === null || st.isSymbolicLink() || !st.isFile()) continue
      const info = await this.readLockFile(full)
      if (info !== null) out.push(info)
    }
    out.sort((a, b) => {
      const ak = a.charName.toLowerCase()
      const bk = b.charName.toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    return out
  }

  /**
   * Startup crash recovery: removes locks belonging to any `bootId !== currentProcessBootId`
   * (and non-active orphan `*.tmp.*` files), acquires ordered `['char:<safeKey>', 'lock:<safeKey>']`
   * mutexes, derives `safeKey` directly from the lock stem (never double-encoding `%xx`), verifies
   * live `.d2s` integrity (tolerating corrupt lock/meta JSON), and restores the latest valid backup
   * automatically when a live `.d2s` is corrupt.
   */
  async recoverStaleLocks(currentProcessBootId: string): Promise<readonly StaleLockRecoveryEntry[]> {
    await this.io.cleanOrphanTempFiles()
    let entries: string[]
    try {
      entries = await readdir(this.io.locksDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }
    const recovered: StaleLockRecoveryEntry[] = []
    const nowMs = Date.now()
    let unlinkedAny = false

    for (const name of entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!name.endsWith('.lock.json') || TEMP_FILE_RE.test(name)) continue
      const full = resolveInsideDir(this.io.locksDir, name)
      const entryStat = await lstat(full).catch(() => null)
      if (entryStat === null || entryStat.isSymbolicLink() || !entryStat.isFile()) continue

      const stem = name.slice(0, -'.lock.json'.length)
      const stemInfo = validateSafeKeyFromStem(stem)

      const recEntry = await this.io.mutex.runExclusiveOrdered(
        [`char:${stemInfo.safeKey}`, `lock:${stemInfo.safeKey}`],
        async (): Promise<StaleLockRecoveryEntry | null> => {
          let rawText: string
          try {
            rawText = await readFile(full, 'utf8')
          } catch (err) {
            if (getErrCode(err) === 'ENOENT') return null
            this.io.recordError()
            rawText = ''
          }

          let parsedObj: Record<string, unknown> | null = null
          try {
            const candidate: unknown = JSON.parse(rawText)
            if (isPlainObject(candidate)) {
              parsedObj = candidate
            }
          } catch {
            parsedObj = null
          }

          const hasValidBoot = parsedObj !== null && typeof parsedObj.bootId === 'string'
          const hasValidState = parsedObj !== null && isValidLockState(parsedObj.state)
          if (hasValidBoot && hasValidState && parsedObj!.bootId === currentProcessBootId) {
            return null
          }

          // Only trust `parsedObj.charName` when it re-encodes back to this lock's stem.
          let charName = stemInfo.displayName
          if (parsedObj !== null && typeof parsedObj.charName === 'string') {
            try {
              if (encodeSafeStorageKey(canonicalRealmKey(parsedObj.charName)) === stemInfo.safeKey) {
                charName = parsedObj.charName
              }
            } catch {
              // Ignore malformed charName; fall back to decoded stem.
            }
          }

          const oldBootId = hasValidBoot ? (parsedObj!.bootId as string) : '<corrupt-lock>'
          const state: RealmCharLockState = hasValidState
            ? (parsedObj!.state as RealmCharLockState)
            : 'ingame'
          const acquiredAt =
            parsedObj !== null &&
            typeof parsedObj.acquiredAt === 'number' &&
            Number.isFinite(parsedObj.acquiredAt)
              ? parsedObj.acquiredAt
              : 0
          const gameId =
            parsedObj !== null &&
            typeof parsedObj.gameId === 'number' &&
            Number.isFinite(parsedObj.gameId)
              ? parsedObj.gameId
              : undefined

          const prevLockEpoch =
            parsedObj !== null &&
            typeof parsedObj.fencingEpoch === 'number' &&
            Number.isSafeInteger(parsedObj.fencingEpoch) &&
            parsedObj.fencingEpoch >= 0
              ? parsedObj.fencingEpoch
              : 0

          let integrity: { readonly d2sValid: boolean; readonly restoredBackupId?: string | undefined } = {
            d2sValid: false,
          }
          if (stemInfo.valid) {
            try {
              integrity = await this.characters.verifyOrRestoreLatestBackupBySafeKey(
                stemInfo.safeKey,
                charName,
                nowMs,
              )
            } catch {
              this.io.recordError()
              integrity = { d2sValid: false }
            }
            try {
              const metaEpoch = await this.characters.readMetaEpochLocked(stemInfo.safeKey)
              const nextEpoch = await this.io.bumpEpochWatermark(
                canonicalRealmKey(charName),
                Math.max(prevLockEpoch, metaEpoch),
              )
              await this.characters.syncMetaEpochLocked(stemInfo.safeKey, nextEpoch)
            } catch {
              // Best-effort epoch bump during recovery must not abort lock cleanup.
            }
          }

          try {
            await unlink(full)
            unlinkedAny = true
          } catch (err) {
            if (getErrCode(err) !== 'ENOENT') {
              this.io.recordError()
            }
          }

          const warning = integrity.d2sValid
            ? `Recovered stale ${state} lock for "${charName}" (oldBootId=${oldBootId})`
            : integrity.restoredBackupId !== undefined
              ? `Recovered stale ${state} lock for "${charName}" (oldBootId=${oldBootId}) and restored backup ${integrity.restoredBackupId}`
              : `Recovered stale ${state} lock for "${charName}" (oldBootId=${oldBootId}); live .d2s corrupt with no valid backup`

          return {
            charName,
            oldBootId,
            state,
            ...(gameId !== undefined ? { gameId } : {}),
            acquiredAt,
            d2sValid: integrity.d2sValid,
            ...(integrity.restoredBackupId !== undefined
              ? { restoredBackupId: integrity.restoredBackupId }
              : {}),
            warning,
          }
        },
      )

      if (recEntry !== null) {
        recovered.push(recEntry)
        if (this.io.onRecoveryWarning !== undefined) {
          this.io.onRecoveryWarning(recEntry)
        }
      }
    }

    if (unlinkedAny) {
      await bestEffortFsyncDir(this.io.locksDir)
    }
    return recovered
  }
}

// ─── FileLadderStore ─────────────────────────────────────────────────────────

interface LadderSnapshotFile {
  readonly schemaVersion: number
  readonly entries: readonly RealmLadderStoredEntry[]
}

export class FileLadderStore implements LadderStore {
  private readonly io: StorageIoContext
  private readonly filePath: string

  constructor(io: StorageIoContext) {
    this.io = io
    this.filePath = resolveInsideDir(io.ladderDir, 'ladder.json')
  }

  private async readSnapshot(): Promise<RealmLadderStoredEntry[]> {
    try {
      const exists = await assertNotSymlinkIfExists(this.filePath, 'ladder snapshot')
      if (!exists) return []
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = parseJsonObject<LadderSnapshotFile>(raw, 'ladder snapshot')
      return Array.isArray(parsed.entries) ? [...parsed.entries] : []
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return []
      this.io.recordError()
      throw err
    }
  }

  private async writeSnapshot(entries: readonly RealmLadderStoredEntry[]): Promise<void> {
    const sorted = [...entries].sort(compareLadderStoredEntries)
    const payload: LadderSnapshotFile = {
      schemaVersion: STORAGE_SCHEMA_VERSION,
      entries: sorted,
    }
    await this.io.atomicWriteFile(this.filePath, `${JSON.stringify(payload, null, 2)}\n`)
  }

  async upsertEntry(entry: RealmLadderStoredEntry): Promise<void> {
    const normalized: RealmLadderStoredEntry = {
      ...entry,
      experience: entry.experience >>> 0,
    }
    await this.io.mutex.runExclusive('ladder:global', async () => {
      const entries = await this.readSnapshot()
      const targetName = normalized.name.trim().toLowerCase()
      const idx = entries.findIndex(
        (e) => e.mode === normalized.mode && e.name.trim().toLowerCase() === targetName,
      )
      if (idx >= 0) {
        entries[idx] = normalized
      } else {
        entries.push(normalized)
      }
      await this.writeSnapshot(entries)
    })
  }

  async removeEntry(charName: string, mode?: RealmLadderMode): Promise<number> {
    const targetName = charName.trim().toLowerCase()
    return this.io.mutex.runExclusive('ladder:global', async () => {
      const entries = await this.readSnapshot()
      const kept = entries.filter((e) => {
        if (e.name.trim().toLowerCase() !== targetName) return true
        if (mode !== undefined && e.mode !== mode) return true
        return false
      })
      const removed = entries.length - kept.length
      if (removed > 0) {
        await this.writeSnapshot(kept)
      }
      return removed
    })
  }

  async query(filter: RealmLadderQuery): Promise<RealmLadderQueryResult> {
    const entries = await this.readSnapshot()
    return queryLadderEntries(entries, filter)
  }

  async replaceAll(entries: readonly RealmLadderStoredEntry[]): Promise<void> {
    await this.io.mutex.runExclusive('ladder:global', async () => {
      const dedup = new Map<string, RealmLadderStoredEntry>()
      for (const entry of entries) {
        const normalized: RealmLadderStoredEntry = {
          ...entry,
          experience: entry.experience >>> 0,
        }
        dedup.set(`${normalized.mode}:${normalized.name.trim().toLowerCase()}`, normalized)
      }
      await this.writeSnapshot(Array.from(dedup.values()))
    })
  }

  async getAll(): Promise<readonly RealmLadderStoredEntry[]> {
    const entries = await this.readSnapshot()
    return entries.sort(compareLadderStoredEntries)
  }
}

// ─── FileSessionStore ────────────────────────────────────────────────────────

interface ShardedSessionRecordFile {
  readonly schemaVersion: typeof SESSION_RECORD_SCHEMA_VERSION
  readonly token: string
  readonly accountName: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly lastSeenAt: number
  readonly selectedCharName?: string | undefined
}

function normalizeSessionRecord(raw: unknown): RealmSessionRecord | null {
  if (!isPlainObject(raw)) return null
  const token = raw.token
  const accountName = raw.accountName
  const createdAt = raw.createdAt
  const expiresAt = raw.expiresAt
  const lastSeenAt = raw.lastSeenAt
  const selectedCharName = raw.selectedCharName
  if (typeof token !== 'string' || token.length === 0) return null
  if (typeof accountName !== 'string' || accountName.trim().length === 0) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
  if (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt)) return null
  if (
    selectedCharName !== undefined &&
    (typeof selectedCharName !== 'string' || selectedCharName.length === 0)
  ) {
    return null
  }
  return {
    token,
    accountName,
    createdAt,
    expiresAt,
    lastSeenAt,
    ...(selectedCharName !== undefined ? { selectedCharName } : {}),
  }
}

function isSessionExpiredAt(expiresAt: number, nowMs: number): boolean {
  if (!Number.isFinite(expiresAt)) return true
  return !Number.isNaN(nowMs) && nowMs >= expiresAt
}

async function runBoundedPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return
  let nextIdx = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  const workers: Promise<void>[] = []
  for (let w = 0; w < workerCount; w++) {
    workers.push(
      (async () => {
        while (true) {
          const idx = nextIdx++
          if (idx >= items.length) return
          await worker(items[idx]!)
        }
      })(),
    )
  }
  await Promise.all(workers)
}

export class FileSessionStore implements SessionStore {
  private readonly io: StorageIoContext
  private readonly legacyFilePath: string
  private readonly byHash = new Map<string, RealmSessionRecord>()
  private readonly hashesByAccount = new Map<string, Set<string>>()
  private hydrated = false
  private hydratePromise: Promise<number> | null = null

  constructor(io: StorageIoContext) {
    this.io = io
    this.legacyFilePath = resolveInsideDir(io.sessionsDir, 'sessions.json')
  }

  private sessionPathByHash(hash: string): {
    readonly shardDir: string
    readonly filePath: string
  } {
    const shard = hash.slice(0, 2)
    const shardDir = resolveInsideDir(this.io.sessionsDir, shard)
    const filePath = resolveInsideDir(shardDir, `${hash}.json`)
    return { shardDir, filePath }
  }

  private async assertNotSymlinkDirIfExists(dirPath: string, label: string): Promise<void> {
    let st: Awaited<ReturnType<typeof lstat>>
    try {
      st = await lstat(dirPath)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return
      this.io.recordError()
      throw err
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      this.io.recordError()
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Unexpected non-directory or symlink for ${label}`,
        500,
      )
    }
  }

  private indexAdd(
    byHash: Map<string, RealmSessionRecord>,
    hashesByAccount: Map<string, Set<string>>,
    hash: string,
    record: RealmSessionRecord,
  ): void {
    const prev = byHash.get(hash)
    const nextAcctKey = canonicalRealmKey(record.accountName)
    if (prev !== undefined) {
      const prevAcctKey = canonicalRealmKey(prev.accountName)
      if (prevAcctKey !== nextAcctKey) {
        const prevSet = hashesByAccount.get(prevAcctKey)
        if (prevSet !== undefined) {
          prevSet.delete(hash)
          if (prevSet.size === 0) {
            hashesByAccount.delete(prevAcctKey)
          }
        }
      }
    }
    byHash.set(hash, record)
    let set = hashesByAccount.get(nextAcctKey)
    if (set === undefined) {
      set = new Set<string>()
      hashesByAccount.set(nextAcctKey, set)
    }
    set.add(hash)
  }

  private indexRemove(hash: string): void {
    const prev = this.byHash.get(hash)
    if (prev === undefined) return
    this.byHash.delete(hash)
    const acctKey = canonicalRealmKey(prev.accountName)
    const set = this.hashesByAccount.get(acctKey)
    if (set !== undefined) {
      set.delete(hash)
      if (set.size === 0) {
        this.hashesByAccount.delete(acctKey)
      }
    }
  }

  private commitHydratedIndex(
    nextByHash: ReadonlyMap<string, RealmSessionRecord>,
    nextHashesByAccount: ReadonlyMap<string, Set<string>>,
  ): void {
    this.byHash.clear()
    for (const [hash, rec] of nextByHash.entries()) {
      this.byHash.set(hash, rec)
    }
    this.hashesByAccount.clear()
    for (const [acctKey, hashes] of nextHashesByAccount.entries()) {
      this.hashesByAccount.set(acctKey, hashes)
    }
    this.hydrated = true
  }

  /**
   * Eagerly hydrates sharded session files (`sessions/<xx>/<sha256>.json`) and performs
   * crash-safe, idempotent migration from any legacy `sessions/sessions.json`.
   * Returns the count of live legacy sessions migrated on this call.
   */
  init(): Promise<number> {
    return this.ensureHydrated()
  }

  private ensureHydrated(): Promise<number> {
    if (this.hydrated) return Promise.resolve(0)
    if (this.hydratePromise !== null) return this.hydratePromise
    const promise = this.io.mutex
      .runExclusive('sessions:init', async () => {
        if (this.hydrated) return 0
        return this.hydrateFromDisk()
      })
      .finally(() => {
        if (this.hydratePromise === promise) {
          this.hydratePromise = null
        }
      })
    this.hydratePromise = promise
    return promise
  }

  private async hydrateFromDisk(): Promise<number> {
    const nextByHash = new Map<string, RealmSessionRecord>()
    const nextHashesByAccount = new Map<string, Set<string>>()

    // Step 1: Load all valid 256-way prefix-sharded session files (`<sessionsDir>/<xx>/<hash>.json`).
    await this.assertNotSymlinkDirIfExists(this.io.sessionsDir, 'sessions directory')
    let topEntries: string[]
    try {
      topEntries = await readdir(this.io.sessionsDir)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') {
        this.commitHydratedIndex(nextByHash, nextHashesByAccount)
        return 0
      }
      this.io.recordError()
      throw err
    }

    const dirtyShards = new Set<string>()
    try {
      for (const shardName of topEntries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (!SESSION_SHARD_DIR_RE.test(shardName)) continue
        const shardDir = resolveInsideDir(this.io.sessionsDir, shardName)
        let shardStat: Awaited<ReturnType<typeof lstat>>
        try {
          shardStat = await lstat(shardDir)
        } catch (err) {
          if (getErrCode(err) !== 'ENOENT') {
            this.io.recordError()
          }
          continue
        }
        if (shardStat.isSymbolicLink() || !shardStat.isDirectory()) {
          this.io.recordError()
          continue
        }

        let shardFiles: string[]
        try {
          shardFiles = await readdir(shardDir)
        } catch (err) {
          if (getErrCode(err) !== 'ENOENT') {
            this.io.recordError()
          }
          continue
        }

        for (const fileName of shardFiles) {
          if (TEMP_FILE_RE.test(fileName)) continue
          if (!SESSION_FILE_RE.test(fileName)) continue
          const filePath = resolveInsideDir(shardDir, fileName)

          let fileStat: Awaited<ReturnType<typeof lstat>>
          try {
            fileStat = await lstat(filePath)
          } catch (err) {
            if (getErrCode(err) !== 'ENOENT') {
              this.io.recordError()
            }
            continue
          }
          if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
            this.io.recordError()
            continue
          }

          let rawText: string
          try {
            rawText = await readFile(filePath, 'utf8')
          } catch (err) {
            if (getErrCode(err) !== 'ENOENT') {
              this.io.recordError()
            }
            continue
          }

          const expectedHash = fileName.slice(0, -'.json'.length)
          let validRecord: RealmSessionRecord | null = null
          try {
            const parsed: unknown = JSON.parse(rawText)
            if (isPlainObject(parsed) && parsed.schemaVersion === SESSION_RECORD_SCHEMA_VERSION) {
              const normalized = normalizeSessionRecord(parsed)
              if (
                normalized !== null &&
                expectedHash.slice(0, 2) === shardName &&
                hashSessionToken(normalized.token) === expectedHash
              ) {
                validRecord = normalized
              }
            }
          } catch {
            validRecord = null
          }

          if (validRecord === null) {
            this.io.recordError()
            try {
              await unlink(filePath)
              dirtyShards.add(shardDir)
            } catch {
              // Best-effort cleanup of corrupt regular session file.
            }
            continue
          }

          this.indexAdd(nextByHash, nextHashesByAccount, expectedHash, validRecord)
        }
      }
    } finally {
      for (const shardDir of dirtyShards) {
        await bestEffortFsyncDir(shardDir)
      }
    }

    // Step 2: Crash-safe, idempotent migration from legacy `<sessionsDir>/sessions.json`.
    const preExistingSharded = new Set<string>(nextByHash.keys())
    let legacyStat: Awaited<ReturnType<typeof lstat>>
    try {
      legacyStat = await lstat(this.legacyFilePath)
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') {
        this.commitHydratedIndex(nextByHash, nextHashesByAccount)
        return 0
      }
      this.io.recordError()
      throw err
    }

    if (legacyStat.isSymbolicLink() || !legacyStat.isFile()) {
      this.io.recordError()
      this.commitHydratedIndex(nextByHash, nextHashesByAccount)
      return 0
    }

    let rawLegacy: string
    try {
      rawLegacy = await readFile(this.legacyFilePath, 'utf8')
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') {
        this.commitHydratedIndex(nextByHash, nextHashesByAccount)
        return 0
      }
      this.io.recordError()
      throw err
    }

    let parsedLegacy: unknown
    let legacyParseFailed = false
    try {
      parsedLegacy = JSON.parse(rawLegacy)
    } catch {
      legacyParseFailed = true
    }

    if (
      legacyParseFailed ||
      !isPlainObject(parsedLegacy) ||
      !Array.isArray(parsedLegacy.sessions)
    ) {
      this.io.recordError()
      let unlinkedCorrupt = false
      try {
        await unlink(this.legacyFilePath)
        unlinkedCorrupt = true
      } catch (err) {
        if (getErrCode(err) !== 'ENOENT') {
          this.io.recordError()
        }
      }
      if (unlinkedCorrupt) {
        await bestEffortFsyncDir(this.io.sessionsDir)
      }
      this.commitHydratedIndex(nextByHash, nextHashesByAccount)
      return 0
    }

    // Preserve legacy last-wins duplicate semantics before filtering expired entries.
    const migrationNowMs = this.io.clock.nowMs()
    const legacyByHash = new Map<string, RealmSessionRecord>()
    for (const rawEntry of parsedLegacy.sessions) {
      const normalized = normalizeSessionRecord(rawEntry)
      if (normalized === null) {
        this.io.recordError()
        continue
      }
      legacyByHash.set(hashSessionToken(normalized.token), normalized)
    }

    let migrated = 0
    for (const [hash, rec] of legacyByHash.entries()) {
      if (preExistingSharded.has(hash)) {
        continue
      }
      if (isSessionExpiredAt(rec.expiresAt, migrationNowMs)) {
        continue
      }
      const { shardDir, filePath } = this.sessionPathByHash(hash)
      await this.assertNotSymlinkDirIfExists(this.io.sessionsDir, 'sessions directory')
      await this.assertNotSymlinkDirIfExists(shardDir, 'session shard directory')
      const payload: ShardedSessionRecordFile = {
        schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
        ...rec,
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`)
      this.indexAdd(nextByHash, nextHashesByAccount, hash, rec)
      migrated++
    }

    // Retire legacy sessions.json strictly AFTER all live legacy sessions are durably persisted.
    let unlinkedLegacy = false
    try {
      await unlink(this.legacyFilePath)
      unlinkedLegacy = true
    } catch (err) {
      if (getErrCode(err) !== 'ENOENT') {
        this.io.recordError()
        throw err
      }
    }
    if (unlinkedLegacy) {
      await bestEffortFsyncDir(this.io.sessionsDir)
    }

    this.commitHydratedIndex(nextByHash, nextHashesByAccount)
    return migrated
  }

  async get(token: string): Promise<RealmSessionRecord | null> {
    if (typeof token !== 'string' || token.length === 0) return null
    await this.ensureHydrated()
    const hash = hashSessionToken(token)
    const rec = this.byHash.get(hash)
    if (rec === undefined || !constantTimeStringEquals(rec.token, token)) {
      return null
    }
    return rec
  }

  async set(record: RealmSessionRecord): Promise<void> {
    const normalized = normalizeSessionRecord(record)
    if (normalized === null) {
      throw new RealmDomainError('BAD_REQUEST', 'Invalid session record', 400)
    }
    await this.ensureHydrated()
    const hash = hashSessionToken(normalized.token)
    const { shardDir, filePath } = this.sessionPathByHash(hash)
    await this.io.mutex.runExclusive(`session:${hash}`, async () => {
      await this.assertNotSymlinkDirIfExists(this.io.sessionsDir, 'sessions directory')
      await this.assertNotSymlinkDirIfExists(shardDir, 'session shard directory')
      const payload: ShardedSessionRecordFile = {
        schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
        ...normalized,
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`)
      this.indexAdd(this.byHash, this.hashesByAccount, hash, normalized)
    })
  }

  async delete(token: string): Promise<boolean> {
    if (typeof token !== 'string' || token.length === 0) return false
    await this.ensureHydrated()
    const hash = hashSessionToken(token)
    const { shardDir, filePath } = this.sessionPathByHash(hash)
    return this.io.mutex.runExclusive(`session:${hash}`, async () => {
      const existing = this.byHash.get(hash)
      if (existing === undefined || !constantTimeStringEquals(existing.token, token)) {
        return false
      }
      await this.assertNotSymlinkDirIfExists(this.io.sessionsDir, 'sessions directory')
      await this.assertNotSymlinkDirIfExists(shardDir, 'session shard directory')
      let unlinked = false
      try {
        await unlink(filePath)
        unlinked = true
      } catch (err) {
        if (getErrCode(err) !== 'ENOENT') {
          this.io.recordError()
          throw err
        }
      }
      if (unlinked) {
        await bestEffortFsyncDir(shardDir)
      }
      this.indexRemove(hash)
      return true
    })
  }

  async deleteAllForAccount(accountName: string): Promise<number> {
    await this.ensureHydrated()
    const acctKey = canonicalRealmKey(accountName)
    const candidateHashes = Array.from(this.hashesByAccount.get(acctKey) ?? [])
    if (candidateHashes.length === 0) return 0

    const touchedShards = new Set<string>()
    let removed = 0
    let firstError: unknown = undefined

    try {
      await runBoundedPool(candidateHashes, SESSION_BATCH_DELETE_CONCURRENCY, async (hash) => {
        const { shardDir, filePath } = this.sessionPathByHash(hash)
        await this.io.mutex.runExclusive(`session:${hash}`, async () => {
          const cur = this.byHash.get(hash)
          if (cur === undefined || canonicalRealmKey(cur.accountName) !== acctKey) {
            return
          }
          try {
            await this.assertNotSymlinkDirIfExists(this.io.sessionsDir, 'sessions directory')
            await this.assertNotSymlinkDirIfExists(shardDir, 'session shard directory')
          } catch (err) {
            if (firstError === undefined) {
              firstError = err
            }
            return
          }
          try {
            await unlink(filePath)
            touchedShards.add(shardDir)
            this.indexRemove(hash)
            removed++
          } catch (err) {
            if (getErrCode(err) === 'ENOENT') {
              this.indexRemove(hash)
              removed++
            } else {
              this.io.recordError()
              if (firstError === undefined) {
                firstError = err
              }
            }
          }
        })
      })
    } finally {
      for (const shardDir of touchedShards) {
        await bestEffortFsyncDir(shardDir)
      }
    }

    if (firstError !== undefined) {
      throw firstError
    }
    return removed
  }

  async listByAccount(accountName: string): Promise<readonly RealmSessionRecord[]> {
    await this.ensureHydrated()
    const acctKey = canonicalRealmKey(accountName)
    const hashes = this.hashesByAccount.get(acctKey)
    if (hashes === undefined || hashes.size === 0) return []
    const out: RealmSessionRecord[] = []
    for (const hash of hashes) {
      const rec = this.byHash.get(hash)
      if (rec !== undefined && canonicalRealmKey(rec.accountName) === acctKey) {
        out.push(rec)
      }
    }
    return out
  }

  async pruneExpired(nowMs: number): Promise<number> {
    await this.ensureHydrated()
    const candidateHashes: string[] = []
    for (const [hash, rec] of this.byHash.entries()) {
      if (isSessionExpiredAt(rec.expiresAt, nowMs)) {
        candidateHashes.push(hash)
      }
    }
    if (candidateHashes.length === 0) return 0

    const touchedShards = new Set<string>()
    let removed = 0

    try {
      await runBoundedPool(candidateHashes, SESSION_BATCH_DELETE_CONCURRENCY, async (hash) => {
        const { shardDir, filePath } = this.sessionPathByHash(hash)
        await this.io.mutex.runExclusive(`session:${hash}`, async () => {
          const cur = this.byHash.get(hash)
          if (cur === undefined || !isSessionExpiredAt(cur.expiresAt, nowMs)) {
            return
          }
          try {
            await this.assertNotSymlinkDirIfExists(this.io.sessionsDir, 'sessions directory')
            await this.assertNotSymlinkDirIfExists(shardDir, 'session shard directory')
          } catch {
            // Already recorded via assertNotSymlinkDirIfExists; retain entry for future sweeps and never throw.
            return
          }
          try {
            await unlink(filePath)
            touchedShards.add(shardDir)
            this.indexRemove(hash)
            removed++
          } catch (err) {
            if (getErrCode(err) === 'ENOENT') {
              this.indexRemove(hash)
              removed++
            } else {
              // Retain in-memory entry so future maintenance sweeps retry deletion, and never throw.
              this.io.recordError()
            }
          }
        })
      })
    } finally {
      for (const shardDir of touchedShards) {
        await bestEffortFsyncDir(shardDir)
      }
    }

    return removed
  }
}

// ─── FileSocialStore ─────────────────────────────────────────────────────────

interface SocialRecordFile {
  readonly schemaVersion: typeof STORAGE_SCHEMA_VERSION
  readonly accountName: string
  readonly friends: readonly string[]
  readonly squelched: readonly string[]
  readonly updatedAt: number
}

function validateSocialRecordPayload(obj: Record<string, unknown>): RealmSocialRecord {
  if (
    obj.schemaVersion !== STORAGE_SCHEMA_VERSION ||
    typeof obj.accountName !== 'string' ||
    obj.accountName.trim().length === 0 ||
    !isNonEmptyStringArray(obj.friends) ||
    !isNonEmptyStringArray(obj.squelched) ||
    typeof obj.updatedAt !== 'number' ||
    !Number.isFinite(obj.updatedAt)
  ) {
    throw new RealmDomainError('STORAGE_ERROR', 'Malformed social record', 500)
  }
  return {
    accountName: obj.accountName,
    friends: [...obj.friends],
    squelched: [...obj.squelched],
    updatedAt: obj.updatedAt,
  }
}

export class FileSocialStore implements SocialStore {
  private readonly io: StorageIoContext

  constructor(io: StorageIoContext) {
    this.io = io
  }

  private socialPath(accountName: string): { readonly safeKey: string; readonly filePath: string } {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(accountName))
    return { safeKey, filePath: resolveInsideDir(this.io.socialDir, `${safeKey}.json`) }
  }

  withSocialLock<T>(accountName: string, fn: () => Promise<T>): Promise<T> {
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(accountName))
    return this.io.mutex.runExclusive(`social:${safeKey}`, fn)
  }

  private readSocialFile(filePath: string): Promise<RealmSocialRecord | null> {
    return readHardenedJsonRecord(
      this.io,
      this.io.socialDir,
      'social directory',
      filePath,
      'social record',
      MAX_SOCIAL_FILE_BYTES,
      validateSocialRecordPayload,
    )
  }

  async get(accountName: string): Promise<RealmSocialRecord | null> {
    const { filePath } = this.socialPath(accountName)
    return this.readSocialFile(filePath)
  }

  async save(record: RealmSocialRecord): Promise<RealmSocialRecord> {
    if (
      !isPlainObject(record) ||
      typeof record.accountName !== 'string' ||
      record.accountName.trim().length === 0 ||
      !isNonEmptyStringArray(record.friends) ||
      !isNonEmptyStringArray(record.squelched) ||
      typeof record.updatedAt !== 'number' ||
      !Number.isFinite(record.updatedAt)
    ) {
      throw new RealmDomainError('BAD_REQUEST', 'Invalid social record', 400)
    }
    const { safeKey, filePath } = this.socialPath(record.accountName)
    return this.io.mutex.runExclusive(`social:${safeKey}`, async () => {
      await assertSafeWriteTarget(
        this.io,
        this.io.socialDir,
        'social directory',
        filePath,
        'social record',
      )
      const normalized: RealmSocialRecord = {
        accountName: record.accountName,
        friends: [...record.friends],
        squelched: [...record.squelched],
        updatedAt: record.updatedAt,
      }
      const payload: SocialRecordFile = {
        schemaVersion: STORAGE_SCHEMA_VERSION,
        ...normalized,
      }
      const serialized = `${JSON.stringify(payload, null, 2)}\n`
      if (Buffer.byteLength(serialized, 'utf8') > MAX_SOCIAL_FILE_BYTES) {
        this.io.recordError()
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Oversized social record (exceeds ${MAX_SOCIAL_FILE_BYTES} bytes)`,
          500,
        )
      }
      await this.io.atomicWriteFile(filePath, serialized)
      return normalized
    })
  }

  async listAll(): Promise<readonly RealmSocialRecord[]> {
    try {
      await assertNotSymlinkDirIfExists(this.io.socialDir, 'social directory')
    } catch (err) {
      this.io.recordError()
      if (err instanceof RealmDomainError) throw err
      throw new RealmDomainError('STORAGE_ERROR', 'Unable to inspect social directory', 500)
    }

    let entries: string[]
    try {
      entries = await readdir(this.io.socialDir)
    } catch (err) {
      const code = getErrCode(err)
      if (code === 'ENOENT') return []
      this.io.recordError()
      if (isSymlinkOrNonRegularFsCode(code)) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'Unexpected non-directory or symlink for social directory',
          500,
        )
      }
      throw new RealmDomainError('STORAGE_ERROR', 'Unable to list social directory', 500)
    }

    const records: RealmSocialRecord[] = []
    for (const name of entries) {
      if (!name.endsWith('.json') || TEMP_FILE_RE.test(name)) continue
      const full = resolveInsideDir(this.io.socialDir, name)
      const rec = await this.readSocialFile(full)
      if (rec !== null) {
        records.push(rec)
      }
    }
    records.sort((a, b) => {
      const ak = a.accountName.toLowerCase()
      const bk = b.accountName.toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    return records
  }
}

// ─── FileMotdStore ───────────────────────────────────────────────────────────

interface MotdRecordFile {
  readonly schemaVersion: typeof STORAGE_SCHEMA_VERSION
  readonly text: string
  readonly updatedAt: number
  readonly updatedBy?: string | undefined
}

function validateMotdRecordPayload(obj: Record<string, unknown>): RealmMotdRecord {
  if (
    obj.schemaVersion !== STORAGE_SCHEMA_VERSION ||
    typeof obj.text !== 'string' ||
    typeof obj.updatedAt !== 'number' ||
    !Number.isFinite(obj.updatedAt) ||
    (obj.updatedBy !== undefined && typeof obj.updatedBy !== 'string')
  ) {
    throw new RealmDomainError('STORAGE_ERROR', 'Malformed MOTD record', 500)
  }
  return {
    text: obj.text,
    updatedAt: obj.updatedAt,
    ...(obj.updatedBy !== undefined ? { updatedBy: obj.updatedBy } : {}),
  }
}

export class FileMotdStore implements MotdStore {
  private readonly io: StorageIoContext
  private readonly filePath: string

  constructor(io: StorageIoContext) {
    this.io = io
    this.filePath = resolveInsideDir(io.metaDir, 'motd.json')
  }

  async get(): Promise<RealmMotdRecord | null> {
    return readHardenedJsonRecord(
      this.io,
      this.io.metaDir,
      'meta directory',
      this.filePath,
      'MOTD record',
      MAX_MOTD_FILE_BYTES,
      validateMotdRecordPayload,
    )
  }

  async set(record: RealmMotdRecord): Promise<RealmMotdRecord> {
    if (
      !isPlainObject(record) ||
      typeof record.text !== 'string' ||
      typeof record.updatedAt !== 'number' ||
      !Number.isFinite(record.updatedAt) ||
      (record.updatedBy !== undefined && typeof record.updatedBy !== 'string')
    ) {
      throw new RealmDomainError('BAD_REQUEST', 'Invalid MOTD record', 400)
    }
    return this.io.mutex.runExclusive('motd:global', async () => {
      await assertSafeWriteTarget(
        this.io,
        this.io.metaDir,
        'meta directory',
        this.filePath,
        'MOTD record',
      )
      const normalized: RealmMotdRecord = {
        text: record.text,
        updatedAt: record.updatedAt,
        ...(record.updatedBy !== undefined ? { updatedBy: record.updatedBy } : {}),
      }
      const payload: MotdRecordFile = {
        schemaVersion: STORAGE_SCHEMA_VERSION,
        ...normalized,
      }
      const serialized = `${JSON.stringify(payload, null, 2)}\n`
      if (Buffer.byteLength(serialized, 'utf8') > MAX_MOTD_FILE_BYTES) {
        this.io.recordError()
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Oversized MOTD record (exceeds ${MAX_MOTD_FILE_BYTES} bytes)`,
          500,
        )
      }
      await this.io.atomicWriteFile(this.filePath, serialized)
      return normalized
    })
  }
}

// ─── FileRealmStorage Root Container ─────────────────────────────────────────

export interface FileRealmStorageOptions {
  readonly dataDir: string
  readonly maxBackupsPerChar?: number | undefined
  readonly tables?: ItemDataTables | undefined
  readonly clock?: RealmClock | undefined
  readonly onRecoveryWarning?: ((entry: StaleLockRecoveryEntry) => void) | undefined
}

export interface FileRealmStorageInitOptions {
  /**
   * Whether to eagerly hydrate sharded session files (and migrate any legacy `sessions.json`)
   * during `init()`. Defaults to `true`. Pass `false` when sessions are non-persistent
   * (`persistSessions: false`) or during offline batch imports.
   */
  readonly hydrateSessions?: boolean | undefined
}

export interface FileRealmStorageInitResult {
  readonly bootId: string
  readonly cleanedTempFiles: number
  readonly recoveredLocks: readonly StaleLockRecoveryEntry[]
  readonly migratedLegacySessions: number
}

export class FileRealmStorage implements RealmStorage {
  readonly dataDir: string
  readonly accounts: FileAccountStore
  readonly characters: FileCharacterStore
  readonly locks: FileCharacterLockStore
  readonly ladder: FileLadderStore
  readonly sessions: FileSessionStore
  readonly social: FileSocialStore
  readonly motd: FileMotdStore
  readonly stats: RealmStorageStats
  private readonly io: StorageIoContext
  private storageErrorCount = 0

  constructor(options: FileRealmStorageOptions) {
    const rootDir = resolve(options.dataDir)
    this.dataDir = rootDir
    const metaDir = join(rootDir, 'meta')
    const accountsDir = join(rootDir, 'accounts')
    const charsDir = join(rootDir, 'chars')
    const backupsDir = join(rootDir, 'backups')
    const locksDir = join(rootDir, 'locks')
    const ladderDir = join(rootDir, 'ladder')
    const sessionsDir = join(rootDir, 'sessions')
    const socialDir = join(rootDir, 'social')
    const auditDir = join(rootDir, 'audit')

    const recordError = (): void => {
      this.storageErrorCount++
    }

    const writeTempFile = async (
      targetPath: string,
      data: Uint8Array | string,
    ): Promise<{ readonly tmpPath: string; readonly parent: string }> => {
      const parent = dirname(targetPath)
      await mkdir(parent, { recursive: true })
      const seq = ++globalTmpSeq
      const randHex = randomBytes(4).toString('hex')
      const tmpPath = `${targetPath}.tmp.${process.pid}.${seq}.${randHex}`
      activeTempPaths.add(tmpPath)
      let fh: Awaited<ReturnType<typeof open>> | null = null
      let created = false
      try {
        fh = await open(tmpPath, 'wx', 0o600)
        created = true
        if (typeof data === 'string') {
          await fh.writeFile(data, 'utf8')
        } else {
          await fh.writeFile(data)
        }
        await fh.sync()
        await fh.close()
        fh = null
        return { tmpPath, parent }
      } catch (err) {
        if (fh !== null) {
          await fh.close().catch(() => {})
        }
        if (created) {
          await unlink(tmpPath).catch(() => {})
        }
        activeTempPaths.delete(tmpPath)
        throw err
      }
    }

    const atomicWriteFile = async (targetPath: string, data: Uint8Array | string): Promise<void> => {
      const { tmpPath, parent } = await writeTempFile(targetPath, data).catch((err: unknown) => {
        recordError()
        throw err
      })
      try {
        await rename(tmpPath, targetPath)
        await bestEffortFsyncDir(parent)
      } catch (err) {
        recordError()
        await unlink(tmpPath).catch(() => {})
        throw err
      } finally {
        activeTempPaths.delete(tmpPath)
      }
    }

    /** Atomically writes a new file failing with `EEXIST` if `targetPath` already exists. */
    const atomicWriteExclusiveFile = async (targetPath: string, data: Uint8Array): Promise<void> => {
      const { tmpPath, parent } = await writeTempFile(targetPath, data).catch((err: unknown) => {
        recordError()
        throw err
      })
      try {
        await link(tmpPath, targetPath)
        await unlink(tmpPath).catch(() => {})
        await bestEffortFsyncDir(parent)
      } catch (err) {
        if (getErrCode(err) !== 'EEXIST') {
          recordError()
        }
        await unlink(tmpPath).catch(() => {})
        throw err
      } finally {
        activeTempPaths.delete(tmpPath)
      }
    }

    const cleanDirTemps = async (dirPath: string): Promise<number> => {
      const dirStat = await lstat(dirPath).catch(() => null)
      if (dirStat === null || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return 0
      let names: string[]
      try {
        names = await readdir(dirPath)
      } catch (err) {
        if (getErrCode(err) === 'ENOENT') return 0
        throw err
      }
      let removed = 0
      for (const name of names) {
        if (!TEMP_FILE_RE.test(name)) continue
        const full = resolveInsideDir(dirPath, name)
        if (activeTempPaths.has(full)) continue
        const st = await lstat(full).catch(() => null)
        if (st === null || st.isSymbolicLink() || !st.isFile()) continue
        try {
          await unlink(full)
          removed++
        } catch {
          // Only increment removed when unlink actually succeeded.
        }
      }
      if (removed > 0) {
        await bestEffortFsyncDir(dirPath)
      }
      return removed
    }

    const cleanOrphanTempFiles = async (): Promise<number> => {
      let removed = 0
      for (const d of [
        metaDir,
        accountsDir,
        charsDir,
        locksDir,
        ladderDir,
        sessionsDir,
        socialDir,
        auditDir,
      ]) {
        removed += await cleanDirTemps(d)
      }
      const backupsStat = await lstat(backupsDir).catch(() => null)
      if (backupsStat !== null && !backupsStat.isSymbolicLink() && backupsStat.isDirectory()) {
        const backupSubdirs = await readdir(backupsDir).catch(() => [] as string[])
        for (const sub of backupSubdirs) {
          const fullSub = resolveInsideDir(backupsDir, sub)
          if (activeTempPaths.has(fullSub)) continue
          const st = await lstat(fullSub).catch(() => null)
          if (st === null || st.isSymbolicLink()) continue
          if (TEMP_FILE_RE.test(sub) && st.isFile()) {
            try {
              await unlink(fullSub)
              removed++
            } catch {
              // ignore
            }
          } else if (st.isDirectory()) {
            removed += await cleanDirTemps(fullSub)
          }
        }
      }
      const sessionsStat = await lstat(sessionsDir).catch(() => null)
      if (sessionsStat !== null && !sessionsStat.isSymbolicLink() && sessionsStat.isDirectory()) {
        const sessionSubdirs = await readdir(sessionsDir).catch(() => [] as string[])
        for (const sub of sessionSubdirs) {
          if (!SESSION_SHARD_DIR_RE.test(sub)) continue
          const fullSub = resolveInsideDir(sessionsDir, sub)
          const st = await lstat(fullSub).catch(() => null)
          if (st === null || st.isSymbolicLink() || !st.isDirectory()) continue
          removed += await cleanDirTemps(fullSub)
        }
      }
      return removed
    }

    const mutex = new KeyedAsyncMutex()
    const epochWatermarksPath = resolveInsideDir(metaDir, 'char-epochs.json')
    let epochCache: {
      readonly exists: boolean
      readonly mtimeMs: number
      readonly ctimeMs: number
      readonly size: number
      readonly ino: number
      readonly map: ReadonlyMap<string, number>
    } | null = null

    const readEpochMapFromDisk = async (): Promise<ReadonlyMap<string, number>> => {
      try {
        const metaExists = await assertNotSymlinkDirIfExists(metaDir, 'meta directory')
        if (!metaExists) {
          const empty = new Map<string, number>()
          epochCache = { exists: false, mtimeMs: 0, ctimeMs: 0, size: 0, ino: 0, map: empty }
          return empty
        }
      } catch (err) {
        epochCache = null
        recordError()
        throw err
      }

      let st: Awaited<ReturnType<typeof lstat>>
      try {
        st = await lstat(epochWatermarksPath)
      } catch (err) {
        if (getErrCode(err) === 'ENOENT') {
          const empty = new Map<string, number>()
          epochCache = { exists: false, mtimeMs: 0, ctimeMs: 0, size: 0, ino: 0, map: empty }
          return empty
        }
        epochCache = null
        recordError()
        throw err
      }

      if (st.isSymbolicLink() || !st.isFile()) {
        epochCache = null
        recordError()
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'Unexpected non-regular file or symlink for epoch watermarks',
          500,
        )
      }

      const cached = epochCache
      if (
        cached !== null &&
        cached.exists &&
        cached.mtimeMs === st.mtimeMs &&
        cached.ctimeMs === st.ctimeMs &&
        cached.size === st.size &&
        cached.ino === st.ino
      ) {
        return cached.map
      }

      try {
        const raw = await readFile(epochWatermarksPath, 'utf8')
        const parsed = parseJsonObject<Record<string, unknown>>(raw, 'epoch watermarks')
        if (
          (parsed.schemaVersion !== undefined && parsed.schemaVersion !== STORAGE_SCHEMA_VERSION) ||
          !isPlainObject(parsed.epochs)
        ) {
          throw new RealmDomainError('STORAGE_ERROR', 'Malformed epoch watermarks record', 500)
        }
        const map = new Map<string, number>()
        for (const [k, v] of Object.entries(parsed.epochs)) {
          if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
            throw new RealmDomainError('STORAGE_ERROR', 'Malformed epoch watermark value', 500)
          }
          map.set(k, v)
        }
        epochCache = {
          exists: true,
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          size: st.size,
          ino: st.ino,
          map,
        }
        return map
      } catch (err) {
        epochCache = null
        if (getErrCode(err) === 'ENOENT') {
          const empty = new Map<string, number>()
          epochCache = { exists: false, mtimeMs: 0, ctimeMs: 0, size: 0, ino: 0, map: empty }
          return empty
        }
        recordError()
        throw err
      }
    }

    const writeEpochMapToDisk = async (map: ReadonlyMap<string, number>): Promise<void> => {
      try {
        await assertNotSymlinkDirIfExists(metaDir, 'meta directory')
        await assertNotSymlinkIfExists(epochWatermarksPath, 'epoch watermarks')
      } catch (err) {
        epochCache = null
        recordError()
        throw err
      }
      const entries = Array.from(map.entries()).sort((a, b) =>
        a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
      )
      const payload = {
        schemaVersion: STORAGE_SCHEMA_VERSION,
        epochs: Object.fromEntries(entries),
      }
      await atomicWriteFile(epochWatermarksPath, `${JSON.stringify(payload, null, 2)}\n`)
      const st = await lstat(epochWatermarksPath).catch(() => null)
      if (st !== null && !st.isSymbolicLink() && st.isFile()) {
        epochCache = {
          exists: true,
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          size: st.size,
          ino: st.ino,
          map: new Map(map),
        }
      } else {
        epochCache = null
      }
    }

    const getEpochWatermark = async (charKey: string): Promise<number> => {
      const key = canonicalRealmKey(charKey)
      const map = await readEpochMapFromDisk()
      return map.get(key) ?? 0
    }

    const setEpochWatermark = (charKey: string, epoch: number): Promise<number> => {
      const key = canonicalRealmKey(charKey)
      const safeEpoch = Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : 0
      return mutex.runExclusive('epoch:global', async () => {
        const map = await readEpochMapFromDisk()
        const prev = map.get(key) ?? 0
        const next = Math.max(prev, safeEpoch)
        if (next > prev) {
          const nextMap = new Map(map)
          nextMap.set(key, next)
          await writeEpochMapToDisk(nextMap)
        }
        return next
      })
    }

    const bumpEpochWatermark = (charKey: string, floorEpoch = 0): Promise<number> => {
      const key = canonicalRealmKey(charKey)
      const safeFloor = Number.isSafeInteger(floorEpoch) && floorEpoch >= 0 ? floorEpoch : 0
      return mutex.runExclusive('epoch:global', async () => {
        const map = await readEpochMapFromDisk()
        const prev = map.get(key) ?? 0
        const next = Math.max(prev, safeFloor, 0) + 1
        if (!Number.isSafeInteger(next)) {
          throw new RealmDomainError('STORAGE_ERROR', 'Fencing epoch overflow', 500)
        }
        const nextMap = new Map(map)
        nextMap.set(key, next)
        await writeEpochMapToDisk(nextMap)
        return next
      })
    }

    const getAllEpochWatermarks = async (): Promise<ReadonlyMap<string, number>> => {
      const map = await readEpochMapFromDisk()
      return new Map(map)
    }

    this.io = {
      rootDir,
      metaDir,
      accountsDir,
      charsDir,
      backupsDir,
      locksDir,
      ladderDir,
      sessionsDir,
      socialDir,
      auditDir,
      mutex,
      tables: options.tables ?? getDefault113cItemDataTables(),
      clock: options.clock ?? { nowMs: () => Date.now() },
      maxBackupsPerChar: options.maxBackupsPerChar ?? DEFAULT_MAX_BACKUPS_PER_CHAR,
      onRecoveryWarning: options.onRecoveryWarning,
      recordError,
      atomicWriteFile,
      atomicWriteExclusiveFile,
      cleanOrphanTempFiles,
      getEpochWatermark,
      setEpochWatermark,
      bumpEpochWatermark,
      getAllEpochWatermarks,
    }

    this.accounts = new FileAccountStore(this.io)
    this.characters = new FileCharacterStore(this.io)
    this.locks = new FileCharacterLockStore(this.io, this.characters)
    this.ladder = new FileLadderStore(this.io)
    this.sessions = new FileSessionStore(this.io)
    this.social = new FileSocialStore(this.io)
    this.motd = new FileMotdStore(this.io)
    this.stats = {
      getStorageErrorCount: () => this.storageErrorCount,
    }
  }

  /**
   * Initializes directory structure, removes orphan `*.tmp.*` files (including inside session
   * shard subdirectories), recovers any stale locks from previous server boots, optionally
   * hydrates/migrates sharded session files, and writes `meta/server-state.json`.
   */
  async init(
    bootId: string,
    options?: FileRealmStorageInitOptions,
  ): Promise<FileRealmStorageInitResult> {
    for (const dir of [
      this.io.metaDir,
      this.io.accountsDir,
      this.io.charsDir,
      this.io.backupsDir,
      this.io.locksDir,
      this.io.ladderDir,
      this.io.sessionsDir,
      this.io.socialDir,
      this.io.auditDir,
    ]) {
      await mkdir(dir, { recursive: true })
    }
    const cleanedTempFiles = await this.io.cleanOrphanTempFiles()
    const recoveredLocks = await this.locks.recoverStaleLocks(bootId)
    const migratedLegacySessions =
      options?.hydrateSessions !== false ? await this.sessions.init() : 0
    const statePath = resolveInsideDir(this.io.metaDir, 'server-state.json')
    await this.io.atomicWriteFile(
      statePath,
      `${JSON.stringify(
        {
          schemaVersion: STORAGE_SCHEMA_VERSION,
          bootId,
          startedAt: this.io.clock.nowMs(),
        },
        null,
        2,
      )}\n`,
    )
    return { bootId, cleanedTempFiles, recoveredLocks, migratedLegacySessions }
  }
}
