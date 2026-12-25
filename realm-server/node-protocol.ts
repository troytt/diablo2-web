/**
 * Typed JSON-over-WebSocket wire protocol & mutual HMAC-SHA256 authentication helpers between
 * Control Plane (`ControlHub`) and stateless Game Nodes (`GameNodeAgent`)
 * (`realm-server/node-protocol.ts`, SPEC_2212 §4.3).
 *
 * Security invariants:
 * - Mutual HMAC-SHA256 challenge-response handshake (`auth_challenge` -> `node_register` ->
 *   `register_ok` / `register_err`) verified strictly via constant-time `timingSafeEqual`.
 * - Single-use 32-byte random nonce per connection + 5-minute clock-skew bound.
 * - Independent monotonic `reqId` namespaces per direction (`rpc_req`/`rpc_res` for
 *   Control Plane -> Game Node; `node_rpc_req`/`node_rpc_res` for Game Node -> Control Plane).
 * - Strict 2 MiB maximum frame payload bound (`MAX_CLUSTER_FRAME_BYTES`).
 * - Typed error marshaling preserving `RoomControlError` and `RealmDomainError` semantics
 *   without leaking stack traces or filesystem paths.
 *
 * Strictly erasable TypeScript; imports only `node:*`, `ws`, `src/netproto/index.ts`,
 * `src/server-host/index.ts`, and relative `realm-server` modules (Boundary Rule 13).
 */

import {
  X509Certificate,
  createHmac,
  createPrivateKey,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createSecureContext } from 'node:tls'
import type { RawData } from 'ws'
import type { CharClassId, RealmGameHelloC2s } from '../src/netproto/index.ts'
import {
  RealmDomainError,
  RoomControlError,
  type D2gsRealmCloseGameInfo113c,
  type D2gsRealmEnterGameInfo113c,
  type D2gsRealmLadderUpdateInfo113c,
  type D2gsRealmLeaveGameInfo113c,
  type D2gsRealmLevelUpInfo113c,
  type RealmDomainErrorCode,
  type RealmFileTime113c,
  type RealmSaveReason,
  type RoomControlCommand,
  type RoomControlErrorCode,
  type RoomControlExecuteResult,
  type RoomControlSnapshot,
} from '../src/server-host/index.ts'
import {
  CLUSTER_NODE_ID_PATTERN,
  CLUSTER_REGION_PATTERN,
  type RealmWorkerMode,
} from './config.ts'
import { SYNTHETIC_DRLG_HASH } from './drlg-loader.ts'
import type { AssignedGameResult, WorkerCrashEvent } from './scheduler.ts'
import type {
  TickLatencyHistogramSnapshot,
  WorkerCreateGamePayload,
  WorkerInGameWhisperEvent,
  WorkerSojSoldEvent,
  WorkerStatsSnapshot,
  WorkerWorldEventSojNotifyResult,
  WorkerWorldEventTriggerDcloneResult,
} from './worker-protocol.ts'

// ─── Protocol Constants & Close Codes ────────────────────────────────────────

export const CLUSTER_PROTOCOL_VERSION = 1
export const CLUSTER_NODE_ID_RE = CLUSTER_NODE_ID_PATTERN
export const CLUSTER_REGION_RE = CLUSTER_REGION_PATTERN
export const CLUSTER_BOOT_ID_RE = /^[A-Za-z0-9._:-]{4,128}$/
export const MAX_CLUSTER_FRAME_BYTES = 2 * 1024 * 1024
export const CLUSTER_AUTH_TIMEOUT_MS = 5_000
export const MAX_CLUSTER_AUTH_SKEW_MS = 300_000
export const CLUSTER_NONCE_BYTES = 32

export const CLUSTER_CLOSE_SHUTDOWN = 1001
export const CLUSTER_CLOSE_AUTH_FAILED = 4001
export const CLUSTER_CLOSE_PROTOCOL_ERROR = 4002
export const CLUSTER_CLOSE_DRLG_MISMATCH = 4003
export const CLUSTER_CLOSE_REPLACED = 4004
export const CLUSTER_CLOSE_HEARTBEAT_TIMEOUT = 4005

export const HEX_64_RE = /^[0-9a-f]{64}$/i
const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/
const NODE_MAC_DOMAIN = 'd2realm-cluster-v1'
const SERVER_ACK_MAC_DOMAIN = 'd2realm-cluster-ack-v1'

