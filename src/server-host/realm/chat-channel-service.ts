/**
 * Pure closed-realm lobby chat channel & slash-command service
 * (`src/server-host/realm/chat-channel-service.ts`).
 *
 * Returns deterministic `ChatDispatch[]` payloads wrapping canonical `ChatEvent` objects
 * matching `src/netproto/index.ts` (zero sockets, timers, `Date.now()`, or I/O side effects).
 */

import {
  CHAR_CLASS_NAMES,
  type CharClassId,
  type ChatEvent,
  type ChatEventKind,
} from '../../netproto/index.ts'
import { DEFAULT_MAX_SQUELCHED, type SocialService } from './social-service.ts'
import { RealmDomainError, canonicalRealmKey, type RealmClock } from './storage-types.ts'

export const DEFAULT_CHAT_CHANNEL = 'Diablo II'
export const DEFAULT_MAX_BANS_PER_CHANNEL = 256
const DEFAULT_MAX_CHANNEL_LEN = 31
const DEFAULT_MAX_MESSAGE_LEN = 255
const MAX_TARGET_TOKEN_LEN = 31
const MAX_MOD_REASON_LEN = 120
const MAX_EPHEMERAL_STATUS_ACCOUNTS = 10_000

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

/** Canonical Battle.net `SID_CHATEVENT` userFlags bitmask. */
export const CHAT_USER_FLAGS = {
  blizzardRep: 0x01,
  operator: 0x02,
  speaker: 0x04,
  admin: 0x08,
  squelched: 0x20,
} as const

/** Protected system channels where operator acquisition & moderation are forbidden. */
export const DEFAULT_PROTECTED_SYSTEM_CHANNELS: readonly string[] = [
  'Diablo II',
  'Chat',
  'Trade',
  'The Void',
  'Public Chat',
  'Open Tech Support',
  'Clan Recruitment',
] as const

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

export interface ChatUserLookupQuery {
  /** Sanitized raw target token (e.g. `IceSorc`, `*Alice`, `Alice`). */
  readonly rawTarget: string
  /** Canonical lowercased lookup key with leading `*` stripped. */
  readonly queryKey: string
  /** True when the target was explicitly prefixed with `*` (strict account-only lookup). */
  readonly isAccountStrict: boolean
}

export interface ChatGamePresence {
  readonly charName?: string | undefined
  readonly accountName: string
  /** Public game name; MUST be omitted or ignored whenever `hasPassword === true`. */
  readonly gameName?: string | undefined
  readonly hasPassword: boolean
  readonly expansion?: boolean | undefined
  readonly hardcore?: boolean | undefined
  readonly ladder?: boolean | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
}

export type ChatPresenceLookup = (query: ChatUserLookupQuery) => ChatGamePresence | null

export interface ChatStatsLookupQuery extends ChatUserLookupQuery {
  readonly isSelf: boolean
  readonly requesterAccount: string
  readonly requesterCharName?: string | undefined
}

/**
 * Privacy-safe public character/account stats projection.
 * MUST NEVER include password hashes, salts, session tokens, ban reasons, IPs,
 * lock tokens, private game names, or game passwords.
 */
export interface ChatCharacterStatsInfo {
  readonly accountName: string
  readonly charName?: string | undefined
  readonly charClass?: CharClassId | undefined
  readonly level?: number | undefined
  readonly hardcore?: boolean | undefined
  readonly dead?: boolean | undefined
  readonly expansion?: boolean | undefined
  readonly ladder?: boolean | undefined
  readonly title?: string | undefined
  readonly ladderRank?: number | undefined
  readonly characterCount?: number | undefined
}

export type ChatStatsLookup = (query: ChatStatsLookupQuery) => ChatCharacterStatsInfo | null
export type ChatStatsAsyncLookup = (
  query: ChatStatsLookupQuery,
) => Promise<ChatCharacterStatsInfo | null>

export interface ChatChannelInfo {
  readonly displayName: string
  readonly isSystem: boolean
  readonly memberCount: number
  readonly opAccount: string | null
  readonly designatedHeirAccount: string | null
  readonly bannedAccounts: readonly string[]
}

export type ChatAsyncCommandCategory = 'stats' | 'social' | 'whisper'

export interface ChatLastWhisperSender {
  readonly accountName: string
  readonly charName?: string | undefined
}

export type InGameWhisperParseResult =
  | {
      readonly kind: 'whisper'
      readonly command: 'w' | 'm' | 'msg' | 'whisper' | 'wire'
      readonly target: string
      readonly targetTooLong?: boolean | undefined
      readonly text: string
    }
  | {
      readonly kind: 'reply'
      readonly command: 'r' | 'reply'
      readonly text: string
    }
  | {
      readonly kind: 'usage_error'
      readonly command: 'w' | 'm' | 'msg' | 'whisper' | 'r' | 'reply' | 'wire'
      readonly message: string
    }

export interface InGameWhisperDeliveryInput {
  readonly recipientAccount: string
  readonly recipientCharName?: string | undefined
  /** True for `*account` or account-level lookups (skip closing rooms, pick any healthy active char on account). */
  readonly strictAccount?: boolean | undefined
  readonly senderAccount: string
  readonly senderDisplayName: string
  readonly message: string
}

export type ChatInGameWhisperDeliver = (
  input: InGameWhisperDeliveryInput,
) => Promise<boolean>

export interface InGameWhisperRouteRequest {
  readonly senderAccount: string
  readonly senderCharName: string
  readonly target?: string | undefined
  readonly targetTooLong?: boolean | undefined
  readonly isReply?: boolean | undefined
  readonly rawText: string
}

export interface InGameSenderFeedback {
  readonly chatType: 0x04 | 0x06
  readonly color: 0x01 | 0x02 | 0x04
  readonly senderName: string
  readonly message: string
}

export interface InGameWhisperRouteResult {
  readonly outcome:
    | 'delivered_ingame'
    | 'delivered_lobby'
    | 'squelched'
    | 'dnd'
    | 'offline'
    | 'no_reply_target'
    | 'usage_error'
  readonly lobbyDispatches: readonly ChatDispatch[]
  readonly senderFeedback: readonly InGameSenderFeedback[]
}

interface AccountEphemeralChatState {
  awayMessage?: string | undefined
  dndMessage?: string | undefined
  lastWhisperSender?: ChatLastWhisperSender | undefined
}

interface ResolvedWhisperTarget {
  readonly accountName: string
  readonly accountKey: string
  readonly charName?: string | undefined
  readonly displayName: string
  readonly delivery: 'ingame' | 'lobby'
  readonly strictAccount: boolean
  readonly lobbyUser?: InternalChatUser | undefined
}

interface InternalChatUser {
  readonly accountName: string
  charName?: string | undefined
  channelKey: string
  /** Base flags supplied on connect with `CHAT_USER_FLAGS.operator` always stripped. */
  readonly baseFlags: number
  ping: number
  awayMessage?: string | undefined
  dndMessage?: string | undefined
  /** Canonical lowercased account keys currently squelched/ignored by this user. */
  readonly squelchedKeys: Set<string>
}

interface InternalChannel {
  readonly displayName: string
  readonly isSystem: boolean
  readonly members: Set<string>
  opAccountKey: string | null
  designatedHeirKey: string | null
  readonly bannedAccountKeys: Set<string>
  /** Maps canonical banned character name -> canonical banned account key (`<= maxBansPerChannel`). */
  readonly bannedCharAliases: Map<string, string>
}

export interface ChatChannelServiceOptions {
  readonly defaultChannel?: string | undefined
  readonly maxChannelNameLength?: number | undefined
  readonly maxMessageLength?: number | undefined
  /** Injected deterministic clock used by `/time`. Zero `Date.now()` calls inside service. */
  readonly clock?: RealmClock | undefined
  /** Custom list of protected system channel names (defaults to `DEFAULT_PROTECTED_SYSTEM_CHANNELS`). `defaultChannel` and `kickFallbackChannel` are ALWAYS protected. */
  readonly protectedChannels?: readonly string[] | undefined
  /** Destination channel for kicked/banned users (defaults to `defaultChannel`). Always protected. */
  readonly kickFallbackChannel?: string | undefined
  /** Maximum banned accounts per custom channel to prevent memory DoS (default `256`, clamped `>= 1`). */
  readonly maxBansPerChannel?: number | undefined
  /** Read-only synchronous in-game presence callback for `/whois` and `/where` (`/whereis`). */
  readonly presenceLookup?: ChatPresenceLookup | undefined
  /** Read-only synchronous character/account stats callback for `/stats` (pure unit tests). */
  readonly statsLookup?: ChatStatsLookup | undefined
  /** Read-only asynchronous character/account stats callback for `/stats` (storage-backed `realm-server`). */
  readonly statsLookupAsync?: ChatStatsAsyncLookup | undefined
  /** Persistent friends & squelch domain service for `/f`, `/friends`, `/squelch`, `/ignore`, `/unsquelch`, `/unignore`. */
  readonly social?: SocialService | undefined
  /** Max squelched entries when running standalone in-memory fallback without `social` (default `50`). */
  readonly maxSquelched?: number | undefined
  /** Async in-game whisper delivery bridge (delivers `S2C 0x26 chatType=0x02` into target game room). */
  readonly inGameWhisperDeliver?: ChatInGameWhisperDeliver | undefined
}

export interface ChatConnectOptions {
  readonly charName?: string | undefined
  readonly channel?: string | undefined
  readonly userFlags?: number | undefined
  readonly ping?: number | undefined
  /** Initial squelched account names hydrated from persistent storage on connect. */
  readonly squelchedAccounts?: readonly string[] | undefined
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
  'Commands: /w (/msg) <u> <m>, /r <m>, /join (/j) <ch>, /who [ch], /whoami, /whois (/where,/whereis) <u>, /stats [u], /time, /me <act>, /away [m], /dnd [m], /f (/friends) <a|r|l|m|p|d>, /squelch (/ignore) <u>, /unsquelch (/unignore) <u>, /designate <u>, /op <u>, /kick <u>, /ban <u>, /unban <u>, /help'

// Horizontal, line, and Unicode whitespace (1:1 with ECMAScript `\s`, incl. U+FEFF BOM)
// normalized to ASCII space BEFORE control-char stripping during whisper parsing so
// `/w\tBob hi`, `/w\nBob hi`, `/w\u3000Bob hi`, and `/w\ufeffBob hi` never fuse tokens.
const WHISPER_WHITESPACE_RE =
  /[\t\r\n\v\f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g
const ANY_WHITESPACE_RE = /\s/

// Linear-time ECMA-48 ANSI escape, C0/DEL/C1 control, and Diablo II 1.13c 0xFF color-escape strippers.
const ANSI_OSC_7BIT_RE = /\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g
const ANSI_OSC_8BIT_RE = /\x9d[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g
const ANSI_STR_7BIT_RE = /\x1b[PX^_][^\x1b\x9c]*(?:\x1b\\|\x9c)/g
const ANSI_CSI_7BIT_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const ANSI_CSI_8BIT_RE = /\x9b[0-?]*[ -/]*[@-~]/g
const ANSI_ESC_OTHER_RE = /\x1b[ -/]*[@-~]/g
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]/g
/** Matches D2 1.13c inline color escape (`TBL 0x0F9A` = `\xffc` + color selector) per `D2Client.dll 0x6FB6E760`. */
const D2_COLOR_ESCAPE_RE = /\xffc[0-9A-Za-z:;./<>=+\-?]/g
/** Raw `0xFF` sentinel forbidden by `D2Win.dll #10159` (`IsPrintableChar`). */
const D2_COLOR_SENTINEL_RE = /\xff/g

function stripUnsafeSequences(text: string): string {
  let current = text
  for (let pass = 0; pass < 4; pass++) {
    const next = current
      .replace(ANSI_OSC_7BIT_RE, '')
      .replace(ANSI_OSC_8BIT_RE, '')
      .replace(ANSI_STR_7BIT_RE, '')
      .replace(ANSI_CSI_7BIT_RE, '')
      .replace(ANSI_CSI_8BIT_RE, '')
    if (next === current) break
    current = next
  }
  return current
    .replace(ANSI_ESC_OTHER_RE, '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(D2_COLOR_ESCAPE_RE, '')
    .replace(D2_COLOR_SENTINEL_RE, '')
}

function stripLoneSurrogates(text: string): string {
  let hasSurrogate = false
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) {
      hasSurrogate = true
      break
    }
  }
  if (!hasSurrogate) return text

  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += text[i]! + text[i + 1]!
          i++
          continue
        }
      }
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue
    }
    out += text[i]!
  }
  return out
}

function truncateWellFormedUtf16(wellFormed: string, maxLen: number): string {
  if (maxLen <= 0 || wellFormed.length === 0) return ''
  if (wellFormed.length <= maxLen) return wellFormed
  let end = maxLen
  const lastCode = wellFormed.charCodeAt(end - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end--
  }
  return wellFormed.slice(0, end)
}

function sanitizeNormalizedWhisperText(text: string): string {
  if (text.length === 0) return ''
  const wsNormalized = text.replace(WHISPER_WHITESPACE_RE, ' ')
  return stripLoneSurrogates(stripUnsafeSequences(wsNormalized)).trim()
}

/**
 * Pure parser for in-game `C2S 0x15` and lobby slash-command whisper inputs.
 *
 * Precedence & security invariants:
 * - Structured wire whispers (`chatTypeByte === 0x02` OR raw `rawWhisperTo.length > 0`, evaluated
 *   BEFORE sanitization) ALWAYS take the structured-wire branch and never re-parse `rawText` as a
 *   slash command; invalid target or empty body returns `usage_error` (never `null`).
 * - Slash-command whispers normalize tabs/newlines/Unicode whitespace to `' '` BEFORE stripping
 *   control characters and split `<cmd> <target> <body>` BEFORE applying `maxMessageLength`.
 * - Targets exceeding `MAX_TARGET_TOKEN_LEN` (31) set `targetTooLong: true` and carry only the
 *   well-formed 31-char prefix for safe reflection; callers MUST resolve them offline rather than
 *   prefix-matching shorter usernames.
 */
export function parseInGameWhisperInput(
  rawText: string,
  rawWhisperTo?: string,
  chatTypeByte?: number,
  maxMessageLength?: number,
): InGameWhisperParseResult | null {
  const effectiveMaxLen =
    maxMessageLength !== undefined &&
    Number.isFinite(maxMessageLength) &&
    maxMessageLength >= 1
      ? Math.trunc(maxMessageLength)
      : DEFAULT_MAX_MESSAGE_LEN

  // 1. Structured wire whisper branch (evaluated BEFORE sanitization).
  const isStructured =
    chatTypeByte === 0x02 || (rawWhisperTo !== undefined && rawWhisperTo.length > 0)
  if (isStructured) {
    const cleanTargetFull = sanitizeNormalizedWhisperText(rawWhisperTo ?? '')
    const cleanBodyFull = sanitizeNormalizedWhisperText(rawText)
    const text = truncateWellFormedUtf16(cleanBodyFull, effectiveMaxLen).trimEnd()
    const isAccountStrict = cleanTargetFull.startsWith('*')
    const stripped = isAccountStrict ? cleanTargetFull.slice(1) : cleanTargetFull
    if (
      cleanTargetFull.length === 0 ||
      ANY_WHITESPACE_RE.test(cleanTargetFull) ||
      canonicalRealmKey(stripped).length === 0 ||
      text.length === 0
    ) {
      return {
        kind: 'usage_error',
        command: 'wire',
        message: 'Usage: /w <user> <message>',
      }
    }
    const targetTooLong = cleanTargetFull.length > MAX_TARGET_TOKEN_LEN
    const target = targetTooLong
      ? truncateWellFormedUtf16(cleanTargetFull, MAX_TARGET_TOKEN_LEN).trimEnd()
      : cleanTargetFull
    return {
      kind: 'whisper',
      command: 'wire',
      target,
      ...(targetTooLong ? { targetTooLong: true } : {}),
      text,
    }
  }

  // 2. Slash-command whisper branch (whitespace normalized BEFORE control-char stripping,
  //    and split BEFORE maxMessageLength truncation).
  const cleaned = sanitizeNormalizedWhisperText(rawText)
  if (!cleaned.startsWith('/')) return null
  const afterSlash = cleaned.slice(1).trim()
  if (afterSlash.length === 0) return null
  const cmdSpace = afterSlash.indexOf(' ')
  const cmd = (cmdSpace >= 0 ? afterSlash.slice(0, cmdSpace) : afterSlash).toLowerCase()
  const rest = cmdSpace >= 0 ? afterSlash.slice(cmdSpace + 1).trim() : ''

  if (cmd === 'w' || cmd === 'm' || cmd === 'msg' || cmd === 'whisper') {
    const sp = rest.indexOf(' ')
    if (sp <= 0) {
      return {
        kind: 'usage_error',
        command: cmd,
        message: 'Usage: /w <user> <message>',
      }
    }
    const rawTarget = rest.slice(0, sp)
    const rawBody = rest.slice(sp + 1).trim()
    const text = truncateWellFormedUtf16(rawBody, effectiveMaxLen).trimEnd()
    const isAccountStrict = rawTarget.startsWith('*')
    const stripped = isAccountStrict ? rawTarget.slice(1) : rawTarget
    if (canonicalRealmKey(stripped).length === 0 || text.length === 0) {
      return {
        kind: 'usage_error',
        command: cmd,
        message: 'Usage: /w <user> <message>',
      }
    }
    const targetTooLong = rawTarget.length > MAX_TARGET_TOKEN_LEN
    const target = targetTooLong
      ? truncateWellFormedUtf16(rawTarget, MAX_TARGET_TOKEN_LEN).trimEnd()
      : rawTarget
    return {
      kind: 'whisper',
      command: cmd,
      target,
      ...(targetTooLong ? { targetTooLong: true } : {}),
      text,
    }
  }

  if (cmd === 'r' || cmd === 'reply') {
    const text = truncateWellFormedUtf16(rest, effectiveMaxLen).trimEnd()
    if (text.length === 0) {
      return {
        kind: 'usage_error',
        command: cmd,
        message: 'Usage: /r <message>',
      }
    }
    return {
      kind: 'reply',
      command: cmd,
      text,
    }
  }

  return null
}

