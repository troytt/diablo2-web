/**
 * Real OS `node:worker_threads` driver for Issue #2201 Room Controls & Sandbox Isolation.
 * Run under `./node_modules/.bin/tsx` so `startRealmServer({ workerMode: 'thread' })`
 * spawns a genuine worker thread shard sharing a `SharedArrayBuffer` DRLG bundle.
 */

import { resolve } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import { startRealmServer } from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const RESULT_PREFIX = 'ROOM_CONTROLS_WORKER_RESULT:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const ADMIN_TOKEN = 'worker-thread-room-controls-token-2201'

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength).slice()
  }
  return new Uint8Array(data.slice(0))
}

function createWsCtor(s2cPackets?: Uint8Array[]): RealmWebSocketCtor {
  return class SniffWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.framer = s2cPackets !== undefined && url.endsWith('/ws/game') ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null && s2cPackets !== undefined) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const pkt of this.framer.push(frame.payload)) {
                  s2cPackets.push(pkt.bytes.slice())
                }
              }
            } catch {
              // ignore non-DATA frames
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
      if (typeof data === 'string') this.ws.send(data)
      else if (ArrayBuffer.isView(data)) this.ws.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
      else this.ws.send(Buffer.from(data))
    }

    close(code?: number, reason?: string): void {
      this.ws.close(code, reason)
    }
  }
}

