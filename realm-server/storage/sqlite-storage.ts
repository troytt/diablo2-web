/**
 * SQLite WAL-backed `RealmStorage` implementation using Node's built-in `node:sqlite`
 * (`DatabaseSync`) (`realm-server/storage/sqlite-storage.ts`, Issue #2212).
 *
 * Durability, concurrency & Litestream-readiness invariants:
 * - Path validation BEFORE opening: rejects a symlinked or non-regular database file, `-wal`, or
 *   `-shm`; resolves the parent directory to its canonical location (symlinked directories are
 *   followed, never rejected) and opens the database there; creates the parent dir with `0o700`
 *   and tightens DB file mode to `0o600`.
 * - Configures `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout`,
 *   `PRAGMA synchronous = NORMAL`, and configurable `PRAGMA wal_autocheckpoint` (default `1000`,
 *   settable to `0` when Litestream exclusively drives checkpoints).
 * - Runs versioned migrations (`PRAGMA user_version`) failing closed on forward schema versions.
 * - Strictly synchronous, savepoint-aware `runImmediateTransaction` (`BEGIN IMMEDIATE`) so write
 *   transactions never suffer `SQLITE_BUSY` upgrade deadlocks under concurrent Litestream readers
 *   and never interleave event-loop tasks across an active transaction.
 * - Full behavioral parity with `FileRealmStorage` across all 7 stores (`accounts`, `characters`,
 *   `locks`, `ladder`, `sessions`, `social`, `motd`) plus `SqliteWorldEventStore`,
 *   `appendAuditMirror` / `readRecentAuditMirror`, and `verifyIntegrity` / `integrityCheck`.
 * - Atomic fencing epoch (`fencing_epoch` + `character_epoch_watermarks`), `409 STALE_EPOCH`
 *   protection on `saveD2s`, batch lease renewals (`renewCharLocksBatch`), and strict-`AND`
 *   reclamation with in-place `pendingAdminHold` -> `admin_maintenance` handoff.
 *
 * Strictly erasable TypeScript; imports only `node:*`, `src/netproto/index.ts`,
 * `src/server-host/index.ts`, and relative `realm-server` modules (Boundary Rule 13).
 */

import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { DatabaseSync, DatabaseSyncOptions, SQLOutputValue } from 'node:sqlite'
import {
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables,
  type CharClassId,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  DEFAULT_LADDER_LIMIT,
  MAX_LADDER_LIMIT,
  RealmDomainError,
  canonicalRealmKey,
  charSummaryToJson,
  constantTimeStringEquals,
  encodeSafeStorageKey,
  resolveCharacterTitle113c,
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
  type RealmCharLockOwnerKind,
  type RealmCharLockState,
  type RealmCharacterMeta,
  type RealmCharacterRecord,
  type RealmCharacterSummaryJson,
  type RealmClock,
  type RealmLadderEntry,
  type RealmLadderMode,
  type RealmLadderQuery,
  type RealmLadderQueryResult,
  type RealmLadderStoredEntry,
  type RealmMotdRecord,
  type RealmPasswordHash,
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
import {
  WORLD_EVENTS_SCHEMA_VERSION,
  type WorldEventStore,
  type WorldEventStoreReadResult,
  type WorldEventsFileData,
} from '../world-events.ts'
import {
  DEFAULT_MAX_BACKUPS_PER_CHAR,
  KeyedAsyncMutex,
  MAX_MOTD_FILE_BYTES,
  MAX_SOCIAL_FILE_BYTES,
  hashSessionToken,
} from './file-storage.ts'
import {
  CURRENT_SQLITE_SCHEMA_VERSION,
  getSqliteUserVersion,
  runSqliteMigrations,
} from './migrations/index.ts'

export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5_000
export const DEFAULT_SQLITE_WAL_AUTOCHECKPOINT = 1_000
export const MAX_SQLITE_WAL_AUTOCHECKPOINT = 100_000

/**
 * Opens a `node:sqlite` `DatabaseSync` connection via `process.getBuiltinModule('node:sqlite')`.
 * Works identically under native Node 24 ESM, `tsx`, and `vitest@2.1.9` (`vite-node` 2.1.9
 * omits `'node:sqlite'` from its `prefixedBuiltins` allowlist and mis-resolves static ESM imports).
 */
export function openNodeSqliteDatabase(
  sqlitePath: string,
  options?: DatabaseSyncOptions,
): DatabaseSync {
  const mod = process.getBuiltinModule('node:sqlite')
  if (mod === undefined) {
    throw new Error('Built-in module "node:sqlite" is unavailable (requires Node >= 22.5)')
  }
  return options !== undefined
    ? new mod.DatabaseSync(sqlitePath, options)
    : new mod.DatabaseSync(sqlitePath)
}

const BACKUP_FILE_RE = /^(\d+)-(\d+)-([A-Za-z0-9_-]+)\.d2s$/
const VALID_LADDER_MODES = new Set<string>(['sc_exp', 'hc_exp', 'sc_classic', 'hc_classic'])

let savepointSeq = 0

// ─── Helpers ─────────────────────────────────────────────────────────────────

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

function isNonEmptyStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (typeof item !== 'string' || item.trim().length === 0) return false
  }
  return true
}

function isValidLockState(value: unknown): value is RealmCharLockState {
  return value === 'pending' || value === 'ingame' || value === 'admin_maintenance'
}

function isValidLockOwner(value: unknown): value is RealmCharLockOwnerKind {
  return value === 'game' || value === 'admin_maintenance'
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function cloneBlob(value: SQLOutputValue | undefined, label: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new RealmDomainError('STORAGE_ERROR', `Expected BLOB column for ${label}`, 500)
  }
  return new Uint8Array(value)
}

function asNumber(value: SQLOutputValue | undefined, label: string): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  throw new RealmDomainError('STORAGE_ERROR', `Expected integer column for ${label}`, 500)
}

function asOptionalNumber(value: SQLOutputValue | undefined): number | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  return undefined
}

function asString(value: SQLOutputValue | undefined, label: string): string {
  if (typeof value === 'string') return value
  throw new RealmDomainError('STORAGE_ERROR', `Expected text column for ${label}`, 500)
}

function asOptionalString(value: SQLOutputValue | undefined): string | undefined {
  if (value === null || value === undefined) return undefined
  return typeof value === 'string' ? value : undefined
}

function normalizePaginationOffset(offset: number): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 0
  return Math.max(0, Math.trunc(offset))
}

function normalizePaginationLimit(limit: number, fallback: number, min = 0): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return fallback
  return Math.max(min, Math.trunc(limit))
}

/** Validates and returns canonical lowercase realm key (throws 400 on invalid/traversal input). */
function validatedCanonicalKey(name: string): string {
  const key = canonicalRealmKey(name)
  // Reuse the exact same validation boundary as FileRealmStorage (length, NUL, /, \, :, ..).
  encodeSafeStorageKey(key)
  return key
}

function parseJsonObjectStrict<T>(raw: string, label: string): T {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RealmDomainError('STORAGE_ERROR', `Corrupt JSON in ${label}`, 500)
  }
  if (!isPlainObject(parsed)) {
    throw new RealmDomainError('STORAGE_ERROR', `Invalid JSON object in ${label}`, 500)
  }
  return parsed as T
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

function pathRuleError(message: string): RealmDomainError {
  return new RealmDomainError('STORAGE_ERROR', message, 500)
}

function describeFsError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Path rule step 1: the supplied path must be a non-empty, non-blank string without NUL. */
function assertUsablePathInput(targetPath: string, label: string): void {
  if (
    typeof targetPath !== 'string' ||
    targetPath.trim().length === 0 ||
    targetPath.includes('\0')
  ) {
    throw new RealmDomainError('BAD_REQUEST', `${label} must be a non-empty path`, 400)
  }
}

/**
 * Canonicalizes a directory path (path rule steps 1 and 3).
 *
 * Walks up from `targetPath` to the deepest existing ancestor, takes its `realpath`, and
 * re-appends the segments that do not exist yet. Symlinked directories at any level are
 * resolved, never rejected. Rejects only when an existing component on the way is not a
 * directory (including a dangling link), because nothing could be created underneath it.
 *
 * Callers must use the returned path for overlap comparisons, `mkdir`, and all I/O, so that a
 * link in the supplied spelling cannot make two spellings of one location look distinct.
 */
export function canonicalizeDirectoryPath(targetPath: string, label: string): string {
  assertUsablePathInput(targetPath, label)
  const abs = resolve(targetPath)
  const missingTail: string[] = []
  let cur = abs
  for (;;) {
    try {
      lstatSync(cur)
      break
    } catch (err) {
      const code = getErrCode(err)
      if (code === 'ENOTDIR') {
        throw pathRuleError(`An existing ancestor of ${label} is not a directory`)
      }
      if (code !== 'ENOENT') {
        throw pathRuleError(`Failed to inspect ${label}: ${describeFsError(err)}`)
      }
      const parent = dirname(cur)
      if (parent === cur) break
      missingTail.unshift(basename(cur))
      cur = parent
    }
  }

  let realBase: string
  let baseIsDirectory: boolean
  try {
    realBase = realpathSync(cur)
    baseIsDirectory = statSync(realBase).isDirectory()
  } catch (err) {
    const code = getErrCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') {
      throw pathRuleError(
        `${label} passes through a link that does not resolve to a directory`,
      )
    }
    throw pathRuleError(`Failed to resolve ${label}: ${describeFsError(err)}`)
  }
  if (!baseIsDirectory) {
    throw pathRuleError(
      missingTail.length > 0
        ? `An existing ancestor of ${label} is not a directory`
        : `${label} exists and is not a directory`,
    )
  }
  return missingTail.length > 0 ? join(realBase, ...missingTail) : realBase
}

/**
 * Creates `canonicalDir` (mode `0700` for new components) and confirms it still resolves to
 * itself (path rule steps 4 and 5). `canonicalDir` must come from
 * {@link canonicalizeDirectoryPath}; a different `realpath` afterwards means a link was planted
 * in the previously missing tail between canonicalization and creation.
 */
export function ensureCanonicalDirectory(canonicalDir: string, label: string): void {
  try {
    mkdirSync(canonicalDir, { recursive: true, mode: 0o700 })
  } catch (err) {
    throw pathRuleError(`Failed to create ${label}: ${describeFsError(err)}`)
  }
  let realDir: string
  try {
    realDir = realpathSync(canonicalDir)
  } catch (err) {
    throw pathRuleError(`Failed to resolve ${label} after creating it: ${describeFsError(err)}`)
  }
  if (realDir !== canonicalDir) {
    throw pathRuleError(`${label} changed while it was being created`)
  }
}

function assertRegularFileIfExists(filePath: string, label: string): void {
  let st: ReturnType<typeof lstatSync>
  try {
    st = lstatSync(filePath)
  } catch (err) {
    const code = getErrCode(err)
    // ENOTDIR: an ancestor is not a directory, so the file cannot exist; directory
    // canonicalization reports that case.
    if (code === 'ENOENT' || code === 'ENOTDIR') return
    throw pathRuleError(`Failed to inspect ${label}: ${describeFsError(err)}`)
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw pathRuleError(`${label} must be a regular file (symlinks and special files rejected)`)
  }
}

/**
 * Path rule step 2: the database file and its `-wal` / `-shm` sidecars, when present, must be
 * regular files. These are the only paths rejected for being symlinks.
 */
export function assertSqliteArtefactsRegular(dbPath: string, label: string): void {
  assertRegularFileIfExists(dbPath, `${label} file`)
  assertRegularFileIfExists(`${dbPath}-wal`, `${label} WAL file`)
  assertRegularFileIfExists(`${dbPath}-shm`, `${label} SHM file`)
}

/**
 * Path rule steps 1-3 for a SQLite database path: checks the artefacts as supplied, then returns
 * `<canonical parent>/<basename>`. Every later comparison and file operation must use the result.
 */
