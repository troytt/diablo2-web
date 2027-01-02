/**
 * Shared Modern Online Realm API contracts (`/api/v1/*`, `/ws/chat`, `/ws/game`).
 *
 * Pure ES2022 module: zero `node:*` imports, zero `src/common/` imports, and zero ambient DOM
 * globals (`tsconfig.netproto.json` compiles with `lib: ["ES2022"]`, `types: []`).
 */

import type { Clock } from '../core/clock.ts'
import { ProtocolError } from '../core/errors.ts'
import type { PacketTap } from '../core/packet-tap.ts'
import type { TextEncoding } from '../core/text-codec.ts'
import type { CharClassId, ItemDataTables } from '../domain/ids.ts'
import type {
  CharSummary,
  ChatEvent,
  GameInfoDetail,
  GameListEntry,
  RealmInfo,
} from '../domain/lobby.ts'

// ─── Structural Runtime Interfaces (Zero DOM Globals) ────────────────────────

export interface RealmFetchRequestInit {
  readonly method?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: string | undefined
}

export interface RealmFetchResponseLike {
  readonly ok: boolean
  readonly status: number
  text(): Promise<string>
  json?(): Promise<unknown>
}

export type RealmFetchFn = (
  url: string,
  init?: RealmFetchRequestInit,
) => Promise<RealmFetchResponseLike>

export interface RealmWebSocketLike {
  binaryType: string
  readonly readyState: number
  readonly bufferedAmount?: number | undefined
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { readonly data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
}

export type RealmWebSocketCtor = new (
  url: string,
  protocols?: string | string[],
) => RealmWebSocketLike

// ─── Error Codes & Envelopes ─────────────────────────────────────────────────

export type RealmApiErrorCode =
  | 'ACCOUNT_ALREADY_EXISTS'
  | 'ACCOUNT_TOO_SHORT'
  | 'INVALID_ACCOUNT_NAME'
  | 'ACCOUNT_BANNED_WORD'
  | 'INVALID_PASSWORD'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_BANNED'
  | 'UNAUTHENTICATED'
  | 'SESSION_EXPIRED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'REALM_NOT_FOUND'
  | 'REALM_UNAVAILABLE'
  | 'CHARACTER_ALREADY_EXISTS'
  | 'INVALID_CHARACTER_NAME'
  | 'CHARACTER_NOT_FOUND'
  | 'CHARACTER_LIMIT_REACHED'
  | 'CHARACTER_ALREADY_EXPANSION'
  | 'CHARACTER_LOCKED'
  | 'CHAR_LOCKED'
  | 'CHAR_ONLINE'
  | 'CHARACTER_DEAD'
  | 'CHARACTER_NOT_SELECTED'
  | 'GAME_ALREADY_EXISTS'
  | 'INVALID_GAME_NAME'
  | 'GAME_NOT_FOUND'
  | 'GAME_FULL'
  | 'GAME_WRONG_PASSWORD'
  | 'GAME_LEVEL_RESTRICTION'
  | 'GAME_MODE_MISMATCH'
  | 'GAME_DIFFICULTY_LOCKED'
  | 'GAME_HARDCORE_MISMATCH'
  | 'GAME_EXPANSION_MISMATCH'
  | 'GAME_LADDER_MISMATCH'
  | 'GAME_VERSION_MISMATCH'
  | 'INVALID_GAME_TICKET'
  | 'GAME_TICKET_EXPIRED'
  | 'GAME_CREATE_FAILED'
  | 'GAME_JOIN_FAILED'
  | 'FRIEND_LIMIT_REACHED'
  | 'FRIEND_ALREADY_ADDED'
  | 'FRIEND_NOT_FOUND'
  | 'SQUELCH_LIMIT_REACHED'
  | 'SQUELCH_ALREADY_ADDED'
  | 'SQUELCH_NOT_FOUND'
  | 'SERVER_DOWN'
  | 'SERVER_FULL'
  | 'PAYLOAD_TOO_LARGE'
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INTERNAL_ERROR'
  | 'PROTOCOL_ERROR'
  | 'RESUME_INVALID'
  | 'RESUME_EXPIRED'
  | 'RESUME_BUFFER_OVERFLOW'

export interface RealmApiErrorResponse {
  readonly ok: false
  readonly code: RealmApiErrorCode | (string & {})
  readonly message: string
  readonly retryAfterMs?: number | undefined
  readonly nameSuggestion?: string | undefined
}

export type RealmApiSuccessResponse<T extends object> = { readonly ok: true } & T

export type RealmApiResponse<T extends object> =
  | RealmApiSuccessResponse<T>
  | RealmApiErrorResponse

export interface RealmApiErrorOptions {
  readonly retryAfterMs?: number | undefined
  readonly nameSuggestion?: string | undefined
  readonly endpoint?: string | undefined
}

export class RealmApiError extends Error {
  override readonly name = 'RealmApiError'
  readonly code: RealmApiErrorCode | (string & {})
  readonly status: number
  readonly retryAfterMs?: number | undefined
  readonly nameSuggestion?: string | undefined
  readonly endpoint?: string | undefined

