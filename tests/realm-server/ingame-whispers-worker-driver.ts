/**
 * Real OS `node:worker_threads` integration driver for Issue #2207
 * (In-Game `/w` Cross-Room & Lobby Bidirectional Whisper Routing).
 *
 * Invoked via `./node_modules/.bin/tsx tests/realm-server/ingame-whispers-worker-driver.ts`
 * with `workerMode: 'thread'`, `maxWorkers: 2`, `maxGamesPerWorker: 1` so Room 1 and Room 2
 * execute on distinct OS worker threads sharing the 5-Act `SharedArrayBuffer` DRLG bundle,
 * exercising genuine cross-thread IPC:
 *   `C2S 0x15` -> `worker_threads` `postMessage` -> `WorkerScheduler` -> `GameManager` ->
 *   `ChatChannelService` -> `broadcast_chat` -> `S2C 0x26` / `/ws/chat`.
 */

import { resolve } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsS2cPacket,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  type ChatEvent,
  type GameServerAdapter,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import { startRealmServer, type RealmServerHandle } from '../../realm-server/index.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  waitUntil,
} from './daemon-test-helpers.ts'

const RESULT_PREFIX = 'INGAME_WHISPERS_WORKER_RESULT:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const TABLES = getDefault113cItemDataTables()

interface Decoded26 {
  readonly chatType: number
  readonly unitType: number
  readonly unitId: number
  readonly color: number
  readonly subType: number
  readonly from: string
  readonly text: string
}

interface ThreadWhisperClient {
  readonly flow: RealmOnlineFlow
  adapter: GameServerAdapter | null
  readonly events26: Decoded26[]
  readonly lobbyEvents: ChatEvent[]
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

function createSniffingClient(baseUrl: string): ThreadWhisperClient {
  const events26: Decoded26[] = []
  const lobbyEvents: ChatEvent[] = []

  const WebSocketCtor: RealmWebSocketCtor = class WhisperThreadSniffWs implements RealmWebSocketLike {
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
                  const raw = pkt.bytes
                  if (raw[0] === 0x26 && raw.byteLength >= 12) {
                    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
                    const decoded = decodeD2gsS2cPacket(raw, {
                      tables: TABLES,
                      encoding: 'gbk',
                      rttMs: 0,
                    })
                    if (decoded.type === 'Chat') {
                      events26.push({
                        chatType: raw[1]!,
                        unitType: raw[3]!,
                        unitId: dv.getUint32(4, true),
                        color: raw[8]!,
                        subType: raw[9]!,
                        from: decoded.from ?? '',
                        text: decoded.text,
                      })
                    }
                  }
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
    itemTables: TABLES,
    WebSocketCtor,
    requestTimeoutMs: 25_000,
    wsConnectTimeoutMs: 25_000,
    gameHandshakeTimeoutMs: 25_000,
  })
  flow.onChatEvent((ev) => {
    lobbyEvents.push(ev)
  })

  return {
    flow,
    adapter: null,
    events26,
    lobbyEvents,
  }
}