export function canonicalizeSqliteDatabasePath(sqlitePath: string, label: string): string {
  assertUsablePathInput(sqlitePath, label)
  const abs = resolve(sqlitePath)
  assertSqliteArtefactsRegular(abs, label)
  const canonicalParent = canonicalizeDirectoryPath(dirname(abs), `${label} parent directory`)
  return join(canonicalParent, basename(abs))
}

/**
 * Path rule steps 4-5 for a canonical SQLite database path: creates the parent directory,
 * confirms it did not move, and re-checks the artefacts at their canonical location.
 */
export function ensureSqliteParentDirectory(canonicalDbPath: string, label: string): void {
  ensureCanonicalDirectory(dirname(canonicalDbPath), `${label} parent directory`)
  assertSqliteArtefactsRegular(canonicalDbPath, label)
}

/**
 * Executes a strictly **synchronous** callback inside a `BEGIN IMMEDIATE ... COMMIT` transaction
 * (or nested `SAVEPOINT sp_realm_<n>` if `db.isTransaction` is already true).
 *
 * Rejects `Promise`-returning callbacks fail-closed so event-loop interleaving can never corrupt
 * a single-connection SQLite transaction (Audit I2).
 */
export function runImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const nested = db.isTransaction
  const spName = nested ? `sp_realm_${++savepointSeq}` : ''
  if (nested) {
    db.exec(`SAVEPOINT ${spName}`)
  } else {
    db.exec('BEGIN IMMEDIATE')
  }
  let committed = false
  try {
    const result = fn()
    if (
      result !== null &&
      (typeof result === 'object' || typeof result === 'function') &&
      'then' in (result as object) &&
      typeof (result as { readonly then?: unknown }).then === 'function'
    ) {
      throw new TypeError(
        'runImmediateTransaction callback must be synchronous (Promise return rejected)',
      )
    }
    if (nested) {
      db.exec(`RELEASE SAVEPOINT ${spName}`)
    } else {
      db.exec('COMMIT')
    }
    committed = true
    return result
  } catch (err) {
    if (!committed) {
      try {
        if (nested) {
          db.exec(`ROLLBACK TO SAVEPOINT ${spName}`)
          db.exec(`RELEASE SAVEPOINT ${spName}`)
        } else if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
      } catch {
        // Preserve original error if rollback cannot execute.
      }
    }
    throw err
  }
}

interface SqliteStorageContext {
  readonly db: DatabaseSync
  readonly sqlitePath: string
  readonly mutex: KeyedAsyncMutex
  readonly tables: ItemDataTables
  readonly clock: RealmClock
  readonly maxBackupsPerChar: number
  readonly onRecoveryWarning?: ((entry: StaleLockRecoveryEntry) => void) | undefined
  readonly recordError: () => void
}

function getWatermarkEpochSync(db: DatabaseSync, charKey: string): number {
  const row = db
    .prepare('SELECT fencing_epoch FROM character_epoch_watermarks WHERE char_key = ?')
    .get(charKey)
  if (row === undefined) return 0
  return Math.max(0, asNumber(row.fencing_epoch, 'character_epoch_watermarks.fencing_epoch'))
}

function upsertWatermarkEpochSync(db: DatabaseSync, charKey: string, epoch: number): void {
  const safeEpoch = Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : 0
  if (safeEpoch === 0) return
  db.prepare(
    `INSERT INTO character_epoch_watermarks (char_key, fencing_epoch)
     VALUES (?, ?)
     ON CONFLICT(char_key) DO UPDATE SET
       fencing_epoch = MAX(character_epoch_watermarks.fencing_epoch, excluded.fencing_epoch)`,
  ).run(charKey, safeEpoch)
}

function allocateNextEpochSync(db: DatabaseSync, charKey: string, floorEpoch = 0): number {
  const wmEpoch = getWatermarkEpochSync(db, charKey)
  const charRow = db
    .prepare('SELECT fencing_epoch FROM characters WHERE char_key = ?')
    .get(charKey)
  const charEpoch =
    charRow !== undefined ? Math.max(0, asNumber(charRow.fencing_epoch, 'characters.fencing_epoch')) : 0
  const safeFloor = Number.isSafeInteger(floorEpoch) && floorEpoch >= 0 ? floorEpoch : 0
  const nextEpoch = Math.max(wmEpoch, charEpoch, safeFloor, 0) + 1
  if (!Number.isSafeInteger(nextEpoch)) {
    throw new RealmDomainError('STORAGE_ERROR', 'Fencing epoch overflow', 500)
  }
  upsertWatermarkEpochSync(db, charKey, nextEpoch)
  if (charRow !== undefined) {
    db.prepare('UPDATE characters SET fencing_epoch = ? WHERE char_key = ?').run(nextEpoch, charKey)
  }
  return nextEpoch
}

// ─── SqliteAccountStore ──────────────────────────────────────────────────────

