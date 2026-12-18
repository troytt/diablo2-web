/**
 * Pure closed-realm lobby chat channel & slash-command service
 * (`src/server-host/realm/chat-channel-service.ts`).
 *
 * Returns deterministic `ChatDispatch[]` payloads wrapping canonical `ChatEvent` objects
 * matching `src/netproto/index.ts` (zero sockets, timers, or I/O side effects).
 */

import type { ChatEvent, ChatEventKind } from '../../netproto/index.ts'
import { canonicalRealmKey } from './storage-types.ts'

export const DEFAULT_CHAT_CHANNEL = 'Diablo II'
const DEFAULT_MAX_CHANNEL_LEN = 31
const DEFAULT_MAX_MESSAGE_LEN = 255

/** Canonical Battle.net `SID_CHATEVENT` numeric IDs matching `src/netproto/bncs/packets.ts`. */
export const CHAT_EVENT_IDS = {
  showUser: 0x01,
  join: 0x02,
  leave: 0x03,
  whisper: 0x04,
  talk: 0x05,
  broadcast: 0x06,
  channel: 0x07,
  userFlags: 0x09,
  whisperSent: 0x0a,
  info: 0x12,
  error: 0x13,
  emote: 0x17,
} as const

export interface ChatDispatch {
  /** Display account name of the recipient socket. */
  readonly targetAccount: string
  readonly event: ChatEvent
}

export interface ChatUserInfo {
  readonly accountName: string
  readonly charName?: string | undefined
  readonly channel: string
  readonly userFlags: number
  readonly ping: number
  readonly awayMessage?: string | undefined
  readonly dndMessage?: string | undefined
}

interface InternalChatUser {
  readonly accountName: string
  charName?: string | undefined
  channelKey: string
  userFlags: number
  ping: number
  awayMessage?: string | undefined
  dndMessage?: string | undefined
}

interface InternalChannel {
  readonly displayName: string
  readonly members: Set<string>
}

export interface ChatChannelServiceOptions {
  readonly defaultChannel?: string | undefined
  readonly maxChannelNameLength?: number | undefined
  readonly maxMessageLength?: number | undefined
}

export interface ChatConnectOptions {
  readonly charName?: string | undefined
  readonly channel?: string | undefined
  readonly userFlags?: number | undefined
  readonly ping?: number | undefined
}

function makeEvent(
  kind: keyof typeof CHAT_EVENT_IDS,
  username: string,
  text: string,
  userFlags = 0,
  ping = 0,
): ChatEvent {
  let eventId: number
  switch (kind) {
    case 'showUser':
      eventId = CHAT_EVENT_IDS.showUser
      break
    case 'join':
      eventId = CHAT_EVENT_IDS.join
      break
    case 'leave':
      eventId = CHAT_EVENT_IDS.leave
      break
    case 'whisper':
      eventId = CHAT_EVENT_IDS.whisper
      break
    case 'talk':
      eventId = CHAT_EVENT_IDS.talk
      break
    case 'broadcast':
      eventId = CHAT_EVENT_IDS.broadcast
      break
    case 'channel':
      eventId = CHAT_EVENT_IDS.channel
      break
    case 'userFlags':
      eventId = CHAT_EVENT_IDS.userFlags
      break
    case 'whisperSent':
      eventId = CHAT_EVENT_IDS.whisperSent
      break
    case 'info':
      eventId = CHAT_EVENT_IDS.info
      break
    case 'error':
      eventId = CHAT_EVENT_IDS.error
      break
    case 'emote':
      eventId = CHAT_EVENT_IDS.emote
      break
  }
  const typedKind: ChatEventKind = kind
  return { eventId, kind: typedKind, userFlags, ping, username, text }
}

const HELP_TEXT =
  'Commands: /w <user> <msg>, /msg <user> <msg>, /join <channel>, /j <channel>, /who [channel], /users [channel], /whoami, /me <action>, /away [msg], /dnd [msg], /help'

