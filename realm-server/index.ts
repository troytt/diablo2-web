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
 *      `REALM_SERVER_MAX_WORKERS`, `REALM_SERVER_WORKER_MODE`, `REALM_SERVER_ENABLE_BNET_EVENTS`)
 *   3. CLI flags (`--host=`, `--port=`, `--data-dir=`, `--drlg-dir=`, `--tls-cert=`, `--tls-key=`,
 *      `--tls-ca=`, `--dev-no-tls`, `--cors-origin=`, `--trust-proxy`, `--log-level=`,
 *      `--max-games-per-worker=`, `--max-workers=`, `--worker-mode=`, `--enable-bnet-events`)
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AdminServerConfigInput } from './admin/index.ts'
import type { RealmServerConfigInput, RealmTlsConfig, RealmWorkerMode } from './config.ts'
import type { RealmLogLevel } from './logger.ts'
import { startRealmServer } from './server.ts'

export {
  DEFAULT_DRLG_BUNDLE_DIR,
  DEFAULT_MAX_CONSECUTIVE_WORKER_CRASHES,
  DEFAULT_MAX_GAMES_PER_WORKER,
  DEFAULT_REALM_HOST,
  DEFAULT_REALM_LIMITS,
  DEFAULT_REALM_PORT,
  DEFAULT_WORKER_CRASH_MAX_RESPAWN_DELAY_MS,
  DEFAULT_WORKER_HEALTHY_RESET_MS,
  isLoopbackBindHost,
  resolveRealmServerConfig,
  type RealmLimitsConfig,
  type RealmRateBucketConfig,
  type RealmRateLimitConfig,
  type RealmServerConfig,
  type RealmServerConfigInput,
  type RealmTlsConfig,
  type RealmWorkerMode,
} from './config.ts'
export {
  MAX_DRLG_DECOMPRESSED_BYTES,
  loadSharedDrlgBundle,
  toDrlgBundleData,
  type SharedDrlgBundle,
} from './drlg-loader.ts'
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
  type AdminHoldAcquireResult,
  type AdminOnlinePlayerView,
  type AdminRoomDetail,
  type AdminRoomPlayerView,
  type AdminRoomSummary,
} from './game-manager.ts'
export { ChatWsServer } from './chat-ws.ts'
export { GameWsServer } from './game-ws.ts'
export {
  startRealmServer,
  type RealmBanDisconnectResult,
  type RealmBroadcastRequest,
  type RealmBroadcastResult,
  type RealmServerHandle,
  type RealmServerServices,
  type RealmServerStatusSnapshot,
} from './server.ts'
export {
  TICK_HISTOGRAM_BOUNDS_MS,
  TICK_HISTOGRAM_LABELS,
  type MainToWorkerMessage,
  type TickLatencyHistogramSnapshot,
  type WorkerGameRuntimeInfo,
  type WorkerPlayerRuntimeInfo,
  type WorkerRealmCallbackPayload,
  type WorkerStatsSnapshot,
  type WorkerToMainMessage,
} from './worker-protocol.ts'
export {
  ADMIN_SECURITY_HEADERS,
  AdminAuditLog,
  DEFAULT_ADMIN_ACTOR_HEADER,
  DEFAULT_ADMIN_HOST,
  DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE,
  DEFAULT_ADMIN_MAX_JSON_BODY_BYTES,
  DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES,
  DEFAULT_ADMIN_PORT,
  DEFAULT_AUDIT_READ_LIMIT,
  MAX_AUDIT_READ_LIMIT,
  createAdminRequestHandler,
  hashAdminTokenSha256,
  isLoopbackAdminHost,
  resolveAdminServerConfig,
  sanitizeAuditParams,
  sanitizeAuditText,
  startAdminServer,
  type AdminAuditAppendInput,
  type AdminAuditEntry,
  type AdminRouterDeps,
  type AdminServerConfig,
  type AdminServerConfigInput,
  type AdminServerHandle,
} from './admin/index.ts'

const BOOL_CLI_FLAGS = new Set<string>([
  'dev-no-tls',
  'allow-insecure-non-local-http',
  'trust-proxy',
  'enable-bnet-events',
  'allow-non-localhost-admin',
])

