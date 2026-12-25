/**
 * Typed configuration schema, strict validation, and stock 1.13c defaults for the
 * single-port `realm-server/` daemon (SPEC.md §6.1–§6.2).
 *
 * Strictly erasable TypeScript; imports only `node:*`, `src/netproto/index.ts`,
 * and `src/server-host/index.ts` (Boundary Rule 13).
 */

import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import type { RealmInfo } from '../src/netproto/index.ts'
import {
  D2GS_KERNEL_FRAME_MS_113C,
  DEFAULT_JOIN_TOKEN_TTL_MS,
  DEFAULT_MAX_CHARS_PER_ACCOUNT,
  DEFAULT_MAX_FRIENDS,
  DEFAULT_MAX_GAMES,
  DEFAULT_MAX_MOTD_LENGTH,
  DEFAULT_MAX_SQUELCHED,
  DEFAULT_SESSION_TTL_MS,
  type RealmFileTime113c,
  type RealmScryptParams,
  type RealmStorage,
} from '../src/server-host/index.ts'
import {
  resolveAdminServerConfig,
  type AdminServerConfig,
  type AdminServerConfigInput,
} from './admin/admin-server.ts'
import { SYNTHETIC_DRLG_HASH } from './drlg-loader.ts'
import type { RealmLogEntry, RealmLogLevel } from './logger.ts'
import { DEFAULT_MAX_BACKUPS_PER_CHAR } from './storage/file-storage.ts'

export type RealmServerRole = 'all' | 'control' | 'game-node'
export type RealmStorageBackend = 'file' | 'sqlite'
export type RealmWorkerMode = 'thread' | 'inline'

export type RealmWorldEventScope = 'mode_ladder' | 'mode' | 'global'

export type RealmWorldEventBucketKey =
  | 'sc_exp_ladder'
  | 'sc_exp_nonladder'
  | 'hc_exp_ladder'
  | 'hc_exp_nonladder'
  | 'sc_exp'
  | 'hc_exp'
  | 'global'

export interface RealmWorldEventsConfigInput {
  /** Cross-room SoJ aggregation scope. Default `'mode_ladder'`. */
  readonly scope?: RealmWorldEventScope | undefined
  /** Minimum SoJ count delta between DClone walks (`1..1_000_000`). Default `75`. */
  readonly sojThresholdMin?: number | undefined
  /** Maximum SoJ count delta between DClone walks (`sojThresholdMin..1_000_000`). Default `120`. */
  readonly sojThresholdMax?: number | undefined
  /** Emit a gold `S2C 0x26` system notice alongside authentic `S2C 0x5A` (`0x11`/`0x12`). Default `true`. */
  readonly emitS2c0x26Notice?: boolean | undefined
  /** Allow re-arming DClone in a Hell room where DClone already walked/spawned. Default `false` (1.13c one-shot). */
  readonly allowMultipleWalksPerGame?: boolean | undefined
}

export interface RealmWorldEventsConfig {
  readonly scope: RealmWorldEventScope
  readonly sojThresholdMin: number
  readonly sojThresholdMax: number
  readonly emitS2c0x26Notice: boolean
  readonly allowMultipleWalksPerGame: boolean
}

export interface RealmTlsPathConfig {
  readonly certPath: string
  readonly keyPath: string
  readonly caPath?: string | undefined
}

export interface RealmTlsInlineConfig {
  readonly cert: string | Uint8Array
  readonly key: string | Uint8Array
  readonly ca?: string | Uint8Array | undefined
}

export type RealmTlsConfig = false | RealmTlsPathConfig | RealmTlsInlineConfig

export interface RealmRateBucketConfig {
  readonly maxRequests: number
  readonly windowMs: number
  readonly burst: number
}

export interface RealmRateLimitConfigInput {
  readonly register?: Partial<RealmRateBucketConfig> | undefined
  readonly login?: Partial<RealmRateBucketConfig> | undefined
  readonly changePassword?: Partial<RealmRateBucketConfig> | undefined
  readonly api?: Partial<RealmRateBucketConfig> | undefined
  readonly chatStats?: Partial<RealmRateBucketConfig> | undefined
  readonly chatSocial?: Partial<RealmRateBucketConfig> | undefined
  readonly chatWhisper?: Partial<RealmRateBucketConfig> | undefined
}

export interface RealmRateLimitConfig {
  readonly register: RealmRateBucketConfig
  readonly login: RealmRateBucketConfig
  readonly changePassword: RealmRateBucketConfig
  readonly api: RealmRateBucketConfig
  readonly chatStats: RealmRateBucketConfig
  readonly chatSocial: RealmRateBucketConfig
  readonly chatWhisper: RealmRateBucketConfig
}

export interface RealmLimitsConfigInput {
  readonly maxHttpBodyBytes?: number | undefined
  readonly maxChatFrameBytes?: number | undefined
  readonly maxGamePayloadBytes?: number | undefined
  readonly maxWsOutboundBufferBytes?: number | undefined
  readonly maxConnectionsPerIp?: number | undefined
  readonly maxGlobalConnections?: number | undefined
  readonly sessionResumeGraceMs?: number | undefined
  readonly maxResumeBufferFrames?: number | undefined
  readonly maxResumeBufferBytes?: number | undefined
  readonly rateLimit?: RealmRateLimitConfigInput | undefined
}

export interface RealmLimitsConfig {
  readonly maxHttpBodyBytes: number
  readonly maxChatFrameBytes: number
  readonly maxGamePayloadBytes: number
  readonly maxWsOutboundBufferBytes: number
  readonly maxConnectionsPerIp: number
  readonly maxGlobalConnections: number
  readonly sessionResumeGraceMs: number
  readonly maxResumeBufferFrames: number
  readonly maxResumeBufferBytes: number
  readonly rateLimit: RealmRateLimitConfig
}

export interface RealmClusterClientTlsConfig {
  readonly caPath?: string | undefined
  readonly certPath?: string | undefined
  readonly keyPath?: string | undefined
  readonly ca?: string | Uint8Array | undefined
  readonly cert?: string | Uint8Array | undefined
  readonly key?: string | Uint8Array | undefined
  readonly rejectUnauthorized?: boolean | undefined
}

export interface RealmClusterConfigInput {
  /** Control Plane internal RPC listen host (`role: 'control'`). Default `'127.0.0.1'`. */
  readonly host?: string | undefined
  /** Control Plane internal RPC listen port (`role: 'control'`). Default `9443`. */
  readonly port?: number | undefined
  /** Internal RPC TLS config (`false` allowed on loopback or when `allowInsecureNonLocalRpc: true`). Default `false`. */
  readonly tls?: RealmTlsConfig | undefined
  /** Allows plaintext `ws://` / `tls: false` on non-loopback cluster RPC links (private WireGuard/VPC only). Default `false`. */
  readonly allowInsecureNonLocalRpc?: boolean | undefined
  /** Game Node outbound Control Plane WS/WSS URL (`role: 'game-node'`). Rejects embedded credentials, query, and hash. */
  readonly controlUrl?: string | undefined
  /** Optional client TLS CA / mTLS cert+key for `wss://` Game Node -> Control Plane link. */
  readonly clientTls?: RealmClusterClientTlsConfig | undefined
  /** Shared HMAC-SHA256 cluster secret (`>= 16` chars, no whitespace/control chars). Required for `'control'` & `'game-node'`. */
  readonly secret?: string | undefined
  /** Unique Game Node identifier matching `/^[a-z0-9][a-z0-9_-]{0,31}$/` (`role: 'game-node'`, used in `/ws/game/<nodeId>`). */
  readonly nodeId?: string | undefined
  /** Region tag matching `/^[a-z0-9][a-z0-9_-]{0,31}$/`. Default `'default'`. */
  readonly region?: string | undefined
  /** Expected SHA-256 DRLG bundle hash (optional on Control Plane; auto-computed from `drlgBundleDir` if present, else pinned from first real node). */
  readonly expectedDrlgHash?: string | undefined
  /** Max concurrent games hosted by this Game Node. Defaults to `maxWorkers * maxGamesPerWorker`. */
  readonly maxGames?: number | undefined
  /** Max concurrent cluster RPC WebSocket connections accepted by ControlHub (`1..1024`). Default `64`. */
  readonly maxClusterConnections?: number | undefined
  /** Heartbeat send interval in ms (`200..60_000`). Default `5_000`. */
  readonly heartbeatIntervalMs?: number | undefined
  /** Control Plane heartbeat timeout in ms (`500..300_000`). Default `15_000`. */
  readonly heartbeatTimeoutMs?: number | undefined
  /** Character lease TTL in ms (`1_000..300_000`). Default `30_000`. */
  readonly leaseTtlMs?: number | undefined
  /**
   * Game Node batch lease renewal cadence in ms (`200..leaseTtlMs - 1`).
   * Default `min(10_000, max(200, floor(leaseTtlMs / 3)))` (`10_000` at the default TTL).
   */
  readonly leaseRenewIntervalMs?: number | undefined
  /**
   * Active-kick safety margin before local monotonic lease expiry in ms (`100..leaseTtlMs - 1`).
   * Default `min(5_000, max(100, floor(leaseTtlMs / 6)))` (`5_000` at the default TTL).
   * `leaseRenewIntervalMs + leaseSafetyMarginMs` must be less than `leaseTtlMs`; the derived
   * defaults always satisfy this, so overriding only `leaseTtlMs` is always valid.
   */
  readonly leaseSafetyMarginMs?: number | undefined
  /** Cluster RPC call timeout in ms (`500..120_000`). Default `15_000`. */
  readonly rpcTimeoutMs?: number | undefined
  /** Game Node reconnect initial backoff in ms (`50..30_000`). Default `250`. */
  readonly reconnectBaseDelayMs?: number | undefined
  /** Game Node reconnect max backoff in ms (`reconnectBaseDelayMs..120_000`). Default `15_000`. */
  readonly reconnectMaxDelayMs?: number | undefined
  /** Optional directory on Game Node for diagnostic `.pending.d2s` dumps on terminal disconnect (never auto-merged). */
  readonly pendingSaveDumpDir?: string | undefined
}