export class SqliteAccountStore implements AccountStore {
  private readonly ctx: SqliteStorageContext

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
  }

  private rowToAccount(row: Record<string, SQLOutputValue>): RealmAccountRecord {
    const passwordHash = parseJsonObjectStrict<RealmPasswordHash>(
      asString(row.password_hash_json, 'accounts.password_hash_json'),
      'account passwordHash',
    )
    const banReason = asOptionalString(row.ban_reason)
    const legacyUserId = asOptionalNumber(row.legacy_user_id)
    const lastLoginAt = asOptionalNumber(row.last_login_at)
    const passwordUpgradedAt = asOptionalNumber(row.password_upgraded_at)
    const flags = asOptionalNumber(row.flags)
    const role = asOptionalString(row.role)
    return {
      username: asString(row.username, 'accounts.username'),
      passwordHash,
      banned: asNumber(row.banned, 'accounts.banned') !== 0,
      ...(banReason !== undefined ? { banReason } : {}),
      ...(legacyUserId !== undefined ? { legacyUserId } : {}),
      createdAt: asNumber(row.created_at, 'accounts.created_at'),
      ...(lastLoginAt !== undefined ? { lastLoginAt } : {}),
      ...(passwordUpgradedAt !== undefined ? { passwordUpgradedAt } : {}),
      ...(flags !== undefined ? { flags } : {}),
      ...(role !== undefined ? { role } : {}),
    }
  }

  withAccountLock<T>(username: string, fn: () => Promise<T>): Promise<T> {
    const key = validatedCanonicalKey(username)
    return this.ctx.mutex.runExclusive(`account:${key}`, fn)
  }

  async getByUsername(username: string): Promise<RealmAccountRecord | null> {
    const key = validatedCanonicalKey(username)
    const row = this.ctx.db
      .prepare('SELECT * FROM accounts WHERE account_key = ?')
      .get(key)
    if (row === undefined) return null
    return this.rowToAccount(row)
  }

  async create(record: RealmAccountRecord): Promise<RealmAccountRecord> {
    const key = validatedCanonicalKey(record.username)
    const hashJson = JSON.stringify(record.passwordHash)
    return runImmediateTransaction(this.ctx.db, () => {
      const existing = this.ctx.db
        .prepare('SELECT account_key FROM accounts WHERE account_key = ?')
        .get(key)
      if (existing !== undefined) {
        throw new RealmDomainError(
          'ACCOUNT_ALREADY_EXISTS',
          `Account "${record.username}" already exists`,
          409,
        )
      }
      this.ctx.db
        .prepare(
          `INSERT INTO accounts (
             account_key, username, password_scheme, password_hash_json,
             banned, ban_reason, legacy_user_id, created_at,
             last_login_at, password_upgraded_at, flags, role
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          key,
          record.username,
          record.passwordHash.scheme,
          hashJson,
          record.banned ? 1 : 0,
          record.banReason ?? null,
          record.legacyUserId ?? null,
          record.createdAt,
          record.lastLoginAt ?? null,
          record.passwordUpgradedAt ?? null,
          record.flags ?? null,
          record.role ?? null,
        )
      return record
    })
  }

  async update(record: RealmAccountRecord): Promise<RealmAccountRecord> {
    const key = validatedCanonicalKey(record.username)
    const hashJson = JSON.stringify(record.passwordHash)
    return runImmediateTransaction(this.ctx.db, () => {
      const res = this.ctx.db
        .prepare(
          `UPDATE accounts SET
             username = ?,
             password_scheme = ?,
             password_hash_json = ?,
             banned = ?,
             ban_reason = ?,
             legacy_user_id = ?,
             created_at = ?,
             last_login_at = ?,
             password_upgraded_at = ?,
             flags = ?,
             role = ?
           WHERE account_key = ?`,
        )
        .run(
          record.username,
          record.passwordHash.scheme,
          hashJson,
          record.banned ? 1 : 0,
          record.banReason ?? null,
          record.legacyUserId ?? null,
          record.createdAt,
          record.lastLoginAt ?? null,
          record.passwordUpgradedAt ?? null,
          record.flags ?? null,
          record.role ?? null,
          key,
        )
      if (Number(res.changes) === 0) {
        throw new RealmDomainError(
          'ACCOUNT_NOT_FOUND',
          `Account "${record.username}" not found`,
          404,
        )
      }
      return record
    })
  }

  async list(offset = 0, limit = 100): Promise<readonly RealmAccountRecord[]> {
    const start = normalizePaginationOffset(offset)
    const count = normalizePaginationLimit(limit, 100, 0)
    if (count === 0) return []
    const rows = this.ctx.db
      .prepare('SELECT * FROM accounts ORDER BY account_key ASC LIMIT ? OFFSET ?')
      .all(count, start)
    return rows.map((r) => this.rowToAccount(r))
  }

  async search(query: string, limit = 50): Promise<readonly RealmAccountRecord[]> {
    const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
    const cap = normalizePaginationLimit(limit, 50, 1)
    // Use INSTR() instead of LIKE so PvPGN `_` and `%` username characters are matched literally.
    const rows =
      needle.length === 0
        ? this.ctx.db
            .prepare('SELECT * FROM accounts ORDER BY account_key ASC LIMIT ?')
            .all(cap)
        : this.ctx.db
            .prepare(
              'SELECT * FROM accounts WHERE INSTR(account_key, ?) > 0 ORDER BY account_key ASC LIMIT ?',
            )
            .all(needle, cap)
    return rows.map((r) => this.rowToAccount(r))
  }
}

// ─── SqliteCharacterStore ────────────────────────────────────────────────────

export interface DirectBackupInsertInput {
  readonly charName: string
  readonly versionId: string
  readonly timestampMs: number
  readonly seq: number
  readonly reason: string
  readonly d2sBytes: Uint8Array
}

export class SqliteCharacterStore implements CharacterStore {
  private readonly ctx: SqliteStorageContext
  private backupSeq = 0

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
  }

  private isValidD2s(bytes: Uint8Array): boolean {
    try {
      validateRealmD2sBytes(bytes, this.ctx.tables)
      return true
    } catch {
      return false
    }
  }

  private rowToMeta(row: Record<string, SQLOutputValue>): RealmCharacterMeta {
    const summary = parseJsonObjectStrict<RealmCharacterSummaryJson>(
      asString(row.summary_json, 'characters.summary_json'),
      'character summary',
    )
    const selectedAt = asOptionalNumber(row.selected_at)
    const fencingEpoch = asNumber(row.fencing_epoch, 'characters.fencing_epoch')
    return {
      charName: asString(row.char_name, 'characters.char_name'),
      accountName: asString(row.account_name, 'characters.account_name'),
      createdAt: asNumber(row.created_at, 'characters.created_at'),
      updatedAt: asNumber(row.updated_at, 'characters.updated_at'),
      playerInfoFileTime: {
        lo: asNumber(row.player_info_lo, 'characters.player_info_lo') >>> 0,
        hi: asNumber(row.player_info_hi, 'characters.player_info_hi') >>> 0,
      },
      summary,
      ...(selectedAt !== undefined ? { selectedAt } : {}),
      fencingEpoch,
    }
  }

  private insertBackupSnapshotSync(
    charKey: string,
    displayCharName: string,
    prevBytes: Uint8Array,
    reason: string,
    timestampMs: number,
  ): string | null {
    if (this.ctx.maxBackupsPerChar <= 0) return null
    const maxRow = this.ctx.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM character_backups WHERE char_key = ?')
      .get(charKey)
    const dbMaxSeq =
      maxRow !== undefined ? Math.max(0, asNumber(maxRow.max_seq, 'character_backups.max_seq')) : 0
    if (dbMaxSeq > this.backupSeq) {
      this.backupSeq = dbMaxSeq
    }

    const safeReason = reason.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) || 'save'
    const safeTs = Number.isFinite(timestampMs) && timestampMs > 0 ? Math.trunc(timestampMs) : 0
    const tsPart = String(safeTs).padStart(15, '0')
    const copy = new Uint8Array(prevBytes)
    const digest = sha256Hex(copy)

    const seq = ++this.backupSeq
    const seqPart = String(seq).padStart(6, '0')
    const versionId = `${tsPart}-${seqPart}-${safeReason}.d2s`

    this.ctx.db
      .prepare(
        `INSERT INTO character_backups (
           char_key, version_id, char_name, timestamp_ms, seq,
           reason, size_bytes, d2s_bytes, d2s_sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        charKey,
        versionId,
        displayCharName,
        safeTs,
        seq,
        safeReason,
        copy.byteLength,
        copy,
        digest,
      )
    return versionId
  }

  private pruneBackupRingSync(charKey: string): void {
    if (this.ctx.maxBackupsPerChar <= 0) return
    this.ctx.db
      .prepare(
        `DELETE FROM character_backups
         WHERE char_key = ?
           AND version_id NOT IN (
             SELECT version_id
             FROM character_backups
             WHERE char_key = ?
             ORDER BY timestamp_ms DESC, seq DESC, version_id DESC
             LIMIT ?
           )`,
      )
      .run(charKey, charKey, this.ctx.maxBackupsPerChar)
  }

  async listAll(): Promise<readonly RealmCharacterMeta[]> {
    const rows = this.ctx.db
      .prepare(
        `SELECT char_name, account_name, created_at, updated_at, selected_at,
                player_info_lo, player_info_hi, summary_json, fencing_epoch
         FROM characters
         ORDER BY char_key ASC`,
      )
      .all()
    return rows.map((r) => this.rowToMeta(r))
  }

  async listByAccount(accountName: string): Promise<readonly RealmCharacterMeta[]> {
    const acctKey = canonicalRealmKey(accountName)
    const rows = this.ctx.db
      .prepare(
        `SELECT char_name, account_name, created_at, updated_at, selected_at,
                player_info_lo, player_info_hi, summary_json, fencing_epoch
         FROM characters
         WHERE account_key = ?
         ORDER BY updated_at DESC, char_key ASC`,
      )
      .all(acctKey)
    return rows.map((r) => this.rowToMeta(r))
  }

  async getMeta(charName: string): Promise<RealmCharacterMeta | null> {
    const charKey = validatedCanonicalKey(charName)
    const row = this.ctx.db
      .prepare(
        `SELECT char_name, account_name, created_at, updated_at, selected_at,
                player_info_lo, player_info_hi, summary_json, fencing_epoch
         FROM characters
         WHERE char_key = ?`,
      )
      .get(charKey)
    if (row === undefined) return null
    return this.rowToMeta(row)
  }

  async get(charName: string): Promise<RealmCharacterRecord | null> {
    const charKey = validatedCanonicalKey(charName)
    const row = this.ctx.db
      .prepare(
        `SELECT char_name, account_name, created_at, updated_at, selected_at,
                player_info_lo, player_info_hi, summary_json, d2s_bytes, fencing_epoch
         FROM characters
         WHERE char_key = ?`,
      )
      .get(charKey)
    if (row === undefined) return null
    return {
      meta: this.rowToMeta(row),
      d2sBytes: cloneBlob(row.d2s_bytes, 'characters.d2s_bytes'),
    }
  }

  async create(
    meta: RealmCharacterMeta,
    d2sBytes: Uint8Array,
    options?: CreateCharacterStoreOptions,
  ): Promise<RealmCharacterRecord> {
    // Clone before validating so a SharedArrayBuffer-backed view cannot mutate mid-check.
    const copy = new Uint8Array(d2sBytes)
    validateRealmD2sBytes(copy, this.ctx.tables)
    const charKey = validatedCanonicalKey(meta.charName)
    const acctKey = validatedCanonicalKey(meta.accountName)
    const digest = sha256Hex(copy)
    const summaryJson = JSON.stringify(meta.summary)

    return runImmediateTransaction(this.ctx.db, () => {
      const existing = this.ctx.db
        .prepare('SELECT char_key FROM characters WHERE char_key = ?')
        .get(charKey)
      if (existing !== undefined) {
        throw new RealmDomainError(
          'CHARACTER_ALREADY_EXISTS',
          `Character "${meta.charName}" already exists`,
          409,
        )
      }
      if (options?.maxCharsPerAccount !== undefined) {
        const cntRow = this.ctx.db
          .prepare('SELECT COUNT(*) AS cnt FROM characters WHERE account_key = ?')
          .get(acctKey)
        const ownedCount = cntRow !== undefined ? asNumber(cntRow.cnt, 'characters.count') : 0
        if (ownedCount >= options.maxCharsPerAccount) {
          throw new RealmDomainError(
            'CHARACTER_LIMIT_REACHED',
            `Account "${meta.accountName}" reached character limit (${options.maxCharsPerAccount})`,
            409,
          )
        }
      }

      const watermarkEpoch = getWatermarkEpochSync(this.ctx.db, charKey)
      const requestedEpoch =
        typeof meta.fencingEpoch === 'number' &&
        Number.isSafeInteger(meta.fencingEpoch) &&
        meta.fencingEpoch >= 0
          ? meta.fencingEpoch
          : 0
      const initialEpoch = Math.max(watermarkEpoch, requestedEpoch)
      if (initialEpoch > 0) {
        upsertWatermarkEpochSync(this.ctx.db, charKey, initialEpoch)
      }

      this.ctx.db
        .prepare(
          `INSERT INTO characters (
             char_key, char_name, account_key, account_name,
             created_at, updated_at, selected_at,
             player_info_lo, player_info_hi, summary_json,
             d2s_bytes, d2s_sha256, fencing_epoch
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          charKey,
          meta.charName,
          acctKey,
          meta.accountName,
          meta.createdAt,
          meta.updatedAt,
          meta.selectedAt ?? null,
          meta.playerInfoFileTime.lo >>> 0,
          meta.playerInfoFileTime.hi >>> 0,
          summaryJson,
          copy,
          digest,
          initialEpoch,
        )

      const storedMeta: RealmCharacterMeta = {
        ...meta,
        fencingEpoch: initialEpoch,
      }
      return { meta: storedMeta, d2sBytes: new Uint8Array(copy) }
    })
  }

  async saveD2s(
    charName: string,
    d2sBytes: Uint8Array,
    summary: RealmCharacterSummaryJson,
    reason: RealmSaveReason,
    updatedAt: number,
    options?: SaveCharacterD2sOptions,
  ): Promise<SaveCharacterD2sResult> {
    // Clone before validating so a SharedArrayBuffer-backed view cannot mutate mid-check.
    const copy = new Uint8Array(d2sBytes)
    validateRealmD2sBytes(copy, this.ctx.tables)
    const charKey = validatedCanonicalKey(charName)
    const newSha256 = sha256Hex(copy)
    const summaryJson = JSON.stringify(summary)

    return runImmediateTransaction(this.ctx.db, () => {
      const existingRow = this.ctx.db
        .prepare(
          `SELECT char_name, account_name, created_at, updated_at, selected_at,
                  player_info_lo, player_info_hi, summary_json, d2s_bytes, d2s_sha256, fencing_epoch
           FROM characters
           WHERE char_key = ?`,
        )
        .get(charKey)
      if (existingRow === undefined) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }

      const existingMeta = this.rowToMeta(existingRow)
      const currentEpoch = Math.max(
        existingMeta.fencingEpoch ?? 0,
        getWatermarkEpochSync(this.ctx.db, charKey),
      )

      // Atomic fencing epoch & lock token enforcement.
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
        const lockRow = this.ctx.db
          .prepare(
            'SELECT state, lock_token, fencing_epoch FROM character_locks WHERE char_key = ?',
          )
          .get(charKey)
        if (lockRow === undefined) {
          throw new RealmDomainError(
            'STALE_EPOCH',
            `Character "${existingMeta.charName}" has no active lock for token verification`,
            409,
          )
        }
        const lockState = asString(lockRow.state, 'character_locks.state')
        const lockToken = asString(lockRow.lock_token, 'character_locks.lock_token')
        const lockEpoch = asNumber(lockRow.fencing_epoch, 'character_locks.fencing_epoch')
        if (
          lockState === 'admin_maintenance' ||
          lockToken !== options.expectedLockToken ||
          (options.expectedFencingEpoch !== undefined && lockEpoch !== options.expectedFencingEpoch)
        ) {
          throw new RealmDomainError(
            'STALE_EPOCH',
            `Character "${existingMeta.charName}" lock token or fencing epoch mismatch`,
            409,
          )
        }
      }

      const prevBytes = cloneBlob(existingRow.d2s_bytes, 'characters.d2s_bytes')
      const backupVersionId = this.isValidD2s(prevBytes)
        ? this.insertBackupSnapshotSync(
            charKey,
            existingMeta.charName,
            prevBytes,
            reason,
            updatedAt,
          )
        : null

      this.ctx.db
        .prepare(
          `UPDATE characters SET
             updated_at = ?,
             summary_json = ?,
             d2s_bytes = ?,
             d2s_sha256 = ?,
             fencing_epoch = ?
           WHERE char_key = ?`,
        )
        .run(updatedAt, summaryJson, copy, newSha256, currentEpoch, charKey)

      if (backupVersionId !== null) {
        this.pruneBackupRingSync(charKey)
      }

      const nextMeta: RealmCharacterMeta = {
        ...existingMeta,
        updatedAt,
        summary,
        fencingEpoch: currentEpoch,
      }
      return { meta: nextMeta, backupVersionId, fencingEpoch: currentEpoch }
    })
  }

  async updateMeta(meta: RealmCharacterMeta): Promise<RealmCharacterMeta> {
    const charKey = validatedCanonicalKey(meta.charName)
    const acctKey = validatedCanonicalKey(meta.accountName)
    const summaryJson = JSON.stringify(meta.summary)

    return runImmediateTransaction(this.ctx.db, () => {
      const existing = this.ctx.db
        .prepare('SELECT fencing_epoch FROM characters WHERE char_key = ?')
        .get(charKey)
      if (existing === undefined) {
        throw new RealmDomainError(
          'CHARACTER_NOT_FOUND',
          `Character "${meta.charName}" not found`,
          404,
        )
      }
      const existingEpoch = asNumber(existing.fencing_epoch, 'characters.fencing_epoch')
      const requestedEpoch =
        typeof meta.fencingEpoch === 'number' &&
        Number.isSafeInteger(meta.fencingEpoch) &&
        meta.fencingEpoch >= 0
          ? meta.fencingEpoch
          : 0
      const watermark = getWatermarkEpochSync(this.ctx.db, charKey)
      const finalEpoch = Math.max(existingEpoch, requestedEpoch, watermark)
      if (finalEpoch > watermark) {
        upsertWatermarkEpochSync(this.ctx.db, charKey, finalEpoch)
      }

      this.ctx.db
        .prepare(
          `UPDATE characters SET
             char_name = ?,
             account_key = ?,
             account_name = ?,
             created_at = ?,
             updated_at = ?,
             selected_at = ?,
             player_info_lo = ?,
             player_info_hi = ?,
             summary_json = ?,
             fencing_epoch = ?
           WHERE char_key = ?`,
        )
        .run(
          meta.charName,
          acctKey,
          meta.accountName,
          meta.createdAt,
          meta.updatedAt,
          meta.selectedAt ?? null,
          meta.playerInfoFileTime.lo >>> 0,
          meta.playerInfoFileTime.hi >>> 0,
          summaryJson,
          finalEpoch,
          charKey,
        )
      return { ...meta, fencingEpoch: finalEpoch }
    })
  }

  async touchSelectedAt(
    charName: string,
    accountName: string,
    selectedAt: number,
  ): Promise<RealmCharacterMeta> {
    const charKey = validatedCanonicalKey(charName)
    const expectedAcctKey = canonicalRealmKey(accountName)
    return runImmediateTransaction(this.ctx.db, () => {
      const row = this.ctx.db
        .prepare(
          `SELECT char_name, account_key, account_name, created_at, updated_at, selected_at,
                  player_info_lo, player_info_hi, summary_json, fencing_epoch
           FROM characters
           WHERE char_key = ?`,
        )
        .get(charKey)
      if (row === undefined) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      if (asString(row.account_key, 'characters.account_key') !== expectedAcctKey) {
        throw new RealmDomainError(
          'FORBIDDEN',
          `Character "${charName}" does not belong to account "${accountName}"`,
          403,
        )
      }
      this.ctx.db
        .prepare('UPDATE characters SET selected_at = ? WHERE char_key = ?')
        .run(selectedAt, charKey)
      const meta = this.rowToMeta(row)
      return { ...meta, selectedAt }
    })
  }

  async delete(charName: string): Promise<boolean> {
    const charKey = validatedCanonicalKey(charName)
    return runImmediateTransaction(this.ctx.db, () => {
      // `ON DELETE CASCADE` removes `character_backups` while retaining `character_epoch_watermarks`.
      const res = this.ctx.db.prepare('DELETE FROM characters WHERE char_key = ?').run(charKey)
      return Number(res.changes) > 0
    })
  }

  async listBackups(charName: string): Promise<readonly RealmBackupInfo[]> {
    const charKey = validatedCanonicalKey(charName)
    const rows = this.ctx.db
      .prepare(
        `SELECT version_id, char_name, timestamp_ms, seq, reason, size_bytes
         FROM character_backups
         WHERE char_key = ?
         ORDER BY timestamp_ms DESC, seq DESC, version_id DESC`,
      )
      .all(charKey)
    return rows.map((row) => ({
      versionId: asString(row.version_id, 'character_backups.version_id'),
      charName: asString(row.char_name, 'character_backups.char_name'),
      timestampMs: asNumber(row.timestamp_ms, 'character_backups.timestamp_ms'),
      seq: asNumber(row.seq, 'character_backups.seq'),
      reason: asString(row.reason, 'character_backups.reason'),
      sizeBytes: asNumber(row.size_bytes, 'character_backups.size_bytes'),
    }))
  }

  async readBackup(charName: string, versionId: string): Promise<Uint8Array> {
    // Validate backup versionId syntax FIRST for exact 400 vs 404 parity with FileCharacterStore.
    if (!BACKUP_FILE_RE.test(versionId)) {
      throw new RealmDomainError('BACKUP_NOT_FOUND', `Invalid backup versionId "${versionId}"`, 400)
    }
    const charKey = validatedCanonicalKey(charName)
    const row = this.ctx.db
      .prepare('SELECT d2s_bytes FROM character_backups WHERE char_key = ? AND version_id = ?')
      .get(charKey, versionId)
    if (row === undefined) {
      throw new RealmDomainError(
        'BACKUP_NOT_FOUND',
        `Backup "${versionId}" not found for character "${charName}"`,
        404,
      )
    }
    return cloneBlob(row.d2s_bytes, 'character_backups.d2s_bytes')
  }

  async restoreBackup(
    charName: string,
    versionId: string,
    restoredAt: number,
  ): Promise<SaveCharacterD2sResult> {
    if (!BACKUP_FILE_RE.test(versionId)) {
      throw new RealmDomainError('BACKUP_NOT_FOUND', `Invalid backup versionId "${versionId}"`, 400)
    }
    const charKey = validatedCanonicalKey(charName)

    return runImmediateTransaction(this.ctx.db, () => {
      const backupRow = this.ctx.db
        .prepare('SELECT d2s_bytes FROM character_backups WHERE char_key = ? AND version_id = ?')
        .get(charKey, versionId)
      if (backupRow === undefined) {
        throw new RealmDomainError(
          'BACKUP_NOT_FOUND',
          `Backup "${versionId}" not found for character "${charName}"`,
          404,
        )
      }
      const backupBytes = cloneBlob(backupRow.d2s_bytes, 'character_backups.d2s_bytes')
      validateRealmD2sBytes(backupBytes, this.ctx.tables)

      const existingRow = this.ctx.db
        .prepare(
          `SELECT char_name, account_name, created_at, updated_at, selected_at,
                  player_info_lo, player_info_hi, summary_json, d2s_bytes, fencing_epoch
           FROM characters
           WHERE char_key = ?`,
        )
        .get(charKey)
      if (existingRow === undefined) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      const existingMeta = this.rowToMeta(existingRow)
      const prevBytes = cloneBlob(existingRow.d2s_bytes, 'characters.d2s_bytes')

      // Only snapshot live bytes if valid so corrupt live bytes can never evict the last valid backup!
      const backupVersionId = this.isValidD2s(prevBytes)
        ? this.insertBackupSnapshotSync(
            charKey,
            existingMeta.charName,
            prevBytes,
            'pre_rollback',
            restoredAt,
          )
        : null

      const summary = charSummaryToJson(extractCharSummaryFromD2s(backupBytes, this.ctx.tables))
      const summaryJson = JSON.stringify(summary)
      const restoredSha256 = sha256Hex(backupBytes)
      const fencingEpoch = Math.max(
        existingMeta.fencingEpoch ?? 0,
        getWatermarkEpochSync(this.ctx.db, charKey),
      )

      this.ctx.db
        .prepare(
          `UPDATE characters SET
             updated_at = ?,
             summary_json = ?,
             d2s_bytes = ?,
             d2s_sha256 = ?,
             fencing_epoch = ?
           WHERE char_key = ?`,
        )
        .run(restoredAt, summaryJson, backupBytes, restoredSha256, fencingEpoch, charKey)

      if (backupVersionId !== null) {
        this.pruneBackupRingSync(charKey)
      }

      const nextMeta: RealmCharacterMeta = {
        ...existingMeta,
        updatedAt: restoredAt,
        summary,
        fencingEpoch,
      }
      return {
        meta: nextMeta,
        backupVersionId,
        fencingEpoch,
      }
    })
  }

  /** Direct backup insert helper for lossless offline migrations preserving exact version IDs. */
  insertBackupRowDirect(input: DirectBackupInsertInput): void {
    const charKey = validatedCanonicalKey(input.charName)
    const copy = new Uint8Array(input.d2sBytes)
    const digest = sha256Hex(copy)
    this.ctx.db
      .prepare(
        `INSERT INTO character_backups (
           char_key, version_id, char_name, timestamp_ms, seq,
           reason, size_bytes, d2s_bytes, d2s_sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(char_key, version_id) DO UPDATE SET
           char_name = excluded.char_name,
           timestamp_ms = excluded.timestamp_ms,
           seq = excluded.seq,
           reason = excluded.reason,
           size_bytes = excluded.size_bytes,
           d2s_bytes = excluded.d2s_bytes,
           d2s_sha256 = excluded.d2s_sha256`,
      )
      .run(
        charKey,
        input.versionId,
        input.charName,
        input.timestampMs,
        input.seq,
        input.reason,
        copy.byteLength,
        copy,
        digest,
      )
  }

  /** Returns all tracked epoch watermarks (`char_key -> fencing_epoch`). */
  listEpochWatermarks(): ReadonlyMap<string, number> {
    const rows = this.ctx.db
      .prepare('SELECT char_key, fencing_epoch FROM character_epoch_watermarks ORDER BY char_key ASC')
      .all()
    const out = new Map<string, number>()
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      out.set(
        asString(row.char_key, 'character_epoch_watermarks.char_key'),
        asNumber(row.fencing_epoch, 'character_epoch_watermarks.fencing_epoch'),
      )
    }
    return out
  }

  /** Monotonically advances an epoch watermark and syncs `characters.fencing_epoch` (used by migrations). */
  setEpochWatermark(charKey: string, fencingEpoch: number): void {
    const safeEpoch = Number.isSafeInteger(fencingEpoch) && fencingEpoch >= 0 ? fencingEpoch : 0
    if (safeEpoch === 0) return
    const key = canonicalRealmKey(charKey)
    upsertWatermarkEpochSync(this.ctx.db, key, safeEpoch)
    this.ctx.db
      .prepare('UPDATE characters SET fencing_epoch = MAX(fencing_epoch, ?) WHERE char_key = ?')
      .run(safeEpoch, key)
  }

  /**
   * Verifies live `.d2s` integrity (both SHA-256 and 1.13c `.d2s` parse) for `charKey`; if
   * corrupt, restores the newest valid backup atomically.
   */
  verifyOrRestoreLatestBackupByCharKey(
    charKey: string,
    restoredAt: number,
  ): { readonly d2sValid: boolean; readonly restoredBackupId?: string | undefined } {
    const row = this.ctx.db
      .prepare('SELECT char_name, d2s_bytes, d2s_sha256 FROM characters WHERE char_key = ?')
      .get(charKey)
    if (row === undefined) {
      return { d2sValid: true }
    }
    const liveBytes = cloneBlob(row.d2s_bytes, 'characters.d2s_bytes')
    const storedHash = asString(row.d2s_sha256, 'characters.d2s_sha256')
    if (sha256Hex(liveBytes) === storedHash && this.isValidD2s(liveBytes)) {
      return { d2sValid: true }
    }

    const backups = this.ctx.db
      .prepare(
        `SELECT version_id, d2s_bytes, d2s_sha256
         FROM character_backups
         WHERE char_key = ?
         ORDER BY timestamp_ms DESC, seq DESC, version_id DESC`,
      )
      .all(charKey)
    for (let i = 0; i < backups.length; i++) {
      const b = backups[i]!
      const candidateBytes = cloneBlob(b.d2s_bytes, 'character_backups.d2s_bytes')
      const candidateHash = asString(b.d2s_sha256, 'character_backups.d2s_sha256')
      if (sha256Hex(candidateBytes) !== candidateHash || !this.isValidD2s(candidateBytes)) {
        continue
      }
      const versionId = asString(b.version_id, 'character_backups.version_id')
      const summary = charSummaryToJson(extractCharSummaryFromD2s(candidateBytes, this.ctx.tables))
      this.ctx.db
        .prepare(
          `UPDATE characters SET
             updated_at = ?,
             summary_json = ?,
             d2s_bytes = ?,
             d2s_sha256 = ?
           WHERE char_key = ?`,
        )
        .run(restoredAt, JSON.stringify(summary), candidateBytes, candidateHash, charKey)
      return { d2sValid: false, restoredBackupId: versionId }
    }
    return { d2sValid: false }
  }
}

// ─── SqliteCharacterLockStore ────────────────────────────────────────────────

export class SqliteCharacterLockStore implements CharacterLockStore {
  private readonly ctx: SqliteStorageContext
  private readonly characters: SqliteCharacterStore

  constructor(ctx: SqliteStorageContext, characters: SqliteCharacterStore) {
    this.ctx = ctx
    this.characters = characters
  }

  private rowToLockInfo(row: Record<string, SQLOutputValue>): CharacterLockInfo {
    const rawState = asString(row.state, 'character_locks.state')
    const rawOwner = asString(row.owner_kind, 'character_locks.owner_kind')
    if (!isValidLockState(rawState) || !isValidLockOwner(rawOwner)) {
      throw new RealmDomainError('STORAGE_ERROR', 'Malformed character lock row', 500)
    }
    const gameId = asOptionalNumber(row.game_id)
    const workerId = asOptionalNumber(row.worker_id)
    const nodeId = asOptionalString(row.node_id)
    const fencingEpoch = asNumber(row.fencing_epoch, 'character_locks.fencing_epoch')
    const expiresAt = asOptionalNumber(row.expires_at)
    const leaseExpiresAt = asOptionalNumber(row.lease_expires_at)
    const pendingAdminHold = asNumber(row.pending_admin_hold, 'character_locks.pending_admin_hold') !== 0
    const adminHoldToken = asOptionalString(row.admin_hold_token)

    return {
      charName: asString(row.char_name, 'character_locks.char_name'),
      accountName: asString(row.account_name, 'character_locks.account_name'),
      state: rawState,
      owner: rawOwner,
      bootId: asString(row.boot_id, 'character_locks.boot_id'),
      lockToken: asString(row.lock_token, 'character_locks.lock_token'),
      acquiredAt: asNumber(row.acquired_at, 'character_locks.acquired_at'),
      ...(gameId !== undefined ? { gameId } : {}),
      ...(workerId !== undefined ? { workerId } : {}),
      ...(nodeId !== undefined ? { nodeId } : {}),
      fencingEpoch,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(leaseExpiresAt !== undefined ? { leaseExpiresAt } : {}),
      ...(pendingAdminHold ? { pendingAdminHold: true } : {}),
      ...(pendingAdminHold && adminHoldToken !== undefined ? { adminHoldToken } : {}),
    }
  }

  async getCharLock(charName: string): Promise<CharacterLockInfo | null> {
    const charKey = validatedCanonicalKey(charName)
    const row = this.ctx.db
      .prepare('SELECT * FROM character_locks WHERE char_key = ?')
      .get(charKey)
    if (row === undefined) return null
    return this.rowToLockInfo(row)
  }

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
    const charKey = validatedCanonicalKey(charName)
    const owner: RealmCharLockOwnerKind =
      input.owner ?? (input.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')

    return runImmediateTransaction(this.ctx.db, () => {
      const existing = this.ctx.db
        .prepare('SELECT char_key FROM character_locks WHERE char_key = ?')
        .get(charKey)
      if (existing !== undefined) {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${charName}" is currently locked`,
          409,
        )
      }

      const nextEpoch = allocateNextEpochSync(this.ctx.db, charKey, 0)
      const nodeId = input.nodeId ?? null
      const leaseExpiresAt = input.leaseExpiresAt ?? null

      this.ctx.db
        .prepare(
          `INSERT INTO character_locks (
             char_key, char_name, account_name, state, owner_kind,
             boot_id, lock_token, acquired_at, game_id, worker_id,
             node_id, fencing_epoch, expires_at, lease_expires_at,
             pending_admin_hold, admin_hold_token
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
        )
        .run(
          charKey,
          charName,
          input.accountName,
          input.state,
          owner,
          input.bootId,
          input.lockToken,
          input.acquiredAt,
          input.gameId ?? null,
          input.workerId ?? null,
          nodeId,
          nextEpoch,
          input.expiresAt ?? null,
          leaseExpiresAt,
        )

      return {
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
    })
  }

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
    const charKey = validatedCanonicalKey(charName)
    return runImmediateTransaction(this.ctx.db, () => {
      const existingRow = this.ctx.db
        .prepare('SELECT * FROM character_locks WHERE char_key = ?')
        .get(charKey)
      if (existingRow === undefined) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot transition lock for "${charName}": lock missing or token mismatch`,
          409,
        )
      }
      const existing = this.rowToLockInfo(existingRow)
      if (existing.lockToken !== expectedToken) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot transition lock for "${charName}": lock missing or token mismatch`,
          409,
        )
      }

      const owner: RealmCharLockOwnerKind =
        nextState.owner ?? (nextState.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')
      const nextToken = nextState.lockToken ?? existing.lockToken
      const enteringMaintenance = nextState.state === 'admin_maintenance'

      let nextPendingHold = false
      let nextHoldToken: string | undefined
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
      // on entering admin_maintenance, clear nodeId/leaseExpiresAt/pendingAdminHold and bump epoch!
      const nextEpoch = enteringMaintenance
        ? allocateNextEpochSync(this.ctx.db, charKey, existing.fencingEpoch ?? 0)
        : (existing.fencingEpoch ?? 1)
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
      const nextGameId =
        nextState.gameId !== undefined
          ? nextState.gameId
          : !enteringMaintenance
            ? existing.gameId
            : undefined
      const nextWorkerId =
        nextState.workerId !== undefined
          ? nextState.workerId
          : !enteringMaintenance
            ? existing.workerId
            : undefined
      const nextExpiresAt = nextState.expiresAt
      const nextAcquiredAt = nextState.acquiredAt ?? existing.acquiredAt

      this.ctx.db
        .prepare(
          `UPDATE character_locks SET
             state = ?,
             owner_kind = ?,
             lock_token = ?,
             acquired_at = ?,
             game_id = ?,
             worker_id = ?,
             node_id = ?,
             fencing_epoch = ?,
             expires_at = ?,
             lease_expires_at = ?,
             pending_admin_hold = ?,
             admin_hold_token = ?
           WHERE char_key = ?`,
        )
        .run(
          nextState.state,
          owner,
          nextToken,
          nextAcquiredAt,
          nextGameId ?? null,
          nextWorkerId ?? null,
          nextNodeId ?? null,
          nextEpoch,
          nextExpiresAt ?? null,
          nextLeaseExpiresAt ?? null,
          nextPendingHold ? 1 : 0,
          nextPendingHold && nextHoldToken !== undefined ? nextHoldToken : null,
          charKey,
        )

      return {
        charName: existing.charName,
        accountName: existing.accountName,
        state: nextState.state,
        owner,
        bootId: existing.bootId,
        lockToken: nextToken,
        acquiredAt: nextAcquiredAt,
        ...(nextGameId !== undefined ? { gameId: nextGameId } : {}),
        ...(nextWorkerId !== undefined ? { workerId: nextWorkerId } : {}),
        ...(nextNodeId !== undefined ? { nodeId: nextNodeId } : {}),
        fencingEpoch: nextEpoch,
        ...(nextExpiresAt !== undefined ? { expiresAt: nextExpiresAt } : {}),
        ...(nextLeaseExpiresAt !== undefined ? { leaseExpiresAt: nextLeaseExpiresAt } : {}),
        ...(nextPendingHold ? { pendingAdminHold: true } : {}),
        ...(nextPendingHold && nextHoldToken !== undefined ? { adminHoldToken: nextHoldToken } : {}),
      }
    })
  }

  /** Convenience alias matching `FileCharacterLockStore.transitionLockOwner`. */
  transitionLockOwner(
    charName: string,
    expectedToken: string,
    nextState: TransitionCharLockInput,
  ): Promise<CharacterLockInfo> {
    return this.transitionCharLock(charName, expectedToken, nextState)
  }

  async setPendingAdminHold(
    charName: string,
    pending: boolean,
    adminHoldToken?: string,
  ): Promise<CharacterLockInfo> {
    const charKey = validatedCanonicalKey(charName)
    return runImmediateTransaction(this.ctx.db, () => {
      const existingRow = this.ctx.db
        .prepare('SELECT * FROM character_locks WHERE char_key = ?')
        .get(charKey)
      if (existingRow === undefined) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot set admin hold: "${charName}" is not locked`,
          409,
        )
      }
      const existing = this.rowToLockInfo(existingRow)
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

      const nextPending = pending && adminHoldToken !== undefined
      this.ctx.db
        .prepare(
          `UPDATE character_locks SET
             pending_admin_hold = ?,
             admin_hold_token = ?
           WHERE char_key = ?`,
        )
        .run(nextPending ? 1 : 0, nextPending ? adminHoldToken! : null, charKey)

      return {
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
        ...(nextPending ? { pendingAdminHold: true, adminHoldToken: adminHoldToken! } : {}),
      }
    })
  }

  async releaseCharLock(charName: string, ownerToken: string): Promise<boolean> {
    const charKey = validatedCanonicalKey(charName)
    return runImmediateTransaction(this.ctx.db, () => {
      const existingRow = this.ctx.db
        .prepare('SELECT * FROM character_locks WHERE char_key = ?')
        .get(charKey)
      if (existingRow === undefined) return false
      const existing = this.rowToLockInfo(existingRow)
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
          this.ctx.recordError()
          throw new RealmDomainError(
            'STORAGE_ERROR',
            `Cannot hand off lock for "${charName}": missing distinct adminHoldToken`,
            500,
          )
        }
        const nextEpoch = allocateNextEpochSync(this.ctx.db, charKey, existing.fencingEpoch ?? 0)
        this.ctx.db
          .prepare(
            `UPDATE character_locks SET
               state = 'admin_maintenance',
               owner_kind = 'admin_maintenance',
               lock_token = ?,
               game_id = NULL,
               worker_id = NULL,
               node_id = NULL,
               fencing_epoch = ?,
               expires_at = NULL,
               lease_expires_at = NULL,
               pending_admin_hold = 0,
               admin_hold_token = NULL
             WHERE char_key = ?`,
          )
          .run(existing.adminHoldToken, nextEpoch, charKey)
        return false
      }
      this.ctx.db.prepare('DELETE FROM character_locks WHERE char_key = ?').run(charKey)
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
    const charKey = validatedCanonicalKey(charName)
    return runImmediateTransaction(this.ctx.db, () => {
      const existingRow = this.ctx.db
        .prepare('SELECT * FROM character_locks WHERE char_key = ?')
        .get(charKey)
      if (existingRow === undefined) {
        throw new RealmDomainError(
          'LOCK_TOKEN_MISMATCH',
          `Cannot renew lock for "${charName}": lock not found`,
          409,
        )
      }
      const existing = this.rowToLockInfo(existingRow)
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
      this.ctx.db
        .prepare('UPDATE character_locks SET lease_expires_at = ? WHERE char_key = ?')
        .run(newLeaseExpiresAt, charKey)
      return {
        ...existing,
        leaseExpiresAt: newLeaseExpiresAt,
      }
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
    return runImmediateTransaction(this.ctx.db, () => {
      const selectStmt = this.ctx.db.prepare('SELECT * FROM character_locks WHERE char_key = ?')
      const updateStmt = this.ctx.db.prepare(
        'UPDATE character_locks SET lease_expires_at = ? WHERE char_key = ?',
      )
      const results: RenewCharLockBatchResult[] = []

      for (let i = 0; i < items.length; i++) {
        const item = items[i]!
        const charKey = canonicalRealmKey(item.charName)
        const existingRow = selectStmt.get(charKey)
        if (existingRow === undefined) {
          results.push({ charName: item.charName, ok: false, code: 'LOCK_MISSING' })
          continue
        }
        const existing = this.rowToLockInfo(existingRow)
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
        updateStmt.run(item.newLeaseExpiresAt, charKey)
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
   * Reclaims expired or dead-node locks atomically with strict `AND` semantics (Audit C4):
   * - Never touches `admin_maintenance` locks.
   * - If `nodeId` is specified without `expiredBeforeMs`, REQUIRES explicit `ignoreLeaseExpiry: true`
   *   (fail-closed `RangeError` otherwise, preventing premature split-brain unlock on heartbeat timeout).
   * - Bumps `fencing_epoch` on every reclaimed lock (both `character_epoch_watermarks` & `characters`).
   * - If a matched lock has `pendingAdminHold === true` with a valid distinct `adminHoldToken`,
   *   transitions it IN-PLACE to `admin_maintenance` (`handedOffToAdmin: true`, zero unlock gap!).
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

    return runImmediateTransaction(this.ctx.db, () => {
      let rows: Record<string, SQLOutputValue>[]
      if (hasNode && ignoreLease) {
        rows = this.ctx.db
          .prepare(
            `SELECT * FROM character_locks
             WHERE state != 'admin_maintenance'
               AND node_id = ?
             ORDER BY char_key ASC`,
          )
          .all(filter.nodeId!)
      } else if (hasNode && hasExpired) {
        rows = this.ctx.db
          .prepare(
            `SELECT * FROM character_locks
             WHERE state != 'admin_maintenance'
               AND node_id = ?
               AND lease_expires_at IS NOT NULL
               AND lease_expires_at <= ?
             ORDER BY char_key ASC`,
          )
          .all(filter.nodeId!, filter.expiredBeforeMs!)
      } else {
        rows = this.ctx.db
          .prepare(
            `SELECT * FROM character_locks
             WHERE state != 'admin_maintenance'
               AND lease_expires_at IS NOT NULL
               AND lease_expires_at <= ?
             ORDER BY char_key ASC`,
          )
          .all(filter.expiredBeforeMs!)
      }

      const handoffStmt = this.ctx.db.prepare(
        `UPDATE character_locks SET
           state = 'admin_maintenance',
           owner_kind = 'admin_maintenance',
           lock_token = ?,
           game_id = NULL,
           worker_id = NULL,
           node_id = NULL,
           fencing_epoch = ?,
           expires_at = NULL,
           lease_expires_at = NULL,
           pending_admin_hold = 0,
           admin_hold_token = NULL
         WHERE char_key = ?`,
      )
      const deleteStmt = this.ctx.db.prepare('DELETE FROM character_locks WHERE char_key = ?')

      const reclaimed: ReclaimedLockEntry[] = []
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const charKey = asString(row.char_key, 'character_locks.char_key')
        const info = this.rowToLockInfo(row)
        const previousEpoch = info.fencingEpoch ?? 0
        const newEpoch = allocateNextEpochSync(this.ctx.db, charKey, previousEpoch)

        const canHandOff =
          info.pendingAdminHold === true &&
          typeof info.adminHoldToken === 'string' &&
          info.adminHoldToken.trim().length > 0 &&
          info.adminHoldToken !== info.lockToken

        if (canHandOff) {
          handoffStmt.run(info.adminHoldToken!, newEpoch, charKey)
          reclaimed.push({
            charName: info.charName,
            accountName: info.accountName,
            lockToken: info.lockToken,
            ...(info.nodeId !== undefined ? { nodeId: info.nodeId } : {}),
            ...(info.gameId !== undefined ? { gameId: info.gameId } : {}),
            previousEpoch,
            newEpoch,
            handedOffToAdmin: true,
            adminHoldToken: info.adminHoldToken!,
          })
        } else {
          deleteStmt.run(charKey)
          reclaimed.push({
            charName: info.charName,
            accountName: info.accountName,
            lockToken: info.lockToken,
            ...(info.nodeId !== undefined ? { nodeId: info.nodeId } : {}),
            ...(info.gameId !== undefined ? { gameId: info.gameId } : {}),
            previousEpoch,
            newEpoch,
            handedOffToAdmin: false,
          })
        }
      }

      return reclaimed
    })
  }

  async listLocks(): Promise<readonly CharacterLockInfo[]> {
    const rows = this.ctx.db
      .prepare('SELECT * FROM character_locks ORDER BY char_key ASC')
      .all()
    return rows.map((r) => this.rowToLockInfo(r))
  }

  async recoverStaleLocks(currentProcessBootId: string): Promise<readonly StaleLockRecoveryEntry[]> {
    const nowMs = this.ctx.clock.nowMs()
    const recovered = runImmediateTransaction(this.ctx.db, () => {
      const staleRows = this.ctx.db
        .prepare('SELECT * FROM character_locks WHERE boot_id != ? ORDER BY char_key ASC')
        .all(currentProcessBootId)
      const deleteStmt = this.ctx.db.prepare('DELETE FROM character_locks WHERE char_key = ?')
      const out: StaleLockRecoveryEntry[] = []

      for (let i = 0; i < staleRows.length; i++) {
        const row = staleRows[i]!
        const charKey = asString(row.char_key, 'character_locks.char_key')
        const info = this.rowToLockInfo(row)
        allocateNextEpochSync(this.ctx.db, charKey, info.fencingEpoch ?? 0)

        let integrity: { readonly d2sValid: boolean; readonly restoredBackupId?: string | undefined }
        try {
          integrity = this.characters.verifyOrRestoreLatestBackupByCharKey(charKey, nowMs)
        } catch {
          this.ctx.recordError()
          integrity = { d2sValid: false }
        }

        deleteStmt.run(charKey)

        const warning = integrity.d2sValid
          ? `Recovered stale ${info.state} lock for "${info.charName}" (oldBootId=${info.bootId})`
          : integrity.restoredBackupId !== undefined
            ? `Recovered stale ${info.state} lock for "${info.charName}" (oldBootId=${info.bootId}) and restored backup ${integrity.restoredBackupId}`
            : `Recovered stale ${info.state} lock for "${info.charName}" (oldBootId=${info.bootId}); live .d2s corrupt with no valid backup`

        out.push({
          charName: info.charName,
          oldBootId: info.bootId,
          state: info.state,
          ...(info.gameId !== undefined ? { gameId: info.gameId } : {}),
          acquiredAt: info.acquiredAt,
          d2sValid: integrity.d2sValid,
          ...(integrity.restoredBackupId !== undefined
            ? { restoredBackupId: integrity.restoredBackupId }
            : {}),
          warning,
        })
      }

      return out
    })

    if (this.ctx.onRecoveryWarning !== undefined) {
      for (let i = 0; i < recovered.length; i++) {
        this.ctx.onRecoveryWarning(recovered[i]!)
      }
    }
    return recovered
  }
}

// ─── SqliteLadderStore ───────────────────────────────────────────────────────

export class SqliteLadderStore implements LadderStore {
  private readonly ctx: SqliteStorageContext

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
  }

  private rowToStoredEntry(row: Record<string, SQLOutputValue>): RealmLadderStoredEntry {
    const modeRaw = asString(row.mode, 'ladder_entries.mode')
    if (!VALID_LADDER_MODES.has(modeRaw)) {
      throw new RealmDomainError('STORAGE_ERROR', `Invalid ladder mode "${modeRaw}"`, 500)
    }
    const progression = asOptionalNumber(row.progression)
    return {
      mode: modeRaw as RealmLadderMode,
      name: asString(row.name, 'ladder_entries.name'),
      charClass: asNumber(row.char_class, 'ladder_entries.char_class') as CharClassId,
      level: asNumber(row.level, 'ladder_entries.level'),
      experience: asNumber(row.experience, 'ladder_entries.experience') >>> 0,
      hardcore: asNumber(row.hardcore, 'ladder_entries.hardcore') !== 0,
      dead: asNumber(row.dead, 'ladder_entries.dead') !== 0,
      expansion: asNumber(row.expansion, 'ladder_entries.expansion') !== 0,
      ladder: asNumber(row.ladder, 'ladder_entries.ladder') !== 0,
      ...(progression !== undefined ? { progression } : {}),
      updatedAt: asNumber(row.updated_at, 'ladder_entries.updated_at'),
    }
  }

  async upsertEntry(entry: RealmLadderStoredEntry): Promise<void> {
    const charKey = canonicalRealmKey(entry.name)
    const normalizedExp = entry.experience >>> 0
    runImmediateTransaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `INSERT INTO ladder_entries (
             mode, char_key, name, char_class, level, experience,
             hardcore, dead, expansion, ladder, progression, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(mode, char_key) DO UPDATE SET
             name = excluded.name,
             char_class = excluded.char_class,
             level = excluded.level,
             experience = excluded.experience,
             hardcore = excluded.hardcore,
             dead = excluded.dead,
             expansion = excluded.expansion,
             ladder = excluded.ladder,
             progression = excluded.progression,
             updated_at = excluded.updated_at`,
        )
        .run(
          entry.mode,
          charKey,
          entry.name,
          entry.charClass,
          entry.level,
          normalizedExp,
          entry.hardcore ? 1 : 0,
          entry.dead ? 1 : 0,
          entry.expansion ? 1 : 0,
          entry.ladder ? 1 : 0,
          entry.progression ?? null,
          entry.updatedAt,
        )
    })
  }

  async removeEntry(charName: string, mode?: RealmLadderMode): Promise<number> {
    const charKey = canonicalRealmKey(charName)
    return runImmediateTransaction(this.ctx.db, () => {
      const res =
        mode !== undefined
          ? this.ctx.db
              .prepare('DELETE FROM ladder_entries WHERE mode = ? AND char_key = ?')
              .run(mode, charKey)
          : this.ctx.db
              .prepare('DELETE FROM ladder_entries WHERE char_key = ?')
              .run(charKey)
      return Number(res.changes)
    })
  }

  async query(filter: RealmLadderQuery): Promise<RealmLadderQueryResult> {
    // Same arithmetic as the shared `queryLadderEntries` used by the file and memory stores, so
    // out-of-range paging yields the same page on every backend: a NaN offset or limit, or an
    // offset at or beyond the end, selects nothing (as `Array.prototype.slice` does there).
    const offset = Math.max(0, Math.trunc(filter.offset ?? 0))
    const limit = Math.max(
      0,
      Math.min(MAX_LADDER_LIMIT, Math.trunc(filter.limit ?? DEFAULT_LADDER_LIMIT)),
    )

    const countRow =
      filter.charClass !== undefined
        ? this.ctx.db
            .prepare('SELECT COUNT(*) AS cnt FROM ladder_entries WHERE mode = ? AND char_class = ?')
            .get(filter.mode, filter.charClass)
        : this.ctx.db
            .prepare('SELECT COUNT(*) AS cnt FROM ladder_entries WHERE mode = ?')
            .get(filter.mode)
    const total = countRow !== undefined ? asNumber(countRow.cnt, 'ladder_entries.count') : 0
    // The negated comparisons are deliberate: they are also true for NaN, which must never
    // reach the SQL `LIMIT ? OFFSET ?` bindings.
    if (!(limit > 0) || !(offset < total)) {
      return { entries: [], total }
    }

    const rows =
      filter.charClass !== undefined
        ? this.ctx.db
            .prepare(
              `SELECT * FROM ladder_entries
               WHERE mode = ? AND char_class = ?
               ORDER BY level DESC, experience DESC, updated_at ASC, char_key ASC
               LIMIT ? OFFSET ?`,
            )
            .all(filter.mode, filter.charClass, limit, offset)
        : this.ctx.db
            .prepare(
              `SELECT * FROM ladder_entries
               WHERE mode = ?
               ORDER BY level DESC, experience DESC, updated_at ASC, char_key ASC
               LIMIT ? OFFSET ?`,
            )
            .all(filter.mode, limit, offset)

    const entries: RealmLadderEntry[] = rows.map((row, idx) => {
      const item = this.rowToStoredEntry(row)
      const title = resolveCharacterTitle113c(
        item.expansion,
        item.hardcore,
        item.charClass,
        item.progression ?? 0,
      )
      return {
        rank: offset + idx + 1,
        name: item.name,
        charClass: item.charClass,
        level: item.level,
        experience: item.experience,
        hardcore: item.hardcore,
        dead: item.dead,
        expansion: item.expansion,
        ladder: item.ladder,
        ...(title !== undefined ? { title } : {}),
        updatedAt: item.updatedAt,
      }
    })
    return { entries, total }
  }

  async replaceAll(entries: readonly RealmLadderStoredEntry[]): Promise<void> {
    const dedup = new Map<string, RealmLadderStoredEntry>()
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      dedup.set(`${entry.mode}:${canonicalRealmKey(entry.name)}`, entry)
    }

    runImmediateTransaction(this.ctx.db, () => {
      this.ctx.db.prepare('DELETE FROM ladder_entries').run()
      const insertStmt = this.ctx.db.prepare(
        `INSERT INTO ladder_entries (
           mode, char_key, name, char_class, level, experience,
           hardcore, dead, expansion, ladder, progression, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const entry of dedup.values()) {
        insertStmt.run(
          entry.mode,
          canonicalRealmKey(entry.name),
          entry.name,
          entry.charClass,
          entry.level,
          entry.experience >>> 0,
          entry.hardcore ? 1 : 0,
          entry.dead ? 1 : 0,
          entry.expansion ? 1 : 0,
          entry.ladder ? 1 : 0,
          entry.progression ?? null,
          entry.updatedAt,
        )
      }
    })
  }

  async getAll(): Promise<readonly RealmLadderStoredEntry[]> {
    const rows = this.ctx.db
      .prepare(
        `SELECT * FROM ladder_entries
         ORDER BY level DESC, experience DESC, updated_at ASC, char_key ASC`,
      )
      .all()
    return rows.map((r) => this.rowToStoredEntry(r))
  }
}

// ─── SqliteSessionStore ──────────────────────────────────────────────────────

export class SqliteSessionStore implements SessionStore {
  private readonly ctx: SqliteStorageContext

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
  }

  private rowToSession(row: Record<string, SQLOutputValue>): RealmSessionRecord {
    const selectedCharName = asOptionalString(row.selected_char_name)
    return {
      token: asString(row.token, 'sessions.token'),
      accountName: asString(row.account_name, 'sessions.account_name'),
      createdAt: asNumber(row.created_at, 'sessions.created_at'),
      expiresAt: asNumber(row.expires_at, 'sessions.expires_at'),
      lastSeenAt: asNumber(row.last_seen_at, 'sessions.last_seen_at'),
      ...(selectedCharName !== undefined ? { selectedCharName } : {}),
    }
  }

  async get(token: string): Promise<RealmSessionRecord | null> {
    if (typeof token !== 'string' || token.length === 0) return null
    const tokenHash = hashSessionToken(token)
    const row = this.ctx.db
      .prepare('SELECT * FROM sessions WHERE token_hash = ?')
      .get(tokenHash)
    if (row === undefined) return null
    const rec = this.rowToSession(row)
    if (!constantTimeStringEquals(rec.token, token)) return null
    return rec
  }

  async set(record: RealmSessionRecord): Promise<void> {
    const normalized = normalizeSessionRecord(record)
    if (normalized === null) {
      throw new RealmDomainError('BAD_REQUEST', 'Invalid session record', 400)
    }
    const tokenHash = hashSessionToken(normalized.token)
    const acctKey = canonicalRealmKey(normalized.accountName)
    runImmediateTransaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `INSERT INTO sessions (
             token_hash, token, account_key, account_name,
             created_at, expires_at, last_seen_at, selected_char_name
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(token_hash) DO UPDATE SET
             token = excluded.token,
             account_key = excluded.account_key,
             account_name = excluded.account_name,
             created_at = excluded.created_at,
             expires_at = excluded.expires_at,
             last_seen_at = excluded.last_seen_at,
             selected_char_name = excluded.selected_char_name`,
        )
        .run(
          tokenHash,
          normalized.token,
          acctKey,
          normalized.accountName,
          normalized.createdAt,
          normalized.expiresAt,
          normalized.lastSeenAt,
          normalized.selectedCharName ?? null,
        )
    })
  }

  async delete(token: string): Promise<boolean> {
    if (typeof token !== 'string' || token.length === 0) return false
    const tokenHash = hashSessionToken(token)
    return runImmediateTransaction(this.ctx.db, () => {
      const row = this.ctx.db
        .prepare('SELECT token FROM sessions WHERE token_hash = ?')
        .get(tokenHash)
      if (row === undefined) return false
      const storedToken = asString(row.token, 'sessions.token')
      if (!constantTimeStringEquals(storedToken, token)) return false
      const res = this.ctx.db
        .prepare('DELETE FROM sessions WHERE token_hash = ?')
        .run(tokenHash)
      return Number(res.changes) > 0
    })
  }

  async deleteAllForAccount(accountName: string): Promise<number> {
    const acctKey = canonicalRealmKey(accountName)
    return runImmediateTransaction(this.ctx.db, () => {
      const res = this.ctx.db
        .prepare('DELETE FROM sessions WHERE account_key = ?')
        .run(acctKey)
      return Number(res.changes)
    })
  }

  async listByAccount(accountName: string): Promise<readonly RealmSessionRecord[]> {
    const acctKey = canonicalRealmKey(accountName)
    const rows = this.ctx.db
      .prepare('SELECT * FROM sessions WHERE account_key = ? ORDER BY created_at ASC, token_hash ASC')
      .all(acctKey)
    return rows.map((r) => this.rowToSession(r))
  }

  async listAll(): Promise<readonly RealmSessionRecord[]> {
    const rows = this.ctx.db
      .prepare('SELECT * FROM sessions ORDER BY created_at ASC, token_hash ASC')
      .all()
    return rows.map((r) => this.rowToSession(r))
  }

  async pruneExpired(nowMs: number): Promise<number> {
    if (typeof nowMs !== 'number' || Number.isNaN(nowMs)) return 0
    return runImmediateTransaction(this.ctx.db, () => {
      const res = this.ctx.db
        .prepare('DELETE FROM sessions WHERE expires_at <= ?')
        .run(nowMs)
      return Number(res.changes)
    })
  }
}

// ─── SqliteSocialStore ───────────────────────────────────────────────────────

export class SqliteSocialStore implements SocialStore {
  private readonly ctx: SqliteStorageContext

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
  }

  private rowToSocial(row: Record<string, SQLOutputValue>): RealmSocialRecord {
    const accountName = asString(row.account_name, 'social_records.account_name')
    const updatedAt = asNumber(row.updated_at, 'social_records.updated_at')
    let friends: unknown
    let squelched: unknown
    try {
      friends = JSON.parse(asString(row.friends_json, 'social_records.friends_json'))
      squelched = JSON.parse(asString(row.squelched_json, 'social_records.squelched_json'))
    } catch {
      throw new RealmDomainError('STORAGE_ERROR', 'Malformed social record JSON', 500)
    }
    if (!isNonEmptyStringArray(friends) || !isNonEmptyStringArray(squelched)) {
      throw new RealmDomainError('STORAGE_ERROR', 'Malformed social record payload', 500)
    }
    return {
      accountName,
      friends: [...friends],
      squelched: [...squelched],
      updatedAt,
    }
  }

  withSocialLock<T>(accountName: string, fn: () => Promise<T>): Promise<T> {
    const key = validatedCanonicalKey(accountName)
    return this.ctx.mutex.runExclusive(`social:${key}`, fn)
  }

  async get(accountName: string): Promise<RealmSocialRecord | null> {
    const key = validatedCanonicalKey(accountName)
    const row = this.ctx.db
      .prepare('SELECT * FROM social_records WHERE account_key = ?')
      .get(key)
    if (row === undefined) return null
    return this.rowToSocial(row)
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
    const key = validatedCanonicalKey(record.accountName)
    const normalized: RealmSocialRecord = {
      accountName: record.accountName,
      friends: [...record.friends],
      squelched: [...record.squelched],
      updatedAt: record.updatedAt,
    }
    const friendsJson = JSON.stringify(normalized.friends)
    const squelchedJson = JSON.stringify(normalized.squelched)
    const envelopeSerialized = `${JSON.stringify({ schemaVersion: 1, ...normalized }, null, 2)}\n`
    if (Buffer.byteLength(envelopeSerialized, 'utf8') > MAX_SOCIAL_FILE_BYTES) {
      this.ctx.recordError()
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Oversized social record (exceeds ${MAX_SOCIAL_FILE_BYTES} bytes)`,
        500,
      )
    }

    runImmediateTransaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `INSERT INTO social_records (
             account_key, account_name, friends_json, squelched_json, updated_at
           ) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(account_key) DO UPDATE SET
             account_name = excluded.account_name,
             friends_json = excluded.friends_json,
             squelched_json = excluded.squelched_json,
             updated_at = excluded.updated_at`,
        )
        .run(key, normalized.accountName, friendsJson, squelchedJson, normalized.updatedAt)
    })
    return normalized
  }

  async listAll(): Promise<readonly RealmSocialRecord[]> {
    const rows = this.ctx.db
      .prepare('SELECT * FROM social_records ORDER BY account_key ASC')
      .all()
    return rows.map((r) => this.rowToSocial(r))
  }
}