const VALUE_CLI_FLAGS = new Set<string>([
  'config',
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
  'admin-host',
  'admin-port',
  'admin-token',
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
      cliBools.set(key, parsed)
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

  const host = cliArgs.get('host') ?? env.REALM_SERVER_HOST ?? fileCfg.host
  const portStr = cliArgs.get('port') ?? env.REALM_SERVER_PORT
  const port = portStr !== undefined ? parseIntOpt(portStr, 'port') : fileCfg.port
  const dataDir =
    cliArgs.get('data-dir') ?? env.REALM_SERVER_DATA_DIR ?? fileCfg.dataDir ?? './realm-data'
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

  const logLevel = (cliArgs.get('log-level') ?? env.REALM_SERVER_LOG_LEVEL ?? fileCfg.logLevel) as
    | RealmLogLevel
    | undefined
  const workerMode = (cliArgs.get('worker-mode') ??
    env.REALM_SERVER_WORKER_MODE ??
    fileCfg.workerMode) as RealmWorkerMode | undefined
  const maxGamesPerWorkerStr =
    cliArgs.get('max-games-per-worker') ?? env.REALM_SERVER_MAX_GAMES_PER_WORKER
  const maxWorkersStr = cliArgs.get('max-workers') ?? env.REALM_SERVER_MAX_WORKERS

  const adminHost = cliArgs.get('admin-host') ?? env.REALM_ADMIN_HOST ?? fileCfg.admin?.host
  const adminPortStr = cliArgs.get('admin-port') ?? env.REALM_ADMIN_PORT
  const adminPort =
    adminPortStr !== undefined ? parseIntOpt(adminPortStr, 'admin-port') : fileCfg.admin?.port
  const adminToken = cliArgs.get('admin-token') ?? env.REALM_ADMIN_TOKEN ?? fileCfg.admin?.token
  const cliAllowNonLocalAdmin = cliBools.get('allow-non-localhost-admin')
  const envAllowNonLocalAdmin = parseBoolOpt(
    env.REALM_ADMIN_ALLOW_NON_LOCALHOST,
    'REALM_ADMIN_ALLOW_NON_LOCALHOST',
  )
  const allowNonLocalhostAdmin =
    cliAllowNonLocalAdmin ?? envAllowNonLocalAdmin ?? fileCfg.admin?.allowNonLocalhostAdmin ?? false
  // Strict file < env < CLI: only explicit `true` (not `=false`) activates admin when no other admin flag is supplied.
  const hasAdminCliOrEnv =
    cliArgs.has('admin-host') ||
    cliArgs.has('admin-port') ||
    cliArgs.has('admin-token') ||
    (cliAllowNonLocalAdmin ?? envAllowNonLocalAdmin) === true ||
    env.REALM_ADMIN_HOST !== undefined ||
    env.REALM_ADMIN_PORT !== undefined ||
    env.REALM_ADMIN_TOKEN !== undefined
  const adminConfig: AdminServerConfigInput | undefined =
    hasAdminCliOrEnv || (fileCfg.admin !== undefined && fileCfg.admin.enabled !== false)
      ? {
          ...fileCfg.admin,
          enabled: true,
          ...(adminHost !== undefined ? { host: adminHost } : {}),
          ...(adminPort !== undefined ? { port: adminPort } : {}),
          allowNonLocalhostAdmin,
          token: adminToken ?? '',
        }
      : fileCfg.admin

  return {
    ...fileCfg,
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    tls,
    allowInsecureNonLocalHttp,
    dataDir,
    ...(drlgBundleDir !== undefined ? { drlgBundleDir } : {}),
    ...(corsAllowedOrigins !== undefined ? { corsAllowedOrigins } : {}),
    trustProxy,
    ...(trustedProxyHopsStr !== undefined
      ? { trustedProxyHops: parseIntOpt(trustedProxyHopsStr, 'trusted-proxy-hops') }
      : {}),
    enableBattleNetEvents,
    ...(logLevel !== undefined ? { logLevel } : {}),
    ...(workerMode !== undefined ? { workerMode } : {}),
    ...(maxGamesPerWorkerStr !== undefined
      ? { maxGamesPerWorker: parseIntOpt(maxGamesPerWorkerStr, 'max-games-per-worker') }
      : {}),
    ...(maxWorkersStr !== undefined
      ? { maxWorkers: parseIntOpt(maxWorkersStr, 'max-workers') }
      : {}),
    ...(adminConfig !== undefined ? { admin: adminConfig } : {}),
  }
}

async function runCliMain(): Promise<void> {
  const configInput = loadRealmServerConfigFromCli(process.argv.slice(2))
  const handle = await startRealmServer(configInput)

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
