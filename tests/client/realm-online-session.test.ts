/**
 * Tests for `OnlineSession` + `ClientSettings` default `'legacy-bncs'` transport,
 * explicit `'realm-api'` opt-in, legacy `resolver`/`wsBridgeBaseUrl` fallback,
 * and end-to-end register -> login -> realm -> char -> game -> chat -> error modal flow.
 */

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_ONLINE_TRANSPORT,
  createDefaultClientSettings,
  normalizeOnlineTransport,
  parseClientSettingsJson,
  parseSafeRealmUrlQueryParam,
  sanitizeClientSettings,
  SETTINGS_STORAGE_KEY,
} from '../../src/client/settings/client-settings.ts'
import { createSettingsStore, type SettingsKey, type StorageLike } from '../../src/client/settings/settings-store.ts'
import {
  OnlineSession,
  createMemoryLeaseStorage,
  formatBnetLoginError,
  formatCharacterActionError,
  formatCharacterCreateError,
  formatLobbyGameEnterError,
} from '../../src/client/session/online-session.ts'
import type { ChatLogEntry } from '../../src/client/world/client-world.ts'
import {
  BncsCreateAccountError,
  BncsCreateAccountStatus,
  RealmApiError,
  RealmGameFrameType,
  decodeRealmGameFrame,
  encodeD2gsCompressedPackets,
  encodeRealmBase64,
  encodeRealmGameControlS2c,
  encodeRealmGameFrame,
  encodeRealmGameHelloS2c,
  uuidStringToBytes,
  type ChatEvent,
  type EndpointResolver,
  type RealmCharacterSummaryJson,
  type RealmFetchFn,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'

class MockWs implements RealmWebSocketLike {
  binaryType = 'blob'
  readyState = 0
  readonly url: string
  readonly sent: (string | Uint8Array)[] = []
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { readonly data: unknown }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
  private readonly onSend: ((ws: MockWs, data: string | Uint8Array) => void) | undefined

  constructor(url: string, onSend?: (ws: MockWs, data: string | Uint8Array) => void) {
    this.url = url
    this.onSend = onSend
  }

  send(data: string | Uint8Array): void {
    const copy = data instanceof Uint8Array ? data.slice() : data
    this.sent.push(copy)
    this.onSend?.(this, copy)
  }

  close(): void {
    this.readyState = 3
  }
}

function createFakeRealmTransport() {
  const gameSessionId = '11111111-2222-4333-8444-555555555555'
  const sidBytes = uuidStringToBytes(gameSessionId)
  const accounts = new Map<string, string>()
  const chars = new Map<string, RealmCharacterSummaryJson>()
  const games = new Map<string, { gameId: number; name: string; description: string }>()
  const wsList: MockWs[] = []
  const urlsVisited: string[] = []

  const fetchFn: RealmFetchFn = async (url, init) => {
    urlsVisited.push(`${init?.method ?? 'GET'} ${url}`)
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = new URL(url).pathname
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    const reply = (status: number, data: object) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(data),
    })

    if (method === 'POST' && path === '/api/v1/auth/register') {
      const u = String(body.username ?? '')
      if (accounts.has(u.toLowerCase())) {
        return reply(409, {
          ok: false,
          code: 'ACCOUNT_ALREADY_EXISTS',
          message: 'Account already exists',
        })
      }
      accounts.set(u.toLowerCase(), String(body.password ?? ''))
      return reply(201, { ok: true, account: { id: 'u1', username: u } })
    }
    if (method === 'POST' && path === '/api/v1/auth/login') {
      const u = String(body.username ?? '')
      const p = String(body.password ?? '')
      if (!accounts.has(u.toLowerCase())) {
        return reply(401, { ok: false, code: 'ACCOUNT_NOT_FOUND', message: 'No such account' })
      }
      if (accounts.get(u.toLowerCase()) !== p) {
        return reply(401, { ok: false, code: 'INVALID_CREDENTIALS', message: 'Wrong password' })
      }
      return reply(200, {
        ok: true,
        sessionToken: 'sess-tok-1',
        expiresAt: Date.now() + 60_000,
        account: { id: 'u1', username: u },
      })
    }
    if (method === 'POST' && path === '/api/v1/auth/logout') {
      return reply(200, { ok: true })
    }
    if (method === 'GET' && path === '/api/v1/realms') {
      return reply(200, {
        ok: true,
        realms: [{ id: 1, title: 'Sanctuary', description: 'Realm API Test' }],
      })
    }
    if (method === 'GET' && path === '/api/v1/characters') {
      return reply(200, { ok: true, characters: Array.from(chars.values()) })
    }
    if (method === 'POST' && path === '/api/v1/characters') {
      const ch: RealmCharacterSummaryJson = {
        name: String(body.name),
        charClass: Number(body.classId) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
        level: 1,
        hardcore: Boolean(body.hardcore),
        dead: false,
        expansion: body.expansion !== false,
        ladder: Boolean(body.ladder),
        act: 1,
        difficulty: 0,
        progression: 0,
        expiresAt: 1_900_000_000,
        equipmentGraphics: encodeRealmBase64(new Uint8Array(9)),
        rawStatString: encodeRealmBase64(new Uint8Array(33)),
      }
      chars.set(ch.name.toLowerCase(), ch)
      return reply(201, { ok: true, character: ch })
    }
    const charMatch = /^\/api\/v1\/characters\/([^/]+)\/(select|upgrade)$/.exec(path)
    if (method === 'POST' && charMatch) {
      const ch = chars.get(decodeURIComponent(charMatch[1]!).toLowerCase())
      if (!ch) return reply(404, { ok: false, code: 'CHARACTER_NOT_FOUND', message: 'Not found' })
      const updated = charMatch[2] === 'upgrade' ? { ...ch, expansion: true } : ch
      chars.set(updated.name.toLowerCase(), updated)
      return reply(200, { ok: true, character: updated })
    }
    if (method === 'POST' && path === '/api/v1/games') {
      const g = { gameId: 5, name: String(body.name), description: String(body.description ?? '') }
      games.set(g.name.toLowerCase(), g)
      return reply(201, { ok: true, gameId: g.gameId, name: g.name })
    }
    if (method === 'GET' && path === '/api/v1/games') {
      return reply(200, {
        ok: true,
        games: Array.from(games.values()).map((g) => ({
          index: g.gameId,
          name: g.name,
          description: g.description,
          playerCount: 0,
          status: 0x300004,
        })),
      })
    }
    const joinMatch = /^\/api\/v1\/games\/([^/]+)\/join$/.exec(path)
    if (method === 'POST' && joinMatch) {
      const g = games.get(decodeURIComponent(joinMatch[1]!).toLowerCase())
      if (!g) return reply(404, { ok: false, code: 'GAME_NOT_FOUND', message: 'Not found' })
      return reply(200, {
        ok: true,
        gameId: g.gameId,
        gameToken: 0x0009,
        gameSessionId,
        wsGamePath: '/ws/game',
        expiresAt: Date.now() + 60_000,
      })
    }
    return reply(404, { ok: false, code: 'NOT_FOUND', message: path })
  }

  const WebSocketCtor = class extends MockWs {
    private seq = 0
    constructor(url: string) {
      super(url, (ws, data) => {
        if (url.endsWith('/ws/chat') && typeof data === 'string') {
          const msg = JSON.parse(data) as Record<string, unknown>
          if (msg.type === 'auth') {
            ws.onmessage?.({
              data: JSON.stringify({ type: 'auth_ok', account: 'hero', channel: 'Diablo II' }),
            })
          } else if (msg.type === 'command' && String(msg.text).startsWith('/ann ')) {
            const ev: ChatEvent = {
              eventId: 0x06,
              kind: 'broadcast',
              userFlags: 0,
              ping: 0,
              username: 'hero',
              text: String(msg.text).slice(5),
            }
            ws.onmessage?.({ data: JSON.stringify({ type: 'chat_event', event: ev }) })
          }
          return
        }
        if (url.endsWith('/ws/game') && data instanceof Uint8Array) {
          const frame = decodeRealmGameFrame(data)
          if (frame.frameType === RealmGameFrameType.HELLO) {
            ws.onmessage?.({ data: encodeRealmGameHelloS2c(sidBytes, { ok: true, gameId: 5 }) })
            ws.onmessage?.({
              data: encodeRealmGameFrame({
                frameType: RealmGameFrameType.DATA,
                seq: ++this.seq,
                sessionId: sidBytes,
                payload: new Uint8Array([0xaf, 0x01]),
              }),
            })
          } else if (frame.frameType === RealmGameFrameType.DATA) {
            const op = frame.payload[0]
            if (op === 0x68) {
              const blocks = encodeD2gsCompressedPackets([
                new Uint8Array([0x01, 0, 0, 0, 0, 0, 1, 0]),
                new Uint8Array([0x02]),
              ])
              for (const b of blocks) {
                ws.onmessage?.({
                  data: encodeRealmGameFrame({
                    frameType: RealmGameFrameType.DATA,
                    seq: ++this.seq,
                    ackSeq: frame.seq,
                    sessionId: sidBytes,
                    payload: b,
                  }),
                })
              }
            } else if (op === 0x6b) {
              const loadAct = new Uint8Array(12)
              const dv = new DataView(loadAct.buffer)
              loadAct[0] = 0x03
              loadAct[1] = 0
              dv.setUint32(2, 0x0102_0304, true)
              dv.setUint16(6, 1, true)
              dv.setUint32(8, 0x0506_0708, true)
              const blocks = encodeD2gsCompressedPackets([loadAct, new Uint8Array([0x04])])
              for (const b of blocks) {
                ws.onmessage?.({
                  data: encodeRealmGameFrame({
                    frameType: RealmGameFrameType.DATA,
                    seq: ++this.seq,
                    ackSeq: frame.seq,
                    sessionId: sidBytes,
                    payload: b,
                  }),
                })
              }
            } else if (op === 0x69) {
              const blocks = encodeD2gsCompressedPackets([new Uint8Array([0x06])])
              queueMicrotask(() => {
                for (const b of blocks) {
                  ws.onmessage?.({
                    data: encodeRealmGameFrame({
                      frameType: RealmGameFrameType.DATA,
                      seq: ++this.seq,
                      ackSeq: frame.seq,
                      sessionId: sidBytes,
                      payload: b,
                    }),
                  })
                }
              })
            }
          }
        }
      })
      wsList.push(this)
      queueMicrotask(() => {
        this.readyState = 1
        this.onopen?.({})
      })
    }
  } as unknown as RealmWebSocketCtor

  return { fetchFn, WebSocketCtor, wsList, urlsVisited }
}

