/**
 * Permanent L2/L3 parity regression tests for Wave C3 (#2130, #2132):
 * - #2130 (s2c-party-pet-merc): S2C 0x74, 0x75, 0x7F, 0x81, 0x8B, 0x8C
 * - #2132 (s2c-session-lifecycle): S2C 0x0B, 0x5A, 0xB3
 * Ground truth: v1.13c D2Client.dll / D2Common.dll disassembly & MPQ tables.
 */

import { describe, expect, it } from 'vitest'

import { OnlineSession } from '../../src/client/session/online-session.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { formatEventPacket0x5A } from '../../src/common/chat/chat-113c.ts'
import { resolveHirelingName } from '../../src/common/units/hireling-table.ts'
import { ByteWriter } from '../../src/netproto/core/byte-writer.ts'
import { decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import type { ItemData } from '../../src/netproto/domain/ids.ts'

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
}

function pkt59(id: number, classId: number, name: string, x: number, y: number): Uint8Array {
  const w = new ByteWriter(26)
  w.u8(0x59)
  w.u32LE(id)
  w.u8(classId)
  w.fixedCString(name, 16)
  w.u16LE(x)
  w.u16LE(y)
  return w.toUint8Array()
}

function pkt5B(
  id: number,
  classId: number,
  name: string,
  level: number,
  partyId: number,
  suffix = '',
): Uint8Array {
  const suffixBytes = Array.from(suffix, (c) => c.charCodeAt(0))
  const len = 34 + suffixBytes.length + 1 + 1
  const w = new ByteWriter(len)
  w.u8(0x5b)
  w.u16LE(len)
  w.u32LE(id)
  w.u8(classId)
  w.fixedCString(name, 16)
  w.u16LE(level)
  w.u16LE(partyId)
  w.u16LE(0) // @0x1C unused
  w.u16LE(0) // @0x1E relation
  w.u16LE(0) // @0x20 word44
  for (const b of suffixBytes) w.u8(b)
  w.u8(0)
  w.u8(0)
  return w.toUint8Array()
}

function pkt5A(opts: {
  eventType: number
  color?: number
  arg?: number
  subType?: number
  name1?: string
  name2?: string
  name2Word?: number
}): Uint8Array {
  const pkt = new Uint8Array(40)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x5a
  pkt[1] = opts.eventType & 0xff
  pkt[2] = (opts.color ?? 0) & 0xff
  dv.setUint32(3, (opts.arg ?? 0) >>> 0, true)
  pkt[7] = (opts.subType ?? 0) & 0xff
  const n1 = opts.name1 ?? ''
  for (let i = 0; i < Math.min(15, n1.length); i++) pkt[8 + i] = n1.charCodeAt(i) & 0xff
  const n2 = opts.name2 ?? ''
  for (let i = 0; i < Math.min(15, n2.length); i++) pkt[24 + i] = n2.charCodeAt(i) & 0xff
  if (opts.name2Word !== undefined) {
    dv.setUint16(24, opts.name2Word & 0xffff, true)
  }
  return pkt
}

function pkt74(assign: number, ownerId: number, corpseId: number): Uint8Array {
  return Uint8Array.from([0x74, assign, ...u32(ownerId), ...u32(corpseId)])
}

function pkt8E(assign: number, ownerId: number, corpseId: number): Uint8Array {
  return Uint8Array.from([0x8e, assign, ...u32(ownerId), ...u32(corpseId)])
}

function pkt75(
  unitId: number,
  partyId: number,
  level: number,
  unread9: number,
  partyFlags: number,
): Uint8Array {
  return Uint8Array.from([0x75, ...u32(unitId), ...u16(partyId), ...u16(level), ...u16(unread9), ...u16(partyFlags)])
}

function pkt7F(isPlayer: number, life: number, unitId: number, areaId: number): Uint8Array {
  return Uint8Array.from([0x7f, isPlayer, ...u16(life), ...u32(unitId), ...u16(areaId)])
}

function pkt81(
  kind: number,
  classId: number,
  ownerId: number,
  petId: number,
  seed: number,
  nameDword: number,
): Uint8Array {
  return Uint8Array.from([
    0x81,
    kind,
    ...u16(classId),
    ...u32(ownerId),
    ...u32(petId),
    ...u32(seed),
    ...u32(nameDword),
  ])
}

function pkt8B(unitId: number, state: number): Uint8Array {
  return Uint8Array.from([0x8b, ...u32(unitId), state & 0xff])
}

function pkt8C(unitId: number, otherId: number, flags: number): Uint8Array {
  return Uint8Array.from([0x8c, ...u32(unitId), ...u32(otherId), ...u16(flags)])
}

function pkt0B(unitType: number, id: number): Uint8Array {
  return Uint8Array.from([0x0b, unitType & 0xff, ...u32(id)])
}

function pktB3(flagByte: number, totalSize: number, chunk: Uint8Array): Uint8Array {
  const out = new Uint8Array(7 + chunk.byteLength)
  const dv = new DataView(out.buffer)
  out[0] = 0xb3
  out[1] = chunk.byteLength & 0xff
  out[2] = flagByte & 0xff
  dv.setUint32(3, totalSize >>> 0, true)
  out.set(chunk, 7)
  return out
}

function makeItem(overrides: Partial<ItemData> & { id: number; code: string }): ItemData {
  return {
    itemId: overrides.id,
    action: 0x06,
    version: 101,
    location: 1,
    storePage: 0,
    bodyLoc: 1,
    equippedSlot: 1,
    x: 0,
    y: 0,
    gridX: 0,
    gridY: 0,
    container: 'equipment',
    rawFlags: 0x10,
    flags: 0x10,
    compact: false,
    simple: false,
    identified: true,
    equipped: true,
    inSocket: false,
    broken: false,
    socketed: false,
    ethereal: false,
    quality: 2,
    level: 1,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    ...overrides,
  } as ItemData
}