const ROOM_CONTROL_ERROR_CODES = new Set<RoomControlErrorCode>([
  'SANDBOX_REQUIRED',
  'SANDBOX_IRREVERSIBLE',
  'CONFIRMATION_REQUIRED',
  'CONTROL_NOT_IMPLEMENTED',
  'INSUFFICIENT_PERMISSION',
])

const KNOWN_REALM_DOMAIN_ERROR_CODES = new Set<RealmDomainErrorCode>([
  'ACCOUNT_ALREADY_EXISTS',
  'ACCOUNT_TOO_SHORT',
  'INVALID_ACCOUNT_NAME',
  'INVALID_PASSWORD',
  'INVALID_CREDENTIALS',
  'ACCOUNT_NOT_FOUND',
  'ACCOUNT_BANNED',
  'UNAUTHENTICATED',
  'SESSION_EXPIRED',
  'FORBIDDEN',
  'CHARACTER_ALREADY_EXISTS',
  'INVALID_CHARACTER_NAME',
  'INVALID_CHARACTER_CLASS',
  'CHARACTER_NOT_FOUND',
  'CHARACTER_LIMIT_REACHED',
  'CHARACTER_ALREADY_EXPANSION',
  'CHARACTER_LOCKED',
  'CHARACTER_DEAD',
  'CORRUPT_SAVE',
  'BACKUP_NOT_FOUND',
  'LOCK_TOKEN_MISMATCH',
  'STALE_EPOCH',
  'GAME_ALREADY_EXISTS',
  'INVALID_GAME_NAME',
  'GAME_NOT_FOUND',
  'GAME_FULL',
  'GAME_WRONG_PASSWORD',
  'GAME_LEVEL_RESTRICTION',
  'GAME_DIFFICULTY_LOCKED',
  'GAME_HARDCORE_MISMATCH',
  'GAME_EXPANSION_MISMATCH',
  'GAME_LADDER_MISMATCH',
  'INVALID_GAME_TICKET',
  'GAME_TICKET_EXPIRED',
  'FRIEND_LIMIT_REACHED',
  'FRIEND_ALREADY_ADDED',
  'FRIEND_NOT_FOUND',
  'SQUELCH_LIMIT_REACHED',
  'SQUELCH_ALREADY_ADDED',
  'SQUELCH_NOT_FOUND',
  'SERVER_FULL',
  'BAD_REQUEST',
  'STORAGE_ERROR',
  'INTERNAL_ERROR',
])

// ─── Validators & Constant-Time HMAC Helpers ─────────────────────────────────

export function isValidClusterNodeId(value: unknown): value is string {
  return typeof value === 'string' && CLUSTER_NODE_ID_RE.test(value)
}

export function isValidClusterRegion(value: unknown): value is string {
  return typeof value === 'string' && CLUSTER_REGION_RE.test(value)
}

export function isValidClusterBootId(value: unknown): value is string {
  return typeof value === 'string' && CLUSTER_BOOT_ID_RE.test(value)
}

export function isValidDrlgHash(value: unknown): value is string {
  return typeof value === 'string' && (value === SYNTHETIC_DRLG_HASH || LOWER_HEX_64_RE.test(value))
}

export function generateClusterNonce(): string {
  return randomBytes(CLUSTER_NONCE_BYTES).toString('hex')
}

export interface NodeRegisterMacInput {
  readonly nonce: string
  readonly nodeId: string
  readonly nodeBootId: string
  readonly region: string
  readonly drlgHash: string
  readonly clientTimeMs: number
}

export interface ServerAckMacInput {
  readonly nonce: string
  readonly nodeId: string
  readonly clusterBootId: string
}

export function computeNodeRegisterMac(secret: string, params: NodeRegisterMacInput): string {
  const payload =
    `${NODE_MAC_DOMAIN}\0${params.nonce}\0${params.nodeId}\0${params.nodeBootId}` +
    `\0${params.region}\0${params.drlgHash}\0${String(params.clientTimeMs)}`
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex')
}

