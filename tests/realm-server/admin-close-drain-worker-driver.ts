/**
 * Real OS `node:worker_threads` driver for Issue #2202 Admin Force-Close Room & Server Drain Mode.
 *
 * Run under `./node_modules/.bin/tsx` so `startRealmServer({ workerMode: 'thread' })` spawns
 * genuine OS worker threads (distinct positive `threadId`s sharing a `SharedArrayBuffer` DRLG)
 * and exercises real `MessagePort` IPC for:
 *   1. Force-closing a normal room with `S2C 0x26` broadcast + dirty `.d2s` persistence + lock release
 *   2. Force-closing a sandbox room with `.d2s` bit-for-bit untouched (`savedPlayers: 0`) + lock release
 *   3. Drain countdown auto-close across a real OS worker thread + `503 SERVER_DRAINING` persistence
 *   4. Worker crash (`forceCrashWorkerForTest`) racing with `forceCloseRoom` cleanly releasing locks
 */

import { resolve } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  readD2sSave113c,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { startRealmServer, type RealmServerHandle } from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const RESULT_PREFIX = 'ADMIN_CLOSE_DRAIN_WORKER_RESULT:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const ADMIN_TOKEN = 'worker-thread-close-drain-token-2202'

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

function parseS2c0x26Message(pkt: Uint8Array): {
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

interface SniffedEvent {
  readonly kind: 's2c_0x26' | 'close'
  readonly text?: string
  readonly code?: number
  readonly reason?: string
}

function createOrderSniffingFlow(baseUrl: string): {
  readonly flow: RealmOnlineFlow
  readonly events: SniffedEvent[]
  readonly s2cPackets: Uint8Array[]
} {
  const events: SniffedEvent[] = []
  const s2cPackets: Uint8Array[] = []
  const WebSocketCtor: RealmWebSocketCtor = class SniffWs implements RealmWebSocketLike {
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
                  const parsed = parseS2c0x26Message(copyPkt)
                  if (parsed !== null) {
                    events.push({ kind: 's2c_0x26', text: parsed.message })
                  }
                }
              }
            } catch {
              // ignore non-DATA teardown chunks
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

    send(data: string | ArrayBuffer | ArrayBufferView): void {
      if (typeof data === 'string') this.ws.send(data)
      else if (ArrayBuffer.isView(data)) {
        this.ws.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
      } else {
        this.ws.send(Buffer.from(data))
      }
    }

    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close(code, reason)
      }
    }
  }

  const flow = createRealmOnlineFlow({
    baseUrl,
    WebSocketCtor,
    itemTables: getDefault113cItemDataTables(),
    requestTimeoutMs: 20_000,
    wsConnectTimeoutMs: 20_000,
    gameHandshakeTimeoutMs: 20_000,
  })
  return { flow, events, s2cPackets }
}

async function spendOneStrength(
  server: RealmServerHandle,
  charName: string,
  adapter: {
    send(cmd: { readonly type: 'AddStatPoint'; readonly statId: number; readonly count: number }): void
    onEvent(cb: (ev: ServerEvent) => void): () => void
  },
  expectedStatPts: number,
): Promise<void> {
  await waitUntil(
    async () => (await server.storage.locks.getCharLock(charName))?.state === 'ingame',
    10_000,
    25,
    `${charName} ingame`,
  )
  let updated = false
  const off = adapter.onEvent((ev) => {
    if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === expectedStatPts) {
      updated = true
    }
  })
  try {
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => updated, 8_000, 20, `${charName} statpts=${expectedStatPts}`)
  } finally {
    off()
  }
}

