# Closed-Realm Server Production Deployment Assets (`deploy/`)

Standalone, sanitized deployment templates and backup automation for running the Diablo II 1.13c Closed-Realm Server (`realm-server/`) behind a local Nginx TLS reverse proxy.

For full cutover, smoke testing, and rollback procedures, see:
- [`docs/realm-server/cutover-runbook.md`](../docs/realm-server/cutover-runbook.md)
- [`docs/realm-server/rollback-plan.md`](../docs/realm-server/rollback-plan.md)

---

## 1. File Inventory & Installation Paths

| Repo File | Target Host Path | Owner / Mode | Purpose |
| --- | --- | --- | --- |
| `deploy/d2-realm.service` | `/etc/systemd/system/d2-realm.service` | `root:root` `0644` | Hardened `systemd` unit (`User=d2realm`, graceful `SIGTERM` 30s stop, `ProtectSystem=strict`, journald logging). |
| `deploy/nginx-d2-realm.conf` | `/etc/nginx/sites-available/d2-realm.conf` | `root:root` `0644` | TLS 1.2/1.3 reverse proxy for `/api/v1/`, `/ws/chat`, `/ws/game`, static `dist/`, per-IP `limit_conn`, and explicit `/admin` denial (`404`). |
| `deploy/config.example.json` | `/etc/d2-realm/config.json` | `root:d2realm` `0640` | Mode A daemon config (loopback `:8443` behind Nginx, loopback `:9090` admin listener, **no embedded token**). |
| *(operator-generated)* | `/etc/d2-realm/admins.json` | `root:d2realm` `0640` | Recommended multi-admin hashed accounts file (`version: 1`, `scrypt-v1` / `sha256-salted-v1`, RBAC roles & permission overrides). |
| *(operator-generated)* | `/etc/d2-realm/realm.env` | `root:root` `0600` | Holds `REALM_ADMIN_ACCOUNTS_FILE=/etc/d2-realm/admins.json` and/or legacy `REALM_ADMIN_TOKEN=<secret>` loaded by `systemd` `EnvironmentFile=` before privilege drop. |
| `deploy/backup-realm-data.sh` | `/opt/diablo2-web/deploy/backup-realm-data.sh` | `root:root` `0755` | Atomic, `.d2s`/JSON-verified backup & retention cleanup script for `/srv/d2-realm/data` (file storage). |
| `deploy/litestream.example.yml` | `/etc/d2-realm/litestream.yml` | `root:d2realm` `0640` | Litestream continuous SQLite WAL replication config (S3/OSS-compatible, SSE-S3/SSE-KMS, env-only credentials). |
| `deploy/d2-realm-litestream.service` | `/etc/systemd/system/d2-realm-litestream.service` | `root:root` `0644` | Hardened `systemd` unit for Litestream (`Before=d2-realm.service`, `Restart=always`, `EnvironmentFile=/etc/d2-realm/litestream.env`). |
| `deploy/restore-from-litestream.sh` | `/opt/diablo2-web/deploy/restore-from-litestream.sh` | `root:root` `0755` | Litestream PITR disaster-recovery script: `node:sqlite` integrity + `.d2s` checksum/SHA-256 verification, global `+1000` `fencing_epoch` bump, stale lock cleanup. |
| `deploy/nginx-d2-realm-cluster.example.conf` | `/etc/nginx/sites-available/d2-realm-cluster.conf` | `root:root` `0644` | Unified single-domain HTTPS Nginx template for 1 Control Plane (`/api/v1/*`, `/ws/chat`) + N Game Nodes (`/ws/game/gs-01`, `/ws/game/gs-02`) with `/admin` `404` denial. |
| *(operator-generated)* | `/etc/d2-realm/litestream.env` | `root:root` `0600` | Holds `LITESTREAM_ACCESS_KEY_ID=<...>` and `LITESTREAM_SECRET_ACCESS_KEY=<...>` for `d2-realm-litestream.service`. |

---

## 2. Placeholder & Secret Checklist

Replace every placeholder before enabling the service or Nginx site:

- **`deploy/nginx-d2-realm.conf`**:
  - `<REALM_DOMAIN>` — public HTTPS domain serving the web client and realm API/WS.
  - `<TLS_CERT_PATH>` / `<TLS_KEY_PATH>` — TLS fullchain and private key paths.