export function verifyNodeRegisterMac(
  secret: string,
  params: NodeRegisterMacInput,
  presentedMac: unknown,
): boolean {
  if (typeof presentedMac !== 'string' || !HEX_64_RE.test(presentedMac)) {
    return false
  }
  const expectedBuf = Buffer.from(computeNodeRegisterMac(secret, params), 'hex')
  const actualBuf = Buffer.from(presentedMac, 'hex')
  if (expectedBuf.byteLength !== actualBuf.byteLength) return false
  return timingSafeEqual(expectedBuf, actualBuf)
}

export function computeServerAckMac(secret: string, params: ServerAckMacInput): string {
  const payload = `${SERVER_ACK_MAC_DOMAIN}\0${params.nonce}\0${params.nodeId}\0${params.clusterBootId}`
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex')
}

export function verifyServerAckMac(
  secret: string,
  params: ServerAckMacInput,
  presentedMac: unknown,
): boolean {
  if (typeof presentedMac !== 'string' || !HEX_64_RE.test(presentedMac)) {
    return false
  }
  const expectedBuf = Buffer.from(computeServerAckMac(secret, params), 'hex')
  const actualBuf = Buffer.from(presentedMac, 'hex')
  if (expectedBuf.byteLength !== actualBuf.byteLength) return false
  return timingSafeEqual(expectedBuf, actualBuf)
}

// ─── Cluster Status Snapshot Types ───────────────────────────────────────────

export type ClusterNodeState = 'online' | 'draining' | 'offline'

export interface ClusterNodeStatusSnapshot {
  readonly nodeId: string
  readonly nodeBootId: string
  readonly region: string
  readonly state: ClusterNodeState
  readonly draining: boolean
  readonly drainReason: string | null
  readonly workerMode: RealmWorkerMode
  readonly drlgHash: string
  readonly maxGames: number
  readonly activeGames: number
  readonly activeClients: number
  readonly tickAvgMs: number
  readonly tickP95Ms: number
  readonly tickP99Ms: number
  readonly rssBytes: number
  readonly heapUsedBytes: number
  readonly connectedAt: number
  readonly lastHeartbeatAt: number
  readonly heartbeatAgeMs: number
  readonly offlineAt: number | null
}

// ─── Handshake Wire Messages ─────────────────────────────────────────────────

export interface ClusterAuthChallengeMessage {
  readonly type: 'auth_challenge'
  readonly protocolVersion: typeof CLUSTER_PROTOCOL_VERSION
  readonly nonce: string
  readonly serverTimeMs: number
}

export interface ClusterNodeRegisterMessage {
  readonly type: 'node_register'
  readonly protocolVersion: typeof CLUSTER_PROTOCOL_VERSION
  readonly nodeId: string
  readonly nodeBootId: string
  readonly region: string
  readonly maxGames: number
  readonly drlgHash: string
  readonly workerMode: RealmWorkerMode
  readonly clientTimeMs: number
  readonly mac: string
}

export interface ClusterRegisterOkMessage {
  readonly type: 'register_ok'
  readonly clusterBootId: string
  readonly nodeId: string
  readonly expectedDrlgHash: string
  readonly heartbeatIntervalMs: number
  readonly leaseTtlMs: number
  readonly leaseRenewIntervalMs: number
  readonly leaseSafetyMarginMs: number
  readonly enableBattleNetEvents: boolean
  readonly ladderSeasonStart: RealmFileTime113c
  readonly serverMac: string
}

export type ClusterRegisterErrCode =
  | 'AUTH_FAILED'
  | 'PROTOCOL_VERSION_MISMATCH'
  | 'CLOCK_SKEW'
  | 'DRLG_HASH_MISMATCH'
  | 'SYNTHETIC_WORLD_FORBIDDEN'
  | 'INVALID_REGISTER'
  | 'SERVER_SHUTTING_DOWN'

export interface ClusterRegisterErrMessage {
  readonly type: 'register_err'
  readonly code: ClusterRegisterErrCode
  readonly message: string
}

// ─── Control Plane -> Game Node RPCs ─────────────────────────────────────────

export interface ClusterNodeStatsResponse {
  readonly workers: readonly WorkerStatsSnapshot[]
  readonly retiredHistogram: TickLatencyHistogramSnapshot
  readonly activeGames: number
  readonly activeClients: number
  readonly rssBytes: number
  readonly heapUsedBytes: number
  readonly draining: boolean
}

