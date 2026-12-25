/**
 * Issue #2212 Stage 2 Milestone M4b — Multi-Node Integration, Cross-Node Feature Parity,
 * Fault-Injection (`STALE_EPOCH`, Active Kick `4010`, Real Child-Process `SIGKILL` & Reboot
 * Reclaim, `SaveCoordinator` Retry Deduplication), Admin RBAC, SQLite Audit Mirror &
 * Prometheus Cluster Observability (`tests/realm-server/cluster-multi-node.test.ts`).
 *
 * Covers every requirement in SPEC_2212.md §7 Item 3:
 * 1. Unified-Entry Routing (Zero Client Change): 1 Control Plane (SQLite WAL) + 2 Game Nodes
 *    (`gs-01` cn-sh, `gs-02` cn-hk) + local HTTP/WS reverse proxy (`/api/v1/*`, `/ws/chat`,
 *    `/ws/game/gs-01`, `/ws/game/gs-02`, `/admin` 404); Control Plane rejects `/ws/game` 404;
 *    Game Node rejects `/ws/game/<otherNodeId>` 404.
 * 2. Security & Handshake Hardening: invalid HMAC, stale clock skew, nonce replay, pre-auth
 *    frame rejection, mismatched `drlgHash`, non-loopback `ws://` guard, and cross-node
 *    ticket theft rejected WITHOUT burning the legitimate node's join ticket.
 * 3. Region/Load Scheduling, Cross-Node `.d2s` Persistence (<1s) & `#2200` Session Resume
 *    (automatic `HELLO (RESUME)` via `validate_resume_auth` + revoked/banned account rejection).
 * 4. Full Cross-Node Feature Parity: `S2C 0x26` global & room broadcasts, `#2207` `/w` & `/r`
 *    whispers (`gs-01` <-> `gs-02` <-> Lobby), `#2203` SoJ sale & DClone walk (`register_ok`
 *    sync + `world_event_soj_sold` -> `S2C 0x5A` 0x11/0x12 + SQLite persistence), `#2201` Room
 *    Controls (`ctrl_pause` `0x05 CONTROL` & sandbox save suppression), Admin `kick`,
 *    `forceCloseRoom` save drain, per-node `drain`, and `kickFirst` rollback with
 *    `pendingAdminHold` handoff on mid-kick node offline.
 * 5. All 4 Mandatory Fault Injections (FI-1 Split-Brain & `STALE_EPOCH` + single-client blast
 *    radius; FI-2 Active Kick `4010` before lease expiry; FI-3 Real child-process `SIGKILL` &
 *    new-`nodeBootId` immediate reclaim; FI-4 `SaveCoordinator` retry deduplication).
 * 6. Observability, Multi-Admin RBAC, SQLite Audit Mirror & Prometheus v0.0.4 Cluster Metrics.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, symlinkSync } from 'node:fs'
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http'
import { connect as netConnect, type AddressInfo, type Socket } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  REALM_GAME_PROTOCOL_VERSION_113C,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsS2cPacket,
  decodeRealmGameControlPayload,
  decodeRealmGameFrame,
  encodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  getDefault113cItemDataTables,
  nextRealmGameSeq,
  readD2sSave113c,
  uuidStringToBytes,
  writeD2sSave113c,
  type ChatEvent,
  type GameServerAdapter,
  type RealmGameControlPayload,
  type RealmGameResumeEvent,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import {
  CharacterService,
  RealmDomainError,
  type CharacterStore,
  type RealmStorage,
} from '../../src/server-host/index.ts'
import {
  CLUSTER_CLOSE_AUTH_FAILED,
  CLUSTER_CLOSE_DRLG_MISMATCH,
  CLUSTER_CLOSE_PROTOCOL_ERROR,
  CLUSTER_CLOSE_REPLACED,
  CLUSTER_CLOSE_SHUTDOWN,
  CLUSTER_PROTOCOL_VERSION,
  RealmLogger,
  SYNTHETIC_DRLG_HASH,
  SaveCoordinator,
  SqliteRealmStorage,
  computeNodeRegisterMac,
  computeServerAckMac,
  createEmptyTickHistogram,
  encodeClusterMessage,
  generateClusterNonce,
  hashAdminSecretSaltedSha256,
  parseClusterMessage,
  resolveRealmServerConfig,
  startGameNode,
  startRealmServer,
  type ClusterRegisterOkMessage,
  type ClusterWireMessage,
  type GameNodeHandle,
  type RealmLogEntry,
  type RealmServerHandle,
  type RemoteJoinAcceptPayload,
  type RemoteRenewLeasesResponse,
  type RemoteSaveCharResponse,
} from '../../realm-server/index.ts'
import {
  CLUSTER_CONTROL_PLANE_READY_PREFIX,
  CLUSTER_GAME_NODE_READY_PREFIX,
  type ClusterControlPlaneReadyPayload,
} from './cluster-game-node-driver.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')
const TSX_BIN = resolve(REPO_ROOT, 'node_modules', '.bin', 'tsx')
const GAME_NODE_DRIVER = resolve(REPO_ROOT, 'tests', 'realm-server', 'cluster-game-node-driver.ts')
const DRLG_DIR = resolve(REPO_ROOT, 'public', 'act-packs', 'tiles')
const TABLES = getDefault113cItemDataTables()

const CLUSTER_SECRET = 'test-cluster-shared-secret-2212-a9f3c7e1'
const ADMIN_LEGACY_TOKEN = 'test-cluster-admin-token-2212-f4b2d8'
const USER_PASS = 'ClusterPass2212!'

// Strict Prometheus v0.0.4 parsers (mirrors deploy-and-metrics.test.ts).
const PROM_SAMPLE_LINE_RE =
  /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\["\\n])*"(?:,[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\["\\n])*")*)\})? ([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)$/
const PROM_HELP_RE = /^# HELP ([a-zA-Z_:][a-zA-Z0-9_:]*) .+$/
const PROM_TYPE_RE = /^# TYPE ([a-zA-Z_:][a-zA-Z0-9_:]*) (counter|gauge|histogram|summary|untyped)$/

interface ParsedPromSample {
  readonly name: string
  readonly labels: Readonly<Record<string, string>>
  readonly value: number
}

interface ParsedPromExposition {
  readonly helps: ReadonlyMap<string, string>
  readonly types: ReadonlyMap<string, string>
  readonly samples: readonly ParsedPromSample[]
}

function parsePromLabels(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (raw.length === 0) return out
  const pairRe = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\\n]|\\["\\n])*)"/g
  let m: RegExpExecArray | null
  while ((m = pairRe.exec(raw)) !== null) {
    out[m[1]!] = m[2]!
  }
  return out
}

function parseAndValidatePrometheus(text: string): ParsedPromExposition {
  expect(text.endsWith('\n')).toBe(true)
  const helps = new Map<string, string>()
  const types = new Map<string, string>()
  const samples: ParsedPromSample[] = []
  const lines = text.slice(0, -1).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.length === 0) continue
    if (line.startsWith('# HELP ')) {
      const m = PROM_HELP_RE.exec(line)
      expect(m, `Invalid # HELP line: ${line}`).not.toBeNull()
      helps.set(m![1]!, line)
      continue
    }
    if (line.startsWith('# TYPE ')) {
      const m = PROM_TYPE_RE.exec(line)
      expect(m, `Invalid # TYPE line: ${line}`).not.toBeNull()
      types.set(m![1]!, m![2]!)
      continue
    }
    const m = PROM_SAMPLE_LINE_RE.exec(line)
    expect(m, `Invalid Prometheus sample line: ${line}`).not.toBeNull()
    const value = Number(m![3]!)
    expect(Number.isFinite(value)).toBe(true)
    samples.push({ name: m![1]!, labels: parsePromLabels(m![2] ?? ''), value })
  }
  for (const name of types.keys()) expect(helps.has(name)).toBe(true)
  for (const name of helps.keys()) expect(types.has(name)).toBe(true)
  return { helps, types, samples }
}

function getMetricValue(
  parsed: ParsedPromExposition,
  name: string,
  matchLabels?: Readonly<Record<string, string>>,
): number {
  const matched = parsed.samples.filter((s) => {
    if (s.name !== name) return false
    if (matchLabels === undefined) return Object.keys(s.labels).length === 0
    for (const [k, v] of Object.entries(matchLabels)) {
      if (s.labels[k] !== v) return false
    }
    return Object.keys(s.labels).length === Object.keys(matchLabels).length
  })
  expect(matched.length, `Expected 1 sample for ${name} ${JSON.stringify(matchLabels ?? {})}`).toBe(1)
  return matched[0]!.value
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength).slice()
  }
  return new Uint8Array(data.slice(0))
}

function rawDataToArrayBuffer(data: RawData): ArrayBuffer {
  const u8 = rawDataToUint8(data)
  const out = new Uint8Array(u8.byteLength)
  out.set(u8)
  return out.buffer
}

function encodeRawUtf8C2s0x15(text: string, whisperTo = '', chatType = 0x01): Uint8Array {
  const s1 = Buffer.from(text, 'utf8')
  const s2 = Buffer.from(whisperTo, 'utf8')
  const out = new Uint8Array(3 + s1.byteLength + 1 + s2.byteLength + 1 + 1)
  out[0] = 0x15
  out[1] = chatType & 0xff
  out[2] = 0x00
  out.set(s1, 3)
  out[3 + s1.byteLength] = 0x00
  out.set(s2, 4 + s1.byteLength)
  out[4 + s1.byteLength + s2.byteLength] = 0x00
  out[out.byteLength - 1] = 0x00
  return out
}

// ─── Unified HTTP/WS Reverse Proxy (Simulating deploy/nginx-d2-realm-cluster) ─

interface UnifiedProxyHandle {
  readonly port: number
  readonly url: string
  readonly wsBaseUrl: string
  readonly upstreamCloseRecords: Array<{
    readonly path: string
    readonly code: number
    readonly reason: string
    /** `Date.now()` when the Game Node closed its side (set in the close handler, not by a poll). */
    readonly at: number
  }>
  setNodeTarget(nodeId: string, targetBaseUrl: string): void
  close(): Promise<void>
}

async function startUnifiedProxy(opts: {
  readonly controlUrl: string
  readonly initialNodes?: Readonly<Record<string, string>> | undefined
}): Promise<UnifiedProxyHandle> {
  const nodeTargets = new Map<string, string>()
  const upstreamCloseRecords: Array<{
    readonly path: string
    readonly code: number
    readonly reason: string
    readonly at: number
  }> = []
  if (opts.initialNodes !== undefined) {
    for (const [k, v] of Object.entries(opts.initialNodes)) {
      nodeTargets.set(k, v)
    }
  }
  const controlParsed = new URL(opts.controlUrl)
  const wss = new WebSocketServer({ noServer: true })
  const openPairs = new Set<{ readonly client: WebSocket; readonly upstream: WebSocket }>()
  const sockets = new Set<Socket>()

  const server: HttpServer = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = req.url ?? '/'
    if (reqUrl.startsWith('/admin')) {
      res.statusCode = 404
      res.end('Not Found')
      return
    }
    const upstreamReq = httpRequest(
      {
        host: controlParsed.hostname,
        port: Number(controlParsed.port),
        method: req.method ?? 'GET',
        path: reqUrl,
        headers: {
          ...req.headers,
          host: controlParsed.host,
          'x-forwarded-for': req.socket.remoteAddress ?? '127.0.0.1',
        },
      },
      (upstreamRes) => {
        res.statusCode = upstreamRes.statusCode ?? 502
        for (const [k, v] of Object.entries(upstreamRes.headers)) {
          if (v !== undefined) res.setHeader(k, v)
        }
        upstreamRes.pipe(res)
      },
    )
    upstreamReq.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 502
        res.end('Bad Gateway')
      }
    })
    req.pipe(upstreamReq)
  })

  server.on('connection', (sock: Socket) => {
    sockets.add(sock)
    sock.once('close', () => sockets.delete(sock))
  })

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const rawPath = (req.url ?? '/').split('?')[0] ?? '/'
    let upstreamWsUrl: string | null = null
    if (rawPath === '/ws/chat') {
      upstreamWsUrl = `ws://${controlParsed.host}${req.url ?? '/ws/chat'}`
    } else if (rawPath.startsWith('/ws/game/')) {
      const nodeId = rawPath.slice('/ws/game/'.length)
      const target = nodeTargets.get(nodeId)
      if (target !== undefined) {
        const parsed = new URL(target)
        upstreamWsUrl = `ws://${parsed.host}${req.url ?? rawPath}`
      }
    }

    if (upstreamWsUrl === null) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      const upstreamWs = new WebSocket(upstreamWsUrl!, {
        headers: { 'x-forwarded-for': req.socket.remoteAddress ?? '127.0.0.1' },
      })
      const pair = { client: clientWs, upstream: upstreamWs }
      openPairs.add(pair)

      const pendingToUpstream: Array<{ readonly data: RawData; readonly isBinary: boolean }> = []
      let upstreamOpen = false

      const safeClose = (ws: WebSocket, code: number, reason: string): void => {
        if (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING) return
        const validCode =
          code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000
        try {
          ws.close(validCode, reason)
        } catch {
          ws.terminate()
        }
      }

      upstreamWs.on('open', () => {
        upstreamOpen = true
        while (pendingToUpstream.length > 0 && upstreamWs.readyState === WebSocket.OPEN) {
          const item = pendingToUpstream.shift()!
          upstreamWs.send(item.data, { binary: item.isBinary })
        }
      })

      clientWs.on('message', (data: RawData, isBinary: boolean) => {
        if (upstreamOpen && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary })
        } else if (!upstreamOpen) {
          pendingToUpstream.push({ data, isBinary })
        }
      })

      upstreamWs.on('message', (data: RawData, isBinary: boolean) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary })
        }
      })

      clientWs.on('close', (code: number, reasonBuf: Buffer) => {
        openPairs.delete(pair)
        if (code === 1006) {
          upstreamWs.terminate()
        } else {
          safeClose(upstreamWs, code, reasonBuf.toString('utf8'))
        }
      })
      upstreamWs.on('close', (code: number, reasonBuf: Buffer) => {
        const reason = reasonBuf.toString('utf8')
        upstreamCloseRecords.push({ path: rawPath, code, reason, at: Date.now() })
        openPairs.delete(pair)
        if (code === 1006) {
          clientWs.terminate()
        } else {
          safeClose(clientWs, code, reason)
        }
      })
      clientWs.on('error', () => {
        upstreamWs.terminate()
      })
      upstreamWs.on('error', () => {
        clientWs.terminate()
      })
    })
  })

  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rej)
      res()
    })
  })

  const port = (server.address() as AddressInfo).port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    wsBaseUrl: `ws://127.0.0.1:${port}`,
    upstreamCloseRecords,
    setNodeTarget(nodeId: string, targetBaseUrl: string): void {
      nodeTargets.set(nodeId, targetBaseUrl)
    },
    async close(): Promise<void> {
      for (const pair of Array.from(openPairs)) {
        try {
          pair.client.terminate()
        } catch {
          // ignore
        }
        try {
          pair.upstream.terminate()
        } catch {
          // ignore
        }
      }
      openPairs.clear()
      await new Promise<void>((res) => wss.close(() => res()))
      await new Promise<void>((res) => {
        server.close(() => res())
        for (const s of Array.from(sockets)) s.destroy()
      })
      sockets.clear()
    },
  }
}

// ─── Transparent Cluster RPC Intercept Proxy (Black-Box Fault Injection) ─────

interface ClusterRpcProxyHandle {
  readonly url: string
  readonly observedRegisterOk: ClusterRegisterOkMessage[]
  /** `renew_leases` requests forwarded to the Control Plane whose response has not come back yet. */
  readonly inFlightRenewLeases: number
  setDropRenewLeases(drop: boolean): void
  setPartitioned(partitioned: boolean): void
  injectNodeToControl(msg: ClusterWireMessage): boolean
  /**
   * Intercepts Game Node -> Control Plane frames. `'drop'` discards the frame; a promise holds it
   * and forwards it when the promise resolves; anything else forwards it unchanged.
   */
  setNodeToControlHook(hook: ClusterNodeToControlHook | null): void
  /**
   * Intercepts Control Plane -> Game Node frames. `requestMethod` is the method of the node RPC a
   * `node_rpc_res` answers. Returning a message replaces the frame; `'drop'` discards it.
   */
  setControlToNodeHook(hook: ClusterControlToNodeHook | null): void
  /** Every parsed frame relayed in either direction (`n2c` = node -> Control Plane), with arrival time. */
  readonly frames: Array<{ readonly dir: 'n2c' | 'c2n'; readonly msg: ClusterWireMessage; readonly at: number }>
  /** Points future node connections at a different Control Plane hub. */
  setTarget(controlHubUrl: string): void
  /** Drops the current link once (the node reconnects through the proxy with its normal backoff). */
  dropLink(): void
  close(): Promise<void>
}

type ClusterNodeToControlHook = (msg: ClusterWireMessage) => 'forward' | 'drop' | Promise<void>
type ClusterControlToNodeHook = (
  msg: ClusterWireMessage,
  requestMethod: string | undefined,
) => 'forward' | 'drop' | ClusterWireMessage | Promise<void>

async function startClusterRpcInterceptProxy(initialControlHubUrl: string): Promise<ClusterRpcProxyHandle> {
  let controlHubUrl = initialControlHubUrl
  const frames: ClusterRpcProxyHandle['frames'] = []
  const wss = new WebSocketServer({ noServer: true })
  const sockets = new Set<Socket>()
  const observedRegisterOk: ClusterRegisterOkMessage[] = []
  let dropRenewLeases = false
  let partitioned = false
  let activeNodeWs: WebSocket | null = null
  let activeControlWs: WebSocket | null = null
  let nodeToControlHook: ClusterNodeToControlHook | null = null
  let controlToNodeHook: ClusterControlToNodeHook | null = null
  const methodByNodeReqId = new Map<number, string>()
  const inFlightRenewReqIds = new Set<number>()

  const server = createHttpServer((_req, res) => {
    res.statusCode = 404
    res.end('Cluster proxy')
  })
  server.on('connection', (sock: Socket) => {
    sockets.add(sock)
    sock.once('close', () => sockets.delete(sock))
  })

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (partitioned) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (nodeWs) => {
      const controlWs = new WebSocket(controlHubUrl)
      activeNodeWs = nodeWs
      activeControlWs = controlWs
      methodByNodeReqId.clear()
      inFlightRenewReqIds.clear()
      const pending: Array<{ readonly data: RawData; readonly isBinary: boolean }> = []
      let controlOpen = false

      controlWs.on('open', () => {
        controlOpen = true
        while (pending.length > 0 && controlWs.readyState === WebSocket.OPEN) {
          const item = pending.shift()!
          controlWs.send(item.data, { binary: item.isBinary })
        }
      })

      nodeWs.on('message', (data: RawData, isBinary: boolean) => {
        if (partitioned) return
        const parsed = parseClusterMessage(data)
        if (parsed !== null) frames.push({ dir: 'n2c', msg: parsed, at: Date.now() })
        if (
          dropRenewLeases &&
          parsed !== null &&
          parsed.type === 'node_rpc_req' &&
          parsed.method === 'renew_leases'
        ) {
          // Blackhole renew_leases completely so node's monotonic lease watchdog triggers 4010!
          return
        }
        const forward = (): void => {
          if (parsed !== null && parsed.type === 'node_rpc_req') {
            methodByNodeReqId.set(parsed.reqId, parsed.method)
            if (parsed.method === 'renew_leases') inFlightRenewReqIds.add(parsed.reqId)
          }
          if (controlOpen && controlWs.readyState === WebSocket.OPEN) {
            controlWs.send(data, { binary: isBinary })
          } else if (!controlOpen) {
            pending.push({ data, isBinary })
          }
        }
        if (parsed !== null && nodeToControlHook !== null) {
          const verdict = nodeToControlHook(parsed)
          if (verdict === 'drop') return
          if (verdict !== 'forward') {
            void verdict.then(forward)
            return
          }
        }
        forward()
      })

      controlWs.on('message', (data: RawData, isBinary: boolean) => {
        if (partitioned) return
        const parsed = parseClusterMessage(data)
        if (parsed !== null) frames.push({ dir: 'c2n', msg: parsed, at: Date.now() })
        if (parsed !== null && parsed.type === 'register_ok') {
          observedRegisterOk.push(parsed)
        }
        let requestMethod: string | undefined
        if (parsed !== null && parsed.type === 'node_rpc_res') {
          requestMethod = methodByNodeReqId.get(parsed.reqId)
          methodByNodeReqId.delete(parsed.reqId)
          inFlightRenewReqIds.delete(parsed.reqId)
        }
        if (parsed !== null && controlToNodeHook !== null) {
          const verdict = controlToNodeHook(parsed, requestMethod)
          if (verdict === 'drop') return
          if (verdict instanceof Promise) {
            void verdict.then(() => {
              if (nodeWs.readyState === WebSocket.OPEN) nodeWs.send(data, { binary: isBinary })
            })
            return
          }
          if (verdict !== 'forward') {
            if (nodeWs.readyState === WebSocket.OPEN) nodeWs.send(encodeClusterMessage(verdict))
            return
          }
        }
        if (nodeWs.readyState === WebSocket.OPEN) {
          nodeWs.send(data, { binary: isBinary })
        }
      })

      nodeWs.on('close', () => {
        if (activeNodeWs === nodeWs) activeNodeWs = null
        try {
          controlWs.terminate()
        } catch {
          // ignore
        }
      })
      controlWs.on('close', () => {
        if (activeControlWs === controlWs) activeControlWs = null
        try {
          nodeWs.terminate()
        } catch {
          // ignore
        }
      })
      nodeWs.on('error', () => controlWs.terminate())
      controlWs.on('error', () => nodeWs.terminate())
    })
  })

  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rej)
      res()
    })
  })
  const port = (server.address() as AddressInfo).port
  return {
    url: `ws://127.0.0.1:${port}`,
    observedRegisterOk,
    frames,
    setTarget(nextControlHubUrl: string): void {
      controlHubUrl = nextControlHubUrl
    },
    dropLink(): void {
      try {
        activeControlWs?.terminate()
      } catch {
        // ignore
      }
      try {
        activeNodeWs?.terminate()
      } catch {
        // ignore
      }
    },
    get inFlightRenewLeases(): number {
      return inFlightRenewReqIds.size
    },
    setDropRenewLeases(drop: boolean): void {
      dropRenewLeases = drop
    },
    setNodeToControlHook(hook: ClusterNodeToControlHook | null): void {
      nodeToControlHook = hook
    },
    setControlToNodeHook(hook: ClusterControlToNodeHook | null): void {
      controlToNodeHook = hook
    },
    setPartitioned(next: boolean): void {
      partitioned = next
      if (next) {
        try {
          activeControlWs?.terminate()
        } catch {
          // ignore
        }
        try {
          activeNodeWs?.terminate()
        } catch {
          // ignore
        }
      }
    },
    injectNodeToControl(msg: ClusterWireMessage): boolean {
      if (activeControlWs === null || activeControlWs.readyState !== WebSocket.OPEN) return false
      activeControlWs.send(encodeClusterMessage(msg))
      return true
    },
    async close(): Promise<void> {
      try {
        activeNodeWs?.terminate()
      } catch {
        // ignore
      }
      try {
        activeControlWs?.terminate()
      } catch {
        // ignore
      }
      await new Promise<void>((res) => wss.close(() => res()))
      await new Promise<void>((res) => {
        server.close(() => res())
        for (const s of Array.from(sockets)) s.destroy()
      })
      sockets.clear()
    },
  }
}

// ─── Sniffed Cluster Client (`createRealmOnlineFlow` + S2C 0x26/0x5A/CONTROL) ─

interface Sniffed26 {
  readonly chatType: number
  readonly color: number
  readonly from: string
  readonly text: string
}

interface Sniffed5A {
  readonly eventType: number
  readonly color: number
  readonly arg: number
}

interface ClusterSniffedClient {
  readonly flow: RealmOnlineFlow
  adapter: GameServerAdapter | null
  readonly gameUrls: string[]
  readonly events26: Sniffed26[]
  readonly events5A: Sniffed5A[]
  readonly controlFrames: RealmGameControlPayload[]
  readonly lobbyEvents: ChatEvent[]
  readonly resumeEvents: RealmGameResumeEvent[]
  readonly closeRecords: Array<{
    readonly url: string
    readonly code: number
    readonly reason: string
    readonly at: number
  }>
  sendRawC2sBytes(payload: Uint8Array): void
  terminateActiveGameSocket(): void
}

function createClusterSniffedClient(baseUrl: string): ClusterSniffedClient {
  const gameUrls: string[] = []
  const events26: Sniffed26[] = []
  const events5A: Sniffed5A[] = []
  const controlFrames: RealmGameControlPayload[] = []
  const lobbyEvents: ChatEvent[] = []
  const resumeEvents: RealmGameResumeEvent[] = []
  const closeRecords: Array<{
    readonly url: string
    readonly code: number
    readonly reason: string
    readonly at: number
  }> = []
  let activeGameWs: WebSocket | null = null
  let lastSessionId: Uint8Array | null = null
  let lastClientTxSeq = 1
  let lastServerRxSeq = 0

  const WebSocketCtor: RealmWebSocketCtor = class ClusterSniffWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly isGame: boolean
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.isGame = url.includes('/ws/game')
      this.framer = this.isGame ? new D2gsS2cFramer() : null
      if (this.isGame) gameUrls.push(url)
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      if (this.isGame) activeGameWs = this.ws

      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              lastSessionId = frame.sessionId.slice()
              if (frame.seq > 0) lastServerRxSeq = frame.seq
              if (frame.frameType === RealmGameFrameType.CONTROL) {
                const ctrl = decodeRealmGameControlPayload(frame.payload)
                if (ctrl !== null) controlFrames.push(ctrl)
              } else if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const pkt of this.framer.push(frame.payload)) {
                  const raw = pkt.bytes
                  if (raw[0] === 0x5a && raw.byteLength === 40) {
                    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
                    events5A.push({
                      eventType: raw[1]!,
                      color: raw[2]!,
                      arg: dv.getUint32(3, true),
                    })
                  } else if (raw[0] === 0x26 && raw.byteLength >= 12) {
                    const dec = decodeD2gsS2cPacket(raw, { tables: TABLES, encoding: 'gbk', rttMs: 0 })
                    if (dec.type === 'Chat') {
                      events26.push({
                        chatType: raw[1]!,
                        color: raw[8]!,
                        from: dec.from ?? '',
                        text: dec.text,
                      })
                    }
                  }
                }
              }
            } catch {
              // ignore non-DATA frames
            }
          }
          this.onmessage?.({ data: rawDataToArrayBuffer(data) })
        } else {
          const text = Buffer.from(rawDataToUint8(data)).toString('utf8')
          this.onmessage?.({ data: text })
        }
      })
      this.ws.on('error', (err: Error) => this.onerror?.(err))
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        const reason = reasonBuf.toString('utf8')
        closeRecords.push({ url, code, reason, at: Date.now() })
        if (this.isGame && activeGameWs === this.ws) activeGameWs = null
        this.onclose?.({ code, reason })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }

    get bufferedAmount(): number {
      return this.ws.bufferedAmount
    }

    send(data: string | Uint8Array): void {
      if (this.isGame && data instanceof Uint8Array) {
        try {
          const frame = decodeRealmGameFrame(data)
          lastSessionId = frame.sessionId.slice()
          if (frame.frameType === RealmGameFrameType.DATA && frame.seq > 0) {
            if (frame.seq <= lastClientTxSeq) {
              const patched = data.slice()
              lastClientTxSeq = nextRealmGameSeq(lastClientTxSeq)
              new DataView(patched.buffer, patched.byteOffset, patched.byteLength).setUint32(
                4,
                lastClientTxSeq >>> 0,
                true,
              )
              this.ws.send(patched)
              return
            }
            lastClientTxSeq = frame.seq
          }
        } catch {
          // ignore
        }
      }
      this.ws.send(data)
    }

    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        if (code !== undefined) this.ws.close(code, reason)
        else this.ws.close()
      }
    }
  }

  const flow = createRealmOnlineFlow({
    baseUrl,
    itemTables: TABLES,
    WebSocketCtor,
    requestTimeoutMs: 15_000,
    wsConnectTimeoutMs: 15_000,
    gameHandshakeTimeoutMs: 15_000,
  })
  flow.onChatEvent((ev) => lobbyEvents.push(ev))
  flow.onGameResume((ev) => resumeEvents.push(ev))

  return {
    flow,
    adapter: null,
    gameUrls,
    events26,
    events5A,
    controlFrames,
    lobbyEvents,
    resumeEvents,
    closeRecords,
    sendRawC2sBytes(payload: Uint8Array): void {
      if (activeGameWs === null || activeGameWs.readyState !== WebSocket.OPEN || lastSessionId === null) {
        throw new Error('Active /ws/game socket not ready')
      }
      lastClientTxSeq = nextRealmGameSeq(lastClientTxSeq)
      const frame = encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: lastClientTxSeq,
        ackSeq: lastServerRxSeq,
        sessionId: lastSessionId,
        payload,
      })
      activeGameWs.send(frame)
    },
    terminateActiveGameSocket(): void {
      if (activeGameWs !== null) {
        activeGameWs.terminate()
      }
    },
  }
}

async function createRoomViaApi(
  baseUrl: string,
  sessionToken: string,
  body: {
    readonly name: string
    readonly charName: string
    readonly difficulty?: 0 | 1 | 2
    readonly maxPlayers?: number
    readonly region?: string
  },
): Promise<{ readonly gameId: number; readonly name: string }> {
  const res = await fetch(`${baseUrl}/api/v1/games`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const json = (await res.json()) as { ok: boolean; gameId: number; name: string; message?: string }
  if (!res.ok) {
    throw new Error(`POST /api/v1/games failed (${res.status}): ${json.message ?? JSON.stringify(json)}`)
  }
  return { gameId: json.gameId, name: json.name }
}

async function loginApiSession(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const json = (await res.json()) as { ok: boolean; sessionToken?: string; token?: string }
  expect(res.ok).toBe(true)
  const tok = json.sessionToken ?? json.token ?? ''
  expect(tok.length).toBeGreaterThan(0)
  return tok
}

async function spendOneStrengthPoint(
  adapter: GameServerAdapter,
  expectedRemainingStatPts: number,
): Promise<void> {
  let updated = false
  const off = adapter.onEvent((ev) => {
    if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === expectedRemainingStatPts) {
      updated = true
    }
  })
  try {
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => updated, 5_000, 20, `StatSet statpts=${expectedRemainingStatPts}`)
  } finally {
    off()
  }
}

interface SpawnedDriverProcess<TReady extends { readonly pid: number }> {
  readonly child: ChildProcess
  readonly ready: TReady
  killHard(): Promise<void>
}

type SpawnedChildNode = SpawnedDriverProcess<{
  readonly pid: number
  readonly nodeId: string
  readonly nodeBootId: string
  readonly region: string
  readonly host: string
  readonly port: number
  readonly url: string
  readonly wsBaseUrl: string
  readonly wsGamePath: string
  readonly drlgHash: string
}>

function spawnChildGameNode(args: readonly string[]): Promise<SpawnedChildNode> {
  return spawnDriverProcess<SpawnedChildNode['ready']>(args, CLUSTER_GAME_NODE_READY_PREFIX)
}

async function spawnDriverProcess<TReady extends { readonly pid: number }>(
  args: readonly string[],
  readyPrefix: string,
): Promise<SpawnedDriverProcess<TReady>> {
  const child = spawn(TSX_BIN, [GAME_NODE_DRIVER, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, REALM_CLUSTER_SECRET: CLUSTER_SECRET },
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stdoutBuf = ''
  let stderrBuf = ''
  const ready = await new Promise<TReady>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      rejectReady(
        new Error(`Timed out waiting for child driver READY (stdout=${stdoutBuf} stderr=${stderrBuf})`),
      )
    }, 20_000)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      const lines = stdoutBuf.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!.trim()
        if (line.startsWith(readyPrefix)) {
          clearTimeout(timer)
          resolveReady(JSON.parse(line.slice(readyPrefix.length)) as TReady)
          return
        }
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8')
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      rejectReady(
        new Error(
          `Child Game Node exited prematurely (code=${String(code)} signal=${String(signal)} stderr=${stderrBuf})`,
        ),
      )
    })
  })

  return {
    child,
    ready,
    async killHard(): Promise<void> {
      const exited =
        child.exitCode !== null || child.signalCode !== null
          ? Promise.resolve()
          : new Promise<void>((res) => child.once('exit', () => res()))
      // Kill the real Node Game Node process (`ready.pid`) AND the entire process group
      // (`-child.pid`) because `tsx` is a parent wrapper spawning the actual Node child!
      try {
        process.kill(ready.pid, 'SIGKILL')
      } catch {
        // ignore if already dead
      }
      if (child.pid !== undefined && process.platform !== 'win32') {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // ignore
        }
      }
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      await Promise.race([exited, new Promise<void>((res) => setTimeout(res, 3_000))])
    },
  }
}

// ─── Shared Test Harness State & Teardown ────────────────────────────────────

