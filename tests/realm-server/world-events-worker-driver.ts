/**
 * Real OS `node:worker_threads` integration driver for Issue #2203 Cross-Room Battle.net
 * World Events (SoJ counter, anti-buyback guard, DClone SuperUnique replacement, sandbox
 * isolation, worker-crash resilience, and restart persistence parity).
 *
 * Invoked via `./node_modules/.bin/tsx tests/realm-server/world-events-worker-driver.ts`
 * with `workerMode: 'thread'`, `maxWorkers: 2`, `maxGamesPerWorker: 1` so Room A and Room B
 * execute on distinct OS worker threads sharing the 5-Act `SharedArrayBuffer` DRLG bundle.
 */

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import type { LevelView } from '../../src/client/map/level-view.ts'
import type { MapService } from '../../src/client/map/map-service.ts'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsS2cPacket,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type GameServerAdapter,
  type ItemData,
  type ItemDataTables,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  startRealmServer,
  type RealmServerHandle,
  type WorldEventsStatusSnapshot,
} from '../../realm-server/index.ts'
import { loadMapServiceFromDir } from '../../tools/lib/node-map-loader.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  waitUntil,
} from './daemon-test-helpers.ts'

const RESULT_PREFIX = 'WORLD_EVENTS_WORKER_RESULT:'
const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const DCLONE_SAVE_PATH = resolve(
  process.cwd(),
  'tests',
  'fixtures',
  'oracle',
  'saves',
  'k9',
  'k9-uber-pal-dclone.d2s',
)
const ADMIN_TOKEN = 'worker-thread-world-events-token-2203'
const TABLES: ItemDataTables = getDefault113cItemDataTables()

interface DecodedEvent5A {
  readonly eventType: number
  readonly color: number
  readonly arg: number
  readonly rawLength: number
}

interface DecodedEvent26 {
  readonly chatType: number
  readonly color: number
  readonly from: string
  readonly text: string
}

interface TrackedUnit {
  readonly id: number
  readonly classId: number
  x: number
  y: number
}

interface TrackedRing {
  readonly id: number
  readonly code: string
  readonly quality: number
  readonly uniqueItemId: number | undefined
}