  constructor(
    code: RealmApiErrorCode | (string & {}),
    message: string,
    status: number,
    options?: RealmApiErrorOptions,
  ) {
    super(message || code)
    this.code = code
    this.status = status
    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs
    }
    if (options?.nameSuggestion !== undefined) {
      this.nameSuggestion = options.nameSuggestion
    }
    if (options?.endpoint !== undefined) {
      this.endpoint = options.endpoint
    }
  }
}

// ─── HTTP JSON Contracts (`/api/v1/*`) ───────────────────────────────────────

export interface RealmAccountInfo {
  readonly id?: string | undefined
  readonly username: string
  readonly createdAt?: number | string | undefined
  readonly lastLoginAt?: number | string | undefined
  readonly flags?: number | undefined
  readonly role?: string | undefined
}

export interface RealmRegisterRequest {
  readonly username: string
  readonly password: string
}

export interface RealmRegisterResponse {
  readonly account: RealmAccountInfo
}

export interface RealmLoginRequest {
  readonly username: string
  readonly password: string
}

export interface RealmLoginResponse {
  readonly sessionToken: string
  readonly expiresAt: number
  readonly account: RealmAccountInfo
  readonly upgradedFromLegacyHash?: boolean | undefined
}

export interface RealmLogoutResponse {
  readonly ok?: true | undefined
}

export interface RealmChangePasswordRequest {
  readonly currentPassword: string
  readonly newPassword: string
  readonly keepCurrentSession?: boolean | undefined
}

export interface RealmChangePasswordResponse {
  readonly account: RealmAccountInfo
  readonly revokedSessions: number
  readonly closedChatSockets: number
  readonly currentSessionRevoked: boolean
  readonly upgradedFromLegacyHash?: boolean | undefined
}

export interface RealmListRealmsResponse {
  readonly realms: readonly RealmInfo[]
}

export interface RealmCharacterSummaryJson {
  readonly name: string
  readonly charClass: CharClassId
  readonly level: number
  readonly hardcore: boolean
  readonly dead: boolean
  readonly expansion: boolean
  readonly ladder: boolean
  readonly act: number
  readonly difficulty: 0 | 1 | 2
  readonly progression?: number | undefined
  readonly expiresAt: number
  /** Base64-encoded 9-byte equipment graphics component slice. */
  readonly equipmentGraphics: string
  /** Base64-encoded raw 1.13c character stat string bytes. */
  readonly rawStatString: string
}

export interface RealmListCharactersResponse {
  readonly characters: readonly RealmCharacterSummaryJson[]
}

export interface RealmCreateCharacterRequest {
  readonly name: string
  readonly classId: CharClassId
  readonly expansion?: boolean | undefined
  readonly hardcore?: boolean | undefined
  readonly ladder?: boolean | undefined
}