export interface ControlToNodeRpcMap {
  readonly create_game: {
    readonly req: WorkerCreateGamePayload
    readonly res: AssignedGameResult
  }
  readonly end_game: {
    readonly req: {
      readonly gameId: number
      readonly saveReason?: RealmSaveReason | undefined
    }
    readonly res: {
      readonly closed: boolean
      readonly drainedSaves: number
    }
  }
  readonly kick_client: {
    readonly req: {
      readonly gameId: number
      readonly clientId: number
      readonly reason?: string | undefined
    }
    readonly res: {
      readonly kicked: boolean
    }
  }
  readonly broadcast_chat: {
    readonly req: {
      readonly gameId: number
      readonly clientId: number | 'all'
      readonly message: string
      readonly chatType?: number | undefined
      readonly color?: number | undefined
      readonly senderName?: string | undefined
    }
    readonly res: {
      readonly sent: number
    }
  }
  readonly save_all: {
    readonly req: {
      readonly gameId: number
    }
    readonly res: {
      readonly ok: true
      readonly savedCount?: number | undefined
    }
  }
  readonly room_control_get: {
    readonly req: {
      readonly gameId: number
    }
    readonly res: RoomControlSnapshot
  }
  readonly room_control_exec: {
    readonly req: {
      readonly gameId: number
      readonly command: RoomControlCommand
    }
    readonly res: RoomControlExecuteResult
  }
  readonly world_event_soj_notify: {
    readonly req: {
      readonly gameId: number
      readonly sojCount: number
      readonly emitS2c0x26: boolean
    }
    readonly res: WorkerWorldEventSojNotifyResult
  }
  readonly world_event_trigger_dclone: {
    readonly req: {
      readonly gameId: number
      readonly sojCount?: number | undefined
      readonly forceRearm?: boolean | undefined
      readonly emitS2c0x26: boolean
      readonly allowSandbox?: boolean | undefined
    }
    readonly res: WorkerWorldEventTriggerDcloneResult
  }
  readonly set_drain: {
    readonly req: {
      readonly enabled: boolean
      readonly reason?: string | null | undefined
    }
    readonly res: {
      readonly draining: boolean
    }
  }
  readonly stats_req: {
    readonly req: Readonly<Record<string, never>>
    readonly res: ClusterNodeStatsResponse
  }
}

export type ControlToNodeRpcMethod = keyof ControlToNodeRpcMap

export interface ControlToNodeRpcRequest<
  M extends ControlToNodeRpcMethod = ControlToNodeRpcMethod,
> {
  readonly type: 'rpc_req'
  readonly reqId: number
  readonly method: M
  readonly params: ControlToNodeRpcMap[M]['req']
}

export interface ClusterRpcErrorPayload {
  readonly code: string
  readonly message: string
  readonly httpStatus?: number | undefined
  readonly details?: Readonly<Record<string, string | number | boolean>> | undefined
}

export type ControlToNodeRpcResponse =
  | {
      readonly type: 'rpc_res'
      readonly reqId: number
      readonly ok: true
      readonly result: unknown
    }
  | ({
      readonly type: 'rpc_res'
      readonly reqId: number
      readonly ok: false
    } & ClusterRpcErrorPayload)

// ─── Game Node -> Control Plane RPCs ─────────────────────────────────────────

export interface RemoteJoinAcceptPayload {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly gameToken: number
  readonly playerData: number
  readonly lockToken: string
  readonly fencingEpoch: number
  readonly leaseExpiresAt: number
  readonly leaseTtlMs: number
  readonly playerInfoFileTime: RealmFileTime113c
  readonly d2sBase64: string
  readonly paused: boolean
  readonly sandbox: boolean
}

export interface RemoteSaveCharRequest {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly lockToken: string
  readonly fencingEpoch: number
  readonly saveSeq: number
  readonly reason: RealmSaveReason
  readonly d2sBase64: string
}

export type RemoteSaveCharResponse =
  | {
      readonly ok: true
      readonly backupVersionId?: string | null | undefined
      readonly suppressed?: boolean | undefined
      readonly superseded?: boolean | undefined
    }
  | {
      readonly ok: false
      readonly code: 'STALE_EPOCH' | 'LOCK_TOKEN_MISMATCH' | 'CORRUPT_SAVE' | 'STORAGE_ERROR'
      readonly message: string
    }