- **`deploy/config.example.json` → `/etc/d2-realm/config.json`**:
  - Replace `"https://realm.example.com"` in `corsAllowedOrigins` with `https://<REALM_DOMAIN>` (exact origin only; `*` is forbidden).
  - Adjust `trustedProxyHops` if an upstream CDN or L7 load balancer sits in front of Nginx.
  - Tune `maxWorkers` / `maxGamesPerWorker` for host CPU sizing.
  - **Keep `"token"` omitted from `config.json`** — `realm-server` fails closed unless `REALM_ADMIN_ACCOUNTS_FILE` (or inline `admin.accounts`) or legacy `REALM_ADMIN_TOKEN` is configured. Note that `admin.actorHeader` (`"x-admin-actor"`) is retained in `config.example.json` for backward compatibility only and is ignored for audit `actor` binding (audit `actor` is always bound to the authenticated admin ID, or `legacy-admin` for legacy single-token auth).
- **`/etc/d2-realm/admins.json` (Recommended Multi-Admin RBAC)** — generate salted secret hashes using `tools/admin-hash-secret.ts` (passes secrets strictly via `--stdin` or `REALM_ADMIN_SECRET_INPUT`, never raw CLI flags):
  ```bash
  sudo install -d -m 0750 -o root -g d2realm /etc/d2-realm

  # Generate hashed entries (example: superadmin, moderator, viewer, and least-privilege Prometheus scraper)
  OPS_SECRET="$(openssl rand -base64 32)"
  printf '%s' "$OPS_SECRET" | npx tsx tools/admin-hash-secret.ts --id=ops-root --role=superadmin --display-name="Realm Superadmin" --stdin
  unset OPS_SECRET

  PROM_SECRET="$(openssl rand -base64 32)"
  printf '%s' "$PROM_SECRET" | npx tsx tools/admin-hash-secret.ts \
    --id=prom-scraper --role=viewer --scheme=sha256-salted-v1 \
    --deny=overview:read,audit:read,rooms:read,players:read,accounts:read,saves:read,motd:read,world_events:read \
    --stdin
  unset PROM_SECRET
  ```
  Wrap the generated JSON account objects in `{"version":1,"accounts":[...]}` at `/etc/d2-realm/admins.json` (`chown root:d2realm`, `chmod 0640`; server rejects symlinks/non-regular files and warns if permissions are world-accessible or group-writable).
- **`/etc/d2-realm/realm.env`** (create strictly `0600`, zero whitespace/control characters):
  ```bash
  # Pure multi-admin mode (recommended):
  printf 'REALM_ADMIN_ACCOUNTS_FILE=/etc/d2-realm/admins.json\n' | sudo tee /etc/d2-realm/realm.env > /dev/null
  sudo chown root:root /etc/d2-realm/realm.env
  sudo chmod 0600 /etc/d2-realm/realm.env

  # Or legacy single-token mode (maps to superadmin principal "legacy-admin"):
  # ADMIN_GEN="$(openssl rand -base64 32)" && test -n "$ADMIN_GEN"
  # printf 'REALM_ADMIN_TOKEN=%s\n' "$ADMIN_GEN" | sudo tee /etc/d2-realm/realm.env > /dev/null
  # unset ADMIN_GEN
  ```

---

## 3. Loopback-Only Admin (`:9090`), Multi-Admin RBAC & Prometheus Scraping

The Admin UI (`/admin/`), Admin JSON API (`/admin/api/*`), and Prometheus endpoint (`/admin/metrics`) listen strictly on `127.0.0.1:9090`. Nginx explicitly returns `404` for `/admin` and never proxies `:9090`.

### 3.1 Multi-Admin RBAC Roles & Credential Format

- **Bearer credential format:** `Authorization: Bearer <ADMIN_ID>:<ADMIN_SECRET>` (or `Authorization: Bearer $ADMIN_CRED`), or legacy `Authorization: Bearer <ADMIN_TOKEN>`.
- **Built-in roles** (customizable per account with `allowPermissions` and `denyPermissions`, where **deny always wins**):
  - `viewer` (9 read-only permissions): `overview:read`, `metrics:read`, `audit:read`, `rooms:read`, `players:read`, `accounts:read`, `saves:read`, `motd:read`, `world_events:read`.
  - `moderator` (15 permissions): all `viewer` permissions + `players:kick`, `players:ban`, `broadcast:send`, `motd:write`, `rooms:close`, `rooms:control` (non-sandbox controls only).
  - `superadmin` (all 20 permissions): all `moderator` permissions + `rooms:control_sandbox`, `players:password_reset`, `saves:write`, `world_events:write`, `server:drain`.