export interface RealmCharacterResponse {
  readonly character: RealmCharacterSummaryJson
}

export interface RealmDeleteCharacterResponse {
  readonly deleted: true
}

export interface RealmListGamesQuery {
  readonly filter?: string | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly hardcore?: boolean | undefined
  readonly expansion?: boolean | undefined
  readonly ladder?: boolean | undefined
}

export interface RealmListGamesResponse {
  readonly games: readonly GameListEntry[]
}

export interface RealmGetGameInfoResponse {
  readonly game: GameInfoDetail
}

export interface RealmCreateGameRequest {
  readonly name: string
  readonly password?: string | undefined
  readonly description?: string | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly maxPlayers?: number | undefined
  /**
   * Optional allowed level difference (`0..99`) around creator level.
   * `undefined` or the authentic 1.13c MCP `0x03 CreateGame` sentinel `0xFF` (`255`) denotes
   * no level-difference restriction (`createRealmOnlineFlow` omits `0xFF` on the wire, and the
   * server normalizes `0xFF` to unrestricted). All other values outside `0..99` are rejected `400`.
   */
  readonly levelDiff?: number | undefined
  readonly charName: string
}

export interface RealmCreateGameResponse {
  readonly gameId: number
  readonly name: string
}

export interface RealmJoinGameRequest {
  readonly password?: string | undefined
  readonly charName: string
}

export interface RealmJoinGameTicket {
  readonly gameId: number
  readonly gameToken: number
  readonly gameSessionId: string
  readonly wsGamePath: string
  readonly expiresAt: number
  readonly gameHash?: number | undefined
}

export type RealmLadderMode = 'sc_exp' | 'hc_exp' | 'sc_classic' | 'hc_classic'

export interface RealmLadderEntry {
  readonly rank: number
  readonly name: string
  readonly charClass: CharClassId
  readonly level: number
  readonly experience: number
  readonly hardcore: boolean
  readonly dead: boolean
  readonly expansion: boolean
  readonly ladder?: boolean | undefined
  readonly title?: string | undefined
}

export interface RealmLadderQuery {
  readonly mode?: RealmLadderMode | undefined
  readonly charClass?: CharClassId | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
}

export interface RealmLadderResponse {
  readonly entries: readonly RealmLadderEntry[]
  readonly total: number
}

export interface RealmHealthResponse {
  readonly status: 'ok'
  readonly version: string
}

export type RealmFriendStatus = 'offline' | 'online' | 'in_game'

export interface RealmFriendEntry {
  readonly slot: number
  readonly username: string
  readonly mutual: boolean
  readonly status: RealmFriendStatus
  readonly charName?: string | undefined
  readonly channel?: string | undefined
  readonly gameName?: string | undefined
  readonly isPrivateGame?: boolean | undefined
}

export interface RealmListFriendsResponse {
  readonly friends: readonly RealmFriendEntry[]
  readonly maxFriends: number
}

export interface RealmAddFriendRequest {
  readonly username: string
}

export interface RealmAddFriendResponse {
  readonly friend: RealmFriendEntry
  readonly friends: readonly RealmFriendEntry[]
  readonly maxFriends: number
}

export interface RealmRemoveFriendResponse {
  readonly removed: string
  readonly friends: readonly RealmFriendEntry[]
  readonly maxFriends: number
}

export interface RealmListSquelchResponse {
  readonly squelched: readonly string[]
  readonly maxSquelched: number
}

export interface RealmAddSquelchRequest {
  readonly username: string
}

export interface RealmAddSquelchResponse {
  readonly squelchedAccount: string
  readonly squelched: readonly string[]
  readonly maxSquelched: number
}

export interface RealmRemoveSquelchResponse {
  readonly removed: string
  readonly squelched: readonly string[]
  readonly maxSquelched: number
}

