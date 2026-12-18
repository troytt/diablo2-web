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

import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FileRealmStorage,
  KeyedAsyncMutex,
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
  buildStarterRealmD2s113c,
  charSummaryToJson,
  decodeSafeStorageKey,
  encodeSafeStorageKey,
  unixSecondsToWindowsFileTime,
  type RealmCharacterMeta,
  type StaleLockRecoveryEntry,
} from '../../src/server-host/index.ts'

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