interface WorldEventClient {
  readonly flow: RealmOnlineFlow
  adapter: GameServerAdapter | null
  readonly s2cPackets: Uint8Array[]
  readonly events5A: DecodedEvent5A[]
  readonly events26: DecodedEvent26[]
  readonly npcsById: Map<number, TrackedUnit>
  readonly objectsById: Map<number, TrackedUnit>
  readonly inventoryRings: Map<number, TrackedRing>
  readonly shopAddedItems: Array<TrackedRing & { readonly action: number }>
  readonly transactions: Array<{ readonly result: number; readonly flag: number; readonly itemId: number; readonly gold: number }>
  readonly waypointMenus: Array<{ readonly unitId: number; readonly open: readonly number[] }>
  readonly seenMonsterClasses: Set<number>
  readonly revealedAreas: Set<number>
  npcInfoCount: number
  wantsInteractCount: number
  selfId: number
  selfX: number
  selfY: number
  areaId: number
  act: number
  mapSeed: number
  difficulty: 0 | 1 | 2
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

function createSniffingClient(baseUrl: string): WorldEventClient {
  const s2cPackets: Uint8Array[] = []
  const events5A: DecodedEvent5A[] = []
  const events26: DecodedEvent26[] = []
  const npcsById = new Map<number, TrackedUnit>()
  const objectsById = new Map<number, TrackedUnit>()
  const inventoryRings = new Map<number, TrackedRing>()
  const shopAddedItems: Array<TrackedRing & { readonly action: number }> = []
  const transactions: Array<{ readonly result: number; readonly flag: number; readonly itemId: number; readonly gold: number }> = []
  const waypointMenus: Array<{ readonly unitId: number; readonly open: readonly number[] }> = []
  const seenMonsterClasses = new Set<number>()
  const revealedAreas = new Set<number>()

  const WebSocketCtor: RealmWebSocketCtor = class WorldEventsSniffWs implements RealmWebSocketLike {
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
                  const raw = pkt.bytes.slice()
                  s2cPackets.push(raw)
                  if (raw[0] === 0x5a && raw.byteLength === 40) {
                    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
                    events5A.push({
                      eventType: raw[1]!,
                      color: raw[2]!,
                      arg: dv.getUint32(3, true),
                      rawLength: raw.byteLength,
                    })
                  } else if (raw[0] === 0x26 && raw.byteLength >= 12) {
                    const decoded = decodeD2gsS2cPacket(raw, {
                      tables: TABLES,
                      encoding: 'gbk',
                      rttMs: 0,
                    })
                    if (decoded.type === 'Chat') {
                      events26.push({
                        chatType: raw[1]!,
                        color: raw[8]!,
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

  return {
    flow,
    adapter: null,
    s2cPackets,
    events5A,
    events26,
    npcsById,
    objectsById,
    inventoryRings,
    shopAddedItems,
    transactions,
    waypointMenus,
    seenMonsterClasses,
    revealedAreas,
    npcInfoCount: 0,
    wantsInteractCount: 0,
    selfId: 0,
    selfX: 0,
    selfY: 0,
    areaId: 0,
    act: 0,
    mapSeed: 0,
    difficulty: 0,
  }
}

function attachClientTracker(client: WorldEventClient, adapter: GameServerAdapter, charName: string): void {
  client.adapter = adapter
  adapter.onEvent((ev: ServerEvent) => {
    if (ev.type === 'GameLogonAck') {
      if (ev.playerUnitId > 0) client.selfId = ev.playerUnitId
      if (ev.mapSeed > 0) client.mapSeed = ev.mapSeed
      client.difficulty = ev.difficulty
      if (ev.act !== undefined) client.act = ev.act
      if (ev.areaId !== undefined && ev.areaId > 0) client.areaId = ev.areaId
    } else if (ev.type === 'LoadAct') {
      client.act = ev.act
      if (ev.mapSeed > 0) client.mapSeed = ev.mapSeed
      if (ev.areaId > 0) {
        client.areaId = ev.areaId
        client.revealedAreas.add(ev.areaId)
      }
    } else if (ev.type === 'RoomReveal') {
      if (ev.areaId > 0) {
        client.revealedAreas.add(ev.areaId)
        client.areaId = ev.areaId
      }
    } else if (ev.type === 'PlayerAssign') {
      const nm = ev.charName ?? ev.name
      if (nm === charName) {
        if (client.selfId === 0) client.selfId = ev.unitId
        if (ev.unitId === client.selfId && ev.x > 0 && ev.y > 0) {
          client.selfX = ev.x
          client.selfY = ev.y
        }
        if (ev.areaId !== undefined && ev.areaId > 0) client.areaId = ev.areaId
      }
    } else if (ev.type === 'UnitReassign') {
      const uid = ev.id ?? ev.unitId ?? 0
      const nx = ev.at?.x ?? ev.x ?? 0
      const ny = ev.at?.y ?? ev.y ?? 0
      if (uid === client.selfId && (ev.unitType === 'player' || ev.unitType === 0)) {
        if (nx > 0 && ny > 0) {
          client.selfX = nx
          client.selfY = ny
        }
        if (ev.areaId !== undefined && ev.areaId > 0) client.areaId = ev.areaId
      } else if (ev.unitType === 'monster' || ev.unitType === 1) {
        const u = client.npcsById.get(uid)
        if (u !== undefined && nx > 0 && ny > 0) {
          u.x = nx
          u.y = ny
        }
      }
    } else if (ev.type === 'UnitMove') {
      const targetId = ev.id ?? ev.unitId
      const targetType = ev.unitType
      if (targetId === client.selfId && (targetType === 'player' || targetType === 0)) {
        const cx = ev.from?.x
        const cy = ev.from?.y
        if (cx !== undefined && cx > 0) client.selfX = cx
        if (cy !== undefined && cy > 0) client.selfY = cy
      } else if (targetId !== undefined && (targetType === 'monster' || targetType === 1)) {
        const nx = ev.to?.x ?? ev.x
        const ny = ev.to?.y ?? ev.y
        const u = client.npcsById.get(targetId)
        if (u !== undefined && nx !== undefined && ny !== undefined) {
          u.x = nx
          u.y = ny
        }
      }
    } else if (ev.type === 'WalkVerify') {
      if (ev.x > 0 && ev.y > 0) {
        client.selfX = ev.x
        client.selfY = ev.y
      }
    } else if (ev.type === 'LifeMana') {
      if (ev.at !== undefined && ev.at.x > 0 && ev.at.y > 0) {
        client.selfX = ev.at.x
        client.selfY = ev.at.y
      }
    } else if (ev.type === 'UnitAssign') {
      const u = ev.unit
      const uType = u.unitType ?? ev.unitType
      const uId = u.id ?? ev.unitId ?? 0
      const cls = Number(u.classId ?? ev.classId ?? 0)
      const ux = u.x ?? ev.x ?? 0
      const uy = u.y ?? ev.y ?? 0
      if (uType === 'monster' || uType === 1 || ev.source === 0xac) {
        client.npcsById.set(uId, { id: uId, classId: cls, x: ux, y: uy })
        client.seenMonsterClasses.add(cls)
      } else if (uType === 'object' || uType === 2 || ev.source === 0x51) {
        client.objectsById.set(uId, { id: uId, classId: cls, x: ux, y: uy })
      } else if ((uType === 'player' || uType === 0) && u.name === charName) {
        if (client.selfId === 0) client.selfId = uId
        if (uId === client.selfId && ux > 0 && uy > 0) {
          client.selfX = ux
          client.selfY = uy
        }
      }
    } else if (ev.type === 'ItemEvent') {
      const item = ev.item as ItemData | undefined
      const code = (item?.code ?? ev.code ?? '').trim()
      const actionNum = typeof ev.action === 'number' ? ev.action : -1
      const itemId = Number(item?.itemId ?? item?.id ?? ev.itemId ?? 0)
      const quality = Number(item?.quality ?? ev.quality ?? 0)
      const uniqueItemId = item?.uniqueItemId
      if (actionNum === 0x05) {
        client.inventoryRings.delete(itemId)
      } else if (actionNum === 0x0b || ev.container === 'shop') {
        client.shopAddedItems.push({
          id: itemId,
          code,
          quality,
          uniqueItemId,
          action: actionNum,
        })
      } else if (ev.container === 'inventory' && code === 'rin') {
        client.inventoryRings.set(itemId, {
          id: itemId,
          code,
          quality,
          uniqueItemId,
        })
      }
    } else if (ev.type === 'NpcTransaction') {
      client.transactions.push({
        result: ev.result,
        flag: ev.flag,
        itemId: ev.itemId,
        gold: ev.gold,
      })
    } else if (ev.type === 'NpcInfo' || (ev.type === 'Npc' && ev.kind === 'info')) {
      client.npcInfoCount++
    } else if (ev.type === 'Npc' && ev.kind === 'wantsInteract') {
      client.wantsInteractCount++
    } else if (ev.type === 'WaypointMenu') {
      client.waypointMenus.push({ unitId: ev.unitId, open: ev.open })
    }
  })
}

async function seedDclonePaladin(
  server: RealmServerHandle,
  charName: string,
  opts: { readonly sojCount: number; readonly difficulty: 0 | 1 | 2 },
): Promise<void> {
  const baseRaw = new Uint8Array(readFileSync(DCLONE_SAVE_PATH))
  const decoded = readD2sSave113c(baseRaw, TABLES)
  const sojTemplate = decoded.items.find(
    (it) => it.location === 0 && it.code.trim() === 'rin' && it.quality === 7 && it.uniqueItemId === 122,
  )
  if (sojTemplate === undefined) {
    throw new Error('Missing Stone of Jordan (#122) in k9-uber-pal-dclone.d2s fixture')
  }
  const nonInventoryItems = decoded.items.filter((it) => it.location !== 0)
  const rings: ItemData[] = []
  let nextId = 7000
  for (let i = 0; i < opts.sojCount; i++) {
    const id = nextId++
    rings.push({
      ...sojTemplate,
      id: id as ItemData['id'],
      itemId: id as ItemData['id'],
      location: 0,
      container: 'inventory',
      storePage: 1,
      storagePage: 1,
      x: i,
      y: 0,
      gridX: i,
      gridY: 0,
    })
  }
  const patched = writeD2sSave113c(
    {
      ...decoded,
      name: charName,
      statusFlags: 0x20,
      progression: 15,
      activeDifficulty: opts.difficulty,
      activeAct: 0,
      items: [...nonInventoryItems, ...rings],
    },
    TABLES,
  )
  await server.services.characters.importD2s(charName, patched, { reason: 'admin_import' })
}

function bfsPath(
  view: LevelView,
  startWorldX: number,
  startWorldY: number,
  goalWorldX: number,
  goalWorldY: number,
): Array<{ readonly x: number; readonly y: number }> {
  const w = view.subWidth
  const h = view.subHeight
  const ox = view.subOriginX
  const oy = view.subOriginY
  const clamp = (v: number, hi: number): number => Math.max(0, Math.min(hi - 1, Math.round(v)))

  const findWalkableNear = (gx: number, gy: number): { readonly x: number; readonly y: number } => {
    const cx = clamp(gx, w)
    const cy = clamp(gy, h)
    if (view.walkable[cy * w + cx] !== 0) return { x: cx, y: cy }
    for (let r = 1; r <= 12; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = cx + dx
          const ny = cy + dy
          if (nx >= 0 && ny >= 0 && nx < w && ny < h && view.walkable[ny * w + nx] !== 0) {
            return { x: nx, y: ny }
          }
        }
      }
    }
    return { x: cx, y: cy }
  }

  const start = findWalkableNear(startWorldX - ox, startWorldY - oy)
  const goal = findWalkableNear(goalWorldX - ox, goalWorldY - oy)
  const total = w * h
  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]
  const hasClearance = (cx: number, cy: number, rad: number): boolean => {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const nx = cx + dx
        const ny = cy + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || view.walkable[ny * w + nx] === 0) {
          return false
        }
      }
    }
    return true
  }