export interface RealmMotdResponse {
  readonly motd: string
  readonly lines: readonly string[]
  readonly updatedAt: number | null
}

// ─── Chat WebSocket Contracts (`/ws/chat`) ───────────────────────────────────

export type RealmChatC2sMessage =
  | { readonly type: 'auth'; readonly token: string }
  | { readonly type: 'join_channel'; readonly channel: string }
  | { readonly type: 'say'; readonly text: string }
  | { readonly type: 'whisper'; readonly to: string; readonly text: string }
  | { readonly type: 'command'; readonly text: string }
  | { readonly type: 'ping'; readonly ts: number }

export type RealmChatS2cMessage =
  | { readonly type: 'auth_ok'; readonly account: string; readonly channel: string }
  | { readonly type: 'chat_event'; readonly event: ChatEvent }
  | { readonly type: 'pong'; readonly ts: number }
  | { readonly type: 'error'; readonly code: string; readonly message: string }

// ─── Game WebSocket HELLO Payloads (`/ws/game`) ──────────────────────────────

export interface RealmGameHelloC2s {
  readonly sessionToken: string
  readonly gameSessionId: string
  readonly gameId: number
  readonly gameToken: number
  readonly charName: string
  readonly version: number
}

export interface RealmGameResumeHelloC2s {
  readonly sessionToken: string
  readonly gameSessionId: string
  readonly gameId: number
  readonly charName: string
  readonly version: number
  readonly resumeToken: string
  readonly lastAckSeq: number
}

export type RealmGameHelloS2c =
  | {
      readonly ok: true
      readonly gameId: number
      readonly resumed?: boolean | undefined
      readonly resumeToken?: string | undefined
      readonly resumeGraceMs?: number | undefined
      readonly serverSeq?: number | undefined
      readonly serverAckSeq?: number | undefined
    }
  | { readonly ok: false; readonly code: string; readonly message: string }

export interface RealmSessionResumeConfig {
  /** Automatically attempt `/ws/game` HELLO resume on unexpected in-game WS drops. Default `true`. */
  readonly enabled?: boolean | undefined
  /** Max reconnect attempts after an unexpected drop before falling back to `onGameDisconnected`. Default `3`. */
  readonly maxAttempts?: number | undefined
  /** Backoff delays in ms before each resume attempt (clamped to last entry if `maxAttempts > length`). Default `[200, 500, 1000]`. */
  readonly retryDelaysMs?: readonly number[] | undefined
  /** Outbound `0x03 ACK` frame-count watermark threshold. Default `16`. */
  readonly ackThresholdFrames?: number | undefined
  /** Outbound `0x03 ACK` byte watermark threshold. Default `32_768`. */
  readonly ackThresholdBytes?: number | undefined
  /** Lazy `0x03 ACK` flush interval in ms while unacked S2C frames exist (`0` disables timer). Default `1_000`. */
  readonly ackIntervalMs?: number | undefined
}

export type RealmGameResumeEvent =
  | {
      readonly kind: 'reconnecting'
      readonly attempt: number
      readonly lastAckSeq: number
    }
  | {
      readonly kind: 'resumed'
      readonly attempt: number
      readonly lastAckSeq: number
    }
  | {
      readonly kind: 'failed'
      readonly attempt: number
      readonly lastAckSeq: number
      readonly code?: string | undefined
      readonly message: string
    }

// ─── Flow Configuration ──────────────────────────────────────────────────────

export interface RealmOnlineFlowConfig {
  /** Base HTTP(S) origin/URL of the realm API server (e.g. `https://www.laiseek.xyz` or `http://localhost:8787`). */
  readonly baseUrl: string
  readonly defaultRealm?: string | undefined
  readonly textEncoding?: TextEncoding | undefined
  readonly itemTables?: ItemDataTables | undefined
  readonly tap?: PacketTap | undefined
  readonly clock?: Clock | undefined
  readonly fetchFn?: RealmFetchFn | undefined
  readonly WebSocketCtor?: RealmWebSocketCtor | undefined
  readonly requestTimeoutMs?: number | undefined
  readonly wsConnectTimeoutMs?: number | undefined
  readonly gameHandshakeTimeoutMs?: number | undefined
  readonly chatWsPath?: string | undefined
  readonly sessionResume?: RealmSessionResumeConfig | undefined
}

