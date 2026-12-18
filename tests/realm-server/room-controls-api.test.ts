/**
 * @file tests/realm-server/room-controls-api.test.ts
 * End-to-end RealmServer + Admin HTTP API integration tests for Issue #2201 Room Controls:
 * - Bearer auth, security headers, 400/404/409/501 error contracts, JSONL audit log fsync
 * - `ctrl_pause`, `ctrl_kill_all` (normal drops), `fun_gold_rain`, `fun_all_cows`, `cancel`, `reset`
 * - One-way irreversible Sandbox Mode latch & bit-for-bit `.d2s` + ladder isolation (with clean lock release)
 * - Verified across both `inline` and real OS `worker_threads` shard modes.
 */

import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import {
  ADMIN_SECURITY_HEADERS,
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
const ADMIN_TOKEN = 'test-room-controls-admin-token-2201-ab91f3'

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

function createS2cSniffingFlow(baseUrl: string): {
  readonly flow: RealmOnlineFlow
  readonly s2cPackets: Uint8Array[]
} {
  const s2cPackets: Uint8Array[] = []
  const WebSocketCtor: RealmWebSocketCtor = class SniffingWs implements RealmWebSocketLike {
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
      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const pkt of this.framer.push(frame.payload)) {
                  s2cPackets.push(pkt.bytes.slice())
                }
              }
            } catch {
              // Ignore non-DATA frames.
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
        this.onclose?.({ code, reason: reasonBuf.toString('utf8') })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }

    send(data: string | ArrayBuffer | ArrayBufferView): void {
      if (typeof data === 'string') {
        this.ws.send(data)
      } else if (ArrayBuffer.isView(data)) {
        this.ws.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
      } else {
        this.ws.send(Buffer.from(data))
      }
    }

    close(code?: number, reason?: string): void {
      this.ws.close(code, reason)
    }
  }

  const flow = createRealmOnlineFlow({
    baseUrl,
    WebSocketCtor,
    itemTables: getDefault113cItemDataTables(),
  })
  return { flow, s2cPackets }
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  return readFileSync(auditPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as AdminAuditEntry)
}