  let bestPath: Array<{ readonly x: number; readonly y: number }> | null = null
  for (const rad of [2, 1, 0]) {
    const canStep = (x: number, y: number): boolean => {
      if (x < 0 || y < 0 || x >= w || y >= h || view.walkable[y * w + x] === 0) return false
      if (rad === 0) return true
      if (Math.abs(x - start.x) <= rad + 1 && Math.abs(y - start.y) <= rad + 1) return true
      if (Math.abs(x - goal.x) <= rad + 1 && Math.abs(y - goal.y) <= rad + 1) return true
      return hasClearance(x, y, rad)
    }
    const parent = new Int32Array(total).fill(-1)
    const queue = new Int32Array(total)
    const sIdx = start.y * w + start.x
    const gIdx = goal.y * w + goal.x
    parent[sIdx] = sIdx
    let head = 0
    let tail = 0
    queue[tail++] = sIdx
    let found = false
    let bestIdx = sIdx
    let bestDist2 = (goal.x - start.x) ** 2 + (goal.y - start.y) ** 2

    while (head < tail) {
      const cur = queue[head++]!
      if (cur === gIdx) {
        bestIdx = gIdx
        found = true
        break
      }
      const cx = cur % w
      const cy = (cur / w) | 0
      for (let d = 0; d < dirs.length; d++) {
        const dx = dirs[d]![0]
        const dy = dirs[d]![1]
        const nx = cx + dx
        const ny = cy + dy
        if (!canStep(nx, ny)) continue
        if (dx !== 0 && dy !== 0 && (!canStep(cx + dx, cy) || !canStep(cx, cy + dy))) continue
        const ni = ny * w + nx
        if (parent[ni] !== -1) continue
        parent[ni] = cur
        const d2 = (goal.x - nx) ** 2 + (goal.y - ny) ** 2
        if (d2 < bestDist2) {
          bestDist2 = d2
          bestIdx = ni
        }
        queue[tail++] = ni
      }
    }

    const raw: Array<{ readonly x: number; readonly y: number }> = []
    let cur = bestIdx
    let guard = 0
    while (cur !== sIdx && cur >= 0 && guard++ < total) {
      raw.push({ x: ox + (cur % w), y: oy + ((cur / w) | 0) })
      cur = parent[cur]!
    }
    raw.reverse()
    if (raw.length > 0) {
      const sampled: Array<{ readonly x: number; readonly y: number }> = []
      for (let i = 0; i < raw.length; i += 6) {
        sampled.push(raw[i]!)
      }
      const last = raw[raw.length - 1]!
      if (sampled[sampled.length - 1] !== last) sampled.push(last)
      bestPath = sampled
    }
    if (found) break
  }
  return bestPath ?? [{ x: ox + goal.x, y: oy + goal.y }]
}