// ─── Pure ES2022 Base64 & Character Summary Helpers ──────────────────────────

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_DECODE_TABLE = new Int16Array(128).fill(-1)
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_DECODE_TABLE[BASE64_ALPHABET.charCodeAt(i)] = i
}

export function encodeRealmBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength
  if (len === 0) return ''
  let out = ''
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!
    const hasB1 = i + 1 < len
    const hasB2 = i + 2 < len
    const b1 = hasB1 ? bytes[i + 1]! : 0
    const b2 = hasB2 ? bytes[i + 2]! : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f]!
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f]!
    out += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f]! : '='
    out += hasB2 ? BASE64_ALPHABET[triple & 0x3f]! : '='
  }
  return out
}

export function decodeRealmBase64(input: string): Uint8Array {
  if (input.length === 0) return new Uint8Array(0)
  const cleaned = input.replace(/-/g, '+').replace(/_/g, '/')
  const rem = cleaned.length % 4
  if (rem === 1) {
    throw new RangeError('Invalid base64 string length')
  }
  const padded = rem === 0 ? cleaned : cleaned + '='.repeat(4 - rem)
  let padding = 0
  if (padded.endsWith('==')) padding = 2
  else if (padded.endsWith('=')) padding = 1
  const outLen = (padded.length / 4) * 3 - padding
  const out = new Uint8Array(outLen)
  let outIdx = 0
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = padded.charCodeAt(i)
    const c1 = padded.charCodeAt(i + 1)
    const c2 = padded.charCodeAt(i + 2)
    const c3 = padded.charCodeAt(i + 3)
    const v0 = c0 < 128 ? BASE64_DECODE_TABLE[c0]! : -1
    const v1 = c1 < 128 ? BASE64_DECODE_TABLE[c1]! : -1
    const isPad2 = c2 === 0x3d
    const isPad3 = c3 === 0x3d
    const v2 = isPad2 ? 0 : c2 < 128 ? BASE64_DECODE_TABLE[c2]! : -1
    const v3 = isPad3 ? 0 : c3 < 128 ? BASE64_DECODE_TABLE[c3]! : -1
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0 || (isPad2 && !isPad3)) {
      throw new RangeError(`Invalid base64 character at offset ${i}`)
    }
    if ((isPad2 || isPad3) && i + 4 !== padded.length) {
      throw new RangeError(`Unexpected base64 padding at offset ${i}`)
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < outLen) out[outIdx++] = (triple >>> 16) & 0xff
    if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff
    if (outIdx < outLen) out[outIdx++] = triple & 0xff
  }
  return out
}

export function hydrateRealmCharacterSummary(json: RealmCharacterSummaryJson): CharSummary {
  let equipmentGraphics: Uint8Array
  let rawStatString: Uint8Array
  try {
    equipmentGraphics =
      typeof json.equipmentGraphics === 'string' && json.equipmentGraphics.length > 0
        ? decodeRealmBase64(json.equipmentGraphics)
        : new Uint8Array(0)
    rawStatString =
      typeof json.rawStatString === 'string' && json.rawStatString.length > 0
        ? decodeRealmBase64(json.rawStatString)
        : new Uint8Array(0)
  } catch (err) {
    throw new RealmApiError(
      'PROTOCOL_ERROR',
      `Malformed base64 character data: ${err instanceof Error ? err.message : String(err)}`,
      502,
      { endpoint: '/api/v1/characters' },
    )
  }
  const difficulty: 0 | 1 | 2 = json.difficulty === 1 || json.difficulty === 2 ? json.difficulty : 0
  return {
    name: json.name,
    charClass: json.charClass,
    level: json.level,
    hardcore: Boolean(json.hardcore),
    dead: Boolean(json.dead),
    expansion: Boolean(json.expansion),
    ladder: Boolean(json.ladder),
    act: json.act,
    difficulty,
    ...(json.progression !== undefined ? { progression: json.progression } : {}),
    expiresAt: json.expiresAt,
    equipmentGraphics,
    rawStatString,
  }
}

