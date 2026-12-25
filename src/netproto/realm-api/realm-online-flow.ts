/**
 * Modern Online Realm API implementation of `D2OnlineFlow` (`createRealmOnlineFlow`).
 *
 * Transport mapping (SPEC §4.1–4.2):
 * - Auth, realms, character CRUD, game list/info/create/join, and ladder -> `/api/v1/*` JSON over HTTP(S)
 * - Lobby/in-game chat & slash commands -> `/ws/chat` JSON with FIRST-FRAME auth ONLY (never `?token=`)
 * - Live 1.13c gameplay -> `/ws/game` 28-byte binary outer framing (`RealmGameWsStream`) feeding
 *   unmodified 1.13c bytes directly into `D2gsSession` -> `D2gsAdapter`
 *
 * Pure ES2022: zero `node:*`, zero `src/common/`, zero ambient DOM globals, zero legacy `../bncs/*` imports.
 */

import { defaultClock } from '../core/clock.ts'
import { Emitter } from '../core/emitter.ts'
import { BncsCreateAccountError, ClosedError, ProtocolError, TimeoutError } from '../core/errors.ts'
import { D2gsAdapter } from '../d2gs/adapter.ts'
import { D2gsSession } from '../d2gs/session.ts'
import type { GameServerAdapter } from '../domain/game-server-adapter.ts'
import type { CharClassId, ItemDataTables } from '../domain/ids.ts'
import type {
  CharCreateSpec,
  CharSummary,
  ChatEvent,
  GameCreateSpec,
  GameInfoDetail,
  GameListEntry,
  RealmInfo,
} from '../domain/lobby.ts'
import type {
  D2OnlineSessionKind,
  D2OnlineSessionLost,
  D2OnlineState,
} from '../flow/config.ts'
import type { D2OnlineFlow } from '../flow/online-flow.ts'
import type { CloseReason } from '../transport/byte-stream.ts'
import {
  REALM_GAME_PROTOCOL_VERSION_113C,
  connectRealmGameWsStream,
  type RealmGameWsStream,
} from './game-frame.ts'
import {
  RealmApiError,
  encodeRealmPathSegment,
  hydrateRealmCharacterSummary,
  realmHttpBaseToWsUrl,
  validateRealmWsPath,
  type RealmAccountInfo,
  type RealmAddFriendRequest,
  type RealmAddFriendResponse,
  type RealmAddSquelchRequest,
  type RealmAddSquelchResponse,
  type RealmApiErrorResponse,
  type RealmChangePasswordRequest,
  type RealmChangePasswordResponse,
  type RealmCharacterResponse,
  type RealmChatC2sMessage,
  type RealmChatS2cMessage,
  type RealmCreateCharacterRequest,
  type RealmCreateGameRequest,
  type RealmCreateGameResponse,
  type RealmDeleteCharacterResponse,
  type RealmFetchFn,
  type RealmFetchRequestInit,
  type RealmGameResumeEvent,
  type RealmGetGameInfoResponse,
  type RealmJoinGameRequest,
  type RealmJoinGameTicket,
  type RealmLadderQuery,
  type RealmLadderResponse,
  type RealmListCharactersResponse,
  type RealmListFriendsResponse,
  type RealmListGamesResponse,
  type RealmListRealmsResponse,
  type RealmListSquelchResponse,
  type RealmLoginResponse,
  type RealmMotdResponse,
  type RealmOnlineFlowConfig,
  type RealmRegisterResponse,
  type RealmRemoveFriendResponse,
  type RealmRemoveSquelchResponse,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from './types.ts'

export interface RealmOnlineFlow extends D2OnlineFlow {
  readonly account: RealmAccountInfo | null
  onGameResume(cb: (ev: RealmGameResumeEvent) => void): () => void
  logout(): Promise<void>
  changePassword(
    currentPassword: string,
    newPassword: string,
    options?: { readonly keepCurrentSession?: boolean | undefined },
  ): Promise<RealmChangePasswordResponse>
  getLadder(query?: RealmLadderQuery): Promise<RealmLadderResponse>
  listFriends(): Promise<RealmListFriendsResponse>
  addFriend(username: string): Promise<RealmAddFriendResponse>
  removeFriend(username: string): Promise<RealmRemoveFriendResponse>
  listSquelched(): Promise<RealmListSquelchResponse>
  squelchUser(username: string): Promise<RealmAddSquelchResponse>
  unsquelchUser(username: string): Promise<RealmRemoveSquelchResponse>
  getMotd(): Promise<RealmMotdResponse>
}

/** 1.13c `SID_CREATEACCOUNT2` status codes matched by `applyCreateAccountServerError` (decoupled from legacy `../bncs/`). */
const CREATE_ACCOUNT_STATUS = {
  TOO_SHORT: 0x01,
  INVALID_CHARS: 0x02,
  BANNED_WORD: 0x03,
  ALREADY_EXISTS: 0x04,
} as const

const FALLBACK_EMPTY_TABLES: ItemDataTables = {
  itemStatCost: new Map(),
  armor: new Map(),
  weapons: new Map(),
  misc: new Map(),
  getStatMeta: () => undefined,
  getStatCost: () => undefined,
  getItemBaseMeta: () => undefined,
  getItemMeta: () => undefined,
}

const SESSION_LABEL: Readonly<Record<D2OnlineSessionKind, string>> = {
  bncs: 'Realm auth/chat',
  mcp: 'Realm API',
  d2gs: 'D2GS game',
}

const WS_CLOSE_NORMAL = 1000
const WS_READY_STATE_CLOSED = 3
const DEFAULT_REQUEST_TIMEOUT_MS = 12_000
const DEFAULT_WS_CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_GAME_HANDSHAKE_TIMEOUT_MS = 12_000

type SessionLostInfo = Omit<D2OnlineSessionLost, 'flowState'>

function getDefaultFetchFn(): RealmFetchFn {
  const g = globalThis as unknown as { fetch?: RealmFetchFn }
  if (typeof g.fetch !== 'function') {
    throw new Error('Global fetch function is not available in this environment')
  }
  const fn = g.fetch
  return (url, init) => fn(url, init)
}

function getDefaultWebSocketCtor(): RealmWebSocketCtor {
  const g = globalThis as unknown as { WebSocket?: RealmWebSocketCtor }
  if (typeof g.WebSocket !== 'function') {
    throw new Error('Global WebSocket constructor is not available in this environment')
  }
  return g.WebSocket
}

function stripProtocolPrefix(message: string): string {
  return message.replace(/^\[ProtocolError [^\]]*\]\s*/, '')
}

function errorText(err: unknown): string {
  return stripProtocolPrefix(err instanceof Error ? err.message : String(err))
}

function describeClose(kind: D2OnlineSessionKind, reason: CloseReason): SessionLostInfo {
  const label = SESSION_LABEL[kind]
  if (reason.kind === 'error') {
    return {
      session: kind,
      cause: 'error',
      message: `${label} connection error: ${errorText(reason.error)}`,
      error: reason.error,
    }
  }
  const remoteReason = reason.kind === 'remote' && reason.reason ? reason.reason : undefined
  const details: string[] = []
  if (reason.code !== undefined) details.push(`code ${reason.code}`)
  if (remoteReason !== undefined) details.push(`reason "${remoteReason}"`)
  return {
    session: kind,
    cause: 'closed',
    message: `${label} connection closed${reason.kind === 'remote' ? ' by server' : ''}${
      details.length > 0 ? ` (${details.join(', ')})` : ''
    }`,
    ...(reason.code !== undefined ? { closeCode: reason.code } : {}),
    ...(remoteReason !== undefined ? { closeReason: remoteReason } : {}),
  }
}

