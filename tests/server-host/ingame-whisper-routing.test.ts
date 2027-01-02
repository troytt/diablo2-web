/**
 * Pure black-box unit tests for Issue #2207 (Milestone M1):
 * - `parseInGameWhisperInput` (structured-wire precedence, TAB/newline/Unicode whitespace
 *   normalization, split-before-truncate, `targetTooLong` non-prefix-matching, usage errors)
 * - `ChatChannelService` bidirectional Lobby <-> In-Game & In-Game <-> In-Game whisper routing
 *   (`whisper`, `reply`, `whisperAsync`, `replyAsync`, `routeInGameWhisperAsync`)
 * - Multi-character `/r` continuity, cross-account collision isolation, and live in-game `charName`
 * - Zero-oracle bidirectional squelch, post-await stale-session & live-TOCTOU guards,
 *   worker-crash resilience, and all 4 explicit mid-flight fallback sub-outcomes
 * - Ephemeral `/dnd`, `/away`, `/r` lifecycle across `/whois` + lazy/explicit offline pruning
 * - `HELP_TEXT <= 326`, `hasAsyncWhisperRouting`, `isWhisperCommand`, `getAsyncCommandCategory`
 */

import { describe, expect, it } from 'vitest'
import {
  CHAT_EVENT_IDS,
  ChatChannelService,
  InMemoryAccountStore,
  InMemorySocialStore,
  RealmDomainError,
  SocialService,
  parseInGameWhisperInput,
  type ChatDispatch,
  type ChatGamePresence,
  type ChatUserLookupQuery,
  type InGameWhisperDeliveryInput,
  type RealmAccountRecord,
  type RealmClock,
  type SocialStore,
} from '../../src/server-host/index.ts'

function createFakeClock(initialMs = 1_700_000_000_000): RealmClock & {
  advance(ms: number): void
} {
  let now = initialMs
  return {
    nowMs: () => now,
    advance(ms: number): void {
      now += ms
    },
  }
}

function makeAccount(username: string): RealmAccountRecord {
  return {
    username,
    passwordHash: { scheme: 'xsha1-v1', hex: '0'.repeat(40) },
    banned: false,
    createdAt: 1_700_000_000_000,
  }
}

async function seedAccounts(
  store: InMemoryAccountStore,
  names: readonly string[],
): Promise<void> {
  for (const name of names) {
    await store.create(makeAccount(name))
  }
}

function findDispatch(
  dispatches: readonly ChatDispatch[],
  targetAccount: string,
  kind?: ChatDispatch['event']['kind'],
): ChatDispatch | undefined {
  return dispatches.find(
    (d) =>
      d.targetAccount.toLowerCase() === targetAccount.toLowerCase() &&
      (kind === undefined || d.event.kind === kind),
  )
}

function filterDispatches(
  dispatches: readonly ChatDispatch[],
  targetAccount: string,
  kind?: ChatDispatch['event']['kind'],
): readonly ChatDispatch[] {
  return dispatches.filter(
    (d) =>
      d.targetAccount.toLowerCase() === targetAccount.toLowerCase() &&
      (kind === undefined || d.event.kind === kind),
  )
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++
      } else {
        return true
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

/** In-memory game presence registry mirroring GameDirectoryService charName > accountName precedence. */
class FakePresenceRegistry {
  private readonly players: ChatGamePresence[] = []

  add(presence: ChatGamePresence): void {
    this.players.push(presence)
  }

  removeChar(charName: string): void {
    const key = charName.toLowerCase()
    for (let i = this.players.length - 1; i >= 0; i--) {
      if ((this.players[i]!.charName ?? '').toLowerCase() === key) {
        this.players.splice(i, 1)
      }
    }
  }

  removeAccount(accountName: string): void {
    const key = accountName.toLowerCase()
    for (let i = this.players.length - 1; i >= 0; i--) {
      if (this.players[i]!.accountName.toLowerCase() === key) {
        this.players.splice(i, 1)
      }
    }
  }

  lookup = (q: ChatUserLookupQuery): ChatGamePresence | null => {
    if (q.isAccountStrict) {
      return (
        this.players.find((p) => p.accountName.toLowerCase() === q.queryKey) ?? null
      )
    }
    const byChar = this.players.find(
      (p) => p.charName !== undefined && p.charName.toLowerCase() === q.queryKey,
    )
    if (byChar !== undefined) return byChar
    return this.players.find((p) => p.accountName.toLowerCase() === q.queryKey) ?? null
  }
}

// ─── 1. parseInGameWhisperInput (C3 Parsing Invariants) ──────────────────────

describe('parseInGameWhisperInput (Issue #2207 M1)', () => {
  it('parses /w, /m, /msg, /whisper, /r, /reply across case, whitespace after /, ANSI/0xFF prefixes, and returns null for non-whispers', () => {
    expect(parseInGameWhisperInput('/w Bob hello world')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'hello world',
    })
    expect(parseInGameWhisperInput('/M *Bob ping')).toEqual({
      kind: 'whisper',
      command: 'm',
      target: '*Bob',
      text: 'ping',
    })
    expect(parseInGameWhisperInput('/MSG IceSorc trade shako')).toEqual({
      kind: 'whisper',
      command: 'msg',
      target: 'IceSorc',
      text: 'trade shako',
    })
    expect(parseInGameWhisperInput('/Whisper   Bob   two   spaces')).toEqual({
      kind: 'whisper',
      command: 'whisper',
      target: 'Bob',
      text: 'two   spaces',
    })
    expect(parseInGameWhisperInput('/   w   Bob   spaced slash')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'spaced slash',
    })
    expect(parseInGameWhisperInput('/r got it')).toEqual({
      kind: 'reply',
      command: 'r',
      text: 'got it',
    })
    expect(parseInGameWhisperInput('/RePlY   on my way')).toEqual({
      kind: 'reply',
      command: 'reply',
      text: 'on my way',
    })
    // Leading control chars, ANSI CSI/OSC, and D2 0xFF color escapes
    expect(parseInGameWhisperInput('\x01\x1b[31m/w Bob \xffc1secret\x1b[0m')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'secret',
    })
    expect(parseInGameWhisperInput('\x9b32m\xffc4/reply back')).toEqual({
      kind: 'reply',
      command: 'reply',
      text: 'back',
    })

    // Non-whisper speech and non-whisper slash commands return null
    for (const nonWhisper of [
      '',
      '   ',
      'hello world',
      '/',
      '/world hello',
      '/run away',
      '/message Bob hi',
      '/players 8',
      '/join Trade',
      '/help',
    ]) {
      expect(parseInGameWhisperInput(nonWhisper, '', 0x01)).toBeNull()
    }
  })

  it('normalizes TAB, CR/LF, vertical tab, form feed, and Unicode spaces BEFORE stripping control chars', () => {
    expect(parseInGameWhisperInput('/w\tBob\tsecret')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'secret',
    })
    expect(parseInGameWhisperInput('/w\nBob\r\nhello\tworld')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'hello world',
    })
    expect(parseInGameWhisperInput('/w\vBob\fhi')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'hi',
    })
    expect(parseInGameWhisperInput('/w\u00a0Bob\u3000fullwidth\u2003space')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'fullwidth space',
    })
    expect(parseInGameWhisperInput('/\tw\u2028Bob\u2029msg')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'msg',
    })
    expect(parseInGameWhisperInput('/r\thello\u3000there')).toEqual({
      kind: 'reply',
      command: 'r',
      text: 'hello there',
    })
  })

  it('enforces structured-wire precedence BEFORE sanitization and never re-parses s1 as a slash command', () => {
    // s2 = "Bob", s1 = "/w Evil hi" MUST deliver literal "/w Evil hi" to Bob!
    expect(parseInGameWhisperInput('/w Evil hi', 'Bob', 0x02)).toEqual({
      kind: 'whisper',
      command: 'wire',
      target: 'Bob',
      text: '/w Evil hi',
    })
    // Non-empty s2 even with chatType = 0x01 takes structured branch
    expect(parseInGameWhisperInput('/r fake', '*Bob', 0x01)).toEqual({
      kind: 'whisper',
      command: 'wire',
      target: '*Bob',
      text: '/r fake',
    })
    // Control-char-only s2 MUST return usage_error (NEVER null -> never leaks to public room chat!)
    expect(parseInGameWhisperInput('secret', '\x1b[31m\x00\xff', 0x01)).toEqual({
      kind: 'usage_error',
      command: 'wire',
      message: 'Usage: /w <user> <message>',
    })
    // chatType = 0x02 with empty s2 -> usage_error
    expect(parseInGameWhisperInput('secret', '', 0x02)).toEqual({
      kind: 'usage_error',
      command: 'wire',
      message: 'Usage: /w <user> <message>',
    })
    // Bare '*', internal whitespace (space/tab/unicode), or empty/control-only body -> usage_error
    for (const [text, to] of [
      ['hi', '*'],
      ['hi', 'Bob Alice'],
      ['hi', 'Bob\tAlice'],
      ['hi', 'Bob\u3000Alice'],
      ['', 'Bob'],
      ['   \t\n', 'Bob'],
      ['\x1b[31m\xff', 'Bob'],
    ] as const) {
      expect(parseInGameWhisperInput(text, to, 0x02)).toEqual({
        kind: 'usage_error',
        command: 'wire',
        message: 'Usage: /w <user> <message>',
      })
    }
  })

  it('returns usage_error for malformed slash whispers/replies without leaking', () => {
    for (const badW of ['/w', '/w   ', '/w Bob', '/w Bob   ', '/w * hi', '/w Bob \x1b[31m\xff', '/msg\tBob']) {
      expect(parseInGameWhisperInput(badW)).toMatchObject({
        kind: 'usage_error',
        message: 'Usage: /w <user> <message>',
      })
    }
    for (const badR of ['/r', '/r   ', '/r\t\n', '/reply \x1b[31m\xff']) {
      expect(parseInGameWhisperInput(badR)).toMatchObject({
        kind: 'usage_error',
        message: 'Usage: /r <message>',
      })
    }
  })

  it('splits before truncating body to maxMessageLength (255) and flags overlong targets (> 31) without prefix truncation or lone surrogates', () => {
    // 255-char body after a 20-char prefix MUST keep all 255 chars!
    const body255 = 'A'.repeat(255)
    const parsed255 = parseInGameWhisperInput(`/w LongTargetName12 ${body255}`)
    expect(parsed255).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'LongTargetName12',
      text: body255,
    })

    // 260-char body truncates cleanly to 255; surrogate straddling 255 leaves zero lone surrogates
    const parsedSurr = parseInGameWhisperInput(`/w Bob ${'B'.repeat(254)}\u{1F525}tail`)
    expect(parsedSurr?.kind).toBe('whisper')
    if (parsedSurr?.kind === 'whisper') {
      expect(parsedSurr.text).toBe('B'.repeat(254))
      expect(hasLoneSurrogate(parsedSurr.text)).toBe(false)
    }

    // Exactly 31-char target -> NOT targetTooLong
    const exact31 = 'U'.repeat(31)
    const parsed31 = parseInGameWhisperInput(`/w ${exact31} hi`)
    expect(parsed31).toEqual({
      kind: 'whisper',
      command: 'w',
      target: exact31,
      text: 'hi',
    })
    expect('targetTooLong' in parsed31!).toBe(false)

    // 32-char target -> targetTooLong: true, carries 31-char prefix only
    const over32 = `${exact31}X`
    const parsed32 = parseInGameWhisperInput(`/w ${over32} hi`)
    expect(parsed32).toEqual({
      kind: 'whisper',
      command: 'w',
      target: exact31,
      targetTooLong: true,
      text: 'hi',
    })

    // Structured wire overlong target with surrogate straddling index 31 -> zero lone surrogates
    const overSurr = `${'T'.repeat(30)}\u{1F525}extra`
    const parsedWireOver = parseInGameWhisperInput('hi', overSurr, 0x02)
    expect(parsedWireOver).toEqual({
      kind: 'whisper',
      command: 'wire',
      target: 'T'.repeat(30),
      targetTooLong: true,
      text: 'hi',
    })
    if (parsedWireOver?.kind === 'whisper') {
      expect(hasLoneSurrogate(parsedWireOver.target)).toBe(false)
    }

    // Overlong target with empty body -> usage_error (syntax checked before offline!)
    expect(parseInGameWhisperInput(`/w ${over32}   `)).toEqual({
      kind: 'usage_error',
      command: 'w',
      message: 'Usage: /w <user> <message>',
    })
  })
})