export function serializeRealmCharacterSummary(summary: CharSummary): RealmCharacterSummaryJson {
  return {
    name: summary.name,
    charClass: summary.charClass,
    level: summary.level,
    hardcore: Boolean(summary.hardcore),
    dead: Boolean(summary.dead),
    expansion: Boolean(summary.expansion),
    ladder: Boolean(summary.ladder),
    act: summary.act,
    difficulty: summary.difficulty,
    ...(summary.progression !== undefined ? { progression: summary.progression } : {}),
    expiresAt: summary.expiresAt,
    equipmentGraphics: encodeRealmBase64(summary.equipmentGraphics),
    rawStatString: encodeRealmBase64(summary.rawStatString),
  }
}

// ─── Pure ES2022 URL & Path Validation Helpers ───────────────────────────────

// eslint-disable-next-line no-control-regex
const CTRL_CHARS_RE = /[\x00-\x1f\x7f]/
const SAFE_WS_PATH_RE = /^\/(?!\/)[A-Za-z0-9._~/-]*$/
const NON_PORT_SCHEME_RE = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i

/**
 * Strictly validate and percent-encode a single REST path segment (`:name`), rejecting empty
 * strings, `.`, `..`, and ASCII control characters before `encodeURIComponent`.
 */
export function encodeRealmPathSegment(raw: string, label = 'path parameter'): string {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw === '.' ||
    raw === '..' ||
    CTRL_CHARS_RE.test(raw)
  ) {
    throw new RealmApiError('BAD_REQUEST', `Invalid ${label}`, 400)
  }
  return encodeURIComponent(raw)
}

/**
 * Validate a relative WebSocket path returned by the realm API (e.g. `'/ws/game'`, `'/ws/chat'`).
 * Rejects protocol-relative URLs (`//...`), query strings, fragments, backslashes, and `..` segments.
 */
export function validateRealmWsPath(wsPath: string, label = 'wsGamePath'): string {
  if (typeof wsPath !== 'string' || !SAFE_WS_PATH_RE.test(wsPath)) {
    throw new ProtocolError(`Invalid ${label}: must be a safe absolute path`, { proto: 'realm' })
  }
  const segments = wsPath.split('/')
  if (segments.some((seg) => seg === '..')) {
    throw new ProtocolError(`Invalid ${label}: path traversal segment rejected`, { proto: 'realm' })
  }
  return wsPath
}

export function isLocalRealmHost(hostWithOptionalPort: string): boolean {
  const lower = hostWithOptionalPort.trim().toLowerCase()
  return (
    lower === 'localhost' ||
    lower.startsWith('localhost:') ||
    lower === '127.0.0.1' ||
    lower.startsWith('127.0.0.1:') ||
    lower === '[::1]' ||
    lower.startsWith('[::1]:')
  )
}

function isValidHostAuthority(hostPart: string): boolean {
  if (hostPart.length === 0) return false
  if (hostPart.includes('@') || /\s/.test(hostPart) || hostPart.includes('\\')) return false
  if (hostPart.startsWith('[')) {
    return /^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/.test(hostPart)
  }
  return /^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(hostPart) && !hostPart.startsWith(':')
}

/**
 * Normalize and strictly validate an explicit `http(s)://` Realm API base URL.
 * Strips query/hash and trailing slashes; rejects non-http(s) schemes, empty hosts, and embedded
 * credentials (`user:pass@host`). Returns `null` when invalid.
 */
