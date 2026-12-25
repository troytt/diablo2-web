/**
 * Pure black-box unit tests for Issue #2206:
 * - `GameDirectoryService.findPlayerGame` read-only presence lookup (never leaks passwords)
 * - `ChatChannelService` query commands (`/whois`, `/where`, `/whereis`, `/time`, `/stats` sync & async)
 * - Protected system channel enforcement & custom channel operator lifecycle (`/designate`, `/op`, `/kick`, `/ban`, `/unban`)
 * - Updated `/help` (`/?`) single-dispatch contract
 */

import { describe, expect, it } from 'vitest'
import { CHAR_CLASS_NAMES, type CharClassId } from '../../src/netproto/index.ts'
import {
  CHAT_EVENT_IDS,
  CHAT_USER_FLAGS,
  ChatChannelService,
  DEFAULT_CHAT_CHANNEL,
  DEFAULT_MAX_BANS_PER_CHANNEL,
  DEFAULT_PROTECTED_SYSTEM_CHANNELS,
  GameDirectoryService,
  unixSecondsToWindowsFileTime,
  type ChatCharacterStatsInfo,
  type ChatDispatch,
  type ChatGamePresence,
  type ChatStatsLookupQuery,
  type ChatUserLookupQuery,
  type RealmClock,
} from '../../src/server-host/index.ts'

