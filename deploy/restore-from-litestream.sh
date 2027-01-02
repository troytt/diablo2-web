#!/usr/bin/env bash
# Disaster-recovery restore & verification script for Diablo II 1.13c Closed-Realm
# Server SQLite WAL databases replicated by Litestream.
#
# Safety & fencing invariants:
# - Path rule (same order as the server's SQLite path rule), applied BEFORE any
#   file deletion, copy, or restore:
#     1. Resolve the supplied target path.
#     2. Reject the target DB, its -wal, and its -shm when one exists and is a
#        symlink or not a regular file. These are the only symlink rejections.
#     3. Canonicalize the parent directory: deepest existing ancestor through
#        realpath, missing tail re-appended. An existing ancestor that is not a
#        directory is rejected. A directory that is, or sits under, a symlink
#        (including the immediate parent) is resolved, never rejected.
#     4. mkdir, staging, and the final mv use only the canonical path.
#     5. After mkdir, the parent's realpath must still equal the canonical
#        parent, and step 2 is repeated on the canonical paths.
# - Uses Node 24 built-in `node:sqlite` (`process.getBuiltinModule('node:sqlite')`)
#   with ZERO dependency on external `sqlite3` CLI binaries.
# - `--verify-only` is strictly read-only (`{ readOnly: true }`), never writes
#   to the target DB or directory (copies DB + -wal via `cp -P` into a private
#   0700 `mktemp -d` directory, removed on exit, when `-wal` is present), and
#   verifies `PRAGMA integrity_check === 'ok'`, `PRAGMA user_version` equal to
#   the schema version this script is pinned to (older and newer schemas are
#   both rejected), and EVERY character & backup `.d2s` blob (magic 0xAA55AA55,
#   version 96, header fileSize, rotating checksum, SHA-256).
#   It is meant for a stopped or freshly restored database. The DB + -wal copy
#   is not atomic, so on a database that is being written it can report
#   corruption that is not there; the report then carries `walPresent: true`
#   and a `warning`.
# - Restore and `--prepare-existing` modes stage atomically, run full integrity +
#   `.d2s` verification (failing closed without touching an existing target DB),
#   and inside `BEGIN IMMEDIATE ... COMMIT`:
#     1. Upsert all `character_locks` and `characters` rows into
#        `character_epoch_watermarks` using MAX(existing, row.fencing_epoch).
#     2. Bump `fencing_epoch` by +<epoch-bump> (default 1000) across ALL rows in
#        `character_epoch_watermarks` and synchronize `characters.fencing_epoch`
#        (preventing RPO-window zombie epoch collisions from partitioned Game Nodes).
#     3. Delete stale rows from `character_locks`.
#   Then run `PRAGMA wal_checkpoint(TRUNCATE)`, `chmod 0600`, remove stale target
#   `-wal`/`-shm` (after symlink re-check), atomically `mv` into place, and emit
#   a structured JSON readiness report.

set -euo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: restore-from-litestream.sh [OPTIONS]

Restore, verify, and fencing-prepare a SQLite WAL database for the Diablo II
1.13c Closed-Realm Server Control Plane (Litestream PITR disaster recovery).

Options:
  --output <path>           Target SQLite database path on disk
  --db <path>               Alias for --output (also sets default --db-path when
                            --db-path is omitted)
  --db-path <path>          Source DB path inside litestream.yml
                            (default: /srv/d2-realm/data/realm.sqlite)
  --config <path>           Litestream YAML config path
                            (env: LITESTREAM_CONFIG, default: /etc/d2-realm/litestream.yml)
  --replica <url-or-path>   Direct Litestream replica URL or local file-replica path
                            (mutually exclusive with explicit --config)
  --timestamp <RFC3339>     Point-in-time recovery (PITR) timestamp (e.g.
                            2026-12-23T04:00:00Z)
  --epoch-bump <int>        Global fencing_epoch stride added to all characters and
                            watermarks on restore/prepare (1..1000000, default: 1000)
  --litestream-bin <path>   Path or binary name for litestream CLI
                            (env: LITESTREAM_BIN, default: litestream)
  --verify-only             Strictly read-only integrity + .d2s checksum/SHA-256
                            audit of target DB (zero writes or mutations). For a
                            stopped or freshly restored database: if a -wal file
                            is present the report carries "walPresent": true and
                            a "warning", and the check should be repeated with
                            the service stopped
  --prepare-existing        Verify, bump fencing_epoch, and clear stale locks on an
                            already-restored offline SQLite DB without invoking
                            litestream restore
  --force                   Allow overwriting an existing --output/--db file during
                            litestream restore
  --dry-run                 Validate arguments and path safety and print planned
                            JSON actions without modifying disk or invoking litestream
  -h, --help                Show this help text and exit 0
EOF
}

die_usage() {
  printf 'Error: %s\n' "$1" >&2
  printf 'Run with --help for usage.\n' >&2
  exit 2
}

die_err() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

reject_leading_dash_value() {
  local flag="$1"
  local val="$2"
  [[ -n "$val" ]] || die_usage "${flag} requires a non-empty value"
  [[ "$val" != -* ]] || die_usage "Invalid value for ${flag} (must not start with '-'): '${val}'"
}

