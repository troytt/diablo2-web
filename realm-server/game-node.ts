/**
 * Stateless Game Node daemon (`--role=game-node`, `realm-server/game-node.ts`,
 * SPEC_2212 §§4.3–4.5 & Audits C5, C6, I6, I7).
 *
 * Architecture & invariants:
 * - Zero disk persistence (no SQLite, no `.d2s` storage); loads the 5-Act DRLG bundle ONCE
 *   into a local `SharedArrayBuffer` shared across local `WorkerScheduler` shards.
 * - Exposes ONLY `/ws/game` and `/ws/game/<nodeId>` (plus `/healthz` & `/api/v1/health`),
 *   enforcing `ConnectionTracker` (per-IP & global caps), exact-match `corsAllowedOrigins`
 *   Origin checks (`403`), and `trustProxy`/`trustedProxyHops` real client IP extraction.
 * - Connects outbound to Control Plane via `ControlPlaneLink` using mutual HMAC-SHA256
 *   challenge-response auth and exponential-backoff reconnect.
 * - Syncs authoritative `enableBattleNetEvents` and `ladderSeasonStart` from `register_ok`
 *   onto the local `WorkerScheduler` (Audit I6).
 * - Preserves `#2200` Session Resume anti-DoS ordering via 1-arg `validate_resume_auth`,
 *   keeps `inGrace` clients inside `renew_leases` batches, refreshes client IP on resume,
 *   and immediately cancels grace on remote `kick_client` / `end_game`.
 * - Anchors monotonic local lease deadlines via `performance.now()` BEFORE sending
 *   `validate_join_hello` / `renew_leases` (immune to NTP clock skew & asymmetric RTT).
 * - Deduplicating `RemoteSaveQueue` (`saveSeq` dedup; awaited inside `end_game` before
 *   replying per Audit C6) + single-client kick on `STALE_EPOCH`/`ADMIN_HOLD` vs proactive
 *   `4010` active kick & isolated room shutdown when lease remaining `<= leaseSafetyMarginMs`
 *   (Audit I7).
 * - Exact ordered graceful shutdown: stop accepting new WS -> end local games & flush
 *   `RemoteSaveQueue` + `client_left_unlock` -> shutdown workers -> close `/ws/game` & HTTP
 *   -> close outbound Control Plane link LAST!
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import { join } from 'node:path'
import './hydrate-monstats.ts'
import type { Duplex } from 'node:stream'
import { WebSocket, type ClientOptions, type RawData } from 'ws'
import {
  uuidStringToBytes,
  type CharClassId,
  type RealmGameHelloC2s,
} from '../src/netproto/index.ts'
import {
  RealmDomainError,
  RoomControlError,
  canonicalRealmKey,
  decodeBytesBase64,
  encodeSafeStorageKey,
  getRoomControlSpec,
  type D2gsRealmCloseGameInfo113c,
  type RealmFileTime113c,
  type RealmSaveReason,
} from '../src/server-host/index.ts'
import {
  isLoopbackBindHost,
  resolveRealmServerConfig,
  type RealmClusterClientTlsConfig,
  type RealmClusterConfig,
  type RealmServerConfig,
  type RealmServerConfigInput,
  type RealmTlsPathConfig,
} from './config.ts'
import {
  computeDrlgBundleHash,
  loadSharedDrlgBundle,
  type SharedDrlgBundle,
} from './drlg-loader.ts'
import type { AcceptedGameWsHello, GameClientWsSink } from './game-manager.ts'
import { createEmptyTickHistogram, mergeTickHistograms } from './game-worker.ts'
import { GameWsServer, type GameWsBackend } from './game-ws.ts'
import { parseIncomingUrl } from './http-routes.ts'
import { RealmLogger } from './logger.ts'
import {
  CLUSTER_AUTH_TIMEOUT_MS,
  CLUSTER_CLOSE_AUTH_FAILED,
  CLUSTER_CLOSE_PROTOCOL_ERROR,
  CLUSTER_CLOSE_SHUTDOWN,
  CLUSTER_PROTOCOL_VERSION,
  HEX_64_RE,
  MAX_CLUSTER_AUTH_SKEW_MS,
  MAX_CLUSTER_FRAME_BYTES,
  computeNodeRegisterMac,
  deserializeClusterRpcError,
  encodeClusterMessage,
  parseClusterMessage,
  serializeClusterRpcError,
  verifyServerAckMac,
  type ClusterNodeRegisterMessage,
  type ClusterNodeStatsResponse,
  type ClusterRegisterOkMessage,
  type ClusterWireMessage,
  type ControlToNodeRpcMap,
  type ControlToNodeRpcMethod,
  type ControlToNodeRpcRequest,
  type ControlToNodeRpcResponse,
  type NodeToControlEventPayload,
  type NodeToControlRpcMap,
  type NodeToControlRpcMethod,
  type NodeToControlRpcRequest,
  type NodeToControlRpcResponse,
  type RemoteRenewLeaseItem,
  type RemoteSaveCharResponse,
} from './node-protocol.ts'
import { assertClusterTlsMaterial, readClusterTlsFile } from './node-protocol.ts'
import { ConnectionTracker, extractClientIp } from './rate-limit.ts'
import { WorkerScheduler, type WorkerCrashEvent } from './scheduler.ts'
import type {
  WorkerInGameWhisperEvent,
  WorkerRealmCallbackPayload,
  WorkerSojSoldEvent,
} from './worker-protocol.ts'

// ─── Public Handle Interface ─────────────────────────────────────────────────

export interface GameNodeRegisterError {
  readonly code: string
  readonly message: string
}

export interface GameNodeHandle {
  readonly config: RealmServerConfig
  readonly nodeId: string
  readonly nodeBootId: string
  readonly region: string
  readonly drlgHash: string
  readonly host: string
  readonly port: number
  readonly url: string
  readonly wsBaseUrl: string
  readonly wsGamePath: string
  readonly sharedDrlg: SharedDrlgBundle | null
  readonly logger: RealmLogger
  readonly gameWs: GameWsServer
  readonly isShuttingDown: boolean
  readonly isDraining: boolean
  readonly isConnected: boolean
  readonly lastRegisterError: GameNodeRegisterError | null
  readonly activeGameCount: number
  readonly activeClientCount: number
  getScheduler(): WorkerScheduler | null
  waitForRegistered(timeoutMs?: number): Promise<boolean>
  /** Test-only fault injection: crashes a local worker shard when `allowTestFaultInjection: true`. */
  forceCrashWorkerForTest(workerId: number, exitCode?: number): Promise<void>
  /** Test-only fault injection: force-drops the outbound Control Plane link when `allowTestFaultInjection: true`. */
  dropControlLinkForTest(): void
  /** Test-only fault injection: fails the next `WorkerScheduler` start when `allowTestFaultInjection: true`. */
  failNextSchedulerStartForTest(options?: {
    readonly delayMs?: number | undefined
    readonly message?: string | undefined
  }): void
  /** Read-only sizes of the node's per-client bookkeeping (diagnostics and leak checks). */
  getBookkeepingSnapshot(): GameNodeBookkeepingSnapshot
  close(): Promise<void>
}

/**
 * Sizes of the Game Node's in-memory per-client bookkeeping. Counts only: no character names,
 * lock tokens or save bytes. After every client of a node has left, been fenced or lost its
 * worker, all counters except `activeGames` return to zero.
 */
export interface GameNodeBookkeepingSnapshot {
  /** Last `clusterBootId` accepted in `register_ok`, or `null` before the first registration. */
  readonly clusterBootId: string | null
  readonly activeGames: number
  /** Games of a previous Control Plane boot still being torn down (not reported to the new boot). */
  readonly retiringGames: number
  /** Clients attached (or attaching) to a local worker, keyed by `gameId:clientId`. */
  readonly clients: number
  /** Same clients indexed by character name. */
  readonly clientsByChar: number
  /** Joins accepted by the Control Plane whose WebSocket has not attached yet. */
  readonly pendingAccepts: number
  /** Lease metadata entries (`lockToken` + `fencingEpoch` per character). */
  readonly leaseMeta: number
  /** Per-`(character, fencingEpoch)` `saveSeq` counters. */
  readonly saveSeqCounters: number
  /** `client_left_unlock` handoffs in flight. */
  readonly inFlightUnlocks: number
  /** `save_char` RPCs queued or in flight (including retry backoff). */
  readonly pendingSaves: number
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeClientKey(gameId: number, clientId: number): string {
  return `${gameId}:${clientId}`
}

function makeCharEpochKey(charKey: string, fencingEpoch: number): string {
  return `${charKey}:${fencingEpoch}`
}

function formatPublicHost(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '::' || host === '[::]') return '[::1]'
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`
  return host
}

function writeUpgradeRejection(socket: Duplex, statusLine: string): void {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  } catch {
    // ignore
  }
  socket.destroy()
}

function isTlsPathConfig(tls: Exclude<RealmServerConfig['tls'], false>): tls is RealmTlsPathConfig {
  return 'certPath' in tls
}

function createPublicServer(
  config: RealmServerConfig,
  requestHandler: (req: IncomingMessage, res: ServerResponse) => void,
): HttpServer | HttpsServer {
  if (config.tls === false) {
    return createHttpServer(requestHandler)
  }
  if (isTlsPathConfig(config.tls)) {
    const cert = readFileSync(config.tls.certPath)
    const key = readFileSync(config.tls.keyPath)
    const ca = config.tls.caPath !== undefined ? readFileSync(config.tls.caPath) : undefined
    return createHttpsServer({ cert, key, ...(ca !== undefined ? { ca } : {}) }, requestHandler)
  }
  const toPem = (value: string | Uint8Array): string | Buffer =>
    typeof value === 'string'
      ? value
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return createHttpsServer(
    {
      cert: toPem(config.tls.cert),
      key: toPem(config.tls.key),
      ...(config.tls.ca !== undefined ? { ca: toPem(config.tls.ca) } : {}),
    },
    requestHandler,
  )
}

function buildClientWsOptions(clientTls: RealmClusterClientTlsConfig | undefined): ClientOptions {
  const opts: ClientOptions = {
    maxPayload: MAX_CLUSTER_FRAME_BYTES,
    perMessageDeflate: false,
  }
  if (clientTls === undefined) return opts
  const toPem = (value: string | Uint8Array): string | Buffer =>
    typeof value === 'string'
      ? value
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  let ca: { pem: string | Buffer; setting: string } | undefined
  let cert: { pem: string | Buffer; setting: string } | undefined
  let key: { pem: string | Buffer; setting: string } | undefined
  if (clientTls.caPath !== undefined) {
    const setting = 'cluster.clientTls.caPath'
    ca = { pem: readClusterTlsFile(clientTls.caPath, setting), setting }
  } else if (clientTls.ca !== undefined) {
    ca = { pem: toPem(clientTls.ca), setting: 'cluster.clientTls.ca' }
  }
  if (clientTls.certPath !== undefined && clientTls.keyPath !== undefined) {
    const certSetting = 'cluster.clientTls.certPath'
    const keySetting = 'cluster.clientTls.keyPath'
    cert = { pem: readClusterTlsFile(clientTls.certPath, certSetting), setting: certSetting }
    key = { pem: readClusterTlsFile(clientTls.keyPath, keySetting), setting: keySetting }
  } else if (clientTls.cert !== undefined && clientTls.key !== undefined) {
    cert = { pem: toPem(clientTls.cert), setting: 'cluster.clientTls.cert' }
    key = { pem: toPem(clientTls.key), setting: 'cluster.clientTls.key' }
  }
  // Fail closed at startup: unreadable, malformed, empty or mismatched material never reaches
  // the reconnect loop.
  assertClusterTlsMaterial({ ca, cert, key })
  if (ca !== undefined) opts.ca = ca.pem
  if (cert !== undefined && key !== undefined) {
    opts.cert = cert.pem
    opts.key = key.pem
  }
  if (clientTls.rejectUnauthorized !== undefined) {
    opts.rejectUnauthorized = clientTls.rejectUnauthorized
  }
  return opts
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms)
  })
}

function dumpPendingSaveDiagnostic(
  dumpDir: string,
  charName: string,
  fencingEpoch: number,
  saveSeq: number,
  d2sBytes: Uint8Array,
  logger: RealmLogger,
): void {
  let tmpPath: string | null = null
  let wroteTmp = false
  try {
    mkdirSync(dumpDir, { recursive: true, mode: 0o700 })
    const dirStat = lstatSync(dumpDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      logger.warn('game-node', 'Refusing to write diagnostic pending save into symlink/non-directory', {
        charName,
      })
      return
    }
    const safeKey = encodeSafeStorageKey(canonicalRealmKey(charName))
    const finalName = `${safeKey}.e${fencingEpoch}.s${saveSeq}.pending.d2s`
    const finalPath = join(dumpDir, finalName)
    tmpPath = join(dumpDir, `.${finalName}.${process.pid}.${Date.now()}.tmp`)
    writeFileSync(tmpPath, d2sBytes, { mode: 0o600, flag: 'wx' })
    wroteTmp = true
    try {
      chmodSync(tmpPath, 0o600)
    } catch {
      // Best-effort permission tightening.
    }
    renameSync(tmpPath, finalPath)
    tmpPath = null
    logger.warn('game-node', 'Wrote diagnostic pending .d2s dump after remote save exhaustion', {
      charName,
      fencingEpoch,
      saveSeq,
      fileName: finalName,
    })
  } catch (err) {
    const errCode = (err as NodeJS.ErrnoException | null)?.code
    if (tmpPath !== null && (wroteTmp || errCode !== 'EEXIST')) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // ignore
      }
    }
    logger.warn('game-node', 'Failed writing diagnostic pending .d2s dump', {
      charName,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ─── Outbound Control Plane Link ─────────────────────────────────────────────

/**
 * `warn` message logged each time a `wss://` control link fails before `register_ok` with a TLS
 * or socket error. The link keeps reconnecting with the normal backoff; the node never exits.
 */
export const CONTROL_LINK_TLS_FAILURE_LOG_MESSAGE =
  'Control Plane wss:// link failed before register_ok'

const CONTROL_LINK_TLS_HINT_WITHOUT_CLIENT_CERT =
  'Likely cause: the Control Plane enforces mutual TLS (it has cluster.tls.caPath set) and this ' +
  'node presents no client certificate. Set cluster.clientTls.certPath and ' +
  'cluster.clientTls.keyPath to a certificate signed by the Control Plane CA. Other causes: ' +
  'the Control Plane certificate is not trusted (set cluster.clientTls.caPath), or the host or ' +
  'port is unreachable.'

const CONTROL_LINK_TLS_HINT_UNREACHABLE =
  'Likely cause: the Control Plane is not reachable at the host and port in ' +
  'cluster.controlUrl (not started yet, wrong address, or blocked by a firewall). If it is ' +
  'reachable and enforces mutual TLS (cluster.tls.caPath), this node also needs ' +
  'cluster.clientTls.certPath and cluster.clientTls.keyPath signed by the Control Plane CA.'

/** Socket-level error codes that mean the TLS handshake was never reached. */
const CONTROL_LINK_UNREACHABLE_ERROR_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
])

const CONTROL_LINK_TLS_HINT_WITH_CLIENT_CERT =
  'Likely cause: the client certificate in cluster.clientTls.certPath / keyPath is not signed ' +
  'by the CA the Control Plane trusts (its cluster.tls.caPath), or has expired. Other causes: ' +
  'the Control Plane certificate is not trusted (set cluster.clientTls.caPath), or the host or ' +
  'port is unreachable.'

interface PendingControlRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface ControlPlaneLinkOptions {
  readonly cluster: RealmClusterConfig
  readonly nodeId: string
  readonly nodeBootId: string
  readonly drlgHash: string
  readonly workerMode: RealmServerConfig['workerMode']
  readonly logger: RealmLogger
  readonly onRegistered: (msg: ClusterRegisterOkMessage) => void
  readonly onDisconnected: () => void
  readonly onControlRpc: <M extends ControlToNodeRpcMethod>(
    method: M,
    params: ControlToNodeRpcMap[M]['req'],
  ) => Promise<ControlToNodeRpcMap[M]['res']>
}