describe('Issue #2212 Milestone M4b: Unified-Entry Multi-Node Cluster, Fault Injection & Observability', () => {
  const tempDirs: string[] = []
  const controlServers: RealmServerHandle[] = []
  const gameNodes: GameNodeHandle[] = []
  const unifiedProxies: UnifiedProxyHandle[] = []
  const rpcProxies: ClusterRpcProxyHandle[] = []
  const childNodes: Array<SpawnedDriverProcess<{ readonly pid: number }>> = []
  const clients: ClusterSniffedClient[] = []
  const openRawSockets: WebSocket[] = []

  afterEach(async () => {
    for (const ws of openRawSockets.splice(0, openRawSockets.length)) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.terminate()
        } catch {
          // ignore
        }
      }
    }
    for (const c of clients.splice(0, clients.length)) {
      try {
        c.flow.close()
      } catch {
        // ignore
      }
    }
    for (const cn of childNodes.splice(0, childNodes.length)) {
      await cn.killHard().catch(() => {})
    }
    for (const n of gameNodes.splice(0, gameNodes.length)) {
      await n.close().catch(() => {})
    }
    for (const p of rpcProxies.splice(0, rpcProxies.length)) {
      await p.close().catch(() => {})
    }
    for (const up of unifiedProxies.splice(0, unifiedProxies.length)) {
      await up.close().catch(() => {})
    }
    for (const s of controlServers.splice(0, controlServers.length)) {
      await s.close().catch(() => {})
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  async function bootCluster(opts?: {
    readonly enableBattleNetEvents?: boolean | undefined
    readonly sojThresholdMin?: number | undefined
    readonly sojThresholdMax?: number | undefined
    readonly leaseTtlMs?: number | undefined
    readonly leaseRenewIntervalMs?: number | undefined
    readonly leaseSafetyMarginMs?: number | undefined
    readonly heartbeatIntervalMs?: number | undefined
    readonly heartbeatTimeoutMs?: number | undefined
    readonly useRpcProxyForNode1?: boolean | undefined
    readonly drlgBundleDir?: string | null | undefined
    readonly skipNodes?: boolean | undefined
    readonly adminAccounts?: Parameters<typeof startRealmServer>[0]['admin'] | undefined
    /** Extra top-level Control Plane config (regression tests only). */
    readonly controlConfigExtra?: Partial<Parameters<typeof startRealmServer>[0]> | undefined
    /** Extra top-level / `cluster` config for `gs-01` only (regression tests only). */
    readonly node1ConfigExtra?: Partial<Parameters<typeof startGameNode>[0]> | undefined
    readonly node1ClusterExtra?:
      | Partial<NonNullable<Parameters<typeof startGameNode>[0]['cluster']>>
      | undefined
  }) {
    const dir = makeTempRealmDir('d2web-cluster-')
    tempDirs.push(dir)
    const sqlitePath = join(dir, 'realm.sqlite')
    const auditLogPath = join(dir, 'admin-audit.ndjson')
    const useSynthetic = opts?.drlgBundleDir === undefined || opts.drlgBundleDir === null

    const control = await startRealmServer({
      role: 'control',
      storage: 'sqlite',
      sqlitePath,
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: useSynthetic ? null : opts!.drlgBundleDir!,
      allowSyntheticWorldForTests: useSynthetic,
      workerMode: 'inline',
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      enableBattleNetEvents: opts?.enableBattleNetEvents ?? false,
      ...(opts?.sojThresholdMin !== undefined || opts?.sojThresholdMax !== undefined
        ? {
            worldEvents: {
              sojThresholdMin: opts.sojThresholdMin ?? 2,
              sojThresholdMax: opts.sojThresholdMax ?? 2,
            },
          }
        : {}),
      cluster: {
        host: '127.0.0.1',
        port: 0,
        tls: false,
        secret: CLUSTER_SECRET,
        ...(opts?.leaseTtlMs !== undefined ? { leaseTtlMs: opts.leaseTtlMs } : {}),
        ...(opts?.leaseRenewIntervalMs !== undefined
          ? { leaseRenewIntervalMs: opts.leaseRenewIntervalMs }
          : {}),
        ...(opts?.leaseSafetyMarginMs !== undefined
          ? { leaseSafetyMarginMs: opts.leaseSafetyMarginMs }
          : {}),
        ...(opts?.heartbeatIntervalMs !== undefined
          ? { heartbeatIntervalMs: opts.heartbeatIntervalMs }
          : {}),
        ...(opts?.heartbeatTimeoutMs !== undefined
          ? { heartbeatTimeoutMs: opts.heartbeatTimeoutMs }
          : {}),
      },
      admin: opts?.adminAccounts ?? {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_LEGACY_TOKEN,
        auditLogPath,
      },
      ...(opts?.controlConfigExtra ?? {}),
    })
    controlServers.push(control)
    const controlHubUrl = control.controlHub!.url

    let node1RpcProxy: ClusterRpcProxyHandle | null = null
    if (opts?.useRpcProxyForNode1 === true) {
      node1RpcProxy = await startClusterRpcInterceptProxy(controlHubUrl)
      rpcProxies.push(node1RpcProxy)
    }

    let node1: GameNodeHandle | null = null
    let node2: GameNodeHandle | null = null
    const initialNodes: Record<string, string> = {}

    if (opts?.skipNodes !== true) {
      node1 = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: useSynthetic ? null : opts!.drlgBundleDir!,
        allowSyntheticWorldForTests: useSynthetic,
        workerMode: 'inline',
        maxWorkers: 1,
        maxGamesPerWorker: 8,
        logLevel: 'error',
        allowTestFaultInjection: true,
        ...(opts?.node1ConfigExtra ?? {}),
        cluster: {
          nodeId: 'gs-01',
          region: 'cn-sh',
          controlUrl: node1RpcProxy !== null ? node1RpcProxy.url : controlHubUrl,
          secret: CLUSTER_SECRET,
          ...(opts?.node1ClusterExtra ?? {}),
          ...(opts?.leaseTtlMs !== undefined ? { leaseTtlMs: opts.leaseTtlMs } : {}),
          ...(opts?.leaseRenewIntervalMs !== undefined
            ? { leaseRenewIntervalMs: opts.leaseRenewIntervalMs }
            : {}),
          ...(opts?.leaseSafetyMarginMs !== undefined
            ? { leaseSafetyMarginMs: opts.leaseSafetyMarginMs }
            : {}),
          ...(opts?.heartbeatIntervalMs !== undefined
            ? { heartbeatIntervalMs: opts.heartbeatIntervalMs }
            : {}),
          ...(opts?.heartbeatTimeoutMs !== undefined
            ? { heartbeatTimeoutMs: opts.heartbeatTimeoutMs }
            : {}),
        },
      })
      gameNodes.push(node1)
      expect(await node1.waitForRegistered(10_000)).toBe(true)
      initialNodes['gs-01'] = node1.url

      node2 = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: useSynthetic ? null : opts!.drlgBundleDir!,
        allowSyntheticWorldForTests: useSynthetic,
        workerMode: 'inline',
        maxWorkers: 1,
        maxGamesPerWorker: 8,
        logLevel: 'error',
        allowTestFaultInjection: true,
        cluster: {
          nodeId: 'gs-02',
          region: 'cn-hk',
          controlUrl: controlHubUrl,
          secret: CLUSTER_SECRET,
          ...(opts?.leaseTtlMs !== undefined ? { leaseTtlMs: opts.leaseTtlMs } : {}),
          ...(opts?.leaseRenewIntervalMs !== undefined
            ? { leaseRenewIntervalMs: opts.leaseRenewIntervalMs }
            : {}),
          ...(opts?.leaseSafetyMarginMs !== undefined
            ? { leaseSafetyMarginMs: opts.leaseSafetyMarginMs }
            : {}),
          ...(opts?.heartbeatIntervalMs !== undefined
            ? { heartbeatIntervalMs: opts.heartbeatIntervalMs }
            : {}),
          ...(opts?.heartbeatTimeoutMs !== undefined
            ? { heartbeatTimeoutMs: opts.heartbeatTimeoutMs }
            : {}),
        },
      })
      gameNodes.push(node2)
      expect(await node2.waitForRegistered(10_000)).toBe(true)
      initialNodes['gs-02'] = node2.url
    }

    const proxy = await startUnifiedProxy({ controlUrl: control.url, initialNodes })
    unifiedProxies.push(proxy)

    return {
      dir,
      sqlitePath,
      auditLogPath,
      control,
      controlHubUrl,
      adminUrl: control.admin!.url,
      node1,
      node2,
      node1RpcProxy,
      proxy,
    }
  }

  async function registerAndSelectChar(
    proxyUrl: string,
    control: RealmServerHandle,
    username: string,
    charName: string,
    seedPatch?: { readonly statpts?: number; readonly gold?: number; readonly strength?: number },
  ): Promise<ClusterSniffedClient> {
    const client = createClusterSniffedClient(proxyUrl)
    clients.push(client)
    await client.flow.createAccount(username, USER_PASS)
    await client.flow.login(username, USER_PASS)
    await client.flow.enterRealm()
    await client.flow.createCharacter({
      name: charName,
      classId: 1,
      expansion: true,
      hardcore: false,
      ladder: true,
    })
    if (seedPatch !== undefined) {
      await seedCharacterAttributes(control, charName, seedPatch)
    }
    await client.flow.selectCharacter(charName)
    return client
  }

  // ─── 1. Unified-Entry Routing (Zero Client Change) & Edge Rejection ────────

  it('1. routes real createRealmOnlineFlow solely through unified proxy (/api/v1/*, /ws/chat, /ws/game/<nodeId>) and rejects wrong WS paths with 404', async () => {
    const { control, node1, proxy } = await bootCluster()

    const client = await registerAndSelectChar(proxy.url, control, 'UniAcct', 'UniSorc')
    await client.flow.createGame({ name: 'UnifiedRoom', difficulty: 0, maxPlayers: 8 })
    const adapter = await client.flow.joinGame('UnifiedRoom')
    client.adapter = adapter

    await waitUntil(
      async () => (await control.storage.locks.getCharLock('UniSorc'))?.state === 'ingame',
      8_000,
      20,
      'UniSorc ingame lock',
    )
    // Game WS URL connected strictly through unified proxy on /ws/game/gs-01 or /ws/game/gs-02
    expect(client.gameUrls.length).toBeGreaterThanOrEqual(1)
    expect(client.gameUrls[0]!).toMatch(new RegExp(`^ws://127\\.0\\.0\\.1:${proxy.port}/ws/game/gs-0[12]$`))

    // Control Plane directly rejects /ws/game upgrade with HTTP 404
    const ctrlGameReject = await new Promise<number>((resolveStatus) => {
      const ws = new WebSocket(`${control.wsBaseUrl}/ws/game`)
      ws.on('error', () => {})
      openRawSockets.push(ws)
      ws.once('unexpected-response', (_req, res) => resolveStatus(res.statusCode ?? 0))
      ws.once('open', () => resolveStatus(101))
    })
    expect(ctrlGameReject).toBe(404)

    // Game Node gs-01 rejects /ws/game/gs-02 (other node ID) with HTTP 404
    const wrongNodeReject = await new Promise<number>((resolveStatus) => {
      const ws = new WebSocket(`${node1!.wsBaseUrl}/ws/game/gs-02`)
      ws.on('error', () => {})
      openRawSockets.push(ws)
      ws.once('unexpected-response', (_req, res) => resolveStatus(res.statusCode ?? 0))
      ws.once('open', () => resolveStatus(101))
    })
    expect(wrongNodeReject).toBe(404)

    // Unified proxy blocks /admin with 404
    const adminViaProxy = await fetch(`${proxy.url}/admin/api/status`)
    expect(adminViaProxy.status).toBe(404)

    client.flow.close()
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('UniSorc')) === null,
      8_000,
      25,
      'UniSorc lock released',
    )
  })

  // ─── 2. Security & Handshake Hardening ─────────────────────────────────────

  it('2. enforces cluster security: plaintext ws:// guard, HMAC/skew/replay/pre-auth/DRLG_HASH_MISMATCH rejection, and non-burning cross-node ticket theft defense', async () => {
    // 2a. Non-loopback plaintext ws:// rejected fail-closed unless allowInsecureNonLocalRpc: true
    expect(() =>
      resolveRealmServerConfig({
        role: 'game-node',
        host: '127.0.0.1',
        tls: false,
        allowSyntheticWorldForTests: true,
        drlgBundleDir: null,
        cluster: {
          nodeId: 'gs-plain',
          region: 'us-west',
          controlUrl: 'ws://198.51.100.10:9443',
          secret: CLUSTER_SECRET,
        },
      }),
    ).toThrow(RangeError)

    expect(() =>
      resolveRealmServerConfig({
        role: 'control',
        host: '127.0.0.1',
        tls: false,
        dataDir: '/tmp/unused-ctrl',
        cluster: {
          host: '198.51.100.10',
          port: 9443,
          tls: false,
          secret: CLUSTER_SECRET,
        },
      }),
    ).toThrow(RangeError)

    // Explicitly allowed when allowInsecureNonLocalRpc: true (WireGuard/VPC private link)
    const allowedPrivate = resolveRealmServerConfig({
      role: 'game-node',
      host: '127.0.0.1',
      tls: false,
      allowSyntheticWorldForTests: true,
      drlgBundleDir: null,
      cluster: {
        nodeId: 'gs-plain',
        region: 'us-west',
        controlUrl: 'ws://198.51.100.10:9443',
        secret: CLUSTER_SECRET,
        allowInsecureNonLocalRpc: true,
      },
    })
    expect(allowedPrivate.cluster?.allowInsecureNonLocalRpc).toBe(true)

    const { control, controlHubUrl, proxy } = await bootCluster()

    // Helper to open raw cluster socket and inspect auth_challenge + response + close code
    const rawClusterAttempt = async (
      buildMsg: (challengeNonce: string) => Record<string, unknown>,
    ): Promise<{ readonly errCode: string | null; readonly closeCode: number; readonly nonce: string }> => {
      const probe = await openRawWsProbe(controlHubUrl)
      openRawSockets.push(probe.ws)
      const chRaw = await probe.waitForMessage(0, 4_000)
      const challenge = JSON.parse(chRaw.text!) as { type: string; nonce: string }
      expect(challenge.type).toBe('auth_challenge')
      probe.ws.send(JSON.stringify(buildMsg(challenge.nonce)))
      const closed = await probe.closed
      let errCode: string | null = null
      if (probe.messages.length >= 2 && probe.messages[1]?.text !== undefined) {
        const parsed = JSON.parse(probe.messages[1]!.text) as { type: string; code?: string }
        if (parsed.type === 'register_err') errCode = parsed.code ?? null
      }
      return { errCode, closeCode: closed.code, nonce: challenge.nonce }
    }

    // 2b. Invalid HMAC secret rejected with AUTH_FAILED (4001)
    const badHmac = await rawClusterAttempt((nonce) => {
      const now = Date.now()
      return {
        type: 'node_register',
        protocolVersion: CLUSTER_PROTOCOL_VERSION,
        nodeId: 'gs-evil',
        nodeBootId: 'boot-evil-1',
        region: 'cn-sh',
        maxGames: 4,
        drlgHash: 'synthetic-test-world',
        workerMode: 'inline',
        clientTimeMs: now,
        mac: computeNodeRegisterMac('wrong-secret-0000000000', {
          nonce,
          nodeId: 'gs-evil',
          nodeBootId: 'boot-evil-1',
          region: 'cn-sh',
          drlgHash: 'synthetic-test-world',
          clientTimeMs: now,
        }),
      }
    })
    expect(badHmac.errCode).toBe('AUTH_FAILED')
    expect(badHmac.closeCode).toBe(CLUSTER_CLOSE_AUTH_FAILED)

    // 2c. Stale timestamp (> 5 min skew) rejected with CLOCK_SKEW (4001)
    const badSkew = await rawClusterAttempt((nonce) => {
      const staleTs = Date.now() - 600_000
      return {
        type: 'node_register',
        protocolVersion: CLUSTER_PROTOCOL_VERSION,
        nodeId: 'gs-skew',
        nodeBootId: 'boot-skew-1',
        region: 'cn-sh',
        maxGames: 4,
        drlgHash: 'synthetic-test-world',
        workerMode: 'inline',
        clientTimeMs: staleTs,
        mac: computeNodeRegisterMac(CLUSTER_SECRET, {
          nonce,
          nodeId: 'gs-skew',
          nodeBootId: 'boot-skew-1',
          region: 'cn-sh',
          drlgHash: 'synthetic-test-world',
          clientTimeMs: staleTs,
        }),
      }
    })
    expect(badSkew.errCode).toBe('CLOCK_SKEW')
    expect(badSkew.closeCode).toBe(CLUSTER_CLOSE_AUTH_FAILED)

    // 2d. Nonce replay (MAC computed against prior connection's nonce) rejected with AUTH_FAILED (4001)
    const replay = await rawClusterAttempt(() => {
      const now = Date.now()
      return {
        type: 'node_register',
        protocolVersion: CLUSTER_PROTOCOL_VERSION,
        nodeId: 'gs-replay',
        nodeBootId: 'boot-replay-1',
        region: 'cn-sh',
        maxGames: 4,
        drlgHash: 'synthetic-test-world',
        workerMode: 'inline',
        clientTimeMs: now,
        mac: computeNodeRegisterMac(CLUSTER_SECRET, {
          nonce: badHmac.nonce, // Replayed nonce from previous connection!
          nodeId: 'gs-replay',
          nodeBootId: 'boot-replay-1',
          region: 'cn-sh',
          drlgHash: 'synthetic-test-world',
          clientTimeMs: now,
        }),
      }
    })
    expect(replay.errCode).toBe('AUTH_FAILED')
    expect(replay.closeCode).toBe(CLUSTER_CLOSE_AUTH_FAILED)

    // 2e. Pre-auth non-node_register frame rejected with 4002
    const preAuthBad = await rawClusterAttempt(() => ({
      type: 'node_event',
      payload: { event: 'heartbeat' },
    }))
    expect(preAuthBad.closeCode).toBe(CLUSTER_CLOSE_PROTOCOL_ERROR)

    // 2f. Mismatched drlgHash rejected with DRLG_HASH_MISMATCH (4003)
    const badHash = await rawClusterAttempt((nonce) => {
      const now = Date.now()
      const fakeDrlgHash = 'a'.repeat(64)
      return {
        type: 'node_register',
        protocolVersion: CLUSTER_PROTOCOL_VERSION,
        nodeId: 'gs-mismatch',
        nodeBootId: 'boot-mismatch-1',
        region: 'cn-sh',
        maxGames: 4,
        drlgHash: fakeDrlgHash,
        workerMode: 'inline',
        clientTimeMs: now,
        mac: computeNodeRegisterMac(CLUSTER_SECRET, {
          nonce,
          nodeId: 'gs-mismatch',
          nodeBootId: 'boot-mismatch-1',
          region: 'cn-sh',
          drlgHash: fakeDrlgHash,
          clientTimeMs: now,
        }),
      }
    })
    expect(badHash.errCode).toBe('DRLG_HASH_MISMATCH')
    expect(badHash.closeCode).toBe(CLUSTER_CLOSE_DRLG_MISMATCH)

    // 2g. Cross-node ticket theft defense: gs-thief tries validate_join_hello for a ticket issued to gs-01;
    //     MUST reject WITHOUT burning the legitimate ticket so gs-01 join still succeeds!
    const thiefProbe = await openRawWsProbe(controlHubUrl)
    openRawSockets.push(thiefProbe.ws)
    const chThief = JSON.parse((await thiefProbe.waitForMessage(0, 4_000)).text!) as { nonce: string }
    const thiefNow = Date.now()
    thiefProbe.ws.send(
      JSON.stringify({
        type: 'node_register',
        protocolVersion: CLUSTER_PROTOCOL_VERSION,
        nodeId: 'gs-thief',
        nodeBootId: 'boot-thief-1',
        region: 'cn-thief',
        maxGames: 4,
        drlgHash: 'synthetic-test-world',
        workerMode: 'inline',
        clientTimeMs: thiefNow,
        mac: computeNodeRegisterMac(CLUSTER_SECRET, {
          nonce: chThief.nonce,
          nodeId: 'gs-thief',
          nodeBootId: 'boot-thief-1',
          region: 'cn-thief',
          drlgHash: 'synthetic-test-world',
          clientTimeMs: thiefNow,
        }),
      }),
    )
    const regOk = JSON.parse((await thiefProbe.waitForMessage(1, 4_000)).text!) as { type: string }
    expect(regOk.type).toBe('register_ok')

    const victim = await registerAndSelectChar(proxy.url, control, 'TicketVictim', 'VictimSorc')
    const sessTok = await loginApiSession(proxy.url, 'TicketVictim', USER_PASS)
    const createdRoom = await createRoomViaApi(proxy.url, sessTok, {
      name: 'TicketRoom',
      charName: 'VictimSorc',
      region: 'cn-sh', // schedules strictly on gs-01
    })

    // Issue join ticket via REST for VictimSorc on gs-01
    const joinRes = await fetch(`${proxy.url}/api/v1/games/TicketRoom/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ charName: 'VictimSorc' }),
    })
    expect(joinRes.status).toBe(200)
    const ticket = (await joinRes.json()) as {
      gameId: number
      gameToken: number
      gameSessionId: string
      wsGamePath: string
    }
    expect(ticket.wsGamePath).toBe('/ws/game/gs-01')

    // Rogue node gs-thief attempts to steal VictimSorc's ticket via validate_join_hello!
    thiefProbe.ws.send(
      JSON.stringify({
        type: 'node_rpc_req',
        reqId: 901,
        method: 'validate_join_hello',
        params: {
          hello: {
            sessionToken: sessTok,
            gameSessionId: ticket.gameSessionId,
            gameId: createdRoom.gameId,
            gameToken: ticket.gameToken,
            charName: 'VictimSorc',
            version: REALM_GAME_PROTOCOL_VERSION_113C,
          },
          clientIp: '127.0.0.1',
        },
      }),
    )
    const stealReply = JSON.parse((await thiefProbe.waitForMessage(2, 4_000)).text!) as {
      type: string
      reqId: number
      ok: boolean
      code?: string
    }
    expect(stealReply.type).toBe('node_rpc_res')
    expect(stealReply.reqId).toBe(901)
    expect(stealReply.ok).toBe(false)
    expect(stealReply.code).toBe('INVALID_GAME_TICKET')

    // Legitimate ticket MUST remain unburned — legitimate gs-01 handleRemoteValidateJoinHello still succeeds!
    const legitAccept = await control.gameManager.handleRemoteValidateJoinHello(
      'gs-01',
      {
        sessionToken: sessTok,
        gameSessionId: ticket.gameSessionId,
        gameId: createdRoom.gameId,
        gameToken: ticket.gameToken,
        charName: 'VictimSorc',
        version: REALM_GAME_PROTOCOL_VERSION_113C,
      },
      '127.0.0.1',
    )
    expect(legitAccept.charName).toBe('VictimSorc')
    expect(legitAccept.gameId).toBe(createdRoom.gameId)
    thiefProbe.ws.close()
    victim.flow.close()
  })

  // ─── 3. Region/Load Scheduling, Cross-Node .d2s (<1s) & #2200 Resume ──────

  it('3. schedules by region & lowest load, transfers .d2s cross-node (<1s), and supports #2200 Session Resume + banned/revoked rejection', async () => {
    const { control, proxy } = await bootCluster()

    // 3a. Region scheduling (`cn-hk` -> gs-02) & lowest-load balancing (next room -> gs-01)
    const schedClient = await registerAndSelectChar(proxy.url, control, 'SchedAcct', 'SchedHero', {
      statpts: 5,
      strength: 10,
    })
    const schedTok = await loginApiSession(proxy.url, 'SchedAcct', USER_PASS)

    const hkRoom = await createRoomViaApi(proxy.url, schedTok, {
      name: 'HkRoom',
      charName: 'SchedHero',
      region: 'cn-hk',
    })
    expect(control.controlHub!.getNodeIdForGame(hkRoom.gameId)).toBe('gs-02')

    // Next game with no region preference should balance to least-loaded gs-01 (0 games vs gs-02's 1)
    const balRoom = await createRoomViaApi(proxy.url, schedTok, {
      name: 'BalancedRoom',
      charName: 'SchedHero',
    })
    expect(control.controlHub!.getNodeIdForGame(balRoom.gameId)).toBe('gs-01')

    // 3b. Enter BalancedRoom on gs-01, mutate strength (10 -> 11, statpts 5 -> 4), leave gs-01,
    //     immediately join HkRoom on gs-02 in < 1s -> exact updated .d2s loaded!
    const adapter1 = await schedClient.flow.joinGame('BalancedRoom')
    schedClient.adapter = adapter1
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SchedHero'))?.nodeId === 'gs-01',
      5_000,
      20,
    )
    await spendOneStrengthPoint(adapter1, 4)

    // Leave gs-01 cleanly and immediately join HkRoom on gs-02
    const tLeaveStart = performance.now()
    schedClient.flow.leaveToLobby()
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SchedHero')) === null,
      5_000,
      15,
    )

    const adapter2 = await schedClient.flow.joinGame('HkRoom')
    schedClient.adapter = adapter2
    const crossNodeMs = performance.now() - tLeaveStart
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SchedHero'))?.nodeId === 'gs-02',
      5_000,
      20,
    )
    expect(crossNodeMs).toBeLessThan(1_000)

    // Verify exact persisted .d2s in SQLite & on gs-02
    const persisted = await control.storage.characters.get('SchedHero')
    expect(persisted).not.toBeNull()
    const decoded = readD2sSave113c(persisted!.d2sBytes, TABLES)
    expect(decoded.attributes.strength).toBe(11)
    expect(decoded.attributes.statpts).toBe(4)

    // 3c. #2200 Session Resume on gs-02: unexpected WS drop triggers HELLO (RESUME) cleanly!
    const resumeBefore = schedClient.resumeEvents.length
    schedClient.terminateActiveGameSocket()
    await waitUntil(
      () =>
        schedClient.resumeEvents
          .slice(resumeBefore)
          .some((ev) => ev.kind === 'resumed'),
      8_000,
      25,
      '#2200 automatic session resume on gs-02',
    )
    // Player still able to mutate stats post-resume and persist!
    await spendOneStrengthPoint(adapter2, 3)

    // 3d. validate_resume_auth rejects revoked & banned accounts during grace!
    await control.services.sessions.revokeAllForAccount('SchedAcct')
    await expect(
      control.gameManager.handleRemoteValidateResumeAuth('gs-02', schedTok),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })

    const freshTok = await loginApiSession(proxy.url, 'SchedAcct', USER_PASS)
    await control.banAccountAndDisconnect('SchedAcct', 'resume-ban-check')
    await expect(
      control.gameManager.handleRemoteValidateResumeAuth('gs-02', freshTok),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })

    schedClient.flow.leaveToLobby()
    schedClient.flow.close()
  }, 20_000)

  // ─── 4. Full Cross-Node Feature Parity ─────────────────────────────────────

  it('4. delivers full cross-node parity: 0x26 broadcasts, #2207 /w & /r whispers, #2203 SoJ/DClone, #2201 room controls, kick, forceCloseRoom drain, per-node drain & kickFirst handoff', async () => {
    const { control, adminUrl, node1RpcProxy, proxy } = await bootCluster({
      enableBattleNetEvents: true,
      sojThresholdMin: 2,
      sojThresholdMax: 2,
      useRpcProxyForNode1: true,
      leaseTtlMs: 1_500,
      leaseRenewIntervalMs: 300,
      leaseSafetyMarginMs: 250,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 700,
    })

    // Confirm register_ok synced enableBattleNetEvents & ladderSeasonStart onto gs-01!
    expect(node1RpcProxy!.observedRegisterOk.length).toBeGreaterThanOrEqual(1)
    expect(node1RpcProxy!.observedRegisterOk[0]!.enableBattleNetEvents).toBe(true)
    expect(node1RpcProxy!.observedRegisterOk[0]!.ladderSeasonStart).toBeDefined()

    const adminHeaders = {
      Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}`,
      'Content-Type': 'application/json',
    }

    // Create 3 players: PlayerA in RoomA (gs-01), PlayerB in RoomB (gs-02), PlayerC in Lobby (/ws/chat)
    const clientA = await registerAndSelectChar(proxy.url, control, 'AcctA', 'HeroA', { statpts: 5, strength: 10 })
    const clientB = await registerAndSelectChar(proxy.url, control, 'AcctB', 'HeroB', { statpts: 5, strength: 10 })
    const clientC = await registerAndSelectChar(proxy.url, control, 'AcctC', 'HeroC')

    // Promote HeroA & HeroB to Hell-unlocked (progression=15) then seed statpts/strength for #2203 DClone & #2201 save tests!
    for (const cname of ['HeroA', 'HeroB']) {
      const exp = await control.services.characters.exportD2s(cname)
      const dec = readD2sSave113c(exp.d2sBytes, TABLES)
      const hellBytes = writeD2sSave113c({ ...dec, progression: 15, activeDifficulty: 2 }, TABLES)
      await control.services.characters.importD2s(cname, hellBytes, { reason: 'admin_import' })
      await seedCharacterAttributes(control, cname, { statpts: 5, strength: 10 })
    }

    const tokA = await loginApiSession(proxy.url, 'AcctA', USER_PASS)
    const tokB = await loginApiSession(proxy.url, 'AcctB', USER_PASS)

    const roomA = await createRoomViaApi(proxy.url, tokA, {
      name: 'RoomA',
      charName: 'HeroA',
      difficulty: 2,
      region: 'cn-sh', // gs-01
    })
    const roomB = await createRoomViaApi(proxy.url, tokB, {
      name: 'RoomB',
      charName: 'HeroB',
      difficulty: 2,
      region: 'cn-hk', // gs-02
    })
    expect(control.controlHub!.getNodeIdForGame(roomA.gameId)).toBe('gs-01')
    expect(control.controlHub!.getNodeIdForGame(roomB.gameId)).toBe('gs-02')

    clientA.adapter = await clientA.flow.joinGame('RoomA')
    clientB.adapter = await clientB.flow.joinGame('RoomB')
    await clientC.flow.enterChat()
    await clientC.flow.joinChannel('Diablo II')

    await waitUntil(
      async () =>
        (await control.storage.locks.getCharLock('HeroA'))?.state === 'ingame' &&
        (await control.storage.locks.getCharLock('HeroB'))?.state === 'ingame',
      8_000,
      25,
      'HeroA & HeroB ingame',
    )

    // 4a. Cross-node S2C 0x26 Global & Room Broadcasts
    const bcGlobal = await fetch(`${adminUrl}/admin/api/broadcast`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope: 'global', message: 'GlobalCrossNodeNotice2212' }),
    })
    expect(bcGlobal.status).toBe(200)
    await waitUntil(
      () =>
        clientA.events26.some((e) => e.text.includes('GlobalCrossNodeNotice2212')) &&
        clientB.events26.some((e) => e.text.includes('GlobalCrossNodeNotice2212')),
      5_000,
      25,
      'global 0x26 broadcast on both gs-01 & gs-02',
    )

    const bCountBeforeRoomBc = clientB.events26.length
    const bcRoomA = await fetch(`${adminUrl}/admin/api/broadcast`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope: 'room', gameId: roomA.gameId, message: 'OnlyRoomANotice2212' }),
    })
    expect(bcRoomA.status).toBe(200)
    await waitUntil(
      () => clientA.events26.some((e) => e.text.includes('OnlyRoomANotice2212')),
      5_000,
      25,
      'room 0x26 broadcast on gs-01',
    )
    await new Promise<void>((r) => setTimeout(r, 150))
    expect(
      clientB.events26.slice(bCountBeforeRoomBc).some((e) => e.text.includes('OnlyRoomANotice2212')),
    ).toBe(false)

    // 4b. Cross-node #2207 In-Game /w & /r Whispers (gs-01 <-> gs-02 <-> Lobby)
    clientA.sendRawC2sBytes(encodeRawUtf8C2s0x15('/w HeroB ping-from-gs01'))
    await waitUntil(
      () =>
        clientB.events26.some((e) => e.chatType === 0x02 && e.text.includes('ping-from-gs01')) &&
        clientA.events26.some((e) => e.chatType === 0x06 && e.text.includes('ping-from-gs01')),
      5_000,
      25,
      'gs-01 -> gs-02 /w whisper + echo',
    )

    clientB.sendRawC2sBytes(encodeRawUtf8C2s0x15('/r pong-from-gs02'))
    await waitUntil(
      () => clientA.events26.some((e) => e.chatType === 0x02 && e.text.includes('pong-from-gs02')),
      5_000,
      25,
      'gs-02 -> gs-01 /r reply whisper',
    )

    // Bidirectional In-Game (gs-01) <-> Lobby (/ws/chat)
    clientA.sendRawC2sBytes(encodeRawUtf8C2s0x15('/w *AcctC hello-lobby'))
    await waitUntil(
      () => clientC.lobbyEvents.some((e) => e.kind === 'whisper' && e.text.includes('hello-lobby')),
      5_000,
      25,
      'gs-01 -> lobby whisper',
    )
    clientC.flow.sendChat('/w HeroA hello-from-lobby')
    await waitUntil(
      () => clientA.events26.some((e) => e.chatType === 0x02 && e.text.includes('hello-from-lobby')),
      5_000,
      25,
      'lobby -> gs-01 whisper',
    )

    // 4c. Cross-node #2203 SoJ Sale on gs-01 -> notifies & arms DClone on gs-02!
    const roomAPlayers = (await control.getRoomDetail(roomA.gameId))!.players
    expect(roomAPlayers.length).toBeGreaterThanOrEqual(1)
    const heroAClientId = roomAPlayers[0]!.clientId

    // Emit 2 authentic world_event_soj_sold events from gs-01 (threshold=2 -> triggers DClone walk!)
    for (let s = 0; s < 2; s++) {
      expect(
        node1RpcProxy!.injectNodeToControl({
          type: 'node_event',
          payload: {
            event: 'world_event_soj_sold',
            workerId: 0,
            gameId: roomA.gameId,
            clientId: heroAClientId,
            charName: 'HeroA',
            accountName: 'AcctA',
            itemId: 122,
          },
        }),
      ).toBe(true)
    }

    await waitUntil(
      () =>
        clientB.events5A.some((e) => e.eventType === 0x11) &&
        clientB.events5A.some((e) => e.eventType === 0x12),
      8_000,
      25,
      'gs-02 received S2C 0x5A SoJ counter (0x11) and DClone walk (0x12)',
    )
    const weStatus = control.getWorldEventsStatus()
    const scLadder = weStatus.buckets.find((b) => b.bucket === 'sc_exp_ladder')
    expect(scLadder?.sojCount).toBe(2)
    expect(scLadder?.walkCount).toBe(1)

    // 4d. Cross-node #2201 Room Controls (`ctrl_pause` -> 0x05 CONTROL, sandbox -> save suppression!)
    const ctrlSnap = await control.getRoomControls(roomA.gameId)
    expect(ctrlSnap.paused).toBe(false)
    expect(ctrlSnap.sandbox).toBe(false)

    const pauseRes = await fetch(`${adminUrl}/admin/api/rooms/${roomA.gameId}/controls/execute`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true }),
    })
    expect(pauseRes.status).toBe(200)
    await waitUntil(
      () => clientA.controlFrames.some((c) => c.paused === true),
      5_000,
      20,
      '0x05 CONTROL paused=true on gs-01',
    )
    const unpauseRes = await fetch(`${adminUrl}/admin/api/rooms/${roomA.gameId}/controls/execute`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ controlId: 'ctrl_pause', enabled: false }),
    })
    expect(unpauseRes.status).toBe(200)
    await waitUntil(
      () => clientA.controlFrames.length > 0 && clientA.controlFrames[clientA.controlFrames.length - 1]!.paused === false,
      5_000,
      20,
      '0x05 CONTROL paused=false on gs-01',
    )

    // Enable sandbox on RoomA -> verify 0x05 CONTROL sandbox=true & stat mutation NOT persisted!
    const preSandboxBytes = (await control.storage.characters.get('HeroA'))!.d2sBytes.slice()
    const sbRes = await fetch(`${adminUrl}/admin/api/rooms/${roomA.gameId}/controls/sandbox`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: true }),
    })
    expect(sbRes.status).toBe(200)
    await waitUntil(
      () => clientA.controlFrames.some((c) => c.sandbox === true),
      5_000,
      20,
      '0x05 CONTROL sandbox=true on gs-01',
    )
    await spendOneStrengthPoint(clientA.adapter!, 4)
    clientA.flow.leaveToLobby()
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('HeroA')) === null,
      5_000,
      20,
    )
    expect((await control.storage.characters.get('HeroA'))!.d2sBytes).toEqual(preSandboxBytes)

    // 4e. Per-node drain (`POST /admin/api/nodes/gs-01/drain`): new rooms avoid gs-01 -> routed to gs-02
    const drainRes = await fetch(`${adminUrl}/admin/api/nodes/gs-01/drain`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: true, reason: 'maintenance' }),
    })
    expect(drainRes.status).toBe(200)
    const drainedRoom = await createRoomViaApi(proxy.url, tokA, {
      name: 'PostDrainRoom',
      charName: 'HeroA',
      region: 'cn-sh', // preferred cn-sh, but gs-01 is draining -> MUST fall back to gs-02!
    })
    expect(control.controlHub!.getNodeIdForGame(drainedRoom.gameId)).toBe('gs-02')

    // Re-enable gs-01 for kickFirst handoff test below
    await fetch(`${adminUrl}/admin/api/nodes/gs-01/drain`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: false }),
    })

    // 4f. Cross-node forceCloseRoom on RoomB (gs-02): mutates HeroB strength then forceCloseRoom drains remote save BEFORE responding!
    await spendOneStrengthPoint(clientB.adapter!, 4)
    const fcRes = await control.forceCloseRoom(roomB.gameId, { reason: 'test-force-close' })
    expect(fcRes.closed).toBe(true)
    expect(fcRes.saveFailures).toBe(0)
    const heroBAfterClose = readD2sSave113c(
      (await control.storage.characters.get('HeroB'))!.d2sBytes,
      TABLES,
    )
    expect(heroBAfterClose.attributes.strength).toBe(11)

    // 4g. Cross-node Admin kick + kickFirst rollback with pendingAdminHold handoff when gs-01 goes offline mid-kick!
    const roomKick = await createRoomViaApi(proxy.url, tokA, {
      name: 'KickRoom',
      charName: 'HeroA',
      region: 'cn-sh',
    })
    clientA.adapter = await clientA.flow.joinGame('KickRoom')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('HeroA'))?.state === 'ingame',
      5_000,
      20,
    )
    expect(await control.kickPlayer('HeroA', 'admin-kick-test')).toBe(true)
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('HeroA')) === null,
      5_000,
      25,
    )
    expect(roomKick.gameId).toBeGreaterThan(0)

    // Now test kickAndAcquireAdminHold handoff when gs-01 partitions mid-kick!
    const roomHold = await createRoomViaApi(proxy.url, tokA, {
      name: 'HoldRoom',
      charName: 'HeroA',
      region: 'cn-sh',
    })
    expect(control.controlHub!.getNodeIdForGame(roomHold.gameId)).toBe('gs-01')
    clientA.adapter = await clientA.flow.joinGame('HoldRoom')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('HeroA'))?.state === 'ingame',
      5_000,
      20,
    )
    // Partition gs-01 right as kickAndAcquireAdminHold arms pendingAdminHold -> lease expires ->
    // Control Plane forceReclaimExpiredOrNodeLocks hands off IN-PLACE to admin_maintenance!
    const ingameLockToken = (await control.storage.locks.getCharLock('HeroA'))!.lockToken
    node1RpcProxy!.setPartitioned(true)
    // Rev-B C1 / I8: the lock MUST stay `ingame` under the node's token until its lease expires;
    // the hand-off to `admin_maintenance` may only happen at or after `leaseExpiresAt`.
    let lastIngameLeaseExpiresAt = 0
    let ingameSamples = 0
    let earlyHandoff: string | null = null
    let holdSettled = false
    const holdPromise = control
      .kickAndAcquireAdminHold('HeroA', 'admin-hold-cluster-99', 'rollback-drill', 6_000)
      .finally(() => {
        holdSettled = true
      })
    const sampler = (async () => {
      while (!holdSettled) {
        const lock = await control.storage.locks.getCharLock('HeroA')
        const sampledAt = Date.now()
        if (lock !== null && lock.state === 'ingame' && lock.lockToken === ingameLockToken) {
          ingameSamples++
          lastIngameLeaseExpiresAt = Math.max(lastIngameLeaseExpiresAt, lock.leaseExpiresAt ?? 0)
        } else if (lastIngameLeaseExpiresAt > 0 && sampledAt < lastIngameLeaseExpiresAt) {
          earlyHandoff ??= `lock was ${lock === null ? 'released' : `${lock.state}/${lock.lockToken}`} at ${sampledAt}, ${lastIngameLeaseExpiresAt - sampledAt}ms before leaseExpiresAt`
        }
        await new Promise<void>((r) => setTimeout(r, 5))
      }
    })()
    const holdRes = await holdPromise
    const holdResolvedAt = Date.now()
    await sampler
    expect(ingameSamples).toBeGreaterThan(0)
    expect(lastIngameLeaseExpiresAt).toBeGreaterThan(0)
    expect(earlyHandoff).toBeNull()
    expect(holdResolvedAt).toBeGreaterThanOrEqual(lastIngameLeaseExpiresAt)
    expect(holdRes.lock.state).toBe('admin_maintenance')
    expect(holdRes.lock.lockToken).toBe('admin-hold-cluster-99')
    expect(await control.storage.locks.releaseCharLock('HeroA', 'admin-hold-cluster-99')).toBe(true)
  }, 45_000)

  // ─── 5. All 4 Mandatory Fault Injections (FI-1, FI-2, FI-3, FI-4) ──────────

  it('5a. FI-1 Split-Brain & Fencing Epoch (STALE_EPOCH) + single-client blast radius', async () => {
    const { control, node1, node1RpcProxy, proxy } = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 1_200,
      leaseRenewIntervalMs: 250,
      leaseSafetyMarginMs: 250,
      heartbeatIntervalMs: 200,
      heartbeatTimeoutMs: 550,
    })

    const c1 = await registerAndSelectChar(proxy.url, control, 'SplitAcct', 'SplitHero', {
      statpts: 5,
      strength: 10,
    })
    const tok1 = await loginApiSession(proxy.url, 'SplitAcct', USER_PASS)
    const r1 = await createRoomViaApi(proxy.url, tok1, {
      name: 'SplitRoom1',
      charName: 'SplitHero',
      region: 'cn-sh',
    })
    c1.adapter = await c1.flow.joinGame('SplitRoom1')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SplitHero'))?.state === 'ingame',
      5_000,
      20,
    )
    const lockBefore = (await control.storage.locks.getCharLock('SplitHero'))!
    const oldEpoch = lockBefore.fencingEpoch!
    const oldLockToken = lockBefore.lockToken

    // Partition gs-01 -> Control Plane detects offline, waits past leaseExpiresAt, reclaims & bumps epoch!
    node1RpcProxy!.setPartitioned(true)
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SplitHero')) === null,
      6_000,
      40,
      'expired lease reclaimed after partition',
    )
    const metaAfterReclaim = (await control.storage.characters.getMeta('SplitHero'))!
    expect(metaAfterReclaim.fencingEpoch).toBeGreaterThan(oldEpoch)

    // Player rejoins on healthy gs-02, mutates strength (10 -> 11) and saves!
    const c1New = createClusterSniffedClient(proxy.url)
    clients.push(c1New)
    await c1New.flow.login('SplitAcct', USER_PASS)
    await c1New.flow.enterRealm()
    await c1New.flow.selectCharacter('SplitHero')
    const r2 = await createRoomViaApi(proxy.url, tok1, {
      name: 'SplitRoom2',
      charName: 'SplitHero',
      region: 'cn-hk',
    })
    expect(control.controlHub!.getNodeIdForGame(r2.gameId)).toBe('gs-02')
    c1New.adapter = await c1New.flow.joinGame('SplitRoom2')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SplitHero'))?.nodeId === 'gs-02',
      5_000,
      20,
    )
    await spendOneStrengthPoint(c1New.adapter, 4)
    c1New.flow.leaveToLobby()
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SplitHero')) === null,
      5_000,
      20,
    )
    const gs2SavedBytes = (await control.storage.characters.get('SplitHero'))!.d2sBytes.slice()
    expect(readD2sSave113c(gs2SavedBytes, TABLES).attributes.strength).toBe(11)

    // Delayed stale save from gs-01 carrying oldEpoch MUST be rejected with STALE_EPOCH, leaving gs-02 save intact!
    const staleRes = await control.gameManager.handleRemoteSaveChar('gs-01', {
      gameId: r1.gameId,
      clientId: 1,
      charName: 'SplitHero',
      accountName: 'SplitAcct',
      lockToken: oldLockToken,
      fencingEpoch: oldEpoch,
      saveSeq: 1,
      reason: 'periodic',
      d2sBase64: Buffer.from(
        writeD2sSave113c(
          {
            ...readD2sSave113c(gs2SavedBytes, TABLES),
            attributes: {
              ...readD2sSave113c(gs2SavedBytes, TABLES).attributes,
              strength: 99,
            },
          },
          TABLES,
        ),
      ).toString('base64'),
    })
    expect(staleRes.ok).toBe(false)
    if (!staleRes.ok) expect(staleRes.code).toBe('STALE_EPOCH')
    expect((await control.storage.characters.get('SplitHero'))!.d2sBytes).toEqual(gs2SavedBytes)

    // Single-client blast radius: heal partition so gs-01 reconnects, seat 2 players in a room on gs-01,
    // advance ONLY PlayerA's epoch externally -> PlayerA's renew_leases fails STALE_EPOCH and kicks ONLY PlayerA (4010)
    // while PlayerB remains connected in the same room!
    node1RpcProxy!.setPartitioned(false)
    await waitUntil(() => node1!.isConnected, 8_000, 30, 'gs-01 reconnected')

    const pA = await registerAndSelectChar(proxy.url, control, 'BlastA', 'BlastHeroA')
    const pB = await registerAndSelectChar(proxy.url, control, 'BlastB', 'BlastHeroB')
    const tokA = await loginApiSession(proxy.url, 'BlastA', USER_PASS)
    const blastRoom = await createRoomViaApi(proxy.url, tokA, {
      name: 'BlastRoom',
      charName: 'BlastHeroA',
      region: 'cn-sh',
    })
    expect(control.controlHub!.getNodeIdForGame(blastRoom.gameId)).toBe('gs-01')
    pA.adapter = await pA.flow.joinGame('BlastRoom')
    pB.adapter = await pB.flow.joinGame('BlastRoom')
    await waitUntil(
      async () =>
        (await control.storage.locks.getCharLock('BlastHeroA'))?.state === 'ingame' &&
        (await control.storage.locks.getCharLock('BlastHeroB'))?.state === 'ingame',
      6_000,
      25,
    )

    // Transition ONLY BlastHeroA's lock to admin_maintenance (bumps epoch & triggers ADMIN_HOLD/STALE_EPOCH on next renew!)
    const lockA = (await control.storage.locks.getCharLock('BlastHeroA'))!
    await control.storage.locks.transitionCharLock('BlastHeroA', lockA.lockToken, {
      state: 'admin_maintenance',
      owner: 'admin_maintenance',
      lockToken: 'blast-admin-fence',
    })

    // BlastHeroA is fenced & kicked (4010 observed on Game Node upstream WS or client WS); BlastHeroB stays healthy!
    await waitUntil(
      () =>
        pA.closeRecords.some((rec) => rec.code === 4010) ||
        proxy.upstreamCloseRecords.some((rec) => rec.path === '/ws/game/gs-01' && rec.code === 4010),
      5_000,
      25,
      `BlastHeroA kicked with 4010 (clientCloses=${JSON.stringify(pA.closeRecords)} upstreamCloses=${JSON.stringify(proxy.upstreamCloseRecords)})`,
    )
    await new Promise<void>((r) => setTimeout(r, 400))
    expect(pB.closeRecords.some((rec) => rec.code === 4010)).toBe(false)
    expect((await control.storage.locks.getCharLock('BlastHeroB'))?.state).toBe('ingame')
    expect(node1!.activeGameCount).toBe(1)
  }, 30_000)

  it('5b. FI-2 Active Kick Before Lease Expiry: blocking renew_leases triggers proactive 4010 kick & room shutdown before leaseExpiresAt', async () => {
    const { control, node1, node1RpcProxy, proxy } = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 1_800,
      leaseRenewIntervalMs: 300,
      leaseSafetyMarginMs: 450,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 5_000, // Keep heartbeats alive so ONLY lease watchdog fires!
    })

    const client = await registerAndSelectChar(proxy.url, control, 'ActiveKickAcct', 'ActiveKickHero')
    const tok = await loginApiSession(proxy.url, 'ActiveKickAcct', USER_PASS)
    const room = await createRoomViaApi(proxy.url, tok, {
      name: 'ActiveKickRoom',
      charName: 'ActiveKickHero',
      region: 'cn-sh',
    })
    expect(control.controlHub!.getNodeIdForGame(room.gameId)).toBe('gs-01')
    client.adapter = await client.flow.joinGame('ActiveKickRoom')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('ActiveKickHero'))?.state === 'ingame',
      5_000,
      20,
    )

    // Blackhole ALL renew_leases requests on the wire FIRST, let any renewal already forwarded
    // settle, and only then read the lease deadline (Rev-B I8): no later renewal can move it.
    node1RpcProxy!.setDropRenewLeases(true)
    await waitUntil(() => node1RpcProxy!.inFlightRenewLeases === 0, 3_000, 5, 'in-flight renew_leases settled')
    const lockBefore = (await control.storage.locks.getCharLock('ActiveKickHero'))!
    const leaseDeadline = lockBefore.leaseExpiresAt!
    expect(leaseDeadline).toBeGreaterThan(Date.now())

    // Close timestamps are taken in the socket close handlers, not by the poll below.
    const kickTimestamps = (): number[] => [
      ...client.closeRecords.filter((r) => r.code === 4010).map((r) => r.at),
      ...proxy.upstreamCloseRecords
        .filter((r) => r.path === '/ws/game/gs-01' && r.code === 4010)
        .map((r) => r.at),
    ]
    await waitUntil(
      () => kickTimestamps().length > 0,
      5_000,
      20,
      `proactive 4010 active kick before lease expiry (clientCloses=${JSON.stringify(client.closeRecords)} upstreamCloses=${JSON.stringify(proxy.upstreamCloseRecords)})`,
    )
    const kickObservedAt = Math.min(...kickTimestamps())

    // Kicked strictly BEFORE leaseExpiresAt (the safety margin stopped island farming proactively)!
    expect(kickObservedAt).toBeLessThan(leaseDeadline)
    expect((await control.storage.locks.getCharLock('ActiveKickHero'))?.leaseExpiresAt ?? leaseDeadline).toBe(
      leaseDeadline,
    )
    await waitUntil(() => node1!.activeGameCount === 0, 5_000, 25, 'isolated room ended on gs-01')
  }, 20_000)

  it('5c. FI-3 Hard SIGKILL of Real Child-Process Game Node (lease-expiry reclaim + new-nodeBootId immediate reclaim)', async () => {
    const { control, controlHubUrl, proxy } = await bootCluster({
      leaseTtlMs: 1_500,
      leaseRenewIntervalMs: 300,
      leaseSafetyMarginMs: 300,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 700,
    })

    // 1. Spawn real OS child process Game Node `gs-kill` (region: cn-kill) via tsx driver!
    const child1 = await spawnChildGameNode([
      `--control-url=${controlHubUrl}`,
      '--node-id=gs-kill',
      '--region=cn-kill',
      '--synthetic',
      '--worker-mode=inline',
      '--lease-ttl-ms=1500',
      '--lease-renew-interval-ms=300',
      '--lease-safety-margin-ms=300',
      '--heartbeat-interval-ms=250',
      '--heartbeat-timeout-ms=700',
    ])
    childNodes.push(child1)
    proxy.setNodeTarget('gs-kill', child1.ready.url)

    const client = await registerAndSelectChar(proxy.url, control, 'KillAcct', 'KillHero', {
      statpts: 5,
      strength: 10,
    })
    const tok = await loginApiSession(proxy.url, 'KillAcct', USER_PASS)
    const killRoom = await createRoomViaApi(proxy.url, tok, {
      name: 'SigkillRoom',
      charName: 'KillHero',
      region: 'cn-kill',
    })
    expect(control.controlHub!.getNodeIdForGame(killRoom.gameId)).toBe('gs-kill')

    client.adapter = await client.flow.joinGame('SigkillRoom')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('KillHero'))?.nodeId === 'gs-kill',
      8_000,
      25,
    )
    // Mutate stat point and force-save into SQLite BEFORE hard SIGKILL!
    await spendOneStrengthPoint(client.adapter, 4)
    await control.executeRoomControl(killRoom.gameId, {
      action: 'execute',
      controlId: 'ctrl_force_save',
    })
    await waitUntil(
      async () => {
        const rec = await control.storage.characters.get('KillHero')
        return rec !== null && readD2sSave113c(rec.d2sBytes, TABLES).attributes.strength === 11
      },
      6_000,
      25,
      'KillHero pre-SIGKILL SQLite commit',
    )

    // Hard SIGKILL child process!
    await child1.killHard()

    // Control Plane detects gs-kill offline, cleans room directory, and reclaims lock after lease expiry!
    await waitUntil(
      () => control.listClusterNodes().some((n) => n.nodeId === 'gs-kill' && n.state === 'offline'),
      6_000,
      30,
      'gs-kill marked offline',
    )
    expect(control.listRooms().some((r) => r.gameId === killRoom.gameId)).toBe(false)
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('KillHero')) === null,
      6_000,
      30,
      'KillHero lock reclaimed post-SIGKILL',
    )

    // Player cleanly joins a new room on healthy gs-02 with intact pre-SIGKILL SQLite save!
    const recoveryClient = createClusterSniffedClient(proxy.url)
    clients.push(recoveryClient)
    await recoveryClient.flow.login('KillAcct', USER_PASS)
    await recoveryClient.flow.enterRealm()
    await recoveryClient.flow.selectCharacter('KillHero')
    const recRoom = await createRoomViaApi(proxy.url, tok, {
      name: 'RecoverRoom',
      charName: 'KillHero',
      region: 'cn-hk',
    })
    expect(control.controlHub!.getNodeIdForGame(recRoom.gameId)).toBe('gs-02')
    recoveryClient.adapter = await recoveryClient.flow.joinGame('RecoverRoom')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('KillHero'))?.nodeId === 'gs-02',
      6_000,
      25,
    )
    const committed = readD2sSave113c(
      (await control.storage.characters.get('KillHero'))!.d2sBytes,
      TABLES,
    )
    expect(committed.attributes.strength).toBe(11)
    recoveryClient.flow.leaveToLobby()

    // 2. Immediate new-nodeBootId reboot reclamation check (long 30s lease reclaimed in < 4s on restart!)
    const longBoot = await bootCluster({
      skipNodes: true,
      leaseTtlMs: 30_000,
      leaseRenewIntervalMs: 5_000,
      leaseSafetyMarginMs: 2_000,
      heartbeatIntervalMs: 500,
      heartbeatTimeoutMs: 2_000,
    })
    const rebootChild1 = await spawnChildGameNode([
      `--control-url=${longBoot.controlHubUrl}`,
      '--node-id=gs-reboot',
      '--region=cn-reb',
      '--synthetic',
      '--lease-ttl-ms=30000',
      '--lease-renew-interval-ms=5000',
      '--lease-safety-margin-ms=2000',
      '--heartbeat-interval-ms=500',
      '--heartbeat-timeout-ms=2000',
    ])
    childNodes.push(rebootChild1)
    longBoot.proxy.setNodeTarget('gs-reboot', rebootChild1.ready.url)

    const rebClient = await registerAndSelectChar(longBoot.proxy.url, longBoot.control, 'RebAcct', 'RebHero')
    const rebTok = await loginApiSession(longBoot.proxy.url, 'RebAcct', USER_PASS)
    await createRoomViaApi(longBoot.proxy.url, rebTok, {
      name: 'RebootRoom',
      charName: 'RebHero',
      region: 'cn-reb',
    })
    rebClient.adapter = await rebClient.flow.joinGame('RebootRoom')
    await waitUntil(
      async () => (await longBoot.control.storage.locks.getCharLock('RebHero'))?.state === 'ingame',
      6_000,
      25,
    )

    // SIGKILL rebootChild1 and IMMEDIATELY respawn gs-reboot with a brand-new nodeBootId!
    const tKill = performance.now()
    await rebootChild1.killHard()
    const rebootChild2 = await spawnChildGameNode([
      `--control-url=${longBoot.controlHubUrl}`,
      '--node-id=gs-reboot',
      '--region=cn-reb',
      '--synthetic',
      '--lease-ttl-ms=30000',
      '--lease-renew-interval-ms=5000',
      '--lease-safety-margin-ms=2000',
      '--heartbeat-interval-ms=500',
      '--heartbeat-timeout-ms=2000',
    ])
    childNodes.push(rebootChild2)
    expect(rebootChild2.ready.nodeBootId).not.toBe(rebootChild1.ready.nodeBootId)

    // ControlHub's onNodeRebooted MUST reclaim RebHero's 30s lease IMMEDIATELY (well under 10s)!
    await waitUntil(
      async () => (await longBoot.control.storage.locks.getCharLock('RebHero')) === null,
      8_000,
      25,
      'immediate lock reclamation on new nodeBootId',
    )
    expect(performance.now() - tKill).toBeLessThan(15_000)
  }, 45_000)

  it('5d. FI-4 SaveCoordinator Retry Deduplication: newer saveSeq supersedes retry-sleeping save without failure alerts', async () => {
    const dir = makeTempRealmDir('d2web-fi4-dedup-')
    tempDirs.push(dir)
    const sqliteStorage = new SqliteRealmStorage({ sqlitePath: join(dir, 'dedup.sqlite') })
    try {
      await sqliteStorage.init('boot-fi4')
      const chars = new CharacterService({
        characters: sqliteStorage.characters,
        locks: sqliteStorage.locks,
        clock: { nowMs: () => 1_700_000_000_000 },
        random: { randomBytes: (n) => new Uint8Array(n).fill(3) },
        bootId: 'boot-fi4',
        tables: TABLES,
      })
      const created = await chars.createCharacter('DedupAcct', { name: 'DedupHero', classId: 1 })
      const baseDecoded = readD2sSave113c(created.d2sBytes, TABLES)
      const save1Bytes = writeD2sSave113c(
        { ...baseDecoded, attributes: { ...baseDecoded.attributes, gold: 111 } },
        TABLES,
      )
      const save2Bytes = writeD2sSave113c(
        { ...baseDecoded, attributes: { ...baseDecoded.attributes, gold: 222 } },
        TABLES,
      )

      let attemptCount = 0
      let releaseFirstFailure!: () => void
      const firstFailed = new Promise<void>((res) => {
        releaseFirstFailure = res
      })
      const wrappedChars: CharacterStore = {
        listByAccount: (a) => sqliteStorage.characters.listByAccount(a),
        listAll: () => sqliteStorage.characters.listAll(),
        get: (c) => sqliteStorage.characters.get(c),
        getMeta: (c) => sqliteStorage.characters.getMeta(c),
        create: (m, b, o) => sqliteStorage.characters.create(m, b, o),
        saveD2s: async (charName, d2sBytes, summary, reason, updatedAt, opts) => {
          attemptCount++
          if (attemptCount === 1) {
            releaseFirstFailure()
            throw new Error('Injected transient EIO on saveSeq=1')
          }
          return await sqliteStorage.characters.saveD2s(
            charName,
            d2sBytes,
            summary,
            reason,
            updatedAt,
            opts,
          )
        },
        updateMeta: (m) => sqliteStorage.characters.updateMeta(m),
        touchSelectedAt: (c, a, t) => sqliteStorage.characters.touchSelectedAt(c, a, t),
        delete: (c) => sqliteStorage.characters.delete(c),
        listBackups: (c) => sqliteStorage.characters.listBackups(c),
        readBackup: (c, v) => sqliteStorage.characters.readBackup(c, v),
        restoreBackup: (c, v, t) => sqliteStorage.characters.restoreBackup(c, v, t),
      }
      const wrappedStorage: RealmStorage = {
        accounts: sqliteStorage.accounts,
        characters: wrappedChars,
        locks: sqliteStorage.locks,
        ladder: sqliteStorage.ladder,
        sessions: sqliteStorage.sessions,
        stats: sqliteStorage.stats,
      }

      const logs: RealmLogEntry[] = []
      // Synchronise on the coordinator's own backoff hook instead of a wall-clock timer (Rev-B M7).
      const sleepCalls: number[] = []
      let signalBackoffEntered!: () => void
      const backoffEntered = new Promise<void>((res) => {
        signalBackoffEntered = res
      })
      let releaseBackoff!: () => void
      const backoffGate = new Promise<void>((res) => {
        releaseBackoff = res
      })
      const coord = new SaveCoordinator({
        storage: wrappedStorage,
        logger: new RealmLogger({ level: 'warn', sink: (e) => logs.push(e) }),
        retryDelaysMs: [120, 200],
        tables: TABLES,
        sleepFn: (ms) => {
          sleepCalls.push(ms)
          signalBackoffEntered()
          return backoffGate
        },
      })
      const lock = await sqliteStorage.locks.acquireCharLock('DedupHero', {
        accountName: 'DedupAcct',
        state: 'ingame',
        owner: 'game',
        bootId: 'boot-fi4',
        lockToken: 'fi4-lock-token',
        acquiredAt: Date.now(),
        gameId: 1,
        workerId: 0,
        nodeId: 'gs-01',
        leaseExpiresAt: Date.now() + 60_000,
      })
      const fencing = {
        expectedFencingEpoch: lock.fencingEpoch!,
        expectedLockToken: lock.lockToken,
      }

      const p1 = coord.enqueueSave({
        gameId: 1,
        charName: 'DedupHero',
        accountName: 'DedupAcct',
        d2sBytes: save1Bytes,
        reason: 'periodic',
        saveSeq: 1,
        ...fencing,
      })
      // Wait for attempt 1 to fail and enter retry backoff, then enqueue newer saveSeq=2!
      await firstFailed
      await backoffEntered
      expect(sleepCalls).toEqual([120])
      const p2 = coord.enqueueSave({
        gameId: 1,
        charName: 'DedupHero',
        accountName: 'DedupAcct',
        d2sBytes: save2Bytes,
        reason: 'periodic',
        saveSeq: 2,
        ...fencing,
      })
      let r1!: Awaited<typeof p1>
      try {
        // Enqueuing saveSeq=2 must wake p1 from retry backoff early, before releaseBackoff().
        r1 = await p1
      } finally {
        releaseBackoff()
      }
      const r2 = await p2
      expect(r1.ok).toBe(true)
      expect(r1.superseded).toBe(true)
      expect(r2.ok).toBe(true)
      expect(r2.superseded).not.toBe(true)
      expect(coord.totalSuperseded).toBe(1)
      expect(coord.totalSucceeded).toBe(1)
      expect(attemptCount).toBe(2)

      // Zero persistent failure count & zero SAVE_FAILURE error alerts!
      expect(coord.persistentFailures).toBe(0)
      expect(logs.some((e) => e.level === 'error')).toBe(false)

      // ONLY saveSeq=2 (gold=222) persisted!
      const finalRec = await sqliteStorage.characters.get('DedupHero')
      expect(readD2sSave113c(finalRec!.d2sBytes, TABLES).attributes.gold).toBe(222)
    } finally {
      sqliteStorage.close()
    }
  })

  it('5e. R3F-I6: SaveCoordinator never supersedes across epochs or distinct lock tokens (including undefined vs empty string)', async () => {
    const dir = makeTempRealmDir('d2web-r3fi6-coord-')
    tempDirs.push(dir)
    const sqliteStorage = new SqliteRealmStorage({ sqlitePath: join(dir, 'coord.sqlite') })
    const defer = () => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }
    const pendingBackoffs: Array<() => void> = []
    let releaseInFlight: (() => void) | null = null
    try {
      await sqliteStorage.init('boot-r3fi6')
      const chars = new CharacterService({
        characters: sqliteStorage.characters,
        locks: sqliteStorage.locks,
        clock: { nowMs: () => 1_700_000_000_000 },
        random: { randomBytes: (n) => new Uint8Array(n).fill(5) },
        bootId: 'boot-r3fi6',
        tables: TABLES,
      })
      const hero = await chars.createCharacter('EpochAcct', { name: 'EpochHero', classId: 1 })
      const tokHero = await chars.createCharacter('EpochAcct', { name: 'TokenHero', classId: 1 })

      let failNextSaveOnce = false
      let blockNextSaveOnce = false
      let onSaveBlocked: (() => void) | null = null
      let onNextSleepEntered: (() => void) | null = null
      let currentBackoffGate: Promise<void> = Promise.resolve()

      const wrapChars = (stripOpts: boolean): CharacterStore => ({
        listByAccount: (a) => sqliteStorage.characters.listByAccount(a),
        listAll: () => sqliteStorage.characters.listAll(),
        get: (c) => sqliteStorage.characters.get(c),
        getMeta: (c) => sqliteStorage.characters.getMeta(c),
        create: (m, b, o) => sqliteStorage.characters.create(m, b, o),
        saveD2s: async (charName, d2sBytes, summary, reason, updatedAt, opts) => {
          if (failNextSaveOnce) {
            failNextSaveOnce = false
            throw new Error('Injected transient EIO')
          }
          if (blockNextSaveOnce) {
            blockNextSaveOnce = false
            const gate = defer()
            releaseInFlight = gate.resolve
            onSaveBlocked?.()
            await gate.promise
            releaseInFlight = null
          }
          return await sqliteStorage.characters.saveD2s(
            charName,
            d2sBytes,
            summary,
            reason,
            updatedAt,
            stripOpts ? undefined : opts,
          )
        },
        updateMeta: (m) => sqliteStorage.characters.updateMeta(m),
        touchSelectedAt: (c, a, t) => sqliteStorage.characters.touchSelectedAt(c, a, t),
        delete: (c) => sqliteStorage.characters.delete(c),
        listBackups: (c) => sqliteStorage.characters.listBackups(c),
        readBackup: (c, v) => sqliteStorage.characters.readBackup(c, v),
        restoreBackup: (c, v, t) => sqliteStorage.characters.restoreBackup(c, v, t),
      })
      const makeCoord = (stripOpts: boolean): SaveCoordinator =>
        new SaveCoordinator({
          storage: {
            accounts: sqliteStorage.accounts,
            characters: wrapChars(stripOpts),
            locks: sqliteStorage.locks,
            ladder: sqliteStorage.ladder,
            sessions: sqliteStorage.sessions,
            stats: sqliteStorage.stats,
          },
          logger: new RealmLogger({ level: 'silent' }),
          retryDelaysMs: [5_000, 5_000],
          tables: TABLES,
          sleepFn: () => {
            onNextSleepEntered?.()
            return currentBackoffGate
          },
        })

      const coord = makeCoord(false)
      const lock1 = await sqliteStorage.locks.acquireCharLock('EpochHero', {
        accountName: 'EpochAcct',
        state: 'ingame',
        owner: 'game',
        bootId: 'boot-r3fi6',
        lockToken: 'tok-e1',
        acquiredAt: Date.now(),
        gameId: 1,
        workerId: 0,
        nodeId: 'gs-01',
        leaseExpiresAt: Date.now() + 60_000,
      })

      // (a) Epoch-1 save sleeping in backoff is woken early by epoch-2 and resolves staleEpoch.
      const sleepA = defer()
      const gateA = defer()
      pendingBackoffs.push(gateA.resolve)
      onNextSleepEntered = sleepA.resolve
      currentBackoffGate = gateA.promise
      failNextSaveOnce = true
      const p1a = coord.enqueueSave({
        gameId: 1,
        charName: 'EpochHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(hero.d2sBytes, 111),
        reason: 'periodic',
        saveSeq: 1,
        expectedFencingEpoch: lock1.fencingEpoch!,
        expectedLockToken: 'tok-e1',
      })
      await sleepA.promise

      expect(await sqliteStorage.locks.releaseCharLock('EpochHero', 'tok-e1')).toBe(true)
      const lock2 = await sqliteStorage.locks.acquireCharLock('EpochHero', {
        accountName: 'EpochAcct',
        state: 'ingame',
        owner: 'game',
        bootId: 'boot-r3fi6',
        lockToken: 'tok-e2',
        acquiredAt: Date.now(),
        gameId: 2,
        workerId: 0,
        nodeId: 'gs-02',
        leaseExpiresAt: Date.now() + 60_000,
      })
      expect(lock2.fencingEpoch!).toBeGreaterThan(lock1.fencingEpoch!)
      const p2a = coord.enqueueSave({
        gameId: 2,
        charName: 'EpochHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(hero.d2sBytes, 222),
        reason: 'periodic',
        saveSeq: 1,
        expectedFencingEpoch: lock2.fencingEpoch!,
        expectedLockToken: 'tok-e2',
      })
      // Must resolve WITHOUT releasing gateA.
      const [r1a, r2a] = await Promise.all([p1a, p2a])
      gateA.resolve()
      expect(r1a).toMatchObject({ ok: false, staleEpoch: true })
      expect(r1a.superseded).not.toBe(true)
      expect(r2a.ok).toBe(true)
      expect(r2a.superseded).not.toBe(true)
      expect(coord.totalSuperseded).toBe(0)
      expect(readD2sSave113c((await sqliteStorage.characters.get('EpochHero'))!.d2sBytes, TABLES).attributes.gold).toBe(222)

      // (b) Epoch-1 save (even with higher saveSeq) queued behind an in-flight epoch-2 save resolves staleEpoch.
      const blockedB = defer()
      onSaveBlocked = blockedB.resolve
      blockNextSaveOnce = true
      const p2b = coord.enqueueSave({
        gameId: 2,
        charName: 'EpochHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(hero.d2sBytes, 333),
        reason: 'periodic',
        saveSeq: 2,
        expectedFencingEpoch: lock2.fencingEpoch!,
        expectedLockToken: 'tok-e2',
      })
      await blockedB.promise
      const p1b = coord.enqueueSave({
        gameId: 1,
        charName: 'EpochHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(hero.d2sBytes, 444),
        reason: 'periodic',
        saveSeq: 99,
        expectedFencingEpoch: lock1.fencingEpoch!,
        expectedLockToken: 'tok-e1',
      })
      ;(releaseInFlight as (() => void) | null)?.()
      const [r2b, r1b] = await Promise.all([p2b, p1b])
      expect(r2b.ok).toBe(true)
      expect(r2b.superseded).not.toBe(true)
      expect(r1b).toMatchObject({ ok: false, staleEpoch: true })
      expect(r1b.superseded).not.toBe(true)
      expect(coord.totalSuperseded).toBe(0)
      expect(readD2sSave113c((await sqliteStorage.characters.get('EpochHero'))!.d2sBytes, TABLES).attributes.gold).toBe(333)

      // (c) Same-epoch different-token (tok-bogus saveSeq=999) neither wakes nor supersedes tok-e2 (saveSeq=3).
      const sleepC = defer()
      const gateC = defer()
      pendingBackoffs.push(gateC.resolve)
      onNextSleepEntered = sleepC.resolve
      currentBackoffGate = gateC.promise
      failNextSaveOnce = true
      const p3 = coord.enqueueSave({
        gameId: 2,
        charName: 'EpochHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(hero.d2sBytes, 555),
        reason: 'periodic',
        saveSeq: 3,
        expectedFencingEpoch: lock2.fencingEpoch!,
        expectedLockToken: 'tok-e2',
      })
      await sleepC.promise
      let p3Settled = false
      void p3.then(() => {
        p3Settled = true
      })
      const pBogus = coord.enqueueSave({
        gameId: 2,
        charName: 'EpochHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(hero.d2sBytes, 666),
        reason: 'periodic',
        saveSeq: 999,
        expectedFencingEpoch: lock2.fencingEpoch!,
        expectedLockToken: 'tok-bogus',
      })
      await new Promise<void>((res) => setTimeout(res, 60))
      expect(p3Settled).toBe(false)
      gateC.resolve()
      const [r3, rBogus] = await Promise.all([p3, pBogus])
      expect(r3.ok).toBe(true)
      expect(r3.superseded).not.toBe(true)
      expect(rBogus).toMatchObject({ ok: false, staleEpoch: true })
      expect(rBogus.superseded).not.toBe(true)
      expect(coord.totalSuperseded).toBe(0)
      expect(readD2sSave113c((await sqliteStorage.characters.get('EpochHero'))!.d2sBytes, TABLES).attributes.gold).toBe(555)

      // (c2) undefined vs '' lock tokens stay distinct (neither wakes nor supersedes).
      const coordD = makeCoord(true)
      const sleepD = defer()
      const gateD = defer()
      pendingBackoffs.push(gateD.resolve)
      onNextSleepEntered = sleepD.resolve
      currentBackoffGate = gateD.promise
      failNextSaveOnce = true
      const pUndef = coordD.enqueueSave({
        gameId: 3,
        charName: 'TokenHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(tokHero.d2sBytes, 701),
        reason: 'periodic',
        saveSeq: 1,
        expectedFencingEpoch: 1,
        expectedLockToken: undefined,
      })
      await sleepD.promise
      let pUndefSettled = false
      void pUndef.then(() => {
        pUndefSettled = true
      })
      const pEmpty = coordD.enqueueSave({
        gameId: 3,
        charName: 'TokenHero',
        accountName: 'EpochAcct',
        d2sBytes: d2sWithGold(tokHero.d2sBytes, 702),
        reason: 'periodic',
        saveSeq: 999,
        expectedFencingEpoch: 1,
        expectedLockToken: '',
      })
      await new Promise<void>((res) => setTimeout(res, 60))
      expect(pUndefSettled).toBe(false)
      gateD.resolve()
      const [rUndef, rEmpty] = await Promise.all([pUndef, pEmpty])
      expect(rUndef.ok).toBe(true)
      expect(rUndef.superseded).not.toBe(true)
      expect(rEmpty.ok).toBe(true)
      expect(rEmpty.superseded).not.toBe(true)
      expect(coordD.totalSuperseded).toBe(0)
    } finally {
      for (const resolve of pendingBackoffs) resolve()
      ;(releaseInFlight as (() => void) | null)?.()
      sqliteStorage.close()
    }
  })

  // ─── 6. Observability, Admin RBAC, SQLite Audit Mirror & Prometheus ────────

  it('6. enforces Admin RBAC on /admin/api/nodes, mirrors audit into SQLite audit_log, aggregates status histograms & emits valid Prometheus cluster metrics', async () => {
    const dir = makeTempRealmDir('d2web-obs-rbac-')
    tempDirs.push(dir)
    const auditLogPath = join(dir, 'rbac-audit.ndjson')

    const viewerSecret = 'viewer-secret-2212-aaa'
    const modSecret = 'moderator-secret-2212-bbb'
    const superSecret = 'superadmin-secret-2212-ccc'

    const { control, controlHubUrl, adminUrl, proxy } = await bootCluster({
      skipNodes: true,
      drlgBundleDir: DRLG_DIR,
      adminAccounts: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        auditLogPath,
        accounts: [
          {
            id: 'view-op',
            role: 'viewer',
            secretHash: hashAdminSecretSaltedSha256(viewerSecret),
          },
          {
            id: 'mod-op',
            role: 'moderator',
            secretHash: hashAdminSecretSaltedSha256(modSecret),
          },
          {
            id: 'super-op',
            role: 'superadmin',
            secretHash: hashAdminSecretSaltedSha256(superSecret),
          },
        ],
      },
    })

    const viewerAuth = { Authorization: `Bearer view-op:${viewerSecret}` }
    const modAuth = {
      Authorization: `Bearer mod-op:${modSecret}`,
      'Content-Type': 'application/json',
    }
    const superAuth = {
      Authorization: `Bearer super-op:${superSecret}`,
      'Content-Type': 'application/json',
    }

    // 6a. Zero-node alerting in Control Plane mode (online == 0 emitted before any node connects!)
    const zeroMetricsRes = await fetch(`${adminUrl}/admin/metrics`, { headers: viewerAuth })
    expect(zeroMetricsRes.status).toBe(200)
    const zeroParsed = parseAndValidatePrometheus(await zeroMetricsRes.text())
    expect(getMetricValue(zeroParsed, 'd2_realm_cluster_nodes', { state: 'online' })).toBe(0)
    expect(getMetricValue(zeroParsed, 'd2_realm_cluster_nodes', { state: 'draining' })).toBe(0)
    expect(getMetricValue(zeroParsed, 'd2_realm_cluster_nodes', { state: 'offline' })).toBe(0)

    // 6b. Connect gs-01 & gs-02 (using real 5-Act DRLG bundle so hashes match!)
    const n1 = await startGameNode({
      role: 'game-node',
      host: '127.0.0.1',
      port: 0,
      tls: false,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      maxWorkers: 1,
      maxGamesPerWorker: 4,
      logLevel: 'error',
      cluster: {
        nodeId: 'gs-01',
        region: 'cn-sh',
        controlUrl: controlHubUrl,
        secret: CLUSTER_SECRET,
        heartbeatIntervalMs: 250,
        heartbeatTimeoutMs: 2_000,
      },
    })
    gameNodes.push(n1)
    expect(await n1.waitForRegistered(10_000)).toBe(true)
    proxy.setNodeTarget('gs-01', n1.url)

    const n2 = await startGameNode({
      role: 'game-node',
      host: '127.0.0.1',
      port: 0,
      tls: false,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      maxWorkers: 1,
      maxGamesPerWorker: 4,
      logLevel: 'error',
      cluster: {
        nodeId: 'gs-02',
        region: 'cn-hk',
        controlUrl: controlHubUrl,
        secret: CLUSTER_SECRET,
        heartbeatIntervalMs: 250,
        heartbeatTimeoutMs: 2_000,
      },
    })
    gameNodes.push(n2)
    expect(await n2.waitForRegistered(10_000)).toBe(true)
    proxy.setNodeTarget('gs-02', n2.url)

    // Enter a player on gs-01 so remote worker tick histograms advance (> 0 ticks!)
    const c = await registerAndSelectChar(proxy.url, control, 'ObsAcct', 'ObsHero')
    const tok = await loginApiSession(proxy.url, 'ObsAcct', USER_PASS)
    await createRoomViaApi(proxy.url, tok, {
      name: 'ObsRoom',
      charName: 'ObsHero',
      region: 'cn-sh',
    })
    c.adapter = await c.flow.joinGame('ObsRoom')
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('ObsHero'))?.state === 'ingame',
      6_000,
      25,
    )
    // Allow heartbeats to push live tick samples to Control Plane
    await waitUntil(
      async () => {
        const snap = await control.refreshStatus()
        return snap.tickHistogram.tickCount > 0 && snap.workers.length >= 1
      },
      5_000,
      50,
      'Control Plane aggregated remote worker tick histograms',
    )

    // 6c. RBAC matrix on /admin/api/nodes and /admin/api/nodes/:id/drain
    const viewerNodesRes = await fetch(`${adminUrl}/admin/api/nodes`, { headers: viewerAuth })
    expect(viewerNodesRes.status).toBe(200)
    const viewerNodesBody = (await viewerNodesRes.json()) as {
      ok: boolean
      role: string
      storageBackend: string
      nodes: Array<{ nodeId: string; region: string; state: string }>
    }
    expect(viewerNodesBody.role).toBe('control')
    expect(viewerNodesBody.storageBackend).toBe('sqlite')
    expect(viewerNodesBody.nodes.map((n) => n.nodeId).sort()).toEqual(['gs-01', 'gs-02'])

    const viewerDrain = await fetch(`${adminUrl}/admin/api/nodes/gs-01/drain`, {
      method: 'POST',
      headers: { ...viewerAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(viewerDrain.status).toBe(403)

    const modDrain = await fetch(`${adminUrl}/admin/api/nodes/gs-01/drain`, {
      method: 'POST',
      headers: modAuth,
      body: JSON.stringify({ enabled: true }),
    })
    expect(modDrain.status).toBe(403)

    const superDrain = await fetch(`${adminUrl}/admin/api/nodes/gs-01/drain`, {
      method: 'POST',
      headers: superAuth,
      body: JSON.stringify({ enabled: true, reason: 'rbac-drain-test' }),
    })
    expect(superDrain.status).toBe(200)
    const superDrainBody = (await superDrain.json()) as {
      ok: boolean
      node: { nodeId: string; state: string; draining: boolean }
    }
    expect(superDrainBody.node.state).toBe('draining')
    expect(superDrainBody.node.draining).toBe(true)

    // Verify durable SQLite audit_log mirror captured BOTH 403 denials AND the 200 superadmin drain!
    const sqlite = control.storage as SqliteRealmStorage
    const mirrored = sqlite.readRecentAuditMirror(20)
    expect(
      mirrored.some(
        (e) =>
          e.actor === 'super-op' &&
          e.role === 'superadmin' &&
          e.path === '/admin/api/nodes/gs-01/drain' &&
          e.ok === true &&
          e.statusCode === 200,
      ),
    ).toBe(true)
    expect(
      mirrored.some(
        (e) =>
          e.actor === 'mod-op' &&
          e.role === 'moderator' &&
          e.path === '/admin/api/nodes/gs-01/drain' &&
          e.ok === false &&
          e.statusCode === 403,
      ),
    ).toBe(true)

    // 6d. Control Plane GET /admin/api/status aggregates live remote workers & tickHistogram
    const statusRes = await fetch(`${adminUrl}/admin/api/status`, { headers: viewerAuth })
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as {
      ok: boolean
      status: {
        role: string
        storageBackend: string
        nodes: Array<{ nodeId: string }>
        workers: Array<{ workerId: number }>
        tickHistogram: { tickCount: number }
      }
    }
    expect(statusJson.status.role).toBe('control')
    expect(statusJson.status.storageBackend).toBe('sqlite')
    expect(statusJson.status.nodes).toHaveLength(2)
    expect(statusJson.status.workers.length).toBeGreaterThanOrEqual(1)
    expect(statusJson.status.tickHistogram.tickCount).toBeGreaterThan(0)

    // 6e. Prometheus v0.0.4 metrics with 1 online (gs-02) + 1 draining (gs-01) + per-node gauges!
    const liveMetricsRes = await fetch(`${adminUrl}/admin/metrics`, { headers: viewerAuth })
    expect(liveMetricsRes.status).toBe(200)
    const liveParsed = parseAndValidatePrometheus(await liveMetricsRes.text())
    expect(getMetricValue(liveParsed, 'd2_realm_cluster_nodes', { state: 'online' })).toBe(1)
    expect(getMetricValue(liveParsed, 'd2_realm_cluster_nodes', { state: 'draining' })).toBe(1)
    expect(getMetricValue(liveParsed, 'd2_realm_cluster_nodes', { state: 'offline' })).toBe(0)
    expect(
      getMetricValue(liveParsed, 'd2_realm_cluster_node_active_games', {
        node_id: 'gs-01',
        region: 'cn-sh',
      }),
    ).toBe(1)
    expect(
      getMetricValue(liveParsed, 'd2_realm_cluster_node_active_clients', {
        node_id: 'gs-01',
        region: 'cn-sh',
      }),
    ).toBe(1)
    expect(
      getMetricValue(liveParsed, 'd2_realm_cluster_node_tick_p99_seconds', {
        node_id: 'gs-01',
        region: 'cn-sh',
      }),
    ).toBeGreaterThanOrEqual(0)
    expect(
      getMetricValue(liveParsed, 'd2_realm_cluster_node_rss_bytes', {
        node_id: 'gs-02',
        region: 'cn-hk',
      }),
    ).toBeGreaterThan(0)

    // 6f. Single-node (--role=all) compatibility: /admin/api/nodes/:id/drain -> 404 & ZERO d2_realm_cluster_* metrics!
    const singleDir = makeTempRealmDir('d2web-single-all-')
    tempDirs.push(singleDir)
    const singleServer = await startRealmServer({
      role: 'all',
      storage: 'file',
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: singleDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_LEGACY_TOKEN,
      },
    })
    controlServers.push(singleServer)

    const singleDrain = await fetch(`${singleServer.admin!.url}/admin/api/nodes/gs-01/drain`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ enabled: true }),
    })
    expect(singleDrain.status).toBe(404)

    const singleMetricsRes = await fetch(`${singleServer.admin!.url}/admin/metrics`, {
      headers: { Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}` },
    })
    expect(singleMetricsRes.status).toBe(200)
    const singleMetricsText = await singleMetricsRes.text()
    parseAndValidatePrometheus(singleMetricsText)
    expect(singleMetricsText).not.toContain('d2_realm_cluster_')
  }, 45_000)

  // ─── 7. Gate 2 repair regressions that need real Game Nodes ────────────────

  type Booted = Awaited<ReturnType<typeof bootCluster>>

  /** Registers an account + character, creates a room pinned to `gs-01` and joins it. */
  async function seatOnNode1(
    boot: Booted,
    tag: string,
    seed: { readonly statpts?: number; readonly strength?: number } = { statpts: 5, strength: 10 },
  ) {
    const accountName = `${tag}Acct`
    const charName = `${tag}Hero`
    const client = await registerAndSelectChar(boot.proxy.url, boot.control, accountName, charName, seed)
    const token = await loginApiSession(boot.proxy.url, accountName, USER_PASS)
    const room = await createRoomViaApi(boot.proxy.url, token, {
      name: `${tag}Room`,
      charName,
      region: 'cn-sh',
    })
    expect(boot.control.controlHub!.getNodeIdForGame(room.gameId)).toBe('gs-01')
    client.adapter = await client.flow.joinGame(`${tag}Room`)
    await waitUntil(
      async () => (await boot.control.storage.locks.getCharLock(charName))?.state === 'ingame',
      6_000,
      20,
      `${charName} ingame lock`,
    )
    return { client, token, room, accountName, charName }
  }

  const isNodeRpcReq = (msg: ClusterWireMessage, method: string): boolean =>
    msg.type === 'node_rpc_req' && msg.method === method
  const isNodeEvent = (msg: ClusterWireMessage, event: string): boolean =>
    msg.type === 'node_event' && msg.payload.event === event

  /**
   * Earliest close of the player's game socket with `code`, as seen by the client or (when the
   * client library closed first) by the unified proxy's upstream leg to the Game Node.
   */
  function gameCloseRecord(
    boot: Booted,
    client: ClusterSniffedClient,
    code: number,
  ): { readonly code: number; readonly reason: string; readonly at: number } | undefined {
    const all = [
      ...client.closeRecords.filter((r) => r.code === code),
      ...boot.proxy.upstreamCloseRecords.filter((r) => r.path === '/ws/game/gs-01' && r.code === code),
    ]
    return all.sort((x, y) => x.at - y.at)[0]
  }

  /** Resolves after `count` more heartbeats from the node were relayed (frame-sequenced wait). */
  async function awaitNodeHeartbeats(rpc: ClusterRpcProxyHandle, count: number): Promise<void> {
    const target = rpc.frames.filter((f) => f.dir === 'n2c' && isNodeEvent(f.msg, 'heartbeat')).length + count
    await waitUntil(
      () => rpc.frames.filter((f) => f.dir === 'n2c' && isNodeEvent(f.msg, 'heartbeat')).length >= target,
      10_000,
      10,
      `${count} further node heartbeats`,
    )
  }

  function expectNodeBookkeepingEmpty(node: GameNodeHandle, label: string): Promise<void> {
    return waitUntil(
      () => {
        const s = node.getBookkeepingSnapshot()
        return (
          s.clients === 0 &&
          s.clientsByChar === 0 &&
          s.leaseMeta === 0 &&
          s.saveSeqCounters === 0 &&
          s.pendingAccepts === 0 &&
          s.inFlightUnlocks === 0 &&
          s.pendingSaves === 0
        )
      },
      6_000,
      10,
      `${label}: node bookkeeping empty (last=${JSON.stringify(node.getBookkeepingSnapshot())})`,
    )
  }

  it('7a. B02 (node half): after a heartbeat-timeout reconnect with the same nodeBootId the ghost room is fenced with 4010 long before its lease and removed from the node', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 20_000,
      leaseRenewIntervalMs: 400,
      leaseSafetyMarginMs: 500,
      heartbeatIntervalMs: 200,
      heartbeatTimeoutMs: 600,
      node1ClusterExtra: { reconnectBaseDelayMs: 100, reconnectMaxDelayMs: 300 },
    })
    const { control, node1, proxy } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Ghost')
    const registrationsBefore = rpc.observedRegisterOk.length

    rpc.setPartitioned(true)
    await waitUntil(
      () => control.listClusterNodes().some((n) => n.nodeId === 'gs-01' && n.state === 'offline'),
      6_000,
      10,
      'gs-01 marked offline',
    )
    expect(control.listRooms().some((r) => r.gameId === seated.room.gameId)).toBe(false)
    const lockDuringOutage = await control.storage.locks.getCharLock(seated.charName)
    expect(lockDuringOutage, 'the 20 s lease has not expired: no early reclaim').not.toBeNull()
    expect(node1!.activeGameCount).toBe(1)

    rpc.setPartitioned(false)
    await waitUntil(() => rpc.observedRegisterOk.length > registrationsBefore, 8_000, 10, 'gs-01 re-registered')
    // Same Control Plane boot: this is the link-flap path, not the restart path.
    expect(rpc.observedRegisterOk.at(-1)!.clusterBootId).toBe(rpc.observedRegisterOk[0]!.clusterBootId)

    await waitUntil(
      () =>
        seated.client.closeRecords.some((r) => r.code === 4010) ||
        proxy.upstreamCloseRecords.some((r) => r.path === '/ws/game/gs-01' && r.code === 4010),
      8_000,
      10,
      'ghost client fenced with 4010',
    )
    const fencedAt = Math.min(
      ...seated.client.closeRecords.filter((r) => r.code === 4010).map((r) => r.at),
      ...proxy.upstreamCloseRecords.filter((r) => r.code === 4010).map((r) => r.at),
    )
    // Fenced by the LOCK_MISSING answer, not by the node's own lease watchdog 19 s later.
    expect(fencedAt).toBeLessThan(lockDuringOutage!.leaseExpiresAt! - 5_000)
    const lockMissingAnswers = rpc.frames.filter(
      (f) =>
        f.dir === 'c2n' &&
        f.msg.type === 'node_rpc_res' &&
        f.msg.ok &&
        Array.isArray((f.msg.result as { results?: unknown[] } | undefined)?.results) &&
        (f.msg.result as { results: Array<{ code?: string }> }).results.some((r) => r.code === 'LOCK_MISSING'),
    )
    expect(lockMissingAnswers.length).toBeGreaterThanOrEqual(1)
    await waitUntil(() => node1!.activeGameCount === 0, 6_000, 10, 'ghost room removed from gs-01')
    await expectNodeBookkeepingEmpty(node1!, '7a')
  }, 40_000)

  it('7b. B04: a delayed STALE_EPOCH for an old session does not close the rejoined session of the same character on the same node', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 30_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
    })
    const { control, node1, proxy } = boot
    const rpc = boot.node1RpcProxy!
    const first = await seatOnNode1(boot, 'Rejoin')
    await spendOneStrengthPoint(first.client.adapter!, 4)

    // Hold the old session's save_char in flight until after the character has rejoined.
    let releaseHeldSave!: () => void
    const heldSaveGate = new Promise<void>((res) => {
      releaseHeldSave = res
    })
    let heldSaves = 0
    rpc.setNodeToControlHook((msg) => {
      if (isNodeRpcReq(msg, 'save_char') && heldSaves === 0) {
        heldSaves++
        return heldSaveGate
      }
      return 'forward'
    })
    void control.controlHub!.saveAllPlayersOnNode(first.room.gameId).catch(() => {})
    await waitUntil(() => heldSaves === 1, 5_000, 10, 'old session save_char held in flight')

    // The old session ends and the Control Plane reclaims its lock behind the node's back.
    first.client.flow.leaveToLobby()
    await waitUntil(() => node1!.activeClientCount === 0, 5_000, 10, 'old client left gs-01')
    const reclaimed = await control.storage.locks.forceReclaimExpiredOrNodeLocks!({
      nodeId: 'gs-01',
      ignoreLeaseExpiry: true,
      nowMs: Date.now(),
    })
    expect(reclaimed).toHaveLength(1)

    // Same character rejoins on the SAME node: new clientId, new fencing epoch.
    const second = createClusterSniffedClient(proxy.url)
    clients.push(second)
    await second.flow.login(first.accountName, USER_PASS)
    await second.flow.enterRealm()
    await second.flow.selectCharacter(first.charName)
    const room2 = await control.gameManager.createGame({
      accountName: first.accountName,
      charName: first.charName,
      name: 'RejoinRoom2',
      preferredRegion: 'cn-sh',
    })
    expect(control.controlHub!.getNodeIdForGame(room2.gameId)).toBe('gs-01')
    second.adapter = await second.flow.joinGame('RejoinRoom2')
    await waitUntil(() => node1!.activeClientCount === 1, 6_000, 10, 'rejoined on gs-01')
    const newLock = (await control.storage.locks.getCharLock(first.charName))!
    expect(newLock.fencingEpoch!).toBeGreaterThan(reclaimed[0]!.previousEpoch)

    // Deliver the old session's save: the Control Plane answers STALE_EPOCH for the OLD epoch.
    releaseHeldSave()
    await waitUntil(
      () =>
        rpc.frames.some(
          (f) =>
            f.dir === 'c2n' &&
            f.msg.type === 'node_rpc_res' &&
            f.msg.ok &&
            (f.msg.result as { code?: string } | undefined)?.code === 'STALE_EPOCH',
        ),
      6_000,
      10,
      'STALE_EPOCH answer for the old session relayed to gs-01',
    )
    // Frames are handled in order, so two further heartbeats prove the answer was processed.
    await awaitNodeHeartbeats(rpc, 2)

    expect(second.closeRecords.filter((r) => r.url.includes('/ws/game'))).toEqual([])
    expect(proxy.upstreamCloseRecords.filter((r) => r.code === 4010)).toEqual([])
    expect(node1!.activeClientCount).toBe(1)
    expect((await control.storage.locks.getCharLock(first.charName))?.lockToken).toBe(newLock.lockToken)
    // The rejoined session is fully alive: it can still mutate and persist. (It loaded the last
    // committed save, 5 unspent points: the old session's held save was never accepted.)
    await spendOneStrengthPoint(second.adapter, 4)
    second.flow.leaveToLobby()
    await waitUntil(
      async () => (await control.storage.locks.getCharLock(first.charName)) === null,
      6_000,
      20,
      'rejoined session left cleanly',
    )
    const finalSave = readD2sSave113c((await control.storage.characters.get(first.charName))!.d2sBytes, TABLES)
    expect(finalSave.attributes.statpts).toBe(4)
    expect(finalSave.attributes.strength).toBe(11)
  }, 40_000)

  it('7c. B06: ADMIN_HOLD answered on renew_leases (before kick_client reaches the node) finalizes the unlock so the admin hold is granted with the final save', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 3_000,
      leaseRenewIntervalMs: 250,
      leaseSafetyMarginMs: 400,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 5_000,
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Hold')
    await spendOneStrengthPoint(seated.client.adapter!, 4)

    // Withhold the Control Plane's kick_client: only the ADMIN_HOLD renewal answer can act.
    let releaseKickFrame!: () => void
    const kickFrameGate = new Promise<void>((res) => {
      releaseKickFrame = res
    })
    let kickFramesHeld = 0
    rpc.setControlToNodeHook((msg) => {
      if (msg.type === 'rpc_req' && msg.method === 'kick_client') {
        kickFramesHeld++
        return kickFrameGate
      }
      return 'forward'
    })

    let holdSettled = false
    const holdPromise = control
      .kickAndAcquireAdminHold(seated.charName, 'b06-admin-hold', 'maintenance', 10_000)
      .finally(() => {
        holdSettled = true
      })
    holdPromise.catch(() => {})

    await waitUntil(
      async () => (await control.storage.locks.getCharLock(seated.charName))?.state === 'admin_maintenance',
      6_000,
      10,
      'lock handed to admin_maintenance through the renew_leases ADMIN_HOLD path',
    )
    expect(kickFramesHeld, 'kick_client must still be withheld at hand-off time').toBe(1)
    await waitUntil(() => gameCloseRecord(boot, seated.client, 4010) !== undefined, 5_000, 10, 'client closed 4010')
    expect(gameCloseRecord(boot, seated.client, 4010)!.reason).toBe('ADMIN_HOLD')
    await expectNodeBookkeepingEmpty(node1!, '7c')
    const unlockCount = (): number =>
      rpc.frames.filter((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'client_left_unlock')).length
    expect(unlockCount()).toBe(1)
    expect(rpc.frames.some((f) => f.dir === 'n2c' && isNodeEvent(f.msg, 'lease_kicked'))).toBe(false)
    // The final save made it to storage before the hand-off.
    expect(
      readD2sSave113c((await control.storage.characters.get(seated.charName))!.d2sBytes, TABLES).attributes
        .strength,
    ).toBe(11)
    // Single-client blast radius: the room itself is untouched.
    expect(node1!.activeGameCount).toBe(1)

    // Let the late kick_client through: a harmless no-op, and the hold call resolves.
    releaseKickFrame()
    const held = await holdPromise
    expect(holdSettled).toBe(true)
    expect(held.acquired).toBe(true)
    expect(held.lock.state).toBe('admin_maintenance')
    expect(held.lock.lockToken).toBe('b06-admin-hold')
    await awaitNodeHeartbeats(rpc, 2)
    const lockAfter = await control.storage.locks.getCharLock(seated.charName)
    expect(lockAfter?.state).toBe('admin_maintenance')
    expect(lockAfter?.lockToken).toBe('b06-admin-hold')
    expect(unlockCount()).toBe(1)
    expect(await control.storage.locks.releaseCharLock(seated.charName, 'b06-admin-hold')).toBe(true)
  }, 40_000)

  it('7d. B07: a lease-watchdog fence leaves no lease or saveSeq bookkeeping and sends no save_char for the fenced client', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 2_400,
      leaseRenewIntervalMs: 300,
      leaseSafetyMarginMs: 500,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 8_000,
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Fence')
    await spendOneStrengthPoint(seated.client.adapter!, 4)
    await control.controlHub!.saveAllPlayersOnNode(seated.room.gameId)
    await waitUntil(
      () => rpc.frames.some((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'save_char')),
      5_000,
      10,
      'a save_char before the fault',
    )
    await waitUntil(() => node1!.getBookkeepingSnapshot().pendingSaves === 0, 5_000, 10, 'pre-fault saves drained')
    expect(node1!.getBookkeepingSnapshot()).toMatchObject({ clients: 1, leaseMeta: 1, saveSeqCounters: 1 })

    rpc.setDropRenewLeases(true)
    await waitUntil(() => gameCloseRecord(boot, seated.client, 4010) !== undefined, 6_000, 10, 'client fenced 4010')
    const fencedAt = gameCloseRecord(boot, seated.client, 4010)!.at
    await waitUntil(
      () => rpc.frames.filter((f) => f.dir === 'n2c' && isNodeEvent(f.msg, 'lease_kicked')).length === 1,
      3_000,
      10,
      'lease_kicked event',
    )
    await waitUntil(() => node1!.activeGameCount === 0, 6_000, 10, 'isolated room ended')
    await expectNodeBookkeepingEmpty(node1!, '7d')
    await awaitNodeHeartbeats(rpc, 3)
    const savesAfterFence = rpc.frames.filter(
      (f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'save_char') && f.at >= fencedAt - 5,
    )
    expect(savesAfterFence).toEqual([])
    expect(node1!.getBookkeepingSnapshot().pendingSaves).toBe(0)
  }, 40_000)

  it('7e. B07: a STALE_EPOCH fence leaves no bookkeeping, sends no further save_char and no client_left_unlock, and spares the room', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 30_000,
      leaseRenewIntervalMs: 9_000,
      leaseSafetyMarginMs: 3_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Stale')
    await spendOneStrengthPoint(seated.client.adapter!, 4)
    await control.controlHub!.saveAllPlayersOnNode(seated.room.gameId)
    await waitUntil(() => node1!.getBookkeepingSnapshot().saveSeqCounters === 1, 5_000, 10, 'saveSeq counter exists')
    await waitUntil(() => node1!.getBookkeepingSnapshot().pendingSaves === 0, 5_000, 10, 'pre-fault saves drained')

    const reclaimed = await control.storage.locks.forceReclaimExpiredOrNodeLocks!({
      nodeId: 'gs-01',
      ignoreLeaseExpiry: true,
      nowMs: Date.now(),
    })
    expect(reclaimed).toHaveLength(1)
    await spendOneStrengthPoint(seated.client.adapter!, 3)
    const savesBefore = rpc.frames.filter((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'save_char')).length
    void control.controlHub!.saveAllPlayersOnNode(seated.room.gameId).catch(() => {})
    await waitUntil(() => gameCloseRecord(boot, seated.client, 4010) !== undefined, 6_000, 10, 'client fenced 4010')
    expect(gameCloseRecord(boot, seated.client, 4010)!.reason).toBe('STALE_EPOCH')
    await expectNodeBookkeepingEmpty(node1!, '7e')
    await awaitNodeHeartbeats(rpc, 3)
    const savesSince = rpc.frames.filter((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'save_char')).length - savesBefore
    expect(savesSince, 'only the rejected save itself; nothing after the fence').toBe(1)
    expect(rpc.frames.some((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'client_left_unlock'))).toBe(false)
    expect(node1!.activeGameCount).toBe(1)
    // Storage still holds the last accepted save (strength 11), not the fenced one (12).
    expect(
      readD2sSave113c((await control.storage.characters.get(seated.charName))!.d2sBytes, TABLES).attributes
        .strength,
    ).toBe(11)
  }, 40_000)

  it('7f. B07: a worker crash leaves no lease or saveSeq bookkeeping and sends no save_char', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 2_400,
      leaseRenewIntervalMs: 300,
      leaseSafetyMarginMs: 500,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 8_000,
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Crash')
    await spendOneStrengthPoint(seated.client.adapter!, 4)
    await control.controlHub!.saveAllPlayersOnNode(seated.room.gameId)
    await waitUntil(() => node1!.getBookkeepingSnapshot().saveSeqCounters === 1, 5_000, 10, 'saveSeq counter exists')
    await waitUntil(() => node1!.getBookkeepingSnapshot().pendingSaves === 0, 5_000, 10, 'pre-fault saves drained')

    const crashedAt = Date.now()
    await node1!.forceCrashWorkerForTest(node1!.getScheduler()!.getWorkerStats()[0]!.workerId, 42)
    await waitUntil(
      () => rpc.frames.filter((f) => f.dir === 'n2c' && isNodeEvent(f.msg, 'worker_crash')).length === 1,
      6_000,
      10,
      'worker_crash event',
    )
    await waitUntil(() => gameCloseRecord(boot, seated.client, 1011) !== undefined, 6_000, 10, 'client closed 1011')
    await expectNodeBookkeepingEmpty(node1!, '7f')
    await awaitNodeHeartbeats(rpc, 2)
    expect(
      rpc.frames.filter((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'save_char') && f.at >= crashedAt),
    ).toEqual([])
    expect(node1!.activeGameCount).toBe(0)
  }, 40_000)

  it('7g. B07: a save sitting in retry backoff when its client is fenced is abandoned, never re-sent', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 2_400,
      leaseRenewIntervalMs: 300,
      leaseSafetyMarginMs: 500,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 8_000,
      node1ConfigExtra: { saveRetryDelaysMs: [600, 600, 600, 600] },
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Backoff')

    // Every save_char answer becomes a transient STORAGE_ERROR, so the save sleeps in backoff.
    let failSaves = true
    let failedAnswers = 0
    rpc.setControlToNodeHook((msg, requestMethod) => {
      if (failSaves && msg.type === 'node_rpc_res' && requestMethod === 'save_char') {
        failedAnswers++
        return {
          type: 'node_rpc_res',
          reqId: msg.reqId,
          ok: true,
          result: { ok: false, code: 'STORAGE_ERROR', message: 'injected transient failure' },
        }
      }
      return 'forward'
    })
    await spendOneStrengthPoint(seated.client.adapter!, 4)
    void control.controlHub!.saveAllPlayersOnNode(seated.room.gameId).catch(() => {})
    await waitUntil(() => failedAnswers >= 1, 5_000, 10, 'first save_char attempt failed transiently')
    expect(node1!.getBookkeepingSnapshot().pendingSaves).toBeGreaterThanOrEqual(1)

    // Fence through the renew path while the save sleeps in backoff.
    await control.storage.locks.forceReclaimExpiredOrNodeLocks!({
      nodeId: 'gs-01',
      ignoreLeaseExpiry: true,
      nowMs: Date.now(),
    })
    await waitUntil(() => gameCloseRecord(boot, seated.client, 4010) !== undefined, 6_000, 10, 'client fenced 4010')
    const fencedAt = gameCloseRecord(boot, seated.client, 4010)!.at
    failSaves = false
    await waitUntil(() => node1!.getBookkeepingSnapshot().pendingSaves === 0, 6_000, 10, 'abandoned save left the queue')
    await expectNodeBookkeepingEmpty(node1!, '7g')
    await awaitNodeHeartbeats(rpc, 3)
    expect(
      rpc.frames.filter((f) => f.dir === 'n2c' && isNodeRpcReq(f.msg, 'save_char') && f.at > fencedAt + 5),
    ).toEqual([])
  }, 40_000)

  /** Control Plane A (`enableBattleNetEvents: false`) with `gs-01` behind the relay, plus Control Plane B (`true`). */
  async function bootTwoControlPlanes(opts?: {
    readonly node1ConfigExtra?: Partial<Parameters<typeof startGameNode>[0]> | undefined
  }) {
    const a = await bootCluster({
      useRpcProxyForNode1: true,
      enableBattleNetEvents: false,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
      node1ClusterExtra: { reconnectBaseDelayMs: 50, reconnectMaxDelayMs: 100 },
      ...(opts?.node1ConfigExtra !== undefined ? { node1ConfigExtra: opts.node1ConfigExtra } : {}),
    })
    const b = await bootCluster({
      skipNodes: true,
      enableBattleNetEvents: true,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
    })
    await waitUntil(() => a.node1!.getScheduler() !== null, 5_000, 10, 'first scheduler ready')
    b.proxy.setNodeTarget('gs-01', a.node1!.url)
    await registerAndSelectChar(b.proxy.url, b.control, 'SchedAcctB', 'SchedHeroB')
    const token = await loginApiSession(b.proxy.url, 'SchedAcctB', USER_PASS)
    const retarget = async (): Promise<void> => {
      a.node1RpcProxy!.setTarget(b.controlHubUrl)
      a.node1RpcProxy!.dropLink()
      await waitUntil(
        () => b.control.listClusterNodes().some((n) => n.nodeId === 'gs-01' && n.state === 'online'),
        8_000,
        5,
        'gs-01 registered with Control Plane B',
      )
    }
    return { a, b, node: a.node1!, rpc: a.node1RpcProxy!, token, retarget }
  }

  it('7h. B10: create_game issued while the old scheduler is still shutting down is served by the new, started scheduler', async () => {
    const { b, node, rpc, token, retarget } = await bootTwoControlPlanes()
    const oldScheduler = node.getScheduler()!

    let signalShutdownStarted!: () => void
    const shutdownStarted = new Promise<void>((res) => {
      signalShutdownStarted = res
    })
    let releaseShutdown!: () => void
    const shutdownGate = new Promise<void>((res) => {
      releaseShutdown = res
    })
    let oldShutdownDone = false
    const realShutdown = oldScheduler.shutdown.bind(oldScheduler)
    vi.spyOn(oldScheduler, 'shutdown').mockImplementation(async () => {
      signalShutdownStarted()
      await shutdownGate
      await realShutdown()
      oldShutdownDone = true
    })
    // The old scheduler must never be handed a game once the node has moved to the new settings.
    const oldCreateGame = vi.spyOn(oldScheduler, 'createGame')
    const createGameAnswers = (): number =>
      rpc.frames.filter((f) => {
        if (f.dir !== 'n2c' || f.msg.type !== 'rpc_res') return false
        const reqId = f.msg.reqId
        return rpc.frames.some(
          (q) => q.dir === 'c2n' && q.msg.type === 'rpc_req' && q.msg.method === 'create_game' && q.msg.reqId === reqId,
        )
      }).length

    await retarget()
    let roomPromise!: ReturnType<typeof createRoomViaApi>
    try {
      await shutdownStarted
      expect(oldShutdownDone).toBe(false)

      // Issue create_game inside the shutdown window and make sure it has reached the node.
      roomPromise = createRoomViaApi(b.proxy.url, token, {
        name: 'SchedRoom',
        charName: 'SchedHeroB',
        region: 'cn-sh',
      })
      roomPromise.catch(() => {})
      await waitUntil(
        () => rpc.frames.some((f) => f.dir === 'c2n' && f.msg.type === 'rpc_req' && f.msg.method === 'create_game'),
        6_000,
        5,
        'create_game relayed to gs-01',
      )
      await awaitNodeHeartbeats(rpc, 2)
      // Not served (by any scheduler) while the old one is still shutting down.
      expect(createGameAnswers()).toBe(0)
      expect(oldCreateGame).not.toHaveBeenCalled()
      expect(node.activeGameCount).toBe(0)
    } finally {
      releaseShutdown()
    }
    const room = await roomPromise
    expect(oldShutdownDone).toBe(true)
    expect(createGameAnswers()).toBe(1)
    expect(oldCreateGame).not.toHaveBeenCalled()
    const nextScheduler = node.getScheduler()
    expect(nextScheduler).not.toBeNull()
    expect(nextScheduler).not.toBe(oldScheduler)
    expect(nextScheduler!.getWorkerIdForGame(room.gameId)).not.toBeUndefined()
    expect(oldScheduler.getWorkerIdForGame(room.gameId)).toBeUndefined()
    expect(node.activeGameCount).toBe(1)

    // End to end: the room on the new (started) scheduler is actually playable.
    const player = createClusterSniffedClient(b.proxy.url)
    clients.push(player)
    await player.flow.login('SchedAcctB', USER_PASS)
    await player.flow.enterRealm()
    await player.flow.selectCharacter('SchedHeroB')
    player.adapter = await player.flow.joinGame('SchedRoom')
    await waitUntil(
      async () => (await b.control.storage.locks.getCharLock('SchedHeroB'))?.state === 'ingame',
      6_000,
      20,
      'joined the room served by the new scheduler',
    )
    player.flow.leaveToLobby()
    await waitUntil(
      async () => (await b.control.storage.locks.getCharLock('SchedHeroB')) === null,
      6_000,
      20,
      'left the room served by the new scheduler',
    )
  }, 40_000)

  it('7i. B10: a rejected scheduler start() is not cached; next create_game starts a fresh scheduler', async () => {
    const logs: RealmLogEntry[] = []
    const { b, node, token, retarget } = await bootTwoControlPlanes({
      node1ConfigExtra: {
        allowTestFaultInjection: true,
        logLevel: 'info',
        logSink: (entry) => {
          logs.push(entry)
        },
      },
    })

    // Fault injection is strictly disabled unless allowTestFaultInjection is opted in,
    // and invalid delayMs / message inputs are rejected synchronously.
    const unprivilegedNode = await startGameNode({
      role: 'game-node',
      host: '127.0.0.1',
      port: 0,
      tls: false,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      maxWorkers: 1,
      logLevel: 'silent',
      cluster: {
        nodeId: 'gs-unpriv',
        region: 'cn-hk',
        controlUrl: b.controlHubUrl,
        secret: CLUSTER_SECRET,
      },
    })
    gameNodes.push(unprivilegedNode)
    try {
      expect(() => unprivilegedNode.failNextSchedulerStartForTest()).toThrow(/allowTestFaultInjection/)
    } finally {
      await unprivilegedNode.close()
    }
    expect(() => node.failNextSchedulerStartForTest({ delayMs: -1 })).toThrow(RangeError)
    expect(() => node.failNextSchedulerStartForTest({ delayMs: Number.NaN })).toThrow(RangeError)
    expect(() => node.failNextSchedulerStartForTest({ delayMs: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    )
    expect(() => node.failNextSchedulerStartForTest({ message: '   ' })).toThrow(RangeError)

    const oldScheduler = node.getScheduler()!
    const oldShutdown = vi.spyOn(oldScheduler, 'shutdown')
    node.failNextSchedulerStartForTest({ message: 'test: worker spawn failed' })

    await retarget()
    await waitUntil(
      () =>
        logs.some(
          (e) =>
            e.msg === 'Failed initializing WorkerScheduler on registration' &&
            (e as unknown as { error?: unknown }).error === 'test: worker spawn failed',
        ),
      6_000,
      10,
      'scheduler start failure logged on registration',
    )
    expect(node.getScheduler()).toBeNull()
    expect(oldShutdown).toHaveBeenCalledTimes(1)
    expect((oldScheduler as unknown as { shuttingDown: boolean }).shuttingDown).toBe(true)

    const room = await createRoomViaApi(b.proxy.url, token, {
      name: 'RetryRoom',
      charName: 'SchedHeroB',
      region: 'cn-sh',
    })
    expect(b.control.controlHub!.getNodeIdForGame(room.gameId)).toBe('gs-01')
    const nextScheduler = node.getScheduler()
    expect(nextScheduler).not.toBeNull()
    expect(nextScheduler).not.toBe(oldScheduler)
    expect(nextScheduler!.getWorkerIdForGame(room.gameId)).not.toBeUndefined()
    expect(oldScheduler.getWorkerIdForGame(room.gameId)).toBeUndefined()
    expect(node.activeGameCount).toBe(1)
  }, 40_000)

  it('7j. B10: create_game waiting on a scheduler start() that rejects fails cleanly with 5xx, and the next succeeds', async () => {
    const logs: RealmLogEntry[] = []
    const { b, node, rpc, token, retarget } = await bootTwoControlPlanes({
      node1ConfigExtra: {
        allowTestFaultInjection: true,
        logLevel: 'info',
        logSink: (entry) => {
          logs.push(entry)
        },
      },
    })
    const oldScheduler = node.getScheduler()!
    const failureLogged = (): boolean =>
      logs.some(
        (e) =>
          e.msg === 'Failed initializing WorkerScheduler on registration' &&
          (e as unknown as { error?: unknown }).error === 'test: worker spawn failed late',
      )

    node.failNextSchedulerStartForTest({ delayMs: 1200, message: 'test: worker spawn failed late' })
    await retarget()
    await waitUntil(() => node.getScheduler() === null, 5_000, 5, 'scheduler sync in flight on B')
    expect(failureLogged()).toBe(false)

    const firstRes = await fetch(`${b.proxy.url}/api/v1/games`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'LateRoom1', charName: 'SchedHeroB', region: 'cn-sh' }),
    })
    expect(firstRes.status).toBeGreaterThanOrEqual(500)
    expect(firstRes.status).toBeLessThan(600)
    expect(
      rpc.frames.some(
        (f) => f.dir === 'c2n' && f.msg.type === 'rpc_req' && f.msg.method === 'create_game',
      ),
    ).toBe(true)
    await waitUntil(failureLogged, 5_000, 10, 'delayed scheduler start failure logged')
    expect(node.activeGameCount).toBe(0)
    expect(node.getScheduler()).toBeNull()

    const listRes = await fetch(`${b.proxy.url}/api/v1/games`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { ok: boolean; games: Array<{ name: string }> }
    expect(listJson.games).toEqual([])

    const room = await createRoomViaApi(b.proxy.url, token, {
      name: 'LateRoom2',
      charName: 'SchedHeroB',
      region: 'cn-sh',
    })
    expect(b.control.controlHub!.getNodeIdForGame(room.gameId)).toBe('gs-01')
    const nextScheduler = node.getScheduler()
    expect(nextScheduler).not.toBeNull()
    expect(nextScheduler).not.toBe(oldScheduler)
    expect(nextScheduler!.getWorkerIdForGame(room.gameId)).not.toBeUndefined()
    expect(node.activeGameCount).toBe(1)
  }, 40_000)

  // ─── 8. Fault Injection #5 (SPEC §4.4.1): abrupt Control Plane restart ─────

  it('8. FI-5 Control Plane SIGKILL with a live Game Node: boot reclaim bumps the epoch at once, the node fences with 4010, old-epoch saves are STALE_EPOCH and the player rejoins on either node with the last accepted save', async () => {
    const dir = makeTempRealmDir('d2web-cluster-fi5-')
    tempDirs.push(dir)
    const sqlitePath = join(dir, 'realm.sqlite')
    const leaseCfg = {
      leaseTtlMs: 30_000,
      leaseRenewIntervalMs: 500,
      leaseSafetyMarginMs: 1_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 2_000,
    }
    const controlInput = (ports?: { readonly port: number; readonly clusterPort: number }) => ({
      role: 'control' as const,
      storage: 'sqlite' as const,
      sqlitePath,
      dataDir: dir,
      host: '127.0.0.1',
      port: ports?.port ?? 0,
      tls: false as const,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline' as const,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error' as const,
      cluster: {
        host: '127.0.0.1',
        port: ports?.clusterPort ?? 0,
        tls: false as const,
        secret: CLUSTER_SECRET,
        ...leaseCfg,
      },
    })
    const withStoredDb = async <T>(fn: (storage: SqliteRealmStorage) => Promise<T>): Promise<T> => {
      const storage = new SqliteRealmStorage({ sqlitePath })
      try {
        return await fn(storage)
      } finally {
        storage.close()
      }
    }

    // Phase 0: seed the account and character, then stop that Control Plane gracefully.
    const seeder = await startRealmServer(controlInput())
    controlServers.push(seeder)
    await seeder.services.accounts.register({ username: 'RestartAcct', password: USER_PASS })
    await seeder.services.characters.createCharacter('RestartAcct', {
      name: 'RestartHero',
      classId: 1,
      expansion: true,
      hardcore: false,
      ladder: true,
    })
    await seedCharacterAttributes(seeder, 'RestartHero', { statpts: 5, strength: 10 })
    await seeder.close()

    // Phase 1: a real Control Plane process that will be SIGKILLed (no graceful drain possible).
    const controlProc = await spawnDriverProcess<ClusterControlPlaneReadyPayload>(
      [
        '--role=control',
        `--data-dir=${dir}`,
        `--sqlite-path=${sqlitePath}`,
        `--admin-token=${ADMIN_LEGACY_TOKEN}`,
        `--lease-ttl-ms=${leaseCfg.leaseTtlMs}`,
        `--lease-renew-interval-ms=${leaseCfg.leaseRenewIntervalMs}`,
        `--lease-safety-margin-ms=${leaseCfg.leaseSafetyMarginMs}`,
        `--heartbeat-interval-ms=${leaseCfg.heartbeatIntervalMs}`,
        `--heartbeat-timeout-ms=${leaseCfg.heartbeatTimeoutMs}`,
      ],
      CLUSTER_CONTROL_PLANE_READY_PREFIX,
    )
    childNodes.push(controlProc)

    const startNode = async (nodeId: string, region: string): Promise<GameNodeHandle> => {
      const node = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        maxWorkers: 1,
        maxGamesPerWorker: 8,
        logLevel: 'silent',
        cluster: {
          nodeId,
          region,
          controlUrl: controlProc.ready.clusterUrl,
          secret: CLUSTER_SECRET,
          reconnectBaseDelayMs: 100,
          reconnectMaxDelayMs: 300,
        },
      })
      gameNodes.push(node)
      expect(await node.waitForRegistered(10_000)).toBe(true)
      return node
    }
    const node1 = await startNode('gs-01', 'cn-sh')
    const node2 = await startNode('gs-02', 'cn-hk')
    const proxy = await startUnifiedProxy({
      controlUrl: controlProc.ready.url,
      initialNodes: { 'gs-01': node1.url, 'gs-02': node2.url },
    })
    unifiedProxies.push(proxy)

    const client = createClusterSniffedClient(proxy.url)
    clients.push(client)
    await client.flow.login('RestartAcct', USER_PASS)
    await client.flow.enterRealm()
    await client.flow.selectCharacter('RestartHero')
    const token = await loginApiSession(proxy.url, 'RestartAcct', USER_PASS)
    const room = await createRoomViaApi(proxy.url, token, {
      name: 'RestartRoom',
      charName: 'RestartHero',
      region: 'cn-sh',
    })
    client.adapter = await client.flow.joinGame('RestartRoom')
    await waitUntil(() => node1.activeClientCount === 1, 6_000, 10, 'player in game on gs-01')
    await spendOneStrengthPoint(client.adapter, 4)
    const forceSave = await fetch(
      `${controlProc.ready.adminUrl}/admin/api/rooms/${room.gameId}/controls/execute`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ controlId: 'ctrl_force_save' }),
      },
    )
    expect(forceSave.status).toBe(200)
    await waitUntil(
      () =>
        withStoredDb(async (s) => {
          const rec = await s.characters.get('RestartHero')
          return rec !== null && readD2sSave113c(rec.d2sBytes, TABLES).attributes.strength === 11
        }),
      8_000,
      50,
      'one save accepted by the Control Plane before the crash',
    )
    await waitUntil(() => node1.getBookkeepingSnapshot().pendingSaves === 0, 5_000, 10, 'node save queue idle')
    const beforeCrash = await withStoredDb(async (s) => ({
      lock: (await s.locks.getCharLock('RestartHero'))!,
      bytes: (await s.characters.get('RestartHero'))!.d2sBytes.slice(),
    }))
    expect(beforeCrash.lock.state).toBe('ingame')
    expect(beforeCrash.lock.nodeId).toBe('gs-01')
    const oldEpoch = beforeCrash.lock.fencingEpoch!
    // Progress made after the last accepted save is what a crash is allowed to lose.
    await spendOneStrengthPoint(client.adapter, 3)

    await controlProc.killHard()
    expect(node1.activeGameCount).toBe(1)
    // The killed process's listeners are released by the kernel once it is fully reaped.
    const portOpen = (port: number): Promise<boolean> =>
      new Promise<boolean>((resolvePort) => {
        const probe = netConnect(port, '127.0.0.1')
        probe.once('connect', () => {
          probe.destroy()
          resolvePort(true)
        })
        probe.once('error', () => {
          probe.destroy()
          resolvePort(false)
        })
      })
    await waitUntil(
      async () => !(await portOpen(controlProc.ready.port)) && !(await portOpen(controlProc.ready.clusterPort)),
      8_000,
      25,
      'killed Control Plane released its ports',
    )

    // Phase 2: a new Control Plane boot on the same SQLite file and the same ports.
    const control2 = await startRealmServer({
      ...controlInput({ port: controlProc.ready.port, clusterPort: controlProc.ready.clusterPort }),
      admin: { enabled: true, host: '127.0.0.1', port: 0, token: ADMIN_LEGACY_TOKEN },
    })
    controlServers.push(control2)
    const bootedAt = Date.now()
    expect(control2.bootId).not.toBe(controlProc.ready.bootId)
    // SPEC §4.4.1 item 1: reclaimed at boot regardless of lease_expires_at.
    expect(await control2.storage.locks.getCharLock('RestartHero')).toBeNull()
    expect((await control2.storage.characters.getMeta('RestartHero'))!.fencingEpoch!).toBeGreaterThan(oldEpoch)
    expect(bootedAt).toBeLessThan(beforeCrash.lock.leaseExpiresAt!)
    expect((await control2.storage.characters.get('RestartHero'))!.d2sBytes).toEqual(beforeCrash.bytes)

    // SPEC §4.4.1 item 2: the node sees a different clusterBootId and fences everything.
    const restartClose = (): { readonly reason: string; readonly at: number } | undefined =>
      [
        ...client.closeRecords.filter((r) => r.code === 4010),
        ...proxy.upstreamCloseRecords.filter((r) => r.path === '/ws/game/gs-01' && r.code === 4010),
      ].sort((x, y) => x.at - y.at)[0]
    await waitUntil(
      () => restartClose() !== undefined,
      10_000,
      10,
      `client closed 4010 after Control Plane restart (closes=${JSON.stringify(client.closeRecords)})`,
    )
    expect(restartClose()!.reason).toBe('Control Plane restarted')
    expect(restartClose()!.at).toBeLessThan(beforeCrash.lock.leaseExpiresAt!)
    client.flow.close()
    await waitUntil(() => node1.activeGameCount === 0, 6_000, 10, 'room ended on gs-01')
    await expectNodeBookkeepingEmpty(node1, 'FI-5')
    await waitUntil(
      () => {
        const snap = control2.listClusterNodes().find((n) => n.nodeId === 'gs-01')
        return snap !== undefined && snap.state === 'online' && snap.activeGames === 0 && snap.activeClients === 0
      },
      8_000,
      20,
      'gs-01 reports zero active games to the new Control Plane',
    )
    await waitUntil(
      () => control2.listClusterNodes().some((n) => n.nodeId === 'gs-02' && n.state === 'online'),
      8_000,
      20,
      'gs-02 re-registered',
    )
    expect(control2.listRooms()).toEqual([])

    // A save from the previous boot (old epoch, old token) is rejected and nothing is written.
    const staleBytes = writeD2sSave113c(
      {
        ...readD2sSave113c(beforeCrash.bytes, TABLES),
        attributes: { ...readD2sSave113c(beforeCrash.bytes, TABLES).attributes, strength: 99 },
      },
      TABLES,
    )
    const staleRes = await control2.gameManager.handleRemoteSaveChar('gs-01', {
      gameId: room.gameId,
      clientId: 1,
      charName: 'RestartHero',
      accountName: 'RestartAcct',
      lockToken: beforeCrash.lock.lockToken,
      fencingEpoch: oldEpoch,
      saveSeq: 99,
      reason: 'periodic',
      d2sBase64: Buffer.from(staleBytes).toString('base64'),
    })
    expect(staleRes).toMatchObject({ ok: false, code: 'STALE_EPOCH' })
    expect((await control2.storage.characters.get('RestartHero'))!.d2sBytes).toEqual(beforeCrash.bytes)

    // The player rejoins on gs-01 and then on gs-02; both load the last accepted save
    // (strength 11, 4 unspent points) - the post-save point spent before the crash is gone.
    const rejoin = createClusterSniffedClient(proxy.url)
    clients.push(rejoin)
    await rejoin.flow.login('RestartAcct', USER_PASS)
    await rejoin.flow.enterRealm()
    await rejoin.flow.selectCharacter('RestartHero')
    const token2 = await loginApiSession(proxy.url, 'RestartAcct', USER_PASS)
    const roomA = await createRoomViaApi(proxy.url, token2, {
      name: 'AfterRestartA',
      charName: 'RestartHero',
      region: 'cn-sh',
    })
    expect(control2.controlHub!.getNodeIdForGame(roomA.gameId)).toBe('gs-01')
    rejoin.adapter = await rejoin.flow.joinGame('AfterRestartA')
    await spendOneStrengthPoint(rejoin.adapter, 3)
    rejoin.flow.leaveToLobby()
    await waitUntil(
      async () => (await control2.storage.locks.getCharLock('RestartHero')) === null,
      6_000,
      20,
      'left gs-01 after restart',
    )
    const roomB = await createRoomViaApi(proxy.url, token2, {
      name: 'AfterRestartB',
      charName: 'RestartHero',
      region: 'cn-hk',
    })
    expect(control2.controlHub!.getNodeIdForGame(roomB.gameId)).toBe('gs-02')
    rejoin.adapter = await rejoin.flow.joinGame('AfterRestartB')
    await spendOneStrengthPoint(rejoin.adapter, 2)
    rejoin.flow.leaveToLobby()
    await waitUntil(
      async () => (await control2.storage.locks.getCharLock('RestartHero')) === null,
      6_000,
      20,
      'left gs-02 after restart',
    )
    const finalSave = readD2sSave113c((await control2.storage.characters.get('RestartHero'))!.d2sBytes, TABLES)
    expect(finalSave.attributes.strength).toBe(13)
    expect(finalSave.attributes.statpts).toBe(2)
  }, 90_000)

  // ─── 9. B21: remaining Game Node coverage items ────────────────────────────

  it('9a. B21: Game Node /healthz is 200 while registered and 503 while disconnected, and a disallowed Origin is refused with 403', async () => {
    const allowedOrigin = 'https://play.example.com'
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
      node1ConfigExtra: { corsAllowedOrigins: [allowedOrigin] },
      node1ClusterExtra: { reconnectBaseDelayMs: 50, reconnectMaxDelayMs: 100 },
    })
    const node1 = boot.node1!
    const rpc = boot.node1RpcProxy!

    for (const path of ['/healthz', '/api/v1/health']) {
      const healthy = await fetch(`${node1.url}${path}`)
      expect(healthy.status).toBe(200)
      expect(await healthy.json()).toMatchObject({ ok: true, status: 'ok', role: 'game-node', nodeId: 'gs-01', connected: true })
    }

    rpc.setPartitioned(true)
    await waitUntil(() => !node1.isConnected, 5_000, 5, 'gs-01 lost its control link')
    const down = await fetch(`${node1.url}/healthz`)
    expect(down.status).toBe(503)
    expect(await down.json()).toMatchObject({ ok: false, status: 'disconnected', connected: false })

    rpc.setPartitioned(false)
    await waitUntil(() => node1.isConnected, 8_000, 10, 'gs-01 reconnected')
    expect((await fetch(`${node1.url}/healthz`)).status).toBe(200)

    const upgradeStatus = (origin: string | null): Promise<number> =>
      new Promise<number>((resolveStatus) => {
        const ws = new WebSocket(
          `${node1.wsBaseUrl}/ws/game/gs-01`,
          origin !== null ? { headers: { Origin: origin } } : undefined,
        )
        openRawSockets.push(ws)
        ws.on('error', () => {})
        ws.once('unexpected-response', (_req, res) => resolveStatus(res.statusCode ?? 0))
        ws.once('open', () => resolveStatus(101))
      })
    expect(await upgradeStatus('https://evil.example.com')).toBe(403)
    expect(await upgradeStatus(`${allowedOrigin}.evil.example.com`)).toBe(403)
    expect(await upgradeStatus(allowedOrigin)).toBe(101)
    expect(await upgradeStatus(null)).toBe(101)
  }, 30_000)

  it.each([
    { behaviour: 'forged-mac' as const, error: /serverMac/, closeCode: CLUSTER_CLOSE_AUTH_FAILED },
    { behaviour: 'bad-nonce' as const, error: /auth_challenge/, closeCode: CLUSTER_CLOSE_AUTH_FAILED },
    { behaviour: 'duplicate-challenge' as const, error: /Duplicate auth_challenge/, closeCode: CLUSTER_CLOSE_PROTOCOL_ERROR },
  ])('9b. B21 / B20: a Game Node refuses a Control Plane handshake with $behaviour and never counts as registered', async (c) => {
    type HubBehaviour = 'forged-mac' | 'bad-nonce' | 'duplicate-challenge' | 'valid'
    const startFakeHub = async (behaviour: HubBehaviour) => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
      await new Promise<void>((res) => wss.once('listening', () => res()))
      const registers: Array<Record<string, unknown>> = []
      const closes: number[] = []
      wss.on('connection', (ws) => {
        const nonce = behaviour === 'bad-nonce' ? 'not-a-hex-nonce' : 'ab'.repeat(32)
        const challenge = JSON.stringify({
          type: 'auth_challenge',
          protocolVersion: CLUSTER_PROTOCOL_VERSION,
          nonce,
          serverTimeMs: Date.now(),
        })
        ws.send(challenge)
        if (behaviour === 'duplicate-challenge') ws.send(challenge)
        ws.on('close', (code: number) => closes.push(code))
        ws.on('message', (data: RawData) => {
          const msg = JSON.parse(Buffer.from(rawDataToUint8(data)).toString('utf8')) as Record<string, unknown>
          if (msg.type !== 'node_register') return
          registers.push(msg)
          const clusterBootId = 'fake-control-boot-1'
          ws.send(
            JSON.stringify({
              type: 'register_ok',
              clusterBootId,
              nodeId: msg.nodeId,
              expectedDrlgHash: msg.drlgHash,
              heartbeatIntervalMs: 1_000,
              leaseTtlMs: 30_000,
              leaseRenewIntervalMs: 10_000,
              leaseSafetyMarginMs: 5_000,
              enableBattleNetEvents: false,
              ladderSeasonStart: { lo: 0, hi: 0 },
              serverMac:
                behaviour === 'forged-mac'
                  ? computeServerAckMac('some-other-cluster-secret-000', {
                      nonce,
                      nodeId: msg.nodeId as string,
                      clusterBootId,
                    })
                  : computeServerAckMac(CLUSTER_SECRET, { nonce, nodeId: msg.nodeId as string, clusterBootId }),
            }),
          )
        })
      })
      const port = (wss.address() as AddressInfo).port
      return {
        url: `ws://127.0.0.1:${port}`,
        registers,
        closes,
        close: async (): Promise<void> => {
          for (const c of wss.clients) c.terminate()
          await new Promise<void>((res) => wss.close(() => res()))
        },
      }
    }
    const startNodeAgainst = async (url: string): Promise<GameNodeHandle> => {
      const node = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        maxWorkers: 1,
        logLevel: 'silent',
        cluster: {
          nodeId: 'gs-mac',
          region: 'cn-sh',
          controlUrl: url,
          secret: CLUSTER_SECRET,
          reconnectBaseDelayMs: 50,
          reconnectMaxDelayMs: 100,
        },
      })
      gameNodes.push(node)
      return node
    }

    {
      const hub = await startFakeHub(c.behaviour)
      try {
        const node = await startNodeAgainst(hub.url)
        await waitUntil(() => hub.closes.length >= 2, 8_000, 10, `${c.behaviour}: node closed the link and retried`)
        expect(node.isConnected, c.behaviour).toBe(false)
        expect(await node.waitForRegistered(50), c.behaviour).toBe(false)
        expect(node.lastRegisterError?.message ?? '', c.behaviour).toMatch(c.error)
        expect(hub.closes.every((code) => code === c.closeCode), `${c.behaviour}: closes=${hub.closes.join(',')}`).toBe(true)
        // A node never answers a challenge it considers malformed, and always answers a good one.
        if (c.behaviour === 'bad-nonce') expect(hub.registers).toEqual([])
        if (c.behaviour === 'forged-mac') expect(hub.registers.length).toBeGreaterThan(0)
        expect((await fetch(`${node.url}/healthz`)).status).toBe(503)
        await node.close()
      } finally {
        await hub.close()
      }
    }

    // Positive control: the same scripted hub with a correct serverMac is accepted.
    const goodHub = await startFakeHub('valid')
    try {
      const node = await startNodeAgainst(goodHub.url)
      expect(await node.waitForRegistered(8_000)).toBe(true)
      expect(node.lastRegisterError).toBeNull()
      await node.close()
    } finally {
      await goodHub.close()
    }
  }, 40_000)

  it('9c. B21: a save that exhausts its retries is dumped to pendingSaveDumpDir as a 0600 file inside a 0700 directory', async () => {
    const dumpRoot = makeTempRealmDir('d2web-cluster-dump-')
    tempDirs.push(dumpRoot)
    const dumpDir = join(dumpRoot, 'pending-saves')
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 30_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
      node1ConfigExtra: { saveRetryDelaysMs: [10, 10] },
      node1ClusterExtra: { pendingSaveDumpDir: dumpDir },
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'Dump')
    let failedAnswers = 0
    rpc.setControlToNodeHook((msg, requestMethod) => {
      if (msg.type === 'node_rpc_res' && requestMethod === 'save_char') {
        failedAnswers++
        return {
          type: 'node_rpc_res',
          reqId: msg.reqId,
          ok: true,
          result: { ok: false, code: 'STORAGE_ERROR', message: 'injected persistent failure' },
        }
      }
      return 'forward'
    })
    await spendOneStrengthPoint(seated.client.adapter!, 4)
    void control.controlHub!.saveAllPlayersOnNode(seated.room.gameId).catch(() => {})

    const dumpFiles = (): string[] => {
      try {
        return readdirSync(dumpDir).filter((f) => f.endsWith('.pending.d2s'))
      } catch {
        return []
      }
    }
    await waitUntil(() => dumpFiles().length >= 1, 8_000, 10, 'pending save dump written')
    expect(failedAnswers).toBeGreaterThanOrEqual(3)
    const umaskSensitiveModes = process.platform !== 'win32'
    if (umaskSensitiveModes) {
      expect(statSync(dumpDir).mode & 0o777).toBe(0o700)
    }
    const files = readdirSync(dumpDir)
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([])
    for (const file of dumpFiles()) {
      expect(file).toMatch(/\.e\d+\.s\d+\.pending\.d2s$/)
      if (umaskSensitiveModes) {
        expect(statSync(join(dumpDir, file)).mode & 0o777).toBe(0o600)
      }
      const dumped = readD2sSave113c(new Uint8Array(readFileSync(join(dumpDir, file))), TABLES)
      expect(dumped.attributes.strength).toBe(11)
    }
    // Nothing reached storage: the Control Plane never accepted that save.
    await waitUntil(() => node1!.getBookkeepingSnapshot().pendingSaves === 0, 5_000, 10, 'save queue drained after dump')
    rpc.setControlToNodeHook(null)
  }, 40_000)

  it('9d. B17: dumpPendingSaveDiagnostic refuses a symlinked dumpDir and leaves no stray .tmp files on exhausted save', async () => {
    const dumpRoot = makeTempRealmDir('d2web-cluster-dump-sym-')
    tempDirs.push(dumpRoot)
    const realDir = join(dumpRoot, 'real-pending-saves')
    mkdirSync(realDir, { mode: 0o700 })
    const symlinkDir = join(dumpRoot, 'symlink-pending-saves')
    symlinkSync(realDir, symlinkDir, 'dir')

    const logs: RealmLogEntry[] = []
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 30_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
      node1ConfigExtra: {
        saveRetryDelaysMs: [10, 10],
        logLevel: 'warn',
        logSink: (entry) => {
          logs.push(entry)
        },
      },
      node1ClusterExtra: { pendingSaveDumpDir: symlinkDir },
    })
    const { control, node1 } = boot
    const rpc = boot.node1RpcProxy!
    const seated = await seatOnNode1(boot, 'DumpSym')
    let failedAnswers = 0
    rpc.setControlToNodeHook((msg, requestMethod) => {
      if (msg.type === 'node_rpc_res' && requestMethod === 'save_char') {
        failedAnswers++
        return {
          type: 'node_rpc_res',
          reqId: msg.reqId,
          ok: true,
          result: { ok: false, code: 'STORAGE_ERROR', message: 'injected persistent failure' },
        }
      }
      return 'forward'
    })

    try {
      await spendOneStrengthPoint(seated.client.adapter!, 4)
      void control.controlHub!.saveAllPlayersOnNode(seated.room.gameId).catch(() => {})
      await waitUntil(
        () =>
          logs.some(
            (e) => e.msg === 'Refusing to write diagnostic pending save into symlink/non-directory',
          ),
        8_000,
        10,
        'symlink dumpDir refusal warning logged',
      )
      await waitUntil(
        () => node1!.getBookkeepingSnapshot().pendingSaves === 0,
        5_000,
        10,
        'save queue drained after symlink dump refusal',
      )
      expect(failedAnswers).toBeGreaterThanOrEqual(3)
      expect(readdirSync(realDir)).toEqual([])
      expect(readdirSync(dumpRoot).filter((f) => f.endsWith('.tmp'))).toEqual([])
    } finally {
      rpc.setControlToNodeHook(null)
    }
  }, 40_000)

  it('9e. B18: node.close() awaits in-flight client_cancel_join RPCs for pending-attach joins before resolving', async () => {
    const boot = await bootCluster({
      useRpcProxyForNode1: true,
      leaseTtlMs: 30_000,
      heartbeatIntervalMs: 250,
      heartbeatTimeoutMs: 30_000,
      node1ConfigExtra: { shutdownSaveTimeoutMs: 5_000 },
    })
    const { control, proxy, node1 } = boot
    const rpc = boot.node1RpcProxy!

    const client = await registerAndSelectChar(proxy.url, control, 'CancelAcct', 'CancelHero')
    const token = await loginApiSession(proxy.url, 'CancelAcct', USER_PASS)
    const room = await createRoomViaApi(proxy.url, token, {
      name: 'CancelJoinRoom',
      charName: 'CancelHero',
      region: 'cn-sh',
    })
    expect(control.controlHub!.getNodeIdForGame(room.gameId)).toBe('gs-01')

    // Pause right after acceptGameWsHello populates pendingAcceptByKey, before attachGameClient
    // consumes it, using an instance-level spy (no prototype mutation).
    let signalAttachEntered!: () => void
    const attachEntered = new Promise<void>((res) => {
      signalAttachEntered = res
    })
    let releaseAttach!: () => void
    const attachGate = new Promise<void>((res) => {
      releaseAttach = res
    })
    let signalAttachFinished!: () => void
    const attachFinished = new Promise<void>((res) => {
      signalAttachFinished = res
    })
    const wsBackend = (
      node1!.gameWs as unknown as {
        backend: { attachGameClient(accepted: unknown, sink: unknown): Promise<void> }
      }
    ).backend
    const realAttach = wsBackend.attachGameClient.bind(wsBackend)
    vi.spyOn(wsBackend, 'attachGameClient').mockImplementation(async (accepted, sink) => {
      signalAttachEntered()
      await attachGate
      try {
        return await realAttach(accepted, sink)
      } finally {
        signalAttachFinished()
      }
    })

    let signalCancelObserved!: () => void
    const cancelObserved = new Promise<void>((res) => {
      signalCancelObserved = res
    })
    let releaseCancel!: () => void
    const cancelGate = new Promise<void>((res) => {
      releaseCancel = res
    })
    let cancelCount = 0
    let attachStarted = false

    const joinPromise = client.flow.joinGame('CancelJoinRoom')
    joinPromise.catch(() => {})

    try {
      await attachEntered
      attachStarted = true
      expect(node1!.getBookkeepingSnapshot().pendingAccepts).toBe(1)
      expect(await control.storage.locks.getCharLock('CancelHero')).not.toBeNull()

      rpc.setNodeToControlHook((msg) => {
        if (isNodeRpcReq(msg, 'client_cancel_join')) {
          cancelCount++
          signalCancelObserved()
          return cancelGate
        }
        return 'forward'
      })

      let closeSettled = false
      const closePromise = node1!.close().then(() => {
        closeSettled = true
      })

      await cancelObserved
      expect(cancelCount).toBe(1)
      expect(node1!.getBookkeepingSnapshot().pendingAccepts).toBe(0)

      await new Promise<void>((res) => setTimeout(res, 150))
      expect(closeSettled).toBe(false)
      expect(await control.storage.locks.getCharLock('CancelHero')).not.toBeNull()

      releaseCancel()
      await closePromise
      expect(closeSettled).toBe(true)
      expect(await control.storage.locks.getCharLock('CancelHero')).toBeNull()
    } finally {
      releaseCancel()
      releaseAttach()
      rpc.setNodeToControlHook(null)
      if (attachStarted) {
        await Promise.race([
          attachFinished,
          new Promise<void>((res) => setTimeout(res, 2_000)),
        ])
      }
      await Promise.allSettled([joinPromise])
    }
  }, 40_000)

  // ─── 9f–9j. Run-3 Gate 2 repair regressions (real Game Node) ───────────────

  it('9f. R3F-M3: cancelBeforeAttach and handleWorkerGameClosed track client_cancel_join in inFlightUnlocks during node.close()', async () => {
    for (const trigger of ['cancelBeforeAttach', 'handleWorkerGameClosed'] as const) {
      const tag = trigger === 'cancelBeforeAttach' ? 'Cba' : 'Hwgc'
      const charName = `${tag}Hero`
      const roomName = `${tag}Room`
      const boot = await bootCluster({
        useRpcProxyForNode1: true,
        leaseTtlMs: 30_000,
        heartbeatIntervalMs: 250,
        heartbeatTimeoutMs: 30_000,
        node1ConfigExtra: { shutdownSaveTimeoutMs: 5_000 },
      })
      const { control, proxy, node1 } = boot
      const rpc = boot.node1RpcProxy!

      const client = await registerAndSelectChar(proxy.url, control, `${tag}Acct`, charName)
      const token = await loginApiSession(proxy.url, `${tag}Acct`, USER_PASS)
      const room = await createRoomViaApi(proxy.url, token, {
        name: roomName,
        charName,
        region: 'cn-sh',
      })
      expect(control.controlHub!.getNodeIdForGame(room.gameId)).toBe('gs-01')

      let signalAttachEntered!: () => void
      const attachEntered = new Promise<void>((res) => {
        signalAttachEntered = res
      })
      let releaseAttach!: () => void
      const attachGate = new Promise<void>((res) => {
        releaseAttach = res
      })
      let signalAttachFinished!: () => void
      const attachFinished = new Promise<void>((res) => {
        signalAttachFinished = res
      })
      let capturedAccepted: { cancelBeforeAttach(): Promise<void> } | null = null
      const wsBackend = (
        node1!.gameWs as unknown as {
          backend: { attachGameClient(accepted: unknown, sink: unknown): Promise<void> }
        }
      ).backend
      const realAttach = wsBackend.attachGameClient.bind(wsBackend)
      vi.spyOn(wsBackend, 'attachGameClient').mockImplementation(async (accepted, sink) => {
        capturedAccepted = accepted as { cancelBeforeAttach(): Promise<void> }
        signalAttachEntered()
        await attachGate
        try {
          return await realAttach(accepted, sink)
        } finally {
          signalAttachFinished()
        }
      })

      let signalCancelObserved!: () => void
      const cancelObserved = new Promise<void>((res) => {
        signalCancelObserved = res
      })
      let releaseCancel!: () => void
      const cancelGate = new Promise<void>((res) => {
        releaseCancel = res
      })
      let attachStarted = false
      const joinPromise = client.flow.joinGame(roomName)
      joinPromise.catch(() => {})

      try {
        await attachEntered
        attachStarted = true
        expect(node1!.getBookkeepingSnapshot().pendingAccepts, trigger).toBe(1)

        rpc.setNodeToControlHook((msg) => {
          if (isNodeRpcReq(msg, 'client_cancel_join')) {
            signalCancelObserved()
            return cancelGate
          }
          return 'forward'
        })

        let triggerPromise: Promise<unknown> = Promise.resolve()
        if (trigger === 'cancelBeforeAttach') {
          triggerPromise = capturedAccepted!.cancelBeforeAttach()
        } else {
          triggerPromise = node1!.getScheduler()!.endGame(room.gameId, 'admin_close')
        }
        await cancelObserved
        expect(node1!.getBookkeepingSnapshot().pendingAccepts, trigger).toBe(0)
        expect(node1!.getBookkeepingSnapshot().inFlightUnlocks, trigger).toBeGreaterThanOrEqual(1)

        let closeSettled = false
        const closePromise = node1!.close().then(() => {
          closeSettled = true
        })
        await new Promise<void>((res) => setTimeout(res, 150))
        expect(closeSettled, `${trigger}: close() must await in-flight client_cancel_join`).toBe(false)

        releaseCancel()
        await closePromise
        await triggerPromise
        expect(closeSettled, trigger).toBe(true)
        expect(node1!.getBookkeepingSnapshot().inFlightUnlocks, trigger).toBe(0)
        expect(await control.storage.locks.getCharLock(charName), trigger).toBeNull()
      } finally {
        releaseCancel()
        releaseAttach()
        rpc.setNodeToControlHook(null)
        if (attachStarted) {
          await Promise.race([
            attachFinished,
            new Promise<void>((res) => setTimeout(res, 2_000)),
          ])
        }
        await Promise.allSettled([joinPromise])
      }
    }
  }, 45_000)

  interface ScriptedControlPlane {
    readonly url: string
    readonly rpcs: Array<{ readonly method: string; readonly reqId: number; readonly params: Record<string, unknown> }>
    getRegCount(): number
    setBootId(next: string): void
    setEnableBattleNetEvents(next: boolean): void
    dropAll(): void
    sendRpc<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>
    close(): Promise<void>
  }

  async function startScriptedControlPlane(opts?: {
    readonly clusterBootId?: string | undefined
    readonly enableBattleNetEvents?: boolean | undefined
    readonly leaseTtlMs?: number | undefined
    readonly leaseRenewIntervalMs?: number | undefined
    readonly leaseSafetyMarginMs?: number | undefined
    readonly onRegistered?: ((ws: WebSocket, regCount: number, bootId: string) => void) | undefined
    readonly onNodeRpc?: (
      ws: WebSocket,
      method: string,
      reqId: number,
      params: Record<string, unknown>,
      regCount: number,
    ) => void | Promise<void>
  }): Promise<ScriptedControlPlane> {
    const httpServer = createHttpServer((_req, res) => {
      res.statusCode = 404
      res.end()
    })
    const wss = new WebSocketServer({ noServer: true })
    const sockets = new Set<WebSocket>()
    let activeWs: WebSocket | null = null
    let bootId = opts?.clusterBootId ?? 'cp-boot-1'
    let enableBnet = opts?.enableBattleNetEvents ?? false
    let regCount = 0
    let nextReqId = 1
    const rpcs: ScriptedControlPlane['rpcs'] = []
    const pending = new Map<
      number,
      {
        readonly ws: WebSocket
        readonly resolve: (v: unknown) => void
        readonly reject: (e: Error) => void
        readonly timer: ReturnType<typeof setTimeout>
      }
    >()

    const rejectPendingForWs = (ws: WebSocket | null, reason: string): void => {
      for (const [id, entry] of Array.from(pending.entries())) {
        if (ws !== null && entry.ws !== ws) continue
        clearTimeout(entry.timer)
        pending.delete(id)
        entry.reject(new Error(reason))
      }
    }

    httpServer.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        sockets.add(ws)
        openRawSockets.push(ws)
        const nonce = generateClusterNonce()
        ws.send(
          JSON.stringify({
            type: 'auth_challenge',
            protocolVersion: CLUSTER_PROTOCOL_VERSION,
            nonce,
            serverTimeMs: Date.now(),
          }),
        )
        let authed = false
        ws.on('message', (data) => {
          const msg = JSON.parse(Buffer.from(rawDataToUint8(data)).toString('utf8')) as Record<string, unknown>
          if (!authed && msg.type === 'node_register') {
            authed = true
            activeWs = ws
            regCount++
            const curBoot = bootId
            const serverMac = computeServerAckMac(CLUSTER_SECRET, {
              nonce,
              nodeId: msg.nodeId as string,
              clusterBootId: curBoot,
            })
            ws.send(
              JSON.stringify({
                type: 'register_ok',
                clusterBootId: curBoot,
                nodeId: msg.nodeId,
                expectedDrlgHash: msg.drlgHash,
                heartbeatIntervalMs: 5_000,
                leaseTtlMs: opts?.leaseTtlMs ?? 30_000,
                leaseRenewIntervalMs: opts?.leaseRenewIntervalMs ?? 10_000,
                leaseSafetyMarginMs: opts?.leaseSafetyMarginMs ?? 5_000,
                enableBattleNetEvents: enableBnet,
                ladderSeasonStart: { lo: 0, hi: 0 },
                serverMac,
              }),
            )
            opts?.onRegistered?.(ws, regCount, curBoot)
            return
          }
          if (msg.type === 'rpc_res') {
            const p = pending.get(msg.reqId as number)
            if (p !== undefined) {
              pending.delete(msg.reqId as number)
              clearTimeout(p.timer)
              if (msg.ok === true) p.resolve(msg.result)
              else p.reject(new Error(`${String(msg.code)}: ${String(msg.message)}`))
            }
            return
          }
          if (msg.type === 'node_rpc_req') {
            const method = msg.method as string
            const reqId = msg.reqId as number
            const params = (msg.params ?? {}) as Record<string, unknown>
            rpcs.push({ method, reqId, params })
            if (opts?.onNodeRpc !== undefined) {
              void opts.onNodeRpc(ws, method, reqId, params, regCount)
            }
          }
        })
        ws.on('close', () => {
          sockets.delete(ws)
          if (activeWs === ws) activeWs = null
          rejectPendingForWs(ws, 'scripted control socket closed')
        })
      })
    })

    await new Promise<void>((res, rej) => {
      httpServer.once('error', rej)
      httpServer.listen(0, '127.0.0.1', () => {
        httpServer.removeListener('error', rej)
        res()
      })
    })
    const port = (httpServer.address() as AddressInfo).port
    return {
      url: `ws://127.0.0.1:${port}`,
      rpcs,
      getRegCount: () => regCount,
      setBootId: (next) => {
        bootId = next
      },
      setEnableBattleNetEvents: (next) => {
        enableBnet = next
      },
      dropAll: () => {
        for (const ws of Array.from(sockets)) {
          try {
            ws.terminate()
          } catch {
            // ignore
          }
        }
      },
      sendRpc: <T = unknown>(method: string, params: Record<string, unknown>, timeoutMs = 5_000): Promise<T> =>
        new Promise<T>((resolveRpc, rejectRpc) => {
          const ws = activeWs
          if (ws === null || ws.readyState !== WebSocket.OPEN) {
            rejectRpc(new Error('no active scripted control ws'))
            return
          }
          const reqId = nextReqId++
          const timer = setTimeout(() => {
            pending.delete(reqId)
            rejectRpc(new Error(`rpc ${method} timed out`))
          }, timeoutMs)
          pending.set(reqId, {
            ws,
            resolve: (v) => resolveRpc(v as T),
            reject: rejectRpc,
            timer,
          })
          ws.send(JSON.stringify({ type: 'rpc_req', reqId, method, params }))
        }),
      close: async () => {
        rejectPendingForWs(null, 'scripted control closing')
        for (const ws of Array.from(sockets)) {
          try {
            ws.terminate()
          } catch {
            // ignore
          }
        }
        sockets.clear()
        await new Promise<void>((res) => wss.close(() => res()))
        await new Promise<void>((res) => httpServer.close(() => res()))
      },
    }
  }

  function makeCreateGameReq(gameId: number, name: string): Record<string, unknown> {
    return {
      gameId,
      gameToken: 0x2000 + gameId,
      name,
      password: '',
      description: '',
      difficulty: 0,
      maxPlayers: 8,
      expansion: true,
      hardcore: false,
      ladder: false,
      creatorAccount: 'alice',
      creatorChar: 'AliceHero',
      seed: 555 + gameId,
    }
  }

  async function createSampleD2sBytes(charName = 'AliceHero'): Promise<Uint8Array> {
    const dir = makeTempRealmDir('d2web-sample-d2s-')
    tempDirs.push(dir)
    const store = new SqliteRealmStorage({ sqlitePath: join(dir, 'sample.sqlite') })
    try {
      await store.init('boot-sample')
      const chars = new CharacterService({
        characters: store.characters,
        locks: store.locks,
        clock: { nowMs: () => 1_700_000_000_000 },
        random: { randomBytes: (n) => new Uint8Array(n).fill(7) },
        bootId: 'boot-sample',
        tables: TABLES,
      })
      const created = await chars.createCharacter('alice', { name: charName, classId: 0 })
      return new Uint8Array(created.d2sBytes)
    } finally {
      store.close()
    }
  }

  async function seatClientOnScriptedNode(
    node: GameNodeHandle,
    opts: { readonly gameId: number; readonly sessionId: string; readonly charName?: string },
  ): Promise<WebSocket> {
    const clientWs = new WebSocket(`${node.wsBaseUrl}${node.wsGamePath}`)
    openRawSockets.push(clientWs)
    await new Promise<void>((res, rej) => {
      clientWs.once('open', () => res())
      clientWs.once('error', rej)
    })
    clientWs.send(
      encodeRealmGameHelloC2s(uuidStringToBytes(opts.sessionId), {
        version: REALM_GAME_PROTOCOL_VERSION_113C,
        gameId: opts.gameId,
        gameToken: 0x2000 + opts.gameId,
        gameSessionId: opts.sessionId,
        charName: opts.charName ?? 'AliceHero',
        sessionToken: 'sess-scripted',
      }),
    )
    await waitUntil(() => node.activeClientCount >= 1, 5_000, 10, 'scripted client attached')
    return clientWs
  }

  it('9g. R3F-I2: create_game is bound to clusterBootId across scheduler sync & retirement awaits, and duplicate create_game keeps activeGameIds intact', async () => {
    const cp = await startScriptedControlPlane({
      clusterBootId: 'cp-boot-1',
      enableBattleNetEvents: false,
    })
    let releaseShutdown: () => void = () => {}
    let releaseEndGame: () => void = () => {}
    try {
      const node = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        maxWorkers: 1,
        logLevel: 'silent',
        cluster: {
          nodeId: 'gs-01',
          region: 'cn-sh',
          controlUrl: cp.url,
          secret: CLUSTER_SECRET,
          reconnectBaseDelayMs: 50,
          reconnectMaxDelayMs: 50,
        },
      })
      gameNodes.push(node)
      await waitUntil(() => cp.getRegCount() === 1 && node.getScheduler() !== null, 6_000, 10, 'boot-1 ready')

      const agent = (
        node.gameWs as unknown as {
          backend: { handleControlRpc(method: string, params: unknown): Promise<unknown> }
        }
      ).backend
      const realHandleRpc = agent.handleControlRpc.bind(agent)
      let onCreateGameEntered: (() => void) | null = null
      vi.spyOn(agent, 'handleControlRpc').mockImplementation((method, params) => {
        if (method === 'create_game') onCreateGameEntered?.()
        return realHandleRpc(method, params)
      })

      // Part 1: create_game(1) suspended on ensureSchedulerSynced() across cp-boot-1 -> cp-boot-2.
      const oldSched = node.getScheduler()!
      const realShutdown = oldSched.shutdown.bind(oldSched)
      let signalShutdownStarted!: () => void
      const shutdownStarted = new Promise<void>((res) => {
        signalShutdownStarted = res
      })
      const shutdownGate = new Promise<void>((res) => {
        releaseShutdown = res
      })
      vi.spyOn(oldSched, 'shutdown').mockImplementation(async () => {
        signalShutdownStarted()
        await shutdownGate
        await realShutdown()
      })

      cp.setEnableBattleNetEvents(true)
      cp.dropAll()
      await waitUntil(() => cp.getRegCount() === 2, 6_000, 10, 'boot-1 reconnected with new bnet flag')
      await shutdownStarted

      let signalCreate1!: () => void
      const create1Entered = new Promise<void>((res) => {
        signalCreate1 = res
      })
      onCreateGameEntered = signalCreate1
      const staleCreate1 = cp.sendRpc('create_game', makeCreateGameReq(1, 'boot1-stale'))
      staleCreate1.catch(() => {})
      await create1Entered
      await new Promise<void>((res) => setTimeout(res, 20))

      cp.setBootId('cp-boot-2')
      cp.dropAll()
      await waitUntil(() => cp.getRegCount() === 3, 6_000, 10, 'boot-2 registered')
      releaseShutdown()
      await Promise.allSettled([staleCreate1])
      await waitUntil(() => node.getScheduler() !== null, 6_000, 10, 'boot-2 scheduler ready')
      await new Promise<void>((res) => setTimeout(res, 50))
      expect(node.getBookkeepingSnapshot().activeGames).toBe(0)

      // boot-2's create_game(1) must succeed cleanly.
      await cp.sendRpc('create_game', makeCreateGameReq(1, 'boot2-real'))
      expect(node.getBookkeepingSnapshot().activeGames).toBe(1)

      // Part 2: duplicate create_game(1) fails GAME_ALREADY_EXISTS without deleting from activeGameIds.
      await expect(cp.sendRpc('create_game', makeCreateGameReq(1, 'boot2-dup'))).rejects.toThrow(
        /GAME_ALREADY_EXISTS/,
      )
      expect(node.getBookkeepingSnapshot().activeGames).toBe(1)
      expect(node.getScheduler()!.getWorkerIdForGame(1)).not.toBeUndefined()

      // Part 3: create_game(1) suspended on retirementPromise across cp-boot-3 -> cp-boot-4.
      const boot2Sched = node.getScheduler()!
      const realEndGame = boot2Sched.endGame.bind(boot2Sched)
      let signalEndStarted!: () => void
      const endStarted = new Promise<void>((res) => {
        signalEndStarted = res
      })
      const endGate = new Promise<void>((res) => {
        releaseEndGame = res
      })
      vi.spyOn(boot2Sched, 'endGame').mockImplementation(async (gid, reason) => {
        signalEndStarted()
        await endGate
        return await realEndGame(gid, reason)
      })

      cp.setBootId('cp-boot-3')
      cp.dropAll()
      await waitUntil(() => cp.getRegCount() === 4, 6_000, 10, 'boot-3 registered')
      await endStarted
      expect(node.getBookkeepingSnapshot().retiringGames).toBe(1)

      let signalCreate3!: () => void
      const create3Entered = new Promise<void>((res) => {
        signalCreate3 = res
      })
      onCreateGameEntered = signalCreate3
      const staleCreate3 = cp.sendRpc('create_game', makeCreateGameReq(1, 'boot3-stale'))
      staleCreate3.catch(() => {})
      await create3Entered
      await new Promise<void>((res) => setTimeout(res, 20))

      cp.setBootId('cp-boot-4')
      cp.dropAll()
      await waitUntil(() => cp.getRegCount() === 5, 6_000, 10, 'boot-4 registered')
      releaseEndGame()
      await Promise.allSettled([staleCreate3])
      await waitUntil(() => node.getBookkeepingSnapshot().retiringGames === 0, 6_000, 10, 'retirement finished')
      await new Promise<void>((res) => setTimeout(res, 50))
      expect(node.getBookkeepingSnapshot().activeGames).toBe(0)

      await cp.sendRpc('create_game', makeCreateGameReq(1, 'boot4-real'))
      expect(node.getBookkeepingSnapshot().activeGames).toBe(1)
    } finally {
      releaseShutdown()
      releaseEndGame()
      await cp.close()
    }
  }, 40_000)

  it('9h. R3F-I4: orphaned leaseMetaByChar for a disconnected client in retry backoff is cleared on CP reboot (activeGames 0 and 1)', async () => {
    const validD2s = await createSampleD2sBytes('AliceHero')
    for (const keepSecondGame of [false, true]) {
      const label = keepSecondGame ? 'activeGames=1' : 'activeGames=0'
      let boot1SaveSeen = false
      let boot2Saves = 0
      let boot2Unlocks = 0
      const cp = await startScriptedControlPlane({
        clusterBootId: 'cp-boot-1',
        onNodeRpc: (ws, method, reqId, _params, regCount) => {
          if (method === 'validate_join_hello') {
            ws.send(
              JSON.stringify({
                type: 'node_rpc_res',
                reqId,
                ok: true,
                result: {
                  gameId: 1,
                  clientId: 1,
                  charName: 'AliceHero',
                  accountName: 'alice',
                  charClass: 0,
                  gameToken: 0x2001,
                  playerData: 1,
                  lockToken: 'tok-orphan',
                  fencingEpoch: 1,
                  leaseExpiresAt: Date.now() + 30_000,
                  leaseTtlMs: 30_000,
                  playerInfoFileTime: { lo: 0, hi: 0 },
                  d2sBase64: Buffer.from(validD2s).toString('base64'),
                  paused: false,
                  sandbox: false,
                },
              }),
            )
          } else if (method === 'save_char') {
            if (regCount === 1) {
              boot1SaveSeen = true
              ws.send(
                JSON.stringify({
                  type: 'node_rpc_res',
                  reqId,
                  ok: true,
                  result: { ok: false, code: 'STORAGE_ERROR', message: 'transient' },
                }),
              )
            } else {
              boot2Saves++
              ws.send(
                JSON.stringify({
                  type: 'node_rpc_res',
                  reqId,
                  ok: true,
                  result: { ok: false, code: 'STALE_EPOCH', message: 'stale' },
                }),
              )
            }
          } else if (method === 'client_left_unlock') {
            if (regCount >= 2) boot2Unlocks++
            ws.send(JSON.stringify({ type: 'node_rpc_res', reqId, ok: true, result: { released: false } }))
          }
        },
      })
      let clientWs: WebSocket | null = null
      let node: GameNodeHandle | null = null
      try {
        node = await startGameNode({
          role: 'game-node',
          host: '127.0.0.1',
          port: 0,
          tls: false,
          drlgBundleDir: null,
          allowSyntheticWorldForTests: true,
          workerMode: 'inline',
          maxWorkers: 1,
          logLevel: 'silent',
          saveRetryDelaysMs: [300, 300, 300],
          cluster: {
            nodeId: 'gs-01',
            region: 'cn-sh',
            controlUrl: cp.url,
            secret: CLUSTER_SECRET,
            reconnectBaseDelayMs: 50,
            reconnectMaxDelayMs: 50,
          },
        })
        gameNodes.push(node)
        await waitUntil(() => cp.getRegCount() === 1 && node!.getScheduler() !== null, 6_000, 10, `${label}: boot-1`)
        await cp.sendRpc('create_game', makeCreateGameReq(1, 'g1'))
        if (keepSecondGame) {
          await cp.sendRpc('create_game', makeCreateGameReq(2, 'g2'))
        }
        clientWs = await seatClientOnScriptedNode(node, {
          gameId: 1,
          sessionId: '11111111-1111-4111-8111-111111111111',
        })

        const handlers = (
          node.getScheduler()! as unknown as {
            handlers: { onRealmCallback(wid: number, payload: unknown): void }
          }
        ).handlers
        handlers.onRealmCallback(0, {
          cb: 'save_char',
          gameId: 1,
          clientId: 1,
          charName: 'AliceHero',
          accountName: 'alice',
          reason: 'leave',
          d2sBytes: validD2s,
        })
        await waitUntil(() => boot1SaveSeen, 5_000, 5, `${label}: boot-1 save failed into backoff`)

        // Evict the client from clientsByKey while the save is still sleeping in backoff.
        void cp.sendRpc('end_game', { gameId: 1 }).catch(() => {})
        clientWs.terminate()
        const expectedActive = keepSecondGame ? 1 : 0
        await waitUntil(
          () => {
            const s = node!.getBookkeepingSnapshot()
            return s.clients === 0 && s.leaseMeta === 1 && s.pendingSaves >= 1 && s.activeGames === expectedActive
          },
          5_000,
          10,
          `${label}: orphaned leaseMeta state`,
        )

        cp.setBootId('cp-boot-2')
        cp.dropAll()
        await waitUntil(() => cp.getRegCount() === 2, 6_000, 10, `${label}: boot-2 registered`)
        await new Promise<void>((res) => setTimeout(res, 400))

        expect(boot2Saves, `${label}: stale save sent to boot-2`).toBe(0)
        expect(boot2Unlocks, `${label}: stale unlock sent to boot-2`).toBe(0)
        const snapEnd = node.getBookkeepingSnapshot()
        expect(snapEnd.leaseMeta, label).toBe(0)
        expect(snapEnd.saveSeqCounters, label).toBe(0)
        expect(snapEnd.pendingSaves, label).toBe(0)
        expect(snapEnd.activeGames, label).toBe(0)
        expect(snapEnd.clients, label).toBe(0)
      } finally {
        try {
          clientWs?.terminate()
        } catch {
          // ignore
        }
        if (node !== null) await node.close().catch(() => {})
        await cp.close()
      }
    }
  }, 40_000)

  it('9i. R3F-M1: RemoteSaveQueue preserves terminal save reasons (including admin_close and leave) when superseded by periodic', async () => {
    const validD2s = await createSampleD2sBytes('AliceHero')
    const received: Array<{ readonly seq: number; readonly reason: string }> = []
    let holdSeq = -1
    let onHoldArrived: (() => void) | null = null
    let releaseHold: (() => void) | null = null
    const cp = await startScriptedControlPlane({
      onNodeRpc: async (ws, method, reqId, params) => {
        if (method === 'validate_join_hello') {
          ws.send(
            JSON.stringify({
              type: 'node_rpc_res',
              reqId,
              ok: true,
              result: {
                gameId: 1,
                clientId: 1,
                charName: 'AliceHero',
                accountName: 'alice',
                charClass: 0,
                gameToken: 0x2001,
                playerData: 1,
                lockToken: 'tok-term',
                fencingEpoch: 1,
                leaseExpiresAt: Date.now() + 30_000,
                leaseTtlMs: 30_000,
                playerInfoFileTime: { lo: 0, hi: 0 },
                d2sBase64: Buffer.from(validD2s).toString('base64'),
                paused: false,
                sandbox: false,
              },
            }),
          )
        } else if (method === 'save_char') {
          const seq = params.saveSeq as number
          const reason = params.reason as string
          received.push({ seq, reason })
          if (seq === holdSeq) {
            const gate = new Promise<void>((res) => {
              releaseHold = res
            })
            onHoldArrived?.()
            await gate
            releaseHold = null
          }
          ws.send(JSON.stringify({ type: 'node_rpc_res', reqId, ok: true, result: { ok: true } }))
        } else if (method === 'client_left_unlock') {
          ws.send(JSON.stringify({ type: 'node_rpc_res', reqId, ok: true, result: { released: true } }))
        }
      },
    })
    let clientWs: WebSocket | null = null
    try {
      const node = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        maxWorkers: 1,
        logLevel: 'silent',
        cluster: { nodeId: 'gs-01', region: 'cn-sh', controlUrl: cp.url, secret: CLUSTER_SECRET },
      })
      gameNodes.push(node)
      await waitUntil(() => cp.getRegCount() === 1 && node.getScheduler() !== null, 6_000, 10, 'ready')
      await cp.sendRpc('create_game', makeCreateGameReq(1, 'rterm'))
      clientWs = await seatClientOnScriptedNode(node, {
        gameId: 1,
        sessionId: '22222222-2222-4222-8222-222222222222',
      })
      const handlers = (
        node.getScheduler()! as unknown as {
          handlers: { onRealmCallback(wid: number, payload: unknown): void }
        }
      ).handlers
      const emitSave = (reason: string): void => {
        handlers.onRealmCallback(0, {
          cb: 'save_char',
          gameId: 1,
          clientId: 1,
          charName: 'AliceHero',
          accountName: 'alice',
          reason,
          d2sBytes: validD2s,
        })
      }

      let baseSeq = 0
      for (const termReason of ['admin_close', 'leave', 'kick', 'shutdown', 'drain_close'] as const) {
        received.length = 0
        holdSeq = baseSeq + 1
        const arrived = new Promise<void>((res) => {
          onHoldArrived = res
        })
        emitSave('periodic')
        await arrived
        emitSave(termReason)
        emitSave('periodic')
        ;(releaseHold as (() => void) | null)?.()
        const targetSeq = baseSeq + 3
        await waitUntil(() => received.some((r) => r.seq === targetSeq), 5_000, 5, `${termReason} flushed`)
        expect(received, `${termReason} -> periodic`).toEqual([
          { seq: baseSeq + 1, reason: 'periodic' },
          { seq: targetSeq, reason: termReason },
        ])
        baseSeq += 3
      }
    } finally {
      ;(releaseHold as (() => void) | null)?.()
      try {
        clientWs?.terminate()
      } catch {
        // ignore
      }
      await cp.close()
    }
  }, 40_000)

  it('9j. R3F-M2: lease loss mid-save_char abandons immediately without sleeping retry backoff or logging retry', async () => {
    const validD2s = await createSampleD2sBytes('AliceHero')
    const logs: RealmLogEntry[] = []
    let failLease = false
    let signalSaveInFlight!: () => void
    const saveInFlight = new Promise<void>((res) => {
      signalSaveInFlight = res
    })
    let releaseSave!: () => void
    const saveGate = new Promise<void>((res) => {
      releaseSave = res
    })
    const cp = await startScriptedControlPlane({
      leaseTtlMs: 5_000,
      leaseRenewIntervalMs: 50,
      leaseSafetyMarginMs: 100,
      onNodeRpc: async (ws, method, reqId, params) => {
        if (method === 'validate_join_hello') {
          ws.send(
            JSON.stringify({
              type: 'node_rpc_res',
              reqId,
              ok: true,
              result: {
                gameId: 1,
                clientId: 1,
                charName: 'AliceHero',
                accountName: 'alice',
                charClass: 0,
                gameToken: 0x2001,
                playerData: 1,
                lockToken: 'tok-midrpc',
                fencingEpoch: 1,
                leaseExpiresAt: Date.now() + 5_000,
                leaseTtlMs: 5_000,
                playerInfoFileTime: { lo: 0, hi: 0 },
                d2sBase64: Buffer.from(validD2s).toString('base64'),
                paused: false,
                sandbox: false,
              },
            }),
          )
        } else if (method === 'save_char') {
          signalSaveInFlight()
          await saveGate
          ws.send(
            JSON.stringify({
              type: 'node_rpc_res',
              reqId,
              ok: true,
              result: { ok: false, code: 'STORAGE_ERROR', message: 'transient mid-rpc' },
            }),
          )
        } else if (method === 'renew_leases') {
          const leases = (params.leases as Array<{ charName: string }>) ?? []
          ws.send(
            JSON.stringify({
              type: 'node_rpc_res',
              reqId,
              ok: true,
              result: {
                results: leases.map((l) =>
                  failLease
                    ? { charName: l.charName, ok: false, code: 'LOCK_MISSING', message: 'lost' }
                    : { charName: l.charName, ok: true, leaseTtlMs: 5_000, leaseExpiresAt: Date.now() + 5_000 },
                ),
                serverTimeMs: Date.now(),
              },
            }),
          )
        }
      },
    })
    let clientWs: WebSocket | null = null
    try {
      const node = await startGameNode({
        role: 'game-node',
        host: '127.0.0.1',
        port: 0,
        tls: false,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        maxWorkers: 1,
        logLevel: 'warn',
        logSink: (entry) => {
          logs.push(entry)
        },
        saveRetryDelaysMs: [5_000],
        cluster: { nodeId: 'gs-01', region: 'cn-sh', controlUrl: cp.url, secret: CLUSTER_SECRET },
      })
      gameNodes.push(node)
      await waitUntil(() => cp.getRegCount() === 1 && node.getScheduler() !== null, 6_000, 10, 'ready')
      await cp.sendRpc('create_game', makeCreateGameReq(1, 'rmid'))
      clientWs = await seatClientOnScriptedNode(node, {
        gameId: 1,
        sessionId: '33333333-3333-4333-8333-333333333333',
      })

      const handlers = (
        node.getScheduler()! as unknown as {
          handlers: { onRealmCallback(wid: number, payload: unknown): void }
        }
      ).handlers
      handlers.onRealmCallback(0, {
        cb: 'save_char',
        gameId: 1,
        clientId: 1,
        charName: 'AliceHero',
        accountName: 'alice',
        reason: 'periodic',
        d2sBytes: validD2s,
      })
      await saveInFlight

      // Fence the client while save_char is still in flight.
      failLease = true
      await waitUntil(() => node.getBookkeepingSnapshot().leaseMeta === 0, 5_000, 10, 'lease cleared mid-rpc')

      const tRelease = Date.now()
      releaseSave()
      await waitUntil(() => node.getBookkeepingSnapshot().pendingSaves === 0, 5_000, 5, 'save abandoned')
      expect(Date.now() - tRelease).toBeLessThan(1_000)
      expect(
        logs.some((e) => e.level === 'warn' && e.msg === 'Abandoned remote save: lease no longer held'),
      ).toBe(true)
      expect(logs.some((e) => e.msg.includes('scheduling retry'))).toBe(false)
    } finally {
      releaseSave()
      try {
        clientWs?.terminate()
      } catch {
        // ignore
      }
      await cp.close()
    }
  }, 40_000)
})