async function main(): Promise<void> {
  const dir = makeTempRealmDir('rc-thread-drv-')
  const s2cPackets: Uint8Array[] = []
  const server = await startRealmServer({
    host: '127.0.0.1',
    port: 0,
    tls: false,
    dataDir: dir,
    drlgBundleDir: DRLG_DIR,
    workerMode: 'thread',
    maxWorkers: 1,
    maxGamesPerWorker: 4,
    scryptParams: FAST_SCRYPT_PARAMS,
    logLevel: 'error',
    admin: {
      enabled: true,
      host: '127.0.0.1',
      port: 0,
      token: ADMIN_TOKEN,
    },
  })

  try {
    const flow = createRealmOnlineFlow({
      baseUrl: server.url,
      WebSocketCtor: createWsCtor(s2cPackets),
      itemTables: getDefault113cItemDataTables(),
    })
    await flow.createAccount('rcthread1', 'SecretPass123!')
    await flow.login('rcthread1', 'SecretPass123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'ThreadHero', classId: 1, expansion: true, hardcore: false, ladder: true })
    await seedCharacterAttributes(server, 'ThreadHero', { statpts: 5 })
    const preRec = await server.storage.characters.get('ThreadHero')
    const preD2s = preRec!.d2sBytes.slice()

    await flow.selectCharacter('ThreadHero')
    await flow.createGame({ name: 'ThreadCtrl1', difficulty: 0, maxPlayers: 4 })
    const adapter = await flow.joinGame('ThreadCtrl1')
    await waitUntil(async () => (await server.storage.locks.getCharLock('ThreadHero'))?.state === 'ingame', 10_000, 25)
    await waitUntil(() => server.listRooms().some((r) => r.name === 'ThreadCtrl1' && r.playerCount >= 1), 5_000, 25)
    const room = server.listRooms().find((r) => r.name === 'ThreadCtrl1')!
    const gameId = room.gameId
    const adminUrl = server.admin!.url
    const authHeaders = {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    }

    // 0. GET /controls -> all 55 supported controls
    const getInit = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    const initBody = (await getInit.json()) as {
      readonly controls: {
        readonly supportedControlIds: readonly string[]
        readonly maxPlayers: number
        readonly initialMaxPlayers: number
      }
    }

    // 1. ctrl_lock_room -> blocks join with 409 ROOM_LOCKED across real worker thread + directory sync
    const lockRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'ctrl_lock_room', enabled: true }),
    })
    const lockBody = (await lockRes.json()) as { readonly snapshot: { readonly locked: boolean } }

    const flow2 = createRealmOnlineFlow({
      baseUrl: server.url,
      WebSocketCtor: createWsCtor(),
      itemTables: getDefault113cItemDataTables(),
    })
    await flow2.createAccount('rcthread2', 'SecretPass123!')
    await flow2.login('rcthread2', 'SecretPass123!')
    await flow2.enterRealm()
    await flow2.createCharacter({ name: 'ThreadGuest', classId: 3, expansion: true, hardcore: false, ladder: true })
    await flow2.selectCharacter('ThreadGuest')

    let lockedJoinRejected = false
    try {
      await flow2.joinGame('ThreadCtrl1')
    } catch (err) {
      lockedJoinRejected = String(err).includes('locked') || String(err).includes('ROOM_LOCKED') || String(err).includes('409')
    }
    await flow2.close()

    // 2. ctrl_max_players: raise 4 -> 8
    const maxRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'ctrl_max_players', value: 8 }),
    })
    const maxBody = (await maxRes.json()) as { readonly snapshot: { readonly maxPlayers: number; readonly initialMaxPlayers: number } }

    // 3. Gold Rain with enableSandbox: true across real worker_threads IPC
    s2cPackets.length = 0
    const grRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'fun_gold_rain', enabled: true, durationSec: 60, enableSandbox: true }),
    })
    const grBody = (await grRes.json()) as { sandboxAutoEnabled: boolean; snapshot: { sandbox: boolean } }
    await waitUntil(() => s2cPackets.some((p) => p[0] === 0x9c && p[1] === 0x02), 5_000, 30)

    // 4. ctrl_force_save inside sandbox MUST skip .d2s writes!
    const forceSaveSbRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'ctrl_force_save' }),
    })
    const forceSaveSbBody = (await forceSaveSbRes.json()) as {
      readonly metrics: { readonly savedCount: number; readonly skippedSandbox: boolean }
    }

    // 5. Spend stat point in sandbox room
    let statUpdated = false
    const offStat = adapter.onEvent((ev) => {
      if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === 4) statUpdated = true
    })
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => statUpdated, 5_000, 20)
    offStat()

    // 6. Preset Weekend + SlowMo + Pause + All Cows + Kill All + Reset All
    const presetRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'preset_weekend', durationSec: 120 }),
    })
    const presetBody = (await presetRes.json()) as { readonly metrics: { readonly applied: readonly string[] } }

    const slowRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'fun_slowmo', enabled: true }),
    })
    const slowBody = (await slowRes.json()) as { readonly snapshot: { readonly slowMo: boolean } }

    const pRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'ctrl_pause', enabled: true }),
    })
    const cowsRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'fun_all_cows', enabled: true }),
    })
    const killRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ controlId: 'ctrl_kill_all', opts: { scope: 'all', triggerDrops: true }, confirmed: true }),
    })
    const resetRes = await fetch(`${adminUrl}/admin/api/rooms/${gameId}/controls/reset`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ confirmed: true }),
    })
    const resetBody = (await resetRes.json()) as {
      readonly snapshot: {
        readonly sandbox: boolean
        readonly paused: boolean
        readonly locked: boolean
        readonly slowMo: boolean
        readonly maxPlayers: number
        readonly initialMaxPlayers: number
        readonly active: Record<string, unknown>
      }
    }

    await flow.leaveToLobby()
    await flow.close()
    await waitUntil(async () => (await server.storage.locks.getCharLock('ThreadHero')) === null, 8_000, 30)
    const postRec = await server.storage.characters.get('ThreadHero')
    const d2sUnchanged = postRec !== null && Buffer.from(postRec.d2sBytes).equals(Buffer.from(preD2s))

    const result = {
      ok: true,
      threadId: room.threadId,
      supportedCount: initBody.controls.supportedControlIds.length,
      lockedOn: lockBody.snapshot.locked,
      lockedJoinRejected,
      maxPlayersRaisedTo: maxBody.snapshot.maxPlayers,
      maxPlayersRestoredTo: resetBody.snapshot.maxPlayers,
      initialMaxPlayers: resetBody.snapshot.initialMaxPlayers,
      forceSaveSkippedSandbox: forceSaveSbBody.metrics.skippedSandbox && forceSaveSbBody.metrics.savedCount === 0,
      presetApplied: presetBody.metrics.applied,
      slowMoOn: slowBody.snapshot.slowMo,
      slowMoAfterReset: resetBody.snapshot.slowMo,
      lockedAfterReset: resetBody.snapshot.locked,
      sandboxAutoEnabled: grBody.sandboxAutoEnabled,
      sandboxLatched: grBody.snapshot.sandbox && resetBody.snapshot.sandbox,
      pauseStatus: pRes.status,
      cowsStatus: cowsRes.status,
      killStatus: killRes.status,
      resetStatus: resetRes.status,
      pausedAfterReset: resetBody.snapshot.paused,
      activeCountAfterReset: Object.keys(resetBody.snapshot.active).length,
      d2sUnchanged,
    }
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
  } finally {
    await server.close().catch(() => {})
    removeTempRealmDir(dir)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