- **Unforgeable audit trail:** Every mutating call and every `403 INSUFFICIENT_PERMISSION` denial is durably `fsync`-logged with `actor` bound strictly to the authenticated principal ID (`<ADMIN_ID>`, or `legacy-admin` for legacy single-token requests) and `role`. Client `X-Admin-Actor` headers are ignored.

### 3.2 Zero-Downtime Migration from Legacy `REALM_ADMIN_TOKEN`

1. **Step 1 — Hybrid Mode:** Generate `/etc/d2-realm/admins.json` (`root:d2realm`, `0640`), add `REALM_ADMIN_ACCOUNTS_FILE=/etc/d2-realm/admins.json` alongside existing `REALM_ADMIN_TOKEN=<SECRET>` in `/etc/d2-realm/realm.env`, and restart `d2-realm.service`. Both credentials work concurrently; audit entries record `legacy-admin` for legacy token calls and `<ADMIN_ID>` for multi-admin calls.
2. **Step 2 — Cutover Clients & Prometheus:** Update operators to sign in with `<ADMIN_ID>:<ADMIN_SECRET>` (verified via `GET /admin/api/me`), and replace `/etc/prometheus/secrets/d2-realm-admin.token` with `<PROM_ID>:<PROM_SECRET>` for a least-privilege `metrics:read`-only account.
3. **Step 3 — Remove Legacy Token:** Remove `REALM_ADMIN_TOKEN` from `/etc/d2-realm/realm.env` and restart `d2-realm.service` (or pass `--admin-accounts-file=/etc/d2-realm/admins.json` via CLI).

### 3.3 Operator Tunnel & Local Prometheus Scrape

- **Operator Admin UI access via SSH tunnel:**
  ```bash
  ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<PROD_HOST>
  # Then open http://127.0.0.1:9090/admin/ locally
  ```
- **Local Prometheus scrape config** (use `credentials_file`, never inline tokens in `prometheus.yml`):
  ```yaml
  scrape_configs:
    - job_name: d2_realm
      metrics_path: /admin/metrics
      scrape_interval: 15s
      static_configs:
        - targets: ['127.0.0.1:9090']
      authorization:
        type: Bearer
        credentials_file: /etc/prometheus/secrets/d2-realm-admin.token
  ```
  Store the single-line Bearer credential (`<PROM_ID>:<PROM_SECRET>` for a least-privilege `metrics:read`-only account, or legacy raw token without `REALM_ADMIN_TOKEN=` prefix) in `/etc/prometheus/secrets/d2-realm-admin.token` (`chown prometheus:prometheus`, `chmod 0600`).

---

## 4. Post-Deploy Verification (`tools/verify-deploy.ts`)

Run credential-free health and WebSocket handshake probes (`/api/v1/health`, `/ws/chat`, `/ws/game`):

```bash
# Public HTTPS static + realm checks through Nginx
npx tsx tools/verify-deploy.ts --host=https://<REALM_DOMAIN> --check-realm

# Direct loopback realm-only probe (before opening Nginx traffic)
npx tsx tools/verify-deploy.ts --realm-only --realm-url=http://127.0.0.1:8443
```

---

## 5. Automated Backups (`deploy/backup-realm-data.sh`)

`deploy/backup-realm-data.sh` stages authoritative subdirectories (`meta`, `accounts`, `chars`, `backups`, `ladder`, `sessions`, `audit`), excludes `locks/` and `*.tmp.*`, rejects symlinks and special files, validates every `.d2s` (size `765..32768`, magic, version `96`, header `fileSize`, rotating checksum), `.json`, and `audit/admin-audit.ndjson`, writes an atomic `.tar.gz` + `.sha256` sidecar (`0600`), verifies the archive and SHA-256 on disk, and only then prunes older managed backups.

- **Dry-run sanity check:**
  ```bash
  sudo -u d2realm /opt/diablo2-web/deploy/backup-realm-data.sh \
    --data-dir /srv/d2-realm/data \
    --backup-dir /srv/backups/d2-realm \
    --dry-run
  ```