class ControlPlaneLink {
  private readonly cluster: RealmClusterConfig
  private readonly controlUrl: string
  private readonly nodeId: string
  private readonly nodeBootId: string
  private readonly drlgHash: string
  private readonly workerMode: RealmServerConfig['workerMode']
  private readonly logger: RealmLogger
  private readonly onRegistered: (msg: ClusterRegisterOkMessage) => void
  private readonly onDisconnected: () => void
  private readonly onControlRpc: ControlPlaneLinkOptions['onControlRpc']
  private readonly wsClientOptions: ClientOptions
  private readonly isTlsLink: boolean
  private readonly hasClientCertificate: boolean

  private ws: WebSocket | null = null
  private registered = false
  private registeredConfigValue: ClusterRegisterOkMessage | null = null
  private lastRegisterErrorValue: GameNodeRegisterError | null = null
  private closed = false
  private nextRpcId = 1
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private readonly pendingRpcs = new Map<number, PendingControlRpc>()
  private readonly registeredWaiters = new Set<(ok: boolean) => void>()
  private readonly firstAttemptWaiters = new Set<() => void>()
  private firstAttemptSettled = false

  constructor(options: ControlPlaneLinkOptions) {
    if (options.cluster.controlUrl === undefined) {
      throw new RangeError('ControlPlaneLink requires cluster.controlUrl')
    }
    this.cluster = options.cluster
    this.controlUrl = options.cluster.controlUrl
    this.nodeId = options.nodeId
    this.nodeBootId = options.nodeBootId
    this.drlgHash = options.drlgHash
    this.workerMode = options.workerMode
    this.logger = options.logger
    this.onRegistered = options.onRegistered
    this.onDisconnected = options.onDisconnected
    this.onControlRpc = options.onControlRpc
    this.wsClientOptions = buildClientWsOptions(options.cluster.clientTls)
    this.isTlsLink = /^wss:/i.test(this.controlUrl)
    this.hasClientCertificate =
      this.wsClientOptions.cert !== undefined && this.wsClientOptions.key !== undefined
  }

  get isConnected(): boolean {
    return this.registered && this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }

  get lastRegisterError(): GameNodeRegisterError | null {
    return this.lastRegisterErrorValue
  }

  get registeredConfig(): ClusterRegisterOkMessage | null {
    return this.registeredConfigValue
  }

  /** Initiates connection and resolves once the first connect/auth attempt settles (or times out). */
  async start(): Promise<void> {
    if (this.closed) return
    const waitBudgetMs = Math.min(this.cluster.rpcTimeoutMs, CLUSTER_AUTH_TIMEOUT_MS)
    const firstDone = new Promise<void>((resolveFirst) => {
      if (this.firstAttemptSettled) {
        resolveFirst()
        return
      }
      const timer = setTimeout(() => {
        this.firstAttemptWaiters.delete(onSettled)
        resolveFirst()
      }, waitBudgetMs)
      const onSettled = (): void => {
        clearTimeout(timer)
        this.firstAttemptWaiters.delete(onSettled)
        resolveFirst()
      }
      this.firstAttemptWaiters.add(onSettled)
    })
    this.openSocket()
    await firstDone
  }

  waitForRegistered(timeoutMs = 10_000): Promise<boolean> {
    if (this.isConnected) return Promise.resolve(true)
    if (this.closed) return Promise.resolve(false)
    return new Promise<boolean>((resolveWait) => {
      const onDone = (ok: boolean): void => {
        clearTimeout(timer)
        this.registeredWaiters.delete(onDone)
        resolveWait(ok)
      }
      const timer = setTimeout(() => {
        this.registeredWaiters.delete(onDone)
        resolveWait(false)
      }, Math.max(10, timeoutMs))
      this.registeredWaiters.add(onDone)
    })
  }

  dropForTest(): void {
    const active = this.ws
    if (active !== null) {
      try {
        active.terminate()
      } catch {
        // ignore
      }
    }
  }

  private settleFirstAttempt(): void {
    if (this.firstAttemptSettled) return
    this.firstAttemptSettled = true
    const waiters = Array.from(this.firstAttemptWaiters)
    this.firstAttemptWaiters.clear()
    for (const w of waiters) w()
  }

  private notifyRegisteredWaiters(ok: boolean): void {
    if (this.registeredWaiters.size === 0) return
    const waiters = Array.from(this.registeredWaiters)
    this.registeredWaiters.clear()
    for (const w of waiters) w(ok)
  }

  private sendRaw(ws: WebSocket, msg: ClusterWireMessage): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false
    try {
      ws.send(encodeClusterMessage(msg))
      return true
    } catch {
      return false
    }
  }

  private openSocket(): void {
    if (this.closed) return
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    let ws: WebSocket
    try {
      ws = new WebSocket(this.controlUrl, this.wsClientOptions)
    } catch (err) {
      // A synchronous failure creating the socket must never escape a reconnect timer.
      this.logger.error('game-node', 'Failed to open Control Plane WebSocket; will retry', {
        nodeId: this.nodeId,
        error: err instanceof Error ? err.message : String(err),
      })
      this.settleFirstAttempt()
      this.scheduleReconnect()
      return
    }
    this.ws = ws
    let currentNonce: string | null = null
    // Set once this attempt's pre-registration failure has an explanation in the log (a transport
    // diagnostic, a handshake timeout, or an application-level rejection), so `close` stays quiet.
    let preRegisterFailureExplained = false

    const reportPreRegisterTransportFailure = (detail: string, errorCode?: string): void => {
      if (preRegisterFailureExplained) return
      preRegisterFailureExplained = true
      if (!this.isTlsLink) {
        this.logger.warn('game-node', 'Control Plane WebSocket error', {
          nodeId: this.nodeId,
          error: detail,
        })
        return
      }
      this.logger.warn('game-node', CONTROL_LINK_TLS_FAILURE_LOG_MESSAGE, {
        nodeId: this.nodeId,
        error: detail.trim(),
        ...(errorCode !== undefined ? { errorCode } : {}),
        clientCertificateConfigured: this.hasClientCertificate,
        hint:
          errorCode !== undefined && CONTROL_LINK_UNREACHABLE_ERROR_CODES.has(errorCode)
            ? CONTROL_LINK_TLS_HINT_UNREACHABLE
            : this.hasClientCertificate
              ? CONTROL_LINK_TLS_HINT_WITH_CLIENT_CERT
              : CONTROL_LINK_TLS_HINT_WITHOUT_CLIENT_CERT,
        retrying: !this.closed,
      })
    }

    const clearHandshakeTimer = (): void => {
      if (this.handshakeTimer !== null) {
        clearTimeout(this.handshakeTimer)
        this.handshakeTimer = null
      }
    }

    this.handshakeTimer = setTimeout(() => {
      if (this.ws === ws && !this.registered) {
        preRegisterFailureExplained = true
        this.logger.warn('game-node', 'Control Plane auth handshake timed out', {
          nodeId: this.nodeId,
        })
        try {
          ws.close(CLUSTER_CLOSE_AUTH_FAILED, 'Handshake timeout')
        } catch {
          ws.terminate()
        }
      }
    }, CLUSTER_AUTH_TIMEOUT_MS)

    ws.on('error', (err: Error) => {
      if (this.ws !== ws) return
      if (!this.registered) {
        const rawCode = (err as NodeJS.ErrnoException).code
        reportPreRegisterTransportFailure(
          err.message,
          typeof rawCode === 'string' ? rawCode : undefined,
        )
        return
      }
      this.logger.warn('game-node', 'Control Plane WebSocket error', {
        nodeId: this.nodeId,
        error: err.message,
      })
    })

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (this.ws !== ws) return
      // Once this side has started closing the socket (protocol or auth rejection), frames still
      // in flight from the peer are ignored: a rejected handshake can never complete.
      if (ws.readyState !== WebSocket.OPEN) return
      if (isBinary) {
        try {
          ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Binary frames forbidden')
        } catch {
          ws.terminate()
        }
        return
      }
      const msg = parseClusterMessage(data)
      if (msg === null) {
        try {
          ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Malformed frame')
        } catch {
          ws.terminate()
        }
        return
      }

      if (!this.registered) {
        // Any parsed pre-registration frame proves the transport works; what follows is an
        // application-level outcome that is logged where it is decided.
        preRegisterFailureExplained = true
        if (msg.type === 'auth_challenge') {
          if (currentNonce !== null) {
            this.lastRegisterErrorValue = {
              code: 'AUTH_FAILED',
              message: 'Duplicate auth_challenge received before registration',
            }
            ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Duplicate auth_challenge')
            return
          }
          if (msg.protocolVersion !== CLUSTER_PROTOCOL_VERSION) {
            this.lastRegisterErrorValue = {
              code: 'PROTOCOL_VERSION_MISMATCH',
              message: `Unsupported Control Plane protocol version ${String(msg.protocolVersion)}`,
            }
            ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Protocol version mismatch')
            return
          }
          const nowMs = Date.now()
          if (
            typeof msg.nonce !== 'string' ||
            !HEX_64_RE.test(msg.nonce) ||
            typeof msg.serverTimeMs !== 'number' ||
            !Number.isFinite(msg.serverTimeMs) ||
            Math.abs(nowMs - msg.serverTimeMs) > MAX_CLUSTER_AUTH_SKEW_MS
          ) {
            this.lastRegisterErrorValue = {
              code: 'AUTH_FAILED',
              message: 'Invalid auth_challenge or excessive clock skew',
            }
            ws.close(CLUSTER_CLOSE_AUTH_FAILED, 'Invalid auth challenge')
            return
          }
          currentNonce = msg.nonce
          const mac = computeNodeRegisterMac(this.cluster.secret, {
            nonce: currentNonce,
            nodeId: this.nodeId,
            nodeBootId: this.nodeBootId,
            region: this.cluster.region,
            drlgHash: this.drlgHash,
            clientTimeMs: nowMs,
          })
          const registerMsg: ClusterNodeRegisterMessage = {
            type: 'node_register',
            protocolVersion: CLUSTER_PROTOCOL_VERSION,
            nodeId: this.nodeId,
            nodeBootId: this.nodeBootId,
            region: this.cluster.region,
            maxGames: this.cluster.maxGames,
            drlgHash: this.drlgHash,
            workerMode: this.workerMode,
            clientTimeMs: nowMs,
            mac,
          }
          this.sendRaw(ws, registerMsg)
          return
        }

        if (msg.type === 'register_ok') {
          clearHandshakeTimer()
          if (
            currentNonce === null ||
            msg.nodeId !== this.nodeId ||
            !verifyServerAckMac(
              this.cluster.secret,
              {
                nonce: currentNonce,
                nodeId: this.nodeId,
                clusterBootId: msg.clusterBootId,
              },
              msg.serverMac,
            )
          ) {
            this.lastRegisterErrorValue = {
              code: 'AUTH_FAILED',
              message: 'Control Plane serverMac verification failed',
            }
            this.logger.error('game-node', 'Rejected Control Plane register_ok with invalid serverMac', {
              nodeId: this.nodeId,
            })
            ws.close(CLUSTER_CLOSE_AUTH_FAILED, 'Invalid serverMac')
            return
          }
          this.registered = true
          this.registeredConfigValue = msg
          this.lastRegisterErrorValue = null
          this.reconnectAttempt = 0
          this.logger.info('game-node', 'Connected and registered with Control Plane', {
            nodeId: this.nodeId,
            clusterBootId: msg.clusterBootId,
            region: this.cluster.region,
            enableBattleNetEvents: msg.enableBattleNetEvents,
          })
          this.onRegistered(msg)
          this.settleFirstAttempt()
          this.notifyRegisteredWaiters(true)
          return
        }

        if (msg.type === 'register_err') {
          clearHandshakeTimer()
          this.lastRegisterErrorValue = {
            code: msg.code,
            message: msg.message,
          }
          this.logger.error('game-node', 'Control Plane rejected node registration', {
            nodeId: this.nodeId,
            code: msg.code,
            reason: msg.message,
          })
          this.settleFirstAttempt()
          try {
            ws.close(CLUSTER_CLOSE_AUTH_FAILED, msg.code)
          } catch {
            ws.terminate()
          }
          return
        }

        ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Unexpected pre-auth message')
        return
      }

      if (msg.type === 'node_rpc_res') {
        this.handleOutboundRpcResponse(msg)
      } else if (msg.type === 'rpc_req') {
        void this.handleInboundControlRpc(ws, msg)
      }
    })

    ws.on('close', (code: number) => {
      clearHandshakeTimer()
      if (this.ws !== ws) return
      const wasRegistered = this.registered
      if (!wasRegistered && this.isTlsLink && !this.closed) {
        // The peer dropped the socket before any cluster frame arrived and no `error` was emitted.
        reportPreRegisterTransportFailure(
          `connection closed before register_ok (close code ${code})`,
        )
      }
      this.ws = null
      this.registered = false
      this.rejectPendingRpcs(`Control Plane link closed (code ${code})`)
      this.settleFirstAttempt()
      if (wasRegistered) {
        this.logger.warn('game-node', 'Lost connection to Control Plane', {
          nodeId: this.nodeId,
          closeCode: code,
        })
        this.onDisconnected()
      }
      if (!this.closed) {
        this.scheduleReconnect()
      } else {
        this.notifyRegisteredWaiters(false)
      }
    })
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return
    const exponent = Math.min(20, this.reconnectAttempt)
    const delayMs = Math.min(
      this.cluster.reconnectMaxDelayMs,
      this.cluster.reconnectBaseDelayMs * Math.pow(2, exponent),
    )
    this.reconnectAttempt++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.openSocket()
    }, delayMs)
    if (
      typeof this.reconnectTimer === 'object' &&
      this.reconnectTimer !== null &&
      'unref' in this.reconnectTimer
    ) {
      this.reconnectTimer.unref()
    }
  }

  private handleOutboundRpcResponse(msg: NodeToControlRpcResponse): void {
    const pending = this.pendingRpcs.get(msg.reqId)
    if (pending === undefined) return
    this.pendingRpcs.delete(msg.reqId)
    clearTimeout(pending.timer)
    if (msg.ok) {
      pending.resolve(msg.result)
    } else {
      pending.reject(deserializeClusterRpcError(msg))
    }
  }

  private async handleInboundControlRpc(
    ws: WebSocket,
    msg: ControlToNodeRpcRequest,
  ): Promise<void> {
    if (typeof msg.reqId !== 'number' || !Number.isInteger(msg.reqId)) return
    try {
      const result = await this.onControlRpc(msg.method, msg.params)
      const reply: ControlToNodeRpcResponse = {
        type: 'rpc_res',
        reqId: msg.reqId,
        ok: true,
        result,
      }
      this.sendRaw(ws, reply)
    } catch (err) {
      const reply: ControlToNodeRpcResponse = {
        type: 'rpc_res',
        reqId: msg.reqId,
        ok: false,
        ...serializeClusterRpcError(err),
      }
      this.sendRaw(ws, reply)
    }
  }

  callControlRpc<M extends NodeToControlRpcMethod>(
    method: M,
    params: NodeToControlRpcMap[M]['req'],
    timeoutMs = this.cluster.rpcTimeoutMs,
  ): Promise<NodeToControlRpcMap[M]['res']> {
    const ws = this.ws
    if (!this.registered || ws === null || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new RealmDomainError('SERVER_FULL', 'Game node is not connected to Control Plane', 503),
      )
    }
    const reqId = this.nextRpcId++
    const frame: NodeToControlRpcRequest<M> = {
      type: 'node_rpc_req',
      reqId,
      method,
      params,
    }
    return new Promise<NodeToControlRpcMap[M]['res']>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (this.pendingRpcs.delete(reqId)) {
          rejectPromise(
            new RealmDomainError(
              'INTERNAL_ERROR',
              `Control Plane RPC "${method}" timed out after ${timeoutMs}ms`,
              504,
            ),
          )
        }
      }, timeoutMs)

      this.pendingRpcs.set(reqId, {
        resolve: (val) => resolvePromise(val as NodeToControlRpcMap[M]['res']),
        reject: rejectPromise,
        timer,
      })

      if (!this.sendRaw(ws, frame)) {
        if (this.pendingRpcs.delete(reqId)) {
          clearTimeout(timer)
          rejectPromise(
            new RealmDomainError('SERVER_FULL', `Failed sending Control Plane RPC "${method}"`, 503),
          )
        }
      }
    })
  }

  sendEvent(payload: NodeToControlEventPayload): boolean {
    const ws = this.ws
    if (!this.registered || ws === null || ws.readyState !== WebSocket.OPEN) return false
    return this.sendRaw(ws, { type: 'node_event', payload })
  }

  private rejectPendingRpcs(message: string): void {
    for (const [, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer)
      pending.reject(new RealmDomainError('SERVER_FULL', message, 503))
    }
    this.pendingRpcs.clear()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
    this.settleFirstAttempt()
    this.notifyRegisteredWaiters(false)
    this.rejectPendingRpcs('Game node shutting down')
    const ws = this.ws
    this.ws = null
    this.registered = false
    if (ws !== null) {
      await new Promise<void>((resolveClose) => {
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          clearTimeout(fallback)
          resolveClose()
        }
        const fallback = setTimeout(() => {
          try {
            ws.terminate()
          } catch {
            // ignore
          }
          finish()
        }, 1_000)
        ws.once('close', finish)
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(CLUSTER_CLOSE_SHUTDOWN, 'Game node shutting down')
          } else {
            finish()
          }
        } catch {
          ws.terminate()
          finish()
        }
      })
    }
  }
}

