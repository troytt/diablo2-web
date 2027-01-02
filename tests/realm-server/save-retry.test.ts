/**
 * SaveCoordinator retry backoff, lock-retention during transient failures, persistent failure
 * alerting, storageErrorCount accounting, and corrupt `.d2s` rejection tests (SPEC.md §6.2).
 */

import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
} from '../../src/netproto/index.ts'
import {
  CharacterService,
  RealmDomainError,
  type CharacterStore,
  type RealmStorage,
} from '../../src/server-host/index.ts'
import {
  RealmLogger,
  SaveCoordinator,
  startRealmServer,
  type RealmLogEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

function wrapStorageWithSaveInterceptor(
  base: FileRealmStorage,
  interceptSave: (
    attemptIndex: number,
    callBase: CharacterStore['saveD2s'],
    args: Parameters<CharacterStore['saveD2s']>,
  ) => ReturnType<CharacterStore['saveD2s']>,
): RealmStorage {
  let callCount = 0
  const baseSave: CharacterStore['saveD2s'] = (...args) => base.characters.saveD2s(...args)
  const wrappedCharacters: CharacterStore = {
    listByAccount: (a) => base.characters.listByAccount(a),
    listAll: () => base.characters.listAll(),
    get: (c) => base.characters.get(c),
    getMeta: (c) => base.characters.getMeta(c),
    create: (m, b, o) => base.characters.create(m, b, o),
    saveD2s: (...args) => {
      callCount++
      return interceptSave(callCount, baseSave, args)
    },
    updateMeta: (m) => base.characters.updateMeta(m),
    touchSelectedAt: (c, a, t) => base.characters.touchSelectedAt(c, a, t),
    delete: (c) => base.characters.delete(c),
    listBackups: (c) => base.characters.listBackups(c),
    readBackup: (c, v) => base.characters.readBackup(c, v),
    restoreBackup: (c, v, t) => base.characters.restoreBackup(c, v, t),
  }
  return {
    accounts: base.accounts,
    characters: wrappedCharacters,
    locks: base.locks,
    ladder: base.ladder,
    sessions: base.sessions,
    stats: base.stats,
  }
}

describe('Phase 5: SaveCoordinator Retry, Backoff, Lock Retention & Alerting', () => {
  const tempDirs: string[] = []
  const servers: RealmServerHandle[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  it('retries transient failures with backoff (fails twice, succeeds on 3rd attempt) and persists valid .d2s', async () => {
    const dir = makeTempRealmDir('d2realm-retry-ok-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-retry-1')

    const tables = getDefault113cItemDataTables()
    const chars = new CharacterService({
      characters: base.characters,
      locks: base.locks,
      clock: { nowMs: () => 1_700_000_000_000 },
      random: { randomBytes: (n) => new Uint8Array(n).fill(7) },
      bootId: 'boot-retry-1',
      tables,
    })
    const created = await chars.createCharacter('retryacct', { name: 'RetryHero', classId: 1 })
    const decoded = readD2sSave113c(created.d2sBytes, tables)
    const modified = writeD2sSave113c(
      { ...decoded, attributes: { ...decoded.attributes, gold: 777 } },
      tables,
    )

    const logs: RealmLogEntry[] = []
    const delays: number[] = []
    const wrapped = wrapStorageWithSaveInterceptor(base, async (attempt, callBase, args) => {
      if (attempt <= 2) {
        throw new Error(`Simulated EIO transient error #${attempt}`)
      }
      return await callBase(...args)
    })

    const coordinator = new SaveCoordinator({
      storage: wrapped,
      logger: new RealmLogger({ level: 'debug', sink: (e) => logs.push(e) }),
      retryDelaysMs: [50, 200, 500],
      sleepFn: async (ms) => {
        delays.push(ms)
      },
      tables,
    })

    const res = await coordinator.enqueueSave({
      gameId: 1,
      charName: 'RetryHero',
      accountName: 'retryacct',
      d2sBytes: modified,
      reason: 'leave',
    })

    expect(res.ok).toBe(true)
    expect(res.attempts).toBe(3)
    expect(res.retries).toBe(2)
    expect(delays).toEqual([50, 200])
    expect(coordinator.persistentFailures).toBe(0)
    expect(coordinator.totalRetries).toBe(2)
    expect(coordinator.getTotalStorageErrorCount()).toBe(2)

    // Verify persisted bytes on disk contain updated gold.
    const onDisk = await base.characters.get('RetryHero')
    expect(onDisk).not.toBeNull()
    expect(readD2sSave113c(onDisk!.d2sBytes, tables).attributes.gold).toBe(777)
    expect(logs.some((l) => l.level === 'warn' && l.msg.includes('retry'))).toBe(true)
    expect(logs.some((l) => l.level === 'error')).toBe(false)
  })

  it('exhausts all 3 retries on persistent failure, increments storageErrorCount, and emits structured error alert', async () => {
    const dir = makeTempRealmDir('d2realm-retry-fail-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-retry-2')

    const tables = getDefault113cItemDataTables()
    const chars = new CharacterService({
      characters: base.characters,
      locks: base.locks,
      clock: { nowMs: () => 1_700_000_000_000 },
      random: { randomBytes: (n) => new Uint8Array(n).fill(9) },
      bootId: 'boot-retry-2',
      tables,
    })
    const created = await chars.createCharacter('failacct', { name: 'FailHero', classId: 3 })

    const logs: RealmLogEntry[] = []
    const delays: number[] = []
    const wrapped = wrapStorageWithSaveInterceptor(base, async (attempt) => {
      throw new Error(`ENOSPC persistent disk full #${attempt}`)
    })

    const coordinator = new SaveCoordinator({
      storage: wrapped,
      logger: new RealmLogger({ level: 'debug', sink: (e) => logs.push(e) }),
      retryDelaysMs: [50, 200, 500],
      sleepFn: async (ms) => {
        delays.push(ms)
      },
      tables,
    })

    const res = await coordinator.enqueueSave({
      gameId: 7,
      charName: 'FailHero',
      accountName: 'failacct',
      d2sBytes: created.d2sBytes,
      reason: 'leave',
    })

    expect(res.ok).toBe(false)
    expect(res.attempts).toBe(4) // 1 initial + 3 retries
    expect(res.retries).toBe(3)
    expect(delays).toEqual([50, 200, 500])
    expect(coordinator.persistentFailures).toBe(1)
    expect(coordinator.getTotalStorageErrorCount()).toBe(4)

    const errorAlerts = logs.filter((l) => l.level === 'error' && l.alert === 'SAVE_FAILURE')
    expect(errorAlerts.length).toBe(1)
    expect(errorAlerts[0]!.charName).toBe('FailHero')
    expect(errorAlerts[0]!.gameId).toBe(7)
    expect(errorAlerts[0]!.retries).toBe(3)

    // Corrupt bytes must be rejected immediately without retrying.
    const corruptDelaysBefore = delays.length
    const corruptRes = await coordinator.enqueueSave({
      gameId: 7,
      charName: 'FailHero',
      accountName: 'failacct',
      d2sBytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
      reason: 'leave',
    })
    expect(corruptRes.ok).toBe(false)
    expect(corruptRes.attempts).toBe(1)
    expect(delays.length).toBe(corruptDelaysBefore)
    expect(coordinator.getTotalStorageErrorCount()).toBe(5)
  })

  it('keeps character lock strictly held across leave-save retries until the final attempt succeeds', async () => {
    const dir = makeTempRealmDir('d2realm-retry-lock-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-retry-lock-init')

    let failLeaveSaves = false
    let leaveAttempts = 0
    let releaseAttempt3!: () => void
    const attempt3Gate = new Promise<void>((res) => {
      releaseAttempt3 = res
    })
    let reachedAttempt3!: () => void
    const atAttempt3 = new Promise<void>((res) => {
      reachedAttempt3 = res
    })

    const wrapped = wrapStorageWithSaveInterceptor(base, async (_idx, callBase, args) => {
      const reason = args[3]
      if (failLeaveSaves && reason === 'leave') {
        leaveAttempts++
        if (leaveAttempts <= 2) {
          throw new Error(`Transient leave write failure #${leaveAttempts}`)
        }
        reachedAttempt3()
        await attempt3Gate
      }
      return await callBase(...args)
    })

    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: resolve(process.cwd(), 'public', 'act-packs', 'tiles'),
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      saveRetryDelaysMs: [15, 25, 40],
      storageOverride: wrapped,
    })
    servers.push(server)

    const flow = createTestRealmFlow(server.url)
    await flow.createAccount('lockuser', 'secret123')
    await flow.login('lockuser', 'secret123')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'LockRetryChar', classId: 1 })
    const seeded = await seedCharacterAttributes(server, 'LockRetryChar', { statpts: 5 })
    await flow.selectCharacter('LockRetryChar')
    await flow.createGame({ name: 'RetryRoom', difficulty: 0 })
    const adapter = await flow.joinGame('RetryRoom')

    // Modify player by spending 1 Strength point so leave triggers SaveDatabaseCharacter.
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await new Promise<void>((res) => setTimeout(res, 250))

    failLeaveSaves = true
    await flow.leaveToLobby()

    // Wait until retry attempt #3 is parked inside saveD2s (after 2 failed retries).
    await atAttempt3
    expect(leaveAttempts).toBe(3)
    expect(server.saveCoordinator.hasInFlightForChar('LockRetryChar')).toBe(true)

    // CRITICAL: Lock MUST STILL BE HELD while retry #3 is in flight!
    const lockDuringRetry = await server.storage.locks.getCharLock('LockRetryChar')
    expect(lockDuringRetry).not.toBeNull()
    expect(lockDuringRetry!.charName).toBe('LockRetryChar')

    // Concurrent rejoin must be rejected while lock is held.
    await expect(flow.joinGame('RetryRoom')).rejects.toMatchObject({ code: 'CHARACTER_LOCKED' })

    // Allow retry #3 to succeed -> lock releases & modified stat is persisted!
    releaseAttempt3()
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('LockRetryChar')) === null,
      5_000,
      20,
      'lock release after retry #3',
    )

    const saved = await base.characters.get('LockRetryChar')
    expect(saved).not.toBeNull()
    const decoded = readD2sSave113c(saved!.d2sBytes, getDefault113cItemDataTables())
    expect(decoded.attributes.strength).toBe(seeded.initialStrength + 1)
    expect(decoded.attributes.statpts).toBe(seeded.initialStatPts - 1)
    expect(server.getStatus().storageErrorCount).toBe(2)

    await flow.close()
  }, 25_000)

  it('skips retries on permanent CHARACTER_NOT_FOUND (404) and isolates onSaveCompleted throws (M3)', async () => {
    const dir = makeTempRealmDir('d2realm-retry-perm-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-retry-perm')

    const tables = getDefault113cItemDataTables()
    const chars = new CharacterService({
      characters: base.characters,
      locks: base.locks,
      clock: { nowMs: () => 1_700_000_000_000 },
      random: { randomBytes: (n) => new Uint8Array(n).fill(5) },
      bootId: 'boot-retry-perm',
      tables,
    })
    const created = await chars.createCharacter('permacct', { name: 'PermHero', classId: 2 })

    const delays: number[] = []
    let saveCalls = 0
    const wrapped = wrapStorageWithSaveInterceptor(base, async () => {
      saveCalls++
      throw new RealmDomainError('CHARACTER_NOT_FOUND', 'Character was deleted', 404)
    })

    const logs: RealmLogEntry[] = []
    const coordinator = new SaveCoordinator({
      storage: wrapped,
      logger: new RealmLogger({ level: 'debug', sink: (e) => logs.push(e) }),
      retryDelaysMs: [50, 200, 500],
      sleepFn: async (ms) => {
        delays.push(ms)
      },
      tables,
      onSaveCompleted: () => {
        throw new Error('Callback boom')
      },
    })

    // Closed/unregistered gameId should not be inserted into tracked games (I4).
    const res = await coordinator.enqueueSave({
      gameId: 42,
      charName: 'PermHero',
      accountName: 'permacct',
      d2sBytes: created.d2sBytes,
      reason: 'leave',
    })
    expect(res.ok).toBe(false)
    expect(res.attempts).toBe(1)
    expect(res.retries).toBe(0)
    expect(saveCalls).toBe(1)
    expect(delays).toEqual([])
    expect(coordinator.trackedGameCount).toBe(0)
    expect(logs.some((l) => l.level === 'warn' && l.msg.includes('onSaveCompleted'))).toBe(true)
  })
})
