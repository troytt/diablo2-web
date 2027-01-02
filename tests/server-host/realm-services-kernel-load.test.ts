/**
 * Pure closed-realm domain service tests + mandatory full 56-combo starter `.d2s`
 * kernel-load gate (`7 classes × {Classic, Expansion} × {SC, HC} × {Ladder, Non-Ladder}`).
 */

import { beforeAll, describe, expect, it } from 'vitest'
import {
  extractCharSummaryFromD2s,
  readD2s,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
  type CharClassId,
} from '../../src/netproto/index.ts'
import {
  AccountService,
  CHAT_EVENT_IDS,
  CharacterService,
  ChatChannelService,
  D2gsKernelBridge113c,
  GameDirectoryService,
  InMemoryAccountStore,
  InMemoryCharacterLockStore,
  InMemoryCharacterStore,
  InMemoryLadderStore,
  InMemorySessionStore,
  LadderService,
  RealmDomainError,
  SessionService,
  decodeBytesBase64,
  unixSecondsToWindowsFileTime,
  type D2gsRealmEnterGameInfo113c,
  type D2gsRealmHost113c,
  type D2gsRealmLeaveGameInfo113c,
  type D2gsRealmSaveCharInfo113c,
  type D2gsRealmSaveUnchangedInfo113c,
  type DrlgBundleData113c,
  type RealmClock,
  type RealmHashModernOptions,
  type RealmPasswordHash,
  type RealmPasswordHasher,
  type RealmPasswordVerifyResult,
  type RealmRandom,
  type RealmScryptPasswordHash,
  type RealmSessionRecord,
  type SessionStore,
} from '../../src/server-host/index.ts'
import { encodeC2s0x68Logon } from '../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../oracle/play/play-recording-suite-helper.ts'

function createFakeClock(initialMs = 1_700_000_000_000): RealmClock & { advance(ms: number): void } {
  let now = initialMs
  return {
    nowMs: () => now,
    advance(ms: number) {
      now += ms
    },
  }
}

function createDeterministicRandom(seed = 1): RealmRandom {
  let state = seed >>> 0 || 1
  return {
    randomBytes(length: number): Uint8Array {
      const out = new Uint8Array(length)
      for (let i = 0; i < length; i++) {
        // xorshift32 for repeatable pure unit-test entropy
        state ^= (state << 13) >>> 0
        state ^= state >>> 17
        state ^= (state << 5) >>> 0
        out[i] = state & 0xff
      }
      return out
    },
  }
}

/** Fast deterministic in-memory `RealmPasswordHasher` exercising the exact contract. */
function createFakeHasher(): RealmPasswordHasher {
  const toHex = (s: string): string => {
    let hex = ''
    for (let i = 0; i < s.length; i++) {
      hex += (s.charCodeAt(i) & 0xff).toString(16).padStart(2, '0')
    }
    return hex.padEnd(40, '0')
  }
  let saltCounter = 0
  return {
    async hashModern(
      password: string,
      options?: RealmHashModernOptions,
    ): Promise<RealmScryptPasswordHash> {
      const saltHex = String(++saltCounter).padStart(32, '0')
      return {
        scheme: 'scrypt-v1',
        saltHex,
        hashHex: `${saltHex}:${password}`,
        params: { N: 16384, r: 8, p: 1 },
        caseInsensitiveLegacy: options?.caseInsensitiveLegacy === true,
      }
    },
    async verifyPassword(
      password: string,
      stored: RealmPasswordHash,
    ): Promise<RealmPasswordVerifyResult> {
      if (stored.scheme === 'xsha1-v1') {
        const ok = toHex(password.toLowerCase()) === stored.hex
        return { ok, needsUpgrade: ok }
      }
      const effective = stored.caseInsensitiveLegacy === true ? password.toLowerCase() : password
      return { ok: stored.hashHex === `${stored.saltHex}:${effective}`, needsUpgrade: false }
    },
  }
}

async function expectDomainErrorCode(
  fn: () => Promise<unknown> | unknown,
  code: string,
): Promise<RealmDomainError> {
  try {
    await fn()
  } catch (err) {
    expect(err).toBeInstanceOf(RealmDomainError)
    const domainErr = err as RealmDomainError
    expect(domainErr.code).toBe(code)
    return domainErr
  }
  throw new Error(`Expected RealmDomainError(${code}) but resolved without throwing`)
}