function setupSelfWorld(selfId = 1, name = 'Hero', classId = 1, x = 5100, y = 5200): ClientWorld {
  const world = new ClientWorld()
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 0x1234, areaId: 2, objectSeed: 1 })
  world.apply(decodeD2gsS2cPacket(pkt59(selfId, classId, name, x, y)))
  world.apply(decodeD2gsS2cPacket(pkt0B(0, selfId)))
  world.apply(decodeD2gsS2cPacket(pkt5B(selfId, classId, name, 40, 0xffff)))
  return world
}

describe('Wave C3 L2/L3 parity — #2130 s2c-party-pet-merc', () => {
  describe('S2C 0x74 PlayerCorpseAssign (D2Client 0x6FB5DEF0 -> 0x6FAC94E0)', () => {
    it('assign=0 returns immediately without deleting _corpses; only 0x8E deletes _corpses', () => {
      const world = setupSelfWorld(1)
      world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 50)))
      expect(world.corpses.get(50)).toBe(1)

      world.apply(decodeD2gsS2cPacket(pkt74(0, 1, 50)))
      expect(world.corpses.get(50)).toBe(1)

      world.apply(decodeD2gsS2cPacket(pkt8E(0, 1, 50)))
      expect(world.corpses.has(50)).toBe(false)
    })

    it('local owner: forces PLRMODE_DEATH (0), snaps corpse + dir + collision (#11164/#10671), strips equipment only, does not mutate _corpses', () => {
      const world = setupSelfWorld(1, 'Sorc', 1, 5120, 5240)
      const owner = world.getUnit('player', 1)!
      owner.mode = 3 // PLRMODE_RUN
      owner.setDirection(28)

      // Equip armor + helm (with socketed gem), plus keep bag/belt/cursor/merc items intact.
      world.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({ id: 101, code: 'qui', bodyLoc: 3, equippedSlot: 3, ownerType: 0, ownerId: 1 }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({ id: 102, code: 'cap', bodyLoc: 1, equippedSlot: 1, ownerType: 0, ownerId: 1 }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'inventory',
        item: makeItem({ id: 201, code: 'isc', location: 0, storePage: 1, bodyLoc: 0, equippedSlot: 0, equipped: false, container: 'inventory' }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x0e,
        container: 'belt',
        item: makeItem({ id: 202, code: 'hp1', location: 2, bodyLoc: 0, equippedSlot: 0, x: 0, gridX: 0, equipped: false, container: 'belt' }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x12,
        container: 'cursor',
        item: makeItem({ id: 203, code: 'tsc', location: 4, bodyLoc: 0, equippedSlot: 0, equipped: false, container: 'cursor' }),
      })

      // If corpse unit is missing for local owner, 0x6FAC9576 returns BEFORE stripping equipment (after death sync).
      world.apply(decodeD2gsS2cPacket(pkt74(1, 1, 99)))
      expect(owner.mode).toBe(0)
      expect(world.isSelfDead).toBe(true)
      expect(world.containers.equipment.size).toBe(2)

      // Now spawn the corpse elsewhere with different dir & collision mask; re-send 0x74.
      world.apply(decodeD2gsS2cPacket(pkt59(99, 1, 'Sorc', 5000, 5000)))
      const corpse = world.getUnit('player', 99)!
      corpse.collisionMask = 0x1c09
      corpse.setDirection(4)
      const recalcBefore = world.equipmentRecalcSeq

      world.apply(decodeD2gsS2cPacket(pkt74(1, 1, 99)))
      expect(world.corpses.has(99)).toBe(false) // 0x74 never populates roster+0x38 _corpses
      expect(corpse.x).toBe(5120)
      expect(corpse.y).toBe(5240)
      expect(corpse.direction).toBe(28)
      expect(corpse.collisionMask).toBe(0) // D2Common.#11164(pPath, 0)
      expect(corpse.collisionPattern).toBe(5) // D2Common.#10671(corpse, 5)
      expect(world.containers.equipment.size).toBe(0)
      expect(world.containers.equipmentBySlot.size).toBe(0)
      expect(world.containers.allById.has(101)).toBe(false)
      expect(world.containers.allById.has(102)).toBe(false)
      expect(world.equipmentRecalcSeq).toBeGreaterThan(recalcBefore)
      // Non-equipped containers stay intact!
      expect(world.containers.inventory.has(201)).toBe(true)
      expect(world.containers.belt.has(202)).toBe(true)
      expect(world.containers.cursor?.id).toBe(203)
    })

    it('remote owner: forces PLRMODE_DEATH (0) and strips remote equipment even without local corpse lookup', () => {
      const world = setupSelfWorld(1)
      world.apply(decodeD2gsS2cPacket(pkt59(2, 4, 'Barb', 5150, 5250)))
      const remote = world.getUnit('player', 2)!
      remote.mode = 2 // PLRMODE_WALK
      world.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({ id: 301, code: 'hax', bodyLoc: 4, equippedSlot: 4, ownerType: 0, ownerId: 2 }),
      })
      expect(world.containers.remoteEquipmentByPlayerId.get(2)?.size).toBe(1)

      const remoteSeqBefore = world.remoteEquipmentRecalcSeq
      world.apply(decodeD2gsS2cPacket(pkt74(1, 2, 777)))
      expect(remote.mode).toBe(0)
      expect(world.containers.remoteEquipmentByPlayerId.get(2)).toBeUndefined()
      expect(world.remoteEquipmentRecalcSeq).toBe(remoteSeqBefore + 1)
    })

    it('clears UNITFLAG_DEAD (0x10000) via 0x6FB56210 on revive (stat 6 & LifeMana) so a 2nd 0x74 forces mode=0 again', () => {
      const world = setupSelfWorld(1, 'Sorc', 1, 5120, 5240)
      const self = world.getUnit('player', 1)!
      self.mode = 3
      self.moving = true
      world.apply(decodeD2gsS2cPacket(pkt59(90, 1, 'Sorc', 5000, 5000)))
      const c1 = world.getUnit('player', 90)!
      c1.moving = true

      // 1st death via 0x74
      world.apply(decodeD2gsS2cPacket(pkt74(1, 1, 90)))
      expect(self.mode).toBe(0)
      expect(self.moving).toBe(false)
      expect(c1.moving).toBe(false)
      expect(self.flags & 0x10000).toBe(0x10000)

      // Transition to PLRMODE_DEAD (17), then revive via 0x95 LifeMana (life > 0)
      self.mode = 17
      world.apply({ type: 'LifeMana', life: 100, mana: 50, stamina: 50 })
      expect(self.mode).toBe(5)
      expect(self.flags & 0x10000).toBe(0)
      expect(self.flags & 0x04).toBe(0x04)

      // 2nd death via 0x74 must force PLRMODE_DEATH (0) cleanly
      self.mode = 3
      world.apply(decodeD2gsS2cPacket(pkt59(91, 1, 'Sorc', 5010, 5010)))
      world.apply(decodeD2gsS2cPacket(pkt74(1, 1, 91)))
      expect(self.mode).toBe(0)
      expect(self.flags & 0x10000).toBe(0x10000)

      // Remote player: 1st death -> mode 17 -> revive via 0x20 stat 6 -> 2nd death forces mode=0
      world.apply(decodeD2gsS2cPacket(pkt59(2, 4, 'Barb', 5150, 5250)))
      const peer = world.getUnit('player', 2)!
      peer.mode = 2
      world.apply(decodeD2gsS2cPacket(pkt74(1, 2, 700)))
      expect(peer.mode).toBe(0)
      expect(peer.flags & 0x10000).toBe(0x10000)
      peer.mode = 17
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x20, ...u32(2), 0x06, ...u32(50 << 8)])))
      expect(peer.mode).toBe(5)
      expect(peer.flags & 0x10000).toBe(0)
      expect(peer.flags & 0x04).toBe(0x04)
      peer.mode = 3
      world.apply(decodeD2gsS2cPacket(pkt74(1, 2, 701)))
      expect(peer.mode).toBe(0)

      // Non-player controlled unit sharing player ID must NOT treat player as local owner
      self.mode = 5
      self.dead = false
      expect(self.flags & 0x10000).toBe(0)
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1, classId: 19, x: 5100, y: 5200, mode: 1 } })
      world.apply(decodeD2gsS2cPacket(pkt0B(1, 1)))
      world.apply(decodeD2gsS2cPacket(pkt59(92, 1, 'Sorc', 5055, 5066)))
      const c3 = world.getUnit('player', 92)!
      world.apply(decodeD2gsS2cPacket(pkt74(1, 1, 92)))
      expect(c3.x).toBe(5055) // not snapped as local owner while controlling monster unit
    })
  })

  describe('S2C 0x75 PlayerPartyInfo (D2Client 0x6FB5D870 -> 0x6FB4E380)', () => {
    it('drops missing roster entries and corpse GUIDs; accepts partyId=0 and unconditional partyFlags=0; refreshes petType==4 hostility', () => {
      const world = setupSelfWorld(1, 'Hero', 1)
      // Unknown unitId -> no phantom entry
      world.apply(decodeD2gsS2cPacket(pkt75(999, 1, 50, 0x0003, 1)))
      expect(world.party.has(999)).toBe(false)

      // Add peer 2 + corpse 200 belonging to peer 2
      world.apply(decodeD2gsS2cPacket(pkt5B(2, 2, 'Necro', 30, 0xffff)))
      world.apply(decodeD2gsS2cPacket(pkt8E(1, 2, 200)))

      // Corpse GUID must be rejected by 0x6FB4E389..0x6FB4E399 without altering owner's entry
      world.apply(decodeD2gsS2cPacket(pkt75(200, 5, 88, 0, 2)))
      expect(world.party.get(2)?.charLevel).toBe(30)
      expect(world.party.get(2)?.partyId).toBe(0xffff)
      expect(world.party.has(200)).toBe(false)

      // Non-zero unread @9 must NOT leak into partyState; partyId=0 is valid; partyFlags=0 stays 0 (not forced to 1)!
      world.apply(decodeD2gsS2cPacket(pkt75(2, 0, 77, 0x0002, 0)))
      expect(world.party.get(2)?.partyId).toBe(0)
      expect(world.party.get(2)?.charLevel).toBe(77)
      expect(world.party.get(2)?.partyState).toBe(0)

      // petType==4 hostility refresh (0x6FAD1CC0): mark self->2 hostile, spawn petType=4 owned by 2
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 601, classId: 356, x: 5110, y: 5210, mode: 1 },
      })
      world.apply(decodeD2gsS2cPacket(pkt81(4, 356, 2, 601, 0, 0)))
      world.apply(decodeD2gsS2cPacket(pkt8C(1, 2, 0x08))) // self -> 2 hostile
      const sortBefore = world.rosterSortSeq
      // Different parties (self=0xFFFF, peer=0) + hostile -> drawFriendly=0
      world.apply(decodeD2gsS2cPacket(pkt75(2, 0, 78, 0, 0x0005)))
      expect(world.party.get(2)?.partyState).toBe(5)
      expect(world.rosterSortSeq).toBe(sortBefore + 1)
      const petUnit = world.getUnit('monster', 601)!
      expect(petUnit.petDrawFriendly).toBe(0)
      expect(petUnit.petBaseDrawFriendly).toBe(0)
      expect(petUnit.petHostile).toBe(true)

      // Join same valid partyId=0 -> friendly (drawFriendly=1) even with stale hostile bit!
      world.apply(decodeD2gsS2cPacket(pkt75(1, 0, 40, 0, 1)))
      expect(petUnit.petDrawFriendly).toBe(1)
      expect(petUnit.petBaseDrawFriendly).toBe(1)
      expect(petUnit.petHostile).toBe(false)
    })

    it('treats petType==4 owners as hostile when selfId === 0 (gpPlayer == NULL, D2Client 0x6FAD1BB7)', () => {
      const world = new ClientWorld()
      expect(world.selfId).toBe(0)
      world.apply(decodeD2gsS2cPacket(pkt5B(2, 2, 'Necro', 30, 1)))
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 605, classId: 356, x: 5110, y: 5210, mode: 1 },
      })
      world.apply(decodeD2gsS2cPacket(pkt81(4, 356, 2, 605, 0, 0)))
      world.apply(decodeD2gsS2cPacket(pkt75(2, 1, 31, 0, 1)))
      const petUnit = world.getUnit('monster', 605)!
      expect(petUnit.petHostile).toBe(true)
      expect(petUnit.petDrawFriendly).toBe(0)
      expect(petUnit.petBaseDrawFriendly).toBe(0)
    })
  })

  describe('S2C 0x7F PartyMemberState (D2Client 0x6FB5D820 -> 0x6FAD1950)', () => {
    it('isPlayer=0: ignores non-pets, saves pet areaId, leaves non-merc units untouched, and recalculates merc stat 6 as trunc(maxLife*life/100)', () => {
      const world = setupSelfWorld(1)
      // 1. Plain non-pet monster must never be touched by 0x7F
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 700, classId: 5, x: 5110, y: 5210, mode: 1, lifePct: 120 },
      })
      const wildMon = world.getUnit('monster', 700)!
      wildMon.stats.set(7, 1000, 0)
      wildMon.stats.set(6, 950, 0)
      world.apply(decodeD2gsS2cPacket(pkt7F(0, 10, 700, 35)))
      expect(wildMon.lifePct).toBe(120)
      expect(wildMon.stats.get(6)).toBe(950)

      // 2. Non-merc pet (petType=1): updates pet.areaId & pet.lifePct only; leaves unit.lifePct and stat 6 untouched
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 701, classId: 363, x: 5112, y: 5210, mode: 1, lifePct: 128 },
      })
      const skel = world.getUnit('monster', 701)!
      skel.stats.set(7, 500, 0)
      skel.stats.set(6, 500, 0)
      world.apply(decodeD2gsS2cPacket(pkt81(1, 363, 1, 701, 0, 0)))
      world.apply(decodeD2gsS2cPacket(pkt7F(0, 40, 701, 108)))
      expect(world.pets.get(701)?.areaId).toBe(108)
      expect(world.pets.get(701)?.lifePct).toBe(40)
      expect(skel.lifePct).toBe(128)
      expect(skel.stats.get(6)).toBe(500)

      // 3. Hireling (petType=7): saves areaId on pet & merc and sets stat 6 = trunc(maxLife * life / 100) (NOT delete!)
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 702, classId: 338, x: 5114, y: 5210, mode: 1, lifePct: 128 },
      })
      world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 1, 702, 0x55, 0x0421)))
      const mercUnit = world.getUnit('monster', 702)!
      mercUnit.stats.set(7, 1234 << 8, 0) // 315904
      mercUnit.stats.set(6, 1234 << 8, 0)
      world.apply(decodeD2gsS2cPacket(pkt7F(0, 37, 702, 131)))
      const expectedHp = Math.trunc(Math.imul(1234 << 8, 37) / 100)
      expect(world.pets.get(702)?.areaId).toBe(131)
      expect(world.pets.get(702)?.lifePct).toBe(37)
      expect(world.merc?.areaId).toBe(131)
      expect(world.merc?.lifePct).toBe(37)
      expect(mercUnit.stats.has(6)).toBe(true)
      expect(mercUnit.stats.get(6)).toBe(expectedHp)
      expect(world.merc?.stats.get(6)).toBe(expectedHp)
    })

    it('isPlayer=1: ignores missing roster entry, preserves verbatim areaId=0, and does not force partyState=1', () => {
      const world = setupSelfWorld(1)
      world.apply(decodeD2gsS2cPacket(pkt7F(1, 88, 404, 17)))
      expect(world.party.has(404)).toBe(false)

      world.apply(decodeD2gsS2cPacket(pkt5B(2, 3, 'Pala', 50, 0xffff)))
      world.apply(decodeD2gsS2cPacket(pkt59(2, 3, 'Pala', 5105, 5205)))
      const sortBefore = world.rosterSortSeq
      world.apply(decodeD2gsS2cPacket(pkt7F(1, 64, 2, 0)))
      expect(world.party.get(2)?.lifePct).toBe(64)
      expect(world.party.get(2)?.areaId).toBe(0) // verbatim 0, NOT fallback to world.areaId=2
      expect(world.party.get(2)?.partyState).toBe(0) // NOT forced to 1
      expect(world.rosterSortSeq).toBe(sortBefore + 1) // 0x6fb5d84d -> 0x6fb4da70
    })
  })

  describe('S2C 0x81 AssignMerc / generic pet assign (D2Client 0x6FB5EBA0 -> 0x6FAD1D60)', () => {
    it('kind!=7 updates _pets with {arg0, arg1, arg2=0} without clobbering _merc or clearing merc equipment', () => {
      const world = setupSelfWorld(1)
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 801, classId: 338, x: 5110, y: 5210, mode: 12, lifePct: 0, flags: 0x10000 },
      })
      const ownMercUnit = world.getUnit('monster', 801)!
      // Assign own hireling (kind=7, nameId=0x0421 -> remapped to 0x2B0D "Jarulf")
      world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 1, 801, 0x12345678, 0x00ff0421)))
      expect(world.merc?.mercId).toBe(801)
      expect(world.isOwnRosterMercUnitId(801)).toBe(true)
      expect(ownMercUnit.name).toBe(resolveHirelingName(338, 0x0421, 'ENG'))
      expect(ownMercUnit.nameZh).toBe(resolveHirelingName(338, 0x0421, 'CHI'))
      expect(ownMercUnit.nameSeed).toBe(0x12345678)
      expect(ownMercUnit.dead).toBe(false)
      expect(ownMercUnit.mode).toBe(1) // D2Common.#11090(unit, 1)
      expect(ownMercUnit.flags & 0x10000).toBe(0)
      expect(ownMercUnit.flags & 0x207).toBe(0x207)
      expect(world.pets.get(801)?.arg0).toBe(0x12345678)
      expect(world.pets.get(801)?.arg1).toBe(0x00ff0421)
      expect(world.pets.get(801)?.arg2).toBe(0)

      // Equip an item on local merc
      world.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'merc',
        item: makeItem({ id: 5001, code: 'vou', bodyLoc: 4, equippedSlot: 4, ownerType: 1, ownerId: 801, container: 'merc' }),
      })
      expect(world.containers.merc.has(5001)).toBe(true)

      // Receive 0x81 with kind=3 (non-merc pet): MUST NOT touch _merc or clear merc equipment!
      world.apply(decodeD2gsS2cPacket(pkt81(3, 291, 1, 802, 0xaaaaaaaa, 0xbbbbcccc)))
      expect(world.merc?.mercId).toBe(801)
      expect(world.containers.merc.has(5001)).toBe(true)
      expect(world.pets.get(802)).toMatchObject({
        unitId: 802,
        ownerId: 1,
        petType: 3,
        classId: 291,
        arg0: 0xaaaaaaaa,
        arg1: 0xbbbbcccc,
        arg2: 0,
      })

      // Receive 0x81 with kind=7 for teammate (ownerId=2): registers in _pets & updates teammate merc unit,
      // while leaving local _merc and merc equipment completely untouched!
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 803, classId: 271, x: 5120, y: 5220, mode: 12, lifePct: 0, flags: 0x10000 },
      })
      const peerMercUnit = world.getUnit('monster', 803)!
      world.apply(decodeD2gsS2cPacket(pkt81(7, 271, 2, 803, 0x7777, 0x00010005)))
      expect(world.merc?.mercId).toBe(801)
      expect(world.containers.merc.has(5001)).toBe(true)
      expect(world.isOwnRosterMercUnitId(803)).toBe(false)
      expect(world.pets.get(803)).toMatchObject({
        unitId: 803,
        ownerId: 2,
        petType: 7,
        classId: 271,
        arg0: 0x7777,
        arg1: 0x00010005,
        nameId: 5,
      })
      expect(peerMercUnit.name).toBe(resolveHirelingName(271, 5, 'ENG'))
      expect(peerMercUnit.mode).toBe(1)
      expect(peerMercUnit.dead).toBe(false)
    })

    it('strict selfId !== 0: wire 0x81 before selfId is established populates _pets without hijacking _merc', () => {
      const world = new ClientWorld()
      expect(world.selfId).toBe(0)
      world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 2, 910, 1, 5)))
      expect(world.merc).toBeNull()
      expect(world.pets.get(910)?.ownerId).toBe(2)
    })
  })

  describe('S2C 0x8B PlayerPartyRelation (D2Client 0x6FB5D800)', () => {
    it('drops missing roster entries, writes full unclamped u8 partyState, and state=4 NEVER sets lootPermit', () => {
      const world = setupSelfWorld(1)
      world.apply(decodeD2gsS2cPacket(pkt8B(777, 1)))
      expect(world.party.has(777)).toBe(false)

      world.apply(decodeD2gsS2cPacket(pkt5B(2, 0, 'Ama', 25, 0xffff)))
      world.apply(decodeD2gsS2cPacket(pkt8B(2, 4))) // invited: bit 0x04 must NOT pollute lootPermit!
      expect(world.party.get(2)?.partyState).toBe(4)
      expect(world.party.get(2)?.lootPermit).toBe(false)
      expect(world.party.get(2)?.squelched).toBe(false)
      expect(world.party.get(2)?.hostile).toBe(false)

      // Values > 4 are stored verbatim without clamping.
      world.apply(decodeD2gsS2cPacket(pkt8B(2, 0x09)))
      expect(world.party.get(2)?.partyState).toBe(9)
      expect(world.party.get(2)?.lootPermit).toBe(false)
      expect(world.party.get(2)?.hostile).toBe(false)
    })
  })

  describe('S2C 0x8C RelationshipUpdate (D2Client 0x6FB5D7B0 -> 0x6FAFFE20/0x6FAFFD10/0x6FAD1BF0)', () => {
    it('stores directed graph edges without collapsing, uses exact 0x01/0x04/0x08 bits, ignores missing/self edges, and refreshes skeletons 363/364', () => {
      const world = setupSelfWorld(1, 'Hero', 1)
      // Unknown src -> no phantom roster entry
      world.apply(decodeD2gsS2cPacket(pkt8C(999, 1, 0x0f)))
      expect(world.party.has(999)).toBe(false)
      expect(world.getPlayerRelationFlags(999, 1)).toBe(0)

      world.apply(decodeD2gsS2cPacket(pkt5B(2, 2, 'Necro', 50, 0xffff)))
      world.apply(decodeD2gsS2cPacket(pkt5B(3, 4, 'Barb', 60, 0xffff)))

      // Self-edge (1 -> 1) ignored
      world.apply(decodeD2gsS2cPacket(pkt8C(1, 1, 0x0d)))
      expect(world.getPlayerRelationFlags(1, 1)).toBe(0)

      // self -> 2: squelch ONLY (0x04) must set squelched=true, NOT lootPermit!
      world.apply(decodeD2gsS2cPacket(pkt8C(1, 2, 0x04)))
      expect(world.getPlayerRelationFlags(1, 2)).toBe(0x04)
      expect(world.party.get(2)?.squelched).toBe(true)
      expect(world.party.get(2)?.lootPermit).toBe(false)
      expect(world.party.get(2)?.hostile).toBe(false)
      expect(world.isPlayerSquelched(2)).toBe(true)

      // self -> 2: combined loot (0x01) + hostile (0x08) = 0x09 -> lootPermit=true, hostile=true, squelched=false
      world.apply(decodeD2gsS2cPacket(pkt8C(1, 2, 0x09)))
      expect(world.party.get(2)?.lootPermit).toBe(true)
      expect(world.party.get(2)?.hostile).toBe(true)
      expect(world.party.get(2)?.squelched).toBe(false)
      expect(world.isPlayerSquelched(2)).toBe(false)

      // Opposite edge (2 -> 1) and third-party edge (2 -> 3) MUST NOT overwrite (1 -> 2)!
      world.apply(decodeD2gsS2cPacket(pkt8C(2, 1, 0x04)))
      world.apply(decodeD2gsS2cPacket(pkt8C(2, 3, 0x01)))
      expect(world.getPlayerRelationFlags(1, 2)).toBe(0x09)
      expect(world.getPlayerRelationFlags(2, 1)).toBe(0x04)
      expect(world.getPlayerRelationFlags(2, 3)).toBe(0x01)
      expect(world.getPlayerRelationFlags(3, 2)).toBe(0)
      expect(world.party.get(2)?.lootPermit).toBe(true)
      expect(world.party.get(2)?.hostile).toBe(true)
      expect(world.party.get(2)?.squelched).toBe(false)

      // 0x6FAD1BF0: skeleton (363) & necromage (364) owned by 2 refresh ONLY when otherId === selfId;
      // non-skeleton golem (291) is untouched.
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1001, classId: 363, x: 5110, y: 5210, mode: 1 } })
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1002, classId: 364, x: 5112, y: 5210, mode: 1 } })
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1003, classId: 291, x: 5114, y: 5210, mode: 1 } })
      world.apply(decodeD2gsS2cPacket(pkt81(1, 363, 2, 1001, 0, 0)))
      world.apply(decodeD2gsS2cPacket(pkt81(2, 364, 2, 1002, 0, 0)))
      world.apply(decodeD2gsS2cPacket(pkt81(3, 291, 2, 1003, 0, 0)))

      // 2 -> 3 hostile must NOT trigger skeleton refresh for self=1
      const refreshSeq0 = world.petHostilityRefreshSeq
      world.apply(decodeD2gsS2cPacket(pkt8C(2, 3, 0x08)))
      expect(world.petHostilityRefreshSeq).toBe(refreshSeq0)

      // 2 -> 1 hostile triggers 0x6FAD1BF0(2) -> drawFriendly=0 on 363 & 364, untouched on 291
      world.apply(decodeD2gsS2cPacket(pkt8C(2, 1, 0x08)))
      expect(world.petHostilityRefreshSeq).toBe(refreshSeq0 + 1)
      expect(world.getUnit('monster', 1001)?.petDrawFriendly).toBe(0)
      expect(world.getUnit('monster', 1002)?.petDrawFriendly).toBe(0)
      expect(world.getUnit('monster', 1001)?.petHostile).toBe(true)
      expect(world.getUnit('monster', 1003)?.petDrawFriendly).toBeUndefined()

      // 2 -> 1 clear hostility -> drawFriendly=1
      world.apply(decodeD2gsS2cPacket(pkt8C(2, 1, 0x00)))
      expect(world.getUnit('monster', 1001)?.petDrawFriendly).toBe(1)
      expect(world.getUnit('monster', 1002)?.petDrawFriendly).toBe(1)
      expect(world.getUnit('monster', 1001)?.petHostile).toBe(false)

      // Subsequent 0x5B / 0x8D / 0x90 updates must preserve outgoing 0x8C hostile === true
      expect(world.party.get(2)?.hostile).toBe(true)
      world.apply(decodeD2gsS2cPacket(pkt5B(2, 2, 'Necro', 51, 0xffff)))
      expect(world.party.get(2)?.hostile).toBe(true)
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x8d, ...u32(2), ...u16(2)])))
      expect(world.party.get(2)?.hostile).toBe(true)
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x90, ...u32(2), ...u32(5100), ...u32(5200)])))
      expect(world.party.get(2)?.hostile).toBe(true)
      expect(world.party.get(2)?.lootPermit).toBe(true)

      // 0x5C PlayerLeftGame removes departing player from squelch sets and directed relation graph
      world.apply(decodeD2gsS2cPacket(pkt8C(1, 3, 0x04)))
      expect(world.isPlayerSquelched(3)).toBe(true)
      expect(world.isPlayerSquelched('Barb')).toBe(true)
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x5c, ...u32(3)])))
      expect(world.party.has(3)).toBe(false)
      expect(world.isPlayerSquelched(3)).toBe(false)
      expect(world.isPlayerSquelched('Barb')).toBe(false)
      expect(world.getPlayerRelationFlags(1, 3)).toBe(0)
    })
  })
})