// ═════════════════════════════════════════════════════════════════════════════
// Issue #2212 Gate 2 repair regressions — Control Plane protocol & race handling
// ═════════════════════════════════════════════════════════════════════════════
//
// These cases drive a real Control Plane (`startRealmServer({ role: 'control' })` on SQLite) with a
// scripted Game Node that speaks the cluster wire protocol over a raw WebSocket. That makes the
// orderings in the Gate 2 findings (frames that arrive late, twice, from the wrong node, or never)
// reproducible without timers: every step is sequenced on a wire frame or an RPC reply.

const FAKE_NODE_NO_REPLY = Symbol('fake-node-no-reply')

interface FakeNodeRpc {
  readonly reqId: number
  readonly method: string
  readonly params: Record<string, unknown>
}

type FakeNodeRpcHandler = (params: Record<string, unknown>, reqId: number) => unknown

interface FakeNodeRpcReply {
  readonly ok: boolean
  readonly result?: unknown
  readonly code?: string
  readonly message?: string
}

interface FakeClusterNode {
  readonly ws: WebSocket
  readonly nodeId: string
  readonly nodeBootId: string
  readonly registerOk: ClusterRegisterOkMessage
  /** Every Control Plane -> node RPC received so far, in arrival order. */
  readonly rpcs: FakeNodeRpc[]
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>
  /** Replaces the scripted reply for `method`; return `FAKE_NODE_NO_REPLY` to stall the RPC. */
  onRpc(method: string, handler: FakeNodeRpcHandler): void
  waitForRpc(method: string, timeoutMs?: number): Promise<FakeNodeRpc>
  /** Sends a node -> Control Plane RPC and resolves with the raw reply envelope. */
  callRaw(method: string, params: unknown): Promise<FakeNodeRpcReply>
  /** Same as `callRaw` but unwraps `result` and throws on an error reply. */
  call<T>(method: string, params: unknown): Promise<T>
  sendEvent(payload: Record<string, unknown>): void
  sendHeartbeat(overrides?: Record<string, unknown>): void
  /** Resolves once the Control Plane has processed every frame sent before this call. */
  barrier(): Promise<void>
  terminate(): void
}