- **Example `cron` schedule** (`/etc/cron.d/d2-realm-backup`, every 6 hours, keep 14 days / 30 backups):
  ```cron
  15 */6 * * * d2realm /opt/diablo2-web/deploy/backup-realm-data.sh --data-dir /srv/d2-realm/data --backup-dir /srv/backups/d2-realm --retention-days 14 --retention-count 30 >> /var/log/d2-realm-backup.log 2>&1
  ```
- **Alternative `systemd` timer**: pair a `Type=oneshot` unit (`User=d2realm`, `ExecStart=/opt/diablo2-web/deploy/backup-realm-data.sh`) with `OnCalendar=*-*-* 00/6:15:00` and `Persistent=true`, and ship `/srv/backups/d2-realm/*.tar.gz` + `.sha256` off-host.

---

## 6. SQLite WAL Storage, Litestream Replication & Disaster Recovery

For single-writer ACID durability, instant WAL-based backups, and multi-node deployments, run the Control Plane with `--storage=sqlite` (`sqlitePath: "/srv/d2-realm/data/realm.sqlite"`, powered by Node 24 built-in `node:sqlite` with `PRAGMA journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`).

### 6.1 Offline File ↔ SQLite Migration (`migrate-file-to-sqlite.ts`)

Stop `d2-realm.service` first so zero active locks exist (the migrator reads the source **strictly read-only**, rejects overlapping `dataDir` / `sqlitePath` paths and a symlinked SQLite file or `-wal` / `-shm` (the directories themselves may be, or sit under, a symlink — they are resolved and compared by their real location), refuses live locks unless `--force-ignore-locks` is explicitly passed, and performs mandatory post-migration SHA-256 + field verification across accounts, characters, 20-slot backup rings, `fencingEpoch` watermarks, ladder, social, MOTD, and world events):

```bash
# File -> SQLite (use a separate non-overlapping target directory for realm.sqlite)
sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
  --from-dir /srv/d2-realm/data \
  --to-sqlite /srv/d2-realm/sqlite/realm.sqlite

# Read-only parity check between both stores
sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
  --from-dir /srv/d2-realm/data \
  --to-sqlite /srv/d2-realm/sqlite/realm.sqlite \
  --verify-only

# Reverse rollback (SQLite -> File)
sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
  --from-dir /srv/d2-realm/data-restored \
  --to-sqlite /srv/d2-realm/sqlite/realm.sqlite \
  --reverse
```

For fresh PvPGN migrations directly into SQLite (run with `sudo` when `/srv/pvpgn/var` requires root read access, then hand ownership of the `0600` database to `d2realm:d2realm`; or run directly as `sudo -u d2realm` when readable):

```bash
sudo ./node_modules/.bin/tsx realm-server/import/pvpgn-importer.ts \
  --pvpgn /srv/pvpgn/var \
  --out /srv/d2-realm/data \
  --storage=sqlite \
  --sqlite-path=/srv/d2-realm/data/realm.sqlite
sudo chown -R d2realm:d2realm /srv/d2-realm/data
sudo chmod 0700 /srv/d2-realm/data
```

### 6.2 Litestream Continuous WAL Replication

1. **Install config & secrets (env-only credentials, zero hardcoded keys):**
   - Copy `deploy/litestream.example.yml` to `/etc/d2-realm/litestream.yml` (`chown root:d2realm`, `chmod 0640`) and replace `<LITESTREAM_BUCKET>`, `https://<S3_OR_OSS_ENDPOINT>`, and `<S3_REGION>`. Enable bucket default SSE-S3 (`AES256`) or SSE-KMS encryption and TLS-only bucket policies.
   - Create `/etc/d2-realm/litestream.env` (`chown root:root`, `chmod 0600`) containing `LITESTREAM_ACCESS_KEY_ID=<ACCESS_KEY>` and `LITESTREAM_SECRET_ACCESS_KEY=<SECRET_KEY>`.
2. **Co-location & safe shutdown ordering:**
   - Install `deploy/d2-realm-litestream.service` to `/etc/systemd/system/d2-realm-litestream.service` on the **same Control Plane host** as `d2-realm.service` (`User=d2realm`, local POSIX filesystem).
   - `d2-realm-litestream.service` declares `Before=d2-realm.service` and `Restart=always`, guaranteeing that on host shutdown `d2-realm.service` stops first and flushes all online players' final `.d2s` saves into SQLite WAL while Litestream stays alive to ship those final WAL frames to S3/OSS.
   - If you configure `sqliteWalAutocheckpoint: 0` (`--sqlite-wal-autocheckpoint=0`) so Litestream exclusively manages WAL checkpoints, monitor `/srv/d2-realm/data/realm.sqlite-wal` size and alert on unexpected Litestream downtime.