describe('Pure Realm Domain Services (Account, Session, Character, GameDirectory, Ladder, Chat)', () => {
  it('AccountService: register, login, legacy xsha1->scrypt upgrade, ban/unban, resetPassword, search', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    const random = createDeterministicRandom(42)
    const accountsStore = new InMemoryAccountStore()
    const sessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
    const service = new AccountService({
      accounts: accountsStore,
      hasher: createFakeHasher(),
      clock,
      sessions,
    })

    // Validation errors
    await expectDomainErrorCode(() => service.register({ username: 'a', password: 'secret' }), 'ACCOUNT_TOO_SHORT')
    await expectDomainErrorCode(() => service.register({ username: 'bad name!', password: 'secret' }), 'INVALID_ACCOUNT_NAME')
    await expectDomainErrorCode(() => service.register({ username: 'bad..user', password: 'secret' }), 'INVALID_ACCOUNT_NAME')
    await expectDomainErrorCode(() => service.register({ username: 'Alice', password: '12' }), 'INVALID_PASSWORD')

    // Register creates account only (no orphan session, no passwordHash exposed)
    const registered = await service.register({ username: 'Alice', password: 'CasePass1' })
    expect(registered).toEqual({ username: 'Alice', createdAt: 1_700_000_000_000, banned: false })
    expect('passwordHash' in registered).toBe(false)
    await expectDomainErrorCode(() => service.register({ username: 'alice', password: 'other' }), 'ACCOUNT_ALREADY_EXISTS')

    // Newly registered accounts are case-sensitive
    await expectDomainErrorCode(() => service.login({ username: 'alice', password: 'casepass1' }), 'INVALID_CREDENTIALS')
    clock.advance(1000)
    const loginRes = await service.login({ username: 'alice', password: 'CasePass1' })
    expect(loginRes.upgradedFromLegacyHash).toBe(false)
    expect(loginRes.sessionToken).toBeDefined()
    expect(loginRes.account.lastLoginAt).toBe(1_700_000_001_000)

    // Logout revokes token
    expect(await service.logout(loginRes.sessionToken!)).toBe(true)
    expect(await sessions.verifySession(loginRes.sessionToken!)).toBeNull()

    // Legacy xsha1-v1 transparent one-time upgrade preserving case-insensitive login
    const fakeHex = (() => {
      const s = 'legacypw'
      let h = ''
      for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(2, '0')
      return h.padEnd(40, '0')
    })()
    await accountsStore.create({
      username: '[clan]Legacy',
      passwordHash: { scheme: 'xsha1-v1', hex: fakeHex },
      banned: false,
      createdAt: 1000,
    })
    const up1 = await service.login({ username: '[clan]legacy', password: 'LegacyPW' })
    expect(up1.upgradedFromLegacyHash).toBe(true)
    const persisted = await accountsStore.getByUsername('[clan]Legacy')
    expect(persisted?.passwordHash.scheme).toBe('scrypt-v1')
    if (persisted?.passwordHash.scheme === 'scrypt-v1') {
      expect(persisted.passwordHash.caseInsensitiveLegacy).toBe(true)
    }
    // Lowercase login #2 succeeds after mixed-case login #1
    const up2 = await service.login({ username: '[clan]Legacy', password: 'legacypw' })
    expect(up2.upgradedFromLegacyHash).toBe(false)

    // resetPassword switches to case-sensitive and revokes all active sessions
    await service.resetPassword('[clan]Legacy', 'FreshPass9')
    expect(await sessions.verifySession(up1.sessionToken!)).toBeNull()
    expect(await sessions.verifySession(up2.sessionToken!)).toBeNull()
    const afterReset = await accountsStore.getByUsername('[clan]Legacy')
    if (afterReset?.passwordHash.scheme === 'scrypt-v1') {
      expect(afterReset.passwordHash.caseInsensitiveLegacy).toBe(false)
    }
    await expectDomainErrorCode(() => service.login({ username: '[clan]Legacy', password: 'freshpass9' }), 'INVALID_CREDENTIALS')
    const afterResetLogin = await service.login({ username: '[clan]Legacy', password: 'FreshPass9' })
    expect(afterResetLogin.sessionToken).toBeDefined()

    // Ban revokes active sessions + join tokens and blocks login
    const ticket = sessions.issueGameJoinToken({
      gameId: 1,
      gameName: 'TestG',
      charName: 'Hero',
      accountName: '[clan]Legacy',
    })
    const banned = await service.banAccount('[clan]Legacy', 'spam')
    expect(banned.banned).toBe(true)
    expect(banned.banReason).toBe('spam')
    expect(await sessions.verifySession(afterResetLogin.sessionToken!)).toBeNull()
    await expectDomainErrorCode(() => sessions.consumeGameJoinToken(ticket.gameSessionId), 'INVALID_GAME_TICKET')
    const banErr = await expectDomainErrorCode(
      () => service.login({ username: '[clan]Legacy', password: 'FreshPass9' }),
      'ACCOUNT_BANNED',
    )
    expect(banErr.message).toContain('spam')

    // M4: re-banning without a reason clears stale banReason
    const reBanned = await service.banAccount('[clan]Legacy')
    expect(reBanned.banned).toBe(true)
    expect(reBanned.banReason).toBeUndefined()

    // M1: oversized password rejected before hitting hasher
    await expectDomainErrorCode(
      () => service.login({ username: 'Alice', password: 'x'.repeat(200) }),
      'INVALID_CREDENTIALS',
    )

    // C5: concurrent login vs banAccount cannot leave a newly minted live session active
    await service.unbanAccount('[clan]Legacy')
    const slowStore = new InMemoryAccountStore()
    const slowSessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
    const baseHasher = createFakeHasher()
    let releaseVerify!: () => void
    const verifyGate = new Promise<void>((res) => {
      releaseVerify = res
    })
    let enteredVerify!: () => void
    const verifyStarted = new Promise<void>((res) => {
      enteredVerify = res
    })
    const slowService = new AccountService({
      accounts: slowStore,
      hasher: {
        hashModern: (pw, opts) => baseHasher.hashModern(pw, opts),
        async verifyPassword(pw, stored) {
          enteredVerify()
          await verifyGate
          return baseHasher.verifyPassword(pw, stored)
        },
      },
      clock,
      sessions: slowSessions,
    })
    await slowService.register({ username: 'RaceUser', password: 'Password1' })
    const loginPromise = slowService.login({ username: 'RaceUser', password: 'Password1' })
    await verifyStarted
    const banPromise = slowService.banAccount('RaceUser', 'concurrent')
    releaseVerify()
    const racedLogin = await loginPromise
    await banPromise
    expect(await slowSessions.verifySession(racedLogin.sessionToken!)).toBeNull()

    // Unban restores login (re-ban first to test unban cleanly)
    await service.banAccount('[clan]Legacy', 'temp')
    const unbanned = await service.unbanAccount('[clan]Legacy')
    expect(unbanned.banned).toBe(false)
    expect(unbanned.banReason).toBeUndefined()
    expect((await service.login({ username: '[clan]Legacy', password: 'FreshPass9' })).account.username).toBe('[clan]Legacy')

    // Search & list never leak passwordHash
    const searchRes = await service.searchAccounts('leg')
    expect(searchRes.map((a) => a.username)).toEqual(['[clan]Legacy'])
    expect((await service.listAccounts()).map((a) => a.username)).toEqual(['[clan]Legacy', 'Alice'])
  })

  it('SessionService: 256-bit base64url tokens, TTL, revocation, and single-use UUIDv4 join tickets', async () => {
    const clock = createFakeClock(10_000)
    const random = createDeterministicRandom(99)
    const sessions = new SessionService({
      clock,
      random,
      sessionTtlMs: 5_000,
      joinTokenTtlMs: 30_000,
    })

    const s1 = await sessions.createSession('Bob')
    expect(s1.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(decodeBytesBase64(s1.token).byteLength).toBe(32)
    expect(s1.expiresAt).toBe(15_000)

    const updated = await sessions.setSelectedCharacter(s1.token, 'BobSorc')
    expect(updated.selectedCharName).toBe('BobSorc')

    // Single-use game join ticket
    const ticket = sessions.issueGameJoinToken({
      gameId: 7,
      gameName: 'BaalRun',
      charName: 'BobSorc',
      accountName: 'Bob',
    })
    expect(ticket.gameSessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(ticket.gameSessionIdBytes.byteLength).toBe(16)
    expect(ticket.gameToken).toBeGreaterThan(0)
    expect(ticket.playerData).toBeGreaterThan(0)

    // Mismatch check does NOT consume? Wait: rejects with INVALID_GAME_TICKET
    await expectDomainErrorCode(
      () => sessions.consumeGameJoinToken(ticket.gameSessionId, { gameId: 999 }),
      'INVALID_GAME_TICKET',
    )
    const consumed = sessions.consumeGameJoinToken(ticket.gameSessionId, {
      gameId: 7,
      gameToken: ticket.gameToken,
      charName: 'bobsorc',
      accountName: 'bob',
    })
    expect(consumed.gameSessionId).toBe(ticket.gameSessionId)
    // Second consume fails (single-use)
    await expectDomainErrorCode(
      () => sessions.consumeGameJoinToken(ticket.gameSessionId),
      'INVALID_GAME_TICKET',
    )

    // Expiry check
    const expiringTicket = sessions.issueGameJoinToken({
      gameId: 8,
      gameName: 'CowRun',
      charName: 'BobSorc',
      accountName: 'Bob',
      ttlMs: 1_000,
    })
    clock.advance(5_000)
    await expectDomainErrorCode(() => sessions.requireSession(s1.token), 'SESSION_EXPIRED')
    await expectDomainErrorCode(
      () => sessions.consumeGameJoinToken(expiringTicket.gameSessionId),
      'GAME_TICKET_EXPIRED',
    )

    // Sliding expiration, revokeAllForAccount, I8 TTL validation & no-resurrection on concurrent revoke
    await expectDomainErrorCode(
      () => new SessionService({ clock, random, sessionTtlMs: Number.NaN }),
      'BAD_REQUEST',
    )
    await expectDomainErrorCode(
      () => new SessionService({ clock, random, joinTokenTtlMs: 0 }),
      'BAD_REQUEST',
    )
    await expectDomainErrorCode(
      () =>
        sessions.issueGameJoinToken({
          gameId: 9,
          gameName: 'BadTtl',
          charName: 'BobSorc',
          accountName: 'Bob',
          ttlMs: -5,
        }),
      'BAD_REQUEST',
    )

    const sliding = new SessionService({ clock, random, sessionTtlMs: 1_000, slidingExpiration: true })
    const sa = await sliding.createSession('Carol')
    const sb = await sliding.createSession('Carol')
    clock.advance(800)
    const refreshed = await sliding.verifySession(sa.token)
    expect(refreshed?.expiresAt).toBe(clock.nowMs() + 1_000)
    // Concurrent verifySession + revokeSession cannot resurrect a revoked token
    await Promise.all([sliding.verifySession(sa.token), sliding.revokeSession(sa.token)])
    expect(await sliding.verifySession(sa.token)).toBeNull()
    const revoked = await sliding.revokeAllForAccount('carol')
    expect(revoked.revokedSessions).toBe(1)
    expect(await sliding.verifySession(sb.token)).toBeNull()
  })

  it('GameDirectoryService: filtering, roster, password, maxPlayers, levelDiff, and 1.13c mode rules', async () => {
    const clock = createFakeClock(100_000)
    const dir = new GameDirectoryService({ clock })
    const ft = unixSecondsToWindowsFileTime(1_700_000_000)

    const expScLadHell = {
      charName: 'Leader',
      accountName: 'A1',
      charClass: 1 as CharClassId,
      level: 85,
      statusFlags: 0x60, // Exp + Ladder
      progression: 10, // Hell unlocked
      playerInfoFileTime: ft,
    }
    const classicScNl = {
      charName: 'OldSchool',
      accountName: 'A2',
      charClass: 3 as CharClassId,
      level: 10,
      statusFlags: 0x00,
      progression: 0,
      playerInfoFileTime: ft,
    }
    const hcExpLad = {
      charName: 'IronMan',
      accountName: 'A3',
      charClass: 4 as CharClassId,
      level: 80,
      statusFlags: 0x64,
      progression: 10,
      playerInfoFileTime: ft,
    }
    const deadHc = { ...hcExpLad, charName: 'Ghost', statusFlags: 0x6c }

    // Rejects dead HC, locked difficulty, invalid difficulty, overlong password, and NaN level/levelDiff (I7/M6)
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'DeadGame', creator: deadHc }),
      'CHARACTER_DEAD',
    )
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'TooHard', difficulty: 2, creator: classicScNl }),
      'GAME_DIFFICULTY_LOCKED',
    )
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'BadDiff', difficulty: 9 as 0, creator: classicScNl }),
      'BAD_REQUEST',
    )
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'LongPw', password: 'p'.repeat(16), creator: classicScNl }),
      'BAD_REQUEST',
    )
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'NanDiff', levelDiff: Number.NaN, creator: classicScNl }),
      'BAD_REQUEST',
    )
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'NanLvl', creator: { ...classicScNl, level: Number.NaN } }),
      'BAD_REQUEST',
    )

    const g1 = dir.createGame({
      name: 'BaalRunOne',
      password: 'pw',
      description: 'fast tele',
      difficulty: 2,
      maxPlayers: 2,
      levelDiff: 10,
      creator: expScLadHell,
    })
    clock.advance(5_000)
    dir.createGame({
      name: 'TristWalk',
      description: 'classic fresh',
      difficulty: 0,
      creator: classicScNl,
    })

    // Duplicate case-insensitive name
    await expectDomainErrorCode(
      () => dir.createGame({ name: 'baalrunone', creator: expScLadHell }),
      'GAME_ALREADY_EXISTS',
    )

    // Filtering
    expect(dir.listGames({ filter: 'tele' }).map((g) => g.name)).toEqual(['BaalRunOne'])
    expect(dir.listGames({ expansion: false }).map((g) => g.name)).toEqual(['TristWalk'])
    expect(dir.listGames({ difficulty: 2, ladder: true }).map((g) => g.name)).toEqual(['BaalRunOne'])
    expect(dir.listGames({ includePassworded: false }).map((g) => g.name)).toEqual(['TristWalk'])

    // Join checks
    await expectDomainErrorCode(
      () => dir.assertCanJoin('BaalRunOne', { password: 'wrong', character: expScLadHell }),
      'GAME_WRONG_PASSWORD',
    )
    await expectDomainErrorCode(
      () => dir.assertCanJoin('BaalRunOne', { password: 'pw', character: classicScNl }),
      'GAME_EXPANSION_MISMATCH',
    )
    await expectDomainErrorCode(
      () =>
        dir.assertCanJoin('BaalRunOne', {
          password: 'pw',
          character: { ...expScLadHell, statusFlags: 0x20 },
        }),
      'GAME_LADDER_MISMATCH',
    )
    await expectDomainErrorCode(
      () => dir.assertCanJoin('BaalRunOne', { password: 'pw', character: hcExpLad }),
      'GAME_HARDCORE_MISMATCH',
    )
    await expectDomainErrorCode(
      () =>
        dir.assertCanJoin('BaalRunOne', {
          password: 'pw',
          character: { ...expScLadHell, progression: 5 },
        }),
      'GAME_DIFFICULTY_LOCKED',
    )
    await expectDomainErrorCode(
      () =>
        dir.assertCanJoin('BaalRunOne', {
          password: 'pw',
          character: { ...expScLadHell, level: 70 },
        }),
      'GAME_LEVEL_RESTRICTION',
    )
    await expectDomainErrorCode(
      () =>
        dir.assertCanJoin('BaalRunOne', {
          password: 'pw',
          character: { ...expScLadHell, level: Number.NaN },
        }),
      'BAD_REQUEST',
    )

    // Roster + full check + detail uptime
    dir.addPlayer(g1.gameId, { name: 'Leader', accountName: 'A1', charClass: 1, level: 85 })
    dir.addPlayer('baalrunone', { name: 'Helper', accountName: 'A4', charClass: 3, level: 88 })
    dir.updatePlayerLevel(g1.gameId, 'Leader', 86)
    await expectDomainErrorCode(
      () => dir.assertCanJoin('BaalRunOne', { password: 'pw', character: expScLadHell }),
      'GAME_FULL',
    )
    const detail = dir.getGameInfoDetail('BaalRunOne')
    expect(detail?.uptimeSec).toBe(5)
    expect(detail?.players.find((p) => p.name === 'Leader')?.level).toBe(86)
    dir.removePlayer(g1.gameId, 'Helper')
    expect(dir.getGameById(g1.gameId)?.players).toHaveLength(1)
    expect(dir.removeGame(g1.gameId)).toBe(true)
    expect(dir.size).toBe(1)
  })

  it('LadderService: 4 modes, SPEC §5.5 (level desc, exp desc, updatedAt asc, name asc) sorting, invalid class guard & removeEntry', async () => {
    const clock = createFakeClock(50_000)
    const seasonStart = unixSecondsToWindowsFileTime(1_600_000_000)
    const inSeason = unixSecondsToWindowsFileTime(1_700_000_000)
    const preSeason = unixSecondsToWindowsFileTime(1_500_000_000)
    const ladder = new LadderService({
      store: new InMemoryLadderStore(),
      clock,
      ladderSeasonStart: seasonStart,
    })

    // Non-ladder, pre-season, and invalid charClass (M5) are ignored
    expect(
      await ladder.updateFromKernel({
        charName: 'BadClass',
        charClass: 99,
        level: 50,
        experience: 1000,
        status: 0x60,
        playerInfo: inSeason,
      }),
    ).toBeNull()
    expect(
      await ladder.updateFromKernel({
        charName: 'NonLad',
        charClass: 1,
        level: 99,
        experience: 3_520_485_254,
        status: 0x20,
        playerInfo: inSeason,
      }),
    ).toBeNull()
    expect(
      await ladder.updateFromKernel({
        charName: 'OldSeason',
        charClass: 1,
        level: 99,
        experience: 3_520_485_254,
        status: 0x60,
        playerInfo: preSeason,
      }),
    ).toBeNull()

    // Insert across modes testing level desc -> exp desc -> updatedAt asc (first-to-99) -> name asc
    await ladder.updateFromKernel({ charName: 'FirstNinety', charClass: 1, level: 90, experience: 1000, status: 0x0f60, playerInfo: inSeason })
    clock.advance(1000)
    await ladder.updateFromKernel({ charName: 'AlphaLater', charClass: 1, level: 90, experience: 1000, status: 0x0a60, playerInfo: inSeason })
    await ladder.updateFromKernel({ charName: 'HigherLevel', charClass: 3, level: 91, experience: 500, status: 0x0f60, playerInfo: inSeason })
    await ladder.updateFromKernel({ charName: 'TopExp', charClass: 0, level: 95, experience: 5000, status: 0x0f60, playerInfo: inSeason })
    await ladder.updateFromKernel({ charName: 'HcHero', charClass: 4, level: 80, experience: 900, status: 0x0f64, playerInfo: inSeason })
    await ladder.updateFromKernel({ charName: 'ClSc', charClass: 2, level: 70, experience: 800, status: 0x0c40, playerInfo: inSeason })
    await ladder.updateFromKernel({ charName: 'ClHc', charClass: 3, level: 60, experience: 700, status: 0x0c44, playerInfo: inSeason })

    const scExp = await ladder.query({ mode: 'sc_exp' })
    expect(scExp.total).toBe(4)
    expect(scExp.entries.map((e) => `${e.rank}:${e.name}`)).toEqual([
      '1:TopExp',
      '2:HigherLevel',
      '3:FirstNinety',
      '4:AlphaLater',
    ])
    expect(scExp.entries[0]!.title).toBe('Matriarch')
    expect(scExp.entries[1]!.title).toBe('Patriarch')
    expect(scExp.entries[3]!.title).toBe('Champion')

    // Pagination + class filter + removeEntry (M5)
    const paged = await ladder.query({ mode: 'sc_exp', offset: 1, limit: 2 })
    expect(paged.total).toBe(4)
    expect(paged.entries.map((e) => `${e.rank}:${e.name}`)).toEqual(['2:HigherLevel', '3:FirstNinety'])
    const sorcsOnly = await ladder.query({ mode: 'sc_exp', charClass: 1 })
    expect(sorcsOnly.total).toBe(2)
    expect(sorcsOnly.entries.map((e) => e.name)).toEqual(['FirstNinety', 'AlphaLater'])
    expect(await ladder.removeEntry('AlphaLater', 'sc_exp')).toBe(1)
    expect((await ladder.query({ mode: 'sc_exp' })).total).toBe(3)

    // Remaining 3 modes
    expect((await ladder.query({ mode: 'hc_exp' })).entries[0]?.title).toBe('Guardian')
    expect((await ladder.query({ mode: 'sc_classic' })).entries[0]?.title).toBe('Baron')
    expect((await ladder.query({ mode: 'hc_classic' })).entries[0]?.title).toBe('King')
  })

  it('ChatChannelService: join/leave/list, say, whisper, emote, broadcasts, and slash commands', () => {
    const chat = new ChatChannelService()
    const c1 = chat.connect('Alice', { charName: 'IceSorc' })
    expect(c1.map((d) => d.event.kind)).toEqual(['channel', 'showUser'])
    expect(c1[0]!.event.eventId).toBe(CHAT_EVENT_IDS.channel)
    expect(c1[0]!.event.text).toBe('Diablo II')

    const c2 = chat.connect('Bob', { charName: 'HammerPal' })
    expect(c2.filter((d) => d.targetAccount === 'Alice').map((d) => d.event.kind)).toEqual(['join'])
    expect(chat.listUsers('Diablo II').map((u) => u.accountName)).toEqual(['Bob', 'Alice'])

    // Say (BNCS EID_TALK excludes sender!) + /me emote
    const talked = chat.say('Alice', 'hello sanctuary')
    expect(talked).toHaveLength(1)
    expect(talked[0]!.targetAccount).toBe('Bob')
    expect(talked[0]!.event).toMatchObject({ kind: 'talk', eventId: 0x05, username: 'IceSorc', text: 'hello sanctuary' })
    const emoted = chat.handleCommand('Alice', '/me waves')
    expect(emoted).toHaveLength(2)
    expect(emoted[0]!.event).toMatchObject({ kind: 'emote', eventId: 0x17, text: 'waves' })

    // Strict *account lookup does NOT match charName (M3)
    const strictMiss = chat.handleCommand('Alice', '/w *HammerPal hi')
    expect(strictMiss[0]!.event.kind).toBe('error')

    // /w + /away + /dnd + *account lookup
    chat.handleCommand('Bob', '/away brb coffee')
    const whisp = chat.handleCommand('Alice', '/w *bob trade shako?')
    expect(whisp.find((d) => d.targetAccount === 'Bob')?.event).toMatchObject({
      kind: 'whisper',
      username: 'IceSorc',
      text: 'trade shako?',
    })
    expect(whisp.find((d) => d.targetAccount === 'Alice' && d.event.kind === 'whisperSent')?.event.text).toBe('trade shako?')
    expect(whisp.find((d) => d.targetAccount === 'Alice' && d.event.kind === 'info')?.event.text).toContain('brb coffee')

    chat.handleCommand('Bob', '/dnd bossing')
    const blocked = chat.handleCommand('Alice', '/msg HammerPal ping')
    expect(blocked).toHaveLength(1)
    expect(blocked[0]!.targetAccount).toBe('Alice')
    expect(blocked[0]!.event.text).toContain('bossing')

    // /j join channel, /who, /users, /whoami, /help, unknown command
    const moved = chat.handleCommand('Bob', '/j Trade')
    expect(moved.find((d) => d.targetAccount === 'Alice')?.event.kind).toBe('leave')
    expect(chat.getUserChannel('Bob')).toBe('Trade')
    expect(chat.handleCommand('Alice', '/who Trade')[0]!.event.text).toContain('HammerPal')
    expect(chat.handleCommand('Alice', '/users')[0]!.event.text).toContain('IceSorc')
    expect(chat.handleCommand('Alice', '/whoami')[0]!.event.text).toContain('IceSorc (*Alice)')
    expect(chat.handleCommand('Alice', '/help')[0]!.event.text).toContain('/whisper'.slice(0, 2))
    expect(chat.handleCommand('Alice', '/nosuch')[0]!.event.kind).toBe('error')

    // Broadcast channel vs global
    expect(chat.broadcastChannel('Trade', 'trade notice')).toHaveLength(1)
    expect(chat.broadcastGlobal('reboot in 5m')).toHaveLength(2)
    expect(chat.disconnect('Alice')).toEqual([])
    expect(chat.userCount).toBe(1)
  })

  it('CharacterService: naming rule, cap, select, delete/upgrade lock guards, and import/export', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    const random = createDeterministicRandom(7)
    const charStore = new InMemoryCharacterStore()
    const lockStore = new InMemoryCharacterLockStore()
    const sessions = new SessionService({ clock, random })
    const chars = new CharacterService({
      characters: charStore,
      locks: lockStore,
      clock,
      random,
      maxCharsPerAccount: 2,
      sessions,
    })

    // Exact 0x6FC4A110 naming rules
    for (const bad of ['', 'Hero1', '-Lead', 'Trail_', 'Two-Sep_X', 'Has Space', 'SixteenLettersXX']) {
      await expectDomainErrorCode(
        () => chars.createCharacter('AcctA', { name: bad, classId: 1 }),
        'INVALID_CHARACTER_NAME',
      )
    }

    const classic = await chars.createCharacter('AcctA', {
      name: 'Classic-Pal',
      classId: 3,
      expansion: false,
      hardcore: false,
      ladder: true,
    })
    expect(classic.summary.expansion).toBe(false)
    expect(classic.summary.ladder).toBe(true)
    expect(classic.summary.equipmentGraphics.byteLength).toBe(9)
    expect(classic.summary.rawStatString.byteLength).toBe(33)
    expect(decodeBytesBase64(classic.summaryJson.equipmentGraphics).byteLength).toBe(9)
    expect(decodeBytesBase64(classic.summaryJson.rawStatString).byteLength).toBe(33)

    // Duplicate & account cap
    await expectDomainErrorCode(
      () => chars.createCharacter('AcctB', { name: 'classic-pal', classId: 0 }),
      'CHARACTER_ALREADY_EXISTS',
    )
    await chars.createCharacter('AcctA', { name: 'SecondHero', classId: 0, expansion: true })
    await expectDomainErrorCode(
      () => chars.createCharacter('AcctA', { name: 'ThirdHero', classId: 1 }),
      'CHARACTER_LIMIT_REACHED',
    )

    // Select updates session
    const sess = await sessions.createSession('AcctA')
    await chars.selectCharacter('AcctA', 'Classic-Pal', sess.token)
    expect((await sessions.verifySession(sess.token))?.selectedCharName).toBe('Classic-Pal')

    // Lock prevents delete, upgrade, and unauthenticated import
    await lockStore.acquireCharLock('Classic-Pal', {
      accountName: 'AcctA',
      state: 'ingame',
      bootId: 'boot-1',
      lockToken: 'tok-game',
      acquiredAt: clock.nowMs(),
      gameId: 1,
    })
    await expectDomainErrorCode(() => chars.deleteCharacter('AcctA', 'Classic-Pal'), 'CHARACTER_LOCKED')
    await expectDomainErrorCode(() => chars.upgradeCharacter('AcctA', 'Classic-Pal'), 'CHARACTER_LOCKED')
    await expectDomainErrorCode(() => chars.importD2s('Classic-Pal', classic.d2sBytes), 'CHARACTER_LOCKED')

    // Transition to admin_maintenance allows import with matching token
    await lockStore.transitionCharLock('Classic-Pal', 'tok-game', {
      state: 'admin_maintenance',
      lockToken: 'tok-admin',
    })
    const decoded = readD2s(classic.d2sBytes)
    const leveled = writeD2sSave113c({
      ...decoded,
      level: 5,
      attributes: { ...decoded.attributes, level: 5, experience: 12_345 },
    })
    const imported = await chars.importD2s('Classic-Pal', leveled, { adminLockToken: 'tok-admin' })
    expect(imported.summary.level).toBe(5)
    expect(imported.backupVersionId).not.toBeNull()
    await lockStore.releaseCharLock('Classic-Pal', 'tok-admin')

    // Upgrade Classic -> Expansion adds jf/kf tail and sets bit 0x20
    const upgraded = await chars.upgradeCharacter('AcctA', 'Classic-Pal')
    expect(upgraded.summary.expansion).toBe(true)
    expect(upgraded.summary.ladder).toBe(true)
    expect(upgraded.d2sBytes.byteLength).toBe(leveled.byteLength + 5) // 'jf' (2) + 'kf\0' (3)
    expect(verifyD2sChecksum(upgraded.d2sBytes)).toBe(true)
    await expectDomainErrorCode(
      () => chars.upgradeCharacter('AcctA', 'Classic-Pal'),
      'CHARACTER_ALREADY_EXPANSION',
    )

    // Non-owner forbidden; M7 lock-guarded restoreBackup; owner delete clears backups
    const preUpgradeBackups = await chars.listBackups('Classic-Pal')
    expect(preUpgradeBackups.length).toBeGreaterThanOrEqual(2)
    const restored = await chars.restoreBackup('Classic-Pal', preUpgradeBackups[preUpgradeBackups.length - 1]!.versionId)
    expect(restored.summary.level).toBe(1)
    await expectDomainErrorCode(() => chars.deleteCharacter('AcctB', 'SecondHero'), 'FORBIDDEN')
    expect(await chars.deleteCharacter('AcctA', 'SecondHero')).toBe(true)
    expect(await chars.getCharacter('SecondHero')).toBeNull()
    expect(await chars.listBackups('SecondHero')).toEqual([])
  })

  it('AccountService.changePassword: scrypt-v1, validation, opaque errors, legacy xsha1-v1 direct upgrade, and session revocation', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    const random = createDeterministicRandom(2204)
    const accountsStore = new InMemoryAccountStore()
    const sessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
    const service = new AccountService({
      accounts: accountsStore,
      hasher: createFakeHasher(),
      clock,
      sessions,
    })

    const fakeXsha1Hex = (pw: string): string => {
      const lower = pw.toLowerCase()
      let h = ''
      for (let i = 0; i < lower.length; i++) h += (lower.charCodeAt(i) & 0xff).toString(16).padStart(2, '0')
      return h.padEnd(40, '0')
    }

    // 1. Standard scrypt-v1 account with 3 active sessions + 1 pending game join token
    await service.register({ username: 'HeroMain', password: 'OldPassword1' })
    const loginA = await service.login({ username: 'HeroMain', password: 'OldPassword1' })
    const loginB = await service.login({ username: 'HeroMain', password: 'OldPassword1' })
    const loginC = await service.login({ username: 'HeroMain', password: 'OldPassword1' })
    const ticketKeep = sessions.issueGameJoinToken({
      gameId: 11,
      gameName: 'KeepGame',
      charName: 'SorcA',
      accountName: 'HeroMain',
    })
    const hashBefore = (await accountsStore.getByUsername('HeroMain'))!.passwordHash

    // 1a. Wrong / empty / oversized / NUL currentPassword -> opaque 401 INVALID_CREDENTIALS (zero leak, state untouched)
    for (const badCurrent of ['WrongPass99', 'oldpassword1', '', 'x'.repeat(129), 'Old\0Password1']) {
      const err = await expectDomainErrorCode(
        () =>
          service.changePassword({
            username: 'HeroMain',
            currentPassword: badCurrent,
            newPassword: 'BrandNewPass2',
            currentSessionToken: loginA.sessionToken!,
          }),
        'INVALID_CREDENTIALS',
      )
      expect(err.httpStatus).toBe(401)
      expect(err.message).toBe('Invalid current password')
      expect(err.message).not.toMatch(/scrypt|xsha1|salt|hash|legacy/i)
    }
    // Non-string currentPassword -> 400 BAD_REQUEST
    const badTypeErr = await expectDomainErrorCode(
      () =>
        service.changePassword({
          username: 'HeroMain',
          currentPassword: 12345 as unknown as string,
          newPassword: 'BrandNewPass2',
          currentSessionToken: loginA.sessionToken!,
        }),
      'BAD_REQUEST',
    )
    expect(badTypeErr.httpStatus).toBe(400)

    // 1b. Invalid newPassword (<3, >128, NUL, identical to currentPassword, non-string) -> 400 INVALID_PASSWORD
    for (const badNew of ['ab', 'y'.repeat(129), 'Bad\0Pass', 'OldPassword1', 999 as unknown as string]) {
      const err = await expectDomainErrorCode(
        () =>
          service.changePassword({
            username: 'HeroMain',
            currentPassword: 'OldPassword1',
            newPassword: badNew,
            currentSessionToken: loginA.sessionToken!,
          }),
        'INVALID_PASSWORD',
      )
      expect(err.httpStatus).toBe(400)
    }
    // Stored hash and all 3 sessions remain untouched after all rejected attempts
    expect((await accountsStore.getByUsername('HeroMain'))!.passwordHash).toEqual(hashBefore)
    expect(await sessions.verifySession(loginA.sessionToken!)).not.toBeNull()
    expect(await sessions.verifySession(loginB.sessionToken!)).not.toBeNull()
    expect(await sessions.verifySession(loginC.sessionToken!)).not.toBeNull()

    // 1c. Invalid/unknown account -> 404 ACCOUNT_NOT_FOUND
    for (const missingUser of ['NoSuchUser', 'bad name!']) {
      const err = await expectDomainErrorCode(
        () =>
          service.changePassword({
            username: missingUser,
            currentPassword: 'OldPassword1',
            newPassword: 'BrandNewPass2',
          }),
        'ACCOUNT_NOT_FOUND',
      )
      expect(err.httpStatus).toBe(404)
    }

    // 1d. Valid password change with default keepCurrentSession (true)
    clock.advance(2_000)
    const changeKeep = await service.changePassword({
      username: 'heromain',
      currentPassword: 'OldPassword1',
      newPassword: 'NewCasePass2',
      currentSessionToken: loginA.sessionToken!,
    })
    expect(changeKeep.account.username).toBe('HeroMain')
    expect('passwordHash' in changeKeep.account).toBe(false)
    expect(changeKeep.upgradedFromLegacyHash).toBe(false)
    expect(changeKeep.revokedSessions).toBe(2)
    expect(changeKeep.revokedJoinTokens).toBe(0)
    expect(changeKeep.currentSessionRevoked).toBe(false)

    const updatedRec = (await accountsStore.getByUsername('HeroMain'))!
    expect(updatedRec.passwordUpgradedAt).toBe(clock.nowMs())
    expect(updatedRec.passwordHash.scheme).toBe('scrypt-v1')
    if (updatedRec.passwordHash.scheme === 'scrypt-v1') {
      expect(updatedRec.passwordHash.caseInsensitiveLegacy).toBe(false)
    }
    // Current token preserved; other tokens revoked; pending join token remains intact while current session kept
    expect(await sessions.verifySession(loginA.sessionToken!)).not.toBeNull()
    expect(await sessions.verifySession(loginB.sessionToken!)).toBeNull()
    expect(await sessions.verifySession(loginC.sessionToken!)).toBeNull()
    expect(sessions.listPendingJoinTokens().some((t) => t.gameSessionId === ticketKeep.gameSessionId)).toBe(true)

    // Old password & wrong-case new password rejected; exact-case new password accepted
    await expectDomainErrorCode(
      () => service.login({ username: 'HeroMain', password: 'OldPassword1' }),
      'INVALID_CREDENTIALS',
    )
    await expectDomainErrorCode(
      () => service.login({ username: 'HeroMain', password: 'newcasepass2' }),
      'INVALID_CREDENTIALS',
    )
    const loginAfterKeep = await service.login({ username: 'HeroMain', password: 'NewCasePass2' })
    expect(loginAfterKeep.sessionToken).toBeDefined()

    // 1e. Mismatched-account currentSessionToken & revoked currentSessionToken rejected inside lock
    await service.register({ username: 'OtherUser', password: 'OtherPassword1' })
    const otherLogin = await service.login({ username: 'OtherUser', password: 'OtherPassword1' })
    await expectDomainErrorCode(
      () =>
        service.changePassword({
          username: 'HeroMain',
          currentPassword: 'NewCasePass2',
          newPassword: 'ThirdPassword3',
          currentSessionToken: otherLogin.sessionToken!,
        }),
      'UNAUTHENTICATED',
    )
    await expectDomainErrorCode(
      () =>
        service.changePassword({
          username: 'HeroMain',
          currentPassword: 'NewCasePass2',
          newPassword: 'ThirdPassword3',
          currentSessionToken: loginB.sessionToken!,
        }),
      'UNAUTHENTICATED',
    )

    // 1f. keepCurrentSession: false revokes ALL sessions (including current) and pending join tokens
    clock.advance(1_000)
    const changeAll = await service.changePassword({
      username: 'HeroMain',
      currentPassword: 'NewCasePass2',
      newPassword: 'RevokeAllPass3',
      currentSessionToken: loginA.sessionToken!,
      keepCurrentSession: false,
    })
    expect(changeAll.revokedSessions).toBe(2) // loginA + loginAfterKeep
    expect(changeAll.revokedJoinTokens).toBe(1) // ticketKeep
    expect(changeAll.currentSessionRevoked).toBe(true)
    expect(await sessions.verifySession(loginA.sessionToken!)).toBeNull()
    expect(await sessions.verifySession(loginAfterKeep.sessionToken!)).toBeNull()
    await expectDomainErrorCode(
      () => sessions.consumeGameJoinToken(ticketKeep.gameSessionId),
      'INVALID_GAME_TICKET',
    )

    // 2. Legacy xsha1-v1 direct upgrade (case-insensitive old -> case-sensitive scrypt-v1) + case-only change
    await accountsStore.create({
      username: '[clan]XshaHero',
      passwordHash: { scheme: 'xsha1-v1', hex: fakeXsha1Hex('legacypw') },
      banned: false,
      createdAt: 1000,
    })
    const legacySessA = await sessions.createSession('[clan]XshaHero')
    const legacySessB = await sessions.createSession('[clan]XshaHero')
    clock.advance(500)
    const legacyUp = await service.changePassword({
      username: '[clan]xshahero',
      currentPassword: 'LegacyPW',
      newPassword: 'StrictNew99',
      currentSessionToken: legacySessA.token,
    })
    expect(legacyUp.upgradedFromLegacyHash).toBe(true)
    expect(legacyUp.revokedSessions).toBe(1)
    expect(legacyUp.currentSessionRevoked).toBe(false)
    const legacyRec = (await accountsStore.getByUsername('[clan]XshaHero'))!
    expect(legacyRec.passwordHash.scheme).toBe('scrypt-v1')
    expect(legacyRec.passwordUpgradedAt).toBe(clock.nowMs())
    if (legacyRec.passwordHash.scheme === 'scrypt-v1') {
      expect(legacyRec.passwordHash.caseInsensitiveLegacy).toBe(false)
    }
    expect(await sessions.verifySession(legacySessA.token)).not.toBeNull()
    expect(await sessions.verifySession(legacySessB.token)).toBeNull()
    await expectDomainErrorCode(
      () => service.login({ username: '[clan]XshaHero', password: 'strictnew99' }),
      'INVALID_CREDENTIALS',
    )
    expect((await service.login({ username: '[clan]XshaHero', password: 'StrictNew99' })).sessionToken).toBeDefined()

    // Case-only password change on legacy xsha1-v1 ('legacypw' -> 'LegacyPW') is allowed & locks case
    await accountsStore.create({
      username: 'CaseOnlyLegacy',
      passwordHash: { scheme: 'xsha1-v1', hex: fakeXsha1Hex('legacypw') },
      banned: false,
      createdAt: 1000,
    })
    const caseOnlyRes = await service.changePassword({
      username: 'CaseOnlyLegacy',
      currentPassword: 'legacypw',
      newPassword: 'LegacyPW',
    })
    expect(caseOnlyRes.upgradedFromLegacyHash).toBe(true)
    await expectDomainErrorCode(
      () => service.login({ username: 'CaseOnlyLegacy', password: 'legacypw' }),
      'INVALID_CREDENTIALS',
    )
    expect((await service.login({ username: 'CaseOnlyLegacy', password: 'LegacyPW' })).sessionToken).toBeDefined()

    // 3. Previously login-migrated scrypt-v1 (caseInsensitiveLegacy: true) clears flag on changePassword
    await accountsStore.create({
      username: 'MigratedLegacy',
      passwordHash: { scheme: 'xsha1-v1', hex: fakeXsha1Hex('migratedpw') },
      banned: false,
      createdAt: 1000,
    })
    const migLogin = await service.login({ username: 'MigratedLegacy', password: 'MigratedPW' })
    expect(migLogin.upgradedFromLegacyHash).toBe(true)
    const migBefore = (await accountsStore.getByUsername('MigratedLegacy'))!
    if (migBefore.passwordHash.scheme === 'scrypt-v1') {
      expect(migBefore.passwordHash.caseInsensitiveLegacy).toBe(true)
    }
    const migChange = await service.changePassword({
      username: 'MigratedLegacy',
      currentPassword: 'MIGRATEDPW',
      newPassword: 'StrictAfterMig1',
      currentSessionToken: migLogin.sessionToken!,
    })
    expect(migChange.upgradedFromLegacyHash).toBe(false)
    const migAfter = (await accountsStore.getByUsername('MigratedLegacy'))!
    if (migAfter.passwordHash.scheme === 'scrypt-v1') {
      expect(migAfter.passwordHash.caseInsensitiveLegacy).toBe(false)
    }
    await expectDomainErrorCode(
      () => service.login({ username: 'MigratedLegacy', password: 'strictaftermig1' }),
      'INVALID_CREDENTIALS',
    )
    expect((await service.login({ username: 'MigratedLegacy', password: 'StrictAfterMig1' })).sessionToken).toBeDefined()

    // 4. Banned account -> 403 ACCOUNT_BANNED
    await service.banAccount('HeroMain', 'compromised')
    const banErr = await expectDomainErrorCode(
      () =>
        service.changePassword({
          username: 'HeroMain',
          currentPassword: 'RevokeAllPass3',
          newPassword: 'BlockedNew4',
        }),
      'ACCOUNT_BANNED',
    )
    expect(banErr.httpStatus).toBe(403)
    expect(banErr.message).toContain('compromised')

    // 5. Expired currentSessionToken -> 401 SESSION_EXPIRED
    const expLogin = await service.login({ username: 'OtherUser', password: 'OtherPassword1' })
    clock.advance(60_001)
    const expErr = await expectDomainErrorCode(
      () =>
        service.changePassword({
          username: 'OtherUser',
          currentPassword: 'OtherPassword1',
          newPassword: 'AfterExpPass2',
          currentSessionToken: expLogin.sessionToken!,
        }),
      'SESSION_EXPIRED',
    )
    expect(expErr.httpStatus).toBe(401)

    // 6. Isolated AccountService without SessionService returns 0 revocations & currentSessionRevoked: false
    const isolatedStore = new InMemoryAccountStore()
    const isolatedSvc = new AccountService({
      accounts: isolatedStore,
      hasher: createFakeHasher(),
      clock,
    })
    await isolatedSvc.register({ username: 'SoloUser', password: 'SoloPassword1' })
    const soloRes = await isolatedSvc.changePassword({
      username: 'SoloUser',
      currentPassword: 'SoloPassword1',
      newPassword: 'SoloPassword2',
      keepCurrentSession: false,
    })
    expect(soloRes.revokedSessions).toBe(0)
    expect(soloRes.revokedJoinTokens).toBe(0)
    expect(soloRes.currentSessionRevoked).toBe(false)

    // 7. revokeOtherSessionsForAccount with empty keepToken delegates to revokeAllForAccount
    const fallbackSess = await sessions.createSession('FallbackUser')
    const fallbackTicket = sessions.issueGameJoinToken({
      gameId: 77,
      gameName: 'EmptyKeepGame',
      charName: 'Barb',
      accountName: 'FallbackUser',
    })
    const fallbackRes = await sessions.revokeOtherSessionsForAccount('FallbackUser', '')
    expect(fallbackRes.revokedSessions).toBe(1)
    expect(fallbackRes.revokedJoinTokens).toBe(1)
    expect(await sessions.verifySession(fallbackSess.token)).toBeNull()
    await expectDomainErrorCode(
      () => sessions.consumeGameJoinToken(fallbackTicket.gameSessionId),
      'INVALID_GAME_TICKET',
    )
  })

  it('AccountService.changePassword & SessionService.revokeOtherSessionsForAccount concurrency races', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    const random = createDeterministicRandom(2205)

    // 1. Concurrent changePassword from two sessions (tokenA: P1->P2, tokenB: P1->P3) serializes cleanly
    {
      const store = new InMemoryAccountStore()
      const sessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
      const baseHasher = createFakeHasher()
      let releaseFirstVerify!: () => void
      const firstVerifyGate = new Promise<void>((res) => {
        releaseFirstVerify = res
      })
      let onFirstVerifyEntered!: () => void
      const firstVerifyStarted = new Promise<void>((res) => {
        onFirstVerifyEntered = res
      })
      let verifyCalls = 0
      const service = new AccountService({
        accounts: store,
        hasher: {
          hashModern: (pw, opts) => baseHasher.hashModern(pw, opts),
          async verifyPassword(pw, stored) {
            verifyCalls++
            if (verifyCalls === 1) {
              onFirstVerifyEntered()
              await firstVerifyGate
            }
            return baseHasher.verifyPassword(pw, stored)
          },
        },
        clock,
        sessions,
      })

      await service.register({ username: 'DualRace', password: 'InitPassword1' })
      const sessA = await sessions.createSession('DualRace')
      const sessB = await sessions.createSession('DualRace')

      const pA = service.changePassword({
        username: 'DualRace',
        currentPassword: 'InitPassword1',
        newPassword: 'WinnerPassA2',
        currentSessionToken: sessA.token,
      })
      await firstVerifyStarted
      const pB = service.changePassword({
        username: 'DualRace',
        currentPassword: 'InitPassword1',
        newPassword: 'LoserPassB3',
        currentSessionToken: sessB.token,
      })
      releaseFirstVerify()

      const settled = await Promise.allSettled([pA, pB])
      expect(settled[0]!.status).toBe('fulfilled')
      expect(settled[1]!.status).toBe('rejected')
      if (settled[1]!.status === 'rejected') {
        expect(settled[1]!.reason).toBeInstanceOf(RealmDomainError)
        expect(['UNAUTHENTICATED', 'INVALID_CREDENTIALS']).toContain(
          (settled[1]!.reason as RealmDomainError).code,
        )
      }
      expect(await sessions.verifySession(sessA.token)).not.toBeNull()
      expect(await sessions.verifySession(sessB.token)).toBeNull()
      expect((await service.login({ username: 'DualRace', password: 'WinnerPassA2' })).sessionToken).toBeDefined()
    }

    // 2. Concurrent changePassword vs banAccount never leaves a live session on a banned account
    {
      const store = new InMemoryAccountStore()
      const sessions = new SessionService({ clock, random, sessionTtlMs: 60_000 })
      const baseHasher = createFakeHasher()
      let releaseVerify!: () => void
      const verifyGate = new Promise<void>((res) => {
        releaseVerify = res
      })
      let onEntered!: () => void
      const entered = new Promise<void>((res) => {
        onEntered = res
      })
      const service = new AccountService({
        accounts: store,
        hasher: {
          hashModern: (pw, opts) => baseHasher.hashModern(pw, opts),
          async verifyPassword(pw, stored) {
            onEntered()
            await verifyGate
            return baseHasher.verifyPassword(pw, stored)
          },
        },
        clock,
        sessions,
      })

      await service.register({ username: 'BanRace', password: 'InitPassword1' })
      const sess = await sessions.createSession('BanRace')
      const cpPromise = service.changePassword({
        username: 'BanRace',
        currentPassword: 'InitPassword1',
        newPassword: 'AfterBanTry2',
        currentSessionToken: sess.token,
        keepCurrentSession: true,
      })
      await entered
      const banPromise = service.banAccount('BanRace', 'abuse')
      releaseVerify()

      await Promise.allSettled([cpPromise, banPromise])
      expect((await store.getByUsername('BanRace'))?.banned).toBe(true)
      expect(await sessions.verifySession(sess.token)).toBeNull()
    }

    // 3. SessionService.revokeOtherSessionsForAccount vs verifySession/requireSession/setSelectedCharacter
    //    for BOTH slidingExpiration: true and slidingExpiration: false (no resurrection, keepToken unaffected)
    for (const slidingExpiration of [false, true] as const) {
      const backing = new InMemorySessionStore()
      let pausedGetToken: string | null = null
      let pausedSetToken: string | null = null
      let releasePause!: () => void
      let pauseGate: Promise<void> | null = null
      let notifyPaused: (() => void) | null = null
      const wrappedStore: SessionStore = {
        async get(token: string): Promise<RealmSessionRecord | null> {
          const rec = await backing.get(token)
          if (pausedGetToken !== null && token === pausedGetToken && pauseGate !== null) {
            pausedGetToken = null
            notifyPaused?.()
            await pauseGate
          }
          return rec
        },
        async set(record: RealmSessionRecord): Promise<void> {
          await backing.set(record)
          if (pausedSetToken !== null && record.token === pausedSetToken && pauseGate !== null) {
            pausedSetToken = null
            notifyPaused?.()
            await pauseGate
          }
        },
        delete: (token) => backing.delete(token),
        deleteAllForAccount: (acct) => backing.deleteAllForAccount(acct),
        listByAccount: (acct) => backing.listByAccount(acct),
        pruneExpired: (nowMs) => backing.pruneExpired(nowMs),
      }
      const sessSvc = new SessionService({
        store: wrappedStore,
        clock,
        random,
        sessionTtlMs: 30_000,
        slidingExpiration,
      })

      const keep = await sessSvc.createSession('SlideUser')
      const victim1 = await sessSvc.createSession('SlideUser')
      const victim2 = await sessSvc.createSession('SlideUser')

      // Pause verifySession(victim2) right inside store.get(), then start revokeOtherSessionsForAccount.
      // Because revokingTokenCounts is marked upfront for ALL targets, victim2 must return null and never resurrect,
      // while concurrent ops on keepToken must continue succeeding!
      pauseGate = new Promise<void>((res) => {
        releasePause = res
      })
      const pausedReady = new Promise<void>((res) => {
        notifyPaused = res
      })
      pausedGetToken = victim2.token

      const verifyVictim2Promise = sessSvc.verifySession(victim2.token)
      await pausedReady

      const revokePromise = sessSvc.revokeOtherSessionsForAccount('SlideUser', keep.token)
      await Promise.resolve()
      await Promise.resolve()

      // Concurrent operations on keepToken must NOT be falsely aborted
      const keepVerify = await sessSvc.verifySession(keep.token)
      expect(keepVerify?.token).toBe(keep.token)
      const keepSelected = await sessSvc.setSelectedCharacter(keep.token, 'KeepHero')
      expect(keepSelected.selectedCharName).toBe('KeepHero')

      releasePause()
      const victim2Result = await verifyVictim2Promise
      const revokeResult = await revokePromise

      expect(victim2Result).toBeNull()
      expect(revokeResult.revokedSessions).toBe(2)
      expect(revokeResult.revokedJoinTokens).toBe(0)
      expect(await sessSvc.verifySession(victim1.token)).toBeNull()
      expect(await sessSvc.verifySession(victim2.token)).toBeNull()
      expect((await sessSvc.requireSession(keep.token)).selectedCharName).toBe('KeepHero')

      // Test setSelectedCharacter racing with revokeOtherSessionsForAccount (paused during store.set)
      const victim3 = await sessSvc.createSession('SlideUser')
      pauseGate = new Promise<void>((res) => {
        releasePause = res
      })
      const pausedReady3 = new Promise<void>((res) => {
        notifyPaused = res
      })
      pausedSetToken = victim3.token

      const selVictim3Promise = sessSvc.setSelectedCharacter(victim3.token, 'StaleChar')
      await pausedReady3
      const revoke3Promise = sessSvc.revokeOtherSessionsForAccount('SlideUser', keep.token)
      await Promise.resolve()
      await Promise.resolve()
      releasePause()

      await expectDomainErrorCode(() => selVictim3Promise, 'UNAUTHENTICATED')
      expect((await revoke3Promise).revokedSessions).toBe(1)
      expect(await sessSvc.verifySession(victim3.token)).toBeNull()
      expect((await sessSvc.verifySession(keep.token))?.selectedCharName).toBe('KeepHero')

      // Test requireSession racing with revokeOtherSessionsForAccount (paused during store.get)
      const victim4 = await sessSvc.createSession('SlideUser')
      pauseGate = new Promise<void>((res) => {
        releasePause = res
      })
      const pausedReady4 = new Promise<void>((res) => {
        notifyPaused = res
      })
      pausedGetToken = victim4.token

      const reqVictim4Promise = sessSvc.requireSession(victim4.token)
      await pausedReady4
      const revoke4Promise = sessSvc.revokeOtherSessionsForAccount('SlideUser', keep.token)
      await Promise.resolve()
      await Promise.resolve()
      releasePause()

      await expectDomainErrorCode(() => reqVictim4Promise, 'UNAUTHENTICATED')
      expect((await revoke4Promise).revokedSessions).toBe(1)
      expect(await sessSvc.verifySession(victim4.token)).toBeNull()
      expect((await sessSvc.verifySession(keep.token))?.selectedCharName).toBe('KeepHero')
    }
  })
})

