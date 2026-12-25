# Closed-Realm PvPGN Migration Rehearsal Guide

> **OFFLINE REHEARSAL ONLY — DO NOT RUN AGAINST LIVE PRODUCTION DIRECTORIES.**
>
> Always run this procedure against a **read-only copy/snapshot** of PvPGN `var/` on an isolated staging or local host, writing output to a fresh scratch directory (e.g. `/tmp/rehearsal/realm-data`). Never run rehearsal commands against live production services, live player data, or a mounted read-write PvPGN tree.

This document defines the repeatable offline rehearsal and validation gate (`SPEC.md` §9.1) that **must pass and be signed off** before scheduling a production cutover ([`cutover-runbook.md`](./cutover-runbook.md)). Every flag, report field, endpoint, default, and file path below is verified against the `realm-server/` implementation.

---

## 1. Safety Guarantees & Scope

`realm-server/import/pvpgn-importer.ts` is strictly read-only against the PvPGN source tree:

- **Zero source mutations:** Reads files only; skips all symlinks via `lstat()` across directories and files.
- **Destination containment guard:** Refuses to run (unless `--dry-run`) if `--out` equals or is nested inside `--pvpgn` or `<pvpgn>/var` (`RealmDomainError` code `BAD_REQUEST`, HTTP status `400`, CLI exit code `1`).
- **Pre-read size caps:** Checks `lstat().size` before reading any file (see [§4](#4-supported-inputs-size-caps--edge-case-handling)).
- **100% dry-run / real-run validation parity:** Both `--dry-run` and real imports validate every `.d2s` with the exact same `validateRealmD2sBytes()` gate used by `FileCharacterStore.create()`.
- **Idempotent incremental re-runs:** Re-importing into an existing `<dataDir>` skips already-present accounts and characters (never overwriting accounts that have upgraded to `scrypt-v1`) and seeds the ladder map from existing `<dataDir>/ladder/ladder.json` so previously imported or backfilled rows are never wiped.

---

## 2. Prerequisites

### 2.1 Runtime (Node.js 24 LTS)

All files under `realm-server/**` are strictly erasable TypeScript with explicit `.ts` import extensions (Boundary Rule 13 AST-enforced):

- **Upstream Node 24 with native type-stripping:**
  ```bash
  node realm-server/import/pvpgn-importer.ts --help
  node realm-server/index.ts --config=/path/to/config.json
  ```
- **Node builds without built-in strip-types (throws `ERR_NO_TYPESCRIPT`):** run through the repo-local `tsx` binary (`npm ci` installed):
  ```bash
  ./node_modules/.bin/tsx realm-server/import/pvpgn-importer.ts --help
  ./node_modules/.bin/tsx realm-server/index.ts --config=/path/to/config.json
  ```
  `workerMode: "thread"` spawns real OS `node:worker_threads` shards that inherit the active `tsx` loader automatically (zero custom `execArgv` required).

> The commands below use `RUNNER="./node_modules/.bin/tsx"` so they work identically on both Node builds. Set `RUNNER="node"` if your Node 24 runtime supports native type-stripping.

```bash
export RUNNER="./node_modules/.bin/tsx"
node -v   # Expect v24.x
```

### 2.2 Full 5-Act 1.13c DRLG Bundle

`realm-server/drlg-loader.ts` loads `drlg-bundle.json` and `drlg-bundle.bin` (falling back automatically to `.json.gz` / `.bin.gz`, zip-bomb decompression cap `MAX_DRLG_DECOMPRESSED_BYTES = 128 MiB`) **once** at startup into a single read-only `SharedArrayBuffer` shared across all game worker threads.

Verify the default bundle directory (`public/act-packs/tiles`):

```bash
ls -lh public/act-packs/tiles/drlg-bundle*
# Expected:
#   drlg-bundle.bin      21,685,227 bytes (~20.7 MiB)  [or drlg-bundle.bin.gz]
#   drlg-bundle.json        233,805 bytes (~228 KiB)   [or drlg-bundle.json.gz]
```

### 2.3 Read-Only PvPGN Snapshot

Obtain a consistent offline snapshot of PvPGN `var/{users,charsave,charinfo,ladders}` (ideally from a scheduled cold backup or quiescent snapshot, with explicit operator approval). **Do not modify the production host.**

```bash
mkdir -p /tmp/rehearsal/pvpgn-snapshot /tmp/rehearsal/reports

# Option A: extract an existing offline backup archive (preferred)
tar -xzf /path/to/offline-pvpgn-var-backup.tar.gz -C /tmp/rehearsal/pvpgn-snapshot

# Option B: read-only pull from a frozen snapshot path on <PROD_HOST> (never live R/W if avoidable)
rsync --archive --numeric-ids --no-links \
  <OPS_USER>@<PROD_HOST>:/srv/pvpgn/var-snapshot/ \
  /tmp/rehearsal/pvpgn-snapshot/

# Lock down the local snapshot strictly read-only
chmod -R a-w /tmp/rehearsal/pvpgn-snapshot

# Record a pre-rehearsal checksum manifest to prove zero source mutation
(cd /tmp/rehearsal/pvpgn-snapshot && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) \
  > /tmp/rehearsal/reports/source-before.sha256
```

`pvpgn-importer.ts` calls `resolvePvpgnVarRoot(pvpgnDir)`: passing either a directory containing a `var/` subdirectory or the `var/` directory itself works seamlessly.

### 2.4 Optional Synthetic 3,000-Character Rehearsal & Throughput Drill

When rehearsing without a production snapshot — or when benchmarking import throughput, disk/inode footprint, and kernel-load performance at scale (e.g., 500 accounts / 3,000 characters plus edge cases) — generate a deterministic offline dataset under `/tmp/rehearsal/synth-pvpgn` (**never inside the repository**):

```bash
mkdir -p /tmp/rehearsal/reports
cat <<'EOF' > /tmp/rehearsal/gen-synth-pvpgn.mts
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const OUT = '/tmp/rehearsal/synth-pvpgn/var'
const ACCOUNTS = 500
const CHARS_PER_ACCOUNT = 6 // 3,000 valid characters
const NOW_SEC = Math.floor(Date.now() / 1000)

function repoImport(rel: string): Promise<Record<string, any>> {
  return import(pathToFileURL(resolve(process.cwd(), rel)).href)
}

function makeCharInfo192(
  magic: number,
  version: number,
  charName: string,
  accountName: string,
  createTime: number,
  lastTime: number,
): Uint8Array {
  const buf = new Uint8Array(192)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, magic, true)
  view.setUint32(0x04, version, true)
  view.setUint32(0x08, createTime >>> 0, true)
  view.setUint32(0x0c, lastTime >>> 0, true)
  const putStr = (off: number, maxLen: number, s: string) => {
    for (let i = 0; i < Math.min(s.length, maxLen - 1); i++) buf[off + i] = s.charCodeAt(i) & 0xff
  }
  putStr(0x30, 16, charName)
  putStr(0x40, 16, accountName)
  putStr(0x50, 32, 'Classic')
  return buf
}

// Encode sequential index into valid 1.13c letters-only char name (A-Z/a-z, 1..15 chars).
function makeCharName(index: number): string {
  const alpha = 'abcdefghijklmnopqrstuvwxyz'
  let n = index
  let suffix = ''
  for (let i = 0; i < 4; i++) {
    suffix = alpha[n % 26]! + suffix
    n = Math.floor(n / 26)
  }
  return `Reh${suffix}`
}

async function main(): Promise<void> {
  const { PVPGN_CHARINFO_MAGIC, PVPGN_CHARINFO_VERSION } = await repoImport(
    'realm-server/import/pvpgn-importer.ts',
  )
  const { formatPvpgnPasshash1 } = await repoImport('realm-server/storage/password-hasher.ts')
  const { buildStarterRealmD2s113c } = await repoImport('src/server-host/index.ts')
  const { getDefault113cItemDataTables } = await repoImport('src/netproto/index.ts')

  const usersDir = join(OUT, 'users')
  const saveDir = join(OUT, 'charsave')
  const infoDir = join(OUT, 'charinfo')
  const ladderDir = join(OUT, 'ladders')
  await Promise.all([
    mkdir(usersDir, { recursive: true }),
    mkdir(saveDir, { recursive: true }),
    mkdir(infoDir, { recursive: true }),
    mkdir(ladderDir, { recursive: true }),
  ])

  const tables = getDefault113cItemDataTables()
  const passHash = formatPvpgnPasshash1('RehearsalPass123')
  const specialNames = ['[clan]bob', '.dotuser', 'con', 'BannedUser']
  let charIdx = 0

  for (let a = 0; a < ACCOUNTS; a++) {
    const username = a < specialNames.length ? specialNames[a]! : `acct_${String(a).padStart(4, '0')}`
    const bannedLine =
      username === 'BannedUser'
        ? '"BNET\\auth\\lock"="true"\n"BNET\\auth\\lockreason"="rehearsal ban"\n'
        : ''
    const userTxt =
      `"BNET\\acct\\username"="${username}"\n` +
      `"BNET\\acct\\userid"="${a + 1}"\n` +
      `"BNET\\acct\\passhash1"="${passHash}"\n` +
      `"BNET\\acct\\ctime"="${NOW_SEC - 86_400}"\n` +
      `"BNET\\acct\\lastlogin_time"="${NOW_SEC - 3_600}"\n` +
      bannedLine
    await writeFile(join(usersDir, username.toLowerCase()), userTxt, 'utf8')

    const acctInfoDir = join(infoDir, username.toLowerCase())
    await mkdir(acctInfoDir, { recursive: true })
    for (let c = 0; c < CHARS_PER_ACCOUNT; c++) {
      const idx = charIdx++
      const charName = makeCharName(idx)
      const combo = idx % 56
      const classId = combo % 7
      const modeBits = Math.floor(combo / 7)
      const expansion = (modeBits & 1) === 1
      const hardcore = (modeBits & 2) === 2
      const ladder = (modeBits & 4) === 4
      const d2s = buildStarterRealmD2s113c({
        name: charName,
        classId,
        expansion,
        hardcore,
        ladder,
        mapSeed: 0x1000_0000 + idx,
        timestampSec: NOW_SEC - 1_800,
        tables,
      })
      const createTime = c === 0 ? 0 : NOW_SEC - 7_200 // exercises FILETIME fallback priority
      await writeFile(join(saveDir, charName.toLowerCase()), d2s)
      await writeFile(
        join(acctInfoDir, charName.toLowerCase()),
        makeCharInfo192(PVPGN_CHARINFO_MAGIC, PVPGN_CHARINFO_VERSION, charName, username, createTime, NOW_SEC - 1_800),
      )
    }
  }

  // Inject deterministic edge cases (expected to be cleanly skipped & reported):
  await writeFile(join(usersDir, 'bad_hash_user'), '"BNET\\acct\\username"="BadHash"\n"BNET\\acct\\passhash1"="not40hex"\n')
  await writeFile(join(saveDir, 'orphansave'), new Uint8Array(800))
  await writeFile(
    join(infoDir, '[clan]bob', 'missingsave'),
    makeCharInfo192(PVPGN_CHARINFO_MAGIC, PVPGN_CHARINFO_VERSION, 'MissingSave', '[clan]bob', NOW_SEC, NOW_SEC),
  )
  await writeFile(join(saveDir, 'corruptchar'), new Uint8Array(800).fill(0xde))
  await writeFile(
    join(infoDir, '[clan]bob', 'corruptchar'),
    makeCharInfo192(PVPGN_CHARINFO_MAGIC, PVPGN_CHARINFO_VERSION, 'CorruptChar', '[clan]bob', NOW_SEC, NOW_SEC),
  )

  console.log(`Generated ${ACCOUNTS} valid accounts + ${charIdx} valid chars (+4 edge-case fixtures) in ${OUT}`)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
EOF

# Run from the repository root so process.cwd() resolves repository imports cleanly
$RUNNER /tmp/rehearsal/gen-synth-pvpgn.mts
chmod -R a-w /tmp/rehearsal/synth-pvpgn

# Record pre-rehearsal checksum manifest for Gate 1c zero-mutation check
(cd /tmp/rehearsal/synth-pvpgn/var && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) \
  > /tmp/rehearsal/reports/source-before.sha256
```

---

## 3. Running the Offline Importer

### 3.1 Exact CLI Contract (`realm-server/import/pvpgn-importer.ts`)

> **Option syntax:** every option that takes a value accepts both the space-separated form (`--pvpgn <dir>`) and the `=` form (`--pvpgn=<dir>`). The two are equivalent. The importer does not read importer-specific environment variables.

| CLI Flag | Alias | Required | Description |
| --- | --- | --- | --- |
| `--pvpgn <dir>` / `--pvpgn=<dir>` | `--in <dir>` / `--in=<dir>` | Yes | Source PvPGN root (containing `var/`) or `var/` directory directly. Strictly read-only. |
| `--out <dir>` / `--out=<dir>` | — | Yes, except with `--storage=sqlite` plus `--sqlite-path` | Destination root (`<dataDir>`). With `--storage=file` this is the `FileRealmStorage` root and must **not** equal or be inside `--pvpgn`. With `--storage=sqlite` it is used only to derive the default database path `<out>/realm.sqlite`; when `--sqlite-path` is given, `--out` may be omitted (it then defaults to the directory of the database file). |
| `--storage file\|sqlite` / `--storage=file\|sqlite` | — | No | Destination backend. Defaults to `file`. Any other value prints usage and exits `2`. |
| `--sqlite-path <file>` / `--sqlite-path=<file>` | — | No | SQLite database file to import into. Only valid together with `--storage=sqlite`; defaults to `<out>/realm.sqlite`. Must **not** be inside `--pvpgn`. Without `--storage=sqlite`, or with an empty value, the importer prints usage and exits `2`. |
| `--dry-run` | — | No | Performs full validation (same `validateRealmD2sBytes` path) and prints exact JSON report without writing any files or creating directories (with either backend). The destination-inside-source guard is not evaluated in a dry-run because nothing is written. |
| `--season-start-unix <sec>` / `--season-start-unix=<sec>` | — | No | Optional Unix epoch seconds converted to Windows `FILETIME` for ladder backfill eligibility. Defaults to `{ lo: 0, hi: 0 }` (stock 1.13c). A value that is not a finite number is ignored and the default is used. |
| `--help` | `-h` | No | Prints usage to `stderr` and exits with code `2`. |

**Path rule:** `--out` and `--pvpgn` may be, or sit under, a symlinked directory; they are resolved to their real location and the destination-inside-source guard compares the resolved paths as well as the paths as written. The SQLite database file and its `-wal` / `-shm` files must not be symlinks.

**Exit codes:**
- `0` — Import succeeded; pretty-printed `PvpgnImportReport` JSON written to `stdout`.
- `1` — Fatal error (e.g. `--out` or `--sqlite-path` inside the `--pvpgn` source tree, a symlinked SQLite file, I/O error); diagnostic written to `stderr`.
- `2` — Usage error; usage line written to `stderr` and nothing is imported. This covers a missing `--pvpgn`, a missing `--out` (unless `--storage=sqlite` with `--sqlite-path`), an option given without its value, an unknown flag or stray positional argument, an unsupported `--storage` value, `--sqlite-path` without `--storage=sqlite`, an empty `--sqlite-path`, and `--help`/`-h`.

> **Changed from earlier releases:** unknown flags and stray arguments used to be ignored and the import ran with defaults; they now exit `2`. Check wrapper scripts for misspelled or leftover flags before a cutover.

**SQLite examples** (equivalent):

```bash
# Database path given explicitly; --out not needed
$RUNNER realm-server/import/pvpgn-importer.ts \
  --pvpgn "$SRC_PVPGN" \
  --storage=sqlite \
  --sqlite-path=/tmp/rehearsal/realm-sqlite/realm.sqlite

# Database path derived from --out (<out>/realm.sqlite)
$RUNNER realm-server/import/pvpgn-importer.ts \
  --pvpgn "$SRC_PVPGN" \
  --storage sqlite \
  --out /tmp/rehearsal/realm-sqlite
```

*(Programmatic callers of `importPvpgnDirectory(options)` may additionally pass `maxBackupsPerChar`, `nowMs`, `tables`, `seasonStart`, and `onProgress`.)*

### 3.2 Dry-Run Followed by Real Import

Set `SRC_PVPGN` to `/tmp/rehearsal/pvpgn-snapshot` (or `/tmp/rehearsal/synth-pvpgn/var` for the synthetic drill):

```bash
export SRC_PVPGN="/tmp/rehearsal/pvpgn-snapshot"
export OUT_DATA="/tmp/rehearsal/realm-data"
rm -rf "$OUT_DATA"

# 1. Dry-run (writes ZERO files)
time $RUNNER realm-server/import/pvpgn-importer.ts \
  --pvpgn "$SRC_PVPGN" \
  --out "$OUT_DATA" \
  --dry-run \
  > /tmp/rehearsal/reports/import-dry-run.json

# Verify destination directory was NOT created
test ! -e "$OUT_DATA" && echo "OK: dry-run wrote zero files"

# 2. Real offline import into a fresh directory
time $RUNNER realm-server/import/pvpgn-importer.ts \
  --pvpgn "$SRC_PVPGN" \
  --out "$OUT_DATA" \
  > /tmp/rehearsal/reports/import-report.json

# 3. Record disk footprint and inode usage
du -sh "$OUT_DATA" "$OUT_DATA"/*
df -i "$OUT_DATA"
```

---

## 4. Supported Inputs, Size Caps & Edge-Case Handling

### 4.1 Source Files & Hard Size Caps

| Source Path (under `var/`) | Constant / Cap | Format & Validation Details |
| --- | --- | --- |
| `users/*` | `MAX_PVPGN_USER_FILE_BYTES = 262,144` (256 KiB) | Plain-text `"key"="value"` flat file (UTF-8 BOM stripped, `#`/`;` comments skipped). Reads `BNET\acct\username`, `BNET\acct\passhash1` (strict `/^[0-9a-fA-F]{40}$/`), optional `userid` → `legacyUserId`, `ctime` → `createdAt` (`* 1000`), `lastlogin_time` → `lastLoginAt` (`* 1000`), `BNET\auth\lock` (`true`/`1`) → `banned`, `BNET\auth\lockreason` → `banReason`. |
| `charinfo/<acct>/<char>` | `MAX_PVPGN_CHARINFO_BYTES = 4,096` (4 KiB; standard 192 B) | Binary `t_d2charinfo_file`: min length `0x70` (112 B), LE magic `0x12345678` `@0x00`, LE version `0x00010000` `@0x04`, `createTime` `@0x08`, `lastTime` `@0x0C`, `checksum` `@0x10`, `totalPlayTime` `@0x14`, `charName[16]` `@0x30`, `accountName[16]` `@0x40`, `realmName[32]` `@0x50`, optional `portrait[34]` `@0x70..0x91`, and optional `t_d2charinfo_summary` (`@0xB0..0xBF`: `experience`, `charStatus`, `charLevel`, `charClass`) when `>= 192 B`. |
| `charsave/*` | `MAX_PVPGN_CHARSAVE_BYTES = MAX_REALM_D2S_BYTES = 32,768` (32 KiB) | Stock 1.13c v96 `.d2s` (min `0x2fd` = 765 B, LE magic `0xaa55aa55`, LE version `96`, valid rotating checksum, full `tryReadD2sSave113c` parse), **or** authentic 130-byte PvPGN `d2cs` v89 (`0x59`) unplayed `newbie.save` stub (`INIT` bit `0x01`, cross-checked against `charinfo` name and 16-byte summary `level=1, exp=0, class, status`), automatically synthesized into a deterministic Level-1 v96 `.d2s` via `buildStarterRealmD2s113c` (counted in `newbieSavesConverted`). Matched case-insensitively with or without `.d2s` suffix. |
| `ladders/ladder.{D2DV,D2XP}[.xml]` | `MAX_PVPGN_LADDER_FILE_BYTES = 16 MiB`, `MAX_PVPGN_LADDER_RECORDS = 100,000` | Case-insensitive filenames (`ladder.d2dv`, `ladder.d2xp`, `ladder.d2dv.xml`, `ladder.d2xp.xml`). Supports authentic binary `t_d2ladderfile_*` (8-byte header `{ u32 maxtype (1..64), u32 checksum }` verified with PvPGN rotate-left-1 `d2ladder_checksum`, 12 B index, 24 B records, overlapping-range DoS rejection; types `0x00..0x12` Classic and `0x13..0x22` Expansion inside unified `ladder.D2DV`) and XML via linear `indexOf` scanner (no backtracking regex; strict `/^\d+$/` decimal parsing so empty `<class></class>` never coerces to Amazon `0`). |

### 4.2 Deterministic Edge Cases

- **Safe `%xx` bijective storage keys (`encodeSafeStorageKey`):** Canonical keys are lowercased and encoded so legacy usernames and apostrophe character names map safely across filesystems without collisions:
  - `[a-z0-9._-]` pass through verbatim, **except** leading/trailing `.` → `%2e` (e.g. `.dotuser` → `%2edotuser`) and the first byte of Windows reserved stems (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`, including `<stem>.*`) → e.g. `con` → `%63on`.
  - All other printable ASCII (`[`, `]`, `'`, `%`, `{`, `}`, `^`, `*`, etc.) encode as lowercase `%xx` (e.g. `[clan]bob` → `%5bclan%5dbob`, `Foo'Bar` → `foo%27bar`).
  - `..`, `/`, `\`, `:`, control bytes, and NUL are rejected. Dot-prefixed legacy files under `var/users/` are preserved (only `.` and `..` are skipped).
- **Account naming split:** Legacy imports accept `isValidLegacyAccountName` (1–15 printable non-space ASCII bytes, excluding `/`, `\`, `:`, `..`). New registrations via `POST /api/v1/auth/register` enforce `isValidNewAccountName` (2–15 chars from `[A-Za-z0-9_.-]`).
- **Character naming:** Canonical display name is `decoded.name.trim() || rawChar`, validated by `validateRealmCharName_6FC4A110_113c` (1–15 ASCII letters `A-Z`/`a-z`, at most one internal separator `'`, `-`, or `_`, never leading/trailing, no digits).
- **Legacy password endianness:** `BNET\acct\passhash1` stores the 5 Broken SHA-1 (`xsha1Words`) 32-bit state words as big-endian hex (`%08x%08x%08x%08x%08x`), **not** the little-endian byte order of `hashBnetPassword()`. The importer stores it verbatim as `{ "scheme": "xsha1-v1", "hex": "<40 lowercase hex>" }` and upgrades to `scrypt-v1` on first login.
- **Unix `time_t` → Windows 64-bit `FILETIME` 3-tier priority** (`(BigInt(sec) + 11644473600n) * 10_000_000n` split into `{ lo, hi }`):
  - `playerInfoFileTime` and `createdAt`: (1) `charinfo.createTime > 0`, else (2) `.d2s` `lastPlayedTimestamp` (`+0x30`) `> 0`, else (3) import timestamp (`nowSec`).
  - `updatedAt`: (1) `charinfo.lastTime > 0`, else (2) `.d2s` `lastPlayedTimestamp > 0`, else (3) resolved `creationUnixSec`.
- **Ladder backfill + merge:** Every imported character with `(decoded.statusFlags & 0x40) !== 0` and `compareFileTime113c(playerInfoFileTime, seasonStart) > 0` is backfilled into the ladder map, merged with any pre-existing `<dataDir>/ladder/ladder.json` rows and parsed `var/ladders/*` files (keeping the better-ranked record per `mode:lowercaseName`).
- **Non-fatal skips:** Malformed accounts (bad username, bad/missing 40-hex `passhash1`, oversized), duplicate accounts, malformed `charinfo`, characters whose owning account is missing or malformed, missing saves, orphan saves (in `var/charsave/` without matching `var/charinfo/`), corrupt/oversized `.d2s` saves, invalid character names, duplicate characters, and malformed ladder files are all skipped without aborting the import and recorded in `report.issues[]`.

### 4.3 Destination `<dataDir>` On-Disk Layout (`FileRealmStorage`)

| Path under `<dataDir>` | Contents & Durability Notes |
| --- | --- |
| `meta/server-state.json` | `{ schemaVersion: 1, bootId, startedAt }` written atomically on every `init()`. |
| `accounts/<safeKey>.json` | `RealmAccountRecord` (`username`, `passwordHash`, `banned`, `banReason?`, `legacyUserId?`, `createdAt`, `lastLoginAt?`). Mode `0o600`. |
| `chars/<safeKey>.d2s` | Raw validated 1.13c v96 character save bytes. Atomic `O_CREAT\|O_EXCL` temp (`*.tmp.<pid>.<seq>.<rand>`, mode `0o600`) → `fsync` → `rename` → parent dir `fsync`. |
| `chars/<safeKey>.meta.json` | `RealmCharacterMeta` (`charName`, `accountName`, `createdAt`, `updatedAt`, `playerInfoFileTime`, `summary`). |
| `backups/<safeKey>/<ts15>-<seq6>-<reason>.d2s` | Bounded backup ring (`DEFAULT_MAX_BACKUPS_PER_CHAR = 20`, written via exclusive hardlink before overwrite, pruned **after** live replace succeeds, sequence monotonic across restarts). |
| `locks/<safeKey>.lock.json` | Exclusive lock acquired via `fs.open(..., 'wx', 0o600)` (`O_CREAT\|O_EXCL`, never rename). States: `pending`, `ingame`, `admin_maintenance`; supports TOCTOU-free `pendingAdminHold` handoff. |
| `ladder/ladder.json` | `{ schemaVersion: 1, entries: [...] }` (note singular `ladder/` directory). |
| `sessions/<xx>/<sha256>.json` | Sharded atomic per-session bearer records (256 `00`–`ff` hex shards, mode `0o600`, schema v2; raw bearer tokens never appear in filenames) when `persistSessions: true` (default is `false`, in-memory). Legacy `sessions/sessions.json` snapshots are automatically and idempotently migrated on startup and unlinked once persisted. |
| `audit/admin-audit.ndjson` | Append-only JSONL admin audit log (dir `0o700`, file `0o600`, `O_NOFOLLOW`, `fsync` before HTTP response). |

---

## 5. Complete Validation Checklist

Every gate below must pass before signing off the rehearsal.

### Gate 1 — Import Report Counts, Dry-Run Parity & Idempotency

`PvpgnImportReport` emits these exact JSON fields:

```text
dryRun, pvpgnDir, outDir,
accountsImported, malformedAccountsSkipped, duplicateAccountsSkipped,
charsImported, newbieSavesConverted, orphanSavesSkipped, missingSavesSkipped,
missingAccountCharsSkipped, malformedCharinfoSkipped, invalidCharNamesSkipped,
duplicateCharsSkipped, corruptSavesSkipped,
ladderEntries, ladderFilesParsed,
orphanSaves[], missingSaves[], corruptSaves[],
issues[{ category, file, reason, account?, charName? }]
```

Possible `issues[].category` values: `malformed_account`, `duplicate_account`, `malformed_charinfo`, `missing_account`, `missing_save`, `orphan_save`, `corrupt_save`, `invalid_char_name`, `duplicate_char`, `malformed_ladder`.

```bash
# 1a. Summarize counts from real import
node -e '
  const r = JSON.parse(require("node:fs").readFileSync("/tmp/rehearsal/reports/import-report.json","utf8"));
  const { issues, orphanSaves, missingSaves, corruptSaves, ...summary } = r;
  console.log(JSON.stringify({ ...summary, issueCount: issues.length }, null, 2));
'

# 1b. Confirm dry-run and real-run counts match identically
node -e '
  const fs = require("node:fs");
  const a = JSON.parse(fs.readFileSync("/tmp/rehearsal/reports/import-dry-run.json","utf8"));
  const b = JSON.parse(fs.readFileSync("/tmp/rehearsal/reports/import-report.json","utf8"));
  for (const k of [
    "accountsImported","malformedAccountsSkipped","duplicateAccountsSkipped",
    "charsImported","newbieSavesConverted","orphanSavesSkipped","missingSavesSkipped",
    "missingAccountCharsSkipped","malformedCharinfoSkipped","invalidCharNamesSkipped",
    "duplicateCharsSkipped","corruptSavesSkipped","ladderEntries"
  ]) {
    if (a[k] !== b[k]) throw new Error(`Mismatch on ${k}: dry=${a[k]} real=${b[k]}`);
  }
  console.log("OK: dry-run and real import counts match 100%");
'

# 1c. Verify source snapshot was NOT modified
(cd "$SRC_PVPGN" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) \
  > /tmp/rehearsal/reports/source-after.sha256
diff -u /tmp/rehearsal/reports/source-before.sha256 /tmp/rehearsal/reports/source-after.sha256 \
  && echo "OK: source snapshot byte-identical"

# 1d. Verify outDir-inside-pvpgnDir guard exits non-zero (exit code 1)
! $RUNNER realm-server/import/pvpgn-importer.ts --pvpgn "$SRC_PVPGN" --out "$SRC_PVPGN/nested" \
  && echo "OK: nested outDir rejected"

# 1e. Verify idempotent re-run imports 0 new accounts/chars and preserves ladderEntries
$RUNNER realm-server/import/pvpgn-importer.ts \
  --pvpgn "$SRC_PVPGN" \
  --out "$OUT_DATA" \
  > /tmp/rehearsal/reports/import-rerun.json
node -e '
  const fs = require("node:fs");
  const r1 = JSON.parse(fs.readFileSync("/tmp/rehearsal/reports/import-report.json","utf8"));
  const r2 = JSON.parse(fs.readFileSync("/tmp/rehearsal/reports/import-rerun.json","utf8"));
  if (r2.accountsImported !== 0 || r2.charsImported !== 0 || r2.newbieSavesConverted !== 0 || r2.ladderEntries !== r1.ladderEntries) {
    throw new Error(`Non-idempotent rerun: ${JSON.stringify({ r1: r1.ladderEntries, r2: { a: r2.accountsImported, c: r2.charsImported, n: r2.newbieSavesConverted, l: r2.ladderEntries } })}`);
  }
  console.log("OK: idempotent re-run verified");
'

# 1f. Confirm on-disk file counts match report
echo "accounts: $(find "$OUT_DATA/accounts" -maxdepth 1 -name '*.json' | wc -l)"
echo "d2s:      $(find "$OUT_DATA/chars" -maxdepth 1 -name '*.d2s' | wc -l)"
echo "meta:     $(find "$OUT_DATA/chars" -maxdepth 1 -name '*.meta.json' | wc -l)"
```

**Pass criteria:** Dry-run === real-run on all counters; source SHA-256 diff empty; nested `outDir` rejected; re-run has `accountsImported === 0`, `charsImported === 0`, `newbieSavesConverted === 0`, and unchanged `ladderEntries`; every skipped/corrupt entry in `issues[]` reviewed and accounted for (zero unexpected `corruptSavesSkipped` or `malformedAccountsSkipped`).

---

### Gate 2 — 100% `.d2s` Checksum, Parse & Kernel-Loadability Verification

Verify **every** imported `.d2s` passes `verifyD2sChecksum()`, `tryReadD2sSave113c()`, **and** loads cleanly into `D2gsKernelBridge113c.createEmptyRealmGame()` with zero `S2C 0xB4` rejections and a valid non-zero `playerPtr` (matching the exact kernel-load contract in `tests/realm-server/pvpgn-importer.test.ts`; run from the repository root):

```bash
cat <<'EOF' > /tmp/rehearsal/verify-kernel-load.mts
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

function repoImport(rel: string): Promise<Record<string, any>> {
  return import(pathToFileURL(resolve(process.cwd(), rel)).href)
}

async function main(): Promise<void> {
  const { loadSharedDrlgBundle, toDrlgBundleData } = await repoImport('realm-server/index.ts')
  const { FileRealmStorage } = await repoImport('realm-server/storage/file-storage.ts')
  const {
    encodeC2sGameLogon,
    getDefault113cItemDataTables,
    tryReadD2sSave113c,
    verifyD2sChecksum,
  } = await repoImport('src/netproto/index.ts')
  const { D2gsKernelBridge113c } = await repoImport('src/server-host/index.ts')

  const dataDir = process.argv[2] ?? '/tmp/rehearsal/realm-data'
  const drlgDir = process.argv[3] ?? 'public/act-packs/tiles'
  const tables = getDefault113cItemDataTables()

  const sharedDrlg = loadSharedDrlgBundle({ drlgBundleDir: drlgDir })
  const drlgBundleData = toDrlgBundleData(sharedDrlg)
  const storage = new FileRealmStorage({ dataDir, tables })
  const metas = await storage.characters.listAll()

  let passed = 0
  let deadHcExpected0xB4 = 0
  const failures: Array<{ charName: string; reason: string }> = []
  const TOKEN = 0x22334455
  const PLAYER_DATA = 0x66778899
  let nextGameId = 1

  for (const meta of metas) {
    const rec = await storage.characters.get(meta.charName)
    if (!rec) {
      failures.push({ charName: meta.charName, reason: 'missing record' })
      continue
    }
    if (!verifyD2sChecksum(rec.d2sBytes)) {
      failures.push({ charName: meta.charName, reason: 'invalid .d2s checksum' })
      continue
    }
    const parsed = tryReadD2sSave113c(rec.d2sBytes, tables)
    if (!parsed.ok) {
      failures.push({ charName: meta.charName, reason: `parse error: ${parsed.errorCode}: ${parsed.reason}` })
      continue
    }

    const gameId = ((nextGameId++ - 1) % 65535) + 1
    let entered = false
    const opcodes: number[] = []
    const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
      realmHost: {
        findPlayerToken: (_name: string, tok: number, g: number) =>
          tok === TOKEN && g === gameId ? { accountName: meta.accountName, playerData: PLAYER_DATA } : null,
        getDatabaseCharacter: () => {},
        enterGame: () => {
          entered = true
        },
        getLadderSeasonStart: () => ({ lo: 0, hi: 0 }),
      },
      drlgBundleData,
      initSeed: 0x3000_0000 + gameId,
      gameId,
      gameName: `Ver${gameId}`,
      expansion: meta.summary.expansion,
      hardcore: meta.summary.hardcore,
      ladder: meta.summary.ladder,
      difficulty: 0,
    })
    bridge.onUncompressedS2CPacket((pkt: { readonly clientId: number; readonly bytes: Uint8Array }) => {
      if (pkt.clientId === 1) opcodes.push(pkt.bytes[0]!)
    })
    try {
      const handle = bridge.registerHeadlessClient(1, {
        defaultCharName: meta.charName,
        defaultCharClass: parsed.save.classId,
        wireFormat: 'uncompressed',
        logonComplete: true,
      })
      bridge.feedC2SPacket(
        1,
        encodeC2sGameLogon({
          gameHash: TOKEN,
          gameToken: gameId,
          charClass: parsed.save.classId,
          charName: meta.charName,
          expansion: meta.summary.expansion,
        }),
      )
      bridge.stepFrame()
      const delivered = bridge.deliverRealmCharacter(1, {
        save: rec.d2sBytes,
        playerData: PLAYER_DATA,
        playerInfo: meta.playerInfoFileTime,
      })
      bridge.feedC2SPacket(1, new Uint8Array([0x6b])) // C2S EnterGame
      bridge.stepFrame()
      if (meta.summary.hardcore && meta.summary.dead && opcodes.includes(0xb4) && !entered) {
        deadHcExpected0xB4++
      } else if (delivered !== rec.d2sBytes.byteLength || opcodes.includes(0xb4) || handle.getPlayerPtr() === 0 || !entered) {
        failures.push({
          charName: meta.charName,
          reason: `kernel load failed (delivered=${delivered}/${rec.d2sBytes.byteLength}, has0xB4=${opcodes.includes(0xb4)}, ptr=${handle.getPlayerPtr()}, entered=${entered})`,
        })
      } else {
        passed++
      }
    } catch (err) {
      failures.push({ charName: meta.charName, reason: err instanceof Error ? err.message : String(err) })
    } finally {
      bridge.endGame()
    }
  }

  console.log(JSON.stringify({ total: metas.length, passed, deadHcExpected0xB4, failed: failures.length, failures: failures.slice(0, 50) }, null, 2))
  if (failures.length > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
EOF

$RUNNER /tmp/rehearsal/verify-kernel-load.mts "$OUT_DATA" public/act-packs/tiles \
  > /tmp/rehearsal/reports/kernel-load.json
```

Also run the automated importer & 56-combo starter kernel-load test suites (`7 classes × {Classic, Expansion} × {SC, HC} × {Ladder, Non-Ladder}`):

```bash
npx vitest run \
  tests/realm-server/pvpgn-importer.test.ts \
  tests/server-host/realm-services-kernel-load.test.ts
```

**Pass criteria:** `passed + deadHcExpected0xB4 === total` and `failed === 0` (100% checksum, 100% structural parse, 100% kernel load for alive characters); both Vitest suites pass cleanly. *(Dead hardcore characters receive expected stock 1.13c `S2C 0xB4` rejection and are counted separately in `deadHcExpected0xB4` after passing checksum + parse.)*

---

### Gate 3 — Transparent `xsha1-v1` → `scrypt-v1` Password Upgrade

Start the rehearsal daemon on loopback (`127.0.0.1`) with an explicit test admin token:

```bash
export REHEARSAL_ADMIN_TOKEN="$(openssl rand -base64 32)"
# Launch in its own session (`setsid`) and record the actual session-leader PID (`$$`) inside the
# child shell so Gate 6 `kill -9 -- -"$DAEMON_PID"` terminates both the `tsx` wrapper and its child
# `node` daemon in BOTH interactive (`set -m`, where util-linux `setsid` forks and `$!` exits
# immediately) and non-interactive (`set +m`) shells.
rm -f /tmp/rehearsal/reports/daemon.pid
setsid sh -c 'echo "$$" > /tmp/rehearsal/reports/daemon.pid; exec "$@"' _ \
  env REALM_ADMIN_TOKEN="$REHEARSAL_ADMIN_TOKEN" \
  "$RUNNER" realm-server/index.ts \
  --host=127.0.0.1 \
  --port=8443 \
  --dev-no-tls \
  --data-dir="$OUT_DATA" \
  --drlg-dir=public/act-packs/tiles \
  --admin-host=127.0.0.1 \
  --admin-port=9090 \
  --log-level=info \
  > /tmp/rehearsal/reports/daemon.out.jsonl \
  2> /tmp/rehearsal/reports/daemon.err.jsonl < /dev/null &
until [ -s /tmp/rehearsal/reports/daemon.pid ]; do sleep 0.05; done
export DAEMON_PID="$(cat /tmp/rehearsal/reports/daemon.pid)"

# Wait for /api/v1/health
curl -sf http://127.0.0.1:8443/api/v1/health
# Expect: {"ok":true,"status":"ok","version":"1.13c"}
```

Verify legacy password migration using a known test account (e.g. `[clan]bob` → file `%5bclan%5dbob.json` in the synthetic drill, password `RehearsalPass123`):

```bash
# 3a. Confirm pre-login hash is xsha1-v1 (40-char BE-word XSha1 hex)
cat "$OUT_DATA/accounts/%5bclan%5dbob.json"
# Expect: "passwordHash": { "scheme": "xsha1-v1", "hex": "<40 hex>" }

# 3b. First login with MIXED casing -> must succeed with upgradedFromLegacyHash: true
curl -sf -X POST http://127.0.0.1:8443/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"[clan]bob","password":"ReHeArSaLpAsS123"}'

# 3c. Confirm account JSON upgraded in-place to scrypt-v1 (N=16384, r=8, p=1, 16B salt, 64B key)
#     with caseInsensitiveLegacy: true and legacy XSha1 hex completely removed
cat "$OUT_DATA/accounts/%5bclan%5dbob.json"

# 3d. Second login with DIFFERENT casing (all lowercase) -> must succeed (case-sensitivity lockout guard)
TOK=$(curl -sf -X POST http://127.0.0.1:8443/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"[clan]bob","password":"rehearsalpass123"}' \
  | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).sessionToken)')

# 3e. Verify banned migrated account is rejected with 403 ACCOUNT_BANNED
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8443/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"BannedUser","password":"RehearsalPass123"}'
# Expect: 403

# 3f. Admin reset-password -> clears caseInsensitiveLegacy: false & revokes existing session
curl -sf -X POST "http://127.0.0.1:9090/admin/api/accounts/%5Bclan%5Dbob/reset-password" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" \
  -H 'X-Admin-Actor: rehearsal-op' \
  -H 'Content-Type: application/json' \
  -d '{"newPassword":"NewCaseSensitive!99"}'

# Verify prior session token was revoked (401)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8443/api/v1/auth/me \
  -H "Authorization: Bearer $TOK"
# Expect: 401

# Verify lowercase of new password is now rejected (401) while exact case succeeds (200)
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8443/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"[clan]bob","password":"newcasesensitive!99"}'
# Expect: 401

curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8443/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"[clan]bob","password":"NewCaseSensitive!99"}'
# Expect: 200
```

**Pass criteria:** First mixed-case login returns `upgradedFromLegacyHash: true`; disk JSON switches to `scrypt-v1` with `caseInsensitiveLegacy: true`; different-case re-login succeeds; banned account returns `403`; admin `reset-password` revokes sessions (`401`), sets `caseInsensitiveLegacy: false`, enforces exact case, and never writes `newPassword` into `admin-audit.ndjson`.

---

### Gate 4 — Gameplay, Save Roundtrip, Browser E2E & Multi-Worker Stress

#### 4a. Headless Bot Roundtrip (`tools/d2-bot.ts`)

```bash
# Register a new account (stored in /tmp/rehearsal, not repo), create char, join & save
$RUNNER tools/d2-bot.ts register \
  --via=realm \
  --url=http://127.0.0.1:8443 \
  --accounts-file=/tmp/rehearsal/bot-accounts.json \
  --account=rehbot1 --char=RehBotSorc --class=1

$RUNNER tools/d2-bot.ts create-char \
  --via=realm \
  --url=http://127.0.0.1:8443 \
  --accounts-file=/tmp/rehearsal/bot-accounts.json \
  --account=rehbot1 --char=RehBotSorc --class=1

$RUNNER tools/d2-bot.ts join \
  --via=realm \
  --url=http://127.0.0.1:8443 \
  --accounts-file=/tmp/rehearsal/bot-accounts.json \
  --account=rehbot1 --char=RehBotSorc \
  --game=RehTestOne --create-game --idle=5 --world

# Confirm lock released cleanly after Save & Exit
ls -la "$OUT_DATA/locks/"
# Expect: no *.lock.json files remaining
```

#### 4b. Multi-Resolution Real Browser E2E (`tools/verify-realm-client-browser.ts`)

Starts its own isolated full-DRLG `realm-server` + Vite dev server (`strictPort`) and drives `play.html` through headless Chromium across register → login → Sorceress create → `/ws/chat` (asserting zero `?token=` query params) → Act 1 Rogue Encampment move + cast → screenshots at **`800×600`**, **`1068×600`**, and **`1280×720`** → Save & Exit → `.d2s` checksum/parse & empty `locks/` → `/admin/api/status`:

```bash
$RUNNER tools/verify-realm-client-browser.ts \
  --out-dir=/tmp/rehearsal/browser-e2e \
  --port=8080
```

Inspect `/tmp/rehearsal/browser-e2e/ingame-{800x600,1068x600,1280x720}.png` visually. *(Use a different `--port=<port>` if `8080` is busy.)*

#### 4c. Real OS `node:worker_threads` Multi-Worker Stress Drill

Runs `tests/realm-server/stress-multi-worker-driver.ts` (real OS worker threads sharing one 21.7 MB `SharedArrayBuffer`, periodic saves, dirty shutdown stat-spend flush, emits a single `STRESS_MULTI_WORKER_METRICS:` JSON line).

Supported env overrides:
- `REALM_STRESS_GAMES` — default `16`, allowed range `13..26` (must be `<= maxGamesPerWorker * maxWorkers`)
- `REALM_STRESS_MAX_GAMES_PER_WORKER` — default `6`, allowed range `1..32`
- `REALM_STRESS_MAX_WORKERS` — default `4`, allowed range `2..16`
- `REALM_STRESS_DURATION_MS` — default `2500`, allowed range `500..60000`
- `REALM_STRESS_PERIODIC_SAVE_MS` — default `1000`, allowed range `200..30000`

```bash
# 24 concurrent games across 4 real OS worker threads (6+6+6+6)
set -o pipefail
REALM_STRESS_GAMES=24 \
REALM_STRESS_MAX_GAMES_PER_WORKER=6 \
REALM_STRESS_MAX_WORKERS=4 \
REALM_STRESS_DURATION_MS=4000 \
REALM_STRESS_PERIODIC_SAVE_MS=1000 \
  $RUNNER tests/realm-server/stress-multi-worker-driver.ts \
  | tee /tmp/rehearsal/reports/stress-24g.log
```

Compare output against the verified Phase 7 baselines in [`cutover-runbook.md` §6.1](./cutover-runbook.md#61-verified-phase-7-benchmark-baselines).

#### 4d. Automated Realm Test Suite

```bash
npx vitest run \
  tests/realm-server/ \
  tests/server-host/realm-services-kernel-load.test.ts \
  tests/server-host/realm-join-113c.test.ts \
  tests/netproto/realm-api-flow.test.ts
```

**Pass criteria:** Bot roundtrip enters Act 1 and exits with empty `locks/` and valid `.d2s`; browser E2E exits `0` with clean screenshots across all 3 resolutions; stress driver reports `0` worker crashes, `0` storage errors, `0` protocol errors, `0` leftover locks, `100%` valid `.d2s`, and `0` steady-state tick overruns; all Vitest suites pass.

---

### Gate 5 — Backup Ring, Atomic `kickFirst` Save Import & Rollback Drill

Exercise save export, `409 CHAR_ONLINE` guard, pre-kick `.d2s` validation, atomic `pendingAdminHold -> admin_maintenance` handoff (`kickFirst: true`), backup ring listing, rollback, and `admin-audit.ndjson` verification against the running rehearsal daemon:

```bash
export TEST_CHAR="RehBotSorc"

# 5a. Export valid .d2s
curl -sf "http://127.0.0.1:9090/admin/api/saves/${TEST_CHAR}/export" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" \
  -o "/tmp/rehearsal/${TEST_CHAR}.d2s"

# 5b. Keep TEST_CHAR online in a background bot session
$RUNNER tools/d2-bot.ts join \
  --via=realm --url=http://127.0.0.1:8443 \
  --accounts-file=/tmp/rehearsal/bot-accounts.json \
  --account=rehbot1 --char="$TEST_CHAR" \
  --game=RehHoldDrill --create-game --idle=30 &
BOT_PID=$!
sleep 4

# 5c. Corrupt .d2s import MUST return 400 CORRUPT_SAVE and MUST NOT kick the online player
printf 'corrupt-bytes' | curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "http://127.0.0.1:9090/admin/api/saves/${TEST_CHAR}/import?kickFirst=true" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" \
  -H 'X-Admin-Actor: rehearsal-op' \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @-
# Confirm player is still listed online:
curl -sf http://127.0.0.1:9090/admin/api/players \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN"

# 5d. Valid import WITHOUT kickFirst while online -> MUST return 409 CHAR_ONLINE
D2S_B64=$(base64 -w0 "/tmp/rehearsal/${TEST_CHAR}.d2s")
curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "http://127.0.0.1:9090/admin/api/saves/${TEST_CHAR}/import" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" \
  -H 'X-Admin-Actor: rehearsal-op' \
  -H 'Content-Type: application/json' \
  -d "{\"d2sBase64\":\"${D2S_B64}\",\"kickFirst\":false,\"reason\":\"rehearsal guard check\"}"
# Expect: 409 with "code":"CHAR_ONLINE"

# 5e. Valid import WITH kickFirst: true -> atomic pendingAdminHold -> admin_maintenance handoff
#     (Note: raw request body is capped at maxSaveImportBytes = 32 KiB for BOTH JSON+base64 and
#      application/octet-stream; prefer application/octet-stream for saves > ~24 KiB.)
curl -sf -X POST "http://127.0.0.1:9090/admin/api/saves/${TEST_CHAR}/import" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" \
  -H 'X-Admin-Actor: rehearsal-op' \
  -H 'Content-Type: application/json' \
  -d "{\"d2sBase64\":\"${D2S_B64}\",\"kickFirst\":true,\"reason\":\"rehearsal atomic hold\"}"
# Expect: {"ok":true,"charName":"RehBotSorc","kicked":true,...,"backupVersionId":"<ts15>-<seq6>-admin_import.d2s",...}
wait "$BOT_PID" 2>/dev/null || true

# 5f. List backup ring (newest-first, bounded to maxBackupsPerChar=20 by default)
BACKUPS_JSON=$(curl -sf "http://127.0.0.1:9090/admin/api/saves/${TEST_CHAR}/backups" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN")
echo "$BACKUPS_JSON"
VERSION_ID=$(echo "$BACKUPS_JSON" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).backups[0].versionId)')

# 5g. Roll back to backup snapshot (accepts versionId or backupId; writes pre_rollback snapshot; refreshes ladder)
curl -sf -X POST "http://127.0.0.1:9090/admin/api/saves/${TEST_CHAR}/rollback" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" \
  -H 'X-Admin-Actor: rehearsal-op' \
  -H 'Content-Type: application/json' \
  -d "{\"versionId\":\"${VERSION_ID}\",\"kickFirst\":false,\"reason\":\"rehearsal rollback\"}"

# 5h. Verify audit log permissions (dir 700, file 600), JSONL fields, and zero secret leaks
stat -c '%a %n' "$OUT_DATA/audit" "$OUT_DATA/audit/admin-audit.ndjson"
# Expect: 700 .../audit  and  600 .../admin-audit.ndjson
curl -sf "http://127.0.0.1:9090/admin/api/audit?limit=10" \
  -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN"
! grep -qF -e 'NewCaseSensitive!99' -e "$REHEARSAL_ADMIN_TOKEN" -e "$D2S_B64" "$OUT_DATA/audit/admin-audit.ndjson" \
  && echo "OK: zero secrets or raw base64 leaked to admin-audit.ndjson"
```

**Pass criteria:** Corrupt save rejected with `400` without kicking player; online import without `kickFirst` returns `409 CHAR_ONLINE`; `kickFirst: true` returns `kicked: true` and a `backupVersionId` with zero lingering lock; rollback restores target version and creates a `pre_rollback` backup; `audit/` is `0700`, `admin-audit.ndjson` is `0600`, every mutating call is durably recorded with `{ ts, actor, method, path, params, ok, statusCode, summary }`, and zero passwords/tokens/raw base64 appear in the audit log.

---

### Gate 6 — Process Crash Recovery Drill (`SIGKILL`)

Simulate an ungraceful process death while a character is actively in-game, verify `recoverStaleLocks(currentBootId)` cleans stale `bootId` locks and orphan `*.tmp.*` files (and restores from `backups/` if live `.d2s` is corrupt), and verify immediate rejoin:

```bash
# 6a. Enter a game in the background
$RUNNER tools/d2-bot.ts join \
  --via=realm --url=http://127.0.0.1:8443 \
  --accounts-file=/tmp/rehearsal/bot-accounts.json \
  --account=rehbot1 --char="$TEST_CHAR" \
  --game=RehCrashDrill --create-game --idle=60 &
BOT_PID=$!
sleep 4

# 6b. Confirm live ingame lock file exists on disk
cat "$OUT_DATA/locks/rehbotsorc.lock.json"
# Expect: "state": "ingame", "bootId": "realm-..."

# 6c. Hard-kill the daemon process group (simulates power loss / OOM kill; hits both `tsx` and child `node`)
kill -9 -- -"$DAEMON_PID"
for _ in $(seq 1 50); do
  kill -0 -- -"$DAEMON_PID" 2>/dev/null || break
  sleep 0.1
done
wait "$BOT_PID" 2>/dev/null || true

# Verify daemon port is down and stale lock persists after SIGKILL
! curl -sf http://127.0.0.1:8443/api/v1/health >/dev/null 2>&1 && echo "OK: daemon stopped"
test -f "$OUT_DATA/locks/rehbotsorc.lock.json" && echo "OK: stale lock present"

# 6d. (Optional corrupt-live test) Copy dataDir and corrupt live .d2s to confirm automatic backup restore
cp -a "$OUT_DATA" /tmp/rehearsal/realm-data-corrupt-test
printf 'BROKEN' > /tmp/rehearsal/realm-data-corrupt-test/chars/rehbotsorc.d2s
touch /tmp/rehearsal/realm-data-corrupt-test/chars/rehbotsorc.d2s.tmp.99999.1.deadbeef

# 6e. Restart daemon on the crashed dataDir
#     (Use --data-dir="$OUT_DATA" and check "$OUT_DATA/locks/" if optional step 6d was skipped.)
RECOVERY_DATA="/tmp/rehearsal/realm-data-corrupt-test"
rm -f /tmp/rehearsal/reports/daemon.pid
setsid sh -c 'echo "$$" > /tmp/rehearsal/reports/daemon.pid; exec "$@"' _ \
  env REALM_ADMIN_TOKEN="$REHEARSAL_ADMIN_TOKEN" \
  "$RUNNER" realm-server/index.ts \
  --host=127.0.0.1 --port=8443 --dev-no-tls \
  --data-dir="$RECOVERY_DATA" \
  --drlg-dir=public/act-packs/tiles \
  --admin-host=127.0.0.1 --admin-port=9090 \
  > /tmp/rehearsal/reports/recovery.out.jsonl \
  2> /tmp/rehearsal/reports/recovery.err.jsonl < /dev/null &
until [ -s /tmp/rehearsal/reports/daemon.pid ]; do sleep 0.05; done
export DAEMON_PID="$(cat /tmp/rehearsal/reports/daemon.pid)"
sleep 3

# Confirm startup recovery cleaned orphan temp, restored latest valid backup, and unlinked stale lock
grep -E "Recovered stale|Completed startup storage recovery" \
  /tmp/rehearsal/reports/recovery.out.jsonl /tmp/rehearsal/reports/recovery.err.jsonl
ls -la "$RECOVERY_DATA/locks/"
# Expect: empty locks/

# 6f. Confirm character immediately rejoins cleanly and saves
$RUNNER tools/d2-bot.ts join \
  --via=realm --url=http://127.0.0.1:8443 \
  --accounts-file=/tmp/rehearsal/bot-accounts.json \
  --account=rehbot1 --char="$TEST_CHAR" \
  --game=RehPostCrash --create-game --idle=3
```

**Pass criteria:** `recoverStaleLocks` logs `Recovered stale ingame lock for "RehBotSorc" ... and restored backup <versionId>` and `Completed startup storage recovery` (`cleanedTempFiles >= 1`, `recoveredLockCount >= 1`), `locks/` is empty, and `RehBotSorc` rejoins cleanly. *(For single-worker crash isolation while the daemon stays up, see `tests/realm-server/worker-crash-recovery.test.ts`.)*

---

### Gate 7 — Admin UI & Security Header Smoke Check

If rehearsing on a remote staging host, open a localhost-only SSH tunnel (never expose port `9090` publicly):

```bash
ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<REHEARSAL_HOST>
```

Run automated header & auth checks:

```bash
# 7a. Redirects from / and /admin -> 302 /admin/
curl -sI http://127.0.0.1:9090/ | grep -iE '^(HTTP/|location:)'
curl -sI http://127.0.0.1:9090/admin | grep -iE '^(HTTP/|location:)'

# 7b. Mandatory security headers present on UI and API (and NO wildcard CORS)
curl -sI http://127.0.0.1:9090/admin/ | grep -iE \
  '^(content-security-policy|referrer-policy|x-content-type-options|cache-control|x-frame-options|access-control-allow-origin):'
# Expect:
#   Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'
#   Referrer-Policy: no-referrer
#   X-Content-Type-Options: nosniff
#   Cache-Control: no-store
#   X-Frame-Options: DENY
#   (NO Access-Control-Allow-Origin header)

# 7c. Missing token, wrong token, and ?token= query param all return 401 with WWW-Authenticate: Bearer
curl -s -o /dev/null -w "missing=%{http_code}\n" http://127.0.0.1:9090/admin/api/status
curl -s -o /dev/null -w "wrong=%{http_code}\n" -H "Authorization: Bearer invalid" http://127.0.0.1:9090/admin/api/status
curl -s -o /dev/null -w "query=%{http_code}\n" "http://127.0.0.1:9090/admin/api/status?token=${REHEARSAL_ADMIN_TOKEN}"
# Expect: 401 for all three (note: 30 failed attempts/min triggers 429 + Retry-After)

# 7d. Valid Bearer token returns 200 with full status snapshot
curl -sf -H "Authorization: Bearer $REHEARSAL_ADMIN_TOKEN" http://127.0.0.1:9090/admin/api/status
```

Open `http://127.0.0.1:9090/admin/` in a browser, enter `$REHEARSAL_ADMIN_TOKEN`, and confirm:
1. All **7 tabs** load cleanly with no console errors: **Status**, **Rooms**, **Players**, **Saves**, **Broadcast**, **Accounts**, **Audit Log** (`GET /favicon.ico` returns `204 No Content`; note `GET /admin/api/accounts` scans account JSON files on disk — expect ~`1.4s` for ~`2,800` accounts).
2. Browser DevTools Network tab shows **zero external URLs / CDN requests** (100% self-contained single-file HTML).
3. Graceful shutdown succeeds cleanly:
   ```bash
   # `tsx` forwards SIGTERM cleanly to its child `node` daemon; poll with `kill -0` because
   # `wait` only tracks direct children (after `setsid` forks under interactive `set -m`).
   kill -TERM "$DAEMON_PID"
   for _ in $(seq 1 150); do
     kill -0 "$DAEMON_PID" 2>/dev/null || break
     sleep 0.1
   done
   grep "Realm server stopped cleanly" /tmp/rehearsal/reports/recovery.out.jsonl
   ```

Clean up rehearsal scratch files once reports are archived (`rm -rf /tmp/rehearsal/realm-data* /tmp/rehearsal/synth-pvpgn`).

---

## 6. Rehearsal Sign-Off Table

Complete and archive this table before approving production cutover.

| Field | Value |
| --- | --- |
| Rehearsal Date (UTC) | `YYYY-MM-DD HH:MM UTC` |
| Commit SHA Tested | `<git rev-parse --short HEAD>` |
| Runtime (`node -v` / `tsx`) | `v24.x` (`node` or `tsx`) |
| PvPGN Snapshot Timestamp & SHA-256 | `<timestamp>` / `<sha256>` (or `Synthetic 3k`) |
| Operator | `<name / handle>` |
| Import Duration (dry-run / real) | `<sec>` / `<sec>` |
| Output Disk Footprint / Inodes | `<MiB>` / `<inodes>` |
| `accountsImported` / `malformedAccountsSkipped` / `duplicateAccountsSkipped` | `<n>` / `<n>` / `<n>` |
| `charsImported` (`newbieSavesConverted`) / `orphanSavesSkipped` / `missingSavesSkipped` / `corruptSavesSkipped` | `<n>` (`<n>`) / `<n>` / `<n>` / `<n>` |
| `missingAccountCharsSkipped` / `malformedCharinfoSkipped` / `invalidCharNamesSkipped` / `duplicateCharsSkipped` | `<n>` / `<n>` / `<n>` / `<n>` |
| `ladderEntries` / `ladderFilesParsed` | `<n>` / `[...]` |
| Gate 1 (Counts, Dry-Run Parity, Zero Source Mutation, Idempotency) | `PASS / FAIL` |
| Gate 2 (100% Checksum + Parse + Kernel Load + 56-Combo Suite) | `PASS / FAIL` |
| Gate 3 (`xsha1-v1 -> scrypt-v1` Upgrade + Reset + Ban) | `PASS / FAIL` |
| Gate 4 (Bot + Browser 3-Res E2E + Multi-Worker Stress + Vitest) | `PASS / FAIL` |
| Gate 5 (Backup Ring + `409 CHAR_ONLINE` + `kickFirst` + Rollback + Audit `0600`) | `PASS / FAIL` |
| Gate 6 (`SIGKILL` Crash Recovery + Corrupt-Live Restore) | `PASS / FAIL` |
| Gate 7 (Admin UI 7 Tabs + Security Headers + `401` Auth + Graceful `SIGTERM`) | `PASS / FAIL` |
| Open Exceptions / Notes | `<none or explain every skipped record>` |
| **Go / No-Go Decision** | **`GO / NO-GO`** |
| Approver & Timestamp | `<name / handle>` — `YYYY-MM-DD HH:MM UTC` |