### 6.3 Disaster Recovery & PITR Restore (`deploy/restore-from-litestream.sh`)

`deploy/restore-from-litestream.sh` has **zero `sqlite3` CLI dependency** (uses Node 24 built-in `node:sqlite`), rejects a symlinked or non-regular target DB / `-wal` / `-shm` (the target directory may be, or sit under, a symlink: it is resolved and the resolved path is used and reported as `targetDb`), accepts only a database whose `PRAGMA user_version` equals this release's schema version, verifies `PRAGMA integrity_check === 'ok'` and every live + backup `.d2s` (magic, version `96`, header `fileSize`, rotating checksum, and `d2s_sha256`), globally bumps `fencing_epoch` by `+1000` across all `characters` and `character_epoch_watermarks` (closing RPO-window zombie epoch collisions), clears stale `character_locks`, and atomically replaces the target database (`0600`):

```bash
# Dry-run plan (no disk writes, no litestream execution)
/opt/diablo2-web/deploy/restore-from-litestream.sh \
  --config /etc/d2-realm/litestream.yml \
  --db /srv/d2-realm/data/realm.sqlite \
  --dry-run

# Point-in-time recovery (PITR) to an RFC 3339 timestamp (stop d2-realm & litestream first!)
sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
  --config /etc/d2-realm/litestream.yml \
  --db-path /srv/d2-realm/data/realm.sqlite \
  --output /srv/d2-realm/data/realm.sqlite \
  --timestamp 2026-12-23T04:00:00Z \
  --force

# Strictly read-only integrity + .d2s audit (opens { readOnly: true }, zero writes).
# For a stopped or freshly restored database (see the note below).
sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
  --verify-only \
  --db /srv/d2-realm/data/realm.sqlite
```

`--verify-only` is meant for a stopped or freshly restored database. If a `-wal` file is present, the script checks a private temporary copy of the database and its `-wal` (removed on exit); that two-file copy is not atomic, so against a database the server is writing it can report corruption that is not there. The JSON report then carries `"walPresent": true` and a `"warning"` — stop `d2-realm.service` and repeat the check before acting on a failure.

---

## 7. Unified-Entry Multi-Node Cluster (`1 Control Plane + N Game Nodes`)

Deploy 1 stateful Control Plane (`--role=control --storage=sqlite`) plus N stateless Game Nodes (`--role=game-node`) behind a single public HTTPS domain using `deploy/nginx-d2-realm-cluster.example.conf` (zero Web client changes: `POST /api/v1/games/:name/join` returns `wsGamePath: "/ws/game/<nodeId>"`).

### 7.1 Cluster Secret & Private Network Hygiene

- **Always store `REALM_CLUSTER_SECRET` in `/etc/d2-realm/realm.env` (`root:root`, `0600`)** on both Control Plane and every Game Node (minimum 16 characters, zero whitespace or control characters). **Avoid `--cluster-secret=` on the CLI**, because process arguments are visible in `ps`.
  ```bash
  CLUSTER_GEN="$(openssl rand -base64 32)" && test -n "$CLUSTER_GEN"
  printf 'REALM_CLUSTER_SECRET=%s\n' "$CLUSTER_GEN" | sudo tee -a /etc/d2-realm/realm.env > /dev/null
  unset CLUSTER_GEN
  sudo chown root:root /etc/d2-realm/realm.env
  sudo chmod 0600 /etc/d2-realm/realm.env
  ```
- **Private `:9443` RPC isolation:** Control Plane's internal cluster RPC listener (`:9443`) uses mutual HMAC-SHA256 challenge-response + DRLG bundle SHA-256 verification and requires TLS (`wss://<CONTROL_HOST>:9443` or `wss://control.example.com:9443`) on all non-loopback interfaces unless `--allow-insecure-non-local-rpc` is explicitly enabled inside a private WireGuard/VPC network. Configuring `cluster.tls.caPath` on Control Plane enforces mTLS client-certificate verification: every Game Node then needs `cluster.clientTls.certPath` and `keyPath` (a certificate signed by that CA; plus `caPath` when the Control Plane certificate comes from a private CA). A node without one is refused at the TLS handshake, logs a `warn` (`Control Plane wss:// link failed before register_ok`, with a `hint`) and keeps retrying; plain HTTPS health probes of `:9443` fail too. Cluster TLS files are validated at startup on both roles: an unreadable file, an invalid certificate, an invalid or encrypted private key, a key that does not match its certificate, or a CA bundle with no valid certificate stops the Control Plane or Game Node with a `RangeError` naming the setting (e.g. `Invalid config.cluster.clientTls.keyPath: …`). Omitting `caPath` gives server-authenticated TLS + mutual HMAC-SHA256. **Never** expose `:9090` (Admin) or `:9443` (Cluster RPC) on public listeners or Nginx.