export interface RealmClusterConfig {
  readonly host: string
  readonly port: number
  readonly tls: RealmTlsConfig
  readonly allowInsecureNonLocalRpc: boolean
  readonly controlUrl?: string | undefined
  readonly clientTls?: RealmClusterClientTlsConfig | undefined
  readonly secret: string
  readonly nodeId?: string | undefined
  readonly region: string
  readonly expectedDrlgHash?: string | undefined
  readonly maxGames: number
  readonly maxClusterConnections: number
  readonly heartbeatIntervalMs: number
  readonly heartbeatTimeoutMs: number
  readonly leaseTtlMs: number
  readonly leaseRenewIntervalMs: number
  readonly leaseSafetyMarginMs: number
  readonly rpcTimeoutMs: number
  readonly reconnectBaseDelayMs: number
  readonly reconnectMaxDelayMs: number
  readonly pendingSaveDumpDir?: string | undefined
}

export interface RealmServerConfigInput {
  /** Deployment role: `'all'` (default single-node), `'control'` (Control Plane), or `'game-node'` (stateless Game Node). */
  readonly role?: RealmServerRole | undefined
  /** Persistence backend: `'file'` (default) or `'sqlite'`. */
  readonly storage?: RealmStorageBackend | undefined
  /** SQLite database file path when `storage === 'sqlite'` (default `<dataDir>/realm.sqlite`). */
  readonly sqlitePath?: string | undefined
  /** SQLite `PRAGMA busy_timeout` in ms (`0..300_000`). Default `5_000`. */
  readonly sqliteBusyTimeoutMs?: number | undefined
  /** SQLite `PRAGMA wal_autocheckpoint` page threshold (`0..100_000`, `0` lets Litestream drive checkpoints). Default `1_000`. */
  readonly sqliteWalAutocheckpoint?: number | undefined
  /** Multi-node cluster configuration (required when `role` is `'control'` or `'game-node'`). */
  readonly cluster?: RealmClusterConfigInput | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  /** TLS cert/key config, or explicit `false` for local dev/test HTTP+WS (loopback only unless `allowInsecureNonLocalHttp: true`). */
  readonly tls: RealmTlsConfig
  /** Explicitly permits `tls: false` on non-loopback bind addresses (e.g. behind a local TLS reverse proxy). Default `false`. */
  readonly allowInsecureNonLocalHttp?: boolean | undefined
  /** Root directory for atomic file-backed realm persistence (required for `'all'` and `'control'`; optional for stateless `'game-node'`). */
  readonly dataDir?: string | undefined
  /** Directory containing `drlg-bundle.{json,bin}` (with `.gz` fallback). Set `null` only with `allowSyntheticWorldForTests: true`. */
  readonly drlgBundleDir?: string | null | undefined
  /** Allow isolated unit tests to run synthetic single-room games without full DRLG bundles. Default `false`. */
  readonly allowSyntheticWorldForTests?: boolean | undefined
  readonly realmInfo?: Partial<RealmInfo> | undefined
  readonly defaultChatChannel?: string | undefined
  /** Initial lobby Message of the Day (multi-line, <= 2048 chars; empty disables). Default `''`. */
  readonly motd?: string | undefined
  /** Exact-match Origin allowlist for `/api/v1/*` CORS and WS upgrade checks. Default `[]`. */
  readonly corsAllowedOrigins?: readonly string[] | undefined
  /** Trust `X-Forwarded-For` header for client IP extraction (uses rightmost trusted hop). Default `false`. */
  readonly trustProxy?: boolean | undefined
  /** Number of trusted reverse-proxy hops when `trustProxy === true` (counts from right of XFF). Default `1`. */
  readonly trustedProxyHops?: number | undefined
  readonly logLevel?: RealmLogLevel | undefined
  readonly logSink?: ((entry: RealmLogEntry, line: string) => void) | undefined
  readonly maxGames?: number | undefined
  readonly maxCharsPerAccount?: number | undefined
  readonly maxBackupsPerChar?: number | undefined
  /** Maximum friends per account (`1..100`). Default `25`. */
  readonly maxFriends?: number | undefined
  /** Maximum squelched/ignored accounts per account (`1..200`). Default `50`. */
  readonly maxSquelched?: number | undefined
  readonly enforceClassicClassRestriction?: boolean | undefined
  readonly persistSessions?: boolean | undefined
  readonly sessionTtlMs?: number | undefined
  readonly slidingSessionExpiration?: boolean | undefined
  readonly joinTokenTtlMs?: number | undefined
  readonly chatAuthTimeoutMs?: number | undefined
  readonly gameHelloTimeoutMs?: number | undefined
  readonly c2sLogonTimeoutMs?: number | undefined
  readonly tickIntervalMs?: number | undefined
  readonly workerMode?: RealmWorkerMode | undefined
  readonly maxGamesPerWorker?: number | undefined
  readonly maxWorkers?: number | undefined
  readonly minWorkers?: number | undefined
  readonly workerReadyTimeoutMs?: number | undefined
  readonly workerRpcTimeoutMs?: number | undefined
  readonly workerShutdownTimeoutMs?: number | undefined
  readonly workerCrashRespawnDelayMs?: number | undefined
  /** Upper bound for exponential backoff on consecutive worker crashes. Default `30_000`. */
  readonly workerCrashMaxRespawnDelayMs?: number | undefined
  /** Consecutive rapid crashes before auto-respawn circuit breaker halts. Default `5`. */
  readonly maxConsecutiveWorkerCrashes?: number | undefined
  /** Duration a worker must stay healthy/ready before resetting consecutive crash counter. Default `10_000`. */
  readonly workerHealthyResetMs?: number | undefined
  /** Host periodic save ceiling in ms (`0` relies strictly on kernel 8192-frame native save). Default `300_000`. */
  readonly periodicSaveIntervalMs?: number | undefined
  /** Retry backoff delays in ms after an initial save write failure. Default `[50, 200, 500]`. */
  readonly saveRetryDelaysMs?: readonly number[] | undefined
  readonly shutdownSaveTimeoutMs?: number | undefined
  readonly emptyGameCheckIntervalMs?: number | undefined
  /** Optional override for closing an empty game that never had a player (for tests). Unset = stock `#10024`. */
  readonly emptyGameInitialTimeoutMs?: number | undefined
  /** Optional override for empty-game linger timeout after becoming empty (for tests). Unset = stock `#10024`. */
  readonly emptyGameTimeoutMs?: number | undefined
  readonly maintenanceSweepIntervalMs?: number | undefined
  /** Stock 1.13c default: `false` (strictly opt-in Battle.net world events). */
  readonly enableBattleNetEvents?: boolean | undefined
  /** Cross-room Battle.net world events (SoJ counter & DClone walk) configuration. */
  readonly worldEvents?: RealmWorldEventsConfigInput | undefined
  /** Stock 1.13c default: `{ lo: 0, hi: 0 }` (slot `+0x54` ladder season start). */
  readonly ladderSeasonStart?: RealmFileTime113c | undefined
  readonly scryptParams?: RealmScryptParams | undefined
  readonly limits?: RealmLimitsConfigInput | undefined
  /** Gate test-only worker crash injection. Default `false`. */
  readonly allowTestFaultInjection?: boolean | undefined
  /** Optional injected `RealmStorage` (for fault-injection tests). */
  readonly storageOverride?: RealmStorage | undefined
  /** Optional Phase 6 localhost-only Admin HTTP listener configuration. */
  readonly admin?: AdminServerConfigInput | AdminServerConfig | undefined
}