describe('Wave C3 L2/L3 parity — #2132 s2c-session-lifecycle', () => {
  describe('S2C 0x0B GameHandshake (D2Client 0x6FB5D6E0)', () => {
    it('drops on unknown unit without creating a phantom, zeroes direction, preserves mode, and transfers control including non-player types', () => {
      const world = new ClientWorld()
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2, objectSeed: 1 })

      // Miss -> no phantom unit, selfId stays 0
      world.apply(decodeD2gsS2cPacket(pkt0B(0, 42)))
      expect(world.getUnit('player', 42)).toBeUndefined()
      expect(world.selfId).toBe(0)
      expect(world.controlledUnit).toBeNull()

      // Create player 1 in mode=3 (RUN) with direction=24; 0x0B attaches, clears dir->0, preserves mode=3!
      world.apply(decodeD2gsS2cPacket(pkt59(1, 1, 'Sorc', 5100, 5200)))
      const p1 = world.getUnit('player', 1)!
      p1.mode = 3
      p1.setDirection(24)
      world.apply(decodeD2gsS2cPacket(pkt0B(0, 1)))
      expect(world.selfId).toBe(1)
      expect(world.controlledUnit).toEqual({ unitType: 'player', id: 1 })
      expect(world.controlledUnitClassId).toBe(1)
      expect(p1.direction).toBe(0)
      expect(p1.mode).toBe(3) // NOT reset to 1/5!

      // Control transfer to another existing player even when selfId !== 0
      world.apply(decodeD2gsS2cPacket(pkt59(2, 4, 'Barb', 5300, 5400)))
      const p2 = world.getUnit('player', 2)!
      p2.mode = 7 // PLRMODE_ATTACK1
      p2.setDirection(48)
      world.apply(decodeD2gsS2cPacket(pkt0B(0, 2)))
      expect(world.selfId).toBe(2)
      expect(world.controlledUnit).toEqual({ unitType: 'player', id: 2 })
      expect(world.controlledUnitClassId).toBe(4)
      expect(world.self.name).toBe('Barb')
      expect(world.self.charClass).toBe(4)
      expect(p2.direction).toBe(0)
      expect(p2.mode).toBe(7)

      // Control transfer to a non-player unit (monster)
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 300, classId: 243 /* diablo */, x: 5310, y: 5410, mode: 4, direction: 16 },
      })
      const mon = world.getUnit('monster', 300)!
      world.apply(decodeD2gsS2cPacket(pkt0B(1, 300)))
      expect(world.selfId).toBe(300)
      expect(world.controlledUnit).toEqual({ unitType: 'monster', id: 300 })
      expect(world.controlledUnitClassId).toBe(243)
      expect(world.self.charClass).toBe(4) // non-player does not corrupt player class
      expect(mon.direction).toBe(0)
      expect(mon.mode).toBe(4)

      // Missing unit transfer leaves existing controlled unit intact
      world.apply(decodeD2gsS2cPacket(pkt0B(0, 9999)))
      expect(world.selfId).toBe(300)
      expect(world.getUnit('player', 9999)).toBeUndefined()
    })
  })

  describe('S2C 0x5A EventMessages (D2Client 0x6FB5D6B0 -> 0x6FB2DFB0)', () => {
    it('resolves event 0x06 killers for player, monster, SuperUnique, object, exploding barrel (0x0B -> 0x0C98), and unknown fallback', () => {
      const world = setupSelfWorld(1, 'Hero', 1)
      world.lang = 'ENG'

      // subType=0 (player)
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 2, subType: 0, name1: 'Hero', name2: 'PKer' })))
      expect(world.messageLogEntries.at(-1)?.text).toBe('Hero was slain by PKer')
      expect(world.messageLogEntries.at(-1)?.color).toBe(2)

      // subType=1, pkt[0x18]=0 (normal monster from MonStats[arg]: hcIdx=156 Andariel)
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 4, subType: 1, arg: 156, name1: 'Hero', name2Word: 0 })))
      expect(world.messageLogEntries.at(-1)?.formattedEn).toBe('Hero was slain by Andariel')
      expect(world.messageLogEntries.at(-1)?.formattedZh).toContain('安達利爾')

      // subType=1, pkt[0x18]!=0 (SuperUnique from SuperUniques[u16@0x18]: hcIdx=3 Rakanishu)
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 4, subType: 1, arg: 0, name1: 'Hero', name2Word: 3 })))
      expect(world.messageLogEntries.at(-1)?.formattedEn).toBe('Hero was slain by Rakanishu')
      expect(world.messageLogEntries.at(-1)?.formattedZh).toContain('拉卡尼休')

      // subType=1, OOB non-ASCII SuperUnique u16 -> falls back cleanly to TBL 0x0E41 (" was slain.")
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 4, subType: 1, arg: 0, name1: 'Hero', name2Word: 0x01fe })))
      expect(world.messageLogEntries.at(-1)?.formattedEn).toBe('Hero was slain.')

      // subType=2, arg=0x0B -> TBL 0x0C98 ("an Exploding Barrel" / "爆炸木桶")
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 1, subType: 2, arg: 0x0b, name1: 'Hero' })))
      expect(world.messageLogEntries.at(-1)?.formattedEn).toBe('Hero was slain by an Exploding Barrel')
      expect(world.messageLogEntries.at(-1)?.formattedZh).toBe('Hero死亡，殺死他的是爆炸木桶')

      // subType=2, non-0x0B valid object (arg=39 = Fire / Brazier or arg=1 = Casket -> valid Objects.txt name)
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 1, subType: 2, arg: 1, name1: 'Hero' })))
      expect(world.messageLogEntries.at(-1)?.formattedEn).toMatch(/^Hero was slain by .+/)

      // subType=2, OOB object -> " was slain."
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x06, color: 1, subType: 2, arg: 99999, name1: 'Hero' })))
      expect(world.messageLogEntries.at(-1)?.formattedEn).toBe('Hero was slain.')
    })

    it('preserves wire color verbatim, handles 0x0B via TBL 0x069B, suppresses silent events (0x0C, 0x0E, >0x12, self-join 0x02), and uses roster displayName + squelch on 0x07', () => {
      const world = setupSelfWorld(1, 'Hero', 1)
      world.lang = 'ENG'

      // Self-join 0x02 suppressed (0x6FB2E148..0x6FB2E18B)
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x02, color: 4, name1: 'Hero', name2: 'acc' })))
      // Silent events 0x0C, 0x0E, >0x12 push ZERO chat rows
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x0c, color: 4, name1: 'Ghost', name2: 'X' })))
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x0e, color: 4, name1: 'Ghost', name2: 'Y' })))
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x13, color: 4, name1: 'Ghost' })))
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0xff, color: 4, name1: 'Ghost' })))
      // Invalid 0x07 subType (0 or 12) suppressed
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x07, color: 4, arg: 1, subType: 0 })))
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x07, color: 4, arg: 1, subType: 12 })))
      expect(world.messageLogEntries).toHaveLength(0)

      // Wire color preserved verbatim (no forced color=4 on 0x00..0x03 or 0x11..0x12!)
      expect(formatEventPacket0x5A({ eventType: 0x00, color: 9, name1: 'A' }, 'ENG').color).toBe(9)
      expect(formatEventPacket0x5A({ eventType: 0x02, color: 7, name1: 'Other' }, 'ENG').color).toBe(7)
      expect(formatEventPacket0x5A({ eventType: 0x11, color: 0, arg: 5 }, 'ENG').color).toBe(0)
      expect(formatEventPacket0x5A({ eventType: 0x12, color: 3 }, 'ENG').color).toBe(3)

      // Event 0x0B formats TBL 0x069B (string#1691 = 33 spaces in v1.13c MPQ), NEVER 'Event 0xb'
      const ev0b = formatEventPacket0x5A({ eventType: 0x0b, color: 5, name1: 'Guildy' }, 'ENG')
      expect(ev0b.color).toBe(5)
      expect(ev0b.text).not.toContain('Event 0xb')
      expect(ev0b.text).toBe('                                 ')

      // Event 0x07 uses roster+0x66 displayName ('Bob {GG}'), suppresses non-hostility when squelched (0x04),
      // and still delivers hostility (subType=3) with sound 0x10!
      world.apply(decodeD2gsS2cPacket(pkt5B(2, 3, 'Bob', 45, 0xffff, 'GG')))
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x07, color: 4, arg: 2, subType: 5 })))
      expect(world.messageLogEntries.at(-1)?.text).toContain('Bob {GG}')

      const beforeSquelchCount = world.messageLogEntries.length
      world.apply(decodeD2gsS2cPacket(pkt8C(1, 2, 0x04))) // squelch Bob
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x07, color: 4, arg: 2, subType: 5 }))) // invite suppressed
      expect(world.messageLogEntries).toHaveLength(beforeSquelchCount)

      world.drainWorldSoundRequests()
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x07, color: 1, arg: 2, subType: 3 }))) // hostile bypasses squelch
      expect(world.messageLogEntries).toHaveLength(beforeSquelchCount + 1)
      expect(world.messageLogEntries.at(-1)?.text).toContain('Bob {GG}')
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 0x10)).toBe(true)
    })

    it('event 0x12 ("Diablo Walks the Earth") triggers D2Common.#10358 eclipse (5, 0, true) in both ClientWorld and OnlineSession', () => {
      const world = setupSelfWorld(1)
      world.apply(decodeD2gsS2cPacket(pkt5A({ eventType: 0x12, color: 4 })))
      expect(world.environmentState).toEqual({ cycleIndex: 5, ticks: 0, eclipse: true })
      expect(world.screenShake.active).toBe(true)
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 0x1220)).toBe(true)

      // OnlineSession wires host.environmentValue.initialize(levelId, 5, 0, true) when clientActLoaded
      const session = new OnlineSession()
      session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 0x1234, areaId: 1, objectSeed: 1 })
      session.handleServerEvent(decodeD2gsS2cPacket(pkt59(1, 1, 'Hero', 5090, 5050)))
      session.handleServerEvent(decodeD2gsS2cPacket(pkt0B(0, 1)))
      session.handleServerEvent(decodeD2gsS2cPacket(pkt5A({ eventType: 0x12, color: 4 })))
      expect(session.environment.cycleIndex).toBe(5)
      // D2Common.#10358 snaps ticks to ECLIPSE_ENV_CYCLES[5].ticksBegin * rate (= 30720) when eclipse=true.
      expect(session.environment.ticks).toBe(30720)
      expect(session.environment.eclipse).toBe(true)
    })
  })

  describe('S2C 0xB3 SaveChunk reassembly (D2Client 0x6FB5CD70)', () => {
    it('reassembles multi-chunk .d2s with pkt[2]=1 first + pkt[2]=0 continuation, restarts on mid-stream pkt[2]=1, validates header, and frees buffer', () => {
      const world = new ClientWorld()

      // Build a 0x150-byte valid v1.13c .d2s header (magic=0xAA55AA55, version=0x60)
      const fullSave = new Uint8Array(0x150)
      const dv = new DataView(fullSave.buffer)
      dv.setUint32(0, 0xaa55aa55, true)
      dv.setUint32(4, 0x60, true)
      for (let i = 8; i < fullSave.length; i++) fullSave[i] = (i * 31) & 0xff

      // Partial transfer that gets interrupted by a new first chunk (pkt[2] = 1)
      world.apply(decodeD2gsS2cPacket(pktB3(1, 200, new Uint8Array([1, 2, 3, 4]))))
      expect(world.saveChunkState).toMatchObject({
        inProgress: true,
        offset: 4,
        totalSize: 200,
        completedSeq: 0,
      })

      // Restart with new first chunk (pkt[2] = 1) -> frees prior buffer and resets offset
      const part1 = fullSave.subarray(0, 200)
      const part2 = fullSave.subarray(200)
      world.apply(decodeD2gsS2cPacket(pktB3(1, fullSave.length, part1)))
      expect(world.saveChunkState).toMatchObject({
        inProgress: true,
        offset: 200,
        totalSize: fullSave.length,
        completedSeq: 0,
      })

      // Append continuation chunk (pkt[2] = 0) -> completes save and releases active buffer
      world.apply(decodeD2gsS2cPacket(pktB3(0, fullSave.length, part2)))
      expect(world.saveChunkState).toEqual({
        inProgress: false,
        offset: 0,
        totalSize: 0,
        completedSeq: 1,
        lastCompletedSize: fullSave.length,
        lastCompletedValidD2s: true,
      })
      expect(world.lastCompletedSave).not.toBeNull()
      expect(Array.from(world.lastCompletedSave!)).toEqual(Array.from(fullSave))

      // Non-d2s payload still reassembles and clears buffer, with lastCompletedValidD2s=false
      const small = Uint8Array.from([0xde, 0xad, 0xbe, 0xef])
      world.apply(decodeD2gsS2cPacket(pktB3(0, 4, small))) // null buf allocates even when pkt[2]==0 (0x6fb5cd7a)
      expect(world.saveChunkState).toMatchObject({
        inProgress: false,
        completedSeq: 2,
        lastCompletedSize: 4,
        lastCompletedValidD2s: false,
      })

      // Shrinking totalSize on continuation commits & validates 0..offset (D2Client 0x6FB5C55C reads [0x6fbcbbd0]):
      // allocate 0x200 bytes on chunk 1 (0x80B), finish at offset=0x100 with totalSize=0x100 -> rejected (< 0x14F for v0x60)
      const truncHeader = new Uint8Array(0x80)
      const tdv = new DataView(truncHeader.buffer)
      tdv.setUint32(0, 0xaa55aa55, true)
      tdv.setUint32(4, 0x60, true)
      const truncTail = new Uint8Array(0x80).fill(0x42)
      world.apply(decodeD2gsS2cPacket(pktB3(1, 0x200, truncHeader)))
      world.apply(decodeD2gsS2cPacket(pktB3(0, 0x100, truncTail)))
      expect(world.saveChunkState).toEqual({
        inProgress: false,
        offset: 0,
        totalSize: 0,
        completedSeq: 3,
        lastCompletedSize: 0x100,
        lastCompletedValidD2s: false,
      })
      expect(world.lastCompletedSave?.byteLength).toBe(0x100)
      expect(world.lastCompletedSave?.[0x80]).toBe(0x42)
    })
  })
})