// ─── SqliteMotdStore ─────────────────────────────────────────────────────────

export class SqliteMotdStore implements MotdStore {
  private readonly ctx: SqliteStorageContext

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
  }

  async get(): Promise<RealmMotdRecord | null> {
    const row = this.ctx.db.prepare('SELECT * FROM motd_config WHERE id = 1').get()
    if (row === undefined) return null
    const updatedBy = asOptionalString(row.updated_by)
    return {
      text: asString(row.text, 'motd_config.text'),
      updatedAt: asNumber(row.updated_at, 'motd_config.updated_at'),
      ...(updatedBy !== undefined ? { updatedBy } : {}),
    }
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
    const normalized: RealmMotdRecord = {
      text: record.text,
      updatedAt: record.updatedAt,
      ...(record.updatedBy !== undefined ? { updatedBy: record.updatedBy } : {}),
    }
    const envelopeSerialized = `${JSON.stringify({ schemaVersion: 1, ...normalized }, null, 2)}\n`
    if (Buffer.byteLength(envelopeSerialized, 'utf8') > MAX_MOTD_FILE_BYTES) {
      this.ctx.recordError()
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Oversized MOTD record (exceeds ${MAX_MOTD_FILE_BYTES} bytes)`,
        500,
      )
    }
    runImmediateTransaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `INSERT INTO motd_config (id, text, updated_at, updated_by)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             text = excluded.text,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by`,
        )
        .run(normalized.text, normalized.updatedAt, normalized.updatedBy ?? null)
    })
    return normalized
  }
}

// ─── SqliteWorldEventStore ───────────────────────────────────────────────────

/** SQLite-backed `WorldEventStore` persisting SoJ/DClone state in `world_events_state`. */
export class SqliteWorldEventStore implements WorldEventStore {
  readonly filePath: string
  private readonly ctx: SqliteStorageContext

  constructor(ctx: SqliteStorageContext) {
    this.ctx = ctx
    this.filePath = `${ctx.sqlitePath}#world_events_state`
  }

  async cleanOrphanTempFiles(): Promise<number> {
    return 0
  }

  async read(): Promise<WorldEventStoreReadResult> {
    const row = this.ctx.db
      .prepare('SELECT schema_version, scope, updated_at, buckets_json FROM world_events_state WHERE id = 1')
      .get()
    if (row === undefined) {
      return { kind: 'missing' }
    }
    const schemaVersion = asNumber(row.schema_version, 'world_events_state.schema_version')
    if (schemaVersion !== WORLD_EVENTS_SCHEMA_VERSION) {
      return {
        kind: 'corrupt',
        reason: `Unsupported schemaVersion ${schemaVersion}`,
      }
    }
    const rawBucketsJson = asString(row.buckets_json, 'world_events_state.buckets_json')
    let parsedBuckets: unknown
    try {
      parsedBuckets = JSON.parse(rawBucketsJson)
    } catch {
      return { kind: 'corrupt', reason: 'Invalid JSON syntax in world_events_state.buckets_json' }
    }
    if (!isPlainObject(parsedBuckets)) {
      return { kind: 'corrupt', reason: 'world_events_state.buckets_json must be a JSON object' }
    }
    return {
      kind: 'ok',
      raw: {
        schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
        scope: row.scope,
        updatedAt: row.updated_at,
        buckets: parsedBuckets,
      },
    }
  }

  async quarantineCorrupt(_nowMs: number): Promise<string | null> {
    try {
      runImmediateTransaction(this.ctx.db, () => {
        this.ctx.db.prepare('DELETE FROM world_events_state WHERE id = 1').run()
      })
    } catch {
      // Best-effort clear of corrupt row.
    }
    return null
  }

  async write(data: WorldEventsFileData): Promise<void> {
    const bucketsJson = JSON.stringify(data.buckets)
    runImmediateTransaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `INSERT INTO world_events_state (id, schema_version, scope, updated_at, buckets_json)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             schema_version = excluded.schema_version,
             scope = excluded.scope,
             updated_at = excluded.updated_at,
             buckets_json = excluded.buckets_json`,
        )
        .run(data.schemaVersion, data.scope, data.updatedAt, bucketsJson)
    })
  }
}

