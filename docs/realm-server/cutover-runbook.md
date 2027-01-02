# Closed-Realm Server Production Cutover Runbook

> **PRODUCTION SAFETY NOTICE**
>
> **Do NOT execute any step of this runbook against production without explicit owner/operator approval and a signed-off green offline rehearsal ([`migration-rehearsal.md`](./migration-rehearsal.md)).**
>
> During cutover, **NEVER delete, move, or overwrite** the legacy PvPGN (`bnetd`, `d2cs`, `d2dbs`), Wine `D2GS` installation, or `/srv/pvpgn/var/` directory. Leaving the frozen legacy tree untouched preserves instant zero-data-loss rollback ([`rollback-plan.md`](./rollback-plan.md)).
>
> All hostnames, paths, and tokens below (`<PROD_HOST>`, `<REALM_DOMAIN>`, `<ADMIN_TOKEN>`, `<TLS_CERT_PATH>`, `<TLS_KEY_PATH>`, `<OPS_USER>`, `/srv/pvpgn/var`, `/srv/d2-realm/data`) are placeholders — substitute your environment-specific values only at execution time.

---

## 1. Architecture & Stock 1.13c Behavior Summary

The self-hosted `realm-server/` daemon replaces the 4-process legacy stack (`bnetd` + `d2cs` + `d2dbs` + Wine `D2GS` + WebSocket bridge) with a single Node.js 24 daemon:

- **Single public HTTPS/WSS port (`:8443` default, or `:443` behind Nginx):**
  - `GET/POST/DELETE /api/v1/*` — JSON REST API (`{ ok: true, ... }` / `{ ok: false, code, message, retryAfterMs? }`).
  - `WSS /ws/chat` — Lobby/in-game chat WebSocket; **first-frame JSON auth only** (`{"type":"auth","token":"..."}`), never query-string tokens.
  - `WSS /ws/game` — 28-byte LE binary outer envelope wrapping **unmodified 1.13c D2GS C2S/S2C bytes** (`0x01 HELLO`, `0x02 DATA`, `0x03 ACK`, `0x04 CLOSE`).
- **Separate localhost-only Admin HTTP port (`127.0.0.1:9090` default):**
  - Standalone zero-external-dependency bilingual (EN/ZH) UI at `/admin/` (7 tabs: Status, Rooms, Players, Saves, Broadcast, Accounts, Audit Log) and Bearer-authenticated `/admin/api/**` + `/admin/metrics`.
  - Supports multi-admin hashed accounts (`scrypt-v1` default / `sha256-salted-v1`, via `admin.accountsFile` / `REALM_ADMIN_ACCOUNTS_FILE` / `--admin-accounts-file`) with fine-grained RBAC (`viewer`, `moderator`, `superadmin` + per-account `allowPermissions`/`denyPermissions`), plus backward-compatible legacy single-token (`REALM_ADMIN_TOKEN` -> `superadmin` principal `legacy-admin`).
  - Constant-time `crypto.timingSafeEqual` auth, dual per-IP + per-principal brute-force rate limiting (`429`), fail-closed startup when no valid credentials are configured, unforgeable audit `actor` + `role`, and append-only `fsync`-before-response JSONL audit log (`<dataDir>/audit/admin-audit.ndjson`, mode `0o600`, `O_NOFOLLOW`, auditing all mutating requests AND all `403` denials).
- **Multi-worker shard pool:** Real OS `node:worker_threads` sharing a single read-only `SharedArrayBuffer` for the full 5-Act 1.13c DRLG bundle (`21,685,227` bytes).
- **Stock 1.13c fidelity defaults:**
  - Zero anti-cheat / Warden, zero `marsgod` patches.
  - `enableBattleNetEvents: false` (strictly opt-in).
  - `ladderSeasonStart: { lo: 0, hi: 0 }` (slot `+0x54` Windows `FILETIME`).
  - `tickIntervalMs: 40` (exact 25 FPS).
  - Coordinated periodic saves: native kernel 8192-frame (`327.68s`, `0x6FC4D9B0`) periodic save + host `periodicSaveIntervalMs: 300_000` ceiling (`0` disables host sweep and uses native 8192-frame only); retry backoff `[50, 200, 500]` ms (1 initial + 3 retries = 4 attempts).
  - Empty-game lifetime: stock `D2Game.#10024` (`0x6FC4DF92..0x6FC4DFE1`) — when `nClients === 0`, closes if empty `> 300_000 ms` (5 min) OR `1500 < dwGameFrame < 7500` (60s–300s).

### 1.1 Wire Surface Quick Reference

#### Public HTTP Endpoints (`/api/v1/*`)

| Method & Path | Auth | Rate Bucket | Notes |
| --- | --- | --- | --- |
| `GET /api/v1/health` | Public | Exempt | Returns `{ ok: true, status: "ok", version: "1.13c" }`. |
| `POST /api/v1/auth/register` | Public | `register` | `201 { ok: true, account }`; creates account only (never mints session; `caseInsensitiveLegacy: false`). |
| `POST /api/v1/auth/login` | Public | `login` | `200 { ok: true, sessionToken, expiresAt, account, upgradedFromLegacyHash? }`. Upgrades `xsha1-v1` → `scrypt-v1` transparently. |
| `POST /api/v1/auth/logout` | Bearer | `api` | Revokes session token and disconnects bound `/ws/chat` sockets. |
| `GET /api/v1/auth/me` | Bearer | `api` | Returns `{ ok: true, account, selectedCharName? }`. |
| `GET /api/v1/realms` | Bearer | `api` | Returns `{ ok: true, realms: [realmInfo] }`. |
| `GET /api/v1/ladder` / `GET /api/v1/ladder/:mode` | Public | `api` | Supports `?mode=` query param or `/:mode` path segment (`sc_exp` default, `hc_exp`, `sc_classic`, `hc_classic`); `?charClass=0..6&offset=&limit=1..200`. |
| `GET /api/v1/characters` | Bearer | `api` | Lists caller's character summaries. |
| `POST /api/v1/characters` | Bearer | `api` | `201 { ok: true, character }`; body `{ name, classId: 0..6, expansion?, hardcore?, ladder? }`. |
| `GET /api/v1/characters/:name` | Bearer | `api` | Owner-only summary + `locked` / `lockState`. |
| `DELETE /api/v1/characters/:name` | Bearer | `api` | Deletes character, removes backups & ladder entry, clears active chat char. |
| `POST /api/v1/characters/:name/select` | Bearer | `api` | Rejects locked chars with `409 CHARACTER_LOCKED`. |
| `POST /api/v1/characters/:name/upgrade` | Bearer | `api` | Classic → Expansion conversion; migrates ladder entry. |
| `GET /api/v1/games` | Bearer | `api` | Filters: `?filter=&difficulty=0..2&hardcore=&expansion=&ladder=`. |
| `POST /api/v1/games` | Bearer | `api` | `201 { ok: true, gameId, name }`. Normalizes `levelDiff: 0xFF` → unrestricted (`undefined`). Returns `503 SERVER_DOWN` during shutdown. |
| `GET /api/v1/games/:name` | Bearer | `api` | Returns `{ ok: true, game }` (`GameInfoDetail`). |
| `POST /api/v1/games/:name/join` | Bearer | `api` | `200 { ok: true, gameId, gameToken, gameSessionId, wsGamePath, expiresAt }`. Returns `503 SERVER_DOWN` during shutdown. |

#### Public WebSocket Endpoints

- **`/ws/chat`:** Text JSON only (binary rejected with `1003`). First frame must be `{"type":"auth","token":"<sessionToken>"}` within `chatAuthTimeoutMs` (`5,000 ms`) or close `4001`. Query-string tokens (`token`, `sessiontoken`, `access_token`, `auth`, `authorization`, `bearer`, case-insensitive) rejected immediately with `4001`. Post-auth types: `join_channel`, `say`, `whisper`, `command`, `ping` (`pong`). Max frame `8 KiB`; outbound buffer cap `1 MiB` (close `1008` + terminate).
- **`/ws/game`:** Binary only (text rejected with `1003`), 28-byte LE outer envelope (`magic=0xD2`, `version=0x01`, `frameType`, `flags`, `u32 seq`, `u32 ackSeq`, `16B sessionId`, payload `<= 64 KiB`). Query-string tokens rejected with `4001`. Initial `0x01 HELLO` JSON: `{ sessionToken, gameSessionId, gameId, gameToken, charName, version: 0x0D }` within `gameHelloTimeoutMs` (`5,000 ms`); server replies `HELLO` S2C `{ ok: true, gameId }` before emitting raw 1.13c `[0xAF, 0x01]` as `DATA seq=1`. Expects C2S `0x68` logon within `c2sLogonTimeoutMs` (`10,000 ms`). Non-monotonic `seq`, `sessionId` mismatch, or post-handshake `HELLO` closes with `4002`. Outbound buffer cap `1 MiB` (`1008` + terminate). Worker crash closes bound sockets with RFC 6455 `1011`. WS upgrades during shutdown return `503 Service Unavailable`.

#### Localhost Admin Endpoints (`127.0.0.1:9090`, Bearer Auth + RBAC on `/admin/api/**` & `/admin/metrics`)

- **UI (unauthenticated HTML shell; prompts for Bearer credential `<ADMIN_ID>:<ADMIN_SECRET>` or legacy `<ADMIN_TOKEN>`):** `GET /`, `GET /admin` → `302 /admin/`; `GET /admin/`, `GET /admin/index.html`.
- **Identity:** `GET /admin/api/me` (any authenticated enabled admin; returns `{ ok, id, role, permissions, legacySingleToken, displayName? }`).
- **Rooms:** `GET /admin/api/rooms` (`rooms:read`), `GET /admin/api/rooms/:gameId` (`rooms:read`), `POST /admin/api/rooms/:gameId/close` (`rooms:close`), `GET /admin/api/rooms/:gameId/controls` (`rooms:read`), `POST /admin/api/rooms/:gameId/controls/sandbox` (`rooms:control_sandbox`), `POST /admin/api/rooms/:gameId/controls/{execute,cancel,reset}` (`rooms:control`, or `rooms:control_sandbox` when enabling/cancelling/resetting sandbox state or sandbox controls).
- **Players:** `GET /admin/api/players` (`players:read`), `POST /admin/api/players/:charName/kick` (`players:kick`, `{ reason? }`).
- **Saves:** `GET /admin/api/saves?q=&offset=&limit=` (`saves:read`), `GET /admin/api/saves/:charName` (`saves:read`), `GET /admin/api/saves/:charName/export` (`saves:read`), `POST /admin/api/saves/:charName/import` (`saves:write`, `application/json` `{ d2sBase64, kickFirst?, reason? }` or `application/octet-stream` `?kickFirst=&reason=`; both capped at `maxSaveImportBytes = 32 KiB`), `GET /admin/api/saves/:charName/backups` (`saves:read`), `POST /admin/api/saves/:charName/rollback` (`saves:write`, `{ versionId|backupId, kickFirst?, reason? }`).
- **Broadcasts & Lobby MOTD:** `POST /admin/api/broadcast` (`broadcast:send`, `{ scope: "global"|"room"|"channel", message (<=255 UTF-8 B), gameId?, channel?, color?: 0..15 (default 4), chatType?: 0..255 (default 4), senderName?: 1..15 ASCII (default "Server") }`, delivers real-DLL `S2C 0x26` in-game + lobby chat); `GET /admin/api/motd` (`motd:read`); `PUT /admin/api/motd` (`motd:write`).
- **World Events & Drain:** `GET /admin/api/world-events` (`world_events:read`), `POST /admin/api/world-events/soj` (`world_events:write`), `POST /admin/api/world-events/trigger-dclone` (`world_events:write`), `POST /admin/api/drain` (`server:drain`).
- **Accounts:** `GET /admin/api/accounts?q=&offset=&limit=` (`accounts:read`), `GET /admin/api/accounts/:username` (`accounts:read`), `POST /admin/api/accounts/:username/ban` (`players:ban`, `{ reason? }` — revokes sessions, closes chat, kicks all in-game chars), `POST /admin/api/accounts/:username/unban` (`players:ban`), `POST /admin/api/accounts/:username/reset-password` (`players:password_reset`, `{ newPassword }` — clears `caseInsensitiveLegacy`, revokes sessions, closes chat, cancels pending joins; call `/kick` separately if immediate in-game eviction is needed).
- **Telemetry, Metrics & Audit:** `GET /admin/api/status` (`overview:read`), `GET/HEAD /admin/metrics` (`metrics:read`), `GET /admin/api/audit?limit=1..1000` (`audit:read`, default `100`, newest-first).
- **Unforgeable audit `actor`:** `actor` (and MOTD `updatedBy`) is bound strictly to the authenticated principal ID (`<ADMIN_ID>` for multi-admin accounts, `"legacy-admin"` for legacy `REALM_ADMIN_TOKEN`, `"unauthenticated"` for failed mutating `401`, `"system"` for server-internal drain closures). Client-supplied `X-Admin-Actor` headers are ignored. Every `403 INSUFFICIENT_PERMISSION` denial (including `GET`/`HEAD`) is durably audited.

### 1.2 Runtime Invocation Note (Node.js 24)