// ─── 2. HELP_TEXT, hasAsyncWhisperRouting & Command Classification ───────────

describe('HELP_TEXT, hasAsyncWhisperRouting & Command Classification', () => {
  it('keeps HELP_TEXT <= 326 chars (299 chars) with /r and all 24 existing keywords intact', () => {
    const chat = new ChatChannelService()
    chat.connect('Alice')
    for (const cmd of ['/help', '/?', '/']) {
      const res = chat.handleCommand('Alice', cmd)
      expect(res).toHaveLength(1)
      expect(res[0]!.event.kind).toBe('info')
      const text = res[0]!.event.text
      expect(text.length).toBeLessThanOrEqual(326)
      expect(text.length).toBe(299)
      for (const kw of [
        '/w',
        '/r',
        '/join',
        '/who',
        '/whoami',
        '/whois',
        '/where',
        '/whereis',
        '/stats',
        '/time',
        '/me',
        '/away',
        '/dnd',
        '/f',
        '/friends',
        '/squelch',
        '/ignore',
        '/unsquelch',
        '/unignore',
        '/designate',
        '/op',
        '/kick',
        '/ban',
        '/unban',
        '/help',
      ]) {
        expect(text).toContain(kw)
      }
    }
  })

  it('aligns hasAsyncWhisperRouting strictly with inGameWhisperDeliver and classifies whisper commands consistently', () => {
    const syncChat = new ChatChannelService({
      statsLookupAsync: async () => null,
    })
    expect(syncChat.hasAsyncWhisperRouting).toBe(false)
    expect(syncChat.isWhisperCommand('/w Bob hi')).toBe(true)
    expect(syncChat.isWhisperCommand('/w\tBob hi')).toBe(true)
    expect(syncChat.isWhisperCommand('/r hey')).toBe(true)
    expect(syncChat.isWhisperCommand('/reply')).toBe(true)
    expect(syncChat.isWhisperCommand('/world hi')).toBe(false)
    expect(syncChat.getAsyncCommandCategory('/w Bob hi')).toBeNull()
    expect(syncChat.getAsyncCommandCategory('/r hey')).toBeNull()
    expect(syncChat.getAsyncCommandCategory('/stats Alice')).toBe('stats')
    expect(syncChat.isAsyncCommand('/w Bob hi')).toBe(false)

    const asyncChat = new ChatChannelService({
      inGameWhisperDeliver: async () => true,
      statsLookupAsync: async () => null,
    })
    expect(asyncChat.hasAsyncWhisperRouting).toBe(true)
    for (const cmd of [
      '/w Bob hi',
      '/m\tBob hi',
      '/msg Bob hi',
      '/whisper Bob hi',
      '/r hey',
      '/reply\they',
      '/w',
      '/r',
    ]) {
      expect(asyncChat.isWhisperCommand(cmd)).toBe(true)
      expect(asyncChat.getAsyncCommandCategory(cmd)).toBe('whisper')
      expect(asyncChat.isAsyncCommand(cmd)).toBe(true)
    }
    expect(asyncChat.getAsyncCommandCategory('/stats Alice')).toBe('stats')
    expect(asyncChat.getAsyncCommandCategory('/time')).toBeNull()
  })
})

// ─── 3. Synchronous Lobby /w, /r, Overlong Targets & Self-Whisper ────────────