export class ChatChannelService {
  private readonly defaultChannel: string
  private readonly maxChannelNameLength: number
  private readonly maxMessageLength: number
  private readonly users = new Map<string, InternalChatUser>()
  private readonly channels = new Map<string, InternalChannel>()

  constructor(options: ChatChannelServiceOptions = {}) {
    this.defaultChannel = options.defaultChannel ?? DEFAULT_CHAT_CHANNEL
    this.maxChannelNameLength = options.maxChannelNameLength ?? DEFAULT_MAX_CHANNEL_LEN
    this.maxMessageLength = options.maxMessageLength ?? DEFAULT_MAX_MESSAGE_LEN
  }

  private sanitizeText(text: string, maxLen: number): string {
    return text.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen)
  }

  private getDisplayName(user: InternalChatUser): string {
    return user.charName !== undefined && user.charName.length > 0
      ? user.charName
      : user.accountName
  }

  private getOrCreateChannel(displayName: string): { readonly key: string; readonly ch: InternalChannel } {
    const key = canonicalRealmKey(displayName)
    let ch = this.channels.get(key)
    if (ch === undefined) {
      ch = { displayName, members: new Set() }
      this.channels.set(key, ch)
    }
    return { key, ch }
  }

  private findUser(targetQuery: string): InternalChatUser | undefined {
    const isAccountStrict = targetQuery.startsWith('*')
    const stripped = isAccountStrict ? targetQuery.slice(1) : targetQuery
    const key = canonicalRealmKey(stripped)
    if (key.length === 0) return undefined
    const direct = this.users.get(key)
    if (direct !== undefined || isAccountStrict) return direct
    for (const user of this.users.values()) {
      if (user.charName !== undefined && canonicalRealmKey(user.charName) === key) {
        return user
      }
    }
    return undefined
  }

  private removeFromCurrentChannel(userKey: string, user: InternalChatUser): ChatDispatch[] {
    const dispatches: ChatDispatch[] = []
    const prev = this.channels.get(user.channelKey)
    if (prev === undefined) return dispatches
    prev.members.delete(userKey)
    const display = this.getDisplayName(user)
    for (const peerKey of prev.members) {
      const peer = this.users.get(peerKey)
      if (peer !== undefined) {
        dispatches.push({
          targetAccount: peer.accountName,
          event: makeEvent('leave', display, '', user.userFlags, user.ping),
        })
      }
    }
    if (prev.members.size === 0) {
      this.channels.delete(user.channelKey)
    }
    return dispatches
  }

  private addToChannel(
    userKey: string,
    user: InternalChatUser,
    channelDisplay: string,
  ): ChatDispatch[] {
    const dispatches: ChatDispatch[] = []
    const { key, ch } = this.getOrCreateChannel(channelDisplay)
    user.channelKey = key

    const existingPeers: InternalChatUser[] = []
    for (const peerKey of ch.members) {
      const peer = this.users.get(peerKey)
      if (peer !== undefined) existingPeers.push(peer)
    }

    ch.members.add(userKey)
    const joinerDisplay = this.getDisplayName(user)

    // Notify joining user of channel name and roster (including self).
    dispatches.push({
      targetAccount: user.accountName,
      event: makeEvent('channel', joinerDisplay, ch.displayName, user.userFlags, user.ping),
    })
    const allMembers = [...existingPeers, user].sort((a, b) => {
      const ad = this.getDisplayName(a).toLowerCase()
      const bd = this.getDisplayName(b).toLowerCase()
      return ad < bd ? -1 : ad > bd ? 1 : 0
    })
    for (const member of allMembers) {
      dispatches.push({
        targetAccount: user.accountName,
        event: makeEvent('showUser', this.getDisplayName(member), '', member.userFlags, member.ping),
      })
    }

    // Notify existing members that user joined.
    for (const peer of existingPeers) {
      dispatches.push({
        targetAccount: peer.accountName,
        event: makeEvent('join', joinerDisplay, '', user.userFlags, user.ping),
      })
    }
    return dispatches
  }

  /** Connects a user and places them into their initial channel (defaults to `Diablo II`). */
  connect(accountName: string, options: ChatConnectOptions = {}): readonly ChatDispatch[] {
    const userKey = canonicalRealmKey(accountName)
    const dispatches: ChatDispatch[] = []
    const existing = this.users.get(userKey)
    if (existing !== undefined) {
      dispatches.push(...this.removeFromCurrentChannel(userKey, existing))
    }
    const desired =
      options.channel !== undefined
        ? this.sanitizeText(options.channel, this.maxChannelNameLength) || this.defaultChannel
        : this.defaultChannel
    const cleanChar =
      options.charName !== undefined ? this.sanitizeText(options.charName, 31) : ''
    const user: InternalChatUser = {
      accountName,
      ...(cleanChar.length > 0 ? { charName: cleanChar } : {}),
      channelKey: '',
      userFlags: options.userFlags ?? 0,
      ping: options.ping ?? 0,
    }
    this.users.set(userKey, user)
    dispatches.push(...this.addToChannel(userKey, user, desired))
    return dispatches
  }

  /** Disconnects a user and notifies their current channel peers. */
  disconnect(accountName: string): readonly ChatDispatch[] {
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (user === undefined) return []
    const dispatches = this.removeFromCurrentChannel(userKey, user)
    this.users.delete(userKey)
    return dispatches
  }

  /** Moves a connected user to another channel (auto-connects if not yet joined). */
  joinChannel(accountName: string, rawChannelName: string): readonly ChatDispatch[] {
    const channelName = this.sanitizeText(rawChannelName, this.maxChannelNameLength)
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (channelName.length === 0) {
      return user !== undefined
        ? [{ targetAccount: user.accountName, event: makeEvent('error', '', 'Channel name cannot be empty') }]
        : []
    }
    if (user === undefined) {
      return this.connect(accountName, { channel: channelName })
    }
    if (user.channelKey === canonicalRealmKey(channelName)) {
      const ch = this.channels.get(user.channelKey)
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('info', '', `You are already in channel ${ch?.displayName ?? channelName}`),
        },
      ]
    }
    const dispatches = this.removeFromCurrentChannel(userKey, user)
    dispatches.push(...this.addToChannel(userKey, user, channelName))
    return dispatches
  }

  /** Leaves the user's current channel (removes user from roster). */
  leaveChannel(accountName: string): readonly ChatDispatch[] {
    return this.disconnect(accountName)
  }

  /** Updates a connected user's active character name (sanitizes control chars). */
  setActiveCharacter(accountName: string, charName: string | undefined): void {
    const user = this.users.get(canonicalRealmKey(accountName))
    if (user === undefined) return
    const clean = charName !== undefined ? this.sanitizeText(charName, 31) : ''
    if (clean.length > 0) {
      user.charName = clean
    } else {
      delete user.charName
    }
  }

  /** Lists users currently in `channelName` sorted by display name. */
  listUsers(channelName: string): readonly ChatUserInfo[] {
    const ch = this.channels.get(canonicalRealmKey(channelName))
    if (ch === undefined) return []
    const out: ChatUserInfo[] = []
    for (const userKey of ch.members) {
      const u = this.users.get(userKey)
      if (u !== undefined) {
        out.push({
          accountName: u.accountName,
          ...(u.charName !== undefined ? { charName: u.charName } : {}),
          channel: ch.displayName,
          userFlags: u.userFlags,
          ping: u.ping,
          ...(u.awayMessage !== undefined ? { awayMessage: u.awayMessage } : {}),
          ...(u.dndMessage !== undefined ? { dndMessage: u.dndMessage } : {}),
        })
      }
    }
    return out.sort((a, b) => {
      const an = (a.charName ?? a.accountName).toLowerCase()
      const bn = (b.charName ?? b.accountName).toLowerCase()
      return an < bn ? -1 : an > bn ? 1 : 0
    })
  }

  /** Returns the display name of the channel `accountName` is in, or `null`. */
  getUserChannel(accountName: string): string | null {
    const user = this.users.get(canonicalRealmKey(accountName))
    if (user === undefined) return null
    return this.channels.get(user.channelKey)?.displayName ?? null
  }

  /** Sends a normal message to the user's current channel (routes `/...` to `handleCommand`). */
  say(accountName: string, rawText: string): readonly ChatDispatch[] {
    const text = this.sanitizeText(rawText, this.maxMessageLength)
    if (text.length === 0) return []
    if (text.startsWith('/')) {
      return this.handleCommand(accountName, text)
    }
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (user === undefined) return []
    const ch = this.channels.get(user.channelKey)
    if (ch === undefined) return []
    const sender = this.getDisplayName(user)
    const event = makeEvent('talk', sender, text, user.userFlags, user.ping)
    const dispatches: ChatDispatch[] = []
    // Match BNCS EID_TALK semantics: do not echo normal talk back to the sender.
    for (const memberKey of ch.members) {
      if (memberKey === userKey) continue
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event })
      }
    }
    return dispatches
  }

  /** Sends an emote (`/me`) to the user's current channel. */
  emote(accountName: string, rawAction: string): readonly ChatDispatch[] {
    const action = this.sanitizeText(rawAction, this.maxMessageLength)
    const user = this.users.get(canonicalRealmKey(accountName))
    if (user === undefined) return []
    if (action.length === 0) {
      return [{ targetAccount: user.accountName, event: makeEvent('error', '', 'Usage: /me <action>') }]
    }
    const ch = this.channels.get(user.channelKey)
    if (ch === undefined) return []
    const sender = this.getDisplayName(user)
    const event = makeEvent('emote', sender, action, user.userFlags, user.ping)
    const dispatches: ChatDispatch[] = []
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event })
      }
    }
    return dispatches
  }

  /** Sends a private whisper between connected users (supports `*account` and charName). */
  whisper(fromAccount: string, toTarget: string, rawText: string): readonly ChatDispatch[] {
    const sender = this.users.get(canonicalRealmKey(fromAccount))
    if (sender === undefined) return []
    const text = this.sanitizeText(rawText, this.maxMessageLength)
    if (toTarget.trim().length === 0 || text.length === 0) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'Usage: /w <user> <message>'),
        },
      ]
    }
    const recipient = this.findUser(toTarget)
    if (recipient === undefined) {
      const safeTarget = this.sanitizeText(toTarget, 31)
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (${safeTarget}) is not logged on.`),
        },
      ]
    }
    const recipientDisplay = this.getDisplayName(recipient)
    if (recipient.dndMessage !== undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('info', recipientDisplay, `${recipientDisplay} is unavailable (${recipient.dndMessage}).`),
        },
      ]
    }
    const senderDisplay = this.getDisplayName(sender)
    const dispatches: ChatDispatch[] = [
      {
        targetAccount: recipient.accountName,
        event: makeEvent('whisper', senderDisplay, text, sender.userFlags, sender.ping),
      },
      {
        targetAccount: sender.accountName,
        event: makeEvent('whisperSent', recipientDisplay, text, recipient.userFlags, recipient.ping),
      },
    ]
    if (recipient.awayMessage !== undefined) {
      dispatches.push({
        targetAccount: sender.accountName,
        event: makeEvent('info', recipientDisplay, `${recipientDisplay} is away (${recipient.awayMessage}).`),
      })
    }
    return dispatches
  }

  /** Broadcasts a server announcement to all connected users across all channels. */
  broadcastGlobal(rawText: string, sender = 'Server'): readonly ChatDispatch[] {
    const text = this.sanitizeText(rawText, this.maxMessageLength)
    if (text.length === 0) return []
    const event = makeEvent('broadcast', sender, text)
    const dispatches: ChatDispatch[] = []
    for (const user of this.users.values()) {
      dispatches.push({ targetAccount: user.accountName, event })
    }
    return dispatches
  }

  /** Broadcasts a server announcement to all users in a single channel. */
  broadcastChannel(
    channelName: string,
    rawText: string,
    sender = 'Server',
  ): readonly ChatDispatch[] {
    const text = this.sanitizeText(rawText, this.maxMessageLength)
    if (text.length === 0) return []
    const ch = this.channels.get(canonicalRealmKey(channelName))
    if (ch === undefined) return []
    const event = makeEvent('broadcast', sender, text)
    const dispatches: ChatDispatch[] = []
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event })
      }
    }
    return dispatches
  }

  /** Parses and executes Battle.net-style slash commands (`/w`, `/msg`, `/join`, `/j`, `/who`, `/users`, `/whoami`, `/me`, `/away`, `/dnd`, `/help`). */
  handleCommand(accountName: string, rawText: string): readonly ChatDispatch[] {
    const user = this.users.get(canonicalRealmKey(accountName))
    if (user === undefined) return []
    const cleaned = this.sanitizeText(rawText, this.maxMessageLength)
    if (!cleaned.startsWith('/')) {
      return this.say(accountName, cleaned)
    }
    const body = cleaned.slice(1).trim()
    if (body.length === 0) {
      return [{ targetAccount: user.accountName, event: makeEvent('info', '', HELP_TEXT) }]
    }
    const firstSpace = body.indexOf(' ')
    const cmd = (firstSpace >= 0 ? body.slice(0, firstSpace) : body).toLowerCase()
    const rest = firstSpace >= 0 ? body.slice(firstSpace + 1).trim() : ''

    switch (cmd) {
      case 'w':
      case 'msg':
      case 'whisper':
      case 'm': {
        const sp = rest.indexOf(' ')
        if (sp <= 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /w <user> <message>'),
            },
          ]
        }
        return this.whisper(user.accountName, rest.slice(0, sp), rest.slice(sp + 1))
      }
      case 'join':
      case 'j':
      case 'channel': {
        if (rest.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /join <channel>'),
            },
          ]
        }
        return this.joinChannel(user.accountName, rest)
      }
      case 'who':
      case 'users': {
        const targetChannel =
          rest.length > 0
            ? rest
            : (this.channels.get(user.channelKey)?.displayName ?? this.defaultChannel)
        const members = this.listUsers(targetChannel)
        if (members.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', `Channel ${targetChannel} has no users.`),
            },
          ]
        }
        const names = members.map((m) => m.charName ?? m.accountName).join(', ')
        const chDisplay = members[0]!.channel
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent('info', '', `Users in channel ${chDisplay} (${members.length}): ${names}`),
          },
        ]
      }
      case 'whoami': {
        const chDisplay = this.channels.get(user.channelKey)?.displayName ?? this.defaultChannel
        const charPart =
          user.charName !== undefined && user.charName.length > 0
            ? `${user.charName} (*${user.accountName})`
            : user.accountName
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent('info', '', `You are ${charPart}, in channel ${chDisplay}.`),
          },
        ]
      }
      case 'me':
      case 'emote':
        return this.emote(user.accountName, rest)
      case 'away': {
        if (rest.length === 0 && user.awayMessage !== undefined) {
          delete user.awayMessage
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', 'You are no longer marked as being away.'),
            },
          ]
        }
        user.awayMessage = rest.length > 0 ? rest : 'Not available'
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent('info', '', `You are now marked as being away (${user.awayMessage}).`),
          },
        ]
      }
      case 'dnd': {
        if (rest.length === 0 && user.dndMessage !== undefined) {
          delete user.dndMessage
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', 'Do Not Disturb mode cancelled.'),
            },
          ]
        }
        user.dndMessage = rest.length > 0 ? rest : 'Not available'
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent('info', '', `Do Not Disturb mode engaged (${user.dndMessage}).`),
          },
        ]
      }
      case 'help':
      case '?':
        return [{ targetAccount: user.accountName, event: makeEvent('info', '', HELP_TEXT) }]
      default:
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent(
              'error',
              '',
              `Unknown command: /${cmd}. Type /help for available commands.`,
            ),
          },
        ]
    }
  }

  /** Number of currently connected chat users. */
  get userCount(): number {
    return this.users.size
  }
}
