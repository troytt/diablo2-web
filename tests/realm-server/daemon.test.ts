/**
 * Full single-port `realm-server/` daemon integration tests using the real `createRealmOnlineFlow`
 * client (`src/netproto/index.ts`), real `ws` sockets, atomic `FileRealmStorage`, and full 5-Act
 * `SharedArrayBuffer` DRLG world loading (SPEC.md §§4–6).
 */

import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  encodeC2sGameLogon,
  encodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  getDefault113cItemDataTables,
  readD2sSave113c,
  uuidStringToBytes,
  type ChatEvent,
  type RealmJoinGameTicket,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  loadRealmServerConfigFromCli,
  loadSharedDrlgBundle,
  startRealmServer,
  type RealmLogEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')

describe('Phase 5: Single-Port Realm Server Daemon (HTTP + /ws/chat + /ws/game)', () => {
  const extraDirs: string[] = []
  const extraServers: RealmServerHandle[] = []
  let mainDir = ''
  let server!: RealmServerHandle
  const capturedLogLines: string[] = []
  const capturedLogs: RealmLogEntry[] = []

  beforeAll(async () => {
    mainDir = makeTempRealmDir('d2realm-daemon-main-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      corsAllowedOrigins: ['http://localhost:8080', 'http://127.0.0.1:8080'],
      chatAuthTimeoutMs: 250,
      gameHelloTimeoutMs: 250,
      logLevel: 'debug',
      logSink: (entry, line) => {
        capturedLogs.push(entry)
        capturedLogLines.push(line)
      },
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxHttpBodyBytes: 4_096,
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
    })
  }, 30_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(mainDir)
  }, 20_000)

  afterEach(async () => {
    while (extraServers.length > 0) {
      await extraServers.pop()!.close()
    }
    while (extraDirs.length > 0) {
      removeTempRealmDir(extraDirs.pop()!)
    }
  }, 20_000)

  it('loads full 5-Act DRLG into a single SharedArrayBuffer, supports .gz fallback, and enforces stock 1.13c defaults', () => {
    expect(server.sharedDrlg).not.toBeNull()
    expect(server.sharedDrlg!.sharedBinBuffer).toBeInstanceOf(SharedArrayBuffer)
    expect(server.sharedDrlg!.binByteLength).toBeGreaterThan(10_000_000)
    expect(server.config.enableBattleNetEvents).toBe(false)
    expect(server.config.ladderSeasonStart).toEqual({ lo: 0, hi: 0 })
    expect(server.config.allowTestFaultInjection).toBe(false)

    // Verify gzip fallback when only .gz files exist.
    const gzDir = makeTempRealmDir('d2realm-drlg-gz-')
    extraDirs.push(gzDir)
    const manifest = JSON.stringify({
      ds1Files: { 'data/global/tiles/act1/town/town.ds1': { offset: 0, length: 4 } },
      dt1HeaderFiles: {},
    })
    writeFileSync(join(gzDir, 'drlg-bundle.json.gz'), gzipSync(Buffer.from(manifest, 'utf8')))
    writeFileSync(join(gzDir, 'drlg-bundle.bin.gz'), gzipSync(Buffer.from([1, 2, 3, 4])))
    const loadedGz = loadSharedDrlgBundle({ drlgBundleDir: gzDir })
    expect(loadedGz).not.toBeNull()
    expect(loadedGz!.usedGzip).toBe(true)
    expect(loadedGz!.sharedBinBuffer).toBeInstanceOf(SharedArrayBuffer)
    expect(Array.from(new Uint8Array(loadedGz!.sharedBinBuffer))).toEqual([1, 2, 3, 4])

    // Verify CLI config loader requires TLS unless --dev-no-tls is explicit.
    expect(() => loadRealmServerConfigFromCli(['--data-dir=/tmp/x'], {})).toThrow(/TLS/)
    const parsedCli = loadRealmServerConfigFromCli(
      ['--dev-no-tls', '--port=9443', '--cors-origin=http://localhost:8080', '--max-games-per-worker=8'],
      {},
    )
    expect(parsedCli.tls).toBe(false)
    expect(parsedCli.port).toBe(9443)
    expect(parsedCli.corsAllowedOrigins).toEqual(['http://localhost:8080'])
    expect(parsedCli.maxGamesPerWorker).toBe(8)
    expect(parsedCli.enableBattleNetEvents).toBe(false)
  })

  it('serves health, auth lifecycle (register->login->me->realms->logout), char CRUD + Classic->Exp upgrade, and ladder', async () => {
    const healthRes = await fetch(`${server.url}/api/v1/health`)
    expect(healthRes.status).toBe(200)
    expect(await healthRes.json()).toEqual({ ok: true, status: 'ok', version: '1.13c' })

    // Register must return 201 and NOT mint an orphan sessionToken (SPEC.md §4.1 A).
    const secretPw = 'TopSecretPass99!'
    const regRes = await fetch(`${server.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: secretPw }),
    })
    expect(regRes.status).toBe(201)
    const regBody = (await regRes.json()) as Record<string, unknown>
    expect(regBody.ok).toBe(true)
    expect(regBody.sessionToken).toBeUndefined()
    expect((regBody.account as Record<string, unknown>).username).toBe('alice')
    expect((regBody.account as Record<string, unknown>).passwordHash).toBeUndefined()

    // Login + /auth/me + /realms
    const loginRes = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: secretPw }),
    })
    expect(loginRes.status).toBe(200)
    const loginBody = (await loginRes.json()) as { readonly ok: true; readonly sessionToken: string }
    const token = loginBody.sessionToken
    expect(token.length).toBeGreaterThan(20)

    const meRes = await fetch(`${server.url}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(meRes.status).toBe(200)
    expect(((await meRes.json()) as { readonly account: { readonly username: string } }).account.username).toBe('alice')

    const realmsRes = await fetch(`${server.url}/api/v1/realms`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(realmsRes.status).toBe(200)
    const realmsBody = (await realmsRes.json()) as { readonly realms: readonly { readonly id: number; readonly title: string }[] }
    expect(realmsBody.realms.length).toBe(1)
    expect(realmsBody.realms[0]!.id).toBe(1)

    // Create Classic character, GET /:name, select, upgrade Classic -> Expansion, delete via real flow.
    const flow = createTestRealmFlow(server.url)
    await flow.login('alice', secretPw)
    const initialChars = await flow.enterRealm()
    expect(initialChars).toEqual([])

    await flow.createCharacter({ name: 'AliceClassic', classId: 1, expansion: false, ladder: true })
    const getOne = await fetch(`${server.url}/api/v1/characters/AliceClassic`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(getOne.status).toBe(200)
    const getOneBody = (await getOne.json()) as {
      readonly ok: true
      readonly locked: boolean
      readonly character: { readonly expansion: boolean }
    }
    expect(getOneBody.locked).toBe(false)
    expect(getOneBody.character.expansion).toBe(false)

    await flow.selectCharacter('AliceClassic')
    await flow.upgradeCharacter('AliceClassic')
    const afterUpgrade = await flow.listCharacters()
    expect(afterUpgrade[0]!.expansion).toBe(true)

    // Ladder supports both ?mode=sc_exp (realm-online-flow) and /ladder/sc_exp.
    const ladderFlow = await flow.getLadder({ mode: 'sc_exp' })
    expect(ladderFlow.total).toBeGreaterThanOrEqual(1)
    expect(ladderFlow.entries.some((e) => e.name === 'AliceClassic')).toBe(true)
    const ladderAlias = await fetch(`${server.url}/api/v1/ladder/sc_exp`)
    expect(ladderAlias.status).toBe(200)
    const ladderAliasBody = (await ladderAlias.json()) as { readonly ok: true; readonly total: number }
    expect(ladderAliasBody.total).toBe(ladderFlow.total)

    // Delete removes character and cleans up ladder entry.
    await flow.deleteCharacter('AliceClassic')
    expect(await flow.listCharacters()).toEqual([])
    const ladderAfterDel = await flow.getLadder({ mode: 'sc_exp' })
    expect(ladderAfterDel.entries.some((e) => e.name === 'AliceClassic')).toBe(false)

    // Logout revokes token.
    const logoutRes = await fetch(`${server.url}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(logoutRes.status).toBe(200)
    const afterLogout = await fetch(`${server.url}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(afterLogout.status).toBe(401)

    await flow.close()

    // Ensure neither password nor session token leaked into structured logs!
    const allLogs = capturedLogLines.join('\n')
    expect(allLogs).not.toContain(secretPw)
    expect(allLogs).not.toContain(token)
  })

  it('enforces /ws/chat security (4001 timeout, ?token= rejection, binary 1003, pre-auth drop) and BNCS non-echo chat + whispers', async () => {
    // 1. Auth timeout -> 4001
    const silentProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/chat`)
    // Pre-auth say must be dropped without crashing or granting auth.
    silentProbe.ws.send(JSON.stringify({ type: 'say', text: 'sneaky preauth' }))
    const timeoutClose = await silentProbe.closed
    expect(timeoutClose.code).toBe(4001)

    // 2. ?token= query param -> rejected immediately with 4001 and never logged!
    const leakedQueryToken = 'NEVER_LOG_THIS_QUERY_TOKEN_XYZ'
    const queryProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/chat?token=${leakedQueryToken}`)
    const queryClose = await queryProbe.closed
    expect(queryClose.code).toBe(4001)
    expect(capturedLogLines.join('\n')).not.toContain(leakedQueryToken)

    // 3. Binary frame -> rejected with 1003
    const binProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/chat`)
    binProbe.ws.send(new Uint8Array([0x01, 0x02, 0x03]))
    const binClose = await binProbe.closed
    expect(binClose.code).toBe(1003)

    // 4. Two real flows chatting: BNCS non-echo talk + whisper + /whoami
    const f1 = createTestRealmFlow(server.url)
    const f2 = createTestRealmFlow(server.url)
    await f1.createAccount('chatone', 'pass123')
    await f2.createAccount('chattwo', 'pass123')
    await f1.login('chatone', 'pass123')
    await f2.login('chattwo', 'pass123')

    const ev1: ChatEvent[] = []
    const ev2: ChatEvent[] = []
    f1.onChatEvent((e) => ev1.push(e))
    f2.onChatEvent((e) => ev2.push(e))

    await f1.enterChat()
    await f2.enterChat()
    await waitUntil(() => ev1.some((e) => e.kind === 'join' && e.username === 'chattwo'))

    await f1.sendChat('Hello Sanctuary')
    await waitUntil(() => ev2.some((e) => e.kind === 'talk' && e.text === 'Hello Sanctuary'))
    // BNCS EID_TALK semantics: sender must NOT receive echo of own normal say!
    await new Promise<void>((res) => setTimeout(res, 60))
    expect(ev1.some((e) => e.kind === 'talk' && e.text === 'Hello Sanctuary')).toBe(false)

    // Whisper + /whoami
    await f1.sendChat('/w chattwo secret trade')
    await waitUntil(() => ev2.some((e) => e.kind === 'whisper' && e.text === 'secret trade'))
    await waitUntil(() => ev1.some((e) => e.kind === 'whisperSent' && e.text === 'secret trade'))

    await f1.sendChat('/whoami')
    await waitUntil(() => ev1.some((e) => e.kind === 'info' && e.text.includes('chatone')))

    // Channel broadcast hook
    const bRes = await server.broadcast({
      scope: 'channel',
      target: 'Diablo II',
      message: 'Ladder news!',
    })
    expect(bRes.chatRecipients).toBe(2)
    await waitUntil(() => ev1.some((e) => e.kind === 'broadcast' && e.text === 'Ladder news!'))
    await waitUntil(() => ev2.some((e) => e.kind === 'broadcast' && e.text === 'Ladder news!'))

    await f1.close()
    await f2.close()
  })

  it('runs full single-port full-DRLG game lifecycle via createRealmOnlineFlow (0x68->0x6B->Act1 Town->stat->broadcast->leave->.d2s saved + lock released)', async () => {
    const flow = createTestRealmFlow(server.url)
    await flow.createAccount('heroacct', 'pass123')
    await flow.login('heroacct', 'pass123')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'TownSorc', classId: 1, expansion: true })
    const seeded = await seedCharacterAttributes(server, 'TownSorc', { statpts: 5, gold: 250 })
    await flow.selectCharacter('TownSorc')

    const chatEvents: ChatEvent[] = []
    flow.onChatEvent((e) => chatEvents.push(e))
    await flow.enterChat()

    await flow.createGame({ name: 'ActOneRun', description: 'full drlg', difficulty: 0 })
    const listed = await flow.listGames()
    expect(listed.some((g) => g.name === 'ActOneRun')).toBe(true)

    const adapter = await flow.joinGame('ActOneRun')
    expect(flow.state).toBe('ingame')

    const gameEvents: ServerEvent[] = []
    adapter.onEvent((ev) => gameEvents.push(ev))

    // Verify lock transitioned to 'ingame', room reports full DRLG, and delete/select reject while locked.
    await waitUntil(async () => {
      const lock = await server.storage.locks.getCharLock('TownSorc')
      return lock !== null && lock.state === 'ingame'
    })
    const rooms = server.listRooms()
    const room = rooms.find((r) => r.name === 'ActOneRun')
    expect(room).toBeDefined()
    expect(room!.hasFullDrlg).toBe(true)
    expect(room!.playerCount).toBe(1)

    const detail = await server.getRoomDetail(room!.gameId)
    expect(detail).not.toBeNull()
    expect(detail!.players.length).toBe(1)
    expect(detail!.players[0]!.charName).toBe('TownSorc')
    expect(detail!.players[0]!.areaId).toBe(1) // Rogue Encampment (Act 1 Town)

    const info = await flow.getGameInfo('ActOneRun')
    expect(info.players.some((p) => p.name === 'TownSorc')).toBe(true)
    expect(server.listOnlinePlayers().some((p) => p.charName === 'TownSorc')).toBe(true)

    // Locked character cannot be deleted or re-selected while online!
    await expect(flow.deleteCharacter('TownSorc')).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })
    await expect(flow.selectCharacter('TownSorc')).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })

    // Global broadcast delivers BOTH S2C 0x26 in-game AND ChatEvent on /ws/chat!
    const gb = await server.broadcast({
      scope: 'global',
      message: 'Maintenance in 10 minutes',
      senderName: 'Server',
    })
    expect(gb.inGameRecipients).toBeGreaterThanOrEqual(1)
    expect(gb.chatRecipients).toBeGreaterThanOrEqual(1)
    await waitUntil(() =>
      gameEvents.some((e) => e.type === 'Chat' && e.text.includes('Maintenance in 10 minutes')),
    )
    await waitUntil(() =>
      chatEvents.some((e) => e.kind === 'broadcast' && e.text.includes('Maintenance in 10 minutes')),
    )

    // Spend 1 Strength point (C2S 0x3A) so leaving persists a modified .d2s!
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await new Promise<void>((res) => setTimeout(res, 250))

    // Voluntary leave -> C2S 0x69 -> S2C B0 05 06 -> save -> lock released.
    await flow.leaveToLobby()
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('TownSorc')) === null,
      5_000,
      20,
      'TownSorc lock release',
    )

    const saved = await server.storage.characters.get('TownSorc')
    expect(saved).not.toBeNull()
    const decoded = readD2sSave113c(saved!.d2sBytes, getDefault113cItemDataTables())
    expect(decoded.attributes.strength).toBe(seeded.initialStrength + 1)
    expect(decoded.attributes.statpts).toBe(seeded.initialStatPts - 1)
    expect(decoded.attributes.gold).toBe(250)

    await server.scheduler.endGame(room!.gameId)
    await flow.close()
  }, 25_000)

  it('enforces CORS + Vary: Origin, 413 PAYLOAD_TOO_LARGE, rate limiting 429 (ignoring spoofed XFF), and version !== 0x0D rejection on HELLO & C2S 0x68', async () => {
    // 1. CORS allowlist + unconditional Vary: Origin
    const allowedCors = await fetch(`${server.url}/api/v1/health`, {
      headers: { Origin: 'http://localhost:8080' },
    })
    expect(allowedCors.headers.get('access-control-allow-origin')).toBe('http://localhost:8080')
    expect(allowedCors.headers.get('vary')).toBe('Origin')

    const deniedCors = await fetch(`${server.url}/api/v1/health`, {
      headers: { Origin: 'https://evil.example' },
    })
    expect(deniedCors.headers.get('access-control-allow-origin')).toBeNull()
    expect(deniedCors.headers.get('vary')).toBe('Origin')

    const preflight = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:8080' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST')

    // 2. 413 PAYLOAD_TOO_LARGE (server limit is 4096 bytes)
    const hugeBody = JSON.stringify({ username: 'big', password: 'x'.repeat(5_000) })
    const tooBigRes = await fetch(`${server.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    })
    expect(tooBigRes.status).toBe(413)
    const tooBigJson = (await tooBigRes.json()) as { readonly ok: boolean; readonly code: string }
    expect(tooBigJson).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' })

    // 3. Dedicated rate-limit server: burst=2 on register, trustProxy=false ignores spoofed XFF!
    const rlDir = makeTempRealmDir('d2realm-rl-')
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
      trustProxy: false,
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        rateLimit: {
          register: { maxRequests: 2, windowMs: 60_000, burst: 2 },
        },
      },
    })
    extraServers.push(rlServer)

    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${rlServer.url}/api/v1/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `198.51.100.${i + 1}`,
        },
        body: JSON.stringify({ username: `rluser${i}`, password: 'password123' }),
      })
      expect(r.status).toBe(201)
    }
    const r3 = await fetch(`${rlServer.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.99',
      },
      body: JSON.stringify({ username: 'rluser2', password: 'password123' }),
    })
    expect(r3.status).toBe(429)
    expect(Number(r3.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await r3.json()).toMatchObject({ ok: false, code: 'RATE_LIMITED' })

    // 4. /ws/game HELLO timeout (4001), text frame (1003), bad version in HELLO (0x0C), and bad version in raw C2S 0x68 (0x0C)!
    const gameTimeoutProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    expect((await gameTimeoutProbe.closed).code).toBe(4001)

    const gameTextProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    gameTextProbe.ws.send('not binary')
    expect((await gameTextProbe.closed).code).toBe(1003)

    // Mint a real ticket and test HELLO version !== 0x0D (does not consume ticket) then C2S 0x68 version !== 0x0D!
    await fetch(`${server.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'veruser', password: 'password123' }),
    })
    const vLogin = (await (
      await fetch(`${server.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'veruser', password: 'password123' }),
      })
    ).json()) as { readonly sessionToken: string }
    const authHdr = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${vLogin.sessionToken}`,
    }
    await fetch(`${server.url}/api/v1/characters`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ name: 'VerPaladin', classId: 3 }),
    })
    const createdGame = (await (
      await fetch(`${server.url}/api/v1/games`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ name: 'VerRoom', charName: 'VerPaladin' }),
      })
    ).json()) as { readonly gameId: number }
    const ticket = (await (
      await fetch(`${server.url}/api/v1/games/VerRoom/join`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ charName: 'VerPaladin' }),
      })
    ).json()) as RealmJoinGameTicket
    const sidBytes = uuidStringToBytes(ticket.gameSessionId)

    // 4a. HELLO with version 0x0C rejected with GAME_VERSION_MISMATCH!
    const badHello = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    badHello.ws.send(
      encodeRealmGameHelloC2s(sidBytes, {
        sessionToken: vLogin.sessionToken,
        gameSessionId: ticket.gameSessionId,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        charName: 'VerPaladin',
        version: 0x0c,
      }),
    )
    const replyMsg = await badHello.waitForMessage(0)
    const replyFrame = decodeRealmGameFrame(replyMsg.bytes!)
    const replyJson = JSON.parse(Buffer.from(replyFrame.payload).toString('utf8')) as {
      readonly ok: boolean
      readonly code: string
    }
    expect(replyJson).toMatchObject({ ok: false, code: 'GAME_VERSION_MISMATCH' })
    expect((await badHello.closed).code).toBe(4002)

    // 4b. Valid HELLO (0x0D) followed by raw C2S 0x68 with versionByte = 0x0C -> rejected + lock released!
    const bad0x68 = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    bad0x68.ws.send(
      encodeRealmGameHelloC2s(sidBytes, {
        sessionToken: vLogin.sessionToken,
        gameSessionId: ticket.gameSessionId,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        charName: 'VerPaladin',
        version: 0x0d,
      }),
    )
    const okReply = decodeRealmGameFrame((await bad0x68.waitForMessage(0)).bytes!)
    expect(JSON.parse(Buffer.from(okReply.payload).toString('utf8'))).toMatchObject({ ok: true })
    const greeting = decodeRealmGameFrame((await bad0x68.waitForMessage(1)).bytes!)
    expect(greeting.frameType).toBe(RealmGameFrameType.DATA)
    expect(Array.from(greeting.payload)).toEqual([0xaf, 0x01])

    // Single-use ticket replay attempt must fail!
    const replayProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    replayProbe.ws.send(
      encodeRealmGameHelloC2s(sidBytes, {
        sessionToken: vLogin.sessionToken,
        gameSessionId: ticket.gameSessionId,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        charName: 'VerPaladin',
        version: 0x0d,
      }),
    )
    const replayReply = decodeRealmGameFrame((await replayProbe.waitForMessage(0)).bytes!)
    expect(JSON.parse(Buffer.from(replayReply.payload).toString('utf8'))).toMatchObject({
      ok: false,
      code: 'INVALID_GAME_TICKET',
    })
    await replayProbe.closed

    // Now send C2S 0x68 with bad version 0x0C (offset +8 u32 LE)!
    const badLogonPkt = encodeC2sGameLogon({
      gameHash: ticket.gameToken,
      gameToken: ticket.gameId & 0xffff,
      charClass: 3,
      charName: 'VerPaladin',
      expansion: true,
      versionByte: 0x0c,
    })
    bad0x68.ws.send(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        ackSeq: 1,
        sessionId: sidBytes,
        payload: badLogonPkt,
      }),
    )
    const bad0x68Close = await bad0x68.closed
    expect(bad0x68Close.code).toBe(4002)
    expect(bad0x68Close.reason).toBe('GAME_VERSION_MISMATCH')
    await waitUntil(async () => (await server.storage.locks.getCharLock('VerPaladin')) === null)

    await server.scheduler.endGame(createdGame.gameId)
  })

  it('enforces the 8-player room cap (9th player receives 409 GAME_FULL)', async () => {
    const capDir = makeTempRealmDir('d2realm-8p-')
    extraDirs.push(capDir)
    const capServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: capDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
    })
    extraServers.push(capServer)

    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
    const flows: ReturnType<typeof createRealmOnlineFlow>[] = []
    for (let i = 0; i < 9; i++) {
      const f = createTestRealmFlow(capServer.url)
      flows.push(f)
      await f.createAccount(`capacct${i}`, 'pass123')
      await f.login(`capacct${i}`, 'pass123')
      await f.enterRealm()
      await f.createCharacter({ name: `CapHero${letters[i]}`, classId: (i % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6 })
      await f.selectCharacter(`CapHero${letters[i]}`)
    }

    await flows[0]!.createGame({ name: 'EightMax', maxPlayers: 8, difficulty: 0 })
    for (let i = 0; i < 8; i++) {
      await flows[i]!.joinGame('EightMax')
    }
    await waitUntil(
      () => capServer.listRooms()[0]?.playerCount === 8,
      5_000,
      20,
      'all 8 players entered directory via EnterGame',
    )
    expect(capServer.listRooms()[0]!.playerCount).toBe(8)
    expect(capServer.listOnlinePlayers().length).toBe(8)

    // 9th player MUST be rejected with 409 GAME_FULL!
    await expect(flows[8]!.joinGame('EightMax')).rejects.toMatchObject({
      code: 'GAME_FULL',
      status: 409,
    })

    for (const f of flows) {
      await f.close()
    }
  }, 30_000)

  it('supports Phase 6 hooks: atomic kickAndAcquireAdminHold (zero unlock gap) and banAccountAndDisconnect', async () => {
    const flow = createTestRealmFlow(server.url)
    let chatClosed = false
    let gameClosed = false
    const trackedFlow = createTestRealmFlow(server.url, {
      onSocketClose: (u) => {
        if (u.endsWith('/ws/chat')) chatClosed = true
        if (u.endsWith('/ws/game')) gameClosed = true
      },
    })
    await trackedFlow.createAccount('adminTarget', 'pass123')
    await trackedFlow.login('adminTarget', 'pass123')
    await trackedFlow.enterRealm()
    await trackedFlow.createCharacter({ name: 'HoldAmazon', classId: 0 })
    await seedCharacterAttributes(server, 'HoldAmazon', { statpts: 4 })
    await trackedFlow.selectCharacter('HoldAmazon')
    await trackedFlow.createGame({ name: 'AdminRoom', difficulty: 0 })
    const adapter = await trackedFlow.joinGame('AdminRoom')

    // Modify character in-game, then kickAndAcquireAdminHold must save & transition lock in-place!
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await new Promise<void>((res) => setTimeout(res, 250))

    const holdToken = 'admin-hold-token-unique-1'
    const holdRes = await server.kickAndAcquireAdminHold('HoldAmazon', holdToken, 'Rollback save')
    expect(holdRes.acquired).toBe(true)
    expect(holdRes.kicked).toBe(true)
    expect(holdRes.lock.state).toBe('admin_maintenance')
    expect(holdRes.lock.lockToken).toBe(holdToken)

    // Verify lock is in admin_maintenance and cannot be joined by the player while held!
    const liveLock = await server.storage.locks.getCharLock('HoldAmazon')
    expect(liveLock).toMatchObject({ state: 'admin_maintenance', lockToken: holdToken })

    // Verify kick saved the modified stat!
    const savedOnKick = await server.storage.characters.get('HoldAmazon')
    const decodedOnKick = readD2sSave113c(savedOnKick!.d2sBytes, getDefault113cItemDataTables())
    expect(decodedOnKick.attributes.statpts).toBe(3)

    // Release admin hold -> player logs back in, opens BOTH /ws/chat and /ws/game, then ban!
    await server.storage.locks.releaseCharLock('HoldAmazon', holdToken)
    expect(await server.storage.locks.getCharLock('HoldAmazon')).toBeNull()

    chatClosed = false
    gameClosed = false
    await trackedFlow.login('adminTarget', 'pass123')
    await trackedFlow.enterRealm()
    await trackedFlow.selectCharacter('HoldAmazon')
    await trackedFlow.enterChat()
    await trackedFlow.joinGame('AdminRoom')

    const banRes = await server.banAccountAndDisconnect('adminTarget', 'Rule violation')
    expect(banRes.account.banned).toBe(true)
    expect(banRes.closedChatSockets).toBe(1)
    expect(banRes.kickedCharacters).toBe(1)

    await waitUntil(() => chatClosed && gameClosed)
    await waitUntil(async () => (await server.storage.locks.getCharLock('HoldAmazon')) === null)

    // Banned account cannot log back in!
    await expect(flow.login('adminTarget', 'pass123')).rejects.toMatchObject({
      code: 'ACCOUNT_BANNED',
      status: 403,
    })

    // Also verify forceCrashWorkerForTest is strictly blocked when allowTestFaultInjection is false.
    await expect(server.forceCrashWorkerForTest(0)).rejects.toThrow(/disabled/)

    const room = server.listRooms().find((r) => r.name === 'AdminRoom')
    if (room !== undefined) {
      await server.scheduler.endGame(room.gameId)
    }
    await flow.close()
    await trackedFlow.close()
  }, 25_000)
})