describe('Synchronous Lobby /w, /r (/reply), Whitespace & Overlong Target Safety', () => {
  it('records lastWhisperSender on confirmed sync /w delivery, supports /r and /reply, and protects against self/failed overwrites', () => {
    const chat = new ChatChannelService()
    chat.connect('Alice', { charName: 'AliceSorc' })
    chat.connect('Bob', { charName: 'BobBarb' })
    chat.connect('Carol', { charName: 'CarolAma' })

    // No one has whispered yet
    const noReply = chat.handleCommand('Bob', '/r hi')
    expect(noReply).toHaveLength(1)
    expect(noReply[0]!.event).toMatchObject({
      kind: 'error',
      text: 'No one has whispered you yet.',
    })

    // Empty /r -> usage error
    expect(chat.handleCommand('Bob', '/reply   ')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Usage: /r <message>',
    })

    // Alice whispers Bob via tab-separated say('/w\tBobBarb\thello') + full 255-char body
    const body255 = 'M'.repeat(255)
    const w1 = chat.say('Alice', `/w\tBobBarb\t${body255}`)
    expect(findDispatch(w1, 'Bob', 'whisper')?.event.text).toBe(body255)
    expect(findDispatch(w1, 'Alice', 'whisperSent')?.event.text).toBe(body255)
    expect(chat.getLastWhisperSender('Bob')).toEqual({
      accountName: 'Alice',
      charName: 'AliceSorc',
    })

    // Self-whisper succeeds but does NOT overwrite Bob's peer /r target (Alice)
    const selfW = chat.handleCommand('Bob', '/w *Bob note to self')
    expect(findDispatch(selfW, 'Bob', 'whisper')?.event.text).toBe('note to self')
    expect(findDispatch(selfW, 'Bob', 'whisperSent')?.event.text).toBe('note to self')
    expect(chat.getLastWhisperSender('Bob')).toEqual({
      accountName: 'Alice',
      charName: 'AliceSorc',
    })

    // Carol tries whispering Bob while Bob is DND -> rejected, does NOT overwrite Bob's /r target
    chat.handleCommand('Bob', '/dnd Busy')
    const dndRes = chat.handleCommand('Carol', '/w BobBarb hey')
    expect(dndRes[0]!.event).toMatchObject({
      kind: 'info',
      text: 'BobBarb is unavailable (Busy).',
    })
    expect(chat.getLastWhisperSender('Bob')).toEqual({
      accountName: 'Alice',
      charName: 'AliceSorc',
    })
    chat.handleCommand('Bob', '/dnd')

    // Bob replies via /r -> delivers to Alice and updates Alice's lastWhisperSender to Bob
    const r1 = chat.handleCommand('Bob', '/r\tthanks!')
    expect(findDispatch(r1, 'Alice', 'whisper')?.event).toMatchObject({
      username: 'BobBarb',
      text: 'thanks!',
    })
    expect(findDispatch(r1, 'Bob', 'whisperSent')?.event).toMatchObject({
      username: 'AliceSorc',
      text: 'thanks!',
    })
    expect(chat.getLastWhisperSender('Alice')).toEqual({
      accountName: 'Bob',
      charName: 'BobBarb',
    })

    // Bob disconnects -> Alice's /reply reports Bob offline
    chat.disconnect('Bob')
    const offlineReply = chat.handleCommand('Alice', '/reply still there?')
    expect(offlineReply[0]!.event).toMatchObject({
      kind: 'error',
      text: 'That user (*Bob) is not logged on.',
    })
  })

  it('never prefix-matches an overlong (>31 char) target against a 31-char online lobby user', () => {
    const chat = new ChatChannelService()
    const exact31 = 'U'.repeat(31)
    chat.connect('Sender', { charName: 'Scout' })
    chat.connect(exact31, { charName: exact31 })

    // Direct whisper() and slash /w with 32-char target MUST resolve offline
    const res1 = chat.whisper('Sender', `${exact31}X`, 'secret')
    expect(filterDispatches(res1, exact31)).toEqual([])
    expect(res1[0]!.event).toMatchObject({
      kind: 'error',
      text: `That user (${exact31}) is not logged on.`,
    })

    const res2 = chat.handleCommand('Sender', `/w ${exact31}X secret`)
    expect(filterDispatches(res2, exact31)).toEqual([])
    expect(res2[0]!.event).toMatchObject({
      kind: 'error',
      text: `That user (${exact31}) is not logged on.`,
    })
  })
})

// ─── 4. Bidirectional Lobby <-> In-Game & In-Game <-> In-Game Routing ────────

