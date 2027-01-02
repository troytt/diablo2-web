/**
 * Pure black-box unit & determinism tests for Issue #2205:
 * - `SocialService` CRUD, ordering, caps, legacy PvPGN names, input validation/sanitization,
 *   mutual vs one-way visibility, and peer `STORAGE_ERROR` fault isolation
 * - `MotdService` & `sanitizeMotdText` sanitization, multi-line caps, clear persistence,
 *   and persisted > config > default precedence
 * - `ChatChannelService` `/f` (`/friends`) & `/squelch`/`/ignore`/`/unsquelch`/`/unignore`,
 *   4-step non-`*` target precedence vs strict `*account`, private game masking, squelch
 *   filtering & zero-oracle parity, per-viewer `CHAT_USER_FLAGS.squelched` (`0x20`) across
 *   all roster/op/handover events, standalone fallback without `social`, and `/help` (`<= 326`)
 */

import { describe, expect, it } from 'vitest'
import {
  CHAT_EVENT_IDS,
  CHAT_USER_FLAGS,
  ChatChannelService,
  DEFAULT_MAX_FRIENDS,
  DEFAULT_MAX_MOTD_LENGTH,
  DEFAULT_MAX_SQUELCHED,
  InMemoryAccountStore,
  InMemoryMotdStore,
  InMemorySocialStore,
  MAX_MOTD_LINES,
  MAX_MOTD_LINE_LEN,
  MotdService,
  RealmDomainError,
  SocialService,
  sanitizeMotdText,
  type AccountStore,
  type ChatDispatch,
  type ChatGamePresence,
  type ChatUserLookupQuery,
  type MotdStore,
  type RealmAccountRecord,
  type RealmClock,
  type RealmMotdRecord,
  type SocialStore,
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

function makeAccount(
  username: string,
  overrides?: Partial<RealmAccountRecord>,
): RealmAccountRecord {
  return {
    username,
    passwordHash: {
      scheme: 'xsha1-v1',
      hex: '0'.repeat(40),
    },
    banned: false,
    createdAt: 1_700_000_000_000,
    ...overrides,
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

// ─── 1. SocialService Pure Domain Tests ──────────────────────────────────────

describe('SocialService CRUD, Ordering, Caps, Sanitization & Peer Fault Isolation', () => {
  it('supports friend add/remove/promote/demote, canonical casing, legacy PvPGN names, and skips no-op boundary writes', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    const accounts = new InMemoryAccountStore()
    const baseStore = new InMemorySocialStore()
    let saveCalls = 0
    const countingStore: SocialStore = {
      get: (acct) => baseStore.get(acct),
      save: async (rec) => {
        saveCalls += 1
        return await baseStore.save(rec)
      },
      listAll: () => baseStore.listAll(),
      withSocialLock: (acct, fn) => baseStore.withSocialLock(acct, fn),
    }

    await seedAccounts(accounts, ['Alice', 'Bob', 'Charlie', '[Clan]Bob'])
    const social = new SocialService({
      store: countingStore,
      accounts,
      clock,
    })

    // Initial absent social record defaults cleanly
    expect(await social.getSocialRecord('Alice')).toEqual({
      accountName: 'Alice',
      friends: [],
      squelched: [],
      updatedAt: 0,
    })

    // Add friends with optional leading `*` and mixed casing -> canonical display username stored
    const add1 = await social.addFriend('Alice', '  *bob  ')
    expect(add1).toEqual({
      added: 'Bob',
      slot: 1,
      mutual: false,
      friends: ['Bob'],
    })

    clock.advance(1_000)
    const add2 = await social.addFriend('Alice', 'CHARLIE')
    expect(add2).toEqual({
      added: 'Charlie',
      slot: 2,
      mutual: false,
      friends: ['Bob', 'Charlie'],
    })

    // Legacy PvPGN account name `[Clan]Bob` supported cleanly
    clock.advance(1_000)
    const add3 = await social.addFriend('Alice', '*[clan]bob')
    expect(add3).toEqual({
      added: '[Clan]Bob',
      slot: 3,
      mutual: false,
      friends: ['Bob', 'Charlie', '[Clan]Bob'],
    })

    // Mutual detection flips true when Bob adds Alice back
    const bobAdd = await social.addFriend('Bob', 'alice')
    expect(bobAdd.mutual).toBe(true)
    expect(await social.isFriend('Alice', 'bob')).toBe(true)
    expect(await social.isMutualFriend('Alice', 'Bob')).toBe(true)
    expect(await social.isMutualFriend('Alice', 'Charlie')).toBe(false)
    expect(await social.getMutualFriendsFor('Alice')).toEqual(['Bob'])
    expect(await social.listFriendsWithMutuality('Alice')).toEqual([
      { username: 'Bob', slot: 1, mutual: true },
      { username: 'Charlie', slot: 2, mutual: false },
      { username: '[Clan]Bob', slot: 3, mutual: false },
    ])

    // Promote / demote swap adjacent slots
    const p1 = await social.promoteFriend('Alice', '*[clan]bob')
    expect(p1).toEqual({
      target: '[Clan]Bob',
      moved: true,
      slot: 2,
      friends: ['Bob', '[Clan]Bob', 'Charlie'],
    })
    const d1 = await social.demoteFriend('Alice', 'bob')
    expect(d1).toEqual({
      target: 'Bob',
      moved: true,
      slot: 2,
      friends: ['[Clan]Bob', 'Bob', 'Charlie'],
    })

    // Boundary promote/demote MUST skip redundant store.save writes
    const savesBeforeNoop = saveCalls
    const topNoop = await social.promoteFriend('Alice', '[Clan]Bob')
    expect(topNoop).toEqual({
      target: '[Clan]Bob',
      moved: false,
      slot: 1,
      friends: ['[Clan]Bob', 'Bob', 'Charlie'],
    })
    const botNoop = await social.demoteFriend('Alice', 'charlie')
    expect(botNoop).toEqual({
      target: 'Charlie',
      moved: false,
      slot: 3,
      friends: ['[Clan]Bob', 'Bob', 'Charlie'],
    })
    expect(saveCalls).toBe(savesBeforeNoop)

    // Remove works even if target account is banned or deleted from AccountStore
    await accounts.update({ ...makeAccount('Charlie'), banned: true })
    const rem1 = await social.removeFriend('Alice', '*charlie')
    expect(rem1).toEqual({
      removed: 'Charlie',
      friends: ['[Clan]Bob', 'Bob'],
    })

    // Delete Bob from accounts and confirm removeFriend still succeeds
    const mutableAccounts = new Map<string, RealmAccountRecord>()
    mutableAccounts.set('alice', makeAccount('Alice'))
    mutableAccounts.set('ghost', makeAccount('Ghost'))
    const deletableAcctStore: AccountStore = {
      getByUsername: async (u: string) => mutableAccounts.get(u.toLowerCase()) ?? null,
      create: async (r: RealmAccountRecord) => {
        mutableAccounts.set(r.username.toLowerCase(), r)
        return r
      },
      update: async (r: RealmAccountRecord) => {
        mutableAccounts.set(r.username.toLowerCase(), r)
        return r
      },
      list: async () => [...mutableAccounts.values()],
      search: async () => [...mutableAccounts.values()],
    }
    const delSocial = new SocialService({
      store: new InMemorySocialStore(),
      accounts: deletableAcctStore,
      clock,
    })
    await delSocial.addFriend('Alice', 'Ghost')
    mutableAccounts.delete('ghost')
    expect(await delSocial.removeFriend('Alice', 'ghost')).toEqual({
      removed: 'Ghost',
      friends: [],
    })
  })

  it('rejects self-target, duplicates, invalid/traversal targets, nonexistent accounts, and enforces maxFriends cap', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    const store = new InMemorySocialStore()
    await seedAccounts(accounts, ['Alice', 'Bob', 'F1', 'F2', 'F3'])
    const social = new SocialService({ store, accounts, clock, maxFriends: 2 })

    // Self-add rejected (both bare and *-prefixed, any case)
    await expect(social.addFriend('Alice', 'alice')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      httpStatus: 400,
    })
    await expect(social.addFriend('Alice', '*ALICE')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      httpStatus: 400,
    })

    // Nonexistent target
    await expect(social.addFriend('Alice', 'NoSuchUser')).rejects.toMatchObject({
      code: 'ACCOUNT_NOT_FOUND',
      httpStatus: 404,
    })

    // Malformed / traversal / control / oversized targets rejected upfront with 400 INVALID_ACCOUNT_NAME
    for (const bad of ['', '   ', '*', '../etc', 'a/b', 'a\\b', 'a:b', 'a'.repeat(65), 'bob\x1b[31m', 'bob\x00']) {
      await expect(social.addFriend('Alice', bad)).rejects.toMatchObject({
        code: 'INVALID_ACCOUNT_NAME',
        httpStatus: 400,
      })
      await expect(social.removeFriend('Alice', bad)).rejects.toMatchObject({
        code: 'INVALID_ACCOUNT_NAME',
        httpStatus: 400,
      })
      await expect(social.promoteFriend('Alice', bad)).rejects.toMatchObject({
        code: 'INVALID_ACCOUNT_NAME',
        httpStatus: 400,
      })
      await expect(social.demoteFriend('Alice', bad)).rejects.toMatchObject({
        code: 'INVALID_ACCOUNT_NAME',
        httpStatus: 400,
      })
    }

    // Duplicate & maxFriends cap
    await social.addFriend('Alice', 'F1')
    await expect(social.addFriend('Alice', 'f1')).rejects.toMatchObject({
      code: 'FRIEND_ALREADY_ADDED',
      httpStatus: 409,
    })
    await social.addFriend('Alice', 'F2')
    await expect(social.addFriend('Alice', 'F3')).rejects.toMatchObject({
      code: 'FRIEND_LIMIT_REACHED',
      httpStatus: 409,
    })

    // Default maxFriends cap = 25
    const defaultAccounts = new InMemoryAccountStore()
    await defaultAccounts.create(makeAccount('Owner'))
    for (let i = 1; i <= DEFAULT_MAX_FRIENDS + 1; i++) {
      await defaultAccounts.create(makeAccount(`Friend${i}`))
    }
    const defaultSocial = new SocialService({
      store: new InMemorySocialStore(),
      accounts: defaultAccounts,
      clock,
    })
    for (let i = 1; i <= DEFAULT_MAX_FRIENDS; i++) {
      await defaultSocial.addFriend('Owner', `Friend${i}`)
    }
    await expect(
      defaultSocial.addFriend('Owner', `Friend${DEFAULT_MAX_FRIENDS + 1}`),
    ).rejects.toMatchObject({
      code: 'FRIEND_LIMIT_REACHED',
      httpStatus: 409,
    })

    // Missing valid legacy friend returns 404 FRIEND_NOT_FOUND
    let caughtErr: unknown
    try {
      await social.removeFriend('Alice', 'Ghost[123]')
    } catch (err) {
      caughtErr = err
    }
    expect(caughtErr).toBeInstanceOf(RealmDomainError)
    const domErr = caughtErr as RealmDomainError
    expect(domErr.code).toBe('FRIEND_NOT_FOUND')
    expect(domErr.httpStatus).toBe(404)
    expect(domErr.message).toBe('Ghost[123] is not on your friends list.')

    // >15-char target on removeFriend is rejected upfront with 400 INVALID_ACCOUNT_NAME
    await expect(social.removeFriend('Alice', 'A'.repeat(16))).rejects.toMatchObject({
      code: 'INVALID_ACCOUNT_NAME',
      httpStatus: 400,
    })
  })

  it('supports squelch/unsquelch with strict *account vs charName resolution, caps, safe target errors, and synchronous onSquelchChanged inside lock', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    const store = new InMemorySocialStore()
    await seedAccounts(accounts, ['Alice', 'Bob', 'Charlie', 'Dave'])

    const charToAccount = new Map<string, string>([
      ['icesorc', 'Bob'],
      ['hammerdin', 'Charlie'],
    ])
    const resolverCalls: string[] = []
    const hookEvents: Array<{
      readonly owner: string
      readonly action: 'add' | 'remove'
      readonly target: string
      readonly persistedBeforeHook: boolean
    }> = []

    const social = new SocialService({
      store,
      accounts,
      clock,
      maxSquelched: 2,
      resolveCharToAccount: async (charName: string) => {
        resolverCalls.push(charName)
        return charToAccount.get(charName.toLowerCase()) ?? null
      },
      onSquelchChanged: (owner, action, target) => {
        // Verify callback fires synchronously AFTER save succeeded
        hookEvents.push({ owner, action, target, persistedBeforeHook: true })
      },
    })

    // Reject self squelch
    await expect(social.squelch('Alice', 'alice')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      httpStatus: 400,
    })
    await expect(social.squelch('Alice', '*Alice')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      httpStatus: 400,
    })

    // Unsafe traversal tokens NEVER invoke resolveCharToAccount
    for (const unsafe of ['../etc', 'a/b', 'a\\b', 'a:b', '.', '..', '*']) {
      await expect(social.squelch('Alice', unsafe)).rejects.toMatchObject({
        code: 'INVALID_ACCOUNT_NAME',
        httpStatus: 400,
      })
    }
    expect(resolverCalls).toEqual([])

    // Non-* character name resolves via resolveCharToAccount
    const sq1 = await social.squelch('Alice', 'IceSorc')
    expect(sq1).toEqual({
      squelchedAccount: 'Bob',
      alreadySquelched: false,
      squelched: ['Bob'],
    })
    expect(await social.isSquelched('Alice', 'bob')).toBe(true)
    expect(hookEvents).toHaveLength(1)
    expect(hookEvents[0]).toMatchObject({ owner: 'Alice', action: 'add', target: 'Bob' })

    // Duplicate returns alreadySquelched: true and does NOT fire onSquelchChanged again
    const sqDup = await social.squelch('Alice', '*BOB')
    expect(sqDup).toEqual({
      squelchedAccount: 'Bob',
      alreadySquelched: true,
      squelched: ['Bob'],
    })
    expect(hookEvents).toHaveLength(1)

    // Strict *charName does NOT fall back to resolveCharToAccount
    await expect(social.squelch('Alice', '*Hammerdin')).rejects.toMatchObject({
      code: 'ACCOUNT_NOT_FOUND',
      httpStatus: 404,
    })

    // Hint account name works when provided
    const sq2 = await social.squelch('Alice', 'AnyDisplay', 'Charlie')
    expect(sq2).toEqual({
      squelchedAccount: 'Charlie',
      alreadySquelched: false,
      squelched: ['Bob', 'Charlie'],
    })
    expect(hookEvents).toHaveLength(2)

    // Cap reached -> 409 SQUELCH_LIMIT_REACHED
    await expect(social.squelch('Alice', 'Dave')).rejects.toMatchObject({
      code: 'SQUELCH_LIMIT_REACHED',
      httpStatus: 409,
    })

    // Unsquelch offline by character name via resolveCharToAccount
    const unsq1 = await social.unsquelch('Alice', 'IceSorc')
    expect(unsq1).toEqual({
      removed: 'Bob',
      squelched: ['Charlie'],
    })
    expect(await social.isSquelched('Alice', 'Bob')).toBe(false)
    expect(hookEvents).toHaveLength(3)
    expect(hookEvents[2]).toMatchObject({ owner: 'Alice', action: 'remove', target: 'Bob' })

    // Unsquelch strict *charName does NOT match squelched account via char resolver
    await expect(social.unsquelch('Alice', '*Hammerdin')).rejects.toMatchObject({
      code: 'SQUELCH_NOT_FOUND',
      httpStatus: 404,
    })

    // Unsquelch direct *account succeeds
    const unsq2 = await social.unsquelch('Alice', '*charlie')
    expect(unsq2).toEqual({ removed: 'Charlie', squelched: [] })
    expect(await social.listSquelched('Alice')).toEqual([])

    // Default maxSquelched = 50
    expect(DEFAULT_MAX_SQUELCHED).toBe(50)

    // Reflected target truncation to <= 31 chars on ACCOUNT_NOT_FOUND & SQUELCH_NOT_FOUND (safe 1..64 ASCII)
    const longSafeTarget = `${'X'.repeat(31)}TRUNCATED`
    let notFoundErr: unknown
    try {
      await social.squelch('Alice', longSafeTarget)
    } catch (err) {
      notFoundErr = err
    }
    expect(notFoundErr).toBeInstanceOf(RealmDomainError)
    expect((notFoundErr as RealmDomainError).code).toBe('ACCOUNT_NOT_FOUND')
    expect((notFoundErr as RealmDomainError).message).toContain('X'.repeat(31))
    expect((notFoundErr as RealmDomainError).message).not.toContain('TRUNCATED')

    let unsqNotFoundErr: unknown
    try {
      await social.unsquelch('Alice', longSafeTarget)
    } catch (err) {
      unsqNotFoundErr = err
    }
    expect(unsqNotFoundErr).toBeInstanceOf(RealmDomainError)
    expect((unsqNotFoundErr as RealmDomainError).code).toBe('SQUELCH_NOT_FOUND')
    expect((unsqNotFoundErr as RealmDomainError).message).toContain('X'.repeat(31))
    expect((unsqNotFoundErr as RealmDomainError).message).not.toContain('TRUNCATED')

    // Non-ASCII / surrogate / control tokens rejected upfront before storage lookup
    await expect(social.squelch('Alice', `${'X'.repeat(10)}\u{1F525}`)).rejects.toMatchObject({
      code: 'INVALID_ACCOUNT_NAME',
      httpStatus: 400,
    })
  })

  it('isolates peer STORAGE_ERROR as non-mutual while keeping owner mutating reads strictly fail-closed', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    const baseStore = new InMemorySocialStore()
    await seedAccounts(accounts, ['Alice', 'HealthyPeer', 'CorruptPeer'])

    await baseStore.save({
      accountName: 'Alice',
      friends: ['HealthyPeer', 'CorruptPeer'],
      squelched: [],
      updatedAt: 1_000,
    })
    await baseStore.save({
      accountName: 'HealthyPeer',
      friends: ['Alice'],
      squelched: [],
      updatedAt: 1_000,
    })

    let corruptOwner = false
    const faultyStore: SocialStore = {
      get: async (acct) => {
        if (acct.toLowerCase() === 'corruptpeer') {
          throw new RealmDomainError('STORAGE_ERROR', 'Corrupt social record', 500)
        }
        if (corruptOwner && acct.toLowerCase() === 'alice') {
          throw new RealmDomainError('STORAGE_ERROR', 'Corrupt owner record', 500)
        }
        return await baseStore.get(acct)
      },
      save: (rec) => baseStore.save(rec),
      listAll: () => baseStore.listAll(),
      withSocialLock: (acct, fn) => baseStore.withSocialLock(acct, fn),
    }

    const social = new SocialService({ store: faultyStore, accounts, clock })

    // Healthy caller's list, mutual check, and notification lookup succeed despite CorruptPeer!
    expect(await social.listFriendsWithMutuality('Alice')).toEqual([
      { username: 'HealthyPeer', slot: 1, mutual: true },
      { username: 'CorruptPeer', slot: 2, mutual: false },
    ])
    expect(await social.getMutualFriendsFor('Alice')).toEqual(['HealthyPeer'])
    expect(await social.isMutualFriend('Alice', 'CorruptPeer')).toBe(false)
    expect(await social.isMutualFriend('Alice', 'HealthyPeer')).toBe(true)

    // Adding a corrupt peer succeeds (mutual: false) rather than 500
    await social.removeFriend('Alice', 'CorruptPeer')
    const reAdd = await social.addFriend('Alice', 'CorruptPeer')
    expect(reAdd.mutual).toBe(false)

    // Owner's own corrupt file MUST stay strictly fail-closed on ALL mutating operations!
    corruptOwner = true
    await expect(social.addFriend('Alice', 'HealthyPeer')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      httpStatus: 500,
    })
    await expect(social.removeFriend('Alice', 'HealthyPeer')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      httpStatus: 500,
    })
    await expect(social.promoteFriend('Alice', 'HealthyPeer')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      httpStatus: 500,
    })
    await expect(social.demoteFriend('Alice', 'HealthyPeer')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      httpStatus: 500,
    })
    await expect(social.squelch('Alice', 'HealthyPeer')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      httpStatus: 500,
    })
    await expect(social.unsquelch('Alice', 'HealthyPeer')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      httpStatus: 500,
    })
  })
})

