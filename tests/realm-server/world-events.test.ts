/**
 * Comprehensive black-box acceptance, persistence, security, and cross-worker tests for
 * Issue #2203 — RealmServer Cross-Room Battle.net World Events (SoJ Counter & DClone Trigger).
 *
 * Covers every requirement in SPEC_2203.md §9:
 * 1. Strict `enableBattleNetEvents: false` opt-in gate, config & CLI validation (`file < env < CLI`),
 *    stock 1.13c vendor buyback parity when disabled, 409 WORLD_EVENTS_DISABLED & 503 SERVER_DOWN.
 * 2. Atomic `FileWorldEventStore` persistence (`0o600`, zero `.tmp.*`, zero PII/secrets),
 *    restart continuity (including rollover near `MAX_WORLD_EVENT_SOJ_COUNT` with
 *    `nextThreshold > 1_000_000_000`), scope-switch preservation, corrupt JSON quarantine,
 *    symlink/non-regular fail-closed `STORAGE_ERROR` without quarantine/overwrite, FIFO queue
 *    non-poisoning, and zero lost consumed SoJs across `forceCloseRoom` / shutdown.
 * 3. Authentic `C2S 0x33` SoJ sales across rooms, anti-buyback regression (`C2S 0x32` blocked),
 *    failed sell / non-SoJ `#120` / Classic / difficulty / bucket isolation (`mode_ladder` &
 *    `global`), `emitS2c0x26Notice: false`, real Hell SuperUnique -> `333:diabloclone` one-shot
 *    replacement, `allowMultipleWalksPerGame`, and `force: true` re-arming.
 * 4. Sandbox room isolation (Issue #2201 + #2203): sandbox SoJ sales never mutate live buckets
 *    or disk, live broadcasts skip sandbox rooms, and explicit sandbox `trigger-dclone` rejects
 *    `resetThreshold: true` (`400`) and never mutates live bucket state.
 * 5. Admin HTTP API auth, security headers, full validation & error matrix (`400`/`401`/`404`/
 *    `409 ROOM_CLOSING`), single-walk-per-call on multi-interval `+300`, fsynced audit JSONL,
 *    and concurrent `Promise.all` serialization.
 * 6. Real OS `node:worker_threads` cross-worker subprocess driver (`world-events-worker-driver.ts`).
 */

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import type { LevelView } from '../../src/client/map/level-view.ts'
import type { MapService } from '../../src/client/map/map-service.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../src/server/common/unit.ts'
import { MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c } from '../../src/server/game/k2-w12b1-113c.ts'
import { hasBattleNetNoResellSoj113c } from '../../src/server/game/pandemonium-world-event-113c.ts'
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
  D2gsKernelBridge113c,
  type CharacterStore,
  type RealmStorage,
} from '../../src/server-host/index.ts'
import {
  ADMIN_SECURITY_HEADERS,
  FileWorldEventStore,
  MAX_WORLD_EVENT_NEXT_THRESHOLD,
  MAX_WORLD_EVENT_SOJ_COUNT,
  WorldEventManager,
  createRealmLogger,
  loadRealmServerConfigFromCli,
  resolveRealmServerConfig,
  startAdminServer,
  startRealmServer,
  type AdminAuditEntry,
  type AdminServerHandle,
  type RealmLogEntry,
  type RealmServerHandle,
  type WorldEventsStatusSnapshot,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import { loadMapServiceFromDir } from '../../tools/lib/node-map-loader.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  spawnWithGroupTimeout,
  waitUntil,
} from './daemon-test-helpers.ts'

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
const ADMIN_TOKEN = 'test-world-events-admin-secret-token-2203-e7c4a1'
const TABLES: ItemDataTables = getDefault113cItemDataTables()

interface Decoded5A {
  readonly eventType: number
  readonly color: number
  readonly arg: number
  readonly rawLength: number
}