CONFIG_PATH="${LITESTREAM_CONFIG:-/etc/d2-realm/litestream.yml}"
CONFIG_EXPLICIT=0
REPLICA_URL=""
DB_PATH_IN_CONFIG=""
OUTPUT_PATH=""
OUTPUT_SET=0
DB_ALIAS_PATH=""
DB_SET=0
TIMESTAMP=""
EPOCH_BUMP="1000"
LITESTREAM_BIN="${LITESTREAM_BIN:-litestream}"
VERIFY_ONLY=0
PREPARE_EXISTING=0
FORCE=0
DRY_RUN=0

while (($# > 0)); do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --config=*)
      CONFIG_PATH="${1#--config=}"
      reject_leading_dash_value "--config" "$CONFIG_PATH"
      CONFIG_EXPLICIT=1
      shift
      ;;
    --config)
      (($# >= 2)) || die_usage "Missing value for --config"
      CONFIG_PATH="$2"
      reject_leading_dash_value "--config" "$CONFIG_PATH"
      CONFIG_EXPLICIT=1
      shift 2
      ;;
    --replica=*)
      REPLICA_URL="${1#--replica=}"
      reject_leading_dash_value "--replica" "$REPLICA_URL"
      shift
      ;;
    --replica)
      (($# >= 2)) || die_usage "Missing value for --replica"
      REPLICA_URL="$2"
      reject_leading_dash_value "--replica" "$REPLICA_URL"
      shift 2
      ;;
    --db-path=*)
      DB_PATH_IN_CONFIG="${1#--db-path=}"
      reject_leading_dash_value "--db-path" "$DB_PATH_IN_CONFIG"
      shift
      ;;
    --db-path)
      (($# >= 2)) || die_usage "Missing value for --db-path"
      DB_PATH_IN_CONFIG="$2"
      reject_leading_dash_value "--db-path" "$DB_PATH_IN_CONFIG"
      shift 2
      ;;
    --output=*)
      (( OUTPUT_SET == 0 )) || die_usage "Duplicate --output option"
      OUTPUT_PATH="${1#--output=}"
      reject_leading_dash_value "--output" "$OUTPUT_PATH"
      OUTPUT_SET=1
      shift
      ;;
    --output)
      (($# >= 2)) || die_usage "Missing value for --output"
      (( OUTPUT_SET == 0 )) || die_usage "Duplicate --output option"
      OUTPUT_PATH="$2"
      reject_leading_dash_value "--output" "$OUTPUT_PATH"
      OUTPUT_SET=1
      shift 2
      ;;
    --db=*)
      (( DB_SET == 0 )) || die_usage "Duplicate --db option"
      DB_ALIAS_PATH="${1#--db=}"
      reject_leading_dash_value "--db" "$DB_ALIAS_PATH"
      DB_SET=1
      shift
      ;;
    --db)
      (($# >= 2)) || die_usage "Missing value for --db"
      (( DB_SET == 0 )) || die_usage "Duplicate --db option"
      DB_ALIAS_PATH="$2"
      reject_leading_dash_value "--db" "$DB_ALIAS_PATH"
      DB_SET=1
      shift 2
      ;;
    --timestamp=*)
      TIMESTAMP="${1#--timestamp=}"
      reject_leading_dash_value "--timestamp" "$TIMESTAMP"
      shift
      ;;
    --timestamp)
      (($# >= 2)) || die_usage "Missing value for --timestamp"
      TIMESTAMP="$2"
      reject_leading_dash_value "--timestamp" "$TIMESTAMP"
      shift 2
      ;;
    --epoch-bump=*)
      EPOCH_BUMP="${1#--epoch-bump=}"
      shift
      ;;
    --epoch-bump)
      (($# >= 2)) || die_usage "Missing value for --epoch-bump"
      EPOCH_BUMP="$2"
      shift 2
      ;;
    --litestream-bin=*)
      LITESTREAM_BIN="${1#--litestream-bin=}"
      reject_leading_dash_value "--litestream-bin" "$LITESTREAM_BIN"
      shift
      ;;
    --litestream-bin)
      (($# >= 2)) || die_usage "Missing value for --litestream-bin"
      LITESTREAM_BIN="$2"
      reject_leading_dash_value "--litestream-bin" "$LITESTREAM_BIN"
      shift 2
      ;;
    --verify-only)
      VERIFY_ONLY=1
      shift
      ;;
    --prepare-existing)
      PREPARE_EXISTING=1
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --)
      shift
      (($# == 0)) || die_usage "Unexpected positional argument: $1"
      ;;
    -*)
      die_usage "Unknown option: $1"
      ;;
    *)
      die_usage "Unexpected positional argument: $1"
      ;;
  esac
done

if (( VERIFY_ONLY == 1 && PREPARE_EXISTING == 1 )); then
  die_usage "--verify-only and --prepare-existing are mutually exclusive"
fi
if (( CONFIG_EXPLICIT == 1 )) && [[ -n "$REPLICA_URL" ]]; then
  die_usage "--config and --replica are mutually exclusive"
fi
if (( OUTPUT_SET == 1 && DB_SET == 1 )); then
  die_usage "Conflicting options: --output and --db cannot both be specified"
fi
if [[ -z "$REPLICA_URL" ]]; then
  reject_leading_dash_value "--config" "$CONFIG_PATH"
fi

# Resolve target output path and source DB path in litestream.yml.
TARGET_DB="$OUTPUT_PATH"
if [[ -z "$TARGET_DB" && -n "$DB_ALIAS_PATH" ]]; then
  TARGET_DB="$DB_ALIAS_PATH"
