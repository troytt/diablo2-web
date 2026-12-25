/**
 * Bidirectional offline FileRealmStorage <-> SqliteRealmStorage migrator + SHA-256 verifier + CLI
 * (`realm-server/import/migrate-file-to-sqlite.ts`, Issue #2212).
 *
 * Durability & safety guarantees (SPEC_2212.md §2.5 & Audit I3):
 * - Strictly read-only against the source store: NEVER calls `FileRealmStorage.init()` on source
 *   `dataDir` and opens source SQLite strictly with `{ readOnly: true }`.
 * - Reads BOTH sharded `sessions/<xx>/<sha256>.json` AND legacy `sessions/sessions.json` read-only
 *   when `includeSessions: true` without mutating or deleting legacy files.
 * - Live-lock guard: refuses migration with `409 CHARACTER_LOCKED` if active locks exist in source
 *   unless explicit `forceIgnoreLocks: true` (`--force-ignore-locks`) is provided.
 * - Path hardening: rejects a symlinked or non-regular SQLite file / `-wal` / `-shm`; resolves
 *   `dataDir` and the SQLite parent directory to their canonical locations (symlinked directories
 *   are followed, never rejected), rejects `dataDir` / `sqlitePath` overlap on both the supplied
 *   and the canonical paths, and performs all I/O on the canonical paths.
 * - Preserves `fencingEpoch` & `character_epoch_watermarks`, the full 20-slot backup ring (exact
 *   `versionId`, `timestampMs`, `seq`, `reason`), `accounts`, `characters`, `ladder`, `social`,
 *   `motd`, `world_events`, and optional `sessions` bidirectionally.
 * - Mandatory post-migration read-only SHA-256 + deep field verification across all migrated stores;
 *   fails closed on any mismatch.
 *
 * Strictly erasable TypeScript; Boundary Rule 13 compliant.
 */

import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { lstat, mkdtemp, readdir, readFile, rename, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  getDefault113cItemDataTables,
  type CharClassId,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  compareLadderStoredEntries,
  validateRealmD2sBytes,
  type RealmAccountRecord,
  type RealmCharacterMeta,
  type RealmCharacterSummaryJson,
  type RealmLadderMode,
  type RealmLadderStoredEntry,
  type RealmMotdRecord,
  type RealmPasswordHash,
  type RealmSessionRecord,
  type RealmSocialRecord,
} from '../../src/server-host/index.ts'
import {
  FileRealmStorage,
  SESSION_RECORD_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  hashSessionToken,
} from '../storage/file-storage.ts'
import {
  CURRENT_SQLITE_SCHEMA_VERSION,
  getSqliteUserVersion,
} from '../storage/migrations/index.ts'
import {
  SqliteRealmStorage,
  canonicalizeDirectoryPath,
  canonicalizeSqliteDatabasePath,
  ensureCanonicalDirectory,
  ensureSqliteParentDirectory,
  openNodeSqliteDatabase,
} from '../storage/sqlite-storage.ts'
import {
  FileWorldEventStore,
  WORLD_EVENTS_FILE_NAME,
  WORLD_EVENTS_SCHEMA_VERSION,
  type WorldEventBucketRecord,
  type WorldEventsFileData,
} from '../world-events.ts'
import type { RealmWorldEventScope } from '../config.ts'

export type StorageMigrationDirection = 'file-to-sqlite' | 'sqlite-to-file'

export type StorageMigrationTable =
  | 'accounts'
  | 'characters'
  | 'backups'
  | 'ladder'
  | 'social'
  | 'motd'
  | 'world_events'
  | 'sessions'

export const ALL_STORAGE_MIGRATION_TABLES: readonly StorageMigrationTable[] = [
  'accounts',
  'characters',
  'backups',
  'ladder',
  'social',
  'motd',
  'world_events',
  'sessions',
] as const

export interface MigrateStorageOptions {
  readonly dataDir: string
  readonly sqlitePath: string
  readonly direction?: StorageMigrationDirection | undefined
  readonly overwrite?: boolean | undefined
  readonly includeSessions?: boolean | undefined
  readonly verifyOnly?: boolean | undefined
  readonly forceIgnoreLocks?: boolean | undefined
  readonly tables?: readonly StorageMigrationTable[] | undefined
  readonly maxBackupsPerChar?: number | undefined
  readonly itemTables?: ItemDataTables | undefined
}

export interface StorageMigrationCounts {
  readonly accounts: number
  readonly characters: number
  readonly backups: number
  readonly epochWatermarks: number
  readonly ladderEntries: number
  readonly socialRecords: number
  readonly motdPresent: boolean
  readonly worldEventsPresent: boolean
  readonly sessions: number
}

export interface StorageMigrationReport {
  readonly direction: StorageMigrationDirection
  readonly dataDir: string
  readonly sqlitePath: string
  readonly verifyOnly: boolean
  readonly includeSessions: boolean
  readonly sourceCounts: StorageMigrationCounts
  readonly targetCounts: StorageMigrationCounts
  readonly verified: boolean
  readonly warnings: readonly string[]
}

// ─── Internal Snapshot Types ─────────────────────────────────────────────────

interface SnapshotBackupEntry {
  readonly charKey: string
  readonly charName: string
  readonly versionId: string
  readonly timestampMs: number
  readonly seq: number
  readonly reason: string
  readonly sizeBytes: number
  readonly d2sBytes: Uint8Array
  readonly d2sSha256: string
}

interface SnapshotCharacterEntry {
  readonly charKey: string
  readonly meta: RealmCharacterMeta
  readonly d2sBytes: Uint8Array
  readonly d2sSha256: string
  readonly fencingEpoch: number
}

interface RealmDataSnapshot {
  readonly accounts: ReadonlyMap<string, RealmAccountRecord>
  readonly characters: ReadonlyMap<string, SnapshotCharacterEntry>
  readonly backups: ReadonlyMap<string, readonly SnapshotBackupEntry[]>
  readonly epochWatermarks: ReadonlyMap<string, number>
  readonly ladderEntries: readonly RealmLadderStoredEntry[]
  readonly socialRecords: ReadonlyMap<string, RealmSocialRecord>
  readonly motd: RealmMotdRecord | null
  readonly worldEvents: WorldEventsFileData | null
  readonly sessions: ReadonlyMap<string, RealmSessionRecord>
  readonly activeLockCount: number
  readonly warnings: readonly string[]
}

const TEMP_FILE_RE = /\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$/
const BACKUP_FILE_RE = /^(\d+)-(\d+)-([A-Za-z0-9_-]+)\.d2s$/
const SESSION_SHARD_DIR_RE = /^[0-9a-f]{2}$/
const SESSION_FILE_RE = /^[0-9a-f]{64}\.json$/
const VALID_LADDER_MODES = new Set<string>(['sc_exp', 'hc_exp', 'sc_classic', 'hc_classic'])
const VALID_WORLD_EVENT_SCOPES = new Set<string>(['mode_ladder', 'mode', 'global'])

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

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function toUint8ArrayCopy(buf: Buffer): Uint8Array {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
}

function isSameOrSubPath(candidate: string, ancestor: string): boolean {
  const normCand = resolve(candidate)
  const normAnc = resolve(ancestor)
  if (normCand === normAnc) return true
  const prefix = normAnc.endsWith(sep) ? normAnc : normAnc + sep
  return normCand.startsWith(prefix)
}