export interface RealmServerConfig {
  readonly role: RealmServerRole
  readonly storage: RealmStorageBackend
  readonly sqlitePath: string
  readonly sqliteBusyTimeoutMs: number
  readonly sqliteWalAutocheckpoint: number
  readonly cluster?: RealmClusterConfig | undefined
  readonly host: string
  readonly port: number
  readonly tls: RealmTlsConfig
  readonly allowInsecureNonLocalHttp: boolean
  readonly dataDir: string
  readonly drlgBundleDir: string | null
  readonly allowSyntheticWorldForTests: boolean
  readonly realmInfo: RealmInfo
  readonly defaultChatChannel: string
  readonly motd: string
  readonly corsAllowedOrigins: readonly string[]
  readonly trustProxy: boolean
  readonly trustedProxyHops: number
  readonly logLevel: RealmLogLevel
  readonly logSink?: ((entry: RealmLogEntry, line: string) => void) | undefined
  readonly maxGames: number
  readonly maxCharsPerAccount: number
  readonly maxBackupsPerChar: number
  readonly maxFriends: number
  readonly maxSquelched: number
  readonly enforceClassicClassRestriction: boolean
  readonly persistSessions: boolean
  readonly sessionTtlMs: number
  readonly slidingSessionExpiration: boolean
  readonly joinTokenTtlMs: number
  readonly chatAuthTimeoutMs: number
  readonly gameHelloTimeoutMs: number
  readonly c2sLogonTimeoutMs: number
  readonly tickIntervalMs: number
  readonly workerMode: RealmWorkerMode
  readonly maxGamesPerWorker: number
  readonly maxWorkers: number
  readonly minWorkers: number
  readonly workerReadyTimeoutMs: number
  readonly workerRpcTimeoutMs: number
  readonly workerShutdownTimeoutMs: number
  readonly workerCrashRespawnDelayMs: number
  readonly workerCrashMaxRespawnDelayMs: number
  readonly maxConsecutiveWorkerCrashes: number
  readonly workerHealthyResetMs: number
  readonly periodicSaveIntervalMs: number
  readonly saveRetryDelaysMs: readonly number[]
  readonly shutdownSaveTimeoutMs: number
  readonly emptyGameCheckIntervalMs: number
  readonly emptyGameInitialTimeoutMs?: number | undefined
  readonly emptyGameTimeoutMs?: number | undefined
  readonly maintenanceSweepIntervalMs: number
  readonly enableBattleNetEvents: boolean
  readonly worldEvents: RealmWorldEventsConfig
  readonly ladderSeasonStart: RealmFileTime113c
  readonly scryptParams?: RealmScryptParams | undefined
  readonly limits: RealmLimitsConfig
  readonly allowTestFaultInjection: boolean
  readonly storageOverride?: RealmStorage | undefined
  readonly admin?: AdminServerConfig | undefined
}

export const DEFAULT_REALM_PORT = 8443
export const DEFAULT_REALM_HOST = '0.0.0.0'
export const DEFAULT_DRLG_BUNDLE_DIR = 'public/act-packs/tiles'
export const DEFAULT_MAX_GAMES_PER_WORKER = 12
export const DEFAULT_PERIODIC_SAVE_INTERVAL_MS = 300_000
export const DEFAULT_SAVE_RETRY_DELAYS_MS: readonly number[] = [50, 200, 500]
export const DEFAULT_SHUTDOWN_SAVE_TIMEOUT_MS = 15_000
export const DEFAULT_CHAT_AUTH_TIMEOUT_MS = 5_000
export const DEFAULT_GAME_HELLO_TIMEOUT_MS = 5_000
export const DEFAULT_C2S_LOGON_TIMEOUT_MS = 10_000
export const DEFAULT_EMPTY_GAME_CHECK_INTERVAL_MS = 5_000
export const DEFAULT_MAINTENANCE_SWEEP_INTERVAL_MS = 5_000
export const DEFAULT_WORKER_READY_TIMEOUT_MS = 15_000
export const DEFAULT_WORKER_RPC_TIMEOUT_MS = 15_000
export const DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS = 5_000
export const DEFAULT_WORKER_CRASH_RESPAWN_DELAY_MS = 50
export const DEFAULT_WORKER_CRASH_MAX_RESPAWN_DELAY_MS = 30_000
export const DEFAULT_MAX_CONSECUTIVE_WORKER_CRASHES = 5
export const DEFAULT_WORKER_HEALTHY_RESET_MS = 10_000
export const DEFAULT_SESSION_RESUME_GRACE_MS = 30_000
export const DEFAULT_MAX_RESUME_BUFFER_FRAMES = 512
export const DEFAULT_MAX_RESUME_BUFFER_BYTES = 512 * 1024
export const DEFAULT_WORLD_EVENT_SCOPE: RealmWorldEventScope = 'mode_ladder'
export const DEFAULT_SOJ_THRESHOLD_MIN = 75
export const DEFAULT_SOJ_THRESHOLD_MAX = 120
export const MAX_SOJ_THRESHOLD_DELTA = 1_000_000
export const DEFAULT_WORLD_EVENTS_CONFIG: RealmWorldEventsConfig = {
  scope: DEFAULT_WORLD_EVENT_SCOPE,
  sojThresholdMin: DEFAULT_SOJ_THRESHOLD_MIN,
  sojThresholdMax: DEFAULT_SOJ_THRESHOLD_MAX,
  emitS2c0x26Notice: true,
  allowMultipleWalksPerGame: false,
}

export const DEFAULT_REALM_ROLE: RealmServerRole = 'all'
export const DEFAULT_REALM_STORAGE_BACKEND: RealmStorageBackend = 'file'
export const DEFAULT_CONFIG_SQLITE_BUSY_TIMEOUT_MS = 5_000
export const DEFAULT_CONFIG_SQLITE_WAL_AUTOCHECKPOINT = 1_000
export const MAX_CONFIG_SQLITE_WAL_AUTOCHECKPOINT = 100_000
export const DEFAULT_CLUSTER_HOST = '127.0.0.1'
export const DEFAULT_CLUSTER_PORT = 9443
export const DEFAULT_CLUSTER_REGION = 'default'
export const DEFAULT_CLUSTER_MAX_CONNECTIONS = 64
export const DEFAULT_CLUSTER_HEARTBEAT_INTERVAL_MS = 5_000
export const DEFAULT_CLUSTER_HEARTBEAT_TIMEOUT_MS = 15_000
export const DEFAULT_CLUSTER_LEASE_TTL_MS = 30_000
export const DEFAULT_CLUSTER_LEASE_RENEW_INTERVAL_MS = 10_000
export const DEFAULT_CLUSTER_LEASE_SAFETY_MARGIN_MS = 5_000
export const DEFAULT_CLUSTER_RPC_TIMEOUT_MS = 15_000
export const DEFAULT_CLUSTER_RECONNECT_BASE_DELAY_MS = 250
export const DEFAULT_CLUSTER_RECONNECT_MAX_DELAY_MS = 15_000
export const MIN_CLUSTER_SECRET_LENGTH = 16
export const MAX_CLUSTER_SECRET_LENGTH = 4_096
export const CLUSTER_NODE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/
export const CLUSTER_REGION_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
// eslint-disable-next-line no-control-regex
const CLUSTER_CTRL_CHAR_RE = /[\x00-\x1f\x7f]/

/** Returns `true` only for loopback bind addresses (`127.0.0.1`, `localhost`, `::1`). */
export function isLoopbackBindHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]'
}

export const DEFAULT_REALM_LIMITS: RealmLimitsConfig = {
  maxHttpBodyBytes: 64 * 1024,
  maxChatFrameBytes: 8 * 1024,
  maxGamePayloadBytes: 64 * 1024,
  maxWsOutboundBufferBytes: 1024 * 1024,
  maxConnectionsPerIp: 20,
  maxGlobalConnections: 2_000,
  sessionResumeGraceMs: DEFAULT_SESSION_RESUME_GRACE_MS,
  maxResumeBufferFrames: DEFAULT_MAX_RESUME_BUFFER_FRAMES,
  maxResumeBufferBytes: DEFAULT_MAX_RESUME_BUFFER_BYTES,
  rateLimit: {
    register: { maxRequests: 5, windowMs: 60_000, burst: 5 },
    login: { maxRequests: 15, windowMs: 60_000, burst: 10 },
    changePassword: { maxRequests: 5, windowMs: 60_000, burst: 5 },
    api: { maxRequests: 120, windowMs: 60_000, burst: 40 },
    chatStats: { maxRequests: 10, windowMs: 10_000, burst: 5 },
    chatSocial: { maxRequests: 20, windowMs: 10_000, burst: 10 },
    chatWhisper: { maxRequests: 20, windowMs: 10_000, burst: 10 },
  },
}