async function setupAccountAndChar(
  client: ThreadWhisperClient,
  account: string,
  charName: string,
  classId: 0 | 1 | 2 | 3 | 4 | 5 | 6,
  enterLobbyChat = false,
): Promise<void> {
  await client.flow.createAccount(account, 'SecretPass123!')
  await client.flow.login(account, 'SecretPass123!')
  await client.flow.enterRealm()
  await client.flow.createCharacter({
    name: charName,
    classId,
    expansion: true,
    hardcore: false,
    ladder: false,
  })
  await client.flow.selectCharacter(charName)
  if (enterLobbyChat) {
    await client.flow.enterChat()
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Worker driver assertion failed: ${msg}`)
  }
}

async function main(): Promise<void> {
  const dir = makeTempRealmDir('iw-thread-drv-')
  let server: RealmServerHandle | null = null
  const clients: ThreadWhisperClient[] = []

  try {
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'thread',
      maxWorkers: 2,
      maxGamesPerWorker: 1,
      tickIntervalMs: 40,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          chatWhisper: { maxRequests: 100, windowMs: 60_000, burst: 100 },
        },
      },
    })

    const isSharedArrayBuffer = server.sharedDrlg?.sharedBinBuffer instanceof SharedArrayBuffer

    const clientA = createSniffingClient(server.url)
    const clientObs = createSniffingClient(server.url)
    const clientB = createSniffingClient(server.url)
    const clientLobby = createSniffingClient(server.url)
    clients.push(clientA, clientObs, clientB, clientLobby)

    await setupAccountAndChar(clientA, 'wthreada', 'AlphaPal', 3)
    await setupAccountAndChar(clientObs, 'wthreadobs', 'ObsBarb', 4)
    await setupAccountAndChar(clientB, 'wthreadb', 'BetaSorc', 1)
    await setupAccountAndChar(clientLobby, 'wthreadlob', 'LobbyAma', 0, true)

    // Create Room 1 (Worker A) and Room 2 (Worker B)
    await clientA.flow.createGame({ name: 'WorkerRoomOne', difficulty: 0, maxPlayers: 8 })
    await clientB.flow.createGame({ name: 'WorkerRoomTwo', difficulty: 0, maxPlayers: 8 })

    clientA.adapter = await clientA.flow.joinGame('WorkerRoomOne')
    clientObs.adapter = await clientObs.flow.joinGame('WorkerRoomOne')
    clientB.adapter = await clientB.flow.joinGame('WorkerRoomTwo')

    await waitUntil(
      () =>
        server!.services.games.findPlayerGame('AlphaPal') !== null &&
        server!.services.games.findPlayerGame('ObsBarb') !== null &&
        server!.services.games.findPlayerGame('BetaSorc') !== null,
      15_000,
      25,
      'all 3 in-game characters entered across 2 worker threads',
    )

    const rooms = server.listRooms()
    const room1 = rooms.find((r) => r.name === 'WorkerRoomOne')
    const room2 = rooms.find((r) => r.name === 'WorkerRoomTwo')
    assert(room1 !== undefined && room2 !== undefined, 'both rooms must exist')
    assert(room1.workerId !== room2.workerId, `expected distinct workers, got ${room1.workerId} and ${room2.workerId}`)
    assert(
      room1.threadId > 0 && room2.threadId > 0 && room1.threadId !== room2.threadId,
      `expected distinct positive OS threadIds, got ${room1.threadId} and ${room2.threadId}`,
    )

    const obsBaseline = clientObs.events26.length

    // 1. Cross-worker slash whisper: Room 1 (Worker A) -> Room 2 (Worker B)
    clientA.adapter.send({ type: 'Chat', text: '/w BetaSorc hello across threads' })
    await waitUntil(
      () =>
        clientB.events26.some(
          (e) =>
            e.chatType === 0x02 &&
            e.color === 0x02 &&
            e.unitType === 0x02 &&
            e.from === 'AlphaPal' &&
            e.text === 'hello across threads',
        ) &&
        clientA.events26.some(
          (e) =>
            e.chatType === 0x06 &&
            e.color === 0x02 &&
            e.unitType === 0x02 &&
            e.from === 'BetaSorc' &&
            e.text === 'hello across threads',
        ),
      10_000,
      20,
      'cross-worker /w delivery & sender echo',
    )

    // 2. Cross-worker /r reply: Room 2 (Worker B) -> Room 1 (Worker A)
    clientB.adapter.send({ type: 'Chat', text: '/r loud and clear on worker 2' })
    await waitUntil(
      () =>
        clientA.events26.some(
          (e) =>
            e.chatType === 0x02 &&
            e.color === 0x02 &&
            e.from === 'BetaSorc' &&
            e.text === 'loud and clear on worker 2',
        ) &&
        clientB.events26.some(
          (e) =>
            e.chatType === 0x06 &&
            e.color === 0x02 &&
            e.from === 'AlphaPal' &&
            e.text === 'loud and clear on worker 2',
        ),
      10_000,
      20,
      'cross-worker /r reply & sender echo',
    )

    // 3. Structured C2S 0x15 (whisperTo='*wthreadb', chatType=0x02) across OS worker threads
    clientA.adapter.send({
      type: 'Chat',
      text: 'structured packet across workers',
      whisperTo: '*wthreadb',
    })
    await waitUntil(
      () =>
        clientB.events26.some(
          (e) =>
            e.chatType === 0x02 &&
            e.color === 0x02 &&
            e.from === 'AlphaPal' &&
            e.text === 'structured packet across workers',
        ) &&
        clientA.events26.some(
          (e) =>
            e.chatType === 0x06 &&
            e.color === 0x02 &&
            e.from === 'BetaSorc' &&
            e.text === 'structured packet across workers',
        ),
      10_000,
      20,
      'cross-worker structured C2S 0x15 delivery',
    )

    // 4. Bidirectional Worker A -> Lobby (/ws/chat) -> Lobby /r -> Worker A
    clientA.adapter.send({ type: 'Chat', text: '/w LobbyAma ping from thread 1' })
    await waitUntil(
      () =>
        clientLobby.lobbyEvents.some(
          (e) =>
            e.kind === 'whisper' &&
            e.eventId === 0x04 &&
            e.username === 'AlphaPal' &&
            e.text === 'ping from thread 1',
        ) &&
        clientA.events26.some(
          (e) =>
            e.chatType === 0x06 &&
            e.color === 0x02 &&
            e.from === 'LobbyAma' &&
            e.text === 'ping from thread 1',
        ),
      10_000,
      20,
      'in-game worker -> lobby /ws/chat whisper',
    )

    await clientLobby.flow.sendChat('/r pong from lobby back to worker 1')
    await waitUntil(
      () =>
        clientA.events26.some(
          (e) =>
            e.chatType === 0x02 &&
            e.color === 0x02 &&
            e.from === 'LobbyAma' &&
            e.text === 'pong from lobby back to worker 1',
        ) &&
        clientLobby.lobbyEvents.some(
          (e) =>
            e.kind === 'whisperSent' &&
            e.eventId === 0x0a &&
            e.username === 'AlphaPal' &&
            e.text === 'pong from lobby back to worker 1',
        ),
      10_000,
      20,
      'lobby /r -> in-game worker S2C 0x26 delivery',
    )

    // Brief settle window to prove Room 1 observer saw ZERO leaked whisper packets
    await new Promise<void>((r) => setTimeout(r, 150))
    const observerLeakedCount = clientObs.events26.slice(obsBaseline).length

    // 5. Normal public room chat (0x01) STILL broadcasts to Room 1 observer normally
    clientA.adapter.send({ type: 'Chat', text: 'public room hello on worker 1' })
    await waitUntil(
      () =>
        clientObs.events26.some(
          (e) => e.chatType === 0x01 && e.text === 'public room hello on worker 1',
        ),
      8_000,
      20,
      'normal public chat broadcast to Room 1 observer',
    )

    const status = server.getStatus()
    const result = {
      ok: true,
      isSharedArrayBuffer,
      workerIdA: room1.workerId,
      workerIdB: room2.workerId,
      threadIdA: room1.threadId,
      threadIdB: room2.threadId,
      observerLeakedCount,
      publicChatDelivered: clientObs.events26.some(
        (e) => e.chatType === 0x01 && e.text === 'public room hello on worker 1',
      ),
      crossWorkerSlashOk: true,
      crossWorkerReplyOk: true,
      crossWorkerStructuredOk: true,
      lobbyRoundTripOk: true,
      workerCrashCount: status.workerCrashCount,
      storageErrorCount: status.storageErrorCount,
    }

    for (const c of clients) {
      await c.flow.leaveToLobby().catch(() => {})
      await c.flow.close().catch(() => {})
    }
    clients.length = 0

    await server.close()
    server = null

    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
  } finally {
    for (const c of clients) {
      await c.flow.close().catch(() => {})
    }
    if (server !== null) {
      await server.close().catch(() => {})
    }
    removeTempRealmDir(dir)
  }
}

void main().catch((err: unknown) => {
  process.stderr.write(
    `ingame-whispers-worker-driver error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exit(1)
})