// ─── Deduplicating Remote Save Queue ─────────────────────────────────────────

interface RemoteSaveTask {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly lockToken: string
  readonly fencingEpoch: number
  readonly saveSeq: number
  readonly reason: RealmSaveReason
  readonly d2sBytes: Uint8Array
}

interface RemoteSaveExecutionResult {
  readonly ok: boolean
  readonly staleEpoch?: boolean | undefined
  readonly superseded?: boolean | undefined
  readonly suppressed?: boolean | undefined
  readonly errorMessage?: string | undefined
}

const TERMINAL_SAVE_REASONS = new Set<string>([
  'leave',
  'kick',
  'shutdown',
  'drain_close',
  'admin_close',
])

function isTerminalSaveReason(reason: RealmSaveReason): boolean {
  return TERMINAL_SAVE_REASONS.has(reason)
}

interface RemoteSaveSeqTracker {
  seq: number
  epoch: number
  pendingTerminalReason: RealmSaveReason | undefined
  readonly wakeWaiters: Set<() => void>
}

class RemoteSaveQueue {
  private readonly link: ControlPlaneLink
  private readonly retryDelaysMs: readonly number[]
  private readonly pendingSaveDumpDir: string | undefined
  private readonly logger: RealmLogger
  private readonly onFencingRejected: (
    gameId: number,
    clientId: number,
    charName: string,
    lockToken: string,
    fencingEpoch: number,
    code: string,
    message: string,
  ) => void
  private readonly isLeaseHeld: (task: RemoteSaveTask) => boolean

  private readonly tailByChar = new Map<string, Promise<void>>()
  private readonly activeCountByChar = new Map<string, number>()
  private readonly latestSeqByChar = new Map<string, RemoteSaveSeqTracker>()
  private readonly pendingByGame = new Map<number, Set<Promise<void>>>()
  private totalPending = 0

  constructor(options: {
    readonly link: ControlPlaneLink
    readonly retryDelaysMs: readonly number[]
    readonly pendingSaveDumpDir: string | undefined
    readonly logger: RealmLogger
    readonly onFencingRejected: (
      gameId: number,
      clientId: number,
      charName: string,
      lockToken: string,
      fencingEpoch: number,
      code: string,
      message: string,
    ) => void
    /**
     * Returns false once the node no longer holds the lease a save was taken under (client
     * fenced, worker crashed, Control Plane restarted, or unlock already handed off). Such a
     * save is abandoned instead of being sent or retried.
     */
    readonly isLeaseHeld: (task: RemoteSaveTask) => boolean
  }) {
    this.link = options.link
    this.retryDelaysMs = [...options.retryDelaysMs]
    this.pendingSaveDumpDir = options.pendingSaveDumpDir
    this.logger = options.logger
    this.onFencingRejected = options.onFencingRejected
    this.isLeaseHeld = options.isLeaseHeld
  }

  /** Wakes saves of `charName` sleeping in retry backoff so they re-check their lease at once. */
  wakeRetries(charName: string): void {
    const tracker = this.latestSeqByChar.get(canonicalRealmKey(charName))
    if (tracker === undefined || tracker.wakeWaiters.size === 0) return
    const waiters = Array.from(tracker.wakeWaiters)
    tracker.wakeWaiters.clear()
    for (const w of waiters) w()
  }

  get pendingCount(): number {
    return this.totalPending
  }

  enqueue(task: RemoteSaveTask): Promise<RemoteSaveExecutionResult> {
    const key = canonicalRealmKey(task.charName)
    const snapshot = new Uint8Array(task.d2sBytes)
    this.registerSaveSeq(key, task.saveSeq, task.fencingEpoch, task.reason)

    const prev = this.tailByChar.get(key)
    this.totalPending++
    this.activeCountByChar.set(key, (this.activeCountByChar.get(key) ?? 0) + 1)

    let releaseTail!: () => void
    const gate = new Promise<void>((res) => {
      releaseTail = res
    })
    const tail = prev !== undefined ? prev.then(() => gate, () => gate) : gate
    this.tailByChar.set(key, tail)

    let gameSet = this.pendingByGame.get(task.gameId)
    if (gameSet === undefined) {
      gameSet = new Set()
      this.pendingByGame.set(task.gameId, gameSet)
    }

    const exec = async (): Promise<RemoteSaveExecutionResult> => {
      if (prev !== undefined) {
        await prev.catch(() => {})
      }
      try {
        return await this.executeWithRetry(key, {
          ...task,
          d2sBytes: snapshot,
        })
      } finally {
        this.totalPending = Math.max(0, this.totalPending - 1)
        const remaining = (this.activeCountByChar.get(key) ?? 1) - 1
        if (remaining <= 0) {
          this.activeCountByChar.delete(key)
          this.latestSeqByChar.delete(key)
        } else {
          this.activeCountByChar.set(key, remaining)
        }
        releaseTail()
        if (this.tailByChar.get(key) === tail) {
          this.tailByChar.delete(key)
        }
      }
    }

    const resultPromise = exec()
    const trackedVoid = resultPromise.then(
      () => {},
      () => {},
    )
    gameSet.add(trackedVoid)
    void trackedVoid.finally(() => {
      const s = this.pendingByGame.get(task.gameId)
      if (s !== undefined) {
        s.delete(trackedVoid)
        if (s.size === 0) {
          this.pendingByGame.delete(task.gameId)
        }
      }
    })
    return resultPromise
  }

  private registerSaveSeq(
    key: string,
    saveSeq: number,
    fencingEpoch: number,
    reason: RealmSaveReason,
  ): void {
    const terminal = isTerminalSaveReason(reason) ? reason : undefined
    const tracker = this.latestSeqByChar.get(key)
    if (tracker === undefined) {
      this.latestSeqByChar.set(key, {
        seq: saveSeq,
        epoch: fencingEpoch,
        pendingTerminalReason: terminal,
        wakeWaiters: new Set(),
      })
      return
    }
    if (fencingEpoch > tracker.epoch) {
      tracker.epoch = fencingEpoch
      tracker.seq = saveSeq
      tracker.pendingTerminalReason = terminal
      if (tracker.wakeWaiters.size > 0) {
        const waiters = Array.from(tracker.wakeWaiters)
        tracker.wakeWaiters.clear()
        for (const w of waiters) w()
      }
      return
    }
    if (fencingEpoch === tracker.epoch) {
      if (terminal !== undefined) {
        tracker.pendingTerminalReason = terminal
      }
      if (saveSeq > tracker.seq) {
        tracker.seq = saveSeq
        if (tracker.wakeWaiters.size > 0) {
          const waiters = Array.from(tracker.wakeWaiters)
          tracker.wakeWaiters.clear()
          for (const w of waiters) w()
        }
      }
    }
  }

  private isSuperseded(key: string, saveSeq: number, fencingEpoch: number): boolean {
    const tracker = this.latestSeqByChar.get(key)
    if (tracker === undefined) return false
    if (tracker.epoch > fencingEpoch) return true
    return tracker.epoch === fencingEpoch && tracker.seq > saveSeq
  }

  private async sleepOrSupersede(
    key: string,
    saveSeq: number,
    fencingEpoch: number,
    delayMs: number,
  ): Promise<void> {
    if (this.isSuperseded(key, saveSeq, fencingEpoch)) return
    const tracker = this.latestSeqByChar.get(key)
    const sleepPromise = defaultSleep(delayMs)
    if (tracker === undefined) {
      await sleepPromise
      return
    }
    let wakeRef: (() => void) | null = null
    const wakePromise = new Promise<void>((resolveWake) => {
      wakeRef = resolveWake
      tracker.wakeWaiters.add(resolveWake)
    })
    try {
      await Promise.race([sleepPromise, wakePromise])
    } finally {
      if (wakeRef !== null) {
        tracker.wakeWaiters.delete(wakeRef)
      }
    }
  }

  private abandonSave(task: RemoteSaveTask, attempt: number): RemoteSaveExecutionResult {
    // Never write (or keep retrying) under a lease this node has given up or lost.
    this.logger.warn('game-node', 'Abandoned remote save: lease no longer held', {
      gameId: task.gameId,
      charName: task.charName,
      fencingEpoch: task.fencingEpoch,
      saveSeq: task.saveSeq,
      reason: task.reason,
      attempt,
    })
    return {
      ok: false,
      staleEpoch: true,
      errorMessage: 'Lease no longer held; save abandoned',
    }
  }

  private async executeWithRetry(
    key: string,
    task: RemoteSaveTask,
  ): Promise<RemoteSaveExecutionResult> {
    if (this.isSuperseded(key, task.saveSeq, task.fencingEpoch)) {
      return { ok: true, superseded: true }
    }

    const d2sBase64 = Buffer.from(
      task.d2sBytes.buffer,
      task.d2sBytes.byteOffset,
      task.d2sBytes.byteLength,
    ).toString('base64')
    const maxRetries = this.retryDelaysMs.length
    let lastError = 'Unknown remote save error'

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      if (!this.isLeaseHeld(task)) {
        return this.abandonSave(task, attempt)
      }
      if (this.isSuperseded(key, task.saveSeq, task.fencingEpoch)) {
        return { ok: true, superseded: true }
      }
      try {
        const tracker = this.latestSeqByChar.get(key)
        const effectiveReason: RealmSaveReason =
          !isTerminalSaveReason(task.reason) &&
          tracker !== undefined &&
          tracker.epoch === task.fencingEpoch &&
          tracker.pendingTerminalReason !== undefined
            ? tracker.pendingTerminalReason
            : task.reason
        const res: RemoteSaveCharResponse = await this.link.callControlRpc('save_char', {
          gameId: task.gameId,
          clientId: task.clientId,
          charName: task.charName,
          accountName: task.accountName,
          lockToken: task.lockToken,
          fencingEpoch: task.fencingEpoch,
          saveSeq: task.saveSeq,
          reason: effectiveReason,
          d2sBase64,
        })
        if (res.ok) {
          return {
            ok: true,
            ...(res.superseded === true ? { superseded: true } : {}),
            ...(res.suppressed === true ? { suppressed: true } : {}),
          }
        }
        if (res.code === 'STALE_EPOCH' || res.code === 'LOCK_TOKEN_MISMATCH') {
          this.onFencingRejected(
            task.gameId,
            task.clientId,
            task.charName,
            task.lockToken,
            task.fencingEpoch,
            res.code,
            res.message,
          )
          return { ok: false, staleEpoch: true, errorMessage: res.message }
        }
        if (res.code === 'CORRUPT_SAVE') {
          this.logger.error('game-node', 'Control Plane rejected corrupt .d2s save', {
            gameId: task.gameId,
            charName: task.charName,
            saveSeq: task.saveSeq,
            error: res.message,
          })
          return { ok: false, errorMessage: res.message }
        }
        lastError = res.message
      } catch (err) {
        if (
          err instanceof RealmDomainError &&
          (err.code === 'STALE_EPOCH' || err.code === 'LOCK_TOKEN_MISMATCH')
        ) {
          this.onFencingRejected(
            task.gameId,
            task.clientId,
            task.charName,
            task.lockToken,
            task.fencingEpoch,
            err.code,
            err.message,
          )
          return { ok: false, staleEpoch: true, errorMessage: err.message }
        }
        if (err instanceof RealmDomainError && err.code === 'CORRUPT_SAVE') {
          return { ok: false, errorMessage: err.message }
        }
        lastError = err instanceof Error ? err.message : String(err)
      }

      if (this.isSuperseded(key, task.saveSeq, task.fencingEpoch)) {
        return { ok: true, superseded: true }
      }
      if (!this.isLeaseHeld(task)) {
        return this.abandonSave(task, attempt)
      }
      if (attempt <= maxRetries) {
        const delayMs = this.retryDelaysMs[attempt - 1]!
        this.logger.warn('game-node', 'Transient remote save failure; scheduling retry', {
          gameId: task.gameId,
          charName: task.charName,
          fencingEpoch: task.fencingEpoch,
          saveSeq: task.saveSeq,
          attempt,
          retryDelayMs: delayMs,
          error: lastError,
        })
        await this.sleepOrSupersede(key, task.saveSeq, task.fencingEpoch, delayMs)
      }
    }

    if (this.isSuperseded(key, task.saveSeq, task.fencingEpoch)) {
      return { ok: true, superseded: true }
    }
    if (!this.isLeaseHeld(task)) {
      return this.abandonSave(task, maxRetries + 1)
    }

    this.logger.error('game-node', 'ALERT: remote character save exhausted all retries', {
      alert: 'REMOTE_SAVE_FAILURE',
      gameId: task.gameId,
      charName: task.charName,
      fencingEpoch: task.fencingEpoch,
      saveSeq: task.saveSeq,
      reason: task.reason,
      error: lastError,
    })
    if (this.pendingSaveDumpDir !== undefined) {
      dumpPendingSaveDiagnostic(
        this.pendingSaveDumpDir,
        task.charName,
        task.fencingEpoch,
        task.saveSeq,
        task.d2sBytes,
        this.logger,
      )
    }
    return { ok: false, errorMessage: lastError }
  }

  async waitForChar(charName: string, timeoutMs = 15_000): Promise<void> {
    const key = canonicalRealmKey(charName)
    const deadline = Date.now() + Math.max(0, timeoutMs)
    while (true) {
      const tail = this.tailByChar.get(key)
      if (tail === undefined) return
      const remaining = Math.max(0, deadline - Date.now())
      if (remaining === 0) return
      let timer: ReturnType<typeof setTimeout> | null = null
      const timedOut = await Promise.race<boolean>([
        tail.then(
          () => false,
          () => false,
        ),
        new Promise<boolean>((res) => {
          timer = setTimeout(() => res(true), remaining)
        }),
      ])
      if (timer !== null) clearTimeout(timer)
      if (timedOut) return
      if (this.tailByChar.get(key) === tail) return
    }
  }

  /** Awaits all queued/in-flight saves for `gameId` up to `timeoutMs`; returns drained count. */
  async waitForGame(gameId: number, timeoutMs: number): Promise<number> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    const seen = new Set<Promise<void>>()
    while (true) {
      const set = this.pendingByGame.get(gameId)
      if (set === undefined || set.size === 0) return seen.size
      const batch = Array.from(set)
      for (const p of batch) seen.add(p)
      const remaining = Math.max(0, deadline - Date.now())
      if (remaining === 0) return seen.size
      let timer: ReturnType<typeof setTimeout> | null = null
      const timedOut = await Promise.race<boolean>([
        Promise.allSettled(batch).then(() => false),
        new Promise<boolean>((res) => {
          timer = setTimeout(() => res(true), remaining)
        }),
      ])
      if (timer !== null) clearTimeout(timer)
      if (timedOut) return seen.size
    }
  }

  async flushAll(timeoutMs: number): Promise<{ readonly drained: boolean; readonly pendingCount: number }> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    while (this.tailByChar.size > 0) {
      const pending = Array.from(this.tailByChar.values())
      const remaining = Math.max(0, deadline - Date.now())
      if (remaining === 0) {
        return { drained: false, pendingCount: this.totalPending }
      }
      let timer: ReturnType<typeof setTimeout> | null = null
      const timedOut = await Promise.race<boolean>([
        Promise.allSettled(pending).then(() => false),
        new Promise<boolean>((res) => {
          timer = setTimeout(() => res(true), remaining)
        }),
      ])
      if (timer !== null) clearTimeout(timer)
      if (timedOut) {
        return { drained: false, pendingCount: this.totalPending }
      }
    }
    return { drained: true, pendingCount: 0 }
  }
}

