/**
 * Full daemon integration, security, rate-limit, persistence, and concurrency tests for
 * Issue #2204: Self-Service Password Change (`POST /api/v1/auth/change-password`).
 */

import { createServer as createHttpServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  RealmApiError,
  decodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  uuidStringToBytes,
  type ChatEvent,
  type D2OnlineSessionLost,
  type RealmJoinGameTicket,
} from '../../src/netproto/index.ts'
import {
  AccountService,
  ChatChannelService,
  InMemoryAccountStore,
  SessionService,
  type AccountStore,
  type RealmAccountRecord,
  type RealmClock,
  type RealmPasswordHash,
  type RealmPasswordHasher,
  type RealmRandom,
  type RealmScryptPasswordHash,
} from '../../src/server-host/index.ts'
import {
  ChatWsServer,
  RealmLogger,
  startRealmServer,
  type RealmLogEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import { formatPvpgnPasshash1 } from '../../realm-server/storage/password-hasher.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  waitUntil,
  type RawWsProbe,
} from './daemon-test-helpers.ts'

async function postJson(
  url: string,
  body: unknown,
  headers?: Readonly<Record<string, string>>,
): Promise<{
  readonly status: number
  readonly headers: Headers
  readonly rawText: string
  readonly json: Record<string, unknown>
}> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(headers ?? {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const rawText = await res.text()
  const json = rawText.length > 0 ? (JSON.parse(rawText) as Record<string, unknown>) : {}
  return { status: res.status, headers: res.headers, rawText, json }
}

async function registerAndLoginTokens(
  baseUrl: string,
  username: string,
  password: string,
  sessionCount: number,
): Promise<readonly string[]> {
  const reg = await postJson(`${baseUrl}/api/v1/auth/register`, { username, password })
  expect(reg.status).toBe(201)
  const tokens: string[] = []
  for (let i = 0; i < sessionCount; i++) {
    const login = await postJson(`${baseUrl}/api/v1/auth/login`, { username, password })
    expect(login.status).toBe(200)
    tokens.push(String(login.json.sessionToken))
  }
  return tokens
}

async function openAuthedChatProbe(wsBaseUrl: string, token: string): Promise<RawWsProbe> {
  const probe = await openRawWsProbe(`${wsBaseUrl}/ws/chat`)
  probe.ws.send(JSON.stringify({ type: 'auth', token }))
  const first = await probe.waitForMessage(0)
  const parsed = JSON.parse(first.text ?? '{}') as Record<string, unknown>
  expect(parsed.type).toBe('auth_ok')
  return probe
}

function findChatErrorMessage(
  probe: RawWsProbe,
): { readonly type: string; readonly code?: string; readonly message?: string } | undefined {
  for (const m of probe.messages) {
    if (m.isBinary || m.text === undefined) continue
    try {
      const parsed = JSON.parse(m.text) as { readonly type?: string; readonly code?: string; readonly message?: string }
      if (parsed.type === 'error') {
        return {
          type: parsed.type,
          ...(parsed.code !== undefined ? { code: parsed.code } : {}),
          ...(parsed.message !== undefined ? { message: parsed.message } : {}),
        }
      }
    } catch {
      // ignore non-JSON
    }
  }
  return undefined
}

describe('Issue #2204: POST /api/v1/auth/change-password Daemon Integration, Security & Concurrency', () => {
  const extraDirs: string[] = []
  const extraServers: RealmServerHandle[] = []
  let mainDir = ''
  let server!: RealmServerHandle
  const capturedLogs: RealmLogEntry[] = []
  const capturedLogLines: string[] = []
  const trackedSecrets = new Set<string>()

  beforeAll(async () => {
    mainDir = makeTempRealmDir('d2realm-changepw-main-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      chatAuthTimeoutMs: 500,
      gameHelloTimeoutMs: 500,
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
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          changePassword: { maxRequests: 200, windowMs: 60_000, burst: 200 },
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

  it('1. Happy path (keepCurrentSession omitted / true): keeps current session & /ws/chat, revokes other sessions & closes their /ws/chat with 4001 UNAUTHENTICATED', async () => {
    const oldPw = 'HappyOldSecret1!'
    const newPw = 'HappyNewSecret2!'
    const thirdPw = 'HappyThirdSecret3!'
    trackedSecrets.add(oldPw)
    trackedSecrets.add(newPw)
    trackedSecrets.add(thirdPw)

    const [tokenA, tokenB, tokenC] = await registerAndLoginTokens(server.url, 'pwHappy', oldPw, 3)
    trackedSecrets.add(tokenA!)
    trackedSecrets.add(tokenB!)
    trackedSecrets.add(tokenC!)

    const [watcherToken] = await registerAndLoginTokens(server.url, 'pwWatcher', 'WatchPass1!', 1)
    const watcherChat = await openAuthedChatProbe(server.wsBaseUrl, watcherToken!)
    const chatA = await openAuthedChatProbe(server.wsBaseUrl, tokenA!)
    const chatB = await openAuthedChatProbe(server.wsBaseUrl, tokenB!)

    // Wait until watcher sees pwHappy in channel
    await waitUntil(() =>
      watcherChat.messages.some((m) => m.text !== undefined && m.text.includes('pwHappy')),
    )
    const watcherCountBefore = watcherChat.messages.length

    // Change password on Session A with keepCurrentSession omitted (defaults to true)
    const res = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: oldPw, newPassword: newPw },
      { Authorization: `Bearer ${tokenA}` },
    )
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.revokedSessions).toBe(2)
    expect(res.json.closedChatSockets).toBe(1)
    expect(res.json.currentSessionRevoked).toBe(false)
    expect(res.json.upgradedFromLegacyHash).toBeUndefined()
    const acct = res.json.account as Record<string, unknown>
    expect(acct.username).toBe('pwHappy')
    expect(acct.passwordHash).toBeUndefined()

    // Session B /ws/chat MUST receive UNAUTHENTICATED error (never ACCOUNT_BANNED) and close 4001
    const closeB = await chatB.closed
    expect(closeB.code).toBe(4001)
    const errB = findChatErrorMessage(chatB)
    expect(errB).toBeDefined()
    expect(errB!.code).toBe('UNAUTHENTICATED')
    expect(errB!.code).not.toBe('ACCOUNT_BANNED')

    // Session B & C HTTP tokens are immediately rejected with 401
    for (const deadTok of [tokenB!, tokenC!]) {
      const meDead = await fetch(`${server.url}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${deadTok}` },
      })
      expect(meDead.status).toBe(401)
    }

    // Session A HTTP token AND /ws/chat remain alive (no spurious channel leave emitted to watcher)
    const meAlive = await fetch(`${server.url}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    })
    expect(meAlive.status).toBe(200)
    const aCountBefore = chatA.messages.length
    chatA.ws.send(JSON.stringify({ type: 'command', text: '/whoami' }))
    await waitUntil(() =>
      chatA.messages
        .slice(aCountBefore)
        .some((m) => m.text !== undefined && m.text.includes('pwHappy')),
    )
    const watcherDelta = watcherChat.messages.slice(watcherCountBefore)
    expect(watcherDelta.some((m) => m.text !== undefined && m.text.includes('"leave"'))).toBe(false)

    // Old password & wrong-case new password rejected; exact-case new password accepted
    expect(
      (await postJson(`${server.url}/api/v1/auth/login`, { username: 'pwHappy', password: oldPw }))
        .status,
    ).toBe(401)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: 'pwHappy',
          password: newPw.toLowerCase(),
        })
      ).status,
    ).toBe(401)

    // Verify explicit keepCurrentSession: true via real createRealmOnlineFlow
    const flow = createTestRealmFlow(server.url)
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))
    await flow.login('pwHappy', newPw)
    await flow.enterRealm()
    const flowRes = await flow.changePassword(newPw, thirdPw, { keepCurrentSession: true })
    expect(flowRes.currentSessionRevoked).toBe(false)
    expect(flowRes.revokedSessions).toBe(1) // tokenA
    expect(flowRes.closedChatSockets).toBe(1) // chatA
    expect(flow.state).toBe('realm_ready')
    expect(flow.sessionLost).toBeNull()
    expect(lostEvents).toHaveLength(0)
    expect((await chatA.closed).code).toBe(4001)

    watcherChat.ws.close()
    await watcherChat.closed
    await flow.close()
  })

  it('2. Revoke-all path (keepCurrentSession: false): revokes all tokens, closes all /ws/chat (4001), cancels pending game join ticket & lock, and resolves cleanly on active RealmOnlineFlow with 0 sessionLost', async () => {
    const oldPw = 'RevokeAllOld1!'
    const newPw = 'RevokeAllNew2!'
    const flowNewPw = 'RevokeAllFlow3!'
    trackedSecrets.add(oldPw)
    trackedSecrets.add(newPw)
    trackedSecrets.add(flowNewPw)

    const [tokenA, tokenB] = await registerAndLoginTokens(server.url, 'pwRevAll', oldPw, 2)
    trackedSecrets.add(tokenA!)
    trackedSecrets.add(tokenB!)

    const chatA = await openAuthedChatProbe(server.wsBaseUrl, tokenA!)
    const chatB = await openAuthedChatProbe(server.wsBaseUrl, tokenB!)

    // Create character + game and mint an unconsumed pending game join ticket (acquiring pending lock)
    const authA = { Authorization: `Bearer ${tokenA}` }
    const createChar = await postJson(
      `${server.url}/api/v1/characters`,
      { name: 'PendingSorc', classId: 1 },
      authA,
    )
    expect(createChar.status).toBe(201)
    const createGame = await postJson(
      `${server.url}/api/v1/games`,
      { name: 'RevokeRoom', charName: 'PendingSorc' },
      authA,
    )
    expect(createGame.status).toBe(201)
    const joinRes = await postJson(
      `${server.url}/api/v1/games/RevokeRoom/join`,
      { charName: 'PendingSorc' },
      authA,
    )
    expect(joinRes.status).toBe(200)
    const ticket = joinRes.json as unknown as RealmJoinGameTicket
    expect((await server.storage.locks.getCharLock('PendingSorc'))?.state).toBe('pending')

    // Change password with keepCurrentSession: false
    const res = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: oldPw, newPassword: newPw, keepCurrentSession: false },
      authA,
    )
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.currentSessionRevoked).toBe(true)
    expect(res.json.revokedSessions).toBe(2)
    expect(res.json.closedChatSockets).toBe(2)

    // Both /ws/chat sockets receive UNAUTHENTICATED + close 4001
    const [closeA, closeB] = await Promise.all([chatA.closed, chatB.closed])
    expect(closeA.code).toBe(4001)
    expect(closeB.code).toBe(4001)
    expect(findChatErrorMessage(chatA)?.code).toBe('UNAUTHENTICATED')
    expect(findChatErrorMessage(chatB)?.code).toBe('UNAUTHENTICATED')

    // Both HTTP tokens are dead
    for (const deadTok of [tokenA!, tokenB!]) {
      const me = await fetch(`${server.url}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${deadTok}` },
      })
      expect(me.status).toBe(401)
    }

    // Pending character lock is released and cancelled ticket is rejected on /ws/game HELLO
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('PendingSorc')) === null,
      3_000,
      20,
      'PendingSorc lock released after keepCurrentSession: false',
    )
    const gameProbe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    const sidBytes = uuidStringToBytes(ticket.gameSessionId)
    gameProbe.ws.send(
      encodeRealmGameHelloC2s(sidBytes, {
        sessionToken: tokenA!,
        gameSessionId: ticket.gameSessionId,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        charName: 'PendingSorc',
        version: 0x0d,
      }),
    )
    const helloReply = decodeRealmGameFrame((await gameProbe.waitForMessage(0)).bytes!)
    const helloJson = JSON.parse(Buffer.from(helloReply.payload).toString('utf8')) as {
      readonly ok: boolean
      readonly code: string
    }
    expect(helloJson.ok).toBe(false)
    expect(['UNAUTHENTICATED', 'INVALID_GAME_TICKET']).toContain(helloJson.code)
    await gameProbe.closed

    const createdRoom = server.listRooms().find((r) => r.name === 'RevokeRoom')
    if (createdRoom !== undefined) {
      await server.scheduler.endGame(createdRoom.gameId)
    }

    // Real createRealmOnlineFlow with active flow.enterChat() BEFORE changePassword(..., { keepCurrentSession: false })
    const closeEvents: Array<{ readonly url: string; readonly code: number }> = []
    const flow = createTestRealmFlow(server.url, {
      onSocketClose: (url, code) => closeEvents.push({ url, code }),
    })
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))

    await flow.login('pwRevAll', newPw)
    await flow.enterRealm()
    await flow.enterChat()

    const flowRes = await flow.changePassword(newPw, flowNewPw, { keepCurrentSession: false })
    expect(flowRes.currentSessionRevoked).toBe(true)
    expect(flowRes.revokedSessions).toBe(1)
    expect(flowRes.closedChatSockets).toBe(1)
    expect(flow.state).toBe('closed')
    expect(flow.account).toBeNull()
    expect(flow.sessionLost).toBeNull()
    expect(lostEvents).toHaveLength(0)

    // Allow close frame to arrive if not already observed; ensure 0 sessionLost even after settle
    await waitUntil(() => closeEvents.some((c) => c.url.endsWith('/ws/chat')))
    await new Promise<void>((res) => setTimeout(res, 50))
    expect(lostEvents).toHaveLength(0)
    expect(flow.sessionLost).toBeNull()
  })

  it('3. Wrong currentPassword returns opaque 401 INVALID_CREDENTIALS (zero hash/scheme leak) and keeps live session & /ws/chat alive', async () => {
    const realPw = 'RealLivePass1!'
    const wrongPw = 'DefinitelyWrong9!'
    trackedSecrets.add(realPw)
    trackedSecrets.add(wrongPw)

    const [rawToken] = await registerAndLoginTokens(server.url, 'pwWrong', realPw, 1)
    trackedSecrets.add(rawToken!)
    const storedBefore = (await server.storage.accounts.getByUsername('pwWrong'))!
    const storedHashHex =
      storedBefore.passwordHash.scheme === 'scrypt-v1'
        ? storedBefore.passwordHash.hashHex
        : storedBefore.passwordHash.hex
    const storedSaltHex =
      storedBefore.passwordHash.scheme === 'scrypt-v1' ? storedBefore.passwordHash.saltHex : ''
    trackedSecrets.add(storedHashHex)
    if (storedSaltHex.length > 0) trackedSecrets.add(storedSaltHex)

    // Raw HTTP checks for wrong password, wrong-case, empty, oversized, and NUL byte
    for (const badCurr of [wrongPw, realPw.toLowerCase(), '', 'x'.repeat(129), 'Real\0LivePass1!']) {
      const res = await postJson(
        `${server.url}/api/v1/auth/change-password`,
        { currentPassword: badCurr, newPassword: 'CandidateNew2!' },
        { Authorization: `Bearer ${rawToken}` },
      )
      expect(res.status).toBe(401)
      expect(res.json).toEqual({
        ok: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid current password',
      })
      expect(res.rawText).not.toMatch(/scrypt|xsha1|salt|hashHex|caseInsensitiveLegacy/i)
      expect(res.rawText).not.toContain(storedHashHex)
      if (storedSaltHex.length > 0) expect(res.rawText).not.toContain(storedSaltHex)
      expect(res.rawText).not.toContain(realPw)
      if (badCurr.length > 0) expect(res.rawText).not.toContain(badCurr)
    }

    // Client flow with active /ws/chat: wrong password MUST NOT trigger sessionLost or drop chat!
    const flow = createTestRealmFlow(server.url)
    const lostEvents: D2OnlineSessionLost[] = []
    const chatEvents: ChatEvent[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))
    flow.onChatEvent((ev) => chatEvents.push(ev))

    await flow.login('pwWrong', realPw)
    await flow.enterRealm()
    await flow.enterChat()

    await expect(flow.changePassword(wrongPw, 'CandidateNew2!')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RealmApiError &&
        err.code === 'INVALID_CREDENTIALS' &&
        err.status === 401,
    )
    expect(lostEvents).toHaveLength(0)
    expect(flow.sessionLost).toBeNull()
    expect(flow.state).toBe('realm_ready')

    // Session & /ws/chat still fully functional
    const me = await fetch(`${server.url}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${rawToken}` },
    })
    expect(me.status).toBe(200)
    await flow.sendChat('/whoami')
    await waitUntil(() => chatEvents.some((e) => e.kind === 'info' && e.text.includes('pwWrong')))
    await flow.close()
  })

  it('4. Legacy xsha1-v1 account seeded on disk upgrades directly to case-sensitive scrypt-v1 on password change', async () => {
    const legacyOldPw = 'legacypw'
    const legacyMixedPw = 'LegacyPW'
    const modernNewPw = 'ModernStrict99!'
    trackedSecrets.add(legacyOldPw)
    trackedSecrets.add(legacyMixedPw)
    trackedSecrets.add(modernNewPw)

    const xshaHex = formatPvpgnPasshash1(legacyOldPw)
    trackedSecrets.add(xshaHex)
    await server.storage.accounts.create({
      username: '[clan]OldHero',
      passwordHash: { scheme: 'xsha1-v1', hex: xshaHex },
      banned: false,
      createdAt: Date.now() - 10_000,
    })

    const sessA = await server.services.sessions.createSession('[clan]OldHero')
    const sessB = await server.services.sessions.createSession('[clan]OldHero')
    trackedSecrets.add(sessA.token)
    trackedSecrets.add(sessB.token)

    const chatB = await openAuthedChatProbe(server.wsBaseUrl, sessB.token)

    const res = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: legacyMixedPw, newPassword: modernNewPw },
      { Authorization: `Bearer ${sessA.token}` },
    )
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.upgradedFromLegacyHash).toBe(true)
    expect(res.json.revokedSessions).toBe(1)
    expect(res.json.closedChatSockets).toBe(1)
    expect(res.json.currentSessionRevoked).toBe(false)

    // Disk record is upgraded directly to case-sensitive scrypt-v1 with passwordUpgradedAt set
    const diskRec = (await server.storage.accounts.getByUsername('[clan]OldHero'))!
    expect(diskRec.passwordHash.scheme).toBe('scrypt-v1')
    expect(diskRec.passwordUpgradedAt).toBeTypeOf('number')
    expect(diskRec.passwordUpgradedAt!).toBeGreaterThan(0)
    if (diskRec.passwordHash.scheme === 'scrypt-v1') {
      expect(diskRec.passwordHash.caseInsensitiveLegacy).toBe(false)
      trackedSecrets.add(diskRec.passwordHash.saltHex)
      trackedSecrets.add(diskRec.passwordHash.hashHex)
    }

    // Old session B invalidated & /ws/chat closed with 4001; session A still valid
    expect((await chatB.closed).code).toBe(4001)
    expect(
      (
        await fetch(`${server.url}/api/v1/auth/me`, {
          headers: { Authorization: `Bearer ${sessB.token}` },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${server.url}/api/v1/auth/me`, {
          headers: { Authorization: `Bearer ${sessA.token}` },
        })
      ).status,
    ).toBe(200)

    // Old password & case-variant of new password fail; exact-case new password succeeds
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: '[clan]OldHero',
          password: legacyOldPw,
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: '[clan]OldHero',
          password: modernNewPw.toLowerCase(),
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: '[clan]OldHero',
          password: modernNewPw,
        })
      ).status,
    ).toBe(200)
  })

  it('5. Enforces auth (missing/invalid/expired token), banned account (403), validation (400), and oversized body (413)', async () => {
    const pw = 'EdgeValidPass1!'
    const [token] = await registerAndLoginTokens(server.url, 'pwEdge', pw, 1)
    const auth = { Authorization: `Bearer ${token}` }

    // 5a. Missing / malformed / unknown bearer token -> 401 UNAUTHENTICATED
    for (const badHeaders of [
      {},
      { Authorization: 'Basic abc123' },
      { Authorization: 'Bearer nonexistent-token-value' },
    ]) {
      const res = await postJson(
        `${server.url}/api/v1/auth/change-password`,
        { currentPassword: pw, newPassword: 'ValidNewPass2!' },
        badHeaders,
      )
      expect(res.status).toBe(401)
      expect(res.json.code).toBe('UNAUTHENTICATED')
    }

    // 5b. Malformed JSON, non-object JSON, missing/non-string passwords, non-boolean keepCurrentSession -> 400 BAD_REQUEST
    for (const badPayload of [
      '{not valid json',
      '[]',
      'null',
      {},
      { currentPassword: pw },
      { newPassword: 'ValidNewPass2!' },
      { currentPassword: 123, newPassword: 'ValidNewPass2!' },
      { currentPassword: pw, newPassword: 456 },
      { currentPassword: pw, newPassword: 'ValidNewPass2!', keepCurrentSession: 'false' },
      { currentPassword: pw, newPassword: 'ValidNewPass2!', keepCurrentSession: 0 },
    ]) {
      const res = await postJson(`${server.url}/api/v1/auth/change-password`, badPayload, auth)
      expect(res.status).toBe(400)
      expect(res.json.code).toBe('BAD_REQUEST')
    }

    // 5c. Invalid newPassword (<3, >128, NUL, identical to currentPassword) -> 400 INVALID_PASSWORD
    for (const badNew of ['ab', 'z'.repeat(129), 'Bad\0Pass2', pw]) {
      const res = await postJson(
        `${server.url}/api/v1/auth/change-password`,
        { currentPassword: pw, newPassword: badNew },
        auth,
      )
      expect(res.status).toBe(400)
      expect(res.json.code).toBe('INVALID_PASSWORD')
    }

    // 5d. Oversized body (> 4096 bytes) -> 413 PAYLOAD_TOO_LARGE
    const huge = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: pw, newPassword: 'a'.repeat(5_000) },
      auth,
    )
    expect(huge.status).toBe(413)
    expect(huge.json.code).toBe('PAYLOAD_TOO_LARGE')

    // 5e. Banned account -> 403 ACCOUNT_BANNED
    // Seed a live session manually for a banned account so requireAuth hits the ban check (not revoked-token 401)
    await server.services.accounts.banAccount('pwEdge', 'tos violation')
    const bannedSession = await server.services.sessions.createSession('pwEdge')
    const banRes = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: pw, newPassword: 'BlockedNew2!' },
      { Authorization: `Bearer ${bannedSession.token}` },
    )
    expect(banRes.status).toBe(403)
    expect(banRes.json.code).toBe('ACCOUNT_BANNED')

    // 5f. Expired bearer token -> 401 SESSION_EXPIRED (dedicated minimum-TTL server)
    const expDir = makeTempRealmDir('d2realm-changepw-exp-')
    extraDirs.push(expDir)
    const expServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: expDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      sessionTtlMs: 1_000,
      scryptParams: FAST_SCRYPT_PARAMS,
    })
    extraServers.push(expServer)

    const [expToken] = await registerAndLoginTokens(expServer.url, 'pwExp', 'ExpPass1!', 1)
    await new Promise<void>((res) => setTimeout(res, 1_100))
    const expRes = await postJson(
      `${expServer.url}/api/v1/auth/change-password`,
      { currentPassword: 'ExpPass1!', newPassword: 'ExpPass2!' },
      { Authorization: `Bearer ${expToken}` },
    )
    expect(expRes.status).toBe(401)
    expect(expRes.json.code).toBe('SESSION_EXPIRED')
  })

  it('6. Persistent session store (persistSessions: true) persists selective revocation to disk cleanly', async () => {
    const persistDir = makeTempRealmDir('d2realm-changepw-persist-')
    extraDirs.push(persistDir)
    const persistServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: persistDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      persistSessions: true,
      scryptParams: FAST_SCRYPT_PARAMS,
    })
    extraServers.push(persistServer)

    const [tokenA, tokenB] = await registerAndLoginTokens(
      persistServer.url,
      'pwPersist',
      'PersistOld1!',
      2,
    )
    const res = await postJson(
      `${persistServer.url}/api/v1/auth/change-password`,
      { currentPassword: 'PersistOld1!', newPassword: 'PersistNew2!', keepCurrentSession: true },
      { Authorization: `Bearer ${tokenA}` },
    )
    expect(res.status).toBe(200)
    expect(res.json.revokedSessions).toBe(1)

    expect(persistServer.storage.sessions).toBeDefined()
    expect(await persistServer.storage.sessions!.get(tokenA!)).not.toBeNull()
    expect(await persistServer.storage.sessions!.get(tokenB!)).toBeNull()

    // Re-open FileRealmStorage directly from disk to confirm selective revocation persisted durably
    const reopened = new FileRealmStorage({ dataDir: persistDir })
    expect(await reopened.sessions.get(tokenA!)).not.toBeNull()
    expect(await reopened.sessions.get(tokenB!)).toBeNull()
  })

  it('7. Enforces pre-auth per-IP rate limiting (ignoring spoofed XFF when trustProxy=false) and post-auth per-account rate limiting across distinct IPs when trustProxy=true', async () => {
    // 7a. Pre-auth per-IP bucket (trustProxy: false ignores spoofed X-Forwarded-For)
    const rlIpDir = makeTempRealmDir('d2realm-changepw-rl-ip-')
    extraDirs.push(rlIpDir)
    const rlIpServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: rlIpDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      trustProxy: false,
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        rateLimit: {
          changePassword: { maxRequests: 2, windowMs: 60_000, burst: 2 },
        },
      },
    })
    extraServers.push(rlIpServer)

    for (let i = 0; i < 2; i++) {
      const r = await postJson(
        `${rlIpServer.url}/api/v1/auth/change-password`,
        { currentPassword: 'a', newPassword: 'bbb' },
        { 'X-Forwarded-For': `198.51.100.${i + 1}` },
      )
      expect(r.status).toBe(401)
    }
    const ipThrottled = await postJson(
      `${rlIpServer.url}/api/v1/auth/change-password`,
      { currentPassword: 'a', newPassword: 'bbb' },
      { 'X-Forwarded-For': '198.51.100.99' },
    )
    expect(ipThrottled.status).toBe(429)
    expect(ipThrottled.json.code).toBe('RATE_LIMITED')
    expect(Number(ipThrottled.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(Number(ipThrottled.json.retryAfterMs)).toBeGreaterThan(0)

    // 7b. Post-auth per-account bucket (trustProxy: true rotates client IPs per request)
    const rlAcctDir = makeTempRealmDir('d2realm-changepw-rl-acct-')
    extraDirs.push(rlAcctDir)
    const rlAcctServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: rlAcctDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      trustProxy: true,
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        rateLimit: {
          register: { maxRequests: 50, windowMs: 60_000, burst: 50 },
          login: { maxRequests: 50, windowMs: 60_000, burst: 50 },
          changePassword: { maxRequests: 2, windowMs: 60_000, burst: 2 },
        },
      },
    })
    extraServers.push(rlAcctServer)

    const [tokA] = await registerAndLoginTokens(rlAcctServer.url, 'rlAcctA', 'StartPassA1!', 1)
    const [tokB] = await registerAndLoginTokens(rlAcctServer.url, 'rlAcctB', 'StartPassB1!', 1)

    // Account A attempts from two distinct proxy IPs -> both hit handler (401 wrong currentPassword)
    for (let i = 0; i < 2; i++) {
      const r = await postJson(
        `${rlAcctServer.url}/api/v1/auth/change-password`,
        { currentPassword: 'WrongGuess!', newPassword: 'TargetPass2!' },
        {
          Authorization: `Bearer ${tokA}`,
          'X-Forwarded-For': `203.0.113.${i + 1}`,
        },
      )
      expect(r.status).toBe(401)
      expect(r.json.code).toBe('INVALID_CREDENTIALS')
    }

    // Account A 3rd attempt from a 3rd fresh IP is throttled by post-auth per-account bucket -> 429
    const acctThrottled = await postJson(
      `${rlAcctServer.url}/api/v1/auth/change-password`,
      { currentPassword: 'StartPassA1!', newPassword: 'TargetPass2!' },
      {
        Authorization: `Bearer ${tokA}`,
        'X-Forwarded-For': '203.0.113.50',
      },
    )
    expect(acctThrottled.status).toBe(429)
    expect(acctThrottled.json.code).toBe('RATE_LIMITED')
    expect(Number(acctThrottled.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(Number(acctThrottled.json.retryAfterMs)).toBeGreaterThan(0)

    // Account B from another fresh IP is unaffected and succeeds -> 200
    const acctBOk = await postJson(
      `${rlAcctServer.url}/api/v1/auth/change-password`,
      { currentPassword: 'StartPassB1!', newPassword: 'TargetPassB2!' },
      {
        Authorization: `Bearer ${tokB}`,
        'X-Forwarded-For': '203.0.113.60',
      },
    )
    expect(acctBOk.status).toBe(200)
    expect(acctBOk.json.ok).toBe(true)
  })

  it('8. Concurrency races: parallel HTTP change-password calls serialize cleanly AND ChatWsServer.completeAuth closes mid-auth revoked sockets with 4001', async () => {
    // 8a. Parallel HTTP POST /api/v1/auth/change-password from two sessions via Promise.all
    const initPw = 'RaceInitPass1!'
    const pwA = 'RaceWinnerA2!'
    const pwB = 'RaceWinnerB3!'
    const [tokenA, tokenB] = await registerAndLoginTokens(server.url, 'pwRaceHttp', initPw, 2)

    const [resA, resB] = await Promise.all([
      postJson(
        `${server.url}/api/v1/auth/change-password`,
        { currentPassword: initPw, newPassword: pwA },
        { Authorization: `Bearer ${tokenA}` },
      ),
      postJson(
        `${server.url}/api/v1/auth/change-password`,
        { currentPassword: initPw, newPassword: pwB },
        { Authorization: `Bearer ${tokenB}` },
      ),
    ])

    const statuses = [resA.status, resB.status].sort((x, y) => x - y)
    expect(statuses).toEqual([200, 401])
    const loser = resA.status === 401 ? resA : resB
    expect(['UNAUTHENTICATED', 'INVALID_CREDENTIALS']).toContain(loser.json.code)

    const winnerPw = resA.status === 200 ? pwA : pwB
    const loserPw = resA.status === 200 ? pwB : pwA
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: 'pwRaceHttp',
          password: winnerPw,
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: 'pwRaceHttp',
          password: loserPw,
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: 'pwRaceHttp',
          password: initPw,
        })
      ).status,
    ).toBe(401)

    // 8b. ChatWsServer.completeAuth mid-auth disconnect race (disconnectGeneration recheck loop)
    const baseStore = new InMemoryAccountStore()
    let pauseAccountLookup = false
    let releaseLookup!: () => void
    const lookupGate = new Promise<void>((res) => {
      releaseLookup = res
    })
    let onLookupPaused!: () => void
    const lookupPaused = new Promise<void>((res) => {
      onLookupPaused = res
    })
    const gatedAccountStore: AccountStore = {
      withAccountLock: (u, fn) => baseStore.withAccountLock(u, fn),
      async getByUsername(username: string): Promise<RealmAccountRecord | null> {
        const rec = await baseStore.getByUsername(username)
        if (pauseAccountLookup) {
          pauseAccountLookup = false
          onLookupPaused()
          await lookupGate
        }
        return rec
      },
      create: (r) => baseStore.create(r),
      update: (r) => baseStore.update(r),
      list: (o, l) => baseStore.list(o, l),
      search: (q, l) => baseStore.search(q, l),
    }

    const clock: RealmClock = { nowMs: () => Date.now() }
    let randState = 12345
    const random: RealmRandom = {
      randomBytes(len: number): Uint8Array {
        const out = new Uint8Array(len)
        for (let i = 0; i < len; i++) {
          randState = (randState * 1664525 + 1013904223) >>> 0
          out[i] = (randState >>> 24) & 0xff
        }
        return out
      },
    }
    const stubHasher: RealmPasswordHasher = {
      async hashModern(pw: string): Promise<RealmScryptPasswordHash> {
        return {
          scheme: 'scrypt-v1',
          saltHex: '00'.repeat(16),
          hashHex: pw,
          params: FAST_SCRYPT_PARAMS,
          caseInsensitiveLegacy: false,
        }
      },
      async verifyPassword(pw: string, stored: RealmPasswordHash) {
        return {
          ok: stored.scheme === 'scrypt-v1' && stored.hashHex === pw,
          needsUpgrade: false,
        }
      },
    }

    const raceSessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
    const raceAccounts = new AccountService({
      accounts: gatedAccountStore,
      hasher: stubHasher,
      clock,
      sessions: raceSessions,
    })
    await raceAccounts.register({ username: 'MidAuthUser', password: 'Password1!' })
    const keepSess = await raceSessions.createSession('MidAuthUser')
    const doomedSess = await raceSessions.createSession('MidAuthUser')

    const raceChatWs = new ChatWsServer({
      chat: new ChatChannelService(),
      sessions: raceSessions,
      accounts: raceAccounts,
      logger: new RealmLogger({ level: 'silent' }),
      defaultChannel: 'Diablo II',
      authTimeoutMs: 5_000,
      maxFrameBytes: 8_192,
      maxOutboundBufferBytes: 1024 * 1024,
    })

    const httpSrv = createHttpServer()
    httpSrv.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/ws/chat', 'http://127.0.0.1')
      raceChatWs.handleUpgrade(req, socket, head, url, '127.0.0.1')
    })
    await new Promise<void>((res) => httpSrv.listen(0, '127.0.0.1', () => res()))
    const addr = httpSrv.address() as AddressInfo

    try {
      // Connect keepSess cleanly first
      const keepProbe = await openAuthedChatProbe(`ws://127.0.0.1:${addr.port}`, keepSess.token)

      // Now arm the pause inside AccountService.getAccount (after verifySession succeeded!)
      pauseAccountLookup = true
      const doomedProbe = await openRawWsProbe(`ws://127.0.0.1:${addr.port}/ws/chat`)
      doomedProbe.ws.send(JSON.stringify({ type: 'auth', token: doomedSess.token }))
      await lookupPaused

      // While doomedProbe is mid-auth, revoke doomedSess and invoke disconnectAccountExceptToken!
      await raceSessions.revokeOtherSessionsForAccount('MidAuthUser', keepSess.token)
      raceChatWs.disconnectAccountExceptToken(
        'MidAuthUser',
        keepSess.token,
        'Password changed',
        4001,
        'UNAUTHENTICATED',
      )

      // Release completeAuth -> doomedProbe MUST be rejected with 4001 UNAUTHENTICATED and never receive auth_ok!
      releaseLookup()
      const doomedClose = await doomedProbe.closed
      expect(doomedClose.code).toBe(4001)
      expect(findChatErrorMessage(doomedProbe)?.code).toBe('UNAUTHENTICATED')
      expect(
        doomedProbe.messages.some((m) => m.text !== undefined && m.text.includes('"auth_ok"')),
      ).toBe(false)

      // keepProbe stays open and connected!
      expect(keepProbe.ws.readyState).toBe(1)
      expect(raceChatWs.connectionCount).toBe(1)
      expect(raceChatWs.onlineUserCount).toBe(1)
      keepProbe.ws.close()
      await keepProbe.closed
    } finally {
      await raceChatWs.closeAll()
      await new Promise<void>((res) => httpSrv.close(() => res()))
    }
  })

  it('8b. ChatWsServer.completeAuth: >= 8 unrelated disconnectToken/disconnectAccount calls do NOT starve auth with 1011, while same-account/same-token mid-auth revocation closes with 4001 UNAUTHENTICATED', async () => {
    const baseStore = new InMemoryAccountStore()
    let survivorLookupCount = 0
    let survivorRelease!: () => void
    const survivorGate = new Promise<void>((res) => {
      survivorRelease = res
    })
    let onSurvivorPaused!: () => void
    const survivorPaused = new Promise<void>((res) => {
      onSurvivorPaused = res
    })

    let targetPauseArmed = false
    let targetRelease!: () => void
    let targetGate: Promise<void> = Promise.resolve()
    let onTargetPaused!: () => void

    let raceChatWs!: ChatWsServer

    const gatedAccountStore: AccountStore = {
      withAccountLock: (u, fn) => baseStore.withAccountLock(u, fn),
      async getByUsername(username: string): Promise<RealmAccountRecord | null> {
        const rec = await baseStore.getByUsername(username)
        const lower = username.toLowerCase()
        if (lower === 'midauthsurvivor') {
          survivorLookupCount++
          if (survivorLookupCount === 1) {
            onSurvivorPaused()
            await survivorGate
          } else if (survivorLookupCount <= 12) {
            // If an implementation uses a global disconnect counter, fire unrelated churn on every retry
            // so starvation (>= 8 retries -> 1011) is deterministically caught.
            await Promise.resolve()
            raceChatWs.disconnectToken(`unrelated-retry-tok-${survivorLookupCount}`)
            raceChatWs.disconnectAccount(`UnrelatedRetryAcct${survivorLookupCount}`)
          }
        } else if (lower === 'midauthtarget' && targetPauseArmed) {
          targetPauseArmed = false
          onTargetPaused()
          await targetGate
        }
        return rec
      },
      create: (r) => baseStore.create(r),
      update: (r) => baseStore.update(r),
      list: (o, l) => baseStore.list(o, l),
      search: (q, l) => baseStore.search(q, l),
    }

    const clock: RealmClock = { nowMs: () => Date.now() }
    let randState = 54321
    const random: RealmRandom = {
      randomBytes(len: number): Uint8Array {
        const out = new Uint8Array(len)
        for (let i = 0; i < len; i++) {
          randState = (randState * 1664525 + 1013904223) >>> 0
          out[i] = (randState >>> 24) & 0xff
        }
        return out
      },
    }
    const stubHasher: RealmPasswordHasher = {
      async hashModern(pw: string): Promise<RealmScryptPasswordHash> {
        return {
          scheme: 'scrypt-v1',
          saltHex: '11'.repeat(16),
          hashHex: pw,
          params: FAST_SCRYPT_PARAMS,
          caseInsensitiveLegacy: false,
        }
      },
      async verifyPassword(pw: string, stored: RealmPasswordHash) {
        return {
          ok: stored.scheme === 'scrypt-v1' && stored.hashHex === pw,
          needsUpgrade: false,
        }
      },
    }

    const raceSessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
    const raceAccounts = new AccountService({
      accounts: gatedAccountStore,
      hasher: stubHasher,
      clock,
      sessions: raceSessions,
    })
    await raceAccounts.register({ username: 'MidAuthSurvivor', password: 'Password1!' })
    await raceAccounts.register({ username: 'MidAuthTarget', password: 'Password1!' })
    const survivorSess = await raceSessions.createSession('MidAuthSurvivor')
    const targetKeepSess = await raceSessions.createSession('MidAuthTarget')
    const targetRevokedSess = await raceSessions.createSession('MidAuthTarget')

    raceChatWs = new ChatWsServer({
      chat: new ChatChannelService(),
      sessions: raceSessions,
      accounts: raceAccounts,
      logger: new RealmLogger({ level: 'silent' }),
      defaultChannel: 'Diablo II',
      authTimeoutMs: 5_000,
      maxFrameBytes: 8_192,
      maxOutboundBufferBytes: 1024 * 1024,
    })

    const httpSrv = createHttpServer()
    httpSrv.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/ws/chat', 'http://127.0.0.1')
      raceChatWs.handleUpgrade(req, socket, head, url, '127.0.0.1')
    })
    await new Promise<void>((res) => httpSrv.listen(0, '127.0.0.1', () => res()))
    const addr = httpSrv.address() as AddressInfo

    try {
      // 1. MidAuthSurvivor enters completeAuth and pauses while >= 10 unrelated disconnectToken /
      //    disconnectAccount / disconnectAccountExceptToken calls occur for other accounts/tokens.
      const survivorProbe = await openRawWsProbe(`ws://127.0.0.1:${addr.port}/ws/chat`)
      survivorProbe.ws.send(JSON.stringify({ type: 'auth', token: survivorSess.token }))
      await survivorPaused

      for (let i = 0; i < 10; i++) {
        raceChatWs.disconnectToken(`unrelated-token-${i}`)
        raceChatWs.disconnectAccount(`UnrelatedAcct${i}`)
        raceChatWs.disconnectAccountExceptToken(`UnrelatedAcct${i}`, undefined, 'Password changed', 4001, 'UNAUTHENTICATED')
      }
      survivorRelease()

      // Must authenticate cleanly with auth_ok (never starved / closed with 1011!)
      const firstSurvivorMsg = await survivorProbe.waitForMessage(0)
      const firstSurvivorJson = JSON.parse(firstSurvivorMsg.text ?? '{}') as Record<string, unknown>
      expect(firstSurvivorJson.type).toBe('auth_ok')
      expect(firstSurvivorJson.account).toBe('MidAuthSurvivor')
      expect(survivorProbe.ws.readyState).toBe(1)

      const countBeforeWhoami = survivorProbe.messages.length
      survivorProbe.ws.send(JSON.stringify({ type: 'command', text: '/whoami' }))
      await waitUntil(() =>
        survivorProbe.messages
          .slice(countBeforeWhoami)
          .some((m) => m.text !== undefined && m.text.includes('MidAuthSurvivor')),
      )

      // 2. Same-account mid-auth revocation (disconnectAccountExceptToken) MUST still close with 4001 UNAUTHENTICATED
      const targetKeepProbe = await openAuthedChatProbe(`ws://127.0.0.1:${addr.port}`, targetKeepSess.token)

      targetGate = new Promise<void>((res) => {
        targetRelease = res
      })
      const pausedAcctPromise = new Promise<void>((res) => {
        onTargetPaused = res
      })
      targetPauseArmed = true

      const doomedAcctProbe = await openRawWsProbe(`ws://127.0.0.1:${addr.port}/ws/chat`)
      doomedAcctProbe.ws.send(JSON.stringify({ type: 'auth', token: targetRevokedSess.token }))
      await pausedAcctPromise

      await raceSessions.revokeOtherSessionsForAccount('MidAuthTarget', targetKeepSess.token)
      raceChatWs.disconnectAccountExceptToken(
        'MidAuthTarget',
        targetKeepSess.token,
        'Password changed',
        4001,
        'UNAUTHENTICATED',
      )
      targetRelease()

      const doomedAcctClose = await doomedAcctProbe.closed
      expect(doomedAcctClose.code).toBe(4001)
      expect(findChatErrorMessage(doomedAcctProbe)?.code).toBe('UNAUTHENTICATED')
      expect(
        doomedAcctProbe.messages.some((m) => m.text !== undefined && m.text.includes('"auth_ok"')),
      ).toBe(false)
      expect(targetKeepProbe.ws.readyState).toBe(1)

      // 3. Same-token mid-auth revocation (disconnectToken) MUST still close with 4001 UNAUTHENTICATED
      const targetSameTokSess = await raceSessions.createSession('MidAuthTarget')
      targetGate = new Promise<void>((res) => {
        targetRelease = res
      })
      const pausedTokPromise = new Promise<void>((res) => {
        onTargetPaused = res
      })
      targetPauseArmed = true

      const doomedTokProbe = await openRawWsProbe(`ws://127.0.0.1:${addr.port}/ws/chat`)
      doomedTokProbe.ws.send(JSON.stringify({ type: 'auth', token: targetSameTokSess.token }))
      await pausedTokPromise

      await raceSessions.revokeSession(targetSameTokSess.token)
      raceChatWs.disconnectToken(targetSameTokSess.token, 'Session logged out', 4001)
      targetRelease()

      const doomedTokClose = await doomedTokProbe.closed
      expect(doomedTokClose.code).toBe(4001)
      const tokErr = findChatErrorMessage(doomedTokProbe)
      if (tokErr !== undefined) {
        expect(tokErr.code).toBe('UNAUTHENTICATED')
      }
      expect(
        doomedTokProbe.messages.some((m) => m.text !== undefined && m.text.includes('"auth_ok"')),
      ).toBe(false)

      // Survivor & targetKeepProbe remain unaffected throughout!
      expect(survivorProbe.ws.readyState).toBe(1)
      expect(targetKeepProbe.ws.readyState).toBe(1)
      expect(raceChatWs.connectionCount).toBe(2)

      survivorProbe.ws.close()
      targetKeepProbe.ws.close()
      await Promise.all([survivorProbe.closed, targetKeepProbe.closed])
    } finally {
      await raceChatWs.closeAll()
      await new Promise<void>((res) => httpSrv.close(() => res()))
    }
  })

  it('9. Legacy xsha1-v1 rejects non-ASCII Unicode mod-256 truncation collisions and non-ASCII case folding on change-password', async () => {
    // Seed legacy xsha1-v1 accounts with ASCII passwords "secret" and "kill"
    await server.storage.accounts.create({
      username: 'pwLegUniSec',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('secret') },
      banned: false,
      createdAt: Date.now() - 5_000,
    })
    await server.storage.accounts.create({
      username: 'pwLegUniKill',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('kill') },
      banned: false,
      createdAt: Date.now() - 5_000,
    })

    const sessSec = await server.services.sessions.createSession('pwLegUniSec')
    const sessKill = await server.services.sessions.createSession('pwLegUniKill')

    // Wrong Unicode passwords whose UTF-16 code units collide with "secret" modulo 256
    // (0x0165 & 0xff === 0x65 'e', 0x0173 & 0xff === 0x73 's', etc.) MUST be rejected with 401!
    for (const badUnicodePw of [
      's\u0165cret',
      '\u0173ecret',
      '\u0173\u0165\u0163\u0272\u0165\u0274',
    ]) {
      const r = await postJson(
        `${server.url}/api/v1/auth/change-password`,
        { currentPassword: badUnicodePw, newPassword: 'HijackedPw9!' },
        { Authorization: `Bearer ${sessSec.token}` },
      )
      expect(r.status).toBe(401)
      expect(r.json).toEqual({
        ok: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid current password',
      })
    }
    expect((await server.storage.accounts.getByUsername('pwLegUniSec'))?.passwordHash.scheme).toBe(
      'xsha1-v1',
    )

    // Kelvin sign U+212A ('K') folds to ASCII 'k' under Unicode toLowerCase(); MUST NOT match "kill"
    const kelvinRes = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: '\u212aill', newPassword: 'HijackedPw9!' },
      { Authorization: `Bearer ${sessKill.token}` },
    )
    expect(kelvinRes.status).toBe(401)
    expect(kelvinRes.json).toEqual({
      ok: false,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid current password',
    })
    expect((await server.storage.accounts.getByUsername('pwLegUniKill'))?.passwordHash.scheme).toBe(
      'xsha1-v1',
    )

    // Exact same password "secret" -> "secret" rejected 400; case-only "secret" -> "SECRET" upgrades cleanly
    const sameRes = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: 'secret', newPassword: 'secret' },
      { Authorization: `Bearer ${sessSec.token}` },
    )
    expect(sameRes.status).toBe(400)
    expect(sameRes.json.code).toBe('INVALID_PASSWORD')

    const caseOnlyRes = await postJson(
      `${server.url}/api/v1/auth/change-password`,
      { currentPassword: 'secret', newPassword: 'SECRET' },
      { Authorization: `Bearer ${sessSec.token}` },
    )
    expect(caseOnlyRes.status).toBe(200)
    expect(caseOnlyRes.json.upgradedFromLegacyHash).toBe(true)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: 'pwLegUniSec',
          password: 'secret',
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await postJson(`${server.url}/api/v1/auth/login`, {
          username: 'pwLegUniSec',
          password: 'SECRET',
        })
      ).status,
    ).toBe(200)
  })

  it('10. Real daemon concurrent flow.changePassword(keepCurrentSession: false) double-click settles cleanly with 1 fulfilled and 0 spurious sessionLost', async () => {
    const initPw = 'DblRevInit1!'
    const newPwA = 'DblRevNewA2!'
    const newPwB = 'DblRevNewB3!'
    trackedSecrets.add(initPw)
    trackedSecrets.add(newPwA)
    trackedSecrets.add(newPwB)

    const [extraToken] = await registerAndLoginTokens(server.url, 'pwDblClick', initPw, 1)
    trackedSecrets.add(extraToken!)

    const flow = createTestRealmFlow(server.url)
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onSessionLost((ev) => lostEvents.push(ev))

    await flow.login('pwDblClick', initPw)
    await flow.enterRealm()
    await flow.createCharacter({ name: 'DblClickSorc', classId: 1 })
    await flow.selectCharacter('DblClickSorc')
    await flow.createGame({ name: 'DblClickRoom' })
    // Acquire a pending join ticket on the account so server runs async cancelPendingTicketsForAccount
    const joinRes = await postJson(
      `${server.url}/api/v1/games/DblClickRoom/join`,
      { charName: 'DblClickSorc' },
      { Authorization: `Bearer ${extraToken}` },
    )
    expect(joinRes.status).toBe(200)
    await flow.enterChat()

    const [r1, r2] = await Promise.allSettled([
      flow.changePassword(initPw, newPwA, { keepCurrentSession: false }),
      flow.changePassword(initPw, newPwB, { keepCurrentSession: false }),
    ])

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled')
    const rejected = [r1, r2].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(flow.state).toBe('closed')
    expect(flow.account).toBeNull()
    expect(flow.sessionLost).toBeNull()
    expect(lostEvents).toHaveLength(0)

    const room = server.listRooms().find((r) => r.name === 'DblClickRoom')
    if (room !== undefined) {
      await server.scheduler.endGame(room.gameId)
    }
  })

  it('11. Structured RealmLogger output records password change audit metadata with ZERO secret or hash leakage', () => {
    const allLines = capturedLogLines.join('\n')
    expect(trackedSecrets.size).toBeGreaterThanOrEqual(8)
    for (const secret of trackedSecrets) {
      expect(allLines, `Secret leaked into RealmLogger output`).not.toContain(secret)
    }

    const changeEntries = capturedLogs.filter((e) => e.msg === 'Account password changed')
    expect(changeEntries.length).toBeGreaterThanOrEqual(3)
    for (const entry of changeEntries) {
      expect(entry.component).toBe('http')
      expect(entry.username).toBeTypeOf('string')
      expect(entry.revokedSessions).toBeTypeOf('number')
      expect(entry.closedChatSockets).toBeTypeOf('number')
      expect(entry.currentSessionRevoked).toBeTypeOf('boolean')
      expect(entry.currentPassword).toBeUndefined()
      expect(entry.newPassword).toBeUndefined()
      expect(entry.passwordHash).toBeUndefined()
    }
  })
})
