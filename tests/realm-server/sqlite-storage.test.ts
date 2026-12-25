/**
 * Issue #2212 Stage 2 Milestone M4a — SQLite WAL Storage Contract Parity, Fencing Epoch,
 * Bidirectional Offline Migrator, PvPGN SQLite Import & Litestream WAL File-Replica DR Drill
 * (`tests/realm-server/sqlite-storage.test.ts`).
 *
 * Covers:
 * 1. SQLite PRAGMAs (`wal`, `foreign_keys`, `busy_timeout`, `synchronous`, `user_version`,
 *    `wal_autocheckpoint`), `0o600` file permissions, symlink rejection (DB/WAL/SHM),
 *    forward `user_version = 99` fail-closed `RangeError`, and sync-only `runImmediateTransaction`.
 * 2. Full 7-store contract parity with `FileRealmStorage` (`accounts` incl. literal `_`/`%`
 *    `INSTR` search, `characters` incl. `400` vs `404` `readBackup`, 20-slot backup ring,
 *    `ON DELETE CASCADE` retaining watermarks, corrupt `.d2s` guard, `locks`, `ladder` incl.
 *    `experience >>> 0`, `sessions` incl. `expires_at <= nowMs` & 200-session concurrent wave,
 *    `social`, `motd`) + `SqliteWorldEventStore` + `appendAuditMirror`/`readRecentAuditMirror`
 *    + `verifyIntegrity()`.
 * 3. Fencing Epoch, `transitionCharLock`, `saveD2s` `409 STALE_EPOCH`, `renewCharLock` /
 *    `renewCharLocksBatch`, and `forceReclaimExpiredOrNodeLocks` (strict `AND`, `ignoreLeaseExpiry`,
 *    in-place `pendingAdminHold` -> `admin_maintenance` handoff) across BOTH `SqliteRealmStorage`
 *    AND `FileRealmStorage`.
 * 4. Offline bidirectional `migrateFileToSqlite` (`file-to-sqlite` & `sqlite-to-file`, live-lock
 *    refusal, strictly read-only source, path overlap/symlink guard, 20-slot backup + epoch
 *    watermark SHA-256 parity) & `importPvpgnDirectory({ storage: 'sqlite' })`.
 * 5. Real Litestream WAL file-replica DR drill via `deploy/restore-from-litestream.sh`
 *    (`--verify-only` strictly read-only, `--timestamp` PITR shim, global `+1000` `fencing_epoch`
 *    bump across BOTH locked AND unlocked characters/watermarks, stale lock cleanup, `0o600`
 *    mode, corrupt `.d2s` fail-closed, and symlink rejection).
 * 6. Gate 2 repair regressions (finding IDs in the test names): non-finite leases, fencing-epoch
 *    monotonicity, buffer aliasing, fail-closed `char-epochs.json`, staged (atomic) migration,
 *    read-only SQLite sources, size-limit and ordering parity, and restore-script CLI hardening.
 * 7. The path rule: symlinks are rejected only on the SQLite file and its `-wal`/`-shm`; directories
 *    (immediate parent, `dataDir`, importer `outDir`/`pvpgnDir`) are resolved, overlap checks use the
 *    resolved paths, and a non-directory ancestor is rejected — for `SqliteRealmStorage`, the
 *    migrator, the importer and the restore script.
 */

import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, statSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  migrateFileToSqlite,
  type StorageMigrationReport,
} from '../../realm-server/import/migrate-file-to-sqlite.ts'
import {
  PVPGN_CHARINFO_MAGIC,
  PVPGN_CHARINFO_VERSION,
  PVPGN_LADDER_HEADER_SIZE,
  computePvpgnLadderChecksum,
  importPvpgnDirectory,
} from '../../realm-server/import/pvpgn-importer.ts'
import {
  FileRealmStorage,
  MAX_MOTD_FILE_BYTES,
  MAX_SOCIAL_FILE_BYTES,
  SESSION_RECORD_SCHEMA_VERSION,
  hashSessionToken,
} from '../../realm-server/storage/file-storage.ts'
import {
  CURRENT_SQLITE_SCHEMA_VERSION,
  getSqliteUserVersion,
  runSqliteMigrations,
} from '../../realm-server/storage/migrations/index.ts'
import { formatPvpgnPasshash1 } from '../../realm-server/storage/password-hasher.ts'
import {
  SqliteRealmStorage,
  openNodeSqliteDatabase,
  runImmediateTransaction,
} from '../../realm-server/storage/sqlite-storage.ts'
import {
  FileWorldEventStore,
  WORLD_EVENTS_SCHEMA_VERSION,
  type WorldEventsFileData,
} from '../../realm-server/world-events.ts'
import {
  extractCharSummaryFromD2s,
  readD2s,
  writeD2sSave113c,
} from '../../src/netproto/index.ts'
import {
  RealmDomainError,
  SessionService,
  buildStarterRealmD2s113c,
  charSummaryToJson,
  unixSecondsToWindowsFileTime,
  type RealmCharacterMeta,
  type RealmLadderStoredEntry,
  type RealmSessionRecord,
  type RealmStorage,
  type StaleLockRecoveryEntry,
} from '../../src/server-host/index.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')
const TSX_BIN = resolve(REPO_ROOT, 'node_modules', '.bin', 'tsx')
const MIGRATE_CLI = resolve(REPO_ROOT, 'realm-server', 'import', 'migrate-file-to-sqlite.ts')
const RESTORE_SCRIPT = resolve(REPO_ROOT, 'deploy', 'restore-from-litestream.sh')

const tempDirs: string[] = []
const openStorages: SqliteRealmStorage[] = []

async function makeTempDir(prefix = 'd2web-sqlite-test-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackSqlite(storage: SqliteRealmStorage): SqliteRealmStorage {
  openStorages.push(storage)
  return storage
}

afterEach(async () => {
  while (openStorages.length > 0) {
    const s = openStorages.pop()!
    try {
      s.close()
    } catch {
      // Ignore already-closed instances.
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeMetaAndSave(
  charName: string,
  accountName: string,
  level = 1,
  gold = 0,
  updatedAt = 1_700_000_000_000,
): { readonly meta: RealmCharacterMeta; readonly d2s: Uint8Array } {
  let d2s = buildStarterRealmD2s113c({
    name: charName,
    classId: 1,
    expansion: true,
    hardcore: false,
    ladder: true,
    mapSeed: 0x13572468,
    timestampSec: 1_700_000_000,
  })
  if (level !== 1 || gold !== 0) {
    const decoded = readD2s(d2s)
    d2s = writeD2sSave113c({
      ...decoded,
      level,
      attributes: { ...decoded.attributes, level, experience: level * 1000, gold },
    })
  }
  const meta: RealmCharacterMeta = {
    charName,
    accountName,
    createdAt: 1_700_000_000_000,
    updatedAt,
    playerInfoFileTime: unixSecondsToWindowsFileTime(1_700_000_000),
    summary: charSummaryToJson(extractCharSummaryFromD2s(d2s)),
  }
  return { meta, d2s }
}

function makeSessionRecord(
  token: string,
  accountName: string,
  overrides?: Partial<Omit<RealmSessionRecord, 'token' | 'accountName'>>,
): RealmSessionRecord {
  return {
    token,
    accountName,
    createdAt: overrides?.createdAt ?? 1_000,
    expiresAt: overrides?.expiresAt ?? 100_000,
    lastSeenAt: overrides?.lastSeenAt ?? 1_000,
    ...(overrides?.selectedCharName !== undefined
      ? { selectedCharName: overrides.selectedCharName }
      : {}),
  }
}

async function listRelativeFilesWithHashes(dir: string, prefix = ''): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const entries = await readdir(dir, { withFileTypes: true })
  for (let i = 0; i < entries.length; i++) {
    const ent = entries[i]!
    const rel = prefix.length > 0 ? `${prefix}/${ent.name}` : ent.name
    const full = join(dir, ent.name)
    if (ent.isDirectory()) {
      const sub = await listRelativeFilesWithHashes(full, rel)
      for (const [k, v] of sub.entries()) {
        out.set(k, v)
      }
    } else if (ent.isFile()) {
      const buf = await readFile(full)
      out.set(rel, createHash('sha256').update(buf).digest('hex'))
    }
  }
  return out
}

function buildPvpgnCharInfo192(opts: {
  readonly charName: string
  readonly accountName: string
  readonly createTime: number
  readonly lastTime: number
}): Uint8Array {
  const buf = new Uint8Array(192)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, PVPGN_CHARINFO_MAGIC, true)
  view.setUint32(0x04, PVPGN_CHARINFO_VERSION, true)
  view.setUint32(0x08, opts.createTime >>> 0, true)
  view.setUint32(0x0c, opts.lastTime >>> 0, true)
  const writeStr = (off: number, maxLen: number, str: string): void => {
    const s = str.slice(0, maxLen - 1)
    for (let i = 0; i < s.length; i++) {
      buf[off + i] = s.charCodeAt(i) & 0xff
    }
  }
  writeStr(0x30, 16, opts.charName)
  writeStr(0x40, 16, opts.accountName)
  writeStr(0x50, 32, 'D2Realm')
  return buf
}

function buildPvpgnBinaryLadder(
  records: ReadonlyArray<{
    readonly experience: number
    readonly status: number
    readonly level: number
    readonly charClass: number
    readonly charName: string
  }>,
  ladderType = 0x1b,
): Uint8Array {
  const indexEnd = PVPGN_LADDER_HEADER_SIZE + 12
  const buf = new Uint8Array(indexEnd + records.length * 24)
  const view = new DataView(buf.buffer)
  view.setUint32(0, 1, true) // maxType
  view.setUint32(4, 0, true) // checksum placeholder
  view.setUint32(PVPGN_LADDER_HEADER_SIZE + 0, ladderType >>> 0, true)
  view.setUint32(PVPGN_LADDER_HEADER_SIZE + 4, indexEnd >>> 0, true)
  view.setUint32(PVPGN_LADDER_HEADER_SIZE + 8, records.length >>> 0, true)

  let cursor = indexEnd
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!
    view.setUint32(cursor + 0, rec.experience >>> 0, true)
    view.setUint16(cursor + 4, rec.status & 0xffff, true)
    buf[cursor + 6] = rec.level & 0xff
    buf[cursor + 7] = rec.charClass & 0xff
    const name = rec.charName.slice(0, 15)
    for (let j = 0; j < name.length; j++) {
      buf[cursor + 8 + j] = name.charCodeAt(j) & 0xff
    }
    cursor += 24
  }
  const csum = computePvpgnLadderChecksum(buf)
  view.setUint32(4, csum >>> 0, true)
  return buf
}

interface CmdResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

function execCmd(
  bin: string,
  args: readonly string[],
  opts?: {
    readonly cwd?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly timeoutMs?: number | undefined
  },
): Promise<CmdResult> {
  return new Promise((resolveCmd) => {
    execFile(
      bin,
      [...args],
      {
        cwd: opts?.cwd ?? REPO_ROOT,
        env: opts?.env ?? process.env,
        timeout: opts?.timeoutMs ?? 20_000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err === null) {
          resolveCmd({ code: 0, stdout, stderr })
          return
        }
        const rawCode = (err as { readonly code?: unknown }).code
        const code = typeof rawCode === 'number' ? rawCode : 1
        resolveCmd({ code, stdout, stderr })
      },
    )
  })
}

// ─── 1. SQLite PRAGMAs, Schema Migrations & Hardening ────────────────────────