// ─── Audit Mirror & Integrity Types ──────────────────────────────────────────

export interface SqliteAuditMirrorEntry {
  readonly ts: string
  readonly actor: string
  readonly role?: string | undefined
  readonly method: string
  readonly path: string
  readonly params: Readonly<Record<string, unknown>>
  readonly ok: boolean
  readonly statusCode: number
  readonly summary: string
}

export interface SqliteIntegrityCheckResult {
  readonly ok: boolean
  readonly sqliteIntegrity: string
  readonly schemaVersion: number
  readonly accounts: number
  readonly characters: number
  readonly backups: number
  readonly locks: number
  readonly ladderEntries: number
  readonly sessions: number
  readonly socialRecords: number
  readonly corruptCharacters: readonly string[]
  readonly corruptBackups: readonly string[]
}

export interface SqliteRealmStorageOptions {
  readonly sqlitePath: string
  readonly maxBackupsPerChar?: number | undefined
  readonly tables?: ItemDataTables | undefined
  readonly clock?: RealmClock | undefined
  readonly busyTimeoutMs?: number | undefined
  readonly walAutocheckpoint?: number | undefined
  readonly onRecoveryWarning?: ((entry: StaleLockRecoveryEntry) => void) | undefined
}

export interface SqliteRealmStorageInitResult {
  readonly bootId: string
  readonly schemaVersion: number
  readonly cleanedTempFiles: number
  readonly recoveredLocks: readonly StaleLockRecoveryEntry[]
  readonly migratedLegacySessions: number
}