export interface RemoteRenewLeaseItem {
  readonly charName: string
  readonly lockToken: string
  readonly fencingEpoch: number
  readonly gameId: number
  readonly clientId: number
}

export interface RemoteRenewLeasesRequest {
  readonly leases: readonly RemoteRenewLeaseItem[]
}

export type RemoteRenewLeaseErrorCode =
  | 'STALE_EPOCH'
  | 'LOCK_MISSING'
  | 'LOCK_TOKEN_MISMATCH'
  | 'ADMIN_HOLD'
  | 'NODE_MISMATCH'

export interface RemoteRenewLeaseItemResult {
  readonly charName: string
  readonly ok: boolean
  readonly code?: RemoteRenewLeaseErrorCode | undefined
  readonly leaseExpiresAt?: number | undefined
  readonly leaseTtlMs?: number | undefined
}

export interface RemoteRenewLeasesResponse {
  readonly results: readonly RemoteRenewLeaseItemResult[]
  readonly serverTimeMs: number
}

export interface NodeToControlRpcMap {
  readonly validate_join_hello: {
    readonly req: {
      readonly hello: RealmGameHelloC2s
      readonly clientIp: string
    }
    readonly res: RemoteJoinAcceptPayload
  }
  readonly validate_resume_auth: {
    readonly req: {
      readonly sessionToken: string
    }
    readonly res: {
      readonly ok: true
      readonly accountName: string
    }
  }
  readonly save_char: {
    readonly req: RemoteSaveCharRequest
    readonly res: RemoteSaveCharResponse
  }
  readonly client_left_unlock: {
    readonly req: {
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly accountName: string
      readonly lockToken: string
      readonly fencingEpoch: number
      readonly reason?: string | undefined
    }
    readonly res: {
      readonly released: boolean
    }
  }
  readonly client_cancel_join: {
    readonly req: {
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly lockToken: string
      readonly fencingEpoch: number
    }
    readonly res: {
      readonly released: boolean
    }
  }
  readonly renew_leases: {
    readonly req: RemoteRenewLeasesRequest
    readonly res: RemoteRenewLeasesResponse
  }
}

export type NodeToControlRpcMethod = keyof NodeToControlRpcMap

export interface NodeToControlRpcRequest<
  M extends NodeToControlRpcMethod = NodeToControlRpcMethod,
> {
  readonly type: 'node_rpc_req'
  readonly reqId: number
  readonly method: M
  readonly params: NodeToControlRpcMap[M]['req']
}

export type NodeToControlRpcResponse =
  | {
      readonly type: 'node_rpc_res'
      readonly reqId: number
      readonly ok: true
      readonly result: unknown
    }
  | ({
      readonly type: 'node_rpc_res'
      readonly reqId: number
      readonly ok: false
    } & ClusterRpcErrorPayload)

// ─── Game Node -> Control Plane One-Way Events ───────────────────────────────

export interface NodeHeartbeatEventPayload {
  readonly event: 'heartbeat'
  readonly activeGames: number
  readonly activeClients: number
  readonly draining: boolean
  readonly rssBytes: number
  readonly heapUsedBytes: number
  readonly tickAvgMs: number
  readonly tickP95Ms: number
  readonly tickP99Ms: number
  readonly workers: readonly WorkerStatsSnapshot[]
  readonly retiredHistogram: TickLatencyHistogramSnapshot
}

export interface NodeInGameWhisperEventPayload extends WorkerInGameWhisperEvent {
  readonly event: 'ingame_whisper'
  readonly clientIp: string
}