async function walkToTarget(
  client: WorldEventClient,
  mapService: MapService,
  areaId: number,
  actZeroBased: number,
  targetX: number,
  targetY: number,
  opts: { readonly stopDist: number; readonly timeoutMs: number; readonly stopWhen?: () => boolean },
): Promise<void> {
  const adapter = client.adapter!
  const view = mapService.loadAct({
    act: actZeroBased,
    seed: client.mapSeed,
    difficulty: client.difficulty,
    areaId,
    revealMode: 'all',
  })
  if (view === null) {
    throw new Error(`Unable to build LevelView for act=${actZeroBased} area=${areaId}`)
  }
  let path = bfsPath(view, client.selfX, client.selfY, targetX, targetY)
  let wpIdx = 0
  let stepCount = 0
  let lastProgressX = client.selfX
  let lastProgressY = client.selfY
  let lastProgressAt = Date.now()
  let nudgeCount = 0
  const deadline = Date.now() + opts.timeoutMs
  while (Date.now() < deadline) {
    if (opts.stopWhen?.() === true) return
    if (Math.hypot(targetX - client.selfX, targetY - client.selfY) <= opts.stopDist) return
    while (
      wpIdx < path.length - 1 &&
      Math.hypot(path[wpIdx]!.x - client.selfX, path[wpIdx]!.y - client.selfY) <= 5
    ) {
      wpIdx++
    }
    const now = Date.now()
    if (Math.hypot(client.selfX - lastProgressX, client.selfY - lastProgressY) >= 1.5) {
      lastProgressX = client.selfX
      lastProgressY = client.selfY
      lastProgressAt = now
    } else if (now - lastProgressAt >= 800) {
      const angle = (nudgeCount % 8) * (Math.PI / 4)
      nudgeCount++
      adapter.send({
        type: 'RunToLocation',
        x: Math.round(client.selfX + Math.cos(angle) * 6),
        y: Math.round(client.selfY + Math.sin(angle) * 6),
      })
      if (client.selfId > 0) {
        adapter.send({ type: 'RequestEntityUpdate', unitType: 0, unitId: client.selfId })
      }
      await new Promise<void>((r) => setTimeout(r, 220))
      path = bfsPath(view, client.selfX, client.selfY, targetX, targetY)
      wpIdx = 0
      lastProgressX = client.selfX
      lastProgressY = client.selfY
      lastProgressAt = Date.now()
      continue
    }
    const wp = path[wpIdx] ?? { x: targetX, y: targetY }
    adapter.send({ type: 'RunToLocation', x: wp.x, y: wp.y })
    if (stepCount % 2 === 0 && client.selfId > 0) {
      adapter.send({ type: 'RequestEntityUpdate', unitType: 0, unitId: client.selfId })
    }
    stepCount++
    await new Promise<void>((r) => setTimeout(r, 100))
  }
}

