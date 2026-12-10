/**
 * @file tests/oracle/k5/phase2e-full-drlg-kernel.test.ts
 * `[K5 / #2031]` Phase 2E-2 live full-DRLG kernel cutover integration gate:
 * 1. Plain-data `drlg-bundle.{json,bin}` -> `MapService` -> `LocalKernelD2gsAdapter113c` ->
 *    `D2gsKernelBridge113c` multi-room DRLG walking across room boundaries (`0x07`/`0x08` + dynamic units).
 * 2. Native kernel `C2S 0x49` same-Act (`1 -> 3`) and cross-Act (`1 -> 40 -> 75 -> 103 -> 109`)
 *    waypoint traversal + `.d2s` `activeAct` persistence via `LocalKernelD2gsAdapter113c.exportD2s()`.
 * 3. Native kernel `C2S 0x20` Town Portal scroll (`tsc`) in Blood Moor spawning linked field+town
 *    portals (`0x51`/`0x60`/`0x82`) + native `C2S 0x13` roundtrip & portal collapse.
 * 4. 2-client live-join sync (`0x5B` join, `0x59` peer assign, shared room `0x0F`/`0x0D`/`0x26`,
 *    shared monster combat + `0x9C` drop broadcast, `0x69` disconnect -> peer `0x5C`).
 * 5. Bridge-emitted Huffman wire `.d2cap` deterministic roundtrip through `replayD2CapText(..., { strict: true })`.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { COLLISION_CheckMaskWithPattern1_113c } from '../../../src/d2kern-113c/common/collision.ts'
import {
  DUNGEON_GetAdjacentRoomsListFromRoom113c,
  DUNGEON_GetLevelIdFromRoom113c,
} from '../../../src/d2kern-113c/common/dungeon.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/d2kern-113c/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import { OBJECTS_DispatchPresetObjectSpawner_6FC4E830_113c } from '../../../src/d2kern-113c/game/k2-w3b2-113c.ts'
import { OBJECTS_SpawnChestClusterInRoom_6FC52DF0_113c } from '../../../src/d2kern-113c/game/k2-w4b1-113c.ts'
import { hydrateD2GameQuestDescriptorData113c } from '../../../src/d2kern-113c/game/quests-join-113c.ts'
import { initD2GameGlobalsInMem113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { D2ActiveRoomStrc, D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import type { DrlgBundleData113c } from '../../../src/d2kern-113c/tables/drlg-datatbls-113c.ts'
import { isWaypointObjectClassIdInMem113c } from '../../../src/d2kern-113c/tables/phase2d-datatbls-113c.ts'
import {
  createDefaultWaypointData,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type ItemData,
  type ServerEvent,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  WAYPOINT_AREA_IDS_113C,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { replayD2CapText } from '../../../tools/netproto-replay.ts'
import {
  loadHydratedSnapshotMemory113c,
  loadSnapshotFile113c,
} from '../../../tools/oracle/kern-replay/snapshot-loader.ts'

const REPO_ROOT = resolve(__dirname, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const DRLG_BUNDLE_JSON_PATH = resolve(TILES_PACK_DIR, 'drlg-bundle.json')
const DRLG_BUNDLE_BIN_PATH = resolve(TILES_PACK_DIR, 'drlg-bundle.bin')
const DATATBLS_IMG_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz')
const REAL_TOWN_SNAP_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/k1/replay/a1-town-walk.snap-f002.ndjson.gz')

let cachedBundle: DrlgBundleData113c | null = null
function loadPackedDrlgBundleData(): DrlgBundleData113c {
  if (cachedBundle !== null) return cachedBundle
  cachedBundle = {
    manifestJson: readFileSync(DRLG_BUNDLE_JSON_PATH, 'utf8'),
    binData: new Uint8Array(readFileSync(DRLG_BUNDLE_BIN_PATH)),
  }
  return cachedBundle
}

function encodeC2sRun(x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(5)
  pkt[0] = 0x03
  const dv = new DataView(pkt.buffer)
  dv.setUint16(1, x & 0xffff, true)
  dv.setUint16(3, y & 0xffff, true)
  return pkt
}

function encodeC2sInteract(unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(9)
  pkt[0] = 0x13
  const dv = new DataView(pkt.buffer)
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return pkt
}

function encodeC2sWaypoint(waypointUnitId: number, destAreaId: number): Uint8Array {
  const pkt = new Uint8Array(9)
  pkt[0] = 0x49
  const dv = new DataView(pkt.buffer)
  dv.setUint32(1, waypointUnitId >>> 0, true)
  dv.setUint32(5, destAreaId >>> 0, true)
  return pkt
}

function encodeC2sUseItem(itemId: number, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(13)
  pkt[0] = 0x20
  const dv = new DataView(pkt.buffer)
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint32(5, x >>> 0, true)
  dv.setUint32(9, y >>> 0, true)
  return pkt
}

function encodeC2sChat(text: string): Uint8Array {
  const pkt = new Uint8Array(3 + text.length + 3)
  pkt[0] = 0x15
  pkt[1] = 0x01
  pkt[2] = 0x00
  for (let i = 0; i < text.length; i++) {
    pkt[3 + i] = text.charCodeAt(i) & 0x7f
  }
  pkt[3 + text.length] = 0
  pkt[3 + text.length + 1] = 0
  pkt[3 + text.length + 2] = 0
  return pkt
}

function encodeC2sLeftAttackOnUnit(unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(9)
  pkt[0] = 0x06
  const dv = new DataView(pkt.buffer)
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return pkt
}

function encodeC2sPing(tickMs: number): Uint8Array {
  const pkt = new Uint8Array(13)
  pkt[0] = 0x6d
  const dv = new DataView(pkt.buffer)
  dv.setUint32(1, tickMs >>> 0, true)
  dv.setUint32(5, 0, true)
  dv.setUint32(9, 0, true)
  return pkt
}

function setAllTownAndColdPlainsWaypoints(waypointsRaw: Uint8Array, difficulty: 0 | 1 | 2): void {
  const targets = [1, 3, 40, 75, 103, 109]
  for (const areaId of targets) {
    const wpIdx = WAYPOINT_AREA_IDS_113C.indexOf(areaId)
    if (wpIdx < 0) continue
    const byteIdx = 8 + difficulty * 24 + 2 + (wpIdx >> 3)
    waypointsRaw[byteIdx] = (waypointsRaw[byteIdx]! | (1 << (wpIdx & 7))) & 0xff
  }
}

function findObjectInActiveRooms(
  bridge: D2gsKernelBridge113c,
  predicate: (pObj: number, classId: number, x: number, y: number) => boolean,
): { readonly pObj: number; readonly unitId: number; readonly classId: number; readonly x: number; readonly y: number } | null {
  const m = bridge.m
  const objHashBase = (bridge.pGame + 0x1520) >>> 0
  for (let b = 0; b < 128; b++) {
    let pObj = m.u32((objHashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pObj !== 0 && guard++ < 256) {
      const classId = m.get(pObj, D2UnitStrc.dwClassId) >>> 0
      const x = UNITS_GetX113c(m, pObj) & 0xffff
      const y = UNITS_GetY113c(m, pObj) & 0xffff
      if (predicate(pObj, classId, x, y)) {
        return {
          pObj,
          unitId: m.get(pObj, D2UnitStrc.dwUnitId) >>> 0,
          classId,
          x,
          y,
        }
      }
      pObj = m.get(pObj, D2UnitStrc.pGameHashNext) >>> 0
    }
  }
  return null
}

function walkPlayerToward(
  bridge: D2gsKernelBridge113c,
  clientId: number,
  pPlayer: number,
  targetX: number,
  targetY: number,
  maxSteps = 90,
  stopDist = 3,
): { readonly x: number; readonly y: number } {
  for (let i = 0; i < maxSteps; i++) {
    const curX = UNITS_GetX113c(bridge.m, pPlayer) | 0
    const curY = UNITS_GetY113c(bridge.m, pPlayer) | 0
    const dist = Math.hypot(targetX - curX, targetY - curY)
    if (dist <= stopDist) {
      return { x: curX, y: curY }
    }
    if (i % 6 === 0) {
      const dx = targetX - curX
      const dy = targetY - curY
      const scale = dist > 14 ? 14 / dist : 1
      const stepX = Math.round(curX + dx * scale)
      const stepY = Math.round(curY + dy * scale)
      bridge.feedC2SPacket(clientId, encodeC2sRun(stepX, stepY))
    }
    bridge.stepFrame()
  }
  return {
    x: UNITS_GetX113c(bridge.m, pPlayer) | 0,
    y: UNITS_GetY113c(bridge.m, pPlayer) | 0,
  }
}

function makeTpScrollItem(gridX = 0, gridY = 0): ItemData {
  return {
    opcode: 0x9c,
    action: 0,
    category: 0,
    id: 0,
    itemId: 0,
    code: 'tsc',
    rawCode: 'tsc ',
    invWidth: 1,
    invHeight: 1,
    version: 101,
    location: 0,
    container: 'inventory',
    storePage: 1,
    storagePage: 1,
    bodyLoc: 0,
    equippedSlot: 0,
    gridX,
    gridY,
    worldX: 0,
    worldY: 0,
    x: gridX,
    y: gridY,
    ownerType: 0,
    ownerId: 0,
    flags: 0x00200010,
    rawFlags: 0x00200010,
    compact: true,
    simple: true,
    identified: true,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 2,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
  }
}

function stepBridgeFrames(bridge: D2gsKernelBridge113c, count: number): void {
  for (let i = 0; i < count; i++) {
    bridge.stepFrame()
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

describe('[K5 / #2031] Phase 2E-2 Full Kernel DRLG Live Bridge/Adapter Cutover', () => {
  it('wires plain-data drlgBundleData from MapService -> LocalKernelD2gsAdapter113c -> D2gsKernelBridge113c and streams multi-room 0x07/0x08 + dynamic units on room boundary walk', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    expect(mapService.getDrlgBundleData()).not.toBeNull()

    const areaSource = createMapServiceAreaLevelSource(mapService)
    const resolveAreaBootstrap = createAreaBootstrapResolver(areaSource)
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'DrlgWalker',
      classId: 1,
      mapSeed: 0x12345678,
      areaId: 1,
      resolveAreaBootstrap,
    })

    try {
      expect(adapter.bridge.hasFullDrlg).toBe(true)
      expect(adapter.bridge.currentAreaId).toBe(1)

      const joinEvents: ServerEvent[] = []
      adapter.onEvent((ev) => joinEvents.push(ev))
      adapter.stepFrame()

      const joinRooms = joinEvents.filter((ev) => ev.type === 'RoomReveal')
      const joinNpcs = joinEvents.filter(
        (ev) => ev.type === 'UnitAssign' && ev.unit.unitType === 1,
      )
      const joinObjs = joinEvents.filter(
        (ev) => ev.type === 'UnitAssign' && ev.unit.unitType === 2,
      )
      expect(joinRooms.length).toBeGreaterThanOrEqual(2)
      expect(joinNpcs.length).toBeGreaterThanOrEqual(3)
      expect(joinObjs.length).toBeGreaterThanOrEqual(3)

      const m = adapter.bridge.m
      const pPlayer = adapter.handle.getPlayerPtr()
      expect(pPlayer).not.toBe(0)
      const startRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
      expect(startRoom).not.toBe(0)

      // Pick a walkable subtile inside a DIFFERENT adjacent DRLG room and walk across the boundary.
      const pScratch = m.alloc(8) >>> 0
      DUNGEON_GetAdjacentRoomsListFromRoom113c(m, startRoom, pScratch, (pScratch + 4) >>> 0)
      const ppAdj = m.u32(pScratch) >>> 0
      const nAdj = m.u32((pScratch + 4) >>> 0) | 0
      expect(nAdj).toBeGreaterThanOrEqual(2)

      let targetCoord: { x: number; y: number } | null = null
      const startX = UNITS_GetX113c(m, pPlayer) | 0
      const startY = UNITS_GetY113c(m, pPlayer) | 0
      let bestDist = Infinity
      for (let i = 0; i < nAdj; i++) {
        const adjRoom = m.u32((ppAdj + i * 4) >>> 0) >>> 0
        if (adjRoom === 0 || adjRoom === startRoom) continue
        const rx = m.get(adjRoom, D2ActiveRoomStrc.nSubtileX) | 0
        const ry = m.get(adjRoom, D2ActiveRoomStrc.nSubtileY) | 0
        const rw = m.get(adjRoom, D2ActiveRoomStrc.nSubtileWidth) | 0
        const rh = m.get(adjRoom, D2ActiveRoomStrc.nSubtileHeight) | 0
        for (let dy = 2; dy < rh - 2; dy += 2) {
          for (let dx = 2; dx < rw - 2; dx += 2) {
            const cx = rx + dx
            const cy = ry + dy
            if ((COLLISION_CheckMaskWithPattern1_113c(m, adjRoom, cx, cy, 2, 0x1c09) & 0xffff) === 0) {
              const d = Math.hypot(cx - startX, cy - startY)
              if (d < bestDist) {
                bestDist = d
                targetCoord = { x: cx, y: cy }
              }
            }
          }
        }
      }
      expect(targetCoord).not.toBeNull()

      const walkEvents: ServerEvent[] = []
      const unsubWalk = adapter.onEvent((ev) => walkEvents.push(ev))
      adapter.bridge.drainUncompressedS2CPackets(adapter.handle.clientId)

      let crossedRoom = false
      for (let step = 0; step < 120; step++) {
        if (step % 8 === 0) {
          adapter.send({ type: 'Move', x: targetCoord!.x, y: targetCoord!.y, run: true })
        }
        adapter.stepFrame()
        const curRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
        if (curRoom !== 0 && curRoom !== startRoom) {
          crossedRoom = true
          // Step a few extra frames so room-update packets flush cleanly
          adapter.stepFrames(3)
          break
        }
      }
      unsubWalk()

      expect(crossedRoom).toBe(true)
      const boundaryRoomOps = walkEvents.filter(
        (ev) => ev.type === 'RoomReveal' || ev.type === 'RoomHide',
      )
      expect(boundaryRoomOps.length).toBeGreaterThan(0)
    } finally {
      adapter.close()
    }
  }, 60_000)

  it('executes native kernel C2S 0x49 same-Act (1 -> 3) and cross-Act (1 -> 40 -> 75 -> 103 -> 109) waypoint travel and persists activeAct in exportD2s()', () => {
    const bundle = loadPackedDrlgBundleData()
    const wpRaw = createDefaultWaypointData()
    setAllTownAndColdPlainsWaypoints(wpRaw, 0)
    const initD2s = writeD2sSave113c(
      {
        name: 'WpTraveler',
        classId: 1,
        level: 25,
        statusFlags: 0x20,
        progression: 0x10,
        activeDifficulty: 0,
        activeAct: 0,
        mapSeed: 0x2468ace0,
        waypointsRaw: wpRaw,
        attributes: {
          strength: 40,
          energy: 50,
          dexterity: 35,
          vitality: 50,
          statPts: 0,
          newSkills: 0,
          hitpointsFixed: 250 * 256,
          maxHpFixed: 250 * 256,
          manaFixed: 150 * 256,
          maxManaFixed: 150 * 256,
          staminaFixed: 150 * 256,
          maxStaminaFixed: 150 * 256,
          level: 25,
          experience: 1_500_000,
          gold: 5000,
          goldBank: 0,
        },
        skills: new Uint8Array(30),
        items: [],
      },
      getDefault113cItemDataTables(),
    )

    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: initD2s,
      drlgBundleData: bundle,
    })

    try {
      const bridge = adapter.bridge
      expect(bridge.hasFullDrlg).toBe(true)
      expect(bridge.currentAreaId).toBe(1)
      expect(bridge.currentAct).toBe(0)

      const events: ServerEvent[] = []
      adapter.onEvent((ev) => events.push(ev))
      const clientId = adapter.handle.clientId
      const pPlayer = adapter.handle.getPlayerPtr()

      const travelViaNativeWaypoint = (destAreaId: number): { readonly opcodes: Set<number> } => {
        // Advance past authentic 10,000ms (250 frame) 0x6FCF0D30 waypoint cooldown
        stepBridgeFrames(bridge, 255)
        const wpObj = findObjectInActiveRooms(bridge, (_pObj, classId) =>
          isWaypointObjectClassIdInMem113c(bridge.m, classId),
        )
        expect(wpObj, `Active area ${bridge.currentAreaId} must have a kernel waypoint object`).not.toBeNull()

        // Position next to the waypoint & interact natively via C2S 0x13 -> C2S 0x49
        walkPlayerToward(bridge, clientId, pPlayer, wpObj!.x, wpObj!.y, 120, 4)
        bridge.drainUncompressedS2CPackets(clientId)
        bridge.feedC2SPacket(clientId, encodeC2sInteract(2, wpObj!.unitId))
        stepBridgeFrames(bridge, 3)
        bridge.feedC2SPacket(clientId, encodeC2sWaypoint(wpObj!.unitId, destAreaId))
        stepBridgeFrames(bridge, 4)

        const drained = bridge.drainUncompressedS2CPackets(clientId)
        const opcodes = new Set(drained.map((r) => r.opcode))
        return { opcodes }
      }

      // 1. Same-Act: Act 1 Town (1) -> Cold Plains (3)
      const toColdPlains = travelViaNativeWaypoint(3)
      expect(bridge.currentAreaId).toBe(3)
      expect(bridge.currentAct).toBe(0)
      expect(toColdPlains.opcodes.has(0x07)).toBe(true)
      expect(toColdPlains.opcodes.has(0x15)).toBe(true)

      // 2. Cross-Act chain: Cold Plains (3) -> Act 2 (40) -> Act 3 (75) -> Act 4 (103) -> Act 5 (109)
      const crossActChain: ReadonlyArray<readonly [number, 0 | 1 | 2 | 3 | 4]> = [
        [40, 1],
        [75, 2],
        [103, 3],
        [109, 4],
      ]
      for (const [destArea, expectedAct] of crossActChain) {
        const res = travelViaNativeWaypoint(destArea)
        expect(bridge.currentAreaId).toBe(destArea)
        expect(bridge.currentAct).toBe(expectedAct)
        expect(res.opcodes.has(0x05), `0x05 UnloadDone for area ${destArea}`).toBe(true)
        expect(res.opcodes.has(0x03), `0x03 LoadAct for area ${destArea}`).toBe(true)
        expect(res.opcodes.has(0x07), `0x07 RoomReveal for area ${destArea}`).toBe(true)
        expect(res.opcodes.has(0x04), `0x04 LoadDone for area ${destArea}`).toBe(true)
        expect(adapter.handle.getClientState()).toBe(4)
      }

      const exported = adapter.exportD2s()
      const parsed = readD2sSave113c(exported)
      expect(parsed.activeAct).toBe(4)

      // Verify `D2gsKernelBridge113c.onAreaChange` fires with exact `[areaId, act]` pairs under full DRLG
      const areaChanges: Array<readonly [number, number]> = []
      const spyBridge = new D2gsKernelBridge113c({
        initSeed: 0x2468ace0,
        act: 0,
        areaId: 1,
        drlgBundleData: bundle,
        initialWaypointData: wpRaw,
        onAreaChange: (nextArea, nextAct) => {
          areaChanges.push([nextArea, nextAct])
        },
      })
      const spyConn = spyBridge.connectD2gsAdapter({
        defaultCharName: 'WpSpy',
        defaultCharClass: 1,
      })
      try {
        const spyPlayer = spyConn.handle.getPlayerPtr()
        for (const destArea of [3, 40, 75, 103, 109]) {
          stepBridgeFrames(spyBridge, 255)
          const wpObj = findObjectInActiveRooms(spyBridge, (_pObj, classId) =>
            isWaypointObjectClassIdInMem113c(spyBridge.m, classId),
          )
          expect(wpObj).not.toBeNull()
          walkPlayerToward(spyBridge, spyConn.clientId, spyPlayer, wpObj!.x, wpObj!.y, 120, 4)
          spyBridge.feedC2SPacket(spyConn.clientId, encodeC2sInteract(2, wpObj!.unitId))
          stepBridgeFrames(spyBridge, 3)
          spyBridge.feedC2SPacket(spyConn.clientId, encodeC2sWaypoint(wpObj!.unitId, destArea))
          stepBridgeFrames(spyBridge, 4)
        }
        expect(areaChanges).toEqual([
          [3, 0],
          [40, 1],
          [75, 2],
          [103, 3],
          [109, 4],
        ])
      } finally {
        spyConn.handle.close()
      }
    } finally {
      adapter.close()
    }
  }, 90_000)

  it('executes native kernel C2S 0x20 TP scroll in Blood Moor (areaId=2) spawning linked portals and C2S 0x13 roundtrip', () => {
    const bundle = loadPackedDrlgBundleData()
    const bridge = new D2gsKernelBridge113c({
      initSeed: 0x33445566,
      act: 0,
      areaId: 2,
      drlgBundleData: bundle,
      initialItems: [makeTpScrollItem(0, 0)],
    })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: 'PortalMage',
      defaultCharClass: 1,
    })

    try {
      expect(bridge.hasFullDrlg).toBe(true)
      expect(bridge.currentAreaId).toBe(2)

      const clientId = conn.clientId
      const pPlayer = conn.handle.getPlayerPtr()
      const owned = bridge.getPlayerOwnedItems(clientId)
      const tpScroll = owned.find((it) => it.code.trim() === 'tsc')
      expect(tpScroll).toBeDefined()

      // Cast TP scroll natively via C2S 0x20 -> 0x6FCEF730 -> 0x6FCF9BF0 -> 0x6FCCF450 -> 0x6FCC24C0
      bridge.drainUncompressedS2CPackets(clientId)
      const castX = UNITS_GetX113c(bridge.m, pPlayer) | 0
      const castY = UNITS_GetY113c(bridge.m, pPlayer) | 0
      bridge.feedC2SPacket(clientId, encodeC2sUseItem(tpScroll!.id, castX, castY))
      stepBridgeFrames(bridge, 4)

      const tpPackets = bridge.drainUncompressedS2CPackets(clientId)
      const tpOpcodes = new Set(tpPackets.map((p) => p.opcode))
      expect(tpOpcodes.has(0x9d)).toBe(true) // Scroll consumed
      expect(tpOpcodes.has(0x51)).toBe(true) // Portal AssignObject

      const fieldPortal = findObjectInActiveRooms(bridge, (pObj, classId) => {
        if (classId !== 59) return false
        const r = UNITS_GetRoom113c(bridge.m, pObj) >>> 0
        return r !== 0 && DUNGEON_GetLevelIdFromRoom113c(bridge.m, r) === 2
      })
      expect(fieldPortal).not.toBeNull()

      const townPortal = findObjectInActiveRooms(bridge, (pObj, classId) => {
        if (classId !== 59) return false
        const r = UNITS_GetRoom113c(bridge.m, pObj) >>> 0
        return r !== 0 && DUNGEON_GetLevelIdFromRoom113c(bridge.m, r) === 1
      })
      expect(townPortal).not.toBeNull()

      // Step past portal cooldown and enter Blood Moor portal -> Rogue Encampment (areaId=1)
      stepBridgeFrames(bridge, 50)
      walkPlayerToward(bridge, clientId, pPlayer, fieldPortal!.x, fieldPortal!.y, 60, 4)
      bridge.feedC2SPacket(clientId, encodeC2sInteract(2, fieldPortal!.unitId))
      stepBridgeFrames(bridge, 4)
      expect(bridge.currentAreaId).toBe(1)

      // Return through linked town portal -> Blood Moor (areaId=2) and verify owner portal collapse
      stepBridgeFrames(bridge, 50)
      const liveTownPortal = findObjectInActiveRooms(bridge, (pObj, classId) => {
        if (classId !== 59) return false
        const r = UNITS_GetRoom113c(bridge.m, pObj) >>> 0
        return r !== 0 && DUNGEON_GetLevelIdFromRoom113c(bridge.m, r) === 1
      })
      expect(liveTownPortal).not.toBeNull()
      walkPlayerToward(bridge, clientId, pPlayer, liveTownPortal!.x, liveTownPortal!.y, 60, 4)
      bridge.feedC2SPacket(clientId, encodeC2sInteract(2, liveTownPortal!.unitId))
      stepBridgeFrames(bridge, 4)
      expect(bridge.currentAreaId).toBe(2)

      // Owner returning from town collapses the town portal
      const collapsedTownPortal =
        SUNIT_GetServerUnit113c(bridge.m, bridge.pGame, 2, liveTownPortal!.unitId) >>> 0
      expect(collapsedTownPortal).toBe(0)
    } finally {
      conn.handle.close()
    }
  }, 60_000)

  it('synchronizes 2 live clients in shared DRLG rooms (0x5B, 0x59, 0x26 chat, 0x0F/0x0D movement, shared combat + 0x9C drop, 0x69 -> peer 0x5C)', () => {
    const bundle = loadPackedDrlgBundleData()
    const bridge = new D2gsKernelBridge113c({
      initSeed: 0x55667788,
      act: 0,
      areaId: 2,
      drlgBundleData: bundle,
    })

    const c1Events: ServerEvent[] = []
    const c2Events: ServerEvent[] = []
    const c1 = bridge.connectD2gsAdapter({
      defaultCharName: 'Alpha',
      defaultCharClass: 4,
      onEvent: (ev) => c1Events.push(ev),
    })
    const c2 = bridge.connectD2gsAdapter({
      defaultCharName: 'Beta',
      defaultCharClass: 1,
      onEvent: (ev) => c2Events.push(ev),
    })

    try {
      expect(bridge.hasFullDrlg).toBe(true)
      const c1Id = c1.handle.getPlayerUnitId()
      const c2Id = c2.handle.getPlayerUnitId()
      expect(c1Id).not.toBe(c2Id)

      // Both clients saw 0x5B PlayerInGame + 0x59 AssignPlayer for their peer
      expect(c1Events.some((e) => e.type === 'Party' && e.action === 'join' && e.unitId === c2Id)).toBe(true)
      expect(c2Events.some((e) => e.type === 'Party' && e.action === 'join' && e.unitId === c1Id)).toBe(true)
      expect(c1Events.some((e) => e.type === 'UnitAssign' && e.unit.unitType === 0 && e.unit.id === c2Id)).toBe(true)
      expect(c2Events.some((e) => e.type === 'UnitAssign' && e.unit.unitType === 0 && e.unit.id === c1Id)).toBe(true)

      // 1. Chat broadcast (`C2S 0x15` -> `0x26` to both peers)
      c2Events.length = 0
      bridge.feedC2SPacket(c1.clientId, encodeC2sChat('hello peer'))
      bridge.stepFrame()
      expect(
        c2Events.some((e) => e.type === 'Chat' && e.text.includes('hello peer')),
      ).toBe(true)

      // 2. Shared room movement (`0x0F` / `0x0D` delivered to peer Client 2 when Client 1 walks)
      bridge.drainUncompressedS2CPackets()
      const p1 = c1.handle.getPlayerPtr()
      const p1x = UNITS_GetX113c(bridge.m, p1) | 0
      const p1y = UNITS_GetY113c(bridge.m, p1) | 0
      const p1Room = UNITS_GetRoom113c(bridge.m, p1) >>> 0
      let destX = p1x + 4
      let destY = p1y
      for (const [dx, dy] of [
        [5, 0],
        [-5, 0],
        [0, 5],
        [0, -5],
        [4, 4],
        [-4, -4],
      ] as const) {
        if (
          (COLLISION_CheckMaskWithPattern1_113c(bridge.m, p1Room, p1x + dx, p1y + dy, 2, 0x1c09) &
            0xffff) ===
          0
        ) {
          destX = p1x + dx
          destY = p1y + dy
          break
        }
      }
      bridge.feedC2SPacket(c1.clientId, encodeC2sRun(destX, destY))
      for (let i = 0; i < 30; i++) bridge.stepFrame()
      const peerMovePkts = bridge.drainUncompressedS2CPackets(c2.clientId)
      const peerMoveOps = new Set(peerMovePkts.map((p) => p.opcode))
      expect(peerMoveOps.has(0x0f)).toBe(true)
      expect(peerMoveOps.has(0x0d)).toBe(true)

      // 3. Shared monster combat + 0x9C ground item drop visible to BOTH clients
      const curX = UNITS_GetX113c(bridge.m, p1) | 0
      const curY = UNITS_GetY113c(bridge.m, p1) | 0
      const mon = bridge.createKernelMonsterInRoom({
        classId: 5, // Zombie
        x: curX + 1,
        y: curY,
        hp: 1,
        maxHp: 1,
      })
      expect(c1Events.some((e) => e.type === 'UnitAssign' && e.unit.unitType === 1 && e.unit.id === mon.unitId)).toBe(true)
      expect(c2Events.some((e) => e.type === 'UnitAssign' && e.unit.unitType === 1 && e.unit.id === mon.unitId)).toBe(true)

      bridge.drainUncompressedS2CPackets()
      bridge.feedC2SPacket(c1.clientId, encodeC2sLeftAttackOnUnit(1, mon.unitId))
      stepBridgeFrames(bridge, 25)

      bridge.spawnGroundItemInRoom({ code: 'hp1' }, curX, curY, 'drop')
      const c1DropOps = new Set(bridge.drainUncompressedS2CPackets(c1.clientId).map((p) => p.opcode))
      const c2DropOps = new Set(bridge.drainUncompressedS2CPackets(c2.clientId).map((p) => p.opcode))
      expect(c1DropOps.has(0x9c)).toBe(true)
      expect(c2DropOps.has(0x9c)).toBe(true)

      // 4. Client 2 disconnects (`C2S 0x69`) -> Client 1 receives `0x5C PlayerLeftGame` and state stays clean
      c1Events.length = 0
      bridge.feedC2SPacket(c2.clientId, new Uint8Array([0x69]))
      stepBridgeFrames(bridge, 3)
      expect(c1Events.some((e) => e.type === 'Party' && e.action === 'leave' && e.unitId === c2Id)).toBe(true)
      expect(c2.handle.getClientState()).toBe(5)
    } finally {
      c1.handle.close()
      c2.handle.close()
    }
  }, 60_000)

  it('produces a deterministic .d2cap wire recording that replays cleanly twice with 0 unknown/opaque/protocol errors', () => {
    const bundle = loadPackedDrlgBundleData()
    const bridge = new D2gsKernelBridge113c({
      initSeed: 0x13579bdf,
      act: 0,
      areaId: 1,
      drlgBundleData: bundle,
    })

    const lines: string[] = [
      JSON.stringify({
        format: 'd2cap-v1',
        source: 'phase2e-full-drlg-kernel-test',
        recordedAt: '2026-01-01T00:00:00.000Z',
      }),
    ]
    const unsubWire = bridge.onWirePacket((rec) => {
      lines.push(
        JSON.stringify({
          t: bridge.tickMs,
          conn: 'game',
          dir: 's2c',
          stream: true,
          hex: bytesToHex(rec.wireBytes),
        }),
      )
    })

    const conn = bridge.connectD2gsAdapter({
      defaultCharName: 'CapHero',
      defaultCharClass: 1,
    })

    try {
      const pPlayer = conn.handle.getPlayerPtr()
      const sx = UNITS_GetX113c(bridge.m, pPlayer) | 0
      const sy = UNITS_GetY113c(bridge.m, pPlayer) | 0
      const runPkt = encodeC2sRun(sx + 3, sy)
      lines.push(JSON.stringify({ t: bridge.tickMs, conn: 'game', dir: 'c2s', hex: bytesToHex(runPkt) }))
      bridge.feedC2SPacket(conn.clientId, runPkt)
      stepBridgeFrames(bridge, 10)

      const pingPkt = encodeC2sPing(bridge.tickMs)
      lines.push(JSON.stringify({ t: bridge.tickMs, conn: 'game', dir: 'c2s', hex: bytesToHex(pingPkt) }))
      bridge.feedC2SPacket(conn.clientId, pingPkt)
      stepBridgeFrames(bridge, 5)
      unsubWire()

      const d2capText = lines.join('\n') + '\n'
      const run1 = replayD2CapText(d2capText, { strict: true })
      const run2 = replayD2CapText(d2capText, { strict: true })

      expect(run1.gameS2cPackets).toBeGreaterThanOrEqual(15)
      expect(run1.unknownPackets).toBe(0)
      expect(run1.opaquePackets).toBe(0)
      expect(run1.protocolErrors).toBe(0)
      expect(run1.errorMessages).toEqual([])
      expect(run1.s2cOpcodesSeen).toContain(0x03)
      expect(run1.s2cOpcodesSeen).toContain(0x07)
      expect(run1.s2cOpcodesSeen).toContain(0x59)
      expect(run1.s2cOpcodesSeen).toContain(0xac)
      expect(run1.s2cOpcodesSeen).toContain(0x51)
      expect(run1.s2cOpcodesSeen).toContain(0x04)

      const snapshotWorld = (r: ReturnType<typeof replayD2CapText>) => {
        const allUnits = [...r.world.units.values()]
        const npcIds = allUnits
          .filter((u) => u.unitType === 'monster')
          .map((u) => u.id)
          .sort((a, b) => a - b)
        const objIds = allUnits
          .filter((u) => u.unitType === 'object')
          .map((u) => u.id)
          .sort((a, b) => a - b)
        return {
          selfId: r.world.selfId,
          act: r.world.act,
          areaId: r.world.areaId,
          x: r.world.self.x,
          y: r.world.self.y,
          npcs: npcIds,
          objects: objIds,
          rooms: r.world.revealedRooms.size,
          opcodes: r.s2cOpcodesSeen,
          totalS2c: r.gameS2cPackets,
        }
      }
      const snap1 = snapshotWorld(run1)
      const snap2 = snapshotWorld(run2)
      expect(snap1).toEqual(snap2)
      expect(run1.world.selfId).toBe(conn.handle.getPlayerUnitId())
      expect(run1.world.areaId).toBe(1)
      expect(snap1.npcs.length).toBeGreaterThanOrEqual(3)
      expect(snap1.objects.length).toBeGreaterThanOrEqual(3)
      expect(run1.world.revealedRooms.size).toBeGreaterThanOrEqual(2)
    } finally {
      conn.handle.close()
    }
  }, 60_000)

  it('hydrates 1.13c D2Game.dll .data object spawner & post-DllMain chest-cluster tables (0x6FD2E190..0x6FD2E348 & 0x6FD2E608..0x6FD2E628), spawns live preset shrines/torches/chests, and preserves 0-write invariance on real images/snapshots', () => {
    const bundle = loadPackedDrlgBundleData()
    const bridge = new D2gsKernelBridge113c({
      initSeed: 0x51a72e11,
      act: 0,
      areaId: 1,
      drlgBundleData: bundle,
    })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: 'ShrineSpawner',
      defaultCharClass: 1,
    })
    try {
      const m = bridge.m
      expect(m.u32(0x6fd2e190)).toBe(0)
      expect(m.u32(0x6fd2e194)).toBe(0x6fc51000)
      expect(m.u32(0x6fd2e1bc)).toBe(0x6fc525c0)
      expect(m.u32(0x6fd2e1e0)).toBe(9)
      expect(m.u32(0x6fd2e224)).toBe(5)
      expect(m.u32(0x6fd2e2f8)).toBe(4)
      expect(m.u32(0x6fd2e344)).toBe(2)

      // All 8 genuine post-DllMain (`D2Game.dll:0x6FD17920` CRT `_initterm`) chest-cluster dwords
      const expectedChestClusterDesc = [
        0x6fd2e230, 6, 0x6fd2e264, 5, 0x6fd2e290, 5, 0x6fd2e2bc, 7,
      ]
      for (let i = 0; i < expectedChestClusterDesc.length; i++) {
        expect(m.u32((0x6fd2e608 + i * 4) >>> 0) >>> 0).toBe(expectedChestClusterDesc[i]! >>> 0)
      }

      const pPlayer = conn.handle.getPlayerPtr()
      const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
      const px = UNITS_GetX113c(m, pPlayer) | 0
      const py = UNITS_GetY113c(m, pPlayer) | 0
      expect(pRoom).not.toBe(0)

      const pShrine = OBJECTS_DispatchPresetObjectSpawner_6FC4E830_113c(
        m,
        0x23e,
        bridge.pGame,
        pRoom,
        px,
        py,
        0,
      ) >>> 0
      expect(pShrine).not.toBe(0)
      expect(m.u32((pShrine + D2UnitStrc.dwUnitType.off) >>> 0)).toBe(2)
      expect(m.u32((pShrine + D2UnitStrc.dwClassId.off) >>> 0)).toBe(136)

      const pTorch = OBJECTS_DispatchPresetObjectSpawner_6FC4E830_113c(
        m,
        0x245,
        bridge.pGame,
        pRoom,
        px,
        py,
        0,
      ) >>> 0
      expect(pTorch).not.toBe(0)
      expect(m.u32((pTorch + D2UnitStrc.dwUnitType.off) >>> 0)).toBe(2)
    } finally {
      conn.handle.close()
    }

    // Live full-DRLG `OBJECTS_SpawnChestClusterInRoom_6FC52DF0_113c` with `seedLo=17, seedHi=0`
    // (`roll=73 <= 100`, `patternIdx=0`) must spawn genuine chests (`ret !== 0`, `spawned > 0`)
    // rather than 0 chests from pre-DllMain zero count.
    const bmBridge = new D2gsKernelBridge113c({
      initSeed: 0x12345678,
      act: 0,
      areaId: 2,
      drlgBundleData: bundle,
    })
    const bmConn = bmBridge.connectD2gsAdapter({
      defaultCharName: 'ChestSpawner',
      defaultCharClass: 1,
    })
    try {
      const bmMem = bmBridge.m
      const pBmRoom = UNITS_GetRoom113c(bmMem, bmConn.handle.getPlayerPtr()) >>> 0
      expect(pBmRoom).not.toBe(0)
      const countRoomChests = (roomPtr: number): number => {
        let count = 0
        let u = bmMem.get(roomPtr, D2ActiveRoomStrc.pUnitFirst) >>> 0
        let guard = 0
        while (u !== 0 && guard++ < 1024) {
          if (bmMem.get(u, D2UnitStrc.dwUnitType) === 2) {
            const cls = bmMem.get(u, D2UnitStrc.dwClassId) >>> 0
            if (cls === 0x39 || cls === 0x3a) count++
          }
          u = bmMem.get(u, D2UnitStrc.pRoomUnitNext) >>> 0
        }
        return count
      }
      const pObjRegion = bmMem.u32((bmBridge.pGame + 0x10f0) >>> 0) >>> 0
      expect(pObjRegion).not.toBe(0)
      bmMem.setU32(pObjRegion, 17)
      bmMem.setU32((pObjRegion + 4) >>> 0, 0)
      const chestsBefore = countRoomChests(pBmRoom)
      const ret = OBJECTS_SpawnChestClusterInRoom_6FC52DF0_113c(
        bmMem,
        bmBridge.pGame,
        pBmRoom,
        57,
        100,
      ) >>> 0
      const chestsAfter = countRoomChests(pBmRoom)
      expect(ret).not.toBe(0)
      expect(chestsAfter - chestsBefore).toBeGreaterThan(0)
    } finally {
      bmConn.handle.close()
    }

    // Counting-spy invariance proof: `initD2GameGlobalsInMem113c` & `hydrateD2GameQuestDescriptorData113c`
    // perform strictly 0 writes in `0x6FD2E190..0x6FD2E348`, `0x6FD2E608..0x6FD2E628`, and
    // `0x6FD2DF90..0x6FD2E00C` over BOTH real `d2game-datatbls-113c.img.gz` AND a real booted snapshot.
    const makeRangeWriteSpy = (base: Memory113c) => {
      let objSpawnerWrites = 0
      let chestClusterWrites = 0
      let npcIntroWrites = 0
      const record = (va: number, len: number): void => {
        const start = va >>> 0
        const end = (start + len) >>> 0
        if (start < 0x6fd2e348 && end > 0x6fd2e190) objSpawnerWrites++
        if (start < 0x6fd2e628 && end > 0x6fd2e608) chestClusterWrites++
        if (start < 0x6fd2e00c && end > 0x6fd2df90) npcIntroWrites++
      }
      const spy: Memory113c = {
        alloc: (size) => base.alloc(size),
        u8: (p) => base.u8(p),
        u16: (p) => base.u16(p),
        u32: (p) => base.u32(p),
        setU8: (p, v) => {
          record(p, 1)
          base.setU8(p, v)
        },
        setU16: (p, v) => {
          record(p, 2)
          base.setU16(p, v)
        },
        setU32: (p, v) => {
          record(p, 4)
          base.setU32(p, v)
        },
        get: (b, f, i) => base.get(b, f, i),
        set: (b, f, v, i) => {
          record((b + f.off) >>> 0, 4)
          base.set(b, f, v, i)
        },
        fill: (p, len, v) => {
          record(p, len)
          base.fill(p, len, v)
        },
      }
      return {
        spy,
        counts: () => ({ objSpawnerWrites, chestClusterWrites, npcIntroWrites }),
      }
    }

    const rawImg = gunzipSync(readFileSync(DATATBLS_IMG_PATH))
    const dvImg = new DataView(rawImg.buffer, rawImg.byteOffset, rawImg.byteLength)
    const imgStride = dvImg.getUint32(16, true)
    const imgPages = dvImg.getUint32(20, true)
    const realImgMem = new SparseMemory113c()
    let imgOff = 32
    for (let i = 0; i < imgPages; i++) {
      const pageVa = dvImg.getUint32(imgOff, true) >>> 0
      realImgMem.loadBlock(pageVa, rawImg.subarray(imgOff + 4, imgOff + 4 + 4096))
      imgOff += imgStride
    }
    const imgSpy = makeRangeWriteSpy(realImgMem)
    initD2GameGlobalsInMem113c(imgSpy.spy, realImgMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0)
    hydrateD2GameQuestDescriptorData113c(imgSpy.spy)
    expect(imgSpy.counts()).toEqual({
      objSpawnerWrites: 0,
      chestClusterWrites: 0,
      npcIntroWrites: 0,
    })

    const snapObj = loadSnapshotFile113c(REAL_TOWN_SNAP_PATH)
    const snapMem = loadHydratedSnapshotMemory113c(snapObj).m
    const snapSpy = makeRangeWriteSpy(snapMem)
    initD2GameGlobalsInMem113c(snapSpy.spy, snapMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0)
    hydrateD2GameQuestDescriptorData113c(snapSpy.spy)
    expect(snapSpy.counts()).toEqual({
      objSpawnerWrites: 0,
      chestClusterWrites: 0,
      npcIntroWrites: 0,
    })

    // Zero-initialized page self-heal check for `0x6FD2DF90..0x6FD2E008` Act NPC intro IDs
    const zeroPageMem = new SparseMemory113c()
    zeroPageMem.fill(0x6fd2df90, 31 * 4, 0)
    hydrateD2GameQuestDescriptorData113c(zeroPageMem)
    expect(zeroPageMem.u32(0x6fd2df90) >>> 0).toBe(0x00000094)
    expect(zeroPageMem.u32(0x6fd2e008) >>> 0).toBe(0x00000203)
  }, 60_000)

  it('spawns late-joining/rejoining clients inside valid Act 1 rooms with walkable movement (REPRO A/B/C/D) and resolves cross-Act rooms accurately (Probe 2H)', () => {
    const bundle = loadPackedDrlgBundleData()
    const wpRaw = createDefaultWaypointData()
    setAllTownAndColdPlainsWaypoints(wpRaw, 0)

    const assertPlayerValidAndCanWalk = (
      bridge: D2gsKernelBridge113c,
      clientId: number,
      pPlayer: number,
      expectedAreaId: number,
    ): { readonly x: number; readonly y: number; readonly pRoom: number } => {
      const m = bridge.m
      const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
      expect(pRoom).not.toBe(0)
      expect(DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0).toBe(expectedAreaId)

      const startX = UNITS_GetX113c(m, pPlayer) | 0
      const startY = UNITS_GetY113c(m, pPlayer) | 0
      const rx = m.get(pRoom, D2ActiveRoomStrc.nSubtileX) | 0
      const ry = m.get(pRoom, D2ActiveRoomStrc.nSubtileY) | 0
      const rw = m.get(pRoom, D2ActiveRoomStrc.nSubtileWidth) | 0
      const rh = m.get(pRoom, D2ActiveRoomStrc.nSubtileHeight) | 0
      expect(startX >= rx && startX < rx + rw && startY >= ry && startY < ry + rh).toBe(true)
      // A standing player's own `PATH_AddUnitCollisionFootprint` (`0x6FD859D0`) stamp is `0x1080` under
      // its size-2 pattern (real 1.13c DLL frame-2 snapshot); within the `0x1C09` move-test mask only
      // that `0x1000` player bit may be set, i.e. no wall / object / door blocks the spawn tile.
      expect(COLLISION_CheckMaskWithPattern1_113c(m, pRoom, startX, startY, 2, 0x1c09) & 0xffff).toBe(0x1000)

      let walkTargetX = startX + 4
      let walkTargetY = startY
      for (const [dx, dy] of [
        [5, 0],
        [-5, 0],
        [0, 5],
        [0, -5],
        [4, 4],
        [-4, -4],
      ] as const) {
        const tx = startX + dx
        const ty = startY + dy
        if (
          tx >= rx + 1 &&
          tx < rx + rw - 1 &&
          ty >= ry + 1 &&
          ty < ry + rh - 1 &&
          (COLLISION_CheckMaskWithPattern1_113c(m, pRoom, tx, ty, 2, 0x1c09) & 0xffff) === 0
        ) {
          walkTargetX = tx
          walkTargetY = ty
          break
        }
      }
      bridge.feedC2SPacket(clientId, encodeC2sRun(walkTargetX, walkTargetY))
      stepBridgeFrames(bridge, 25)
      const endX = UNITS_GetX113c(m, pPlayer) | 0
      const endY = UNITS_GetY113c(m, pPlayer) | 0
      expect(endX !== startX || endY !== startY).toBe(true)
      return { x: endX, y: endY, pRoom: UNITS_GetRoom113c(m, pPlayer) >>> 0 }
    }

    const warpClientViaWaypoint = (
      bridge: D2gsKernelBridge113c,
      clientId: number,
      pPlayer: number,
      destAreaId: number,
    ): void => {
      stepBridgeFrames(bridge, 255)
      const wpObj = findObjectInActiveRooms(bridge, (_pObj, classId) =>
        isWaypointObjectClassIdInMem113c(bridge.m, classId),
      )
      expect(wpObj).not.toBeNull()
      walkPlayerToward(bridge, clientId, pPlayer, wpObj!.x, wpObj!.y, 120, 4)
      bridge.feedC2SPacket(clientId, encodeC2sInteract(2, wpObj!.unitId))
      stepBridgeFrames(bridge, 3)
      bridge.feedC2SPacket(clientId, encodeC2sWaypoint(wpObj!.unitId, destAreaId))
      stepBridgeFrames(bridge, 6)
      expect(DUNGEON_GetLevelIdFromRoom113c(bridge.m, UNITS_GetRoom113c(bridge.m, pPlayer) >>> 0)).toBe(
        destAreaId,
      )
    }

    // REPRO A (Act 1 -> Act 2 late-join) + Probe 2H (cross-Act `spawnGroundItemInRoom` via `resolveRoomAtSubtile`)
    {
      const bridge = new D2gsKernelBridge113c({
        initSeed: 0x22334455,
        act: 0,
        areaId: 1,
        drlgBundleData: bundle,
        initialWaypointData: wpRaw,
      })
      const c1 = bridge.connectD2gsAdapter({ defaultCharName: 'LateA1', defaultCharClass: 1 })
      let c2: ReturnType<typeof bridge.connectD2gsAdapter> | null = null
      try {
        warpClientViaWaypoint(bridge, c1.clientId, c1.handle.getPlayerPtr(), 40)
        expect(bridge.currentAreaId).toBe(40)
        expect(bridge.currentAct).toBe(1)

        const c2Events: ServerEvent[] = []
        c2 = bridge.connectD2gsAdapter({
          defaultCharName: 'LateA2',
          defaultCharClass: 4,
          onEvent: (ev) => c2Events.push(ev),
        })
        const loadActEv = c2Events.find((ev) => ev.type === 'LoadAct')
        expect(loadActEv).toBeDefined()
        if (loadActEv !== undefined && loadActEv.type === 'LoadAct') {
          expect(loadActEv.act).toBe(0)
        }
        const c2Pos = assertPlayerValidAndCanWalk(bridge, c2.clientId, c2.handle.getPlayerPtr(), 1)

        // Probe 2H: while Client 1 is in Act 2 (`bridge.currentAreaId === 40`), spawning a ground item
        // at Client 2's Act 1 coords must attach it to Client 2's Act 1 room (`dropArea === 1, insideRoom === true`).
        expect(bridge.currentAreaId).toBe(40)
        const dropped = bridge.spawnGroundItemInRoom({ code: 'hp1' }, c2Pos.x, c2Pos.y, 'drop')
        const pDropItem = SUNIT_GetServerUnit113c(bridge.m, bridge.pGame, 4, dropped.id) >>> 0
        expect(pDropItem).not.toBe(0)
        const pDropRoom = UNITS_GetRoom113c(bridge.m, pDropItem) >>> 0
        expect(pDropRoom).not.toBe(0)
        expect(DUNGEON_GetLevelIdFromRoom113c(bridge.m, pDropRoom) | 0).toBe(1)
        const drx = bridge.m.get(pDropRoom, D2ActiveRoomStrc.nSubtileX) | 0
        const dry = bridge.m.get(pDropRoom, D2ActiveRoomStrc.nSubtileY) | 0
        const drw = bridge.m.get(pDropRoom, D2ActiveRoomStrc.nSubtileWidth) | 0
        const drh = bridge.m.get(pDropRoom, D2ActiveRoomStrc.nSubtileHeight) | 0
        expect(c2Pos.x >= drx && c2Pos.x < drx + drw && c2Pos.y >= dry && c2Pos.y < dry + drh).toBe(true)
      } finally {
        c2?.handle.close()
        c1.handle.close()
      }
    }

    // REPRO B (Client 1 walks into adjacent Act 1 room, then Client 2 late-joins)
    {
      const bridge = new D2gsKernelBridge113c({
        initSeed: 0x12345678,
        act: 0,
        areaId: 1,
        drlgBundleData: bundle,
      })
      const c1 = bridge.connectD2gsAdapter({ defaultCharName: 'LateB1', defaultCharClass: 1 })
      let c2: ReturnType<typeof bridge.connectD2gsAdapter> | null = null
      try {
        const m = bridge.m
        const p1 = c1.handle.getPlayerPtr()
        const r0 = UNITS_GetRoom113c(m, p1) >>> 0
        const pScratch = m.alloc(8) >>> 0
        DUNGEON_GetAdjacentRoomsListFromRoom113c(m, r0, pScratch, (pScratch + 4) >>> 0)
        const ppAdj = m.u32(pScratch) >>> 0
        const nAdj = m.u32((pScratch + 4) >>> 0) | 0
        let adjTarget: { x: number; y: number } | null = null
        let bestD = Infinity
        const s1x = UNITS_GetX113c(m, p1) | 0
        const s1y = UNITS_GetY113c(m, p1) | 0
        for (let i = 0; i < nAdj; i++) {
          const adjRoom = m.u32((ppAdj + i * 4) >>> 0) >>> 0
          if (adjRoom === 0 || adjRoom === r0) continue
          const rx = m.get(adjRoom, D2ActiveRoomStrc.nSubtileX) | 0
          const ry = m.get(adjRoom, D2ActiveRoomStrc.nSubtileY) | 0
          const rw = m.get(adjRoom, D2ActiveRoomStrc.nSubtileWidth) | 0
          const rh = m.get(adjRoom, D2ActiveRoomStrc.nSubtileHeight) | 0
          for (let dy = 2; dy < rh - 2; dy += 2) {
            for (let dx = 2; dx < rw - 2; dx += 2) {
              const cx = rx + dx
              const cy = ry + dy
              if ((COLLISION_CheckMaskWithPattern1_113c(m, adjRoom, cx, cy, 2, 0x1c09) & 0xffff) === 0) {
                const d = Math.hypot(cx - s1x, cy - s1y)
                if (d < bestD) {
                  bestD = d
                  adjTarget = { x: cx, y: cy }
                }
              }
            }
          }
        }
        expect(adjTarget).not.toBeNull()
        walkPlayerToward(bridge, c1.clientId, p1, adjTarget!.x, adjTarget!.y, 120, 2)
        const r1 = UNITS_GetRoom113c(m, p1) >>> 0
        expect(r1).not.toBe(r0)

        c2 = bridge.connectD2gsAdapter({ defaultCharName: 'LateB2', defaultCharClass: 4 })
        assertPlayerValidAndCanWalk(bridge, c2.clientId, c2.handle.getPlayerPtr(), 1)
      } finally {
        c2?.handle.close()
        c1.handle.close()
      }
    }

    // REPRO C (Client 1 warps Town 1 -> Cold Plains 3, then Client 2 late-joins)
    {
      const bridge = new D2gsKernelBridge113c({
        initSeed: 0x33445577,
        act: 0,
        areaId: 1,
        drlgBundleData: bundle,
        initialWaypointData: wpRaw,
      })
      const c1 = bridge.connectD2gsAdapter({ defaultCharName: 'LateC1', defaultCharClass: 1 })
      let c2: ReturnType<typeof bridge.connectD2gsAdapter> | null = null
      try {
        warpClientViaWaypoint(bridge, c1.clientId, c1.handle.getPlayerPtr(), 3)
        expect(bridge.currentAreaId).toBe(3)

        c2 = bridge.connectD2gsAdapter({ defaultCharName: 'LateC2', defaultCharClass: 4 })
        assertPlayerValidAndCanWalk(bridge, c2.clientId, c2.handle.getPlayerPtr(), 1)
      } finally {
        c2?.handle.close()
        c1.handle.close()
      }
    }

    // REPRO D (Client 1 warps Act 1 -> Act 2, disconnects via C2S 0x69, then Client 2 joins)
    {
      const bridge = new D2gsKernelBridge113c({
        initSeed: 0x44556688,
        act: 0,
        areaId: 1,
        drlgBundleData: bundle,
        initialWaypointData: wpRaw,
      })
      const c1 = bridge.connectD2gsAdapter({ defaultCharName: 'LateD1', defaultCharClass: 1 })
      let c2: ReturnType<typeof bridge.connectD2gsAdapter> | null = null
      try {
        warpClientViaWaypoint(bridge, c1.clientId, c1.handle.getPlayerPtr(), 40)
        expect(bridge.currentAreaId).toBe(40)
        bridge.feedC2SPacket(c1.clientId, new Uint8Array([0x69]))
        stepBridgeFrames(bridge, 4)
        expect(c1.handle.getClientState()).toBe(5)

        c2 = bridge.connectD2gsAdapter({ defaultCharName: 'LateD2', defaultCharClass: 4 })
        expect(bridge.currentAreaId).toBe(1)
        expect(bridge.currentAct).toBe(0)
        assertPlayerValidAndCanWalk(bridge, c2.clientId, c2.handle.getPlayerPtr(), 1)
      } finally {
        c2?.handle.close()
        c1.handle.close()
      }
    }
  }, 90_000)
})