function buildNodeRegisterFrame(
  nonce: string,
  opts: {
    readonly nodeId: string
    readonly nodeBootId: string
    readonly region?: string | undefined
    readonly maxGames?: number | undefined
    readonly secret?: string | undefined
    readonly drlgHash?: string | undefined
  },
): Record<string, unknown> {
  const region = opts.region ?? 'cn-sh'
  const drlgHash = opts.drlgHash ?? SYNTHETIC_DRLG_HASH
  const clientTimeMs = Date.now()
  return {
    type: 'node_register',
    protocolVersion: CLUSTER_PROTOCOL_VERSION,
    nodeId: opts.nodeId,
    nodeBootId: opts.nodeBootId,
    region,
    maxGames: opts.maxGames ?? 8,
    drlgHash,
    workerMode: 'inline',
    clientTimeMs,
    mac: computeNodeRegisterMac(opts.secret ?? CLUSTER_SECRET, {
      nonce,
      nodeId: opts.nodeId,
      nodeBootId: opts.nodeBootId,
      region,
      drlgHash,
      clientTimeMs,
    }),
  }
}

async function connectFakeClusterNode(
  hubUrl: string,
  opts: {
    readonly nodeId: string
    readonly nodeBootId: string
    readonly region?: string | undefined
    readonly maxGames?: number | undefined
  },
): Promise<FakeClusterNode> {
  const ws = new WebSocket(hubUrl)
  const rpcs: FakeNodeRpc[] = []
  const rpcWaiters: Array<() => void> = []
  const handlers = new Map<string, FakeNodeRpcHandler>([
    ['create_game', () => ({ workerId: 0, threadId: 1, hasFullDrlg: false })],
    ['end_game', () => ({ closed: true, drainedSaves: 0 })],
    ['kick_client', () => ({ kicked: true })],
    ['set_drain', (params) => ({ draining: params.enabled === true })],
  ])
  const pendingCalls = new Map<number, (reply: FakeNodeRpcReply) => void>()
  let nextReqId = 1
  let onHandshakeFrame: ((frame: Record<string, unknown>) => void) | null = null

  const closed = new Promise<{ readonly code: number; readonly reason: string }>((resolveClosed) => {
    ws.once('close', (code: number, reasonBuf: Buffer) => {
      for (const settle of pendingCalls.values()) {
        settle({ ok: false, code: 'FAKE_NODE_SOCKET_CLOSED', message: `socket closed (${code})` })
      }
      pendingCalls.clear()
      resolveClosed({ code, reason: reasonBuf.toString('utf8') })
    })
  })
  ws.on('error', () => {})

  ws.on('message', (data: RawData, isBinary: boolean) => {
    if (isBinary) return
    const frame = JSON.parse(Buffer.from(rawDataToUint8(data)).toString('utf8')) as Record<string, unknown>
    if (onHandshakeFrame !== null) {
      onHandshakeFrame(frame)
      return
    }
    if (frame.type === 'node_rpc_res') {
      const settle = pendingCalls.get(frame.reqId as number)
      if (settle !== undefined) {
        pendingCalls.delete(frame.reqId as number)
        settle(frame as unknown as FakeNodeRpcReply)
      }
      return
    }
    if (frame.type === 'rpc_req') {
      const rpc: FakeNodeRpc = {
        reqId: frame.reqId as number,
        method: frame.method as string,
        params: (frame.params ?? {}) as Record<string, unknown>,
      }
      rpcs.push(rpc)
      for (const wake of rpcWaiters.splice(0, rpcWaiters.length)) wake()
      const handler = handlers.get(rpc.method)
      const result = handler !== undefined ? handler(rpc.params, rpc.reqId) : {}
      if (result !== FAKE_NODE_NO_REPLY && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'rpc_res', reqId: rpc.reqId, ok: true, result }))
      }
    }
  })

  const registerOk = await new Promise<ClusterRegisterOkMessage>((resolveReg, rejectReg) => {
    const timer = setTimeout(() => rejectReg(new Error('fake node handshake timed out')), 5_000)
    ws.once('close', (code: number) => {
      clearTimeout(timer)
      rejectReg(new Error(`fake node socket closed during handshake (${code})`))
    })
    onHandshakeFrame = (frame) => {
      if (frame.type === 'auth_challenge') {
        ws.send(JSON.stringify(buildNodeRegisterFrame(frame.nonce as string, opts)))
      } else if (frame.type === 'register_ok') {
        clearTimeout(timer)
        onHandshakeFrame = null
        resolveReg(frame as unknown as ClusterRegisterOkMessage)
      } else {
        clearTimeout(timer)
        rejectReg(new Error(`fake node registration failed: ${JSON.stringify(frame)}`))
      }
    }
  })

  const callRaw = (method: string, params: unknown): Promise<FakeNodeRpcReply> =>
    new Promise<FakeNodeRpcReply>((resolveCall) => {
      const reqId = nextReqId++
      pendingCalls.set(reqId, resolveCall)
      ws.send(JSON.stringify({ type: 'node_rpc_req', reqId, method, params }))
    })

  const node: FakeClusterNode = {
    ws,
    nodeId: opts.nodeId,
    nodeBootId: opts.nodeBootId,
    registerOk,
    rpcs,
    closed,
    onRpc(method, handler) {
      handlers.set(method, handler)
    },
    async waitForRpc(method, timeoutMs = 5_000) {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const hit = rpcs.find((r) => r.method === method)
        if (hit !== undefined) return hit
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error(`fake node never received rpc_req ${method}`)
        await new Promise<void>((wake) => {
          const timer = setTimeout(wake, remaining)
          rpcWaiters.push(() => {
            clearTimeout(timer)
            wake()
          })
        })
      }
    },
    callRaw,
    async call<T>(method: string, params: unknown): Promise<T> {
      const reply = await callRaw(method, params)
      if (!reply.ok) {
        throw new Error(`${method} failed: ${String(reply.code)} ${String(reply.message)}`)
      }
      return reply.result as T
    },
    sendEvent(payload) {
      ws.send(JSON.stringify({ type: 'node_event', payload }))
    },
    sendHeartbeat(overrides) {
      node.sendEvent({
        event: 'heartbeat',
        activeGames: 0,
        activeClients: 0,
        draining: false,
        rssBytes: 1_000,
        heapUsedBytes: 500,
        tickAvgMs: 1,
        tickP95Ms: 1,
        tickP99Ms: 1,
        workers: [],
        retiredHistogram: createEmptyTickHistogram(),
        ...(overrides ?? {}),
      })
    },
    async barrier() {
      // Frames on one socket are handled in order, so an empty renewal answers only after every
      // earlier frame (including one-way events) has been dispatched.
      const reply = await callRaw('renew_leases', { leases: [] })
      if (!reply.ok) throw new Error(`fake node barrier failed: ${String(reply.code)}`)
    },
    terminate() {
      ws.terminate()
    },
  }
  return node
}