describe('Bidirectional Lobby <-> In-Game & In-Game <-> In-Game Whisper Routing', () => {
  it('routes all 4 transport directions cleanly with zero duplicate delivery on dual-connected targets and live in-game charName on /ws/chat sends', async () => {
    const presence = new FakePresenceRegistry()
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })

    // LobbyOnly is in lobby only; InGameOnly is in Room B only (no /ws/chat);
    // DualUser is in BOTH lobby and Room A (with stale lobby charName vs live game charName).
    chat.connect('LobbyOnly', { charName: 'LobbySorc' })
    chat.connect('DualUser', { charName: 'StaleLobbyChar' })
    presence.add({
      accountName: 'InGameOnly',
      charName: 'RoomBBarb',
      gameName: 'BaalRun2',
      hasPassword: false,
    })
    presence.add({
      accountName: 'DualUser',
      charName: 'LiveGamePal',
      gameName: 'BaalRun1',
      hasPassword: false,
    })

    // 1. Lobby -> In-Game-only target (by charName -> strictAccount: false)
    const l2g = await chat.handleCommandAsync('LobbyOnly', '/w RoomBBarb need bo?')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toEqual({
      recipientAccount: 'InGameOnly',
      recipientCharName: 'RoomBBarb',
      strictAccount: false,
      senderAccount: 'LobbyOnly',
      senderDisplayName: 'LobbySorc',
      message: 'need bo?',
    })
    expect(l2g).toHaveLength(1)
    expect(l2g[0]).toMatchObject({
      targetAccount: 'LobbyOnly',
      event: {
        eventId: CHAT_EVENT_IDS.whisperSent,
        kind: 'whisperSent',
        username: 'RoomBBarb',
        text: 'need bo?',
      },
    })

    // 2. Lobby -> Dual-connected target -> EXCLUSIVELY via inGameWhisperDeliver (ZERO duplicate /ws/chat whisper!)
    delivered.length = 0
    const l2dual = await chat.whisperAsync('LobbyOnly', '*DualUser', 'check game')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toEqual({
      recipientAccount: 'DualUser',
      recipientCharName: 'LiveGamePal',
      strictAccount: true,
      senderAccount: 'LobbyOnly',
      senderDisplayName: 'LobbySorc',
      message: 'check game',
    })
    expect(filterDispatches(l2dual, 'DualUser', 'whisper')).toEqual([])
    expect(findDispatch(l2dual, 'LobbyOnly', 'whisperSent')?.event.username).toBe('LiveGamePal')

    // 3. Dual-connected sender whispering over /ws/chat prefers LIVE in-game charName ('LiveGamePal')
    //    over stale lobby charName ('StaleLobbyChar') for both senderDisplayName AND recipient /r record!
    delivered.length = 0
    const dualViaWs = await chat.whisperAsync('DualUser', 'RoomBBarb', 'from chat tab')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.senderDisplayName).toBe('LiveGamePal')
    expect(chat.getLastWhisperSender('InGameOnly')).toEqual({
      accountName: 'DualUser',
      charName: 'LiveGamePal',
    })
    expect(findDispatch(dualViaWs, 'DualUser', 'whisperSent')).toBeDefined()

    // 4. In-Game -> Lobby-only target
    chat.handleCommand('LobbyOnly', '/away Getting coffee')
    const g2l = await chat.routeInGameWhisperAsync({
      senderAccount: 'InGameOnly',
      senderCharName: 'RoomBBarb',
      target: 'LobbySorc',
      rawText: 'come join',
    })
    expect(g2l.outcome).toBe('delivered_lobby')
    expect(g2l.lobbyDispatches).toHaveLength(1)
    expect(g2l.lobbyDispatches[0]).toMatchObject({
      targetAccount: 'LobbyOnly',
      event: {
        eventId: CHAT_EVENT_IDS.whisper,
        kind: 'whisper',
        username: 'RoomBBarb',
        text: 'come join',
      },
    })
    expect(g2l.senderFeedback).toEqual([
      {
        chatType: 0x06,
        color: 0x02,
        senderName: 'LobbySorc',
        message: 'come join',
      },
      {
        chatType: 0x04,
        color: 0x04,
        senderName: '',
        message: 'LobbySorc is away (Getting coffee).',
      },
    ])

    // 5. In-Game -> In-Game cross-room (Room B -> Room A)
    delivered.length = 0
    const g2g = await chat.routeInGameWhisperAsync({
      senderAccount: 'InGameOnly',
      senderCharName: 'RoomBBarb',
      target: 'LiveGamePal',
      rawText: 'cross room hello',
    })
    expect(g2g.outcome).toBe('delivered_ingame')
    expect(g2g.lobbyDispatches).toEqual([])
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toEqual({
      recipientAccount: 'DualUser',
      recipientCharName: 'LiveGamePal',
      strictAccount: false,
      senderAccount: 'InGameOnly',
      senderDisplayName: 'RoomBBarb',
      message: 'cross room hello',
    })
    expect(g2g.senderFeedback).toEqual([
      {
        chatType: 0x06,
        color: 0x02,
        senderName: 'LiveGamePal',
        message: 'cross room hello',
      },
    ])
  })

  it('enforces charName > accountName precedence and strict cross-account collision isolation across squelch/DND/away', async () => {
    const presence = new FakePresenceRegistry()
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })

    // CollAcct is in-game playing char 'CollTarget' (no DND, no away, no squelch).
    // Meanwhile account 'CollTarget' sits in lobby with /dnd SecretDnd, /away SecretAway, and squelches Sender!
    chat.connect('Sender', { charName: 'Scout' })
    chat.connect('CollTarget', { charName: 'RealChar', squelchedAccounts: ['Sender'] })
    chat.handleCommand('CollTarget', '/dnd SecretDnd')
    chat.handleCommand('CollTarget', '/away SecretAway')
    presence.add({
      accountName: 'CollAcct',
      charName: 'CollTarget',
      gameName: 'Game1',
      hasPassword: false,
    })

    // Unprefixed 'CollTarget' MUST route to CollAcct's in-game char 'CollTarget', NEVER reading account CollTarget's squelch/DND/away!
    const byChar = await chat.whisperAsync('Sender', 'CollTarget', 'for in-game char')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.recipientAccount).toBe('CollAcct')
    expect(delivered[0]!.recipientCharName).toBe('CollTarget')
    expect(delivered[0]!.strictAccount).toBe(false)
    expect(JSON.stringify(byChar)).not.toContain('SecretDnd')
    expect(JSON.stringify(byChar)).not.toContain('SecretAway')

    // Strict '*CollTarget' MUST route to lobby account CollTarget and enforce its silent squelch!
    delivered.length = 0
    const byStrictAcct = await chat.whisperAsync('Sender', '*CollTarget', 'for lobby acct')
    expect(delivered).toHaveLength(0)
    expect(filterDispatches(byStrictAcct, 'CollTarget')).toEqual([])
    expect(byStrictAcct).toHaveLength(1)
    expect(byStrictAcct[0]!.event.kind).toBe('whisperSent')
    expect(JSON.stringify(byStrictAcct)).not.toContain('SecretDnd')

    // Step 2 precedence: lobby charName beats in-game accountName, and upgrades to in-game if that account is in-game
    chat.connect('LobbyOwner', { charName: 'OverlapName' })
    presence.add({
      accountName: 'OverlapName',
      charName: 'OtherChar',
      gameName: 'Game2',
      hasPassword: false,
    })
    delivered.length = 0
    const step2Lobby = await chat.whisperAsync('Sender', 'OverlapName', 'hits lobby char')
    expect(delivered).toHaveLength(0)
    expect(findDispatch(step2Lobby, 'LobbyOwner', 'whisper')?.event.text).toBe('hits lobby char')

    // Now LobbyOwner enters a game as 'LobbyOwnerGameChar' -> unprefixed 'OverlapName' matches LobbyOwner's lobby charName
    // and upgrades to deliver in-game to LobbyOwner with strictAccount: true!
    presence.add({
      accountName: 'LobbyOwner',
      charName: 'LobbyOwnerGameChar',
      gameName: 'Game3',
      hasPassword: false,
    })
    const step2Upgraded = await chat.whisperAsync('Sender', 'OverlapName', 'upgraded to game')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toEqual({
      recipientAccount: 'LobbyOwner',
      recipientCharName: 'LobbyOwnerGameChar',
      strictAccount: true,
      senderAccount: 'Sender',
      senderDisplayName: 'Scout',
      message: 'upgraded to game',
    })
    expect(filterDispatches(step2Upgraded, 'LobbyOwner', 'whisper')).toEqual([])
  })

  it('rejects overlong targets in whisperAsync and routeInGameWhisperAsync without prefix-matching 31-char online targets', async () => {
    const presence = new FakePresenceRegistry()
    const exact31 = 'P'.repeat(31)
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })
    chat.connect('LobbySender', { charName: 'Sender' })
    presence.add({
      accountName: exact31,
      charName: exact31,
      gameName: 'Game1',
      hasPassword: false,
    })

    const wRes = await chat.whisperAsync('LobbySender', `${exact31}Z`, 'no leak')
    expect(delivered).toEqual([])
    expect(wRes[0]!.event).toMatchObject({
      kind: 'error',
      text: `That user (${exact31}) is not logged on.`,
    })

    const gRes = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GScout',
      target: exact31,
      targetTooLong: true,
      rawText: 'no leak',
    })
    expect(delivered).toEqual([])
    expect(gRes.outcome).toBe('offline')
    expect(gRes.senderFeedback).toEqual([
      {
        chatType: 0x04,
        color: 0x01,
        senderName: '',
        message: `That user (${exact31}) is not logged on.`,
      },
    ])
  })
})

// ─── 5. Multi-Character /r Continuity & Cross-Account Isolation (I1) ─────────

