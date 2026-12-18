/**
 * Typed configuration schema, strict validation, and stock 1.13c defaults for the
 * single-port `realm-server/` daemon (SPEC.md §6.1–§6.2).
 *
 * Strictly erasable TypeScript; imports only `node:*`, `src/netproto/index.ts`,
 * and `src/server-host/index.ts` (Boundary Rule 13).
 */

import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import type { RealmInfo } from '../src/netproto/index.ts'
import {
  D2GS_KERNEL_FRAME_MS_113C,
  DEFAULT_JOIN_TOKEN_TTL_MS,
  DEFAULT_MAX_CHARS_PER_ACCOUNT,
  DEFAULT_MAX_GAMES,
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
import type { RealmLogEntry, RealmLogLevel } from './logger.ts'
import { DEFAULT_MAX_BACKUPS_PER_CHAR } from './storage/file-storage.ts'

export type RealmWorkerMode = 'thread' | 'inline'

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
  readonly api?: Partial<RealmRateBucketConfig> | undefined
}

export interface RealmRateLimitConfig {
  readonly register: RealmRateBucketConfig
  readonly login: RealmRateBucketConfig
  readonly api: RealmRateBucketConfig
}

export interface RealmLimitsConfigInput {
  readonly maxHttpBodyBytes?: number | undefined
  readonly maxChatFrameBytes?: number | undefined
  readonly maxGamePayloadBytes?: number | undefined
  readonly maxWsOutboundBufferBytes?: number | undefined
  readonly maxConnectionsPerIp?: number | undefined
  readonly maxGlobalConnections?: number | undefined
  readonly rateLimit?: RealmRateLimitConfigInput | undefined
}

export interface RealmLimitsConfig {
  readonly maxHttpBodyBytes: number
  readonly maxChatFrameBytes: number
  readonly maxGamePayloadBytes: number
  readonly maxWsOutboundBufferBytes: number
  readonly maxConnectionsPerIp: number
  readonly maxGlobalConnections: number
  readonly rateLimit: RealmRateLimitConfig
}

export interface RealmServerConfigInput {
  readonly host?: string | undefined
  readonly port?: number | undefined
  /** TLS cert/key config, or explicit `false` for local dev/test HTTP+WS (loopback only unless `allowInsecureNonLocalHttp: true`). */
  readonly tls: RealmTlsConfig
  /** Explicitly permits `tls: false` on non-loopback bind addresses (e.g. behind a local TLS reverse proxy). Default `false`. */
  readonly allowInsecureNonLocalHttp?: boolean | undefined
  /** Root directory for atomic file-backed realm persistence. */
  readonly dataDir: string
  /** Directory containing `drlg-bundle.{json,bin}` (with `.gz` fallback). Set `null` only with `allowSyntheticWorldForTests: true`. */
  readonly drlgBundleDir?: string | null | undefined
  /** Allow isolated unit tests to run synthetic single-room games without full DRLG bundles. Default `false`. */
  readonly allowSyntheticWorldForTests?: boolean | undefined
  readonly realmInfo?: Partial<RealmInfo> | undefined
  readonly defaultChatChannel?: string | undefined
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
  /** Stock 1.13c default: `{ lo: 0, hi: 0 }` (slot `+0x54` ladder season start). */
  readonly ladderSeasonStart?: RealmFileTime113c | undefined
  readonly scryptParams?: RealmScryptParams | undefined
  readonly limits?: RealmLimitsConfigInput | undefined
  /** Gate test-only worker crash injection. Default `false`. */
  readonly allowTestFaultInjection?: boolean | undefined
  /** Optional injected `RealmStorage` (for fault-injection tests). */
  readonly storageOverride?: RealmStorage | undefined
  /** Optional Phase 6 localhost-only Admin HTTP listener configuration. */
  readonly admin?: AdminServerConfigInput | undefined
}

