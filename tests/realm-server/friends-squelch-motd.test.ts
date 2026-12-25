/**
 * End-to-end persistence, restart, `/ws/chat`, REST, `RealmOnlineFlow`, Admin MOTD,
 * and `deploy/backup-realm-data.sh` integration tests for Issue #2205
 * (Friends list, Squelch/Ignore list, and Lobby MOTD).
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer as createHttpServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RealmApiError,
  type CharClassId,
  type ChatEvent,
  type RealmChatC2sMessage,
  type RealmChatS2cMessage,
  type RealmFriendEntry,
  type RealmOnlineFlow,
} from '../../src/netproto/index.ts'
import {
  AccountService,
  CHAT_USER_FLAGS,
  ChatChannelService,
  InMemoryAccountStore,
  InMemorySocialStore,
  RealmDomainError,
  SessionService,
  SocialService,
  type RealmAccountRecord,
  type RealmClock,
  type RealmPasswordHash,
  type RealmPasswordHasher,
  type RealmRandom,
  type RealmSocialRecord,
  type SocialStore,
} from '../../src/server-host/index.ts'
import {
  ADMIN_SECURITY_HEADERS,
  AdminAuditLog,
  ChatWsServer,
  RealmLogger,
  createAdminRequestHandler,
  hashAdminTokenSha256,
  loadRealmServerConfigFromCli,
  resolveRealmServerConfig,
  startRealmServer,
  type AdminAuditEntry,
  type RealmServerConfigInput,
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

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')
const BACKUP_SCRIPT = resolve(REPO_ROOT, 'deploy', 'backup-realm-data.sh')
const ADMIN_TOKEN = 'test-motd-admin-token-2205-8a7c4e1f'

interface CmdResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

function execCmd(
  bin: string,
  args: readonly string[],
  opts?: {
    readonly cwd?: string
    readonly env?: NodeJS.ProcessEnv
    readonly timeoutMs?: number
  },
): Promise<CmdResult> {
  return new Promise((resolveCmd) => {
    execFile(
      bin,
      [...args],
      {
        cwd: opts?.cwd ?? REPO_ROOT,
        env: opts?.env ?? process.env,
        timeout: opts?.timeoutMs ?? 20_000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err === null) {
          resolveCmd({ code: 0, stdout, stderr })
          return
        }
        const rawCode = (err as { readonly code?: unknown }).code
        const code = typeof rawCode === 'number' ? rawCode : 1
        resolveCmd({ code, stdout, stderr })
      },
    )
  })
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  return readFileSync(auditPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as AdminAuditEntry)
}

function listAllRelativeFiles(dir: string, prefix = ''): string[] {
  const entries = readdirSync(dir, { withFileTypes: true })
  const out: string[] = []
  for (const ent of entries) {
    const rel = prefix.length > 0 ? `${prefix}/${ent.name}` : ent.name
    if (ent.isDirectory()) {
      out.push(...listAllRelativeFiles(join(dir, ent.name), rel))
    } else {
      out.push(rel)
    }
  }
  return out
}

interface RawAuthedChatClient {
  readonly probe: RawWsProbe
  readonly messages: RealmChatS2cMessage[]
  readonly chatEvents: ChatEvent[]
  drain(): void
  send(msg: RealmChatC2sMessage): void
  waitForChatEvent(
    predicate: (ev: ChatEvent) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<ChatEvent>
  close(): Promise<void>
}

async function registerAndLoginToken(
  baseUrl: string,
  username: string,
  password: string,
  opts?: { readonly skipRegister?: boolean },
): Promise<string> {
  if (opts?.skipRegister !== true) {
    const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    expect(reg.status).toBe(201)
  }
  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { readonly sessionToken: string }
  return body.sessionToken
}

async function openAuthedChatProbe(
  wsBaseUrl: string,
  sessionToken: string,
): Promise<RawAuthedChatClient> {
  const probe = await openRawWsProbe(`${wsBaseUrl}/ws/chat`)
  const messages: RealmChatS2cMessage[] = []
  const chatEvents: ChatEvent[] = []
  let cursor = 0

  const drain = (): void => {
    while (cursor < probe.messages.length) {
      const raw = probe.messages[cursor++]!
      if (!raw.isBinary && raw.text !== undefined) {
        const parsed = JSON.parse(raw.text) as RealmChatS2cMessage
        messages.push(parsed)
        if (parsed.type === 'chat_event') {
          chatEvents.push(parsed.event)
        }
      }
    }
  }

  probe.ws.send(JSON.stringify({ type: 'auth', token: sessionToken }))
  await waitUntil(
    () => {
      drain()
      return messages.some((m) => m.type === 'auth_ok')
    },
    5_000,
    15,
    'raw /ws/chat auth_ok',
  )

  return {
    probe,
    messages,
    chatEvents,
    drain,
    send(msg: RealmChatC2sMessage): void {
      probe.ws.send(JSON.stringify(msg))
    },
    async waitForChatEvent(
      predicate: (ev: ChatEvent) => boolean,
      afterIndex = 0,
      label = 'raw /ws/chat event',
    ): Promise<ChatEvent> {
      let matched: ChatEvent | undefined
      await waitUntil(
        () => {
          drain()
          for (let i = afterIndex; i < chatEvents.length; i++) {
            const ev = chatEvents[i]!
            if (predicate(ev)) {
              matched = ev
              return true
            }
          }
          return false
        },
        6_000,
        15,
        label,
      )
      return matched!
    },
    async close(): Promise<void> {
      if (probe.ws.readyState === 1 || probe.ws.readyState === 0) {
        probe.ws.close(1000, 'test done')
      }
      await probe.closed
    },
  }
}

interface TrackedChatFlow {
  readonly flow: RealmOnlineFlow
  readonly events: ChatEvent[]
  waitForEvent(
    predicate: (ev: ChatEvent) => boolean,
    afterIndex?: number,
    label?: string,
  ): Promise<ChatEvent>
}

async function createTrackedChatFlow(
  baseUrl: string,
  activeFlows: RealmOnlineFlow[],
  username: string,
  password: string,
  charSpec?: { readonly name: string; readonly classId: CharClassId },
  opts?: { readonly skipRegister?: boolean; readonly skipEnterChat?: boolean },
): Promise<TrackedChatFlow> {
  const flow = createTestRealmFlow(baseUrl)
  activeFlows.push(flow)
  const events: ChatEvent[] = []
  flow.onChatEvent((ev) => {
    events.push(ev)
  })
  if (opts?.skipRegister !== true) {
    await flow.createAccount(username, password)
  }
  await flow.login(username, password)
  await flow.enterRealm()
  if (charSpec !== undefined) {
    await flow.createCharacter(charSpec)
    await flow.selectCharacter(charSpec.name)
  }
  if (opts?.skipEnterChat !== true) {
    await flow.enterChat()
  }
  return {
    flow,
    events,
    async waitForEvent(
      predicate: (ev: ChatEvent) => boolean,
      afterIndex = 0,
      label = 'flow chat event',
    ): Promise<ChatEvent> {
      let matched: ChatEvent | undefined
      await waitUntil(
        () => {
          for (let i = afterIndex; i < events.length; i++) {
            const ev = events[i]!
            if (predicate(ev)) {
              matched = ev
              return true
            }
          }
          return false
        },
        6_000,
        15,
        label,
      )
      return matched!
    },
  }
}

function makeDummyHasher(): RealmPasswordHasher {
  return {
    hashModern: async (pw) => ({
      scheme: 'scrypt-v1',
      saltHex: 'aa',
      hashHex: Buffer.from(pw, 'utf8').toString('hex'),
      params: FAST_SCRYPT_PARAMS,
    }),
    verifyPassword: async (pw, stored: RealmPasswordHash) => ({
      ok: stored.scheme === 'scrypt-v1' && stored.hashHex === Buffer.from(pw, 'utf8').toString('hex'),
      needsUpgrade: false,
    }),
  }
}

// ─── 1. FileSocialStore & FileMotdStore Persistence, Hardening & Concurrency ─

describe('FileSocialStore & FileMotdStore Persistence, Hardening & Concurrency (Issue #2205)', () => {
  const dirs: string[] = []

  function mkDir(prefix: string): string {
    const dir = makeTempRealmDir(prefix)
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  })

  it('persists social records and MOTD atomically with safe %xx filenames, orphan tmp cleanup, listAll sorting, and reopen survival', async () => {
    const dataDir = mkDir('d2social-store-')
    const storage = new FileRealmStorage({ dataDir })
    await storage.init('boot-1')

    // Plant orphan temp files under social/ and meta/ to verify init() cleanup
    writeFileSync(join(dataDir, 'social', 'orphan.json.tmp.99999.1.abcd'), 'stale', 'utf8')
    writeFileSync(join(dataDir, 'meta', 'motd.json.tmp.99999.2.ef01'), 'stale', 'utf8')
    await storage.init('boot-2')
    expect(existsSync(join(dataDir, 'social', 'orphan.json.tmp.99999.1.abcd'))).toBe(false)
    expect(existsSync(join(dataDir, 'meta', 'motd.json.tmp.99999.2.ef01'))).toBe(false)

    // Save legacy PvPGN account `[Clan]Bob` and Windows reserved name `CON`
    await storage.social.save({
      accountName: '[Clan]Bob',
      friends: ['Alice'],
      squelched: ['Spammer'],
      updatedAt: 1_700_000_000_000,
    })
    await storage.social.save({
      accountName: 'CON',
      friends: ['[Clan]Bob'],
      squelched: [],
      updatedAt: 1_700_000_001_000,
    })
    await storage.social.save({
      accountName: 'Alice',
      friends: ['[Clan]Bob'],
      squelched: [],
      updatedAt: 1_700_000_002_000,
    })

    // Exact %xx filenames on disk
    expect(existsSync(join(dataDir, 'social', '%5bclan%5dbob.json'))).toBe(true)
    expect(existsSync(join(dataDir, 'social', '%63on.json'))).toBe(true)
    expect(existsSync(join(dataDir, 'social', 'alice.json'))).toBe(true)

    // Save MOTD atomically to meta/motd.json
    await storage.motd.set({
      text: 'Welcome to Sanctuary\nPlay fair!',
      updatedAt: 1_700_000_003_000,
      updatedBy: 'ops',
    })
    expect(existsSync(join(dataDir, 'meta', 'motd.json'))).toBe(true)

    // Zero leftover *.tmp.* anywhere under dataDir
    const allFiles = listAllRelativeFiles(dataDir)
    expect(allFiles.filter((f) => f.includes('.tmp.'))).toEqual([])
    expect(storage.stats.getStorageErrorCount()).toBe(0)

    // Reopen fresh FileRealmStorage instance -> data survives and listAll sorts deterministically
    const reopened = new FileRealmStorage({ dataDir })
    await reopened.init('boot-3')

    const loadedBob = await reopened.social.get('[clan]bob')
    expect(loadedBob).toEqual({
      accountName: '[Clan]Bob',
      friends: ['Alice'],
      squelched: ['Spammer'],
      updatedAt: 1_700_000_000_000,
    })
    const allSocial = await reopened.social.listAll()
    expect(allSocial.map((r) => r.accountName)).toEqual(['[Clan]Bob', 'Alice', 'CON'])

    const loadedMotd = await reopened.motd.get()
    expect(loadedMotd).toEqual({
      text: 'Welcome to Sanctuary\nPlay fair!',
      updatedAt: 1_700_000_003_000,
      updatedBy: 'ops',
    })

    // Traversal target rejected upfront
    await expect(reopened.social.get('../escape')).rejects.toBeInstanceOf(RealmDomainError)
  })

  it('rejects symlinks (target & parent dir), non-regular files, >64KiB files, and corrupt/invalid JSON with STORAGE_ERROR + recordError without leaking host paths', async () => {
    const root = mkDir('d2social-harden-')
    const dataDir = join(root, 'realm-data')
    const outsideFile = join(root, 'outside-secret.json')
    writeFileSync(
      outsideFile,
      JSON.stringify({
        schemaVersion: 1,
        accountName: 'Victim',
        friends: [],
        squelched: [],
        updatedAt: 1,
      }),
      'utf8',
    )

    const storage = new FileRealmStorage({ dataDir })
    await storage.init('boot-harden')

    async function expectStorageError(op: () => Promise<unknown>): Promise<void> {
      const before = storage.stats.getStorageErrorCount()
      let caught: unknown
      try {
        await op()
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(RealmDomainError)
      const domErr = caught as RealmDomainError
      expect(domErr.code).toBe('STORAGE_ERROR')
      expect(domErr.httpStatus).toBe(500)
      expect(domErr.message).not.toContain(root)
      expect(storage.stats.getStorageErrorCount()).toBeGreaterThan(before)
    }

    // 1. Target symlink in social/ rejected on BOTH read and write
    symlinkSync(outsideFile, join(dataDir, 'social', 'symlinkuser.json'))
    await expectStorageError(() => storage.social.get('symlinkuser'))
    await expectStorageError(() =>
      storage.social.save({
        accountName: 'symlinkuser',
        friends: [],
        squelched: [],
        updatedAt: 1,
      }),
    )
    rmSync(join(dataDir, 'social', 'symlinkuser.json'))

    // 2. Non-regular file (directory at .json path) rejected
    mkdirSync(join(dataDir, 'social', 'diruser.json'))
    await expectStorageError(() => storage.social.get('diruser'))
    rmSync(join(dataDir, 'social', 'diruser.json'), { recursive: true })

    // 3. Oversized > 64 KiB file rejected BEFORE read
    writeFileSync(join(dataDir, 'social', 'hugeuser.json'), 'x'.repeat(65 * 1024), 'utf8')
    await expectStorageError(() => storage.social.get('hugeuser'))
    rmSync(join(dataDir, 'social', 'hugeuser.json'))

    // 4. Corrupt JSON and invalid schema in social/
    writeFileSync(join(dataDir, 'social', 'badjson.json'), '{broken', 'utf8')
    await expectStorageError(() => storage.social.get('badjson'))
    writeFileSync(
      join(dataDir, 'social', 'badschema.json'),
      JSON.stringify({ schemaVersion: 99, accountName: 'badschema', friends: [], squelched: [], updatedAt: 1 }),
      'utf8',
    )
    await expectStorageError(() => storage.social.get('badschema'))
    writeFileSync(
      join(dataDir, 'social', 'badentry.json'),
      JSON.stringify({ schemaVersion: 1, accountName: 'badentry', friends: [123], squelched: [], updatedAt: 1 }),
      'utf8',
    )
    await expectStorageError(() => storage.social.get('badentry'))

    // 5. Same hardening on FileMotdStore (symlink, non-regular, >64 KiB, corrupt JSON, bad schema)
    const motdPath = join(dataDir, 'meta', 'motd.json')
    symlinkSync(outsideFile, motdPath)
    await expectStorageError(() => storage.motd.get())
    await expectStorageError(() => storage.motd.set({ text: 'hi', updatedAt: 1 }))
    rmSync(motdPath)

    mkdirSync(motdPath)
    await expectStorageError(() => storage.motd.get())
    rmSync(motdPath, { recursive: true })

    writeFileSync(motdPath, 'y'.repeat(65 * 1024), 'utf8')
    await expectStorageError(() => storage.motd.get())

    writeFileSync(motdPath, '{invalid', 'utf8')
    await expectStorageError(() => storage.motd.get())

    writeFileSync(motdPath, JSON.stringify({ schemaVersion: 1, text: 42, updatedAt: 1 }), 'utf8')
    await expectStorageError(() => storage.motd.get())
    rmSync(motdPath)

    // 6. Parent directory symlink bypass (`social/` and `meta/` replaced with symlinks)
    const outsideSocialDir = join(root, 'outside-social')
    mkdirSync(outsideSocialDir, { recursive: true })
    rmSync(join(dataDir, 'social'), { recursive: true, force: true })
    symlinkSync(outsideSocialDir, join(dataDir, 'social'))
    await expectStorageError(() => storage.social.get('alice'))
    await expectStorageError(() =>
      storage.social.save({ accountName: 'alice', friends: [], squelched: [], updatedAt: 1 }),
    )
    await expectStorageError(() => storage.social.listAll())

    const outsideMetaDir = join(root, 'outside-meta')
    mkdirSync(outsideMetaDir, { recursive: true })
    rmSync(join(dataDir, 'meta'), { recursive: true, force: true })
    symlinkSync(outsideMetaDir, join(dataDir, 'meta'))
    await expectStorageError(() => storage.motd.get())
    await expectStorageError(() => storage.motd.set({ text: 'x', updatedAt: 1 }))
  })

  it('isolates corrupt peer social file on disk and serializes concurrent addFriend/squelch mutations cleanly', async () => {
    const dataDir = mkDir('d2social-conc-')
    const storage = new FileRealmStorage({ dataDir })
    await storage.init('boot-conc')

    const makeAcct = (username: string): RealmAccountRecord => ({
      username,
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('pass1234') },
      banned: false,
      createdAt: 1_700_000_000_000,
    })

    const peerNames = Array.from({ length: 10 }, (_, idx) => `Peer${idx + 1}`)
    await storage.accounts.create(makeAcct('Owner'))
    await storage.accounts.create(makeAcct('CorruptPeer'))
    for (const p of peerNames) {
      await storage.accounts.create(makeAcct(p))
    }

    const social = new SocialService({
      store: storage.social,
      accounts: storage.accounts,
      clock: { nowMs: () => 1_700_000_000_000 },
    })

    // Fire 10 concurrent addFriend calls + 5 concurrent squelch calls on the SAME owner -> zero lost updates!
    await Promise.all([
      ...peerNames.map((p) => social.addFriend('Owner', p)),
      ...peerNames.slice(0, 5).map((p) => social.squelch('Owner', p)),
    ])
    const afterConc = await storage.social.get('Owner')
    expect(afterConc?.friends).toHaveLength(10)
    expect(new Set(afterConc?.friends)).toEqual(new Set(peerNames))
    expect(afterConc?.squelched).toHaveLength(5)

    // Corrupt CorruptPeer's disk JSON -> Owner's mutuality queries still succeed while storageErrorCount increments!
    await social.addFriend('Owner', 'CorruptPeer')
    await social.addFriend('Peer1', 'Owner')
    writeFileSync(join(dataDir, 'social', 'corruptpeer.json'), '{not-json', 'utf8')

    const errBefore = storage.stats.getStorageErrorCount()
    const list = await social.listFriendsWithMutuality('Owner')
    expect(storage.stats.getStorageErrorCount()).toBeGreaterThan(errBefore)
    expect(list.find((e) => e.username === 'Peer1')?.mutual).toBe(true)
    expect(list.find((e) => e.username === 'CorruptPeer')?.mutual).toBe(false)
    expect(await social.getMutualFriendsFor('Owner')).toEqual(['Peer1'])
  })
})

// ─── 2. Config/Env/CLI Precedence & Boot Fail-Fast ───────────────────────────

describe('Config/Env/CLI Precedence & Boot Fail-Fast on Corrupt MOTD (Issue #2205)', () => {
  const dirs: string[] = []
  const servers: RealmServerHandle[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  })

  it('resolves file < env < CLI precedence for motd, maxFriends, maxSquelched and validates bounds', () => {
    const dir = makeTempRealmDir('d2motd-cfg-')
    dirs.push(dir)
    const cfgPath = join(dir, 'realm.json')
    writeFileSync(
      cfgPath,
      JSON.stringify({
        host: '127.0.0.1',
        tls: false,
        dataDir: dir,
        motd: 'From File',
        maxFriends: 15,
        maxSquelched: 30,
      }),
      'utf8',
    )

    // 1. File only
    const fromFile = resolveRealmServerConfig(loadRealmServerConfigFromCli([`--config=${cfgPath}`], {}))
    expect(fromFile.motd).toBe('From File')
    expect(fromFile.maxFriends).toBe(15)
    expect(fromFile.maxSquelched).toBe(30)

    // 2. Env overrides file
    const fromEnv = resolveRealmServerConfig(
      loadRealmServerConfigFromCli([`--config=${cfgPath}`], {
        REALM_SERVER_MOTD: 'From Env',
        REALM_SERVER_MAX_FRIENDS: '40',
        REALM_SERVER_MAX_SQUELCHED: '80',
      }),
    )
    expect(fromEnv.motd).toBe('From Env')
    expect(fromEnv.maxFriends).toBe(40)
    expect(fromEnv.maxSquelched).toBe(80)

    // 3. CLI overrides env
    const fromCli = resolveRealmServerConfig(
      loadRealmServerConfigFromCli(
        [`--config=${cfgPath}`, '--motd=From CLI', '--max-friends=55', '--max-squelched=90'],
        {
          REALM_SERVER_MOTD: 'From Env',
          REALM_SERVER_MAX_FRIENDS: '40',
          REALM_SERVER_MAX_SQUELCHED: '80',
        },
      ),
    )
    expect(fromCli.motd).toBe('From CLI')
    expect(fromCli.maxFriends).toBe(55)
    expect(fromCli.maxSquelched).toBe(90)

    // 4. Defaults when omitted
    const baseLocal = { host: '127.0.0.1', tls: false as const, dataDir: dir }
    const defaults = resolveRealmServerConfig(baseLocal)
    expect(defaults.motd).toBe('')
    expect(defaults.maxFriends).toBe(25)
    expect(defaults.maxSquelched).toBe(50)

    // 5. Validation rejects out-of-range caps and oversized MOTD
    expect(() => resolveRealmServerConfig({ ...baseLocal, maxFriends: 0 })).toThrow(RangeError)
    expect(() => resolveRealmServerConfig({ ...baseLocal, maxFriends: 101 })).toThrow(RangeError)
    expect(() => resolveRealmServerConfig({ ...baseLocal, maxSquelched: 0 })).toThrow(RangeError)
    expect(() => resolveRealmServerConfig({ ...baseLocal, maxSquelched: 201 })).toThrow(RangeError)
    expect(() => resolveRealmServerConfig({ ...baseLocal, motd: 'a'.repeat(2049) })).toThrow(RangeError)
  })

  it('fails fast during startRealmServer() on corrupt or symlinked meta/motd.json before spawning workers', async () => {
    const dir = makeTempRealmDir('d2motd-bootfail-')
    dirs.push(dir)
    mkdirSync(join(dir, 'meta'), { recursive: true })
    writeFileSync(join(dir, 'meta', 'motd.json'), '{corrupt-motd', 'utf8')

    await expect(
      startRealmServer({
        host: '127.0.0.1',
        port: 0,
        tls: false,
        dataDir: dir,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        logLevel: 'silent',
        scryptParams: FAST_SCRYPT_PARAMS,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' })

    // Also reject symlinked meta/motd.json on boot
    const outside = join(dir, 'outside.json')
    writeFileSync(outside, JSON.stringify({ schemaVersion: 1, text: 'hi', updatedAt: 1 }), 'utf8')
    rmSync(join(dir, 'meta', 'motd.json'))
    symlinkSync(outside, join(dir, 'meta', 'motd.json'))

    await expect(
      startRealmServer({
        host: '127.0.0.1',
        port: 0,
        tls: false,
        dataDir: dir,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        logLevel: 'silent',
        scryptParams: FAST_SCRYPT_PARAMS,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' })
  })
})

// ─── 3. /ws/chat E2E: MOTD, Friend Notifications, Dual-Channel & Squelch ────

describe('/ws/chat E2E: MOTD, Friend Presence, Squelch Sync, authDirty & Rate Limits (Issue #2205)', () => {
  const dirs: string[] = []
  const servers: RealmServerHandle[] = []
  const activeFlows: RealmOnlineFlow[] = []
  const activeProbes: RawAuthedChatClient[] = []

  async function bootServer(overrides?: Partial<RealmServerConfigInput>): Promise<{
    readonly server: RealmServerHandle
    readonly dataDir: string
  }> {
    const dataDir = overrides?.dataDir ?? makeTempRealmDir('d2social-ws-')
    if (!dirs.includes(dataDir)) dirs.push(dataDir)
    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
          chatStats: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          chatSocial: { maxRequests: 200, windowMs: 60_000, burst: 200 },
        },
      },
      ...overrides,
    })
    servers.push(server)
    return { server, dataDir }
  }

  afterEach(async () => {
    while (activeProbes.length > 0) {
      await activeProbes.pop()!.close().catch(() => {})
    }
    while (activeFlows.length > 0) {
      await activeFlows.pop()!.close().catch(() => {})
    }
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  }, 25_000)

  it('delivers multi-line MOTD on auth (initial & 2nd tab) and emits zero MOTD events when MOTD is empty', async () => {
    // 1. Default empty MOTD -> zero extra info events on auth
    const { server: emptySrv } = await bootServer()
    const tokEmpty = await registerAndLoginToken(emptySrv.url, 'motdempty', 'pass1234')
    const emptyProbe = await openAuthedChatProbe(emptySrv.wsBaseUrl, tokEmpty)
    activeProbes.push(emptyProbe)
    await waitUntil(() => {
      emptyProbe.drain()
      return emptyProbe.chatEvents.some((e) => e.kind === 'channel')
    })
    await new Promise<void>((res) => setTimeout(res, 80))
    emptyProbe.drain()
    expect(emptyProbe.chatEvents.filter((e) => e.kind === 'info')).toEqual([])

    // 2. Configured multi-line MOTD -> auto-delivered right after auth_ok + channel roster on both tabs
    const { server: motdSrv } = await bootServer({
      motd: 'Welcome to Closed Realm!\nSeason 1 starts now.',
    })
    const tok = await registerAndLoginToken(motdSrv.url, 'motduser', 'pass1234')
    const tab1 = await openAuthedChatProbe(motdSrv.wsBaseUrl, tok)
    activeProbes.push(tab1)

    await tab1.waitForChatEvent(
      (e) => e.kind === 'info' && e.text === 'Season 1 starts now.',
      0,
      'tab1 MOTD line 2',
    )
    const tab1Infos = tab1.chatEvents.filter((e) => e.kind === 'info').map((e) => e.text)
    expect(tab1Infos).toEqual(['Welcome to Closed Realm!', 'Season 1 starts now.'])
    // auth_ok MUST precede channel and MOTD info events
    const authIdx = tab1.messages.findIndex((m) => m.type === 'auth_ok')
    const chIdx = tab1.messages.findIndex(
      (m) => m.type === 'chat_event' && m.event.kind === 'channel',
    )
    const motdIdx = tab1.messages.findIndex(
      (m) => m.type === 'chat_event' && m.event.kind === 'info',
    )
    expect(authIdx).toBe(0)
    expect(chIdx).toBeGreaterThan(authIdx)
    expect(motdIdx).toBeGreaterThan(chIdx)

    // Second concurrent tab (alreadyConnected === true) ALSO receives MOTD after channel/showUser
    const tab2 = await openAuthedChatProbe(motdSrv.wsBaseUrl, tok)
    activeProbes.push(tab2)
    await tab2.waitForChatEvent(
      (e) => e.kind === 'info' && e.text === 'Season 1 starts now.',
      0,
      'tab2 MOTD line 2',
    )
    const tab2Infos = tab2.chatEvents.filter((e) => e.kind === 'info').map((e) => e.text)
    expect(tab2Infos).toEqual(['Welcome to Closed Realm!', 'Season 1 starts now.'])
  }, 20_000)

  it('delivers mutual-only friend online/enter-game/leave-game/offline notifications, masks private games, tracks dual-channel lifecycle, and suppresses shutdown notifications', async () => {
    const { server } = await bootServer()

    const alice = await createTrackedChatFlow(server.url, activeFlows, 'Alice', 'pass1234', {
      name: 'AliceSorc',
      classId: 1,
    })
    const bob = await createTrackedChatFlow(
      server.url,
      activeFlows,
      'Bob',
      'pass1234',
      { name: 'BobBarb', classId: 4 },
      { skipEnterChat: true },
    )
    const oneWay = await createTrackedChatFlow(server.url, activeFlows, 'OneWay', 'pass1234', {
      name: 'OneWayPally',
      classId: 3,
    })
    const squelcher = await createTrackedChatFlow(server.url, activeFlows, 'Squelcher', 'pass1234', {
      name: 'QuietNecro',
      classId: 2,
    })

    // Alice <-> Bob mutual; Squelcher <-> Bob mutual BUT Squelcher squelches Bob; OneWay -> Bob one-way only
    await alice.flow.addFriend('Bob')
    await bob.flow.addFriend('Alice')
    await squelcher.flow.addFriend('Bob')
    await bob.flow.addFriend('Squelcher')
    await squelcher.flow.squelchUser('Bob')
    await oneWay.flow.addFriend('Bob')

    // 1. Bob enters /ws/chat via dedicated chat socket -> Alice receives online notice; OneWay & Squelcher receive NOTHING
    const aliceMark1 = alice.events.length
    const oneWayMark1 = oneWay.events.length
    const squelcherMark1 = squelcher.events.length
    const bobTok1 = await registerAndLoginToken(server.url, 'Bob', 'pass1234', { skipRegister: true })
    await fetch(`${server.url}/api/v1/characters/BobBarb/select`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bobTok1}` },
    })
    const bobTab1 = await openAuthedChatProbe(server.wsBaseUrl, bobTok1)
    activeProbes.push(bobTab1)
    const onlineEv = await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('Bob') && e.text.includes('has entered Battle.net.'),
      aliceMark1,
      'Alice sees Bob online',
    )
    expect(onlineEv.text).toBe('Your friend BobBarb (*Bob) has entered Battle.net.')

    // Bob opens a 2nd concurrent chat tab -> MUST NOT re-emit online notification!
    const bobTab2 = await openAuthedChatProbe(server.wsBaseUrl, bobTok1)
    activeProbes.push(bobTab2)
    await new Promise<void>((res) => setTimeout(res, 100))
    const onlineCountAfterTab2 = alice.events
      .slice(aliceMark1)
      .filter((e) => e.kind === 'info' && e.text.includes('has entered Battle.net.')).length
    expect(onlineCountAfterTab2).toBe(1)

    // Verify OneWay & Squelcher received zero friend notifications about Bob
    expect(
      oneWay.events.slice(oneWayMark1).filter((e) => e.kind === 'info' && e.text.includes('Bob')),
    ).toEqual([])
    expect(
      squelcher.events
        .slice(squelcherMark1)
        .filter((e) => e.kind === 'info' && e.text.includes('Bob')),
    ).toEqual([])

    // 2. Bob enters & leaves a PUBLIC game (normal leaveToLobby) -> Alice receives enter & single leave notice
    const aliceMark2 = alice.events.length
    await bob.flow.createGame({ name: 'PublicBaal1', difficulty: 0 })
    await bob.flow.joinGame('PublicBaal1')
    const enterPubEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' &&
        e.text.includes('BobBarb (*Bob)') &&
        e.text.includes('PublicBaal1'),
      aliceMark2,
      'Alice sees Bob enter PublicBaal1',
    )
    expect(enterPubEv.text).toMatch(/^Your friend BobBarb \(\*Bob\) entered a .+ game called PublicBaal1\.$/)

    const aliceMark3 = alice.events.length
    await bob.flow.leaveToLobby()
    const leavePubEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' &&
        e.text === 'Your friend BobBarb (*Bob) left game PublicBaal1.',
      aliceMark3,
      'Alice sees Bob leave PublicBaal1',
    )
    expect(leavePubEv.text).toBe('Your friend BobBarb (*Bob) left game PublicBaal1.')
    await new Promise<void>((res) => setTimeout(res, 100))
    // Strictly once (no duplicate leave notice)
    expect(
      alice.events
        .slice(aliceMark3)
        .filter((e) => e.kind === 'info' && e.text.includes('left game PublicBaal1')),
    ).toHaveLength(1)

    // 2b. Abrupt /ws/game socket disconnect also emits exactly one leave-game notice
    const aliceMarkAbrupt = alice.events.length
    const bobAbruptFlow = createTestRealmFlow(server.url)
    activeFlows.push(bobAbruptFlow)
    await bobAbruptFlow.login('Bob', 'pass1234')
    await bobAbruptFlow.enterRealm()
    await bobAbruptFlow.selectCharacter('BobBarb')
    await bobAbruptFlow.createGame({ name: 'AbruptRoom1', difficulty: 0 })
    await bobAbruptFlow.joinGame('AbruptRoom1')
    await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('AbruptRoom1'),
      aliceMarkAbrupt,
      'Alice sees Bob enter AbruptRoom1',
    )
    const aliceMarkAbruptLeave = alice.events.length
    await bobAbruptFlow.close()
    await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'Your friend BobBarb (*Bob) left game AbruptRoom1.',
      aliceMarkAbruptLeave,
      'Alice sees Bob leave AbruptRoom1 on abrupt close',
    )
    await new Promise<void>((res) => setTimeout(res, 80))
    expect(
      alice.events
        .slice(aliceMarkAbruptLeave)
        .filter((e) => e.kind === 'info' && e.text.includes('left game AbruptRoom1')),
    ).toHaveLength(1)

    // 3. Bob enters a PRIVATE passworded game -> game name & password strictly masked!
    const aliceMark4 = alice.events.length
    await bob.flow.createGame({
      name: 'SecretMuleVault',
      password: 'SecretPass99',
      difficulty: 0,
    })
    await bob.flow.joinGame('SecretMuleVault', 'SecretPass99')
    const enterPrivEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' &&
        e.text.includes('BobBarb (*Bob)') &&
        e.text.includes('entered a private '),
      aliceMark4,
      'Alice sees Bob enter private game',
    )
    expect(enterPrivEv.text).not.toContain('SecretMuleVault')
    expect(enterPrivEv.text).not.toContain('SecretPass99')

    // 4. Dual-channel lifecycle: close ALL of Bob's /ws/chat sockets while Bob stays in-game!
    // MUST NOT emit "has left Battle.net." yet!
    const aliceMark5 = alice.events.length
    await bobTab2.close()
    await bobTab1.close()
    await new Promise<void>((res) => setTimeout(res, 120))
    expect(
      alice.events
        .slice(aliceMark5)
        .filter((e) => e.kind === 'info' && e.text.includes('has left Battle.net.')),
    ).toEqual([])

    // Now end the room via scheduler.endGame() (room close path) -> Alice receives BOTH
    // "left a private game." (never leaking SecretMuleVault!) AND "has left Battle.net."!
    const room = server.listRooms().find((r) => r.name === 'SecretMuleVault')!
    expect(room).toBeDefined()
    await server.scheduler.endGame(room.gameId)

    const leavePrivEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' && e.text === 'Your friend BobBarb (*Bob) left a private game.',
      aliceMark5,
      'Alice sees Bob leave private game on room close',
    )
    expect(leavePrivEv.text).not.toContain('SecretMuleVault')
    const offlineAfterGameEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' && e.text === 'Your friend BobBarb (*Bob) has left Battle.net.',
      aliceMark5,
      'Alice sees Bob offline after leaving game with chat already closed',
    )
    expect(offlineAfterGameEv.text).toBe('Your friend BobBarb (*Bob) has left Battle.net.')

    // Confirm leave-game notice arrived before offline notice
    const leaveIdx = alice.events.indexOf(leavePrivEv)
    const offIdx = alice.events.indexOf(offlineAfterGameEv)
    expect(leaveIdx).toBeLessThan(offIdx)

    // 5. Lobby-only multi-tab offline: closing 1 of 2 tabs does NOT emit offline; closing last tab DOES
    const bobLobby1 = await openAuthedChatProbe(server.wsBaseUrl, bobTok1)
    const bobLobby2 = await openAuthedChatProbe(server.wsBaseUrl, bobTok1)
    activeProbes.push(bobLobby1, bobLobby2)
    await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'Your friend BobBarb (*Bob) has entered Battle.net.',
      offIdx + 1,
      'Alice sees Bob re-enter lobby',
    )

    const aliceMark6 = alice.events.length
    await bobLobby2.close()
    await new Promise<void>((res) => setTimeout(res, 100))
    expect(
      alice.events
        .slice(aliceMark6)
        .filter((e) => e.kind === 'info' && e.text.includes('has left Battle.net.')),
    ).toEqual([])

    await bobLobby1.close()
    await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'Your friend BobBarb (*Bob) has left Battle.net.',
      aliceMark6,
      'Alice sees Bob offline after closing last chat tab',
    )

    // 6. Shutdown guard: reconnect Bob, then close server -> ZERO friend offline notifications!
    const bobShutdownTab = await openAuthedChatProbe(server.wsBaseUrl, bobTok1)
    activeProbes.push(bobShutdownTab)
    await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text === 'Your friend BobBarb (*Bob) has entered Battle.net.',
      aliceMark6 + 1,
      'Alice sees Bob online before shutdown',
    )
    const aliceBeforeShutdown = alice.events.length
    await server.close()
    expect(
      alice.events
        .slice(aliceBeforeShutdown)
        .filter((e) => e.kind === 'info' && e.text.includes('has left Battle.net.')),
    ).toEqual([])
  }, 30_000)

  it('syncs HTTP squelch/unsquelch live to open /ws/chat sockets, preserves 0x20 on multi-socket tabs, serializes HTTP vs WS races, and retries mid-completeAuth authDirty', async () => {
    const { server } = await bootServer()
    const alice = await createTrackedChatFlow(server.url, activeFlows, 'SqAlice', 'pass1234', {
      name: 'SqAliceChar',
      classId: 1,
    })
    const bob = await createTrackedChatFlow(server.url, activeFlows, 'SqBob', 'pass1234', {
      name: 'SqBobChar',
      classId: 4,
    })

    // 1. HTTP POST /api/v1/squelch immediately emits userFlags (| 0x20) on open /ws/chat and filters say/whisper!
    const mark1 = alice.events.length
    await alice.flow.squelchUser('SqBob')
    const sqFlagEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'userFlags' &&
        e.username === 'SqBobChar' &&
        ((e.userFlags ?? 0) & CHAT_USER_FLAGS.squelched) !== 0,
      mark1,
      'HTTP squelch live userFlags 0x20',
    )
    expect((sqFlagEv.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(CHAT_USER_FLAGS.squelched)

    const mark2 = alice.events.length
    await bob.flow.sendChat('Blocked channel message')
    await bob.flow.sendChat('/w SqAliceChar Blocked whisper')
    await new Promise<void>((res) => setTimeout(res, 100))
    expect(
      alice.events.slice(mark2).filter((e) => e.text.includes('Blocked')),
    ).toEqual([])

    // 2. Multi-socket 2nd tab (alreadyConnected === true) sees 0x20 on showUser for SqBobChar!
    const aliceTok2 = await registerAndLoginToken(server.url, 'SqAlice', 'pass1234', {
      skipRegister: true,
    })
    const aliceTab2 = await openAuthedChatProbe(server.wsBaseUrl, aliceTok2)
    activeProbes.push(aliceTab2)
    const showBobOnTab2 = await aliceTab2.waitForChatEvent(
      (e) => e.kind === 'showUser' && e.username === 'SqBobChar',
      0,
      'tab2 showUser SqBobChar with 0x20',
    )
    expect((showBobOnTab2.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
      CHAT_USER_FLAGS.squelched,
    )

    // 3. HTTP DELETE /api/v1/squelch/:username immediately clears 0x20 and restores say delivery!
    const mark3 = alice.events.length
    await alice.flow.unsquelchUser('SqBob')
    await alice.waitForEvent(
      (e) =>
        e.kind === 'userFlags' &&
        e.username === 'SqBobChar' &&
        ((e.userFlags ?? 0) & CHAT_USER_FLAGS.squelched) === 0,
      mark3,
      'HTTP unsquelch clears userFlags 0x20',
    )
    const mark4 = alice.events.length
    await bob.flow.sendChat('Visible again!')
    const visibleEv = await alice.waitForEvent(
      (e) => e.kind === 'talk' && e.text === 'Visible again!',
      mark4,
      'say restored after HTTP unsquelch',
    )
    expect(visibleEv.text).toBe('Visible again!')

    // 4. Concurrent HTTP vs WS squelch/unsquelch race: disk === live ChatChannelService state!
    await Promise.all([
      alice.flow.squelchUser('SqBob').catch(() => {}),
      alice.flow.sendChat('/squelch *SqBob'),
      alice.flow.unsquelchUser('SqBob').catch(() => {}),
      alice.flow.sendChat('/squelch *SqBob'),
    ])
    await new Promise<void>((res) => setTimeout(res, 150))
    const diskSquelched = await server.services.social.isSquelched('SqAlice', 'SqBob')
    const liveSquelched = server.services.chat.isUserSquelched('SqAlice', 'SqBob')
    expect(liveSquelched).toBe(diskSquelched)

    // 5. Deterministic mid-completeAuth squelch mutation (`authDirty` retry)
    const clock: RealmClock = { nowMs: () => 1_700_000_000_000 }
    const random: RealmRandom = { randomBytes: (n) => new Uint8Array(n).fill(7) }
    const acctStore = new InMemoryAccountStore()
    const baseSocialStore = new InMemorySocialStore()
    const accounts = new AccountService({
      accounts: acctStore,
      hasher: makeDummyHasher(),
      clock,
    })
    const sessions = new SessionService({ clock, random })
    await accounts.register({ username: 'AuthRaceOwner', password: 'pw1234' })
    await accounts.register({ username: 'AuthRaceTarget', password: 'pw1234' })
    const loginRes = await accounts.login({ username: 'AuthRaceOwner', password: 'pw1234' })
    const sess = await sessions.createSession(loginRes.account.username)

    let firstGetStarted!: () => void
    const firstGetStartedPromise = new Promise<void>((res) => {
      firstGetStarted = res
    })
    let releaseFirstGet!: () => void
    const releaseFirstGetPromise = new Promise<void>((res) => {
      releaseFirstGet = res
    })
    let getCalls = 0
    const gatedSocialStore: SocialStore = {
      get: async (acct) => {
        if (acct.toLowerCase() === 'authraceowner') {
          getCalls += 1
          if (getCalls === 1) {
            firstGetStarted()
            await releaseFirstGetPromise
          }
        }
        return await baseSocialStore.get(acct)
      },
      save: (rec: RealmSocialRecord) => baseSocialStore.save(rec),
      listAll: () => baseSocialStore.listAll(),
      withSocialLock: (acct, fn) => baseSocialStore.withSocialLock(acct, fn),
    }

    let chatWs!: ChatWsServer
    const raceSocial = new SocialService({
      store: gatedSocialStore,
      accounts: acctStore,
      clock,
      onSquelchChanged: (owner, action, target) => {
        chatWs.applySquelchChanged(owner, action, target)
      },
    })
    const raceChat = new ChatChannelService({ clock, social: raceSocial })
    raceChat.connect('AuthRaceTarget', { charName: 'TargetChar', channel: 'Diablo II' })

    chatWs = new ChatWsServer({
      chat: raceChat,
      sessions,
      accounts,
      social: raceSocial,
      logger: new RealmLogger({ level: 'silent' }),
      defaultChannel: 'Diablo II',
      authTimeoutMs: 5_000,
      maxFrameBytes: 8_192,
      maxOutboundBufferBytes: 1024 * 1024,
    })

    const rawHttp = createHttpServer((_req, res) => {
      res.statusCode = 404
      res.end()
    })
    rawHttp.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      chatWs.handleUpgrade(req, socket, head, new URL(req.url ?? '/ws/chat', 'http://127.0.0.1'), '127.0.0.1')
    })
    await new Promise<void>((res) => rawHttp.listen(0, '127.0.0.1', () => res()))
    const racePort = (rawHttp.address() as AddressInfo).port
    try {
      const raceProbe = await openRawWsProbe(`ws://127.0.0.1:${racePort}/ws/chat`)
      raceProbe.ws.send(JSON.stringify({ type: 'auth', token: sess.token }))
      // Wait until completeAuth is paused on the first socialStore.get() call
      await firstGetStartedPromise
      // Mutate squelch via SocialService mid-auth -> marks authDirty = true!
      await raceSocial.squelch('AuthRaceOwner', 'AuthRaceTarget')
      // Release the stale first get() -> completeAuth MUST retry and hydrate AuthRaceTarget!
      releaseFirstGet()
      await waitUntil(() =>
        raceProbe.messages.some((m) => m.text !== undefined && m.text.includes('"auth_ok"')),
      )
      expect(getCalls).toBeGreaterThanOrEqual(2)
      expect(raceChat.isUserSquelched('AuthRaceOwner', 'AuthRaceTarget')).toBe(true)
      // Verify showUser sent to AuthRaceOwner has 0x20 on TargetChar
      await waitUntil(() =>
        raceProbe.messages.some(
          (m) =>
            m.text !== undefined &&
            m.text.includes('"showUser"') &&
            m.text.includes('"TargetChar"'),
        ),
      )
      const showMsg = raceProbe.messages
        .filter((m) => m.text !== undefined)
        .map((m) => JSON.parse(m.text!) as RealmChatS2cMessage)
        .find(
          (m) =>
            m.type === 'chat_event' &&
            m.event.kind === 'showUser' &&
            m.event.username === 'TargetChar',
        )
      expect(showMsg?.type).toBe('chat_event')
      if (showMsg?.type === 'chat_event') {
        expect((showMsg.event.userFlags ?? 0) & CHAT_USER_FLAGS.squelched).toBe(
          CHAT_USER_FLAGS.squelched,
        )
      }
      raceProbe.ws.close(1000, 'done')
      await raceProbe.closed
    } finally {
      chatWs.closeAll()
      await new Promise<void>((res) => rawHttp.close(() => res()))
    }
  }, 25_000)

  it('enforces independent chatSocial rate limiting without tripping /stats rate limits', async () => {
    const { server } = await bootServer({
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
          chatStats: { maxRequests: 20, windowMs: 60_000, burst: 20 },
          chatSocial: { maxRequests: 2, windowMs: 60_000, burst: 2 },
        },
      },
    })

    const client = await createTrackedChatFlow(server.url, activeFlows, 'RateUser', 'pass1234', {
      name: 'RateSorc',
      classId: 1,
    })

    const mark = client.events.length
    await client.flow.sendChat('/f l')
    await client.flow.sendChat('/f l')
    await client.flow.sendChat('/f l')

    const rateErr = await client.waitForEvent(
      (e) =>
        e.kind === 'error' &&
        e.text === 'You are using social commands too quickly; please wait.',
      mark,
      'chatSocial rate limit error',
    )
    expect(rateErr.text).toBe('You are using social commands too quickly; please wait.')

    // /stats bucket MUST remain independent and succeed immediately!
    const statsMark = client.events.length
    await client.flow.sendChat('/stats')
    const statsEv = await client.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('RateSorc'),
      statsMark,
      '/stats succeeds despite chatSocial throttle',
    )
    expect(statsEv.kind).toBe('info')
  }, 20_000)

  it('emits exactly one leave notice on worker crash (masking private game) and admin forceCloseRoom, and enforces FIFO per-actor enter->leave->enter ordering with zero orphan leaves', async () => {
    // 1. Worker crash (passworded private game) + Admin forceCloseRoom (public game)
    const { server } = await bootServer({
      allowTestFaultInjection: true,
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    })

    const alice = await createTrackedChatFlow(server.url, activeFlows, 'ExitAlice', 'pass1234', {
      name: 'ExitAliceSorc',
      classId: 1,
    })
    const bob = await createTrackedChatFlow(
      server.url,
      activeFlows,
      'ExitBob',
      'pass1234',
      { name: 'ExitBobBarb', classId: 4 },
      { skipEnterChat: true },
    )
    // Mutual friends
    await alice.flow.addFriend('ExitBob')
    await bob.flow.addFriend('ExitAlice')

    // 1a. Worker crash while Bob is in a password-protected private game -> exactly ONE masked leave notice!
    const markCrashEnter = alice.events.length
    await bob.flow.createGame({
      name: 'CrashVault99',
      password: 'CrashPass99',
      difficulty: 0,
    })
    await bob.flow.joinGame('CrashVault99', 'CrashPass99')
    const crashEnterEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' &&
        e.text.includes('ExitBobBarb (*ExitBob)') &&
        e.text.includes('entered a private '),
      markCrashEnter,
      'Alice sees Bob enter private CrashVault99',
    )
    expect(crashEnterEv.text).not.toContain('CrashVault99')
    expect(crashEnterEv.text).not.toContain('CrashPass99')

    const crashRoom = server.listRooms().find((r) => r.name === 'CrashVault99')!
    expect(crashRoom).toBeDefined()
    const crashWorkerId = server.scheduler.getWorkerIdForGame(crashRoom.gameId)!
    expect(typeof crashWorkerId).toBe('number')

    const markCrashLeave = alice.events.length
    await server.forceCrashWorkerForTest(crashWorkerId, 42)
    const crashLeaveEv = await alice.waitForEvent(
      (e) =>
        e.kind === 'info' &&
        e.text === 'Your friend ExitBobBarb (*ExitBob) left a private game.',
      markCrashLeave,
      'Alice sees Bob leave private game on worker crash',
    )
    expect(crashLeaveEv.text).not.toContain('CrashVault99')
    expect(crashLeaveEv.text).not.toContain('CrashPass99')
    await new Promise<void>((res) => setTimeout(res, 120))
    const crashLeaveCount = alice.events
      .slice(markCrashLeave)
      .filter((e) => e.kind === 'info' && e.text.includes('left a private game')).length
    expect(crashLeaveCount).toBe(1)

    // 1b. Admin `POST /admin/api/rooms/:gameId/close` (`forceCloseRoom`) -> exactly ONE leave notice!
    const bobFlow2 = createTestRealmFlow(server.url)
    activeFlows.push(bobFlow2)
    await bobFlow2.login('ExitBob', 'pass1234')
    await bobFlow2.enterRealm()
    await bobFlow2.selectCharacter('ExitBobBarb')

    const markAdminEnter = alice.events.length
    await bobFlow2.createGame({ name: 'ForceCloseRm', difficulty: 0 })
    await bobFlow2.joinGame('ForceCloseRm')
    await alice.waitForEvent(
      (e) => e.kind === 'info' && e.text.includes('ForceCloseRm'),
      markAdminEnter,
      'Alice sees Bob enter ForceCloseRm',
    )

    const fcRoom = server.listRooms().find((r) => r.name === 'ForceCloseRm')!
    expect(fcRoom).toBeDefined()
    const markAdminLeave = alice.events.length
    const closeRes = await fetch(`${server.admin!.url}/admin/api/rooms/${fcRoom.gameId}/close`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'maintenance' }),
    })
    expect(closeRes.status).toBe(200)

    await alice.waitForEvent(
      (e) =>
        e.kind === 'info' &&
        e.text === 'Your friend ExitBobBarb (*ExitBob) left game ForceCloseRm.',
      markAdminLeave,
      'Alice sees Bob leave ForceCloseRm on admin forceCloseRoom',
    )
    await new Promise<void>((res) => setTimeout(res, 120))
    const adminLeaveCount = alice.events
      .slice(markAdminLeave)
      .filter((e) => e.kind === 'info' && e.text.includes('left game ForceCloseRm')).length
    expect(adminLeaveCount).toBe(1)

    // 2. Rapid enter -> leave -> enter with gated/delayed SocialStore.get:
    //    verifies zero orphan leaves AND strict per-actor FIFO order (entered G1 -> left G1 -> entered G2).
    const clock: RealmClock = { nowMs: () => 1_700_000_000_000 }
    const random: RealmRandom = { randomBytes: (n) => new Uint8Array(n).fill(9) }
    const acctStore = new InMemoryAccountStore()
    const baseSocialStore = new InMemorySocialStore()
    const accounts = new AccountService({
      accounts: acctStore,
      hasher: makeDummyHasher(),
      clock,
    })
    const sessions = new SessionService({ clock, random })
    await accounts.register({ username: 'OrderAlice', password: 'pw1234' })
    await accounts.register({ username: 'OrderBob', password: 'pw1234' })
    await baseSocialStore.save({
      accountName: 'OrderAlice',
      friends: ['OrderBob'],
      squelched: [],
      updatedAt: 1,
    })
    await baseSocialStore.save({
      accountName: 'OrderBob',
      friends: ['OrderAlice'],
      squelched: [],
      updatedAt: 1,
    })

    let nextBobGetGate: {
      readonly promise: Promise<void>
      readonly onStart: () => void
    } | null = null
    const gatedSocialStore: SocialStore = {
      get: async (acct) => {
        if (acct.toLowerCase() === 'orderbob' && nextBobGetGate !== null) {
          const gate = nextBobGetGate
          nextBobGetGate = null
          gate.onStart()
          await gate.promise
        }
        return await baseSocialStore.get(acct)
      },
      save: (rec) => baseSocialStore.save(rec),
      listAll: () => baseSocialStore.listAll(),
      withSocialLock: (acct, fn) => baseSocialStore.withSocialLock(acct, fn),
    }

    const orderSocial = new SocialService({
      store: gatedSocialStore,
      accounts: acctStore,
      clock,
    })
    const orderChat = new ChatChannelService({ clock, social: orderSocial })
    const orderChatWs = new ChatWsServer({
      chat: orderChat,
      sessions,
      accounts,
      social: orderSocial,
      logger: new RealmLogger({ level: 'silent' }),
      defaultChannel: 'Diablo II',
      authTimeoutMs: 5_000,
      maxFrameBytes: 8_192,
      maxOutboundBufferBytes: 1024 * 1024,
    })

    const orderHttp = createHttpServer((_req, res) => {
      res.statusCode = 404
      res.end()
    })
    orderHttp.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      orderChatWs.handleUpgrade(
        req,
        socket,
        head,
        new URL(req.url ?? '/ws/chat', 'http://127.0.0.1'),
        '127.0.0.1',
      )
    })
    await new Promise<void>((res) => orderHttp.listen(0, '127.0.0.1', () => res()))
    const orderPort = (orderHttp.address() as AddressInfo).port
    const aliceSess = await sessions.createSession('OrderAlice')

    try {
      const aliceClient = await openAuthedChatProbe(`ws://127.0.0.1:${orderPort}`, aliceSess.token)
      activeProbes.push(aliceClient)

      // 2a. Ultra-rapid enter G0 -> leave G0 while enter G0's SocialStore.get is still pending -> ZERO orphan leave!
      let flashStarted!: () => void
      const flashStartedP = new Promise<void>((res) => {
        flashStarted = res
      })
      let releaseFlash!: () => void
      const flashGateP = new Promise<void>((res) => {
        releaseFlash = res
      })
      nextBobGetGate = { promise: flashGateP, onStart: flashStarted }

      const markFlash = aliceClient.chatEvents.length
      orderChatWs.notifyFriendsEnteredGame({
        gameId: 100,
        gameName: 'FlashGame',
        hasPassword: false,
        expansion: true,
        hardcore: false,
        ladder: false,
        difficulty: 0,
        accountName: 'OrderBob',
        charName: 'OrderBobChar',
      })
      await flashStartedP
      orderChatWs.notifyFriendsLeftGame({
        gameId: 100,
        gameName: 'FlashGame',
        hasPassword: false,
        expansion: true,
        hardcore: false,
        ladder: false,
        difficulty: 0,
        accountName: 'OrderBob',
        charName: 'OrderBobChar',
      })
      releaseFlash()
      await new Promise<void>((res) => setTimeout(res, 100))
      aliceClient.drain()
      expect(
        aliceClient.chatEvents
          .slice(markFlash)
          .filter((e) => e.kind === 'info' && e.text.includes('FlashGame')),
      ).toEqual([])

      // 2b. Entered G1 -> delayed leave G1 + immediate enter G2 -> strict FIFO order (entered G1 -> left G1 -> entered G2)!
      const markFifo = aliceClient.chatEvents.length
      orderChatWs.notifyFriendsEnteredGame({
        gameId: 101,
        gameName: 'FifoGame1',
        hasPassword: false,
        expansion: true,
        hardcore: false,
        ladder: false,
        difficulty: 0,
        accountName: 'OrderBob',
        charName: 'OrderBobChar',
      })
      await aliceClient.waitForChatEvent(
        (e) => e.kind === 'info' && e.text.includes('FifoGame1'),
        markFifo,
        'entered FifoGame1',
      )

      let leave1Started!: () => void
      const leave1StartedP = new Promise<void>((res) => {
        leave1Started = res
      })
      let releaseLeave1!: () => void
      const leave1GateP = new Promise<void>((res) => {
        releaseLeave1 = res
      })
      // Delay ONLY the `leave G1` SocialStore.get; `enter G2` will resolve immediately once dequeued!
      nextBobGetGate = { promise: leave1GateP, onStart: leave1Started }

      orderChatWs.notifyFriendsLeftGame({
        gameId: 101,
        gameName: 'FifoGame1',
        hasPassword: false,
        expansion: true,
        hardcore: false,
        ladder: false,
        difficulty: 0,
        accountName: 'OrderBob',
        charName: 'OrderBobChar',
      })
      orderChatWs.notifyFriendsEnteredGame({
        gameId: 102,
        gameName: 'FifoGame2',
        hasPassword: false,
        expansion: true,
        hardcore: false,
        ladder: false,
        difficulty: 0,
        accountName: 'OrderBob',
        charName: 'OrderBobChar',
      })

      await leave1StartedP
      await new Promise<void>((res) => setTimeout(res, 60))
      aliceClient.drain()
      // FifoGame2 MUST NOT overtake the delayed FifoGame1 leave!
      expect(
        aliceClient.chatEvents
          .slice(markFifo)
          .some((e) => e.kind === 'info' && e.text.includes('FifoGame2')),
      ).toBe(false)

      releaseLeave1()
      await aliceClient.waitForChatEvent(
        (e) => e.kind === 'info' && e.text.includes('FifoGame2'),
        markFifo,
        'entered FifoGame2 after delayed leave FifoGame1',
      )
      aliceClient.drain()

      const fifoInfos = aliceClient.chatEvents
        .slice(markFifo)
        .filter((e) => e.kind === 'info')
        .map((e) => e.text)
      expect(fifoInfos).toEqual([
        'Your friend OrderBobChar (*OrderBob) entered a Diablo II Lord of Destruction game called FifoGame1.',
        'Your friend OrderBobChar (*OrderBob) left game FifoGame1.',
        'Your friend OrderBobChar (*OrderBob) entered a Diablo II Lord of Destruction game called FifoGame2.',
      ])
    } finally {
      await orderChatWs.closeAll()
      await new Promise<void>((res) => orderHttp.close(() => res()))
    }
  }, 30_000)
})

// ─── 4. Player REST APIs & RealmOnlineFlow Client Methods ────────────────────

describe('Player REST APIs (/api/v1/friends, /api/v1/squelch, /api/v1/motd) & RealmOnlineFlow (Issue #2205)', () => {
  const dirs: string[] = []
  const servers: RealmServerHandle[] = []
  const activeFlows: RealmOnlineFlow[] = []

  afterEach(async () => {
    while (activeFlows.length > 0) {
      await activeFlows.pop()!.close().catch(() => {})
    }
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  }, 25_000)

  it('validates REST auth, DTO contracts, mutual/one-way/private-game masking, RealmOnlineFlow methods, legacy [Clan]Bob URLs, and restart survival', async () => {
    const dataDir = makeTempRealmDir('d2social-rest-')
    dirs.push(dataDir)

    const bootOpts: RealmServerConfigInput = {
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      maxFriends: 3,
      maxSquelched: 2,
      motd: 'MOTD Line 1\nMOTD Line 2',
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
    }

    const server1 = await startRealmServer(bootOpts)
    servers.push(server1)

    // 1. All 7 player routes require Bearer auth (401 UNAUTHENTICATED)
    for (const [method, path] of [
      ['GET', '/api/v1/friends'],
      ['POST', '/api/v1/friends'],
      ['DELETE', '/api/v1/friends/Bob'],
      ['GET', '/api/v1/squelch'],
      ['POST', '/api/v1/squelch'],
      ['DELETE', '/api/v1/squelch/Bob'],
      ['GET', '/api/v1/motd'],
    ] as const) {
      const res = await fetch(`${server1.url}${path}`, {
        method,
        ...(method === 'POST'
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Bob' }) }
          : {}),
      })
      expect(res.status, `${method} ${path} must require auth`).toBe(401)
    }

    // Seed accounts including legacy PvPGN `[Clan]Bob` directly via storage
    await server1.storage.accounts.create({
      username: '[Clan]Bob',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('legacypw') },
      banned: false,
      createdAt: 1_700_000_000_000,
    })

    const alice = await createTrackedChatFlow(server1.url, activeFlows, 'RestAlice', 'pass1234', {
      name: 'RestAliceSorc',
      classId: 1,
    })
    const pubPeer = await createTrackedChatFlow(server1.url, activeFlows, 'PubPeer', 'pass1234', {
      name: 'PubPeerBarb',
      classId: 4,
    })
    const privPeer = await createTrackedChatFlow(server1.url, activeFlows, 'PrivPeer', 'pass1234', {
      name: 'PrivPeerZon',
      classId: 0,
    })
    const oneWayPeer = await createTrackedChatFlow(server1.url, activeFlows, 'OneWayPeer', 'pass1234', {
      name: 'OneWayChar',
      classId: 3,
    })

    // 2. GET /api/v1/motd via RealmOnlineFlow
    const motdRes = await alice.flow.getMotd()
    expect(motdRes).toEqual({
      motd: 'MOTD Line 1\nMOTD Line 2',
      lines: ['MOTD Line 1', 'MOTD Line 2'],
      updatedAt: null,
    })

    // 3. Friends CRUD + error codes + cap (maxFriends = 3)
    expect(await alice.flow.listFriends()).toEqual({ friends: [], maxFriends: 3 })

    const addPub = await alice.flow.addFriend('PubPeer')
    expect(addPub.friend).toEqual({
      slot: 1,
      username: 'PubPeer',
      mutual: false,
      status: 'offline',
    })
    expect(addPub.maxFriends).toBe(3)

    // Duplicate -> 409 FRIEND_ALREADY_ADDED
    await expect(alice.flow.addFriend('pubpeer')).rejects.toMatchObject({
      code: 'FRIEND_ALREADY_ADDED',
      status: 409,
    })

    // Nonexistent -> 404 ACCOUNT_NOT_FOUND
    await expect(alice.flow.addFriend('NoSuchAcct')).rejects.toMatchObject({
      code: 'ACCOUNT_NOT_FOUND',
      status: 404,
    })

    await alice.flow.addFriend('PrivPeer')
    await alice.flow.addFriend('OneWayPeer')

    // Cap reached -> 409 FRIEND_LIMIT_REACHED
    await expect(alice.flow.addFriend('[Clan]Bob')).rejects.toMatchObject({
      code: 'FRIEND_LIMIT_REACHED',
      status: 409,
    })

    // Make PubPeer & PrivPeer mutual; leave OneWayPeer strictly one-way!
    await pubPeer.flow.addFriend('RestAlice')
    await privPeer.flow.addFriend('RestAlice')

    // PubPeer enters public game, PrivPeer enters private passworded game, OneWayPeer is online in lobby
    await pubPeer.flow.createGame({ name: 'RestPubGame', difficulty: 0 })
    await pubPeer.flow.joinGame('RestPubGame')
    await privPeer.flow.createGame({
      name: 'RestSecretVault',
      password: 'SecretPassword1',
      difficulty: 0,
    })
    await privPeer.flow.joinGame('RestSecretVault', 'SecretPassword1')

    const listed = await alice.flow.listFriends()
    expect(listed.maxFriends).toBe(3)
    const byName = new Map<string, RealmFriendEntry>(
      listed.friends.map((f) => [f.username, f]),
    )

    expect(byName.get('PubPeer')).toMatchObject({
      slot: 1,
      username: 'PubPeer',
      mutual: true,
      status: 'in_game',
      charName: 'PubPeerBarb',
      gameName: 'RestPubGame',
      isPrivateGame: false,
    })
    const privEntry = byName.get('PrivPeer')!
    expect(privEntry).toMatchObject({
      slot: 2,
      username: 'PrivPeer',
      mutual: true,
      status: 'in_game',
      charName: 'PrivPeerZon',
      isPrivateGame: true,
    })
    expect('gameName' in privEntry).toBe(false)
    expect(JSON.stringify(privEntry)).not.toContain('RestSecretVault')
    expect(JSON.stringify(privEntry)).not.toContain('SecretPassword1')

    const oneWayEntry = byName.get('OneWayPeer')!
    expect(oneWayEntry).toEqual({
      slot: 3,
      username: 'OneWayPeer',
      mutual: false,
      status: 'offline',
    })

    // Remove OneWayPeer and add/remove legacy `[Clan]Bob` (exercises encodeRealmPathSegment!)
    const remRes = await alice.flow.removeFriend('OneWayPeer')
    expect(remRes.removed).toBe('OneWayPeer')
    await expect(alice.flow.removeFriend('OneWayPeer')).rejects.toMatchObject({
      code: 'FRIEND_NOT_FOUND',
      status: 404,
    })

    await alice.flow.addFriend('[Clan]Bob')
    const remLegacy = await alice.flow.removeFriend('[Clan]Bob')
    expect(remLegacy.removed).toBe('[Clan]Bob')

    // 4. Squelch CRUD + error codes + cap (maxSquelched = 2) + legacy `[Clan]Bob`
    expect(await alice.flow.listSquelched()).toEqual({ squelched: [], maxSquelched: 2 })
    const sq1 = await alice.flow.squelchUser('[Clan]Bob')
    expect(sq1).toEqual({
      squelchedAccount: '[Clan]Bob',
      squelched: ['[Clan]Bob'],
      maxSquelched: 2,
    })
    await expect(alice.flow.squelchUser('[clan]bob')).rejects.toMatchObject({
      code: 'SQUELCH_ALREADY_ADDED',
      status: 409,
    })
    await alice.flow.squelchUser('OneWayPeer')
    await expect(alice.flow.squelchUser('PubPeer')).rejects.toMatchObject({
      code: 'SQUELCH_LIMIT_REACHED',
      status: 409,
    })

    // Unsquelch legacy `[Clan]Bob` via DELETE /api/v1/squelch/%5BClan%5DBob
    const unsqLegacy = await alice.flow.unsquelchUser('[Clan]Bob')
    expect(unsqLegacy).toEqual({
      removed: '[Clan]Bob',
      squelched: ['OneWayPeer'],
      maxSquelched: 2,
    })
    await expect(alice.flow.unsquelchUser('[Clan]Bob')).rejects.toBeInstanceOf(RealmApiError)
    await expect(alice.flow.unsquelchUser('[Clan]Bob')).rejects.toMatchObject({
      code: 'SQUELCH_NOT_FOUND',
      status: 404,
    })

    // 5. Full daemon restart -> friends & squelch lists survive intact!
    while (activeFlows.length > 0) {
      await activeFlows.pop()!.close().catch(() => {})
    }
    await server1.close()
    servers.pop()

    const server2 = await startRealmServer(bootOpts)
    servers.push(server2)
    const aliceAfterRestart = createTestRealmFlow(server2.url)
    activeFlows.push(aliceAfterRestart)
    await aliceAfterRestart.login('RestAlice', 'pass1234')
    await aliceAfterRestart.enterRealm()

    const friendsAfter = await aliceAfterRestart.listFriends()
    expect(friendsAfter.friends.map((f) => f.username)).toEqual(['PubPeer', 'PrivPeer'])
    expect(await aliceAfterRestart.listSquelched()).toEqual({
      squelched: ['OneWayPeer'],
      maxSquelched: 2,
    })
  }, 30_000)
})

// ─── 5. Admin MOTD API (GET/PUT /admin/api/motd), Precedence & Shutdown 503 ─

describe('Admin MOTD API (GET/PUT /admin/api/motd), Audit Log, Restart Precedence & Shutdown 503 (Issue #2205)', () => {
  const dirs: string[] = []
  const servers: RealmServerHandle[] = []
  const activeProbes: RawAuthedChatClient[] = []

  afterEach(async () => {
    while (activeProbes.length > 0) {
      await activeProbes.pop()!.close().catch(() => {})
    }
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {})
    }
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  }, 25_000)

  it('enforces auth, validates C0/C1/line/length caps, counts unique broadcast recipients, audits before responding, persists override & clear across restart, and returns 503 during shutdown', async () => {
    const dataDir = makeTempRealmDir('d2motd-admin-')
    dirs.push(dataDir)

    const bootOpts: RealmServerConfigInput = {
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      motd: 'Config Default MOTD',
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    }

    const server1 = await startRealmServer(bootOpts)
    servers.push(server1)
    const adminUrl = server1.admin!.url

    const adminFetch = (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      return fetch(`${adminUrl}${path}`, { ...init, headers })
    }

    // 1. Unauthenticated rejected with 401
    expect((await fetch(`${adminUrl}/admin/api/motd`)).status).toBe(401)
    expect(
      (
        await fetch(`${adminUrl}/admin/api/motd`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'Nope' }),
        })
      ).status,
    ).toBe(401)

    // 2. GET /admin/api/motd returns initial config MOTD + security headers
    const getInit = await adminFetch('/admin/api/motd')
    expect(getInit.status).toBe(200)
    expect(getInit.headers.get('content-security-policy')).toBe(
      ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
    )
    expect(getInit.headers.get('cache-control')).toBe('no-store')
    expect(await getInit.json()).toEqual({
      ok: true,
      motd: {
        text: 'Config Default MOTD',
        lines: ['Config Default MOTD'],
        source: 'config',
        updatedAt: null,
      },
    })

    // 3. PUT validation rejections -> 400 BAD_REQUEST (no silent truncation/stripping on admin input)
    const invalidBodies: readonly unknown[] = [
      { text: 12345 },
      { text: 'a'.repeat(2049) },
      { text: 'bad\x00nul' },
      { text: 'bad\x07bell' },
      { text: 'bad\x1b[31mansi' },
      { text: 'bad\x7fdel' },
      { text: 'bad\x85nel' },
      { text: 'bad\x9bcsi' },
      { text: Array.from({ length: 21 }, (_, idx) => `L${idx}`).join('\n') },
      { text: 'x'.repeat(256) },
      { text: 'valid text', broadcast: 'yes' },
    ]
    for (const badBody of invalidBodies) {
      const res = await adminFetch('/admin/api/motd', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(badBody),
      })
      expect(res.status, `Expected 400 for ${JSON.stringify(badBody)}`).toBe(400)
      const json = (await res.json()) as { readonly ok: boolean; readonly code: string }
      expect(json.ok).toBe(false)
      expect(json.code).toBe('BAD_REQUEST')
    }

    // 4. Connect 2 distinct chat accounts (User1 with TWO sockets, User2 with ONE socket)
    const tok1 = await registerAndLoginToken(server1.url, 'MotdWatcher1', 'pass1234')
    const tok2 = await registerAndLoginToken(server1.url, 'MotdWatcher2', 'pass1234')
    const w1a = await openAuthedChatProbe(server1.wsBaseUrl, tok1)
    const w1b = await openAuthedChatProbe(server1.wsBaseUrl, tok1)
    const w2 = await openAuthedChatProbe(server1.wsBaseUrl, tok2)
    activeProbes.push(w1a, w1b, w2)

    const w1aMark = w1a.chatEvents.length
    const w2Mark = w2.chatEvents.length

    // Valid PUT with \r\n, \t, and 3 lines + broadcast: true
    const putOk = await adminFetch('/admin/api/motd', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Actor': 'release-ops',
      },
      body: JSON.stringify({
        text: 'Banner\tOne\r\nBanner Two\nBanner Three',
        broadcast: true,
      }),
    })
    expect(putOk.status).toBe(200)
    const putBody = (await putOk.json()) as {
      readonly ok: true
      readonly motd: {
        readonly text: string
        readonly lines: readonly string[]
        readonly source: string
        readonly updatedAt: number | null
        readonly updatedBy?: string
      }
      readonly broadcast: { readonly sent: boolean; readonly chatRecipients: number }
    }
    expect(putBody.motd.text).toBe('Banner One\nBanner Two\nBanner Three')
    expect(putBody.motd.lines).toEqual(['Banner One', 'Banner Two', 'Banner Three'])
    expect(putBody.motd.source).toBe('persisted')
    expect(typeof putBody.motd.updatedAt).toBe('number')
    expect(putBody.motd.updatedBy).toBe('legacy-admin')
    // Unique chat recipients (NOT 3 * 2 = 6!)
    expect(putBody.broadcast.sent).toBe(true)
    expect(putBody.broadcast.chatRecipients).toBe(2)

    // Both users received all 3 broadcast lines
    await w1a.waitForChatEvent(
      (e) => e.kind === 'broadcast' && e.text === 'Banner Three',
      w1aMark,
      'w1a receives 3rd MOTD broadcast line',
    )
    await w2.waitForChatEvent(
      (e) => e.kind === 'broadcast' && e.text === 'Banner Three',
      w2Mark,
      'w2 receives 3rd MOTD broadcast line',
    )

    // Fsynced AdminAuditLog entry MUST already be on disk immediately after response!
    // (Prior invalid PUT attempts were audited as ok:false/400; latest entry is the successful 200 update.)
    const auditPath = join(dataDir, 'audit', 'admin-audit.ndjson')
    const audits = readDiskAuditEntries(auditPath)
    expect(audits.some((a) => a.method === 'PUT' && a.path === '/admin/api/motd' && a.statusCode === 400 && !a.ok)).toBe(true)
    const motdAudit = audits[audits.length - 1]
    expect(motdAudit).toBeDefined()
    expect(motdAudit!.method).toBe('PUT')
    expect(motdAudit!.path).toBe('/admin/api/motd')
    expect(motdAudit!.ok).toBe(true)
    expect(motdAudit!.statusCode).toBe(200)
    expect(motdAudit!.actor).toBe('legacy-admin')
    expect(motdAudit!.role).toBe('superadmin')

    // 5. Restart server with same config MOTD -> persisted admin MOTD wins!
    while (activeProbes.length > 0) {
      await activeProbes.pop()!.close().catch(() => {})
    }
    await server1.close()
    servers.pop()

    const server2 = await startRealmServer(bootOpts)
    servers.push(server2)
    const admin2Fetch = (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      return fetch(`${server2.admin!.url}${path}`, { ...init, headers })
    }
    const afterRestartGet = (await (await admin2Fetch('/admin/api/motd')).json()) as {
      readonly motd: { readonly text: string; readonly source: string }
    }
    expect(afterRestartGet.motd.text).toBe('Banner One\nBanner Two\nBanner Three')
    expect(afterRestartGet.motd.source).toBe('persisted')

    // 6. Explicit empty-string clear -> broadcast: { sent: false, chatRecipients: 0 }, survives restart over config MOTD!
    const clearRes = await admin2Fetch('/admin/api/motd', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '', broadcast: true }),
    })
    expect(clearRes.status).toBe(200)
    expect(await clearRes.json()).toMatchObject({
      ok: true,
      motd: { text: '', lines: [], source: 'persisted' },
      broadcast: { sent: false, chatRecipients: 0 },
    })

    await server2.close()
    servers.pop()

    const server3 = await startRealmServer(bootOpts)
    servers.push(server3)
    const afterClearRestart = (await (
      await fetch(`${server3.admin!.url}/admin/api/motd`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
    ).json()) as { readonly motd: { readonly text: string; readonly lines: readonly string[]; readonly source: string } }
    expect(afterClearRestart.motd.text).toBe('')
    expect(afterClearRestart.motd.lines).toEqual([])
    expect(afterClearRestart.motd.source).toBe('persisted')

    // 7. Shutdown 503 SERVER_DOWN check via createAdminRequestHandler with isShuttingDown = true
    const stubHandler = createAdminRequestHandler({
      realm: {
        ...server3,
        isShuttingDown: true,
      },
      auditLog: new AdminAuditLog(join(dataDir, 'audit', 'admin-audit.ndjson')),
      uiHtml: Buffer.from('<!doctype html><html></html>', 'utf8'),
      tokenSha256: hashAdminTokenSha256(ADMIN_TOKEN),
      actorHeaderName: 'x-admin-actor',
      maxJsonBodyBytes: 64 * 1024,
      maxSaveImportBytes: 64 * 1024,
      maxFailedAuthPerMinute: 100,
    })
    const shutHttp = createHttpServer((req, res) => {
      void stubHandler(req, res)
    })
    await new Promise<void>((res) => shutHttp.listen(0, '127.0.0.1', () => res()))
    const shutPort = (shutHttp.address() as AddressInfo).port
    try {
      const shutRes = await fetch(`http://127.0.0.1:${shutPort}/admin/api/motd`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${ADMIN_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: 'During shutdown' }),
      })
      expect(shutRes.status).toBe(503)
      const shutBody = (await shutRes.json()) as { readonly ok: boolean; readonly code: string }
      expect(shutBody.ok).toBe(false)
      expect(shutBody.code).toBe('SERVER_DOWN')
    } finally {
      await new Promise<void>((res) => shutHttp.close(() => res()))
    }
  }, 30_000)
})

// ─── 6. deploy/backup-realm-data.sh Verification (Node & Python3 Fallback) ───

describe('deploy/backup-realm-data.sh: social/*.json & meta/motd.json (Node & Python3 Fallback)', () => {
  const dirs: string[] = []

  function mkDir(prefix: string): string {
    const dir = makeTempRealmDir(prefix)
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (dirs.length > 0) {
      removeTempRealmDir(dirs.pop()!)
    }
  })

  async function buildPythonOnlyEnv(root: string): Promise<NodeJS.ProcessEnv> {
    const pyBinDir = join(root, 'py-only-bin')
    mkdirSync(pyBinDir, { recursive: true })
    const toolNames = [
      'bash',
      'env',
      'python3',
      'tar',
      'gzip',
      'date',
      'mktemp',
      'mkdir',
      'mv',
      'chmod',
      'rm',
      'tail',
      'cat',
      'sha256sum',
      'shasum',
      'printf',
    ]
    for (const tool of toolNames) {
      const found = await execCmd('which', [tool])
      if (found.code === 0) {
        const resolved = found.stdout.trim().split('\n')[0]
        if (resolved !== undefined && resolved.length > 0) {
          symlinkSync(resolved, join(pyBinDir, tool))
        }
      }
    }
    return { ...process.env, PATH: pyBinDir }
  }

  async function seedSocialAndMotdData(dataDir: string, includeSocial = true): Promise<void> {
    const storage = new FileRealmStorage({ dataDir })
    await storage.init('backup-2205')
    await storage.accounts.create({
      username: '[Clan]Bob',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('seed-pass') },
      banned: false,
      createdAt: 1_700_000_000_000,
    })
    await storage.motd.set({
      text: 'Backup MOTD Line 1\nLine 2',
      updatedAt: 1_700_000_001_000,
      updatedBy: 'ops',
    })
    if (includeSocial) {
      await storage.social.save({
        accountName: '[Clan]Bob',
        friends: ['Alice'],
        squelched: ['Spammer'],
        updatedAt: 1_700_000_002_000,
      })
    } else {
      rmSync(join(dataDir, 'social'), { recursive: true, force: true })
    }
  }

  for (const runtime of ['node', 'python3'] as const) {
    it(`backs up social/*.json + meta/motd.json, rejects corrupt JSON & symlinks, and tolerates missing social/ (${runtime} runtime)`, async () => {
      const root = mkDir(`d2backup-2205-${runtime}-`)
      const env = runtime === 'python3' ? await buildPythonOnlyEnv(root) : process.env

      // 1. Happy path: includes social/%5bclan%5dbob.json and meta/motd.json + valid .sha256
      const dataDir = join(root, 'data')
      const backupDir = join(root, 'backups')
      await seedSocialAndMotdData(dataDir, true)

      const okRes = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', dataDir, '--backup-dir', backupDir],
        { env },
      )
      expect(okRes.code, `${runtime} backup failed: ${okRes.stderr}\n${okRes.stdout}`).toBe(0)

      const archives = readdirSync(backupDir).filter((f) => f.endsWith('.tar.gz'))
      expect(archives).toHaveLength(1)
      const archivePath = join(backupDir, archives[0]!)
      const sidecarText = readFileSync(join(backupDir, `${archives[0]!}.sha256`), 'utf8').trim()
      const expectedSha = createHash('sha256').update(readFileSync(archivePath)).digest('hex')
      expect(sidecarText).toBe(`${expectedSha}  ${archives[0]!}`)

      const tarList = await execCmd('tar', ['-tzf', archivePath])
      expect(tarList.code).toBe(0)
      const tarEntries = tarList.stdout
        .split('\n')
        .map((line) => line.trim().replace(/^\.\//, ''))
        .filter((line) => line.length > 0)
      expect(tarEntries).toContain('social/%5bclan%5dbob.json')
      expect(tarEntries).toContain('meta/motd.json')

      // 2. Rejects corrupt JSON in social/*.json (plus NaN under python3) without writing archive
      const corruptSocialDir = join(root, 'data-corrupt-social')
      const corruptSocialBak = join(root, 'bak-corrupt-social')
      await seedSocialAndMotdData(corruptSocialDir, true)
      writeFileSync(
        join(corruptSocialDir, 'social', 'corrupt.json'),
        runtime === 'python3' ? '{"friends": [], "updatedAt": NaN}\n' : '{invalid-json',
        'utf8',
      )
      const badSocial = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', corruptSocialDir, '--backup-dir', corruptSocialBak],
        { env },
      )
      expect(badSocial.code, `${runtime} must reject corrupt social JSON`).not.toBe(0)
      if (existsSync(corruptSocialBak)) {
        expect(readdirSync(corruptSocialBak).filter((f) => f.endsWith('.tar.gz'))).toEqual([])
      }

      // 3. Rejects corrupt JSON in meta/motd.json without writing archive
      const corruptMotdDir = join(root, 'data-corrupt-motd')
      const corruptMotdBak = join(root, 'bak-corrupt-motd')
      await seedSocialAndMotdData(corruptMotdDir, true)
      writeFileSync(join(corruptMotdDir, 'meta', 'motd.json'), '{broken-motd', 'utf8')
      const badMotd = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', corruptMotdDir, '--backup-dir', corruptMotdBak],
        { env },
      )
      expect(badMotd.code, `${runtime} must reject corrupt meta/motd.json`).not.toBe(0)

      // 4. Rejects symlink inside social/ and symlinked meta/motd.json
      const outside = join(root, 'outside.json')
      writeFileSync(outside, '{"ok":true}\n', 'utf8')

      const symSocialDir = join(root, 'data-sym-social')
      const symSocialBak = join(root, 'bak-sym-social')
      await seedSocialAndMotdData(symSocialDir, true)
      symlinkSync(outside, join(symSocialDir, 'social', 'evil.json'))
      const symSocialRes = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', symSocialDir, '--backup-dir', symSocialBak],
        { env },
      )
      expect(symSocialRes.code, `${runtime} must reject symlink in social/`).not.toBe(0)

      const symMotdDir = join(root, 'data-sym-motd')
      const symMotdBak = join(root, 'bak-sym-motd')
      await seedSocialAndMotdData(symMotdDir, true)
      rmSync(join(symMotdDir, 'meta', 'motd.json'))
      symlinkSync(outside, join(symMotdDir, 'meta', 'motd.json'))
      const symMotdRes = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', symMotdDir, '--backup-dir', symMotdBak],
        { env },
      )
      expect(symMotdRes.code, `${runtime} must reject symlinked meta/motd.json`).not.toBe(0)

      // 5. Missing social/ directory succeeds gracefully (backward compatibility)
      const noSocialDir = join(root, 'data-no-social')
      const noSocialBak = join(root, 'bak-no-social')
      await seedSocialAndMotdData(noSocialDir, false)
      expect(existsSync(join(noSocialDir, 'social'))).toBe(false)
      const noSocialRes = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', noSocialDir, '--backup-dir', noSocialBak],
        { env },
      )
      expect(noSocialRes.code, `${runtime} must tolerate missing social/: ${noSocialRes.stderr}`).toBe(0)
      expect(readdirSync(noSocialBak).filter((f) => f.endsWith('.tar.gz'))).toHaveLength(1)
    }, 25_000)
  }
})