const VALID_LOG_LEVELS = new Set<RealmLogLevel>(['debug', 'info', 'warn', 'error', 'silent'])
const VALID_WORLD_EVENT_SCOPES = new Set<RealmWorldEventScope>(['mode_ladder', 'mode', 'global'])

function formatSafePrimitive(value: unknown): string {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    value === null ||
    value === undefined
  ) {
    return String(value)
  }
  return Array.isArray(value) ? 'array' : typeof value
}

function assertIntRange(value: number, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(
      `Invalid config.${label}: expected integer in [${min}, ${max}], got ${formatSafePrimitive(value)}`,
    )
  }
  return value
}

function resolveWorldEventsConfig(
  input: RealmWorldEventsConfigInput | undefined,
): RealmWorldEventsConfig {
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    throw new TypeError('Invalid config.worldEvents: expected plain object')
  }
  const scope: RealmWorldEventScope = input?.scope ?? DEFAULT_WORLD_EVENT_SCOPE
  if (typeof scope !== 'string' || !VALID_WORLD_EVENT_SCOPES.has(scope)) {
    throw new RangeError(
      `Invalid config.worldEvents.scope: expected "mode_ladder", "mode", or "global", got ${formatSafePrimitive(scope)}`,
    )
  }
  const sojThresholdMin = assertIntRange(
    input?.sojThresholdMin ?? DEFAULT_SOJ_THRESHOLD_MIN,
    'worldEvents.sojThresholdMin',
    1,
    MAX_SOJ_THRESHOLD_DELTA,
  )
  const sojThresholdMax = assertIntRange(
    input?.sojThresholdMax ?? DEFAULT_SOJ_THRESHOLD_MAX,
    'worldEvents.sojThresholdMax',
    sojThresholdMin,
    MAX_SOJ_THRESHOLD_DELTA,
  )
  if (input?.emitS2c0x26Notice !== undefined && typeof input.emitS2c0x26Notice !== 'boolean') {
    throw new TypeError('Invalid config.worldEvents.emitS2c0x26Notice: expected boolean')
  }
  if (
    input?.allowMultipleWalksPerGame !== undefined &&
    typeof input.allowMultipleWalksPerGame !== 'boolean'
  ) {
    throw new TypeError('Invalid config.worldEvents.allowMultipleWalksPerGame: expected boolean')
  }
  return {
    scope,
    sojThresholdMin,
    sojThresholdMax,
    emitS2c0x26Notice: input?.emitS2c0x26Notice ?? true,
    allowMultipleWalksPerGame: input?.allowMultipleWalksPerGame ?? false,
  }
}

function resolveBucket(
  input: Partial<RealmRateBucketConfig> | undefined,
  defaults: RealmRateBucketConfig,
  label: string,
): RealmRateBucketConfig {
  const maxRequests = assertIntRange(input?.maxRequests ?? defaults.maxRequests, `${label}.maxRequests`, 1, 1_000_000)
  const windowMs = assertIntRange(input?.windowMs ?? defaults.windowMs, `${label}.windowMs`, 100, 86_400_000)
  const burst = assertIntRange(input?.burst ?? defaults.burst, `${label}.burst`, 1, 1_000_000)
  return { maxRequests, windowMs, burst }
}

function validateTlsConfig(tls: RealmTlsConfig): RealmTlsConfig {
  if (tls === false) return false
  if (typeof tls !== 'object' || tls === null) {
    throw new TypeError('Invalid config.tls: must be false or a TLS cert/key object')
  }
  if ('certPath' in tls || 'keyPath' in tls) {
    const pathCfg = tls as Partial<RealmTlsPathConfig>
    if (
      typeof pathCfg.certPath !== 'string' ||
      pathCfg.certPath.trim().length === 0 ||
      typeof pathCfg.keyPath !== 'string' ||
      pathCfg.keyPath.trim().length === 0
    ) {
      throw new TypeError('Invalid config.tls: certPath and keyPath must be non-empty strings')
    }
    if (pathCfg.caPath !== undefined && (typeof pathCfg.caPath !== 'string' || pathCfg.caPath.trim().length === 0)) {
      throw new TypeError('Invalid config.tls.caPath: must be a non-empty string when provided')
    }
    return {
      certPath: resolve(pathCfg.certPath),
      keyPath: resolve(pathCfg.keyPath),
      ...(pathCfg.caPath !== undefined ? { caPath: resolve(pathCfg.caPath) } : {}),
    }
  }
  const inlineCfg = tls as Partial<RealmTlsInlineConfig>
  const hasCert =
    (typeof inlineCfg.cert === 'string' && inlineCfg.cert.length > 0) ||
    (inlineCfg.cert instanceof Uint8Array && inlineCfg.cert.byteLength > 0)
  const hasKey =
    (typeof inlineCfg.key === 'string' && inlineCfg.key.length > 0) ||
    (inlineCfg.key instanceof Uint8Array && inlineCfg.key.byteLength > 0)
  if (!hasCert || !hasKey) {
    throw new TypeError('Invalid config.tls: cert and key must be non-empty strings or byte arrays')
  }
  return {
    cert: inlineCfg.cert!,
    key: inlineCfg.key!,
    ...(inlineCfg.ca !== undefined ? { ca: inlineCfg.ca } : {}),
  }
}

function validateCorsOrigins(origins: readonly string[] | undefined): readonly string[] {
  if (origins === undefined) return []
  if (!Array.isArray(origins)) {
    throw new TypeError('Invalid config.corsAllowedOrigins: expected array of origin strings')
  }
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of origins) {
    if (typeof raw !== 'string') {
      throw new TypeError('Invalid config.corsAllowedOrigins entry: expected string')
    }
    const trimmed = raw.trim().replace(/\/+$/, '')
    if (trimmed.length === 0 || trimmed === '*') {
      throw new RangeError(
        `Invalid config.corsAllowedOrigins entry "${raw}": exact origins required (wildcard "*" forbidden)`,
      )
    }
    if (!/^https?:\/\/[^/\s?#]+$/i.test(trimmed)) {
      throw new RangeError(`Invalid config.corsAllowedOrigins entry "${raw}": expected http(s)://host[:port]`)
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      normalized.push(trimmed)
    }
  }
  return normalized
}

function validateClusterClientTls(
  input: RealmClusterClientTlsConfig | undefined,
): RealmClusterClientTlsConfig | undefined {
  if (input === undefined) return undefined
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TypeError('Invalid config.cluster.clientTls: expected plain object')
  }
  const hasCertPath = input.certPath !== undefined
  const hasKeyPath = input.keyPath !== undefined
  if (hasCertPath !== hasKeyPath) {
    throw new TypeError(
      'Invalid config.cluster.clientTls: certPath and keyPath must both be provided together',
    )
  }
  const hasCertInline = input.cert !== undefined
  const hasKeyInline = input.key !== undefined
  if (hasCertInline !== hasKeyInline) {
    throw new TypeError(
      'Invalid config.cluster.clientTls: cert and key must both be provided together',
    )
  }
  if (
    input.caPath !== undefined &&
    (typeof input.caPath !== 'string' ||
      input.caPath.trim().length === 0 ||
      input.caPath.includes('\0'))
  ) {
    throw new TypeError('Invalid config.cluster.clientTls.caPath: expected non-empty string without NUL bytes')
  }
  if (
    hasCertPath &&
    (typeof input.certPath !== 'string' ||
      input.certPath.trim().length === 0 ||
      input.certPath.includes('\0'))
  ) {
    throw new TypeError('Invalid config.cluster.clientTls.certPath: expected non-empty string without NUL bytes')
  }
  if (
    hasKeyPath &&
    (typeof input.keyPath !== 'string' ||
      input.keyPath.trim().length === 0 ||
      input.keyPath.includes('\0'))
  ) {
    throw new TypeError('Invalid config.cluster.clientTls.keyPath: expected non-empty string without NUL bytes')
  }
  const isPem = (val: unknown): val is string | Uint8Array =>
    (typeof val === 'string' && val.length > 0) ||
    (val instanceof Uint8Array && val.byteLength > 0)
  if (input.ca !== undefined && !isPem(input.ca)) {
    throw new TypeError('Invalid config.cluster.clientTls.ca: expected non-empty string or Uint8Array')
  }
  if (hasCertInline && !isPem(input.cert)) {
    throw new TypeError('Invalid config.cluster.clientTls.cert: expected non-empty string or Uint8Array')
  }
  if (hasKeyInline && !isPem(input.key)) {
    throw new TypeError('Invalid config.cluster.clientTls.key: expected non-empty string or Uint8Array')
  }
  if (input.rejectUnauthorized !== undefined && typeof input.rejectUnauthorized !== 'boolean') {
    throw new TypeError('Invalid config.cluster.clientTls.rejectUnauthorized: expected boolean')
  }
  return {
    ...(input.caPath !== undefined ? { caPath: resolve(input.caPath.trim()) } : {}),
    ...(input.certPath !== undefined ? { certPath: resolve(input.certPath.trim()) } : {}),
    ...(input.keyPath !== undefined ? { keyPath: resolve(input.keyPath.trim()) } : {}),
    ...(input.ca !== undefined ? { ca: input.ca } : {}),
    ...(input.cert !== undefined ? { cert: input.cert } : {}),
    ...(input.key !== undefined ? { key: input.key } : {}),
    ...(input.rejectUnauthorized !== undefined ? { rejectUnauthorized: input.rejectUnauthorized } : {}),
  }
}

