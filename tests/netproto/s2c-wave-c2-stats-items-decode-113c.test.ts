/**
 * Permanent L1 decoder & S2C encoder regression tests for Wave C2 (#2131, #2128):
 * - #2131 (s2c-player-stats-skills): S2C 0x20, 0x21, 0x22, 0x23
 * - #2128 (s2c-items-inventory): S2C 0x3F, 0x9C, 0x9D
 * Ground truth: v1.13c D2Client.dll / D2Common.dll disassembly & Excel tables.
 */

import { describe, expect, it } from 'vitest'

import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import { ProtocolError } from '../../src/netproto/core/errors.ts'
import {
  D2GS_0X9C_VALID_ACTIONS,
  D2GS_0X9D_VALID_ACTIONS,
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_INSOCKET,
  ITEM_FLAG_TARGETING,
  isValidItemActionForOpcode,
  resolveItemContainer,
} from '../../src/netproto/d2gs/items/item-types.ts'
import {
  decodeD2gsItemPacket,
  encodeD2gsItemPacket,
} from '../../src/netproto/d2gs/items/item-bitstream.ts'
import { D2GS_S2C_REGISTRY, decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import { encodeTypedServerEventToS2cPackets } from '../../src/netproto/d2gs/s2c-encoder.ts'
import {
  decode0x3FAssignCursorItem,
  decode0x9C0x9DItemAction,
} from '../../src/netproto/d2gs/s2c/items.ts'
import {
  decode0x21UpdateSkill,
  decode0x22UpdateSkillStatus,
  decode0x23AssignSkill,
} from '../../src/netproto/d2gs/s2c/skills.ts'
import { decode0x20AttrNotification } from '../../src/netproto/d2gs/s2c/stats.ts'
import type { ItemData } from '../../src/netproto/domain/ids.ts'

const ITEM_TABLES = getCanonicalItemDataTables()

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
}

function makeCompactItem(overrides: Partial<ItemData> = {}): ItemData {
  const rawFlags = overrides.rawFlags ?? (ITEM_FLAG_COMPACT | ITEM_FLAG_IDENTIFIED)
  return {
    id: 1001,
    itemId: 1001,
    opcode: 0x9c,
    action: 0x04,
    category: 0x04,
    code: 'isc',
    rawCode: 'isc ',
    version: 101,
    location: 0,
    storePage: 1,
    bodyLoc: 0,
    equippedSlot: 0,
    x: 2,
    y: 1,
    gridX: 2,
    gridY: 1,
    worldX: 0,
    worldY: 0,
    container: 'inventory',
    rawFlags,
    flags: rawFlags,
    compact: true,
    simple: true,
    identified: true,
    equipped: false,
    inSocket: (rawFlags & ITEM_FLAG_INSOCKET) !== 0,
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
    invHeight: 1,
    totalSockets: 0,
    usedSockets: 0,
    socketedChildCount: 0,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...overrides,
  } as ItemData
}