export class ChatChannelService {
  readonly hasAsyncWhisperRouting: boolean

  private readonly defaultChannel: string
  private readonly kickFallbackChannel: string
  private readonly maxChannelNameLength: number
  private readonly maxMessageLength: number
  private readonly maxBansPerChannel: number
  private readonly maxSquelched: number
  private readonly clock: RealmClock | undefined
  private readonly presenceLookup: ChatPresenceLookup | undefined
  private readonly statsLookup: ChatStatsLookup | undefined
  private readonly statsLookupAsync: ChatStatsAsyncLookup | undefined
  private readonly social: SocialService | undefined
  private readonly inGameWhisperDeliver: ChatInGameWhisperDeliver | undefined
  private readonly protectedChannelKeys = new Set<string>()
  private readonly users = new Map<string, InternalChatUser>()
  private readonly channels = new Map<string, InternalChannel>()
  private readonly ephemeralStatusByAccount = new Map<string, AccountEphemeralChatState>()

  constructor(options: ChatChannelServiceOptions = {}) {
    this.maxChannelNameLength =
      options.maxChannelNameLength !== undefined &&
      Number.isFinite(options.maxChannelNameLength) &&
      options.maxChannelNameLength >= 1
        ? Math.trunc(options.maxChannelNameLength)
        : DEFAULT_MAX_CHANNEL_LEN
    this.maxMessageLength =
      options.maxMessageLength !== undefined &&
      Number.isFinite(options.maxMessageLength) &&
      options.maxMessageLength >= 1
        ? Math.trunc(options.maxMessageLength)
        : DEFAULT_MAX_MESSAGE_LEN
    this.defaultChannel =
      this.sanitizeText(options.defaultChannel ?? DEFAULT_CHAT_CHANNEL, this.maxChannelNameLength) ||
      DEFAULT_CHAT_CHANNEL
    this.kickFallbackChannel =
      options.kickFallbackChannel !== undefined
        ? this.sanitizeText(options.kickFallbackChannel, this.maxChannelNameLength) ||
          this.defaultChannel
        : this.defaultChannel
    this.maxBansPerChannel =
      options.maxBansPerChannel !== undefined && Number.isFinite(options.maxBansPerChannel)
        ? Math.max(1, Math.trunc(options.maxBansPerChannel))
        : DEFAULT_MAX_BANS_PER_CHANNEL
    this.maxSquelched =
      options.maxSquelched !== undefined && Number.isFinite(options.maxSquelched)
        ? Math.min(200, Math.max(1, Math.trunc(options.maxSquelched)))
        : (options.social?.maxSquelched ?? DEFAULT_MAX_SQUELCHED)
    this.clock = options.clock
    this.presenceLookup = options.presenceLookup
    this.statsLookup = options.statsLookup
    this.statsLookupAsync = options.statsLookupAsync
    this.social = options.social
    this.inGameWhisperDeliver = options.inGameWhisperDeliver
    this.hasAsyncWhisperRouting = options.inGameWhisperDeliver !== undefined

    const protectedList = options.protectedChannels ?? DEFAULT_PROTECTED_SYSTEM_CHANNELS
    for (const rawName of protectedList) {
      const clean = this.sanitizeText(rawName, this.maxChannelNameLength)
      if (clean.length > 0) {
        this.protectedChannelKeys.add(canonicalRealmKey(clean))
      }
    }
    this.protectedChannelKeys.add(canonicalRealmKey(this.defaultChannel))
    this.protectedChannelKeys.add(canonicalRealmKey(this.kickFallbackChannel))
  }

  private sanitizeText(text: string, maxLen: number): string {
    if (maxLen <= 0 || text.length === 0) return ''
    const stripped = stripLoneSurrogates(stripUnsafeSequences(text)).trim()
    if (stripped.length === 0) return ''
    return truncateWellFormedUtf16(stripped, maxLen).trimEnd()
  }

  private getDisplayName(user: InternalChatUser): string {
    return user.charName !== undefined && user.charName.length > 0
      ? user.charName
      : user.accountName
  }

  private getEffectiveUserFlags(
    userKey: string,
    user: InternalChatUser,
    ch?: InternalChannel,
  ): number {
    const channel = ch ?? this.channels.get(user.channelKey)
    const isOp = channel !== undefined && !channel.isSystem && channel.opAccountKey === userKey
    return isOp ? (user.baseFlags | CHAT_USER_FLAGS.operator) >>> 0 : user.baseFlags
  }

  private getEffectiveUserFlagsForViewer(
    subjectKey: string,
    subject: InternalChatUser,
    viewer: InternalChatUser,
    ch?: InternalChannel,
  ): number {
    let flags = this.getEffectiveUserFlags(subjectKey, subject, ch)
    if (viewer.squelchedKeys.has(subjectKey)) {
      flags = (flags | CHAT_USER_FLAGS.squelched) >>> 0
    }
    return flags
  }

  private parseSlashCommand(
    rawText: string,
  ): { readonly cmd: string; readonly rest: string } | null {
    const cleaned = this.sanitizeText(rawText, this.maxMessageLength)
    if (!cleaned.startsWith('/')) return null
    const body = cleaned.slice(1).trim()
    if (body.length === 0) return { cmd: '', rest: '' }
    const firstSpace = body.indexOf(' ')
    const cmd = (firstSpace >= 0 ? body.slice(0, firstSpace) : body).toLowerCase()
    const rest = firstSpace >= 0 ? body.slice(firstSpace + 1).trim() : ''
    return { cmd, rest }
  }

  private extractFirstToken(rest: string): { readonly token: string; readonly tail: string } {
    const trimmed = rest.trim()
    if (trimmed.length === 0) return { token: '', tail: '' }
    const sp = trimmed.indexOf(' ')
    if (sp < 0) return { token: trimmed, tail: '' }
    return { token: trimmed.slice(0, sp), tail: trimmed.slice(sp + 1).trim() }
  }

  private getOrCreateChannel(
    displayName: string,
  ): { readonly key: string; readonly ch: InternalChannel } {
    const key = canonicalRealmKey(displayName)
    let ch = this.channels.get(key)
    if (ch === undefined) {
      ch = {
        displayName,
        isSystem: this.protectedChannelKeys.has(key),
        members: new Set(),
        opAccountKey: null,
        designatedHeirKey: null,
        bannedAccountKeys: new Set(),
        bannedCharAliases: new Map(),
      }
      this.channels.set(key, ch)
    }
    return { key, ch }
  }