export function normalizeExplicitRealmApiBaseUrl(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const match = /^(https?):\/\/(.*)$/i.exec(trimmed)
  if (!match) return null
  const scheme = match[1]!.toLowerCase()
  const rest = match[2]!.replace(/[?#].*$/, '').replace(/\/+$/, '')
  const slashIdx = rest.indexOf('/')
  const hostPart = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
  if (!isValidHostAuthority(hostPart)) return null
  return `${scheme}://${rest}`
}

/**
 * Resolve a server host or explicit HTTP(S)/WS(S) URL to a normalized Realm API base URL
 * without query/hash or trailing slash. Localhost uses `http:` unless `pageProtocol` is `https:`;
 * remote hosts always default to `https:`. Empty hosts and non-http(s)/ws(s) schemes fall back to
 * `defaultHost`.
 */
export function resolveRealmApiBaseUrl(
  serverHost: string | undefined,
  pageProtocol?: string,
  defaultHost = 'www.laiseek.xyz',
): string {
  const fallback = (): string => {
    const cleanDefault = defaultHost.trim().replace(/[?#].*$/, '').replace(/\/+$/, '') || 'www.laiseek.xyz'
    const normPage = (pageProtocol ?? '').trim().toLowerCase()
    const useHttps = !isLocalRealmHost(cleanDefault) || normPage === 'https:' || normPage === 'https'
    return `${useHttps ? 'https' : 'http'}://${cleanDefault}`
  }

  const raw = (serverHost ?? '').trim()
  if (!raw) return fallback()

  const schemeMatch = /^(https?|wss?):\/\/(.*)$/i.exec(raw)
  if (schemeMatch) {
    const rawScheme = schemeMatch[1]!.toLowerCase()
    const httpScheme = rawScheme === 'https' || rawScheme === 'wss' ? 'https' : 'http'
    const rest = schemeMatch[2]!.replace(/[?#].*$/, '').replace(/\/+$/, '')
    const slashIdx = rest.indexOf('/')
    const hostPart = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
    if (!isValidHostAuthority(hostPart)) {
      return fallback()
    }
    return `${httpScheme}://${rest}`
  }

  // Reject any non-http(s)/ws(s) URI scheme (e.g. javascript:, data:, file:, ftp:) while
  // allowing host:port (e.g. localhost:8787).
  if (NON_PORT_SCHEME_RE.test(raw)) {
    return fallback()
  }

  const cleaned = raw.replace(/[?#].*$/, '').replace(/\/+$/, '')
  const slashIdx = cleaned.indexOf('/')
  const hostPart = slashIdx >= 0 ? cleaned.slice(0, slashIdx) : cleaned
  if (!isValidHostAuthority(hostPart)) {
    return fallback()
  }
  const normPage = (pageProtocol ?? '').trim().toLowerCase()
  const useHttps = !isLocalRealmHost(hostPart) || normPage === 'https:' || normPage === 'https'
  return `${useHttps ? 'https' : 'http'}://${cleaned}`
}

/**
 * Convert an HTTP(S) Realm API base URL + validated relative path (e.g. `'/ws/chat'` or
 * `'/ws/game'`) into the matching WS(S) URL, stripping any query/hash from `baseUrl` and never
 * appending query tokens.
 */
export function realmHttpBaseToWsUrl(baseUrl: string, wsPath: string): string {
  const normalizedBase = baseUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '')
  const validatedPath = validateRealmWsPath(wsPath, 'wsPath')
  if (/^https:\/\//i.test(normalizedBase)) {
    return `wss://${normalizedBase.slice(8)}${validatedPath}`
  }
  if (/^http:\/\//i.test(normalizedBase)) {
    return `ws://${normalizedBase.slice(7)}${validatedPath}`
  }
  if (/^wss?:\/\//i.test(normalizedBase)) {
    return `${normalizedBase}${validatedPath}`
  }
  return `wss://${normalizedBase}${validatedPath}`
}
