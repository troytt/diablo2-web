/**
 * Real OS `node:worker_threads` driver for Issue #2200 `/ws/game` Session Resume.
 *
 * Spawned under `./node_modules/.bin/tsx` so `startRealmServer({ workerMode: 'thread' })`
 * runs a real OS worker thread shard with the shared 5-Act `SharedArrayBuffer` DRLG bundle,
 * exercising:
 * - In-game stat mutation (`AddStatPoint`)
 * - Abrupt TCP drop (`ws.terminate()` -> `1006`) entering server disconnect grace window
 * - S2C `0x26` room broadcasts emitted by the worker thread while client is disconnected
 * - Automatic client `RealmGameWsStream` `flags=0x01` HELLO resume with rotated `resumeToken`
 * - Gap-free monotonic S2C replay of all missed frames + post-resume C2S stat mutation
 * - Clean `leaveToLobby()` -> valid `.d2s` persistence & zero lingering locks/crashes.
 */

import { resolve } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import {
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type D2OnlineSessionLost,
  type RealmGameHelloS2c,
  type RealmGameResumeEvent,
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

const RESULT_PREFIX = 'SESSION_RESUME_WORKER_RESULT:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')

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

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

async function main(): Promise<void> {
  const dir = makeTempRealmDir('sr-thread-drv-')
  const server = await startRealmServer({
    host: '127.0.0.1',
    port: 0,
    tls: false,
    dataDir: dir,
    drlgBundleDir: DRLG_DIR,
    workerMode: 'thread',
    maxWorkers: 1,
    maxGamesPerWorker: 4,
    tickIntervalMs: 40,
    scryptParams: FAST_SCRYPT_PARAMS,
    logLevel: 'error',
    limits: {
      sessionResumeGraceMs: 10_000,
      maxResumeBufferFrames: 512,
      maxResumeBufferBytes: 512 * 1024,
    },
  })

  try {
    let activeGameWs: WebSocket | null = null
    let gameSocketCount = 0
    let reconnectGate: Promise<void> | null = null
    const helloS2cReplies: RealmGameHelloS2c[] = []
    const dataSeqs: number[] = []

    const WebSocketCtor: RealmWebSocketCtor = class GatedSniffWs implements RealmWebSocketLike {
      binaryType = 'arraybuffer'
      onopen: ((ev: unknown) => void) | null = null
      onmessage: ((ev: { readonly data: unknown }) => void) | null = null
      onerror: ((ev: unknown) => void) | null = null
      onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
      private ws: WebSocket | null = null
      private closedBeforeOpen = false

      constructor(url: string, protocols?: string | string[]) {
        const isGame = url.endsWith('/ws/game')
        if (isGame) {
          gameSocketCount++
        }
        const gate = isGame && gameSocketCount > 1 ? reconnectGate : null
        const attach = (): void => {
          if (this.closedBeforeOpen) return
          const sock = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
          this.ws = sock
          if (isGame) {
            activeGameWs = sock
          }
          sock.on('open', () => {
            this.onopen?.({})
          })
          sock.on('message', (data: RawData, isBinary: boolean) => {
            if (isBinary) {
              const bytes = rawDataToUint8(data)
              if (isGame) {
                try {
                  const frame = decodeRealmGameFrame(bytes)
                  if (frame.frameType === RealmGameFrameType.HELLO) {
                    const text = Buffer.from(
                      frame.payload.buffer,
                      frame.payload.byteOffset,
                      frame.payload.byteLength,
                    ).toString('utf8')
                    helloS2cReplies.push(JSON.parse(text) as RealmGameHelloS2c)
                  } else if (frame.frameType === RealmGameFrameType.DATA) {
                    dataSeqs.push(frame.seq)
                  }
                } catch {
                  // Ignore non-envelope bytes if any.
                }
              }
              const copy = new Uint8Array(bytes.byteLength)
              copy.set(bytes)
              this.onmessage?.({ data: copy.buffer })
            } else {
              this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
            }
          })
          sock.on('error', (err: Error) => {
            this.onerror?.(err)
          })
          sock.on('close', (code: number, reasonBuf: Buffer) => {
            this.onclose?.({ code, reason: reasonBuf.toString('utf8') })
          })
        }

        if (gate !== null) {
          void gate.then(() => attach())
        } else {
          attach()
        }
      }

      get readyState(): number {
        if (this.closedBeforeOpen) return WebSocket.CLOSED
        return this.ws !== null ? this.ws.readyState : WebSocket.CONNECTING
      }

      get bufferedAmount(): number {
        return this.ws !== null ? this.ws.bufferedAmount : 0
      }

      send(data: string | Uint8Array): void {
        if (this.ws === null) {
          throw new Error('WebSocket is not open yet')
        }
        this.ws.send(data)
      }

      close(code?: number, reason?: string): void {
        this.closedBeforeOpen = true
        if (
          this.ws !== null &&
          (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
        ) {
          if (code !== undefined) {
            this.ws.close(code, reason)
          } else {
            this.ws.close()
          }
        }
      }
    }

    const flow = createRealmOnlineFlow({
      baseUrl: server.url,
      WebSocketCtor,
      itemTables: getDefault113cItemDataTables(),
      requestTimeoutMs: 15_000,
      wsConnectTimeoutMs: 15_000,
      gameHandshakeTimeoutMs: 15_000,
      sessionResume: {
        enabled: true,
        maxAttempts: 3,
        retryDelaysMs: [50, 150, 300],
        ackThresholdFrames: 8,
        ackIntervalMs: 250,
      },
    })

    const resumeEvents: RealmGameResumeEvent[] = []
    const disconnectedEvents: D2OnlineSessionLost[] = []
    const lostEvents: D2OnlineSessionLost[] = []
    flow.onGameResume?.((ev) => resumeEvents.push(ev))
    flow.onGameDisconnected?.((ev) => disconnectedEvents.push(ev))
    flow.onSessionLost((ev) => lostEvents.push(ev))

    await flow.createAccount('srthread1', 'SecretPass123!')
    await flow.login('srthread1', 'SecretPass123!')
    await flow.enterRealm()
    await flow.createCharacter({
      name: 'ResumeThread',
      classId: 4,
      expansion: true,
      hardcore: false,
      ladder: true,
    })
    const seeded = await seedCharacterAttributes(server, 'ResumeThread', { statpts: 5 })
    await flow.selectCharacter('ResumeThread')
    await flow.createGame({ name: 'ThreadResume1', difficulty: 0, maxPlayers: 8 })
    const adapter = await flow.joinGame('ThreadResume1')

    await waitUntil(
      async () => (await server.storage.locks.getCharLock('ResumeThread'))?.state === 'ingame',
      10_000,
      25,
      'ingame lock',
    )
    await waitUntil(
      () => server.listRooms().some((r) => r.name === 'ThreadResume1' && r.playerCount >= 1),
      5_000,
      25,
      'room playerCount >= 1',
    )
    const room = server.listRooms().find((r) => r.name === 'ThreadResume1')!
    const gameId = room.gameId

    const chatTexts: string[] = []
    let latestStatPts = seeded.initialStatPts
    adapter.onEvent((ev) => {
      if (ev.type === 'Chat' && typeof ev.text === 'string') {
        chatTexts.push(ev.text)
      } else if (ev.type === 'StatSet' && ev.stat === 4) {
        latestStatPts = ev.value
      }
    })

    // 1. Pre-disconnect stat mutation on real OS worker thread.
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => latestStatPts === seeded.initialStatPts - 1, 5_000, 20, 'pre-drop stat mutation')

    // 2. Arm reconnect gate and terminate live TCP socket abnormally (1006).
    let releaseReconnect!: () => void
    reconnectGate = new Promise<void>((res) => {
      releaseReconnect = res
    })
    const firstSocket = activeGameWs
    if (firstSocket === null) {
      throw new Error('Expected active /ws/game socket before drop')
    }
    firstSocket.terminate()

    // 3. Verify server enters grace window without kicking or releasing ingame lock.
    await waitUntil(() => server.gameManager.graceClientCount === 1, 5_000, 20, 'graceClientCount === 1')
    const onlineDuringGrace = server.listOnlinePlayers().find((p) => p.charName === 'ResumeThread')
    const inGraceObserved = onlineDuringGrace?.inGrace === true && typeof onlineDuringGrace.disconnectedAt === 'number'
    const lockDuringGrace = (await server.storage.locks.getCharLock('ResumeThread'))?.state ?? null

    // 4. Broadcast 3 S2C 0x26 messages from worker thread while client is disconnected.
    const expectedMissed = ['THREAD_MISSED_1', 'THREAD_MISSED_2', 'THREAD_MISSED_3'] as const
    for (const msg of expectedMissed) {
      await server.broadcast({ scope: 'room', gameId, message: msg })
    }
    await sleep(160)

    // 5. Release reconnect gate -> client transparently resumes & replays all 3 missed messages.
    releaseReconnect()
    await waitUntil(
      () => expectedMissed.every((m) => chatTexts.includes(m)),
      10_000,
      25,
      'all 3 missed broadcasts replayed',
    )
    await waitUntil(() => server.gameManager.graceClientCount === 0, 5_000, 20, 'grace cleared after resume')

    const missedIndices = expectedMissed.map((m) => chatTexts.indexOf(m))
    const missedInExactOrder =
      missedIndices[0]! >= 0 &&
      missedIndices[1]! > missedIndices[0]! &&
      missedIndices[2]! > missedIndices[1]!

    // Verify strictly monotonic gap-free DATA seqs across disconnect + resume.
    let monotonicGapFree = dataSeqs.length > 0 && dataSeqs[0] === 1
    for (let i = 1; i < dataSeqs.length; i++) {
      if (dataSeqs[i] !== dataSeqs[i - 1]! + 1) {
        monotonicGapFree = false
        break
      }
    }

    // 6. Post-resume C2S stat mutation proves live gameplay continues seamlessly on real OS thread.
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => latestStatPts === seeded.initialStatPts - 2, 5_000, 20, 'post-resume stat mutation')

    // 7. Clean leave -> verify .d2s checksum, persisted +2 strength / -2 statpts, and 0 lingering locks.
    const flowStateBeforeLeave = flow.state
    await flow.leaveToLobby()
    await flow.close()
    await waitUntil(
      async () => (await server.storage.locks.getCharLock('ResumeThread')) === null,
      8_000,
      25,
      'character lock released',
    )

    const savedRec = await server.storage.characters.get('ResumeThread')
    if (savedRec === null) {
      throw new Error('Expected persisted character save after leave')
    }
    const checksumValid = verifyD2sChecksum(savedRec.d2sBytes)
    const decoded = readD2sSave113c(savedRec.d2sBytes, getDefault113cItemDataTables())
    const remainingLocks = await server.storage.locks.listLocks()
    const status = await server.refreshStatus()

    const firstHello = helloS2cReplies[0]
    const secondHello = helloS2cReplies[1]
    const initialToken = firstHello && firstHello.ok ? firstHello.resumeToken : undefined
    const rotatedToken = secondHello && secondHello.ok ? secondHello.resumeToken : undefined

    const result = {
      ok: true,
      threadId: room.threadId,
      hasFullDrlg: status.hasFullDrlg,
      inGraceObserved,
      lockDuringGrace,
      gameSocketCount,
      flowStateBeforeLeave,
      disconnectedCount: disconnectedEvents.length,
      lostCount: lostEvents.length,
      resumeEventKinds: resumeEvents.map((ev) => ev.kind),
      helloReplyCount: helloS2cReplies.length,
      secondHelloResumed: secondHello !== undefined && secondHello.ok && secondHello.resumed === true,
      tokenRotated:
        typeof initialToken === 'string' &&
        initialToken.length > 0 &&
        typeof rotatedToken === 'string' &&
        rotatedToken.length > 0 &&
        initialToken !== rotatedToken,
      missedInExactOrder,
      monotonicGapFree,
      dataSeqCount: dataSeqs.length,
      checksumValid,
      strengthDelta: decoded.attributes.strength - seeded.initialStrength,
      statPtsDelta: seeded.initialStatPts - decoded.attributes.statpts,
      remainingLockCount: remainingLocks.length,
      workerCrashCount: status.workerCrashCount,
      storageErrorCount: status.storageErrorCount,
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
