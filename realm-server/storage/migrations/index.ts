/**
 * Versioned SQLite schema migration runner (`PRAGMA user_version`) for `SqliteRealmStorage`
 * (`realm-server/storage/migrations/index.ts`, Issue #2212).
 *
 * Fails closed (`RangeError`) when encountering a database with `user_version` higher than
 * `CURRENT_SQLITE_SCHEMA_VERSION` so older binaries never corrupt a newer schema.
 *
 * Strictly erasable TypeScript; Boundary Rule 13 compliant.
 */

import type { DatabaseSync } from 'node:sqlite'
import {
  MIGRATION_V001_NAME,
  MIGRATION_V001_VERSION,
  applyMigrationV001,
} from './v001-initial.ts'

export const CURRENT_SQLITE_SCHEMA_VERSION = 1

export interface SqliteMigration {
  readonly version: number
  readonly name: string
  readonly up: (db: DatabaseSync) => void
}

export interface RunSqliteMigrationsResult {
  readonly previousVersion: number
  readonly currentVersion: number
  readonly appliedVersions: readonly number[]
}

export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
  {
    version: MIGRATION_V001_VERSION,
    name: MIGRATION_V001_NAME,
    up: applyMigrationV001,
  },
]

/** Reads `PRAGMA user_version` as a non-negative integer. */
export function getSqliteUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get()
  const raw = row !== undefined ? row.user_version : 0
  const ver = typeof raw === 'bigint' ? Number(raw) : typeof raw === 'number' ? raw : 0
  if (!Number.isSafeInteger(ver) || ver < 0) {
    throw new RangeError(`Invalid SQLite PRAGMA user_version: ${String(raw)}`)
  }
  return ver
}

/**
 * Applies all pending SQLite migrations sequentially inside `BEGIN IMMEDIATE ... COMMIT`
 * transactions and updates `PRAGMA user_version`.
 * Throws `RangeError` (fail-closed) if the database's `user_version` exceeds
 * `CURRENT_SQLITE_SCHEMA_VERSION`.
 */
export function runSqliteMigrations(db: DatabaseSync): RunSqliteMigrationsResult {
  const previousVersion = getSqliteUserVersion(db)
  if (previousVersion > CURRENT_SQLITE_SCHEMA_VERSION) {
    throw new RangeError(
      `SQLite database schema version (${previousVersion}) is newer than supported version (${CURRENT_SQLITE_SCHEMA_VERSION}); refusing downgrade`,
    )
  }

  const appliedVersions: number[] = []
  let currentVersion = previousVersion

  for (let i = 0; i < SQLITE_MIGRATIONS.length; i++) {
    const migration = SQLITE_MIGRATIONS[i]!
    if (migration.version <= currentVersion) continue
    if (!Number.isSafeInteger(migration.version) || migration.version < 1) {
      throw new RangeError(`Invalid migration version: ${migration.version}`)
    }

    const nested = db.isTransaction
    const spName = `sp_mig_v${migration.version}`
    if (nested) {
      db.exec(`SAVEPOINT ${spName}`)
    } else {
      db.exec('BEGIN IMMEDIATE')
    }
    try {
      const latestVersion = getSqliteUserVersion(db)
      if (latestVersion > CURRENT_SQLITE_SCHEMA_VERSION) {
        throw new RangeError(
          `SQLite database schema version (${latestVersion}) is newer than supported version (${CURRENT_SQLITE_SCHEMA_VERSION}); refusing downgrade`,
        )
      }
      if (latestVersion >= migration.version) {
        if (nested) {
          db.exec(`RELEASE SAVEPOINT ${spName}`)
        } else {
          db.exec('COMMIT')
        }
        currentVersion = latestVersion
        continue
      }
      migration.up(db)
      db.exec(`PRAGMA user_version = ${migration.version}`)
      if (nested) {
        db.exec(`RELEASE SAVEPOINT ${spName}`)
      } else {
        db.exec('COMMIT')
      }
      currentVersion = migration.version
      appliedVersions.push(migration.version)
    } catch (err) {
      try {
        if (nested) {
          db.exec(`ROLLBACK TO SAVEPOINT ${spName}`)
          db.exec(`RELEASE SAVEPOINT ${spName}`)
        } else if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
      } catch {
        // Preserve original migration failure.
      }
      throw err
    }
  }

  return { previousVersion, currentVersion, appliedVersions }
}

export {
  MIGRATION_V001_NAME,
  MIGRATION_V001_SQL,
  MIGRATION_V001_VERSION,
  applyMigrationV001,
} from './v001-initial.ts'