// ─── SqliteRealmStorage Root Container ───────────────────────────────────────

export class SqliteRealmStorage implements RealmStorage {
  readonly sqlitePath: string
  readonly accounts: SqliteAccountStore
  readonly characters: SqliteCharacterStore
  readonly locks: SqliteCharacterLockStore
  readonly ladder: SqliteLadderStore
  readonly sessions: SqliteSessionStore
  readonly social: SqliteSocialStore
  readonly motd: SqliteMotdStore
  readonly worldEvents: SqliteWorldEventStore
  readonly stats: RealmStorageStats

  private readonly db: DatabaseSync
  private readonly ctx: SqliteStorageContext
  private storageErrorCount = 0

  constructor(options: SqliteRealmStorageOptions) {
    if (
      typeof options.sqlitePath !== 'string' ||
      options.sqlitePath.trim().length === 0 ||
      options.sqlitePath.includes('\0')
    ) {
      throw new RangeError('SqliteRealmStorage requires a non-empty sqlitePath')
    }

    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS
    if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 300_000) {
      throw new RangeError(`busyTimeoutMs must be an integer in [0, 300000], got ${busyTimeoutMs}`)
    }
    const walAutocheckpoint = options.walAutocheckpoint ?? DEFAULT_SQLITE_WAL_AUTOCHECKPOINT
    if (
      !Number.isSafeInteger(walAutocheckpoint) ||
      walAutocheckpoint < 0 ||
      walAutocheckpoint > MAX_SQLITE_WAL_AUTOCHECKPOINT
    ) {
      throw new RangeError(
        `walAutocheckpoint must be an integer in [0, ${MAX_SQLITE_WAL_AUTOCHECKPOINT}], got ${walAutocheckpoint}`,
      )
    }