function createFakeClock(initialMs = 1_700_000_000_000): RealmClock & {
  advance(ms: number): void
  set(ms: number): void
} {
  let now = initialMs
  return {
    nowMs: () => now,
    advance(ms: number): void {
      now += ms
    },
    set(ms: number): void {
      now = ms
    },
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

describe('GameDirectoryService.findPlayerGame (Issue #2206)', () => {
  it('resolves players by charName, accountName, and strict *accountName with charName precedence and zero password leakage', () => {
    const clock = createFakeClock(1_700_000_000_000)
    const dir = new GameDirectoryService({ clock })
    const ft = unixSecondsToWindowsFileTime(1_700_000_000)

    const expScLad = {
      charName: 'IceSorc',
      accountName: 'Alice',
      charClass: 1 as CharClassId,
      level: 85,
      statusFlags: 0x60,
      progression: 10,
      playerInfoFileTime: ft,
    }
    const classicHc = {
      charName: 'Alice', // Deliberate charName === other player's accountName collision
      accountName: 'Bob',
      charClass: 3 as CharClassId,
      level: 42,
      statusFlags: 0x04,
      progression: 4,
      playerInfoFileTime: ft,
    }

    const pubGame = dir.createGame({
      name: 'BaalRun01',
      difficulty: 2,
      creator: expScLad,
    })
    const privGame = dir.createGame({
      name: 'SecretVault',
      password: 'SecretPass99',
      difficulty: 0,
      creator: classicHc,
    })

    dir.addPlayer(pubGame.gameId, { name: 'IceSorc', accountName: 'Alice', charClass: 1, level: 85 })
    dir.addPlayer(privGame.gameId, { name: 'Alice', accountName: 'Bob', charClass: 3, level: 42 })

    // 1. Lookup by charName (case-insensitive)
    const byChar = dir.findPlayerGame('icesorc')
    expect(byChar).toEqual({
      charName: 'IceSorc',
      accountName: 'Alice',
      charClass: 1,
      level: 85,
      gameId: pubGame.gameId,
      gameName: 'BaalRun01',
      hasPassword: false,
      difficulty: 2,
      expansion: true,
      hardcore: false,
      ladder: true,
    })

    // 2. Non-strict query 'Alice' prefers exact charName ('Alice' on account Bob) over accountName ('Alice')
    const charWins = dir.findPlayerGame('alice')
    expect(charWins).not.toBeNull()
    expect(charWins!.charName).toBe('Alice')
    expect(charWins!.accountName).toBe('Bob')
    expect(charWins!.gameName).toBe('SecretVault')
    expect(charWins!.hasPassword).toBe(true)
    expect(charWins!.expansion).toBe(false)
    expect(charWins!.hardcore).toBe(true)
    // Password must NEVER exist on the returned presence object
    expect('password' in charWins!).toBe(false)
    expect(JSON.stringify(charWins)).not.toContain('SecretPass99')

    // 3. Strict '*Alice' MUST match accountName 'Alice', NOT charName 'Alice'
    const strictAcct = dir.findPlayerGame('*ALICE')
    expect(strictAcct).not.toBeNull()
    expect(strictAcct!.accountName).toBe('Alice')
    expect(strictAcct!.charName).toBe('IceSorc')
    expect(strictAcct!.gameName).toBe('BaalRun01')
    expect(strictAcct!.hasPassword).toBe(false)

    // 4. Lookup by accountName when no charName collides
    const byAcct = dir.findPlayerGame('bob')
    expect(byAcct?.accountName).toBe('Bob')
    expect(byAcct?.hasPassword).toBe(true)

    // 5. Strict '*charName' does not match charName
    expect(dir.findPlayerGame('*IceSorc')).toBeNull()

    // 6. Empty, whitespace, bare '*', unknown, and post-removal queries return null
    expect(dir.findPlayerGame('')).toBeNull()
    expect(dir.findPlayerGame('   ')).toBeNull()
    expect(dir.findPlayerGame('*')).toBeNull()
    expect(dir.findPlayerGame('NoSuchPlayer')).toBeNull()

    dir.removePlayer(pubGame.gameId, 'IceSorc')
    expect(dir.findPlayerGame('IceSorc')).toBeNull()
    expect(dir.findPlayerGame('*Alice')).toBeNull()
  })
})

describe('ChatChannelService Query Commands: /time, /whois, /where, /whereis, /stats (Issue #2206)', () => {
  it('/time formats deterministic UTC from injected RealmClock and handles missing or non-finite clocks', () => {
    // 1_700_000_000_000 ms === 2023-11-14T22:13:20.000Z
    const clock = createFakeClock(1_700_000_000_000)
    const chat = new ChatChannelService({ clock })
    chat.connect('Alice', { charName: 'IceSorc' })

    const r1 = chat.handleCommand('Alice', '/time')
    expect(r1).toHaveLength(1)
    expect(r1[0]!.targetAccount).toBe('Alice')
    expect(r1[0]!.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.info,
      kind: 'info',
      text: 'Server time: 2023-11-14 22:13:20 UTC',
    })

    // Advancing clock updates output deterministically; trailing args are ignored.
    clock.advance(65_000)
    const r2 = chat.handleCommand('Alice', '/time ignored extra args')
    expect(r2[0]!.event.text).toBe('Server time: 2023-11-14 22:14:25 UTC')

    // Zero-padded edge timestamp (2025-01-02T03:04:05.000Z)
    clock.set(Date.UTC(2025, 0, 2, 3, 4, 5))
    expect(chat.handleCommand('Alice', '/time')[0]!.event.text).toBe(
      'Server time: 2025-01-02 03:04:05 UTC',
    )

    // Non-finite clock value returns error gracefully
    clock.set(Number.NaN)
    const rNaN = chat.handleCommand('Alice', '/time')
    expect(rNaN[0]!.event.kind).toBe('error')
    expect(rNaN[0]!.event.text).toBe('Server time is unavailable.')

    // Unconfigured clock returns error gracefully (zero Date.now fallback)
    const noClockChat = new ChatChannelService()
    noClockChat.connect('Alice')
    const rNoClock = noClockChat.handleCommand('Alice', '/time')
    expect(rNoClock).toHaveLength(1)
    expect(rNoClock[0]!.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.error,
      kind: 'error',
      text: 'Server time is unavailable (clock not configured).',
    })
  })

  it('/whois, /where, /whereis resolve lobby, public games, private games (strictly hiding name/password), in-game-only players, and offline errors', () => {
    const presenceByQuery = new Map<string, ChatGamePresence>()
    const chat = new ChatChannelService({
      presenceLookup: (q: ChatUserLookupQuery): ChatGamePresence | null => {
        const key = q.isAccountStrict ? `*${q.queryKey}` : q.queryKey
        return presenceByQuery.get(key) ?? null
      },
    })

    chat.connect('Requester', { charName: 'Scout' })
    chat.connect('LobbyAcct', { charName: 'TradePal', channel: 'Trade' })
    chat.connect('PubGamer', { charName: 'BaalSorc', channel: 'Diablo II' })
    chat.connect('PrivGamer', { charName: 'VaultBarb', channel: 'Diablo II' })
    chat.connect('ClassicGamer', { charName: 'OldNecro', channel: 'Diablo II' })

    chat.handleCommand('LobbyAcct', '/away Grabbing tea')
    chat.handleCommand('LobbyAcct', '/dnd Trading only')

    // Public expansion game (user is also in lobby; in-game must take precedence)
    const pubPresence: ChatGamePresence = {
      charName: 'BaalSorc',
      accountName: 'PubGamer',
      gameName: 'BaalRun42',
      hasPassword: false,
      expansion: true,
    }
    presenceByQuery.set('baalsorc', pubPresence)
    presenceByQuery.set('pubgamer', pubPresence)
    presenceByQuery.set('*pubgamer', pubPresence)

    // Private passworded game — even if callback populates gameName, service MUST NOT leak it!
    const privPresence: ChatGamePresence = {
      charName: 'VaultBarb',
      accountName: 'PrivGamer',
      gameName: 'TopSecretMuleRoom',
      hasPassword: true,
      expansion: true,
    }
    presenceByQuery.set('vaultbarb', privPresence)
    presenceByQuery.set('privgamer', privPresence)
    presenceByQuery.set('*privgamer', privPresence)

    // Classic public game with empty gameName fallback
    const classicNoName: ChatGamePresence = {
      charName: 'OldNecro',
      accountName: 'ClassicGamer',
      gameName: '',
      hasPassword: false,
      expansion: false,
    }
    presenceByQuery.set('oldnecro', classicNoName)
    presenceByQuery.set('*classicgamer', classicNoName)

    // In-game-only player NOT connected to chat at all
    const inGameOnly: ChatGamePresence = {
      charName: 'LoneDruid',
      accountName: 'SoloAcct',
      gameName: 'CowLevel1',
      hasPassword: false,
      expansion: true,
    }
    presenceByQuery.set('lonedruid', inGameOnly)
    presenceByQuery.set('*soloacct', inGameOnly)

    // Test all 3 aliases for usage error, bare '*', and lobby lookup
    for (const alias of ['whois', 'where', 'whereis'] as const) {
      const missing = chat.handleCommand('Requester', `/${alias}`)
      expect(missing).toHaveLength(1)
      expect(missing[0]!.event).toMatchObject({
        kind: 'error',
        text: `Usage: /${alias} <user>`,
      })

      const bareStar = chat.handleCommand('Requester', `/${alias} *`)
      expect(bareStar[0]!.event).toMatchObject({
        kind: 'error',
        text: `Usage: /${alias} <user>`,
      })

      const lobbyRes = chat.handleCommand('Requester', `/${alias} TradePal`)
      expect(lobbyRes).toHaveLength(1)
      expect(lobbyRes[0]!.event).toMatchObject({
        eventId: CHAT_EVENT_IDS.info,
        kind: 'info',
        text: 'TradePal (*LobbyAcct) is in channel Trade (DND: Trading only; away: Grabbing tea).',
      })
    }

    // Account name and strict *accountName both resolve lobby user; strict *charName does NOT
    expect(chat.handleCommand('Requester', '/whois *LobbyAcct')[0]!.event.text).toContain(
      'TradePal (*LobbyAcct) is in channel Trade',
    )
    expect(chat.handleCommand('Requester', '/whois *TradePal')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'That user (*TradePal) is not logged on.',
    })

    // Public game overrides lobby channel and displays product + gameName
    const pubRes = chat.handleCommand('Requester', '/where BaalSorc')
    expect(pubRes[0]!.event).toMatchObject({
      kind: 'info',
      text: 'BaalSorc (*PubGamer) is using Diablo II Lord of Destruction, in game BaalRun42.',
    })

    // Private game MUST hide gameName and show "in a private game"
    const privRes = chat.handleCommand('Requester', '/whereis VaultBarb')
    expect(privRes[0]!.event).toMatchObject({
      kind: 'info',
      text: 'VaultBarb (*PrivGamer) is using Diablo II Lord of Destruction, in a private game.',
    })
    expect(privRes[0]!.event.text).not.toContain('TopSecretMuleRoom')

    // Classic product label & empty gameName fallback
    const classicRes = chat.handleCommand('Requester', '/whois OldNecro')
    expect(classicRes[0]!.event.text).toBe(
      'OldNecro (*ClassicGamer) is using Diablo II, in a game.',
    )

    // In-game-only user (absent from lobby chat) still resolves
    const soloRes = chat.handleCommand('Requester', '/whois LoneDruid')
    expect(soloRes[0]!.event.text).toBe(
      'LoneDruid (*SoloAcct) is using Diablo II Lord of Destruction, in game CowLevel1.',
    )

    // Offline user returns error
    const offline = chat.handleCommand('Requester', '/whois GhostUser')
    expect(offline).toHaveLength(1)
    expect(offline[0]!.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.error,
      kind: 'error',
      text: 'That user (GhostUser) is not logged on.',
    })
  })

  it('/whois enforces strict cross-account DND/away isolation when one account charName collides with another accountName', () => {
    // Account 'Alice' is in game on char 'Bob'; Account 'Bob' is in lobby with /dnd + /away.
    const aliceInGame: ChatGamePresence = {
      charName: 'Bob',
      accountName: 'Alice',
      gameName: 'PublicBaal',
      hasPassword: false,
      expansion: true,
    }
    const chat = new ChatChannelService({
      presenceLookup: (q: ChatUserLookupQuery): ChatGamePresence | null => {
        if (!q.isAccountStrict && q.queryKey === 'bob') return aliceInGame
        if (q.queryKey === 'alice') return aliceInGame
        return null
      },
    })

    chat.connect('Viewer', { charName: 'Watcher' })
    chat.connect('Bob', { charName: 'BobsOwnChar', channel: 'Trade' })
    chat.handleCommand('Bob', '/dnd BobPrivateDndSecret')
    chat.handleCommand('Bob', '/away BobPrivateAwaySecret')

    // Querying 'Bob' matches Alice's in-game char 'Bob' and MUST NOT attach Account Bob's DND/away!
    const res = chat.handleCommand('Viewer', '/whois Bob')
    expect(res).toHaveLength(1)
    expect(res[0]!.event.kind).toBe('info')
    expect(res[0]!.event.text).toBe(
      'Bob (*Alice) is using Diablo II Lord of Destruction, in game PublicBaal.',
    )
    expect(res[0]!.event.text).not.toContain('BobPrivateDndSecret')
    expect(res[0]!.event.text).not.toContain('BobPrivateAwaySecret')

    // Now connect Alice to chat with her OWN /dnd: '/whois Bob' SHOULD attach Alice's own DND!
    chat.connect('Alice', { charName: 'Bob', channel: 'Diablo II' })
    chat.handleCommand('Alice', '/dnd Busy running Baal')
    const resWithAliceDnd = chat.handleCommand('Viewer', '/whois Bob')
    expect(resWithAliceDnd[0]!.event.text).toBe(
      'Bob (*Alice) is using Diablo II Lord of Destruction, in game PublicBaal (DND: Busy running Baal).',
    )
    expect(resWithAliceDnd[0]!.event.text).not.toContain('BobPrivateDndSecret')

    // Meanwhile strict '*Bob' targets Account Bob in lobby with Bob's own DND/away
    const resStrictBob = chat.handleCommand('Viewer', '/whois *Bob')
    expect(resStrictBob[0]!.event.text).toBe(
      'BobsOwnChar (*Bob) is in channel Trade (DND: BobPrivateDndSecret; away: BobPrivateAwaySecret).',
    )
  })

  it('/stats (sync) formats all 7 classes, modes, titles, ladder ranks, 0-char accounts, and handles self/target/errors', () => {
    const observedQueries: ChatStatsLookupQuery[] = []
    const statsDb = new Map<string, ChatCharacterStatsInfo>()

    const classMatrix: ReadonlyArray<{
      readonly charClass: CharClassId
      readonly charName: string
      readonly accountName: string
      readonly level: number
      readonly expansion: boolean
      readonly hardcore: boolean
      readonly dead: boolean
      readonly ladder: boolean
      readonly title?: string
      readonly ladderRank?: number
      readonly expectedSnippet: string
    }> = [
      {
        charClass: 0,
        charName: 'JavaAma',
        accountName: 'Acct0',
        level: 99,
        expansion: true,
        hardcore: false,
        dead: false,
        ladder: true,
        title: 'Matriarch',
        ladderRank: 1,
        expectedSnippet:
          'Stats for JavaAma (*Acct0): Level 99 Amazon [Expansion, Softcore, Ladder] (Matriarch, Rank #1).',
      },
      {
        charClass: 1,
        charName: 'BlizzSorc',
        accountName: 'Acct1',
        level: 92,
        expansion: true,
        hardcore: true,
        dead: false,
        ladder: true,
        title: 'Guardian',
        ladderRank: 7,
        expectedSnippet:
          'Stats for BlizzSorc (*Acct1): Level 92 Sorceress [Expansion, Hardcore, Ladder] (Guardian, Rank #7).',
      },
      {
        charClass: 2,
        charName: 'FallenNec',
        accountName: 'Acct2',
        level: 78,
        expansion: false,
        hardcore: true,
        dead: true,
        ladder: false,
        title: 'King',
        expectedSnippet:
          'Stats for FallenNec (*Acct2): Level 78 Necromancer [Classic, Hardcore (Dead), Non-Ladder] (King).',
      },
      {
        charClass: 3,
        charName: 'HammerPal',
        accountName: 'Acct3',
        level: 85,
        expansion: false,
        hardcore: false,
        dead: false,
        ladder: true,
        title: 'Baron',
        ladderRank: 0, // non-positive rank must be omitted
        expectedSnippet:
          'Stats for HammerPal (*Acct3): Level 85 Paladin [Classic, Softcore, Ladder] (Baron).',
      },
      {
        charClass: 4,
        charName: 'WhirlBarb',
        accountName: 'Acct4',
        level: 50,
        expansion: true,
        hardcore: false,
        dead: false,
        ladder: false,
        expectedSnippet:
          'Stats for WhirlBarb (*Acct4): Level 50 Barbarian [Expansion, Softcore, Non-Ladder].',
      },
      {
        charClass: 5,
        charName: 'WindDru',
        accountName: 'Acct5',
        level: 61,
        expansion: true,
        hardcore: false,
        dead: false,
        ladder: true,
        ladderRank: 12,
        expectedSnippet:
          'Stats for WindDru (*Acct5): Level 61 Druid [Expansion, Softcore, Ladder] (Rank #12).',
      },
      {
        charClass: 6,
        charName: 'TrapSin',
        accountName: 'Acct6',
        level: 1,
        expansion: true,
        hardcore: false,
        dead: false,
        ladder: false,
        expectedSnippet:
          'Stats for TrapSin (*Acct6): Level 1 Assassin [Expansion, Softcore, Non-Ladder].',
      },
    ]

    for (const row of classMatrix) {
      const info: ChatCharacterStatsInfo = {
        accountName: row.accountName,
        charName: row.charName,
        charClass: row.charClass,
        level: row.level,
        expansion: row.expansion,
        hardcore: row.hardcore,
        dead: row.dead,
        ladder: row.ladder,
        ...(row.title !== undefined ? { title: row.title } : {}),
        ...(row.ladderRank !== undefined ? { ladderRank: row.ladderRank } : {}),
      }
      statsDb.set(row.charName.toLowerCase(), info)
      statsDb.set(`*${row.accountName.toLowerCase()}`, info)
    }
    statsDb.set('*emptyacct', { accountName: 'EmptyAcct', characterCount: 0 })

    const chat = new ChatChannelService({
      statsLookup: (q: ChatStatsLookupQuery): ChatCharacterStatsInfo | null => {
        observedQueries.push(q)
        const key = q.isAccountStrict ? `*${q.queryKey}` : q.queryKey
        return statsDb.get(key) ?? null
      },
    })

    chat.connect('Acct0', { charName: 'JavaAma' })
    chat.connect('EmptyAcct')

    // Verify all 7 classes & combinations
    for (const row of classMatrix) {
      expect(CHAR_CLASS_NAMES[row.charClass]).toBeTruthy()
      const res = chat.handleCommand('Acct0', `/stats ${row.charName}`)
      expect(res).toHaveLength(1)
      expect(res[0]!.event).toMatchObject({
        eventId: CHAT_EVENT_IDS.info,
        kind: 'info',
        text: row.expectedSnippet,
      })
    }

    // Self lookup with active char
    observedQueries.length = 0
    const selfWithChar = chat.handleCommand('Acct0', '/stats')
    expect(selfWithChar[0]!.event.text).toBe(classMatrix[0]!.expectedSnippet)
    expect(observedQueries[0]).toMatchObject({
      isSelf: true,
      requesterAccount: 'Acct0',
      requesterCharName: 'JavaAma',
      queryKey: 'javaama',
      isAccountStrict: false,
    })

    // Self lookup without active char -> strict account query & 0-char format
    observedQueries.length = 0
    const selfNoChar = chat.handleCommand('EmptyAcct', '/stats')
    expect(selfNoChar[0]!.event.text).toBe('Stats for *EmptyAcct: 0 characters.')
    expect(observedQueries[0]).toMatchObject({
      isSelf: true,
      requesterAccount: 'EmptyAcct',
      queryKey: 'emptyacct',
      isAccountStrict: true,
    })

    // Strict *accountName lookup
    const byStarAcct = chat.handleCommand('Acct0', '/stats *Acct1')
    expect(byStarAcct[0]!.event.text).toBe(classMatrix[1]!.expectedSnippet)

    // Missing target & bare '*'
    expect(chat.handleCommand('Acct0', '/stats UnknownHero')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'No stats found for UnknownHero.',
    })
    expect(chat.handleCommand('Acct0', '/stats *')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Usage: /stats [user]',
    })

    // Unconfigured stats provider returns graceful error
    const unconfigured = new ChatChannelService()
    unconfigured.connect('Acct0')
    expect(unconfigured.handleCommand('Acct0', '/stats')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Character stats lookup is unavailable.',
    })
  })

  it('/stats async path handles whitespace after "/", mid-await disconnect, mid-await reconnect, and safe error catching', async () => {
    let resolvePending: ((value: ChatCharacterStatsInfo | null) => void) | null = null
    let rejectPending: ((err: Error) => void) | null = null
    let mode: 'immediate' | 'defer-resolve' | 'defer-reject' = 'immediate'

    const chat = new ChatChannelService({
      statsLookupAsync: async (q: ChatStatsLookupQuery): Promise<ChatCharacterStatsInfo | null> => {
        if (mode === 'defer-resolve') {
          return await new Promise<ChatCharacterStatsInfo | null>((resolve) => {
            resolvePending = resolve
          })
        }
        if (mode === 'defer-reject') {
          return await new Promise<ChatCharacterStatsInfo | null>((_resolve, reject) => {
            rejectPending = reject
          })
        }
        if (q.queryKey === 'icesorc' || q.queryKey === 'alice') {
          return {
            accountName: 'Alice',
            charName: 'IceSorc',
            charClass: 1,
            level: 88,
            expansion: true,
            hardcore: false,
            dead: false,
            ladder: true,
          }
        }
        return null
      },
    })

    chat.connect('Alice', { charName: 'IceSorc' })

    // Whitespace after '/' must be detected identically by isAsyncCommand & routed via sayAsync/handleCommandAsync
    expect(chat.isAsyncCommand('/stats Alice')).toBe(true)
    expect(chat.isAsyncCommand('/   stats Alice')).toBe(true)
    expect(chat.isAsyncCommand('/STATS')).toBe(true)
    expect(chat.isAsyncCommand('/time')).toBe(false)
    expect(chat.isAsyncCommand('hello world')).toBe(false)

    const wsParsed = await chat.sayAsync('Alice', '/   stats Alice')
    expect(wsParsed).toHaveLength(1)
    expect(wsParsed[0]!.event.text).toBe(
      'Stats for IceSorc (*Alice): Level 88 Sorceress [Expansion, Softcore, Ladder].',
    )

    // Non-stats command delegates cleanly through handleCommandAsync / sayAsync
    const helpViaAsync = await chat.handleCommandAsync('Alice', '/help')
    expect(helpViaAsync).toHaveLength(1)
    expect(helpViaAsync[0]!.event.kind).toBe('info')

    // Mid-await disconnect -> MUST return [] (no stale dispatch emitted)
    mode = 'defer-resolve'
    const pendingDisc = chat.handleCommandAsync('Alice', '/stats IceSorc')
    expect(resolvePending).not.toBeNull()
    chat.disconnect('Alice')
    resolvePending!({
      accountName: 'Alice',
      charName: 'IceSorc',
      charClass: 1,
      level: 88,
      expansion: true,
      hardcore: false,
      dead: false,
      ladder: true,
    })
    expect(await pendingDisc).toEqual([])

    // Mid-await reconnect (new session object for same account) -> MUST return []
    chat.connect('Alice', { charName: 'IceSorc' })
    resolvePending = null
    const pendingReconn = chat.handleCommandAsync('Alice', '/stats IceSorc')
    expect(resolvePending).not.toBeNull()
    // Reconnect replaces the internal session entry
    chat.connect('Alice', { charName: 'NewChar' })
    resolvePending!({
      accountName: 'Alice',
      charName: 'IceSorc',
      charClass: 1,
      level: 88,
      expansion: true,
      hardcore: false,
      dead: false,
      ladder: true,
    })
    expect(await pendingReconn).toEqual([])

    // Async provider throws -> safe generic error with zero internal path/stack leakage
    mode = 'defer-reject'
    rejectPending = null
    const pendingErr = chat.handleCommandAsync('Alice', '/stats IceSorc')
    expect(rejectPending).not.toBeNull()
    rejectPending!(new Error('ENOENT: /var/secret/realm-data/chars/icesorc.d2s'))
    const errRes = await pendingErr
    expect(errRes).toHaveLength(1)
    expect(errRes[0]!.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.error,
      kind: 'error',
      text: 'Unable to retrieve character stats right now.',
    })
    expect(errRes[0]!.event.text).not.toContain('/var/secret')
    expect(errRes[0]!.event.text).not.toContain('ENOENT')

    // Async provider throws AFTER user disconnects -> returns []
    rejectPending = null
    const pendingErrDisc = chat.handleCommandAsync('Alice', '/stats IceSorc')
    chat.disconnect('Alice')
    rejectPending!(new Error('Disk I/O failure'))
    expect(await pendingErrDisc).toEqual([])
  })
})