describe('Multi-Character /r Continuity & Collision Safety (I1)', () => {
  it('routes /r to the exact whispering character on a multi-char account, falls back to *account when that char leaves, and rejects cross-account char hijacking', async () => {
    const presence = new FakePresenceRegistry()
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })

    // MultiAcct has TWO characters active in two rooms simultaneously
    presence.add({ accountName: 'MultiAcct', charName: 'CharOne', gameName: 'Room1', hasPassword: false })
    presence.add({ accountName: 'MultiAcct', charName: 'CharTwo', gameName: 'Room2', hasPassword: false })
    presence.add({ accountName: 'Bob', charName: 'BobHero', gameName: 'Room3', hasPassword: false })

    // CharTwo whispers Bob
    await chat.routeInGameWhisperAsync({
      senderAccount: 'MultiAcct',
      senderCharName: 'CharTwo',
      target: 'BobHero',
      rawText: 'hi from room 2',
    })
    expect(chat.getLastWhisperSender('Bob')).toEqual({
      accountName: 'MultiAcct',
      charName: 'CharTwo',
    })

    // 1. Bob runs /r -> MUST target CharTwo specifically (strictAccount: false)!
    delivered.length = 0
    const r1 = await chat.routeInGameWhisperAsync({
      senderAccount: 'Bob',
      senderCharName: 'BobHero',
      isReply: true,
      rawText: 'reply to room 2',
    })
    expect(r1.outcome).toBe('delivered_ingame')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({
      recipientAccount: 'MultiAcct',
      recipientCharName: 'CharTwo',
      strictAccount: false,
      message: 'reply to room 2',
    })

    // 2. CharTwo leaves Room 2, AND another account 'EvilAcct' logs in with charName 'CharTwo'!
    //    Bob's /r MUST reject EvilAcct and fall back to *MultiAcct (reaching CharOne with strictAccount: true)!
    presence.removeChar('CharTwo')
    presence.add({ accountName: 'EvilAcct', charName: 'CharTwo', gameName: 'TrapRoom', hasPassword: false })
    delivered.length = 0
    const r2 = await chat.routeInGameWhisperAsync({
      senderAccount: 'Bob',
      senderCharName: 'BobHero',
      isReply: true,
      rawText: 'still for MultiAcct only',
    })
    expect(r2.outcome).toBe('delivered_ingame')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({
      recipientAccount: 'MultiAcct',
      recipientCharName: 'CharOne',
      strictAccount: true,
      message: 'still for MultiAcct only',
    })

    // 3. MultiAcct leaves all games and connects to lobby -> Bob's /r delivers to MultiAcct in lobby!
    presence.removeAccount('MultiAcct')
    chat.connect('MultiAcct', { charName: 'LobbyChar' })
    delivered.length = 0
    const r3 = await chat.routeInGameWhisperAsync({
      senderAccount: 'Bob',
      senderCharName: 'BobHero',
      isReply: true,
      rawText: 'welcome back to lobby',
    })
    expect(r3.outcome).toBe('delivered_lobby')
    expect(delivered).toEqual([])
    expect(findDispatch(r3.lobbyDispatches, 'MultiAcct', 'whisper')?.event.text).toBe(
      'welcome back to lobby',
    )

    // 4. MultiAcct disconnects completely -> Bob's /r reports *MultiAcct offline (never hits EvilAcct!)
    chat.disconnect('MultiAcct')
    const r4 = await chat.routeInGameWhisperAsync({
      senderAccount: 'Bob',
      senderCharName: 'BobHero',
      isReply: true,
      rawText: 'gone now',
    })
    expect(r4.outcome).toBe('offline')
    expect(r4.senderFeedback).toEqual([
      {
        chatType: 0x04,
        color: 0x01,
        senderName: '',
        message: 'That user (*MultiAcct) is not logged on.',
      },
    ])

    // 5. Cross-boundary Lobby -> In-Game /r & /reply via sayAsync / handleCommandAsync + in-game self-whisper preserves /r
    chat.connect('LobbyPeer', { charName: 'LPal' })
    const g2l = await chat.routeInGameWhisperAsync({
      senderAccount: 'Bob',
      senderCharName: 'BobHero',
      target: 'LPal',
      rawText: 'ping lobby peer',
    })
    expect(g2l.outcome).toBe('delivered_lobby')
    delivered.length = 0
    const lReply = await chat.sayAsync('LobbyPeer', '/r\tcopy that!')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toEqual({
      recipientAccount: 'Bob',
      recipientCharName: 'BobHero',
      strictAccount: false,
      senderAccount: 'LobbyPeer',
      senderDisplayName: 'LPal',
      message: 'copy that!',
    })
    expect(findDispatch(lReply, 'LobbyPeer', 'whisperSent')?.event).toMatchObject({
      username: 'BobHero',
      text: 'copy that!',
    })
    // Bob's /r target is now LobbyPeer; Bob self-whispers in-game -> allowed & preserves LobbyPeer as /r target!
    expect(chat.getLastWhisperSender('Bob')).toEqual({
      accountName: 'LobbyPeer',
      charName: 'LPal',
    })
    delivered.length = 0
    const selfGame = await chat.routeInGameWhisperAsync({
      senderAccount: 'Bob',
      senderCharName: 'BobHero',
      target: 'BobHero',
      rawText: 'self memo',
    })
    expect(selfGame.outcome).toBe('delivered_ingame')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.recipientAccount).toBe('Bob')
    expect(chat.getLastWhisperSender('Bob')).toEqual({
      accountName: 'LobbyPeer',
      charName: 'LPal',
    })
  })
})

// ─── 6. Bidirectional Zero-Oracle Squelch & Fault Isolation ──────────────────

describe('Bidirectional Zero-Oracle Squelch Across Lobby & In-Game', () => {
  it('enforces persistent SocialService squelch when in-game target has no /ws/chat, with zero DND/away oracle and zero /r mutation', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    await seedAccounts(accounts, ['TargetAcct', 'LobbySender', 'GameSender'])
    const social = new SocialService({
      store: new InMemorySocialStore(),
      accounts,
      clock,
    })
    await social.squelch('TargetAcct', 'LobbySender')
    await social.squelch('TargetAcct', 'GameSender')

    const presence = new FakePresenceRegistry()
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      clock,
      social,
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })

    // TargetAcct sets /dnd & /away in lobby, enters game, then closes /ws/chat!
    chat.connect('TargetAcct', { charName: 'QuietSorc' })
    chat.handleCommand('TargetAcct', '/dnd SecretDnd42')
    chat.handleCommand('TargetAcct', '/away SecretAway42')
    presence.add({ accountName: 'TargetAcct', charName: 'QuietSorc', gameName: 'Solo', hasPassword: false })
    chat.disconnect('TargetAcct')

    chat.connect('LobbySender', { charName: 'NoisyLobby' })
    presence.add({ accountName: 'GameSender', charName: 'NoisyGame', gameName: 'RoomA', hasPassword: false })

    // 1. Lobby -> In-Game-only squelching target: 0 deliveries, echo ONLY, zero DND/away oracle, zero /r update
    const lRes = await chat.whisperAsync('LobbySender', 'QuietSorc', 'can you hear me?')
    expect(delivered).toEqual([])
    expect(lRes).toHaveLength(1)
    expect(lRes[0]!.event).toMatchObject({
      kind: 'whisperSent',
      username: 'QuietSorc',
      text: 'can you hear me?',
    })
    expect(JSON.stringify(lRes)).not.toContain('SecretDnd42')
    expect(JSON.stringify(lRes)).not.toContain('SecretAway42')
    expect(chat.getLastWhisperSender('TargetAcct')).toBeUndefined()

    // 2. In-Game -> In-Game-only squelching target: outcome 'squelched', 0 deliveries, echo ONLY, zero oracle
    const gRes = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'NoisyGame',
      target: 'QuietSorc',
      rawText: 'hello?',
    })
    expect(delivered).toEqual([])
    expect(gRes.outcome).toBe('squelched')
    expect(gRes.lobbyDispatches).toEqual([])
    expect(gRes.senderFeedback).toEqual([
      {
        chatType: 0x06,
        color: 0x02,
        senderName: 'QuietSorc',
        message: 'hello?',
      },
    ])
    expect(chat.getLastWhisperSender('TargetAcct')).toBeUndefined()

    // 3. In-Game -> Lobby squelching target (with DND/away): outcome 'squelched', 0 lobbyDispatches, zero oracle
    chat.connect('LobbySquelcher', { charName: 'SilentPal', squelchedAccounts: ['GameSender'] })
    chat.handleCommand('LobbySquelcher', '/dnd LobbyDnd99')
    chat.handleCommand('LobbySquelcher', '/away LobbyAway99')
    const g2lSq = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'NoisyGame',
      target: 'SilentPal',
      rawText: 'ping lobby',
    })
    expect(g2lSq.outcome).toBe('squelched')
    expect(g2lSq.lobbyDispatches).toEqual([])
    expect(g2lSq.senderFeedback).toEqual([
      {
        chatType: 0x06,
        color: 0x02,
        senderName: 'SilentPal',
        message: 'ping lobby',
      },
    ])
    expect(chat.getLastWhisperSender('LobbySquelcher')).toBeUndefined()
  })

  it('fault-isolates SocialService.isSquelched STORAGE_ERROR without breaking whisper delivery', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    await seedAccounts(accounts, ['Alice', 'Bob'])
    const failingStore: SocialStore = {
      get: async () => {
        throw new RealmDomainError('STORAGE_ERROR', 'Simulated corrupt social file', 500)
      },
      save: async (rec) => rec,
      listAll: async () => [],
    }
    const social = new SocialService({ store: failingStore, accounts, clock })
    const presence = new FakePresenceRegistry()
    presence.add({ accountName: 'Bob', charName: 'BobSorc', gameName: 'G1', hasPassword: false })
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      clock,
      social,
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })
    chat.connect('Alice', { charName: 'AliceAma' })

    const res = await chat.whisperAsync('Alice', 'BobSorc', 'still works')
    expect(delivered).toHaveLength(1)
    expect(findDispatch(res, 'Alice', 'whisperSent')?.event.text).toBe('still works')
  })
})