describe('ClientSettings onlineTransport default & normalization', () => {
  it('defaults to legacy-bncs and normalizes valid/invalid inputs', () => {
    expect(DEFAULT_ONLINE_TRANSPORT).toBe('legacy-bncs')
    expect(DEFAULT_CLIENT_SETTINGS.onlineTransport).toBe('legacy-bncs')
    expect(createDefaultClientSettings().onlineTransport).toBe('legacy-bncs')
    expect(normalizeOnlineTransport('legacy-bncs')).toBe('legacy-bncs')
    expect(normalizeOnlineTransport('  REALM-API ')).toBe('realm-api')
    expect(normalizeOnlineTransport('unknown')).toBe('legacy-bncs')
    expect(normalizeOnlineTransport(null)).toBe('legacy-bncs')

    expect(sanitizeClientSettings({}).onlineTransport).toBe('legacy-bncs')
    expect(sanitizeClientSettings({ onlineTransport: 'legacy-bncs' }).onlineTransport).toBe(
      'legacy-bncs',
    )
    expect(sanitizeClientSettings({ onlineTransport: 'bogus' }).onlineTransport).toBe('legacy-bncs')
    // Auto-persisted realm-api from the broken 2026-12-16 default migrates back to legacy-bncs.
    expect(
      parseClientSettingsJson(JSON.stringify({ version: 1, onlineTransport: 'realm-api' }))
        .onlineTransport,
    ).toBe('legacy-bncs')

    const map = new Map<string, string>([
      [SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, serverHost: 'www.laiseek.xyz', onlineTransport: 'realm-api' })],
    ])
    const storage: StorageLike = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, v) },
      removeItem: (k) => { map.delete(k) },
    }
    const healedStore = createSettingsStore({ storage })
    expect(healedStore.get().onlineTransport).toBe('legacy-bncs')
    expect(JSON.parse(map.get(SETTINGS_STORAGE_KEY)!).onlineTransport).toBe('legacy-bncs')
  })

  it('notifies SettingsStore subscribers when onlineTransport changes (I7)', () => {
    const store = createSettingsStore({ storage: null })
    const observed: (readonly SettingsKey[])[] = []
    store.subscribe((_next, _prev, changedKeys) => observed.push(changedKeys))
    store.set({ onlineTransport: 'realm-api' })
    expect(observed).toEqual([['onlineTransport']])
    store.set({ onlineTransport: 'realm-api' })
    expect(observed.length).toBe(1)
  })

  it('strictly validates ?realmUrl= against open-origin redirect, credentials, and http downgrade (I1)', () => {
    const localHttp = { protocol: 'http:', host: 'localhost:8080', origin: 'http://localhost:8080' }
    const localHttps = {
      protocol: 'https:',
      host: 'localhost:8443',
      origin: 'https://localhost:8443',
    }
    const prodHttps = {
      protocol: 'https:',
      host: 'www.laiseek.xyz',
      origin: 'https://www.laiseek.xyz',
    }

    // Allowed: same-origin or loopback->loopback on http:
    expect(parseSafeRealmUrlQueryParam('http://127.0.0.1:8787/', localHttp)).toBe(
      'http://127.0.0.1:8787',
    )
    expect(parseSafeRealmUrlQueryParam('https://www.laiseek.xyz/api/', prodHttps)).toBe(
      'https://www.laiseek.xyz/api',
    )
    expect(parseSafeRealmUrlQueryParam('https://127.0.0.1:9443', localHttps)).toBe(
      'https://127.0.0.1:9443',
    )

    // Rejected: cross-origin, http downgrade, embedded credentials, non-http schemes, loopback from prod
    expect(parseSafeRealmUrlQueryParam('https://evil.example', prodHttps)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('https://evil.example', localHttp)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('http://127.0.0.1:8787', localHttps)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('http://127.0.0.1:8787', prodHttps)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('https://127.0.0.1:8787', prodHttps)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('http://www.laiseek.xyz', localHttp)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('https://user:pass@www.laiseek.xyz', prodHttps)).toBeUndefined()
    expect(parseSafeRealmUrlQueryParam('javascript:alert(1)', localHttp)).toBeUndefined()
  })

  it('localizes extended RealmApiError codes across auth, character, and game helpers (I6)', () => {
    expect(formatBnetLoginError(new RealmApiError('RATE_LIMITED', 'slow down', 429), 'en')).toContain(
      'Too many attempts',
    )
    expect(formatBnetLoginError(new RealmApiError('INVALID_PASSWORD', 'bad', 400), 'en')).toContain(
      'incorrect',
    )
    expect(
      formatCharacterCreateError(new RealmApiError('CHARACTER_LIMIT_REACHED', 'full', 409), 'en'),
    ).toContain('maximum number of characters')
    expect(
      formatCharacterActionError(new RealmApiError('CHARACTER_NOT_FOUND', 'no', 404), 'logon', 'en'),
    ).toBe('Player Not Found')
    expect(
      formatCharacterActionError(new RealmApiError('CHAR_LOCKED', 'busy', 409), 'delete', 'en'),
    ).toContain('already logged in')
    expect(
      formatLobbyGameEnterError(new RealmApiError('CHAR_ONLINE', 'busy', 409), 'Sorc', 'en'),
    ).toContain('Sorc')
    expect(
      formatLobbyGameEnterError(new RealmApiError('GAME_DIFFICULTY_LOCKED', 'hell locked', 403), 'Sorc', 'en'),
    ).toContain('Hell')
    expect(
      formatLobbyGameEnterError(new RealmApiError('GAME_EXPANSION_MISMATCH', 'mismatch', 403), 'Sorc', 'en'),
    ).toContain('Expansion')
  })
})