export type NodeToControlEventPayload =
  | NodeHeartbeatEventPayload
  | {
      readonly event: 'enter_game'
      readonly workerId: number
      readonly gameId: number
      readonly clientId: number
      readonly accountName: string
      readonly areaId: number
      readonly info: D2gsRealmEnterGameInfo113c
    }
  | {
      readonly event: 'leave_game'
      readonly workerId: number
      readonly gameId: number
      readonly info: D2gsRealmLeaveGameInfo113c
    }
  | {
      readonly event: 'update_ladder'
      readonly workerId: number
      readonly gameId: number
      readonly info: D2gsRealmLadderUpdateInfo113c
    }
  | {
      readonly event: 'level_up'
      readonly workerId: number
      readonly gameId: number
      readonly info: D2gsRealmLevelUpInfo113c
    }
  | {
      readonly event: 'save_unchanged'
      readonly workerId: number
      readonly gameId: number
      readonly charName: string
      readonly accountName: string
    }
  | {
      readonly event: 'game_closed'
      readonly workerId: number
      readonly gameId: number
      readonly info: D2gsRealmCloseGameInfo113c
    }
  | {
      readonly event: 'room_control_state'
      readonly gameId: number
      readonly paused: boolean
      readonly sandbox: boolean
      readonly locked?: boolean | undefined
      readonly maxPlayers?: number | undefined
      readonly slowMo?: boolean | undefined
    }
  | ({ readonly event: 'world_event_soj_sold' } & WorkerSojSoldEvent)
  | NodeInGameWhisperEventPayload
  | ({ readonly event: 'worker_crash' } & WorkerCrashEvent)
  | {
      readonly event: 'lease_kicked'
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly lockToken: string
      readonly fencingEpoch: number
      readonly reason: string
    }

export interface NodeToControlEventMessage {
  readonly type: 'node_event'
  readonly payload: NodeToControlEventPayload
}

export type ClusterWireMessage =
  | ClusterAuthChallengeMessage
  | ClusterNodeRegisterMessage
  | ClusterRegisterOkMessage
  | ClusterRegisterErrMessage
  | ControlToNodeRpcRequest
  | ControlToNodeRpcResponse
  | NodeToControlRpcRequest
  | NodeToControlRpcResponse
  | NodeToControlEventMessage

// ─── Frame Encoding, Decoding & Error Marshaling ─────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function encodeClusterMessage(msg: ClusterWireMessage): string {
  const json = JSON.stringify(msg)
  const byteLen = Buffer.byteLength(json, 'utf8')
  if (byteLen > MAX_CLUSTER_FRAME_BYTES) {
    throw new RangeError(
      `Cluster frame byte length ${byteLen} exceeds MAX_CLUSTER_FRAME_BYTES (${MAX_CLUSTER_FRAME_BYTES})`,
    )
  }
  return json
}

export function parseClusterMessage(data: RawData): ClusterWireMessage | null {
  let rawText: string
  if (typeof data === 'string') {
    if (Buffer.byteLength(data, 'utf8') > MAX_CLUSTER_FRAME_BYTES) return null
    rawText = data
  } else if (Buffer.isBuffer(data)) {
    if (data.byteLength > MAX_CLUSTER_FRAME_BYTES) return null
    rawText = data.toString('utf8')
  } else if (Array.isArray(data)) {
    let total = 0
    for (let i = 0; i < data.length; i++) {
      total += data[i]!.byteLength
      if (total > MAX_CLUSTER_FRAME_BYTES) return null
    }
    rawText = Buffer.concat(data, total).toString('utf8')
  } else {
    if (data.byteLength > MAX_CLUSTER_FRAME_BYTES) return null
    rawText = Buffer.from(data).toString('utf8')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed) || typeof parsed.type !== 'string') {
    return null
  }
  return parsed as unknown as ClusterWireMessage
}

function sanitizeRpcDetails(
  raw: unknown,
): Readonly<Record<string, string | number | boolean>> | undefined {
  if (!isPlainRecord(raw)) return undefined
  const out: Record<string, string | number | boolean> = {}
  let count = 0
  for (const [key, val] of Object.entries(raw)) {
    if (count >= 16) break
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val
      count++
    }
  }
  return count > 0 ? out : undefined
}

