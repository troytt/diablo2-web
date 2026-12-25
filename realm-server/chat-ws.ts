/**
 * `/ws/chat` WebSocket handler (`realm-server/chat-ws.ts`, SPEC.md §4.1 B & §6.2).
 *
 * Security & protocol guarantees:
 * - Authenticates EXCLUSIVELY via the first JSON text frame `{ type: 'auth', token }`.
 * - Rejects `?token=` query strings immediately with close code `4001` (never logs token).
 * - Closes unauthenticated sockets after `chatAuthTimeoutMs` (default `5_000 ms`) with `4001`.
 * - Enforces `maxChatFrameBytes` (default `8 KiB`) via `ws` `maxPayload`, rejects binary frames
 *   with `1003`, drops pre-auth non-`auth` frames cleanly.
 * - Enforces outbound `ws.bufferedAmount <= maxWsOutboundBufferBytes` (default `1 MiB`)
 *   backpressure kill (`1008` + `terminate()`).
 * - Wired directly to pure `ChatChannelService` (BNCS non-echo `say`, whispers, slash commands,
 *   channel & global broadcasts).
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { RealmChatS2cMessage } from '../src/netproto/index.ts'
import {
  CHAT_EVENT_IDS,
  canonicalRealmKey,
  type AccountService,
  type ChatChannelService,
  type ChatDispatch,
  type MotdService,
  type RealmClock,
  type RealmSessionRecord,
  type SessionService,
  type SocialService,
} from '../src/server-host/index.ts'
import type { RealmRateBucketConfig } from './config.ts'
import type { GamePresenceChangeEvent } from './game-manager.ts'
import type { RealmLogger } from './logger.ts'
import { normalizeIpAddress } from './rate-limit.ts'

export const MAX_PENDING_CHAT_COMMANDS = 16
const MAX_RATE_KEYS = 50_000
const MIN_RATE_STALE_EVICT_MS = 120_000
const DEFAULT_STATS_RATE_LIMIT: RealmRateBucketConfig = {
  maxRequests: 10,
  windowMs: 10_000,
  burst: 5,
}
const DEFAULT_SOCIAL_RATE_LIMIT: RealmRateBucketConfig = {
  maxRequests: 20,
  windowMs: 10_000,
  burst: 10,
}
const DEFAULT_WHISPER_RATE_LIMIT: RealmRateBucketConfig = {
  maxRequests: 20,
  windowMs: 10_000,
  burst: 10,
}

export interface ChatWsServerOptions {
  readonly chat: ChatChannelService
  readonly sessions: SessionService
  readonly accounts: AccountService
  readonly logger: RealmLogger
  readonly defaultChannel: string
  readonly authTimeoutMs: number
  readonly maxFrameBytes: number
  readonly maxOutboundBufferBytes: number
  readonly statsRateLimit?: RealmRateBucketConfig | undefined
  readonly socialRateLimit?: RealmRateBucketConfig | undefined
  readonly whisperRateLimit?: RealmRateBucketConfig | undefined
  readonly social?: SocialService | undefined
  readonly motd?: MotdService | undefined
  readonly isAccountInGame?: ((accountName: string) => boolean) | undefined
  readonly isShuttingDown?: (() => boolean) | undefined
  readonly clock?: RealmClock | undefined
}

interface ChatRateBucketState {
  tokens: number
  lastRefillMs: number
  lastSeenMs: number
}

function normalizeRateLimitConfig(
  raw: RealmRateBucketConfig | undefined,
  defaults: RealmRateBucketConfig,
): RealmRateBucketConfig {
  const src = raw ?? defaults
  return {
    maxRequests: Number.isFinite(src.maxRequests)
      ? Math.max(1, Math.trunc(src.maxRequests))
      : defaults.maxRequests,
    windowMs: Number.isFinite(src.windowMs)
      ? Math.max(1, Math.trunc(src.windowMs))
      : defaults.windowMs,
    burst: Number.isFinite(src.burst) ? Math.max(1, Math.trunc(src.burst)) : defaults.burst,
  }
}

function formatFriendIdentity(accountName: string, charName?: string): string {
  const trimmedChar = charName !== undefined ? charName.trim() : ''
  return trimmedChar.length > 0 ? `${trimmedChar} (*${accountName})` : accountName
}

interface ChatConnection {
  readonly ws: WebSocket
  readonly ip: string
  authed: boolean
  authInProgress: boolean
  closed: boolean
  accountName: string | null
  sessionToken: string | null
  pendingToken: string | null
  pendingAccountKey: string | null
  authDirty: boolean
  authTimer: ReturnType<typeof setTimeout> | null
  pendingCommands: number
  commandQueueTail: Promise<void> | null
}

function rawDataToUtf8(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const MAX_AUTH_RECHECK_ATTEMPTS = 8

const FORBIDDEN_QUERY_TOKEN_KEYS = new Set<string>([
  'token',
  'sessiontoken',
  'access_token',
  'auth',
  'authorization',
  'bearer',
])

function hasForbiddenQueryToken(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_QUERY_TOKEN_KEYS.has(key.trim().toLowerCase())) {
      return true
    }
  }
  return false
}

export class ChatWsServer {
  private readonly wss: WebSocketServer
  private readonly chat: ChatChannelService
  private readonly sessions: SessionService
  private readonly accounts: AccountService
  private readonly logger: RealmLogger
  private readonly defaultChannel: string
  private readonly authTimeoutMs: number
  private readonly maxOutboundBufferBytes: number
  private readonly statsRateLimit: RealmRateBucketConfig
  private readonly socialRateLimit: RealmRateBucketConfig
  private readonly whisperRateLimit: RealmRateBucketConfig
  private readonly social?: SocialService | undefined
  private readonly motd?: MotdService | undefined
  private readonly isAccountInGame?: ((accountName: string) => boolean) | undefined
  private readonly isShuttingDown?: (() => boolean) | undefined
  private readonly clock: RealmClock

  private readonly allConns = new Set<ChatConnection>()
  private readonly connsByAccount = new Map<string, Set<ChatConnection>>()
  private readonly connsByToken = new Map<string, Set<ChatConnection>>()
  private readonly pendingAuthConns = new Set<ChatConnection>()
  private readonly statsAccountBuckets = new Map<string, ChatRateBucketState>()
  private readonly statsIpBuckets = new Map<string, ChatRateBucketState>()
  private readonly socialAccountBuckets = new Map<string, ChatRateBucketState>()
  private readonly socialIpBuckets = new Map<string, ChatRateBucketState>()
  private readonly whisperAccountBuckets = new Map<string, ChatRateBucketState>()
  private readonly whisperIpBuckets = new Map<string, ChatRateBucketState>()
  private readonly presenceQueueByActor = new Map<string, Promise<void>>()
  private readonly activeGamesByActor = new Map<string, Set<number>>()
  private readonly emittedEnteredGameByActor = new Map<string, Set<number>>()
  private readonly deferredOfflineByActor = new Map<string, string | undefined>()
  private closingAll = false

  constructor(options: ChatWsServerOptions) {
    this.chat = options.chat
    this.sessions = options.sessions
    this.accounts = options.accounts
    this.logger = options.logger
    this.defaultChannel = options.defaultChannel
    this.authTimeoutMs = options.authTimeoutMs
    this.maxOutboundBufferBytes = options.maxOutboundBufferBytes
    this.statsRateLimit = normalizeRateLimitConfig(options.statsRateLimit, DEFAULT_STATS_RATE_LIMIT)
    this.socialRateLimit = normalizeRateLimitConfig(
      options.socialRateLimit,
      DEFAULT_SOCIAL_RATE_LIMIT,
    )
    this.whisperRateLimit = normalizeRateLimitConfig(
      options.whisperRateLimit,
      DEFAULT_WHISPER_RATE_LIMIT,
    )
    this.social = options.social
    this.motd = options.motd
    this.isAccountInGame = options.isAccountInGame
    this.isShuttingDown = options.isShuttingDown
    this.clock = options.clock ?? { nowMs: () => Date.now() }
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxFrameBytes,
      perMessageDeflate: false,
    })
  }

  /** Completes WebSocket upgrade for `/ws/chat` (rejects query-string tokens case-insensitively with `4001`). */
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    url: URL,
    clientIp: string,
  ): void {
    const hasQueryToken = hasForbiddenQueryToken(url)

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      // Unconditionally attach an error listener first so mid-handshake resets never crash the daemon (I2).
      ws.on('error', () => {})
      if (hasQueryToken) {
        this.logger.warn('chat-ws', 'Rejected /ws/chat connection supplying token in query string', {
          ip: clientIp,
        })
        this.sendRaw(ws, {
          type: 'error',
          code: 'UNAUTHENTICATED',
          message: 'Query string tokens are forbidden; send first-frame auth message',
        })
        try {
          ws.close(4001, 'Query string token forbidden')
        } catch {
          ws.terminate()
        }
        return
      }
      this.attachConnection(ws, clientIp)
    })
  }

  private attachConnection(ws: WebSocket, ip: string): void {
    const conn: ChatConnection = {
      ws,
      ip,
      authed: false,
      authInProgress: false,
      closed: false,
      accountName: null,
      sessionToken: null,
      pendingToken: null,
      pendingAccountKey: null,
      authDirty: false,
      authTimer: null,
      pendingCommands: 0,
      commandQueueTail: null,
    }
    this.allConns.add(conn)

    conn.authTimer = setTimeout(() => {
      conn.authTimer = null
      if (!conn.authed && !conn.closed) {
        this.logger.debug('chat-ws', 'Closing unauthenticated /ws/chat socket on timeout', { ip })
        this.sendToConn(conn, {
          type: 'error',
          code: 'UNAUTHENTICATED',
          message: 'Authentication timed out',
        })
        this.closeConn(conn, 4001, 'UNAUTHENTICATED')
      }
    }, this.authTimeoutMs)

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (conn.closed) return
      if (isBinary) {
        this.sendToConn(conn, {
          type: 'error',
          code: 'PROTOCOL_ERROR',
          message: 'Binary frames are not supported on /ws/chat',
        })
        this.closeConn(conn, 1003, 'Binary frames rejected')
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(rawDataToUtf8(data))
      } catch {
        if (!conn.authed) return
        this.sendToConn(conn, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'Malformed JSON frame',
        })
        return
      }
      if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
        if (!conn.authed) return
        this.sendToConn(conn, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'Chat frame must be a JSON object with string "type"',
        })
        return
      }

      if (!conn.authed) {
        // Strictly drop all pre-auth non-auth frames (wait for valid first-frame auth or 5s timeout).
        if (parsed.type !== 'auth' || conn.authInProgress) {
          return
        }
        const token = typeof parsed.token === 'string' ? parsed.token.trim() : ''
        if (token.length === 0) {
          this.sendToConn(conn, {
            type: 'error',
            code: 'UNAUTHENTICATED',
            message: 'Missing session token',
          })
          this.closeConn(conn, 4001, 'UNAUTHENTICATED')
          return
        }
        conn.authInProgress = true
        void this.completeAuth(conn, token)
        return
      }

      this.handleAuthenticatedMessage(conn, parsed)
    })

    ws.on('close', () => {
      this.cleanupConn(conn)
    })
    ws.on('error', () => {
      this.cleanupConn(conn)
    })
  }

  private async completeAuth(conn: ChatConnection, token: string): Promise<void> {
    conn.pendingToken = token
    conn.pendingAccountKey = null
    conn.authDirty = false
    this.pendingAuthConns.add(conn)
    try {
      let verifiedSession: RealmSessionRecord | null = null
      let verifiedSquelched: readonly string[] | undefined
      let attempts = 0
      while (true) {
        conn.authDirty = false
        const session = await this.sessions.verifySession(token)
        if (conn.closed) return
        if (session === null) {
          this.sendToConn(conn, {
            type: 'error',
            code: 'UNAUTHENTICATED',
            message: 'Invalid or expired session token',
          })
          this.closeConn(conn, 4001, 'UNAUTHENTICATED')
          return
        }
        conn.pendingAccountKey = canonicalRealmKey(session.accountName)
        const acct = await this.accounts.getAccount(session.accountName)
        if (conn.closed) return
        if (acct === null || acct.banned) {
          this.sendToConn(conn, {
            type: 'error',
            code: acct?.banned ? 'ACCOUNT_BANNED' : 'UNAUTHENTICATED',
            message: acct?.banned ? 'Account is banned' : 'Account not found',
          })
          this.closeConn(conn, 4001, acct?.banned ? 'ACCOUNT_BANNED' : 'UNAUTHENTICATED')
          return
        }
        let squelchedAccounts: readonly string[] | undefined
        if (this.social !== undefined) {
          const socialRecord = await this.social.getSocialRecord(session.accountName)
          if (conn.closed) return
          squelchedAccounts = socialRecord.squelched
        }
        if (!conn.authDirty) {
          verifiedSession = session
          verifiedSquelched = squelchedAccounts
          break
        }
        attempts++
        if (attempts >= MAX_AUTH_RECHECK_ATTEMPTS) {
          this.closeConn(conn, 1011, 'Authentication contention')
          return
        }
      }
      const session = verifiedSession

      if (conn.authTimer !== null) {
        clearTimeout(conn.authTimer)
        conn.authTimer = null
      }
      this.pendingAuthConns.delete(conn)
      conn.pendingToken = null
      conn.pendingAccountKey = null
      conn.authDirty = false
      conn.authed = true
      conn.authInProgress = false
      conn.accountName = session.accountName
      conn.sessionToken = token

      const acctKey = canonicalRealmKey(session.accountName)
      let acctSet = this.connsByAccount.get(acctKey)
      const alreadyConnected = acctSet !== undefined && acctSet.size > 0
      if (acctSet === undefined) {
        acctSet = new Set()
        this.connsByAccount.set(acctKey, acctSet)
      }
      acctSet.add(conn)

      let tokSet = this.connsByToken.get(token)
      if (tokSet === undefined) {
        tokSet = new Set()
        this.connsByToken.set(token, tokSet)
      }
      tokSet.add(conn)

      if (!alreadyConnected) {
        this.deferredOfflineByActor.delete(acctKey)
        const dispatches = this.chat.connect(session.accountName, {
          channel: this.defaultChannel,
          ...(session.selectedCharName !== undefined ? { charName: session.selectedCharName } : {}),
          ...(verifiedSquelched !== undefined ? { squelchedAccounts: verifiedSquelched } : {}),
        })
        const channel = this.chat.getUserChannel(session.accountName) ?? this.defaultChannel
        // Strictly send `auth_ok` BEFORE any `chat_event` frames!
        this.sendToConn(conn, { type: 'auth_ok', account: session.accountName, channel })
        this.flushDispatches(dispatches)
        this.sendMotdToConn(conn)
        this.notifyFriendsOnline(session.accountName, session.selectedCharName)
      } else {
        // Multi-socket tab: preserve live authoritative squelch state (never overwrite with stale snapshot).
        if (session.selectedCharName !== undefined) {
          this.chat.setActiveCharacter(session.accountName, session.selectedCharName)
        }
        const channel = this.chat.getUserChannel(session.accountName) ?? this.defaultChannel
        this.sendToConn(conn, { type: 'auth_ok', account: session.accountName, channel })
        const selfInfo = this.chat.getUserInfo(session.accountName)
        const roster = this.chat.listUsersForViewer(channel, session.accountName)
        const display = selfInfo?.charName ?? session.selectedCharName ?? session.accountName
        this.sendToConn(conn, {
          type: 'chat_event',
          event: {
            eventId: CHAT_EVENT_IDS.channel,
            kind: 'channel',
            userFlags: selfInfo?.userFlags ?? 0,
            ping: selfInfo?.ping ?? 0,
            username: display,
            text: channel,
          },
        })
        for (const member of roster) {
          this.sendToConn(conn, {
            type: 'chat_event',
            event: {
              eventId: CHAT_EVENT_IDS.showUser,
              kind: 'showUser',
              userFlags: member.userFlags,
              ping: member.ping,
              username: member.charName ?? member.accountName,
              text: '',
            },
          })
        }
        this.sendMotdToConn(conn)
      }
    } catch (err) {
      this.logger.warn('chat-ws', 'Error during /ws/chat auth', {
        ip: conn.ip,
        error: err instanceof Error ? err.message : String(err),
      })
      this.closeConn(conn, 1011, 'Authentication error')
    } finally {
      this.pendingAuthConns.delete(conn)
      conn.pendingToken = null
      conn.pendingAccountKey = null
      conn.authDirty = false
    }
  }

  private sendMotdToConn(conn: ChatConnection): void {
    if (this.motd === undefined || conn.closed || conn.accountName === null) return
    const snap = this.motd.getMotd()
    if (snap.lines.length === 0) return
    const dispatches = this.chat.buildMotdDispatches(conn.accountName, snap.lines)
    for (const d of dispatches) {
      this.sendToConn(conn, { type: 'chat_event', event: d.event })
    }
  }

  private isNotificationSuppressed(): boolean {
    return this.closingAll || this.isShuttingDown?.() === true
  }

  private isActorInAnyGame(accountName: string, acctKey: string): boolean {
    if (this.isAccountInGame?.(accountName) === true) return true
    const activeSet = this.activeGamesByActor.get(acctKey)
    return activeSet !== undefined && activeSet.size > 0
  }

  private enqueueActorPresence(actorAccount: string, task: () => Promise<void>): void {
    if (this.social === undefined || this.isNotificationSuppressed()) return
    const actorKey = canonicalRealmKey(actorAccount)
    const prev = this.presenceQueueByActor.get(actorKey)
    const run = async (): Promise<void> => {
      if (this.isNotificationSuppressed()) return
      try {
        await task()
      } catch (err) {
        this.logger.warn('chat-ws', 'Error delivering friend presence notification', {
          accountName: actorAccount,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    const next: Promise<void> = (prev !== undefined ? prev.then(run, run) : run()).finally(() => {
      if (this.presenceQueueByActor.get(actorKey) === next) {
        this.presenceQueueByActor.delete(actorKey)
      }
    })
    this.presenceQueueByActor.set(actorKey, next)
  }

  private notifyFriendsOnline(accountName: string, fallbackCharName?: string): void {
    if (this.social === undefined || this.isNotificationSuppressed()) return
    const acctKey = canonicalRealmKey(accountName)
    this.enqueueActorPresence(accountName, async () => {
      if (!this.connsByAccount.has(acctKey)) return
      const mutuals = await this.social!.getMutualFriendsFor(accountName)
      if (this.isNotificationSuppressed() || !this.connsByAccount.has(acctKey) || mutuals.length === 0) {
        return
      }
      const charName = this.chat.getUserInfo(accountName)?.charName ?? fallbackCharName
      const identity = formatFriendIdentity(accountName, charName)
      const dispatches = this.chat.buildFriendNotificationDispatches(
        accountName,
        mutuals,
        `Your friend ${identity} has entered Battle.net.`,
      )
      this.flushDispatches(dispatches)
    })
  }

  private notifyFriendsOffline(accountName: string, charName?: string): void {
    if (this.social === undefined || this.isNotificationSuppressed()) return
    const acctKey = canonicalRealmKey(accountName)
    this.enqueueActorPresence(accountName, async () => {
      if (this.connsByAccount.has(acctKey) || this.isActorInAnyGame(accountName, acctKey)) return
      const mutuals = await this.social!.getMutualFriendsFor(accountName)
      if (
        this.isNotificationSuppressed() ||
        this.connsByAccount.has(acctKey) ||
        this.isActorInAnyGame(accountName, acctKey) ||
        mutuals.length === 0
      ) {
        return
      }
      const identity = formatFriendIdentity(accountName, charName)
      const dispatches = this.chat.buildFriendNotificationDispatches(
        accountName,
        mutuals,
        `Your friend ${identity} has left Battle.net.`,
      )
      this.flushDispatches(dispatches)
    })
  }

  /**
   * Synchronously applies a persisted squelch/unsquelch mutation to live `/ws/chat` state
   * and marks any concurrent in-flight auth for `ownerAccount` dirty so it reloads fresh state.
   */
  applySquelchChanged(
    ownerAccount: string,
    action: 'add' | 'remove',
    targetAccount: string,
  ): void {
    const ownerKey = canonicalRealmKey(ownerAccount)
    for (const pending of this.pendingAuthConns) {
      if (pending.pendingAccountKey === null || pending.pendingAccountKey === ownerKey) {
        pending.authDirty = true
      }
    }
    const dispatches =
      action === 'add'
        ? this.chat.addUserSquelch(ownerAccount, targetAccount)
        : this.chat.removeUserSquelch(ownerAccount, targetAccount)
    if (dispatches.length > 0) {
      this.flushDispatches(dispatches)
    }
  }

  /** Notifies online mutual friends when a player enters a game room (masks private game names). */
  notifyFriendsEnteredGame(ev: GamePresenceChangeEvent): void {
    if (this.social === undefined || this.isNotificationSuppressed()) return
    const acctKey = canonicalRealmKey(ev.accountName)
    let activeSet = this.activeGamesByActor.get(acctKey)
    if (activeSet === undefined) {
      activeSet = new Set()
      this.activeGamesByActor.set(acctKey, activeSet)
    }
    activeSet.add(ev.gameId)

    this.enqueueActorPresence(ev.accountName, async () => {
      if (!this.activeGamesByActor.get(acctKey)?.has(ev.gameId)) return
      if (this.isAccountInGame !== undefined && !this.isAccountInGame(ev.accountName)) return
      const mutuals = await this.social!.getMutualFriendsFor(ev.accountName)
      if (this.isNotificationSuppressed()) return
      if (!this.activeGamesByActor.get(acctKey)?.has(ev.gameId)) return
      if (this.isAccountInGame !== undefined && !this.isAccountInGame(ev.accountName)) return
      let emittedSet = this.emittedEnteredGameByActor.get(acctKey)
      if (emittedSet === undefined) {
        emittedSet = new Set()
        this.emittedEnteredGameByActor.set(acctKey, emittedSet)
      }
      emittedSet.add(ev.gameId)
      if (mutuals.length === 0) return
      const identity = formatFriendIdentity(ev.accountName, ev.charName)
      const productLabel = ev.expansion === false ? 'Diablo II' : 'Diablo II Lord of Destruction'
      const text = ev.hasPassword
        ? `Your friend ${identity} entered a private ${productLabel} game.`
        : `Your friend ${identity} entered a ${productLabel} game called ${ev.gameName}.`
      const dispatches = this.chat.buildFriendNotificationDispatches(ev.accountName, mutuals, text)
      this.flushDispatches(dispatches)
    })
  }

  /**
   * Notifies online mutual friends when a player leaves a game room (only if enter-game was
   * emitted for that `(actor, gameId)`), and closes Battle.net offline presence when neither
   * `/ws/chat` nor any other game remains active.
   */
  notifyFriendsLeftGame(ev: GamePresenceChangeEvent): void {
    const acctKey = canonicalRealmKey(ev.accountName)
    const activeSet = this.activeGamesByActor.get(acctKey)
    if (activeSet !== undefined) {
      activeSet.delete(ev.gameId)
      if (activeSet.size === 0) {
        this.activeGamesByActor.delete(acctKey)
      }
    }

    if (this.social === undefined || this.isNotificationSuppressed()) return
    this.enqueueActorPresence(ev.accountName, async () => {
      const emittedSet = this.emittedEnteredGameByActor.get(acctKey)
      const hadEmittedEnter = emittedSet?.delete(ev.gameId) === true
      if (emittedSet !== undefined && emittedSet.size === 0) {
        this.emittedEnteredGameByActor.delete(acctKey)
      }
      const hadDeferredOffline = this.deferredOfflineByActor.has(acctKey)
      const isNowFullyOffline =
        !this.connsByAccount.has(acctKey) && !this.isActorInAnyGame(ev.accountName, acctKey)
      if (!hadEmittedEnter && !(hadDeferredOffline && isNowFullyOffline)) {
        return
      }
      const mutuals = await this.social!.getMutualFriendsFor(ev.accountName)
      if (this.isNotificationSuppressed()) return
      const identity = formatFriendIdentity(ev.accountName, ev.charName)
      if (hadEmittedEnter && mutuals.length > 0) {
        const text = ev.hasPassword
          ? `Your friend ${identity} left a private game.`
          : `Your friend ${identity} left game ${ev.gameName}.`
        const dispatches = this.chat.buildFriendNotificationDispatches(
          ev.accountName,
          mutuals,
          text,
        )
        this.flushDispatches(dispatches)
      }
      if (!this.connsByAccount.has(acctKey) && !this.isActorInAnyGame(ev.accountName, acctKey)) {
        if (hadEmittedEnter || this.deferredOfflineByActor.has(acctKey)) {
          this.deferredOfflineByActor.delete(acctKey)
          if (mutuals.length > 0) {
            const offlineDispatches = this.chat.buildFriendNotificationDispatches(
              ev.accountName,
              mutuals,
              `Your friend ${identity} has left Battle.net.`,
            )
            this.flushDispatches(offlineDispatches)
          }
        }
      }
    })
  }

  private getOrRefillBucket(
    map: Map<string, ChatRateBucketState>,
    key: string,
    cfg: RealmRateBucketConfig,
    nowMs: number,
  ): ChatRateBucketState {
    const refillPerMs = cfg.maxRequests / cfg.windowMs
    let state = map.get(key)
    if (state === undefined) {
      if (map.size >= MAX_RATE_KEYS) {
        this.pruneBucketMap(map, cfg, nowMs)
        if (map.size >= MAX_RATE_KEYS) {
          const oldest = map.keys().next()
          if (!oldest.done) map.delete(oldest.value)
        }
      }
      state = {
        tokens: cfg.burst,
        lastRefillMs: nowMs,
        lastSeenMs: nowMs,
      }
      map.set(key, state)
    } else {
      const elapsed = Math.max(0, nowMs - state.lastRefillMs)
      if (elapsed > 0) {
        state.tokens = Math.min(cfg.burst, state.tokens + elapsed * refillPerMs)
        state.lastRefillMs = nowMs
      }
      state.lastSeenMs = nowMs
      // Refresh Map insertion order so cap eviction is true LRU rather than FIFO.
      map.delete(key)
      map.set(key, state)
    }
    return state
  }

  private consumeRateLimit(
    accountBuckets: Map<string, ChatRateBucketState>,
    ipBuckets: Map<string, ChatRateBucketState>,
    cfg: RealmRateBucketConfig,
    accountName: string,
    rawIp: string,
  ): boolean {
    const nowMs = this.clock.nowMs()
    const acctKey = canonicalRealmKey(accountName)
    const ipKey = normalizeIpAddress(rawIp)
    const acctState = this.getOrRefillBucket(accountBuckets, acctKey, cfg, nowMs)
    const ipState = this.getOrRefillBucket(ipBuckets, ipKey, cfg, nowMs)
    if (acctState.tokens >= 1 && ipState.tokens >= 1) {
      acctState.tokens -= 1
      ipState.tokens -= 1
      return true
    }
    return false
  }

  private consumeStatsRateLimit(accountName: string, rawIp: string): boolean {
    return this.consumeRateLimit(
      this.statsAccountBuckets,
      this.statsIpBuckets,
      this.statsRateLimit,
      accountName,
      rawIp,
    )
  }

  private consumeSocialRateLimit(accountName: string, rawIp: string): boolean {
    return this.consumeRateLimit(
      this.socialAccountBuckets,
      this.socialIpBuckets,
      this.socialRateLimit,
      accountName,
      rawIp,
    )
  }

  /**
   * Consumes one token from the unified per-account + per-IP whisper rate limiter shared across
   * both `/ws/chat` and in-game `C2S 0x15` whispers.
   */
  consumeWhisperRateLimit(accountName: string, rawIp: string): boolean {
    return this.consumeRateLimit(
      this.whisperAccountBuckets,
      this.whisperIpBuckets,
      this.whisperRateLimit,
      accountName,
      rawIp,
    )
  }

  private pruneBucketMap(
    map: Map<string, ChatRateBucketState>,
    cfg: RealmRateBucketConfig,
    nowMs: number,
  ): number {
    const staleAfterMs = Math.max(MIN_RATE_STALE_EVICT_MS, cfg.windowMs * 2)
    let removed = 0
    for (const [key, state] of map.entries()) {
      if (nowMs - state.lastSeenMs >= staleAfterMs) {
        map.delete(key)
        removed++
      }
    }
    return removed
  }

  /** Evicts stale per-account and per-IP `/stats`, social, and whisper rate-limit buckets; returns total entries removed. */
  pruneRateBuckets(nowMs = this.clock.nowMs()): number {
    return (
      this.pruneBucketMap(this.statsAccountBuckets, this.statsRateLimit, nowMs) +
      this.pruneBucketMap(this.statsIpBuckets, this.statsRateLimit, nowMs) +
      this.pruneBucketMap(this.socialAccountBuckets, this.socialRateLimit, nowMs) +
      this.pruneBucketMap(this.socialIpBuckets, this.socialRateLimit, nowMs) +
      this.pruneBucketMap(this.whisperAccountBuckets, this.whisperRateLimit, nowMs) +
      this.pruneBucketMap(this.whisperIpBuckets, this.whisperRateLimit, nowMs)
    )
  }

  private sendChatError(conn: ChatConnection, text: string): void {
    this.sendToConn(conn, {
      type: 'chat_event',
      event: {
        eventId: CHAT_EVENT_IDS.error,
        kind: 'error',
        userFlags: 0,
        ping: 0,
        username: '',
        text,
      },
    })
  }

  private dispatchChatAction(
    conn: ChatConnection,
    isAsync: boolean,
    syncFn: () => readonly ChatDispatch[],
    asyncFn: () => Promise<readonly ChatDispatch[]>,
  ): void {
    if (conn.commandQueueTail === null && !isAsync) {
      this.flushDispatches(syncFn())
      return
    }
    if (conn.pendingCommands >= MAX_PENDING_CHAT_COMMANDS) {
      this.sendChatError(conn, 'Too many pending chat commands; please wait.')
      return
    }
    conn.pendingCommands++
    const prev = conn.commandQueueTail
    const runTask = async (): Promise<void> => {
      if (conn.closed || this.isNotificationSuppressed()) return
      try {
        const dispatches = await asyncFn()
        if (this.isNotificationSuppressed()) return
        this.flushDispatches(dispatches)
      } catch (err) {
        this.logger.warn('chat-ws', 'Error executing chat command', {
          accountName: conn.accountName,
          error: err instanceof Error ? err.message : String(err),
        })
        if (!conn.closed && !this.isNotificationSuppressed()) {
          this.sendChatError(conn, 'Unable to process chat command.')
        }
      }
    }
    const tail: Promise<void> = (prev !== null ? prev.then(runTask, runTask) : runTask()).finally(
      () => {
        conn.pendingCommands = Math.max(0, conn.pendingCommands - 1)
        if (conn.commandQueueTail === tail) {
          conn.commandQueueTail = null
        }
      },
    )
    conn.commandQueueTail = tail
  }

  private handleAuthenticatedMessage(conn: ChatConnection, msg: Record<string, unknown>): void {
    const accountName = conn.accountName
    if (accountName === null) return

    switch (msg.type) {
      case 'join_channel': {
        if (typeof msg.channel !== 'string') {
          this.sendToConn(conn, {
            type: 'error',
            code: 'BAD_REQUEST',
            message: 'join_channel requires string "channel"',
          })
          return
        }
        const channel = msg.channel
        this.dispatchChatAction(
          conn,
          false,
          () => this.chat.joinChannel(accountName, channel),
          async () => this.chat.joinChannel(accountName, channel),
        )
        break
      }
      case 'say': {
        if (typeof msg.text !== 'string') {
          this.sendToConn(conn, {
            type: 'error',
            code: 'BAD_REQUEST',
            message: 'say requires string "text"',
          })
          return
        }
        const text = msg.text
        const asyncCategory = this.chat.getAsyncCommandCategory(text)
        if (
          (asyncCategory === 'whisper' || this.chat.isWhisperCommand(text)) &&
          !this.consumeWhisperRateLimit(accountName, conn.ip)
        ) {
          this.sendChatError(conn, 'You are sending whispers too quickly; please wait.')
          return
        }
        if (asyncCategory === 'stats' && !this.consumeStatsRateLimit(accountName, conn.ip)) {
          this.sendChatError(conn, 'You are querying /stats too quickly; please wait.')
          return
        }
        if (asyncCategory === 'social' && !this.consumeSocialRateLimit(accountName, conn.ip)) {
          this.sendChatError(conn, 'You are using social commands too quickly; please wait.')
          return
        }
        const isAsync = asyncCategory !== null
        this.dispatchChatAction(
          conn,
          isAsync,
          () => this.chat.say(accountName, text),
          () => (isAsync ? this.chat.sayAsync(accountName, text) : Promise.resolve(this.chat.say(accountName, text))),
        )
        break
      }
      case 'whisper': {
        if (typeof msg.to !== 'string' || typeof msg.text !== 'string') {
          this.sendToConn(conn, {
            type: 'error',
            code: 'BAD_REQUEST',
            message: 'whisper requires string "to" and "text"',
          })
          return
        }
        if (!this.consumeWhisperRateLimit(accountName, conn.ip)) {
          this.sendChatError(conn, 'You are sending whispers too quickly; please wait.')
          return
        }
        const to = msg.to
        const text = msg.text
        const isAsync = this.chat.hasAsyncWhisperRouting
        this.dispatchChatAction(
          conn,
          isAsync,
          () => this.chat.whisper(accountName, to, text),
          () =>
            isAsync
              ? this.chat.whisperAsync(accountName, to, text)
              : Promise.resolve(this.chat.whisper(accountName, to, text)),
        )
        break
      }
      case 'command': {
        if (typeof msg.text !== 'string') {
          this.sendToConn(conn, {
            type: 'error',
            code: 'BAD_REQUEST',
            message: 'command requires string "text"',
          })
          return
        }
        const text = msg.text
        const asyncCategory = this.chat.getAsyncCommandCategory(text)
        if (
          (asyncCategory === 'whisper' || this.chat.isWhisperCommand(text)) &&
          !this.consumeWhisperRateLimit(accountName, conn.ip)
        ) {
          this.sendChatError(conn, 'You are sending whispers too quickly; please wait.')
          return
        }
        if (asyncCategory === 'stats' && !this.consumeStatsRateLimit(accountName, conn.ip)) {
          this.sendChatError(conn, 'You are querying /stats too quickly; please wait.')
          return
        }
        if (asyncCategory === 'social' && !this.consumeSocialRateLimit(accountName, conn.ip)) {
          this.sendChatError(conn, 'You are using social commands too quickly; please wait.')
          return
        }
        const isAsync = asyncCategory !== null
        this.dispatchChatAction(
          conn,
          isAsync,
          () => this.chat.handleCommand(accountName, text),
          () =>
            isAsync
              ? this.chat.handleCommandAsync(accountName, text)
              : Promise.resolve(this.chat.handleCommand(accountName, text)),
        )
        break
      }
      case 'ping': {
        const ts = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : 0
        this.sendToConn(conn, { type: 'pong', ts })
        break
      }
      case 'auth': {
        this.sendToConn(conn, {
          type: 'error',
          code: 'PROTOCOL_ERROR',
          message: 'Already authenticated',
        })
        break
      }
      default: {
        this.sendToConn(conn, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: `Unknown message type "${String(msg.type)}"`,
        })
        break
      }
    }
  }

  private flushDispatches(dispatches: readonly ChatDispatch[]): void {
    for (const d of dispatches) {
      const set = this.connsByAccount.get(canonicalRealmKey(d.targetAccount))
      if (set === undefined) continue
      const payload: RealmChatS2cMessage = { type: 'chat_event', event: d.event }
      for (const conn of Array.from(set)) {
        this.sendToConn(conn, payload)
      }
    }
  }

  private sendRaw(ws: WebSocket, msg: RealmChatS2cMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return
    const text = JSON.stringify(msg)
    if (ws.bufferedAmount + Buffer.byteLength(text, 'utf8') > this.maxOutboundBufferBytes) {
      ws.terminate()
      return
    }
    try {
      ws.send(text)
    } catch {
      ws.terminate()
    }
  }

  private sendToConn(conn: ChatConnection, msg: RealmChatS2cMessage): void {
    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) return
    const text = JSON.stringify(msg)
    const byteLen = Buffer.byteLength(text, 'utf8')
    if (conn.ws.bufferedAmount + byteLen > this.maxOutboundBufferBytes) {
      this.logger.warn('chat-ws', 'Terminating stalled /ws/chat socket (outbound buffer overflow)', {
        accountName: conn.accountName,
        bufferedAmount: conn.ws.bufferedAmount,
        limit: this.maxOutboundBufferBytes,
      })
      try {
        conn.ws.close(1008, 'Outbound buffer limit exceeded')
      } catch {
        // ignore
      }
      conn.ws.terminate()
      this.cleanupConn(conn)
      return
    }
    try {
      conn.ws.send(text)
    } catch {
      conn.ws.terminate()
      this.cleanupConn(conn)
    }
  }

  private closeConn(conn: ChatConnection, code: number, reason: string): void {
    if (conn.closed) return
    try {
      conn.ws.close(code, reason.slice(0, 120))
    } catch {
      conn.ws.terminate()
    }
    this.cleanupConn(conn)
  }

  private cleanupConn(conn: ChatConnection): void {
    if (conn.closed) return
    conn.closed = true
    if (conn.authTimer !== null) {
      clearTimeout(conn.authTimer)
      conn.authTimer = null
    }
    this.allConns.delete(conn)
    this.pendingAuthConns.delete(conn)
    conn.pendingToken = null
    conn.pendingAccountKey = null
    conn.authDirty = false
    if (conn.sessionToken !== null) {
      const tokSet = this.connsByToken.get(conn.sessionToken)
      if (tokSet !== undefined) {
        tokSet.delete(conn)
        if (tokSet.size === 0) this.connsByToken.delete(conn.sessionToken)
      }
    }
    if (conn.accountName !== null) {
      const accountName = conn.accountName
      const acctKey = canonicalRealmKey(accountName)
      const acctSet = this.connsByAccount.get(acctKey)
      if (acctSet !== undefined) {
        acctSet.delete(conn)
        if (acctSet.size === 0) {
          this.connsByAccount.delete(acctKey)
          // Capture active display character name BEFORE chat.disconnect() clears user state.
          const charName = this.chat.getUserInfo(accountName)?.charName
          const leaveDispatches = this.chat.disconnect(accountName)
          this.flushDispatches(leaveDispatches)
          if (this.social !== undefined && !this.isNotificationSuppressed()) {
            if (this.isActorInAnyGame(accountName, acctKey)) {
              this.deferredOfflineByActor.set(acctKey, charName)
            } else {
              this.deferredOfflineByActor.delete(acctKey)
              this.notifyFriendsOffline(accountName, charName)
            }
          }
        }
      }
    }
  }

  /** Updates display character name for a connected account. */
  setActiveCharacter(accountName: string, charName: string | undefined): void {
    this.chat.setActiveCharacter(accountName, charName)
  }

  /** Clears the active chat display character for `accountName` when it matches a deleted character (M6). */
  clearActiveCharacterIfMatches(accountName: string, charName: string): void {
    const channel = this.chat.getUserChannel(accountName)
    if (channel === null || channel === undefined) return
    const acctKey = canonicalRealmKey(accountName)
    const charKey = canonicalRealmKey(charName)
    for (const member of this.chat.listUsers(channel)) {
      if (
        canonicalRealmKey(member.accountName) === acctKey &&
        member.charName !== undefined &&
        canonicalRealmKey(member.charName) === charKey
      ) {
        this.chat.setActiveCharacter(accountName, undefined)
        return
      }
    }
  }

  /** Pushes pre-built `ChatDispatch` entries (e.g. in-game -> lobby whispers) to connected `/ws/chat` sockets. */
  deliverDispatches(dispatches: readonly ChatDispatch[]): void {
    this.flushDispatches(dispatches)
  }

  /** Returns `true` iff `accountName` currently holds at least one authenticated `/ws/chat` socket. */
  hasAccount(accountName: string): boolean {
    const set = this.connsByAccount.get(canonicalRealmKey(accountName))
    return set !== undefined && set.size > 0
  }

  /** Pushes a server announcement `ChatEvent` to all connected `/ws/chat` users. Returns recipient count. */
  broadcastGlobal(message: string, senderName = 'Server'): number {
    const dispatches = this.chat.broadcastGlobal(message, senderName)
    this.flushDispatches(dispatches)
    return dispatches.length
  }

  /** Pushes a server announcement `ChatEvent` to all users in one channel. Returns recipient count. */
  broadcastChannel(channel: string, message: string, senderName = 'Server'): number {
    const dispatches = this.chat.broadcastChannel(channel, message, senderName)
    this.flushDispatches(dispatches)
    return dispatches.length
  }

  /** Closes all active `/ws/chat` sockets belonging to `accountName` (e.g. on admin ban or password reset). */
  disconnectAccount(
    accountName: string,
    reason = 'Account disconnected',
    code = 4001,
    errorCode = 'ACCOUNT_BANNED',
  ): number {
    const acctKey = canonicalRealmKey(accountName)
    for (const pending of this.pendingAuthConns) {
      if (pending.pendingAccountKey === null || pending.pendingAccountKey === acctKey) {
        pending.authDirty = true
      }
    }
    const set = this.connsByAccount.get(acctKey)
    if (set === undefined) return 0
    const list = Array.from(set)
    for (const conn of list) {
      this.sendToConn(conn, { type: 'error', code: errorCode, message: reason })
      this.closeConn(conn, code, reason)
    }
    return list.length
  }

  /** Closes active `/ws/chat` sockets for `accountName` except those bound to `exceptToken`. */
  disconnectAccountExceptToken(
    accountName: string,
    exceptToken: string | undefined,
    reason = 'Password changed',
    code = 4001,
    errorCode = 'UNAUTHENTICATED',
  ): number {
    const acctKey = canonicalRealmKey(accountName)
    for (const pending of this.pendingAuthConns) {
      if (
        (pending.pendingAccountKey === null || pending.pendingAccountKey === acctKey) &&
        (exceptToken === undefined || pending.pendingToken !== exceptToken)
      ) {
        pending.authDirty = true
      }
    }
    const set = this.connsByAccount.get(acctKey)
    if (set === undefined) return 0
    let closed = 0
    for (const conn of Array.from(set)) {
      if (exceptToken !== undefined && conn.sessionToken === exceptToken) {
        continue
      }
      this.sendToConn(conn, { type: 'error', code: errorCode, message: reason })
      this.closeConn(conn, code, reason)
      closed++
    }
    return closed
  }

  /** Closes all active `/ws/chat` sockets bound to a revoked bearer `sessionToken` (e.g. logout). */
  disconnectToken(token: string, reason = 'Session logged out', code = 4001): number {
    for (const pending of this.pendingAuthConns) {
      if (pending.pendingToken === token) {
        pending.authDirty = true
      }
    }
    const set = this.connsByToken.get(token)
    if (set === undefined) return 0
    const list = Array.from(set)
    for (const conn of list) {
      this.closeConn(conn, code, reason)
    }
    return list.length
  }

  get connectionCount(): number {
    return this.allConns.size
  }

  get onlineUserCount(): number {
    return this.chat.userCount
  }

  async closeAll(): Promise<void> {
    this.closingAll = true
    for (const conn of Array.from(this.allConns)) {
      this.closeConn(conn, 1001, 'Server shutting down')
    }
    this.activeGamesByActor.clear()
    this.emittedEnteredGameByActor.clear()
    this.deferredOfflineByActor.clear()
    await new Promise<void>((resolveClose) => {
      this.wss.close(() => resolveClose())
    })
  }
}