async function sellOneSojOverWire(
  client: WorldEventClient,
  mapService: MapService,
): Promise<{ readonly soldItemId: number; readonly shopAddedSoj: boolean }> {
  const adapter = client.adapter!
  await waitUntil(
    () =>
      client.selfX > 0 &&
      client.mapSeed > 0 &&
      Array.from(client.npcsById.values()).some((n) => n.classId === 148 || n.classId === 154) &&
      Array.from(client.inventoryRings.values()).some((r) => r.quality === 7 && r.uniqueItemId === 122),
    10_000,
    25,
    'vendor NPC and SoJ ring assigned',
  )
  const npc =
    Array.from(client.npcsById.values()).find((n) => n.classId === 148) ??
    Array.from(client.npcsById.values()).find((n) => n.classId === 154)!
  const soj = Array.from(client.inventoryRings.values()).find(
    (r) => r.quality === 7 && r.uniqueItemId === 122,
  )!

  await walkToTarget(client, mapService, 1, 0, npc.x, npc.y, { stopDist: 4, timeoutMs: 12_000 })
  if (Math.hypot(npc.x - client.selfX, npc.y - client.selfY) > 5) {
    await walkToTarget(client, mapService, 1, 0, npc.x, npc.y, { stopDist: 4, timeoutMs: 6_000 })
  }

  const wantsBefore = client.wantsInteractCount
  const infoBefore = client.npcInfoCount
  const interactDeadline = Date.now() + 8_000
  while (
    Date.now() < interactDeadline &&
    client.wantsInteractCount <= wantsBefore &&
    client.npcInfoCount <= infoBefore
  ) {
    adapter.send({ type: 'InteractEntity', targetType: 'monster', targetId: npc.id })
    await new Promise<void>((r) => setTimeout(r, 150))
  }
  if (client.wantsInteractCount <= wantsBefore && client.npcInfoCount <= infoBefore) {
    throw new Error(
      `Timed out waiting for S2C 0x8A/0x27 (self=${client.selfX},${client.selfY} npc=${npc.x},${npc.y})`,
    )
  }

  const shopBefore = client.shopAddedItems.length
  adapter.send({ type: 'NpcInit', target: { unitType: 'monster', id: npc.id } })
  await waitUntil(() => client.npcInfoCount > infoBefore, 5_000, 25, 'S2C 0x27 NpcInfo after NpcInit')
  adapter.send({ type: 'NpcOpenTrade', npcId: npc.id })
  await waitUntil(() => client.shopAddedItems.length > shopBefore, 8_000, 25, 'vendor shop fill')

  const shopCursorAfterOpen = client.shopAddedItems.length
  const txBefore = client.transactions.length
  adapter.send({
    type: 'NpcSell',
    npcId: npc.id,
    itemId: soj.id,
    itemMode: 0,
    cost: 0,
  })
  await waitUntil(
    () => client.transactions.length > txBefore && !client.inventoryRings.has(soj.id),
    8_000,
    25,
    'SoJ C2S 0x33 sell completion',
  )
  await new Promise<void>((r) => setTimeout(r, 120))

  const addedAfterSell = client.shopAddedItems.slice(shopCursorAfterOpen)
  const shopAddedSoj = addedAfterSell.some(
    (it) => it.code === 'rin' && it.quality === 7 && it.uniqueItemId === 122,
  )
  adapter.send({ type: 'NpcCancel', target: { unitType: 'monster', id: npc.id } })
  return { soldItemId: soj.id, shopAddedSoj }
}