export function serializeClusterRpcError(err: unknown): ClusterRpcErrorPayload {
  if (err instanceof RoomControlError) {
    const details = sanitizeRpcDetails(err.details)
    return {
      code: err.code,
      message: err.message,
      httpStatus: err.httpStatus,
      ...(details !== undefined ? { details } : {}),
    }
  }
  if (err instanceof RealmDomainError) {
    const details = sanitizeRpcDetails(err.details)
    return {
      code: err.code,
      message: err.message,
      httpStatus: err.httpStatus,
      ...(details !== undefined ? { details } : {}),
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return {
    code: 'INTERNAL_ERROR',
    message,
    httpStatus: 500,
  }
}

export function deserializeClusterRpcError(payload: ClusterRpcErrorPayload): Error {
  const httpStatus =
    typeof payload.httpStatus === 'number' &&
    Number.isInteger(payload.httpStatus) &&
    payload.httpStatus >= 400 &&
    payload.httpStatus <= 599
      ? payload.httpStatus
      : 500
  const message = typeof payload.message === 'string' && payload.message.length > 0
    ? payload.message
    : 'Cluster RPC failed'
  const details = sanitizeRpcDetails(payload.details)
  if (ROOM_CONTROL_ERROR_CODES.has(payload.code as RoomControlErrorCode)) {
    return new RoomControlError(
      payload.code as RoomControlErrorCode,
      message,
      httpStatus,
      details,
    )
  }
  if (KNOWN_REALM_DOMAIN_ERROR_CODES.has(payload.code as RealmDomainErrorCode)) {
    return new RealmDomainError(
      payload.code as RealmDomainErrorCode,
      message,
      httpStatus,
      details,
    )
  }
  return new RealmDomainError('INTERNAL_ERROR', message, httpStatus, {
    ...(details ?? {}),
    apiCode: payload.code,
  })
}


// ─── Cluster Link TLS Material (fail-closed startup validation) ─────────────────

export type ClusterTlsPem = string | Buffer

/**
 * Reads one TLS file of the cluster link. `setting` is the config path shown to the operator
 * (for example `cluster.clientTls.certPath`). Throws a `RangeError` naming the setting and the
 * OS error code; file contents and paths are never included.
 */
export function readClusterTlsFile(path: string, setting: string): Buffer {
  try {
    return readFileSync(path)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    throw new RangeError(
      `Invalid config.${setting}: cannot read file (${typeof code === 'string' ? code : 'read error'})`,
    )
  }
}

const PEM_CERTIFICATE_BLOCK_RE =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g

/**
 * Validates cluster link TLS material before any socket is opened, so a malformed, empty or
 * mismatched certificate, key or CA bundle is a clear startup error instead of a silently
 * ignored CA or an endless handshake failure. Each entry carries the config path used in the
 * error message. Throws `RangeError`; never echoes key or certificate contents.
 */
export function assertClusterTlsMaterial(material: {
  readonly ca?: { readonly pem: ClusterTlsPem; readonly setting: string } | undefined
  readonly cert?: { readonly pem: ClusterTlsPem; readonly setting: string } | undefined
  readonly key?: { readonly pem: ClusterTlsPem; readonly setting: string } | undefined
}): void {
  const { ca, cert, key } = material
  if (ca !== undefined) {
    const text = typeof ca.pem === 'string' ? ca.pem : ca.pem.toString('latin1')
    const blocks = text.match(PEM_CERTIFICATE_BLOCK_RE) ?? []
    if (blocks.length === 0) {
      throw new RangeError(`Invalid config.${ca.setting}: no PEM certificate found`)
    }
    for (const block of blocks) {
      try {
        new X509Certificate(block)
      } catch {
        throw new RangeError(`Invalid config.${ca.setting}: contains a malformed PEM certificate`)
      }
    }
  }
  let parsedCert: X509Certificate | null = null
  if (cert !== undefined) {
    try {
      parsedCert = new X509Certificate(cert.pem)
    } catch {
      throw new RangeError(`Invalid config.${cert.setting}: not a valid PEM certificate`)
    }
  }
  if (key !== undefined) {
    let parsedKey
    try {
      parsedKey = createPrivateKey(key.pem)
    } catch {
      throw new RangeError(
        `Invalid config.${key.setting}: not a valid unencrypted PEM private key`,
      )
    }
    if (parsedCert !== null && cert !== undefined && !parsedCert.checkPrivateKey(parsedKey)) {
      throw new RangeError(
        `Invalid config.${key.setting}: private key does not match the certificate in ${cert.setting}`,
      )
    }
  }
  try {
    createSecureContext({
      ...(ca !== undefined ? { ca: ca.pem } : {}),
      ...(cert !== undefined ? { cert: cert.pem } : {}),
      ...(key !== undefined ? { key: key.pem } : {}),
    })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    const settings = [ca, cert, key]
      .filter((m) => m !== undefined)
      .map((m) => m.setting)
      .join(', ')
    throw new RangeError(
      `Invalid config (${settings}): TLS material rejected (${typeof code === 'string' ? code : 'TLS error'})`,
    )
  }
}
