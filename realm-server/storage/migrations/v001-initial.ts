/**
 * Initial SQLite WAL schema migration (`v001-initial`, `PRAGMA user_version = 1`) for
 * `SqliteRealmStorage` (`realm-server/storage/migrations/v001-initial.ts`, Issue #2212).
 *
 * Strictly erasable TypeScript; Boundary Rule 13 compliant (`node:sqlite` only).
 */

import type { DatabaseSync } from 'node:sqlite'

export const MIGRATION_V001_VERSION = 1
export const MIGRATION_V001_NAME = 'v001-initial'

export const MIGRATION_V001_SQL = `
CREATE TABLE IF NOT EXISTS server_meta (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  account_key TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  password_scheme TEXT NOT NULL,
  password_hash_json TEXT NOT NULL,
  banned INTEGER NOT NULL DEFAULT 0,
  ban_reason TEXT,
  legacy_user_id INTEGER,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  password_upgraded_at INTEGER,
  flags INTEGER,
  role TEXT
);
CREATE INDEX IF NOT EXISTS idx_accounts_created_at
  ON accounts(created_at);

CREATE TABLE IF NOT EXISTS characters (
  char_key TEXT PRIMARY KEY,
  char_name TEXT NOT NULL,
  account_key TEXT NOT NULL,
  account_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  selected_at INTEGER,
  player_info_lo INTEGER NOT NULL,
  player_info_hi INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  d2s_bytes BLOB NOT NULL,
  d2s_sha256 TEXT NOT NULL,
  fencing_epoch INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_characters_account_updated
  ON characters(account_key, updated_at DESC, char_key ASC);

CREATE TABLE IF NOT EXISTS character_backups (
  char_key TEXT NOT NULL,
  version_id TEXT NOT NULL,
  char_name TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  reason TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  d2s_bytes BLOB NOT NULL,
  d2s_sha256 TEXT NOT NULL,
  PRIMARY KEY (char_key, version_id),
  FOREIGN KEY (char_key) REFERENCES characters(char_key) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_char_backups_order
  ON character_backups(char_key, timestamp_ms DESC, seq DESC, version_id DESC);

CREATE TABLE IF NOT EXISTS character_locks (
  char_key TEXT PRIMARY KEY,
  char_name TEXT NOT NULL,
  account_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'ingame', 'admin_maintenance')),
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('game', 'admin_maintenance')),
  boot_id TEXT NOT NULL,
  lock_token TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  game_id INTEGER,
  worker_id INTEGER,
  node_id TEXT,
  fencing_epoch INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  lease_expires_at INTEGER,
  pending_admin_hold INTEGER NOT NULL DEFAULT 0,
  admin_hold_token TEXT
);
CREATE INDEX IF NOT EXISTS idx_char_locks_node
  ON character_locks(node_id);
CREATE INDEX IF NOT EXISTS idx_char_locks_boot
  ON character_locks(boot_id);
CREATE INDEX IF NOT EXISTS idx_char_locks_lease
  ON character_locks(lease_expires_at);

CREATE TABLE IF NOT EXISTS character_epoch_watermarks (
  char_key TEXT PRIMARY KEY,
  fencing_epoch INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  account_key TEXT NOT NULL,
  account_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  selected_char_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_account
  ON sessions(account_key);
CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS ladder_entries (
  mode TEXT NOT NULL CHECK (mode IN ('sc_exp', 'hc_exp', 'sc_classic', 'hc_classic')),
  char_key TEXT NOT NULL,
  name TEXT NOT NULL,
  char_class INTEGER NOT NULL,
  level INTEGER NOT NULL,
  experience INTEGER NOT NULL,
  hardcore INTEGER NOT NULL,
  dead INTEGER NOT NULL,
  expansion INTEGER NOT NULL,
  ladder INTEGER NOT NULL,
  progression INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (mode, char_key)
);
CREATE INDEX IF NOT EXISTS idx_ladder_rank
  ON ladder_entries(mode, level DESC, experience DESC, updated_at ASC, char_key ASC);
CREATE INDEX IF NOT EXISTS idx_ladder_mode_class_rank
  ON ladder_entries(mode, char_class, level DESC, experience DESC, updated_at ASC, char_key ASC);

CREATE TABLE IF NOT EXISTS social_records (
  account_key TEXT PRIMARY KEY,
  account_name TEXT NOT NULL,
  friends_json TEXT NOT NULL,
  squelched_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS motd_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS world_events_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL,
  scope TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  buckets_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  role TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  params_json TEXT NOT NULL,
  ok INTEGER NOT NULL,
  status_code INTEGER NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_ts
  ON audit_log(ts DESC);
`

export function applyMigrationV001(db: DatabaseSync): void {
  db.exec(MIGRATION_V001_SQL)
}