### 7.2 Control Plane & Game Node Launch Overview

- **Control Plane (`role=control`, holds SQLite + Litestream + Admin `:9090` + Cluster RPC `:9443`):**
  ```bash
  ./node_modules/.bin/tsx realm-server/index.ts \
    --config=/etc/d2-realm/config.json \
    --role=control \
    --storage=sqlite \
    --sqlite-path=/srv/d2-realm/data/realm.sqlite \
    --cluster-host=127.0.0.1 \
    --cluster-port=9443
  ```
  *(On non-loopback private WireGuard/VPC interfaces, set `cluster.host` to the private bind address and supply `cluster.tls` cert/key/CA paths.)*
- **Stateless Game Nodes (`role=game-node`, zero local DB disk, holds 21.7 MB DRLG bundle):**
  ```bash
  ./node_modules/.bin/tsx realm-server/index.ts \
    --config=/etc/d2-realm/config.json \
    --role=game-node \
    --node-id=gs-01 \
    --node-region=cn-sh \
    --control-url=wss://<CONTROL_HOST>:9443
  ```
  *(Place each Game Node's config at `/etc/d2-realm/config.json` to match `deploy/d2-realm.service`. When proxying plaintext HTTP over a private WireGuard/VPC link from Nginx, include `"tls": false` and `"allowInsecureNonLocalHttp": true` in the Game Node config — or configure TLS `certPath`/`keyPath` and switch Nginx `proxy_pass` to TLS (`https://`). When reusing `deploy/d2-realm.service` on a stateless Game Node, remove `ReadWritePaths=/srv/d2-realm/data` via a drop-in or create an empty `0700` `d2realm:d2realm` `/srv/d2-realm/data` directory so `systemd` does not fail with `226/NAMESPACE`.)*
- **Unified Nginx Routing (`deploy/nginx-d2-realm-cluster.example.conf`):**
  - Replace `<REALM_DOMAIN>`, `<TLS_CERT_PATH>`, `<TLS_KEY_PATH>`, and the RFC 5737 documentation upstream IPs (`198.51.100.11:8443`, `198.51.100.12:8443`) with your Game Nodes' private addresses.
  - Routes `/api/v1/*` and `/ws/chat` to the Control Plane, `/ws/game/gs-01` and `/ws/game/gs-02` to their respective Game Nodes, and explicitly returns `404` for `/admin`.

### 7.3 Cross-Node Admin Operations & Rolling Node Drain

- Inspect connected Game Nodes (`overview:read`):
  ```bash
  curl -sf -H "Authorization: Bearer $ADMIN_CRED" http://127.0.0.1:9090/admin/api/nodes
  ```
- Drain a single Game Node before maintenance or rolling upgrade (`server:drain` — stops new rooms from scheduling on `gs-01` while existing rooms finish and flush saves cleanly):
  ```bash
  curl -sf -X POST http://127.0.0.1:9090/admin/api/nodes/gs-01/drain \
    -H "Authorization: Bearer $ADMIN_CRED" \
    -H 'Content-Type: application/json' \
    -d '{"enabled":true,"reason":"rolling upgrade"}'
  ```
- Alert on Prometheus `d2_realm_cluster_nodes{state="online"} == 0` in Control Plane mode, plus per-node `d2_realm_cluster_node_active_games`, `d2_realm_cluster_node_active_clients`, `d2_realm_cluster_node_tick_p99_seconds`, and `d2_realm_cluster_node_rss_bytes`.

For full multi-node cutover, rolling drain, PITR disaster recovery, and SQLite→File rollback procedures, see [`docs/realm-server/cutover-runbook.md`](../docs/realm-server/cutover-runbook.md) and [`docs/realm-server/rollback-plan.md`](../docs/realm-server/rollback-plan.md).
