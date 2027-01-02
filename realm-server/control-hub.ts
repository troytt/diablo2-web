/**
 * Hardened Control Plane internal WebSocket/WSS hub, Game Node registry, deterministic
 * placement scheduler, heartbeat watchdog, and cross-node RPC dispatcher
 * (`realm-server/control-hub.ts`, SPEC_2212 §4.4 & §5.2).
 *
 * Security & correctness invariants:
 * - Mutual HMAC-SHA256 challenge-response handshake (`CLUSTER_AUTH_TIMEOUT_MS = 5s`, max
 *   pending+active connection cap `maxClusterConnections`, pre-auth frame rejection `4002`).
 * - Strict DRLG bundle SHA-256 verification across nodes (rejects `'synthetic-test-world'`
 *   auto-pinning unless `allowSyntheticWorldForTests === true`).
 * - Socket-replacement guard (`if (slot.ws !== closedWs) return`) so same-`nodeBootId`
 *   network-blip reconnects replace sockets cleanly without stale `close` events tearing down
 *   the newly active connection.
 * - Distinct `nodeBootId` detection triggers immediate `onNodeRebooted(nodeId, prevGameIds)`
 *   (proving the prior process died so Control Plane can safely reclaim locks immediately),
 *   whereas heartbeat timeout triggers `onNodeOffline(nodeId, affectedGameIds)` for strictly
 *   lease-bounded reclamation.
 * - Deterministic placement scheduler: filters healthy non-draining connected nodes under
 *   `maxGames`, prefers requested `region`, picks lowest `activeGames / maxGames` load ratio
 *   (tie-break: `activeGames ASC`, `tickP95Ms ASC`, `nodeId ASC`).
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { RealmGameHelloC2s } from '../src/netproto/index.ts'
import {
  RealmDomainError,
  type RealmClock,
  type RealmFileTime113c,
  type RealmSaveReason,
  type RoomControlCommand,
  type RoomControlExecuteResult,
  type RoomControlSnapshot,
} from '../src/server-host/index.ts'
import type {
  RealmClusterConfig,
  RealmTlsPathConfig,
  RealmWorkerMode,
} from './config.ts'
import { SYNTHETIC_DRLG_HASH } from './drlg-loader.ts'
import { createEmptyTickHistogram, mergeTickHistograms } from './game-worker.ts'
import type { RealmLogger } from './logger.ts'
import {
  CLUSTER_AUTH_TIMEOUT_MS,
  CLUSTER_CLOSE_AUTH_FAILED,
  CLUSTER_CLOSE_DRLG_MISMATCH,
  CLUSTER_CLOSE_HEARTBEAT_TIMEOUT,
  CLUSTER_CLOSE_PROTOCOL_ERROR,
  CLUSTER_CLOSE_REPLACED,
  CLUSTER_CLOSE_SHUTDOWN,
  CLUSTER_PROTOCOL_VERSION,
  MAX_CLUSTER_AUTH_SKEW_MS,
  MAX_CLUSTER_FRAME_BYTES,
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
  type ClusterAuthChallengeMessage,
  type ClusterNodeRegisterMessage,
  type ClusterNodeState,
  type ClusterNodeStatsResponse,
  type ClusterNodeStatusSnapshot,
  type ClusterRegisterErrCode,
  type ClusterRegisterErrMessage,
  type ClusterRegisterOkMessage,
  type ClusterWireMessage,
  type ControlToNodeRpcMap,
  type ControlToNodeRpcMethod,
  type ControlToNodeRpcRequest,
  type ControlToNodeRpcResponse,
  type NodeToControlEventPayload,
  type NodeToControlRpcMap,
  type NodeToControlRpcRequest,
  type NodeToControlRpcResponse,
  type RemoteJoinAcceptPayload,
  type RemoteRenewLeasesRequest,
  type RemoteRenewLeasesResponse,
  type RemoteSaveCharRequest,
  type RemoteSaveCharResponse,
} from './node-protocol.ts'
import { assertClusterTlsMaterial, readClusterTlsFile } from './node-protocol.ts'
import type { AssignedGameResult } from './scheduler.ts'
import {
  TICK_HISTOGRAM_LABELS,
  type TickLatencyHistogramSnapshot,
  type WorkerCreateGamePayload,
  type WorkerGameRuntimeInfo,
  type WorkerPlayerRuntimeInfo,
  type WorkerStatsSnapshot,
  type WorkerWorldEventSojNotifyResult,
  type WorkerWorldEventTriggerDcloneResult,
} from './worker-protocol.ts'

export type { ClusterNodeState, ClusterNodeStatusSnapshot } from './node-protocol.ts'

export interface ControlHubHandlers {
  readonly onValidateJoinHello: (
    nodeId: string,
    hello: RealmGameHelloC2s,
    clientIp: string,
  ) => Promise<RemoteJoinAcceptPayload>
  readonly onValidateResumeAuth: (
    nodeId: string,
    sessionToken: string,
  ) => Promise<{ readonly ok: true; readonly accountName: string }>
  readonly onSaveChar: (
    nodeId: string,
    req: RemoteSaveCharRequest,
  ) => Promise<RemoteSaveCharResponse>
  readonly onClientLeftUnlock: (
    nodeId: string,
    req: NodeToControlRpcMap['client_left_unlock']['req'],
  ) => Promise<{ readonly released: boolean }>
  readonly onClientCancelJoin: (
    nodeId: string,
    req: NodeToControlRpcMap['client_cancel_join']['req'],
  ) => Promise<{ readonly released: boolean }>
  readonly onRenewLeases: (
    nodeId: string,
    req: RemoteRenewLeasesRequest,
  ) => Promise<RemoteRenewLeasesResponse>
  readonly onNodeEvent: (nodeId: string, payload: NodeToControlEventPayload) => void
  readonly onNodeOnline?: ((node: ClusterNodeStatusSnapshot) => void) | undefined
  readonly onNodeOffline?:
    | ((nodeId: string, affectedGameIds: readonly number[]) => Promise<void> | void)
    | undefined
  readonly onNodeRebooted?:
    | ((nodeId: string, prevGameIds: readonly number[]) => Promise<void> | void)
    | undefined
}

export interface ControlHubOptions {
  readonly clusterBootId: string
  readonly cluster: RealmClusterConfig
  readonly enableBattleNetEvents: boolean
  readonly ladderSeasonStart: RealmFileTime113c
  readonly allowSyntheticWorldForTests: boolean
  readonly expectedDrlgHash?: string | null | undefined
  readonly logger: RealmLogger
  readonly clock?: RealmClock | undefined
  readonly handlers: ControlHubHandlers
}

export interface ControlHubListenInfo {
  readonly host: string
  readonly port: number
  readonly url: string
}

interface PendingOutboundRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface NodeSlot {
  readonly nodeId: string
  nodeBootId: string
  region: string
  state: ClusterNodeState
  draining: boolean
  drainReason: string | null
  workerMode: RealmWorkerMode
  drlgHash: string
  maxGames: number
  activeGames: number
  activeClients: number
  tickAvgMs: number
  tickP95Ms: number
  tickP99Ms: number
  rssBytes: number
  heapUsedBytes: number
  connectedAt: number
  lastHeartbeatAt: number
  offlineAt: number | null
  ws: WebSocket | null
  readonly gameIds: Set<number>
  readonly pendingRpcs: Map<number, PendingOutboundRpc>
  workers: readonly WorkerStatsSnapshot[]
  retiredHistogram: TickLatencyHistogramSnapshot
}

interface UnauthedConnState {
  readonly ws: WebSocket
  readonly nonce: string
  readonly authTimer: ReturnType<typeof setTimeout>
  completed: boolean
}

function isTlsPathConfig(
  tls: Exclude<RealmClusterConfig['tls'], false>,
): tls is RealmTlsPathConfig {
  return 'certPath' in tls
}

function createClusterUnderlyingServer(
  tls: RealmClusterConfig['tls'],
  requestHandler: (req: IncomingMessage, res: ServerResponse) => void,
): HttpServer | HttpsServer {
  if (tls === false) {
    return createHttpServer(requestHandler)
  }
  if (isTlsPathConfig(tls)) {
    const cert = readClusterTlsFile(tls.certPath, 'cluster.tls.certPath')
    const key = readClusterTlsFile(tls.keyPath, 'cluster.tls.keyPath')
    const ca =
      tls.caPath !== undefined ? readClusterTlsFile(tls.caPath, 'cluster.tls.caPath') : undefined
    assertClusterTlsMaterial({
      cert: { pem: cert, setting: 'cluster.tls.certPath' },
      key: { pem: key, setting: 'cluster.tls.keyPath' },
      ...(ca !== undefined ? { ca: { pem: ca, setting: 'cluster.tls.caPath' } } : {}),
    })
    return createHttpsServer(
      {
        cert,
        key,
        ...(ca !== undefined ? { ca, requestCert: true, rejectUnauthorized: true } : {}),
      },
      requestHandler,
    )
  }
  const toPem = (value: string | Uint8Array): string | Buffer =>
    typeof value === 'string'
      ? value
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  assertClusterTlsMaterial({
    cert: { pem: toPem(tls.cert), setting: 'cluster.tls.cert' },
    key: { pem: toPem(tls.key), setting: 'cluster.tls.key' },
    ...(tls.ca !== undefined ? { ca: { pem: toPem(tls.ca), setting: 'cluster.tls.ca' } } : {}),
  })
  return createHttpsServer(
    {
      cert: toPem(tls.cert),
      key: toPem(tls.key),
      ...(tls.ca !== undefined
        ? { ca: toPem(tls.ca), requestCert: true, rejectUnauthorized: true }
        : {}),
    },
    requestHandler,
  )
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const VALID_WORKER_STATES = new Set<WorkerStatsSnapshot['state']>([
  'starting',
  'ready',
  'crashed',
  'stopping',
  'stopped',
])

const CLUSTER_CLOSE_FLUSH_MS = 150

function isValidWorkerMode(value: unknown): value is RealmWorkerMode {
  return value === 'thread' || value === 'inline'
}

function toNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

function toNonNegativeFinite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function sanitizeTickHistogram(value: unknown): TickLatencyHistogramSnapshot | null {
  if (!isPlainObject(value)) return null
  if (!Array.isArray(value.counts) || value.counts.length !== TICK_HISTOGRAM_LABELS.length) {
    return null
  }
  const counts: number[] = []
  for (let i = 0; i < value.counts.length; i++) {
    const c = value.counts[i]
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) return null
    counts.push(Math.trunc(c))
  }
  const tickCount = value.tickCount
  const overrunCount = value.overrunCount
  const avgMs = value.avgMs
  const p50Ms = value.p50Ms
  const p95Ms = value.p95Ms
  const p99Ms = value.p99Ms
  const maxMs = value.maxMs
  if (
    typeof tickCount !== 'number' ||
    !Number.isFinite(tickCount) ||
    tickCount < 0 ||
    typeof overrunCount !== 'number' ||
    !Number.isFinite(overrunCount) ||
    overrunCount < 0 ||
    typeof avgMs !== 'number' ||
    !Number.isFinite(avgMs) ||
    avgMs < 0 ||
    typeof p50Ms !== 'number' ||
    !Number.isFinite(p50Ms) ||
    p50Ms < 0 ||
    typeof p95Ms !== 'number' ||
    !Number.isFinite(p95Ms) ||
    p95Ms < 0 ||
    typeof p99Ms !== 'number' ||
    !Number.isFinite(p99Ms) ||
    p99Ms < 0 ||
    typeof maxMs !== 'number' ||
    !Number.isFinite(maxMs) ||
    maxMs < 0
  ) {
    return null
  }
  let totalDurationMs: number | undefined
  if (value.totalDurationMs !== undefined) {
    if (
      typeof value.totalDurationMs !== 'number' ||
      !Number.isFinite(value.totalDurationMs) ||
      value.totalDurationMs < 0
    ) {
      return null
    }
    totalDurationMs = value.totalDurationMs
  }
  return {
    labels: [...TICK_HISTOGRAM_LABELS],
    counts,
    tickCount: Math.trunc(tickCount),
    overrunCount: Math.trunc(overrunCount),
    ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
    avgMs,
    p50Ms,
    p95Ms,
    p99Ms,
    maxMs,
  }
}

function sanitizeWorkerPlayerRuntimeInfo(raw: unknown): WorkerPlayerRuntimeInfo | null {
  if (!isPlainObject(raw)) return null
  if (
    typeof raw.clientId !== 'number' ||
    !Number.isSafeInteger(raw.clientId) ||
    raw.clientId < 0
  ) {
    return null
  }
  return {
    clientId: raw.clientId,
    charName: typeof raw.charName === 'string' ? raw.charName : '',
    accountName: typeof raw.accountName === 'string' ? raw.accountName : '',
    charClass: toNonNegativeInt(raw.charClass),
    level: toNonNegativeInt(raw.level),
    areaId: toNonNegativeInt(raw.areaId),
    rttMs: toNonNegativeInt(raw.rttMs),
    entered: raw.entered === true,
  }
}

function sanitizeWorkerGameRuntimeInfo(raw: unknown): WorkerGameRuntimeInfo | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.gameId !== 'number' || !Number.isSafeInteger(raw.gameId) || raw.gameId <= 0) {
    return null
  }
  const players: WorkerPlayerRuntimeInfo[] = []
  if (Array.isArray(raw.players)) {
    for (let i = 0; i < raw.players.length; i++) {
      const player = sanitizeWorkerPlayerRuntimeInfo(raw.players[i])
      if (player !== null) {
        players.push(player)
      }
    }
  }
  return {
    gameId: raw.gameId,
    name: typeof raw.name === 'string' ? raw.name : '',
    frame: toNonNegativeInt(raw.frame),
    playerCount: toNonNegativeInt(raw.playerCount),
    hasFullDrlg: raw.hasFullDrlg === true,
    sandbox: raw.sandbox === true,
    paused: raw.paused === true,
    locked: raw.locked === true,
    maxPlayers: toNonNegativeInt(raw.maxPlayers),
    slowMo: raw.slowMo === true,
    activeModifierCount: toNonNegativeInt(raw.activeModifierCount),
    ...(typeof raw.diabloWalks === 'boolean' ? { diabloWalks: raw.diabloWalks } : {}),
    ...(typeof raw.dcloneSpawned === 'boolean' ? { dcloneSpawned: raw.dcloneSpawned } : {}),
    players,
  }
}

function sanitizeWorkerStatsList(raw: unknown): readonly WorkerStatsSnapshot[] | null {
  if (!Array.isArray(raw)) return null
  const out: WorkerStatsSnapshot[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!isPlainObject(item)) continue
    if (typeof item.workerId !== 'number' || !Number.isInteger(item.workerId) || item.workerId < 0) {
      continue
    }
    const histogram = sanitizeTickHistogram(item.histogram)
    if (histogram === null) continue
    const gameIds: number[] = []
    if (Array.isArray(item.gameIds)) {
      for (let j = 0; j < item.gameIds.length; j++) {
        const gid = item.gameIds[j]
        if (typeof gid === 'number' && Number.isSafeInteger(gid) && gid > 0) {
          gameIds.push(gid)
        }
      }
    }
    const games: WorkerGameRuntimeInfo[] = []
    if (Array.isArray(item.games)) {
      for (let j = 0; j < item.games.length; j++) {
        const game = sanitizeWorkerGameRuntimeInfo(item.games[j])
        if (game !== null) {
          games.push(game)
        }
      }
    }
    const mode: RealmWorkerMode = isValidWorkerMode(item.mode) ? item.mode : 'thread'
    const state: WorkerStatsSnapshot['state'] =
      typeof item.state === 'string' && VALID_WORKER_STATES.has(item.state as WorkerStatsSnapshot['state'])
        ? (item.state as WorkerStatsSnapshot['state'])
        : 'ready'
    out.push({
      workerId: item.workerId,
      threadId:
        typeof item.threadId === 'number' && Number.isInteger(item.threadId) && item.threadId >= 0
          ? item.threadId
          : 0,
      mode,
      state,
      activeGames: toNonNegativeInt(item.activeGames),
      activeClients: toNonNegativeInt(item.activeClients),
      gameIds,
      histogram,
      sharedDrlgBytes: toNonNegativeInt(item.sharedDrlgBytes),
      games,
    })
  }
  return out
}

export class ControlHub {
  private readonly clusterBootId: string
  private readonly cluster: RealmClusterConfig
  private readonly enableBattleNetEvents: boolean
  private readonly ladderSeasonStart: RealmFileTime113c
  private readonly allowSyntheticWorldForTests: boolean
  private readonly logger: RealmLogger
  private readonly clock: RealmClock
  private readonly handlers: ControlHubHandlers

  private readonly httpServer: HttpServer | HttpsServer
  private readonly wss: WebSocketServer
  private readonly activeSockets = new Set<Socket>()
  private readonly allWsConns = new Set<WebSocket>()
  private readonly unauthedConns = new Set<UnauthedConnState>()
  private readonly nodes = new Map<string, NodeSlot>()
  private readonly gameToNode = new Map<number, string>()
  private readonly pendingLifecyclePromises = new Set<Promise<void>>()

  private pinnedDrlgHash: string | null
  private nextRpcId = 1
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private started = false
  private shuttingDown = false
  private closePromise: Promise<void> | null = null
  private boundHostValue = ''
  private boundPortValue = 0
  private boundUrlValue = ''

  constructor(options: ControlHubOptions) {
    this.clusterBootId = options.clusterBootId
    this.cluster = options.cluster
    this.enableBattleNetEvents = options.enableBattleNetEvents
    this.ladderSeasonStart = { ...options.ladderSeasonStart }
    this.allowSyntheticWorldForTests = options.allowSyntheticWorldForTests
    this.logger = options.logger
    this.clock = options.clock ?? { nowMs: () => Date.now() }
    this.handlers = options.handlers

    const initialHash =
      options.expectedDrlgHash !== undefined && options.expectedDrlgHash !== null
        ? options.expectedDrlgHash
        : options.cluster.expectedDrlgHash ?? null
    this.pinnedDrlgHash = initialHash

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_CLUSTER_FRAME_BYTES,
      perMessageDeflate: false,
    })

    this.httpServer = createClusterUnderlyingServer(this.cluster.tls, (_req, res) => {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end('{"ok":false,"code":"NOT_FOUND","message":"Cluster RPC WebSocket endpoint only"}')
    })

    this.httpServer.on('connection', (socket: Socket) => {
      if (this.shuttingDown || this.activeSockets.size >= this.cluster.maxClusterConnections) {
        socket.destroy()
        return
      }
      this.activeSockets.add(socket)
      socket.once('close', () => {
        this.activeSockets.delete(socket)
      })
    })

    this.httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => {
        if (!socket.destroyed) socket.destroy()
      })
      if (this.shuttingDown) {
        writeUpgradeRejection(socket, '503 Service Unavailable')
        return
      }
      if (this.allWsConns.size >= this.cluster.maxClusterConnections) {
        this.logger.warn('control-hub', 'Rejected cluster connection exceeding maxClusterConnections', {
          current: this.allWsConns.size,
          limit: this.cluster.maxClusterConnections,
        })
        writeUpgradeRejection(socket, '503 Service Unavailable')
        return
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => {})
        this.attachIncomingSocket(ws)
      })
    })
  }

  /** Starts listening for Game Node WebSocket connections and launches the heartbeat watchdog. */
  async start(): Promise<ControlHubListenInfo> {
    if (this.started) {
      return {
        host: this.boundHostValue,
        port: this.boundPortValue,
        url: this.boundUrlValue,
      }
    }
    await new Promise<void>((resolveListen, rejectListen) => {
      const onErr = (err: Error): void => {
        this.httpServer.removeListener('listening', onListening)
        rejectListen(err)
      }
      const onListening = (): void => {
        this.httpServer.removeListener('error', onErr)
        resolveListen()
      }
      this.httpServer.once('error', onErr)
      this.httpServer.once('listening', onListening)
      this.httpServer.listen(this.cluster.port, this.cluster.host)
    })

    this.httpServer.on('error', (err: Error) => {
      this.logger.error('control-hub', 'Cluster HTTP/WS server error', { error: err.message })
    })

    const addr = this.httpServer.address() as AddressInfo
    this.boundHostValue = addr.address
    this.boundPortValue = addr.port
    const wsScheme = this.cluster.tls === false ? 'ws' : 'wss'
    this.boundUrlValue = `${wsScheme}://${formatPublicHost(addr.address)}:${addr.port}`
    this.started = true

    const watchdogCadenceMs = Math.min(
      1_000,
      Math.max(100, Math.floor(this.cluster.heartbeatTimeoutMs / 4)),
    )
    this.watchdogTimer = setInterval(() => {
      if (this.shuttingDown) return
      this.runHeartbeatWatchdog()
    }, watchdogCadenceMs)
    if (
      typeof this.watchdogTimer === 'object' &&
      this.watchdogTimer !== null &&
      'unref' in this.watchdogTimer
    ) {
      this.watchdogTimer.unref()
    }

    this.logger.info('control-hub', 'ControlHub listening for Game Nodes', {
      host: this.boundHostValue,
      port: this.boundPortValue,
      tls: this.cluster.tls !== false,
      expectedDrlgHash: this.pinnedDrlgHash,
    })

    return {
      host: this.boundHostValue,
      port: this.boundPortValue,
      url: this.boundUrlValue,
    }
  }

  get boundHost(): string {
    return this.boundHostValue
  }

  get boundPort(): number {
    return this.boundPortValue
  }

  get url(): string {
    return this.boundUrlValue
  }

  get expectedDrlgHash(): string | null {
    return this.pinnedDrlgHash
  }

  get activeNodeCount(): number {
    let count = 0
    for (const slot of this.nodes.values()) {
      if (slot.state !== 'offline') count++
    }
    return count
  }

  // ─── Handshake & Connection Management ─────────────────────────────────────

  private sendRaw(ws: WebSocket, msg: ClusterWireMessage): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false
    try {
      ws.send(encodeClusterMessage(msg))
      return true
    } catch {
      return false
    }
  }

  private sendRegisterErrAndClose(
    ws: WebSocket,
    code: ClusterRegisterErrCode,
    message: string,
    closeCode: number,
  ): void {
    const errMsg: ClusterRegisterErrMessage = {
      type: 'register_err',
      code,
      message,
    }
    this.sendRaw(ws, errMsg)
    try {
      ws.close(closeCode, code)
    } catch {
      ws.terminate()
    }
  }

  private attachIncomingSocket(ws: WebSocket): void {
    this.allWsConns.add(ws)
    const nonce = generateClusterNonce()
    let authedSlot: NodeSlot | null = null

    const unauthed: UnauthedConnState = {
      ws,
      nonce,
      completed: false,
      authTimer: setTimeout(() => {
        if (!unauthed.completed) {
          unauthed.completed = true
          this.unauthedConns.delete(unauthed)
          this.logger.warn('control-hub', 'Closing unauthenticated cluster connection on timeout')
          try {
            ws.close(CLUSTER_CLOSE_AUTH_FAILED, 'Auth timeout')
          } catch {
            ws.terminate()
          }
        }
      }, CLUSTER_AUTH_TIMEOUT_MS),
    }
    this.unauthedConns.add(unauthed)

    const challenge: ClusterAuthChallengeMessage = {
      type: 'auth_challenge',
      protocolVersion: CLUSTER_PROTOCOL_VERSION,
      nonce,
      serverTimeMs: this.clock.nowMs(),
    }
    if (!this.sendRaw(ws, challenge)) {
      clearTimeout(unauthed.authTimer)
      unauthed.completed = true
      this.unauthedConns.delete(unauthed)
      this.allWsConns.delete(ws)
      ws.terminate()
      return
    }

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (authedSlot === null && (unauthed.completed || ws.readyState !== WebSocket.OPEN)) {
        return
      }
      if (authedSlot !== null && authedSlot.ws !== ws) return
      // Once the hub has started closing this socket (protocol violation, replacement, shutdown),
      // frames still in flight from the node are ignored.
      if (ws.readyState !== WebSocket.OPEN) return

      if (isBinary) {
        if (authedSlot === null) {
          clearTimeout(unauthed.authTimer)
          unauthed.completed = true
          this.unauthedConns.delete(unauthed)
        }
        try {
          ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Binary frames forbidden')
        } catch {
          ws.terminate()
        }
        return
      }

      const msg = parseClusterMessage(data)
      if (msg === null) {
        if (authedSlot === null) {
          clearTimeout(unauthed.authTimer)
          unauthed.completed = true
          this.unauthedConns.delete(unauthed)
        }
        try {
          ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Malformed cluster frame')
        } catch {
          ws.terminate()
        }
        return
      }

      if (authedSlot === null) {
        if (unauthed.completed || ws.readyState !== WebSocket.OPEN) return
        clearTimeout(unauthed.authTimer)
        unauthed.completed = true
        this.unauthedConns.delete(unauthed)
        if (msg.type !== 'node_register') {
          try {
            ws.close(CLUSTER_CLOSE_PROTOCOL_ERROR, 'Expected node_register')
          } catch {
            ws.terminate()
          }
          return
        }
        authedSlot = this.handleNodeRegister(ws, nonce, msg)
        return
      }

      // Ignore stale messages if this socket has already been superseded by a reconnect.
      if (authedSlot.ws !== ws) return
      this.handleAuthenticatedMessage(authedSlot, ws, msg)
    })

    ws.on('close', (code: number) => {
      this.allWsConns.delete(ws)
      if (!unauthed.completed) {
        clearTimeout(unauthed.authTimer)
        unauthed.completed = true
        this.unauthedConns.delete(unauthed)
      }
      if (authedSlot === null) return
      // Audit C6: NEVER let a closing superseded socket tear down a newly active socket!
      if (authedSlot.ws !== ws) return
      authedSlot.ws = null
      this.rejectSlotPendingRpcs(
        authedSlot,
        `Game node "${authedSlot.nodeId}" connection closed (code ${code})`,
      )
      if (code === CLUSTER_CLOSE_SHUTDOWN && !this.shuttingDown) {
        this.markNodeOffline(authedSlot, 'Node shut down cleanly')
      }
    })
  }

  private handleNodeRegister(
    ws: WebSocket,
    nonce: string,
    msg: ClusterNodeRegisterMessage,
  ): NodeSlot | null {
    if (this.shuttingDown) {
      this.sendRegisterErrAndClose(
        ws,
        'SERVER_SHUTTING_DOWN',
        'Control Plane is shutting down',
        CLUSTER_CLOSE_SHUTDOWN,
      )
      return null
    }
    if (msg.protocolVersion !== CLUSTER_PROTOCOL_VERSION) {
      this.sendRegisterErrAndClose(
        ws,
        'PROTOCOL_VERSION_MISMATCH',
        `Unsupported cluster protocol version ${String(msg.protocolVersion)}`,
        CLUSTER_CLOSE_PROTOCOL_ERROR,
      )
      return null
    }
    if (
      !isValidClusterNodeId(msg.nodeId) ||
      !isValidClusterBootId(msg.nodeBootId) ||
      !isValidClusterRegion(msg.region) ||
      !isValidDrlgHash(msg.drlgHash) ||
      !isValidWorkerMode(msg.workerMode) ||
      typeof msg.maxGames !== 'number' ||
      !Number.isInteger(msg.maxGames) ||
      msg.maxGames < 1 ||
      msg.maxGames > 65_535 ||
      typeof msg.clientTimeMs !== 'number' ||
      !Number.isFinite(msg.clientTimeMs)
    ) {
      this.sendRegisterErrAndClose(
        ws,
        'INVALID_REGISTER',
        'Invalid node_register fields',
        CLUSTER_CLOSE_PROTOCOL_ERROR,
      )
      return null
    }

    const nowMs = this.clock.nowMs()
    if (Math.abs(nowMs - msg.clientTimeMs) > MAX_CLUSTER_AUTH_SKEW_MS) {
      this.logger.warn('control-hub', 'Rejected node_register due to excessive clock skew', {
        nodeId: msg.nodeId,
        skewMs: Math.abs(nowMs - msg.clientTimeMs),
      })
      this.sendRegisterErrAndClose(
        ws,
        'CLOCK_SKEW',
        'Clock skew exceeds allowed 300s window',
        CLUSTER_CLOSE_AUTH_FAILED,
      )
      return null
    }

    const macOk = verifyNodeRegisterMac(
      this.cluster.secret,
      {
        nonce,
        nodeId: msg.nodeId,
        nodeBootId: msg.nodeBootId,
        region: msg.region,
        drlgHash: msg.drlgHash,
        clientTimeMs: msg.clientTimeMs,
      },
      msg.mac,
    )
    if (!macOk) {
      this.logger.warn('control-hub', 'Rejected node_register with invalid HMAC', {
        nodeId: msg.nodeId,
      })
      this.sendRegisterErrAndClose(
        ws,
        'AUTH_FAILED',
        'Invalid cluster authentication MAC',
        CLUSTER_CLOSE_AUTH_FAILED,
      )
      return null
    }

    // Audit I6: enforce DRLG SHA-256 parity and block synthetic auto-pinning outside tests.
    if (this.pinnedDrlgHash !== null) {
      if (msg.drlgHash !== this.pinnedDrlgHash) {
        this.logger.warn('control-hub', 'Rejected node_register with mismatched DRLG bundle hash', {
          nodeId: msg.nodeId,
          nodeDrlgHash: msg.drlgHash,
          expectedDrlgHash: this.pinnedDrlgHash,
        })
        this.sendRegisterErrAndClose(
          ws,
          'DRLG_HASH_MISMATCH',
          'Game node DRLG bundle hash does not match cluster expected hash',
          CLUSTER_CLOSE_DRLG_MISMATCH,
        )
        return null
      }
    } else {
      if (msg.drlgHash === SYNTHETIC_DRLG_HASH && !this.allowSyntheticWorldForTests) {
        this.logger.warn(
          'control-hub',
          'Rejected synthetic-test-world node_register without allowSyntheticWorldForTests',
          { nodeId: msg.nodeId },
        )
        this.sendRegisterErrAndClose(
          ws,
          'SYNTHETIC_WORLD_FORBIDDEN',
          'Synthetic test world DRLG hash is forbidden unless allowSyntheticWorldForTests is enabled',
          CLUSTER_CLOSE_DRLG_MISMATCH,
        )
        return null
      }
      this.pinnedDrlgHash = msg.drlgHash
    }

    const existing = this.nodes.get(msg.nodeId)
    let slot: NodeSlot
    let isReboot = false
    let prevGameIds: number[] = []
    let oldWs: WebSocket | null = null

    if (existing !== undefined) {
      oldWs = existing.ws
      isReboot = existing.nodeBootId !== msg.nodeBootId
      prevGameIds = Array.from(existing.gameIds)
      this.rejectSlotPendingRpcs(
        existing,
        isReboot
          ? `Game node "${msg.nodeId}" rebooted with new nodeBootId`
          : `Game node "${msg.nodeId}" replaced socket on reconnect`,
      )
      if (isReboot) {
        for (const gid of prevGameIds) {
          if (this.gameToNode.get(gid) === msg.nodeId) {
            this.gameToNode.delete(gid)
          }
        }
        existing.gameIds.clear()
        existing.nodeBootId = msg.nodeBootId
        existing.region = msg.region
        existing.workerMode = msg.workerMode
        existing.drlgHash = msg.drlgHash
        existing.maxGames = msg.maxGames
        existing.activeGames = 0
        existing.activeClients = 0
        existing.draining = false
        existing.drainReason = null
        existing.tickAvgMs = 0
        existing.tickP95Ms = 0
        existing.tickP99Ms = 0
        existing.workers = []
        existing.retiredHistogram = createEmptyTickHistogram()
      } else {
        existing.region = msg.region
        existing.workerMode = msg.workerMode
        existing.drlgHash = msg.drlgHash
        existing.maxGames = msg.maxGames
      }
      // Replace slot.ws BEFORE closing oldWs so oldWs's close listener ignores it (Audit C6).
      existing.ws = ws
      existing.state = existing.draining ? 'draining' : 'online'
      existing.connectedAt = nowMs
      existing.lastHeartbeatAt = nowMs
      existing.offlineAt = null
      slot = existing
    } else {
      slot = {
        nodeId: msg.nodeId,
        nodeBootId: msg.nodeBootId,
        region: msg.region,
        state: 'online',
        draining: false,
        drainReason: null,
        workerMode: msg.workerMode,
        drlgHash: msg.drlgHash,
        maxGames: msg.maxGames,
        activeGames: 0,
        activeClients: 0,
        tickAvgMs: 0,
        tickP95Ms: 0,
        tickP99Ms: 0,
        rssBytes: 0,
        heapUsedBytes: 0,
        connectedAt: nowMs,
        lastHeartbeatAt: nowMs,
        offlineAt: null,
        ws,
        gameIds: new Set(),
        pendingRpcs: new Map(),
        workers: [],
        retiredHistogram: createEmptyTickHistogram(),
      }
      this.nodes.set(msg.nodeId, slot)
    }

    if (oldWs !== null && oldWs !== ws) {
      try {
        oldWs.close(CLUSTER_CLOSE_REPLACED, 'Replaced by newer connection')
      } catch {
        oldWs.terminate()
      }
    }

    const registerOk: ClusterRegisterOkMessage = {
      type: 'register_ok',
      clusterBootId: this.clusterBootId,
      nodeId: slot.nodeId,
      expectedDrlgHash: this.pinnedDrlgHash,
      heartbeatIntervalMs: this.cluster.heartbeatIntervalMs,
      leaseTtlMs: this.cluster.leaseTtlMs,
      leaseRenewIntervalMs: this.cluster.leaseRenewIntervalMs,
      leaseSafetyMarginMs: this.cluster.leaseSafetyMarginMs,
      enableBattleNetEvents: this.enableBattleNetEvents,
      ladderSeasonStart: { ...this.ladderSeasonStart },
      serverMac: computeServerAckMac(this.cluster.secret, {
        nonce,
        nodeId: slot.nodeId,
        clusterBootId: this.clusterBootId,
      }),
    }
    const emitNodeRebootedIfNeeded = (): void => {
      if (!isReboot || this.handlers.onNodeRebooted === undefined) return
      this.trackLifecyclePromise(
        Promise.resolve()
          .then(() => this.handlers.onNodeRebooted!(slot.nodeId, prevGameIds))
          .catch((err: unknown) => {
            this.logger.error('control-hub', 'onNodeRebooted handler threw an error', {
              nodeId: slot.nodeId,
              error: err instanceof Error ? err.message : String(err),
            })
          }),
      )
    }

    if (!this.sendRaw(ws, registerOk)) {
      slot.ws = null
      try {
        ws.terminate()
      } catch {
        // ignore
      }
      // HMAC was already verified and existing.nodeBootId mutated; never drop reboot reclaim!
      emitNodeRebootedIfNeeded()
      return null
    }

    this.logger.info('control-hub', isReboot ? 'Registered rebooted game node' : 'Registered game node', {
      nodeId: slot.nodeId,
      nodeBootId: slot.nodeBootId,
      region: slot.region,
      maxGames: slot.maxGames,
      workerMode: slot.workerMode,
      isReboot,
    })

    emitNodeRebootedIfNeeded()

    if (!isReboot && slot.draining) {
      void this.sendRpcToSlot(slot, 'set_drain', {
        enabled: true,
        reason: slot.drainReason,
      }).catch(() => {})
    }

    if (this.handlers.onNodeOnline !== undefined) {
      try {
        this.handlers.onNodeOnline(this.buildNodeSnapshot(slot, nowMs))
      } catch (err) {
        this.logger.warn('control-hub', 'onNodeOnline handler threw an error', {
          nodeId: slot.nodeId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    return slot
  }

  private handleAuthenticatedMessage(slot: NodeSlot, ws: WebSocket, msg: ClusterWireMessage): void {
    switch (msg.type) {
      case 'rpc_res':
        this.handleOutboundRpcResponse(slot, msg)
        break
      case 'node_rpc_req':
        void this.handleInboundNodeRpc(slot, ws, msg)
        break
      case 'node_event':
        this.handleInboundNodeEvent(slot, msg.payload)
        break
      default:
        this.logger.warn('control-hub', 'Unexpected cluster frame type from authenticated node', {
          nodeId: slot.nodeId,
          frameType: msg.type,
        })
        break
    }
  }

  private handleOutboundRpcResponse(slot: NodeSlot, msg: ControlToNodeRpcResponse): void {
    const pending = slot.pendingRpcs.get(msg.reqId)
    if (pending === undefined) return
    slot.pendingRpcs.delete(msg.reqId)
    clearTimeout(pending.timer)
    if (msg.ok) {
      pending.resolve(msg.result)
    } else {
      pending.reject(deserializeClusterRpcError(msg))
    }
  }

  private async handleInboundNodeRpc(
    slot: NodeSlot,
    ws: WebSocket,
    msg: NodeToControlRpcRequest,
  ): Promise<void> {
    if (typeof msg.reqId !== 'number' || !Number.isInteger(msg.reqId)) {
      return
    }
    slot.lastHeartbeatAt = this.clock.nowMs()
    try {
      let result: unknown
      switch (msg.method) {
        case 'validate_join_hello': {
          const p = msg.params as NodeToControlRpcMap['validate_join_hello']['req']
          if (!isPlainObject(p) || !isPlainObject(p.hello) || typeof p.clientIp !== 'string') {
            throw new RealmDomainError('BAD_REQUEST', 'Invalid validate_join_hello params', 400)
          }
          result = await this.handlers.onValidateJoinHello(slot.nodeId, p.hello, p.clientIp)
          break
        }
        case 'validate_resume_auth': {
          const p = msg.params as NodeToControlRpcMap['validate_resume_auth']['req']
          if (!isPlainObject(p) || typeof p.sessionToken !== 'string') {
            throw new RealmDomainError('UNAUTHENTICATED', 'Missing sessionToken', 401)
          }
          result = await this.handlers.onValidateResumeAuth(slot.nodeId, p.sessionToken)
          break
        }
        case 'save_char': {
          const p = msg.params as NodeToControlRpcMap['save_char']['req']
          if (!isPlainObject(p)) {
            throw new RealmDomainError('BAD_REQUEST', 'Invalid save_char params', 400)
          }
          result = await this.handlers.onSaveChar(slot.nodeId, p)
          break
        }
        case 'client_left_unlock': {
          const p = msg.params as NodeToControlRpcMap['client_left_unlock']['req']
          if (!isPlainObject(p)) {
            throw new RealmDomainError('BAD_REQUEST', 'Invalid client_left_unlock params', 400)
          }
          result = await this.handlers.onClientLeftUnlock(slot.nodeId, p)
          break
        }
        case 'client_cancel_join': {
          const p = msg.params as NodeToControlRpcMap['client_cancel_join']['req']
          if (!isPlainObject(p)) {
            throw new RealmDomainError('BAD_REQUEST', 'Invalid client_cancel_join params', 400)
          }
          result = await this.handlers.onClientCancelJoin(slot.nodeId, p)
          break
        }
        case 'renew_leases': {
          const p = msg.params as NodeToControlRpcMap['renew_leases']['req']
          if (!isPlainObject(p) || !Array.isArray(p.leases)) {
            throw new RealmDomainError('BAD_REQUEST', 'Invalid renew_leases params', 400)
          }
          result = await this.handlers.onRenewLeases(slot.nodeId, p)
          break
        }
        default:
          throw new RealmDomainError(
            'BAD_REQUEST',
            `Unknown node RPC method "${String(msg.method)}"`,
            400,
          )
      }

      const reply: NodeToControlRpcResponse = {
        type: 'node_rpc_res',
        reqId: msg.reqId,
        ok: true,
        result,
      }
      this.sendRaw(ws, reply)
    } catch (err) {
      const reply: NodeToControlRpcResponse = {
        type: 'node_rpc_res',
        reqId: msg.reqId,
        ok: false,
        ...serializeClusterRpcError(err),
      }
      this.sendRaw(ws, reply)
    }
  }

  private handleInboundNodeEvent(slot: NodeSlot, payload: NodeToControlEventPayload): void {
    if (
      typeof payload !== 'object' ||
      payload === null ||
      Array.isArray(payload) ||
      typeof payload.event !== 'string'
    ) {
      return
    }
    const nowMs = this.clock.nowMs()
    slot.lastHeartbeatAt = nowMs

    if (payload.event === 'heartbeat') {
      slot.activeGames = Math.max(slot.gameIds.size, toNonNegativeInt(payload.activeGames))
      slot.activeClients = toNonNegativeInt(payload.activeClients)
      slot.rssBytes = toNonNegativeInt(payload.rssBytes)
      slot.heapUsedBytes = toNonNegativeInt(payload.heapUsedBytes)
      slot.tickAvgMs = toNonNegativeFinite(payload.tickAvgMs)
      slot.tickP95Ms = toNonNegativeFinite(payload.tickP95Ms)
      slot.tickP99Ms = toNonNegativeFinite(payload.tickP99Ms)
      const workers = sanitizeWorkerStatsList(payload.workers)
      if (workers !== null) {
        slot.workers = workers
      }
      const retiredHistogram = sanitizeTickHistogram(payload.retiredHistogram)
      if (retiredHistogram !== null) {
        slot.retiredHistogram = retiredHistogram
      }
    } else if (payload.event === 'game_closed') {
      slot.gameIds.delete(payload.gameId)
      slot.activeGames = slot.gameIds.size
      if (this.gameToNode.get(payload.gameId) === slot.nodeId) {
        this.gameToNode.delete(payload.gameId)
      }
    } else if (payload.event === 'worker_crash') {
      if (Array.isArray(payload.affectedGameIds)) {
        for (const gid of payload.affectedGameIds) {
          slot.gameIds.delete(gid)
          if (this.gameToNode.get(gid) === slot.nodeId) {
            this.gameToNode.delete(gid)
          }
        }
        slot.activeGames = slot.gameIds.size
      }
    }

    try {
      this.handlers.onNodeEvent(slot.nodeId, payload)
    } catch (err) {
      this.logger.warn('control-hub', 'onNodeEvent handler threw an error', {
        nodeId: slot.nodeId,
        event: payload.event,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ─── Heartbeat Watchdog & Offline Transitions ──────────────────────────────

  private runHeartbeatWatchdog(): void {
    const nowMs = this.clock.nowMs()
    for (const slot of this.nodes.values()) {
      if (slot.state === 'offline') continue
      if (nowMs - slot.lastHeartbeatAt >= this.cluster.heartbeatTimeoutMs) {
        this.markNodeOffline(slot, `Heartbeat timed out after ${nowMs - slot.lastHeartbeatAt}ms`)
      }
    }
  }

  private markNodeOffline(slot: NodeSlot, reason: string): void {
    if (slot.state === 'offline') return
    const nowMs = this.clock.nowMs()
    slot.state = 'offline'
    slot.offlineAt = nowMs

    const oldWs = slot.ws
    slot.ws = null
    if (oldWs !== null) {
      try {
        oldWs.close(CLUSTER_CLOSE_HEARTBEAT_TIMEOUT, 'Node offline')
      } catch {
        oldWs.terminate()
      }
    }

    this.rejectSlotPendingRpcs(slot, `Game node "${slot.nodeId}" is offline: ${reason}`)

    const affectedGameIds = Array.from(slot.gameIds)
    slot.gameIds.clear()
    for (const gid of affectedGameIds) {
      if (this.gameToNode.get(gid) === slot.nodeId) {
        this.gameToNode.delete(gid)
      }
    }
    slot.activeGames = 0
    slot.activeClients = 0
    slot.workers = []

    this.logger.warn('control-hub', 'Marked game node offline', {
      nodeId: slot.nodeId,
      region: slot.region,
      affectedGameIds,
      reason,
    })

    if (this.handlers.onNodeOffline !== undefined) {
      this.trackLifecyclePromise(
        Promise.resolve()
          .then(() => this.handlers.onNodeOffline!(slot.nodeId, affectedGameIds))
          .catch((err: unknown) => {
            this.logger.error('control-hub', 'onNodeOffline handler threw an error', {
              nodeId: slot.nodeId,
              error: err instanceof Error ? err.message : String(err),
            })
          }),
      )
    }
  }

  private rejectSlotPendingRpcs(slot: NodeSlot, message: string): void {
    for (const [, pending] of slot.pendingRpcs.entries()) {
      clearTimeout(pending.timer)
      pending.reject(new RealmDomainError('SERVER_FULL', message, 503))
    }
    slot.pendingRpcs.clear()
  }

  private trackLifecyclePromise(p: Promise<void>): void {
    this.pendingLifecyclePromises.add(p)
    void p.finally(() => {
      this.pendingLifecyclePromises.delete(p)
    })
  }

  // ─── Deterministic Placement Scheduler ─────────────────────────────────────

  /**
   * Selects the best eligible online non-draining Game Node with available capacity.
   * Prefers `preferredRegion` when at least one eligible node matches, then picks lowest
   * `activeGames / maxGames` load ratio (tie-break: `activeGames ASC`, `tickP95Ms ASC`, `nodeId ASC`).
   */
  selectNodeForGame(preferredRegion?: string): ClusterNodeStatusSnapshot | null {
    const eligible: NodeSlot[] = []
    for (const slot of this.nodes.values()) {
      if (slot.state !== 'online' || slot.draining) continue
      if (slot.ws === null || slot.ws.readyState !== WebSocket.OPEN) continue
      if (slot.activeGames >= slot.maxGames) continue
      eligible.push(slot)
    }
    if (eligible.length === 0) return null

    let candidates = eligible
    if (preferredRegion !== undefined && preferredRegion.trim().length > 0) {
      const wantRegion = preferredRegion.trim().toLowerCase()
      const regional = eligible.filter((slot) => slot.region === wantRegion)
      if (regional.length > 0) {
        candidates = regional
      }
    }

    candidates.sort((a, b) => {
      // Exact cross-multiplication avoids floating-point drift on activeGames / maxGames.
      const loadDiff = a.activeGames * b.maxGames - b.activeGames * a.maxGames
      if (loadDiff !== 0) return loadDiff
      if (a.activeGames !== b.activeGames) return a.activeGames - b.activeGames
      if (a.tickP95Ms !== b.tickP95Ms) return a.tickP95Ms - b.tickP95Ms
      return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0
    })

    return this.buildNodeSnapshot(candidates[0]!, this.clock.nowMs())
  }

  // ─── Control Plane -> Game Node RPC Dispatch ───────────────────────────────

  private sendRpcToSlot<M extends ControlToNodeRpcMethod>(
    slot: NodeSlot,
    method: M,
    params: ControlToNodeRpcMap[M]['req'],
    timeoutMs = this.cluster.rpcTimeoutMs,
  ): Promise<ControlToNodeRpcMap[M]['res']> {
    const ws = slot.ws
    if (slot.state === 'offline' || ws === null || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new RealmDomainError('SERVER_FULL', `Game node "${slot.nodeId}" is not connected`, 503),
      )
    }
    const reqId = this.nextRpcId++
    const frame: ControlToNodeRpcRequest<M> = {
      type: 'rpc_req',
      reqId,
      method,
      params,
    }
    return new Promise<ControlToNodeRpcMap[M]['res']>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (slot.pendingRpcs.delete(reqId)) {
          rejectPromise(
            new RealmDomainError(
              'INTERNAL_ERROR',
              `Cluster RPC "${method}" to node "${slot.nodeId}" timed out after ${timeoutMs}ms`,
              504,
            ),
          )
        }
      }, timeoutMs)

      slot.pendingRpcs.set(reqId, {
        resolve: (val) => resolvePromise(val as ControlToNodeRpcMap[M]['res']),
        reject: rejectPromise,
        timer,
      })

      if (!this.sendRaw(ws, frame)) {
        if (slot.pendingRpcs.delete(reqId)) {
          clearTimeout(timer)
          rejectPromise(
            new RealmDomainError(
              'SERVER_FULL',
              `Failed to send cluster RPC "${method}" to node "${slot.nodeId}"`,
              503,
            ),
          )
        }
      }
    })
  }

  private getSlotForGame(gameId: number): NodeSlot | null {
    const nodeId = this.gameToNode.get(gameId)
    if (nodeId === undefined) return null
    const slot = this.nodes.get(nodeId)
    if (
      slot === undefined ||
      slot.state === 'offline' ||
      slot.ws === null ||
      slot.ws.readyState !== WebSocket.OPEN
    ) {
      return null
    }
    return slot
  }

  async createGameOnNode(
    nodeId: string,
    payload: WorkerCreateGamePayload,
  ): Promise<AssignedGameResult> {
    if (this.shuttingDown) {
      throw new RealmDomainError('SERVER_FULL', 'Control Plane is shutting down', 503)
    }
    const slot = this.nodes.get(nodeId)
    if (slot === undefined || slot.state !== 'online' || slot.draining || slot.ws === null) {
      throw new RealmDomainError('SERVER_FULL', `Game node "${nodeId}" is unavailable`, 503)
    }
    if (slot.activeGames >= slot.maxGames) {
      throw new RealmDomainError('SERVER_FULL', `Game node "${nodeId}" is at game capacity`, 503)
    }
    // Synchronously reserve capacity before await so concurrent creates distribute evenly.
    slot.gameIds.add(payload.gameId)
    slot.activeGames = slot.gameIds.size
    this.gameToNode.set(payload.gameId, nodeId)

    try {
      return await this.sendRpcToSlot(slot, 'create_game', payload)
    } catch (err) {
      slot.gameIds.delete(payload.gameId)
      slot.activeGames = slot.gameIds.size
      if (this.gameToNode.get(payload.gameId) === nodeId) {
        this.gameToNode.delete(payload.gameId)
      }
      throw err
    }
  }

  async endGameOnNode(
    gameId: number,
    saveReason?: RealmSaveReason,
    timeoutMs?: number,
  ): Promise<{ readonly closed: boolean; readonly drainedSaves: number }> {
    const mappedNodeId = this.gameToNode.get(gameId)
    if (mappedNodeId === undefined) {
      return { closed: false, drainedSaves: 0 }
    }
    const slot = this.nodes.get(mappedNodeId)
    if (
      slot === undefined ||
      slot.state === 'offline' ||
      slot.ws === null ||
      slot.ws.readyState !== WebSocket.OPEN
    ) {
      throw new RealmDomainError(
        'SERVER_FULL',
        `Game node "${mappedNodeId}" hosting game ${gameId} is not connected`,
        503,
      )
    }
    const res = await this.sendRpcToSlot(
      slot,
      'end_game',
      {
        gameId,
        ...(saveReason !== undefined ? { saveReason } : {}),
      },
      timeoutMs,
    )
    if (res.closed) {
      slot.gameIds.delete(gameId)
      slot.activeGames = slot.gameIds.size
      if (this.gameToNode.get(gameId) === slot.nodeId) {
        this.gameToNode.delete(gameId)
      }
    }
    return res
  }

  async kickClientOnNode(
    gameId: number,
    clientId: number,
    reason?: string,
  ): Promise<boolean> {
    const mappedNodeId = this.gameToNode.get(gameId)
    if (mappedNodeId === undefined) return false
    const slot = this.nodes.get(mappedNodeId)
    if (
      slot === undefined ||
      slot.state === 'offline' ||
      slot.ws === null ||
      slot.ws.readyState !== WebSocket.OPEN
    ) {
      throw new RealmDomainError(
        'SERVER_FULL',
        `Game node "${mappedNodeId}" hosting game ${gameId} is not connected`,
        503,
      )
    }
    const res = await this.sendRpcToSlot(slot, 'kick_client', {
      gameId,
      clientId,
      ...(reason !== undefined ? { reason } : {}),
    })
    return res.kicked
  }

  async broadcastChatOnNode(
    gameId: number,
    clientId: number | 'all',
    message: string,
    opts?: {
      readonly chatType?: number | undefined
      readonly color?: number | undefined
      readonly senderName?: string | undefined
    },
  ): Promise<number> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) return 0
    const res = await this.sendRpcToSlot(slot, 'broadcast_chat', {
      gameId,
      clientId,
      message,
      ...(opts?.chatType !== undefined ? { chatType: opts.chatType } : {}),
      ...(opts?.color !== undefined ? { color: opts.color } : {}),
      ...(opts?.senderName !== undefined ? { senderName: opts.senderName } : {}),
    })
    return res.sent
  }

  async saveAllPlayersOnNode(gameId: number): Promise<number> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) return 0
    const res = await this.sendRpcToSlot(slot, 'save_all', { gameId })
    return res.savedCount ?? 0
  }

  async getRoomControlsOnNode(gameId: number): Promise<RoomControlSnapshot> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game ${gameId} is not active`, 404)
    }
    return await this.sendRpcToSlot(slot, 'room_control_get', { gameId })
  }

  async executeRoomControlOnNode(
    gameId: number,
    command: RoomControlCommand,
  ): Promise<RoomControlExecuteResult> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game ${gameId} is not active`, 404)
    }
    return await this.sendRpcToSlot(slot, 'room_control_exec', { gameId, command })
  }

  async notifyWorldEventSojOnNode(
    gameId: number,
    sojCount: number,
    emitS2c0x26: boolean,
  ): Promise<WorkerWorldEventSojNotifyResult> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) {
      return { accepted: false, deliveredClients: 0 }
    }
    try {
      return await this.sendRpcToSlot(slot, 'world_event_soj_notify', {
        gameId,
        sojCount,
        emitS2c0x26,
      })
    } catch (err) {
      this.logger.warn('control-hub', 'World event SoJ notification RPC failed on node', {
        nodeId: slot.nodeId,
        gameId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { accepted: false, deliveredClients: 0 }
    }
  }

  async triggerWorldEventDcloneOnNode(
    gameId: number,
    opts: {
      readonly sojCount?: number | undefined
      readonly forceRearm?: boolean | undefined
      readonly emitS2c0x26: boolean
      readonly allowSandbox?: boolean | undefined
    },
  ): Promise<WorkerWorldEventTriggerDcloneResult> {
    const slot = this.getSlotForGame(gameId)
    if (slot === null) {
      return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
    }
    try {
      return await this.sendRpcToSlot(slot, 'world_event_trigger_dclone', {
        gameId,
        ...(opts.sojCount !== undefined ? { sojCount: opts.sojCount } : {}),
        ...(opts.forceRearm !== undefined ? { forceRearm: opts.forceRearm } : {}),
        emitS2c0x26: opts.emitS2c0x26,
        ...(opts.allowSandbox !== undefined ? { allowSandbox: opts.allowSandbox } : {}),
      })
    } catch (err) {
      this.logger.warn('control-hub', 'World event DClone trigger RPC failed on node', {
        nodeId: slot.nodeId,
        gameId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { armed: false, alreadyWalked: false, alreadySpawned: false, deliveredClients: 0 }
    }
  }

  /**
   * Toggles per-node draining state. Returns `null` if `nodeId` is unknown.
   * Control Plane owns the authoritative drain state and pushes `set_drain` to the node if connected.
   */
  async setNodeDraining(
    nodeId: string,
    enabled: boolean,
    reason?: string | null,
  ): Promise<ClusterNodeStatusSnapshot | null> {
    const slot = this.nodes.get(nodeId)
    if (slot === undefined) return null
    slot.draining = enabled
    slot.drainReason = enabled ? (reason ?? null) : null
    if (slot.state !== 'offline') {
      slot.state = enabled ? 'draining' : 'online'
    }
    if (slot.ws !== null && slot.ws.readyState === WebSocket.OPEN) {
      try {
        await this.sendRpcToSlot(slot, 'set_drain', {
          enabled,
          reason: slot.drainReason,
        })
      } catch (err) {
        this.logger.warn('control-hub', 'Failed pushing set_drain RPC to game node', {
          nodeId,
          enabled,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return this.buildNodeSnapshot(slot, this.clock.nowMs())
  }

  // ─── Query & Telemetry Aggregation ─────────────────────────────────────────

  removeGameTracking(gameId: number): void {
    const nodeId = this.gameToNode.get(gameId)
    if (nodeId === undefined) return
    this.gameToNode.delete(gameId)
    const slot = this.nodes.get(nodeId)
    if (slot !== undefined) {
      slot.gameIds.delete(gameId)
      slot.activeGames = slot.gameIds.size
    }
  }

  getNodeIdForGame(gameId: number): string | undefined {
    return this.gameToNode.get(gameId)
  }

  getNodeRegion(nodeId: string): string | undefined {
    return this.nodes.get(nodeId)?.region
  }

  getNodeStatus(nodeId: string): ClusterNodeStatusSnapshot | null {
    const slot = this.nodes.get(nodeId)
    if (slot === undefined) return null
    return this.buildNodeSnapshot(slot, this.clock.nowMs())
  }

  listNodes(): readonly ClusterNodeStatusSnapshot[] {
    const nowMs = this.clock.nowMs()
    const sorted = Array.from(this.nodes.values()).sort((a, b) =>
      a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0,
    )
    return sorted.map((slot) => this.buildNodeSnapshot(slot, nowMs))
  }

  /** Alias for `listNodes()` used by Admin API / Prometheus status builders. */
  getClusterStatusSnapshot(): readonly ClusterNodeStatusSnapshot[] {
    return this.listNodes()
  }

  /** Aggregates per-worker stats snapshots across all non-offline nodes. */
  getAggregatedWorkers(): readonly WorkerStatsSnapshot[] {
    const sorted = Array.from(this.nodes.values())
      .filter((slot) => slot.state !== 'offline')
      .sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0))
    const out: WorkerStatsSnapshot[] = []
    let displayWorkerId = 0
    for (const slot of sorted) {
      for (const worker of slot.workers) {
        const ownedGames = worker.games.filter(
          (g) => slot.gameIds.has(g.gameId) && this.gameToNode.get(g.gameId) === slot.nodeId,
        )
        const ownedGameIds = worker.gameIds.filter(
          (gid) => slot.gameIds.has(gid) && this.gameToNode.get(gid) === slot.nodeId,
        )
        out.push({
          ...worker,
          workerId: displayWorkerId++,
          gameIds: ownedGameIds,
          games: ownedGames,
        })
      }
    }
    return out
  }

  /** Merges tick latency histograms across all non-offline nodes (active + retired). */
  getAggregatedTickHistogram(): TickLatencyHistogramSnapshot {
    const histograms: TickLatencyHistogramSnapshot[] = []
    for (const slot of this.nodes.values()) {
      if (slot.state === 'offline') continue
      if (slot.retiredHistogram.tickCount > 0) {
        histograms.push(slot.retiredHistogram)
      }
      for (const worker of slot.workers) {
        if (worker.histogram.tickCount > 0) {
          histograms.push(worker.histogram)
        }
      }
    }
    return histograms.length > 0 ? mergeTickHistograms(histograms) : createEmptyTickHistogram()
  }

  /** Actively polls `stats_req` from every connected node and refreshes cached telemetry. */
  async refreshAllNodeStats(timeoutMs = 2_000): Promise<readonly ClusterNodeStatusSnapshot[]> {
    const activeSlots = Array.from(this.nodes.values()).filter(
      (slot) => slot.state !== 'offline' && slot.ws !== null && slot.ws.readyState === WebSocket.OPEN,
    )
    await Promise.allSettled(
      activeSlots.map(async (slot) => {
        const stats: ClusterNodeStatsResponse = await this.sendRpcToSlot(
          slot,
          'stats_req',
          {},
          timeoutMs,
        )
        const nowMs = this.clock.nowMs()
        slot.lastHeartbeatAt = nowMs
        if (typeof stats !== 'object' || stats === null || Array.isArray(stats)) return
        const workers = sanitizeWorkerStatsList(stats.workers)
        if (workers !== null) {
          slot.workers = workers
        }
        const retiredHistogram = sanitizeTickHistogram(stats.retiredHistogram)
        if (retiredHistogram !== null) {
          slot.retiredHistogram = retiredHistogram
        }
        slot.activeGames = Math.max(slot.gameIds.size, toNonNegativeInt(stats.activeGames))
        slot.activeClients = toNonNegativeInt(stats.activeClients)
        slot.rssBytes = toNonNegativeInt(stats.rssBytes)
        slot.heapUsedBytes = toNonNegativeInt(stats.heapUsedBytes)
        const merged = mergeTickHistograms([
          slot.retiredHistogram,
          ...slot.workers.map((w) => w.histogram),
        ])
        slot.tickAvgMs = toNonNegativeFinite(merged.avgMs)
        slot.tickP95Ms = toNonNegativeFinite(merged.p95Ms)
        slot.tickP99Ms = toNonNegativeFinite(merged.p99Ms)
      }),
    )
    return this.listNodes()
  }

  /** Awaits any in-flight `onNodeOffline` / `onNodeRebooted` callbacks. */
  async waitForLifecycleHandlers(): Promise<void> {
    while (this.pendingLifecyclePromises.size > 0) {
      await Promise.allSettled(Array.from(this.pendingLifecyclePromises))
    }
  }

  private buildNodeSnapshot(slot: NodeSlot, nowMs: number): ClusterNodeStatusSnapshot {
    return {
      nodeId: slot.nodeId,
      nodeBootId: slot.nodeBootId,
      region: slot.region,
      state: slot.state,
      draining: slot.draining,
      drainReason: slot.drainReason,
      workerMode: slot.workerMode,
      drlgHash: slot.drlgHash,
      maxGames: slot.maxGames,
      activeGames: slot.activeGames,
      activeClients: slot.activeClients,
      tickAvgMs: slot.tickAvgMs,
      tickP95Ms: slot.tickP95Ms,
      tickP99Ms: slot.tickP99Ms,
      rssBytes: slot.rssBytes,
      heapUsedBytes: slot.heapUsedBytes,
      connectedAt: slot.connectedAt,
      lastHeartbeatAt: slot.lastHeartbeatAt,
      heartbeatAgeMs: Math.max(0, nowMs - slot.lastHeartbeatAt),
      offlineAt: slot.offlineAt,
    }
  }

  // ─── Graceful Shutdown ─────────────────────────────────────────────────────

  close(): Promise<void> {
    if (this.closePromise !== null) return this.closePromise
    this.closePromise = this.performClose()
    return this.closePromise
  }

  private async performClose(): Promise<void> {
    this.shuttingDown = true
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer)
      this.watchdogTimer = null
    }
    const pendingClose = new Set<WebSocket>()
    const initiateGracefulClose = (ws: WebSocket): void => {
      if (pendingClose.has(ws)) return
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        pendingClose.add(ws)
        try {
          ws.close(CLUSTER_CLOSE_SHUTDOWN, 'Control Plane shutting down')
        } catch {
          pendingClose.delete(ws)
          ws.terminate()
        }
      }
    }

    for (const unauthed of Array.from(this.unauthedConns)) {
      clearTimeout(unauthed.authTimer)
      unauthed.completed = true
      initiateGracefulClose(unauthed.ws)
    }
    this.unauthedConns.clear()

    for (const slot of this.nodes.values()) {
      this.rejectSlotPendingRpcs(slot, 'Control Plane shutting down')
      const ws = slot.ws
      slot.ws = null
      if (ws !== null) {
        initiateGracefulClose(ws)
      }
    }

    for (const ws of Array.from(this.allWsConns)) {
      initiateGracefulClose(ws)
    }

    if (pendingClose.size > 0) {
      await new Promise<void>((resolveFlush) => {
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolveFlush()
        }
        const timer: ReturnType<typeof setTimeout> = setTimeout(finish, CLUSTER_CLOSE_FLUSH_MS)
        if (typeof timer === 'object' && 'unref' in timer) {
          timer.unref()
        }
        for (const ws of Array.from(pendingClose)) {
          if (ws.readyState === WebSocket.CLOSED) {
            pendingClose.delete(ws)
            continue
          }
          ws.once('close', () => {
            pendingClose.delete(ws)
            if (pendingClose.size === 0) finish()
          })
        }
        if (pendingClose.size === 0) finish()
      })
    }

    for (const ws of Array.from(this.allWsConns)) {
      try {
        ws.terminate()
      } catch {
        // ignore
      }
    }
    this.allWsConns.clear()

    await new Promise<void>((resolveWss) => {
      this.wss.close(() => resolveWss())
    })

    if (this.started) {
      await new Promise<void>((resolveHttp) => {
        this.httpServer.close(() => resolveHttp())
        for (const sock of Array.from(this.activeSockets)) {
          sock.destroy()
        }
      })
    }
    this.activeSockets.clear()
    await this.waitForLifecycleHandlers()
  }
}