async function encounterSuperUniqueInFrigidHighlands(
  client: WorldEventClient,
  mapService: MapService,
): Promise<boolean> {
  const adapter = client.adapter!
  await waitUntil(
    () =>
      client.selfX > 0 &&
      client.mapSeed > 0 &&
      Array.from(client.objectsById.values()).some((o) => o.classId === 119),
    10_000,
    25,
    'Act 1 Waypoint object 119 assigned',
  )
  const wpObj = Array.from(client.objectsById.values()).find((o) => o.classId === 119)!
  await walkToTarget(client, mapService, 1, 0, wpObj.x, wpObj.y, { stopDist: 2.5, timeoutMs: 12_000 })

  const wpMenuBefore = client.waypointMenus.length
  const interactDeadline = Date.now() + 8_000
  while (Date.now() < interactDeadline && client.waypointMenus.length <= wpMenuBefore) {
    adapter.send({ type: 'InteractEntity', targetType: 'object', targetId: wpObj.id })
    await new Promise<void>((r) => setTimeout(r, 180))
  }
  if (client.waypointMenus.length <= wpMenuBefore) {
    throw new Error('Timed out waiting for S2C 0x63 WaypointMenu')
  }

  client.revealedAreas.delete(111)
  adapter.send({ type: 'WaypointGo', waypointId: wpObj.id, destAreaId: 111 })
  await waitUntil(() => client.revealedAreas.has(111), 12_000, 30, 'arrive Frigid Highlands L111')
  client.areaId = 111
  if (client.selfId > 0) {
    adapter.send({ type: 'RequestEntityUpdate', unitType: 0, unitId: client.selfId })
  }
  await new Promise<void>((r) => setTimeout(r, 120))

  if (client.seenMonsterClasses.has(333)) return true

  const view111 = mapService.loadAct({
    act: 4,
    seed: client.mapSeed,
    difficulty: client.difficulty,
    areaId: 111,
    revealMode: 'all',
  })
  if (view111 === null) {
    throw new Error('Unable to build LevelView for Frigid Highlands L111')
  }
  const landmarks = [...view111.landmarks].sort((a, b) => {
    const da = Math.hypot(view111.subOriginX + a.subX - client.selfX, view111.subOriginY + a.subY - client.selfY)
    const db = Math.hypot(view111.subOriginX + b.subX - client.selfX, view111.subOriginY + b.subY - client.selfY)
    return da - db
  })
  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i]!
    const targetX = view111.subOriginX + lm.subX
    const targetY = view111.subOriginY + lm.subY
    await walkToTarget(client, mapService, 111, 4, targetX, targetY, {
      stopDist: 8,
      timeoutMs: 15_000,
      stopWhen: () => client.seenMonsterClasses.has(333),
    })
    if (client.seenMonsterClasses.has(333)) return true
  }
  return client.seenMonsterClasses.has(333)
}

