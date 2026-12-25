/**
 * Guarded CLI entrypoint & public barrel for the closed-realm daemon (`realm-server/index.ts`,
 * SPEC.md §6.1).
 *
 * Configuration resolution order (highest precedence last):
 *   1. JSON config file (`--config=<path>` or `REALM_SERVER_CONFIG`)
 *   2. Environment variables (`REALM_SERVER_HOST`, `REALM_SERVER_PORT`, `REALM_SERVER_DATA_DIR`,
 *      `REALM_SERVER_DRLG_DIR`, `REALM_SERVER_TLS_CERT`, `REALM_SERVER_TLS_KEY`,
 *      `REALM_SERVER_TLS_CA`, `REALM_SERVER_DEV_NO_TLS`, `REALM_SERVER_CORS_ORIGINS`,
 *      `REALM_SERVER_TRUST_PROXY`, `REALM_SERVER_LOG_LEVEL`, `REALM_SERVER_MAX_GAMES_PER_WORKER`,
 *      `REALM_SERVER_MAX_WORKERS`, `REALM_SERVER_WORKER_MODE`, `REALM_SERVER_ENABLE_BNET_EVENTS`,
 *      `REALM_SERVER_SESSION_RESUME_GRACE_MS`, `REALM_SERVER_MAX_RESUME_BUFFER_FRAMES`,
 *      `REALM_SERVER_MAX_RESUME_BUFFER_BYTES`, `REALM_SERVER_WORLD_EVENT_SCOPE`,
 *      `REALM_SERVER_SOJ_THRESHOLD_MIN`, `REALM_SERVER_SOJ_THRESHOLD_MAX`,
 *      `REALM_SERVER_MOTD`, `REALM_SERVER_MAX_FRIENDS`, `REALM_SERVER_MAX_SQUELCHED`,
 *      `REALM_ADMIN_HOST`, `REALM_ADMIN_PORT`, `REALM_ADMIN_TOKEN`, `REALM_ADMIN_ACCOUNTS_FILE`,
 *      `REALM_ADMIN_ALLOW_NON_LOCALHOST`)
 *   3. CLI flags (`--host=`, `--port=`, `--data-dir=`, `--drlg-dir=`, `--tls-cert=`, `--tls-key=`,
 *      `--tls-ca=`, `--dev-no-tls`, `--cors-origin=`, `--trust-proxy`, `--log-level=`,
 *      `--max-games-per-worker=`, `--max-workers=`, `--worker-mode=`, `--enable-bnet-events`,
 *      `--session-resume-grace-ms=`, `--max-resume-buffer-frames=`, `--max-resume-buffer-bytes=`,
 *      `--world-event-scope=`, `--soj-threshold-min=`, `--soj-threshold-max=`,
 *      `--motd=`, `--max-friends=`, `--max-squelched=`, `--admin-host=`, `--admin-port=`,
 *      `--admin-token=`, `--admin-accounts-file=`, `--allow-non-localhost-admin`)
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AdminServerConfigInput } from './admin/index.ts'
import type {
  RealmClusterClientTlsConfig,
  RealmClusterConfigInput,
  RealmServerConfigInput,
  RealmServerRole,
  RealmStorageBackend,
  RealmTlsConfig,
  RealmTlsPathConfig,
  RealmWorkerMode,
  RealmWorldEventScope,
  RealmWorldEventsConfigInput,
} from './config.ts'
import { startGameNode } from './game-node.ts'
import type { RealmLogLevel } from './logger.ts'
import { startRealmServer } from './server.ts'

export {
  CLUSTER_NODE_ID_PATTERN,
  CLUSTER_REGION_PATTERN,
  DEFAULT_CLUSTER_HEARTBEAT_INTERVAL_MS,
  DEFAULT_CLUSTER_HEARTBEAT_TIMEOUT_MS,
  DEFAULT_CLUSTER_HOST,
  DEFAULT_CLUSTER_LEASE_RENEW_INTERVAL_MS,
  DEFAULT_CLUSTER_LEASE_SAFETY_MARGIN_MS,
  DEFAULT_CLUSTER_LEASE_TTL_MS,
  DEFAULT_CLUSTER_MAX_CONNECTIONS,
  DEFAULT_CLUSTER_PORT,
  DEFAULT_CLUSTER_RECONNECT_BASE_DELAY_MS,
  DEFAULT_CLUSTER_RECONNECT_MAX_DELAY_MS,
  DEFAULT_CLUSTER_REGION,
  DEFAULT_CLUSTER_RPC_TIMEOUT_MS,
  DEFAULT_CONFIG_SQLITE_BUSY_TIMEOUT_MS,
  DEFAULT_CONFIG_SQLITE_WAL_AUTOCHECKPOINT,
  DEFAULT_DRLG_BUNDLE_DIR,
  DEFAULT_MAX_CONSECUTIVE_WORKER_CRASHES,
  DEFAULT_MAX_GAMES_PER_WORKER,
  DEFAULT_MAX_RESUME_BUFFER_BYTES,
  DEFAULT_MAX_RESUME_BUFFER_FRAMES,
  DEFAULT_REALM_HOST,
  DEFAULT_REALM_LIMITS,
  DEFAULT_REALM_PORT,
  DEFAULT_REALM_ROLE,
  DEFAULT_REALM_STORAGE_BACKEND,
  DEFAULT_SESSION_RESUME_GRACE_MS,
  DEFAULT_SOJ_THRESHOLD_MAX,
  DEFAULT_SOJ_THRESHOLD_MIN,
  DEFAULT_WORKER_CRASH_MAX_RESPAWN_DELAY_MS,
  DEFAULT_WORKER_HEALTHY_RESET_MS,
  DEFAULT_WORLD_EVENTS_CONFIG,
  DEFAULT_WORLD_EVENT_SCOPE,
  MAX_CLUSTER_SECRET_LENGTH,
  MAX_CONFIG_SQLITE_WAL_AUTOCHECKPOINT,
  MAX_SOJ_THRESHOLD_DELTA,
  MIN_CLUSTER_SECRET_LENGTH,
  isLoopbackBindHost,
  resolveRealmServerConfig,
  type RealmClusterClientTlsConfig,
  type RealmClusterConfig,
  type RealmClusterConfigInput,
  type RealmLimitsConfig,
  type RealmRateBucketConfig,
  type RealmRateLimitConfig,
  type RealmServerConfig,
  type RealmServerConfigInput,
  type RealmServerRole,
  type RealmStorageBackend,
  type RealmTlsConfig,
  type RealmTlsInlineConfig,
  type RealmTlsPathConfig,
  type RealmWorkerMode,
  type RealmWorldEventBucketKey,
  type RealmWorldEventScope,
  type RealmWorldEventsConfig,
  type RealmWorldEventsConfigInput,
} from './config.ts'
export {
  S2cRetransmitBuffer,
  type S2cBufferedFrame,
  type S2cRetransmitAckResult,
  type S2cRetransmitBufferOptions,
  type S2cRetransmitSliceResult,
} from './s2c-retransmit-buffer.ts'
export {
  MAX_DRLG_DECOMPRESSED_BYTES,
  SYNTHETIC_DRLG_HASH,
  computeDrlgBundleHash,
  computeDrlgDirHash,
  loadSharedDrlgBundle,
  toDrlgBundleData,
  type SharedDrlgBundle,
} from './drlg-loader.ts'
export {
  CLUSTER_AUTH_TIMEOUT_MS,
  CLUSTER_BOOT_ID_RE,
  CLUSTER_CLOSE_AUTH_FAILED,
  CLUSTER_CLOSE_DRLG_MISMATCH,
  CLUSTER_CLOSE_HEARTBEAT_TIMEOUT,
  CLUSTER_CLOSE_PROTOCOL_ERROR,
  CLUSTER_CLOSE_REPLACED,
  CLUSTER_CLOSE_SHUTDOWN,
  CLUSTER_NODE_ID_RE,
  CLUSTER_NONCE_BYTES,
  CLUSTER_PROTOCOL_VERSION,
  CLUSTER_REGION_RE,
  MAX_CLUSTER_AUTH_SKEW_MS,
  MAX_CLUSTER_FRAME_BYTES,
  computeNodeRegisterMac,
  computeServerAckMac,
  deserializeClusterRpcError,
  encodeClusterMessage,
  generateClusterNonce,
  isValidClusterBootId,
  isValidClusterNodeId,
  isValidClusterRegion,
  isValidDrlgHash,
  parseClusterMessage,
  serializeClusterRpcError,
  verifyNodeRegisterMac,
  verifyServerAckMac,
  type ClusterAuthChallengeMessage,
  type ClusterNodeRegisterMessage,
  type ClusterNodeState,
  type ClusterNodeStatsResponse,
  type ClusterNodeStatusSnapshot,
  type ClusterRegisterErrCode,
  type ClusterRegisterErrMessage,
  type ClusterRegisterOkMessage,
  type ClusterRpcErrorPayload,
  type ClusterWireMessage,
  type ControlToNodeRpcMap,
  type ControlToNodeRpcMethod,
  type ControlToNodeRpcRequest,
  type ControlToNodeRpcResponse,
  type NodeHeartbeatEventPayload,
  type NodeInGameWhisperEventPayload,
  type NodeRegisterMacInput,
  type NodeToControlEventMessage,
  type NodeToControlEventPayload,
  type NodeToControlRpcMap,
  type NodeToControlRpcMethod,
  type NodeToControlRpcRequest,
  type NodeToControlRpcResponse,
  type RemoteJoinAcceptPayload,
  type RemoteRenewLeaseErrorCode,
  type RemoteRenewLeaseItem,
  type RemoteRenewLeaseItemResult,
  type RemoteRenewLeasesRequest,
  type RemoteRenewLeasesResponse,
  type RemoteSaveCharRequest,
  type RemoteSaveCharResponse,
  type ServerAckMacInput,
} from './node-protocol.ts'
export {
  ControlHub,
  type ControlHubHandlers,
  type ControlHubListenInfo,
  type ControlHubOptions,
} from './control-hub.ts'
export {
  CONTROL_LINK_TLS_FAILURE_LOG_MESSAGE,
  startGameNode,
  type GameNodeBookkeepingSnapshot,
  type GameNodeHandle,
  type GameNodeRegisterError,
} from './game-node.ts'
export {
  DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
  DEFAULT_SQLITE_WAL_AUTOCHECKPOINT,
  MAX_SQLITE_WAL_AUTOCHECKPOINT,
  SqliteRealmStorage,
  openNodeSqliteDatabase,
  runImmediateTransaction,
  type SqliteAuditMirrorEntry,
  type SqliteIntegrityCheckResult,
  type SqliteRealmStorageInitResult,
  type SqliteRealmStorageOptions,
} from './storage/sqlite-storage.ts'
export {
  CURRENT_SQLITE_SCHEMA_VERSION,
  MIGRATION_V001_NAME,
  MIGRATION_V001_SQL,
  MIGRATION_V001_VERSION,
  SQLITE_MIGRATIONS,
  applyMigrationV001,
  getSqliteUserVersion,
  runSqliteMigrations,
  type RunSqliteMigrationsResult,
  type SqliteMigration,
} from './storage/migrations/index.ts'
export {
  ALL_STORAGE_MIGRATION_TABLES,
  migrateFileToSqlite,
  type MigrateStorageOptions,
  type StorageMigrationCounts,
  type StorageMigrationDirection,
  type StorageMigrationReport,
  type StorageMigrationTable,
} from './import/migrate-file-to-sqlite.ts'
export {
  RealmLogger,
  createRealmLogger,
  redactLogFields,
  type RealmLogEntry,
  type RealmLogLevel,
} from './logger.ts'
export {
  ConnectionTracker,
  TokenBucketRateLimiter,
  extractClientIp,
  normalizeIpAddress,
} from './rate-limit.ts'
export {
  SaveCoordinator,
  type EnqueueSaveInput,
  type FlushSavesResult,
  type SaveCoordinatorOptions,
  type SaveExecutionResult,
} from './save-coordinator.ts'
export { LIVE_SEED_LOOP_CLOCK_PROVIDER_113C } from './seed-loop-clock.ts'
export {
  RealmWorkerHost,
  TickLatencyTracker,
  createEmptyTickHistogram,
  mergeTickHistograms,
} from './game-worker.ts'
export {
  WorkerScheduler,
  type AssignedGameResult,
  type WorkerCrashEvent,
  type WorkerSchedulerHandlers,
  type WorkerSchedulerOptions,
} from './scheduler.ts'
export {
  GameManager,
  MAX_PENDING_INGAME_WHISPERS,
  type AdminForceCloseRoomOptions,
  type AdminForceCloseRoomResult,
  type AdminHoldAcquireResult,
  type AdminOnlinePlayerView,
  type AdminRoomDetail,
  type AdminRoomPlayerView,
  type AdminRoomSummary,
  type GamePresenceChangeEvent,
  type InGameWhisperEvent,
} from './game-manager.ts'
export { ChatWsServer, type ChatWsServerOptions } from './chat-ws.ts'
export { GameWsServer, type GameWsBackend, type GameWsServerOptions } from './game-ws.ts'
export {
  startRealmServer,
  type RealmBanDisconnectResult,
  type RealmBroadcastRequest,
  type RealmBroadcastResult,
  type RealmDrainStateSnapshot,
  type RealmServerHandle,
  type RealmServerServices,
  type RealmServerStatusSnapshot,
  type RealmSetDrainRequest,
  type RealmSetDrainResult,
  type RealmSetMotdOptions,
  type RealmSetMotdResult,
} from './server.ts'
export {
  TICK_HISTOGRAM_BOUNDS_MS,
  TICK_HISTOGRAM_LABELS,
  type MainToWorkerMessage,
  type TickLatencyHistogramSnapshot,
  type WorkerGameRuntimeInfo,
  type WorkerInGameWhisperEvent,
  type WorkerPlayerRuntimeInfo,
  type WorkerRealmCallbackPayload,
  type WorkerSojSoldEvent,
  type WorkerStatsSnapshot,
  type WorkerToMainMessage,
  type WorkerWorldEventSojNotifyResult,
  type WorkerWorldEventTriggerDcloneResult,
} from './worker-protocol.ts'
export {
  FileWorldEventStore,
  MAX_ADMIN_SOJ_DELTA,
  MAX_WORLD_EVENT_NEXT_THRESHOLD,
  MAX_WORLD_EVENT_SOJ_COUNT,
  WORLD_EVENTS_FILE_NAME,
  WORLD_EVENTS_SCHEMA_VERSION,
  WorldEventManager,
  getBucketKeysForScope,
  isValidBucketForScope,
  resolveWorldEventBucket,
  type AdminAdjustSojRequest,
  type AdminAdjustSojResult,
  type AdminTriggerDcloneBucketResult,
  type AdminTriggerDcloneRequest,
  type AdminTriggerDcloneResult,
  type AdminTriggerDcloneRoomResult,
  type InGameSojSaleInput,
  type InGameSojSaleResult,
  type WorldEventActiveRoom,
  type WorldEventBucketRecord,
  type WorldEventBucketSnapshot,
  type WorldEventBucketState,
  type WorldEventManagerOptions,
  type WorldEventNotifyBatchResult,
  type WorldEventRoomFlags,
  type WorldEventRoomGateway,
  type WorldEventRoomInfo,
  type WorldEventSingleRoomTriggerResult,
  type WorldEventStore,
  type WorldEventStoreReadResult,
  type WorldEventTriggerBatchResult,
  type WorldEventTriggerRoomOptions,
  type WorldEventsFileData,
  type WorldEventsStatusSnapshot,
} from './world-events.ts'
export {
  ADMIN_ID_RE,
  ADMIN_PERMISSIONS,
  ADMIN_PERMISSION_SET,
  ADMIN_ROLES,
  ADMIN_ROLE_PERMISSIONS,
  ADMIN_SCRYPT_KEY_BYTES,
  ADMIN_SCRYPT_SALT_BYTES,
  ADMIN_SECURITY_HEADERS,
  AdminAuditLog,
  AdminAuthBusyError,
  AdminAuthenticator,
  DEFAULT_ADMIN_ACTOR_HEADER,
  DEFAULT_ADMIN_HOST,
  DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE,
  DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_PRINCIPAL_PER_MINUTE,
  DEFAULT_ADMIN_MAX_JSON_BODY_BYTES,
  DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES,
  DEFAULT_ADMIN_PORT,
  DEFAULT_ADMIN_SCRYPT_PARAMS,
  DEFAULT_AUDIT_READ_LIMIT,
  DEFAULT_AUTH_CACHE_TTL_MS,
  LEGACY_ADMIN_PRINCIPAL_ID,
  MAX_ADMIN_ACCOUNTS,
  MAX_ADMIN_ACCOUNTS_FILE_BYTES,
  MAX_ADMIN_CREDENTIAL_LENGTH,
  MAX_ADMIN_DISPLAY_NAME_LENGTH,
  MAX_ADMIN_SCRYPT_MEM_BYTES,
  MAX_ADMIN_SCRYPT_WORK,
  MAX_ADMIN_SECRET_LENGTH,
  MAX_ADMIN_SECRET_SALT_BYTES,
  MAX_AUDIT_READ_LIMIT,
  MAX_AUTH_CACHE_ENTRIES,
  MAX_CONCURRENT_SCRYPT,
  MAX_QUEUED_SCRYPT,
  MIN_ADMIN_SECRET_LENGTH,
  MIN_ADMIN_SECRET_SALT_BYTES,
  PROMETHEUS_CONTENT_TYPE,
  RESERVED_ADMIN_IDS,
  createAdminRequestHandler,
  doesRoomControlRequireSandbox,
  doesRoomSnapshotRequireSandboxReset,
  extractCandidatePrincipalKey,
  formatPrometheusMetrics,
  getRequiredRoomControlCancelPermission,
  getRequiredRoomControlExecutePermission,
  getRequiredRoomControlResetPermission,
  hasAdminPermission,
  hasPermission,
  hashAdminSecret,
  hashAdminSecretSaltedSha256,
  hashAdminSecretScrypt,
  hashAdminTokenSha256,
  isAdminPermission,
  isAdminRole,
  isLoopbackAdminHost,
  loadAdminAccountsFileSync,
  resolveAdminRoutePolicy,
  resolveAdminServerConfig,
  resolveEffectivePermissions,
  sanitizeAuditParams,
  sanitizeAuditText,
  startAdminServer,
  validateAdminAccounts,
  validateAdminSecretHash,
  verifyAdminSecret,
  verifyAdminSecretHash,
  type AdminAccountConfigInput,
  type AdminAuditAppendInput,
  type AdminAuditEntry,
  type AdminAuditLogOptions,
  type AdminAuthRateLimitCheck,
  type AdminAuthRateLimitState,
  type AdminAuthenticateOptions,
  type AdminAuthenticatorOptions,
  type AdminPermission,
  type AdminPermissionSubject,
  type AdminRole,
  type AdminRoutePolicy,
  type AdminRouterDeps,
  type AdminScryptSecretHash,
  type AdminSecretHash,
  type AdminSecretScheme,
  type AdminServerConfig,
  type AdminServerConfigInput,
  type AdminServerHandle,
  type AdminSha256SaltedSecretHash,
  type AuthenticatedAdminPrincipal,
  type HashAdminSecretOptions,
  type HashAdminSecretScryptOptions,
  type HashAdminSecretSha256Options,
  type LoadAdminAccountsFileResult,
  type PrometheusExtraMetrics,
  type ResolvedAdminAccount,
  type ResolvedEffectivePermissions,
} from './admin/index.ts'

const BOOL_CLI_FLAGS = new Set<string>([
  'dev-no-tls',
  'allow-insecure-non-local-http',
  'allow-insecure-non-local-rpc',
  'cluster-allow-insecure-non-local-rpc',
  'trust-proxy',
  'enable-bnet-events',
  'allow-non-localhost-admin',
])

const VALUE_CLI_FLAGS = new Set<string>([
  'config',
  'role',
  'storage',
  'sqlite-path',
  'sqlite-busy-timeout-ms',
  'sqlite-wal-autocheckpoint',
  'cluster-host',
  'cluster-port',
  'cluster-secret',
  'cluster-tls-cert',
  'cluster-tls-key',
  'cluster-tls-ca',
  'node-id',
  'node-region',
  'control-url',
  'expected-drlg-hash',
  'node-max-games',
  'heartbeat-interval-ms',
  'heartbeat-timeout-ms',
  'lease-ttl-ms',
  'lease-renew-interval-ms',
  'lease-safety-margin-ms',
  'pending-save-dump-dir',
  'host',
  'port',
  'data-dir',
  'drlg-dir',
  'tls-cert',
  'tls-key',
  'tls-ca',
  'cors-origin',
  'trusted-proxy-hops',
  'log-level',
  'worker-mode',
  'max-games-per-worker',
  'max-workers',
  'session-resume-grace-ms',
  'max-resume-buffer-frames',
  'max-resume-buffer-bytes',
  'world-event-scope',
  'soj-threshold-min',
  'soj-threshold-max',
  'motd',
  'max-friends',
  'max-squelched',
  'admin-host',
  'admin-port',
  'admin-token',
  'admin-accounts-file',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseBoolOpt(raw: string | undefined, label: string, allowEmptyUndefined = true): boolean | undefined {
  if (raw === undefined) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower.length === 0 && allowEmptyUndefined) return undefined
  if (lower === '1' || lower === 'true' || lower === 'yes') return true
  if (lower === '0' || lower === 'false' || lower === 'no') return false
  throw new RangeError(`Expected boolean (true/false/1/0/yes/no) for ${label}, got "${raw}"`)
}

function parseIntOpt(raw: string, label: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new RangeError(`Expected non-negative integer for ${label}, got "${raw}"`)
  }
  return Number.parseInt(raw.trim(), 10)
}

function requireNonFalseFileTls(fileTls: RealmTlsConfig | undefined): Exclude<RealmTlsConfig, false> {
  if (fileTls !== undefined && fileTls !== false) {
    return fileTls
  }
  throw new Error(
    'TLS configuration is required (supply --tls-cert & --tls-key, config.tls, or explicit --dev-no-tls for local dev)',
  )
}

function firstNonEmptyEnv(...values: readonly (string | undefined)[]): string | undefined {
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (v !== undefined && v !== '') return v
  }
  return undefined
}

/** Parses CLI flags, env vars, and optional JSON config file with strict `file < env < CLI` precedence (I10). */
export function loadRealmServerConfigFromCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): RealmServerConfigInput {
  let configPath = env.REALM_SERVER_CONFIG
  const cliArgs = new Map<string, string>()
  const cliBools = new Map<string, boolean>()
  const cliCorsOrigins: string[] = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--') break
    if (!arg.startsWith('--')) {
      throw new RangeError(`Unexpected positional argument "${arg}"`)
    }
    const eq = arg.indexOf('=')
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2)
    let val = eq >= 0 ? arg.slice(eq + 1) : undefined

    if (BOOL_CLI_FLAGS.has(key)) {
      if (val === undefined) {
        const next = argv[i + 1]
        if (next !== undefined && !next.startsWith('--')) {
          const lowerNext = next.trim().toLowerCase()
          if (
            lowerNext === 'true' ||
            lowerNext === 'false' ||
            lowerNext === '1' ||
            lowerNext === '0' ||
            lowerNext === 'yes' ||
            lowerNext === 'no'
          ) {
            val = next
            i++
          }
        }
      }
      const parsed = val === undefined ? true : parseBoolOpt(val, `--${key}`, false)!
      const canonicalKey =
        key === 'cluster-allow-insecure-non-local-rpc' ? 'allow-insecure-non-local-rpc' : key
      cliBools.set(canonicalKey, parsed)
      continue
    }

    if (VALUE_CLI_FLAGS.has(key)) {
      if (val === undefined) {
        const next = argv[i + 1]
        if (next === undefined || next.startsWith('--')) {
          throw new RangeError(`Missing value for CLI flag --${key}`)
        }
        val = next
        i++
      }
      if (key === 'config') {
        configPath = val
      } else if (key === 'cors-origin') {
        for (const part of val.split(',')) {
          const trimmed = part.trim()
          if (trimmed.length > 0) cliCorsOrigins.push(trimmed)
        }
      } else {
        cliArgs.set(key, val)
      }
      continue
    }

    throw new RangeError(`Unknown CLI flag "--${key}"`)
  }

  let fileCfg: Partial<RealmServerConfigInput> = {}
  if (typeof configPath === 'string' && configPath.trim().length > 0) {
    const raw = readFileSync(resolve(configPath.trim()), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainObject(parsed)) {
      throw new TypeError('Realm server config file must contain a JSON object')
    }
    fileCfg = parsed as Partial<RealmServerConfigInput>
  }

  const role = (cliArgs.get('role') ?? env.REALM_SERVER_ROLE ?? fileCfg.role) as
    | RealmServerRole
    | undefined
  const storage = (cliArgs.get('storage') ?? env.REALM_SERVER_STORAGE ?? fileCfg.storage) as
    | RealmStorageBackend
    | undefined
  const sqlitePath =
    cliArgs.get('sqlite-path') ??
    firstNonEmptyEnv(env.REALM_SERVER_SQLITE_PATH, env.REALM_SQLITE_PATH) ??
    fileCfg.sqlitePath
  const sqliteBusyTimeoutMsStr =
    cliArgs.get('sqlite-busy-timeout-ms') ??
    firstNonEmptyEnv(env.REALM_SERVER_SQLITE_BUSY_TIMEOUT_MS, env.REALM_SQLITE_BUSY_TIMEOUT_MS)
  const sqliteWalAutocheckpointStr =
    cliArgs.get('sqlite-wal-autocheckpoint') ??
    firstNonEmptyEnv(env.REALM_SERVER_SQLITE_WAL_AUTOCHECKPOINT, env.REALM_SQLITE_WAL_AUTOCHECKPOINT)

  const host = cliArgs.get('host') ?? env.REALM_SERVER_HOST ?? fileCfg.host
  const portStr = cliArgs.get('port') ?? env.REALM_SERVER_PORT
  const port = portStr !== undefined ? parseIntOpt(portStr, 'port') : fileCfg.port
  const explicitDataDir = cliArgs.get('data-dir') ?? env.REALM_SERVER_DATA_DIR ?? fileCfg.dataDir
  const dataDir = role === 'game-node' ? explicitDataDir : (explicitDataDir ?? './realm-data')
  const drlgBundleDir =
    cliArgs.get('drlg-dir') ?? env.REALM_SERVER_DRLG_DIR ?? fileCfg.drlgBundleDir

  // Strict `file < env < CLI` precedence for TLS (explicit CLI `--tls-cert`/`--tls-key` or
  // `--dev-no-tls=false` overrides `REALM_SERVER_DEV_NO_TLS=true` and `fileCfg.tls: false`).
  const cliDevNoTls = cliBools.get('dev-no-tls')
  const envDevNoTls = parseBoolOpt(env.REALM_SERVER_DEV_NO_TLS, 'REALM_SERVER_DEV_NO_TLS')
  const cliCert = cliArgs.get('tls-cert')
  const cliKey = cliArgs.get('tls-key')
  const envCert = env.REALM_SERVER_TLS_CERT
  const envKey = env.REALM_SERVER_TLS_KEY
  const tlsCa = cliArgs.get('tls-ca') ?? env.REALM_SERVER_TLS_CA
  const hasCliTls = cliCert !== undefined || cliKey !== undefined
  const hasEnvTls = envCert !== undefined || envKey !== undefined

  let tls: RealmTlsConfig
  if (cliDevNoTls === true && hasCliTls) {
    throw new RangeError('Cannot combine --dev-no-tls=true with --tls-cert/--tls-key')
  } else if (cliDevNoTls === true) {
    tls = false
  } else if (hasCliTls) {
    tls = {
      certPath: cliCert ?? envCert ?? '',
      keyPath: cliKey ?? envKey ?? '',
      ...(tlsCa !== undefined ? { caPath: tlsCa } : {}),
    }
  } else if (cliDevNoTls === false) {
    if (hasEnvTls) {
      tls = {
        certPath: envCert ?? '',
        keyPath: envKey ?? '',
        ...(tlsCa !== undefined ? { caPath: tlsCa } : {}),
      }
    } else {
      tls = requireNonFalseFileTls(fileCfg.tls)
    }
  } else if (envDevNoTls === true) {
    tls = false
  } else if (hasEnvTls) {
    tls = {
      certPath: envCert ?? '',
      keyPath: envKey ?? '',
      ...(tlsCa !== undefined ? { caPath: tlsCa } : {}),
    }
  } else if (envDevNoTls === false) {
    tls = requireNonFalseFileTls(fileCfg.tls)
  } else if (fileCfg.tls !== undefined) {
    tls = fileCfg.tls
  } else {
    throw new Error(
      'TLS configuration is required (supply --tls-cert & --tls-key, config.tls, or explicit --dev-no-tls for local dev)',
    )
  }

  let corsAllowedOrigins = fileCfg.corsAllowedOrigins
  if (typeof env.REALM_SERVER_CORS_ORIGINS === 'string' && env.REALM_SERVER_CORS_ORIGINS.trim().length > 0) {
    corsAllowedOrigins = env.REALM_SERVER_CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  }
  if (cliCorsOrigins.length > 0) {
    corsAllowedOrigins = cliCorsOrigins
  }

  const allowInsecureNonLocalHttp =
    cliBools.get('allow-insecure-non-local-http') ??
    parseBoolOpt(
      env.REALM_SERVER_ALLOW_INSECURE_NON_LOCAL_HTTP,
      'REALM_SERVER_ALLOW_INSECURE_NON_LOCAL_HTTP',
    ) ??
    fileCfg.allowInsecureNonLocalHttp ??
    false

  const trustProxy =
    cliBools.get('trust-proxy') ??
    parseBoolOpt(env.REALM_SERVER_TRUST_PROXY, 'REALM_SERVER_TRUST_PROXY') ??
    fileCfg.trustProxy ??
    false

  const trustedProxyHopsStr =
    cliArgs.get('trusted-proxy-hops') ?? env.REALM_SERVER_TRUSTED_PROXY_HOPS

  const enableBattleNetEvents =
    cliBools.get('enable-bnet-events') ??
    parseBoolOpt(env.REALM_SERVER_ENABLE_BNET_EVENTS, 'REALM_SERVER_ENABLE_BNET_EVENTS') ??
    fileCfg.enableBattleNetEvents ??
    false

  if (fileCfg.worldEvents !== undefined && !isPlainObject(fileCfg.worldEvents)) {
    throw new TypeError('Invalid config.worldEvents: expected plain object')
  }
  const worldEventScope =
    cliArgs.get('world-event-scope') ?? env.REALM_SERVER_WORLD_EVENT_SCOPE
  const sojThresholdMinStr =
    cliArgs.get('soj-threshold-min') ?? env.REALM_SERVER_SOJ_THRESHOLD_MIN
  const sojThresholdMaxStr =
    cliArgs.get('soj-threshold-max') ?? env.REALM_SERVER_SOJ_THRESHOLD_MAX
  const worldEvents: RealmWorldEventsConfigInput | undefined =
    worldEventScope !== undefined ||
    sojThresholdMinStr !== undefined ||
    sojThresholdMaxStr !== undefined ||
    fileCfg.worldEvents !== undefined
      ? {
          ...fileCfg.worldEvents,
          ...(worldEventScope !== undefined
            ? { scope: worldEventScope as RealmWorldEventScope }
            : {}),
          ...(sojThresholdMinStr !== undefined
            ? { sojThresholdMin: parseIntOpt(sojThresholdMinStr, 'soj-threshold-min') }
            : {}),
          ...(sojThresholdMaxStr !== undefined
            ? { sojThresholdMax: parseIntOpt(sojThresholdMaxStr, 'soj-threshold-max') }
            : {}),
        }
      : undefined

  const logLevel = (cliArgs.get('log-level') ?? env.REALM_SERVER_LOG_LEVEL ?? fileCfg.logLevel) as
    | RealmLogLevel
    | undefined
  const workerMode = (cliArgs.get('worker-mode') ??
    env.REALM_SERVER_WORKER_MODE ??
    fileCfg.workerMode) as RealmWorkerMode | undefined
  const maxGamesPerWorkerStr =
    cliArgs.get('max-games-per-worker') ?? env.REALM_SERVER_MAX_GAMES_PER_WORKER
  const maxWorkersStr = cliArgs.get('max-workers') ?? env.REALM_SERVER_MAX_WORKERS
  const motd = cliArgs.get('motd') ?? env.REALM_SERVER_MOTD ?? fileCfg.motd
  const maxFriendsStr = cliArgs.get('max-friends') ?? env.REALM_SERVER_MAX_FRIENDS
  const maxSquelchedStr = cliArgs.get('max-squelched') ?? env.REALM_SERVER_MAX_SQUELCHED

  const sessionResumeGraceMsStr =
    cliArgs.get('session-resume-grace-ms') ?? env.REALM_SERVER_SESSION_RESUME_GRACE_MS
  const maxResumeBufferFramesStr =
    cliArgs.get('max-resume-buffer-frames') ?? env.REALM_SERVER_MAX_RESUME_BUFFER_FRAMES
  const maxResumeBufferBytesStr =
    cliArgs.get('max-resume-buffer-bytes') ?? env.REALM_SERVER_MAX_RESUME_BUFFER_BYTES
  const resumeLimitOverrides: {
    sessionResumeGraceMs?: number
    maxResumeBufferFrames?: number
    maxResumeBufferBytes?: number
  } = {}
  if (sessionResumeGraceMsStr !== undefined) {
    resumeLimitOverrides.sessionResumeGraceMs = parseIntOpt(
      sessionResumeGraceMsStr,
      'session-resume-grace-ms',
    )
  }
  if (maxResumeBufferFramesStr !== undefined) {
    resumeLimitOverrides.maxResumeBufferFrames = parseIntOpt(
      maxResumeBufferFramesStr,
      'max-resume-buffer-frames',
    )
  }
  if (maxResumeBufferBytesStr !== undefined) {
    resumeLimitOverrides.maxResumeBufferBytes = parseIntOpt(
      maxResumeBufferBytesStr,
      'max-resume-buffer-bytes',
    )
  }
  const hasResumeLimitOverrides = Object.keys(resumeLimitOverrides).length > 0

  if (fileCfg.admin !== undefined && !isPlainObject(fileCfg.admin)) {
    throw new TypeError('Invalid config.admin: expected plain object')
  }
  const fileAdmin = fileCfg.admin as AdminServerConfigInput | undefined
  const adminHost = cliArgs.get('admin-host') ?? env.REALM_ADMIN_HOST ?? fileAdmin?.host
  const adminPortStr = cliArgs.get('admin-port') ?? env.REALM_ADMIN_PORT
  const adminPort =
    adminPortStr !== undefined ? parseIntOpt(adminPortStr, 'admin-port') : fileAdmin?.port
  const adminToken = cliArgs.get('admin-token') ?? env.REALM_ADMIN_TOKEN ?? fileAdmin?.token
  const cliAccountsFile = cliArgs.get('admin-accounts-file')
  const envAccountsFile = env.REALM_ADMIN_ACCOUNTS_FILE
  const hasCliOrEnvAccountsFile = cliAccountsFile !== undefined || envAccountsFile !== undefined
  const adminAccountsFile = cliAccountsFile ?? envAccountsFile ?? fileAdmin?.accountsFile
  const cliAllowNonLocalAdmin = cliBools.get('allow-non-localhost-admin')
  const envAllowNonLocalAdmin = parseBoolOpt(
    env.REALM_ADMIN_ALLOW_NON_LOCALHOST,
    'REALM_ADMIN_ALLOW_NON_LOCALHOST',
  )
  const allowNonLocalhostAdmin =
    cliAllowNonLocalAdmin ?? envAllowNonLocalAdmin ?? fileAdmin?.allowNonLocalhostAdmin ?? false
  // Strict file < env < CLI: only explicit `true` (not `=false`) activates admin when no other admin flag is supplied.
  const hasAdminCliOrEnv =
    cliArgs.has('admin-host') ||
    cliArgs.has('admin-port') ||
    cliArgs.has('admin-token') ||
    cliArgs.has('admin-accounts-file') ||
    (cliAllowNonLocalAdmin ?? envAllowNonLocalAdmin) === true ||
    env.REALM_ADMIN_HOST !== undefined ||
    env.REALM_ADMIN_PORT !== undefined ||
    env.REALM_ADMIN_TOKEN !== undefined ||
    env.REALM_ADMIN_ACCOUNTS_FILE !== undefined

  let adminConfig: AdminServerConfigInput | undefined
  if (hasAdminCliOrEnv || (fileAdmin !== undefined && fileAdmin.enabled !== false)) {
    const baseAdmin: Record<string, unknown> = fileAdmin !== undefined ? { ...fileAdmin } : {}
    // CLI/env `admin-accounts-file` cleanly overrides inline `fileCfg.admin.accounts`.
    if (hasCliOrEnvAccountsFile) {
      delete baseAdmin.accounts
    }
    delete baseAdmin.token
    delete baseAdmin.accountsFile
    adminConfig = {
      ...(baseAdmin as AdminServerConfigInput),
      enabled: true,
      ...(adminHost !== undefined ? { host: adminHost } : {}),
      ...(adminPort !== undefined ? { port: adminPort } : {}),
      allowNonLocalhostAdmin,
      ...(adminToken !== undefined ? { token: adminToken } : {}),
      ...(adminAccountsFile !== undefined ? { accountsFile: adminAccountsFile } : {}),
    }
  } else {
    adminConfig = fileAdmin
  }

  if (fileCfg.cluster !== undefined && !isPlainObject(fileCfg.cluster)) {
    throw new TypeError('Invalid config.cluster: expected plain object')
  }
  const fileCluster = fileCfg.cluster as RealmClusterConfigInput | undefined
  const clusterHost = cliArgs.get('cluster-host') ?? env.REALM_CLUSTER_HOST
  const clusterPortStr = cliArgs.get('cluster-port') ?? env.REALM_CLUSTER_PORT
  const clusterSecret = cliArgs.get('cluster-secret') ?? env.REALM_CLUSTER_SECRET
  const clusterTlsCert = cliArgs.get('cluster-tls-cert') ?? env.REALM_CLUSTER_TLS_CERT
  const clusterTlsKey = cliArgs.get('cluster-tls-key') ?? env.REALM_CLUSTER_TLS_KEY
  const clusterTlsCa = cliArgs.get('cluster-tls-ca') ?? env.REALM_CLUSTER_TLS_CA
  const cliAllowInsecureRpc = cliBools.get('allow-insecure-non-local-rpc')
  const envAllowInsecureRpc = parseBoolOpt(
    firstNonEmptyEnv(
      env.REALM_ALLOW_INSECURE_NON_LOCAL_RPC,
      env.REALM_CLUSTER_ALLOW_INSECURE_NON_LOCAL_RPC,
    ),
    'REALM_ALLOW_INSECURE_NON_LOCAL_RPC',
  )
  const clusterAllowInsecureNonLocalRpc = cliAllowInsecureRpc ?? envAllowInsecureRpc
  const nodeId = cliArgs.get('node-id') ?? env.REALM_NODE_ID
  const nodeRegion = cliArgs.get('node-region') ?? env.REALM_NODE_REGION
  const controlUrl = cliArgs.get('control-url') ?? env.REALM_CONTROL_URL
  const expectedDrlgHash = cliArgs.get('expected-drlg-hash') ?? env.REALM_EXPECTED_DRLG_HASH
  const nodeMaxGamesStr = cliArgs.get('node-max-games') ?? env.REALM_NODE_MAX_GAMES
  const heartbeatIntervalMsStr =
    cliArgs.get('heartbeat-interval-ms') ?? env.REALM_CLUSTER_HEARTBEAT_INTERVAL_MS
  const heartbeatTimeoutMsStr =
    cliArgs.get('heartbeat-timeout-ms') ?? env.REALM_CLUSTER_HEARTBEAT_TIMEOUT_MS
  const leaseTtlMsStr = cliArgs.get('lease-ttl-ms') ?? env.REALM_CLUSTER_LEASE_TTL_MS
  const leaseRenewIntervalMsStr =
    cliArgs.get('lease-renew-interval-ms') ?? env.REALM_CLUSTER_LEASE_RENEW_INTERVAL_MS
  const leaseSafetyMarginMsStr =
    cliArgs.get('lease-safety-margin-ms') ?? env.REALM_CLUSTER_LEASE_SAFETY_MARGIN_MS
  const pendingSaveDumpDir =
    cliArgs.get('pending-save-dump-dir') ?? env.REALM_CLUSTER_PENDING_SAVE_DUMP_DIR

  const hasClusterCliOrEnv =
    clusterHost !== undefined ||
    clusterPortStr !== undefined ||
    clusterSecret !== undefined ||
    clusterTlsCert !== undefined ||
    clusterTlsKey !== undefined ||
    clusterTlsCa !== undefined ||
    clusterAllowInsecureNonLocalRpc !== undefined ||
    nodeId !== undefined ||
    nodeRegion !== undefined ||
    controlUrl !== undefined ||
    expectedDrlgHash !== undefined ||
    nodeMaxGamesStr !== undefined ||
    heartbeatIntervalMsStr !== undefined ||
    heartbeatTimeoutMsStr !== undefined ||
    leaseTtlMsStr !== undefined ||
    leaseRenewIntervalMsStr !== undefined ||
    leaseSafetyMarginMsStr !== undefined ||
    pendingSaveDumpDir !== undefined

  let clusterConfig: RealmClusterConfigInput | undefined
  if (hasClusterCliOrEnv || fileCluster !== undefined) {
    if (fileCluster?.clientTls !== undefined && !isPlainObject(fileCluster.clientTls)) {
      throw new TypeError('Invalid config.cluster.clientTls: expected plain object')
    }
    let clusterTlsOverride: RealmTlsConfig | undefined
    let clusterClientTlsOverride: RealmClusterClientTlsConfig | undefined
    if (role === 'game-node') {
      if (
        clusterTlsCa !== undefined ||
        clusterTlsCert !== undefined ||
        clusterTlsKey !== undefined
      ) {
        clusterClientTlsOverride = {
          ...(fileCluster?.clientTls ?? {}),
          ...(clusterTlsCa !== undefined ? { caPath: clusterTlsCa } : {}),
          ...(clusterTlsCert !== undefined ? { certPath: clusterTlsCert } : {}),
          ...(clusterTlsKey !== undefined ? { keyPath: clusterTlsKey } : {}),
        }
      }
    } else if (
      clusterTlsCert !== undefined ||
      clusterTlsKey !== undefined ||
      clusterTlsCa !== undefined
    ) {
      const fileTls = fileCluster?.tls
      const isFilePathTls =
        isPlainObject(fileTls) && ('certPath' in fileTls || 'keyPath' in fileTls)
      if (clusterTlsCert === undefined && clusterTlsKey === undefined) {
        if (!isFilePathTls) {
          throw new RangeError(
            'Cannot specify --cluster-tls-ca / REALM_CLUSTER_TLS_CA without cluster TLS certPath/keyPath',
          )
        }
        clusterTlsOverride = {
          ...(fileTls as unknown as RealmTlsPathConfig),
          caPath: clusterTlsCa!,
        }
      } else if (isFilePathTls) {
        const basePathTls = fileTls as unknown as Partial<RealmTlsPathConfig>
        const mergedCa = clusterTlsCa ?? basePathTls.caPath
        clusterTlsOverride = {
          certPath: clusterTlsCert ?? basePathTls.certPath ?? '',
          keyPath: clusterTlsKey ?? basePathTls.keyPath ?? '',
          ...(mergedCa !== undefined ? { caPath: mergedCa } : {}),
        }
      } else {
        clusterTlsOverride = {
          certPath: clusterTlsCert ?? '',
          keyPath: clusterTlsKey ?? '',
          ...(clusterTlsCa !== undefined ? { caPath: clusterTlsCa } : {}),
        }
      }
    }

    clusterConfig = {
      ...(fileCluster ?? {}),
      ...(clusterHost !== undefined ? { host: clusterHost } : {}),
      ...(clusterPortStr !== undefined
        ? { port: parseIntOpt(clusterPortStr, 'cluster-port') }
        : {}),
      ...(clusterTlsOverride !== undefined ? { tls: clusterTlsOverride } : {}),
      ...(clusterClientTlsOverride !== undefined ? { clientTls: clusterClientTlsOverride } : {}),
      ...(clusterAllowInsecureNonLocalRpc !== undefined
        ? { allowInsecureNonLocalRpc: clusterAllowInsecureNonLocalRpc }
        : {}),
      ...(clusterSecret !== undefined ? { secret: clusterSecret } : {}),
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(nodeRegion !== undefined ? { region: nodeRegion } : {}),
      ...(controlUrl !== undefined ? { controlUrl } : {}),
      ...(expectedDrlgHash !== undefined ? { expectedDrlgHash } : {}),
      ...(nodeMaxGamesStr !== undefined
        ? { maxGames: parseIntOpt(nodeMaxGamesStr, 'node-max-games') }
        : {}),
      ...(heartbeatIntervalMsStr !== undefined
        ? { heartbeatIntervalMs: parseIntOpt(heartbeatIntervalMsStr, 'heartbeat-interval-ms') }
        : {}),
      ...(heartbeatTimeoutMsStr !== undefined
        ? { heartbeatTimeoutMs: parseIntOpt(heartbeatTimeoutMsStr, 'heartbeat-timeout-ms') }
        : {}),
      ...(leaseTtlMsStr !== undefined
        ? { leaseTtlMs: parseIntOpt(leaseTtlMsStr, 'lease-ttl-ms') }
        : {}),
      ...(leaseRenewIntervalMsStr !== undefined
        ? { leaseRenewIntervalMs: parseIntOpt(leaseRenewIntervalMsStr, 'lease-renew-interval-ms') }
        : {}),
      ...(leaseSafetyMarginMsStr !== undefined
        ? { leaseSafetyMarginMs: parseIntOpt(leaseSafetyMarginMsStr, 'lease-safety-margin-ms') }
        : {}),
      ...(pendingSaveDumpDir !== undefined ? { pendingSaveDumpDir } : {}),
    }
  }

  return {
    ...fileCfg,
    ...(role !== undefined ? { role } : {}),
    ...(storage !== undefined ? { storage } : {}),
    ...(sqlitePath !== undefined ? { sqlitePath } : {}),
    ...(sqliteBusyTimeoutMsStr !== undefined
      ? { sqliteBusyTimeoutMs: parseIntOpt(sqliteBusyTimeoutMsStr, 'sqlite-busy-timeout-ms') }
      : {}),
    ...(sqliteWalAutocheckpointStr !== undefined
      ? {
          sqliteWalAutocheckpoint: parseIntOpt(
            sqliteWalAutocheckpointStr,
            'sqlite-wal-autocheckpoint',
          ),
        }
      : {}),
    ...(clusterConfig !== undefined ? { cluster: clusterConfig } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    tls,
    allowInsecureNonLocalHttp,
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(drlgBundleDir !== undefined ? { drlgBundleDir } : {}),
    ...(corsAllowedOrigins !== undefined ? { corsAllowedOrigins } : {}),
    trustProxy,
    ...(trustedProxyHopsStr !== undefined
      ? { trustedProxyHops: parseIntOpt(trustedProxyHopsStr, 'trusted-proxy-hops') }
      : {}),
    enableBattleNetEvents,
    ...(worldEvents !== undefined ? { worldEvents } : {}),
    ...(logLevel !== undefined ? { logLevel } : {}),
    ...(workerMode !== undefined ? { workerMode } : {}),
    ...(maxGamesPerWorkerStr !== undefined
      ? { maxGamesPerWorker: parseIntOpt(maxGamesPerWorkerStr, 'max-games-per-worker') }
      : {}),
    ...(maxWorkersStr !== undefined
      ? { maxWorkers: parseIntOpt(maxWorkersStr, 'max-workers') }
      : {}),
    ...(motd !== undefined ? { motd } : {}),
    ...(maxFriendsStr !== undefined
      ? { maxFriends: parseIntOpt(maxFriendsStr, 'max-friends') }
      : {}),
    ...(maxSquelchedStr !== undefined
      ? { maxSquelched: parseIntOpt(maxSquelchedStr, 'max-squelched') }
      : {}),
    ...(hasResumeLimitOverrides
      ? { limits: { ...fileCfg.limits, ...resumeLimitOverrides } }
      : {}),
    ...(adminConfig !== undefined ? { admin: adminConfig } : {}),
  }
}

async function runCliMain(): Promise<void> {
  const configInput = loadRealmServerConfigFromCli(process.argv.slice(2))
  const handle =
    configInput.role === 'game-node'
      ? await startGameNode(configInput)
      : await startRealmServer(configInput)

  let stopping = false
  const onSignal = (signal: string): void => {
    if (stopping) return
    stopping = true
    handle.logger.info('cli', `Received ${signal}; shutting down realm server`)
    void handle
      .close()
      .then(() => {
        process.exit(0)
      })
      .catch((err: unknown) => {
        handle.logger.error('cli', 'Error during graceful shutdown', {
          error: err instanceof Error ? err.message : String(err),
        })
        process.exit(1)
      })
  }

  process.on('SIGTERM', () => onSignal('SIGTERM'))
  process.on('SIGINT', () => onSignal('SIGINT'))
}

function safeRealpath(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  safeRealpath(process.argv[1]) === safeRealpath(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  void runCliMain().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(
      `${JSON.stringify({ level: 'error', ts: new Date().toISOString(), component: 'cli', msg: 'Failed to start realm server', error: message })}\n`,
    )
    process.exit(1)
  })
}