- Upstream Node 24 with native TypeScript type-stripping runs `node realm-server/index.ts ...` directly.
- Node builds compiled without strip-types (`ERR_NO_TYPESCRIPT`) run `./node_modules/.bin/tsx realm-server/index.ts ...` (`node:worker_threads` inherits the `tsx` loader automatically without `execArgv`).
- Validate which form executes on `<PROD_HOST>` during T-24h prep before writing `ExecStart=` in `systemd`.

---

## 2. Pre-Cutover Checklist

### T-24 Hours
- [ ] Offline rehearsal in [`migration-rehearsal.md`](./migration-rehearsal.md) is `GO` and signed off.
- [ ] [`rollback-plan.md`](./rollback-plan.md) reviewed by operator and approver; legacy stop/start commands confirmed.
- [ ] Maintenance window announced to players (recommended 30–45 min window).
- [ ] Release commit deployed to `/opt/diablo2-web`, `npm ci` completed, runtime (`node` vs `./node_modules/.bin/tsx`) verified.
- [ ] Dedicated non-root service account `d2realm` created (`useradd --system --no-create-home --shell /usr/sbin/nologin d2realm`).
- [ ] Full 5-Act DRLG bundle verified at `/opt/diablo2-web/public/act-packs/tiles/drlg-bundle.{bin,json}` (or `.gz` fallback).
- [ ] Valid TLS certificate and private key staged (for Nginx or direct TLS).
- [ ] Admin Bearer token generated **without whitespace or control characters** and stored strictly `0600`:
  ```bash
  set -o pipefail
  sudo install -d -m 0750 -o root -g d2realm /etc/d2-realm
  ADMIN_GEN="$(openssl rand -base64 32)" && test -n "$ADMIN_GEN"
  printf 'REALM_ADMIN_TOKEN=%s\n' "$ADMIN_GEN" \
    | sudo tee /etc/d2-realm/realm.env > /dev/null
  unset ADMIN_GEN
  # systemd loads EnvironmentFile= as root before dropping privileges to User=d2realm
  sudo chown root:root /etc/d2-realm/realm.env
  sudo chmod 0600 /etc/d2-realm/realm.env
  ```
- [ ] Disk space & inode headroom confirmed on `/srv/d2-realm/data` and `/srv/backups`:
  - Plan for `accounts + chars + (20 backups × chars × ~4–8 KiB) + audit log + immutable PvPGN archive` (e.g., 3,000 chars × 20 backups × 8 KiB ≈ ~480 MiB + ~70,000 inodes; keep ≥ 5× headroom).
- [ ] Automated off-host backup job staged for `/srv/d2-realm/data` (ready to enable post-cutover).
- [ ] Firewall verified: public ingress allows ONLY `:443` (or `:8443` in direct-TLS mode); `:9090` is **strictly blocked** externally (and bound to `127.0.0.1`).
- [ ] Static web client bundle built with `DEFAULT_ONLINE_TRANSPORT = 'realm-api'` (note: `?transport=legacy-bncs` remains supported for staging/rollback; `?realmUrl=` strictly allows only same-origin `https:` or loopback-to-loopback targets — loopback `https:` is allowed from any loopback page, while `http:` is permitted only when **both** target host and page are loopback and the page protocol is `http:`).

### T-1 Hour
- [ ] Config validated (`/etc/d2-realm/config.json` valid JSON, `corsAllowedOrigins` exact match with no `*`, `trustProxy` / `trustedProxyHops` match proxy topology).
- [ ] Nginx vhost config staged and syntax-checked (`nginx -t`) but **not yet activated**.
- [ ] Confirm `/srv/d2-realm/data` does not exist yet (or is empty) and `/srv/backups` is writable.
- [ ] Confirm `ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<PROD_HOST>` access works for operators.
- [ ] Designate Incident Commander / rollback decision owner for the maintenance window & hypercare.

---

## 3. Server Configuration, `systemd`, and Reverse Proxy

### 3.1 Configuration Precedence & Complete Flag / Env / JSON Reference

Resolution order (highest precedence last):
**`1. JSON config file (--config / REALM_SERVER_CONFIG) < 2. Environment variables < 3. CLI flags`**
(TLS also follows strict `file < env < CLI` precedence; combining `--dev-no-tls=true` with `--tls-cert`/`--tls-key` throws a `RangeError`. Supplying any of `--admin-host`, `--admin-port`, `--admin-token`, `--admin-accounts-file`, their `REALM_ADMIN_*` env vars, or an explicit `true` for `--allow-non-localhost-admin` / `REALM_ADMIN_ALLOW_NON_LOCALHOST` activates the admin server and fails closed unless a valid `token` or at least one enabled multi-admin account is provided; passing `--allow-non-localhost-admin=false` or `REALM_ADMIN_ALLOW_NON_LOCALHOST=false` does **not** by itself activate the admin server.)

#### CLI Flags & Environment Variables (`realm-server/index.ts`)

| CLI Flag | Type | Env Variable | JSON Config Key | Default |
| --- | --- | --- | --- | --- |
| `--config` | value | `REALM_SERVER_CONFIG` | *(file path)* | *(none)* |
| `--host` | value | `REALM_SERVER_HOST` | `host` | `"0.0.0.0"` |
| `--port` | value | `REALM_SERVER_PORT` | `port` | `8443` |
| `--data-dir` | value | `REALM_SERVER_DATA_DIR` | `dataDir` | CLI: `"./realm-data"` (required in API) |
| `--drlg-dir` | value | `REALM_SERVER_DRLG_DIR` | `drlgBundleDir` | `"public/act-packs/tiles"` |
| `--tls-cert` | value | `REALM_SERVER_TLS_CERT` | `tls.certPath` | *(required unless `tls: false`)* |
| `--tls-key` | value | `REALM_SERVER_TLS_KEY` | `tls.keyPath` | *(required unless `tls: false`)* |
| `--tls-ca` | value | `REALM_SERVER_TLS_CA` | `tls.caPath` | *(optional)* |
| `--dev-no-tls` | bool | `REALM_SERVER_DEV_NO_TLS` | `tls: false` | *(TLS required)* |
| `--allow-insecure-non-local-http` | bool | `REALM_SERVER_ALLOW_INSECURE_NON_LOCAL_HTTP` | `allowInsecureNonLocalHttp` | `false` (forbids `tls: false` off loopback) |
| `--cors-origin` | value (CSV / repeatable) | `REALM_SERVER_CORS_ORIGINS` (CSV) | `corsAllowedOrigins` | `[]` (exact `http(s)://host[:port]`, `*` forbidden) |
| `--trust-proxy` | bool | `REALM_SERVER_TRUST_PROXY` | `trustProxy` | `false` |
| `--trusted-proxy-hops` | value | `REALM_SERVER_TRUSTED_PROXY_HOPS` | `trustedProxyHops` | `1` (range `1..16`, counts from right of XFF) |
| `--log-level` | value | `REALM_SERVER_LOG_LEVEL` | `logLevel` | `"info"` (`debug\|info\|warn\|error\|silent`) |
| `--worker-mode` | value | `REALM_SERVER_WORKER_MODE` | `workerMode` | `"thread"` (`thread\|inline`) |
| `--max-games-per-worker` | value | `REALM_SERVER_MAX_GAMES_PER_WORKER` | `maxGamesPerWorker` | `12` (range `1..256`) |
| `--max-workers` | value | `REALM_SERVER_MAX_WORKERS` | `maxWorkers` | `clamp(availableParallelism(), 1, 64)` (max `128`) |
| `--enable-bnet-events` | bool | `REALM_SERVER_ENABLE_BNET_EVENTS` | `enableBattleNetEvents` | `false` (stock 1.13c) |
| `--admin-host` | value | `REALM_ADMIN_HOST` | `admin.host` | `"127.0.0.1"` (loopback only by default) |
| `--admin-port` | value | `REALM_ADMIN_PORT` | `admin.port` | `9090` |
| `--admin-accounts-file` | value | `REALM_ADMIN_ACCOUNTS_FILE` *(recommended)* | `admin.accountsFile` | *(recommended multi-admin JSON file; overrides inline `admin.accounts`)* |
| `--admin-token` *(avoid in prod CLI — visible in `ps`)* | value | `REALM_ADMIN_TOKEN` *(legacy/hybrid)* | `admin.token` | *(optional when `accounts` / `accountsFile` has >=1 enabled account; else required fail-closed)* |
| `--allow-non-localhost-admin` | bool | `REALM_ADMIN_ALLOW_NON_LOCALHOST` | `admin.allowNonLocalhostAdmin` | `false` |

*(Boolean flags accept `--flag`, `--flag=true|false|1|0|yes|no`, or `--flag true|false`.)*

#### Additional JSON Config Keys (`realm-server/config.ts` & `admin/admin-server.ts`)

| JSON Key | Default | Valid Range / Notes |
| --- | --- | --- |
| `realmInfo` | `{ id: 1, title: "Classic 1.13c", description: "Closed Realm (1.13c)" }` | `id` in `1..65535`. |
| `defaultChatChannel` | `"Diablo II"` | Initial `/ws/chat` channel. |
| `maxGames` | `1000` | `1..65535`. |
| `maxCharsPerAccount` | `8` | `1..64`. |
| `maxBackupsPerChar` | `20` | `1..500`. |
| `enforceClassicClassRestriction` | `false` | When `true`, blocks Druid/Assassin in Classic. |
| `persistSessions` | `false` | When `true`, stores bearer sessions as sharded atomic files in `<dataDir>/sessions/<xx>/<sha256>.json` (256 `00`–`ff` shards, mode `0o600`; automatically and idempotently migrates and unlinks any legacy `<dataDir>/sessions/sessions.json` on startup). |
| `sessionTtlMs` | `86400000` (24 h) | `1,000..2,592,000,000` (30 d). |
| `slidingSessionExpiration` | `false` | Refreshes expiry on use if `true`. |
| `joinTokenTtlMs` | `30000` (30 s) | `500..600,000`. |
| `chatAuthTimeoutMs` / `gameHelloTimeoutMs` / `c2sLogonTimeoutMs` | `5000` / `5000` / `10000` | Auth/handshake timeouts in ms. |
| `tickIntervalMs` | `40` (25 FPS) | `5..1,000` (keep `40` for stock 1.13c). |
| `minWorkers` | `0` | `0..maxWorkers`; pre-warms worker threads if `> 0`. |
| `workerReadyTimeoutMs` / `workerRpcTimeoutMs` / `workerShutdownTimeoutMs` | `15000` / `15000` / `5000` | Worker lifecycle timeouts in ms. |
| `workerCrashRespawnDelayMs` / `workerCrashMaxRespawnDelayMs` | `50` / `30000` | Exponential backoff on consecutive crashes. |
| `maxConsecutiveWorkerCrashes` / `workerHealthyResetMs` | `5` / `10000` | Circuit breaker threshold & healthy reset window. |
| `periodicSaveIntervalMs` | `300000` (5 min) | `0..86,400,000` (`0` = native 8192-frame / `327.68s` only). |
| `saveRetryDelaysMs` | `[50, 200, 500]` | Up to 10 integers `0..60,000`. |
| `shutdownSaveTimeoutMs` | `15000` | `100..300,000`. Keep `< TimeoutStopSec` in `systemd`. |
| `emptyGameCheckIntervalMs` / `maintenanceSweepIntervalMs` | `5000` / `5000` | Periodic sweep intervals. |
| `emptyGameInitialTimeoutMs` / `emptyGameTimeoutMs` | *(unset — stock `#10024`)* | Leave unset in production for authentic `#10024` behavior. |
| `ladderSeasonStart` | `{ lo: 0, hi: 0 }` | Windows `FILETIME` `{ lo: u32, hi: u32 }`. |
| `limits.maxHttpBodyBytes` | `65536` (64 KiB) | `256..1,048,576`. Exceeding returns `413` + socket close. |
| `limits.maxChatFrameBytes` | `8192` (8 KiB) | `256..262,144`. |
| `limits.maxGamePayloadBytes` | `65536` (64 KiB) | `256..65,536` (WS `maxPayload` = `28 + value`). |
| `limits.maxWsOutboundBufferBytes` | `1048576` (1 MiB) | `1,024..67,108,864`. Stalled socket killed with `1008`. |
| `limits.maxConnectionsPerIp` / `limits.maxGlobalConnections` | `20` / `2000` | **Important:** enforced on raw TCP `socket.remoteAddress` (see warning below!). |
| `limits.rateLimit.register` | `{ maxRequests: 5, windowMs: 60000, burst: 5 }` | Per-IP token bucket (`429` + `Retry-After`). |
| `limits.rateLimit.login` | `{ maxRequests: 15, windowMs: 60000, burst: 10 }` | Per-IP token bucket (`429` + `Retry-After`). |
| `limits.rateLimit.api` | `{ maxRequests: 120, windowMs: 60000, burst: 40 }` | Per-IP token bucket (`429` + `Retry-After`). |
| `admin.enabled` | `true` if `admin` block present | Set `false` to disable embedded admin listener. |
| `admin.accounts` / `admin.accountsFile` | `[]` / *(unset)* | Multi-admin hashed account entries (mutually exclusive; max 256 accounts; `accountsFile` <= 256 KiB, symlinks/FIFOs rejected, warns on `(mode & 0o027) !== 0`). |
| `admin.actorHeader` | `"x-admin-actor"` | **Deprecated no-op** for audit `actor` binding (retained for backward config compatibility; audit `actor` is always bound to authenticated `principal.id`). |
| `admin.auditLogPath` | `"<dataDir>/audit/admin-audit.ndjson"` | Append-only JSONL audit file path. |
| `admin.maxJsonBodyBytes` | `65536` (64 KiB) | `256..1,048,576`. |
| `admin.maxSaveImportBytes` | `32768` (32 KiB) | `1,024..262,144` (caps raw HTTP body for both JSON+base64 and binary). |
| `admin.maxFailedAuthPerMinute` | `30` | Per-IP failed-auth cap (`0..10,000`, `0` disables); returns `429` + `Retry-After` (never cleared on auth success). |
| `admin.maxFailedAuthPerPrincipalPerMinute` | `= maxFailedAuthPerMinute` | Per-principal failed-auth cap (`0..10,000`, `0` disables); cleared upon valid auth for that principal. |

