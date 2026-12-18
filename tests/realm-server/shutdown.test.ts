/**
 * Graceful daemon shutdown tests (SPEC.md §6.2):
 * - Immediately rejects new game create/join requests with HTTP 503 (`SERVER_DOWN`)
 * - Calls `endGame()` across all active games to save modified online players
 * - Flushes in-flight `SaveCoordinator` writes before releasing character locks
 * - Releases all owned locks, closes WS & HTTP listeners, and terminates workers cleanly
 */

import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
} from '../../src/netproto/index.ts'
import type { CharacterStore, RealmStorage } from '../../src/server-host/index.ts'
import { startRealmServer, type RealmServerHandle } from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
} from './daemon-test-helpers.ts'

describe('Phase 5: Graceful Shutdown Save Flush & 503 Rejection', () => {
  const tempDirs: string[] = []
  const servers: RealmServerHandle[] = []
  const cleanupCallbacks: Array<() => void> = []

  afterEach(async () => {
    while (cleanupCallbacks.length > 0) {
      cleanupCallbacks.pop()!()
    }
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  it('returns 503 on create/join during shutdown, flushes modified player saves, releases all locks, and stops listener', async () => {
    const dir = makeTempRealmDir('d2realm-shutdown-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-shutdown-init')

    let interceptShutdownSave = false
    let shutdownSaveStarted!: () => void
    const onShutdownSaveStarted = new Promise<void>((res) => {
      shutdownSaveStarted = res
    })
    let releaseShutdownSave!: () => void
    const shutdownSaveGate = new Promise<void>((res) => {
      releaseShutdownSave = res
    })
    let savedReasonObserved = ''

    const wrappedChars: CharacterStore = {
      listByAccount: (a) => base.characters.listByAccount(a),
      listAll: () => base.characters.listAll(),
      get: (c) => base.characters.get(c),
      getMeta: (c) => base.characters.getMeta(c),
      create: (m, b, o) => base.characters.create(m, b, o),
      saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
        if (interceptShutdownSave && charName === 'ShutHero') {
          savedReasonObserved = reason
          shutdownSaveStarted()
          await shutdownSaveGate
        }
        return await base.characters.saveD2s(charName, d2sBytes, summary, reason, updatedAt)
      },
      updateMeta: (m) => base.characters.updateMeta(m),
      touchSelectedAt: (c, a, t) => base.characters.touchSelectedAt(c, a, t),
      delete: (c) => base.characters.delete(c),
      listBackups: (c) => base.characters.listBackups(c),
      readBackup: (c, v) => base.characters.readBackup(c, v),
      restoreBackup: (c, v, t) => base.characters.restoreBackup(c, v, t),
    }
    const wrappedStorage: RealmStorage = {
      accounts: base.accounts,
      characters: wrappedChars,
      locks: base.locks,
      ladder: base.ladder,
      sessions: base.sessions,
      stats: base.stats,
    }

    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: resolve(process.cwd(), 'public', 'act-packs', 'tiles'),
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      shutdownSaveTimeoutMs: 10_000,
      storageOverride: wrappedStorage,
    })
    servers.push(server)

    // Register & login a second HTTP token so we can probe 503 during shutdown.
    await fetch(`${server.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'probeuser', password: 'password123' }),
    })
    const probeLoginRes = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'probeuser', password: 'password123' }),
    })
    const probeLogin = (await probeLoginRes.json()) as { readonly sessionToken: string }

    // Connect Player 1 via createRealmOnlineFlow and modify character in-game!
    const flow = createTestRealmFlow(server.url)
    await flow.createAccount('shutuser', 'password123')
    await flow.login('shutuser', 'password123')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'ShutHero', classId: 4 }) // Barbarian
    const seeded = await seedCharacterAttributes(server, 'ShutHero', { statpts: 5 })
    await flow.selectCharacter('ShutHero')
    await flow.createGame({ name: 'ShutRoom', difficulty: 0 })
    const adapter = await flow.joinGame('ShutRoom')

    // Spend 1 Strength point (C2S 0x3A) and let the 25 FPS tick apply it.
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await new Promise<void>((res) => setTimeout(res, 250))

    // Arm barrier and start graceful shutdown while player is actively in-game.
    interceptShutdownSave = true
    const closePromise = server.close()
    expect(server.isShuttingDown).toBe(true)

    // Wait until shutdown's endGame() save enters SaveCoordinator -> saveD2s.
    await onShutdownSaveStarted
    expect(savedReasonObserved).toBe('shutdown')

    // New create & join MUST immediately return 503 SERVER_DOWN during shutdown!
    const createDuringShutdown = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${probeLogin.sessionToken}`,
      },
      body: JSON.stringify({ name: 'LateRoom', charName: 'ProbeChar' }),
    })
    expect(createDuringShutdown.status).toBe(503)
    const createBody = (await createDuringShutdown.json()) as { readonly ok: boolean; readonly code: string }
    expect(createBody.ok).toBe(false)
    expect(createBody.code).toBe('SERVER_DOWN')

    const joinDuringShutdown = await fetch(`${server.url}/api/v1/games/ShutRoom/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${probeLogin.sessionToken}`,
      },
      body: JSON.stringify({ charName: 'ProbeChar' }),
    })
    expect(joinDuringShutdown.status).toBe(503)
    const joinBody = (await joinDuringShutdown.json()) as { readonly ok: boolean; readonly code: string }
    expect(joinBody.ok).toBe(false)
    expect(joinBody.code).toBe('SERVER_DOWN')

    // Lock must remain held until the in-flight shutdown save completes!
    expect(await base.locks.getCharLock('ShutHero')).not.toBeNull()

    // Release save barrier and verify clean completion (and idempotent second close()).
    releaseShutdownSave()
    await Promise.all([closePromise, server.close()])

    // Verify modified character save flushed intact to disk!
    const persisted = await base.characters.get('ShutHero')
    expect(persisted).not.toBeNull()
    const decoded = readD2sSave113c(persisted!.d2sBytes, getDefault113cItemDataTables())
    expect(decoded.attributes.strength).toBe(seeded.initialStrength + 1)
    expect(decoded.attributes.statpts).toBe(seeded.initialStatPts - 1)

    // Verify zero lingering character locks, zero games, zero workers!
    expect(await base.locks.listLocks()).toEqual([])
    expect(server.listRooms()).toEqual([])
    expect(server.scheduler.activeWorkerCount).toBe(0)

    // Verify listener port is actually closed.
    await expect(fetch(`${server.url}/api/v1/health`)).rejects.toThrow()
  }, 25_000)

  it('bounds shutdown to shutdownSaveTimeoutMs on wedged save and preserves un-drained lock for next-boot recovery (C6)', async () => {
    const dir = makeTempRealmDir('d2realm-shutdown-wedge-')
    tempDirs.push(dir)
    const base = new FileRealmStorage({ dataDir: dir })
    await base.init('boot-wedge-init')

    let wedgeSaves = false
    let rejectWedgedSave!: (err: Error) => void
    const wedgedPromise = new Promise<never>((_res, rej) => {
      rejectWedgedSave = rej
    })
    // Prevent unhandled rejection when released during teardown.
    wedgedPromise.catch(() => {})
    cleanupCallbacks.push(() => {
      rejectWedgedSave(new Error('test teardown release'))
    })

    const wrappedChars: CharacterStore = {
      listByAccount: (a) => base.characters.listByAccount(a),
      listAll: () => base.characters.listAll(),
      get: (c) => base.characters.get(c),
      getMeta: (c) => base.characters.getMeta(c),
      create: (m, b, o) => base.characters.create(m, b, o),
      saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
        if (wedgeSaves && charName === 'WedgeHero') {
          return await wedgedPromise
        }
        return await base.characters.saveD2s(charName, d2sBytes, summary, reason, updatedAt)
      },
      updateMeta: (m) => base.characters.updateMeta(m),
      touchSelectedAt: (c, a, t) => base.characters.touchSelectedAt(c, a, t),
      delete: (c) => base.characters.delete(c),
      listBackups: (c) => base.characters.listBackups(c),
      readBackup: (c, v) => base.characters.readBackup(c, v),
      restoreBackup: (c, v, t) => base.characters.restoreBackup(c, v, t),
    }
    const wrappedStorage: RealmStorage = {
      accounts: base.accounts,
      characters: wrappedChars,
      locks: base.locks,
      ladder: base.ladder,
      sessions: base.sessions,
      stats: base.stats,
    }

    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: resolve(process.cwd(), 'public', 'act-packs', 'tiles'),
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      shutdownSaveTimeoutMs: 250,
      saveRetryDelaysMs: [],
      storageOverride: wrappedStorage,
    })
    servers.push(server)

    const flow = createTestRealmFlow(server.url)
    await flow.createAccount('wedgeuser', 'password123')
    await flow.login('wedgeuser', 'password123')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'WedgeHero', classId: 4 })
    await flow.selectCharacter('WedgeHero')
    await flow.createGame({ name: 'WedgeRoom', difficulty: 0 })
    await flow.joinGame('WedgeRoom')
    await new Promise<void>((res) => setTimeout(res, 120))

    // Wedge final shutdown save forever — close() MUST still return boundedly and keep the lock!
    wedgeSaves = true
    const t0 = Date.now()
    await server.close()
    const elapsedMs = Date.now() - t0
    expect(elapsedMs).toBeLessThan(2_500)
    expect(server.scheduler.activeWorkerCount).toBe(0)
    expect(server.saveCoordinator.hasInFlightForChar('WedgeHero')).toBe(true)

    // CRITICAL (C6): Un-drained character's lock MUST stay on disk so next boot recovers it!
    const preservedLock = await base.locks.getCharLock('WedgeHero')
    expect(preservedLock).not.toBeNull()
    expect(preservedLock!.bootId).toBe(server.bootId)

    // Simulated next boot detects & recovers the preserved stale lock cleanly!
    const nextBoot = new FileRealmStorage({ dataDir: dir })
    const recovery = await nextBoot.init('boot-wedge-next')
    expect(recovery.recoveredLocks.some((e) => e.charName === 'WedgeHero' && e.d2sValid)).toBe(true)
    expect(await nextBoot.locks.getCharLock('WedgeHero')).toBeNull()

    // Release the wedged promise before temp dir deletion so background continuation finishes cleanly.
    rejectWedgedSave(new Error('teardown'))
    await server.saveCoordinator.flushAll(1_000)
  }, 25_000)
})