// ─── Stateless GameNodeAgent (GameWsBackend) ─────────────────────────────────

interface PendingRemoteAcceptEntry {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly gameToken: number
  readonly playerData: number
  readonly lockToken: string
  readonly fencingEpoch: number
  readonly localLeaseDeadlineMs: number
  readonly leaseTtlMs: number
  readonly playerInfoFileTime: RealmFileTime113c
  d2sBytes: Uint8Array | null
  cancelled: boolean
  cancelPromise: Promise<void> | null
}

interface RemoteClientLeaseMeta {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly lockToken: string
  readonly fencingEpoch: number
}

interface RemoteLocalClientEntry {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly gameToken: number
  readonly playerData: number
  address: string
  readonly lockToken: string
  readonly fencingEpoch: number
  localLeaseDeadlineMs: number
  leaseTtlMs: number
  cachedD2sBytes: Uint8Array | null
  readonly cachedPlayerInfoFileTime: RealmFileTime113c
  attachedToWorker: boolean
  entered: boolean
  socketClosed: boolean
  inGrace: boolean
  disconnectedAt: number | null
  graceTimer: ReturnType<typeof setTimeout> | null
  logonTimer: ReturnType<typeof setTimeout> | null
  disconnecting: boolean
  fenced: boolean
  unlockPromise: Promise<void> | null
  readonly sink: GameClientWsSink
}

class GameNodeAgent implements GameWsBackend {
  private readonly config: RealmServerConfig
  private readonly cluster: RealmClusterConfig
  private readonly nodeId: string
  private readonly sharedDrlg: SharedDrlgBundle | null
  private readonly logger: RealmLogger
  private readonly link: ControlPlaneLink
  private readonly saveQueue: RemoteSaveQueue

  private scheduler: WorkerScheduler | null = null
  private schedulerConfigSig: string | null = null
  private schedulerReadyPromise: Promise<WorkerScheduler> | null = null
  private lastClusterBootId: string | null = null
  private syncedEnableBattleNetEvents: boolean
  private syncedLadderSeasonStart: RealmFileTime113c
  private activeHeartbeatIntervalMs: number
  private activeLeaseTtlMs: number
  private activeLeaseRenewIntervalMs: number
  private activeLeaseSafetyMarginMs: number

  private readonly activeGameIds = new Set<number>()
  private readonly sandboxGameIds = new Set<number>()
  private readonly confirmedSandboxGameIds = new Set<number>()
  private readonly pausedGameIds = new Set<number>()
  private readonly pendingAcceptByKey = new Map<string, PendingRemoteAcceptEntry>()
  private readonly clientsByKey = new Map<string, RemoteLocalClientEntry>()
  private readonly clientByChar = new Map<string, RemoteLocalClientEntry>()
  private readonly leaseMetaByChar = new Map<string, RemoteClientLeaseMeta>()
  private readonly saveSeqByCharEpoch = new Map<string, number>()
  private readonly inFlightUnlocks = new Set<Promise<void>>()
  private readonly activeUnlockKeys = new Set<string>()
  /**
   * Games created under a previous Control Plane boot that are still being torn down locally.
   * A restarted Control Plane allocates game ids from 1 again, so nothing about these games may
   * be reported to it and `create_game` waits until they are gone.
   */
  private readonly retiringGameIds = new Set<number>()
  private retirementPromise: Promise<void> | null = null
  private schedulerNeedsReplacement = false
  private nextSchedulerStartFailure: { readonly delayMs: number; readonly message: string } | null =
    null

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private leaseRenewTimer: ReturnType<typeof setInterval> | null = null
  private leaseWatchdogTimer: ReturnType<typeof setInterval> | null = null
  private leaseRenewInProgress = false
  private shuttingDown = false
  private draining = false
  private drainReason: string | null = null

  constructor(options: {
    readonly config: RealmServerConfig
    readonly cluster: RealmClusterConfig
    readonly nodeId: string
    readonly nodeBootId: string
    readonly drlgHash: string
    readonly sharedDrlg: SharedDrlgBundle | null
    readonly logger: RealmLogger
  }) {
    this.config = options.config
    this.cluster = options.cluster
    this.nodeId = options.nodeId
    this.sharedDrlg = options.sharedDrlg
    this.logger = options.logger

    this.syncedEnableBattleNetEvents = options.config.enableBattleNetEvents
    this.syncedLadderSeasonStart = { ...options.config.ladderSeasonStart }
    this.activeHeartbeatIntervalMs = options.cluster.heartbeatIntervalMs
    this.activeLeaseTtlMs = options.cluster.leaseTtlMs
    this.activeLeaseRenewIntervalMs = options.cluster.leaseRenewIntervalMs
    this.activeLeaseSafetyMarginMs = options.cluster.leaseSafetyMarginMs

    this.link = new ControlPlaneLink({
      cluster: options.cluster,
      nodeId: options.nodeId,
      nodeBootId: options.nodeBootId,
      drlgHash: options.drlgHash,
      workerMode: options.config.workerMode,
      logger: options.logger,
      onRegistered: (reg) => {
        this.handleControlRegistered(reg)
      },
      onDisconnected: () => {
        this.handleControlDisconnected()
      },
      onControlRpc: (method, params) => this.handleControlRpc(method, params),
    })

    this.saveQueue = new RemoteSaveQueue({
      link: this.link,
      retryDelaysMs: options.config.saveRetryDelaysMs,
      pendingSaveDumpDir: options.cluster.pendingSaveDumpDir,
      logger: options.logger,
      onFencingRejected: (gameId, clientId, charName, lockToken, fencingEpoch, code, message) => {
        this.handleSingleClientFenced(
          gameId,
          clientId,
          charName,
          lockToken,
          fencingEpoch,
          code,
          message,
        )
      },
      isLeaseHeld: (task) => {
        const meta = this.leaseMetaByChar.get(canonicalRealmKey(task.charName))
        return (
          meta !== undefined &&
          meta.lockToken === task.lockToken &&
          meta.fencingEpoch === task.fencingEpoch
        )
      },
    })
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown
  }

  get isDraining(): boolean {
    return this.draining
  }

  get isConnected(): boolean {
    return this.link.isConnected
  }

  get lastRegisterError(): GameNodeRegisterError | null {
    return this.link.lastRegisterError
  }

  get activeGameCount(): number {
    return this.activeGameIds.size
  }

  get activeClientCount(): number {
    return this.clientsByKey.size
  }

  getScheduler(): WorkerScheduler | null {
    return this.scheduler
  }

  getBookkeepingSnapshot(): GameNodeBookkeepingSnapshot {
    return {
      clusterBootId: this.lastClusterBootId,
      activeGames: this.activeGameIds.size,
      retiringGames: this.retiringGameIds.size,
      clients: this.clientsByKey.size,
      clientsByChar: this.clientByChar.size,
      pendingAccepts: this.pendingAcceptByKey.size,
      leaseMeta: this.leaseMetaByChar.size,
      saveSeqCounters: this.saveSeqByCharEpoch.size,
      inFlightUnlocks: this.inFlightUnlocks.size,
      pendingSaves: this.saveQueue.pendingCount,
    }
  }

  async startLink(): Promise<void> {
    await this.link.start()
  }

  waitForRegistered(timeoutMs?: number): Promise<boolean> {
    return this.link.waitForRegistered(timeoutMs)
  }

  dropControlLinkForTest(): void {
    if (!this.config.allowTestFaultInjection) {
      throw new Error('dropControlLinkForTest is disabled (set allowTestFaultInjection: true)')
    }
    this.link.dropForTest()
  }

  async forceCrashWorkerForTest(workerId: number, exitCode = 42): Promise<void> {
    if (!this.config.allowTestFaultInjection) {
      throw new Error('forceCrashWorkerForTest is disabled (set allowTestFaultInjection: true)')
    }
    const sched = this.scheduler
    if (sched === null) {
      throw new Error('WorkerScheduler has not been initialized yet')
    }
    await sched.forceCrashWorkerForTest(workerId, exitCode)
  }

  failNextSchedulerStartForTest(options?: {
    readonly delayMs?: number | undefined
    readonly message?: string | undefined
  }): void {
    if (!this.config.allowTestFaultInjection) {
      throw new Error(
        'failNextSchedulerStartForTest is disabled (set allowTestFaultInjection: true)',
      )
    }
    const delayMs = options?.delayMs ?? 0
    if (typeof delayMs !== 'number' || !Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError('failNextSchedulerStartForTest delayMs must be a finite number >= 0')
    }
    const message = options?.message ?? 'Injected scheduler start failure for test'
    if (typeof message !== 'string' || message.trim().length === 0) {
      throw new RangeError('failNextSchedulerStartForTest message must be a non-empty string')
    }
    this.nextSchedulerStartFailure = { delayMs, message }
  }

  // ─── Control Plane Registration, Timers & Scheduler Sync ───────────────────