async function main(): Promise<void> {
  const dir = makeTempRealmDir('we-thread-drv-')
  const mapService = await loadMapServiceFromDir(DRLG_DIR)
  let server: RealmServerHandle | null = null
  let server2: RealmServerHandle | null = null
  let clientA: WorldEventClient | null = null
  let clientB: WorldEventClient | null = null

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
      workerCrashRespawnDelayMs: 40,
      allowTestFaultInjection: true,
      enableBattleNetEvents: true,
      worldEvents: {
        scope: 'mode_ladder',
        sojThresholdMin: 1,
        sojThresholdMax: 1,
        emitS2c0x26Notice: true,
        allowMultipleWalksPerGame: false,
      },
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    })

    const isSharedArrayBuffer = server.sharedDrlg?.sharedBinBuffer instanceof SharedArrayBuffer
    const adminUrl = server.admin!.url
    const authHeaders = {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    }

    clientA = createSniffingClient(server.url)
    clientB = createSniffingClient(server.url)

    await clientA.flow.createAccount('weworker1', 'SecretPass123!')
    await clientA.flow.login('weworker1', 'SecretPass123!')
    await clientA.flow.enterRealm()
    await clientA.flow.createCharacter({
      name: 'SojSellerNm',
      classId: 3,
      expansion: true,
      hardcore: false,
      ladder: false,
    })
    await seedDclonePaladin(server, 'SojSellerNm', { sojCount: 2, difficulty: 1 })
    await clientA.flow.selectCharacter('SojSellerNm')

    await clientB.flow.createAccount('weworker2', 'SecretPass123!')
    await clientB.flow.login('weworker2', 'SecretPass123!')
    await clientB.flow.enterRealm()
    await clientB.flow.createCharacter({
      name: 'DcloneHunter',
      classId: 3,
      expansion: true,
      hardcore: false,
      ladder: false,
    })
    await seedDclonePaladin(server, 'DcloneHunter', { sojCount: 0, difficulty: 2 })
    await clientB.flow.selectCharacter('DcloneHunter')

    // Room A: Nightmare Expansion (Worker 0); Room B: Hell Expansion (Worker 1)
    await clientA.flow.createGame({ name: 'NmSellerRoom', difficulty: 1, maxPlayers: 8 })
    await clientB.flow.createGame({ name: 'HellHunterRoom', difficulty: 2, maxPlayers: 8 })

    const adapterA = await clientA.flow.joinGame('NmSellerRoom')
    attachClientTracker(clientA, adapterA, 'SojSellerNm')
    const adapterB = await clientB.flow.joinGame('HellHunterRoom')
    attachClientTracker(clientB, adapterB, 'DcloneHunter')

    await waitUntil(async () => {
      const lA = await server!.storage.locks.getCharLock('SojSellerNm')
      const lB = await server!.storage.locks.getCharLock('DcloneHunter')
      return lA?.state === 'ingame' && lB?.state === 'ingame'
    }, 15_000, 25, 'both characters ingame')

    const rooms = server.listRooms()
    const roomA = rooms.find((r) => r.name === 'NmSellerRoom')!
    const roomB = rooms.find((r) => r.name === 'HellHunterRoom')!

    // Scenario 1: Room A (NM Exp, Worker 0) sells SoJ -> reaches threshold=1 -> Room B (Hell Exp, Worker 1) walks & spawns 333!
    const sell1 = await sellOneSojOverWire(clientA, mapService)

    await waitUntil(
      () =>
        clientA!.events5A.some((e) => e.eventType === 0x11 && e.arg === 1) &&
        clientA!.events26.some((e) => e.text === '1 Stones of Jordan Sold to Merchants') &&
        clientB!.events5A.some((e) => e.eventType === 0x11 && e.arg === 1) &&
        clientB!.events5A.some((e) => e.eventType === 0x12 && e.arg === 0) &&
        clientB!.events26.some((e) => e.text === '1 Stones of Jordan Sold to Merchants') &&
        clientB!.events26.some((e) => e.text === 'Diablo Walks the Earth'),
      10_000,
      25,
      'cross-worker S2C 0x5A + 0x26 delivery',
    )

    const roomAReceivedWalk = clientA.events5A.some((e) => e.eventType === 0x12)
    const dcloneSpawnedInRoomB = await encounterSuperUniqueInFrigidHighlands(clientB, mapService)

    // Scenario 2: Sandbox isolation on Worker 0 -> selling SoJ #2 in sandbox Room A produces ZERO counter/broadcast mutation!
    const sbRes = await fetch(`${adminUrl}/admin/api/rooms/${roomA.gameId}/controls/sandbox`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ enabled: true }),
    })
    if (sbRes.status !== 200) {
      throw new Error(`Expected 200 latching sandbox on Room A, got ${sbRes.status}`)
    }

    const weFilePath = join(dir, 'meta', 'world-events.json')
    const fileBeforeSandboxSell = readFileSync(weFilePath, 'utf8')
    const roomB5aBeforeSandbox = clientB.events5A.length
    const roomB26BeforeSandbox = clientB.events26.length

    await sellOneSojOverWire(clientA, mapService)
    await new Promise<void>((r) => setTimeout(r, 300))

    const fileAfterSandboxSell = readFileSync(weFilePath, 'utf8')
    const sandboxMutatedFile = fileAfterSandboxSell !== fileBeforeSandboxSell
    const sandboxLeakedToRoomB =
      clientB.events5A.length > roomB5aBeforeSandbox ||
      clientB.events26.length > roomB26BeforeSandbox

    // Scenario 3: Crash Worker 0 -> trigger DClone bucket-wide -> Worker 1 Room B STILL receives DClone walk & disk stays valid!
    await server.forceCrashWorkerForTest(roomA.workerId, 42)
    await waitUntil(
      () => !server!.listRooms().some((r) => r.gameId === roomA.gameId),
      10_000,
      25,
      'crashed Room A removed',
    )

    const roomBWalk5aBeforeCrashTrigger = clientB.events5A.filter((e) => e.eventType === 0x12).length
    const triggerAfterCrashRes = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ bucket: 'sc_exp_nonladder', force: true, reason: 'post-crash-fanout' }),
    })
    const triggerAfterCrashBody = (await triggerAfterCrashRes.json()) as {
      readonly ok: boolean
      readonly triggeredRooms: number
    }

    await waitUntil(
      () => clientB!.events5A.filter((e) => e.eventType === 0x12).length > roomBWalk5aBeforeCrashTrigger,
      8_000,
      25,
      'Room B post-crash DClone trigger delivery',
    )

    await clientB.flow.leaveToLobby().catch(() => {})
    await clientB.flow.close().catch(() => {})
    await clientA.flow.close().catch(() => {})
    clientA = null
    clientB = null

    await server.close()
    server = null

    // Scenario 4: Full server restart on same dataDir reloads persisted sojCount, nextThreshold, walkCount!
    server2 = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'thread',
      maxWorkers: 1,
      maxGamesPerWorker: 2,
      enableBattleNetEvents: true,
      worldEvents: {
        scope: 'mode_ladder',
        sojThresholdMin: 1,
        sojThresholdMax: 1,
      },
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'error',
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    })
    const statusRes = await fetch(`${server2.admin!.url}/admin/api/world-events`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    const statusBody = (await statusRes.json()) as WorldEventsStatusSnapshot & { readonly ok: boolean }
    const reloadedBucket = statusBody.buckets.find((b) => b.bucket === 'sc_exp_nonladder')!

    const result = {
      ok: true,
      isSharedArrayBuffer,
      workerIdA: roomA.workerId,
      workerIdB: roomB.workerId,
      threadIdA: roomA.threadId,
      threadIdB: roomB.threadId,
      antiBuybackShopAddedSoj: sell1.shopAddedSoj,
      roomAReceivedWalk,
      dcloneSpawnedInRoomB,
      sandboxMutatedFile,
      sandboxLeakedToRoomB,
      postCrashTriggerStatus: triggerAfterCrashRes.status,
      postCrashTriggeredRooms: triggerAfterCrashBody.triggeredRooms,
      reloadedStatus: statusRes.status,
      reloadedSojCount: reloadedBucket.sojCount,
      reloadedNextThreshold: reloadedBucket.nextThreshold,
      reloadedWalkCount: reloadedBucket.walkCount,
    }
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
  } finally {
    if (clientA !== null) await clientA.flow.close().catch(() => {})
    if (clientB !== null) await clientB.flow.close().catch(() => {})
    if (server !== null) await server.close().catch(() => {})
    if (server2 !== null) await server2.close().catch(() => {})
    removeTempRealmDir(dir)
  }
}

void main().catch((err: unknown) => {
  process.stderr.write(
    `world-events-worker-driver error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exit(1)
})