describe('OnlineSession transport selection & realm-api flow', () => {
  it('defaults to legacy-bncs and allows realm-api when explicitly requested or given realm options', () => {
    const defaultSession = new OnlineSession({ settingsStore: createSettingsStore() })
    expect(defaultSession.resolveOnlineTransport()).toBe('legacy-bncs')
    expect(defaultSession.resolveRealmApiUrl('www.laiseek.xyz')).toBe('https://www.laiseek.xyz')
    expect(defaultSession.resolveRealmApiUrl('localhost:8787')).toBe('http://localhost:8787')
    expect(defaultSession.resolveRealmApiUrl('https://localhost:8443/')).toBe('https://localhost:8443')
    defaultSession.destroy()

    const explicitLegacy = new OnlineSession({
      settingsStore: createSettingsStore(),
      onlineTransport: 'legacy-bncs',
    })
    expect(explicitLegacy.resolveOnlineTransport()).toBe('legacy-bncs')
    explicitLegacy.destroy()

    const dummyResolver: EndpointResolver = {
      open: async () => {
        throw new Error('stub')
      },
    }
    const withResolver = new OnlineSession({
      settingsStore: createSettingsStore(),
      resolver: dummyResolver,
    })
    expect(withResolver.resolveOnlineTransport()).toBe('legacy-bncs')
    withResolver.destroy()

    const withWsBridge = new OnlineSession({
      settingsStore: createSettingsStore(),
      wsBridgeBaseUrl: 'wss://www.laiseek.xyz/d2net',
    })
    expect(withWsBridge.resolveOnlineTransport()).toBe('legacy-bncs')
    withWsBridge.destroy()

    const legacySettings = createSettingsStore()
    legacySettings.set({ onlineTransport: 'legacy-bncs' })
    const fromSettings = new OnlineSession({ settingsStore: legacySettings })
    expect(fromSettings.resolveOnlineTransport()).toBe('legacy-bncs')
    expect(fromSettings.resolveOnlineTransport({ realmApiBaseUrl: 'http://127.0.0.1:8787' })).toBe(
      'realm-api',
    )
    fromSettings.destroy()

    // Explicit realmApiBaseUrl selects realm-api when onlineTransport is omitted and validates URL
    const explicitRealm = new OnlineSession({
      settingsStore: legacySettings,
      realmApiBaseUrl: 'http://127.0.0.1:8787/?drop=1',
    })
    expect(explicitRealm.resolveOnlineTransport()).toBe('realm-api')
    explicitRealm.destroy()

    expect(
      () =>
        new OnlineSession({
          settingsStore: createSettingsStore(),
          realmApiBaseUrl: 'javascript:alert(1)',
        }),
    ).toThrow()
  })

  it('executes register -> duplicate error modal -> wrong password -> char -> game -> chat via realm-api', async () => {
    const mock = createFakeRealmTransport()
    const session = new OnlineSession({
      settingsStore: createSettingsStore(),
      realmApiBaseUrl: 'http://127.0.0.1:8787',
      realmFetchFn: mock.fetchFn,
      realmWebSocketCtor: mock.WebSocketCtor,
      leaseStorage: createMemoryLeaseStorage(),
    })

    const chatLog: ChatLogEntry[] = []
    session.onChatMessage((entry) => chatLog.push(entry))

    try {
      // 1. Register + login
      const res = await session.createAccountAndLogin({ username: 'hero', password: 'secret' })
      expect(res.realms[0]?.title).toBe('Sanctuary')
      expect(res.characters).toEqual([])
      expect(session.phase).toBe('lobby')
      expect(mock.urlsVisited[0]).toBe('POST http://127.0.0.1:8787/api/v1/auth/register')
      expect(mock.urlsVisited[1]).toBe('POST http://127.0.0.1:8787/api/v1/auth/login')

      // 2. Character creation, upgrade, selection
      const createdChars = await session.createCharacter({
        name: 'RealmSorc',
        classId: 1,
        expansion: false,
      })
      expect(createdChars.length).toBe(1)
      expect(createdChars[0]!.expansion).toBe(false)
      const upgradedChars = await session.convertCharacterToExpansion('RealmSorc')
      expect(upgradedChars[0]!.expansion).toBe(true)
      await session.selectCharacter('RealmSorc')
      expect(session.selectedChar).toBe('RealmSorc')

      // 3. Lobby chat over /ws/chat (auto-connects with first-frame auth, no ?token=)
      await session.sendLobbyChat('hello realm')
      const chatWs = mock.wsList[0]!
      expect(chatWs.url).toBe('ws://127.0.0.1:8787/ws/chat')
      expect(chatWs.url).not.toContain('token')
      expect(JSON.parse(chatWs.sent[0] as string)).toEqual({ type: 'auth', token: 'sess-tok-1' })
      expect(JSON.parse(chatWs.sent[1] as string)).toEqual({ type: 'say', text: 'hello realm' })

      // 4. Create & join game via binary /ws/game envelope
      await session.enterGame({ mode: 'create', spec: { name: 'test1', description: 'demo' } })
      expect(session.phase).toBe('ingame')
      expect(session.world.mapSeed).toBe(0x0102_0304)

      // 5. In-game slash command stays routed over /ws/chat and broadcasts back into chat log
      session.sendBncsChatCommand('/ann server live')
      await Promise.resolve()
      await Promise.resolve()
      expect(chatLog.some((e) => e.text.includes('server live'))).toBe(true)

      // 5b. RealmGameFrameType.CONTROL (0x05) freezes & resumes client world animation clock seamlessly
      const gameWs = mock.wsList.find((w) => w.url.endsWith('/ws/game'))!
      expect(gameWs).toBeDefined()
      const sidBytes = uuidStringToBytes('11111111-2222-4333-8444-555555555555')
      expect(session.worldPaused).toBe(false)
      session.tick(40, 1_000)
      const frameBeforePause = session.world.frameCount
      expect(session.getWorldRenderTimeMs(1_000)).toBe(1_000)

      gameWs.onmessage?.({
        data: encodeRealmGameControlS2c(sidBytes, { paused: true, sandbox: false }),
      })
      expect(session.worldPaused).toBe(true)
      const frozenAt = session.getWorldRenderTimeMs(1_040)
      session.tick(40, 1_500)
      session.tick(40, 2_000)
      expect(session.world.frameCount).toBe(frameBeforePause)
      expect(session.getWorldRenderTimeMs(2_000)).toBe(frozenAt)

      // Resume -> continues smoothly from frozenAt with zero phase jump
      gameWs.onmessage?.({
        data: encodeRealmGameControlS2c(sidBytes, { paused: false, sandbox: false }),
      })
      expect(session.worldPaused).toBe(false)
      const afterResume = session.getWorldRenderTimeMs(2_040)
      expect(afterResume).toBeGreaterThanOrEqual(frozenAt)
      expect(afterResume - frozenAt).toBeLessThan(100)
      session.tick(40, 2_080)
      expect(session.world.frameCount).toBeGreaterThan(frameBeforePause)

      // 6. Leave game -> lobby
      await session.leaveGame()
      expect(session.phase).toBe('lobby')

      // 7. Duplicate account throws BncsCreateAccountError with disconnectReason === null (modal path)
      await expect(
        session.createAccountAndLogin({ username: 'hero', password: 'secret' }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof BncsCreateAccountError &&
          err.status === BncsCreateAccountStatus.ALREADY_EXISTS,
      )
      expect(session.disconnectReason).toBeNull()

      // 8. Wrong password produces authentic localized login error (no raw technical prefix)
      let loginErr: unknown
      try {
        await session.login({ username: 'hero', password: 'wrong' })
      } catch (e) {
        loginErr = e
      }
      expect(loginErr).toBeDefined()
      expect(formatBnetLoginError(loginErr, 'en')).toContain('password you have entered is incorrect')
      expect(session.disconnectReason).not.toBeNull()
    } finally {
      session.destroy()
    }
  })

  it('invokes explicit flowFactory when supplied (legacy test compatibility)', async () => {
    let legacyFactoryCalled = false
    const session = new OnlineSession({
      settingsStore: createSettingsStore(),
      flowFactory: () => {
        legacyFactoryCalled = true
        throw new Error('legacy-factory-invoked')
      },
    })
    try {
      await expect(session.login({ username: 'u', password: 'p' })).rejects.toThrow(
        'legacy-factory-invoked',
      )
      expect(legacyFactoryCalled).toBe(true)
    } finally {
      session.destroy()
    }
  })
})
