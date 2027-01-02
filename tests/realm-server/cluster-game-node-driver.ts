/**
 * Real child-process Stateless Game Node launcher for Issue #2212 FI-3 (`SIGKILL` hard-crash
 * and new-`nodeBootId` reboot-reclaim integration tests).
 *
 * Spawned via `./node_modules/.bin/tsx tests/realm-server/cluster-game-node-driver.ts` with:
 *   --control-url=ws://127.0.0.1:<port>
 *   --node-id=<nodeId>
 *   --region=<region>
 *   --secret=<secret> (or REALM_CLUSTER_SECRET env var)
 *   [--worker-mode=inline|thread]
 *   [--drlg-dir=<path> | --synthetic]
 *   [--lease-ttl-ms=<ms>] [--lease-renew-interval-ms=<ms>] [--lease-safety-margin-ms=<ms>]
 *   [--heartbeat-interval-ms=<ms>] [--heartbeat-timeout-ms=<ms>] [--max-games=<n>]
 *
 * Prints a single JSON line prefixed with `CLUSTER_GAME_NODE_READY:` once bound and registered
 * with the Control Plane, then stays alive until `SIGTERM`/`SIGINT` (clean shutdown) or
 * `SIGKILL` (unclean process crash).
 *
 * Control Plane mode (Issue #2212 SPEC §4.4.1 / Fault Injection #5: abrupt Control Plane restart
 * with a live Game Node). With `--role=control` the same driver boots a real Control Plane on
 * SQLite so the test can `SIGKILL` it without any graceful drain:
 *   --role=control --data-dir=<dir> --sqlite-path=<file>
 *   --secret=<secret> (or REALM_CLUSTER_SECRET) --admin-token=<token> (or REALM_ADMIN_TOKEN)
 *   [--lease-ttl-ms=<ms>] [--lease-renew-interval-ms=<ms>] [--lease-safety-margin-ms=<ms>]
 *   [--heartbeat-interval-ms=<ms>] [--heartbeat-timeout-ms=<ms>]
 * It prints `CLUSTER_CONTROL_PLANE_READY:` followed by one JSON line with the bound ports.
 */

import { lstatSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  startGameNode,
  startRealmServer,
  type GameNodeHandle,
  type RealmWorkerMode,
} from '../../realm-server/index.ts'

export const CLUSTER_GAME_NODE_READY_PREFIX = 'CLUSTER_GAME_NODE_READY:'
export const CLUSTER_CONTROL_PLANE_READY_PREFIX = 'CLUSTER_CONTROL_PLANE_READY:'

/** JSON payload printed after `CLUSTER_CONTROL_PLANE_READY_PREFIX`. */
export interface ClusterControlPlaneReadyPayload {
  readonly pid: number
  readonly bootId: string
  readonly url: string
  readonly port: number
  readonly clusterUrl: string
  readonly clusterPort: number
  readonly adminUrl: string
}

/** Fast scrypt parameters for throwaway test accounts (never used outside tests). */
const TEST_SCRYPT_PARAMS = { N: 1024, r: 8, p: 1 } as const

function argValue(argv: readonly string[], flag: string): string | undefined {
  const prefix = `--${flag}=`
  const hit = argv.find((a) => a.startsWith(prefix))
  return hit !== undefined ? hit.slice(prefix.length) : undefined
}

async function mainControlPlane(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const dataDir = argValue(argv, 'data-dir') ?? ''
  const sqlitePath = argValue(argv, 'sqlite-path') ?? ''
  const secret = argValue(argv, 'secret') ?? env.REALM_CLUSTER_SECRET ?? ''
  const adminToken = argValue(argv, 'admin-token') ?? env.REALM_ADMIN_TOKEN ?? ''
  if (dataDir.length === 0 || sqlitePath.length === 0 || secret.length === 0 || adminToken.length === 0) {
    throw new Error(
      'Required arguments for --role=control: --data-dir, --sqlite-path, --secret / REALM_CLUSTER_SECRET, --admin-token / REALM_ADMIN_TOKEN',
    )
  }
  const intArg = (flag: string): number | undefined => parseIntOpt(argValue(argv, flag), `--${flag}`)
  const leaseTtlMs = intArg('lease-ttl-ms')
  const leaseRenewIntervalMs = intArg('lease-renew-interval-ms')
  const leaseSafetyMarginMs = intArg('lease-safety-margin-ms')
  const heartbeatIntervalMs = intArg('heartbeat-interval-ms')
  const heartbeatTimeoutMs = intArg('heartbeat-timeout-ms')

  const control = await startRealmServer({
    role: 'control',
    storage: 'sqlite',
    sqlitePath,
    dataDir,
    host: '127.0.0.1',
    port: 0,
    tls: false,
    drlgBundleDir: null,
    allowSyntheticWorldForTests: true,
    workerMode: 'inline',
    scryptParams: TEST_SCRYPT_PARAMS,
    logLevel: 'error',
    cluster: {
      host: '127.0.0.1',
      port: 0,
      tls: false,
      secret,
      ...(leaseTtlMs !== undefined ? { leaseTtlMs } : {}),
      ...(leaseRenewIntervalMs !== undefined ? { leaseRenewIntervalMs } : {}),
      ...(leaseSafetyMarginMs !== undefined ? { leaseSafetyMarginMs } : {}),
      ...(heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs } : {}),
      ...(heartbeatTimeoutMs !== undefined ? { heartbeatTimeoutMs } : {}),
    },
    admin: { enabled: true, host: '127.0.0.1', port: 0, token: adminToken },
  })

  // Deliberately no SIGTERM handler that drains: the test kills this process with SIGKILL.
  const hubUrl = new URL(control.controlHub!.url)
  const payload: ClusterControlPlaneReadyPayload = {
    pid: process.pid,
    bootId: control.bootId,
    url: control.url,
    port: Number(new URL(control.url).port),
    clusterUrl: control.controlHub!.url,
    clusterPort: Number(hubUrl.port),
    adminUrl: control.admin!.url,
  }
  process.stdout.write(`${CLUSTER_CONTROL_PLANE_READY_PREFIX}${JSON.stringify(payload)}\n`)
}

