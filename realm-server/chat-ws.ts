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
  type SessionService,
} from '../src/server-host/index.ts'
import type { RealmLogger } from './logger.ts'

export interface ChatWsServerOptions {
  readonly chat: ChatChannelService
  readonly sessions: SessionService
  readonly accounts: AccountService
  readonly logger: RealmLogger
  readonly defaultChannel: string
  readonly authTimeoutMs: number
  readonly maxFrameBytes: number
  readonly maxOutboundBufferBytes: number
}

interface ChatConnection {
  readonly ws: WebSocket
  readonly ip: string
  authed: boolean
  authInProgress: boolean
  closed: boolean
  accountName: string | null
  sessionToken: string | null
  authTimer: ReturnType<typeof setTimeout> | null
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

  private readonly allConns = new Set<ChatConnection>()
  private readonly connsByAccount = new Map<string, Set<ChatConnection>>()
  private readonly connsByToken = new Map<string, Set<ChatConnection>>()

  constructor(options: ChatWsServerOptions) {
    this.chat = options.chat
    this.sessions = options.sessions
    this.accounts = options.accounts
    this.logger = options.logger
    this.defaultChannel = options.defaultChannel
    this.authTimeoutMs = options.authTimeoutMs
    this.maxOutboundBufferBytes = options.maxOutboundBufferBytes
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
      authTimer: null,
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
    try {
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

      if (conn.authTimer !== null) {
        clearTimeout(conn.authTimer)
        conn.authTimer = null
      }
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
        const dispatches = this.chat.connect(session.accountName, {
          channel: this.defaultChannel,
          ...(session.selectedCharName !== undefined ? { charName: session.selectedCharName } : {}),
        })
        const channel = this.chat.getUserChannel(session.accountName) ?? this.defaultChannel
        // Strictly send `auth_ok` BEFORE any `chat_event` frames!
        this.sendToConn(conn, { type: 'auth_ok', account: session.accountName, channel })
        this.flushDispatches(dispatches)
      } else {
        if (session.selectedCharName !== undefined) {
          this.chat.setActiveCharacter(session.accountName, session.selectedCharName)
        }
        const channel = this.chat.getUserChannel(session.accountName) ?? this.defaultChannel
        this.sendToConn(conn, { type: 'auth_ok', account: session.accountName, channel })
        const roster = this.chat.listUsers(channel)
        const display = session.selectedCharName ?? session.accountName
        this.sendToConn(conn, {
          type: 'chat_event',
          event: {
            eventId: CHAT_EVENT_IDS.channel,
            kind: 'channel',
            userFlags: 0,
            ping: 0,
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
      }
    } catch (err) {
      this.logger.warn('chat-ws', 'Error during /ws/chat auth', {
        ip: conn.ip,
        error: err instanceof Error ? err.message : String(err),
      })
      this.closeConn(conn, 1011, 'Authentication error')
    }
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
        this.flushDispatches(this.chat.joinChannel(accountName, msg.channel))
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
        this.flushDispatches(this.chat.say(accountName, msg.text))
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
        this.flushDispatches(this.chat.whisper(accountName, msg.to, msg.text))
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
        this.flushDispatches(this.chat.handleCommand(accountName, msg.text))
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
    if (conn.sessionToken !== null) {
      const tokSet = this.connsByToken.get(conn.sessionToken)
      if (tokSet !== undefined) {
        tokSet.delete(conn)
        if (tokSet.size === 0) this.connsByToken.delete(conn.sessionToken)
      }
    }
    if (conn.accountName !== null) {
      const acctKey = canonicalRealmKey(conn.accountName)
      const acctSet = this.connsByAccount.get(acctKey)
      if (acctSet !== undefined) {
        acctSet.delete(conn)
        if (acctSet.size === 0) {
          this.connsByAccount.delete(acctKey)
          const leaveDispatches = this.chat.disconnect(conn.accountName)
          this.flushDispatches(leaveDispatches)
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
    const set = this.connsByAccount.get(canonicalRealmKey(accountName))
    if (set === undefined) return 0
    const list = Array.from(set)
    for (const conn of list) {
      this.sendToConn(conn, { type: 'error', code: errorCode, message: reason })
      this.closeConn(conn, code, reason)
    }
    return list.length
  }

  /** Closes all active `/ws/chat` sockets bound to a revoked bearer `sessionToken` (e.g. logout). */
  disconnectToken(token: string, reason = 'Session logged out', code = 4001): number {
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
    for (const conn of Array.from(this.allConns)) {
      this.closeConn(conn, 1001, 'Server shutting down')
    }
    await new Promise<void>((resolveClose) => {
      this.wss.close(() => resolveClose())
    })
  }
}
