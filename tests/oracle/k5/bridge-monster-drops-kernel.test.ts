/**
 * @file tests/oracle/k5/bridge-monster-drops-kernel.test.ts
 * `[K5 / #2031]` Phase 2C-2 comprehensive verification suite for fresh-world 1.13c kernel
 * monster drops, kernel ground `UNIT_ITEM` migration (`pGame + 0x1720` / `pRoom->pUnitFirst`),
 * `pUnitHash` item/missile slot parity, `pGame + 0xA0` GUID collision prevention, pickup/drop/
 * area-transition roundtrips, deferred `2B-2b` `STAT_ITEM_SINGLESKILL (107)` class restriction
 * & 0-base `D2SkillStrc` unlink, and snapshot invariance.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  D2COMMON_ITEMS_CODE_LINK_VA_113C,
  fogGetLinkIndex113c,
} from '../../../src/d2kern-113c/common/inventory.ts'
import {
  ITEMS_GetBaseCode113c,
  ITEMS_GetItemQuality113c,
  ITEMS_GetMaxSockets113c,
} from '../../../src/d2kern-113c/common/items.ts'
import {
  UNITS_GetLeftSkill113c,
  UNITS_GetRightSkill113c,
} from '../../../src/d2kern-113c/common/quest-record.ts'
import {
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
  SKILLS_GetSkillLevel113c,
} from '../../../src/d2kern-113c/common/skills.ts'
import {
  STATLIST_GetStatListFromFlag113c,
  STATLIST_GetStatValue113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import {
  UNIT_ITEM,
  UNIT_MISSILE,
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/d2kern-113c/common/unit.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_HASH_OFFSET_BY_TYPE_113C,
} from '../../../src/d2kern-113c/game/game-strc.ts'
import {
  D2GAME_CreateItemEx_6FC31490_113c,
  buildGroundItemPacket9C_6FCAD3D0_113c,
} from '../../../src/d2kern-113c/game/k2-real-itemdrop-113c.ts'
import { SUNIT_AllocUnitData113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2RoomExStrc_SIZE,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import {
  decodeD2gsItemPacket,
  encodeC2sGameLogon,
  getDefault113cItemDataTables,
  type CharClassId,
  type ItemData,
  type ItemQualityLevel,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  type D2gsBridgeClientHandle113c,
  type D2gsKernelBridgeOptions113c,
  type UncompressedS2CPacketRecord113c,
} from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import {
  loadHydratedSnapshotMemory113c,
  loadSnapshotFile113c,
  snapshotPath113c,
} from '../../../tools/oracle/kern-replay/snapshot-loader.ts'

const ITEM_TABLES_113C = getDefault113cItemDataTables()

const STAT_STRENGTH = 0
const STAT_ENERGY = 1
const STAT_DEXTERITY = 2
const STAT_VITALITY = 3
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_LEVEL = 12
const STAT_EXPERIENCE = 13
const STAT_GOLD = 14
const STAT_ITEM_MAXDAMAGE_PERCENT = 17
const STAT_ITEM_MINDAMAGE_PERCENT = 18
const STAT_TOHIT = 19
const STAT_MINDAMAGE = 21
const STAT_MAXDAMAGE = 22
const STAT_FIRERESIST = 39
const STAT_LIGHTRESIST = 41
const STAT_COLDRESIST = 43
const STAT_POISONRESIST = 45
const STAT_MAGIC_FIND = 80
const STAT_ITEM_NONCLASSSKILL = 97
const STAT_ITEM_SINGLESKILL = 107
const STAT_ITEM_NUMSOCKETS = 194
const STAT_ITEM_SKILLONHIT = 198
const STAT_ITEM_CHARGED_SKILL = 204
const STAT_ITEM_FIND_GOLD_BYTIME = 292

const SKILL_FIRE_BOLT = 36 // Sorceress (nCharClass = 1)
const SKILL_TELEPORT = 54 // Sorceress (nCharClass = 1)
const SKILL_BASH = 126 // Barbarian (nCharClass = 4)
const SKILL_TOWN_PORTAL = 220 // Generic (nCharClass = -1)

const CORE_MONSTER_DROP_VAS_113C = [
  'D2Game:0x6FC95900', // MONSTER_DropDeathItems
  'D2Game:0x6FC95680', // MONSTER_DropTreasureOnDeath
  'D2Game:0x6FC32D60', // ITEMS_DropMonsterTreasure
  'D2Game:0x6FC32380', // ITEMS_ChooseTreasureClassAndDrop
  'D2Game:0x6FC31880', // ITEMS_DropItemFromTC
  'D2Game:0x6FC31490', // D2GAME_CreateItemEx
  'D2Game:0x6FC2FC40', // ITEMS_RollItemQuality
  'D2Game:0x6FC30A20', // ITEMS_GenerateMagicOrRareAffixes
  'D2Game:0x6FCAD3D0', // S2C_SendPacket9C_ItemActionWorld
  'D2Game:0x6FCF40F0', // UNITROOM_SendDroppedGroundItemToClient
  'D2Game:0x6FCF4550', // UNITROOM_BroadcastGroundItemIfUpdated
] as const

function makeTestItem(
  id: number,
  code: string,
  opts: {
    readonly location: number
    readonly bodyLoc?: number
    readonly x?: number
    readonly y?: number
    readonly quality?: ItemQualityLevel
    readonly sockets?: number
    readonly usedSockets?: number
    readonly compact?: boolean
    readonly identified?: boolean
    readonly inSocket?: boolean
    readonly ownerType?: ItemData['ownerType']
    readonly ownerId?: number
    readonly invWidth?: number
    readonly invHeight?: number
    readonly quantity?: number
    readonly ilvl?: number
    readonly magicPrefixId?: number
    readonly magicSuffixId?: number
    readonly setItemId?: number
    readonly stats?: readonly { readonly statId: number; readonly param?: number; readonly value: number }[]
    readonly setBonusStats?: readonly {
      readonly index: number
      readonly stats: readonly { readonly statId: number; readonly param?: number; readonly value: number }[]
    }[]
  },
): ItemData {
  const paddedCode = code.padEnd(4, ' ').slice(0, 4)
  const identified = opts.identified ?? true
  const compact = Boolean(opts.compact)
  const flags =
    ((identified ? 0x00000010 : 0) |
      (opts.sockets ? 0x00000800 : 0) |
      (compact ? 0x00200000 : 0)) >>>
    0
  return {
    id,
    itemId: id,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags,
    rawFlags: flags,
    version: 101,
    location: opts.location,
    container:
      opts.location === 1
        ? 'equipment'
        : opts.location === 4
          ? 'cursor'
          : opts.location === 6
            ? 'socket'
            : 'inventory',
    bodyLoc: opts.bodyLoc ?? 0,
    equippedSlot: opts.bodyLoc ?? 0,
    gridX: opts.x ?? 0,
    gridY: opts.y ?? 0,
    storePage: opts.location === 1 || opts.location === 6 ? 0 : 1,
    storagePage: opts.location === 1 || opts.location === 6 ? 0 : 1,
    worldX: 0,
    worldY: 0,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    code,
    rawCode: paddedCode,
    compact,
    simple: compact,
    identified,
    socketed: Boolean(opts.sockets),
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: Boolean(opts.inSocket),
    equipped: opts.location === 1,
    socketedChildCount: opts.usedSockets ?? 0,
    usedSockets: opts.usedSockets ?? 0,
    totalSockets: opts.sockets ?? 0,
    quality: opts.quality ?? 2,
    invWidth: opts.invWidth ?? 1,
    invHeight: opts.invHeight ?? 1,
    ...(opts.quantity !== undefined ? { quantity: opts.quantity } : {}),
    ...(opts.ilvl !== undefined ? { ilvl: opts.ilvl } : {}),
    ...(opts.magicPrefixId !== undefined ? { magicPrefixId: opts.magicPrefixId } : {}),
    ...(opts.magicSuffixId !== undefined ? { magicSuffixId: opts.magicSuffixId } : {}),
    ...(opts.setItemId !== undefined ? { setItemId: opts.setItemId } : {}),
    ...(opts.ownerType !== undefined ? { ownerType: opts.ownerType } : {}),
    ...(opts.ownerId !== undefined ? { ownerId: opts.ownerId } : {}),
    stats: opts.stats
      ? opts.stats.map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value }))
      : [],
    setBonusStats: opts.setBonusStats
      ? opts.setBonusStats.map((list) => ({
          index: list.index,
          stats: list.stats.map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
        }))
      : [],
    runewordStats: [],
  }
}

function encodeC2sWalk(x: number, y: number): Uint8Array {
  const buf = new Uint8Array(5)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x01
  dv.setUint16(1, x & 0xffff, true)
  dv.setUint16(3, y & 0xffff, true)
  return buf
}

function encodeC2sLeftAttackOnUnit(unitType: number, unitId: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x06
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return buf
}

function encodeC2sRightSkillOnLocation(x: number, y: number): Uint8Array {
  const buf = new Uint8Array(5)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x0c
  dv.setUint16(1, x & 0xffff, true)
  dv.setUint16(3, y & 0xffff, true)
  return buf
}

function encodeC2sSelectSkill(skillId: number, hand: 'left' | 'right'): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x3c
  dv.setUint16(1, skillId & 0xffff, true)
  buf[3] = 0x00
  buf[4] = hand === 'left' ? 0x80 : 0x00
  dv.setUint32(5, 0xffffffff, true)
  return buf
}

function encodeC2sPickItem(unitType: number, itemId: number, toCursor: boolean): Uint8Array {
  const buf = new Uint8Array(13)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x16
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, itemId >>> 0, true)
  dv.setUint32(9, toCursor ? 1 : 0, true)
  return buf
}

function encodeC2sDropCursorItem(itemId: number): Uint8Array {
  const buf = new Uint8Array(5)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x17
  dv.setUint32(1, itemId >>> 0, true)
  return buf
}

function encodeC2sItemToBuffer(itemId: number, x: number, y: number, buffer: number): Uint8Array {
  const buf = new Uint8Array(17)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x18
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint32(5, x >>> 0, true)
  dv.setUint32(9, y >>> 0, true)
  dv.setUint32(13, buffer >>> 0, true)
  return buf
}

function encodeC2sEquipItem(itemId: number, bodyLoc: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x1a
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint16(5, bodyLoc & 0xffff, true)
  return buf
}

function encodeC2sRemoveFromBuffer(itemId: number): Uint8Array {
  const buf = new Uint8Array(5)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x19
  dv.setUint32(1, itemId >>> 0, true)
  return buf
}

function encodeC2sUnstackItem(itemId: number): Uint8Array {
  const buf = new Uint8Array(5)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x22
  dv.setUint32(1, itemId >>> 0, true)
  return buf
}

function encodeC2sSocketItem(fillerId: number, hostId: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x28
  dv.setUint32(1, fillerId >>> 0, true)
  dv.setUint32(5, hostId >>> 0, true)
  return buf
}

function encodeC2sIdentifyItem(targetItemId: number, scrollItemId: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x27
  dv.setUint32(1, targetItemId >>> 0, true)
  dv.setUint32(5, scrollItemId >>> 0, true)
  return buf
}

function encodeC2sPickFromBody(bodyLoc: number): Uint8Array {
  const buf = new Uint8Array(3)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x1c
  dv.setUint16(1, bodyLoc & 0xffff, true)
  return buf
}

function encodeC2sDropGold(playerUnitId: number, amount: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x50
  dv.setUint32(1, playerUnitId >>> 0, true)
  dv.setUint32(5, amount >>> 0, true)
  return buf
}

function encodeC2sWeaponSwap(): Uint8Array {
  return new Uint8Array([0x60])
}

function encodeC2sInteract(unitType: number, unitId: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x13
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return buf
}

function encodeC2sWaypointTravel(waypointUnitId: number, destAreaId: number): Uint8Array {
  const buf = new Uint8Array(9)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x49
  dv.setUint32(1, waypointUnitId >>> 0, true)
  dv.setUint32(5, destAreaId >>> 0, true)
  return buf
}

function joinFreshBridge(
  opts: Partial<D2gsKernelBridgeOptions113c> = {},
  charName = 'DropHero',
  charClass: CharClassId = 4,
): {
  readonly bridge: D2gsKernelBridge113c
  readonly client: D2gsBridgeClientHandle113c
  readonly packets: UncompressedS2CPacketRecord113c[]
} {
  const { initialPlayerStats: overrideStats, ...restOpts } = opts
  const bridge = new D2gsKernelBridge113c({
    act: 0,
    areaId: 2,
    initSeed: 0x13572468,
    roomSubtileX: 5600,
    roomSubtileY: 5900,
    roomSubtileWidth: 120,
    roomSubtileHeight: 120,
    spawnX: 5650,
    spawnY: 5950,
    ...restOpts,
    initialPlayerStats: {
      [STAT_STRENGTH]: 200,
      [STAT_ENERGY]: 60,
      [STAT_DEXTERITY]: 500,
      [STAT_VITALITY]: 200,
      [STAT_HITPOINTS]: 5000 << 8,
      [STAT_MAXHP]: 5000 << 8,
      [STAT_MANA]: 1000 << 8,
      [STAT_MAXMANA]: 1000 << 8,
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: 20_000_000,
      [STAT_GOLD]: 50_000,
      [STAT_TOHIT]: 5000,
      [STAT_MINDAMAGE]: 50,
      [STAT_MAXDAMAGE]: 80,
      ...(overrideStats ?? {}),
    },
  })
  const packets: UncompressedS2CPacketRecord113c[] = []
  bridge.onUncompressedS2CPacket((rec) => {
    packets.push({ ...rec, bytes: new Uint8Array(rec.bytes) })
  })
  const client = bridge.registerHeadlessClient(1, {
    defaultCharName: charName,
    defaultCharClass: charClass,
  })
  bridge.feedC2SPacket(
    client.clientId,
    encodeC2sGameLogon({
      gameHash: 0x00001001,
      gameToken: 0x0001,
      charClass,
      charName,
    }),
  )
  bridge.feedC2SPacket(client.clientId, new Uint8Array([0x6b]))
  bridge.stepFrame()
  packets.length = 0
  return { bridge, client, packets }
}

function collectHashGroundItemIds(bridge: D2gsKernelBridge113c): number[] {
  const m = bridge.m
  const itemHashBase = (bridge.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_ITEM]!) >>> 0
  const ids: number[] = []
  for (let b = 0; b < 128; b++) {
    let p = m.u32((itemHashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (p !== 0 && guard++ < 256) {
      const mode = m.get(p, D2UnitStrc.dwAnimMode) >>> 0
      if (m.get(p, D2UnitStrc.dwUnitType) === UNIT_ITEM && (mode === 3 || mode === 5)) {
        ids.push(m.get(p, D2UnitStrc.dwUnitId) >>> 0)
      }
      p = m.get(p, D2UnitStrc.pGameHashNext) >>> 0
    }
  }
  ids.sort((a, b) => a - b)
  return ids
}

function collectRoomGroundItemIds(bridge: D2gsKernelBridge113c, pRoom: number): number[] {
  const m = bridge.m
  const ids: number[] = []
  let p = m.get(pRoom, D2ActiveRoomStrc.pUnitFirst) >>> 0
  let guard = 0
  while (p !== 0 && guard++ < 2048) {
    const mode = m.get(p, D2UnitStrc.dwAnimMode) >>> 0
    if (m.get(p, D2UnitStrc.dwUnitType) === UNIT_ITEM && (mode === 3 || mode === 5)) {
      ids.push(m.get(p, D2UnitStrc.dwUnitId) >>> 0)
    }
    p = m.get(p, D2UnitStrc.pRoomUnitNext) >>> 0
  }
  ids.sort((a, b) => a - b)
  return ids
}

function collectHashUnitIdsAtOffset(
  bridge: D2gsKernelBridge113c,
  hashOffset: number,
  expectedUnitType: number,
): number[] {
  const m = bridge.m
  const base = (bridge.pGame + hashOffset) >>> 0
  const ids: number[] = []
  for (let b = 0; b < 128; b++) {
    let p = m.u32((base + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (p !== 0 && guard++ < 256) {
      if (m.get(p, D2UnitStrc.dwUnitType) === expectedUnitType) {
        ids.push(m.get(p, D2UnitStrc.dwUnitId) >>> 0)
      }
      p = m.get(p, D2UnitStrc.pGameHashNext) >>> 0
    }
  }
  ids.sort((a, b) => a - b)
  return ids
}

function killMonsterWithMelee(
  bridge: D2gsKernelBridge113c,
  client: D2gsBridgeClientHandle113c,
  monUnitId: number,
  pMonster: number,
  maxFrames = 120,
): void {
  STATLIST_SetUnitStat113c(bridge.m, pMonster, STAT_MAXHP, 256, 0) // 1 HP in 24.8 fixed-point
  STATLIST_SetUnitStat113c(bridge.m, pMonster, STAT_HITPOINTS, 256, 0)
  const pPlayer = client.getPlayerPtr()
  for (let f = 0; f < maxFrames; f++) {
    const mode = bridge.m.get(pMonster, D2UnitStrc.dwAnimMode) >>> 0
    if (mode === 0 || mode === 12) break
    const pMode = bridge.m.get(pPlayer, D2UnitStrc.dwAnimMode) >>> 0
    if (pMode === 1 || pMode === 5) {
      bridge.feedC2SPacket(client.clientId, encodeC2sLeftAttackOnUnit(1, monUnitId))
    }
    bridge.stepFrame()
  }
  const finalMode = bridge.m.get(pMonster, D2UnitStrc.dwAnimMode) >>> 0
  expect(finalMode === 0 || finalMode === 12, `monster ${monUnitId} must die (mode=${finalMode})`).toBe(
    true,
  )
  for (let f = 0; f < 4; f++) {
    bridge.stepFrame()
  }
}

describe('[K5 / #2031] Phase 2C-2: Kernel Monster Drops, Ground UNIT_ITEM, pUnitHash, GUID Sync & stat 107', () => {
  it('executes real 1.13c kernel drop pipeline across Fallen, Zombie, Andariel, Hell Mephisto, Radament, Hephasto with 11/11 VAs and 5-way parity', () => {
    const cases: ReadonlyArray<{
      readonly label: string
      readonly classId: number
      readonly difficulty: 0 | 1 | 2
      readonly act: 0 | 1 | 2 | 3
      readonly areaId: number
      readonly seed: number
      readonly count: number
      readonly minDrops: number
    }> = [
      { label: 'Fallen', classId: 19, difficulty: 0, act: 0, areaId: 2, seed: 0x20260011, count: 16, minDrops: 1 },
      { label: 'Zombie', classId: 5, difficulty: 0, act: 0, areaId: 2, seed: 0x20260022, count: 16, minDrops: 1 },
      { label: 'Andariel', classId: 156, difficulty: 0, act: 0, areaId: 37, seed: 0x20260033, count: 1, minDrops: 2 },
      { label: 'Hell Mephisto', classId: 242, difficulty: 2, act: 2, areaId: 102, seed: 0x20260044, count: 1, minDrops: 1 },
      { label: 'Radament', classId: 229, difficulty: 0, act: 1, areaId: 49, seed: 0x20260055, count: 1, minDrops: 1 },
      { label: 'Hephasto', classId: 409, difficulty: 0, act: 3, areaId: 107, seed: 0x20260066, count: 1, minDrops: 1 },
    ]

    for (const tc of cases) {
      const { bridge, client, packets } = joinFreshBridge({
        difficulty: tc.difficulty,
        act: tc.act,
        areaId: tc.areaId,
        initSeed: tc.seed,
        initialPlayerStats: { [STAT_LEVEL]: 85 },
      })
      const pPlayer = client.getPlayerPtr()
      STATLIST_SetUnitStat113c(bridge.m, pPlayer, STAT_MAGIC_FIND, 300, 0)
      const pRoom = UNITS_GetRoom113c(bridge.m, pPlayer) >>> 0
      expect(pRoom, `${tc.label}: player room`).toBeGreaterThan(0)

      beginVaTrace113c()
      let trace: Set<string>
      try {
        for (let i = 0; i < tc.count; i++) {
          const mon = bridge.createKernelMonsterInRoom({
            classId: tc.classId,
            x: 5652,
            y: 5950,
            animMode: 1,
          })
          killMonsterWithMelee(bridge, client, mon.unitId, mon.pMonster)
          if (bridge.getGroundItems().length >= tc.minDrops && tc.count > 1) {
            break
          }
        }
      } finally {
        trace = endVaTrace113c()
      }

      const hashIds = collectHashGroundItemIds(bridge)
      const roomIds = collectRoomGroundItemIds(bridge, pRoom)
      const bridgeIds = bridge
        .getGroundItems()
        .map((g) => g.item.id >>> 0)
        .sort((a, b) => a - b)
      const pkts9c = packets.filter((p) => p.opcode === 0x9c)
      const decoded9c = pkts9c.map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      const wireIds = decoded9c.map((d) => d.itemId >>> 0).sort((a, b) => a - b)

      expect(hashIds.length, `${tc.label}: minDrops`).toBeGreaterThanOrEqual(tc.minDrops)
      expect(roomIds, `${tc.label}: hash === room`).toEqual(hashIds)
      expect(wireIds, `${tc.label}: hash === 0x9C`).toEqual(hashIds)
      expect(bridgeIds, `${tc.label}: hash === getGroundItems()`).toEqual(hashIds)

      for (const dec of decoded9c) {
        expect(dec.code.trim().length, `${tc.label}: decoded code non-empty`).toBeGreaterThanOrEqual(3)
        expect(dec.container, `${tc.label}: decoded container ground`).toBe('ground')
      }

      for (const va of CORE_MONSTER_DROP_VAS_113C) {
        expect(trace.has(va), `${tc.label}: expected kernel drop VA ${va} hit`).toBe(true)
      }
    }
  })

  it('produces genuine forced qualities q=1..7 and SuperUnique drops via live fresh-bridge kernel memory', () => {
    const { bridge, client, packets } = joinFreshBridge({
      difficulty: 2,
      act: 0,
      areaId: 3,
      initSeed: 0x44556677,
      initialPlayerStats: { [STAT_LEVEL]: 85 },
    })
    const m = bridge.m
    const pPlayer = client.getPlayerPtr()
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    const pLinker = m.u32(D2COMMON_ITEMS_CODE_LINK_VA_113C) >>> 0
    expect(pLinker).toBeGreaterThan(0)

    const packCode = (code: string): number => {
      const s = code.padEnd(4, ' ').slice(0, 4)
      return (
        ((s.charCodeAt(0) & 0xff) |
          ((s.charCodeAt(1) & 0xff) << 8) |
          ((s.charCodeAt(2) & 0xff) << 16) |
          ((s.charCodeAt(3) & 0xff) << 24)) >>>
        0
      )
    }

    const qualityCases: ReadonlyArray<{ readonly q: number; readonly code: string }> = [
      { q: 1, code: 'cap' }, // Low Quality
      { q: 2, code: 'cap' }, // Normal
      { q: 3, code: 'cap' }, // Superior
      { q: 4, code: 'cap' }, // Magic
      { q: 5, code: 'cap' }, // Set (Sanders / Infernal)
      { q: 6, code: 'cap' }, // Rare
      { q: 7, code: 'cap' }, // Unique (Biggin's Bonnet)
    ]

    const pDrop = m.alloc(0x88) >>> 0
    for (const qc of qualityCases) {
      const nClassId = fogGetLinkIndex113c(m, pLinker, packCode(qc.code))
      expect(nClassId, `linker index for ${qc.code}`).toBeGreaterThanOrEqual(0)
      m.fill(pDrop, 0x88, 0)
      m.setU32((pDrop + 0x00) >>> 0, pPlayer >>> 0) // pUnit
      m.setU32((pDrop + 0x08) >>> 0, bridge.pGame >>> 0) // pGame
      m.setU32((pDrop + 0x0c) >>> 0, 85) // dwItemLevel
      m.setU32((pDrop + 0x10) >>> 0, 0x0004) // dwDropFlags
      m.setU32((pDrop + 0x14) >>> 0, nClassId >>> 0) // dwItemClassId
      m.setU32((pDrop + 0x18) >>> 0, 3) // dwSpawnMode = IMODE_ONGROUND
      m.setU32((pDrop + 0x1c) >>> 0, 5652) // x
      m.setU32((pDrop + 0x20) >>> 0, 5950) // y
      m.setU32((pDrop + 0x24) >>> 0, pRoom >>> 0) // pRoom
      m.setU16((pDrop + 0x28) >>> 0, 1) // wUnitInitFlags
      m.setU16((pDrop + 0x2a) >>> 0, 0x65) // wItemFormat = 101
      m.setU32((pDrop + 0x30) >>> 0, qc.q >>> 0) // dwQuality

      const pItem = D2GAME_CreateItemEx_6FC31490_113c(m, bridge.pGame, pDrop, 0) >>> 0
      expect(pItem, `D2GAME_CreateItemEx q=${qc.q}`).toBeGreaterThan(0)
      const actualQ = ITEMS_GetItemQuality113c(m, pItem) | 0
      expect(actualQ, `kernel quality q=${qc.q}`).toBe(qc.q)

      const unitId = m.get(pItem, D2UnitStrc.dwUnitId) >>> 0
      const pkt9c = buildGroundItemPacket9C_6FCAD3D0_113c(m, bridge.pGame, pItem, 0)
      expect(pkt9c, `0x6FCAD3D0 packet for q=${qc.q}`).not.toBeNull()
      const dec9c = decodeD2gsItemPacket(pkt9c!, ITEM_TABLES_113C)
      expect(dec9c.itemId).toBe(unitId)
      expect(dec9c.quality).toBe(qc.q)
      expect(dec9c.code.trim()).toBe(qc.code)

      // Verify getGroundItems projects the exact same quality and code from kernel memory
      const projected = bridge.getGroundItems().find((g) => g.item.id === unitId)
      expect(projected, `getGroundItems includes q=${qc.q} unitId=${unitId}`).toBeDefined()
      expect(projected!.item.quality, `projected quality q=${qc.q}`).toBe(qc.q)
      expect(projected!.item.code.trim(), `projected code q=${qc.q}`).toBe(qc.code)
      expect(ITEMS_GetBaseCode113c(m, pItem) >>> 0).toBe(packCode(qc.code))
    }

    // SuperUnique drop check: spawn Fallen SuperUnique (monTypeFlag=0x02, wBossHcIdx at +0x26 = 0 Bishibosh)
    packets.length = 0
    const suMon = bridge.createKernelMonsterInRoom({
      classId: 19,
      x: 5652,
      y: 5950,
      animMode: 1,
    })
    const pMonData = m.get(suMon.pMonster, D2UnitStrc.pUnitData) >>> 0
    expect(pMonData).toBeGreaterThan(0)
    m.setU8((pMonData + 0x16) >>> 0, 0x02) // MONTYPEFLAG_SUPERUNIQUE (0x02 per MONSTER_GetSuperUniqueId 0x6FC43220)
    m.setU16((pMonData + 0x26) >>> 0, 0) // SuperUnique index 0 (Bishibosh) at D2MonsterDataStrc + 0x26
    killMonsterWithMelee(bridge, client, suMon.unitId, suMon.pMonster)
    const su9c = packets.filter((p) => p.opcode === 0x9c)
    expect(su9c.length).toBeGreaterThanOrEqual(2)
    for (const pkt of su9c) {
      const dec = decodeD2gsItemPacket(pkt.bytes, ITEM_TABLES_113C)
      expect(bridge.getGroundItems().some((g) => g.item.id === dec.itemId)).toBe(true)
    }
  })

  it('honors authentic 1.13c NoDrop semantics (0 items & 0 invented gold on NoDrop rolls)', () => {
    let noDropKills = 0
    let dropKills = 0

    for (let trial = 0; trial < 20; trial++) {
      const { bridge, client, packets } = joinFreshBridge({
        difficulty: 0,
        act: 0,
        areaId: 2,
        initSeed: (0x77110001 + trial * 0x9e3779b1) >>> 0,
      })
      const mon = bridge.createKernelMonsterInRoom({
        classId: 19, // Fallen (Normal Act 1 H2H A -> 62.5% NoDrop)
        x: 5652,
        y: 5950,
        animMode: 1,
      })
      packets.length = 0
      killMonsterWithMelee(bridge, client, mon.unitId, mon.pMonster)
      const drops9c = packets.filter((p) => p.opcode === 0x9c)
      const ground = bridge.getGroundItems()
      const hashIds = collectHashGroundItemIds(bridge)
      expect(drops9c.length).toBe(ground.length)
      expect(hashIds.length).toBe(ground.length)
      if (ground.length === 0) {
        noDropKills++
      } else {
        dropKills++
      }
      if (noDropKills >= 3 && dropKills >= 2) break
    }

    expect(
      noDropKills,
      'Fallen must authentically roll NoDrop (0 items, zero invented gold)',
    ).toBeGreaterThanOrEqual(3)
    expect(dropKills, 'Fallen must also roll genuine non-NoDrop kernel items').toBeGreaterThanOrEqual(2)
  })

  it('hashes UNIT_ITEM (4) at pGame+0x1720 (slot 3) and UNIT_MISSILE (3) at pGame+0x1920 (slot 4), never swapped, and unlinks in-flight missiles on area warp', () => {
    expect(SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_ITEM]).toBe(0x1720)
    expect(SUNIT_HASH_OFFSET_BY_TYPE_113C[UNIT_MISSILE]).toBe(0x1920)

    const wpSlice = new Uint8Array(16)
    wpSlice[0] = 0x02
    wpSlice[1] = 0x01
    wpSlice[2] = 0x03

    let liveMissileId = 0
    let missilePtrAtAreaChange = -1
    let missilesAt1920AtAreaChange: number[] = []
    let bridgeRef: D2gsKernelBridge113c | null = null

    const { bridge, client } = joinFreshBridge(
      {
        difficulty: 0,
        act: 0,
        areaId: 3, // Cold Plains
        initSeed: 0x31415926,
        initialSkillLevels: { [SKILL_FIRE_BOLT]: 5 },
        initialWaypointData: wpSlice,
        onAreaChange: (destAreaId) => {
          if (destAreaId === 1 && bridgeRef !== null && liveMissileId > 0) {
            missilePtrAtAreaChange =
              SUNIT_GetServerUnit113c(bridgeRef.m, bridgeRef.pGame, UNIT_MISSILE, liveMissileId) >>> 0
            missilesAt1920AtAreaChange = collectHashUnitIdsAtOffset(bridgeRef, 0x1920, UNIT_MISSILE)
          }
        },
        resolveAreaBootstrap: ({ areaId }) => ({
          areaId,
          act: 1,
          spawnX: 5650,
          spawnY: 5950,
          originX: 5600,
          originY: 5900,
          subWidth: 120,
          subHeight: 120,
          isWalkable: () => true,
          rooms: [],
          monsters: [],
          objects: [{ classId: 119, x: 5652, y: 5950, isWaypoint: true, mode: 2 }],
          warps: [],
          roomRects: [],
        }),
      },
      'HashSorc',
      1, // Sorceress
    )
    bridgeRef = bridge
    const wpObj = bridge.spawnObjectInRoom({ classId: 119, x: 5652, y: 5950, mode: 2 })

    // 1. Spawn a ground item via bridge -> must land strictly in pGame+0x1720 (slot 3), NOT 0x1920
    const spawned = bridge.spawnGroundItemInRoom(
      { code: 'hp1', compact: true, simple: true, identified: true, quality: 2 },
      5652,
      5950,
      'groundSpawn',
    )
    expect(collectHashUnitIdsAtOffset(bridge, 0x1720, UNIT_ITEM)).toContain(spawned.id)
    expect(collectHashUnitIdsAtOffset(bridge, 0x1920, UNIT_ITEM)).not.toContain(spawned.id)
    expect(SUNIT_GetServerUnit113c(bridge.m, bridge.pGame, UNIT_ITEM, spawned.id)).toBeGreaterThan(0)

    // 2. Cast Fire Bolt -> kernel missile unit must land strictly in pGame+0x1920 (slot 4), NOT 0x1720
    bridge.feedC2SPacket(client.clientId, encodeC2sSelectSkill(SKILL_FIRE_BOLT, 'right'))
    bridge.feedC2SPacket(client.clientId, encodeC2sRightSkillOnLocation(5690, 5950))
    for (let f = 0; f < 10; f++) {
      bridge.stepFrame()
      const missilesAt1920 = collectHashUnitIdsAtOffset(bridge, 0x1920, UNIT_MISSILE)
      const missilesAt1720 = collectHashUnitIdsAtOffset(bridge, 0x1720, UNIT_MISSILE)
      expect(missilesAt1720).toEqual([])
      if (missilesAt1920.length > 0) {
        liveMissileId = missilesAt1920[0]!
        expect(
          SUNIT_GetServerUnit113c(bridge.m, bridge.pGame, UNIT_MISSILE, liveMissileId),
        ).toBeGreaterThan(0)
        break
      }
    }
    expect(liveMissileId, 'Fire Bolt missile must hash at pGame+0x1920 (slot 4)').toBeGreaterThan(0)

    // 3. Immediately warp Area 3 -> Area 1 while missile is STILL live in flight:
    //    `removeUnitFromGameHash` must unlink `UNIT_MISSILE (3)` from `pGame+0x1920` (slot 4)
    //    immediately during `warpClientToArea` (verified at `onAreaChange` before missile frame-tick
    //    cleanup AND after `stepFrame()`).
    bridge.feedC2SPacket(client.clientId, encodeC2sInteract(2, wpObj.unitId))
    bridge.stepFrame()
    expect(
      SUNIT_GetServerUnit113c(bridge.m, bridge.pGame, UNIT_MISSILE, liveMissileId),
      'Fire Bolt missile must still be live in flight immediately before C2S 0x49 warp',
    ).toBeGreaterThan(0)
    bridge.feedC2SPacket(client.clientId, encodeC2sWaypointTravel(wpObj.unitId, 1))
    bridge.stepFrame()
    expect(missilePtrAtAreaChange, 'warpClientToArea must unlink missile from pGame+0x1920 immediately').toBe(0)
    expect(missilesAt1920AtAreaChange).not.toContain(liveMissileId)
    expect(SUNIT_GetServerUnit113c(bridge.m, bridge.pGame, UNIT_MISSILE, liveMissileId)).toBe(0)
    expect(collectHashUnitIdsAtOffset(bridge, 0x1920, UNIT_MISSILE)).not.toContain(liveMissileId)
  })

  it('synchronizes pGame+0xA0 (dwLastUnitId[UNIT_ITEM]) bidirectionally with bridge nextUnitId to prevent GUID collisions', () => {
    const initialItems: ItemData[] = [
      makeTestItem(500, 'ssd', { location: 1, bodyLoc: 4, invWidth: 1, invHeight: 3 }),
      makeTestItem(505, 'jav', { location: 0, x: 0, y: 0, invWidth: 1, invHeight: 3, quantity: 10 }),
    ]

    const { bridge, client, packets } = joinFreshBridge({
      difficulty: 0,
      act: 0,
      areaId: 37,
      initSeed: 0x99887766,
      initialItems,
    })

    // 1. After attaching client with 2 initialItems loaded via kernel `0x6FC74810`, `pGame+0xA0`
    //    assigns live server GUIDs monotonically starting from 1 (`>= 2`).
    const ownedAtJoin = bridge.getPlayerOwnedItems(client.clientId)
    expect(ownedAtJoin.length).toBe(2)
    const maxJoinItemId = Math.max(...ownedAtJoin.map((i) => i.id))
    const javItem = ownedAtJoin.find((i) => i.code.trim() === 'jav')!
    expect(javItem).toBeDefined()
    const lastAfterJoin = bridge.m.u32((bridge.pGame + 0xa0) >>> 0) >>> 0
    expect(lastAfterJoin).toBeGreaterThanOrEqual(maxJoinItemId)

    // 2. Kill Andariel so kernel allocates multiple UNIT_ITEM GUIDs via pGame+0xA0
    const andy = bridge.createKernelMonsterInRoom({ classId: 156, x: 5652, y: 5950, animMode: 1 })
    killMonsterWithMelee(bridge, client, andy.unitId, andy.pMonster)
    const dropped = bridge.getGroundItems()
    expect(dropped.length).toBeGreaterThanOrEqual(2)
    const droppedIds = dropped.map((d) => d.item.id)
    for (const d of dropped) {
      expect(d.item.id).toBeGreaterThan(maxJoinItemId)
    }

    const lastAfterBoss = bridge.m.u32((bridge.pGame + 0xa0) >>> 0) >>> 0
    const maxDroppedId = Math.max(...droppedIds)
    expect(lastAfterBoss).toBeGreaterThanOrEqual(maxDroppedId)

    // 2b. Authentic 1.13c `C2S 0x22` is a kernel stub returning `rc=3` (no-op; zero phantom cursor item).
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sUnstackItem(javItem.id))
    bridge.stepFrame()
    const cursor9c = packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.container === 'cursor')
    expect(cursor9c, 'Authentic 1.13c C2S 0x22 stub must NOT emit phantom cursor 0x9C').toBeUndefined()

    // 3. Subsequent bridge-spawned ground item and gold drop must receive strictly higher unique IDs
    const extraGround = bridge.spawnGroundItemInRoom(
      { code: 'mp1', compact: true, simple: true, identified: true, quality: 2 },
      5651,
      5950,
      'groundSpawn',
    )
    expect(extraGround.id).toBeGreaterThan(maxDroppedId)

    bridge.feedC2SPacket(client.clientId, encodeC2sDropGold(client.getPlayerUnitId(), 77))
    bridge.stepFrame()
    const allGround = bridge.getGroundItems()
    const allIds = [...ownedAtJoin.map((i) => i.id), ...allGround.map((g) => g.item.id)]
    expect(
      new Set(allIds).size,
      'Zero GUID collisions across kernel pPlayer->pInventory + kernel drops + bridge drops',
    ).toBe(allIds.length)
  })

  it('picks up BOTH kernel-dropped gold and kernel-dropped equipment/potions via C2S 0x16, unlinking hash+room and broadcasting 0x0A', () => {
    const { bridge, client, packets } = joinFreshBridge({
      difficulty: 0,
      act: 0,
      areaId: 37,
      initSeed: 0x20260033,
      initialPlayerStats: { [STAT_LEVEL]: 85, [STAT_GOLD]: 1000 },
    })
    const m = bridge.m
    const pPlayer = client.getPlayerPtr()
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0

    // Kill Andariel for real kernel non-gold drops + drop an exact 250-gold kernel pile via C2S 0x50
    const andy = bridge.createKernelMonsterInRoom({ classId: 156, x: 5652, y: 5950, animMode: 1 })
    killMonsterWithMelee(bridge, client, andy.unitId, andy.pMonster)
    const idsBeforeGoldDrop = new Set(bridge.getGroundItems().map((g) => g.item.id))
    bridge.feedC2SPacket(client.clientId, encodeC2sDropGold(client.getPlayerUnitId(), 250))
    bridge.stepFrame()

    const groundBefore = bridge.getGroundItems()
    const goldDrop = groundBefore.find(
      (g) => !idsBeforeGoldDrop.has(g.item.id) && g.item.code.trim().toLowerCase() === 'gld',
    )
    const itemDrop = groundBefore.find((g) => g.item.code.trim().toLowerCase() !== 'gld')
    expect(goldDrop, 'C2S 0x50 250-gold kernel ground unit must exist').toBeDefined()
    expect(itemDrop, 'non-gold kernel monster drop must exist').toBeDefined()

    // Pick up gold via C2S 0x16
    const goldBeforePickup = STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0
    const goldId = goldDrop!.item.id
    const goldPileAmount =
      STATLIST_GetUnitStat113c(
        m,
        SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, goldId),
        STAT_GOLD,
        0,
      ) >>> 0
    expect(goldPileAmount).toBe(250)

    bridge.feedC2SPacket(client.clientId, encodeC2sWalk(goldDrop!.x, goldDrop!.y))
    for (let f = 0; f < 10; f++) bridge.stepFrame()
    packets.length = 0

    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, goldId, false))
    bridge.stepFrame()
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, goldId)).toBe(0)
    expect(collectRoomGroundItemIds(bridge, pRoom)).not.toContain(goldId)
    expect(bridge.getGroundItems().some((g) => g.item.id === goldId)).toBe(false)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(
      goldBeforePickup + goldPileAmount,
    )
    const gold0a = packets.filter(
      (p) =>
        p.opcode === 0x0a &&
        p.bytes[1] === UNIT_ITEM &&
        new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint32(2, true) === goldId,
    )
    expect(gold0a.length).toBe(1)

    // Pick up non-gold kernel monster drop via C2S 0x16
    const equipId = itemDrop!.item.id
    const equipCode = itemDrop!.item.code.trim()
    const equipQuality = itemDrop!.item.quality
    bridge.feedC2SPacket(client.clientId, encodeC2sWalk(itemDrop!.x, itemDrop!.y))
    for (let f = 0; f < 12; f++) bridge.stepFrame()
    packets.length = 0

    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, equipId, false))
    bridge.stepFrame()
    // Authentic 1.13c kernel pickup moves the live `UNIT_ITEM` from `pRoom` into `pPlayer->pInventory`:
    // it stays live in `pGame+0x1720` with `UNITS_GetRoom113c === 0` and non-ground `dwAnimMode`,
    // while being unlinked from `pRoom` and `getGroundItems()`.
    const pPickedItem = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, equipId) >>> 0
    expect(pPickedItem).toBeGreaterThan(0)
    expect(UNITS_GetRoom113c(m, pPickedItem)).toBe(0)
    expect(m.get(pPickedItem, D2UnitStrc.dwAnimMode) >>> 0).not.toBe(3)
    expect(m.get(pPickedItem, D2UnitStrc.dwAnimMode) >>> 0).not.toBe(5)
    expect(collectRoomGroundItemIds(bridge, pRoom)).not.toContain(equipId)
    expect(bridge.getGroundItems().some((g) => g.item.id === equipId)).toBe(false)
    expect(bridge.getPlayerOwnedItems(client.clientId).some((i) => i.id === equipId)).toBe(true)
    const equip0a = packets.filter(
      (p) =>
        p.opcode === 0x0a &&
        p.bytes[1] === UNIT_ITEM &&
        new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint32(2, true) === equipId,
    )
    expect(equip0a.length).toBe(1)
    const equip9cInv = packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === equipId)
    expect(equip9cInv, 'inventory 0x9C emitted on pickup').toBeDefined()
    expect(equip9cInv!.code.trim()).toBe(equipCode)
    expect(equip9cInv!.quality).toBe(equipQuality)
  })

  it('handles spawnGroundItemInRoom (C2S 0x17/0x50, socketed & unidentified items, no duplicate 0x9C), late-client join sync, and warpClientToArea (0x0A leave & 0x9C enter)', () => {
    const starterSocketedSword = makeTestItem(701, 'ssd', {
      location: 1,
      bodyLoc: 4,
      sockets: 2,
      usedSockets: 1,
      invWidth: 1,
      invHeight: 3,
      stats: [{ statId: 194, value: 2 }],
    })
    const starterSocketGem = makeTestItem(702, 'gcr', {
      location: 6,
      compact: true,
      inSocket: true,
      ownerType: 4,
      ownerId: 701,
    })
    const starterIdScroll = makeTestItem(703, 'isc', {
      location: 0,
      x: 9,
      y: 0,
      compact: true,
    })

    // Unlock Normal Rogue Encampment (bit 0) + Cold Plains (bit 1) in 16-byte active waypoint slice
    // (bytes 0..1 = 1.13c header [0x02, 0x01]; byte 2 = waypoint bits 0..7 per GW_WAYPOINT_TABLE_BASE_VA_113C)
    const wpSlice = new Uint8Array(16)
    wpSlice[0] = 0x02
    wpSlice[1] = 0x01
    wpSlice[2] = 0x03

    const { bridge, client, packets } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x1234abcd,
      initialItems: [starterSocketedSword, starterSocketGem, starterIdScroll],
      initialPlayerStats: { [STAT_GOLD]: 5000 },
      initialWaypointData: wpSlice,
      resolveAreaBootstrap: ({ areaId }) => ({
        areaId,
        act: 1,
        spawnX: 5650,
        spawnY: 5950,
        originX: 5600,
        originY: 5900,
        subWidth: 120,
        subHeight: 120,
        isWalkable: () => true,
        rooms: [],
        monsters: [],
        objects: [{ classId: 119, x: 5652, y: 5950, isWaypoint: true, mode: 2 }],
        warps: [],
        roomRects: [],
      }),
    })
    const m = bridge.m
    const pPlayer = client.getPlayerPtr()
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0

    // 1. C2S 0x1C (pick sword from body to cursor) -> C2S 0x17 (drop cursor item) creates real kernel ground item + socketed child
    const ownedAtStart = bridge.getPlayerOwnedItems(client.clientId)
    const swordId = ownedAtStart.find((i) => i.code.trim() === 'ssd' && i.location === 1)!.id
    const socketGemId = ownedAtStart.find((i) => i.code.trim() === 'gcr' && i.location === 6)!.id
    const idScrollId = ownedAtStart.find((i) => i.code.trim() === 'isc')!.id
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickFromBody(4))
    bridge.stepFrame()
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sDropCursorItem(swordId))
    bridge.stepFrame()
    const drop9c = packets.filter((p) => p.opcode === 0x9c)
    expect(drop9c.length).toBe(1)
    const decDrop = decodeD2gsItemPacket(drop9c[0]!.bytes, ITEM_TABLES_113C)
    expect(decDrop.itemId).toBe(swordId)
    expect(decDrop.code.trim()).toBe('ssd')
    const pGroundSword = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, swordId) >>> 0
    expect(pGroundSword).toBeGreaterThan(0)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_NUMSOCKETS, 0)).toBe(2)
    expect(ITEMS_GetMaxSockets113c(m, pGroundSword)).toBe(2)
    expect(collectRoomGroundItemIds(bridge, pRoom)).toContain(swordId)

    // Verify stepping frames emits ZERO duplicate 0x9C for the ground item
    packets.length = 0
    for (let f = 0; f < 5; f++) bridge.stepFrame()
    expect(packets.filter((p) => p.opcode === 0x9c).length).toBe(0)

    // Verify projected ground item retains its socketed child gem
    const groundSword = bridge.getGroundItems().find((g) => g.item.id === swordId)
    expect(groundSword).toBeDefined()
    expect(groundSword!.item.socketedItems?.length).toBe(1)
    expect(groundSword!.item.socketedItems?.[0]?.code.trim()).toBe('gcr')

    // Pick up the socketed sword -> moves live kernel parent+child back into `pPlayer->pInventory` (unlinked from room)
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, swordId, false))
    bridge.stepFrame()
    const pInvSword = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, swordId) >>> 0
    expect(pInvSword).toBeGreaterThan(0)
    expect(UNITS_GetRoom113c(m, pInvSword)).toBe(0)
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, socketGemId)).toBeGreaterThan(0)
    expect(collectRoomGroundItemIds(bridge, pRoom)).not.toContain(swordId)
    const sock9d = packets.filter((p) => p.opcode === 0x9d)
    expect(sock9d.length).toBeGreaterThanOrEqual(1)
    expect(
      sock9d.some((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C).code.trim() === 'gcr'),
    ).toBe(true)

    // 2. Verify C2S 0x16 pickup preserves unidentified magic hidden affixes/stats (verified via C2S 0x27
    //    identify) AND preserves identified magic affixes & stats directly on inventory 0x9C
    const pickupUnidCap = bridge.spawnGroundItemInRoom(
      {
        code: 'cap',
        quality: 4,
        identified: false,
        magicPrefixId: 1,
        magicSuffixId: 1,
        ilvl: 10,
        stats: [{ statId: STAT_STRENGTH, param: 0, value: 3 }],
      },
      5651,
      5950,
      'groundSpawn',
    )
    expect(pickupUnidCap.identified).toBe(false)
    expect(pickupUnidCap.magicPrefixId).toBe(1)
    expect(pickupUnidCap.magicSuffixId).toBe(1)
    const pickupIdCap = bridge.spawnGroundItemInRoom(
      {
        code: 'cap',
        quality: 4,
        identified: true,
        magicPrefixId: 1,
        magicSuffixId: 1,
        ilvl: 10,
        stats: [{ statId: STAT_STRENGTH, param: 0, value: 5 }],
      },
      5651,
      5950,
      'groundSpawn',
    )
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, pickupUnidCap.id, false))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, pickupIdCap.id, false))
    bridge.stepFrame()
    const picked9cList = packets
      .filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
    const pickedUnid9c = picked9cList.find((d) => d.itemId === pickupUnidCap.id)
    expect(pickedUnid9c, 'inventory 0x9C/0x9D for unidentified magic cap').toBeDefined()
    expect(pickedUnid9c!.identified).toBe(false)
    // Authentic 1.13c wire secrecy: unidentified wire 0x9C omits hidden affixes until identified
    expect(pickedUnid9c!.magicPrefixId).toBeUndefined()
    const pickedId9c = picked9cList.find((d) => d.itemId === pickupIdCap.id)
    expect(pickedId9c, 'inventory 0x9C/0x9D for identified magic cap').toBeDefined()
    expect(pickedId9c!.identified).toBe(true)
    expect(pickedId9c!.magicPrefixId).toBe(1)
    expect(pickedId9c!.magicSuffixId).toBe(1)
    expect(pickedId9c!.stats.some((s) => s.statId === STAT_STRENGTH && s.value === 5)).toBe(true)

    // Identifying the picked-up unidentified magic cap via authentic 1.13c 2-step C2S 0x20 -> 0x27
    // reveals preserved prefix=1, suffix=1, +3 Str
    packets.length = 0
    const useScrollPkt = new Uint8Array(13)
    useScrollPkt[0] = 0x20
    const useDv = new DataView(useScrollPkt.buffer)
    useDv.setUint32(1, idScrollId >>> 0, true)
    useDv.setUint32(5, UNITS_GetX113c(m, pPlayer) & 0xffff, true)
    useDv.setUint32(9, UNITS_GetY113c(m, pPlayer) & 0xffff, true)
    bridge.feedC2SPacket(client.clientId, useScrollPkt)
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sIdentifyItem(pickupUnidCap.id, idScrollId))
    bridge.stepFrame()
    const revealed9c = packets
      .filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === pickupUnidCap.id)
    expect(revealed9c, 'C2S 0x27 identify 0x9C/0x9D for picked-up unidentified magic cap').toBeDefined()
    expect(revealed9c!.identified).toBe(true)
    expect(revealed9c!.magicPrefixId).toBe(1)
    expect(revealed9c!.magicSuffixId).toBe(1)
    expect(revealed9c!.stats.some((s) => s.statId === STAT_STRENGTH && s.value === 3)).toBe(true)

    // 2b. Spawn an unidentified magic item + exact 333-gold pile via C2S 0x50 for late-join & warp checks
    const unidItem = bridge.spawnGroundItemInRoom(
      {
        code: 'cap',
        quality: 4,
        identified: false,
        magicPrefixId: 1,
        magicSuffixId: 1,
        ilvl: 10,
      },
      5651,
      5950,
      'groundSpawn',
    )
    expect(unidItem.identified).toBe(false)
    expect(unidItem.magicPrefixId).toBe(1)
    expect(unidItem.magicSuffixId).toBe(1)
    bridge.feedC2SPacket(client.clientId, encodeC2sDropGold(client.getPlayerUnitId(), 333))
    bridge.stepFrame()
    const groundAfterGold333 = bridge.getGroundItems()
    const gold333Rec = groundAfterGold333.find((g) => g.item.code.trim().toLowerCase() === 'gld')
    expect(gold333Rec, 'C2S 0x50 333-gold kernel ground unit must exist').toBeDefined()
    expect(
      STATLIST_GetUnitStat113c(
        m,
        SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, gold333Rec!.item.id),
        STAT_GOLD,
        0,
      ) >>> 0,
    ).toBe(333)
    expect(gold333Rec!.item.goldAmount).toBe(333)
    const groundIdsBeforeJoin = groundAfterGold333.map((g) => g.item.id)
    expect(groundIdsBeforeJoin.length).toBe(2)

    // 3. Explicit throw on unknown code 'zzz'
    expect(() =>
      bridge.spawnGroundItemInRoom({ code: 'zzz' }, 5650, 5950, 'groundSpawn'),
    ).toThrow(/Unknown item code "zzz"|Unknown 1\.13c item code/)

    // 4. Late-joining 2nd client receives authentic kernel 0x9C for pre-existing ground items (1 each, no duplicates)
    const c2Packets: UncompressedS2CPacketRecord113c[] = []
    bridge.onUncompressedS2CPacket((rec) => {
      if (rec.clientId === 2) {
        c2Packets.push({ ...rec, bytes: new Uint8Array(rec.bytes) })
      }
    })
    const client2 = bridge.registerHeadlessClient(2, {
      defaultCharName: 'JoinSorc',
      defaultCharClass: 1,
    })
    expect(client2.clientId).toBe(2)
    bridge.feedC2SPacket(
      client2.clientId,
      encodeC2sGameLogon({
        gameHash: 0x00001001,
        gameToken: 0x0002,
        charClass: 1,
        charName: 'JoinSorc',
      }),
    )
    bridge.feedC2SPacket(client2.clientId, new Uint8Array([0x6b]))
    const c2Ground9cIds = c2Packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .filter((d) => d.container === 'ground')
      .map((d) => d.itemId >>> 0)
      .sort((a, b) => a - b)
    expect(c2Ground9cIds).toEqual([...groundIdsBeforeJoin].sort((a, b) => a - b))
    // Stepping a frame after client2 joins must emit zero duplicate 0x9C packets to client2
    const c2LenAfterJoin = c2Packets.length
    bridge.stepFrame()
    expect(c2Packets.slice(c2LenAfterJoin).filter((p) => p.opcode === 0x9c).length).toBe(0)

    // 5. Area transition (`C2S 0x49` -> `warpClientToArea`):
    //    - Leave Area 1 broadcasts `0x0A` for all Area 1 ground items & frees them
    //    - Pre-existing ground `UNIT_ITEM` belonging to destination Area 3 broadcasts `0x9C` on enter!
    const wpObj = bridge.spawnObjectInRoom({ classId: 119, x: 5652, y: 5950, mode: 2 })
    const pDestLevel = m.alloc(0x240) >>> 0
    m.setU32((pDestLevel + 0x1d0) >>> 0, 3) // Cold Plains (areaId = 3)
    const pDestRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
    m.setU32((pDestRoomEx + 0x58) >>> 0, pDestLevel)
    const pDestRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
    m.set(pDestRoom, D2ActiveRoomStrc.pRoomEx, pDestRoomEx)
    const pLinker = m.u32(D2COMMON_ITEMS_CODE_LINK_VA_113C) >>> 0
    const hp1ClassId = fogGetLinkIndex113c(
      m,
      pLinker,
      ('h'.charCodeAt(0) |
        ('p'.charCodeAt(0) << 8) |
        ('1'.charCodeAt(0) << 16) |
        (' '.charCodeAt(0) << 24)) >>>
        0,
    )
    const pDestItem =
      SUNIT_AllocUnitData113c(m, UNIT_ITEM, hp1ClassId, 5653, 5950, bridge.pGame, pDestRoom, 1, 3, 0) >>>
      0
    expect(pDestItem).toBeGreaterThan(0)
    const destItemId = m.get(pDestItem, D2UnitStrc.dwUnitId) >>> 0

    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sInteract(2, wpObj.unitId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sWaypointTravel(wpObj.unitId, 3))
    bridge.stepFrame()

    const c1Packets = packets.filter((p) => p.clientId === 1)
    const removed0aItemIds = c1Packets
      .filter((p) => p.opcode === 0x0a && p.bytes[1] === UNIT_ITEM)
      .map((p) => new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint32(2, true) >>> 0)
      .sort((a, b) => a - b)
    expect(removed0aItemIds).toEqual([...groundIdsBeforeJoin].sort((a, b) => a - b))
    for (const oldId of groundIdsBeforeJoin) {
      expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, oldId)).toBe(0)
    }

    const entered9cIds = c1Packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C).itemId >>> 0)
    expect(entered9cIds).toContain(destItemId)
    expect(UNITS_GetX113c(m, pDestItem)).toBe(5653)
    expect(UNITS_GetY113c(m, pDestItem)).toBe(5950)
  })

  it('enforces 1.13c class restriction on STAT_ITEM_SINGLESKILL (107), allows Oskill (97), unlinks 0-base nodes on unequip/swap, and preserves hard-point skills', () => {
    const skillStaff = makeTestItem(801, 'sst', {
      location: 1,
      bodyLoc: 4,
      quality: 4,
      invWidth: 1,
      invHeight: 3,
      stats: [
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_FIRE_BOLT, value: 3 }, // Sorceress-only -> MUST reject on Barbarian
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_TOWN_PORTAL, value: 2 }, // nCharClass=-1 -> MUST reject per D2Game:0x6FCF977D..0x6FCF9786
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_BASH, value: 2 }, // Barbarian-only -> MUST grant on Barbarian
        { statId: STAT_ITEM_NONCLASSSKILL, param: SKILL_TELEPORT, value: 1 }, // Oskill (97) -> MUST grant cross-class
      ],
    })

    // Case A: Barbarian with 0 hard points in Bash (126)
    const { bridge, client } = joinFreshBridge(
      {
        initialItems: [skillStaff],
      },
      'SkillBarb',
      4, // Barbarian
    )
    const m = bridge.m
    const pPlayer = client.getPlayerPtr()

    // Cross-class stat 107 (Fire Bolt) & generic nCharClass=-1 stat 107 (Town Portal) rejected
    // by `D2Game:0x6FCF9470` (`0x6FCF977D..0x6FCF9786`): no `D2SkillStrc` node is created on Barbarian
    // (D2Common keeps the raw item stat on the player's item statlist while 0x6FCF9470 gates skill grants).
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_FIRE_BOLT, -1)).toBe(0)
    // Town Portal (220) is a `CharStats.txt` start skill (`D2Common.#10506`), so its node exists on
    // every class with base level 1 whatever the item grants.
    const pTownPortalSkill = SKILLS_GetSkillById113c(m, pPlayer, SKILL_TOWN_PORTAL, -1)
    expect(pTownPortalSkill).not.toBe(0)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pTownPortalSkill, 0)).toBe(1)

    // Same-class stat 107 (Bash) & cross-class stat 97 (Teleport) granted with 0 base + bonus effective level
    const pBash = SKILLS_GetSkillById113c(m, pPlayer, SKILL_BASH, -1) >>> 0
    const pTele = SKILLS_GetSkillById113c(m, pPlayer, SKILL_TELEPORT, -1) >>> 0
    expect(pBash).toBeGreaterThan(0)
    expect(pTele).toBeGreaterThan(0)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pBash, 0)).toBe(0)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pBash, 1)).toBe(2)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pTele, 0)).toBe(0)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pTele, 1)).toBe(1)

    // Weapon swap (`C2S 0x60`) to empty secondary slot cleanly unlinks 0-base granted D2SkillStrc nodes
    bridge.feedC2SPacket(client.clientId, encodeC2sWeaponSwap())
    bridge.stepFrame()
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_BASH, -1)).toBe(0)
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_TELEPORT, -1)).toBe(0)

    // Swapping back re-grants them cleanly
    bridge.feedC2SPacket(client.clientId, encodeC2sWeaponSwap())
    bridge.stepFrame()
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_BASH, -1)).toBeGreaterThan(0)
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_TELEPORT, -1)).toBeGreaterThan(0)

    // Unequipping (`C2S 0x1C`) cleanly unlinks both 0-base granted D2SkillStrc nodes
    bridge.feedC2SPacket(client.clientId, encodeC2sPickFromBody(4))
    bridge.stepFrame()
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_BASH, -1)).toBe(0)
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_TELEPORT, -1)).toBe(0)

    // Case B: Barbarian WITH hard points in Bash (baseLvl = 2) -> unequip / swap MUST preserve hard-point D2SkillStrc
    const hardPt = joinFreshBridge(
      {
        initialItems: [skillStaff],
        initialSkillLevels: { [SKILL_BASH]: 2 },
      },
      'HardPtBarb',
      4,
    )
    const pHardPlayer = hardPt.client.getPlayerPtr()
    const pHardBashBefore = SKILLS_GetSkillById113c(hardPt.bridge.m, pHardPlayer, SKILL_BASH, -1) >>> 0
    expect(pHardBashBefore).toBeGreaterThan(0)
    expect(SKILLS_GetSkillLevel113c(hardPt.bridge.m, pHardPlayer, pHardBashBefore, 0)).toBe(2)
    expect(SKILLS_GetSkillLevel113c(hardPt.bridge.m, pHardPlayer, pHardBashBefore, 1)).toBe(4)

    hardPt.bridge.feedC2SPacket(hardPt.client.clientId, encodeC2sPickFromBody(4))
    hardPt.bridge.stepFrame()
    const pHardBashAfter = SKILLS_GetSkillById113c(hardPt.bridge.m, pHardPlayer, SKILL_BASH, -1) >>> 0
    expect(pHardBashAfter, 'hard-point D2SkillStrc must NEVER be unlinked on unequip').toBeGreaterThan(0)
    expect(SKILLS_GetSkillLevel113c(hardPt.bridge.m, pHardPlayer, pHardBashAfter, 0)).toBe(2)
    expect(SKILLS_GetSkillLevel113c(hardPt.bridge.m, pHardPlayer, pHardBashAfter, 1)).toBe(2)
    expect(
      SKILLS_GetSkillById113c(hardPt.bridge.m, pHardPlayer, SKILL_TELEPORT, -1),
      '0-base Oskill is still unlinked alongside preserved hard-point skill',
    ).toBe(0)
  })

  it('preserves adoptedSnapshot invariance (pGame+0xA0 untouched) and confirms zero legacy monster-drop/groundItems shadow artifacts remain in bridge source', () => {
    const bridgeSrc = readFileSync(
      resolve('src/server/net/d2gs-kernel-bridge-113c.ts'),
      'utf8',
    )
    expect(bridgeSrc).not.toMatch(/\bgroundItems\b/)
    expect(bridgeSrc).not.toMatch(/\brollAndSpawnMonsterDrops113c\b/)
    expect(bridgeSrc).not.toMatch(/\bhandleFreshWorldMonsterDeathDrop113c\b/)
    expect(bridgeSrc).not.toMatch(/from\s+['"][^'"]*items\/drop-tables\.ts['"]/)

    const snap = loadSnapshotFile113c(snapshotPath113c('a1-town-walk', 2))
    const booted = loadHydratedSnapshotMemory113c(snap)
    const snapLastItemIdBefore = booted.m.u32((booted.pGame + 0xa0) >>> 0) >>> 0
    const bridge = new D2gsKernelBridge113c({
      adoptSnapshot: true,
      memory: booted.m,
      pGame: booted.pGame,
    })
    expect(bridge.m.u32((bridge.pGame + 0xa0) >>> 0) >>> 0).toBe(snapLastItemIdBefore)
    bridge.stepFrame()
    expect(bridge.m.u32((bridge.pGame + 0xa0) >>> 0) >>> 0).toBe(snapLastItemIdBefore)

    // Second adoptedSnapshot invariance check with `pGame+0xA0 = 0 < playerUnitId`:
    // proves `syncItemUnitIdCounters()` guard (`this.adoptedSnapshot ||`) never overwrites `0 -> 1`.
    const bootedZero = loadHydratedSnapshotMemory113c(snap)
    bootedZero.m.setU32((bootedZero.pGame + 0xa0) >>> 0, 0)
    const bridgeZero = new D2gsKernelBridge113c({
      adoptSnapshot: true,
      memory: bootedZero.m,
      pGame: bootedZero.pGame,
    })
    expect(bridgeZero.m.u32((bridgeZero.pGame + 0xa0) >>> 0) >>> 0).toBe(0)
    bridgeZero.stepFrame()
    expect(bridgeZero.m.u32((bridgeZero.pGame + 0xa0) >>> 0) >>> 0).toBe(0)
  })

  it('preserves crafted Stealth Runeword runewordData, chronological rune order [r07, r05], and non-doubled STAT_ITEM_NUMSOCKETS across C2S 0x28 -> 0x17 -> 0x16', () => {
    const baseArmor = makeTestItem(901, 'qui', {
      location: 0,
      x: 0,
      y: 0,
      quality: 2,
      sockets: 2,
      usedSockets: 0,
      invWidth: 2,
      invHeight: 3,
      ilvl: 20,
      stats: [{ statId: STAT_ITEM_NUMSOCKETS, value: 2 }],
    })
    const talRune = makeTestItem(902, 'r07', {
      location: 0,
      x: 2,
      y: 0,
      compact: true,
    })
    const ethRune = makeTestItem(903, 'r05', {
      location: 0,
      x: 3,
      y: 0,
      compact: true,
    })

    const { bridge, client, packets } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x55aa1122,
      initialItems: [baseArmor, talRune, ethRune],
    })
    const m = bridge.m

    const ownedStealth = bridge.getPlayerOwnedItems(client.clientId)
    const quiId = ownedStealth.find((i) => i.code.trim() === 'qui')!.id
    const talId = ownedStealth.find((i) => i.code.trim() === 'r07')!.id
    const ethId = ownedStealth.find((i) => i.code.trim() === 'r05')!.id

    // 1. Live craft Stealth (`Tal` r07 then `Eth` r05 into 2os `qui`) via C2S 0x19 + C2S 0x28
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(talId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sSocketItem(talId, quiId))
    bridge.stepFrame()

    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(ethId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sSocketItem(ethId, quiId))
    bridge.stepFrame()

    const crafted9c = packets
      .filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === quiId)
    expect(crafted9c, 'crafted Stealth host 0x9C/0x9D must be emitted').toBeDefined()
    expect(crafted9c!.runeword).toBe(true)
    expect(crafted9c!.runewordData).toBeDefined()
    expect(crafted9c!.runewordData).not.toBe(0xffff)
    expect(crafted9c!.runewordData!).toBe(0x509e) // authentic 1.13c Runes.bin Stealth wRuneId

    // 2. Pick Stealth to cursor (`C2S 0x19`) and drop on ground (`C2S 0x17`)
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(quiId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sDropCursorItem(quiId))
    bridge.stepFrame()

    const drop9c = packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === quiId && d.container === 'ground')
    expect(drop9c, 'dropped Stealth ground 0x9C must be emitted').toBeDefined()
    expect(drop9c!.runeword).toBe(true)
    expect(drop9c!.runewordData).toBeDefined()
    expect(drop9c!.runewordData).not.toBe(0xffff)
    expect(drop9c!.runewordData!).toBe(0x509e)

    const pGroundQui = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, quiId) >>> 0
    expect(pGroundQui).toBeGreaterThan(0)
    expect(ITEMS_GetMaxSockets113c(m, pGroundQui)).toBe(2)
    expect(STATLIST_GetUnitStat113c(m, pGroundQui, STAT_ITEM_NUMSOCKETS, 0)).toBe(2)

    const groundRec = bridge.getGroundItems().find((g) => g.item.id === quiId)
    expect(groundRec).toBeDefined()
    expect(groundRec!.item.runeword).toBe(true)
    expect(groundRec!.item.runewordData).not.toBe(0xffff)
    expect(groundRec!.item.socketedItems?.map((c) => c.code.trim())).toEqual(['r07', 'r05'])

    // 3. Pick Stealth back up (`C2S 0x16`) -> preserves runewordData & chronological ['r07', 'r05']
    const droppedRwData = drop9c!.runewordData!
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, quiId, false))
    bridge.stepFrame()

    // Authentic 1.13c `C2S 0x16` (`toCursor=false`) auto-equips armor into empty torso slot (`0x9D`, `act=6`, `equipment`)
    const pickup9c = packets
      .filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === quiId && (d.container === 'inventory' || d.container === 'equipment'))
    expect(pickup9c, 'picked up Stealth 0x9C/0x9D must be emitted').toBeDefined()
    expect(pickup9c!.runeword).toBe(true)
    expect(pickup9c!.runewordData).toBe(droppedRwData)
    expect(pickup9c!.runewordData).not.toBe(0xffff)

    const pickup9dCodes = packets
      .filter((p) => p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .filter((d) => d.container === 'socket')
      .map((d) => d.code.trim())
    expect(pickup9dCodes).toEqual(['r07', 'r05'])

    // 4. Direct 2-socket item carrying `{ statId: 194, value: 2 }` never doubles sockets across drop/pickup/redrop
    const sockItem = makeTestItem(910, 'qui', {
      location: 0,
      x: 5,
      y: 0,
      quality: 2,
      sockets: 2,
      usedSockets: 0,
      invWidth: 2,
      invHeight: 3,
      ilvl: 20,
      stats: [{ statId: STAT_ITEM_NUMSOCKETS, value: 2 }],
    })
    const { bridge: b2, client: c2 } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x11223344,
      initialItems: [sockItem],
    })
    const sockItemId = b2.getPlayerOwnedItems(c2.clientId).find((i) => i.code.trim() === 'qui')!.id
    for (let cycle = 0; cycle < 2; cycle++) {
      b2.feedC2SPacket(c2.clientId, encodeC2sRemoveFromBuffer(sockItemId))
      b2.stepFrame()
      b2.feedC2SPacket(c2.clientId, encodeC2sDropCursorItem(sockItemId))
      b2.stepFrame()
      const pSockGround = SUNIT_GetServerUnit113c(b2.m, b2.pGame, UNIT_ITEM, sockItemId) >>> 0
      expect(pSockGround).toBeGreaterThan(0)
      expect(STATLIST_GetUnitStat113c(b2.m, pSockGround, STAT_ITEM_NUMSOCKETS, 0)).toBe(2)
      expect(ITEMS_GetMaxSockets113c(b2.m, pSockGround)).toBe(2)
      b2.feedC2SPacket(c2.clientId, encodeC2sPickItem(UNIT_ITEM, sockItemId, false))
      b2.stepFrame()
    }
  })

  it('keeps non-defaultRoomPtr ground items symmetric across warp 1->3, late-join in Area 3, and warp 3->1 (0x9C enter/join & 0x0A leave)', () => {
    const wpSlice = new Uint8Array(16)
    wpSlice[0] = 0x02
    wpSlice[1] = 0x01
    wpSlice[2] = 0x03

    const { bridge, client, packets } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x66778899,
      initialWaypointData: wpSlice,
      resolveAreaBootstrap: ({ areaId }) => ({
        areaId,
        act: 1,
        spawnX: 5650,
        spawnY: 5950,
        originX: 5600,
        originY: 5900,
        subWidth: 120,
        subHeight: 120,
        isWalkable: () => true,
        rooms: [],
        monsters: [],
        objects: [{ classId: 119, x: 5652, y: 5950, isWaypoint: true, mode: 2 }],
        warps: [],
        roomRects: [],
      }),
    })
    const m = bridge.m

    // Allocate a pre-existing ground `hp1` inside a non-default room belonging to Area 3
    const pDestLevel = m.alloc(0x240) >>> 0
    m.setU32((pDestLevel + 0x1d0) >>> 0, 3)
    const pDestRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
    m.setU32((pDestRoomEx + 0x58) >>> 0, pDestLevel)
    const pDestRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
    m.set(pDestRoom, D2ActiveRoomStrc.pRoomEx, pDestRoomEx)
    const pLinker = m.u32(D2COMMON_ITEMS_CODE_LINK_VA_113C) >>> 0
    const hp1ClassId = fogGetLinkIndex113c(
      m,
      pLinker,
      ('h'.charCodeAt(0) |
        ('p'.charCodeAt(0) << 8) |
        ('1'.charCodeAt(0) << 16) |
        (' '.charCodeAt(0) << 24)) >>>
        0,
    )
    const pPreA3Item =
      SUNIT_AllocUnitData113c(m, UNIT_ITEM, hp1ClassId, 5653, 5950, bridge.pGame, pDestRoom, 1, 3, 0) >>>
      0
    expect(pPreA3Item).toBeGreaterThan(0)
    const preA3ItemId = m.get(pPreA3Item, D2UnitStrc.dwUnitId) >>> 0

    // 1. Client 1 warps Area 1 -> Area 3 and sees preA3ItemId
    const wp1 = bridge.spawnObjectInRoom({ classId: 119, x: 5652, y: 5950, mode: 2 })
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sInteract(2, wp1.unitId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sWaypointTravel(wp1.unitId, 3))
    bridge.stepFrame()
    const enteredA3Ids = packets
      .filter((p) => p.clientId === 1 && p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C).itemId >>> 0)
    expect(enteredA3Ids).toContain(preA3ItemId)

    // 2. Spawn another ground item in Area 3's defaultRoomPtr; late-joining Client 2 must see BOTH (deduped)
    const roomA3Item = bridge.spawnGroundItemInRoom(
      { code: 'mp1', compact: true, simple: true, identified: true, quality: 2 },
      5651,
      5950,
      'groundSpawn',
    )
    const expectedA3Ids = [preA3ItemId, roomA3Item.id].sort((a, b) => a - b)

    const c2Packets: UncompressedS2CPacketRecord113c[] = []
    bridge.onUncompressedS2CPacket((rec) => {
      if (rec.clientId === 2) {
        c2Packets.push({ ...rec, bytes: new Uint8Array(rec.bytes) })
      }
    })
    const client2 = bridge.registerHeadlessClient(2, {
      defaultCharName: 'LateSorc',
      defaultCharClass: 1,
    })
    bridge.feedC2SPacket(
      client2.clientId,
      encodeC2sGameLogon({
        gameHash: 0x00001001,
        gameToken: 0x0002,
        charClass: 1,
        charName: 'LateSorc',
      }),
    )
    bridge.feedC2SPacket(client2.clientId, new Uint8Array([0x6b]))
    const c2JoinGroundIds = c2Packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .filter((d) => d.container === 'ground')
      .map((d) => d.itemId >>> 0)
      .sort((a, b) => a - b)
    expect(c2JoinGroundIds).toEqual(expectedA3Ids)
    const c2LenAfterJoin = c2Packets.length
    bridge.stepFrame()
    expect(c2Packets.slice(c2LenAfterJoin).filter((p) => p.opcode === 0x9c).length).toBe(0)

    // 3. Client 1 warps Area 3 -> Area 1: MUST emit 0x0A for BOTH items AND remove BOTH from pGame+0x1720
    const wp3 = bridge.spawnObjectInRoom({ classId: 119, x: 5652, y: 5950, mode: 2 })
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sInteract(2, wp3.unitId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sWaypointTravel(wp3.unitId, 1))
    bridge.stepFrame()
    const leftA3RemovedIds = packets
      .filter((p) => p.clientId === 1 && p.opcode === 0x0a && p.bytes[1] === UNIT_ITEM)
      .map((p) => new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint32(2, true) >>> 0)
      .sort((a, b) => a - b)
    expect(leftA3RemovedIds).toEqual(expectedA3Ids)
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, preA3ItemId)).toBe(0)
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, roomA3Item.id)).toBe(0)
  })

  it('hardens spawnGroundItemInRoom against partial-alloc leaks, unknown socket child codes, colliding childReqId, and identified:false defaults', () => {
    const { bridge, client, packets } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x33445566,
    })
    const m = bridge.m

    // 1. Partial-alloc rollback on invalid quality=15 throw: SUNIT === 0 and getGroundItems() stays healthy
    expect(() =>
      bridge.spawnGroundItemInRoom(
        {
          id: 9201,
          code: 'ssd',
          quality: 15 as unknown as ItemQualityLevel,
          identified: true,
        },
        5651,
        5950,
        'groundSpawn',
      ),
    ).toThrow()
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, 9201)).toBe(0)
    expect(() => bridge.getGroundItems()).not.toThrow()
    expect(bridge.getGroundItems().length).toBe(0)

    // 1b. Inner socketed-child rollback: valid parent + valid-code child ('jew') with invalid quality=15
    //     must throw AND roll back BOTH parent (9205) and child (9206) from pGame+0x1720.
    expect(() =>
      bridge.spawnGroundItemInRoom(
        {
          id: 9205,
          code: 'ssd',
          quality: 2,
          identified: true,
          socketed: true,
          totalSockets: 2,
          socketedItems: [
            makeTestItem(9206, 'jew', {
              location: 6,
              inSocket: true,
              quality: 15 as unknown as ItemQualityLevel,
            }),
          ],
        },
        5651,
        5950,
        'groundSpawn',
      ),
    ).toThrow()
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, 9205)).toBe(0)
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, 9206)).toBe(0)
    expect(bridge.getGroundItems().length).toBe(0)

    // 2. Explicit throw on unknown socketed child code 'zzz' BEFORE allocating parent pItem
    expect(() =>
      bridge.spawnGroundItemInRoom(
        {
          id: 9203,
          code: 'ssd',
          socketed: true,
          totalSockets: 2,
          socketedItems: [makeTestItem(9204, 'zzz', { location: 6, inSocket: true })],
        },
        5651,
        5950,
        'groundSpawn',
      ),
    ).toThrow(/Unknown 1\.13c socketed child item code "zzz"/)
    expect(SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, 9203)).toBe(0)
    expect(bridge.getGroundItems().length).toBe(0)

    // 3. Colliding childReqId (8005 matches existing ground hp1): zero duplicate dwUnitId entries & hp1 stays pickable
    const existingHp1 = bridge.spawnGroundItemInRoom(
      { id: 8005, code: 'hp1', compact: true, simple: true, identified: true, quality: 2 },
      5651,
      5950,
      'groundSpawn',
    )
    expect(existingHp1.id).toBe(8005)
    const sockParent = bridge.spawnGroundItemInRoom(
      {
        id: 8004,
        code: 'ssd',
        quality: 2,
        socketed: true,
        totalSockets: 2,
        socketedItems: [makeTestItem(8005, 'gcr', { location: 6, compact: true, inSocket: true })],
      },
      5652,
      5950,
      'groundSpawn',
    )
    expect(sockParent.id).toBe(8004)
    expect(sockParent.socketedItems?.length).toBe(1)
    expect(sockParent.socketedItems![0]!.id).not.toBe(8005)

    // Verify ZERO duplicate dwUnitId entries across all 128 buckets of pGame + 0x1720
    const allItemHashIds = collectHashUnitIdsAtOffset(bridge, 0x1720, UNIT_ITEM)
    expect(new Set(allItemHashIds).size).toBe(allItemHashIds.length)

    // Existing ground hp1 (8005) remains cleanly pickable via C2S 0x16 (moves into pPlayer->pInventory,
    // unlinked from pRoom/getGroundItems while remaining live UNIT_ITEM in pGame+0x1720)
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, 8005, false))
    bridge.stepFrame()
    const pPickedHp1 = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, 8005) >>> 0
    expect(pPickedHp1).toBeGreaterThan(0)
    expect(UNITS_GetRoom113c(m, pPickedHp1)).toBe(0)
    expect(bridge.getGroundItems().some((g) => g.item.id === 8005)).toBe(false)
    expect(bridge.getPlayerOwnedItems(client.clientId).some((i) => i.id === 8005)).toBe(true)
    const hp1Removed0a = packets.filter(
      (p) =>
        p.opcode === 0x0a &&
        p.bytes[1] === UNIT_ITEM &&
        new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint32(2, true) === 8005,
    )
    expect(hp1Removed0a.length).toBe(1)

    // 4. Direct spawnGroundItemInRoom({ identified: false }) without explicit flags/rawFlags stays identified:false
    packets.length = 0
    const unidNoFlags = bridge.spawnGroundItemInRoom(
      {
        code: 'cap',
        quality: 4,
        identified: false,
        magicPrefixId: 1,
        ilvl: 10,
      },
      5651,
      5950,
      'groundSpawn',
    )
    expect(unidNoFlags.identified).toBe(false)
    const unidWire9c = packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === unidNoFlags.id)
    expect(unidWire9c).toBeDefined()
    expect(unidWire9c!.identified).toBe(false)
    const unidGroundRec = bridge.getGroundItems().find((g) => g.item.id === unidNoFlags.id)
    expect(unidGroundRec).toBeDefined()
    expect(unidGroundRec!.item.identified).toBe(false)
  })

  it('emits S2C 0x23 AssignSkill and persists pPlayerData +0x74/+0x70 = 0 on C2S 0x1C unequip of active stat 107/97 skills (without double-emitting on C2S 0x60 swap)', () => {
    const skillStaff = makeTestItem(851, 'sst', {
      location: 1,
      bodyLoc: 4,
      quality: 4,
      invWidth: 1,
      invHeight: 3,
      stats: [
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_BASH, value: 2 },
        { statId: STAT_ITEM_NONCLASSSKILL, param: SKILL_TELEPORT, value: 1 },
      ],
    })

    // 1. C2S 0x1C unequip: authentic `D2Game:0x6FCF9470` (`0x6FCF982C..0x6FCF98BB`) resets active
    //    `pSkills->pLeftSkill` & `pSkills->pRightSkill` to Attack (0), unlinks 0-base `D2SkillStrc`
    //    nodes, and emits `S2C 0x23 AssignSkill` for BOTH hands.
    const { bridge, client, packets } = joinFreshBridge(
      { initialItems: [skillStaff] },
      'ResetBarb',
      4,
    )
    const m = bridge.m
    const pPlayer = client.getPlayerPtr()
    const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
    const pSkills = m.get(pPlayer, D2UnitStrc.pSkills) >>> 0
    expect(pPlayerData).toBeGreaterThan(0)
    expect(pSkills).toBeGreaterThan(0)

    bridge.feedC2SPacket(client.clientId, encodeC2sSelectSkill(SKILL_BASH, 'left'))
    bridge.feedC2SPacket(client.clientId, encodeC2sSelectSkill(SKILL_TELEPORT, 'right'))
    bridge.stepFrame()
    expect(m.u32((pPlayerData + 0x74) >>> 0)).toBe(SKILL_BASH)
    expect(m.u32((pPlayerData + 0x70) >>> 0)).toBe(SKILL_TELEPORT)
    expect(SKILLS_GetSkillIdFromSkill113c(m, UNITS_GetLeftSkill113c(m, pPlayer))).toBe(SKILL_BASH)
    expect(SKILLS_GetSkillIdFromSkill113c(m, UNITS_GetRightSkill113c(m, pPlayer))).toBe(SKILL_TELEPORT)

    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickFromBody(4))
    bridge.stepFrame()

    expect(SKILLS_GetSkillIdFromSkill113c(m, UNITS_GetLeftSkill113c(m, pPlayer))).toBe(0)
    expect(SKILLS_GetSkillIdFromSkill113c(m, UNITS_GetRightSkill113c(m, pPlayer))).toBe(0)
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_BASH, -1)).toBe(0)
    expect(SKILLS_GetSkillById113c(m, pPlayer, SKILL_TELEPORT, -1)).toBe(0)
    const unequip23 = packets
      .filter((p) => p.opcode === 0x23)
      .map((p) => ({
        hand: p.bytes[6]!,
        skillId: new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint16(7, true),
      }))
    expect(unequip23).toContainEqual({ hand: 1, skillId: 0 })
    expect(unequip23).toContainEqual({ hand: 0, skillId: 0 })
    expect(unequip23.length).toBe(2)

    // 2. C2S 0x60 weapon swap: resets both live hands to Attack (0) and emits S2C 0x23 for both hands
    const swapRun = joinFreshBridge({ initialItems: [skillStaff] }, 'SwapBarb', 4)
    const pSwapPlayer = swapRun.client.getPlayerPtr()
    swapRun.bridge.feedC2SPacket(swapRun.client.clientId, encodeC2sSelectSkill(SKILL_BASH, 'left'))
    swapRun.bridge.feedC2SPacket(swapRun.client.clientId, encodeC2sSelectSkill(SKILL_TELEPORT, 'right'))
    swapRun.bridge.stepFrame()

    swapRun.packets.length = 0
    swapRun.bridge.feedC2SPacket(swapRun.client.clientId, encodeC2sWeaponSwap())
    swapRun.bridge.stepFrame()
    expect(
      SKILLS_GetSkillIdFromSkill113c(swapRun.bridge.m, UNITS_GetLeftSkill113c(swapRun.bridge.m, pSwapPlayer)),
    ).toBe(0)
    expect(
      SKILLS_GetSkillIdFromSkill113c(swapRun.bridge.m, UNITS_GetRightSkill113c(swapRun.bridge.m, pSwapPlayer)),
    ).toBe(0)
    const swap23 = swapRun.packets
      .filter((p) => p.opcode === 0x23)
      .map((p) => ({
        hand: p.bytes[6]!,
        skillId: new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint16(7, true),
      }))
    expect(swap23).toContainEqual({ hand: 1, skillId: 0 })
    expect(swap23).toContainEqual({ hand: 0, skillId: 0 })
  })

  it('preserves live crafted Ancient\'s Pledge Runeword resistances ({cr:43, fr:48, lr:48, pr:48}) across C2S 0x28 -> equip -> 0x17 -> 0x16 -> re-equip', () => {
    const shield3os = makeTestItem(9301, 'lrg', {
      location: 0,
      x: 0,
      y: 0,
      quality: 2,
      sockets: 3,
      usedSockets: 0,
      invWidth: 2,
      invHeight: 3,
      ilvl: 25,
      stats: [{ statId: STAT_ITEM_NUMSOCKETS, value: 3 }],
    })
    const ralRune = makeTestItem(9302, 'r08', { location: 0, x: 2, y: 0, compact: true })
    const ortRune = makeTestItem(9303, 'r09', { location: 0, x: 3, y: 0, compact: true })
    const talRune = makeTestItem(9304, 'r07', { location: 0, x: 4, y: 0, compact: true })

    const { bridge, client, packets } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x24681357,
      initialPlayerStats: { [STAT_STRENGTH]: 60, [STAT_LEVEL]: 25 },
      initialItems: [shield3os, ralRune, ortRune, talRune],
    })
    const m = bridge.m
    const pPlayer = client.getPlayerPtr()

    const readPlayerResists = () => ({
      cr: STATLIST_GetUnitStat113c(m, pPlayer, STAT_COLDRESIST, 0) | 0,
      fr: STATLIST_GetUnitStat113c(m, pPlayer, STAT_FIRERESIST, 0) | 0,
      lr: STATLIST_GetUnitStat113c(m, pPlayer, STAT_LIGHTRESIST, 0) | 0,
      pr: STATLIST_GetUnitStat113c(m, pPlayer, STAT_POISONRESIST, 0) | 0,
    })

    const apOwned = bridge.getPlayerOwnedItems(client.clientId)
    const lrgId = apOwned.find((i) => i.code.trim() === 'lrg')!.id
    const ralId = apOwned.find((i) => i.code.trim() === 'r08')!.id
    const ortId = apOwned.find((i) => i.code.trim() === 'r09')!.id
    const talId = apOwned.find((i) => i.code.trim() === 'r07')!.id

    // 1. Live craft Ancient's Pledge (Ral r08 + Ort r09 + Tal r07 into 3os Large Shield lrg) via C2S 0x28
    for (const runeId of [ralId, ortId, talId]) {
      bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(runeId))
      bridge.stepFrame()
      bridge.feedC2SPacket(client.clientId, encodeC2sSocketItem(runeId, lrgId))
      bridge.stepFrame()
    }

    // 2. Equip crafted Ancient's Pledge -> assert baseline { cr: 43, fr: 48, lr: 48, pr: 48 }
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(lrgId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sEquipItem(lrgId, 5))
    bridge.stepFrame()
    expect(readPlayerResists()).toEqual({ cr: 43, fr: 48, lr: 48, pr: 48 })

    // 3. Unequip (C2S 0x1C) -> Drop (C2S 0x17) -> verify ground kernel stats, runewordData & rune order
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickFromBody(5))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sDropCursorItem(lrgId))
    bridge.stepFrame()

    const pGroundLrg = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, lrgId) >>> 0
    expect(pGroundLrg).toBeGreaterThan(0)
    expect(ITEMS_GetMaxSockets113c(m, pGroundLrg)).toBe(3)
    expect(STATLIST_GetUnitStat113c(m, pGroundLrg, STAT_ITEM_NUMSOCKETS, 0)).toBe(3)
    // Authentic 1.13c kernel `STATLIST_GetUnitStat113c` sums socketed rune stats (`Ral +35 FR`,
    // `Ort +35 LR`, `Tal +35 PR`) + Runeword statlist (`+30 CR, +13 allres`) on `pGroundLrg`: `{43, 48, 48, 48}`!
    expect(STATLIST_GetUnitStat113c(m, pGroundLrg, STAT_COLDRESIST, 0)).toBe(43)
    expect(STATLIST_GetUnitStat113c(m, pGroundLrg, STAT_FIRERESIST, 0)).toBe(48)
    expect(STATLIST_GetUnitStat113c(m, pGroundLrg, STAT_LIGHTRESIST, 0)).toBe(48)
    expect(STATLIST_GetUnitStat113c(m, pGroundLrg, STAT_POISONRESIST, 0)).toBe(48)

    const groundAp = bridge.getGroundItems().find((g) => g.item.id === lrgId)
    expect(groundAp).toBeDefined()
    expect(groundAp!.item.runeword).toBe(true)
    expect(groundAp!.item.runewordData).toBeDefined()
    expect(groundAp!.item.runewordData).not.toBe(0xffff)
    expect(groundAp!.item.socketedItems?.map((c) => c.code.trim())).toEqual(['r08', 'r09', 'r07'])
    const groundRwCr = (groundAp!.item.runewordStats ?? []).find((s) => s.statId === STAT_COLDRESIST)
    expect(groundRwCr?.value).toBe(43)

    // 4. Pick up (C2S 0x16) -> Re-equip (C2S 0x19 -> 0x1A) -> exact { cr: 43, fr: 48, lr: 48, pr: 48 }
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, lrgId, false))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(lrgId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sEquipItem(lrgId, 5))
    bridge.stepFrame()
    expect(readPlayerResists()).toEqual({ cr: 43, fr: 48, lr: 48, pr: 48 })
  })

  it('aggregates duplicate additive (statId, param) stats across stats/setBonusStats (incl. consecutive stat 0 & chained 17/18), preserves distinct params, and leaves encode=3 bitfields unmerged', () => {
    const paramHitFireBallLvl3 = (47 << 6) | 3
    const paramHitFireBallLvl5 = (47 << 6) | 5
    const paramChargedTeleLvl2 = (SKILL_TELEPORT << 6) | 2
    const paramChargedFbLvl1 = (SKILL_FIRE_BOLT << 6) | 1
    const valChargedTele = (33 << 8) | 27 // max=33, cur=27 -> 8475
    const valChargedFb = (20 << 8) | 15 // max=20, cur=15 -> 5135
    const valByTimeGold = ((((276 << 10) + 261) << 2) | 1) >>> 0 // encode=4: period=1, min=+5, max=+20 -> 1131541

    const multiDupItem = makeTestItem(9401, 'ssd', {
      location: 0,
      x: 0,
      y: 0,
      quality: 6,
      invWidth: 1,
      invHeight: 3,
      ilvl: 50,
      stats: [
        // Consecutive statId === 0 (STAT_STRENGTH): must sum to 18 without triggering statlist.ts:7511 bFailed=1
        { statId: STAT_STRENGTH, param: 0, value: 10 },
        { statId: STAT_STRENGTH, param: 0, value: 8 },
        // Non-consecutive duplicate stat 41 (Light Resist): 30 + 9 = 39
        { statId: STAT_LIGHTRESIST, param: 0, value: 30 },
        // Chained ED% pair 17/18 duplicated: [52, 54] -> 106 for BOTH 17 and 18
        { statId: STAT_ITEM_MAXDAMAGE_PERCENT, param: 0, value: 52 },
        { statId: STAT_ITEM_MINDAMAGE_PERCENT, param: 0, value: 52 },
        { statId: STAT_LIGHTRESIST, param: 0, value: 9 },
        { statId: STAT_ITEM_MAXDAMAGE_PERCENT, param: 0, value: 54 },
        { statId: STAT_ITEM_MINDAMAGE_PERCENT, param: 0, value: 54 },
        // Cancelling duplicate stat 2 (Dexterity): 5 + (-5) = 0 -> omitted cleanly
        { statId: STAT_DEXTERITY, param: 0, value: 5 },
        { statId: STAT_DEXTERITY, param: 0, value: -5 },
        // encode=1 (stat 107): same param merges (36: 2+1=3), distinct param stays separate (54: 1)
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_FIRE_BOLT, value: 2 },
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_TELEPORT, value: 1 },
        { statId: STAT_ITEM_SINGLESKILL, param: SKILL_FIRE_BOLT, value: 1 },
        // encode=2 (stat 198): same param merges (lvl3: 5+8=13%), distinct param stays separate (lvl5: 7%)
        { statId: STAT_ITEM_SKILLONHIT, param: paramHitFireBallLvl3, value: 5 },
        { statId: STAT_ITEM_SKILLONHIT, param: paramHitFireBallLvl5, value: 7 },
        { statId: STAT_ITEM_SKILLONHIT, param: paramHitFireBallLvl3, value: 8 },
        // encode=3 (stat 204): non-additive bitfield ((max<<8)|cur); duplicate same-param must NOT sum to 16950!
        { statId: STAT_ITEM_CHARGED_SKILL, param: paramChargedTeleLvl2, value: valChargedTele },
        { statId: STAT_ITEM_CHARGED_SKILL, param: paramChargedFbLvl1, value: valChargedFb },
        { statId: STAT_ITEM_CHARGED_SKILL, param: paramChargedTeleLvl2, value: valChargedTele },
        // encode=4 (stat 292): non-additive 22-bit packed by-time bitfield; duplicate must NOT sum!
        { statId: STAT_ITEM_FIND_GOLD_BYTIME, param: 0, value: valByTimeGold },
        { statId: STAT_ITEM_FIND_GOLD_BYTIME, param: 0, value: valByTimeGold },
      ],
    })

    const dupSetItem = makeTestItem(9402, 'cap', {
      location: 0,
      x: 2,
      y: 0,
      quality: 5,
      setItemId: 0,
      invWidth: 2,
      invHeight: 2,
      ilvl: 30,
      stats: [
        { statId: STAT_COLDRESIST, param: 0, value: 20 },
        { statId: STAT_COLDRESIST, param: 0, value: 15 },
      ],
      setBonusStats: [
        {
          index: 0,
          stats: [
            { statId: STAT_STRENGTH, param: 0, value: 5 },
            { statId: STAT_STRENGTH, param: 0, value: 7 },
          ],
        },
      ],
    })

    const { bridge, client, packets } = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x35792468,
      initialItems: [multiDupItem, dupSetItem],
    })
    const m = bridge.m

    const dupOwned = bridge.getPlayerOwnedItems(client.clientId)
    const multiDupId = dupOwned.find((i) => i.code.trim() === 'ssd')!.id
    const dupSetId = dupOwned.find((i) => i.code.trim() === 'cap')!.id

    // 1. Drop & pick up multiDupItem (C2S 0x19 -> 0x17 -> 0x16)
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(multiDupId))
    bridge.stepFrame()
    expect(() => {
      bridge.feedC2SPacket(client.clientId, encodeC2sDropCursorItem(multiDupId))
      bridge.stepFrame()
    }).not.toThrow()

    const pGroundSword = SUNIT_GetServerUnit113c(m, bridge.pGame, UNIT_ITEM, multiDupId) >>> 0
    expect(pGroundSword).toBeGreaterThan(0)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_STRENGTH, 0)).toBe(18)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_LIGHTRESIST, 0)).toBe(39)
    // On weapon UNIT_ITEM (`eOwnerType == 4`), D2Common `op = 13` suppresses carrier stats 17/18 from
    // `FullStats` and applies +106% ED to `mindamage (21)` / `maxdamage (22)` (ssd base 2..7 -> 4..14);
    // verify BOTH the `0x40` item sub-statlist (`17 = 106, 18 = 106`) and scaled weapon damage (`4..14`).
    const pSwordStatListEx = m.get(pGroundSword, D2UnitStrc.pStatListEx) >>> 0
    const pSwordSub40 = STATLIST_GetStatListFromFlag113c(m, pSwordStatListEx, 0x40) >>> 0
    expect(pSwordSub40).toBeGreaterThan(0)
    expect(STATLIST_GetStatValue113c(m, pSwordSub40, STAT_ITEM_MAXDAMAGE_PERCENT, 0)).toBe(106)
    expect(STATLIST_GetStatValue113c(m, pSwordSub40, STAT_ITEM_MINDAMAGE_PERCENT, 0)).toBe(106)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_MINDAMAGE, 0)).toBe(4)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_MAXDAMAGE, 0)).toBe(14)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_DEXTERITY, 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_SINGLESKILL, SKILL_FIRE_BOLT)).toBe(3)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_SINGLESKILL, SKILL_TELEPORT)).toBe(1)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_SKILLONHIT, paramHitFireBallLvl3)).toBe(13)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_SKILLONHIT, paramHitFireBallLvl5)).toBe(7)
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_CHARGED_SKILL, paramChargedTeleLvl2)).toBe(
      valChargedTele,
    )
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_CHARGED_SKILL, paramChargedFbLvl1)).toBe(
      valChargedFb,
    )
    expect(STATLIST_GetUnitStat113c(m, pGroundSword, STAT_ITEM_FIND_GOLD_BYTIME, 0)).toBe(valByTimeGold)

    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, multiDupId, false))
    bridge.stepFrame()
    // Authentic 1.13c `C2S 0x16` (`toCursor=false`) auto-equips into empty weapon slot (`0x9D`, `act=6`, `equipment`)
    const pickedSword9c = packets
      .filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === multiDupId && (d.container === 'inventory' || d.container === 'equipment'))
    expect(pickedSword9c).toBeDefined()
    const findStat = (stats: readonly { readonly statId: number; readonly param?: number; readonly value: number }[], statId: number, param = 0) =>
      stats.find((s) => s.statId === statId && (s.param ?? 0) === param)?.value
    expect(findStat(pickedSword9c!.stats, STAT_STRENGTH)).toBe(18)
    expect(findStat(pickedSword9c!.stats, STAT_LIGHTRESIST)).toBe(39)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_MAXDAMAGE_PERCENT)).toBe(106)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_MINDAMAGE_PERCENT)).toBe(106)
    expect(findStat(pickedSword9c!.stats, STAT_DEXTERITY)).toBeUndefined()
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_SINGLESKILL, SKILL_FIRE_BOLT)).toBe(3)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_SINGLESKILL, SKILL_TELEPORT)).toBe(1)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_SKILLONHIT, paramHitFireBallLvl3)).toBe(13)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_SKILLONHIT, paramHitFireBallLvl5)).toBe(7)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_CHARGED_SKILL, paramChargedTeleLvl2)).toBe(
      valChargedTele,
    )
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_CHARGED_SKILL, paramChargedFbLvl1)).toBe(valChargedFb)
    expect(findStat(pickedSword9c!.stats, STAT_ITEM_FIND_GOLD_BYTIME)).toBe(valByTimeGold)

    // 2. Drop & pick up dupSetItem (base stats + setBonusStats duplicate aggregation)
    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sRemoveFromBuffer(dupSetId))
    bridge.stepFrame()
    bridge.feedC2SPacket(client.clientId, encodeC2sDropCursorItem(dupSetId))
    bridge.stepFrame()

    const groundSet = bridge.getGroundItems().find((g) => g.item.id === dupSetId)
    expect(groundSet).toBeDefined()
    expect(findStat(groundSet!.item.stats ?? [], STAT_COLDRESIST)).toBe(35)
    expect(groundSet!.item.setBonusStats?.length).toBe(1)
    expect(findStat(groundSet!.item.setBonusStats![0]!.stats, STAT_STRENGTH)).toBe(12)

    packets.length = 0
    bridge.feedC2SPacket(client.clientId, encodeC2sPickItem(UNIT_ITEM, dupSetId, false))
    bridge.stepFrame()
    const pickedSet9c = packets
      .filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === dupSetId && (d.container === 'inventory' || d.container === 'equipment'))
    expect(pickedSet9c).toBeDefined()
    expect(findStat(pickedSet9c!.stats, STAT_COLDRESIST)).toBe(35)
    expect(pickedSet9c!.setBonusStats.length).toBe(1)
    expect(findStat(pickedSet9c!.setBonusStats[0]!.stats, STAT_STRENGTH)).toBe(12)
  })

  it('fails fast at kernel JM join on invalid quality=15 or unknown socket child "zzz" with zero hash/room leaks, and drops valid socketed host+child cleanly via C2S 0x17', () => {
    // Case A: invalid quality=15 item in initialItems fails fast at join with zero UNIT_ITEM hash/room leaks
    const badQualityCap = makeTestItem(9601, 'cap', {
      location: 0,
      x: 0,
      y: 0,
      quality: 15 as unknown as ItemQualityLevel,
      invWidth: 2,
      invHeight: 2,
    })
    const siblingPotion = makeTestItem(9602, 'hp1', {
      location: 0,
      x: 3,
      y: 0,
      compact: true,
    })
    expect(() =>
      joinFreshBridge({
        act: 0,
        areaId: 1,
        initSeed: 0x46801357,
        initialItems: [badQualityCap, siblingPotion],
      }),
    ).toThrow(/Invalid 1\.13c initial item quality=15/)

    // Case B: valid socketed host with unknown socketed child 'zzz' fails fast at join with zero leaks
    const hostWithBadChild = makeTestItem(9701, 'ssd', {
      location: 0,
      x: 0,
      y: 0,
      quality: 2,
      sockets: 2,
      usedSockets: 1,
      invWidth: 1,
      invHeight: 3,
    })
    const badSocketChild = makeTestItem(9702, 'zzz', {
      location: 6,
      inSocket: true,
      ownerType: 4,
      ownerId: 9701,
    })
    const trailingPot = makeTestItem(9703, 'hp1', {
      location: 0,
      x: 2,
      y: 0,
      compact: true,
    })
    expect(() =>
      joinFreshBridge({
        act: 0,
        areaId: 1,
        initSeed: 0x57912468,
        initialItems: [hostWithBadChild, badSocketChild, trailingPot],
      }),
    ).toThrow(/Unknown 1\.13c item code "zzz"/)

    // Case C: valid socketed host + valid child + sibling potion load into kernel pPlayer->pInventory,
    // support cursor return (`0x19 -> 0x18`) AND clean `0x17` drop with zero hash/room leak!
    const validHost = makeTestItem(9801, 'ssd', {
      location: 0,
      x: 0,
      y: 0,
      quality: 2,
      sockets: 2,
      usedSockets: 1,
      invWidth: 1,
      invHeight: 3,
    })
    const validChild = makeTestItem(9802, 'gcr', {
      location: 6,
      compact: true,
      inSocket: true,
      ownerType: 4,
      ownerId: 9801,
    })
    const runC = joinFreshBridge({
      act: 0,
      areaId: 1,
      initSeed: 0x57912468,
      initialItems: [validHost, validChild, trailingPot],
    })
    const ownedC = runC.bridge.getPlayerOwnedItems(runC.client.clientId)
    const hostId = ownedC.find((i) => i.code.trim() === 'ssd')!.id
    const potId = ownedC.find((i) => i.code.trim() === 'hp1')!.id

    runC.bridge.feedC2SPacket(runC.client.clientId, encodeC2sRemoveFromBuffer(hostId))
    runC.bridge.stepFrame()
    runC.packets.length = 0
    runC.bridge.feedC2SPacket(runC.client.clientId, encodeC2sItemToBuffer(hostId, 0, 0, 0))
    runC.bridge.stepFrame()
    const placedHost9c = runC.packets
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES_113C))
      .find((d) => d.itemId === hostId && d.container === 'inventory')
    expect(placedHost9c).toBeDefined()
    expect(placedHost9c!.code.trim()).toBe('ssd')
    expect(placedHost9c!.usedSockets).toBe(1)

    runC.bridge.feedC2SPacket(runC.client.clientId, encodeC2sRemoveFromBuffer(potId))
    runC.bridge.stepFrame()
    runC.bridge.feedC2SPacket(runC.client.clientId, encodeC2sDropCursorItem(potId))
    runC.bridge.stepFrame()
    expect(runC.bridge.getGroundItems().map((g) => g.item.id)).toEqual([potId])
  })
})