interface DriverArgs {
  readonly controlUrl: string
  readonly nodeId: string
  readonly region: string
  readonly secret: string
  readonly workerMode: RealmWorkerMode
  readonly drlgBundleDir: string | null
  readonly allowSyntheticWorldForTests: boolean
  readonly leaseTtlMs?: number | undefined
  readonly leaseRenewIntervalMs?: number | undefined
  readonly leaseSafetyMarginMs?: number | undefined
  readonly heartbeatIntervalMs?: number | undefined
  readonly heartbeatTimeoutMs?: number | undefined
  readonly maxGames?: number | undefined
}

function parseIntOpt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined
  const val = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new RangeError(`Invalid integer for ${flag}: "${raw}"`)
  }
  return val
}

function parseDriverArgs(argv: readonly string[], env: NodeJS.ProcessEnv): DriverArgs {
  let controlUrl = env.REALM_CONTROL_URL ?? ''
  let nodeId = env.REALM_NODE_ID ?? ''
  let region = env.REALM_NODE_REGION ?? 'default'
  let secret = env.REALM_CLUSTER_SECRET ?? ''
  let workerMode: RealmWorkerMode = 'inline'
  let drlgBundleDir: string | null = null
  let allowSyntheticWorldForTests = true
  let leaseTtlMs: number | undefined
  let leaseRenewIntervalMs: number | undefined
  let leaseSafetyMarginMs: number | undefined
  let heartbeatIntervalMs: number | undefined
  let heartbeatTimeoutMs: number | undefined
  let maxGames: number | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg.startsWith('--control-url=')) {
      controlUrl = arg.slice('--control-url='.length)
    } else if (arg.startsWith('--node-id=')) {
      nodeId = arg.slice('--node-id='.length)
    } else if (arg.startsWith('--region=')) {
      region = arg.slice('--region='.length)
    } else if (arg.startsWith('--secret=')) {
      secret = arg.slice('--secret='.length)
    } else if (arg.startsWith('--worker-mode=')) {
      const m = arg.slice('--worker-mode='.length)
      if (m !== 'inline' && m !== 'thread') {
        throw new RangeError(`Invalid --worker-mode="${m}"`)
      }
      workerMode = m
    } else if (arg.startsWith('--drlg-dir=')) {
      drlgBundleDir = arg.slice('--drlg-dir='.length)
      allowSyntheticWorldForTests = false
    } else if (arg === '--synthetic') {
      drlgBundleDir = null
      allowSyntheticWorldForTests = true
    } else if (arg.startsWith('--lease-ttl-ms=')) {
      leaseTtlMs = parseIntOpt(arg.slice('--lease-ttl-ms='.length), '--lease-ttl-ms')
    } else if (arg.startsWith('--lease-renew-interval-ms=')) {
      leaseRenewIntervalMs = parseIntOpt(
        arg.slice('--lease-renew-interval-ms='.length),
        '--lease-renew-interval-ms',
      )
    } else if (arg.startsWith('--lease-safety-margin-ms=')) {
      leaseSafetyMarginMs = parseIntOpt(
        arg.slice('--lease-safety-margin-ms='.length),
        '--lease-safety-margin-ms',
      )
    } else if (arg.startsWith('--heartbeat-interval-ms=')) {
      heartbeatIntervalMs = parseIntOpt(
        arg.slice('--heartbeat-interval-ms='.length),
        '--heartbeat-interval-ms',
      )
    } else if (arg.startsWith('--heartbeat-timeout-ms=')) {
      heartbeatTimeoutMs = parseIntOpt(
        arg.slice('--heartbeat-timeout-ms='.length),
        '--heartbeat-timeout-ms',
      )
    } else if (arg.startsWith('--max-games=')) {
      maxGames = parseIntOpt(arg.slice('--max-games='.length), '--max-games')
    }
  }

  if (controlUrl.length === 0 || nodeId.length === 0 || secret.length === 0) {
    throw new Error('Required arguments: --control-url, --node-id, and --secret / REALM_CLUSTER_SECRET')
  }

  return {
    controlUrl,
    nodeId,
    region,
    secret,
    workerMode,
    drlgBundleDir,
    allowSyntheticWorldForTests,
    ...(leaseTtlMs !== undefined ? { leaseTtlMs } : {}),
    ...(leaseRenewIntervalMs !== undefined ? { leaseRenewIntervalMs } : {}),
    ...(leaseSafetyMarginMs !== undefined ? { leaseSafetyMarginMs } : {}),
    ...(heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs } : {}),
    ...(heartbeatTimeoutMs !== undefined ? { heartbeatTimeoutMs } : {}),
    ...(maxGames !== undefined ? { maxGames } : {}),
  }
}

