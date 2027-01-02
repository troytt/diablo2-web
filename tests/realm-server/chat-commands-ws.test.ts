/**
 * End-to-end `/ws/chat` daemon integration tests for Issue #2206:
 * - `/time`, `/help`, `/?`
 * - `/whois`, `/where`, `/whereis` (lobby away/DND, public game, private passworded game privacy,
 *   cross-account char-vs-account DND collision isolation, offline error)
 * - `/stats` (self, selected-character-deleted fallback, charName, `*account`, ladder rank,
 *   0-char account, offline account, path-traversal/malformed target, `'/ stats'` whitespace,
 *   raw `{ type: 'say', text: '/stats' }`, zero sensitive leakage, and time-based per-account &
 *   per-IP rate-limit throttling across sockets and reconnects)
 * - Channel moderation over `/ws/chat` (protected system channel refusal, custom channel creator
 *   op `0x02`, multi-socket `completeAuth` effective `userFlags`, non-op refusal, `/designate` +
 *   founder disconnect heir promotion, `/op` transfer, `/kick` fallback + rejoin, `/ban` with
 *   `(*account)` notice + rejoin block across char switch + in-game-only player ban + `/unban`
 *   by charName after char switch and by `*account`)
 */

import { resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  type CharClassId,
  type ChatEvent,
  type RealmChatC2sMessage,
  type RealmChatS2cMessage,
  type RealmOnlineFlow,
} from '../../src/netproto/index.ts'
import { CHAT_USER_FLAGS } from '../../src/server-host/index.ts'
import { startRealmServer, type RealmServerHandle } from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  waitUntil,
  type RawWsProbe,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')

interface TrackedChatClient {
  readonly flow: RealmOnlineFlow
  readonly events: ChatEvent[]
  waitForEvent(
    predicate: (ev: ChatEvent) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<ChatEvent>
}

interface RawAuthedChatClient {
  readonly probe: RawWsProbe
  readonly messages: RealmChatS2cMessage[]
  readonly chatEvents: ChatEvent[]
  send(msg: RealmChatC2sMessage): void
  waitForChatEvent(
    predicate: (ev: ChatEvent) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<ChatEvent>
  close(): Promise<void>
}

async function registerAndLoginToken(
  baseUrl: string,
  username: string,
  password: string,
  opts?: { readonly skipRegister?: boolean },
): Promise<string> {
  if (opts?.skipRegister !== true) {
    const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    expect(reg.status).toBe(201)
  }
  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { readonly sessionToken: string }
  return body.sessionToken
}

async function openAuthedChatProbe(
  wsBaseUrl: string,
  sessionToken: string,
): Promise<RawAuthedChatClient> {
  const probe = await openRawWsProbe(`${wsBaseUrl}/ws/chat`)
  const messages: RealmChatS2cMessage[] = []
  const chatEvents: ChatEvent[] = []
  let cursor = 0

  const drain = (): void => {
    while (cursor < probe.messages.length) {
      const raw = probe.messages[cursor++]!
      if (!raw.isBinary && raw.text !== undefined) {
        const parsed = JSON.parse(raw.text) as RealmChatS2cMessage
        messages.push(parsed)
        if (parsed.type === 'chat_event') {
          chatEvents.push(parsed.event)
        }
      }
    }
  }

  const authMsg: RealmChatC2sMessage = { type: 'auth', token: sessionToken }
  probe.ws.send(JSON.stringify(authMsg))
  await waitUntil(
    () => {
      drain()
      return messages.some((m) => m.type === 'auth_ok')
    },
    5_000,
    15,
    'raw /ws/chat auth_ok',
  )

  return {
    probe,
    messages,
    chatEvents,
    send(msg: RealmChatC2sMessage): void {
      probe.ws.send(JSON.stringify(msg))
    },
    async waitForChatEvent(
      predicate: (ev: ChatEvent) => boolean,
      afterIndex = 0,
      label = 'raw /ws/chat event',
    ): Promise<ChatEvent> {
      let matched: ChatEvent | undefined
      await waitUntil(
        () => {
          drain()
          for (let i = afterIndex; i < chatEvents.length; i++) {
            const ev = chatEvents[i]!
            if (predicate(ev)) {
              matched = ev
              return true
            }
          }
          return false
        },
        6_000,
        15,
        label,
      )
      return matched!
    },
    async close(): Promise<void> {
      if (probe.ws.readyState === 1 || probe.ws.readyState === 0) {
        probe.ws.close(1000, 'test done')
      }
      await probe.closed
    },
  }
}

describe('Issue #2206: Lobby Chat Commands & Channel Moderation over /ws/chat', () => {
  let mainDir = ''
  let server!: RealmServerHandle
  const activeFlows: RealmOnlineFlow[] = []
  const activeRawClients: RawAuthedChatClient[] = []
  const extraServers: RealmServerHandle[] = []
  const extraDirs: string[] = []

  async function createChatClient(
    baseUrl: string,
    username: string,
    password: string,
    charSpec?: {
      readonly name: string
      readonly classId: CharClassId
      readonly expansion?: boolean
      readonly hardcore?: boolean
      readonly ladder?: boolean
    },
    opts?: { readonly skipEnterChat?: boolean },
  ): Promise<TrackedChatClient> {
    const flow = createTestRealmFlow(baseUrl)
    activeFlows.push(flow)
    const events: ChatEvent[] = []
    flow.onChatEvent((ev) => {
      events.push(ev)
    })
    await flow.createAccount(username, password)
    await flow.login(username, password)
    await flow.enterRealm()
    if (charSpec !== undefined) {
      await flow.createCharacter(charSpec)
      await flow.selectCharacter(charSpec.name)
    }
    if (opts?.skipEnterChat !== true) {
      await flow.enterChat()
    }
    return {
      flow,
      events,
      async waitForEvent(
        predicate: (ev: ChatEvent) => boolean,
        afterIndex = 0,
        label = 'chat event',
      ): Promise<ChatEvent> {
        let matched: ChatEvent | undefined
        await waitUntil(
          () => {
            for (let i = afterIndex; i < events.length; i++) {
              const ev = events[i]!
              if (predicate(ev)) {
                matched = ev
                return true
              }
            }
            return false
          },
          6_000,
          15,
          label,
        )
        return matched!
      },
    }
  }

  beforeAll(async () => {
    mainDir = makeTempRealmDir('d2realm-chat-cmds-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
          chatStats: { maxRequests: 200, windowMs: 60_000, burst: 200 },
        },
      },
    })
  }, 30_000)

