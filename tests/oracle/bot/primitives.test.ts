/**
 * `[K8a-1]` (`#2067`) — Unit & Live-Kernel Tests for:
 * 1. New 1.13c C2S encoders (`0x18`, `0x1A`, `0x1C`, `0x1D`, `0x2A`, `0x44`, `0x48`, `0x4F`).
 * 2. Read-only observer additions (`ObservedInventoryItem.{gridX, gridY}` &
 *    `observeTrueTalRashaTombLevelId`).
 * 3. Pathfinder 1-tile corridor diagonal corner-clipping safety (`isDiagonalStepSafe` & narrow
 *    corridor waypoint preservation).
 * 4. Reusable C2S-only primitives (`tools/oracle/bot/primitives.ts`) and all C6/C9 packet-ordering
 *    invariants.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { D2NET_C2S_PACKET_SIZES_6FBFABD8_113C } from '../../../src/d2kern-113c/game/c2s-packet-113c.ts'
import type { FieldLayout113c } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { getDefault113cItemDataTables, readD2sSave113c } from '../../../src/netproto/index.ts'
import type { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  ACT5_DESTRUCTIBLE_CLASS_IDS,
  BotDriver,
  C2S_BODY_LOC_RIGHT_ARM,
  C2S_INV_PAGE_CUBE,
  C2S_INV_PAGE_INVENTORY,
  C2S_INV_PAGE_STASH,
  C2S_ORIFICE_SUBACTION_CANCEL,
  C2S_ORIFICE_SUBACTION_INSERT,
  C2S_TRADE_BUTTON_CLOSE_CUBE,
  C2S_TRADE_BUTTON_TRANSMUTE_CUBE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  COLLIDE_DOOR_BIT_113C,
  DURIEL_LAIR_PORTAL_CLASS_ID,
  HORADRIC_ORIFICE_CLASS_ID,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  READ_ONLY_KERNEL_ACCESS_WHITELIST,
  destroyBarricadeOrPrisonDoor,
  encodeC2sClearPlayerIntro,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sStaffInOrifice,
  encodeC2sSwapCursorWithBodyItem,
  encodeC2sTradeButton,
  encodeC2sUnequipBodyLoc,
  encodeInteractWithEntity,
  encodeNpcInit,
  encodeNpcQuestMessage,
  equipQuestWeaponAndOperateObject,
  extractReadOnlyKernelView,
  findFreeInventoryGridSlot,
  findPath,
  interactWithNpcService,
  isDiagonalStepSafe,
  observeTrueTalRashaTombLevelId,
  placeHoradricStaffInOrifice,
  readActiveRooms,
  readGameRngSeeds,
  readPlayerInventoryItems,
  stepMultiWaveTrigger,
  transmuteInCube,
  useRedOrSpecialPortal,
  type BotPrimitiveContext,
  type LoadedCollisionWorld,
  type ObservedActiveUnits,
  type ObservedInventoryItem,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPlayerState,
  type ReadOnlyKernelView,
  type ReadOnlyMemory113c,
} from '../../../tools/oracle/bot/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const ACT1_SORC_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
const ACT2_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k4-act2-quest.d2s')

function readU16LE(b: Uint8Array, off: number): number {
  return (b[off]! | (b[off + 1]! << 8)) >>> 0
}

function readU32LE(b: Uint8Array, off: number): number {
  return (
    (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0
  )
}

function makeSyntheticGrid(
  width: number,
  height: number,
  cells: ReadonlyMap<string, number>,
): LoadedCollisionWorld {
  const getMask = (x: number, y: number): number | null => {
    const ix = x | 0
    const iy = y | 0
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return null
    const v = cells.get(`${ix},${iy}`)
    return v !== undefined ? v : 0
  }
  return {
    rooms: [],
    minX: 0,
    minY: 0,
    maxX: width - 1,
    maxY: height - 1,
    getMask,
    getLevelIdAt: (x, y) => (getMask(x, y) !== null ? 62 : null),
    isWalkable: (x, y, mask = PLAYER_MOVE_COLLIDE_MASK_113C) => {
      const m = getMask(x, y)
      return m !== null && (m & mask) === 0
    },
  }
}

interface MutableSimItem {
  unitId: number
  classId: number
  code: string
  animMode: number
  quality: number
  bodyLoc: number
  invPage: number
  gridX: number
  gridY: number
}

function toObservedItem(it: MutableSimItem): ObservedInventoryItem {
  const isCursor = it.animMode === 4
  const isBelt = !isCursor && it.animMode === 2
  const isEquipped = !isCursor && it.animMode === 1
  const isInventory = !isCursor && it.animMode === 0 && it.invPage === 0
  return {
    unitId: it.unitId,
    classId: it.classId,
    code: it.code,
    animMode: it.animMode,
    quality: it.quality,
    bodyLoc: it.bodyLoc,
    invPage: it.invPage,
    gridX: it.gridX,
    gridY: it.gridY,
    isCursor,
    isBelt,
    isInventory,
    isEquipped,
  }
}

function makeBasePlayer(overrides: Partial<ObservedPlayerState> = {}): ObservedPlayerState {
  return {
    unitId: 1,
    pUnit: 0x40000100,
    x: 5100,
    y: 5100,
    areaId: 40,
    act: 1,
    animMode: 1,
    pRoom: 0x40001000,
    hp: 500,
    maxHp: 500,
    mana: 300,
    maxMana: 300,
    stamina: 200,
    maxStamina: 200,
    level: 40,
    statPoints: 0,
    skillPoints: 0,
    gold: 1000,
    leftSkillId: 0,
    rightSkillId: 47,
    learnedSkills: [{ skillId: 47, level: 20, itemGuid: 0xffffffff }],
    isInteracting: false,
    interactType: 0,
    interactUnitId: 0,
    cursorItemUnitId: 0,
    waypointCooldownRemainingMs: 0,
    portalCooldownRemainingMs: 0,
    ...overrides,
  }
}

function makeObservedObject(overrides: Partial<ObservedObject>): ObservedObject {
  return {
    unitId: 100,
    classId: 60,
    x: 5101,
    y: 5100,
    levelId: 40,
    roomPtr: 0x40001000,
    animMode: 0,
    isDoor: false,
    isClosedDoor: false,
    doorOrientation: 0,
    isWaypoint: false,
    isPortal: false,
    portalDestLevelId: 0,
    isStairWarpObject: false,
    operateFn: 0,
    subClass: 0,
    ...overrides,
  }
}

function makeObservedMonster(overrides: Partial<ObservedMonster>): ObservedMonster {
  return {
    unitId: 200,
    classId: 434,
    x: 5104,
    y: 5100,
    levelId: 111,
    roomPtr: 0x40001000,
    animMode: 1,
    hp: 100,
    maxHp: 100,
    isDead: false,
    isNpc: false,
    isInteractable: false,
    isKillable: true,
    isFriendly: false,
    isHostile: true,
    ...overrides,
  }
}

describe('[K8a-1] New 1.13c C2S encoders (wire lengths & M4 exact field widths)', () => {
  it('matches D2NET_C2S_PACKET_SIZES_6FBFABD8_113C and exact little-endian layouts', () => {
    const p18 = encodeC2sPlaceCursorInBuffer(0x11223344, 5, 2, C2S_INV_PAGE_INVENTORY)
    const p1a = encodeC2sEquipCursorItem(0x22334455, C2S_BODY_LOC_RIGHT_ARM)
    const p1c = encodeC2sUnequipBodyLoc(C2S_BODY_LOC_RIGHT_ARM)
    const p1d = encodeC2sSwapCursorWithBodyItem(0x33445566, C2S_BODY_LOC_RIGHT_ARM)
    const p2a = encodeC2sPlaceCursorInContainer(0x44556677, 0x000000aa)
    const p44 = encodeC2sStaffInOrifice(0x00000098, 0x55667788)
    const p44Cancel = encodeC2sStaffInOrifice(0x00000098, 0, C2S_ORIFICE_SUBACTION_CANCEL)
    const p48 = encodeC2sClearPlayerIntro()
    const p4fTransmute = encodeC2sTradeButton(C2S_TRADE_BUTTON_TRANSMUTE_CUBE)
    const p4fClose = encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_CUBE)
    const p4fGold = encodeC2sTradeButton(0x04, 0x0001, 0x86a0)

    const all = [p18, p1a, p1c, p1d, p2a, p44, p44Cancel, p48, p4fTransmute, p4fClose, p4fGold]
    for (let i = 0; i < all.length; i++) {
      const pkt = all[i]!
      const op = pkt[0]!
      expect(pkt.byteLength).toBe(D2NET_C2S_PACKET_SIZES_6FBFABD8_113C[op])
    }

    // 0x18 (17B): [0x18, u32LE itemGuid, u32LE gridX, u32LE gridY, u32LE invPage]
    expect(p18.byteLength).toBe(17)
    expect(readU32LE(p18, 1)).toBe(0x11223344)
    expect(readU32LE(p18, 5)).toBe(5)
    expect(readU32LE(p18, 9)).toBe(2)
    expect(readU32LE(p18, 13)).toBe(C2S_INV_PAGE_INVENTORY)

    const p18Stash = encodeC2sPlaceCursorInBuffer(9, 1, 3, C2S_INV_PAGE_STASH)
    expect(readU32LE(p18Stash, 13)).toBe(4)

    // 0x1A (9B, M4): [0x1A, u32LE itemGuid, u8 bodyLoc, 0, 0, 0]
    expect(p1a.byteLength).toBe(9)
    expect(readU32LE(p1a, 1)).toBe(0x22334455)
    expect(p1a[5]).toBe(4)
    expect([p1a[6], p1a[7], p1a[8]]).toEqual([0, 0, 0])

    // 0x1C (3B): [0x1C, u16LE bodyLoc]
    expect(p1c.byteLength).toBe(3)
    expect(readU16LE(p1c, 1)).toBe(4)

    // 0x1D (9B, M4): [0x1D, u32LE itemGuid, u8 bodyLoc, 0, 0, 0]
    expect(p1d.byteLength).toBe(9)
    expect(readU32LE(p1d, 1)).toBe(0x33445566)
    expect(p1d[5]).toBe(4)
    expect([p1d[6], p1d[7], p1d[8]]).toEqual([0, 0, 0])

    // 0x2A (9B): [0x2A, u32LE cursorItemGuid, u32LE containerItemGuid]
    expect(p2a.byteLength).toBe(9)
    expect(readU32LE(p2a, 1)).toBe(0x44556677)
    expect(readU32LE(p2a, 5)).toBe(0x000000aa)

    // 0x44 (17B, M4): [0x44, u32LE 2, u32LE orificeUnitId, u32LE staffItemGuid, u16LE subAction, 0, 0]
    expect(p44.byteLength).toBe(17)
    expect(readU32LE(p44, 1)).toBe(C2S_UNIT_TYPE_OBJECT)
    expect(readU32LE(p44, 5)).toBe(0x00000098)
    expect(readU32LE(p44, 9)).toBe(0x55667788)
    expect(readU16LE(p44, 13)).toBe(C2S_ORIFICE_SUBACTION_INSERT)
    expect([p44[15], p44[16]]).toEqual([0, 0])
    expect(readU16LE(p44Cancel, 13)).toBe(C2S_ORIFICE_SUBACTION_CANCEL)

    // 0x48 (1B, C9): [0x48]
    expect(Array.from(p48)).toEqual([0x48])

    // 0x4F (7B): [0x4F, u16LE buttonId, u16LE goldHi, u16LE goldLo]
    expect(p4fTransmute.byteLength).toBe(7)
    expect(readU16LE(p4fTransmute, 1)).toBe(0x18)
    expect(readU16LE(p4fTransmute, 3)).toBe(0)
    expect(readU16LE(p4fTransmute, 5)).toBe(0)
    expect(readU16LE(p4fClose, 1)).toBe(0x17)
    expect(readU16LE(p4fGold, 1)).toBe(0x04)
    expect(readU16LE(p4fGold, 3)).toBe(0x0001)
    expect(readU16LE(p4fGold, 5)).toBe(0x86a0)
  })

  it('rejects out-of-range encoder arguments cleanly', () => {
    expect(() => encodeC2sEquipCursorItem(1, 0)).toThrow(RangeError)
    expect(() => encodeC2sEquipCursorItem(1, 11)).toThrow(RangeError)
    expect(() => encodeC2sUnequipBodyLoc(0)).toThrow(RangeError)
    expect(() => encodeC2sUnequipBodyLoc(11)).toThrow(RangeError)
    expect(() => encodeC2sSwapCursorWithBodyItem(1, 0)).toThrow(RangeError)
    expect(() => encodeC2sPlaceCursorInBuffer(-1, 0, 0, 0)).toThrow(RangeError)
    expect(() => encodeC2sStaffInOrifice(1, 2, 0x10000)).toThrow(RangeError)
    expect(() => encodeC2sTradeButton(0x10000)).toThrow(RangeError)
  })
})

describe('[K8a-1] Read-only observer additions (gridX/gridY & observeTrueTalRashaTombLevelId)', () => {
  it('reads nBossTombLevel purely from pAct[1]->pDrlg+0x94 and returns null when unloaded or out of range', () => {
    expect(READ_ONLY_KERNEL_ACCESS_WHITELIST.D2DrlgStrc.nBossTombLevel).toBe(0x94)

    const makeMem = (words: ReadonlyMap<number, number>): ReadOnlyMemory113c => ({
      u8: () => 0,
      u16: () => 0,
      u32: (p: number) => words.get(p >>> 0) ?? 0,
      get: (base: number, f: FieldLayout113c, index = 0) =>
        words.get(((base + f.off + index * 4) >>> 0)) ?? 0,
    })

    const pGame = 0x40010000
    const pAct2 = 0x40020000
    const pDrlg = 0x40030000
    const makeView = (tombLevel: number, hasAct2 = true): ReadOnlyKernelView => {
      const map = new Map<number, number>()
      if (hasAct2) {
        map.set((pGame + 0xbc + 4) >>> 0, pAct2)
        map.set((pAct2 + 0x48) >>> 0, pDrlg)
        map.set((pDrlg + 0x94) >>> 0, tombLevel)
      }
      return {
        m: makeMem(map),
        pGame,
        pPlayer: 0x40040000,
        frame: 5,
        act: 1,
        areaId: 40,
        difficulty: 0,
      }
    }

    for (let tomb = 66; tomb <= 72; tomb++) {
      expect(observeTrueTalRashaTombLevelId(makeView(tomb, true))).toBe(tomb)
    }
    expect(observeTrueTalRashaTombLevelId(makeView(69, false))).toBeNull()
    expect(observeTrueTalRashaTombLevelId(makeView(0, true))).toBeNull()
    expect(observeTrueTalRashaTombLevelId(makeView(65, true))).toBeNull()
    expect(observeTrueTalRashaTombLevelId(makeView(73, true))).toBeNull()
  })

  it('observes true Tal Rasha tomb (66..72) and item gridX/gridY read-only on live Act 1 & Act 2 kernels', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()

    // Act 1 save: Act 2 is not loaded -> observeTrueTalRashaTombLevelId returns null; inventory items expose exact gridX/gridY.
    const act1Bytes = new Uint8Array(readFileSync(ACT1_SORC_SAVE))
    const act1Parsed = readD2sSave113c(act1Bytes, tables)
    const d1 = BotDriver.create({
      d2s: act1Bytes,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      tables,
      maxFrames: 100,
    })
    d1.stepFrames(2)
    expect(observeTrueTalRashaTombLevelId(d1.adapter)).toBeNull()

    const inv1 = readPlayerInventoryItems(d1.adapter).filter((it) => it.isInventory)
    const d2sInv1 = act1Parsed.items.filter((it) => it.container === 'inventory')
    expect(inv1.length).toBe(d2sInv1.length)
    for (let i = 0; i < d2sInv1.length; i++) {
      const expected = d2sInv1[i]!
      expect(
        inv1.some(
          (obs) =>
            obs.code === expected.code.trim() &&
            obs.gridX === expected.gridX &&
            obs.gridY === expected.gridY,
        ),
      ).toBe(true)
    }

    // Act 2 save: strictly read-only observation returns valid tomb 66..72 with 0 RNG/room mutation.
    const act2Bytes = new Uint8Array(readFileSync(ACT2_SAVE))
    const d2 = BotDriver.create({
      d2s: act2Bytes,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      tables,
      maxFrames: 100,
    })
    d2.stepFrames(2)
    const rawView = extractReadOnlyKernelView(d2.adapter)
    const seedsBefore = readGameRngSeeds(rawView)
    const roomsBefore = readActiveRooms(rawView).length
    const strictView: ReadOnlyKernelView = {
      ...rawView,
      m: {
        u8: (p) => rawView.m.u8(p),
        u16: (p) => rawView.m.u16(p),
        u32: (p) => rawView.m.u32(p),
        get: (b, f, idx) => rawView.m.get(b, f, idx),
      },
    }
    const trueTomb = observeTrueTalRashaTombLevelId(strictView)
    expect(trueTomb).not.toBeNull()
    expect(trueTomb!).toBeGreaterThanOrEqual(66)
    expect(trueTomb!).toBeLessThanOrEqual(72)
    expect(readGameRngSeeds(rawView)).toEqual(seedsBefore)
    expect(readActiveRooms(rawView).length).toBe(roomsBefore)
  }, 60_000)
})

describe('[K8a-1] Pathfinder 1-tile corridor diagonal corner-clipping guard', () => {
  it('blocks diagonal corner-clipping across walls and closed door frames and preserves narrow zigzag corners', () => {
    // Construct a 1-tile zigzag corridor (like Maggot Lair L62..64 / Arcane L74 / Jungle bridges):
    // Walkable tiles: (1,1) -> (2,1) -> (2,2) -> (3,2) -> (3,3) -> (4,3) -> (4,4) -> (5,4)
    // Everything else is solid wall (0x0001).
    const cells = new Map<string, number>()
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        cells.set(`${x},${y}`, 0x0001)
      }
    }
    const corridor: readonly (readonly [number, number])[] = [
      [1, 1],
      [2, 1],
      [2, 2],
      [3, 2],
      [3, 3],
      [4, 3],
      [4, 4],
      [5, 4],
    ]
    for (const [x, y] of corridor) {
      cells.set(`${x},${y}`, 0)
    }
    const grid = makeSyntheticGrid(8, 8, cells)

    // Direct diagonal step (1,1) -> (2,2) MUST be rejected because (1,2) is a wall!
    expect(isDiagonalStepSafe(grid, 1, 1, 1, 1)).toBe(false)

    const res = findPath(grid, { x: 1, y: 1 }, { x: 5, y: 4 }, { arrivalRadius: 0 })
    expect(res.reachedGoal).toBe(true)
    // Path must strictly traverse every orthogonal sub-tile with zero diagonal steps.
    expect(res.path).toEqual(corridor.map(([x, y]) => ({ x, y })))
    // Compressed waypoints must preserve intermediate corners so C2S 0x03 never clips diagonally across walls!
    expect(res.waypoints.length).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < res.waypoints.length; i++) {
      const a = res.waypoints[i - 1]!
      const b = res.waypoints[i]!
      const dx = Math.abs(b.x - a.x)
      const dy = Math.abs(b.y - a.y)
      // In this strict 1-tile staircase, consecutive waypoints cannot jump diagonally across walls.
      expect(dx === 0 || dy === 0).toBe(true)
    }
  })

  it('forbids diagonal corner-clipping past a closed door cell (must walk orthogonally through the door)', () => {
    // Wall at x=3, closed door at (3,2), plus wall at (2,3) leaving (3,2) as a diagonal neighbor of (2,2)->(3,3).
    const cells = new Map<string, number>()
    for (let y = 0; y < 6; y++) {
      cells.set(`3,${y}`, y === 2 ? COLLIDE_DOOR_BIT_113C : 0x0001)
    }
    const grid = makeSyntheticGrid(7, 6, cells)
    // (2,1) -> (3,2) is diagonal and (3,1) is wall -> unsafe.
    expect(isDiagonalStepSafe(grid, 2, 1, 1, 1)).toBe(false)
    // Even if (3,1) were walkable and (3,2) is a closed door, stepping diagonally past a closed door is unsafe!
    cells.set('3,1', 0)
    expect(isDiagonalStepSafe(grid, 2, 2, 1, -1)).toBe(false)
    expect(isDiagonalStepSafe(grid, 2, 1, 1, 1)).toBe(true) // both (3,1) and (2,2) are walkable

    const doorObj = makeObservedObject({
      unitId: 501,
      classId: 13,
      x: 3,
      y: 2,
      levelId: 62,
      isDoor: true,
      isClosedDoor: true,
    })
    // Restore solid wall at (3,1) so (3,2) is the sole passage.
    cells.set('3,1', 0x0001)
    const pathRes = findPath(grid, { x: 1, y: 1 }, { x: 5, y: 4 }, {
      arrivalRadius: 0,
      closedDoors: [doorObj],
    })
    expect(pathRes.reachedGoal).toBe(true)
    expect(pathRes.doorsAlongPath.map((d) => d.unitId)).toEqual([501])
    // Must enter (3,2) orthogonally from (2,2) and exit orthogonally to (4,2).
    const doorIdx = pathRes.path.findIndex((p) => p.x === 3 && p.y === 2)
    expect(doorIdx).toBeGreaterThan(0)
    expect(pathRes.path[doorIdx - 1]).toEqual({ x: 2, y: 2 })
    expect(pathRes.path[doorIdx + 1]).toEqual({ x: 4, y: 2 })
  })
})

describe('[K8a-1] Reusable C2S-only primitives & C6/C9 packet-ordering invariants', () => {
  it('transmuteInCube obeys strict C6 order: 0x19->0x2A -> 0x20 -> 0x4F(0x18) -> extract 0x19/0x18 WHILE OPEN -> 0x4F(0x17) LAST', () => {
    const sent: Uint8Array[] = []
    let frame = 10
    let cubeOpen = false
    let nextUid = 900
    const items: MutableSimItem[] = [
      { unitId: 10, classId: 549, code: 'box', animMode: 0, quality: 2, bodyLoc: 0, invPage: 0, gridX: 0, gridY: 0 },
      { unitId: 11, classId: 521, code: 'msf', animMode: 0, quality: 7, bodyLoc: 0, invPage: 0, gridX: 2, gridY: 0 },
      { unitId: 12, classId: 520, code: 'vip', animMode: 0, quality: 7, bodyLoc: 0, invPage: 0, gridX: 3, gridY: 0 },
    ]
    const plr = { ...makeBasePlayer({ areaId: 40, act: 1 }) }

    const itemSizes: Record<string, { invWidth: number; invHeight: number }> = {
      box: { invWidth: 2, invHeight: 2 },
      msf: { invWidth: 1, invHeight: 3 },
      vip: { invWidth: 1, invHeight: 1 },
      hst: { invWidth: 1, invHeight: 4 },
    }

    const ctx: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frame
      },
      maxFrames: 500,
      get currentAreaId() {
        return plr.areaId
      },
      observePlayer: () => ({ ...plr }),
      observeInventoryItems: () => items.map(toObservedItem),
      observeActiveUnits: () => ({ monsters: [], npcs: [], objects: [], groundItems: [], warps: [] }),
      observeGeneratedLevelRooms: () => [],
      getItemGridSize: (code) => itemSizes[code.trim()] ?? { invWidth: 1, invHeight: 1 },
      stepFrames: (n, stopWhen) => {
        let stepped = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frame++
          stepped++
        }
        return stepped
      },
      walkTo: () => ({ reached: true, framesUsed: 0, finalPos: { x: plr.x, y: plr.y }, finalAreaId: plr.areaId }),
      engageMonsters: () => ({ killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }),
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: () => false,
      sendC2S: (pkt) => {
        sent.push(pkt)
        const op = pkt[0]!
        if (op === 0x19) {
          const uid = readU32LE(pkt, 1)
          const it = items.find((x) => x.unitId === uid)!
          // Real 1.13c C6 rule (`k2-w7b4-113c.ts:3240`): C2S 0x19 rejects invPage !== 0 if bInteract === 0!
          if (it.invPage !== 0 && !cubeOpen) {
            throw new Error('C6 VIOLATION: C2S 0x19 from invPage=3 rejected because Cube was closed!')
          }
          it.animMode = 4
          plr.cursorItemUnitId = uid
        } else if (op === 0x2a) {
          const curUid = readU32LE(pkt, 1)
          const boxUid = readU32LE(pkt, 5)
          expect(boxUid).toBe(10)
          const it = items.find((x) => x.unitId === curUid)!
          it.animMode = 0
          it.invPage = C2S_INV_PAGE_CUBE
          plr.cursorItemUnitId = 0
        } else if (op === 0x20) {
          const boxUid = readU32LE(pkt, 1)
          expect(boxUid).toBe(10)
          cubeOpen = true
          plr.isInteracting = true
        } else if (op === 0x4f) {
          const btn = readU16LE(pkt, 1)
          if (btn === C2S_TRADE_BUTTON_TRANSMUTE_CUBE) {
            expect(cubeOpen).toBe(true)
            // Consume msf + vip in Cube and spawn `hst` (1x4) inside Cube (`invPage = 3`)
            for (let i = items.length - 1; i >= 0; i--) {
              if (items[i]!.invPage === C2S_INV_PAGE_CUBE) items.splice(i, 1)
            }
            items.push({
              unitId: nextUid++,
              classId: 522,
              code: 'hst',
              animMode: 0,
              quality: 7,
              bodyLoc: 0,
              invPage: C2S_INV_PAGE_CUBE,
              gridX: 0,
              gridY: 0,
            })
          } else if (btn === C2S_TRADE_BUTTON_CLOSE_CUBE) {
            cubeOpen = false
            plr.isInteracting = false
          }
        } else if (op === 0x18) {
          const uid = readU32LE(pkt, 1)
          const gx = readU32LE(pkt, 5)
          const gy = readU32LE(pkt, 9)
          const page = readU32LE(pkt, 13)
          const it = items.find((x) => x.unitId === uid)!
          it.animMode = 0
          it.invPage = page
          it.gridX = gx
          it.gridY = gy
          plr.cursorItemUnitId = 0
        }
      },
    }

    const res = transmuteInCube(ctx, ['msf', 'vip'], { expectedOutputCodes: ['hst'] })
    expect(res.ok).toBe(true)
    expect(res.cubeUnitId).toBe(10)
    expect(res.insertedIngredientUnitIds).toEqual([11, 12])
    expect(res.extractedOutputItems).toHaveLength(1)
    expect(res.extractedOutputItems[0]!.code).toBe('hst')
    // `box` occupies (0..1, 0..1), so first free 1x4 slot for `hst` is (2, 0).
    expect(res.extractedOutputItems[0]!.gridX).toBe(2)
    expect(res.extractedOutputItems[0]!.gridY).toBe(0)
    expect(cubeOpen).toBe(false)

    // Verify exact C6 packet order: 0x19, 0x2A, 0x19, 0x2A, 0x20, 0x4F(0x18), 0x19, 0x18, 0x4F(0x17)
    expect(sent.map((p) => p[0])).toEqual([0x19, 0x2a, 0x19, 0x2a, 0x20, 0x4f, 0x19, 0x18, 0x4f])
    expect(readU16LE(sent[5]!, 1)).toBe(C2S_TRADE_BUTTON_TRANSMUTE_CUBE)
    expect(readU16LE(sent[8]!, 1)).toBe(C2S_TRADE_BUTTON_CLOSE_CUBE)

    // Verify helper findFreeInventoryGridSlot directly respects gridX/gridY occupancy.
    const freeFor2x2 = findFreeInventoryGridSlot(
      items.map(toObservedItem),
      'box',
      (c) => itemSizes[c] ?? { invWidth: 1, invHeight: 1 },
    )
    expect(freeFor2x2).toEqual({ x: 3, y: 0 })
  })

  it('placeHoradricStaffInOrifice obeys strict C6 order: C2S 0x13 on Obj 152 FIRST -> 0x19 (hst) -> 0x44 (2, orifice, hst, 3)', () => {
    const sent: Uint8Array[] = []
    let frame = 20
    let orificeOpenedBy0x13 = false
    const plr = { ...makeBasePlayer({ areaId: 68, act: 1, x: 5100, y: 5100 }) }
    const items: MutableSimItem[] = [
      { unitId: 77, classId: 522, code: 'hst', animMode: 0, quality: 7, bodyLoc: 0, invPage: 0, gridX: 0, gridY: 0 },
    ]
    const objects: ObservedObject[] = [
      makeObservedObject({ unitId: 1520, classId: HORADRIC_ORIFICE_CLASS_ID, x: 5102, y: 5100, levelId: 68, animMode: 0 }),
    ]

    const ctx: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frame
      },
      maxFrames: 400,
      get currentAreaId() {
        return plr.areaId
      },
      observePlayer: () => ({ ...plr }),
      observeInventoryItems: () => items.map(toObservedItem),
      observeActiveUnits: () => ({ monsters: [], npcs: [], objects, groundItems: [], warps: [] }),
      observeGeneratedLevelRooms: () => [],
      stepFrames: (n, stopWhen) => {
        let s = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frame++
          s++
        }
        return s
      },
      walkTo: (x, y) => {
        plr.x = x
        plr.y = y
        frame += 2
        return { reached: true, framesUsed: 2, finalPos: { x, y }, finalAreaId: plr.areaId }
      },
      engageMonsters: () => ({ killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }),
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: () => false,
      sendC2S: (pkt) => {
        sent.push(pkt)
        const op = pkt[0]!
        if (op === 0x13) {
          if (plr.cursorItemUnitId !== 0) {
            throw new Error('C6 VIOLATION: C2S 0x13 rejected while cursor holds an item!')
          }
          expect(readU32LE(pkt, 1)).toBe(C2S_UNIT_TYPE_OBJECT)
          expect(readU32LE(pkt, 5)).toBe(1520)
          orificeOpenedBy0x13 = true
          objects[0] = { ...objects[0]!, animMode: 1 }
        } else if (op === 0x19) {
          if (!orificeOpenedBy0x13) {
            throw new Error('C6 VIOLATION: C2S 0x19 emitted before C2S 0x13 on Obj 152!')
          }
          const uid = readU32LE(pkt, 1)
          items[0]!.animMode = 4
          plr.cursorItemUnitId = uid
        } else if (op === 0x44) {
          if (!orificeOpenedBy0x13) {
            throw new Error('C6 VIOLATION: C2S 0x44 emitted before C2S 0x13 on Obj 152!')
          }
          expect(readU32LE(pkt, 1)).toBe(C2S_UNIT_TYPE_OBJECT)
          expect(readU32LE(pkt, 5)).toBe(1520)
          expect(readU32LE(pkt, 9)).toBe(77)
          expect(readU16LE(pkt, 13)).toBe(C2S_ORIFICE_SUBACTION_INSERT)
          items.splice(0, 1)
          plr.cursorItemUnitId = 0
          objects.push(
            makeObservedObject({
              unitId: 1001,
              classId: DURIEL_LAIR_PORTAL_CLASS_ID,
              x: 5105,
              y: 5100,
              levelId: 68,
              isPortal: true,
            }),
          )
        }
      },
    }

    const res = placeHoradricStaffInOrifice(ctx, 1520, 77)
    expect(res.ok).toBe(true)
    expect(res.portalOpened).toBe(true)
    expect(sent.map((p) => p[0])).toEqual([0x13, 0x19, 0x44])
  })

  it('equipQuestWeaponAndOperateObject swaps bodyLoc=4, clicks Obj 404 2x / Obj 376 3x, and restores original weapon', () => {
    const sent: Uint8Array[] = []
    let frame = 10
    const plr = { ...makeBasePlayer({ areaId: 83, act: 2 }) }
    const items: MutableSimItem[] = [
      { unitId: 30, classId: 10, code: 'orb', animMode: 1, quality: 6, bodyLoc: 4, invPage: 0xff, gridX: 0, gridY: 0 },
      { unitId: 31, classId: 174, code: 'qf2', animMode: 0, quality: 7, bodyLoc: 0, invPage: 0, gridX: 0, gridY: 0 },
    ]
    const objects: ObservedObject[] = [
      makeObservedObject({ unitId: 4040, classId: 404, x: 5101, y: 5100, levelId: 83, animMode: 0 }),
    ]
    let orbClicks = 0

    const ctx: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frame
      },
      maxFrames: 400,
      get currentAreaId() {
        return plr.areaId
      },
      observePlayer: () => ({ ...plr }),
      observeInventoryItems: () => items.map(toObservedItem),
      observeActiveUnits: () => ({ monsters: [], npcs: [], objects, groundItems: [], warps: [] }),
      observeGeneratedLevelRooms: () => [],
      getItemGridSize: (c) => (c.trim() === 'qf2' ? { invWidth: 2, invHeight: 3 } : { invWidth: 1, invHeight: 2 }),
      stepFrames: (n, stopWhen) => {
        let s = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frame++
          s++
        }
        return s
      },
      walkTo: (x, y) => {
        plr.x = x
        plr.y = y
        frame++
        return { reached: true, framesUsed: 1, finalPos: { x, y }, finalAreaId: plr.areaId }
      },
      engageMonsters: () => ({ killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }),
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: () => false,
      sendC2S: (pkt) => {
        sent.push(pkt)
        const op = pkt[0]!
        if (op === 0x19) {
          const uid = readU32LE(pkt, 1)
          const it = items.find((x) => x.unitId === uid)!
          it.animMode = 4
          plr.cursorItemUnitId = uid
        } else if (op === 0x1d) {
          const uid = readU32LE(pkt, 1)
          const loc = pkt[5]!
          const incoming = items.find((x) => x.unitId === uid)!
          const prev = items.find((x) => x.animMode === 1 && x.bodyLoc === loc)!
          incoming.animMode = 1
          incoming.bodyLoc = loc
          incoming.invPage = 0xff
          prev.animMode = 4
          prev.bodyLoc = 0
          plr.cursorItemUnitId = prev.unitId
        } else if (op === 0x1a) {
          const uid = readU32LE(pkt, 1)
          const loc = pkt[5]!
          const incoming = items.find((x) => x.unitId === uid)!
          incoming.animMode = 1
          incoming.bodyLoc = loc
          incoming.invPage = 0xff
          plr.cursorItemUnitId = 0
        } else if (op === 0x18) {
          const uid = readU32LE(pkt, 1)
          const it = items.find((x) => x.unitId === uid)!
          it.animMode = 0
          it.invPage = readU32LE(pkt, 13)
          it.gridX = readU32LE(pkt, 5)
          it.gridY = readU32LE(pkt, 9)
          plr.cursorItemUnitId = 0
        } else if (op === 0x13) {
          expect(items.some((x) => x.unitId === 31 && x.animMode === 1 && x.bodyLoc === 4)).toBe(true)
          orbClicks++
          if (orbClicks === 2) {
            // Compelling Orb smashes on 2nd click and consumes Khalim's Will (`qf2`).
            const idx = items.findIndex((x) => x.unitId === 31)
            if (idx >= 0) items.splice(idx, 1)
            objects[0] = { ...objects[0]!, animMode: 2 }
          }
        }
      },
    }

    const res = equipQuestWeaponAndOperateObject(ctx, 'qf2', 404, 2, { waitForFinalMode: 2 })
    expect(res.ok).toBe(true)
    expect(res.clicksSent).toBe(2)
    expect(res.restoredOriginalWeapon).toBe(true)
    // Swap in qf2 -> stow orig -> 2x click Obj 404 -> restore orig to now-empty slot 4 via 0x1A
    expect(sent.map((p) => p[0])).toEqual([0x19, 0x1d, 0x18, 0x13, 0x13, 0x19, 0x1a])
  })

  it('useRedOrSpecialPortal emits C2S 0x13, waits area transition, and emits C2S 0x48 when clearIntroAfterActChange is set', () => {
    const sent: Uint8Array[] = []
    let frame = 5
    const plr = { ...makeBasePlayer({ areaId: 102, act: 2 }) }
    const objects: ObservedObject[] = [
      makeObservedObject({ unitId: 3420, classId: 342, x: 5101, y: 5100, levelId: 102, isPortal: true }),
    ]

    const ctx: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frame
      },
      maxFrames: 200,
      get currentAreaId() {
        return plr.areaId
      },
      observePlayer: () => ({ ...plr }),
      observeInventoryItems: () => [],
      observeActiveUnits: () => ({ monsters: [], npcs: [], objects, groundItems: [], warps: [] }),
      observeGeneratedLevelRooms: () => [],
      stepFrames: (n, stopWhen) => {
        let s = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frame++
          s++
        }
        return s
      },
      walkTo: (x, y) => {
        plr.x = x
        plr.y = y
        frame++
        return { reached: true, framesUsed: 1, finalPos: { x, y }, finalAreaId: plr.areaId }
      },
      engageMonsters: () => ({ killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }),
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: () => false,
      sendC2S: (pkt) => {
        sent.push(pkt)
        if (pkt[0] === 0x13) {
          plr.areaId = 103
          plr.act = 3
        }
      },
    }

    const res = useRedOrSpecialPortal(ctx, 342, 103, { clearIntroAfterActChange: true })
    expect(res.ok).toBe(true)
    expect(res.finalAreaId).toBe(103)
    expect(res.clearedPlayerIntro).toBe(true)
    expect(sent.map((p) => p[0])).toEqual([0x13, 0x48])
  })

  it('interactWithNpcService obeys strict C6 & C9 packet order (0x13 -> 0x2F -> 0x31 -> 0x19 WHILE OPEN -> 0x38 -> 0x30 -> [0x48])', () => {
    // Subcase A: Larzuk socket service (`0x1FF` = 511) with scroll + cursor item `cap`.
    const sentA: Uint8Array[] = []
    let frameA = 10
    const plrA = { ...makeBasePlayer({ areaId: 109, act: 4 }) }
    const itemsA: MutableSimItem[] = [
      { unitId: 88, classId: 306, code: 'cap', animMode: 0, quality: 2, bodyLoc: 0, invPage: 0, gridX: 0, gridY: 0 },
    ]
    const larzuk = makeObservedMonster({
      unitId: 5110,
      classId: 511,
      x: 5101,
      y: 5100,
      levelId: 109,
      isNpc: true,
      isInteractable: true,
      isKillable: false,
      isFriendly: true,
      isHostile: false,
    })

    const ctxA: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frameA
      },
      maxFrames: 300,
      get currentAreaId() {
        return plrA.areaId
      },
      observePlayer: () => ({ ...plrA }),
      observeInventoryItems: () => itemsA.map(toObservedItem),
      observeActiveUnits: () => ({ monsters: [larzuk], npcs: [larzuk], objects: [], groundItems: [], warps: [] }),
      observeGeneratedLevelRooms: () => [],
      stepFrames: (n, stopWhen) => {
        let s = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frameA++
          s++
        }
        return s
      },
      walkTo: () => ({ reached: true, framesUsed: 0, finalPos: { x: plrA.x, y: plrA.y }, finalAreaId: plrA.areaId }),
      engageMonsters: () => ({ killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }),
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: (cid, opts) => {
        expect(cid).toBe(511)
        expect(opts?.closeAfter).toBe(false)
        // Must have empty cursor when emitting C2S 0x13!
        expect(plrA.cursorItemUnitId).toBe(0)
        sentA.push(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, larzuk.unitId))
        plrA.isInteracting = true
        plrA.interactType = C2S_UNIT_TYPE_MONSTER
        plrA.interactUnitId = larzuk.unitId
        sentA.push(encodeNpcInit(larzuk.unitId))
        if (opts?.scrollIds !== undefined) {
          for (const sid of opts.scrollIds) {
            sentA.push(encodeNpcQuestMessage(larzuk.unitId, sid))
          }
        }
        frameA += 4
        return true
      },
      sendC2S: (pkt) => {
        sentA.push(pkt)
        const op = pkt[0]!
        if (op === 0x19) {
          // C6 invariant: NPC dialog MUST be open when picking item to cursor for Larzuk/Anya!
          expect(plrA.isInteracting).toBe(true)
          const uid = readU32LE(pkt, 1)
          itemsA[0]!.animMode = 4
          plrA.cursorItemUnitId = uid
        } else if (op === 0x38) {
          expect(plrA.isInteracting).toBe(true)
          expect(readU32LE(pkt, 1)).toBe(0)
          expect(readU32LE(pkt, 5)).toBe(5110)
          expect(readU32LE(pkt, 9)).toBe(88)
          expect(plrA.cursorItemUnitId).toBe(88)
        } else if (op === 0x30) {
          plrA.isInteracting = false
          plrA.interactUnitId = 0
        }
      },
    }

    const resA = interactWithNpcService(ctxA, 511, {
      scrollIds: [0x4e7a],
      cursorItemCode: 'cap',
      serviceMenuOption: 0,
    })
    expect(resA.ok).toBe(true)
    expect(resA.npcUnitId).toBe(5110)
    expect(resA.cursorItemUnitId).toBe(88)
    expect(resA.clearedPlayerIntro).toBe(false)
    expect(sentA.map((p) => p[0])).toEqual([0x13, 0x2f, 0x31, 0x19, 0x38, 0x30])

    // Subcase B: Meshif Act 2 -> Act 3 sailing (`0xD2` = 210) transitions area & emits C2S 0x48 (C9).
    const sentB: Uint8Array[] = []
    let frameB = 10
    const plrB = { ...makeBasePlayer({ areaId: 40, act: 1 }) }
    const meshif = makeObservedMonster({
      unitId: 2100,
      classId: 0xd2,
      x: 5101,
      y: 5100,
      levelId: 40,
      isNpc: true,
      isInteractable: true,
      isKillable: false,
      isFriendly: true,
      isHostile: false,
    })
    const ctxB: BotPrimitiveContext = {
      ...ctxA,
      get frame() {
        return frameB
      },
      get currentAreaId() {
        return plrB.areaId
      },
      observePlayer: () => ({ ...plrB }),
      observeActiveUnits: () => ({ monsters: [meshif], npcs: [meshif], objects: [], groundItems: [], warps: [] }),
      stepFrames: (n, stopWhen) => {
        let s = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frameB++
          s++
        }
        return s
      },
      talkToNpc: (_cid, opts) => {
        sentB.push(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, meshif.unitId))
        plrB.isInteracting = true
        plrB.interactType = C2S_UNIT_TYPE_MONSTER
        plrB.interactUnitId = meshif.unitId
        sentB.push(encodeNpcInit(meshif.unitId))
        if (opts?.scrollIds !== undefined) {
          for (const sid of opts.scrollIds) sentB.push(encodeNpcQuestMessage(meshif.unitId, sid))
        }
        frameB += 3
        return true
      },
      sendC2S: (pkt) => {
        sentB.push(pkt)
        if (pkt[0] === 0x38) {
          plrB.areaId = 75
          plrB.act = 2
          plrB.isInteracting = false
        }
      },
    }

    const resB = interactWithNpcService(ctxB, 0xd2, {
      scrollIds: [0x1c2],
      serviceMenuOption: 0,
      clearIntroAfterActChange: true,
    })
    expect(resB.ok).toBe(true)
    expect(resB.transitionedArea).toBe(true)
    expect(resB.clearedPlayerIntro).toBe(true)
    expect(sentB.map((p) => p[0])).toEqual([0x13, 0x2f, 0x31, 0x38, 0x48])
  })

  it('stepMultiWaveTrigger clears sequential waves while ignoring unkillable 543:baalthrone & 545:baaltaunt', () => {
    let frame = 0
    const plr = { ...makeBasePlayer({ areaId: 131, act: 4, x: 15095, y: 5030 }) }
    const unkillables: ObservedMonster[] = [
      makeObservedMonster({ unitId: 5430, classId: 543, levelId: 131, x: 15095, y: 5025, isKillable: false, isHostile: false }),
      makeObservedMonster({ unitId: 5450, classId: 545, levelId: 131, x: 15097, y: 5028, isKillable: false, isHostile: false }),
    ]
    const waveClasses = [62, 105, 571]
    let nextWaveIdx = 0
    let activeWave: ObservedMonster[] = []
    const targetedClassBatches: (readonly number[] | undefined)[] = []

    const ctx: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frame
      },
      maxFrames: 600,
      get currentAreaId() {
        return plr.areaId
      },
      observePlayer: () => ({ ...plr }),
      observeInventoryItems: () => [],
      observeActiveUnits: () => ({
        monsters: [...unkillables, ...activeWave],
        npcs: [],
        objects: [],
        groundItems: [],
        warps: [],
      }),
      observeGeneratedLevelRooms: () => [],
      sendC2S: () => {},
      walkTo: (x, y) => {
        plr.x = x
        plr.y = y
        frame++
        return { reached: true, framesUsed: 1, finalPos: { x, y }, finalAreaId: plr.areaId }
      },
      stepFrames: (n, stopWhen) => {
        let s = 0
        for (let i = 0; i < n; i++) {
          if (stopWhen !== undefined && stopWhen()) break
          frame++
          s++
          if (activeWave.length === 0 && nextWaveIdx < waveClasses.length && s === 3) {
            const cid = waveClasses[nextWaveIdx++]!
            activeWave = [
              makeObservedMonster({
                unitId: 7000 + cid,
                classId: cid,
                levelId: 131,
                x: 15096,
                y: 5032,
                isKillable: true,
                isHostile: true,
              }),
            ]
          }
        }
        return s
      },
      engageMonsters: (opts) => {
        targetedClassBatches.push(opts?.targetClassIds)
        const killed = activeWave.map((m) => m.unitId)
        activeWave = []
        frame += 5
        return { killedCount: killed.length, killedUnitIds: killed, remainingCount: 0, framesUsed: 5 }
      },
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: () => false,
    }

    const res = stepMultiWaveTrigger(ctx, { x: 15095, y: 5030 }, 3, 20)
    expect(res.ok).toBe(true)
    expect(res.wavesCleared).toBe(3)
    expect(res.totalKills).toBe(3)
    expect(targetedClassBatches).toEqual([[62], [105], [571]])
  })

  it('destroyBarricadeOrPrisonDoor explicitly targets 434:prisondoor and 435:barricadetower', () => {
    let frame = 0
    const plr = { ...makeBasePlayer({ areaId: 111, act: 4, x: 3800, y: 5050 }) }
    let targets: ObservedMonster[] = [
      makeObservedMonster({ unitId: 4340, classId: ACT5_DESTRUCTIBLE_CLASS_IDS.PRISON_DOOR, levelId: 111, x: 3803, y: 5050 }),
      makeObservedMonster({ unitId: 4350, classId: ACT5_DESTRUCTIBLE_CLASS_IDS.BARRICADE_TOWER, levelId: 111, x: 3806, y: 5050 }),
    ]
    let capturedTargetClasses: readonly number[] | undefined

    const ctx: BotPrimitiveContext = {
      adapter: null as unknown as LocalKernelD2gsAdapter113c,
      get frame() {
        return frame
      },
      maxFrames: 300,
      get currentAreaId() {
        return plr.areaId
      },
      observePlayer: () => ({ ...plr }),
      observeInventoryItems: () => [],
      observeActiveUnits: () => ({ monsters: targets, npcs: [], objects: [], groundItems: [], warps: [] }),
      observeGeneratedLevelRooms: () => [],
      sendC2S: () => {},
      stepFrames: (n) => {
        frame += n
        return n
      },
      walkTo: () => ({ reached: true, framesUsed: 0, finalPos: { x: plr.x, y: plr.y }, finalAreaId: plr.areaId }),
      engageMonsters: (opts) => {
        capturedTargetClasses = opts?.targetClassIds
        const killed = targets.map((m) => m.unitId)
        targets = []
        frame += 4
        return { killedCount: killed.length, killedUnitIds: killed, remainingCount: 0, framesUsed: 4 }
      },
      exploreCurrentLevel: () => ({ roomsVisited: 0, monstersKilled: 0, stoppedByCondition: false, framesUsed: 0 }),
      talkToNpc: () => false,
    }

    const res = destroyBarricadeOrPrisonDoor(ctx)
    expect(res.ok).toBe(true)
    expect(res.destroyedCount).toBe(2)
    expect(res.destroyedUnitIds).toEqual([4340, 4350])
    expect(capturedTargetClasses).toEqual([434, 435])
  })
})
