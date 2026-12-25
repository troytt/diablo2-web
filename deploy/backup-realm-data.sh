#!/usr/bin/env bash
# Atomic, verified backup and retention script for Diablo II 1.13c Closed-Realm Server data.
#
# Backs up authoritative subdirectories under <data-dir>:
#   meta/, accounts/, chars/, backups/, ladder/, sessions/, social/, audit/
# Excludes ephemeral locks/ and in-flight atomic temp files (*.tmp.*).
# Rejects symlinks and non-regular special files (FIFOs, sockets, devices).
# Verifies .d2s headers/fileSize/checksums, .json files, and audit/admin-audit.ndjson
# BEFORE creating the final archive or pruning older backups.

set -euo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: backup-realm-data.sh [OPTIONS]

Create a verified, atomic .tar.gz backup (with .sha256 sidecar) of realm-server
authoritative data and apply count/age retention cleanup.

Options (precedence: CLI > environment > default):
  --data-dir <path>         Realm data directory
                            (env: REALM_DATA_DIR, default: /srv/d2-realm/data)
  --backup-dir <path>       Backup output directory
                            (env: REALM_BACKUP_DIR, default: /srv/backups/d2-realm)
  --retention-days <int>    Delete managed backups older than N days (0 disables)
                            (env: REALM_BACKUP_RETENTION_DAYS, default: 14)
  --retention-count <int>   Keep newest N managed backups (0 disables)
                            (env: REALM_BACKUP_RETENTION_COUNT, default: 30)
  --prefix <name>           Archive filename prefix matching ^[A-Za-z0-9._-]+$
                            (env: REALM_BACKUP_PREFIX, default: d2-realm-data)
  --dry-run                 Validate data and print planned actions without writing
                            or deleting anything in --backup-dir
  --skip-verify             Skip .d2s/JSON content sanity checks (tar & SHA-256
                            archive verification still run unless --dry-run)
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

DATA_DIR="${REALM_DATA_DIR:-/srv/d2-realm/data}"
BACKUP_DIR="${REALM_BACKUP_DIR:-/srv/backups/d2-realm}"
RETENTION_DAYS="${REALM_BACKUP_RETENTION_DAYS:-14}"
RETENTION_COUNT="${REALM_BACKUP_RETENTION_COUNT:-30}"
PREFIX="${REALM_BACKUP_PREFIX:-d2-realm-data}"
DRY_RUN=0
SKIP_VERIFY=0