  private findUser(targetQuery: string): InternalChatUser | undefined {
    const trimmed = targetQuery.trim()
    const isAccountStrict = trimmed.startsWith('*')
    const stripped = isAccountStrict ? trimmed.slice(1) : trimmed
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

  private findUserInChannel(
    ch: InternalChannel,
    rawToken: string,
  ): { readonly userKey: string; readonly user: InternalChatUser } | undefined {
    const trimmed = rawToken.trim()
    const isAccountStrict = trimmed.startsWith('*')
    const stripped = isAccountStrict ? trimmed.slice(1) : trimmed
    const strippedKey = canonicalRealmKey(stripped)
    if (strippedKey.length === 0) return undefined
    if (ch.members.has(strippedKey)) {
      const direct = this.users.get(strippedKey)
      if (direct !== undefined) {
        return { userKey: strippedKey, user: direct }
      }
    }
    if (isAccountStrict) return undefined
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member?.charName !== undefined && canonicalRealmKey(member.charName) === strippedKey) {
        return { userKey: memberKey, user: member }
      }
    }
    return undefined
  }

  private deleteBanAliasesForAccount(ch: InternalChannel, banKey: string): void {
    for (const [aliasKey, mappedAccountKey] of ch.bannedCharAliases.entries()) {
      if (mappedAccountKey === banKey) {
        ch.bannedCharAliases.delete(aliasKey)
      }
    }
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
        const leavingFlagsForPeer = this.getEffectiveUserFlagsForViewer(userKey, user, peer, prev)
        dispatches.push({
          targetAccount: peer.accountName,
          event: makeEvent('leave', display, '', leavingFlagsForPeer, user.ping),
        })
      }
    }
    if (prev.designatedHeirKey === userKey) {
      prev.designatedHeirKey = null
    }
    if (prev.members.size === 0) {
      this.channels.delete(user.channelKey)
      return dispatches
    }
    if (!prev.isSystem && prev.opAccountKey === userKey) {
      let nextOpKey: string | undefined
      if (prev.designatedHeirKey !== null && prev.members.has(prev.designatedHeirKey)) {
        nextOpKey = prev.designatedHeirKey
      } else {
        nextOpKey = prev.members.values().next().value
      }
      prev.opAccountKey = nextOpKey ?? null
      prev.designatedHeirKey = null
      if (nextOpKey !== undefined) {
        const nextOpUser = this.users.get(nextOpKey)
        if (nextOpUser !== undefined) {
          const nextOpDisplay = this.getDisplayName(nextOpUser)
          for (const memberKey of prev.members) {
            const member = this.users.get(memberKey)
            if (member !== undefined) {
              const nextOpFlagsForMember = this.getEffectiveUserFlagsForViewer(
                nextOpKey,
                nextOpUser,
                member,
                prev,
              )
              dispatches.push({
                targetAccount: member.accountName,
                event: makeEvent(
                  'userFlags',
                  nextOpDisplay,
                  '',
                  nextOpFlagsForMember,
                  nextOpUser.ping,
                ),
              })
            }
          }
          for (const memberKey of prev.members) {
            const member = this.users.get(memberKey)
            if (member === undefined) continue
            const msg =
              memberKey === nextOpKey
                ? `You are now the operator of channel ${prev.displayName}.`
                : `${nextOpDisplay} is now the operator of channel ${prev.displayName}.`
            dispatches.push({
              targetAccount: member.accountName,
              event: makeEvent('info', '', msg),
            })
          }
        }
      }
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

    const existingPeers: Array<{ readonly key: string; readonly user: InternalChatUser }> = []
    for (const peerKey of ch.members) {
      const peer = this.users.get(peerKey)
      if (peer !== undefined) {
        existingPeers.push({ key: peerKey, user: peer })
      }
    }

    // First joiner into an empty non-system channel becomes its operator.
    if (!ch.isSystem && ch.members.size === 0) {
      ch.opAccountKey = userKey
      ch.designatedHeirKey = null
    }

    ch.members.add(userKey)
    const joinerDisplay = this.getDisplayName(user)
    const joinerFlags = this.getEffectiveUserFlags(userKey, user, ch)

    // Notify joining user of channel name and roster (including self).
    dispatches.push({
      targetAccount: user.accountName,
      event: makeEvent('channel', joinerDisplay, ch.displayName, joinerFlags, user.ping),
    })
    const allMembers = [...existingPeers, { key: userKey, user }].sort((a, b) => {
      const ad = this.getDisplayName(a.user).toLowerCase()
      const bd = this.getDisplayName(b.user).toLowerCase()
      return ad < bd ? -1 : ad > bd ? 1 : 0
    })
    for (const entry of allMembers) {
      const memberFlags = this.getEffectiveUserFlagsForViewer(entry.key, entry.user, user, ch)
      dispatches.push({
        targetAccount: user.accountName,
        event: makeEvent(
          'showUser',
          this.getDisplayName(entry.user),
          '',
          memberFlags,
          entry.user.ping,
        ),
      })
    }

    // Notify existing members that user joined (preserving each viewer's squelch flag).
    for (const peer of existingPeers) {
      const joinerFlagsForPeer = this.getEffectiveUserFlagsForViewer(userKey, user, peer.user, ch)
      dispatches.push({
        targetAccount: peer.user.accountName,
        event: makeEvent('join', joinerDisplay, '', joinerFlagsForPeer, user.ping),
      })
    }
    return dispatches
  }

  /** Returns true when `channelName` is a protected system channel (ops & moderation forbidden). */
  isProtectedChannel(channelName: string): boolean {
    const clean = this.sanitizeText(channelName, this.maxChannelNameLength)
    if (clean.length === 0) return false
    return this.protectedChannelKeys.has(canonicalRealmKey(clean))
  }

  /** Returns info for a connected user (with effective `userFlags`), or `null` if offline. */
  getUserInfo(accountName: string): ChatUserInfo | null {
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (user === undefined) return null
    const ch = this.channels.get(user.channelKey)
    return {
      accountName: user.accountName,
      ...(user.charName !== undefined ? { charName: user.charName } : {}),
      channel: ch?.displayName ?? this.defaultChannel,
      userFlags: this.getEffectiveUserFlags(userKey, user, ch),
      ping: user.ping,
      ...(user.awayMessage !== undefined ? { awayMessage: user.awayMessage } : {}),
      ...(user.dndMessage !== undefined ? { dndMessage: user.dndMessage } : {}),
    }
  }

  /** Returns read-only channel metadata (operator, heir, ban list, system flag), or `null` if inactive. */
  getChannelInfo(channelName: string): ChatChannelInfo | null {
    const clean = this.sanitizeText(channelName, this.maxChannelNameLength)
    if (clean.length === 0) return null
    const ch = this.channels.get(canonicalRealmKey(clean))
    if (ch === undefined) return null
    const opAccount =
      ch.opAccountKey !== null
        ? (this.users.get(ch.opAccountKey)?.accountName ?? ch.opAccountKey)
        : null
    const designatedHeirAccount =
      ch.designatedHeirKey !== null
        ? (this.users.get(ch.designatedHeirKey)?.accountName ?? ch.designatedHeirKey)
        : null
    return {
      displayName: ch.displayName,
      isSystem: ch.isSystem,
      memberCount: ch.members.size,
      opAccount,
      designatedHeirAccount,
      bannedAccounts: Array.from(ch.bannedAccountKeys),
    }
  }

  /**
   * Returns `true` iff `rawText` parses as a whisper or reply slash command (`/w`, `/m`, `/msg`,
   * `/whisper`, `/r`, `/reply`), after whitespace normalization and unsafe-sequence stripping.
   */
  isWhisperCommand(rawText: string): boolean {
    return parseInGameWhisperInput(rawText, undefined, undefined, this.maxMessageLength) !== null
  }

  /**
   * Classifies `rawText` into its async command rate-limit & dispatch category (`'whisper'`,
   * `'stats'`, `'social'`, or `null` when synchronous).
   */
  getAsyncCommandCategory(rawText: string): ChatAsyncCommandCategory | null {
    if (this.hasAsyncWhisperRouting && this.isWhisperCommand(rawText)) {
      return 'whisper'
    }
    const parsed = this.parseSlashCommand(rawText)
    if (parsed === null) return null
    if (parsed.cmd === 'stats' && this.statsLookupAsync !== undefined) {
      return 'stats'
    }
    if (
      this.social !== undefined &&
      (parsed.cmd === 'f' ||
        parsed.cmd === 'friends' ||
        parsed.cmd === 'squelch' ||
        parsed.cmd === 'ignore' ||
        parsed.cmd === 'unsquelch' ||
        parsed.cmd === 'unignore')
    ) {
      return 'social'
    }
    return null
  }

  /**
   * Returns `true` iff `rawText` parses as an async-backed slash command (`whisper`, `stats`, or
   * social commands when configured).
   */
  isAsyncCommand(rawText: string): boolean {
    return this.getAsyncCommandCategory(rawText) !== null
  }

  // ─── Ephemeral Per-Account Status Lifecycle (/dnd, /away, /r) ────────────

  private isAccountOnline(accountName: string): boolean {
    const key = canonicalRealmKey(accountName)
    if (key.length === 0) return false
    if (this.users.has(key)) return true
    if (this.presenceLookup !== undefined) {
      const presence = this.presenceLookup({
        rawTarget: `*${accountName}`,
        queryKey: key,
        isAccountStrict: true,
      })
      if (presence !== null) return true
    }
    return false
  }

  private getOrCreateEphemeralState(accountKey: string): AccountEphemeralChatState {
    let state = this.ephemeralStatusByAccount.get(accountKey)
    if (state !== undefined) {
      // Refresh Map insertion order so cap eviction is true LRU.
      this.ephemeralStatusByAccount.delete(accountKey)
      this.ephemeralStatusByAccount.set(accountKey, state)
      return state
    }
    if (this.ephemeralStatusByAccount.size >= MAX_EPHEMERAL_STATUS_ACCOUNTS) {
      const oldestKey = this.ephemeralStatusByAccount.keys().next().value
      if (oldestKey !== undefined) {
        this.ephemeralStatusByAccount.delete(oldestKey)
      }
    }
    state = {}
    this.ephemeralStatusByAccount.set(accountKey, state)
    return state
  }

  private pruneEphemeralStateIfEmpty(accountKey: string): void {
    const state = this.ephemeralStatusByAccount.get(accountKey)
    if (
      state !== undefined &&
      state.awayMessage === undefined &&
      state.dndMessage === undefined &&
      state.lastWhisperSender === undefined
    ) {
      this.ephemeralStatusByAccount.delete(accountKey)
    }
  }

  private touchEphemeralState(accountName: string): AccountEphemeralChatState | undefined {
    const key = canonicalRealmKey(accountName)
    if (key.length === 0) return undefined
    if (!this.isAccountOnline(accountName)) {
      this.ephemeralStatusByAccount.delete(key)
      return undefined
    }
    const state = this.ephemeralStatusByAccount.get(key)
    if (state !== undefined) {
      this.ephemeralStatusByAccount.delete(key)
      this.ephemeralStatusByAccount.set(key, state)
    }
    return state
  }

  private recordLastWhisperSender(
    recipientAccount: string,
    senderAccount: string,
    senderCharName: string | undefined,
  ): void {
    const recipientKey = canonicalRealmKey(recipientAccount)
    if (recipientKey.length === 0) return
    const state = this.getOrCreateEphemeralState(recipientKey)
    const cleanChar =
      senderCharName !== undefined ? this.sanitizeText(senderCharName, MAX_TARGET_TOKEN_LEN) : ''
    state.lastWhisperSender = {
      accountName: senderAccount,
      ...(cleanChar.length > 0 ? { charName: cleanChar } : {}),
    }
  }

  /**
   * Returns the structured last whisper sender for `accountName` (online-gated; lazily purges
   * stale offline entries and returns `undefined` if offline or unset).
   */
  getLastWhisperSender(accountName: string): ChatLastWhisperSender | undefined {
    const sender = this.touchEphemeralState(accountName)?.lastWhisperSender
    if (sender === undefined) return undefined
    return {
      accountName: sender.accountName,
      ...(sender.charName !== undefined ? { charName: sender.charName } : {}),
    }
  }

  /**
   * Deletes preserved ephemeral `/dnd`, `/away`, and `/r` state for `accountName` iff the account
   * is currently offline (neither connected to `/ws/chat` nor active in any game).
   */
  clearOfflineEphemeralState(accountName: string): void {
    const key = canonicalRealmKey(accountName)
    if (key.length === 0) return
    if (!this.isAccountOnline(accountName)) {
      this.ephemeralStatusByAccount.delete(key)
    }
  }

  /** Connects a user and places them into their initial channel (defaults to `Diablo II`). */
  connect(accountName: string, options: ChatConnectOptions = {}): readonly ChatDispatch[] {
    const userKey = canonicalRealmKey(accountName)
    const dispatches: ChatDispatch[] = []
    const existing = this.users.get(userKey)
    if (existing !== undefined) {
      dispatches.push(...this.removeFromCurrentChannel(userKey, existing))
      this.users.delete(userKey)
    }

    // Check online presence BEFORE inserting into `this.users`: hydrate preserved ephemeral
    // `/away` & `/dnd` only if the account was already online in-game; otherwise purge stale state.
    let preservedAway: string | undefined
    let preservedDnd: string | undefined
    if (this.isAccountOnline(accountName)) {
      const ephem = this.ephemeralStatusByAccount.get(userKey)
      if (ephem !== undefined) {
        preservedAway = ephem.awayMessage
        preservedDnd = ephem.dndMessage
      }
    } else {
      this.ephemeralStatusByAccount.delete(userKey)
    }

    const desired =
      options.channel !== undefined
        ? this.sanitizeText(options.channel, this.maxChannelNameLength) || this.defaultChannel
        : this.defaultChannel
    const cleanChar =
      options.charName !== undefined ? this.sanitizeText(options.charName, MAX_TARGET_TOKEN_LEN) : ''
    const baseFlags = ((options.userFlags ?? 0) & ~CHAT_USER_FLAGS.operator) >>> 0
    const squelchedKeys = new Set<string>()
    if (options.squelchedAccounts !== undefined) {
      for (const rawSquelched of options.squelchedAccounts) {
        const key = canonicalRealmKey(rawSquelched)
        if (key.length > 0 && key !== userKey) {
          squelchedKeys.add(key)
        }
      }
    }
    const user: InternalChatUser = {
      accountName,
      ...(cleanChar.length > 0 ? { charName: cleanChar } : {}),
      channelKey: '',
      baseFlags,
      ping: options.ping ?? 0,
      ...(preservedAway !== undefined ? { awayMessage: preservedAway } : {}),
      ...(preservedDnd !== undefined ? { dndMessage: preservedDnd } : {}),
      squelchedKeys,
    }
    this.users.set(userKey, user)

    const desiredCh = this.channels.get(canonicalRealmKey(desired))
    if (desiredCh !== undefined && !desiredCh.isSystem && desiredCh.bannedAccountKeys.has(userKey)) {
      dispatches.push(...this.addToChannel(userKey, user, this.defaultChannel))
      dispatches.push({
        targetAccount: user.accountName,
        event: makeEvent('error', '', `You are banned from channel ${desiredCh.displayName}.`),
      })
      return dispatches
    }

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
    // Preserve ephemeral /dnd, /away, /r ONLY if the account remains active in-game.
    if (!this.isAccountOnline(accountName)) {
      this.ephemeralStatusByAccount.delete(userKey)
    }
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
    const targetKey = canonicalRealmKey(channelName)
    if (user.channelKey === targetKey) {
      const ch = this.channels.get(user.channelKey)
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('info', '', `You are already in channel ${ch?.displayName ?? channelName}`),
        },
      ]
    }
    const targetCh = this.channels.get(targetKey)
    if (targetCh !== undefined && !targetCh.isSystem && targetCh.bannedAccountKeys.has(userKey)) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `You are banned from channel ${targetCh.displayName}.`),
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
    const clean = charName !== undefined ? this.sanitizeText(charName, MAX_TARGET_TOKEN_LEN) : ''
    if (clean.length > 0) {
      user.charName = clean
    } else {
      delete user.charName
    }
  }

  /** Lists users currently in `channelName` sorted by display name. */
  listUsers(channelName: string): readonly ChatUserInfo[] {
    const clean = this.sanitizeText(channelName, this.maxChannelNameLength)
    if (clean.length === 0) return []
    const ch = this.channels.get(canonicalRealmKey(clean))
    if (ch === undefined) return []
    const out: ChatUserInfo[] = []
    for (const userKey of ch.members) {
      const u = this.users.get(userKey)
      if (u !== undefined) {
        out.push({
          accountName: u.accountName,
          ...(u.charName !== undefined ? { charName: u.charName } : {}),
          channel: ch.displayName,
          userFlags: this.getEffectiveUserFlags(userKey, u, ch),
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

  /**
   * Lists users currently in `channelName` sorted by display name with per-viewer `userFlags`
   * (including `CHAT_USER_FLAGS.squelched = 0x20` for users squelched by `viewerAccount`).
   */
  listUsersForViewer(channelName: string, viewerAccount: string): readonly ChatUserInfo[] {
    const viewer = this.users.get(canonicalRealmKey(viewerAccount))
    if (viewer === undefined) {
      return this.listUsers(channelName)
    }
    const clean = this.sanitizeText(channelName, this.maxChannelNameLength)
    if (clean.length === 0) return []
    const ch = this.channels.get(canonicalRealmKey(clean))
    if (ch === undefined) return []
    const out: ChatUserInfo[] = []
    for (const userKey of ch.members) {
      const u = this.users.get(userKey)
      if (u !== undefined) {
        out.push({
          accountName: u.accountName,
          ...(u.charName !== undefined ? { charName: u.charName } : {}),
          channel: ch.displayName,
          userFlags: this.getEffectiveUserFlagsForViewer(userKey, u, viewer, ch),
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

  /** Replaces a connected user's in-memory squelched account key set. */
  setUserSquelchList(accountName: string, squelchedAccounts: readonly string[]): void {
    const ownerKey = canonicalRealmKey(accountName)
    const owner = this.users.get(ownerKey)
    if (owner === undefined) return
    owner.squelchedKeys.clear()
    for (const raw of squelchedAccounts) {
      const key = canonicalRealmKey(raw)
      if (key.length > 0 && key !== ownerKey) {
        owner.squelchedKeys.add(key)
      }
    }
  }

  /**
   * Idempotently adds `targetAccount` to `ownerAccount`'s live squelch set and emits a viewer-only
   * `userFlags` (`| 0x20`) dispatch if both users share a channel. Returns `[]` if already present.
   */
  addUserSquelch(ownerAccount: string, targetAccount: string): readonly ChatDispatch[] {
    const ownerKey = canonicalRealmKey(ownerAccount)
    const owner = this.users.get(ownerKey)
    if (owner === undefined) return []
    const targetKey = canonicalRealmKey(targetAccount)
    if (targetKey.length === 0 || targetKey === ownerKey) return []
    if (owner.squelchedKeys.has(targetKey)) return []
    owner.squelchedKeys.add(targetKey)
    const target = this.users.get(targetKey)
    if (target !== undefined && target.channelKey === owner.channelKey) {
      const ch = this.channels.get(owner.channelKey)
      const flags = this.getEffectiveUserFlagsForViewer(targetKey, target, owner, ch)
      return [
        {
          targetAccount: owner.accountName,
          event: makeEvent('userFlags', this.getDisplayName(target), '', flags, target.ping),
        },
      ]
    }
    return []
  }

  /**
   * Idempotently removes `targetAccount` from `ownerAccount`'s live squelch set and emits a
   * viewer-only `userFlags` (`& ~0x20`) dispatch if both share a channel. Returns `[]` if absent.
   */
  removeUserSquelch(ownerAccount: string, targetAccount: string): readonly ChatDispatch[] {
    const ownerKey = canonicalRealmKey(ownerAccount)
    const owner = this.users.get(ownerKey)
    if (owner === undefined) return []
    const targetKey = canonicalRealmKey(targetAccount)
    if (!owner.squelchedKeys.has(targetKey)) return []
    owner.squelchedKeys.delete(targetKey)
    const target = this.users.get(targetKey)
    if (target !== undefined && target.channelKey === owner.channelKey) {
      const ch = this.channels.get(owner.channelKey)
      const flags = this.getEffectiveUserFlagsForViewer(targetKey, target, owner, ch)
      return [
        {
          targetAccount: owner.accountName,
          event: makeEvent('userFlags', this.getDisplayName(target), '', flags, target.ping),
        },
      ]
    }
    return []
  }

  /** Returns true when connected `ownerAccount` currently squelches `senderAccount`. */
  isUserSquelched(ownerAccount: string, senderAccount: string): boolean {
    const owner = this.users.get(canonicalRealmKey(ownerAccount))
    if (owner === undefined) return false
    return owner.squelchedKeys.has(canonicalRealmKey(senderAccount))
  }

  /**
   * Returns the account's active `/dnd` message (including preserved state while in-game without
   * `/ws/chat`), or `undefined` if offline/not DND (lazily clears offline entries).
   */
  getUserDndMessage(accountName: string): string | undefined {
    const key = canonicalRealmKey(accountName)
    if (key.length === 0) return undefined
    const user = this.users.get(key)
    if (user !== undefined) {
      return user.dndMessage
    }
    return this.touchEphemeralState(accountName)?.dndMessage
  }

  /**
   * Returns the account's active `/away` message (including preserved state while in-game without
   * `/ws/chat`), or `undefined` if offline/not away (lazily clears offline entries).
   */
  getUserAwayMessage(accountName: string): string | undefined {
    const key = canonicalRealmKey(accountName)
    if (key.length === 0) return undefined
    const user = this.users.get(key)
    if (user !== undefined) {
      return user.awayMessage
    }
    return this.touchEphemeralState(accountName)?.awayMessage
  }

  /**
   * Builds `info` dispatches notifying connected mutual friends about `actorAccount`'s presence,
   * automatically skipping offline accounts, self, duplicates, and friends who squelched `actorAccount`.
   */
  buildFriendNotificationDispatches(
    actorAccount: string,
    mutualFollowerAccounts: readonly string[],
    text: string,
  ): readonly ChatDispatch[] {
    const cleanText = this.sanitizeText(text, this.maxMessageLength)
    if (cleanText.length === 0) return []
    const actorKey = canonicalRealmKey(actorAccount)
    const seen = new Set<string>()
    const dispatches: ChatDispatch[] = []
    for (const rawFollower of mutualFollowerAccounts) {
      const followerKey = canonicalRealmKey(rawFollower)
      if (followerKey.length === 0 || followerKey === actorKey || seen.has(followerKey)) {
        continue
      }
      seen.add(followerKey)
      const follower = this.users.get(followerKey)
      if (follower === undefined) continue
      if (follower.squelchedKeys.has(actorKey)) continue
      dispatches.push({
        targetAccount: follower.accountName,
        event: makeEvent('info', '', cleanText),
      })
    }
    return dispatches
  }

  /** Builds one `info` dispatch per sanitized non-empty MOTD line for `targetAccount`. */
  buildMotdDispatches(
    targetAccount: string,
    motdLines: readonly string[],
  ): readonly ChatDispatch[] {
    if (motdLines.length === 0) return []
    const recipient = this.users.get(canonicalRealmKey(targetAccount))?.accountName ?? targetAccount
    const dispatches: ChatDispatch[] = []
    for (const rawLine of motdLines) {
      const cleanLine = this.sanitizeText(rawLine, this.maxMessageLength)
      if (cleanLine.length > 0) {
        dispatches.push({
          targetAccount: recipient,
          event: makeEvent('info', '', cleanLine),
        })
      }
    }
    return dispatches
  }

  /** Returns the display name of the channel `accountName` is in, or `null`. */
  getUserChannel(accountName: string): string | null {
    const user = this.users.get(canonicalRealmKey(accountName))
    if (user === undefined) return null
    return this.channels.get(user.channelKey)?.displayName ?? null
  }

  /** Sends a normal message to the user's current channel (routes `/...` to `handleCommand`). */
  say(accountName: string, rawText: string): readonly ChatDispatch[] {
    if (this.isWhisperCommand(rawText)) {
      return this.handleCommand(accountName, rawText)
    }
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
    const flags = this.getEffectiveUserFlags(userKey, user, ch)
    const event = makeEvent('talk', sender, text, flags, user.ping)
    const dispatches: ChatDispatch[] = []
    // Match BNCS EID_TALK semantics: do not echo normal talk back to the sender,
    // and suppress delivery to any member who has squelched the sender.
    for (const memberKey of ch.members) {
      if (memberKey === userKey) continue
      const member = this.users.get(memberKey)
      if (member !== undefined && !member.squelchedKeys.has(userKey)) {
        dispatches.push({ targetAccount: member.accountName, event })
      }
    }
    return dispatches
  }

  /** Async variant of `say`: routes leading `/` to `handleCommandAsync`, otherwise delegates to `say`. */
  async sayAsync(accountName: string, rawText: string): Promise<readonly ChatDispatch[]> {
    if (this.isWhisperCommand(rawText)) {
      return this.handleCommandAsync(accountName, rawText)
    }
    const text = this.sanitizeText(rawText, this.maxMessageLength)
    if (text.length === 0) return []
    if (text.startsWith('/')) {
      return this.handleCommandAsync(accountName, text)
    }
    return this.say(accountName, text)
  }

  /** Sends an emote (`/me`) to the user's current channel. */
  emote(accountName: string, rawAction: string): readonly ChatDispatch[] {
    const action = this.sanitizeText(rawAction, this.maxMessageLength)
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (user === undefined) return []
    if (action.length === 0) {
      return [{ targetAccount: user.accountName, event: makeEvent('error', '', 'Usage: /me <action>') }]
    }
    const ch = this.channels.get(user.channelKey)
    if (ch === undefined) return []
    const sender = this.getDisplayName(user)
    const flags = this.getEffectiveUserFlags(userKey, user, ch)
    const event = makeEvent('emote', sender, action, flags, user.ping)
    const dispatches: ChatDispatch[] = []
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined && !member.squelchedKeys.has(userKey)) {
        dispatches.push({ targetAccount: member.accountName, event })
      }
    }
    return dispatches
  }

  // ─── Whisper Resolution & Bidirectional Delivery Helpers ──────────────────

  private findLobbyWhisperTarget(cleanTarget: string): InternalChatUser | undefined {
    const isAccountStrict = cleanTarget.startsWith('*')
    const stripped = isAccountStrict ? cleanTarget.slice(1) : cleanTarget
    const key = canonicalRealmKey(stripped)
    if (key.length === 0) return undefined
    if (isAccountStrict) {
      return this.users.get(key)
    }
    for (const user of this.users.values()) {
      if (user.charName !== undefined && canonicalRealmKey(user.charName) === key) {
        return user
      }
    }
    return this.users.get(key)
  }

  private makeInGameTarget(
    presence: ChatGamePresence,
    strictAccount: boolean,
  ): ResolvedWhisperTarget {
    const accountName = presence.accountName
    const accountKey = canonicalRealmKey(accountName)
    const lobbyUser = this.users.get(accountKey)
    const cleanChar =
      presence.charName !== undefined
        ? this.sanitizeText(presence.charName, MAX_TARGET_TOKEN_LEN)
        : ''
    const cleanAcct = this.sanitizeText(accountName, MAX_TARGET_TOKEN_LEN) || accountName
    const displayName = cleanChar.length > 0 ? cleanChar : cleanAcct
    return {
      accountName,
      accountKey,
      ...(cleanChar.length > 0 ? { charName: cleanChar } : {}),
      displayName,
      delivery: 'ingame',
      strictAccount,
      ...(lobbyUser !== undefined ? { lobbyUser } : {}),
    }
  }

  private makeLobbyTarget(
    user: InternalChatUser,
    strictAccount: boolean,
  ): ResolvedWhisperTarget {
    return {
      accountName: user.accountName,
      accountKey: canonicalRealmKey(user.accountName),
      ...(user.charName !== undefined ? { charName: user.charName } : {}),
      displayName: this.getDisplayName(user),
      delivery: 'lobby',
      strictAccount,
      lobbyUser: user,
    }
  }

  /**
   * Resolves a validated, bounded whisper target (`<= MAX_TARGET_TOKEN_LEN`) across both in-game
   * presence and lobby users. Unprefixed queries strictly prioritize `charName` over `accountName`;
   * `*accountName` matches accounts only (in-game before lobby).
   */
  private resolveWhisperTarget(cleanTarget: string): ResolvedWhisperTarget | null {
    const isAccountStrict = cleanTarget.startsWith('*')
    const stripped = isAccountStrict ? cleanTarget.slice(1) : cleanTarget
    const queryKey = canonicalRealmKey(stripped)
    if (queryKey.length === 0) return null

    if (isAccountStrict) {
      if (this.presenceLookup !== undefined) {
        const presence = this.presenceLookup({
          rawTarget: cleanTarget,
          queryKey,
          isAccountStrict: true,
        })
        if (presence !== null) {
          return this.makeInGameTarget(presence, true)
        }
      }
      const lobbyUser = this.users.get(queryKey)
      return lobbyUser !== undefined ? this.makeLobbyTarget(lobbyUser, true) : null
    }

    // Step 1: In-game exact charName match.
    if (this.presenceLookup !== undefined) {
      const presence = this.presenceLookup({
        rawTarget: cleanTarget,
        queryKey,
        isAccountStrict: false,
      })
      if (
        presence !== null &&
        presence.charName !== undefined &&
        canonicalRealmKey(presence.charName) === queryKey
      ) {
        return this.makeInGameTarget(presence, false)
      }
    }

    // Step 2: Lobby exact charName match (upgraded to in-game if that account is currently in a game).
    for (const u of this.users.values()) {
      if (u.charName !== undefined && canonicalRealmKey(u.charName) === queryKey) {
        if (this.presenceLookup !== undefined) {
          const inGame = this.presenceLookup({
            rawTarget: `*${u.accountName}`,
            queryKey: canonicalRealmKey(u.accountName),
            isAccountStrict: true,
          })
          if (inGame !== null) {
            return this.makeInGameTarget(inGame, true)
          }
        }
        return this.makeLobbyTarget(u, false)
      }
    }

    // Step 3: In-game exact accountName match.
    if (this.presenceLookup !== undefined) {
      const acctPresence = this.presenceLookup({
        rawTarget: `*${cleanTarget}`,
        queryKey,
        isAccountStrict: true,
      })
      if (acctPresence !== null) {
        return this.makeInGameTarget(acctPresence, true)
      }
    }

    // Step 4: Lobby exact accountName match.
    const lobbyUser = this.users.get(queryKey)
    return lobbyUser !== undefined ? this.makeLobbyTarget(lobbyUser, true) : null
  }

  /**
   * Resolves a `/r` target safely across multi-character accounts and cross-account collisions:
   * prefers `last.charName` ONLY when it resolves to an active in-game character belonging to
   * `last.accountName`, else falls back to strict `*last.accountName`.
   */
  private resolveReplyTarget(last: ChatLastWhisperSender): ResolvedWhisperTarget | null {
    const accountKey = canonicalRealmKey(last.accountName)
    if (accountKey.length === 0) return null

    if (last.charName !== undefined && last.charName.length > 0 && this.presenceLookup !== undefined) {
      const charKey = canonicalRealmKey(last.charName)
      if (charKey.length > 0) {
        const presence = this.presenceLookup({
          rawTarget: last.charName,
          queryKey: charKey,
          isAccountStrict: false,
        })
        if (
          presence !== null &&
          canonicalRealmKey(presence.accountName) === accountKey &&
          presence.charName !== undefined &&
          canonicalRealmKey(presence.charName) === charKey
        ) {
          return this.makeInGameTarget(presence, false)
        }
      }
    }

    if (this.presenceLookup !== undefined) {
      const acctPresence = this.presenceLookup({
        rawTarget: `*${last.accountName}`,
        queryKey: accountKey,
        isAccountStrict: true,
      })
      if (acctPresence !== null) {
        return this.makeInGameTarget(acctPresence, true)
      }
    }

    const lobbyUser = this.users.get(accountKey)
    return lobbyUser !== undefined ? this.makeLobbyTarget(lobbyUser, true) : null
  }

  private resolveLobbySenderIdentity(
    senderKey: string,
    sender: InternalChatUser,
  ): { readonly displayName: string; readonly charName?: string | undefined } {
    if (this.presenceLookup !== undefined) {
      const livePresence = this.presenceLookup({
        rawTarget: `*${sender.accountName}`,
        queryKey: senderKey,
        isAccountStrict: true,
      })
      if (livePresence?.charName !== undefined) {
        const cleanLiveChar = this.sanitizeText(livePresence.charName, MAX_TARGET_TOKEN_LEN)
        if (cleanLiveChar.length > 0) {
          return { displayName: cleanLiveChar, charName: cleanLiveChar }
        }
      }
    }
    const cleanChar =
      sender.charName !== undefined ? this.sanitizeText(sender.charName, MAX_TARGET_TOKEN_LEN) : ''
    if (cleanChar.length > 0) {
      return { displayName: cleanChar, charName: cleanChar }
    }
    return { displayName: sender.accountName }
  }

  private async checkSquelchedAsync(
    recipientAccount: string,
    recipientKey: string,
    senderAccount: string,
    senderKey: string,
  ): Promise<boolean> {
    const liveRecipient = this.users.get(recipientKey)
    if (liveRecipient !== undefined) {
      return liveRecipient.squelchedKeys.has(senderKey)
    }
    if (this.social !== undefined) {
      try {
        return await this.social.isSquelched(recipientAccount, senderAccount)
      } catch {
        // Fault-isolate storage errors so healthy callers are not blocked.
        return false
      }
    }
    return false
  }

  private recheckLiveInGamePresence(
    resolved: ResolvedWhisperTarget,
  ): {
    readonly inGame: boolean
    readonly charName?: string | undefined
    readonly displayName: string
  } {
    if (this.presenceLookup === undefined) {
      return {
        inGame: false,
        ...(resolved.charName !== undefined ? { charName: resolved.charName } : {}),
        displayName: resolved.displayName,
      }
    }
    if (!resolved.strictAccount && resolved.charName !== undefined) {
      const charKey = canonicalRealmKey(resolved.charName)
      const p = this.presenceLookup({
        rawTarget: resolved.charName,
        queryKey: charKey,
        isAccountStrict: false,
      })
      if (
        p !== null &&
        canonicalRealmKey(p.accountName) === resolved.accountKey &&
        p.charName !== undefined &&
        canonicalRealmKey(p.charName) === charKey
      ) {
        const cleanChar = this.sanitizeText(p.charName, MAX_TARGET_TOKEN_LEN)
        return {
          inGame: true,
          ...(cleanChar.length > 0 ? { charName: cleanChar } : {}),
          displayName: cleanChar.length > 0 ? cleanChar : resolved.displayName,
        }
      }
      return {
        inGame: false,
        ...(resolved.charName !== undefined ? { charName: resolved.charName } : {}),
        displayName: resolved.displayName,
      }
    }
    const p = this.presenceLookup({
      rawTarget: `*${resolved.accountName}`,
      queryKey: resolved.accountKey,
      isAccountStrict: true,
    })
    if (p !== null) {
      const cleanChar =
        p.charName !== undefined ? this.sanitizeText(p.charName, MAX_TARGET_TOKEN_LEN) : ''
      const cleanAcct = this.sanitizeText(p.accountName, MAX_TARGET_TOKEN_LEN) || p.accountName
      return {
        inGame: true,
        ...(cleanChar.length > 0 ? { charName: cleanChar } : {}),
        displayName: cleanChar.length > 0 ? cleanChar : cleanAcct,
      }
    }
    return {
      inGame: false,
      ...(resolved.charName !== undefined ? { charName: resolved.charName } : {}),
      displayName: resolved.displayName,
    }
  }

  private makeLobbyEchoDispatch(
    sender: InternalChatUser,
    recipientKey: string,
    recipientDisplay: string,
    text: string,
  ): ChatDispatch {
    const liveRecip = this.users.get(recipientKey)
    const flags =
      liveRecip !== undefined
        ? this.getEffectiveUserFlagsForViewer(recipientKey, liveRecip, sender)
        : 0
    const ping = liveRecip?.ping ?? 0
    return {
      targetAccount: sender.accountName,
      event: makeEvent('whisperSent', recipientDisplay, text, flags, ping),
    }
  }

  private deliverLobbyToLobby(
    senderKey: string,
    sender: InternalChatUser,
    recipientKey: string,
    recipient: InternalChatUser,
    text: string,
    senderIdentity?: { readonly displayName: string; readonly charName?: string | undefined },
  ): readonly ChatDispatch[] {
    const recipientDisplay = this.getDisplayName(recipient)
    const senderDisplay = senderIdentity?.displayName ?? this.getDisplayName(sender)
    const senderCharForReply =
      senderIdentity !== undefined ? senderIdentity.charName : sender.charName
    const senderFlags = this.getEffectiveUserFlags(senderKey, sender)
    const recipientFlags = this.getEffectiveUserFlagsForViewer(recipientKey, recipient, sender)

    // Silent squelch suppression MUST run before DND/away checks so the sender learns neither
    // squelch state nor the recipient's DND/away message, and never mutates `/r`.
    if (recipient.squelchedKeys.has(senderKey)) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('whisperSent', recipientDisplay, text, recipientFlags, recipient.ping),
        },
      ]
    }
    const dndMessage = this.getUserDndMessage(recipient.accountName)
    if (dndMessage !== undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent(
            'info',
            recipientDisplay,
            `${recipientDisplay} is unavailable (${dndMessage}).`,
          ),
        },
      ]
    }
    if (recipientKey !== senderKey) {
      this.recordLastWhisperSender(recipient.accountName, sender.accountName, senderCharForReply)
    }
    const dispatches: ChatDispatch[] = [
      {
        targetAccount: recipient.accountName,
        event: makeEvent('whisper', senderDisplay, text, senderFlags, sender.ping),
      },
      {
        targetAccount: sender.accountName,
        event: makeEvent('whisperSent', recipientDisplay, text, recipientFlags, recipient.ping),
      },
    ]
    const awayMessage = this.getUserAwayMessage(recipient.accountName)
    if (awayMessage !== undefined) {
      dispatches.push({
        targetAccount: sender.accountName,
        event: makeEvent('info', recipientDisplay, `${recipientDisplay} is away (${awayMessage}).`),
      })
    }
    return dispatches
  }

  private deliverInGameToLobby(
    senderAccount: string,
    senderKey: string,
    senderDisplayName: string,
    senderCharForReply: string | undefined,
    recipientKey: string,
    lobbyRecipient: InternalChatUser,
    text: string,
  ): InGameWhisperRouteResult {
    const senderChatUser = this.users.get(senderKey)
    const senderFlags =
      senderChatUser !== undefined ? this.getEffectiveUserFlags(senderKey, senderChatUser) : 0
    const senderPing = senderChatUser?.ping ?? 0
    const recipientDisplay = this.getDisplayName(lobbyRecipient)

    if (recipientKey !== senderKey) {
      this.recordLastWhisperSender(lobbyRecipient.accountName, senderAccount, senderCharForReply)
    }

    const lobbyDispatches: ChatDispatch[] = [
      {
        targetAccount: lobbyRecipient.accountName,
        event: makeEvent('whisper', senderDisplayName, text, senderFlags, senderPing),
      },
    ]
    const senderFeedback: InGameSenderFeedback[] = [
      {
        chatType: 0x06,
        color: 0x02,
        senderName: recipientDisplay,
        message: text,
      },
    ]
    const awayMessage = this.getUserAwayMessage(lobbyRecipient.accountName)
    if (awayMessage !== undefined) {
      senderFeedback.push({
        chatType: 0x04,
        color: 0x04,
        senderName: '',
        message: `${recipientDisplay} is away (${awayMessage}).`,
      })
    }
    return {
      outcome: 'delivered_lobby',
      lobbyDispatches,
      senderFeedback,
    }
  }

  private whisperSyncInternal(
    senderKey: string,
    sender: InternalChatUser,
    toTarget: string,
    rawText: string,
    targetTooLong: boolean,
  ): readonly ChatDispatch[] {
    const cleanTargetFull = sanitizeNormalizedWhisperText(toTarget)
    const cleanBodyFull = sanitizeNormalizedWhisperText(rawText)
    const text = truncateWellFormedUtf16(cleanBodyFull, this.maxMessageLength).trimEnd()
    const isAccountStrict = cleanTargetFull.startsWith('*')
    const stripped = isAccountStrict ? cleanTargetFull.slice(1) : cleanTargetFull
    if (
      cleanTargetFull.length === 0 ||
      ANY_WHITESPACE_RE.test(cleanTargetFull) ||
      canonicalRealmKey(stripped).length === 0 ||
      text.length === 0
    ) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'Usage: /w <user> <message>'),
        },
      ]
    }
    const safeTarget = truncateWellFormedUtf16(cleanTargetFull, MAX_TARGET_TOKEN_LEN).trimEnd()
    if (targetTooLong || cleanTargetFull.length > MAX_TARGET_TOKEN_LEN) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (${safeTarget}) is not logged on.`),
        },
      ]
    }
    const recipient = this.findLobbyWhisperTarget(cleanTargetFull)
    if (recipient === undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (${safeTarget}) is not logged on.`),
        },
      ]
    }
    const recipientKey = canonicalRealmKey(recipient.accountName)
    return this.deliverLobbyToLobby(senderKey, sender, recipientKey, recipient, text)
  }

  private handleWhisperParsedSync(
    senderKey: string,
    sender: InternalChatUser,
    parsed: InGameWhisperParseResult,
  ): readonly ChatDispatch[] {
    if (parsed.kind === 'usage_error') {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', parsed.message),
        },
      ]
    }
    if (parsed.kind === 'reply') {
      return this.reply(sender.accountName, parsed.text)
    }
    return this.whisperSyncInternal(
      senderKey,
      sender,
      parsed.target,
      parsed.text,
      parsed.targetTooLong === true,
    )
  }

  /** Sends a private whisper between connected lobby users (supports `*account` and charName). */
  whisper(fromAccount: string, toTarget: string, rawText: string): readonly ChatDispatch[] {
    const senderKey = canonicalRealmKey(fromAccount)
    const sender = this.users.get(senderKey)
    if (sender === undefined) return []
    return this.whisperSyncInternal(senderKey, sender, toTarget, rawText, false)
  }

  /** Synchronously replies (`/r` / `/reply`) to the last user who whispered `fromAccount`. */
  reply(fromAccount: string, rawText: string): readonly ChatDispatch[] {
    const senderKey = canonicalRealmKey(fromAccount)
    const sender = this.users.get(senderKey)
    if (sender === undefined) return []
    const cleanBodyFull = sanitizeNormalizedWhisperText(rawText)
    const text = truncateWellFormedUtf16(cleanBodyFull, this.maxMessageLength).trimEnd()
    if (text.length === 0) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'Usage: /r <message>'),
        },
      ]
    }
    const last = this.getLastWhisperSender(sender.accountName)
    if (last === undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'No one has whispered you yet.'),
        },
      ]
    }
    const safeAcct =
      this.sanitizeText(last.accountName, MAX_TARGET_TOKEN_LEN) || last.accountName
    const recipient = this.users.get(canonicalRealmKey(last.accountName))
    if (recipient === undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (*${safeAcct}) is not logged on.`),
        },
      ]
    }
    const recipientKey = canonicalRealmKey(recipient.accountName)
    return this.deliverLobbyToLobby(senderKey, sender, recipientKey, recipient, text)
  }

  private async executeLobbyWhisperAsync(
    senderKey: string,
    sender: InternalChatUser,
    resolved: ResolvedWhisperTarget | null,
    offlineDisplayTarget: string,
    text: string,
  ): Promise<readonly ChatDispatch[]> {
    if (resolved === null) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (${offlineDisplayTarget}) is not logged on.`),
        },
      ]
    }

    // 1. Squelch check (BEFORE DND & away — zero oracle).
    const squelched = await this.checkSquelchedAsync(
      resolved.accountName,
      resolved.accountKey,
      sender.accountName,
      senderKey,
    )
    // Unconditional post-await stale sender session guard (`await` always yields a microtask).
    if (this.users.get(senderKey) !== sender) {
      return []
    }
    if (squelched) {
      return [this.makeLobbyEchoDispatch(sender, resolved.accountKey, resolved.displayName, text)]
    }

    // Unconditional post-await live squelch re-check (e.g. target connected or squelched mid-await).
    const liveRecipAfterSq = this.users.get(resolved.accountKey)
    if (liveRecipAfterSq !== undefined && liveRecipAfterSq.squelchedKeys.has(senderKey)) {
      return [
        this.makeLobbyEchoDispatch(
          sender,
          resolved.accountKey,
          this.getDisplayName(liveRecipAfterSq),
          text,
        ),
      ]
    }

    // 2. Live DND check (preserved across /ws/chat disconnect while in-game).
    const dndMessage = this.getUserDndMessage(resolved.accountName)
    if (dndMessage !== undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent(
            'info',
            resolved.displayName,
            `${resolved.displayName} is unavailable (${dndMessage}).`,
          ),
        },
      ]
    }

    // 3. Deliver to in-game OR lobby.
    if (resolved.delivery === 'ingame') {
      const livePresence = this.recheckLiveInGamePresence(resolved)
      const stillInGame = livePresence.inGame
      const effectiveRecipientCharName = livePresence.charName
      const effectiveRecipientDisplay = livePresence.displayName

      if (stillInGame && this.inGameWhisperDeliver !== undefined) {
        const senderId = this.resolveLobbySenderIdentity(senderKey, sender)
        let delivered = false
        try {
          delivered = await this.inGameWhisperDeliver({
            recipientAccount: resolved.accountName,
            ...(effectiveRecipientCharName !== undefined
              ? { recipientCharName: effectiveRecipientCharName }
              : {}),
            strictAccount: resolved.strictAccount,
            senderAccount: sender.accountName,
            senderDisplayName: senderId.displayName,
            message: text,
          })
        } catch {
          delivered = false
        }

        // Post-await stale sender session guard.
        if (this.users.get(senderKey) !== sender) {
          if (delivered && resolved.accountKey !== senderKey) {
            this.recordLastWhisperSender(
              resolved.accountName,
              sender.accountName,
              senderId.charName,
            )
          }
          return []
        }

        if (delivered) {
          if (resolved.accountKey !== senderKey) {
            this.recordLastWhisperSender(
              resolved.accountName,
              sender.accountName,
              senderId.charName,
            )
          }
          const dispatches: ChatDispatch[] = [
            this.makeLobbyEchoDispatch(
              sender,
              resolved.accountKey,
              effectiveRecipientDisplay,
              text,
            ),
          ]
          const awayMessage = this.getUserAwayMessage(resolved.accountName)
          if (awayMessage !== undefined) {
            dispatches.push({
              targetAccount: sender.accountName,
              event: makeEvent(
                'info',
                effectiveRecipientDisplay,
                `${effectiveRecipientDisplay} is away (${awayMessage}).`,
              ),
            })
          }
          return dispatches
        }
      }

      // All 4 explicit mid-flight fallback sub-outcomes when in-game delivery did not succeed.
      const lobbyRecipient = this.users.get(resolved.accountKey)
      if (lobbyRecipient === undefined) {
        // Sub-outcome 4: target truly offline.
        return [
          {
            targetAccount: sender.accountName,
            event: makeEvent('error', '', `That user (${offlineDisplayTarget}) is not logged on.`),
          },
        ]
      }
      const fallbackDisplay = this.getDisplayName(lobbyRecipient)
      // Sub-outcome 1: squelched in lobby.
      if (lobbyRecipient.squelchedKeys.has(senderKey)) {
        return [this.makeLobbyEchoDispatch(sender, resolved.accountKey, fallbackDisplay, text)]
      }
      // Sub-outcome 2: DND in lobby.
      const fallbackDnd = this.getUserDndMessage(lobbyRecipient.accountName)
      if (fallbackDnd !== undefined) {
        return [
          {
            targetAccount: sender.accountName,
            event: makeEvent(
              'info',
              fallbackDisplay,
              `${fallbackDisplay} is unavailable (${fallbackDnd}).`,
            ),
          },
        ]
      }
      // Sub-outcome 3: deliverable in lobby.
      const senderId = this.resolveLobbySenderIdentity(senderKey, sender)
      return this.deliverLobbyToLobby(
        senderKey,
        sender,
        resolved.accountKey,
        lobbyRecipient,
        text,
        senderId,
      )
    }

    // Lobby delivery branch.
    const lobbyRecipient = this.users.get(resolved.accountKey)
    if (lobbyRecipient === undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (${offlineDisplayTarget}) is not logged on.`),
        },
      ]
    }
    const senderId = this.resolveLobbySenderIdentity(senderKey, sender)
    return this.deliverLobbyToLobby(
      senderKey,
      sender,
      resolved.accountKey,
      lobbyRecipient,
      text,
      senderId,
    )
  }

  private async whisperAsyncInternal(
    senderKey: string,
    sender: InternalChatUser,
    toTarget: string,
    rawText: string,
    targetTooLong: boolean,
  ): Promise<readonly ChatDispatch[]> {
    const cleanTargetFull = sanitizeNormalizedWhisperText(toTarget)
    const cleanBodyFull = sanitizeNormalizedWhisperText(rawText)
    const text = truncateWellFormedUtf16(cleanBodyFull, this.maxMessageLength).trimEnd()
    const isAccountStrict = cleanTargetFull.startsWith('*')
    const stripped = isAccountStrict ? cleanTargetFull.slice(1) : cleanTargetFull
    if (
      cleanTargetFull.length === 0 ||
      ANY_WHITESPACE_RE.test(cleanTargetFull) ||
      canonicalRealmKey(stripped).length === 0 ||
      text.length === 0
    ) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'Usage: /w <user> <message>'),
        },
      ]
    }
    const safeTarget = truncateWellFormedUtf16(cleanTargetFull, MAX_TARGET_TOKEN_LEN).trimEnd()
    if (targetTooLong || cleanTargetFull.length > MAX_TARGET_TOKEN_LEN) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', `That user (${safeTarget}) is not logged on.`),
        },
      ]
    }
    const resolved = this.resolveWhisperTarget(cleanTargetFull)
    return this.executeLobbyWhisperAsync(senderKey, sender, resolved, safeTarget, text)
  }

  /**
   * Asynchronously routes a lobby-originated whisper to either an active in-game target (via
   * `inGameWhisperDeliver`) or a lobby target, with zero-duplicate delivery, persistent squelch,
   * live post-await TOCTOU guards, and 4-branch mid-flight fallback.
   */
  async whisperAsync(
    fromAccount: string,
    toTarget: string,
    rawText: string,
  ): Promise<readonly ChatDispatch[]> {
    const senderKey = canonicalRealmKey(fromAccount)
    const sender = this.users.get(senderKey)
    if (sender === undefined) return []
    return this.whisperAsyncInternal(senderKey, sender, toTarget, rawText, false)
  }

  /**
   * Asynchronously replies (`/r` / `/reply`) from a lobby sender to their last whisper sender
   * (supporting in-game and lobby targets, multi-character accounts, and all mid-flight fallbacks).
   */
  async replyAsync(fromAccount: string, rawText: string): Promise<readonly ChatDispatch[]> {
    const senderKey = canonicalRealmKey(fromAccount)
    const sender = this.users.get(senderKey)
    if (sender === undefined) return []
    const cleanBodyFull = sanitizeNormalizedWhisperText(rawText)
    const text = truncateWellFormedUtf16(cleanBodyFull, this.maxMessageLength).trimEnd()
    if (text.length === 0) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'Usage: /r <message>'),
        },
      ]
    }
    const last = this.getLastWhisperSender(sender.accountName)
    if (last === undefined) {
      return [
        {
          targetAccount: sender.accountName,
          event: makeEvent('error', '', 'No one has whispered you yet.'),
        },
      ]
    }
    const safeAcct =
      this.sanitizeText(last.accountName, MAX_TARGET_TOKEN_LEN) || last.accountName
    const resolved = this.resolveReplyTarget(last)
    return this.executeLobbyWhisperAsync(senderKey, sender, resolved, `*${safeAcct}`, text)
  }

  /**
   * Asynchronously routes an in-game `C2S 0x15` whisper or `/r` reply across rooms and lobby,
   * enforcing bidirectional zero-oracle squelch, `/dnd`, `/away`, `/r` continuity, post-await
   * live re-checks, and 4-branch mid-flight fallback.
   */
  async routeInGameWhisperAsync(
    req: InGameWhisperRouteRequest,
  ): Promise<InGameWhisperRouteResult> {
    const senderKey = canonicalRealmKey(req.senderAccount)
    const cleanSenderChar = this.sanitizeText(req.senderCharName, MAX_TARGET_TOKEN_LEN)
    const cleanSenderAcct =
      this.sanitizeText(req.senderAccount, MAX_TARGET_TOKEN_LEN) || req.senderAccount
    const senderDisplayName = cleanSenderChar.length > 0 ? cleanSenderChar : cleanSenderAcct
    const senderCharForReply = cleanSenderChar.length > 0 ? cleanSenderChar : undefined

    const cleanBodyFull = sanitizeNormalizedWhisperText(req.rawText)
    const text = truncateWellFormedUtf16(cleanBodyFull, this.maxMessageLength).trimEnd()

    let resolved: ResolvedWhisperTarget | null
    let offlineDisplayTarget: string

    if (req.isReply === true) {
      if (text.length === 0) {
        return {
          outcome: 'usage_error',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x04,
              color: 0x01,
              senderName: '',
              message: 'Usage: /r <message>',
            },
          ],
        }
      }
      const last = this.getLastWhisperSender(req.senderAccount)
      if (last === undefined) {
        return {
          outcome: 'no_reply_target',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x04,
              color: 0x01,
              senderName: '',
              message: 'No one has whispered you yet.',
            },
          ],
        }
      }
      const safeLastAcct =
        this.sanitizeText(last.accountName, MAX_TARGET_TOKEN_LEN) || last.accountName
      offlineDisplayTarget = `*${safeLastAcct}`
      resolved = this.resolveReplyTarget(last)
    } else {
      const cleanTargetFull = sanitizeNormalizedWhisperText(req.target ?? '')
      const isAccountStrict = cleanTargetFull.startsWith('*')
      const stripped = isAccountStrict ? cleanTargetFull.slice(1) : cleanTargetFull
      if (
        cleanTargetFull.length === 0 ||
        ANY_WHITESPACE_RE.test(cleanTargetFull) ||
        canonicalRealmKey(stripped).length === 0 ||
        text.length === 0
      ) {
        return {
          outcome: 'usage_error',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x04,
              color: 0x01,
              senderName: '',
              message: 'Usage: /w <user> <message>',
            },
          ],
        }
      }
      const safeTarget = truncateWellFormedUtf16(cleanTargetFull, MAX_TARGET_TOKEN_LEN).trimEnd()
      if (req.targetTooLong === true || cleanTargetFull.length > MAX_TARGET_TOKEN_LEN) {
        return {
          outcome: 'offline',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x04,
              color: 0x01,
              senderName: '',
              message: `That user (${safeTarget}) is not logged on.`,
            },
          ],
        }
      }
      offlineDisplayTarget = safeTarget
      resolved = this.resolveWhisperTarget(cleanTargetFull)
    }

    if (resolved === null) {
      return {
        outcome: 'offline',
        lobbyDispatches: [],
        senderFeedback: [
          {
            chatType: 0x04,
            color: 0x01,
            senderName: '',
            message: `That user (${offlineDisplayTarget}) is not logged on.`,
          },
        ],
      }
    }

    // 1. Squelch check (BEFORE DND & away — zero oracle).
    const squelched = await this.checkSquelchedAsync(
      resolved.accountName,
      resolved.accountKey,
      req.senderAccount,
      senderKey,
    )
    if (squelched) {
      return {
        outcome: 'squelched',
        lobbyDispatches: [],
        senderFeedback: [
          {
            chatType: 0x06,
            color: 0x02,
            senderName: resolved.displayName,
            message: text,
          },
        ],
      }
    }

    // Unconditional post-await live squelch re-check (`await` always yields a microtask).
    const liveRecipAfterSq = this.users.get(resolved.accountKey)
    if (liveRecipAfterSq !== undefined && liveRecipAfterSq.squelchedKeys.has(senderKey)) {
      return {
        outcome: 'squelched',
        lobbyDispatches: [],
        senderFeedback: [
          {
            chatType: 0x06,
            color: 0x02,
            senderName: this.getDisplayName(liveRecipAfterSq),
            message: text,
          },
        ],
      }
    }

    // 2. Live DND check.
    const dndMessage = this.getUserDndMessage(resolved.accountName)
    if (dndMessage !== undefined) {
      return {
        outcome: 'dnd',
        lobbyDispatches: [],
        senderFeedback: [
          {
            chatType: 0x04,
            color: 0x04,
            senderName: '',
            message: `${resolved.displayName} is unavailable (${dndMessage}).`,
          },
        ],
      }
    }

    // 3. Deliver to in-game OR lobby.
    if (resolved.delivery === 'ingame') {
      const livePresence = this.recheckLiveInGamePresence(resolved)
      const stillInGame = livePresence.inGame
      const effectiveRecipientCharName = livePresence.charName
      const effectiveRecipientDisplay = livePresence.displayName

      if (stillInGame && this.inGameWhisperDeliver !== undefined) {
        let delivered = false
        try {
          delivered = await this.inGameWhisperDeliver({
            recipientAccount: resolved.accountName,
            ...(effectiveRecipientCharName !== undefined
              ? { recipientCharName: effectiveRecipientCharName }
              : {}),
            strictAccount: resolved.strictAccount,
            senderAccount: req.senderAccount,
            senderDisplayName,
            message: text,
          })
        } catch {
          delivered = false
        }

        if (delivered) {
          if (resolved.accountKey !== senderKey) {
            this.recordLastWhisperSender(
              resolved.accountName,
              req.senderAccount,
              senderCharForReply,
            )
          }
          const senderFeedback: InGameSenderFeedback[] = [
            {
              chatType: 0x06,
              color: 0x02,
              senderName: effectiveRecipientDisplay,
              message: text,
            },
          ]
          const awayMessage = this.getUserAwayMessage(resolved.accountName)
          if (awayMessage !== undefined) {
            senderFeedback.push({
              chatType: 0x04,
              color: 0x04,
              senderName: '',
              message: `${effectiveRecipientDisplay} is away (${awayMessage}).`,
            })
          }
          return {
            outcome: 'delivered_ingame',
            lobbyDispatches: [],
            senderFeedback,
          }
        }
      }

      // All 4 explicit mid-flight fallback sub-outcomes when in-game delivery did not succeed.
      const lobbyRecipient = this.users.get(resolved.accountKey)
      if (lobbyRecipient === undefined) {
        // Sub-outcome 4: target truly offline.
        return {
          outcome: 'offline',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x04,
              color: 0x01,
              senderName: '',
              message: `That user (${offlineDisplayTarget}) is not logged on.`,
            },
          ],
        }
      }
      const fallbackDisplay = this.getDisplayName(lobbyRecipient)
      // Sub-outcome 1: squelched in lobby.
      if (lobbyRecipient.squelchedKeys.has(senderKey)) {
        return {
          outcome: 'squelched',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x06,
              color: 0x02,
              senderName: fallbackDisplay,
              message: text,
            },
          ],
        }
      }
      // Sub-outcome 2: DND in lobby.
      const fallbackDnd = this.getUserDndMessage(lobbyRecipient.accountName)
      if (fallbackDnd !== undefined) {
        return {
          outcome: 'dnd',
          lobbyDispatches: [],
          senderFeedback: [
            {
              chatType: 0x04,
              color: 0x04,
              senderName: '',
              message: `${fallbackDisplay} is unavailable (${fallbackDnd}).`,
            },
          ],
        }
      }
      // Sub-outcome 3: deliverable in lobby.
      return this.deliverInGameToLobby(
        req.senderAccount,
        senderKey,
        senderDisplayName,
        senderCharForReply,
        resolved.accountKey,
        lobbyRecipient,
        text,
      )
    }

    // Lobby delivery branch.
    const lobbyRecipient = this.users.get(resolved.accountKey)
    if (lobbyRecipient === undefined) {
      return {
        outcome: 'offline',
        lobbyDispatches: [],
        senderFeedback: [
          {
            chatType: 0x04,
            color: 0x01,
            senderName: '',
            message: `That user (${offlineDisplayTarget}) is not logged on.`,
          },
        ],
      }
    }
    return this.deliverInGameToLobby(
      req.senderAccount,
      senderKey,
      senderDisplayName,
      senderCharForReply,
      resolved.accountKey,
      lobbyRecipient,
      text,
    )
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

  // ─── Query Command Handlers ───────────────────────────────────────────────

  private handleWhoisCommand(
    user: InternalChatUser,
    cmd: string,
    rest: string,
  ): readonly ChatDispatch[] {
    const { token } = this.extractFirstToken(rest)
    if (token.length === 0) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const queryKey = canonicalRealmKey(stripped)
    if (queryKey.length === 0) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }
    const safeTarget = this.sanitizeText(token, MAX_TARGET_TOKEN_LEN)
    const query: ChatUserLookupQuery = {
      rawTarget: safeTarget,
      queryKey,
      isAccountStrict,
    }

    let gamePresence: ChatGamePresence | null = this.presenceLookup?.(query) ?? null
    let chatUser: InternalChatUser | undefined
    if (gamePresence !== null) {
      // Unconditionally resolve lobby user strictly by `gamePresence.accountName` so a colliding
      // account name in lobby chat can never leak its away/DND message onto this player.
      chatUser = this.findUser(`*${gamePresence.accountName}`)
    } else {
      chatUser = this.findUser(token)
      if (chatUser !== undefined && this.presenceLookup !== undefined) {
        gamePresence = this.presenceLookup({
          rawTarget: `*${chatUser.accountName}`,
          queryKey: canonicalRealmKey(chatUser.accountName),
          isAccountStrict: true,
        })
      }
    }

    if (gamePresence === null && chatUser === undefined) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `That user (${safeTarget}) is not logged on.`),
        },
      ]
    }

    const rawChar =
      gamePresence?.charName !== undefined && gamePresence.charName.length > 0
        ? gamePresence.charName
        : chatUser?.charName
    const activeCharName =
      rawChar !== undefined ? this.sanitizeText(rawChar, MAX_TARGET_TOKEN_LEN) : ''
    const rawAccount = gamePresence?.accountName ?? chatUser!.accountName
    const accountDisplay = this.sanitizeText(rawAccount, MAX_TARGET_TOKEN_LEN) || rawAccount
    const identity =
      activeCharName.length > 0 ? `${activeCharName} (*${accountDisplay})` : accountDisplay

    const tags: string[] = []
    const dndMessage = this.getUserDndMessage(rawAccount)
    if (dndMessage !== undefined) {
      tags.push(`DND: ${dndMessage}`)
    }
    const awayMessage = this.getUserAwayMessage(rawAccount)
    if (awayMessage !== undefined) {
      tags.push(`away: ${awayMessage}`)
    }
    const statusSuffix = tags.length > 0 ? ` (${tags.join('; ')})` : ''

    if (gamePresence !== null) {
      const productLabel =
        gamePresence.expansion === false ? 'Diablo II' : 'Diablo II Lord of Destruction'
      if (gamePresence.hasPassword) {
        // Privacy rule: strictly ignore `gameName` for passworded/private games.
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent(
              'info',
              '',
              `${identity} is using ${productLabel}, in a private game${statusSuffix}.`,
            ),
          },
        ]
      }
      const gameName = this.sanitizeText(gamePresence.gameName ?? '', MAX_TARGET_TOKEN_LEN)
      const locationPhrase = gameName.length > 0 ? `in game ${gameName}` : 'in a game'
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent(
            'info',
            '',
            `${identity} is using ${productLabel}, ${locationPhrase}${statusSuffix}.`,
          ),
        },
      ]
    }

    const chDisplay = this.channels.get(chatUser!.channelKey)?.displayName ?? this.defaultChannel
    return [
      {
        targetAccount: user.accountName,
        event: makeEvent('info', '', `${identity} is in channel ${chDisplay}${statusSuffix}.`),
      },
    ]
  }

  private handleTimeCommand(user: InternalChatUser): readonly ChatDispatch[] {
    if (this.clock === undefined) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Server time is unavailable (clock not configured).'),
        },
      ]
    }
    const nowMs = this.clock.nowMs()
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Server time is unavailable.'),
        },
      ]
    }
    const d = new Date(nowMs)
    if (!Number.isFinite(d.getTime())) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Server time is unavailable.'),
        },
      ]
    }
    const yyyy = String(d.getUTCFullYear()).padStart(4, '0')
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(d.getUTCDate()).padStart(2, '0')
    const hh = String(d.getUTCHours()).padStart(2, '0')
    const min = String(d.getUTCMinutes()).padStart(2, '0')
    const ss = String(d.getUTCSeconds()).padStart(2, '0')
    return [
      {
        targetAccount: user.accountName,
        event: makeEvent('info', '', `Server time: ${yyyy}-${mm}-${dd} ${hh}:${min}:${ss} UTC`),
      },
    ]
  }

  private buildStatsQuery(
    user: InternalChatUser,
    rest: string,
  ):
    | { readonly query: ChatStatsLookupQuery; readonly safeTarget: string }
    | { readonly error: string } {
    const { token } = this.extractFirstToken(rest)
    const hasOwnChar = user.charName !== undefined && user.charName.length > 0
    if (token.length === 0) {
      const rawTarget = hasOwnChar ? user.charName! : `*${user.accountName}`
      const queryKey = canonicalRealmKey(hasOwnChar ? user.charName! : user.accountName)
      return {
        query: {
          rawTarget,
          queryKey,
          isAccountStrict: !hasOwnChar,
          isSelf: true,
          requesterAccount: user.accountName,
          ...(hasOwnChar ? { requesterCharName: user.charName } : {}),
        },
        safeTarget: rawTarget,
      }
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const queryKey = canonicalRealmKey(stripped)
    if (queryKey.length === 0) {
      return { error: 'Usage: /stats [user]' }
    }
    const safeTarget = this.sanitizeText(token, MAX_TARGET_TOKEN_LEN)
    return {
      query: {
        rawTarget: safeTarget,
        queryKey,
        isAccountStrict,
        isSelf: false,
        requesterAccount: user.accountName,
        ...(hasOwnChar ? { requesterCharName: user.charName } : {}),
      },
      safeTarget,
    }
  }

  private formatStatsDispatches(
    user: InternalChatUser,
    safeTarget: string,
    result: ChatCharacterStatsInfo | null,
  ): readonly ChatDispatch[] {
    if (result === null) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `No stats found for ${safeTarget}.`),
        },
      ]
    }
    const cleanAccount =
      this.sanitizeText(result.accountName, MAX_TARGET_TOKEN_LEN) || result.accountName
    if (
      result.charName !== undefined &&
      result.charName.length > 0 &&
      result.charClass !== undefined &&
      result.level !== undefined
    ) {
      const cleanCharName =
        this.sanitizeText(result.charName, MAX_TARGET_TOKEN_LEN) || result.charName
      const className = CHAR_CLASS_NAMES[result.charClass] ?? 'Unknown'
      const tags: string[] = [
        result.expansion === false ? 'Classic' : 'Expansion',
        result.hardcore ? (result.dead ? 'Hardcore (Dead)' : 'Hardcore') : 'Softcore',
        result.ladder ? 'Ladder' : 'Non-Ladder',
      ]
      const extras: string[] = []
      if (result.title !== undefined) {
        const cleanTitle = this.sanitizeText(result.title, MAX_TARGET_TOKEN_LEN)
        if (cleanTitle.length > 0) extras.push(cleanTitle)
      }
      if (
        result.ladderRank !== undefined &&
        Number.isInteger(result.ladderRank) &&
        result.ladderRank > 0
      ) {
        extras.push(`Rank #${result.ladderRank}`)
      }
      const extrasSuffix = extras.length > 0 ? ` (${extras.join(', ')})` : ''
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent(
            'info',
            '',
            `Stats for ${cleanCharName} (*${cleanAccount}): Level ${result.level} ${className} [${tags.join(', ')}]${extrasSuffix}.`,
          ),
        },
      ]
    }
    const count = result.characterCount ?? 0
    return [
      {
        targetAccount: user.accountName,
        event: makeEvent('info', '', `Stats for *${cleanAccount}: ${count} characters.`),
      },
    ]
  }

  private handleStatsCommandSync(
    user: InternalChatUser,
    rest: string,
  ): readonly ChatDispatch[] {
    const built = this.buildStatsQuery(user, rest)
    if ('error' in built) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', built.error),
        },
      ]
    }
    if (this.statsLookup === undefined) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Character stats lookup is unavailable.'),
        },
      ]
    }
    try {
      const info = this.statsLookup(built.query)
      return this.formatStatsDispatches(user, built.safeTarget, info)
    } catch {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Unable to retrieve character stats right now.'),
        },
      ]
    }
  }

  private async handleStatsCommandAsync(
    userKey: string,
    user: InternalChatUser,
    rest: string,
  ): Promise<readonly ChatDispatch[]> {
    const built = this.buildStatsQuery(user, rest)
    if ('error' in built) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', built.error),
        },
      ]
    }
    if (this.statsLookupAsync === undefined) {
      return this.handleStatsCommandSync(user, rest)
    }
    try {
      const info = await this.statsLookupAsync(built.query)
      // Drop stale dispatches if user disconnected or reconnected as a new session mid-await.
      if (this.users.get(userKey) !== user) return []
      return this.formatStatsDispatches(user, built.safeTarget, info)
    } catch {
      if (this.users.get(userKey) !== user) return []
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Unable to retrieve character stats right now.'),
        },
      ]
    }
  }

  // ─── Channel Moderation Handlers ──────────────────────────────────────────

  private validateModerationCall(
    callerKey: string,
    caller: InternalChatUser,
    rest: string,
    usageText: string,
  ):
    | { readonly dispatches: readonly ChatDispatch[] }
    | {
        readonly ch: InternalChannel
        readonly token: string
        readonly tail: string
        readonly isAccountStrict: boolean
        readonly stripped: string
        readonly strippedKey: string
      } {
    const ch = this.channels.get(caller.channelKey)
    if (ch === undefined) return { dispatches: [] }
    if (ch.isSystem) {
      return {
        dispatches: [
          {
            targetAccount: caller.accountName,
            event: makeEvent(
              'error',
              '',
              `Channel moderation commands are not permitted in system channel ${ch.displayName}.`,
            ),
          },
        ],
      }
    }
    if (ch.opAccountKey !== callerKey) {
      return {
        dispatches: [
          {
            targetAccount: caller.accountName,
            event: makeEvent('error', '', 'You are not a channel operator.'),
          },
        ],
      }
    }
    const { token, tail } = this.extractFirstToken(rest)
    if (token.length === 0) {
      return {
        dispatches: [
          {
            targetAccount: caller.accountName,
            event: makeEvent('error', '', usageText),
          },
        ],
      }
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const strippedKey = canonicalRealmKey(stripped)
    if (strippedKey.length === 0 || strippedKey.length > MAX_TARGET_TOKEN_LEN) {
      return {
        dispatches: [
          {
            targetAccount: caller.accountName,
            event: makeEvent('error', '', usageText),
          },
        ],
      }
    }
    return { ch, token, tail, isAccountStrict, stripped, strippedKey }
  }

  private handleDesignateCommand(
    callerKey: string,
    caller: InternalChatUser,
    rest: string,
  ): readonly ChatDispatch[] {
    const validated = this.validateModerationCall(
      callerKey,
      caller,
      rest,
      'Usage: /designate <user>',
    )
    if ('dispatches' in validated) return validated.dispatches
    const { ch, token } = validated

    const found = this.findUserInChannel(ch, token)
    if (found === undefined) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `User ${token} is not in this channel.`),
        },
      ]
    }
    if (found.userKey === callerKey) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You cannot designate yourself as heir.'),
        },
      ]
    }

    ch.designatedHeirKey = found.userKey
    const callerDisplay = this.getDisplayName(caller)
    const targetDisplay = this.getDisplayName(found.user)
    return [
      {
        targetAccount: caller.accountName,
        event: makeEvent('info', '', `${targetDisplay} is your new designated heir.`),
      },
      {
        targetAccount: found.user.accountName,
        event: makeEvent('info', '', `${callerDisplay} has designated you as the channel heir.`),
      },
    ]
  }

  private handleOpCommand(
    callerKey: string,
    caller: InternalChatUser,
    rest: string,
  ): readonly ChatDispatch[] {
    const validated = this.validateModerationCall(callerKey, caller, rest, 'Usage: /op <user>')
    if ('dispatches' in validated) return validated.dispatches
    const { ch, token } = validated

    const found = this.findUserInChannel(ch, token)
    if (found === undefined) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `User ${token} is not in this channel.`),
        },
      ]
    }
    if (found.userKey === callerKey) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You are already the channel operator.'),
        },
      ]
    }

    ch.opAccountKey = found.userKey
    ch.designatedHeirKey = null

    const callerDisplay = this.getDisplayName(caller)
    const targetDisplay = this.getDisplayName(found.user)
    const noticeEvent = makeEvent(
      'info',
      '',
      `${callerDisplay} has given channel operator status to ${targetDisplay}.`,
    )

    const dispatches: ChatDispatch[] = []
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        const oldOpFlagsForMember = this.getEffectiveUserFlagsForViewer(
          callerKey,
          caller,
          member,
          ch,
        )
        dispatches.push({
          targetAccount: member.accountName,
          event: makeEvent('userFlags', callerDisplay, '', oldOpFlagsForMember, caller.ping),
        })
      }
    }
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        const newOpFlagsForMember = this.getEffectiveUserFlagsForViewer(
          found.userKey,
          found.user,
          member,
          ch,
        )
        dispatches.push({
          targetAccount: member.accountName,
          event: makeEvent('userFlags', targetDisplay, '', newOpFlagsForMember, found.user.ping),
        })
      }
    }
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event: noticeEvent })
      }
    }
    return dispatches
  }

  private handleKickCommand(
    callerKey: string,
    caller: InternalChatUser,
    rest: string,
  ): readonly ChatDispatch[] {
    const validated = this.validateModerationCall(
      callerKey,
      caller,
      rest,
      'Usage: /kick <user> [reason]',
    )
    if ('dispatches' in validated) return validated.dispatches
    const { ch, token, tail } = validated

    const found = this.findUserInChannel(ch, token)
    if (found === undefined) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `User ${token} is not in this channel.`),
        },
      ]
    }
    if (found.userKey === callerKey) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You cannot kick yourself.'),
        },
      ]
    }
    if (
      ch.opAccountKey === found.userKey ||
      (found.user.baseFlags & CHAT_USER_FLAGS.admin) !== 0
    ) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You cannot kick a channel operator or administrator.'),
        },
      ]
    }

    const reason = this.sanitizeText(tail, MAX_MOD_REASON_LEN)
    const reasonSuffix = reason.length > 0 ? ` (${reason})` : ''
    const callerDisplay = this.getDisplayName(caller)
    const targetDisplay = this.getDisplayName(found.user)

    const dispatches: ChatDispatch[] = []
    dispatches.push(...this.removeFromCurrentChannel(found.userKey, found.user))

    const channelNotice = makeEvent(
      'info',
      '',
      `${targetDisplay} was kicked out of the channel by ${callerDisplay}${reasonSuffix}.`,
    )
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event: channelNotice })
      }
    }

    dispatches.push(...this.addToChannel(found.userKey, found.user, this.kickFallbackChannel))
    dispatches.push({
      targetAccount: found.user.accountName,
      event: makeEvent(
        'info',
        '',
        `You were kicked out of channel ${ch.displayName} by ${callerDisplay}${reasonSuffix}.`,
      ),
    })
    return dispatches
  }

  private handleBanCommand(
    callerKey: string,
    caller: InternalChatUser,
    rest: string,
  ): readonly ChatDispatch[] {
    const validated = this.validateModerationCall(
      callerKey,
      caller,
      rest,
      'Usage: /ban <user> [reason]',
    )
    if ('dispatches' in validated) return validated.dispatches
    const { ch, token, tail, isAccountStrict, stripped, strippedKey } = validated

    let banKey = strippedKey
    let inChannelTarget: { readonly userKey: string; readonly user: InternalChatUser } | undefined
    let resolvedUser: InternalChatUser | undefined
    let resolvedAccountName: string | undefined
    let resolvedCharName: string | undefined

    if (isAccountStrict) {
      banKey = strippedKey
      if (ch.members.has(banKey)) {
        const m = this.users.get(banKey)
        if (m !== undefined) {
          inChannelTarget = { userKey: banKey, user: m }
          resolvedUser = m
          resolvedAccountName = m.accountName
          resolvedCharName = m.charName
        }
      } else {
        const globalUser = this.users.get(banKey)
        if (globalUser !== undefined) {
          resolvedUser = globalUser
          resolvedAccountName = globalUser.accountName
          resolvedCharName = globalUser.charName
        } else {
          const presence = this.presenceLookup?.({
            rawTarget: token,
            queryKey: banKey,
            isAccountStrict: true,
          })
          if (presence !== null && presence !== undefined) {
            resolvedAccountName = presence.accountName
            resolvedCharName = presence.charName
          }
        }
      }
    } else {
      // Strict 4-step precedence: (1) channel member -> (2) global chat user -> (3) in-game presence -> (4) offline account key.
      const chFound = this.findUserInChannel(ch, token)
      if (chFound !== undefined) {
        inChannelTarget = chFound
        resolvedUser = chFound.user
        banKey = chFound.userKey
        resolvedAccountName = chFound.user.accountName
        resolvedCharName = chFound.user.charName
      } else {
        const globalFound = this.findUser(token)
        if (globalFound !== undefined) {
          resolvedUser = globalFound
          banKey = canonicalRealmKey(globalFound.accountName)
          resolvedAccountName = globalFound.accountName
          resolvedCharName = globalFound.charName
        } else {
          const presence = this.presenceLookup?.({
            rawTarget: token,
            queryKey: strippedKey,
            isAccountStrict: false,
          })
          if (presence !== null && presence !== undefined) {
            const presenceAcctKey = canonicalRealmKey(presence.accountName)
            banKey = presenceAcctKey.length > 0 ? presenceAcctKey : strippedKey
            resolvedAccountName = presence.accountName
            resolvedCharName = presence.charName
            const existingUser = this.users.get(banKey)
            if (existingUser !== undefined) {
              resolvedUser = existingUser
              if (ch.members.has(banKey)) {
                inChannelTarget = { userKey: banKey, user: existingUser }
              }
            }
          } else {
            banKey = strippedKey
          }
        }
      }
    }

    // Post-resolution self / op / admin protection.
    if (banKey === callerKey) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You cannot ban yourself.'),
        },
      ]
    }
    if (
      ch.opAccountKey === banKey ||
      (resolvedUser !== undefined && (resolvedUser.baseFlags & CHAT_USER_FLAGS.admin) !== 0)
    ) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You cannot ban a channel operator or administrator.'),
        },
      ]
    }

    const cleanResolvedChar =
      resolvedCharName !== undefined
        ? this.sanitizeText(resolvedCharName, MAX_TARGET_TOKEN_LEN)
        : ''
    const hasDistinctChar =
      resolvedAccountName !== undefined &&
      cleanResolvedChar.length > 0 &&
      canonicalRealmKey(cleanResolvedChar) !== banKey
    const label =
      resolvedAccountName !== undefined
        ? hasDistinctChar
          ? `${cleanResolvedChar} (*${resolvedAccountName})`
          : resolvedAccountName
        : stripped

    const alreadyBanned = ch.bannedAccountKeys.has(banKey)
    if (!alreadyBanned && ch.bannedAccountKeys.size >= this.maxBansPerChannel) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent(
            'error',
            '',
            `Channel ban list is full (max ${this.maxBansPerChannel} entries). Use /unban to remove entries first.`,
          ),
        },
      ]
    }
    if (alreadyBanned && inChannelTarget === undefined) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('info', '', `${label} is already banned from channel ${ch.displayName}.`),
        },
      ]
    }

    ch.bannedAccountKeys.add(banKey)
    if (hasDistinctChar) {
      // Keep at most 1 alias per ban entry so `bannedCharAliases.size <= maxBansPerChannel`.
      this.deleteBanAliasesForAccount(ch, banKey)
      ch.bannedCharAliases.set(canonicalRealmKey(cleanResolvedChar), banKey)
    }

    const reason = this.sanitizeText(tail, MAX_MOD_REASON_LEN)
    const reasonSuffix = reason.length > 0 ? ` (${reason})` : ''
    const callerDisplay = this.getDisplayName(caller)
    const channelNotice = makeEvent(
      'info',
      '',
      `${label} was banned from the channel by ${callerDisplay}${reasonSuffix}.`,
    )

    if (inChannelTarget !== undefined) {
      const dispatches: ChatDispatch[] = []
      dispatches.push(...this.removeFromCurrentChannel(inChannelTarget.userKey, inChannelTarget.user))
      for (const memberKey of ch.members) {
        const member = this.users.get(memberKey)
        if (member !== undefined) {
          dispatches.push({ targetAccount: member.accountName, event: channelNotice })
        }
      }
      dispatches.push(
        ...this.addToChannel(inChannelTarget.userKey, inChannelTarget.user, this.kickFallbackChannel),
      )
      dispatches.push({
        targetAccount: inChannelTarget.user.accountName,
        event: makeEvent(
          'info',
          '',
          `You were banned from channel ${ch.displayName} by ${callerDisplay}${reasonSuffix}.`,
        ),
      })
      return dispatches
    }

    const dispatches: ChatDispatch[] = []
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event: channelNotice })
      }
    }
    return dispatches
  }

  private handleUnbanCommand(
    callerKey: string,
    caller: InternalChatUser,
    rest: string,
  ): readonly ChatDispatch[] {
    const validated = this.validateModerationCall(
      callerKey,
      caller,
      rest,
      'Usage: /unban <user>',
    )
    if ('dispatches' in validated) return validated.dispatches
    const { ch, token, isAccountStrict, stripped, strippedKey } = validated

    let banKey: string | undefined
    let resolvedAccountName: string | undefined
    let resolvedCharName: string | undefined

    if (isAccountStrict) {
      banKey = strippedKey
      const existingUser = this.users.get(banKey)
      if (existingUser !== undefined) {
        resolvedAccountName = existingUser.accountName
        resolvedCharName = existingUser.charName
      }
    } else {
      // (1) Direct canonical account key in ban list
      if (ch.bannedAccountKeys.has(strippedKey)) {
        banKey = strippedKey
        const existingUser = this.users.get(banKey)
        if (existingUser !== undefined) {
          resolvedAccountName = existingUser.accountName
          resolvedCharName = existingUser.charName
        }
      }
      // (2) Recorded character-name alias (survives disconnect & character switches)
      if (banKey === undefined) {
        const aliased = ch.bannedCharAliases.get(strippedKey)
        if (aliased !== undefined) {
          banKey = aliased
          const existingUser = this.users.get(banKey)
          if (existingUser !== undefined) {
            resolvedAccountName = existingUser.accountName
            resolvedCharName = existingUser.charName
          }
        }
      }
      // (3) Global connected user lookup
      if (banKey === undefined) {
        const globalUser = this.findUser(token)
        if (globalUser !== undefined) {
          banKey = canonicalRealmKey(globalUser.accountName)
          resolvedAccountName = globalUser.accountName
          resolvedCharName = globalUser.charName
        }
      }
      // (4) In-game presence lookup
      if (banKey === undefined) {
        const presence = this.presenceLookup?.({
          rawTarget: token,
          queryKey: strippedKey,
          isAccountStrict: false,
        })
        if (presence !== null && presence !== undefined) {
          banKey = canonicalRealmKey(presence.accountName)
          resolvedAccountName = presence.accountName
          resolvedCharName = presence.charName
        }
      }
    }

    if (banKey === undefined || !ch.bannedAccountKeys.has(banKey)) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `User ${token} is not banned from channel ${ch.displayName}.`),
        },
      ]
    }

    ch.bannedAccountKeys.delete(banKey)
    this.deleteBanAliasesForAccount(ch, banKey)

    const cleanResolvedChar =
      resolvedCharName !== undefined
        ? this.sanitizeText(resolvedCharName, MAX_TARGET_TOKEN_LEN)
        : ''
    let label: string
    if (
      resolvedAccountName !== undefined &&
      cleanResolvedChar.length > 0 &&
      canonicalRealmKey(cleanResolvedChar) !== banKey
    ) {
      label = `${cleanResolvedChar} (*${resolvedAccountName})`
    } else if (resolvedAccountName !== undefined) {
      label = resolvedAccountName
    } else {
      label = stripped
    }

    const callerDisplay = this.getDisplayName(caller)
    const noticeEvent = makeEvent(
      'info',
      '',
      `${label} has been unbanned from the channel by ${callerDisplay}.`,
    )
    const dispatches: ChatDispatch[] = []
    for (const memberKey of ch.members) {
      const member = this.users.get(memberKey)
      if (member !== undefined) {
        dispatches.push({ targetAccount: member.accountName, event: noticeEvent })
      }
    }
    return dispatches
  }

  // ─── Social Command Handlers (Friends & Squelch/Ignore) ──────────────────

  private resolveLiveTargetAccount(
    caller: InternalChatUser,
    token: string,
    isAccountStrict: boolean,
    strippedKey: string,
  ): string | undefined {
    const ch = this.channels.get(caller.channelKey)
    if (isAccountStrict) {
      if (ch !== undefined && ch.members.has(strippedKey)) {
        const m = this.users.get(strippedKey)
        if (m !== undefined) return m.accountName
      }
      const globalUser = this.users.get(strippedKey)
      if (globalUser !== undefined) return globalUser.accountName
      const presence = this.presenceLookup?.({
        rawTarget: token,
        queryKey: strippedKey,
        isAccountStrict: true,
      })
      return presence?.accountName
    }
    // 4-step non-`*` precedence matching /ban:
    // (1) current channel member -> (2) global chat user -> (3) in-game presenceLookup -> (4) SocialService storage.
    if (ch !== undefined) {
      const chFound = this.findUserInChannel(ch, token)
      if (chFound !== undefined) return chFound.user.accountName
    }
    const globalFound = this.findUser(token)
    if (globalFound !== undefined) return globalFound.accountName
    const presence = this.presenceLookup?.({
      rawTarget: token,
      queryKey: strippedKey,
      isAccountStrict: false,
    })
    return presence?.accountName
  }

  private handleSquelchCommandSync(
    callerKey: string,
    caller: InternalChatUser,
    cmd: string,
    rest: string,
  ): readonly ChatDispatch[] {
    const { token } = this.extractFirstToken(rest)
    if (token.length === 0) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const strippedKey = canonicalRealmKey(stripped)
    if (strippedKey.length === 0 || strippedKey.length > MAX_TARGET_TOKEN_LEN) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }

    const resolvedAccount = this.resolveLiveTargetAccount(
      caller,
      token,
      isAccountStrict,
      strippedKey,
    )
    if (resolvedAccount === undefined) {
      const safeTarget = this.sanitizeText(token, MAX_TARGET_TOKEN_LEN)
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `That user (${safeTarget}) is not logged on.`),
        },
      ]
    }

    const targetKey = canonicalRealmKey(resolvedAccount)
    if (targetKey === callerKey) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', 'You cannot squelch yourself.'),
        },
      ]
    }
    if (caller.squelchedKeys.has(targetKey)) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('info', '', `${resolvedAccount} is already squelched.`),
        },
      ]
    }
    if (caller.squelchedKeys.size >= this.maxSquelched) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `Your squelch list is full (max ${this.maxSquelched}).`),
        },
      ]
    }

    const flagDispatches = this.addUserSquelch(caller.accountName, resolvedAccount)
    return [
      ...flagDispatches,
      {
        targetAccount: caller.accountName,
        event: makeEvent('info', '', `${resolvedAccount} has been squelched.`),
      },
    ]
  }

  private handleUnsquelchCommandSync(
    caller: InternalChatUser,
    cmd: string,
    rest: string,
  ): readonly ChatDispatch[] {
    const { token } = this.extractFirstToken(rest)
    if (token.length === 0) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const strippedKey = canonicalRealmKey(stripped)
    if (strippedKey.length === 0 || strippedKey.length > MAX_TARGET_TOKEN_LEN) {
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }

    let targetKey: string | undefined
    let displayTarget: string | undefined
    if (caller.squelchedKeys.has(strippedKey)) {
      targetKey = strippedKey
      displayTarget = this.users.get(strippedKey)?.accountName ?? stripped
    } else if (!isAccountStrict) {
      const resolvedAccount = this.resolveLiveTargetAccount(
        caller,
        token,
        false,
        strippedKey,
      )
      if (resolvedAccount !== undefined) {
        const resolvedKey = canonicalRealmKey(resolvedAccount)
        if (caller.squelchedKeys.has(resolvedKey)) {
          targetKey = resolvedKey
          displayTarget = resolvedAccount
        }
      }
    }

    if (targetKey === undefined || displayTarget === undefined) {
      const safeTarget = this.sanitizeText(token, MAX_TARGET_TOKEN_LEN)
      return [
        {
          targetAccount: caller.accountName,
          event: makeEvent('error', '', `${safeTarget} is not on your squelch list.`),
        },
      ]
    }

    const flagDispatches = this.removeUserSquelch(caller.accountName, displayTarget)
    return [
      ...flagDispatches,
      {
        targetAccount: caller.accountName,
        event: makeEvent('info', '', `${displayTarget} has been unsquelched.`),
      },
    ]
  }

  private formatSocialErrorDispatch(
    user: InternalChatUser,
    err: unknown,
    fallbackMessage: string,
  ): readonly ChatDispatch[] {
    const message =
      err instanceof RealmDomainError && err.code !== 'STORAGE_ERROR'
        ? err.message
        : fallbackMessage
    return [
      {
        targetAccount: user.accountName,
        event: makeEvent('error', '', message),
      },
    ]
  }

  private async handleFriendsCommandAsync(
    userKey: string,
    user: InternalChatUser,
    rest: string,
  ): Promise<readonly ChatDispatch[]> {
    if (this.social === undefined) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', 'Friends list is unavailable.'),
        },
      ]
    }
    const { token: rawSub, tail: subRest } = this.extractFirstToken(rest)
    const sub = rawSub.toLowerCase()
    switch (sub) {
      case 'a':
      case 'add': {
        const { token: target } = this.extractFirstToken(subRest)
        if (target.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /f a <account>'),
            },
          ]
        }
        try {
          const result = await this.social.addFriend(user.accountName, target)
          if (this.users.get(userKey) !== user) return []
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', `Added ${result.added} to your friends list.`),
            },
          ]
        } catch (err) {
          if (this.users.get(userKey) !== user) return []
          return this.formatSocialErrorDispatch(user, err, 'Unable to update friends list right now.')
        }
      }
      case 'r':
      case 'remove': {
        const { token: target } = this.extractFirstToken(subRest)
        if (target.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /f r <account>'),
            },
          ]
        }
        try {
          const result = await this.social.removeFriend(user.accountName, target)
          if (this.users.get(userKey) !== user) return []
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', `Removed ${result.removed} from your friends list.`),
            },
          ]
        } catch (err) {
          if (this.users.get(userKey) !== user) return []
          return this.formatSocialErrorDispatch(user, err, 'Unable to update friends list right now.')
        }
      }
      case 'p':
      case 'promote': {
        const { token: target } = this.extractFirstToken(subRest)
        if (target.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /f p <account>'),
            },
          ]
        }
        try {
          const result = await this.social.promoteFriend(user.accountName, target)
          if (this.users.get(userKey) !== user) return []
          const msg = result.moved
            ? `Moved ${result.target} up to slot ${result.slot} on your friends list.`
            : `${result.target} is already at the top of your friends list.`
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', msg),
            },
          ]
        } catch (err) {
          if (this.users.get(userKey) !== user) return []
          return this.formatSocialErrorDispatch(user, err, 'Unable to update friends list right now.')
        }
      }
      case 'd':
      case 'demote': {
        const { token: target } = this.extractFirstToken(subRest)
        if (target.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /f d <account>'),
            },
          ]
        }
        try {
          const result = await this.social.demoteFriend(user.accountName, target)
          if (this.users.get(userKey) !== user) return []
          const msg = result.moved
            ? `Moved ${result.target} down to slot ${result.slot} on your friends list.`
            : `${result.target} is already at the bottom of your friends list.`
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', msg),
            },
          ]
        } catch (err) {
          if (this.users.get(userKey) !== user) return []
          return this.formatSocialErrorDispatch(user, err, 'Unable to update friends list right now.')
        }
      }
      case 'l':
      case 'list': {
        try {
          const friends = await this.social.listFriendsWithMutuality(user.accountName)
          if (this.users.get(userKey) !== user) return []
          if (friends.length === 0) {
            return [
              {
                targetAccount: user.accountName,
                event: makeEvent('info', '', 'Your friends list is empty.'),
              },
            ]
          }
          const dispatches: ChatDispatch[] = [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', 'Your friends are:'),
            },
          ]
          for (const friend of friends) {
            const friendDisplay =
              this.sanitizeText(friend.username, MAX_TARGET_TOKEN_LEN) || friend.username
            if (!friend.mutual) {
              dispatches.push({
                targetAccount: user.accountName,
                event: makeEvent('info', '', `${friend.slot}: ${friendDisplay}, offline`),
              })
              continue
            }
            const friendKey = canonicalRealmKey(friend.username)
            const gamePresence =
              this.presenceLookup?.({
                rawTarget: `*${friend.username}`,
                queryKey: friendKey,
                isAccountStrict: true,
              }) ?? null
            const friendChat = this.users.get(friendKey)
            if (gamePresence !== null) {
              const rawChar =
                gamePresence.charName !== undefined && gamePresence.charName.length > 0
                  ? gamePresence.charName
                  : friendChat?.charName
              const cleanChar =
                rawChar !== undefined ? this.sanitizeText(rawChar, MAX_TARGET_TOKEN_LEN) : ''
              const identity =
                cleanChar.length > 0 ? `${cleanChar} (*${friendDisplay})` : friendDisplay
              let line: string
              if (gamePresence.hasPassword) {
                line = `${friend.slot}: ${identity}, in a private game (mutual)`
              } else {
                const cleanGame = this.sanitizeText(
                  gamePresence.gameName ?? '',
                  MAX_TARGET_TOKEN_LEN,
                )
                const gamePhrase = cleanGame.length > 0 ? `in game ${cleanGame}` : 'in a game'
                line = `${friend.slot}: ${identity}, ${gamePhrase} (mutual)`
              }
              dispatches.push({
                targetAccount: user.accountName,
                event: makeEvent('info', '', line),
              })
              continue
            }
            if (friendChat !== undefined) {
              const cleanChar =
                friendChat.charName !== undefined
                  ? this.sanitizeText(friendChat.charName, MAX_TARGET_TOKEN_LEN)
                  : ''
              const identity =
                cleanChar.length > 0 ? `${cleanChar} (*${friendDisplay})` : friendDisplay
              const chDisplay =
                this.channels.get(friendChat.channelKey)?.displayName ?? this.defaultChannel
              dispatches.push({
                targetAccount: user.accountName,
                event: makeEvent(
                  'info',
                  '',
                  `${friend.slot}: ${identity}, in channel ${chDisplay} (mutual)`,
                ),
              })
              continue
            }
            dispatches.push({
              targetAccount: user.accountName,
              event: makeEvent('info', '', `${friend.slot}: ${friendDisplay}, offline (mutual)`),
            })
          }
          return dispatches
        } catch (err) {
          if (this.users.get(userKey) !== user) return []
          return this.formatSocialErrorDispatch(
            user,
            err,
            'Unable to retrieve friends list right now.',
          )
        }
      }
      case 'm':
      case 'msg': {
        const msgText = this.sanitizeText(subRest, this.maxMessageLength)
        if (msgText.length === 0) {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', 'Usage: /f m <message>'),
            },
          ]
        }
        try {
          const friends = await this.social.listFriendsWithMutuality(user.accountName)
          if (this.users.get(userKey) !== user) return []
          if (friends.length === 0) {
            return [
              {
                targetAccount: user.accountName,
                event: makeEvent('info', '', 'Your friends list is empty.'),
              },
            ]
          }
          const senderDisplay = this.getDisplayName(user)
          const senderFlags = this.getEffectiveUserFlags(userKey, user)
          const dispatches: ChatDispatch[] = []
          const seenKeys = new Set<string>()
          let availableMutualCount = 0
          for (const friend of friends) {
            if (!friend.mutual) continue
            const recipientKey = canonicalRealmKey(friend.username)
            if (recipientKey.length === 0 || recipientKey === userKey || seenKeys.has(recipientKey)) {
              continue
            }
            seenKeys.add(recipientKey)
            const recipient = this.users.get(recipientKey)
            if (recipient === undefined) continue
            // Silent squelch parity (zero oracle, matching whisper()): check squelch BEFORE DND
            // so a squelching mutual friend with /dnd enabled never creates a distinguishable
            // cross-command oracle between /w and /f m.
            if (recipient.squelchedKeys.has(userKey)) {
              availableMutualCount++
              continue
            }
            if (recipient.dndMessage !== undefined) continue
            availableMutualCount++
            dispatches.push({
              targetAccount: recipient.accountName,
              event: makeEvent('whisper', senderDisplay, msgText, senderFlags, user.ping),
            })
          }
          if (availableMutualCount === 0) {
            return [
              {
                targetAccount: user.accountName,
                event: makeEvent(
                  'info',
                  '',
                  'None of your mutual friends are currently available to receive messages.',
                ),
              },
            ]
          }
          dispatches.push({
            targetAccount: user.accountName,
            event: makeEvent('whisperSent', 'your friends', msgText),
          })
          return dispatches
        } catch (err) {
          if (this.users.get(userKey) !== user) return []
          return this.formatSocialErrorDispatch(
            user,
            err,
            'Unable to message friends right now.',
          )
        }
      }
      default:
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent(
              'error',
              '',
              'Usage: /f <add|remove|list|msg|promote|demote> [args]',
            ),
          },
        ]
    }
  }

  private async handleSquelchCommandAsync(
    userKey: string,
    user: InternalChatUser,
    cmd: string,
    rest: string,
  ): Promise<readonly ChatDispatch[]> {
    if (this.social === undefined) {
      return this.handleSquelchCommandSync(userKey, user, cmd, rest)
    }
    const { token } = this.extractFirstToken(rest)
    if (token.length === 0) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const strippedKey = canonicalRealmKey(stripped)
    let hintAccountName: string | undefined
    if (!isAccountStrict && strippedKey.length > 0 && strippedKey.length <= MAX_TARGET_TOKEN_LEN) {
      hintAccountName = this.resolveLiveTargetAccount(user, token, false, strippedKey)
    }

    try {
      const result = await this.social.squelch(user.accountName, token, hintAccountName)
      if (this.users.get(userKey) !== user) return []
      // When SocialService has an onSquelchChanged listener wired, live state & userFlags are
      // already synchronized strictly inside withSocialLock; avoid post-lock live mutations
      // (and never mutate on alreadySquelched no-ops).
      const flagDispatches =
        !this.social.hasSquelchChangeListener && !result.alreadySquelched
          ? this.addUserSquelch(user.accountName, result.squelchedAccount)
          : []
      const infoText = result.alreadySquelched
        ? `${result.squelchedAccount} is already squelched.`
        : `${result.squelchedAccount} has been squelched.`
      return [
        ...flagDispatches,
        {
          targetAccount: user.accountName,
          event: makeEvent('info', '', infoText),
        },
      ]
    } catch (err) {
      if (this.users.get(userKey) !== user) return []
      return this.formatSocialErrorDispatch(user, err, 'Unable to update squelch list right now.')
    }
  }

  private async handleUnsquelchCommandAsync(
    userKey: string,
    user: InternalChatUser,
    cmd: string,
    rest: string,
  ): Promise<readonly ChatDispatch[]> {
    if (this.social === undefined) {
      return this.handleUnsquelchCommandSync(user, cmd, rest)
    }
    const { token } = this.extractFirstToken(rest)
    if (token.length === 0) {
      return [
        {
          targetAccount: user.accountName,
          event: makeEvent('error', '', `Usage: /${cmd} <user>`),
        },
      ]
    }
    const isAccountStrict = token.startsWith('*')
    const stripped = isAccountStrict ? token.slice(1) : token
    const strippedKey = canonicalRealmKey(stripped)
    let hintAccountName: string | undefined
    if (!isAccountStrict && strippedKey.length > 0 && strippedKey.length <= MAX_TARGET_TOKEN_LEN) {
      hintAccountName = this.resolveLiveTargetAccount(user, token, false, strippedKey)
    }

    try {
      const result = await this.social.unsquelch(user.accountName, token, hintAccountName)
      if (this.users.get(userKey) !== user) return []
      const flagDispatches = !this.social.hasSquelchChangeListener
        ? this.removeUserSquelch(user.accountName, result.removed)
        : []
      return [
        ...flagDispatches,
        {
          targetAccount: user.accountName,
          event: makeEvent('info', '', `${result.removed} has been unsquelched.`),
        },
      ]
    } catch (err) {
      if (this.users.get(userKey) !== user) return []
      return this.formatSocialErrorDispatch(user, err, 'Unable to update squelch list right now.')
    }
  }

  /**
   * Parses and executes Battle.net-style slash commands synchronously
   * (`/w`, `/msg`, `/r`, `/reply`, `/join`, `/j`, `/who`, `/users`, `/whoami`, `/whois`,
   * `/where`, `/whereis`, `/stats`, `/time`, `/me`, `/away`, `/dnd`, `/f`, `/friends`,
   * `/squelch`, `/ignore`, `/unsquelch`, `/unignore`, `/designate`, `/op`, `/kick`, `/ban`,
   * `/unban`, `/help`).
   */
  handleCommand(accountName: string, rawText: string): readonly ChatDispatch[] {
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (user === undefined) return []
    const whisperParsed = parseInGameWhisperInput(
      rawText,
      undefined,
      undefined,
      this.maxMessageLength,
    )
    if (whisperParsed !== null) {
      return this.handleWhisperParsedSync(userKey, user, whisperParsed)
    }
    const parsed = this.parseSlashCommand(rawText)
    if (parsed === null) {
      return this.say(accountName, rawText)
    }
    const { cmd, rest } = parsed
    if (cmd.length === 0) {
      return [{ targetAccount: user.accountName, event: makeEvent('info', '', HELP_TEXT) }]
    }

    switch (cmd) {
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
        const sanitizedTarget =
          rest.length > 0 ? this.sanitizeText(rest, this.maxChannelNameLength) : ''
        const targetChannel =
          sanitizedTarget.length > 0
            ? sanitizedTarget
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
      case 'whois':
      case 'where':
      case 'whereis':
        return this.handleWhoisCommand(user, cmd, rest)
      case 'time':
        return this.handleTimeCommand(user)
      case 'stats':
        return this.handleStatsCommandSync(user, rest)
      case 'me':
      case 'emote':
        return this.emote(user.accountName, rest)
      case 'away': {
        if (rest.length === 0 && user.awayMessage !== undefined) {
          delete user.awayMessage
          const ephem = this.ephemeralStatusByAccount.get(userKey)
          if (ephem !== undefined) {
            delete ephem.awayMessage
            this.pruneEphemeralStateIfEmpty(userKey)
          }
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', 'You are no longer marked as being away.'),
            },
          ]
        }
        user.awayMessage = rest.length > 0 ? rest : 'Not available'
        this.getOrCreateEphemeralState(userKey).awayMessage = user.awayMessage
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
          const ephem = this.ephemeralStatusByAccount.get(userKey)
          if (ephem !== undefined) {
            delete ephem.dndMessage
            this.pruneEphemeralStateIfEmpty(userKey)
          }
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('info', '', 'Do Not Disturb mode cancelled.'),
            },
          ]
        }
        user.dndMessage = rest.length > 0 ? rest : 'Not available'
        this.getOrCreateEphemeralState(userKey).dndMessage = user.dndMessage
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent('info', '', `Do Not Disturb mode engaged (${user.dndMessage}).`),
          },
        ]
      }
      case 'f':
      case 'friends':
        return [
          {
            targetAccount: user.accountName,
            event: makeEvent(
              'error',
              '',
              this.social === undefined
                ? 'Friends list is unavailable.'
                : 'Friends list requires async command dispatch.',
            ),
          },
        ]
      case 'squelch':
      case 'ignore':
        return this.handleSquelchCommandSync(userKey, user, cmd, rest)
      case 'unsquelch':
      case 'unignore':
        return this.handleUnsquelchCommandSync(user, cmd, rest)
      case 'designate':
        return this.handleDesignateCommand(userKey, user, rest)
      case 'op':
        return this.handleOpCommand(userKey, user, rest)
      case 'kick':
        return this.handleKickCommand(userKey, user, rest)
      case 'ban':
        return this.handleBanCommand(userKey, user, rest)
      case 'unban':
        return this.handleUnbanCommand(userKey, user, rest)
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

  /**
   * Async slash-command dispatcher: executes whispers (`/w`, `/m`, `/msg`, `/whisper`, `/r`,
   * `/reply`) via `whisperAsync`/`replyAsync` when `hasAsyncWhisperRouting` is enabled, `/stats`
   * via `statsLookupAsync`, and social commands (`/f`, `/friends`, `/squelch`, `/ignore`,
   * `/unsquelch`, `/unignore`) via `SocialService` with post-await session-identity verification;
   * delegates all other commands synchronously to `handleCommand`.
   */
  async handleCommandAsync(accountName: string, rawText: string): Promise<readonly ChatDispatch[]> {
    const userKey = canonicalRealmKey(accountName)
    const user = this.users.get(userKey)
    if (user === undefined) return []
    const whisperParsed = parseInGameWhisperInput(
      rawText,
      undefined,
      undefined,
      this.maxMessageLength,
    )
    if (whisperParsed !== null) {
      if (this.hasAsyncWhisperRouting) {
        if (whisperParsed.kind === 'usage_error') {
          return [
            {
              targetAccount: user.accountName,
              event: makeEvent('error', '', whisperParsed.message),
            },
          ]
        }
        if (whisperParsed.kind === 'reply') {
          return this.replyAsync(user.accountName, whisperParsed.text)
        }
        return this.whisperAsyncInternal(
          userKey,
          user,
          whisperParsed.target,
          whisperParsed.text,
          whisperParsed.targetTooLong === true,
        )
      }
      return this.handleWhisperParsedSync(userKey, user, whisperParsed)
    }
    const parsed = this.parseSlashCommand(rawText)
    if (parsed === null) {
      return this.say(accountName, rawText)
    }
    if (parsed.cmd === 'stats' && this.statsLookupAsync !== undefined) {
      return this.handleStatsCommandAsync(userKey, user, parsed.rest)
    }
    if (this.social !== undefined) {
      if (parsed.cmd === 'f' || parsed.cmd === 'friends') {
        return this.handleFriendsCommandAsync(userKey, user, parsed.rest)
      }
      if (parsed.cmd === 'squelch' || parsed.cmd === 'ignore') {
        return this.handleSquelchCommandAsync(userKey, user, parsed.cmd, parsed.rest)
      }
      if (parsed.cmd === 'unsquelch' || parsed.cmd === 'unignore') {
        return this.handleUnsquelchCommandAsync(userKey, user, parsed.cmd, parsed.rest)
      }
    }
    return this.handleCommand(accountName, rawText)
  }

  /** Number of currently connected chat users. */
  get userCount(): number {
    return this.users.size
  }
}