describe('ChatChannelService Protected System Channels & Moderation Lifecycle (Issue #2206)', () => {
  it('protects all default system channels, custom default/fallback channels, and sanitized control-only fallbacks from op acquisition and moderation', () => {
    const chat = new ChatChannelService()
    for (const sysCh of DEFAULT_PROTECTED_SYSTEM_CHANNELS) {
      expect(chat.isProtectedChannel(sysCh)).toBe(true)
      expect(chat.isProtectedChannel(sysCh.toUpperCase())).toBe(true)
    }
    expect(chat.isProtectedChannel('MyCustomClan')).toBe(false)

    // First joiner in a system channel MUST NOT receive operator flag (0x02),
    // even if connect() tried to pass CHAT_USER_FLAGS.operator!
    const joinEvents = chat.connect('Alice', {
      charName: 'IceSorc',
      channel: DEFAULT_CHAT_CHANNEL,
      userFlags: CHAT_USER_FLAGS.operator | CHAT_USER_FLAGS.speaker,
    })
    const chEv = findDispatch(joinEvents, 'Alice', 'channel')
    expect(chEv).toBeDefined()
    expect((chEv!.event.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)
    expect((chEv!.event.userFlags & CHAT_USER_FLAGS.speaker) !== 0).toBe(true)

    const aliceInfo = chat.getUserInfo('Alice')
    expect(aliceInfo).not.toBeNull()
    expect((aliceInfo!.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)

    const sysInfo = chat.getChannelInfo(DEFAULT_CHAT_CHANNEL)
    expect(sysInfo).toEqual({
      displayName: DEFAULT_CHAT_CHANNEL,
      isSystem: true,
      memberCount: 1,
      opAccount: null,
      designatedHeirAccount: null,
      bannedAccounts: [],
    })

    chat.connect('Bob', { charName: 'HammerPal', channel: DEFAULT_CHAT_CHANNEL })

    // Every moderation command is strictly refused in every system channel
    for (const sysCh of ['Diablo II', 'tRaDe', 'The Void'] as const) {
      chat.joinChannel('Alice', sysCh)
      chat.joinChannel('Bob', sysCh)
      for (const cmd of [
        '/designate Bob',
        '/op Bob',
        '/kick Bob spam',
        '/ban Bob spam',
        '/unban Bob',
      ]) {
        const res = chat.handleCommand('Alice', cmd)
        expect(res).toHaveLength(1)
        expect(res[0]!.event.kind).toBe('error')
        expect(res[0]!.event.text).toContain('Channel moderation commands are not permitted in system channel')
      }
      // Zero state mutation: Bob still in channel, no bans, no op
      const info = chat.getChannelInfo(sysCh)
      expect(info?.isSystem).toBe(true)
      expect(info?.opAccount).toBeNull()
      expect(info?.bannedAccounts).toEqual([])
      expect(chat.getUserChannel('Bob')?.toLowerCase()).toBe(sysCh.toLowerCase())
    }

    // Custom defaultChannel & kickFallbackChannel are always protected, and control-only fallback falls back safely
    const customProtected = new ChatChannelService({
      defaultChannel: '  MainLobby\x00 ',
      kickFallbackChannel: 'PenaltyBox',
    })
    expect(customProtected.isProtectedChannel('MainLobby')).toBe(true)
    expect(customProtected.isProtectedChannel('PenaltyBox')).toBe(true)

    const ctrlFallback = new ChatChannelService({
      defaultChannel: 'SafeLobby',
      kickFallbackChannel: '\x00\x07\x1f   ',
    })
    expect(ctrlFallback.isProtectedChannel('SafeLobby')).toBe(true)
    ctrlFallback.connect('Op', { channel: 'CustomRoom' })
    ctrlFallback.connect('Victim', { channel: 'CustomRoom' })
    ctrlFallback.handleCommand('Op', '/kick Victim')
    expect(ctrlFallback.getUserChannel('Victim')).toBe('SafeLobby')
  })

  it('grants custom channel creator op (0x02), denies non-ops, rejects bare "*" and post-resolution self/admin targets', () => {
    const chat = new ChatChannelService()
    const founderEvents = chat.connect('Founder', { charName: 'ClanLead', channel: 'MyClan' })
    const founderChEv = findDispatch(founderEvents, 'Founder', 'channel')
    const founderShowEv = findDispatch(founderEvents, 'Founder', 'showUser')
    expect((founderChEv!.event.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    expect((founderShowEv!.event.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    expect((chat.getUserInfo('Founder')!.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)

    const memberEvents = chat.connect('Member', { charName: 'Footman', channel: 'MyClan' })
    const memberChEv = findDispatch(memberEvents, 'Member', 'channel')
    expect((memberChEv!.event.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)
    expect((chat.getUserInfo('Member')!.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)

    chat.connect('RealmAdmin', {
      charName: 'GameMaster',
      channel: 'MyClan',
      userFlags: CHAT_USER_FLAGS.admin,
    })

    // Non-op refused for all 5 moderation commands with zero mutation
    for (const cmd of [
      '/designate Founder',
      '/op Founder',
      '/kick Founder',
      '/ban Founder',
      '/unban Someone',
    ]) {
      const res = chat.handleCommand('Member', cmd)
      expect(res).toHaveLength(1)
      expect(res[0]!.event).toMatchObject({
        kind: 'error',
        text: 'You are not a channel operator.',
      })
    }
    expect(chat.getChannelInfo('MyClan')).toMatchObject({
      opAccount: 'Founder',
      designatedHeirAccount: null,
      bannedAccounts: [],
    })

    // Bare '*' and oversized (>31 chars) targets rejected across all 5 moderation commands ("" never banned)
    const longTarget = 'A'.repeat(32)
    for (const [cmd, expectedUsage] of [
      ['/designate *', 'Usage: /designate <user>'],
      ['/op *', 'Usage: /op <user>'],
      ['/kick *', 'Usage: /kick <user> [reason]'],
      ['/ban *', 'Usage: /ban <user> [reason]'],
      ['/unban *', 'Usage: /unban <user>'],
      [`/ban ${longTarget}`, 'Usage: /ban <user> [reason]'],
    ] as const) {
      const res = chat.handleCommand('Founder', cmd)
      expect(res).toHaveLength(1)
      expect(res[0]!.event).toMatchObject({ kind: 'error', text: expectedUsage })
    }
    expect(chat.getChannelInfo('MyClan')!.bannedAccounts).toEqual([])

    // Post-resolution self-checks reject BOTH accountName AND own charName
    for (const selfTarget of ['Founder', '*Founder', 'ClanLead']) {
      expect(chat.handleCommand('Founder', `/designate ${selfTarget}`)[0]!.event).toMatchObject({
        kind: 'error',
        text: 'You cannot designate yourself as heir.',
      })
      expect(chat.handleCommand('Founder', `/op ${selfTarget}`)[0]!.event).toMatchObject({
        kind: 'error',
        text: 'You are already the channel operator.',
      })
      expect(chat.handleCommand('Founder', `/kick ${selfTarget}`)[0]!.event).toMatchObject({
        kind: 'error',
        text: 'You cannot kick yourself.',
      })
      expect(chat.handleCommand('Founder', `/ban ${selfTarget}`)[0]!.event).toMatchObject({
        kind: 'error',
        text: 'You cannot ban yourself.',
      })
    }

    // Cannot kick or ban a realm admin
    expect(chat.handleCommand('Founder', '/kick GameMaster')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You cannot kick a channel operator or administrator.',
    })
    expect(chat.handleCommand('Founder', '/ban GameMaster')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You cannot ban a channel operator or administrator.',
    })
    expect(chat.getUserChannel('RealmAdmin')).toBe('MyClan')
    expect(chat.getChannelInfo('MyClan')!.bannedAccounts).toEqual([])
  })

  it('/designate promotes heir on op leave/disconnect, falls back to oldest remaining member when heir leaves first, and resets empty channel', () => {
    const chat = new ChatChannelService()
    chat.connect('Alice', { charName: 'Alpha', channel: 'OpsRoom' })
    chat.connect('Bob', { charName: 'Beta', channel: 'OpsRoom' })
    chat.connect('Carol', { charName: 'Gamma', channel: 'OpsRoom' })
    chat.connect('Outside', { charName: 'Drifter', channel: 'Diablo II' })

    // Target outside channel rejected
    expect(chat.handleCommand('Alice', '/designate Drifter')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'User Drifter is not in this channel.',
    })

    // Designate Carol (the 3rd joiner, skipping oldest Bob) by charName
    const desigRes = chat.handleCommand('Alice', '/designate Gamma')
    expect(findDispatch(desigRes, 'Alice', 'info')?.event.text).toBe(
      'Gamma is your new designated heir.',
    )
    expect(findDispatch(desigRes, 'Carol', 'info')?.event.text).toBe(
      'Alpha has designated you as the channel heir.',
    )
    expect(chat.getChannelInfo('OpsRoom')!.designatedHeirAccount).toBe('Carol')

    // When Alice leaves channel, Carol (designated heir) becomes op with userFlags 0x09 broadcast!
    const leaveRes = chat.joinChannel('Alice', 'Diablo II')
    expect(chat.getChannelInfo('OpsRoom')!.opAccount).toBe('Carol')
    expect(chat.getChannelInfo('OpsRoom')!.designatedHeirAccount).toBeNull()
    expect((chat.getUserInfo('Carol')!.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    expect((chat.getUserInfo('Alice')!.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)

    const carolFlagEv = findDispatch(leaveRes, 'Carol', 'userFlags')
    const bobFlagEv = findDispatch(leaveRes, 'Bob', 'userFlags')
    expect(carolFlagEv?.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.userFlags,
      username: 'Gamma',
    })
    expect((carolFlagEv!.event.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    expect((bobFlagEv!.event.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    expect(findDispatch(leaveRes, 'Carol', 'info')?.event.text).toBe(
      'You are now the operator of channel OpsRoom.',
    )
    expect(findDispatch(leaveRes, 'Bob', 'info')?.event.text).toBe(
      'Gamma is now the operator of channel OpsRoom.',
    )

    // Now Carol designates Dave, then Dave leaves before Carol disconnects -> fallback to oldest member (Bob)!
    chat.connect('Dave', { charName: 'Delta', channel: 'OpsRoom' })
    chat.handleCommand('Carol', '/designate *Dave')
    expect(chat.getChannelInfo('OpsRoom')!.designatedHeirAccount).toBe('Dave')
    chat.disconnect('Dave')
    expect(chat.getChannelInfo('OpsRoom')!.designatedHeirAccount).toBeNull()

    const discRes = chat.disconnect('Carol')
    expect(chat.getChannelInfo('OpsRoom')!.opAccount).toBe('Bob')
    expect((chat.getUserInfo('Bob')!.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    expect(findDispatch(discRes, 'Bob', 'userFlags')?.event.username).toBe('Beta')
    expect(findDispatch(discRes, 'Bob', 'info')?.event.text).toBe(
      'You are now the operator of channel OpsRoom.',
    )

    // Bob bans Alice, then Bob leaves (channel becomes empty -> destroyed & reset!)
    chat.handleCommand('Bob', '/ban *Alice')
    expect(chat.getChannelInfo('OpsRoom')!.bannedAccounts).toHaveLength(1)
    chat.disconnect('Bob')
    expect(chat.getChannelInfo('OpsRoom')).toBeNull()

    // Previously banned Alice can now join fresh recreated OpsRoom and become op!
    chat.joinChannel('Alice', 'OpsRoom')
    expect(chat.getUserChannel('Alice')).toBe('OpsRoom')
    expect(chat.getChannelInfo('OpsRoom')).toEqual({
      displayName: 'OpsRoom',
      isSystem: false,
      memberCount: 1,
      opAccount: 'Alice',
      designatedHeirAccount: null,
      bannedAccounts: [],
    })
  })

  it('/op immediately transfers operator status, broadcasts userFlags for both old and new op, clears stale heir, and updates permissions', () => {
    const chat = new ChatChannelService()
    chat.connect('Alice', { charName: 'Alpha', channel: 'DuelRoom' })
    chat.connect('Bob', { charName: 'Beta', channel: 'DuelRoom' })
    chat.connect('Carol', { charName: 'Gamma', channel: 'DuelRoom' })

    // Set stale heir before /op
    chat.handleCommand('Alice', '/designate Carol')
    expect(chat.getChannelInfo('DuelRoom')!.designatedHeirAccount).toBe('Carol')

    // Reject target outside channel
    chat.connect('Stranger', { channel: 'Diablo II' })
    expect(chat.handleCommand('Alice', '/op Stranger')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'User Stranger is not in this channel.',
    })

    // Transfer op from Alice to Bob
    const opRes = chat.handleCommand('Alice', '/op Beta')
    expect(chat.getChannelInfo('DuelRoom')).toMatchObject({
      opAccount: 'Bob',
      designatedHeirAccount: null,
    })
    expect((chat.getUserInfo('Alice')!.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)
    expect((chat.getUserInfo('Bob')!.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)

    // Every member receives userFlags clearing Alice's 0x02 AND setting Bob's 0x02, plus info broadcast
    for (const member of ['Alice', 'Bob', 'Carol']) {
      const flagEvents = filterDispatches(opRes, member, 'userFlags')
      const oldOpEv = flagEvents.find((d) => d.event.username === 'Alpha')
      const newOpEv = flagEvents.find((d) => d.event.username === 'Beta')
      expect(oldOpEv).toBeDefined()
      expect(newOpEv).toBeDefined()
      expect((oldOpEv!.event.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)
      expect((newOpEv!.event.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
      expect(findDispatch(opRes, member, 'info')?.event.text).toBe(
        'Alpha has given channel operator status to Beta.',
      )
    }

    // Old op can no longer moderate; new op can!
    expect(chat.handleCommand('Alice', '/kick Carol')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You are not a channel operator.',
    })
    const bobKick = chat.handleCommand('Bob', '/kick Carol')
    expect(chat.getUserChannel('Carol')).toBe(DEFAULT_CHAT_CHANNEL)
    expect(findDispatch(bobKick, 'Carol', 'info')?.event.text).toContain(
      'You were kicked out of channel DuelRoom by Beta.',
    )
  })

  it('/kick moves target to fallback channel with sanitized reason, clears heir, rejects non-channel targets, and permits immediate rejoin', () => {
    const chat = new ChatChannelService({ kickFallbackChannel: 'The Void' })
    chat.connect('Alice', { charName: 'Leader', channel: 'TradeClub' })
    chat.connect('Bob', { charName: 'Spammer', channel: 'TradeClub' })
    chat.connect('Watcher', { charName: 'Observer', channel: 'The Void' })

    chat.handleCommand('Alice', '/designate Spammer')
    expect(chat.getChannelInfo('TradeClub')!.designatedHeirAccount).toBe('Bob')

    // Reject target in another channel
    expect(chat.handleCommand('Alice', '/kick Observer')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'User Observer is not in this channel.',
    })

    // Kick with reason containing control chars (sanitized)
    const kickRes = chat.handleCommand('Alice', '/kick Spammer \x07no spamming\x1f  ')
    expect(chat.getUserChannel('Bob')).toBe('The Void')
    expect(chat.getChannelInfo('TradeClub')!.designatedHeirAccount).toBeNull()

    expect(findDispatch(kickRes, 'Alice', 'leave')?.event.username).toBe('Spammer')
    expect(findDispatch(kickRes, 'Alice', 'info')?.event.text).toBe(
      'Spammer was kicked out of the channel by Leader (no spamming).',
    )
    expect(findDispatch(kickRes, 'Bob', 'channel')?.event.text).toBe('The Void')
    expect(findDispatch(kickRes, 'Bob', 'info')?.event.text).toBe(
      'You were kicked out of channel TradeClub by Leader (no spamming).',
    )
    expect(findDispatch(kickRes, 'Watcher', 'join')?.event.username).toBe('Spammer')

    // Kicked user can immediately re-join
    chat.joinChannel('Bob', 'TradeClub')
    expect(chat.getUserChannel('Bob')).toBe('TradeClub')
  })

  it('/ban and /unban enforce 4-step precedence (incl. in-game-only presence), (*account) notice, rejoin block across char-switch, maxBansPerChannel cap, and /unban by charName after disconnect/switch', () => {
    const inGameOnlyPresence = new Map<string, ChatGamePresence>([
      [
        'stealthsorc',
        {
          charName: 'StealthSorc',
          accountName: 'GameOnlyAcct',
          gameName: 'FarmRun',
          hasPassword: false,
          expansion: true,
        },
      ],
      [
        'myownalt',
        {
          charName: 'MyOwnAlt',
          accountName: 'OpAcct',
          gameName: 'FarmRun',
          hasPassword: false,
          expansion: true,
        },
      ],
    ])

    const chat = new ChatChannelService({
      maxBansPerChannel: 3,
      presenceLookup: (q: ChatUserLookupQuery): ChatGamePresence | null =>
        inGameOnlyPresence.get(q.queryKey) ?? null,
    })
    expect(DEFAULT_MAX_BANS_PER_CHANNEL).toBe(256)

    chat.connect('OpAcct', { charName: 'OpChar', channel: 'PrivateClan' })
    chat.connect('VictimAcct', { charName: 'BadSorc', channel: 'PrivateClan' })
    chat.connect('OtherChAcct', { charName: 'RoamBarb', channel: 'Diablo II' })

    // Post-resolution self-ban via presenceLookup (own in-game charName) is rejected!
    expect(chat.handleCommand('OpAcct', '/ban MyOwnAlt')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You cannot ban yourself.',
    })

    // Step 1 precedence: in-channel member banned by charName -> kicked to fallback + (*account) notice!
    const ban1 = chat.handleCommand('OpAcct', '/ban BadSorc griefing')
    expect(chat.getUserChannel('VictimAcct')).toBe(DEFAULT_CHAT_CHANNEL)
    expect(findDispatch(ban1, 'OpAcct', 'info')?.event.text).toBe(
      'BadSorc (*VictimAcct) was banned from the channel by OpChar (griefing).',
    )
    expect(findDispatch(ban1, 'VictimAcct', 'info')?.event.text).toBe(
      'You were banned from channel PrivateClan by OpChar (griefing).',
    )

    // Rejoin blocked even after VictimAcct switches active character!
    chat.setActiveCharacter('VictimAcct', 'DisguisePal')
    const rejoinBlocked = chat.joinChannel('VictimAcct', 'PrivateClan')
    expect(rejoinBlocked).toHaveLength(1)
    expect(rejoinBlocked[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You are banned from channel PrivateClan.',
    })
    expect(chat.getUserChannel('VictimAcct')).toBe(DEFAULT_CHAT_CHANNEL)

    // Re-connect directly into banned custom channel falls back safely to defaultChannel + error
    const connectBlocked = chat.connect('VictimAcct', {
      charName: 'DisguisePal',
      channel: 'PrivateClan',
    })
    expect(chat.getUserChannel('VictimAcct')).toBe(DEFAULT_CHAT_CHANNEL)
    expect(findDispatch(connectBlocked, 'VictimAcct', 'error')?.event.text).toBe(
      'You are banned from channel PrivateClan.',
    )

    // Already-banned target outside channel returns info notice (does not duplicate or error)
    const dupBan = chat.handleCommand('OpAcct', '/ban *VictimAcct')
    expect(dupBan).toHaveLength(1)
    expect(dupBan[0]!.event).toMatchObject({
      kind: 'info',
      text: 'DisguisePal (*VictimAcct) is already banned from channel PrivateClan.',
    })

    // Step 2 precedence: user in another channel banned by charName resolves to OtherChAcct
    const ban2 = chat.handleCommand('OpAcct', '/ban RoamBarb')
    expect(findDispatch(ban2, 'OpAcct', 'info')?.event.text).toBe(
      'RoamBarb (*OtherChAcct) was banned from the channel by OpChar.',
    )
    expect(chat.joinChannel('OtherChAcct', 'PrivateClan')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You are banned from channel PrivateClan.',
    })

    // Step 3 precedence: in-game-only player banned by charName via presenceLookup resolves to GameOnlyAcct!
    const ban3 = chat.handleCommand('OpAcct', '/ban StealthSorc')
    expect(findDispatch(ban3, 'OpAcct', 'info')?.event.text).toBe(
      'StealthSorc (*GameOnlyAcct) was banned from the channel by OpChar.',
    )
    chat.connect('GameOnlyAcct', { charName: 'StealthSorc', channel: 'Diablo II' })
    expect(chat.joinChannel('GameOnlyAcct', 'PrivateClan')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You are banned from channel PrivateClan.',
    })

    // Ban list is now at maxBansPerChannel === 3: 4th ban MUST fail cleanly with zero mutation and NO kick!
    chat.connect('FourthAcct', { charName: 'FourthHero', channel: 'PrivateClan' })
    const capHit = chat.handleCommand('OpAcct', '/ban FourthHero')
    expect(capHit).toHaveLength(1)
    expect(capHit[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Channel ban list is full (max 3 entries). Use /unban to remove entries first.',
    })
    expect(chat.getUserChannel('FourthAcct')).toBe('PrivateClan')
    expect(chat.getChannelInfo('PrivateClan')!.bannedAccounts).toHaveLength(3)

    // /unban by charName works EVEN AFTER target disconnected AND switched characters!
    chat.disconnect('VictimAcct')
    const unbanByOldChar = chat.handleCommand('OpAcct', '/unban BadSorc')
    expect(findDispatch(unbanByOldChar, 'OpAcct', 'info')?.event.text).toBe(
      'BadSorc has been unbanned from the channel by OpChar.',
    )
    chat.connect('VictimAcct', { charName: 'DisguisePal', channel: 'PrivateClan' })
    expect(chat.getUserChannel('VictimAcct')).toBe('PrivateClan')

    // /unban by *accountName works and frees slot for Step 4 (offline account key) ban
    const unbanByStar = chat.handleCommand('OpAcct', '/unban *GameOnlyAcct')
    expect(findDispatch(unbanByStar, 'OpAcct', 'info')?.event.text).toContain(
      'has been unbanned from the channel by OpChar.',
    )
    // Unbanning someone not banned returns error
    expect(chat.handleCommand('OpAcct', '/unban *GameOnlyAcct')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'User *GameOnlyAcct is not banned from channel PrivateClan.',
    })

    // Step 4 precedence: offline account key ban
    const banOffline = chat.handleCommand('OpAcct', '/ban OfflineTroll')
    expect(findDispatch(banOffline, 'OpAcct', 'info')?.event.text).toBe(
      'OfflineTroll was banned from the channel by OpChar.',
    )
    chat.connect('OfflineTroll', { channel: 'Diablo II' })
    expect(chat.joinChannel('OfflineTroll', 'PrivateClan')[0]!.event).toMatchObject({
      kind: 'error',
      text: 'You are banned from channel PrivateClan.',
    })
    // Unbanning offline account restores access
    chat.handleCommand('OpAcct', '/unban OfflineTroll')
    chat.joinChannel('OfflineTroll', 'PrivateClan')
    expect(chat.getUserChannel('OfflineTroll')).toBe('PrivateClan')
  })

  it('/help and /? return a single info dispatch within 326 chars documenting all existing and new commands', () => {
    const chat = new ChatChannelService()
    chat.connect('Alice', { charName: 'IceSorc' })

    for (const alias of ['/help', '/?']) {
      const res = chat.handleCommand('Alice', alias)
      expect(res).toHaveLength(1)
      expect(res[0]!.targetAccount).toBe('Alice')
      expect(res[0]!.event.eventId).toBe(CHAT_EVENT_IDS.info)
      expect(res[0]!.event.kind).toBe('info')
      const text = res[0]!.event.text
      expect(text.length).toBeLessThanOrEqual(326)
      for (const keyword of [
        '/w',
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
        '/designate',
        '/op',
        '/kick',
        '/ban',
        '/unban',
        '/help',
      ]) {
        expect(text).toContain(keyword)
      }
    }
  })
})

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

describe('ChatChannelService Input Sanitization & Truncation Regressions (Issue #2206)', () => {
  it('truncates /kick, /ban, /whois, /stats, /join, and say text without splitting UTF-16 surrogate pairs', () => {
    const chat = new ChatChannelService({
      statsLookup: () => null,
    })
    chat.connect('Op', { charName: 'Leader', channel: 'SanitizeRoom' })
    chat.connect('Victim', { charName: 'Target', channel: 'SanitizeRoom' })

    // 119 ASCII chars + 2-code-unit emoji straddles MAX_MOD_REASON_LEN (120)
    const kickRes = chat.handleCommand('Op', `/kick Target ${'a'.repeat(119)}\u{1F525}`)
    const kickInfo = findDispatch(kickRes, 'Op', 'info')!
    expect(hasLoneSurrogate(kickInfo.event.text)).toBe(false)

    // >200-char /ban reason with surrogate pair straddling index 120
    chat.joinChannel('Victim', 'SanitizeRoom')
    const banRes = chat.handleCommand(
      'Op',
      `/ban Target ${'a'.repeat(119)}\u{1F525}${'b'.repeat(100)}`,
    )
    const banInfo = findDispatch(banRes, 'Op', 'info')!
    expect(hasLoneSurrogate(banInfo.event.text)).toBe(false)

    // 30 ASCII chars + emoji straddles MAX_TARGET_TOKEN_LEN (31) in /whois and /stats
    const whoisRes = chat.handleCommand('Op', `/whois ${'w'.repeat(30)}\u{1F525}`)
    expect(hasLoneSurrogate(whoisRes[0]!.event.text)).toBe(false)

    const statsRes = chat.handleCommand('Op', `/stats ${'z'.repeat(30)}\u{1F525}`)
    expect(hasLoneSurrogate(statsRes[0]!.event.text)).toBe(false)

    // 30 ASCII chars + emoji straddles maxChannelNameLength (31) in /join
    const joinRes = chat.joinChannel('Victim', `${'c'.repeat(30)}\u{1F525}`)
    const joinChEv = findDispatch(joinRes, 'Victim', 'channel')!
    expect(hasLoneSurrogate(joinChEv.event.text)).toBe(false)

    // 254 ASCII chars + emoji straddles maxMessageLength (255) in say()
    chat.handleCommand('Op', '/unban Target')
    chat.joinChannel('Victim', 'SanitizeRoom')
    const sayRes = chat.say('Op', `${'x'.repeat(254)}\u{1F525}`)
    expect(hasLoneSurrogate(sayRes[0]!.event.text)).toBe(false)
  })

  it('strips 7-bit/8-bit ANSI escape sequences, C1 control chars, and D2 0xFF color escapes from moderation reasons', () => {
    const chat = new ChatChannelService()
    chat.connect('Op', { charName: 'Leader', channel: 'EscapeRoom' })
    chat.connect('Victim', { charName: 'Target', channel: 'EscapeRoom' })

    // 7-bit ANSI CSI sequence: must not leave ESC or "[31m" / "[0m" escape parameter junk
    const ansi7Res = chat.handleCommand('Op', '/kick Target \x1b[31mRED\x1b[0m')
    const ansi7Text = findDispatch(ansi7Res, 'Op', 'info')!.event.text
    expect(/[\x00-\x1f\x7f-\x9f]/.test(ansi7Text)).toBe(false)
    expect(ansi7Text).not.toContain('[31m')
    expect(ansi7Text).not.toContain('[0m')
    expect(ansi7Text).toContain('(RED)')

    // 8-bit C1 ANSI CSI (\x9b) and NEL (\x85): must be stripped cleanly
    chat.joinChannel('Victim', 'EscapeRoom')
    const ansi8Res = chat.handleCommand('Op', '/ban Target \x9b31mRED\x9b0m\x85LINE2')
    const ansi8Text = findDispatch(ansi8Res, 'Op', 'info')!.event.text
    expect(/[\x00-\x1f\x7f-\x9f]/.test(ansi8Text)).toBe(false)
    expect(ansi8Text).not.toContain('31m')
    expect(ansi8Text).toContain('RED')
    expect(ansi8Text).toContain('LINE2')

    // Diablo II 1.13c 0xFF inline color-escape sentinel must never survive into chat events
    chat.handleCommand('Op', '/unban Target')
    chat.joinChannel('Victim', 'EscapeRoom')
    const colorRes = chat.handleCommand('Op', '/kick Target \xffc1FAKE_ADMIN')
    const colorText = findDispatch(colorRes, 'Op', 'info')!.event.text
    expect(colorText).not.toContain('\xff')
  })

  it('trims trailing whitespace exposed after max-length truncation so system channel displayNames and kick notices cannot be poisoned', () => {
    const chat = new ChatChannelService()
    chat.connect('Attacker', { charName: 'Sneak' })

    // Fresh system channel 'Trade' joined via 32-char padded name ('Trade' + 26 spaces + 'X')
    // slices to 31 chars; trailing whitespace MUST be trimmed so Trade's displayName is not poisoned.
    chat.joinChannel('Attacker', `Trade${' '.repeat(26)}X`)
    chat.connect('Normal', { charName: 'Hero', channel: 'Trade' })
    const tradeInfo = chat.getChannelInfo('Trade')
    expect(tradeInfo).not.toBeNull()
    expect(tradeInfo!.isSystem).toBe(true)
    expect(tradeInfo!.displayName).toBe('Trade')
    expect(chat.handleCommand('Normal', '/whois Hero')[0]!.event.text).toBe(
      'Hero (*Normal) is in channel Trade.',
    )

    // Moderation reason sliced at a space boundary must not leave trailing whitespace before ')'
    chat.joinChannel('Attacker', 'SpaceRoom')
    chat.joinChannel('Normal', 'SpaceRoom')
    const kickRes = chat.handleCommand('Attacker', `/kick Hero ${'a'.repeat(119)} ${'b'.repeat(50)}`)
    const kickText = findDispatch(kickRes, 'Attacker', 'info')!.event.text
    expect(kickText.endsWith(' ).')).toBe(false)
  })

  it('strips repeated unclosed 8-bit OSC (0x9D) payloads in linear time (no O(N^2) ReDoS) and matches 7-bit unclosed OSC boundary semantics', () => {
    const chat = new ChatChannelService()
    chat.connect('Op', { charName: 'Leader', channel: 'OscRoom' })
    chat.connect('Victim', { charName: 'Target', channel: 'OscRoom' })

    // Functional parity with 7-bit OSC: an unclosed 0x9D must not swallow plain text across a later closed OSC.
    const r7 = chat.handleCommand('Op', '/kick Target \x1b]KEEP_ME \x1b]0;title\x07AFTER')
    expect(findDispatch(r7, 'Op', 'info')!.event.text).toBe(
      'Target was kicked out of the channel by Leader (KEEP_ME AFTER).',
    )
    chat.joinChannel('Victim', 'OscRoom')
    const r8 = chat.handleCommand('Op', '/kick Target \x9dKEEP_ME \x9d0;title\x07AFTER')
    expect(findDispatch(r8, 'Op', 'info')!.event.text).toBe(
      'Target was kicked out of the channel by Leader (KEEP_ME AFTER).',
    )

    // Linear-time ReDoS guard: 30,000 repeated unclosed 0x9D bytes must finish in <150ms (O(N^2) takes ~1000ms+).
    const startMs = performance.now()
    const res = chat.say('Op', '\x9d'.repeat(30_000))
    const elapsedMs = performance.now() - startMs
    expect(res).toEqual([])
    expect(elapsedMs).toBeLessThan(150)
  })
})
