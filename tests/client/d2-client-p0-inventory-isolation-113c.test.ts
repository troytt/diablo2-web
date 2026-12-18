/**
 * Permanent v1.13c parity regression tests for Phase 2 Client D2 P0 Class 2 defects
 * (multiplayer inventory isolation, merc cursor hijack, and shop cross-container deletion)
 * + full S2C 0x9C / 0x9D action sweep:
 * - #2167: CLI-S1-D2CLIENT-0x6FB36540-01 (0x9D 0x06 remote merc gear overwrite, #10332 wclass enum, socket cleanup)
 *          & CLI-S1-D2CLIENT-0x6FB35ED0-01 (0x9D 0x08 merc unequip cursor hijack, NOEQUIP 0x4000 clear, slot 4/5 clear)
 * - #2168: CLI-S1-D2CLIENT-0x6FB34080-01 (0x9C 0x0B/0x0C shop-membership, shop-open, & storePage != 0 gates)
 * - Full sweep: 0x05, 0x07, 0x09, 0x0A, 0x0F, 0x11, 0x12, 0x13, 0x14, 0x16, 0x17, tradePartner, clearShop
 */

import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { ClientInventoryManager, resolveWeaponClassEnum10332 } from '../../src/client/world/inventory.ts'
import {
  decodeD2gsItemPacket,
  decodeD2gsS2cPacket,
  ITEM_FLAG_IDENTIFIED,
  ProtocolError,
  resolveItemContainer,
  type ItemData,
} from '../../src/netproto/index.ts'
import { getDefault113cItemDataTables } from '../../src/netproto/d2gs/tables/item-tables-113c.ts'
import { replayD2CapText } from '../../tools/netproto-replay.ts'

function fromHex(s: string): Uint8Array {
  return Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)))
}

function makeItem(overrides: Partial<ItemData> & { id: number }): ItemData {
  const rawFlags = overrides.rawFlags ?? ITEM_FLAG_IDENTIFIED
  return {
    itemId: overrides.id,
    opcode: 0x9d,
    action: 0x06,
    category: 0x00,
    code: 'ssd',
    rawCode: 'ssd ',
    version: 101,
    location: 1,
    storePage: 1,
    bodyLoc: 0,
    equippedSlot: 0,
    x: 0,
    y: 0,
    gridX: 0,
    gridY: 0,
    worldX: 0,
    worldY: 0,
    container: 'equipment',
    rawFlags,
    flags: rawFlags,
    compact: false,
    simple: false,
    identified: (rawFlags & ITEM_FLAG_IDENTIFIED) !== 0,
    equipped: false,
    inSocket: false,
    broken: false,
    socketed: false,
    newItem: false,
    isEar: false,
    starterItem: false,
    ethereal: false,
    personalized: false,
    runeword: false,
    quality: 2,
    level: 1,
    ilvl: 1,
    invWidth: 1,
    invHeight: 2,
    totalSockets: 0,
    usedSockets: 0,
    socketedChildCount: 0,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...overrides,
  } as ItemData
}

function makeWorldWithPlayer(withMercId?: number): ClientWorld {
  const world = new ClientWorld()
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 0, id: 1, classId: 1, name: 'Self', x: 5000, y: 5000, mode: 5 },
    isSelf: true,
  })
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 0, id: 2, classId: 4, name: 'Other', x: 5005, y: 5005, mode: 5 },
  })
  if (withMercId !== undefined) {
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: withMercId, classId: 338, x: 5002, y: 5002, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'Merc',
      kind: 'assign',
      source: 0x81,
      ownerId: 1,
      mercId: withMercId,
      classId: 338,
      nameId: 1,
      seed: 0x1111,
    })
  }
  return world
}

describe('#2167 (0x6FB36540): 0x9D 0x06 remote merc isolation, #10332 wclass enum, & socket cleanup', () => {
  it('isolates remote merc 0x9D 0x06 into remoteEquipmentByMercId when local player has a different merc', () => {
    const world = makeWorldWithPlayer(100)
    // Assign local merc weapon #1 (with socketed gem #1001) in slot 4
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: makeItem({ id: 1, code: 'vou', ownerType: 1, ownerId: 100, bodyLoc: 4, equippedSlot: 4, container: 'merc' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x13,
      container: 'socket',
      item: makeItem({ id: 1001, code: 'r01', ownerType: 4, ownerId: 1, location: 6, inSocket: true, container: 'socket' }),
    })

    // Remote player's merc (ownerId = 200) equips weapon #2 (with socketed child #2001) in slot 4
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: makeItem({ id: 2, code: 'hal', ownerType: 1, ownerId: 200, bodyLoc: 4, equippedSlot: 4, container: 'merc' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x13,
      container: 'socket',
      item: makeItem({ id: 2001, code: 'r02', ownerType: 4, ownerId: 2, location: 6, inSocket: true, container: 'socket' }),
    })

    // Local merc gear & local allById/sockets completely untouched
    expect(world.containers.mercBySlot.get(4)?.id).toBe(1)
    expect(Map.prototype.has.call(world.containers.merc, 2)).toBe(false)
    expect(world.containers.allById.get(1)?.code).toBe('vou')
    expect(world.containers.allById.get(1001)?.code).toBe('r01')
    expect(world.containers.allById.has(2)).toBe(false)
    expect(world.containers.allById.has(2001)).toBe(false)
    expect(world.containers.sockets.has(2)).toBe(false)
    // Remote merc equipment tracked independently
    expect(world.containers.remoteEquipmentByMercId?.get(200)?.get(4)?.id).toBe(2)

    // Remote merc UnitRemove cleans up remoteEquipmentByMercId without disturbing local merc
    world.apply({ type: 'UnitRemove', unitType: 1, id: 200 })
    expect(world.containers.remoteEquipmentByMercId?.has(200)).toBe(false)
    expect(world.containers.mercBySlot.get(4)?.id).toBe(1)

    // Legitimate local merc replacement in slot 4 removes old item #1 AND its socket child #1001
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: makeItem({ id: 3, code: 'pik', ownerType: 1, ownerId: 100, bodyLoc: 4, equippedSlot: 4, container: 'merc' }),
    })
    expect(world.containers.mercBySlot.get(4)?.id).toBe(3)
    expect(world.containers.allById.has(1)).toBe(false)
    expect(world.containers.allById.has(1001)).toBe(false)
    expect(world.containers.sockets.has(1)).toBe(false)
  })

  it('isolates remote merc 0x9D 0x06 when local player has NO mercenary (selfMercId === 0)', () => {
    const world = makeWorldWithPlayer(undefined)
    expect(world.merc).toBeNull()
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({ id: 20, code: 'vou', ownerType: 1, ownerId: 200, bodyLoc: 4, equippedSlot: 4 }),
    })
    expect(world.containers.merc.size).toBe(0)
    expect(world.containers.mercBySlot.size).toBe(0)
    expect(world.containers.allById.has(20)).toBe(false)
    expect(world.containers.remoteEquipmentByMercId?.get(200)?.get(4)?.id).toBe(20)
  })

  it('writes D2Common.#10332 weapon class enum into activeWeaponSlot4/5 and detaches cursor on !(flags & 0x08)', () => {
    expect(resolveWeaponClassEnum10332('sbw')).toBe(1) // bow
    expect(resolveWeaponClassEnum10332('ssd')).toBe(2) // 1hs
    expect(resolveWeaponClassEnum10332('dgr')).toBe(3) // 1ht
    expect(resolveWeaponClassEnum10332('sst')).toBe(4) // stf
    expect(resolveWeaponClassEnum10332('2hs')).toBe(2) // Weapons.txt wclass='1hs' (Barbarian 1h/2h sword)
    expect(resolveWeaponClassEnum10332('spr')).toBe(6) // 2ht
    expect(resolveWeaponClassEnum10332('lxb')).toBe(7) // xbw
    expect(resolveWeaponClassEnum10332('ktr')).toBe(12) // ht1
    expect(resolveWeaponClassEnum10332('cap')).toBe(0) // non-weapon

    const world = makeWorldWithPlayer(100)
    world.apply({
      type: 'ItemEvent',
      action: 0x12,
      container: 'cursor',
      item: makeItem({ id: 50, code: 'sbw', ownerType: 0, ownerId: 1, location: 4, container: 'cursor' }),
    })
    expect(world.containers.cursor?.id).toBe(50)

    // Equip bow into slot 4 with flags lacking 0x08 -> activeWeaponSlot4 = 1, cursor detached
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({ id: 50, code: 'sbw', ownerType: 0, ownerId: 1, bodyLoc: 4, rawFlags: ITEM_FLAG_IDENTIFIED }),
    })
    expect(world.containers.activeWeaponSlot4).toBe(1)
    expect(world.containers.cursor).toBeNull()

    // Equip claw in slot 5 with flag 0x08 set while holding cursor item 51 -> preserves cursor
    world.apply({
      type: 'ItemEvent',
      action: 0x12,
      container: 'cursor',
      item: makeItem({ id: 51, code: 'rin', ownerType: 0, ownerId: 1, location: 4, container: 'cursor' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({ id: 52, code: 'ktr', ownerType: 0, ownerId: 1, bodyLoc: 5, rawFlags: ITEM_FLAG_IDENTIFIED | 0x08 }),
    })
    expect(world.containers.activeWeaponSlot5).toBe(12)
    expect(world.containers.cursor?.id).toBe(51)
  })
})

