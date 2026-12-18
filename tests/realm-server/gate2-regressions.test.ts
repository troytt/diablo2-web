/**
 * Focused regression tests for Phase 5 Gate 2 review findings:
 * - C1: Pipelined post-HELLO `C2S 0x68` buffering & fast close during delayed `attachClient`
 * - C2: `kickPlayer` preserves live lock on `kickClient` RPC error/timeout (no split-brain)
 * - C3: `kickAndAcquireAdminHold` timeout rejects cleanly with zero `unhandledRejection` & cancels hold
 * - C5: Bounded `D2gsC2sFramer` pre-logon & post-logon unterminated `C2S 0x15` cap (`PROTOCOL_ERROR`)
 * - I2: Case-insensitive query-string token rejection (`?Token=`, `?access_token=`, `?Authorization=`)
 * - I3: `RealmLogger` redaction of camelCase secret stems, query params, and circular objects
 * - I6: `C2S 0x68` validation of `charClass` match and `locale < 0x0d`
 * - I7: Missing TLS cert files fail `startRealmServer` cleanly before worker pool startup
 * - I8: Strict `parseIncomingUrl` rejects raw `..`, `%2e%2e`, `\`, and `//evil.example` with `400`
 * - I9/M8: `extractClientIp` picks rightmost valid XFF entry, honors `trustedProxyHops`, handles `::FFFF:`
 * - I10: `loadRealmServerConfigFromCli` enforces strict `file < env < CLI` boolean & TLS precedence
 * - I11: `resolveRealmServerConfig` rejects `tls: false` on non-loopback host unless `allowInsecureNonLocalHttp`
 * - M6: `DELETE /api/v1/characters/:name` clears active chat char; `disconnectAccount` honors `errorCode`
 */

import { writeFileSync } from 'node:fs'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  RealmGameFrameType,
  decodeRealmGameFrame,
  encodeC2sGameLogon,
  encodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  uuidStringToBytes,
  type RealmJoinGameTicket,
} from '../../src/netproto/index.ts'
import {
  RealmLogger,
  extractClientIp,
  isLoopbackBindHost,
  loadRealmServerConfigFromCli,
  redactLogFields,
  resolveRealmServerConfig,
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
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')

function sendRawHttpPath(
  port: number,
  rawPath: string,
): Promise<{ readonly status: number; readonly body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', rejectReq)
    req.end()
  })
}

