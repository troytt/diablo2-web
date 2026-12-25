# Closed-Realm Server Rollback Plan

> **CORE ZERO-DATA-LOSS INVARIANT**
>
> During cutover ([`cutover-runbook.md`](./cutover-runbook.md)), the legacy PvPGN (`bnetd`, `d2cs`, `d2dbs`), Wine `D2GS` binaries, configs, and frozen `/srv/pvpgn/var/` tree are **NEVER deleted or overwritten**. Meanwhile, `realm-server/` persists authentic stock 1.13c v96 `.d2s` files (`magic = 0xaa55aa55`, `version = 96`, validated checksum before every overwrite) with an automatic 20-version backup ring per character (`<dataDir>/backups/<safeKey>/`).
>
> **Production Safety:** Do NOT execute rollback actions on production without explicit approval from the designated Incident Commander / owner.

---

## 1. Rollback Scenarios at a Glance

| Scenario | When to Use | Data Export Needed? | Estimated RTO |
| --- | --- | --- | --- |
| **Scenario A — Instant Rollback (T+0)** | Smoke test fails or traffic was never opened (zero live player writes after cutover). | **No** — frozen `/srv/pvpgn/var/` is already exact. | ~2–5 min |
| **Scenario B — Rollback After Live Writes (T > 0)** | Systemic failure discovered after players logged in and saved progress in `realm-server`. | **Yes** — validate & delta-export modified `.d2s` saves from `/srv/d2-realm/data/chars/` back to `/srv/pvpgn/var/charsave/` (see [§3](#3-scenario-b-compatibility-matrix) & [§4 Step 4](#step-4-scenario-b-only-delta-export-validated-d2s-saves-to-pvpgn)). | ~10–25 min |
| **Scenario C — Single-Character Recovery (No Full Rollback)** | Only 1 to a few characters have bad/corrupt save state while the realm is otherwise healthy. | **No** — restore from `<dataDir>/backups/<safeKey>/` via Admin API `rollback` / `import` (see [§5](#5-scenario-c--single-character-save-recovery-no-full-rollback)). | < 2 min |
| **Client-Side Escape Hatch (Dual-Stack / Staging)** | Testing or selectively directing a browser back to legacy BNCS/MCP while both stacks are reachable. | **No** — open `play.html?transport=legacy-bncs` (see [§4 Step 6](#step-6-restore-legacy-reverse-proxy--client-routing)). | Immediate |
| **Scenario D — SQLite → File Storage Rollback** | Rolling back a `--storage=sqlite` Control Plane (or single-node SQLite server) to `FileRealmStorage` (`--storage=file`). | **Yes** — reverse-export via `migrate-file-to-sqlite.ts --reverse` with mandatory SHA-256 verification (see [§8](#8-scenario-d--sqlite--file-storage-rollback)). | ~5–10 min |
| **Scenario E — Multi-Node Cluster Rollback / Litestream PITR** | Falling back from `1 Control Plane + N Game Nodes` to single-node `--role=all`, or recovering a corrupted/lost Control Plane DB via `deploy/restore-from-litestream.sh`. | **Optional** — PITR restore from Litestream S3/OSS replica with automatic `+1000` `fencing_epoch` bump (see [§9](#9-scenario-e--multi-node-cluster-rollback--litestream-pitr-recovery)). | ~5–15 min |

---

## 2. Explicit Rollback Triggers

The Incident Commander initiates rollback when **any Critical trigger** below fires and cannot be mitigated immediately without risking player data:

| Severity | Trigger Condition | Exact Signal / Source | Observation Window | Action / Owner |
| --- | --- | --- | --- | --- |
| **CRITICAL** | Worker crash loop / circuit breaker tripped | Structured log `alert: "WORKER_RESPAWN_HALTED"` (`consecutiveCrashCount >= maxConsecutiveWorkerCrashes`, default `5`; exponential backoff `50 ms → 30,000 ms`, reset after `workerHealthyResetMs = 10,000 ms`), `alert: "WORKER_RESPAWN_FAILED"`, or repeated `systemd` daemon restarts. | Immediate (circuit breaker) or `>= 3` restarts in 10 min | Freeze traffic & roll back. **Owner:** Incident Commander. |
| **CRITICAL** | Persistent character save failure or `.d2s` corruption | Log `alert: "SAVE_FAILURE"` (1 initial + 3 retries `[50, 200, 500] ms` exhausted), `alert: "CORRUPT_SAVE_NO_BACKUP"`, recurring `status.storageErrorCount > 0`, or any live `.d2s` failing `verifyD2sChecksum` / `tryReadD2sSave113c`. | Immediate (confirmed non-transient disk/code bug) | Freeze traffic immediately to stop further dirty state & roll back. **Owner:** Incident Commander. |
| **CRITICAL** | Sustained steady-state tick overrun storm | `Δstatus.totalOverrunCount / ΔtickHistogram.tickCount > 10%` or `status.tickHistogram.p95Ms > 40 ms` sustained **outside** cold-start room-creation ramp-up, with player-visible lag or cascading `1008` outbound-buffer disconnects. | Sustained `> 5 min` (cannot be relieved by restart/tuning) | Roll back if scaling/config mitigation does not resolve. **Owner:** Incident Commander + Ops Lead. |
| **CRITICAL** | Auth / legacy password migration regression | Widespread `401 INVALID_CREDENTIALS` on verified migrated `xsha1-v1` accounts, or post-upgrade `scrypt-v1` login lockout across casing variants. | `>= 3` independently verified legacy accounts | Roll back immediately (pre-cutover `passhash1` in frozen `var/users/` is unaffected). **Owner:** Incident Commander. |
| **CRITICAL** | Systemic stuck character locks | Players blocked with `409 CHARACTER_LOCKED` (or admin `409 CHAR_LOCKED`/`CHAR_ONLINE`) that fail to release after clean leave, game close, or `recoverStaleLocks` on restart. | Affecting multiple players for `> 5 min` | Roll back & preserve `locks/` evidence. **Owner:** Incident Commander. |
| **CRITICAL** | Unrecoverable security incident or broken client login/entry | Unauthorized access, active exploit, or `play.html` unable to log in / enter Act 1 after traffic switch. | Immediate | Enable maintenance page immediately; roll back once legacy safety confirmed. **Owner:** Incident Commander + Owner. |
| **HIGH** *(evaluate first)* | Isolated single worker crash (`WORKER_CRASH` + clean `WORKER_CRASH_RECOVERED`) or `CORRUPT_SAVE_RESTORED` | Single event in logs; replacement worker healthy `> 10 s`; affected players rejoin cleanly. | Monitor 15–30 min | Do **not** auto-rollback on a single recovered crash; investigate logs and escalate to rollback if repeating. |
| **CRITICAL** *(Cluster)* | Zero online Game Nodes or widespread lease/epoch fencing storm | Prometheus `d2_realm_cluster_nodes{state="online"} == 0`, sustained `LEASE_EXPIRY_ACTIVE_KICK` / `409 STALE_EPOCH` across healthy nodes, or repeated `:9443` RPC disconnects preventing players from joining or saving. | `> 2 min` sustained across all Game Nodes | Drain affected Game Nodes; if cluster RPC/network fault persists, execute **Scenario E** fallback to single-node `--role=all` or Litestream PITR recovery. |
| **CRITICAL** *(SQLite / Litestream)* | SQLite integrity error or unbounded WAL growth | `PRAGMA integrity_check` failure, recurring `STORAGE_ERROR`, or `/srv/d2-realm/data/realm.sqlite-wal` growing unbounded while `d2-realm-litestream.service` fails to replicate. | Immediate (integrity) or `> 15 min` unchecked WAL growth | Freeze traffic; stop `d2-realm.service` and run `restore-from-litestream.sh --verify-only` (on a live database a `"walPresent": true` report can be a false alarm), restore from Litestream PITR (**Scenario E**), or roll back to `FileRealmStorage` (**Scenario D**). |

---

## 3. Scenario B Compatibility Matrix

Because `realm-server/` writes authentic stock 1.13c v96 `.d2s` files, progress for pre-existing characters rolls back cleanly. The table below documents **every case honestly — including items that cannot be reversed automatically**:

| Data Category | Rollback Behavior | Operator Action Required |
| --- | --- | --- |
| **Pre-existing character modified on `realm-server` (`.d2s` 765–8,192 B)** | **Directly compatible.** Authentic 1.13c v96 `.d2s` readable directly by PvPGN `d2dbs` / Wine `D2GS`. | Exported automatically by Step 4 script after checksum + parse + name + size checks. |
| **Pre-existing character with `.d2s` > 8,192 B (`0x2000`)** | **Quarantined.** `realm-server` allows up to `MAX_REALM_D2S_BYTES = 32,768` B, whereas stock 1.13c `d2dbs` expects `<= 8,192` B (`0x2000`). | Never overwrite blindly; script flags these in `oversizedQuarantined` for manual inspection (keep pre-cutover save or trim offline). |
| **Newly created character (post-cutover)** | **Not automatic.** Exists in `<dataDir>/chars/` (`/srv/d2-realm/data/chars/`, `.d2s` + `.meta.json`), but has **no** 192-byte `var/charinfo/<acct>/<char>` (`t_d2charinfo_file`, magic `0x12345678`, version `0x00010000`, plus 34-byte portrait `@0x70..0x91`). | Script lists these in `newCharsManual`. Either generate valid 192-byte `charinfo` records and test offline with `d2cs`, or preserve their `.d2s` for manual admin restoration / re-cutover. |
| **Character upgraded Classic → Expansion or deleted post-cutover** | Frozen `var/charinfo/` still reflects pre-cutover status/presence. | Inspect `meta.updatedAt > CUTOVER_EPOCH_MS` and deleted characters; remove stale `var/charinfo/<acct>/<char>` entries or let `d2dbs` resync on next save. |
| **Pre-existing account auto-upgraded `xsha1-v1 → scrypt-v1` on login** | **Zero impact.** Frozen `/srv/pvpgn/var/users/<acct>` still holds the player's original `BNET\acct\passhash1`, matching the exact same password. | None. |
| **Pre-existing account whose password was reset post-cutover** | **`scrypt-v1` is irreversible** — cannot be converted back into legacy `xsha1-v1`. Frozen `var/users/` still holds the *pre-cutover* `passhash1`. | Extract all `/reset-password` entries from `audit/admin-audit.ndjson`; notify affected users (or reset via legacy PvPGN admin command / `chpass`, especially if reset was for compromise). |
| **Newly registered account (post-cutover)** | **`scrypt-v1` is irreversible** and account does not exist in frozen `var/users/`. | List accounts with `createdAt >= CUTOVER_EPOCH_MS`; notify players to re-register on legacy PvPGN (or provision temp password via admin). |
| **Account banned / unbanned post-cutover** | Frozen `var/users/` does not contain post-cutover ban mutations. | Extract `/ban` and `/unban` entries from `audit/admin-audit.ndjson` and re-apply `BNET\auth\lock = "true"` / `"false"` on legacy PvPGN **before reopening traffic**. |
| **Ladder (`var/ladders/ladder.{D2DV,D2XP}`)** | Frozen snapshot remains intact; post-cutover XP deltas are not written back directly into binary `d2ladder`. | Restarting `d2dbs` + `d2cs` serves the frozen ladder and updates entries as players save games (or trigger your legacy `d2dbs` ladder rebuild). |
| **Active session tokens** | Not compatible with BNCS; `persistSessions` defaults to `false`. | None — all players simply re-log into legacy Battle.net. |

---

## 4. Step-by-Step Rollback Procedure

### Step 1: Broadcast Urgent Rollback Notice

If the Admin listener (`127.0.0.1:9090`) is responsive and players are connected, announce the rollback globally (delivers real-DLL `S2C 0x26` to all in-game rooms + lobby `/ws/chat`):

```bash
# Strip only the first '=' so base64 trailing '=' padding is preserved
ADMIN_TOK=$(sudo awk '/^REALM_ADMIN_TOKEN=/{sub(/^REALM_ADMIN_TOKEN=/,""); print; exit}' /etc/d2-realm/realm.env)
test -n "$ADMIN_TOK"

curl -sf -X POST http://127.0.0.1:9090/admin/api/broadcast \
  -H "Authorization: Bearer ${ADMIN_TOK}" \
  -H 'X-Admin-Actor: <operator>' \
  -H 'Content-Type: application/json' \
  -d '{"scope":"global","message":"Emergency maintenance starting in 60 seconds. Please Save & Exit now."}'

unset ADMIN_TOK
```

- Wait 60–120 seconds for voluntary Save & Exit **unless** active data corruption or a security incident requires immediate stop (in which case proceed directly to Step 2).

### Step 2: Put Reverse Proxy in Maintenance Mode

Switch Nginx to serve a maintenance `503` response (stopping new HTTP requests and WebSocket upgrades cleanly) and reload:

```bash
sudo ln -sfn /etc/nginx/sites-available/<maintenance-vhost> /etc/nginx/sites-enabled/<realm-vhost>
sudo nginx -t && sudo systemctl reload nginx
```

### Step 3: Gracefully Stop `d2-realm.service` & Preserve Evidence

`systemctl stop d2-realm` sends `SIGTERM`, triggering the full graceful drain (`admin.close` + audit flush → `shutdownAllGames` → `saveCoordinator.flushAll` → `scheduler.shutdown` → late save drain → `releaseAllOwnedLocks` → HTTP/WS close):

```bash
sudo systemctl stop d2-realm.service
sudo systemctl disable d2-realm.service   # Prevent accidental restart on reboot

# Verify clean shutdown & zero failed/timed-out shutdown saves
sudo journalctl -u d2-realm -n 100 --no-pager \
  | grep -E 'Realm server stopped cleanly|Shutdown save flush timed out|SAVE_FAILURE|CORRUPT_SAVE'

# Check for any un-drained lock files (MUST be empty for clean Scenario B export!)
sudo ls -la /srv/d2-realm/data/locks/
```

> **If any `*.lock.json` remains in `locks/`:** do **not** delete it blindly — record the character name(s) and check `journalctl` for failed saves. Inspect the character's live `.d2s` and latest backup in `backups/<safeKey>/` before deciding which version to export in Step 4.

**Archive complete post-mortem evidence BEFORE modifying anything:**

```bash
set -o pipefail
export ROLLBACK_TS="$(date -u +%Y%m%dT%H%M%SZ)"
sudo journalctl -u d2-realm --since "24 hours ago" --no-pager \
  | sudo tee "/srv/backups/realm-journal-${ROLLBACK_TS}.log" > /dev/null
sudo tar -czf "/srv/backups/realm-data-rollback-${ROLLBACK_TS}.tar.gz" \
  -C /srv/d2-realm data
sudo sha256sum \
  "/srv/backups/realm-data-rollback-${ROLLBACK_TS}.tar.gz" \
  "/srv/backups/realm-journal-${ROLLBACK_TS}.log" \
  | sudo tee "/srv/backups/realm-rollback-evidence-${ROLLBACK_TS}.sha256"
```

- **If Scenario A (zero live player writes):** Skip Step 4 and go straight to [Step 5](#step-5-start-legacy-pvpgn--wine-d2gs-in-clean-order).

### Step 4 (Scenario B Only): Delta-Export Validated `.d2s` Saves to PvPGN

#### 4a. Snapshot Frozen `var/charsave/` Before Touching It

```bash
sudo cp -a /srv/pvpgn/var/charsave "/srv/backups/pvpgn-charsave-frozen-${ROLLBACK_TS}"
```

#### 4b. Audit Post-Cutover Account Changes & Bans

Substitute `CUTOVER_EPOCH_MS` recorded in [`cutover-runbook.md` §4 Step 4e](./cutover-runbook.md#step-4-t6m--t12m-final-dry-run--production-import) (stored in `/srv/backups/cutover-reports/cutover-epoch-<CUTOVER_TS>.txt`):

```bash
set -o pipefail
export CUTOVER_EPOCH_MS="<CUTOVER_EPOCH_MS_FROM_TICKET>"

# List newly registered accounts (pass CUTOVER_EPOCH_MS via argv — sudo env_reset drops env vars!)
# Cross-checks against frozen /srv/pvpgn/var/users/ and checks scrypt-v1 without caseInsensitiveLegacy
# so migrated accounts lacking legacy ctime are never misclassified.
sudo node -e '
  const fs = require("node:fs"), path = require("node:path");
  const cutoff = Number(process.argv[1]);
  if (!Number.isFinite(cutoff) || cutoff <= 0) throw new Error("Invalid CUTOVER_EPOCH_MS argument");
  const legacyUsers = new Set();
  const pvpgnUsersDir = "/srv/pvpgn/var/users";
  if (fs.existsSync(pvpgnUsersDir)) {
    for (const f of fs.readdirSync(pvpgnUsersDir)) {
      const st = fs.lstatSync(path.join(pvpgnUsersDir, f));
      if (!st.isSymbolicLink() && st.isFile()) {
        legacyUsers.add(f.toLowerCase());
        const txt = fs.readFileSync(path.join(pvpgnUsersDir, f), "utf8");
        const m = /^"BNET\\{1,2}acct\\{1,2}username"\s*=\s*"((?:\\.|[^"\\])+)"/im.exec(txt.replace(/^\uFEFF/, ""));
        if (m) legacyUsers.add(m[1].replace(/\\([\\"])/g, "$1").trim().toLowerCase());
      }
    }
  }
  const dir = "/srv/d2-realm/data/accounts";
  const created = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const full = path.join(dir, f);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const rec = JSON.parse(fs.readFileSync(full, "utf8"));
    const absentInLegacy = !legacyUsers.has(String(rec.username).trim().toLowerCase());
    const isModernScrypt = rec.passwordHash?.scheme === "scrypt-v1" && !rec.passwordHash?.caseInsensitiveLegacy;
    if (absentInLegacy || (rec.createdAt >= cutoff && isModernScrypt)) {
      created.push({
        username: rec.username,
        createdAt: new Date(rec.createdAt).toISOString(),
        banned: rec.banned,
        absentInLegacy,
        isModernScrypt,
      });
    }
  }
  console.log("New accounts:", JSON.stringify(created, null, 2));
' "$CUTOVER_EPOCH_MS" | sudo tee "/srv/backups/rollback-new-accounts-${ROLLBACK_TS}.txt"

# List successful ("ok":true) post-cutover admin bans, unbans, and password resets with decoded params.username
sudo node -e '
  const fs = require("node:fs");
  const p = "/srv/d2-realm/data/audit/admin-audit.ndjson";
  if (!fs.existsSync(p)) process.exit(0);
  const re = /^\/admin\/api\/accounts\/[^/]+\/(ban|unban|reset-password)$/;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      const m = re.exec(e.path || "");
      if (m && e.ok === true) {
        console.log(JSON.stringify({ ts: e.ts, actor: e.actor, action: m[1], username: e.params?.username, reason: e.params?.reason, summary: e.summary }));
      }
    } catch {}
  }
' | sudo tee "/srv/backups/rollback-account-audit-${ROLLBACK_TS}.ndjson"
```

Re-apply any `"ok": true` post-cutover `ban` (or `unban`) mutations (using the decoded `username` field from `rollback-account-audit-*.ndjson`, not raw URL-encoded path segments) to `/srv/pvpgn/var/users/<account>` (`"BNET\\auth\\lock"="true"`, `"BNET\\auth\\lockreason"="..."`) before Step 5.

#### 4c. Run Validated Atomic Delta Export (Dry-Run First!)

The script below reads exact `meta.charName` / `meta.accountName` from `*.meta.json` (never relying on `%xx` filenames), rejects symlinks on both source and destination via `lstat()`, validates every `.d2s` with `verifyD2sChecksum()` + `tryReadD2sSave113c()` + embedded name match + stock 1.13c legacy `d2dbs` size cap (`0x2fd..0x2000`, i.e. 765–8,192 bytes), matches existing `var/charsave/` filenames case-insensitively, and writes via `O_CREAT|O_EXCL` temp file + `fsync` + atomic `rename()` + best-effort directory `fsync`.

```bash
mkdir -p /tmp/rollback
cat <<'EOF' > /tmp/rollback/export-d2s-to-pvpgn.mts
import { lstat, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

interface CharMetaSubset {
  readonly charName: string
  readonly accountName: string
  readonly updatedAt: number
}

const MIN_D2S_BYTES = 0x2fd // 765 B
const LEGACY_D2DBS_MAX_BYTES = 0x2000 // 8,192 B stock 1.13c d2dbs ceiling

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 ? process.argv[idx + 1] : undefined
}

async function bestEffortFsyncDir(dirPath: string): Promise<void> {
  let dh: Awaited<ReturnType<typeof open>> | null = null
  try {
    dh = await open(dirPath, 'r')
    await dh.sync()
  } catch {
    // Directory fsync unsupported on some virtual filesystems; ignore gracefully.
  } finally {
    if (dh !== null) await dh.close().catch(() => {})
  }
}

async function atomicWriteRegularTarget(targetPath: string, bytes: Uint8Array): Promise<void> {
  const targetStat = await lstat(targetPath)
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new Error(`Refusing to overwrite non-regular file or symlink: ${targetPath}`)
  }
  const tmpPath = `${targetPath}.rollback.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  const fh = await open(tmpPath, 'wx', 0o640)
  try {
    await fh.writeFile(bytes)
    await fh.sync()
  } catch (err) {
    await fh.close().catch(() => {})
    await unlink(tmpPath).catch(() => {})
    throw err
  }
  await fh.close()
  try {
    await rename(tmpPath, targetPath)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(
      'Usage: export-d2s-to-pvpgn.mts --since-ms <CUTOVER_EPOCH_MS> [--realm-data <dir>] [--pvpgn-var <dir>] [--apply]',
    )
    return
  }

  const realmDataDir = getArg('--realm-data') ?? '/srv/d2-realm/data'
  const pvpgnVarDir = getArg('--pvpgn-var') ?? '/srv/pvpgn/var'
  const sinceMs = Number(getArg('--since-ms') ?? '0')
  const apply = process.argv.includes('--apply')
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) {
    throw new Error('Provide --since-ms <CUTOVER_EPOCH_MS>')
  }

  const { getDefault113cItemDataTables, tryReadD2sSave113c, verifyD2sChecksum } = await import(
    pathToFileURL(resolve(process.cwd(), 'src/netproto/index.ts')).href,
  )

  const charsDir = join(realmDataDir, 'chars')
  const charsaveDir = join(pvpgnVarDir, 'charsave')
  const charinfoDir = join(pvpgnVarDir, 'charinfo')
  const tables = getDefault113cItemDataTables()

  // Index existing legacy charsave filenames deterministically & case-insensitively (skip symlinks).
  const legacySaveByLower = new Map<string, string>()
  for (const name of (await readdir(charsaveDir)).sort()) {
    const st = await lstat(join(charsaveDir, name)).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile()) continue
    const lower = name.toLowerCase()
    if (!legacySaveByLower.has(lower)) legacySaveByLower.set(lower, name)
    if (lower.endsWith('.d2s')) {
      const stem = lower.slice(0, -4)
      if (!legacySaveByLower.has(stem)) legacySaveByLower.set(stem, name)
    }
  }

  // Index existing legacy charinfo accounts/chars case-insensitively (skip symlinks).
  const legacyInfoChars = new Set<string>()
  for (const acct of (await readdir(charinfoDir).catch(() => [] as string[])).sort()) {
    const acctPath = join(charinfoDir, acct)
    const st = await lstat(acctPath).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue
    for (const ch of await readdir(acctPath)) {
      const chStat = await lstat(join(acctPath, ch)).catch(() => null)
      if (!chStat || chStat.isSymbolicLink() || !chStat.isFile()) continue
      legacyInfoChars.add(`${acct.toLowerCase()}:${ch.toLowerCase()}`)
    }
  }

  const exported: string[] = []
  const unchanged: string[] = []
  const newCharsManual: Array<{ charName: string; accountName: string; safeKey: string; sizeBytes: number }> = []
  const oversizedQuarantined: Array<{ charName: string; sizeBytes: number }> = []
  const corruptQuarantined: Array<{ charName: string; reason: string }> = []

  const entries = (await readdir(charsDir)).filter((f) => f.endsWith('.meta.json')).sort()
  let wroteAny = false
  for (const metaFile of entries) {
    const metaPath = join(charsDir, metaFile)
    const metaStat = await lstat(metaPath).catch(() => null)
    if (!metaStat || metaStat.isSymbolicLink() || !metaStat.isFile()) continue

    const safeKey = metaFile.slice(0, -'.meta.json'.length)
    const meta = JSON.parse(await readFile(metaPath, 'utf8')) as CharMetaSubset
    if (meta.updatedAt <= sinceMs) {
      unchanged.push(meta.charName)
      continue
    }

    const d2sPath = join(charsDir, `${safeKey}.d2s`)
    const d2sStat = await lstat(d2sPath).catch(() => null)
    if (!d2sStat || d2sStat.isSymbolicLink() || !d2sStat.isFile()) {
      corruptQuarantined.push({ charName: meta.charName, reason: 'missing or non-regular .d2s file' })
      continue
    }
    const d2sBuf = await readFile(d2sPath).catch(() => null)
    if (d2sBuf === null) {
      corruptQuarantined.push({ charName: meta.charName, reason: 'failed to read .d2s file' })
      continue
    }
    const bytes = new Uint8Array(d2sBuf.buffer, d2sBuf.byteOffset, d2sBuf.byteLength)
    if (bytes.byteLength < MIN_D2S_BYTES) {
      corruptQuarantined.push({ charName: meta.charName, reason: `too small (${bytes.byteLength} B)` })
      continue
    }
    if (bytes.byteLength > LEGACY_D2DBS_MAX_BYTES) {
      oversizedQuarantined.push({ charName: meta.charName, sizeBytes: bytes.byteLength })
      continue
    }
    if (!verifyD2sChecksum(bytes)) {
      corruptQuarantined.push({ charName: meta.charName, reason: 'bad .d2s checksum' })
      continue
    }
    const decoded = tryReadD2sSave113c(bytes, tables)
    if (!decoded.ok) {
      corruptQuarantined.push({ charName: meta.charName, reason: `parse failed: ${decoded.errorCode}: ${decoded.reason}` })
      continue
    }
    if (decoded.save.name.trim().toLowerCase() !== meta.charName.toLowerCase()) {
      corruptQuarantined.push({ charName: meta.charName, reason: `embedded name mismatch (${decoded.save.name})` })
      continue
    }

    const existingFile = legacySaveByLower.get(meta.charName.toLowerCase())
    const hasCharInfo = legacyInfoChars.has(`${meta.accountName.toLowerCase()}:${meta.charName.toLowerCase()}`)
    if (existingFile === undefined || !hasCharInfo) {
      newCharsManual.push({
        charName: meta.charName,
        accountName: meta.accountName,
        safeKey,
        sizeBytes: bytes.byteLength,
      })
      continue
    }

    if (apply) {
      await atomicWriteRegularTarget(join(charsaveDir, existingFile), bytes)
      wroteAny = true
    }
    exported.push(`${meta.charName} -> ${existingFile} (${bytes.byteLength} B)`)
  }

  if (wroteAny) {
    await bestEffortFsyncDir(charsaveDir)
  }

  console.log(
    JSON.stringify(
      {
        mode: apply ? 'APPLY' : 'DRY_RUN',
        sinceMs,
        exportedCount: exported.length,
        unchangedCount: unchanged.length,
        newCharsManualCount: newCharsManual.length,
        oversizedQuarantinedCount: oversizedQuarantined.length,
        corruptQuarantinedCount: corruptQuarantined.length,
        exported,
        newCharsManual,
        oversizedQuarantined,
        corruptQuarantined,
      },
      null,
      2,
    ),
  )
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
EOF

set -o pipefail
cd /opt/diablo2-web
RUNNER="${RUNNER:-./node_modules/.bin/tsx}"

# 1. Dry-run first — inspect report!
sudo "$RUNNER" /tmp/rollback/export-d2s-to-pvpgn.mts \
  --realm-data /srv/d2-realm/data \
  --pvpgn-var /srv/pvpgn/var \
  --since-ms "$CUTOVER_EPOCH_MS" \
  | sudo tee "/srv/backups/rollback-export-dryrun-${ROLLBACK_TS}.json"

# 2. Apply atomic reverse export once dry-run report is approved
sudo "$RUNNER" /tmp/rollback/export-d2s-to-pvpgn.mts \
  --realm-data /srv/d2-realm/data \
  --pvpgn-var /srv/pvpgn/var \
  --since-ms "$CUTOVER_EPOCH_MS" \
  --apply \
  | sudo tee "/srv/backups/rollback-export-apply-${ROLLBACK_TS}.json"

# 3. Restore exact legacy ownership & permissions expected by d2dbs
sudo chown -R <pvpgn-user>:<pvpgn-group> /srv/pvpgn/var/charsave
```

*(Note: if a character appears in `corruptQuarantined`, check `/srv/d2-realm/data/backups/<safeKey>/` for its newest valid `<ts15>-<seq6>-<reason>.d2s` snapshot before falling back to the pre-cutover save. Remember to remove `/tmp/rollback` after the incident is closed.)*

### Step 5: Start Legacy PvPGN + Wine `D2GS` in Clean Order

Start dependencies bottom-up (save daemon first, then realm controller, then Battle.net daemon, then game server & WS bridge) so `d2cs`/`d2dbs` reload caches and ladder state cleanly:

```bash
sudo systemctl start <d2dbs-service>
sleep 2
sudo systemctl start <d2cs-service>
sleep 2
sudo systemctl start <bnetd-service>
sleep 2
sudo systemctl start <d2gs-service>
sudo systemctl start <legacy-ws-bridge-service>

# Confirm all services active and listening (typical legacy ports: 6112, 6113, 6114, 4000, bridge)
sudo systemctl status <d2dbs-service> <d2cs-service> <bnetd-service> <d2gs-service> <legacy-ws-bridge-service> --no-pager
```

Inspect `d2dbs`, `d2cs`, `bnetd`, and `D2GS` logs to confirm healthy inter-service handshakes and clean ladder initialization.

### Step 6: Restore Legacy Reverse Proxy & Client Routing

1. **Reverse proxy:** restore the pre-cutover Nginx vhost (pointing back to the legacy WebSocket bridge) and deploy the pre-cutover client bundle (or set default `onlineTransport: 'legacy-bncs'` if the deployed bundle defaults to `'realm-api'`).
2. **Client-side escape hatch (dual-stack / cached clients):** the web client (`src/client/main.ts` + `src/client/settings/client-settings.ts`) honors the URL query override:
   ```text
   https://<REALM_DOMAIN>/play.html?transport=legacy-bncs
   ```
   *(Accepted values: `realm-api` or `legacy-bncs`; defaults to `DEFAULT_ONLINE_TRANSPORT = 'realm-api'`. Note: `ClientSettings.onlineTransport` also supports `'legacy-bncs'`.)*
3. Validate and reload Nginx:
   ```bash
   sudo ln -sfn /etc/nginx/sites-available/<legacy-vhost> /etc/nginx/sites-enabled/<realm-vhost>
   sudo nginx -t && sudo systemctl reload nginx
   ```
4. Remove the maintenance page (only after Step 7 pre-open checks succeed if testing via internal allowlist).

### Step 7: Post-Rollback Verification Checklist

- [ ] All legacy services (`d2dbs`, `d2cs`, `bnetd`, `D2GS`, legacy WS bridge) are `active (running)` with zero handshake errors.
- [ ] `d2-realm.service` is `inactive (dead)` and `disabled` (`ss -tlnp` confirms `:8443` and `:9090` are closed).
- [ ] Legacy account login succeeds (including an account whose password had upgraded to `scrypt-v1` on `realm-server` during cutover — confirm original `passhash1` still works).
- [ ] **Scenario B:** Log in with at least one exported character, enter a game, confirm post-cutover level/items/stats match the exported `.d2s`.
- [ ] Move/interact and Save & Exit; confirm `d2dbs` persists the new save cleanly with zero checksum or file-permission errors.
- [ ] Confirm any post-cutover account bans from `rollback-account-audit-*.ndjson` are active on legacy PvPGN.
- [ ] Confirm zero unexpected errors in legacy logs over a **30-minute active observation window**.
- [ ] Publish status update to players (explicitly informing any newly registered or password-reset accounts and any `newCharsManual` owners how to get support).

---

## 5. Scenario C — Single-Character Save Recovery (No Full Rollback)

When an issue affects only individual character save(s) and the realm daemon is healthy, recover directly from the per-character backup ring (`DEFAULT_MAX_BACKUPS_PER_CHAR = 20`) instead of rolling back the realm:

```bash
# Via localhost SSH tunnel (or directly on <PROD_HOST> against 127.0.0.1:9090)
# Strip only the first '=' so base64 trailing '=' padding is preserved
ADMIN_TOK=$(sudo awk '/^REALM_ADMIN_TOKEN=/{sub(/^REALM_ADMIN_TOKEN=/,""); print; exit}' /etc/d2-realm/realm.env)
test -n "$ADMIN_TOK"
CHAR="<CharName>"

# 1. Inspect current save validity & lock state
curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" \
  "http://127.0.0.1:9090/admin/api/saves/${CHAR}"

# 2. List backup snapshots (newest-first: <15-digit-ts>-<6-digit-seq>-<reason>.d2s)
curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" \
  "http://127.0.0.1:9090/admin/api/saves/${CHAR}/backups"

# 3. Roll back atomically (kickFirst: true arms pendingAdminHold -> admin_maintenance with zero unlock gap;
#    validates backup BEFORE kicking; snapshots valid current save with reason "pre_rollback"; refreshes ladder)
curl -sf -X POST "http://127.0.0.1:9090/admin/api/saves/${CHAR}/rollback" \
  -H "Authorization: Bearer ${ADMIN_TOK}" \
  -H 'X-Admin-Actor: <operator>' \
  -H 'Content-Type: application/json' \
  -d '{"versionId":"<VERSION_ID>","kickFirst":true,"reason":"incident single-char restore"}'

# Alternative: import a clean pre-cutover .d2s directly (raw binary supports full 32 KiB cap)
curl -sf -X POST "http://127.0.0.1:9090/admin/api/saves/${CHAR}/import?kickFirst=true&reason=pre-cutover-restore" \
  -H "Authorization: Bearer ${ADMIN_TOK}" \
  -H 'X-Admin-Actor: <operator>' \
  -H 'Content-Type: application/octet-stream' \
  --data-binary "@/srv/pvpgn/var/charsave/<legacy-charfile>"

unset ADMIN_TOK
```

---

## 6. Post-Incident & Forward-Fix Checklist

Before scheduling any second cutover attempt:

- [ ] Verify rollback evidence archive (`/srv/backups/realm-data-rollback-<TS>.tar.gz`), `audit/admin-audit.ndjson`, journald JSON logs, and all Scenario B delta-export JSON reports are safely archived off-host.
- [ ] Write a brief blameless post-mortem documenting root cause, trigger metric, timeline, player impact (`newCharsManual`, `oversizedQuarantined`, `corruptQuarantined`, new/reset accounts), and corrective action.
- [ ] Reproduce the failure deterministically in an isolated offline environment using the archived evidence (sanitized if needed).
- [ ] Implement the targeted fix plus automated regression test coverage; verify `npm run typecheck` (0 errors) and full `npx vitest run` suite pass.
- [ ] Re-run and re-sign the complete offline rehearsal ([`migration-rehearsal.md`](./migration-rehearsal.md)) against a fresh read-only PvPGN snapshot — explicitly adding a check for the failure mode that triggered rollback.
- [ ] Obtain fresh owner/operator Go/No-Go approval before starting a new maintenance window.

---

## 7. Rollback Execution Log

| Field | Value |
| --- | --- |
| Incident Date / Start Time (UTC) | `YYYY-MM-DD HH:MM UTC` |
| Scenario Executed | `A (Instant) / B (Delta Export) / C (Single-Char)` |
| Trigger Condition & Alert Code | `<e.g. SAVE_FAILURE / WORKER_RESPAWN_HALTED / ...>` |
| Incident Commander / Approver | `<name / handle>` |
| Cutover `CUTOVER_EPOCH_MS` | `<epoch ms>` |
| Evidence Archive Path & SHA-256 | `/srv/backups/realm-data-rollback-<TS>.tar.gz` / `<sha256>` |
| Lingering `locks/*.lock.json` on Stop | `<0 or list>` |
| Scenario B: `exported` / `newCharsManual` / `oversized` / `corrupt` | `<n>` / `<n>` / `<n>` / `<n>` |
| New Accounts / Password Resets / Bans Re-Applied | `<n>` / `<n>` / `<n>` |
| Legacy Service Restored Time (UTC) & Total RTO | `YYYY-MM-DD HH:MM UTC` (`<min>`) |
| 30-Min Post-Rollback Observation Result | `STABLE / FOLLOW-UP NEEDED` |
| Follow-Up Incident / Fix Ticket | `<link or ID>` |

---

## 8. Scenario D — SQLite → File Storage Rollback

Use this procedure if a server running `--storage=sqlite` must return to `FileRealmStorage` (`--storage=file`) while preserving 100% of live post-cutover player accounts, `.d2s` saves, 20-slot backup rings, `fencingEpoch` metadata, ladder entries, social lists, MOTD, and world events.

### Step 1: Drain & Stop Services in Safe Order

1. Broadcast urgent maintenance notice via `POST http://127.0.0.1:9090/admin/api/broadcast`, switch Nginx to maintenance `503`, and drain Game Nodes (if clustered) via `POST http://127.0.0.1:9090/admin/api/nodes/<nodeId>/drain`.
2. Stop `d2-realm.service` **first** (so final `.d2s` saves flush into SQLite WAL while Litestream is still alive), then stop `d2-realm-litestream.service`:
   ```bash
   sudo systemctl stop d2-realm.service
   sudo systemctl stop d2-realm-litestream.service
   ```
3. Archive the SQLite database (including `-wal` / `-shm` if present) BEFORE running reverse export:
   ```bash
   set -o pipefail
   export ROLLBACK_TS="$(date -u +%Y%m%dT%H%M%SZ)"
   sudo bash -eu -o pipefail -c '
     cd /srv/d2-realm/data
     files=(realm.sqlite)
     for f in realm.sqlite-wal realm.sqlite-shm; do [[ -e "$f" ]] && files+=("$f"); done
     exec tar -czf "$1" -- "${files[@]}"
   ' _ "/srv/backups/realm-sqlite-pre-rollback-${ROLLBACK_TS}.tar.gz"
   sudo sha256sum "/srv/backups/realm-sqlite-pre-rollback-${ROLLBACK_TS}.tar.gz" \
     | sudo tee "/srv/backups/realm-sqlite-pre-rollback-${ROLLBACK_TS}.sha256"
   ```

### Step 2: Reverse-Migrate SQLite → File (`migrate-file-to-sqlite.ts --reverse`)

`migrate-file-to-sqlite.ts --reverse` opens the source SQLite database strictly `{ readOnly: true }`, refuses migration if `character_locks` is non-empty (unless `--force-ignore-locks` is explicitly passed after verifying all game nodes/workers are stopped), writes a fresh `FileRealmStorage` tree into a non-overlapping target directory, and verifies 100% byte-for-byte SHA-256 and field parity:

```bash
set -o pipefail
cd /opt/diablo2-web
sudo install -d -m 0700 -o d2realm -g d2realm /srv/d2-realm/data-file-rollback

sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
  --from-dir /srv/d2-realm/data-file-rollback \
  --to-sqlite /srv/d2-realm/data/realm.sqlite \
  --reverse

# Optional standalone read-only verification
sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
  --from-dir /srv/d2-realm/data-file-rollback \
  --to-sqlite /srv/d2-realm/data/realm.sqlite \
  --reverse \
  --verify-only
```

### Step 3: Switch Configuration Back to `--storage=file` & Restart

1. Disable `d2-realm-litestream.service` (`sudo systemctl disable d2-realm-litestream.service`) so Litestream does not run against an inactive SQLite file.
2. Update `/etc/d2-realm/config.json`: set `"storage": "file"`, point `"dataDir"` to `/srv/d2-realm/data-file-rollback` (or swap the directories atomically while keeping `realm.sqlite` archived), and ensure `d2realm:d2realm` `0700` ownership.
3. Start `d2-realm.service`, run the Step 6 smoke checks in [`cutover-runbook.md`](./cutover-runbook.md), and reopen Nginx traffic.

---

## 9. Scenario E — Multi-Node Cluster Rollback & Litestream PITR Recovery

### 9.1 Fallback from Multi-Node (`1 Control Plane + N Game Nodes`) to Single-Node (`--role=all`)

When cluster RPC networking (`:9443`) or remote Game Node hosting experiences systemic failures, fall back cleanly to single-node mode on the Control Plane host (zero web-client changes — `--role=all` automatically returns `wsGamePath: "/ws/game"`):

1. Announce maintenance and place Nginx in `503` maintenance mode.
2. Drain and stop all Game Nodes (`POST /admin/api/nodes/<nodeId>/drain` with `{"enabled":true,"reason":"cluster rollback"}`, then `sudo systemctl stop d2-realm.service` on each Game Node).
3. Stop Control Plane `d2-realm.service` (keep `d2-realm-litestream.service` running if remaining on `--storage=sqlite`, or execute [Scenario D](#8-scenario-d--sqlite--file-storage-rollback) to also return to `--storage=file`).
4. On the Control Plane host:
   - Ensure the 5-Act DRLG bundle is present at `/opt/diablo2-web/public/act-packs/tiles`.
   - Update `/etc/d2-realm/config.json`: set `"role": "all"`, restore `"drlgBundleDir": "/opt/diablo2-web/public/act-packs/tiles"`, and tune `"maxWorkers"` / `"maxGamesPerWorker"` for single-host CPU/RAM.
   - Switch Nginx from `d2-realm-cluster.conf` back to single-node `deploy/nginx-d2-realm.conf` (`/ws/(chat|game)` -> `127.0.0.1:8443`), run `sudo nginx -t`, and start `d2-realm.service`.
5. Run health, login, Act 1 join, and Save & Exit smoke checks, then reopen Nginx traffic.

### 9.2 Control Plane Database Loss or Corruption — Litestream PITR Restore

When the Control Plane SQLite database is lost, corrupted, or must be rewound to a point in time before an incident:

1. **Isolate & verify first:**
   - Stop Control Plane `d2-realm.service` and `d2-realm-litestream.service`, and stop (or partition-isolate) Game Nodes.
   - If the local SQLite file still exists, inspect it strictly read-only before overwriting (opens `{ readOnly: true }`, zero writes):
     ```bash
     sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
       --verify-only \
       --db /srv/d2-realm/data/realm.sqlite
     ```
     `--verify-only` is only conclusive with the service stopped, as it is here. If the report carries `"walPresent": true` and a `"warning"`, a `-wal` file was present and the check ran on a temporary copy; a failure seen while the server was still writing must be repeated after stopping it.
2. **Restore & advance global `fencing_epoch` (+1000):**
   - Run `deploy/restore-from-litestream.sh` (pass `--timestamp <RFC3339>` for PITR, or omit `--timestamp` for the newest replicated state; pass `--prepare-existing` if preparing an already-restored offline SQLite file):
     ```bash
     sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
       --config /etc/d2-realm/litestream.yml \
       --db-path /srv/d2-realm/data/realm.sqlite \
       --output /srv/d2-realm/data/realm.sqlite \
       --timestamp 2026-12-23T04:00:00Z \
       --force
     ```
   - **Why the `+1000` global epoch bump is mandatory:** Litestream replicates asynchronously with a `1s` sync window. Any character who was unlocked at the restored WAL frame could have entered and exited games during the RPO gap on a partitioned Game Node. Advancing `fencing_epoch` by `+1000` across **all** rows in `character_epoch_watermarks` and `characters` (and clearing `character_locks`) guarantees that any delayed save from a pre-restore zombie Game Node is rejected fail-closed with `409 STALE_EPOCH`!
   - Confirm the JSON readiness output reports `"integrityOk": true`, `"ready": true`, `"locksCleared"`, `"epochsBumpedCount"`, and `"epochStride": 1000`.
3. **Resume services in safe order:**
   - Start `d2-realm-litestream.service` first (`Before=d2-realm.service`), then Control Plane `d2-realm.service`, then Game Nodes.
   - Verify `GET http://127.0.0.1:9090/admin/api/nodes`, `GET /admin/api/status`, and a full login + Act 1 save smoke check before removing the Nginx maintenance page.