describe('#2167 (0x6FB35ED0): 0x9D 0x08 cursor isolation & full 0x9C/0x9D action sweep', () => {
  it('never hijacks local cursor on local merc, remote merc, remote player, or non-player 0x08/0x07/0x09/0x11/0x12/0x14/0x16/0x17', () => {
    const world = makeWorldWithPlayer(100)
    // Hold prized item #99 on local cursor
    world.apply({
      type: 'ItemEvent',
      action: 0x12,
      container: 'cursor',
      item: makeItem({ id: 99, code: 'amu', ownerType: 0, ownerId: 1, location: 4, container: 'cursor' }),
    })
    // Local merc equips slot 1 (#101), slot 4 (#104)
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: makeItem({ id: 101, code: 'cap', ownerType: 1, ownerId: 100, bodyLoc: 1, container: 'merc' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: makeItem({ id: 104, code: 'vou', ownerType: 1, ownerId: 100, bodyLoc: 4, container: 'merc' }),
    })
    // Remote merc equips slot 1 (#201) & remote player equips slot 4 (#301)
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: makeItem({ id: 201, code: 'hlm', ownerType: 1, ownerId: 200, bodyLoc: 1, container: 'merc' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({ id: 301, code: 'ssd', ownerType: 0, ownerId: 2, bodyLoc: 4, container: 'equipment' }),
    })

    // 1. Local merc 0x08 unequip clears merc slot 1 WITHOUT stealing cursor #99!
    world.apply({
      type: 'ItemEvent',
      action: 0x08,
      container: 'merc',
      item: makeItem({ id: 101, code: 'cap', ownerType: 1, ownerId: 100, bodyLoc: 1, container: 'merc' }),
    })
    expect(world.containers.mercBySlot.has(1)).toBe(false)
    expect(world.containers.allById.has(101)).toBe(false)
    expect(world.containers.cursor?.id).toBe(99)

    // 2. Remote merc 0x08 unequip removes ONLY from remoteEquipmentByMercId; local merc & cursor intact!
    world.apply({
      type: 'ItemEvent',
      action: 0x08,
      container: 'merc',
      item: makeItem({ id: 201, code: 'hlm', ownerType: 1, ownerId: 200, bodyLoc: 1, container: 'merc' }),
    })
    expect(world.containers.remoteEquipmentByMercId?.has(200)).toBe(false)
    expect(world.containers.mercBySlot.get(4)?.id).toBe(104)
    expect(world.containers.cursor?.id).toBe(99)

    // 3. Remote player 0x08 & object (ownerType=2) 0x08 never touch cursor #99
    world.apply({
      type: 'ItemEvent',
      action: 0x08,
      container: 'equipment',
      item: makeItem({ id: 301, code: 'ssd', ownerType: 0, ownerId: 2, bodyLoc: 4 }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x08,
      container: 'equipment',
      item: makeItem({ id: 401, code: 'ssd', ownerType: 2, ownerId: 77, bodyLoc: 4 }),
    })
    expect(world.containers.remoteEquipmentByPlayerId.has(2)).toBe(false)
    expect(world.containers.cursor?.id).toBe(99)

    // 4. Swept local merc 0x07 (opposite hand), 0x09 (switchout/switchin), 0x12, 0x16, 0x14, 0x17
    world.apply({
      type: 'ItemEvent',
      action: 0x07,
      container: 'merc',
      item: makeItem({ id: 105, code: 'bck', ownerType: 1, ownerId: 100, bodyLoc: 5, container: 'merc' }),
    })
    expect(world.containers.mercBySlot.has(4)).toBe(false)
    expect(world.containers.mercBySlot.get(5)?.id).toBe(105)
    expect(world.containers.allById.has(104)).toBe(false)
    expect(world.containers.cursor?.id).toBe(99)

    world.apply({
      type: 'ItemEvent',
      action: 0x09,
      container: 'merc',
      item: makeItem({ id: 105, code: 'bck', ownerType: 1, ownerId: 100, bodyLoc: 5, rawFlags: 0x90 }), // SWITCHOUT
    })
    expect(world.containers.mercBySlot.has(5)).toBe(false)
    expect(world.containers.cursor?.id).toBe(99)

    for (const act of [0x05, 0x0f, 0x12, 0x16]) {
      world.apply({
        type: 'ItemEvent',
        action: act,
        container: 'cursor',
        item: makeItem({ id: 500 + act, code: 'rin', ownerType: 1, ownerId: 200, location: 4, container: 'cursor' }),
      })
      world.apply({
        type: 'ItemEvent',
        action: act,
        container: 'cursor',
        item: makeItem({ id: 600 + act, code: 'rin', ownerType: 1, ownerId: 100, location: 4, container: 'cursor' }),
      })
      world.apply({
        type: 'ItemEvent',
        action: act,
        container: 'cursor',
        item: makeItem({ id: 700 + act, code: 'rin', ownerType: 0, ownerId: 2, location: 4, container: 'cursor' }),
      })
    }
    expect(world.containers.cursor?.id).toBe(99)

    // 5. Remote merc 0x11/0x14/0x17 cannot delete local merc gear or pollute local inventory
    world.apply({
      type: 'ItemEvent',
      action: 0x14,
      item: makeItem({ id: 106, code: 'qui', ownerType: 1, ownerId: 100, bodyLoc: 3 }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x14,
      item: makeItem({ id: 206, code: 'plt', ownerType: 1, ownerId: 200, bodyLoc: 3 }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x11,
      item: makeItem({ id: 106, code: 'qui', ownerType: 1, ownerId: 200, bodyLoc: 3 }), // remote merc tries local merc's item id!
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x17,
      item: makeItem({ id: 207, code: 'vou', ownerType: 1, ownerId: 200, bodyLoc: 4 }),
    })
    expect(world.containers.mercBySlot.get(3)?.id).toBe(106)
    expect(world.containers.allById.has(106)).toBe(true)
    expect(world.containers.allById.has(206)).toBe(false)
    expect(world.containers.allById.has(207)).toBe(false)
    expect(world.containers.inventory.size).toBe(0)
    expect(world.containers.cursor?.id).toBe(99)

    // 6. Remote merc 0x0A reload without INSOCKET does not clear local cursor or leak into allById
    world.apply({
      type: 'ItemEvent',
      action: 0x0a,
      item: makeItem({ id: 206, code: 'plt', ownerType: 1, ownerId: 200, quantity: 2, rawFlags: ITEM_FLAG_IDENTIFIED }),
    })
    expect(world.containers.cursor?.id).toBe(99)
    expect(world.containers.allById.has(206)).toBe(false)
    expect(world.containers.remoteEquipmentByMercId?.get(200)?.get(3)?.quantity).toBe(2)

    // 7. Remote merc 0x04 / 0x0E cannot populate local inventory/stash/cube/belt
    world.apply({
      type: 'ItemEvent',
      action: 0x04,
      container: 'inventory',
      item: makeItem({ id: 299, code: 'hp1', ownerType: 1, ownerId: 200, location: 0, container: 'inventory' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x0e,
      container: 'belt',
      item: makeItem({ id: 298, code: 'hp1', ownerType: 1, ownerId: 200, location: 2, container: 'belt' }),
    })
    expect(world.containers.inventory.has(299)).toBe(false)
    expect(world.containers.belt.has(298)).toBe(false)
    expect(world.containers.allById.has(299)).toBe(false)
    expect(world.containers.allById.has(298)).toBe(false)
  })

  it('local player 0x9D 0x08 moves item to cursor, clears activeWeaponSlot4/5, clears IFLAG_NOEQUIP (0x4000) & state 0x36', () => {
    const world = makeWorldWithPlayer(100)
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({
        id: 400,
        code: 'ssd',
        ownerType: 0,
        ownerId: 1,
        bodyLoc: 4,
        rawFlags: ITEM_FLAG_IDENTIFIED | 0x4000,
      }),
    })
    expect(world.containers.activeWeaponSlot4).toBe(2)
    const u400 = (world as any).ensureUnit('item', 400)
    u400.states.add(0x36)

    world.apply({
      type: 'ItemEvent',
      action: 0x08,
      container: 'equipment',
      item: makeItem({
        id: 400,
        code: 'ssd',
        ownerType: 0,
        ownerId: 1,
        bodyLoc: 4,
        rawFlags: ITEM_FLAG_IDENTIFIED | 0x4000,
      }),
    })
    expect(world.containers.equipmentBySlot.has(4)).toBe(false)
    expect(world.containers.activeWeaponSlot4).toBe(0)
    expect(world.containers.cursor?.id).toBe(400)
    expect((world.containers.cursor?.rawFlags ?? 0) & 0x4000).toBe(0)
    expect(u400.states.has(0x36)).toBe(false)

    // With IFLAG_DELETED (0x20), deletes without moving to cursor
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({ id: 401, code: 'spr', ownerType: 0, ownerId: 1, bodyLoc: 5, rawFlags: ITEM_FLAG_IDENTIFIED }),
    })
    expect(world.containers.activeWeaponSlot5).toBe(6)
    world.apply({
      type: 'ItemEvent',
      action: 0x08,
      container: 'equipment',
      item: makeItem({ id: 401, code: 'spr', ownerType: 0, ownerId: 1, bodyLoc: 5, rawFlags: ITEM_FLAG_IDENTIFIED | 0x20 }),
    })
    expect(world.containers.activeWeaponSlot5).toBe(0)
    expect(world.containers.cursor).toBeNull()
    expect(world.containers.allById.has(401)).toBe(false)
  })
})

describe('#2168 (0x6FB34080): 0x9C 0x0B/0x0C shop scoping & cross-container delete prevention', () => {
  it('never deletes items from any local player container on 0x0C, rejects closed shop & storePage===0, and removes genuine shop items', () => {
    const world = makeWorldWithPlayer(100)
    // Assign vendor NPC Charsi (#6)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 6, classId: 154, x: 5004, y: 5004, mode: 1, lifePct: 128 },
    })

    // Seed one item + socket child in EVERY local player container
    const placements: Array<{ id: number; action: number; container: ItemData['container']; extra?: Partial<ItemData> }> = [
      { id: 10, action: 0x06, container: 'equipment', extra: { ownerType: 0, ownerId: 1, bodyLoc: 3, location: 1 } },
      { id: 11, action: 0x04, container: 'inventory', extra: { opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 0, storePage: 1 } },
      { id: 12, action: 0x04, container: 'stash', extra: { opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 0, storePage: 5 } },
      { id: 13, action: 0x04, container: 'cube', extra: { opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 0, storePage: 4 } },
      { id: 14, action: 0x0e, container: 'belt', extra: { opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 2, gridX: 0 } },
      { id: 15, action: 0x06, container: 'merc', extra: { ownerType: 1, ownerId: 100, bodyLoc: 1, location: 1 } },
      { id: 16, action: 0x04, container: 'tradeSelf', extra: { opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 0, storePage: 3 } },
      { id: 17, action: 0x12, container: 'cursor', extra: { opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 4 } },
    ]
    for (const p of placements) {
      world.apply({
        type: 'ItemEvent',
        action: p.action,
        container: p.container,
        item: makeItem({ id: p.id, code: 'qui', container: p.container, ...p.extra }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x13,
        container: 'socket',
        item: makeItem({ id: p.id + 1000, code: 'r01', ownerType: 4, ownerId: p.id, location: 6, inSocket: true, container: 'socket' }),
      })
    }

    // Shop CLOSED: 0x0B & 0x0C both ignored
    world.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({ id: 900, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
    })
    expect(world.containers.shop.size).toBe(0)

    // Open shop UI (C2S 0x38 action 1 -> [0x6FBC9721] = 1)
    world.noteOutgoingCommand({ type: 'NpcOpenTrade', npcId: 6 })
    expect(world.npcInteraction.window).toBe('trade')

    // storePage === 0 (bInvPage === 0xFF): 0x0B ignored
    world.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({ id: 901, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 0, container: 'shop' }),
    })
    expect(world.containers.shop.has(901)).toBe(false)

    // Valid 0x0B populates shop
    world.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({ id: 902, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x13,
      container: 'socket',
      item: makeItem({ id: 1902, code: 'r03', ownerType: 4, ownerId: 902, location: 6, inSocket: true, container: 'socket' }),
    })
    expect(world.containers.shop.has(902)).toBe(true)

    // 0x0C with storePage === 0 does NOT remove genuine shop item #902
    world.apply({
      type: 'ItemEvent',
      action: 0x0c,
      container: 'shop',
      item: makeItem({ id: 902, opcode: 0x9c, action: 0x0c, ownerType: undefined, ownerId: undefined, storePage: 0, container: 'shop' }),
    })
    expect(world.containers.shop.has(902)).toBe(true)

    // 0x0C AND 0x0B targeting EVERY local player item ID leave all player items & socket children 100% intact!
    for (const p of placements) {
      world.apply({
        type: 'ItemEvent',
        action: 0x0c,
        container: 'shop',
        item: makeItem({ id: p.id, opcode: 0x9c, action: 0x0c, ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x0b,
        container: 'shop',
        item: makeItem({ id: p.id, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
      })
      expect(world.containers.allById.has(p.id), `player item ${p.id}`).toBe(true)
      expect(world.containers.allById.has(p.id + 1000), `socket child ${p.id + 1000}`).toBe(true)
      expect(world.containers.sockets.get(p.id)?.length, `sockets[${p.id}]`).toBe(1)
      expect(world.containers.shop.has(p.id), `not stolen to shop ${p.id}`).toBe(false)
    }
    expect(world.containers.equipment.has(10)).toBe(true)
    expect(world.containers.inventory.has(11)).toBe(true)
    expect(world.containers.stash.has(12)).toBe(true)
    expect(world.containers.cube.has(13)).toBe(true)
    expect(world.containers.belt.has(14)).toBe(true)
    expect(Map.prototype.has.call(world.containers.merc, 15)).toBe(true)
    expect(world.containers.tradeSelf.has(16)).toBe(true)
    expect(world.containers.cursor?.id).toBe(17)

    // Genuine 0x0C with shop open & storePage=1 removes #902 and its socket child #1902 cleanly
    world.apply({
      type: 'ItemEvent',
      action: 0x0c,
      container: 'shop',
      item: makeItem({ id: 902, opcode: 0x9c, action: 0x0c, ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
    })
    expect(world.containers.shop.has(902)).toBe(false)
    expect(world.containers.allById.has(902)).toBe(false)
    expect(world.containers.allById.has(1902)).toBe(false)

    // Direct ClientInventoryManager test: 0x0C with shopOpen: false preserves shop item
    const inv = new ClientInventoryManager()
    inv.applyItemEvent(
      0x0b,
      makeItem({ id: 950, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 2, container: 'shop' }),
      'shop',
      1,
      { shopOpen: true },
    )
    expect(inv.shop.has(950)).toBe(true)
    inv.applyItemEvent(
      0x0c,
      makeItem({ id: 950, opcode: 0x9c, action: 0x0c, ownerType: undefined, ownerId: undefined, storePage: 2, container: 'shop' }),
      'shop',
      1,
      { shopOpen: false },
    )
    expect(inv.shop.has(950)).toBe(true)
  })

  it('swept container removes: 0x05 RemoveFromContainer, 0x0F RemoveFromBelt, and tradePartner cannot cross-delete unrelated player containers', () => {
    const inv = new ClientInventoryManager()
    inv.setSelfMercId(100)
    // Equip #10 in equipment, #11 in stash, #12 in merc, #13 in belt
    inv.applyItemEvent(0x06, makeItem({ id: 10, code: 'qui', ownerType: 0, ownerId: 1, bodyLoc: 3 }), 'equipment', 1)
    inv.applyItemEvent(0x04, makeItem({ id: 11, opcode: 0x9c, code: 'rin', ownerType: undefined, ownerId: undefined, location: 0, storePage: 5, container: 'stash' }), 'stash', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 12, code: 'cap', ownerType: 1, ownerId: 100, bodyLoc: 1, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x0e, makeItem({ id: 13, opcode: 0x9c, code: 'hp1', ownerType: undefined, ownerId: undefined, location: 2, gridX: 0, container: 'belt' }), 'belt', 1)

    // 0x0F RemoveFromBelt targeting equipment/stash/merc IDs leaves them intact!
    for (const id of [10, 11, 12]) {
      inv.applyItemEvent(0x0f, makeItem({ id, opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 2, rawFlags: 0x20 }), 'belt', 1)
    }
    expect(inv.equipment.has(10)).toBe(true)
    expect(inv.stash.has(11)).toBe(true)
    expect(Map.prototype.has.call(inv.merc, 12)).toBe(true)

    // 0x0F on genuine belt item #13 removes it cleanly
    inv.applyItemEvent(0x0f, makeItem({ id: 13, opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 2, rawFlags: 0x20 }), 'belt', 1)
    expect(inv.belt.has(13)).toBe(false)
    expect(inv.allById.has(13)).toBe(false)

    // 0x05 targeting tradePartner cannot delete local stash item #11 or equipped #10 or merc #12
    for (const id of [10, 11, 12]) {
      inv.applyItemEvent(0x05, makeItem({ id, opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, rawFlags: 0x20 }), 'tradePartner', 1)
    }
    expect(inv.equipment.has(10)).toBe(true)
    expect(inv.stash.has(11)).toBe(true)
    expect(Map.prototype.has.call(inv.merc, 12)).toBe(true)

    // 0x05 (local player) targeting equipment #10 or merc #12 leaves them intact
    inv.applyItemEvent(0x05, makeItem({ id: 10, ownerType: 0, ownerId: 1, location: 0, rawFlags: 0x20 }), 'inventory', 1)
    inv.applyItemEvent(0x05, makeItem({ id: 12, ownerType: 0, ownerId: 1, location: 0, rawFlags: 0x20 }), 'inventory', 1)
    expect(inv.equipment.has(10)).toBe(true)
    expect(Map.prototype.has.call(inv.merc, 12)).toBe(true)

    // 0x04 tradePartner colliding with local stash item #11 does not steal it
    inv.applyItemEvent(0x04, makeItem({ id: 11, opcode: 0x9c, ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'trade' }), 'trade', 1)
    expect(inv.stash.has(11)).toBe(true)
    expect(inv.tradePartner.has(11)).toBe(false)
  })

  it('U2: promotes pre-0x81 and pre-0x7A merc gear (+ 0x13 socket children) on setSelfMercId and drains remote map on UnitRemove / 0x92', () => {
    // 0x81 ordering: 0x9D 0x06 + 0x13 before 0x81 AssignMerc
    const w = makeWorldWithPlayer()
    w.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 50, classId: 338, x: 5002, y: 5002, mode: 1, lifePct: 128 } })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 1004, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 7701, code: 'spr', ownerType: 1, ownerId: 50, bodyLoc: 4, container: 'merc' }) })
    w.apply({ type: 'ItemEvent', action: 0x13, container: 'socket', item: makeItem({ id: 7702, action: 0x13, code: 'r01', ownerType: 4, ownerId: 7701, location: 6, container: 'socket', inSocket: true }) })
    // Also a colliding item ID on slot 1 must not clobber local player's sword #1004 during promotion
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 1004, code: 'cap', ownerType: 1, ownerId: 50, bodyLoc: 1, container: 'merc' }) })
    expect(w.containers.merc.size).toBe(0)
    expect(w.containers.remoteEquipmentByMercId?.get(50)?.size).toBe(2)

    w.apply({ type: 'Merc', kind: 'assign', source: 0x81, ownerId: 1, mercId: 50, classId: 338, nameId: 1, seed: 0x2222 })
    expect(w.containers.mercBySlot.get(4)?.id).toBe(7701)
    expect(w.containers.mercBySlot.has(1)).toBe(false)
    expect(w.containers.equipment.get(1004)?.code).toBe('ssd')
    expect(w.containers.sockets.get(7701)?.map((c) => c.id)).toEqual([7702])
    expect(w.containers.allById.get(7702)?.code).toBe('r01')
    expect(w.containers.remoteEquipmentByMercId?.has(50)).toBe(false)

    // UnitRemove drains any stale remote buffer even for own merc id
    ;(w.containers as ClientInventoryManager).remoteEquipmentByMercId.set(
      50,
      new Map([[3, makeItem({ id: 7799, ownerType: 1, ownerId: 50, bodyLoc: 3 })]]),
    )
    w.apply({ type: 'UnitRemove', unitType: 1, id: 50 })
    expect(w.containers.remoteEquipmentByMercId?.has(50)).toBe(false)

    // 0x7A-only ordering (no 0x81) + S2C 0x92 RemoveUnitItems using resolveOwnMercId113c
    const w2 = makeWorldWithPlayer()
    w2.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 55, classId: 338, x: 5002, y: 5002, mode: 1, lifePct: 128 } })
    w2.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 8801, code: 'spr', ownerType: 1, ownerId: 55, bodyLoc: 4, container: 'merc' }) })
    w2.apply(decodeD2gsS2cPacket(fromHex('7a010752010100000037000000')) as any)
    expect(w2.containers.mercBySlot.get(4)?.id).toBe(8801)
    expect(w2.containers.remoteEquipmentByMercId?.has(55)).toBe(false)
    // S2C 0x92 RemoveUnitItems (rawType=1, unitId=55)
    w2.apply(decodeD2gsS2cPacket(fromHex('920137000000')) as any)
    expect(w2.containers.merc.size).toBe(0)
    expect(w2.containers.remoteEquipmentByMercId?.has(55)).toBe(false)
  })

  it('U3: rejects pre-handshake selfId===0 0x9D player packets from hijacking cursor or clearing weapon slots', () => {
    const w = new ClientWorld()
    expect(w.selfId).toBe(0)
    // Exact wire 0x9D 0x08 ownerType=0 ownerId=2 id=9901 location=4 bodyLoc=4
    w.apply(decodeD2gsS2cPacket(fromHex('9d081900ad2600000002000000100020006590003237470602')) as any)
    expect(w.containers.cursor).toBeNull()

    // 0x9D 0x06 then 0x9D 0x08 for ownerId=2 while selfId===0 stays isolated in remoteEquipmentByPlayerId
    ;(w.containers as ClientInventoryManager).activeWeaponSlot4 = 2
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 60, ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
    expect(w.containers.remoteEquipmentByPlayerId.get(2)?.get(4)?.id).toBe(60)
    expect(w.containers.equipment.has(60)).toBe(false)
    w.apply({ type: 'ItemEvent', action: 0x08, container: 'equipment', item: makeItem({ id: 60, action: 0x08, ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
    expect(w.containers.cursor).toBeNull()
    expect(w.containers.remoteEquipmentByPlayerId.has(2)).toBe(false)
    expect(w.containers.activeWeaponSlot4).toBe(2)

    // Synthetic (no opcode) ownerType=0 ownerId=2 while selfId===0 across all cursor-writing actions
    for (const act of [0x01, 0x02, 0x05, 0x08, 0x09, 0x0f, 0x12, 0x16]) {
      w.containers.applyItemEvent(
        act,
        makeItem({ id: 9100 + act, opcode: undefined as any, action: act, ownerType: 0, ownerId: 2, location: 4, bodyLoc: 4, container: 'cursor' }),
        'cursor',
        0,
      )
    }
    expect(w.containers.cursor).toBeNull()
  })

  it('U4: blocks cross-container deletion from wire 0x9D loc=3/6, remote 0x9D 0x13 (incl. shadowed parent), 0x9C 0x0B loc=6 storePage=0, and non-local 0x0A', () => {
    const w = makeWorldWithPlayer(50)
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 1004, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    w.apply({ type: 'ItemEvent', action: 0x13, container: 'socket', item: makeItem({ id: 1104, action: 0x13, code: 'r02', ownerType: 4, ownerId: 1004, location: 6, container: 'socket', inSocket: true }) })
    w.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: makeItem({ id: 1010, opcode: 0x9c, code: 'qui', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'inventory' }) })
    w.apply({ type: 'ItemEvent', action: 0x12, container: 'cursor', item: makeItem({ id: 1050, opcode: 0x9c, code: 'amu', ownerType: undefined, ownerId: undefined, location: 4, container: 'cursor' }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 9500, code: 'hlm', ownerType: 0, ownerId: 2, bodyLoc: 1 }) })

    // Wire 0x9D 0x06 owner=0/2 loc=3 colliding with cursor 1050
    w.apply(decodeD2gsS2cPacket(fromHex('9d061b001a040000000200000010002000658c0c800c602c0c0e04')) as any)
    // Wire 0x9D 0x13 owner=1/99 loc=6 colliding with equipment 1004
    w.apply(decodeD2gsS2cPacket(fromHex('9d131900ec0300000163000000100020006518002207130302')) as any)
    // Wire 0x9D 0x15 owner=1/99 loc=3 colliding with inventory 1010
    w.apply(decodeD2gsS2cPacket(fromHex('9d151b00f2030000016300000010002000658c0c800c400e260604')) as any)
    // 0x9D 0x06 owner=0/2 loc=6 colliding with equipment 1004
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'socket', item: makeItem({ id: 1004, code: 'HCK', ownerType: 0, ownerId: 2, location: 6, bodyLoc: 4, container: 'socket' }) })
    // 0x9D 0x13 owner=4 parent=9500 (remote player helm) colliding with inventory 1010
    w.apply({ type: 'ItemEvent', action: 0x13, container: 'socket', item: makeItem({ id: 1010, action: 0x13, code: 'HCK', ownerType: 4, ownerId: 9500, location: 6, container: 'socket' }) })
    // Remote merc equips colliding 1004 then 0x9D 0x13 owner=4 parent=1004 child=9600 -> stays in remoteMercSockets
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 1004, code: 'hax', ownerType: 1, ownerId: 99, bodyLoc: 4, container: 'merc' }) })
    w.apply({ type: 'ItemEvent', action: 0x13, container: 'socket', item: makeItem({ id: 9600, action: 0x13, code: 'r03', ownerType: 4, ownerId: 1004, location: 6, container: 'socket' }) })
    // 0x9C 0x0B loc=6 storePage=0 with shop closed colliding with inventory 1010
    w.apply({ type: 'ItemEvent', action: 0x0b, container: 'socket', item: makeItem({ id: 1010, opcode: 0x9c, action: 0x0b, code: 'HCK', ownerType: undefined, ownerId: undefined, location: 6, storePage: 0, container: 'socket' }) })
    // Non-local 0x0A attempts (remote player -> cursor, local merc -> equipment, object -> inventory)
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'cursor', item: makeItem({ id: 1050, action: 0x0a, code: 'HCK', ownerType: 0, ownerId: 2 }) })
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'equipment', item: makeItem({ id: 1004, action: 0x0a, code: 'MCK', ownerType: 1, ownerId: 50 }) })
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'inventory', item: makeItem({ id: 1010, action: 0x0a, code: 'OCK', ownerType: 2, ownerId: 77 }) })

    expect(w.containers.cursor?.id).toBe(1050)
    expect(w.containers.cursor?.code).toBe('amu')
    expect(w.containers.equipment.get(1004)?.code).toBe('ssd')
    expect(w.containers.inventory.get(1010)?.code).toBe('qui')
    expect(w.containers.sockets.get(1004)?.map((c) => c.id)).toEqual([1104])
    expect((w.containers as ClientInventoryManager).remoteMercSockets.get(1004)?.map((c) => c.id)).toEqual([9600])
    expect(w.containers.shop.has(1010)).toBe(false)
    expect(w.containers.ground.has(1050)).toBe(false)
    expect(w.containers.ground.has(1010)).toBe(false)
  })

  it('U5 & R-M1/M2: protects local socket children, clearMerc/embedded sockets, owner-scopes 0x7D/0x47, cleans allById orphans, and zeroes slot4 on 0x17', () => {
    const w = makeWorldWithPlayer(50)
    w.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 99, classId: 338, x: 5004, y: 5004, mode: 1, lifePct: 128, flags: 0x202 } })
    const p1 = w.getUnit('player', 1)!; p1.stats.set(0, 200); w.self.stats.set(0, 200)
    const p2 = w.getUnit('player', 2)!; p2.stats.set(0, 10)
    const rm = w.getUnit('monster', 99)!; rm.stats.set(0, 10); rm.flags |= 0x200

    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 1004, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    w.apply({ type: 'ItemEvent', action: 0x13, container: 'socket', item: makeItem({ id: 1104, action: 0x13, code: 'r02', ownerType: 4, ownerId: 1004, location: 6, container: 'socket', inSocket: true }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 3099, code: 'uit', ownerType: 0, ownerId: 1, bodyLoc: 5 }) })
    w.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: makeItem({ id: 1010, opcode: 0x9c, code: 'qui', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'inventory' }) })

    // Open shop: 0x0B colliding with local socketed rune 1104 & embedded socket child colliding with inv 1010
    w.setReplayShopOpen(true)
    w.apply({ type: 'ItemEvent', action: 0x0b, container: 'shop', item: makeItem({ id: 1104, opcode: 0x9c, action: 0x0b, code: 'hp1', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }) })
    w.apply({ type: 'ItemEvent', action: 0x0c, container: 'shop', item: makeItem({ id: 1104, opcode: 0x9c, action: 0x0c, code: 'hp1', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }) })
    w.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({ id: 8800, opcode: 0x9c, action: 0x0b, code: 'hlm', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop', socketedItems: [makeItem({ id: 1010, code: 'EVS' })] } as any),
    })
    expect(w.containers.shop.has(1104)).toBe(false)
    expect(w.containers.allById.get(1104)?.code).toBe('r02')
    expect(w.containers.allById.get(1010)?.code).toBe('qui')

    // Local merc 0x06 colliding with sword 1004 + clearMerc() preserves player sword & socket child
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 1004, code: 'spr', ownerType: 1, ownerId: 50, bodyLoc: 4, container: 'merc' }) })
    w.containers.clearMerc()
    expect(w.containers.equipment.has(1004)).toBe(true)
    expect(w.containers.allById.get(1004)?.code).toBe('ssd')
    expect(w.containers.sockets.get(1004)?.[0]?.id).toBe(1104)
    expect(w.containers.allById.get(1104)?.code).toBe('r02')

    // Owner-scoped 0x7D (remote merc 99 breaks colliding 1004) & 0x47 (STR=10 remote merc/player vs STR=200 local uit 3099)
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 1004, code: 'ssd', ownerType: 1, ownerId: 99, bodyLoc: 4, container: 'merc' }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 3099, code: 'uit', ownerType: 1, ownerId: 99, bodyLoc: 5, container: 'merc' }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 3099, code: 'uit', ownerType: 0, ownerId: 2, bodyLoc: 5 }) })
    w.apply(decodeD2gsS2cPacket(fromHex('7d0163000000ec0300000001000001000000')) as any)
    w.apply(decodeD2gsS2cPacket(fromHex('470100630000001b0c0000')) as any)
    w.apply(decodeD2gsS2cPacket(fromHex('470000020000001b0c0000')) as any)
    expect((w.containers.equipment.get(1004)!.rawFlags ?? 0) & 0x100).toBe(0)
    expect(w.containers.remoteEquipmentByMercId?.get(99)?.get(4)?.broken).toBe(true)
    expect((w.containers.equipment.get(3099)!.rawFlags ?? 0) & 0x4000).toBe(0)
    expect((w.containers.remoteEquipmentByMercId?.get(99)?.get(5)?.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect((w.containers.remoteEquipmentByPlayerId.get(2)!.get(5)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // R-M1/M2: remote player non-equip doesn't leak allById; 0x06 cursor detach frees unheld cursor item; 0x17 zeroes slot 4
    w.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: makeItem({ id: 9700, ownerType: 0, ownerId: 2, container: 'inventory' }) })
    expect(w.containers.allById.has(9700)).toBe(false)
    w.apply({ type: 'ItemEvent', action: 0x12, container: 'cursor', item: makeItem({ id: 51, opcode: 0x9c, code: 'rin', ownerType: undefined, ownerId: undefined, location: 4, container: 'cursor' }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 52, code: 'sbw', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    expect(w.containers.cursor).toBeNull()
    expect(w.containers.allById.has(51)).toBe(false)
    expect(w.containers.activeWeaponSlot4).toBe(1)
    w.apply({ type: 'ItemEvent', action: 0x17, container: 'equipment', item: makeItem({ id: 52, action: 0x17, code: 'sbw', ownerType: 0, ownerId: 1, bodyLoc: 11, rawFlags: ITEM_FLAG_IDENTIFIED | 0x01 }) })
    expect(w.containers.activeWeaponSlot4).toBe(0)
  })

  it('U6, U7 & U8: equipment-scoped 0x08/0x09, 0x06/0x08 recalcUnitEquipment0x6FB32FE0 + unconditional 0x6FAC62D0, and replay shopOpen 0x0B/0x0C + C2S 0x30', () => {
    const w = makeWorldWithPlayer(50)
    const p1 = w.getUnit('player', 1)!
    const merc = w.getUnit('monster', 50)!

    // U7: 0x06 & 0x08 increment equipmentRecalcSeq and 0x06 resets _cursorTargetState unconditionally even with null cursor
    ;(w as any)._cursorTargetState = { itemId: 42, icon: 3, skillId: 10, mode: 2, state: 2 }
    const wSeq0 = w.equipmentRecalcSeq
    const pSeq0 = p1.equipmentRecalcSeq
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 400, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    expect(w.equipmentRecalcSeq).toBe(wSeq0 + 1)
    expect(p1.equipmentRecalcSeq).toBe(pSeq0 + 1)
    expect((w as any)._cursorTargetState).toEqual({ itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 })

    const mSeq0 = merc.equipmentRecalcSeq
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 401, code: 'spr', ownerType: 1, ownerId: 50, bodyLoc: 4, container: 'merc' }) })
    expect(merc.equipmentRecalcSeq).toBe(mSeq0 + 1)

    // U6: local player 0x08 (deleted & non-deleted) and 0x09 switchout targeting stash item #88 never delete or steal it
    w.apply({ type: 'ItemEvent', action: 0x04, container: 'stash', item: makeItem({ id: 88, opcode: 0x9c, code: 'rin', ownerType: undefined, ownerId: undefined, location: 0, storePage: 5, container: 'stash' }) })
    w.apply({ type: 'ItemEvent', action: 0x08, container: 'equipment', item: makeItem({ id: 88, action: 0x08, code: 'rin', ownerType: 0, ownerId: 1, bodyLoc: 4, rawFlags: 0x30 }) })
    w.apply({ type: 'ItemEvent', action: 0x08, container: 'equipment', item: makeItem({ id: 88, action: 0x08, code: 'rin', ownerType: 0, ownerId: 1, bodyLoc: 4, rawFlags: 0x10 }) })
    w.apply({ type: 'ItemEvent', action: 0x09, container: 'equipment', item: makeItem({ id: 88, action: 0x09, code: 'rin', ownerType: 0, ownerId: 1, bodyLoc: 4, rawFlags: 0x90 }) })
    expect(w.containers.stash.has(88)).toBe(true)
    expect(w.containers.allById.has(88)).toBe(true)
    expect(w.containers.cursor).toBeNull()
    expect(w.containers.activeWeaponSlot4).toBe(2)

    // Genuine local player 0x08 on equipped #400 unequips & bumps equipmentRecalcSeq
    const wSeqBefore08 = w.equipmentRecalcSeq
    const pSeqBefore08 = p1.equipmentRecalcSeq
    w.apply({ type: 'ItemEvent', action: 0x08, container: 'equipment', item: makeItem({ id: 400, action: 0x08, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    expect(w.containers.cursor?.id).toBe(400)
    expect(w.equipmentRecalcSeq).toBe(wSeqBefore08 + 1)
    expect(p1.equipmentRecalcSeq).toBe(pSeqBefore08 + 1)

    // U8: _s2cReplayShopOpen authorizes BOTH 0x0B and 0x0C
    w.setReplayShopOpen(true)
    w.apply({ type: 'ItemEvent', action: 0x0b, container: 'shop', item: makeItem({ id: 900, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 3, container: 'shop' }) })
    expect(w.containers.shop.has(900)).toBe(true)
    w.apply({ type: 'ItemEvent', action: 0x0c, container: 'shop', item: makeItem({ id: 900, opcode: 0x9c, action: 0x0c, ownerType: undefined, ownerId: undefined, storePage: 3, container: 'shop' }) })
    expect(w.containers.shop.has(900)).toBe(false)

    // U8: C2S 0x38 action=1 opens replay shop flag and C2S 0x30 resets it to false
    const c2sOpen = JSON.stringify({ t: 1, conn: 'game', dir: 'c2s', hex: '38010000000600000000000000' })
    const c2sClose = JSON.stringify({ t: 2, conn: 'game', dir: 'c2s', hex: '300100000006000000' })
    const rOpen = replayD2CapText(c2sOpen + '\n', { strict: true })
    expect((rOpen.world as any)._s2cReplayShopOpen).toBe(true)
    const rClosed = replayD2CapText(c2sOpen + '\n' + c2sClose + '\n', { strict: true })
    expect((rClosed.world as any)._s2cReplayShopOpen).toBe(false)
    // Post-0x30 0x0B is rejected
    rClosed.world.apply({ type: 'ItemEvent', action: 0x0b, container: 'shop', item: makeItem({ id: 901, opcode: 0x9c, action: 0x0b, ownerType: undefined, ownerId: undefined, storePage: 3, container: 'shop' }) })
    expect(rClosed.world.containers.shop.has(901)).toBe(false)
  })

  it('R2-M1..M4 & C-R2-M1..M3: cleans remote socket/shadow indices on removeItemById/slot=0/dual-merc, scopes local 0x0A, updates 0x17 displaced slot4/5, preserves ground items & guards unowned 0x7D/state 0x36', () => {
    const inv = new ClientInventoryManager()
    inv.setSelfMercId(0)
    // Seed local sword #1004 + rune #1104
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x13, makeItem({ id: 1104, action: 0x13, code: 'r02', ownerType: 4, ownerId: 1004, location: 6, container: 'socket' }), 'socket', 1)

    // R2-M1: removeItemById clears colliding remotePlayerSockets & remotePlayerShadowedIds
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x13, makeItem({ id: 9400, action: 0x13, code: 'r03', ownerType: 4, ownerId: 1004, location: 6, container: 'socket' }), 'socket', 1)
    expect((inv as any).remotePlayerSockets.size).toBe(1)
    inv.removeItemById(1004)
    expect((inv as any).remotePlayerSockets.size).toBe(0)
    expect((inv as any).remotePlayerShadowedIds.size).toBe(0)

    // Re-seed local #1004 + rune #1104
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x13, makeItem({ id: 1104, action: 0x13, code: 'r02', ownerType: 4, ownerId: 1004, location: 6, container: 'socket' }), 'socket', 1)

    // C-R2-M1: 3-way dual-remote-merc collision (50, 98, 99 all hold colliding #1004)
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'spr', ownerType: 1, ownerId: 50, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'tri', ownerType: 1, ownerId: 98, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'hal', ownerType: 1, ownerId: 99, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    // Removing merc 98 & promoting merc 50 must preserve merc 99's index & shadow
    inv.removeMercEquipment(98)
    inv.setSelfMercId(50)
    inv.applyItemEvent(0x13, makeItem({ id: 9555, action: 0x13, code: 'r04', ownerType: 4, ownerId: 1004, location: 6, container: 'socket' }), 'socket', 1)
    expect(inv.sockets.get(1004)?.map((c) => c.id)).toEqual([1104])
    expect(inv.remoteMercSockets.get(1004)?.map((c) => c.id)).toEqual([9555])

    // R2-M1: remote equip with slot=0 cleans remoteMercSockets (after removeRemoteMercItem(..., false))
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'hal', ownerType: 1, ownerId: 99, bodyLoc: 0, equippedSlot: 0, container: 'merc' }), 'merc', 1)
    // When prevRemote had slot 4, slot resolves to 4; clean via removeMercEquipment(99), test fresh slot=0 on player
    inv.applyItemEvent(0x06, makeItem({ id: 9601, code: 'hlm', ownerType: 0, ownerId: 2, bodyLoc: 1 }), 'equipment', 1)
    inv.applyItemEvent(0x13, makeItem({ id: 1004, action: 0x13, code: 'r05', ownerType: 4, ownerId: 9601, location: 6, container: 'socket' }), 'socket', 1)
    expect((inv as any).remotePlayerSockets.has(9601)).toBe(true)
    inv.applyItemEvent(0x06, makeItem({ id: 9601, code: 'hlm', ownerType: 0, ownerId: 2, bodyLoc: 0, equippedSlot: 0 }), 'equipment', 1)
    expect((inv as any).remotePlayerSockets.has(9601)).toBe(false)

    // R2-M2: local 0x0A reload on #1004 does NOT mutate remote player 2's colliding #1004
    inv.applyItemEvent(0x06, makeItem({ id: 1004, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x0a, makeItem({ id: 1004, opcode: 0x9c, action: 0x0a, code: 'bsd', ownerType: undefined, ownerId: undefined, bodyLoc: 4 }), 'equipment', 1)
    expect(inv.equipment.get(1004)?.code).toBe('bsd')
    expect(inv.remoteEquipmentByPlayerId.get(2)?.get(4)?.code).toBe('hax')

    // R2-M4: single-packet 0x17 displacing slot 11 ('sbw' -> 1) into empty slot 4 immediately updates activeWeaponSlot4
    const invSwap = new ClientInventoryManager()
    invSwap.applyItemEvent(0x06, makeItem({ id: 501, code: 'sbw', ownerType: 0, ownerId: 1, bodyLoc: 11 }), 'equipment', 1)
    expect(invSwap.activeWeaponSlot4).toBe(0)
    invSwap.applyItemEvent(0x17, makeItem({ id: 502, action: 0x17, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 11, rawFlags: ITEM_FLAG_IDENTIFIED | 0x01 }), 'equipment', 1)
    expect(invSwap.equipmentBySlot.get(4)?.id).toBe(501)
    expect(invSwap.activeWeaponSlot4).toBe(1)

    // R2-M4: local 0x12 clears remote shadow tracking for that item id
    inv.applyItemEvent(0x12, makeItem({ id: 1004, opcode: 0x9c, action: 0x12, code: 'bsd', ownerType: undefined, ownerId: undefined, location: 4, container: 'cursor' }), 'cursor', 1)
    expect((inv as any).remoteMercShadowedIds.has(1004)).toBe(false)
    expect((inv as any).remotePlayerShadowedIds.has(1004)).toBe(false)

    // C-R2-M2 + R2-M3 + C-R2-M3 on full ClientWorld
    const w = makeWorldWithPlayer(50)
    w.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 200, classId: 1, x: 5003, y: 5003, mode: 0 } })
    // Live ground item #1090 ('tsc') collides with remote player 2 equip + 0x92(0, 2)
    w.apply({ type: 'ItemEvent', action: 0x00, container: 'ground', item: makeItem({ id: 1090, opcode: 0x9c, action: 0x00, code: 'tsc', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground', worldX: 5001, worldY: 5001 }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 1090, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
    expect(w.containers.allById.get(1090)?.code).toBe('tsc')
    w.apply(decodeD2gsS2cPacket(fromHex('920002000000')) as any)
    expect(w.containers.ground.has(1090)).toBe(true)
    expect(w.getUnit('item', 1090)).toBeDefined()

    // C-R2-M3: ownerType=2 object & ownMerc 0x7D on unowned local sword #1004 do not flip broken flag;
    // ownerType=2 0x06 preserves item unit state 0x36
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 1004, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    const itemUnit = (w as any).ensureUnit('item', 1004)
    itemUnit.states.add(0x36)
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 1004, code: 'hax', ownerType: 2, ownerId: 200, bodyLoc: 4 }) })
    expect(itemUnit.states.has(0x36)).toBe(true)
    w.apply(decodeD2gsS2cPacket(fromHex('7d02c8000000ec0300000001000001000000')) as any)
    w.apply(decodeD2gsS2cPacket(fromHex('7d0132000000ec0300000001000001000000')) as any)
    expect((w.containers.equipment.get(1004)!.rawFlags ?? 0) & 0x100).toBe(0)
  })

  it('R3-M1: removePlayerEquipment preserves surviving remote player in 3-party collision across both equip orders (A then B and B then A) and guards S2C 0x74 / 0x92 unit teardown', () => {
    for (const order of ['AB', 'BA'] as const) {
      const w = makeWorldWithPlayer(50)
      w.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 3, classId: 1, x: 5003, y: 5003, mode: 1, name: 'RemoteB' } })

      // Equip synthetic colliding GUID 4100 on remote player A (2) and remote player B (3) in both orders
      const equipA = () =>
        w.apply({
          type: 'ItemEvent',
          action: 0x06,
          container: 'equipment',
          item: makeItem({ id: 4100, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }),
        })
      const equipB = () =>
        w.apply({
          type: 'ItemEvent',
          action: 0x06,
          container: 'equipment',
          item: makeItem({ id: 4100, code: 'ssd', ownerType: 0, ownerId: 3, bodyLoc: 4 }),
        })
      if (order === 'AB') {
        equipA()
        equipB()
      } else {
        equipB()
        equipA()
      }

      // Attach an isolated socket child 4101 directly into remotePlayerSockets (plus standard socket child 4102)
      const mgr = w.containers as ClientInventoryManager
      ;(mgr as any).remotePlayerSockets.set(4100, [
        makeItem({ id: 4101, action: 0x13, code: 'r01', ownerType: 4, ownerId: 4100, location: 6, container: 'socket', inSocket: true }),
      ])
      w.apply({
        type: 'ItemEvent',
        action: 0x13,
        container: 'socket',
        item: makeItem({ id: 4102, action: 0x13, code: 'r02', ownerType: 4, ownerId: 4100, location: 6, container: 'socket', inSocket: true }),
      })
      ;(w as any).ensureUnit('item', 4100)

      // Removing remote player A (2) must NOT report 4100/4101/4102 as removed, must preserve B's item & sockets,
      // and must ensure allById.get(4100) points to B's surviving ItemData ('ssd') regardless of equip order.
      const removedA = mgr.removePlayerEquipment(2)
      expect(removedA).not.toContain(4100)
      expect(removedA).not.toContain(4101)
      expect(removedA).not.toContain(4102)
      expect(mgr.remoteEquipmentByPlayerId.get(3)?.get(4)?.code).toBe('ssd')
      expect((mgr as any).remoteEquipmentByItemId.get(4100)?.playerId).toBe(3)
      expect((mgr as any).remotePlayerSockets.get(4100)?.map((c: ItemData) => c.id)).toEqual([4101])
      expect(mgr.sockets.get(4100)?.map((c) => c.id)).toEqual([4102])
      expect(mgr.allById.get(4100)?.code).toBe('ssd')
      expect(w.getUnit('item', 4100)).toBeDefined()

      // Removing remote player B (3) now cleans up all secondary maps and returns 4100 + children
      const removedB = mgr.removePlayerEquipment(3)
      expect(removedB).toContain(4100)
      expect(removedB).toContain(4101)
      expect(removedB).toContain(4102)
      expect(mgr.remoteEquipmentByPlayerId.has(3)).toBe(false)
      expect((mgr as any).remoteEquipmentByItemId.has(4100)).toBe(false)
      expect((mgr as any).remotePlayerSockets.has(4100)).toBe(false)
      expect(mgr.sockets.has(4100)).toBe(false)
      expect(mgr.allById.has(4100)).toBe(false)

      // End-to-end S2C 0x74 PlayerCorpseAssign & S2C 0x92 RemoveUnitItems through ClientWorld
      // with colliding remote A (2) & B (3) in the same equip order:
      const w2 = makeWorldWithPlayer(50)
      w2.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 3, classId: 1, x: 5003, y: 5003, mode: 1, name: 'RemoteB' } })
      const equipA2 = () =>
        w2.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 4200, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
      const equipB2 = () =>
        w2.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 4200, code: 'ssd', ownerType: 0, ownerId: 3, bodyLoc: 4 }) })
      if (order === 'AB') { equipA2(); equipB2() } else { equipB2(); equipA2() }
      ;(w2 as any).ensureUnit('item', 4200)

      // S2C 0x74 corpse assign for remote player 2 (ownerId=2, corpseId=999, assign=1)
      w2.apply(decodeD2gsS2cPacket(fromHex('740102000000e7030000')) as any)
      expect(w2.containers.remoteEquipmentByPlayerId.get(3)?.get(4)?.code).toBe('ssd')
      expect(w2.containers.allById.get(4200)?.code).toBe('ssd')
      expect(w2.getUnit('item', 4200)).toBeDefined()

      // S2C 0x92 RemoveUnitItems for remote player 3 removes the final surviving holder cleanly
      w2.apply(decodeD2gsS2cPacket(fromHex('920003000000')) as any)
      expect(w2.containers.allById.has(4200)).toBe(false)
      expect(w2.getUnit('item', 4200)).toBeUndefined()
    }
  })

  it('C-R3-M2: protects ground, tradePartner, and shop allById entries against remote player equip (0x06/0x17) and 0x0A reload (remote player & local merc)', () => {
    const w = makeWorldWithPlayer(50)
    w.setReplayShopOpen(true)

    // Seed colliding IDs in ground (5101), tradePartner (5102), and shop (5103)
    w.apply({
      type: 'ItemEvent',
      action: 0x00,
      container: 'ground',
      item: makeItem({ id: 5101, opcode: 0x9c, action: 0x00, code: 'tsc', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground', worldX: 5001, worldY: 5001 }),
    })
    w.apply({
      type: 'ItemEvent',
      action: 0x04,
      container: 'tradePartner',
      item: makeItem({ id: 5102, opcode: 0x9c, action: 0x04, code: 'rin', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }),
    })
    w.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({ id: 5103, opcode: 0x9c, action: 0x0b, code: 'hp1', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
    })

    // Synthetically equip 5101, 5102, 5103 on remote player 2 (0x9D 0x06) + test 0x17 displacement
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 5101, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 5102, code: 'hlm', ownerType: 0, ownerId: 2, bodyLoc: 1 }) })
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 5103, code: 'qui', ownerType: 0, ownerId: 2, bodyLoc: 3 }) })
    expect(w.containers.allById.get(5101)?.code).toBe('tsc')
    expect(w.containers.allById.get(5102)?.code).toBe('rin')
    expect(w.containers.allById.get(5103)?.code).toBe('hp1')

    // Displace 5101 via 0x17 on remote player 2 (slot 4 -> 11) must also preserve ground allById
    w.apply({ type: 'ItemEvent', action: 0x17, container: 'equipment', item: makeItem({ id: 5199, action: 0x17, code: 'ssd', ownerType: 0, ownerId: 2, bodyLoc: 4, rawFlags: ITEM_FLAG_IDENTIFIED | 0x01 }) })
    expect(w.containers.allById.get(5101)?.code).toBe('tsc')

    // Remote player 0x9D 0x0A reload updates remoteEquipmentByPlayerId while keeping ground/tradePartner/shop & allById intact
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'equipment', item: makeItem({ id: 5101, action: 0x0a, code: 'bsd', ownerType: 0, ownerId: 2, bodyLoc: 11 }) })
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'equipment', item: makeItem({ id: 5102, action: 0x0a, code: 'crn', ownerType: 0, ownerId: 2, bodyLoc: 1 }) })
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'equipment', item: makeItem({ id: 5103, action: 0x0a, code: 'plt', ownerType: 0, ownerId: 2, bodyLoc: 3 }) })
    expect(w.containers.remoteEquipmentByPlayerId.get(2)?.get(11)?.code).toBe('bsd')
    expect(w.containers.remoteEquipmentByPlayerId.get(2)?.get(1)?.code).toBe('crn')
    expect(w.containers.remoteEquipmentByPlayerId.get(2)?.get(3)?.code).toBe('plt')
    expect(w.containers.ground.get(5101)?.code).toBe('tsc')
    expect(w.containers.tradePartner.get(5102)?.code).toBe('rin')
    expect(w.containers.shop.get(5103)?.code).toBe('hp1')
    expect(w.containers.allById.get(5101)?.code).toBe('tsc')
    expect(w.containers.allById.get(5102)?.code).toBe('rin')
    expect(w.containers.allById.get(5103)?.code).toBe('hp1')

    // Local merc 0x9D 0x0A reload cannot clobber ground/tradePartner/shop in allById while legitimate merc reload works
    w.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 5150, code: 'spr', ownerType: 1, ownerId: 50, bodyLoc: 4, container: 'merc' }) })
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'merc', item: makeItem({ id: 5150, action: 0x0a, code: 'hal', ownerType: 1, ownerId: 50, bodyLoc: 4, container: 'merc' }) })
    expect(w.containers.mercBySlot.get(4)?.code).toBe('hal')
    expect(w.containers.allById.get(5150)?.code).toBe('hal')
    // Inject colliding merc entry sharing ground ID 5101 directly to verify local merc 0x0A guard
    ;(w.containers as ClientInventoryManager).merc.set(5101, makeItem({ id: 5101, code: 'spr', ownerType: 1, ownerId: 50, bodyLoc: 1, container: 'merc' }))
    w.apply({ type: 'ItemEvent', action: 0x0a, container: 'merc', item: makeItem({ id: 5101, action: 0x0a, code: 'tri', ownerType: 1, ownerId: 50, bodyLoc: 1, container: 'merc' }) })
    expect(w.containers.allById.get(5101)?.code).toBe('tsc')
  })

  it('0x9C 0x0B shop guard: blocks open-shop AddToShop & embedded socket children from colliding with ground or tradePartner items while allowing legitimate shop inserts/updates', () => {
    const w = makeWorldWithPlayer(50)
    w.setReplayShopOpen(true)

    // Place G1 (6101) & G2 (6102) in ground, T (6103) in tradePartner
    w.apply({
      type: 'ItemEvent',
      action: 0x00,
      container: 'ground',
      item: makeItem({ id: 6101, opcode: 0x9c, action: 0x00, code: 'gld', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground', worldX: 5001, worldY: 5001 }),
    })
    w.apply({
      type: 'ItemEvent',
      action: 0x00,
      container: 'ground',
      item: makeItem({ id: 6102, opcode: 0x9c, action: 0x00, code: 'isc', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground', worldX: 5002, worldY: 5002 }),
    })
    w.apply({
      type: 'ItemEvent',
      action: 0x04,
      container: 'tradePartner',
      item: makeItem({ id: 6103, opcode: 0x9c, action: 0x04, code: 'amu', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }),
    })

    // Open-shop 0x9C 0x0B colliding with ground G1 and tradePartner T must be rejected
    w.apply({ type: 'ItemEvent', action: 0x0b, container: 'shop', item: makeItem({ id: 6101, opcode: 0x9c, action: 0x0b, code: 'hp1', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }) })
    w.apply({ type: 'ItemEvent', action: 0x0b, container: 'shop', item: makeItem({ id: 6103, opcode: 0x9c, action: 0x0b, code: 'mp1', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }) })
    expect(w.containers.shop.has(6101)).toBe(false)
    expect(w.containers.shop.has(6103)).toBe(false)
    expect(w.containers.allById.get(6101)?.code).toBe('gld')
    expect(w.containers.allById.get(6103)?.code).toBe('amu')

    // Legitimate shop item S (6110) with embedded socket child colliding with ground G2 (6102) & tradePartner T (6103)
    w.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({
        id: 6110,
        opcode: 0x9c,
        action: 0x0b,
        code: 'hlm',
        ownerType: undefined,
        ownerId: undefined,
        storePage: 1,
        container: 'shop',
        socketedItems: [makeItem({ id: 6102, code: 'r01' }), makeItem({ id: 6103, code: 'r02' })],
      } as any),
    })
    expect(w.containers.shop.get(6110)?.code).toBe('hlm')
    expect(w.containers.allById.get(6110)?.code).toBe('hlm')
    expect(w.containers.allById.get(6102)?.code).toBe('isc')
    expect(w.containers.allById.get(6103)?.code).toBe('amu')

    // Updating existing legitimate shop item S (6110) succeeds
    w.apply({
      type: 'ItemEvent',
      action: 0x0b,
      container: 'shop',
      item: makeItem({ id: 6110, opcode: 0x9c, action: 0x0b, code: 'crn', ownerType: undefined, ownerId: undefined, storePage: 1, container: 'shop' }),
    })
    expect(w.containers.shop.get(6110)?.code).toBe('crn')
    expect(w.containers.allById.get(6110)?.code).toBe('crn')
  })

  it('Gate 2 Ch-B1 / A-M2: remote 0x9D 0x15 loc=1 on colliding GUID preserves local sockets, updates remotePlayerShadowedIds & refreshes 3-party allById', () => {
    const inv = new ClientInventoryManager()
    // Local player (1) equips X=7401 ('ssd') + sockets 7402 ('gcv')
    inv.applyItemEvent(0x06, makeItem({ id: 7401, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x13, makeItem({ id: 7402, action: 0x13, code: 'gcv', ownerType: 4, ownerId: 7401, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    expect(inv.sockets.get(7401)?.length).toBe(1)
    expect(inv.allById.get(7402)?.code).toBe('gcv')

    // Remote player PA=10 equips colliding X=7401 ('hax') then sends 0x9D 0x15 (loc=1, same id)
    inv.applyItemEvent(0x06, makeItem({ id: 7401, code: 'hax', ownerType: 0, ownerId: 10, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x15, makeItem({ id: 7401, action: 0x15, code: 'hax', ownerType: 0, ownerId: 10, location: 1, bodyLoc: 4 }), 'equipment', 1)
    expect(inv.sockets.get(7401)?.length).toBe(1)
    expect(inv.allById.get(7402)?.code).toBe('gcv')
    expect((inv as any).remotePlayerShadowedIds.has(7401)).toBe(true)

    // 3-party collision: PA=10 and PB=20 both equip 7450, then PA updates slot 4 to 7451 via 0x15 -> allById[7450] refreshes to PB
    inv.applyItemEvent(0x06, makeItem({ id: 7450, code: 'ssd', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 7450, code: 'hax', ownerType: 0, ownerId: 10, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x15, makeItem({ id: 7451, action: 0x15, code: 'bsd', ownerType: 0, ownerId: 10, location: 1, bodyLoc: 4 }), 'equipment', 1)
    expect(inv.allById.get(7450)?.code).toBe('ssd')
    expect(inv.allById.get(7450)?.ownerId).toBe(20)
  })

  it('Gate 2 Ch-B2: decodeD2gsItemPacket rejects 0x9D ownerType >= 6 with ProtocolError (no unguarded RangeError)', () => {
    const pkt = new Uint8Array(22)
    pkt[0] = 0x9d
    pkt[1] = 0x06
    pkt[2] = 22
    pkt[3] = 0
    pkt[4] = 1
    pkt[8] = 60 // out of 0..5
    expect(() => decodeD2gsItemPacket(pkt, getDefault113cItemDataTables())).toThrow(ProtocolError)
    // Direct resolveItemContainer also never throws RangeError on out-of-range ownerType
    expect(resolveItemContainer(0x9d, 0x06, 60 as any, 1, 0)).toBe('equipment')
  })

  it('Gate 2 Ch-I1: local merc 0x9D 0x06/0x07/0x17 and setSelfMercId promotion never overwrite colliding ground/tradePartner/shop allById', () => {
    const inv = new ClientInventoryManager()
    inv.setSelfMercId(400)
    // Seed ground (8101), tradePartner (8102), shop (8103)
    inv.applyItemEvent(0x00, makeItem({ id: 8101, opcode: 0x9c, action: 0x00, code: 'rin', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground' }), 'ground', 1)
    inv.applyItemEvent(0x04, makeItem({ id: 8102, opcode: 0x9c, action: 0x04, code: 'amu', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }), 'tradePartner', 1)
    inv.applyItemEvent(0x0b, makeItem({ id: 8103, opcode: 0x9c, action: 0x0b, code: 'cap', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'shop' }), 'shop', 1, { shopOpen: true })

    inv.applyItemEvent(0x06, makeItem({ id: 8101, action: 0x06, code: 'sbw', ownerType: 1, ownerId: 400, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x07, makeItem({ id: 8102, action: 0x07, code: 'spr', ownerType: 1, ownerId: 400, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x17, makeItem({ id: 8103, action: 0x17, code: 'hlm', ownerType: 1, ownerId: 400, bodyLoc: 1, container: 'merc' }), 'merc', 1)
    expect(inv.allById.get(8101)?.code).toBe('rin')
    expect(inv.allById.get(8102)?.code).toBe('amu')
    expect(inv.allById.get(8103)?.code).toBe('cap')

    // setSelfMercId promotion against colliding ground/tradePartner/shop
    const inv2 = new ClientInventoryManager()
    inv2.applyItemEvent(0x00, makeItem({ id: 8301, opcode: 0x9c, action: 0x00, code: 'rin', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground' }), 'ground', 1)
    inv2.applyItemEvent(0x0b, makeItem({ id: 8302, opcode: 0x9c, action: 0x0b, code: 'cap', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'shop' }), 'shop', 1, { shopOpen: true })
    inv2.applyItemEvent(0x06, makeItem({ id: 8301, action: 0x06, code: 'sbw', ownerType: 1, ownerId: 401, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    inv2.applyItemEvent(0x13, makeItem({ id: 8302, action: 0x13, code: 'r01', ownerType: 4, ownerId: 8301, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    inv2.setSelfMercId(401)
    expect(inv2.allById.get(8301)?.code).toBe('rin')
    expect(inv2.allById.get(8302)?.code).toBe('cap')
  })

  it('Gate 2 Ch-I2: R3-M1 symmetry across local 0x74, own-merc 0x92, reverse-order removeRemotePlayerItem & isolated socket child held by PC', () => {
    // (1) S2C 0x74 local owner preserves colliding remote player PB item & _units entry
    const w1 = makeWorldWithPlayer(400)
    w1.apply({
      type: 'UnitAssign',
      unit: { unitType: 0, id: 901, classId: 1, name: 'Self', x: 5000, y: 5000, mode: 17 },
    })
    w1.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 7101, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }) })
    w1.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 7101, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
    ;(w1 as any).ensureUnit('item', 7101)
    w1.apply({ type: 'CorpseAssign', source: 0x74, assign: 1, ownerId: 1, corpseId: 901 } as any)
    expect(w1.getUnit('item', 7101)).toBeDefined()
    expect(w1.containers.allById.get(7101)?.code).toBe('hax')
    expect(w1.containers.allById.get(7101)?.ownerId).toBe(2)

    // (2) S2C 0x92 own merc preserves colliding remote player PB item & _units entry
    const w2 = makeWorldWithPlayer(400)
    w2.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: makeItem({ id: 7201, code: 'sbw', ownerType: 1, ownerId: 400, bodyLoc: 4, container: 'merc' }) })
    w2.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 7201, code: 'hax', ownerType: 0, ownerId: 2, bodyLoc: 4 }) })
    ;(w2 as any).ensureUnit('item', 7201)
    w2.apply({ type: 'ProtocolSync', opcode: 0x92, unit: { rawUnitType: 1, id: 400 } } as any)
    expect(w2.getUnit('item', 7201)).toBeDefined()
    expect(w2.containers.allById.get(7201)?.code).toBe('hax')
    expect(w2.containers.allById.get(7201)?.ownerId).toBe(2)

    // (3) removeRemotePlayerItem reverse equip order (PB first, PA second, PA unequips via 0x08) refreshes allById to PB
    const inv = new ClientInventoryManager()
    inv.applyItemEvent(0x06, makeItem({ id: 6001, code: 'ssd', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 6001, code: 'hax', ownerType: 0, ownerId: 10, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x08, makeItem({ id: 6001, action: 0x08, code: 'hax', ownerType: 0, ownerId: 10, bodyLoc: 4 }), 'equipment', 1)
    expect(inv.allById.get(6001)?.code).toBe('ssd')
    expect(inv.allById.get(6001)?.ownerId).toBe(20)

    // (4) removePlayerEquipment isolated socket child 7302 also held by remote PC=30 must not appear in removed
    const inv2 = new ClientInventoryManager()
    inv2.applyItemEvent(0x06, makeItem({ id: 7301, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    inv2.applyItemEvent(0x06, makeItem({ id: 7301, code: 'hax', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    inv2.applyItemEvent(0x13, makeItem({ id: 7302, action: 0x13, code: 'r01', ownerType: 4, ownerId: 7301, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    inv2.applyItemEvent(0x06, makeItem({ id: 7302, code: 'rin', ownerType: 0, ownerId: 30, bodyLoc: 6 }), 'equipment', 1)
    const removed20 = inv2.removePlayerEquipment(20)
    expect(removed20).not.toContain(7302)
    expect(inv2.allById.get(7302)?.ownerId).toBe(30)
  })

  it('Gate 2 Ch-I3 / A-I4 / A-I3 / Ch-M1: remote 0x13 socket child, 0x09 SwitchIn eviction, 0x04 loc=4 & shop embedded socket guard', () => {
    const inv = new ClientInventoryManager()
    inv.setSelfMercId(400)

    // Ch-I3(1): remote player 0x13 socket child colliding with ground/tradePartner/shop does not clobber allById
    inv.applyItemEvent(0x00, makeItem({ id: 8202, opcode: 0x9c, action: 0x00, code: 'rin', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground' }), 'ground', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 8201, code: 'ssd', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x13, makeItem({ id: 8202, action: 0x13, code: 'r01', ownerType: 4, ownerId: 8201, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    expect(inv.allById.get(8202)?.code).toBe('rin')

    // Ch-I3(2) & A-I4: 0x9D 0x09 IFLAG_SWITCHIN (0x40) evicts distinct prevInSlot across remote player, local merc & local player
    inv.applyItemEvent(0x06, makeItem({ id: 7501, code: 'ssd', ownerType: 0, ownerId: 10, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x09, makeItem({ id: 7502, action: 0x09, code: 'hax', ownerType: 0, ownerId: 10, bodyLoc: 4, rawFlags: 0x40 }), 'equipment', 1)
    expect(inv.allById.has(7501)).toBe(false)
    expect((inv as any).remoteEquipmentByItemId.has(7501)).toBe(false)
    expect(inv.remoteEquipmentByPlayerId.get(10)?.get(4)?.id).toBe(7502)

    // Local merc 0x09 SwitchIn evicts prior slot occupant & blocks colliding local player non-merc item
    inv.applyItemEvent(0x04, makeItem({ id: 7520, opcode: 0x9c, action: 0x04, code: 'rin', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'inventory' }), 'inventory', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 7510, code: 'sbw', ownerType: 1, ownerId: 400, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x09, makeItem({ id: 7520, action: 0x09, code: 'spr', ownerType: 1, ownerId: 400, bodyLoc: 4, rawFlags: 0x40, container: 'merc' }), 'merc', 1)
    expect(inv.mercBySlot.get(4)?.id).toBe(7510) // colliding player item rejected!
    inv.applyItemEvent(0x09, makeItem({ id: 7511, action: 0x09, code: 'spr', ownerType: 1, ownerId: 400, bodyLoc: 4, rawFlags: 0x40, container: 'merc' }), 'merc', 1)
    expect(inv.merc.has(7510)).toBe(false)
    expect(inv.allById.has(7510)).toBe(false)
    expect(inv.mercBySlot.get(4)?.id).toBe(7511)

    // Local player 0x09 SwitchIn evicts prior slot occupant without clearing cursor
    inv.applyItemEvent(0x12, makeItem({ id: 7599, opcode: 0x9c, action: 0x12, code: 'amu', ownerType: undefined, ownerId: undefined, location: 4, container: 'cursor' }), 'cursor', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 7530, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x12, makeItem({ id: 7599, opcode: 0x9c, action: 0x12, code: 'amu', ownerType: undefined, ownerId: undefined, location: 4, container: 'cursor' }), 'cursor', 1)
    inv.applyItemEvent(0x09, makeItem({ id: 7531, action: 0x09, code: 'hax', ownerType: 0, ownerId: 1, bodyLoc: 4, rawFlags: 0x40 }), 'equipment', 1)
    expect(inv.equipment.has(7530)).toBe(false)
    expect(inv.allById.has(7530)).toBe(false)
    expect(inv.equipmentBySlot.get(4)?.id).toBe(7531)
    expect(inv.cursor?.id).toBe(7599)

    // A-I3: 0x9C action 0x04 with location=4 & storePage=0 must not orphan item in allById, and storePage=1 routes to inventory
    expect(resolveItemContainer(0x9c, 0x04, undefined, 4, 1)).toBe('inventory')
    inv.applyItemEvent(0x04, makeItem({ id: 7601, opcode: 0x9c, action: 0x04, code: 'hp1', ownerType: undefined, ownerId: undefined, location: 4, storePage: 0, container: 'cursor' }), 'cursor', 1)
    expect(inv.allById.has(7601)).toBe(false)
    expect(inv.cursor?.id).toBe(7599)

    // Ch-M1: syncEmbeddedSocketChildren must not clobber colliding live shop item in allById
    inv.applyItemEvent(0x0b, makeItem({ id: 9007, opcode: 0x9c, action: 0x0b, code: 'hlm', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'shop' }), 'shop', 1, { shopOpen: true })
    inv.applyItemEvent(0x0b, makeItem({
      id: 9008,
      opcode: 0x9c,
      action: 0x0b,
      code: 'crn',
      ownerType: undefined,
      ownerId: undefined,
      location: 0,
      storePage: 1,
      container: 'shop',
      socketedItems: [makeItem({ id: 9007, code: 'r03' })],
    } as any), 'shop', 1, { shopOpen: true })
    expect(inv.allById.get(9007)?.code).toBe('hlm')
  })

  it('Gate 2 r3 Ch-R2-I2 / Ch-R2-I3 / A-R2-M1 / Ch-R2-M1..M3: multi-party collision hardening', () => {
    // Ch-R2-I2(1): unknown-parent 0x9D 0x13 must NOT destroy colliding ground/tradePartner/shop/remotePlayer items
    const inv = new ClientInventoryManager()
    inv.setSelfMercId(400)
    inv.applyItemEvent(0x00, makeItem({ id: 9101, opcode: 0x9c, action: 0x00, code: 'rin', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground' }), 'ground', 1)
    inv.applyItemEvent(0x04, makeItem({ id: 9102, opcode: 0x9c, action: 0x04, code: 'amu', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }), 'tradePartner', 1)
    inv.applyItemEvent(0x0b, makeItem({ id: 9103, opcode: 0x9c, action: 0x0b, code: 'cap', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'shop' }), 'shop', 1, { shopOpen: true })
    inv.applyItemEvent(0x06, makeItem({ id: 9104, code: 'hax', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    for (const cid of [9101, 9102, 9103, 9104]) {
      inv.applyItemEvent(0x13, makeItem({ id: cid, action: 0x13, code: 'r01', ownerType: 4, ownerId: 99999, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    }
    expect(inv.ground.get(9101)?.code).toBe('rin')
    expect(inv.allById.get(9101)?.code).toBe('rin')
    expect(inv.tradePartner.get(9102)?.code).toBe('amu')
    expect(inv.allById.get(9102)?.code).toBe('amu')
    expect(inv.shop.get(9103)?.code).toBe('cap')
    expect(inv.allById.get(9103)?.code).toBe('cap')
    expect(inv.remoteEquipmentByPlayerId.get(20)?.get(4)?.code).toBe('hax')
    expect(inv.allById.get(9104)?.code).toBe('hax')

    // Ch-R2-I2(2): 0x9C 0x04 (storePage: 2 tradePartner) must NOT collide with ground or shop
    inv.applyItemEvent(0x04, makeItem({ id: 9101, opcode: 0x9c, action: 0x04, code: 'amu', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }), 'tradePartner', 1)
    inv.applyItemEvent(0x04, makeItem({ id: 9103, opcode: 0x9c, action: 0x04, code: 'amu', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }), 'tradePartner', 1)
    expect(inv.tradePartner.has(9101)).toBe(false)
    expect(inv.tradePartner.has(9103)).toBe(false)
    expect(inv.allById.get(9101)?.code).toBe('rin')
    expect(inv.allById.get(9103)?.code).toBe('cap')

    // Ch-R2-I3(1): 0x9C 0x0A reload of ground/tradePartner/shop colliding with remote player must NOT overwrite remote equipment
    inv.applyItemEvent(0x06, makeItem({ id: 9101, code: 'ssd', ownerType: 0, ownerId: 21, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 9102, code: 'ssd', ownerType: 0, ownerId: 22, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x06, makeItem({ id: 9103, code: 'ssd', ownerType: 0, ownerId: 23, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x0a, makeItem({ id: 9101, opcode: 0x9c, action: 0x0a, code: 'rin', ownerType: undefined, ownerId: undefined, location: 3, container: 'ground' }), 'ground', 1)
    inv.applyItemEvent(0x0a, makeItem({ id: 9102, opcode: 0x9c, action: 0x0a, code: 'amu', ownerType: undefined, ownerId: undefined, location: 0, storePage: 2, container: 'tradePartner' }), 'tradePartner', 1)
    inv.applyItemEvent(0x0a, makeItem({ id: 9103, opcode: 0x9c, action: 0x0a, code: 'cap', ownerType: undefined, ownerId: undefined, location: 0, storePage: 1, container: 'shop' }), 'shop', 1)
    expect(inv.remoteEquipmentByPlayerId.get(21)?.get(4)?.code).toBe('ssd')
    expect(inv.remoteEquipmentByPlayerId.get(22)?.get(4)?.code).toBe('ssd')
    expect(inv.remoteEquipmentByPlayerId.get(23)?.get(4)?.code).toBe('ssd')

    // Ch-R2-I3(2): 3-party remote 0x9D 0x15 loc=1 on PA=10 preserves surviving remote PB=20's sockets & allById child
    const inv3 = new ClientInventoryManager()
    inv3.applyItemEvent(0x06, makeItem({ id: 7411, code: 'ssd', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    inv3.applyItemEvent(0x13, makeItem({ id: 7412, action: 0x13, code: 'gcv', ownerType: 4, ownerId: 7411, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    inv3.applyItemEvent(0x06, makeItem({ id: 7411, code: 'hax', ownerType: 0, ownerId: 10, bodyLoc: 4 }), 'equipment', 1)
    inv3.applyItemEvent(0x15, makeItem({ id: 7411, action: 0x15, code: 'hax', ownerType: 0, ownerId: 10, location: 1, bodyLoc: 4 }), 'equipment', 1)
    expect(inv3.sockets.get(7411)?.length).toBe(1)
    expect(inv3.allById.get(7412)?.code).toBe('gcv')

    // A-R2-M1: deleteSocketChildren refreshes allById to surviving remote player when colliding gem was socketed into local item first
    const invM1 = new ClientInventoryManager()
    invM1.applyItemEvent(0x06, makeItem({ id: 9201, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    invM1.applyItemEvent(0x13, makeItem({ id: 9202, action: 0x13, code: 'gcv', ownerType: 4, ownerId: 9201, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    invM1.applyItemEvent(0x06, makeItem({ id: 9202, code: 'hax', ownerType: 0, ownerId: 30, bodyLoc: 4 }), 'equipment', 1)
    invM1.clearEquipment()
    expect(invM1.allById.get(9202)?.code).toBe('hax')
    expect(invM1.allById.get(9202)?.ownerId).toBe(30)

    // Ch-R2-M1: 0x9D 0x09 SwitchIn moving same item ID to new slot removes old slot (no duplicate slots)
    inv.applyItemEvent(0x06, makeItem({ id: 9301, code: 'ssd', ownerType: 0, ownerId: 25, bodyLoc: 4 }), 'equipment', 1)
    inv.applyItemEvent(0x09, makeItem({ id: 9301, action: 0x09, code: 'ssd', ownerType: 0, ownerId: 25, bodyLoc: 11, rawFlags: 0x40 }), 'equipment', 1)
    expect(inv.remoteEquipmentByPlayerId.get(25)?.has(4)).toBe(false)
    expect(inv.remoteEquipmentByPlayerId.get(25)?.get(11)?.id).toBe(9301)
    inv.applyItemEvent(0x06, makeItem({ id: 9302, code: 'hlm', ownerType: 1, ownerId: 400, bodyLoc: 1, container: 'merc' }), 'merc', 1)
    inv.applyItemEvent(0x09, makeItem({ id: 9302, action: 0x09, code: 'hlm', ownerType: 1, ownerId: 400, bodyLoc: 4, rawFlags: 0x40, container: 'merc' }), 'merc', 1)
    expect(inv.mercBySlot.has(1)).toBe(false)
    expect(inv.mercBySlot.get(4)?.id).toBe(9302)

    // Ch-R2-M2: removeMercEquipment 3-party return-list symmetry
    const invMerc = new ClientInventoryManager()
    invMerc.applyItemEvent(0x06, makeItem({ id: 9401, code: 'sbw', ownerType: 1, ownerId: 501, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    invMerc.applyItemEvent(0x06, makeItem({ id: 9401, code: 'spr', ownerType: 1, ownerId: 502, bodyLoc: 4, container: 'merc' }), 'merc', 1)
    expect(invMerc.removeMercEquipment(501)).not.toContain(9401)
    expect(invMerc.removeMercEquipment(502)).toContain(9401)

    // Ch-R2-M3: clearEquipment frees dead local socket children when parent GUID collides with shadowed remote player
    const invShadow = new ClientInventoryManager()
    invShadow.applyItemEvent(0x06, makeItem({ id: 9601, code: 'ssd', ownerType: 0, ownerId: 1, bodyLoc: 4 }), 'equipment', 1)
    invShadow.applyItemEvent(0x13, makeItem({ id: 9602, action: 0x13, code: 'gcv', ownerType: 4, ownerId: 9601, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    invShadow.applyItemEvent(0x06, makeItem({ id: 9601, code: 'hax', ownerType: 0, ownerId: 20, bodyLoc: 4 }), 'equipment', 1)
    invShadow.applyItemEvent(0x13, makeItem({ id: 9603, action: 0x13, code: 'r01', ownerType: 4, ownerId: 9601, location: 6, container: 'socket', inSocket: true }), 'socket', 1)
    const cleared = invShadow.clearEquipment()
    expect(cleared).toContain(9602)
    expect(invShadow.sockets.has(9601)).toBe(false)
    expect(invShadow.allById.has(9602)).toBe(false)
    expect(invShadow.allById.get(9601)?.code).toBe('hax')
    expect((invShadow as any).remotePlayerSockets.get(9601)?.[0]?.id).toBe(9603)
  })
})