async function registerAndMintTicket(
  baseUrl: string,
  username: string,
  charName: string,
  classId: number,
  roomName: string,
  createRoom = true,
): Promise<{ readonly sessionToken: string; readonly ticket: RealmJoinGameTicket }> {
  await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'password123' }),
  })
  const login = (await (
    await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'password123' }),
    })
  ).json()) as { readonly sessionToken: string }
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${login.sessionToken}`,
  }
  await fetch(`${baseUrl}/api/v1/characters`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: charName, classId }),
  })
  if (createRoom) {
    await fetch(`${baseUrl}/api/v1/games`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: roomName, charName }),
    })
  }
  const ticket = (await (
    await fetch(`${baseUrl}/api/v1/games/${encodeURIComponent(roomName)}/join`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ charName }),
    })
  ).json()) as RealmJoinGameTicket
  return { sessionToken: login.sessionToken, ticket }
}

describe('Phase 5 Gate 2 Unit Regressions (I3, I9/M8, I10, I11, I7)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  it('redacts camelCase secret keys, query tokens, and circular references cleanly (I3)', () => {
    const cyclic: Record<string, unknown> = {
      name: 'SafeName',
      sessionToken: 'secret-tok-1',
      newPassword: 'secret-pass-2',
      apiKey: 'secret-api-3',
      tlsKey: 'secret-tls-4',
      privateKey: 'secret-priv-5',
      refreshTokenId: 'secret-ref-6',
      url: '/ws/chat?access_token=QUERY_SECRET_7&foo=bar',
      nextUrl: '/ws/game?sessionToken=QUERY_SECRET_8',
      safeCount: 42,
      // "key" inside a benign word like "monkey" or "hotkeyLabel" must stay visible.
      hotkeyLabel: 'F1',
    }
    cyclic.self = cyclic

    const redacted = redactLogFields(cyclic)
    expect(redacted.name).toBe('SafeName')
    expect(redacted.safeCount).toBe(42)
    expect(redacted.hotkeyLabel).toBe('F1')
    expect(redacted.sessionToken).toBe('[REDACTED]')
    expect(redacted.newPassword).toBe('[REDACTED]')
    expect(redacted.apiKey).toBe('[REDACTED]')
    expect(redacted.tlsKey).toBe('[REDACTED]')
    expect(redacted.privateKey).toBe('[REDACTED]')
    expect(redacted.refreshTokenId).toBe('[REDACTED]')
    expect(redacted.url).toBe('/ws/chat?access_token=[REDACTED]&foo=bar')
    expect(redacted.nextUrl).toBe('/ws/game?sessionToken=[REDACTED]')
    expect(redacted.self).toBe('[Circular]')

    const lines: string[] = []
    const logger = new RealmLogger({ level: 'info', sink: (_e, line) => lines.push(line) })
    logger.info('test', 'check circular', cyclic)
    expect(lines.length).toBe(1)
    expect(lines[0]).not.toContain('secret-')
    expect(lines[0]).not.toContain('QUERY_SECRET_')
    expect(lines[0]).toContain('[Circular]')
  })

  it('extracts rightmost valid IP from X-Forwarded-For with trustedProxyHops & ::FFFF: normalization (I9/M8)', () => {
    const mkReq = (xff: string | undefined, remoteAddress: string): IncomingMessage =>
      ({
        headers: xff !== undefined ? { 'x-forwarded-for': xff } : {},
        socket: { remoteAddress },
      }) as unknown as IncomingMessage

    // Untrusted proxy ignores XFF and normalizes uppercase ::FFFF:
    expect(extractClientIp(mkReq('198.51.100.1', '::FFFF:10.0.0.5'), false)).toBe('10.0.0.5')

    // Trusted 1-hop proxy picks rightmost valid IP (ignores client-spoofed leftmost IP!)
    expect(extractClientIp(mkReq('198.51.100.1, 203.0.113.9', '127.0.0.1'), true)).toBe('203.0.113.9')
    expect(extractClientIp(mkReq('198.51.100.1, ::FFFF:203.0.113.44', '127.0.0.1'), true)).toBe('203.0.113.44')

    // 2 trusted proxy hops picks second from right
    expect(extractClientIp(mkReq('1.1.1.1, 198.51.100.22, 10.0.0.2', '127.0.0.1'), true, 2)).toBe('198.51.100.22')

    // Invalid/garbage selected entry falls back to socket.remoteAddress
    expect(extractClientIp(mkReq('198.51.100.1, not-an-ip', '::ffff:192.0.2.8'), true)).toBe('192.0.2.8')
  })

  it('enforces strict file < env < CLI precedence for booleans and TLS and rejects unknown flags (I10)', () => {
    const dir = makeTempRealmDir('d2realm-cli-')
    tempDirs.push(dir)
    const cfgPath = join(dir, 'realm.json')
    writeFileSync(
      cfgPath,
      JSON.stringify({
        tls: false,
        trustProxy: true,
        enableBattleNetEvents: true,
        allowInsecureNonLocalHttp: true,
        host: '127.0.0.1',
        dataDir: dir,
      }),
      'utf8',
    )

    // CLI `--flag=false` overrides BOTH env=true and file=true; explicit CLI TLS certs override REALM_SERVER_DEV_NO_TLS=true.
    const cfg1 = loadRealmServerConfigFromCli(
      [
        '--config',
        cfgPath,
        '--dev-no-tls=false',
        '--tls-cert',
        'cert.pem',
        '--tls-key=key.pem',
        '--trust-proxy=false',
        '--enable-bnet-events=false',
        '--allow-insecure-non-local-http=false',
        '--trusted-proxy-hops',
        '2',
      ],
      {
        REALM_SERVER_DEV_NO_TLS: 'true',
        REALM_SERVER_TRUST_PROXY: 'true',
        REALM_SERVER_ENABLE_BNET_EVENTS: 'true',
        REALM_SERVER_ALLOW_INSECURE_NON_LOCAL_HTTP: 'true',
      },
    )
    expect(cfg1.tls).toEqual({ certPath: 'cert.pem', keyPath: 'key.pem' })
    expect(cfg1.trustProxy).toBe(false)
    expect(cfg1.enableBattleNetEvents).toBe(false)
    expect(cfg1.allowInsecureNonLocalHttp).toBe(false)
    expect(cfg1.trustedProxyHops).toBe(2)

    // Explicit CLI --tls-cert/--tls-key alone (without --dev-no-tls=false) still beats env REALM_SERVER_DEV_NO_TLS=true!
    const cfg2 = loadRealmServerConfigFromCli(['--tls-cert=a.pem', '--tls-key=b.pem'], {
      REALM_SERVER_DEV_NO_TLS: 'true',
    })
    expect(cfg2.tls).toEqual({ certPath: 'a.pem', keyPath: 'b.pem' })

    // Env=false overrides file=true.
    const cfg3 = loadRealmServerConfigFromCli([`--config=${cfgPath}`], {
      REALM_SERVER_TRUST_PROXY: 'false',
      REALM_SERVER_ENABLE_BNET_EVENTS: '0',
    })
    expect(cfg3.trustProxy).toBe(false)
    expect(cfg3.enableBattleNetEvents).toBe(false)

    // Unknown flags and invalid booleans fail fast.
    expect(() => loadRealmServerConfigFromCli(['--dev-no-tls', '--bogus-flag=1'], {})).toThrow(RangeError)
    expect(() => loadRealmServerConfigFromCli(['--dev-no-tls=maybe'], {})).toThrow(RangeError)
    expect(() =>
      loadRealmServerConfigFromCli(['--dev-no-tls=true', '--tls-cert=a.pem', '--tls-key=b.pem'], {}),
    ).toThrow(RangeError)
  })

  it('rejects tls: false on non-loopback hosts unless allowInsecureNonLocalHttp is true (I11)', () => {
    expect(isLoopbackBindHost('127.0.0.1')).toBe(true)
    expect(isLoopbackBindHost('localhost')).toBe(true)
    expect(isLoopbackBindHost('::1')).toBe(true)
    expect(isLoopbackBindHost('0.0.0.0')).toBe(false)
    expect(isLoopbackBindHost('::')).toBe(false)

    const dir = makeTempRealmDir('d2realm-cfg-')
    tempDirs.push(dir)

    expect(() =>
      resolveRealmServerConfig({
        host: '0.0.0.0',
        tls: false,
        dataDir: dir,
      }),
    ).toThrow(/allowInsecureNonLocalHttp/)

    expect(() =>
      resolveRealmServerConfig({
        host: '::',
        tls: false,
        dataDir: dir,
      }),
    ).toThrow(/allowInsecureNonLocalHttp/)

    const allowed = resolveRealmServerConfig({
      host: '0.0.0.0',
      tls: false,
      allowInsecureNonLocalHttp: true,
      dataDir: dir,
    })
    expect(allowed.tls).toBe(false)
    expect(allowed.allowInsecureNonLocalHttp).toBe(true)

    const loopback = resolveRealmServerConfig({
      host: '127.0.0.1',
      tls: false,
      dataDir: dir,
    })
    expect(loopback.tls).toBe(false)
  })

  it('fails fast on missing TLS certificate files without hanging or leaking workers (I7)', async () => {
    const dir = makeTempRealmDir('d2realm-badtls-')
    tempDirs.push(dir)
    await expect(
      startRealmServer({
        host: '127.0.0.1',
        port: 0,
        tls: {
          certPath: join(dir, 'nonexistent-cert.pem'),
          keyPath: join(dir, 'nonexistent-key.pem'),
        },
        dataDir: dir,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        logLevel: 'silent',
      }),
    ).rejects.toThrow()
  })
})

describe('Phase 5 Gate 2 Live Daemon Regressions (C1, C2, C3, C5, I2, I6, I8, M6)', () => {
  let tempDir = ''
  let server!: RealmServerHandle
  const logLines: string[] = []
  const logEntries: RealmLogEntry[] = []

  beforeAll(async () => {
    tempDir = makeTempRealmDir('d2realm-gate2-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: tempDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      logLevel: 'debug',
      logSink: (entry, line) => {
        logEntries.push(entry)
        logLines.push(line)
      },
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
  }, 20_000)

  afterAll(async () => {
    await server?.close()
    if (tempDir) removeTempRealmDir(tempDir)
  }, 15_000)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects malformed URLs with raw .., %2e%2e, backslashes, or // prefix with 400 BAD_REQUEST (I8)', async () => {
    const badPaths = [
      '/api/v1/characters/../health',
      '/api/v1/characters/%2e%2e/health',
      '/api/v1/./health',
      '/api/v1/characters\\foo',
      '//evil.example/api/v1/health',
    ]
    for (const p of badPaths) {
      const res = await sendRawHttpPath(server.port, p)
      expect(res.status).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    }
  })

  it('rejects case-insensitive query-string auth tokens on /ws/chat and /ws/game with 4001 and zero leaks (I2)', async () => {
    const queries = [
      '/ws/chat?Token=LEAK_CHAT_UPPER',
      '/ws/chat?access_token=LEAK_CHAT_ACCESS',
      '/ws/chat?Authorization=LEAK_CHAT_AUTH',
      '/ws/game?TOKEN=LEAK_GAME_UPPER',
      '/ws/game?access_token=LEAK_GAME_ACCESS',
      '/ws/game?Bearer=LEAK_GAME_BEARER',
    ]
    for (const q of queries) {
      const probe = await openRawWsProbe(`${server.wsBaseUrl}${q}`)
      const closed = await probe.closed
      expect(closed.code).toBe(4001)
    }
    const allLogs = logLines.join('\n')
    expect(allLogs).not.toContain('LEAK_CHAT_')
    expect(allLogs).not.toContain('LEAK_GAME_')
  })

  it('buffers pipelined post-HELLO C2S 0x68 during slow attachClient and unlocks on close-during-attach (C1)', async () => {
    const { sessionToken, ticket: t1 } = await registerAndMintTicket(
      server.url,
      'c1user',
      'PipePaladin',
      3,
      'PipeRoom',
      true,
    )

    // 1. Delay scheduler.attachClient by 80ms so C2S 0x68 arrives strictly while !conn.attached.
    const origAttach = server.scheduler.attachClient.bind(server.scheduler)
    vi.spyOn(server.scheduler, 'attachClient').mockImplementationOnce(async (gid, client) => {
      await new Promise<void>((res) => setTimeout(res, 80))
      await origAttach(gid, client)
    })

    const sid1 = uuidStringToBytes(t1.gameSessionId)
    const probe1 = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    probe1.ws.send(
      encodeRealmGameHelloC2s(sid1, {
        sessionToken,
        gameSessionId: t1.gameSessionId,
        gameId: t1.gameId,
        gameToken: t1.gameToken,
        charName: 'PipePaladin',
        version: 0x0d,
      }),
    )
    const helloReply = decodeRealmGameFrame((await probe1.waitForMessage(0)).bytes!)
    expect(JSON.parse(Buffer.from(helloReply.payload).toString('utf8'))).toMatchObject({ ok: true })

    // Immediately pipeline C2S 0x68 BEFORE `[0xAF, 0x01]` arrives (while attachClient is parked!).
    const logonPkt = encodeC2sGameLogon({
      gameHash: t1.gameToken,
      gameToken: t1.gameId & 0xffff,
      charClass: 3,
      charName: 'PipePaladin',
      expansion: true,
      versionByte: 0x0d,
    })
    probe1.ws.send(
      encodeRealmGameFrame({
        frameType: RealmGameFrameType.DATA,
        seq: 1,
        ackSeq: 0,
        sessionId: sid1,
        payload: logonPkt,
      }),
    )

    // Expect greeting + kernel response to the buffered C2S 0x68 (S2C DATA frame #2+ -> 0x5C/0x02/0x04)!
    const greeting = decodeRealmGameFrame((await probe1.waitForMessage(1)).bytes!)
    expect(Array.from(greeting.payload)).toEqual([0xaf, 0x01])
    const postLogon = decodeRealmGameFrame((await probe1.waitForMessage(2, 5_000)).bytes!)
    expect(postLogon.frameType).toBe(RealmGameFrameType.DATA)
    expect(postLogon.payload.byteLength).toBeGreaterThan(0)

    probe1.ws.close(1000, 'done')
    await probe1.closed
    await waitUntil(async () => (await server.storage.locks.getCharLock('PipePaladin')) === null, 5_000, 20, 'unlock after pipeline')

    // 2. Abrupt socket close WHILE attachClient is suspended must cleanly release the lock!
    const t2 = (await (
      await fetch(`${server.url}/api/v1/games/PipeRoom/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify({ charName: 'PipePaladin' }),
      })
    ).json()) as RealmJoinGameTicket
    let releaseAttach!: () => void
    const attachGate = new Promise<void>((res) => {
      releaseAttach = res
    })
    let enteredAttach!: () => void
    const onEnteredAttach = new Promise<void>((res) => {
      enteredAttach = res
    })
    vi.spyOn(server.scheduler, 'attachClient').mockImplementationOnce(async (gid, client) => {
      enteredAttach()
      await attachGate
      await origAttach(gid, client)
    })

    const sid2 = uuidStringToBytes(t2.gameSessionId)
    const probe2 = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    probe2.ws.send(
      encodeRealmGameHelloC2s(sid2, {
        sessionToken,
        gameSessionId: t2.gameSessionId,
        gameId: t2.gameId,
        gameToken: t2.gameToken,
        charName: 'PipePaladin',
        version: 0x0d,
      }),
    )
    await probe2.waitForMessage(0)
    await onEnteredAttach
    probe2.ws.terminate()
    await probe2.closed
    await new Promise<void>((res) => setTimeout(res, 20))
    releaseAttach()

    await waitUntil(async () => (await server.storage.locks.getCharLock('PipePaladin')) === null, 5_000, 20, 'unlock after close-during-attach')
    await server.scheduler.endGame(t1.gameId)
  }, 20_000)

  it('rejects oversized unterminated C2S 0x15 stream & pre-logon garbage and bad 0x68 charClass/locale (C5, I6)', async () => {
    const { sessionToken, ticket: tBadClass } = await registerAndMintTicket(
      server.url,
      'c5user',
      'GuardSorc',
      1, // Sorceress
      'GuardRoom',
      true,
    )
    const authHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` }
    const mintNext = async (): Promise<RealmJoinGameTicket> =>
      (await (
        await fetch(`${server.url}/api/v1/games/GuardRoom/join`, {
          method: 'POST',
          headers: authHdr,
          body: JSON.stringify({ charName: 'GuardSorc' }),
        })
      ).json()) as RealmJoinGameTicket

    const openAuthed = async (t: RealmJoinGameTicket) => {
      const sid = uuidStringToBytes(t.gameSessionId)
      const p = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
      p.ws.send(
        encodeRealmGameHelloC2s(sid, {
          sessionToken,
          gameSessionId: t.gameSessionId,
          gameId: t.gameId,
          gameToken: t.gameToken,
          charName: 'GuardSorc',
          version: 0x0d,
        }),
      )
      await p.waitForMessage(0) // HELLO S2C
      await p.waitForMessage(1) // [0xAF, 0x01]
      return { probe: p, sid }
    }

    // I6a: Mismatched charClass in C2S 0x68 (claims Barbarian 4 instead of Sorceress 1).
    {
      const { probe, sid } = await openAuthed(tBadClass)
      const pkt = encodeC2sGameLogon({
        gameHash: tBadClass.gameToken,
        gameToken: tBadClass.gameId & 0xffff,
        charClass: 4,
        charName: 'GuardSorc',
        expansion: true,
        versionByte: 0x0d,
      })
      probe.ws.send(encodeRealmGameFrame({ frameType: RealmGameFrameType.DATA, seq: 1, ackSeq: 1, sessionId: sid, payload: pkt }))
      const closed = await probe.closed
      expect(closed.code).toBe(4002)
      expect(closed.reason).toBe('INVALID_GAME_TICKET')
      await waitUntil(async () => (await server.storage.locks.getCharLock('GuardSorc')) === null)
    }

    // I6b: Invalid locale >= 0x0d at C2S 0x68 byte +20.
    {
      const t = await mintNext()
      const { probe, sid } = await openAuthed(t)
      const pkt = encodeC2sGameLogon({
        gameHash: t.gameToken,
        gameToken: t.gameId & 0xffff,
        charClass: 1,
        charName: 'GuardSorc',
        expansion: true,
        versionByte: 0x0d,
      })
      pkt[20] = 0x0d
      probe.ws.send(encodeRealmGameFrame({ frameType: RealmGameFrameType.DATA, seq: 1, ackSeq: 1, sessionId: sid, payload: pkt }))
      const closed = await probe.closed
      expect(closed.code).toBe(4002)
      expect(closed.reason).toBe('PROTOCOL_ERROR')
      await waitUntil(async () => (await server.storage.locks.getCharLock('GuardSorc')) === null)
    }

    // C5a: Pre-logon oversized chunk (>256B) rejected immediately.
    {
      const t = await mintNext()
      const { probe, sid } = await openAuthed(t)
      const bigPre = new Uint8Array(512).fill(0x68)
      probe.ws.send(encodeRealmGameFrame({ frameType: RealmGameFrameType.DATA, seq: 1, ackSeq: 1, sessionId: sid, payload: bigPre }))
      const closed = await probe.closed
      expect(closed.code).toBe(4002)
      expect(closed.reason).toBe('PROTOCOL_ERROR')
      await waitUntil(async () => (await server.storage.locks.getCharLock('GuardSorc')) === null)
    }

    // C5b: Post-logon unterminated variable-length C2S 0x15 chat stream (>4096B tail) -> clean PROTOCOL_ERROR!
    {
      const t = await mintNext()
      const { probe, sid } = await openAuthed(t)
      const okLogon = encodeC2sGameLogon({
        gameHash: t.gameToken,
        gameToken: t.gameId & 0xffff,
        charClass: 1,
        charName: 'GuardSorc',
        expansion: true,
        versionByte: 0x0d,
      })
      probe.ws.send(encodeRealmGameFrame({ frameType: RealmGameFrameType.DATA, seq: 1, ackSeq: 1, sessionId: sid, payload: okLogon }))
      await probe.waitForMessage(2, 5_000) // logonValidated = true

      // Send C2S 0x15 header + 5000 non-zero bytes (no NUL terminators) -> exceeds 4 KiB tail cap!
      const unterminatedChat = new Uint8Array(5_003)
      unterminatedChat[0] = 0x15
      unterminatedChat[1] = 0x01
      unterminatedChat[2] = 0x00
      unterminatedChat.fill(0x41, 3)
      probe.ws.send(
        encodeRealmGameFrame({
          frameType: RealmGameFrameType.DATA,
          seq: 2,
          ackSeq: 2,
          sessionId: sid,
          payload: unterminatedChat,
        }),
      )
      const closed = await probe.closed
      expect(closed.code).toBe(4002)
      expect(closed.reason).toBe('PROTOCOL_ERROR')
      await waitUntil(async () => (await server.storage.locks.getCharLock('GuardSorc')) === null)
    }

    await server.scheduler.endGame(tBadClass.gameId)
  }, 20_000)

  it('preserves live lock, cancels pendingAdminHold, and emits zero unhandledRejection when kickClient fails or hangs (C2, C3)', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    const flow = createTestRealmFlow(server.url)
    try {
      await flow.createAccount('c2user', 'password123')
      await flow.login('c2user', 'password123')
      await flow.enterRealm()
      await flow.createCharacter({ name: 'StickyBarb', classId: 4 })
      await flow.selectCharacter('StickyBarb')
      await flow.createGame({ name: 'StickyRoom', difficulty: 0 })
      await flow.joinGame('StickyRoom')
      await waitUntil(() => server.listOnlinePlayers().some((p) => p.charName === 'StickyBarb' && p.entered))

      // C2: RPC rejection on live worker must propagate and keep lock in 'ingame' (no split-brain!).
      vi.spyOn(server.scheduler, 'kickClient').mockRejectedValueOnce(new Error('Worker RPC timed out'))
      await expect(
        server.kickAndAcquireAdminHold('StickyBarb', 'hold-fail-1', 'Test RPC failure', 200),
      ).rejects.toThrow(/Worker RPC timed out/)

      const lockAfterErr = await server.storage.locks.getCharLock('StickyBarb')
      expect(lockAfterErr).not.toBeNull()
      expect(lockAfterErr!.state).toBe('ingame')
      expect(lockAfterErr!.pendingAdminHold).not.toBe(true)

      // C3: Hanging kickClient past timeoutMs must finish promptly, cancel hold, and emit ZERO unhandledRejection!
      let rejectHang!: (err: Error) => void
      const hangPromise = new Promise<boolean>((_res, rej) => {
        rejectHang = rej
      })
      hangPromise.catch(() => {})
      vi.spyOn(server.scheduler, 'kickClient').mockReturnValueOnce(hangPromise)

      const t0 = Date.now()
      await expect(
        server.kickAndAcquireAdminHold('StickyBarb', 'hold-timeout-2', 'Test hang timeout', 120),
      ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })
      expect(Date.now() - t0).toBeLessThan(1_500)

      const lockAfterTimeout = await server.storage.locks.getCharLock('StickyBarb')
      expect(lockAfterTimeout).not.toBeNull()
      expect(lockAfterTimeout!.state).toBe('ingame')
      expect(lockAfterTimeout!.pendingAdminHold).not.toBe(true)

      // Wait past timeoutMs and release hung RPC with error; confirm zero unhandledRejection & lock intact!
      await new Promise<void>((res) => setTimeout(res, 160))
      rejectHang(new Error('late rpc timeout'))
      await new Promise<void>((res) => setTimeout(res, 30))
      expect(unhandled).toEqual([])
      expect((await server.storage.locks.getCharLock('StickyBarb'))?.state).toBe('ingame')

      // Restore spy and verify clean leave releases lock afterwards.
      vi.restoreAllMocks()
      await flow.leaveToLobby()
      await waitUntil(async () => (await server.storage.locks.getCharLock('StickyBarb')) === null)
      const room = server.listRooms().find((r) => r.name === 'StickyRoom')
      if (room !== undefined) await server.scheduler.endGame(room.gameId)
    } finally {
      process.removeListener('unhandledRejection', onUnhandled)
      await flow.close()
    }
  }, 20_000)

  it('clears active chat char on character deletion and supports custom errorCode on disconnectAccount (M6)', async () => {
    const flow = createTestRealmFlow(server.url)
    await flow.createAccount('m6user', 'password123')
    await flow.login('m6user', 'password123')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'TempNecro', classId: 2 })
    await flow.selectCharacter('TempNecro')
    await flow.enterChat()

    const ch = server.services.chat.getUserChannel('m6user')!
    expect(server.services.chat.listUsers(ch).find((u) => u.accountName === 'm6user')?.charName).toBe('TempNecro')

    await flow.deleteCharacter('TempNecro')
    expect(server.services.chat.listUsers(ch).find((u) => u.accountName === 'm6user')?.charName).toBeUndefined()

    // Connect a raw chat socket and verify disconnectAccount forwards custom errorCode (e.g. for password reset).
    const loginRes = (await (
      await fetch(`${server.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'm6user', password: 'password123' }),
      })
    ).json()) as { readonly sessionToken: string }
    const probe = await openRawWsProbe(`${server.wsBaseUrl}/ws/chat`)
    probe.ws.send(JSON.stringify({ type: 'auth', token: loginRes.sessionToken }))
    await waitUntil(() => probe.messages.some((m) => m.text?.includes('"auth_ok"') === true))

    const closedCount = server.chatWs.disconnectAccount('m6user', 'Password reset', 4001, 'SESSION_EXPIRED')
    expect(closedCount).toBeGreaterThanOrEqual(1)
    expect((await probe.closed).code).toBe(4001)
    expect(
      probe.messages.some((m) => m.text?.includes('"SESSION_EXPIRED"') === true && m.text.includes('Password reset')),
    ).toBe(true)

    await flow.close()
  }, 15_000)
})