describe('RealmServer Admin API — Modular Room Controls & Sandbox Isolation (Issue #2201)', () => {
  const servers: RealmServerHandle[] = []
  const tempDirs: string[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop()!
      await srv.close().catch(() => {})
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  async function bootServer(workerMode: 'inline' | 'thread') {
    const dir = makeTempRealmDir(`rc-${workerMode}-`)
    tempDirs.push(dir)
    const auditLogPath = join(dir, 'audit.jsonl')
    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode,
      maxWorkers: 1,
      maxGamesPerWorker: 4,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
        auditLogPath,
      },
    })
    servers.push(server)
    const adminUrl = server.admin!.url
    const authHeaders = {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    }
    return { server, adminUrl, authHeaders, auditLogPath }
  }

  async function joinFreshPlayer(server: RealmServerHandle, account: string, charName: string, roomName: string) {
    const { flow, s2cPackets } = createS2cSniffingFlow(server.url)
    await flow.createAccount(account, 'SecretPass123!')
    await flow.login(account, 'SecretPass123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: charName, classId: 1, expansion: true, hardcore: false, ladder: true })
    await seedCharacterAttributes(server, charName, { statpts: 5 })
    const preJoinRec = await server.storage.characters.get(charName)
    expect(preJoinRec).not.toBeNull()
    const preJoinD2s = preJoinRec!.d2sBytes.slice()

    await flow.selectCharacter(charName)
    await flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
    const adapter = await flow.joinGame(roomName)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(charName))?.state === 'ingame',
      10_000,
      25,
      `${charName} ingame lock`,
    )
    await waitUntil(() => server.listRooms().some((r) => r.name === roomName && r.playerCount >= 1), 5_000, 25)
    const room = server.listRooms().find((r) => r.name === roomName)!
    return { flow, adapter, gameId: room.gameId, s2cPackets, preJoinD2s }
  }

  it('enforces auth, 400/404/409/501 error codes, ctrl_pause, sandbox .d2s/ladder isolation, kill_all, gold_rain, all_cows, cancel, reset, and fsynced audit log (inline mode)', async () => {
    const { server, adminUrl, authHeaders, auditLogPath } = await bootServer('inline')
    const session = await joinFreshPlayer(server, 'rcacct1', 'SandboxSorc', 'CtrlRoom1')
    const { gameId, s2cPackets, preJoinD2s } = session

    try {
      // 1. Auth & security headers check.
      const unauth = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls`)
      expect(unauth.status).toBe(401)
      expect(unauth.headers.get('content-security-policy')).toBe(
        ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
      )

      // 2. Initial GET /controls + room detail includes controls snapshot.
      const getInit = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(getInit.status).toBe(200)
      const initBody = (await getInit.json()) as { ok: boolean; controls: { sandbox: boolean; paused: boolean; supportedControlIds: string[] } }
      expect(initBody.ok).toBe(true)
      expect(initBody.controls.sandbox).toBe(false)
      expect(initBody.controls.paused).toBe(false)
      expect(initBody.controls.supportedControlIds).toEqual(
        expect.arrayContaining(['ctrl_pause', 'ctrl_kill_all', 'ctrl_reset_all', 'fun_gold_rain', 'fun_all_cows']),
      )

      // 3. 404 for missing room, 501 for unimplemented reserved catalog control, 400 for unknown.
      const r404 = await fetch(`${adminUrl}/admin/api/rooms/99999/controls`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(r404.status).toBe(404)

      const r501 = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'boost_xp', value: 2 }),
      })
      expect(r501.status).toBe(501)
      expect(((await r501.json()) as { code: string }).code).toBe('CONTROL_NOT_IMPLEMENTED')

      const r400 = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'not_a_real_control_xyz' }),
      })
      expect(r400.status).toBe(400)

      // 4. ctrl_pause works WITHOUT sandbox and freezes room frame while pushing /ws/game CONTROL frames.
      const controlEvents: Array<{ paused?: boolean | undefined; sandbox?: boolean | undefined }> = []
      const unsubCtrl = session.adapter.onControl?.((ev) => controlEvents.push(ev))
      const pauseOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true }),
      })
      expect(pauseOn.status).toBe(200)
      await waitUntil(
        async () => controlEvents.some((ev) => ev.paused === true) || session.adapter.lastControl?.paused === true,
        3_000,
        20,
      )
      expect(session.adapter.lastControl?.paused).toBe(true)
      const detailPaused1 = (await (
        await fetch(`${adminUrl}/admin/api/rooms/${gameId}`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as { room: { paused: boolean; sandbox: boolean; frame: number } }
      expect(detailPaused1.room.paused).toBe(true)
      expect(detailPaused1.room.sandbox).toBe(false)
      const frozenFrame = detailPaused1.room.frame

      // Attempt to move while paused -> server snaps player back with S2C 0x15 + 0x0D & frame stays frozen!
      s2cPackets.length = 0
      session.adapter.send({ type: 'WalkToLocation', x: 5100, y: 5100 })
      await new Promise((r) => setTimeout(r, 160))
      const detailPaused2 = (await (
        await fetch(`${adminUrl}/admin/api/rooms/${gameId}`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as { room: { frame: number } }
      expect(detailPaused2.room.frame).toBe(frozenFrame)
      expect(s2cPackets.some((p) => p[0] === 0x15)).toBe(true)
      expect(s2cPackets.some((p) => p[0] === 0x0d)).toBe(true)

      // Resume room -> pushes CONTROL { paused: false } and resumes frame stepping.
      const pauseOff = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_pause', enabled: false }),
      })
      expect(pauseOff.status).toBe(200)
      await waitUntil(async () => {
        const d = await server.getRoomDetail(gameId)
        return (d?.frame ?? 0) > frozenFrame && session.adapter.lastControl?.paused === false
      }, 3_000, 30)
      unsubCtrl?.()

      // 5. Sandbox-required control rejects with 409 SANDBOX_REQUIRED when sandbox is OFF.
      const needSb = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: true }),
      })
      expect(needSb.status).toBe(409)
      expect(((await needSb.json()) as { code: string }).code).toBe('SANDBOX_REQUIRED')

      // 6. Enable sandbox irreversibly; attempting to turn it OFF fails with 400 SANDBOX_IRREVERSIBLE.
      const sbOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/sandbox`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ enabled: true }),
      })
      expect(sbOn.status).toBe(200)
      const sbOff = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/sandbox`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ enabled: false }),
      })
      expect(sbOff.status).toBe(400)
      expect(((await sbOff.json()) as { code: string }).code).toBe('SANDBOX_IRREVERSIBLE')

      // 7. Spend a stat point inside sandbox room (would normally mutate .d2s on leave!).
      let statUpdated = false
      const offStat = session.adapter.onEvent((ev) => {
        if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 4) statUpdated = true
      })
      session.adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(() => statUpdated, 5_000, 20, 'sandbox AddStatPoint')
      offStat()

      // 8. Trigger fun_gold_rain -> client receives genuine S2C 0x9C action=0x02 ground gold!
      s2cPackets.length = 0
      const grOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: true, durationSec: 300 }),
      })
      expect(grOn.status).toBe(200)
      await waitUntil(() => s2cPackets.some((p) => p[0] === 0x9c && p[1] === 0x02), 3_000, 30, 'Gold Rain S2C 0x9C drop')

      // Cancel fun_gold_rain cleanly.
      const grCancel = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/cancel`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_gold_rain' }),
      })
      expect(grCancel.status).toBe(200)
      expect(((await grCancel.json()) as { snapshot: { active: Record<string, unknown> } }).snapshot.active.fun_gold_rain).toBeUndefined()

      // 9. Trigger fun_all_cows, then ctrl_kill_all (confirmation gate first, then confirmed).
      const cowsOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_all_cows', enabled: true, durationSec: 300 }),
      })
      expect(cowsOn.status).toBe(200)

      const killNoConfirm = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_kill_all', opts: { scope: 'all', triggerDrops: true } }),
      })
      expect(killNoConfirm.status).toBe(400)
      expect(((await killNoConfirm.json()) as { code: string }).code).toBe('CONFIRMATION_REQUIRED')

      const killOk = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          controlId: 'ctrl_kill_all',
          opts: { scope: 'all', triggerDrops: true },
          confirmed: true,
        }),
      })
      expect(killOk.status).toBe(200)
      const killBody = (await killOk.json()) as { metrics: { triggerDrops: boolean; scope: string } }
      expect(killBody.metrics.triggerDrops).toBe(true)
      expect(killBody.metrics.scope).toBe('all')

      // 10. Reset All clears fun_all_cows while keeping sandbox latched ON.
      const resetOk = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/reset`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ confirmed: true }),
      })
      expect(resetOk.status).toBe(200)
      const resetBody = (await resetOk.json()) as { snapshot: { sandbox: boolean; active: Record<string, unknown> } }
      expect(resetBody.snapshot.sandbox).toBe(true)
      expect(Object.keys(resetBody.snapshot.active)).toHaveLength(0)

      // 11. Periodic maintenance sweep skips sandbox room, and leaving NEVER writes .d2s while releasing lock!
      const sweep = await server.runMaintenanceSweep()
      expect(sweep.periodicSaveGames).toBe(0)

      await session.flow.leaveToLobby()
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('SandboxSorc')) === null,
        8_000,
        30,
        'SandboxSorc lock released on leave',
      )

      // Assert disk .d2s bytes are 100% BIT-FOR-BIT UNCHANGED despite AddStatPoint + Gold Rain + Kill All!
      const postLeaveRec = await server.storage.characters.get('SandboxSorc')
      expect(postLeaveRec).not.toBeNull()
      expect(Buffer.from(postLeaveRec!.d2sBytes).equals(Buffer.from(preJoinD2s))).toBe(true)

      // 12. Verify fsynced JSONL audit log recorded our mutating calls (including failures).
      const auditEntries = readDiskAuditEntries(auditLogPath)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/sandbox') && e.ok)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/sandbox') && !e.ok && e.statusCode === 400)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/execute') && e.params.controlId === 'fun_gold_rain' && e.ok)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/execute') && e.params.controlId === 'ctrl_kill_all' && e.ok)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/reset') && e.ok)).toBe(true)
    } finally {
      await session.flow.leaveToLobby().catch(() => {})
      await session.flow.close().catch(() => {})
    }
  }, 30_000)

  it('executes room controls & enforces sandbox .d2s isolation across real OS worker_threads IPC', async () => {
    const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
    const driverPath = resolve(process.cwd(), 'tests', 'realm-server', 'room-controls-worker-driver.ts')
    const res = await new Promise<{
      readonly ok: boolean
      readonly threadId: number
      readonly sandboxAutoEnabled: boolean
      readonly sandboxLatched: boolean
      readonly pauseStatus: number
      readonly cowsStatus: number
      readonly killStatus: number
      readonly resetStatus: number
      readonly pausedAfterReset: boolean
      readonly activeCountAfterReset: number
      readonly d2sUnchanged: boolean
    }>((resolveRun, rejectRun) => {
      execFile(
        runnerBin,
        [driverPath],
        { cwd: process.cwd(), timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err !== null) {
            rejectRun(new Error(`room-controls-worker-driver failed: ${err.message}\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`))
            return
          }
          const line = stdout.split('\n').find((l) => l.startsWith('ROOM_CONTROLS_WORKER_RESULT:'))
          if (line === undefined) {
            rejectRun(new Error(`Missing result marker.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
            return
          }
          resolveRun(JSON.parse(line.slice('ROOM_CONTROLS_WORKER_RESULT:'.length)))
        },
      )
    })

    expect(res.ok).toBe(true)
    expect(res.threadId).toBeGreaterThan(0)
    expect(res.sandboxAutoEnabled).toBe(true)
    expect(res.sandboxLatched).toBe(true)
    expect(res.pauseStatus).toBe(200)
    expect(res.cowsStatus).toBe(200)
    expect(res.killStatus).toBe(200)
    expect(res.resetStatus).toBe(200)
    expect(res.pausedAfterReset).toBe(false)
    expect(res.activeCountAfterReset).toBe(0)
    expect(res.d2sUnchanged).toBe(true)
  }, 60_000)
})
