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
 * - Pre-overwrite `.d2s` guard: rejects bad magic/version/checksum/parse BEFORE touching live
 *   saves or backups; rotates bounded backup ring with post-write pruning, post-restart sequence
 *   monotonicity, and corrupt-live preservation during rollback; removes backups on char delete.
 *
 * Strictly erasable TypeScript; imports only `node:*`, `src/netproto/index.ts`, and
 * `src/server-host/index.ts` (Boundary Rule 13).
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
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
  type RealmAccountRecord,
  type RealmBackupInfo,
  type RealmCharLockState,
  type RealmCharacterMeta,
  type RealmCharacterRecord,
  type RealmCharacterSummaryJson,
  type RealmLadderMode,
  type RealmLadderQuery,
  type RealmLadderQueryResult,
  type RealmLadderStoredEntry,
  type RealmSaveReason,
  type RealmSessionRecord,
  type RealmStorage,
  type RealmStorageStats,
  type SaveCharacterD2sResult,
  type SessionStore,
  type StaleLockRecoveryEntry,
  type TransitionCharLockInput,
} from '../../src/server-host/index.ts'

export const DEFAULT_MAX_BACKUPS_PER_CHAR = 20
const BACKUP_FILE_RE = /^(\d+)-(\d+)-([A-Za-z0-9_-]+)\.d2s$/
const TEMP_FILE_RE = /\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$/
const STORAGE_SCHEMA_VERSION = 1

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
  readonly auditDir: string
  readonly mutex: KeyedAsyncMutex
  readonly tables: ItemDataTables
  readonly maxBackupsPerChar: number
  readonly onRecoveryWarning?: ((entry: StaleLockRecoveryEntry) => void) | undefined
  readonly recordError: () => void
  readonly atomicWriteFile: (targetPath: string, data: Uint8Array | string) => Promise<void>
  readonly atomicWriteExclusiveFile: (targetPath: string, data: Uint8Array) => Promise<void>
  readonly cleanOrphanTempFiles: () => Promise<number>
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
      const ak = a.username.toLowerCase()
      const bk = b.username.toLowerCase()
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
      if (needle.length === 0 || rec.username.toLowerCase().includes(needle)) {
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
      const ak = a.charName.toLowerCase()
      const bk = b.charName.toLowerCase()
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
        const ak = a.charName.toLowerCase()
        const bk = b.charName.toLowerCase()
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

  async create(
    meta: RealmCharacterMeta,
    d2sBytes: Uint8Array,
    options?: CreateCharacterStoreOptions,
  ): Promise<RealmCharacterRecord> {
    // Validate strictly before acquiring locks or creating files.
    validateRealmD2sBytes(d2sBytes, this.io.tables)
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
        const copy = d2sBytes.slice()
        await this.io.atomicWriteFile(d2sPath, copy)
        await this.io.atomicWriteFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`)
        return { meta, d2sBytes: copy.slice() }
      },
    )
  }

  async saveD2s(
    charName: string,
    d2sBytes: Uint8Array,
    summary: RealmCharacterSummaryJson,
    reason: RealmSaveReason,
    updatedAt: number,
  ): Promise<SaveCharacterD2sResult> {
    // Pre-overwrite guard: reject corrupt bytes BEFORE touching live save or backup ring.
    validateRealmD2sBytes(d2sBytes, this.io.tables)
    const { safeKey, metaPath, d2sPath, backupDir } = this.charPaths(charName)
    return this.io.mutex.runExclusive(`char:${safeKey}`, async () => {
      const existingMeta = await this.readMetaFile(metaPath)
      if (existingMeta === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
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
      }
      await this.io.atomicWriteFile(d2sPath, d2sBytes)
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`)
      // Prune strictly AFTER live save replace succeeds so a failed write never loses an old backup.
      if (backupVersionId !== null) {
        await this.pruneBackupRing(safeKey, existingMeta.charName, backupDir)
      }
      return { meta: nextMeta, backupVersionId }
    })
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
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`)
      return meta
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
      const nextMeta: RealmCharacterMeta = {
        ...existingMeta,
        updatedAt: restoredAt,
        summary,
      }
      await this.io.atomicWriteFile(d2sPath, backupBytes)
      await this.io.atomicWriteFile(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`)
      if (backupVersionId !== null) {
        await this.pruneBackupRing(safeKey, existingMeta.charName, backupDir)
      }
      return { meta: nextMeta, backupVersionId }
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
   */
  async acquireCharLock(
    charName: string,
    input: AcquireCharLockInput,
  ): Promise<CharacterLockInfo> {
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusive(`lock:${safeKey}`, async () => {
      await mkdir(this.io.locksDir, { recursive: true })
      const owner =
        input.owner ?? (input.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')
      const payload: CharacterLockInfo = {
        charName,
        accountName: input.accountName,
        state: input.state,
        owner,
        bootId: input.bootId,
        lockToken: input.lockToken,
        acquiredAt: input.acquiredAt,
        ...(input.gameId !== undefined ? { gameId: input.gameId } : {}),
        ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      }

      let fh: Awaited<ReturnType<typeof open>> | null = null
      let createdFile = false
      try {
        fh = await open(filePath, 'wx', 0o600)
        createdFile = true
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
      return payload
    })
  }

  /** Atomically transitions an existing lock in-place (zero unlock gap). */
  async transitionCharLock(
    charName: string,
    expectedToken: string,
    nextState: TransitionCharLockInput,
  ): Promise<CharacterLockInfo> {
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusive(`lock:${safeKey}`, async () => {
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
        ...(nextState.expiresAt !== undefined ? { expiresAt: nextState.expiresAt } : {}),
        ...(nextPendingHold === true ? { pendingAdminHold: true } : {}),
        ...(nextPendingHold === true && nextHoldToken !== undefined
          ? { adminHoldToken: nextHoldToken }
          : {}),
      }
      await this.io.atomicWriteFile(filePath, `${JSON.stringify(updated, null, 2)}\n`)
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
        ...(existing.expiresAt !== undefined ? { expiresAt: existing.expiresAt } : {}),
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
   * (never falling back to `existing.lockToken`, clearing hold metadata, returning `false`).
   */
  async releaseCharLock(charName: string, ownerToken: string): Promise<boolean> {
    const { safeKey, filePath } = this.lockPath(charName)
    return this.io.mutex.runExclusive(`lock:${safeKey}`, async () => {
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
        const handedOff: CharacterLockInfo = {
          charName: existing.charName,
          accountName: existing.accountName,
          state: 'admin_maintenance',
          owner: 'admin_maintenance',
          bootId: existing.bootId,
          lockToken: existing.adminHoldToken,
          acquiredAt: existing.acquiredAt,
        }
        await this.io.atomicWriteFile(filePath, `${JSON.stringify(handedOff, null, 2)}\n`)
        return false
      }
      await unlink(filePath).catch((err: unknown) => {
        if (getErrCode(err) !== 'ENOENT') throw err
      })
      await bestEffortFsyncDir(this.io.locksDir)
      return true
    })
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
    await this.io.mutex.runExclusive('ladder:global', async () => {
      const entries = await this.readSnapshot()
      const targetName = entry.name.toLowerCase()
      const idx = entries.findIndex(
        (e) => e.mode === entry.mode && e.name.toLowerCase() === targetName,
      )
      if (idx >= 0) {
        entries[idx] = entry
      } else {
        entries.push(entry)
      }
      await this.writeSnapshot(entries)
    })
  }

  async removeEntry(charName: string, mode?: RealmLadderMode): Promise<number> {
    const targetName = charName.trim().toLowerCase()
    return this.io.mutex.runExclusive('ladder:global', async () => {
      const entries = await this.readSnapshot()
      const kept = entries.filter((e) => {
        if (e.name.toLowerCase() !== targetName) return true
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
        dedup.set(`${entry.mode}:${entry.name.toLowerCase()}`, entry)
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

interface SessionSnapshotFile {
  readonly schemaVersion: number
  readonly sessions: readonly RealmSessionRecord[]
}

export class FileSessionStore implements SessionStore {
  private readonly io: StorageIoContext
  private readonly filePath: string

  constructor(io: StorageIoContext) {
    this.io = io
    this.filePath = resolveInsideDir(io.sessionsDir, 'sessions.json')
  }

  private async readMap(): Promise<Map<string, RealmSessionRecord>> {
    try {
      const exists = await assertNotSymlinkIfExists(this.filePath, 'sessions snapshot')
      if (!exists) return new Map()
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = parseJsonObject<SessionSnapshotFile>(raw, 'sessions snapshot')
      const map = new Map<string, RealmSessionRecord>()
      if (Array.isArray(parsed.sessions)) {
        for (const rec of parsed.sessions) {
          map.set(rec.token, rec)
        }
      }
      return map
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') return new Map()
      this.io.recordError()
      throw err
    }
  }

  private async writeMap(map: ReadonlyMap<string, RealmSessionRecord>): Promise<void> {
    const payload: SessionSnapshotFile = {
      schemaVersion: STORAGE_SCHEMA_VERSION,
      sessions: Array.from(map.values()),
    }
    await this.io.atomicWriteFile(this.filePath, `${JSON.stringify(payload, null, 2)}\n`)
  }

  async get(token: string): Promise<RealmSessionRecord | null> {
    const map = await this.readMap()
    return map.get(token) ?? null
  }

  async set(record: RealmSessionRecord): Promise<void> {
    await this.io.mutex.runExclusive('sessions:global', async () => {
      const map = await this.readMap()
      map.set(record.token, record)
      await this.writeMap(map)
    })
  }

  async delete(token: string): Promise<boolean> {
    return this.io.mutex.runExclusive('sessions:global', async () => {
      const map = await this.readMap()
      const deleted = map.delete(token)
      if (deleted) await this.writeMap(map)
      return deleted
    })
  }

  async deleteAllForAccount(accountName: string): Promise<number> {
    const key = canonicalRealmKey(accountName)
    return this.io.mutex.runExclusive('sessions:global', async () => {
      const map = await this.readMap()
      let count = 0
      for (const [token, rec] of map.entries()) {
        if (canonicalRealmKey(rec.accountName) === key) {
          map.delete(token)
          count++
        }
      }
      if (count > 0) await this.writeMap(map)
      return count
    })
  }

  async listByAccount(accountName: string): Promise<readonly RealmSessionRecord[]> {
    const key = canonicalRealmKey(accountName)
    const map = await this.readMap()
    const out: RealmSessionRecord[] = []
    for (const rec of map.values()) {
      if (canonicalRealmKey(rec.accountName) === key) {
        out.push(rec)
      }
    }
    return out
  }

  async pruneExpired(nowMs: number): Promise<number> {
    return this.io.mutex.runExclusive('sessions:global', async () => {
      const map = await this.readMap()
      let removed = 0
      for (const [token, rec] of map.entries()) {
        if (nowMs >= rec.expiresAt) {
          map.delete(token)
          removed++
        }
      }
      if (removed > 0) await this.writeMap(map)
      return removed
    })
  }
}

// ─── FileRealmStorage Root Container ─────────────────────────────────────────

export interface FileRealmStorageOptions {
  readonly dataDir: string
  readonly maxBackupsPerChar?: number | undefined
  readonly tables?: ItemDataTables | undefined
  readonly onRecoveryWarning?: ((entry: StaleLockRecoveryEntry) => void) | undefined
}

export interface FileRealmStorageInitResult {
  readonly bootId: string
  readonly cleanedTempFiles: number
  readonly recoveredLocks: readonly StaleLockRecoveryEntry[]
}

export class FileRealmStorage implements RealmStorage {
  readonly dataDir: string
  readonly accounts: FileAccountStore
  readonly characters: FileCharacterStore
  readonly locks: FileCharacterLockStore
  readonly ladder: FileLadderStore
  readonly sessions: FileSessionStore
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
      for (const d of [metaDir, accountsDir, charsDir, locksDir, ladderDir, sessionsDir, auditDir]) {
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
      return removed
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
      auditDir,
      mutex: new KeyedAsyncMutex(),
      tables: options.tables ?? getDefault113cItemDataTables(),
      maxBackupsPerChar: options.maxBackupsPerChar ?? DEFAULT_MAX_BACKUPS_PER_CHAR,
      onRecoveryWarning: options.onRecoveryWarning,
      recordError,
      atomicWriteFile,
      atomicWriteExclusiveFile,
      cleanOrphanTempFiles,
    }

    this.accounts = new FileAccountStore(this.io)
    this.characters = new FileCharacterStore(this.io)
    this.locks = new FileCharacterLockStore(this.io, this.characters)
    this.ladder = new FileLadderStore(this.io)
    this.sessions = new FileSessionStore(this.io)
    this.stats = {
      getStorageErrorCount: () => this.storageErrorCount,
    }
  }

  /**
   * Initializes directory structure, removes orphan `*.tmp.*` files, recovers any stale locks
   * from previous server boots, and writes `meta/server-state.json`.
   */
  async init(bootId: string): Promise<FileRealmStorageInitResult> {
    for (const dir of [
      this.io.metaDir,
      this.io.accountsDir,
      this.io.charsDir,
      this.io.backupsDir,
      this.io.locksDir,
      this.io.ladderDir,
      this.io.sessionsDir,
      this.io.auditDir,
    ]) {
      await mkdir(dir, { recursive: true })
    }
    const cleanedTempFiles = await this.io.cleanOrphanTempFiles()
    const recoveredLocks = await this.locks.recoverStaleLocks(bootId)
    const statePath = resolveInsideDir(this.io.metaDir, 'server-state.json')
    await this.io.atomicWriteFile(
      statePath,
      `${JSON.stringify(
        {
          schemaVersion: STORAGE_SCHEMA_VERSION,
          bootId,
          startedAt: Date.now(),
        },
        null,
        2,
      )}\n`,
    )
    return { bootId, cleanedTempFiles, recoveredLocks }
  }
}