// ─── 7. C2 Concurrency, TOCTOU, Crash Resilience & All 4 Fallback Branches ───

describe('Mid-Flight Fallback (All 4 Sub-Outcomes), Crash Resilience & Post-Await TOCTOU Guards (C2)', () => {
  it('handles all 4 explicit mid-flight fallback sub-outcomes + thrown worker crash for BOTH lobby and in-game senders', async () => {
    const presence = new FakePresenceRegistry()
    let deliverMode: 'false' | 'throw' = 'false'
    let onDeliverStart: (() => void) | undefined

    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async () => {
        onDeliverStart?.()
        if (deliverMode === 'throw') {
          throw new Error('Worker crashed / RPC timed out')
        }
        return false
      },
    })

    chat.connect('LobbySender', { charName: 'LSender' })
    presence.add({ accountName: 'GameSender', charName: 'GSender', gameName: 'RoomA', hasPassword: false })
    presence.add({ accountName: 'Target', charName: 'TChar', gameName: 'RoomB', hasPassword: false })

    // Sub-outcome 4: Target NOT in lobby when in-game delivery returns false (and when it throws!)
    for (const mode of ['false', 'throw'] as const) {
      deliverMode = mode
      const lOff = await chat.whisperAsync('LobbySender', 'TChar', 'hi')
      expect(lOff).toHaveLength(1)
      expect(lOff[0]!.event).toMatchObject({
        kind: 'error',
        text: 'That user (TChar) is not logged on.',
      })
      expect(chat.getLastWhisperSender('Target')).toBeUndefined()

      const gOff = await chat.routeInGameWhisperAsync({
        senderAccount: 'GameSender',
        senderCharName: 'GSender',
        target: 'TChar',
        rawText: 'hi',
      })
      expect(gOff.outcome).toBe('offline')
      expect(gOff.lobbyDispatches).toEqual([])
      expect(gOff.senderFeedback).toEqual([
        {
          chatType: 0x04,
          color: 0x01,
          senderName: '',
          message: 'That user (TChar) is not logged on.',
        },
      ])
    }

    // Sub-outcome 3: Target IS in lobby (with /away) -> falls back to lobby delivery!
    deliverMode = 'throw'
    chat.connect('Target', { charName: 'TLobby' })
    chat.handleCommand('Target', '/away Brb')
    const lFall = await chat.whisperAsync('LobbySender', 'TChar', 'fallback lobby')
    expect(findDispatch(lFall, 'Target', 'whisper')?.event.text).toBe('fallback lobby')
    expect(findDispatch(lFall, 'LobbySender', 'whisperSent')?.event.username).toBe('TLobby')
    expect(findDispatch(lFall, 'LobbySender', 'info')?.event.text).toBe('TLobby is away (Brb).')
    expect(chat.getLastWhisperSender('Target')?.accountName).toBe('LobbySender')

    const gFall = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GSender',
      target: 'TChar',
      rawText: 'game fallback lobby',
    })
    expect(gFall.outcome).toBe('delivered_lobby')
    expect(findDispatch(gFall.lobbyDispatches, 'Target', 'whisper')?.event.text).toBe(
      'game fallback lobby',
    )
    expect(gFall.senderFeedback).toEqual([
      { chatType: 0x06, color: 0x02, senderName: 'TLobby', message: 'game fallback lobby' },
      { chatType: 0x04, color: 0x04, senderName: '', message: 'TLobby is away (Brb).' },
    ])
    expect(chat.getLastWhisperSender('Target')?.accountName).toBe('GameSender')

    // Sub-outcome 2: Target enables /dnd MID-FLIGHT while inGameWhisperDeliver fails -> DND notice, zero lobby whisper, zero /r change
    deliverMode = 'false'
    onDeliverStart = () => {
      chat.handleCommand('Target', '/dnd MidFlightDnd')
    }
    const lDnd = await chat.whisperAsync('LobbySender', 'TChar', 'should dnd')
    expect(filterDispatches(lDnd, 'Target')).toEqual([])
    expect(lDnd).toHaveLength(1)
    expect(lDnd[0]!.event).toMatchObject({
      kind: 'info',
      text: 'TLobby is unavailable (MidFlightDnd).',
    })
    expect(chat.getLastWhisperSender('Target')?.accountName).toBe('GameSender')

    chat.handleCommand('Target', '/dnd') // clear before next test
    const gDnd = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GSender',
      target: 'TChar',
      rawText: 'should dnd too',
    })
    expect(gDnd.outcome).toBe('dnd')
    expect(gDnd.lobbyDispatches).toEqual([])
    expect(gDnd.senderFeedback).toEqual([
      { chatType: 0x04, color: 0x04, senderName: '', message: 'TLobby is unavailable (MidFlightDnd).' },
    ])

    // Sub-outcome 1: Target squelches sender MID-FLIGHT while inGameWhisperDeliver fails -> silent suppression!
    chat.handleCommand('Target', '/dnd') // clear
    onDeliverStart = () => {
      chat.addUserSquelch('Target', 'LobbySender')
      chat.addUserSquelch('Target', 'GameSender')
      chat.handleCommand('Target', '/dnd HiddenDnd')
    }
    const lSq = await chat.whisperAsync('LobbySender', 'TChar', 'silent fall')
    expect(filterDispatches(lSq, 'Target')).toEqual([])
    expect(lSq).toHaveLength(1)
    expect(lSq[0]!.event.kind).toBe('whisperSent')
    expect(JSON.stringify(lSq)).not.toContain('HiddenDnd')

    chat.removeUserSquelch('Target', 'GameSender')
    chat.handleCommand('Target', '/dnd') // clear
    const gSq = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GSender',
      target: 'TChar',
      rawText: 'silent game fall',
    })
    expect(gSq.outcome).toBe('squelched')
    expect(gSq.lobbyDispatches).toEqual([])
    expect(gSq.senderFeedback).toEqual([
      { chatType: 0x06, color: 0x02, senderName: 'TLobby', message: 'silent game fall' },
    ])
    onDeliverStart = undefined
  })

  it('guards against stale sender sessions (disconnect & reconnect) after every await in whisperAsync & replyAsync', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    await seedAccounts(accounts, ['Sender', 'Target'])
    const baseStore = new InMemorySocialStore()

    let releaseSocial!: () => void
    let socialGate: Promise<void> = Promise.resolve()
    const gatedStore: SocialStore = {
      get: async (acct) => {
        await socialGate
        return baseStore.get(acct)
      },
      save: (rec) => baseStore.save(rec),
      listAll: () => baseStore.listAll(),
    }
    const social = new SocialService({ store: gatedStore, accounts, clock })

    const presence = new FakePresenceRegistry()
    presence.add({ accountName: 'Target', charName: 'TChar', gameName: 'G1', hasPassword: false })

    let releaseDeliver!: () => void
    let onDeliverStarted: (() => void) | undefined
    let deliverGate: Promise<void> = Promise.resolve()
    let deliverResult = false
    let deliverCalls = 0

    const chat = new ChatChannelService({
      clock,
      social,
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async () => {
        deliverCalls++
        const notify = onDeliverStarted
        onDeliverStarted = undefined
        notify?.()
        await deliverGate
        return deliverResult
      },
    })

    // 1. Sender disconnects during `await social.isSquelched(...)` -> returns [], NEVER calls inGameWhisperDeliver!
    chat.connect('Sender', { charName: 'S1' })
    socialGate = new Promise<void>((res) => {
      releaseSocial = res
    })
    const pDiscSq = chat.whisperAsync('Sender', 'TChar', 'hi')
    chat.disconnect('Sender')
    releaseSocial()
    expect(await pDiscSq).toEqual([])
    expect(deliverCalls).toBe(0)

    // 2. Sender reconnects (new session object) during `await social.isSquelched(...)` -> returns [], NEVER calls inGameWhisperDeliver!
    chat.connect('Sender', { charName: 'S1' })
    socialGate = new Promise<void>((res) => {
      releaseSocial = res
    })
    const pReconnSq = chat.whisperAsync('Sender', 'TChar', 'hi')
    chat.connect('Sender', { charName: 'S2' })
    releaseSocial()
    expect(await pReconnSq).toEqual([])
    expect(deliverCalls).toBe(0)

    // 3. Sender disconnects during `await inGameWhisperDeliver(...)` when delivery returns false ->
    //    MUST return [] and NEVER deliver lobby fallback!
    socialGate = Promise.resolve()
    chat.connect('Target', { charName: 'TLobby' }) // Target also in lobby!
    deliverResult = false
    deliverGate = new Promise<void>((res) => {
      releaseDeliver = res
    })
    const deliverStartedFalse = new Promise<void>((res) => {
      onDeliverStarted = res
    })
    const pDiscDelFalse = chat.whisperAsync('Sender', 'TChar', 'no fallback after disc')
    await deliverStartedFalse
    chat.disconnect('Sender')
    releaseDeliver()
    expect(await pDiscDelFalse).toEqual([])
    expect(deliverCalls).toBe(1)
    expect(chat.getLastWhisperSender('Target')).toBeUndefined()

    // 4. Sender disconnects during `await inGameWhisperDeliver(...)` when delivery succeeds ->
    //    returns [] (no stale dispatches to old sender), while Target's /r records confirmed whisper.
    chat.connect('Sender', { charName: 'S3' })
    deliverResult = true
    deliverGate = new Promise<void>((res) => {
      releaseDeliver = res
    })
    const deliverStartedTrue = new Promise<void>((res) => {
      onDeliverStarted = res
    })
    const pDiscDelTrue = chat.whisperAsync('Sender', 'TChar', 'delivered before disc')
    await deliverStartedTrue
    chat.disconnect('Sender')
    releaseDeliver()
    expect(await pDiscDelTrue).toEqual([])
    expect(chat.getLastWhisperSender('Target')).toEqual({
      accountName: 'Sender',
      charName: 'S3',
    })

    // 5. replyAsync stale-session guard: Sender disconnects during `await social.isSquelched` on /r -> returns [], never delivers!
    chat.disconnect('Target')
    chat.connect('Sender', { charName: 'S4' })
    await chat.routeInGameWhisperAsync({
      senderAccount: 'Target',
      senderCharName: 'TChar',
      target: 'S4',
      rawText: 'whisper so sender has /r',
    })
    const callsBeforeReply = deliverCalls
    deliverGate = Promise.resolve()
    socialGate = new Promise<void>((res) => {
      releaseSocial = res
    })
    const pReplyDisc = chat.replyAsync('Sender', 'replying before disc')
    chat.disconnect('Sender')
    releaseSocial()
    expect(await pReplyDisc).toEqual([])
    expect(deliverCalls).toBe(callsBeforeReply)
  })

  it('performs post-await live squelch, live DND, and live presence TOCTOU re-checks before calling inGameWhisperDeliver', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    await seedAccounts(accounts, ['LobbySender', 'GameSender', 'Target'])
    const baseStore = new InMemorySocialStore()

    let onSocialAwait: (() => void) | undefined
    const racingStore: SocialStore = {
      get: async (acct) => {
        const rec = await baseStore.get(acct)
        onSocialAwait?.()
        return rec
      },
      save: (rec) => baseStore.save(rec),
      listAll: () => baseStore.listAll(),
    }
    const social = new SocialService({ store: racingStore, accounts, clock })
    const presence = new FakePresenceRegistry()
    let deliverCalls = 0

    const chat = new ChatChannelService({
      clock,
      social,
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async () => {
        deliverCalls++
        return true
      },
    })

    chat.connect('LobbySender', { charName: 'LSender' })
    presence.add({ accountName: 'GameSender', charName: 'GSender', gameName: 'RoomA', hasPassword: false })
    presence.add({ accountName: 'Target', charName: 'TChar', gameName: 'RoomB', hasPassword: false })

    // Case A: During `await social.isSquelched`, Target connects to /ws/chat with sender squelched ->
    //         suppressed as squelched WITHOUT ever calling inGameWhisperDeliver!
    onSocialAwait = () => {
      chat.connect('Target', { charName: 'TLobby', squelchedAccounts: ['LobbySender', 'GameSender'] })
    }
    const rSqLobby = await chat.whisperAsync('LobbySender', 'TChar', 'race squelch')
    expect(deliverCalls).toBe(0)
    expect(rSqLobby).toHaveLength(1)
    expect(rSqLobby[0]!.event.kind).toBe('whisperSent')

    chat.disconnect('Target')
    const rSqGame = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GSender',
      target: 'TChar',
      rawText: 'race squelch game',
    })
    expect(deliverCalls).toBe(0)
    expect(rSqGame.outcome).toBe('squelched')

    // Case B: During `await social.isSquelched`, Target opens /ws/chat and enables /dnd ->
    //         rejected as DND WITHOUT calling inGameWhisperDeliver!
    chat.disconnect('Target')
    onSocialAwait = () => {
      chat.connect('Target', { charName: 'TLobby' })
      chat.handleCommand('Target', '/dnd RaceDnd')
    }
    const rDndGame = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GSender',
      target: 'TChar',
      rawText: 'race dnd',
    })
    expect(deliverCalls).toBe(0)
    expect(rDndGame.outcome).toBe('dnd')
    expect(rDndGame.senderFeedback[0]!.message).toContain('RaceDnd')

    // Case C: During `await social.isSquelched`, Target leaves the game and joins lobby ->
    //         skips inGameWhisperDeliver completely and delivers straight to lobby!
    chat.handleCommand('Target', '/dnd')
    chat.disconnect('Target')
    onSocialAwait = () => {
      presence.removeAccount('Target')
      chat.connect('Target', { charName: 'TLobbyNow' })
    }
    const rLeftToLobby = await chat.routeInGameWhisperAsync({
      senderAccount: 'GameSender',
      senderCharName: 'GSender',
      target: 'TChar',
      rawText: 'left game for lobby',
    })
    expect(deliverCalls).toBe(0)
    expect(rLeftToLobby.outcome).toBe('delivered_lobby')
    expect(findDispatch(rLeftToLobby.lobbyDispatches, 'Target', 'whisper')?.event.text).toBe(
      'left game for lobby',
    )
    onSocialAwait = undefined
  })
})