while (($# > 0)); do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --data-dir=*)
      DATA_DIR="${1#--data-dir=}"
      shift
      ;;
    --data-dir)
      (($# >= 2)) || die_usage "Missing value for --data-dir"
      DATA_DIR="$2"
      shift 2
      ;;
    --backup-dir=*)
      BACKUP_DIR="${1#--backup-dir=}"
      shift
      ;;
    --backup-dir)
      (($# >= 2)) || die_usage "Missing value for --backup-dir"
      BACKUP_DIR="$2"
      shift 2
      ;;
    --retention-days=*)
      RETENTION_DAYS="${1#--retention-days=}"
      shift
      ;;
    --retention-days)
      (($# >= 2)) || die_usage "Missing value for --retention-days"
      RETENTION_DAYS="$2"
      shift 2
      ;;
    --retention-count=*)
      RETENTION_COUNT="${1#--retention-count=}"
      shift
      ;;
    --retention-count)
      (($# >= 2)) || die_usage "Missing value for --retention-count"
      RETENTION_COUNT="$2"
      shift 2
      ;;
    --prefix=*)
      PREFIX="${1#--prefix=}"
      shift
      ;;
    --prefix)
      (($# >= 2)) || die_usage "Missing value for --prefix"
      PREFIX="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-verify)
      SKIP_VERIFY=1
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

MAX_RETENTION_VALUE=100000

validate_retention_int() {
  local flag="$1"
  local var_name="$2"
  local raw="${!var_name}"
  [[ "$raw" =~ ^[0-9]+$ ]] || die_usage "${flag} must be a non-negative integer in [0, ${MAX_RETENTION_VALUE}] (got '${raw}')"
  # Strip leading zeros before length/range check so huge inputs (e.g. 2^64+1) are rejected
  # BEFORE 64-bit bash arithmetic $((10#...)) can wrap around.
  local stripped="${raw#"${raw%%[!0]*}"}"
  [[ -n "$stripped" ]] || stripped="0"
  if (( ${#stripped} > 6 )); then
    die_usage "${flag} exceeds maximum allowed value ${MAX_RETENTION_VALUE} (got '${raw}')"
  fi
  local val=$((10#$stripped))
  if (( val > MAX_RETENTION_VALUE )); then
    die_usage "${flag} exceeds maximum allowed value ${MAX_RETENTION_VALUE} (got '${raw}')"
  fi
  printf -v "$var_name" '%s' "$val"
}

[[ -n "$DATA_DIR" ]] || die_usage "--data-dir must be non-empty"
[[ -n "$BACKUP_DIR" ]] || die_usage "--backup-dir must be non-empty"
validate_retention_int "--retention-days" RETENTION_DAYS
validate_retention_int "--retention-count" RETENTION_COUNT
[[ "$PREFIX" =~ ^[A-Za-z0-9._-]+$ && "$PREFIX" != "." && "$PREFIX" != ".." ]] || \
  die_usage "--prefix must match ^[A-Za-z0-9._-]+$ and not be '.' or '..' (got '$PREFIX')"

RUNTIME=""
if command -v node >/dev/null 2>&1; then
  RUNTIME="node"
elif command -v python3 >/dev/null 2>&1; then
  RUNTIME="python3"
else
  die_err "Either node or python3 is required to stage, verify, and manage backups"
fi

STAGE_DIR=""
TMP_ARCHIVE=""
TMP_SIDECAR=""

cleanup() {
  if [[ -n "$TMP_ARCHIVE" ]]; then
    rm -f -- "$TMP_ARCHIVE" 2>/dev/null || true
  fi
  if [[ -n "$TMP_SIDECAR" ]]; then
    rm -f -- "$TMP_SIDECAR" 2>/dev/null || true
  fi
  if [[ -n "$STAGE_DIR" ]]; then
    rm -rf -- "$STAGE_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

run_resolve_paths() {
  if [[ "$RUNTIME" == "node" ]]; then
    D2B_DATA_DIR="$DATA_DIR" D2B_BACKUP_DIR="$BACKUP_DIR" node - <<'NODE_EOF'
const fs = require('node:fs');
const path = require('node:path');

function canonicalizeAllowMissing(inputPath) {
  const MAX_SYMLINK_DEPTH = 40;
  let symlinkCount = 0;
  const rawAbs = path.isAbsolute(inputPath)
    ? inputPath
    : `${process.cwd()}${path.sep}${inputPath}`;
  let remaining = rawAbs.split(path.sep).filter((p) => p.length > 0);
  let resolvedParts = [];

  while (remaining.length > 0) {
    const part = remaining.shift();
    if (part === '.') continue;
    if (part === '..') {
      resolvedParts.pop();
      continue;
    }
    const candidate = path.sep + [...resolvedParts, part].join(path.sep);
    let st;
    try {
      st = fs.lstatSync(candidate);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        resolvedParts.push(part);
        continue;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      symlinkCount += 1;
      if (symlinkCount > MAX_SYMLINK_DEPTH) {
        const loopErr = new Error(`Too many levels of symbolic links while resolving ${inputPath}`);
        loopErr.code = 'ELOOP';
        throw loopErr;
      }
      const linkTarget = fs.readlinkSync(candidate);
      const targetParts = linkTarget.split(path.sep).filter((p) => p.length > 0);
      if (path.isAbsolute(linkTarget)) {
        resolvedParts = [];
      }
      remaining = [...targetParts, ...remaining];
    } else {
      resolvedParts.push(part);
    }
  }

  return path.sep + resolvedParts.join(path.sep);
}

const rawData = process.env.D2B_DATA_DIR || '';
const rawBackup = process.env.D2B_BACKUP_DIR || '';

if (rawData.includes('\n') || rawData.includes('\0') || rawBackup.includes('\n') || rawBackup.includes('\0')) {
  process.stderr.write('Error: --data-dir and --backup-dir must not contain newlines or NUL bytes\n');
  process.exit(2);
}

let canonData;
try {
  canonData = fs.realpathSync(rawData);
  const st = fs.statSync(canonData);
  if (!st.isDirectory()) {
    process.stderr.write(`Error: --data-dir is not a directory: ${rawData}\n`);
    process.exit(1);
  }
  fs.accessSync(canonData, fs.constants.R_OK | fs.constants.X_OK);
} catch (err) {
  process.stderr.write(`Error: --data-dir is missing or unreadable: ${rawData} (${err && err.message ? err.message : String(err)})\n`);
  process.exit(1);
}

let canonBackup;
try {
  canonBackup = canonicalizeAllowMissing(rawBackup);
} catch (err) {
  process.stderr.write(`Error: unable to canonicalize --backup-dir: ${rawBackup} (${err && err.message ? err.message : String(err)})\n`);
  process.exit(2);
}

const dataPrefix = canonData === '/' ? '/' : `${canonData}${path.sep}`;
if (canonBackup === canonData || canonBackup.startsWith(dataPrefix)) {
  process.stderr.write(`Error: --backup-dir (${canonBackup}) must not equal or be nested inside --data-dir (${canonData})\n`);
  process.exit(2);
}

process.stdout.write(`${canonData}\n${canonBackup}\n`);
NODE_EOF
  else
    D2B_DATA_DIR="$DATA_DIR" D2B_BACKUP_DIR="$BACKUP_DIR" python3 - <<'PY_EOF'
import os
import sys

def canonicalize_allow_missing(input_path):
    return os.path.realpath(input_path)

raw_data = os.environ.get('D2B_DATA_DIR', '')
raw_backup = os.environ.get('D2B_BACKUP_DIR', '')

if '\n' in raw_data or '\0' in raw_data or '\n' in raw_backup or '\0' in raw_backup:
    sys.stderr.write('Error: --data-dir and --backup-dir must not contain newlines or NUL bytes\n')
    sys.exit(2)

try:
    if not os.path.exists(raw_data):
        raise FileNotFoundError('No such file or directory')
    canon_data = os.path.realpath(raw_data)
    if not os.path.isdir(canon_data):
        sys.stderr.write(f'Error: --data-dir is not a directory: {raw_data}\n')
        sys.exit(1)
    if not os.access(canon_data, os.R_OK | os.X_OK):
        raise PermissionError('Permission denied')
except Exception as exc:
    sys.stderr.write(f'Error: --data-dir is missing or unreadable: {raw_data} ({exc})\n')
    sys.exit(1)

try:
    canon_backup = canonicalize_allow_missing(raw_backup)
except Exception as exc:
    sys.stderr.write(f'Error: unable to canonicalize --backup-dir: {raw_backup} ({exc})\n')
    sys.exit(2)

data_prefix = '/' if canon_data == '/' else canon_data + os.sep
if canon_backup == canon_data or canon_backup.startswith(data_prefix):
    sys.stderr.write(f'Error: --backup-dir ({canon_backup}) must not equal or be nested inside --data-dir ({canon_data})\n')
    sys.exit(2)

sys.stdout.write(f'{canon_data}\n{canon_backup}\n')
PY_EOF
  fi
}

PATH_OUT="$(run_resolve_paths)"
{
  IFS= read -r CANON_DATA_DIR
  IFS= read -r CANON_BACKUP_DIR
} <<< "$PATH_OUT"

[[ -n "$CANON_DATA_DIR" && -n "$CANON_BACKUP_DIR" ]] || die_err "Failed to resolve canonical paths"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/d2-realm-backup.XXXXXX")"

run_stage_and_verify() {
  if [[ "$RUNTIME" == "node" ]]; then
    D2B_DATA_DIR="$CANON_DATA_DIR" \
    D2B_STAGE_DIR="$STAGE_DIR" \
    D2B_SKIP_VERIFY="$SKIP_VERIFY" \
    node - <<'NODE_EOF'
const fs = require('node:fs');
const path = require('node:path');

const dataDir = process.env.D2B_DATA_DIR;
const stageDir = process.env.D2B_STAGE_DIR;
const skipVerify = process.env.D2B_SKIP_VERIFY === '1';

const AUTH_SUBDIRS = ['meta', 'accounts', 'chars', 'backups', 'ladder', 'sessions', 'social', 'audit'];
const D2S_SUBDIRS = new Set(['chars', 'backups']);
const JSON_SUBDIRS = new Set(['meta', 'accounts', 'chars', 'ladder', 'sessions', 'social']);
const D2S_MAGIC = 0xaa55aa55;
const D2S_VERSION = 96;
const D2S_MIN_BYTES = 765;
const D2S_MAX_BYTES = 32768;

function fail(msg) {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(1);
}

const TEMP_FILE_RE = /\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$/;

function isTempName(name) {
  return TEMP_FILE_RE.test(name);
}

function copyTreeChecked(srcDir, dstDir, relPrefix) {
  fs.mkdirSync(dstDir, { mode: 0o700, recursive: true });
  const entries = fs.readdirSync(srcDir).sort();
  for (const name of entries) {
    if (isTempName(name)) continue;
    const srcPath = path.join(srcDir, name);
    const dstPath = path.join(dstDir, name);
    const relPath = `${relPrefix}/${name}`;
    let st;
    try {
      st = fs.lstatSync(srcPath);
    } catch (err) {
      fail(`Unable to stat ${relPath}: ${err && err.message ? err.message : String(err)}`);
    }
    if (st.isSymbolicLink()) {
      fail(`Symlink rejected inside authoritative data directory: ${relPath}`);
    }
    if (st.isDirectory()) {
      copyTreeChecked(srcPath, dstPath, relPath);
    } else if (st.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      fs.chmodSync(dstPath, 0o600);
    } else {
      fail(`Non-regular special file rejected inside authoritative data directory: ${relPath}`);
    }
  }
}

const included = [];
for (const sub of AUTH_SUBDIRS) {
  const srcSub = path.join(dataDir, sub);
  let st;
  try {
    st = fs.lstatSync(srcSub);
  } catch (err) {
    if (err && err.code === 'ENOENT') continue;
    fail(`Unable to inspect ${sub}: ${err && err.message ? err.message : String(err)}`);
  }
  if (st.isSymbolicLink()) {
    fail(`Authoritative subdirectory is a symlink (rejected): ${sub}`);
  }
  if (!st.isDirectory()) {
    fail(`Authoritative entry is not a directory: ${sub}`);
  }
  included.push(sub);
  copyTreeChecked(srcSub, path.join(stageDir, sub), sub);
}

if (included.length === 0) {
  fail(`Data directory contains none of the authoritative subdirectories (${AUTH_SUBDIRS.join(', ')})`);
}

function verifyD2sFile(filePath, relPath) {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    fail(`Corrupt .d2s (not a regular file): ${relPath}`);
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < D2S_MIN_BYTES || buf.length > D2S_MAX_BYTES) {
    fail(`Invalid .d2s size (${buf.length} bytes, expected ${D2S_MIN_BYTES}..${D2S_MAX_BYTES}): ${relPath}`);
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== D2S_MAGIC) {
    fail(`Invalid .d2s magic 0x${magic.toString(16)} (expected 0xaa55aa55): ${relPath}`);
  }
  const version = buf.readUInt32LE(4);
  if (version !== D2S_VERSION) {
    fail(`Invalid .d2s version ${version} (expected ${D2S_VERSION}): ${relPath}`);
  }
  const headerSize = buf.readUInt32LE(8);
  if (headerSize !== buf.length) {
    fail(`Invalid .d2s header fileSize ${headerSize} (actual ${buf.length}): ${relPath}`);
  }
  let sum = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const b = i >= 12 && i < 16 ? 0 : buf[i];
    sum = sum * 2 + b;
    if (sum > 0xffffffff) sum = (sum % 0x100000000) + 1;
  }
  const computed = sum >>> 0;
  const stored = buf.readUInt32LE(12);
  if (computed !== stored) {
    fail(`Invalid .d2s checksum (stored=0x${stored.toString(16)}, computed=0x${computed.toString(16)}): ${relPath}`);
  }
}

let verifiedD2s = 0;
let verifiedJson = 0;
let verifiedAuditLines = 0;

function walkVerify(dirPath, relPrefix, topSub) {
  const entries = fs.readdirSync(dirPath).sort();
  for (const name of entries) {
    const full = path.join(dirPath, name);
    const rel = `${relPrefix}/${name}`;
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) {
      fail(`Unexpected symlink in staged tree: ${rel}`);
    }
    if (st.isDirectory()) {
      walkVerify(full, rel, topSub);
      continue;
    }
    if (!st.isFile()) {
      fail(`Unexpected non-regular file in staged tree: ${rel}`);
    }
    if (D2S_SUBDIRS.has(topSub) && name.endsWith('.d2s')) {
      verifyD2sFile(full, rel);
      verifiedD2s += 1;
    } else if (JSON_SUBDIRS.has(topSub) && name.endsWith('.json')) {
      try {
        JSON.parse(fs.readFileSync(full, 'utf8'));
      } catch (err) {
        fail(`Invalid JSON in ${rel}: ${err && err.message ? err.message : String(err)}`);
      }
      verifiedJson += 1;
    } else if (topSub === 'audit' && rel === 'audit/admin-audit.ndjson') {
      const content = fs.readFileSync(full, 'utf8');
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (line.trim().length === 0) continue;
        try {
          JSON.parse(line);
        } catch (err) {
          fail(`Invalid NDJSON at ${rel}:${i + 1}: ${err && err.message ? err.message : String(err)}`);
        }
        verifiedAuditLines += 1;
      }
    }
  }
}

if (!skipVerify) {
  for (const sub of included) {
    walkVerify(path.join(stageDir, sub), sub, sub);
  }
}

process.stdout.write(`${included.join(',')}\n${verifiedD2s}\n${verifiedJson}\n${verifiedAuditLines}\n`);
NODE_EOF
  else
    D2B_DATA_DIR="$CANON_DATA_DIR" \
    D2B_STAGE_DIR="$STAGE_DIR" \
    D2B_SKIP_VERIFY="$SKIP_VERIFY" \
    python3 - <<'PY_EOF'
import json
import os
import re
import shutil
import stat
import struct
import sys

data_dir = os.environ['D2B_DATA_DIR']
stage_dir = os.environ['D2B_STAGE_DIR']
skip_verify = os.environ.get('D2B_SKIP_VERIFY') == '1'

AUTH_SUBDIRS = ['meta', 'accounts', 'chars', 'backups', 'ladder', 'sessions', 'social', 'audit']
D2S_SUBDIRS = {'chars', 'backups'}
JSON_SUBDIRS = {'meta', 'accounts', 'chars', 'ladder', 'sessions', 'social'}
D2S_MAGIC = 0xAA55AA55
D2S_VERSION = 96
D2S_MIN_BYTES = 765
D2S_MAX_BYTES = 32768

def fail(msg):
    sys.stderr.write(f'Error: {msg}\n')
    sys.exit(1)

TEMP_FILE_RE = re.compile(r'\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$')

def is_temp_name(name):
    return TEMP_FILE_RE.search(name) is not None

def reject_json_constant(val):
    raise ValueError(f'Non-standard JSON constant rejected: {val}')

def copy_tree_checked(src_dir, dst_dir, rel_prefix):
    os.makedirs(dst_dir, mode=0o700, exist_ok=True)
    for name in sorted(os.listdir(src_dir)):
        if is_temp_name(name):
            continue
        src_path = os.path.join(src_dir, name)
        dst_path = os.path.join(dst_dir, name)
        rel_path = f'{rel_prefix}/{name}'
        try:
            st = os.lstat(src_path)
        except OSError as exc:
            fail(f'Unable to stat {rel_path}: {exc}')
        mode = st.st_mode
        if stat.S_ISLNK(mode):
            fail(f'Symlink rejected inside authoritative data directory: {rel_path}')
        if stat.S_ISDIR(mode):
            copy_tree_checked(src_path, dst_path, rel_path)
        elif stat.S_ISREG(mode):
            shutil.copyfile(src_path, dst_path)
            os.chmod(dst_path, 0o600)
        else:
            fail(f'Non-regular special file rejected inside authoritative data directory: {rel_path}')

included = []
for sub in AUTH_SUBDIRS:
    src_sub = os.path.join(data_dir, sub)
    try:
        st = os.lstat(src_sub)
    except FileNotFoundError:
        continue
    except OSError as exc:
        fail(f'Unable to inspect {sub}: {exc}')
    if stat.S_ISLNK(st.st_mode):
        fail(f'Authoritative subdirectory is a symlink (rejected): {sub}')
    if not stat.S_ISDIR(st.st_mode):
        fail(f'Authoritative entry is not a directory: {sub}')
    included.append(sub)
    copy_tree_checked(src_sub, os.path.join(stage_dir, sub), sub)

if not included:
    fail(f"Data directory contains none of the authoritative subdirectories ({', '.join(AUTH_SUBDIRS)})")

def verify_d2s_file(file_path, rel_path):
    st = os.lstat(file_path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        fail(f'Corrupt .d2s (not a regular file): {rel_path}')
    with open(file_path, 'rb') as fh:
        buf = fh.read()
    length = len(buf)
    if length < D2S_MIN_BYTES or length > D2S_MAX_BYTES:
        fail(f'Invalid .d2s size ({length} bytes, expected {D2S_MIN_BYTES}..{D2S_MAX_BYTES}): {rel_path}')
    magic, version, header_size, stored = struct.unpack_from('<IIII', buf, 0)
    if magic != D2S_MAGIC:
        fail(f'Invalid .d2s magic 0x{magic:x} (expected 0xaa55aa55): {rel_path}')
    if version != D2S_VERSION:
        fail(f'Invalid .d2s version {version} (expected {D2S_VERSION}): {rel_path}')
    if header_size != length:
        fail(f'Invalid .d2s header fileSize {header_size} (actual {length}): {rel_path}')
    s = 0
    for i, b in enumerate(buf):
        if 12 <= i < 16:
            b = 0
        s = s * 2 + b
        if s > 0xFFFFFFFF:
            s = (s % 0x100000000) + 1
    computed = s & 0xFFFFFFFF
    if computed != stored:
        fail(f'Invalid .d2s checksum (stored=0x{stored:x}, computed=0x{computed:x}): {rel_path}')

verified_d2s = 0
verified_json = 0
verified_audit_lines = 0

def walk_verify(dir_path, rel_prefix, top_sub):
    global verified_d2s, verified_json, verified_audit_lines
    for name in sorted(os.listdir(dir_path)):
        full = os.path.join(dir_path, name)
        rel = f'{rel_prefix}/{name}'
        st = os.lstat(full)
        if stat.S_ISLNK(st.st_mode):
            fail(f'Unexpected symlink in staged tree: {rel}')
        if stat.S_ISDIR(st.st_mode):
            walk_verify(full, rel, top_sub)
            continue
        if not stat.S_ISREG(st.st_mode):
            fail(f'Unexpected non-regular file in staged tree: {rel}')
        if top_sub in D2S_SUBDIRS and name.endswith('.d2s'):
            verify_d2s_file(full, rel)
            verified_d2s += 1
        elif top_sub in JSON_SUBDIRS and name.endswith('.json'):
            try:
                with open(full, 'r', encoding='utf-8') as fh:
                    json.load(fh, parse_constant=reject_json_constant)
            except Exception as exc:
                fail(f'Invalid JSON in {rel}: {exc}')
            verified_json += 1
        elif top_sub == 'audit' and rel == 'audit/admin-audit.ndjson':
            with open(full, 'r', encoding='utf-8') as fh:
                for lineno, line in enumerate(fh, start=1):
                    if not line.strip():
                        continue
                    try:
                        json.loads(line, parse_constant=reject_json_constant)
                    except Exception as exc:
                        fail(f'Invalid NDJSON at {rel}:{lineno}: {exc}')
                    verified_audit_lines += 1

if not skip_verify:
    for sub in included:
        walk_verify(os.path.join(stage_dir, sub), sub, sub)

sys.stdout.write(f"{','.join(included)}\n{verified_d2s}\n{verified_json}\n{verified_audit_lines}\n")
PY_EOF
  fi
}

STAGE_OUT="$(run_stage_and_verify)"
{
  IFS= read -r INCLUDED_CSV
  IFS= read -r VERIFIED_D2S
  IFS= read -r VERIFIED_JSON
  IFS= read -r VERIFIED_AUDIT_LINES
} <<< "$STAGE_OUT"

IFS=',' read -r -a INCLUDED_SUBDIRS <<< "$INCLUDED_CSV"

TS="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_NAME="${PREFIX}-${TS}.tar.gz"
SUFFIX_NUM=1
while [[ -e "${CANON_BACKUP_DIR}/${ARCHIVE_NAME}" || -e "${CANON_BACKUP_DIR}/${ARCHIVE_NAME}.sha256" ]]; do
  ARCHIVE_NAME="$(printf '%s-%s-%02d.tar.gz' "$PREFIX" "$TS" "$SUFFIX_NUM")"
  SUFFIX_NUM=$((SUFFIX_NUM + 1))
done
SIDECAR_NAME="${ARCHIVE_NAME}.sha256"
FINAL_ARCHIVE="${CANON_BACKUP_DIR}/${ARCHIVE_NAME}"
FINAL_SIDECAR="${CANON_BACKUP_DIR}/${SIDECAR_NAME}"

run_retention() {
  local mode="$1"
  if [[ "$RUNTIME" == "node" ]]; then
    D2B_BACKUP_DIR="$CANON_BACKUP_DIR" \
    D2B_PREFIX="$PREFIX" \
    D2B_CURRENT="$ARCHIVE_NAME" \
    D2B_RETENTION_COUNT="$RETENTION_COUNT" \
    D2B_RETENTION_DAYS="$RETENTION_DAYS" \
    D2B_DRY_RUN="$mode" \
    node - <<'NODE_EOF'
const fs = require('node:fs');
const path = require('node:path');

const backupDir = process.env.D2B_BACKUP_DIR;
const prefix = process.env.D2B_PREFIX;
const currentName = process.env.D2B_CURRENT;
const retentionCount = Number.parseInt(process.env.D2B_RETENTION_COUNT || '0', 10);
const retentionDays = Number.parseInt(process.env.D2B_RETENTION_DAYS || '0', 10);
const dryRun = process.env.D2B_DRY_RUN === '1';

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const managedRe = new RegExp(`^${escapeRe(prefix)}-(\\d{8}T\\d{6}Z)(?:-(\\d+))?\\.tar\\.gz$`);

let names = [];
try {
  names = fs.readdirSync(backupDir);
} catch (err) {
  if (err && err.code === 'ENOENT') {
    process.stdout.write('0\n');
    process.exit(0);
  }
  throw err;
}

const entries = [];
for (const name of names) {
  const match = managedRe.exec(name);
  if (!match) continue;
  const full = path.join(backupDir, name);
  let st;
  try {
    st = fs.lstatSync(full, { bigint: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') continue;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile()) continue;
  entries.push({
    name,
    full,
    mtimeNs: st.mtimeNs,
    ts: match[1],
    suffix: match[2] ? Number.parseInt(match[2], 10) : 0,
    isCurrent: name === currentName,
  });
}

if (dryRun && !entries.some((e) => e.isCurrent)) {
  const curMatch = managedRe.exec(currentName);
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  entries.push({
    name: currentName,
    full: path.join(backupDir, currentName),
    mtimeNs: nowNs,
    ts: curMatch ? curMatch[1] : '99999999T999999Z',
    suffix: curMatch && curMatch[2] ? Number.parseInt(curMatch[2], 10) : 0,
    isCurrent: true,
  });
}

entries.sort((a, b) => {
  if (b.mtimeNs !== a.mtimeNs) return b.mtimeNs > a.mtimeNs ? 1 : -1;
  if (b.ts !== a.ts) return b.ts > a.ts ? 1 : -1;
  if (b.suffix !== a.suffix) return b.suffix - a.suffix;
  return b.name > a.name ? 1 : b.name < a.name ? -1 : 0;
});

const nowSec = Date.now() / 1000;
const maxAgeSec = retentionDays * 86400;
const toDelete = [];

for (let i = 0; i < entries.length; i += 1) {
  const entry = entries[i];
  if (entry.isCurrent) continue;
  const overCount = retentionCount > 0 && i >= retentionCount;
  const mtimeSec = Number(entry.mtimeNs) / 1e9;
  const overAge = retentionDays > 0 && (nowSec - mtimeSec) > maxAgeSec;
  if (overCount || overAge) {
    toDelete.push(entry);
  }
}

let pruned = 0;
for (const entry of toDelete) {
  if (dryRun) {
    process.stdout.write(`PLAN_PRUNE ${entry.full}\n`);
    pruned += 1;
  } else {
    fs.unlinkSync(entry.full);
    const sidecar = `${entry.full}.sha256`;
    try {
      const scStat = fs.lstatSync(sidecar);
      if (!scStat.isSymbolicLink() && scStat.isFile()) {
        fs.unlinkSync(sidecar);
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    pruned += 1;
  }
}

process.stdout.write(`${pruned}\n`);
NODE_EOF
  else
    D2B_BACKUP_DIR="$CANON_BACKUP_DIR" \
    D2B_PREFIX="$PREFIX" \
    D2B_CURRENT="$ARCHIVE_NAME" \
    D2B_RETENTION_COUNT="$RETENTION_COUNT" \
    D2B_RETENTION_DAYS="$RETENTION_DAYS" \
    D2B_DRY_RUN="$mode" \
    python3 - <<'PY_EOF'
import os
import re
import stat
import sys
import time

backup_dir = os.environ['D2B_BACKUP_DIR']
prefix = os.environ['D2B_PREFIX']
current_name = os.environ['D2B_CURRENT']
retention_count = int(os.environ.get('D2B_RETENTION_COUNT', '0'))
retention_days = int(os.environ.get('D2B_RETENTION_DAYS', '0'))
dry_run = os.environ.get('D2B_DRY_RUN') == '1'

managed_re = re.compile(rf'^{re.escape(prefix)}-(\d{{8}}T\d{{6}}Z)(?:-(\d+))?\.tar\.gz$')

try:
    names = os.listdir(backup_dir)
except FileNotFoundError:
    sys.stdout.write('0\n')
    sys.exit(0)

entries = []
for name in names:
    match = managed_re.match(name)
    if not match:
        continue
    full = os.path.join(backup_dir, name)
    try:
        st = os.lstat(full)
    except FileNotFoundError:
        continue
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        continue
    entries.append({
        'name': name,
        'full': full,
        'mtime_ns': st.st_mtime_ns,
        'ts': match.group(1),
        'suffix': int(match.group(2)) if match.group(2) else 0,
        'is_current': name == current_name,
    })

if dry_run and not any(e['is_current'] for e in entries):
    cur_match = managed_re.match(current_name)
    entries.append({
        'name': current_name,
        'full': os.path.join(backup_dir, current_name),
        'mtime_ns': time.time_ns(),
        'ts': cur_match.group(1) if cur_match else '99999999T999999Z',
        'suffix': int(cur_match.group(2)) if (cur_match and cur_match.group(2)) else 0,
        'is_current': True,
    })

entries.sort(key=lambda e: (e['mtime_ns'], e['ts'], e['suffix'], e['name']), reverse=True)

now_sec = time.time()
max_age_sec = retention_days * 86400
to_delete = []

for idx, entry in enumerate(entries):
    if entry['is_current']:
        continue
    over_count = retention_count > 0 and idx >= retention_count
    mtime_sec = entry['mtime_ns'] / 1e9
    over_age = retention_days > 0 and (now_sec - mtime_sec) > max_age_sec
    if over_count or over_age:
        to_delete.append(entry)

pruned = 0
for entry in to_delete:
    if dry_run:
        sys.stdout.write(f"PLAN_PRUNE {entry['full']}\n")
        pruned += 1
    else:
        os.unlink(entry['full'])
        sidecar = entry['full'] + '.sha256'
        try:
            sc_st = os.lstat(sidecar)
            if not stat.S_ISLNK(sc_st.st_mode) and stat.S_ISREG(sc_st.st_mode):
                os.unlink(sidecar)
        except FileNotFoundError:
            pass
        pruned += 1

sys.stdout.write(f'{pruned}\n')
PY_EOF
  fi
}

if ((DRY_RUN == 1)); then
  RET_OUT="$(run_retention 1)"
  PLANNED_PRUNED="$(printf '%s\n' "$RET_OUT" | tail -n 1)"
  while IFS= read -r line; do
    if [[ "$line" == PLAN_PRUNE\ * ]]; then
      printf 'dry-run prune: %s\n' "${line#PLAN_PRUNE }"
    fi
  done <<< "$RET_OUT"
  printf 'archive=%s sha256=dry-run verified_d2s=%s verified_json=%s verified_audit_lines=%s pruned=%s dry_run=true\n' \
    "$FINAL_ARCHIVE" "$VERIFIED_D2S" "$VERIFIED_JSON" "$VERIFIED_AUDIT_LINES" "$PLANNED_PRUNED"
  exit 0
fi

SHA_TOOL=""
if command -v sha256sum >/dev/null 2>&1; then
  SHA_TOOL="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  SHA_TOOL="shasum"
else
  die_err "Neither sha256sum nor shasum is available for checksum verification"
fi

compute_sha256_hex() {
  local target="$1"
  local raw
  # Feed via stdin so backup paths containing backslashes never trigger GNU/shasum
  # leading '\' line escaping on the output digest.
  if [[ "$SHA_TOOL" == "sha256sum" ]]; then
    raw="$(sha256sum < "$target")"
  else
    raw="$(shasum -a 256 < "$target")"
  fi
  printf '%s' "${raw%%[[:space:]]*}"
}

verify_sha256_sidecar() {
  local sidecar_file="$1"
  if [[ "$SHA_TOOL" == "sha256sum" ]]; then
    sha256sum -c -- "$sidecar_file" >/dev/null
  else
    shasum -a 256 -c -- "$sidecar_file" >/dev/null
  fi
}

mkdir -p -- "$CANON_BACKUP_DIR"

TMP_ARCHIVE="$(mktemp "${CANON_BACKUP_DIR}/.${PREFIX}.tar.gz.tmp.XXXXXX")"
TMP_SIDECAR="$(mktemp "${CANON_BACKUP_DIR}/.${PREFIX}.sha256.tmp.XXXXXX")"

tar -czf "$TMP_ARCHIVE" -C "$STAGE_DIR" "${INCLUDED_SUBDIRS[@]}"
tar -tzf "$TMP_ARCHIVE" >/dev/null

SHA256_HEX="$(compute_sha256_hex "$TMP_ARCHIVE")"
[[ "$SHA256_HEX" =~ ^[0-9a-fA-F]{64}$ ]] || die_err "Unexpected SHA-256 digest format"

printf '%s  %s\n' "$SHA256_HEX" "$ARCHIVE_NAME" > "$TMP_SIDECAR"
chmod 0600 -- "$TMP_ARCHIVE" "$TMP_SIDECAR"

mv -- "$TMP_ARCHIVE" "$FINAL_ARCHIVE"
TMP_ARCHIVE=""
mv -- "$TMP_SIDECAR" "$FINAL_SIDECAR"
TMP_SIDECAR=""

(
  cd -- "$CANON_BACKUP_DIR"
  verify_sha256_sidecar "./${SIDECAR_NAME}"
)

PRUNED_COUNT="$(run_retention 0 | tail -n 1)"

printf 'archive=%s sha256=%s verified_d2s=%s verified_json=%s verified_audit_lines=%s pruned=%s dry_run=false\n' \
  "$FINAL_ARCHIVE" "$SHA256_HEX" "$VERIFIED_D2S" "$VERIFIED_JSON" "$VERIFIED_AUDIT_LINES" "$PRUNED_COUNT"