  private handleControlRegistered(reg: ClusterRegisterOkMessage): void {
    const prevClusterBootId = this.lastClusterBootId
    this.lastClusterBootId = reg.clusterBootId
    const clusterRebooted =
      prevClusterBootId !== null && prevClusterBootId !== reg.clusterBootId

    if (
      clusterRebooted &&
      (this.activeGameIds.size > 0 ||
        this.clientsByKey.size > 0 ||
        this.pendingAcceptByKey.size > 0 ||
        this.leaseMetaByChar.size > 0 ||
        this.saveSeqByCharEpoch.size > 0 ||
        this.activeUnlockKeys.size > 0)
    ) {
      this.logger.warn(
        'game-node',
        'Control Plane clusterBootId changed; fencing all local clients and ending active games',
        {
          nodeId: this.nodeId,
          prevClusterBootId,
          nextClusterBootId: reg.clusterBootId,
          activeGames: this.activeGameIds.size,
          activeClients: this.clientsByKey.size,
          pendingAccepts: this.pendingAcceptByKey.size,
          leaseMeta: this.leaseMetaByChar.size,
        },
      )
      for (const [key, pending] of Array.from(this.pendingAcceptByKey.entries())) {
        this.pendingAcceptByKey.delete(key)
        pending.cancelled = true
        pending.d2sBytes = null
        pending.cancelPromise = Promise.resolve()
      }
      for (const entry of Array.from(this.clientsByKey.values())) {
        entry.fenced = true
        this.clearClientTimers(entry)
        entry.socketClosed = true
        entry.disconnecting = true
        this.removeClientFromMaps(entry)
        this.clearClientLeaseMeta(entry)
        entry.sink.close(4010, 'Control Plane restarted', true)
      }
      // Also clear lease metadata left behind by clients already evicted from clientsByKey
      // (e.g. awaiting RemoteSaveQueue retry backoff in finalizeClientUnlock).
      for (const meta of Array.from(this.leaseMetaByChar.values())) {
        this.clearClientLeaseMeta(meta)
      }
      this.saveSeqByCharEpoch.clear()
      this.activeUnlockKeys.clear()
      this.retirePreviousBootGames(Array.from(this.activeGameIds))
    }

    this.activeHeartbeatIntervalMs = reg.heartbeatIntervalMs
    this.activeLeaseTtlMs = reg.leaseTtlMs
    this.activeLeaseRenewIntervalMs = reg.leaseRenewIntervalMs
    this.activeLeaseSafetyMarginMs = reg.leaseSafetyMarginMs
    this.syncedEnableBattleNetEvents = reg.enableBattleNetEvents
    this.syncedLadderSeasonStart = { ...reg.ladderSeasonStart }

    const retirement = this.retirementPromise
    const schedulerSync =
      retirement !== null
        ? retirement.then(() => this.ensureSchedulerSynced())
        : this.ensureSchedulerSynced()
    void schedulerSync.catch((err: unknown) => {
      this.logger.error('game-node', 'Failed initializing WorkerScheduler on registration', {
        nodeId: this.nodeId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    this.restartTimers()
    this.sendHeartbeat()

    if (!clusterRebooted && this.clientsByKey.size > 0) {
      // Immediately validate/renew all local leases on same-boot reconnect to evict any ghost rooms.
      void this.runLeaseRenewalBatch()
    }
  }

  /**
   * Ends every game of the previous Control Plane boot. The ids leave `activeGameIds` at once
   * (heartbeats and health report zero) and stay in `retiringGameIds` until their workers have
   * closed them, which keeps their trailing events away from the new boot.
   */
  private retirePreviousBootGames(
    gameIds: readonly number[],
    targetScheduler: WorkerScheduler | null = this.scheduler,
  ): void {
    if (gameIds.length === 0) return
    const sched = targetScheduler
    for (const gid of gameIds) {
      this.retiringGameIds.add(gid)
      this.activeGameIds.delete(gid)
      this.sandboxGameIds.delete(gid)
      this.confirmedSandboxGameIds.delete(gid)
      this.pausedGameIds.delete(gid)
    }
    const previous = this.retirementPromise
    const ends = gameIds.map(async (gid) => {
      if (sched === null) return
      try {
        await sched.endGame(gid, 'kick')
      } catch {
        // Checked below through the scheduler's own view of the game.
      }
      if (sched === this.scheduler && sched.getWorkerIdForGame(gid) !== undefined) {
        // The worker did not close the game: never hand this scheduler a reused game id.
        this.schedulerNeedsReplacement = true
        this.logger.error('game-node', 'Previous-boot game did not close; scheduler will be replaced', {
          nodeId: this.nodeId,
          gameId: gid,
        })
      }
    })
    const current: Promise<void> = Promise.all([previous ?? Promise.resolve(), ...ends]).then(() => {
      if (this.retirementPromise === current) {
        this.retiringGameIds.clear()
        this.retirementPromise = null
      }
    })
    this.retirementPromise = current
  }

  /** Sends a node event unless it concerns a game of a previous Control Plane boot. */
  private emitNodeEvent(payload: NodeToControlEventPayload): boolean {
    if (
      this.retiringGameIds.size > 0 &&
      'gameId' in payload &&
      this.retiringGameIds.has(payload.gameId)
    ) {
      return false
    }
    return this.link.sendEvent(payload)
  }

  private handleControlDisconnected(): void {
    // Keep leaseWatchdogTimer running during disconnect so isolated games kick proactively!
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private createWorkerScheduler(): WorkerScheduler {
    return new WorkerScheduler({
      workerMode: this.config.workerMode,
      maxGamesPerWorker: this.config.maxGamesPerWorker,
      maxWorkers: this.config.maxWorkers,
      minWorkers: this.config.minWorkers,
      tickIntervalMs: this.config.tickIntervalMs,
      drlgBundle: this.sharedDrlg,
      enableBattleNetEvents: this.syncedEnableBattleNetEvents,
      ladderSeasonStart: { ...this.syncedLadderSeasonStart },
      emptyGameCheckIntervalMs: this.config.emptyGameCheckIntervalMs,
      ...(this.config.emptyGameInitialTimeoutMs !== undefined
        ? { emptyGameInitialTimeoutMs: this.config.emptyGameInitialTimeoutMs }
        : {}),
      ...(this.config.emptyGameTimeoutMs !== undefined
        ? { emptyGameTimeoutMs: this.config.emptyGameTimeoutMs }
        : {}),
      workerReadyTimeoutMs: this.config.workerReadyTimeoutMs,
      workerRpcTimeoutMs: this.config.workerRpcTimeoutMs,
      workerShutdownTimeoutMs: this.config.workerShutdownTimeoutMs,
      workerCrashRespawnDelayMs: this.config.workerCrashRespawnDelayMs,
      workerCrashMaxRespawnDelayMs: this.config.workerCrashMaxRespawnDelayMs,
      maxConsecutiveWorkerCrashes: this.config.maxConsecutiveWorkerCrashes,
      workerHealthyResetMs: this.config.workerHealthyResetMs,
      allowTestFaultInjection: this.config.allowTestFaultInjection,
      logger: this.logger,
      handlers: {
        onS2cBytes: (gameId, clientId, bytes) => {
          this.handleWorkerS2cBytes(gameId, clientId, bytes)
        },
        onClientRejected: (gameId, clientId, charName, code, message) => {
          this.handleWorkerClientRejected(gameId, clientId, charName, code, message)
        },
        onClientDisconnected: (gameId, clientId, charName, accountName, leaveGameFired) => {
          this.handleWorkerClientDisconnected(gameId, clientId, charName, accountName, leaveGameFired)
        },
        onRealmCallback: (workerId, payload) => {
          this.handleWorkerRealmCallback(workerId, payload)
        },
        onRoomControlState: (gameId, paused, sandbox, locked, maxPlayers, slowMo) => {
          this.handleWorkerRoomControlState(gameId, paused, sandbox, locked, maxPlayers, slowMo)
        },
        onWorldEventSojSold: (event) => {
          this.handleWorkerWorldEventSojSold(event)
        },
        onInGameWhisper: (event) => {
          this.handleWorkerInGameWhisper(event)
        },
        onGameClosed: (workerId, gameId, info) => {
          this.handleWorkerGameClosed(workerId, gameId, info)
        },
        onWorkerCrash: (event) => {
          this.handleWorkerCrash(event)
        },
      },
    })
  }

  private ensureSchedulerSynced(): Promise<WorkerScheduler> {
    if (this.shuttingDown) {
      return Promise.reject(new RealmDomainError('SERVER_FULL', 'Game node is shutting down', 503))
    }
    const targetSig = `${this.syncedEnableBattleNetEvents}:${this.syncedLadderSeasonStart.lo}:${this.syncedLadderSeasonStart.hi}`
    if (this.schedulerReadyPromise !== null && this.schedulerConfigSig === targetSig) {
      return this.schedulerReadyPromise
    }
    if (
      this.scheduler !== null &&
      this.schedulerConfigSig === targetSig &&
      !this.schedulerNeedsReplacement
    ) {
      return Promise.resolve(this.scheduler)
    }
    if (this.scheduler !== null && this.activeGameIds.size > 0) {
      // Do not tear down an active scheduler while live rooms are ticking.
      return Promise.resolve(this.scheduler)
    }
    this.schedulerNeedsReplacement = false

    const prevScheduler = this.scheduler
    const prevReady = this.schedulerReadyPromise
    this.scheduler = null
    this.schedulerConfigSig = targetSig
    let initPromise!: Promise<WorkerScheduler>
    initPromise = (async (): Promise<WorkerScheduler> => {
      let unpublished: WorkerScheduler | null = null
      try {
        let yielded = false
        let toShutdown = prevScheduler
        if (toShutdown === null && prevReady !== null) {
          yielded = true
          toShutdown = await prevReady.catch(() => null)
        }
        if (toShutdown !== null) {
          yielded = true
          await toShutdown.shutdown().catch(() => {})
        }
        if (this.shuttingDown || (yielded && this.schedulerReadyPromise !== initPromise)) {
          throw new RealmDomainError('SERVER_FULL', 'Game node scheduler startup superseded', 503)
        }
        const next = this.createWorkerScheduler()
        unpublished = next
        const injectedFailure = this.nextSchedulerStartFailure
        if (injectedFailure !== null) {
          this.nextSchedulerStartFailure = null
          await defaultSleep(injectedFailure.delayMs)
          throw new Error(injectedFailure.message)
        }
        await next.start()
        if (this.shuttingDown || this.schedulerReadyPromise !== initPromise) {
          throw new RealmDomainError('SERVER_FULL', 'Game node scheduler startup superseded', 503)
        }
        unpublished = null
        this.scheduler = next
        this.schedulerReadyPromise = null
        return next
      } catch (err) {
        if (unpublished !== null) {
          // A scheduler that failed to start (or was superseded) may already own worker shards.
          await unpublished.shutdown().catch(() => {})
        }
        if (this.schedulerReadyPromise === initPromise) {
          this.schedulerConfigSig = null
          this.schedulerReadyPromise = null
        }
        throw err
      }
    })()
    this.schedulerReadyPromise = initPromise
    return initPromise
  }

  private restartTimers(): void {
    this.stopTimers()
    if (this.shuttingDown) return

    this.heartbeatTimer = setInterval(() => {
      if (!this.shuttingDown) this.sendHeartbeat()
    }, this.activeHeartbeatIntervalMs)
    if (typeof this.heartbeatTimer === 'object' && 'unref' in this.heartbeatTimer) {
      this.heartbeatTimer.unref()
    }

    this.leaseRenewTimer = setInterval(() => {
      if (!this.shuttingDown) {
        void this.runLeaseRenewalBatch()
      }
    }, this.activeLeaseRenewIntervalMs)
    if (typeof this.leaseRenewTimer === 'object' && 'unref' in this.leaseRenewTimer) {
      this.leaseRenewTimer.unref()
    }

    const watchdogCadenceMs = Math.min(
      500,
      Math.max(50, Math.floor(this.activeLeaseSafetyMarginMs / 4)),
    )
    this.leaseWatchdogTimer = setInterval(() => {
      if (!this.shuttingDown) {
        this.runMonotonicLeaseWatchdog()
      }
    }, watchdogCadenceMs)
    if (typeof this.leaseWatchdogTimer === 'object' && 'unref' in this.leaseWatchdogTimer) {
      this.leaseWatchdogTimer.unref()
    }
  }

  private stopTimers(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.leaseRenewTimer !== null) {
      clearInterval(this.leaseRenewTimer)
      this.leaseRenewTimer = null
    }
    if (this.leaseWatchdogTimer !== null) {
      clearInterval(this.leaseWatchdogTimer)
      this.leaseWatchdogTimer = null
    }
  }

  private sendHeartbeat(): void {
    if (!this.link.isConnected) return
    const workers = this.scheduler?.getWorkerStats() ?? []
    const retiredHistogram = this.scheduler?.getRetiredTickHistogram() ?? createEmptyTickHistogram()
    const merged = mergeTickHistograms([
      retiredHistogram,
      ...workers.map((w) => w.histogram),
    ])
    const mem = process.memoryUsage()
    this.emitNodeEvent({
      event: 'heartbeat',
      activeGames: this.activeGameIds.size,
      activeClients: this.clientsByKey.size,
      draining: this.draining,
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      tickAvgMs: merged.avgMs,
      tickP95Ms: merged.p95Ms,
      tickP99Ms: merged.p99Ms,
      workers,
      retiredHistogram,
    })
  }

  // ─── Batch Lease Renewal & Monotonic Active-Kick Watchdog (Audit I7) ───────

  private async runLeaseRenewalBatch(): Promise<void> {
    if (this.leaseRenewInProgress || this.shuttingDown || !this.link.isConnected) return
    const leases: RemoteRenewLeaseItem[] = []
    for (const entry of this.clientsByKey.values()) {
      // Include active AND `inGrace` (#2200) clients so leases never expire during 30s reconnects!
      if (entry.fenced || entry.disconnecting) continue
      leases.push({
        charName: entry.charName,
        lockToken: entry.lockToken,
        fencingEpoch: entry.fencingEpoch,
        gameId: entry.gameId,
        clientId: entry.clientId,
      })
    }
    if (leases.length === 0) return

    this.leaseRenewInProgress = true
    try {
      // Anchor monotonic deadline BEFORE sending renew_leases (skew-proof conservative bound).
      const reqStartMono = performance.now()
      const res = await this.link.callControlRpc('renew_leases', { leases })
      const byCharKey = new Map<string, RemoteRenewLeaseItem>()
      for (const item of leases) {
        byCharKey.set(canonicalRealmKey(item.charName), item)
      }
      // Rooms whose lease the Control Plane no longer knows at all (room or client entry gone).
      const disownedGames = new Set<number>()
      for (const itemRes of res.results) {
        const reqItem = byCharKey.get(canonicalRealmKey(itemRes.charName))
        if (reqItem === undefined) continue
        const entry = this.clientsByKey.get(makeClientKey(reqItem.gameId, reqItem.clientId))
        if (
          entry === undefined ||
          entry.lockToken !== reqItem.lockToken ||
          entry.fencingEpoch !== reqItem.fencingEpoch
        ) {
          continue
        }
        if (itemRes.ok) {
          const ttlMs = itemRes.leaseTtlMs ?? entry.leaseTtlMs ?? this.activeLeaseTtlMs
          entry.leaseTtlMs = ttlMs
          const newDeadline = reqStartMono + ttlMs
          if (newDeadline > entry.localLeaseDeadlineMs) {
            entry.localLeaseDeadlineMs = newDeadline
          }
        } else if (itemRes.code === 'ADMIN_HOLD') {
          // Graceful forced kick preserving final save & sending client_left_unlock for in-place admin handoff.
          this.handleAdminHoldKick(entry)
        } else if (
          itemRes.code === 'STALE_EPOCH' ||
          itemRes.code === 'LOCK_TOKEN_MISMATCH' ||
          itemRes.code === 'LOCK_MISSING' ||
          itemRes.code === 'NODE_MISMATCH'
        ) {
          // Single-client fencing: kick ONLY this client, never tearing down the room!
          this.handleSingleClientFenced(
            entry.gameId,
            entry.clientId,
            entry.charName,
            entry.lockToken,
            entry.fencingEpoch,
            itemRes.code,
            `Lease renewal rejected (${itemRes.code})`,
          )
          if (itemRes.code === 'LOCK_MISSING' || itemRes.code === 'NODE_MISMATCH') {
            disownedGames.add(entry.gameId)
          }
        }
      }
      // A room the Control Plane has forgotten (for example after it marked this node offline)
      // can never be ended remotely. Once its last client is fenced, end it here instead of
      // leaving it to occupy capacity until the empty-room linger expires.
      this.endRoomsWithoutLiveClients(
        disownedGames,
        'Stopping room the Control Plane no longer tracks after its last client was fenced',
      )
    } catch (err) {
      this.logger.warn('game-node', 'Batch lease renewal RPC failed', {
        nodeId: this.nodeId,
        leaseCount: leases.length,
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      this.leaseRenewInProgress = false
    }
  }

  private runMonotonicLeaseWatchdog(): void {
    if (this.clientsByKey.size === 0) return
    const nowMono = performance.now()
    const affectedGames = new Set<number>()

    for (const entry of Array.from(this.clientsByKey.values())) {
      if (entry.fenced || entry.disconnecting) continue
      const remainingMs = entry.localLeaseDeadlineMs - nowMono
      if (remainingMs <= this.activeLeaseSafetyMarginMs) {
        entry.fenced = true
        this.clearClientTimers(entry)
        entry.socketClosed = true
        entry.disconnecting = true
        affectedGames.add(entry.gameId)

        this.logger.error('game-node', 'LEASE_EXPIRY_ACTIVE_KICK: evicting client before lease expiration', {
          alert: 'LEASE_EXPIRY_ACTIVE_KICK',
          nodeId: this.nodeId,
          gameId: entry.gameId,
          clientId: entry.clientId,
          charName: entry.charName,
          fencingEpoch: entry.fencingEpoch,
          remainingMs: Math.round(remainingMs),
        })

        this.emitNodeEvent({
          event: 'lease_kicked',
          gameId: entry.gameId,
          clientId: entry.clientId,
          charName: entry.charName,
          lockToken: entry.lockToken,
          fencingEpoch: entry.fencingEpoch,
          reason: 'LEASE_EXPIRY_ACTIVE_KICK',
        })

        this.removeClientFromMaps(entry)
        this.clearClientLeaseMeta(entry)
        entry.sink.close(4010, 'Cluster lease expired', true)
        void this.scheduler?.kickClient(entry.gameId, entry.clientId).catch(() => {})
      }
    }

    // Stop isolated rooms whose clients have all been evicted due to lease expiry.
    this.endRoomsWithoutLiveClients(
      affectedGames,
      'Stopping isolated room after lease expiry active kick',
    )
  }

  /** Ends each listed room that is still active here and has no unfenced, connected client left. */
  private endRoomsWithoutLiveClients(gameIds: Iterable<number>, logMessage: string): void {
    for (const gid of gameIds) {
      if (!this.activeGameIds.has(gid)) continue
      let hasLiveClients = false
      for (const c of this.clientsByKey.values()) {
        if (c.gameId === gid && !c.fenced && !c.disconnecting) {
          hasLiveClients = true
          break
        }
      }
      if (hasLiveClients) continue
      this.logger.warn('game-node', logMessage, {
        nodeId: this.nodeId,
        gameId: gid,
      })
      void this.scheduler?.endGame(gid, 'kick').catch(() => {})
    }
  }

  private handleAdminHoldKick(entry: RemoteLocalClientEntry): void {
    if (entry.fenced || entry.disconnecting) return
    this.clearClientTimers(entry)
    entry.socketClosed = true
    entry.disconnecting = true
    this.logger.info('game-node', 'Kicking client gracefully for pending ADMIN_HOLD handoff', {
      nodeId: this.nodeId,
      gameId: entry.gameId,
      clientId: entry.clientId,
      charName: entry.charName,
      fencingEpoch: entry.fencingEpoch,
    })
    entry.sink.close(4010, 'ADMIN_HOLD', true)
    const sched = this.scheduler
    if (sched !== null) {
      void sched
        .kickClient(entry.gameId, entry.clientId)
        .then((kicked) => {
          if (!kicked) {
            this.removeClientFromMaps(entry)
          }
          if (entry.unlockPromise === null) {
            void this.finalizeClientUnlock(entry, 'admin_hold')
          }
        })
        .catch(() => {
          this.removeClientFromMaps(entry)
          if (entry.unlockPromise === null) {
            void this.finalizeClientUnlock(entry, 'admin_hold')
          }
        })
    } else {
      this.removeClientFromMaps(entry)
      void this.finalizeClientUnlock(entry, 'admin_hold')
    }
  }

  private handleSingleClientFenced(
    gameId: number,
    clientId: number,
    charName: string,
    lockToken: string,
    fencingEpoch: number,
    code: string,
    message: string,
  ): void {
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (
      entry === undefined ||
      entry.fenced ||
      entry.gameId !== gameId ||
      entry.lockToken !== lockToken ||
      entry.fencingEpoch !== fencingEpoch
    ) {
      // Clean only matching stale lease metadata; never touch a newer session for the same character.
      const charKey = canonicalRealmKey(charName)
      const meta = this.leaseMetaByChar.get(charKey)
      if (
        meta !== undefined &&
        meta.gameId === gameId &&
        meta.lockToken === lockToken &&
        meta.fencingEpoch === fencingEpoch
      ) {
        this.leaseMetaByChar.delete(charKey)
        this.saveSeqByCharEpoch.delete(makeCharEpochKey(charKey, fencingEpoch))
        this.saveQueue.wakeRetries(charName)
      }
      return
    }
    entry.fenced = true
    this.clearClientTimers(entry)
    entry.socketClosed = true
    entry.disconnecting = true
    this.logger.warn('game-node', 'Fencing and kicking single client after Control Plane rejection', {
      nodeId: this.nodeId,
      gameId: entry.gameId,
      clientId: entry.clientId,
      charName: entry.charName,
      fencingEpoch: entry.fencingEpoch,
      code,
      reason: message,
    })
    this.removeClientFromMaps(entry)
    this.clearClientLeaseMeta(entry)
    entry.sink.close(4010, code, true)
    void this.scheduler?.kickClient(entry.gameId, entry.clientId).catch(() => {})
  }

  // ─── GameWsBackend Implementation ──────────────────────────────────────────

  async acceptGameWsHello(
    hello: RealmGameHelloC2s,
    address: string,
  ): Promise<AcceptedGameWsHello> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Game node is shutting down', 503)
    }
    if (!this.link.isConnected) {
      throw new RealmDomainError('SERVER_FULL', 'Game node is disconnected from Control Plane', 503)
    }

    const bootId = this.lastClusterBootId
    // Anchor monotonic clock BEFORE sending validate_join_hello (skew-proof conservative bound).
    const reqStartMono = performance.now()
    const res = await this.link.callControlRpc('validate_join_hello', {
      hello,
      clientIp: address,
    })

    if (
      this.shuttingDown ||
      this.lastClusterBootId !== bootId ||
      !this.activeGameIds.has(res.gameId)
    ) {
      if (this.lastClusterBootId === bootId) {
        await this.trackInFlightUnlock(
          this.link
            .callControlRpc('client_cancel_join', {
              gameId: res.gameId,
              clientId: res.clientId,
              charName: res.charName,
              lockToken: res.lockToken,
              fencingEpoch: res.fencingEpoch,
            })
            .then(
              () => {},
              () => {},
            ),
        )
      }
      const rebootedOrStopping = this.shuttingDown || this.lastClusterBootId !== bootId
      throw new RealmDomainError(
        rebootedOrStopping ? 'SERVER_FULL' : 'GAME_NOT_FOUND',
        this.shuttingDown
          ? 'Game node is shutting down'
          : this.lastClusterBootId !== bootId
            ? 'Control Plane restarted during join'
            : 'Game is no longer active on this node',
        rebootedOrStopping ? 503 : 404,
      )
    }

    const d2sBytes = decodeBytesBase64(res.d2sBase64)
    const leaseTtlMs = res.leaseTtlMs > 0 ? res.leaseTtlMs : this.activeLeaseTtlMs
    const localLeaseDeadlineMs = reqStartMono + leaseTtlMs

    if (res.paused) {
      this.pausedGameIds.add(res.gameId)
    } else {
      this.pausedGameIds.delete(res.gameId)
    }
    if (res.sandbox) {
      this.sandboxGameIds.add(res.gameId)
      this.confirmedSandboxGameIds.add(res.gameId)
    }

    const key = makeClientKey(res.gameId, res.clientId)
    const pending: PendingRemoteAcceptEntry = {
      gameId: res.gameId,
      clientId: res.clientId,
      charName: res.charName,
      accountName: res.accountName,
      charClass: res.charClass,
      gameToken: res.gameToken,
      playerData: res.playerData,
      lockToken: res.lockToken,
      fencingEpoch: res.fencingEpoch,
      localLeaseDeadlineMs,
      leaseTtlMs,
      playerInfoFileTime: res.playerInfoFileTime,
      d2sBytes,
      cancelled: false,
      cancelPromise: null,
    }
    this.pendingAcceptByKey.set(key, pending)

    const cancelBeforeAttach = (): Promise<void> => {
      if (pending.cancelPromise !== null) return pending.cancelPromise
      pending.cancelled = true
      pending.d2sBytes = null
      if (this.pendingAcceptByKey.get(key) === pending) {
        this.pendingAcceptByKey.delete(key)
      }
      if (this.lastClusterBootId !== bootId) {
        pending.cancelPromise = Promise.resolve()
        return pending.cancelPromise
      }
      pending.cancelPromise = this.trackInFlightUnlock(
        this.link
          .callControlRpc('client_cancel_join', {
            gameId: pending.gameId,
            clientId: pending.clientId,
            charName: pending.charName,
            lockToken: pending.lockToken,
            fencingEpoch: pending.fencingEpoch,
          })
          .then(
            () => {},
            () => {},
          ),
      )
      return pending.cancelPromise
    }

    const workerId = this.scheduler?.getWorkerIdForGame(res.gameId) ?? 0
    return {
      gameId: res.gameId,
      clientId: res.clientId,
      workerId,
      ticket: {
        gameId: res.gameId,
        gameName: '',
        gameToken: res.gameToken,
        gameSessionId: hello.gameSessionId,
        gameSessionIdBytes: uuidStringToBytes(hello.gameSessionId),
        charName: res.charName,
        accountName: res.accountName,
        playerData: res.playerData,
        createdAt: Date.now(),
        expiresAt: res.leaseExpiresAt,
      },
      charClass: res.charClass,
      address,
      lockToken: res.lockToken,
      cancelBeforeAttach,
    }
  }

  async attachGameClient(accepted: AcceptedGameWsHello, sink: GameClientWsSink): Promise<void> {
    const key = makeClientKey(accepted.gameId, accepted.clientId)
    const pending = this.pendingAcceptByKey.get(key)
    const sched = this.scheduler

    if (
      this.shuttingDown ||
      sched === null ||
      pending === undefined ||
      pending.cancelled ||
      pending.lockToken !== accepted.lockToken ||
      !this.activeGameIds.has(accepted.gameId)
    ) {
      await accepted.cancelBeforeAttach()
      throw new RealmDomainError(
        this.shuttingDown ? 'SERVER_FULL' : 'GAME_NOT_FOUND',
        this.shuttingDown ? 'Game node is shutting down' : 'Game is no longer active',
        this.shuttingDown ? 503 : 404,
      )
    }

    this.pendingAcceptByKey.delete(key)
    const charKey = canonicalRealmKey(pending.charName)
    const entry: RemoteLocalClientEntry = {
      gameId: pending.gameId,
      clientId: pending.clientId,
      charName: pending.charName,
      accountName: pending.accountName,
      charClass: pending.charClass,
      gameToken: pending.gameToken,
      playerData: pending.playerData,
      address: accepted.address,
      lockToken: pending.lockToken,
      fencingEpoch: pending.fencingEpoch,
      localLeaseDeadlineMs: pending.localLeaseDeadlineMs,
      leaseTtlMs: pending.leaseTtlMs,
      cachedD2sBytes: pending.d2sBytes,
      cachedPlayerInfoFileTime: pending.playerInfoFileTime,
      attachedToWorker: false,
      entered: false,
      socketClosed: false,
      inGrace: false,
      disconnectedAt: null,
      graceTimer: null,
      logonTimer: null,
      disconnecting: false,
      fenced: false,
      unlockPromise: null,
      sink,
    }
    pending.d2sBytes = null

    this.clientsByKey.set(key, entry)
    this.clientByChar.set(charKey, entry)
    this.leaseMetaByChar.set(charKey, {
      gameId: entry.gameId,
      clientId: entry.clientId,
      charName: entry.charName,
      accountName: entry.accountName,
      lockToken: entry.lockToken,
      fencingEpoch: entry.fencingEpoch,
    })

    try {
      await sched.attachClient(entry.gameId, {
        clientId: entry.clientId,
        charName: entry.charName,
        accountName: entry.accountName,
        charClass: entry.charClass,
        gameToken: entry.gameToken,
        playerData: entry.playerData,
        address: entry.address,
      })
      entry.attachedToWorker = true

      if (entry.socketClosed || entry.disconnecting || this.shuttingDown || !this.activeGameIds.has(entry.gameId)) {
        this.clearClientTimers(entry)
        entry.disconnecting = true
        const sent = sched.disconnectClient(entry.gameId, entry.clientId)
        if (!sent) {
          this.removeClientFromMaps(entry)
          await this.finalizeClientUnlock(entry, 'attach_aborted')
          entry.sink.close(1000, 'Disconnected from game', false)
        }
        return
      }

      if (this.pausedGameIds.has(entry.gameId) || this.sandboxGameIds.has(entry.gameId)) {
        entry.sink.sendControl?.({
          paused: this.pausedGameIds.has(entry.gameId),
          sandbox: this.sandboxGameIds.has(entry.gameId),
        })
      }

      if (!entry.entered && this.clientsByKey.get(key) === entry) {
        entry.logonTimer = setTimeout(() => {
          entry.logonTimer = null
          if (!entry.entered && this.clientsByKey.get(key) === entry) {
            this.logger.warn('game-node', 'Client timed out before completing C2S 0x68/0x6B logon', {
              nodeId: this.nodeId,
              gameId: entry.gameId,
              clientId: entry.clientId,
              charName: entry.charName,
            })
            this.clearClientTimers(entry)
            entry.disconnecting = true
            entry.sink.close(4001, 'D2GS logon timeout', false)
            const sent = this.scheduler?.disconnectClient(entry.gameId, entry.clientId) ?? false
            if (!sent) {
              this.removeClientFromMaps(entry)
              void this.finalizeClientUnlock(entry, 'logon_timeout')
            }
          }
        }, this.config.c2sLogonTimeoutMs)
      }
    } catch (err) {
      entry.cachedD2sBytes = null
      this.removeClientFromMaps(entry)
      await this.finalizeClientUnlock(entry, 'attach_failed')
      throw err
    }
  }

  forwardClientC2s(gameId: number, clientId: number, bytes: Uint8Array): void {
    this.scheduler?.sendC2sBytes(gameId, clientId, bytes)
  }

  handleClientSocketClosed(
    gameId: number,
    clientId: number,
    opts?: { readonly abnormal?: boolean | undefined },
  ): boolean {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return false
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
    if (!entry.attachedToWorker) {
      this.clearClientTimers(entry)
      entry.socketClosed = true
      entry.disconnecting = true
      return false
    }

    const graceMs = this.config.limits.sessionResumeGraceMs
    const canEnterGrace =
      opts?.abnormal === true &&
      graceMs > 0 &&
      !this.shuttingDown &&
      entry.entered &&
      entry.attachedToWorker &&
      !entry.disconnecting &&
      !entry.fenced &&
      this.activeGameIds.has(gameId)

    if (canEnterGrace) {
      if (!entry.inGrace) {
        entry.socketClosed = true
        entry.inGrace = true
        entry.disconnectedAt = Date.now()
        entry.graceTimer = setTimeout(() => {
          this.handleGraceTimeout(entry)
        }, graceMs)
        this.logger.info('game-node', 'Client entered session resume grace window', {
          nodeId: this.nodeId,
          gameId,
          clientId,
          charName: entry.charName,
          graceMs,
        })
      }
      return true
    }

    this.clearClientTimers(entry)
    entry.socketClosed = true
    entry.disconnecting = true
    const sent = this.scheduler?.disconnectClient(gameId, clientId) ?? false
    if (!sent) {
      this.removeClientFromMaps(entry)
      void this.finalizeClientUnlock(entry, 'socket_closed')
    }
    return false
  }

  private handleGraceTimeout(entry: RemoteLocalClientEntry): void {
    const key = makeClientKey(entry.gameId, entry.clientId)
    if (this.clientsByKey.get(key) !== entry || !entry.inGrace || entry.disconnecting) {
      return
    }
    this.clearClientTimers(entry)
    entry.socketClosed = true
    entry.disconnecting = true
    this.logger.info('game-node', 'Session resume grace window expired; disconnecting character', {
      nodeId: this.nodeId,
      gameId: entry.gameId,
      clientId: entry.clientId,
      charName: entry.charName,
    })
    entry.sink.close(4008, 'Session resume grace expired', false)
    const sent = this.scheduler?.disconnectClient(entry.gameId, entry.clientId) ?? false
    if (!sent) {
      this.removeClientFromMaps(entry)
      void this.finalizeClientUnlock(entry, 'grace_expired')
    }
  }

  async authenticateResumeAccount(
    sessionToken: string,
  ): Promise<{ readonly accountName: string }> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Game node is shutting down', 503)
    }
    if (!this.link.isConnected) {
      throw new RealmDomainError('SERVER_FULL', 'Game node is disconnected from Control Plane', 503)
    }
    // Audit C5: 1-arg validate_resume_auth preserves #2200 anti-DoS ordering identically.
    const res = await this.link.callControlRpc('validate_resume_auth', { sessionToken })
    return { accountName: res.accountName }
  }

  canResumeClient(gameId: number, clientId: number): boolean {
    if (this.shuttingDown) return false
    if (!this.activeGameIds.has(gameId)) return false
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) return false
    if (!entry.entered || !entry.attachedToWorker) return false
    if (entry.disconnecting || entry.fenced) return false
    if (entry.socketClosed && !entry.inGrace) return false
    return true
  }

  markClientResumed(
    gameId: number,
    clientId: number,
    address?: string,
  ):
    | { readonly ok: true; readonly paused: boolean; readonly sandbox: boolean }
    | { readonly ok: false } {
    if (!this.canResumeClient(gameId, clientId)) {
      return { ok: false }
    }
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) {
      return { ok: false }
    }
    this.clearGraceState(entry)
    entry.socketClosed = false
    if (address !== undefined && address.length > 0) {
      entry.address = address
    }
    this.logger.info('game-node', 'Resumed remote game client session', {
      nodeId: this.nodeId,
      gameId,
      clientId,
      charName: entry.charName,
    })
    return {
      ok: true,
      paused: this.pausedGameIds.has(gameId),
      sandbox: this.sandboxGameIds.has(gameId),
    }
  }