describe('S2C Wave C2 L1 decode & encoder parity (#2131, #2128)', () => {
  describe('0x20 AttributeNotification (10B, D2Client.dll 0x6fb5ed80)', () => {
    it('decodes player unitId, u8 stat, signed i32 (u32 for stat 13), and tags source 0x20', () => {
      const negHp = new Uint8Array([0x20, ...u32(42), 0x06, ...u32(-256 >>> 0)])
      expect(decode0x20AttrNotification(negHp)).toEqual({
        type: 'StatSet',
        source: 0x20,
        stat: 6,
        value: -256,
        unit: { unitType: 0, id: 42 },
      })

      const highExp = new Uint8Array([0x20, ...u32(7), 0x0d, ...u32(0x80001234)])
      expect(decode0x20AttrNotification(highExp)).toEqual({
        type: 'StatSet',
        source: 0x20,
        stat: 13,
        value: 0x80001234,
        unit: { unitType: 0, id: 7 },
      })
    })

    it('rejects truncated 0x20 packets (<10B)', () => {
      expect(() => decode0x20AttrNotification(new Uint8Array(9).fill(0x20))).toThrow()
    })
  })

  describe('0x21 UpdateSkill (12B), 0x22 UpdateSkillStatus (12B), 0x23 AssignSkill (13B)', () => {
    it('decodes 0x21 with exact unitType@1, bRemove@2, unitId@3, skill@7, level@9, source 0x21 and rejects <12B', () => {
      const pkt = new Uint8Array([0x21, 0x01, 0x01, ...u32(99), ...u16(36), 0x00, 0xde, 0xad])
      expect(decode0x21UpdateSkill(pkt)).toEqual({
        type: 'SkillList',
        source: 0x21,
        unitId: 99,
        unitType: 1,
        flag: 1,
        skills: [{ skillId: 36, level: 0, baseLevel: 0, bonus: 0 }],
      })
      expect(() => decode0x21UpdateSkill(new Uint8Array(11).fill(0x21))).toThrow()
    })

    it('decodes 0x22 forcing player unitType=0, tagging source 0x22 + isSkillStatus, and obeying @0xB playerBodySkip', () => {
      const ok = new Uint8Array([0x22, 0x05, 0xaa, ...u32(12), ...u16(219), 0x0f, 0xbb, 0x00])
      expect(decode0x22UpdateSkillStatus(ok)).toMatchObject({
        type: 'SkillList',
        source: 0x22,
        unitId: 12,
        unitType: 0,
        isSkillStatus: true,
        playerBodySkip: false,
        quantity: 15,
        skills: [{ skillId: 219, level: 15, quantity: 15 }],
      })

      const skip = new Uint8Array([0x22, 0x00, 0x00, ...u32(12), ...u16(219), 0x00, 0x00, 0x01])
      expect(decode0x22UpdateSkillStatus(skip)).toMatchObject({
        type: 'SkillList',
        source: 0x22,
        playerBodySkip: true,
        skills: [],
      })
      expect(() => decode0x22UpdateSkillStatus(new Uint8Array(11).fill(0x22))).toThrow()
    })

    it('decodes 0x23 with source 0x23, hand @6 (0=right, !=0=left), skill@7, itemId@9, ignoring @1, and rejects <13B', () => {
      const left = new Uint8Array([0x23, 0x77, ...u32(55), 0x02, ...u16(54), ...u32(0x12345678)])
      expect(decode0x23AssignSkill(left)).toEqual({
        type: 'ActiveSkill',
        source: 0x23,
        unitId: 55,
        hand: 'left',
        skill: 54,
        itemId: 0x12345678,
      })

      const right = new Uint8Array([0x23, 0x00, ...u32(55), 0x00, ...u16(98), ...u32(0xffffffff)])
      expect(decode0x23AssignSkill(right)).toEqual({
        type: 'ActiveSkill',
        source: 0x23,
        unitId: 55,
        hand: 'right',
        skill: 98,
        itemId: 0xffffffff,
      })
      expect(() => decode0x23AssignSkill(new Uint8Array(12).fill(0x23))).toThrow()
    })
  })

  describe('0x3F AssignCursorItem (8B, D2Client.dll 0x6fb5f910 -> 0x6fb36a40)', () => {
    it('registers as AssignCursorItem and decodes to dedicated CursorItemAssign event (not ActiveSkill)', () => {
      expect(D2GS_S2C_REGISTRY[0x3f]?.name).toBe('AssignCursorItem')
      expect(D2GS_S2C_REGISTRY[0x3f]?.d2ClientHandlerVa).toBe('0x6fb5f910')
      expect(ITEM_FLAG_TARGETING).toBe(0x00000004)

      const activate = new Uint8Array([0x3f, 0x02, ...u32(0x00001234), ...u16(0xffff)])
      expect(decode0x3FAssignCursorItem(activate)).toEqual({
        type: 'CursorItemAssign',
        icon: 2,
        itemId: 0x1234,
        skillId: 0xffff,
      })

      const cancel = new Uint8Array([0x3f, 0xff, ...u32(0x00001234), ...u16(0xffff)])
      expect(decodeD2gsS2cPacket(cancel, { tables: ITEM_TABLES })).toEqual({
        type: 'CursorItemAssign',
        icon: 0xff,
        itemId: 0x1234,
        skillId: 0xffff,
      })

      const spell = new Uint8Array([0x3f, 0x01, ...u32(0x99), ...u16(217)])
      const decoded = decode0x3FAssignCursorItem(spell)
      expect(decoded).toEqual({
        type: 'CursorItemAssign',
        icon: 1,
        itemId: 0x99,
        skillId: 217,
      })

      // Encoder round-trip
      const encoded = encodeTypedServerEventToS2cPackets(decoded)
      expect(encoded).toHaveLength(1)
      expect(Array.from(encoded[0]!)).toEqual(Array.from(spell))
    })

    it('rejects truncated 0x3F packets (<8B)', () => {
      expect(() => decode0x3FAssignCursorItem(new Uint8Array(7).fill(0x3f))).toThrow()
    })
  })

  describe('0x9C (0x6fb5e080) & 0x9D (0x6fb5e870) action allowlists, routing, and encoder symmetry', () => {
    const expected9C = [0x00, 0x01, 0x02, 0x03, 0x04, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x12]
    const expected9D = [0x05, 0x06, 0x07, 0x08, 0x09, 0x11, 0x13, 0x14, 0x15, 0x16, 0x17]

    it('matches the exact disjoint v1.13c jump-table partition across 0x00..0x17', () => {
      expect([...D2GS_0X9C_VALID_ACTIONS].sort((a, b) => a - b)).toEqual(expected9C)
      expect([...D2GS_0X9D_VALID_ACTIONS].sort((a, b) => a - b)).toEqual(expected9D)
      for (let a = 0; a <= 0x17; a++) {
        expect(isValidItemActionForOpcode(0x9c, a) !== isValidItemActionForOpcode(0x9d, a)).toBe(true)
      }
      expect(isValidItemActionForOpcode(0x9c, 0x18)).toBe(false)
      expect(isValidItemActionForOpcode(0x9d, 0x18)).toBe(false)
      expect(isValidItemActionForOpcode(0x9c, 0xff)).toBe(false)
      expect(isValidItemActionForOpcode(0x9d, 0xff)).toBe(false)
    })

    it('0x9C decodes all 13 valid actions and throws ProtocolError on all 11 0x9D-only actions + >0x17', () => {
      for (const action of expected9C) {
        const pkt = encodeD2gsItemPacket(makeCompactItem({ opcode: 0x9c, action }), ITEM_TABLES)
        const dec = decodeD2gsItemPacket(pkt, ITEM_TABLES)
        expect(dec.opcode).toBe(0x9c)
        expect(dec.action).toBe(action)
      }
      for (const badAction of [...expected9D, 0x18, 0xff]) {
        const pkt = encodeD2gsItemPacket(makeCompactItem({ opcode: 0x9c, action: badAction }), ITEM_TABLES)
        expect(() => decodeD2gsItemPacket(pkt, ITEM_TABLES)).toThrow(ProtocolError)
      }
    })

    it('0x9D decodes all 11 valid actions and throws ProtocolError on all 13 0x9C-only actions + >0x17', () => {
      for (const action of expected9D) {
        const pkt = encodeD2gsItemPacket(
          makeCompactItem({ opcode: 0x9d, action, ownerType: 0, ownerId: 1 }),
          ITEM_TABLES,
        )
        const dec = decodeD2gsItemPacket(pkt, ITEM_TABLES)
        expect(dec.opcode).toBe(0x9d)
        expect(dec.action).toBe(action)
      }
      for (const badAction of [...expected9C, 0x18, 0xff]) {
        const pkt = encodeD2gsItemPacket(
          makeCompactItem({ opcode: 0x9d, action: badAction, ownerType: 0, ownerId: 1 }),
          ITEM_TABLES,
        )
        expect(() => decodeD2gsItemPacket(pkt, ITEM_TABLES)).toThrow(ProtocolError)
      }
    })

    it('routes 0x9C action 0x0A as non-socket (in-place reload) and 0x9D action 0x11 to inventory (not belt)', () => {
      // 0x0A is in-place reload (0x6fb32320), never forced to 'socket'
      expect(resolveItemContainer(0x9c, 0x0a, undefined, 0, 1)).toBe('inventory')
      expect(resolveItemContainer(0x9c, 0x0a, undefined, 0, 5)).toBe('stash')
      expect(resolveItemContainer(0x9c, 0x0a, undefined, 2, 0)).toBe('belt')
      expect(resolveItemContainer(0x9c, 0x0a, undefined, 6, 0)).not.toBe('socket')

      // 0x13 is socket (0x6fb33880)
      expect(resolveItemContainer(0x9d, 0x13, 4, 6, 0)).toBe('socket')

      // 0x11 is AutoUnequip -> inventory page 1 (0x6fb35710), never belt (even if bitstream location=1/2)
      expect(resolveItemContainer(0x9d, 0x11, 0, 0, 1)).toBe('inventory')
      expect(resolveItemContainer(0x9d, 0x11, 0, 1, 0)).toBe('inventory')
      expect(resolveItemContainer(0x9d, 0x11, 0, 2, 0)).toBe('inventory')

      // Explicit player equip actions include 0x06..0x09, 0x14, 0x17
      for (const eqAction of [0x06, 0x07, 0x08, 0x09, 0x14, 0x17]) {
        expect(resolveItemContainer(0x9d, eqAction, 0, 0, 0)).toBe('equipment')
        expect(resolveItemContainer(0x9d, eqAction, 1, 0, 0)).toBe('merc')
      }

      // Full decode0x9C0x9DItemAction check for 0x0A and 0x11
      const pkt0a = encodeD2gsItemPacket(
        makeCompactItem({ opcode: 0x9c, action: 0x0a, location: 0, storePage: 5 }),
        ITEM_TABLES,
      )
      expect(decode0x9C0x9DItemAction(pkt0a, ITEM_TABLES)).toMatchObject({
        type: 'ItemEvent',
        action: 0x0a,
        container: 'stash',
      })

      const pkt11 = encodeD2gsItemPacket(
        makeCompactItem({ opcode: 0x9d, action: 0x11, ownerType: 0, ownerId: 1, location: 1, bodyLoc: 4 }),
        ITEM_TABLES,
      )
      expect(decode0x9C0x9DItemAction(pkt11, ITEM_TABLES)).toMatchObject({
        type: 'ItemEvent',
        action: 0x11,
        container: 'inventory',
      })
    })

    it('s2c-encoder emits strictly valid (opcode, action) pairs for socket (0x9D/0x13), update/identify/repair (0x9D/0x15), remove (0x9D/0x05), and numeric actions', () => {
      const base = makeCompactItem({ id: 2001, itemId: 2001 })

      // Socket -> 0x9D action 0x13 (not 0x0A)
      const [sockPkt] = encodeTypedServerEventToS2cPackets(
        { type: 'ItemEvent', action: 'add', container: 'socket', ownerId: 500, item: { ...base, ownerType: 4, ownerId: 500 } },
        ITEM_TABLES,
      )
      expect(sockPkt![0]).toBe(0x9d)
      expect(sockPkt![1]).toBe(0x13)
      expect(() => decodeD2gsItemPacket(sockPkt!, ITEM_TABLES)).not.toThrow()

      // update / identify / repair -> 0x9D action 0x15 (not 0x9C)
      for (const act of ['update', 'identify', 'repair'] as const) {
        const [updPkt] = encodeTypedServerEventToS2cPackets(
          { type: 'ItemEvent', action: act, container: 'inventory', item: base },
          ITEM_TABLES,
        )
        expect(updPkt![0]).toBe(0x9d)
        expect(updPkt![1]).toBe(0x15)
        expect(() => decodeD2gsItemPacket(updPkt!, ITEM_TABLES)).not.toThrow()
      }

      // remove / sell from inventory -> 0x9D action 0x05 (not 0x9C)
      for (const act of ['remove', 'sell'] as const) {
        const [rmPkt] = encodeTypedServerEventToS2cPackets(
          { type: 'ItemEvent', action: act, container: 'inventory', item: base },
          ITEM_TABLES,
        )
        expect(rmPkt![0]).toBe(0x9d)
        expect(rmPkt![1]).toBe(0x05)
        expect(() => decodeD2gsItemPacket(rmPkt!, ITEM_TABLES)).not.toThrow()
      }

      // Numeric actions route strictly by allowlist and round-trip decode without error
      for (const a of expected9C) {
        const [pkt] = encodeTypedServerEventToS2cPackets(
          { type: 'ItemEvent', action: a, container: 'inventory', item: { ...base, opcode: 0x9d } },
          ITEM_TABLES,
        )
        expect(pkt![0]).toBe(0x9c)
        expect(pkt![1]).toBe(a)
        expect(() => decodeD2gsItemPacket(pkt!, ITEM_TABLES)).not.toThrow()
      }
      for (const a of expected9D) {
        const [pkt] = encodeTypedServerEventToS2cPackets(
          { type: 'ItemEvent', action: a, container: 'inventory', item: { ...base, opcode: 0x9c } },
          ITEM_TABLES,
        )
        expect(pkt![0]).toBe(0x9d)
        expect(pkt![1]).toBe(a)
        expect(() => decodeD2gsItemPacket(pkt!, ITEM_TABLES)).not.toThrow()
      }
    })
  })
})