function buildQueryString(
  entries: readonly (readonly [string, string | number | boolean | undefined])[],
): string {
  const parts: string[] = []
  for (const [key, value] of entries) {
    if (value === undefined) continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  }
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

function mapRegisterErrorToBncs(
  errBody: RealmApiErrorResponse,
  username: string,
): BncsCreateAccountError | null {
  const suggestion = typeof errBody.nameSuggestion === 'string' ? errBody.nameSuggestion : ''
  switch (errBody.code) {
    case 'ACCOUNT_ALREADY_EXISTS':
      return new BncsCreateAccountError(CREATE_ACCOUNT_STATUS.ALREADY_EXISTS, suggestion, username)
    case 'ACCOUNT_TOO_SHORT':
      return new BncsCreateAccountError(CREATE_ACCOUNT_STATUS.TOO_SHORT, suggestion, username)
    case 'INVALID_ACCOUNT_NAME':
      return new BncsCreateAccountError(CREATE_ACCOUNT_STATUS.INVALID_CHARS, suggestion, username)
    case 'ACCOUNT_BANNED_WORD':
      return new BncsCreateAccountError(CREATE_ACCOUNT_STATUS.BANNED_WORD, suggestion, username)
    default:
      return null
  }
}

function isApiErrorEnvelope(value: unknown): value is RealmApiErrorResponse {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return rec.ok === false && typeof rec.code === 'string'
}

export function createRealmOnlineFlow(config: RealmOnlineFlowConfig): RealmOnlineFlow {
  const baseUrl = config.baseUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '')
  const encoding = config.textEncoding ?? 'gbk'
  const clock = config.clock ?? defaultClock
  const tables = config.itemTables ?? FALLBACK_EMPTY_TABLES
  const requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const wsConnectTimeoutMs = config.wsConnectTimeoutMs ?? DEFAULT_WS_CONNECT_TIMEOUT_MS
  const gameHandshakeTimeoutMs = config.gameHandshakeTimeoutMs ?? DEFAULT_GAME_HANDSHAKE_TIMEOUT_MS
  const chatWsPath = validateRealmWsPath(config.chatWsPath ?? '/ws/chat', 'chatWsPath')

  const stateEmitter = new Emitter<D2OnlineState>()
  const chatEmitter = new Emitter<ChatEvent>()
  const lostEmitter = new Emitter<D2OnlineSessionLost>()
  const gameDisconnectedEmitter = new Emitter<D2OnlineSessionLost>()
  const gameResumeEmitter = new Emitter<RealmGameResumeEvent>()

  let currentState: D2OnlineState = 'idle'
  let sessionToken: string | null = null
  let accountInfo: RealmAccountInfo | null = null
  let chatWs: RealmWebSocketLike | null = null
  let chatAuthed = false
  let chatConnectPromise: Promise<void> | null = null
  let abortPendingChatConnect: ((err: Error) => void) | null = null
  let abortPendingGameConnect: ((err: Error) => void) | null = null
  let inFlightLogoutPromise: Promise<void> | null = null
  let passwordChangeEpoch = -1
  let passwordChangeInFlight = 0
  let currentSessionRevokedDuringPasswordChange = false
  let pendingLossDuringPasswordChange: SessionLostInfo | null = null
  const pendingRequestAborters = new Set<(err: Error) => void>()
  let d2gsSession: D2gsSession | undefined
  let activeGameStream: RealmGameWsStream | null = null
  let unsubActiveGameResume: (() => void) | null = null
  let selectedCharName = ''
  let selectedCharClass: CharClassId = 0
  let selectedCharHardcore = false
  let selectedCharExpansion = true
  let selectedCharLadder = false
  let knownChars: readonly CharSummary[] = []
  let lost: D2OnlineSessionLost | null = null
  let pendingLost: D2OnlineSessionLost | null = null
  let epoch = 0

  function getFetch(): RealmFetchFn {
    return config.fetchFn ?? getDefaultFetchFn()
  }

  function getWsCtor(): RealmWebSocketCtor {
    return config.WebSocketCtor ?? getDefaultWebSocketCtor()
  }

  function setState(next: D2OnlineState): void {
    if (currentState !== next) {
      currentState = next
      stateEmitter.emit(next)
    }
  }

  function clearSelectedCharSelection(): void {
    selectedCharName = ''
    selectedCharClass = 0
    selectedCharHardcore = false
    selectedCharExpansion = true
    selectedCharLadder = false
  }

  function resetSelectedChar(): void {
    clearSelectedCharSelection()
    knownChars = []
  }

  function closeChatSocket(): void {
    const abortChat = abortPendingChatConnect
    abortPendingChatConnect = null
    const ws = chatWs
    chatWs = null
    chatAuthed = false
    chatConnectPromise = null
    if (abortChat) {
      abortChat(new ClosedError('bncs', 'Chat WebSocket closed'))
    }
    if (ws) {
      ws.onopen = null
      ws.onmessage = null
      ws.onerror = null
      ws.onclose = null
      try {
        ws.close(WS_CLOSE_NORMAL)
      } catch {
        // Already closed.
      }
    }
  }

  function detachActiveGameStream(disableAutoResume: boolean): void {
    const unsub = unsubActiveGameResume
    unsubActiveGameResume = null
    if (unsub) {
      unsub()
    }
    const stream = activeGameStream
    activeGameStream = null
    if (disableAutoResume && stream) {
      stream.setAutoResumeEnabled(false)
    }
  }

  function closeGameSessionOnly(): void {
    const abortGame = abortPendingGameConnect
    abortPendingGameConnect = null
    if (abortGame) {
      abortGame(new ClosedError('d2gs', 'Game connection closed'))
    }
    const game = d2gsSession
    d2gsSession = undefined
    detachActiveGameStream(true)
    if (game) {
      try {
        game.leaveAndClose()
      } catch {
        // Already closed.
      }
    }
  }

  function teardownConnections(): void {
    epoch++
    pendingLossDuringPasswordChange = null
    const aborters = [...pendingRequestAborters]
    pendingRequestAborters.clear()
    for (const abortReq of aborters) {
      abortReq(new ClosedError('realm', 'RealmOnlineFlow was closed'))
    }
    closeGameSessionOnly()
    closeChatSocket()
  }

  function applySelectedChar(summary: CharSummary): void {
    selectedCharName = summary.name
    selectedCharClass = summary.charClass
    selectedCharHardcore = summary.hardcore
    selectedCharExpansion = summary.expansion
    selectedCharLadder = summary.ladder
  }

  function upsertKnownChar(summary: CharSummary): void {
    const lower = summary.name.toLowerCase()
    const idx = knownChars.findIndex((c) => c.name.toLowerCase() === lower)
    if (idx >= 0) {
      const copy = [...knownChars]
      copy[idx] = summary
      knownChars = copy
    } else {
      knownChars = [...knownChars, summary]
    }
  }

  function declareLost(info: SessionLostInfo): void {
    if (lost) return
    const ev: D2OnlineSessionLost = { ...info, flowState: currentState }
    lost = ev
    pendingLost = null
    sessionToken = null
    accountInfo = null
    teardownConnections()
    setState('closed')
    lostEmitter.emit(ev)
  }

  function onConnectionLost(info: SessionLostInfo): void {
    if (lost) return
    if (info.session !== 'd2gs' && d2gsSession !== undefined && currentState === 'ingame') {
      pendingLost ??= { ...info, flowState: currentState }
      if (info.session === 'bncs') {
        closeChatSocket()
      }
      return
    }
    declareLost(info)
  }

  function reportOrDeferSessionLoss(info: SessionLostInfo): void {
    if (lost) return
    if (passwordChangeInFlight > 0 && passwordChangeEpoch === epoch) {
      pendingLossDuringPasswordChange ??= info
      return
    }
    onConnectionLost(info)
  }

  function requireToken(kind: 'bncs' | 'mcp', op: string): string {
    if (sessionToken) return sessionToken
    const message = `${SESSION_LABEL[kind]} session is not authenticated for ${op}`
    const err = new ProtocolError(message, { proto: kind })
    onConnectionLost({ session: kind, cause: 'not_connected', message, error: err })
    throw err
  }

  function assertEpoch(startEpoch: number, kind: D2OnlineSessionKind, op: string): void {
    if (startEpoch !== epoch) {
      throw new ClosedError(kind, `RealmOnlineFlow was closed during ${op}`)
    }
  }

  /**
   * Run `fetchFn(url, init)` and drain `res.text()` under a single shared timeout deadline,
   * optionally registering an aborter canceled by `teardownConnections()`.
   */
  async function fetchTextWithTimeout(
    url: string,
    init: RealmFetchRequestInit,
    kind: D2OnlineSessionKind,
    label: string,
    trackForTeardown: boolean,
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly rawText: string }> {
    const fn = getFetch()
    return await new Promise((resolve, reject) => {
      let settled = false
      let cancelTimer: () => void = () => {}

      const finishReject = (err: unknown): void => {
        if (settled) return
        settled = true
        cancelTimer()
        if (trackForTeardown) pendingRequestAborters.delete(onTeardown)
        reject(err)
      }

      const finishResolve = (val: {
        readonly ok: boolean
        readonly status: number
        readonly rawText: string
      }): void => {
        if (settled) return
        settled = true
        cancelTimer()
        if (trackForTeardown) pendingRequestAborters.delete(onTeardown)
        resolve(val)
      }

      const onTeardown = (err: Error): void => {
        finishReject(err)
      }

      if (trackForTeardown) {
        pendingRequestAborters.add(onTeardown)
      }

      cancelTimer = clock.setTimeout(() => {
        finishReject(new TimeoutError(kind, requestTimeoutMs, label))
      }, requestTimeoutMs)

      if (settled) return

      Promise.resolve()
        .then(() => fn(url, init))
        .then(
          async (res) => {
            if (settled) {
              // Drain body best-effort to release underlying connection, ignoring late errors.
              void res.text().catch(() => {})
              return
            }
            const rawText = await res.text()
            finishResolve({ ok: res.ok, status: res.status, rawText })
          },
          (err: unknown) => {
            finishReject(err)
          },
        )
        .catch((err: unknown) => {
          finishReject(err)
        })
    })
  }

  async function revokeTokenBestEffort(token: string): Promise<void> {
    try {
      await fetchTextWithTimeout(
        `${baseUrl}/api/v1/auth/logout`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: '{}',
        },
        'bncs',
        'POST /api/v1/auth/logout',
        false,
      )
    } catch {
      // Logout during close / stale-login cleanup is strictly best-effort.
    }
  }

  async function apiRequest<T extends object>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    opts: {
      readonly auth: 'required' | 'optional' | 'none'
      readonly kind: 'bncs' | 'mcp'
      readonly op: string
      readonly body?: unknown
      readonly isConnectAttempt?: boolean | undefined
      readonly registerUsername?: string | undefined
      readonly onLateLoginToken?: ((token: string) => void) | undefined
    },
  ): Promise<T> {
    const token =
      opts.auth === 'required'
        ? requireToken(opts.kind, opts.op)
        : opts.auth === 'optional'
          ? sessionToken
          : null

    const headers: Record<string, string> = {
      Accept: 'application/json',
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
    let bodyStr: string | undefined
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      bodyStr = JSON.stringify(opts.body)
    }

    const url = `${baseUrl}${path}`
    const startEpoch = epoch
    const init: RealmFetchRequestInit =
      bodyStr !== undefined ? { method, headers, body: bodyStr } : { method, headers }

    let res: { readonly ok: boolean; readonly status: number; readonly rawText: string }
    try {
      // When login may produce a session token that must be revoked if closed mid-flight,
      // also monitor late resolution if tracked aborter triggers.
      if (opts.onLateLoginToken) {
        const fn = getFetch()
        const onLate = opts.onLateLoginToken
        res = await new Promise((resolve, reject) => {
          let settled = false
          let cancelTimer: () => void = () => {}
          const onTeardown = (err: Error): void => {
            if (settled) return
            settled = true
            cancelTimer()
            pendingRequestAborters.delete(onTeardown)
            reject(err)
          }
          pendingRequestAborters.add(onTeardown)
          cancelTimer = clock.setTimeout(() => {
            if (settled) return
            settled = true
            pendingRequestAborters.delete(onTeardown)
            reject(new TimeoutError(opts.kind, requestTimeoutMs, `${method} ${path}`))
          }, requestTimeoutMs)
          if (settled) return
          Promise.resolve()
            .then(() => fn(url, init))
            .then(async (rawRes) => {
              const rawText = await rawRes.text()
              if (settled || startEpoch !== epoch) {
                try {
                  const lateParsed = JSON.parse(rawText) as { readonly sessionToken?: unknown }
                  if (typeof lateParsed?.sessionToken === 'string' && lateParsed.sessionToken) {
                    onLate(lateParsed.sessionToken)
                  }
                } catch {
                  // ignore non-JSON late login reply
                }
                if (!settled) {
                  onTeardown(new ClosedError(opts.kind, `RealmOnlineFlow was closed during ${opts.op}`))
                }
                return
              }
              settled = true
              cancelTimer()
              pendingRequestAborters.delete(onTeardown)
              resolve({ ok: rawRes.ok, status: rawRes.status, rawText })
            })
            .catch((err: unknown) => {
              if (settled) return
              settled = true
              cancelTimer()
              pendingRequestAborters.delete(onTeardown)
              reject(err)
            })
        })
      } else {
        res = await fetchTextWithTimeout(url, init, opts.kind, `${method} ${path}`, true)
      }
    } catch (err) {
      if (startEpoch === epoch) {
        if (err instanceof TimeoutError) {
          reportOrDeferSessionLoss({
            session: opts.kind,
            cause: 'timeout',
            message: `${SESSION_LABEL[opts.kind]} ${errorText(err)}`,
            error: err,
          })
        } else {
          reportOrDeferSessionLoss({
            session: opts.kind,
            cause: opts.isConnectAttempt ? 'connect_failed' : 'error',
            message: `${SESSION_LABEL[opts.kind]} ${method} ${path} failed: ${errorText(err)}`,
            ...(err instanceof Error ? { error: err } : {}),
          })
        }
      }
      throw err
    }

    let parsed: unknown = null
    if (res.rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(res.rawText)
      } catch {
        throw new RealmApiError(
          'PROTOCOL_ERROR',
          `Invalid JSON response from ${method} ${path} (HTTP ${res.status})`,
          res.status,
          { endpoint: path },
        )
      }
    }

    if (!res.ok || isApiErrorEnvelope(parsed)) {
      const errEnv: RealmApiErrorResponse = isApiErrorEnvelope(parsed)
        ? parsed
        : {
            ok: false,
            code:
              res.status === 401
                ? 'UNAUTHENTICATED'
                : res.status === 413
                  ? 'PAYLOAD_TOO_LARGE'
                  : res.status === 429
                    ? 'RATE_LIMITED'
                    : 'INTERNAL_ERROR',
            message:
              parsed &&
              typeof parsed === 'object' &&
              typeof (parsed as Record<string, unknown>).message === 'string'
                ? String((parsed as Record<string, unknown>).message)
                : `HTTP ${res.status} from ${method} ${path}`,
          }

      if (opts.registerUsername !== undefined) {
        const mapped = mapRegisterErrorToBncs(errEnv, opts.registerUsername)
        if (mapped) {
          throw mapped
        }
      }

      const apiErr = new RealmApiError(errEnv.code, errEnv.message, res.status, {
        ...(errEnv.retryAfterMs !== undefined ? { retryAfterMs: errEnv.retryAfterMs } : {}),
        ...(errEnv.nameSuggestion !== undefined ? { nameSuggestion: errEnv.nameSuggestion } : {}),
        endpoint: path,
      })

      const isSessionInvalidError =
        errEnv.code === 'UNAUTHENTICATED' ||
        errEnv.code === 'SESSION_EXPIRED' ||
        (res.status === 401 && errEnv.code !== 'INVALID_CREDENTIALS')
      if (opts.auth === 'required' && isSessionInvalidError && startEpoch === epoch) {
        reportOrDeferSessionLoss({
          session: opts.kind,
          cause: 'closed',
          closeCode: 4001,
          closeReason: errEnv.code,
          message: `${SESSION_LABEL[opts.kind]} session expired: ${errEnv.message}`,
          error: apiErr,
        })
      }

      throw apiErr
    }

    return (parsed && typeof parsed === 'object' ? parsed : {}) as T
  }

  function parseIncomingChatMessage(rawData: unknown): RealmChatS2cMessage | null {
    if (typeof rawData !== 'string') return null
    let parsed: unknown
    try {
      parsed = JSON.parse(rawData)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const msg = parsed as { readonly type?: unknown }
    if (typeof msg.type !== 'string') return null
    return parsed as RealmChatS2cMessage
  }

  function sendChatMessage(msg: RealmChatC2sMessage): void {
    if (pendingLost?.session === 'bncs') {
      throw new ClosedError('bncs', pendingLost.message)
    }
    const ws = chatWs
    if (!ws || !chatAuthed) {
      const err = new ClosedError('bncs', 'Chat WebSocket is not connected')
      reportOrDeferSessionLoss({
        session: 'bncs',
        cause: 'not_connected',
        message: 'Realm auth/chat WebSocket is not connected',
        error: err,
      })
      throw err
    }
    try {
      ws.send(JSON.stringify(msg))
    } catch (err) {
      const wrapped = err instanceof Error ? err : new ClosedError('bncs', String(err))
      reportOrDeferSessionLoss({
        session: 'bncs',
        cause: 'error',
        message: `Realm auth/chat send failed: ${errorText(wrapped)}`,
        error: wrapped,
      })
      throw wrapped
    }
  }

  function watchGameConnection(session: D2gsSession, onDropped?: () => void): void {
    const handleGameDrop = (info: SessionLostInfo): void => {
      if (lost || d2gsSession !== session) return
      const prevState = currentState
      d2gsSession = undefined
      detachActiveGameStream(false)
      onDropped?.()
      const earlier = pendingLost
      if (earlier) {
        declareLost({ ...info, message: `${info.message}; earlier: ${earlier.message}` })
        return
      }
      if (sessionToken !== null) {
        // D2Client.dll 0x6FAF3550 (`SetDisconnectError`): keep the authenticated realm session alive.
        setState('realm_ready')
        gameDisconnectedEmitter.emit({ ...info, flowState: prevState })
        return
      }
      declareLost(info)
    }
    const unsubClose = session.onClose((reason) => {
      unsubErr()
      handleGameDrop(describeClose('d2gs', reason))
    })
    const unsubErr = session.onError((err) => {
      unsubClose()
      handleGameDrop(describeClose('d2gs', { kind: 'error', error: err }))
    })
  }

  async function bestEffortLogoutAndClose(): Promise<void> {
    const tokenToRevoke = sessionToken
    sessionToken = null
    accountInfo = null
    pendingLost = null
    teardownConnections()
    setState('closed')
    if (tokenToRevoke) {
      const p = revokeTokenBestEffort(tokenToRevoke).finally(() => {
        if (inFlightLogoutPromise === p) {
          inFlightLogoutPromise = null
        }
      })
      inFlightLogoutPromise = p
      await p
      return
    }
    if (inFlightLogoutPromise) {
      await inFlightLogoutPromise
    }
  }

  const flow: RealmOnlineFlow = {
    get state(): D2OnlineState {
      return currentState
    },

    get sessionLost(): D2OnlineSessionLost | null {
      return lost
    },

    get account(): RealmAccountInfo | null {
      return accountInfo
    },

    onState(cb: (s: D2OnlineState) => void): () => void {
      return stateEmitter.on(cb)
    },

    onSessionLost(cb: (ev: D2OnlineSessionLost) => void): () => void {
      return lostEmitter.on(cb)
    },

    onGameDisconnected(cb: (ev: D2OnlineSessionLost) => void): () => void {
      return gameDisconnectedEmitter.on(cb)
    },

    onGameResume(cb: (ev: RealmGameResumeEvent) => void): () => void {
      return gameResumeEmitter.on(cb)
    },

    async connectBnet(): Promise<void> {
      teardownConnections()
      sessionToken = null
      accountInfo = null
      lost = null
      pendingLost = null
      resetSelectedChar()
      setState('connecting_bnet')
    },

    async connect(): Promise<void> {
      await flow.connectBnet()
    },

    async createAccount(user: string, pass: string): Promise<void> {
      if (currentState === 'idle' || currentState === 'closed') {
        lost = null
        pendingLost = null
        setState('connecting_bnet')
      }
      // Strictly creates account ONLY — never stores an orphan session token.
      await apiRequest<RealmRegisterResponse>('POST', '/api/v1/auth/register', {
        auth: 'none',
        kind: 'bncs',
        op: 'createAccount',
        body: { username: user, password: pass },
        isConnectAttempt: true,
        registerUsername: user,
      })
    },

    async login(user: string, pass: string): Promise<void> {
      teardownConnections()
      sessionToken = null
      accountInfo = null
      lost = null
      pendingLost = null
      resetSelectedChar()
      const startEpoch = epoch
      setState('connecting_bnet')

      const res = await apiRequest<RealmLoginResponse>('POST', '/api/v1/auth/login', {
        auth: 'none',
        kind: 'bncs',
        op: 'login',
        body: { username: user, password: pass },
        isConnectAttempt: true,
        onLateLoginToken: (lateToken) => {
          void revokeTokenBestEffort(lateToken)
        },
      })
      if (startEpoch !== epoch) {
        if (typeof res.sessionToken === 'string' && res.sessionToken) {
          void revokeTokenBestEffort(res.sessionToken)
        }
        throw new ClosedError('bncs', 'RealmOnlineFlow was closed while logging in')
      }
      if (typeof res.sessionToken !== 'string' || res.sessionToken.length === 0) {
        throw new RealmApiError('PROTOCOL_ERROR', 'Login response missing sessionToken', 502, {
          endpoint: '/api/v1/auth/login',
        })
      }
      sessionToken = res.sessionToken
      accountInfo = res.account ?? { username: user }
      setState('authenticated')
    },

    async loginOrRegister(
      user: string,
      pass: string,
      opts?: {
        readonly register?: boolean | undefined
        readonly createNewAccount?: boolean | undefined
      },
    ): Promise<void> {
      if (opts?.createNewAccount) {
        await flow.createAccount(user, pass)
        await flow.login(user, pass)
        return
      }
      if (opts?.register) {
        try {
          await flow.login(user, pass)
          return
        } catch (err) {
          // Only fall through to registration for explicit missing/unmatched credentials —
          // never mask ACCOUNT_BANNED, RATE_LIMITED, or session loss.
          if (
            lost !== null ||
            !(err instanceof RealmApiError) ||
            (err.code !== 'ACCOUNT_NOT_FOUND' && err.code !== 'INVALID_CREDENTIALS')
          ) {
            throw err
          }
          await flow.createAccount(user, pass)
          await flow.login(user, pass)
          return
        }
      }
      await flow.login(user, pass)
    },

    async logout(): Promise<void> {
      await bestEffortLogoutAndClose()
    },

    async changePassword(
      currentPassword: string,
      newPassword: string,
      options?: { readonly keepCurrentSession?: boolean | undefined },
    ): Promise<RealmChangePasswordResponse> {
      requireToken('bncs', 'changePassword')
      const startEpoch = epoch
      if (passwordChangeEpoch !== startEpoch) {
        passwordChangeEpoch = startEpoch
        passwordChangeInFlight = 0
        currentSessionRevokedDuringPasswordChange = false
        pendingLossDuringPasswordChange = null
      }
      passwordChangeInFlight++
      try {
        const body: RealmChangePasswordRequest = {
          currentPassword,
          newPassword,
          ...(options?.keepCurrentSession !== undefined
            ? { keepCurrentSession: options.keepCurrentSession }
            : {}),
        }
        const res = await apiRequest<RealmChangePasswordResponse>(
          'POST',
          '/api/v1/auth/change-password',
          {
            auth: 'required',
            kind: 'bncs',
            op: 'changePassword',
            body,
          },
        )
        assertEpoch(startEpoch, 'bncs', 'changePassword')
        const currentSessionRevoked =
          res.currentSessionRevoked === true || options?.keepCurrentSession === false
        const resolvedAccount = res.account ?? accountInfo ?? { username: '' }
        if (currentSessionRevoked) {
          if (passwordChangeEpoch === startEpoch) {
            currentSessionRevokedDuringPasswordChange = true
          }
          pendingLossDuringPasswordChange = null
          sessionToken = null
          accountInfo = null
          pendingLost = null
          resetSelectedChar()
          teardownConnections()
          setState('closed')
        } else if (res.account !== undefined) {
          accountInfo = res.account
        }
        return {
          account: resolvedAccount,
          revokedSessions: typeof res.revokedSessions === 'number' ? res.revokedSessions : 0,
          closedChatSockets: typeof res.closedChatSockets === 'number' ? res.closedChatSockets : 0,
          currentSessionRevoked,
          ...(res.upgradedFromLegacyHash !== undefined
            ? { upgradedFromLegacyHash: Boolean(res.upgradedFromLegacyHash) }
            : {}),
        }
      } finally {
        if (passwordChangeEpoch === startEpoch) {
          passwordChangeInFlight = Math.max(0, passwordChangeInFlight - 1)
          if (passwordChangeInFlight === 0) {
            const suppressed = currentSessionRevokedDuringPasswordChange
            currentSessionRevokedDuringPasswordChange = false
            const deferred = pendingLossDuringPasswordChange
            pendingLossDuringPasswordChange = null
            if (!suppressed && deferred !== null && !lost && startEpoch === epoch) {
              onConnectionLost(deferred)
            }
          }
        }
      }
    },

    async listRealms(): Promise<readonly RealmInfo[]> {
      const startEpoch = epoch
      const res = await apiRequest<RealmListRealmsResponse>('GET', '/api/v1/realms', {
        auth: 'required',
        kind: 'bncs',
        op: 'listRealms',
      })
      assertEpoch(startEpoch, 'bncs', 'listRealms')
      return Array.isArray(res.realms) ? res.realms : []
    },

    async enterRealm(_realm?: string): Promise<readonly CharSummary[]> {
      requireToken('mcp', 'enterRealm')
      const startEpoch = epoch
      const prevState = currentState
      setState('connecting_realm')
      let res: RealmListCharactersResponse
      try {
        res = await apiRequest<RealmListCharactersResponse>('GET', '/api/v1/characters', {
          auth: 'required',
          kind: 'mcp',
          op: 'enterRealm',
        })
      } catch (err) {
        if (startEpoch === epoch && !lost && sessionToken !== null && currentState === 'connecting_realm') {
          setState(prevState === 'realm_ready' ? 'realm_ready' : 'authenticated')
        }
        throw err
      }
      assertEpoch(startEpoch, 'mcp', 'enterRealm')
      const hydrated = Array.isArray(res.characters)
        ? res.characters.map((c) => hydrateRealmCharacterSummary(c))
        : []
      knownChars = hydrated
      setState('realm_ready')
      return knownChars
    },

    async realmLogon(realm?: string): Promise<readonly CharSummary[]> {
      return await flow.enterRealm(realm)
    },

    async listCharacters(): Promise<readonly CharSummary[]> {
      const startEpoch = epoch
      const res = await apiRequest<RealmListCharactersResponse>('GET', '/api/v1/characters', {
        auth: 'required',
        kind: 'mcp',
        op: 'listCharacters',
      })
      assertEpoch(startEpoch, 'mcp', 'listCharacters')
      knownChars = Array.isArray(res.characters)
        ? res.characters.map((c) => hydrateRealmCharacterSummary(c))
        : []
      return knownChars
    },

    async listChars(): Promise<readonly CharSummary[]> {
      return await flow.listCharacters()
    },

    async createCharacter(spec: CharCreateSpec): Promise<void> {
      const startEpoch = epoch
      const body: RealmCreateCharacterRequest = {
        name: spec.name,
        classId: spec.classId,
        ...(spec.expansion !== undefined ? { expansion: spec.expansion } : {}),
        ...(spec.hardcore !== undefined ? { hardcore: spec.hardcore } : {}),
        ...(spec.ladder !== undefined ? { ladder: spec.ladder } : {}),
      }
      const res = await apiRequest<RealmCharacterResponse>('POST', '/api/v1/characters', {
        auth: 'required',
        kind: 'mcp',
        op: 'createCharacter',
        body,
      })
      assertEpoch(startEpoch, 'mcp', 'createCharacter')
      if (res.character) {
        const hydrated = hydrateRealmCharacterSummary(res.character)
        upsertKnownChar(hydrated)
        applySelectedChar(hydrated)
      } else {
        selectedCharName = spec.name
        selectedCharClass = spec.classId
        selectedCharHardcore = Boolean(spec.hardcore)
        selectedCharExpansion = spec.expansion ?? true
        selectedCharLadder = Boolean(spec.ladder)
      }
    },

    async createChar(
      specOrName: CharCreateSpec | string,
      classId: CharClassId = 1,
      opts?: { readonly expansion?: boolean; readonly hardcore?: boolean; readonly ladder?: boolean },
    ): Promise<void> {
      if (typeof specOrName === 'string') {
        await flow.createCharacter({
          name: specOrName,
          classId,
          expansion: opts?.expansion,
          hardcore: opts?.hardcore,
          ladder: opts?.ladder,
        })
      } else {
        await flow.createCharacter(specOrName)
      }
    },

    async deleteCharacter(name: string): Promise<void> {
      const startEpoch = epoch
      const encodedName = encodeRealmPathSegment(name, 'character name')
      await apiRequest<RealmDeleteCharacterResponse>('DELETE', `/api/v1/characters/${encodedName}`, {
        auth: 'required',
        kind: 'mcp',
        op: 'deleteCharacter',
      })
      assertEpoch(startEpoch, 'mcp', 'deleteCharacter')
      const lower = name.toLowerCase()
      knownChars = knownChars.filter((c) => c.name.toLowerCase() !== lower)
      if (selectedCharName.toLowerCase() === lower) {
        clearSelectedCharSelection()
      }
    },

    async deleteChar(name: string): Promise<void> {
      await flow.deleteCharacter(name)
    },

    async upgradeCharacter(name: string): Promise<void> {
      const startEpoch = epoch
      const encodedName = encodeRealmPathSegment(name, 'character name')
      const res = await apiRequest<RealmCharacterResponse>(
        'POST',
        `/api/v1/characters/${encodedName}/upgrade`,
        {
          auth: 'required',
          kind: 'mcp',
          op: 'upgradeCharacter',
          body: {},
        },
      )
      assertEpoch(startEpoch, 'mcp', 'upgradeCharacter')
      if (res.character) {
        const hydrated = hydrateRealmCharacterSummary(res.character)
        upsertKnownChar(hydrated)
        if (selectedCharName.toLowerCase() === name.toLowerCase()) {
          applySelectedChar(hydrated)
        }
      } else if (selectedCharName.toLowerCase() === name.toLowerCase()) {
        selectedCharExpansion = true
      }
    },

    async upgradeChar(name: string): Promise<void> {
      await flow.upgradeCharacter(name)
    },

    async selectCharacter(name: string): Promise<void> {
      const startEpoch = epoch
      const encodedName = encodeRealmPathSegment(name, 'character name')
      const res = await apiRequest<RealmCharacterResponse>(
        'POST',
        `/api/v1/characters/${encodedName}/select`,
        {
          auth: 'required',
          kind: 'mcp',
          op: 'selectCharacter',
          body: {},
        },
      )
      assertEpoch(startEpoch, 'mcp', 'selectCharacter')
      if (res.character) {
        const hydrated = hydrateRealmCharacterSummary(res.character)
        upsertKnownChar(hydrated)
        applySelectedChar(hydrated)
      } else {
        selectedCharName = name
        const found = knownChars.find((c) => c.name.toLowerCase() === name.toLowerCase())
        if (found) {
          applySelectedChar(found)
        }
      }
    },

    async charLogon(name: string): Promise<void> {
      await flow.selectCharacter(name)
    },

    async listGames(
      filter = '',
      options?: {
        readonly flags?: number | undefined
        readonly onGame?: ((game: GameListEntry, games: readonly GameListEntry[]) => void) | undefined
      },
    ): Promise<readonly GameListEntry[]> {
      const startEpoch = epoch
      const hardcore =
        options?.flags !== undefined
          ? (options.flags & 0x800) !== 0
          : selectedCharName
            ? selectedCharHardcore
            : undefined
      const qs = buildQueryString([
        ['filter', filter || undefined],
        ['hardcore', hardcore],
        ['expansion', selectedCharName ? selectedCharExpansion : undefined],
        ['ladder', selectedCharName ? selectedCharLadder : undefined],
      ])
      const res = await apiRequest<RealmListGamesResponse>('GET', `/api/v1/games${qs}`, {
        auth: 'required',
        kind: 'mcp',
        op: 'listGames',
      })
      assertEpoch(startEpoch, 'mcp', 'listGames')
      const games = Array.isArray(res.games) ? res.games : []
      if (options?.onGame) {
        const partial: GameListEntry[] = []
        for (const game of games) {
          partial.push(game)
          options.onGame(game, partial)
        }
      }
      return games
    },

    async getGameInfo(name: string): Promise<GameInfoDetail> {
      const startEpoch = epoch
      const encodedName = encodeRealmPathSegment(name, 'game name')
      const res = await apiRequest<RealmGetGameInfoResponse>('GET', `/api/v1/games/${encodedName}`, {
        auth: 'required',
        kind: 'mcp',
        op: 'getGameInfo',
      })
      assertEpoch(startEpoch, 'mcp', 'getGameInfo')
      return res.game
    },

    async createGame(spec: GameCreateSpec): Promise<void> {
      requireToken('mcp', 'createGame')
      const startEpoch = epoch
      const charName = selectedCharName || knownChars[0]?.name || ''
      if (!charName) {
        throw new ProtocolError('Cannot createGame before selectCharacter()', { proto: 'mcp' })
      }
      const body: RealmCreateGameRequest = {
        name: spec.name,
        charName,
        ...(spec.password !== undefined ? { password: spec.password } : {}),
        ...(spec.description !== undefined ? { description: spec.description } : {}),
        ...(spec.difficulty !== undefined ? { difficulty: spec.difficulty } : {}),
        ...(spec.maxPlayers !== undefined ? { maxPlayers: spec.maxPlayers } : {}),
        // 1.13c MCP 0x03 CreateGame uses 0xFF as "no level-difference restriction" sentinel.
        ...(spec.levelDiff !== undefined && spec.levelDiff !== 0xff ? { levelDiff: spec.levelDiff } : {}),
      }
      await apiRequest<RealmCreateGameResponse>('POST', '/api/v1/games', {
        auth: 'required',
        kind: 'mcp',
        op: 'createGame',
        body,
      })
      assertEpoch(startEpoch, 'mcp', 'createGame')
    },

    async joinGame(name: string, password = ''): Promise<GameServerAdapter> {
      const token = requireToken('mcp', 'joinGame')
      if (!selectedCharName) {
        throw new ProtocolError('Cannot joinGame before selectCharacter()', { proto: 'mcp' })
      }
      const startEpoch = epoch
      const encodedName = encodeRealmPathSegment(name, 'game name')
      const charNameForJoin = selectedCharName
      const charClassForJoin = selectedCharClass
      const charExpansionForJoin = selectedCharExpansion

      // Close any prior game session cleanly before issuing a new join.
      closeGameSessionOnly()

      const reqBody: RealmJoinGameRequest = {
        password,
        charName: charNameForJoin,
      }
      const ticket = await apiRequest<RealmJoinGameTicket>(
        'POST',
        `/api/v1/games/${encodedName}/join`,
        {
          auth: 'required',
          kind: 'mcp',
          op: 'joinGame',
          body: reqBody,
        },
      )
      assertEpoch(startEpoch, 'd2gs', 'joinGame')

      const validatedWsGamePath = validateRealmWsPath(
        ticket.wsGamePath || '/ws/game',
        'wsGamePath',
      )
      const wsUrl = realmHttpBaseToWsUrl(baseUrl, validatedWsGamePath)
      setState('connecting_game')

      let gameStream: RealmGameWsStream
      let cancelWsConnect: ((err: Error) => void) | null = null
      try {
        gameStream = await connectRealmGameWsStream({
          url: wsUrl,
          sessionToken: token,
          gameSessionId: ticket.gameSessionId,
          gameId: ticket.gameId,
          gameToken: ticket.gameToken,
          charName: charNameForJoin,
          version: REALM_GAME_PROTOCOL_VERSION_113C,
          label: 'd2gs',
          timeoutMs: wsConnectTimeoutMs,
          clock,
          WebSocketCtor: getWsCtor(),
          autoResumeEnabled: false,
          ...(config.sessionResume !== undefined ? { sessionResume: config.sessionResume } : {}),
          onCancelRegister: (cancel) => {
            cancelWsConnect = cancel
            abortPendingGameConnect = cancel
          },
        })
      } catch (err) {
        if (abortPendingGameConnect === cancelWsConnect) {
          abortPendingGameConnect = null
        }
        if (startEpoch === epoch && !lost) {
          setState(sessionToken ? 'realm_ready' : 'idle')
        }
        throw err
      }
      if (abortPendingGameConnect === cancelWsConnect) {
        abortPendingGameConnect = null
      }
      if (startEpoch !== epoch) {
        gameStream.close()
        throw new ClosedError('d2gs', 'RealmOnlineFlow was closed while D2GS was connecting')
      }

      // 1.13c C2S 0x68 wire layout (`D2Game.dll:0x6FC4A740` / `encodeC2sGameLogon`):
      // +1 (u32 LE, `gameHash` param) = dwToken (`ticket.gameToken`),
      // +5 (u16 LE, `gameToken` param) = wGameId (`ticket.gameId & 0xffff`).
      const session = new D2gsSession({
        stream: gameStream,
        logon: {
          gameHash: (ticket.gameHash ?? ticket.gameToken) >>> 0,
          gameToken: ticket.gameId & 0xffff,
          charClass: charClassForJoin,
          charName: charNameForJoin,
          expansion: charExpansionForJoin,
          versionByte: REALM_GAME_PROTOCOL_VERSION_113C,
        },
        clock,
        tap: config.tap,
      })
      const adapter = new D2gsAdapter({
        session,
        tables,
        encoding,
        clock,
        controlSource: gameStream,
      })
      d2gsSession = session
      activeGameStream = gameStream
      unsubActiveGameResume = gameStream.onResume((ev) => {
        if (activeGameStream === gameStream && !lost) {
          gameResumeEmitter.emit(ev)
        }
      })

      let gameDroppedAfterIngame = false
      let cancelHandshake: ((err: Error) => void) | null = null
      try {
        await new Promise<void>((resolve, reject) => {
          let settled = false
          let cancelTimer: () => void = () => {}
          let unsubState: () => void = () => {}
          let unsubErr: () => void = () => {}

          const cleanup = (): void => {
            cancelTimer()
            unsubState()
            unsubErr()
            if (abortPendingGameConnect === cancelHandshake) {
              abortPendingGameConnect = null
            }
          }

          cancelHandshake = (err: Error): void => {
            if (settled) return
            settled = true
            cleanup()
            reject(err)
          }
          abortPendingGameConnect = cancelHandshake

          cancelTimer = clock.setTimeout(() => {
            if (settled) return
            settled = true
            cleanup()
            reject(
              new ProtocolError(`D2GS handshake timed out (state=${session.state})`, {
                proto: 'd2gs',
              }),
            )
          }, gameHandshakeTimeoutMs)

          const handleState = (s: typeof session.state): void => {
            if (settled) return
            if (s === 'ingame') {
              settled = true
              cleanup()
              if (startEpoch !== epoch) {
                reject(new ClosedError('d2gs', 'RealmOnlineFlow was closed during D2GS handshake'))
                return
              }
              watchGameConnection(session, () => {
                gameDroppedAfterIngame = true
              })
              gameStream.setAutoResumeEnabled(config.sessionResume?.enabled !== false)
              setState('ingame')
              resolve()
            } else if (s === 'closed') {
              settled = true
              cleanup()
              reject(
                new ProtocolError('D2GS connection closed during handshake', { proto: 'd2gs' }),
              )
            }
          }

          unsubState = session.onState(handleState)
          unsubErr = session.onError((err) => {
            if (settled) return
            settled = true
            cleanup()
            reject(err)
          })
          if (session.state !== 'connecting') {
            handleState(session.state)
          }
        })
      } catch (err) {
        if (d2gsSession === session) {
          d2gsSession = undefined
          detachActiveGameStream(true)
          try {
            session.leaveAndClose()
          } catch {
            // Already closed.
          }
          if (startEpoch === epoch && !lost) setState(sessionToken ? 'realm_ready' : 'idle')
        } else if (activeGameStream === gameStream) {
          detachActiveGameStream(true)
        }
        throw err
      }

      if (startEpoch !== epoch || (!gameDroppedAfterIngame && d2gsSession !== session)) {
        if (activeGameStream === gameStream) {
          detachActiveGameStream(true)
        }
        try {
          session.leaveAndClose()
        } catch {
          // Already closed.
        }
        throw new ClosedError('d2gs', 'RealmOnlineFlow was closed during D2GS join')
      }

      return adapter
    },

    async enterChat(): Promise<void> {
      const token = requireToken('bncs', 'enterChat')
      if (pendingLost?.session === 'bncs') {
        throw new ClosedError('bncs', pendingLost.message)
      }
      if (chatWs && chatAuthed) return
      if (chatConnectPromise) {
        await chatConnectPromise
        return
      }
      // Strictly NO token in query string — authenticate ONLY via the first JSON frame.
      const wsUrl = realmHttpBaseToWsUrl(baseUrl, chatWsPath)
      const startEpoch = epoch
      const Ctor = getWsCtor()

      const promise = new Promise<void>((resolve, reject) => {
        let settled = false
        let cancelTimer: () => void = () => {}
        let chatSocketError = false
        let ws: RealmWebSocketLike
        try {
          ws = new Ctor(wsUrl)
        } catch (err) {
          const e = err instanceof Error ? err : new Error(String(err))
          reportOrDeferSessionLoss({
            session: 'bncs',
            cause: 'connect_failed',
            message: `Realm auth/chat connect failed: ${errorText(e)}`,
            error: e,
          })
          reject(e)
          return
        }
        chatWs = ws
        chatAuthed = false

        const clearSocket = (): void => {
          ws.onopen = null
          ws.onmessage = null
          ws.onerror = null
          ws.onclose = null
          try {
            ws.close(WS_CLOSE_NORMAL)
          } catch {
            // ignore
          }
          if (chatWs === ws) {
            chatWs = null
            chatAuthed = false
            chatConnectPromise = null
          }
        }

        const abortLocally = (err: Error): void => {
          if (settled) return
          settled = true
          cancelTimer()
          if (abortPendingChatConnect === abortLocally) {
            abortPendingChatConnect = null
          }
          clearSocket()
          reject(err)
        }
        abortPendingChatConnect = abortLocally

        const failAuth = (
          err: Error,
          cause: 'connect_failed' | 'timeout' | 'closed' | 'error',
        ): void => {
          if (settled) return
          settled = true
          cancelTimer()
          if (abortPendingChatConnect === abortLocally) {
            abortPendingChatConnect = null
          }
          clearSocket()
          if (startEpoch === epoch && !lost) {
            reportOrDeferSessionLoss({
              session: 'bncs',
              cause,
              message: `Realm auth/chat handshake failed: ${errorText(err)}`,
              error: err,
            })
          }
          reject(err)
        }

        cancelTimer = clock.setTimeout(() => {
          failAuth(
            new TimeoutError('bncs', wsConnectTimeoutMs, `Chat WS auth (${wsUrl})`),
            'timeout',
          )
        }, wsConnectTimeoutMs)

        if (settled) return

        ws.onopen = () => {
          if (settled || startEpoch !== epoch) return
          try {
            const authMsg: RealmChatC2sMessage = { type: 'auth', token }
            ws.send(JSON.stringify(authMsg))
          } catch (err) {
            failAuth(err instanceof Error ? err : new Error(String(err)), 'error')
          }
        }

        ws.onmessage = (ev: { readonly data: unknown }) => {
          if (startEpoch !== epoch || chatWs !== ws) return
          const msg = parseIncomingChatMessage(ev.data)
          if (!msg) return
          if (!settled) {
            if (msg.type === 'auth_ok') {
              settled = true
              cancelTimer()
              if (abortPendingChatConnect === abortLocally) {
                abortPendingChatConnect = null
              }
              chatAuthed = true
              resolve()
            } else if (msg.type === 'error') {
              const raw = msg as { readonly code?: unknown; readonly message?: unknown }
              const code =
                typeof raw.code === 'string' && raw.code.length > 0 ? raw.code : 'UNAUTHENTICATED'
              const message =
                typeof raw.message === 'string' && raw.message.length > 0
                  ? raw.message
                  : 'Chat authentication rejected'
              failAuth(new RealmApiError(code, message, 401, { endpoint: chatWsPath }), 'closed')
            }
            // Drop any pre-auth chat_event frames until auth_ok completes.
            return
          }
          if (
            chatAuthed &&
            startEpoch === epoch &&
            chatWs === ws &&
            msg.type === 'chat_event' &&
            msg.event &&
            typeof msg.event === 'object'
          ) {
            chatEmitter.emit(msg.event)
          }
        }

        ws.onerror = () => {
          if (!settled) {
            if (ws.readyState >= WS_READY_STATE_CLOSED) {
              failAuth(
                new ProtocolError(`Chat WebSocket error (${wsUrl})`, { proto: 'bncs' }),
                'connect_failed',
              )
            } else {
              chatSocketError = true
            }
            return
          }
          if (lost || chatWs !== ws) return
          if (ws.readyState >= WS_READY_STATE_CLOSED) {
            const closeInfo = describeClose('bncs', {
              kind: 'error',
              error: new ProtocolError(`Chat WebSocket error (${wsUrl})`, { proto: 'bncs' }),
            })
            closeChatSocket()
            reportOrDeferSessionLoss(closeInfo)
          } else {
            chatSocketError = true
          }
        }

        ws.onclose = (ev: { readonly code?: number; readonly reason?: string }) => {
          if (!settled) {
            failAuth(
              new ProtocolError(
                `${chatSocketError ? 'Chat WebSocket error' : 'Chat WebSocket closed before auth_ok'} (code=${String(ev.code ?? 'unknown')}${ev.reason ? `, reason="${ev.reason}"` : ''})`,
                { proto: 'bncs' },
              ),
              chatSocketError ? 'connect_failed' : 'closed',
            )
            return
          }
          if (lost || chatWs !== ws) return
          const closeInfo = chatSocketError
            ? describeClose('bncs', {
                kind: 'error',
                error: new ProtocolError(
                  `Chat WebSocket error (${wsUrl}, code=${String(ev.code ?? 'unknown')}${ev.reason ? `, reason="${ev.reason}"` : ''})`,
                  { proto: 'bncs' },
                ),
              })
            : describeClose('bncs', {
                kind: 'remote',
                ...(ev.code !== undefined ? { code: ev.code } : {}),
                ...(ev.reason ? { reason: ev.reason } : {}),
              })
          closeChatSocket()
          reportOrDeferSessionLoss(closeInfo)
        }
      })

      chatConnectPromise = promise
      try {
        await promise
      } finally {
        if (chatConnectPromise === promise) {
          chatConnectPromise = null
        }
      }
    },

    async joinChannel(channel: string): Promise<void> {
      requireToken('bncs', 'joinChannel')
      if (pendingLost?.session === 'bncs') {
        throw new ClosedError('bncs', pendingLost.message)
      }
      if (!chatWs || !chatAuthed) {
        await flow.enterChat()
      }
      sendChatMessage({ type: 'join_channel', channel })
    },

    async sendChannelChat(text: string): Promise<void> {
      requireToken('bncs', 'sendChannelChat')
      if (pendingLost?.session === 'bncs') {
        throw new ClosedError('bncs', pendingLost.message)
      }
      if (!chatWs || !chatAuthed) {
        await flow.enterChat()
      }
      if (text.trimStart().startsWith('/')) {
        sendChatMessage({ type: 'command', text })
      } else {
        sendChatMessage({ type: 'say', text })
      }
    },

    async sendChat(text: string): Promise<void> {
      await flow.sendChannelChat(text)
    },

    onChannelEvent(cb: (ev: ChatEvent) => void): () => void {
      return chatEmitter.on(cb)
    },

    onChatEvent(cb: (ev: ChatEvent) => void): () => void {
      return chatEmitter.on(cb)
    },

    async leaveToLobby(): Promise<void> {
      const startEpoch = epoch
      const game = d2gsSession
      d2gsSession = undefined
      detachActiveGameStream(true)
      if (game) {
        try {
          await game.leaveGracefully()
        } catch {
          // Already closed.
        }
      }
      if (startEpoch !== epoch || lost) return
      if (pendingLost) {
        const { flowState: _flowState, ...info } = pendingLost
        declareLost(info)
        return
      }
      setState(sessionToken ? 'realm_ready' : 'idle')
    },

    async close(): Promise<void> {
      await bestEffortLogoutAndClose()
    },

    async getLadder(query?: RealmLadderQuery): Promise<RealmLadderResponse> {
      const startEpoch = epoch
      const qs = buildQueryString([
        ['mode', query?.mode],
        ['charClass', query?.charClass],
        ['offset', query?.offset],
        ['limit', query?.limit],
      ])
      const res = await apiRequest<RealmLadderResponse>('GET', `/api/v1/ladder${qs}`, {
        auth: 'optional',
        kind: 'mcp',
        op: 'getLadder',
      })
      assertEpoch(startEpoch, 'mcp', 'getLadder')
      return {
        entries: Array.isArray(res.entries) ? res.entries : [],
        total: typeof res.total === 'number' ? res.total : 0,
      }
    },

    async listFriends(): Promise<RealmListFriendsResponse> {
      const startEpoch = epoch
      const res = await apiRequest<RealmListFriendsResponse>('GET', '/api/v1/friends', {
        auth: 'required',
        kind: 'bncs',
        op: 'listFriends',
      })
      assertEpoch(startEpoch, 'bncs', 'listFriends')
      return {
        friends: Array.isArray(res.friends) ? res.friends : [],
        maxFriends: typeof res.maxFriends === 'number' ? res.maxFriends : 25,
      }
    },

    async addFriend(username: string): Promise<RealmAddFriendResponse> {
      const startEpoch = epoch
      const body: RealmAddFriendRequest = { username }
      const res = await apiRequest<RealmAddFriendResponse>('POST', '/api/v1/friends', {
        auth: 'required',
        kind: 'bncs',
        op: 'addFriend',
        body,
      })
      assertEpoch(startEpoch, 'bncs', 'addFriend')
      if (!res.friend || typeof res.friend !== 'object') {
        throw new RealmApiError('PROTOCOL_ERROR', 'Add friend response missing friend entry', 502, {
          endpoint: '/api/v1/friends',
        })
      }
      return {
        friend: res.friend,
        friends: Array.isArray(res.friends) ? res.friends : [],
        maxFriends: typeof res.maxFriends === 'number' ? res.maxFriends : 25,
      }
    },

    async removeFriend(username: string): Promise<RealmRemoveFriendResponse> {
      const startEpoch = epoch
      const encoded = encodeRealmPathSegment(username, 'friend username')
      const res = await apiRequest<RealmRemoveFriendResponse>(
        'DELETE',
        `/api/v1/friends/${encoded}`,
        {
          auth: 'required',
          kind: 'bncs',
          op: 'removeFriend',
        },
      )
      assertEpoch(startEpoch, 'bncs', 'removeFriend')
      return {
        removed: typeof res.removed === 'string' ? res.removed : username,
        friends: Array.isArray(res.friends) ? res.friends : [],
        maxFriends: typeof res.maxFriends === 'number' ? res.maxFriends : 25,
      }
    },

    async listSquelched(): Promise<RealmListSquelchResponse> {
      const startEpoch = epoch
      const res = await apiRequest<RealmListSquelchResponse>('GET', '/api/v1/squelch', {
        auth: 'required',
        kind: 'bncs',
        op: 'listSquelched',
      })
      assertEpoch(startEpoch, 'bncs', 'listSquelched')
      return {
        squelched: Array.isArray(res.squelched) ? res.squelched : [],
        maxSquelched: typeof res.maxSquelched === 'number' ? res.maxSquelched : 50,
      }
    },

    async squelchUser(username: string): Promise<RealmAddSquelchResponse> {
      const startEpoch = epoch
      const body: RealmAddSquelchRequest = { username }
      const res = await apiRequest<RealmAddSquelchResponse>('POST', '/api/v1/squelch', {
        auth: 'required',
        kind: 'bncs',
        op: 'squelchUser',
        body,
      })
      assertEpoch(startEpoch, 'bncs', 'squelchUser')
      return {
        squelchedAccount: typeof res.squelchedAccount === 'string' ? res.squelchedAccount : username,
        squelched: Array.isArray(res.squelched) ? res.squelched : [],
        maxSquelched: typeof res.maxSquelched === 'number' ? res.maxSquelched : 50,
      }
    },

    async unsquelchUser(username: string): Promise<RealmRemoveSquelchResponse> {
      const startEpoch = epoch
      const encoded = encodeRealmPathSegment(username, 'squelched username')
      const res = await apiRequest<RealmRemoveSquelchResponse>(
        'DELETE',
        `/api/v1/squelch/${encoded}`,
        {
          auth: 'required',
          kind: 'bncs',
          op: 'unsquelchUser',
        },
      )
      assertEpoch(startEpoch, 'bncs', 'unsquelchUser')
      return {
        removed: typeof res.removed === 'string' ? res.removed : username,
        squelched: Array.isArray(res.squelched) ? res.squelched : [],
        maxSquelched: typeof res.maxSquelched === 'number' ? res.maxSquelched : 50,
      }
    },

    async getMotd(): Promise<RealmMotdResponse> {
      const startEpoch = epoch
      const res = await apiRequest<RealmMotdResponse>('GET', '/api/v1/motd', {
        auth: 'required',
        kind: 'bncs',
        op: 'getMotd',
      })
      assertEpoch(startEpoch, 'bncs', 'getMotd')
      return {
        motd: typeof res.motd === 'string' ? res.motd : '',
        lines: Array.isArray(res.lines) ? res.lines : [],
        updatedAt: typeof res.updatedAt === 'number' ? res.updatedAt : null,
      }
    },
  }

  return flow
}
