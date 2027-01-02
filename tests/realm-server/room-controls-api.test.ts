/**
 * @file tests/realm-server/room-controls-api.test.ts
 * End-to-end RealmServer + Admin HTTP API integration tests for Issue #2201 (All 55 Room Controls):
 * - Bearer auth, security headers, 400/404/409 error contracts, string sanitization bounds, JSONL audit log fsync
 * - `GET /controls` returning all 55 `supportedControlIds`
 * - `ctrl_lock_room` (`409 ROOM_LOCKED` across `issueJoinTicket`, `consumeGameJoinTicket`, and worker `attach_client`)
 * - `ctrl_max_players` (updates directory + kernel `maxRealmClients` without kicking existing players, raising 4 -> 8, restoring `initialMaxPlayers` on reset)
 * - `ctrl_force_save` (persists `.d2s` in normal room; skips `.d2s` with `skippedSandbox: true` in sandbox room)
 * - `ctrl_extend_empty` (`+10m` / `keep` prevents empty room auto-reclaim; reset restores normal reclaim)
 * - `fun_slowmo` (0.5x frame rate while keepalives pump)
 * - Sandbox isolation (`409 SANDBOX_REQUIRED`, `400 CONFIRMATION_REQUIRED` incl. `fun_polymorph` `dolls` BEFORE latch,
 *   concurrent per-room serialization without pre-latch rollback race, zero `.d2s` & zero ladder writes, `400 SANDBOX_IRREVERSIBLE`)
 * - Presets (`preset_weekend`, `preset_dclone`), `ctrl_pause`, `ctrl_kill_all`, `fun_gold_rain`, `fun_all_cows`, `cancel`, `reset`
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
  decodeRealmGameControlPayload,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  type RealmGameControlPayload,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import { ROOM_CONTROL_IDS, RealmDomainError } from '../../src/server-host/index.ts'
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
  readonly controlFrames: RealmGameControlPayload[]
} {
  const s2cPackets: Uint8Array[] = []
  const controlFrames: RealmGameControlPayload[] = []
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
              } else if (frame.frameType === RealmGameFrameType.CONTROL) {
                const ctrlPayload = decodeRealmGameControlPayload(frame.payload)
                if (ctrlPayload !== null) {
                  controlFrames.push(ctrlPayload)
                }
              }
            } catch {
              // Ignore malformed/non-game frames.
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
  return { flow, s2cPackets, controlFrames }
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  return readFileSync(auditPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as AdminAuditEntry)
}

describe('RealmServer Admin API — Complete 55 Room Controls & Sandbox Isolation (Issue #2201)', () => {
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

  async function bootServer(
    workerMode: 'inline' | 'thread',
    extra?: {
      readonly emptyGameCheckIntervalMs?: number
      readonly emptyGameTimeoutMs?: number
      readonly emptyGameInitialTimeoutMs?: number
    },
  ) {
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
      ...(extra?.emptyGameCheckIntervalMs !== undefined
        ? { emptyGameCheckIntervalMs: extra.emptyGameCheckIntervalMs }
        : {}),
      ...(extra?.emptyGameTimeoutMs !== undefined
        ? { emptyGameTimeoutMs: extra.emptyGameTimeoutMs }
        : {}),
      ...(extra?.emptyGameInitialTimeoutMs !== undefined
        ? { emptyGameInitialTimeoutMs: extra.emptyGameInitialTimeoutMs }
        : {}),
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

  async function createAccountAndChar(
    server: RealmServerHandle,
    account: string,
    charName: string,
    classId: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1,
  ) {
    const { flow, s2cPackets, controlFrames } = createS2cSniffingFlow(server.url)
    await flow.createAccount(account, 'SecretPass123!')
    await flow.login(account, 'SecretPass123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: charName, classId, expansion: true, hardcore: false, ladder: true })
    await seedCharacterAttributes(server, charName, { statpts: 5 })
    const preJoinRec = await server.storage.characters.get(charName)
    expect(preJoinRec).not.toBeNull()
    const preJoinD2s = preJoinRec!.d2sBytes.slice()
    await flow.selectCharacter(charName)
    return { flow, s2cPackets, controlFrames, preJoinD2s }
  }

  async function joinFreshPlayer(
    server: RealmServerHandle,
    account: string,
    charName: string,
    roomName: string,
    maxPlayers = 8,
  ) {
    const created = await createAccountAndChar(server, account, charName, 1)
    await created.flow.createGame({ name: roomName, difficulty: 0, maxPlayers })
    const adapter = await created.flow.joinGame(roomName)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(charName))?.state === 'ingame',
      10_000,
      25,
      `${charName} ingame lock`,
    )
    await waitUntil(() => server.listRooms().some((r) => r.name === roomName && r.playerCount >= 1), 5_000, 25)
    const room = server.listRooms().find((r) => r.name === roomName)!
    return { ...created, adapter, gameId: room.gameId }
  }

  it('enforces auth, 55 supportedControlIds, sanitization bounds, ctrl_pause, sandbox .d2s/ladder isolation, presets, cancel, reset, and fsynced audit log (inline mode)', async () => {
    const { server, adminUrl, authHeaders, auditLogPath } = await bootServer('inline')
    const session = await joinFreshPlayer(server, 'rcacct1', 'SandboxSorc', 'CtrlRoom1', 8)
    const { gameId, s2cPackets } = session

    try {
      // 1. Auth & security headers check.
      const unauth = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls`)
      expect(unauth.status).toBe(401)
      expect(unauth.headers.get('content-security-policy')).toBe(
        ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
      )

      // 2. Initial GET /controls returns all 55 supportedControlIds.
      const getInit = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(getInit.status).toBe(200)
      const initBody = (await getInit.json()) as {
        ok: boolean
        controls: {
          sandbox: boolean
          paused: boolean
          locked: boolean
          maxPlayers: number
          initialMaxPlayers: number
          slowMo: boolean
          supportedControlIds: string[]
        }
      }
      expect(initBody.ok).toBe(true)
      expect(initBody.controls.sandbox).toBe(false)
      expect(initBody.controls.paused).toBe(false)
      expect(initBody.controls.locked).toBe(false)
      expect(initBody.controls.maxPlayers).toBe(8)
      expect(initBody.controls.initialMaxPlayers).toBe(8)
      expect(initBody.controls.slowMo).toBe(false)
      expect(initBody.controls.supportedControlIds.length).toBe(55)
      expect(initBody.controls.supportedControlIds).toEqual(Array.from(ROOM_CONTROL_IDS).sort())

      // 3. 404 for missing room, 400 for unknown control, string sanitization bounds (value > 64, opts.text > 200).
      const r404 = await fetch(`${adminUrl}/admin/api/rooms/99999/controls`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(r404.status).toBe(404)

      const r400 = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'not_a_real_control_xyz' }),
      })
      expect(r400.status).toBe(400)

      const valTooLong = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'boost_drop_rate', value: 'x'.repeat(65) }),
      })
      expect(valTooLong.status).toBe(400)

      const textTooLong = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_announce', opts: { text: 'A'.repeat(201) } }),
      })
      expect(textTooLong.status).toBe(400)

      // Control characters in opts.text are stripped cleanly without error.
      const cleanAnn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_announce', opts: { text: 'Hello\x07\x1bRealm', color: 'gold' } }),
      })
      expect(cleanAnn.status).toBe(200)

      // 4. ctrl_force_save in NORMAL room persists live stat change to .d2s!
      let statUpdatedNormal = false
      const offStat1 = session.adapter.onEvent((ev) => {
        if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 4) statUpdatedNormal = true
      })
      session.adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(() => statUpdatedNormal, 5_000, 20, 'normal room AddStatPoint')
      offStat1()

      const forceSaveNormal = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_force_save' }),
      })
      expect(forceSaveNormal.status).toBe(200)
      const saveNormalBody = (await forceSaveNormal.json()) as {
        metrics: { savedCount: number; skippedSandbox: boolean }
      }
      expect(saveNormalBody.metrics.skippedSandbox).toBe(false)
      expect(saveNormalBody.metrics.savedCount).toBeGreaterThanOrEqual(1)
      await waitUntil(async () => {
        const rec = await server.storage.characters.get('SandboxSorc')
        return rec !== null && !Buffer.from(rec.d2sBytes).equals(Buffer.from(session.preJoinD2s))
      }, 5_000, 25, 'normal ctrl_force_save persisted .d2s')
      const preSandboxRec = (await server.storage.characters.get('SandboxSorc'))!
      const preSandboxD2s = preSandboxRec.d2sBytes.slice()
      const preSandboxLadder = await server.storage.ladder.getAll()

      // 5. ctrl_pause works WITHOUT sandbox and freezes room frame while pushing /ws/game CONTROL frames.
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

      // 6. Sandbox-required controls (including boost_players_n & boost_xp) reject with 409 SANDBOX_REQUIRED when sandbox is OFF.
      for (const payload of [
        { controlId: 'fun_gold_rain', enabled: true },
        { controlId: 'boost_players_n', value: 8 },
        { controlId: 'boost_xp', value: 2 },
      ]) {
        const needSb = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(payload),
        })
        expect(needSb.status).toBe(409)
        expect(((await needSb.json()) as { code: string }).code).toBe('SANDBOX_REQUIRED')
      }

      // 7. Dynamic confirmation gate (`fun_polymorph` with `mob: 'dolls'`) MUST reject with 400 CONFIRMATION_REQUIRED BEFORE latching sandbox!
      const dollsNoConfirm = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          controlId: 'fun_polymorph',
          enabled: true,
          opts: { mob: 'dolls' },
          enableSandbox: true,
          confirmed: false,
        }),
      })
      expect(dollsNoConfirm.status).toBe(400)
      expect(((await dollsNoConfirm.json()) as { code: string }).code).toBe('CONFIRMATION_REQUIRED')
      const afterDollsFail = await server.getRoomControls(gameId)
      expect(afterDollsFail.sandbox).toBe(false)

      // 8. Concurrent per-room serialization: valid enableSandbox + failing confirmation fired concurrently must NEVER rollback sandbox!
      const [concValid, concFail] = await Promise.all([
        fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ controlId: 'boost_xp', value: 2, enableSandbox: true }),
        }),
        fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ controlId: 'ctrl_kill_all', enableSandbox: true, confirmed: false }),
        }),
      ])
      expect(concValid.status).toBe(200)
      expect(concFail.status).toBe(400)
      expect((await server.getRoomControls(gameId)).sandbox).toBe(true)

      // Irreversible sandbox: turning OFF fails with 400 SANDBOX_IRREVERSIBLE.
      const sbOff = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/sandbox`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ enabled: false }),
      })
      expect(sbOff.status).toBe(400)
      expect(((await sbOff.json()) as { code: string }).code).toBe('SANDBOX_IRREVERSIBLE')

      // 9. Spend another stat point in sandbox room & call ctrl_force_save -> skippedSandbox: true, .d2s untouched!
      let statUpdatedSb = false
      const offStat2 = session.adapter.onEvent((ev) => {
        if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 3) statUpdatedSb = true
      })
      session.adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(() => statUpdatedSb, 5_000, 20, 'sandbox AddStatPoint')
      offStat2()

      const forceSaveSb = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_force_save' }),
      })
      expect(forceSaveSb.status).toBe(200)
      const saveSbBody = (await forceSaveSb.json()) as {
        metrics: { savedCount: number; skippedSandbox: boolean }
      }
      expect(saveSbBody.metrics).toEqual({ savedCount: 0, skippedSandbox: true })

      // 10. Trigger fun_gold_rain -> client receives genuine S2C 0x9C action=0x02 ground gold; cancel cleans it up.
      s2cPackets.length = 0
      const grOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: true, durationSec: 300 }),
      })
      expect(grOn.status).toBe(200)
      await waitUntil(() => s2cPackets.some((p) => p[0] === 0x9c && p[1] === 0x02), 3_000, 30, 'Gold Rain S2C 0x9C drop')

      const grCancel = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/cancel`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_gold_rain' }),
      })
      expect(grCancel.status).toBe(200)
      expect(((await grCancel.json()) as { snapshot: { active: Record<string, unknown> } }).snapshot.active.fun_gold_rain).toBeUndefined()

      // 11. Trigger preset_weekend & preset_dclone end-to-end!
      const pWknd = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'preset_weekend', durationSec: 300 }),
      })
      expect(pWknd.status).toBe(200)
      const pWkndBody = (await pWknd.json()) as {
        metrics: { applied: string[] }
        snapshot: { active: Record<string, unknown> }
      }
      expect(pWkndBody.metrics.applied).toEqual(['boost_xp', 'boost_drop_rate', 'boost_mf'])
      expect(pWkndBody.snapshot.active.boost_mf).toBeDefined()

      s2cPackets.length = 0
      const pDclone = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'preset_dclone', confirmed: true }),
      })
      expect(pDclone.status).toBe(200)
      await waitUntil(
        () => s2cPackets.some((p) => p[0] === 0x5a && p[1] === 0x12),
        3_000,
        25,
        'preset_dclone S2C 0x5A 0x12',
      )

      // 12. fun_all_cows + ctrl_kill_all + ctrl_reset_all
      const cowsOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_all_cows', enabled: true, durationSec: 300 }),
      })
      expect(cowsOn.status).toBe(200)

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

      const resetOk = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/reset`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ confirmed: true }),
      })
      expect(resetOk.status).toBe(200)
      const resetBody = (await resetOk.json()) as { snapshot: { sandbox: boolean; active: Record<string, unknown> } }
      expect(resetBody.snapshot.sandbox).toBe(true)
      expect(Object.keys(resetBody.snapshot.active)).toHaveLength(0)

      // 13. Periodic maintenance sweep skips sandbox room; leaving NEVER writes .d2s or updates ladder while releasing lock!
      const sweep = await server.runMaintenanceSweep()
      expect(sweep.periodicSaveGames).toBe(0)

      await session.flow.leaveToLobby()
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('SandboxSorc')) === null,
        8_000,
        30,
        'SandboxSorc lock released on leave',
      )

      const postLeaveRec = await server.storage.characters.get('SandboxSorc')
      expect(postLeaveRec).not.toBeNull()
      expect(Buffer.from(postLeaveRec!.d2sBytes).equals(Buffer.from(preSandboxD2s))).toBe(true)
      const postSandboxLadder = await server.storage.ladder.getAll()
      expect(postSandboxLadder).toEqual(preSandboxLadder)

      // 14. Verify fsynced JSONL audit log recorded mutating calls (including failures).
      const auditEntries = readDiskAuditEntries(auditLogPath)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/sandbox') && !e.ok && e.statusCode === 400)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/execute') && e.params.controlId === 'preset_weekend' && e.ok)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/execute') && e.params.controlId === 'fun_gold_rain' && e.ok)).toBe(true)
      expect(auditEntries.some((e) => e.path.endsWith('/controls/reset') && e.ok)).toBe(true)
    } finally {
      await session.flow.leaveToLobby().catch(() => {})
      await session.flow.close().catch(() => {})
    }
  }, 30_000)

  it('enforces ctrl_lock_room (409 ROOM_LOCKED across issueJoinTicket, consumeGameJoinTicket, and worker attach_client) and ctrl_max_players (no kick on lower, raise 4 -> 8, reset restores initialMaxPlayers)', async () => {
    const { server, adminUrl, authHeaders } = await bootServer('inline')
    const p1 = await joinFreshPlayer(server, 'lockacct1', 'LockHost', 'LockRoom1', 4)
    const p2 = await createAccountAndChar(server, 'lockacct2', 'LockGuestA', 3)
    const p3 = await createAccountAndChar(server, 'lockacct3', 'LockGuestB', 4)
    const { gameId } = p1

    try {
      // 1. Pre-issue a join ticket for LockGuestA BEFORE locking the room, then lock -> consumeGameJoinTicket MUST reject with 409 ROOM_LOCKED!
      const preTicket = await server.gameManager.issueJoinTicket({
        accountName: 'lockacct2',
        charName: 'LockGuestA',
        gameName: 'LockRoom1',
      })

      const lockRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_lock_room', enabled: true }),
      })
      expect(lockRes.status).toBe(200)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.locked).toBe(true)

      // (a) acceptGameWsHello (ticket consume path) rejects pre-issued ticket with 409 ROOM_LOCKED and releases lock!
      const loginRes = await fetch(`${server.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'lockacct2', password: 'SecretPass123!' }),
      })
      expect(loginRes.status).toBe(200)
      const { sessionToken: lockAcct2Token } = (await loginRes.json()) as { sessionToken: string }
      await expect(
        server.gameManager.acceptGameWsHello(
          {
            version: 0x0d,
            sessionToken: lockAcct2Token,
            gameSessionId: preTicket.gameSessionId,
            gameId: preTicket.gameId,
            gameToken: preTicket.gameToken,
            charName: 'LockGuestA',
          },
          '127.0.0.1',
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof RealmDomainError &&
          err.httpStatus === 409 &&
          err.details?.apiCode === 'ROOM_LOCKED',
      )
      expect(await server.storage.locks.getCharLock('LockGuestA')).toBeNull()

      // (b) issueJoinTicket rejects new join attempts with 409 ROOM_LOCKED!
      await expect(
        server.gameManager.issueJoinTicket({
          accountName: 'lockacct2',
          charName: 'LockGuestA',
          gameName: 'LockRoom1',
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof RealmDomainError &&
          err.httpStatus === 409 &&
          err.details?.apiCode === 'ROOM_LOCKED',
      )

      // (c) Worker attach_client defense-in-depth rejects with 409 ROOM_LOCKED!
      await expect(
        server.scheduler.attachClient(gameId, {
          clientId: 99,
          address: '127.0.0.1',
          charName: 'LockGuestA',
          charClass: 3,
          accountName: 'lockacct2',
          gameToken: 1,
          playerData: 0,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof RealmDomainError &&
          err.httpStatus === 409 &&
          err.details?.apiCode === 'ROOM_LOCKED',
      )

      // Existing player LockHost is still in game!
      expect(server.listRooms().find((r) => r.gameId === gameId)?.playerCount).toBe(1)

      // Unlocking allows LockGuestA to join cleanly.
      const unlockRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_lock_room', enabled: false }),
      })
      expect(unlockRes.status).toBe(200)
      const p2Adapter = await p2.flow.joinGame('LockRoom1')
      await waitUntil(() => (server.listRooms().find((r) => r.gameId === gameId)?.playerCount ?? 0) === 2, 8_000, 25)
      expect(p2Adapter).toBeDefined()

      // 2. ctrl_max_players: lower from 4 -> 1 while 2 players are inside -> neither player is kicked, 3rd player blocked!
      const lowerRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_max_players', value: 1 }),
      })
      expect(lowerRes.status).toBe(200)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.maxPlayers).toBe(1)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.playerCount).toBe(2)

      await expect(
        server.gameManager.issueJoinTicket({
          accountName: 'lockacct3',
          charName: 'LockGuestB',
          gameName: 'LockRoom1',
        }),
      ).rejects.toThrow(/full/i)

      // Raise from 1 -> 8 (above initialMaxPlayers = 4!) -> updates directory & kernel maxRealmClients, allowing 3rd player!
      const raiseRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_max_players', value: 8 }),
      })
      expect(raiseRes.status).toBe(200)
      const raiseBody = (await raiseRes.json()) as {
        active: boolean
        snapshot: { maxPlayers: number; initialMaxPlayers: number }
      }
      expect(raiseBody.active).toBe(true)
      expect(raiseBody.snapshot.maxPlayers).toBe(8)
      expect(raiseBody.snapshot.initialMaxPlayers).toBe(4)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.maxPlayers).toBe(8)

      await p3.flow.joinGame('LockRoom1')
      await waitUntil(() => (server.listRooms().find((r) => r.gameId === gameId)?.playerCount ?? 0) === 3, 8_000, 25)

      // Reset all restores maxPlayers back to initialMaxPlayers (4).
      const resetRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/reset`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ confirmed: true }),
      })
      expect(resetRes.status).toBe(200)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.maxPlayers).toBe(4)
    } finally {
      await p3.flow.leaveToLobby().catch(() => {})
      await p3.flow.close().catch(() => {})
      await p2.flow.leaveToLobby().catch(() => {})
      await p2.flow.close().catch(() => {})
      await p1.flow.leaveToLobby().catch(() => {})
      await p1.flow.close().catch(() => {})
    }
  }, 30_000)

  it('enforces ctrl_extend_empty (+10m / keep prevents empty room reclaim) and fun_slowmo (0.5x frame rate while responsive)', async () => {
    const { server, adminUrl, authHeaders } = await bootServer('inline', {
      emptyGameCheckIntervalMs: 80,
      emptyGameTimeoutMs: 350,
      emptyGameInitialTimeoutMs: 5_000,
    })
    const session = await joinFreshPlayer(server, 'slowacct1', 'SlowHero', 'SlowRoom1', 8)
    const { gameId } = session

    try {
      // 1. fun_slowmo halves simulation frame rate (~0.5x) while keeping room alive & responsive.
      const fStartNormal = (await server.getRoomDetail(gameId))!.frame
      await new Promise((r) => setTimeout(r, 440))
      const fEndNormal = (await server.getRoomDetail(gameId))!.frame
      const normalDelta = fEndNormal - fStartNormal
      expect(normalDelta).toBeGreaterThanOrEqual(7)

      const slowOn = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_slowmo', enabled: true, enableSandbox: true }),
      })
      expect(slowOn.status).toBe(200)
      const fStartSlow = (await server.getRoomDetail(gameId))!.frame
      await new Promise((r) => setTimeout(r, 440))
      const fEndSlow = (await server.getRoomDetail(gameId))!.frame
      const slowDelta = fEndSlow - fStartSlow
      expect(slowDelta).toBeGreaterThanOrEqual(2)
      expect(slowDelta).toBeLessThan(normalDelta)

      const slowOff = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'fun_slowmo', enabled: false }),
      })
      expect(slowOff.status).toBe(200)

      // 2. ctrl_extend_empty ('keep') prevents empty room reclaim well past emptyGameTimeoutMs (350ms)!
      const extKeep = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_extend_empty', opts: { extend: 'keep' } }),
      })
      expect(extKeep.status).toBe(200)

      await session.flow.leaveToLobby()
      await waitUntil(() => (server.listRooms().find((r) => r.gameId === gameId)?.playerCount ?? -1) === 0, 5_000, 25)
      // Wait 650ms (> 350ms emptyGameTimeoutMs) -> room MUST still exist!
      await new Promise((r) => setTimeout(r, 650))
      expect(server.listRooms().some((r) => r.gameId === gameId)).toBe(true)

      // Extend +10m also keeps it alive; resetting clears keep-alive & extension so room reclaims cleanly!
      const ext10m = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_extend_empty', opts: { extend: '+10m' } }),
      })
      expect(ext10m.status).toBe(200)

      const resetRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/reset`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ confirmed: true }),
      })
      expect(resetRes.status).toBe(200)

      await waitUntil(() => !server.listRooms().some((r) => r.gameId === gameId), 4_000, 40, 'empty room reclaimed after reset')
    } finally {
      await session.flow.leaveToLobby().catch(() => {})
      await session.flow.close().catch(() => {})
    }
  }, 30_000)

  it('executes all room control families & enforces sandbox .d2s isolation across real OS worker_threads IPC', async () => {
    const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
    const driverPath = resolve(process.cwd(), 'tests', 'realm-server', 'room-controls-worker-driver.ts')
    const res = await new Promise<{
      readonly ok: boolean
      readonly threadId: number
      readonly supportedCount: number
      readonly lockedOn: boolean
      readonly lockedJoinRejected: boolean
      readonly maxPlayersRaisedTo: number
      readonly maxPlayersRestoredTo: number
      readonly initialMaxPlayers: number
      readonly forceSaveSkippedSandbox: boolean
      readonly presetApplied: readonly string[]
      readonly slowMoOn: boolean
      readonly slowMoAfterReset: boolean
      readonly lockedAfterReset: boolean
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
    expect(res.supportedCount).toBe(55)
    expect(res.lockedOn).toBe(true)
    expect(res.lockedJoinRejected).toBe(true)
    expect(res.maxPlayersRaisedTo).toBe(8)
    expect(res.initialMaxPlayers).toBe(4)
    expect(res.maxPlayersRestoredTo).toBe(4)
    expect(res.forceSaveSkippedSandbox).toBe(true)
    expect(res.presetApplied).toEqual(['boost_xp', 'boost_drop_rate', 'boost_mf'])
    expect(res.slowMoOn).toBe(true)
    expect(res.slowMoAfterReset).toBe(false)
    expect(res.lockedAfterReset).toBe(false)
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

  it('regression(sandbox-poison): rejected 400 fun_drop_boss (in town) and Classic fun_all_runes with enableSandbox:true never latch Sandbox Mode', async () => {
    const { server, adminUrl, authHeaders } = await bootServer('inline')
    const townSession = await joinFreshPlayer(server, 'rgsb1', 'TownSafeSorc', 'TownSafeRoom', 8)
    const classicFlow = createS2cSniffingFlow(server.url).flow
    try {
      // 1. fun_drop_boss while player is in town with enableSandbox:true -> 400 and sandbox stays false!
      const dropTown = await fetch(`${adminUrl}/admin/api/rooms/${townSession.gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          controlId: 'fun_drop_boss',
          opts: { boss: 'diablo' },
          confirmed: true,
          enableSandbox: true,
        }),
      })
      expect(dropTown.status).toBe(400)

      const ctrlAfterDrop = (await (
        await fetch(`${adminUrl}/admin/api/rooms/${townSession.gameId}/controls`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as { controls: { sandbox: boolean } }
      expect(ctrlAfterDrop.controls.sandbox).toBe(false)
      expect(server.listRooms().find((r) => r.gameId === townSession.gameId)?.sandbox).toBe(false)

      // ctrl_force_save must still persist .d2s because room was NOT poisoned into sandbox!
      const saveRes = (await (
        await fetch(`${adminUrl}/admin/api/rooms/${townSession.gameId}/controls/execute`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ controlId: 'ctrl_force_save' }),
        })
      ).json()) as { ok: boolean; metrics: { savedCount: number; skippedSandbox: boolean } }
      expect(saveRes.ok).toBe(true)
      expect(saveRes.metrics.skippedSandbox).toBe(false)
      expect(saveRes.metrics.savedCount).toBeGreaterThanOrEqual(1)

      // 2. Classic (!isExpansion) room rejecting fun_all_runes with enableSandbox:true -> 400 and sandbox stays false!
      await classicFlow.createAccount('rgsb2', 'SecretPass123!')
      await classicFlow.login('rgsb2', 'SecretPass123!')
      await classicFlow.enterRealm()
      await classicFlow.createCharacter({
        name: 'ClassicSafeSorc',
        classId: 1,
        expansion: false,
        hardcore: false,
        ladder: true,
      })
      await classicFlow.selectCharacter('ClassicSafeSorc')
      await classicFlow.createGame({ name: 'ClassicSafeRoom', difficulty: 0, maxPlayers: 8 })
      await classicFlow.joinGame('ClassicSafeRoom')
      await waitUntil(() => server.listRooms().some((r) => r.name === 'ClassicSafeRoom' && r.playerCount >= 1))
      const classicGameId = server.listRooms().find((r) => r.name === 'ClassicSafeRoom')!.gameId

      const runesRes = await fetch(`${adminUrl}/admin/api/rooms/${classicGameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          controlId: 'fun_all_runes',
          enabled: true,
          enableSandbox: true,
        }),
      })
      expect(runesRes.status).toBe(400)

      const ctrlAfterClassic = (await (
        await fetch(`${adminUrl}/admin/api/rooms/${classicGameId}/controls`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as { controls: { sandbox: boolean } }
      expect(ctrlAfterClassic.controls.sandbox).toBe(false)
      expect(server.listRooms().find((r) => r.gameId === classicGameId)?.sandbox).toBe(false)
    } finally {
      await classicFlow.close().catch(() => {})
      await townSession.flow.close().catch(() => {})
    }
  }, 30_000)

  it('regression(sandbox-gate & control-sync): invalid boost_xp value and non-sandbox ctrl_pause with enableSandbox:true never latch Sandbox Mode, and enabling sandbox on an unpaused room delivers /ws/game CONTROL (sandbox:true)', async () => {
    const { server, adminUrl, authHeaders } = await bootServer('inline')
    const session = await joinFreshPlayer(server, 'sbgate1', 'GateCheckSorc', 'GateCheckRoom', 8)
    const { gameId, controlFrames } = session

    try {
      // (a) Invalid boost_xp value (999) with enableSandbox:true -> 400 and leaves sandbox=false everywhere + .d2s saves working.
      const badXpRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'boost_xp', value: 999, enableSandbox: true }),
      })
      expect(badXpRes.status).toBe(400)
      expect((await server.getRoomControls(gameId)).sandbox).toBe(false)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.sandbox).toBe(false)

      let statUpdatedA = false
      const offStatA = session.adapter.onEvent((ev) => {
        if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 4) statUpdatedA = true
      })
      session.adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(() => statUpdatedA, 5_000, 20, 'step (a) AddStatPoint')
      offStatA()

      const saveARes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_force_save' }),
      })
      expect(saveARes.status).toBe(200)
      const saveABody = (await saveARes.json()) as {
        metrics: { savedCount: number; skippedSandbox: boolean }
      }
      expect(saveABody.metrics.skippedSandbox).toBe(false)
      expect(saveABody.metrics.savedCount).toBeGreaterThanOrEqual(1)
      await waitUntil(async () => {
        const rec = await server.storage.characters.get('GateCheckSorc')
        return rec !== null && !Buffer.from(rec.d2sBytes).equals(Buffer.from(session.preJoinD2s))
      }, 5_000, 25, 'step (a) .d2s persisted')
      const d2sAfterA = (await server.storage.characters.get('GateCheckSorc'))!.d2sBytes.slice()

      // (b) Non-sandbox ctrl_pause with enableSandbox:true -> 200 with sandbox:false, listRooms().sandbox===false, .d2s saves still work.
      const pauseRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true, enableSandbox: true }),
      })
      expect(pauseRes.status).toBe(200)
      const pauseBody = (await pauseRes.json()) as {
        ok: boolean
        snapshot: { paused: boolean; sandbox: boolean }
      }
      expect(pauseBody.ok).toBe(true)
      expect(pauseBody.snapshot.paused).toBe(true)
      expect(pauseBody.snapshot.sandbox).toBe(false)
      expect((await server.getRoomControls(gameId)).sandbox).toBe(false)
      expect(server.listRooms().find((r) => r.gameId === gameId)?.sandbox).toBe(false)

      // Unpause, spend another stat point, and verify .d2s still saves cleanly.
      const unpauseRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_pause', enabled: false }),
      })
      expect(unpauseRes.status).toBe(200)
      await waitUntil(() => session.adapter.lastControl?.paused === false, 3_000, 20, 'unpause CONTROL frame')

      let statUpdatedB = false
      const offStatB = session.adapter.onEvent((ev) => {
        if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 3) statUpdatedB = true
      })
      session.adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await waitUntil(() => statUpdatedB, 5_000, 20, 'step (b) AddStatPoint')
      offStatB()

      const saveBRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ controlId: 'ctrl_force_save' }),
      })
      expect(saveBRes.status).toBe(200)
      const saveBBody = (await saveBRes.json()) as {
        metrics: { savedCount: number; skippedSandbox: boolean }
      }
      expect(saveBBody.metrics.skippedSandbox).toBe(false)
      expect(saveBBody.metrics.savedCount).toBeGreaterThanOrEqual(1)
      await waitUntil(async () => {
        const rec = await server.storage.characters.get('GateCheckSorc')
        return rec !== null && !Buffer.from(rec.d2sBytes).equals(Buffer.from(d2sAfterA))
      }, 5_000, 25, 'step (b) .d2s persisted')

      // (c) Enabling Sandbox Mode on an unpaused room delivers an out-of-band /ws/game CONTROL frame (sandbox: true) to the connected game client!
      expect((await server.getRoomControls(gameId)).paused).toBe(false)
      controlFrames.length = 0
      const adapterControlEvents: RealmGameControlPayload[] = []
      const unsubCtrl = session.adapter.onControl?.((ev) => adapterControlEvents.push(ev))
      try {
        const enableSbRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/sandbox`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ enabled: true }),
        })
        expect(enableSbRes.status).toBe(200)
        const enableSbBody = (await enableSbRes.json()) as {
          ok: boolean
          snapshot: { paused: boolean; sandbox: boolean }
        }
        expect(enableSbBody.ok).toBe(true)
        expect(enableSbBody.snapshot.paused).toBe(false)
        expect(enableSbBody.snapshot.sandbox).toBe(true)
        expect(server.listRooms().find((r) => r.gameId === gameId)?.sandbox).toBe(true)

        await waitUntil(
          () =>
            controlFrames.some((f) => f.sandbox === true && f.paused === false) &&
            (adapterControlEvents.some((f) => f.sandbox === true && f.paused === false) ||
              (session.adapter.lastControl?.sandbox === true && session.adapter.lastControl?.paused === false)),
          3_000,
          20,
          'out-of-band /ws/game CONTROL (sandbox:true) frame on unpaused room',
        )
        expect(controlFrames.some((f) => f.sandbox === true && f.paused === false)).toBe(true)
        expect(session.adapter.lastControl?.sandbox).toBe(true)
        expect(session.adapter.lastControl?.paused).toBe(false)
      } finally {
        unsubCtrl?.()
      }
    } finally {
      await session.flow.leaveToLobby().catch(() => {})
      await session.flow.close().catch(() => {})
    }
  }, 30_000)
})