// ─── 8. Ephemeral /dnd, /away, /r Lifecycle, /whois Parity & Offline Pruning ─

describe('Ephemeral /dnd, /away, /r Lifecycle, /whois Parity & Offline Pruning (I2)', () => {
  it('preserves /dnd, /away, and /r across /ws/chat disconnect while in-game, stays consistent with /whois, hydrates on reconnect, and lazily purges once offline', async () => {
    const presence = new FakePresenceRegistry()
    const delivered: InGameWhisperDeliveryInput[] = []
    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async (input) => {
        delivered.push(input)
        return true
      },
    })

    chat.connect('Scout', { charName: 'Watcher' })
    chat.connect('Alice', { charName: 'IceSorc' })
    chat.connect('Bob', { charName: 'BobBarb' })

    // Alice sets /dnd and /away in lobby, receives a whisper from Bob (before DND), then enters game and closes /ws/chat
    await chat.whisperAsync('Bob', 'Alice', 'hello before dnd')
    chat.handleCommand('Alice', '/away Grabbing snack')
    chat.handleCommand('Alice', '/dnd UberRun')

    presence.add({
      accountName: 'Alice',
      charName: 'IceSorc',
      gameName: 'Ubers01',
      hasPassword: false,
      expansion: true,
    })
    chat.disconnect('Alice')

    // While in-game (no /ws/chat): ephemeral /dnd, /away, /r are preserved!
    expect(chat.getUserDndMessage('Alice')).toBe('UberRun')
    expect(chat.getUserAwayMessage('Alice')).toBe('Grabbing snack')
    expect(chat.getLastWhisperSender('Alice')).toEqual({
      accountName: 'Bob',
      charName: 'BobBarb',
    })

    // /whois, /where, /whereis reflect preserved DND & away!
    for (const alias of ['whois', 'where', 'whereis'] as const) {
      const wInfo = chat.handleCommand('Scout', `/${alias} IceSorc`)
      expect(wInfo[0]!.event.text).toBe(
        'IceSorc (*Alice) is using Diablo II Lord of Destruction, in game Ubers01 (DND: UberRun; away: Grabbing snack).',
      )
    }

    // clearOfflineEphemeralState is a NO-OP while still online in-game!
    chat.clearOfflineEphemeralState('Alice')
    expect(chat.getUserDndMessage('Alice')).toBe('UberRun')

    // Whispers to Alice while in-game enforce preserved /dnd
    const blockedByDnd = await chat.whisperAsync('Bob', 'IceSorc', 'ping?')
    expect(delivered).toEqual([])
    expect(blockedByDnd[0]!.event).toMatchObject({
      kind: 'info',
      text: 'IceSorc is unavailable (UberRun).',
    })

    // Reopening /ws/chat while STILL in-game hydrates user.dndMessage & user.awayMessage
    chat.connect('Alice', { charName: 'IceSorc' })
    expect(chat.getUserInfo('Alice')).toMatchObject({
      dndMessage: 'UberRun',
      awayMessage: 'Grabbing snack',
    })
    // Cancelling /dnd works immediately and lets whispers through with preserved /away notice!
    const cancelDnd = chat.handleCommand('Alice', '/dnd')
    expect(cancelDnd[0]!.event.text).toBe('Do Not Disturb mode cancelled.')
    expect(chat.getUserDndMessage('Alice')).toBeUndefined()
    chat.disconnect('Alice') // close /ws/chat again while still in-game -> away still preserved!
    const wWithAway = await chat.whisperAsync('Bob', 'IceSorc', 'still away?')
    expect(delivered).toHaveLength(1)
    expect(findDispatch(wWithAway, 'Bob', 'info')?.event.text).toBe(
      'IceSorc is away (Grabbing snack).',
    )

    // Alice leaves the game (now completely offline: neither in users nor in presenceLookup)
    // WITHOUT calling clearOfflineEphemeralState: lazy reads MUST purge stale state!
    presence.removeAccount('Alice')
    expect(chat.getUserAwayMessage('Alice')).toBeUndefined()
    expect(chat.getLastWhisperSender('Alice')).toBeUndefined()

    // Re-test fresh connect() lazy purge without prior getter reads:
    chat.connect('Alice', { charName: 'IceSorc' })
    chat.handleCommand('Alice', '/dnd OldDnd')
    chat.handleCommand('Alice', '/away OldAway')
    presence.add({ accountName: 'Alice', charName: 'IceSorc', gameName: 'G2', hasPassword: false })
    chat.disconnect('Alice')
    presence.removeAccount('Alice')
    // Directly reconnect to /ws/chat (no getter or clearOfflineEphemeralState called in between!)
    chat.connect('Alice', { charName: 'IceSorc' })
    expect(chat.getUserInfo('Alice')?.dndMessage).toBeUndefined()
    expect(chat.getUserInfo('Alice')?.awayMessage).toBeUndefined()
    expect(chat.getLastWhisperSender('Alice')).toBeUndefined()

    // Explicit clearOfflineEphemeralState removes entry once offline
    chat.handleCommand('Alice', '/dnd TempDnd')
    presence.add({ accountName: 'Alice', charName: 'IceSorc', gameName: 'G3', hasPassword: false })
    chat.disconnect('Alice')
    presence.removeAccount('Alice')
    chat.clearOfflineEphemeralState('Alice')
    // Even if Alice enters a new game later, stale DND is gone
    presence.add({ accountName: 'Alice', charName: 'IceSorc', gameName: 'G4', hasPassword: false })
    expect(chat.getUserDndMessage('Alice')).toBeUndefined()
  })

  it('maintains cross-account collision isolation in /whois when colliding account has preserved ephemeral DND/away', () => {
    const presence = new FakePresenceRegistry()
    const chat = new ChatChannelService({ presenceLookup: presence.lookup })

    chat.connect('Viewer', { charName: 'Scout' })
    // Account 'Bob' sets /dnd SecretBobDnd, enters game as 'BobRealChar', and closes /ws/chat
    chat.connect('Bob', { charName: 'BobRealChar' })
    chat.handleCommand('Bob', '/dnd SecretBobDnd')
    presence.add({ accountName: 'Bob', charName: 'BobRealChar', gameName: 'BobGame', hasPassword: false })
    chat.disconnect('Bob')

    // Account 'Alice' is in-game as charName 'Bob' (no DND, no away)
    presence.add({ accountName: 'Alice', charName: 'Bob', gameName: 'AliceGame', hasPassword: false })

    const res = chat.handleCommand('Viewer', '/whois Bob')
    expect(res[0]!.event.text).toBe(
      'Bob (*Alice) is using Diablo II Lord of Destruction, in game AliceGame.',
    )
    expect(res[0]!.event.text).not.toContain('SecretBobDnd')

    // Meanwhile /whois *Bob shows Bob's own preserved DND cleanly
    const resBob = chat.handleCommand('Viewer', '/whois *Bob')
    expect(resBob[0]!.event.text).toBe(
      'BobRealChar (*Bob) is using Diablo II Lord of Destruction, in game BobGame (DND: SecretBobDnd).',
    )
  })

  it('guards against stale sender sessions after await even when liveRecipient is connected (sqCheck.awaited === false)', async () => {
    const presence = new FakePresenceRegistry()
    let deliverCalls = 0
    const chat = new ChatChannelService({
      presenceLookup: presence.lookup,
      inGameWhisperDeliver: async () => {
        deliverCalls++
        return true
      },
    })

    // 1. Disconnected sender -> Lobby target: whisperAsync suspends on await checkSquelchedAsync,
    //    so synchronous disconnect must abort delivery, echo, and /r mutation.
    chat.connect('Alice', { charName: 'AliceOld' })
    chat.connect('Bob', { charName: 'BobLobby' })
    const pDisc = chat.whisperAsync('Alice', 'Bob', 'from_disconnected_alice')
    chat.disconnect('Alice')
    const discDispatches = await pDisc
    expect(discDispatches).toEqual([])
    expect(chat.getLastWhisperSender('Bob')).toBeUndefined()

    // 2. Reconnected sender -> Lobby target: stale AliceOld session must not emit after AliceNew connects.
    chat.connect('Alice', { charName: 'AliceOld' })
    const pReconn = chat.whisperAsync('Alice', 'Bob', 'from_stale_reconnected_alice')
    chat.disconnect('Alice')
    chat.connect('Alice', { charName: 'AliceNew' })
    const reconnDispatches = await pReconn
    expect(reconnDispatches).toEqual([])
    expect(chat.getLastWhisperSender('Bob')).toBeUndefined()

    // 3. Disconnected sender -> Dual-connected target (in-game + lobby): must return [] BEFORE
    //    invoking inGameWhisperDeliver and without mutating Bob's /r target.
    presence.add({ accountName: 'Bob', charName: 'BobGame', gameName: 'DualRoom', hasPassword: false })
    const pDual = chat.whisperAsync('Alice', 'Bob', 'from_disconnected_alice_dual')
    chat.disconnect('Alice')
    const dualDispatches = await pDual
    expect(dualDispatches).toEqual([])
    expect(deliverCalls).toBe(0)
    expect(chat.getLastWhisperSender('Bob')).toBeUndefined()
  })

  it('normalizes U+FEFF (BOM/ZWNBSP) consistently with whitespace in parseInGameWhisperInput', () => {
    expect(parseInGameWhisperInput('/w\ufeffBob secret')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'secret',
    })
    expect(parseInGameWhisperInput('/r\ufeffreply text')).toEqual({
      kind: 'reply',
      command: 'r',
      text: 'reply text',
    })
    expect(parseInGameWhisperInput('/w Bob\ufeffx secret')).toEqual({
      kind: 'whisper',
      command: 'w',
      target: 'Bob',
      text: 'x secret',
    })
  })
})