function d2sWithGold(d2sBytes: Uint8Array, gold: number): Uint8Array {
  const decoded = readD2sSave113c(d2sBytes, TABLES)
  return writeD2sSave113c({ ...decoded, attributes: { ...decoded.attributes, gold } }, TABLES)
}

describe('Issue #2212 Gate 2 repair regressions: Control Plane protocol & race handling (scripted Game Node)', () => {
  const tempDirs: string[] = []
  const controls: RealmServerHandle[] = []
  const fakeNodes: FakeClusterNode[] = []
  const rawSockets: WebSocket[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const n of fakeNodes.splice(0, fakeNodes.length)) n.terminate()
    for (const ws of rawSockets.splice(0, rawSockets.length)) {
      try {
        ws.terminate()
      } catch {
        // ignore
      }
    }
    for (const c of controls.splice(0, controls.length)) {
      await c.close().catch(() => {})
    }
    while (tempDirs.length > 0) removeTempRealmDir(tempDirs.pop()!)
  })

  async function bootControlOnly(
    clusterExtra?: Record<string, unknown>,
    configExtra?: Partial<Parameters<typeof startRealmServer>[0]>,
  ) {
    const dir = makeTempRealmDir('d2web-cluster-g2-')
    tempDirs.push(dir)
    const sqlitePath = join(dir, 'realm.sqlite')
    const control = await startRealmServer({
      role: 'control',
      storage: 'sqlite',
      sqlitePath,
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'silent',
      ...(configExtra ?? {}),
      cluster: {
        host: '127.0.0.1',
        port: 0,
        tls: false,
        secret: CLUSTER_SECRET,
        ...(clusterExtra ?? {}),
      },
    })
    controls.push(control)
    return { control, hubUrl: control.controlHub!.url, dir, sqlitePath }
  }

  async function fakeNode(
    hubUrl: string,
    nodeId: string,
    nodeBootId: string,
    region = 'cn-sh',
    maxGames = 8,
  ): Promise<FakeClusterNode> {
    const node = await connectFakeClusterNode(hubUrl, { nodeId, nodeBootId, region, maxGames })
    fakeNodes.push(node)
    return node
  }

  interface SeatedPlayer {
    readonly username: string
    readonly charName: string
    readonly sessionToken: string
    readonly gameId: number
    readonly accept: RemoteJoinAcceptPayload
    saveReq(saveSeq: number, gold: number): Record<string, unknown>
    leaseItem(): Record<string, unknown>
  }

  /** Creates account + character + room on `node` and completes the join handshake over the wire. */
  async function seatPlayer(
    control: RealmServerHandle,
    node: FakeClusterNode,
    opts: {
      readonly username: string
      readonly charName: string
      readonly room: string
      readonly region?: string | undefined
      readonly enter?: boolean | undefined
    },
  ): Promise<SeatedPlayer> {
    await control.services.accounts.register({ username: opts.username, password: USER_PASS })
    const sess = await control.services.accounts.login({ username: opts.username, password: USER_PASS })
    await control.services.characters.createCharacter(opts.username, {
      name: opts.charName,
      classId: 1,
      expansion: true,
      hardcore: false,
      ladder: false,
    })
    const game = await control.gameManager.createGame({
      accountName: opts.username,
      charName: opts.charName,
      name: opts.room,
      ...(opts.region !== undefined ? { preferredRegion: opts.region } : {}),
    })
    expect(control.controlHub!.getNodeIdForGame(game.gameId)).toBe(node.nodeId)
    const ticket = await control.gameManager.issueJoinTicket({
      accountName: opts.username,
      charName: opts.charName,
      gameName: opts.room,
    })
    const accept = await node.call<RemoteJoinAcceptPayload>('validate_join_hello', {
      hello: {
        version: REALM_GAME_PROTOCOL_VERSION_113C,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        gameSessionId: ticket.gameSessionId,
        charName: opts.charName,
        sessionToken: sess.sessionToken!,
      },
      clientIp: '127.0.0.1',
    })
    if (opts.enter !== false) {
      node.sendEvent({
        event: 'enter_game',
        workerId: 0,
        gameId: game.gameId,
        clientId: accept.clientId,
        accountName: opts.username,
        areaId: 1,
        info: { gameId: game.gameId, charName: opts.charName, charClass: 1, level: 1, status: 0x20 },
      })
      await waitUntil(
        async () => (await control.storage.locks.getCharLock(opts.charName))?.state === 'ingame',
        5_000,
        5,
        `${opts.charName} ingame lock`,
      )
    }
    const baseBytes = (await control.storage.characters.get(opts.charName))!.d2sBytes.slice()
    return {
      username: opts.username,
      charName: opts.charName,
      sessionToken: sess.sessionToken!,
      gameId: game.gameId,
      accept,
      saveReq: (saveSeq, gold) => ({
        gameId: game.gameId,
        clientId: accept.clientId,
        charName: opts.charName,
        accountName: opts.username,
        lockToken: accept.lockToken,
        fencingEpoch: accept.fencingEpoch,
        saveSeq,
        reason: 'periodic',
        d2sBase64: Buffer.from(d2sWithGold(baseBytes, gold)).toString('base64'),
      }),
      leaseItem: () => ({
        charName: opts.charName,
        lockToken: accept.lockToken,
        fencingEpoch: accept.fencingEpoch,
        gameId: game.gameId,
        clientId: accept.clientId,
      }),
    }
  }

  async function storedGold(control: RealmServerHandle, charName: string): Promise<number> {
    const rec = await control.storage.characters.get(charName)
    return readD2sSave113c(rec!.d2sBytes, TABLES).attributes.gold ?? 0
  }

  function gameClosedEvent(gameId: number): Record<string, unknown> {
    return {
      event: 'game_closed',
      workerId: 0,
      gameId,
      info: { gameId, gameTag: 0x44325850, totalEnter: 1, lifeSeconds: 1 },
    }
  }

  // ─── B01 / B13 ─────────────────────────────────────────────────────────────

  it('B01: with the node socket down but the node not yet offline, kickPlayer keeps the lock and forceCloseRoom rejects 503', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b01-1')
    const seated = await seatPlayer(control, node, { username: 'b01acct', charName: 'BOneHero', room: 'b01room' })
    const lockBefore = (await control.storage.locks.getCharLock('BOneHero'))!
    expect(lockBefore.state).toBe('ingame')

    // Drop the cluster socket abruptly. Heartbeat timeout is 15 s, so the node stays "online".
    node.terminate()
    await node.closed

    await control.kickPlayer('BOneHero', 'b01-kick')
    expect(control.listClusterNodes().find((n) => n.nodeId === 'gs-01')?.state).not.toBe('offline')
    const lockAfterKick = await control.storage.locks.getCharLock('BOneHero')
    expect(lockAfterKick, 'kickPlayer must not release the lock of an unreachable live node').not.toBeNull()
    expect(lockAfterKick!.state).toBe('ingame')
    expect(lockAfterKick!.lockToken).toBe(lockBefore.lockToken)
    expect(lockAfterKick!.fencingEpoch).toBe(lockBefore.fencingEpoch)
    expect(lockAfterKick!.leaseExpiresAt).toBe(lockBefore.leaseExpiresAt)

    // forceCloseRoom must fail loudly instead of reporting `closed: true` for a room it never closed.
    const outcome = await control.forceCloseRoom(seated.gameId, { reason: 'b01-close' }).then(
      (res) => ({ resolved: res as { closed?: boolean } }),
      (err: unknown) => ({ rejected: err }),
    )
    expect('rejected' in outcome, `forceCloseRoom resolved with ${JSON.stringify(outcome)}`).toBe(true)
    expect((outcome as { rejected: unknown }).rejected).toMatchObject({ httpStatus: 503 })
    expect(control.listClusterNodes().find((n) => n.nodeId === 'gs-01')?.state).not.toBe('offline')
    const lockAfterClose = await control.storage.locks.getCharLock('BOneHero')
    expect(lockAfterClose?.state).toBe('ingame')
    expect(lockAfterClose?.lockToken).toBe(lockBefore.lockToken)

    // The character stays fenced off from every other node while the lock is held.
    await expect(
      control.gameManager.issueJoinTicket({ accountName: 'b01acct', charName: 'BOneHero', gameName: 'b01room' }),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })
  })

  // ─── B02 (Control Plane half) / B21 same-boot reconnect ────────────────────

  it('B02: after a heartbeat-timeout reconnect with the same nodeBootId, renew_leases answers LOCK_MISSING and never extends the forgotten lease', async () => {
    const { control, hubUrl } = await bootControlOnly({
      heartbeatIntervalMs: 200,
      heartbeatTimeoutMs: 500,
      leaseTtlMs: 30_000,
    })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b02-same')
    const seated = await seatPlayer(control, node, { username: 'b02acct', charName: 'BTwoHero', room: 'b02room' })

    // Healthy renewal first: the lease is known and extended.
    const healthy = await node.call<RemoteRenewLeasesResponse>('renew_leases', { leases: [seated.leaseItem()] })
    expect(healthy.results).toEqual([expect.objectContaining({ charName: 'BTwoHero', ok: true })])
    const leaseBeforeOutage = (await control.storage.locks.getCharLock('BTwoHero'))!.leaseExpiresAt!

    // The scripted node sends no heartbeats, so the watchdog marks it offline and forgets its rooms.
    await waitUntil(
      () => control.listClusterNodes().some((n) => n.nodeId === 'gs-01' && n.state === 'offline'),
      5_000,
      10,
      'gs-01 marked offline by heartbeat watchdog',
    )
    expect(control.listRooms().some((r) => r.gameId === seated.gameId)).toBe(false)
    // The lease has not expired, so the lock itself must still be on disk (no early reclaim).
    expect((await control.storage.locks.getCharLock('BTwoHero'))?.lockToken).toBe(seated.accept.lockToken)

    // Same process reconnects (same nodeBootId): no reboot reclaim, but its rooms are gone.
    node.terminate()
    const back = await fakeNode(hubUrl, 'gs-01', 'boot-b02-same')
    expect(control.listClusterNodes().find((n) => n.nodeId === 'gs-01')?.state).toBe('online')
    const renewed = await back.call<RemoteRenewLeasesResponse>('renew_leases', { leases: [seated.leaseItem()] })
    expect(renewed.results).toEqual([{ charName: 'BTwoHero', ok: false, code: 'LOCK_MISSING' }])
    const lockAfter = await control.storage.locks.getCharLock('BTwoHero')
    if (lockAfter !== null) {
      expect(lockAfter.leaseExpiresAt, 'a ghost room must not keep its lease alive').toBe(leaseBeforeOutage)
    }
    expect(control.listRooms().some((r) => r.gameId === seated.gameId)).toBe(false)
  })

  it('B21: a second socket with the same nodeBootId replaces the first (4004) without a reboot reclaim', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const first = await fakeNode(hubUrl, 'gs-01', 'boot-b21-same')
    const seated = await seatPlayer(control, first, { username: 'b21acct', charName: 'BSameHero', room: 'b21room' })

    const second = await fakeNode(hubUrl, 'gs-01', 'boot-b21-same')
    expect((await first.closed).code).toBe(CLUSTER_CLOSE_REPLACED)
    await control.controlHub!.waitForLifecycleHandlers()
    await second.barrier()

    const snap = control.listClusterNodes().find((n) => n.nodeId === 'gs-01')
    expect(snap?.state).toBe('online')
    expect(snap?.nodeBootId).toBe('boot-b21-same')
    // Room, lock and lease survive: this was a link flap, not a process restart.
    expect(control.listRooms().some((r) => r.gameId === seated.gameId)).toBe(true)
    expect((await control.storage.locks.getCharLock('BSameHero'))?.lockToken).toBe(seated.accept.lockToken)
    const renewed = await second.call<RemoteRenewLeasesResponse>('renew_leases', { leases: [seated.leaseItem()] })
    expect(renewed.results).toEqual([expect.objectContaining({ charName: 'BSameHero', ok: true })])
    // RPCs now flow over the replacement socket.
    const drained = control.controlHub!.setNodeDraining('gs-01', true, 'b21')
    expect((await second.waitForRpc('set_drain')).params).toMatchObject({ enabled: true })
    expect((await drained)?.draining).toBe(true)
  })

  // ─── B05 ───────────────────────────────────────────────────────────────────

  it('B05: kickAndAcquireAdminHold resolves promptly and keeps admin_maintenance when game_closed overtakes client_left_unlock', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b05-gc')
    const seated = await seatPlayer(control, node, { username: 'b05acct', charName: 'BFiveHero', room: 'b05room' })
    node.onRpc('kick_client', (params, reqId) => {
      node.ws.send(JSON.stringify({ type: 'rpc_res', reqId, ok: true, result: { kicked: true } }))
      // game_closed evicts the client entry BEFORE the unlock handoff arrives.
      node.sendEvent(gameClosedEvent(params.gameId as number))
      void node.callRaw('client_left_unlock', {
        gameId: seated.gameId,
        clientId: seated.accept.clientId,
        charName: 'BFiveHero',
        accountName: 'b05acct',
        lockToken: seated.accept.lockToken,
        fencingEpoch: seated.accept.fencingEpoch,
        reason: 'kick',
      })
      return FAKE_NODE_NO_REPLY
    })

    const stall = Symbol('stalled')
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    const held = await Promise.race([
      control.kickAndAcquireAdminHold('BFiveHero', 'b05-admin-hold', 'rollback', 20_000),
      new Promise<typeof stall>((r) => {
        stallTimer = setTimeout(() => r(stall), 5_000)
      }),
    ])
    clearTimeout(stallTimer)
    expect(held, 'kickAndAcquireAdminHold slept towards its cap instead of waking on the unlock').not.toBe(stall)
    if (held === stall) return
    expect(held.acquired).toBe(true)
    expect(held.lock.state).toBe('admin_maintenance')
    expect(held.lock.lockToken).toBe('b05-admin-hold')
    await node.barrier()
    const lockAfter = await control.storage.locks.getCharLock('BFiveHero')
    expect(lockAfter?.state).toBe('admin_maintenance')
    expect(lockAfter?.lockToken).toBe('b05-admin-hold')
  }, 30_000)

  it('B05: kickAndAcquireAdminHold keeps the admin_maintenance lock when the node reboots between kick_client and the unlock', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b05-v1')
    await seatPlayer(control, node, { username: 'b05racct', charName: 'BFiveReb', room: 'b05rroom' })
    let rebooted: Promise<FakeClusterNode> | null = null
    node.onRpc('kick_client', (_params, reqId) => {
      node.ws.send(JSON.stringify({ type: 'rpc_res', reqId, ok: true, result: { kicked: true } }))
      // The process dies right after acknowledging the kick and comes back with a new boot id.
      node.terminate()
      rebooted = fakeNode(hubUrl, 'gs-01', 'boot-b05-v2')
      return FAKE_NODE_NO_REPLY
    })

    const stall = Symbol('stalled')
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    const held = await Promise.race([
      control.kickAndAcquireAdminHold('BFiveReb', 'b05-reboot-hold', 'rollback', 20_000),
      new Promise<typeof stall>((r) => {
        stallTimer = setTimeout(() => r(stall), 5_000)
      }),
    ])
    clearTimeout(stallTimer)
    expect(held, 'kickAndAcquireAdminHold did not wake on the reboot reclaim').not.toBe(stall)
    if (held === stall) return
    expect(held.lock.state).toBe('admin_maintenance')
    expect(held.lock.lockToken).toBe('b05-reboot-hold')
    await rebooted
    await control.controlHub!.waitForLifecycleHandlers()
    const lockAfter = await control.storage.locks.getCharLock('BFiveReb')
    expect(lockAfter?.state, 'the acquired admin hold must not be released afterwards').toBe('admin_maintenance')
    expect(lockAfter?.lockToken).toBe('b05-reboot-hold')
  }, 30_000)

  it('B05: kickPlayer returns as soon as the unlock arrives even though game_closed removed the client entry first', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b05-kp')
    const seated = await seatPlayer(control, node, { username: 'b05kacct', charName: 'BFiveKick', room: 'b05kroom' })
    let unlockReply: Promise<FakeNodeRpcReply> | null = null
    node.onRpc('kick_client', (params, reqId) => {
      node.ws.send(JSON.stringify({ type: 'rpc_res', reqId, ok: true, result: { kicked: true } }))
      node.sendEvent(gameClosedEvent(params.gameId as number))
      unlockReply = node.callRaw('client_left_unlock', {
        gameId: seated.gameId,
        clientId: seated.accept.clientId,
        charName: 'BFiveKick',
        accountName: 'b05kacct',
        lockToken: seated.accept.lockToken,
        fencingEpoch: seated.accept.fencingEpoch,
        reason: 'kick',
      })
      return FAKE_NODE_NO_REPLY
    })
    const stall = Symbol('stalled')
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    const kicked = await Promise.race([
      control.kickPlayer('BFiveKick', 'bye'),
      new Promise<typeof stall>((r) => {
        stallTimer = setTimeout(() => r(stall), 5_000)
      }),
    ])
    clearTimeout(stallTimer)
    expect(kicked, 'kickPlayer slept towards min(10 s, leaseTtl) instead of waking on the unlock').toBe(true)
    expect(await unlockReply).toMatchObject({ ok: true, result: { released: true } })
    expect(await control.storage.locks.getCharLock('BFiveKick')).toBeNull()
  }, 30_000)

  // ─── B08 / B23 / B15 / B09 ─────────────────────────────────────────────────

  it('B08: pipelined pre-auth node_register frames get exactly one attempt per challenge nonce', async () => {
    const { control, hubUrl } = await bootControlOnly()

    // A wrong MAC followed (in the same write burst) by a correct one for the same nonce.
    const probe = await openRawWsProbe(hubUrl)
    rawSockets.push(probe.ws)
    const challenge = JSON.parse((await probe.waitForMessage(0, 4_000)).text!) as { nonce: string }
    const good = buildNodeRegisterFrame(challenge.nonce, { nodeId: 'gs-pipe', nodeBootId: 'boot-pipe-1' })
    probe.ws.send(JSON.stringify({ ...good, mac: '0'.repeat(64) }))
    probe.ws.send(JSON.stringify(good))
    probe.ws.send(JSON.stringify(good))
    const closed = await probe.closed
    expect(closed.code).toBe(CLUSTER_CLOSE_AUTH_FAILED)
    const replies = probe.messages.slice(1).map((m) => JSON.parse(m.text!) as { type: string; code?: string })
    expect(replies).toEqual([expect.objectContaining({ type: 'register_err', code: 'AUTH_FAILED' })])
    expect(control.listClusterNodes()).toEqual([])

    // Two valid registrations for different node ids on one nonce: only the first is processed.
    const probe2 = await openRawWsProbe(hubUrl)
    rawSockets.push(probe2.ws)
    const challenge2 = JSON.parse((await probe2.waitForMessage(0, 4_000)).text!) as { nonce: string }
    probe2.ws.send(
      JSON.stringify(buildNodeRegisterFrame(challenge2.nonce, { nodeId: 'gs-first', nodeBootId: 'boot-first-1' })),
    )
    probe2.ws.send(
      JSON.stringify(buildNodeRegisterFrame(challenge2.nonce, { nodeId: 'gs-second', nodeBootId: 'boot-second-1' })),
    )
    expect(JSON.parse((await probe2.waitForMessage(1, 4_000)).text!)).toMatchObject({
      type: 'register_ok',
      nodeId: 'gs-first',
    })
    // Round-trip an RPC so the second frame has certainly been dispatched before asserting.
    probe2.ws.send(JSON.stringify({ type: 'node_rpc_req', reqId: 1, method: 'renew_leases', params: { leases: [] } }))
    await waitUntil(
      () => probe2.messages.some((m) => m.text?.includes('"node_rpc_res"') === true) || probe2.ws.readyState !== WebSocket.OPEN,
      4_000,
      5,
      'second pipelined frame dispatched',
    )
    expect(probe2.messages.filter((m) => m.text?.includes('"register_ok"') === true)).toHaveLength(1)
    expect(control.listClusterNodes().map((n) => n.nodeId)).toEqual(['gs-first'])
  })

  it('B23: binary-opcode frames are rejected with 4002 before and after authentication', async () => {
    const { control, hubUrl } = await bootControlOnly()

    const pre = await openRawWsProbe(hubUrl)
    rawSockets.push(pre.ws)
    const challenge = JSON.parse((await pre.waitForMessage(0, 4_000)).text!) as { nonce: string }
    const reg = buildNodeRegisterFrame(challenge.nonce, { nodeId: 'gs-bin', nodeBootId: 'boot-bin-1' })
    pre.ws.send(Buffer.from(JSON.stringify(reg), 'utf8'), { binary: true })
    expect((await pre.closed).code).toBe(CLUSTER_CLOSE_PROTOCOL_ERROR)
    expect(pre.messages.some((m) => m.text?.includes('"register_ok"') === true)).toBe(false)
    expect(control.listClusterNodes()).toEqual([])

    const node = await fakeNode(hubUrl, 'gs-bin2', 'boot-bin-2')
    node.ws.send(
      Buffer.from(JSON.stringify({ type: 'node_rpc_req', reqId: 77, method: 'renew_leases', params: { leases: [] } })),
      { binary: true },
    )
    expect((await node.closed).code).toBe(CLUSTER_CLOSE_PROTOCOL_ERROR)
  })

  it('B15: non-finite or missing heartbeat counters cannot bypass maxGames, a malformed histogram cannot crash aggregation, and shutdown flushes 1001', async () => {
    const { control, hubUrl } = await bootControlOnly()
    const node = await fakeNode(hubUrl, 'gs-cap', 'boot-cap-1', 'cn-sh', 1)
    await seatPlayer(control, node, { username: 'capacct', charName: 'CapHero', room: 'caproom', enter: false })
    expect(control.controlHub!.selectNodeForGame()).toBeNull()

    const poisonedCounters: Array<Record<string, unknown>> = [
      { activeGames: undefined, activeClients: undefined },
      { activeGames: null, activeClients: null },
      { activeGames: 'oops', activeClients: 'oops', rssBytes: 'oops', heapUsedBytes: 'oops' },
      { activeGames: -1, activeClients: -5, tickAvgMs: -5, tickP95Ms: -1, tickP99Ms: -2 },
      { activeGames: 1e400, activeClients: 0.5 },
    ]
    for (const overrides of poisonedCounters) {
      node.sendHeartbeat(overrides)
      await node.barrier()
      const snap = control.controlHub!.getNodeStatus('gs-cap')!
      for (const field of ['activeGames', 'activeClients', 'rssBytes', 'heapUsedBytes'] as const) {
        expect(Number.isFinite(snap[field]), `${field} after ${JSON.stringify(overrides)}`).toBe(true)
        expect(snap[field]).toBeGreaterThanOrEqual(0)
      }
      expect(
        control.controlHub!.selectNodeForGame(),
        `maxGames=1 bypassed after heartbeat ${JSON.stringify(overrides)}`,
      ).toBeNull()
    }
    await expect(
      control.gameManager.createGame({ accountName: 'capacct', charName: 'CapHero', name: 'caproom2' }),
    ).rejects.toMatchObject({ httpStatus: 503 })

    node.sendHeartbeat({
      activeGames: 1,
      workers: [{ workerId: 0, state: 'ready', histogram: { tickCount: 5 } }, null, 'junk'],
      retiredHistogram: { tickCount: 3 },
    })
    await node.barrier()
    expect(() => control.controlHub!.getAggregatedTickHistogram()).not.toThrow()
    expect(() => control.controlHub!.getAggregatedWorkers()).not.toThrow()
    expect(() => control.getStatus()).not.toThrow()

    // Graceful Control Plane shutdown delivers the 1001 close frame instead of a bare TCP reset.
    await control.close()
    expect((await node.closed).code).toBe(CLUSTER_CLOSE_SHUTDOWN)
  })

  it('B09: the reboot reclaim still runs when register_ok cannot be delivered to the rebooted node', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b09-old')
    const seated = await seatPlayer(control, node, { username: 'b09acct', charName: 'BNineHero', room: 'b09room' })
    const epochBefore = (await control.storage.characters.getMeta('BNineHero'))!.fencingEpoch ?? 0
    expect(seated.accept.fencingEpoch).toBe(epochBefore)

    // Fail exactly the Control Plane's register_ok write for the rebooted process. The hub offers
    // no transport seam, so the fault is injected on this hub INSTANCE's frame writer (never on a
    // prototype); every other frame is written exactly as the hub would write it.
    const hubWriter = control.controlHub! as unknown as {
      sendRaw(ws: WebSocket, msg: ClusterWireMessage): boolean
    }
    let failedRegisterOk = 0
    vi.spyOn(hubWriter, 'sendRaw').mockImplementation((ws, msg) => {
      if (msg.type === 'register_ok') {
        failedRegisterOk++
        return false
      }
      if (ws.readyState !== WebSocket.OPEN) return false
      ws.send(encodeClusterMessage(msg))
      return true
    })

    const reboot = await openRawWsProbe(hubUrl)
    rawSockets.push(reboot.ws)
    const challenge = JSON.parse((await reboot.waitForMessage(0, 4_000)).text!) as { nonce: string }
    reboot.ws.send(JSON.stringify(buildNodeRegisterFrame(challenge.nonce, { nodeId: 'gs-01', nodeBootId: 'boot-b09-new' })))
    await reboot.closed
    expect(failedRegisterOk).toBe(1)
    expect(reboot.messages.some((m) => m.text?.includes('"register_ok"') === true)).toBe(false)

    await control.controlHub!.waitForLifecycleHandlers()
    // The old process is gone for good: its lock must be reclaimed now, not after the 30 s lease.
    expect(await control.storage.locks.getCharLock('BNineHero')).toBeNull()
    expect((await control.storage.characters.getMeta('BNineHero'))!.fencingEpoch ?? 0).toBeGreaterThan(epochBefore)
    expect(control.listRooms().some((r) => r.gameId === seated.gameId)).toBe(false)
  })

  // ─── B11 / N02 / B22 ───────────────────────────────────────────────────────

  it('B11 + N02: accepted saveSeq is tracked while the lock is held (even after game_closed) and dropped on unlock', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-n02-1')
    const seated = await seatPlayer(control, node, { username: 'n02acct', charName: 'NTwoHero', room: 'n02room' })
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(0)

    expect(await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(5, 500))).toMatchObject({ ok: true })
    expect(await storedGold(control, 'NTwoHero')).toBe(500)
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(1)

    // The room closes on the node while it is still draining saves: the client entry is evicted
    // but the lock (same epoch, same token) is still held.
    node.sendEvent(gameClosedEvent(seated.gameId))
    await node.barrier()
    expect((await control.storage.locks.getCharLock('NTwoHero'))?.lockToken).toBe(seated.accept.lockToken)

    const newest = await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(7, 700))
    expect(newest).toMatchObject({ ok: true })
    expect((newest as { superseded?: boolean }).superseded).not.toBe(true)
    expect(await storedGold(control, 'NTwoHero')).toBe(700)
    await node.barrier()

    // N02: a late replay of an OLDER saveSeq must not overwrite the newer bytes.
    const replay = await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(6, 600))
    expect(replay).toEqual({ ok: true, superseded: true })
    expect(await storedGold(control, 'NTwoHero')).toBe(700)
    // A duplicate of the newest sequence is equally inert.
    expect(await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(7, 777))).toEqual({
      ok: true,
      superseded: true,
    })
    expect(await storedGold(control, 'NTwoHero')).toBe(700)
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(1)

    // B11: once the lock is released nothing is left behind for that (character, epoch).
    expect(
      await node.call<{ released: boolean }>('client_left_unlock', {
        gameId: seated.gameId,
        clientId: seated.accept.clientId,
        charName: 'NTwoHero',
        accountName: 'n02acct',
        lockToken: seated.accept.lockToken,
        fencingEpoch: seated.accept.fencingEpoch,
        reason: 'leave',
      }),
    ).toEqual({ released: true })
    expect(await control.storage.locks.getCharLock('NTwoHero')).toBeNull()
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(0)

    // A save that arrives after the unlock is stale and must not resurrect the bookkeeping.
    const late = await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(8, 800))
    expect(late).toMatchObject({ ok: false, code: 'STALE_EPOCH' })
    expect(await storedGold(control, 'NTwoHero')).toBe(700)
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(0)
  })

  it('B11: a save still in flight when the lock is released leaves no saveSeq entry behind', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b11-1')
    const seated = await seatPlayer(control, node, { username: 'b11acct', charName: 'BElevenHero', room: 'b11room' })

    // Pipeline the save and the unlock in one burst so the release overlaps the save handler.
    const savePromise = node.callRaw('save_char', seated.saveReq(3, 300))
    const unlockPromise = node.callRaw('client_left_unlock', {
      gameId: seated.gameId,
      clientId: seated.accept.clientId,
      charName: 'BElevenHero',
      accountName: 'b11acct',
      lockToken: seated.accept.lockToken,
      fencingEpoch: seated.accept.fencingEpoch,
      reason: 'leave',
    })
    const [saveReply, unlockReply] = await Promise.all([savePromise, unlockPromise])
    expect(saveReply.ok).toBe(true)
    expect(unlockReply).toMatchObject({ ok: true, result: { released: true } })
    await node.barrier()
    expect(await control.storage.locks.getCharLock('BElevenHero')).toBeNull()
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(0)
  })

  it('B22: two concurrent saves with the same saveSeq write once and create one backup', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b22-1')
    const seated = await seatPlayer(control, node, { username: 'b22acct', charName: 'BDupHero', room: 'b22room' })
    const backupsBefore = (await control.storage.characters.listBackups('BDupHero')).length

    const [a, b] = await Promise.all([
      node.call<RemoteSaveCharResponse & { superseded?: boolean }>('save_char', seated.saveReq(6, 600)),
      node.call<RemoteSaveCharResponse & { superseded?: boolean }>('save_char', seated.saveReq(6, 600)),
    ])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect([a.superseded === true, b.superseded === true].filter(Boolean)).toHaveLength(1)
    expect((await control.storage.characters.listBackups('BDupHero')).length).toBe(backupsBefore + 1)
    expect(await storedGold(control, 'BDupHero')).toBe(600)
  })

  // ─── B12 ───────────────────────────────────────────────────────────────────

  it("B12: game_closed, lease_kicked and worker_crash sent by another node are ignored; the owner's room and lock survive", async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const owner = await fakeNode(hubUrl, 'gs-01', 'boot-b12-a', 'cn-sh')
    const intruder = await fakeNode(hubUrl, 'gs-02', 'boot-b12-b', 'cn-hk')
    const seated = await seatPlayer(control, owner, {
      username: 'b12acct',
      charName: 'BTwelveHero',
      room: 'b12room',
      region: 'cn-sh',
    })
    const lockBefore = (await control.storage.locks.getCharLock('BTwelveHero'))!

    const assertUntouched = async (label: string): Promise<void> => {
      await intruder.barrier()
      await control.controlHub!.waitForLifecycleHandlers()
      expect(control.listRooms().some((r) => r.gameId === seated.gameId), `${label}: room`).toBe(true)
      expect(control.controlHub!.getNodeIdForGame(seated.gameId), `${label}: owner`).toBe('gs-01')
      const lock = await control.storage.locks.getCharLock('BTwelveHero')
      expect(lock?.lockToken, `${label}: lock token`).toBe(lockBefore.lockToken)
      expect(lock?.state, `${label}: lock state`).toBe('ingame')
      expect(lock?.fencingEpoch, `${label}: epoch`).toBe(lockBefore.fencingEpoch)
      const renewed = await owner.call<RemoteRenewLeasesResponse>('renew_leases', { leases: [seated.leaseItem()] })
      expect(renewed.results, `${label}: owner renewal`).toEqual([
        expect.objectContaining({ charName: 'BTwelveHero', ok: true }),
      ])
    }

    intruder.sendEvent(gameClosedEvent(seated.gameId))
    await assertUntouched('foreign game_closed')

    intruder.sendEvent({
      event: 'lease_kicked',
      gameId: seated.gameId,
      clientId: seated.accept.clientId,
      charName: 'BTwelveHero',
      lockToken: seated.accept.lockToken,
      fencingEpoch: seated.accept.fencingEpoch,
      reason: 'forged',
    })
    await assertUntouched('foreign lease_kicked')

    intruder.sendEvent({
      event: 'worker_crash',
      workerId: 0,
      threadId: 1,
      exitCode: 1,
      errorMessage: 'forged crash',
      affectedGameIds: [seated.gameId],
    })
    await assertUntouched('foreign worker_crash')

    intruder.sendEvent({
      event: 'leave_game',
      workerId: 0,
      gameId: seated.gameId,
      info: { gameId: seated.gameId, clientId: seated.accept.clientId, charName: 'BTwelveHero' },
    })
    await assertUntouched('foreign leave_game')

    // A save or an unlock for the owner's client from the other node is refused as well.
    const foreignSave = await intruder.call<RemoteSaveCharResponse>('save_char', seated.saveReq(1, 4242))
    expect(foreignSave).toMatchObject({ ok: false, code: 'STALE_EPOCH' })
    const foreignUnlock = await intruder.call<{ released: boolean }>('client_left_unlock', {
      gameId: seated.gameId,
      clientId: seated.accept.clientId,
      charName: 'BTwelveHero',
      accountName: 'b12acct',
      lockToken: seated.accept.lockToken,
      fencingEpoch: seated.accept.fencingEpoch,
      reason: 'forged',
    })
    expect(foreignUnlock).toEqual({ released: false })
    await assertUntouched('foreign save_char / client_left_unlock')
    expect(await storedGold(control, 'BTwelveHero')).not.toBe(4242)

    // Positive control: the same game_closed from the owning node does close the room.
    owner.sendEvent(gameClosedEvent(seated.gameId))
    await owner.barrier()
    expect(control.listRooms().some((r) => r.gameId === seated.gameId)).toBe(false)
  })

  // ─── B19 / B20 ─────────────────────────────────────────────────────────────

  it('B19: a sandbox save that arrives after game_closed is still suppressed while the lock is live', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b19-1')
    const seated = await seatPlayer(control, node, { username: 'b19acct', charName: 'BSandHero', room: 'b19room' })
    const bytesBefore = (await control.storage.characters.get('BSandHero'))!.d2sBytes.slice()

    node.onRpc('room_control_exec', () => ({
      ok: true,
      controlId: 'sandbox',
      message: 'sandbox enabled',
      snapshot: { gameId: seated.gameId, paused: false, sandbox: true, controls: [] },
    }))
    await control.executeRoomControl(seated.gameId, { action: 'set_sandbox', enabled: true })
    node.sendEvent({ event: 'room_control_state', gameId: seated.gameId, paused: false, sandbox: true })
    await node.barrier()

    // While the room is open the save is suppressed (pre-existing behaviour).
    expect(await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(1, 1111))).toEqual({
      ok: true,
      suppressed: true,
    })

    // The room closes; the node is still draining its final sandbox save for the live lock.
    node.sendEvent(gameClosedEvent(seated.gameId))
    await node.barrier()
    expect((await control.storage.locks.getCharLock('BSandHero'))?.lockToken).toBe(seated.accept.lockToken)
    expect(await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(2, 2222))).toEqual({
      ok: true,
      suppressed: true,
    })
    expect((await control.storage.characters.get('BSandHero'))!.d2sBytes).toEqual(bytesBefore)
  })

  it('B20: shutdown keeps the lock of a remote game whose node never answered end_game and releases cleanly ended ones', async () => {
    const { control, hubUrl, sqlitePath } = await bootControlOnly(
      { leaseTtlMs: 30_000 },
      { shutdownSaveTimeoutMs: 600 },
    )
    const stalled = await fakeNode(hubUrl, 'gs-01', 'boot-b20-a', 'cn-sh')
    const healthy = await fakeNode(hubUrl, 'gs-02', 'boot-b20-b', 'cn-hk')
    stalled.onRpc('end_game', () => FAKE_NODE_NO_REPLY)
    const stuck = await seatPlayer(control, stalled, {
      username: 'b20acct',
      charName: 'BStuckHero',
      room: 'b20stuck',
      region: 'cn-sh',
    })
    await seatPlayer(control, healthy, {
      username: 'b20bacct',
      charName: 'BCleanHero',
      room: 'b20clean',
      region: 'cn-hk',
    })

    await control.close()
    expect(stalled.rpcs.some((r) => r.method === 'end_game')).toBe(true)
    expect(healthy.rpcs.some((r) => r.method === 'end_game')).toBe(true)

    // Inspect the database without booting a server (a boot would reclaim foreign-boot locks).
    const reopened = new SqliteRealmStorage({ sqlitePath })
    try {
      const stuckLock = await reopened.locks.getCharLock('BStuckHero')
      expect(stuckLock, 'lock of the un-ended remote game must stay on disk').not.toBeNull()
      expect(stuckLock!.lockToken).toBe(stuck.accept.lockToken)
      expect(stuckLock!.fencingEpoch).toBe(stuck.accept.fencingEpoch)
      expect(stuckLock!.nodeId).toBe('gs-01')
      expect(await reopened.locks.getCharLock('BCleanHero')).toBeNull()
    } finally {
      reopened.close()
    }
  }, 20_000)

  // ─── B21: remaining Control Plane coverage items ───────────────────────────

  it('B21: validate_resume_auth over the wire answers ACCOUNT_BANNED for a banned account whose session is still valid', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-b21-ban')
    const seated = await seatPlayer(control, node, { username: 'banacct', charName: 'BanHero', room: 'banroom' })

    expect(await node.callRaw('validate_resume_auth', { sessionToken: seated.sessionToken })).toMatchObject({
      ok: true,
      result: { ok: true },
    })
    // Ban WITHOUT revoking sessions (the account record is flagged directly in storage, as an
    // out-of-band ban or a ban racing the session revocation would), so the ban check itself -
    // not the session check - must reject the resume.
    const record = (await control.storage.accounts.getByUsername('banacct'))!
    await control.storage.accounts.update({ ...record, banned: true, banReason: 'b21-resume-ban' })
    const banned = await node.callRaw('validate_resume_auth', { sessionToken: seated.sessionToken })
    expect(banned).toMatchObject({ ok: false, code: 'ACCOUNT_BANNED' })
    await expect(
      control.gameManager.handleRemoteValidateResumeAuth('gs-01', seated.sessionToken),
    ).rejects.toMatchObject({ code: 'ACCOUNT_BANNED' })
    // An unknown token is still the session error, not the ban error.
    expect(await node.callRaw('validate_resume_auth', { sessionToken: 'f'.repeat(64) })).toMatchObject({
      ok: false,
      code: 'UNAUTHENTICATED',
    })
  })

  it('B21: a synthetic-world node is refused (SYNTHETIC_WORLD_FORBIDDEN, 4003) when the Control Plane does not allow synthetic worlds', async () => {
    // No DRLG bundle on the Control Plane: nothing is pinned yet, so a synthetic node would be
    // auto-pinned unless the synthetic guard refuses it.
    const { control, hubUrl } = await bootControlOnly(undefined, {
      drlgBundleDir: null,
      allowSyntheticWorldForTests: false,
    })
    const probe = await openRawWsProbe(hubUrl)
    rawSockets.push(probe.ws)
    const challenge = JSON.parse((await probe.waitForMessage(0, 4_000)).text!) as { nonce: string }
    probe.ws.send(
      JSON.stringify(
        buildNodeRegisterFrame(challenge.nonce, {
          nodeId: 'gs-syn',
          nodeBootId: 'boot-syn-1',
          drlgHash: SYNTHETIC_DRLG_HASH,
        }),
      ),
    )
    expect(JSON.parse((await probe.waitForMessage(1, 4_000)).text!)).toMatchObject({
      type: 'register_err',
      code: 'SYNTHETIC_WORLD_FORBIDDEN',
    })
    expect((await probe.closed).code).toBe(CLUSTER_CLOSE_DRLG_MISMATCH)
    expect(control.listClusterNodes()).toEqual([])
  }, 30_000)

  it('B21: maxClusterConnections caps pending + active cluster sockets and an idle unauthenticated socket is closed with 4001 after the auth timeout', async () => {
    const { control, hubUrl } = await bootControlOnly({ maxClusterConnections: 2 })
    const idleStartedAt = Date.now()
    const idle = await openRawWsProbe(hubUrl)
    rawSockets.push(idle.ws)
    expect(JSON.parse((await idle.waitForMessage(0, 4_000)).text!)).toMatchObject({ type: 'auth_challenge' })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-cap-conn')

    // A third socket exceeds the cap: it must never receive a challenge.
    const third = await openRawWsProbe(hubUrl).then(
      (probe) => {
        rawSockets.push(probe.ws)
        return probe
      },
      () => null,
    )
    if (third !== null) {
      await third.closed
      expect(third.messages).toEqual([])
    }
    expect(control.listClusterNodes().map((n) => n.nodeId)).toEqual(['gs-01'])
    await node.barrier()

    // The idle pre-auth socket is reaped by the 5 s authentication timeout.
    const idleClosed = await idle.closed
    expect(idleClosed.code).toBe(CLUSTER_CLOSE_AUTH_FAILED)
    expect(Date.now() - idleStartedAt).toBeGreaterThanOrEqual(4_500)
    expect(idle.messages).toHaveLength(1)

    // Its slot is free again.
    const replacement = await fakeNode(hubUrl, 'gs-02', 'boot-cap-conn-2', 'cn-hk')
    await replacement.barrier()
    expect(control.listClusterNodes().map((n) => n.nodeId).sort()).toEqual(['gs-01', 'gs-02'])
  }, 20_000)

  // ─── Run-3 Gate 2 repair regressions (Control Plane) ───────────────────────

  it('R3F-I1: spoofed save_char cannot supersede queued saves, probe prevAcceptedSeq, write post-close, or bypass sandbox via mismatched gameId', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const nodeA = await fakeNode(hubUrl, 'gs-a', 'boot-i1-a', 'cn-sh')
    const nodeB = await fakeNode(hubUrl, 'gs-b', 'boot-i1-b', 'cn-hk')
    const seated = await seatPlayer(control, nodeA, {
      username: 'i1acct',
      charName: 'SpoofHero',
      room: 'i1room',
      region: 'cn-sh',
    })

    // 1. Hold gs-a's seq=1 inside saveD2s while queuing seq=2; spoofed save from gs-b must be rejected STALE_EPOCH.
    let delayFirst = true
    let signalFirstEntered!: () => void
    const firstEntered = new Promise<void>((res) => {
      signalFirstEntered = res
    })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((res) => {
      releaseFirst = res
    })
    const realSaveD2s = control.storage.characters.saveD2s.bind(control.storage.characters)
    const saveSpy = vi.spyOn(control.storage.characters, 'saveD2s').mockImplementation(async (...args) => {
      if (delayFirst) {
        delayFirst = false
        signalFirstEntered()
        await firstGate
      }
      return await realSaveD2s(...args)
    })

    try {
      const p1 = nodeA.call<RemoteSaveCharResponse>('save_char', seated.saveReq(1, 111))
      await firstEntered
      const p2 = nodeA.call<RemoteSaveCharResponse>('save_char', seated.saveReq(2, 222))
      await new Promise<void>((res) => setTimeout(res, 20))

      const spoof = await nodeB.call<RemoteSaveCharResponse>('save_char', {
        ...seated.saveReq(999_999, 9999),
        gameId: 99_999,
        clientId: 99_999,
        lockToken: 'bogus-token',
      })
      expect(spoof).toMatchObject({ ok: false, code: 'STALE_EPOCH' })

      releaseFirst()
      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1.ok).toBe(true)
      expect(r2.ok).toBe(true)
      expect((r2 as { superseded?: boolean }).superseded).not.toBe(true)
      expect(await storedGold(control, 'SpoofHero')).toBe(222)
    } finally {
      releaseFirst()
      saveSpy.mockRestore()
    }

    // 2. Bogus lockToken with saveSeq <= prevAcceptedSeq returns STALE_EPOCH (not superseded oracle).
    const oracle = await nodeB.call<RemoteSaveCharResponse>('save_char', {
      gameId: 99_999,
      clientId: 99_999,
      charName: 'SpoofHero',
      accountName: 'i1acct',
      lockToken: 'bogus-token',
      fencingEpoch: seated.accept.fencingEpoch,
      saveSeq: 1,
      reason: 'periodic',
      d2sBase64: 'AAAA',
    })
    expect(oracle).toMatchObject({ ok: false, code: 'STALE_EPOCH' })

    // 3. Active sandboxed client sending save_char with mismatched req.gameId is still suppressed via byChar.
    nodeA.sendEvent({ event: 'room_control_state', gameId: seated.gameId, paused: false, sandbox: true })
    await nodeA.barrier()
    const sandboxMismatch = await nodeA.call<RemoteSaveCharResponse>('save_char', {
      ...seated.saveReq(3, 777),
      gameId: 88_888,
    })
    expect(sandboxMismatch).toEqual({ ok: true, suppressed: true })
    expect(await storedGold(control, 'SpoofHero')).toBe(222)

    // 4. Post-game_closed save_char with bogus lockToken or wrong nodeId returns STALE_EPOCH.
    nodeA.sendEvent(gameClosedEvent(seated.gameId))
    await nodeA.barrier()
    expect(
      await nodeA.call<RemoteSaveCharResponse>('save_char', {
        ...seated.saveReq(4, 888),
        lockToken: 'bogus-after-close',
      }),
    ).toMatchObject({ ok: false, code: 'STALE_EPOCH' })
    expect(
      await nodeB.call<RemoteSaveCharResponse>('save_char', seated.saveReq(4, 888)),
    ).toMatchObject({ ok: false, code: 'STALE_EPOCH' })
    expect(await storedGold(control, 'SpoofHero')).toBe(222)
  })

  it('R3F-I3: foreign/stale client_cancel_join or client_left_unlock returning released=false does not wake kickPlayer or forceCloseRoom early', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const nodeA = await fakeNode(hubUrl, 'gs-a', 'boot-i3-a', 'cn-sh')
    const nodeB = await fakeNode(hubUrl, 'gs-b', 'boot-i3-b', 'cn-hk')

    // 1. kickPlayer blocked awaiting gs-a's remote unlock.
    const kicked = await seatPlayer(control, nodeA, {
      username: 'i3kacct',
      charName: 'KickGateHero',
      room: 'i3kroom',
      region: 'cn-sh',
    })
    let kickSettled = false
    const kickPromise = control.gameManager.kickPlayer('KickGateHero', 'test').then(() => {
      kickSettled = true
    })
    await nodeA.waitForRpc('kick_client')
    await new Promise<void>((res) => setTimeout(res, 60))
    expect(kickSettled).toBe(false)

    expect(
      await nodeB.call<{ released: boolean }>('client_cancel_join', {
        gameId: kicked.gameId,
        clientId: 99_999,
        charName: 'KickGateHero',
        lockToken: 'bogus-token',
        fencingEpoch: kicked.accept.fencingEpoch,
      }),
    ).toEqual({ released: false })
    expect(
      await nodeB.call<{ released: boolean }>('client_left_unlock', {
        gameId: kicked.gameId,
        clientId: 99_999,
        charName: 'KickGateHero',
        accountName: 'i3kacct',
        lockToken: 'bogus-token',
        fencingEpoch: kicked.accept.fencingEpoch,
        reason: 'kick',
      }),
    ).toEqual({ released: false })
    await new Promise<void>((res) => setTimeout(res, 80))
    expect(kickSettled).toBe(false)
    expect((await control.storage.locks.getCharLock('KickGateHero'))?.lockToken).toBe(kicked.accept.lockToken)

    expect(
      await nodeA.call<{ released: boolean }>('client_left_unlock', {
        gameId: kicked.gameId,
        clientId: kicked.accept.clientId,
        charName: 'KickGateHero',
        accountName: 'i3kacct',
        lockToken: kicked.accept.lockToken,
        fencingEpoch: kicked.accept.fencingEpoch,
        reason: 'kick',
      }),
    ).toEqual({ released: true })
    await kickPromise
    expect(kickSettled).toBe(true)
    expect(await control.storage.locks.getCharLock('KickGateHero')).toBeNull()

    // 2. forceCloseRoom (endGameReturned === true) blocked awaiting gs-a's remote unlock.
    const closed = await seatPlayer(control, nodeA, {
      username: 'i3cacct',
      charName: 'CloseGateHero',
      room: 'i3croom',
      region: 'cn-sh',
    })
    let closeSettled = false
    const closePromise = control.gameManager.forceCloseRoom(closed.gameId, { reason: 'test' }).then(() => {
      closeSettled = true
    })
    await nodeA.waitForRpc('end_game')
    await new Promise<void>((res) => setTimeout(res, 60))
    expect(closeSettled).toBe(false)

    expect(
      await nodeB.call<{ released: boolean }>('client_left_unlock', {
        gameId: closed.gameId,
        clientId: 99_999,
        charName: 'CloseGateHero',
        accountName: 'i3cacct',
        lockToken: 'bogus-token',
        fencingEpoch: 999,
        reason: 'admin_close',
      }),
    ).toEqual({ released: false })
    await new Promise<void>((res) => setTimeout(res, 80))
    expect(closeSettled).toBe(false)
    expect((await control.storage.locks.getCharLock('CloseGateHero'))?.lockToken).toBe(closed.accept.lockToken)

    expect(
      await nodeA.call<{ released: boolean }>('client_left_unlock', {
        gameId: closed.gameId,
        clientId: closed.accept.clientId,
        charName: 'CloseGateHero',
        accountName: 'i3cacct',
        lockToken: closed.accept.lockToken,
        fencingEpoch: closed.accept.fencingEpoch,
        reason: 'admin_close',
      }),
    ).toEqual({ released: true })
    await closePromise
    expect(closeSettled).toBe(true)
    expect(await control.storage.locks.getCharLock('CloseGateHero')).toBeNull()
  })

  it('R3F-I5: sandboxedCharEpochs clears cancelled pending tickets on game_closed and handleNodeOffline while keeping attached latches until unlock', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const nodeA = await fakeNode(hubUrl, 'gs-a', 'boot-i5-a', 'cn-sh')
    const sbSet = (control.gameManager as unknown as { sandboxedCharEpochs: Set<string> }).sandboxedCharEpochs

    // 1. game_closed path
    const attached = await seatPlayer(control, nodeA, {
      username: 'i5acct',
      charName: 'SbAttached',
      room: 'i5room1',
      region: 'cn-sh',
    })
    await control.services.characters.createCharacter('i5acct', {
      name: 'SbPendClose',
      classId: 1,
      expansion: true,
      hardcore: false,
      ladder: false,
    })
    await control.gameManager.issueJoinTicket({
      accountName: 'i5acct',
      charName: 'SbPendClose',
      gameName: 'i5room1',
    })
    nodeA.sendEvent({ event: 'room_control_state', gameId: attached.gameId, paused: false, sandbox: true })
    nodeA.sendEvent(gameClosedEvent(attached.gameId))
    await nodeA.barrier()
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SbPendClose')) === null,
      5_000,
      10,
      'pending ticket lock released on game_closed',
    )
    expect(Array.from(sbSet).some((k) => k.startsWith('sbpendclose:'))).toBe(false)
    expect(sbSet.has(`sbattached:${attached.accept.fencingEpoch}`)).toBe(true)
    expect(await nodeA.call<RemoteSaveCharResponse>('save_char', attached.saveReq(1, 555))).toEqual({
      ok: true,
      suppressed: true,
    })
    expect(
      await nodeA.call<{ released: boolean }>('client_left_unlock', {
        gameId: attached.gameId,
        clientId: attached.accept.clientId,
        charName: 'SbAttached',
        accountName: 'i5acct',
        lockToken: attached.accept.lockToken,
        fencingEpoch: attached.accept.fencingEpoch,
        reason: 'leave',
      }),
    ).toEqual({ released: true })
    expect(sbSet.size).toBe(0)

    // 2. handleNodeOffline path
    const offAttached = await seatPlayer(control, nodeA, {
      username: 'i5bacct',
      charName: 'SbOffAttached',
      room: 'i5room2',
      region: 'cn-sh',
    })
    await control.services.characters.createCharacter('i5bacct', {
      name: 'SbPendOff',
      classId: 1,
      expansion: true,
      hardcore: false,
      ladder: false,
    })
    await control.gameManager.issueJoinTicket({
      accountName: 'i5bacct',
      charName: 'SbPendOff',
      gameName: 'i5room2',
    })
    nodeA.sendEvent({ event: 'room_control_state', gameId: offAttached.gameId, paused: false, sandbox: true })
    await nodeA.barrier()
    await control.gameManager.handleNodeOffline('gs-a', [offAttached.gameId])
    await waitUntil(
      async () => (await control.storage.locks.getCharLock('SbPendOff')) === null,
      5_000,
      10,
      'pending ticket lock released on handleNodeOffline',
    )
    expect(Array.from(sbSet).some((k) => k.startsWith('sbpendoff:'))).toBe(false)
    expect(sbSet.has(`sboffattached:${offAttached.accept.fencingEpoch}`)).toBe(true)
    expect(
      await nodeA.call<{ released: boolean }>('client_left_unlock', {
        gameId: offAttached.gameId,
        clientId: offAttached.accept.clientId,
        charName: 'SbOffAttached',
        accountName: 'i5bacct',
        lockToken: offAttached.accept.lockToken,
        fencingEpoch: offAttached.accept.fencingEpoch,
        reason: 'leave',
      }),
    ).toEqual({ released: true })
    expect(sbSet.size).toBe(0)
  })

  it('R3F-I8: admin GET /rooms and /players refresh remote stats via controlHub (stats_req) and overlay live player metrics', async () => {
    const { control, hubUrl } = await bootControlOnly(
      { leaseTtlMs: 30_000 },
      {
        admin: {
          enabled: true,
          host: '127.0.0.1',
          port: 0,
          token: ADMIN_LEGACY_TOKEN,
        },
      },
    )
    const node = await fakeNode(hubUrl, 'gs-stats', 'boot-i8-1', 'cn-sh')
    const seated = await seatPlayer(control, node, {
      username: 'statsacct',
      charName: 'StatsHero',
      room: 'adminstats',
      region: 'cn-sh',
    })

    let statsReqCount = 0
    node.onRpc('stats_req', () => {
      statsReqCount++
      return {
        workers: [
          {
            workerId: 0,
            threadId: 1,
            mode: 'inline',
            state: 'ready',
            activeGames: 1,
            activeClients: 1,
            gameIds: [seated.gameId],
            histogram: createEmptyTickHistogram(),
            sharedDrlgBytes: 0,
            games: [
              {
                gameId: seated.gameId,
                name: 'adminstats',
                frame: 12,
                playerCount: 1,
                hasFullDrlg: false,
                sandbox: false,
                paused: false,
                locked: false,
                maxPlayers: 8,
                slowMo: false,
                activeModifierCount: 0,
                players: [
                  {
                    clientId: seated.accept.clientId,
                    charName: 'StatsHero',
                    accountName: 'statsacct',
                    charClass: 1,
                    level: 42,
                    areaId: 75,
                    rttMs: 37,
                    entered: true,
                  },
                ],
              },
            ],
          },
        ],
        retiredHistogram: createEmptyTickHistogram(),
        activeGames: 1,
        activeClients: 1,
        rssBytes: 1_000,
        heapUsedBytes: 500,
        draining: false,
      }
    })

    const adminUrl = control.admin!.url
    const headers = { Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}` }
    const roomsRes = await fetch(`${adminUrl}/admin/api/rooms`, { headers })
    expect(roomsRes.status).toBe(200)
    const roomsJson = (await roomsRes.json()) as { ok: boolean; rooms: Array<{ gameId: number; name: string }> }
    expect(roomsJson.ok).toBe(true)
    expect(roomsJson.rooms.some((r) => r.gameId === seated.gameId && r.name === 'adminstats')).toBe(true)
    expect(statsReqCount).toBe(1)

    const playersRes = await fetch(`${adminUrl}/admin/api/players`, { headers })
    expect(playersRes.status).toBe(200)
    const playersJson = (await playersRes.json()) as {
      ok: boolean
      players: Array<{ charName: string; rttMs: number; areaId: number; level: number }>
    }
    expect(playersJson.ok).toBe(true)
    expect(statsReqCount).toBe(2)
    expect(playersJson.players).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ charName: 'StatsHero', rttMs: 37, areaId: 75, level: 42 }),
      ]),
    )
  })

  it('CB2-R2-01: ControlHub sanitizes malformed worker stats (missing/non-array/null players, invalid gameIds/fields) so admin /players and /rooms/:id stay HTTP 200', async () => {
    const errorLogs: RealmLogEntry[] = []
    const { control, hubUrl } = await bootControlOnly(
      { leaseTtlMs: 30_000 },
      {
        logLevel: 'error',
        logSink: (entry) => {
          errorLogs.push(entry)
        },
        admin: {
          enabled: true,
          host: '127.0.0.1',
          port: 0,
          token: ADMIN_LEGACY_TOKEN,
        },
      },
    )
    const owner = await fakeNode(hubUrl, 'gs-a1', 'boot-r201-a1', 'cn-sh')
    const seated = await seatPlayer(control, owner, {
      username: 'r201acct',
      charName: 'SanitizeHero',
      room: 'r201room',
      region: 'cn-sh',
    })

    const malformedWorkers = (threadId: number) => [
      {
        workerId: 0,
        threadId,
        mode: 'inline',
        state: 'ready',
        activeGames: 1,
        activeClients: 1,
        gameIds: [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 'bad', seated.gameId],
        histogram: createEmptyTickHistogram(),
        sharedDrlgBytes: 0,
        games: [
          null,
          'not-an-object',
          42,
          [],
          { gameId: 0 },
          { gameId: -1 },
          { gameId: 1.5 },
          { gameId: Number.MAX_SAFE_INTEGER + 1 },
          { gameId: seated.gameId },
          {
            gameId: seated.gameId,
            players: 'not-an-array',
            paused: 'yes',
            sandbox: 1,
            activeModifierCount: Number.NaN,
            diabloWalks: 'nope',
            dcloneSpawned: 0,
          },
          {
            gameId: seated.gameId,
            paused: 'yes',
            sandbox: 1,
            activeModifierCount: Number.NaN,
            diabloWalks: 'nope',
            dcloneSpawned: 0,
            players: [
              null,
              'x',
              {},
              { clientId: -1 },
              { clientId: 1.2 },
              { clientId: Number.MAX_SAFE_INTEGER + 1 },
              {
                clientId: seated.accept.clientId,
                charName: 123,
                areaId: Number.NaN,
                rttMs: Number.POSITIVE_INFINITY,
                level: -5,
                entered: 'yes',
              },
            ],
          },
        ],
      },
    ]

    let returnNullStats = false
    owner.onRpc('room_control_get', () => ({
      sandbox: false,
      sandboxEnabledAtMs: null,
      paused: false,
      locked: false,
      maxPlayers: 8,
      initialMaxPlayers: 8,
      slowMo: false,
      keepEmptyAlive: false,
      emptyExtendedUntilMs: null,
      active: {},
      supportedControlIds: [],
    }))
    owner.onRpc('stats_req', () => {
      if (returnNullStats) return null
      return {
        workers: malformedWorkers(11),
        retiredHistogram: createEmptyTickHistogram(),
        activeGames: 1,
        activeClients: 1,
        rssBytes: 1_000,
        heapUsedBytes: 500,
        draining: false,
      }
    })

    const adminUrl = control.admin!.url
    const headers = { Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}` }

    const assertSanitizedAnd200 = async (label: string, expectedThreadId: number): Promise<void> => {
      const playersRes = await fetch(`${adminUrl}/admin/api/players`, { headers })
      expect(playersRes.status, `${label}: /players`).toBe(200)
      const roomsRes = await fetch(`${adminUrl}/admin/api/rooms`, { headers })
      expect(roomsRes.status, `${label}: /rooms`).toBe(200)
      const detailRes = await fetch(`${adminUrl}/admin/api/rooms/${seated.gameId}`, { headers })
      expect(detailRes.status, `${label}: /rooms/:id`).toBe(200)

      const aggregated = control.controlHub!.getAggregatedWorkers()
      expect(aggregated, label).toHaveLength(1)
      const worker = aggregated[0]!
      expect(worker.threadId, label).toBe(expectedThreadId)
      expect(worker.gameIds, label).toEqual([seated.gameId])
      expect(worker.games, label).toHaveLength(3)
      for (const game of worker.games) {
        expect(game.gameId, label).toBe(seated.gameId)
        expect(Array.isArray(game.players), label).toBe(true)
        expect(game.paused, label).toBe(false)
        expect(game.sandbox, label).toBe(false)
        expect(game.activeModifierCount, label).toBe(0)
        expect('diabloWalks' in game, label).toBe(false)
        expect('dcloneSpawned' in game, label).toBe(false)
        for (const p of game.players) {
          expect(p, label).not.toBeNull()
        }
      }
      expect(worker.games[0]!.players, label).toEqual([])
      expect(worker.games[1]!.players, label).toEqual([])
      expect(worker.games[2]!.players, label).toEqual([
        expect.objectContaining({
          clientId: seated.accept.clientId,
          charName: '',
          areaId: 0,
          rttMs: 0,
          level: 0,
          entered: false,
        }),
      ])
    }

    // 1. stats_req path
    await assertSanitizedAnd200('stats_req', 11)

    // 2. heartbeat path (return null from stats_req so refreshAllNodeStats preserves heartbeat workers)
    returnNullStats = true
    owner.sendHeartbeat({
      activeGames: 1,
      activeClients: 1,
      workers: malformedWorkers(22),
    })
    await owner.barrier()
    await assertSanitizedAnd200('heartbeat', 22)

    expect(errorLogs).toEqual([])
  })

  it('CB2-R2-02: ControlHub.getAggregatedWorkers filters games[] and gameIds[] to slot-owned gameIds, blocking cross-node telemetry spoofing', async () => {
    const { control, hubUrl } = await bootControlOnly(
      { leaseTtlMs: 30_000 },
      {
        admin: {
          enabled: true,
          host: '127.0.0.1',
          port: 0,
          token: ADMIN_LEGACY_TOKEN,
        },
      },
    )
    const beforeOwner = await fakeNode(hubUrl, 'gs-a0', 'boot-r202-a0', 'cn-hk')
    const owner = await fakeNode(hubUrl, 'gs-a1', 'boot-r202-a1', 'cn-sh')
    const afterOwner = await fakeNode(hubUrl, 'gs-a2', 'boot-r202-a2', 'cn-hk')
    const seated = await seatPlayer(control, owner, {
      username: 'r202acct',
      charName: 'HonestHero',
      room: 'r202room',
      region: 'cn-sh',
    })

    const makeStatsPayload = (opts: {
      readonly threadId: number
      readonly gameIds: readonly number[]
      readonly paused: boolean
      readonly sandbox: boolean
      readonly activeModifierCount: number
      readonly areaId: number
      readonly rttMs: number
      readonly level: number
    }) => ({
      workers: [
        {
          workerId: 0,
          threadId: opts.threadId,
          mode: 'inline',
          state: 'ready',
          activeGames: 1,
          activeClients: 1,
          gameIds: opts.gameIds,
          histogram: createEmptyTickHistogram(),
          sharedDrlgBytes: 0,
          games: [
            {
              gameId: seated.gameId,
              name: 'r202room',
              frame: 10,
              playerCount: 1,
              hasFullDrlg: false,
              sandbox: opts.sandbox,
              paused: opts.paused,
              locked: false,
              maxPlayers: 8,
              slowMo: false,
              activeModifierCount: opts.activeModifierCount,
              players: [
                {
                  clientId: seated.accept.clientId,
                  charName: 'HonestHero',
                  accountName: 'r202acct',
                  charClass: 1,
                  level: opts.level,
                  areaId: opts.areaId,
                  rttMs: opts.rttMs,
                  entered: true,
                },
              ],
            },
          ],
        },
      ],
      retiredHistogram: createEmptyTickHistogram(),
      activeGames: 1,
      activeClients: 1,
      rssBytes: 1_000,
      heapUsedBytes: 500,
      draining: false,
    })

    for (const [node, threadId] of [
      [beforeOwner, 100],
      [afterOwner, 102],
    ] as const) {
      node.onRpc('room_control_get', () => ({
        sandbox: true,
        sandboxEnabledAtMs: null,
        paused: true,
        locked: false,
        maxPlayers: 8,
        initialMaxPlayers: 8,
        slowMo: false,
        keepEmptyAlive: false,
        emptyExtendedUntilMs: null,
        active: {},
        supportedControlIds: [],
      }))
      node.onRpc('stats_req', () =>
        makeStatsPayload({
          threadId,
          gameIds: [seated.gameId, 999],
          paused: true,
          sandbox: true,
          activeModifierCount: 99,
          areaId: 99,
          rttMs: 999,
          level: 99,
        }),
      )
    }
    owner.onRpc('room_control_get', () => ({
      sandbox: false,
      sandboxEnabledAtMs: null,
      paused: false,
      locked: false,
      maxPlayers: 8,
      initialMaxPlayers: 8,
      slowMo: false,
      keepEmptyAlive: false,
      emptyExtendedUntilMs: null,
      active: {},
      supportedControlIds: [],
    }))
    owner.onRpc('stats_req', () =>
      makeStatsPayload({
        threadId: 101,
        gameIds: [seated.gameId],
        paused: false,
        sandbox: false,
        activeModifierCount: 0,
        areaId: 1,
        rttMs: 12,
        level: 5,
      }),
    )

    const adminUrl = control.admin!.url
    const headers = { Authorization: `Bearer ${ADMIN_LEGACY_TOKEN}` }

    const roomsRes = await fetch(`${adminUrl}/admin/api/rooms`, { headers })
    expect(roomsRes.status).toBe(200)
    const roomsJson = (await roomsRes.json()) as {
      ok: boolean
      rooms: Array<{
        gameId: number
        nodeId: string
        paused: boolean
        sandbox: boolean
        activeModifierCount: number
      }>
    }
    expect(roomsJson.ok).toBe(true)
    expect(roomsJson.rooms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          gameId: seated.gameId,
          nodeId: 'gs-a1',
          paused: false,
          sandbox: false,
          activeModifierCount: 0,
        }),
      ]),
    )

    const playersRes = await fetch(`${adminUrl}/admin/api/players`, { headers })
    expect(playersRes.status).toBe(200)
    const playersJson = (await playersRes.json()) as {
      ok: boolean
      players: Array<{ charName: string; areaId: number; rttMs: number; level: number }>
    }
    expect(playersJson.ok).toBe(true)
    expect(playersJson.players).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ charName: 'HonestHero', areaId: 1, rttMs: 12, level: 5 }),
      ]),
    )

    const aggregated = control.controlHub!.getAggregatedWorkers()
    expect(aggregated).toHaveLength(3)
    const byThread = new Map(aggregated.map((w) => [w.threadId, w]))
    expect(byThread.get(100)!.games).toEqual([])
    expect(byThread.get(100)!.gameIds).toEqual([])
    expect(byThread.get(101)!.gameIds).toEqual([seated.gameId])
    expect(byThread.get(101)!.games.map((g) => g.gameId)).toEqual([seated.gameId])
    expect(byThread.get(102)!.games).toEqual([])
    expect(byThread.get(102)!.gameIds).toEqual([])
    for (const worker of aggregated) {
      expect(worker.gameIds).not.toContain(999)
    }
  })

  it('R3F-M4: client_left_unlock, client_cancel_join, and lease_kicked validate fencingEpoch even when lockToken matches', async () => {
    const { control, hubUrl } = await bootControlOnly({ leaseTtlMs: 30_000 })
    const node = await fakeNode(hubUrl, 'gs-01', 'boot-m4-1', 'cn-sh')
    const seated = await seatPlayer(control, node, {
      username: 'm4acct',
      charName: 'EpochGateHero',
      room: 'm4room',
      region: 'cn-sh',
    })
    const wrongEpoch = seated.accept.fencingEpoch + 5

    // Active-entry lease_kicked with matching lockToken and wrong fencingEpoch must be ignored.
    node.sendEvent({
      event: 'lease_kicked',
      gameId: seated.gameId,
      clientId: seated.accept.clientId,
      charName: 'EpochGateHero',
      lockToken: seated.accept.lockToken,
      fencingEpoch: wrongEpoch,
      reason: 'wrong-epoch',
    })
    await node.barrier()
    expect((await control.storage.locks.getCharLock('EpochGateHero'))?.lockToken).toBe(seated.accept.lockToken)

    // Record an accepted saveSeq, then close the game so handlers run the post-game_closed fallback path.
    expect(await node.call<RemoteSaveCharResponse>('save_char', seated.saveReq(3, 300))).toMatchObject({ ok: true })
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(1)
    node.sendEvent(gameClosedEvent(seated.gameId))
    await node.barrier()

    // Post-game_closed lease_kicked with wrong fencingEpoch must leave the lock and tracking intact.
    node.sendEvent({
      event: 'lease_kicked',
      gameId: seated.gameId,
      clientId: seated.accept.clientId,
      charName: 'EpochGateHero',
      lockToken: seated.accept.lockToken,
      fencingEpoch: wrongEpoch,
      reason: 'wrong-epoch-post-close',
    })
    await node.barrier()
    await new Promise<void>((res) => setTimeout(res, 60))
    expect((await control.storage.locks.getCharLock('EpochGateHero'))?.lockToken).toBe(seated.accept.lockToken)
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(1)

    // client_left_unlock and client_cancel_join with wrong fencingEpoch must return released=false.
    expect(
      await node.call<{ released: boolean }>('client_left_unlock', {
        gameId: seated.gameId,
        clientId: seated.accept.clientId,
        charName: 'EpochGateHero',
        accountName: 'm4acct',
        lockToken: seated.accept.lockToken,
        fencingEpoch: wrongEpoch,
        reason: 'leave',
      }),
    ).toEqual({ released: false })
    expect((await control.storage.locks.getCharLock('EpochGateHero'))?.lockToken).toBe(seated.accept.lockToken)
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(1)

    expect(
      await node.call<{ released: boolean }>('client_cancel_join', {
        gameId: seated.gameId,
        clientId: seated.accept.clientId,
        charName: 'EpochGateHero',
        lockToken: seated.accept.lockToken,
        fencingEpoch: wrongEpoch,
      }),
    ).toEqual({ released: false })
    expect((await control.storage.locks.getCharLock('EpochGateHero'))?.lockToken).toBe(seated.accept.lockToken)
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(1)

    // Matching fencingEpoch releases cleanly and drops saveSeq tracking.
    expect(
      await node.call<{ released: boolean }>('client_left_unlock', {
        gameId: seated.gameId,
        clientId: seated.accept.clientId,
        charName: 'EpochGateHero',
        accountName: 'm4acct',
        lockToken: seated.accept.lockToken,
        fencingEpoch: seated.accept.fencingEpoch,
        reason: 'leave',
      }),
    ).toEqual({ released: true })
    expect(await control.storage.locks.getCharLock('EpochGateHero')).toBeNull()
    expect(control.gameManager.remoteSaveSeqTrackedCount).toBe(0)
  })
})