describe('Full 56-Combo Starter .d2s Kernel-Load Matrix (7 classes × Classic/Exp × SC/HC × Ladder/NL)', () => {
  let drlgBundleData: DrlgBundleData113c

  beforeAll(async () => {
    const resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 0, areaId: 1, difficulty: 0, mapSeed: 0x12345678 })
    if (resolved?.drlgBundleData === undefined) {
      throw new Error('Expected drlgBundleData from shared bootstrap resolver')
    }
    drlgBundleData = resolved.drlgBundleData
  })

  it('creates all 56 class×mode combos and loads every single one cleanly into D2gsKernelBridge113c.createEmptyRealmGame', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    const random = createDeterministicRandom(1337)
    const chars = new CharacterService({
      characters: new InMemoryCharacterStore(),
      locks: new InMemoryCharacterLockStore(),
      clock,
      random,
      maxCharsPerAccount: 64,
    })

    const CLASS_TAGS: readonly string[] = ['Ama', 'Sor', 'Nec', 'Pal', 'Bar', 'Dru', 'Ass']
    const TOKEN = 0x11223344
    const PLAYER_DATA = 0x55667788

    const modeCombos: ReadonlyArray<{
      readonly tag: string
      readonly expansion: boolean
      readonly hardcore: boolean
      readonly ladder: boolean
    }> = [
      { tag: 'ClScNl', expansion: false, hardcore: false, ladder: false },
      { tag: 'ClScLd', expansion: false, hardcore: false, ladder: true },
      { tag: 'ClHcNl', expansion: false, hardcore: true, ladder: false },
      { tag: 'ClHcLd', expansion: false, hardcore: true, ladder: true },
      { tag: 'ExScNl', expansion: true, hardcore: false, ladder: false },
      { tag: 'ExScLd', expansion: true, hardcore: false, ladder: true },
      { tag: 'ExHcNl', expansion: true, hardcore: true, ladder: false },
      { tag: 'ExHcLd', expansion: true, hardcore: true, ladder: true },
    ]

    let verifiedCount = 0
    let gameIdSeq = 100
    let upgradedClassicSave: { readonly name: string; readonly bytes: Uint8Array; readonly playerInfo: { readonly lo: number; readonly hi: number } } | null = null

    for (const mode of modeCombos) {
      const entered: D2gsRealmEnterGameInfo113c[] = []
      const left: D2gsRealmLeaveGameInfo113c[] = []
      const saves: D2gsRealmSaveCharInfo113c[] = []
      const unchanged: D2gsRealmSaveUnchangedInfo113c[] = []
      const gameId = gameIdSeq++

      const realmHost: D2gsRealmHost113c = {
        setGameData: () => gameId,
        findPlayerToken: (_charName, token, gid) =>
          token === TOKEN && gid === gameId ? { accountName: 'MatrixAcct', playerData: PLAYER_DATA } : null,
        getDatabaseCharacter: () => {},
        saveDatabaseCharacter: (info) => saves.push(info),
        saveUnchanged: (info) => unchanged.push(info),
        enterGame: (info) => entered.push(info),
        leaveGame: (info) => left.push(info),
        getLadderSeasonStart: () => ({ lo: 0, hi: 0 }),
      }

      const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
        realmHost,
        drlgBundleData,
        initSeed: 0x20000000 + gameId,
        gameId,
        gameName: `M${mode.tag}`,
        expansion: mode.expansion,
        hardcore: mode.hardcore,
        ladder: mode.ladder,
        difficulty: 0,
      })

      const packets = new Map<number, Uint8Array[]>()
      bridge.onUncompressedS2CPacket((pkt) => {
        let list = packets.get(pkt.clientId)
        if (list === undefined) {
          list = []
          packets.set(pkt.clientId, list)
        }
        list.push(pkt.bytes.slice())
      })

      try {
        for (let cid = 0; cid < 7; cid++) {
          const classId = cid as CharClassId
          const charName = `${CLASS_TAGS[cid]!}${mode.tag}`
          const created = await chars.createCharacter('MatrixAcct', {
            name: charName,
            classId,
            expansion: mode.expansion,
            hardcore: mode.hardcore,
            ladder: mode.ladder,
          })

          // Validate codec invariants
          expect(verifyD2sChecksum(created.d2sBytes), `${charName} checksum`).toBe(true)
          const parsed = tryReadD2sSave113c(created.d2sBytes, bridge.tables)
          expect(parsed.ok, `${charName} tryReadD2sSave113c`).toBe(true)
          const fullDecoded = readD2s(created.d2sBytes, bridge.tables)
          expect(fullDecoded.classId).toBe(classId)
          expect(fullDecoded.level).toBe(1)
          const summary = extractCharSummaryFromD2s(created.d2sBytes, bridge.tables)
          expect(summary.expansion).toBe(mode.expansion)
          expect(summary.hardcore).toBe(mode.hardcore)
          expect(summary.ladder).toBe(mode.ladder)

          // Full closed-realm kernel load: C2S 0x68 -> deliverRealmCharacter -> C2S 0x6B -> stepFrame
          const clientId = cid + 1
          const handle = bridge.registerHeadlessClient(clientId, {
            defaultCharName: charName,
            defaultCharClass: classId,
            wireFormat: 'uncompressed',
            logonComplete: true,
          })
          bridge.feedC2SPacket(clientId, encodeC2s0x68Logon(classId, charName, gameId, TOKEN))
          bridge.stepFrame()

          const delivered = bridge.deliverRealmCharacter(clientId, {
            save: created.d2sBytes,
            playerData: PLAYER_DATA,
            playerInfo: created.meta.playerInfoFileTime,
          })
          expect(delivered, `${charName} deliverRealmCharacter`).toBe(created.d2sBytes.byteLength)

          bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
          bridge.stepFrame()

          const opcodes = (packets.get(clientId) ?? []).map((p) => p[0]!)
          expect(opcodes, `${charName} must not receive S2C 0xB4`).not.toContain(0xb4)
          expect(handle.getPlayerPtr(), `${charName} player ptr`).not.toBe(0)
          expect(entered.length, `${charName} EnterGame count`).toBe(cid + 1)
          const enterEvt = entered[cid]!
          expect(enterEvt).toMatchObject({
            gameId,
            charName,
            charClass: classId,
            level: 1,
          })
          expect((enterEvt.status & 0x20) !== 0).toBe(mode.expansion)
          expect((enterEvt.status & 0x04) !== 0).toBe(mode.hardcore)
          expect((enterEvt.status & 0x40) !== 0).toBe(mode.ladder)

          // Voluntary leave (C2S 0x69) -> triggers save/unchanged + LeaveGame
          bridge.feedC2SPacket(clientId, new Uint8Array([0x69]))
          bridge.stepFrame()
          expect(left.length, `${charName} LeaveGame count`).toBe(cid + 1)
          // Every saved .d2s emitted by kernel must pass checksum + tryReadD2sSave113c
          for (const sv of saves) {
            expect(verifyD2sChecksum(sv.d2sBytes)).toBe(true)
            expect(tryReadD2sSave113c(sv.d2sBytes, bridge.tables).ok).toBe(true)
          }

          if (mode.tag === 'ClScLd' && classId === 1) {
            const up = await chars.upgradeCharacter('MatrixAcct', charName)
            upgradedClassicSave = {
              name: charName,
              bytes: up.d2sBytes,
              playerInfo: up.meta.playerInfoFileTime,
            }
          }
          verifiedCount++
        }

        // Also confirm Classic->Expansion upgraded starter loads into an Expansion Ladder game!
        if (mode.tag === 'ExScLd' && upgradedClassicSave !== null) {
          const clientId = 50
          const handle = bridge.registerHeadlessClient(clientId, {
            defaultCharName: upgradedClassicSave.name,
            defaultCharClass: 1,
            wireFormat: 'uncompressed',
            logonComplete: true,
          })
          bridge.feedC2SPacket(
            clientId,
            encodeC2s0x68Logon(1, upgradedClassicSave.name, gameId, TOKEN),
          )
          bridge.stepFrame()
          bridge.deliverRealmCharacter(clientId, {
            save: upgradedClassicSave.bytes,
            playerData: PLAYER_DATA,
            playerInfo: upgradedClassicSave.playerInfo,
          })
          bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
          bridge.stepFrame()
          expect((packets.get(clientId) ?? []).map((p) => p[0]!)).not.toContain(0xb4)
          expect(handle.getPlayerPtr()).not.toBe(0)
        }
      } finally {
        bridge.endGame()
      }

      // Every single join+leave produced either a save or an unchanged callback.
      expect(saves.length + unchanged.length).toBeGreaterThanOrEqual(7)
    }

    expect(verifiedCount).toBe(56)
  }, 60_000)
})
