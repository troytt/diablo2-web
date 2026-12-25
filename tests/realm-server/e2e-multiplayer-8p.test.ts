/**
 * Phase 7 8-Player Full-DRLG Multiplayer Concurrency Test (SPEC.md §8.3):
 * Joins 8 distinct accounts/characters (spanning all 7 1.13c classes) into a single full-DRLG
 * game room and verifies:
 *   - `GET /api/v1/games/:name` and `GET /admin/api/rooms/:id` both report 8 active players.
 *   - 9th distinct account/character is rejected with HTTP `409` (`GAME_FULL`) and zero lock leak.
 *   - Roster broadcasts (`S2C 0x5B` / `0x5A`) delivered across peers.
 *   - In-game chat (`C2S 0x15` -> `S2C 0x26`) propagates with matching sender & text to peers.
 *   - Simultaneous walk (`C2S 0x01`/`0x03`), skill casts (`C2S 0x05`/`0x0C`), and keepalive pings
 *     (`C2S 0x6D`) across all 8 players run cleanly with zero disconnects or protocol errors.
 *   - Admin `POST /admin/api/players/:charName/kick` removes 1 player cleanly (HTTP 200, WS closed,
 *     `.d2s` saved & checksum-valid, lock released, 7 players remain, audit log entry recorded).
 *   - Remaining 7 players leave via `C2S 0x69` -> empty-game reclamation (`#10024`) removes room
 *     from `listRooms()` & `GET /api/v1/games`.
 *   - All 8 `.d2s` saves pass `verifyD2sChecksum` + `tryReadD2sSave113c`, `locks/` is empty, and
 *     `storageErrorCount === 0` / `workerCrashCount === 0`.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  readD2sSave113c,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  type CharClassId,
  type GameServerAdapter,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  startRealmServer,
  type AdminAuditEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const ADMIN_TOKEN = 'phase7-multiplayer-8p-admin-token-7a3e91c4'
const PLAYER_SPECS: ReadonlyArray<{
  readonly username: string
  readonly charName: string
  readonly classId: CharClassId
}> = [
  { username: 'mpacct0', charName: 'MpAmazonOne', classId: 0 },
  { username: 'mpacct1', charName: 'MpSorcTwo', classId: 1 },
  { username: 'mpacct2', charName: 'MpNecroThree', classId: 2 },
  { username: 'mpacct3', charName: 'MpPaladinFour', classId: 3 },
  { username: 'mpacct4', charName: 'MpBarbFive', classId: 4 },
  { username: 'mpacct5', charName: 'MpDruidSix', classId: 5 },
  { username: 'mpacct6', charName: 'MpSinSeven', classId: 6 },
  { username: 'mpacct7', charName: 'MpSorcEight', classId: 1 },
  { username: 'mpacct8', charName: 'MpNinthReject', classId: 3 },
]

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    const out = new Uint8Array(data.byteLength)
    out.set(data)
    return out
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    const out = new Uint8Array(merged.byteLength)
    out.set(merged)
    return out
  }
  return new Uint8Array(data.slice(0))
}

function listLockFilesOnDisk(dataDir: string): string[] {
  const locksDir = join(dataDir, 'locks')
  if (!existsSync(locksDir)) return []
  return readdirSync(locksDir).filter((name) => name.endsWith('.lock.json'))
}

interface SniffedClient {
  readonly spec: (typeof PLAYER_SPECS)[number]
  readonly flow: RealmOnlineFlow
  readonly events: ServerEvent[]
  readonly rawOpcodes: Set<number>
  readonly closeCodes: number[]
  readonly peerRosterNames: Set<string>
  selfId: number
  selfX: number
  selfY: number
  statPts: number | null
  adapter: GameServerAdapter | null
}

function createSniffedClient(
  baseUrl: string,
  spec: (typeof PLAYER_SPECS)[number],
): SniffedClient {
  const events: ServerEvent[] = []
  const rawOpcodes = new Set<number>()
  const closeCodes: number[] = []
  const peerRosterNames = new Set<string>()

  const WebSocketCtor: RealmWebSocketCtor = class SniffingNodeWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.framer = url.endsWith('/ws/game') ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      this.ws.on('open', () => {
        this.onopen?.({})
      })
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                const pkts = this.framer.push(frame.payload)
                for (const p of pkts) {
                  if (p.bytes.byteLength > 0) rawOpcodes.add(p.bytes[0]!)
                }
              }
            } catch {
              // Ignore malformed/closing frames.
            }
          }
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          this.onmessage?.({ data: copy.buffer })
        } else {
          this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
        }
      })
      this.ws.on('error', (err: Error) => {
        this.onerror?.(err)
      })
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        if (url.endsWith('/ws/game')) closeCodes.push(code)
        this.onclose?.({ code, reason: reasonBuf.toString('utf8') })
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
    requestTimeoutMs: 20_000,
    wsConnectTimeoutMs: 20_000,
    gameHandshakeTimeoutMs: 20_000,
  })

  return {
    spec,
    flow,
    events,
    rawOpcodes,
    closeCodes,
    peerRosterNames,
    selfId: 0,
    selfX: 0,
    selfY: 0,
    statPts: null,
    adapter: null,
  }
}

describe('Phase 7: 8-Player Full-DRLG Multiplayer Room Concurrency', () => {
  let dataDir = ''
  let server!: RealmServerHandle

  beforeAll(async () => {
    dataDir = makeTempRealmDir('d2realm-p7-8p-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      tickIntervalMs: 40,
      emptyGameCheckIntervalMs: 60,
      emptyGameTimeoutMs: 250,
      emptyGameInitialTimeoutMs: 15_000,
      logLevel: 'warn',
      scryptParams: FAST_SCRYPT_PARAMS,
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
    })
  }, 30_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(dataDir)
  }, 20_000)

  it('hosts 8 concurrent players in one full-DRLG room, rejects 9th with 409 GAME_FULL, broadcasts roster & chat, runs simultaneous move/cast, handles admin kick + audit + reclamation + .d2s saves', async () => {
    expect(server.admin).not.toBeNull()
    expect(server.sharedDrlg).not.toBeNull()
    const adminUrl = server.admin!.url
    const adminHeaders = {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
      'x-admin-actor': 'phase7-e2e',
    }
    const tables = getDefault113cItemDataTables()
    const clients = PLAYER_SPECS.map((spec) => createSniffedClient(server.url, spec))

    try {
      // 1. Register 9 distinct accounts and create 9 distinct characters.
      for (let i = 0; i < clients.length; i++) {
        const c = clients[i]!
        await c.flow.createAccount(c.spec.username, 'PartyPass123!')
        await c.flow.login(c.spec.username, 'PartyPass123!')
        await c.flow.enterRealm()
        await c.flow.createCharacter({
          name: c.spec.charName,
          classId: c.spec.classId,
          expansion: true,
        })
        if (i === 7) {
          // Seed stat point for kicked player #8 so we verify admin kick flushes mutated save!
          await seedCharacterAttributes(server, c.spec.charName, { statpts: 3, gold: 777 })
        }
        await c.flow.selectCharacter(c.spec.charName)
      }

      // Direct HTTP Bearer tokens for Player 0 (GET /api/v1/games/:name) and Player 9 (409 join check).
      const loginTokenFor = async (username: string): Promise<string> => {
        const res = await fetch(`${server.url}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password: 'PartyPass123!' }),
        })
        expect(res.status).toBe(200)
        const json = (await res.json()) as { readonly sessionToken: string }
        return json.sessionToken
      }
      const p0Token = await loginTokenFor(PLAYER_SPECS[0]!.username)
      const p8Token = await loginTokenFor(PLAYER_SPECS[8]!.username)

      // 2. Create 1 full-DRLG room and join 8 players.
      await clients[0]!.flow.createGame({
        name: 'EightPartyRun',
        description: 'Full 8p concurrency',
        difficulty: 0,
        maxPlayers: 8,
      })

      const activeClients = clients.slice(0, 8)
      for (const c of activeClients) {
        const adapter = await c.flow.joinGame('EightPartyRun')
        c.adapter = adapter
        adapter.onEvent((ev) => {
          c.events.push(ev)
          if (ev.type === 'PlayerAssign') {
            const nm = ev.charName ?? ev.name
            if (nm === c.spec.charName) {
              c.selfId = ev.unitId
              if (ev.x > 0 && ev.y > 0) {
                c.selfX = ev.x
                c.selfY = ev.y
              }
            }
          } else if (ev.type === 'UnitAssign' && (ev.unit.unitType === 'player' || ev.unit.unitType === 0)) {
            if (ev.unit.name === c.spec.charName) {
              c.selfId = ev.unit.id
              if (ev.unit.x > 0 && ev.unit.y > 0) {
                c.selfX = ev.unit.x
                c.selfY = ev.unit.y
              }
            }
          } else if (
            ev.type === 'UnitReassign' &&
            (ev.unitType === 'player' || ev.unitType === 0) &&
            c.selfId !== 0 &&
            ev.id === c.selfId &&
            ev.at.x > 0 &&
            ev.at.y > 0
          ) {
            c.selfX = ev.at.x
            c.selfY = ev.at.y
          } else if (ev.type === 'StatSet' && ev.stat === 4) {
            c.statPts = ev.value
          } else if (ev.type === 'Party' && ev.kind === 'roster' && ev.source === 0x5b) {
            if (typeof ev.charName === 'string' && ev.charName.length > 0 && ev.charName !== c.spec.charName) {
              c.peerRosterNames.add(ev.charName)
            }
            if (ev.members !== undefined) {
              for (const m of ev.members) {
                if (m.charName !== c.spec.charName) c.peerRosterNames.add(m.charName)
              }
            }
          }
        })
        expect(c.flow.state).toBe('ingame')
      }

      // Wait until all 8 players are fully entered in directory + ingame locks.
      await waitUntil(async () => {
        const room = server.listRooms().find((r) => r.name === 'EightPartyRun')
        if (room === undefined || room.playerCount !== 8) return false
        for (const c of activeClients) {
          const lock = await server.storage.locks.getCharLock(c.spec.charName)
          if (lock === null || lock.state !== 'ingame') return false
        }
        return true
      }, 10_000, 30, 'all 8 players entered EightPartyRun')

      const roomSummary = server.listRooms().find((r) => r.name === 'EightPartyRun')!
      expect(roomSummary.hasFullDrlg).toBe(true)
      expect(roomSummary.playerCount).toBe(8)

      // Verify GET /api/v1/games/:name & GET /api/v1/games & GET /admin/api/rooms/:id all report 8 players!
      const publicListRes = await fetch(`${server.url}/api/v1/games`, {
        headers: { Authorization: `Bearer ${p0Token}` },
      })
      expect(publicListRes.status).toBe(200)
      const publicListJson = (await publicListRes.json()) as {
        readonly ok: boolean
        readonly games: ReadonlyArray<{ readonly name: string; readonly playerCount: number }>
      }
      expect(publicListJson.games.find((g) => g.name === 'EightPartyRun')?.playerCount).toBe(8)

      const publicGameRes = await fetch(`${server.url}/api/v1/games/EightPartyRun`, {
        headers: { Authorization: `Bearer ${p0Token}` },
      })
      expect(publicGameRes.status).toBe(200)
      const publicGameJson = (await publicGameRes.json()) as {
        readonly ok: boolean
        readonly game: { readonly name: string; readonly maxPlayers: number; readonly players: ReadonlyArray<{ readonly name: string }> }
      }
      expect(publicGameJson.game.maxPlayers).toBe(8)
      expect(publicGameJson.game.players.length).toBe(8)

      const adminRoomRes = await fetch(`${adminUrl}/admin/api/rooms/${roomSummary.gameId}`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(adminRoomRes.status).toBe(200)
      const adminRoomJson = (await adminRoomRes.json()) as {
        readonly ok: boolean
        readonly room: { readonly playerCount: number; readonly hasFullDrlg: boolean; readonly players: readonly unknown[] }
      }
      expect(adminRoomJson.room.playerCount).toBe(8)
      expect(adminRoomJson.room.hasFullDrlg).toBe(true)
      expect(adminRoomJson.room.players.length).toBe(8)

      // 3. 9th distinct account/character MUST receive HTTP 409 GAME_FULL with zero leftover lock!
      const ninthJoinRes = await fetch(`${server.url}/api/v1/games/EightPartyRun/join`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${p8Token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ charName: PLAYER_SPECS[8]!.charName }),
      })
      expect(ninthJoinRes.status).toBe(409)
      const ninthJoinBody = (await ninthJoinRes.json()) as { readonly ok: boolean; readonly code: string }
      expect(ninthJoinBody).toMatchObject({ ok: false, code: 'GAME_FULL' })
      expect(await server.storage.locks.getCharLock(PLAYER_SPECS[8]!.charName)).toBeNull()
      expect(listLockFilesOnDisk(dataDir).some((f) => f.includes('mpninthreject'))).toBe(false)

      // 4. Roster broadcasts: verify S2C 0x5B delivered peer names to all 8 players!
      await waitUntil(
        () => activeClients.every((c) => c.peerRosterNames.size >= 7 && c.rawOpcodes.has(0x5b)),
        6_000,
        30,
        'all 8 clients receive S2C 0x5B roster broadcasts for all 7 peers',
      )
      for (const c of activeClients) {
        expect(c.rawOpcodes.has(0x5b)).toBe(true)
        expect(c.peerRosterNames.size).toBe(7)
      }

      // 5. In-game chat: Player 0 sends C2S 0x15 -> all 7 peers receive S2C 0x26 with sender & text!
      const chatText = 'Hail eight Sanctuary heroes!'
      activeClients[0]!.adapter!.send({ type: 'Chat', text: chatText })
      const peers = activeClients.slice(1)
      await waitUntil(
        () =>
          peers.every((p) =>
            p.events.some(
              (ev) =>
                ev.type === 'Chat' &&
                ev.text.includes(chatText) &&
                (ev.from === PLAYER_SPECS[0]!.charName || ev.speaker === PLAYER_SPECS[0]!.charName),
            ),
          ),
        6_000,
        25,
        'all 7 peers receive S2C 0x26 chat from Player 0',
      )
      for (const p of peers) {
        expect(p.rawOpcodes.has(0x26)).toBe(true)
      }

      // 6. Simultaneous movement, skill casts, and keepalive pings across all 8 players!
      // Wait for all 8 players' own spawn coordinates and spend 1 Strength point on Player 7 (kicked next),
      // awaiting the authoritative S2C StatSet ack before kicking.
      await waitUntil(
        () => activeClients.every((c) => c.selfId !== 0 && c.selfX > 0 && c.selfY > 0),
        6_000,
        25,
        'all 8 clients have authoritative selfId/selfX/selfY',
      )
      for (const c of activeClients) {
        expect(c.selfX).toBeGreaterThan(0)
        expect(c.selfY).toBeGreaterThan(0)
      }

      const kickedClient = activeClients[7]!
      const kickedInitialStrength = readD2sSave113c(
        new Uint8Array(readFileSync(join(dataDir, 'chars', `${kickedClient.spec.charName.toLowerCase()}.d2s`))),
        tables,
      ).attributes.strength
      kickedClient.adapter!.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(
        () => kickedClient.statPts === 2,
        6_000,
        20,
        'kicked player S2C StatSet statpts=2 ack before admin kick',
      )

      const statusBeforeActions = await server.refreshStatus()
      const ticksBefore = statusBeforeActions.tickHistogram.tickCount
      const packetsOutBefore = activeClients.map((c) => c.adapter!.stats.packetsOut)

      for (let round = 0; round < 5; round++) {
        const dx = (round % 2 === 0 ? 1 : -1) * 3
        const dy = (round < 2 ? 1 : -1) * 2
        for (let i = 0; i < activeClients.length; i++) {
          const c = activeClients[i]!
          const baseX = c.selfX
          const baseY = c.selfY
          c.adapter!.send({
            type: 'Move',
            run: round % 2 === 0,
            to: { x: baseX + dx + (i % 3) - 1, y: baseY + dy + Math.floor(i / 3) - 1 },
          })
          if (round % 2 === 0) {
            c.adapter!.send({
              type: 'CastRightSkillOnLocation',
              x: baseX + dx,
              y: baseY + dy,
            })
          } else {
            c.adapter!.send({
              type: 'CastLeftSkillOnLocation',
              x: baseX + dx,
              y: baseY + dy,
            })
          }
          if (round === 2) {
            c.adapter!.send({ type: 'Ping' })
          }
        }
        await new Promise<void>((res) => setTimeout(res, 100))
      }

      const statusAfterActions = await server.refreshStatus()
      expect(statusAfterActions.tickHistogram.tickCount).toBeGreaterThan(ticksBefore + 4)
      for (let i = 0; i < activeClients.length; i++) {
        const c = activeClients[i]!
        expect(c.flow.state).toBe('ingame')
        expect(c.adapter!.state).toBe('ingame')
        expect(c.closeCodes.length).toBe(0)
        expect(c.adapter!.stats.protocolErrors).toBe(0)
        expect(c.adapter!.stats.packetsOut).toBeGreaterThanOrEqual(packetsOutBefore[i]! + 11)
      }

      // 7. Admin kick of Player 7 -> HTTP 200, WS closed, saveCoordinator incremented, .d2s saved with stat delta, lock released, 7 remain, audit entry recorded!
      const savesBeforeKick = server.saveCoordinator.totalSucceeded
      const kickRes = await fetch(
        `${adminUrl}/admin/api/players/${encodeURIComponent(kickedClient.spec.charName)}/kick`,
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ reason: 'Phase 7 concurrency kick verification' }),
        },
      )
      expect(kickRes.status).toBe(200)
      expect(await kickRes.json()).toMatchObject({
        ok: true,
        charName: kickedClient.spec.charName,
        kicked: true,
      })

      await waitUntil(() => kickedClient.closeCodes.length >= 1, 6_000, 25, 'kicked player WS close')
      await waitUntil(
        async () => (await server.storage.locks.getCharLock(kickedClient.spec.charName)) === null,
        6_000,
        25,
        'kicked player lock released',
      )
      expect(server.saveCoordinator.totalSucceeded).toBeGreaterThan(savesBeforeKick)

      const kickedD2sBytes = new Uint8Array(
        readFileSync(join(dataDir, 'chars', `${kickedClient.spec.charName.toLowerCase()}.d2s`)),
      )
      expect(verifyD2sChecksum(kickedD2sBytes)).toBe(true)
      expect(tryReadD2sSave113c(kickedD2sBytes, tables).ok).toBe(true)
      const kickedDecoded = readD2sSave113c(kickedD2sBytes, tables)
      expect(kickedDecoded.attributes.strength).toBe(kickedInitialStrength + 1)
      expect(kickedDecoded.attributes.statpts).toBe(2)
      expect(kickedDecoded.attributes.gold).toBe(777)

      // Remaining 7 players stay in-game & room shows playerCount === 7!
      const remainingClients = activeClients.slice(0, 7)
      await waitUntil(
        () => server.listRooms().find((r) => r.gameId === roomSummary.gameId)?.playerCount === 7,
        6_000,
        25,
        'room playerCount drops to 7 after kick',
      )
      for (const c of remainingClients) {
        expect(c.flow.state).toBe('ingame')
        expect(c.adapter!.state).toBe('ingame')
        expect(c.closeCodes.length).toBe(0)
      }
      const adminRoomAfterKickRes = await fetch(`${adminUrl}/admin/api/rooms/${roomSummary.gameId}`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(adminRoomAfterKickRes.status).toBe(200)
      const adminRoomAfterKick = (await adminRoomAfterKickRes.json()) as {
        readonly ok: boolean
        readonly room: { readonly playerCount: number }
      }
      expect(adminRoomAfterKick.room.playerCount).toBe(7)

      // Audit log contains the kick entry!
      const auditRes = await fetch(`${adminUrl}/admin/api/audit?limit=20`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(auditRes.status).toBe(200)
      const auditJson = (await auditRes.json()) as {
        readonly ok: boolean
        readonly entries: readonly AdminAuditEntry[]
      }
      expect(
        auditJson.entries.some(
          (e) =>
            e.method === 'POST' &&
            e.path === `/admin/api/players/${kickedClient.spec.charName}/kick` &&
            e.ok === true &&
            e.statusCode === 200 &&
            e.actor === 'legacy-admin' &&
            e.role === 'superadmin',
        ),
      ).toBe(true)

      // 8. Voluntary leave (C2S 0x69) of remaining 7 players.
      await Promise.all(remainingClients.map((c) => c.flow.leaveToLobby()))
      await waitUntil(
        async () =>
          (await server.storage.locks.listLocks()).length === 0 &&
          listLockFilesOnDisk(dataDir).length === 0,
        10_000,
        30,
        'all 8 character locks released after leave',
      )

      // 9. Empty-game reclamation (#10024 with emptyGameTimeoutMs=250): room removed from listRooms & GET /api/v1/games!
      await waitUntil(
        () => server.listRooms().length === 0,
        6_000,
        40,
        'empty game reclaimed from server.listRooms()',
      )
      const gamesAfterReclaimRes = await fetch(`${server.url}/api/v1/games`, {
        headers: { Authorization: `Bearer ${p0Token}` },
      })
      expect(gamesAfterReclaimRes.status).toBe(200)
      const gamesAfterReclaim = (await gamesAfterReclaimRes.json()) as {
        readonly ok: boolean
        readonly games: readonly unknown[]
      }
      expect(gamesAfterReclaim.games).toEqual([])

      const detailAfterReclaim = await fetch(`${server.url}/api/v1/games/EightPartyRun`, {
        headers: { Authorization: `Bearer ${p0Token}` },
      })
      expect(detailAfterReclaim.status).toBe(404)

      // 10. Validate ALL 8 `.d2s` files on disk + empty locks/ + zero storage/crash errors!
      for (const c of activeClients) {
        const savePath = join(dataDir, 'chars', `${c.spec.charName.toLowerCase()}.d2s`)
        expect(existsSync(savePath)).toBe(true)
        const bytes = new Uint8Array(readFileSync(savePath))
        expect(verifyD2sChecksum(bytes)).toBe(true)
        expect(tryReadD2sSave113c(bytes, tables).ok).toBe(true)
      }
      expect(listLockFilesOnDisk(dataDir)).toEqual([])

      const finalStatusRes = await fetch(`${adminUrl}/admin/api/status`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(finalStatusRes.status).toBe(200)
      const finalStatusJson = (await finalStatusRes.json()) as {
        readonly ok: boolean
        readonly status: {
          readonly storageErrorCount: number
          readonly workerCrashCount: number
          readonly activeGames: number
          readonly onlinePlayers: number
        }
      }
      expect(finalStatusJson.status.storageErrorCount).toBe(0)
      expect(finalStatusJson.status.workerCrashCount).toBe(0)
      expect(finalStatusJson.status.activeGames).toBe(0)
      expect(finalStatusJson.status.onlinePlayers).toBe(0)
    } finally {
      await Promise.all(clients.map((c) => c.flow.close().catch(() => {})))
    }
  }, 60_000)
})