fi
[[ -n "$TARGET_DB" ]] || die_usage "Target database path is required (--output <path> or --db <path>)"

SOURCE_DB_PATH="$DB_PATH_IN_CONFIG"
if [[ -z "$SOURCE_DB_PATH" ]]; then
  if [[ -n "$DB_ALIAS_PATH" && -z "$OUTPUT_PATH" ]]; then
    SOURCE_DB_PATH="$DB_ALIAS_PATH"
  else
    SOURCE_DB_PATH="/srv/d2-realm/data/realm.sqlite"
  fi
fi

# Validate --epoch-bump safely (guards against 64-bit bash arithmetic wrap-around).
MAX_EPOCH_BUMP=1000000
[[ "$EPOCH_BUMP" =~ ^[0-9]+$ ]] || die_usage "--epoch-bump must be an integer in [1, ${MAX_EPOCH_BUMP}] (got '${EPOCH_BUMP}')"
EPOCH_STRIPPED="${EPOCH_BUMP#"${EPOCH_BUMP%%[!0]*}"}"
[[ -n "$EPOCH_STRIPPED" ]] || EPOCH_STRIPPED="0"
if (( ${#EPOCH_STRIPPED} > 7 )); then
  die_usage "--epoch-bump exceeds maximum allowed value ${MAX_EPOCH_BUMP} (got '${EPOCH_BUMP}')"
fi
EPOCH_BUMP_VAL=$((10#$EPOCH_STRIPPED))
if (( EPOCH_BUMP_VAL < 1 || EPOCH_BUMP_VAL > MAX_EPOCH_BUMP )); then
  die_usage "--epoch-bump must be in [1, ${MAX_EPOCH_BUMP}] (got '${EPOCH_BUMP}')"
fi

# Validate optional RFC 3339 --timestamp.
if [[ -n "$TIMESTAMP" ]]; then
  RFC3339_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt ][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?([Zz]|[+-][0-9]{2}:[0-9]{2})$'
  [[ "$TIMESTAMP" =~ $RFC3339_RE ]] || die_usage "--timestamp must be valid RFC 3339 (got '${TIMESTAMP}')"
fi

reject_leading_dash_value "--litestream-bin" "$LITESTREAM_BIN"

command -v node >/dev/null 2>&1 || die_err "Node.js (>= 22.5 with built-in node:sqlite) is required"

MODE="restore"
if (( VERIFY_ONLY == 1 )); then
  MODE="verify-only"
elif (( PREPARE_EXISTING == 1 )); then
  MODE="prepare-existing"
fi

VERIFY_DIR=""
STAGING_DIR=""
cleanup() {
  if [[ -n "$VERIFY_DIR" ]]; then
    rm -rf -- "$VERIFY_DIR" 2>/dev/null || true
  fi
  if [[ -n "$STAGING_DIR" ]]; then
    rm -rf -- "$STAGING_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# Pre-flight path check via Node (path rule steps 1-3, see the header). Prints the
# canonical target path, the canonical parent directory, and whether that parent
# exists. Everything after this uses the canonical paths only.
run_preflight_path_check() {
  D2R_TARGET_DB="$TARGET_DB" \
  D2R_MODE="$MODE" \
  D2R_FORCE="$FORCE" \
  node - <<'NODE_EOF'
const fs = require('node:fs');
const path = require('node:path');

function fail(code, msg) {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(code);
}

const rawTarget = process.env.D2R_TARGET_DB || '';
const mode = process.env.D2R_MODE || 'restore';
const force = process.env.D2R_FORCE === '1';

if (rawTarget.trim().length === 0 || rawTarget.includes('\0') || rawTarget.includes('\n')) {
  fail(2, 'Target SQLite path must be non-empty (not whitespace-only) and contain no NUL or newline characters');
}

// Step 1: resolve the supplied path lexically.
const absTarget = path.resolve(rawTarget);
const suppliedParent = path.dirname(absTarget);
const baseName = path.basename(absTarget);
if (baseName.length === 0 || absTarget === suppliedParent) {
  fail(2, `Target SQLite path must name a file: ${absTarget}`);
}

function checkNoSymlinkRegularIfExists(filePath, label) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    // ENOTDIR: an ancestor is not a directory; step 3 reports which one.
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
    fail(1, `Unable to inspect ${label} (${filePath}): ${err && err.message ? err.message : String(err)}`);
  }
  if (st.isSymbolicLink()) {
    fail(1, `Symlink rejected for ${label}: ${filePath}`);
  }
  if (!st.isFile()) {
    fail(1, `Non-regular file rejected for ${label}: ${filePath}`);
  }
  return true;
}

function checkArtefacts(dbPath) {
  const exists = checkNoSymlinkRegularIfExists(dbPath, 'target SQLite database');
  checkNoSymlinkRegularIfExists(`${dbPath}-wal`, 'SQLite WAL sidecar');
  checkNoSymlinkRegularIfExists(`${dbPath}-shm`, 'SQLite SHM sidecar');
  return exists;
}

// Step 2: lstat the three artefacts as supplied, before any realpath. These are the
// only symlink rejections.
checkArtefacts(absTarget);

// Step 3: canonicalize the parent directory. Walk up to the deepest existing
// ancestor, require it to be a directory (a symlink to a directory is resolved, not
// rejected), take its realpath, and re-append the missing tail.
function canonicalizeDir(dirPath) {
  const missingTail = [];
  let cur = dirPath;
  while (true) {
    let st = null;
    try {
      st = fs.statSync(cur);
    } catch (err) {
      const code = err && err.code;
      if (code === 'ENOTDIR') {
        fail(1, `Ancestor path is not a directory: ${path.dirname(cur)}`);
      }
      if (code !== 'ENOENT') {
        fail(1, `Unable to inspect ancestor directory (${cur}): ${err && err.message ? err.message : String(err)}`);
      }
      // ENOENT: either nothing is here, or a dangling symlink is. The latter cannot
      // be canonicalized and mkdir would not be able to create through it.
      let lst = null;
      try {
        lst = fs.lstatSync(cur);
      } catch (lerr) {
        const lcode = lerr && lerr.code;
        if (lcode === 'ENOTDIR') {
          fail(1, `Ancestor path is not a directory: ${path.dirname(cur)}`);
        }
        if (lcode !== 'ENOENT') {
          fail(1, `Unable to inspect ancestor directory (${cur}): ${lerr && lerr.message ? lerr.message : String(lerr)}`);
        }
      }
      if (lst !== null) {
        fail(1, `Ancestor path is not a directory (dangling symlink): ${cur}`);
      }
    }
    if (st !== null) {
      if (!st.isDirectory()) {
        fail(1, `Ancestor path is not a directory: ${cur}`);
      }
      let real;
      try {
        real = fs.realpathSync(cur);
      } catch (err) {
        fail(1, `Unable to resolve ancestor directory (${cur}): ${err && err.message ? err.message : String(err)}`);
      }
      return { canonical: path.join(real, ...missingTail), exists: missingTail.length === 0 };
    }
    const next = path.dirname(cur);
    if (next === cur) {
      fail(1, `Unable to resolve any existing ancestor directory for: ${dirPath}`);
    }
    missingTail.unshift(path.basename(cur));
    cur = next;
  }
}

const { canonical: parentDir, exists: parentExists } = canonicalizeDir(suppliedParent);
const canonicalTarget = path.join(parentDir, baseName);
if (canonicalTarget.includes('\n')) {
  fail(2, 'Resolved target SQLite path must not contain newline characters');
}

// The canonical path can differ from the supplied one (symlinked directory), so the
// artefact check is repeated there. From here on only the canonical path is used.
const targetExists = checkArtefacts(canonicalTarget);

if (mode === 'verify-only' || mode === 'prepare-existing') {
  if (!targetExists) {
    fail(1, `Target SQLite database does not exist for --${mode}: ${canonicalTarget}`);
  }
} else if (mode === 'restore') {
  if (targetExists && !force) {
    fail(1, `Target SQLite database already exists: ${canonicalTarget} (pass --force to overwrite)`);
  }
}

process.stdout.write(`${canonicalTarget}\n${parentDir}\n${parentExists ? '1' : '0'}\n`);
NODE_EOF
}

PREFLIGHT_OUT="$(run_preflight_path_check)"
{
  IFS= read -r ABS_TARGET_DB
  IFS= read -r TARGET_PARENT_DIR
  IFS= read -r PARENT_EXISTS
} <<< "$PREFLIGHT_OUT"

# Build planned Litestream restore argv (used in both --dry-run and restore mode).
build_litestream_args() {
  LITESTREAM_ARGS=(restore -if-replica-exists)
  if [[ -z "$REPLICA_URL" ]]; then
    LITESTREAM_ARGS+=(-config "$CONFIG_PATH")
  fi
  if [[ -n "$TIMESTAMP" ]]; then
    LITESTREAM_ARGS+=(-timestamp "$TIMESTAMP")
  fi
  LITESTREAM_ARGS+=(-o "$1")
  if [[ -n "$REPLICA_URL" ]]; then
    LITESTREAM_ARGS+=("$REPLICA_URL")
  else
    LITESTREAM_ARGS+=("$SOURCE_DB_PATH")
  fi
}

if (( DRY_RUN == 1 )); then
  D2R_MODE="$MODE" \
  D2R_TARGET_DB="$ABS_TARGET_DB" \
  D2R_SOURCE_DB="$SOURCE_DB_PATH" \
  D2R_CONFIG="$CONFIG_PATH" \
  D2R_REPLICA="$REPLICA_URL" \
  D2R_TIMESTAMP="$TIMESTAMP" \
  D2R_LITESTREAM_BIN="$LITESTREAM_BIN" \
  D2R_EPOCH_BUMP="$EPOCH_BUMP_VAL" \
  D2R_FORCE="$FORCE" \
  node - <<'NODE_EOF'
const path = require('node:path');
const mode = process.env.D2R_MODE;
const targetDb = process.env.D2R_TARGET_DB;
const sourceDb = process.env.D2R_SOURCE_DB;
const config = process.env.D2R_CONFIG;
const replica = process.env.D2R_REPLICA;
const timestamp = process.env.D2R_TIMESTAMP;
const litestreamBin = process.env.D2R_LITESTREAM_BIN;
const epochStride = Number.parseInt(process.env.D2R_EPOCH_BUMP || '1000', 10);
const force = process.env.D2R_FORCE === '1';

const plannedCommand = [];
if (mode === 'restore') {
  plannedCommand.push(litestreamBin, 'restore', '-if-replica-exists');
  if (!replica) plannedCommand.push('-config', config);
  if (timestamp) plannedCommand.push('-timestamp', timestamp);
  plannedCommand.push('-o', `${path.dirname(targetDb)}/.restore.<tmp>/realm.sqlite`, replica || sourceDb);
}

const report = {
  dryRun: true,
  mode,
  targetDb,
  source: replica ? { replica } : { config, dbPath: sourceDb },
  ...(timestamp ? { timestamp } : {}),
  force,
  epochStride: mode === 'verify-only' ? 0 : epochStride,
  plannedCommand,
  actions:
    mode === 'verify-only'
      ? ['open-read-only', 'pragma-integrity-check', 'verify-all-d2s-and-sha256']
      : mode === 'prepare-existing'
        ? [
            'stage-copy-existing',
            'pragma-integrity-check',
            'verify-all-d2s-and-sha256',
            `bump-fencing-epoch-plus-${epochStride}`,
            'delete-stale-character-locks',
            'pragma-wal-checkpoint-truncate',
            'atomic-replace-0600',
          ]
        : [
            'litestream-restore-to-staging',
            'pragma-integrity-check',
            'verify-all-d2s-and-sha256',
            `bump-fencing-epoch-plus-${epochStride}`,
            'delete-stale-character-locks',
            'pragma-wal-checkpoint-truncate',
            'atomic-replace-0600',
          ],
  ready: false,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
NODE_EOF
  exit 0
fi

# Embedded Node 24 `node:sqlite` verifier + RPO-safe fencing epoch bumper.
run_node_sqlite_verify_and_prepare() {
  local db_file="$1"
  local read_only="$2"
  D2R_DB_FILE="$db_file" \
  D2R_TARGET_DB="$ABS_TARGET_DB" \
  D2R_MODE="$MODE" \
  D2R_READ_ONLY="$read_only" \
  D2R_EPOCH_BUMP="$EPOCH_BUMP_VAL" \
  D2R_TIMESTAMP="$TIMESTAMP" \
  D2R_WAL_PRESENT="${3:-0}" \
  node - <<'NODE_EOF'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function fail(msg) {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(1);
}

const sqliteMod = typeof process.getBuiltinModule === 'function'
  ? process.getBuiltinModule('node:sqlite')
  : undefined;
if (!sqliteMod || typeof sqliteMod.DatabaseSync !== 'function') {
  fail('Node built-in module "node:sqlite" is unavailable (requires Node >= 22.5)');
}
const { DatabaseSync } = sqliteMod;

const dbFile = process.env.D2R_DB_FILE || '';
const targetDb = process.env.D2R_TARGET_DB || dbFile;
const mode = process.env.D2R_MODE || 'restore';
const readOnly = process.env.D2R_READ_ONLY === '1';
const epochStride = Number.parseInt(process.env.D2R_EPOCH_BUMP || '1000', 10);
const timestamp = process.env.D2R_TIMESTAMP || '';
const walPresent = process.env.D2R_WAL_PRESENT === '1';

// Must equal CURRENT_SQLITE_SCHEMA_VERSION in realm-server/storage/migrations/index.ts.
// Bump both together when a migration is added.
const CURRENT_SQLITE_SCHEMA_VERSION = 1;

const D2S_MAGIC = 0xaa55aa55;
const D2S_VERSION = 96;
const D2S_MIN_BYTES = 765;
const D2S_MAX_BYTES = 32768;

const REQUIRED_TABLES = [
  'server_meta',
  'accounts',
  'characters',
  'character_backups',
  'character_locks',
  'character_epoch_watermarks',
  'sessions',
  'ladder_entries',
  'social_records',
  'motd_config',
  'world_events_state',
  'audit_log',
];

function verifyD2sBlob(bytes, expectedSha256, label) {
  if (!(bytes instanceof Uint8Array)) {
    fail(`Corrupt .d2s BLOB (not Uint8Array) for ${label}`);
  }
  const len = bytes.byteLength;
  if (len < D2S_MIN_BYTES || len > D2S_MAX_BYTES) {
    fail(`Invalid .d2s size (${len} bytes, expected ${D2S_MIN_BYTES}..${D2S_MAX_BYTES}) for ${label}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  const magic = view.getUint32(0, true);
  if (magic !== D2S_MAGIC) {
    fail(`Invalid .d2s magic 0x${magic.toString(16)} (expected 0xaa55aa55) for ${label}`);
  }
  const version = view.getUint32(4, true);
  if (version !== D2S_VERSION) {
    fail(`Invalid .d2s version ${version} (expected ${D2S_VERSION}) for ${label}`);
  }
  const headerSize = view.getUint32(8, true);
  if (headerSize !== len) {
    fail(`Invalid .d2s header fileSize ${headerSize} (actual ${len}) for ${label}`);
  }
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    const b = i >= 12 && i < 16 ? 0 : bytes[i];
    sum = sum * 2 + b;
    if (sum > 0xffffffff) sum = (sum % 0x100000000) + 1;
  }
  const computed = sum >>> 0;
  const stored = view.getUint32(12, true);
  if (computed !== stored) {
    fail(
      `Invalid .d2s checksum (stored=0x${stored.toString(16)}, computed=0x${computed.toString(16)}) for ${label}`,
    );
  }
  const actualSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof expectedSha256 !== 'string' || actualSha256 !== expectedSha256.toLowerCase()) {
    fail(`SHA-256 mismatch (stored=${String(expectedSha256)}, computed=${actualSha256}) for ${label}`);
  }
}

let db = null;
try {
  const absDb = path.resolve(dbFile);
  if (readOnly) {
    // When no -wal exists, open with immutable=1 so SQLite creates ZERO -wal/-shm sidecars
    // and succeeds even on read-only directories. When -wal exists, open directly with readOnly: true
    // so live WAL frames are visible without mutating any data.
    const hasWal = fs.existsSync(`${absDb}-wal`);
    db = hasWal
      ? new DatabaseSync(absDb, { readOnly: true, timeout: 5000 })
      : new DatabaseSync(`${pathToFileURL(absDb).href}?mode=ro&immutable=1`, {
          readOnly: true,
          timeout: 5000,
        });
  } else {
    db = new DatabaseSync(absDb, { timeout: 5000, enableForeignKeyConstraints: true });
    db.exec('PRAGMA busy_timeout = 5000');
  }

  // 1. PRAGMA integrity_check
  const integrityRows = db.prepare('PRAGMA integrity_check').all();
  if (
    !Array.isArray(integrityRows) ||
    integrityRows.length !== 1 ||
    integrityRows[0].integrity_check !== 'ok'
  ) {
    const detail = integrityRows.map((r) => String(r.integrity_check)).join('; ');
    fail(`SQLite PRAGMA integrity_check failed: ${detail || 'empty result'}`);
  }

  // 2. Schema version check: must be exactly the current schema version (fail closed
  // on a missing, older, or forward-incompatible schema).
  const uvRow = db.prepare('PRAGMA user_version').get();
  const schemaVersion = Number(uvRow && uvRow.user_version !== undefined ? uvRow.user_version : 0);
  if (schemaVersion !== CURRENT_SQLITE_SCHEMA_VERSION) {
    fail(
      `Unexpected SQLite PRAGMA user_version=${schemaVersion} (expected exactly ${CURRENT_SQLITE_SCHEMA_VERSION})`,
    );
  }

  // 3. Required tables check
  const tableRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all();
  const tableSet = new Set(tableRows.map((r) => String(r.name)));
  for (const tbl of REQUIRED_TABLES) {
    if (!tableSet.has(tbl)) {
      fail(`Missing required realm SQLite table: ${tbl}`);
    }
  }

  // 4. Verify EVERY character .d2s blob + d2s_sha256
  const charStmt = db.prepare(
    'SELECT char_key, char_name, d2s_bytes, d2s_sha256, fencing_epoch FROM characters ORDER BY char_key ASC',
  );
  const chars = charStmt.all();
  for (const row of chars) {
    verifyD2sBlob(row.d2s_bytes, row.d2s_sha256, `character ${String(row.char_name)} (${String(row.char_key)})`);
  }

  // 5. Verify EVERY character backup .d2s blob + d2s_sha256
  const backupStmt = db.prepare(
    'SELECT char_key, version_id, char_name, d2s_bytes, d2s_sha256 FROM character_backups ORDER BY char_key ASC, version_id ASC',
  );
  const backups = backupStmt.all();
  for (const row of backups) {
    verifyD2sBlob(
      row.d2s_bytes,
      row.d2s_sha256,
      `backup ${String(row.char_name)}/${String(row.version_id)}`,
    );
  }

  const countTable = (name) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get().c);
  const accountsCount = countTable('accounts');
  const charactersCount = chars.length;
  const backupsCount = backups.length;
  const ladderCount = countTable('ladder_entries');
  const sessionsCount = countTable('sessions');
  const socialCount = countTable('social_records');
  const activeLocksBefore = countTable('character_locks');

  let locksCleared = 0;
  let epochsBumpedCount = 0;

  if (!readOnly) {
    // RPO-safe global fencing epoch bump + stale lock cleanup inside BEGIN IMMEDIATE.
    db.exec('BEGIN IMMEDIATE');
    let committed = false;
    try {
      // Preserve any lock-only char_keys (and highest lock epochs) in watermarks.
      // SQLite requires a WHERE clause on INSERT...SELECT before ON CONFLICT to avoid JOIN ON ambiguity.
      db.exec(`
        INSERT INTO character_epoch_watermarks (char_key, fencing_epoch)
        SELECT char_key, fencing_epoch FROM character_locks WHERE 1 = 1
        ON CONFLICT(char_key) DO UPDATE SET
          fencing_epoch = MAX(character_epoch_watermarks.fencing_epoch, excluded.fencing_epoch)
      `);

      // Ensure every character row is represented in watermarks at >= its current epoch.
      db.exec(`
        INSERT INTO character_epoch_watermarks (char_key, fencing_epoch)
        SELECT char_key, fencing_epoch FROM characters WHERE 1 = 1
        ON CONFLICT(char_key) DO UPDATE SET
          fencing_epoch = MAX(character_epoch_watermarks.fencing_epoch, excluded.fencing_epoch)
      `);

      // Globally advance fencing_epoch by +epochStride across ALL known watermarks so
      // partitioned Game Nodes from inside Litestream's RPO window cannot collide.
      const bumpRes = db
        .prepare('UPDATE character_epoch_watermarks SET fencing_epoch = fencing_epoch + ?')
        .run(epochStride);
      epochsBumpedCount = Number(bumpRes.changes);

      // Sync characters.fencing_epoch from the bumped watermark table.
      db.exec(`
        UPDATE characters
        SET fencing_epoch = (
          SELECT w.fencing_epoch
          FROM character_epoch_watermarks w
          WHERE w.char_key = characters.char_key
        )
      `);

      // Clear all stale locks captured in the backup snapshot.
      const delRes = db.prepare('DELETE FROM character_locks').run();
      locksCleared = Number(delRes.changes);

      db.exec('COMMIT');
      committed = true;
    } catch (txErr) {
      if (!committed && db.isTransaction) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Preserve original error.
        }
      }
      throw txErr;
    }

    // Consolidate WAL frames into the main database file and verify full completion before deleting -wal.
    const cp = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (!cp || Number(cp.busy) !== 0 || Number(cp.log) !== Number(cp.checkpointed)) {
      fail(`PRAGMA wal_checkpoint(TRUNCATE) incomplete: ${JSON.stringify(cp ?? null)}`);
    }
  }

  const report = {
    mode,
    readOnly,
    targetDb,
    ...(timestamp ? { timestamp } : {}),
    integrityOk: true,
    schemaVersion,
    accounts: accountsCount,
    characters: charactersCount,
    backups: backupsCount,
    ladderEntries: ladderCount,
    sessions: sessionsCount,
    socialRecords: socialCount,
    ...(readOnly ? { activeLocks: activeLocksBefore } : {}),
    locksCleared,
    epochsBumpedCount,
    epochStride: readOnly ? 0 : epochStride,
    ...(readOnly && walPresent
      ? {
          walPresent: true,
          warning:
            'A -wal file was present, so the database may be in use. The database and -wal were ' +
            'copied in two steps, which is not atomic: on a database that is being written this ' +
            'check can report corruption that is not there, or miss the newest writes. Repeat it ' +
            'with the service stopped.',
        }
      : {}),
    ready: true,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (err) {
  fail(err && err.message ? err.message : String(err));
} finally {
  if (db !== null) {
    try {
      db.close();
    } catch {
      // Ignore close errors during error teardown.
    }
  }
}
NODE_EOF
}

# 1. Strictly read-only `--verify-only` mode: never write to target DB or directory.
# When a -wal sidecar exists, copy DB + -wal via `cp -P` into a private temp dir so
# WAL frames are audited with zero writes/sidecars in the target dir (works on 0500/0555 dirs).
if (( VERIFY_ONLY == 1 )); then
  if [[ -e "${ABS_TARGET_DB}-wal" || -L "${ABS_TARGET_DB}-wal" ]]; then
    if [[ -L "$ABS_TARGET_DB" || ! -f "$ABS_TARGET_DB" ]]; then
      die_err "Symlink or non-regular file rejected for target SQLite database: $ABS_TARGET_DB"
    fi
    if [[ -L "${ABS_TARGET_DB}-wal" || ! -f "${ABS_TARGET_DB}-wal" ]]; then
      die_err "Symlink or non-regular file rejected for SQLite WAL sidecar: ${ABS_TARGET_DB}-wal"
    fi
    # The copy holds password hashes and saves: private 0700 directory (mktemp -d
    # under umask 077), files 0600, removed by the EXIT trap.
    umask 077
    VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/d2-realm-verify.XXXXXX")"
    chmod 0700 -- "$VERIFY_DIR"
    cp -P -- "$ABS_TARGET_DB" "${VERIFY_DIR}/realm.sqlite"
    if [[ -L "${VERIFY_DIR}/realm.sqlite" || ! -f "${VERIFY_DIR}/realm.sqlite" ]]; then
      die_err "Symlink or non-regular file rejected during verify copy: $ABS_TARGET_DB"
    fi
    chmod 0600 -- "${VERIFY_DIR}/realm.sqlite"
    cp -P -- "${ABS_TARGET_DB}-wal" "${VERIFY_DIR}/realm.sqlite-wal"
    if [[ -L "${VERIFY_DIR}/realm.sqlite-wal" || ! -f "${VERIFY_DIR}/realm.sqlite-wal" ]]; then
      die_err "Symlink or non-regular file rejected during verify copy: ${ABS_TARGET_DB}-wal"
    fi
    chmod 0600 -- "${VERIFY_DIR}/realm.sqlite-wal"
    run_node_sqlite_verify_and_prepare "${VERIFY_DIR}/realm.sqlite" "1" "1"
  else
    run_node_sqlite_verify_and_prepare "$ABS_TARGET_DB" "1"
  fi
  exit 0
fi

# 2. Ensure the canonical parent directory exists, then re-check (path rule step 5):
# its physical path must still be the canonical parent computed by the pre-flight
# (a link planted in the missing tail in between would change it), and the three
# artefacts must still not be symlinks or non-regular files.
if (( PARENT_EXISTS == 0 )); then
  mkdir -p -m 0700 -- "$TARGET_PARENT_DIR"
fi
[[ -d "$TARGET_PARENT_DIR" ]] || die_err "Parent directory is missing: $TARGET_PARENT_DIR"
PARENT_PHYSICAL="$(cd -P -- "$TARGET_PARENT_DIR" && pwd -P)" || \
  die_err "Unable to resolve parent directory: $TARGET_PARENT_DIR"
if [[ "$PARENT_PHYSICAL" != "$TARGET_PARENT_DIR" ]]; then
  die_err "Parent directory changed while preparing (expected $TARGET_PARENT_DIR, found $PARENT_PHYSICAL)"
fi
for target_check in "$ABS_TARGET_DB" "${ABS_TARGET_DB}-wal" "${ABS_TARGET_DB}-shm"; do
  if [[ -L "$target_check" ]]; then
    die_err "Symlink rejected for SQLite artefact: $target_check"
  fi
  if [[ -e "$target_check" && ! -f "$target_check" ]]; then
    die_err "Non-regular file rejected for SQLite artefact: $target_check"
  fi
done

# Create a private staging directory atomically (O_CREAT|O_EXCL via mktemp -d) on the
# SAME filesystem as TARGET_DB so atomic `mv` succeeds without staging-path TOCTOU.
STAGING_DIR="$(mktemp -d "${TARGET_PARENT_DIR}/.restore.XXXXXX")"
STAGING_DB="${STAGING_DIR}/realm.sqlite"

if (( PREPARE_EXISTING == 1 )); then
  # Offline prepare mode: copy existing DB (and sibling -wal if present) with cp -P into staging.
  cp -P -- "$ABS_TARGET_DB" "$STAGING_DB"
  if [[ -L "$STAGING_DB" || ! -f "$STAGING_DB" ]]; then
    die_err "Symlink or non-regular file rejected while staging: $ABS_TARGET_DB"
  fi
  chmod 0600 -- "$STAGING_DB"
  if [[ -e "${ABS_TARGET_DB}-wal" || -L "${ABS_TARGET_DB}-wal" ]]; then
    if [[ -L "${ABS_TARGET_DB}-wal" || ! -f "${ABS_TARGET_DB}-wal" ]]; then
      die_err "Symlink or non-regular WAL file rejected: ${ABS_TARGET_DB}-wal"
    fi
    cp -P -- "${ABS_TARGET_DB}-wal" "${STAGING_DB}-wal"
    if [[ -L "${STAGING_DB}-wal" || ! -f "${STAGING_DB}-wal" ]]; then
      die_err "Symlink or non-regular WAL file rejected while staging: ${ABS_TARGET_DB}-wal"
    fi
    chmod 0600 -- "${STAGING_DB}-wal"
  fi
else
  # Full Litestream restore mode.
  if [[ "$LITESTREAM_BIN" == */* ]]; then
    [[ -x "$LITESTREAM_BIN" && ! -d "$LITESTREAM_BIN" ]] || \
      die_err "Litestream binary is not executable: $LITESTREAM_BIN"
  else
    command -v "$LITESTREAM_BIN" >/dev/null 2>&1 || \
      die_err "Litestream binary not found in PATH: $LITESTREAM_BIN"
  fi

  if [[ -z "$REPLICA_URL" ]]; then
    [[ -f "$CONFIG_PATH" && ! -L "$CONFIG_PATH" ]] || \
      die_err "Litestream config file missing or invalid: $CONFIG_PATH"
  fi

  LITESTREAM_ARGS=()
  build_litestream_args "$STAGING_DB"
  "$LITESTREAM_BIN" "${LITESTREAM_ARGS[@]}"

  if [[ -L "$STAGING_DB" || ! -f "$STAGING_DB" || ! -s "$STAGING_DB" ]]; then
    die_err "Litestream restore did not produce a valid non-empty SQLite file at $STAGING_DB (check replica/timestamp)"
  fi
  chmod 0600 -- "$STAGING_DB"
  for sidecar in "${STAGING_DB}-wal" "${STAGING_DB}-shm"; do
    if [[ -e "$sidecar" || -L "$sidecar" ]]; then
      if [[ -L "$sidecar" || ! -f "$sidecar" ]]; then
        die_err "Unexpected symlink or non-regular sidecar produced by restore: $sidecar"
      fi
      chmod 0600 -- "$sidecar"
    fi
  done
fi

# 3. Verify integrity + all .d2s blobs + apply RPO-safe global epoch bump + clear locks on staging DB.
REPORT_JSON="$(run_node_sqlite_verify_and_prepare "$STAGING_DB" "0")"

# Remove staging WAL/SHM sidecars left after verified checkpoint(TRUNCATE).
for sidecar in "${STAGING_DB}-wal" "${STAGING_DB}-shm"; do
  if [[ -L "$sidecar" ]]; then
    die_err "Unexpected symlink staging sidecar: $sidecar"
  fi
  rm -f -- "$sidecar"
done
chmod 0600 -- "$STAGING_DB"

# 4. Re-verify no symlinks or non-regular files exist on target or target -wal/-shm BEFORE deleting sidecars or replacing.
for target_check in "$ABS_TARGET_DB" "${ABS_TARGET_DB}-wal" "${ABS_TARGET_DB}-shm"; do
  if [[ -L "$target_check" ]]; then
    die_err "Symlink detected prior to atomic replace (aborting): $target_check"
  fi
  if [[ -e "$target_check" && ! -f "$target_check" ]]; then
    die_err "Non-regular file detected prior to atomic replace (aborting): $target_check"
  fi
done

rm -f -- "${ABS_TARGET_DB}-wal" "${ABS_TARGET_DB}-shm"
mv -f -- "$STAGING_DB" "$ABS_TARGET_DB"
rm -rf -- "$STAGING_DIR"
STAGING_DIR=""

printf '%s\n' "$REPORT_JSON"