  abortClientGrace(gameId: number, clientId: number, reason: string, closeCode = 4009): void {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return
    this.clearClientTimers(entry)
    if (entry.disconnecting) {
      entry.sink.close(closeCode, reason, false)
      return
    }
    entry.socketClosed = true
    entry.disconnecting = true
    entry.sink.close(closeCode, reason, false)
    const sent = this.scheduler?.disconnectClient(gameId, clientId) ?? false
    if (!sent) {
      this.removeClientFromMaps(entry)
      void this.finalizeClientUnlock(entry, 'abort_grace')
    }
  }

  // ─── Local Worker Callbacks ────────────────────────────────────────────────

  private handleWorkerS2cBytes(gameId: number, clientId: number, bytes: Uint8Array): void {
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) return
    entry.sink.sendS2c(bytes)
  }

  private handleWorkerClientRejected(
    gameId: number,
    clientId: number,
    charName: string,
    code: string,
    message: string,
  ): void {
    this.logger.warn('game-node', 'Rejected D2GS client packet', {
      nodeId: this.nodeId,
      gameId,
      clientId,
      charName,
      code,
      reason: message,
    })
    const entry = this.clientsByKey.get(makeClientKey(gameId, clientId))
    if (entry === undefined) return
    this.clearClientTimers(entry)
    entry.disconnecting = true
    entry.sink.close(4002, code, false)
  }

  private handleWorkerClientDisconnected(
    gameId: number,
    clientId: number,
    charName: string,
    _accountName: string,
    _leaveGameFired: boolean,
  ): void {
    const key = makeClientKey(gameId, clientId)
    const entry = this.clientsByKey.get(key)
    if (entry === undefined) return
    this.clearClientTimers(entry)
    entry.disconnecting = true
    this.removeClientFromMaps(entry)
    void this.finalizeClientUnlock(entry, 'disconnect')
    entry.sink.close(1000, 'Disconnected from game', true)
  }

  private handleWorkerRealmCallback(workerId: number, payload: WorkerRealmCallbackPayload): void {
    switch (payload.cb) {
      case 'get_char': {
        const entry = this.clientsByKey.get(makeClientKey(payload.gameId, payload.clientId))
        if (entry === undefined) return
        const bytes = entry.cachedD2sBytes
        // Immediately drop cached bytes from RAM once delivered to the local worker (zero retention).
        entry.cachedD2sBytes = null
        this.scheduler?.deliverCharacter(
          entry.gameId,
          entry.clientId,
          payload.playerData,
          entry.cachedPlayerInfoFileTime,
          bytes,
        )
        break
      }
      case 'save_char': {
        if (this.sandboxGameIds.has(payload.gameId)) {
          this.logger.info('game-node', 'Suppressed save_char callback for sandboxed game', {
            nodeId: this.nodeId,
            gameId: payload.gameId,
            charName: payload.charName,
            reason: payload.reason,
          })
          break
        }
        const charKey = canonicalRealmKey(payload.charName)
        const activeEntry = this.clientByChar.get(charKey)
        if (activeEntry !== undefined && activeEntry.gameId === payload.gameId && activeEntry.fenced) {
          this.logger.warn('game-node', 'Suppressed save_char for already-fenced client', {
            nodeId: this.nodeId,
            gameId: payload.gameId,
            charName: payload.charName,
          })
          break
        }
        const leaseMeta =
          activeEntry !== undefined && activeEntry.gameId === payload.gameId
            ? activeEntry
            : this.leaseMetaByChar.get(charKey)
        if (leaseMeta === undefined || leaseMeta.gameId !== payload.gameId) {
          this.logger.warn('game-node', 'Missing lease metadata for save_char; dropping stale save', {
            nodeId: this.nodeId,
            gameId: payload.gameId,
            charName: payload.charName,
          })
          break
        }
        const seqKey = makeCharEpochKey(charKey, leaseMeta.fencingEpoch)
        const nextSeq = (this.saveSeqByCharEpoch.get(seqKey) ?? 0) + 1
        this.saveSeqByCharEpoch.set(seqKey, nextSeq)
        void this.saveQueue.enqueue({
          gameId: payload.gameId,
          clientId: leaseMeta.clientId,
          charName: payload.charName,
          accountName: payload.accountName,
          lockToken: leaseMeta.lockToken,
          fencingEpoch: leaseMeta.fencingEpoch,
          saveSeq: nextSeq,
          reason: payload.reason,
          d2sBytes: payload.d2sBytes,
        })
        break
      }
      case 'save_unchanged': {
        this.emitNodeEvent({
          event: 'save_unchanged',
          workerId,
          gameId: payload.gameId,
          charName: payload.charName,
          accountName: payload.accountName,
        })
        break
      }
      case 'unlock_char': {
        const entry = this.clientByChar.get(canonicalRealmKey(payload.info.charName))
        if (entry !== undefined && entry.gameId === payload.gameId) {
          void this.finalizeClientUnlock(entry, 'unlock_char')
        }
        break
      }
      case 'enter_game': {
        const charKey = canonicalRealmKey(payload.info.charName)
        const byChar = this.clientByChar.get(charKey)
        const entry =
          this.clientsByKey.get(makeClientKey(payload.gameId, payload.clientId)) ??
          (byChar !== undefined && byChar.gameId === payload.gameId ? byChar : undefined)
        if (entry !== undefined) {
          if (entry.logonTimer !== null) {
            clearTimeout(entry.logonTimer)
            entry.logonTimer = null
          }
          entry.entered = true
        }
        this.emitNodeEvent({
          event: 'enter_game',
          workerId,
          gameId: payload.gameId,
          clientId: payload.clientId,
          accountName: payload.accountName,
          areaId: payload.areaId,
          info: payload.info,
        })
        break
      }
      case 'leave_game': {
        const charKey = canonicalRealmKey(payload.info.charName)
        const byChar = this.clientByChar.get(charKey)
        const entry =
          this.clientsByKey.get(makeClientKey(payload.gameId, payload.info.clientId)) ??
          (byChar !== undefined && byChar.gameId === payload.gameId ? byChar : undefined)
        if (entry !== undefined) {
          this.clearClientTimers(entry)
          entry.disconnecting = true
          void this.finalizeClientUnlock(entry, 'leave_game')
        }
        this.emitNodeEvent({
          event: 'leave_game',
          workerId,
          gameId: payload.gameId,
          info: payload.info,
        })
        break
      }
      case 'update_ladder': {
        if (this.sandboxGameIds.has(payload.gameId)) {
          break
        }
        this.emitNodeEvent({
          event: 'update_ladder',
          workerId,
          gameId: payload.gameId,
          info: payload.info,
        })
        break
      }
      case 'level_up': {
        this.emitNodeEvent({
          event: 'level_up',
          workerId,
          gameId: payload.gameId,
          info: payload.info,
        })
        break
      }
    }
  }

  private handleWorkerRoomControlState(
    gameId: number,
    paused: boolean,
    sandbox: boolean,
    locked?: boolean,
    maxPlayers?: number,
    slowMo?: boolean,
  ): void {
    if (paused) {
      this.pausedGameIds.add(gameId)
    } else {
      this.pausedGameIds.delete(gameId)
    }
    if (sandbox) {
      // Monotonic local sandbox latch: once confirmed ON, never cleared while room is alive.
      this.sandboxGameIds.add(gameId)
      this.confirmedSandboxGameIds.add(gameId)
    }
    const effectiveSandbox = this.sandboxGameIds.has(gameId)
    for (const entry of this.clientsByKey.values()) {
      if (entry.gameId === gameId) {
        entry.sink.sendControl?.({ paused, sandbox: effectiveSandbox })
      }
    }
    this.emitNodeEvent({
      event: 'room_control_state',
      gameId,
      paused,
      sandbox: effectiveSandbox,
      ...(locked !== undefined ? { locked } : {}),
      ...(maxPlayers !== undefined ? { maxPlayers } : {}),
      ...(slowMo !== undefined ? { slowMo } : {}),
    })
  }

  private handleWorkerWorldEventSojSold(event: WorkerSojSoldEvent): void {
    this.emitNodeEvent({
      event: 'world_event_soj_sold',
      ...event,
    })
  }

  private handleWorkerInGameWhisper(event: WorkerInGameWhisperEvent): void {
    const entry = this.clientsByKey.get(makeClientKey(event.gameId, event.clientId))
    this.emitNodeEvent({
      event: 'ingame_whisper',
      ...event,
      clientIp: entry?.address ?? 'unknown',
    })
  }

  private handleWorkerGameClosed(
    workerId: number,
    gameId: number,
    info: D2gsRealmCloseGameInfo113c,
  ): void {
    this.activeGameIds.delete(gameId)
    this.sandboxGameIds.delete(gameId)
    this.confirmedSandboxGameIds.delete(gameId)
    this.pausedGameIds.delete(gameId)

    for (const [key, pending] of Array.from(this.pendingAcceptByKey.entries())) {
      if (pending.gameId !== gameId) continue
      this.pendingAcceptByKey.delete(key)
      pending.cancelled = true
      pending.d2sBytes = null
      if (pending.cancelPromise === null) {
        pending.cancelPromise = this.trackInFlightUnlock(
          this.link
            .callControlRpc('client_cancel_join', {
              gameId: pending.gameId,
              clientId: pending.clientId,
              charName: pending.charName,
              lockToken: pending.lockToken,
              fencingEpoch: pending.fencingEpoch,
            })
            .then(
              () => {},
              () => {},
            ),
        )
      }
    }

    for (const entry of Array.from(this.clientsByKey.values())) {
      if (entry.gameId !== gameId) continue
      this.clearClientTimers(entry)
      entry.disconnecting = true
      this.removeClientFromMaps(entry)
      void this.finalizeClientUnlock(entry, 'game_closed')
      entry.sink.close(1000, 'Game closed', true)
    }

    this.emitNodeEvent({
      event: 'game_closed',
      workerId,
      gameId,
      info,
    })
  }

  private handleWorkerCrash(event: WorkerCrashEvent): void {
    const affected = new Set<number>(event.affectedGameIds)
    for (const gid of affected) {
      this.activeGameIds.delete(gid)
      this.sandboxGameIds.delete(gid)
      this.confirmedSandboxGameIds.delete(gid)
      this.pausedGameIds.delete(gid)
    }
    for (const [key, pending] of Array.from(this.pendingAcceptByKey.entries())) {
      if (!affected.has(pending.gameId)) continue
      this.pendingAcceptByKey.delete(key)
      pending.cancelled = true
      pending.d2sBytes = null
    }
    for (const entry of Array.from(this.clientsByKey.values())) {
      if (!affected.has(entry.gameId)) continue
      this.clearClientTimers(entry)
      entry.disconnecting = true
      this.removeClientFromMaps(entry)
      this.clearClientLeaseMeta(entry)
      entry.sink.close(1011, 'Game worker crashed', false)
    }
    this.emitNodeEvent({
      event: 'worker_crash',
      ...event,
      affectedGameIds: event.affectedGameIds.filter((gid) => !this.retiringGameIds.has(gid)),
    })
  }

  // ─── Control Plane -> Game Node RPC Handlers ───────────────────────────────

  private async handleControlRpc<M extends ControlToNodeRpcMethod>(
    method: M,
    params: ControlToNodeRpcMap[M]['req'],
  ): Promise<ControlToNodeRpcMap[M]['res']> {
    switch (method) {
      case 'create_game': {
        const p = params as ControlToNodeRpcMap['create_game']['req']
        const requestBootId = this.lastClusterBootId
        if (this.shuttingDown || this.draining) {
          throw new RealmDomainError(
            'SERVER_FULL',
            this.shuttingDown ? 'Game node is shutting down' : 'Game node is draining',
            503,
          )
        }
        let sched: WorkerScheduler
        while (true) {
          while (
            this.retirementPromise !== null &&
            this.lastClusterBootId === requestBootId &&
            !this.shuttingDown
          ) {
            // Games of a previous Control Plane boot are still closing; their ids may be reused.
            await this.retirementPromise
          }
          if (this.shuttingDown || this.draining) {
            throw new RealmDomainError(
              'SERVER_FULL',
              this.shuttingDown ? 'Game node is shutting down' : 'Game node is draining',
              503,
            )
          }
          if (this.lastClusterBootId !== requestBootId) {
            throw new RealmDomainError(
              'SERVER_FULL',
              'Control Plane restarted during create_game',
              503,
            )
          }
          sched = await this.ensureSchedulerSynced()
          if (this.shuttingDown || this.draining) {
            throw new RealmDomainError(
              'SERVER_FULL',
              this.shuttingDown ? 'Game node is shutting down' : 'Game node is draining',
              503,
            )
          }
          if (this.lastClusterBootId !== requestBootId) {
            throw new RealmDomainError(
              'SERVER_FULL',
              'Control Plane restarted during create_game',
              503,
            )
          }
          if (this.retirementPromise === null) break
        }
        if (this.activeGameIds.has(p.gameId)) {
          throw new RealmDomainError(
            'GAME_ALREADY_EXISTS',
            `Game ${p.gameId} is already active on this node`,
            409,
          )
        }
        const alreadyHostedOnSched = sched.getWorkerIdForGame(p.gameId) !== undefined
        this.activeGameIds.add(p.gameId)
        let addedToActive = !alreadyHostedOnSched
        try {
          const assigned = await sched.createGame(p)
          if (this.shuttingDown || this.lastClusterBootId !== requestBootId) {
            if (this.lastClusterBootId !== requestBootId) {
              if (sched === this.scheduler && !this.activeGameIds.has(p.gameId)) {
                this.retirePreviousBootGames([p.gameId], sched)
              } else if (sched !== this.scheduler) {
                void sched.endGame(p.gameId, 'kick').catch(() => {})
              }
            } else if (addedToActive) {
              this.activeGameIds.delete(p.gameId)
              addedToActive = false
              void sched.endGame(p.gameId, 'shutdown').catch(() => {})
            }
            throw new RealmDomainError(
              'SERVER_FULL',
              this.shuttingDown
                ? 'Game node is shutting down'
                : 'Control Plane restarted during create_game',
              503,
            )
          }
          return assigned as ControlToNodeRpcMap[M]['res']
        } catch (err) {
          if (addedToActive && this.lastClusterBootId === requestBootId) {
            this.activeGameIds.delete(p.gameId)
          }
          throw err
        }
      }
      case 'end_game': {
        const p = params as ControlToNodeRpcMap['end_game']['req']
        // Immediately cancel grace timers for every player in the closing room.
        for (const entry of this.clientsByKey.values()) {
          if (entry.gameId === p.gameId) {
            this.clearClientTimers(entry)
            entry.disconnecting = true
          }
        }
        const closed =
          this.scheduler !== null ? await this.scheduler.endGame(p.gameId, p.saveReason) : false
        // Audit C6: await RemoteSaveQueue drain for this room BEFORE replying to Control Plane!
        const drainedSaves = await this.saveQueue.waitForGame(
          p.gameId,
          Math.max(1_000, this.config.shutdownSaveTimeoutMs),
        )
        return { closed, drainedSaves } as ControlToNodeRpcMap[M]['res']
      }
      case 'kick_client': {
        const p = params as ControlToNodeRpcMap['kick_client']['req']
        const key = makeClientKey(p.gameId, p.clientId)
        const entry = this.clientsByKey.get(key)
        if (entry === undefined) {
          // Only report kicked=true if a non-fenced finalizeClientUnlock is actively emitting client_left_unlock.
          return { kicked: this.activeUnlockKeys.has(key) } as ControlToNodeRpcMap[M]['res']
        }
        this.clearClientTimers(entry)
        entry.disconnecting = true
        entry.sink.close(4003, p.reason ?? 'Kicked by administrator', true)
        const kicked =
          this.scheduler !== null ? await this.scheduler.kickClient(p.gameId, p.clientId) : false
        if (!kicked) {
          this.removeClientFromMaps(entry)
        }
        if (entry.unlockPromise === null) {
          void this.finalizeClientUnlock(entry, 'kick_client')
        }
        return { kicked: true } as ControlToNodeRpcMap[M]['res']
      }
      case 'broadcast_chat': {
        const p = params as ControlToNodeRpcMap['broadcast_chat']['req']
        const sent =
          this.scheduler !== null
            ? await this.scheduler.broadcastChat(p.gameId, p.clientId, p.message, {
                ...(p.chatType !== undefined ? { chatType: p.chatType } : {}),
                ...(p.color !== undefined ? { color: p.color } : {}),
                ...(p.senderName !== undefined ? { senderName: p.senderName } : {}),
              })
            : 0
        return { sent } as ControlToNodeRpcMap[M]['res']
      }
      case 'save_all': {
        const p = params as ControlToNodeRpcMap['save_all']['req']
        const savedCount =
          this.scheduler !== null ? await this.scheduler.saveAllPlayers(p.gameId) : 0
        return { ok: true, savedCount } as ControlToNodeRpcMap[M]['res']
      }
      case 'room_control_get': {
        const p = params as ControlToNodeRpcMap['room_control_get']['req']
        if (this.scheduler === null) {
          throw new RealmDomainError('GAME_NOT_FOUND', `Game ${p.gameId} is not active`, 404)
        }
        const snap = await this.scheduler.getRoomControls(p.gameId)
        return snap as ControlToNodeRpcMap[M]['res']
      }
      case 'room_control_exec': {
        const p = params as ControlToNodeRpcMap['room_control_exec']['req']
        if (this.scheduler === null) {
          throw new RealmDomainError('GAME_NOT_FOUND', `Game ${p.gameId} is not active`, 404)
        }
        const wasConfirmedSandbox = this.confirmedSandboxGameIds.has(p.gameId)
        const wasAlreadySandbox = wasConfirmedSandbox || this.sandboxGameIds.has(p.gameId)
        const specForLatch =
          p.command.action === 'execute'
            ? getRoomControlSpec(p.command.controlId.trim())
            : undefined
        const mayEnableSandbox =
          (p.command.action === 'set_sandbox' && p.command.enabled) ||
          (p.command.action === 'execute' &&
            p.command.enableSandbox === true &&
            specForLatch?.requiresSandbox !== false)
        if (mayEnableSandbox) {
          this.sandboxGameIds.add(p.gameId)
        }
        try {
          const res = await this.scheduler.executeRoomControl(p.gameId, p.command)
          if (res.snapshot.sandbox) {
            this.sandboxGameIds.add(p.gameId)
            this.confirmedSandboxGameIds.add(p.gameId)
          } else if (mayEnableSandbox && !this.confirmedSandboxGameIds.has(p.gameId)) {
            this.sandboxGameIds.delete(p.gameId)
          }
          return res as ControlToNodeRpcMap[M]['res']
        } catch (err) {
          const isCleanRejection =
            err instanceof RoomControlError ||
            (err instanceof RealmDomainError && err.code === 'BAD_REQUEST')
          if (
            !wasAlreadySandbox &&
            !this.confirmedSandboxGameIds.has(p.gameId) &&
            mayEnableSandbox &&
            isCleanRejection
          ) {
            this.sandboxGameIds.delete(p.gameId)
          }
          throw err
        }
      }
      case 'world_event_soj_notify': {
        const p = params as ControlToNodeRpcMap['world_event_soj_notify']['req']
        const res =
          this.scheduler !== null
            ? await this.scheduler.notifyWorldEventSoj(p.gameId, p.sojCount, p.emitS2c0x26)
            : { accepted: false, deliveredClients: 0 }
        return res as ControlToNodeRpcMap[M]['res']
      }
      case 'world_event_trigger_dclone': {
        const p = params as ControlToNodeRpcMap['world_event_trigger_dclone']['req']
        const res =
          this.scheduler !== null
            ? await this.scheduler.triggerWorldEventDclone(p.gameId, {
                ...(p.sojCount !== undefined ? { sojCount: p.sojCount } : {}),
                ...(p.forceRearm !== undefined ? { forceRearm: p.forceRearm } : {}),
                emitS2c0x26: p.emitS2c0x26,
                ...(p.allowSandbox !== undefined ? { allowSandbox: p.allowSandbox } : {}),
              })
            : { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
        return res as ControlToNodeRpcMap[M]['res']
      }
      case 'set_drain': {
        const p = params as ControlToNodeRpcMap['set_drain']['req']
        this.draining = p.enabled === true
        this.drainReason = this.draining ? (p.reason ?? null) : null
        this.logger.info('game-node', 'Updated game node drain state', {
          nodeId: this.nodeId,
          draining: this.draining,
          reason: this.drainReason,
        })
        return { draining: this.draining } as ControlToNodeRpcMap[M]['res']
      }
      case 'stats_req': {
        const workers =
          this.scheduler !== null ? await this.scheduler.refreshWorkerStats(2_000) : []
        const retiredHistogram =
          this.scheduler?.getRetiredTickHistogram() ?? createEmptyTickHistogram()
        const mem = process.memoryUsage()
        const snap: ClusterNodeStatsResponse = {
          workers,
          retiredHistogram,
          activeGames: this.activeGameIds.size,
          activeClients: this.clientsByKey.size,
          rssBytes: mem.rss,
          heapUsedBytes: mem.heapUsed,
          draining: this.draining,
        }
        return snap as ControlToNodeRpcMap[M]['res']
      }
      default:
        throw new RealmDomainError('BAD_REQUEST', `Unknown control RPC method "${String(method)}"`, 400)
    }
  }

  // ─── Internal Client Helpers & Ordered Shutdown ────────────────────────────

  private clearGraceState(entry: RemoteLocalClientEntry): void {
    entry.inGrace = false
    entry.disconnectedAt = null
    if (entry.graceTimer !== null) {
      clearTimeout(entry.graceTimer)
      entry.graceTimer = null
    }
  }

  private clearClientTimers(entry: RemoteLocalClientEntry): void {
    this.clearGraceState(entry)
    if (entry.logonTimer !== null) {
      clearTimeout(entry.logonTimer)
      entry.logonTimer = null
    }
  }

  private removeClientFromMaps(entry: RemoteLocalClientEntry): void {
    const key = makeClientKey(entry.gameId, entry.clientId)
    if (this.clientsByKey.get(key) === entry) {
      this.clientsByKey.delete(key)
    }
    const charKey = canonicalRealmKey(entry.charName)
    if (this.clientByChar.get(charKey) === entry) {
      this.clientByChar.delete(charKey)
    }
  }

  private clearClientLeaseMeta(
    entry: Pick<RemoteLocalClientEntry, 'charName' | 'lockToken' | 'fencingEpoch'>,
  ): void {
    const charKey = canonicalRealmKey(entry.charName)
    const meta = this.leaseMetaByChar.get(charKey)
    if (meta !== undefined && meta.lockToken === entry.lockToken) {
      this.leaseMetaByChar.delete(charKey)
    }
    this.saveSeqByCharEpoch.delete(makeCharEpochKey(charKey, entry.fencingEpoch))
    // Saves still waiting in retry backoff under this lease re-check it now and are abandoned.
    this.saveQueue.wakeRetries(entry.charName)
  }

  private trackInFlightUnlock(promise: Promise<void>): Promise<void> {
    this.inFlightUnlocks.add(promise)
    void promise.finally(() => {
      this.inFlightUnlocks.delete(promise)
    })
    return promise
  }

  private finalizeClientUnlock(entry: RemoteLocalClientEntry, reason: string): Promise<void> {
    if (entry.unlockPromise !== null) return entry.unlockPromise
    const unlockKey = makeClientKey(entry.gameId, entry.clientId)
    const startBootId = this.lastClusterBootId
    if (!entry.fenced) {
      this.activeUnlockKeys.add(unlockKey)
    }
    const p = (async (): Promise<void> => {
      try {
        await this.saveQueue.waitForChar(entry.charName, this.config.shutdownSaveTimeoutMs)
        const charKey = canonicalRealmKey(entry.charName)
        const leaseStillOwned = this.leaseMetaByChar.get(charKey)?.lockToken === entry.lockToken
        if (
          !entry.fenced &&
          this.link.isConnected &&
          this.lastClusterBootId === startBootId &&
          leaseStillOwned
        ) {
          await this.link
            .callControlRpc('client_left_unlock', {
              gameId: entry.gameId,
              clientId: entry.clientId,
              charName: entry.charName,
              accountName: entry.accountName,
              lockToken: entry.lockToken,
              fencingEpoch: entry.fencingEpoch,
              reason,
            })
            .catch(() => {})
        }
      } finally {
        if (this.lastClusterBootId === startBootId) {
          this.activeUnlockKeys.delete(unlockKey)
          this.clearClientLeaseMeta(entry)
        }
      }
    })()
    entry.unlockPromise = p
    return this.trackInFlightUnlock(p)
  }

  /**
   * Executes steps 1–5 of Audit C6 ordered shutdown BEFORE public WS/HTTP close and BEFORE
   * closing the outbound Control Plane link.
   */
  async drainAndShutdownWorkers(): Promise<void> {
    this.shuttingDown = true
    this.stopTimers()

    const deadlineMs = Date.now() + this.config.shutdownSaveTimeoutMs
    const remainingBudgetMs = (): number => Math.max(200, deadlineMs - Date.now())

    // Cancel any pending joins waiting to attach and track them in inFlightUnlocks.
    for (const [key, pending] of Array.from(this.pendingAcceptByKey.entries())) {
      this.pendingAcceptByKey.delete(key)
      pending.cancelled = true
      pending.d2sBytes = null
      if (pending.cancelPromise === null) {
        pending.cancelPromise = this.trackInFlightUnlock(
          this.link
            .callControlRpc('client_cancel_join', {
              gameId: pending.gameId,
              clientId: pending.clientId,
              charName: pending.charName,
              lockToken: pending.lockToken,
              fencingEpoch: pending.fencingEpoch,
            })
            .then(
              () => {},
              () => {},
            ),
        )
      }
    }

    // Cancel grace timers on all active clients before ending games.
    const lingeringClients = Array.from(this.clientsByKey.values())
    for (const entry of lingeringClients) {
      this.clearClientTimers(entry)
      entry.disconnecting = true
    }

    // 1. End all local games with reason 'shutdown' while ControlPlaneLink is STILL OPEN.
    if (this.scheduler !== null) {
      const gameIds = Array.from(this.activeGameIds)
      await Promise.allSettled(
        gameIds.map((gid) => this.scheduler!.endGame(gid, 'shutdown')),
      )
    }

    // 2. Flush RemoteSaveQueue to Control Plane while link is STILL OPEN.
    await this.saveQueue.flushAll(remainingBudgetMs())

    // 3. Send client_left_unlock for every drained character while link is STILL OPEN.
    for (const entry of lingeringClients) {
      this.removeClientFromMaps(entry)
      void this.finalizeClientUnlock(entry, 'shutdown')
    }
    if (this.inFlightUnlocks.size > 0) {
      const unlockBudget = remainingBudgetMs()
      let timer: ReturnType<typeof setTimeout> | null = null
      await Promise.race([
        Promise.allSettled(Array.from(this.inFlightUnlocks)),
        new Promise<void>((res) => {
          timer = setTimeout(res, unlockBudget)
        }),
      ])
      if (timer !== null) clearTimeout(timer)
    }

    // 4. Terminate local worker threads (including any concurrently starting scheduler).
    const pendingSched = this.schedulerReadyPromise
    this.schedulerReadyPromise = null
    this.schedulerConfigSig = null
    if (pendingSched !== null) {
      await pendingSched.catch(() => null)
    }
    if (this.scheduler !== null) {
      await this.scheduler.shutdown().catch(() => {})
      this.scheduler = null
    }
    this.activeGameIds.clear()
    this.sandboxGameIds.clear()
    this.confirmedSandboxGameIds.clear()
    this.pausedGameIds.clear()
    this.clientsByKey.clear()
    this.clientByChar.clear()
    this.leaseMetaByChar.clear()
    this.saveSeqByCharEpoch.clear()
    this.activeUnlockKeys.clear()
    this.retiringGameIds.clear()
  }

  /** Step 6 (LAST): closes outbound Control Plane WebSocket cleanly. */
  async closeControlLink(): Promise<void> {
    await this.link.close()
  }
}