async function main(): Promise<void> {
  const dir = makeTempRealmDir('d2realm-cd-worker-')
  const tables = getDefault113cItemDataTables()
  const openFlows: RealmOnlineFlow[] = []
  let server: RealmServerHandle | null = null

  try {
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'thread',
      maxWorkers: 2,
      maxGamesPerWorker: 2,
      workerCrashRespawnDelayMs: 30,
      allowTestFaultInjection: true,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    })

    const adminUrl = server.admin!.url
    const authHeaders = {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    }

    // ── 1. Normal room force-close across real OS worker_threads IPC ──
    const norm = createOrderSniffingFlow(server.url)
    openFlows.push(norm.flow)
    await norm.flow.createAccount('cdnorm1', 'SecretPass123!')
    await norm.flow.login('cdnorm1', 'SecretPass123!')
    await norm.flow.enterRealm()
    await norm.flow.createCharacter({ name: 'ThreadNorm', classId: 4 })
    const normSeed = await seedCharacterAttributes(server, 'ThreadNorm', { statpts: 5 })
    await norm.flow.selectCharacter('ThreadNorm')
    await norm.flow.createGame({ name: 'ThreadNormRoom', difficulty: 0 })
    const normAdapter = await norm.flow.joinGame('ThreadNormRoom')
    await spendOneStrength(server, 'ThreadNorm', normAdapter, normSeed.initialStatPts - 1)

    const normRoom = server.listRooms().find((r) => r.name === 'ThreadNormRoom')!
    const normThreadId = normRoom.threadId

    const normCloseRes = await fetch(`${adminUrl}/admin/api/rooms/${normRoom.gameId}/close`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        reason: 'Worker thread force close',
        broadcast: 'WorkerThreadClosingNow',
      }),
    })
    const normCloseBody = (await normCloseRes.json()) as {
      readonly ok: boolean
      readonly closed: boolean
      readonly sandbox: boolean
      readonly kickedPlayers: number
      readonly savedPlayers: number
      readonly saveFailures: number
      readonly broadcastSent: boolean
      readonly broadcastRecipients: number
    }
    // Check save & lock IMMEDIATELY upon HTTP 200 resolving!
    const normLockAfterClose = await server.storage.locks.getCharLock('ThreadNorm')
    const normSavedRec = await server.storage.characters.get('ThreadNorm')
    const normDecoded = readD2sSave113c(normSavedRec!.d2sBytes, tables)
    await waitUntil(() => norm.events.some((e) => e.kind === 'close'), 5_000, 20, 'norm WS close')
    const bcIdx = norm.events.findIndex(
      (e) => e.kind === 's2c_0x26' && e.text === 'WorkerThreadClosingNow',
    )
    const closeIdx = norm.events.findIndex((e) => e.kind === 'close')
    const normBroadcastBeforeClose = bcIdx >= 0 && closeIdx > bcIdx
    const normRoomGone = !server.listRooms().some((r) => r.gameId === normRoom.gameId)

    // ── 2. Sandbox room force-close across real OS worker_threads IPC ──
    const sb = createOrderSniffingFlow(server.url)
    openFlows.push(sb.flow)
    await sb.flow.createAccount('cdsand1', 'SecretPass123!')
    await sb.flow.login('cdsand1', 'SecretPass123!')
    await sb.flow.enterRealm()
    await sb.flow.createCharacter({ name: 'ThreadSand', classId: 1 })
    const sbSeed = await seedCharacterAttributes(server, 'ThreadSand', { statpts: 5 })
    const sbPreD2s = (await server.storage.characters.get('ThreadSand'))!.d2sBytes.slice()
    await sb.flow.selectCharacter('ThreadSand')
    await sb.flow.createGame({ name: 'ThreadSandRoom', difficulty: 0 })
    const sbAdapter = await sb.flow.joinGame('ThreadSandRoom')
    await waitUntil(
      async () => (await server!.storage.locks.getCharLock('ThreadSand'))?.state === 'ingame',
      10_000,
      25,
    )
    const sbRoom = server.listRooms().find((r) => r.name === 'ThreadSandRoom')!
    const sbEnableRes = await fetch(`${adminUrl}/admin/api/rooms/${sbRoom.gameId}/controls/sandbox`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ enabled: true }),
    })
    if (sbEnableRes.status !== 200) {
      throw new Error(`Failed to enable sandbox on worker thread: status=${sbEnableRes.status}`)
    }
    await spendOneStrength(server, 'ThreadSand', sbAdapter, sbSeed.initialStatPts - 1)

    const sbCloseRes = await fetch(`${adminUrl}/admin/api/rooms/${sbRoom.gameId}/close`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'Sandbox cleanup' }),
    })
    const sbCloseBody = (await sbCloseRes.json()) as {
      readonly ok: boolean
      readonly sandbox: boolean
      readonly kickedPlayers: number
      readonly savedPlayers: number
    }
    const sbLockAfterClose = await server.storage.locks.getCharLock('ThreadSand')
    const sbPostD2s = (await server.storage.characters.get('ThreadSand'))!.d2sBytes
    const sbD2sUnchanged = Buffer.from(sbPostD2s).equals(Buffer.from(sbPreD2s))

    // ── 3. Drain countdown auto-close across real OS worker_threads IPC ──
    const dr = createOrderSniffingFlow(server.url)
    openFlows.push(dr.flow)
    await dr.flow.createAccount('cddrain1', 'SecretPass123!')
    await dr.flow.login('cddrain1', 'SecretPass123!')
    await dr.flow.enterRealm()
    await dr.flow.createCharacter({ name: 'ThreadDrain', classId: 3 })
    const drSeed = await seedCharacterAttributes(server, 'ThreadDrain', { statpts: 5 })
    await dr.flow.selectCharacter('ThreadDrain')
    await dr.flow.createGame({ name: 'ThreadDrainRoom', difficulty: 0 })
    const drAdapter = await dr.flow.joinGame('ThreadDrainRoom')
    await spendOneStrength(server, 'ThreadDrain', drAdapter, drSeed.initialStatPts - 1)

    // Mint an HTTP token to assert POST /api/v1/games -> 503 SERVER_DRAINING.
    const probeLoginRes = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cddrain1', password: 'SecretPass123!' }),
    })
    const probeToken = ((await probeLoginRes.json()) as { readonly sessionToken: string }).sessionToken

    const drainRes = await fetch(`${adminUrl}/admin/api/drain`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        enabled: true,
        reason: 'Worker drain countdown',
        timeoutSec: 0.3,
        broadcast: true,
      }),
    })
    if (drainRes.status !== 200) {
      throw new Error(`Drain enable failed: status=${drainRes.status}`)
    }
    const createWhileDraining = await fetch(`${server.url}/api/v1/games`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${probeToken}`,
      },
      body: JSON.stringify({ name: 'BlockedThreadRoom', charName: 'ThreadDrain' }),
    })
    const createWhileDrainingBody = (await createWhileDraining.json()) as { readonly code: string }

    // Wait for drain countdown auto-close to complete!
    await waitUntil(
      () => {
        const st = server!.getStatus()
        return st.drain.expiredAt !== null && !st.drain.autoClosing && st.activeGames === 0
      },
      10_000,
      30,
      'drain countdown auto-close on worker thread',
    )
    const statusAfterDrain = server.getStatus()
    const drLockAfterDrain = await server.storage.locks.getCharLock('ThreadDrain')
    const drSavedRec = await server.storage.characters.get('ThreadDrain')
    const drDecoded = readD2sSave113c(drSavedRec!.d2sBytes, tables)

    // Disable drain so we can run the worker-crash-during-force-close check.
    const cancelDrainRes = await fetch(`${adminUrl}/admin/api/drain`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ enabled: false }),
    })
    if (cancelDrainRes.status !== 200) {
      throw new Error(`Drain cancel failed: status=${cancelDrainRes.status}`)
    }

    // ── 4. Worker crash racing with forceCloseRoom ──
    const cr = createOrderSniffingFlow(server.url)
    openFlows.push(cr.flow)
    await cr.flow.createAccount('cdcrash1', 'SecretPass123!')
    await cr.flow.login('cdcrash1', 'SecretPass123!')
    await cr.flow.enterRealm()
    await cr.flow.createCharacter({ name: 'ThreadCrash', classId: 2 })
    await cr.flow.selectCharacter('ThreadCrash')
    await cr.flow.createGame({ name: 'ThreadCrashRoom', difficulty: 0 })
    await cr.flow.joinGame('ThreadCrashRoom')
    await waitUntil(
      async () => (await server!.storage.locks.getCharLock('ThreadCrash'))?.state === 'ingame',
      10_000,
      25,
    )
    const crashRoom = server.listRooms().find((r) => r.name === 'ThreadCrashRoom')!
    const crashWorkerId = crashRoom.workerId

    const [crashForceRes] = await Promise.allSettled([
      fetch(`${adminUrl}/admin/api/rooms/${crashRoom.gameId}/close`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reason: 'Crash race close' }),
      }),
      server.forceCrashWorkerForTest(crashWorkerId, 42),
    ])
    const crashHttpStatus =
      crashForceRes.status === 'fulfilled' ? crashForceRes.value.status : -1

    await waitUntil(
      async () =>
        (await server!.storage.locks.getCharLock('ThreadCrash')) === null &&
        !server!.listRooms().some((r) => r.gameId === crashRoom.gameId),
      10_000,
      30,
      'crash-race lock release and room removal',
    )
    const allLocksAtEnd = await server.storage.locks.listLocks()

    const result = {
      ok: true,
      normThreadId,
      normCloseStatus: normCloseRes.status,
      normClosed: normCloseBody.closed,
      normKicked: normCloseBody.kickedPlayers,
      normSaved: normCloseBody.savedPlayers,
      normSaveFailures: normCloseBody.saveFailures,
      normBroadcastSent: normCloseBody.broadcastSent,
      normBroadcastRecipients: normCloseBody.broadcastRecipients,
      normBroadcastBeforeClose,
      normStrengthDelta: normDecoded.attributes.strength - normSeed.initialStrength,
      normStatPtsAfter: normDecoded.attributes.statpts,
      normLockReleasedImmediate: normLockAfterClose === null,
      normRoomGone,
      sbCloseStatus: sbCloseRes.status,
      sbSandbox: sbCloseBody.sandbox,
      sbKicked: sbCloseBody.kickedPlayers,
      sbSaved: sbCloseBody.savedPlayers,
      sbLockReleasedImmediate: sbLockAfterClose === null,
      sbD2sUnchanged,
      createWhileDrainingStatus: createWhileDraining.status,
      createWhileDrainingCode: createWhileDrainingBody.code,
      drainStillEnabledAfterExpiry: statusAfterDrain.draining && statusAfterDrain.drain.enabled,
      drainExpiredAtSet: statusAfterDrain.drain.expiredAt !== null,
      drainAutoClosedRooms: statusAfterDrain.drain.autoClosedRooms,
      drStrengthDelta: drDecoded.attributes.strength - drSeed.initialStrength,
      drLockReleased: drLockAfterDrain === null,
      crashRaceHttpStatus: crashHttpStatus,
      remainingLocksAtEnd: allLocksAtEnd.length,
    }
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
  } finally {
    for (const f of openFlows) {
      await f.close().catch(() => {})
    }
    if (server !== null) {
      await server.close().catch(() => {})
    }
    removeTempRealmDir(dir)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