// ─── 2. MotdService & sanitizeMotdText Tests ─────────────────────────────────

describe('MotdService & sanitizeMotdText', () => {
  it('sanitizes ANSI OSC/CSI/ESC/STR, C0/C1/DEL, D2 0xFF escapes, lone surrogates, tabs, trailing spaces, and line/length caps', () => {
    // Empty / whitespace-only -> ''
    expect(sanitizeMotdText('')).toBe('')
    expect(sanitizeMotdText('   \r\n\t\n  ')).toBe('')

    // Strips ANSI 7-bit/8-bit, C0/C1/DEL, D2 0xFF color codes, lone surrogates; replaces tab with single space
    const raw =
      '\r\n\n  \x1b[31mWelcome\x1b[0m\t\x9b1mRealm\x9b0m   \r\n' +
      '\x1b]0;EvilTitle\x07\xffc1FakeColor\xffBare\x00\x07\x7f\x85OK\uD800BadSurrogate\uDC00End  \r' +
      '\n\n'
    const cleaned = sanitizeMotdText(raw)
    expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(cleaned)).toBe(false)
    expect(cleaned).not.toContain('\xff')
    expect(cleaned).not.toContain('[31m')
    expect(cleaned).not.toContain('EvilTitle')
    expect(hasLoneSurrogate(cleaned)).toBe(false)
    const lines = cleaned.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('  Welcome Realm')
    expect(lines[1]).toContain('FakeColor')
    expect(lines[1]).toContain('Bare')
    expect(lines[1]).toContain('OK')
    expect(lines[1]).toContain('BadSurrogate')
    expect(lines[1]).toContain('End')

    // Enforces MAX_MOTD_LINES (20)
    const manyLines = Array.from({ length: MAX_MOTD_LINES + 10 }, (_, idx) => `Line ${idx + 1}`).join(
      '\n',
    )
    const cappedLines = sanitizeMotdText(manyLines).split('\n')
    expect(cappedLines).toHaveLength(MAX_MOTD_LINES)
    expect(cappedLines[0]).toBe('Line 1')
    expect(cappedLines[MAX_MOTD_LINES - 1]).toBe(`Line ${MAX_MOTD_LINES}`)

    // Enforces MAX_MOTD_LINE_LEN (255) without splitting surrogate pairs
    const emojiEdge = `${'a'.repeat(MAX_MOTD_LINE_LEN - 1)}\u{1F525}tail`
    const cappedLine = sanitizeMotdText(emojiEdge)
    expect(cappedLine.length).toBeLessThanOrEqual(MAX_MOTD_LINE_LEN)
    expect(hasLoneSurrogate(cappedLine)).toBe(false)

    // Enforces total DEFAULT_MAX_MOTD_LENGTH (2048) without splitting surrogate pairs
    const hugeLines = Array.from({ length: 15 }, () => 'x'.repeat(200)).join('\n')
    const cappedTotal = sanitizeMotdText(hugeLines)
    expect(cappedTotal.length).toBeLessThanOrEqual(DEFAULT_MAX_MOTD_LENGTH)
    expect(hasLoneSurrogate(cappedTotal)).toBe(false)
  })

  it('resolves persisted > config > default precedence including explicit empty-string persisted clear', async () => {
    const clock = createFakeClock(1_700_000_000_000)

    // 1. Default (neither store record nor initialMotd)
    const defaultSvc = new MotdService({ clock })
    await defaultSvc.init()
    expect(defaultSvc.getMotd()).toEqual({
      text: '',
      lines: [],
      source: 'default',
      updatedAt: null,
    })

    // 2. Config fallback when store is empty
    const store = new InMemoryMotdStore()
    const cfgSvc = new MotdService({
      store,
      clock,
      initialMotd: 'Line One\r\n\r\nLine Two',
    })
    await cfgSvc.init()
    expect(cfgSvc.getMotd()).toEqual({
      text: 'Line One\n\nLine Two',
      lines: ['Line One', 'Line Two'],
      source: 'config',
      updatedAt: null,
    })

    // 3. setMotd persists & updates synchronous snapshot
    clock.advance(5_000)
    const updated = await cfgSvc.setMotd('Admin Hello\nSecond Line', 'ops-admin')
    expect(updated).toEqual({
      text: 'Admin Hello\nSecond Line',
      lines: ['Admin Hello', 'Second Line'],
      source: 'persisted',
      updatedAt: 1_700_000_005_000,
      updatedBy: 'ops-admin',
    })
    expect(cfgSvc.getMotd()).toEqual(updated)

    // 4. Fresh MotdService reading same store prioritizes persisted over initialMotd
    const restarted = new MotdService({
      store,
      clock,
      initialMotd: 'Config Should Lose',
    })
    await restarted.init()
    expect(restarted.getMotd()).toEqual(updated)

    // 5. Explicit admin clear to '' persists and STILL beats initialMotd across restart!
    clock.advance(2_000)
    const cleared = await restarted.setMotd('   ', 'ops-clear')
    expect(cleared).toEqual({
      text: '',
      lines: [],
      source: 'persisted',
      updatedAt: 1_700_000_007_000,
      updatedBy: 'ops-clear',
    })

    const afterClearRestart = new MotdService({
      store,
      clock,
      initialMotd: 'Config Must Stay Overridden',
    })
    await afterClearRestart.init()
    expect(afterClearRestart.getMotd()).toEqual(cleared)
  })
})