> **CRITICAL — `limits.maxConnectionsPerIp` Behind a Local Reverse Proxy:**
> In `realm-server/server.ts`, `ConnectionTracker.tryAcquire(socket.remoteAddress)` runs at the TCP `connection` event **before** HTTP headers exist (it does **not** parse `X-Forwarded-For`). When terminating TLS at Nginx on `127.0.0.1`, every proxied HTTP and WebSocket socket shares `socket.remoteAddress = 127.0.0.1`. Raise `limits.maxConnectionsPerIp` to match `limits.maxGlobalConnections` (e.g. `2000`) and enforce per-client-IP connection limits in Nginx with `limit_conn`. Per-IP HTTP rate limits (`register`, `login`, `api`) **do** read `X-Forwarded-For` from the rightmost `trustedProxyHops` entry when `trustProxy: true`.

### 3.2 Production JSON Config (`/etc/d2-realm/config.json`)

**Mode A (Recommended): Behind local Nginx TLS reverse proxy** (daemon binds loopback `127.0.0.1:8443`, `tls: false` allowed on loopback):

```json
{
  "host": "127.0.0.1",
  "port": 8443,
  "tls": false,
  "dataDir": "/srv/d2-realm/data",
  "drlgBundleDir": "/opt/diablo2-web/public/act-packs/tiles",
  "realmInfo": {
    "id": 1,
    "title": "Classic 1.13c",
    "description": "Closed Realm (1.13c)"
  },
  "defaultChatChannel": "Diablo II",
  "corsAllowedOrigins": ["https://<REALM_DOMAIN>"],
  "trustProxy": true,
  "trustedProxyHops": 1,
  "logLevel": "info",
  "workerMode": "thread",
  "maxGamesPerWorker": 6,
  "maxWorkers": 8,
  "minWorkers": 1,
  "maxGames": 1000,
  "maxCharsPerAccount": 8,
  "maxBackupsPerChar": 20,
  "persistSessions": false,
  "tickIntervalMs": 40,
  "periodicSaveIntervalMs": 300000,
  "saveRetryDelaysMs": [50, 200, 500],
  "shutdownSaveTimeoutMs": 15000,
  "maxConsecutiveWorkerCrashes": 5,
  "workerHealthyResetMs": 10000,
  "enableBattleNetEvents": false,
  "ladderSeasonStart": { "lo": 0, "hi": 0 },
  "limits": {
    "maxHttpBodyBytes": 65536,
    "maxChatFrameBytes": 8192,
    "maxGamePayloadBytes": 65536,
    "maxWsOutboundBufferBytes": 1048576,
    "maxConnectionsPerIp": 2000,
    "maxGlobalConnections": 2000,
    "rateLimit": {
      "register": { "maxRequests": 5, "windowMs": 60000, "burst": 5 },
      "login": { "maxRequests": 15, "windowMs": 60000, "burst": 10 },
      "api": { "maxRequests": 120, "windowMs": 60000, "burst": 40 }
    }
  },
  "admin": {
    "enabled": true,
    "host": "127.0.0.1",
    "port": 9090,
    "allowNonLocalhostAdmin": false,
    "actorHeader": "x-admin-actor",
    "maxSaveImportBytes": 32768,
    "maxFailedAuthPerMinute": 30
  }
}
```

