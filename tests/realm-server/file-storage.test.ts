/**
 * Atomic file-backed `FileRealmStorage` & `NodeRealmPasswordHasher` tests:
 * - Atomic writes with zero leftover temp files
 * - Bijective `%xx` filename encoding for legacy PvPGN usernames (`[clan]bob`) & traversal defense
 * - Exclusive `O_CREAT | O_EXCL` locks, concurrent race safety, in-place transitions, and
 *   TOCTOU-free `pendingAdminHold` handoff (`ingame -> admin_maintenance` with zero unlock gap)
 * - Crash recovery (`recoverStaleLocks`) + orphan temp cleanup + corrupt live `.d2s` auto-restore
 * - Pre-overwrite `.d2s` corruption guard + bounded backup ring rotation + rollback
 * - Per-key async mutex concurrency stress (account cap, saves, ladder upserts)
 * - `scrypt-v1` + `xsha1-v1` verification contract
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startRealmServer, type RealmLogEntry } from '../../realm-server/index.ts'
import {
  FileRealmStorage,
  KeyedAsyncMutex,
  SESSION_RECORD_SCHEMA_VERSION,
  hashSessionToken,
} from '../../realm-server/storage/file-storage.ts'
import {
  DEFAULT_SCRYPT_PARAMS,
  NodeRealmPasswordHasher,
  formatPvpgnPasshash1,
} from '../../realm-server/storage/password-hasher.ts'
import {
  extractCharSummaryFromD2s,
  readD2s,
  writeD2sSave113c,
} from '../../src/netproto/index.ts'
import {
  RealmDomainError,
  SessionService,
  buildStarterRealmD2s113c,
  charSummaryToJson,
  decodeSafeStorageKey,
  encodeSafeStorageKey,
  unixSecondsToWindowsFileTime,
  type RealmCharacterMeta,
  type RealmSessionRecord,
  type StaleLockRecoveryEntry,
} from '../../src/server-host/index.ts'
import { FAST_SCRYPT_PARAMS } from './daemon-test-helpers.ts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'd2web-realm-storage-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeMetaAndSave(
  charName: string,
  accountName: string,
  level = 1,
  gold = 0,
): { readonly meta: RealmCharacterMeta; readonly d2s: Uint8Array } {
  let d2s = buildStarterRealmD2s113c({
    name: charName,
    classId: 1,
    expansion: true,
    hardcore: false,
    ladder: true,
    mapSeed: 0x13572468,
    timestampSec: 1_700_000_000,
  })
  if (level !== 1 || gold !== 0) {
    const decoded = readD2s(d2s)
    d2s = writeD2sSave113c({
      ...decoded,
      level,
      attributes: { ...decoded.attributes, level, experience: level * 1000, gold },
    })
  }
  const meta: RealmCharacterMeta = {
    charName,
    accountName,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    playerInfoFileTime: unixSecondsToWindowsFileTime(1_700_000_000),
    summary: charSummaryToJson(extractCharSummaryFromD2s(d2s)),
  }
  return { meta, d2s }
}

async function listAllRelativeFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const ent of entries) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name
    if (ent.isDirectory()) {
      out.push(...(await listAllRelativeFiles(join(dir, ent.name), rel)))
    } else {
      out.push(rel)
    }
  }
  return out
}

describe('Safe `%xx` Storage Key Encoding', () => {
  it('encodes legacy PvPGN names, edge dots, and Windows reserved stems bijectively and rejects traversal', () => {
    expect(encodeSafeStorageKey('[clan]bob')).toBe('%5bclan%5dbob')
    expect(encodeSafeStorageKey("Foo'Bar")).toBe('foo%27bar')
    expect(encodeSafeStorageKey('.leading')).toBe('%2eleading')
    expect(encodeSafeStorageKey('trailing.')).toBe('trailing%2e')
    expect(encodeSafeStorageKey('CON')).toBe('%63on')
    expect(encodeSafeStorageKey('nul.txt')).toBe('%6eul.txt')
    expect(encodeSafeStorageKey('com1')).toBe('%63om1')
    expect(encodeSafeStorageKey('lpt9.a')).toBe('%6cpt9.a')
    expect(encodeSafeStorageKey('{Tag}^One*2%3')).toBe('%7btag%7d%5eone%2a2%253')
    for (const sample of ['[Clan]Bob_1-2.3%x', '.dot', 'dot.', 'con', 'prn.x', "Foo'Bar"]) {
      expect(decodeSafeStorageKey(encodeSafeStorageKey(sample))).toBe(sample.toLowerCase())
    }
    // Collision-free between raw '%' and encoded char
    expect(encodeSafeStorageKey('a[b')).not.toBe(encodeSafeStorageKey('a%5bb'))

    for (const bad of ['', '.', '..', '../etc', 'a..b', 'a/b', 'a\\b', 'a:b', 'a\0b', 'a\nb']) {
      expect(() => encodeSafeStorageKey(bad)).toThrow(RealmDomainError)
    }
  })
})

describe('FileRealmStorage: Atomicity, O_EXCL Locks, Crash Recovery, Backup Ring & Concurrency', () => {
  it('writes accounts/chars/ladder/sessions atomically with safe `%xx` filenames and zero leftover tmp files', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir })
    const init = await storage.init('boot-alpha')
    expect(init.bootId).toBe('boot-alpha')
    expect(init.recoveredLocks).toEqual([])

    await storage.accounts.create({
      username: '[Clan]Bob',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('secret') },
      banned: false,
      createdAt: 1000,
    })
    expect(existsSync(join(dir, 'accounts', '%5bclan%5dbob.json'))).toBe(true)
    expect((await storage.accounts.getByUsername('[clan]bob'))?.username).toBe('[Clan]Bob')
    expect((await storage.accounts.search('clan')).map((a) => a.username)).toEqual(['[Clan]Bob'])

    const { meta, d2s } = makeMetaAndSave('SorcOne', '[Clan]Bob')
    await storage.characters.create(meta, d2s)
    const loaded = await storage.characters.get('sorcone')
    expect(loaded?.meta.charName).toBe('SorcOne')
    expect(loaded?.d2sBytes).toEqual(d2s)

    await storage.ladder.upsertEntry({
      mode: 'sc_exp',
      name: 'SorcOne',
      charClass: 1,
      level: 12,
      experience: 90_000,
      hardcore: false,
      dead: false,
      expansion: true,
      ladder: true,
      updatedAt: 2000,
    })
    const q = await storage.ladder.query({ mode: 'sc_exp' })
    expect(q.total).toBe(1)
    expect(q.entries[0]!.name).toBe('SorcOne')

    await storage.sessions.set({
      token: 'tok-1',
      accountName: '[Clan]Bob',
      createdAt: 1000,
      expiresAt: 5000,
      lastSeenAt: 1000,
    })
    expect((await storage.sessions.get('tok-1'))?.accountName).toBe('[Clan]Bob')
    expect(await storage.sessions.pruneExpired(5000)).toBe(1)
    expect(await storage.sessions.get('tok-1')).toBeNull()

    // Zero leftover *.tmp.* files anywhere under dataDir
    const allFiles = await listAllRelativeFiles(dir)
    expect(allFiles.filter((f) => f.includes('.tmp.'))).toEqual([])
    expect(storage.stats.getStorageErrorCount()).toBe(0)
  })

  it('enforces O_EXCL exclusive locks, atomic transitionLockOwner, and TOCTOU-free pendingAdminHold handoff', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir })
    await storage.init('boot-1')

    // Race 10 concurrent acquisitions -> strictly 1 succeeds, 9 get CHARACTER_LOCKED
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, (_, idx) =>
        storage.locks.acquireCharLock('HeroLock', {
          accountName: 'Acct',
          state: 'pending',
          bootId: 'boot-1',
          lockToken: `tok-${idx}`,
          acquiredAt: 100 + idx,
          gameId: 10 + idx,
        }),
      ),
    )
    const winners = attempts.filter((r) => r.status === 'fulfilled')
    const losers = attempts.filter((r) => r.status === 'rejected')
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(9)
    for (const l of losers) {
      if (l.status === 'rejected') {
        expect((l.reason as RealmDomainError).code).toBe('CHARACTER_LOCKED')
      }
    }

    // Also prove raw second storage instance (simulating another process) hits O_EXCL EEXIST
    const externalInstance = new FileRealmStorage({ dataDir: dir })
    await expect(
      externalInstance.locks.acquireCharLock('HeroLock', {
        accountName: 'Acct',
        state: 'pending',
        bootId: 'boot-2',
        lockToken: 'tok-ext',
        acquiredAt: 200,
      }),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })

    const winnerToken =
      winners[0]!.status === 'fulfilled' ? winners[0]!.value.lockToken : ''
    // Wrong token rejected
    await expect(
      storage.locks.transitionCharLock('HeroLock', 'wrong-token', { state: 'ingame' }),
    ).rejects.toMatchObject({ code: 'LOCK_TOKEN_MISMATCH' })

    // pending -> ingame -> pendingAdminHold -> release hands off directly to admin_maintenance
    const ingame = await storage.locks.transitionCharLock('HeroLock', winnerToken, {
      state: 'ingame',
      workerId: 2,
    })
    expect(ingame.state).toBe('ingame')
    expect(ingame.owner).toBe('game')
    expect(ingame.workerId).toBe(2)

    // C4 holder validation: empty token / same-as-game token rejected
    await expect(storage.locks.setPendingAdminHold('HeroLock', true)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', true, winnerToken),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    // Arm hold by admin-1 -> concurrent hold by admin-2 rejected with 409 CHARACTER_LOCKED
    await storage.locks.setPendingAdminHold('HeroLock', true, 'admin-tok-42')
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', true, 'admin-tok-hijack'),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })
    // Cancel with wrong token rejected with LOCK_TOKEN_MISMATCH
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', false, 'admin-tok-wrong'),
    ).rejects.toMatchObject({ code: 'LOCK_TOKEN_MISMATCH' })

    // Release by game transitions in-place to admin_maintenance owned strictly by admin-tok-42
    const released = await storage.locks.releaseCharLock('HeroLock', winnerToken)
    expect(released).toBe(false) // Handed off in-place, never unlocked!
    const heldLock = await storage.locks.getCharLock('HeroLock')
    expect(heldLock?.state).toBe('admin_maintenance')
    expect(heldLock?.owner).toBe('admin_maintenance')
    expect(heldLock?.lockToken).toBe('admin-tok-42')
    expect(heldLock?.pendingAdminHold).toBeUndefined()
    expect(heldLock?.adminHoldToken).toBeUndefined()
    expect(existsSync(join(dir, 'locks', 'herolock.lock.json'))).toBe(true)

    // Duplicate release by game token MUST fail with LOCK_TOKEN_MISMATCH & preserve admin_maintenance!
    await expect(storage.locks.releaseCharLock('HeroLock', winnerToken)).rejects.toMatchObject({
      code: 'LOCK_TOKEN_MISMATCH',
    })
    expect((await storage.locks.getCharLock('HeroLock'))?.state).toBe('admin_maintenance')
    // Arming another hold while already in admin_maintenance rejected with 409
    await expect(
      storage.locks.setPendingAdminHold('HeroLock', true, 'admin-tok-other'),
    ).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })

    // Direct transitionLockOwner + final release
    const reowned = await storage.locks.transitionLockOwner('HeroLock', 'admin-tok-42', {
      state: 'admin_maintenance',
      owner: 'admin_maintenance',
      lockToken: 'admin-tok-99',
    })
    expect(reowned.lockToken).toBe('admin-tok-99')
    expect(await storage.locks.releaseCharLock('HeroLock', 'admin-tok-99')).toBe(true)
    expect(await storage.locks.getCharLock('HeroLock')).toBeNull()
  })

  it('recovers stale locks from old boots, cleans orphan tmp files, and auto-restores corrupt live .d2s from latest backup', async () => {
    const dir = await makeTempDir()
    const warnings: StaleLockRecoveryEntry[] = []
    const storage1 = new FileRealmStorage({ dataDir: dir })
    await storage1.init('boot-old')

    const v1 = makeMetaAndSave('CrashVictim', 'Acct', 1, 100)
    await storage1.characters.create(v1.meta, v1.d2s)
    const v2 = makeMetaAndSave('CrashVictim', 'Acct', 2, 250)
    await storage1.characters.saveD2s('CrashVictim', v2.d2s, v2.meta.summary, 'periodic', 2000)

    // Lock from old boot + lock from new boot (should survive)
    await storage1.locks.acquireCharLock('CrashVictim', {
      accountName: 'Acct',
      state: 'ingame',
      bootId: 'boot-old',
      lockToken: 'old-tok',
      acquiredAt: 2000,
      gameId: 33,
    })
    await storage1.locks.acquireCharLock('LiveHero', {
      accountName: 'Acct',
      state: 'ingame',
      bootId: 'boot-new',
      lockToken: 'new-tok',
      acquiredAt: 3000,
      gameId: 34,
    })

    // Simulate corrupt live .d2s and orphan .tmp file left behind by a crash
    await writeFile(join(dir, 'chars', 'crashvictim.d2s'), new Uint8Array([1, 2, 3, 4]))
    await writeFile(join(dir, 'accounts', 'partial.json.tmp.99999.1'), '{broken')
    await writeFile(join(dir, 'backups', 'crashvictim', 'x.d2s.tmp.99999.2'), 'partial')

    const storage2 = new FileRealmStorage({
      dataDir: dir,
      onRecoveryWarning: (entry) => warnings.push(entry),
    })
    const init2 = await storage2.init('boot-new')
    expect(init2.cleanedTempFiles).toBe(2)
    expect(init2.recoveredLocks).toHaveLength(1)
    expect(warnings).toHaveLength(1)
    expect(init2.recoveredLocks[0]).toMatchObject({
      charName: 'CrashVictim',
      oldBootId: 'boot-old',
      gameId: 33,
      d2sValid: false,
    })
    expect(init2.recoveredLocks[0]!.restoredBackupId).toBeDefined()

    // Stale lock removed; live boot-new lock preserved; CrashVictim restored to valid backup v1!
    expect(await storage2.locks.getCharLock('CrashVictim')).toBeNull()
    expect((await storage2.locks.getCharLock('LiveHero'))?.bootId).toBe('boot-new')
    const restored = await storage2.characters.get('CrashVictim')
    expect(restored?.d2sBytes).toEqual(v1.d2s)
    expect(readD2s(restored!.d2sBytes).attributes.gold).toBe(100)

    // C2 regression: truncated/corrupt lock file on apostrophe char name (`Foo'Bar` -> `foo%27bar`)
    // with corrupt live `.d2s` + valid backup + corrupt `.meta.json` still restores `.d2s` cleanly!
    const apo1 = makeMetaAndSave("Foo'Bar", 'Acct', 1, 77)
    await storage2.characters.create(apo1.meta, apo1.d2s)
    const apo2 = makeMetaAndSave("Foo'Bar", 'Acct', 2, 199)
    await storage2.characters.saveD2s("Foo'Bar", apo2.d2s, apo2.meta.summary, 'leave', 4000)
    // Truncated lock JSON, corrupt live .d2s, corrupt .meta.json (array instead of object)
    await writeFile(join(dir, 'locks', 'foo%27bar.lock.json'), '{"charName": "Foo')
    await writeFile(join(dir, 'chars', 'foo%27bar.d2s'), new Uint8Array([9, 9, 9]))
    await writeFile(join(dir, 'chars', 'foo%27bar.meta.json'), '[1, 2, 3]')
    // Also a symlink temp file that cleanup must NOT follow/remove!
    const outsideTarget = join(await makeTempDir(), 'outside.txt')
    await writeFile(outsideTarget, 'keep-me')
    await symlink(outsideTarget, join(dir, 'accounts', 'sym.json.tmp.1234.1'))

    const storage3 = new FileRealmStorage({ dataDir: dir })
    const init3 = await storage3.init('boot-newest')
    const apoRec = init3.recoveredLocks.find((r) => r.charName.toLowerCase() === "foo'bar")
    expect(apoRec).toBeDefined()
    expect(apoRec?.oldBootId).toBe('<corrupt-lock>')
    expect(apoRec?.d2sValid).toBe(false)
    expect(apoRec?.restoredBackupId).toBeDefined()
    // Live .d2s restored without double-encoding `foo%27bar` -> `foo%2527bar`!
    const restoredRaw = new Uint8Array(await readFile(join(dir, 'chars', 'foo%27bar.d2s')))
    expect(restoredRaw).toEqual(apo1.d2s)
    expect(existsSync(join(dir, 'locks', 'foo%27bar.lock.json'))).toBe(false)
    expect(await readFile(outsideTarget, 'utf8')).toBe('keep-me')
    // Non-object JSON fails with STORAGE_ERROR and does NOT leak full dir path
    try {
      await storage3.characters.getMeta("Foo'Bar")
      throw new Error('Expected STORAGE_ERROR')
    } catch (err) {
      expect((err as RealmDomainError).code).toBe('STORAGE_ERROR')
      expect((err as Error).message).not.toContain(dir)
    }
  })

  it('rejects corrupt .d2s before overwriting live save, rotates bounded backup ring, and rolls back cleanly', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir, maxBackupsPerChar: 5 })
    await storage.init('boot-ring')

    const initial = makeMetaAndSave('RingHero', 'Acct', 1, 10)
    await storage.characters.create(initial.meta, initial.d2s)

    // Corrupt variants rejected before touching live save or backups
    const badMagic = initial.d2s.slice()
    badMagic[0] = 0x00
    const badVersion = initial.d2s.slice()
    badVersion[4] = 99
    const badChecksum = initial.d2s.slice()
    badChecksum[0x0c] = (badChecksum[0x0c]! ^ 0xff) & 0xff
    const truncated = initial.d2s.slice(0, 100)

    for (const corrupt of [badMagic, badVersion, badChecksum, truncated]) {
      await expect(
        storage.characters.saveD2s('RingHero', corrupt, initial.meta.summary, 'leave', 1500),
      ).rejects.toMatchObject({ code: 'CORRUPT_SAVE' })
    }
    expect((await storage.characters.get('RingHero'))?.d2sBytes).toEqual(initial.d2s)
    expect(await storage.characters.listBackups('RingHero')).toEqual([])

    // Perform 8 saves (gold 20..90); backups hold prior versions -> ring keeps 5 newest (gold 40..80)
    for (let i = 1; i <= 8; i++) {
      const next = makeMetaAndSave('RingHero', 'Acct', i + 1, (i + 1) * 10)
      await storage.characters.saveD2s('RingHero', next.d2s, next.meta.summary, 'periodic', 2000 + i)
    }
    const backups = await storage.characters.listBackups('RingHero')
    expect(backups).toHaveLength(5)
    const backupGolds: number[] = []
    for (const b of backups) {
      const bytes = await storage.characters.readBackup('RingHero', b.versionId)
      backupGolds.push(readD2s(bytes).attributes.gold)
    }
    expect(backupGolds).toEqual([80, 70, 60, 50, 40])

    // Roll back to oldest retained backup (gold = 40)
    const oldest = backups[4]!
    await storage.characters.restoreBackup('RingHero', oldest.versionId, 9000)
    const afterRollback = await storage.characters.get('RingHero')
    expect(readD2s(afterRollback!.d2sBytes).attributes.gold).toBe(40)
    expect(afterRollback?.meta.summary.level).toBe(4)
    // Current live (gold 90) was rotated as pre_rollback
    const afterBackups = await storage.characters.listBackups('RingHero')
    expect(afterBackups).toHaveLength(5)
    expect(afterBackups[0]!.reason).toBe('pre_rollback')
    expect(readD2s(await storage.characters.readBackup('RingHero', afterBackups[0]!.versionId)).attributes.gold).toBe(90)

    // Path traversal in backup versionId rejected
    await expect(storage.characters.readBackup('RingHero', '../evil.d2s')).rejects.toMatchObject({
      code: 'BACKUP_NOT_FOUND',
    })

    // I3: post-restart backup sequence monotonicity on identical (timestampMs, reason)
    const restarted = new FileRealmStorage({ dataDir: dir, maxBackupsPerChar: 5 })
    const sameTsA = makeMetaAndSave('RingHero', 'Acct', 10, 500)
    const sameTsB = makeMetaAndSave('RingHero', 'Acct', 11, 600)
    const rA = await restarted.characters.saveD2s('RingHero', sameTsA.d2s, sameTsA.meta.summary, 'periodic', 9000)
    const rB = await restarted.characters.saveD2s('RingHero', sameTsB.d2s, sameTsB.meta.summary, 'periodic', 9000)
    expect(rA.backupVersionId).not.toBe(rB.backupVersionId)

    // I3: delete removes backup ring so recreating same name never inherits old backups
    expect(await restarted.characters.delete('RingHero')).toBe(true)
    expect(await restarted.characters.listBackups('RingHero')).toEqual([])
    expect(existsSync(join(dir, 'backups', 'ringhero'))).toBe(false)

    // I3: restoreBackup does NOT snapshot corrupt live bytes into backup ring (maxBackups=1)
    const singleRing = new FileRealmStorage({ dataDir: await makeTempDir(), maxBackupsPerChar: 1 })
    await singleRing.init('boot-1b')
    const s1 = makeMetaAndSave('OneBak', 'Acct', 1, 11)
    const s2 = makeMetaAndSave('OneBak', 'Acct', 2, 22)
    await singleRing.characters.create(s1.meta, s1.d2s)
    const bInfo = await singleRing.characters.saveD2s('OneBak', s2.d2s, s2.meta.summary, 'leave', 1000)
    await writeFile(join(singleRing.dataDir, 'chars', 'onebak.d2s'), new Uint8Array([0, 0, 0]))
    const roll = await singleRing.characters.restoreBackup('OneBak', bInfo.backupVersionId!, 2000)
    expect(roll.backupVersionId).toBeNull()
    expect((await singleRing.characters.listBackups('OneBak')).map((b) => b.versionId)).toEqual([
      bInfo.backupVersionId,
    ])
  })

  it('serializes concurrent mutations via per-key async mutex (cap enforcement, saves, ladder, re-entrant account lock)', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir, maxBackupsPerChar: 20 })
    await storage.init('boot-conc')

    // 14 concurrent character creations with maxCharsPerAccount = 8 -> strictly 8 succeed!
    const names = [
      'CharA', 'CharB', 'CharC', 'CharD', 'CharE', 'CharF', 'CharG',
      'CharH', 'CharI', 'CharJ', 'CharK', 'CharL', 'CharM', 'CharN',
    ]
    const createResults = await Promise.allSettled(
      names.map((name) => {
        const { meta, d2s } = makeMetaAndSave(name, 'RaceAcct')
        return storage.characters.create(meta, d2s, { maxCharsPerAccount: 8 })
      }),
    )
    const createdOk = createResults.filter((r) => r.status === 'fulfilled')
    const createdErr = createResults.filter((r) => r.status === 'rejected')
    expect(createdOk).toHaveLength(8)
    expect(createdErr).toHaveLength(6)
    expect(await storage.characters.listByAccount('RaceAcct')).toHaveLength(8)

    // 10 concurrent ladder upserts -> zero lost updates
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        storage.ladder.upsertEntry({
          mode: 'hc_exp',
          name: `Runner${String.fromCharCode(65 + i)}`,
          charClass: (i % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
          level: 50 + i,
          experience: (50 + i) * 10_000,
          hardcore: true,
          dead: false,
          expansion: true,
          ladder: true,
          updatedAt: 1000 + i,
        }),
      ),
    )
    expect((await storage.ladder.query({ mode: 'hc_exp' })).total).toBe(10)

    // Re-entrant withAccountLock does not deadlock and serializes concurrent increments
    await storage.accounts.create({
      username: 'Counter',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('pw') },
      banned: false,
      createdAt: 1000,
      flags: 0,
    })
    await Promise.all(
      Array.from({ length: 8 }, () =>
        storage.accounts.withAccountLock('Counter', async () => {
          const cur = (await storage.accounts.getByUsername('Counter'))!
          await storage.accounts.update({ ...cur, flags: (cur.flags ?? 0) + 1 })
        }),
      ),
    )
    expect((await storage.accounts.getByUsername('Counter'))?.flags).toBe(8)
    const rawJson = await readFile(join(dir, 'accounts', 'counter.json'), 'utf8')
    expect(JSON.parse(rawJson).flags).toBe(8)

    // I4: detached task spawned inside runExclusive cannot bypass mutex after outer release!
    const mutex = new KeyedAsyncMutex()
    const events: string[] = []
    let triggerDetached!: () => void
    const detachedStart = new Promise<void>((res) => {
      triggerDetached = res
    })
    let detachedDone!: Promise<void>
    await mutex.runExclusive('k', async () => {
      detachedDone = detachedStart.then(() =>
        mutex.runExclusive('k', async () => {
          events.push('detached')
        }),
      )
    })
    await mutex.runExclusive('k', async () => {
      events.push('holder2-start')
      triggerDetached()
      await new Promise<void>((res) => setTimeout(res, 15))
      events.push('holder2-end')
    })
    await detachedDone
    expect(events).toEqual(['holder2-start', 'holder2-end', 'detached'])
  })
})

describe('NodeRealmPasswordHasher (`scrypt-v1` + PvPGN BE-word `xsha1-v1`)', () => {
  it('hashes and verifies scrypt-v1 (N=16384, r=8, p=1) and xsha1-v1 with upgrade signal', async () => {
    const hasher = new NodeRealmPasswordHasher()
    const h1 = await hasher.hashModern('MySecret123')
    const h2 = await hasher.hashModern('MySecret123')
    expect(h1.scheme).toBe('scrypt-v1')
    expect(h1.params).toEqual(DEFAULT_SCRYPT_PARAMS)
    expect(h1.saltHex).toHaveLength(32)
    expect(h1.hashHex).toHaveLength(128)
    expect(h1.saltHex).not.toBe(h2.saltHex)
    expect(h1.caseInsensitiveLegacy).toBe(false)

    expect(await hasher.verifyPassword('MySecret123', h1)).toEqual({ ok: true, needsUpgrade: false })
    expect(await hasher.verifyPassword('mysecret123', h1)).toEqual({ ok: false, needsUpgrade: false })
    expect(await hasher.verifyPassword('wrong', h1)).toEqual({ ok: false, needsUpgrade: false })

    // caseInsensitiveLegacy: true matches mixed case after hashing lowercased password
    const hLegacy = await hasher.hashModern('mysecret123', { caseInsensitiveLegacy: true })
    expect(await hasher.verifyPassword('MYSECRET123', hLegacy)).toEqual({ ok: true, needsUpgrade: false })
    expect(await hasher.verifyPassword('mysecret123', hLegacy)).toEqual({ ok: true, needsUpgrade: false })
    expect(await hasher.verifyPassword('other', hLegacy)).toEqual({ ok: false, needsUpgrade: false })

    // Legacy xsha1-v1 signals needsUpgrade: true on match
    const xshaHash = { scheme: 'xsha1-v1' as const, hex: formatPvpgnPasshash1('password') }
    expect(await hasher.verifyPassword('PASSWORD', xshaHash)).toEqual({ ok: true, needsUpgrade: true })
    expect(await hasher.verifyPassword('wrong', xshaHash)).toEqual({ ok: false, needsUpgrade: false })
    expect(await hasher.verifyPassword('password', { scheme: 'xsha1-v1', hex: 'not-40-hex' })).toEqual({
      ok: false,
      needsUpgrade: false,
    })

    // 32-byte scrypt keyLen also supported cleanly
    const hasher32 = new NodeRealmPasswordHasher({ keyLength: 32 })
    const h32 = await hasher32.hashModern('ShortKey32')
    expect(h32.hashHex).toHaveLength(64)
    expect(await hasher.verifyPassword('ShortKey32', h32)).toEqual({ ok: true, needsUpgrade: false })

    // C3: malformed stored records & excessive scrypt memory params (>128 MiB) fail closed without throwing
    expect(() => new NodeRealmPasswordHasher({ params: { N: 1048576, r: 64, p: 1 } })).toThrow(RangeError)
    expect(() => new NodeRealmPasswordHasher({ saltLength: 4 })).toThrow(RangeError)
    expect(
      await hasher.verifyPassword('pw', {
        scheme: 'scrypt-v1',
        saltHex: '00'.repeat(16),
        hashHex: '00'.repeat(64),
        params: { N: 1048576, r: 64, p: 1 },
      }),
    ).toEqual({ ok: false, needsUpgrade: false })
    expect(await hasher.verifyPassword('pw', null as unknown as typeof h1)).toEqual({
      ok: false,
      needsUpgrade: false,
    })
    expect(
      await hasher.verifyPassword('pw', { scheme: 'scrypt-v1', params: null } as unknown as typeof h1),
    ).toEqual({ ok: false, needsUpgrade: false })
    expect(await hasher.verifyPassword(123 as unknown as string, h1)).toEqual({
      ok: false,
      needsUpgrade: false,
    })
  })
})

function makeSessionRecord(
  token: string,
  accountName: string,
  overrides?: Partial<Omit<RealmSessionRecord, 'token' | 'accountName'>>,
): RealmSessionRecord {
  return {
    token,
    accountName,
    createdAt: overrides?.createdAt ?? 1_000,
    expiresAt: overrides?.expiresAt ?? 100_000,
    lastSeenAt: overrides?.lastSeenAt ?? 1_000,
    ...(overrides?.selectedCharName !== undefined
      ? { selectedCharName: overrides.selectedCharName }
      : {}),
  }
}

function sessionShardFilePath(dataDir: string, token: string): string {
  const hash = hashSessionToken(token)
  return join(dataDir, 'sessions', hash.slice(0, 2), `${hash}.json`)
}

function findSameShardTokenPair(prefix: string): readonly [string, string] {
  const seenByShard = new Map<string, string>()
  for (let i = 0; i < 4096; i++) {
    const candidate = `${prefix}-${i}`
    const shard = hashSessionToken(candidate).slice(0, 2)
    const prev = seenByShard.get(shard)
    if (prev !== undefined) {
      return [prev, candidate]
    }
    seenByShard.set(shard, candidate)
  }
  throw new Error('Failed to find two tokens sharing a 2-hex shard prefix')
}

describe('FileSessionStore: 256-way Sharded Atomic Storage, Concurrency, Migration & Resilience', () => {
  it('stores sessions in sharded <xx>/<sha256>.json (0o600), hides raw tokens from paths, validates records, and handles arbitrary token filenames safely', async () => {
    expect(SESSION_RECORD_SCHEMA_VERSION).toBe(2)
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir })
    const initRes = await storage.init('boot-sess-layout')
    expect(initRes.migratedLegacySessions).toBe(0)

    const rawBearer = randomBytes(32).toString('base64url')
    const expectedHash = createHash('sha256').update(rawBearer, 'utf8').digest('hex')
    expect(hashSessionToken(rawBearer)).toBe(expectedHash)
    expect(expectedHash).toMatch(/^[0-9a-f]{64}$/)

    const rec = makeSessionRecord(rawBearer, 'ShardAcct', {
      createdAt: 1_700_000_000_000,
      expiresAt: 1_700_086_400_000,
      lastSeenAt: 1_700_000_100_000,
      selectedCharName: 'ShardHero',
    })
    await storage.sessions.set(rec)

    const shardDir = join(dir, 'sessions', expectedHash.slice(0, 2))
    const filePath = join(shardDir, `${expectedHash}.json`)
    expect(existsSync(filePath)).toBe(true)
    expect(existsSync(join(dir, 'sessions', 'sessions.json'))).toBe(false)

    if (process.platform !== 'win32') {
      const st = await stat(filePath)
      expect(st.mode & 0o777).toBe(0o600)
    }

    const parsedDisk = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    expect(parsedDisk).toEqual({
      schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
      token: rawBearer,
      accountName: 'ShardAcct',
      createdAt: 1_700_000_000_000,
      expiresAt: 1_700_086_400_000,
      lastSeenAt: 1_700_000_100_000,
      selectedCharName: 'ShardHero',
    })
    expect(await storage.sessions.get(rawBearer)).toEqual(rec)

    // Reassigning an existing token to another account updates the account index cleanly.
    const movedRec = makeSessionRecord(rawBearer, 'OtherShardAcct', {
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      lastSeenAt: rec.lastSeenAt + 1000,
    })
    await storage.sessions.set(movedRec)
    expect(await storage.sessions.listByAccount('ShardAcct')).toEqual([])
    expect(await storage.sessions.listByAccount('OtherShardAcct')).toEqual([movedRec])
    const movedDisk = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    expect('selectedCharName' in movedDisk).toBe(false)

    // Empty / unknown tokens & malformed set() payloads
    expect(await storage.sessions.get('')).toBeNull()
    expect(await storage.sessions.delete('')).toBe(false)
    expect(await storage.sessions.get('never-existed-token')).toBeNull()
    expect(await storage.sessions.delete('never-existed-token')).toBe(false)

    const invalidRecords: readonly RealmSessionRecord[] = [
      makeSessionRecord('', 'ValidAcct'),
      makeSessionRecord('tok-blank-acct', '   '),
      makeSessionRecord('tok-nan-exp', 'ValidAcct', { expiresAt: Number.NaN }),
      makeSessionRecord('tok-inf-seen', 'ValidAcct', { lastSeenAt: Number.POSITIVE_INFINITY }),
      makeSessionRecord('tok-empty-char', 'ValidAcct', { selectedCharName: '' }),
    ]
    for (const bad of invalidRecords) {
      await expect(storage.sessions.set(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    }

    // Filename-hostile and case-sensitive tokens store/retrieve/delete cleanly without collision or traversal.
    const trickyTokens = [
      '../escape',
      '../../etc/passwd',
      'a/b\\c',
      'CON',
      'nul.json',
      '.hidden',
      'CaseA',
      'casea',
      'a\0b',
      randomBytes(32).toString('base64url'),
    ] as const
    await Promise.all(
      trickyTokens.map((tok, i) =>
        storage.sessions.set(makeSessionRecord(tok, `SafeAcct${i}`, { lastSeenAt: 2000 + i })),
      ),
    )
    for (let i = 0; i < trickyTokens.length; i++) {
      const tok = trickyTokens[i]!
      const loaded = await storage.sessions.get(tok)
      expect(loaded?.token).toBe(tok)
      expect(loaded?.accountName).toBe(`SafeAcct${i}`)
      expect(existsSync(sessionShardFilePath(dir, tok))).toBe(true)
    }

    // Zero raw tokens in any path under sessions/ and zero leftover .tmp.* files.
    const relPaths = await listAllRelativeFiles(join(dir, 'sessions'))
    expect(relPaths.filter((p) => p.includes('.tmp.'))).toEqual([])
    for (const tok of [rawBearer, ...trickyTokens]) {
      for (const rel of relPaths) {
        if (tok.length >= 4) {
          expect(rel).not.toContain(tok)
        }
      }
    }

    // Deleting removes file, returns true once / false thereafter, and leaves shard directory intact (never rmdir'd).
    expect(await storage.sessions.delete(rawBearer)).toBe(true)
    expect(await storage.sessions.delete(rawBearer)).toBe(false)
    expect(existsSync(filePath)).toBe(false)
    expect(existsSync(shardDir)).toBe(true)
    expect(storage.stats.getStorageErrorCount()).toBe(0)
  })

  it('proves non-blocking per-token parallelism (zero global lock), same-shard safety, and 200-token concurrent scaling wave', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir })
    await storage.init('boot-sess-perf')

    // Pre-seed a hot token for O(1) in-memory read checks during write load.
    const hotRec = makeSessionRecord('hot-read-token', 'HotAcct')
    await storage.sessions.set(hotRec)

    // Explicit proof of zero cross-token global FIFO serialization:
    // Queue 40 serial writes on tokA, then immediately enqueue 1 write on distinct tokB.
    // Under a global FIFO lock (`sessions:global`), tokB could only finish AFTER all 40 tokA writes;
    // with per-token `session:<hash>` locks, tokB finishes while tokA is still draining its queue.
    const tokA = 'serial-queue-token-A'
    const tokB = 'parallel-bypass-token-B'
    const QUEUE_DEPTH = 40
    let tokACompleted = 0
    const tokAPromises = Array.from({ length: QUEUE_DEPTH }, (_, i) =>
      storage.sessions
        .set(makeSessionRecord(tokA, 'QueueAcct', { lastSeenAt: 10_000 + i }))
        .then(() => {
          tokACompleted++
        }),
    )
    let tokACompletedWhenTokBFinished = -1
    const tokBPromise = storage.sessions
      .set(makeSessionRecord(tokB, 'ParallelAcct', { lastSeenAt: 99_000 }))
      .then(() => {
        tokACompletedWhenTokBFinished = tokACompleted
      })

    // O(1) memory reads for unrelated hot token do not wait behind tokA's write queue.
    const hotDuringWrites = await storage.sessions.get(hotRec.token)
    expect(hotDuringWrites).toEqual(hotRec)

    await Promise.all([tokBPromise, ...tokAPromises])
    expect(tokACompletedWhenTokBFinished).toBeGreaterThanOrEqual(0)
    expect(tokACompletedWhenTokBFinished).toBeLessThan(QUEUE_DEPTH)
    expect((await storage.sessions.get(tokB))?.lastSeenAt).toBe(99_000)

    // Same-shard distinct tokens execute concurrent writes & deletes with zero temp-path collision.
    const [sameA, sameB] = findSameShardTokenPair('same-shard-tok')
    expect(hashSessionToken(sameA).slice(0, 2)).toBe(hashSessionToken(sameB).slice(0, 2))
    await Promise.all([
      ...Array.from({ length: 10 }, (_, i) =>
        storage.sessions.set(makeSessionRecord(sameA, 'SameShardAcct', { lastSeenAt: 100 + i })),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        storage.sessions.set(makeSessionRecord(sameB, 'SameShardAcct', { lastSeenAt: 200 + i })),
      ),
    ])
    expect(await storage.sessions.get(sameA)).not.toBeNull()
    expect(await storage.sessions.get(sameB)).not.toBeNull()
    await Promise.all([storage.sessions.delete(sameA), storage.sessions.delete(sameB)])

    // 200-token concurrent wave: login (set) -> refresh (set) -> read (get) -> 100 logouts (delete).
    const WAVE_SIZE = 200
    const waveTokens = Array.from({ length: WAVE_SIZE }, (_, i) => `wave-token-${i}-${randomBytes(8).toString('hex')}`)
    const t0 = performance.now()
    await Promise.all(
      waveTokens.map((tok, i) =>
        storage.sessions.set(makeSessionRecord(tok, `WaveAcct${i % 50}`, { lastSeenAt: 5000 + i })),
      ),
    )
    await Promise.all(
      waveTokens.map((tok, i) =>
        storage.sessions.set(
          makeSessionRecord(tok, `WaveAcct${i % 50}`, {
            lastSeenAt: 6000 + i,
            selectedCharName: `Hero${i}`,
          }),
        ),
      ),
    )
    const readBack = await Promise.all(waveTokens.map((tok) => storage.sessions.get(tok)))
    for (let i = 0; i < WAVE_SIZE; i++) {
      expect(readBack[i]?.selectedCharName).toBe(`Hero${i}`)
    }
    const deletedFlags = await Promise.all(
      waveTokens.slice(0, 100).map((tok) => storage.sessions.delete(tok)),
    )
    const elapsedMs = performance.now() - t0
    expect(deletedFlags.every((flag) => flag)).toBe(true)

    // Clean up non-wave tokens to assert exact remaining disk file count === 100.
    await Promise.all([
      storage.sessions.delete(hotRec.token),
      storage.sessions.delete(tokA),
      storage.sessions.delete(tokB),
    ])
    const remainingFiles = await listAllRelativeFiles(join(dir, 'sessions'))
    expect(remainingFiles.filter((f) => f.includes('.tmp.'))).toEqual([])
    expect(remainingFiles).toHaveLength(100)
    const uniqueShards = new Set(remainingFiles.map((f) => f.split('/')[0]))
    expect(uniqueShards.size).toBeGreaterThan(20)
    expect(elapsedMs).toBeLessThan(30_000)
    const totalOps = WAVE_SIZE * 3 + 100
    const opsPerSec = Math.round((totalOps / Math.max(elapsedMs, 0.1)) * 1000)
    console.info(
      `[FileSessionStore benchmark] ${WAVE_SIZE} tokens (${totalOps} ops: 200 set + 200 refresh + 200 get + 100 delete) completed in ${elapsedMs.toFixed(1)}ms (~${opsPerSec} ops/s across ${uniqueShards.size} shards)`,
    )
    expect(storage.stats.getStorageErrorCount()).toBe(0)
  }, 30_000)

  it('guarantees same-token serialization, SessionService revoke-vs-refresh non-resurrection, raw coherence, and pruneExpired-vs-refresh safety', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir })
    await storage.init('boot-sess-races')

    // 1. Same-token concurrent updates serialize cleanly with disk === memory === cold restart.
    const sameTok = 'same-token-race'
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        storage.sessions.set(
          makeSessionRecord(sameTok, 'SameTokAcct', {
            lastSeenAt: 1000 + i,
            selectedCharName: `Char${i}`,
          }),
        ),
      ),
    )
    const memFinal = await storage.sessions.get(sameTok)
    const diskFinal = JSON.parse(await readFile(sessionShardFilePath(dir, sameTok), 'utf8')) as Record<string, unknown>
    expect(memFinal).not.toBeNull()
    expect(diskFinal.lastSeenAt).toBe(memFinal!.lastSeenAt)
    expect(diskFinal.selectedCharName).toBe(memFinal!.selectedCharName)
    await storage.sessions.delete(sameTok)

    // 2. (a) SessionService + FileSessionStore integration race:
    // concurrent revokeAllForAccount vs sliding verifySession + setSelectedCharacter NEVER resurrects.
    let clockMs = 10_000
    const service = new SessionService({
      store: storage.sessions,
      clock: { nowMs: () => clockMs },
      random: {
        randomBytes: (len: number) => {
          const buf = randomBytes(len)
          return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
        },
      },
      sessionTtlMs: 60_000,
      slidingExpiration: true,
    })

    for (let round = 0; round < 5; round++) {
      const acct = `SvcRaceAcct${round}`
      const created = await Promise.all(
        Array.from({ length: 5 }, () => service.createSession(acct)),
      )
      clockMs += 1_000
      await Promise.allSettled([
        ...created.map((rec) => service.verifySession(rec.token)),
        ...created.map((rec, i) => service.setSelectedCharacter(rec.token, `RaceHero${i}`)),
        service.revokeAllForAccount(acct),
        ...created.map((rec) => service.verifySession(rec.token)),
      ])
      for (const rec of created) {
        expect(await service.verifySession(rec.token)).toBeNull()
        expect(await storage.sessions.get(rec.token)).toBeNull()
        expect(existsSync(sessionShardFilePath(dir, rec.token))).toBe(false)
      }
      expect(await storage.sessions.listByAccount(acct)).toEqual([])
    }

    // 3. (b) Raw FileSessionStore race:
    // (i) deterministic deletion when set() is already holding session:<hash> before deleteAllForAccount starts.
    for (let round = 0; round < 5; round++) {
      const acct = `RawHoldAcct${round}`
      const existingTok = `raw-hold-tok-${round}`
      await storage.sessions.set(makeSessionRecord(existingTok, acct, { lastSeenAt: 1000 }))
      const inFlightSet = storage.sessions.set(
        makeSessionRecord(existingTok, acct, { lastSeenAt: 2000, selectedCharName: 'InFlight' }),
      )
      const revoke = storage.sessions.deleteAllForAccount(acct)
      await Promise.all([inFlightSet, revoke])
      expect(await storage.sessions.get(existingTok)).toBeNull()
      expect(existsSync(sessionShardFilePath(dir, existingTok))).toBe(false)
    }

    // (ii) concurrent deleteAllForAccount vs set(newTokenForAcct) leaves live index 100% coherent with disk.
    for (let round = 0; round < 5; round++) {
      const acct = `CoherentAcct${round}`
      await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          storage.sessions.set(makeSessionRecord(`coh-old-${round}-${i}`, acct)),
        ),
      )
      await Promise.all([
        storage.sessions.deleteAllForAccount(acct),
        ...Array.from({ length: 6 }, (_, i) =>
          storage.sessions.set(makeSessionRecord(`coh-new-${round}-${i}`, acct, { lastSeenAt: 3000 + i })),
        ),
      ])
      const liveTokens = (await storage.sessions.listByAccount(acct)).map((r) => r.token).sort()
      const coldRestart = new FileRealmStorage({ dataDir: dir })
      const diskTokens = (await coldRestart.sessions.listByAccount(acct)).map((r) => r.token).sort()
      expect(diskTokens).toEqual(liveTokens)
    }

    // 4. Concurrent pruneExpired(nowMs) vs sliding set({ expiresAt: nowMs + 60_000 }) NEVER deletes refreshed token.
    for (let round = 0; round < 5; round++) {
      const targetTok = `refresh-vs-prune-${round}`
      const siblingTokens = Array.from({ length: 12 }, (_, i) => `expired-sib-${round}-${i}`)
      await Promise.all([
        storage.sessions.set(makeSessionRecord(targetTok, 'PruneRaceAcct', { expiresAt: 5_000 })),
        ...siblingTokens.map((t) =>
          storage.sessions.set(makeSessionRecord(t, 'PruneRaceAcct', { expiresAt: 5_000 })),
        ),
      ])
      const refreshP = storage.sessions.set(
        makeSessionRecord(targetTok, 'PruneRaceAcct', { lastSeenAt: 5_000, expiresAt: 65_000 }),
      )
      const pruneP = storage.sessions.pruneExpired(5_000)
      await Promise.all([refreshP, pruneP])

      const surviving = await storage.sessions.get(targetTok)
      expect(surviving?.expiresAt).toBe(65_000)
      expect(existsSync(sessionShardFilePath(dir, targetTok))).toBe(true)
      for (const sib of siblingTokens) {
        expect(await storage.sessions.get(sib)).toBeNull()
        expect(existsSync(sessionShardFilePath(dir, sib))).toBe(false)
      }
    }

    // Final cold-start restart confirms zero resurrected revoked sessions across all rounds.
    const afterRestart = new FileRealmStorage({ dataDir: dir })
    await afterRestart.init('boot-sess-races-verify')
    for (let round = 0; round < 5; round++) {
      expect(await afterRestart.sessions.listByAccount(`SvcRaceAcct${round}`)).toEqual([])
      expect(await afterRestart.sessions.listByAccount(`RawHoldAcct${round}`)).toEqual([])
      expect((await afterRestart.sessions.get(`refresh-vs-prune-${round}`))?.expiresAt).toBe(65_000)
    }
    expect(storage.stats.getStorageErrorCount()).toBe(0)
  }, 30_000)

  it('isolates per-file unlink failures in pruneExpired (never throws, keeps retryable) and drains all sibling tokens in deleteAllForAccount', async () => {
    const dir = await makeTempDir()
    const storage = new FileRealmStorage({ dataDir: dir })
    await storage.init('boot-partial-fail')

    // 1. pruneExpired partial-failure isolation via deterministic EISDIR obstruction
    const expTokens = ['prune-e1', 'prune-e2', 'prune-e3-fail', 'prune-e4', 'prune-e5'] as const
    const liveToken = 'prune-live'
    for (const tok of expTokens) {
      await storage.sessions.set(makeSessionRecord(tok, 'PruneAcct', { expiresAt: 2_000 }))
    }
    await storage.sessions.set(makeSessionRecord(liveToken, 'PruneAcct', { expiresAt: 99_000 }))

    const badPrunePath = sessionShardFilePath(dir, 'prune-e3-fail')
    await rm(badPrunePath)
    await mkdir(badPrunePath) // unlink() on a directory deterministically fails with EISDIR/EPERM

    const errBeforePrune = storage.stats.getStorageErrorCount()
    const prunedCount = await storage.sessions.pruneExpired(5_000)
    expect(prunedCount).toBe(4)
    expect(storage.stats.getStorageErrorCount()).toBe(errBeforePrune + 1)
    for (const tok of ['prune-e1', 'prune-e2', 'prune-e4', 'prune-e5']) {
      expect(await storage.sessions.get(tok)).toBeNull()
      expect(existsSync(sessionShardFilePath(dir, tok))).toBe(false)
    }
    expect(await storage.sessions.get(liveToken)).not.toBeNull()
    // Failed token remains tracked in memory so subsequent sweeps retry deletion.
    expect(await storage.sessions.get('prune-e3-fail')).not.toBeNull()

    // Clearing the obstruction lets the next pruneExpired sweep clean up the retryable entry.
    await rm(badPrunePath, { recursive: true })
    await writeFile(badPrunePath, '{}')
    expect(await storage.sessions.pruneExpired(5_000)).toBe(1)
    expect(await storage.sessions.get('prune-e3-fail')).toBeNull()
    expect(existsSync(badPrunePath)).toBe(false)

    // 2. deleteAllForAccount full worker-pool drain (25 sessions > 16 concurrency, 2 obstructed)
    const banTokens = Array.from({ length: 25 }, (_, i) => `ban-tok-${i}`)
    const safeTokens = ['other-tok-0', 'other-tok-1'] as const
    await Promise.all([
      ...banTokens.map((t) => storage.sessions.set(makeSessionRecord(t, 'BannedAcct'))),
      ...safeTokens.map((t) => storage.sessions.set(makeSessionRecord(t, 'SafeSiblingAcct'))),
    ])

    const obstructedTokens = [banTokens[0]!, banTokens[10]!] as const
    for (const badTok of obstructedTokens) {
      const p = sessionShardFilePath(dir, badTok)
      await rm(p)
      await mkdir(p)
    }

    const errBeforeBan = storage.stats.getStorageErrorCount()
    await expect(storage.sessions.deleteAllForAccount('BannedAcct')).rejects.toThrow()
    expect(storage.stats.getStorageErrorCount()).toBe(errBeforeBan + 2)

    // ALL 23 non-obstructed sibling sessions MUST have drained and deleted (zero live siblings left!)
    for (const tok of banTokens) {
      if (obstructedTokens.includes(tok)) {
        expect(await storage.sessions.get(tok)).not.toBeNull()
      } else {
        expect(await storage.sessions.get(tok)).toBeNull()
        expect(existsSync(sessionShardFilePath(dir, tok))).toBe(false)
      }
    }
    expect((await storage.sessions.listByAccount('BannedAcct')).map((r) => r.token).sort()).toEqual(
      [...obstructedTokens].sort(),
    )
    // Unrelated account completely untouched.
    expect((await storage.sessions.listByAccount('SafeSiblingAcct')).map((r) => r.token).sort()).toEqual(
      [...safeTokens].sort(),
    )

    // Removing obstructions allows retry to complete cleanly.
    for (const badTok of obstructedTokens) {
      await rm(sessionShardFilePath(dir, badTok), { recursive: true })
    }
    expect(await storage.sessions.deleteAllForAccount('BannedAcct')).toBe(2)
    expect(await storage.sessions.listByAccount('BannedAcct')).toEqual([])
  })

  it('recovers live sessions across cold-start restarts (both lazy without init() and eager init(), preserving synthetic-clock records)', async () => {
    const dir = await makeTempDir()
    const storage1 = new FileRealmStorage({ dataDir: dir })
    await storage1.init('boot-cold-1')

    // Intentionally use small synthetic-clock expiresAt (5000) to verify hydration does NOT drop
    // already-sharded sessions against Date.now().
    const a1 = makeSessionRecord('cold-a1', 'AcctAlpha', { expiresAt: 5_000, selectedCharName: 'AlphaPal' })
    const a2 = makeSessionRecord('cold-a2', 'AcctAlpha', { expiresAt: 5_000 })
    const b1 = makeSessionRecord('cold-b1', 'AcctBeta', { expiresAt: 10_000, selectedCharName: 'BetaSorc' })
    const bExp = makeSessionRecord('cold-bexp', 'AcctBeta', { expiresAt: 3_000 })
    await Promise.all([
      storage1.sessions.set(a1),
      storage1.sessions.set(a2),
      storage1.sessions.set(b1),
      storage1.sessions.set(bExp),
    ])
    expect(await storage1.sessions.delete('cold-a2')).toBe(true)
    expect(await storage1.sessions.pruneExpired(4_000)).toBe(1)

    // Restart #1: lazy hydration WITHOUT calling init()
    const lazyRestart = new FileRealmStorage({ dataDir: dir })
    expect(await lazyRestart.sessions.get('cold-a1')).toEqual(a1)
    expect(await lazyRestart.sessions.get('cold-a2')).toBeNull()
    expect(await lazyRestart.sessions.get('cold-bexp')).toBeNull()
    expect(await lazyRestart.sessions.listByAccount('AcctBeta')).toEqual([b1])

    // Restart #2: eager init()
    const eagerRestart = new FileRealmStorage({ dataDir: dir })
    const initRes = await eagerRestart.init('boot-cold-2')
    expect(initRes.migratedLegacySessions).toBe(0)
    expect(await eagerRestart.sessions.get('cold-a1')).toEqual(a1)
    expect(await eagerRestart.sessions.get('cold-b1')).toEqual(b1)
    expect(await eagerRestart.sessions.listByAccount('AcctAlpha')).toEqual([a1])
    expect(await eagerRestart.sessions.listByAccount('AcctBeta')).toEqual([b1])
  })

  it('migrates legacy sessions.json (last-wins duplicates, drops expired, crash-retry idempotent, unlinks corrupt without plaintext residue)', async () => {
    // 1. Live + expired + duplicate last-wins + malformed entry
    const dir1 = await makeTempDir()
    await mkdir(join(dir1, 'sessions'), { recursive: true })
    const legacyPath1 = join(dir1, 'sessions', 'sessions.json')
    await writeFile(
      legacyPath1,
      JSON.stringify({
        schemaVersion: 1,
        sessions: [
          makeSessionRecord('leg-live-1', 'AcctOne', { expiresAt: 100_000, selectedCharName: 'HeroOne' }),
          makeSessionRecord('leg-dup', 'AcctOne', { lastSeenAt: 1_000, expiresAt: 100_000, selectedCharName: 'OldChar' }),
          makeSessionRecord('leg-expired', 'AcctOne', { expiresAt: 10_000 }),
          { token: '', accountName: 'MalformedEntry', createdAt: 1, expiresAt: 100_000, lastSeenAt: 1 },
          makeSessionRecord('leg-dup', 'AcctOne', { lastSeenAt: 2_500, expiresAt: 120_000, selectedCharName: 'NewestChar' }),
          makeSessionRecord('leg-live-2', 'AcctTwo', { expiresAt: 150_000 }),
        ],
      }),
    )

    const migStorage = new FileRealmStorage({ dataDir: dir1, clock: { nowMs: () => 50_000 } })
    const migInit = await migStorage.init('boot-mig-1')
    expect(migInit.migratedLegacySessions).toBe(3)
    expect(migStorage.stats.getStorageErrorCount()).toBe(1) // malformed entry
    expect(existsSync(legacyPath1)).toBe(false)

    // Zero residual .bak / .migrated / .corrupt files anywhere under sessions/
    const sessFiles1 = await listAllRelativeFiles(join(dir1, 'sessions'))
    expect(sessFiles1).toHaveLength(3)
    for (const rel of sessFiles1) {
      expect(rel).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{64}\.json$/)
    }

    expect(await migStorage.sessions.get('leg-live-1')).toMatchObject({ selectedCharName: 'HeroOne' })
    expect(await migStorage.sessions.get('leg-dup')).toMatchObject({
      lastSeenAt: 2_500,
      expiresAt: 120_000,
      selectedCharName: 'NewestChar',
    })
    expect(await migStorage.sessions.get('leg-live-2')).toMatchObject({ accountName: 'AcctTwo' })
    expect(await migStorage.sessions.get('leg-expired')).toBeNull()

    // Idempotent subsequent restart reports 0 migrated legacy sessions
    const migRestart = new FileRealmStorage({ dataDir: dir1, clock: { nowMs: () => 50_000 } })
    expect((await migRestart.init('boot-mig-2')).migratedLegacySessions).toBe(0)
    expect((await migRestart.sessions.get('leg-dup'))?.selectedCharName).toBe('NewestChar')

    // 2. Partial-migration crash simulation: newer pre-existing sharded file + legacy sessions.json
    const dir2 = await makeTempDir()
    const preSeed = new FileRealmStorage({ dataDir: dir2, clock: { nowMs: () => 50_000 } })
    await preSeed.init('boot-pre-crash')
    const newerSharded = makeSessionRecord('crash-tok-a', 'CrashAcct', {
      expiresAt: 200_000,
      lastSeenAt: 49_000,
      selectedCharName: 'NewerShardedChar',
    })
    await preSeed.sessions.set(newerSharded)
    const legacyPath2 = join(dir2, 'sessions', 'sessions.json')
    await writeFile(
      legacyPath2,
      JSON.stringify({
        schemaVersion: 1,
        sessions: [
          makeSessionRecord('crash-tok-a', 'CrashAcct', {
            expiresAt: 120_000,
            lastSeenAt: 10_000,
            selectedCharName: 'StaleLegacyChar',
          }),
          makeSessionRecord('crash-tok-b', 'CrashAcct', { expiresAt: 160_000 }),
          makeSessionRecord('crash-tok-exp', 'CrashAcct', { expiresAt: 1_000 }),
        ],
      }),
    )

    const retryStorage = new FileRealmStorage({ dataDir: dir2, clock: { nowMs: () => 50_000 } })
    const retryInit = await retryStorage.init('boot-crash-retry')
    expect(retryInit.migratedLegacySessions).toBe(1) // only crash-tok-b migrated
    expect(existsSync(legacyPath2)).toBe(false)
    expect(await retryStorage.sessions.get('crash-tok-a')).toEqual(newerSharded)
    expect(await retryStorage.sessions.get('crash-tok-b')).not.toBeNull()
    expect(await retryStorage.sessions.get('crash-tok-exp')).toBeNull()

    const retryAgain = new FileRealmStorage({ dataDir: dir2, clock: { nowMs: () => 50_000 } })
    expect((await retryAgain.init('boot-crash-retry-2')).migratedLegacySessions).toBe(0)
    expect(await retryAgain.sessions.get('crash-tok-a')).toEqual(newerSharded)
    expect(await retryAgain.sessions.get('crash-tok-b')).not.toBeNull()

    // 3. Corrupt legacy sessions.json: increments error count, unlinks cleanly, preserves sharded sessions
    const dir3 = await makeTempDir()
    const validFirst = new FileRealmStorage({ dataDir: dir3 })
    await validFirst.init('boot-corrupt-pre')
    const survivingSharded = makeSessionRecord('survive-tok', 'SurviveAcct')
    await validFirst.sessions.set(survivingSharded)
    const corruptLegacyPath = join(dir3, 'sessions', 'sessions.json')
    await writeFile(corruptLegacyPath, '{"sessions": [{"token": "truncated-secret')

    const afterCorrupt = new FileRealmStorage({ dataDir: dir3 })
    const corruptInit = await afterCorrupt.init('boot-corrupt-post')
    expect(corruptInit.migratedLegacySessions).toBe(0)
    expect(afterCorrupt.stats.getStorageErrorCount()).toBeGreaterThanOrEqual(1)
    expect(existsSync(corruptLegacyPath)).toBe(false)
    const files3 = await listAllRelativeFiles(join(dir3, 'sessions'))
    expect(files3.some((f) => f.includes('corrupt') || f.includes('sessions.json'))).toBe(false)
    expect(await afterCorrupt.sessions.get('survive-tok')).toEqual(survivingSharded)
  })

  it('self-heals corrupt sharded files, never follows or unlinks symlinks, and cleans orphan temp files inside shard subdirs', async () => {
    const dir = await makeTempDir()
    const outsideDir = await makeTempDir()
    const pre = new FileRealmStorage({ dataDir: dir })
    await pre.init('boot-resil-pre')

    const validRec = makeSessionRecord('resil-good-token', 'GoodAcct', { selectedCharName: 'GoodHero' })
    await pre.sessions.set(validRec)

    // Corrupt sharded files: truncated JSON, wrong schemaVersion, and token-hash mismatch.
    const truncHash = hashSessionToken('resil-trunc')
    const truncPath = join(dir, 'sessions', truncHash.slice(0, 2), `${truncHash}.json`)
    await mkdir(join(dir, 'sessions', truncHash.slice(0, 2)), { recursive: true })
    await writeFile(truncPath, '{"schemaVersion":2,"token":')

    const badVerHash = hashSessionToken('resil-badver')
    const badVerPath = join(dir, 'sessions', badVerHash.slice(0, 2), `${badVerHash}.json`)
    await mkdir(join(dir, 'sessions', badVerHash.slice(0, 2)), { recursive: true })
    await writeFile(
      badVerPath,
      JSON.stringify({ schemaVersion: 99, ...makeSessionRecord('resil-badver', 'BadVerAcct') }),
    )

    const mismatchFileHash = hashSessionToken('resil-file-slot')
    const mismatchPath = join(dir, 'sessions', mismatchFileHash.slice(0, 2), `${mismatchFileHash}.json`)
    await mkdir(join(dir, 'sessions', mismatchFileHash.slice(0, 2)), { recursive: true })
    await writeFile(
      mismatchPath,
      JSON.stringify({
        schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
        ...makeSessionRecord('resil-different-token', 'MismatchAcct'),
      }),
    )

    // Symlinks inside a shard subdir (.json and .tmp.*): MUST NEVER be followed or unlinked.
    const symHash = hashSessionToken('resil-symlink-slot')
    const symShard = join(dir, 'sessions', symHash.slice(0, 2))
    await mkdir(symShard, { recursive: true })
    const outsideJson = join(outsideDir, 'outside-session.json')
    const outsideTmp = join(outsideDir, 'outside-temp.txt')
    await writeFile(
      outsideJson,
      JSON.stringify({
        schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
        ...makeSessionRecord('resil-symlink-slot', 'OutsideAcct'),
      }),
    )
    await writeFile(outsideTmp, 'preserve-outside-tmp')
    const symJsonPath = join(symShard, `${symHash}.json`)
    const symTmpPath = join(symShard, `${symHash}.json.tmp.99999.1.deadbeef`)
    await symlink(outsideJson, symJsonPath)
    await symlink(outsideTmp, symTmpPath)

    // Regular orphan temp files inside shard subdirs and top-level sessions/.
    await mkdir(join(dir, 'sessions', 'ab'), { recursive: true })
    await mkdir(join(dir, 'sessions', 'cd'), { recursive: true })
    await writeFile(join(dir, 'sessions', 'ab', 'orphan1.json.tmp.99999.1.aabbccdd'), 'partial1')
    await writeFile(join(dir, 'sessions', 'cd', 'orphan2.json.tmp.99999.2'), 'partial2')
    await writeFile(join(dir, 'sessions', 'sessions.json.tmp.99999.3'), 'partial3')

    const restarted = new FileRealmStorage({ dataDir: dir })
    const initRes = await restarted.init('boot-resil-post')

    expect(initRes.cleanedTempFiles).toBe(3)
    expect(restarted.stats.getStorageErrorCount()).toBeGreaterThanOrEqual(4)
    // Corrupt regular files unlinked (self-healing)
    expect(existsSync(truncPath)).toBe(false)
    expect(existsSync(badVerPath)).toBe(false)
    expect(existsSync(mismatchPath)).toBe(false)
    // Symlinks untouched and outside targets intact; symlinked session NOT loaded
    expect(existsSync(symJsonPath)).toBe(true)
    expect(existsSync(symTmpPath)).toBe(true)
    expect(await readFile(outsideTmp, 'utf8')).toBe('preserve-outside-tmp')
    expect(await restarted.sessions.get('resil-symlink-slot')).toBeNull()
    // Valid sibling hydrated cleanly
    expect(await restarted.sessions.get('resil-good-token')).toEqual(validRec)
  })

  it('preserves persistSessions: false isolation (zero session writes, leaves legacy sessions.json untouched) and migrates when persistSessions: true', async () => {
    // 1. Direct FileRealmStorage.init(boot, { hydrateSessions: false })
    const directDir = await makeTempDir()
    await mkdir(join(directDir, 'sessions'), { recursive: true })
    const directLegacyPath = join(directDir, 'sessions', 'sessions.json')
    const directLegacyBody = JSON.stringify({
      schemaVersion: 1,
      sessions: [makeSessionRecord('lazy-mig-tok', 'LazyAcct', { expiresAt: 9_999_999_999_999 })],
    })
    await writeFile(directLegacyPath, directLegacyBody)

    const directStorage = new FileRealmStorage({ dataDir: directDir })
    const noHydInit = await directStorage.init('boot-no-hyd', { hydrateSessions: false })
    expect(noHydInit.migratedLegacySessions).toBe(0)
    expect(existsSync(directLegacyPath)).toBe(true)
    expect(await readFile(directLegacyPath, 'utf8')).toBe(directLegacyBody)
    // Subsequent direct call still lazily hydrates cleanly.
    expect((await directStorage.sessions.get('lazy-mig-tok'))?.accountName).toBe('LazyAcct')
    expect(existsSync(directLegacyPath)).toBe(false)

    // 2. Full startRealmServer({ persistSessions: false }): zero session files written & legacy untouched
    const nonPersistDir = await makeTempDir()
    await mkdir(join(nonPersistDir, 'sessions'), { recursive: true })
    const nonPersistLegacy = join(nonPersistDir, 'sessions', 'sessions.json')
    const nonPersistBody = JSON.stringify({
      schemaVersion: 1,
      sessions: [makeSessionRecord('untouched-legacy-tok', 'LegacyAcct', { expiresAt: 9_999_999_999_999 })],
    })
    await writeFile(nonPersistLegacy, nonPersistBody)

    const serverNoPersist = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: nonPersistDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      persistSessions: false,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
    })
    try {
      const memSess = await serverNoPersist.services.sessions.createSession('InMemOnlyAcct')
      expect((await serverNoPersist.services.sessions.verifySession(memSess.token))?.accountName).toBe(
        'InMemOnlyAcct',
      )
      const sessFiles = await listAllRelativeFiles(join(nonPersistDir, 'sessions'))
      expect(sessFiles).toEqual(['sessions.json'])
      expect(await readFile(nonPersistLegacy, 'utf8')).toBe(nonPersistBody)
    } finally {
      await serverNoPersist.close()
    }

    // 3. Full startRealmServer({ persistSessions: true }): migrates legacy sessions.json & logs count
    const persistDir = await makeTempDir()
    await mkdir(join(persistDir, 'sessions'), { recursive: true })
    const persistLegacy = join(persistDir, 'sessions', 'sessions.json')
    await writeFile(
      persistLegacy,
      JSON.stringify({
        schemaVersion: 1,
        sessions: [makeSessionRecord('boot-mig-tok', 'PersistAcct', { expiresAt: Date.now() + 600_000 })],
      }),
    )
    const logEntries: RealmLogEntry[] = []
    const serverPersist = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: persistDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      persistSessions: true,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'info',
      logSink: (entry) => {
        logEntries.push(entry)
      },
    })
    try {
      expect(existsSync(persistLegacy)).toBe(false)
      expect((await serverPersist.services.sessions.verifySession('boot-mig-tok'))?.accountName).toBe(
        'PersistAcct',
      )
      expect(
        logEntries.some(
          (e) => e.component === 'storage' && e.migratedLegacySessions === 1,
        ),
      ).toBe(true)
    } finally {
      await serverPersist.close()
    }
  }, 30_000)

  it('rejects symlinked shard directories <xx> on set(), delete(), legacy migration, and hydration without escaping dataDir or losing sessions', async () => {
    // 1. set() MUST NOT follow a symlinked shard directory <sessionsDir>/<xx> -> outsideDir.
    const dir1 = await makeTempDir()
    const outside1 = await makeTempDir()
    const store1 = new FileRealmStorage({ dataDir: dir1 })
    await store1.init('boot-sym-shard-set')

    const tok1 = 'symlink-shard-set-token'
    const hash1 = hashSessionToken(tok1)
    const shard1 = hash1.slice(0, 2)
    const shardLink1 = join(dir1, 'sessions', shard1)
    await symlink(outside1, shardLink1)

    await expect(store1.sessions.set(makeSessionRecord(tok1, 'SymShardAcct'))).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    })
    expect(existsSync(join(outside1, `${hash1}.json`))).toBe(false)
    expect(await store1.sessions.get(tok1)).toBeNull()
    expect(store1.stats.getStorageErrorCount()).toBeGreaterThanOrEqual(1)
    expect((await lstat(shardLink1)).isSymbolicLink()).toBe(true)

    // 2. Hydration MUST skip a symlinked shard directory without following or unlinking it and record an error.
    const cold1 = new FileRealmStorage({ dataDir: dir1 })
    await cold1.init('boot-sym-shard-hydrate')
    expect(cold1.stats.getStorageErrorCount()).toBeGreaterThanOrEqual(1)
    expect((await lstat(shardLink1)).isSymbolicLink()).toBe(true)

    // 3. Legacy sessions.json migration MUST NOT follow a symlinked shard dir or unlink sessions.json on failure.
    const dir2 = await makeTempDir()
    const outside2 = await makeTempDir()
    await mkdir(join(dir2, 'sessions'), { recursive: true })
    const tok2 = 'symlink-shard-legacy-token'
    const hash2 = hashSessionToken(tok2)
    const shard2 = hash2.slice(0, 2)
    await symlink(outside2, join(dir2, 'sessions', shard2))
    const legacyPath2 = join(dir2, 'sessions', 'sessions.json')
    const legacyPayload2 = JSON.stringify({
      schemaVersion: 1,
      sessions: [makeSessionRecord(tok2, 'SymMigAcct', { expiresAt: 9_999_999_999_999 })],
    })
    await writeFile(legacyPath2, legacyPayload2)

    const store2 = new FileRealmStorage({ dataDir: dir2 })
    await expect(store2.init('boot-sym-shard-mig')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    })
    expect(existsSync(join(outside2, `${hash2}.json`))).toBe(false)
    expect(existsSync(legacyPath2)).toBe(true)
    expect(await readFile(legacyPath2, 'utf8')).toBe(legacyPayload2)
    expect(store2.stats.getStorageErrorCount()).toBeGreaterThanOrEqual(1)

    // 4. delete() MUST NOT follow a shard directory swapped to a symlink to delete an outside file.
    const dir3 = await makeTempDir()
    const outside3 = await makeTempDir()
    const store3 = new FileRealmStorage({ dataDir: dir3 })
    await store3.init('boot-sym-shard-del')

    const tok3 = 'symlink-shard-del-token'
    const hash3 = hashSessionToken(tok3)
    const shard3 = hash3.slice(0, 2)
    await store3.sessions.set(makeSessionRecord(tok3, 'SymDelAcct'))
    const shardDir3 = join(dir3, 'sessions', shard3)
    const outsideTarget3 = join(outside3, `${hash3}.json`)
    await writeFile(outsideTarget3, 'preserve-outside-file')
    await rm(shardDir3, { recursive: true, force: true })
    await symlink(outside3, shardDir3)

    await expect(store3.sessions.delete(tok3)).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    })
    expect(existsSync(outsideTarget3)).toBe(true)
    expect(await readFile(outsideTarget3, 'utf8')).toBe('preserve-outside-file')
    expect(store3.stats.getStorageErrorCount()).toBeGreaterThanOrEqual(1)
  })
})