// ─── Public Daemon Entrypoint ────────────────────────────────────────────────

/**
 * Starts a stateless Game Node daemon (`role: 'game-node'`), binds `/ws/game` and
 * `/ws/game/<nodeId>`, connects to the Control Plane, and returns an operational handle.
 */
export async function startGameNode(
  configInput: RealmServerConfigInput,
): Promise<GameNodeHandle> {
  const config = resolveRealmServerConfig(configInput)
  if (config.role !== 'game-node') {
    throw new RangeError(
      `startGameNode requires config.role === "game-node" (got "${config.role}")`,
    )
  }
  const cluster = config.cluster
  if (cluster === undefined || cluster.nodeId === undefined || cluster.controlUrl === undefined) {
    throw new RangeError(
      'startGameNode requires cluster.nodeId, cluster.controlUrl, and cluster.secret',
    )
  }

  const startedAt = Date.now()
  const nodeId = cluster.nodeId
  const nodeBootId = `node-${nodeId}-${process.pid}-${startedAt}-${randomUUID()}`

  const logger = new RealmLogger({
    level: config.logLevel,
    ...(config.logSink !== undefined ? { sink: config.logSink } : {}),
  })

  if (config.tls === false && !isLoopbackBindHost(config.host)) {
    logger.warn(
      'game-node',
      'Plaintext HTTP/WS enabled on non-loopback host (allowInsecureNonLocalHttp=true); ensure TLS terminates upstream',
      { nodeId, host: config.host, port: config.port },
    )
  }

  // 1. Load 5-Act DRLG bundle ONCE into a local SharedArrayBuffer and compute SHA-256 hash.
  const sharedDrlg = loadSharedDrlgBundle({
    drlgBundleDir: config.drlgBundleDir,
    allowSyntheticWorldForTests: config.allowSyntheticWorldForTests,
  })
  const drlgHash = computeDrlgBundleHash(sharedDrlg)
  if (sharedDrlg !== null) {
    logger.info('game-node', 'Loaded shared 5-Act DRLG bundle for Game Node', {
      nodeId,
      binByteLength: sharedDrlg.binByteLength,
      drlgHash,
      usedGzip: sharedDrlg.usedGzip,
    })
  } else {
    logger.warn('game-node', 'Running Game Node in synthetic test world mode', {
      nodeId,
      drlgHash,
    })
  }

  // 2. Construct stateless agent and public `/ws/game` + `/ws/game/<nodeId>` edge server.
  const agent = new GameNodeAgent({
    config,
    cluster,
    nodeId,
    nodeBootId,
    drlgHash,
    sharedDrlg,
    logger,
  })

  const gameWs = new GameWsServer({
    backend: agent,
    logger,
    helloTimeoutMs: config.gameHelloTimeoutMs,
    maxPayloadBytes: config.limits.maxGamePayloadBytes,
    maxOutboundBufferBytes: config.limits.maxWsOutboundBufferBytes,
    sessionResumeGraceMs: config.limits.sessionResumeGraceMs,
    maxResumeBufferFrames: config.limits.maxResumeBufferFrames,
    maxResumeBufferBytes: config.limits.maxResumeBufferBytes,
  })

  const connTracker = new ConnectionTracker(
    config.limits.maxConnectionsPerIp,
    config.limits.maxGlobalConnections,
  )
  const corsSet = new Set<string>(config.corsAllowedOrigins)
  const activeSockets = new Set<Socket>()
  const nodeWsPath = `/ws/game/${nodeId}`

  const httpServer = createPublicServer(config, (req, res) => {
    const url = parseIncomingUrl(req, config.host)
    if (
      req.method === 'GET' &&
      url !== null &&
      (url.pathname === '/healthz' || url.pathname === '/api/v1/health')
    ) {
      const healthy = !agent.isShuttingDown && agent.isConnected
      res.statusCode = healthy ? 200 : 503
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(
        JSON.stringify({
          ok: healthy,
          status: agent.isShuttingDown
            ? 'shutting_down'
            : !agent.isConnected
              ? 'disconnected'
              : agent.isDraining
                ? 'draining'
                : 'ok',
          role: 'game-node',
          nodeId,
          region: cluster.region,
          connected: agent.isConnected,
          activeGames: agent.activeGameCount,
          activeClients: agent.activeClientCount,
        }),
      )
      return
    }
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end('{"ok":false,"code":"NOT_FOUND","message":"Not found"}')
  })

  httpServer.on('connection', (socket: Socket) => {
    const acquired = connTracker.tryAcquire(socket.remoteAddress)
    if (!acquired.allowed) {
      logger.warn('game-node', 'Rejected TCP connection exceeding limit', {
        nodeId,
        reason: acquired.reason,
        totalConnections: connTracker.totalConnections,
      })
      socket.destroy()
      return
    }
    activeSockets.add(socket)
    socket.once('close', () => {
      activeSockets.delete(socket)
      acquired.release()
    })
  })

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {
      if (!socket.destroyed) socket.destroy()
    })
    if (agent.isShuttingDown) {
      writeUpgradeRejection(socket, '503 Service Unavailable')
      return
    }
    if (corsSet.size > 0 && typeof req.headers.origin === 'string') {
      const normalized = req.headers.origin.trim().replace(/\/+$/, '')
      if (!corsSet.has(normalized)) {
        logger.warn('game-node', 'Rejected WebSocket upgrade from disallowed Origin', {
          nodeId,
          origin: normalized,
        })
        writeUpgradeRejection(socket, '403 Forbidden')
        return
      }
    }
    const url = parseIncomingUrl(req, config.host)
    if (url === null) {
      writeUpgradeRejection(socket, '400 Bad Request')
      return
    }
    if (url.pathname === '/ws/game' || url.pathname === nodeWsPath) {
      const clientIp = extractClientIp(req, config.trustProxy, config.trustedProxyHops)
      gameWs.handleUpgrade(req, socket, head, url, clientIp)
      return
    }
    writeUpgradeRejection(socket, '404 Not Found')
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    const onErr = (err: Error): void => {
      httpServer.removeListener('listening', onListening)
      rejectListen(err)
    }
    const onListening = (): void => {
      httpServer.removeListener('error', onErr)
      resolveListen()
    }
    httpServer.once('error', onErr)
    httpServer.once('listening', onListening)
    httpServer.listen(config.port, config.host)
  })

  httpServer.on('error', (err: Error) => {
    logger.error('game-node', 'Public HTTP/WS server error', { nodeId, error: err.message })
  })

  const addr = httpServer.address() as AddressInfo
  const boundPort = addr.port
  const boundHost = addr.address
  const httpScheme = config.tls === false ? 'http' : 'https'
  const wsScheme = config.tls === false ? 'ws' : 'wss'
  const publicHost = formatPublicHost(boundHost)
  const url = `${httpScheme}://${publicHost}:${boundPort}`
  const wsBaseUrl = `${wsScheme}://${publicHost}:${boundPort}`

  // 3. Initiate outbound Control Plane connection (resolves once first handshake outcome settles).
  await agent.startLink()

  logger.info('game-node', 'Stateless Game Node started', {
    nodeId,
    nodeBootId,
    region: cluster.region,
    url,
    wsGamePath: nodeWsPath,
    connected: agent.isConnected,
  })

  let closePromise: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (closePromise !== null) return closePromise
    closePromise = (async () => {
      // Audit C6 exact shutdown order:
      // 1-4: reject new WS -> end local games -> flush RemoteSaveQueue + unlocks -> terminate workers
      await agent.drainAndShutdownWorkers()
      // 5: close /ws/game server and public HTTP server
      await gameWs.closeAll().catch(() => {})
      await new Promise<void>((resolveHttp) => {
        httpServer.close(() => resolveHttp())
        for (const sock of Array.from(activeSockets)) {
          sock.destroy()
        }
      })
      activeSockets.clear()
      // 6 (LAST): close outbound Control Plane link cleanly!
      await agent.closeControlLink().catch(() => {})
      logger.info('game-node', 'Stateless Game Node stopped cleanly', { nodeId })
    })()
    return closePromise
  }

  return {
    config,
    nodeId,
    nodeBootId,
    region: cluster.region,
    drlgHash,
    host: boundHost,
    port: boundPort,
    url,
    wsBaseUrl,
    wsGamePath: nodeWsPath,
    sharedDrlg,
    logger,
    gameWs,
    get isShuttingDown(): boolean {
      return agent.isShuttingDown
    },
    get isDraining(): boolean {
      return agent.isDraining
    },
    get isConnected(): boolean {
      return agent.isConnected
    },
    get lastRegisterError(): GameNodeRegisterError | null {
      return agent.lastRegisterError
    },
    get activeGameCount(): number {
      return agent.activeGameCount
    },
    get activeClientCount(): number {
      return agent.activeClientCount
    },
    getScheduler: () => agent.getScheduler(),
    waitForRegistered: (timeoutMs) => agent.waitForRegistered(timeoutMs),
    forceCrashWorkerForTest: (workerId, exitCode) =>
      agent.forceCrashWorkerForTest(workerId, exitCode),
    dropControlLinkForTest: () => agent.dropControlLinkForTest(),
    failNextSchedulerStartForTest: (options) => agent.failNextSchedulerStartForTest(options),
    getBookkeepingSnapshot: () => agent.getBookkeepingSnapshot(),
    close,
  }
}