async function main(): Promise<void> {
  if (process.argv.slice(2).includes('--role=control')) {
    await mainControlPlane(process.argv.slice(2), process.env)
    return
  }
  const args = parseDriverArgs(process.argv.slice(2), process.env)
  const node: GameNodeHandle = await startGameNode({
    role: 'game-node',
    host: '127.0.0.1',
    port: 0,
    tls: false,
    drlgBundleDir: args.drlgBundleDir,
    allowSyntheticWorldForTests: args.allowSyntheticWorldForTests,
    workerMode: args.workerMode,
    maxWorkers: 1,
    maxGamesPerWorker: args.maxGames ?? 8,
    logLevel: 'error',
    cluster: {
      nodeId: args.nodeId,
      region: args.region,
      controlUrl: args.controlUrl,
      secret: args.secret,
      ...(args.maxGames !== undefined ? { maxGames: args.maxGames } : {}),
      ...(args.leaseTtlMs !== undefined ? { leaseTtlMs: args.leaseTtlMs } : {}),
      ...(args.leaseRenewIntervalMs !== undefined
        ? { leaseRenewIntervalMs: args.leaseRenewIntervalMs }
        : {}),
      ...(args.leaseSafetyMarginMs !== undefined
        ? { leaseSafetyMarginMs: args.leaseSafetyMarginMs }
        : {}),
      ...(args.heartbeatIntervalMs !== undefined
        ? { heartbeatIntervalMs: args.heartbeatIntervalMs }
        : {}),
      ...(args.heartbeatTimeoutMs !== undefined
        ? { heartbeatTimeoutMs: args.heartbeatTimeoutMs }
        : {}),
    },
  })

  const registered = await node.waitForRegistered(10_000)
  if (!registered) {
    const err = node.lastRegisterError
    await node.close().catch(() => {})
    throw new Error(
      `Game Node "${args.nodeId}" failed to register with Control Plane: ${err ? `${err.code}: ${err.message}` : 'timeout'}`,
    )
  }

  let closing = false
  const handleStop = (): void => {
    if (closing) return
    closing = true
    void node
      .close()
      .catch(() => {})
      .finally(() => {
        process.exit(0)
      })
  }
  process.on('SIGTERM', handleStop)
  process.on('SIGINT', handleStop)

  const payload = {
    pid: process.pid,
    nodeId: node.nodeId,
    nodeBootId: node.nodeBootId,
    region: node.region,
    host: node.host,
    port: node.port,
    url: node.url,
    wsBaseUrl: node.wsBaseUrl,
    wsGamePath: node.wsGamePath,
    drlgHash: node.drlgHash,
  }
  process.stdout.write(`${CLUSTER_GAME_NODE_READY_PREFIX}${JSON.stringify(payload)}\n`)
}

function isDirectEntrypoint(): boolean {
  if (typeof process === 'undefined' || !Array.isArray(process.argv)) return false
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry.length === 0) return false
  try {
    const resolvedEntry = lstatSync(entry).isSymbolicLink() ? realpathSync(entry) : resolve(entry)
    const selfPath = fileURLToPath(import.meta.url)
    return resolvedEntry === selfPath || realpathSync(resolvedEntry) === realpathSync(selfPath)
  } catch {
    return false
  }
}

if (isDirectEntrypoint()) {
  main().catch((err: unknown) => {
    const msg = err instanceof Error ? (err.stack ?? err.message) : String(err)
    process.stderr.write(`cluster-game-node-driver error: ${msg}\n`)
    process.exit(1)
  })
}