function extractRawUrlHost(trimmedUrl: string): string {
  const schemeSep = trimmedUrl.indexOf('://')
  if (schemeSep < 0) return ''
  const afterScheme = trimmedUrl.slice(schemeSep + 3)
  let authorityEnd = afterScheme.length
  const slashIdx = afterScheme.indexOf('/')
  if (slashIdx >= 0 && slashIdx < authorityEnd) authorityEnd = slashIdx
  const backslashIdx = afterScheme.indexOf('\\')
  if (backslashIdx >= 0 && backslashIdx < authorityEnd) authorityEnd = backslashIdx
  const authority = afterScheme.slice(0, authorityEnd)
  // Credentials ('@') are rejected before calling this helper, so authority is host[:port].
  if (authority.startsWith('[')) {
    const closeBracket = authority.indexOf(']')
    return closeBracket >= 0 ? authority.slice(0, closeBracket + 1) : ''
  }
  const colonIdx = authority.indexOf(':')
  return colonIdx >= 0 ? authority.slice(0, colonIdx) : authority
}

function validateClusterControlUrl(
  rawUrl: string,
  allowInsecureNonLocalRpc: boolean,
): string {
  if (typeof rawUrl !== 'string') {
    throw new TypeError('Invalid config.cluster.controlUrl: expected string')
  }
  if (CLUSTER_CTRL_CHAR_RE.test(rawUrl)) {
    throw new RangeError(
      'Invalid config.cluster.controlUrl: must be a non-empty ws:// or wss:// URL without whitespace or control characters',
    )
  }
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    throw new RangeError(
      'Invalid config.cluster.controlUrl: must be a non-empty ws:// or wss:// URL without whitespace or control characters',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new RangeError('Invalid config.cluster.controlUrl: malformed URL')
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new RangeError(
      `Invalid config.cluster.controlUrl: protocol must be ws: or wss:, got "${parsed.protocol}"`,
    )
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new RangeError(
      'Invalid config.cluster.controlUrl: embedded URL credentials are forbidden',
    )
  }
  if (parsed.search.length > 0 || trimmed.includes('?')) {
    throw new RangeError(
      'Invalid config.cluster.controlUrl: query strings are forbidden',
    )
  }
  if (parsed.hash.length > 0 || trimmed.includes('#')) {
    throw new RangeError(
      'Invalid config.cluster.controlUrl: URL fragments are forbidden',
    )
  }
  if (parsed.hostname.length === 0) {
    throw new RangeError('Invalid config.cluster.controlUrl: hostname must be non-empty')
  }
  if (parsed.protocol === 'ws:' && !allowInsecureNonLocalRpc) {
    // Check raw host BEFORE WHATWG URL canonicalization so non-canonical numeric loopback forms
    // (0x7f000001, 0177.0.0.1, 2130706433, 127.1, [0:0:0:0:0:0:0:1]) are rejected symmetrically.
    const rawHost = extractRawUrlHost(trimmed)
    if (!isLoopbackBindHost(parsed.hostname) || !isLoopbackBindHost(rawHost)) {
      throw new RangeError(
        `Invalid config.cluster.controlUrl: plaintext ws:// to non-loopback host "${rawHost || parsed.hostname}" is forbidden unless cluster.allowInsecureNonLocalRpc is explicitly true`,
      )
    }
  }
  return trimmed
}