interface Decoded26 {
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

interface SniffedClient {
  readonly flow: RealmOnlineFlow
  adapter: GameServerAdapter | null
  readonly s2cPackets: Uint8Array[]
  readonly events5A: Decoded5A[]
  readonly events26: Decoded26[]
  readonly npcsById: Map<number, TrackedUnit>
  readonly objectsById: Map<number, TrackedUnit>
  readonly inventoryRings: Map<number, TrackedRing>
  readonly ownedRings: Map<number, TrackedRing>
  readonly shopAddedItems: Array<TrackedRing & { readonly action: number }>
  readonly transactions: Array<{
    readonly result: number
    readonly flag: number
    readonly itemId: number
    readonly gold: number
  }>
  readonly waypointMenus: Array<{ readonly unitId: number; readonly open: readonly number[] }>
  readonly seenMonstersByArea: Map<number, Set<number>>
  readonly seenMonsterIdsByClass: Map<number, Set<number>>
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

let cachedMapService: MapService | null = null
let cachedDcloneRaw: Uint8Array | null = null

function getDcloneSaveRaw(): Uint8Array {
  if (cachedDcloneRaw === null) {
    cachedDcloneRaw = new Uint8Array(readFileSync(DCLONE_SAVE_PATH))
  }
  return cachedDcloneRaw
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

function createSniffedClient(baseUrl: string): SniffedClient {
  const s2cPackets: Uint8Array[] = []
  const events5A: Decoded5A[] = []
  const events26: Decoded26[] = []
  const npcsById = new Map<number, TrackedUnit>()
  const objectsById = new Map<number, TrackedUnit>()
  const inventoryRings = new Map<number, TrackedRing>()
  const ownedRings = new Map<number, TrackedRing>()
  const shopAddedItems: Array<TrackedRing & { readonly action: number }> = []
  const transactions: Array<{
    readonly result: number
    readonly flag: number
    readonly itemId: number
    readonly gold: number
  }> = []
  const waypointMenus: Array<{ readonly unitId: number; readonly open: readonly number[] }> = []
  const seenMonstersByArea = new Map<number, Set<number>>()
  const seenMonsterIdsByClass = new Map<number, Set<number>>()
  const revealedAreas = new Set<number>()

  const WebSocketCtor: RealmWebSocketCtor = class WorldEventTestWs implements RealmWebSocketLike {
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
                    const dec = decodeD2gsS2cPacket(raw, {
                      tables: TABLES,
                      encoding: 'gbk',
                      rttMs: 0,
                    })
                    if (dec.type === 'Chat') {
                      events26.push({
                        chatType: raw[1]!,
                        color: raw[8]!,
                        from: dec.from ?? '',
                        text: dec.text,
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
    requestTimeoutMs: 20_000,
    wsConnectTimeoutMs: 20_000,
    gameHandshakeTimeoutMs: 20_000,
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
    ownedRings,
    shopAddedItems,
    transactions,
    waypointMenus,
    seenMonstersByArea,
    seenMonsterIdsByClass,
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

function attachTracker(client: SniffedClient, adapter: GameServerAdapter, charName: string): void {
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
        const curArea = ev.areaId ?? client.areaId
        let set = client.seenMonstersByArea.get(curArea)
        if (set === undefined) {
          set = new Set<number>()
          client.seenMonstersByArea.set(curArea, set)
        }
        set.add(cls)
        let byCls = client.seenMonsterIdsByClass.get(cls)
        if (byCls === undefined) {
          byCls = new Set<number>()
          client.seenMonsterIdsByClass.set(cls, byCls)
        }
        byCls.add(uId)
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
        client.ownedRings.delete(itemId)
      } else if (actionNum === 0x0b || ev.container === 'shop') {
        client.shopAddedItems.push({
          id: itemId,
          code,
          quality,
          uniqueItemId,
          action: actionNum,
        })
      } else if (code === 'rin') {
        const tracked: TrackedRing = { id: itemId, code, quality, uniqueItemId }
        if (ev.container === 'inventory') {
          client.inventoryRings.set(itemId, tracked)
        }
        if (
          ev.container === 'inventory' ||
          ev.container === 'equipment' ||
          ev.container === 'cursor'
        ) {
          client.ownedRings.set(itemId, tracked)
        }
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

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  const lines = readFileSync(auditPath, 'utf8').split('\n')
  const out: AdminAuditEntry[] = []
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (trimmed.length === 0) continue
    out.push(JSON.parse(trimmed) as AdminAuditEntry)
  }
  return out
}

function assertSecurityHeaders(res: Response): void {
  expect(res.headers.get('content-security-policy')).toBe(
    ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
  )
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.get('x-frame-options')).toBe('DENY')
}

async function seedWorldEventCharacter(
  server: RealmServerHandle,
  charName: string,
  opts: {
    readonly expansion: boolean
    readonly hardcore: boolean
    readonly ladder: boolean
    readonly difficulty: 0 | 1 | 2
    readonly ringUniqueIds: readonly number[]
  },
): Promise<void> {
  const dcloneDecoded = readD2sSave113c(getDcloneSaveRaw(), TABLES)
  const sojTemplate = dcloneDecoded.items.find(
    (it) => it.location === 0 && it.code.trim() === 'rin' && it.quality === 7 && it.uniqueItemId === 122,
  )
  if (sojTemplate === undefined) {
    throw new Error('k9-uber-pal-dclone.d2s fixture missing Stone of Jordan (#122)')
  }

  const statusFlags =
    (opts.expansion ? 0x20 : 0x00) |
    (opts.hardcore ? 0x04 : 0x00) |
    (opts.ladder ? 0x40 : 0x00)

  if (!opts.expansion) {
    const exported = await server.services.characters.exportD2s(charName)
    const decoded = readD2sSave113c(exported.d2sBytes, TABLES)
    const nonInv = decoded.items.filter((it) => it.location !== 0)
    const rings: ItemData[] = []
    let nextId = 8000
    for (let i = 0; i < opts.ringUniqueIds.length; i++) {
      const uid = opts.ringUniqueIds[i]!
      const id = nextId++
      rings.push({
        ...sojTemplate,
        id: id as ItemData['id'],
        itemId: id as ItemData['id'],
        uniqueItemId: uid,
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
        statusFlags,
        progression: 12,
        activeDifficulty: opts.difficulty,
        activeAct: 0,
        attributes: {
          ...decoded.attributes,
          gold: 250_000,
        },
        items: [...nonInv, ...rings],
      },
      TABLES,
    )
    await server.services.characters.importD2s(charName, patched, { reason: 'admin_import' })
    return
  }

  const nonInv = dcloneDecoded.items.filter((it) => it.location !== 0)
  const rings: ItemData[] = []
  let nextId = 8000
  for (let i = 0; i < opts.ringUniqueIds.length; i++) {
    const uid = opts.ringUniqueIds[i]!
    const id = nextId++
    rings.push({
      ...sojTemplate,
      id: id as ItemData['id'],
      itemId: id as ItemData['id'],
      uniqueItemId: uid,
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
      ...dcloneDecoded,
      name: charName,
      statusFlags,
      progression: 15,
      activeDifficulty: opts.difficulty,
      activeAct: 0,
      items: [...nonInv, ...rings],
    },
    TABLES,
  )
  await server.services.characters.importD2s(charName, patched, { reason: 'admin_import' })
}

function bfsWalkPath(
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

  const nearestWalkable = (gx: number, gy: number): { readonly x: number; readonly y: number } => {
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

  const start = nearestWalkable(startWorldX - ox, startWorldY - oy)
  const goal = nearestWalkable(goalWorldX - ox, goalWorldY - oy)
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

async function walkClientTo(
  client: SniffedClient,
  areaId: number,
  actZeroBased: number,
  targetX: number,
  targetY: number,
  opts: { readonly stopDist: number; readonly timeoutMs: number; readonly stopWhen?: () => boolean },
): Promise<void> {
  const adapter = client.adapter!
  const mapService = cachedMapService!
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
  let path = bfsWalkPath(view, client.selfX, client.selfY, targetX, targetY)
  let idx = 0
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
      idx < path.length - 1 &&
      Math.hypot(path[idx]!.x - client.selfX, path[idx]!.y - client.selfY) <= 5
    ) {
      idx++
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
      path = bfsWalkPath(view, client.selfX, client.selfY, targetX, targetY)
      idx = 0
      lastProgressX = client.selfX
      lastProgressY = client.selfY
      lastProgressAt = Date.now()
      continue
    }
    const wp = path[idx] ?? { x: targetX, y: targetY }
    adapter.send({ type: 'RunToLocation', x: wp.x, y: wp.y })
    if (stepCount % 2 === 0 && client.selfId > 0) {
      adapter.send({ type: 'RequestEntityUpdate', unitType: 0, unitId: client.selfId })
    }
    stepCount++
    await new Promise<void>((r) => setTimeout(r, 100))
  }
}

async function openVendorTrade(client: SniffedClient): Promise<TrackedUnit> {
  const adapter = client.adapter!
  await waitUntil(
    () =>
      client.selfX > 0 &&
      client.mapSeed > 0 &&
      Array.from(client.npcsById.values()).some((n) => n.classId === 148 || n.classId === 154),
    10_000,
    25,
    'Act 1 vendor NPC assigned',
  )
  // Prefer Akara (148, stationary outside tent) over Charsi (154, wanders inside fenced forge).
  const npc =
    Array.from(client.npcsById.values()).find((n) => n.classId === 148) ??
    Array.from(client.npcsById.values()).find((n) => n.classId === 154)!
  await walkClientTo(client, 1, 0, npc.x, npc.y, { stopDist: 4, timeoutMs: 12_000 })
  if (Math.hypot(npc.x - client.selfX, npc.y - client.selfY) > 5) {
    await walkClientTo(client, 1, 0, npc.x, npc.y, { stopDist: 4, timeoutMs: 6_000 })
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
    const recentOps = client.s2cPackets
      .slice(-30)
      .map((p) => `0x${p[0]!.toString(16).padStart(2, '0')}`)
      .join(',')
    throw new Error(
      `Timed out waiting for S2C 0x8A/0x27 (self=${client.selfX},${client.selfY} npc=${npc.x},${npc.y} id=${npc.id} cls=${npc.classId} ops=${recentOps})`,
    )
  }
  const shopBefore = client.shopAddedItems.length
  adapter.send({ type: 'NpcInit', target: { unitType: 'monster', id: npc.id } })
  await waitUntil(() => client.npcInfoCount > infoBefore, 5_000, 25, 'S2C 0x27 NpcInfo after NpcInit')
  adapter.send({ type: 'NpcOpenTrade', npcId: npc.id })
  await waitUntil(() => client.shopAddedItems.length > shopBefore, 8_000, 25, 'vendor shop populated')
  return npc
}

async function sellRingOverWire(
  client: SniffedClient,
  uniqueItemId: number,
  opts?: { readonly bogusNpcId?: number; readonly keepShopOpen?: boolean },
): Promise<{
  readonly npcId: number
  readonly ringItemId: number
  readonly stillInInventory: boolean
  readonly shopAddedMatchingRings: ReadonlyArray<TrackedRing & { readonly action: number }>
}> {
  const adapter = client.adapter!
  await waitUntil(
    () =>
      Array.from(client.inventoryRings.values()).some(
        (r) => r.quality === 7 && r.uniqueItemId === uniqueItemId,
      ),
    8_000,
    25,
    `inventory ring uniqueItemId=${uniqueItemId}`,
  )
  const ring = Array.from(client.inventoryRings.values()).find(
    (r) => r.quality === 7 && r.uniqueItemId === uniqueItemId,
  )!

  let targetNpcId: number
  if (opts?.bogusNpcId !== undefined) {
    targetNpcId = opts.bogusNpcId
  } else {
    const npc = await openVendorTrade(client)
    targetNpcId = npc.id
  }

  const shopCursor = client.shopAddedItems.length
  const txCursor = client.transactions.length
  adapter.send({
    type: 'NpcSell',
    npcId: targetNpcId,
    itemId: ring.id,
    itemMode: 0,
    cost: 0,
  })
  await waitUntil(() => client.transactions.length > txCursor, 6_000, 25, 'C2S 0x33 NpcTransaction')
  await new Promise<void>((r) => setTimeout(r, 120))

  const added = client.shopAddedItems
    .slice(shopCursor)
    .filter((it) => it.code === 'rin' && it.quality === 7 && it.uniqueItemId === uniqueItemId)

  if (opts?.bogusNpcId === undefined && opts?.keepShopOpen !== true) {
    adapter.send({ type: 'NpcCancel', target: { unitType: 'monster', id: targetNpcId } })
  }

  return {
    npcId: targetNpcId,
    ringItemId: ring.id,
    stillInInventory: client.inventoryRings.has(ring.id),
    shopAddedMatchingRings: added,
  }
}

async function travelViaWaypointAndWalkLandmarks(
  client: SniffedClient,
  destAreaId: number,
  destActZeroBased: number,
  stopWhen: () => boolean,
): Promise<void> {
  const adapter = client.adapter!
  const currentActZeroBased = client.act
  const wpClassId = client.areaId === 1 ? 119 : client.areaId === 111 ? 496 : 119
  await waitUntil(
    () =>
      client.selfX > 0 &&
      client.mapSeed > 0 &&
      Array.from(client.objectsById.values()).some(
        (o) => o.classId === wpClassId || o.classId === 119 || o.classId === 496 || o.classId === 157,
      ),
    10_000,
    25,
    `waypoint object in area ${client.areaId}`,
  )
  const wpObj = Array.from(client.objectsById.values()).find(
    (o) => o.classId === wpClassId || o.classId === 119 || o.classId === 496 || o.classId === 157,
  )!
  await walkClientTo(client, client.areaId || 1, currentActZeroBased, wpObj.x, wpObj.y, {
    stopDist: 2.5,
    timeoutMs: 12_000,
  })
  const menuBefore = client.waypointMenus.length
  const openDeadline = Date.now() + 8_000
  while (Date.now() < openDeadline && client.waypointMenus.length <= menuBefore) {
    adapter.send({ type: 'InteractEntity', targetType: 'object', targetId: wpObj.id })
    await new Promise<void>((r) => setTimeout(r, 180))
  }
  expect(client.waypointMenus.length).toBeGreaterThan(menuBefore)

  client.revealedAreas.delete(destAreaId)
  adapter.send({ type: 'WaypointGo', waypointId: wpObj.id, destAreaId })
  await waitUntil(
    () => client.revealedAreas.has(destAreaId),
    12_000,
    30,
    `arrive area ${destAreaId}`,
  )
  client.areaId = destAreaId
  if (client.selfId > 0) {
    adapter.send({ type: 'RequestEntityUpdate', unitType: 0, unitId: client.selfId })
  }
  await new Promise<void>((r) => setTimeout(r, 120))
  if (stopWhen()) return

  const view = cachedMapService!.loadAct({
    act: destActZeroBased,
    seed: client.mapSeed,
    difficulty: client.difficulty,
    areaId: destAreaId,
    revealMode: 'all',
  })
  if (view === null) {
    throw new Error(`Unable to build LevelView for area ${destAreaId}`)
  }
  // Sort landmarks nearest to current player position first (e.g. Eldritch is right beside L111 WP).
  const orderedLandmarks = [...view.landmarks].sort((a, b) => {
    const da = Math.hypot(view.subOriginX + a.subX - client.selfX, view.subOriginY + a.subY - client.selfY)
    const db = Math.hypot(view.subOriginX + b.subX - client.selfX, view.subOriginY + b.subY - client.selfY)
    return da - db
  })
  for (let i = 0; i < orderedLandmarks.length; i++) {
    const lm = orderedLandmarks[i]!
    const wx = view.subOriginX + lm.subX
    const wy = view.subOriginY + lm.subY
    await walkClientTo(client, destAreaId, destActZeroBased, wx, wy, {
      stopDist: 8,
      timeoutMs: 15_000,
      stopWhen,
    })
    if (stopWhen()) return
  }
}

describe('Issue #2203 — RealmServer Cross-Room Battle.net World Events (SoJ Counter & DClone Trigger)', () => {
  const servers: RealmServerHandle[] = []
  const auxAdmins: AdminServerHandle[] = []
  const clients: SniffedClient[] = []
  const tempDirs: string[] = []

  beforeAll(async () => {
    cachedMapService = await loadMapServiceFromDir(DRLG_DIR)
  }, 60_000)

  afterEach(async () => {
    while (clients.length > 0) {
      const c = clients.pop()!
      await c.flow.leaveToLobby().catch(() => {})
      await c.flow.close().catch(() => {})
    }
    while (auxAdmins.length > 0) {
      await auxAdmins.pop()!.close().catch(() => {})
    }
    while (servers.length > 0) {
      const srv = servers.pop()!
      await srv.close().catch(() => {})
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  async function bootServer(opts?: {
    readonly dir?: string
    readonly enableBattleNetEvents?: boolean
    readonly worldEvents?: {
      readonly scope?: 'mode_ladder' | 'mode' | 'global'
      readonly sojThresholdMin?: number
      readonly sojThresholdMax?: number
      readonly emitS2c0x26Notice?: boolean
      readonly allowMultipleWalksPerGame?: boolean
    }
    readonly logSink?: (entry: RealmLogEntry, line: string) => void
    readonly storageOverride?: RealmStorage
    readonly maxGamesPerWorker?: number
  }) {
    const dir = opts?.dir ?? makeTempRealmDir('we-test-')
    if (opts?.dir === undefined) tempDirs.push(dir)
    const auditLogPath = join(dir, 'admin-audit.ndjson')
    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      maxWorkers: 1,
      maxGamesPerWorker: opts?.maxGamesPerWorker ?? 8,
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: opts?.logSink !== undefined ? 'info' : 'error',
      ...(opts?.logSink !== undefined ? { logSink: opts.logSink } : {}),
      ...(opts?.enableBattleNetEvents !== undefined
        ? { enableBattleNetEvents: opts.enableBattleNetEvents }
        : {}),
      ...(opts?.worldEvents !== undefined ? { worldEvents: opts.worldEvents } : {}),
      ...(opts?.storageOverride !== undefined ? { storageOverride: opts.storageOverride } : {}),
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
    return { server, dir, adminUrl, authHeaders, auditLogPath }
  }

  async function createAndJoinPlayer(
    server: RealmServerHandle,
    opts: {
      readonly account: string
      readonly charName: string
      readonly roomName: string
      readonly difficulty: 0 | 1 | 2
      readonly expansion: boolean
      readonly hardcore: boolean
      readonly ladder: boolean
      readonly ringUniqueIds: readonly number[]
    },
  ) {
    const client = createSniffedClient(server.url)
    clients.push(client)
    await client.flow.createAccount(opts.account, 'SecretPass123!')
    await client.flow.login(opts.account, 'SecretPass123!')
    await client.flow.enterRealm()
    await client.flow.createCharacter({
      name: opts.charName,
      classId: 3,
      expansion: opts.expansion,
      hardcore: opts.hardcore,
      ladder: opts.ladder,
    })
    await seedWorldEventCharacter(server, opts.charName, {
      expansion: opts.expansion,
      hardcore: opts.hardcore,
      ladder: opts.ladder,
      difficulty: opts.difficulty,
      ringUniqueIds: opts.ringUniqueIds,
    })
    await client.flow.selectCharacter(opts.charName)
    await client.flow.createGame({ name: opts.roomName, difficulty: opts.difficulty, maxPlayers: 8 })
    const adapter = await client.flow.joinGame(opts.roomName)
    attachTracker(client, adapter, opts.charName)
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(opts.charName))?.state === 'ingame',
      10_000,
      25,
      `${opts.charName} ingame lock`,
    )
    await waitUntil(
      () => server.listRooms().some((r) => r.name === opts.roomName && r.playerCount >= 1),
      5_000,
      25,
      `room ${opts.roomName} active`,
    )
    const room = server.listRooms().find((r) => r.name === opts.roomName)!
    return { client, adapter, room }
  }

  // ─── 1. Config, CLI Parsing & Strict Gating ────────────────────────────────

  describe('1. Config, CLI Parsing & Strict Gating (enableBattleNetEvents: false default)', () => {
    it('resolves stock 1.13c defaults, rejects invalid worldEvents configs, and enforces file < env < CLI precedence', () => {
      const dir = makeTempRealmDir('we-cfg-')
      tempDirs.push(dir)

      const defaults = resolveRealmServerConfig({ host: '127.0.0.1', tls: false, dataDir: dir })
      expect(defaults.enableBattleNetEvents).toBe(false)
      expect(defaults.worldEvents).toEqual({
        scope: 'mode_ladder',
        sojThresholdMin: 75,
        sojThresholdMax: 120,
        emitS2c0x26Notice: true,
        allowMultipleWalksPerGame: false,
      })

      const typeErrorCases: ReadonlyArray<unknown> = [
        null,
        [],
        'mode_ladder',
        { emitS2c0x26Notice: 'yes' },
        { allowMultipleWalksPerGame: 1 },
      ]
      for (let i = 0; i < typeErrorCases.length; i++) {
        expect(() =>
          resolveRealmServerConfig({
            host: '127.0.0.1',
            tls: false,
            dataDir: dir,
            worldEvents: typeErrorCases[i] as never,
          }),
        ).toThrow(TypeError)
      }

      const rangeErrorCases: ReadonlyArray<unknown> = [
        { scope: 'invalid_scope' },
        { sojThresholdMin: 0 },
        { sojThresholdMin: -5 },
        { sojThresholdMin: 1.5 },
        { sojThresholdMin: 1_000_001 },
        { sojThresholdMin: 100, sojThresholdMax: 99 },
        { sojThresholdMin: 150 }, // omitted max defaults to 120 < 150 -> must throw RangeError
        { sojThresholdMax: 1_000_001 },
      ]
      for (let i = 0; i < rangeErrorCases.length; i++) {
        expect(() =>
          resolveRealmServerConfig({
            host: '127.0.0.1',
            tls: false,
            dataDir: dir,
            worldEvents: rangeErrorCases[i] as never,
          }),
        ).toThrow(RangeError)
      }

      // file < env < CLI precedence preserving unspecified file fields
      const cfgPath = join(dir, 'realm.json')
      writeFileSync(
        cfgPath,
        JSON.stringify({
          host: '127.0.0.1',
          dataDir: dir,
          tls: false,
          enableBattleNetEvents: false,
          worldEvents: {
            scope: 'mode',
            sojThresholdMin: 10,
            sojThresholdMax: 20,
            emitS2c0x26Notice: false,
            allowMultipleWalksPerGame: true,
          },
        }),
      )

      const fromFileOnly = resolveRealmServerConfig(
        loadRealmServerConfigFromCli(['--config=' + cfgPath], {}),
      )
      expect(fromFileOnly.enableBattleNetEvents).toBe(false)
      expect(fromFileOnly.worldEvents).toEqual({
        scope: 'mode',
        sojThresholdMin: 10,
        sojThresholdMax: 20,
        emitS2c0x26Notice: false,
        allowMultipleWalksPerGame: true,
      })

      const fromEnv = resolveRealmServerConfig(
        loadRealmServerConfigFromCli(['--config=' + cfgPath], {
          REALM_SERVER_ENABLE_BNET_EVENTS: 'true',
          REALM_SERVER_WORLD_EVENT_SCOPE: 'mode_ladder',
          REALM_SERVER_SOJ_THRESHOLD_MIN: '30',
          REALM_SERVER_SOJ_THRESHOLD_MAX: '40',
        }),
      )
      expect(fromEnv.enableBattleNetEvents).toBe(true)
      expect(fromEnv.worldEvents).toEqual({
        scope: 'mode_ladder',
        sojThresholdMin: 30,
        sojThresholdMax: 40,
        emitS2c0x26Notice: false,
        allowMultipleWalksPerGame: true,
      })

      const fromCli = resolveRealmServerConfig(
        loadRealmServerConfigFromCli(
          [
            '--config=' + cfgPath,
            '--enable-bnet-events=true',
            '--world-event-scope=global',
            '--soj-threshold-min=5',
            '--soj-threshold-max=15',
          ],
          {
            REALM_SERVER_ENABLE_BNET_EVENTS: 'false',
            REALM_SERVER_WORLD_EVENT_SCOPE: 'mode_ladder',
            REALM_SERVER_SOJ_THRESHOLD_MIN: '30',
            REALM_SERVER_SOJ_THRESHOLD_MAX: '40',
          },
        ),
      )
      expect(fromCli.enableBattleNetEvents).toBe(true)
      expect(fromCli.worldEvents).toEqual({
        scope: 'global',
        sojThresholdMin: 5,
        sojThresholdMax: 15,
        emitS2c0x26Notice: false,
        allowMultipleWalksPerGame: true,
      })

      // Non-plain-object fileCfg.worldEvents throws TypeError
      const badCfgPath = join(dir, 'bad-realm.json')
      writeFileSync(badCfgPath, JSON.stringify({ dataDir: dir, tls: false, worldEvents: ['bad'] }))
      expect(() => loadRealmServerConfigFromCli(['--config=' + badCfgPath], {})).toThrow(TypeError)
    })

    it('keeps meta/world-events.json absent, preserves stock 1.13c SoJ vendor buyback, returns 409 WORLD_EVENTS_DISABLED, and checks 503 SERVER_DOWN before 409 during shutdown', async () => {
      const dir = makeTempRealmDir('we-disabled-')
      tempDirs.push(dir)
      const base = new FileRealmStorage({ dataDir: dir })
      await base.init('we-disabled-init')

      let holdShutdownSave = false
      let signalSaveStarted!: () => void
      const saveStarted = new Promise<void>((res) => {
        signalSaveStarted = res
      })
      let releaseSave!: () => void
      const saveGate = new Promise<void>((res) => {
        releaseSave = res
      })
      const wrappedChars: CharacterStore = {
        listByAccount: (a) => base.characters.listByAccount(a),
        listAll: () => base.characters.listAll(),
        get: (c) => base.characters.get(c),
        getMeta: (c) => base.characters.getMeta(c),
        create: (m, b, o) => base.characters.create(m, b, o),
        saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
          if (holdShutdownSave && reason === 'shutdown') {
            signalSaveStarted()
            await saveGate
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
      const wrappedStorage: RealmStorage = {
        accounts: base.accounts,
        characters: wrappedChars,
        locks: base.locks,
        ladder: base.ladder,
        sessions: base.sessions,
        stats: base.stats,
      }

      const { server, adminUrl, authHeaders, auditLogPath } = await bootServer({
        dir,
        storageOverride: wrappedStorage,
      })

      // 1. Zero meta/world-events.json on boot
      const wePath = join(dir, 'meta', 'world-events.json')
      expect(existsSync(wePath)).toBe(false)

      // 2. GET /admin/api/world-events -> 200 { enabled: false, buckets: [] }
      const getRes = await fetch(`${adminUrl}/admin/api/world-events`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      })
      expect(getRes.status).toBe(200)
      assertSecurityHeaders(getRes)
      const getBody = (await getRes.json()) as WorldEventsStatusSnapshot & { readonly ok: boolean }
      expect(getBody.ok).toBe(true)
      expect(getBody.enabled).toBe(false)
      expect(getBody.buckets).toEqual([])
      expect(existsSync(wePath)).toBe(false)

      // 3. Mutating Admin APIs -> 409 WORLD_EVENTS_DISABLED + fsynced audit entries
      const soj409 = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 1 }),
      })
      expect(soj409.status).toBe(409)
      assertSecurityHeaders(soj409)
      expect(((await soj409.json()) as { code: string }).code).toBe('WORLD_EVENTS_DISABLED')

      const trig409 = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder' }),
      })
      expect(trig409.status).toBe(409)
      expect(((await trig409.json()) as { code: string }).code).toBe('WORLD_EVENTS_DISABLED')

      const auditsAfter409 = readDiskAuditEntries(auditLogPath)
      expect(
        auditsAfter409.some(
          (e) => e.path === '/admin/api/world-events/soj' && !e.ok && e.statusCode === 409,
        ),
      ).toBe(true)
      expect(
        auditsAfter409.some(
          (e) => e.path === '/admin/api/world-events/trigger-dclone' && !e.ok && e.statusCode === 409,
        ),
      ).toBe(true)

      // 4. Live Hell Expansion SoJ sale when disabled: zero 0x5A/0x26 notices, zero world-events.json,
      //    AND stock 1.13c vendor buyback (C2S 0x32) works!
      const p = await createAndJoinPlayer(server, {
        account: 'wedis1',
        charName: 'DisabledPal',
        roomName: 'DisabledHell',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [122],
      })
      const sellRes = await sellRingOverWire(p.client, 122, { keepShopOpen: true })
      expect(sellRes.stillInInventory).toBe(false)
      expect(p.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12)).toEqual([])
      expect(
        p.client.events26.filter(
          (e) => e.text.includes('Stones of Jordan') || e.text.includes('Diablo Walks'),
        ),
      ).toEqual([])
      expect(existsSync(wePath)).toBe(false)

      // Stock 1.13c vendor places sold SoJ onto shop tab & C2S 0x32 buyback succeeds when disabled!
      expect(sellRes.shopAddedMatchingRings.length).toBeGreaterThanOrEqual(1)
      const shopSoj = sellRes.shopAddedMatchingRings[0]!
      const txBeforeBuy = p.client.transactions.length
      p.adapter.send({
        type: 'NpcBuy',
        npcId: sellRes.npcId,
        itemId: shopSoj.id,
        itemMode: 0,
        gamble: false,
        shiftFill: false,
        cost: 0,
      })
      await waitUntil(
        () =>
          p.client.transactions.length > txBeforeBuy &&
          Array.from(p.client.ownedRings.values()).some(
            (r) => r.quality === 7 && r.uniqueItemId === 122,
          ),
        8_000,
        25,
        'stock 1.13c SoJ buyback when disabled',
      )
      p.adapter.send({ type: 'NpcCancel', target: { unitType: 'monster', id: sellRes.npcId } })

      // 5. During shutdown, mutating World Event endpoints MUST return 503 SERVER_DOWN BEFORE 409!
      // Attach an auxiliary admin listener (not closed by server.close()) mirroring shutdown.test.ts.
      const auxAdmin = await startAdminServer(server, {
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
        auditLogPath: join(dir, 'aux-admin-audit.ndjson'),
      })
      auxAdmins.push(auxAdmin)

      holdShutdownSave = true
      const closePromise = server.close()
      try {
        await saveStarted

        const soj503 = await fetch(`${auxAdmin.url}/admin/api/world-events/soj`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 1 }),
        })
        expect(soj503.status).toBe(503)
        expect(((await soj503.json()) as { code: string }).code).toBe('SERVER_DOWN')

        const trig503 = await fetch(`${auxAdmin.url}/admin/api/world-events/trigger-dclone`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ bucket: 'sc_exp_nonladder' }),
        })
        expect(trig503.status).toBe(503)
        expect(((await trig503.json()) as { code: string }).code).toBe('SERVER_DOWN')
      } finally {
        releaseSave()
        await closePromise
        servers.pop()
      }
      expect(existsSync(wePath)).toBe(false)
    }, 35_000)
  })

  // ─── 2. Persistence, Restart Continuity, Security & Fault Recovery ─────────

  describe('2. Persistent FileWorldEventStore, Restart Continuity, Security & Fault Recovery', () => {
    it('persists atomically (0o600, no .tmp), survives restart incl. near-u32 rollover > 1e9, preserves other-scope buckets, and saturates safely at ceiling', async () => {
      const dir = makeTempRealmDir('we-persist-')
      tempDirs.push(dir)
      const wePath = join(dir, 'meta', 'world-events.json')

      const boot1 = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 5, sojThresholdMax: 5 },
      })

      expect(existsSync(wePath)).toBe(true)
      expect(statSync(wePath).mode & 0o777).toBe(0o600)
      const metaEntries = readdirSync(join(dir, 'meta'))
      expect(metaEntries.some((f) => f.includes('.tmp.'))).toBe(false)
      const rawText = readFileSync(wePath, 'utf8')
      expect(rawText).not.toContain(ADMIN_TOKEN)
      const parsed = JSON.parse(rawText) as { readonly schemaVersion: number; readonly scope: string }
      expect(parsed.schemaVersion).toBe(1)
      expect(parsed.scope).toBe('mode_ladder')

      // Increment by 3 (below threshold 5)
      const inc1 = await fetch(`${boot1.adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: boot1.authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 3 }),
      })
      expect(inc1.status).toBe(200)
      const inc1Body = (await inc1.json()) as {
        sojCount: number
        nextThreshold: number
        triggeredWalk: boolean
      }
      expect(inc1Body.sojCount).toBe(3)
      expect(inc1Body.nextThreshold).toBe(5)
      expect(inc1Body.triggeredWalk).toBe(false)

      // Restart server on same dataDir -> exact state restored
      await boot1.server.close()
      servers.pop()

      const boot2 = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 5, sojThresholdMax: 5 },
      })
      const snap2 = boot2.server.getWorldEventsStatus()
      const b2 = snap2.buckets.find((b) => b.bucket === 'sc_exp_nonladder')!
      expect(b2.sojCount).toBe(3)
      expect(b2.nextThreshold).toBe(5)
      expect(b2.walkCount).toBe(0)

      // Add 2 more -> hits threshold 5 -> walks & rolls nextThreshold to 10
      const inc2 = await fetch(`${boot2.adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: boot2.authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 2 }),
      })
      expect(inc2.status).toBe(200)
      const inc2Body = (await inc2.json()) as {
        sojCount: number
        nextThreshold: number
        walkCount: number
        triggeredWalk: boolean
      }
      expect(inc2Body.sojCount).toBe(5)
      expect(inc2Body.triggeredWalk).toBe(true)
      expect(inc2Body.walkCount).toBe(1)
      expect(inc2Body.nextThreshold).toBe(10)

      // Near MAX_WORLD_EVENT_SOJ_COUNT: set to 999_999_999 with threshold 1_000_000_000, then delta: 1
      // -> rolls nextThreshold = 1_000_000_005 (> 1e9, <= 0xffff_ffff)!
      const setHigh = await fetch(`${boot2.adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: boot2.authHeaders,
        body: JSON.stringify({
          bucket: 'sc_exp_nonladder',
          sojCount: MAX_WORLD_EVENT_SOJ_COUNT - 1,
          nextThreshold: MAX_WORLD_EVENT_SOJ_COUNT,
        }),
      })
      expect(setHigh.status).toBe(200)

      const hitCeiling = await fetch(`${boot2.adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: boot2.authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 1 }),
      })
      expect(hitCeiling.status).toBe(200)
      const ceilingBody = (await hitCeiling.json()) as {
        sojCount: number
        nextThreshold: number
        walkCount: number
        triggeredWalk: boolean
      }
      expect(ceilingBody.sojCount).toBe(MAX_WORLD_EVENT_SOJ_COUNT)
      expect(ceilingBody.triggeredWalk).toBe(true)
      expect(ceilingBody.walkCount).toBe(2)
      expect(ceilingBody.nextThreshold).toBe(MAX_WORLD_EVENT_SOJ_COUNT + 5)
      expect(ceilingBody.nextThreshold).toBeGreaterThan(MAX_WORLD_EVENT_SOJ_COUNT)
      expect(ceilingBody.nextThreshold).toBeLessThanOrEqual(MAX_WORLD_EVENT_NEXT_THRESHOLD)

      // In-game SoJ sale at ceiling saturates cleanly without overflow or throw
      const satRes = await boot2.server.worldEvents.handleInGameSojSale({
        gameId: 1,
        clientId: 1,
        charName: 'CeilingPal',
        accountName: 'ceilacct',
        itemId: 99,
        room: { expansion: true, hardcore: false, ladder: false, difficulty: 2, sandbox: false },
      })
      expect(satRes.accepted).toBe(true)
      if (satRes.accepted) {
        expect(satRes.sojCount).toBe(MAX_WORLD_EVENT_SOJ_COUNT)
      }

      // Restart with nextThreshold > 1_000_000_000 -> MUST reload without rejecting or resetting!
      await boot2.server.close()
      servers.pop()

      const boot3 = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 5, sojThresholdMax: 5 },
      })
      const b3 = boot3.server.getWorldEventsStatus().buckets.find(
        (b) => b.bucket === 'sc_exp_nonladder',
      )!
      expect(b3.sojCount).toBe(MAX_WORLD_EVENT_SOJ_COUNT)
      expect(b3.nextThreshold).toBe(MAX_WORLD_EVENT_SOJ_COUNT + 5)
      expect(b3.walkCount).toBe(2)

      // Scope switch continuity: mode_ladder -> global -> mode_ladder preserves buckets!
      await boot3.server.close()
      servers.pop()

      const bootGlobal = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'global', sojThresholdMin: 7, sojThresholdMax: 7 },
      })
      expect(bootGlobal.server.getWorldEventsStatus().buckets.map((b) => b.bucket)).toEqual([
        'global',
      ])
      await bootGlobal.server.close()
      servers.pop()

      const bootBack = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 5, sojThresholdMax: 5 },
      })
      const bBack = bootBack.server.getWorldEventsStatus().buckets.find(
        (b) => b.bucket === 'sc_exp_nonladder',
      )!
      expect(bBack.sojCount).toBe(MAX_WORLD_EVENT_SOJ_COUNT)
      expect(bBack.nextThreshold).toBe(MAX_WORLD_EVENT_SOJ_COUNT + 5)
      expect(bBack.walkCount).toBe(2)
    }, 30_000)

    it('quarantines corrupt JSON or invalid schema on boot, logs error alert, and recovers cleanly', async () => {
      for (const payload of ['{"schemaVersion": 1, "broken": ', JSON.stringify({ schemaVersion: 99, buckets: {} })]) {
        const dir = makeTempRealmDir('we-corrupt-')
        tempDirs.push(dir)
        mkdirSync(join(dir, 'meta'), { recursive: true })
        const wePath = join(dir, 'meta', 'world-events.json')
        writeFileSync(wePath, payload, 'utf8')

        const logs: RealmLogEntry[] = []
        const { server } = await bootServer({
          dir,
          enableBattleNetEvents: true,
          worldEvents: { scope: 'global', sojThresholdMin: 10, sojThresholdMax: 10 },
          logSink: (entry) => logs.push(entry),
        })

        expect(
          logs.some((l) => l.level === 'error' && l.alert === 'CORRUPT_WORLD_EVENTS_STATE'),
        ).toBe(true)
        const files = readdirSync(join(dir, 'meta'))
        expect(files.some((f) => f.startsWith('world-events.json.corrupt.'))).toBe(true)
        expect(existsSync(wePath)).toBe(true)
        expect(statSync(wePath).mode & 0o777).toBe(0o600)
        const globalBucket = server.getWorldEventsStatus().buckets.find((b) => b.bucket === 'global')!
        expect(globalBucket.sojCount).toBe(0)
        expect(globalBucket.nextThreshold).toBe(10)
      }
    }, 20_000)

    it('fails closed (STORAGE_ERROR) on symlinked meta/ or world-events.json without quarantining or overwriting, and does not poison FIFO queue after runtime fault', async () => {
      // Case A: symlinked world-events.json at boot -> fail closed, target untouched, zero quarantine
      const dirA = makeTempRealmDir('we-symfile-')
      tempDirs.push(dirA)
      const outsideTarget = join(dirA, 'outside-secret.txt')
      writeFileSync(outsideTarget, 'DO_NOT_TOUCH', 'utf8')
      mkdirSync(join(dirA, 'meta'), { recursive: true })
      const symFile = join(dirA, 'meta', 'world-events.json')
      symlinkSync(outsideTarget, symFile)

      await expect(
        startRealmServer({
          host: '127.0.0.1',
          port: 0,
          tls: false,
          dataDir: dirA,
          drlgBundleDir: DRLG_DIR,
          workerMode: 'inline',
          enableBattleNetEvents: true,
          scryptParams: FAST_SCRYPT_PARAMS,
          logLevel: 'silent',
        }),
      ).rejects.toMatchObject({ code: 'STORAGE_ERROR' })
      expect(lstatSync(symFile).isSymbolicLink()).toBe(true)
      expect(readFileSync(outsideTarget, 'utf8')).toBe('DO_NOT_TOUCH')
      expect(
        readdirSync(join(dirA, 'meta')).some((f) => f.startsWith('world-events.json.corrupt.')),
      ).toBe(false)

      // Case B: symlinked meta/ directory at boot -> fail closed, target dir untouched
      const dirB = makeTempRealmDir('we-symdir-')
      tempDirs.push(dirB)
      const outsideDir = join(dirB, 'outside-dir')
      mkdirSync(outsideDir, { recursive: true })
      symlinkSync(outsideDir, join(dirB, 'meta'))

      await expect(
        startRealmServer({
          host: '127.0.0.1',
          port: 0,
          tls: false,
          dataDir: dirB,
          drlgBundleDir: DRLG_DIR,
          workerMode: 'inline',
          enableBattleNetEvents: true,
          scryptParams: FAST_SCRYPT_PARAMS,
          logLevel: 'silent',
        }),
      ).rejects.toMatchObject({ code: 'STORAGE_ERROR' })
      expect(lstatSync(join(dirB, 'meta')).isSymbolicLink()).toBe(true)
      expect(existsSync(join(outsideDir, 'world-events.json'))).toBe(false)

      // Case C: runtime symlink fault rolls back in-memory state with 500 STORAGE_ERROR and keeps FIFO queue healthy
      const { server, dir, adminUrl, authHeaders } = await bootServer({
        enableBattleNetEvents: true,
        worldEvents: { scope: 'global', sojThresholdMin: 50, sojThresholdMax: 50 },
      })
      const setOk = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sojCount: 10 }),
      })
      expect(setOk.status).toBe(200)

      const wePath = join(dir, 'meta', 'world-events.json')
      const decoy = join(dir, 'decoy.txt')
      writeFileSync(decoy, 'DECOY', 'utf8')
      unlinkSync(wePath)
      symlinkSync(decoy, wePath)

      const failRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ delta: 1 }),
      })
      expect(failRes.status).toBe(500)
      expect(((await failRes.json()) as { code: string }).code).toBe('STORAGE_ERROR')
      // In-memory state rolled back cleanly!
      expect(server.getWorldEventsStatus().buckets[0]!.sojCount).toBe(10)
      expect(readFileSync(decoy, 'utf8')).toBe('DECOY')

      // Clear fault -> subsequent queued operation succeeds (FIFO queue not poisoned!)
      rmSync(wePath, { force: true })
      const recoverRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ delta: 1 }),
      })
      expect(recoverRes.status).toBe(200)
      expect(((await recoverRes.json()) as { sojCount: number }).sojCount).toBe(11)
      expect(server.getWorldEventsStatus().buckets[0]!.sojCount).toBe(11)
    }, 25_000)

    it('persists consumed real SoJ durably across immediate forceCloseRoom and shutdown without losing credit', async () => {
      const { server, dir } = await bootServer({
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 50, sojThresholdMax: 50 },
      })
      const p = await createAndJoinPlayer(server, {
        account: 'weflush1',
        charName: 'FlushSojPal',
        roomName: 'FlushSojRoom',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [122],
      })

      // 1. Sell real SoJ and immediately force-close the room!
      const sellRes = await sellRingOverWire(p.client, 122)
      expect(sellRes.stillInInventory).toBe(false)
      await server.forceCloseRoom(p.room.gameId, { reason: 'immediate close after SoJ sale' })
      await server.worldEvents.flush()

      const wePath = join(dir, 'meta', 'world-events.json')
      const afterCloseData = JSON.parse(readFileSync(wePath, 'utf8')) as {
        readonly buckets: Record<string, { readonly sojCount: number }>
      }
      expect(afterCloseData.buckets.sc_exp_nonladder!.sojCount).toBe(1)

      // 2. Late already-consumed SoJ arriving during shuttingDown still persists cleanly on flush/close!
      server.worldEvents.setShuttingDown(true)
      const duringShutdown = await server.worldEvents.handleInGameSojSale({
        gameId: p.room.gameId,
        clientId: 1,
        charName: 'FlushSojPal',
        accountName: 'weflush1',
        itemId: 8001,
        room: { expansion: true, hardcore: false, ladder: false, difficulty: 2, sandbox: false },
      })
      expect(duringShutdown.accepted).toBe(true)
      if (duringShutdown.accepted) {
        expect(duringShutdown.sojCount).toBe(2)
        expect(duringShutdown.notifiedRooms).toBe(0)
        expect(duringShutdown.triggeredRooms).toBe(0)
      }
      await server.close()
      servers.pop()

      const afterShutdownData = JSON.parse(readFileSync(wePath, 'utf8')) as {
        readonly buckets: Record<string, { readonly sojCount: number }>
      }
      expect(afterShutdownData.buckets.sc_exp_nonladder!.sojCount).toBe(2)
    }, 30_000)
  })

  // ─── 3. Cross-Room SoJ Sales, Anti-Buyback, Isolation & DClone Spawn ───────

  describe('3. Cross-Room SoJ Sales (C2S 0x33), Anti-Buyback Guard, Bucket/Difficulty/Classic Isolation & One-Shot DClone Spawn', () => {
    it('aggregates authentic SoJs across rooms, blocks C2S 0x32 buyback, isolates non-SoJ/Classic/HC/Normal/NM, and spawns one-shot 333:diabloclone in Hell Expansion', async () => {
      const { server, dir, adminUrl, authHeaders } = await bootServer({
        enableBattleNetEvents: true,
        worldEvents: {
          scope: 'mode_ladder',
          sojThresholdMin: 2,
          sojThresholdMax: 2,
          emitS2c0x26Notice: true,
          allowMultipleWalksPerGame: false,
        },
        maxGamesPerWorker: 8,
      })

      // 5 concurrent rooms across difficulties, modes, and Classic:
      const roomANormal = await createAndJoinPlayer(server, {
        account: 'wex1',
        charName: 'SellerNorm',
        roomName: 'NormExpRoom',
        difficulty: 0,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [120, 122, 122], // 1 Nagelring (#120) + 2 SoJs (#122)
      })
      const roomBHell = await createAndJoinPlayer(server, {
        account: 'wex2',
        charName: 'HunterHell',
        roomName: 'HellExpRoom',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      const roomCNm = await createAndJoinPlayer(server, {
        account: 'wex3',
        charName: 'WatcherNm',
        roomName: 'NmExpRoom',
        difficulty: 1,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      const roomDHcHell = await createAndJoinPlayer(server, {
        account: 'wex4',
        charName: 'HardcorePal',
        roomName: 'HcHellRoom',
        difficulty: 2,
        expansion: true,
        hardcore: true,
        ladder: false,
        ringUniqueIds: [],
      })
      const roomEClassicHell = await createAndJoinPlayer(server, {
        account: 'wex5',
        charName: 'ClassicPal',
        roomName: 'ClassicHell',
        difficulty: 2,
        expansion: false,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [122],
      })

      // Step 1: Failed C2S 0x33 (bogus NPC), non-SoJ unique ring (#120 Nagelring), and Classic Hell SoJ -> ZERO increments or broadcasts!
      const failedSell = await sellRingOverWire(roomANormal.client, 122, { bogusNpcId: 0x999999 })
      expect(failedSell.stillInInventory).toBe(true)

      const nagelSell = await sellRingOverWire(roomANormal.client, 120)
      expect(nagelSell.stillInInventory).toBe(false)

      const classicSell = await sellRingOverWire(roomEClassicHell.client, 122)
      expect(classicSell.stillInInventory).toBe(false)

      await new Promise<void>((r) => setTimeout(r, 200))
      const scBucketAfterNoise = server
        .getWorldEventsStatus()
        .buckets.find((b) => b.bucket === 'sc_exp_nonladder')!
      expect(scBucketAfterNoise.sojCount).toBe(0)
      expect(scBucketAfterNoise.activeExpansionRooms).toBe(3)
      expect(scBucketAfterNoise.eligibleHellRooms).toBe(1)
      for (const c of [roomANormal, roomBHell, roomCNm, roomDHcHell, roomEClassicHell]) {
        expect(c.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12)).toEqual(
          [],
        )
      }

      // Step 2: 1st authentic SoJ sale in Room A (Normal Exp) -> counter=1, broadcast 0x5A 0x11 + 0x26 across A/B/C; anti-buyback enforced!
      const sojSell1 = await sellRingOverWire(roomANormal.client, 122, { keepShopOpen: true })
      expect(sojSell1.stillInInventory).toBe(false)
      // ANTI-BUYBACK REGRESSION: vendor MUST NOT add sold SoJ to shop tab when enableBattleNetEvents === true!
      expect(sojSell1.shopAddedMatchingRings).toEqual([])
      const sojCountBeforeBuyback = Array.from(roomANormal.client.ownedRings.values()).filter(
        (r) => r.uniqueItemId === 122,
      ).length
      const txBeforeBuyback = roomANormal.client.transactions.length
      roomANormal.adapter.send({
        type: 'NpcBuy',
        npcId: sojSell1.npcId,
        itemId: sojSell1.ringItemId,
        itemMode: 0,
        gamble: false,
        shiftFill: false,
        cost: 0,
      })
      await waitUntil(
        () => roomANormal.client.transactions.length > txBeforeBuyback,
        5_000,
        25,
        'anti-buyback C2S 0x32 rejection',
      )
      expect(
        Array.from(roomANormal.client.ownedRings.values()).filter((r) => r.uniqueItemId === 122)
          .length,
      ).toBe(sojCountBeforeBuyback)
      roomANormal.adapter.send({
        type: 'NpcCancel',
        target: { unitType: 'monster', id: sojSell1.npcId },
      })

      for (const target of [roomANormal, roomBHell, roomCNm]) {
        await waitUntil(
          () =>
            target.client.events5A.some(
              (e) => e.eventType === 0x11 && e.arg === 1 && e.color === 4 && e.rawLength === 40,
            ) &&
            target.client.events26.some(
              (e) =>
                e.chatType === 0x04 &&
                e.color === 0x04 &&
                e.from === '' &&
                e.text === '1 Stones of Jordan Sold to Merchants',
            ),
          8_000,
          25,
          `sojCount=1 broadcast to ${target.room.name}`,
        )
        expect(target.client.events5A.some((e) => e.eventType === 0x12)).toBe(false)
      }
      expect(roomDHcHell.client.events5A.filter((e) => e.eventType === 0x11)).toEqual([])
      expect(roomEClassicHell.client.events5A.filter((e) => e.eventType === 0x11)).toEqual([])

      // Step 3: 2nd authentic SoJ sale in Room A -> crosses threshold=2 -> ONLY Room B (Hell Exp) gets 0x5A 0x12 + 0x26!
      const sojSell2 = await sellRingOverWire(roomANormal.client, 122)
      expect(sojSell2.stillInInventory).toBe(false)
      expect(sojSell2.shopAddedMatchingRings).toEqual([])

      for (const target of [roomANormal, roomBHell, roomCNm]) {
        await waitUntil(
          () =>
            target.client.events5A.some((e) => e.eventType === 0x11 && e.arg === 2) &&
            target.client.events26.some((e) => e.text === '2 Stones of Jordan Sold to Merchants'),
          8_000,
          25,
          `sojCount=2 broadcast to ${target.room.name}`,
        )
      }
      await waitUntil(
        () =>
          roomBHell.client.events5A.some(
            (e) => e.eventType === 0x12 && e.arg === 0 && e.color === 4 && e.rawLength === 40,
          ) &&
          roomBHell.client.events26.some(
            (e) =>
              e.chatType === 0x04 &&
              e.color === 0x04 &&
              e.from === '' &&
              e.text === 'Diablo Walks the Earth',
          ),
        8_000,
        25,
        'Diablo Walks the Earth in Room B Hell Exp',
      )

      // Normal, Nightmare, HC Hell, and Classic Hell MUST NOT receive 0x5A 0x12 or "Diablo Walks the Earth"!
      await new Promise<void>((r) => setTimeout(r, 150))
      for (const nonTarget of [roomANormal, roomCNm, roomDHcHell, roomEClassicHell]) {
        expect(nonTarget.client.events5A.some((e) => e.eventType === 0x12)).toBe(false)
        expect(nonTarget.client.events26.some((e) => e.text === 'Diablo Walks the Earth')).toBe(
          false,
        )
      }

      // Verify next threshold rolled & persisted atomically (`2 + 2 = 4`)
      const weOnDisk = JSON.parse(readFileSync(join(dir, 'meta', 'world-events.json'), 'utf8')) as {
        readonly buckets: Record<
          string,
          { readonly sojCount: number; readonly nextThreshold: number; readonly walkCount: number }
        >
      }
      expect(weOnDisk.buckets.sc_exp_nonladder).toMatchObject({
        sojCount: 2,
        nextThreshold: 4,
        walkCount: 1,
      })

      // Step 4: Real Hell SuperUnique encounter in Frigid Highlands (L111) -> replaced by 333:diabloclone!
      await travelViaWaypointAndWalkLandmarks(
        roomBHell.client,
        111,
        4,
        () => (roomBHell.client.seenMonsterIdsByClass.get(333)?.size ?? 0) >= 1,
      )
      expect(roomBHell.client.seenMonsterIdsByClass.get(333)?.size ?? 0).toBe(1)

      // 2nd SuperUnique in Frigid Highlands (L111 has multiple SuperUnique landmarks: Eldritch + Sharptooth/Eyeback)
      // MUST spawn unmodified -> total distinct 333:diabloclone unit count stays strictly 1!
      const view111 = cachedMapService!.loadAct({
        act: 4,
        seed: roomBHell.client.mapSeed,
        difficulty: 2,
        areaId: 111,
        revealMode: 'all',
      })
      if (view111 !== null && view111.landmarks.length >= 2) {
        const farthestLm = [...view111.landmarks].sort((a, b) => {
          const da = Math.hypot(
            view111.subOriginX + a.subX - roomBHell.client.selfX,
            view111.subOriginY + a.subY - roomBHell.client.selfY,
          )
          const db = Math.hypot(
            view111.subOriginX + b.subX - roomBHell.client.selfX,
            view111.subOriginY + b.subY - roomBHell.client.selfY,
          )
          return db - da
        })[0]!
        await walkClientTo(
          roomBHell.client,
          111,
          4,
          view111.subOriginX + farthestLm.subX,
          view111.subOriginY + farthestLm.subY,
          { stopDist: 10, timeoutMs: 8_000 },
        )
      }
      expect(roomBHell.client.seenMonsterIdsByClass.get(333)?.size ?? 0).toBe(1)

      // Step 5: One-shot per room protection vs fresh Hell room vs admin force: true!
      const walk5aCountBefore = roomBHell.client.events5A.filter((e) => e.eventType === 0x12).length
      const secondWalkRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 2 }),
      })
      expect(secondWalkRes.status).toBe(200)
      const secondWalkBody = (await secondWalkRes.json()) as {
        triggeredWalk: boolean
        triggeredRooms: number
        alreadyWalkedRooms: number
      }
      expect(secondWalkBody.triggeredWalk).toBe(true)
      expect(secondWalkBody.triggeredRooms).toBe(0)
      expect(secondWalkBody.alreadyWalkedRooms).toBe(1)
      await new Promise<void>((r) => setTimeout(r, 150))
      expect(roomBHell.client.events5A.filter((e) => e.eventType === 0x12).length).toBe(
        walk5aCountBefore,
      )

      // Fresh Hell Expansion room DOES trigger cleanly on next threshold crossing!
      const roomFFreshHell = await createAndJoinPlayer(server, {
        account: 'wex6',
        charName: 'FreshHellPal',
        roomName: 'FreshHell',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      const thirdWalkRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 2 }),
      })
      expect(thirdWalkRes.status).toBe(200)
      const thirdWalkBody = (await thirdWalkRes.json()) as {
        triggeredRooms: number
        alreadyWalkedRooms: number
      }
      expect(thirdWalkBody.triggeredRooms).toBe(1)
      expect(thirdWalkBody.alreadyWalkedRooms).toBe(1)
      await waitUntil(
        () => roomFFreshHell.client.events5A.some((e) => e.eventType === 0x12),
        6_000,
        25,
        'fresh Hell room receives walk',
      )

      // Admin force: true DOES re-arm Room B!
      const forceRes = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ gameId: roomBHell.room.gameId, force: true }),
      })
      expect(forceRes.status).toBe(200)
      const forceBody = (await forceRes.json()) as {
        target: string
        armed: boolean
        triggeredRooms: number
      }
      expect(forceBody.target).toBe('room')
      expect(forceBody.armed).toBe(true)
      expect(forceBody.triggeredRooms).toBe(1)
      await waitUntil(
        () =>
          roomBHell.client.events5A.filter((e) => e.eventType === 0x12).length > walk5aCountBefore,
        6_000,
        25,
        'force: true re-arming Room B',
      )
    }, 60_000)

    it('supports scope: global across SC+HC (excluding Classic), emitS2c0x26Notice: false, and allowMultipleWalksPerGame: true', async () => {
      const { server } = await bootServer({
        enableBattleNetEvents: true,
        worldEvents: {
          scope: 'global',
          sojThresholdMin: 1,
          sojThresholdMax: 1,
          emitS2c0x26Notice: false,
          allowMultipleWalksPerGame: true,
        },
      })

      const scHell = await createAndJoinPlayer(server, {
        account: 'weg1',
        charName: 'GlobalScPal',
        roomName: 'GlobalSc',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: true,
        ringUniqueIds: [122, 122],
      })
      const hcHell = await createAndJoinPlayer(server, {
        account: 'weg2',
        charName: 'GlobalHcPal',
        roomName: 'GlobalHc',
        difficulty: 2,
        expansion: true,
        hardcore: true,
        ladder: false,
        ringUniqueIds: [],
      })
      const classicHell = await createAndJoinPlayer(server, {
        account: 'weg3',
        charName: 'GlobalCls',
        roomName: 'GlobalClassic',
        difficulty: 2,
        expansion: false,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })

      // 1st SoJ -> both SC Ladder Hell & HC Non-Ladder Hell get 0x5A (0x11 + 0x12) with ZERO S2C 0x26!
      await sellRingOverWire(scHell.client, 122)
      for (const target of [scHell, hcHell]) {
        await waitUntil(
          () =>
            target.client.events5A.some((e) => e.eventType === 0x11 && e.arg === 1) &&
            target.client.events5A.some((e) => e.eventType === 0x12),
          8_000,
          25,
          `global walk 1 in ${target.room.name}`,
        )
        expect(
          target.client.events26.filter(
            (e) => e.text.includes('Stones of Jordan') || e.text.includes('Diablo Walks'),
          ),
        ).toEqual([])
      }
      expect(classicHell.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12)).toEqual([])

      // 2nd SoJ -> allowMultipleWalksPerGame: true re-arms BOTH Hell rooms with a 2nd 0x5A 0x12!
      await sellRingOverWire(scHell.client, 122)
      for (const target of [scHell, hcHell]) {
        await waitUntil(
          () =>
            target.client.events5A.filter((e) => e.eventType === 0x12).length >= 2 &&
            target.client.events5A.some((e) => e.eventType === 0x11 && e.arg === 2),
          8_000,
          25,
          `global walk 2 (allowMultipleWalksPerGame) in ${target.room.name}`,
        )
      }
    }, 45_000)
  })

  // ─── 4. Sandbox Mode Isolation (Issue #2201 + #2203) ───────────────────────

  describe('4. Sandbox Mode Isolation (Issue #2201 + #2203)', () => {
    it('isolates sandbox SoJ sales from live bucket/disk/rooms, blocks automatic leaks into sandbox, and handles targeted sandbox trigger-dclone cleanly', async () => {
      const { server, dir, adminUrl, authHeaders } = await bootServer({
        enableBattleNetEvents: true,
        worldEvents: {
          scope: 'mode_ladder',
          sojThresholdMin: 1,
          sojThresholdMax: 1,
          emitS2c0x26Notice: true,
        },
      })

      const liveHell = await createAndJoinPlayer(server, {
        account: 'wesb1',
        charName: 'LiveHellPal',
        roomName: 'LiveHellSb',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      const sandboxHell = await createAndJoinPlayer(server, {
        account: 'wesb2',
        charName: 'SandboxPal',
        roomName: 'SandboxHell',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [122],
      })

      // Latch Sandbox Mode ON for sandboxHell
      const latchRes = await fetch(
        `${adminUrl}/admin/api/rooms/${sandboxHell.room.gameId}/controls/sandbox`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ enabled: true }),
        },
      )
      expect(latchRes.status).toBe(200)

      // 1. Selling SoJ inside sandbox room -> ZERO bucket mutation, ZERO disk mutation, ZERO broadcasts to live room!
      const wePath = join(dir, 'meta', 'world-events.json')
      const diskBeforeSandboxSell = readFileSync(wePath, 'utf8')
      const sbSell = await sellRingOverWire(sandboxHell.client, 122)
      expect(sbSell.stillInInventory).toBe(false)
      await new Promise<void>((r) => setTimeout(r, 200))

      expect(readFileSync(wePath, 'utf8')).toBe(diskBeforeSandboxSell)
      const bucketAfterSbSell = server
        .getWorldEventsStatus()
        .buckets.find((b) => b.bucket === 'sc_exp_nonladder')!
      expect(bucketAfterSbSell.sojCount).toBe(0)
      expect(bucketAfterSbSell.walkCount).toBe(0)
      expect(bucketAfterSbSell.eligibleHellRooms).toBe(1) // sandbox room excluded from live eligible count!
      expect(liveHell.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12)).toEqual([])
      expect(sandboxHell.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12)).toEqual([])

      // 2. Live bucket increment + walk -> delivered to liveHell, NEVER leaked into sandboxHell!
      const liveWalkRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_nonladder', delta: 1 }),
      })
      expect(liveWalkRes.status).toBe(200)
      const liveWalkBody = (await liveWalkRes.json()) as {
        notifiedRooms: number
        triggeredRooms: number
      }
      expect(liveWalkBody.notifiedRooms).toBe(1)
      expect(liveWalkBody.triggeredRooms).toBe(1)

      await waitUntil(
        () =>
          liveHell.client.events5A.some((e) => e.eventType === 0x12) &&
          liveHell.client.events26.some((e) => e.text === 'Diablo Walks the Earth'),
        6_000,
        25,
        'liveHell receives automatic walk',
      )
      await new Promise<void>((r) => setTimeout(r, 150))
      expect(sandboxHell.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12)).toEqual([])

      // 3. Explicit targeted trigger-dclone on sandbox room:
      //    (a) resetThreshold: true MUST reject with 400 BAD_REQUEST BEFORE arming!
      const badSbReset = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ gameId: sandboxHell.room.gameId, resetThreshold: true }),
      })
      expect(badSbReset.status).toBe(400)
      expect(((await badSbReset.json()) as { code: string }).code).toBe('BAD_REQUEST')
      expect(sandboxHell.client.events5A.some((e) => e.eventType === 0x12)).toBe(false)

      //    (b) Without resetThreshold -> arms ONLY sandbox room without mutating live bucket or world-events.json!
      const bucketBeforeSbTrigger = server
        .getWorldEventsStatus()
        .buckets.find((b) => b.bucket === 'sc_exp_nonladder')!
      const diskBeforeSbTrigger = readFileSync(wePath, 'utf8')
      const liveWalksBefore = liveHell.client.events5A.filter((e) => e.eventType === 0x12).length

      const sbTriggerRes = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ gameId: sandboxHell.room.gameId, reason: 'sandbox DClone test' }),
      })
      expect(sbTriggerRes.status).toBe(200)
      const sbTriggerBody = (await sbTriggerRes.json()) as {
        ok: boolean
        target: string
        sandbox: boolean
        armed: boolean
        triggeredRooms: number
        walkCount: number
        nextThreshold: number
      }
      expect(sbTriggerBody.ok).toBe(true)
      expect(sbTriggerBody.target).toBe('room')
      expect(sbTriggerBody.sandbox).toBe(true)
      expect(sbTriggerBody.armed).toBe(true)
      expect(sbTriggerBody.triggeredRooms).toBe(1)
      expect(sbTriggerBody.walkCount).toBe(bucketBeforeSbTrigger.walkCount)
      expect(sbTriggerBody.nextThreshold).toBe(bucketBeforeSbTrigger.nextThreshold)

      await waitUntil(
        () =>
          sandboxHell.client.events5A.some((e) => e.eventType === 0x12) &&
          sandboxHell.client.events26.some((e) => e.text === 'Diablo Walks the Earth'),
        6_000,
        25,
        'sandbox room receives explicit admin trigger',
      )
      expect(readFileSync(wePath, 'utf8')).toBe(diskBeforeSbTrigger)
      const bucketAfterSbTrigger = server
        .getWorldEventsStatus()
        .buckets.find((b) => b.bucket === 'sc_exp_nonladder')!
      expect(bucketAfterSbTrigger.walkCount).toBe(bucketBeforeSbTrigger.walkCount)
      expect(bucketAfterSbTrigger.lastWalkAt).toBe(bucketBeforeSbTrigger.lastWalkAt)
      expect(bucketAfterSbTrigger.nextThreshold).toBe(bucketBeforeSbTrigger.nextThreshold)
      expect(liveHell.client.events5A.filter((e) => e.eventType === 0x12).length).toBe(
        liveWalksBefore,
      )
    }, 45_000)
  })

  // ─── 5. Admin HTTP API Auth, Validation, Single-Walk-Per-Call & Concurrency ─

  describe('5. Admin HTTP API Auth, Validation Matrix, Single-Walk-Per-Call, ROOM_CLOSING & Concurrency', () => {
    it('enforces Bearer auth, rejects ?token=, validates request payloads, enforces single-walk-per-call on +300, handles ROOM_CLOSING, logs audit JSONL, and serializes concurrent increments', async () => {
      const dir = makeTempRealmDir('we-admin-')
      tempDirs.push(dir)
      const base = new FileRealmStorage({ dataDir: dir })
      await base.init('we-admin-init')

      let holdCloseSaveForChar: string | null = null
      const closeGate: { started: (() => void) | null; release: (() => void) | null } = {
        started: null,
        release: null,
      }
      const wrappedChars: CharacterStore = {
        listByAccount: (a) => base.characters.listByAccount(a),
        listAll: () => base.characters.listAll(),
        get: (c) => base.characters.get(c),
        getMeta: (c) => base.characters.getMeta(c),
        create: (m, b, o) => base.characters.create(m, b, o),
        saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
          if (holdCloseSaveForChar === charName) {
            closeGate.started?.()
            await new Promise<void>((res) => {
              closeGate.release = res
            })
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
      const wrappedStorage: RealmStorage = {
        accounts: base.accounts,
        characters: wrappedChars,
        locks: base.locks,
        ladder: base.ladder,
        sessions: base.sessions,
        stats: base.stats,
      }

      const { server, adminUrl, authHeaders, auditLogPath } = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 75, sojThresholdMax: 120 },
        storageOverride: wrappedStorage,
      })

      // 1. Auth checks: missing token, wrong token, and ?token= query param -> 401
      for (const [method, path, body] of [
        ['GET', '/admin/api/world-events', undefined],
        ['GET', `/admin/api/world-events?token=${ADMIN_TOKEN}`, undefined],
        ['POST', '/admin/api/world-events/soj', JSON.stringify({ bucket: 'sc_exp_ladder', delta: 1 })],
        [
          'POST',
          `/admin/api/world-events/soj?token=${ADMIN_TOKEN}`,
          JSON.stringify({ bucket: 'sc_exp_ladder', delta: 1 }),
        ],
        [
          'POST',
          '/admin/api/world-events/trigger-dclone',
          JSON.stringify({ bucket: 'sc_exp_ladder' }),
        ],
      ] as const) {
        const res = await fetch(`${adminUrl}${path}`, {
          method,
          ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body } : {}),
        })
        expect(res.status, `${method} ${path}`).toBe(401)
        assertSecurityHeaders(res)
      }

      // 2. Validation matrix on POST /admin/api/world-events/soj (all -> 400 BAD_REQUEST)
      const invalidSojBodies: ReadonlyArray<Record<string, unknown>> = [
        { bucket: 'sc_exp_ladder' }, // none of delta/sojCount/nextThreshold
        { delta: 1 }, // missing bucket when scope !== 'global'
        { bucket: 'global', delta: 1 }, // invalid bucket for mode_ladder scope
        { bucket: 'sc_exp_ladder', delta: 1, sojCount: 5 }, // mutually exclusive
        { bucket: 'sc_exp_ladder', delta: 0 },
        { bucket: 'sc_exp_ladder', delta: -1 },
        { bucket: 'sc_exp_ladder', delta: 10_001 },
        { bucket: 'sc_exp_ladder', delta: 1.5 },
        { bucket: 'sc_exp_ladder', sojCount: -1 },
        { bucket: 'sc_exp_ladder', sojCount: MAX_WORLD_EVENT_SOJ_COUNT + 1 },
        { bucket: 'sc_exp_ladder', nextThreshold: 0 },
        { bucket: 'sc_exp_ladder', nextThreshold: MAX_WORLD_EVENT_NEXT_THRESHOLD + 1 },
        { bucket: 'sc_exp_ladder', delta: 1, broadcast: 'yes' },
        { bucket: 'sc_exp_ladder', delta: 1, triggerIfReached: 1 },
        { bucket: 'sc_exp_ladder', delta: 1, reason: 123 },
      ]
      for (let i = 0; i < invalidSojBodies.length; i++) {
        const res = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(invalidSojBodies[i]),
        })
        expect(res.status, `invalidSojBodies[${i}]`).toBe(400)
        expect(((await res.json()) as { code: string }).code).toBe('BAD_REQUEST')
      }

      // Overflow guard: sojCount + delta > MAX_WORLD_EVENT_SOJ_COUNT -> 400 BAD_REQUEST
      const setNearMax = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'hc_exp_ladder', sojCount: MAX_WORLD_EVENT_SOJ_COUNT - 2 }),
      })
      expect(setNearMax.status).toBe(200)
      const overflowRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'hc_exp_ladder', delta: 5 }),
      })
      expect(overflowRes.status).toBe(400)
      expect(((await overflowRes.json()) as { code: string }).code).toBe('BAD_REQUEST')

      // 3. Calibration vs Single-Walk-Per-Call (+300 across multiple 75..120 intervals!)
      const calRes = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'sc_exp_ladder', sojCount: 0, nextThreshold: 80 }),
      })
      expect(calRes.status).toBe(200)
      const calSnap = server
        .getWorldEventsStatus()
        .buckets.find((b) => b.bucket === 'sc_exp_ladder')!
      expect(calSnap.lastSojSoldAt).toBeNull()

      const bigJump = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          bucket: 'sc_exp_ladder',
          delta: 300,
          reason: 'multi-interval single-walk check',
        }),
      })
      expect(bigJump.status).toBe(200)
      const bigBody = (await bigJump.json()) as {
        ok: boolean
        sojCount: number
        walkCount: number
        triggeredWalk: boolean
        nextThreshold: number
      }
      expect(bigBody.ok).toBe(true)
      expect(bigBody.sojCount).toBe(300)
      expect(bigBody.triggeredWalk).toBe(true)
      expect(bigBody.walkCount).toBe(1) // SINGLE walk per call even for +300!
      expect(bigBody.nextThreshold).toBeGreaterThanOrEqual(375)
      expect(bigBody.nextThreshold).toBeLessThanOrEqual(420)

      // Explicit sojCount + nextThreshold + triggerIfReached: true triggers walk AND rolls nextThreshold!
      const trigCal = await fetch(`${adminUrl}/admin/api/world-events/soj`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          bucket: 'sc_exp_ladder',
          sojCount: 500,
          nextThreshold: 500,
          triggerIfReached: true,
        }),
      })
      expect(trigCal.status).toBe(200)
      const trigCalBody = (await trigCal.json()) as {
        walkCount: number
        triggeredWalk: boolean
        nextThreshold: number
      }
      expect(trigCalBody.triggeredWalk).toBe(true)
      expect(trigCalBody.walkCount).toBe(2)
      expect(trigCalBody.nextThreshold).toBeGreaterThanOrEqual(575)
      expect(trigCalBody.nextThreshold).toBeLessThanOrEqual(620)

      // 4. trigger-dclone validation, ROOM_NOT_ELIGIBLE (Normal/NM/Classic), GAME_NOT_FOUND, bucket: 'all', ROOM_CLOSING
      for (const badBody of [
        {}, // neither gameId nor bucket for mode_ladder
        { gameId: 1, bucket: 'sc_exp_ladder' }, // mutually exclusive
        { gameId: 0 },
        { bucket: 'global' }, // invalid bucket for mode_ladder
        { bucket: 'sc_exp_ladder', force: 'yes' },
        { bucket: 'sc_exp_ladder', resetThreshold: 1 },
      ]) {
        const res = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(badBody),
        })
        expect(res.status).toBe(400)
        expect(((await res.json()) as { code: string }).code).toBe('BAD_REQUEST')
      }

      const r404 = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ gameId: 99999 }),
      })
      expect(r404.status).toBe(404)
      expect(((await r404.json()) as { code: string }).code).toBe('GAME_NOT_FOUND')

      const normRoom = await createAndJoinPlayer(server, {
        account: 'weadm1',
        charName: 'AdmNormPal',
        roomName: 'AdmNorm',
        difficulty: 0,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      const classicRoom = await createAndJoinPlayer(server, {
        account: 'weadm2',
        charName: 'AdmClsPal',
        roomName: 'AdmCls',
        difficulty: 2,
        expansion: false,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      for (const ineligibleId of [normRoom.room.gameId, classicRoom.room.gameId]) {
        const res = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ gameId: ineligibleId }),
        })
        expect(res.status).toBe(400)
        expect(((await res.json()) as { code: string }).code).toBe('ROOM_NOT_ELIGIBLE')
      }

      // bucket: 'all' with resetThreshold: true updates all 4 mode_ladder buckets!
      const allRes = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bucket: 'all', resetThreshold: true, reason: 'event night' }),
      })
      expect(allRes.status).toBe(200)
      const allBody = (await allRes.json()) as {
        ok: boolean
        target: string
        buckets: readonly string[]
      }
      expect(allBody.ok).toBe(true)
      expect(allBody.target).toBe('all')
      expect(allBody.buckets).toHaveLength(4)

      // 409 ROOM_CLOSING check while force-close save is in-flight!
      const closingRoom = await createAndJoinPlayer(server, {
        account: 'weadm3',
        charName: 'ClosingPal',
        roomName: 'ClosingHell',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      // Dirty player save via AddStatPoint after seeding statpts so force-close triggers saveD2s
      await closingRoom.client.flow.leaveToLobby()
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('ClosingPal')) === null,
        8_000,
        25,
      )
      await seedCharacterAttributes(server, 'ClosingPal', { statpts: 5 })
      await closingRoom.client.flow.selectCharacter('ClosingPal')
      await closingRoom.client.flow.createGame({ name: 'ClosingHell2', difficulty: 2, maxPlayers: 8 })
      const closingAdapter = await closingRoom.client.flow.joinGame('ClosingHell2')
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('ClosingPal'))?.state === 'ingame',
        8_000,
        25,
      )
      const closingRoomRec = server.listRooms().find((r) => r.name === 'ClosingHell2')!
      closingAdapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
      await new Promise<void>((r) => setTimeout(r, 150))

      const closeSaveStarted = new Promise<void>((res) => {
        closeGate.started = res
      })
      holdCloseSaveForChar = 'ClosingPal'
      const closeReq = fetch(`${adminUrl}/admin/api/rooms/${closingRoomRec.gameId}/close`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reason: 'hold closing' }),
      })
      try {
        await closeSaveStarted

        const r409Closing = await fetch(`${adminUrl}/admin/api/world-events/trigger-dclone`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ gameId: closingRoomRec.gameId }),
        })
        expect(r409Closing.status).toBe(409)
        expect(((await r409Closing.json()) as { code: string }).code).toBe('ROOM_CLOSING')
      } finally {
        holdCloseSaveForChar = null
        closeGate.release?.()
      }
      expect((await closeReq).status).toBe(200)

      // 5. Concurrent Promise.all serialization: 12 concurrent delta: 1 calls -> exact sum +12 & all audit entries fsynced!
      const startSoj = server
        .getWorldEventsStatus()
        .buckets.find((b) => b.bucket === 'hc_exp_nonladder')!.sojCount
      const concurrentResponses = await Promise.all(
        Array.from({ length: 12 }, (_, idx) =>
          fetch(`${adminUrl}/admin/api/world-events/soj`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              bucket: 'hc_exp_nonladder',
              delta: 1,
              triggerIfReached: false,
              reason: `conc-${idx}`,
            }),
          }).then(async (res) => ({
            status: res.status,
            body: (await res.json()) as { readonly sojCount: number },
          })),
        ),
      )
      for (let i = 0; i < concurrentResponses.length; i++) {
        expect(concurrentResponses[i]!.status).toBe(200)
      }
      const returnedCounts = concurrentResponses
        .map((r) => r.body.sojCount)
        .sort((a, b) => a - b)
      expect(returnedCounts).toEqual(Array.from({ length: 12 }, (_, idx) => startSoj + idx + 1))
      expect(
        server
          .getWorldEventsStatus()
          .buckets.find((b) => b.bucket === 'hc_exp_nonladder')!.sojCount,
      ).toBe(startSoj + 12)

      // Verify fsynced audit JSONL captured successes + failures cleanly
      const auditEntries = readDiskAuditEntries(auditLogPath)
      const concAudits = auditEntries.filter(
        (e) =>
          e.path === '/admin/api/world-events/soj' &&
          e.ok &&
          typeof e.params.reason === 'string' &&
          e.params.reason.startsWith('conc-'),
      )
      expect(concAudits).toHaveLength(12)
      expect(
        auditEntries.some(
          (e) => e.path === '/admin/api/world-events/trigger-dclone' && !e.ok && e.statusCode === 409,
        ),
      ).toBe(true)
      expect(
        auditEntries.some(
          (e) => e.path === '/admin/api/world-events/trigger-dclone' && e.ok && e.params.bucket === 'all',
        ),
      ).toBe(true)
    }, 45_000)
  })

  // ─── 6. Real OS node:worker_threads Cross-Worker Verification ─────────────

  describe('6. Real OS node:worker_threads Cross-Worker Driver', () => {
    it('delivers cross-worker SoJ sale -> DClone walk -> 333:diabloclone spawn, enforces sandbox isolation, survives worker crash, and reloads across restart', async () => {
      const runnerBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
      const driverPath = resolve(
        process.cwd(),
        'tests',
        'realm-server',
        'world-events-worker-driver.ts',
      )
      const { stdout, stderr } = await spawnWithGroupTimeout(runnerBin, [driverPath], {
        cwd: process.cwd(),
        timeoutMs: 90_000,
        label: 'world-events-worker-driver',
      })
      const markerLine = stdout
        .split('\n')
        .find((line) => line.startsWith('WORLD_EVENTS_WORKER_RESULT:'))
      expect(markerLine, `Missing marker.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`).toBeDefined()
      const res = JSON.parse(
        markerLine!.slice('WORLD_EVENTS_WORKER_RESULT:'.length),
      ) as {
        readonly ok: boolean
        readonly isSharedArrayBuffer: boolean
        readonly workerIdA: number
        readonly workerIdB: number
        readonly threadIdA: number
        readonly threadIdB: number
        readonly antiBuybackShopAddedSoj: boolean
        readonly roomAReceivedWalk: boolean
        readonly dcloneSpawnedInRoomB: boolean
        readonly sandboxMutatedFile: boolean
        readonly sandboxLeakedToRoomB: boolean
        readonly postCrashTriggerStatus: number
        readonly postCrashTriggeredRooms: number
        readonly reloadedStatus: number
        readonly reloadedSojCount: number
        readonly reloadedNextThreshold: number
        readonly reloadedWalkCount: number
      }

      expect(res.ok).toBe(true)
      expect(res.isSharedArrayBuffer).toBe(true)
      expect(res.threadIdA).toBeGreaterThan(0)
      expect(res.threadIdB).toBeGreaterThan(0)
      expect(res.workerIdA).not.toBe(res.workerIdB)
      expect(res.threadIdA).not.toBe(res.threadIdB)
      expect(res.antiBuybackShopAddedSoj).toBe(false)
      expect(res.roomAReceivedWalk).toBe(false)
      expect(res.dcloneSpawnedInRoomB).toBe(true)
      expect(res.sandboxMutatedFile).toBe(false)
      expect(res.sandboxLeakedToRoomB).toBe(false)
      expect(res.postCrashTriggerStatus).toBe(200)
      expect(res.postCrashTriggeredRooms).toBe(1)
      expect(res.reloadedStatus).toBe(200)
      expect(res.reloadedSojCount).toBe(1)
      expect(res.reloadedNextThreshold).toBe(2)
      expect(res.reloadedWalkCount).toBe(2)
    }, 95_000)
  })

  // ─── 7. Gate 2 Challenger Regressions & Mode Scope Aggregation ─────────────

  describe('7. Gate 2 Challenger Regressions & Mode Scope Aggregation', () => {
    it('Bug #1 regression: endGame() unregisters SuperUnique override and no-resell SoJ hook when reusing (m, pGame)', () => {
      const game1 = new D2gsKernelBridge113c({
        initSeed: 42,
        objectSeed: 12345,
        difficulty: 2,
        expansion: true,
        act: 0,
        areaId: 3,
        enableBattleNetEvents: true,
        tables: TABLES,
      })
      const conn1 = game1.connectD2gsAdapter({
        defaultCharName: 'ReuseOne',
        defaultCharClass: 3,
      })
      for (let i = 0; i < 3; i++) game1.stepFrame()
      expect(conn1.handle.getPlayerPtr()).toBeGreaterThan(0)
      expect(hasBattleNetNoResellSoj113c(game1.m, game1.pGame)).toBe(true)

      const walk = game1.triggerRealmDiabloWalks({ emitS2c0x26: false })
      expect(walk.armed).toBe(true)
      expect(game1.endGame()).toBe(true)
      expect(hasBattleNetNoResellSoj113c(game1.m, game1.pGame)).toBe(false)

      // Game 2 reuses the exact same (m, pGame) with enableBattleNetEvents: false ->
      // spawning SuperUnique #0 (Bishibosh) MUST NOT spawn leaked 333:diabloclone!
      const game2 = new D2gsKernelBridge113c({
        memory: game1.m,
        pGame: game1.pGame,
        difficulty: 2,
        expansion: true,
        act: 0,
        areaId: 3,
        enableBattleNetEvents: false,
        tables: TABLES,
      })
      try {
        expect(hasBattleNetNoResellSoj113c(game2.m, game2.pGame)).toBe(false)
        const conn2 = game2.connectD2gsAdapter({
          defaultCharName: 'ReuseTwo',
          defaultCharClass: 3,
        })
        for (let i = 0; i < 3; i++) game2.stepFrame()
        const pPlayer2 = conn2.handle.getPlayerPtr() >>> 0
        const pRoom2 = UNITS_GetRoom113c(game2.m, pPlayer2) >>> 0
        const px2 = UNITS_GetX113c(game2.m, pPlayer2) | 0
        const py2 = UNITS_GetY113c(game2.m, pPlayer2) | 0
        const pSuperUnique = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
          game2.m,
          game2.pGame,
          pRoom2,
          (px2 + 2) | 0,
          py2,
          0,
        )
        expect(pSuperUnique).toBeGreaterThan(0)
        const spawnedClassId = game2.m.u32((pSuperUnique + 0x04) >>> 0) >>> 0
        expect(spawnedClassId).not.toBe(333)
      } finally {
        game2.endGame()
      }
    }, 30_000)

    it('Bug #2 regression: named pipe (FIFO) at meta/world-events.json fails closed promptly (<1s) with 500 STORAGE_ERROR without quarantining or overwriting', async () => {
      if (process.platform === 'win32') return
      const dir = makeTempRealmDir('we-fifo-')
      tempDirs.push(dir)
      const metaDir = join(dir, 'meta')
      mkdirSync(metaDir, { recursive: true })
      const fifoPath = join(metaDir, 'world-events.json')
      execFileSync('mkfifo', [fifoPath])
      expect(lstatSync(fifoPath).isFIFO()).toBe(true)

      const store = new FileWorldEventStore(dir)
      const tStore0 = Date.now()
      await expect(store.read()).rejects.toMatchObject({
        code: 'STORAGE_ERROR',
        httpStatus: 500,
      })
      expect(Date.now() - tStore0).toBeLessThan(1_000)

      const manager = new WorldEventManager({
        enabled: true,
        dataDir: dir,
        config: {
          scope: 'mode_ladder',
          sojThresholdMin: 75,
          sojThresholdMax: 120,
          emitS2c0x26Notice: true,
          allowMultipleWalksPerGame: false,
        },
        logger: createRealmLogger({ level: 'silent' }),
      })
      const tMgr0 = Date.now()
      await expect(manager.init()).rejects.toMatchObject({
        code: 'STORAGE_ERROR',
        httpStatus: 500,
      })
      expect(Date.now() - tMgr0).toBeLessThan(1_000)

      // FIFO MUST remain untouched and never quarantined or overwritten!
      expect(lstatSync(fifoPath).isFIFO()).toBe(true)
      expect(
        readdirSync(metaDir).some((name) => name.startsWith('world-events.json.corrupt.')),
      ).toBe(false)
    }, 15_000)

    it('Bug #3 regression: hostile primitive-conversion objects ({toString:123, valueOf:123}) never crash config, store boot quarantine, or Admin HTTP API with TypeError/500', async () => {
      const dir = makeTempRealmDir('we-hostile-')
      tempDirs.push(dir)

      // 1. resolveRealmServerConfig throws RangeError (NOT TypeError) on hostile scope object
      let scopeErr: unknown = null
      try {
        resolveRealmServerConfig({
          host: '127.0.0.1',
          tls: false,
          dataDir: dir,
          worldEvents: {
            scope: { toString: 123, valueOf: 123 } as never,
          },
        })
      } catch (err) {
        scopeErr = err
      }
      expect(scopeErr).toBeInstanceOf(RangeError)
      expect(scopeErr).not.toBeInstanceOf(TypeError)

      // 2. Hostile schemaVersion object in meta/world-events.json quarantines cleanly instead of crashing boot
      const metaDir = join(dir, 'meta')
      mkdirSync(metaDir, { recursive: true })
      writeFileSync(
        join(metaDir, 'world-events.json'),
        '{"schemaVersion":{"toString":123,"valueOf":123},"buckets":{}}',
        'utf8',
      )
      const logs: RealmLogEntry[] = []
      const { adminUrl, authHeaders } = await bootServer({
        dir,
        enableBattleNetEvents: true,
        worldEvents: { scope: 'mode_ladder', sojThresholdMin: 10, sojThresholdMax: 10 },
        logSink: (entry) => logs.push(entry),
      })
      expect(
        logs.some((l) => l.level === 'error' && l.alert === 'CORRUPT_WORLD_EVENTS_STATE'),
      ).toBe(true)
      expect(
        readdirSync(metaDir).some((name) => name.startsWith('world-events.json.corrupt.')),
      ).toBe(true)

      // 3. Admin HTTP API returns 400 BAD_REQUEST (NOT 500 INTERNAL_ERROR) for hostile primitive-conversion payloads
      const hostilePayloads: ReadonlyArray<readonly [string, string]> = [
        ['/admin/api/world-events/soj', '{"bucket":{"toString":123,"valueOf":123},"delta":1}'],
        ['/admin/api/world-events/trigger-dclone', '{"bucket":{"toString":123,"valueOf":123}}'],
        ['/admin/api/world-events/trigger-dclone', '{"gameId":{"toString":123,"valueOf":123}}'],
      ]
      for (let i = 0; i < hostilePayloads.length; i++) {
        const [endpoint, rawBody] = hostilePayloads[i]!
        const res = await fetch(`${adminUrl}${endpoint}`, {
          method: 'POST',
          headers: authHeaders,
          body: rawBody,
        })
        expect(res.status, `${endpoint} payload[${i}]`).toBe(400)
        expect(((await res.json()) as { code: string }).code).toBe('BAD_REQUEST')
      }
    }, 25_000)

    it('Reviewer Minor #2: runtime room aggregation for scope: mode shares sc_exp across Ladder and Non-Ladder while isolating hc_exp', async () => {
      const { server, adminUrl } = await bootServer({
        enableBattleNetEvents: true,
        worldEvents: {
          scope: 'mode',
          sojThresholdMin: 1,
          sojThresholdMax: 1,
          emitS2c0x26Notice: true,
        },
      })

      const scLadder = await createAndJoinPlayer(server, {
        account: 'wemode1',
        charName: 'ModeScLad',
        roomName: 'ModeScLadRm',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: true,
        ringUniqueIds: [122],
      })
      const scNonLadder = await createAndJoinPlayer(server, {
        account: 'wemode2',
        charName: 'ModeScNl',
        roomName: 'ModeScNlRm',
        difficulty: 2,
        expansion: true,
        hardcore: false,
        ladder: false,
        ringUniqueIds: [],
      })
      const hcLadder = await createAndJoinPlayer(server, {
        account: 'wemode3',
        charName: 'ModeHcLad',
        roomName: 'ModeHcLadRm',
        difficulty: 2,
        expansion: true,
        hardcore: true,
        ladder: true,
        ringUniqueIds: [],
      })

      // Status snapshot reflects scope: 'mode' buckets ['sc_exp', 'hc_exp'] with exact room counts
      const statusBefore = (await (
        await fetch(`${adminUrl}/admin/api/world-events`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as WorldEventsStatusSnapshot & { readonly ok: boolean }
      expect(statusBefore.ok).toBe(true)
      expect(statusBefore.scope).toBe('mode')
      expect(statusBefore.buckets.map((b) => b.bucket)).toEqual(['sc_exp', 'hc_exp'])
      expect(statusBefore.buckets.find((b) => b.bucket === 'sc_exp')).toMatchObject({
        activeExpansionRooms: 2,
        eligibleHellRooms: 2,
        sojCount: 0,
      })
      expect(statusBefore.buckets.find((b) => b.bucket === 'hc_exp')).toMatchObject({
        activeExpansionRooms: 1,
        eligibleHellRooms: 1,
        sojCount: 0,
      })

      // SC Ladder sells SoJ -> BOTH SC Ladder and SC Non-Ladder receive 0x5A (0x11 + 0x12) + 0x26; HC Ladder stays isolated!
      await sellRingOverWire(scLadder.client, 122)

      for (const scRoom of [scLadder, scNonLadder]) {
        await waitUntil(
          () =>
            scRoom.client.events5A.some((e) => e.eventType === 0x11 && e.arg === 1) &&
            scRoom.client.events5A.some((e) => e.eventType === 0x12 && e.arg === 0) &&
            scRoom.client.events26.some((e) => e.text === '1 Stones of Jordan Sold to Merchants') &&
            scRoom.client.events26.some((e) => e.text === 'Diablo Walks the Earth'),
          8_000,
          25,
          `scope: mode sc_exp broadcast & walk to ${scRoom.room.name}`,
        )
      }

      await new Promise<void>((r) => setTimeout(r, 150))
      expect(
        hcLadder.client.events5A.filter((e) => e.eventType === 0x11 || e.eventType === 0x12),
      ).toEqual([])
      expect(
        hcLadder.client.events26.filter(
          (e) => e.text.includes('Stones of Jordan') || e.text.includes('Diablo Walks'),
        ),
      ).toEqual([])

      const statusAfter = server.getWorldEventsStatus()
      expect(statusAfter.buckets.find((b) => b.bucket === 'sc_exp')).toMatchObject({
        sojCount: 1,
        walkCount: 1,
      })
      expect(statusAfter.buckets.find((b) => b.bucket === 'hc_exp')).toMatchObject({
        sojCount: 0,
        walkCount: 0,
      })
    }, 35_000)
  })
})
