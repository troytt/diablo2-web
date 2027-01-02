/**
 * Issue #2202 Admin Force-Close Room (`POST /admin/api/rooms/:gameId/close`) and Server Drain
 * Mode (`POST /admin/api/drain`) acceptance, concurrency, and regression tests.
 *
 * Covers SPEC_2202.md §6:
 * - Force-close normal multi-player room (S2C 0x26 before close, dirty .d2s persisted & locks
 *   released & fsync audit written BEFORE HTTP 200), clean-player savedPlayers deduplication,
 *   UTF-8 code-point-safe auto-broadcast truncation, sandbox room (.d2s bit-for-bit untouched,
 *   savedPlayers: 0), paused room, empty room with/without pending join tickets.
 * - Validation (400), auth (401), post-close / nonexistent (404), double-close race (409
 *   ROOM_CLOSING), mid-join / post-acceptGameWsHello / mid-attachGameClient races, concurrent
 *   executeRoomControl / sandbox enable race (409 ROOM_CLOSING), concurrent kickFirst save import
 *   race, and live worker RPC failure preserving locks.
 * - Drain enable/disable, GET /admin/api/status exposure vs unchanged GET /api/v1/health,
 *   POST /api/v1/games 503 SERVER_DRAINING while existing rooms continue & accept joins,
 *   countdown expiry (timeoutSec & deadlineMs) auto-closing normal + sandbox rooms while ignoring
 *   naturally-closed GAME_NOT_FOUND, true -> true reconfigure, cancel-before-expiry,
 *   cancel/reconfigure-during-auto-close, concurrent POST /api/v1/games TOCTOU rollback, and
 *   input validation + sub-millisecond timeoutSec clamping.
 * - Real OS `node:worker_threads` IPC verification via `admin-close-drain-worker-driver.ts`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  encodeRealmGameHelloC2s,
  getDefault113cItemDataTables,
  readD2sSave113c,
  uuidStringToBytes,
  verifyD2sChecksum,
  writeD2sSave113c,
  type ChatEvent,
  type RealmJoinGameTicket,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import type { CharacterLockInfo, CharacterStore, RealmStorage } from '../../src/server-host/index.ts'
import {
  ADMIN_SECURITY_HEADERS,
  startRealmServer,
  type AdminAuditEntry,
  type AdminServerHandle,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  seedCharacterAttributes,
  spawnWithGroupTimeout,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const ADMIN_TOKEN = 'test-admin-secret-token-2202-close-drain'
const WORKER_RESULT_PREFIX = 'ADMIN_CLOSE_DRAIN_WORKER_RESULT:'

interface SniffedGameEvent {
  readonly kind: 's2c_0x26' | 'close'
  readonly chatType?: number
  readonly color?: number
  readonly senderName?: string
  readonly message?: string
  readonly code?: number
  readonly reason?: string
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength).slice()
  }
  return new Uint8Array(data.slice(0))
}

function parseS2c0x26(pkt: Uint8Array): {
  readonly chatType: number
  readonly color: number
  readonly senderName: string
  readonly message: string
} | null {
  if (pkt.byteLength < 12 || pkt[0] !== 0x26) return null
  const chatType = pkt[1]!
  const color = pkt[8]!
  let idx = 10
  let senderEnd = idx
  while (senderEnd < pkt.byteLength && pkt[senderEnd] !== 0) senderEnd++
  const senderName = Buffer.from(pkt.subarray(idx, senderEnd)).toString('utf8')
  idx = senderEnd + 1
  let msgEnd = idx
  while (msgEnd < pkt.byteLength && pkt[msgEnd] !== 0) msgEnd++
  const message = Buffer.from(pkt.subarray(idx, msgEnd)).toString('utf8')
  return { chatType, color, senderName, message }
}

function createOrderSniffingFlow(baseUrl: string): {
  readonly flow: RealmOnlineFlow
  readonly events: SniffedGameEvent[]
  readonly s2cPackets: Uint8Array[]
} {
  const events: SniffedGameEvent[] = []
  const s2cPackets: Uint8Array[] = []
  const WebSocketCtor: RealmWebSocketCtor = class SniffingWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly framer: D2gsS2cFramer | null
    private readonly isGameWs: boolean

    constructor(url: string, protocols?: string | string[]) {
      this.isGameWs = url.endsWith('/ws/game')
      this.framer = this.isGameWs ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const pkt of this.framer.push(frame.payload)) {
                  const copyPkt = pkt.bytes.slice()
                  s2cPackets.push(copyPkt)
                  const parsed = parseS2c0x26(copyPkt)
                  if (parsed !== null) {
                    events.push({
                      kind: 's2c_0x26',
                      chatType: parsed.chatType,
                      color: parsed.color,
                      senderName: parsed.senderName,
                      message: parsed.message,
                    })
                  }
                }
              }
            } catch {
              // Ignore non-DATA teardown frames.
            }
          }
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          this.onmessage?.({ data: copy.buffer })
        } else {
          this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
        }
      })
      this.ws.on('error', (err: Error) => this.onerror?.(err))
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        const reason = reasonBuf.toString('utf8')
        if (this.isGameWs) {
          events.push({ kind: 'close', code, reason })
        }
        this.onclose?.({ code, reason })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }

    get bufferedAmount(): number {
      return this.ws.bufferedAmount
    }

    send(data: string | Uint8Array): void {
      this.ws.send(data)
    }

    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        if (code !== undefined) this.ws.close(code, reason)
        else this.ws.close()
      }
    }
  }

  const flow = createRealmOnlineFlow({
    baseUrl,
    itemTables: getDefault113cItemDataTables(),
    WebSocketCtor,
    requestTimeoutMs: 15_000,
    wsConnectTimeoutMs: 15_000,
    gameHandshakeTimeoutMs: 15_000,
  })
  return { flow, events, s2cPackets }
}

function assertSecurityHeaders(res: Response): void {
  expect(res.headers.get('content-security-policy')).toBe(
    ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
  )
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.get('access-control-allow-origin')).toBeNull()
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  const raw = readFileSync(auditPath, 'utf8')
  const out: AdminAuditEntry[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    out.push(JSON.parse(trimmed) as AdminAuditEntry)
  }
  return out
}

async function spendOneStrengthAndWait(
  realmServer: RealmServerHandle,
  charName: string,
  adapter: {
    send(cmd: { readonly type: 'AddStatPoint'; readonly statId: number; readonly count: number }): void
    onEvent(cb: (ev: ServerEvent) => void): () => void
  },
  expectedStatPts: number,
): Promise<void> {
  await waitUntil(
    async () => (await realmServer.storage.locks.getCharLock(charName))?.state === 'ingame',
    6_000,
    20,
    `${charName} ingame lock`,
  )
  let updated = false
  const off = adapter.onEvent((ev) => {
    if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === expectedStatPts) {
      updated = true
    }
  })
  try {
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => updated, 6_000, 20, `${charName} statpts=${expectedStatPts} S2C update`)
  } finally {
    off()
  }
}

async function httpLoginToken(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { readonly sessionToken: string }).sessionToken
}

interface SaveGateController {
  arm(targetCharName: string): {
    readonly entered: Promise<string>
    readonly release: () => void
  }
  clear(): void
}

function createGatedAndLockObservedStorage(base: FileRealmStorage): {
  readonly storage: RealmStorage
  readonly gate: SaveGateController
  readonly lockEvents: Array<{
    readonly op: string
    readonly charName: string
    readonly stateAfter: string | null
    readonly deleted?: boolean
  }>
} {
  let activeGate: {
    readonly charName: string
    readonly resolveEntered: (reason: string) => void
    readonly waitRelease: Promise<void>
    triggered: boolean
  } | null = null

  const gate: SaveGateController = {
    arm(targetCharName: string) {
      let resolveEntered!: (reason: string) => void
      const entered = new Promise<string>((res) => {
        resolveEntered = res
      })
      let releaseFn!: () => void
      const waitRelease = new Promise<void>((res) => {
        releaseFn = res
      })
      const token = {
        charName: targetCharName.toLowerCase(),
        resolveEntered,
        waitRelease,
        triggered: false,
      }
      activeGate = token
      return {
        entered,
        release: () => {
          if (activeGate === token) {
            activeGate = null
          }
          releaseFn()
        },
      }
    },
    clear() {
      activeGate = null
    },
  }

  const lockEvents: Array<{
    readonly op: string
    readonly charName: string
    readonly stateAfter: string | null
    readonly deleted?: boolean
  }> = []

  const characters: CharacterStore = {
    listByAccount: (a) => base.characters.listByAccount(a),
    listAll: () => base.characters.listAll(),
    get: (c) => base.characters.get(c),
    getMeta: (c) => base.characters.getMeta(c),
    create: (m, b, o) => base.characters.create(m, b, o),
    saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
      const g = activeGate
      if (g !== null && !g.triggered && charName.toLowerCase() === g.charName) {
        g.triggered = true
        g.resolveEntered(reason)
        await g.waitRelease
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

  const locks: RealmStorage['locks'] = {
    getCharLock: (charName) => base.locks.getCharLock(charName),
    acquireCharLock: async (charName, input) => {
      const res = await base.locks.acquireCharLock(charName, input)
      lockEvents.push({ op: 'acquire', charName: res.charName, stateAfter: res.state })
      return res
    },
    transitionCharLock: async (charName, expectedToken, nextState) => {
      const res = await base.locks.transitionCharLock(charName, expectedToken, nextState)
      lockEvents.push({ op: 'transition', charName: res.charName, stateAfter: res.state })
      return res
    },
    setPendingAdminHold: async (charName, pending, adminHoldToken) => {
      const res = await base.locks.setPendingAdminHold(charName, pending, adminHoldToken)
      lockEvents.push({
        op: pending ? 'arm_hold' : 'cancel_hold',
        charName: res.charName,
        stateAfter: res.state,
      })
      return res
    },
    releaseCharLock: async (charName, ownerToken) => {
      const deleted = await base.locks.releaseCharLock(charName, ownerToken)
      const after: CharacterLockInfo | null = await base.locks.getCharLock(charName)
      lockEvents.push({
        op: 'release',
        charName,
        stateAfter: after !== null ? after.state : null,
        deleted,
      })
      return deleted
    },
    listLocks: () => base.locks.listLocks(),
    recoverStaleLocks: (bootId) => base.locks.recoverStaleLocks(bootId),
  }

  return {
    storage: {
      accounts: base.accounts,
      characters,
      locks,
      ladder: base.ladder,
      sessions: base.sessions,
      stats: base.stats,
    },
    gate,
    lockEvents,
  }
}

describe('Issue #2202: Admin Force-Close Room & Server Drain Mode', () => {
  let mainDir = ''
  let server!: RealmServerHandle
  let admin!: AdminServerHandle
  let saveGate!: SaveGateController
  let lockEvents: Array<{
    readonly op: string
    readonly charName: string
    readonly stateAfter: string | null
    readonly deleted?: boolean
  }> = []
  const openFlows: RealmOnlineFlow[] = []
  const extraServers: RealmServerHandle[] = []
  const extraDirs: string[] = []
  let seq = 0

  function nextId(prefix: string): string {
    seq += 1
    const hi = Math.floor((seq - 1) / 26) % 26
    const lo = (seq - 1) % 26
    const suffix = `${String.fromCharCode(65 + hi)}${String.fromCharCode(97 + lo)}`
    return `${prefix}${suffix}`
  }

  function adminFetch(
    path: string,
    init?: RequestInit & { readonly actor?: string; readonly skipAuth?: boolean },
  ): Promise<Response> {
    const headers = new Headers(init?.headers)
    if (!init?.skipAuth && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${ADMIN_TOKEN}`)
    }
    if (init?.actor !== undefined) {
      headers.set('X-Admin-Actor', init.actor)
    }
    return fetch(`${admin.url}${path}`, { ...init, headers })
  }

  beforeAll(async () => {
    mainDir = makeTempRealmDir('d2realm-2202-main-')
    const baseStorage = new FileRealmStorage({
      dataDir: mainDir,
      tables: getDefault113cItemDataTables(),
    })
    await baseStorage.init('pre-boot-2202')
    const wrapped = createGatedAndLockObservedStorage(baseStorage)
    saveGate = wrapped.gate
    lockEvents = wrapped.lockEvents

    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      persistSessions: true,
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      storageOverride: wrapped.storage,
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
    })
    expect(server.admin).not.toBeNull()
    admin = server.admin!
  }, 30_000)

  afterEach(async () => {
    vi.restoreAllMocks()
    saveGate.clear()
    if (server.isDraining) {
      await server.setDrainMode({ enabled: false }).catch(() => {})
    }
    while (openFlows.length > 0) {
      await openFlows.pop()!.close().catch(() => {})
    }
    for (const room of server.listRooms()) {
      await server.scheduler.endGame(room.gameId).catch(() => {})
    }
    await waitUntil(
      async () =>
        server.listRooms().length === 0 && (await server.storage.locks.listLocks()).length === 0,
      8_000,
      25,
      'afterEach room & lock cleanup',
    ).catch(() => {})
    while (extraServers.length > 0) {
      await extraServers.pop()!.close().catch(() => {})
    }
    while (extraDirs.length > 0) {
      removeTempRealmDir(extraDirs.pop()!)
    }
  }, 20_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(mainDir)
  }, 20_000)

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. Force-Close Room — Functional & Save Integrity
  // ═══════════════════════════════════════════════════════════════════════════

  it('force-closes a multi-player normal room: sends S2C 0x26 before disconnect, flushes dirty .d2s saves, releases locks, destroys room, and fsyncs audit before HTTP 200', async () => {
    const tables = getDefault113cItemDataTables()
    const p1 = createOrderSniffingFlow(server.url)
    const p2 = createOrderSniffingFlow(server.url)
    openFlows.push(p1.flow, p2.flow)

    const u1 = nextId('fcnormA')
    const u2 = nextId('fcnormB')
    const c1 = nextId('FcNormA')
    const c2 = nextId('FcNormB')
    const rName = nextId('FcNormRoom')

    await p1.flow.createAccount(u1, 'PassClose123!')
    await p2.flow.createAccount(u2, 'PassClose123!')
    await p1.flow.login(u1, 'PassClose123!')
    await p2.flow.login(u2, 'PassClose123!')
    await p1.flow.enterRealm()
    await p2.flow.enterRealm()
    await p1.flow.createCharacter({ name: c1, classId: 4, expansion: true, ladder: true })
    await p2.flow.createCharacter({ name: c2, classId: 1, expansion: true, ladder: true })
    const s1 = await seedCharacterAttributes(server, c1, { statpts: 5, gold: 500 })
    const s2 = await seedCharacterAttributes(server, c2, { statpts: 6, gold: 600 })
    await p1.flow.selectCharacter(c1)
    await p2.flow.selectCharacter(c2)

    await p1.flow.createGame({ name: rName, difficulty: 0, maxPlayers: 8 })
    const a1 = await p1.flow.joinGame(rName)
    const a2 = await p2.flow.joinGame(rName)

    await spendOneStrengthAndWait(server, c1, a1, s1.initialStatPts - 1)
    await spendOneStrengthAndWait(server, c2, a2, s2.initialStatPts - 1)

    const room = server.listRooms().find((r) => r.name === rName)!
    expect(room.playerCount).toBe(2)

    const closeRes = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      actor: 'op-close@realm',
      body: JSON.stringify({
        reason: 'Maintenance window',
        broadcast: 'Room closing now for maintenance!',
      }),
    })
    expect(closeRes.status).toBe(200)
    assertSecurityHeaders(closeRes)
    const body = (await closeRes.json()) as Record<string, unknown>
    expect(body).toEqual({
      ok: true,
      gameId: room.gameId,
      roomName: rName,
      closed: true,
      sandbox: false,
      reason: 'Maintenance window',
      kickedPlayers: 2,
      savedPlayers: 2,
      saveFailures: 0,
      cancelledPendingJoins: 0,
      broadcastSent: true,
      broadcastRecipients: 2,
    })

    // IMMEDIATELY upon HTTP 200 resolving: both .d2s saves persisted, locks released, audit fsynced!
    expect(await server.storage.locks.getCharLock(c1)).toBeNull()
    expect(await server.storage.locks.getCharLock(c2)).toBeNull()

    const rec1 = await server.storage.characters.get(c1)
    const rec2 = await server.storage.characters.get(c2)
    const dec1 = readD2sSave113c(rec1!.d2sBytes, tables)
    const dec2 = readD2sSave113c(rec2!.d2sBytes, tables)
    expect(dec1.attributes.strength).toBe(s1.initialStrength + 1)
    expect(dec1.attributes.statpts).toBe(s1.initialStatPts - 1)
    expect(dec2.attributes.strength).toBe(s2.initialStrength + 1)
    expect(dec2.attributes.statpts).toBe(s2.initialStatPts - 1)

    const diskAudit = readDiskAuditEntries(admin.auditLog.filePath)
    const lastAudit = diskAudit[diskAudit.length - 1]!
    expect(lastAudit).toMatchObject({
      actor: 'legacy-admin',
      role: 'superadmin',
      method: 'POST',
      path: `/admin/api/rooms/${room.gameId}/close`,
      ok: true,
      statusCode: 200,
    })
    expect(lastAudit.params).toMatchObject({
      gameId: room.gameId,
      roomName: rName,
      kickedPlayers: 2,
      savedPlayers: 2,
      saveFailures: 0,
      sandbox: false,
      broadcastSent: true,
      broadcastRecipients: 2,
    })

    // Room removed from BOTH Admin API and Public Game Directory API.
    const adminRooms = (await (await adminFetch('/admin/api/rooms')).json()) as {
      readonly rooms: readonly { readonly gameId: number }[]
    }
    expect(adminRooms.rooms.some((r) => r.gameId === room.gameId)).toBe(false)
    const token1 = await httpLoginToken(server.url, u1, 'PassClose123!')
    const pubGames = (await (
      await fetch(`${server.url}/api/v1/games`, {
        headers: { Authorization: `Bearer ${token1}` },
      })
    ).json()) as { readonly games: readonly { readonly name: string }[] }
    expect(pubGames.games.some((g) => g.name === rName)).toBe(false)

    // Both clients received S2C 0x26 STRICTLY BEFORE socket close!
    await waitUntil(
      () => p1.events.some((e) => e.kind === 'close') && p2.events.some((e) => e.kind === 'close'),
      5_000,
      20,
      'both player WS close events',
    )
    for (const [label, evs] of [
      ['p1', p1.events],
      ['p2', p2.events],
    ] as const) {
      const bcIdx = evs.findIndex(
        (e) =>
          e.kind === 's2c_0x26' &&
          e.chatType === 4 &&
          e.color === 4 &&
          e.senderName === 'Server' &&
          e.message === 'Room closing now for maintenance!',
      )
      const closeIdx = evs.findIndex((e) => e.kind === 'close')
      expect(bcIdx, `${label} received S2C 0x26`).toBeGreaterThanOrEqual(0)
      expect(closeIdx, `${label} closed after S2C 0x26`).toBeGreaterThan(bcIdx)
    }

    // Post-close repeat call cleanly returns 404 GAME_NOT_FOUND and is audited.
    const repeatRes = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Repeat close' }),
    })
    expect(repeatRes.status).toBe(404)
    expect(await repeatRes.json()).toMatchObject({ ok: false, code: 'GAME_NOT_FOUND' })
    const afterRepeat = readDiskAuditEntries(admin.auditLog.filePath)
    expect(afterRepeat[afterRepeat.length - 1]).toMatchObject({
      method: 'POST',
      path: `/admin/api/rooms/${room.gameId}/close`,
      ok: false,
      statusCode: 404,
    })
  }, 30_000)

  it('supports broadcast: true (with UTF-8 code-point-safe <=255B truncation), counts only dirty savedPlayers, and allows empty {} body without broadcast', async () => {
    const pDirty = createOrderSniffingFlow(server.url)
    const pClean = createOrderSniffingFlow(server.url)
    openFlows.push(pDirty.flow, pClean.flow)

    const uDirty = nextId('fcbctA')
    const uClean = nextId('fcbctB')
    const cDirty = nextId('FcDirty')
    const cClean = nextId('FcClean')
    const rAuto = nextId('FcAutoBc')

    await pDirty.flow.createAccount(uDirty, 'PassClose123!')
    await pClean.flow.createAccount(uClean, 'PassClose123!')
    await pDirty.flow.login(uDirty, 'PassClose123!')
    await pClean.flow.login(uClean, 'PassClose123!')
    await pDirty.flow.enterRealm()
    await pClean.flow.enterRealm()
    await pDirty.flow.createCharacter({ name: cDirty, classId: 3 })
    await pClean.flow.createCharacter({ name: cClean, classId: 0 })
    const sDirty = await seedCharacterAttributes(server, cDirty, { statpts: 5 })
    await pDirty.flow.selectCharacter(cDirty)
    await pClean.flow.selectCharacter(cClean)

    // Normalize cClean's freshly created .d2s via one quick enter+leave so a subsequent
    // zero-mutation join triggers kernel saveUnchanged instead of saveDatabaseCharacter.
    const rWarm = nextId('FcWarm')
    await pClean.flow.createGame({ name: rWarm, difficulty: 0 })
    await pClean.flow.joinGame(rWarm)
    await waitUntil(async () => (await server.storage.locks.getCharLock(cClean))?.state === 'ingame')
    await pClean.flow.leaveToLobby()
    await waitUntil(async () => (await server.storage.locks.getCharLock(cClean)) === null)

    await pDirty.flow.createGame({ name: rAuto, difficulty: 0 })
    const aDirty = await pDirty.flow.joinGame(rAuto)
    await pClean.flow.joinGame(rAuto)

    // Only cDirty modifies character state; cClean stays unchanged!
    await spendOneStrengthAndWait(server, cDirty, aDirty, sDirty.initialStatPts - 1)
    await waitUntil(async () => (await server.storage.locks.getCharLock(cClean))?.state === 'ingame')

    const room = server.listRooms().find((r) => r.name === rAuto)!
    // Multi-byte UTF-8 reason (> 255 bytes when expanded) tests clean code-point truncation.
    const longCjkReason = '紧急维护清理'.repeat(35) // 210 chars -> 630 UTF-8 bytes
    const res1 = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: longCjkReason, broadcast: true }),
    })
    expect(res1.status).toBe(200)
    const body1 = (await res1.json()) as {
      readonly ok: true
      readonly kickedPlayers: number
      readonly savedPlayers: number
      readonly saveFailures: number
      readonly broadcastSent: boolean
      readonly broadcastRecipients: number
    }
    expect(body1).toMatchObject({
      ok: true,
      kickedPlayers: 2,
      savedPlayers: 1,
      saveFailures: 0,
      broadcastSent: true,
      broadcastRecipients: 2,
    })

    await waitUntil(() => pDirty.events.some((e) => e.kind === 'close'))
    const bcEvent = pDirty.events.find((e) => e.kind === 's2c_0x26')
    expect(bcEvent).toBeDefined()
    const msg = bcEvent!.message!
    expect(msg.length).toBeGreaterThan(0)
    expect(Buffer.byteLength(msg, 'utf8')).toBeLessThanOrEqual(255)
    expect(msg).not.toContain('\uFFFD')
    expect(msg).toContain('紧急维护清理')

    // Second room: empty {} body -> default reason, NO S2C 0x26 sent!
    const pNoBc = createOrderSniffingFlow(server.url)
    openFlows.push(pNoBc.flow)
    await pNoBc.flow.login(uClean, 'PassClose123!')
    await pNoBc.flow.enterRealm()
    await pNoBc.flow.selectCharacter(cClean)
    const rNoBc = nextId('FcNoBc')
    await pNoBc.flow.createGame({ name: rNoBc, difficulty: 0 })
    await pNoBc.flow.joinGame(rNoBc)
    await waitUntil(async () => (await server.storage.locks.getCharLock(cClean))?.state === 'ingame')
    const room2 = server.listRooms().find((r) => r.name === rNoBc)!

    const res2 = await adminFetch(`/admin/api/rooms/${room2.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(res2.status).toBe(200)
    expect(await res2.json()).toMatchObject({
      ok: true,
      closed: true,
      reason: 'Closed by administrator',
      kickedPlayers: 1,
      broadcastSent: false,
      broadcastRecipients: 0,
    })
    await waitUntil(() => pNoBc.events.some((e) => e.kind === 'close'))
    expect(pNoBc.events.some((e) => e.kind === 's2c_0x26')).toBe(false)
    expect(await server.storage.locks.getCharLock(cClean)).toBeNull()
  }, 30_000)

  it('force-closes a sandbox room without saving .d2s (savedPlayers: 0, bytes bit-for-bit identical) while kicking and releasing locks', async () => {
    const p = createOrderSniffingFlow(server.url)
    openFlows.push(p.flow)

    const u = nextId('fcsand')
    const c = nextId('FcSand')
    const rName = nextId('FcSandRoom')

    await p.flow.createAccount(u, 'PassSand123!')
    await p.flow.login(u, 'PassSand123!')
    await p.flow.enterRealm()
    await p.flow.createCharacter({ name: c, classId: 1, expansion: true, ladder: true })
    const seeded = await seedCharacterAttributes(server, c, { statpts: 5, gold: 333 })
    const preJoinD2s = (await server.storage.characters.get(c))!.d2sBytes.slice()
    const preLadder = await server.storage.ladder.query({
      mode: 'sc_exp',
      limit: 50,
    })

    await p.flow.selectCharacter(c)
    await p.flow.createGame({ name: rName, difficulty: 0 })
    const adapter = await p.flow.joinGame(rName)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c))?.state === 'ingame')
    const room = server.listRooms().find((r) => r.name === rName)!

    const sbRes = await adminFetch(`/admin/api/rooms/${room.gameId}/controls/sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(sbRes.status).toBe(200)

    await spendOneStrengthAndWait(server, c, adapter, seeded.initialStatPts - 1)

    const closeRes = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'End sandbox experiment', broadcast: 'Sandbox ending!' }),
    })
    expect(closeRes.status).toBe(200)
    expect(await closeRes.json()).toMatchObject({
      ok: true,
      gameId: room.gameId,
      roomName: rName,
      closed: true,
      sandbox: true,
      kickedPlayers: 1,
      savedPlayers: 0,
      saveFailures: 0,
      broadcastSent: true,
      broadcastRecipients: 1,
    })

    // Lock released, room gone, .d2s bit-for-bit identical, ladder untouched!
    expect(await server.storage.locks.getCharLock(c)).toBeNull()
    expect(server.listRooms().some((r) => r.gameId === room.gameId)).toBe(false)
    const postD2s = (await server.storage.characters.get(c))!.d2sBytes
    expect(Buffer.from(postD2s).equals(Buffer.from(preJoinD2s))).toBe(true)
    const postLadder = await server.storage.ladder.query({
      mode: 'sc_exp',
      limit: 50,
    })
    expect(postLadder).toEqual(preLadder)
  }, 30_000)

  it('force-closes a paused room, an empty room without tickets, and an empty room with an unconsumed pending join ticket', async () => {
    const u = nextId('fcedge')
    const c1 = nextId('FcPause')
    const c2 = nextId('FcPend')
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)

    await flow.createAccount(u, 'PassEdge123!')
    await flow.login(u, 'PassEdge123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: c1, classId: 2 })
    await flow.createCharacter({ name: c2, classId: 5 })
    await flow.selectCharacter(c1)

    // 1. Paused room
    const pausedRoomName = nextId('FcPaused')
    await flow.createGame({ name: pausedRoomName, difficulty: 0 })
    await flow.joinGame(pausedRoomName)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c1))?.state === 'ingame')
    const pausedRoom = server.listRooms().find((r) => r.name === pausedRoomName)!
    expect(
      (
        await adminFetch(`/admin/api/rooms/${pausedRoom.gameId}/controls/execute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true }),
        })
      ).status,
    ).toBe(200)

    const pauseClose = await adminFetch(`/admin/api/rooms/${pausedRoom.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Close paused room' }),
    })
    expect(pauseClose.status).toBe(200)
    expect(await pauseClose.json()).toMatchObject({
      ok: true,
      closed: true,
      kickedPlayers: 1,
    })
    expect(await server.storage.locks.getCharLock(c1)).toBeNull()
    expect(server.listRooms().some((r) => r.gameId === pausedRoom.gameId)).toBe(false)

    // 2. Empty room with NO players and NO pending tickets
    const token = await httpLoginToken(server.url, u, 'PassEdge123!')
    const emptyName = nextId('FcEmpty')
    const createEmpty = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: emptyName, charName: c1 }),
    })
    expect(createEmpty.status).toBe(201)
    const emptyRoom = server.listRooms().find((r) => r.name === emptyName)!
    const closeEmpty = await adminFetch(`/admin/api/rooms/${emptyRoom.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(closeEmpty.status).toBe(200)
    expect(await closeEmpty.json()).toMatchObject({
      ok: true,
      closed: true,
      kickedPlayers: 0,
      savedPlayers: 0,
      cancelledPendingJoins: 0,
    })
    expect(server.listRooms().some((r) => r.gameId === emptyRoom.gameId)).toBe(false)

    // 3. Empty room WITH an unconsumed pending join ticket -> ticket revoked & pending lock released!
    const pendName = nextId('FcWithPend')
    expect(
      (
        await fetch(`${server.url}/api/v1/games`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ name: pendName, charName: c2 }),
        })
      ).status,
    ).toBe(201)
    const joinRes = await fetch(`${server.url}/api/v1/games/${encodeURIComponent(pendName)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ charName: c2 }),
    })
    expect(joinRes.status).toBe(200)
    const ticket = (await joinRes.json()) as RealmJoinGameTicket
    expect((await server.storage.locks.getCharLock(c2))?.state).toBe('pending')

    const pendRoom = server.listRooms().find((r) => r.name === pendName)!
    const closePend = await adminFetch(`/admin/api/rooms/${pendRoom.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Purge pending room' }),
    })
    expect(closePend.status).toBe(200)
    expect(await closePend.json()).toMatchObject({
      ok: true,
      closed: true,
      kickedPlayers: 0,
      savedPlayers: 0,
      cancelledPendingJoins: 1,
    })
    expect(await server.storage.locks.getCharLock(c2)).toBeNull()
    expect(
      server.services.sessions
        .listPendingJoinTokens()
        .some((t) => t.gameSessionId === ticket.gameSessionId),
    ).toBe(false)
    expect(server.listRooms().some((r) => r.gameId === pendRoom.gameId)).toBe(false)
  }, 30_000)

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. Force-Close Room — Validation, Auth & Concurrency Races
  // ═══════════════════════════════════════════════════════════════════════════

  it('rejects invalid Force-Close params/body (400), unauthorized callers (401), and nonexistent rooms (404) without mutating room state', async () => {
    const u = nextId('fcval')
    const c = nextId('FcVal')
    const rName = nextId('FcValRoom')
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)

    await flow.createAccount(u, 'PassVal123!')
    await flow.login(u, 'PassVal123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: c, classId: 0 })
    await flow.selectCharacter(c)
    await flow.createGame({ name: rName, difficulty: 0 })
    const room = server.listRooms().find((r) => r.name === rName)!

    // Invalid :gameId path parameters -> 400
    for (const badId of ['abc', '0', '-1', '1.5', '2147483648']) {
      const r = await adminFetch(`/admin/api/rooms/${badId}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(r.status, `bad gameId=${badId}`).toBe(400)
      assertSecurityHeaders(r)
      expect(await r.json()).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    }

    // Malformed JSON -> 400
    const badJson = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    })
    expect(badJson.status).toBe(400)

    // Invalid request body fields -> 400 (room must stay untouched!)
    const badBodies: readonly { readonly label: string; readonly body: Record<string, unknown> }[] = [
      { label: 'non-string reason (number)', body: { reason: 42 } },
      { label: 'non-string reason (boolean)', body: { reason: true } },
      { label: 'non-string reason (array)', body: { reason: ['x'] } },
      { label: 'broadcast number', body: { broadcast: 123 } },
      { label: 'broadcast null', body: { broadcast: null } },
      { label: 'broadcast object', body: { broadcast: { text: 'hi' } } },
      { label: 'broadcast empty string', body: { broadcast: '' } },
      { label: 'broadcast whitespace only', body: { broadcast: '   \t ' } },
      { label: 'broadcast NUL ctrl char', body: { broadcast: 'hello\x00world' } },
      { label: 'broadcast LF ctrl char', body: { broadcast: 'line1\nline2' } },
      { label: 'broadcast DEL ctrl char', body: { broadcast: 'bad\x7fchar' } },
      { label: 'broadcast 256 ASCII bytes', body: { broadcast: 'a'.repeat(256) } },
      { label: 'broadcast 258 UTF-8 CJK bytes', body: { broadcast: '中'.repeat(86) } },
    ]
    for (const tc of badBodies) {
      const r = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tc.body),
      })
      expect(r.status, tc.label).toBe(400)
      assertSecurityHeaders(r)
      expect(await r.json()).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    }

    // Auth failures -> 401 + audited
    const noAuth = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      skipAuth: true,
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(noAuth.status).toBe(401)
    assertSecurityHeaders(noAuth)
    const queryTok = await adminFetch(
      `/admin/api/rooms/${room.gameId}/close?token=${encodeURIComponent(ADMIN_TOKEN)}`,
      {
        method: 'POST',
        skipAuth: true,
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    )
    expect(queryTok.status).toBe(401)
    const auditAfter401 = readDiskAuditEntries(admin.auditLog.filePath)
    expect(
      auditAfter401.some(
        (e) => e.path === `/admin/api/rooms/${room.gameId}/close` && e.ok === false && e.statusCode === 401,
      ),
    ).toBe(true)

    // Nonexistent room -> 404 GAME_NOT_FOUND
    const missing = await adminFetch('/admin/api/rooms/99999/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toMatchObject({ ok: false, code: 'GAME_NOT_FOUND' })

    // Room is still alive after all rejected requests, and exact 255-byte CJK broadcast succeeds!
    expect(server.listRooms().some((r) => r.gameId === room.gameId)).toBe(true)
    const exact255 = '中'.repeat(85) // 85 * 3 = 255 UTF-8 bytes
    expect(Buffer.byteLength(exact255, 'utf8')).toBe(255)
    const ok255 = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broadcast: exact255 }),
    })
    expect(ok255.status).toBe(200)
    expect(await ok255.json()).toMatchObject({ ok: true, closed: true, broadcastSent: true })
  }, 25_000)

  it('handles concurrent double force-close (409 ROOM_CLOSING, single broadcast), concurrent join rejection (404), and concurrent sandbox/control rejection (409 ROOM_CLOSING) without dropping saves', async () => {
    const tables = getDefault113cItemDataTables()
    const p1 = createOrderSniffingFlow(server.url)
    openFlows.push(p1.flow)

    const u1 = nextId('fcraceA')
    const u2 = nextId('fcraceB')
    const c1 = nextId('FcRaceA')
    const c2 = nextId('FcRaceB')
    const rName = nextId('FcRaceRoom')

    await p1.flow.createAccount(u1, 'PassRace123!')
    await p1.flow.login(u1, 'PassRace123!')
    await p1.flow.enterRealm()
    await p1.flow.createCharacter({ name: c1, classId: 4 })
    const s1 = await seedCharacterAttributes(server, c1, { statpts: 5 })
    await p1.flow.selectCharacter(c1)

    const p2Flow = createTestRealmFlow(server.url)
    openFlows.push(p2Flow)
    await p2Flow.createAccount(u2, 'PassRace123!')
    await p2Flow.login(u2, 'PassRace123!')
    await p2Flow.enterRealm()
    await p2Flow.createCharacter({ name: c2, classId: 1 })
    const u2Token = await httpLoginToken(server.url, u2, 'PassRace123!')

    await p1.flow.createGame({ name: rName, difficulty: 0 })
    const a1 = await p1.flow.joinGame(rName)
    await spendOneStrengthAndWait(server, c1, a1, s1.initialStatPts - 1)
    const room = server.listRooms().find((r) => r.name === rName)!

    // Arm deterministic save barrier so first force-close stays mid-flight in closingGameIds!
    const armed = saveGate.arm(c1)
    const close1Promise = adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      actor: 'op-1',
      body: JSON.stringify({ reason: 'Primary close', broadcast: 'OnlyOnceBroadcast' }),
    })

    const observedReason = await armed.entered
    expect(observedReason).toBe('admin_close')

    // 1. Second concurrent force-close -> 409 ROOM_CLOSING (no duplicate broadcast!)
    const close2Res = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      actor: 'op-2',
      body: JSON.stringify({ reason: 'Duplicate close', broadcast: 'ShouldNeverSend' }),
    })
    expect(close2Res.status).toBe(409)
    expect(await close2Res.json()).toMatchObject({ ok: false, code: 'ROOM_CLOSING' })

    // 2. Concurrent POST /api/v1/games/:name/join while closing -> 404 GAME_NOT_FOUND, zero lock!
    const lateJoinRes = await fetch(
      `${server.url}/api/v1/games/${encodeURIComponent(rName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
        body: JSON.stringify({ charName: c2 }),
      },
    )
    expect(lateJoinRes.status).toBe(404)
    expect(await lateJoinRes.json()).toMatchObject({ ok: false, code: 'GAME_NOT_FOUND' })
    expect(await server.storage.locks.getCharLock(c2)).toBeNull()

    // 3. Concurrent sandbox enable & executeRoomControl -> 409 ROOM_CLOSING (never drops save!)
    const racingSandbox = await adminFetch(`/admin/api/rooms/${room.gameId}/controls/sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(racingSandbox.status).toBe(409)
    expect(await racingSandbox.json()).toMatchObject({ ok: false, code: 'ROOM_CLOSING' })

    const racingPause = await adminFetch(`/admin/api/rooms/${room.gameId}/controls/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true }),
    })
    expect(racingPause.status).toBe(409)
    expect(await racingPause.json()).toMatchObject({ ok: false, code: 'ROOM_CLOSING' })

    // Release save barrier -> primary close succeeds with save intact!
    armed.release()
    const close1Res = await close1Promise
    expect(close1Res.status).toBe(200)
    expect(await close1Res.json()).toMatchObject({
      ok: true,
      closed: true,
      sandbox: false,
      kickedPlayers: 1,
      savedPlayers: 1,
      saveFailures: 0,
    })

    // Broadcast arrived strictly ONCE and never contained 'ShouldNeverSend'!
    await waitUntil(() => p1.events.some((e) => e.kind === 'close'))
    const broadcasts = p1.events.filter((e) => e.kind === 's2c_0x26')
    expect(broadcasts.filter((e) => e.message === 'OnlyOnceBroadcast')).toHaveLength(1)
    expect(broadcasts.some((e) => e.message === 'ShouldNeverSend')).toBe(false)

    // Normal save was NOT dropped by racing sandbox attempt, and zero locks remain!
    const saved = readD2sSave113c((await server.storage.characters.get(c1))!.d2sBytes, tables)
    expect(saved.attributes.strength).toBe(s1.initialStrength + 1)
    expect(saved.attributes.statpts).toBe(s1.initialStatPts - 1)
    expect(await server.storage.locks.getCharLock(c1)).toBeNull()
    expect(await server.storage.locks.getCharLock(c2)).toBeNull()
  }, 30_000)

  it('handles mid-attachGameClient and post-acceptGameWsHello races cleanly without double-counting, leaking locks, or clobbering clientByChar', async () => {
    const u1 = nextId('fcattA')
    const u2 = nextId('fcattB')
    const c1 = nextId('FcAttA')
    const c2 = nextId('FcAttB')
    const rName = nextId('FcAttRoom')

    const f1 = createTestRealmFlow(server.url)
    const f2 = createTestRealmFlow(server.url)
    openFlows.push(f1, f2)

    await f1.createAccount(u1, 'PassAtt123!')
    await f2.createAccount(u2, 'PassAtt123!')
    await f1.login(u1, 'PassAtt123!')
    await f2.login(u2, 'PassAtt123!')
    await f1.enterRealm()
    await f2.enterRealm()
    await f1.createCharacter({ name: c1, classId: 4 })
    await f2.createCharacter({ name: c2, classId: 3 })
    await f1.selectCharacter(c1)
    await f2.selectCharacter(c2)

    await f1.createGame({ name: rName, difficulty: 0 })
    await f1.joinGame(rName)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c1))?.state === 'ingame')
    const room = server.listRooms().find((r) => r.name === rName)!

    // Mint a join ticket for c2 and pause scheduler.attachClient while c2 is mid-attach!
    const u2Token = await httpLoginToken(server.url, u2, 'PassAtt123!')
    const ticketRes = await fetch(`${server.url}/api/v1/games/${encodeURIComponent(rName)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({ charName: c2 }),
    })
    expect(ticketRes.status).toBe(200)
    const ticket = (await ticketRes.json()) as RealmJoinGameTicket

    const origAttach = server.scheduler.attachClient.bind(server.scheduler)
    let markEnteredAttach!: () => void
    const enteredAttach = new Promise<void>((res) => {
      markEnteredAttach = res
    })
    let releaseAttach!: () => void
    const attachGate = new Promise<void>((res) => {
      releaseAttach = res
    })
    vi.spyOn(server.scheduler, 'attachClient').mockImplementationOnce(async (gid, client) => {
      markEnteredAttach()
      await attachGate
      await origAttach(gid, client)
    })

    const sid = uuidStringToBytes(ticket.gameSessionId)
    const probe = await openRawWsProbe(`${server.wsBaseUrl}/ws/game`)
    probe.ws.send(
      encodeRealmGameHelloC2s(sid, {
        sessionToken: u2Token,
        gameSessionId: ticket.gameSessionId,
        gameId: ticket.gameId,
        gameToken: ticket.gameToken,
        charName: c2,
        version: 0x0d,
      }),
    )
    await probe.waitForMessage(0)
    await enteredAttach

    // Trigger force-close WHILE c2 is suspended inside attachGameClient!
    const closePromise = adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Mid-attach close' }),
    })
    // Allow forceCloseRoom to latch closingGameIds and mark cancelledBeforeAttach, then release gate.
    await new Promise<void>((res) => setTimeout(res, 40))
    releaseAttach()

    const closeRes = await closePromise
    expect(closeRes.status).toBe(200)
    const closeBody = (await closeRes.json()) as {
      readonly ok: true
      readonly kickedPlayers: number
      readonly cancelledPendingJoins: number
    }
    // c1 was attached (kickedPlayers: 1); c2 was mid-attach (counted in cancelledPendingJoins, NOT double-counted)!
    expect(closeBody.kickedPlayers).toBe(1)
    expect(closeBody.cancelledPendingJoins).toBe(1)

    await probe.closed
    expect(await server.storage.locks.getCharLock(c1)).toBeNull()
    expect(await server.storage.locks.getCharLock(c2)).toBeNull()
    expect(server.listRooms().some((r) => r.gameId === room.gameId)).toBe(false)

    // Verify c2 can immediately create & join a brand-new room (proves lock & clientByChar are clean).
    const rFresh = nextId('FcAfterAtt')
    await f2.createGame({ name: rFresh, difficulty: 0 })
    await f2.joinGame(rFresh)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c2))?.state === 'ingame')
    const freshRoom = server.listRooms().find((r) => r.name === rFresh)!

    // Part B: post-acceptGameWsHello cancelled before attachGameClient must reject cleanly without clobbering!
    const rPartB = nextId('FcPostAcc')
    await f1.createGame({ name: rPartB, difficulty: 0 })
    const u1Token = await httpLoginToken(server.url, u1, 'PassAtt123!')
    const t2Res = await fetch(`${server.url}/api/v1/games/${encodeURIComponent(rPartB)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u1Token}` },
      body: JSON.stringify({ charName: c1 }),
    })
    expect(t2Res.status).toBe(200)
    const t2 = (await t2Res.json()) as RealmJoinGameTicket
    const accepted = await server.gameManager.acceptGameWsHello(
      {
        sessionToken: u1Token,
        gameSessionId: t2.gameSessionId,
        gameId: t2.gameId,
        gameToken: t2.gameToken,
        charName: c1,
        version: 0x0d,
      },
      '127.0.0.1',
    )
    const partBClose = await adminFetch(`/admin/api/rooms/${t2.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Close after accept before attach' }),
    })
    expect(partBClose.status).toBe(200)
    expect(await partBClose.json()).toMatchObject({
      ok: true,
      kickedPlayers: 0,
      cancelledPendingJoins: 1,
    })

    // Calling attachGameClient on the cancelled AcceptedGameWsHello MUST reject cleanly!
    await expect(
      server.gameManager.attachGameClient(accepted, {
        sendS2c: () => {},
        close: () => {},
      }),
    ).rejects.toThrow()
    expect(await server.storage.locks.getCharLock(c1)).toBeNull()
    // Ensure c2's unrelated active room was completely unaffected!
    expect(server.listRooms().some((r) => r.gameId === freshRoom.gameId)).toBe(true)
    expect((await server.storage.locks.getCharLock(c2))?.state).toBe('ingame')
  }, 30_000)

  it('handles concurrent kickFirst save import racing with force-close (zero unlock gap, valid final save) and preserves lock on live worker endGame failure', async () => {
    const tables = getDefault113cItemDataTables()
    const u = nextId('fckickimp')
    const c = nextId('FcKickImp')
    const rName = nextId('FcKickImpRoom')
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)

    await flow.createAccount(u, 'PassImp123!')
    await flow.login(u, 'PassImp123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: c, classId: 3 })
    await seedCharacterAttributes(server, c, { gold: 100, statpts: 4 })
    const baseBytes = (await server.storage.characters.get(c))!.d2sBytes
    const decoded = readD2sSave113c(baseBytes, tables)
    const importBytes = writeD2sSave113c(
      {
        ...decoded,
        attributes: { ...decoded.attributes, gold: 999, statpts: 7, statPts: 7 },
      },
      tables,
    )
    const importB64 = Buffer.from(importBytes).toString('base64')

    await flow.selectCharacter(c)
    await flow.createGame({ name: rName, difficulty: 0 })
    await flow.joinGame(rName)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c))?.state === 'ingame')
    const room = server.listRooms().find((r) => r.name === rName)!

    // Part A: Live worker endGame failure must return 500 and NOT prematurely release the lock!
    vi.spyOn(server.scheduler, 'endGame').mockRejectedValueOnce(new Error('Simulated worker RPC timeout'))
    const failedClose = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Should fail safely' }),
    })
    expect(failedClose.status).toBe(500)
    expect(await failedClose.json()).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' })
    expect((await server.storage.locks.getCharLock(c))?.state).toBe('ingame')
    expect(server.listRooms().some((r) => r.gameId === room.gameId)).toBe(true)

    // Part B: Race force-close with kickFirst save import simultaneously -> both settle cleanly!
    lockEvents.length = 0
    const [fcRes, impRes] = await Promise.all([
      adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Race with import' }),
      }),
      adminFetch(`/admin/api/saves/${encodeURIComponent(c)}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ d2sBase64: importB64, kickFirst: true, reason: 'Concurrent restore' }),
      }),
    ])
    expect(fcRes.status).toBe(200)
    expect(impRes.status).toBe(200)

    // If kickFirst armed pendingAdminHold while force-close was active, assert ZERO unlock gap before final release!
    const charEvents = lockEvents.filter((e) => e.charName === c)
    const armIdx = charEvents.findIndex((e) => e.op === 'arm_hold')
    if (armIdx >= 0) {
      const finalReleaseIdx = charEvents.findIndex(
        (e, idx) => idx > armIdx && e.op === 'release' && e.deleted === true && e.stateAfter === null,
      )
      expect(finalReleaseIdx).toBeGreaterThan(armIdx)
      for (let i = armIdx; i < finalReleaseIdx; i++) {
        expect(charEvents[i]!.stateAfter).not.toBeNull()
      }
    }

    // Final lock must be null, room closed, and on-disk save valid with imported gold=999!
    expect(await server.storage.locks.getCharLock(c)).toBeNull()
    expect(server.listRooms().some((r) => r.gameId === room.gameId)).toBe(false)
    const finalRec = await server.storage.characters.get(c)
    expect(finalRec).not.toBeNull()
    expect(verifyD2sChecksum(finalRec!.d2sBytes)).toBe(true)
    expect(readD2sSave113c(finalRec!.d2sBytes, tables).attributes.gold).toBe(999)
  }, 30_000)

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. Server Drain Mode (`POST /admin/api/drain`) — Functional & Countdown
  // ═══════════════════════════════════════════════════════════════════════════

  it('enables & cancels drain mode: updates /admin/api/status, keeps /api/v1/health unchanged, blocks POST /api/v1/games with 503 SERVER_DRAINING, allows existing rooms & joins, broadcasts globally, and audits before response', async () => {
    const p1 = createOrderSniffingFlow(server.url)
    const p2 = createOrderSniffingFlow(server.url)
    openFlows.push(p1.flow, p2.flow)

    const u1 = nextId('dracctA')
    const u2 = nextId('dracctB')
    const c1 = nextId('DrHeroA')
    const c2 = nextId('DrHeroB')
    const rExist = nextId('DrExistRoom')

    await p1.flow.createAccount(u1, 'PassDrain123!')
    await p2.flow.createAccount(u2, 'PassDrain123!')
    await p1.flow.login(u1, 'PassDrain123!')
    await p2.flow.login(u2, 'PassDrain123!')
    await p1.flow.enterRealm()
    await p2.flow.enterRealm()
    await p1.flow.createCharacter({ name: c1, classId: 4 })
    await p2.flow.createCharacter({ name: c2, classId: 1 })
    const s1 = await seedCharacterAttributes(server, c1, { statpts: 5 })
    await p1.flow.selectCharacter(c1)
    await p2.flow.selectCharacter(c2)

    const chatEvents2: ChatEvent[] = []
    p2.flow.onChatEvent((e) => chatEvents2.push(e))
    await p2.flow.enterChat()

    await p1.flow.createGame({ name: rExist, difficulty: 0, maxPlayers: 8 })
    const a1 = await p1.flow.joinGame(rExist)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c1))?.state === 'ingame')

    // Enable drain mode with global broadcast!
    const enableRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      actor: 'sre-drain@realm',
      body: JSON.stringify({
        enabled: true,
        reason: 'Rolling maintenance upgrade',
        broadcast: true,
      }),
    })
    expect(enableRes.status).toBe(200)
    assertSecurityHeaders(enableRes)
    const enableBody = (await enableRes.json()) as {
      readonly ok: true
      readonly draining: boolean
      readonly changed: boolean
      readonly drain: {
        readonly enabled: boolean
        readonly reason: string | null
        readonly startedAt: number | null
        readonly deadlineMs: number | null
        readonly remainingMs: number | null
        readonly expiredAt: number | null
        readonly autoClosing: boolean
        readonly autoClosedRooms: number
      }
      readonly activeGames: number
      readonly onlinePlayers: number
      readonly broadcast: {
        readonly sent: boolean
        readonly inGameRecipients: number
        readonly chatRecipients: number
      }
    }
    expect(enableBody).toMatchObject({
      ok: true,
      draining: true,
      changed: true,
      drain: {
        enabled: true,
        reason: 'Rolling maintenance upgrade',
        deadlineMs: null,
        remainingMs: null,
        expiredAt: null,
        autoClosing: false,
        autoClosedRooms: 0,
      },
      activeGames: 1,
      onlinePlayers: 1,
      broadcast: {
        sent: true,
        inGameRecipients: 1,
      },
    })
    expect(enableBody.drain.startedAt).toEqual(expect.any(Number))
    expect(enableBody.broadcast.chatRecipients).toBeGreaterThanOrEqual(1)

    // Audit entry already fsynced on disk before HTTP 200 resolved!
    // Unforgeable actor ignores client-supplied X-Admin-Actor header.
    const diskAudit = readDiskAuditEntries(admin.auditLog.filePath)
    expect(diskAudit[diskAudit.length - 1]).toMatchObject({
      actor: 'legacy-admin',
      role: 'superadmin',
      method: 'POST',
      path: '/admin/api/drain',
      ok: true,
      statusCode: 200,
    })

    // Global broadcast delivered to BOTH in-game S2C 0x26 AND /ws/chat!
    await waitUntil(() =>
      p1.events.some(
        (e) => e.kind === 's2c_0x26' && (e.message ?? '').includes('Rolling maintenance upgrade'),
      ),
    )
    await waitUntil(() =>
      chatEvents2.some(
        (e) => e.kind === 'broadcast' && e.text.includes('Rolling maintenance upgrade'),
      ),
    )

    // GET /admin/api/status exposes full drain state; GET /api/v1/health stays STRICTLY unchanged!
    const adminStatusRes = await adminFetch('/admin/api/status')
    expect(adminStatusRes.status).toBe(200)
    const adminStatus = (await adminStatusRes.json()) as {
      readonly ok: true
      readonly status: {
        readonly status: string
        readonly draining: boolean
        readonly drain: Record<string, unknown>
      }
    }
    expect(adminStatus.status.status).toBe('draining')
    expect(adminStatus.status.draining).toBe(true)
    expect(adminStatus.status.drain).toMatchObject({
      enabled: true,
      reason: 'Rolling maintenance upgrade',
      deadlineMs: null,
      remainingMs: null,
      expiredAt: null,
      autoClosing: false,
      autoClosedRooms: 0,
    })

    const healthRes = await fetch(`${server.url}/api/v1/health`)
    expect(healthRes.status).toBe(200)
    expect(await healthRes.json()).toEqual({ ok: true, status: 'ok', version: '1.13c' })

    // POST /api/v1/games MUST be rejected with 503 SERVER_DRAINING while draining!
    const u2Token = await httpLoginToken(server.url, u2, 'PassDrain123!')
    const blockedCreate = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({ name: nextId('BlockedNew'), charName: c2 }),
    })
    expect(blockedCreate.status).toBe(503)
    expect(await blockedCreate.json()).toMatchObject({ ok: false, code: 'SERVER_DRAINING' })

    // Existing room continues ticking AND still accepts joins from players!
    await spendOneStrengthAndWait(server, c1, a1, s1.initialStatPts - 1)
    await p2.flow.joinGame(rExist)
    await waitUntil(async () => (await server.storage.locks.getCharLock(c2))?.state === 'ingame')
    expect(server.listRooms().find((r) => r.name === rExist)?.playerCount).toBe(2)

    // Cancel drain -> restores POST /api/v1/games immediately, /admin/api/status reverts to 'ok'!
    const cancelRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false, broadcast: true }),
    })
    expect(cancelRes.status).toBe(200)
    expect(await cancelRes.json()).toMatchObject({
      ok: true,
      draining: false,
      changed: true,
      drain: {
        enabled: false,
        reason: null,
        startedAt: null,
        deadlineMs: null,
        remainingMs: null,
        expiredAt: null,
        autoClosing: false,
        autoClosedRooms: 0,
      },
      broadcast: { sent: true },
    })

    const statusAfterCancel = (await (await adminFetch('/admin/api/status')).json()) as {
      readonly status: { readonly status: string; readonly draining: boolean }
    }
    expect(statusAfterCancel.status.status).toBe('ok')
    expect(statusAfterCancel.status.draining).toBe(false)
    expect(await (await fetch(`${server.url}/api/v1/health`)).json()).toEqual({
      ok: true,
      status: 'ok',
      version: '1.13c',
    })

    // Idempotent second disable -> 200 { draining: false, changed: false }, still audited!
    const repeatCancel = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect(repeatCancel.status).toBe(200)
    expect(await repeatCancel.json()).toMatchObject({ ok: true, draining: false, changed: false })

    // New game creation works again immediately!
    const postCancelRoom = nextId('PostCancelRm')
    const okCreate = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({ name: postCancelRoom, charName: c2 }),
    })
    expect(okCreate.status).toBe(201)
  }, 30_000)

  it('auto-closes normal & sandbox rooms on countdown expiry (timeoutSec & deadlineMs), ignores naturally-closed GAME_NOT_FOUND, preserves draining=true, and appends system audit entry', async () => {
    const tables = getDefault113cItemDataTables()
    const pNorm = createOrderSniffingFlow(server.url)
    const pSand = createOrderSniffingFlow(server.url)
    openFlows.push(pNorm.flow, pSand.flow)

    const uNorm = nextId('drexpA')
    const uSand = nextId('drexpB')
    const cNorm = nextId('DrExpA')
    const cSand = nextId('DrExpB')
    const rNorm = nextId('DrExpNorm')
    const rSand = nextId('DrExpSand')

    await pNorm.flow.createAccount(uNorm, 'PassExp123!')
    await pSand.flow.createAccount(uSand, 'PassExp123!')
    await pNorm.flow.login(uNorm, 'PassExp123!')
    await pSand.flow.login(uSand, 'PassExp123!')
    await pNorm.flow.enterRealm()
    await pSand.flow.enterRealm()
    await pNorm.flow.createCharacter({ name: cNorm, classId: 4 })
    await pSand.flow.createCharacter({ name: cSand, classId: 1 })
    const sNorm = await seedCharacterAttributes(server, cNorm, { statpts: 5 })
    const sSand = await seedCharacterAttributes(server, cSand, { statpts: 5 })
    const preSandD2s = (await server.storage.characters.get(cSand))!.d2sBytes.slice()

    await pNorm.flow.selectCharacter(cNorm)
    await pSand.flow.selectCharacter(cSand)

    await pNorm.flow.createGame({ name: rNorm, difficulty: 0 })
    const aNorm = await pNorm.flow.joinGame(rNorm)
    await spendOneStrengthAndWait(server, cNorm, aNorm, sNorm.initialStatPts - 1)

    await pSand.flow.createGame({ name: rSand, difficulty: 0 })
    const aSand = await pSand.flow.joinGame(rSand)
    await waitUntil(async () => (await server.storage.locks.getCharLock(cSand))?.state === 'ingame')
    const sandRoom = server.listRooms().find((r) => r.name === rSand)!
    expect(
      (
        await adminFetch(`/admin/api/rooms/${sandRoom.gameId}/controls/sandbox`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        })
      ).status,
    ).toBe(200)
    await spendOneStrengthAndWait(server, cSand, aSand, sSand.initialStatPts - 1)

    // Enable drain with timeoutSec: 0.25!
    const armRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Short countdown', timeoutSec: 0.25 }),
    })
    expect(armRes.status).toBe(200)
    const armBody = (await armRes.json()) as {
      readonly drain: { readonly deadlineMs: number | null; readonly remainingMs: number | null }
    }
    expect(armBody.drain.deadlineMs).not.toBeNull()
    expect(armBody.drain.remainingMs).toBeGreaterThan(0)

    // Wait for expiry auto-close to complete!
    await waitUntil(
      () => {
        const st = server.getStatus()
        return st.drain.expiredAt !== null && !st.drain.autoClosing && st.activeGames === 0
      },
      8_000,
      25,
      'drain countdown expiry auto-close',
    )

    // Normal player's .d2s saved; sandbox player's .d2s bit-for-bit untouched; zero locks!
    const decNorm = readD2sSave113c((await server.storage.characters.get(cNorm))!.d2sBytes, tables)
    expect(decNorm.attributes.strength).toBe(sNorm.initialStrength + 1)
    expect(decNorm.attributes.statpts).toBe(sNorm.initialStatPts - 1)
    expect(Buffer.from((await server.storage.characters.get(cSand))!.d2sBytes).equals(Buffer.from(preSandD2s))).toBe(true)
    expect(await server.storage.locks.listLocks()).toEqual([])

    // Drain REMAINS enabled after expiry so new rooms cannot sneak in before restart!
    const stRes = (await (await adminFetch('/admin/api/status')).json()) as {
      readonly status: {
        readonly status: string
        readonly draining: boolean
        readonly drain: {
          readonly enabled: boolean
          readonly expiredAt: number | null
          readonly autoClosing: boolean
          readonly autoClosedRooms: number
        }
      }
    }
    expect(stRes.status.status).toBe('draining')
    expect(stRes.status.draining).toBe(true)
    expect(stRes.status.drain.enabled).toBe(true)
    expect(stRes.status.drain.expiredAt).not.toBeNull()
    expect(stRes.status.drain.autoClosing).toBe(false)
    expect(stRes.status.drain.autoClosedRooms).toBe(2)

    // System audit entry recorded on disk.
    await waitUntil(() =>
      readDiskAuditEntries(admin.auditLog.filePath).some(
        (e) =>
          e.actor === 'system' &&
          e.path === '/admin/api/drain' &&
          e.params.event === 'drain_deadline_expired' &&
          e.ok === true &&
          e.params.failedRooms === 0,
      ),
    )

    // POST /api/v1/games STILL rejected with 503 SERVER_DRAINING after expiry!
    const uNormTok = await httpLoginToken(server.url, uNorm, 'PassExp123!')
    const blockedAfterExp = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uNormTok}` },
      body: JSON.stringify({ name: nextId('BlkAfterExp'), charName: cNorm }),
    })
    expect(blockedAfterExp.status).toBe(503)
    expect(await blockedAfterExp.json()).toMatchObject({ ok: false, code: 'SERVER_DRAINING' })

    // Part B: Verify explicit `deadlineMs` AND natural-close GAME_NOT_FOUND tolerance during expiry!
    await server.setDrainMode({ enabled: false })
    const rNatural = nextId('DrNatural')
    const rTarget = nextId('DrDeadlineRm')
    expect(
      (
        await fetch(`${server.url}/api/v1/games`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uNormTok}` },
          body: JSON.stringify({ name: rNatural, charName: cNorm }),
        })
      ).status,
    ).toBe(201)
    expect(
      (
        await fetch(`${server.url}/api/v1/games`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uNormTok}` },
          body: JSON.stringify({ name: rTarget, charName: cNorm }),
        })
      ).status,
    ).toBe(201)
    const naturalRoom = server.listRooms().find((r) => r.name === rNatural)!

    // Spy on forceCloseRoom so when forceCloseAllRooms snapshots both rooms and starts closing,
    // rNatural ends naturally right before its forceCloseRoom runs -> GAME_NOT_FOUND must be ignored!
    const origForceClose = server.gameManager.forceCloseRoom.bind(server.gameManager)
    vi.spyOn(server.gameManager, 'forceCloseRoom').mockImplementation(async (gid, opts) => {
      if (gid === naturalRoom.gameId) {
        await server.scheduler.endGame(naturalRoom.gameId)
      }
      return await origForceClose(gid, opts)
    })

    const deadlineMs = Date.now() + 250
    const dlRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Epoch deadline', deadlineMs }),
    })
    expect(dlRes.status).toBe(200)
    await waitUntil(
      () => {
        const st = server.getStatus()
        return st.drain.expiredAt !== null && !st.drain.autoClosing && st.activeGames === 0
      },
      8_000,
      25,
      'deadlineMs auto-close with natural GAME_NOT_FOUND',
    )
    const auditEntries = readDiskAuditEntries(admin.auditLog.filePath)
    const lastSys = [...auditEntries]
      .reverse()
      .find((e) => e.actor === 'system' && e.params.event === 'drain_deadline_expired')
    expect(lastSys).toBeDefined()
    expect(lastSys!.ok).toBe(true)
    expect(lastSys!.params.closedRooms).toBe(1)
    expect(lastSys!.params.failedRooms).toBe(0)
  }, 30_000)

  it('reconfigures drain cleanly (true -> true), cancels before expiry, survives cancel/reconfigure mid-auto-close, and rolls back concurrent POST /api/v1/games TOCTOU races', async () => {
    const u = nextId('drreconf')
    const c = nextId('DrReconf')
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)

    await flow.createAccount(u, 'PassReconf123!')
    await flow.login(u, 'PassReconf123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: c, classId: 4 })
    const s = await seedCharacterAttributes(server, c, { statpts: 5 })
    await flow.selectCharacter(c)
    const token = await httpLoginToken(server.url, u, 'PassReconf123!')

    const rName = nextId('DrReconfRoom')
    await flow.createGame({ name: rName, difficulty: 0 })
    const adapter = await flow.joinGame(rName)
    await spendOneStrengthAndWait(server, c, adapter, s.initialStatPts - 1)

    // 1. Arm short 200ms drain, then reconfigure (true -> true) to 10s -> old timer cancelled!
    const arm1 = (await (
      await adminFetch('/admin/api/drain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, reason: 'Initial', timeoutSec: 0.2 }),
      })
    ).json()) as { readonly drain: { readonly startedAt: number } }
    const origStartedAt = arm1.drain.startedAt

    await new Promise<void>((res) => setTimeout(res, 50))
    const fixedDeadline = Date.now() + 10_000
    const reconfRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Extended', deadlineMs: fixedDeadline }),
    })
    expect(reconfRes.status).toBe(200)
    const reconfBody = (await reconfRes.json()) as {
      readonly changed: boolean
      readonly drain: { readonly startedAt: number; readonly reason: string; readonly deadlineMs: number }
    }
    expect(reconfBody.changed).toBe(true)
    expect(reconfBody.drain.startedAt).toBe(origStartedAt)
    expect(reconfBody.drain.reason).toBe('Extended')
    expect(reconfBody.drain.deadlineMs).toBe(fixedDeadline)

    // Identical true -> true reconfigure -> changed: false!
    const sameRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Extended', deadlineMs: fixedDeadline }),
    })
    expect(sameRes.status).toBe(200)
    expect(((await sameRes.json()) as { readonly changed: boolean }).changed).toBe(false)

    // Wait past the original 200ms deadline -> room MUST still be alive!
    await new Promise<void>((res) => setTimeout(res, 260))
    expect(server.listRooms().some((r) => r.name === rName)).toBe(true)

    // Reconfigure true -> true with NO timeout clears countdown to indefinite drain!
    const indefRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Indefinite' }),
    })
    expect(indefRes.status).toBe(200)
    expect(await indefRes.json()).toMatchObject({
      ok: true,
      draining: true,
      changed: true,
      drain: { deadlineMs: null, remainingMs: null },
    })

    // 2. Arm 200ms countdown then cancel BEFORE expiry -> room stays alive past deadline!
    expect(
      (
        await adminFetch('/admin/api/drain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, timeoutSec: 0.2 }),
        })
      ).status,
    ).toBe(200)
    await new Promise<void>((res) => setTimeout(res, 50))
    expect(
      (
        await adminFetch('/admin/api/drain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
    ).toBe(200)
    await new Promise<void>((res) => setTimeout(res, 260))
    expect(server.listRooms().some((r) => r.name === rName)).toBe(true)

    // 3. Cancel/reconfigure WHILE drain expiry forceCloseAllRooms is mid-flight (gated saveD2s)!
    const armed = saveGate.arm(c)
    expect(
      (
        await adminFetch('/admin/api/drain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, reason: 'Mid-flight race', timeoutSec: 0.1 }),
        })
      ).status,
    ).toBe(200)
    const reasonSeen = await armed.entered
    expect(reasonSeen).toBe('drain_close')
    expect(server.getStatus().drain.autoClosing).toBe(true)

    // Reconfigure into a brand-new drain generation while previous auto-close is suspended!
    const freshReconf = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Superseded gen', timeoutSec: 60 }),
    })
    expect(freshReconf.status).toBe(200)
    expect(await freshReconf.json()).toMatchObject({
      ok: true,
      draining: true,
      drain: { reason: 'Superseded gen', autoClosing: false, expiredAt: null },
    })
    armed.release()
    await waitUntil(() => server.listRooms().length === 0, 5_000, 20)
    // Old generation finishing MUST NOT corrupt new generation's state!
    const afterRaceSt = server.getStatus()
    expect(afterRaceSt.drain.reason).toBe('Superseded gen')
    expect(afterRaceSt.drain.autoClosing).toBe(false)
    expect(afterRaceSt.drain.expiredAt).toBeNull()
    expect(afterRaceSt.drain.autoClosedRooms).toBe(0)

    // 4. Concurrent POST /api/v1/games racing with POST /admin/api/drain { enabled: true } (TOCTOU rollback)!
    await server.setDrainMode({ enabled: false })
    const origCreateGame = server.scheduler.createGame.bind(server.scheduler)
    let enteredCreate!: () => void
    const onEnteredCreate = new Promise<void>((res) => {
      enteredCreate = res
    })
    let releaseCreate!: () => void
    const createGate = new Promise<void>((res) => {
      releaseCreate = res
    })
    vi.spyOn(server.scheduler, 'createGame').mockImplementationOnce(async (spec) => {
      enteredCreate()
      await createGate
      return await origCreateGame(spec)
    })

    const raceRoomName = nextId('DrToctouRoom')
    const createPromise = fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: raceRoomName, charName: c }),
    })
    await onEnteredCreate
    // Enable drain while createGame is in flight!
    expect(
      (
        await adminFetch('/admin/api/drain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, reason: 'TOCTOU drain' }),
        })
      ).status,
    ).toBe(200)
    releaseCreate()

    const racedCreateRes = await createPromise
    expect(racedCreateRes.status).toBe(503)
    expect(await racedCreateRes.json()).toMatchObject({ ok: false, code: 'SERVER_DRAINING' })
    expect(server.listRooms().some((r) => r.name === raceRoomName)).toBe(false)
    expect(server.services.games.getGame(raceRoomName)).toBeNull()
  }, 30_000)

  it('validates POST /admin/api/drain inputs (400 before state mutation), enforces 401 auth, and clamps sub-millisecond timeoutSec >= 1ms', async () => {
    // Unauthorized -> 401
    const noAuth = await adminFetch('/admin/api/drain', {
      method: 'POST',
      skipAuth: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(noAuth.status).toBe(401)
    assertSecurityHeaders(noAuth)

    const now = Date.now()
    const invalidCases: readonly { readonly label: string; readonly body: Record<string, unknown> }[] = [
      { label: 'missing enabled', body: {} },
      { label: 'string enabled', body: { enabled: 'true' } },
      { label: 'number enabled', body: { enabled: 1 } },
      { label: 'null enabled', body: { enabled: null } },
      { label: 'both timeoutSec and deadlineMs', body: { enabled: true, timeoutSec: 30, deadlineMs: now + 30_000 } },
      { label: 'timeoutSec with enabled=false', body: { enabled: false, timeoutSec: 30 } },
      { label: 'deadlineMs with enabled=false', body: { enabled: false, deadlineMs: now + 30_000 } },
      { label: 'timeoutSec = 0', body: { enabled: true, timeoutSec: 0 } },
      { label: 'timeoutSec < 0', body: { enabled: true, timeoutSec: -5 } },
      { label: 'timeoutSec > 86400', body: { enabled: true, timeoutSec: 86_401 } },
      { label: 'timeoutSec string', body: { enabled: true, timeoutSec: '60' } },
      { label: 'deadlineMs in past', body: { enabled: true, deadlineMs: now - 5_000 } },
      { label: 'deadlineMs > 24h', body: { enabled: true, deadlineMs: now + 90_000_000 } },
      { label: 'deadlineMs non-integer', body: { enabled: true, deadlineMs: now + 5_000.5 } },
      { label: 'non-string reason', body: { enabled: true, reason: 999 } },
      { label: 'empty broadcast string', body: { enabled: true, broadcast: '' } },
      { label: 'whitespace broadcast string', body: { enabled: true, broadcast: '   ' } },
      { label: 'ctrl char in broadcast', body: { enabled: true, broadcast: 'hi\x00there' } },
      { label: 'broadcast > 255 UTF-8 bytes', body: { enabled: true, broadcast: 'x'.repeat(256) } },
      { label: 'broadcast invalid type', body: { enabled: true, broadcast: 42 } },
    ]

    for (const tc of invalidCases) {
      const r = await adminFetch('/admin/api/drain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tc.body),
      })
      expect(r.status, tc.label).toBe(400)
      assertSecurityHeaders(r)
      expect(await r.json()).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      // Must NOT mutate drain state on validation failure!
      expect(server.isDraining).toBe(false)
    }

    // Sub-millisecond positive timeoutSec (e.g. 0.0001) safely clamps to >= 1ms (never 400 or 0ms)!
    const subMsRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'Sub-ms clamp', timeoutSec: 0.0001 }),
    })
    expect(subMsRes.status).toBe(200)
    const subMsBody = (await subMsRes.json()) as {
      readonly drain: { readonly startedAt: number; readonly deadlineMs: number }
    }
    expect(subMsBody.drain.deadlineMs).toBeGreaterThanOrEqual(subMsBody.drain.startedAt + 1)
    await waitUntil(() => server.getStatus().drain.expiredAt !== null, 5_000, 20)
  }, 20_000)

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. Real OS `node:worker_threads` Driver Verification
  // ═══════════════════════════════════════════════════════════════════════════

  it('executes force-close (normal & sandbox), drain countdown auto-close, and crash-race recovery across real OS worker_threads IPC', async () => {
    const tsxBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
    const driverPath = resolve(
      process.cwd(),
      'tests',
      'realm-server',
      'admin-close-drain-worker-driver.ts',
    )
    const { stdout, stderr } = await spawnWithGroupTimeout(tsxBin, [driverPath], {
      cwd: process.cwd(),
      timeoutMs: 75_000,
      label: 'admin-close-drain-worker-driver',
    })
    const markerLine = stdout.split('\n').find((l) => l.startsWith(WORKER_RESULT_PREFIX))
    if (markerLine === undefined) {
      throw new Error(`Missing result marker from worker driver.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`)
    }
    const res = JSON.parse(markerLine.slice(WORKER_RESULT_PREFIX.length)) as {
      readonly ok: boolean
      readonly normThreadId: number
      readonly normCloseStatus: number
      readonly normClosed: boolean
      readonly normKicked: number
      readonly normSaved: number
      readonly normSaveFailures: number
      readonly normBroadcastSent: boolean
      readonly normBroadcastRecipients: number
      readonly normBroadcastBeforeClose: boolean
      readonly normStrengthDelta: number
      readonly normStatPtsAfter: number
      readonly normLockReleasedImmediate: boolean
      readonly normRoomGone: boolean
      readonly sbCloseStatus: number
      readonly sbSandbox: boolean
      readonly sbKicked: number
      readonly sbSaved: number
      readonly sbLockReleasedImmediate: boolean
      readonly sbD2sUnchanged: boolean
      readonly createWhileDrainingStatus: number
      readonly createWhileDrainingCode: string
      readonly drainStillEnabledAfterExpiry: boolean
      readonly drainExpiredAtSet: boolean
      readonly drainAutoClosedRooms: number
      readonly drStrengthDelta: number
      readonly drLockReleased: boolean
      readonly crashRaceHttpStatus: number
      readonly remainingLocksAtEnd: number
    }

    expect(res.ok).toBe(true)
    expect(res.normThreadId).toBeGreaterThan(0)

    // 1. Normal room force-close across OS worker thread
    expect(res.normCloseStatus).toBe(200)
    expect(res.normClosed).toBe(true)
    expect(res.normKicked).toBe(1)
    expect(res.normSaved).toBe(1)
    expect(res.normSaveFailures).toBe(0)
    expect(res.normBroadcastSent).toBe(true)
    expect(res.normBroadcastRecipients).toBe(1)
    expect(res.normBroadcastBeforeClose).toBe(true)
    expect(res.normStrengthDelta).toBe(1)
    expect(res.normStatPtsAfter).toBe(4)
    expect(res.normLockReleasedImmediate).toBe(true)
    expect(res.normRoomGone).toBe(true)

    // 2. Sandbox room force-close across OS worker thread
    expect(res.sbCloseStatus).toBe(200)
    expect(res.sbSandbox).toBe(true)
    expect(res.sbKicked).toBe(1)
    expect(res.sbSaved).toBe(0)
    expect(res.sbLockReleasedImmediate).toBe(true)
    expect(res.sbD2sUnchanged).toBe(true)

    // 3. Drain countdown auto-close across OS worker thread
    expect(res.createWhileDrainingStatus).toBe(503)
    expect(res.createWhileDrainingCode).toBe('SERVER_DRAINING')
    expect(res.drainStillEnabledAfterExpiry).toBe(true)
    expect(res.drainExpiredAtSet).toBe(true)
    expect(res.drainAutoClosedRooms).toBe(1)
    expect(res.drStrengthDelta).toBe(1)
    expect(res.drLockReleased).toBe(true)

    // 4. Worker crash racing with forceCloseRoom settled cleanly without lock leaks
    expect([200, 404]).toContain(res.crashRaceHttpStatus)
    expect(res.remainingLocksAtEnd).toBe(0)
  }, 85_000)

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. Gate 2 Adversarial Regression Tests
  // ═══════════════════════════════════════════════════════════════════════════

  it('closes /ws/game cleanly with RFC 6455 code 1000 (never 1006 or split surrogate) when force-close or drain expiry reason exceeds 123 UTF-8 bytes', async () => {
    const p1 = createOrderSniffingFlow(server.url)
    openFlows.push(p1.flow)

    const u1 = nextId('fccjk')
    const c1 = nextId('FcCjk')
    const r1Name = nextId('FcCjkRm')

    await p1.flow.createAccount(u1, 'PassCjk123!')
    await p1.flow.login(u1, 'PassCjk123!')
    await p1.flow.enterRealm()
    await p1.flow.createCharacter({ name: c1, classId: 0, expansion: true, ladder: true })
    await p1.flow.selectCharacter(c1)

    // Case A: Force-close with 49 CJK characters (147 UTF-8 bytes > 123-byte RFC 6455 close reason limit, <= 200 chars)
    await p1.flow.createGame({ name: r1Name, difficulty: 0, maxPlayers: 8 })
    await p1.flow.joinGame(r1Name)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(c1))?.state === 'ingame',
      6_000,
      20,
      'c1 ingame before CJK force-close',
    )
    const room1 = server.listRooms().find((r) => r.name === r1Name)!
    const cjkReason =
      '服务器即将停服维护更新补丁请各位玩家及时保存进度稍后重新登录谢谢配合！服务器即将停服维护更新补丁！'
    expect(cjkReason.length).toBeLessThanOrEqual(200)
    expect(Buffer.byteLength(cjkReason, 'utf8')).toBeGreaterThan(123)

    const res1 = await adminFetch(`/admin/api/rooms/${room1.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: cjkReason, broadcast: true }),
    })
    expect(res1.status).toBe(200)
    await waitUntil(
      () => p1.events.some((e) => e.kind === 'close'),
      5_000,
      20,
      'c1 WS close after CJK force-close',
    )
    const closeEv1 = p1.events.find((e) => e.kind === 'close')!
    expect(closeEv1.code).toBe(1000)
    expect(Buffer.byteLength(closeEv1.reason ?? '', 'utf8')).toBeLessThanOrEqual(123)
    expect(closeEv1.reason ?? '').not.toContain('\uFFFD')
    const bcIdx1 = p1.events.findIndex((e) => e.kind === 's2c_0x26')
    const closeIdx1 = p1.events.findIndex((e) => e.kind === 'close')
    expect(bcIdx1).toBeGreaterThanOrEqual(0)
    expect(bcIdx1).toBeLessThan(closeIdx1)

    // Case B: Force-close with a 4-byte emoji crossing UTF-16 index 119..120
    p1.events.length = 0
    const r2Name = nextId('FcSurRm')
    await p1.flow.createGame({ name: r2Name, difficulty: 0, maxPlayers: 8 })
    await p1.flow.joinGame(r2Name)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(c1))?.state === 'ingame',
      6_000,
      20,
      'c1 ingame before surrogate force-close',
    )
    const room2 = server.listRooms().find((r) => r.name === r2Name)!
    const surrogateReason = `${'a'.repeat(119)}😀${'b'.repeat(10)}`
    const res2 = await adminFetch(`/admin/api/rooms/${room2.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: surrogateReason }),
    })
    expect(res2.status).toBe(200)
    await waitUntil(
      () => p1.events.some((e) => e.kind === 'close'),
      5_000,
      20,
      'c1 WS close after surrogate force-close',
    )
    const closeEv2 = p1.events.find((e) => e.kind === 'close')!
    expect(closeEv2.code).toBe(1000)
    expect(closeEv2.reason ?? '').not.toContain('\uFFFD')
    expect(Buffer.byteLength(closeEv2.reason ?? '', 'utf8')).toBeLessThanOrEqual(123)

    // Case C: Drain countdown expiry auto-close with the same >123-byte CJK reason
    p1.events.length = 0
    const r3Name = nextId('DrCjkRm')
    await p1.flow.createGame({ name: r3Name, difficulty: 0, maxPlayers: 8 })
    await p1.flow.joinGame(r3Name)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(c1))?.state === 'ingame',
      6_000,
      20,
      'c1 ingame before CJK drain expiry',
    )
    const drRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, timeoutSec: 0.05, reason: cjkReason }),
    })
    expect(drRes.status).toBe(200)
    await waitUntil(
      () => p1.events.some((e) => e.kind === 'close'),
      5_000,
      20,
      'c1 WS close after CJK drain expiry',
    )
    const closeEv3 = p1.events.find((e) => e.kind === 'close')!
    expect(closeEv3.code).toBe(1000)
    expect(closeEv3.reason ?? '').not.toContain('\uFFFD')
    expect(Buffer.byteLength(closeEv3.reason ?? '', 'utf8')).toBeLessThanOrEqual(123)
  }, 25_000)

  it('prevents zombie worker/runtime rooms when POST /admin/api/rooms/:gameId/close races with an in-flight POST /api/v1/games', async () => {
    const p1 = createOrderSniffingFlow(server.url)
    openFlows.push(p1.flow)

    const u1 = nextId('fcrc')
    const c1 = nextId('FcRc')
    const rName = nextId('FcRcRm')

    await p1.flow.createAccount(u1, 'PassRace123!')
    await p1.flow.login(u1, 'PassRace123!')
    await p1.flow.enterRealm()
    await p1.flow.createCharacter({ name: c1, classId: 0, expansion: true, ladder: true })
    await p1.flow.selectCharacter(c1)

    const origCreateGame = server.scheduler.createGame.bind(server.scheduler)
    let markCreateEntered!: () => void
    let releaseCreate!: () => void
    const createEntered = new Promise<void>((res) => {
      markCreateEntered = res
    })
    const createGate = new Promise<void>((res) => {
      releaseCreate = res
    })
    const spy = vi.spyOn(server.scheduler, 'createGame').mockImplementation(async (opts) => {
      markCreateEntered()
      await createGate
      return await origCreateGame(opts)
    })

    let closeStatus = 0
    let createSucceeded = false
    try {
      const createPromise = p1.flow
        .createGame({ name: rName, difficulty: 0, maxPlayers: 8 })
        .then(
          () => {
            createSucceeded = true
          },
          () => {
            createSucceeded = false
          },
        )

      await createEntered
      const listed = server.listRooms().find((r) => r.name === rName)
      expect(listed).toBeDefined()

      const closeRes = await adminFetch(`/admin/api/rooms/${listed!.gameId}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Force close during createGame' }),
      })
      closeStatus = closeRes.status

      releaseCreate()
      await createPromise
    } finally {
      releaseCreate()
      spy.mockRestore()
    }

    const statusSnap = await server.refreshStatus()
    const listedRoomsCount = server.listRooms().length
    const workerGamesCount = statusSnap.workers.reduce((sum, w) => sum + w.activeGames, 0)

    // Invariant: if force-close returned 200, ZERO rooms may remain in runtimeByGameId or on any worker shard!
    // Otherwise (if force-close rejected 404/409 while creation was in flight), directory/runtime/worker must stay consistent.
    expect(listedRoomsCount).toBe(statusSnap.activeGames)
    expect(workerGamesCount).toBe(statusSnap.activeGames)
    if (closeStatus === 200) {
      expect(createSucceeded).toBe(false)
      expect(statusSnap.activeGames).toBe(0)
      expect(workerGamesCount).toBe(0)
    }
  }, 20_000)

  it('truncates >200-char reasons containing surrogate pairs without emitting unpaired UTF-16 surrogates in /close or /drain', async () => {
    const p1 = createOrderSniffingFlow(server.url)
    openFlows.push(p1.flow)

    const u1 = nextId('fcsur')
    const c1 = nextId('FcSur')
    const rName = nextId('FcSurR')

    await p1.flow.createAccount(u1, 'PassSur123!')
    await p1.flow.login(u1, 'PassSur123!')
    await p1.flow.enterRealm()
    await p1.flow.createCharacter({ name: c1, classId: 0, expansion: true, ladder: true })
    await p1.flow.selectCharacter(c1)
    await p1.flow.createGame({ name: rName, difficulty: 0, maxPlayers: 8 })

    const room = server.listRooms().find((r) => r.name === rName)!
    // Emoji surrogate pair spans UTF-16 indices 196..197 (right across slice(0, 197)!)
    const surrogateLongReason = `${'x'.repeat(196)}😀${'y'.repeat(20)}`
    const loneSurrogateRe = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

    const closeRes = await adminFetch(`/admin/api/rooms/${room.gameId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: surrogateLongReason, broadcast: true }),
    })
    expect(closeRes.status).toBe(200)
    const closeBody = (await closeRes.json()) as { readonly reason: string }
    expect(closeBody.reason.length).toBeLessThanOrEqual(200)
    expect(loneSurrogateRe.test(closeBody.reason)).toBe(false)

    const drainRes = await adminFetch('/admin/api/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: surrogateLongReason }),
    })
    expect(drainRes.status).toBe(200)
    const drainBody = (await drainRes.json()) as { readonly drain: { readonly reason: string | null } }
    expect(drainBody.drain.reason).not.toBeNull()
    expect(drainBody.drain.reason!.length).toBeLessThanOrEqual(200)
    expect(loneSurrogateRe.test(drainBody.drain.reason!)).toBe(false)
  }, 20_000)
})