function resolveClusterConfig(
  role: RealmServerRole,
  input: RealmClusterConfigInput | undefined,
  defaultMaxGames: number,
  allowSyntheticWorldForTests: boolean,
): RealmClusterConfig | undefined {
  if (role === 'all' && input === undefined) {
    return undefined
  }
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    throw new TypeError('Invalid config.cluster: expected plain object')
  }
  const cfg = input ?? {}

  const rawClusterHost = cfg.host ?? DEFAULT_CLUSTER_HOST
  if (typeof rawClusterHost !== 'string' || CLUSTER_CTRL_CHAR_RE.test(rawClusterHost)) {
    throw new RangeError('Invalid config.cluster.host: expected string without control characters')
  }
  const host = rawClusterHost.trim()
  if (host.length === 0) {
    throw new RangeError('Invalid config.cluster.host: must be non-empty')
  }
  const port = assertIntRange(cfg.port ?? DEFAULT_CLUSTER_PORT, 'cluster.port', 0, 65535)
  const tls = validateTlsConfig(cfg.tls ?? false)
  const allowInsecureNonLocalRpc = cfg.allowInsecureNonLocalRpc === true

  if (
    role === 'control' &&
    tls === false &&
    !isLoopbackBindHost(host) &&
    !allowInsecureNonLocalRpc
  ) {
    throw new RangeError(
      `Invalid config.cluster: tls=false on non-loopback host "${host}" is forbidden unless cluster.allowInsecureNonLocalRpc is explicitly true`,
    )
  }

  let secret = ''
  if (cfg.secret !== undefined) {
    if (
      typeof cfg.secret !== 'string' ||
      cfg.secret.length < MIN_CLUSTER_SECRET_LENGTH ||
      cfg.secret.length > MAX_CLUSTER_SECRET_LENGTH ||
      /\s/.test(cfg.secret) ||
      CLUSTER_CTRL_CHAR_RE.test(cfg.secret)
    ) {
      throw new RangeError(
        `Invalid config.cluster.secret: must be a string of ${MIN_CLUSTER_SECRET_LENGTH}..${MAX_CLUSTER_SECRET_LENGTH} chars without whitespace or control characters`,
      )
    }
    secret = cfg.secret
  } else if (role === 'control' || role === 'game-node') {
    throw new RangeError(
      `Invalid config.cluster.secret: required (>= ${MIN_CLUSTER_SECRET_LENGTH} chars) when role is "${role}"`,
    )
  }

  let nodeId: string | undefined
  if (cfg.nodeId !== undefined) {
    if (typeof cfg.nodeId !== 'string' || !CLUSTER_NODE_ID_PATTERN.test(cfg.nodeId)) {
      throw new RangeError(
        `Invalid config.cluster.nodeId: must match /^[a-z0-9][a-z0-9_-]{0,31}$/, got ${formatSafePrimitive(cfg.nodeId)}`,
      )
    }
    nodeId = cfg.nodeId
  } else if (role === 'game-node') {
    throw new RangeError('Invalid config.cluster.nodeId: required when role is "game-node"')
  }

  const rawRegion = cfg.region ?? DEFAULT_CLUSTER_REGION
  if (typeof rawRegion !== 'string' || !CLUSTER_REGION_PATTERN.test(rawRegion)) {
    throw new RangeError(
      `Invalid config.cluster.region: must match /^[a-z0-9][a-z0-9_-]{0,31}$/, got ${formatSafePrimitive(rawRegion)}`,
    )
  }
  const region = rawRegion

  let controlUrl: string | undefined
  if (cfg.controlUrl !== undefined) {
    controlUrl = validateClusterControlUrl(cfg.controlUrl, allowInsecureNonLocalRpc)
  } else if (role === 'game-node') {
    throw new RangeError('Invalid config.cluster.controlUrl: required when role is "game-node"')
  }

  const clientTls = validateClusterClientTls(cfg.clientTls)

  let expectedDrlgHash: string | undefined
  if (cfg.expectedDrlgHash !== undefined) {
    if (typeof cfg.expectedDrlgHash !== 'string') {
      throw new TypeError('Invalid config.cluster.expectedDrlgHash: expected string')
    }
    const normalizedHash = cfg.expectedDrlgHash.trim().toLowerCase()
    if (normalizedHash === SYNTHETIC_DRLG_HASH) {
      if (!allowSyntheticWorldForTests) {
        throw new RangeError(
          'Invalid config.cluster.expectedDrlgHash: synthetic-test-world requires allowSyntheticWorldForTests: true',
        )
      }
      expectedDrlgHash = SYNTHETIC_DRLG_HASH
    } else if (SHA256_HEX_RE.test(normalizedHash)) {
      expectedDrlgHash = normalizedHash
    } else {
      throw new RangeError(
        'Invalid config.cluster.expectedDrlgHash: expected 64-char lowercase hex SHA-256 digest',
      )
    }
  }

  const maxGames = assertIntRange(cfg.maxGames ?? defaultMaxGames, 'cluster.maxGames', 1, 65_535)
  const maxClusterConnections = assertIntRange(
    cfg.maxClusterConnections ?? DEFAULT_CLUSTER_MAX_CONNECTIONS,
    'cluster.maxClusterConnections',
    1,
    1_024,
  )
  const heartbeatIntervalMs = assertIntRange(
    cfg.heartbeatIntervalMs ?? DEFAULT_CLUSTER_HEARTBEAT_INTERVAL_MS,
    'cluster.heartbeatIntervalMs',
    200,
    60_000,
  )
  const defaultHeartbeatTimeoutMs = Math.min(
    300_000,
    Math.max(DEFAULT_CLUSTER_HEARTBEAT_TIMEOUT_MS, heartbeatIntervalMs * 3),
  )
  const heartbeatTimeoutMs = assertIntRange(
    cfg.heartbeatTimeoutMs ?? defaultHeartbeatTimeoutMs,
    'cluster.heartbeatTimeoutMs',
    500,
    300_000,
  )
  if (heartbeatTimeoutMs <= heartbeatIntervalMs) {
    throw new RangeError(
      `Invalid config.cluster.heartbeatTimeoutMs (${heartbeatTimeoutMs}): must be greater than heartbeatIntervalMs (${heartbeatIntervalMs})`,
    )
  }

  const leaseTtlMs = assertIntRange(
    cfg.leaseTtlMs ?? DEFAULT_CLUSTER_LEASE_TTL_MS,
    'cluster.leaseTtlMs',
    1_000,
    300_000,
  )
  const defaultLeaseRenewMs = Math.min(
    DEFAULT_CLUSTER_LEASE_RENEW_INTERVAL_MS,
    Math.max(200, Math.floor(leaseTtlMs / 3)),
  )
  const leaseRenewIntervalMs = assertIntRange(
    cfg.leaseRenewIntervalMs ?? defaultLeaseRenewMs,
    'cluster.leaseRenewIntervalMs',
    200,
    leaseTtlMs - 1,
  )
  const defaultLeaseSafetyMs = Math.min(
    DEFAULT_CLUSTER_LEASE_SAFETY_MARGIN_MS,
    Math.max(100, Math.floor(leaseTtlMs / 6)),
  )
  const leaseSafetyMarginMs = assertIntRange(
    cfg.leaseSafetyMarginMs ?? defaultLeaseSafetyMs,
    'cluster.leaseSafetyMarginMs',
    100,
    leaseTtlMs - 1,
  )
  if (leaseRenewIntervalMs + leaseSafetyMarginMs >= leaseTtlMs) {
    throw new RangeError(
      `Invalid config.cluster: leaseRenewIntervalMs (${leaseRenewIntervalMs}) + leaseSafetyMarginMs (${leaseSafetyMarginMs}) must be less than leaseTtlMs (${leaseTtlMs})`,
    )
  }

  const rpcTimeoutMs = assertIntRange(
    cfg.rpcTimeoutMs ?? DEFAULT_CLUSTER_RPC_TIMEOUT_MS,
    'cluster.rpcTimeoutMs',
    500,
    120_000,
  )
  const reconnectBaseDelayMs = assertIntRange(
    cfg.reconnectBaseDelayMs ?? DEFAULT_CLUSTER_RECONNECT_BASE_DELAY_MS,
    'cluster.reconnectBaseDelayMs',
    50,
    30_000,
  )
  const reconnectMaxDelayMs = assertIntRange(
    cfg.reconnectMaxDelayMs ?? Math.max(reconnectBaseDelayMs, DEFAULT_CLUSTER_RECONNECT_MAX_DELAY_MS),
    'cluster.reconnectMaxDelayMs',
    reconnectBaseDelayMs,
    120_000,
  )

  let pendingSaveDumpDir: string | undefined
  if (cfg.pendingSaveDumpDir !== undefined) {
    if (
      typeof cfg.pendingSaveDumpDir !== 'string' ||
      cfg.pendingSaveDumpDir.trim().length === 0 ||
      cfg.pendingSaveDumpDir.includes('\0')
    ) {
      throw new RangeError('Invalid config.cluster.pendingSaveDumpDir: expected non-empty path')
    }
    pendingSaveDumpDir = resolve(cfg.pendingSaveDumpDir.trim())
  }

  return {
    host,
    port,
    tls,
    allowInsecureNonLocalRpc,
    ...(controlUrl !== undefined ? { controlUrl } : {}),
    ...(clientTls !== undefined ? { clientTls } : {}),
    secret,
    ...(nodeId !== undefined ? { nodeId } : {}),
    region,
    ...(expectedDrlgHash !== undefined ? { expectedDrlgHash } : {}),
    maxGames,
    maxClusterConnections,
    heartbeatIntervalMs,
    heartbeatTimeoutMs,
    leaseTtlMs,
    leaseRenewIntervalMs,
    leaseSafetyMarginMs,
    rpcTimeoutMs,
    reconnectBaseDelayMs,
    reconnectMaxDelayMs,
    ...(pendingSaveDumpDir !== undefined ? { pendingSaveDumpDir } : {}),
  }
}