export interface RealmServerConfig {
  readonly host: string
  readonly port: number
  readonly tls: RealmTlsConfig
  readonly allowInsecureNonLocalHttp: boolean
  readonly dataDir: string
  readonly drlgBundleDir: string | null
  readonly allowSyntheticWorldForTests: boolean
  readonly realmInfo: RealmInfo
  readonly defaultChatChannel: string
  readonly corsAllowedOrigins: readonly string[]
  readonly trustProxy: boolean
  readonly trustedProxyHops: number
  readonly logLevel: RealmLogLevel
  readonly logSink?: ((entry: RealmLogEntry, line: string) => void) | undefined
  readonly maxGames: number
  readonly maxCharsPerAccount: number
  readonly maxBackupsPerChar: number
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
  rateLimit: {
    register: { maxRequests: 5, windowMs: 60_000, burst: 5 },
    login: { maxRequests: 15, windowMs: 60_000, burst: 10 },
    api: { maxRequests: 120, windowMs: 60_000, burst: 40 },
  },
}

const VALID_LOG_LEVELS = new Set<RealmLogLevel>(['debug', 'info', 'warn', 'error', 'silent'])

function assertIntRange(value: number, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`Invalid config.${label}: expected integer in [${min}, ${max}], got ${String(value)}`)
  }
  return value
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

/** Validates and resolves a `RealmServerConfigInput` into a complete immutable `RealmServerConfig`. */
export function resolveRealmServerConfig(input: RealmServerConfigInput): RealmServerConfig {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('RealmServerConfig must be an object')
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

  if (typeof input.dataDir !== 'string' || input.dataDir.trim().length === 0) {
    throw new RangeError('Invalid config.dataDir: must be a non-empty path')
  }
  const dataDir = resolve(input.dataDir.trim())

  const allowSyntheticWorldForTests = input.allowSyntheticWorldForTests === true
  let drlgBundleDir: string | null
  if (input.drlgBundleDir === null) {
    if (!allowSyntheticWorldForTests) {
      throw new RangeError(
        'config.drlgBundleDir cannot be null unless allowSyntheticWorldForTests is true',
      )
    }
    drlgBundleDir = null
  } else if (input.drlgBundleDir === undefined) {
    drlgBundleDir = resolve(DEFAULT_DRLG_BUNDLE_DIR)
  } else if (typeof input.drlgBundleDir === 'string' && input.drlgBundleDir.trim().length > 0) {
    drlgBundleDir = resolve(input.drlgBundleDir.trim())
  } else {
    throw new RangeError('Invalid config.drlgBundleDir: expected non-empty path or null')
  }

  const logLevel: RealmLogLevel = input.logLevel ?? 'info'
  if (!VALID_LOG_LEVELS.has(logLevel)) {
    throw new RangeError(`Invalid config.logLevel: ${String(logLevel)}`)
  }

  const workerMode: RealmWorkerMode = input.workerMode ?? 'thread'
  if (workerMode !== 'thread' && workerMode !== 'inline') {
    throw new RangeError(`Invalid config.workerMode: expected "thread" or "inline", got ${String(workerMode)}`)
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
    rateLimit: {
      register: resolveBucket(limitsInput?.rateLimit?.register, DEFAULT_REALM_LIMITS.rateLimit.register, 'limits.rateLimit.register'),
      login: resolveBucket(limitsInput?.rateLimit?.login, DEFAULT_REALM_LIMITS.rateLimit.login, 'limits.rateLimit.login'),
      api: resolveBucket(limitsInput?.rateLimit?.api, DEFAULT_REALM_LIMITS.rateLimit.api, 'limits.rateLimit.api'),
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
  const realmInfo: RealmInfo = {
    id: assertIntRange(input.realmInfo?.id ?? 1, 'realmInfo.id', 1, 65535),
    title: (input.realmInfo?.title ?? 'Classic 1.13c').trim() || 'Classic 1.13c',
    description: (input.realmInfo?.description ?? 'Closed Realm (1.13c)').trim() || 'Closed Realm (1.13c)',
  }

  return {
    host,
    port,
    tls,
    allowInsecureNonLocalHttp,
    dataDir,
    drlgBundleDir,
    allowSyntheticWorldForTests,
    realmInfo,
    defaultChatChannel: (input.defaultChatChannel ?? 'Diablo II').trim() || 'Diablo II',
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
    ladderSeasonStart,
    ...(input.scryptParams !== undefined ? { scryptParams: input.scryptParams } : {}),
    limits,
    allowTestFaultInjection: input.allowTestFaultInjection === true,
    ...(input.storageOverride !== undefined ? { storageOverride: input.storageOverride } : {}),
    ...(input.admin !== undefined && input.admin.enabled !== false
      ? { admin: resolveAdminServerConfig(input.admin, dataDir) }
      : {}),
  }
}