    const rawPath = options.sqlitePath
    const isMemory = rawPath === ':memory:'
    const resolvedPath = isMemory
      ? ':memory:'
      : canonicalizeSqliteDatabasePath(rawPath, 'SQLite database')
    this.sqlitePath = resolvedPath

    if (!isMemory) {
      ensureSqliteParentDirectory(resolvedPath, 'SQLite database')
    }

    const db = openNodeSqliteDatabase(resolvedPath, {
      timeout: busyTimeoutMs,
      enableForeignKeyConstraints: true,
    })

    try {
      if (!isMemory) {
        db.exec('PRAGMA journal_mode = WAL')
      }
      db.exec('PRAGMA foreign_keys = ON')
      db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`)
      db.exec('PRAGMA synchronous = NORMAL')
      db.exec(`PRAGMA wal_autocheckpoint = ${walAutocheckpoint}`)
      runSqliteMigrations(db)
      if (!isMemory) {
        try {
          chmodSync(resolvedPath, 0o600)
        } catch {
          // Best-effort permission tightening on non-POSIX filesystems.
        }
        for (const suffix of ['-wal', '-shm']) {
          try {
            const sidecar = `${resolvedPath}${suffix}`
            const st = lstatSync(sidecar)
            if (!st.isSymbolicLink() && st.isFile()) {
              chmodSync(sidecar, 0o600)
            }
          } catch {
            // Sidecar may not exist yet or chmod unsupported.
          }
        }
      }
    } catch (err) {
      try {
        if (db.isOpen) db.close()
      } catch {
        // Ignore secondary close error.
      }
      throw err
    }

    this.db = db
    const recordError = (): void => {
      this.storageErrorCount++
    }
    this.ctx = {
      db,
      sqlitePath: resolvedPath,
      mutex: new KeyedAsyncMutex(),
      tables: options.tables ?? getDefault113cItemDataTables(),
      clock: options.clock ?? { nowMs: () => Date.now() },
      maxBackupsPerChar: options.maxBackupsPerChar ?? DEFAULT_MAX_BACKUPS_PER_CHAR,
      onRecoveryWarning: options.onRecoveryWarning,
      recordError,
    }

    this.accounts = new SqliteAccountStore(this.ctx)
    this.characters = new SqliteCharacterStore(this.ctx)
    this.locks = new SqliteCharacterLockStore(this.ctx, this.characters)
    this.ladder = new SqliteLadderStore(this.ctx)
    this.sessions = new SqliteSessionStore(this.ctx)
    this.social = new SqliteSocialStore(this.ctx)
    this.motd = new SqliteMotdStore(this.ctx)
    this.worldEvents = new SqliteWorldEventStore(this.ctx)
    this.stats = {
      getStorageErrorCount: () => this.storageErrorCount,
    }
  }

  /** Exposes underlying synchronous `DatabaseSync` connection for atomic batch migrators/tests. */
  getDatabase(): DatabaseSync {
    return this.db
  }

  /** Runs a synchronous callback inside `BEGIN IMMEDIATE ... COMMIT` (savepoint-aware). */
  runInTransaction<T>(fn: () => T): T {
    return runImmediateTransaction(this.db, fn)
  }

  /** Recovers stale locks from previous server boots and records `server_meta['server_state']`. */
  async init(bootId: string): Promise<SqliteRealmStorageInitResult> {
    const recoveredLocks = await this.locks.recoverStaleLocks(bootId)
    const nowMs = this.ctx.clock.nowMs()
    const schemaVersion = getSqliteUserVersion(this.db)
    const stateJson = JSON.stringify({
      schemaVersion,
      bootId,
      startedAt: nowMs,
    })
    runImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO server_meta (key, value_json, updated_at)
           VALUES ('server_state', ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at = excluded.updated_at`,
        )
        .run(stateJson, nowMs)
    })
    return {
      bootId,
      schemaVersion,
      cleanedTempFiles: 0,
      recoveredLocks,
      migratedLegacySessions: 0,
    }
  }

  /** Appends an admin audit entry into SQLite `audit_log` so Litestream replicates admin history. */
  appendAuditMirror(entry: SqliteAuditMirrorEntry): number {
    return runImmediateTransaction(this.db, () => {
      const res = this.db
        .prepare(
          `INSERT INTO audit_log (
             ts, actor, role, method, path, params_json, ok, status_code, summary
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.ts,
          entry.actor,
          entry.role ?? null,
          entry.method,
          entry.path,
          JSON.stringify(entry.params),
          entry.ok ? 1 : 0,
          Math.trunc(entry.statusCode),
          entry.summary,
        )
      return Number(res.lastInsertRowid)
    })
  }

  /** Reads recent mirrored admin audit entries ordered newest-first (`seq DESC`). */
  readRecentAuditMirror(limit = 100): readonly SqliteAuditMirrorEntry[] {
    const clamped = Number.isFinite(limit) ? Math.max(1, Math.min(1000, Math.trunc(limit))) : 100
    const rows = this.db
      .prepare('SELECT * FROM audit_log ORDER BY seq DESC LIMIT ?')
      .all(clamped)
    return rows.map((row) => {
      const role = asOptionalString(row.role)
      let params: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(asString(row.params_json, 'audit_log.params_json'))
        if (isPlainObject(parsed)) {
          params = parsed
        }
      } catch {
        params = {}
      }
      return {
        ts: asString(row.ts, 'audit_log.ts'),
        actor: asString(row.actor, 'audit_log.actor'),
        ...(role !== undefined ? { role } : {}),
        method: asString(row.method, 'audit_log.method'),
        path: asString(row.path, 'audit_log.path'),
        params,
        ok: asNumber(row.ok, 'audit_log.ok') !== 0,
        statusCode: asNumber(row.status_code, 'audit_log.status_code'),
        summary: asString(row.summary, 'audit_log.summary'),
      }
    })
  }

  /**
   * Executes `PRAGMA integrity_check`, verifies `user_version`, and checks SHA-256 + 1.13c `.d2s`
   * validity across every live character and backup row.
   */
  verifyIntegrity(): SqliteIntegrityCheckResult {
    const icRows = this.db.prepare('PRAGMA integrity_check').all()
    const icValues: string[] = []
    for (let i = 0; i < icRows.length; i++) {
      const r = icRows[i]!
      const val = r.integrity_check
      icValues.push(typeof val === 'string' ? val : String(val))
    }
    const sqliteIntegrity = icValues.length === 1 ? icValues[0]! : icValues.join('; ')
    const schemaVersion = getSqliteUserVersion(this.db)

    const countTable = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get()
      return row !== undefined ? asNumber(row.cnt, `${table}.count`) : 0
    }

    const corruptCharacters: string[] = []
    const charRows = this.db
      .prepare('SELECT char_name, d2s_bytes, d2s_sha256 FROM characters ORDER BY char_key ASC')
      .all()
    for (let i = 0; i < charRows.length; i++) {
      const row = charRows[i]!
      const name = asString(row.char_name, 'characters.char_name')
      const bytes = cloneBlob(row.d2s_bytes, 'characters.d2s_bytes')
      const expectedSha = asString(row.d2s_sha256, 'characters.d2s_sha256')
      let valid = sha256Hex(bytes) === expectedSha
      if (valid) {
        try {
          validateRealmD2sBytes(bytes, this.ctx.tables)
        } catch {
          valid = false
        }
      }
      if (!valid) {
        corruptCharacters.push(name)
      }
    }

    const corruptBackups: string[] = []
    const backupRows = this.db
      .prepare(
        'SELECT char_name, version_id, d2s_bytes, d2s_sha256 FROM character_backups ORDER BY char_key ASC, version_id ASC',
      )
      .all()
    for (let i = 0; i < backupRows.length; i++) {
      const row = backupRows[i]!
      const name = asString(row.char_name, 'character_backups.char_name')
      const versionId = asString(row.version_id, 'character_backups.version_id')
      const bytes = cloneBlob(row.d2s_bytes, 'character_backups.d2s_bytes')
      const expectedSha = asString(row.d2s_sha256, 'character_backups.d2s_sha256')
      let valid = sha256Hex(bytes) === expectedSha
      if (valid) {
        try {
          validateRealmD2sBytes(bytes, this.ctx.tables)
        } catch {
          valid = false
        }
      }
      if (!valid) {
        corruptBackups.push(`${name}/${versionId}`)
      }
    }

    const ok =
      sqliteIntegrity === 'ok' &&
      schemaVersion >= 1 &&
      schemaVersion <= CURRENT_SQLITE_SCHEMA_VERSION &&
      corruptCharacters.length === 0 &&
      corruptBackups.length === 0

    return {
      ok,
      sqliteIntegrity,
      schemaVersion,
      accounts: countTable('accounts'),
      characters: charRows.length,
      backups: backupRows.length,
      locks: countTable('character_locks'),
      ladderEntries: countTable('ladder_entries'),
      sessions: countTable('sessions'),
      socialRecords: countTable('social_records'),
      corruptCharacters,
      corruptBackups,
    }
  }

  /** Alias for `verifyIntegrity()`. */
  integrityCheck(): SqliteIntegrityCheckResult {
    return this.verifyIntegrity()
  }

  /** Safely closes the underlying `DatabaseSync` connection (idempotent). */
  close(): void {
    if (this.db.isOpen) {
      this.db.close()
    }
  }
}