*(Note: omit `"token"` from `config.json` and supply `REALM_ADMIN_ACCOUNTS_FILE=/etc/d2-realm/admins.json` and/or legacy `REALM_ADMIN_TOKEN` via `/etc/d2-realm/realm.env` so secrets stay isolated in root/service-only files. Adjust `maxGamesPerWorker` and `maxWorkers` to match host sizing in [§6.2](#62-capacity--sizing-guidance).)*

### 3.2.1 Multi-Admin RBAC Setup & Zero-Downtime Legacy Token Migration

For multi-operator environments, provision `/etc/d2-realm/admins.json` (`chown root:d2realm`, `chmod 0640`) using `tools/admin-hash-secret.ts` (accepts secrets strictly via `--stdin` or `REALM_ADMIN_SECRET_INPUT`, never raw CLI flags):

```bash
# Hash a moderator account (scrypt-v1 default) and a least-privilege Prometheus scraper (metrics:read only)
MOD_SECRET="$(openssl rand -base64 32)"
printf '%s' "$MOD_SECRET" | "$RUNNER" tools/admin-hash-secret.ts --id=ops-mod --role=moderator --stdin
unset MOD_SECRET

PROM_SECRET="$(openssl rand -base64 32)"
printf '%s' "$PROM_SECRET" | "$RUNNER" tools/admin-hash-secret.ts \
  --id=prom-scraper --role=viewer --scheme=sha256-salted-v1 \
  --deny=overview:read,audit:read,rooms:read,players:read,accounts:read,saves:read,motd:read,world_events:read \
  --stdin
unset PROM_SECRET
```

| Role | Default Permissions |
| --- | --- |
| `viewer` | `overview:read`, `metrics:read`, `audit:read`, `rooms:read`, `players:read`, `accounts:read`, `saves:read`, `motd:read`, `world_events:read` |
| `moderator` | All `viewer` permissions + `players:kick`, `players:ban`, `broadcast:send`, `motd:write`, `rooms:close`, `rooms:control` (non-sandbox only) |
| `superadmin` | All 20 permissions (adds `rooms:control_sandbox`, `players:password_reset`, `saves:write`, `world_events:write`, `server:drain`) |

**Zero-downtime migration from legacy `REALM_ADMIN_TOKEN`:**
1. **Step 1 (Hybrid Mode):** Place `{"version":1,"accounts":[...]}` in `/etc/d2-realm/admins.json` (`chown root:d2realm`, `chmod 0640`), add `REALM_ADMIN_ACCOUNTS_FILE=/etc/d2-realm/admins.json` alongside existing `REALM_ADMIN_TOKEN=<SECRET>` in `/etc/d2-realm/realm.env`, and restart `d2-realm.service`. Both credentials authenticate cleanly; audit logs attribute legacy token requests to `actor: "legacy-admin"` and multi-admin requests to `actor: "<ADMIN_ID>"` (client `X-Admin-Actor` is ignored).
2. **Step 2 (Cutover Clients & Prometheus):** Transition operators to `Authorization: Bearer <ADMIN_ID>:<ADMIN_SECRET>` (verify identity & permissions via `GET /admin/api/me`), and update `/etc/prometheus/secrets/d2-realm-admin.token` to `<PROM_ID>:<PROM_SECRET>` for the `metrics:read`-only account.
3. **Step 3 (Retire Legacy Token):** Remove `REALM_ADMIN_TOKEN` from `/etc/d2-realm/realm.env` and restart `d2-realm.service`.

**Mode B (Alternative): Direct TLS termination (no reverse proxy):** replace `host`, `tls`, `trustProxy`, and `maxConnectionsPerIp` (`caPath` is optional — omit the key completely rather than setting `""` if no custom CA chain file is needed):

```json
{
  "host": "0.0.0.0",
  "port": 8443,
  "tls": {
    "certPath": "<TLS_CERT_PATH>",
    "keyPath": "<TLS_KEY_PATH>",
    "caPath": "<TLS_CA_PATH>"
  },
  "trustProxy": false,
  "limits": {
    "maxConnectionsPerIp": 20,
    "maxGlobalConnections": 2000
  }
}
```

### 3.3 Hardened `systemd` Unit (`/etc/systemd/system/d2-realm.service`)

```ini
[Unit]
Description=Diablo II 1.13c Closed-Realm Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=d2realm
Group=d2realm
WorkingDirectory=/opt/diablo2-web
Environment=NODE_ENV=production
EnvironmentFile=/etc/d2-realm/realm.env
# Use /usr/bin/node if your Node 24 binary supports native type-stripping;
# otherwise keep /opt/diablo2-web/node_modules/.bin/tsx.
ExecStart=/opt/diablo2-web/node_modules/.bin/tsx /opt/diablo2-web/realm-server/index.ts --config=/etc/d2-realm/config.json

# Graceful shutdown: exceeds shutdownSaveTimeoutMs(15s) + workerShutdownTimeoutMs(5s) + lockRelease(5s)
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
UMask=0077

# Process & filesystem hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectControlGroups=true
ProtectKernelTunables=true
ProtectKernelModules=true
ReadWritePaths=/srv/d2-realm/data

StandardOutput=journal
StandardError=journal
SyslogIdentifier=d2-realm

[Install]
WantedBy=multi-user.target
```

Reload `systemd` after placing the unit: `sudo systemctl daemon-reload` (do **not** enable/start until Step 5 below).

### 3.4 Reverse-Proxy Config Example (Nginx)

```nginx
# In http {} block: per-client-IP concurrent TCP/WS cap (mirrors daemon maxConnectionsPerIp)
limit_conn_zone $binary_remote_addr zone=d2realm_conn_per_ip:10m;

map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

upstream d2_realm_backend {
    server 127.0.0.1:8443;
    keepalive 64;
}

server {
    # Modern Nginx >= 1.25.1 syntax (for Nginx < 1.25.1, use: listen 443 ssl http2; listen [::]:443 ssl http2;)
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name <REALM_DOMAIN>;

    ssl_certificate     <TLS_CERT_PATH>;
    ssl_certificate_key <TLS_KEY_PATH>;
    ssl_protocols       TLSv1.2 TLSv1.3;

    # Slightly above daemon maxHttpBodyBytes (64 KiB) so daemon returns structured 413 JSON
    client_max_body_size 128k;

    # Static web client (play.html + act-packs)
    root /opt/diablo2-web/dist;
    index play.html;

    # Realm JSON REST API
    location /api/v1/ {
        limit_conn d2realm_conn_per_ip 20;
        proxy_pass http://d2_realm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection        "";
        proxy_read_timeout 30s;
        proxy_send_timeout 30s;
    }

    # Realm Chat & Game WebSockets (long-lived, unbuffered)
    location ~ ^/ws/(chat|game)$ {
        limit_conn d2realm_conn_per_ip 20;
        proxy_pass http://d2_realm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $connection_upgrade;
        proxy_buffering    off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    # NEVER proxy /admin/ or 127.0.0.1:9090 publicly!
    # Access Admin exclusively via SSH tunnel:
    #   ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<PROD_HOST>
}
```

> If a CDN or upstream load balancer sits in front of Nginx, increment `trustedProxyHops` accordingly (e.g. `2`) so `extractClientIp` picks the real client IP instead of the CDN edge and clients cannot spoof earlier `X-Forwarded-For` entries.

### 3.5 Multi-Node Cluster & SQLite/Litestream Configuration Reference

For horizontally scaled deployments (**1 Control Plane + N stateless Game Nodes + SQLite/Litestream**), all settings continue to follow strict `file < env < CLI` precedence:

| CLI Flag | Type | Env Variable | JSON Config Key | Default / Notes |
| --- | --- | --- | --- | --- |
| `--role` | value | `REALM_SERVER_ROLE` | `role` | `"all"` (`all\|control\|game-node`). Single-machine default is `"all"`. |
| `--storage` | value | `REALM_SERVER_STORAGE` | `storage` | `"file"` (`file\|sqlite`). Use `"sqlite"` on Control Plane with Litestream. |
| `--sqlite-path` | value | `REALM_SERVER_SQLITE_PATH` (alias: `REALM_SQLITE_PATH`; primary wins when non-empty) | `sqlitePath` | `<dataDir>/realm.sqlite`. |
| `--sqlite-busy-timeout-ms` | value | `REALM_SERVER_SQLITE_BUSY_TIMEOUT_MS` / `REALM_SQLITE_BUSY_TIMEOUT_MS` | `sqliteBusyTimeoutMs` | `5000` (SQLite `PRAGMA busy_timeout` in ms). |
| `--sqlite-wal-autocheckpoint` | value | `REALM_SERVER_SQLITE_WAL_AUTOCHECKPOINT` (alias: `REALM_SQLITE_WAL_AUTOCHECKPOINT`; primary wins when non-empty) | `sqliteWalAutocheckpoint` | `1000` (`0..100000`; set `0` when Litestream exclusively drives checkpoints). |
| `--cluster-host` | value | `REALM_CLUSTER_HOST` | `cluster.host` | `"127.0.0.1"` (`role: "control"` internal RPC listen host). |
| `--cluster-port` | value | `REALM_CLUSTER_PORT` | `cluster.port` | `9443` (internal Control Plane RPC port; **NEVER** expose publicly). |
| `--cluster-secret` *(avoid in prod CLI — visible in `ps`)* | value | `REALM_CLUSTER_SECRET` *(recommended)* | `cluster.secret` | Required (`>= 16` chars, no whitespace/control chars) for `control` and `game-node`. Supply via root-owned `0600` `/etc/d2-realm/realm.env`! |
| `--cluster-tls-cert` / `--cluster-tls-key` / `--cluster-tls-ca` | value | `REALM_CLUSTER_TLS_CERT` / `REALM_CLUSTER_TLS_KEY` / `REALM_CLUSTER_TLS_CA` | `cluster.tls.*` / `cluster.clientTls.*` | Required on non-loopback cluster RPC links unless `--allow-insecure-non-local-rpc` is explicitly set (private WireGuard/VPC only). |
| `--allow-insecure-non-local-rpc` (alias: `--cluster-allow-insecure-non-local-rpc`; last flag wins) | bool | `REALM_ALLOW_INSECURE_NON_LOCAL_RPC` (alias: `REALM_CLUSTER_ALLOW_INSECURE_NON_LOCAL_RPC`; the primary name wins when both are set and non-empty) | `cluster.allowInsecureNonLocalRpc` | `false`. Plaintext non-loopback `ws://` / `tls: false` fails closed unless explicitly opted in on private WireGuard/VPC links. |
| `--node-id` | value | `REALM_NODE_ID` | `cluster.nodeId` | Required for `game-node` (`/^[a-z0-9][a-z0-9_-]{0,31}$/`, routed at `/ws/game/<nodeId>`). |
| `--node-region` | value | `REALM_NODE_REGION` | `cluster.region` | `"default"` (e.g. `cn-sh`, `cn-hk`, `us-west`). |
| `--control-url` | value | `REALM_CONTROL_URL` | `cluster.controlUrl` | Required for `game-node` (e.g. `wss://<CONTROL_HOST>:9443`; rejects embedded credentials, `?query`, `#hash`). |
| `--expected-drlg-hash` | value | `REALM_EXPECTED_DRLG_HASH` | `cluster.expectedDrlgHash` | Optional SHA-256 DRLG bundle pin on Control Plane (auto-pinned from first real node when omitted). |
| `--node-max-games` | value | `REALM_NODE_MAX_GAMES` | `cluster.maxGames` | Max concurrent games hosted by this Game Node (defaults to `maxWorkers * maxGamesPerWorker`). |
| `--heartbeat-interval-ms` / `--heartbeat-timeout-ms` | value | `REALM_CLUSTER_HEARTBEAT_INTERVAL_MS` / `REALM_CLUSTER_HEARTBEAT_TIMEOUT_MS` | `cluster.heartbeatIntervalMs` / `cluster.heartbeatTimeoutMs` | `5000` / `15000`. |
| `--lease-ttl-ms` / `--lease-renew-interval-ms` / `--lease-safety-margin-ms` | value | `REALM_CLUSTER_LEASE_TTL_MS` / `REALM_CLUSTER_LEASE_RENEW_INTERVAL_MS` / `REALM_CLUSTER_LEASE_SAFETY_MARGIN_MS` | `cluster.leaseTtlMs` / `cluster.leaseRenewIntervalMs` / `cluster.leaseSafetyMarginMs` | `30000` / `10000` / `5000` (monotonic local active-kick margin prevents split-brain island farming; startup fails closed unless `leaseRenewIntervalMs + leaseSafetyMarginMs < leaseTtlMs`, and overriding `leaseTtlMs` alone derives scaled renew/margin defaults `min(10000, max(200, floor(leaseTtlMs / 3)))` and `min(5000, max(100, floor(leaseTtlMs / 6)))`). |
| `--pending-save-dump-dir` | value | `REALM_CLUSTER_PENDING_SAVE_DUMP_DIR` | `cluster.pendingSaveDumpDir` | Optional directory on Game Node for diagnostic `0600` `.pending.d2s` dumps on offline retry exhaustion (never auto-replayed). |

> **Path rule (`dataDir` / `sqlitePath`):** the data directory may be, or sit under, a symlink (for example a link to a mounted volume) — it is resolved to its real location and used from there; the SQLite database file itself and its `-wal` / `-shm` files must not be symlinks, and the server, the migrator, the importer, and `deploy/restore-from-litestream.sh` all refuse to start on one.

> **Security Hygiene (Cluster Secret):** Always store `REALM_CLUSTER_SECRET` in `/etc/d2-realm/realm.env` (`chown root:root`, `chmod 0600`) loaded by `systemd` `EnvironmentFile=` before privilege drop. Never pass `--cluster-secret=<value>` on a production command line where local users or monitoring scripts can read it from `ps` / `/proc/<pid>/cmdline`.

---

## 4. Maintenance Window Step-by-Step Procedure

### Step 1 (T-15m → T+0): Announce Maintenance & Drain Legacy Stack
1. Announce maintenance at T-15m, T-5m, and T-1m on legacy PvPGN / D2GS (`announce`).
2. At T+0, put Nginx into maintenance mode (HTTP `503` page) and block new client connections to legacy BNCS/MCP/WS-bridge.
3. Wait for active D2GS games to exit cleanly and confirm `d2dbs` has flushed all pending character saves (check legacy `d2dbs` log for idle save queue and zero active locks).

### Step 2 (T+0 → T+3m): Freeze Legacy Services (Do NOT Delete!)
Stop services in safe dependency order (game server first so final saves land in `d2dbs`, then realm control, then save daemon, then `bnetd`):

```bash
# Substitute exact legacy unit names on <PROD_HOST>
sudo systemctl stop <d2gs-service>
sleep 5   # Allow final d2dbs writes to settle
sudo systemctl stop <d2cs-service>
sudo systemctl stop <d2dbs-service>
sudo systemctl stop <bnetd-service>
sudo systemctl stop <legacy-ws-bridge-service>

# Confirm zero legacy processes still hold open files under /srv/pvpgn/var
sudo lsof +D /srv/pvpgn/var 2>/dev/null || echo "OK: no open file handles"
```

> **DO NOT** run `rm` or `mv` on `/srv/pvpgn/var/` or legacy binaries/configs. Keep them completely intact for rollback.

### Step 3 (T+3m → T+6m): Immutable Pre-Cutover Backup Archive

```bash
set -o pipefail
export CUTOVER_TS="$(date -u +%Y%m%dT%H%M%SZ)"
echo "CUTOVER_TS=$CUTOVER_TS"

sudo install -d -m 0700 /srv/backups
sudo tar -czf "/srv/backups/pvpgn-var-pre-cutover-${CUTOVER_TS}.tar.gz" -C /srv/pvpgn var
sudo sha256sum "/srv/backups/pvpgn-var-pre-cutover-${CUTOVER_TS}.tar.gz" \
  | sudo tee "/srv/backups/pvpgn-var-pre-cutover-${CUTOVER_TS}.sha256"
```

Copy the archive + `.sha256` off-host. *(Note: `CUTOVER_EPOCH_MS` is recorded in Step 4e **after** the real import completes, immediately before starting `d2-realm`, so legacy records defaulted to import time are never misclassified as post-cutover edits.)*

### Step 4 (T+6m → T+12m): Final Dry-Run & Production Import

> **Important (read permissions & `pipefail`):** `pvpgn-importer.ts`'s `listSubEntries()` catches directory read errors (such as `EACCES`) and returns `[]`, which would silently import `0` records if run under an unprivileged user lacking read access to `/srv/pvpgn/var`. Always enable `set -o pipefail`, verify directory readability first, run the importer as a user with read access to `/srv/pvpgn/var` (e.g. `sudo` or a read-only PvPGN group user), then `chown` `/srv/d2-realm/data` to `d2realm:d2realm`.

```bash
set -o pipefail
cd /opt/diablo2-web
export RUNNER="./node_modules/.bin/tsx"
test -n "$CUTOVER_TS"
sudo install -d -m 0700 /srv/backups/cutover-reports

# Verify read access to PvPGN source subdirectories before running importer
for sub in users charsave charinfo ladders; do
  if sudo test -d "/srv/pvpgn/var/${sub}"; then
    sudo test -r "/srv/pvpgn/var/${sub}" -a -x "/srv/pvpgn/var/${sub}"
    echo "OK readable: /srv/pvpgn/var/${sub} ($(sudo find "/srv/pvpgn/var/${sub}" -mindepth 1 -maxdepth 1 | wc -l) entries)"
  else
    echo "NOTE absent: /srv/pvpgn/var/${sub}"
  fi
done

# 4a. Dry-run first (writes zero files)
sudo "$RUNNER" realm-server/import/pvpgn-importer.ts \
  --pvpgn /srv/pvpgn/var \
  --out /srv/d2-realm/data \
  --dry-run \
  | sudo tee "/srv/backups/cutover-reports/dry-run-${CUTOVER_TS}.json" > /dev/null

# Review summary counts (pass CUTOVER_TS via argv — sudo env_reset drops exported env vars!)
sudo node -e '
  const fs = require("node:fs");
  const ts = process.argv[1];
  if (!ts) throw new Error("Missing CUTOVER_TS argument");
  const r = JSON.parse(fs.readFileSync(`/srv/backups/cutover-reports/dry-run-${ts}.json`, "utf8"));
  const { issues, orphanSaves, missingSaves, corruptSaves, ...summary } = r;
  console.log(JSON.stringify({ ...summary, issueCount: issues.length }, null, 2));
' "$CUTOVER_TS"
```

- **Go/No-Go Gate A:** Abort and restart legacy stack if unexpected `corruptSavesSkipped`, `malformedAccountsSkipped`, or major count drops appear relative to rehearsal.

```bash
set -o pipefail
cd /opt/diablo2-web
test -n "$CUTOVER_TS"

# 4b. Fresh real import (add --season-start-unix <sec> only if using a non-zero season start)
#     Run under sudo (or a user with confirmed read access to /srv/pvpgn/var), then chown to d2realm.
sudo install -d -m 0700 -o d2realm -g d2realm /srv/d2-realm
sudo "$RUNNER" realm-server/import/pvpgn-importer.ts \
  --pvpgn /srv/pvpgn/var \
  --out /srv/d2-realm/data \
  | sudo tee "/srv/backups/cutover-reports/import-${CUTOVER_TS}.json" > /dev/null

# Assert dry-run vs real-import 100% count parity AND non-zero imported records
sudo node -e '
  const fs = require("node:fs");
  const ts = process.argv[1];
  if (!ts) throw new Error("Missing CUTOVER_TS argument");
  const dry = JSON.parse(fs.readFileSync(`/srv/backups/cutover-reports/dry-run-${ts}.json`, "utf8"));
  const real = JSON.parse(fs.readFileSync(`/srv/backups/cutover-reports/import-${ts}.json`, "utf8"));
  for (const k of [
    "accountsImported", "malformedAccountsSkipped", "duplicateAccountsSkipped",
    "charsImported", "newbieSavesConverted", "orphanSavesSkipped", "missingSavesSkipped",
    "missingAccountCharsSkipped", "malformedCharinfoSkipped", "invalidCharNamesSkipped",
    "duplicateCharsSkipped", "corruptSavesSkipped", "ladderEntries",
  ]) {
    if (dry[k] !== real[k]) throw new Error(`Count mismatch on ${k}: dry=${dry[k]} real=${real[k]}`);
  }
  if (real.accountsImported <= 0) {
    throw new Error("Refusing to proceed: accountsImported === 0 (check /srv/pvpgn/var readability)");
  }
  console.log(`OK parity: accounts=${real.accountsImported}, chars=${real.charsImported} (newbie=${real.newbieSavesConverted}), ladder=${real.ladderEntries}`);
' "$CUTOVER_TS"

# 4c. Lock down ownership & permissions
sudo chown -R d2realm:d2realm /srv/d2-realm/data
sudo chmod 0700 /srv/d2-realm/data
sudo chmod 0700 /srv/d2-realm/data/audit

# 4d. Verify 100% .d2s checksum & parse of imported saves (explicit ESM + no top-level await)
sudo -u d2realm "$RUNNER" --input-type=module -e '
  import { resolve } from "node:path";
  import { pathToFileURL } from "node:url";
  async function main() {
    const { FileRealmStorage } = await import(pathToFileURL(resolve(process.cwd(), "realm-server/storage/file-storage.ts")).href);
    const { getDefault113cItemDataTables, tryReadD2sSave113c, verifyD2sChecksum } = await import(pathToFileURL(resolve(process.cwd(), "src/netproto/index.ts")).href);
    const tables = getDefault113cItemDataTables();
    const s = new FileRealmStorage({ dataDir: "/srv/d2-realm/data", tables });
    const metas = await s.characters.listAll();
    let bad = 0;
    for (const m of metas) {
      const rec = await s.characters.get(m.charName);
      if (!rec || !verifyD2sChecksum(rec.d2sBytes) || !tryReadD2sSave113c(rec.d2sBytes, tables).ok) {
        console.error("BAD SAVE:", m.charName);
        bad++;
      }
    }
    console.log(`Verified ${metas.length} .d2s files, bad=${bad}`);
    if (bad > 0) process.exitCode = 1;
  }
  main().catch((err) => { console.error(err); process.exitCode = 1; });
'

# 4e. Record CUTOVER_EPOCH_MS AFTER import completes (immediately before starting d2-realm)
export CUTOVER_EPOCH_MS="$(node -e 'console.log(Date.now())')"
printf '%s\n' "$CUTOVER_EPOCH_MS" \
  | sudo tee "/srv/backups/cutover-reports/cutover-epoch-${CUTOVER_TS}.txt"
echo "Record in change ticket: CUTOVER_TS=$CUTOVER_TS  CUTOVER_EPOCH_MS=$CUTOVER_EPOCH_MS"
```

Record `CUTOVER_EPOCH_MS` in the change ticket (used for Scenario B delta export in [`rollback-plan.md`](./rollback-plan.md) if rollback is ever required).

### Step 5 (T+12m → T+14m): Start `d2-realm.service`

```bash
sudo systemctl enable d2-realm.service
sudo systemctl start d2-realm.service
sudo systemctl status d2-realm.service --no-pager

# Confirm critical startup JSON log lines
sudo journalctl -u d2-realm -n 50 --no-pager
```

Confirm all three lines appear with zero `level:"error"` lines:
1. `"component":"drlg-loader","msg":"Loaded shared 5-Act DRLG bundle into SharedArrayBuffer"` (`binByteLength: 21685227`)
2. `"component":"server","msg":"Realm server listening"` (`hasFullDrlg: true`, `workerMode: "thread"`, `enableBattleNetEvents: false`)
3. `"component":"admin","msg":"Admin HTTP server listening"` (`loopbackOnly: true`, `url: "http://127.0.0.1:9090/admin/"`)

Also verify listener bindings:

```bash
sudo ss -tlnp | grep -E ':(8443|9090)\b'
# Expect: 127.0.0.1:8443 (proxy mode) and 127.0.0.1:9090 (NEVER 0.0.0.0:9090)
```

### Step 6 (T+14m → T+20m): Post-Cutover Smoke Tests (Before Opening Public Traffic)

Run every check against `http://127.0.0.1:8443` (or `https://<REALM_DOMAIN>` over internal allowlist) and `http://127.0.0.1:9090`:

1. **Public health:**
   ```bash
   curl -sf http://127.0.0.1:8443/api/v1/health
   # Expect: {"ok":true,"status":"ok","version":"1.13c"}
   ```
2. **Admin auth & status:**
   ```bash
   # Strip only the first '=' so base64 trailing '=' padding is preserved
   ADMIN_TOK=$(sudo awk '/^REALM_ADMIN_TOKEN=/{sub(/^REALM_ADMIN_TOKEN=/,""); print; exit}' /etc/d2-realm/realm.env)
   test -n "$ADMIN_TOK"
   # Unauthenticated & ?token= MUST fail closed (401)
   test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:9090/admin/api/status)" = "401"
   test "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:9090/admin/api/status?token=${ADMIN_TOK}")" = "401"
   # Authenticated MUST return 200 with full DRLG and zero errors (read full body; avoids SIGPIPE under pipefail)
   curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" http://127.0.0.1:9090/admin/api/status \
     | node -e 'const s = JSON.parse(require("node:fs").readFileSync(0,"utf8")).status; console.log(JSON.stringify({ status: s.status, version: s.version, workerMode: s.workerMode, hasFullDrlg: s.hasFullDrlg, sharedDrlgBytes: s.sharedDrlgBytes, storageErrorCount: s.storageErrorCount, workerCrashCount: s.workerCrashCount }, null, 2));'
   ```
3. **Migrated legacy test account login (`xsha1-v1` → `scrypt-v1`):**
   - Log in with a dedicated QA/ops legacy account using mixed password casing → verify `upgradedFromLegacyHash: true`.
   - Confirm `<dataDir>/accounts/<safeKey>.json` now shows `"scheme": "scrypt-v1"` and `"caseInsensitiveLegacy": true`.
   - Log in a second time with lowercase password → confirm `200`.
4. **REST endpoints:** verify `GET /api/v1/realms`, `GET /api/v1/characters`, and `GET /api/v1/ladder?mode=sc_exp` return `ok: true` with migrated data.
5. **`/ws/chat` first-frame auth & `?token=` rejection:**
   ```bash
   SESSION_TOK="<sessionToken-from-step-3>" "$RUNNER" --input-type=module -e '
     import WebSocket from "ws";
     async function main() {
       const tok = process.env.SESSION_TOK;
       if (!tok) throw new Error("Set SESSION_TOK");
       const qCode = await new Promise((res) => {
         const w = new WebSocket("ws://127.0.0.1:8443/ws/chat?token=dummy");
         w.on("error", () => {});
         w.once("close", (code) => res(code));
       });
       if (qCode !== 4001) throw new Error(`Expected 4001 for ?token=, got ${qCode}`);
       const first = await new Promise((res, rej) => {
         const w = new WebSocket("ws://127.0.0.1:8443/ws/chat");
         w.once("open", () => w.send(JSON.stringify({ type: "auth", token: tok })));
         w.once("message", (d) => { const m = JSON.parse(String(d)); w.close(1000); res(m); });
         w.once("error", rej);
       });
       if (first.type !== "auth_ok") throw new Error(`Expected auth_ok, got ${JSON.stringify(first)}`);
       console.log("OK: /ws/chat rejected ?token= with 4001 and accepted first-frame auth");
     }
     main().catch((err) => { console.error(err); process.exitCode = 1; });
   '
   ```
6. **Create/join Act 1 game + Save & Exit:**
   ```bash
   # Option A: Pre-seed mode-0600 credentials file for a migrated QA account
   #           (without this, d2-bot.ts auto-generates a random password and fails with 401;
   #            passing --password=<pw> with a non-existent --accounts-file also works, though
   #            the 0600 file avoids exposing credentials in ps).
   (
     umask 077
     cat <<'EOF' > /tmp/cutover-smoke-bot.json
   {
     "server": "http://127.0.0.1:8443",
     "realm": "Classic 1.13c",
     "updatedAt": "2026-01-01T00:00:00.000Z",
     "accounts": {
       "<qa-account>": {
         "username": "<qa-account>",
         "password": "<qa-password>",
         "defaultChar": "<qa-char>",
         "charClass": 1,
         "createdAt": "2026-01-01T00:00:00.000Z"
       }
     }
   }
   EOF
   )
   # Option B (brand-new QA account instead of migrated): run register + create-char first:
   #   "$RUNNER" tools/d2-bot.ts register --via=realm --url=http://127.0.0.1:8443 --accounts-file=/tmp/cutover-smoke-bot.json --account=<qa-account> --char=<qa-char> --class=1
   #   "$RUNNER" tools/d2-bot.ts create-char --via=realm --url=http://127.0.0.1:8443 --accounts-file=/tmp/cutover-smoke-bot.json --account=<qa-account> --char=<qa-char> --class=1

   "$RUNNER" tools/d2-bot.ts join \
     --via=realm --url=http://127.0.0.1:8443 \
     --accounts-file=/tmp/cutover-smoke-bot.json \
     --account=<qa-account> --char=<qa-char> \
     --game=SmokeCheck1 --create-game --idle=5 --world
   # Confirm zero lingering lock files and valid .d2s via Admin API
   sudo ls -la /srv/d2-realm/data/locks/
   curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" \
     "http://127.0.0.1:9090/admin/api/saves/<qa-char>"
   # Expect: "validChecksum": true, "validStructure": true, "locked": false
   # Delete temporary smoke credentials file immediately after use:
   rm -f /tmp/cutover-smoke-bot.json
   ```
7. **Admin identity, broadcast & audit log durability:**
   ```bash
   # Verify authenticated identity & RBAC permissions (works with <ADMIN_ID>:<ADMIN_SECRET> or legacy $ADMIN_TOK)
   curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" http://127.0.0.1:9090/admin/api/me
   curl -sf -X POST http://127.0.0.1:9090/admin/api/broadcast \
     -H "Authorization: Bearer ${ADMIN_TOK}" \
     -H 'Content-Type: application/json' \
     -d '{"scope":"global","message":"Cutover smoke check"}'
   curl -sf -H "Authorization: Bearer ${ADMIN_TOK}" "http://127.0.0.1:9090/admin/api/audit?limit=5"
   # Note: audit entry actor is bound strictly to authenticated principal ID ("legacy-admin" or <ADMIN_ID>)
   sudo stat -c '%a %U:%G %n' /srv/d2-realm/data/audit/admin-audit.ndjson
   # Expect: 600 d2realm:d2realm
   ```
8. **Browser client check:** load `https://<REALM_DOMAIN>/play.html` (pre-open allowlist), confirm default `realm-api` transport logs in, shows migrated characters, enters Act 1, saves & exits, and emits zero `?token=` query params in WS upgrade URLs.
9. Remove any temporary QA smoke files (`/tmp/cutover-smoke-bot.json`) and `unset ADMIN_TOK`.

- **Go/No-Go Gate B:** If **any** smoke test fails, execute **Scenario A (Instant Rollback)** in [`rollback-plan.md`](./rollback-plan.md) before opening player traffic.

### Step 7 (T+20m): Open Production Traffic
1. Switch Nginx to the `d2-realm` vhost (and updated static client bundle if applicable), verify `sudo nginx -t`, and reload `sudo systemctl reload nginx`.
2. Remove the maintenance page.
3. Open the Admin UI via `ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<PROD_HOST>` → `http://127.0.0.1:9090/admin/` and watch **Status**, **Rooms**, **Players** as players reconnect.
4. Keep legacy PvPGN services **disabled** (so a host reboot won't start both stacks), while keeping binaries, configs, and `/srv/pvpgn/var/` untouched on disk.
5. Announce maintenance complete.

### Step 8 (T+20m → T+72h): Hypercare & Ongoing Backups

| Checkpoint | Verification Focus |
| --- | --- |
| **T+15m** | Live logins & `upgradedFromLegacyHash` rate healthy; `storageErrorCount === 0`; `workerCrashCount === 0`; zero unexpected `401`/`429`/`5xx`; players saving & rejoining cleanly. |
| **T+1h** | Steady-state tick `p95Ms` & `overrunCount` within targets; RSS stable; no orphaned `*.lock.json`; check `sudo journalctl -u d2-realm --since "1 hour ago" --no-pager \| grep -E '"level":"(warn\|error)"'`. |
| **T+6h** | Confirm periodic saves firing cleanly (backup ring rotating up to 20 versions without errors); disk/inode growth matches budget; zero alert log events. |
| **T+24h** | Verify first automated off-host backup of `/srv/d2-realm/data` completed & passes checksum spot-check; review `xsha1-v1` → `scrypt-v1` migration progress. |
| **T+72h** | Review full 72h tick histogram, RSS trend, error logs, and `admin-audit.ndjson`; sign off transition from hypercare to steady-state operations. |

**Ongoing backup guidance for `/srv/d2-realm/data`:**
- Back up `accounts/`, `chars/`, `backups/`, `ladder/`, `meta/`, and `audit/admin-audit.ndjson` on a regular schedule (e.g. hourly incremental `rsync` or LVM/ZFS/Btrfs snapshot shipped off-host). Because all live writes are atomic (`O_CREAT|O_EXCL` temp + `fsync` + `rename`) and live saves are never overwritten with corrupt bytes, snapshots stay individually crash-consistent; any `locks/*.lock.json` present in a snapshot is cleaned safely by `recoverStaleLocks(bootId)` on restore (skip `*.tmp.*` when syncing).
- Retain `audit/admin-audit.ndjson` (append-only, `0600`) for compliance/incident investigation; if rotating offline, stop or rename atomically (`audit-log.ts` re-opens with `O_WRONLY|O_CREAT|O_APPEND|O_NOFOLLOW` mode `0o600` per write, so safe `mv` + compress of rotated archive does not lose lines).

---

## 5. Graceful Shutdown Sequence (Routine Restarts)

On `SIGTERM` or `SIGINT` (`systemctl stop d2-realm`), `realm-server/server.ts` executes this exact 7-stage ordered drain (sharing the `shutdownSaveTimeoutMs` = `15,000 ms` budget):

0. Marks `shuttingDown = true` (new `POST /api/v1/games`, `POST /api/v1/games/:name/join`, and WS upgrades immediately return `503`), cancels maintenance timer, and closes the Admin HTTP listener (flushing `admin-audit.ndjson`).
1. `gameManager.shutdownAllGames()` — ends every active game so the kernel saves modified online characters.
2. `saveCoordinator.flushAll(remainingBudget)` — waits for all queued/in-flight `.d2s` writes (including backoff retries).
3. `scheduler.shutdown()` — terminates all worker threads **before** releasing any lock so no live worker can emit late writes post-unlock.
4. Briefly drains any late saves emitted during worker teardown (`min(1000ms, remainingBudget)`). Logs `level:"error"` `"Shutdown save flush timed out with pending writes; preserving un-drained locks"` if anything remains pending.
5. `gameManager.releaseAllOwnedLocks(lockReleaseBudgetMs)` — budget is `min(5000ms, remainingBudget)` when `remainingBudget > 0`, falling back to `min(250ms, max(50ms, shutdownSaveTimeoutMs))` when `remainingBudget === 0` — releases locks **only** for drained characters (un-drained locks stay on disk for next-boot `recoverStaleLocks`).
6. Closes `/ws/game`, `/ws/chat`, destroys remaining active TCP sockets, closes the HTTP(S) listener, logs `"Realm server stopped cleanly"`, and exits `0`.

---

## 6. Monitoring, Telemetry, Benchmarks & Alert Thresholds

### 6.1 Verified Phase 7 Benchmark Baselines

All multi-worker runs below were measured on **2026-12-15** with the full 5-Act 1.13c DRLG bundle (`21,685,227`-byte single `SharedArrayBuffer`), 25 FPS (`40 ms`) tick budget, real OS `node:worker_threads`, `maxGamesPerWorker=6`, `periodicSaveIntervalMs=1000`, yielding **`0` crashes, `0` storage errors, `0` protocol errors, `0` leftover locks, and `100%` valid `.d2s` files**:

| Scenario | Workers (Layout) | Total Ticks | Overruns (`>=40ms`) | avg / p50 / p95 / p99 / max | `<10ms` Share | Periodic / Shutdown Saves | Shutdown | RSS / heapUsed |
| --- | --- | ---: | ---: | --- | ---: | --- | ---: | --- |
| **Single-game baseline** (Phase 6 Admin live check) | 1 | — | — | `1.87 / 1.04 / 2.78 / — / — ms` | — | — | — | — |
| **16 concurrent games** (3s sustain, host load ~12.5) | 3 (`6+6+4`) | 469 | 4 (`0.85%`, all cold-start; `0` steady-state) | `5.125 / 4.147 / 13.679 / 112.68 / 112.68 ms` *(warm w0 p99 `21.394ms`, w1 `32.177ms`)* | `95.1%` | `16/16` periodic | `75 ms` | `1208.2 MiB` / `129.2 MiB` |
| **16 concurrent games — dirty shutdown flush** (2.5s sustain, 2nd stat spend verified) | 3 (`6+6+4`) | 423 | 3 (`0.71%`) | `5.789 / 4.549 / 16.844 / — / — ms` | — | `12 → 28 (+16 periodic) → 44 (+16 dirty shutdown saves)` | `256 ms` | `1266.7 MiB` / — |
| **24 concurrent games** (4s sustain, host load ~12.0–12.6) | 4 (`6+6+6+6`) | 906 | 5 (`0.55%`, all cold-start; `0` steady-state) | `5.048 / 4.477 / 13.725 / 50.146 / 91.63 ms` *(warm w0 p99 `14.985ms`, w1 `16.421ms`)* | `94.6%` (`73.0% <5ms`) | `24/24` periodic (zero forced sweep) | `91 ms` | `1591.71 MiB` / `119.69 MiB` |

**Exact histogram bucket distributions:**
- **16g / 3w (469 ticks):** `<1ms: 3`, `<5ms: 333`, `<10ms: 110`, `<20ms: 16`, `<30ms: 2`, `<40ms: 1`, `>=40ms: 4`.
- **24g / 4w (906 ticks):** `<1ms: 3`, `<5ms: 658`, `<10ms: 196`, `<20ms: 38`, `<30ms: 6`, `<40ms: 0`, `>=40ms: 5`.

*(In both 16g/3w and 24g/4w, **100% of `>=40ms` ticks occurred during simultaneous cold-start room creation ramp-up**; steady-state overrun count was `0`. All 16/16 dirty-shutdown characters persisted both stat spends.)*

### 6.2 Capacity & Sizing Guidance

Derived directly from the verified measurements (~`66 MiB/game` total RSS at 24g/4w; ~`48 MiB` marginal RSS per extra game including worker isolate overhead vs 16g/3w; one shared `21.7 MB` DRLG `SharedArrayBuffer`):

| Target Peak Concurrent Games | Suggested `maxGamesPerWorker` | Suggested `maxWorkers` | Recommended vCPU | Estimated Steady RSS | Recommended Host RAM (with ≥1.5–2× headroom + OS/page cache) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| **24 games** | `6` (tight p99) | `4` | 6–8 vCPU | ~`1.6 GiB` | **4 GiB** |
| **48 games** | `6` (or `12` default) | `8` (or `4`) | 10–12 vCPU | ~`2.8–3.2 GiB` | **8 GiB** |
| **96 games** | `6`–`8` (or `12`) | `12`–`16` (or `8`) | 16–20 vCPU | ~`5.1–6.4 GiB` | **16 GiB** |

- **Tuning notes:**
  - Leave `1–2` CPU cores for the main event loop (HTTP/WS I/O, `SaveCoordinator`, `scrypt` login threads on `libuv` pool) and Nginx TLS termination.
  - Default `maxGamesPerWorker=12` reduces worker-isolate memory overhead; `maxGamesPerWorker=6` provides noticeably tighter `p99` latency headroom under full 5-Act combat and bursty room creation.
  - Heavy simultaneous room creation causes brief cold-start `>=40ms` ticks (e.g. `50–113 ms`); alert on **sustained steady-state** overrun rate, not isolated ramp-up ticks.

### 6.3 Structured JSON Logs & Built-In Alert Codes (`realm-server/logger.ts`)

- **Streams:** `debug` / `info` → `stdout`; `warn` / `error` → `stderr` (one JSON object per line). Because `systemd` stores `stdout`/`stderr` at default journal priority unless prefixed with `<N>`, filter warnings/errors by JSON field (`journalctl -u d2-realm --no-pager | grep -E '"level":"(warn|error)"'`), not `-p warning`.
- **Schema:** `{ level, ts, component, msg, gameId?, clientId?, workerId?, reqId?, ... }` — automatically redacts passwords, hashes, salts, bearer tokens, query-string tokens, cookies, API keys, and private keys as `[REDACTED]`.
- **Built-in structured `alert` fields (page/notify on ANY occurrence):**

| `alert` Value | Component | Severity | Meaning |
| --- | --- | --- | --- |
| `SAVE_FAILURE` | `save-coordinator` | **CRITICAL** | Character `.d2s` save failed after exhausting initial attempt + all `saveRetryDelaysMs` retries (default 4 attempts). |
| `CORRUPT_SAVE_NO_BACKUP` | `game-manager` | **CRITICAL** | Post-worker-crash recovery found corrupt live `.d2s` with no valid backup in ring. |
| `CORRUPT_SAVE_RESTORED` | `game-manager` | **HIGH** | Post-worker-crash recovery restored corrupt live `.d2s` from latest valid backup. |
| `WORKER_CRASH` | `scheduler` | **HIGH** | A game worker thread exited unexpectedly (`workerCrashCount`, `consecutiveCrashCount`, `affectedGameIds`). |
| `WORKER_CRASH_RECOVERED` | `game-manager` | **HIGH** | Cleanup completed for a crashed worker's affected games & locks (clients closed with `1011`). |
| `WORKER_RESPAWN_FAILED` | `scheduler` | **CRITICAL** | Replacement worker failed to spawn after a crash. |
| `WORKER_RESPAWN_HALTED` | `scheduler` | **CRITICAL** | Circuit breaker tripped (`consecutiveCrashCount >= maxConsecutiveWorkerCrashes`, default `5`); auto-respawn halted. |

### 6.4 `/admin/api/status` Metrics & Alert Thresholds

Poll `GET http://127.0.0.1:9090/admin/api/status` locally (e.g. every 15–30s via local collector) and alert on:

| Metric / Signal | Source | Warning | Critical |
| --- | --- | --- | --- |
| Daemon availability | `GET /api/v1/health` | 1 failed probe | 2+ consecutive failures (or `status !== "ok"`) |
| Tick `p95Ms` (steady-state) | `status.tickHistogram.p95Ms` / per-worker `histogram.p95Ms` | `> 20 ms` for 5 min | `> 35 ms` (or `> 40 ms` sustained) for 2 min |
| Tick overrun delta rate (steady-state, excl. cold-start bursts) | `Δstatus.totalOverrunCount / ΔtickHistogram.tickCount` | `> 2%` over 5 min | `> 10%` over 2 min |
| Storage / save errors | `status.storageErrorCount` | `Δ > 0` | Any `alert: "SAVE_FAILURE"` or recurring errors |
| In-flight save backlog | `status.inFlightSaves` | `> 20` for 1 min | `> 100` or stuck non-zero growth |
| Worker crashes | `status.workerCrashCount` / `workerRespawnCount` | `Δ >= 1` | `Δ >= 3` in 10 min or `WORKER_RESPAWN_HALTED` |
| Connection saturation | `status.connections.total` (`http`, `chatWs`, `gameWs`) | `> 75%` of `maxGlobalConnections` | `> 90%` of `maxGlobalConnections` |
| Process RSS | `status.memoryUsage.rss` | `> 75%` of host RAM budget | `> 90%` of host RAM budget (OOM risk) |
| Auth / rate-limit spikes | `journalctl` (`401`/`429`, `Rate limit exceeded`, `Rejected unauthorized admin`) | Elevated `429` bursts or single admin `401` | Sustained `401` on migrated accounts or repeated admin `401`/`429` |
| Open file descriptors | `/proc/$(systemctl show -p MainPID --value d2-realm)/fd` vs `LimitNOFILE` | `> 70%` | `> 85%` |
| Disk space & inodes | `df -h` / `df -i` on `/srv/d2-realm/data` | `> 75%` | `> 90%` |
| Stale lock files | `ls /srv/d2-realm/data/locks/*.lock.json` vs `onlinePlayers + pendingJoinTickets` | Mismatch `> 2 min` | Any stuck lock blocking player login (`409 CHARACTER_LOCKED`) |

---

## 7. Post-Cutover Legacy BNCS/MCP Cleanup Inventory (DEFERRED)

> **DO NOT EXECUTE DURING CUTOVER.**
>
> Defer all removals below until **at least 7–14 days of stable production operation**, zero rollback risk, and explicit owner approval in a separate follow-up PR.

### 7.1 Pre-Removal Gate for Legacy `xsha1-v1` Accounts

Before ever considering deletion of `src/netproto/crypto/xsha1.ts`, verify whether any account still stores an un-upgraded legacy PvPGN hash:

```bash
sudo -u d2realm node -e '
  const fs = require("node:fs"), path = require("node:path");
  const dir = "/srv/d2-realm/data/accounts";
  let xsha1 = 0, scryptLegacy = 0, scryptModern = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const rec = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    if (rec.passwordHash?.scheme === "xsha1-v1") xsha1++;
    else if (rec.passwordHash?.caseInsensitiveLegacy) scryptLegacy++;
    else scryptModern++;
  }
  console.log({ xsha1, scryptLegacy, scryptModern });
'
```

**Keep `src/netproto/crypto/xsha1.ts` (`xsha1Words`) as long as `xsha1 > 0` (or while `pvpgn-importer.ts` / `password-hasher.ts` retains legacy migration support).**

### 7.2 Table A — Files to Delete (Post-Stabilization)

*(Every path below verified via `git ls-files`.)*

| Repository Path | Prerequisite Before Deletion |
| --- | --- |
| `src/netproto/bncs/framing.ts` | Remove exports from `src/netproto/index.ts` & `tools/netproto-replay.ts` |
| `src/netproto/bncs/packets.ts` | Same as above |
| `src/netproto/bncs/session.ts` | Same as above |
| `src/netproto/mcp/framing.ts` | Remove exports from `src/netproto/index.ts` & `tools/netproto-replay.ts` |
| `src/netproto/mcp/packets.ts` | Same as above |
| `src/netproto/mcp/session.ts` | Same as above |
| `src/netproto/crypto/bnet-hash.ts` | Replace test-only LE comparison import in `tests/realm-server/pvpgn-importer.test.ts` with inline helper, and remove legacy hash cases from `tests/netproto/core-crypto-bncs-mcp.test.ts` |
| `src/netproto/crypto/cdkey.ts` | Remove legacy BNCS session callers & test cases |
| `src/netproto/crypto/check-revision.ts` | Remove legacy BNCS session callers & test cases |
| `src/netproto/flow/online-flow.ts` | **First extract `export type D2OnlineFlow`** to `src/netproto/realm-api/` or `src/netproto/domain/` (imported by `realm-online-flow.ts` and client) |
| `src/netproto/flow/config.ts` | **First extract shared types** `D2OnlineState`, `D2OnlineSessionKind`, `D2OnlineSessionLost`, `D2OnlineSessionLostCause` (imported by `realm-online-flow.ts` and client) |
| `src/netproto/transport/endpoint.ts` | Remove legacy resolvers from `src/netproto/index.ts`, `online-session.ts`, and `tools/d2-bot.ts` |
| `src/netproto/transport/ws-stream.ts` | Verify zero callers (`RealmGameWsStream` uses `RealmWebSocketLike`, not `ws-stream.ts`) |
| `tools/lib/node-tcp-stream.ts` | Remove `--via=tcp\|mixed` from `tools/d2-bot.ts` (verify no other tool imports it) |
| `tests/netproto/fake-realm-servers.ts` | Remove/migrate dependent legacy flow tests |
| `tests/netproto/online-flow-session-lost.test.ts` | Superseded by `tests/netproto/realm-api-flow.test.ts` |
| `tests/netproto-bncs-packets.test.ts` | Legacy BNCS-only test |
| `tests/netproto-online-flow.test.ts` | Legacy BNCS/MCP flow test |
| `tests/fixtures/netproto/01-bncs-mcp-lobby.d2cap` | Optional: archive outside test suite or delete once BNCS/MCP replay dropped (also update fixture list in `tools/verify-play.ts`) |

### 7.3 Table B — Files with Legacy Branches / Exports to Simplify

| Repository Path | Cleanup Action |
| --- | --- |
| `src/netproto/index.ts` | Remove `bncs/*`, `mcp/*`, `createD2OnlineFlow`, and legacy `endpoint.ts` re-exports (`createMixedResolver`, `createWsBridgeResolver`, `createTcpResolver`, `getActiveWssBnetConnections`, etc.). Keep `xsha1Words` per §7.1. |
| `src/netproto/core/errors.ts` | Rename or deprecate `BncsCreateAccountError` (still imported by `realm-online-flow.ts` & client code). |
| `src/netproto/realm-api/realm-online-flow.ts` | Repoint type imports off `../flow/config.ts` and `../flow/online-flow.ts` to extracted domain types. |
| `src/netproto/README.md` | Update architecture diagram/text to remove deleted `bncs/` and `mcp/` sections. |
| `src/client/settings/client-settings.ts` | Remove `'legacy-bncs'` from `OnlineTransportMode` once rollback window is closed. |
| `src/client/session/online-session.ts` | Remove `'legacy-bncs'` branch, `createD2OnlineFlow`, `wsBridgeBaseUrl`, and legacy `resolver` wiring. |
| `src/client/main.ts` | Remove `?transport=legacy-bncs` query override branch. |
| `src/baker/io/server-status-probe.ts` | Replace/retire legacy 3-port gateway probe (BNCS `6112`, MCP `6113`, D2GS `4000` / WSS `/d2net/{bnet,realm,game}`) with `GET /api/v1/health` (and optional loopback admin probe). |
| `tools/d2-bot.ts` | Remove `--via=mixed\|wss\|tcp`, `--ws-host`, `createD2OnlineFlow`, legacy resolvers, `connectNodeTcpStream`, and `unlockRemotePvpgnCharSave`. |
| `tools/d2s-unlock.ts` | Remove legacy `--remote` PvPGN unlock helper (retain local `.d2s` helper if still used). |
| `tools/netproto-replay.ts` | Remove `BncsFramer`/`McpFramer`/`decodeBncsS2cPacket`/`decodeMcpS2cPacket` if retaining D2GS-only `.d2cap` replay. |
| `tools/verify-play.ts` | Remove `'01-bncs-mcp-lobby.d2cap'` reference if deleting the legacy fixture. |
| `tests/netproto/core-crypto-bncs-mcp.test.ts` | **Keep** `core/*` and `xsha1` assertions; remove BNCS/MCP/CDKey/CheckRevision test blocks. |
| Other tests referencing legacy flow/types | Update imports/fixtures in `tests/client/realm-online-session.test.ts`, `tests/client/session-lost-login.test.ts`, `tests/client/join-game-list-931.test.ts`, `tests/netproto/d2gs-graceful-leave.test.ts`, `tests/netproto/issue-2022-s2c-0x7a-loadact-framing.test.ts`, `tests/netproto/issue-1313-s2c-parity.test.ts`, `tests/chat-system-113c.test.ts`, `tests/frontend/flow-state.test.ts`, `tests/plugins/kill-stats/kill-stats-online.test.ts`, `tests/plugins/trade-hall.test.ts`, and `tests/realm-server/pvpgn-importer.test.ts` (drop `hashBnetPassword` import). |

### 7.4 Table C — Files That MUST BE KEPT

| Repository Path | Why It Must Be Kept |
| --- | --- |
| `src/netproto/d2gs/**` | **ALWAYS KEEP.** `/ws/game` wraps unmodified 1.13c D2GS C2S/S2C wire bytes; `D2gsSession` and `D2gsAdapter` are the live online transport. |
| `src/netproto/d2s/**` | **ALWAYS KEEP.** Stock 1.13c v96 `.d2s` reader, writer, and rotating checksum validator. |
| `src/netproto/realm-api/**` | **ALWAYS KEEP.** Active REST + `/ws/chat` + 28-byte `/ws/game` client implementation. |
| `src/netproto/core/**` | **ALWAYS KEEP.** Shared `BitReader`/`BitWriter`/`ByteReader`/`ByteWriter`/`Clock`/`Emitter`/`Errors`/`PacketTap`/`TextCodec` used by D2GS & Realm API. |
| `src/netproto/domain/**` | **ALWAYS KEEP.** Protocol-neutral domain events, commands, IDs, and lobby contracts. |
| `src/netproto/transport/{byte-stream,memory-stream}.ts` | **ALWAYS KEEP.** `ByteStream` interface implemented by `RealmGameWsStream` and used by `D2gsSession` + tests. |
| `src/netproto/crypto/xsha1.ts` (`xsha1Words`) | **KEEP UNTIL 0 `xsha1-v1` ACCOUNTS REMAIN** (and while `password-hasher.ts` / `pvpgn-importer.ts` support legacy PvPGN verification). |
| `realm-server/**` & `src/server-host/realm/**` | **ALWAYS KEEP.** Active closed-realm daemon, storage, admin API, and pure domain services (`pvpgn-importer.ts` may remain as an archived offline tool). |
| `kb/network/pvpgn-d2gs-s2s-protocol.md`, `kb/network/d2net-mcp-ping-storm-comp-113c.md` | **KEEP.** Permanent reverse-engineering reference documentation. |

### 7.5 Legacy Host Decommissioning

Only after the stabilization period and explicit owner approval:
1. Confirm the immutable pre-cutover archive `/srv/backups/pvpgn-var-pre-cutover-<CUTOVER_TS>.tar.gz` (plus `.sha256`) is replicated to durable cold storage and verified readable.
2. Disable/remove legacy `systemd` units (`bnetd`, `d2cs`, `d2dbs`, Wine `D2GS`, legacy WS bridge), close legacy firewall ports (e.g. `6112`, `6113`, `4000`), and decommission `/srv/pvpgn` according to retention policy.

---

## 8. Multi-Node Cluster Cutover (`1 Control Plane + N Game Nodes + SQLite/Litestream`)

This section covers upgrading a single-machine `FileRealmStorage` (`--role=all --storage=file`) deployment to the unified-entry multi-node architecture (`1 Control Plane + N stateless Game Nodes + SQLite WAL + Litestream`) with **zero web-client changes**.

### 8.1 Offline File → SQLite Storage Migration

1. Drain/announce maintenance, switch Nginx to maintenance `503`, and stop `d2-realm.service` (`sudo systemctl stop d2-realm.service`). Confirm zero active lock files remain under `/srv/d2-realm/data/locks/`.
2. Run `realm-server/import/migrate-file-to-sqlite.ts` to migrate into a **non-overlapping** SQLite path (the tool reads the source `dataDir` strictly read-only, refuses migration if active locks exist unless `--force-ignore-locks` is explicitly passed, preserves `fencingEpoch` watermarks + all 20-slot backup rings + accounts/characters/ladder/social/MOTD/world events, and runs mandatory post-migration SHA-256 verification):
   ```bash
   set -o pipefail
   cd /opt/diablo2-web
   sudo install -d -m 0700 -o d2realm -g d2realm /srv/d2-realm/sqlite

   # Migrate FileRealmStorage -> SqliteRealmStorage (add --include-sessions if persistSessions=true)
   sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
     --from-dir /srv/d2-realm/data \
     --to-sqlite /srv/d2-realm/sqlite/realm.sqlite

   # Optional standalone read-only parity audit
   sudo -u d2realm ./node_modules/.bin/tsx realm-server/import/migrate-file-to-sqlite.ts \
     --from-dir /srv/d2-realm/data \
     --to-sqlite /srv/d2-realm/sqlite/realm.sqlite \
     --verify-only
   ```
   *(For a brand-new PvPGN cutover directly to SQLite, pass `--storage=sqlite --sqlite-path=/srv/d2-realm/sqlite/realm.sqlite` to `realm-server/import/pvpgn-importer.ts`.)*
3. Move or point `sqlitePath` to `/srv/d2-realm/data/realm.sqlite` (keeping the original FileRealmStorage snapshot archived under `/srv/backups/` for instant rollback; verify `0600 d2realm:d2realm` permissions on `realm.sqlite`).

### 8.2 Litestream Continuous WAL Replication Setup

1. Install `deploy/litestream.example.yml` to `/etc/d2-realm/litestream.yml` (`root:d2realm`, `0640`), substituting `<LITESTREAM_BUCKET>`, `https://<S3_OR_OSS_ENDPOINT>`, and `<S3_REGION>`. Enforce default SSE-S3 (`AES256`) or SSE-KMS encryption and TLS-only uploads on the bucket.
2. Create `/etc/d2-realm/litestream.env` (`root:root`, `0600`) with `LITESTREAM_ACCESS_KEY_ID=<ACCESS_KEY>` and `LITESTREAM_SECRET_ACCESS_KEY=<SECRET_KEY>` (zero credentials inside `litestream.yml`).
3. Install `deploy/d2-realm-litestream.service` to `/etc/systemd/system/d2-realm-litestream.service` on the **Control Plane host**:
   - Confirm the unit declares `Before=d2-realm.service`, `After=network-online.target`, and `Restart=always` so `systemd` stops `d2-realm.service` first during shutdown (allowing final `.d2s` save flushes into SQLite WAL while Litestream stays alive to replicate them).
   - If using `sqliteWalAutocheckpoint: 0` in Control Plane config so Litestream exclusively manages WAL checkpoints, add a host alert for `/srv/d2-realm/data/realm.sqlite-wal > 256 MiB` and for `d2-realm-litestream.service` inactivity.
4. Enable and start Litestream **before** starting Control Plane `d2-realm.service`:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now d2-realm-litestream.service
   sudo systemctl status d2-realm-litestream.service --no-pager
   ```

### 8.3 Control Plane & Stateless Game Node Provisioning

1. **Shared Cluster Secret (`0600` env file on Control Plane AND every Game Node):**
   ```bash
   CLUSTER_GEN="$(openssl rand -base64 32)" && test -n "$CLUSTER_GEN"
   printf 'REALM_CLUSTER_SECRET=%s\n' "$CLUSTER_GEN" | sudo tee -a /etc/d2-realm/realm.env > /dev/null
   unset CLUSTER_GEN
   sudo chown root:root /etc/d2-realm/realm.env
   sudo chmod 0600 /etc/d2-realm/realm.env
   ```
   *(Never place the secret in `config.json` or `--cluster-secret=` CLI argv.)*
2. **Control Plane (`/etc/d2-realm/config.json`):**
   - Set `"role": "control"`, `"storage": "sqlite"`, `"sqlitePath": "/srv/d2-realm/data/realm.sqlite"`, `"sqliteWalAutocheckpoint": 0` (or `1000`), and `"cluster": { "host": "<PRIVATE_CONTROL_BIND_IP>", "port": 9443, "tls": { "certPath": "<CLUSTER_TLS_CERT>", "keyPath": "<CLUSTER_TLS_KEY>", "caPath": "<CLUSTER_TLS_CA>" } }`.
   - When `cluster.tls.caPath` is configured, `ControlHub` enforces **mTLS** (`requestCert: true, rejectUnauthorized: true`), requiring client certs (`cluster.clientTls.{certPath,keyPath}`) on every Game Node. Omit `caPath` on Control Plane for server-authenticated TLS + mutual HMAC-SHA256.
   - **mTLS operating notes** (apply as soon as `cluster.tls.caPath` is set on the Control Plane):
     - Issue every Game Node a client certificate and key signed by that CA **before** setting `caPath`, and set both `cluster.clientTls.certPath` and `cluster.clientTls.keyPath` on the node (they must be given together). A node without a client certificate, or with one signed by a different CA, is refused at the TLS handshake and never reaches registration.
     - A refused node does not exit. Each failed attempt logs a `warn` on the node with the message `Control Plane wss:// link failed before register_ok`, the fields `clientCertificateConfigured` and `retrying`, and a `hint` naming the likely cause (no client certificate configured; or the configured certificate is not signed by the Control Plane's CA or has expired; or the Control Plane certificate is not trusted — set `cluster.clientTls.caPath`; or the host/port is unreachable). No key material is logged. The node keeps reconnecting with its normal backoff, so fixing the certificate and restarting the node (or fixing the Control Plane config) is enough. Look for it with `journalctl -u d2-realm.service | grep 'link failed before register_ok'`; on the Control Plane the node simply stays absent from `GET /admin/api/nodes`.
     - Cluster TLS files are checked at startup on both roles, before any socket is opened. The Control Plane (`cluster.tls.certPath` / `keyPath` / `caPath`) or the Game Node (`cluster.clientTls.certPath` / `keyPath` / `caPath`) refuses to start with a `RangeError` that names the setting — for example `Invalid config.cluster.clientTls.keyPath: private key does not match the certificate in cluster.clientTls.certPath` — when a file cannot be read (`cannot read file (ENOENT)` / `(EACCES)`), a certificate is not valid PEM, the key is not a valid **unencrypted** PEM private key, the key does not match its certificate, or the CA bundle contains no certificate or a malformed one. File contents and paths are never printed. Expiry and the signing CA are not checked at startup; those still surface as the handshake refusal described above. The files are read once at startup, so restart the service after rotating a certificate (`d2realm` must be able to read them).
     - A plain HTTPS or TCP-TLS health probe of `:9443` that presents no client certificate (load-balancer check, `curl -k https://<CONTROL_HOST>:9443/`, a generic TLS monitor) now fails at the handshake. Do not point such probes at the cluster port; monitor the Control Plane through `GET /admin/api/nodes` and the `d2_realm_cluster_nodes` metric on the Admin listener instead. To test the port by hand, present a node certificate: `openssl s_client -connect <CONTROL_HOST>:9443 -CAfile <CLUSTER_TLS_CA> -cert <NODE_TLS_CERT> -key <NODE_TLS_KEY> </dev/null`.
   - Control Plane holds zero local game workers (`drlgBundleDir` may be omitted/null; optionally pin `cluster.expectedDrlgHash` to the exact 5-Act bundle SHA-256).
   - Keep Admin strictly on `127.0.0.1:9090` and restrict firewall ingress on `:9443` strictly to Game Node private WireGuard/VPC IPs.
3. **Stateless Game Nodes (`gs-01`, `gs-02`, ...):**
   - Deploy `/opt/diablo2-web` + identical 5-Act DRLG bundle (`/opt/diablo2-web/public/act-packs/tiles`), zero database disk, and `/etc/d2-realm/realm.env` (`0600`, holding `REALM_CLUSTER_SECRET`).
   - Place the Game Node config at `/etc/d2-realm/config.json` (matching `deploy/d2-realm.service`): `"role": "game-node"`, `"host": "<PRIVATE_NODE_BIND_IP>"`, `"port": 8443`, `"tls": false`, `"allowInsecureNonLocalHttp": true`, `"trustProxy": true`, `"trustedProxyHops": 1`, `"corsAllowedOrigins": ["https://<REALM_DOMAIN>"]`, `"limits": { "maxConnectionsPerIp": 2000, "maxGlobalConnections": 2000 }`, and `"cluster": { "nodeId": "gs-01", "region": "cn-sh", "controlUrl": "wss://<CONTROL_HOST>:9443", "clientTls": { "certPath": "<NODE_TLS_CERT>", "keyPath": "<NODE_TLS_KEY>", "caPath": "<CLUSTER_TLS_CA>" } }`.
   - *Transport note:* `"tls": false, "allowInsecureNonLocalHttp": true` is strictly for private WireGuard/VPC-only plaintext HTTP behind `deploy/nginx-d2-realm-cluster.example.conf`'s `proxy_pass http://d2_realm_gs_01;` (omitting `"tls"` fails closed on boot). Alternatively, configure `"tls": { "certPath", "keyPath" }` on the Game Node and switch Nginx `proxy_pass` to `https://d2_realm_gs_01`. For server-authenticated TLS + mutual HMAC-SHA256 (when Control Plane omits `cluster.tls.caPath`), `cluster.clientTls` only needs `caPath` (if using a private CA).
4. **Unified-Entry Nginx (`deploy/nginx-d2-realm-cluster.example.conf`):**
   - Install to `/etc/nginx/sites-available/d2-realm-cluster.conf`, substitute `<REALM_DOMAIN>`, `<TLS_CERT_PATH>`, `<TLS_KEY_PATH>`, and replace the RFC 5737 upstream IPs (`198.51.100.11:8443`, `198.51.100.12:8443`) with each Game Node's private WireGuard/VPC IP.
   - Verify `location ^~ /admin { return 404; }` is active and neither `:9090` nor `:9443` is exposed publicly. Run `sudo nginx -t`.
5. When reusing `deploy/d2-realm.service` on stateless Game Nodes, either remove `ReadWritePaths=/srv/d2-realm/data` via a systemd drop-in (`ReadWritePaths=` empty reset, plus any optional `--pending-save-dump-dir`) or create an empty `0700` `d2realm:d2realm` `/srv/d2-realm/data` directory (otherwise `systemd` fails with `226/NAMESPACE`). Start Control Plane `d2-realm.service`, then start each Game Node `d2-realm.service`, then reload Nginx.

### 8.4 Cluster Verification & Monitoring Checks

```bash
# 1. Confirm Control Plane sees all Game Nodes online with matching DRLG hashes
curl -sf -H "Authorization: Bearer $ADMIN_CRED" http://127.0.0.1:9090/admin/api/nodes

# 2. Confirm Prometheus cluster families are emitted (alert when state="online" == 0!)
curl -sf -H "Authorization: Bearer $ADMIN_CRED" http://127.0.0.1:9090/admin/metrics \
  | grep '^d2_realm_cluster_'
```

- Open the Admin UI via SSH tunnel (`ssh -N -L 9090:127.0.0.1:9090 <OPS_USER>@<CONTROL_HOST>` → `http://127.0.0.1:9090/admin/`) and confirm the **Status** tab `#cluster-nodes-card` displays all nodes (`gs-01`, `gs-02`), region tags, `online` badges, room/player counts, tick p99, and RSS.
- Confirm end-to-end player flow through `https://<REALM_DOMAIN>`: login → create/join game (verifying `POST /api/v1/games/:name/join` returns `wsGamePath: "/ws/game/<nodeId>"`) → mutate stats → Save & Exit → rejoin on a second node and verify exact `.d2s` continuity.

### 8.5 Rolling Per-Node Drain & Zero-Downtime Upgrade

Upgrade Game Nodes one at a time without interrupting the realm:

```bash
# 1. Mark target node draining (requires server:drain permission)
curl -sf -X POST http://127.0.0.1:9090/admin/api/nodes/gs-01/drain \
  -H "Authorization: Bearer $ADMIN_CRED" \
  -H 'Content-Type: application/json' \
  -d '{"enabled":true,"reason":"rolling upgrade"}'

# 2. Poll until activeGames == 0 and activeClients == 0 on gs-01
curl -sf -H "Authorization: Bearer $ADMIN_CRED" http://127.0.0.1:9090/admin/api/nodes

# 3. On gs-01: stop d2-realm.service, deploy new release, start d2-realm.service
#    (new nodeBootId reconnects cleanly in online state; verify in GET /admin/api/nodes)
# 4. Repeat for gs-02, ...
```

### 8.6 Litestream PITR Disaster Recovery Procedure

If the Control Plane disk is lost or requires point-in-time recovery from S3/OSS:

1. Stop `d2-realm.service` (Control Plane) and `d2-realm-litestream.service` (and drain/stop Game Nodes so no stale traffic hammers the offline Control Plane).
2. Run `deploy/restore-from-litestream.sh` (uses Node 24 built-in `node:sqlite`, zero `sqlite3` CLI dependency; verifies `PRAGMA integrity_check === 'ok'` and every `.d2s` checksum + SHA-256, bumps `fencing_epoch` by `+1000` across all `characters` and `character_epoch_watermarks` so partitioned Game Nodes from inside the RPO window are fenced with `409 STALE_EPOCH`, clears stale `character_locks`, and atomically replaces the DB with `0600`):
   ```bash
   # Preview plan first
   sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
     --config /etc/d2-realm/litestream.yml \
     --db-path /srv/d2-realm/data/realm.sqlite \
     --output /srv/d2-realm/data/realm.sqlite \
     --timestamp 2026-12-23T04:00:00Z \
     --force \
     --dry-run

   # Execute PITR restore + verification + fencing epoch bump
   sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
     --config /etc/d2-realm/litestream.yml \
     --db-path /srv/d2-realm/data/realm.sqlite \
     --output /srv/d2-realm/data/realm.sqlite \
     --timestamp 2026-12-23T04:00:00Z \
     --force

   # Optional strictly read-only re-verification ({ readOnly: true }, zero writes).
   # Run it now, while d2-realm.service is still stopped.
   sudo -u d2realm /opt/diablo2-web/deploy/restore-from-litestream.sh \
     --verify-only \
     --db /srv/d2-realm/data/realm.sqlite
   ```
   - **`--verify-only` is for a stopped or freshly restored database, not a live one.** When a `-wal` file is present the script verifies a private temporary copy of the database and its `-wal` (created `0700`/`0600` and removed on exit), and copying two files is not atomic: against a database that `d2-realm.service` is writing, the result can be a corruption report that is not real. In that case the JSON report carries `"walPresent": true` and a `"warning"`; stop `d2-realm.service` and repeat the check before acting on a failure. A report without `walPresent` was taken from the database file alone.
   - The script accepts only a database whose `PRAGMA user_version` equals the schema version of this release (currently `1`); a database written by a newer release is rejected, so run the script from the same release as the server.
   - `--output` / `--db` follow the path rule in §3.5: the directory may be a symlink (the script resolves it and reports the resolved path as `targetDb`), the database file and its `-wal` / `-shm` must not be.
3. Confirm the JSON readiness output reports `"integrityOk": true`, `"ready": true`, and `"epochStride": 1000`.
4. Start `d2-realm-litestream.service`, then Control Plane `d2-realm.service`, then Game Nodes, and verify `GET /admin/api/nodes` + player login/save smoke checks before reopening Nginx traffic.

### 8.7 Control Plane Crash or Restart With Live Game Nodes

**Planned restart (upgrade, config change): always use the graceful stop.** `sudo systemctl restart d2-realm.service` (or `stop` then `start`) on the Control Plane sends `SIGTERM` and runs the §5 shutdown sequence: the Control Plane asks every Game Node to end its games, waits for their final saves, and only then exits. Players are disconnected, but nothing is lost. Do not use `kill -9`, and keep `TimeoutStopSec=30` from `deploy/d2-realm.service` so the drain is not cut short. Announce the restart first; unlike a per-node drain (§8.5) it interrupts every game in the cluster.

**Crash, power loss, or `SIGKILL`:** the Control Plane had no chance to drain. This is what happens, in order:

| Stage | What happens | What you see |
| --- | --- | --- |
| Control Plane is down | Game Nodes keep their rooms running but cannot renew character leases. Each node's local lease watchdog disconnects its players before their lease runs out (`leaseTtlMs` `30000` minus `leaseSafetyMarginMs` `5000`, so within about 25 s of the last successful renewal). No node keeps a room running past its lease. | Players are closed with WebSocket code `4010` (`Cluster lease expired`). Node logs show the control link reconnecting. Logins, character lists, and chat fail at the unified entry until the Control Plane is back. |
| Control Plane boots | Startup recovery reclaims **every** character lock left by the previous boot at once — including locks held by Game Nodes that are still running, without waiting for their leases. For each one the fencing epoch is bumped, the live save is verified (or restored from the newest valid backup), and the lock is deleted. | One `Recovered stale <state> lock for "<name>"` warning per character in the Control Plane log. |
| Game Nodes reconnect | A node that still has players or games sees that the Control Plane's boot ID changed, closes every remaining player, cancels pending joins, and ends all its local games. Final saves from those games carry the old epoch and are rejected (`409 STALE_EPOCH`); they are not retried and nothing from the old boot is written. | Any player still connected is closed with `4010` (`Control Plane restarted`). Node log: `Control Plane clusterBootId changed; fencing all local clients and ending active games`. Nodes then show `online` in `GET /admin/api/nodes` with zero games. |
| Service resumes | Characters can be joined again on any node as soon as the Control Plane is up and the node has re-registered; they load the last save the Control Plane committed before the crash. | Normal logins and joins. |

- **What is lost:** each affected character's progress since the last save the Control Plane accepted before it went down (normally no more than one periodic-save interval). Accounts, the ladder, and earlier saves are unaffected. If the Control Plane's disk was lost as well, follow §8.6 first; the Litestream replication window then adds to the loss.
- **What you do:** start the Control Plane (`systemd` restarts it automatically after a crash). Game Nodes do **not** need to be restarted — they reconnect by themselves. Confirm every node is `online` in `GET /admin/api/nodes`, check the Control Plane log for recovery warnings ending in `live .d2s corrupt with no valid backup` (a recovered character with no usable save; handle it as Scenario C in `rollback-plan.md`) or `and restored backup <id>` (rolled back to its newest valid backup), then run the login → join → save → rejoin smoke check from §8.4.
- **Game creation right after the restart:** a node finishes tearing down the games of the previous boot before it serves `create_game` from the new one — game ids start again from `1` on the new boot, so a create that reuses an id still being closed waits briefly instead of failing — and it reports nothing about the old games (closes, saves, worker events) to the new boot.
- **Network drop without a Control Plane restart** is different and milder: the node reconnects to the same Control Plane boot and renews immediately. Only players whose lease expired during the gap, or whose room the Control Plane has already given up, are closed with `4010`; everyone else keeps playing.