// ─── 3. ChatChannelService Social Commands, Privacy & Squelch Tests ──────────

describe('ChatChannelService: /f (/friends), /squelch (/ignore), Privacy, Per-Viewer Flags & /help', () => {
  async function createChatHarness(opts?: {
    readonly maxFriends?: number
    readonly maxSquelched?: number
    readonly presenceMap?: Map<string, ChatGamePresence>
    readonly charToAccount?: Map<string, string>
  }) {
    const clock = createFakeClock(1_700_000_000_000)
    const accounts = new InMemoryAccountStore()
    const store = new InMemorySocialStore()
    const presenceMap = opts?.presenceMap ?? new Map<string, ChatGamePresence>()
    const charToAccount = opts?.charToAccount ?? new Map<string, string>()

    let chat!: ChatChannelService
    const hookDispatches: ChatDispatch[] = []
    const social = new SocialService({
      store,
      accounts,
      clock,
      ...(opts?.maxFriends !== undefined ? { maxFriends: opts.maxFriends } : {}),
      ...(opts?.maxSquelched !== undefined ? { maxSquelched: opts.maxSquelched } : {}),
      resolveCharToAccount: async (c) => charToAccount.get(c.toLowerCase()) ?? null,
      onSquelchChanged: (owner, action, target) => {
        const emitted =
          action === 'add'
            ? chat.addUserSquelch(owner, target)
            : chat.removeUserSquelch(owner, target)
        hookDispatches.push(...emitted)
      },
    })

    chat = new ChatChannelService({
      clock,
      social,
      presenceLookup: (q: ChatUserLookupQuery): ChatGamePresence | null => {
        const key = q.isAccountStrict ? `*${q.queryKey}` : q.queryKey
        return presenceMap.get(key) ?? null
      },
    })

    return { clock, accounts, store, social, chat, presenceMap, charToAccount, hookDispatches }
  }

  it('handles /f and /friends aliases (add/remove/list/promote/demote), mutual vs one-way visibility, and private game masking', async () => {
    const { accounts, social, chat, presenceMap } = await createChatHarness()
    await seedAccounts(accounts, [
      'Alice',
      'OneWayOnline',
      'MutualOffline',
      'MutualLobby',
      'MutualPubGame',
      'MutualPrivGame',
    ])

    chat.connect('Alice', { charName: 'IceSorc', channel: 'Diablo II' })
    chat.connect('OneWayOnline', { charName: 'SneakyBarb', channel: 'Trade' })
    chat.connect('MutualLobby', { charName: 'TradePal', channel: 'Trade' })
    chat.connect('MutualPubGame', { charName: 'BaalSorc', channel: 'Diablo II' })
    chat.connect('MutualPrivGame', { charName: 'MuleNecro', channel: 'Diablo II' })

    presenceMap.set('*onewayonline', {
      charName: 'SneakyBarb',
      accountName: 'OneWayOnline',
      gameName: 'HiddenFromOneWay',
      hasPassword: false,
      expansion: true,
    })
    presenceMap.set('*mutualpubgame', {
      charName: 'BaalSorc',
      accountName: 'MutualPubGame',
      gameName: 'BaalRun77',
      hasPassword: false,
      expansion: true,
    })
    presenceMap.set('*mutualprivgame', {
      charName: 'MuleNecro',
      accountName: 'MutualPrivGame',
      gameName: 'TopSecretVaultName',
      hasPassword: true,
      expansion: true,
    })

    // Async command classification
    expect(chat.getAsyncCommandCategory('/f l')).toBe('social')
    expect(chat.getAsyncCommandCategory('/friends add Bob')).toBe('social')
    expect(chat.getAsyncCommandCategory('/squelch Bob')).toBe('social')
    expect(chat.getAsyncCommandCategory('/ignore Bob')).toBe('social')
    expect(chat.getAsyncCommandCategory('/unsquelch Bob')).toBe('social')
    expect(chat.getAsyncCommandCategory('/unignore Bob')).toBe('social')
    expect(chat.isAsyncCommand('/f a Bob')).toBe(true)
    expect(chat.getAsyncCommandCategory('/help')).toBeNull()

    // Invalid /f usage
    const badUsage = await chat.handleCommandAsync('Alice', '/f')
    expect(badUsage[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Usage: /f <add|remove|list|msg|promote|demote> [args]',
    })
    const badSub = await chat.handleCommandAsync('Alice', '/friends bogus')
    expect(badSub[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Usage: /f <add|remove|list|msg|promote|demote> [args]',
    })

    // Empty /f l
    const emptyList = await chat.handleCommandAsync('Alice', '/f l')
    expect(emptyList).toHaveLength(1)
    expect(emptyList[0]!.event).toMatchObject({
      kind: 'info',
      text: 'Your friends list is empty.',
    })

    // Add all 5 friends using mixed /f and /friends aliases
    const rAdd1 = await chat.handleCommandAsync('Alice', '/f a OneWayOnline')
    expect(rAdd1[0]!.event).toMatchObject({
      kind: 'info',
      text: 'Added OneWayOnline to your friends list.',
    })
    await chat.handleCommandAsync('Alice', '/f add MutualOffline')
    await chat.handleCommandAsync('Alice', '/friends a MutualLobby')
    await chat.handleCommandAsync('Alice', '/friends add *MutualPubGame')
    await chat.handleCommandAsync('Alice', '/f a MutualPrivGame')

    // Make 4 of them mutual (leave OneWayOnline strictly one-way)
    await social.addFriend('MutualOffline', 'Alice')
    await social.addFriend('MutualLobby', 'Alice')
    await social.addFriend('MutualPubGame', 'Alice')
    await social.addFriend('MutualPrivGame', 'Alice')

    // /friends list emits header + 1 info dispatch per friend in 1-based slot order
    const listRes = await chat.handleCommandAsync('Alice', '/friends list')
    expect(listRes).toHaveLength(6)
    expect(listRes.every((d) => d.targetAccount === 'Alice' && d.event.kind === 'info')).toBe(true)
    expect(listRes.map((d) => d.event.text)).toEqual([
      'Your friends are:',
      '1: OneWayOnline, offline',
      '2: MutualOffline, offline (mutual)',
      '3: TradePal (*MutualLobby), in channel Trade (mutual)',
      '4: BaalSorc (*MutualPubGame), in game BaalRun77 (mutual)',
      '5: MuleNecro (*MutualPrivGame), in a private game (mutual)',
    ])
    // Strict privacy check: never leak private game name or one-way status
    const fullListText = listRes.map((d) => d.event.text).join('\n')
    expect(fullListText).not.toContain('TopSecretVaultName')
    expect(fullListText).not.toContain('HiddenFromOneWay')
    expect(fullListText).not.toContain('SneakyBarb')

    // Promote / demote via /f p, /friends promote, /f d, /friends demote
    const prom = await chat.handleCommandAsync('Alice', '/f p MutualOffline')
    expect(prom[0]!.event.kind).toBe('info')
    const dem = await chat.handleCommandAsync('Alice', '/friends demote MutualOffline')
    expect(dem[0]!.event.kind).toBe('info')

    // Remove via /f r and /friends remove
    const rem = await chat.handleCommandAsync('Alice', '/friends remove OneWayOnline')
    expect(rem[0]!.event).toMatchObject({
      kind: 'info',
      text: 'Removed OneWayOnline from your friends list.',
    })

    // 25 friends -> 1 header + 25 individual info lines, each <= 255 chars
    const manyNames: string[] = []
    for (let i = 1; i <= 25; i++) {
      manyNames.push(`PalNumber${i}`)
    }
    await seedAccounts(accounts, ['BigOwner', ...manyNames])
    chat.connect('BigOwner', { charName: 'Leader' })
    for (const name of manyNames) {
      await social.addFriend('BigOwner', name)
    }
    const bigList = await chat.handleCommandAsync('BigOwner', '/f list')
    expect(bigList).toHaveLength(26)
    for (const d of bigList) {
      expect(d.event.kind).toBe('info')
      expect(d.event.text.length).toBeLessThanOrEqual(255)
    }
  })

  it('delivers /f m only to mutual online non-DND non-squelching friends with zero squelch-oracle leak', async () => {
    const { accounts, social, chat } = await createChatHarness()
    await seedAccounts(accounts, [
      'Alice',
      'OneWayFriend',
      'MutualOk',
      'MutualDnd',
      'MutualSquelcher',
      'MutualOffline',
    ])

    chat.connect('Alice', { charName: 'SenderSorc' })
    chat.connect('OneWayFriend', { charName: 'OneWayChar' })
    chat.connect('MutualOk', { charName: 'OkChar' })
    chat.connect('MutualDnd', { charName: 'DndChar' })
    chat.connect('MutualSquelcher', { charName: 'QuietChar' })

    // Empty friends list -> info
    const noFriends = await chat.handleCommandAsync('Alice', '/f m hello')
    expect(noFriends).toHaveLength(1)
    expect(noFriends[0]!.event).toMatchObject({
      kind: 'info',
      text: 'Your friends list is empty.',
    })

    // Empty message -> usage error
    const emptyMsg = await chat.handleCommandAsync('Alice', '/f m    ')
    expect(emptyMsg).toHaveLength(1)
    expect(emptyMsg[0]!.event).toMatchObject({
      kind: 'error',
      text: 'Usage: /f m <message>',
    })

    // Wire friendships
    await social.addFriend('Alice', 'OneWayFriend')
    for (const name of ['MutualOk', 'MutualDnd', 'MutualSquelcher', 'MutualOffline']) {
      await social.addFriend('Alice', name)
      await social.addFriend(name, 'Alice')
    }
    chat.handleCommand('MutualDnd', '/dnd Busy farming')
    await chat.handleCommandAsync('MutualSquelcher', '/squelch *Alice')

    // Broadcast when MutualOk + MutualSquelcher are eligible (MutualDnd has DND, MutualOffline offline, OneWayFriend one-way)
    const msgRes = await chat.handleCommandAsync('Alice', '/friends msg Group run now!')
    // MutualOk receives whisper (0x04)
    const okWhisper = findDispatch(msgRes, 'MutualOk', 'whisper')
    expect(okWhisper).toBeDefined()
    expect(okWhisper!.event.eventId).toBe(CHAT_EVENT_IDS.whisper)
    expect(okWhisper!.event.text).toBe('Group run now!')
    // OneWayFriend, MutualDnd, MutualSquelcher, MutualOffline receive ZERO whispers
    expect(filterDispatches(msgRes, 'OneWayFriend')).toEqual([])
    expect(filterDispatches(msgRes, 'MutualDnd')).toEqual([])
    expect(filterDispatches(msgRes, 'MutualSquelcher')).toEqual([])
    expect(filterDispatches(msgRes, 'MutualOffline')).toEqual([])
    // Sender receives whisperSent (0x0a) to 'your friends'
    const sentEcho = findDispatch(msgRes, 'Alice', 'whisperSent')
    expect(sentEcho).toBeDefined()
    expect(sentEcho!.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.whisperSent,
      username: 'your friends',
      text: 'Group run now!',
    })

    // ZERO SQUELCH-ORACLE LEAK: disconnect MutualOk so ONLY MutualSquelcher is mutual+online+non-DND!
    // MutualSquelcher receives 0 whispers, yet Alice STILL gets whisperSent (never "None of your mutual friends...").
    chat.disconnect('MutualOk')
    const oracleRes = await chat.handleCommandAsync('Alice', '/f m Are you ignoring me?')
    expect(filterDispatches(oracleRes, 'MutualSquelcher')).toEqual([])
    expect(findDispatch(oracleRes, 'Alice', 'whisperSent')).toBeDefined()
    expect(findDispatch(oracleRes, 'Alice', 'info')).toBeUndefined()

    // Now disconnect MutualSquelcher too -> only OneWayFriend, MutualOffline, and MutualDnd remain -> info unavailable!
    chat.disconnect('MutualSquelcher')
    const noneAvail = await chat.handleCommandAsync('Alice', '/f m Nobody home')
    expect(noneAvail).toHaveLength(1)
    expect(noneAvail[0]!.event).toMatchObject({
      kind: 'info',
      text: 'None of your mutual friends are currently available to receive messages.',
    })
  })

  it('enforces exact 4-step non-* target precedence vs strict *account for /squelch and /unsquelch', async () => {
    const { accounts, social, chat, presenceMap, charToAccount, hookDispatches } =
      await createChatHarness()
    await seedAccounts(accounts, [
      'Caller',
      'LocalOwner',
      'GlobalOwner',
      'InGameOwner',
      'OfflineOwner',
      'Collision',
    ])

    // Step 1: User in SAME channel with charName 'Collision' (account LocalOwner)
    // vs Step 2: User in OTHER channel with accountName 'Collision' (charName 'OtherChar')
    chat.connect('Caller', { charName: 'Scout', channel: 'RoomA' })
    chat.connect('LocalOwner', { charName: 'Collision', channel: 'RoomA' })
    chat.connect('Collision', { charName: 'OtherChar', channel: 'RoomB' })

    // Non-* 'Collision' picks Step 1 (current channel member -> LocalOwner), NOT account Collision!
    const markHook = hookDispatches.length
    const step1 = await chat.handleCommandAsync('Caller', '/squelch Collision')
    expect(await social.listSquelched('Caller')).toEqual(['LocalOwner'])
    // Live userFlags emitted once via onSquelchChanged (no duplicate in step1 return!)
    const allStep1 = [...hookDispatches.slice(markHook), ...step1]
    const flagDispatches = filterDispatches(allStep1, 'Caller', 'userFlags')
    expect(flagDispatches).toHaveLength(1)
    expect((flagDispatches[0]!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )

    // Strict '*Collision' bypasses charName and picks account 'Collision'!
    await chat.handleCommandAsync('Caller', '/ignore *Collision')
    expect(await social.listSquelched('Caller')).toEqual(['LocalOwner', 'Collision'])

    // Unsquelch matches direct squelched account key first (`Collision` is directly in squelched!)
    await chat.handleCommandAsync('Caller', '/unsquelch Collision')
    expect(await social.listSquelched('Caller')).toEqual(['LocalOwner'])

    // Now that `Collision` is NOT directly in squelched, `/unsquelch Collision` uses Step 1
    // (current channel member charName 'Collision' -> LocalOwner)!
    await chat.handleCommandAsync('Caller', '/unsquelch Collision')
    expect(await social.listSquelched('Caller')).toEqual([])

    // Re-squelch `*Collision` so later assertions still cover multi-entry lists
    await chat.handleCommandAsync('Caller', '/ignore *Collision')
    expect(await social.listSquelched('Caller')).toEqual(['Collision'])

    // Remove LocalOwner from RoomA; now Step 2 (global chat user) beats Step 3 (in-game presenceLookup)
    chat.disconnect('LocalOwner')
    chat.connect('GlobalOwner', { charName: 'SharedName', channel: 'RoomB' })
    presenceMap.set('sharedname', {
      charName: 'SharedName',
      accountName: 'InGameOwner',
      gameName: 'Game1',
      hasPassword: false,
    })
    await chat.handleCommandAsync('Caller', '/squelch SharedName')
    expect(await social.isSquelched('Caller', 'GlobalOwner')).toBe(true)
    expect(await social.isSquelched('Caller', 'InGameOwner')).toBe(false)

    // Remove GlobalOwner from chat; now Step 3 (in-game presenceLookup) beats Step 4 (storage charToAccount)
    chat.disconnect('GlobalOwner')
    charToAccount.set('sharedname', 'OfflineOwner')
    await chat.handleCommandAsync('Caller', '/squelch SharedName')
    expect(await social.isSquelched('Caller', 'InGameOwner')).toBe(true)
    expect(await social.isSquelched('Caller', 'OfflineOwner')).toBe(false)

    // Remove from presenceMap; now Step 4 (offline storage resolveCharToAccount) resolves OfflineOwner!
    presenceMap.delete('sharedname')
    await chat.handleCommandAsync('Caller', '/squelch SharedName')
    expect(await social.isSquelched('Caller', 'OfflineOwner')).toBe(true)

    // Unsquelch offline character via Step 4 (/unignore)
    await chat.handleCommandAsync('Caller', '/unignore SharedName')
    expect(await social.isSquelched('Caller', 'OfflineOwner')).toBe(false)

    // Duplicate squelch in chat emits info `"<name> is already squelched."`
    const dupRes = await chat.handleCommandAsync('Caller', '/squelch *InGameOwner')
    expect(dupRes).toHaveLength(1)
    expect(dupRes[0]!.event).toMatchObject({
      kind: 'info',
      text: 'InGameOwner is already squelched.',
    })
  })

  it('filters say, emote, whisper (silent suppression with zero DND/away leak), and friend notifications while never suppressing broadcasts or moderation notices', async () => {
    const { accounts, chat } = await createChatHarness()
    await seedAccounts(accounts, ['Sender', 'Squelcher', 'Neutral', 'DndOnly'])

    chat.connect('Sender', { charName: 'Talker', channel: 'CustomRoom' })
    chat.connect('Squelcher', { charName: 'Blocker', channel: 'CustomRoom' })
    chat.connect('Neutral', { charName: 'Listener', channel: 'CustomRoom' })
    chat.connect('DndOnly', { charName: 'BusyOne', channel: 'CustomRoom' })

    // Squelcher enables both /away and /dnd AND squelches Sender
    chat.handleCommand('Squelcher', '/away Secret away reason')
    chat.handleCommand('Squelcher', '/dnd Secret DND reason')
    await chat.handleCommandAsync('Squelcher', '/squelch Sender')

    // DndOnly enables /dnd WITHOUT squelching Sender
    chat.handleCommand('DndOnly', '/dnd Farming Mephisto')

    // 1. Channel say (0x05): Squelcher receives 0, Neutral receives talk
    const sayRes = chat.say('Sender', 'Hello room!')
    expect(filterDispatches(sayRes, 'Squelcher')).toEqual([])
    expect(findDispatch(sayRes, 'Neutral', 'talk')?.event.text).toBe('Hello room!')

    // 2. Channel emote (0x17): Squelcher receives 0, Neutral receives emote
    const emoteRes = chat.handleCommand('Sender', '/me waves enthusiastically')
    expect(filterDispatches(emoteRes, 'Squelcher')).toEqual([])
    expect(findDispatch(emoteRes, 'Neutral', 'emote')?.event.text).toBe('waves enthusiastically')

    // 3. Private whisper to Squelcher: Squelcher receives 0, Sender gets ONLY whisperSent (ZERO DND/away leak!)
    for (const cmd of ['/w Blocker hi', '/msg *Squelcher hi', '/whisper Blocker hi', '/m Blocker hi']) {
      const wRes = chat.handleCommand('Sender', cmd)
      expect(filterDispatches(wRes, 'Squelcher')).toEqual([])
      expect(wRes).toHaveLength(1)
      expect(wRes[0]!.targetAccount).toBe('Sender')
      expect(wRes[0]!.event.kind).toBe('whisperSent')
      const joined = JSON.stringify(wRes)
      expect(joined).not.toContain('Secret DND reason')
      expect(joined).not.toContain('Secret away reason')
    }
    const directW = chat.whisper('Sender', '*Squelcher', 'direct hi')
    expect(filterDispatches(directW, 'Squelcher')).toEqual([])
    expect(directW).toHaveLength(1)
    expect(directW[0]!.event.kind).toBe('whisperSent')

    // 4. Non-squelched DND recipient preserves existing #2206 unavailable notice
    const dndW = chat.handleCommand('Sender', '/w BusyOne hi')
    expect(filterDispatches(dndW, 'DndOnly')).toEqual([])
    expect(findDispatch(dndW, 'Sender', 'info')?.event.text).toContain('Farming Mephisto')

    // 5. Friend presence notifications suppressed for squelching friend, delivered to non-squelching friend
    const notifRes = chat.buildFriendNotificationDispatches(
      'Sender',
      ['Squelcher', 'Neutral'],
      'Your friend Talker (*Sender) has entered Battle.net.',
    )
    expect(filterDispatches(notifRes, 'Squelcher')).toEqual([])
    expect(findDispatch(notifRes, 'Neutral', 'info')?.event.text).toBe(
      'Your friend Talker (*Sender) has entered Battle.net.',
    )

    // 6. System/admin broadcasts and channel moderation notices are NEVER suppressed by squelch
    const globalBc = chat.broadcastGlobal('Server restart in 5m', 'Server')
    expect(findDispatch(globalBc, 'Squelcher', 'broadcast')).toBeDefined()
    const chanBc = chat.broadcastChannel('CustomRoom', 'Channel notice', 'Server')
    expect(findDispatch(chanBc, 'Squelcher', 'broadcast')).toBeDefined()

    // Sender is op of CustomRoom (first joined); Sender's /kick notice MUST still reach Squelcher
    const kickRes = chat.handleCommand('Sender', '/kick Listener test')
    expect(findDispatch(kickRes, 'Squelcher', 'info')?.event.text).toContain('was kicked')
  })

  it('computes per-viewer CHAT_USER_FLAGS.squelched (0x20) across showUser, join, leave, op handover, /op, listUsersForViewer, and idempotent live sync', async () => {
    const { accounts, chat } = await createChatHarness()
    await seedAccounts(accounts, ['OpUser', 'TargetUser', 'Squelcher', 'Neutral'])

    // OpUser creates CustomOpRoom (becomes op 0x02)
    chat.connect('OpUser', { charName: 'Founder', channel: 'CustomOpRoom' })
    // Squelcher joins with TargetUser & OpUser ALREADY squelched on connect (hydrated list!)
    const sqJoin = chat.connect('Squelcher', {
      charName: 'Blocker',
      channel: 'CustomOpRoom',
      squelchedAccounts: ['OpUser', 'TargetUser'],
    })
    // showUser to Squelcher MUST have 0x20 | 0x02 on OpUser
    const showOpToSq = sqJoin.find(
      (d) =>
        d.targetAccount === 'Squelcher' &&
        d.event.kind === 'showUser' &&
        d.event.username === 'Founder',
    )
    expect(showOpToSq).toBeDefined()
    expect((showOpToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect((showOpToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(
      CHAT_USER_FLAGS.operator,
    )

    // Neutral joins -> sees OpUser with 0x02 ONLY (NO 0x20!)
    const neuJoin = chat.connect('Neutral', { charName: 'Watcher', channel: 'CustomOpRoom' })
    const showOpToNeu = neuJoin.find(
      (d) =>
        d.targetAccount === 'Neutral' &&
        d.event.kind === 'showUser' &&
        d.event.username === 'Founder',
    )
    expect((showOpToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)
    expect((showOpToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(
      CHAT_USER_FLAGS.operator,
    )

    // TargetUser joins -> join event to Squelcher has 0x20, join event to Neutral does NOT!
    const targetJoin = chat.connect('TargetUser', { charName: 'Heir', channel: 'CustomOpRoom' })
    const joinToSq = targetJoin.find(
      (d) => d.targetAccount === 'Squelcher' && d.event.kind === 'join',
    )
    const joinToNeu = targetJoin.find(
      (d) => d.targetAccount === 'Neutral' && d.event.kind === 'join',
    )
    expect((joinToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect((joinToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)

    // listUsersForViewer reflects per-viewer 0x20 accurately
    const rosterSq = chat.listUsersForViewer('CustomOpRoom', 'Squelcher')
    const rosterNeu = chat.listUsersForViewer('CustomOpRoom', 'Neutral')
    const targetForSq = rosterSq.find((u) => u.accountName === 'TargetUser')!
    const targetForNeu = rosterNeu.find((u) => u.accountName === 'TargetUser')!
    expect(targetForSq.userFlags & CHAT_USER_FLAGS.squelched).toBe(CHAT_USER_FLAGS.squelched)
    expect(targetForNeu.userFlags & CHAT_USER_FLAGS.squelched).toBe(0)

    // /op TargetUser -> BOTH oldOpFlagsEvent and newOpFlagsEvent MUST preserve per-viewer 0x20!
    const opRes = chat.handleCommand('OpUser', '/op Heir')
    const oldOpToSq = opRes.find(
      (d) =>
        d.targetAccount === 'Squelcher' &&
        d.event.kind === 'userFlags' &&
        d.event.username === 'Founder',
    )
    const newOpToSq = opRes.find(
      (d) =>
        d.targetAccount === 'Squelcher' &&
        d.event.kind === 'userFlags' &&
        d.event.username === 'Heir',
    )
    const oldOpToNeu = opRes.find(
      (d) =>
        d.targetAccount === 'Neutral' &&
        d.event.kind === 'userFlags' &&
        d.event.username === 'Founder',
    )
    const newOpToNeu = opRes.find(
      (d) =>
        d.targetAccount === 'Neutral' &&
        d.event.kind === 'userFlags' &&
        d.event.username === 'Heir',
    )
    expect((oldOpToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect((oldOpToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(0)
    expect((newOpToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect((newOpToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(
      CHAT_USER_FLAGS.operator,
    )
    expect((oldOpToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)
    expect((newOpToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)
    expect((newOpToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(
      CHAT_USER_FLAGS.operator,
    )

    // Designate Founder as heir, then TargetUser leaves -> leave event + op-handover userFlags preserve per-viewer 0x20!
    chat.handleCommand('TargetUser', '/designate Founder')
    const leaveRes = chat.disconnect('TargetUser')
    const leaveToSq = leaveRes.find(
      (d) =>
        d.targetAccount === 'Squelcher' &&
        d.event.kind === 'leave' &&
        d.event.username === 'Heir',
    )
    const leaveToNeu = leaveRes.find(
      (d) =>
        d.targetAccount === 'Neutral' &&
        d.event.kind === 'leave' &&
        d.event.username === 'Heir',
    )
    const handoverToSq = leaveRes.find(
      (d) =>
        d.targetAccount === 'Squelcher' &&
        d.event.kind === 'userFlags' &&
        d.event.username === 'Founder',
    )
    const handoverToNeu = leaveRes.find(
      (d) =>
        d.targetAccount === 'Neutral' &&
        d.event.kind === 'userFlags' &&
        d.event.username === 'Founder',
    )
    expect((leaveToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect((leaveToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)
    expect((handoverToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect((handoverToSq!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(
      CHAT_USER_FLAGS.operator,
    )
    expect((handoverToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)
    expect((handoverToNeu!.event.userFlags ?? 0) & CHAT_USER_FLAGS.operator).toBe(
      CHAT_USER_FLAGS.operator,
    )

    // Idempotent addUserSquelch / removeUserSquelch (2nd call returns [])
    const add1 = chat.addUserSquelch('Neutral', 'OpUser')
    expect(add1).toHaveLength(1)
    expect((add1[0]!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )
    expect(chat.addUserSquelch('Neutral', 'OpUser')).toEqual([])

    const rem1 = chat.removeUserSquelch('Neutral', 'OpUser')
    expect(rem1).toHaveLength(1)
    expect((rem1[0]!.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(0)
    expect(chat.removeUserSquelch('Neutral', 'OpUser')).toEqual([])
  })

  it('handles post-await disconnect safely, buildMotdDispatches, fallback when social is omitted, and /help <= 326 chars', async () => {
    // 1. Post-await disconnect safety
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    await seedAccounts(accounts, ['Leaver', 'Peer'])
    const baseStore = new InMemorySocialStore()
    let releaseGet!: () => void
    const deferredGet = new Promise<void>((res) => {
      releaseGet = res
    })
    const slowStore: SocialStore = {
      get: async (acct) => {
        await deferredGet
        return await baseStore.get(acct)
      },
      save: (rec) => baseStore.save(rec),
      listAll: () => baseStore.listAll(),
      withSocialLock: (acct, fn) => baseStore.withSocialLock(acct, fn),
    }
    const slowSocial = new SocialService({ store: slowStore, accounts, clock })
    const slowChat = new ChatChannelService({ clock, social: slowSocial })
    slowChat.connect('Leaver', { charName: 'Vanish' })

    const inFlight = slowChat.handleCommandAsync('Leaver', '/f l')
    slowChat.disconnect('Leaver')
    releaseGet()
    expect(await inFlight).toEqual([])

    // 2. buildMotdDispatches
    const motdDispatches = slowChat.buildMotdDispatches('Leaver', ['Line A', 'Line B'])
    expect(motdDispatches).toHaveLength(2)
    expect(motdDispatches.map((d) => d.event.text)).toEqual(['Line A', 'Line B'])
    expect(motdDispatches.every((d) => d.event.kind === 'info' && d.event.eventId === CHAT_EVENT_IDS.info)).toBe(true)

    // 3. Fallback when `social` is omitted
    const standalone = new ChatChannelService({ maxSquelched: 1 })
    standalone.connect('Solo', { charName: 'LoneHero', channel: 'Diablo II' })
    standalone.connect('Noisy', { charName: 'Spammer', channel: 'Diablo II' })
    standalone.connect('Third', { charName: 'Extra', channel: 'Diablo II' })

    expect(standalone.getAsyncCommandCategory('/f l')).toBeNull()
    expect(standalone.getAsyncCommandCategory('/squelch Noisy')).toBeNull()
    expect(standalone.isAsyncCommand('/f a Noisy')).toBe(false)

    for (const cmd of ['/f l', '/friends list', '/f a Noisy']) {
      const res = standalone.handleCommand('Solo', cmd)
      expect(res).toHaveLength(1)
      expect(res[0]!.event).toMatchObject({
        kind: 'error',
        text: 'Friends list is unavailable.',
      })
    }

    // Synchronous in-memory /squelch, self-rejection, cap, say filtering, and /unsquelch
    expect(standalone.handleCommand('Solo', '/squelch LoneHero')[0]!.event.kind).toBe('error')
    const sqRes = standalone.handleCommand('Solo', '/ignore Spammer')
    expect(findDispatch(sqRes, 'Solo', 'userFlags')).toBeDefined()
    expect(standalone.isUserSquelched('Solo', 'Noisy')).toBe(true)
    expect(filterDispatches(standalone.say('Noisy', 'ignored!'), 'Solo')).toEqual([])
    // Cap = 1 blocks 2nd squelch
    expect(standalone.handleCommand('Solo', '/squelch Extra')[0]!.event.kind).toBe('error')
    // Unsquelch restores say delivery
    const unsqRes = standalone.handleCommand('Solo', '/unignore Spammer')
    expect(findDispatch(unsqRes, 'Solo', 'userFlags')).toBeDefined()
    expect(standalone.isUserSquelched('Solo', 'Noisy')).toBe(false)
    expect(findDispatch(standalone.say('Noisy', 'back!'), 'Solo', 'talk')?.event.text).toBe('back!')

    // 4. /help and /? single-dispatch <= 326 chars with all 18 prior + 6 new command keywords
    const requiredKeywords = [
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
    ] as const
    for (const cmd of ['/help', '/?']) {
      const helpRes = standalone.handleCommand('Solo', cmd)
      expect(helpRes).toHaveLength(1)
      expect(helpRes[0]!.event.kind).toBe('info')
      expect(helpRes[0]!.event.text.length).toBeLessThanOrEqual(326)
      for (const kw of requiredKeywords) {
        expect(helpRes[0]!.event.text).toContain(kw)
      }
    }
  })

  it('eliminates (squelched=true, dnd=true) oracle on BOTH /w and /f m when only online mutual friend has DND and squelched sender', async () => {
    const { accounts, social, chat } = await createChatHarness()
    await seedAccounts(accounts, ['Alice', 'Bob'])

    chat.connect('Alice', { charName: 'AliceSorc', channel: 'Diablo II' })
    chat.connect('Bob', { charName: 'BobBarb', channel: 'Diablo II' })

    // Mutual friends: Alice is Bob's ONLY online mutual friend.
    await social.addFriend('Alice', 'Bob')
    await social.addFriend('Bob', 'Alice')

    // Alice enables /dnd SecretDnd99 AND squelches Bob.
    chat.handleCommand('Alice', '/dnd SecretDnd99')
    await chat.handleCommandAsync('Alice', '/squelch Bob')
    expect(chat.isUserSquelched('Alice', 'Bob')).toBe(true)
    expect(chat.getUserDndMessage('Alice')).toBe('SecretDnd99')

    // 1. Bob sends `/w Alice hi` (and `*Alice`) -> Alice gets 0 whispers, Bob gets ONLY whisperSent, ZERO DND leak!
    for (const cmd of ['/w Alice hi', '/w *Alice hi']) {
      const wRes = chat.handleCommand('Bob', cmd)
      expect(filterDispatches(wRes, 'Alice')).toEqual([])
      expect(wRes).toHaveLength(1)
      expect(wRes[0]!.targetAccount).toBe('Bob')
      expect(wRes[0]!.event.kind).toBe('whisperSent')
      expect(wRes[0]!.event.eventId).toBe(CHAT_EVENT_IDS.whisperSent)
      expect(JSON.stringify(wRes)).not.toContain('SecretDnd99')
      expect(JSON.stringify(wRes)).not.toContain('unavailable')
    }

    // 2. Bob sends `/f m hi` -> Alice gets 0 whispers, Bob STILL gets whisperSent (never "None of your mutual friends..."!).
    const fmRes = await chat.handleCommandAsync('Bob', '/f m hi')
    expect(filterDispatches(fmRes, 'Alice')).toEqual([])
    expect(fmRes).toHaveLength(1)
    expect(fmRes[0]!.targetAccount).toBe('Bob')
    expect(fmRes[0]!.event).toMatchObject({
      eventId: CHAT_EVENT_IDS.whisperSent,
      kind: 'whisperSent',
      username: 'your friends',
      text: 'hi',
    })
    expect(findDispatch(fmRes, 'Bob', 'info')).toBeUndefined()
    expect(JSON.stringify(fmRes)).not.toContain('SecretDnd99')
  })

  it('prevents stale post-lock live squelch overwrites when WS /squelch (incl. alreadySquelched) or /unsquelch interleaves with concurrent SocialService mutations', async () => {
    const clock = createFakeClock()
    const accounts = new InMemoryAccountStore()
    await seedAccounts(accounts, ['Alice', 'Bob'])

    const baseStore = new InMemorySocialStore()
    let afterNextLockRelease: (() => Promise<void>) | undefined
    const racingStore: SocialStore = {
      get: (acct) => baseStore.get(acct),
      save: (rec) => baseStore.save(rec),
      listAll: () => baseStore.listAll(),
      withSocialLock: async <T>(acct: string, fn: () => Promise<T>): Promise<T> => {
        const res = await baseStore.withSocialLock(acct, fn)
        if (afterNextLockRelease !== undefined) {
          const hook = afterNextLockRelease
          afterNextLockRelease = undefined
          await hook()
        }
        return res
      },
    }

    let chat!: ChatChannelService
    const social = new SocialService({
      store: racingStore,
      accounts,
      clock,
      onSquelchChanged: (owner, action, target) => {
        if (action === 'add') {
          chat.addUserSquelch(owner, target)
        } else {
          chat.removeUserSquelch(owner, target)
        }
      },
    })
    chat = new ChatChannelService({ clock, social })
    chat.connect('Alice', { charName: 'AliceChar', channel: 'Diablo II' })
    chat.connect('Bob', { charName: 'BobChar', channel: 'Diablo II' })

    // Case 1: Fresh WS `/squelch Bob` releases lock -> concurrent `social.unsquelch('Alice', 'Bob')`
    // completes BEFORE handleCommandAsync resumes -> disk & live chat MUST both be `false`!
    afterNextLockRelease = async () => {
      await social.unsquelch('Alice', 'Bob')
    }
    await chat.handleCommandAsync('Alice', '/squelch Bob')
    expect(await social.isSquelched('Alice', 'Bob')).toBe(false)
    expect(chat.isUserSquelched('Alice', 'Bob')).toBe(false)

    // Case 2: Already-squelched (`alreadySquelched: true`) WS `/squelch Bob` releases lock ->
    // concurrent `social.unsquelch('Alice', 'Bob')` runs before handleCommandAsync resumes ->
    // disk & live chat MUST both be `false`!
    await social.squelch('Alice', 'Bob')
    expect(chat.isUserSquelched('Alice', 'Bob')).toBe(true)
    afterNextLockRelease = async () => {
      await social.unsquelch('Alice', 'Bob')
    }
    const alreadyRes = await chat.handleCommandAsync('Alice', '/squelch Bob')
    expect(findDispatch(alreadyRes, 'Alice', 'info')?.event.text).toBe('Bob is already squelched.')
    expect(await social.isSquelched('Alice', 'Bob')).toBe(false)
    expect(chat.isUserSquelched('Alice', 'Bob')).toBe(false)

    // Case 3: Symmetric WS `/unsquelch Bob` releases lock -> concurrent `social.squelch('Alice', 'Bob')`
    // completes BEFORE handleCommandAsync resumes -> disk & live chat MUST both be `true`!
    await social.squelch('Alice', 'Bob')
    expect(chat.isUserSquelched('Alice', 'Bob')).toBe(true)
    afterNextLockRelease = async () => {
      await social.squelch('Alice', 'Bob')
    }
    await chat.handleCommandAsync('Alice', '/unsquelch Bob')
    expect(await social.isSquelched('Alice', 'Bob')).toBe(true)
    expect(chat.isUserSquelched('Alice', 'Bob')).toBe(true)

    // Case 4: Even WITHOUT onSquelchChanged wired, `alreadySquelched: true` must NOT re-add after concurrent unsquelch!
    const baseStore2 = new InMemorySocialStore()
    let afterRelease2: (() => Promise<void>) | undefined
    const racingStore2: SocialStore = {
      get: (acct) => baseStore2.get(acct),
      save: (rec) => baseStore2.save(rec),
      listAll: () => baseStore2.listAll(),
      withSocialLock: async <T>(acct: string, fn: () => Promise<T>): Promise<T> => {
        const res = await baseStore2.withSocialLock(acct, fn)
        if (afterRelease2 !== undefined) {
          const hook = afterRelease2
          afterRelease2 = undefined
          await hook()
        }
        return res
      },
    }
    const socialNoHook = new SocialService({ store: racingStore2, accounts, clock })
    const chatNoHook = new ChatChannelService({ clock, social: socialNoHook })
    chatNoHook.connect('Alice', { charName: 'AliceChar', channel: 'Diablo II' })
    chatNoHook.connect('Bob', { charName: 'BobChar', channel: 'Diablo II' })
    await chatNoHook.handleCommandAsync('Alice', '/squelch Bob')
    expect(chatNoHook.isUserSquelched('Alice', 'Bob')).toBe(true)
    afterRelease2 = async () => {
      await socialNoHook.unsquelch('Alice', 'Bob')
      chatNoHook.removeUserSquelch('Alice', 'Bob')
    }
    await chatNoHook.handleCommandAsync('Alice', '/squelch Bob')
    expect(await socialNoHook.isSquelched('Alice', 'Bob')).toBe(false)
    expect(chatNoHook.isUserSquelched('Alice', 'Bob')).toBe(false)
  })
})

describe('MotdService.setMotd Concurrency Serialization & Error Recovery', () => {
  it('serializes concurrent setMotd calls (delayed first, failing middle, fast third) so snapshot matches persisted store without poisoning queue', async () => {
    const clock = createFakeClock(1_700_000_000_000)
    let persisted: RealmMotdRecord | null = null
    const setOrder: string[] = []
    let releaseSlowFirst!: () => void
    const slowFirstGate = new Promise<void>((res) => {
      releaseSlowFirst = res
    })
    let slowFirstStarted!: () => void
    const slowFirstStartedPromise = new Promise<void>((res) => {
      slowFirstStarted = res
    })

    const gatedStore: MotdStore = {
      get: async () => persisted,
      set: async (record: RealmMotdRecord) => {
        setOrder.push(record.text)
        if (record.text === 'Slow First') {
          slowFirstStarted()
          await slowFirstGate
        } else if (record.text === 'Failing Second') {
          throw new RealmDomainError('STORAGE_ERROR', 'Simulated disk failure', 500)
        }
        persisted = record
        return record
      },
    }

    const motd = new MotdService({ store: gatedStore, clock })
    await motd.init()

    // Launch all 3 concurrently: delayed 1st, failing 2nd, fast 3rd
    const p1 = motd.setMotd('Slow First', 'ops-1')
    clock.advance(1_000)
    const p2 = motd.setMotd('Failing Second', 'ops-2')
    clock.advance(1_000)
    const p3 = motd.setMotd('Fast Third', 'ops-3')

    // Confirm 1st is in flight and 2nd/3rd have NOT overtaken it yet
    await slowFirstStartedPromise
    expect(setOrder).toEqual(['Slow First'])

    // Release 1st -> 1st succeeds, 2nd rejects without poisoning queue, 3rd runs & wins!
    releaseSlowFirst()
    const [r1, r2, r3] = await Promise.allSettled([p1, p2, p3])
    expect(r1.status).toBe('fulfilled')
    if (r1.status === 'fulfilled') {
      expect(r1.value.text).toBe('Slow First')
    }
    expect(r2.status).toBe('rejected')
    if (r2.status === 'rejected') {
      expect(r2.reason).toBeInstanceOf(RealmDomainError)
      expect((r2.reason as RealmDomainError).code).toBe('STORAGE_ERROR')
    }
    expect(r3.status).toBe('fulfilled')
    if (r3.status === 'fulfilled') {
      expect(r3.value.text).toBe('Fast Third')
    }

    expect(setOrder).toEqual(['Slow First', 'Failing Second', 'Fast Third'])
    expect(motd.getMotd().text).toBe('Fast Third')
    expect((await gatedStore.get())?.text).toBe('Fast Third')

    // Also verify slow-vs-fast 2-call race without error preserves final persisted text
    let releaseSlowA!: () => void
    const slowAGate = new Promise<void>((res) => {
      releaseSlowA = res
    })
    let persisted2: RealmMotdRecord | null = null
    const store2: MotdStore = {
      get: async () => persisted2,
      set: async (record: RealmMotdRecord) => {
        if (record.text === 'Slow A') {
          await slowAGate
        }
        persisted2 = record
        return record
      },
    }
    const motd2 = new MotdService({ store: store2, clock })
    const pA = motd2.setMotd('Slow A')
    const pB = motd2.setMotd('Fast B')
    releaseSlowA()
    await Promise.all([pA, pB])
    expect(motd2.getMotd().text).toBe('Fast B')
    expect((await store2.get())?.text).toBe('Fast B')
  })
})