  afterEach(async () => {
    while (activeRawClients.length > 0) {
      await activeRawClients.pop()!.close().catch(() => {})
    }
    while (activeFlows.length > 0) {
      await activeFlows.pop()!.close().catch(() => {})
    }
    for (const room of server.listRooms()) {
      await server.scheduler.endGame(room.gameId).catch(() => {})
    }
    while (extraServers.length > 0) {
      await extraServers.pop()!.close()
    }
    while (extraDirs.length > 0) {
      removeTempRealmDir(extraDirs.pop()!)
    }
  }, 20_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(mainDir)
  }, 20_000)

  it('handles /time (UTC server timestamp) and /help / /? (updated command reference) end-to-end', async () => {
    const client = await createChatClient(server.url, 'timeuser', 'pass1234', {
      name: 'ClockSorc',
      classId: 1,
    })

    const beforeMs = Date.now()
    const mark1 = client.events.length
    await client.flow.sendChat('/time')
    const timeEv = await client.waitForEvent(
      (ev) => ev.kind === 'info' && ev.text.startsWith('Server time: '),
      mark1,
      '/time response',
    )
    const afterMs = Date.now()
    const match = /^Server time: (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) UTC$/.exec(
      timeEv.text,
    )
    expect(match).not.toBeNull()
    const parsedUtcMs = Date.UTC(
      Number(match![1]),
      Number(match![2]) - 1,
      Number(match![3]),
      Number(match![4]),
      Number(match![5]),
      Number(match![6]),
    )
    // Allow 2s slack for second truncation on UTC formatting
    expect(parsedUtcMs).toBeGreaterThanOrEqual(beforeMs - 2_000)
    expect(parsedUtcMs).toBeLessThanOrEqual(afterMs + 2_000)

    for (const alias of ['/help', '/?']) {
      const mark = client.events.length
      await client.flow.sendChat(alias)
      const helpEv = await client.waitForEvent(
        (ev) => ev.kind === 'info' && ev.text.startsWith('Commands:'),
        mark,
        `${alias} response`,
      )
      expect(helpEv.text.length).toBeLessThanOrEqual(326)
      for (const cmd of [
        '/whois',
        '/where',
        '/whereis',
        '/stats',
        '/time',
        '/designate',
        '/op',
        '/kick',
        '/ban',
        '/unban',
      ]) {
        expect(helpEv.text).toContain(cmd)
      }
    }
  })

  it('handles /whois, /where, /whereis for lobby away/DND, public game, passworded private game (zero leak), cross-account DND isolation, and offline users', async () => {
    const scout = await createChatClient(server.url, 'scoutacct', 'pass1234', {
      name: 'ScoutAma',
      classId: 0,
    })
    const lobbyUser = await createChatClient(server.url, 'lobbyacct', 'pass1234', {
      name: 'LobbyPal',
      classId: 3,
    })
    const pubGamer = await createChatClient(server.url, 'pubacct', 'pass1234', {
      name: 'PubSorc',
      classId: 1,
    })
    const privGamer = await createChatClient(server.url, 'privacct', 'pass1234', {
      name: 'PrivBarb',
      classId: 4,
    })

    // 1. Lobby user with /away and /dnd in Trade channel
    const lobbyMark = lobbyUser.events.length
    await lobbyUser.flow.joinChannel('Trade')
    await lobbyUser.waitForEvent((e) => e.kind === 'channel' && e.text === 'Trade', lobbyMark)
    await lobbyUser.flow.sendChat('/away grabbing potion')
    await lobbyUser.flow.sendChat('/dnd trading runes')
    await lobbyUser.waitForEvent((e) => e.kind === 'info' && e.text.includes('trading runes'))

    for (const alias of ['whois', 'where', 'whereis'] as const) {
      const m = scout.events.length
      await scout.flow.sendChat(`/${alias} LobbyPal`)
      const ev = await scout.waitForEvent(
        (e) => e.kind === 'info' && e.text.includes('LobbyPal (*lobbyacct)'),
        m,
        `/${alias} lobby`,
      )
      expect(ev.text).toBe(
        'LobbyPal (*lobbyacct) is in channel Trade (DND: trading runes; away: grabbing potion).',
      )
    }

    // 2. Public game -> reveals public game name
    await pubGamer.flow.createGame({ name: 'PublicBaal', difficulty: 0 })
    await pubGamer.flow.joinGame('PublicBaal')
    await waitUntil(() => server.services.games.findPlayerGame('PubSorc') !== null)

    const pubMark = scout.events.length
    await scout.flow.sendChat('/whois PubSorc')
    const pubEv = await scout.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('PubSorc (*pubacct)'),
      pubMark,
      '/whois public game',
    )
    expect(pubEv.text).toBe(
      'PubSorc (*pubacct) is using Diablo II Lord of Destruction, in game PublicBaal.',
    )

    // 3. Passworded private game -> MUST say "in a private game" and NEVER leak room name or password!
    const secretRoomName = 'TopSecretRoom'
    const secretRoomPw = 'UltraSecretPw99'
    await privGamer.flow.createGame({
      name: secretRoomName,
      password: secretRoomPw,
      difficulty: 0,
    })
    await privGamer.flow.joinGame(secretRoomName, secretRoomPw)
    await waitUntil(() => server.services.games.findPlayerGame('PrivBarb') !== null)

    for (const q of ['/whereis PrivBarb', '/where *privacct']) {
      const m = scout.events.length
      await scout.flow.sendChat(q)
      const privEv = await scout.waitForEvent(
        (e) => e.kind === 'info' && e.text.includes('PrivBarb (*privacct)'),
        m,
        `${q} private game`,
      )
      expect(privEv.text).toBe(
        'PrivBarb (*privacct) is using Diablo II Lord of Destruction, in a private game.',
      )
      expect(privEv.text).not.toContain(secretRoomName)
      expect(privEv.text).not.toContain(secretRoomPw)
    }

    // 4. Cross-account charName === other accountName collision DND isolation
    const collGamer = await createChatClient(server.url, 'collacct', 'pass1234', {
      name: 'CollTarget',
      classId: 5,
    })
    const collLobby = await createChatClient(server.url, 'CollTarget', 'pass1234', {
      name: 'OtherHero',
      classId: 6,
    })
    await collLobby.flow.sendChat('/dnd DoNotLeakThisDnd')
    await collLobby.waitForEvent((e) => e.kind === 'info' && e.text.includes('DoNotLeakThisDnd'))
    await collGamer.flow.createGame({ name: 'CollRoom', difficulty: 0 })
    await collGamer.flow.joinGame('CollRoom')
    await waitUntil(() => server.services.games.findPlayerGame('CollTarget') !== null)

    const collMark = scout.events.length
    await scout.flow.sendChat('/whois CollTarget')
    const collEv = await scout.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('CollTarget (*collacct)'),
      collMark,
      '/whois collision isolation',
    )
    expect(collEv.text).toBe(
      'CollTarget (*collacct) is using Diablo II Lord of Destruction, in game CollRoom.',
    )
    expect(collEv.text).not.toContain('DoNotLeakThisDnd')

    // 5. Offline user -> error event
    const offMark = scout.events.length
    await scout.flow.sendChat('/whois CompletelyOfflineUser')
    const offEv = await scout.waitForEvent(
      (e) => e.kind === 'error' && e.text.includes('not logged on'),
      offMark,
      '/whois offline',
    )
    expect(offEv.text).toContain('CompletelyOfflineUser')

    await pubGamer.flow.leaveToLobby()
    await privGamer.flow.leaveToLobby()
    await collGamer.flow.leaveToLobby()
  }, 25_000)

  it('handles /stats end-to-end (self, deleted-char fallback, ladder rank, offline, 0-char, malformed, whitespace, say routing, zero sensitive leakage)', async () => {
    const secretAccountPassword = 'SuperSecretAcctPass!9'
    const statClient = await createChatClient(server.url, 'statacct', secretAccountPassword, {
      name: 'LadSorc',
      classId: 1,
      expansion: true,
      ladder: true,
    })
    await statClient.flow.createCharacter({
      name: 'BackupAma',
      classId: 0,
      expansion: true,
      ladder: false,
    })
    await statClient.flow.selectCharacter('LadSorc')

    // Ensure LadSorc is indexed on sc_exp ladder so Rank #1 is deterministically verified
    await server.services.ladder.upsert({
      mode: 'sc_exp',
      name: 'LadSorc',
      charClass: 1,
      level: 1,
      experience: 0,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      progression: 0,
      updatedAt: Date.now(),
    })

    // Offline account with a character (never enters chat)
    const offlineFlow = createTestRealmFlow(server.url)
    activeFlows.push(offlineFlow)
    await offlineFlow.createAccount('offlineacct', 'pass1234')
    await offlineFlow.login('offlineacct', 'pass1234')
    await offlineFlow.enterRealm()
    await offlineFlow.createCharacter({ name: 'OfflinePal', classId: 3, expansion: false, hardcore: true })
    await offlineFlow.close()

    // 0-character account
    const zeroFlow = createTestRealmFlow(server.url)
    activeFlows.push(zeroFlow)
    await zeroFlow.createAccount('zerocharacct', 'pass1234')
    await zeroFlow.close()

    // 1. Self /stats (selected ladder character with Rank #1)
    let mark = statClient.events.length
    await statClient.flow.sendChat('/stats')
    const selfEv = await statClient.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for LadSorc (*statacct):'),
      mark,
      'self /stats',
    )
    expect(selfEv.text).toBe(
      'Stats for LadSorc (*statacct): Level 1 Sorceress [Expansion, Softcore, Ladder] (Rank #1).',
    )

    // 2. Lookup by charName, *accountName, offline account, 0-char account
    mark = statClient.events.length
    await statClient.flow.sendChat('/stats BackupAma')
    const byCharEv = await statClient.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for BackupAma (*statacct):'),
      mark,
      '/stats BackupAma',
    )
    expect(byCharEv.text).toBe(
      'Stats for BackupAma (*statacct): Level 1 Amazon [Expansion, Softcore, Non-Ladder].',
    )

    mark = statClient.events.length
    await statClient.flow.sendChat('/stats *offlineacct')
    const offlineEv = await statClient.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for OfflinePal (*offlineacct):'),
      mark,
      '/stats *offlineacct',
    )
    expect(offlineEv.text).toBe(
      'Stats for OfflinePal (*offlineacct): Level 1 Paladin [Classic, Hardcore, Non-Ladder].',
    )

    mark = statClient.events.length
    await statClient.flow.sendChat('/stats *zerocharacct')
    const zeroEv = await statClient.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for *zerocharacct:'),
      mark,
      '/stats *zerocharacct',
    )
    expect(zeroEv.text).toBe('Stats for *zerocharacct: 0 characters.')

    // 3. Nonexistent user & malformed / path-traversal targets return clean errors with zero stack/path leak
    for (const badCmd of ['/stats NoSuchChar', '/stats ../../etc/passwd', '/stats *']) {
      mark = statClient.events.length
      await statClient.flow.sendChat(badCmd)
      const errEv = await statClient.waitForEvent((e) => e.kind === 'error', mark, badCmd)
      expect(errEv.text).not.toContain(mainDir)
      expect(errEv.text).not.toContain('ENOENT')
    }

    // 4. Whitespace after '/' ('/   stats LadSorc') AND raw WS { type: 'say', text: '/stats LadSorc' }
    const rawToken = await registerAndLoginToken(server.url, 'statacct', secretAccountPassword, {
      skipRegister: true,
    })
    const rawProbe = await openAuthedChatProbe(server.wsBaseUrl, rawToken)
    activeRawClients.push(rawProbe)

    const rawMark1 = rawProbe.chatEvents.length
    rawProbe.send({ type: 'command', text: '/   stats LadSorc' })
    const wsSpaceEv = await rawProbe.waitForChatEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for LadSorc (*statacct):'),
      rawMark1,
      '/   stats whitespace',
    )
    expect(wsSpaceEv.text).toContain('Sorceress')

    const rawMark2 = rawProbe.chatEvents.length
    rawProbe.send({ type: 'say', text: '/stats LadSorc' })
    const sayRouteEv = await rawProbe.waitForChatEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for LadSorc (*statacct):'),
      rawMark2,
      'say /stats routing',
    )
    expect(sayRouteEv.text).toContain('Sorceress')

    // 5. Selected-character-deleted fallback:
    //    Delete LadSorc directly in storage while chat session still holds requesterCharName='LadSorc'
    await server.storage.characters.delete('LadSorc')
    mark = statClient.events.length
    await statClient.flow.sendChat('/stats')
    const fallbackCharEv = await statClient.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for BackupAma (*statacct):'),
      mark,
      '/stats fallback after selected char deleted',
    )
    expect(fallbackCharEv.text).toContain('BackupAma')

    // Now delete BackupAma via HTTP too -> self /stats falls back to 0 characters cleanly
    await statClient.flow.deleteCharacter('BackupAma')
    mark = statClient.events.length
    await statClient.flow.sendChat('/stats')
    const fallbackZeroEv = await statClient.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Stats for *statacct: 0 characters.'),
      mark,
      '/stats fallback to 0 characters',
    )
    expect(fallbackZeroEv.text).toBe('Stats for *statacct: 0 characters.')

    // 6. Zero sensitive data leakage across all observed chat events
    const allTexts = [
      ...statClient.events.map((e) => e.text),
      ...rawProbe.chatEvents.map((e) => e.text),
    ].join('\n')
    expect(allTexts).not.toContain(secretAccountPassword)
    expect(allTexts).not.toContain(rawToken)
    expect(allTexts).not.toContain('scrypt')
    expect(allTexts).not.toContain('saltHex')
    expect(allTexts).not.toContain('passwordHash')
  })

  it('enforces time-based per-account and per-IP /stats throttling across concurrent sockets, reconnects, and distinct accounts on the same IP', async () => {
    const rlDir = makeTempRealmDir('d2realm-chat-stats-rl-')
    extraDirs.push(rlDir)
    const rlServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: rlDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 32,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          chatStats: { maxRequests: 2, windowMs: 60_000, burst: 2 },
        },
      },
    })
    extraServers.push(rlServer)

    const tok1 = await registerAndLoginToken(rlServer.url, 'rluserone', 'pass1234')
    const tok2 = await registerAndLoginToken(rlServer.url, 'rlusertwo', 'pass1234')

    // Socket 1 for rluserone: burst of 2 succeeds, 3rd is throttled
    const sock1 = await openAuthedChatProbe(rlServer.wsBaseUrl, tok1)
    activeRawClients.push(sock1)

    for (let i = 0; i < 2; i++) {
      const m = sock1.chatEvents.length
      sock1.send({ type: 'command', text: '/stats' })
      const okEv = await sock1.waitForChatEvent(
        (e) => e.kind === 'info' && e.text.includes('Stats for *rluserone:'),
        m,
        `burst /stats #${i + 1}`,
      )
      expect(okEv.kind).toBe('info')
    }

    const m3 = sock1.chatEvents.length
    sock1.send({ type: 'command', text: '/stats' })
    const throttled1 = await sock1.waitForChatEvent(
      (e) => e.kind === 'error' && e.text.includes('too quickly'),
      m3,
      '3rd /stats throttled on sock1',
    )
    expect(throttled1.text).toBe('You are querying /stats too quickly; please wait.')

    // Second concurrent socket for SAME account is STILL throttled (even via { type: 'say', text: '/ stats' })!
    const sock1b = await openAuthedChatProbe(rlServer.wsBaseUrl, tok1)
    activeRawClients.push(sock1b)
    const m4 = sock1b.chatEvents.length
    sock1b.send({ type: 'say', text: '/   stats' })
    const throttled2 = await sock1b.waitForChatEvent(
      (e) => e.kind === 'error' && e.text.includes('too quickly'),
      m4,
      '/stats throttled on 2nd socket',
    )
    expect(throttled2.text).toBe('You are querying /stats too quickly; please wait.')

    // Close BOTH sockets and reconnect rluserone -> STILL throttled across reconnect!
    await sock1.close()
    await sock1b.close()
    const sock1Reconn = await openAuthedChatProbe(rlServer.wsBaseUrl, tok1)
    activeRawClients.push(sock1Reconn)
    const m5 = sock1Reconn.chatEvents.length
    sock1Reconn.send({ type: 'command', text: '/stats' })
    const throttled3 = await sock1Reconn.waitForChatEvent(
      (e) => e.kind === 'error' && e.text.includes('too quickly'),
      m5,
      '/stats throttled after reconnect',
    )
    expect(throttled3.text).toBe('You are querying /stats too quickly; please wait.')

    // Distinct second account on SAME loopback IP -> STILL throttled by IP bucket!
    const sock2 = await openAuthedChatProbe(rlServer.wsBaseUrl, tok2)
    activeRawClients.push(sock2)
    const m6 = sock2.chatEvents.length
    sock2.send({ type: 'command', text: '/stats' })
    const throttledIp = await sock2.waitForChatEvent(
      (e) => e.kind === 'error' && e.text.includes('too quickly'),
      m6,
      '/stats throttled across accounts on same IP',
    )
    expect(throttledIp.text).toBe('You are querying /stats too quickly; please wait.')

    // Maintenance sweep executes cleanly with chatWs.pruneRateBuckets wired in
    const sweep = await rlServer.runMaintenanceSweep()
    expect(sweep.prunedRateBuckets).toBeGreaterThanOrEqual(0)
  })

  it('enforces system channel protection, custom channel op 0x02, multi-socket effective userFlags, /kick, /ban (incl. in-game-only & char switch), /unban, /designate heir promotion, and /op transfer', async () => {
    const founder = await createChatClient(server.url, 'modfounder', 'pass1234', {
      name: 'ClanChief',
      classId: 3,
    })
    const officer = await createChatClient(server.url, 'modheir', 'pass1234', {
      name: 'ClanOfficer',
      classId: 1,
    })
    const guest = await createChatClient(server.url, 'modguest', 'pass1234', {
      name: 'ClanGuest',
      classId: 4,
    })

    // 1. Protected system channels ('Diablo II' & 'Trade') refuse all moderation commands
    for (const sysCh of ['Diablo II', 'Trade'] as const) {
      if (sysCh !== 'Diablo II') {
        const m = founder.events.length
        await founder.flow.joinChannel(sysCh)
        await founder.waitForEvent((e) => e.kind === 'channel' && e.text === sysCh, m)
      }
      for (const cmd of [
        '/designate ClanOfficer',
        '/op ClanOfficer',
        '/kick ClanGuest',
        '/ban ClanGuest',
        '/unban ClanGuest',
      ]) {
        const m = founder.events.length
        await founder.flow.sendChat(cmd)
        const denied = await founder.waitForEvent(
          (e) =>
            e.kind === 'error' &&
            e.text.includes('Channel moderation commands are not permitted in system channel'),
          m,
          `system channel refusal (${sysCh} ${cmd})`,
        )
        expect(denied.kind).toBe('error')
      }
    }

    // 2. Founder creates custom channel 'MyClan' and receives operator flag 0x02
    let fMark = founder.events.length
    await founder.flow.joinChannel('MyClan')
    const founderJoinEv = await founder.waitForEvent(
      (e) => e.kind === 'channel' && e.text === 'MyClan',
      fMark,
      'founder join MyClan',
    )
    expect((founderJoinEv.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)

    // 3. Multi-socket completeAuth effective userFlags: second socket for Founder MUST receive 0x02!
    const founderTok2 = await registerAndLoginToken(server.url, 'modfounder', 'pass1234', {
      skipRegister: true,
    })
    const founderSecondSocket = await openAuthedChatProbe(server.wsBaseUrl, founderTok2)
    activeRawClients.push(founderSecondSocket)
    const multiSockChEv = await founderSecondSocket.waitForChatEvent(
      (e) => e.kind === 'channel' && e.text === 'MyClan',
      0,
      'multi-socket effective userFlags',
    )
    expect((multiSockChEv.userFlags & CHAT_USER_FLAGS.operator) !== 0).toBe(true)
    await founderSecondSocket.close()

    // 4. Officer and Guest join 'MyClan'; non-op moderation is denied
    let oMark = officer.events.length
    await officer.flow.joinChannel('MyClan')
    const officerJoinEv = await officer.waitForEvent(
      (e) => e.kind === 'channel' && e.text === 'MyClan',
      oMark,
    )
    expect((officerJoinEv.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)

    let gMark = guest.events.length
    await guest.flow.joinChannel('MyClan')
    const guestJoinEv = await guest.waitForEvent(
      (e) => e.kind === 'channel' && e.text === 'MyClan',
      gMark,
    )
    expect((guestJoinEv.userFlags & CHAT_USER_FLAGS.operator) === 0).toBe(true)

    gMark = guest.events.length
    await guest.flow.sendChat('/kick ClanOfficer')
    const nonOpErr = await guest.waitForEvent(
      (e) => e.kind === 'error' && e.text === 'You are not a channel operator.',
      gMark,
      'non-op kick refusal',
    )
    expect(nonOpErr.kind).toBe('error')

    // 5. /kick moves Guest to 'Diablo II' with notice and allows immediate rejoin
    gMark = guest.events.length
    fMark = founder.events.length
    await founder.flow.sendChat('/kick ClanGuest disruptive')
    await guest.waitForEvent((e) => e.kind === 'channel' && e.text === 'Diablo II', gMark, 'kicked to Diablo II')
    const guestKickNotice = await guest.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('You were kicked out of channel MyClan by ClanChief (disruptive).'),
      gMark,
    )
    expect(guestKickNotice.kind).toBe('info')
    await founder.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('ClanGuest was kicked out of the channel by ClanChief (disruptive).'),
      fMark,
    )

    gMark = guest.events.length
    await guest.flow.joinChannel('MyClan')
    await guest.waitForEvent((e) => e.kind === 'channel' && e.text === 'MyClan', gMark, 'rejoin after kick')

    // 6. /ban moves Guest to 'Diablo II', includes (*modguest), blocks rejoin even after char switch,
    //    and /unban by original charName ('ClanGuest') restores access!
    gMark = guest.events.length
    fMark = founder.events.length
    await founder.flow.sendChat('/ban ClanGuest spamming')
    await guest.waitForEvent((e) => e.kind === 'channel' && e.text === 'Diablo II', gMark, 'banned to Diablo II')
    await guest.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('You were banned from channel MyClan by ClanChief (spamming).'),
      gMark,
    )
    await founder.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('ClanGuest (*modguest) was banned from the channel by ClanChief (spamming).'),
      fMark,
    )

    // Switch character on Guest account -> rejoin STILL blocked!
    await guest.flow.createCharacter({ name: 'GuestAlt', classId: 0 })
    await guest.flow.selectCharacter('GuestAlt')
    gMark = guest.events.length
    await guest.flow.joinChannel('MyClan')
    const blockedRejoin = await guest.waitForEvent(
      (e) => e.kind === 'error' && e.text === 'You are banned from channel MyClan.',
      gMark,
      'banned rejoin blocked after char switch',
    )
    expect(blockedRejoin.kind).toBe('error')

    // /unban by previous charName ('ClanGuest') works via bannedCharAliases!
    fMark = founder.events.length
    await founder.flow.sendChat('/unban ClanGuest')
    await founder.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('has been unbanned from the channel by ClanChief.'),
      fMark,
      '/unban ClanGuest',
    )
    gMark = guest.events.length
    await guest.flow.joinChannel('MyClan')
    await guest.waitForEvent((e) => e.kind === 'channel' && e.text === 'MyClan', gMark, 'rejoin after unban')

    // 7. In-game-only player ban via presenceLookup (player NOT connected to /ws/chat)
    const igVictim = await createChatClient(
      server.url,
      'igvictim',
      'pass1234',
      { name: 'SoloBarb', classId: 4 },
      { skipEnterChat: true },
    )
    await igVictim.flow.createGame({ name: 'SoloFarm', difficulty: 0 })
    await igVictim.flow.joinGame('SoloFarm')
    await waitUntil(() => server.services.games.findPlayerGame('SoloBarb') !== null)

    fMark = founder.events.length
    await founder.flow.sendChat('/ban SoloBarb')
    await founder.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('SoloBarb (*igvictim) was banned from the channel by ClanChief.'),
      fMark,
      'in-game-only /ban SoloBarb',
    )
    await igVictim.flow.enterChat()
    const igMark = igVictim.events.length
    await igVictim.flow.joinChannel('MyClan')
    await igVictim.waitForEvent(
      (e) => e.kind === 'error' && e.text === 'You are banned from channel MyClan.',
      igMark,
      'in-game-only victim blocked from MyClan',
    )
    fMark = founder.events.length
    await founder.flow.sendChat('/unban *igvictim')
    await founder.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('has been unbanned from the channel by ClanChief.'),
      fMark,
    )
    await igVictim.flow.leaveToLobby()

    // 8. /designate ClanOfficer + Founder disconnect -> Officer inherits op with userFlags (0x09)!
    oMark = officer.events.length
    await founder.flow.sendChat('/designate ClanOfficer')
    await officer.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'ClanChief has designated you as the channel heir.',
      oMark,
      '/designate heir notice',
    )

    oMark = officer.events.length
    gMark = guest.events.length
    await founder.flow.close()
    const promotedFlag = await officer.waitForEvent(
      (e) =>
        e.kind === 'userFlags' &&
        e.username === 'ClanOfficer' &&
        (e.userFlags & CHAT_USER_FLAGS.operator) !== 0,
      oMark,
      'heir userFlags promotion',
    )
    expect(promotedFlag.eventId).toBe(0x09)
    await officer.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'You are now the operator of channel MyClan.',
      oMark,
    )
    await guest.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'ClanOfficer is now the operator of channel MyClan.',
      gMark,
    )

    // 9. /op GuestAlt immediately transfers op with userFlags broadcast; old op denied, new op succeeds!
    oMark = officer.events.length
    gMark = guest.events.length
    await officer.flow.sendChat('/op GuestAlt')
    await guest.waitForEvent(
      (e) =>
        e.kind === 'userFlags' &&
        e.username === 'GuestAlt' &&
        (e.userFlags & CHAT_USER_FLAGS.operator) !== 0,
      gMark,
      '/op new op userFlags',
    )
    await guest.waitForEvent(
      (e) =>
        e.kind === 'userFlags' &&
        e.username === 'ClanOfficer' &&
        (e.userFlags & CHAT_USER_FLAGS.operator) === 0,
      gMark,
      '/op old op cleared userFlags',
    )
    await guest.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'ClanOfficer has given channel operator status to GuestAlt.',
      gMark,
    )

    oMark = officer.events.length
    await officer.flow.sendChat('/kick GuestAlt')
    await officer.waitForEvent(
      (e) => e.kind === 'error' && e.text === 'You are not a channel operator.',
      oMark,
      'old op denied after /op',
    )

    oMark = officer.events.length
    await guest.flow.sendChat('/kick ClanOfficer')
    await officer.waitForEvent(
      (e) => e.kind === 'channel' && e.text === 'Diablo II',
      oMark,
      'new op kicks old op',
    )
  }, 30_000)
})