describe('M4a-1: SQLite PRAGMAs, Schema Hardening & Sync-Only Transactions', () => {
  it('enforces WAL mode, foreign_keys, busy_timeout, synchronous=NORMAL, user_version=1, wal_autocheckpoint & 0o600 permissions', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'nested', 'realm.sqlite')
    const storage = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    const init = await storage.init('boot-pragma')

    expect(init.bootId).toBe('boot-pragma')
    expect(init.schemaVersion).toBe(CURRENT_SQLITE_SCHEMA_VERSION)
    expect(init.schemaVersion).toBe(1)
    expect(init.recoveredLocks).toEqual([])

    const db = storage.getDatabase()
    const journalMode = db.prepare('PRAGMA journal_mode').get()
    expect(String(journalMode?.journal_mode).toLowerCase()).toBe('wal')

    const fk = db.prepare('PRAGMA foreign_keys').get()
    expect(Number(fk?.foreign_keys)).toBe(1)

    const busy = db.prepare('PRAGMA busy_timeout').get()
    expect(Number(busy?.timeout)).toBe(5000)

    const sync = db.prepare('PRAGMA synchronous').get()
    expect(Number(sync?.synchronous)).toBe(1) // NORMAL

    expect(getSqliteUserVersion(db)).toBe(1)

    const autoCkpt = db.prepare('PRAGMA wal_autocheckpoint').get()
    expect(Number(autoCkpt?.wal_autocheckpoint)).toBe(1000)

    if (process.platform !== 'win32') {
      const st = await stat(dbPath)
      expect(st.mode & 0o777).toBe(0o600)
    }

    // Also verify configurable walAutocheckpoint: 0 (Litestream-exclusive checkpointing mode)
    const dbPath0 = join(dir, 'litestream-ckpt0.sqlite')
    const storage0 = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: dbPath0, walAutocheckpoint: 0 }),
    )
    const ckpt0 = storage0.getDatabase().prepare('PRAGMA wal_autocheckpoint').get()
    expect(Number(ckpt0?.wal_autocheckpoint)).toBe(0)

    // Idempotent close()
    storage0.close()
    storage0.close()
  })

  it('rejects target/WAL/SHM symlinks BEFORE opening, resolves a symlinked parent directory, and fails closed on forward user_version = 99', async () => {
    const dir = await makeTempDir()
    const outsideDir = await makeTempDir('d2web-sqlite-outside-')

    // 1. A symlinked parent directory is resolved, not rejected: the database is created inside
    //    the link's real target and the link itself is left alone.
    const symParent = join(dir, 'sym-parent')
    await symlink(outsideDir, symParent)
    const viaLink = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(symParent, 'realm.sqlite') }),
    )
    await viaLink.init('boot-sym-parent')
    viaLink.close()
    expect((await lstat(join(outsideDir, 'realm.sqlite'))).isFile()).toBe(true)
    expect((await lstat(symParent)).isSymbolicLink()).toBe(true)

    // 2. Symlinked target DB file
    const outsideDb = join(outsideDir, 'real.sqlite')
    await writeFile(outsideDb, '')
    const symDb = join(dir, 'sym.sqlite')
    await symlink(outsideDb, symDb)
    expect(() => new SqliteRealmStorage({ sqlitePath: symDb })).toThrow(RealmDomainError)

    // 3. Symlinked -wal sidecar
    const dbWalTest = join(dir, 'wal-sym.sqlite')
    const outsideWal = join(outsideDir, 'fake.wal')
    await writeFile(outsideWal, '')
    await symlink(outsideWal, `${dbWalTest}-wal`)
    expect(() => new SqliteRealmStorage({ sqlitePath: dbWalTest })).toThrow(RealmDomainError)

    // 4. Symlinked -shm sidecar
    const dbShmTest = join(dir, 'shm-sym.sqlite')
    const outsideShm = join(outsideDir, 'fake.shm')
    await writeFile(outsideShm, '')
    await symlink(outsideShm, `${dbShmTest}-shm`)
    expect(() => new SqliteRealmStorage({ sqlitePath: dbShmTest })).toThrow(RealmDomainError)

    // 5. Invalid constructor arguments fail closed with RangeError
    expect(() => new SqliteRealmStorage({ sqlitePath: '' })).toThrow(RangeError)
    expect(() => new SqliteRealmStorage({ sqlitePath: ':memory:', busyTimeoutMs: -1 })).toThrow(
      RangeError,
    )
    expect(
      () => new SqliteRealmStorage({ sqlitePath: ':memory:', walAutocheckpoint: 999_999 }),
    ).toThrow(RangeError)

    // 6. Forward schema user_version = 99 fails closed with RangeError
    const futureDbPath = join(dir, 'future-v99.sqlite')
    const rawFuture = openNodeSqliteDatabase(futureDbPath)
    try {
      rawFuture.exec('PRAGMA user_version = 99')
      expect(() => runSqliteMigrations(rawFuture)).toThrow(RangeError)
    } finally {
      rawFuture.close()
    }
    expect(() => new SqliteRealmStorage({ sqlitePath: futureDbPath })).toThrow(RangeError)
  })

  it('enforces strictly synchronous runImmediateTransaction (nested savepoints, rollback, and async/Promise rejection)', () => {
    const storage = trackSqlite(new SqliteRealmStorage({ sqlitePath: ':memory:' }))
    const db = storage.getDatabase()

    // Async / Promise-returning callback MUST be rejected with TypeError and cleanly rolled back!
    expect(() =>
      runImmediateTransaction(db, async () => {
        db.prepare(
          `INSERT INTO server_meta (key, value_json, updated_at) VALUES ('async_leak', '{}', 1)`,
        ).run()
        return 'should-fail'
      }),
    ).toThrow(TypeError)
    expect(db.isTransaction).toBe(false)
    expect(db.prepare("SELECT * FROM server_meta WHERE key = 'async_leak'").get()).toBeUndefined()

    // Nested savepoint rollback preserves outer transaction while discarding inner failure
    const outerRes = runImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO server_meta (key, value_json, updated_at) VALUES ('outer_ok', '{"v":1}', 10)`,
      ).run()
      expect(() =>
        runImmediateTransaction(db, () => {
          db.prepare(
            `INSERT INTO server_meta (key, value_json, updated_at) VALUES ('inner_fail', '{}', 20)`,
          ).run()
          throw new Error('inner-boom')
        }),
      ).toThrow('inner-boom')
      return 'outer-committed'
    })
    expect(outerRes).toBe('outer-committed')
    expect(db.isTransaction).toBe(false)
    expect(db.prepare("SELECT * FROM server_meta WHERE key = 'outer_ok'").get()).toBeDefined()
    expect(db.prepare("SELECT * FROM server_meta WHERE key = 'inner_fail'").get()).toBeUndefined()
  })
})

// ─── 2. Full 7-Store Contract Parity, WorldEvents, Audit Mirror & Integrity ─

describe('M4a-2: SqliteRealmStorage Full 7-Store Contract Parity & Extensions', () => {
  it('provides exact accounts parity including PvPGN literal _/% search(), list pagination, duplicates & withAccountLock', async () => {
    const dir = await makeTempDir()
    const storage = trackSqlite(new SqliteRealmStorage({ sqlitePath: join(dir, 'acct.sqlite') }))
    await storage.init('boot-acct')

    const hash = { scheme: 'xsha1-v1' as const, hex: formatPvpgnPasshash1('secret') }
    await storage.accounts.create({
      username: '[Clan]Bob',
      passwordHash: hash,
      banned: false,
      createdAt: 1000,
    })
    await storage.accounts.create({
      username: 'alpha_one',
      passwordHash: hash,
      banned: false,
      createdAt: 1001,
    })
    await storage.accounts.create({
      username: 'alphaXone',
      passwordHash: hash,
      banned: false,
      createdAt: 1002,
    })
    await storage.accounts.create({
      username: 'sale%50',
      passwordHash: hash,
      banned: false,
      createdAt: 1003,
    })
    await storage.accounts.create({
      username: 'sale9950',
      passwordHash: hash,
      banned: false,
      createdAt: 1004,
    })

    // Duplicate account rejected with 409 ACCOUNT_ALREADY_EXISTS (case-insensitive)
    await expect(
      storage.accounts.create({
        username: '[clan]bob',
        passwordHash: hash,
        banned: false,
        createdAt: 2000,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_ALREADY_EXISTS', httpStatus: 409 })

    // Missing update rejected with 404 ACCOUNT_NOT_FOUND
    await expect(
      storage.accounts.update({
        username: 'NoSuchAcct',
        passwordHash: hash,
        banned: false,
        createdAt: 1,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND', httpStatus: 404 })

    // Case-insensitive lookup
    expect((await storage.accounts.getByUsername('[CLAN]BOB'))?.username).toBe('[Clan]Bob')

    // PvPGN literal `_` and `%` search (INSTR, NOT SQL LIKE wildcards!)
    expect((await storage.accounts.search('_')).map((a) => a.username)).toEqual(['alpha_one'])
    expect((await storage.accounts.search('%')).map((a) => a.username)).toEqual(['sale%50'])
    expect((await storage.accounts.search('clan')).map((a) => a.username)).toEqual(['[Clan]Bob'])

    // Sorted pagination list(offset, limit)
    const allListed = await storage.accounts.list(0, 10)
    expect(allListed.map((a) => a.username)).toEqual([
      '[Clan]Bob',
      'alpha_one',
      'alphaXone',
      'sale%50',
      'sale9950',
    ])
    expect((await storage.accounts.list(2, 2)).map((a) => a.username)).toEqual([
      'alphaXone',
      'sale%50',
    ])

    // Re-entrant withAccountLock serializes concurrent increments
    await Promise.all(
      Array.from({ length: 8 }, () =>
        storage.accounts.withAccountLock('[Clan]Bob', async () => {
          const cur = (await storage.accounts.getByUsername('[Clan]Bob'))!
          await storage.accounts.update({ ...cur, flags: (cur.flags ?? 0) + 1 })
        }),
      ),
    )
    expect((await storage.accounts.getByUsername('[Clan]Bob'))?.flags).toBe(8)
  })

  it('enforces characters parity: 20-slot backup ring, 400 vs 404 readBackup, corrupt .d2s guard, ON DELETE CASCADE retaining epoch watermark & cap enforcement', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'chars.sqlite')
    const storage = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    await storage.init('boot-chars')

    // 1. Concurrent maxCharsPerAccount cap enforcement (14 concurrent -> strictly 8 succeed)
    const raceNames = [
      'CharA', 'CharB', 'CharC', 'CharD', 'CharE', 'CharF', 'CharG',
      'CharH', 'CharI', 'CharJ', 'CharK', 'CharL', 'CharM', 'CharN',
    ]
    const raceResults = await Promise.allSettled(
      raceNames.map((name) => {
        const { meta, d2s } = makeMetaAndSave(name, 'RaceAcct')
        return storage.characters.create(meta, d2s, { maxCharsPerAccount: 8 })
      }),
    )
    expect(raceResults.filter((r) => r.status === 'fulfilled')).toHaveLength(8)
    const rejected = raceResults.filter((r) => r.status === 'rejected')
    expect(rejected).toHaveLength(6)
    for (let i = 0; i < rejected.length; i++) {
      const r = rejected[i]!
      if (r.status === 'rejected') {
        expect((r.reason as RealmDomainError).code).toBe('CHARACTER_LIMIT_REACHED')
      }
    }
    expect(await storage.characters.listByAccount('RaceAcct')).toHaveLength(8)

    // 2. touchSelectedAt ownership guard
    const firstChar = (await storage.characters.listByAccount('RaceAcct'))[0]!
    const touched = await storage.characters.touchSelectedAt(firstChar.charName, 'RaceAcct', 55_555)
    expect(touched.selectedAt).toBe(55_555)
    await expect(
      storage.characters.touchSelectedAt(firstChar.charName, 'OtherAcct', 66_666),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', httpStatus: 403 })

    // 3. Corrupt .d2s pre-overwrite guard (never overwrites live save or adds backups)
    const initial = makeMetaAndSave('RingHero', 'RingAcct', 1, 10)
    await storage.characters.create(initial.meta, initial.d2s)
    const badMagic = initial.d2s.slice()
    badMagic[0] = 0x00
    const badVersion = initial.d2s.slice()
    badVersion[4] = 99
    const badChecksum = initial.d2s.slice()
    badChecksum[0x0c] = (badChecksum[0x0c]! ^ 0xff) & 0xff
    const truncated = initial.d2s.slice(0, 100)
    for (const corrupt of [badMagic, badVersion, badChecksum, truncated]) {
      await expect(
        storage.characters.saveD2s('RingHero', corrupt, initial.meta.summary, 'leave', 1500),
      ).rejects.toMatchObject({ code: 'CORRUPT_SAVE' })
    }
    expect((await storage.characters.get('RingHero'))?.d2sBytes).toEqual(initial.d2s)
    expect(await storage.characters.listBackups('RingHero')).toEqual([])

    // 4. Default 20-slot backup ring rotation: 25 saves (gold 20..260) -> keeps 20 newest (gold 60..250)
    for (let i = 1; i <= 25; i++) {
      const next = makeMetaAndSave('RingHero', 'RingAcct', Math.min(99, i + 1), (i + 1) * 10)
      await storage.characters.saveD2s('RingHero', next.d2s, next.meta.summary, 'periodic', 2000 + i)
    }
    const backups = await storage.characters.listBackups('RingHero')
    expect(backups).toHaveLength(20)
    const newestBakBytes = await storage.characters.readBackup('RingHero', backups[0]!.versionId)
    const oldestBakBytes = await storage.characters.readBackup('RingHero', backups[19]!.versionId)
    expect(readD2s(newestBakBytes).attributes.gold).toBe(250)
    expect(readD2s(oldestBakBytes).attributes.gold).toBe(60)

    // 5. readBackup exact 400 (invalid syntax / traversal) vs 404 (valid syntax, missing row)
    await expect(storage.characters.readBackup('RingHero', '../evil.d2s')).rejects.toMatchObject({
      code: 'BACKUP_NOT_FOUND',
      httpStatus: 400,
    })
    await expect(storage.characters.readBackup('RingHero', 'bad-name')).rejects.toMatchObject({
      code: 'BACKUP_NOT_FOUND',
      httpStatus: 400,
    })
    await expect(
      storage.characters.readBackup('RingHero', '000000000009999-000999-leave.d2s'),
    ).rejects.toMatchObject({
      code: 'BACKUP_NOT_FOUND',
      httpStatus: 404,
    })

    // 6. restoreBackup rolls back to oldest retained (gold=60) and rotates live (gold=260) as pre_rollback
    await storage.characters.restoreBackup('RingHero', backups[19]!.versionId, 9000)
    const afterRollback = await storage.characters.get('RingHero')
    expect(readD2s(afterRollback!.d2sBytes).attributes.gold).toBe(60)
    const afterBackups = await storage.characters.listBackups('RingHero')
    expect(afterBackups).toHaveLength(20)
    expect(afterBackups[0]!.reason).toBe('pre_rollback')
    expect(
      readD2s(await storage.characters.readBackup('RingHero', afterBackups[0]!.versionId)).attributes
        .gold,
    ).toBe(260)

    // 7. Post-restart sequence monotonicity on identical (timestampMs, reason)
    storage.close()
    const restarted = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    const sameA = makeMetaAndSave('RingHero', 'RingAcct', 30, 500)
    const sameB = makeMetaAndSave('RingHero', 'RingAcct', 31, 600)
    const resA = await restarted.characters.saveD2s('RingHero', sameA.d2s, sameA.meta.summary, 'periodic', 9000)
    const resB = await restarted.characters.saveD2s('RingHero', sameB.d2s, sameB.meta.summary, 'periodic', 9000)
    expect(resA.backupVersionId).not.toBe(resB.backupVersionId)

    // 8. Raise fencing epoch via lock, then delete character: ON DELETE CASCADE removes backups
    //    while character_epoch_watermarks retains epoch so recreating same name NEVER regresses!
    const lk1 = await restarted.locks.acquireCharLock('RingHero', {
      accountName: 'RingAcct',
      state: 'ingame',
      bootId: 'boot-chars',
      lockToken: 'tok-ring-1',
      acquiredAt: 9100,
    })
    await restarted.locks.releaseCharLock('RingHero', 'tok-ring-1')
    const lk2 = await restarted.locks.acquireCharLock('RingHero', {
      accountName: 'RingAcct',
      state: 'ingame',
      bootId: 'boot-chars',
      lockToken: 'tok-ring-2',
      acquiredAt: 9200,
    })
    await restarted.locks.releaseCharLock('RingHero', 'tok-ring-2')
    expect(lk2.fencingEpoch).toBeGreaterThan(lk1.fencingEpoch!)
    const preDeleteEpoch = lk2.fencingEpoch!

    expect(await restarted.characters.delete('RingHero')).toBe(true)
    expect(await restarted.characters.listBackups('RingHero')).toEqual([])
    const rawBackupCnt = restarted
      .getDatabase()
      .prepare("SELECT COUNT(*) AS c FROM character_backups WHERE char_key = 'ringhero'")
      .get()
    expect(Number(rawBackupCnt?.c)).toBe(0)
    expect(restarted.characters.listEpochWatermarks().get('ringhero')).toBe(preDeleteEpoch)

    // Recreated character inherits watermark epoch (>= preDeleteEpoch), never resetting to 0!
    const recreated = makeMetaAndSave('RingHero', 'RingAcct', 1, 0)
    const recreatedRec = await restarted.characters.create(recreated.meta, recreated.d2s)
    expect(recreatedRec.meta.fencingEpoch).toBe(preDeleteEpoch)
    const lk3 = await restarted.locks.acquireCharLock('RingHero', {
      accountName: 'RingAcct',
      state: 'pending',
      bootId: 'boot-chars',
      lockToken: 'tok-ring-3',
      acquiredAt: 9300,
    })
    expect(lk3.fencingEpoch).toBe(preDeleteEpoch + 1)

    // 9. restoreBackup does NOT snapshot corrupt live bytes into backup ring (maxBackupsPerChar: 1)
    const single = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(dir, 'single.sqlite'), maxBackupsPerChar: 1 }),
    )
    await single.init('boot-single')
    const s1 = makeMetaAndSave('OneBak', 'Acct', 1, 11)
    const s2 = makeMetaAndSave('OneBak', 'Acct', 2, 22)
    await single.characters.create(s1.meta, s1.d2s)
    const bInfo = await single.characters.saveD2s('OneBak', s2.d2s, s2.meta.summary, 'leave', 1000)
    single
      .getDatabase()
      .prepare("UPDATE characters SET d2s_bytes = X'000102' WHERE char_key = 'onebak'")
      .run()
    const roll = await single.characters.restoreBackup('OneBak', bInfo.backupVersionId!, 2000)
    expect(roll.backupVersionId).toBeNull()
    expect((await single.characters.listBackups('OneBak')).map((b) => b.versionId)).toEqual([
      bInfo.backupVersionId,
    ])
  })

  it('recovers stale locks from old boots, bumps fencingEpoch, and auto-restores corrupt live .d2s from latest backup', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'recover.sqlite')
    const storage1 = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    await storage1.init('boot-old')

    const v1 = makeMetaAndSave('CrashVictim', 'Acct', 1, 100)
    await storage1.characters.create(v1.meta, v1.d2s)
    const v2 = makeMetaAndSave('CrashVictim', 'Acct', 2, 250)
    await storage1.characters.saveD2s('CrashVictim', v2.d2s, v2.meta.summary, 'periodic', 2000)

    const oldLock = await storage1.locks.acquireCharLock('CrashVictim', {
      accountName: 'Acct',
      state: 'ingame',
      bootId: 'boot-old',
      lockToken: 'old-tok',
      acquiredAt: 2000,
      gameId: 33,
    })
    await storage1.locks.acquireCharLock('LiveHero', {
      accountName: 'Acct',
      state: 'ingame',
      bootId: 'boot-new',
      lockToken: 'new-tok',
      acquiredAt: 3000,
      gameId: 34,
    })

    // Corrupt live .d2s directly in DB to simulate torn crash write
    storage1
      .getDatabase()
      .prepare("UPDATE characters SET d2s_bytes = X'01020304' WHERE char_key = 'crashvictim'")
      .run()
    storage1.close()

    const warnings: StaleLockRecoveryEntry[] = []
    const storage2 = trackSqlite(
      new SqliteRealmStorage({
        sqlitePath: dbPath,
        onRecoveryWarning: (entry) => warnings.push(entry),
      }),
    )
    const init2 = await storage2.init('boot-new')
    expect(init2.recoveredLocks).toHaveLength(1)
    expect(warnings).toHaveLength(1)
    expect(init2.recoveredLocks[0]).toMatchObject({
      charName: 'CrashVictim',
      oldBootId: 'boot-old',
      gameId: 33,
      d2sValid: false,
    })
    expect(init2.recoveredLocks[0]!.restoredBackupId).toBeDefined()

    expect(await storage2.locks.getCharLock('CrashVictim')).toBeNull()
    expect((await storage2.locks.getCharLock('LiveHero'))?.bootId).toBe('boot-new')

    const restored = await storage2.characters.get('CrashVictim')
    expect(restored?.d2sBytes).toEqual(v1.d2s)
    expect(readD2s(restored!.d2sBytes).attributes.gold).toBe(100)
    expect(restored!.meta.fencingEpoch).toBe((oldLock.fencingEpoch ?? 1) + 1)
    expect(storage2.verifyIntegrity().ok).toBe(true)
  })

  it('enforces exclusive locks race, holder-validated pendingAdminHold, TOCTOU-free releaseCharLock in-place handoff & transitionLockOwner parity', async () => {
    const dir = await makeTempDir()
    const storage = trackSqlite(new SqliteRealmStorage({ sqlitePath: join(dir, 'locks.sqlite') }))
    await storage.init('boot-locks')

    // 10 concurrent lock acquisitions -> strictly 1 wins, 9 fail with 409 CHARACTER_LOCKED
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, (_, idx) =>
        storage.locks.acquireCharLock('HeroLock', {
          accountName: 'Acct',
          state: 'pending',
          bootId: 'boot-locks',
          lockToken: `tok-${idx}`,
          acquiredAt: 100 + idx,
          gameId: 10 + idx,
          nodeId: 'gs-01',
          leaseExpiresAt: 50_000,
        }),
      ),
    )
    const winners = attempts.filter((r) => r.status === 'fulfilled')
    const losers = attempts.filter((r) => r.status === 'rejected')
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(9)
    for (let i = 0; i < losers.length; i++) {
      const l = losers[i]!
      if (l.status === 'rejected') {
        expect((l.reason as RealmDomainError).code).toBe('CHARACTER_LOCKED')
      }
    }

    const winnerLock = winners[0]!.status === 'fulfilled' ? winners[0]!.value : null
    expect(winnerLock).not.toBeNull()
    const winnerToken = winnerLock!.lockToken
    expect(winnerLock!.fencingEpoch).toBe(1)

    // Wrong token transition fails with LOCK_TOKEN_MISMATCH
    await expect(
      storage.locks.transitionCharLock('HeroLock', 'wrong-tok', { state: 'ingame' }),
    ).rejects.toMatchObject({ code: 'LOCK_TOKEN_MISMATCH' })

    // pending -> ingame preserves fencingEpoch/nodeId/leaseExpiresAt
    const ingame = await storage.locks.transitionCharLock('HeroLock', winnerToken, {
      state: 'ingame',
      workerId: 2,
    })
    expect(ingame.state).toBe('ingame')
    expect(ingame.workerId).toBe(2)
    expect(ingame.fencingEpoch).toBe(1)
    expect(ingame.nodeId).toBe('gs-01')
    expect(ingame.leaseExpiresAt).toBe(50_000)

    // Holder validation on pendingAdminHold
    await expect(storage.locks.setPendingAdminHold('HeroLock', true)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', true, winnerToken),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    await storage.locks.setPendingAdminHold('HeroLock', true, 'admin-tok-42')
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', true, 'admin-tok-hijack'),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', false, 'admin-tok-wrong'),
    ).rejects.toMatchObject({ code: 'LOCK_TOKEN_MISMATCH' })

    // Game release hands off in-place to admin_maintenance, clears nodeId/leaseExpiresAt & bumps epoch!
    const released = await storage.locks.releaseCharLock('HeroLock', winnerToken)
    expect(released).toBe(false)
    const heldLock = await storage.locks.getCharLock('HeroLock')
    expect(heldLock).toMatchObject({
      state: 'admin_maintenance',
      owner: 'admin_maintenance',
      lockToken: 'admin-tok-42',
      fencingEpoch: 2,
    })
    expect(heldLock?.nodeId).toBeUndefined()
    expect(heldLock?.leaseExpiresAt).toBeUndefined()
    expect(heldLock?.pendingAdminHold).toBeUndefined()

    // Duplicate game release fails with LOCK_TOKEN_MISMATCH and preserves admin_maintenance
    await expect(storage.locks.releaseCharLock('HeroLock', winnerToken)).rejects.toMatchObject({
      code: 'LOCK_TOKEN_MISMATCH',
    })
    expect((await storage.locks.getCharLock('HeroLock'))?.state).toBe('admin_maintenance')

    // transitionLockOwner + final release
    const reowned = await storage.locks.transitionLockOwner('HeroLock', 'admin-tok-42', {
      state: 'admin_maintenance',
      owner: 'admin_maintenance',
      lockToken: 'admin-tok-99',
    })
    expect(reowned.lockToken).toBe('admin-tok-99')
    expect(reowned.fencingEpoch).toBe(3)
    expect(await storage.locks.releaseCharLock('HeroLock', 'admin-tok-99')).toBe(true)
    expect(await storage.locks.getCharLock('HeroLock')).toBeNull()
  })

  it('provides full ladder (incl. u32 experience >>> 0), sessions (200-session concurrent wave & expires_at <= nowMs), social, motd, worldEvents, audit mirror & verifyIntegrity parity', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'stores.sqlite')
    const storage = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    await storage.init('boot-stores')

    // 1. Ladder: u32 experience >>> 0 ordering (> 2^31) + class filter + tie-breakers + remove/replaceAll
    const highExpEntry: RealmLadderStoredEntry = {
      mode: 'sc_exp',
      name: 'HighXpSorc',
      charClass: 1,
      level: 99,
      experience: -1, // normalizes via >>> 0 to 0xffffffff (4294967295)
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 2000,
    }
    const midExpEntry: RealmLadderStoredEntry = {
      mode: 'sc_exp',
      name: 'MidXpSorc',
      charClass: 1,
      level: 99,
      experience: 3_520_485_254,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 1000,
    }
    const tieEarlyEntry: RealmLadderStoredEntry = {
      mode: 'sc_exp',
      name: 'TieEarlyPal',
      charClass: 3,
      level: 90,
      experience: 1_500_000_000,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 1000,
    }
    const tieLateEntry: RealmLadderStoredEntry = {
      mode: 'sc_exp',
      name: 'TieLatePal',
      charClass: 3,
      level: 90,
      experience: 1_500_000_000,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 2000,
    }
    await Promise.all([
      storage.ladder.upsertEntry(midExpEntry),
      storage.ladder.upsertEntry(highExpEntry),
      storage.ladder.upsertEntry(tieLateEntry),
      storage.ladder.upsertEntry(tieEarlyEntry),
    ])

    const qAll = await storage.ladder.query({ mode: 'sc_exp' })
    expect(qAll.total).toBe(4)
    expect(qAll.entries.map((e) => e.name)).toEqual([
      'HighXpSorc',
      'MidXpSorc',
      'TieEarlyPal',
      'TieLatePal',
    ])
    expect(qAll.entries[0]!.experience).toBe(0xffff_ffff)
    expect(qAll.entries[0]!.rank).toBe(1)

    const qPal = await storage.ladder.query({ mode: 'sc_exp', charClass: 3, offset: 1, limit: 1 })
    expect(qPal.total).toBe(2)
    expect(qPal.entries).toHaveLength(1)
    expect(qPal.entries[0]!.name).toBe('TieLatePal')
    expect(qPal.entries[0]!.rank).toBe(2)

    expect(await storage.ladder.removeEntry('MidXpSorc', 'sc_exp')).toBe(1)
    expect((await storage.ladder.getAll()).length).toBe(3)

    // 2. Sessions: malformed 400 rejection, exact expires_at <= nowMs boundary, SessionService revoke,
    //    and 200-session concurrent wave
    const badSessions: readonly RealmSessionRecord[] = [
      makeSessionRecord('', 'Acct'),
      makeSessionRecord('tok-blank', '   '),
      makeSessionRecord('tok-nan', 'Acct', { expiresAt: Number.NaN }),
      makeSessionRecord('tok-empty-char', 'Acct', { selectedCharName: '' }),
    ]
    for (const bad of badSessions) {
      await expect(storage.sessions.set(bad)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        httpStatus: 400,
      })
    }

    await storage.sessions.set(makeSessionRecord('exp-eq', 'ExpAcct', { expiresAt: 5000 }))
    await storage.sessions.set(makeSessionRecord('exp-lt', 'ExpAcct', { expiresAt: 4999 }))
    await storage.sessions.set(makeSessionRecord('exp-gt', 'ExpAcct', { expiresAt: 5001 }))
    expect(await storage.sessions.pruneExpired(5000)).toBe(2) // expires_at <= 5000
    expect(await storage.sessions.get('exp-eq')).toBeNull()
    expect(await storage.sessions.get('exp-lt')).toBeNull()
    expect((await storage.sessions.get('exp-gt'))?.accountName).toBe('ExpAcct')
    await storage.sessions.delete('exp-gt')

    // 200-session concurrent wave (200 set -> 200 refresh -> 200 get -> 100 delete)
    const WAVE_SIZE = 200
    const waveTokens = Array.from(
      { length: WAVE_SIZE },
      (_, i) => `sqlite-wave-${i}-${randomBytes(8).toString('hex')}`,
    )
    await Promise.all(
      waveTokens.map((tok, i) =>
        storage.sessions.set(
          makeSessionRecord(tok, `WaveAcct${i % 40}`, { lastSeenAt: 10_000 + i }),
        ),
      ),
    )
    await Promise.all(
      waveTokens.map((tok, i) =>
        storage.sessions.set(
          makeSessionRecord(tok, `WaveAcct${i % 40}`, {
            lastSeenAt: 20_000 + i,
            selectedCharName: `WaveHero${i}`,
          }),
        ),
      ),
    )
    const readWave = await Promise.all(waveTokens.map((tok) => storage.sessions.get(tok)))
    for (let i = 0; i < WAVE_SIZE; i++) {
      expect(readWave[i]?.selectedCharName).toBe(`WaveHero${i}`)
    }
    const delWave = await Promise.all(
      waveTokens.slice(0, 100).map((tok) => storage.sessions.delete(tok)),
    )
    expect(delWave.every((ok) => ok)).toBe(true)
    expect((await storage.sessions.listAll()).length).toBe(100)

    // SessionService revokeAllForAccount race safety
    const sessionSvc = new SessionService({
      store: storage.sessions,
      clock: { nowMs: () => 50_000 },
      random: {
        randomBytes: (len: number) => {
          const buf = randomBytes(len)
          return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
        },
      },
      sessionTtlMs: 60_000,
      slidingExpiration: true,
    })
    const svcRecs = await Promise.all(
      Array.from({ length: 5 }, () => sessionSvc.createSession('RevokeAcct')),
    )
    expect(await sessionSvc.revokeAllForAccount('RevokeAcct')).toEqual({
      revokedSessions: 5,
      revokedJoinTokens: 0,
    })
    for (const r of svcRecs) {
      expect(await sessionSvc.verifySession(r.token)).toBeNull()
    }

    // 3. Social store
    expect(await storage.social.get('NoSocial')).toBeNull()
    await storage.social.withSocialLock('Alice', async () => {
      await storage.social.save({
        accountName: 'Alice',
        friends: ['Bob', 'Charlie'],
        squelched: ['Spammer'],
        updatedAt: 3000,
      })
    })
    expect(await storage.social.get('alice')).toEqual({
      accountName: 'Alice',
      friends: ['Bob', 'Charlie'],
      squelched: ['Spammer'],
      updatedAt: 3000,
    })
    expect((await storage.social.listAll()).length).toBe(1)

    // 4. MOTD store
    expect(await storage.motd.get()).toBeNull()
    await storage.motd.set({ text: 'Welcome to Realm!', updatedAt: 4000, updatedBy: 'ops-root' })
    expect(await storage.motd.get()).toEqual({
      text: 'Welcome to Realm!',
      updatedAt: 4000,
      updatedBy: 'ops-root',
    })

    // 5. SqliteWorldEventStore
    expect(await storage.worldEvents.read()).toEqual({ kind: 'missing' })
    const weData: WorldEventsFileData = {
      schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
      scope: 'mode_ladder',
      updatedAt: 5000,
      buckets: {
        sc_exp_ladder: {
          sojCount: 42,
          nextThreshold: 95,
          walkCount: 1,
          lastWalkAt: 4500,
          lastSojSoldAt: 4900,
        },
      },
    }
    await storage.worldEvents.write(weData)
    const weRead = await storage.worldEvents.read()
    expect(weRead.kind).toBe('ok')
    if (weRead.kind === 'ok') {
      expect(weRead.raw).toEqual(weData)
    }
    // Corrupt JSON detection + quarantineCorrupt recovery
    storage
      .getDatabase()
      .prepare("UPDATE world_events_state SET buckets_json = '{bad' WHERE id = 1")
      .run()
    expect((await storage.worldEvents.read()).kind).toBe('corrupt')
    await storage.worldEvents.quarantineCorrupt(6000)
    expect(await storage.worldEvents.read()).toEqual({ kind: 'missing' })

    // 6. Audit log mirror (newest-first ordering)
    const seq1 = storage.appendAuditMirror({
      ts: '2026-12-23T01:00:00.000Z',
      actor: 'ops-root',
      role: 'superadmin',
      method: 'POST',
      path: '/admin/api/motd',
      params: { textLen: 17 },
      ok: true,
      statusCode: 200,
      summary: 'Updated MOTD',
    })
    const seq2 = storage.appendAuditMirror({
      ts: '2026-12-23T01:05:00.000Z',
      actor: 'mod-1',
      role: 'moderator',
      method: 'POST',
      path: '/admin/api/nodes/gs-01/drain',
      params: { enabled: true },
      ok: false,
      statusCode: 403,
      summary: 'Denied drain',
    })
    expect(seq2).toBeGreaterThan(seq1)
    const recent = storage.readRecentAuditMirror(10)
    expect(recent).toHaveLength(2)
    expect(recent[0]!.actor).toBe('mod-1')
    expect(recent[0]!.ok).toBe(false)
    expect(recent[0]!.statusCode).toBe(403)
    expect(recent[1]!.actor).toBe('ops-root')
    expect(recent[1]!.params).toEqual({ textLen: 17 })

    // 7. verifyIntegrity(): healthy vs tampered live & backup .d2s
    const c1 = makeMetaAndSave('IntegrityChar', 'Acct', 5, 50)
    const c2 = makeMetaAndSave('IntegrityChar', 'Acct', 6, 60)
    await storage.characters.create(c1.meta, c1.d2s)
    await storage.characters.saveD2s('IntegrityChar', c2.d2s, c2.meta.summary, 'leave', 7000)

    const healthy = storage.verifyIntegrity()
    expect(healthy.ok).toBe(true)
    expect(healthy.sqliteIntegrity).toBe('ok')
    expect(healthy.characters).toBe(1)
    expect(healthy.backups).toBe(1)
    expect(healthy.sessions).toBe(100)
    expect(healthy.socialRecords).toBe(1)
    expect(healthy.corruptCharacters).toEqual([])
    expect(healthy.corruptBackups).toEqual([])

    // Tamper backup sha256 -> integrity fails reporting exact backup
    storage
      .getDatabase()
      .prepare("UPDATE character_backups SET d2s_sha256 = 'deadbeef' WHERE char_key = 'integritychar'")
      .run()
    const badBackup = storage.integrityCheck()
    expect(badBackup.ok).toBe(false)
    expect(badBackup.corruptBackups).toHaveLength(1)
    expect(badBackup.corruptCharacters).toEqual([])

    // Tamper live .d2s bytes -> integrity fails reporting exact character
    storage
      .getDatabase()
      .prepare("UPDATE characters SET d2s_bytes = X'0000' WHERE char_key = 'integritychar'")
      .run()
    const badLive = storage.verifyIntegrity()
    expect(badLive.ok).toBe(false)
    expect(badLive.corruptCharacters).toEqual(['IntegrityChar'])
  })
})

// ─── 3. Fencing Epoch, transitionCharLock & forceReclaimExpiredOrNodeLocks ───

interface BackendFactory {
  readonly label: 'SqliteRealmStorage' | 'FileRealmStorage'
  readonly create: (dir: string) => Promise<RealmStorage>
}

const BACKEND_FACTORIES: readonly BackendFactory[] = [
  {
    label: 'SqliteRealmStorage',
    create: async (dir: string): Promise<RealmStorage> => {
      const storage = trackSqlite(
        new SqliteRealmStorage({ sqlitePath: join(dir, 'fencing.sqlite') }),
      )
      await storage.init('boot-fence')
      return storage
    },
  },
  {
    label: 'FileRealmStorage',
    create: async (dir: string): Promise<RealmStorage> => {
      const storage = new FileRealmStorage({ dataDir: join(dir, 'file-data') })
      await storage.init('boot-fence')
      return storage
    },
  },
]

describe.each(BACKEND_FACTORIES)(
  'M4a-3: Fencing Epoch, transitionCharLock, Lease Renewal & forceReclaimExpiredOrNodeLocks ($label)',
  ({ create }) => {
    it('preserves fencingEpoch/nodeId/leaseExpiresAt on pending->ingame, bumps & clears on admin_maintenance, and rejects stale saveD2s with 409 STALE_EPOCH', async () => {
      const dir = await makeTempDir('d2web-fence-')
      const storage = await create(dir)

      const v1 = makeMetaAndSave('FenceHero', 'FenceAcct', 1, 100)
      await storage.characters.create(v1.meta, v1.d2s)

      // Acquire pending lock with cluster lease metadata
      const pendingLock = await storage.locks.acquireCharLock('FenceHero', {
        accountName: 'FenceAcct',
        state: 'pending',
        bootId: 'boot-fence',
        lockToken: 'game-tok-1',
        acquiredAt: 10_000,
        gameId: 7,
        nodeId: 'gs-01',
        leaseExpiresAt: 40_000,
      })
      expect(pendingLock.fencingEpoch).toBe(1)
      expect(pendingLock.nodeId).toBe('gs-01')
      expect(pendingLock.leaseExpiresAt).toBe(40_000)

      // pending -> ingame MUST preserve fencingEpoch, nodeId, and leaseExpiresAt!
      const ingameLock = await storage.locks.transitionCharLock('FenceHero', 'game-tok-1', {
        state: 'ingame',
        workerId: 3,
      })
      expect(ingameLock.state).toBe('ingame')
      expect(ingameLock.workerId).toBe(3)
      expect(ingameLock.fencingEpoch).toBe(1)
      expect(ingameLock.nodeId).toBe('gs-01')
      expect(ingameLock.leaseExpiresAt).toBe(40_000)

      // Valid save with matching expectedFencingEpoch & expectedLockToken succeeds
      const v2 = makeMetaAndSave('FenceHero', 'FenceAcct', 2, 200)
      const saveOk = await storage.characters.saveD2s(
        'FenceHero',
        v2.d2s,
        v2.meta.summary,
        'periodic',
        12_000,
        { expectedFencingEpoch: 1, expectedLockToken: 'game-tok-1' },
      )
      expect(saveOk.fencingEpoch).toBe(1)
      expect(await storage.characters.listBackups('FenceHero')).toHaveLength(1)

      // Stale expectedFencingEpoch rejected with 409 STALE_EPOCH without overwriting .d2s or adding backup!
      const vStale = makeMetaAndSave('FenceHero', 'FenceAcct', 99, 999_999)
      await expect(
        storage.characters.saveD2s('FenceHero', vStale.d2s, vStale.meta.summary, 'periodic', 13_000, {
          expectedFencingEpoch: 0,
          expectedLockToken: 'game-tok-1',
        }),
      ).rejects.toMatchObject({ code: 'STALE_EPOCH', httpStatus: 409 })
      // Wrong lock token also rejected with 409 STALE_EPOCH without overwriting or backing up!
      await expect(
        storage.characters.saveD2s('FenceHero', vStale.d2s, vStale.meta.summary, 'periodic', 13_000, {
          expectedFencingEpoch: 1,
          expectedLockToken: 'wrong-tok',
        }),
      ).rejects.toMatchObject({ code: 'STALE_EPOCH', httpStatus: 409 })

      expect(readD2s((await storage.characters.get('FenceHero'))!.d2sBytes).attributes.gold).toBe(
        200,
      )
      expect(await storage.characters.listBackups('FenceHero')).toHaveLength(1)

      // Entering admin_maintenance MUST clear nodeId & leaseExpiresAt AND bump fencingEpoch!
      const maintLock = await storage.locks.transitionCharLock('FenceHero', 'game-tok-1', {
        state: 'admin_maintenance',
        owner: 'admin_maintenance',
        lockToken: 'admin-tok-1',
      })
      expect(maintLock.state).toBe('admin_maintenance')
      expect(maintLock.owner).toBe('admin_maintenance')
      expect(maintLock.nodeId).toBeUndefined()
      expect(maintLock.leaseExpiresAt).toBeUndefined()
      expect(maintLock.fencingEpoch).toBe(2)

      // Character meta epoch synced to 2; delayed save with old game epoch=1 MUST fail 409 STALE_EPOCH!
      expect((await storage.characters.getMeta('FenceHero'))?.fencingEpoch).toBe(2)
      await expect(
        storage.characters.saveD2s('FenceHero', vStale.d2s, vStale.meta.summary, 'leave', 14_000, {
          expectedFencingEpoch: 1,
        }),
      ).rejects.toMatchObject({ code: 'STALE_EPOCH', httpStatus: 409 })
      expect(readD2s((await storage.characters.get('FenceHero'))!.d2sBytes).attributes.gold).toBe(
        200,
      )
      expect(await storage.characters.listBackups('FenceHero')).toHaveLength(1)
    })

    it('supports renewCharLock & renewCharLocksBatch with strict validation of token, epoch, nodeId & admin hold', async () => {
      const dir = await makeTempDir('d2web-renew-')
      const storage = await create(dir)

      const l1 = await storage.locks.acquireCharLock('RenewA', {
        accountName: 'Acct',
        state: 'ingame',
        bootId: 'boot-fence',
        lockToken: 'tok-a',
        acquiredAt: 1000,
        nodeId: 'gs-01',
        leaseExpiresAt: 10_000,
      })
      const l2 = await storage.locks.acquireCharLock('RenewB', {
        accountName: 'Acct',
        state: 'ingame',
        bootId: 'boot-fence',
        lockToken: 'tok-b',
        acquiredAt: 1000,
        nodeId: 'gs-01',
        leaseExpiresAt: 10_000,
      })
      await storage.locks.setPendingAdminHold('RenewB', true, 'admin-hold-b')

      // Single renew succeeds on RenewA
      const renewed = await storage.locks.renewCharLock!(
        'RenewA',
        'tok-a',
        25_000,
        l1.fencingEpoch,
        'gs-01',
      )
      expect(renewed.leaseExpiresAt).toBe(25_000)

      // Single renew rejects stale epoch, wrong token, wrong node, and pendingAdminHold
      await expect(
        storage.locks.renewCharLock!('RenewA', 'tok-a', 30_000, 999, 'gs-01'),
      ).rejects.toMatchObject({ code: 'STALE_EPOCH' })
      await expect(
        storage.locks.renewCharLock!('RenewA', 'tok-a', 30_000, l1.fencingEpoch, 'gs-02'),
      ).rejects.toMatchObject({ code: 'LOCK_TOKEN_MISMATCH' })
      await expect(
        storage.locks.renewCharLock!('RenewB', 'tok-b', 30_000, l2.fencingEpoch, 'gs-01'),
      ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })

      // Batch renew exercises all 5 result outcomes in a single call
      const batch = await storage.locks.renewCharLocksBatch!([
        {
          charName: 'RenewA',
          lockToken: 'tok-a',
          fencingEpoch: l1.fencingEpoch,
          nodeId: 'gs-01',
          newLeaseExpiresAt: 35_000,
        },
        {
          charName: 'RenewB',
          lockToken: 'tok-b',
          fencingEpoch: l2.fencingEpoch,
          nodeId: 'gs-01',
          newLeaseExpiresAt: 35_000,
        },
        {
          charName: 'RenewA',
          lockToken: 'wrong-tok',
          fencingEpoch: l1.fencingEpoch,
          nodeId: 'gs-01',
          newLeaseExpiresAt: 35_000,
        },
        {
          charName: 'RenewA',
          lockToken: 'tok-a',
          fencingEpoch: 999,
          nodeId: 'gs-01',
          newLeaseExpiresAt: 35_000,
        },
        {
          charName: 'RenewA',
          lockToken: 'tok-a',
          fencingEpoch: l1.fencingEpoch,
          nodeId: 'gs-other',
          newLeaseExpiresAt: 35_000,
        },
        {
          charName: 'MissingChar',
          lockToken: 'tok-m',
          fencingEpoch: 1,
          nodeId: 'gs-01',
          newLeaseExpiresAt: 35_000,
        },
      ])
      expect(batch.map((r) => ({ charName: r.charName, ok: r.ok, code: r.code }))).toEqual([
        { charName: 'RenewA', ok: true, code: undefined },
        { charName: 'RenewB', ok: false, code: 'ADMIN_HOLD' },
        { charName: 'RenewA', ok: false, code: 'LOCK_TOKEN_MISMATCH' },
        { charName: 'RenewA', ok: false, code: 'STALE_EPOCH' },
        { charName: 'RenewA', ok: false, code: 'NODE_MISMATCH' },
        { charName: 'MissingChar', ok: false, code: 'LOCK_MISSING' },
      ])
      expect((await storage.locks.getCharLock('RenewA'))?.leaseExpiresAt).toBe(35_000)
    })

    it('enforces strict AND semantics, fail-closed RangeError, pendingAdminHold in-place handoff + waiter notification, and epoch bump in forceReclaimExpiredOrNodeLocks', async () => {
      const dir = await makeTempDir('d2web-reclaim-')
      const storage = await create(dir)

      for (const name of ['ExpNode1', 'LiveNode1', 'ExpNode2', 'HoldNode1', 'AdminMaint']) {
        const { meta, d2s } = makeMetaAndSave(name, 'ReclaimAcct', 1, 50)
        await storage.characters.create(meta, d2s)
      }

      // 1. Fail-closed RangeError when nodeId-only without ignoreLeaseExpiry: true (or empty filter)
      await expect(
        storage.locks.forceReclaimExpiredOrNodeLocks!({ nodeId: 'gs-01', nowMs: 20_000 }),
      ).rejects.toThrow(RangeError)
      await expect(
        storage.locks.forceReclaimExpiredOrNodeLocks!({ nowMs: 20_000 }),
      ).rejects.toThrow(RangeError)

      const lExp1 = await storage.locks.acquireCharLock('ExpNode1', {
        accountName: 'ReclaimAcct',
        state: 'ingame',
        bootId: 'boot-fence',
        lockToken: 'tok-exp1',
        acquiredAt: 1000,
        gameId: 1,
        nodeId: 'gs-01',
        leaseExpiresAt: 15_000,
      })
      const lLive1 = await storage.locks.acquireCharLock('LiveNode1', {
        accountName: 'ReclaimAcct',
        state: 'ingame',
        bootId: 'boot-fence',
        lockToken: 'tok-live1',
        acquiredAt: 1000,
        gameId: 2,
        nodeId: 'gs-01',
        leaseExpiresAt: 60_000, // NOT expired at nowMs=20_000
      })
      await storage.locks.acquireCharLock('ExpNode2', {
        accountName: 'ReclaimAcct',
        state: 'ingame',
        bootId: 'boot-fence',
        lockToken: 'tok-exp2',
        acquiredAt: 1000,
        gameId: 3,
        nodeId: 'gs-02',
        leaseExpiresAt: 15_000, // Expired, but on gs-02!
      })
      const lHold1 = await storage.locks.acquireCharLock('HoldNode1', {
        accountName: 'ReclaimAcct',
        state: 'ingame',
        bootId: 'boot-fence',
        lockToken: 'tok-hold1',
        acquiredAt: 1000,
        gameId: 4,
        nodeId: 'gs-01',
        leaseExpiresAt: 15_000,
      })
      await storage.locks.setPendingAdminHold('HoldNode1', true, 'admin-hold-tok-77')

      await storage.locks.acquireCharLock('AdminMaint', {
        accountName: 'ReclaimAcct',
        state: 'admin_maintenance',
        owner: 'admin_maintenance',
        bootId: 'boot-fence',
        lockToken: 'admin-maint-tok',
        acquiredAt: 1000,
        nodeId: 'gs-01',
        leaseExpiresAt: 10_000,
      })

      // Waiter notification hook verifying zero unlock gap when pendingAdminHold hands off in-place
      let waiterNotifiedToken: string | null = null
      let waiterObservedLockState: string | null = null
      const waiterPromise = new Promise<void>((resolveWaiter) => {
        void (async () => {
          const reclaimed = await storage.locks.forceReclaimExpiredOrNodeLocks!({
            nodeId: 'gs-01',
            expiredBeforeMs: 20_000,
            nowMs: 20_000,
          })

          // Strict AND: ONLY ExpNode1 and HoldNode1 matched!
          // LiveNode1 (unexpired on gs-01), ExpNode2 (expired on gs-02), AdminMaint (admin_maintenance) untouched!
          expect(reclaimed.map((r) => r.charName)).toEqual(['ExpNode1', 'HoldNode1'])

          const expEntry = reclaimed.find((r) => r.charName === 'ExpNode1')!
          expect(expEntry.handedOffToAdmin).toBe(false)
          expect(expEntry.previousEpoch).toBe(lExp1.fencingEpoch)
          expect(expEntry.newEpoch).toBe((lExp1.fencingEpoch ?? 0) + 1)

          const holdEntry = reclaimed.find((r) => r.charName === 'HoldNode1')!
          expect(holdEntry.handedOffToAdmin).toBe(true)
          expect(holdEntry.adminHoldToken).toBe('admin-hold-tok-77')
          expect(holdEntry.previousEpoch).toBe(lHold1.fencingEpoch)
          expect(holdEntry.newEpoch).toBe((lHold1.fencingEpoch ?? 0) + 1)

          // Simulate GameManager notifying adminHoldWaiters upon handedOffToAdmin === true
          if (holdEntry.handedOffToAdmin) {
            const currentLock = await storage.locks.getCharLock('HoldNode1')
            waiterObservedLockState = currentLock?.state ?? null
            waiterNotifiedToken = holdEntry.adminHoldToken ?? null
          }
          resolveWaiter()
        })()
      })
      await waiterPromise

      expect(waiterObservedLockState).toBe('admin_maintenance')
      expect(waiterNotifiedToken).toBe('admin-hold-tok-77')

      // Verify post-reclaim lock states
      expect(await storage.locks.getCharLock('ExpNode1')).toBeNull()
      expect((await storage.locks.getCharLock('LiveNode1'))?.lockToken).toBe('tok-live1')
      expect((await storage.locks.getCharLock('ExpNode2'))?.lockToken).toBe('tok-exp2')
      expect((await storage.locks.getCharLock('AdminMaint'))?.state).toBe('admin_maintenance')

      const handedOffLock = await storage.locks.getCharLock('HoldNode1')
      expect(handedOffLock).toMatchObject({
        state: 'admin_maintenance',
        owner: 'admin_maintenance',
        lockToken: 'admin-hold-tok-77',
        fencingEpoch: (lHold1.fencingEpoch ?? 0) + 1,
      })
      expect(handedOffLock?.nodeId).toBeUndefined()
      expect(handedOffLock?.leaseExpiresAt).toBeUndefined()
      expect(handedOffLock?.pendingAdminHold).toBeUndefined()

      // Stale save from old ExpNode1 epoch fails 409 STALE_EPOCH
      const staleSave = makeMetaAndSave('ExpNode1', 'ReclaimAcct', 5, 555)
      await expect(
        storage.characters.saveD2s('ExpNode1', staleSave.d2s, staleSave.meta.summary, 'leave', 21_000, {
          expectedFencingEpoch: lExp1.fencingEpoch,
        }),
      ).rejects.toMatchObject({ code: 'STALE_EPOCH', httpStatus: 409 })

      // Confirmed node reboot (ignoreLeaseExpiry: true) immediately reclaims unexpired LiveNode1 on gs-01
      // while still leaving ExpNode2 (gs-02) and AdminMaint untouched!
      const rebootReclaimed = await storage.locks.forceReclaimExpiredOrNodeLocks!({
        nodeId: 'gs-01',
        ignoreLeaseExpiry: true,
        nowMs: 21_000,
      })
      expect(rebootReclaimed.map((r) => r.charName)).toEqual(['LiveNode1'])
      expect(rebootReclaimed[0]!.newEpoch).toBe((lLive1.fencingEpoch ?? 0) + 1)
      expect(await storage.locks.getCharLock('LiveNode1')).toBeNull()
      expect(await storage.locks.getCharLock('ExpNode2')).not.toBeNull()
      expect((await storage.locks.getCharLock('AdminMaint'))?.state).toBe('admin_maintenance')
    })
  },
)

// ─── 4. Offline Bidirectional Migrator & PvPGN SQLite Mode ───────────────────

describe('M4a-4: Offline Bidirectional migrateFileToSqlite & PvPGN SQLite Importer', () => {
  it('refuses live-locked source without forceIgnoreLocks, keeps source strictly read-only, rejects overlaps, accepts a symlinked source dataDir, and round-trips file<->sqlite with 100% SHA-256 & epoch parity', async () => {
    const root = await makeTempDir('d2web-migrate-')
    const srcFileDir = join(root, 'source-file-data')
    const sqliteDir = join(root, 'sqlite-target')
    const sqlitePath = join(sqliteDir, 'realm.sqlite')
    const restoredFileDir = join(root, 'restored-file-data')

    // Populate a rich FileRealmStorage across ALL 7 stores + world events + 20-slot backup ring + epochs
    const src = new FileRealmStorage({ dataDir: srcFileDir, maxBackupsPerChar: 20 })
    await src.init('boot-mig-src')

    const passHash = { scheme: 'xsha1-v1' as const, hex: formatPvpgnPasshash1('mig-pass') }
    await src.accounts.create({
      username: '[Clan]Bob',
      passwordHash: passHash,
      banned: false,
      createdAt: 1000,
      flags: 3,
    })
    await src.accounts.create({
      username: 'user_pct%1',
      passwordHash: passHash,
      banned: true,
      banReason: 'test-ban',
      createdAt: 1001,
    })

    // Character with full 20-slot backup ring + elevated fencing epoch
    const hero0 = makeMetaAndSave('MigHero', '[Clan]Bob', 1, 10, 10_000)
    await src.characters.create(hero0.meta, hero0.d2s)
    for (let i = 1; i <= 22; i++) {
      const next = makeMetaAndSave('MigHero', '[Clan]Bob', Math.min(99, i + 1), (i + 1) * 10, 10_000 + i)
      await src.characters.saveD2s('MigHero', next.d2s, next.meta.summary, 'periodic', 10_000 + i)
    }
    expect(await src.characters.listBackups('MigHero')).toHaveLength(20)

    // Advance fencingEpoch to 3 via acquire/release cycles
    for (let k = 1; k <= 3; k++) {
      await src.locks.acquireCharLock('MigHero', {
        accountName: '[Clan]Bob',
        state: 'ingame',
        bootId: 'boot-mig-src',
        lockToken: `mig-lk-${k}`,
        acquiredAt: 20_000 + k,
      })
      await src.locks.releaseCharLock('MigHero', `mig-lk-${k}`)
    }
    expect((await src.characters.getMeta('MigHero'))?.fencingEpoch).toBe(3)

    // Second character with apostrophe name
    const apo = makeMetaAndSave("Foo'Bar", '[Clan]Bob', 7, 777, 15_000)
    await src.characters.create(apo.meta, apo.d2s)

    // Ladder (incl. unsigned high u32 experience)
    await src.ladder.upsertEntry({
      mode: 'sc_exp',
      name: 'MigHero',
      charClass: 1,
      level: 23,
      experience: 3_900_000_000,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      progression: 4,
      updatedAt: 25_000,
    })

    // Social, MOTD, WorldEvents
    await src.social.save({
      accountName: '[Clan]Bob',
      friends: ['user_pct%1'],
      squelched: ['TrollOne'],
      updatedAt: 26_000,
    })
    await src.motd.set({
      text: 'Migration MOTD',
      updatedAt: 27_000,
      updatedBy: 'ops-root',
    })
    const srcWe = new FileWorldEventStore(srcFileDir)
    const wePayload: WorldEventsFileData = {
      schemaVersion: WORLD_EVENTS_SCHEMA_VERSION,
      scope: 'mode_ladder',
      updatedAt: 28_000,
      buckets: {
        sc_exp_ladder: {
          sojCount: 77,
          nextThreshold: 120,
          walkCount: 2,
          lastWalkAt: 27_500,
          lastSojSoldAt: 27_900,
        },
      },
    }
    await srcWe.write(wePayload)

    // Both sharded session AND legacy sessions/sessions.json (source MUST stay untouched!)
    await src.sessions.set(
      makeSessionRecord('sharded-mig-tok', '[Clan]Bob', {
        createdAt: 1000,
        expiresAt: 9_999_999_999_999,
        lastSeenAt: 2000,
        selectedCharName: 'MigHero',
      }),
    )
    const legacySessionsPath = join(srcFileDir, 'sessions', 'sessions.json')
    await writeFile(
      legacySessionsPath,
      JSON.stringify({
        schemaVersion: 1,
        sessions: [
          makeSessionRecord('legacy-mig-tok', 'user_pct%1', {
            createdAt: 1500,
            expiresAt: 9_999_999_999_999,
            lastSeenAt: 2500,
          }),
        ],
      }),
      'utf8',
    )

    // 1. Path overlap rejection; a symlinked source dataDir is resolved, not rejected
    await expect(
      migrateFileToSqlite({
        dataDir: srcFileDir,
        sqlitePath: join(srcFileDir, 'nested.sqlite'),
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })

    const symDataDir = join(root, 'sym-src')
    await symlink(srcFileDir, symDataDir)
    const viaSymlinkReport = await migrateFileToSqlite({
      dataDir: symDataDir,
      sqlitePath: join(root, 'via-symlinked-source', 'realm.sqlite'),
      includeSessions: true,
    })
    expect(viaSymlinkReport.verified).toBe(true)
    expect(viaSymlinkReport.sourceCounts.accounts).toBe(2)
    expect(viaSymlinkReport.sourceCounts.characters).toBe(2)
    expect(viaSymlinkReport.targetCounts).toEqual(viaSymlinkReport.sourceCounts)

    // 2. Live-lock refusal without forceIgnoreLocks
    await src.locks.acquireCharLock("Foo'Bar", {
      accountName: '[Clan]Bob',
      state: 'ingame',
      bootId: 'boot-mig-src',
      lockToken: 'live-lock-tok',
      acquiredAt: 30_000,
    })
    await expect(
      migrateFileToSqlite({ dataDir: srcFileDir, sqlitePath }),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED', httpStatus: 409 })
    expect(existsSync(sqlitePath)).toBe(false)

    // Release live lock before clean migration (also test forceIgnoreLocks below)
    await src.locks.releaseCharLock("Foo'Bar", 'live-lock-tok')

    // Snapshot exact source tree hashes BEFORE migration to prove strictly read-only source!
    const sourceHashesBefore = await listRelativeFilesWithHashes(srcFileDir)

    // 3. Forward migration: file -> sqlite (with includeSessions: true)
    const fwdReport: StorageMigrationReport = await migrateFileToSqlite({
      dataDir: srcFileDir,
      sqlitePath,
      direction: 'file-to-sqlite',
      includeSessions: true,
    })
    expect(fwdReport.verified).toBe(true)
    expect(fwdReport.sourceCounts.accounts).toBe(2)
    expect(fwdReport.sourceCounts.characters).toBe(2)
    expect(fwdReport.sourceCounts.backups).toBe(20)
    expect(fwdReport.sourceCounts.ladderEntries).toBe(1)
    expect(fwdReport.sourceCounts.socialRecords).toBe(1)
    expect(fwdReport.sourceCounts.motdPresent).toBe(true)
    expect(fwdReport.sourceCounts.worldEventsPresent).toBe(true)
    expect(fwdReport.sourceCounts.sessions).toBe(2)
    expect(fwdReport.targetCounts).toEqual(fwdReport.sourceCounts)

    // Verify source dataDir is 100% byte-for-byte untouched (legacy sessions.json still present!)
    const sourceHashesAfter = await listRelativeFilesWithHashes(srcFileDir)
    expect(sourceHashesAfter).toEqual(sourceHashesBefore)
    expect(existsSync(legacySessionsPath)).toBe(true)

    // Read-only verifyOnly check passes
    const verifyFwd = await migrateFileToSqlite({
      dataDir: srcFileDir,
      sqlitePath,
      direction: 'file-to-sqlite',
      includeSessions: true,
      verifyOnly: true,
    })
    expect(verifyFwd.verified).toBe(true)
    expect(verifyFwd.verifyOnly).toBe(true)

    // Inspect SQLite target directly for epoch + 20-slot backup fidelity + live-lock refusal on reverse
    const sqliteCheck = trackSqlite(new SqliteRealmStorage({ sqlitePath }))
    expect(sqliteCheck.verifyIntegrity().ok).toBe(true)
    expect((await sqliteCheck.characters.getMeta('MigHero'))?.fencingEpoch).toBe(3)
    expect((await sqliteCheck.characters.listBackups('MigHero')).length).toBe(20)
    expect((await sqliteCheck.sessions.get('sharded-mig-tok'))?.selectedCharName).toBe('MigHero')
    expect((await sqliteCheck.sessions.get('legacy-mig-tok'))?.accountName).toBe('user_pct%1')

    // Reverse live-lock refusal & forceIgnoreLocks override
    await sqliteCheck.locks.acquireCharLock("Foo'Bar", {
      accountName: '[Clan]Bob',
      state: 'ingame',
      bootId: 'boot-rev',
      lockToken: 'rev-live-tok',
      acquiredAt: 40_000,
    })
    sqliteCheck.close()

    await expect(
      migrateFileToSqlite({
        dataDir: restoredFileDir,
        sqlitePath,
        direction: 'sqlite-to-file',
        includeSessions: true,
      }),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED', httpStatus: 409 })

    // 4. Reverse migration: sqlite -> file with forceIgnoreLocks: true
    const revReport = await migrateFileToSqlite({
      dataDir: restoredFileDir,
      sqlitePath,
      direction: 'sqlite-to-file',
      includeSessions: true,
      forceIgnoreLocks: true,
    })
    expect(revReport.verified).toBe(true)
    expect(revReport.targetCounts).toEqual(revReport.sourceCounts)

    // Verify restored FileRealmStorage matches original 100% across all stores + 20 backups + epochs
    const restored = new FileRealmStorage({ dataDir: restoredFileDir, maxBackupsPerChar: 20 })
    await restored.init('boot-restored-check')

    expect((await restored.accounts.getByUsername('[Clan]Bob'))?.flags).toBe(3)
    expect((await restored.accounts.getByUsername('user_pct%1'))?.banReason).toBe('test-ban')
    const restoredHero = await restored.characters.get('MigHero')
    const origHero = await src.characters.get('MigHero')
    expect(restoredHero?.d2sBytes).toEqual(origHero?.d2sBytes)
    expect(restoredHero?.meta.fencingEpoch).toBe(3)

    const origBackups = await src.characters.listBackups('MigHero')
    const restoredBackups = await restored.characters.listBackups('MigHero')
    expect(restoredBackups.map((b) => b.versionId)).toEqual(origBackups.map((b) => b.versionId))
    for (let i = 0; i < origBackups.length; i++) {
      const vid = origBackups[i]!.versionId
      expect(await restored.characters.readBackup('MigHero', vid)).toEqual(
        await src.characters.readBackup('MigHero', vid),
      )
    }

    expect((await restored.ladder.query({ mode: 'sc_exp' })).entries[0]!.experience).toBe(
      3_900_000_000,
    )
    expect((await restored.social.get('[Clan]Bob'))?.friends).toEqual(['user_pct%1'])
    expect((await restored.motd.get())?.text).toBe('Migration MOTD')
    expect((await restored.sessions.get('sharded-mig-tok'))?.selectedCharName).toBe('MigHero')
    expect((await restored.sessions.get('legacy-mig-tok'))?.accountName).toBe('user_pct%1')

    const restoredWe = await new FileWorldEventStore(restoredFileDir).read()
    expect(restoredWe.kind).toBe('ok')
    if (restoredWe.kind === 'ok') {
      expect(restoredWe.raw).toEqual(wePayload)
    }
    // Verify sharded schema version on restored sessions
    const shardedPath = join(
      restoredFileDir,
      'sessions',
      hashSessionToken('sharded-mig-tok').slice(0, 2),
      `${hashSessionToken('sharded-mig-tok')}.json`,
    )
    expect(JSON.parse(await readFile(shardedPath, 'utf8')).schemaVersion).toBe(
      SESSION_RECORD_SCHEMA_VERSION,
    )
  })

  it('imports a PvPGN var/ directory directly into SqliteRealmStorage via importPvpgnDirectory({ storage: "sqlite" })', async () => {
    const root = await makeTempDir('d2web-pvpgn-sqlite-')
    const pvpgnDir = join(root, 'pvpgn-var')
    const outDir = join(root, 'out')
    const sqlitePath = join(outDir, 'pvpgn-realm.sqlite')

    await mkdir(join(pvpgnDir, 'users'), { recursive: true })
    await mkdir(join(pvpgnDir, 'charsave'), { recursive: true })
    await mkdir(join(pvpgnDir, 'charinfo', '[clan]bob'), { recursive: true })
    await mkdir(join(pvpgnDir, 'ladders'), { recursive: true })

    const bobHash = formatPvpgnPasshash1('PvpgnPass1')
    await writeFile(
      join(pvpgnDir, 'users', '[clan]bob'),
      [
        '"BNET\\\\acct\\\\username"="[Clan]Bob"',
        `"BNET\\\\acct\\\\passhash1"="${bobHash}"`,
        '"BNET\\\\acct\\\\userid"="42"',
        '"BNET\\\\acct\\\\ctime"="1700000000"',
      ].join('\n') + '\n',
      'utf8',
    )

    const { d2s } = makeMetaAndSave('PvpgnSorc', '[Clan]Bob', 45, 12_345)
    await writeFile(join(pvpgnDir, 'charsave', 'pvpgnsorc'), d2s)
    await writeFile(
      join(pvpgnDir, 'charinfo', '[clan]bob', 'pvpgnsorc'),
      buildPvpgnCharInfo192({
        charName: 'PvpgnSorc',
        accountName: '[Clan]Bob',
        createTime: 1_700_000_000,
        lastTime: 1_700_050_000,
      }),
    )

    const ladderBin = buildPvpgnBinaryLadder([
      {
        experience: 45_000,
        status: 0x60, // expansion + ladder
        level: 45,
        charClass: 1,
        charName: 'PvpgnSorc',
      },
    ])
    await writeFile(join(pvpgnDir, 'ladders', 'ladder.D2XP'), ladderBin)

    const report = await importPvpgnDirectory({
      pvpgnDir,
      outDir,
      storage: 'sqlite',
      sqlitePath,
    })

    expect(report.dryRun).toBe(false)
    expect(report.accountsImported).toBe(1)
    expect(report.charsImported).toBe(1)
    expect(report.ladderEntries).toBe(1)
    expect(existsSync(sqlitePath)).toBe(true)

    const db = trackSqlite(new SqliteRealmStorage({ sqlitePath }))
    expect(db.verifyIntegrity().ok).toBe(true)
    const acct = await db.accounts.getByUsername('[clan]bob')
    expect(acct?.username).toBe('[Clan]Bob')
    expect(acct?.passwordHash).toEqual({ scheme: 'xsha1-v1', hex: bobHash })
    const ch = await db.characters.get('PvpgnSorc')
    expect(ch?.meta.accountName).toBe('[Clan]Bob')
    expect(ch?.d2sBytes).toEqual(d2s)
    const lad = await db.ladder.query({ mode: 'sc_exp' })
    expect(lad.total).toBe(1)
    expect(lad.entries[0]!.name).toBe('PvpgnSorc')
  })
})

// ─── 5. Real Litestream WAL File-Replica DR Drill ────────────────────────────

describe('M4a-5: Real Litestream WAL File-Replica DR Drill (deploy/restore-from-litestream.sh)', () => {
  it('executes full WAL snapshot -> primary deletion -> restore-from-litestream.sh (--timestamp PITR) -> global +1000 epoch bump (locked & unlocked!) -> clean SqliteRealmStorage reopen', async () => {
    const root = await makeTempDir('d2web-litestream-dr-')
    const primaryDir = join(root, 'primary')
    const replicaDir = join(root, 'replica')
    const binDir = join(root, 'bin')
    await mkdir(primaryDir, { recursive: true })
    await mkdir(replicaDir, { recursive: true })
    await mkdir(binDir, { recursive: true })

    const primaryDb = join(primaryDir, 'realm.sqlite')

    // Open with walAutocheckpoint: 0 so real WAL frames live in realm.sqlite-wal!
    const storage = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: primaryDb, walAutocheckpoint: 0 }),
    )
    await storage.init('boot-dr-live')

    const hash = { scheme: 'xsha1-v1' as const, hex: formatPvpgnPasshash1('dr-pass') }
    await storage.accounts.create({
      username: 'DrAcctOne',
      passwordHash: hash,
      banned: false,
      createdAt: 1000,
    })
    await storage.accounts.create({
      username: 'DrAcctTwo',
      passwordHash: hash,
      banned: false,
      createdAt: 1001,
    })

    // 1. LockedHero: has live + backup .d2s AND active lock (fencingEpoch = 3)
    const lh1 = makeMetaAndSave('LockedHero', 'DrAcctOne', 10, 500)
    const lh2 = makeMetaAndSave('LockedHero', 'DrAcctOne', 12, 1200)
    await storage.characters.create(lh1.meta, lh1.d2s)
    await storage.characters.saveD2s('LockedHero', lh2.d2s, lh2.meta.summary, 'periodic', 2000)
    for (let i = 1; i <= 2; i++) {
      await storage.locks.acquireCharLock('LockedHero', {
        accountName: 'DrAcctOne',
        state: 'ingame',
        bootId: 'boot-dr-live',
        lockToken: `lh-pre-${i}`,
        acquiredAt: 2100 + i,
      })
      await storage.locks.releaseCharLock('LockedHero', `lh-pre-${i}`)
    }
    const activeLock = await storage.locks.acquireCharLock('LockedHero', {
      accountName: 'DrAcctOne',
      state: 'ingame',
      bootId: 'boot-dr-live',
      lockToken: 'lh-active-lock',
      acquiredAt: 2200,
      gameId: 88,
      nodeId: 'gs-01',
      leaseExpiresAt: 99_999_999,
    })
    expect(activeLock.fencingEpoch).toBe(3)

    // 2. UnlockedHero: NO row in character_locks (Audit C3 RPO-window collision test!), fencingEpoch = 2
    const uh1 = makeMetaAndSave('UnlockedHero', 'DrAcctTwo', 20, 4444)
    const uh2 = makeMetaAndSave('UnlockedHero', 'DrAcctTwo', 21, 5555)
    await storage.characters.create(uh1.meta, uh1.d2s)
    await storage.characters.saveD2s('UnlockedHero', uh2.d2s, uh2.meta.summary, 'leave', 3000)
    for (let i = 1; i <= 2; i++) {
      await storage.locks.acquireCharLock('UnlockedHero', {
        accountName: 'DrAcctTwo',
        state: 'ingame',
        bootId: 'boot-dr-live',
        lockToken: `uh-tok-${i}`,
        acquiredAt: 3100 + i,
      })
      await storage.locks.releaseCharLock('UnlockedHero', `uh-tok-${i}`)
    }
    expect(await storage.locks.getCharLock('UnlockedHero')).toBeNull()
    expect((await storage.characters.getMeta('UnlockedHero'))?.fencingEpoch).toBe(2)

    // 3. Watermark-only lock row (deleted/standalone char in character_locks, fencingEpoch = 5)
    storage.characters.setEpochWatermark('ghostchar', 4)
    const ghostLock = await storage.locks.acquireCharLock('GhostChar', {
      accountName: 'DrAcctTwo',
      state: 'pending',
      bootId: 'boot-dr-live',
      lockToken: 'ghost-tok',
      acquiredAt: 3500,
      nodeId: 'gs-02',
    })
    expect(ghostLock.fencingEpoch).toBe(5)

    // Ladder, social, session data
    await storage.ladder.upsertEntry({
      mode: 'sc_exp',
      name: 'UnlockedHero',
      charClass: 1,
      level: 21,
      experience: 21_000,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 3600,
    })
    await storage.social.save({
      accountName: 'DrAcctOne',
      friends: ['DrAcctTwo'],
      squelched: [],
      updatedAt: 3700,
    })
    await storage.sessions.set(
      makeSessionRecord('dr-sess-1', 'DrAcctOne', { expiresAt: 9_999_999_999_999 }),
    )

    // Confirm real WAL file exists with uncheckpointed frames BEFORE copying to replica!
    expect(existsSync(`${primaryDb}-wal`)).toBe(true)
    expect(statSync(`${primaryDb}-wal`).size).toBeGreaterThan(0)

    // Test --verify-only on a standalone (no -wal) checkpointed copy -> MUST create ZERO sidecars & ZERO mutations!
    const standaloneCopy = join(root, 'standalone-verify.sqlite')
    const srcCopy = join(replicaDir, 'realm.sqlite')
    copyFileSync(primaryDb, srcCopy)
    if (existsSync(`${primaryDb}-wal`)) copyFileSync(`${primaryDb}-wal`, `${srcCopy}-wal`)
    if (existsSync(`${primaryDb}-shm`)) copyFileSync(`${primaryDb}-shm`, `${srcCopy}-shm`)

    // Close primary storage before verifying standalone copy and before deleting primary
    storage.close()

    // Create a clean checkpointed copy without -wal/-shm for strict read-only sidecar check
    copyFileSync(primaryDb, standaloneCopy)
    const verifyOnlyRes = await execCmd(RESTORE_SCRIPT, [
      '--verify-only',
      '--output',
      standaloneCopy,
    ])
    expect(verifyOnlyRes.code, verifyOnlyRes.stderr).toBe(0)
    const verifyReport = JSON.parse(verifyOnlyRes.stdout) as Record<string, unknown>
    expect(verifyReport.integrityOk).toBe(true)
    expect(verifyReport.readOnly).toBe(true)
    expect(verifyReport.accounts).toBe(2)
    expect(verifyReport.characters).toBe(2)
    expect(verifyReport.backups).toBe(2)
    expect(verifyReport.activeLocks).toBe(2)
    expect(verifyReport.locksCleared).toBe(0)
    expect(verifyReport.epochStride).toBe(0)
    // Strictly read-only: ZERO -wal or -shm sidecars created, locks & epochs completely untouched!
    expect(existsSync(`${standaloneCopy}-wal`)).toBe(false)
    expect(existsSync(`${standaloneCopy}-shm`)).toBe(false)
    const roCheck = openNodeSqliteDatabase(standaloneCopy, { readOnly: true })
    try {
      expect(Number(roCheck.prepare('SELECT COUNT(*) AS c FROM character_locks').get()?.c)).toBe(2)
      expect(
        Number(
          roCheck
            .prepare("SELECT fencing_epoch FROM characters WHERE char_key = 'unlockedhero'")
            .get()?.fencing_epoch,
        ),
      ).toBe(2)
    } finally {
      roCheck.close()
    }

    // Build tiny local file-replica litestream shim that logs args (incl. -timestamp) and replays
    // the WAL file replica (DB + -wal + -shm) into the requested -o <staging> target!
    const shimLogPath = join(root, 'litestream-shim-args.log')
    const shimPath = join(binDir, 'litestream')
    await writeFile(
      shimPath,
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `printf '%s\\n' "$*" >> "${shimLogPath}"`,
        'out=""',
        'src=""',
        'while (($# > 0)); do',
        '  case "$1" in',
        '    -o) out="$2"; shift 2 ;;',
        '    -config|-timestamp) shift 2 ;;',
        '    restore|-if-replica-exists) shift ;;',
        '    *) src="$1"; shift ;;',
        '  esac',
        'done',
        'cp -- "${src}/realm.sqlite" "${out}"',
        'if [[ -f "${src}/realm.sqlite-wal" ]]; then cp -- "${src}/realm.sqlite-wal" "${out}-wal"; fi',
        'if [[ -f "${src}/realm.sqlite-shm" ]]; then cp -- "${src}/realm.sqlite-shm" "${out}-shm"; fi',
      ].join('\n') + '\n',
      'utf8',
    )
    chmodSync(shimPath, 0o755)

    // Delete primary DB + -wal + -shm completely (catastrophic host disk loss simulation!)
    await rm(primaryDb, { force: true })
    await rm(`${primaryDb}-wal`, { force: true })
    await rm(`${primaryDb}-shm`, { force: true })
    expect(existsSync(primaryDb)).toBe(false)

    // Invoke deploy/restore-from-litestream.sh with --litestream-bin shim + --timestamp PITR!
    const pitrTs = '2026-12-23T04:00:00Z'
    const restoreRes = await execCmd(RESTORE_SCRIPT, [
      '--litestream-bin',
      shimPath,
      '--replica',
      replicaDir,
      '--output',
      primaryDb,
      '--timestamp',
      pitrTs,
    ])
    expect(restoreRes.code, `restore failed: ${restoreRes.stderr}\n${restoreRes.stdout}`).toBe(0)

    const restoreReport = JSON.parse(restoreRes.stdout) as Record<string, unknown>
    expect(restoreReport).toMatchObject({
      mode: 'restore',
      readOnly: false,
      timestamp: pitrTs,
      integrityOk: true,
      schemaVersion: 1,
      accounts: 2,
      characters: 2,
      backups: 2,
      ladderEntries: 1,
      sessions: 1,
      socialRecords: 1,
      locksCleared: 2,
      epochsBumpedCount: 3, // LockedHero + UnlockedHero + GhostChar!
      epochStride: 1000,
      ready: true,
    })

    // Verify shim received exact PITR -timestamp flag
    const loggedArgs = await readFile(shimLogPath, 'utf8')
    expect(loggedArgs).toContain(`-timestamp ${pitrTs}`)

    // Verify restored file mode is strictly 0o600
    if (process.platform !== 'win32') {
      expect(statSync(primaryDb).mode & 0o777).toBe(0o600)
    }

    // Reopen restored DB via SqliteRealmStorage and assert 100% data integrity + Audit C3 epoch bumps!
    const reopened = trackSqlite(new SqliteRealmStorage({ sqlitePath: primaryDb }))
    await reopened.init('boot-post-dr')
    expect(reopened.verifyIntegrity().ok).toBe(true)

    expect((await reopened.accounts.getByUsername('DrAcctOne'))?.username).toBe('DrAcctOne')
    expect((await reopened.accounts.getByUsername('DrAcctTwo'))?.username).toBe('DrAcctTwo')

    const rLocked = await reopened.characters.get('LockedHero')
    const rUnlocked = await reopened.characters.get('UnlockedHero')
    expect(rLocked?.d2sBytes).toEqual(lh2.d2s)
    expect(rUnlocked?.d2sBytes).toEqual(uh2.d2s)
    expect(await reopened.characters.listBackups('LockedHero')).toHaveLength(1)
    expect(await reopened.characters.listBackups('UnlockedHero')).toHaveLength(1)

    // Audit C3: BOTH locked AND unlocked characters (plus watermark-only GhostChar) received +1000 bump!
    expect(rLocked?.meta.fencingEpoch).toBe(1003) // 3 + 1000
    expect(rUnlocked?.meta.fencingEpoch).toBe(1002) // 2 + 1000
    expect(reopened.characters.listEpochWatermarks().get('ghostchar')).toBe(1005) // 5 + 1000

    // Stale character locks cleared!
    expect(await reopened.locks.listLocks()).toEqual([])

    // Any delayed zombie save using pre-DR epoch (3 or 2) is rejected 409 STALE_EPOCH!
    const zombieSave = makeMetaAndSave('UnlockedHero', 'DrAcctTwo', 99, 999_999)
    await expect(
      reopened.characters.saveD2s('UnlockedHero', zombieSave.d2s, zombieSave.meta.summary, 'leave', 9000, {
        expectedFencingEpoch: 2,
      }),
    ).rejects.toMatchObject({ code: 'STALE_EPOCH', httpStatus: 409 })

    expect((await reopened.ladder.query({ mode: 'sc_exp' })).entries[0]!.name).toBe('UnlockedHero')
    expect((await reopened.social.get('DrAcctOne'))?.friends).toEqual(['DrAcctTwo'])
    expect((await reopened.sessions.get('dr-sess-1'))?.accountName).toBe('DrAcctOne')
    reopened.close()

    // Also verify --prepare-existing mode bumps epochs again cleanly (+500 custom stride)
    const prepRes = await execCmd(RESTORE_SCRIPT, [
      '--prepare-existing',
      '--output',
      primaryDb,
      '--epoch-bump',
      '500',
    ])
    expect(prepRes.code, prepRes.stderr).toBe(0)
    const prepReport = JSON.parse(prepRes.stdout) as Record<string, unknown>
    expect(prepReport.epochStride).toBe(500)
    expect(prepReport.epochsBumpedCount).toBe(3)
    const reopened2 = trackSqlite(new SqliteRealmStorage({ sqlitePath: primaryDb }))
    expect((await reopened2.characters.getMeta('UnlockedHero'))?.fencingEpoch).toBe(1502)
  })

  it('fails closed on corrupt .d2s without modifying existing DB, rejects symlinks on DB, -wal, and -shm, and resolves a symlinked parent dir', async () => {
    const root = await makeTempDir('d2web-dr-neg-')
    const goodDir = join(root, 'good')
    const corruptReplicaDir = join(root, 'corrupt-replica')
    const outsideDir = join(root, 'outside')
    const binDir = join(root, 'bin')
    await mkdir(goodDir, { recursive: true })
    await mkdir(corruptReplicaDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await mkdir(binDir, { recursive: true })

    // 1. Seed a valid existing DB at primaryDb
    const existingDb = join(goodDir, 'realm.sqlite')
    const sGood = trackSqlite(new SqliteRealmStorage({ sqlitePath: existingDb }))
    await sGood.init('boot-good')
    const g1 = makeMetaAndSave('SafeHero', 'SafeAcct', 5, 777)
    await sGood.characters.create(g1.meta, g1.d2s)
    sGood.close()
    const existingHashBefore = createHash('sha256').update(await readFile(existingDb)).digest('hex')

    // 2. Seed a replica DB with a corrupt .d2s blob
    const corruptDb = join(corruptReplicaDir, 'realm.sqlite')
    const sBad = trackSqlite(new SqliteRealmStorage({ sqlitePath: corruptDb }))
    await sBad.init('boot-bad')
    await sBad.characters.create(g1.meta, g1.d2s)
    sBad
      .getDatabase()
      .prepare("UPDATE characters SET d2s_bytes = X'deadbeef' WHERE char_key = 'safehero'")
      .run()
    sBad.close()

    // Shim that copies corruptDb into -o
    const shimPath = join(binDir, 'litestream')
    await writeFile(
      shimPath,
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'out=""',
        'src=""',
        'while (($# > 0)); do',
        '  case "$1" in',
        '    -o) out="$2"; shift 2 ;;',
        '    -config|-timestamp) shift 2 ;;',
        '    restore|-if-replica-exists) shift ;;',
        '    *) src="$1"; shift ;;',
        '  esac',
        'done',
        'cp -- "${src}/realm.sqlite" "${out}"',
      ].join('\n') + '\n',
      'utf8',
    )
    chmodSync(shimPath, 0o755)

    // Restore with --force MUST fail closed and leave existingDb 100% byte-for-byte untouched!
    const failRestore = await execCmd(RESTORE_SCRIPT, [
      '--litestream-bin',
      shimPath,
      '--replica',
      corruptReplicaDir,
      '--output',
      existingDb,
      '--force',
    ])
    expect(failRestore.code).not.toBe(0)
    expect(failRestore.stderr).toMatch(/Invalid \.d2s/i)
    const existingHashAfter = createHash('sha256').update(await readFile(existingDb)).digest('hex')
    expect(existingHashAfter).toBe(existingHashBefore)

    // 3. Symlink handling (DB, -wal, -shm rejected; parent dir resolved) — outside targets remain intact!
    const outsideSentinel = join(outsideDir, 'sentinel.dat')
    await writeFile(outsideSentinel, 'do-not-touch', 'utf8')

    // (a) Symlinked target DB
    const symDb = join(root, 'sym-db.sqlite')
    await symlink(outsideSentinel, symDb)
    const symDbRes = await execCmd(RESTORE_SCRIPT, [
      '--verify-only',
      '--output',
      symDb,
    ])
    expect(symDbRes.code).not.toBe(0)
    expect(symDbRes.stderr).toMatch(/Symlink rejected/i)

    // (b) A symlinked parent dir is resolved, not rejected: the restore lands inside the link's
    //     real target, including when the tail below the link does not exist yet.
    const symParent = join(root, 'sym-parent-dir')
    await symlink(outsideDir, symParent)
    const rootEntriesBefore = (await readdir(root)).sort()
    for (const rel of ['new.sqlite', join('sub', 'nested.sqlite')]) {
      const symParentRes = await execCmd(RESTORE_SCRIPT, [
        '--litestream-bin',
        shimPath,
        '--replica',
        goodDir,
        '--output',
        join(symParent, rel),
      ])
      expect(symParentRes.code, `${rel}: ${symParentRes.stderr}`).toBe(0)
      expect(symParentRes.stderr).not.toMatch(/Symlink rejected/i)
      expect((await lstat(join(outsideDir, rel))).isFile()).toBe(true)
    }
    expect((await lstat(symParent)).isSymbolicLink()).toBe(true)
    expect((await readdir(root)).sort()).toEqual(rootEntriesBefore)
    expect(await readFile(outsideSentinel, 'utf8')).toBe('do-not-touch')

    // A non-directory ancestor is rejected and left untouched.
    const nonDirRes = await execCmd(RESTORE_SCRIPT, [
      '--litestream-bin',
      shimPath,
      '--replica',
      goodDir,
      '--output',
      join(outsideSentinel, 'sub', 'realm.sqlite'),
    ])
    expect(nonDirRes.code).not.toBe(0)
    expect(await readFile(outsideSentinel, 'utf8')).toBe('do-not-touch')

    // (c) Symlinked -wal sidecar
    const walSymTarget = join(root, 'wal-sym-target.sqlite')
    copyFileSync(existingDb, walSymTarget)
    await symlink(outsideSentinel, `${walSymTarget}-wal`)
    const symWalRes = await execCmd(RESTORE_SCRIPT, [
      '--prepare-existing',
      '--output',
      walSymTarget,
    ])
    expect(symWalRes.code).not.toBe(0)
    expect(symWalRes.stderr).toMatch(/Symlink rejected/i)
    expect((await lstat(`${walSymTarget}-wal`)).isSymbolicLink()).toBe(true)
    expect(await readFile(outsideSentinel, 'utf8')).toBe('do-not-touch')

    // (d) Symlinked -shm sidecar
    await unlink(`${walSymTarget}-wal`)
    await symlink(outsideSentinel, `${walSymTarget}-shm`)
    const symShmRes = await execCmd(RESTORE_SCRIPT, [
      '--prepare-existing',
      '--output',
      walSymTarget,
    ])
    expect(symShmRes.code).not.toBe(0)
    expect(symShmRes.stderr).toMatch(/Symlink rejected/i)
    expect((await lstat(`${walSymTarget}-shm`)).isSymbolicLink()).toBe(true)
    expect(await readFile(outsideSentinel, 'utf8')).toBe('do-not-touch')
  })
})

// ─── 6. Gate 2 Repair Regressions ────────────────────────────────────────────

const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0
const REGRESSION_PASS_HASH = { scheme: 'xsha1-v1' as const, hex: formatPvpgnPasshash1('gate2-pass') }

function makeAccount(username: string, createdAt = 1000) {
  return { username, passwordHash: REGRESSION_PASS_HASH, banned: false, createdAt }
}

async function sha256OfFile(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

/** Largest `n` in `[0, hi]` for which `attempt(n)` resolves (assumes acceptance is monotonic in `n`). */
async function largestAccepted(hi: number, attempt: (n: number) => Promise<void>): Promise<number> {
  let lo = 0
  let top = hi
  while (lo < top) {
    const mid = Math.ceil((lo + top) / 2)
    try {
      await attempt(mid)
      lo = mid
    } catch {
      top = mid - 1
    }
  }
  return lo
}

/**
 * Writes `<dir>/snap.sqlite` holding one account and one character. With `withWal`, the data sits
 * in an uncheckpointed `snap.sqlite-wal` next to it (as in a crash or replica snapshot).
 */
async function makeSqliteSnapshot(dir: string, withWal: boolean): Promise<string> {
  const livePath = join(dir, 'live.sqlite')
  const snapPath = join(dir, 'snap.sqlite')
  const live = new SqliteRealmStorage({ sqlitePath: livePath, walAutocheckpoint: 0 })
  try {
    await live.init('boot-snap')
    await live.accounts.create(makeAccount('SnapAcct'))
    const hero = makeMetaAndSave('SnapHero', 'SnapAcct', 3, 33)
    await live.characters.create(hero.meta, hero.d2s)
    if (withWal) {
      expect(statSync(`${livePath}-wal`).size).toBeGreaterThan(0)
      copyFileSync(livePath, snapPath)
      copyFileSync(`${livePath}-wal`, `${snapPath}-wal`)
    }
  } finally {
    live.close()
  }
  if (!withWal) copyFileSync(livePath, snapPath)
  for (const suffix of ['', '-wal', '-shm']) {
    await rm(`${livePath}${suffix}`, { force: true })
  }
  return snapPath
}

/** Minimal PvPGN `var/` tree with a single account. */
async function seedMinimalPvpgnDir(pvpgnDir: string): Promise<void> {
  for (const sub of ['users', 'charsave', 'charinfo', 'ladders']) {
    await mkdir(join(pvpgnDir, sub), { recursive: true })
  }
  await writeFile(
    join(pvpgnDir, 'users', 'pvuser'),
    [
      '"BNET\\\\acct\\\\username"="PvUser"',
      `"BNET\\\\acct\\\\passhash1"="${formatPvpgnPasshash1('PvPass1')}"`,
      '"BNET\\\\acct\\\\userid"="7"',
      '"BNET\\\\acct\\\\ctime"="1700000000"',
    ].join('\n') + '\n',
    'utf8',
  )
}

/** Litestream stand-in that copies `<replica>/realm.sqlite` to the requested `-o` path. */
async function writeCopyShim(binDir: string): Promise<string> {
  await mkdir(binDir, { recursive: true })
  const shimPath = join(binDir, 'litestream')
  await writeFile(
    shimPath,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'out=""',
      'src=""',
      'while (($# > 0)); do',
      '  case "$1" in',
      '    -o) out="$2"; shift 2 ;;',
      '    -config|-timestamp) shift 2 ;;',
      '    restore|-if-replica-exists) shift ;;',
      '    *) src="$1"; shift ;;',
      '  esac',
      'done',
      'cp -- "${src}/realm.sqlite" "${out}"',
    ].join('\n') + '\n',
    'utf8',
  )
  chmodSync(shimPath, 0o755)
  return shimPath
}

describe.each(BACKEND_FACTORIES)(
  'M4a-6a: Gate 2 lease, fencing-epoch & buffer regressions ($label)',
  ({ create }) => {
    it('A06: rejects NaN/Infinity leases with 400 without mutating any lock, and maps an invalid batch charName to LOCK_MISSING while renewing the valid item', async () => {
      const storage = await create(await makeTempDir('d2web-a06-'))
      const nonFinite = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
      const lockInput = (lockToken: string, leaseExpiresAt: number) => ({
        accountName: 'LeaseAcct',
        state: 'ingame' as const,
        bootId: 'boot-fence',
        lockToken,
        acquiredAt: 1000,
        nodeId: 'gs-01',
        leaseExpiresAt,
      })

      for (const bad of nonFinite) {
        await expect(
          storage.locks.acquireCharLock('LeaseBad', lockInput('tok-bad', bad)),
        ).rejects.toMatchObject({ httpStatus: 400 })
      }
      expect(await storage.locks.getCharLock('LeaseBad')).toBeNull()

      const lockA = await storage.locks.acquireCharLock('LeaseA', lockInput('tok-a', 10_000))
      const lockB = await storage.locks.acquireCharLock('LeaseB', lockInput('tok-b', 10_000))
      const itemA = {
        charName: 'LeaseA',
        lockToken: 'tok-a',
        fencingEpoch: lockA.fencingEpoch,
        nodeId: 'gs-01',
      }
      const itemB = {
        charName: 'LeaseB',
        lockToken: 'tok-b',
        fencingEpoch: lockB.fencingEpoch,
        nodeId: 'gs-01',
      }

      for (const bad of nonFinite) {
        await expect(
          storage.locks.renewCharLock!('LeaseA', 'tok-a', bad, lockA.fencingEpoch, 'gs-01'),
        ).rejects.toMatchObject({ httpStatus: 400 })
        // A single non-finite item rejects the whole batch before the valid item is renewed.
        await expect(
          storage.locks.renewCharLocksBatch!([
            { ...itemA, newLeaseExpiresAt: 20_000 },
            { ...itemB, newLeaseExpiresAt: bad },
          ]),
        ).rejects.toMatchObject({ httpStatus: 400 })
      }
      expect((await storage.locks.getCharLock('LeaseA'))?.leaseExpiresAt).toBe(10_000)
      expect((await storage.locks.getCharLock('LeaseB'))?.leaseExpiresAt).toBe(10_000)

      // Both locks are still reclaimable by lease expiry (a NaN lease would never expire).
      const batch = await storage.locks.renewCharLocksBatch!([
        { ...itemA, newLeaseExpiresAt: 20_000 },
        { charName: '../evil', lockToken: 'x', newLeaseExpiresAt: 20_000 },
      ])
      expect(batch.map((r) => ({ ok: r.ok, code: r.code }))).toEqual([
        { ok: true, code: undefined },
        { ok: false, code: 'LOCK_MISSING' },
      ])
      expect((await storage.locks.getCharLock('LeaseA'))?.leaseExpiresAt).toBe(20_000)

      const reclaimed = await storage.locks.forceReclaimExpiredOrNodeLocks!({
        expiredBeforeMs: 30_000,
        nowMs: 30_000,
      })
      expect(reclaimed.map((r) => r.charName).sort()).toEqual(['LeaseA', 'LeaseB'])
    })

    it('A07: fencingEpoch never goes down (updateMeta, delete + recreate), lock bumps start from the highest known epoch, and restoreBackup reports the epoch', async () => {
      const storage = await create(await makeTempDir('d2web-a07-'))
      const lockInput = (lockToken: string) => ({
        accountName: 'EpochAcct',
        state: 'ingame' as const,
        bootId: 'boot-fence',
        lockToken,
        acquiredAt: 1000,
      })

      const v1 = makeMetaAndSave('EpochHero', 'EpochAcct', 1, 10)
      await storage.characters.create(v1.meta, v1.d2s)
      for (let k = 1; k <= 2; k++) {
        await storage.locks.acquireCharLock('EpochHero', lockInput(`cycle-${k}`))
        await storage.locks.releaseCharLock('EpochHero', `cycle-${k}`)
      }
      const meta = (await storage.characters.getMeta('EpochHero'))!
      expect(meta.fencingEpoch).toBe(2)

      // updateMeta with a lower epoch keeps the higher one.
      const lowered = await storage.characters.updateMeta({ ...meta, fencingEpoch: 0 })
      expect(lowered.fencingEpoch).toBe(2)
      expect((await storage.characters.getMeta('EpochHero'))?.fencingEpoch).toBe(2)

      // An epoch raised through the character meta is the floor for the next lock bump.
      await storage.characters.updateMeta({ ...meta, fencingEpoch: 10 })
      const lock = await storage.locks.acquireCharLock('EpochHero', lockInput('after-raise'))
      expect(lock.fencingEpoch).toBe(11)

      const v2 = makeMetaAndSave('EpochHero', 'EpochAcct', 2, 20)
      const saved = await storage.characters.saveD2s(
        'EpochHero',
        v2.d2s,
        v2.meta.summary,
        'periodic',
        2000,
      )
      const restored = await storage.characters.restoreBackup(
        'EpochHero',
        saved.backupVersionId!,
        3000,
      )
      expect(restored.fencingEpoch).toBe(11)
      await storage.locks.releaseCharLock('EpochHero', 'after-raise')

      // Delete + recreate (even asking for epoch 0) keeps the watermark.
      expect(await storage.characters.delete('EpochHero')).toBe(true)
      const recreated = await storage.characters.create({ ...v1.meta, fencingEpoch: 0 }, v1.d2s)
      expect(recreated.meta.fencingEpoch).toBe(11)
    })

    it('A11: saveD2s stores the bytes it was given even when the caller reuses the buffer before the save settles', async () => {
      const storage = await create(await makeTempDir('d2web-a11-'))
      const v1 = makeMetaAndSave('BufHero', 'BufAcct', 1, 100)
      await storage.characters.create(v1.meta, v1.d2s)

      const v2 = makeMetaAndSave('BufHero', 'BufAcct', 2, 200)
      const expected = v2.d2s.slice()
      const callerBuffer = v2.d2s.slice()
      const pending = storage.characters.saveD2s(
        'BufHero',
        callerBuffer,
        v2.meta.summary,
        'periodic',
        2000,
      )
      callerBuffer.fill(0xde)
      await pending

      expect((await storage.characters.get('BufHero'))?.d2sBytes).toEqual(expected)
    })
  },
)

describe('M4a-6b: Gate 2 backend-parity, epoch-file & lock-file regressions', () => {
  async function makeBackendPair(prefix: string): Promise<{
    readonly dir: string
    readonly file: FileRealmStorage
    readonly sqlite: SqliteRealmStorage
  }> {
    const dir = await makeTempDir(prefix)
    const file = new FileRealmStorage({ dataDir: join(dir, 'file-data') })
    await file.init('boot-pair')
    const sqlite = trackSqlite(new SqliteRealmStorage({ sqlitePath: join(dir, 'pair.sqlite') }))
    await sqlite.init('boot-pair')
    return { dir, file, sqlite }
  }

  it('A12: ladder.query with non-finite paging does not throw on SQLite and pages exactly like the file backend', async () => {
    const { file, sqlite } = await makeBackendPair('d2web-a12-')
    for (const backend of [file, sqlite]) {
      for (const [name, experience] of [['LadA', 500], ['LadB', 900], ['LadC', 700]] as const) {
        await backend.ladder.upsertEntry({
          mode: 'sc_exp',
          name,
          charClass: 1,
          level: 50,
          experience,
          hardcore: false,
          dead: false,
          expansion: true,
          ladder: true,
          updatedAt: 100,
        })
      }
    }

    // Non-finite paging must not throw on SQLite and must page exactly like the file backend.
    const names = (r: { readonly entries: readonly { readonly name: string }[]; readonly total: number }) =>
      `total=${String(r.total)} entries=[${r.entries.map((e) => e.name).join(',')}]`
    const fileSide: Record<string, string> = {}
    const sqliteSide: Record<string, string> = {}
    for (const [label, paging] of [
      ['offset=NaN', { offset: Number.NaN }],
      ['limit=NaN', { limit: Number.NaN }],
      ['offset=NaN,limit=NaN', { offset: Number.NaN, limit: Number.NaN }],
      ['offset=Infinity', { offset: Number.POSITIVE_INFINITY }],
    ] as const) {
      fileSide[label] = names(await file.ladder.query({ mode: 'sc_exp', ...paging }))
      sqliteSide[label] = names(await sqlite.ladder.query({ mode: 'sc_exp', ...paging }))
    }
    expect(sqliteSide).toEqual(fileSide)
  })

  it('A19: out-of-range ladder experience and list ordering give the same result on both backends', async () => {
    const { file, sqlite } = await makeBackendPair('d2web-parity-')
    const ladderEntry = (name: string, experience: number): RealmLadderStoredEntry => ({
      mode: 'sc_exp',
      name,
      charClass: 1,
      level: 50,
      experience,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 100,
    })
    for (const backend of [file, sqlite]) {
      await backend.ladder.upsertEntry(ladderEntry('LadA', 500))
      await backend.ladder.upsertEntry(ladderEntry('LadB', 900))
      await backend.ladder.upsertEntry(ladderEntry('NegOne', -1))
    }

    // -1 is stored as an unsigned 32-bit value by both backends and therefore ranks first.
    const top = (await sqlite.ladder.query({ mode: 'sc_exp' })).entries[0]!
    expect(top).toMatchObject({ name: 'NegOne', experience: 0xffffffff })
    expect((await file.ladder.query({ mode: 'sc_exp' })).entries[0]).toMatchObject({
      name: 'NegOne',
      experience: 0xffffffff,
    })

    const names = ['bob', 'Alice', '[Clan]Zed', 'alice2', '_under', 'Bob-2']
    for (const backend of [file, sqlite]) {
      for (let i = 0; i < names.length; i++) {
        await backend.accounts.create(makeAccount(names[i]!, 1000 + i))
      }
      for (const charName of ['zeta', 'Alpha', 'beta', 'Gamma']) {
        const c = makeMetaAndSave(charName, 'bob')
        await backend.characters.create(c.meta, c.d2s)
      }
    }
    expect((await sqlite.accounts.list(0, 100)).map((a) => a.username)).toEqual(
      (await file.accounts.list(0, 100)).map((a) => a.username),
    )
    expect((await sqlite.characters.listAll()).map((m) => m.charName)).toEqual(
      (await file.characters.listAll()).map((m) => m.charName),
    )
    expect((await sqlite.characters.listByAccount('bob')).map((m) => m.charName)).toEqual(
      (await file.characters.listByAccount('bob')).map((m) => m.charName),
    )
  })

  it('A09: the SQLite MOTD and social size limits are exactly the file backend limits, and records at the limit survive sqlite-to-file', async () => {
    const { dir, file, sqlite } = await makeBackendPair('d2web-a09-')
    const motdOf = (n: number) => ({ text: 'm'.repeat(n), updatedAt: 27_000, updatedBy: 'ops-root' })
    const socialOf = (n: number) => ({
      accountName: 'LimitAcct',
      friends: ['FriendOne'],
      squelched: ['s'.repeat(n)],
      updatedAt: 26_000,
    })

    const maxMotd = await largestAccepted(MAX_MOTD_FILE_BYTES, async (n) => {
      await file.motd.set(motdOf(n))
    })
    const maxSocial = await largestAccepted(MAX_SOCIAL_FILE_BYTES, async (n) => {
      await file.social.save(socialOf(Math.max(1, n)))
    })
    expect(maxMotd).toBeGreaterThan(0)
    expect(maxMotd).toBeLessThan(MAX_MOTD_FILE_BYTES)
    expect(maxSocial).toBeGreaterThan(1)
    expect(maxSocial).toBeLessThan(MAX_SOCIAL_FILE_BYTES)

    await expect(sqlite.motd.set(motdOf(maxMotd + 1))).rejects.toBeInstanceOf(RealmDomainError)
    await expect(sqlite.social.save(socialOf(maxSocial + 1))).rejects.toBeInstanceOf(
      RealmDomainError,
    )
    await sqlite.motd.set(motdOf(maxMotd))
    await sqlite.social.save(socialOf(maxSocial))
    await sqlite.accounts.create(makeAccount('LimitAcct'))
    sqlite.close()

    const restoredDir = join(dir, 'restored')
    const report = await migrateFileToSqlite({
      dataDir: restoredDir,
      sqlitePath: join(dir, 'pair.sqlite'),
      direction: 'sqlite-to-file',
    })
    expect(report.verified).toBe(true)
    const restored = new FileRealmStorage({ dataDir: restoredDir })
    await restored.init('boot-a09-restored')
    expect((await restored.motd.get())?.text).toBe(motdOf(maxMotd).text)
    expect((await restored.social.get('LimitAcct'))?.squelched).toEqual(socialOf(maxSocial).squelched)
  })

  it.each(['symlink', 'corrupt', 'unreadable'] as const)(
    'A02: a %s char-epochs.json fails closed instead of resetting every other watermark',
    async (kind) => {
      if (kind === 'unreadable' && IS_ROOT) return
      const dir = await makeTempDir('d2web-a02-')
      const dataDir = join(dir, 'data')
      const storage = new FileRealmStorage({ dataDir })
      await storage.init('boot-a02')
      await storage.characters.setEpochWatermark('alpha', 5)
      await storage.characters.setEpochWatermark('beta', 7)

      const epochPath = join(dataDir, 'meta', 'char-epochs.json')
      const original = await readFile(epochPath)
      const outside = join(dir, 'outside-epochs.json')
      if (kind === 'symlink') {
        await writeFile(outside, original)
        await unlink(epochPath)
        await symlink(outside, epochPath)
      } else if (kind === 'corrupt') {
        await writeFile(epochPath, '{ "not": "valid json"')
      } else {
        chmodSync(epochPath, 0o000)
      }
      const damaged = kind === 'unreadable' ? null : await readFile(epochPath)

      try {
        await expect(storage.characters.setEpochWatermark('alpha', 6)).rejects.toThrow()
        await expect(
          storage.locks.acquireCharLock('Alpha', {
            accountName: 'EpochAcct',
            state: 'ingame',
            bootId: 'boot-a02',
            lockToken: 'tok-a02',
            acquiredAt: 1000,
          }),
        ).rejects.toThrow()
      } finally {
        if (kind === 'unreadable') chmodSync(epochPath, 0o600)
      }

      // Nothing was rewritten.
      if (kind === 'symlink') {
        expect((await lstat(epochPath)).isSymbolicLink()).toBe(true)
        expect(await readFile(outside)).toEqual(original)
      } else {
        expect(await readFile(epochPath)).toEqual(damaged ?? original)
      }

      // After the operator repairs the file, a valid write keeps the other characters' watermarks.
      await rm(epochPath, { force: true })
      await writeFile(epochPath, original)
      await storage.characters.setEpochWatermark('alpha', 6)
      const marks = await storage.characters.getEpochWatermarks()
      expect(marks.get('alpha')).toBe(6)
      expect(marks.get('beta')).toBe(7)
    },
  )

  it('A10: a watermark written to char-epochs.json by another process is seen by the next fenced save', async () => {
    const dir = await makeTempDir('d2web-a10-')
    const dataDir = join(dir, 'data')
    const storage = new FileRealmStorage({ dataDir })
    await storage.init('boot-a10')

    const v1 = makeMetaAndSave('CacheHero', 'CacheAcct', 1, 10)
    await storage.characters.create(v1.meta, v1.d2s)
    const lock = await storage.locks.acquireCharLock('CacheHero', {
      accountName: 'CacheAcct',
      state: 'ingame',
      bootId: 'boot-a10',
      lockToken: 'tok-a10',
      acquiredAt: 1000,
    })
    const epoch = lock.fencingEpoch!
    const v2 = makeMetaAndSave('CacheHero', 'CacheAcct', 2, 20)
    // Warm path: repeated saves with an unchanged epoch file keep succeeding.
    for (let i = 0; i < 3; i++) {
      await storage.characters.saveD2s('CacheHero', v2.d2s, v2.meta.summary, 'periodic', 2000 + i, {
        expectedFencingEpoch: epoch,
        expectedLockToken: 'tok-a10',
      })
    }
    expect((await storage.characters.getEpochWatermarks()).get('cachehero')).toBe(epoch)

    // A second instance on the same directory stands in for another process.
    const other = new FileRealmStorage({ dataDir })
    await other.characters.setEpochWatermark('cachehero', epoch + 40)

    expect((await storage.characters.getEpochWatermarks()).get('cachehero')).toBe(epoch + 40)
    const v3 = makeMetaAndSave('CacheHero', 'CacheAcct', 3, 30)
    await expect(
      storage.characters.saveD2s('CacheHero', v3.d2s, v3.meta.summary, 'periodic', 3000, {
        expectedFencingEpoch: epoch,
        expectedLockToken: 'tok-a10',
      }),
    ).rejects.toMatchObject({ code: 'STALE_EPOCH', httpStatus: 409 })
    expect(readD2s((await storage.characters.get('CacheHero'))!.d2sBytes).attributes.gold).toBe(20)
  })

  it('A16/A17: a corrupt lock file does not stop the lease reclaim sweep, and a legacy lock file without fencingEpoch/leaseExpiresAt still loads', async () => {
    const dir = await makeTempDir('d2web-a16-')
    const dataDir = join(dir, 'data')
    const storage = new FileRealmStorage({ dataDir })
    await storage.init('boot-a16')
    const locksDir = join(dataDir, 'locks')

    // Legacy lock: written through the API, then stripped of the #2212 fields on disk.
    await storage.locks.acquireCharLock('LegHero', {
      accountName: 'LegAcct',
      state: 'pending',
      bootId: 'boot-a16',
      lockToken: 'leg-tok',
      acquiredAt: 100,
    })
    const lockFiles = (await readdir(locksDir)).filter((name) => name.endsWith('.lock.json'))
    expect(lockFiles).toHaveLength(1)
    const legacyPath = join(locksDir, lockFiles[0]!)
    const legacy = JSON.parse(await readFile(legacyPath, 'utf8')) as Record<string, unknown>
    delete legacy.fencingEpoch
    delete legacy.nodeId
    delete legacy.leaseExpiresAt
    await writeFile(legacyPath, JSON.stringify(legacy), 'utf8')

    const loaded = await storage.locks.getCharLock('LegHero')
    expect(loaded).toMatchObject({ state: 'pending', lockToken: 'leg-tok' })
    expect(loaded?.leaseExpiresAt).toBeUndefined()
    const ingame = await storage.locks.transitionCharLock('LegHero', 'leg-tok', { state: 'ingame' })
    expect(ingame.state).toBe('ingame')
    await storage.locks.releaseCharLock('LegHero', 'leg-tok')

    // Corrupt lock files on both sides of the valid one in directory order.
    await storage.locks.acquireCharLock('SweepHero', {
      accountName: 'SweepAcct',
      state: 'ingame',
      bootId: 'boot-a16',
      lockToken: 'sweep-tok',
      acquiredAt: 1000,
      nodeId: 'gs-01',
      leaseExpiresAt: 2000,
    })
    await writeFile(join(locksDir, '0-corrupt.lock.json'), '{ truncated', 'utf8')
    await writeFile(join(locksDir, 'zzzz-corrupt.lock.json'), 'not json at all', 'utf8')

    const reclaimed = await storage.locks.forceReclaimExpiredOrNodeLocks!({
      expiredBeforeMs: 5000,
      nowMs: 5000,
    })
    expect(reclaimed.map((r) => r.charName)).toEqual(['SweepHero'])
    expect(await storage.locks.getCharLock('SweepHero')).toBeNull()
  })

  it('A13: a second connection that opened the fresh database before it was migrated skips the already-applied migration', async () => {
    const dir = await makeTempDir('d2web-a13-')
    const dbPath = join(dir, 'fresh.sqlite')
    const first = openNodeSqliteDatabase(dbPath)
    const second = openNodeSqliteDatabase(dbPath)
    try {
      expect(getSqliteUserVersion(second)).toBe(0)
      runSqliteMigrations(first)
      expect(runSqliteMigrations(second).appliedVersions).toEqual([])
      expect(getSqliteUserVersion(first)).toBe(CURRENT_SQLITE_SCHEMA_VERSION)
      expect(getSqliteUserVersion(second)).toBe(CURRENT_SQLITE_SCHEMA_VERSION)
    } finally {
      first.close()
      second.close()
    }
  })
})

describe('M4a-6c: Gate 2 migrator regressions (atomic target, read-only source, guards)', () => {
  async function seedFileSource(dataDir: string): Promise<FileRealmStorage> {
    const src = new FileRealmStorage({ dataDir })
    await src.init('boot-mig-regress')
    await src.accounts.create(makeAccount('SrcAcct'))
    const hero = makeMetaAndSave('SrcHero', 'SrcAcct', 4, 44)
    await src.characters.create(hero.meta, hero.d2s)
    return src
  }

  it('A01: overwrite:false refuses an existing target, a failed overwrite leaves the previous target intact, and a failed fresh run leaves nothing behind (both directions)', async () => {
    const root = await makeTempDir('d2web-a01-')

    // ── file -> sqlite ──
    const srcDir = join(root, 'src-file')
    await seedFileSource(srcDir)
    const targetDir = join(root, 'target-sqlite')
    const targetDb = join(targetDir, 'realm.sqlite')
    const pre = new SqliteRealmStorage({ sqlitePath: targetDb })
    await pre.init('boot-pre')
    await pre.accounts.create(makeAccount('PreExisting'))
    pre.close()
    const targetHashBefore = await sha256OfFile(targetDb)
    const targetListingBefore = (await readdir(targetDir)).sort()

    await expect(
      migrateFileToSqlite({ dataDir: srcDir, sqlitePath: targetDb }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })
    expect(await sha256OfFile(targetDb)).toBe(targetHashBefore)

    // Make the source fail part-way: an invalid ladder entry is only hit after accounts.
    await writeFile(
      join(srcDir, 'ladder', 'ladder.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          {
            mode: 'INVALID_MODE',
            name: 'X',
            charClass: 0,
            level: 1,
            experience: 0,
            hardcore: false,
            dead: false,
            expansion: true,
            ladder: true,
            updatedAt: 1,
          },
        ],
      }),
      'utf8',
    )
    await expect(
      migrateFileToSqlite({ dataDir: srcDir, sqlitePath: targetDb, overwrite: true }),
    ).rejects.toThrow()
    expect(await sha256OfFile(targetDb)).toBe(targetHashBefore)
    expect((await readdir(targetDir)).sort()).toEqual(targetListingBefore)
    const survivor = trackSqlite(new SqliteRealmStorage({ sqlitePath: targetDb }))
    expect(await survivor.accounts.getByUsername('PreExisting')).not.toBeNull()
    expect(await survivor.accounts.getByUsername('SrcAcct')).toBeNull()
    survivor.close()

    const freshDir = join(root, 'fresh-sqlite')
    await expect(
      migrateFileToSqlite({ dataDir: srcDir, sqlitePath: join(freshDir, 'realm.sqlite') }),
    ).rejects.toThrow()
    expect(existsSync(freshDir) ? await readdir(freshDir) : []).toEqual([])

    // ── sqlite -> file ──
    const srcDb = join(root, 'src-sqlite', 'realm.sqlite')
    const srcSqlite = new SqliteRealmStorage({ sqlitePath: srcDb })
    await srcSqlite.init('boot-src-sqlite')
    await srcSqlite.accounts.create(makeAccount('SqlAcct'))
    const hero = makeMetaAndSave('SqlHero', 'SqlAcct', 5, 55)
    await srcSqlite.characters.create(hero.meta, hero.d2s)
    srcSqlite.close()

    const fileTarget = join(root, 'target-file')
    const preFile = new FileRealmStorage({ dataDir: fileTarget })
    await preFile.init('boot-pre-file')
    await preFile.accounts.create(makeAccount('FilePre'))

    await expect(
      migrateFileToSqlite({ dataDir: fileTarget, sqlitePath: srcDb, direction: 'sqlite-to-file' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })

    // Corrupt the source character so the run fails after it has started.
    const corruptor = openNodeSqliteDatabase(srcDb)
    try {
      corruptor.exec("UPDATE characters SET d2s_bytes = X'deadbeef' WHERE char_key = 'sqlhero'")
      corruptor.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally {
      corruptor.close()
    }
    const fileTreeBefore = await listRelativeFilesWithHashes(fileTarget)
    const rootListingBefore = (await readdir(root)).sort()
    await expect(
      migrateFileToSqlite({
        dataDir: fileTarget,
        sqlitePath: srcDb,
        direction: 'sqlite-to-file',
        overwrite: true,
      }),
    ).rejects.toThrow()
    expect(await listRelativeFilesWithHashes(fileTarget)).toEqual(fileTreeBefore)
    expect((await readdir(root)).sort()).toEqual(rootListingBefore)
    const fileSurvivor = new FileRealmStorage({ dataDir: fileTarget })
    expect(await fileSurvivor.accounts.getByUsername('FilePre')).not.toBeNull()
    expect(await fileSurvivor.accounts.getByUsername('SqlAcct')).toBeNull()

    const freshFileDir = join(root, 'fresh-file')
    await expect(
      migrateFileToSqlite({ dataDir: freshFileDir, sqlitePath: srcDb, direction: 'sqlite-to-file' }),
    ).rejects.toThrow()
    expect(existsSync(freshFileDir) ? await readdir(freshFileDir) : []).toEqual([])

    // R3F-M17: reverse overwrite where the snapshot reads cleanly (valid accounts & characters) and
    // fails mid-write on an oversized motd_config row inside writeSnapshotToFile.
    const motdSrcDb = join(root, 'src-sqlite-oversized-motd', 'realm.sqlite')
    const motdSrc = new SqliteRealmStorage({ sqlitePath: motdSrcDb })
    await motdSrc.init('boot-src-motd')
    await motdSrc.accounts.create(makeAccount('MotdAcct'))
    const motdHero = makeMetaAndSave('MotdHero', 'MotdAcct', 6, 66)
    await motdSrc.characters.create(motdHero.meta, motdHero.d2s)
    motdSrc.close()
    const rawMotd = openNodeSqliteDatabase(motdSrcDb)
    try {
      rawMotd
        .prepare('INSERT INTO motd_config (id, text, updated_at, updated_by) VALUES (1, ?, 1000, NULL)')
        .run('x'.repeat(MAX_MOTD_FILE_BYTES + 1024))
      rawMotd.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally {
      rawMotd.close()
    }
    const motdTargetTreeBefore = await listRelativeFilesWithHashes(fileTarget)
    const motdTargetListingBefore = (await readdir(fileTarget)).sort()
    const motdRootListingBefore = (await readdir(root)).sort()
    await expect(
      migrateFileToSqlite({
        dataDir: fileTarget,
        sqlitePath: motdSrcDb,
        direction: 'sqlite-to-file',
        overwrite: true,
      }),
    ).rejects.toThrow()
    expect(await listRelativeFilesWithHashes(fileTarget)).toEqual(motdTargetTreeBefore)
    expect((await readdir(fileTarget)).sort()).toEqual(motdTargetListingBefore)
    expect((await readdir(fileTarget)).filter((n) => n.startsWith('.d2-migrate-'))).toEqual([])
    expect((await readdir(root)).sort()).toEqual(motdRootListingBefore)
    expect((await readdir(root)).filter((n) => n.startsWith('.d2-migrate-'))).toEqual([])
  })

  it.skipIf(IS_ROOT).each([false, true])(
    'A04/A17: sqlite-to-file and verifyOnly write nothing next to a read-only SQLite source (-wal present: %s)',
    async (withWal) => {
      const root = await makeTempDir('d2web-a04-')
      const srcDir = join(root, 'ro-source')
      await mkdir(srcDir)
      const snapPath = await makeSqliteSnapshot(srcDir, withWal)
      const sourceFiles = await readdir(srcDir)
      expect(sourceFiles.sort()).toEqual(withWal ? ['snap.sqlite', 'snap.sqlite-wal'] : ['snap.sqlite'])
      const before = await listRelativeFilesWithHashes(srcDir)
      for (const name of sourceFiles) chmodSync(join(srcDir, name), 0o400)
      chmodSync(srcDir, 0o500)
      try {
        const options = {
          dataDir: join(root, 'restored'),
          sqlitePath: snapPath,
          direction: 'sqlite-to-file' as const,
        }
        const report = await migrateFileToSqlite(options)
        expect(report.verified).toBe(true)
        expect(report.sourceCounts.accounts).toBe(1)
        expect(report.sourceCounts.characters).toBe(1)

        const verify = await migrateFileToSqlite({ ...options, verifyOnly: true })
        expect(verify.verified).toBe(true)
        expect(verify.verifyOnly).toBe(true)

        expect(await listRelativeFilesWithHashes(srcDir)).toEqual(before)
      } finally {
        chmodSync(srcDir, 0o700)
      }
    },
  )

  it('A14/A18: a live or symlinked lock stops the migration before any save is read, and a world-events schema mismatch fails with 500', async () => {
    const root = await makeTempDir('d2web-a14-')

    // Live lock wins over a corrupt save in the same source (file source).
    const srcDir = join(root, 'src-file')
    const src = await seedFileSource(srcDir)
    await src.locks.acquireCharLock('OtherHero', {
      accountName: 'SrcAcct',
      state: 'ingame',
      bootId: 'boot-mig-regress',
      lockToken: 'live-tok',
      acquiredAt: 1000,
    })
    const saveFiles = [...(await listRelativeFilesWithHashes(srcDir)).keys()].filter((rel) =>
      rel.endsWith('.d2s'),
    )
    expect(saveFiles.length).toBeGreaterThan(0)
    for (const rel of saveFiles) await writeFile(join(srcDir, rel), 'corrupt-save')
    const fileTarget = join(root, 'out-a', 'realm.sqlite')
    await expect(
      migrateFileToSqlite({ dataDir: srcDir, sqlitePath: fileTarget }),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED', httpStatus: 409 })
    const forced = await migrateFileToSqlite({
      dataDir: srcDir,
      sqlitePath: fileTarget,
      forceIgnoreLocks: true,
    }).then(
      () => null,
      (err: unknown) => err,
    )
    expect(forced).not.toBeNull()
    expect(forced).not.toMatchObject({ code: 'CHARACTER_LOCKED' })
    expect(existsSync(fileTarget)).toBe(false)

    // Same precedence for a SQLite source.
    const srcDb = join(root, 'src-sqlite', 'realm.sqlite')
    const srcSqlite = new SqliteRealmStorage({ sqlitePath: srcDb })
    await srcSqlite.init('boot-a14')
    const hero = makeMetaAndSave('SqlHero', 'SqlAcct', 5, 55)
    await srcSqlite.characters.create(hero.meta, hero.d2s)
    await srcSqlite.locks.acquireCharLock('SqlHero', {
      accountName: 'SqlAcct',
      state: 'ingame',
      bootId: 'boot-a14',
      lockToken: 'sql-live-tok',
      acquiredAt: 1000,
    })
    srcSqlite
      .getDatabase()
      .prepare("UPDATE characters SET d2s_bytes = X'deadbeef' WHERE char_key = 'sqlhero'")
      .run()
    srcSqlite.close()
    await expect(
      migrateFileToSqlite({
        dataDir: join(root, 'out-b'),
        sqlitePath: srcDb,
        direction: 'sqlite-to-file',
      }),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED', httpStatus: 409 })

    // A symlinked lock file must not be skipped silently.
    const symLockDir = join(root, 'sym-lock-src')
    await mkdir(join(symLockDir, 'locks'), { recursive: true })
    const realLock = join(root, 'real.lock.json')
    await writeFile(
      realLock,
      JSON.stringify({
        charName: 'X',
        accountName: 'A',
        state: 'ingame',
        owner: 'game',
        bootId: 'b1',
        lockToken: 't',
        acquiredAt: 1,
      }),
      'utf8',
    )
    await symlink(realLock, join(symLockDir, 'locks', 'x.lock.json'))
    const symLockTarget = join(root, 'out-c', 'realm.sqlite')
    await expect(
      migrateFileToSqlite({ dataDir: symLockDir, sqlitePath: symLockTarget }),
    ).rejects.toBeInstanceOf(RealmDomainError)
    expect(existsSync(symLockTarget)).toBe(false)

    // World-events row written by a different schema version.
    const weDb = join(root, 'we-sqlite', 'realm.sqlite')
    const weSqlite = new SqliteRealmStorage({ sqlitePath: weDb })
    await weSqlite.init('boot-we')
    await weSqlite.accounts.create(makeAccount('WeAcct'))
    weSqlite
      .getDatabase()
      .prepare(
        `INSERT INTO world_events_state (id, schema_version, scope, updated_at, buckets_json)
         VALUES (1, ?, 'mode_ladder', 1, '{}')`,
      )
      .run(WORLD_EVENTS_SCHEMA_VERSION + 1)
    weSqlite.close()
    const weTarget = join(root, 'out-d')
    await expect(
      migrateFileToSqlite({ dataDir: weTarget, sqlitePath: weDb, direction: 'sqlite-to-file' }),
    ).rejects.toMatchObject({ httpStatus: 500 })
    expect(existsSync(weTarget) ? await readdir(weTarget) : []).toEqual([])
  })

  it('A17: a fencing watermark with no surviving character migrates in both directions', async () => {
    const root = await makeTempDir('d2web-a17-')
    const srcDir = join(root, 'src-file')
    const src = await seedFileSource(srcDir)
    const gone = makeMetaAndSave('GoneHero', 'SrcAcct', 2, 22)
    await src.characters.create(gone.meta, gone.d2s)
    for (let k = 1; k <= 3; k++) {
      await src.locks.acquireCharLock('GoneHero', {
        accountName: 'SrcAcct',
        state: 'ingame',
        bootId: 'boot-mig-regress',
        lockToken: `gone-${k}`,
        acquiredAt: 1000 + k,
      })
      await src.locks.releaseCharLock('GoneHero', `gone-${k}`)
    }
    expect(await src.characters.delete('GoneHero')).toBe(true)
    expect((await src.characters.getEpochWatermarks()).get('gonehero')).toBe(3)

    const sqlitePath = join(root, 'mid', 'realm.sqlite')
    const forward = await migrateFileToSqlite({ dataDir: srcDir, sqlitePath })
    expect(forward.verified).toBe(true)
    expect(forward.sourceCounts.characters).toBe(1)
    expect(forward.sourceCounts.epochWatermarks).toBeGreaterThanOrEqual(1)
    expect(forward.targetCounts).toEqual(forward.sourceCounts)

    const mid = trackSqlite(new SqliteRealmStorage({ sqlitePath }))
    expect(mid.characters.listEpochWatermarks().get('gonehero')).toBe(3)
    mid.close()

    const backDir = join(root, 'back-file')
    const reverse = await migrateFileToSqlite({
      dataDir: backDir,
      sqlitePath,
      direction: 'sqlite-to-file',
    })
    expect(reverse.verified).toBe(true)
    const back = new FileRealmStorage({ dataDir: backDir })
    await back.init('boot-a17-back')
    expect((await back.characters.getEpochWatermarks()).get('gonehero')).toBe(3)
    // A character recreated under the old name continues from the watermark.
    const recreated = await back.characters.create(gone.meta, gone.d2s)
    expect(recreated.meta.fencingEpoch).toBe(3)
  })
})

describe('M4a-6d: Gate 2 restore-script regressions (deploy/restore-from-litestream.sh)', () => {
  it.each([false, true])(
    'D01/R3-M3: --verify-only never writes next to the database and flags a present -wal (-wal present: %s)',
    async (withWal) => {
      const root = await makeTempDir('d2web-d01-')
      const dbDir = join(root, 'db')
      await mkdir(dbDir)
      const snapPath = await makeSqliteSnapshot(dbDir, withWal)
      const before = await listRelativeFilesWithHashes(dbDir)

      const runVerify = async (): Promise<Record<string, unknown>> => {
        const res = await execCmd(RESTORE_SCRIPT, ['--verify-only', '--output', snapPath])
        expect(res.code, res.stderr).toBe(0)
        expect(await listRelativeFilesWithHashes(dbDir)).toEqual(before)
        return JSON.parse(res.stdout) as Record<string, unknown>
      }

      const report = await runVerify()
      expect(report).toMatchObject({ integrityOk: true, readOnly: true, accounts: 1, characters: 1 })
      if (withWal) {
        expect(report.walPresent).toBe(true)
        expect(typeof report.warning).toBe('string')
        expect(String(report.warning)).toMatch(/stopped|in use/i)
      } else {
        expect(report.walPresent ?? false).toBe(false)
        expect(report.warning).toBeUndefined()
      }

      if (IS_ROOT) return
      for (const name of await readdir(dbDir)) chmodSync(join(dbDir, name), 0o444)
      chmodSync(dbDir, 0o555)
      try {
        expect(await runVerify()).toMatchObject({ integrityOk: true, accounts: 1, characters: 1 })
      } finally {
        chmodSync(dbDir, 0o700)
      }
    },
  )

  it('D05/D07/D02: refuses user_version 99, flag-like values, flags consumed as values, duplicate or conflicting targets, and a non-directory ancestor', async () => {
    const root = await makeTempDir('d2web-d07-')
    const work = join(root, 'work')
    await mkdir(work)
    const outA = join(work, 'a.sqlite')
    const outB = join(work, 'b.sqlite')
    const blocker = join(root, 'not-a-dir')
    await writeFile(blocker, 'plain-file', 'utf8')

    // Positive control: the same dry run with a clean argument list is accepted.
    const control = await execCmd(RESTORE_SCRIPT, ['--dry-run', '--output', outA])
    expect(control.code, control.stderr).toBe(0)

    const rejected: readonly (readonly [string, readonly string[]])[] = [
      ['--replica value that looks like a flag', ['--dry-run', '--replica', `-o=${outB}`, '--output', outA]],
      ['--replica= value that looks like a flag', ['--dry-run', `--replica=-o=${outB}`, '--output', outA]],
      ['--db-path value that looks like a flag', ['--dry-run', '--db-path', '-o', '--output', outA]],
      ['--output consuming --force as its value', ['--dry-run', '--output', '--force']],
      ['duplicate --output', ['--dry-run', '--output', outA, '--output', outB]],
      ['--output together with a different --db', ['--dry-run', '--output', outA, '--db', outB]],
      ['non-directory ancestor', ['--dry-run', '--output', join(blocker, 'sub', 'realm.sqlite')]],
    ]
    const accepted: string[] = []
    for (const [label, args] of rejected) {
      const res = await execCmd(RESTORE_SCRIPT, args)
      if (res.code === 0) accepted.push(label)
    }
    expect(accepted).toEqual([])
    expect(await readdir(work)).toEqual([])
    expect(await readFile(blocker, 'utf8')).toBe('plain-file')

    // A database from a newer schema is refused by --verify-only and --prepare-existing alike.
    const futureDb = join(root, 'future.sqlite')
    const seed = new SqliteRealmStorage({ sqlitePath: futureDb })
    await seed.init('boot-d05')
    seed.close()
    const raw = openNodeSqliteDatabase(futureDb)
    try {
      raw.exec('PRAGMA user_version = 99')
      raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally {
      raw.close()
    }
    const futureHash = await sha256OfFile(futureDb)
    for (const mode of ['--verify-only', '--prepare-existing']) {
      const res = await execCmd(RESTORE_SCRIPT, [mode, '--output', futureDb])
      expect(res.code, `${mode} accepted user_version 99`).not.toBe(0)
      expect(res.stderr).toMatch(/user_version/)
    }
    expect(await sha256OfFile(futureDb)).toBe(futureHash)
  })
})

// ─── 7. Path Rule: Symlinks Rejected Only On The SQLite File And Its Sidecars ─

describe('M4a-7: Path rule for SqliteRealmStorage, the migrator and the importer', () => {
  interface PathFixture {
    readonly root: string
    /** A real directory and a symlink pointing at it. */
    readonly realDir: string
    readonly linkDir: string
    /** A regular file standing where a directory is expected. */
    readonly blocker: string
  }

  async function makePathFixture(prefix: string): Promise<PathFixture> {
    const root = await makeTempDir(prefix)
    const realDir = join(root, 'real-dir')
    const linkDir = join(root, 'link-dir')
    const blocker = join(root, 'not-a-dir')
    await mkdir(realDir)
    await symlink(realDir, linkDir)
    await writeFile(blocker, 'plain-file', 'utf8')
    return { root, realDir, linkDir, blocker }
  }

  /** Creates `<dir>/<name>` (or its `-wal` / `-shm`) as a symlink to a sentinel file outside `dir`. */
  async function plantArtefactSymlink(
    fx: PathFixture,
    label: string,
    suffix: '' | '-wal' | '-shm',
  ): Promise<{ readonly dbPath: string; readonly sentinel: string }> {
    const dir = join(fx.root, `artefact-${label}`)
    await mkdir(dir)
    const sentinel = join(fx.root, `sentinel-${label}.dat`)
    await writeFile(sentinel, 'do-not-touch', 'utf8')
    const dbPath = join(dir, 'realm.sqlite')
    await symlink(sentinel, `${dbPath}${suffix}`)
    return { dbPath, sentinel }
  }

  const ARTEFACT_SUFFIXES = ['', '-wal', '-shm'] as const

  it('SqliteRealmStorage: resolves symlinked directories at any depth (also with a missing tail) and rejects a non-directory ancestor', async () => {
    const fx = await makePathFixture('d2web-path-storage-')

    // (b)/(c) Immediate parent is a symlink (the default `<dataDir>/realm.sqlite` layout).
    const direct = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(fx.linkDir, 'realm.sqlite') }),
    )
    await direct.init('boot-path')
    await direct.accounts.create(makeAccount('ViaLink'))
    direct.close()
    expect((await lstat(join(fx.realDir, 'realm.sqlite'))).isFile()).toBe(true)

    // The same database opened through the real path holds the data.
    const viaReal = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(fx.realDir, 'realm.sqlite') }),
    )
    expect(await viaReal.accounts.getByUsername('ViaLink')).not.toBeNull()
    viaReal.close()

    // Symlinked ancestor with a tail that does not exist yet: created inside the real target.
    const deep = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(fx.linkDir, 'new-sub', 'deeper', 'realm.sqlite') }),
    )
    deep.close()
    expect((await lstat(join(fx.realDir, 'new-sub', 'deeper', 'realm.sqlite'))).isFile()).toBe(true)

    // A link to a link is resolved as well.
    const linkToLink = join(fx.root, 'link-to-link')
    await symlink(fx.linkDir, linkToLink)
    const chained = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(linkToLink, 'chained.sqlite') }),
    )
    chained.close()
    expect((await lstat(join(fx.realDir, 'chained.sqlite'))).isFile()).toBe(true)
    expect((await lstat(fx.linkDir)).isSymbolicLink()).toBe(true)

    // (f) A regular file where a directory is needed, as parent or further up.
    for (const sqlitePath of [
      join(fx.blocker, 'realm.sqlite'),
      join(fx.blocker, 'sub', 'realm.sqlite'),
    ]) {
      expect(() => new SqliteRealmStorage({ sqlitePath }), sqlitePath).toThrow()
    }
    expect(await readFile(fx.blocker, 'utf8')).toBe('plain-file')
  })

  it('migrateFileToSqlite: rejects symlinked DB/-wal/-shm, resolves symlinked directories, detects overlap through a symlink, and rejects a non-directory ancestor', async () => {
    const fx = await makePathFixture('d2web-path-migrator-')
    const srcDir = join(fx.root, 'src-file')
    const src = new FileRealmStorage({ dataDir: srcDir })
    await src.init('boot-path-mig')
    await src.accounts.create(makeAccount('PathAcct'))
    const sourceTree = await listRelativeFilesWithHashes(srcDir)

    // (a) Symlinked SQLite artefacts are rejected, with and without overwrite.
    for (const suffix of ARTEFACT_SUFFIXES) {
      const { dbPath, sentinel } = await plantArtefactSymlink(fx, `mig${suffix}`, suffix)
      for (const overwrite of [false, true]) {
        await expect(
          migrateFileToSqlite({ dataDir: srcDir, sqlitePath: dbPath, overwrite }),
          `suffix "${suffix}" overwrite=${String(overwrite)}`,
        ).rejects.toBeInstanceOf(RealmDomainError)
      }
      expect((await lstat(`${dbPath}${suffix}`)).isSymbolicLink()).toBe(true)
      expect(await readFile(sentinel, 'utf8')).toBe('do-not-touch')
    }

    // (b) Target under a symlinked parent: written into the real directory.
    const viaLink = await migrateFileToSqlite({
      dataDir: srcDir,
      sqlitePath: join(fx.linkDir, 'realm.sqlite'),
    })
    expect(viaLink.verified).toBe(true)
    expect((await lstat(join(fx.realDir, 'realm.sqlite'))).isFile()).toBe(true)

    // (e) Symlinked source dataDir (forward) and symlinked target dataDir (reverse).
    const linkToSrc = join(fx.root, 'link-to-src')
    await symlink(srcDir, linkToSrc)
    const fromLinkedSource = await migrateFileToSqlite({
      dataDir: linkToSrc,
      sqlitePath: join(fx.root, 'from-linked-source', 'realm.sqlite'),
    })
    expect(fromLinkedSource.verified).toBe(true)
    expect(fromLinkedSource.sourceCounts.accounts).toBe(1)

    const realFileTarget = join(fx.root, 'real-file-target')
    const linkFileTarget = join(fx.root, 'link-file-target')
    await mkdir(realFileTarget)
    await symlink(realFileTarget, linkFileTarget)
    const intoLinkedTarget = await migrateFileToSqlite({
      dataDir: linkFileTarget,
      sqlitePath: join(fx.realDir, 'realm.sqlite'),
      direction: 'sqlite-to-file',
    })
    expect(intoLinkedTarget.verified).toBe(true)
    expect((await lstat(linkFileTarget)).isSymbolicLink()).toBe(true)
    const viaRealTarget = new FileRealmStorage({ dataDir: realFileTarget })
    expect(await viaRealTarget.accounts.getByUsername('PathAcct')).not.toBeNull()

    // (d) sqlitePath that reaches the source dataDir through a symlink, tail not yet existing.
    for (const sqlitePath of [
      join(linkToSrc, 'realm.sqlite'),
      join(linkToSrc, 'new-sub', 'realm.sqlite'),
    ]) {
      await expect(
        migrateFileToSqlite({ dataDir: srcDir, sqlitePath }),
        sqlitePath,
      ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })
    }
    // Reverse direction: target dataDir that contains the source database through a symlink.
    await expect(
      migrateFileToSqlite({
        dataDir: fx.linkDir,
        sqlitePath: join(fx.realDir, 'realm.sqlite'),
        direction: 'sqlite-to-file',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })
    expect(existsSync(join(srcDir, 'new-sub'))).toBe(false)
    expect(await listRelativeFilesWithHashes(srcDir)).toEqual(sourceTree)

    // (f) Non-directory ancestor, for the SQLite target and for the file target.
    await expect(
      migrateFileToSqlite({ dataDir: srcDir, sqlitePath: join(fx.blocker, 'sub', 'realm.sqlite') }),
    ).rejects.toThrow()
    await expect(
      migrateFileToSqlite({
        dataDir: join(fx.blocker, 'data'),
        sqlitePath: join(fx.realDir, 'realm.sqlite'),
        direction: 'sqlite-to-file',
      }),
    ).rejects.toThrow()
    expect(await readFile(fx.blocker, 'utf8')).toBe('plain-file')
  })

  it('importPvpgnDirectory: resolves symlinked --out / source / SQLite parent, rejects symlinked DB/-wal/-shm, detects overlap with the source tree through a symlink, and rejects a non-directory ancestor', async () => {
    const fx = await makePathFixture('d2web-path-importer-')
    const pvpgnDir = join(fx.root, 'pvpgn-var')
    await seedMinimalPvpgnDir(pvpgnDir)
    const linkToPvpgn = join(fx.root, 'link-to-pvpgn')
    await symlink(pvpgnDir, linkToPvpgn)
    const sourceTree = await listRelativeFilesWithHashes(pvpgnDir)

    // (e) File mode with a symlinked --out, reading the source through a symlink too.
    const fileReport = await importPvpgnDirectory({ pvpgnDir: linkToPvpgn, outDir: fx.linkDir })
    expect(fileReport.accountsImported).toBe(1)
    expect((await lstat(fx.linkDir)).isSymbolicLink()).toBe(true)
    const imported = new FileRealmStorage({ dataDir: fx.realDir })
    expect(await imported.accounts.getByUsername('PvUser')).not.toBeNull()

    // (b) SQLite mode with the database under a symlinked parent.
    const realSqliteDir = join(fx.root, 'real-sqlite-dir')
    const linkSqliteDir = join(fx.root, 'link-sqlite-dir')
    await mkdir(realSqliteDir)
    await symlink(realSqliteDir, linkSqliteDir)
    const sqliteReport = await importPvpgnDirectory({
      pvpgnDir,
      outDir: join(fx.root, 'unused-out'),
      storage: 'sqlite',
      sqlitePath: join(linkSqliteDir, 'new-sub', 'realm.sqlite'),
    })
    expect(sqliteReport.accountsImported).toBe(1)
    expect((await lstat(join(realSqliteDir, 'new-sub', 'realm.sqlite'))).isFile()).toBe(true)

    // (a) Symlinked SQLite artefacts.
    for (const suffix of ARTEFACT_SUFFIXES) {
      const { dbPath, sentinel } = await plantArtefactSymlink(fx, `imp${suffix}`, suffix)
      await expect(
        importPvpgnDirectory({
          pvpgnDir,
          outDir: join(fx.root, 'unused-out'),
          storage: 'sqlite',
          sqlitePath: dbPath,
        }),
        `suffix "${suffix}"`,
      ).rejects.toBeInstanceOf(RealmDomainError)
      expect(await readFile(sentinel, 'utf8')).toBe('do-not-touch')
    }

    // (d) Output that lands inside the source tree through a symlink, tail not yet existing.
    await expect(
      importPvpgnDirectory({
        pvpgnDir,
        outDir: join(fx.root, 'unused-out'),
        storage: 'sqlite',
        sqlitePath: join(linkToPvpgn, 'new-sub', 'realm.sqlite'),
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })
    await expect(
      importPvpgnDirectory({ pvpgnDir, outDir: join(linkToPvpgn, 'new-out') }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', httpStatus: 400 })
    expect(await listRelativeFilesWithHashes(pvpgnDir)).toEqual(sourceTree)

    // (f) Non-directory ancestor.
    await expect(
      importPvpgnDirectory({
        pvpgnDir,
        outDir: join(fx.root, 'unused-out'),
        storage: 'sqlite',
        sqlitePath: join(fx.blocker, 'sub', 'realm.sqlite'),
      }),
    ).rejects.toThrow()
    await expect(
      importPvpgnDirectory({ pvpgnDir, outDir: join(fx.blocker, 'out') }),
    ).rejects.toThrow()
    expect(await readFile(fx.blocker, 'utf8')).toBe('plain-file')
  })

  it('restore-from-litestream.sh: a restore through a symlinked directory with a missing tail writes only under the real directory', async () => {
    const fx = await makePathFixture('d2web-path-restore-')
    const replicaDir = join(fx.root, 'replica')
    await mkdir(replicaDir)
    const seed = new SqliteRealmStorage({ sqlitePath: join(replicaDir, 'realm.sqlite') })
    await seed.init('boot-path-restore')
    await seed.accounts.create(makeAccount('RestoreAcct'))
    seed.close()
    const shimPath = await writeCopyShim(join(fx.root, 'bin'))
    const rootListingBefore = (await readdir(fx.root)).sort()

    const res = await execCmd(RESTORE_SCRIPT, [
      '--litestream-bin',
      shimPath,
      '--replica',
      replicaDir,
      '--output',
      join(fx.linkDir, 'sub', 'realm.sqlite'),
    ])
    expect(res.code, res.stderr).toBe(0)
    expect((await lstat(fx.linkDir)).isSymbolicLink()).toBe(true)
    expect(await readdir(fx.realDir)).toEqual(['sub'])
    expect(await readdir(join(fx.realDir, 'sub'))).toEqual(['realm.sqlite'])
    expect((await readdir(fx.root)).sort()).toEqual(rootListingBefore)

    const restored = trackSqlite(
      new SqliteRealmStorage({ sqlitePath: join(fx.realDir, 'sub', 'realm.sqlite') }),
    )
    expect(await restored.accounts.getByUsername('RestoreAcct')).not.toBeNull()
  })
})

// ─── 8. Gate 2 Round 1 Repair Wave Regressions (R3F-*) ───────────────────────

describe('M4a-8: Gate 2 Run 3 repair regressions (R3F-I7, M6-M9, M11, M13, M14, M17)', () => {
  it.skipIf(IS_ROOT).each([false, true])(
    'R3F-I7: sqlite-to-file succeeds into an existing 0700 dataDir inside a 0555 parent (populated: %s) with no .d2-migrate-* leftovers',
    async (populated) => {
      const root = await makeTempDir('d2web-r3f-i7-')
      const srcDb = join(root, 'src', 'realm.sqlite')
      const src = new SqliteRealmStorage({ sqlitePath: srcDb })
      await src.init('boot-r3f-i7')
      await src.accounts.create(makeAccount('MountAcct'))
      const hero = makeMetaAndSave('MountHero', 'MountAcct', 7, 77)
      await src.characters.create(hero.meta, hero.d2s)
      src.close()

      const roParent = join(root, 'ro-parent')
      const targetDir = join(roParent, 'data')
      await mkdir(targetDir, { recursive: true, mode: 0o700 })
      if (populated) {
        const prior = new FileRealmStorage({ dataDir: targetDir })
        await prior.init('boot-prior')
        await prior.accounts.create(makeAccount('OldAcct'))
      }
      chmodSync(targetDir, 0o700)
      chmodSync(roParent, 0o555)
      try {
        const report = await migrateFileToSqlite({
          dataDir: targetDir,
          sqlitePath: srcDb,
          direction: 'sqlite-to-file',
          overwrite: populated,
        })
        expect(report.verified).toBe(true)
        expect((await readdir(roParent)).filter((n) => n.startsWith('.d2-migrate-'))).toEqual([])
        expect((await readdir(targetDir)).filter((n) => n.startsWith('.d2-migrate-'))).toEqual([])

        const migrated = new FileRealmStorage({ dataDir: targetDir })
        expect(await migrated.accounts.getByUsername('MountAcct')).not.toBeNull()
        expect(await migrated.accounts.getByUsername('OldAcct')).toBeNull()
        expect((await migrated.characters.get('MountHero'))?.meta.charName).toBe('MountHero')
      } finally {
        chmodSync(roParent, 0o755)
      }
    },
  )

  it('R3F-M6: file-to-sqlite rejects malformed meta/char-epochs.json with 500 STORAGE_ERROR and merges canonical collisions with Math.max while omitting 0', async () => {
    const root = await makeTempDir('d2web-r3f-m6-')
    const malformedPayloads: readonly string[] = [
      JSON.stringify({ schemaVersion: 99, epochs: {} }),
      JSON.stringify({ epochs: null }),
      JSON.stringify([]),
      JSON.stringify({ epochs: { hero: -1 } }),
      JSON.stringify({ epochs: { hero: '5' } }),
      JSON.stringify({ epochs: { hero: 1.5 } }),
    ]
    for (let i = 0; i < malformedPayloads.length; i++) {
      const srcDir = join(root, `bad-${String(i)}`)
      const src = new FileRealmStorage({ dataDir: srcDir })
      await src.init('boot-m6-bad')
      await mkdir(join(srcDir, 'meta'), { recursive: true })
      await writeFile(join(srcDir, 'meta', 'char-epochs.json'), malformedPayloads[i]!, 'utf8')
      const outDb = join(root, `bad-${String(i)}.sqlite`)
      await expect(
        migrateFileToSqlite({ dataDir: srcDir, sqlitePath: outDb }),
        `payload: ${malformedPayloads[i]}`,
      ).rejects.toMatchObject({ code: 'STORAGE_ERROR', httpStatus: 500 })
      expect(existsSync(outDb)).toBe(false)
    }

    const goodDir = join(root, 'good')
    const good = new FileRealmStorage({ dataDir: goodDir })
    await good.init('boot-m6-good')
    await mkdir(join(goodDir, 'meta'), { recursive: true })
    await writeFile(
      join(goodDir, 'meta', 'char-epochs.json'),
      JSON.stringify({ schemaVersion: 1, epochs: { Hero: 10, hero: 3, ZeroChar: 0 } }),
      'utf8',
    )
    const goodDb = join(root, 'good.sqlite')
    const report = await migrateFileToSqlite({ dataDir: goodDir, sqlitePath: goodDb })
    expect(report.verified).toBe(true)
    const migrated = trackSqlite(new SqliteRealmStorage({ sqlitePath: goodDb }))
    const watermarks = migrated.characters.listEpochWatermarks()
    expect(watermarks.get('hero')).toBe(10)
    expect(watermarks.has('zerochar')).toBe(false)
    expect(watermarks.size).toBe(1)
  })

  it('R3F-M7: SQLite updateMeta, restoreBackup, and saveD2s fold and persist a higher watermark epoch matching FileRealmStorage', async () => {
    const root = await makeTempDir('d2web-r3f-m7-')
    const fileDir = join(root, 'file')
    const dbPath = join(root, 'realm.sqlite')
    const fileStore = new FileRealmStorage({ dataDir: fileDir })
    await fileStore.init('boot-m7')
    let sqliteStore = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    await sqliteStore.init('boot-m7')

    const d0 = makeMetaAndSave('EpHero', 'EpAcct', 1, 10, 1000)
    const d1 = makeMetaAndSave('EpHero', 'EpAcct', 1, 20, 2000)
    const d2 = makeMetaAndSave('EpHero', 'EpAcct', 1, 30, 4000)
    const initialMeta: RealmCharacterMeta = { ...d0.meta, fencingEpoch: 5 }
    await fileStore.characters.create(initialMeta, d0.d2s)
    await sqliteStore.characters.create(initialMeta, d0.d2s)
    await fileStore.characters.saveD2s('EpHero', d1.d2s, d1.meta.summary, 'manual', 2000)
    await sqliteStore.characters.saveD2s('EpHero', d1.d2s, d1.meta.summary, 'manual', 2000)

    const raiseWatermark = async (epoch: number): Promise<void> => {
      await writeFile(
        join(fileDir, 'meta', 'char-epochs.json'),
        JSON.stringify({ schemaVersion: 1, epochs: { ephero: epoch } }),
        'utf8',
      )
      sqliteStore.close()
      const raw = openNodeSqliteDatabase(dbPath)
      try {
        raw
          .prepare('UPDATE character_epoch_watermarks SET fencing_epoch = ? WHERE char_key = ?')
          .run(epoch, 'ephero')
        raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } finally {
        raw.close()
      }
      sqliteStore = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    }

    await raiseWatermark(10)
    const fileUp = await fileStore.characters.updateMeta({ ...initialMeta, fencingEpoch: 6 })
    const sqlUp = await sqliteStore.characters.updateMeta({ ...initialMeta, fencingEpoch: 6 })
    expect(fileUp.fencingEpoch).toBe(10)
    expect(sqlUp.fencingEpoch).toBe(10)
    expect((await sqliteStore.characters.get('EpHero'))?.meta.fencingEpoch).toBe(10)

    await raiseWatermark(15)
    const fileBackupId = (await fileStore.characters.listBackups('EpHero'))[0]!.versionId
    const sqlBackupId = (await sqliteStore.characters.listBackups('EpHero'))[0]!.versionId
    const fileRb = await fileStore.characters.restoreBackup('EpHero', fileBackupId, 3000)
    const sqlRb = await sqliteStore.characters.restoreBackup('EpHero', sqlBackupId, 3000)
    expect(fileRb.fencingEpoch).toBe(15)
    expect(sqlRb.fencingEpoch).toBe(15)
    expect(sqlRb.meta.fencingEpoch).toBe(15)
    expect((await sqliteStore.characters.get('EpHero'))?.meta.fencingEpoch).toBe(15)

    await raiseWatermark(20)
    await fileStore.characters.saveD2s('EpHero', d2.d2s, d2.meta.summary, 'manual', 4000)
    await sqliteStore.characters.saveD2s('EpHero', d2.d2s, d2.meta.summary, 'manual', 4000)
    expect((await fileStore.characters.get('EpHero'))?.meta.fencingEpoch).toBe(20)
    expect((await sqliteStore.characters.get('EpHero'))?.meta.fencingEpoch).toBe(20)
    sqliteStore.close()
    const reopened = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
    expect((await reopened.characters.get('EpHero'))?.meta.fencingEpoch).toBe(20)
  })

  it('R3F-M8: SqliteCharacterStore.setEpochWatermark ignores non-safe-integer, negative, and zero epochs without inserting rows or throwing ERR_OUT_OF_RANGE', async () => {
    const store = trackSqlite(new SqliteRealmStorage({ sqlitePath: ':memory:' }))
    const invalidEpochs: readonly number[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 10,
      1.9,
      -5,
      0,
    ]
    for (let i = 0; i < invalidEpochs.length; i++) {
      expect(() => store.characters.setEpochWatermark(`bad-${String(i)}`, invalidEpochs[i]!)).not.toThrow()
    }
    expect(() => store.characters.listEpochWatermarks()).not.toThrow()
    expect(store.characters.listEpochWatermarks().size).toBe(0)
    const lock = await store.locks.acquireCharLock('bad-1', {
      accountName: 'Acct',
      state: 'ingame',
      bootId: 'boot-m8',
      lockToken: 'tok-m8',
      acquiredAt: 1000,
    })
    expect(lock.fencingEpoch).toBe(1)
  })

  it('R3F-M9: FileLadderStore.removeEntry trims stored entry names to match SqliteLadderStore', async () => {
    const root = await makeTempDir('d2web-r3f-m9-')
    const fileStore = new FileRealmStorage({ dataDir: join(root, 'file') })
    await fileStore.init('boot-m9')
    const sqliteStore = trackSqlite(new SqliteRealmStorage({ sqlitePath: ':memory:' }))
    const entry: RealmLadderStoredEntry = {
      mode: 'sc_exp',
      name: '  PadHero  ',
      charClass: 1,
      level: 50,
      experience: 500,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 1000,
    }
    await fileStore.ladder.upsertEntry(entry)
    await sqliteStore.ladder.upsertEntry(entry)
    expect(await fileStore.ladder.removeEntry('PadHero')).toBe(1)
    expect(await sqliteStore.ladder.removeEntry('PadHero')).toBe(1)
    expect((await fileStore.ladder.query({ mode: 'sc_exp' })).entries).toEqual([])
    expect((await sqliteStore.ladder.query({ mode: 'sc_exp' })).entries).toEqual([])
  })

  it('R3F-M11: migrate-file-to-sqlite CLI exits 2 on flag-like space-separated values and writes nothing to cwd', async () => {
    const root = await makeTempDir('d2web-r3f-m11-')
    const srcDir = join(root, 'src')
    const runCwd = join(root, 'cwd')
    await mkdir(runCwd)
    const src = new FileRealmStorage({ dataDir: srcDir })
    await src.init('boot-m11')

    const res = await execCmd(
      TSX_BIN,
      [MIGRATE_CLI, '--from-dir', srcDir, '--to-sqlite', '--overwrite'],
      { cwd: runCwd },
    )
    expect(res.code).toBe(2)
    expect(res.stderr).toMatch(/^Usage: migrate-file-to-sqlite\.ts\b/)
    expect(existsSync(join(runCwd, '--overwrite'))).toBe(false)
    expect(await readdir(runCwd)).toEqual([])
  }, 30_000)

  it('R3F-M13: restore-from-litestream.sh exits 2 on whitespace-only target paths and preserves a trailing space on non-blank targets', async () => {
    const root = await makeTempDir('d2web-r3f-m13-')
    const work = join(root, 'work')
    await mkdir(work)
    const realWork = await realpath(work)

    for (const args of [
      ['--dry-run', '--replica', '/tmp/r', '--output', '   '],
      ['--dry-run', '--replica', '/tmp/r', '--output', '\t'],
      ['--dry-run', '--replica', '/tmp/r', '--db', '   '],
    ]) {
      const res = await execCmd(RESTORE_SCRIPT, args, { cwd: work })
      expect(res.code, `args=${JSON.stringify(args)} stdout=${res.stdout}`).toBe(2)
    }
    expect(await readdir(work)).toEqual([])

    const trailingTarget = join(work, 'realm.sqlite ')
    const ok = await execCmd(
      RESTORE_SCRIPT,
      ['--dry-run', '--replica', '/tmp/r', '--output', trailingTarget],
      { cwd: work },
    )
    expect(ok.code, ok.stderr).toBe(0)
    const parsed = JSON.parse(ok.stdout) as { readonly targetDb: string }
    expect(parsed.targetDb).toBe(join(realWork, 'realm.sqlite '))
  })

  it('R3F-M14: restore-from-litestream.sh --verify-only rejects a user_version=1 database missing required tables', async () => {
    const root = await makeTempDir('d2web-r3f-m14-')
    const templateDb = join(root, 'template.sqlite')
    const seed = new SqliteRealmStorage({ sqlitePath: templateDb })
    await seed.init('boot-m14')
    seed.close()

    for (const table of ['server_meta', 'motd_config', 'world_events_state', 'audit_log'] as const) {
      const copyDb = join(root, `missing-${table}.sqlite`)
      copyFileSync(templateDb, copyDb)
      const raw = openNodeSqliteDatabase(copyDb)
      try {
        raw.exec(`DROP TABLE ${table}`)
        raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } finally {
        raw.close()
      }
      const res = await execCmd(RESTORE_SCRIPT, ['--verify-only', '--output', copyDb])
      expect(res.code, `missing table ${table} was accepted: ${res.stdout}`).not.toBe(0)
      expect(res.stderr).toContain(table)
    }
  })

  it('R3F-M17 / R3-M4: file-to-sqlite and verifyOnly normalize a raw on-disk ladder experience of -1 to 4294967295', async () => {
    const root = await makeTempDir('d2web-r3-m4-')
    const srcDir = join(root, 'src')
    const src = new FileRealmStorage({ dataDir: srcDir })
    await src.init('boot-r3-m4')
    await mkdir(join(srcDir, 'ladder'), { recursive: true })
    await writeFile(
      join(srcDir, 'ladder', 'ladder.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          {
            mode: 'sc_exp',
            name: 'NegExpHero',
            charClass: 1,
            level: 99,
            experience: -1,
            hardcore: false,
            dead: false,
            expansion: true,
            ladder: true,
            updatedAt: 1000,
          },
        ],
      }),
      'utf8',
    )

    const outDb = join(root, 'out.sqlite')
    const report = await migrateFileToSqlite({ dataDir: srcDir, sqlitePath: outDb })
    expect(report.verified).toBe(true)
    const verify = await migrateFileToSqlite({ dataDir: srcDir, sqlitePath: outDb, verifyOnly: true })
    expect(verify.verified).toBe(true)

    const migrated = trackSqlite(new SqliteRealmStorage({ sqlitePath: outDb }))
    const all = await migrated.ladder.getAll()
    expect(all).toHaveLength(1)
    expect(all[0]!.name).toBe('NegExpHero')
    expect(all[0]!.experience).toBe(4_294_967_295)
  })

  it.each(['sqlite', 'file'] as const)(
    'CA3R2-1: epoch overflow at Number.MAX_SAFE_INTEGER fails closed with STORAGE_ERROR 500 without corrupting locks, watermarks, or character reads (%s)',
    async (backend) => {
      const MAX_EPOCH = Number.MAX_SAFE_INTEGER
      const root = await makeTempDir(`d2web-ca3r2-1-${backend}-`)
      const fileDir = join(root, 'file')
      const dbPath = join(root, 'realm.sqlite')
      const bootId = 'boot-ca3r2-1'

      const openBackend = async (): Promise<{
        readonly storage: RealmStorage
        readonly init: (id: string) => Promise<void>
        readonly setWatermark: (charName: string, epoch: number) => Promise<void>
        readonly getWatermarks: () => Promise<ReadonlyMap<string, number>>
        readonly close: () => void
      }> => {
        if (backend === 'sqlite') {
          const s = trackSqlite(new SqliteRealmStorage({ sqlitePath: dbPath }))
          return {
            storage: s,
            init: async (id) => {
              await s.init(id)
            },
            setWatermark: async (charName, epoch) => {
              s.characters.setEpochWatermark(charName, epoch)
            },
            getWatermarks: async () => s.characters.listEpochWatermarks(),
            close: () => {
              s.close()
            },
          }
        }
        const f = new FileRealmStorage({ dataDir: fileDir })
        return {
          storage: f,
          init: async (id) => {
            await f.init(id)
          },
          setWatermark: async (charName, epoch) => {
            await f.characters.setEpochWatermark(charName, epoch)
          },
          getWatermarks: async () => await f.characters.getEpochWatermarks(),
          close: () => {},
        }
      }

      const handle = await openBackend()
      await handle.init(bootId)

      // 1. Seed a character at Number.MAX_SAFE_INTEGER - 1.
      const nearMax = makeMetaAndSave('MaxMinusOne', 'OvAcct', 1, 10, 1000)
      await handle.setWatermark('MaxMinusOne', MAX_EPOCH - 1)
      await handle.storage.characters.create(
        { ...nearMax.meta, fencingEpoch: MAX_EPOCH - 1 },
        nearMax.d2s,
      )

      // 2. acquireCharLock succeeds and bumps epoch to Number.MAX_SAFE_INTEGER.
      const acquired = await handle.storage.locks.acquireCharLock('MaxMinusOne', {
        accountName: 'OvAcct',
        state: 'ingame',
        owner: 'game',
        bootId,
        lockToken: 'tok-max-1',
        acquiredAt: 1000,
        nodeId: 'gs-01',
        leaseExpiresAt: 60_000,
      })
      expect(acquired.fencingEpoch).toBe(MAX_EPOCH)

      // 3. transitionCharLock to admin_maintenance overflows and fails closed; existing lock stays intact.
      const transitionErr = await handle.storage.locks
        .transitionCharLock('MaxMinusOne', 'tok-max-1', {
          state: 'admin_maintenance',
          owner: 'admin_maintenance',
          lockToken: 'tok-admin-1',
        })
        .then(
          () => null,
          (err: unknown) => err,
        )
      expect(transitionErr).toBeInstanceOf(RealmDomainError)
      expect(transitionErr).toMatchObject({
        code: 'STORAGE_ERROR',
        httpStatus: 500,
      })
      expect((transitionErr as Error).message).toMatch(/overflow/i)

      const existingLock = await handle.storage.locks.getCharLock('MaxMinusOne')
      expect(existingLock).toMatchObject({
        state: 'ingame',
        owner: 'game',
        lockToken: 'tok-max-1',
        fencingEpoch: MAX_EPOCH,
        nodeId: 'gs-01',
        leaseExpiresAt: 60_000,
      })

      // 4. Second character already at Number.MAX_SAFE_INTEGER (unlocked): acquireCharLock fails closed.
      const atMax = makeMetaAndSave('MaxHero', 'OvAcct', 1, 20, 2000)
      await handle.setWatermark('MaxHero', MAX_EPOCH)
      await handle.storage.characters.create({ ...atMax.meta, fencingEpoch: MAX_EPOCH }, atMax.d2s)

      const acquireErr = await handle.storage.locks
        .acquireCharLock('MaxHero', {
          accountName: 'OvAcct',
          state: 'ingame',
          owner: 'game',
          bootId,
          lockToken: 'tok-max-2',
          acquiredAt: 2000,
        })
        .then(
          () => null,
          (err: unknown) => err,
        )
      expect(acquireErr).toBeInstanceOf(RealmDomainError)
      expect(acquireErr).toMatchObject({
        code: 'STORAGE_ERROR',
        httpStatus: 500,
      })
      expect((acquireErr as Error).message).toMatch(/overflow/i)
      expect(await handle.storage.locks.getCharLock('MaxHero')).toBeNull()

      if (backend === 'file') {
        const lockFiles = existsSync(join(fileDir, 'locks'))
          ? await readdir(join(fileDir, 'locks'))
          : []
        expect(lockFiles.filter((n) => n.toLowerCase().includes('maxhero'))).toEqual([])
        expect(lockFiles.filter((n) => n.includes('.tmp'))).toEqual([])
      }

      // Close & reopen fresh storage instance: reads & watermarks remain valid at MAX_SAFE_INTEGER.
      handle.close()
      const reopened = await openBackend()
      expect((await reopened.storage.characters.get('MaxMinusOne'))?.meta.fencingEpoch).toBe(
        MAX_EPOCH,
      )
      expect((await reopened.storage.characters.get('MaxHero'))?.meta.fencingEpoch).toBe(MAX_EPOCH)
      const watermarks = await reopened.getWatermarks()
      expect(watermarks.get('maxminusone')).toBe(MAX_EPOCH)
      expect(watermarks.get('maxhero')).toBe(MAX_EPOCH)
      expect((await reopened.storage.locks.getCharLock('MaxMinusOne'))?.state).toBe('ingame')
      expect(await reopened.storage.locks.getCharLock('MaxHero')).toBeNull()
    },
  )
})