function safeRealpathIfExists(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

async function assertPathNotSymlinkIfExists(
  targetPath: string,
  expectedKind: 'file' | 'dir',
  label: string,
): Promise<boolean> {
  try {
    const st = await lstat(targetPath)
    if (st.isSymbolicLink()) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Symlink rejected for ${label}`,
        500,
      )
    }
    if (expectedKind === 'file' && !st.isFile()) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Expected regular file for ${label}`,
        500,
      )
    }
    if (expectedKind === 'dir' && !st.isDirectory()) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Expected real directory for ${label}`,
        500,
      )
    }
    return true
  } catch (err) {
    if (err instanceof RealmDomainError) throw err
    if (getErrCode(err) === 'ENOENT') return false
    throw new RealmDomainError(
      'STORAGE_ERROR',
      `Failed to inspect ${label}: ${err instanceof Error ? err.message : String(err)}`,
      500,
    )
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    const items: string[] = []
    for (let i = 0; i < value.length; i++) {
      items.push(canonicalJson(value[i]))
    }
    return `[${items.join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const parts: string[] = []
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!
    const v = obj[k]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(k)}:${canonicalJson(v)}`)
  }
  return `{${parts.join(',')}}`
}

function asNumber(val: SQLOutputValue | undefined, label: string): number {
  if (typeof val === 'number') return val
  if (typeof val === 'bigint') return Number(val)
  throw new RealmDomainError('STORAGE_ERROR', `Expected integer for ${label}`, 500)
}

function asOptionalNumber(val: SQLOutputValue | undefined): number | undefined {
  if (val === null || val === undefined) return undefined
  if (typeof val === 'number') return val
  if (typeof val === 'bigint') return Number(val)
  return undefined
}

function asString(val: SQLOutputValue | undefined, label: string): string {
  if (typeof val === 'string') return val
  throw new RealmDomainError('STORAGE_ERROR', `Expected text for ${label}`, 500)
}

function asOptionalString(val: SQLOutputValue | undefined): string | undefined {
  if (val === null || val === undefined) return undefined
  return typeof val === 'string' ? val : undefined
}

function cloneBlob(val: SQLOutputValue | undefined, label: string): Uint8Array {
  if (!(val instanceof Uint8Array)) {
    throw new RealmDomainError('STORAGE_ERROR', `Expected BLOB for ${label}`, 500)
  }
  return new Uint8Array(val)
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

function countSnapshot(snap: RealmDataSnapshot): StorageMigrationCounts {
  let backupCount = 0
  for (const list of snap.backups.values()) {
    backupCount += list.length
  }
  return {
    accounts: snap.accounts.size,
    characters: snap.characters.size,
    backups: backupCount,
    epochWatermarks: snap.epochWatermarks.size,
    ladderEntries: snap.ladderEntries.length,
    socialRecords: snap.socialRecords.size,
    motdPresent: snap.motd !== null,
    worldEventsPresent: snap.worldEvents !== null,
    sessions: snap.sessions.size,
  }
}

// ─── Strictly Read-Only File Snapshot Reader ─────────────────────────────────

async function readFileSnapshotReadOnly(
  dataDir: string,
  includeSessions: boolean,
  tableSet: ReadonlySet<StorageMigrationTable>,
  itemTables: ItemDataTables,
  failOnActiveLocks = false,
): Promise<RealmDataSnapshot> {
  const dirExists = await assertPathNotSymlinkIfExists(dataDir, 'dir', 'source dataDir')
  if (!dirExists) {
    throw new RealmDomainError('BAD_REQUEST', 'Source dataDir does not exist', 400)
  }

  const warnings: string[] = []

  // 1. Inspect locks strictly read-only (fail closed on symlinked/non-regular lock files).
  let activeLockCount = 0
  const locksDir = join(dataDir, 'locks')
  if (await assertPathNotSymlinkIfExists(locksDir, 'dir', 'locks directory')) {
    const lockEntries = await readdir(locksDir)
    for (let i = 0; i < lockEntries.length; i++) {
      const name = lockEntries[i]!
      if (!name.endsWith('.lock.json') || TEMP_FILE_RE.test(name)) continue
      const full = join(locksDir, name)
      const exists = await assertPathNotSymlinkIfExists(full, 'file', `lock file ${name}`)
      if (exists) {
        activeLockCount++
      }
    }
  }
  if (failOnActiveLocks && activeLockCount > 0) {
    throw new RealmDomainError(
      'CHARACTER_LOCKED',
      `Refusing migration: source has ${activeLockCount} active character lock(s) (stop server first or pass forceIgnoreLocks: true)`,
      409,
    )
  }

  // 2. Accounts (`accounts/*.json`)
  const accounts = new Map<string, RealmAccountRecord>()
  if (tableSet.has('accounts')) {
    const accountsDir = join(dataDir, 'accounts')
    if (await assertPathNotSymlinkIfExists(accountsDir, 'dir', 'accounts directory')) {
      const entries = (await readdir(accountsDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      for (let i = 0; i < entries.length; i++) {
        const name = entries[i]!
        if (!name.endsWith('.json') || TEMP_FILE_RE.test(name)) continue
        const full = join(accountsDir, name)
        await assertPathNotSymlinkIfExists(full, 'file', `account file ${name}`)
        const raw = await readFile(full, 'utf8')
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new RealmDomainError('STORAGE_ERROR', `Corrupt JSON in account file ${name}`, 500)
        }
        if (!isPlainObject(parsed) || typeof parsed.username !== 'string' || !isPlainObject(parsed.passwordHash)) {
          throw new RealmDomainError('STORAGE_ERROR', `Malformed account record in ${name}`, 500)
        }
        const rec = parsed as unknown as RealmAccountRecord
        accounts.set(canonicalRealmKey(rec.username), rec)
      }
    }
  }

  // 3. Epoch watermarks (`meta/char-epochs.json`)
  const epochWatermarks = new Map<string, number>()
  const metaDir = join(dataDir, 'meta')
  const metaDirExists = await assertPathNotSymlinkIfExists(metaDir, 'dir', 'meta directory')
  if (metaDirExists) {
    const epochsPath = join(metaDir, 'char-epochs.json')
    if (await assertPathNotSymlinkIfExists(epochsPath, 'file', 'char-epochs.json')) {
      const raw = await readFile(epochsPath, 'utf8')
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new RealmDomainError('STORAGE_ERROR', 'Corrupt JSON in meta/char-epochs.json', 500)
      }
      if (
        !isPlainObject(parsed) ||
        (parsed.schemaVersion !== undefined && parsed.schemaVersion !== STORAGE_SCHEMA_VERSION) ||
        !isPlainObject(parsed.epochs)
      ) {
        throw new RealmDomainError('STORAGE_ERROR', 'Malformed meta/char-epochs.json record', 500)
      }
      for (const [k, v] of Object.entries(parsed.epochs)) {
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
          throw new RealmDomainError(
            'STORAGE_ERROR',
            'Malformed epoch watermark value in meta/char-epochs.json',
            500,
          )
        }
        if (v > 0) {
          const key = canonicalRealmKey(k)
          epochWatermarks.set(key, Math.max(epochWatermarks.get(key) ?? 0, v))
        }
      }
    }
  }

  // 4. Characters (`chars/*.meta.json` + `chars/*.d2s`) & Backups (`backups/<safeKey>/*.d2s`)
  const characters = new Map<string, SnapshotCharacterEntry>()
  const backups = new Map<string, SnapshotBackupEntry[]>()
  if (tableSet.has('characters')) {
    const charsDir = join(dataDir, 'chars')
    const backupsRoot = join(dataDir, 'backups')
    const backupsRootExists = tableSet.has('backups')
      ? await assertPathNotSymlinkIfExists(backupsRoot, 'dir', 'backups directory')
      : false

    if (await assertPathNotSymlinkIfExists(charsDir, 'dir', 'chars directory')) {
      const entries = (await readdir(charsDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      for (let i = 0; i < entries.length; i++) {
        const name = entries[i]!
        if (!name.endsWith('.meta.json') || TEMP_FILE_RE.test(name)) continue
        const safeKey = name.slice(0, -'.meta.json'.length)
        const metaPath = join(charsDir, name)
        const d2sPath = join(charsDir, `${safeKey}.d2s`)
        await assertPathNotSymlinkIfExists(metaPath, 'file', `character meta ${name}`)
        if (!(await assertPathNotSymlinkIfExists(d2sPath, 'file', `character save ${safeKey}.d2s`))) {
          throw new RealmDomainError(
            'CORRUPT_SAVE',
            `Missing .d2s payload for character metadata ${name}`,
            500,
          )
        }
        const rawMeta = await readFile(metaPath, 'utf8')
        let parsedMeta: unknown
        try {
          parsedMeta = JSON.parse(rawMeta)
        } catch {
          throw new RealmDomainError('STORAGE_ERROR', `Corrupt JSON in character meta ${name}`, 500)
        }
        if (!isPlainObject(parsedMeta) || typeof parsedMeta.charName !== 'string') {
          throw new RealmDomainError('STORAGE_ERROR', `Malformed character meta ${name}`, 500)
        }
        const meta = parsedMeta as unknown as RealmCharacterMeta
        const d2sBytes = toUint8ArrayCopy(await readFile(d2sPath))
        validateRealmD2sBytes(d2sBytes, itemTables)
        const d2sSha256 = sha256Hex(d2sBytes)
        const charKey = canonicalRealmKey(meta.charName)
        const metaEpoch =
          typeof meta.fencingEpoch === 'number' &&
          Number.isSafeInteger(meta.fencingEpoch) &&
          meta.fencingEpoch >= 0
            ? meta.fencingEpoch
            : 0
        const wmEpoch = epochWatermarks.get(charKey) ?? 0
        const effectiveEpoch = Math.max(metaEpoch, wmEpoch)
        if (effectiveEpoch > 0) {
          epochWatermarks.set(charKey, effectiveEpoch)
        }
        characters.set(charKey, {
          charKey,
          meta: { ...meta, fencingEpoch: effectiveEpoch },
          d2sBytes,
          d2sSha256,
          fencingEpoch: effectiveEpoch,
        })

        // Read backups for this character if backups table enabled.
        if (backupsRootExists) {
          const charBackupDir = join(backupsRoot, safeKey)
          if (await assertPathNotSymlinkIfExists(charBackupDir, 'dir', `backup dir ${safeKey}`)) {
            const bNames = (await readdir(charBackupDir)).sort((a, b) =>
              a < b ? -1 : a > b ? 1 : 0,
            )
            const list: SnapshotBackupEntry[] = []
            for (let j = 0; j < bNames.length; j++) {
              const bName = bNames[j]!
              if (TEMP_FILE_RE.test(bName)) continue
              const match = BACKUP_FILE_RE.exec(bName)
              if (match === null) continue
              const bPath = join(charBackupDir, bName)
              await assertPathNotSymlinkIfExists(bPath, 'file', `backup ${safeKey}/${bName}`)
              const bBytes = toUint8ArrayCopy(await readFile(bPath))
              validateRealmD2sBytes(bBytes, itemTables)
              list.push({
                charKey,
                charName: meta.charName,
                versionId: bName,
                timestampMs: Number(match[1]!),
                seq: Number(match[2]!),
                reason: match[3]!,
                sizeBytes: bBytes.byteLength,
                d2sBytes: bBytes,
                d2sSha256: sha256Hex(bBytes),
              })
            }
            list.sort((a, b) => {
              if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs
              if (b.seq !== a.seq) return b.seq - a.seq
              return b.versionId < a.versionId ? -1 : b.versionId > a.versionId ? 1 : 0
            })
            if (list.length > 0) {
              backups.set(charKey, list)
            }
          }
        }
      }
    }
  }

  // 5. Ladder (`ladder/ladder.json`)
  let ladderEntries: RealmLadderStoredEntry[] = []
  if (tableSet.has('ladder')) {
    const ladderDir = join(dataDir, 'ladder')
    if (await assertPathNotSymlinkIfExists(ladderDir, 'dir', 'ladder directory')) {
      const ladderPath = join(ladderDir, 'ladder.json')
      if (await assertPathNotSymlinkIfExists(ladderPath, 'file', 'ladder.json')) {
        const raw = await readFile(ladderPath, 'utf8')
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new RealmDomainError('STORAGE_ERROR', 'Corrupt JSON in ladder/ladder.json', 500)
        }
        if (isPlainObject(parsed) && Array.isArray(parsed.entries)) {
          const dedup = new Map<string, RealmLadderStoredEntry>()
          for (let i = 0; i < parsed.entries.length; i++) {
            const e = parsed.entries[i] as RealmLadderStoredEntry
            const normalized: RealmLadderStoredEntry = {
              ...e,
              experience: e.experience >>> 0,
            }
            dedup.set(`${normalized.mode}:${canonicalRealmKey(normalized.name)}`, normalized)
          }
          ladderEntries = Array.from(dedup.values()).sort(compareLadderStoredEntries)
        }
      }
    }
  }

  // 6. Social (`social/*.json`)
  const socialRecords = new Map<string, RealmSocialRecord>()
  if (tableSet.has('social')) {
    const socialDir = join(dataDir, 'social')
    if (await assertPathNotSymlinkIfExists(socialDir, 'dir', 'social directory')) {
      const entries = (await readdir(socialDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      for (let i = 0; i < entries.length; i++) {
        const name = entries[i]!
        if (!name.endsWith('.json') || TEMP_FILE_RE.test(name)) continue
        const full = join(socialDir, name)
        await assertPathNotSymlinkIfExists(full, 'file', `social file ${name}`)
        const raw = await readFile(full, 'utf8')
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new RealmDomainError('STORAGE_ERROR', `Corrupt JSON in social file ${name}`, 500)
        }
        if (
          !isPlainObject(parsed) ||
          typeof parsed.accountName !== 'string' ||
          !Array.isArray(parsed.friends) ||
          !Array.isArray(parsed.squelched) ||
          typeof parsed.updatedAt !== 'number'
        ) {
          throw new RealmDomainError('STORAGE_ERROR', `Malformed social file ${name}`, 500)
        }
        const rec: RealmSocialRecord = {
          accountName: parsed.accountName,
          friends: [...(parsed.friends as string[])],
          squelched: [...(parsed.squelched as string[])],
          updatedAt: parsed.updatedAt,
        }
        socialRecords.set(canonicalRealmKey(rec.accountName), rec)
      }
    }
  }

  // 7. MOTD (`meta/motd.json`)
  let motd: RealmMotdRecord | null = null
  if (tableSet.has('motd') && metaDirExists) {
    const motdPath = join(metaDir, 'motd.json')
    if (await assertPathNotSymlinkIfExists(motdPath, 'file', 'meta/motd.json')) {
      const raw = await readFile(motdPath, 'utf8')
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new RealmDomainError('STORAGE_ERROR', 'Corrupt JSON in meta/motd.json', 500)
      }
      if (
        !isPlainObject(parsed) ||
        typeof parsed.text !== 'string' ||
        typeof parsed.updatedAt !== 'number'
      ) {
        throw new RealmDomainError('STORAGE_ERROR', 'Malformed meta/motd.json', 500)
      }
      motd = {
        text: parsed.text,
        updatedAt: parsed.updatedAt,
        ...(typeof parsed.updatedBy === 'string' ? { updatedBy: parsed.updatedBy } : {}),
      }
    }
  }

  // 8. World events (`meta/world-events.json`)
  let worldEvents: WorldEventsFileData | null = null
  if (tableSet.has('world_events') && metaDirExists) {
    const wePath = join(metaDir, WORLD_EVENTS_FILE_NAME)
    if (await assertPathNotSymlinkIfExists(wePath, 'file', 'meta/world-events.json')) {
      const raw = await readFile(wePath, 'utf8')
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new RealmDomainError('STORAGE_ERROR', 'Corrupt JSON in meta/world-events.json', 500)
      }
      if (
        !isPlainObject(parsed) ||
        parsed.schemaVersion !== WORLD_EVENTS_SCHEMA_VERSION ||
        typeof parsed.scope !== 'string' ||
        !VALID_WORLD_EVENT_SCOPES.has(parsed.scope) ||
        typeof parsed.updatedAt !== 'number' ||
        !isPlainObject(parsed.buckets)
      ) {
        throw new RealmDomainError('STORAGE_ERROR', 'Malformed meta/world-events.json', 500)
      }
      worldEvents = {
        schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
        scope: parsed.scope as RealmWorldEventScope,
        updatedAt: parsed.updatedAt,
        buckets: parsed.buckets as Record<string, WorldEventBucketRecord>,
      }
    }
  }

  // 9. Sessions (strictly read-only: reads BOTH sharded `sessions/<xx>/*.json` AND legacy `sessions/sessions.json`)
  const sessions = new Map<string, RealmSessionRecord>()
  if (includeSessions && tableSet.has('sessions')) {
    const sessionsDir = join(dataDir, 'sessions')
    if (await assertPathNotSymlinkIfExists(sessionsDir, 'dir', 'sessions directory')) {
      // First load legacy `sessions/sessions.json` (last-wins on duplicate tokenHash) without modifying it.
      const legacyPath = join(sessionsDir, 'sessions.json')
      if (await assertPathNotSymlinkIfExists(legacyPath, 'file', 'legacy sessions.json')) {
        const rawLegacy = await readFile(legacyPath, 'utf8')
        try {
          const parsedLegacy: unknown = JSON.parse(rawLegacy)
          if (isPlainObject(parsedLegacy) && Array.isArray(parsedLegacy.sessions)) {
            for (let i = 0; i < parsedLegacy.sessions.length; i++) {
              const norm = normalizeSessionRecord(parsedLegacy.sessions[i])
              if (norm !== null) {
                sessions.set(hashSessionToken(norm.token), norm)
              } else {
                warnings.push('Skipped malformed entry in legacy sessions.json')
              }
            }
          }
        } catch {
          warnings.push('Skipped corrupt legacy sessions.json')
        }
      }

      // Then load sharded `sessions/<xx>/<sha256>.json` (sharded wins over legacy).
      const topEntries = (await readdir(sessionsDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      for (let i = 0; i < topEntries.length; i++) {
        const shardName = topEntries[i]!
        if (!SESSION_SHARD_DIR_RE.test(shardName)) continue
        const shardDir = join(sessionsDir, shardName)
        await assertPathNotSymlinkIfExists(shardDir, 'dir', `session shard ${shardName}`)
        const shardFiles = (await readdir(shardDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        for (let j = 0; j < shardFiles.length; j++) {
          const fileName = shardFiles[j]!
          if (TEMP_FILE_RE.test(fileName) || !SESSION_FILE_RE.test(fileName)) continue
          const filePath = join(shardDir, fileName)
          await assertPathNotSymlinkIfExists(filePath, 'file', `session file ${shardName}/${fileName}`)
          const rawText = await readFile(filePath, 'utf8')
          const expectedHash = fileName.slice(0, -'.json'.length)
          try {
            const parsed: unknown = JSON.parse(rawText)
            if (isPlainObject(parsed) && parsed.schemaVersion === SESSION_RECORD_SCHEMA_VERSION) {
              const norm = normalizeSessionRecord(parsed)
              if (norm !== null && hashSessionToken(norm.token) === expectedHash) {
                sessions.set(expectedHash, norm)
              } else {
                warnings.push(`Skipped mismatched sharded session ${shardName}/${fileName}`)
              }
            }
          } catch {
            warnings.push(`Skipped corrupt sharded session ${shardName}/${fileName}`)
          }
        }
      }
    }
  }

  return {
    accounts,
    characters,
    backups,
    epochWatermarks,
    ladderEntries,
    socialRecords,
    motd,
    worldEvents,
    sessions,
    activeLockCount,
    warnings,
  }
}

// ─── Strictly Read-Only SQLite Snapshot Reader ───────────────────────────────

async function readSqliteSnapshotReadOnly(
  sqlitePath: string,
  includeSessions: boolean,
  tableSet: ReadonlySet<StorageMigrationTable>,
  itemTables: ItemDataTables,
  failOnActiveLocks = false,
): Promise<RealmDataSnapshot> {
  const exists = await assertPathNotSymlinkIfExists(sqlitePath, 'file', 'source SQLite database')
  if (!exists) {
    throw new RealmDomainError('BAD_REQUEST', 'Source SQLite database does not exist', 400)
  }
  const hasWal = await assertPathNotSymlinkIfExists(`${sqlitePath}-wal`, 'file', 'source SQLite WAL file')
  const hasShm = await assertPathNotSymlinkIfExists(`${sqlitePath}-shm`, 'file', 'source SQLite SHM file')

  let tempCopyDir: string | null = null
  let db: DatabaseSync
  if (!hasWal) {
    // Open with immutable=1 when no -wal exists so SQLite creates zero -wal/-shm sidecars
    // and succeeds even on read-only (0500/0555) directories.
    db = openNodeSqliteDatabase(`${pathToFileURL(resolve(sqlitePath)).href}?mode=ro&immutable=1`, {
      readOnly: true,
      timeout: 5_000,
    })
  } else {
    // Active -wal sidecar present: copy DB + -wal (+ -shm if present) into a private 0o700
    // temp directory so SQLite never writes -shm into the source directory.
    tempCopyDir = mkdtempSync(join(tmpdir(), 'd2-migrate-sqlite-ro-'))
    try {
      const copiedDb = join(tempCopyDir, 'realm.sqlite')
      copyFileSync(sqlitePath, copiedDb)
      copyFileSync(`${sqlitePath}-wal`, `${copiedDb}-wal`)
      if (hasShm) {
        copyFileSync(`${sqlitePath}-shm`, `${copiedDb}-shm`)
      }
      db = openNodeSqliteDatabase(copiedDb, { readOnly: true, timeout: 5_000 })
    } catch (err) {
      rmSync(tempCopyDir, { recursive: true, force: true })
      throw err
    }
  }

  try {
    const ver = getSqliteUserVersion(db)
    if (ver < 1 || ver > CURRENT_SQLITE_SCHEMA_VERSION) {
      throw new RangeError(
        `Unsupported SQLite schema version ${ver} (expected 1..${CURRENT_SQLITE_SCHEMA_VERSION})`,
      )
    }

    const lockCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM character_locks').get()
    const activeLockCount =
      lockCountRow !== undefined ? asNumber(lockCountRow.cnt, 'character_locks.count') : 0
    if (failOnActiveLocks && activeLockCount > 0) {
      throw new RealmDomainError(
        'CHARACTER_LOCKED',
        `Refusing migration: source has ${activeLockCount} active character lock(s) (stop server first or pass forceIgnoreLocks: true)`,
        409,
      )
    }

    // 1. Accounts
    const accounts = new Map<string, RealmAccountRecord>()
    if (tableSet.has('accounts')) {
      const rows = db.prepare('SELECT * FROM accounts ORDER BY account_key ASC').all()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const passwordHash = JSON.parse(
          asString(row.password_hash_json, 'accounts.password_hash_json'),
        ) as RealmPasswordHash
        const banReason = asOptionalString(row.ban_reason)
        const legacyUserId = asOptionalNumber(row.legacy_user_id)
        const lastLoginAt = asOptionalNumber(row.last_login_at)
        const passwordUpgradedAt = asOptionalNumber(row.password_upgraded_at)
        const flags = asOptionalNumber(row.flags)
        const role = asOptionalString(row.role)
        const rec: RealmAccountRecord = {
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
        accounts.set(asString(row.account_key, 'accounts.account_key'), rec)
      }
    }

    // 2. Epoch watermarks
    const epochWatermarks = new Map<string, number>()
    const wmRows = db
      .prepare('SELECT char_key, fencing_epoch FROM character_epoch_watermarks ORDER BY char_key ASC')
      .all()
    for (let i = 0; i < wmRows.length; i++) {
      const row = wmRows[i]!
      const epoch = asNumber(row.fencing_epoch, 'character_epoch_watermarks.fencing_epoch')
      if (epoch > 0) {
        epochWatermarks.set(asString(row.char_key, 'character_epoch_watermarks.char_key'), epoch)
      }
    }

    // 3. Characters
    const characters = new Map<string, SnapshotCharacterEntry>()
    if (tableSet.has('characters')) {
      const rows = db.prepare('SELECT * FROM characters ORDER BY char_key ASC').all()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const charKey = asString(row.char_key, 'characters.char_key')
        const d2sBytes = cloneBlob(row.d2s_bytes, 'characters.d2s_bytes')
        const storedSha = asString(row.d2s_sha256, 'characters.d2s_sha256')
        const computedSha = sha256Hex(d2sBytes)
        if (computedSha !== storedSha) {
          throw new RealmDomainError(
            'CORRUPT_SAVE',
            `SHA-256 mismatch on SQLite character "${asString(row.char_name, 'characters.char_name')}"`,
            500,
          )
        }
        validateRealmD2sBytes(d2sBytes, itemTables)
        const selectedAt = asOptionalNumber(row.selected_at)
        const fencingEpoch = Math.max(
          0,
          asNumber(row.fencing_epoch, 'characters.fencing_epoch'),
          epochWatermarks.get(charKey) ?? 0,
        )
        if (fencingEpoch > 0) {
          epochWatermarks.set(charKey, fencingEpoch)
        }
        const summary = JSON.parse(
          asString(row.summary_json, 'characters.summary_json'),
        ) as RealmCharacterSummaryJson
        const meta: RealmCharacterMeta = {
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
        characters.set(charKey, {
          charKey,
          meta,
          d2sBytes,
          d2sSha256: computedSha,
          fencingEpoch,
        })
      }
    }

    // 4. Backups
    const backups = new Map<string, SnapshotBackupEntry[]>()
    if (tableSet.has('backups') && tableSet.has('characters')) {
      const rows = db
        .prepare(
          `SELECT * FROM character_backups
           ORDER BY char_key ASC, timestamp_ms DESC, seq DESC, version_id DESC`,
        )
        .all()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const charKey = asString(row.char_key, 'character_backups.char_key')
        const d2sBytes = cloneBlob(row.d2s_bytes, 'character_backups.d2s_bytes')
        const storedSha = asString(row.d2s_sha256, 'character_backups.d2s_sha256')
        const computedSha = sha256Hex(d2sBytes)
        if (computedSha !== storedSha) {
          throw new RealmDomainError(
            'CORRUPT_SAVE',
            `SHA-256 mismatch on SQLite backup "${asString(row.version_id, 'character_backups.version_id')}"`,
            500,
          )
        }
        validateRealmD2sBytes(d2sBytes, itemTables)
        const entry: SnapshotBackupEntry = {
          charKey,
          charName: asString(row.char_name, 'character_backups.char_name'),
          versionId: asString(row.version_id, 'character_backups.version_id'),
          timestampMs: asNumber(row.timestamp_ms, 'character_backups.timestamp_ms'),
          seq: asNumber(row.seq, 'character_backups.seq'),
          reason: asString(row.reason, 'character_backups.reason'),
          sizeBytes: asNumber(row.size_bytes, 'character_backups.size_bytes'),
          d2sBytes,
          d2sSha256: computedSha,
        }
        let list = backups.get(charKey)
        if (list === undefined) {
          list = []
          backups.set(charKey, list)
        }
        list.push(entry)
      }
    }

    // 5. Ladder
    const ladderEntries: RealmLadderStoredEntry[] = []
    if (tableSet.has('ladder')) {
      const rows = db
        .prepare(
          `SELECT * FROM ladder_entries
           ORDER BY level DESC, experience DESC, updated_at ASC, char_key ASC`,
        )
        .all()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const modeRaw = asString(row.mode, 'ladder_entries.mode')
        if (!VALID_LADDER_MODES.has(modeRaw)) {
          throw new RealmDomainError('STORAGE_ERROR', `Invalid ladder mode "${modeRaw}"`, 500)
        }
        const progression = asOptionalNumber(row.progression)
        ladderEntries.push({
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
        })
      }
      ladderEntries.sort(compareLadderStoredEntries)
    }

    // 6. Social
    const socialRecords = new Map<string, RealmSocialRecord>()
    if (tableSet.has('social')) {
      const rows = db.prepare('SELECT * FROM social_records ORDER BY account_key ASC').all()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const acctKey = asString(row.account_key, 'social_records.account_key')
        socialRecords.set(acctKey, {
          accountName: asString(row.account_name, 'social_records.account_name'),
          friends: JSON.parse(asString(row.friends_json, 'social_records.friends_json')) as string[],
          squelched: JSON.parse(
            asString(row.squelched_json, 'social_records.squelched_json'),
          ) as string[],
          updatedAt: asNumber(row.updated_at, 'social_records.updated_at'),
        })
      }
    }

    // 7. MOTD
    let motd: RealmMotdRecord | null = null
    if (tableSet.has('motd')) {
      const row = db.prepare('SELECT * FROM motd_config WHERE id = 1').get()
      if (row !== undefined) {
        const updatedBy = asOptionalString(row.updated_by)
        motd = {
          text: asString(row.text, 'motd_config.text'),
          updatedAt: asNumber(row.updated_at, 'motd_config.updated_at'),
          ...(updatedBy !== undefined ? { updatedBy } : {}),
        }
      }
    }

    // 8. World events
    let worldEvents: WorldEventsFileData | null = null
    if (tableSet.has('world_events')) {
      const row = db.prepare('SELECT * FROM world_events_state WHERE id = 1').get()
      if (row !== undefined) {
        const weSchemaVersion = asNumber(row.schema_version, 'world_events_state.schema_version')
        if (weSchemaVersion !== WORLD_EVENTS_SCHEMA_VERSION) {
          throw new RealmDomainError(
            'STORAGE_ERROR',
            `Unsupported world_events_state schema_version ${weSchemaVersion} (expected ${WORLD_EVENTS_SCHEMA_VERSION})`,
            500,
          )
        }
        const scopeRaw = asString(row.scope, 'world_events_state.scope')
        if (!VALID_WORLD_EVENT_SCOPES.has(scopeRaw)) {
          throw new RealmDomainError('STORAGE_ERROR', `Invalid world event scope "${scopeRaw}"`, 500)
        }
        worldEvents = {
          schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
          scope: scopeRaw as RealmWorldEventScope,
          updatedAt: asNumber(row.updated_at, 'world_events_state.updated_at'),
          buckets: JSON.parse(
            asString(row.buckets_json, 'world_events_state.buckets_json'),
          ) as Record<string, WorldEventBucketRecord>,
        }
      }
    }

    // 9. Sessions
    const sessions = new Map<string, RealmSessionRecord>()
    if (includeSessions && tableSet.has('sessions')) {
      const rows = db.prepare('SELECT * FROM sessions ORDER BY created_at ASC, token_hash ASC').all()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!
        const selectedCharName = asOptionalString(row.selected_char_name)
        sessions.set(asString(row.token_hash, 'sessions.token_hash'), {
          token: asString(row.token, 'sessions.token'),
          accountName: asString(row.account_name, 'sessions.account_name'),
          createdAt: asNumber(row.created_at, 'sessions.created_at'),
          expiresAt: asNumber(row.expires_at, 'sessions.expires_at'),
          lastSeenAt: asNumber(row.last_seen_at, 'sessions.last_seen_at'),
          ...(selectedCharName !== undefined ? { selectedCharName } : {}),
        })
      }
    }

    return {
      accounts,
      characters,
      backups,
      epochWatermarks,
      ladderEntries,
      socialRecords,
      motd,
      worldEvents,
      sessions,
      activeLockCount,
      warnings: [],
    }
  } finally {
    try {
      if (db.isOpen) {
        db.close()
      }
    } finally {
      if (tempCopyDir !== null) {
        rmSync(tempCopyDir, { recursive: true, force: true })
      }
    }
  }
}

// ─── Strict Byte-for-Byte Snapshot Verifier ──────────────────────────────────

function verifySnapshotsEqual(
  source: RealmDataSnapshot,
  target: RealmDataSnapshot,
  includeSessions: boolean,
  tableSet: ReadonlySet<StorageMigrationTable>,
): void {
  if (tableSet.has('accounts')) {
    if (source.accounts.size !== target.accounts.size) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Migration verification failed: account count mismatch (source=${source.accounts.size}, target=${target.accounts.size})`,
        500,
      )
    }
    for (const [k, srcAcc] of source.accounts.entries()) {
      const dstAcc = target.accounts.get(k)
      if (dstAcc === undefined) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: missing account "${srcAcc.username}" in target`,
          500,
        )
      }
      if (canonicalJson(srcAcc) !== canonicalJson(dstAcc)) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: account record mismatch for "${srcAcc.username}"`,
          500,
        )
      }
    }
  }

  if (tableSet.has('characters')) {
    if (source.characters.size !== target.characters.size) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Migration verification failed: character count mismatch (source=${source.characters.size}, target=${target.characters.size})`,
        500,
      )
    }
    for (const [k, srcChar] of source.characters.entries()) {
      const dstChar = target.characters.get(k)
      if (dstChar === undefined) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: missing character "${srcChar.meta.charName}" in target`,
          500,
        )
      }
      if (srcChar.d2sSha256 !== dstChar.d2sSha256) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: .d2s SHA-256 mismatch for "${srcChar.meta.charName}"`,
          500,
        )
      }
      if (srcChar.fencingEpoch !== dstChar.fencingEpoch) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: fencingEpoch mismatch for "${srcChar.meta.charName}" (source=${srcChar.fencingEpoch}, target=${dstChar.fencingEpoch})`,
          500,
        )
      }
      if (canonicalJson(srcChar.meta) !== canonicalJson(dstChar.meta)) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: metadata mismatch for "${srcChar.meta.charName}"`,
          500,
        )
      }
    }
  }

  if (tableSet.has('backups') && tableSet.has('characters')) {
    for (const [k, srcList] of source.backups.entries()) {
      const dstList = target.backups.get(k) ?? []
      if (srcList.length !== dstList.length) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: backup count mismatch for "${k}" (source=${srcList.length}, target=${dstList.length})`,
          500,
        )
      }
      for (let i = 0; i < srcList.length; i++) {
        const s = srcList[i]!
        const d = dstList[i]!
        if (
          s.versionId !== d.versionId ||
          s.timestampMs !== d.timestampMs ||
          s.seq !== d.seq ||
          s.reason !== d.reason ||
          s.sizeBytes !== d.sizeBytes ||
          s.d2sSha256 !== d.d2sSha256
        ) {
          throw new RealmDomainError(
            'STORAGE_ERROR',
            `Migration verification failed: backup mismatch for "${k}/${s.versionId}"`,
            500,
          )
        }
      }
    }
    if (source.backups.size !== target.backups.size) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Migration verification failed: backup character-key set mismatch (source=${source.backups.size}, target=${target.backups.size})`,
        500,
      )
    }
  }

  // Verify epoch watermarks preserved (for all characters / deleted-char watermarks with epoch > 0).
  if (source.epochWatermarks.size !== target.epochWatermarks.size) {
    throw new RealmDomainError(
      'STORAGE_ERROR',
      `Migration verification failed: epoch watermark count mismatch (source=${source.epochWatermarks.size}, target=${target.epochWatermarks.size})`,
      500,
    )
  }
  for (const [k, srcEpoch] of source.epochWatermarks.entries()) {
    const dstEpoch = target.epochWatermarks.get(k) ?? 0
    if (dstEpoch !== srcEpoch) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Migration verification failed: epoch watermark mismatch for "${k}" (source=${srcEpoch}, target=${dstEpoch})`,
        500,
      )
    }
  }

  if (tableSet.has('ladder')) {
    if (canonicalJson(source.ladderEntries) !== canonicalJson(target.ladderEntries)) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        'Migration verification failed: ladder entries mismatch',
        500,
      )
    }
  }

  if (tableSet.has('social')) {
    if (source.socialRecords.size !== target.socialRecords.size) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Migration verification failed: social count mismatch (source=${source.socialRecords.size}, target=${target.socialRecords.size})`,
        500,
      )
    }
    for (const [k, srcSoc] of source.socialRecords.entries()) {
      const dstSoc = target.socialRecords.get(k)
      if (dstSoc === undefined || canonicalJson(srcSoc) !== canonicalJson(dstSoc)) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: social record mismatch for "${srcSoc.accountName}"`,
          500,
        )
      }
    }
  }

  if (tableSet.has('motd')) {
    if (canonicalJson(source.motd) !== canonicalJson(target.motd)) {
      throw new RealmDomainError('STORAGE_ERROR', 'Migration verification failed: MOTD mismatch', 500)
    }
  }

  if (tableSet.has('world_events')) {
    if (canonicalJson(source.worldEvents) !== canonicalJson(target.worldEvents)) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        'Migration verification failed: world_events mismatch',
        500,
      )
    }
  }

  if (includeSessions && tableSet.has('sessions')) {
    if (source.sessions.size !== target.sessions.size) {
      throw new RealmDomainError(
        'STORAGE_ERROR',
        `Migration verification failed: session count mismatch (source=${source.sessions.size}, target=${target.sessions.size})`,
        500,
      )
    }
    for (const [hash, srcSess] of source.sessions.entries()) {
      const dstSess = target.sessions.get(hash)
      if (dstSess === undefined || canonicalJson(srcSess) !== canonicalJson(dstSess)) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Migration verification failed: session mismatch for hash ${hash.slice(0, 12)}`,
          500,
        )
      }
    }
  }
}

// ─── Target Writers ──────────────────────────────────────────────────────────

async function writeSnapshotToSqlite(
  sqlitePath: string,
  snapshot: RealmDataSnapshot,
  overwrite: boolean,
  includeSessions: boolean,
  tableSet: ReadonlySet<StorageMigrationTable>,
  maxBackupsPerChar: number | undefined,
  itemTables: ItemDataTables,
): Promise<RealmDataSnapshot> {
  // `sqlitePath` is the canonical path computed by `migrateFileToSqlite`.
  const exists = await assertPathNotSymlinkIfExists(sqlitePath, 'file', 'target SQLite file')
  // Always reject symlinked/non-regular sidecars, even when sqlitePath itself is absent.
  await assertPathNotSymlinkIfExists(`${sqlitePath}-wal`, 'file', 'target SQLite WAL file')
  await assertPathNotSymlinkIfExists(`${sqlitePath}-shm`, 'file', 'target SQLite SHM file')
  if (exists && !overwrite) {
    throw new RealmDomainError(
      'BAD_REQUEST',
      'Target SQLite file already exists (pass overwrite: true to replace)',
      400,
    )
  }

  ensureSqliteParentDirectory(sqlitePath, 'target SQLite database')

  const stagingPath = `${sqlitePath}.migrate.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  let target: SqliteRealmStorage | null = null
  try {
    const staging = new SqliteRealmStorage({
      sqlitePath: stagingPath,
      maxBackupsPerChar,
      tables: itemTables,
    })
    target = staging
    const db = staging.getDatabase()
    staging.runInTransaction(() => {
      if (tableSet.has('accounts')) {
        const stmt = db.prepare(
          `INSERT INTO accounts (
             account_key, username, password_scheme, password_hash_json,
             banned, ban_reason, legacy_user_id, created_at,
             last_login_at, password_upgraded_at, flags, role
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        for (const [acctKey, rec] of snapshot.accounts.entries()) {
          stmt.run(
            acctKey,
            rec.username,
            rec.passwordHash.scheme,
            JSON.stringify(rec.passwordHash),
            rec.banned ? 1 : 0,
            rec.banReason ?? null,
            rec.legacyUserId ?? null,
            rec.createdAt,
            rec.lastLoginAt ?? null,
            rec.passwordUpgradedAt ?? null,
            rec.flags ?? null,
            rec.role ?? null,
          )
        }
      }

      if (tableSet.has('characters')) {
        const charStmt = db.prepare(
          `INSERT INTO characters (
             char_key, char_name, account_key, account_name,
             created_at, updated_at, selected_at,
             player_info_lo, player_info_hi, summary_json,
             d2s_bytes, d2s_sha256, fencing_epoch
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        for (const [charKey, ch] of snapshot.characters.entries()) {
          charStmt.run(
            charKey,
            ch.meta.charName,
            canonicalRealmKey(ch.meta.accountName),
            ch.meta.accountName,
            ch.meta.createdAt,
            ch.meta.updatedAt,
            ch.meta.selectedAt ?? null,
            ch.meta.playerInfoFileTime.lo >>> 0,
            ch.meta.playerInfoFileTime.hi >>> 0,
            JSON.stringify(ch.meta.summary),
            new Uint8Array(ch.d2sBytes),
            ch.d2sSha256,
            ch.fencingEpoch,
          )
        }
      }

      if (tableSet.has('backups') && tableSet.has('characters')) {
        for (const list of snapshot.backups.values()) {
          for (let i = 0; i < list.length; i++) {
            const b = list[i]!
            staging.characters.insertBackupRowDirect({
              charName: b.charName,
              versionId: b.versionId,
              timestampMs: b.timestampMs,
              seq: b.seq,
              reason: b.reason,
              d2sBytes: b.d2sBytes,
            })
          }
        }
      }

      for (const [charKey, epoch] of snapshot.epochWatermarks.entries()) {
        if (epoch > 0) {
          staging.characters.setEpochWatermark(charKey, epoch)
        }
      }

      if (tableSet.has('ladder')) {
        const ladderStmt = db.prepare(
          `INSERT INTO ladder_entries (
             mode, char_key, name, char_class, level, experience,
             hardcore, dead, expansion, ladder, progression, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        for (let i = 0; i < snapshot.ladderEntries.length; i++) {
          const e = snapshot.ladderEntries[i]!
          ladderStmt.run(
            e.mode,
            canonicalRealmKey(e.name),
            e.name,
            e.charClass,
            e.level,
            e.experience >>> 0,
            e.hardcore ? 1 : 0,
            e.dead ? 1 : 0,
            e.expansion ? 1 : 0,
            e.ladder ? 1 : 0,
            e.progression ?? null,
            e.updatedAt,
          )
        }
      }

      if (tableSet.has('social')) {
        const socialStmt = db.prepare(
          `INSERT INTO social_records (
             account_key, account_name, friends_json, squelched_json, updated_at
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        for (const [acctKey, rec] of snapshot.socialRecords.entries()) {
          socialStmt.run(
            acctKey,
            rec.accountName,
            JSON.stringify(rec.friends),
            JSON.stringify(rec.squelched),
            rec.updatedAt,
          )
        }
      }

      if (tableSet.has('motd') && snapshot.motd !== null) {
        db.prepare(
          `INSERT INTO motd_config (id, text, updated_at, updated_by)
           VALUES (1, ?, ?, ?)`,
        ).run(snapshot.motd.text, snapshot.motd.updatedAt, snapshot.motd.updatedBy ?? null)
      }

      if (tableSet.has('world_events') && snapshot.worldEvents !== null) {
        db.prepare(
          `INSERT INTO world_events_state (id, schema_version, scope, updated_at, buckets_json)
           VALUES (1, ?, ?, ?, ?)`,
        ).run(
          snapshot.worldEvents.schemaVersion,
          snapshot.worldEvents.scope,
          snapshot.worldEvents.updatedAt,
          JSON.stringify(snapshot.worldEvents.buckets),
        )
      }

      if (includeSessions && tableSet.has('sessions')) {
        const sessStmt = db.prepare(
          `INSERT INTO sessions (
             token_hash, token, account_key, account_name,
             created_at, expires_at, last_seen_at, selected_char_name
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        for (const [tokenHash, rec] of snapshot.sessions.entries()) {
          sessStmt.run(
            tokenHash,
            rec.token,
            canonicalRealmKey(rec.accountName),
            rec.accountName,
            rec.createdAt,
            rec.expiresAt,
            rec.lastSeenAt,
            rec.selectedCharName ?? null,
          )
        }
      }
    })
    // Flush all WAL frames into stagingPath so it is completely self-contained before rename.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    staging.close()
    target = null

    const stagingWal = `${stagingPath}-wal`
    const stagingWalStat = await lstat(stagingWal).catch(() => null)
    if (stagingWalStat !== null) {
      if (stagingWalStat.size > 0) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          'Staging SQLite WAL was not fully checkpointed before swap',
          500,
        )
      }
      await unlink(stagingWal).catch(() => {})
    }
    await unlink(`${stagingPath}-shm`).catch(() => {})

    // Verify staged database strictly read-only BEFORE touching the existing target.
    const stagedSnapshot = await readSqliteSnapshotReadOnly(
      stagingPath,
      includeSessions,
      tableSet,
      itemTables,
      false,
    )
    verifySnapshotsEqual(snapshot, stagedSnapshot, includeSessions, tableSet)

    const targetExistsNow = await assertPathNotSymlinkIfExists(
      sqlitePath,
      'file',
      'target SQLite file',
    )
    if (targetExistsNow && !overwrite) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        'Target SQLite file already exists (pass overwrite: true to replace)',
        400,
      )
    }
    await assertPathNotSymlinkIfExists(`${sqlitePath}-wal`, 'file', 'target SQLite WAL file')
    await assertPathNotSymlinkIfExists(`${sqlitePath}-shm`, 'file', 'target SQLite SHM file')
    await unlink(`${sqlitePath}-wal`).catch(() => {})
    await unlink(`${sqlitePath}-shm`).catch(() => {})
    await rename(stagingPath, sqlitePath)
    return stagedSnapshot
  } catch (err) {
    if (target !== null) {
      try {
        target.close()
      } catch {
        // Ignore secondary close error.
      }
    }
    await unlink(stagingPath).catch(() => {})
    await unlink(`${stagingPath}-wal`).catch(() => {})
    await unlink(`${stagingPath}-shm`).catch(() => {})
    throw err
  }
}

const REALM_SUBDIRS = [
  'meta',
  'accounts',
  'chars',
  'backups',
  'locks',
  'ladder',
  'sessions',
  'social',
] as const

async function writeSnapshotToFile(
  dataDir: string,
  snapshot: RealmDataSnapshot,
  overwrite: boolean,
  includeSessions: boolean,
  tableSet: ReadonlySet<StorageMigrationTable>,
  maxBackupsPerChar: number | undefined,
  itemTables: ItemDataTables,
): Promise<RealmDataSnapshot> {
  // `dataDir` is the canonical path computed by `migrateFileToSqlite`.
  const dirExists = await assertPathNotSymlinkIfExists(dataDir, 'dir', 'target dataDir')
  if (dirExists) {
    const existingEntries = await readdir(dataDir)
    if (existingEntries.length > 0 && !overwrite) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        'Target dataDir is not empty (pass overwrite: true to replace)',
        400,
      )
    }
    for (let i = 0; i < REALM_SUBDIRS.length; i++) {
      const sub = REALM_SUBDIRS[i]!
      await assertPathNotSymlinkIfExists(join(dataDir, sub), 'dir', `target ${sub} directory`)
    }
  }

  const workParent = dirExists ? dataDir : dirname(dataDir)
  ensureCanonicalDirectory(
    workParent,
    dirExists ? 'target dataDir' : 'target dataDir parent directory',
  )

  const stagingDir = await mkdtemp(join(workParent, `.d2-migrate-stage-${process.pid}-`))
  let stagingMoved = false
  let backupDir: string | null = null

  try {
    const target = new FileRealmStorage({
      dataDir: stagingDir,
      maxBackupsPerChar,
      tables: itemTables,
    })
    await target.init(`migrate-sqlite-to-file-${process.pid}`, { hydrateSessions: false })

    if (tableSet.has('accounts')) {
      for (const rec of snapshot.accounts.values()) {
        await target.accounts.create(rec)
      }
    }

    if (tableSet.has('characters')) {
      for (const ch of snapshot.characters.values()) {
        await target.characters.create(ch.meta, ch.d2sBytes)
      }
    }

    if (tableSet.has('backups') && tableSet.has('characters')) {
      for (const list of snapshot.backups.values()) {
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!
          await target.characters.writeBackupDirect(b.charName, b.versionId, b.d2sBytes)
        }
      }
    }

    for (const [charKey, epoch] of snapshot.epochWatermarks.entries()) {
      if (epoch > 0) {
        await target.characters.setEpochWatermark(charKey, epoch)
      }
    }

    if (tableSet.has('ladder') && snapshot.ladderEntries.length > 0) {
      await target.ladder.replaceAll(snapshot.ladderEntries)
    }

    if (tableSet.has('social')) {
      for (const rec of snapshot.socialRecords.values()) {
        await target.social.save(rec)
      }
    }

    if (tableSet.has('motd') && snapshot.motd !== null) {
      await target.motd.set(snapshot.motd)
    }

    if (tableSet.has('world_events') && snapshot.worldEvents !== null) {
      const weStore = new FileWorldEventStore(stagingDir)
      await weStore.write(snapshot.worldEvents)
    }

    if (includeSessions && tableSet.has('sessions')) {
      for (const rec of snapshot.sessions.values()) {
        await target.sessions.set(rec)
      }
    }

    // Verify staged directory strictly read-only BEFORE swapping into target dataDir.
    const stagedSnapshot = await readFileSnapshotReadOnly(
      stagingDir,
      includeSessions,
      tableSet,
      itemTables,
      false,
    )
    verifySnapshotsEqual(snapshot, stagedSnapshot, includeSessions, tableSet)

    if (!dirExists) {
      await rename(stagingDir, dataDir)
      stagingMoved = true
      return stagedSnapshot
    }

    backupDir = await mkdtemp(join(workParent, `.d2-migrate-bak-${process.pid}-`))
    const movedToBackup: string[] = []
    const movedToTarget: string[] = []
    try {
      for (let i = 0; i < REALM_SUBDIRS.length; i++) {
        const sub = REALM_SUBDIRS[i]!
        const dstSub = join(dataDir, sub)
        if (await assertPathNotSymlinkIfExists(dstSub, 'dir', `target ${sub} directory`)) {
          await rename(dstSub, join(backupDir, sub))
          movedToBackup.push(sub)
        }
      }
      for (let i = 0; i < REALM_SUBDIRS.length; i++) {
        const sub = REALM_SUBDIRS[i]!
        const srcSub = join(stagingDir, sub)
        if (await assertPathNotSymlinkIfExists(srcSub, 'dir', `staged ${sub} directory`)) {
          await rename(srcSub, join(dataDir, sub))
          movedToTarget.push(sub)
        }
      }
    } catch (swapErr) {
      // Roll back target subdirectories to preserve prior data on any swap error.
      for (let i = 0; i < movedToTarget.length; i++) {
        const sub = movedToTarget[i]!
        await rm(join(dataDir, sub), { recursive: true, force: true }).catch(() => {})
      }
      for (let i = 0; i < movedToBackup.length; i++) {
        const sub = movedToBackup[i]!
        await rename(join(backupDir, sub), join(dataDir, sub)).catch(() => {})
      }
      throw swapErr
    }

    return stagedSnapshot
  } finally {
    if (!stagingMoved) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
    }
    if (backupDir !== null) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Performs lossless bidirectional File <-> SQLite migration (or read-only cross-store
 * verification when `verifyOnly: true`) with live-lock refusal and mandatory SHA-256 verification.
 */
export async function migrateFileToSqlite(
  options: MigrateStorageOptions,
): Promise<StorageMigrationReport> {
  if (
    typeof options.dataDir !== 'string' ||
    options.dataDir.trim().length === 0 ||
    options.dataDir.includes('\0')
  ) {
    throw new RealmDomainError('BAD_REQUEST', 'dataDir must be a non-empty path', 400)
  }
  if (
    typeof options.sqlitePath !== 'string' ||
    options.sqlitePath.trim().length === 0 ||
    options.sqlitePath.includes('\0')
  ) {
    throw new RealmDomainError('BAD_REQUEST', 'sqlitePath must be a non-empty path', 400)
  }
  if (options.sqlitePath === ':memory:') {
    throw new RealmDomainError(
      'BAD_REQUEST',
      'sqlitePath cannot be :memory: for persistent migration',
      400,
    )
  }

  const direction: StorageMigrationDirection = options.direction ?? 'file-to-sqlite'
  const overwrite = options.overwrite === true
  const includeSessions = options.includeSessions === true
  const verifyOnly = options.verifyOnly === true
  const forceIgnoreLocks = options.forceIgnoreLocks === true
  const itemTables = options.itemTables ?? getDefault113cItemDataTables()
  const tableSet = new Set<StorageMigrationTable>(options.tables ?? ALL_STORAGE_MIGRATION_TABLES)

  const absDataDir = resolve(options.dataDir)
  const absSqlitePath = resolve(options.sqlitePath)

  // Path rule: the SQLite file and its sidecars must be regular files as supplied; directories
  // are resolved to their canonical location (a symlinked `dataDir` or parent is followed, not
  // rejected). Everything below operates on the canonical paths.
  const realSqlitePath = canonicalizeSqliteDatabasePath(absSqlitePath, 'sqlitePath')
  const realDataDir = canonicalizeDirectoryPath(absDataDir, 'dataDir')

  // Reject overlapping dataDir & sqlitePath (prevents mutating source or deleting DB on overwrite).
  // The canonical comparison also catches a sqlitePath that reaches dataDir through a symlinked
  // ancestor whose tail does not exist yet.
  if (
    isSameOrSubPath(absSqlitePath, absDataDir) ||
    isSameOrSubPath(absDataDir, absSqlitePath) ||
    isSameOrSubPath(realSqlitePath, realDataDir) ||
    isSameOrSubPath(realDataDir, realSqlitePath)
  ) {
    throw new RealmDomainError(
      'BAD_REQUEST',
      'dataDir and sqlitePath must not overlap or nest inside each other',
      400,
    )
  }

  // Strictly read-only source snapshot (checks live locks BEFORE reading full payload).
  const failOnActiveLocks = !verifyOnly && !forceIgnoreLocks
  const sourceSnapshot =
    direction === 'file-to-sqlite'
      ? await readFileSnapshotReadOnly(
          realDataDir,
          includeSessions,
          tableSet,
          itemTables,
          failOnActiveLocks,
        )
      : await readSqliteSnapshotReadOnly(
          realSqlitePath,
          includeSessions,
          tableSet,
          itemTables,
          failOnActiveLocks,
        )

  let targetSnapshot: RealmDataSnapshot
  if (!verifyOnly) {
    if (direction === 'file-to-sqlite') {
      targetSnapshot = await writeSnapshotToSqlite(
        realSqlitePath,
        sourceSnapshot,
        overwrite,
        includeSessions,
        tableSet,
        options.maxBackupsPerChar,
        itemTables,
      )
    } else {
      targetSnapshot = await writeSnapshotToFile(
        realDataDir,
        sourceSnapshot,
        overwrite,
        includeSessions,
        tableSet,
        options.maxBackupsPerChar,
        itemTables,
      )
    }
  } else {
    targetSnapshot =
      direction === 'file-to-sqlite'
        ? await readSqliteSnapshotReadOnly(realSqlitePath, includeSessions, tableSet, itemTables, false)
        : await readFileSnapshotReadOnly(realDataDir, includeSessions, tableSet, itemTables, false)
    verifySnapshotsEqual(sourceSnapshot, targetSnapshot, includeSessions, tableSet)
  }

  const warnings = [...sourceSnapshot.warnings, ...targetSnapshot.warnings]
  return {
    direction,
    dataDir: absDataDir,
    sqlitePath: absSqlitePath,
    verifyOnly,
    includeSessions,
    sourceCounts: countSnapshot(sourceSnapshot),
    targetCounts: countSnapshot(targetSnapshot),
    verified: true,
    warnings,
  }
}

// ─── CLI Entrypoint (guarded via isEntrypoint) ───────────────────────────────

function parseMigrateCliArgs(argv: readonly string[]): MigrateStorageOptions | null {
  let dataDir = ''
  let sqlitePath = ''
  let direction: StorageMigrationDirection = 'file-to-sqlite'
  let overwrite = false
  let includeSessions = false
  let verifyOnly = false
  let forceIgnoreLocks = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') {
      return null
    } else if (arg === '--reverse') {
      direction = 'sqlite-to-file'
    } else if (arg === '--overwrite') {
      overwrite = true
    } else if (arg === '--include-sessions') {
      includeSessions = true
    } else if (arg === '--verify-only') {
      verifyOnly = true
    } else if (arg === '--force-ignore-locks') {
      forceIgnoreLocks = true
    } else if (arg.startsWith('--from-dir=')) {
      dataDir = arg.slice('--from-dir='.length)
    } else if (arg === '--from-dir' || arg === '--data-dir') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      dataDir = argv[++i]!
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length)
    } else if (arg.startsWith('--to-sqlite=')) {
      sqlitePath = arg.slice('--to-sqlite='.length)
    } else if (arg === '--to-sqlite' || arg === '--sqlite-path') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      sqlitePath = argv[++i]!
    } else if (arg.startsWith('--sqlite-path=')) {
      sqlitePath = arg.slice('--sqlite-path='.length)
    } else if (arg.startsWith('--direction=')) {
      const val = arg.slice('--direction='.length)
      if (val !== 'file-to-sqlite' && val !== 'sqlite-to-file') return null
      direction = val
    } else if (arg === '--direction') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      const val = argv[++i]!
      if (val !== 'file-to-sqlite' && val !== 'sqlite-to-file') return null
      direction = val
    } else {
      return null
    }
  }

  if (dataDir.length === 0 || sqlitePath.length === 0) return null
  return {
    dataDir,
    sqlitePath,
    direction,
    overwrite,
    includeSessions,
    verifyOnly,
    forceIgnoreLocks,
  }
}

function isDirectEntrypoint(): boolean {
  if (typeof process === 'undefined' || !Array.isArray(process.argv)) return false
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry.length === 0) return false
  try {
    const resolvedEntry = lstatSync(entry).isSymbolicLink() ? realpathSync(entry) : resolve(entry)
    const selfPath = fileURLToPath(import.meta.url)
    return resolvedEntry === selfPath || safeRealpathIfExists(resolvedEntry) === safeRealpathIfExists(selfPath)
  } catch {
    return false
  }
}

if (isDirectEntrypoint()) {
  const opts = parseMigrateCliArgs(process.argv.slice(2))
  if (opts === null) {
    process.stderr.write(
      'Usage: migrate-file-to-sqlite.ts --from-dir <dataDir> --to-sqlite <sqlitePath> [--reverse] [--overwrite] [--include-sessions] [--verify-only] [--force-ignore-locks]\n',
    )
    process.exitCode = 2
  } else {
    migrateFileToSqlite(opts)
      .then((report) => {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.stack ?? err.message : String(err)
        process.stderr.write(`Storage migration failed: ${msg}\n`)
        process.exitCode = 1
      })
  }
}