/** Validates and resolves a `RealmServerConfigInput` into a complete immutable `RealmServerConfig`. */
export function resolveRealmServerConfig(input: RealmServerConfigInput): RealmServerConfig {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('RealmServerConfig must be an object')
  }
  const role: RealmServerRole = input.role ?? DEFAULT_REALM_ROLE
  if (role !== 'all' && role !== 'control' && role !== 'game-node') {
    throw new RangeError(
      `Invalid config.role: expected "all", "control", or "game-node", got ${formatSafePrimitive(role)}`,
    )
  }
  const storage: RealmStorageBackend = input.storage ?? DEFAULT_REALM_STORAGE_BACKEND
  if (storage !== 'file' && storage !== 'sqlite') {
    throw new RangeError(
      `Invalid config.storage: expected "file" or "sqlite", got ${formatSafePrimitive(storage)}`,
    )
  }

  const rawHost = input.host ?? DEFAULT_REALM_HOST
  if (typeof rawHost !== 'string') {
    throw new TypeError('Invalid config.host: expected string')
  }
  const host = rawHost.trim()
  if (host.length === 0) {
    throw new RangeError('Invalid config.host: must be non-empty')
  }
  const port = assertIntRange(input.port ?? DEFAULT_REALM_PORT, 'port', 0, 65535)
  const tls = validateTlsConfig(input.tls)
  const allowInsecureNonLocalHttp = input.allowInsecureNonLocalHttp === true
  if (tls === false && !isLoopbackBindHost(host) && !allowInsecureNonLocalHttp) {
    throw new RangeError(
      `Invalid config: tls=false on non-loopback host "${host}" is forbidden unless allowInsecureNonLocalHttp is explicitly true`,
    )
  }

  let dataDir = ''
  if (role === 'game-node') {
    if (input.dataDir !== undefined) {
      if (
        typeof input.dataDir !== 'string' ||
        input.dataDir.trim().length === 0 ||
        input.dataDir.includes('\0')
      ) {
        throw new RangeError('Invalid config.dataDir: must be a non-empty path when provided')
      }
      dataDir = resolve(input.dataDir.trim())
    }
  } else {
    if (
      typeof input.dataDir !== 'string' ||
      input.dataDir.trim().length === 0 ||
      input.dataDir.includes('\0')
    ) {
      throw new RangeError('Invalid config.dataDir: must be a non-empty path')
    }
    dataDir = resolve(input.dataDir.trim())
  }

  let sqlitePath = ''
  if (input.sqlitePath !== undefined) {
    if (
      typeof input.sqlitePath !== 'string' ||
      input.sqlitePath.trim().length === 0 ||
      input.sqlitePath.includes('\0')
    ) {
      throw new RangeError('Invalid config.sqlitePath: must be a non-empty path')
    }
    sqlitePath = input.sqlitePath === ':memory:' ? ':memory:' : resolve(input.sqlitePath)
  } else if (dataDir.length > 0) {
    sqlitePath = join(dataDir, 'realm.sqlite')
  }

  const sqliteBusyTimeoutMs = assertIntRange(
    input.sqliteBusyTimeoutMs ?? DEFAULT_CONFIG_SQLITE_BUSY_TIMEOUT_MS,
    'sqliteBusyTimeoutMs',
    0,
    300_000,
  )
  const sqliteWalAutocheckpoint = assertIntRange(
    input.sqliteWalAutocheckpoint ?? DEFAULT_CONFIG_SQLITE_WAL_AUTOCHECKPOINT,
    'sqliteWalAutocheckpoint',
    0,
    MAX_CONFIG_SQLITE_WAL_AUTOCHECKPOINT,
  )

  const allowSyntheticWorldForTests = input.allowSyntheticWorldForTests === true
  let drlgBundleDir: string | null
  if (input.drlgBundleDir === null) {
    if (role !== 'control' && !allowSyntheticWorldForTests) {
      throw new RangeError(
        'config.drlgBundleDir cannot be null unless role is "control" or allowSyntheticWorldForTests is true',
      )
    }
    drlgBundleDir = null
  } else if (input.drlgBundleDir === undefined) {
    // Control Plane runs zero game workers and does not require loading 21.7 MB act-packs on disk.
    drlgBundleDir = role === 'control' ? null : resolve(DEFAULT_DRLG_BUNDLE_DIR)
  } else if (typeof input.drlgBundleDir === 'string' && input.drlgBundleDir.trim().length > 0) {
    drlgBundleDir = resolve(input.drlgBundleDir.trim())
  } else {
    throw new RangeError('Invalid config.drlgBundleDir: expected non-empty path or null')
  }

  const logLevel: RealmLogLevel = input.logLevel ?? 'info'
  if (!VALID_LOG_LEVELS.has(logLevel)) {
    throw new RangeError(`Invalid config.logLevel: ${formatSafePrimitive(logLevel)}`)
  }

  const workerMode: RealmWorkerMode = input.workerMode ?? 'thread'
  if (workerMode !== 'thread' && workerMode !== 'inline') {
    throw new RangeError(
      `Invalid config.workerMode: expected "thread" or "inline", got ${formatSafePrimitive(workerMode)}`,
    )
  }

  const defaultMaxWorkers = Math.max(1, Math.min(64, availableParallelism()))
  const maxWorkers = assertIntRange(input.maxWorkers ?? defaultMaxWorkers, 'maxWorkers', 1, 128)
  const minWorkers = assertIntRange(input.minWorkers ?? 0, 'minWorkers', 0, maxWorkers)
  const maxGamesPerWorker = assertIntRange(
    input.maxGamesPerWorker ?? DEFAULT_MAX_GAMES_PER_WORKER,
    'maxGamesPerWorker',
    1,
    256,
  )

  const rawRetryDelays = input.saveRetryDelaysMs ?? DEFAULT_SAVE_RETRY_DELAYS_MS
  if (!Array.isArray(rawRetryDelays) || rawRetryDelays.length > 10) {
    throw new RangeError('Invalid config.saveRetryDelaysMs: expected array of up to 10 non-negative integers')
  }
  const saveRetryDelaysMs = rawRetryDelays.map((d, idx) =>
    assertIntRange(d, `saveRetryDelaysMs[${idx}]`, 0, 60_000),
  )

  const rawSeason = input.ladderSeasonStart ?? { lo: 0, hi: 0 }
  if (typeof rawSeason !== 'object' || rawSeason === null || Array.isArray(rawSeason)) {
    throw new TypeError('Invalid config.ladderSeasonStart: expected { lo, hi } object')
  }
  const ladderSeasonStart: RealmFileTime113c = {
    lo: assertIntRange(rawSeason.lo, 'ladderSeasonStart.lo', 0, 0xffff_ffff) >>> 0,
    hi: assertIntRange(rawSeason.hi, 'ladderSeasonStart.hi', 0, 0xffff_ffff) >>> 0,
  }

  const limitsInput = input.limits
  const maxConnectionsPerIp = assertIntRange(
    limitsInput?.maxConnectionsPerIp ?? DEFAULT_REALM_LIMITS.maxConnectionsPerIp,
    'limits.maxConnectionsPerIp',
    1,
    100_000,
  )
  const maxGlobalConnections = assertIntRange(
    limitsInput?.maxGlobalConnections ?? DEFAULT_REALM_LIMITS.maxGlobalConnections,
    'limits.maxGlobalConnections',
    1,
    1_000_000,
  )
  const limits: RealmLimitsConfig = {
    maxHttpBodyBytes: assertIntRange(
      limitsInput?.maxHttpBodyBytes ?? DEFAULT_REALM_LIMITS.maxHttpBodyBytes,
      'limits.maxHttpBodyBytes',
      256,
      1024 * 1024,
    ),
    maxChatFrameBytes: assertIntRange(
      limitsInput?.maxChatFrameBytes ?? DEFAULT_REALM_LIMITS.maxChatFrameBytes,
      'limits.maxChatFrameBytes',
      256,
      256 * 1024,
    ),
    maxGamePayloadBytes: assertIntRange(
      limitsInput?.maxGamePayloadBytes ?? DEFAULT_REALM_LIMITS.maxGamePayloadBytes,
      'limits.maxGamePayloadBytes',
      256,
      65_536,
    ),
    maxWsOutboundBufferBytes: assertIntRange(
      limitsInput?.maxWsOutboundBufferBytes ?? DEFAULT_REALM_LIMITS.maxWsOutboundBufferBytes,
      'limits.maxWsOutboundBufferBytes',
      1024,
      64 * 1024 * 1024,
    ),
    maxConnectionsPerIp,
    maxGlobalConnections,
    sessionResumeGraceMs: assertIntRange(
      limitsInput?.sessionResumeGraceMs ?? DEFAULT_REALM_LIMITS.sessionResumeGraceMs,
      'limits.sessionResumeGraceMs',
      0,
      300_000,
    ),
    maxResumeBufferFrames: assertIntRange(
      limitsInput?.maxResumeBufferFrames ?? DEFAULT_REALM_LIMITS.maxResumeBufferFrames,
      'limits.maxResumeBufferFrames',
      0,
      65_536,
    ),
    maxResumeBufferBytes: assertIntRange(
      limitsInput?.maxResumeBufferBytes ?? DEFAULT_REALM_LIMITS.maxResumeBufferBytes,
      'limits.maxResumeBufferBytes',
      0,
      16 * 1024 * 1024,
    ),
    rateLimit: {
      register: resolveBucket(limitsInput?.rateLimit?.register, DEFAULT_REALM_LIMITS.rateLimit.register, 'limits.rateLimit.register'),
      login: resolveBucket(limitsInput?.rateLimit?.login, DEFAULT_REALM_LIMITS.rateLimit.login, 'limits.rateLimit.login'),
      changePassword: resolveBucket(
        limitsInput?.rateLimit?.changePassword,
        DEFAULT_REALM_LIMITS.rateLimit.changePassword,
        'limits.rateLimit.changePassword',
      ),
      api: resolveBucket(limitsInput?.rateLimit?.api, DEFAULT_REALM_LIMITS.rateLimit.api, 'limits.rateLimit.api'),
      chatStats: resolveBucket(limitsInput?.rateLimit?.chatStats, DEFAULT_REALM_LIMITS.rateLimit.chatStats, 'limits.rateLimit.chatStats'),
      chatSocial: resolveBucket(
        limitsInput?.rateLimit?.chatSocial,
        DEFAULT_REALM_LIMITS.rateLimit.chatSocial,
        'limits.rateLimit.chatSocial',
      ),
      chatWhisper: resolveBucket(
        limitsInput?.rateLimit?.chatWhisper,
        DEFAULT_REALM_LIMITS.rateLimit.chatWhisper,
        'limits.rateLimit.chatWhisper',
      ),
    },
  }

  if (
    input.realmInfo?.title !== undefined &&
    typeof input.realmInfo.title !== 'string'
  ) {
    throw new TypeError('Invalid config.realmInfo.title: expected string')
  }
  if (
    input.realmInfo?.description !== undefined &&
    typeof input.realmInfo.description !== 'string'
  ) {
    throw new TypeError('Invalid config.realmInfo.description: expected string')
  }
  if (input.defaultChatChannel !== undefined && typeof input.defaultChatChannel !== 'string') {
    throw new TypeError('Invalid config.defaultChatChannel: expected string')
  }
  if (input.motd !== undefined && typeof input.motd !== 'string') {
    throw new TypeError('Invalid config.motd: expected string')
  }
  const motd = input.motd ?? ''
  if (motd.length > DEFAULT_MAX_MOTD_LENGTH) {
    throw new RangeError(
      `Invalid config.motd: expected string of length <= ${DEFAULT_MAX_MOTD_LENGTH}, got ${motd.length}`,
    )
  }
  const realmInfo: RealmInfo = {
    id: assertIntRange(input.realmInfo?.id ?? 1, 'realmInfo.id', 1, 65535),
    title: (input.realmInfo?.title ?? 'Classic 1.13c').trim() || 'Classic 1.13c',
    description: (input.realmInfo?.description ?? 'Closed Realm (1.13c)').trim() || 'Closed Realm (1.13c)',
  }

  const cluster = resolveClusterConfig(
    role,
    input.cluster,
    Math.min(65_535, maxWorkers * maxGamesPerWorker),
    allowSyntheticWorldForTests,
  )

  const hasEnabledAdmin =
    input.admin !== undefined &&
    (typeof input.admin !== 'object' || input.admin === null || input.admin.enabled !== false)
  if (role === 'game-node' && hasEnabledAdmin) {
    throw new RangeError('Invalid config.admin: admin server is not supported when role is "game-node"')
  }

  return {
    role,
    storage,
    sqlitePath,
    sqliteBusyTimeoutMs,
    sqliteWalAutocheckpoint,
    ...(cluster !== undefined ? { cluster } : {}),
    host,
    port,
    tls,
    allowInsecureNonLocalHttp,
    dataDir,
    drlgBundleDir,
    allowSyntheticWorldForTests,
    realmInfo,
    defaultChatChannel: (input.defaultChatChannel ?? 'Diablo II').trim() || 'Diablo II',
    motd,
    corsAllowedOrigins: validateCorsOrigins(input.corsAllowedOrigins),
    trustProxy: input.trustProxy === true,
    trustedProxyHops: assertIntRange(input.trustedProxyHops ?? 1, 'trustedProxyHops', 1, 16),
    logLevel,
    ...(input.logSink !== undefined ? { logSink: input.logSink } : {}),
    maxGames: assertIntRange(input.maxGames ?? DEFAULT_MAX_GAMES, 'maxGames', 1, 65_535),
    maxCharsPerAccount: assertIntRange(
      input.maxCharsPerAccount ?? DEFAULT_MAX_CHARS_PER_ACCOUNT,
      'maxCharsPerAccount',
      1,
      64,
    ),
    maxBackupsPerChar: assertIntRange(
      input.maxBackupsPerChar ?? DEFAULT_MAX_BACKUPS_PER_CHAR,
      'maxBackupsPerChar',
      1,
      500,
    ),
    maxFriends: assertIntRange(input.maxFriends ?? DEFAULT_MAX_FRIENDS, 'maxFriends', 1, 100),
    maxSquelched: assertIntRange(
      input.maxSquelched ?? DEFAULT_MAX_SQUELCHED,
      'maxSquelched',
      1,
      200,
    ),
    enforceClassicClassRestriction: input.enforceClassicClassRestriction === true,
    persistSessions: input.persistSessions === true,
    sessionTtlMs: assertIntRange(input.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS, 'sessionTtlMs', 1_000, 30 * 86_400_000),
    slidingSessionExpiration: input.slidingSessionExpiration === true,
    joinTokenTtlMs: assertIntRange(input.joinTokenTtlMs ?? DEFAULT_JOIN_TOKEN_TTL_MS, 'joinTokenTtlMs', 500, 600_000),
    chatAuthTimeoutMs: assertIntRange(input.chatAuthTimeoutMs ?? DEFAULT_CHAT_AUTH_TIMEOUT_MS, 'chatAuthTimeoutMs', 50, 120_000),
    gameHelloTimeoutMs: assertIntRange(input.gameHelloTimeoutMs ?? DEFAULT_GAME_HELLO_TIMEOUT_MS, 'gameHelloTimeoutMs', 50, 120_000),
    c2sLogonTimeoutMs: assertIntRange(input.c2sLogonTimeoutMs ?? DEFAULT_C2S_LOGON_TIMEOUT_MS, 'c2sLogonTimeoutMs', 100, 120_000),
    tickIntervalMs: assertIntRange(input.tickIntervalMs ?? D2GS_KERNEL_FRAME_MS_113C, 'tickIntervalMs', 5, 1_000),
    workerMode,
    maxGamesPerWorker,
    maxWorkers,
    minWorkers,
    workerReadyTimeoutMs: assertIntRange(input.workerReadyTimeoutMs ?? DEFAULT_WORKER_READY_TIMEOUT_MS, 'workerReadyTimeoutMs', 500, 120_000),
    workerRpcTimeoutMs: assertIntRange(input.workerRpcTimeoutMs ?? DEFAULT_WORKER_RPC_TIMEOUT_MS, 'workerRpcTimeoutMs', 200, 120_000),
    workerShutdownTimeoutMs: assertIntRange(input.workerShutdownTimeoutMs ?? DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS, 'workerShutdownTimeoutMs', 200, 120_000),
    workerCrashRespawnDelayMs: assertIntRange(input.workerCrashRespawnDelayMs ?? DEFAULT_WORKER_CRASH_RESPAWN_DELAY_MS, 'workerCrashRespawnDelayMs', 0, 30_000),
    workerCrashMaxRespawnDelayMs: assertIntRange(input.workerCrashMaxRespawnDelayMs ?? DEFAULT_WORKER_CRASH_MAX_RESPAWN_DELAY_MS, 'workerCrashMaxRespawnDelayMs', 0, 300_000),
    maxConsecutiveWorkerCrashes: assertIntRange(input.maxConsecutiveWorkerCrashes ?? DEFAULT_MAX_CONSECUTIVE_WORKER_CRASHES, 'maxConsecutiveWorkerCrashes', 0, 100),
    workerHealthyResetMs: assertIntRange(input.workerHealthyResetMs ?? DEFAULT_WORKER_HEALTHY_RESET_MS, 'workerHealthyResetMs', 50, 3_600_000),
    periodicSaveIntervalMs: assertIntRange(input.periodicSaveIntervalMs ?? DEFAULT_PERIODIC_SAVE_INTERVAL_MS, 'periodicSaveIntervalMs', 0, 86_400_000),
    saveRetryDelaysMs,
    shutdownSaveTimeoutMs: assertIntRange(input.shutdownSaveTimeoutMs ?? DEFAULT_SHUTDOWN_SAVE_TIMEOUT_MS, 'shutdownSaveTimeoutMs', 100, 300_000),
    emptyGameCheckIntervalMs: assertIntRange(input.emptyGameCheckIntervalMs ?? DEFAULT_EMPTY_GAME_CHECK_INTERVAL_MS, 'emptyGameCheckIntervalMs', 40, 300_000),
    ...(input.emptyGameInitialTimeoutMs !== undefined
      ? { emptyGameInitialTimeoutMs: assertIntRange(input.emptyGameInitialTimeoutMs, 'emptyGameInitialTimeoutMs', 40, 86_400_000) }
      : {}),
    ...(input.emptyGameTimeoutMs !== undefined
      ? { emptyGameTimeoutMs: assertIntRange(input.emptyGameTimeoutMs, 'emptyGameTimeoutMs', 40, 86_400_000) }
      : {}),
    maintenanceSweepIntervalMs: assertIntRange(input.maintenanceSweepIntervalMs ?? DEFAULT_MAINTENANCE_SWEEP_INTERVAL_MS, 'maintenanceSweepIntervalMs', 50, 300_000),
    enableBattleNetEvents: input.enableBattleNetEvents === true,
    worldEvents: resolveWorldEventsConfig(input.worldEvents),
    ladderSeasonStart,
    ...(input.scryptParams !== undefined ? { scryptParams: input.scryptParams } : {}),
    limits,
    allowTestFaultInjection: input.allowTestFaultInjection === true,
    ...(input.storageOverride !== undefined ? { storageOverride: input.storageOverride } : {}),
    ...(hasEnabledAdmin ? { admin: resolveAdminServerConfig(input.admin!, dataDir) } : {}),
  }
}
